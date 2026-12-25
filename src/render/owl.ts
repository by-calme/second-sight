// The Nocturne layout: the vault as a great horned owl perched on a short branch, facing the viewer,
// deterministic per vault seed. Pure functions.
//
// The owl's own space is in metres: +Y is up (the branch's underside near 0, the ear tufts near 0.59),
// +Z is the way the owl faces and +X is its left. World units are M per metre, and the model's y is
// lowered by CENTER_Y so the owl's middle sits at the world's origin.
//
// The owl is two smooth signed-distance fields, so the head can turn on its own: the head (cranium,
// ear tufts, the facial disc carved as two shallow dishes, the eye domes and a short hooked beak) and
// the rest (a barrel body, folded wings, the tail, feathered feet and the branch). Each is sampled on a
// narrow band round its surface; from the samples come a depth-only solid (surface nets), a fast
// trilinear field, and the hairlines: the eyes' concentric rings, the facial disc's rim and radial
// feathers, the brows, the beak, scale-like rows of feather edges on the breast with fine barring,
// coverts and long overlapping flight-feather edges on the wings, the tail's feathers, the talons and
// the branch's bark and growth rings. The feather density is the structure layer.
//
// Folders are feather tracts (head, facial disc, breast, belly, left wing, right wing, tail, branch),
// the biggest folder on the biggest tract; with more folders than tracts the biggest is cut in two at
// its area median, again and again. Notes are evenly spread over each tract (dart throwing over the
// surface at the widest spacing that fits them). Notes with no folder run down the breast's centre
// line. No notes go on the eyes, the beak or the feet.
//
// The live effect's maths are here too: the head turns (an eased, weighted turn to one side and back,
// every 12-18 s), the blink (about every 6-9 s, 250 ms) and the breathing swell of the breast, each a
// pure function of a motion clock and the vault seed.
//
// No value imports from other files in src/: the Node tests load this file directly. The seed helpers
// and the link thinning rule are copies of seed.ts's and watch.ts's.
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";

/* ------------------------------------------------------------------ random */

function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const streamFor = (vaultSeed: number, key: string): (() => number) =>
  mulberry32((fnv1a(key) ^ Math.imul(vaultSeed, 0x9e3779b1)) >>> 0);

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

type V = [number, number, number];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const lerp = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** v with its component along the unit axis removed, normalised. */
const across = (v: V, axis: V): V => norm(sub(v, mul(axis, dot(v, axis))));

/* -------------------------------------------------------------- dimensions */

/** World units per metre. */
export const M = 300;
/** The model's y is lowered this much (metres), so the owl's middle sits at the origin. */
export const CENTER_Y = 0.25;
/** The sphere round the owl, world units (zoom limits are 0.25R to 5R). */
export const OWL_RADIUS = 150;
/** The head turns about a vertical axis through this point (metres, x and z). */
export const PIVOT: [number, number] = [0, -0.012];
/**
 * The head's rest yaw against the body (radians about +y; negative looks toward the owl's right).
 * The body stands three-quarter on to the opening camera and the head looks back at it, as in the photo.
 */
export const HEAD_REST = -0.88;

export const toWorld = (x: number, y: number, z: number): Vec3 => [x * M, (y - CENTER_Y) * M, z * M];

const UP: V = [0, 1, 0];
const X: V = [1, 0, 0];

/** Where the eyes are: the centre of each eye dome (a sphere of EYE_R), and its axis (where it looks). */
export const EYE_R = 0.03;
export const EYES: { centre: V; axis: V; up: V }[] = [-1, 1].map((s) => {
  const axis = norm([s * 0.06, 0.0, 1]);
  return { centre: [s * 0.052, 0.427, 0.062] as V, axis, up: across(UP, axis) };
});
/** The beak: cere and hooked tip. Small, and mostly buried in bristles. */
const BEAK_TOP: V = [0, 0.396, 0.09];
const BEAK_TIP: V = [0, 0.368, 0.1];

/* -------------------------------------------------------------- primitives */

/** The labels primitives carry. Tracts come from these. */
export const PART = {
  body: 0,
  wingL: 1, // the owl's left wing (+x)
  wingR: 2,
  tail: 3,
  foot: 4,
  branch: 5, // the stump
  head: 6,
  disc: 7,
  eye: 8,
  beak: 9,
  tuft: 10,
} as const;

const STRIDE = 20;
const KIND_CONE = 0;
const KIND_ELLIPSOID = 1;
const KIND_CUT = 2; // an ellipsoid smoothly subtracted
const KIND_PLANE = 3; // the half-space beyond a plane smoothly removed
const KIND_STUMP = 4; // a rounded cylinder with a rough top edge

let specs: number[][] = [];

function cone(part: number, k: number, a: V, b: V, r1: number, r2: number): void {
  const ba = sub(b, a);
  const l2 = dot(ba, ba);
  const rr = r1 - r2;
  specs.push([KIND_CONE, part, k, a[0], a[1], a[2], ba[0], ba[1], ba[2], l2, rr, l2 - rr * rr, 1 / l2, r1, r2]);
}

function ellipsoid(part: number, k: number, c: V, r: V, ey: V = UP, hx: V = X, kind = KIND_ELLIPSOID): void {
  const y = norm(ey);
  const x = across(hx, y);
  const z = cross(x, y);
  specs.push([kind, part, k, c[0], c[1], c[2], x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2], 1 / r[0], 1 / r[1], 1 / r[2]]);
}

function plane(k: number, c: V, n: V): void {
  const u = norm(n);
  specs.push([KIND_PLANE, -1, k, c[0], c[1], c[2], u[0], u[1], u[2]]);
}

function pack(): Float64Array {
  const out = new Float64Array(specs.length * STRIDE);
  specs.forEach((s, i) => out.set(s, i * STRIDE));
  specs = [];
  return out;
}

/** The stump: centre of its axis (the top is at y = 0), radius, half height, edge rounding (metres). */
/** The stump's top is at y = FLOOR. */
export const FLOOR = -0.07;
/** The body (and its stump) sit this far back from the head's axis (metres), so the head leans forward as in the photo. */
export const BODY_Z = -0.035;
export const STUMP = { c: [0, FLOOR - 0.05, -0.14] as V, R: 0.22, hh: 0.05, rr: 0.011 };
/** The stump's rough edge: the radius factor and the top's height offset (metres) at angle t round its axis. */
export const stumpRadius = (t: number): number => 1 + 0.022 * Math.sin(3 * t + 1) + 0.012 * Math.sin(7 * t + 0.5) + 0.006 * Math.sin(17 * t);
export const stumpTop = (t: number): number => 0.0065 * Math.sin(2 * t + 0.7) + 0.0045 * Math.sin(5 * t + 2.1) + 0.0025 * Math.sin(13 * t + 0.4) - 0.004;

function stump(part: number, k: number): void {
  specs.push([KIND_STUMP, part, k, STUMP.c[0], STUMP.c[1], STUMP.c[2], STUMP.R, STUMP.hh, STUMP.rr]);
}

/** Where the feet stand on the stump (x), and their toes' fan angles (radians from straight ahead). */
export const FEET = [-0.05, 0.05];
const TOE_ANGLE = [-0.34, 0, 0.34];
const TOE_LEN = 0.066;
const TOE_BASE_Z = 0.035;
export const TOE_R = 0.0105;
/** A toe's two end points (metres) on foot x. */
export function toeEnds(x: number, a: number): { base: V; tip: V; dir: V } {
  const dir: V = [Math.sin(a), 0, Math.cos(a)];
  const base: V = [x + Math.sin(a) * 0.004, FLOOR + TOE_R + 0.0015, TOE_BASE_Z + BODY_Z];
  return { base, tip: [base[0] + dir[0] * TOE_LEN, FLOOR + TOE_R * 0.8 + 0.0015, base[2] + dir[2] * TOE_LEN], dir };
}

function buildBody(): Float64Array {
  const B = PART.body;
  // A tall, slim body, widest at the chest and tapering to the feet: chest, belly, shoulders, thighs.
  ellipsoid(B, 0.05, [0, 0.205, 0.008], [0.136, 0.13, 0.108]);
  ellipsoid(B, 0.045, [0, 0.085, 0.01], [0.115, 0.125, 0.09]);
  ellipsoid(B, 0.05, [0, 0.285, 0.0], [0.122, 0.07, 0.095]);
  ellipsoid(B, 0.04, [0, -0.02, 0.004], [0.088, 0.062, 0.072]);
  // Folded wings: the covert mass at the shoulder, long flight feathers sweeping back and down past the stump.
  for (const s of [-1, 1]) {
    const part = s > 0 ? PART.wingL : PART.wingR;
    ellipsoid(part, 0.012, [s * 0.118, 0.235, -0.025], [0.04, 0.12, 0.1], [-s * 0.12, 1, -0.4], [s, 0, 0]);
    cone(part, 0.016, [s * 0.118, 0.255, -0.05], [s * 0.114, FLOOR + 0.012, -0.315], 0.042, 0.0075);
    cone(part, 0.016, [s * 0.118, 0.17, -0.06], [s * 0.115, 0.0, -0.21], 0.04, 0.02);
  }
  // The tail: a narrow fan hanging behind, its tips past the stump's edge.
  ellipsoid(PART.tail, 0.014, [0, -0.015, -0.12], [0.042, 0.1, 0.012], [0, 0.55, 0.85]);
  // Feathered legs, and three forward toes each, resting on the stump's top.
  for (const x of FEET) {
    ellipsoid(PART.foot, 0.024, [x, FLOOR + 0.05, 0.03], [0.034, 0.05, 0.036]);
    for (const a of TOE_ANGLE) {
      const t = toeEnds(x, a);
      cone(PART.foot, 0.007, t.base, t.tip, TOE_R, TOE_R * 0.78);
    }
  }
  stump(PART.branch, 0.006);
  const P = pack();
  for (let o = 0; o < P.length; o += STRIDE) if (P[o] !== KIND_STUMP) P[o + 5] += BODY_Z;
  return P;
}

/** The ear tufts: base, tip, radii. Pointed, up and out from the head's top corners. */
export const TUFTS = [-1, 1].map((s) => ({ a: [s * 0.07, 0.475, -0.012] as V, b: [s * 0.105, 0.553, -0.022] as V, r1: 0.024, r2: 0.0055 }));
/** The facial disc: two broad shallow dishes (spheres carved from the face), one round each eye. */
const DISHES = [-1, 1].map((s) => ({ c: [s * 0.062, 0.41, 0.165] as V, r: 0.095 }));
/** The heavy brows: base, tip, radius. */
const BROWS = [-1, 1].map((s) => ({ a: [s * 0.014, 0.456, 0.088] as V, b: [s * 0.088, 0.47, 0.062] as V, r1: 0.0082, r2: 0.0062 }));

function buildHead(): Float64Array {
  const H = PART.head;
  ellipsoid(H, 0.04, [0, 0.443, -0.005], [0.122, 0.072, 0.106]);
  ellipsoid(H, 0.04, [0, 0.407, 0.0], [0.132, 0.09, 0.108]);
  ellipsoid(H, 0.03, [0, 0.367, 0.005], [0.115, 0.06, 0.095]);
  plane(0.012, [0, 0.505, 0], [0, 1, 0]);
  for (const t of TUFTS) cone(PART.tuft, 0.024, t.a, t.b, t.r1, t.r2);
  for (const d of DISHES) ellipsoid(PART.disc, 0.012, d.c, [d.r, d.r, d.r], UP, X, KIND_CUT);
  for (const b of BROWS) cone(H, 0.008, b.a, b.b, b.r1, b.r2);
  for (const e of EYES) ellipsoid(PART.eye, 0.004, e.centre, [EYE_R, EYE_R, EYE_R]);
  ellipsoid(PART.beak, 0.006, BEAK_TOP, [0.0062, 0.0078, 0.0066]);
  cone(PART.beak, 0.005, add(BEAK_TOP, [0, -0.003, 0.003]), BEAK_TIP, 0.005, 0.0016);
  return pack();
}

const BODY_PRIMS = buildBody();
const HEAD_PRIMS = buildHead();

function primDist(P: Float64Array, o: number, x: number, y: number, z: number): number {
  const kind = P[o];
  if (kind === KIND_PLANE) return (x - P[o + 3]) * P[o + 6] + (y - P[o + 4]) * P[o + 7] + (z - P[o + 5]) * P[o + 8];
  if (kind === KIND_STUMP) {
    const dx = x - P[o + 3];
    const dz = z - P[o + 5];
    const t = Math.atan2(dx, dz);
    const rho = Math.hypot(dx, dz);
    // The rough top only near the edge (it would not be smooth at the axis).
    const wr = Math.min(1, Math.max(0, (rho - 0.1) / 0.08));
    const a = rho - (P[o + 6] * stumpRadius(t) - P[o + 8]);
    const b = Math.abs(y - P[o + 4] - stumpTop(t) * wr * wr) - (P[o + 7] - P[o + 8]);
    return Math.min(Math.max(a, b), 0) + Math.hypot(Math.max(a, 0), Math.max(b, 0)) - P[o + 8];
  }
  if (kind === KIND_CONE) {
    const pax = x - P[o + 3];
    const pay = y - P[o + 4];
    const paz = z - P[o + 5];
    const bax = P[o + 6];
    const bay = P[o + 7];
    const baz = P[o + 8];
    const l2 = P[o + 9];
    const rr = P[o + 10];
    const a2 = P[o + 11];
    const il2 = P[o + 12];
    const yy = pax * bax + pay * bay + paz * baz;
    const zz = yy - l2;
    const qx = pax * l2 - bax * yy;
    const qy = pay * l2 - bay * yy;
    const qz = paz * l2 - baz * yy;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const k = (rr > 0 ? 1 : rr < 0 ? -1 : 0) * rr * rr * x2;
    if ((zz > 0 ? a2 : zz < 0 ? -a2 : 0) * z2 > k) return Math.sqrt(x2 + z2) * il2 - P[o + 14];
    if ((yy > 0 ? a2 : yy < 0 ? -a2 : 0) * y2 < k) return Math.sqrt(x2 + y2) * il2 - P[o + 13];
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - P[o + 13];
  }
  const dx = x - P[o + 3];
  const dy = y - P[o + 4];
  const dz = z - P[o + 5];
  const ix = P[o + 15];
  const iy = P[o + 16];
  const iz = P[o + 17];
  const ax = (dx * P[o + 6] + dy * P[o + 7] + dz * P[o + 8]) * ix;
  const ay = (dx * P[o + 9] + dy * P[o + 10] + dz * P[o + 11]) * iy;
  const az = (dx * P[o + 12] + dy * P[o + 13] + dz * P[o + 14]) * iz;
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
  const k1 = Math.sqrt(ax * ax * ix * ix + ay * ay * iy * iy + az * az * iz * iz);
  if (k1 < 1e-9) return -1 / Math.max(ix, iy, iz);
  return (k0 * (k0 - 1)) / k1;
}

const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

/** The label of the last sdfFrom call: the part that owns the surface there. */
let lastPart = -1;

