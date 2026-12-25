// The Vesta design's pure maths: a rubble-pile asteroid (elongated, lumpy, cratered) as a deterministic radial
// height field, its engraved lines (contour slices, crater rims and terraces, boulder outlines, grooves), the
// silhouette edge buffer, the torque-free tumble, and the layout of notes on strips along the long axis.
// No three.js and no DOM here, so the tests run it in plain node. World units: the long axis is X (AST_A),
// then Y (AST_B) and Z (AST_C), in the body's own frame; the scene turns that frame as the asteroid tumbles.
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const DEG = Math.PI / 180;
const TAU = 2 * Math.PI;

/** Half axes of the base ellipsoid: about 2 : 1.2 : 1. */
export const AST_A = 100;
export const AST_B = 60;
export const AST_C = 50;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const AST_RADIUS = 560;
/** Notes float this far above the surface. */
export const NOTE_LIFT = 0.9;
/** How far the lines float above the surface; the depth-only solid sits `solid` below it. */
export const LIFT = { contour: 0.45, rim: 0.5, boulder: 0.35, groove: 0.4, solid: -0.5 };

/* ------------------------------------------------------------------- the body */

export interface Feature {
  /** Unit direction of the centre. */
  c: Vec3;
  /** Angular radius, radians. */
  rad: number;
  cosLim: number;
  /** Depth (craters) or height (boulders) in world units. */
  h: number;
  kind: 0 | 1;
  /** Rim height as a share of the depth. */
  rim: number;
  /** Terraces on the wall. */
  rings: number;
  /** Central peak as a share of the depth. */
  peak: number;
}
export interface Lump {
  c: Vec3;
  w: number;
  amp: number;
}
export interface Body {
  features: Feature[];
  lumps: Lump[];
  waist: number;
  cells: number[][];
  /** Index of the biggest crater, which holds the core notes. */
  giant: number;
  craters: number;
  boulders: number;
}

const NLAT = 18;
const NLON = 36;
const A2 = AST_A * AST_A;
const B2 = AST_B * AST_B;
const C2 = AST_C * AST_C;

function cellOf(x: number, y: number, z: number): number {
  const lat = Math.min(NLAT - 1, Math.floor((Math.acos(clamp(y, -1, 1)) / Math.PI) * NLAT));
  let lon = Math.atan2(z, x);
  if (lon < 0) lon += TAU;
  return lat * NLON + Math.min(NLON - 1, Math.floor((lon / TAU) * NLON));
}

const unitOf = (rnd: () => number): Vec3 => {
  const z = 2 * rnd() - 1;
  const a = TAU * rnd();
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), z, r * Math.sin(a)];
};
const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angleBetween = (a: ArrayLike<number>, b: ArrayLike<number>): number => Math.acos(clamp(dot3(a, b), -1, 1));

/** The base ellipsoid's radius along a unit direction. */
export const baseRadius = (x: number, y: number, z: number): number => 1 / Math.sqrt((x * x) / A2 + (y * y) / B2 + (z * z) / C2);

const MEAN_R = 68;

/** The asteroid for a vault seed: lumps, craters of many sizes (a giant one among them), boulders. Deterministic. */
export function buildBody(seed: number): Body {
  const rnd = streamFor(seed, "asteroid:body");
  const lumps: Lump[] = [];
  for (let k = 0; k < 26; k++) {
    const big = k < 10;
    lumps.push({ c: unitOf(rnd), w: big ? 0.36 + 0.4 * rnd() : 0.16 + 0.22 * rnd(), amp: (rnd() < 0.42 ? -1 : 1) * (big ? 0.06 + 0.08 * rnd() : 0.035 + 0.05 * rnd()) });
  }
  const waist = 0.05 + 0.06 * rnd();
  const features: Feature[] = [];
  const crater = (c: Vec3, deg: number): Feature => {
    const rad = deg * DEG;
    return {
      c,
      rad,
      cosLim: Math.cos(Math.min(Math.PI, rad * 1.7)),
      h: rad * MEAN_R * (0.25 + 0.07 * rnd()),
      kind: 0,
      rim: 0.3 + 0.2 * rnd(),
      rings: deg > 12 ? 4 : deg > 6 ? 3 : 2,
      peak: deg > 9 ? 0.16 + 0.1 * rnd() : 0,
    };
  };
  // The giant crater, then a second large one, then a power-law sprinkle of the rest.
  const giantC = unitOf(rnd);
  features.push(crater(giantC, 25 + 5 * rnd()));
  let far: Vec3 = unitOf(rnd);
  for (let t = 0; t < 40 && angleBetween(far, giantC) < 70 * DEG; t++) far = unitOf(rnd);
  features.push(crater(far, 15 + 3 * rnd()));
  let craters = 2;
  for (let k = 0; k < 150; k++) {
    const deg = Math.min(13, 2.1 * Math.pow(Math.max(1e-3, rnd()), -0.55));
    let c = unitOf(rnd);
    for (let t = 0; t < 24; t++) {
      if (features.every((f) => f.kind === 1 || angleBetween(f.c, c) > 0.6 * (f.rad + deg * DEG))) break;
      c = unitOf(rnd);
    }
    features.push(crater(c, deg));
    craters++;
  }
  // Boulders: in a few fields and sprinkled, each a low dome.
  const fields = [unitOf(rnd), unitOf(rnd), unitOf(rnd)];
  let boulders = 0;
  for (let k = 0; k < 84; k++) {
    let c: Vec3 = unitOf(rnd);
    if (k < 36) {
      const f = fields[k % 3];
      const a = TAU * rnd();
      const r = 11 * DEG * Math.sqrt(rnd());
      const t1 = tangent(f);
      const t2 = cross3(f, t1);
      c = norm3([f[0] * Math.cos(r) + (t1[0] * Math.cos(a) + t2[0] * Math.sin(a)) * Math.sin(r), f[1] * Math.cos(r) + (t1[1] * Math.cos(a) + t2[1] * Math.sin(a)) * Math.sin(r), f[2] * Math.cos(r) + (t1[2] * Math.cos(a) + t2[2] * Math.sin(a)) * Math.sin(r)]);
    }
    const rad = (1.1 + 1.9 * rnd()) * DEG;
    if (features.some((f) => f.kind === 0 && angleBetween(f.c, c) < f.rad * 1.05)) continue;
    features.push({ c, rad, cosLim: Math.cos(rad), h: 1.3 + 2.0 * rnd(), kind: 1, rim: 0, rings: 1, peak: 0 });
    boulders++;
  }
  // Bin the features into a coarse grid of directions, so a lookup meets only the few that reach it.
  const cells: number[][] = Array.from({ length: NLAT * NLON }, () => []);
  for (let li = 0; li < NLAT; li++) {
    for (let lo = 0; lo < NLON; lo++) {
      const th = ((li + 0.5) / NLAT) * Math.PI;
      const ph = ((lo + 0.5) / NLON) * TAU;
      const cc: Vec3 = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      features.forEach((f, k) => {
        const reach = Math.acos(f.cosLim) + 0.21;
        if (angleBetween(cc, f.c) < reach) cells[li * NLON + lo].push(k);
      });
    }
  }
  return { features, lumps, waist, cells, giant: 0, craters, boulders };
}

