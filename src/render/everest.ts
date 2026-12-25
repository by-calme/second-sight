// The Summit design's pure maths: the engraving's lines (contours, hachures, ridge lines, the cut face's strata,
// the Khumbu glacier's flow lines and crevasses, the snow's flow lines, the summit plume), the layout of notes on
// the terrain (more-linked notes higher up), links, ray and line-of-sight tests against the ground, and the motion
// timing. No three.js and no DOM here, so the tests run it in plain node. World frame: x east, y up, z south,
// the block's middle at the origin (see everest-geo.ts).
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";
// @ts-ignore TS5097
import { BLOCK_R, BOTTOM, CELL, ICEFALL, KHUMBU, KM, SNOW_Y, WALL_N, buildRidges, clamp, getTerrain, lerp, smoothstep, strataFold, strataLevels, toKm, toWorld, type Terrain } from "./everest-geo.ts";

export { BLOCK_R, BOTTOM, clamp, smoothstep, lerp };
export const DEG = Math.PI / 180;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const EV_RADIUS = 470;
/** Notes float this far above the ground. */
export const NOTE_LIFT = 0.9;
/** Lines lie this far above the ground (world units, straight up), more on steep ground. */
export const LIFT = { contour: 0.3, hachure: 0.3, ridge: 0.55, flow: 0.35, strata: 0.1 };
/** The top of the highest ground is about here: the camera frames up to it. */
export const TOP_Y = 70;

/* ------------------------------------------------------------------------- line buffers */