/** The field from a list of primitive offsets, in order: unions blend in, cuts carve what came before. */
function sdfFrom(P: Float64Array, list: Int32Array, x: number, y: number, z: number): number {
  let d = 1e9;
  let best = 1e9;
  let part = -1;
  for (let m = 0; m < list.length; m++) {
    const o = list[m];
    const kind = P[o];
    if (kind === KIND_CUT || kind === KIND_PLANE) {
      const c = kind === KIND_CUT ? -primDist(P, o, x, y, z) : primDist(P, o, x, y, z);
      if (c > d - 0.0005 && P[o + 1] >= 0) {
        part = P[o + 1];
        best = c;
      }
      d = smax(d, c, P[o + 2]);
    } else {
      const di = primDist(P, o, x, y, z);
      d = smin(d, di, P[o + 2]);
      if (di < best) {
        best = di;
        part = P[o + 1];
      }
    }
  }
  lastPart = part;
  return d;
}

/* -------------------------------------------------------------------- grid */

const C = 4; // fine cells per coarse cell, along each axis
const CULL_MARGIN = 0.012;

interface Grid {
  P: Float64Array;
  all: Int32Array;
  g0: V;
  h: number;
  coarseSize: number;
  nc: number[];
  nf: number[];
  ncn: number[];
  max: V;
  fine: Float32Array;
  done: Uint8Array;
  coarse: Float32Array;
  lists: (Int32Array | undefined)[];
  band: number[]; // band coarse cells: i, j, k
}

function makeGrid(P: Float64Array, min: V, max: V, h: number): Grid {
  const coarseSize = h * C;
  const nc = [0, 1, 2].map((a) => Math.ceil((max[a] - min[a]) / coarseSize));
  const nf = nc.map((n) => n * C + 1);
  const ncn = nc.map((n) => n + 1);
  const count = P.length / STRIDE;
  return {
    P,
    all: Int32Array.from({ length: count }, (_, i) => i * STRIDE),
    g0: min,
    h,
    coarseSize,
    nc,
    nf,
    ncn,
    max: [min[0] + nc[0] * coarseSize, min[1] + nc[1] * coarseSize, min[2] + nc[2] * coarseSize],
    fine: new Float32Array(nf[0] * nf[1] * nf[2]),
    done: new Uint8Array(nf[0] * nf[1] * nf[2]),
    coarse: new Float32Array(ncn[0] * ncn[1] * ncn[2]),
    lists: new Array(nc[0] * nc[1] * nc[2]),
    band: [],
  };
}

/** The primitives that can matter within `reach` of a point. */
function cull(g: Grid, x: number, y: number, z: number, reach: number): Int32Array {
  const P = g.P;
  const dist = new Float64Array(g.all.length);
  let upper = 1e9;
  for (let m = 0; m < g.all.length; m++) {
    const o = g.all[m];
    dist[m] = primDist(P, o, x, y, z);
    if (P[o] === KIND_CONE || P[o] === KIND_ELLIPSOID || P[o] === KIND_STUMP) upper = Math.min(upper, dist[m] + reach);
  }
  const keep: number[] = [];
  for (let m = 0; m < g.all.length; m++) {
    const o = g.all[m];
    if (P[o] === KIND_PLANE) {
      if (dist[m] > -(reach + P[o + 2] + CULL_MARGIN)) keep.push(o);
    } else if (dist[m] - reach < upper + P[o + 2] + CULL_MARGIN) keep.push(o);
  }
  return Int32Array.from(keep);
}

function listFor(g: Grid, ci: number, cj: number, ck: number): Int32Array {
  const id = ci + g.nc[0] * (cj + g.nc[1] * ck);
  const have = g.lists[id];
  if (have) return have;
  const half = (g.coarseSize * Math.sqrt(3)) / 2;
  const list = cull(g, g.g0[0] + (ci + 0.5) * g.coarseSize, g.g0[1] + (cj + 0.5) * g.coarseSize, g.g0[2] + (ck + 0.5) * g.coarseSize, half + g.h * 1.8);
  g.lists[id] = list;
  return list;
}

function fineAt(g: Grid, i: number, j: number, k: number): number {
  const id = i + g.nf[0] * (j + g.nf[1] * k);
  if (g.done[id]) return g.fine[id];
  const list = listFor(g, Math.min(g.nc[0] - 1, (i / C) | 0), Math.min(g.nc[1] - 1, (j / C) | 0), Math.min(g.nc[2] - 1, (k / C) | 0));
  const d = sdfFrom(g.P, list, g.g0[0] + i * g.h, g.g0[1] + j * g.h, g.g0[2] + k * g.h);
  g.fine[id] = d;
  g.done[id] = 1;
  return d;
}

/** The exact field (culled by the grid's cell lists inside its box). Sets lastPart. */
function gridSdf(g: Grid, x: number, y: number, z: number): number {
  const ci = Math.floor((x - g.g0[0]) / g.coarseSize);
  const cj = Math.floor((y - g.g0[1]) / g.coarseSize);
  const ck = Math.floor((z - g.g0[2]) / g.coarseSize);
  if (ci < 0 || cj < 0 || ck < 0 || ci >= g.nc[0] || cj >= g.nc[1] || ck >= g.nc[2]) return sdfFrom(g.P, g.all, x, y, z);
  return sdfFrom(g.P, listFor(g, ci, cj, ck), x, y, z);
}

/** The fast field: trilinear in the fine samples where they exist, else in the coarse ones; outside the box, a lower bound. */
function gridField(g: Grid, x: number, y: number, z: number): number {
  const fx = (x - g.g0[0]) / g.h;
  const fy = (y - g.g0[1]) / g.h;
  const fz = (z - g.g0[2]) / g.h;
  const NF = g.nf;
  if (fx < 0 || fy < 0 || fz < 0 || fx >= NF[0] - 1 || fy >= NF[1] - 1 || fz >= NF[2] - 1) {
    const ox = Math.max(g.g0[0] - x, 0, x - g.max[0]);
    const oy = Math.max(g.g0[1] - y, 0, y - g.max[1]);
    const oz = Math.max(g.g0[2] - z, 0, z - g.max[2]);
    return Math.hypot(ox, oy, oz) + 0.02;
  }
  const i = fx | 0;
  const j = fy | 0;
  const k = fz | 0;
  const u = fx - i;
  const v = fy - j;
  const w = fz - k;
  const a = i + NF[0] * (j + NF[1] * k);
  const sy = NF[0];
  const sz = NF[0] * NF[1];
  const D = g.done;
  if (D[a] && D[a + 1] && D[a + sy] && D[a + sy + 1] && D[a + sz] && D[a + sz + 1] && D[a + sz + sy] && D[a + sz + sy + 1]) {
    const F = g.fine;
    const c00 = F[a] + (F[a + 1] - F[a]) * u;
    const c10 = F[a + sy] + (F[a + sy + 1] - F[a + sy]) * u;
    const c01 = F[a + sz] + (F[a + sz + 1] - F[a + sz]) * u;
    const c11 = F[a + sz + sy] + (F[a + sz + sy + 1] - F[a + sz + sy]) * u;
    const c0 = c00 + (c10 - c00) * v;
    const c1 = c01 + (c11 - c01) * v;
    return c0 + (c1 - c0) * w;
  }
  const NC = g.nc;
  const NCN = g.ncn;
  const cx = Math.min(NC[0] - 1e-6, fx / C);
  const cy = Math.min(NC[1] - 1e-6, fy / C);
  const cz = Math.min(NC[2] - 1e-6, fz / C);
  const I = cx | 0;
  const Jc = cy | 0;
  const K = cz | 0;
  const U = cx - I;
  const Vv = cy - Jc;
  const W = cz - K;
  const b = I + NCN[0] * (Jc + NCN[1] * K);
  const ty = NCN[0];
  const tz = NCN[0] * NCN[1];
  const G = g.coarse;
  const d00 = G[b] + (G[b + 1] - G[b]) * U;
  const d10 = G[b + ty] + (G[b + ty + 1] - G[b + ty]) * U;
  const d01 = G[b + tz] + (G[b + tz + 1] - G[b + tz]) * U;
  const d11 = G[b + tz + ty] + (G[b + tz + ty + 1] - G[b + tz + ty]) * U;
  const e0 = d00 + (d10 - d00) * Vv;
  const e1 = d01 + (d11 - d01) * Vv;
  return e0 + (e1 - e0) * W;
}

function gridNormal(g: Grid, x: number, y: number, z: number, out: number[]): number[] {
  const h = g.h * 0.5;
  const gx = gridField(g, x + h, y, z) - gridField(g, x - h, y, z);
  const gy = gridField(g, x, y + h, z) - gridField(g, x, y - h, z);
  const gz = gridField(g, x, y, z + h) - gridField(g, x, y, z - h);
  const l = Math.hypot(gx, gy, gz) || 1;
  out[0] = gx / l;
  out[1] = gy / l;
  out[2] = gz / l;
  return out;
}

function sdfNormalOn(g: Grid, x: number, y: number, z: number, out: number[]): number[] {
  const h = 0.0004;
  const gx = gridSdf(g, x + h, y, z) - gridSdf(g, x - h, y, z);
  const gy = gridSdf(g, x, y + h, z) - gridSdf(g, x, y - h, z);
  const gz = gridSdf(g, x, y, z + h) - gridSdf(g, x, y, z - h);
  const l = Math.hypot(gx, gy, gz) || 1;
  out[0] = gx / l;
  out[1] = gy / l;
  out[2] = gz / l;
  return out;
}

/** Coarse samples everywhere; fine samples in every coarse cell the surface can pass through. */
function sampleGrid(g: Grid): void {
  const { nc, ncn, g0, coarseSize: S } = g;
  for (let k = 0; k < ncn[2]; k++) {
    for (let j = 0; j < ncn[1]; j++) {
      for (let i = 0; i < ncn[0]; i++) {
        const list = listFor(g, Math.min(i, nc[0] - 1), Math.min(j, nc[1] - 1), Math.min(k, nc[2] - 1));
        g.coarse[i + ncn[0] * (j + ncn[1] * k)] = sdfFrom(g.P, list, g0[0] + i * S, g0[1] + j * S, g0[2] + k * S);
      }
    }
  }
  const half = (S * Math.sqrt(3)) / 2;
  for (let k = 0; k < nc[2]; k++) {
    for (let j = 0; j < nc[1]; j++) {
      for (let i = 0; i < nc[0]; i++) {
        // The corners bound the centre's value (the field is about 1-Lipschitz): skip cells clearly clear of the surface.
        const c0 = g.coarse[i + ncn[0] * (j + ncn[1] * k)];
        if (Math.abs(c0) > 2.2 * S) continue;
        const list = listFor(g, i, j, k);
        const d = sdfFrom(g.P, list, g0[0] + (i + 0.5) * S, g0[1] + (j + 0.5) * S, g0[2] + (k + 0.5) * S);
        if (Math.abs(d) >= half + 0.25 * S) continue;
        g.band.push(i, j, k);
        for (let kk = k * C; kk <= k * C + C; kk++) {
          for (let jj = j * C; jj <= j * C + C; jj++) {
            for (let ii = i * C; ii <= i * C + C; ii++) {
              const id = ii + g.nf[0] * (jj + g.nf[1] * kk);
              if (g.done[id]) continue;
              g.fine[id] = sdfFrom(g.P, list, g0[0] + ii * g.h, g0[1] + jj * g.h, g0[2] + kk * g.h);
              g.done[id] = 1;
            }
          }
        }
      }
    }
  }
}

/* -------------------------------------------------------------------- mesh */

export interface OwlMesh {
  /** Vertices, metres. */
  pos: Float32Array;
  /** Unit normals of the field at each vertex. */
  normal: Float32Array;
  index: Uint32Array;
  /** The part (see PART) at each vertex. */
  part: Int8Array;
}

/** Surface nets over the band's fine cubes: a vertex per cube the surface passes through, a quad per crossed grid edge. */
function netMesh(g: Grid): OwlMesh {
  const NF = g.nf;
  const SY = NF[0];
  const SZ = NF[0] * NF[1];
  const NQ = [NF[0] - 1, NF[1] - 1, NF[2] - 1];
  const cubeOf = new Int32Array(NQ[0] * NQ[1] * NQ[2]).fill(-1);
  const cubeIndex = (i: number, j: number, k: number): number => i + NQ[0] * (j + NQ[1] * k);
  const pos: number[] = [];
  const nrm: number[] = [];
  const part: number[] = [];
  const index: number[] = [];
  const surfaceCubes: number[] = [];
  const value = new Float64Array(8);
  const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
  const OFF = [0, 1, SY, SY + 1, SZ, SZ + 1, SZ + SY, SZ + SY + 1];
  const nn = [0, 0, 0];
  const F = g.fine;
  const addGrad = (i: number, j: number, k: number, wt: number): void => {
    const xi = Math.max(0, i - 1), xa = Math.min(NF[0] - 1, i + 1);
    const yi = Math.max(0, j - 1), ya = Math.min(NF[1] - 1, j + 1);
    const zi = Math.max(0, k - 1), za = Math.min(NF[2] - 1, k + 1);
    nn[0] += ((fineAt(g, xa, j, k) - fineAt(g, xi, j, k)) / (xa - xi)) * wt;
    nn[1] += ((fineAt(g, i, ya, k) - fineAt(g, i, yi, k)) / (ya - yi)) * wt;
    nn[2] += ((fineAt(g, i, j, za) - fineAt(g, i, j, zi)) / (za - zi)) * wt;
  };
  const seen = new Uint8Array(NQ[0] * NQ[1] * NQ[2]);
  for (let b = 0; b < g.band.length; b += 3) {
    const i0 = g.band[b] * C;
    const j0 = g.band[b + 1] * C;
    const k0 = g.band[b + 2] * C;
    for (let k = k0; k < k0 + C; k++) {
      for (let j = j0; j < j0 + C; j++) {
        for (let i = i0; i < i0 + C; i++) {
          const q = cubeIndex(i, j, k);
          if (seen[q]) continue;
          seen[q] = 1;
          const base = i + SY * j + SZ * k;
          let neg = 0;
          for (let c = 0; c < 8; c++) {
            value[c] = F[base + OFF[c]];
            if (value[c] < 0) neg++;
          }
          if (neg === 0 || neg === 8) continue;
          let sx = 0, sy = 0, sz = 0, m = 0;
          for (let e = 0; e < 24; e += 2) {
            const ca = EDGES[e], cb = EDGES[e + 1];
            const fa = value[ca], fb = value[cb];
            if (fa < 0 === fb < 0) continue;
            const t = fa / (fa - fb);
            sx += (ca & 1) + ((cb & 1) - (ca & 1)) * t;
            sy += ((ca >> 1) & 1) + (((cb >> 1) & 1) - ((ca >> 1) & 1)) * t;
            sz += ((ca >> 2) & 1) + (((cb >> 2) & 1) - ((ca >> 2) & 1)) * t;
            m++;
          }
          const u = sx / m, v = sy / m, w = sz / m;
          let f = 0;
          nn[0] = nn[1] = nn[2] = 0;
          for (let c = 0; c < 8; c++) {
            const wt = (c & 1 ? u : 1 - u) * ((c >> 1) & 1 ? v : 1 - v) * ((c >> 2) & 1 ? w : 1 - w);
            f += value[c] * wt;
            addGrad(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1), wt);
          }
          const l = Math.hypot(nn[0], nn[1], nn[2]) || 1;
          nn[0] /= l;
          nn[1] /= l;
          nn[2] /= l;
          const x = g.g0[0] + (i + u) * g.h - nn[0] * f;
          const y = g.g0[1] + (j + v) * g.h - nn[1] * f;
          const z = g.g0[2] + (k + w) * g.h - nn[2] * f;
          cubeOf[q] = pos.length / 3;
          pos.push(x, y, z);
          nrm.push(nn[0], nn[1], nn[2]);
          gridSdf(g, x, y, z);
          part.push(lastPart);
          surfaceCubes.push(i, j, k);
        }
      }
    }
  }
  for (let s = 0; s < surfaceCubes.length; s += 3) {
    const i = surfaceCubes[s], j = surfaceCubes[s + 1], k = surfaceCubes[s + 2];
    const f0 = F[i + SY * j + SZ * k];
    for (let axis = 0; axis < 3; axis++) {
      const f1 = axis === 0 ? F[i + 1 + SY * j + SZ * k] : axis === 1 ? F[i + SY * (j + 1) + SZ * k] : F[i + SY * j + SZ * (k + 1)];
      if (f0 < 0 === f1 < 0) continue;
      const [ua, va] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
      const at = (du: number, dv: number): number => {
        const c = [i, j, k];
        c[ua] -= du;
        c[va] -= dv;
        if (c[0] < 0 || c[1] < 0 || c[2] < 0) return -1;
        return cubeOf[cubeIndex(c[0], c[1], c[2])];
      };
      const q0 = at(0, 0), q1 = at(1, 0), q2 = at(1, 1), q3 = at(0, 1);
      if (q0 < 0 || q1 < 0 || q2 < 0 || q3 < 0) continue;
      // Wind each quad so its face points out (the field rises along the edge when f0 < 0).
      if (f0 < 0) index.push(q0, q1, q2, q0, q2, q3);
      else index.push(q0, q2, q1, q0, q3, q2);
    }
  }
  return { pos: Float32Array.from(pos), normal: Float32Array.from(nrm), index: Uint32Array.from(index), part: Int8Array.from(part) };
}

