// Terra, the dense layers: ocean-current streamlines (evenly spaced, after Jupiter's belts), topographic
// contour hatching over the land, polar ice rings and the faint fixed starfield. Pure maths (no three.js,
// no DOM): deterministic per vault seed, so the tests run it in plain node.
// @ts-ignore TS5097
import { CELL, COLS, RANGES, ROWS, land } from "./earth-geo.ts";
// @ts-ignore TS5097
import { DEG, EARTH_R, LIFTS, unit, type LineSet } from "./earth.ts";
// @ts-ignore TS5097
import { clamp, smoothstep } from "./jupiter.ts";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";

/* ------------------------------------------------------------------ ocean currents */

const wrap = (d: number): number => (d >= -180 && d < 180 ? d : ((((d + 180) % 360) + 360) % 360) - 180);

interface Gyre {
  lon: number;
  lat: number;
  rx: number; // half width in degrees of arc
  ry: number;
  /** +1 clockwise seen from above the pole (the northern subtropical gyres), -1 the other way. */
  turn: number;
  strength: number;
}

// Stream function bumps: each is one basin-wide gyre. The western side is squeezed, so the boundary current
// (Gulf Stream, Kuroshio, Agulhas, Brazil, East Australian) is narrow and fast.
const GYRES: Gyre[] = [
  { lon: -45, lat: 30, rx: 34, ry: 16, turn: 1, strength: 1 }, // North Atlantic
  { lon: -22, lat: -27, rx: 28, ry: 14, turn: -1, strength: 0.8 }, // South Atlantic
  { lon: 180, lat: 29, rx: 52, ry: 16, turn: 1, strength: 1 }, // North Pacific
  { lon: -125, lat: -28, rx: 52, ry: 15, turn: -1, strength: 0.85 }, // South Pacific
  { lon: 82, lat: -27, rx: 34, ry: 14, turn: -1, strength: 0.85 }, // South Indian
  { lon: -42, lat: 56, rx: 22, ry: 9, turn: -1, strength: 0.6 }, // North Atlantic subpolar
  { lon: -172, lat: 52, rx: 28, ry: 7, turn: -1, strength: 0.6 }, // Gulf of Alaska
  { lon: 70, lat: 10, rx: 17, ry: 8, turn: 1, strength: 0.4 }, // Arabian Sea monsoon gyre
  { lon: 150, lat: -48, rx: 30, ry: 6, turn: 1, strength: 0.3 }, // Southern Ocean eddy
];

/** The stream function at a point (an arbitrary unit): its curl-free perpendicular is the current. */
function psi(lon: number, lat: number): number {
  let s = 0;
  for (const g of GYRES) {
    let dx = wrap(lon - g.lon) * Math.cos(lat * DEG);
    const dy = lat - g.lat;
    // The west side is steeper: a narrow, strong boundary current.
    const rx = dx < 0 ? g.rx * 0.45 : g.rx * 1.25;
    dx = dx / rx;
    const q = dx * dx + (dy / g.ry) ** 2;
    if (q < 9) s += g.turn * g.strength * Math.exp(-q);
  }
  // Mesoscale meanders and eddies: the streamlines wander instead of closing into neat ovals.
  s += 0.09 * (noise(7, lon * 1.5, lat * 1.5) - 0.5) + 0.05 * (noise(19, lon * 3.1, lat * 3.1) - 0.5);
  return s;
}

/** Eastward and northward current at a point (degrees of arc per unit), and its speed. */
function rawCurrent(lon: number, lat: number, out: number[]): number[] {
  const e = 0.35;
  const dpdx = (psi(lon + e, lat) - psi(lon - e, lat)) / (2 * e); // per degree of longitude
  const dpdy = (psi(lon, lat + e) - psi(lon, lat - e)) / (2 * e);
  // Gyres: u = -dpsi/dy, v = dpsi/dx (per metric degree).
  let u = -dpdy * 14;
  let v = (dpdx * 14) / Math.max(0.2, Math.cos(lat * DEG));
  // Zonal currents: the circumpolar current, the equatorial westward flow and the countercurrent.
  u += 1.15 * Math.exp(-(((lat + 57) / 6.5) ** 2));
  const al = Math.abs(lat);
  u -= 0.5 * Math.exp(-(((al - 15) / 8) ** 2)); // the trades' westward drift
  u += 0.42 * Math.exp(-(((al - 43) / 7) ** 2)); // the westerlies' eastward drift
  u -= 0.55 * Math.exp(-((lat / 7) ** 2));
  u += 0.4 * Math.exp(-(((lat - 6) / 2.6) ** 2));
  out[0] = u;
  out[1] = v;
  out[2] = Math.hypot(u, v);
  return out;
}