class Growing {
  data = new Float32Array(1 << 14);
  length = 0;
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  done(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

export interface LineData {
  pos: Float32Array;
  alpha: Float32Array;
  /** Up-pointing ground normal at each vertex: the shader fades lines on ground that turns edge-on. */
  normal?: Float32Array;
  /** s (metres along the line, world units), speed (how fast the shimmer runs along it) and phase, per vertex. */
  flow?: Float32Array;
}

class LineBuilder {
  pos = new Growing();
  alpha = new Growing();
  normal: Growing | null;
  flow: Growing | null;
  constructor(withNormal: boolean, withFlow: boolean) {
    this.normal = withNormal ? new Growing() : null;
    this.flow = withFlow ? new Growing() : null;
  }
  vertex(p: ArrayLike<number>, a: number, n?: ArrayLike<number>, f?: ArrayLike<number>): void {
    this.pos.push(p[0]);
    this.pos.push(p[1]);
    this.pos.push(p[2]);
    this.alpha.push(a);
    if (this.normal) {
      this.normal.push(n ? n[0] : 0);
      this.normal.push(n ? n[1] : 1);
      this.normal.push(n ? n[2] : 0);
    }
    if (this.flow) {
      this.flow.push(f ? f[0] : 0);
      this.flow.push(f ? f[1] : 0);
      this.flow.push(f ? f[2] : Math.PI / 2);
    }
  }
  seg(p: ArrayLike<number>, a: number, q: ArrayLike<number>, b: number, n0?: ArrayLike<number>, n1?: ArrayLike<number>, f0?: ArrayLike<number>, f1?: ArrayLike<number>): void {
    this.vertex(p, a, n0, f0);
    this.vertex(q, b, n1, f1);
  }
  /** A polyline: one segment between each pair of neighbours. */
  poly(pts: ArrayLike<number>[], alpha: (i: number) => number, normal?: (i: number) => ArrayLike<number>, flow?: (i: number) => ArrayLike<number>): void {
    for (let i = 0; i + 1 < pts.length; i++) this.seg(pts[i], alpha(i), pts[i + 1], alpha(i + 1), normal?.(i), normal?.(i + 1), flow?.(i), flow?.(i + 1));
  }
  done(): LineData {
    const out: LineData = { pos: this.pos.done(), alpha: this.alpha.done() };
    if (this.normal) out.normal = this.normal.done();
    if (this.flow) out.flow = this.flow.done();
    return out;
  }
}

const hash2 = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Mulberry32, fixed seed: the terrain's lines are the same for every vault. */
function fixedStream(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------------------ contours */

/**
 * Height between the finest contour lines (world units: about 13 m). Lines come in four tiers, each tier every second
 * one of the one below; the finer tiers are drawn only where the ground is gentle enough that the lines stay apart,
 * so the faces never clog and the flats are packed with hairlines.
 */
export const CONTOUR_STEP = 0.11;
/** Slope (rise over run) up to which each tier is drawn: all lines, every 2nd, every 4th, every 8th (always). */
export const TIER_SLOPE = [0.36, 0.72, 1.45, Infinity] as const;
const TIER_ALPHA = [0.37, 0.45, 0.56, 0.78] as const;
const PHASE = 0.2;

/**
 * Contour lines: the iso-height levels of the very triangles the ground is drawn with, so every line lies on the
 * surface. Tightest on the steep faces; the finer tiers thin out as the ground steepens (fading as they go), the
 * coarsest, every eighth, are the index lines and run everywhere.
 */
export function buildContours(T: Terrain, step = CONTOUR_STEP): LineData {
  const out = new LineBuilder(true, false);
  const { x, y, z, nx, ny, nz, slope, index } = T;
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  const na = [0, 0, 0];
  const nb = [0, 0, 0];
  const cross = new Float64Array(14);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t];
    const b = index[t + 1];
    const c = index[t + 2];
    const ya = y[a];
    const yb = y[b];
    const yc = y[c];
    const lo = Math.min(ya, yb, yc);
    const hi = Math.max(ya, yb, yc);
    const top = Math.max(slope[a], slope[b], slope[c]);
    // The finest tier this triangle may show, and so the stride through the levels.
    const tier = top < TIER_SLOPE[0] ? 0 : top < TIER_SLOPE[1] ? 1 : top < TIER_SLOPE[2] ? 2 : 3;
    const stride = 1 << tier;
    const k0 = Math.ceil((lo - PHASE * step) / step / stride) * stride;
    const k1 = Math.floor((hi - PHASE * step) / step);
    for (let k = k0; k <= k1; k += stride) {
      const L = k * step + PHASE * step;
      let found = 0;
      for (let e = 0; e < 3 && found < 2; e++) {
        const u = e === 0 ? a : e === 1 ? b : c;
        const v = e === 0 ? b : e === 1 ? c : a;
        const du = y[u] - L;
        const dv = y[v] - L;
        if (du * dv >= 0) continue;
        const s = du / (du - dv);
        const o = found * 7;
        cross[o] = x[u] + (x[v] - x[u]) * s;
        cross[o + 1] = L;
        cross[o + 2] = z[u] + (z[v] - z[u]) * s;
        cross[o + 3] = nx[u] + (nx[v] - nx[u]) * s;
        cross[o + 4] = ny[u] + (ny[v] - ny[u]) * s;
        cross[o + 5] = nz[u] + (nz[v] - nz[u]) * s;
        cross[o + 6] = slope[u] + (slope[v] - slope[u]) * s;
        found++;
      }
      if (found < 2) continue;
      const sl = 0.5 * (cross[6] + cross[13]);
      // This line's own tier, and its fade as the ground steepens past that tier's limit.
      const own = k % 8 === 0 ? 3 : k % 4 === 0 ? 2 : k % 2 === 0 ? 1 : 0;
      const limit = TIER_SLOPE[own];
      const fadeOut = own === 3 ? 1 : 1 - smoothstep(0.72 * limit, limit, sl);
      if (fadeOut <= 0) continue;
      const alpha = TIER_ALPHA[own] * fadeOut * (1 - 0.3 * smoothstep(1.2, 2.6, sl)) * (0.9 + 0.2 * smoothstep(0, 55, L));
      const lift = LIFT.contour + 0.22 * Math.min(sl, 2);
      p[0] = cross[0];
      p[1] = cross[1] + lift;
      p[2] = cross[2];
      q[0] = cross[7];
      q[1] = cross[8] + lift;
      q[2] = cross[9];
      na[0] = cross[3];
      na[1] = cross[4];
      na[2] = cross[5];
      nb[0] = cross[10];
      nb[1] = cross[11];
      nb[2] = cross[12];
      out.seg(p, alpha, q, alpha, na, nb);
    }
  }
  return out.done();
}

/* ------------------------------------------------------------------------------ hachures */

/** Short strokes down the steepest faces, between the contours. */
export function buildHachures(T: Terrain): LineData {
  const out = new LineBuilder(true, false);
  const spacing = 1.05;
  const g = [0, 0, 0];
  const nrm = [0, 0, 0];
  const nn = Math.ceil((2 * BLOCK_R) / spacing);
  for (let j = 0; j < nn; j++) {
    for (let i = 0; i < nn; i++) {
      const px0 = -BLOCK_R + (i + 0.15 + 0.7 * hash2(i, j)) * spacing;
      const pz0 = -BLOCK_R + (j + 0.15 + 0.7 * hash2(j + 91, i + 17)) * spacing;
      if (Math.hypot(px0, pz0) > BLOCK_R - 1.8) continue;
      T.gradAt(px0, pz0, g);
      if (g[0] < 1.05 || hash2(i + 41, j + 29) < 0.3) continue;
      const steep = clamp((g[0] - 1.05) / 1.3, 0, 1);
      const len = (0.9 + 1.5 * steep) * (0.8 + 0.4 * hash2(i + 5, j + 3));
      const steps = 3;
      let px = px0;
      let pz = pz0;
      const pts: number[][] = [];
      const ns: number[][] = [];
      for (let s = 0; s <= steps; s++) {
        const slope = T.gradAt(px, pz, g)[0];
        pts.push([px, T.heightAt(px, pz) + LIFT.hachure + 0.22 * Math.min(slope, 2), pz]);
        ns.push(T.normalAt(px, pz, nrm.slice()));
        px += (g[1] * len) / steps;
        pz += (g[2] * len) / steps;
        if (Math.hypot(px, pz) > BLOCK_R - 1.2) break;
      }
      const a0 = 0.15 + 0.13 * steep;
      out.poly(pts, (s) => a0 * (1 - 0.7 * (s / steps)), (s) => ns[s]);
    }
  }
  return out.done();
}

/* ---------------------------------------------------------------------------------- ridges */

/** The ridge lines, brightest of all: a hairline with a fainter twin either side so it reads as a heavier stroke. */
export function buildRidgeLines(T: Terrain): LineData {
  const out = new LineBuilder(true, false);
  const nrm = [0, 1, 0];
  for (const ridge of buildRidges(T)) {
    const a = ridge.rank === 2 ? 1 : 0.66;
    const pts = ridge.pts.map((p) => [p[0], p[1] + LIFT.ridge, p[2]]);
    out.poly(pts, (i) => a * (0.92 + 0.08 * Math.sin(i * 0.31)), () => nrm);
    for (const side of [-1, 1]) {
      const twin = pts.map((p, i) => {
        const b = pts[Math.min(pts.length - 1, i + 1)];
        const c = pts[Math.max(0, i - 1)];
        const tl = Math.hypot(b[0] - c[0], b[2] - c[2]) || 1;
        const sx = p[0] + (-(b[2] - c[2]) / tl) * 0.3 * side;
        const sz = p[2] + ((b[0] - c[0]) / tl) * 0.3 * side;
        return [sx, T.heightAt(sx, sz) + LIFT.ridge, sz];
      });
      out.poly(twin, () => a * 0.42, () => nrm);
    }
  }
  return out.done();
}

/* ----------------------------------------------------------------------- the cut face */

export interface BlockLines {
  /** The terrain's edge, brightest, and the foot of the cut, with the strata between. */
  rim: LineData;
  strata: LineData;
}

export function buildBlockLines(T: Terrain): BlockLines {
  const rim = new LineBuilder(false, false);
  const strata = new LineBuilder(false, false);
  const rimPts: number[][] = [];
  const footPts: number[][] = [];
  for (let k = 0; k <= WALL_N; k++) {
    const th = (k / WALL_N) * 2 * Math.PI;
    const c = Math.cos(th);
    const s = Math.sin(th);
    rimPts.push([(BLOCK_R - 0.06) * c, T.rimAt(th) + 0.3, (BLOCK_R - 0.06) * s]);
    footPts.push([(BLOCK_R + 0.1) * c, BOTTOM, (BLOCK_R + 0.1) * s]);
  }
  rim.poly(rimPts, () => 0.9);
  rim.poly(footPts, () => 0.6);
  // The layers: each a gently folded ring on the wall, drawn where it lies under the terrain's edge; every layer also
  // has a faint grain line half way up.
  const levels = strataLevels();
  const rimH = new Float64Array(WALL_N + 1);
  for (let k = 0; k <= WALL_N; k++) rimH[k] = T.rimAt((k / WALL_N) * 2 * Math.PI);
  const ring = (level: number, kk: number, alpha: number): void => {
    let run: number[][] = [];
    const flush = (): void => {
      if (run.length > 1) strata.poly(run, () => alpha);
      run = [];
    };
    for (let k = 0; k <= WALL_N; k++) {
      const th = (k / WALL_N) * 2 * Math.PI;
      const yy = strataFold(level, kk, th);
      if (yy > rimH[k] - 0.45 || yy < BOTTOM + 0.3) {
        flush();
        continue;
      }
      run.push([(BLOCK_R + LIFT.strata) * Math.cos(th), yy, (BLOCK_R + LIFT.strata) * Math.sin(th)]);
    }
    flush();
  };
  levels.forEach((level, k) => {
    const prev = k === 0 ? BOTTOM : levels[k - 1];
    ring(level, k, k % 4 === 3 ? 0.7 : 0.48 + 0.12 * hash2(k, 4));
    ring((level + prev) / 2, k - 0.5, 0.3);
    ring(prev + (level - prev) * 0.25, k - 0.25, 0.19);
    ring(prev + (level - prev) * 0.75, k - 0.75, 0.19);
  });
  // Fine vertical joints, every 2 degrees, very faint.
  for (let d = 0; d < 360; d += 2) {
    const th = d * DEG;
    const rh = T.rimAt(th);
    const c = (BLOCK_R + LIFT.strata) * Math.cos(th);
    const s = (BLOCK_R + LIFT.strata) * Math.sin(th);
    strata.seg([c, BOTTOM + 0.3, s], 0.1, [c, rh - 0.45, s], 0.16);
  }
  return { rim: rim.done(), strata: strata.done() };
}

/** The depth-only solid: the ground, the cut face and the base. Positions and indices. */
export function buildSolid(T: Terrain): { position: Float32Array; index: Uint32Array } {
  const n = T.n * T.n;
  const total = n + (WALL_N + 1) * 2 + 1;
  const position = new Float32Array(total * 3);
  for (let i = 0; i < n; i++) {
    position[i * 3] = T.x[i];
    position[i * 3 + 1] = T.y[i];
    position[i * 3 + 2] = T.z[i];
  }
  const top = n;
  const bottom = n + WALL_N + 1;
  const hub = n + (WALL_N + 1) * 2;
  for (let k = 0; k <= WALL_N; k++) {
    const th = (k / WALL_N) * 2 * Math.PI;
    const c = BLOCK_R * Math.cos(th);
    const s = BLOCK_R * Math.sin(th);
    position.set([c, T.rimAt(th) + 0.08, s], (top + k) * 3);
    position.set([c, BOTTOM, s], (bottom + k) * 3);
  }
  position.set([0, BOTTOM, 0], hub * 3);
  const index = new Uint32Array(T.index.length + WALL_N * 12);
  index.set(T.index);
  let w = T.index.length;
  for (let k = 0; k < WALL_N; k++) {
    index[w++] = top + k;
    index[w++] = bottom + k;
    index[w++] = top + k + 1;
    index[w++] = top + k + 1;
    index[w++] = bottom + k;
    index[w++] = bottom + k + 1;
    index[w++] = hub;
    index[w++] = bottom + k;
    index[w++] = bottom + k + 1;
  }
  return { position, index: index.slice(0, w) };
}

/* ---------------------------------------------------------------------------- the glacier */

/** The Khumbu's centre line in world units: x, z, half-width, arc length. */
export interface Course {
  x: number[];
  z: number[];
  half: number[];
  s: number[];
  /** Arc length at the icefall's head and foot. */
  icefall: [number, number];
}

/** The glacier's centre line, resampled about every 0.7 world units, cut where it leaves the block. */
export function glacierCourse(): Course {
  // Catmull-Rom through the valley points (X, Y, floor, half-width).
  const pts = KHUMBU;
  const xs: number[] = [];
  const zs: number[] = [];
  const hs: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const m = 12;
    for (let k = 0; k < m; k++) {
      const t = k / m;
      const cr = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
      const [wx, wz] = toWorld(cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1]));
      xs.push(wx);
      zs.push(wz);
      hs.push(lerp(p1[3], p2[3], t) * KM);
    }
  }
  const x: number[] = [];
  const z: number[] = [];
  const half: number[] = [];
  const s: number[] = [];
  let acc = 0;
  let nextAt = 0;
  for (let i = 0; i < xs.length; i++) {
    if (i > 0) acc += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    if (Math.hypot(xs[i], zs[i]) > BLOCK_R - 1.6) break;
    if (acc >= nextAt || i === 0) {
      x.push(xs[i]);
      z.push(zs[i]);
      half.push(hs[i]);
      s.push(acc);
      nextAt = acc + 0.7;
    }
  }
  // The icefall's head and foot, by their map X.
  const at = (X: number): number => {
    for (let i = 0; i < x.length; i++) if (toKm(x[i], z[i])[0] <= X) return s[i];
    return s[s.length - 1];
  };
  return { x, z, half, s, icefall: [at(ICEFALL[0]), at(ICEFALL[1])] };
}