/* -------------------------------------------------------------- geometry */

const HEAD_BOX = { min: [-0.15, 0.285, -0.13] as V, max: [0.15, 0.585, 0.135] as V };
const BODY_BOX = { min: [-0.26, -0.2, -0.4] as V, max: [0.26, 0.37, 0.2] as V };
const HEAD_FINE = 0.0035;
const BODY_FINE = 0.0058;

let headGrid: Grid | null = null;
let bodyGrid: Grid | null = null;

/** The head's exact field (rest pose, metres). Sets lastPart. */
export function headSdf(x: number, y: number, z: number): number {
  return headGrid ? gridSdf(headGrid, x, y, z) : sdfFrom(HEAD_PRIMS, Int32Array.from({ length: HEAD_PRIMS.length / STRIDE }, (_, i) => i * STRIDE), x, y, z);
}
/** The rest of the owl's exact field (metres). Sets lastPart. */
export function bodySdf(x: number, y: number, z: number): number {
  return bodyGrid ? gridSdf(bodyGrid, x, y, z) : sdfFrom(BODY_PRIMS, Int32Array.from({ length: BODY_PRIMS.length / STRIDE }, (_, i) => i * STRIDE), x, y, z);
}
/** The whole owl at rest. */
export const sdf = (x: number, y: number, z: number): number => Math.min(headSdf(x, y, z), bodySdf(x, y, z));
/** Fast fields (need owlGeometry()). */
export const headField = (x: number, y: number, z: number): number => gridField(headGrid!, x, y, z);
export const bodyField = (x: number, y: number, z: number): number => gridField(bodyGrid!, x, y, z);
export const field = (x: number, y: number, z: number): number => Math.min(gridField(headGrid!, x, y, z), gridField(bodyGrid!, x, y, z));
export function fieldNormal(x: number, y: number, z: number, out: number[] = [0, 0, 0]): number[] {
  const h = 0.0015;
  const gx = field(x + h, y, z) - field(x - h, y, z);
  const gy = field(x, y + h, z) - field(x, y - h, z);
  const gz = field(x, y, z + h) - field(x, y, z - h);
  const l = Math.hypot(gx, gy, gz) || 1;
  out[0] = gx / l;
  out[1] = gy / l;
  out[2] = gz / l;
  return out;
}
/** The part at a point of the head (head = true) or of the rest. */
export function partAt(head: boolean, x: number, y: number, z: number): number {
  if (head) headSdf(x, y, z);
  else bodySdf(x, y, z);
  return lastPart;
}
export function sdfNormal(head: boolean, x: number, y: number, z: number, out: number[] = [0, 0, 0]): number[] {
  return sdfNormalOn(head ? headGrid! : bodyGrid!, x, y, z, out);
}
export const GRID_BOX = { min: [BODY_BOX.min[0], BODY_BOX.min[1], BODY_BOX.min[2]] as V, max: [BODY_BOX.max[0], HEAD_BOX.max[1], BODY_BOX.max[2]] as V };

export interface OwlLines {
  /** Segment end points, metres, lifted just off the surface. */
  pos: Float32Array;
  /** Alpha per end point. */
  alpha: Float32Array;
}

export interface OwlEyeLines extends OwlLines {
  /** Which eye (0 the owl's right, 1 its left) per end point. */
  eye: Float32Array;
}

/** A triangle table for sampling and areas: centroid, area, tract, and whether notes may sit there. */
export interface Tris {
  head: boolean;
  a: Uint32Array; // vertex indices, 3 per triangle
  area: Float32Array;
  centre: Float32Array;
  part: Int8Array;
  tract: Int8Array;
  clear: Uint8Array;
}

export interface OwlGeometry {
  head: OwlMesh;
  body: OwlMesh;
  headLines: OwlLines;
  bodyLines: OwlLines;
  eyes: OwlEyeLines;
  headTris: Tris;
  bodyTris: Tris;
  ms: { head: number; body: number; lines: number; tris: number; total: number };
}

let geometry: OwlGeometry | null = null;

/** The fixed owl geometry: grids, solids, hairlines and triangle tables. Built once, cached. */
export function owlGeometry(): OwlGeometry {
  if (geometry) return geometry;
  const t0 = now();
  const hg = makeGrid(HEAD_PRIMS, HEAD_BOX.min, HEAD_BOX.max, HEAD_FINE);
  sampleGrid(hg);
  headGrid = hg;
  const head = netMesh(hg);
  const t1 = now();
  const bg = makeGrid(BODY_PRIMS, BODY_BOX.min, BODY_BOX.max, BODY_FINE);
  sampleGrid(bg);
  bodyGrid = bg;
  const body = netMesh(bg);
  const t2 = now();
  const lines = drawLines(head, body);
  const t3 = now();
  const headTris = triTable(head, true);
  const bodyTris = triTable(body, false);
  const t4 = now();
  geometry = {
    head,
    body,
    headLines: lines.head,
    bodyLines: lines.body,
    eyes: lines.eyes,
    headTris,
    bodyTris,
    ms: { head: t1 - t0, body: t2 - t1, lines: t3 - t2, tris: t4 - t3, total: t4 - t0 },
  };
  return geometry;
}

/* ------------------------------------------------------------------- lines */

/** Lines sit this far (metres) off the surface. */
export const LINE_LIFT = 0.0009;

const H_PARTS = new Set<number>([PART.head, PART.tuft]);

/** Where a ray from `from` along unit `dir` first meets a grid's surface (fast field, then settled), or null. */
function hit(g: Grid, from: V, dir: V, reach = 0.6, out: number[] = [0, 0, 0], nOut: number[] = [0, 0, 0]): boolean {
  let t = 0;
  for (let guard = 0; guard < 200 && t < reach; guard++) {
    const x = from[0] + dir[0] * t, y = from[1] + dir[1] * t, z = from[2] + dir[2] * t;
    const f = gridField(g, x, y, z);
    if (f < 0.0002) {
      out[0] = x;
      out[1] = y;
      out[2] = z;
      for (let it = 0; it < 2; it++) {
        const e = gridField(g, out[0], out[1], out[2]);
        gridNormal(g, out[0], out[1], out[2], nOut);
        out[0] -= nOut[0] * e;
        out[1] -= nOut[1] * e;
        out[2] -= nOut[2] * e;
      }
      return true;
    }
    t += Math.max(f * 0.9, 0.0004);
  }
  return false;
}

interface Pen {
  pos: number[];
  alpha: number[];
}

/**
 * Draws a polyline of surface points: each param point maps to a ray (origin, direction) onto grid g,
 * kept where the part there passes `keep`. Gaps (a miss, another part, a jump) break the line.
 */
function stroke(pen: Pen, g: Grid, rays: [V, V][], alpha: number, keep: (part: number, p: number[], n: number[]) => boolean, maxStep: number): void {
  let prev: number[] | null = null;
  const p = [0, 0, 0];
  const n = [0, 0, 0];
  for (const [o, d] of rays) {
    let next: number[] | null = null;
    if (hit(g, o, d, 0.6, p, n)) {
      gridSdf(g, p[0], p[1], p[2]);
      if (keep(lastPart, p, n)) next = [p[0] + n[0] * LINE_LIFT, p[1] + n[1] * LINE_LIFT, p[2] + n[2] * LINE_LIFT];
    }
    if (prev && next && Math.hypot(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]) < maxStep) {
      pen.pos.push(...prev, ...next);
      pen.alpha.push(alpha, alpha);
    }
    prev = next;
  }
}

/** Rays straight in from the front (+z) at (x, y). */
const fromFront = (x: number, y: number): [V, V] => [[x, y, 0.4], [0, 0, -1]];
const fromBack = (x: number, y: number): [V, V] => [[x, y, -0.4], [0, 0, 1]];
/** Rays from outside toward a point, along -dir. */
const toward = (target: V, dir: V, dist = 0.35): [V, V] => [add(target, mul(dir, dist)), mul(dir, -1)];

/** Labels-change seams on a mesh: where a triangle's vertex labels differ, the line between, found by bisection. */
function seams(mesh: OwlMesh, labelAt: (x: number, y: number, z: number) => number, vertexLabel: Int32Array, want: (a: number, b: number) => number, pen: Pen, lift = LINE_LIFT): void {
  const V = mesh.pos;
  const N = mesh.normal;
  const count = V.length / 3;
  const cache = new Map<number, number[]>();
  const crossing = (a: number, b: number): number[] => {
    const key = a < b ? a * count + b : b * count + a;
    const have = cache.get(key);
    if (have) return have;
    const la = vertexLabel[a];
    let lo = 0;
    let hi = 1;
    for (let it = 0; it < 7; it++) {
      const m = (lo + hi) / 2;
      const r = labelAt(V[a * 3] + (V[b * 3] - V[a * 3]) * m, V[a * 3 + 1] + (V[b * 3 + 1] - V[a * 3 + 1]) * m, V[a * 3 + 2] + (V[b * 3 + 2] - V[a * 3 + 2]) * m);
      if (r === la) lo = m;
      else hi = m;
    }
    const m = (lo + hi) / 2;
    const out: number[] = [];
    for (let k = 0; k < 3; k++) out.push(V[a * 3 + k] + (V[b * 3 + k] - V[a * 3 + k]) * m + (N[a * 3 + k] + (N[b * 3 + k] - N[a * 3 + k]) * m) * lift);
    cache.set(key, out);
    return out;
  };
  const I = mesh.index;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const la = vertexLabel[a], lb = vertexLabel[b], lc = vertexLabel[c];
    if (la === lb && lb === lc) continue;
    if (la !== lb && lb !== lc && la !== lc) {
      const mid = [0, 1, 2].map((k) => (V[a * 3 + k] + V[b * 3 + k] + V[c * 3 + k]) / 3 + ((N[a * 3 + k] + N[b * 3 + k] + N[c * 3 + k]) / 3) * lift);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const alpha = want(vertexLabel[p], vertexLabel[q]);
        if (alpha <= 0) continue;
        pen.pos.push(...crossing(p, q), ...mid);
        pen.alpha.push(alpha, alpha);
      }
      continue;
    }
    const [lone, p, q] = la === lb ? [c, a, b] : la === lc ? [b, a, c] : [a, b, c];
    const alpha = want(vertexLabel[lone], vertexLabel[p]);
    if (alpha <= 0) continue;
    pen.pos.push(...crossing(lone, p), ...crossing(lone, q));
    pen.alpha.push(alpha, alpha);
  }
}

/** The feather edge of one scallop: a "U" whose ends rise at (-1, 0) and (1, 0) and whose bottom is at (0, -1). */
function scallop(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = Math.PI * (i / n);
    out.push([-Math.cos(t), -Math.sin(t)]);
  }
  return out;
}


/**
 * Dense flowing hairlines as iso-contours of a scalar field over a mesh: `f(i)` gives each vertex's value in
 * line units (one line per integer; NaN skips the vertex); `alphaOf(k, x, y, z)` the line's brightness (0 skips).
 * Lines are lifted off the surface; the depth test hides what is behind the solid. Cheap: no ray marching.
 */
function contours(mesh: OwlMesh, pen: Pen, f: Float64Array, alphaOf: (k: number, x: number, y: number, z: number) => number): void {
  const V = mesh.pos;
  const N = mesh.normal;
  const I = mesh.index;
  const q = [0, 0, 0, 0, 0, 0];
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2];
    const fa = f[a], fb = f[b], fc = f[c];
    if (fa !== fa || fb !== fb || fc !== fc) continue;
    const lo = Math.min(fa, fb, fc), hi = Math.max(fa, fb, fc);
    const k0 = Math.ceil(lo), k1 = Math.floor(hi);
    if (k1 < k0 || k1 - k0 > 10) continue;
    for (let k = k0; k <= k1; k++) {
      let n = 0;
      for (let e = 0; e < 3 && n < 2; e++) {
        const p = e === 0 ? a : e === 1 ? b : c;
        const r = e === 0 ? b : e === 1 ? c : a;
        const fp = f[p], fr = f[r];
        if ((fp < k) === (fr < k)) continue;
        const m = (k - fp) / (fr - fp);
        for (let d = 0; d < 3; d++) q[n * 3 + d] = V[p * 3 + d] + (V[r * 3 + d] - V[p * 3 + d]) * m + (N[p * 3 + d] + (N[r * 3 + d] - N[p * 3 + d]) * m) * LINE_LIFT;
        n++;
      }
      if (n < 2) continue;
      const al = alphaOf(k, (q[0] + q[3]) / 2, (q[1] + q[4]) / 2, (q[2] + q[5]) / 2);
      if (al <= 0) continue;
      pen.pos.push(q[0], q[1], q[2], q[3], q[4], q[5]);
      pen.alpha.push(al, al);
    }
  }
}