// The field is sampled lazily on a half-degree lattice and interpolated: smooth, and each node costs once.
const GS = 1.5; // degrees between nodes
const GC = 360 / GS;
const GR = 180 / GS;
const GU = new Float32Array((GC + 1) * (GR + 1));
const GV = new Float32Array((GC + 1) * (GR + 1));
const GK = new Uint8Array((GC + 1) * (GR + 1));
const tmp = [0, 0, 0];
function node(c: number, r: number): number {
  const i = r * (GC + 1) + c;
  if (!GK[i]) {
    rawCurrent(-180 + c * GS, -90 + r * GS, tmp);
    GU[i] = tmp[0];
    GV[i] = tmp[1];
    GK[i] = 1;
  }
  return i;
}

/** Eastward and northward current at a point (degrees of arc per unit), and its speed. */
export function current(lon: number, lat: number, out: number[] = [0, 0, 0]): number[] {
  const x = (wrap(lon) + 180) / GS;
  const y = clamp((lat + 90) / GS, 0, GR - 1e-6);
  const c = Math.floor(x);
  const r = Math.floor(y);
  const fx = x - c;
  const fy = y - r;
  const i00 = node(c, r);
  const i10 = node(c + 1, r);
  const i01 = node(c, r + 1);
  const i11 = node(c + 1, r + 1);
  const u = (GU[i00] * (1 - fx) + GU[i10] * fx) * (1 - fy) + (GU[i01] * (1 - fx) + GU[i11] * fx) * fy;
  const v = (GV[i00] * (1 - fx) + GV[i10] * fx) * (1 - fy) + (GV[i01] * (1 - fx) + GV[i11] * fx) * fy;
  out[0] = u;
  out[1] = v;
  out[2] = Math.hypot(u, v);
  return out;
}

export interface Stream {
  /** Longitude, latitude pairs (degrees). */
  lonlat: number[];
  speed: number[];
}

export interface OceanLines {
  pos: number[];
  alpha: number[];
  along: number[];
  phase: number[];
  lines: number;
}

const OCEAN_MIN = -66;
const OCEAN_MAX = 76;
const STEP = 0.9; // degrees of arc between points
const SEP = 0.64; // degrees of arc between neighbouring lines
const SEED = 2.2; // seed lattice spacing, in SEP
const TEST = 0.5; // a line stops when it comes closer than this fraction of SEP to another

/**
 * Evenly spaced streamlines of the current over the open ocean (Jobard and Lefer's scheme, on the unit
 * sphere): seeds are tried in a jittered lattice, a seed is accepted when no line is within SEP of it, and
 * each line is traced both ways until it meets land, another line or the ice. Faster currents are brighter.
 */