/** Flow lines down the cwm and the Khumbu glacier, and crevasse ticks across the icefall. */
export function buildGlacier(T: Terrain): LineData {
  const out = new LineBuilder(true, true);
  const course = glacierCourse();
  const n = course.x.length;
  const nrm = [0, 0, 0];
  const nx: number[] = [];
  const nz: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const tx = course.x[b] - course.x[a];
    const tz = course.z[b] - course.z[a];
    const tl = Math.hypot(tx, tz) || 1;
    nx.push(-tz / tl);
    nz.push(tx / tl);
  }
  const lines = 13;
  for (let m = 0; m < lines; m++) {
    const u = (m / (lines - 1) - 0.5) * 2 * 0.88;
    const pts: number[][] = [];
    const flows: number[][] = [];
    for (let i = 0; i < n; i++) {
      const off = (u + 0.1 * Math.sin(course.s[i] * 0.07 + m * 0.9)) * course.half[i];
      const px = course.x[i] + nx[i] * off;
      const pz = course.z[i] + nz[i] * off;
      if (Math.hypot(px, pz) > BLOCK_R - 1.2) break;
      pts.push([px, T.heightAt(px, pz) + LIFT.flow, pz]);
      flows.push([course.s[i], 1 + 0.25 * Math.cos(m * 1.7), m * 1.9]);
    }
    const a = 0.46 - 0.18 * Math.abs(u);
    out.poly(pts, (i) => a * (1 - 0.6 * smoothstep(0.82, 1, i / n)), (i) => T.normalAt(pts[i][0], pts[i][2], nrm.slice()), (i) => flows[i]);
  }
  // Crevasses: short bowed ticks across the glacier, thickest in the icefall, a few in the cwm above.
  const rnd = fixedStream(1996);
  const tick = (iAlong: number, u: number, reach: number, alpha: number): void => {
    const pts: number[][] = [];
    for (let q = 0; q <= 5; q++) {
      const tau = (q / 5 - 0.5) * 2;
      const lat = (u + tau * reach) * course.half[iAlong];
      const bow = reach * course.half[iAlong] * 0.35 * (tau * tau - 1) * 0.5;
      const j = clamp(iAlong + Math.round(bow / 0.7), 0, n - 1);
      const px = course.x[j] + nx[iAlong] * lat;
      const pz = course.z[j] + nz[iAlong] * lat;
      if (Math.hypot(px, pz) > BLOCK_R - 1.2) return;
      pts.push([px, T.heightAt(px, pz) + LIFT.flow + 0.1, pz]);
    }
    out.poly(pts, (q) => alpha * (1 - 0.35 * Math.abs(q / 5 - 0.5) * 2), (q) => T.normalAt(pts[q][0], pts[q][2], nrm.slice()), () => [0, 0, Math.PI / 2]);
  };
  const lo = course.s.findIndex((v) => v >= course.icefall[0]);
  const hi = course.s.findIndex((v) => v >= course.icefall[1]);
  for (let k = 0; k < 150 && hi > lo; k++) tick(lo + Math.floor(rnd() * (hi - lo)), (rnd() - 0.5) * 1.7, 0.1 + 0.28 * rnd(), 0.5);
  for (let k = 0; k < 26 && lo > 4; k++) tick(2 + Math.floor(rnd() * (lo - 4)), (rnd() < 0.5 ? -1 : 1) * (0.5 + 0.4 * rnd()), 0.12 + 0.18 * rnd(), 0.28);
  return out.done();
}