/** A stable pseudo-random number in [0, 1) for an integer (and a salt). */
const hash1 = (k: number, salt = 0): number => {
  let h = Math.imul(k + 0x9e3779b9 + salt * 0x85ebca6b, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** Fills the owl with dense, flowing feather hairlines (see contours): breast, wings, tail, disc, crown, tufts, stump. */
function denseLines(head: OwlMesh, body: OwlMesh, H: Pen, B: Pen): void {
  const TAU = 2 * Math.PI;
  const field = (mesh: OwlMesh, fn: (x: number, y: number, z: number, part: number, nx: number, ny: number, nz: number) => number): Float64Array => {
    const n = mesh.part.length;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = fn(mesh.pos[i * 3], mesh.pos[i * 3 + 1], mesh.pos[i * 3 + 2], mesh.part[i], mesh.normal[i * 3], mesh.normal[i * 3 + 1], mesh.normal[i * 3 + 2]);
    return out;
  };
  /** Brightness of line k: a base, a per-line spread, every `bold`th line brighter, some lines dropped, broken by a slow noise along its length. */
  const tone = (base: number, spread: number, bold: number, boldA: number, drop: number, along: (x: number, y: number, z: number) => number, salt: number) =>
    (k: number, x: number, y: number, z: number): number => {
      const h = hash1(k, salt);
      if (h < drop) return 0;
      if (Math.sin(along(x, y, z) * (30 + 50 * hash1(k, salt + 7)) + hash1(k, salt + 3) * 40) < -0.55) return 0;
      if (bold > 0 && ((k % bold) + bold) % bold === 0) return boldA;
      return base + spread * hash1(k, salt + 1);
    };
  const NAN = Number.NaN;

  /* ---- breast and belly: vertical shaft streaks, overlapping scalloped edges, fine cross-barring ---- */
  const R = 0.125;
  const onBreast = (part: number, y: number, z: number): boolean => part === PART.body && z > -0.065 && y > -0.05 && y < 0.345;
  const phi = (x: number, z: number): number => Math.atan2(x, z - BODY_Z);
  contours(body, B, field(body, (x, y, z, part) => (onBreast(part, y, z) ? (phi(x, z) * R + 0.0035 * Math.sin(y * 45 + phi(x, z) * 6)) / 0.0017 : NAN)), tone(0.34, 0.4, 9, 0.7, 0.08, (x, y) => y, 11));
  contours(body, B, field(body, (x, y, z, part) => (onBreast(part, y, z) ? (y + 0.0065 * (1 - Math.cos((phi(x, z) * R * TAU) / 0.026))) / 0.0058 : NAN)), tone(0.3, 0.3, 4, 0.55, 0.06, (x) => x, 23));
  contours(body, B, field(body, (x, y, z, part) => (onBreast(part, y, z) ? y / 0.0021 + 0.3 * Math.sin(phi(x, z) * 40) : NAN)), tone(0.15, 0.12, 0, 0, 0.25, (x) => x, 37));

  /* ---- wings: each feather's shaft and barbs, coverts as scallops ---- */
  for (const s of [-1, 1]) {
    const part = s > 0 ? PART.wingL : PART.wingR;
    const S: [number, number] = [0.255, -0.085];
    const T: [number, number] = [FLOOR + 0.012, -0.315 + BODY_Z];
    const ax: [number, number] = [T[0] - S[0], T[1] - S[1]];
    const len = Math.hypot(ax[0], ax[1]);
    const a: [number, number] = [ax[0] / len, ax[1] / len];
    const b: [number, number] = [-a[1], a[0]];
    const w = (u: number): number => (u < 0.3 ? 0.095 + (0.04 - 0.095) * (u / 0.3) : 0.04 + (0.008 - 0.04) * ((u - 0.3) / 0.7));
    // The wing's (u along, v across in metres) at a surface point.
    const uv = (y: number, z: number): [number, number] => {
      const dy = y - S[0], dz = z - S[1];
      const u = (dy * a[0] + dz * a[1]) / len;
      return [u, dy * b[0] + dz * b[1]];
    };
    const inWing = (p: number, y: number, z: number): boolean => {
      return p === part;
    };
    contours(body, B, field(body, (x, y, z, p) => (inWing(p, y, z) ? uv(y, z)[1] / 0.0017 + 0.4 * Math.sin(uv(y, z)[0] * 30) : NAN)), tone(0.3, 0.4, 7, 0.75, 0.06, (x, y) => y, 51 + s));
    contours(body, B, field(body, (x, y, z, p) => { if (!inWing(p, y, z)) return NAN; const [u, v] = uv(y, z); return u > 0.28 ? (u * len - 0.7 * v) / 0.0026 : NAN; }), tone(0.22, 0.22, 0, 0, 0.1, (x, y) => y, 61 + s));
    contours(body, B, field(body, (x, y, z, p) => { if (!inWing(p, y, z)) return NAN; const [u, v] = uv(y, z); return u <= 0.32 ? (u * len + 0.0065 * (1 - Math.cos((v * TAU) / 0.022))) / 0.005 : NAN; }), tone(0.34, 0.3, 4, 0.6, 0.05, (x, y) => y, 71 + s));
  }

  /* ---- tail: long shafts and barring ---- */
  {
    const ta = norm([0, -0.55, -0.85]);
    const cy = -0.015, cz = -0.12 + BODY_Z;
    contours(body, B, field(body, (x, y, z, p) => (p === PART.tail ? x / 0.0015 + 0.3 * Math.sin((y - cy) * ta[1] * 60 + (z - cz) * ta[2] * 60) : NAN)), tone(0.3, 0.35, 8, 0.7, 0.08, (x, y) => y, 81));
    contours(body, B, field(body, (x, y, z, p) => (p === PART.tail ? ((y - cy) * ta[1] + (z - cz) * ta[2] + 0.002 * Math.sin(x * 120)) / 0.0035 : NAN)), tone(0.2, 0.15, 0, 0, 0.2, (x) => x, 91));
  }

  /* ---- feathered legs: fine downward strokes ---- */
  contours(body, B, field(body, (x, y, z, p) => (p === PART.foot ? (x + 0.002 * Math.sin(y * 150)) / 0.0013 : NAN)), tone(0.3, 0.35, 6, 0.6, 0.08, (x, y) => y, 191));
  contours(body, B, field(body, (x, y, z, p) => (p === PART.foot ? y / 0.0035 : NAN)), tone(0.16, 0.14, 0, 0, 0.2, (x) => x, 193));

  /* ---- the stump: wood grain down the sides, rings on top ---- */
  {
    const [cx, , cz] = STUMP.c;
    contours(body, B, field(body, (x, y, z, p, nx, ny) => {
      if (p !== PART.branch || ny > 0.6) return NAN;
      const psi = Math.atan2(x - cx, z - cz);
      return (psi * STUMP.R + 0.007 * Math.sin(y * 55 + psi * 9) + 0.004 * Math.sin(y * 140 + psi * 23)) / 0.0026;
    }), tone(0.26, 0.4, 6, 0.6, 0.1, (x, y) => y, 101));
    contours(body, B, field(body, (x, y, z, p, nx, ny) => (p === PART.branch && ny <= 0.6 ? (y + 0.004 * Math.sin(Math.atan2(x - cx, z - cz) * 5 + y * 90)) / 0.0042 : NAN)), tone(0.14, 0.14, 0, 0, 0.3, (x) => x, 111));
    contours(body, B, field(body, (x, y, z, p, nx, ny) => {
      if (p !== PART.branch || ny < 0.5) return NAN;
      const psi = Math.atan2(x - cx - 0.012, z - cz + 0.01);
      return (Math.hypot(x - cx - 0.012, z - cz + 0.01) + 0.006 * Math.sin(3 * psi) + 0.004 * Math.sin(7 * psi + 1)) / 0.0028;
    }), tone(0.24, 0.3, 5, 0.5, 0.05, (x, y, z) => z, 121));
  }

  /* ---- facial disc: dense rings and rays round each eye ---- */
  {
    const eyeOf = (x: number): (typeof EYES)[number] => (x < 0 ? EYES[0] : EYES[1]);
    const rho = (x: number, y: number): number => Math.hypot(x - eyeOf(x).centre[0], y - eyeOf(x).centre[1]);
    contours(head, H, field(head, (x, y, z, p) => (p === PART.disc && rho(x, y) > 0.034 && rho(x, y) < 0.105 && z > 0.0 ? rho(x, y) / 0.0014 : NAN)), tone(0.34, 0.4, 5, 0.75, 0.04, (x, y) => y, 131));
    contours(head, H, field(head, (x, y, z, p) => (p === PART.disc && rho(x, y) > 0.034 && rho(x, y) < 0.105 && z > 0.0 ? (Math.atan2(y - eyeOf(x).centre[1], x - eyeOf(x).centre[0]) * 0.06) / 0.0014 : NAN)), tone(0.22, 0.25, 0, 0, 0.1, (x, y) => rho(x, y), 141));
  }

  /* ---- crown and back of the head: streaks flowing down from the top ---- */
  contours(head, H, field(head, (x, y, z, p) => (p === PART.head ? (Math.atan2(x, z + 0.006) * 0.1 + 0.003 * Math.sin(y * 60 + x * 40)) / 0.0017 : NAN)), tone(0.28, 0.35, 8, 0.6, 0.1, (x, y) => y, 151));
  contours(head, H, field(head, (x, y, z, p) => (p === PART.head ? (y + 0.004 * (1 - Math.cos(Math.atan2(x, z + 0.006) * 14))) / 0.005 : NAN)), tone(0.18, 0.2, 0, 0, 0.2, (x) => x, 161));

  /* ---- ear tufts: many fine strokes along each tuft, with barbs ---- */
  for (const t of TUFTS) {
    const axis = norm(sub(t.b, t.a));
    const side = norm(cross(axis, [0, 0, 1]));
    const mine = (x: number): boolean => x * t.a[0] > 0;
    const lat = (x: number, y: number, z: number): number => dot(sub([x, y, z], t.a), side);
    const alo = (x: number, y: number, z: number): number => dot(sub([x, y, z], t.a), axis);
    contours(head, H, field(head, (x, y, z, p) => (p === PART.tuft && mine(x) ? lat(x, y, z) / 0.00075 + 0.5 * Math.sin(alo(x, y, z) * 90) : NAN)), tone(0.38, 0.4, 6, 0.8, 0.05, (x, y, z) => alo(x, y, z), 171 + (t.a[0] > 0 ? 1 : 0)));
    contours(head, H, field(head, (x, y, z, p) => (p === PART.tuft && mine(x) ? (alo(x, y, z) - 0.5 * lat(x, y, z)) / 0.0017 : NAN)), tone(0.2, 0.2, 0, 0, 0.1, (x, y, z) => lat(x, y, z), 181 + (t.a[0] > 0 ? 1 : 0)));
  }
}

function drawLines(head: OwlMesh, body: OwlMesh): { head: OwlLines; body: OwlLines; eyes: OwlEyeLines } {
  const hg = headGrid!;
  const bg = bodyGrid!;
  const H: Pen = { pos: [], alpha: [] };
  const B: Pen = { pos: [], alpha: [] };
  const E: Pen & { eye: number[] } = { pos: [], alpha: [], eye: [] };
  const U = scallop(6);
  const rnd = mulberry32(0x0071c0de);
  const seg = (pen: Pen, a: V, b: V, alpha: number): void => {
    pen.pos.push(...a, ...b);
    pen.alpha.push(alpha, alpha);
  };

  /* ---- eyes: an iris ring with fine radial fibres and a pupil ring (no fill), under a lid ring ---- */
  const RINGS: [number, number][] = [
    [0.0238, 0.5],
    [0.0178, 0.9],
    [0.0167, 0.3],
    [0.0136, 0.14],
    [0.0102, 0.88],
    [0.0088, 0.3],
  ];
  EYES.forEach((e, k) => {
    const u = cross(e.up, e.axis);
    const R = EYE_R + LINE_LIFT * 0.8;
    const on = (rho: number, a: number): V => {
      const h = Math.sqrt(R * R - rho * rho);
      return add(add(e.centre, mul(e.axis, h)), add(mul(u, rho * Math.cos(a)), mul(e.up, rho * Math.sin(a))));
    };
    for (const [rho, alpha] of RINGS) {
      const steps = 72;
      let prev: V | null = null;
      for (let i = 0; i <= steps; i++) {
        const p = on(rho, (i / steps) * 2 * Math.PI);
        if (prev) {
          E.pos.push(...prev, ...p);
          E.alpha.push(alpha, alpha);
          E.eye.push(k, k);
        }
        prev = p;
      }
    }
    // The iris's fine radial fibres, between the pupil ring and the rim.
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * 2 * Math.PI + 0.04 * (i % 3);
      const r0 = 0.0108;
      const r1 = 0.0172 - (i % 2) * 0.0024;
      let prev: V | null = null;
      for (let j = 0; j <= 3; j++) {
        const p = on(r0 + ((r1 - r0) * j) / 3, a);
        if (prev) {
          E.pos.push(...prev, ...p);
          E.alpha.push(0.24, 0.24);
          E.eye.push(k, k);
        }
        prev = p;
      }
    }
  });

  /* ---- the head's seams: the facial disc's edge, the eye sockets, the beak ---- */
  const headLabel = (x: number, y: number, z: number): number => {
    headSdf(x, y, z);
    return lastPart === PART.tuft ? PART.head : lastPart;
  };
  const hv = new Int32Array(head.part.length);
  for (let v = 0; v < hv.length; v++) hv[v] = head.part[v] === PART.tuft ? PART.head : head.part[v];
  const rimStart = H.pos.length;
  seams(head, headLabel, hv, (a, b) => {
    const has = (p: number): boolean => a === p || b === p;
    if (has(PART.beak)) return 0.3;
    if (has(PART.eye)) return 0;
    if (has(PART.disc) && has(PART.head)) return 0.5;
    return 0;
  }, H);
  // The edge's fine feathering: short strokes leaving it outward, every few millimetres.
  {
    const rim: number[][] = [];
    for (let s = rimStart; s < H.pos.length; s += 6) {
      const a = H.pos.slice(s, s + 3);
      const b = H.pos.slice(s + 3, s + 6);
      if (Math.abs(H.alpha[s / 3] - 0.5) > 1e-6) continue;
      rim.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
    }
    const n = [0, 0, 0];
    const kept: number[][] = [];
    for (const p of rim) {
      if (kept.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.0042)) continue;
      kept.push(p);
      gridNormal(hg, p[0], p[1], p[2], n);
      const mid: V = [0, 0.41, 0.06];
      const away = across(sub(p as V, mid), n as V);
      const len = 0.0032 + 0.0026 * rnd();
      const q: V = add(p as V, mul(away, len));
      const out = [0, 0, 0];
      const nn = [0, 0, 0];
      if (hit(hg, add(q, mul(n as V, 0.02)), mul(n as V, -1), 0.05, out, nn)) {
        H.pos.push(...p, out[0] + nn[0] * LINE_LIFT, out[1] + nn[1] * LINE_LIFT, out[2] + nn[2] * LINE_LIFT);
        H.alpha.push(0.24, 0.12);
      }
    }
  }

  /* ---- the bold dark rim: a dense band of bright hairlines down each side of the face ---- */
  {
    const p = [0, 0, 0];
    const n = [0, 0, 0];
    const edge = (s: number, y: number): number | null => {
      let last: number | null = null;
      for (let x = 0.035; x <= 0.15; x += 0.001) {
        const [o, d] = fromFront(s * x, y);
        if (!hit(hg, o, d, 0.6, p, n)) break;
        gridSdf(hg, p[0], p[1], p[2]);
        if (lastPart === PART.disc) last = x;
      }
      return last;
    };
    for (const s of [-1, 1]) {
      const xs: (number | null)[] = [];
      const ys: number[] = [];
      for (let y = 0.337; y <= 0.481; y += 0.003) {
        ys.push(y);
        xs.push(edge(s, y));
      }
      // Smooth the found edge (a moving average over neighbours) so the band flows.
      const sm = xs.map((_, i) => {
        let sum = 0, n = 0;
        for (let k = -3; k <= 3; k++) {
          const v = xs[i + k];
          if (v !== undefined && v !== null) { sum += v; n++; }
        }
        return xs[i] === null || n === 0 ? null : sum / n;
      });
      for (let i = 0; i < xs.length; i++) xs[i] = sm[i];
      const OFF = Array.from({ length: 14 }, (_, j) => 0.0098 - j * 0.0014);
      const ALP = OFF.map((_, j) => 0.4 + 0.55 * Math.exp(-(((j - 4.5) / 3.6) ** 2)));
      OFF.forEach((off, j) => {
        const rays: [V, V][] = [];
        for (let i = 0; i < ys.length; i++) {
          const x = xs[i];
          if (x === null || ys[i] < 0.341 + 0.0013 * Math.min(j, 8) || ys[i] > 0.477 - 0.0018 * Math.min(j, 8)) continue;
          rays.push(fromFront(s * (x + off), ys[i]));
        }
        stroke(H, hg, rays, ALP[j], (part) => part === PART.disc || part === PART.head, 0.016);
      });
    }
  }

  /* ---- the disc: faint radial feathers round each eye out toward the rim ---- */
  EYES.forEach((e, k) => {
    const other = EYES[1 - k].centre;
    const s = k === 0 ? -1 : 1;
    for (let r = 0; r < 30; r++) {
      const a = (r / 30) * 2 * Math.PI + 0.05 * s;
      const dx = Math.cos(a), dy = Math.sin(a);
      if (dx * -s > 0.4) continue;
      const rays: [V, V][] = [];
      const r1 = 0.082 - 0.01 * (r % 2);
      for (let t = 0.036; t <= r1; t += 0.003) {
        const x = e.centre[0] + dx * t * 1.04;
        const y = e.centre[1] + dy * t;
        if (Math.hypot(x - other[0], y - other[1]) < t) break;
        rays.push(fromFront(x, y));
      }
      stroke(H, hg, rays, 0.1, (part) => part === PART.disc, 0.012);
    }
  });

  /* ---- the heavy brows: a band of strokes over each eye, meeting in a soft V above the beak ---- */
  for (const s of [-1, 1]) {
    const ALP = [0.4, 0.34, 0.28, 0.22, 0.18, 0.14];
    for (let l = 0; l < 6; l++) {
      const q = -0.75 + l * 0.3;
      const rays: [V, V][] = [];
      for (let t = 0; t <= 1.0001; t += 0.04) {
        const x = s * (0.012 + 0.076 * t);
        const yc = 0.456 + 0.014 * t;
        rays.push(fromFront(x, yc + q * (0.0082 - 0.002 * t)));
      }
      stroke(H, hg, rays, ALP[l], (part) => part === PART.disc || part === PART.head, 0.016);
    }
  }

  /* ---- bristles: fine lines radiating from between the eyes and from the beak ---- */
  {
    const fan = (ox: number, oy: number, n: number, a0: number, a1: number, r0: number, lo: number, hi: number, alpha: number): void => {
      for (let i = 0; i < n; i++) {
        const a = a0 + ((a1 - a0) * (i + 0.5)) / n + (rnd() - 0.5) * 0.05;
        const r1 = lo + (hi - lo) * rnd() * (0.6 + 0.4 * Math.abs(Math.sin(a)));
        const rays: [V, V][] = [];
        for (let t = r0; t <= r1; t += 0.003) rays.push(fromFront(ox + Math.cos(a) * t, oy + Math.sin(a) * t));
        stroke(H, hg, rays, alpha * (0.7 + 0.6 * rnd()), (part) => part === PART.disc || part === PART.head || part === PART.beak, 0.014);
      }
    };
    fan(0, 0.452, 40, -Math.PI * 0.9, -Math.PI * 0.1, 0.004, 0.03, 0.07, 0.3);
    fan(0, 0.381, 40, -Math.PI * 0.97, -Math.PI * 0.03, 0.013, 0.03, 0.062, 0.26);
  }

  /* ---- the beak's ridge ---- */
  {
    const rays: [V, V][] = [];
    for (let y = BEAK_TOP[1] + 0.011; y >= BEAK_TIP[1] - 0.001; y -= 0.0015) rays.push(fromFront(0, y));
    stroke(H, hg, rays, 0.3, (part) => part === PART.beak, 0.006);
  }

  /* ---- ear tufts: feather barbs along each tuft, front and back ---- */
  for (const t of TUFTS) {
    const axis = norm(sub(t.b, t.a));
    const side = norm(cross(axis, [0, 0, 1]));
    for (const face of [1, -1]) {
      for (const o of [-0.7, -0.45, -0.22, 0, 0.22, 0.45, 0.7]) {
        const rays: [V, V][] = [];
        for (let u = -0.1; u <= 1.0001; u += 0.04) {
          const r = t.r1 + (t.r2 - t.r1) * clamp(u, 0, 1);
          const c = add(lerp(t.a, t.b, u), mul(side, o * r));
          rays.push([add(c, [0, 0, face * 0.2]), [0, 0, -face]]);
        }
        stroke(H, hg, rays, o === 0 ? 0.32 : 0.17, (part) => part === PART.tuft, 0.01);
      }
    }
  }

  /* ---- the crown and the back of the head: fine dark streaks running down from the top ---- */
  {
    const c: V = [0, 0.425, -0.006];
    for (let row = 0; row < 12; row++) {
      const el = 1.38 - row * 0.115;
      if (el < -0.5) break;
      const ring = Math.max(0.12, Math.cos(el));
      const n = Math.max(4, Math.round((2 * Math.PI * ring * 0.11) / 0.0105));
      for (let i = 0; i < n; i++) {
        if (rnd() < 0.22) continue;
        const az = ((i + (row % 2) * 0.5 + (rnd() - 0.5) * 0.4) / n) * 2 * Math.PI;
        const len = 0.16 + 0.2 * rnd();
        const rays: [V, V][] = [];
        for (let j = 0; j <= 3; j++) {
          const e2 = el - (len * j) / 3;
          rays.push(toward(c, [Math.cos(e2) * Math.sin(az), Math.sin(e2), Math.cos(e2) * Math.cos(az)], 0.3));
        }
        stroke(H, hg, rays, 0.1 + 0.07 * rnd(), (part) => H_PARTS.has(part), 0.014);
      }
    }
  }

  /* ---- the body's seams: wings over the body, the tail, the feet on the stump ---- */
  const bodyLabel = (x: number, y: number, z: number): number => {
    bodySdf(x, y, z);
    return lastPart;
  };
  const bv = Int32Array.from(body.part);
  seams(body, bodyLabel, bv, (a, b) => {
    const has = (p: number): boolean => a === p || b === p;
    if (has(PART.wingL) || has(PART.wingR)) return has(PART.body) ? 0.42 : 0.2;
    if (has(PART.foot) && has(PART.branch)) return 0.36;
    if (has(PART.tail)) return 0.22;
    if (has(PART.foot)) return 0.2;
    return 0;
  }, B);

  /* ---- the breast and belly: short dark shaft streaks, scattered down the front, with fine cross-barring ---- */
  {
    const keep = (part: number, p: number[]): boolean => part === PART.body && p[2] > -0.065;
    const R = 0.125;
    for (let row = 0; ; row++) {
      const y = 0.336 - row * 0.0125;
      if (y < 0.04) break;
      const belly = smoothstep(0.3, 0.06, y);
      const step = (0.0125 * (0.95 + 0.5 * belly)) / R;
      const n = Math.ceil((2 * Math.PI) / step);
      for (let i = 0; i < n; i++) {
        const phi = ((i + (row % 2) * 0.5 + (rnd() - 0.5) * 0.5) / n) * 2 * Math.PI - Math.PI;
        if (Math.abs(phi) > 2.05) continue;
        if (rnd() < 0.3 + 0.2 * belly) continue;
        const len = (0.016 + 0.036 * rnd()) * (1 - 0.35 * (Math.abs(phi) / 2.05)) * (1 - 0.3 * belly);
        const rays: [V, V][] = [];
        const tilt = -Math.sign(phi) * 0.14;
        const m = 4;
        for (let j = 0; j <= m; j++) {
          const u = j / m;
          const a = phi + (tilt * len * u) / R;
          rays.push(toward([0, y - len * u, BODY_Z], [Math.sin(a), 0, Math.cos(a)], 0.3));
        }
        const alpha = (0.44 - 0.14 * belly) * (0.75 + 0.5 * rnd());
        stroke(B, bg, rays, alpha, keep, 0.012);
        // Cross-barring: two fine ticks across the shaft.
        if (len > 0.03) {
          for (const u of [0.3, 0.62]) {
            const yy = y - len * u;
            const a = phi + (tilt * len * u) / R;
            const half = 0.0062 / R;
            stroke(B, bg, [-1, 0, 1].map((q) => toward([0, yy + 0.0012 * q * q, BODY_Z], [Math.sin(a + q * half), 0, Math.cos(a + q * half)], 0.3)), 0.1, keep, 0.01);
          }
        }
      }
    }
  }

  /* ---- the wings: coverts at the shoulder, scapular spots along the top edge, long layered flight feathers ---- */
  for (const s of [-1, 1]) {
    const part = s > 0 ? PART.wingL : PART.wingR;
    const keep = (p: number): boolean => p === part;
    // The wing's own frame in the side view (y, z): u runs from the shoulder S down and back to the tip T,
    // q across it (-1 the lower edge, +1 the top edge), scaled by the wing's width w(u) there.
    const S: [number, number] = [0.255, -0.085];
    const T: [number, number] = [FLOOR + 0.012, -0.315 + BODY_Z];
    const ax: [number, number] = [T[0] - S[0], T[1] - S[1]];
    const len = Math.hypot(ax[0], ax[1]);
    const a: [number, number] = [ax[0] / len, ax[1] / len];
    const b: [number, number] = [-a[1], a[0]]; // across, toward the back and up
    const w = (u: number): number => (u < 0.3 ? 0.095 + (0.04 - 0.095) * (u / 0.3) : 0.04 + (0.008 - 0.04) * ((u - 0.3) / 0.7));
    const at = (u: number, q: number): [V, V] => {
      const v = q * w(u);
      const y = S[0] + a[0] * u * len + b[0] * v;
      const z = S[1] + a[1] * u * len + b[1] * v;
      return [[s * 0.4, y, z], [-s, 0, 0]];
    };
    // Coverts: rows of small feather edges, pointing down the wing.
    for (let row = 0; row < 17; row++) {
      const u = 0.02 + row * 0.026;
      const lo = -0.95 - 0.7 * Math.max(0, 1 - u / 0.4);
      const cols = Math.max(3, Math.round((w(u) * (0.95 - lo)) / 0.0145));
      for (let i = 0; i < cols; i++) {
        const q = lo + ((i + (row % 2) * 0.5) / cols) * (0.95 - lo);
        const rays: [V, V][] = [];
        for (const [ux, uy] of U) rays.push(at(u - (uy * 0.0062) / len - 0.0062 / len, q + (ux * 0.0068) / w(u)));
        stroke(B, bg, rays, 0.1, keep, 0.012);
      }
    }
    // The white scapular spots: a row of small bright oval outlines along the wing's top edge.
    for (let i = 0; i < 7; i++) {
      const u = 0.07 + i * 0.066;
      const q = 0.36 - 0.02 * i;
      const au = (0.0165 - 0.0011 * i) / len;
      const aq = (0.0092 - 0.0006 * i) / w(u);
      for (const [k, alpha] of [[1, 0.9], [0.5, 0.35]] as const) {
        const rays: [V, V][] = [];
        for (let t = 0; t <= 2 * Math.PI + 1e-6; t += Math.PI / 8) rays.push(at(u + au * k * Math.cos(t), q + aq * k * Math.sin(t)));
        stroke(B, bg, rays, alpha, keep, 0.012);
      }
    }
    // Flight feathers: long edges down the wing, each closing in a rounded tip; the tips step back.
    const FEATHERS = 11;
    for (let f = 0; f < FEATHERS; f++) {
      const q0 = -0.92 + (1.84 * f) / (FEATHERS - 1);
      const uStart = 0.3 + 0.012 * f;
      const uEnd = 0.99 - 0.042 * f;
      const rays: [V, V][] = [];
      for (let u = uStart; u <= uEnd; u += 0.012) rays.push(at(u, q0 + 0.04 * Math.sin(u * 7 + f)));
      const qEnd = q0 + 0.04 * Math.sin(uEnd * 7 + f);
      for (let t = 0; t <= Math.PI + 1e-6; t += Math.PI / 8) rays.push(at(uEnd + (Math.sin(t) * 0.009) / len, qEnd + ((1 - Math.cos(t)) * 0.0059) / w(uEnd)));
      stroke(B, bg, rays, 0.2, keep, 0.014);
      // Fine barring across the feather.
      for (let u = uStart + 0.03; u < uEnd - 0.01; u += 0.034) {
        const dq = 0.1;
        stroke(B, bg, [at(u, q0 + 0.01), at(u + 0.004, q0 + 0.01 + dq * 0.5), at(u + 0.007, q0 + 0.01 + dq)], 0.085, keep, 0.01);
      }
    }
  }

  /* ---- the tail: long feather edges with rounded tips, both faces ---- */
  {
    const c: V = [0, -0.015, -0.12 + BODY_Z];
    const ta = norm([0, -0.55, -0.85]);
    const nTop = norm(cross(X, ta));
    for (const face of [-1, 1]) {
      const n = mul(nTop, face);
      for (let f = -3; f <= 3; f++) {
        const x0 = f * 0.0125;
        const rays: [V, V][] = [];
        const uEnd = 0.094 - 0.003 * Math.abs(f);
        const P = (x: number, u: number): [V, V] => {
          const p = add(add(c, mul(ta, u)), [x, 0, 0]);
          return [add(p, mul(n, 0.2)), mul(n, -1)];
        };
        for (let u = -0.05; u <= uEnd; u += 0.006) rays.push(P(x0 - 0.006, u));
        for (let t = 0; t <= Math.PI + 1e-6; t += Math.PI / 8) rays.push(P(x0 - 0.006 * Math.cos(t), uEnd + 0.005 * Math.sin(t)));
        stroke(B, bg, rays, 0.15, (p) => p === PART.tail, 0.012);
        for (let u = -0.02; u < uEnd - 0.006; u += 0.014) stroke(B, bg, [-0.0045, 0, 0.0045].map((dx) => P(x0 + dx, u)), 0.06, (p) => p === PART.tail, 0.01);
      }
    }
  }

  /* ---- the feet: feathered legs, ringed toes and hooked talons gripping the stump ---- */
  for (const x of FEET) {
    for (let i = 0; i < 10; i++) {
      const xx = x - 0.026 + i * 0.0058;
      const rays: [V, V][] = [];
      for (let y = FLOOR + 0.098; y >= FLOOR + 0.014; y -= 0.0045) rays.push(fromFront(xx + 0.0015 * Math.sin(y * 400 + i), y));
      stroke(B, bg, rays, 0.09, (p) => p === PART.foot, 0.008);
    }
    for (const ang of TOE_ANGLE) {
      const { base, tip, dir } = toeEnds(x, ang);
      const side = norm(cross(dir, UP));
      for (const u of [0.3, 0.52, 0.72]) {
        const c = lerp(base, tip, u);
        const rays: [V, V][] = [];
        for (let t = -1.55; t <= 1.5501; t += 0.31) rays.push(toward(c, norm(add(mul(UP, Math.cos(t)), mul(side, Math.sin(t)))), 0.08));
        stroke(B, bg, rays, 0.22, (p) => p === PART.foot, 0.006);
      }
      // The talon: a thin hooked crescent bending down over the stump's top, from the toe's tip.
      const outer: V[] = [];
      const inner: V[] = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        const p: V = [tip[0] + dir[0] * 0.0125 * Math.sin((t * Math.PI) / 2), tip[1] + 0.003 - 0.026 * t * t, tip[2] + dir[2] * 0.0125 * Math.sin((t * Math.PI) / 2)];
        inner.push(p);
        outer.push([p[0], p[1] + 0.0048 * (1 - t) + 0.0004, p[2]]);
      }
      for (const line of [outer, inner]) for (let i = 1; i < line.length; i++) seg(B, line[i - 1], line[i], 0.62);
      seg(B, inner[0], outer[0], 0.5);
    }
  }

  /* ---- the stump: bark, a rough top edge, cracks and growth rings ---- */
  {
    const keep = (p: number): boolean => p === PART.branch;
    const [cx, , cz] = STUMP.c;
    // Bark: broken vertical lines round the sides.
    const BARK = 56;
    for (let k = 0; k < BARK; k++) {
      const base = (k / BARK) * 2 * Math.PI + 0.06 * Math.sin(k * 2.3);
      let rays: [V, V][] = [];
      for (let y = FLOOR - 0.098; y <= FLOOR - 0.006; y += 0.0065) {
        const ang = base + 0.045 * Math.sin(y * 36 + k * 1.7) + 0.02 * Math.sin(y * 91 + k);
        rays.push(toward([cx, y, cz], [Math.sin(ang), 0, Math.cos(ang)], 0.3));
        if (rnd() < 0.09 && rays.length > 2) {
          stroke(B, bg, rays, k % 4 === 0 ? 0.13 : 0.085, keep, 0.012);
          rays = [];
        }
      }
      stroke(B, bg, rays, k % 4 === 0 ? 0.13 : 0.085, keep, 0.012);
    }
    // The rough top edge, bold, with a second line just inside it on top.
    const rimA: [V, V][] = [];
    const rimB: [V, V][] = [];
    const N = 220;
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * 2 * Math.PI - Math.PI;
      const r = STUMP.R * stumpRadius(t);
      const jag = 0.002 * Math.sin(t * 41) + 0.0015 * Math.sin(t * 67 + 1);
      const crest: V = [cx + Math.sin(t) * (r - 0.004), FLOOR + stumpTop(t) - 0.004 + jag, cz + Math.cos(t) * (r - 0.004)];
      const d = norm([Math.sin(t), 0.8, Math.cos(t)]);
      rimA.push([add(crest, mul(d, 0.15)), mul(d, -1)]);
      const inner: V = [cx + Math.sin(t) * (r - 0.02), 0.2, cz + Math.cos(t) * (r - 0.02)];
      rimB.push([inner, [0, -1, 0]]);
    }
    stroke(B, bg, rimA, 0.55, keep, 0.012);
    stroke(B, bg, rimB, 0.22, keep, 0.012);
    // Cracks: a few jagged runs down the side from the top.
    for (let k = 0; k < 7; k++) {
      let ang = (k / 7) * 2 * Math.PI + 0.4;
      const rays: [V, V][] = [];
      const yTop = FLOOR - 0.006 - 0.01 * rnd();
      const yEnd = FLOOR - 0.04 - 0.055 * rnd();
      for (let y = yTop; y >= yEnd; y -= 0.0055) {
        ang += (rnd() - 0.5) * 0.06;
        rays.push(toward([cx, y, cz], [Math.sin(ang), 0, Math.cos(ang)], 0.3));
      }
      stroke(B, bg, rays, 0.3, keep, 0.012);
    }
    // Growth rings on the top.
    for (const [rho, alpha] of [[0.06, 0.12], [0.11, 0.1], [0.16, 0.09], [0.205, 0.08]] as const) {
      const rays: [V, V][] = [];
      for (let i = 0; i <= 90; i++) {
        const t = (i / 90) * 2 * Math.PI;
        const w = rho * (1 + 0.06 * Math.sin(t * 3 + rho * 40) + 0.03 * Math.sin(t * 7));
        rays.push([[cx + 0.012 + Math.sin(t) * w, 0.2, cz - 0.01 + Math.cos(t) * w], [0, -1, 0]]);
      }
      stroke(B, bg, rays, alpha, keep, 0.012);
    }
  }

  denseLines(head, body, H, B);

  return {
    head: { pos: Float32Array.from(H.pos), alpha: Float32Array.from(H.alpha) },
    body: { pos: Float32Array.from(B.pos), alpha: Float32Array.from(B.alpha) },
    eyes: { pos: Float32Array.from(E.pos), alpha: Float32Array.from(E.alpha), eye: Float32Array.from(E.eye) },
  };
}