export function buildOcean(seed: number): OceanLines {
  const rnd = streamFor(seed, "earth:ocean");
  const raster = land();
  const isSea = (lon: number, lat: number): boolean => {
    if (lat < OCEAN_MIN || lat > OCEAN_MAX) return false;
    const col = Math.min(COLS - 1, Math.floor((wrap(lon) + 180) / CELL));
    const row = Math.floor((lat + 90) / CELL);
    // Keep a quarter degree off the shore, so the coast stays the brightest and cleanest line.
    for (const [dc, dr] of SHORE) {
      const c = (col + dc + COLS) % COLS;
      const r = clamp(row + dr, 0, ROWS - 1);
      if (raster[r * COLS + c] !== 0) return false;
    }
    return true;
  };
  // Spatial hash on the sphere: cells of SEP degrees, keyed by the unit vector.
  const cell = SEP * DEG;
  const grid = new Map<number, number[]>(); // key -> point indices
  const px: number[] = [];
  const py: number[] = [];
  const pz: number[] = [];
  const pline: number[] = [];
  const pidx: number[] = [];
  const key = (x: number, y: number, z: number): number => {
    const a = Math.floor((x + 1) / cell);
    const b = Math.floor((y + 1) / cell);
    const c = Math.floor((z + 1) / cell);
    return (a * 4096 + b) * 4096 + c;
  };
  const near = (v: number[], dist: number, line: number, idx: number): boolean => {
    const d2 = dist * dist * DEG * DEG;
    const span = Math.ceil(dist / SEP);
    const a = Math.floor((v[0] + 1) / cell);
    const b = Math.floor((v[1] + 1) / cell);
    const c = Math.floor((v[2] + 1) / cell);
    for (let i = -span; i <= span; i++) {
      for (let j = -span; j <= span; j++) {
        for (let k = -span; k <= span; k++) {
          const list = grid.get(((a + i) * 4096 + (b + j)) * 4096 + (c + k));
          if (!list) continue;
          for (const p of list) {
            if (pline[p] === line && Math.abs(pidx[p] - idx) < 10) continue;
            const dx = px[p] - v[0];
            const dy = py[p] - v[1];
            const dz = pz[p] - v[2];
            if (dx * dx + dy * dy + dz * dz < d2) return true;
          }
        }
      }
    }
    return false;
  };
  const insert = (v: number[], line: number, idx: number): void => {
    const p = px.length;
    px.push(v[0]);
    py.push(v[1]);
    pz.push(v[2]);
    pline.push(line);
    pidx.push(idx);
    const k = key(v[0], v[1], v[2]);
    const list = grid.get(k);
    if (list) list.push(p);
    else grid.set(k, [p]);
  };

  // Distance to land in degrees (chamfer over the raster): the streamlines dim to half within ~300 km of a coast.
  const dist = new Float32Array(COLS * ROWS);
  for (let i = 0; i < dist.length; i++) dist[i] = raster[i] === 0 ? 999 : 0;
  const relax = (i: number, j: number, w: number): void => {
    if (dist[j] + w < dist[i]) dist[i] = dist[j] + w;
  };
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      const l = c === 0 ? COLS - 1 : c - 1;
      relax(i, r * COLS + l, 1);
      if (r > 0) {
        relax(i, i - COLS, 1);
        relax(i, (r - 1) * COLS + l, 1.41);
        relax(i, (r - 1) * COLS + ((c + 1) % COLS), 1.41);
      }
    }
  }
  for (let r = ROWS - 1; r >= 0; r--) {
    for (let c = COLS - 1; c >= 0; c--) {
      const i = r * COLS + c;
      const rr = (c + 1) % COLS;
      relax(i, r * COLS + rr, 1);
      if (r + 1 < ROWS) {
        relax(i, i + COLS, 1);
        relax(i, (r + 1) * COLS + rr, 1.41);
        relax(i, (r + 1) * COLS + (c === 0 ? COLS - 1 : c - 1), 1.41);
      }
    }
  }
  const shore = (lon: number, lat: number): number => {
    const col = Math.min(COLS - 1, Math.floor((wrap(lon) + 180) / CELL));
    const row = clamp(Math.floor((lat + 90) / CELL), 0, ROWS - 1);
    return 0.5 + 0.5 * smoothstep(0, 2.7, dist[row * COLS + col] * CELL);
  };
  const out: OceanLines = { pos: [], alpha: [], along: [], phase: [], lines: 0 };
  const flow = [0, 0, 0];
  const R = EARTH_R + 0.5;
  // Trace one way from (lon, lat); returns the points visited (not including the start).
  const trace = (lon0: number, lat0: number, dir: number, line: number): { lon: number; lat: number; speed: number }[] => {
    const pts: { lon: number; lat: number; speed: number }[] = [];
    let lon = lon0;
    let lat = lat0;
    let lastU = 0;
    let lastV = 0;
    for (let i = 1; i < 520; i++) {
      current(lon, lat, flow);
      const sp = flow[2];
      if (sp < 0.04) break;
      let du = (flow[0] / sp) * dir;
      let dv = (flow[1] / sp) * dir;
      if (i > 1 && du * lastU + dv * lastV < -0.3) break; // a sharp reversal: a stagnation point
      lastU = du;
      lastV = dv;
      // Midpoint step, so the curve stays smooth where the flow bends.
      const mlon = lon + (du * STEP * 0.5) / Math.max(0.2, Math.cos(lat * DEG));
      const mlat = lat + dv * STEP * 0.5;
      current(mlon, mlat, flow);
      const sp2 = flow[2] || 1;
      du = (flow[0] / sp2) * dir;
      dv = (flow[1] / sp2) * dir;
      lon = wrap(lon + (du * STEP) / Math.max(0.2, Math.cos(lat * DEG)));
      lat += dv * STEP;
      if (!isSea(lon, lat)) break;
      const v = unit(lon, lat);
      if (near(v, SEP * TEST, line, dir * i)) break;
      insert(v, line, dir * i);
      pts.push({ lon, lat, speed: sp2 });
    }
    return pts;
  };

  // Seeds: a jittered lattice, visited in a shuffled order so no direction is favoured.
  const seeds: number[] = [];
  const lat0 = OCEAN_MIN;
  const rows = Math.floor((OCEAN_MAX - lat0) / (SEP * SEED));
  for (let r = 0; r <= rows; r++) {
    const lat = lat0 + r * SEP * SEED;
    const cols = Math.max(1, Math.round((360 * Math.cos(lat * DEG)) / (SEP * SEED)));
    for (let c = 0; c < cols; c++) seeds.push(-180 + ((c + rnd()) * 360) / cols, lat + (rnd() - 0.5) * SEP * 0.5);
  }
  const order: number[] = Array.from({ length: seeds.length / 2 }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  let line = 0;
  for (const s of order) {
    const lon = seeds[s * 2];
    const lat = seeds[s * 2 + 1];
    if (!isSea(lon, lat)) continue;
    const v = unit(lon, lat);
    if (near(v, SEP, -1, 0)) continue;
    line++;
    insert(v, line, 0);
    const back = trace(lon, lat, -1, line).reverse();
    const fwd = trace(lon, lat, 1, line);
    current(lon, lat, flow);
    const all = [...back, { lon, lat, speed: flow[2] }, ...fwd];
    if (all.length < 7) continue;
    // Emit: brighter where the current is fast, tapering to nothing at both ends.
    let along = 0;
    let prev: number[] | null = null;
    const phase = rnd();
    out.lines++;
    all.forEach((p, i) => {
      const q = unit(p.lon, p.lat).map((c) => c * R);
      if (prev) {
        const t = (i - 0.5) / (all.length - 1);
        const a = alphaFor(p.speed, t) * shore(p.lon, p.lat);
        along += Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]);
        out.pos.push(prev[0], prev[1], prev[2], q[0], q[1], q[2]);
        out.alpha.push(a, a);
        out.along.push(along - Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]), along);
        out.phase.push(phase, phase);
      }
      prev = q;
    });
  }
  return out;
}