function cross3(a: ArrayLike<number>, b: ArrayLike<number>): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm3(a: ArrayLike<number>): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
/** Any unit vector perpendicular to n. */
function tangent(n: ArrayLike<number>): Vec3 {
  return norm3(Math.abs(n[1]) < 0.9 ? cross3(n, [0, 1, 0]) : cross3(n, [1, 0, 0]));
}

/** One crater's or boulder's displacement (world units, along the radius) at a direction at cosine d from its centre. */
function displacement(f: Feature, d: number): number {
  if (d < f.cosLim) return 0;
  const s = Math.acos(d > 1 ? 1 : d) / f.rad;
  if (f.kind === 1) {
    if (s >= 1) return 0;
    const t = 1 - s * s;
    return f.h * t * Math.sqrt(t);
  }
  const e = (s - 1) / 0.09;
  if (s < 1) {
    const q = (1 - s) * f.rings;
    const fl = Math.floor(q);
    const stepped = (fl + smoothstep(0.5, 0.9, q - fl)) / f.rings;
    let v = -(0.55 * (1 - s * s) + 0.45 * stepped) + f.rim * Math.exp(-e * e);
    if (f.peak > 0) v += f.peak * Math.exp(-((s / 0.14) ** 2));
    return f.h * v;
  }
  return f.h * f.rim * (Math.exp(-e * e) + 0.35 * smoothstep(0, 0.12, s - 1) * Math.exp(-(s - 1) * 5) * (1 - smoothstep(1.25, 1.7, s)));
}

/** The surface radius along a unit direction. */
export function radiusAt(body: Body, x: number, y: number, z: number): number {
  let m = 1 - body.waist * Math.exp(-((x / 0.32) ** 2));
  for (const l of body.lumps) m += l.amp * Math.exp(-(2 - 2 * (x * l.c[0] + y * l.c[1] + z * l.c[2])) / (l.w * l.w));
  let r = baseRadius(x, y, z) * m;
  for (const k of body.cells[cellOf(x, y, z)]) {
    const f = body.features[k];
    r += displacement(f, x * f.c[0] + y * f.c[1] + z * f.c[2]);
  }
  return r;
}

/** The surface point along a unit direction, lifted by `lift` along the radius. */
export function surfaceAt(body: Body, n: ArrayLike<number>, lift = 0, out: number[] = [0, 0, 0]): number[] {
  const r = radiusAt(body, n[0], n[1], n[2]) + lift;
  out[0] = n[0] * r;
  out[1] = n[1] * r;
  out[2] = n[2] * r;
  return out;
}

/** The outward unit normal of the surface at a direction (central differences on the height field). */
export function surfaceNormal(body: Body, n: ArrayLike<number>): Vec3 {
  const t1 = tangent(n);
  const t2 = cross3(n, t1);
  const e = 0.005;
  const at = (u: ArrayLike<number>): number[] => surfaceAt(body, norm3(u));
  const p1 = at([n[0] + t1[0] * e, n[1] + t1[1] * e, n[2] + t1[2] * e]);
  const m1 = at([n[0] - t1[0] * e, n[1] - t1[1] * e, n[2] - t1[2] * e]);
  const p2 = at([n[0] + t2[0] * e, n[1] + t2[1] * e, n[2] + t2[2] * e]);
  const m2 = at([n[0] - t2[0] * e, n[1] - t2[1] * e, n[2] - t2[2] * e]);
  const a = [p1[0] - m1[0], p1[1] - m1[1], p1[2] - m1[2]];
  const b = [p2[0] - m2[0], p2[1] - m2[1], p2[2] - m2[2]];
  const c = norm3(cross3(a, b));
  return dot3(c, n) < 0 ? [-c[0], -c[1], -c[2]] : c;
}

/** Is a direction inside any crater's rim grown by `grow` (boulders ignored)? */
export function inCrater(body: Body, n: ArrayLike<number>, grow = 1): boolean {
  for (const k of body.cells[cellOf(n[0], n[1], n[2])]) {
    const f = body.features[k];
    if (f.kind === 0 && angleBetween(f.c, n) < f.rad * grow) return true;
  }
  return false;
}