/* ------------------------------------------------------------------ tracts */

export const TRACTS = ["head", "disc", "breast", "belly", "wingL", "wingR", "tail", "branch"] as const;
export const TRACT = { head: 0, disc: 1, breast: 2, belly: 3, wingL: 4, wingR: 5, tail: 6, branch: 7 } as const;
/** Breast above, belly below. */
export const BREAST_Y = 0.2;
/** Body surface behind this z, above BACK_WING_Y, belongs to the wing on its side (the lower back to the belly). */
const BACK_Z = -0.07;
const BACK_WING_Y = 0.12;
/** The core runs down the breast's centre line between these heights. */
export const CORE_Y = [0.09, 0.3] as const;

/** Is a disc point in the eye or beak zone (no notes)? */
function eyeOrBeak(x: number, y: number, z: number): boolean {
  for (const e of EYES) if (Math.hypot(x - e.centre[0], y - e.centre[1]) < 0.034 && z > 0.03) return true;
  return Math.abs(x) < 0.02 && y > BEAK_TIP[1] - 0.008 && y < BEAK_TOP[1] + 0.018 && z > 0.05;
}

/** The tract a surface point (metres, rest pose) belongs to, from its part; -9 for none. */
export function tractOf(part: number, x: number, y: number, z: number): number {
  switch (part) {
    case PART.head:
    case PART.tuft:
      return TRACT.head;
    case PART.disc:
      return eyeOrBeak(x, y, z) ? -9 : TRACT.disc;
    case PART.body:
      if (z < BACK_Z && y > BACK_WING_Y) return x > 0 ? TRACT.wingL : TRACT.wingR;
      return y >= BREAST_Y ? TRACT.breast : TRACT.belly;
    case PART.wingL:
      return TRACT.wingL;
    case PART.wingR:
      return TRACT.wingR;
    case PART.tail:
      return TRACT.tail;
    case PART.branch:
      return TRACT.branch;
    default:
      return -9;
  }
}