/** Jupiter's range: 0.17 on the quiet belts up to 0.46 in the zones; the currents use 0.10 to 0.44. */
function alphaFor(speed: number, t: number): number {
  const fast = smoothstep(0.08, 1.1, speed);
  const taper = Math.sin(Math.PI * clamp(t, 0, 1)) ** 0.6;
  return Math.min(0.5, 0.2 + 0.32 * fast) * taper;
}

/* ------------------------------------------------------------------------ land */

/** A smooth value-noise lattice in [0, 1] (periodic in longitude), for the plains' gentle swell. */
function noise(seed: number, lon: number, lat: number): number {
  const f = (x: number, y: number): number => {
    let h = Math.imul(x + 1013, 374761393) ^ Math.imul(y + 7919, 668265263) ^ Math.imul(seed | 0, 2246822519);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const x = (lon + 180) / 9;
  const y = (lat + 90) / 9;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const sx = (x - x0) * (x - x0) * (3 - 2 * (x - x0));
  const sy = (y - y0) * (y - y0) * (3 - 2 * (y - y0));
  const w = 40; // 360 / 9
  const a = f(x0 % w, y0);
  const b = f((x0 + 1) % w, y0);
  const c = f(x0 % w, y0 + 1);
  const d = f((x0 + 1) % w, y0 + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

const PLATEAUS = [
  { lon: 88, lat: 33, rx: 13, ry: 5, h: 0.34 }, // Tibet
  { lon: -110, lat: 38, rx: 7, ry: 6, h: 0.2 }, // the Great Basin
  { lon: -67, lat: -19, rx: 4, ry: 5, h: 0.22 }, // the Altiplano
  { lon: 38, lat: 8, rx: 8, ry: 7, h: 0.18 }, // Ethiopia and East Africa
  { lon: 22, lat: -22, rx: 10, ry: 8, h: 0.1 }, // the southern plateau
  { lon: -40, lat: 72, rx: 14, ry: 9, h: 0.3 }, // the Greenland ice sheet
  { lon: 105, lat: 46, rx: 14, ry: 5, h: 0.12 }, // Mongolia
  { lon: 48, lat: 25, rx: 8, ry: 6, h: 0.06 }, // Arabia
];

const rangeLines = RANGES.map((r) => {
  const pts: [number, number][] = [];
  for (let i = 0; i < r.pts.length; i += 2) pts.push([r.pts[i], r.pts[i + 1]]);
  return { pts, width: r.width, strength: r.strength };
});

/** Distance in degrees of arc from a point to a polyline, with longitude scaled by the latitude. */
function toLine(lon: number, lat: number, pts: [number, number][], reach: number): number {
  const k = Math.cos(lat * DEG);
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const ay = pts[i][1] - lat;
    const by = pts[i + 1][1] - lat;
    if ((ay > reach && by > reach) || (ay < -reach && by < -reach)) continue;
    const ax = wrap(pts[i][0] - lon) * k;
    const bx = wrap(pts[i + 1][0] - lon) * k;
    if ((ax > reach && bx > reach) || (ax < -reach && bx < -reach)) continue;
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy || 1;
    const t = clamp(-(ax * dx + ay * dy) / len, 0, 1);
    best = Math.min(best, Math.hypot(ax + dx * t, ay + dy * t));
  }
  return best;
}

const SHORE: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

/** Elevation in [0, 1.2] over a half-degree cell grid; -1 over the sea. Mountains stand steeply. */
export function elevation(seed: number): Float32Array {
  const raster = land();
  const h = new Float32Array(COLS * ROWS).fill(-1);
  // Distance to the sea, in cells: two chamfer passes (forward, then backward).
  const d = new Float32Array(COLS * ROWS);
  for (let i = 0; i < d.length; i++) d[i] = raster[i] === 0 ? 0 : 999;
  for (let r = 1; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      if (d[i] === 0) continue;
      const l = c === 0 ? COLS - 1 : c - 1;
      const rr = (c + 1) % COLS;
      d[i] = Math.min(d[i], d[i - COLS] + 1, d[r * COLS + l] + 1, d[(r - 1) * COLS + l] + 1.41, d[(r - 1) * COLS + rr] + 1.41);
    }
  }
  for (let r = ROWS - 2; r >= 0; r--) {
    for (let c = COLS - 1; c >= 0; c--) {
      const i = r * COLS + c;
      if (d[i] === 0) continue;
      const l = c === 0 ? COLS - 1 : c - 1;
      const rr = (c + 1) % COLS;
      d[i] = Math.min(d[i], d[i + COLS] + 1, d[r * COLS + rr] + 1, d[(r + 1) * COLS + l] + 1.41, d[(r + 1) * COLS + rr] + 1.41);
    }
  }
  const s = (seed >>> 0) % 997;
  // Only the nearest ranges matter for a cell: cull by a bounding box.
  const boxes = rangeLines.map((r) => {
    const lons = r.pts.map((p) => p[0]);
    const lats = r.pts.map((p) => p[1]);
    const pad = r.width * 3.2 + 1;
    return { r, lon0: Math.min(...lons) - pad, lon1: Math.max(...lons) + pad, lat0: Math.min(...lats) - pad, lat1: Math.max(...lats) + pad };
  });
  for (let row = 0; row < ROWS; row++) {
    const lat = -90 + (row + 0.5) * CELL;
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col;
      if (raster[i] === 0) continue;
      const lon = -180 + (col + 0.5) * CELL;
      let v = 0.04 + 0.16 * (1 - Math.exp(-d[i] / 16));
      v += 0.15 * (noise(s, lon, lat) - 0.5) + 0.08 * (noise(s + 31, lon * 2.3, lat * 2.3) - 0.5) + 0.04 * (noise(s + 77, lon * 5.1, lat * 5.1) - 0.5);
      for (const p of PLATEAUS) {
        const dx = (wrap(lon - p.lon) * Math.cos(lat * DEG)) / p.rx;
        const dy = (lat - p.lat) / p.ry;
        const q = dx * dx + dy * dy;
        if (q < 9) v += p.h * Math.exp(-q);
      }
      for (const b of boxes) {
        if (lat < b.lat0 || lat > b.lat1 || lon < b.lon0 || lon > b.lon1) continue;
        const dist = toLine(lon, lat, b.r.pts, b.r.width * 5 + 0.5) / (b.r.width * 1.7);
        if (dist < 3) v += 0.85 * b.r.strength * Math.exp(-dist * dist);
      }
      h[i] = clamp(v, 0.02, 1.4);
    }
  }
  return h;
}