/* ------------------------------------------------------------------- the mesh */

export interface Mesh {
  w: number;
  h: number;
  /** Surface points (3 per vertex), the solid's points (a little inside), unit directions. */
  pos: Float32Array;
  solid: Float32Array;
  dir: Float32Array;
  index: Uint32Array;
  /** One outward unit normal per triangle (zeros for degenerate pole triangles). */
  face: Float32Array;
}

/** A longitude-latitude grid of the surface (poles on the Y axis). Two triangles per quad. */
export function buildMesh(body: Body, w = CONTOUR_MESH.w, h = CONTOUR_MESH.h): Mesh {
  const nv = w * (h + 1);
  const pos = new Float32Array(nv * 3);
  const solid = new Float32Array(nv * 3);
  const dir = new Float32Array(nv * 3);
  for (let j = 0; j <= h; j++) {
    const th = (j / h) * Math.PI;
    const st = Math.sin(th);
    const ct = Math.cos(th);
    for (let i = 0; i < w; i++) {
      const ph = (i / w) * TAU;
      const x = st * Math.cos(ph);
      const z = st * Math.sin(ph);
      const r = radiusAt(body, x, ct, z);
      const v = (j * w + i) * 3;
      dir[v] = x;
      dir[v + 1] = ct;
      dir[v + 2] = z;
      pos[v] = x * r;
      pos[v + 1] = ct * r;
      pos[v + 2] = z * r;
      solid[v] = x * (r + LIFT.solid);
      solid[v + 1] = ct * (r + LIFT.solid);
      solid[v + 2] = z * (r + LIFT.solid);
    }
  }
  const id = (i: number, j: number): number => j * w + (i % w);
  const index = new Uint32Array(w * h * 6);
  const face = new Float32Array(w * h * 2 * 3);
  const tri = (f: number, a: number, b: number, c: number): void => {
    index.set([a, b, c], f * 3);
    const ux = pos[b * 3] - pos[a * 3];
    const uy = pos[b * 3 + 1] - pos[a * 3 + 1];
    const uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3];
    const vy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-7) return;
    const cx = pos[a * 3] + pos[b * 3] + pos[c * 3];
    const cy = pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1];
    const cz = pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2];
    const s = (nx * cx + ny * cy + nz * cz < 0 ? -1 : 1) / l;
    nx *= s;
    ny *= s;
    nz *= s;
    face.set([nx, ny, nz], f * 3);
  };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const a = id(i, j);
      const b = id(i + 1, j);
      const c = id(i + 1, j + 1);
      const d = id(i, j + 1);
      tri(2 * (j * w + i), a, b, c);
      tri(2 * (j * w + i) + 1, a, c, d);
    }
  }
  return { w, h, pos, solid, dir, index, face };
}

export interface Silhouette {
  /** Two vertices per edge: positions, and the two faces' normals on each. */
  pos: Float32Array;
  na: Float32Array;
  nb: Float32Array;
  edges: number;
}