/** The core's strip: front of the body, near the centre line. */
const inCore = (core: number, part: number, x: number, y: number, z: number): boolean =>
  core > 0 && part === PART.body && z > 0 && y >= CORE_Y[0] && y <= CORE_Y[1] && Math.abs(x) < core;

function triTable(mesh: OwlMesh, head: boolean): Tris {
  const I = mesh.index;
  const V = mesh.pos;
  const N = mesh.normal;
  const count = I.length / 3;
  const area = new Float32Array(count);
  const centre = new Float32Array(count * 3);
  const part = new Int8Array(count);
  const clear = new Uint8Array(count);
  const tract = new Int8Array(count);
  const own = head ? headGrid! : bodyGrid!;
  const n = [0, 0, 0];
  for (let t = 0; t < count; t++) {
    const a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
    const ab: V = [V[b * 3] - V[a * 3], V[b * 3 + 1] - V[a * 3 + 1], V[b * 3 + 2] - V[a * 3 + 2]];
    const ac: V = [V[c * 3] - V[a * 3], V[c * 3 + 1] - V[a * 3 + 1], V[c * 3 + 2] - V[a * 3 + 2]];
    const cr = cross(ab, ac);
    area[t] = 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
    const x = (V[a * 3] + V[b * 3] + V[c * 3]) / 3;
    const y = (V[a * 3 + 1] + V[b * 3 + 1] + V[c * 3 + 1]) / 3;
    const z = (V[a * 3 + 2] + V[b * 3 + 2] + V[c * 3 + 2]) / 3;
    centre[t * 3] = x;
    centre[t * 3 + 1] = y;
    centre[t * 3 + 2] = z;
    const pa = mesh.part[a], pb = mesh.part[b], pc = mesh.part[c];
    part[t] = pa === pb || pa === pc ? pa : pb === pc ? pb : pa;
    tract[t] = tractOf(part[t], x, y, z);
    n[0] = N[a * 3] + N[b * 3] + N[c * 3];
    n[1] = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1];
    n[2] = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    // Clear: not in a crevice (the field 1 cm out along the normal is well clear), and not under the other field.
    const ox = x + (n[0] / l) * 0.01, oy = y + (n[1] / l) * 0.01, oz = z + (n[2] / l) * 0.01;
    let ok = gridField(own, ox, oy, oz) > 0.0062;
    if (ok && head) ok = y > 0.33 && gridField(bodyGrid!, x, y, z) > 0.006 && gridField(bodyGrid!, ox, oy, oz) > 0.006;
    if (ok && !head && y > 0.285) {
      // Clear of the head at every turn it can take.
      for (const ang of HEAD_TURN_TESTS) {
        const [rx, rz] = turnXZ(x, z, -(HEAD_REST + ang));
        if (gridField(headGrid!, rx, y, rz) < 0.01) {
          ok = false;
          break;
        }
      }
    }
    // The stump takes notes only on its front rim (the top's outer band and the upper side).
    if (ok && part[t] === PART.branch) ok = y > FLOOR - 0.03 && Math.hypot(x - STUMP.c[0], z - STUMP.c[2]) > 0.14 && z > STUMP.c[2] - 0.03;
    clear[t] = ok ? 1 : 0;
  }
  return { head, a: I, area, centre, part, tract, clear };
}

/** The head turns a body point must stay clear of (radians). */
const HEAD_TURN_TESTS = [-1.28, -0.85, -0.42, 0, 0.42, 0.85, 1.28];

/** Turn (x, z) about the head's pivot by angle a (radians, about +y). */
export function turnXZ(x: number, z: number, a: number): [number, number] {
  const c = Math.cos(a), s = Math.sin(a);
  const qx = x - PIVOT[0], qz = z - PIVOT[1];
  return [PIVOT[0] + c * qx + s * qz, PIVOT[1] - s * qx + c * qz];
}

/* ------------------------------------------------------------------ layout */

interface Cut {
  axis: 0 | 1 | 2;
  c: number;
  side: 1 | -1;
}

/** A folder's region: a tract, possibly cut down by planes. */
export interface OwlLeaf {
  name: string;
  tract: number;
  cuts: Cut[];
  area: number;
}

export interface OwlRegion extends Region {
  leaf: OwlLeaf;
  /** The region's middle on the surface (world units, rest pose), its normal, and whether it is on the head. */
  center: Vec3;
  normal: Vec3;
  head: boolean;
}

export interface OwlLayout extends Layout {
  regions: OwlRegion[];
  /** Outward unit normal at each note (rest pose). */
  normals: Float32Array;
  /** 1 for a note on the head: it turns with it. */
  head: Uint8Array;
  /** 1 for a hub: it gets a fine ring. */
  hub: Uint8Array;
  /** Every leaf (used or not), biggest first. */
  leaves: OwlLeaf[];
  /** Half width of the core's strip (metres); 0 when the vault has no core. */
  core: number;
  groups: { folder: string; count: number }[];
}

/** Notes float this far (metres) above the surface. */
export const NOTE_LIFT = 0.002;

const keeps = (cuts: readonly Cut[], x: number, y: number, z: number): boolean =>
  cuts.every((c) => c.side * ((c.axis === 0 ? x : c.axis === 1 ? y : z) - c.c) >= 0);

const tractIsHead = (tract: number): boolean => tract === TRACT.head || tract === TRACT.disc;

/** Which leaf holds a surface point of the head or the rest (metres, rest pose): -1 the core, null none. */
export function leafIndexAt(leaves: readonly OwlLeaf[], core: number, head: boolean, x: number, y: number, z: number): number | null {
  const part = partAt(head, x, y, z);
  return leafOfPart(leaves, core, part, x, y, z);
}

function leafOfPart(leaves: readonly OwlLeaf[], core: number, part: number, x: number, y: number, z: number): number | null {
  if (inCore(core, part, x, y, z)) return -1;
  const tract = tractOf(part, x, y, z);
  if (tract < 0) return null;
  for (let r = 0; r < leaves.length; r++) if (leaves[r].tract === tract && keeps(leaves[r].cuts, x, y, z)) return r;
  return null;
}

/** Which region (index into layout.regions) holds a surface point: -1 the core, null none. */
export function regionAt(layout: OwlLayout, head: boolean, x: number, y: number, z: number): number | null {
  const r = leafIndexAt(layout.leaves, layout.core, head, x, y, z);
  if (r === null) return null;
  if (r === -1) return -1;
  return r < layout.regions.length ? r : null;
}