/* --------------------------------------------------------------------------- snow lines */

/** Faint flow lines down the faces above the snow line: steepest descent from seed points, with a slow meander. */
export function buildSnowFlow(T: Terrain): LineData {
  const out = new LineBuilder(true, true);
  const spacing = 1.75;
  const g = [0, 0, 0];
  const nrm = [0, 0, 0];
  const nn = Math.ceil((2 * BLOCK_R) / spacing);
  const stepLen = 0.55;
  for (let j = 0; j < nn; j++) {
    for (let i = 0; i < nn; i++) {
      let px = -BLOCK_R + (i + 0.1 + 0.8 * hash2(i + 211, j)) * spacing;
      let pz = -BLOCK_R + (j + 0.1 + 0.8 * hash2(j + 313, i + 5)) * spacing;
      if (Math.hypot(px, pz) > BLOCK_R - 2.5) continue;
      const h0 = T.heightAt(px, pz);
      if (h0 < SNOW_Y + 4) continue;
      if (T.gradAt(px, pz, g)[0] < 0.5) continue;
      const phase = hash2(i, j + 77) * 6.283;
      const wob = 0.25 + 0.3 * hash2(i + 3, j + 9);
      const pts: number[][] = [];
      const ns: number[][] = [];
      const flows: number[][] = [];
      let s = 0;
      const maxSteps = 10 + Math.floor(54 * Math.pow(hash2(i + 61, j + 83), 1.4));
      for (let k = 0; k < maxSteps; k++) {
        const slope = T.gradAt(px, pz, g)[0];
        const h = T.heightAt(px, pz);
        if (k > 2 && (slope < 0.22 || h < SNOW_Y - 0.5)) break;
        pts.push([px, h + LIFT.hachure + 0.22 * Math.min(slope, 2), pz]);
        ns.push(T.normalAt(px, pz, nrm.slice()));
        flows.push([s, 0.7 + 0.5 * hash2(i, j), phase]);
        const turn = wob * Math.sin(s * 0.21 + phase) * 0.5;
        const c = Math.cos(turn);
        const sn = Math.sin(turn);
        px += (g[1] * c - g[2] * sn) * stepLen;
        pz += (g[1] * sn + g[2] * c) * stepLen;
        s += stepLen;
        if (Math.hypot(px, pz) > BLOCK_R - 1.5) break;
      }
      if (pts.length < 5) continue;
      const m = pts.length;
      out.poly(pts, (k) => 0.1 * smoothstep(0, 0.18, k / m) * (1 - 0.85 * smoothstep(0.5, 1, k / m)), (k) => ns[k], (k) => flows[k]);
    }
  }
  return out.done();
}