/** Every mesh edge with the normals of the two faces that meet there: the shader keeps those whose faces differ in facing. */
export function buildSilhouette(mesh: Mesh): Silhouette {
  const { w, h, face, pos } = mesh;
  const id = (i: number, j: number): number => j * w + (i % w);
  const f1 = (i: number, j: number): number => 2 * (j * w + (i % w));
  const f2 = (i: number, j: number): number => 2 * (j * w + (i % w)) + 1;
  const list: number[] = [];
  const faceOf = (f: number): number[] | null => {
    const x = face[f * 3];
    const y = face[f * 3 + 1];
    const z = face[f * 3 + 2];
    return x === 0 && y === 0 && z === 0 ? null : [x, y, z];
  };
  const edge = (a: number, b: number, fa: number, fb: number): void => {
    const na = faceOf(fa);
    const nb = faceOf(fb);
    if (!na && !nb) return;
    const p = na ?? nb!;
    const q = nb ?? na!;
    list.push(a, b, p[0], p[1], p[2], q[0], q[1], q[2]);
  };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const a = id(i, j);
      const b = id(i + 1, j);
      const c = id(i + 1, j + 1);
      if (j > 0) edge(a, b, f1(i, j), f2(i, j - 1));
      edge(b, c, f1(i, j), f2(i + 1, j));
      edge(a, c, f1(i, j), f2(i, j));
    }
  }
  const edges = list.length / 8;
  const out: Silhouette = { pos: new Float32Array(edges * 6), na: new Float32Array(edges * 6), nb: new Float32Array(edges * 6), edges };
  for (let e = 0; e < edges; e++) {
    const o = e * 8;
    for (let k = 0; k < 2; k++) {
      const v = list[o + k];
      out.pos.set([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], (e * 2 + k) * 3);
      out.na.set([list[o + 2], list[o + 3], list[o + 4]], (e * 2 + k) * 3);
      out.nb.set([list[o + 5], list[o + 6], list[o + 7]], (e * 2 + k) * 3);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ the lines */

export interface LineSet {
  pos: number[];
  alpha: number[];
}
const lineSet = (): LineSet => ({ pos: [], alpha: [] });

function addSegment(set: LineSet, p: ArrayLike<number>, q: ArrayLike<number>, alpha: number): void {
  set.pos.push(p[0], p[1], p[2], q[0], q[1], q[2]);
  set.alpha.push(alpha, alpha);
}

/** A closed or open polyline of directions, drawn on the surface at `lift`. */
function addCurve(set: LineSet, body: Body, dirs: Vec3[], lift: number, alpha: number, closed: boolean): void {
  let prev = surfaceAt(body, dirs[0], lift);
  const n = dirs.length;
  for (let i = 1; i < n + (closed ? 1 : 0); i++) {
    const next = surfaceAt(body, dirs[i % n], lift);
    addSegment(set, prev, next, alpha);
    prev = next;
  }
}

/** The loop at angular distance s * rad round a feature's centre. */
export function ringDirs(f: Feature, s: number, count: number, wobble = 0, phase = 0): Vec3[] {
  const t1 = tangent(f.c);
  const t2 = cross3(f.c, t1);
  const out: Vec3[] = [];
  for (let k = 0; k < count; k++) {
    const a = (k / count) * TAU;
    const alpha = f.rad * s * (1 + wobble * Math.sin(3 * a + phase) + 0.5 * wobble * Math.sin(5 * a + 2 * phase));
    const sa = Math.sin(alpha);
    const ca = Math.cos(alpha);
    const cs = Math.cos(a);
    const sn = Math.sin(a);
    out.push([f.c[0] * ca + (t1[0] * cs + t2[0] * sn) * sa, f.c[1] * ca + (t1[1] * cs + t2[1] * sn) * sa, f.c[2] * ca + (t1[2] * cs + t2[2] * sn) * sa]);
  }
  return out;
}

export interface ContourPlan {
  /** Slices across the long axis, and the two cross families. */
  x: number;
  y: number;
  z: number;
}
export const CONTOURS: ContourPlan = { x: 200, y: 104, z: 92 };
export const CONTOUR_ALPHA = { x: 0.68, y: 0.4, z: 0.33 };

/** The surface mesh: the depth solid, the silhouette edges and the contour slices all use it. */
export const CONTOUR_MESH = { w: 260, h: 130 };

/**
 * The surface cut by planes of constant coordinate along each axis: the "regolith engraving". The planes cut the
 * surface mesh exactly (marching triangles), so the lines bend round craters and boulders and agree with the depth
 * solid. Every fifth line is an "index" line, brighter, as on a topographic map.
 */
export function buildContours(body: Body, plan: ContourPlan = CONTOURS, mesh: Mesh = buildMesh(body, CONTOUR_MESH.w, CONTOUR_MESH.h)): LineSet {
  const set = lineSet();
  const P = mesh.pos;
  const I = mesh.index;
  const families: [number, number, number][] = [
    [0, plan.x, CONTOUR_ALPHA.x],
    [1, plan.y, CONTOUR_ALPHA.y],
    [2, plan.z, CONTOUR_ALPHA.z],
  ];
  const cut = (a: number, b: number, axis: number, c: number): number[] => {
    const t = (c - P[a * 3 + axis]) / (P[b * 3 + axis] - P[a * 3 + axis]);
    const x = P[a * 3] + (P[b * 3] - P[a * 3]) * t;
    const y = P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t;
    const z = P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t;
    const k = (Math.hypot(x, y, z) + LIFT.contour) / (Math.hypot(x, y, z) || 1);
    return [x * k, y * k, z * k];
  };
  for (const [axis, count, base] of families) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let v = axis; v < P.length; v += 3) {
      lo = Math.min(lo, P[v]);
      hi = Math.max(hi, P[v]);
    }
    const step = (hi - lo) / count;
    for (let t = 0; t < I.length; t += 3) {
      const ids = [I[t], I[t + 1], I[t + 2]];
      const va = P[ids[0] * 3 + axis];
      const vb = P[ids[1] * 3 + axis];
      const vc = P[ids[2] * 3 + axis];
      const mn = Math.min(va, vb, vc);
      const mx = Math.max(va, vb, vc);
      if (mx - mn < 1e-6) continue;
      const s0 = Math.max(0, Math.ceil((mn - lo) / step - 0.5));
      const s1 = Math.min(count - 1, Math.floor((mx - lo) / step - 0.5));
      for (let s = s0; s <= s1; s++) {
        const c = lo + (s + 0.5) * step;
        const above = [va >= c, vb >= c, vc >= c];
        const n = (above[0] ? 1 : 0) + (above[1] ? 1 : 0) + (above[2] ? 1 : 0);
        if (n === 0 || n === 3) continue;
        // The lone vertex on one side, and the two on the other.
        const lone = n === 1 ? above.indexOf(true) : above.indexOf(false);
        const o1 = (lone + 1) % 3;
        const o2 = (lone + 2) % 3;
        const p = cut(ids[lone], ids[o1], axis, c);
        const q = cut(ids[lone], ids[o2], axis, c);
        addSegment(set, p, q, base * (s % 5 === 2 ? 1.75 : 1));
      }
    }
  }
  return set;
}

/** Crater rims (bright), terrace and ring lines (mid), and the central peak's foot. */
export function buildRims(body: Body): LineSet {
  const set = lineSet();
  for (const f of body.features) {
    if (f.kind !== 0) continue;
    const deg = f.rad / DEG;
    const count = clamp(Math.round(f.rad * 66 * 1.4), 16, 120);
    addCurve(set, body, ringDirs(f, 1, count), LIFT.rim, deg > 6 ? 1.0 : 0.8, true);
    if (deg >= 5) addCurve(set, body, ringDirs(f, 1.07, count), LIFT.rim, 0.45, true);
    if (deg >= 3.2) addCurve(set, body, ringDirs(f, 1.3, count), LIFT.rim, 0.22, true);
    if (deg >= 4) addCurve(set, body, ringDirs(f, 0.64, Math.round(count * 0.7)), LIFT.rim, 0.44, true);
    if (deg >= 8) addCurve(set, body, ringDirs(f, 0.34, Math.round(count * 0.45)), LIFT.rim, 0.38, true);
    if (deg >= 6.5) addCurve(set, body, ringDirs(f, 0.8, Math.round(count * 0.85)), LIFT.rim, 0.28, true);
  }
  return set;
}