/**
 * Topographic hatching: marching squares over the elevation at evenly spaced levels. Steep ground packs the
 * lines together, so ranges read as dense hatching and plains as a few wide swells. Skips the ice sheet of
 * Antarctica (rings take it) and the half-degree next to a shore (the coast stays the brightest line).
 */
const LEVEL = 0.03; // elevation between contour lines
const CASES: number[][] = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2], [2, 3], [0, 2], [0, 3, 1, 2], [1, 2], [3, 1], [0, 1], [3, 0], [],
];

export function buildContours(seed: number): LineSet {
  const set: LineSet = { pos: [], alpha: [] };
  const h = elevation(seed);
  const raster = land();
  const R = EARTH_R + LIFTS.relief;
  const levels: number[] = [];
  for (let v = 0.04; v < 1.3; v += LEVEL) levels.push(v);
  const first = levels[0];
  // Interior cells: land (and not the ice sheet) at every corner.
  const mask = new Uint8Array(COLS * ROWS);
  for (let i = 0; i < mask.length; i++) mask[i] = raster[i] !== 0 && raster[i] !== 5 ? 1 : 0;
  const cx = [0, 0];
  // Where the level crosses an edge of the cell whose lower-left corner is (lon, lat): into cx.
  const cross = (k: number, level: number, lon: number, lat: number, v0: number, v1: number, v2: number, v3: number): void => {
    if (k === 0) {
      cx[0] = lon + CELL * ((level - v0) / (v1 - v0));
      cx[1] = lat;
    } else if (k === 1) {
      cx[0] = lon + CELL;
      cx[1] = lat + CELL * ((level - v1) / (v2 - v1));
    } else if (k === 2) {
      cx[0] = lon + CELL * ((level - v3) / (v2 - v3));
      cx[1] = lat + CELL;
    } else {
      cx[0] = lon;
      cx[1] = lat + CELL * ((level - v0) / (v3 - v0));
    }
  };
  const a3 = [0, 0, 0];
  const b3 = [0, 0, 0];
  for (let r = 0; r + 1 < ROWS; r++) {
    const row = r * COLS;
    const up = row + COLS;
    for (let c = 0; c < COLS; c++) {
      const c1 = c + 1 === COLS ? 0 : c + 1;
      if (!(mask[row + c] & mask[row + c1] & mask[up + c] & mask[up + c1])) continue;
      const v0 = h[row + c]; // bottom-left
      const v1 = h[row + c1]; // bottom-right
      const v2 = h[up + c1]; // top-right
      const v3 = h[up + c]; // top-left
      const lo = Math.min(v0, v1, v2, v3);
      const hi = Math.max(v0, v1, v2, v3);
      if (hi < first) continue;
      const lon = -180 + (c + 0.5) * CELL;
      const lat = -90 + (r + 0.5) * CELL;
      // Steep cells draw only every few levels, so packed ranges stay separate hairlines and never merge into grey.
      const stride = Math.max(1, Math.ceil((hi - lo) / LEVEL / 1.4));
      const crowd = 1;
      for (let li = Math.max(0, Math.ceil((lo - first) / LEVEL)); li < levels.length; li++) {
        const level = levels[li];
        if (level > hi) break;
        if (li % stride !== 0) continue;
        const code = (v0 > level ? 1 : 0) | (v1 > level ? 2 : 0) | (v2 > level ? 4 : 0) | (v3 > level ? 8 : 0);
        const list = CASES[code];
        if (list.length === 0) continue;
        // Fainter on the lowlands, stronger on the high ground; steep cells (many levels in one) are
        // dimmed so packed ranges stay fine hatching and never merge into a bright smear.
        const a = (0.4 + 0.3 * smoothstep(0.1, 0.9, level)) * crowd;
        for (let k = 0; k < list.length; k += 2) {
          cross(list[k], level, lon, lat, v0, v1, v2, v3);
          unit(cx[0], cx[1], a3);
          cross(list[k + 1], level, lon, lat, v0, v1, v2, v3);
          unit(cx[0], cx[1], b3);
          set.pos.push(a3[0] * R, a3[1] * R, a3[2] * R, b3[0] * R, b3[1] * R, b3[2] * R);
          set.alpha.push(a, a);
        }
      }
    }
  }
  return set;
}