/* ----------------------------------------------------------------------------- the plume */

export interface Plume {
  pos: Float32Array;
  alpha: Float32Array;
  /** Along the strand, 0 at the summit to 1 at the tip. */
  along: Float32Array;
  phase: Float32Array;
  strands: number;
  segments: number;
}

export const PLUME = { strands: 44, segments: 64, amp: 2.2 };

/** The summit snow plume: a thin banner of wind-blown hairlines streaming east off the summit. */
export function buildPlume(T: Terrain): Plume {
  const { strands, segments } = PLUME;
  const [sx, sy, sz] = T.summit;
  const rnd = fixedStream(8848);
  const n = strands * segments * 2;
  const pos = new Float32Array(n * 3);
  const alpha = new Float32Array(n);
  const along = new Float32Array(n);
  const phase = new Float32Array(n);
  let w = 0;
  for (let k = 0; k < strands; k++) {
    const o = ((k + 0.5) / strands) * 2 - 1 + (rnd() - 0.5) * 0.06;
    const r = rnd();
    const length = 54 + 30 * rnd();
    const a0 = (0.62 + 0.3 * rnd()) * (1 - 0.35 * Math.abs(o));
    const ph = rnd() * 6.283;
    const at = (s: number): number[] => {
      const twist = 0.55 + 0.9 * s;
      const width = 0.6 + 8.5 * Math.pow(s, 0.8);
      const wy = Math.cos(twist) * o * width;
      const wz = Math.sin(twist) * o * width;
      const sway = 0.5 * Math.sin(9 * s + 5 * r);
      return [sx + 1.0 + s * length, sy + 1.5 + 3.4 * s - 8.5 * s * s + wy + sway * 0.5, sz + 4 * Math.pow(s, 1.2) + wz + sway];
    };
    for (let i = 0; i < segments; i++) {
      for (let e = 0; e < 2; e++) {
        const s = (i + e) / segments;
        const p = at(s);
        pos[w * 3] = p[0];
        pos[w * 3 + 1] = p[1];
        pos[w * 3 + 2] = p[2];
        alpha[w] = a0;
        along[w] = s;
        phase[w] = ph;
        w++;
      }
    }
  }
  return { pos, alpha, along, phase, strands, segments };
}

/** The CPU twin of the plume shader: where vertex v is, and how bright, at motion clock t (seconds). */
export function plumeAt(p: Plume, v: number, t: number): { pos: Vec3; alpha: number } {
  const s = p.along[v];
  const ph = p.phase[v];
  const sw = Math.sin(6.5 * s - 0.9 * t + ph);
  const cw = Math.cos(5 * s - 0.7 * t + ph * 1.3);
  const fadeIn = smoothstep(0, 0.05, s);
  const fadeOut = 1 - smoothstep(0.55, 1, s);
  const pulse = 0.55 + 0.45 * Math.sin(16 * s - 2.1 * t + ph * 2);
  return {
    pos: [p.pos[v * 3], p.pos[v * 3 + 1] + PLUME.amp * s * sw, p.pos[v * 3 + 2] + PLUME.amp * 0.6 * s * cw],
    alpha: p.alpha[v] * fadeIn * fadeOut * pulse,
  };
}