/** The boulders: small outlined blobs. */
export function buildBoulders(body: Body, seed: number): LineSet {
  const set = lineSet();
  const rnd = streamFor(seed, "asteroid:boulders");
  for (const f of body.features) {
    if (f.kind !== 1) continue;
    const phase = rnd() * TAU;
    addCurve(set, body, ringDirs(f, 0.92, 14, 0.16, phase), LIFT.boulder, 0.85, true);
    addCurve(set, body, ringDirs(f, 0.5, 8, 0.1, phase + 1), LIFT.boulder, 0.34, true);
  }
  return set;
}

/** Grooves and lineaments: fine near-parallel strands along long, gently bending arcs. */
export function buildGrooves(body: Body, seed: number): LineSet {
  const set = lineSet();
  const rnd = streamFor(seed, "asteroid:grooves");
  const count = 11;
  for (let g = 0; g < count; g++) {
    const a = unitOf(rnd);
    const t1 = tangent(a);
    const t2 = cross3(a, t1);
    const heading = rnd() * TAU;
    const along: Vec3 = [t1[0] * Math.cos(heading) + t2[0] * Math.sin(heading), t1[1] * Math.cos(heading) + t2[1] * Math.sin(heading), t1[2] * Math.cos(heading) + t2[2] * Math.sin(heading)];
    const side = cross3(a, along);
    const length = (34 + 70 * rnd()) * DEG;
    const bend = (rnd() - 0.5) * 0.5;
    const strands = 3 + Math.floor(rnd() * 3);
    const spacing = (0.45 + 0.4 * rnd()) * DEG;
    const steps = Math.max(24, Math.round(length / DEG / 1.4));
    for (let s = 0; s < strands; s++) {
      const off = (s - (strands - 1) / 2) * spacing;
      const dirs: Vec3[] = [];
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const ang = t * length;
        const lateral = off + bend * length * Math.sin(Math.PI * t) * 0.5;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        dirs.push(norm3([a[0] * ca + along[0] * sa + side[0] * lateral, a[1] * ca + along[1] * sa + side[1] * lateral, a[2] * ca + along[2] * sa + side[2] * lateral]));
      }
      const taper = 0.34 + 0.12 * (1 - Math.abs(s - (strands - 1) / 2) / Math.max(1, strands / 2));
      addCurve(set, body, dirs, LIFT.groove, taper, false);
    }
  }
  return set;
}

/** A faint, sparse star field on a far sphere: unit directions, brightness 0..1. */
export function buildStars(seed: number, count = 300): { dir: Float32Array; bright: Float32Array } {
  const rnd = streamFor(seed, "asteroid:stars");
  const dir = new Float32Array(count * 3);
  const bright = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    dir.set(unitOf(rnd), i * 3);
    bright[i] = 0.12 + 0.5 * Math.pow(rnd(), 2.2);
  }
  return { dir, bright };
}

/* ------------------------------------------------------------------------ tumble */

/**
 * The asteroid's attitude: a unit quaternion (body to world) and the angular velocity in the body frame.
 * It is a free rigid body (no torque), so the spin axis wobbles and precesses on its own, the way a real
 * non-principal-axis rotator does; it is never a simple turntable.
 */
export interface Tumble {
  q: [number, number, number, number]; // w, x, y, z
  w: [number, number, number];
}

export const MOTION = {
  /** Seconds for one turn on Full (60 to 90 s per vault; Calm: twice as long). */
  turnMin: 62,
  turnMax: 88,
  /** The wobble: spin about the short axis plus these shares of it about the other two. */
  wobbleX: 0.2,
  wobbleY: 0.13,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
  /** Hover: seconds-ish for the surface lines to brighten, ms for the latch. */
  hoverMs: 250,
};

/** Moments of inertia of a uniform ellipsoid with these half axes (per unit mass / 5). */
const IX = B2 + C2;
const IY = A2 + C2;
const IZ = A2 + B2;

/** Seconds for one turn at a vault seed. */
export const turnSeconds = (seed: number): number => MOTION.turnMin + (MOTION.turnMax - MOTION.turnMin) * streamFor(seed, "asteroid:turn")();

const qMul = (a: readonly number[], b: readonly number[]): [number, number, number, number] => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];

/** Rotate v by the unit quaternion q. */
export function rotate(q: readonly number[], v: ArrayLike<number>): Vec3 {
  const r = qMul(qMul(q, [0, v[0], v[1], v[2]]), [q[0], -q[1], -q[2], -q[3]]);
  return [r[1], r[2], r[3]];
}