/** A leaf's triangles: indices into the tract's mesh table, with their areas. */
function leafTris(leaf: OwlLeaf, core: number, geo: OwlGeometry, clearOnly: boolean): { tris: Tris; list: number[]; total: number } {
  const tris = tractIsHead(leaf.tract) ? geo.headTris : geo.bodyTris;
  const list: number[] = [];
  let total = 0;
  const C3 = tris.centre;
  for (let t = 0; t < tris.area.length; t++) {
    if (tris.tract[t] !== leaf.tract || (clearOnly && !tris.clear[t])) continue;
    const x = C3[t * 3], y = C3[t * 3 + 1], z = C3[t * 3 + 2];
    if (inCore(core, tris.part[t], x, y, z)) continue;
    if (tris.tract[t] !== leaf.tract || !keeps(leaf.cuts, x, y, z)) continue;
    list.push(t);
    total += tris.area[t];
  }
  return { tris, list, total };
}

/** Cut a leaf in two at its area median, across its longest extent. */
function split(leaf: OwlLeaf, core: number, geo: OwlGeometry, k: number): [OwlLeaf, OwlLeaf] {
  const { tris, list, total } = leafTris(leaf, core, geo, false);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const t of list) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], tris.centre[t * 3 + a]);
    hi[a] = Math.max(hi[a], tris.centre[t * 3 + a]);
  }
  // Cut across the tract's long way only where a plane keeps both halves in one piece: wings and tail
  // by height, the branch along its length, the rest by height or side to side.
  const allowed: (0 | 1 | 2)[] = leaf.tract === TRACT.branch ? [0] : leaf.tract === TRACT.wingL || leaf.tract === TRACT.wingR || leaf.tract === TRACT.tail ? [1] : [0, 1];
  let axis: 0 | 1 | 2 = allowed[0];
  for (const a of allowed) if (hi[a] - lo[a] > hi[axis] - lo[axis]) axis = a;
  const sorted = [...list].sort((p, q) => tris.centre[p * 3 + axis] - tris.centre[q * 3 + axis]);
  let acc = 0;
  let c = (lo[axis] + hi[axis]) / 2;
  for (const t of sorted) {
    acc += tris.area[t];
    if (acc >= total / 2) {
      c = tris.centre[t * 3 + axis];
      break;
    }
  }
  return [
    { name: `${leaf.name}.${k}a`, tract: leaf.tract, cuts: [...leaf.cuts, { axis, c, side: 1 }], area: 0 },
    { name: `${leaf.name}.${k}b`, tract: leaf.tract, cuts: [...leaf.cuts, { axis, c, side: -1 }], area: 0 },
  ];
}

/**
 * Points evenly spread over a leaf: candidates sampled uniformly by area, then darts thrown in a seeded
 * order at the widest spacing that still fits `count` of them. Returns triangle-interpolated points (metres) and normals.
 */
function spread(geo: OwlGeometry, sel: { tris: Tris; list: number[]; total: number }, count: number, key: string, seed: number, accept: (x: number, y: number, z: number) => boolean): { p: number[][]; n: number[][] } {
  if (count === 0 || sel.list.length === 0) return { p: [], n: [] };
  const rnd = streamFor(seed, key);
  const { tris, list } = sel;
  const mesh = tris.head ? geo.head : geo.body;
  const cdf = new Float64Array(list.length);
  let acc = 0;
  list.forEach((t, i) => {
    acc += tris.area[t];
    cdf[i] = acc;
  });
  const want = clamp(count * 5, 200, 30000);
  const cand: number[] = [];
  const cn: number[] = [];
  const V = mesh.pos;
  const N = mesh.normal;
  for (let tries = 0; cand.length / 3 < want && tries < want * 3; tries++) {
    const r = rnd() * acc;
    let lo = 0, hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    const t = list[lo];
    let u = rnd(), v = rnd();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const a = tris.a[t * 3], b = tris.a[t * 3 + 1], c = tris.a[t * 3 + 2];
    const w = 1 - u - v;
    const x = V[a * 3] * w + V[b * 3] * u + V[c * 3] * v;
    const y = V[a * 3 + 1] * w + V[b * 3 + 1] * u + V[c * 3 + 1] * v;
    const z = V[a * 3 + 2] * w + V[b * 3 + 2] * u + V[c * 3 + 2] * v;
    if (!accept(x, y, z)) continue;
    cand.push(x, y, z);
    const nx = N[a * 3] * w + N[b * 3] * u + N[c * 3] * v;
    const ny = N[a * 3 + 1] * w + N[b * 3 + 1] * u + N[c * 3 + 1] * v;
    const nz = N[a * 3 + 2] * w + N[b * 3 + 2] * u + N[c * 3 + 2] * v;
    const l = Math.hypot(nx, ny, nz) || 1;
    cn.push(nx / l, ny / l, nz / l);
  }
  const total = cand.length / 3;
  if (total === 0) return { p: [], n: [] };
  const throwAt = (r: number, limit: number): number[] => {
    const got: number[] = [];
    if (r <= 0) {
      for (let i = 0; i < Math.min(total, limit); i++) got.push(i);
      return got;
    }
    const cells = new Map<number, number[]>();
    const key3 = (i: number, j: number, k: number): number => (i + 512) + 1024 * ((j + 512) + 1024 * (k + 512));
    for (let c = 0; c < total && got.length < limit; c++) {
      const x = cand[c * 3], y = cand[c * 3 + 1], z = cand[c * 3 + 2];
      const ci = Math.floor(x / r), cj = Math.floor(y / r), ck = Math.floor(z / r);
      let ok = true;
      search: for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
        const list2 = cells.get(key3(ci + di, cj + dj, ck + dk));
        if (!list2) continue;
        for (const o of list2) {
          if (Math.hypot(cand[o * 3] - x, cand[o * 3 + 1] - y, cand[o * 3 + 2] - z) < r) {
            ok = false;
            break search;
          }
        }
      }
      if (!ok) continue;
      got.push(c);
      const kk = key3(ci, cj, ck);
      const cell = cells.get(kk);
      if (cell) cell.push(c);
      else cells.set(kk, [c]);
    }
    return got;
  };
  let lo = 0;
  let hi = 2.2 * Math.sqrt(sel.total / count);
  for (let it = 0; it < 11; it++) {
    const mid = (lo + hi) / 2;
    if (throwAt(mid, count).length >= count) lo = mid;
    else hi = mid;
  }
  let chosen = throwAt(lo, count);
  if (chosen.length < count) {
    // More notes than candidates: reuse them (they will sit together).
    const extra: number[] = [];
    for (let i = 0; chosen.length + extra.length < count; i++) extra.push(i % total);
    chosen = [...chosen, ...extra];
  }
  return {
    p: chosen.map((c) => [cand[c * 3], cand[c * 3 + 1], cand[c * 3 + 2]]),
    n: chosen.map((c) => [cn[c * 3], cn[c * 3 + 1], cn[c * 3 + 2]]),
  };
}