/* ------------------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the block on Full (Calm: twice as long). */
  turn: 110,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
};

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/* ------------------------------------------------------------------------- ray and sight */

/**
 * Where a ray first meets the ground (world frame), or null. Marches in steps of about a world unit through the block's
 * cylinder, then bisects.
 */
export function rayGround(T: Terrain, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): Vec3 | null {
  // Clip to the cylinder x^2 + z^2 <= R^2 and the slab BOTTOM..TOP_Y+4.
  const a = dx * dx + dz * dz;
  let t0 = 0;
  let t1 = Infinity;
  if (a > 1e-12) {
    const b = ox * dx + oz * dz;
    const c = ox * ox + oz * oz - BLOCK_R * BLOCK_R;
    const disc = b * b - a * c;
    if (disc < 0) return null;
    const r = Math.sqrt(disc);
    t0 = Math.max(0, (-b - r) / a);
    t1 = (-b + r) / a;
  } else if (ox * ox + oz * oz > BLOCK_R * BLOCK_R) return null;
  const top = TOP_Y + 4;
  if (Math.abs(dy) > 1e-12) {
    const ta = (BOTTOM - oy) / dy;
    const tb = (top - oy) / dy;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  } else if (oy < BOTTOM || oy > top) return null;
  if (!(t1 > t0)) return null;
  const step = 0.9;
  let prev = t0;
  for (let t = t0; t <= t1 + step; t += step) {
    const tt = Math.min(t, t1);
    const px = ox + dx * tt;
    const py = oy + dy * tt;
    const pz = oz + dz * tt;
    if (py <= T.heightAt(px, pz)) {
      let lo = prev;
      let hi = tt;
      for (let k = 0; k < 10; k++) {
        const mid = (lo + hi) / 2;
        if (oy + dy * mid <= T.heightAt(ox + dx * mid, oz + dz * mid)) hi = mid;
        else lo = mid;
      }
      const px2 = ox + dx * hi;
      const pz2 = oz + dz * hi;
      return [px2, T.heightAt(px2, pz2), pz2];
    }
    prev = tt;
    if (tt >= t1) break;
  }
  return null;
}

/** Is the ground in the way between a point (just above the ground) and the eye? */
export function groundBlocks(T: Terrain, px: number, py: number, pz: number, ex: number, ey: number, ez: number): boolean {
  const dx = ex - px;
  const dy = ey - py;
  const dz = ez - pz;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return false;
  let t = 1.2;
  let step = 1.1;
  while (t < len) {
    const f = t / len;
    const x = px + dx * f;
    const z = pz + dz * f;
    const y = py + dy * f;
    if (x * x + z * z > (BLOCK_R + 1) * (BLOCK_R + 1) && x * dx + z * dz > 0) return false; // leaving the block
    if (y > TOP_Y + 6) return false;
    if (y < T.heightAt(x, z) - 0.05) return true;
    t += step;
    step = Math.min(step * 1.1, 4.5);
  }
  return false;
}

/* ----------------------------------------------------------------------------- layout */

export interface EverestRegion extends Region {
  name: string;
  /** The sector it owns, in radians about the block's middle (a1 > a0), measured as atan2(z, x). */
  start: number;
  end: number;
  center: Vec3;
  normal: Vec3;
}