/** The quaternion that turns unit vector a onto unit vector b. */
function qBetween(a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number, number] {
  const d = dot3(a, b);
  if (d < -0.999999) {
    const t = tangent(a);
    return [0, t[0], t[1], t[2]];
  }
  const c = cross3(a, b);
  const q: [number, number, number, number] = [1 + d, c[0], c[1], c[2]];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** The attitude at time zero for a vault: the angular momentum leans toward the viewer, the roll is the vault's own. */
export function initialTumble(seed: number): Tumble {
  const rnd = streamFor(seed, "asteroid:tumble");
  const omega = TAU / turnSeconds(seed);
  const w: [number, number, number] = [MOTION.wobbleX * omega * (rnd() < 0.5 ? -1 : 1), MOTION.wobbleY * omega * (rnd() < 0.5 ? -1 : 1), omega];
  const L = norm3([IX * w[0], IY * w[1], IZ * w[2]]);
  // The spin's angular momentum in the world: up, leaned 30 to 42 degrees toward the camera and a little to one side.
  const lean = (30 + 12 * rnd()) * DEG;
  const side = (rnd() - 0.5) * 0.5;
  const target = norm3([Math.sin(side) * Math.sin(lean), Math.cos(lean), Math.sin(lean) * Math.cos(side)]);
  const align = qBetween(L, target);
  const about = (a: number): [number, number, number, number] => [Math.cos(a / 2), target[0] * Math.sin(a / 2), target[1] * Math.sin(a / 2), target[2] * Math.sin(a / 2)];
  // Start with the long axis across the screen, pointing right and a little up or down, so the first view shows the elongated shape.
  let best = 0;
  let bestScore = Infinity;
  for (let d = 0; d < 360; d += 2) {
    const xw = rotate(qMul(about(d * DEG), align), [1, 0, 0]);
    const score = Math.abs(xw[2]) * 3 + Math.abs(Math.abs(xw[1]) - 0.22) + (xw[0] < 0 ? 5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = d * DEG;
    }
  }
  const jitter = (rnd() - 0.5) * 0.5;
  return { q: qMul(about(best + jitter), align), w };
}

type State = [number, number, number, number, number, number, number];
function deriv(s: State, out: State): void {
  const [qw, qx, qy, qz, wx, wy, wz] = s;
  out[0] = 0.5 * (-qx * wx - qy * wy - qz * wz);
  out[1] = 0.5 * (qw * wx + qy * wz - qz * wy);
  out[2] = 0.5 * (qw * wy - qx * wz + qz * wx);
  out[3] = 0.5 * (qw * wz + qx * wy - qy * wx);
  out[4] = ((IY - IZ) * wy * wz) / IX;
  out[5] = ((IZ - IX) * wz * wx) / IY;
  out[6] = ((IX - IY) * wx * wy) / IZ;
}

/** Advance the tumble by dt seconds (Runge-Kutta, in steps of at most 40 ms). Frame-rate independent. */
export function stepTumble(t: Tumble, dt: number): void {
  if (!(dt > 0)) return;
  const n = Math.max(1, Math.ceil(dt / 0.04));
  const h = dt / n;
  const s: State = [t.q[0], t.q[1], t.q[2], t.q[3], t.w[0], t.w[1], t.w[2]];
  const k1: State = [0, 0, 0, 0, 0, 0, 0];
  const k2: State = [0, 0, 0, 0, 0, 0, 0];
  const k3: State = [0, 0, 0, 0, 0, 0, 0];
  const k4: State = [0, 0, 0, 0, 0, 0, 0];
  const tmp: State = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    deriv(s, k1);
    for (let j = 0; j < 7; j++) tmp[j] = s[j] + 0.5 * h * k1[j];
    deriv(tmp, k2);
    for (let j = 0; j < 7; j++) tmp[j] = s[j] + 0.5 * h * k2[j];
    deriv(tmp, k3);
    for (let j = 0; j < 7; j++) tmp[j] = s[j] + h * k3[j];
    deriv(tmp, k4);
    for (let j = 0; j < 7; j++) s[j] += (h / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]);
    const l = Math.hypot(s[0], s[1], s[2], s[3]);
    for (let j = 0; j < 4; j++) s[j] /= l;
  }
  t.q = [s[0], s[1], s[2], s[3]];
  t.w = [s[4], s[5], s[6]];
}

/** The attitude after `seconds` of motion from the start (for tests and the debug hook). */
export function tumbleAt(seed: number, seconds: number): Tumble {
  const t = initialTumble(seed);
  stepTumble(t, seconds);
  return t;
}

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/** Move `value` toward `target` over a time constant, frame-rate independent (hover). */
export function approach(value: number, target: number, dtMs: number, tauMs: number): number {
  if (tauMs <= 0) return target;
  const v = target + (value - target) * Math.exp(-dtMs / tauMs);
  return Math.abs(v - target) < 1e-3 ? target : v;
}

/* ----------------------------------------------------------------------- layout */

export interface AsteroidRegion extends Region {
  /** The strip along the long axis, in world X. */
  x0: number;
  x1: number;
  area: number;
  center: Vec3;
  normal: Vec3;
}

export interface AsteroidLayout extends Layout {
  regions: AsteroidRegion[];
  body: Body;
  /** Outward surface normal at each note, and its radial unit direction. */
  normals: Float32Array;
  dirs: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const P1 = 1 / PLASTIC;
const P2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** The surface at plane coordinate x (the long axis) and angle phi round it: its point and unit direction, or null past a tip. */
export function onSlice(body: Body, x: number, phi: number): { p: number[]; n: Vec3 } | null {
  const k2 = 1 - (x / AST_A) ** 2;
  if (k2 <= 0.01) return null;
  const cu = Math.cos(phi);
  const sv = Math.sin(phi);
  const cross = Math.sqrt(k2) / Math.sqrt((cu * cu) / B2 + (sv * sv) / C2);
  let rho = Math.hypot(x, cross);
  let r = cross;
  for (let it = 0; it < 4; it++) {
    const n = radiusAt(body, x / rho, (r * cu) / rho, (r * sv) / rho);
    rho = n;
    const r2 = rho * rho - x * x;
    if (r2 <= 0.25) return null;
    r = Math.sqrt(r2);
  }
  const d = norm3([x, r * cu, r * sv]);
  return { p: [x, r * cu, r * sv], n: d };
}

/** Surface area per unit of X along the long axis: a cumulative table over [-L, L]. */
export function areaTable(body: Body, mesh: Mesh): { x0: number; x1: number; cdf: Float64Array; total: number } {
  const bins = 240;
  let lo = Infinity;
  let hi = -Infinity;
  for (let v = 0; v < mesh.pos.length; v += 3) {
    lo = Math.min(lo, mesh.pos[v]);
    hi = Math.max(hi, mesh.pos[v]);
  }
  const area = new Float64Array(bins);
  const P = mesh.pos;
  for (let t = 0; t < mesh.index.length; t += 3) {
    const a = mesh.index[t] * 3;
    const b = mesh.index[t + 1] * 3;
    const c = mesh.index[t + 2] * 3;
    const ux = P[b] - P[a];
    const uy = P[b + 1] - P[a + 1];
    const uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a];
    const vy = P[c + 1] - P[a + 1];
    const vz = P[c + 2] - P[a + 2];
    const s = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    const x = (P[a] + P[b] + P[c]) / 3;
    area[clamp(Math.floor(((x - lo) / (hi - lo)) * bins), 0, bins - 1)] += s;
  }
  const cdf = new Float64Array(bins + 1);
  for (let i = 0; i < bins; i++) cdf[i + 1] = cdf[i] + area[i];
  return { x0: lo, x1: hi, cdf, total: cdf[bins] };
}