/* ------------------------------------------------------------------------- ice */

/** Fine concentric rings round both poles (the ice caps), broken into dashes, thinning toward the rim. */
export function buildIce(seed: number): LineSet {
  const set: LineSet = { pos: [], alpha: [] };
  const rnd = streamFor(seed, "earth:ice");
  const raster = land();
  const R = EARTH_R + LIFTS.relief + 0.05;
  const onLand = (lon: number, lat: number): number => {
    const col = Math.min(COLS - 1, Math.floor((wrap(lon) + 180) / CELL));
    const row = clamp(Math.floor((lat + 90) / CELL), 0, ROWS - 1);
    return raster[row * COLS + col];
  };
  const ring = (lat: number, edge: number, south: boolean): void => {
    const circumference = 360 * Math.cos(lat * DEG);
    const n = Math.max(24, Math.round(circumference / 1.6));
    const phase = rnd() * 360;
    let dash = 0;
    let prev: number[] | null = null;
    for (let i = 0; i <= n; i++) {
      const lon = phase + (i / n) * 360;
      const p = unit(lon, lat).map((x) => x * R);
      // Southern rings are drawn over the ice sheet and the sea ice poleward of the shelf.
      const ok = !south || onLand(lon, lat) === 5 || lat < -71;
      if (prev && ok && ok0(prev)) {
        dash = (dash + 1) % 9;
        if (dash !== 8) {
          set.pos.push(prev[0], prev[1], prev[2], p[0], p[1], p[2]);
          set.alpha.push(edge, edge);
        }
      }
      prev = [p[0], p[1], p[2], ok ? 1 : 0];
    }
  };
  const ok0 = (p: number[]): boolean => p[3] === 1;
  for (let lat = 75.5; lat < 89.6; lat += 0.85) ring(lat, 0.05 + 0.11 * smoothstep(75, 90, lat), false);
  for (let lat = -64.5; lat > -89.6; lat -= 0.85) ring(lat, 0.05 + 0.11 * smoothstep(64, 90, -lat), true);
  return set;
}