export interface EverestLayout extends Layout {
  regions: EverestRegion[];
  /** Up-pointing ground normal under each note. */
  normals: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** The summit core's radius, world units (0 when there is none). */
  coreRadius: number;
  summit: Vec3;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const TAU = 2 * Math.PI;
const CANDIDATES = 5;

/** The sectors for folders (biggest first), widths in proportion to their size, starting at `start` radians. */
export function sectorsFor(counts: readonly number[], start: number): { start: number; end: number }[] {
  const k = counts.length;
  if (k === 0) return [];
  const total = counts.reduce((s, c) => s + c, 0);
  const mean = total / k;
  const w = counts.map((c) => c + 0.3 * mean);
  const W = w.reduce((s, v) => s + v, 0);
  const out: { start: number; end: number }[] = [];
  let at = start;
  for (let j = 0; j < k; j++) {
    const width = (w[j] / W) * TAU;
    out.push({ start: at, end: at + width });
    at += width;
  }
  return out;
}

const turns = (a: number): number => ((a % TAU) + TAU) % TAU;

export function computeEverestLayout(graph: GraphData, seed: number): EverestLayout {
  const T = getTerrain();
  const { nodes, links } = graph;
  const n = nodes.length;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const pairs: number[] = [];
  for (const l of links) {
    const a = index.get(l.source);
    const b = index.get(l.target);
    if (a !== undefined && b !== undefined) pairs.push(a, b);
  }
  const members = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    const list = members.get(node.folder);
    if (list) list.push(i);
    else members.set(node.folder, [i]);
  });
  const rootCount = members.get("")?.length ?? 0;
  const folderTotal = members.size - (members.has("") ? 1 : 0);
  const hasCore = folderTotal >= 2 && rootCount > 0 && rootCount <= 0.4 * n;

  const isRoot = new Uint8Array(n);
  if (hasCore) nodes.forEach((node, i) => (isRoot[i] = node.folder === "" ? 1 : 0));
  const fieldDegree = new Int32Array(n);
  for (let k = 0; k < pairs.length; k += 2) {
    const a = pairs[k];
    const b = pairs[k + 1];
    if (!isRoot[b]) fieldDegree[a]++;
    if (!isRoot[a]) fieldDegree[b]++;
  }
  const degree = new Int32Array(n);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;

  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: EverestRegion[] = [];
  const anchors: RegionAnchor[] = [];
  const [sx, , sz] = T.summit;
  const spacing = n > 0 ? Math.sqrt((Math.PI * BLOCK_R * BLOCK_R) / n) : 0;
  const nrm = [0, 1, 0];

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `everest:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const sectors = sectorsFor(groups.map((g) => g.count), streamFor(seed, "everest:start")() * TAU);

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, x: number, z: number): void => {
    const h = T.heightAt(x, z);
    positions[i * 3] = x;
    positions[i * 3 + 1] = h + NOTE_LIFT;
    positions[i * 3 + 2] = z;
    T.normalAt(x, z, nrm);
    normals.set(nrm, i * 3);
  };

  // The core: a sunflower on the summit pyramid, the best-linked at the very top.
  const coreRadius = hasCore ? clamp(1.6 + 0.85 * Math.sqrt(rootCount), 2.2, 15) : 0;
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const phase = streamFor(seed, "everest:core")() * TAU;
    list.forEach((i, k) => {
      const rho = coreRadius * Math.sqrt((k + 0.5) / m);
      const th = phase + k * GOLDEN;
      put(i, sx + rho * Math.cos(th), sz + rho * Math.sin(th));
    });
  }

  groups.forEach((group, g) => {
    const list = byLinks(members.get(group.folder)!);
    const m = list.length;
    const { start, end } = sectors[g];
    const rnd = streamFor(seed, `everest-sector:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    const rMax = BLOCK_R - 2.6;
    const rMin = 1.5;
    // Candidate spots, evenly spread over the sector, none inside the core.
    const cands: { x: number; z: number; h: number }[] = [];
    const want = Math.max(1, m * CANDIDATES);
    for (let k = 0, guard = 0; cands.length < want && guard < want * 6; k++, guard++) {
      const a = start + (end - start) * ((o1 + 0.5 + k * A1) % 1);
      const r = Math.sqrt(rMin * rMin + ((o2 + 0.5 + k * A2) % 1) * (rMax * rMax - rMin * rMin));
      const x = r * Math.cos(a);
      const z = r * Math.sin(a);
      if (hasCore && Math.hypot(x - sx, z - sz) < coreRadius * 1.12 + 0.8) continue;
      cands.push({ x, z, h: T.heightAt(x, z) });
    }
    cands.sort((p, q) => q.h - p.h);
    // Notes in order of links take spots in order of height: the more-linked, the higher up.
    list.forEach((i, rank) => {
      const c = cands[Math.min(cands.length - 1, Math.floor(((rank + 0.5) / m) * cands.length))];
      put(i, c.x, c.z);
      regionIndex[i] = g;
    });
    const mid = (start + end) / 2;
    const ax = 0.6 * BLOCK_R * Math.cos(mid);
    const az = 0.6 * BLOCK_R * Math.sin(mid);
    const ay = T.heightAt(ax, az);
    const up = T.normalAt(ax, az);
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: BLOCK_R,
      a0: start,
      a1: end,
      name: group.folder === "" ? "Root" : group.folder,
      start,
      end,
      center: [ax, ay, az],
      normal: [up[0], up[1], up[2]],
    });
  });

  let mean = 0;
  for (let i = 0; i < n; i++) mean += degree[i] / Math.max(1, n);
  const hubAt = Math.max(6, 3 * mean);
  nodes.forEach((node, i) => {
    const deg = isRoot[i] ? node.degree : fieldDegree[i];
    const kk = streamFor(seed, `${node.id}*`)();
    sizes[i] = clamp(1.15 + 0.2 * Math.sqrt(deg), 1.15, 1.95);
    bright[i] = deg === 0 ? 0.78 + 0.1 * kk : 0.9 + 0.1 * kk;
    hub[i] = degree[i] >= hubAt ? 1 : 0;
  });

  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  regions.forEach((region, r) => {
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [region.center[0], region.center[1] + 4, region.center[2]] });
  });
  if (hasCore) anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [sx, T.summit[1] + 4, sz] });

  return {
    radius: EV_RADIUS,
    positions,
    sizes,
    bright,
    fieldDegree,
    isRoot,
    linkPairs: Int32Array.from(pairs),
    regionIndex,
    rings: [],
    regions,
    anchors,
    normals,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    coreRadius,
    summit: [T.summit[0], T.summit[1], T.summit[2]],
  };
}

/** Which region lies under a world point: its index, -1 on the summit core, null for none. */
export function regionAt(layout: EverestLayout, x: number, z: number): number | null {
  if (layout.hasCore && Math.hypot(x - layout.summit[0], z - layout.summit[2]) < layout.coreRadius * 1.1 + 0.8) return -1;
  if (layout.regions.length === 0) return null;
  const a = turns(Math.atan2(z, x));
  for (let r = 0; r < layout.regions.length; r++) {
    const { start, end } = layout.regions[r];
    const d = turns(a - start);
    if (d < end - start) return r;
  }
  return layout.regions.length - 1;
}