/** The X at which a share u (0..1) of the surface area lies to the left. */
export function xAtShare(table: ReturnType<typeof areaTable>, u: number): number {
  const target = clamp(u, 0, 1) * table.total;
  const bins = table.cdf.length - 1;
  let lo = 0;
  let hi = bins;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table.cdf[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = table.cdf[lo + 1] - table.cdf[lo] || 1;
  const f = (target - table.cdf[lo]) / span;
  return table.x0 + ((lo + f) / bins) * (table.x1 - table.x0);
}

/** Strips along the long axis, the biggest folder in the middle, then outward by turns. Shares of the area, in order from -X to +X. */
export function stripShares(counts: readonly number[]): { u0: number; u1: number }[] {
  const g = counts.length;
  if (g === 0) return [];
  const total = counts.reduce((s, c) => s + c, 0) || 1;
  const raw = counts.map((c) => 0.4 / g + (0.6 * c) / total);
  const norm = raw.reduce((s, v) => s + v, 0);
  const order: number[] = [];
  for (let k = 0; k < g; k++) {
    const half = Math.ceil(k / 2);
    const slot = k === 0 ? 0 : k % 2 === 1 ? half : -half;
    order.push(slot);
  }
  // order[k] is the strip index (by size rank) at slot position; place rank k at its slot, sorted by slot.
  const ranked = counts.map((_, k) => k).sort((a, b) => order[a] - order[b]);
  const out: { u0: number; u1: number }[] = new Array(g);
  let at = 0;
  for (const k of ranked) {
    const share = raw[k] / norm;
    out[k] = { u0: at, u1: at + share };
    at += share;
  }
  return out;
}

export function computeAsteroidLayout(graph: GraphData, seed: number, body: Body = buildBody(seed), mesh: Mesh = buildMesh(body, 120, 60)): AsteroidLayout {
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
  const dirs = new Float32Array(n * 3);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: AsteroidRegion[] = [];
  const anchors: RegionAnchor[] = [];
  const table = areaTable(body, mesh);
  const spacing = n > 0 ? Math.sqrt(table.total / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `asteroid:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const strips = stripShares(groups.map((g) => g.count));

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, dir: ArrayLike<number>): void => {
    const p = surfaceAt(body, dir, NOTE_LIFT);
    positions.set(p, i * 3);
    dirs.set([dir[0], dir[1], dir[2]], i * 3);
    normals.set(surfaceNormal(body, dir), i * 3);
  };

  const giant = body.features[body.giant];
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const t1 = tangent(giant.c);
    const t2 = cross3(giant.c, t1);
    const phase = streamFor(seed, "asteroid:core")() * TAU;
    list.forEach((i, k) => {
      const alpha = giant.rad * 0.8 * Math.sqrt((k + 0.5) / m);
      const th = phase + k * GOLDEN;
      const sa = Math.sin(alpha);
      const ca = Math.cos(alpha);
      const cs = Math.cos(th);
      const sn = Math.sin(th);
      put(i, norm3([giant.c[0] * ca + (t1[0] * cs + t2[0] * sn) * sa, giant.c[1] * ca + (t1[1] * cs + t2[1] * sn) * sa, giant.c[2] * ca + (t1[2] * cs + t2[2] * sn) * sa]));
    });
  }

  groups.forEach((group, g) => {
    const strip = strips[g];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `asteroid-strip:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    let k = 0;
    let lead = 0;
    list.forEach((i, rank) => {
      let hit: { p: number[]; n: Vec3 } | null = null;
      // Crater floors are avoided; a strip that lies wholly inside one (at a tip) has to use them after a while.
      for (let guard = 0; guard < 900 && !hit; guard++, k++) {
        const u = strip.u0 + (strip.u1 - strip.u0) * ((o1 + 0.5 + k * P1) % 1);
        const x = xAtShare(table, u);
        const phi = TAU * ((o2 + 0.5 + k * P2) % 1);
        const s = onSlice(body, x, phi);
        if (s && Math.abs(surfaceAt(body, s.n)[0] - x) < 1 && (guard >= 300 || !inCrater(body, s.n, 1.25))) hit = s;
      }
      k++;
      // At a sharp tip no place passes the checks above: spread the notes around the strip all the same, never on one point.
      for (let t = 0; t < 60 && !hit; t++) {
        const a = rank + t * list.length;
        hit = onSlice(body, xAtShare(table, strip.u0 + (strip.u1 - strip.u0) * ((o1 + 0.5 + a * P1) % 1)), TAU * ((o2 + 0.5 + a * P2) % 1));
      }
      if (!hit) {
        const a = rank * GOLDEN + o2 * TAU; // each folder starts at its own angle: two can share a tip
        const away = 0.1 * Math.sqrt(rank + 0.3 + o1);
        const n = norm3([strip.u0 + strip.u1 < 1 ? -1 : 1, away * Math.cos(a), away * Math.sin(a)]);
        hit = { p: surfaceAt(body, n), n };
      }
      put(i, hit.n);
      regionIndex[i] = g;
      if (rank === 0) lead = Math.atan2(hit.p[2], hit.p[1]);
    });
    const xm = xAtShare(table, (strip.u0 + strip.u1) / 2);
    const mid = onSlice(body, xm, lead) ?? { p: [xm, 0, 0], n: [1, 0, 0] as Vec3 };
    const sp = surfaceAt(body, mid.n);
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      x0: xAtShare(table, strip.u0),
      x1: xAtShare(table, strip.u1),
      area: (strip.u1 - strip.u0) * table.total,
      center: [sp[0], sp[1], sp[2]],
      normal: mid.n,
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
    const p = surfaceAt(body, region.normal, 4);
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [p[0], p[1], p[2]] });
  });
  if (hasCore) {
    const p = surfaceAt(body, giant.c, 4);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [p[0], p[1], p[2]] });
  }

  return {
    radius: AST_RADIUS,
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
    body,
    normals,
    dirs,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
  };
}