/* ------------------------------------------------------------------------ stars */

export interface Starfield {
  /** Unit directions, 3 per star. */
  dir: Float32Array;
  /** Alpha 0.1 to 0.35 (a few up to 0.5), and size in pixels at dpr 1. */
  alpha: Float32Array;
  size: Float32Array;
  count: number;
}

export const STAR_COUNT = 560;
export const STAR_RADIUS = 4200;
/** The slab the stars fill, in the camera's own frame (looking down -Z): half angles' tangents. */
export const STAR_SPAN = { x: Math.tan(17 * DEG) * 2.5, y: Math.tan(17 * DEG) * 1.05 };

/**
 * A sparse, very faint starfield far behind the globe. Directions are in the camera's frame, filling the
 * view with a margin: the field is fixed on screen, so it never turns with the globe and never runs out
 * when the camera orbits.
 */
export function buildStars(seed: number, count = STAR_COUNT): Starfield {
  const rnd = streamFor(seed, "earth:stars");
  const dir = new Float32Array(count * 3);
  const alpha = new Float32Array(count);
  const size = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const x = (rnd() * 2 - 1) * STAR_SPAN.x;
    const y = (rnd() * 2 - 1) * STAR_SPAN.y;
    const len = Math.hypot(x, y, 1);
    dir[i * 3] = x / len;
    dir[i * 3 + 1] = y / len;
    dir[i * 3 + 2] = -1 / len;
    const bright = rnd();
    // Mostly 0.12 to 0.30; about one in ten a little brighter, up to 0.5.
    alpha[i] = bright > 0.9 ? 0.34 + 0.16 * rnd() : 0.12 + 0.18 * rnd();
    size[i] = bright > 0.9 ? 2.0 : 1.2 + 0.5 * rnd();
  }
  return { dir, alpha, size, count };
}