/* ------------------------------------------------------------------------------ links */

export const LINK_LIMIT = 1500;

/** The watch's rule: all links up to LINK_LIMIT; above it, links within a folder plus each note's strongest other link. */
export function thinLinks(pairs: ArrayLike<number>, folders: readonly string[], degree: ArrayLike<number>, limit = LINK_LIMIT): Uint8Array {
  const count = pairs.length / 2;
  const keep = new Uint8Array(count);
  if (count <= limit) return keep.fill(1);
  const best = new Int32Array(folders.length).fill(-1);
  const consider = (self: number, other: number, k: number): void => {
    const current = best[self];
    if (current < 0) {
      best[self] = k;
      return;
    }
    const held = pairs[current * 2] === self ? pairs[current * 2 + 1] : pairs[current * 2];
    if (degree[other] > degree[held]) best[self] = k;
  };
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    if (folders[a] === folders[b]) {
      keep[k] = 1;
      continue;
    }
    consider(a, b, k);
    consider(b, a, k);
  }
  for (const k of best) if (k >= 0) keep[k] = 1;
  return keep;
}

/** Horizontal distance between two notes. */
export function reach(layout: EverestLayout, a: number, b: number): number {
  const P = layout.positions;
  return Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 2] - P[b * 3 + 2]);
}

export function everestSegments(layout: EverestLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((3 + reach(layout, a, b) / 1.7) * share), 3, 40);
}

/** The arch a link rises in over the ground (world units at its middle), for a horizontal distance. */
export const archHeight = (distance: number): number => Math.min(14, 1 + 0.09 * distance);

const softMax = (a: number, b: number, k: number): number => 0.5 * (a + b + Math.sqrt((a - b) * (a - b) + k * k));

/**
 * Calls emit once per segment of the link from note a to note b: a smooth arch between the notes, never lower than the
 * ground under it (so over a ridge it rides up and over), ending exactly on both notes.
 */
export function eachEverestSegment(layout: EverestLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = everestSegments(layout, a, b)): void {
  const T = getTerrain();
  const P = layout.positions;
  const ax = P[a * 3];
  const ay = P[a * 3 + 1];
  const az = P[a * 3 + 2];
  const bx = P[b * 3];
  const by = P[b * 3 + 1];
  const bz = P[b * 3 + 2];
  const dist = Math.hypot(bx - ax, bz - az);
  const arch = archHeight(dist);
  const at = (t: number): number[] => {
    const x = lerp(ax, bx, t);
    const z = lerp(az, bz, t);
    const ground = T.heightAt(x, z) + NOTE_LIFT;
    const straight = lerp(ay, by, t) + arch * Math.sin(Math.PI * t);
    const h = softMax(straight, ground + 0.4, 1.2);
    // Land exactly on the notes: spread the end error linearly.
    const e0 = ay - (softMax(ay, T.heightAt(ax, az) + NOTE_LIFT + 0.4, 1.2));
    const e1 = by - (softMax(by, T.heightAt(bx, bz) + NOTE_LIFT + 0.4, 1.2));
    const y = Math.max(h + e0 * (1 - t) + e1 * t, ground - 0.3);
    return [x, y, z];
  };
  let prev = [ax, ay, az];
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? [bx, by, bz] : at(i / segments);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.22, 0.12, 0.08]; // within a folder, between folders, to the core

/** The links' buffers. Thinned links keep their range with no vertices. shape: long links fade toward their middle. */
export function buildEverestLinks(layout: EverestLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
  const pairs = layout.linkPairs;
  const count = pairs.length / 2;
  const degree = new Int32Array(folders.length);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;
  const keep = thinLinks(pairs, folders, degree);
  let shown = 0;
  for (let k = 0; k < count; k++) shown += keep[k];
  const density = clamp(Math.sqrt(240 / Math.max(1, shown)), 0.2, 1);
  const budget = shown > 6000 ? 0.45 : shown > 2500 ? 0.7 : 1;
  const plan = new Int32Array(count);
  let vertices = 0;
  for (let k = 0; k < count; k++) {
    if (!keep[k]) continue;
    plan[k] = everestSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
    vertices += plan[k] * 2;
  }
  const out: LinkBuffers & { shown: number; shape: Float32Array } = {
    position: new Float32Array(vertices * 3),
    alpha: new Float32Array(vertices),
    ranges: [],
    shown,
    shape: new Float32Array(vertices),
  };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(8 / Math.max(degree[a], degree[b], 1)), 0.4, 1);
    const rest = ALPHA[layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      const dip = 0.7 * smoothstep(0.25, 1.2, reach(layout, a, b) / BLOCK_R);
      const segments = plan[k];
      let j = 0;
      eachEverestSegment(
        layout,
        a,
        b,
        (p, q) => {
          for (const [point, t] of [[p, j / segments], [q, (j + 1) / segments]] as const) {
            out.position.set(point, v * 3);
            out.shape[v] = 1 - dip * Math.sin(Math.PI * t);
            out.alpha[v] = rest * out.shape[v];
            v++;
          }
          j++;
        },
        segments,
      );
    }
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}

export { CELL, getTerrain, type Terrain };