export function computeOwlLayout(graph: GraphData, seed: number): OwlLayout {
  const geo = owlGeometry();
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
  // As on the other designs: a core only when there are folders to set it apart from.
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
  const onHead = new Uint8Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: OwlRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const coreLine = hasCore && rootCount <= 40;
  const core = !hasCore ? 0 : coreLine ? 0.009 : clamp(0.006 + 0.0007 * Math.sqrt(rootCount), 0.012, 0.03);

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `owl:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  let pool = TRACTS.map((name, tract) => {
    const leaf: OwlLeaf = { name, tract, cuts: [], area: 0 };
    leaf.area = leafTris(leaf, core, geo, true).total;
    return leaf;
  });
  let splits = 0;
  while (pool.length < groups.length) {
    pool.sort((p, q) => q.area - p.area || (p.name < q.name ? -1 : 1));
    const [a, b] = split(pool[0], core, geo, splits++);
    a.area = leafTris(a, core, geo, true).total;
    b.area = leafTris(b, core, geo, true).total;
    pool = [a, b, ...pool.slice(1)];
  }
  const leaves = pool
    .map((leaf) => ({ leaf, key: streamFor(seed, `leaf:${leaf.name}`)() }))
    .sort((p, q) => (q.leaf.area - p.leaf.area > 1e-9 ? 1 : p.leaf.area - q.leaf.area > 1e-9 ? -1 : p.key - q.key))
    .map((p) => p.leaf);

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const nrm = [0, 0, 0];
  /** Settle a point onto the exact surface (one Newton step), then lift it. */
  const put = (i: number, head: boolean, p: number[], fallback: number[], settle = true): void => {
    const e = !settle ? 0 : head ? headSdf(p[0], p[1], p[2]) : bodySdf(p[0], p[1], p[2]);
    sdfNormal(head, p[0], p[1], p[2], nrm);
    if (!settle || !Number.isFinite(nrm[0]) || nrm[0] * fallback[0] + nrm[1] * fallback[1] + nrm[2] * fallback[2] < 0.2) {
      nrm[0] = fallback[0];
      nrm[1] = fallback[1];
      nrm[2] = fallback[2];
    }
    const x = p[0] - nrm[0] * e + nrm[0] * NOTE_LIFT;
    const y = p[1] - nrm[1] * e + nrm[1] * NOTE_LIFT;
    const z = p[2] - nrm[2] * e + nrm[2] * NOTE_LIFT;
    positions.set(toWorld(x, y, z), i * 3);
    normals[i * 3] = nrm[0];
    normals[i * 3 + 1] = nrm[1];
    normals[i * 3 + 2] = nrm[2];
    onHead[i] = head ? 1 : 0;
  };

  /** Does the surface point under note i lie in leaf r (-1 the core)? */
  const holds = (i: number, r: number): boolean => {
    const x = positions[i * 3] / M - normals[i * 3] * NOTE_LIFT;
    const y = positions[i * 3 + 1] / M + CENTER_Y - normals[i * 3 + 1] * NOTE_LIFT;
    const z = positions[i * 3 + 2] / M - normals[i * 3 + 2] * NOTE_LIFT;
    return leafIndexAt(leaves, core, onHead[i] === 1, x, y, z) === r;
  };

  if (hasCore) {
    const list = byLinks(members.get("")!);
    if (coreLine) {
      // Evenly down the breast's centre line by arc length.
      const steps = 80;
      const pts: number[][] = [];
      const ns: number[][] = [];
      const p = [0, 0, 0];
      const nn = [0, 0, 0];
      for (let s = 0; s <= steps; s++) {
        const y = CORE_Y[1] + ((CORE_Y[0] - CORE_Y[1]) * s) / steps;
        if (hit(bodyGrid!, [0, y, 0.4], [0, 0, -1], 0.6, p, nn)) {
          pts.push([...p]);
          ns.push([...nn]);
        }
      }
      const len = [0];
      for (let s = 1; s < pts.length; s++) len.push(len[s - 1] + Math.hypot(pts[s][0] - pts[s - 1][0], pts[s][1] - pts[s - 1][1], pts[s][2] - pts[s - 1][2]));
      const total = len[len.length - 1];
      list.forEach((i, k) => {
        const target = ((k + 0.5) / list.length) * total;
        let s = 1;
        while (s < pts.length - 1 && len[s] < target) s++;
        const f = (target - len[s - 1]) / (len[s] - len[s - 1] || 1);
        put(i, false, lerp(pts[s - 1] as V, pts[s] as V, f), norm(lerp(ns[s - 1] as V, ns[s] as V, f)));
      });
    } else {
      const tris = geo.bodyTris;
      const sel = { tris, list: [] as number[], total: 0 };
      for (let t = 0; t < tris.area.length; t++) {
        if (!tris.clear[t] || !inCore(core, tris.part[t], tris.centre[t * 3], tris.centre[t * 3 + 1], tris.centre[t * 3 + 2])) continue;
        sel.list.push(t);
        sel.total += tris.area[t];
      }
      const got = spread(geo, sel, list.length, "owl-core", seed, (x, y, z) => leafIndexAt(leaves, core, false, x, y, z) === -1);
      list.forEach((i, k) => {
        put(i, false, got.p[k] ?? [0, 0.25, 0.1], got.n[k] ?? [0, 0, 1]);
        if (got.p[k] && !holds(i, -1)) put(i, false, got.p[k], got.n[k], false);
      });
    }
  }

  groups.forEach((group, g) => {
    const leaf = leaves[g];
    const head = tractIsHead(leaf.tract);
    const list = byLinks(members.get(group.folder)!);
    const sel = leafTris(leaf, core, geo, true);
    const got = spread(geo, sel, list.length, `owl-leaf:${group.folder}`, seed, (x, y, z) => keeps(leaf.cuts, x, y, z) && leafIndexAt(leaves, core, head, x, y, z) === g);
    list.forEach((i, k) => {
      put(i, head, got.p[k] ?? [0, 0.25, 0.1], got.n[k] ?? [0, 0, 1]);
      // Settling onto the exact surface can nudge a note over its border: then it stays on the mesh point.
      if (got.p[k] && !holds(i, g)) put(i, head, got.p[k], got.n[k], false);
      regionIndex[i] = g;
    });
    // The region's middle: the leaf triangle nearest its area-weighted centroid.
    const c = [0, 0, 0];
    let w = 0;
    for (const t of sel.list) {
      for (let a = 0; a < 3; a++) c[a] += sel.tris.centre[t * 3 + a] * sel.tris.area[t];
      w += sel.tris.area[t];
    }
    let best = -1;
    let bestD = Infinity;
    for (const t of sel.list) {
      const d = Math.hypot(sel.tris.centre[t * 3] - c[0] / w, sel.tris.centre[t * 3 + 1] - c[1] / w, sel.tris.centre[t * 3 + 2] - c[2] / w);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    const mesh = head ? geo.head : geo.body;
    const centre: number[] = best >= 0 ? [sel.tris.centre[best * 3], sel.tris.centre[best * 3 + 1], sel.tris.centre[best * 3 + 2]] : [0, 0.25, 0.1];
    const vn = best >= 0 ? sel.tris.a[best * 3] : 0;
    const normal: Vec3 = mesh.normal.length ? [mesh.normal[vn * 3], mesh.normal[vn * 3 + 1], mesh.normal[vn * 3 + 2]] : [0, 0, 1];
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      leaf,
      center: toWorld(centre[0], centre[1], centre[2]),
      normal,
      head,
    });
  });

  let mean = 0;
  for (let i = 0; i < n; i++) mean += degree[i] / Math.max(1, n);
  const hubAt = Math.max(6, 3 * mean);
  nodes.forEach((node, i) => {
    const deg = isRoot[i] ? node.degree : fieldDegree[i];
    const k = streamFor(seed, `${node.id}*`)();
    sizes[i] = clamp(1.15 + 0.2 * Math.sqrt(deg), 1.15, 1.95);
    bright[i] = deg === 0 ? 0.78 + 0.1 * k : 0.9 + 0.1 * k;
    hub[i] = degree[i] >= hubAt ? 1 : 0;
  });

  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  regions.forEach((region, r) => {
    const c = region.center;
    const nn = region.normal;
    anchors.push({
      folder: region.folder,
      label: region.folder === "" ? "Root" : region.folder,
      count: region.count,
      color: grey(r),
      position: [c[0] + nn[0] * 0.025 * M, c[1] + nn[1] * 0.025 * M, c[2] + nn[2] * 0.025 * M],
    });
  });
  if (hasCore) {
    const y = (CORE_Y[0] + CORE_Y[1]) / 2;
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: toWorld(0, y, 0.16) });
  }

  return {
    radius: OWL_RADIUS,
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
    head: onHead,
    hub,
    leaves,
    core,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
  };
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

/* ------------------------------------------------------------- borders */

export interface Borders {
  /** Segment end points, metres, lifted off the surface. */
  pos: Float32Array;
  /** The region (index into regions, -1 the core) each segment belongs to: a border is drawn once per side. */
  region: Int32Array;
  /** 1 for a segment on the head. */
  head: Uint8Array;
}

/** The region borders on both meshes: where the region changes across a triangle, found by bisection on the exact labels. */
export function regionBorders(layout: OwlLayout): Borders {
  const geo = owlGeometry();
  const pos: number[] = [];
  const owner: number[] = [];
  const onHead: number[] = [];
  const used = layout.regions.length;
  const toRegion = (r: number | null): number => (r === null ? -9 : r === -1 ? -1 : r < used ? r : -9);
  for (const head of [true, false]) {
    const mesh = head ? geo.head : geo.body;
    const V = mesh.pos;
    const count = V.length / 3;
    const label = new Int32Array(count);
    for (let v = 0; v < count; v++) label[v] = toRegion(leafOfPart(layout.leaves, layout.core, mesh.part[v], V[v * 3], V[v * 3 + 1], V[v * 3 + 2]));
    const pen: Pen = { pos: [], alpha: [] };
    const owners: number[] = [];
    const labelAt = (x: number, y: number, z: number): number => toRegion(leafIndexAt(layout.leaves, layout.core, head, x, y, z));
    seams(mesh, labelAt, label, (a, b) => {
      // Record both owners; alpha carries nothing here.
      owners.push(a, b);
      return 1;
    }, pen, 0.0011);
    for (let s = 0; s < pen.pos.length / 6; s++) {
      for (const r of [owners[s * 2], owners[s * 2 + 1]]) {
        if (r === -9) continue;
        pos.push(...pen.pos.slice(s * 6, s * 6 + 6));
        owner.push(r);
        onHead.push(head ? 1 : 0);
      }
    }
  }
  return { pos: Float32Array.from(pos), region: Int32Array.from(owner), head: Uint8Array.from(onHead) };
}

/* ------------------------------------------------------------------- links */

export const LINK_LIMIT = 1500;

/**
 * Which links to draw at rest (the watch's rule): all of them up to LINK_LIMIT; above it, links within
 * a folder plus, for each note, its strongest link to another folder. All of a note's links show on hover.
 */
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

export function owlSegments(layout: OwlLayout, a: number, b: number, share = 1): number {
  const P = layout.positions;
  const chord = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) / M;
  return clamp(Math.round((4 + chord * 90) * share), 3, 36);
}

/** How far a link's middle lifts off the owl (metres), by its chord. */
export const linkRise = (chord: number): number => Math.min(0.022, 0.0018 + 0.07 * chord);

/** How much of the head's turn a link point at t takes, between notes with head flags ha and hb. */
export const headShare = (ha: number, hb: number, t: number): number => ha + (hb - ha) * smoothstep(0.12, 0.88, t);

/**
 * Calls emit once per segment of the arc from note a to note b (world units, rest pose). The arc bows
 * out along the notes' normals (or round the owl, when the chord passes through it), and is pushed out
 * wherever it dips below its height: it lifts gently off the surface and never cuts through. t0 and t1
 * are the segment's ends along the arc (0 at a, 1 at b).
 */
export function eachOwlSegment(
  layout: OwlLayout,
  a: number,
  b: number,
  emit: (p: number[], q: number[], np: number[], nq: number[], t0: number, t1: number) => void,
  segments = owlSegments(layout, a, b),
): void {
  owlGeometry();
  const P = layout.positions;
  const Nn = layout.normals;
  const pa: V = [P[a * 3] / M, P[a * 3 + 1] / M + CENTER_Y, P[a * 3 + 2] / M];
  const pb: V = [P[b * 3] / M, P[b * 3 + 1] / M + CENTER_Y, P[b * 3 + 2] / M];
  const chord = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
  const rise = linkRise(chord);
  const mid = lerp(pa, pb, 0.5);
  let out: V = [Nn[a * 3] + Nn[b * 3], Nn[a * 3 + 1] + Nn[b * 3 + 1], Nn[a * 3 + 2] + Nn[b * 3 + 2]];
  const along = chord > 1e-9 ? mul(sub(pb, pa), 1 / chord) : UP;
  const depth = Math.max(0, -field(mid[0], mid[1], mid[2]));
  if (Math.hypot(out[0], out[1], out[2]) < 0.7 || depth > 0.007) {
    const g = fieldNormal(mid[0], mid[1], mid[2]) as V;
    out = add(out, mul(g, 1.4));
  }
  let o = sub(out, mul(along, dot(out, along)));
  if (Math.hypot(o[0], o[1], o[2]) < 1e-6) o = across(cross(along, UP), along);
  o = norm(o);
  const ctrl = add(mid, mul(o, 2 * rise));
  const g = [0, 0, 0];
  const na: V = [Nn[a * 3], Nn[a * 3 + 1], Nn[a * 3 + 2]];
  const nb: V = [Nn[b * 3], Nn[b * 3 + 1], Nn[b * 3 + 2]];
  const facing = (t: number): number[] => norm(add(lerp(na, nb, t), mul(o, 0.9 * Math.sin(Math.PI * t))));
  let prev = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
  let prevN: number[] = na;
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    let next: number[];
    const nextN = facing(t);
    if (i === segments) next = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
    else {
      const u = 1 - t;
      const p: V = [
        u * u * pa[0] + 2 * u * t * ctrl[0] + t * t * pb[0],
        u * u * pa[1] + 2 * u * t * ctrl[1] + t * t * pb[1],
        u * u * pa[2] + 2 * u * t * ctrl[2] + t * t * pb[2],
      ];
      const h = NOTE_LIFT * 0.7 + 0.5 * rise * Math.sin(Math.PI * t);
      let d = field(p[0], p[1], p[2]);
      if (d < 0) {
        for (let guard = 0; guard < 80 && d < 0; guard++) {
          const step = Math.max(-d, 0.001);
          p[0] += o[0] * step;
          p[1] += o[1] * step;
          p[2] += o[2] * step;
          d = field(p[0], p[1], p[2]);
        }
      }
      if (d > h + 0.0015 && d < 0.04) {
        const w = smoothstep(0.04, 0.012, d);
        for (let guard = 0; guard < 3; guard++) {
          fieldNormal(p[0], p[1], p[2], g);
          const step = (d - h) * w;
          p[0] -= g[0] * step;
          p[1] -= g[1] * step;
          p[2] -= g[2] * step;
          d = field(p[0], p[1], p[2]);
          if (d < h + 0.0015) break;
        }
      }
      for (let guard = 0; guard < 8 && d < h; guard++) {
        fieldNormal(p[0], p[1], p[2], g);
        const step = (h - d) * 1.05 + 0.0001;
        p[0] += g[0] * step;
        p[1] += g[1] * step;
        p[2] += g[2] * step;
        d = field(p[0], p[1], p[2]);
      }
      next = toWorld(p[0], p[1], p[2]);
    }
    emit(prev, next, prevN, nextN, (i - 1) / segments, t);
    prev = next;
    prevN = nextN;
  }
}

const ALPHA = [0.25, 0.16, 0.15]; // within a folder, between folders, to the core

export type OwlLinkBuffers = LinkBuffers & { shown: number; shape: Float32Array; normal: Float32Array; head: Float32Array };

/** The links' line buffers. Thinned links keep their range, with no vertices. head: each vertex's share of the head's turn. */
export function buildOwlLinks(layout: OwlLayout, folders: readonly string[]): OwlLinkBuffers {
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
    plan[k] = owlSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
    vertices += plan[k] * 2;
  }
  const out: OwlLinkBuffers = {
    position: new Float32Array(vertices * 3),
    alpha: new Float32Array(vertices),
    ranges: [],
    shown,
    shape: new Float32Array(vertices),
    normal: new Float32Array(vertices * 3),
    head: new Float32Array(vertices),
  };
  const P = layout.positions;
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(8 / Math.max(degree[a], degree[b], 1)), 0.4, 1);
    const rest = ALPHA[layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      const chord = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) / M;
      const dip = 0.55 * smoothstep(0.08, 0.26, chord);
      const ha = layout.head[a];
      const hb = layout.head[b];
      eachOwlSegment(
        layout,
        a,
        b,
        (p, q, np, nq, t0, t1) => {
          for (const [point, t, nn] of [[p, t0, np], [q, t1, nq]] as const) {
            out.position.set(point, v * 3);
            out.normal.set(nn, v * 3);
            out.head[v] = headShare(ha, hb, t);
            out.shape[v] = 1 - dip * Math.sin(Math.PI * t);
            out.alpha[v] = rest * out.shape[v];
            v++;
          }
        },
        plan[k],
      );
    }
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}

/* ------------------------------------------------------------------- pose */

/** The breathing swell: how far (a fraction of the distance from the body's axis) the breast moves at full breath. */
export const BREATH_AMP = 0.0075;
/** The swell's shape (metres): centred at height BY over a band of BS, on the front of the body. */
/** Height (metres) of the neck, where the head's wink tilt pivots. */
export const WINK_NECK_Y = 0.33;
export const BREATH = { y: 0.2, span: 0.085, z0: -0.065, z1: 0.015, top0: 0.3, top1: 0.35 } as const;

/** Where a world point (rest pose) moves with breath b (0..1) and the head turned by angle (radians) times w. Writes into out. */
export function posePoint(x: number, y: number, z: number, w: number, angle: number, breath: number, out: number[], roll = 0): number[] {
  const my = y / M + CENTER_Y;
  const mz = z / M;
  let px = x;
  let pz = z;
  if (breath !== 0) {
    const s = (my - BREATH.y) / BREATH.span;
    const wb = Math.exp(-s * s) * smoothstep(BREATH.z0, BREATH.z1, mz) * (1 - smoothstep(BREATH.top0, BREATH.top1, my));
    const k = BREATH_AMP * breath * wb;
    px += x * k;
    pz += z * k;
  }
  let py = y;
  const rl = roll * w;
  if (rl !== 0) {
    // The head's wink tilt: a small roll about the front-back axis through the neck, before the turn.
    const c = Math.cos(rl), sn = Math.sin(rl);
    const qx = px, qy = y - (WINK_NECK_Y - CENTER_Y) * M;
    px = c * qx - sn * qy;
    py = (WINK_NECK_Y - CENTER_Y) * M + sn * qx + c * qy;
  }
  const a = angle * w;
  if (a !== 0) {
    const c = Math.cos(a), sn = Math.sin(a);
    const qx = px - PIVOT[0] * M, qz = pz - PIVOT[1] * M;
    px = PIVOT[0] * M + c * qx + sn * qz;
    pz = PIVOT[1] * M - sn * qx + c * qz;
  }
  out[0] = px;
  out[1] = py;
  out[2] = pz;
  return out;
}

/* ------------------------------------------------------------------ motion */

/** Head turns: one every 12-18 s of motion time, eased in and out. */
export interface HeadTurn {
  start: number;
  /** Signed peak angle, radians (up to about 70 degrees). */
  angle: number;
  turn: number; // seconds to turn
  hold: number; // seconds held
  back: number; // seconds to turn back
}

export interface Schedule {
  turns: HeadTurn[];
  blinks: number[]; // start times, seconds of blink time
}

export const BLINK_MS = 250;

/** A deterministic schedule per vault seed, extended lazily to cover time `until` (seconds). */
export function makeSchedule(seed: number): { at(until: number): Schedule } {
  const turnRnd = streamFor(seed, "owl-turns");
  const blinkRnd = streamFor(seed, "owl-blinks");
  const turns: HeadTurn[] = [];
  const blinks: number[] = [];
  let side = turnRnd() < 0.5 ? -1 : 1;
  let tNext = 4 + 3 * turnRnd();
  let bNext = 2.2 + 2 * blinkRnd();
  return {
    at(until: number): Schedule {
      while (tNext <= until + 30) {
        const turn = 1.9 + 0.6 * turnRnd();
        const hold = 1.6 + 1.8 * turnRnd();
        const back = 2.0 + 0.6 * turnRnd();
        const deg = 48 + 22 * turnRnd();
        // Mostly alternating sides, now and then the same side twice.
        if (turnRnd() < 0.78) side = -side;
        turns.push({ start: tNext, angle: (side * deg * Math.PI) / 180, turn, hold, back });
        tNext += 12 + 6 * turnRnd();
      }
      while (bNext <= until + 30) {
        blinks.push(bNext);
        bNext += 6 + 3 * blinkRnd();
      }
      return { turns, blinks };
    },
  };
}

/** A weighted ease in and out (quintic smootherstep). */
const ease = (u: number): number => {
  const t = clamp(u, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/** The head's angle (radians) at motion time tau. */
export function headAngleAt(schedule: Schedule, tau: number): number {
  for (const e of schedule.turns) {
    if (tau < e.start) break;
    const end = e.start + e.turn + e.hold + e.back;
    if (tau >= end) continue;
    const t = tau - e.start;
    if (t < e.turn) return e.angle * ease(t / e.turn);
    if (t < e.turn + e.hold) return e.angle;
    return e.angle * (1 - ease((t - e.turn - e.hold) / e.back));
  }
  return 0;
}

/** How open the eyes are (1 open, 0 shut) at blink time beta: shut in ~90 ms, open again in ~160 ms. */
export function eyeOpenAt(schedule: Schedule, beta: number): number {
  const close = 0.09;
  const open = BLINK_MS / 1000 - close;
  for (const s of schedule.blinks) {
    if (beta < s) break;
    const t = beta - s;
    if (t >= close + open) continue;
    if (t < close) return 1 - ease(t / close);
    return ease((t - close) / open);
  }
  return 1;
}

/** Breath (0..1) at motion time tau: a slow, even swell, 0 at rest. */
export const BREATH_PERIOD = 4.6;
export const breathAt = (tau: number): number => 0.5 - 0.5 * Math.cos((2 * Math.PI * tau) / BREATH_PERIOD);

/* ------------------------------------------------------------------ frame */

/** Points round the owl (world units), for the camera fit. */
export function framePoints(): Vec3[] {
  const out: Vec3[] = [];
  const box = (c: V, r: V): void => {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(toWorld(c[0] + sx * r[0], c[1] + sy * r[1], c[2] + sz * r[2]));
  };
  box([0, 0.43, -0.005], [0.14, 0.12, 0.12]);
  for (const t of TUFTS) box(t.b, [0.006, 0.006, 0.006]);
  box([0, 0.2, -0.01], [0.15, 0.16, 0.115]);
  for (const sx of [-1, 1]) box([sx * 0.1, 0.0, -0.3], [0.03, 0.03, 0.03]);
  box(STUMP.c, [STUMP.R * 1.04, STUMP.hh, STUMP.R * 1.04]);
  return out;
}