/** Which region lies under a point of the body's frame: its index, -1 inside the giant crater (the core), null for none. */
export function regionAt(layout: AsteroidLayout, x: number, dir: ArrayLike<number>): number | null {
  const giant = layout.body.features[layout.body.giant];
  if (layout.hasCore && angleBetween(giant.c, dir) < giant.rad * 1.05) return -1;
  const rs = layout.regions;
  if (!rs.length) return null;
  for (let r = 0; r < rs.length; r++) if (x >= rs[r].x0 && x <= rs[r].x1) return r;
  let best = 0;
  let gap = Infinity;
  rs.forEach((r, k) => {
    const d = Math.min(Math.abs(x - r.x0), Math.abs(x - r.x1));
    if (d < gap) {
      gap = d;
      best = k;
    }
  });
  return best;
}

/* ------------------------------------------------------------------------ links */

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

/** The angle (radians) between two notes' directions. */
export function arcAngle(layout: AsteroidLayout, a: number, b: number): number {
  const D = layout.dirs;
  return Math.acos(clamp(D[a * 3] * D[b * 3] + D[a * 3 + 1] * D[b * 3 + 1] + D[a * 3 + 2] * D[b * 3 + 2], -1, 1));
}

export function asteroidSegments(layout: AsteroidLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((4 + arcAngle(layout, a, b) / DEG / 3.2) * share), 3, 34);
}

/** The arc's height above the surface (world units) at its middle, for an angle between its ends. */
export const arcHeight = (angle: number): number => AST_A * (0.01 + 0.06 * Math.sin(angle / 2) ** 2);

/** Calls emit once per segment of the arc from note a to note b, riding the surface and rising in a smooth arch. */
export function eachAsteroidSegment(layout: AsteroidLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = asteroidSegments(layout, a, b)): void {
  const D = layout.dirs;
  const ua = [D[a * 3], D[a * 3 + 1], D[a * 3 + 2]];
  const ub = [D[b * 3], D[b * 3 + 1], D[b * 3 + 2]];
  const omega = arcAngle(layout, a, b);
  const sinO = Math.sin(omega);
  const height = arcHeight(omega);
  const at = (t: number): number[] => {
    let k0: number;
    let k1: number;
    if (sinO < 1e-4) {
      k0 = 1 - t;
      k1 = t;
    } else {
      k0 = Math.sin((1 - t) * omega) / sinO;
      k1 = Math.sin(t * omega) / sinO;
    }
    let x = ua[0] * k0 + ub[0] * k1;
    let y = ua[1] * k0 + ub[1] * k1;
    let z = ua[2] * k0 + ub[2] * k1;
    if (Math.hypot(x, y, z) < 1e-6) {
      x = -ua[2];
      y = 0;
      z = ua[0];
    }
    const l = Math.hypot(x, y, z) || 1;
    return surfaceAt(layout.body, [x / l, y / l, z / l], NOTE_LIFT + 1.2 + height * Math.sin(Math.PI * t));
  };
  let prev = [layout.positions[a * 3], layout.positions[a * 3 + 1], layout.positions[a * 3 + 2]];
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? [layout.positions[b * 3], layout.positions[b * 3 + 1], layout.positions[b * 3 + 2]] : at(i / segments);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.22, 0.12, 0.08]; // within a folder, between folders, to the core

/** The links' buffers. Thinned links keep their range with no vertices. shape: long arcs fade toward their middle. */
export function buildAsteroidLinks(layout: AsteroidLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = asteroidSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      const dip = 0.75 * smoothstep(0.5, 2.0, arcAngle(layout, a, b));
      const segments = plan[k];
      let j = 0;
      eachAsteroidSegment(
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

/** Ray against the base ellipsoid grown by `grow`, in the body's frame: the hit point or null. */
export function rayHit(origin: ArrayLike<number>, dir: ArrayLike<number>, grow = 1.04): Vec3 | null {
  const a = AST_A * grow;
  const b = AST_B * grow;
  const c = AST_C * grow;
  const ox = origin[0] / a;
  const oy = origin[1] / b;
  const oz = origin[2] / c;
  const dx = dir[0] / a;
  const dy = dir[1] / b;
  const dz = dir[2] / c;
  const qa = dx * dx + dy * dy + dz * dz;
  const qb = ox * dx + oy * dy + oz * dz;
  const qc = ox * ox + oy * oy + oz * oz - 1;
  const disc = qb * qb - qa * qc;
  if (disc < 0) return null;
  const t = (-qb - Math.sqrt(disc)) / qa;
  if (t < 0) return null;
  return [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
}
