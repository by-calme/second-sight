// The Brain layout: the vault as a brain, deterministic per vault seed. A pure function.
//
// The shape is one implicit field (BrainField): smooth-min ellipsoids for the lobes of two
// mirrored hemispheres with a longitudinal fissure between them, temporal lobes below a carved
// lateral fissure, a carved central sulcus, a separate cerebellum under a dark gap, and a
// brainstem. The cortex point cloud (brain-cortex.ts) is sampled from it, and so is the atlas the
// notes sit on. Every folder owns one contiguous patch of cortex, sized by its note count; notes
// with no folder sit along the midline and the brainstem (the "core").
//
// No value imports from other files in src/: the Node tests load this file directly, and Node
// cannot resolve the extensionless imports used elsewhere. Type imports are erased, so they are
// fine. The two seed helpers below are copies of the ones in seed.ts and make the same streams.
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

/* ------------------------------------------------------------------- types */

/** A folder's patch of cortex. The galaxy's ring-band fields are unused (all 0). */
export interface BrainRegion extends Region {
  /** The patch's seed: a point on the cortex, in world units. */
  center: Vec3;
}

/**
 * The brain's shape as one implicit field, in model units: the brain is about 1 long, +Z is the
 * front, +X the brain's right, +Y up. Deterministic per vault seed. The cortex point cloud
 * (brain-cortex.ts) and the note atlas are both sampled from it.
 */
export interface BrainField {
  /** About the signed distance to the smooth surface: below 0 inside. Includes the carved fissures. */
  sdf(x: number, y: number, z: number): number;
  /** 0..1: how deep the point lies in a carved fissure (lateral, central, above the cerebellum, between the hemispheres). */
  carve(x: number, y: number, z: number): number;
  /**
   * 0..1: how near the lateral fissure or the central sulcus the point is, over a band wider than
   * the groove. The cortex keeps its own small folds out of it, so the gyri along the big grooves
   * run long and unbroken. Call after carve() for the same point.
   */
  calm(): number;
  /** Which part a surface point belongs to: 0 cerebrum, 1 temporal lobe, 2 cerebellum, 3 brainstem. */
  part(x: number, y: number, z: number): number;
  /**
   * How far the nearest other part is from this surface point (model units): small in the creases
   * where two parts meet, the gap above the cerebellum and the lateral fissure. Call after part()
   * for the same point.
   */
  crease(): number;
  /**
   * One random point on the surface, uniform over its area: out = x, y, z, nx, ny, nz (outward
   * unit normal). False when the try missed; call again. Deterministic for a given stream.
   */
  sample(rnd: () => number, out: Float64Array): boolean;
  /** Height of the floor of the longitudinal fissure at z; -Infinity where the hemispheres do not meet. */
  floor(z: number): number;
  /** A point deep inside the hemisphere on this side (-1, 1), or the middle (0). */
  hemiCenter(side: number): Vec3;
  /** Centre of the cerebellum's folia: they run round it in shells. */
  folia: Vec3;
  /** Surface area, estimated by the sampler. */
  area: number;
  /** How long building the field took (the sampler's grid), ms. */
  ms: number;
  /**
   * Ellipsoids a little inside the surface, for hiding what the brain itself hides: a dot (or a
   * note) is behind the brain when the line from it to the eye passes through one of them.
   */
  occluders: Occluder[];
  noiseSeed: number;
}

/** An ellipsoid turned about the X axis by `pitch` (its long axis tips down at the front for a positive pitch). */
export interface Occluder {
  center: Vec3;
  radii: Vec3;
  pitch: number;
}

/** Does the segment from p to the eye pass through one of the occluders? Model units. */
/** How far a note's view ray may run inside an occluder (unit-sphere units) and still count as seen. */
export const NOTE_SLACK = 0.12;

export function hidden(
  occluders: readonly Occluder[],
  px: number,
  py: number,
  pz: number,
  ex: number,
  ey: number,
  ez: number,
  slack = NOTE_SLACK,
): boolean {
  for (const { center, radii, pitch } of occluders) {
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    const oy0 = py - center[1];
    const oz0 = pz - center[2];
    const dy0 = ey - py;
    const dz0 = ez - pz;
    const ox = (px - center[0]) / radii[0];
    const oy = (oy0 * c + oz0 * s) / radii[1];
    const oz = (-oy0 * s + oz0 * c) / radii[2];
    const dx = (ex - px) / radii[0];
    const dy = (dy0 * c + dz0 * s) / radii[1];
    const dz = (-dy0 * s + dz0 * c) / radii[2];
    const a = dx * dx + dy * dy + dz * dz;
    const b = ox * dx + oy * dy + oz * dz;
    const k = ox * ox + oy * oy + oz * oz - 1;
    const disc = b * b - a * k;
    if (disc <= 0) continue;
    const root = Math.sqrt(disc);
    // Hidden when the way to the eye runs through the ellipsoid for more than the slack (measured on
    // the unit sphere). A note a hair inside an occluder, where it bulges past a groove, still shows.
    const t0 = Math.max(0, (-b - root) / a);
    const t1 = Math.min(1, (-b + root) / a);
    if (t1 > t0 && (t1 - t0) * Math.sqrt(a) > slack) return true;
  }
  return false;
}

export interface BrainLayout extends Layout {
  regions: BrainRegion[];
  /** Outward surface normal of each note. */
  normals: Float32Array;
  /** -1 left hemisphere, 1 right, 0 on the midline or brainstem. */
  side: Int8Array;
  /** World units per model unit: about the length of the brain (front to back) in world units. */
  length: number;
  /** The model-space point at the world origin. world = (model - origin) * length. */
  origin: Vec3;
  /** The shape the cortex cloud is built from (model units). */
  field: BrainField;
  bounds: { min: Vec3; max: Vec3 };
  /** Silhouette test in world units: below 1 is inside the brain, above 1 outside. */
  inside(x: number, y: number, z: number): number;
  /** A point deep inside the brain on one side (-1, 1) or in the middle (0), in world units. */
  interior(side: number): Vec3;
  /** Height of the floor of the longitudinal fissure at world z (the lowest point of the groove); -Infinity where the hemispheres do not reach the midline. */
  fissureFloor(z: number): number;
  /**
   * Cortex samples with the region each belongs to (-1 core, -2 none): the hit areas for
   * pickRegion. part: 0, 1 cerebrum; 2, 3 temporal lobes; 4, 5 cerebellum; 6 brainstem.
   */
  atlas: { positions: Float32Array; normals: Float32Array; region: Int32Array; part: Uint8Array; spacing: number };
}

/* ------------------------------------------------------------------- shape */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Ellipsoid with semi-axes a, b, c, close to a true signed distance near its surface. */
function ellipsoid(x: number, y: number, z: number, a: number, b: number, c: number): number {
  const ia = 1 / a;
  const ib = 1 / b;
  const ic = 1 / c;
  const u = x * ia;
  const v = y * ib;
  const w = z * ic;
  const k0 = Math.sqrt(u * u + v * v + w * w);
  const u2 = u * ia;
  const v2 = v * ib;
  const w2 = w * ic;
  const k1 = Math.sqrt(u2 * u2 + v2 * v2 + w2 * w2);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(a, b, c);
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

/** Squared distance from (u, v) to a polyline [u0, v0, u1, v1, ...]; `along` gets the position on it, 0..1. */
const along = { t: 0 };
function polyline(u: number, v: number, pts: number[]): number {
  let best = Infinity;
  const segs = pts.length / 2 - 1;
  for (let s = 0; s < segs; s++) {
    const au = pts[s * 2];
    const av = pts[s * 2 + 1];
    const du = pts[s * 2 + 2] - au;
    const dv = pts[s * 2 + 3] - av;
    let t = ((u - au) * du + (v - av) * dv) / (du * du + dv * dv);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const eu = u - au - du * t;
    const ev = v - av - dv * t;
    const d = eu * eu + ev * ev;
    if (d < best) {
      best = d;
      along.t = (s + t) / segs;
    }
  }
  return best;
}

const BAND = 0.01; // samples are drawn from this thin shell round the surface, then projected onto it
const CELL_SIZE = 0.016;
const BOX_MIN: Vec3 = [-0.48, -0.5, -0.58];
const BOX_MAX: Vec3 = [0.48, 0.44, 0.58];

function buildField(seed: number): BrainField {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const rnd = streamFor(seed, "brain-shape");
  const jit = (amp: number): number => (rnd() * 2 - 1) * amp;
  // A vault's brain varies a little, a few percent: always a brain.
  const W = 1 + jit(0.03);
  const H = 1 + jit(0.03);
  const tempDrop = jit(0.008);
  const sylTilt = jit(0.012);
  const centralLean = jit(0.012);
  const cbScale = 1 + jit(0.04);
  const stemLean = 0.075 + jit(0.02);
  const noiseSeed = (rnd() * 0x7fffffff) | 0;

  // The cerebral hemisphere (mirrored): a long dome, a rounder frontal lobe set lower, and an
  // occipital pole; smoothly joined. The two hemispheres touch only below the fissure floor.
  const fissureY = (z: number): number => {
    const e = Math.max(0, Math.abs(z + 0.04) - 0.17);
    return 0.0 - 3.2 * e * e;
  };
  // The underside: the frontal lobe's orbital face rises toward the front, the occipital lobe's
  // toward the back, over the cerebellum.
  const undersideY = (z: number): number => -0.15 + 0.6 * Math.max(0, z - 0.15) ** 2;
  const lobes = [
    { c: [0.2 * W, 0.11 * H, -0.04] as Vec3, r: [0.215 * W, 0.265 * H, 0.44] as Vec3 },
    { c: [0.185 * W, 0.06 * H, 0.2] as Vec3, r: [0.2 * W, 0.2 * H, 0.29] as Vec3 },
    { c: [0.155 * W, 0.045 * H, -0.3] as Vec3, r: [0.165 * W, 0.18 * H, 0.2] as Vec3 },
  ];
  const [la, lf, lo] = lobes;
  const cerebrum = (qx: number, y: number, z: number): number => {
    const a = ellipsoid(qx - la.c[0], y - la.c[1], z - la.c[2], la.r[0], la.r[1], la.r[2]);
    const f = ellipsoid(qx - lf.c[0], y - lf.c[1], z - lf.c[2], lf.r[0], lf.r[1], lf.r[2]);
    const o = ellipsoid(qx - lo.c[0], y - lo.c[1], z - lo.c[2], lo.r[0], lo.r[1], lo.r[2]);
    let d = smin(smin(a, f, 0.1), o, 0.08);
    d = smax(d, undersideY(z) - y, 0.08);
    // The flat inner face, with the longitudinal fissure down to the corpus callosum.
    d = smax(d, Math.min(0.0065 - qx, y - fissureY(z)), 0.02);
    return d;
  };
  // The temporal lobe hangs below the middle and front, bulging out under the lateral fissure.
  const tc: Vec3 = [0.265 * W, -0.115 * H + tempDrop, 0.04];
  const tr: Vec3 = [0.155 * W, 0.135 * H, 0.275];
  const tp = 0.14;
  const tcos = Math.cos(tp);
  const tsin = Math.sin(tp);
  const temporal = (qx: number, y: number, z: number): number => {
    const dy = y - tc[1];
    const dz = z - tc[2];
    return ellipsoid(qx - tc[0], dy * tcos + dz * tsin, -dy * tsin + dz * tcos, tr[0], tr[1], tr[2]);
  };
  // The cerebellum: tucked under the occipital pole with a dark gap above it, a notch (the
  // vermis) at the midline. Its folia are drawn by the cortex builder round `folia`.
  const cb: Vec3 = [0.1 * cbScale, -0.245, -0.29];
  const cbr: Vec3 = [0.14 * cbScale, 0.1 * cbScale, 0.135 * cbScale];
  const cp = -0.25;
  const ccos = Math.cos(cp);
  const csin = Math.sin(cp);
  const cerebellumHalf = (x: number, y: number, z: number): number => {
    const dy = y - cb[1];
    const dz = z - cb[2];
    return ellipsoid(x - cb[0], dy * ccos + dz * csin, -dy * csin + dz * ccos, cbr[0], cbr[1], cbr[2]);
  };
  const cerebellum = (x: number, y: number, z: number): number => smin(cerebellumHalf(x, y, z), cerebellumHalf(-x, y, z), 0.025);
  // The brainstem: a tapered capsule leaning back as it goes down.
  const A: Vec3 = [0, -0.12, 0.04];
  const B: Vec3 = [0, -0.41, 0.04 - stemLean];
  const axis: Vec3 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const axisLength = Math.hypot(...axis);
  const u: Vec3 = [axis[0] / axisLength, axis[1] / axisLength, axis[2] / axisLength];
  const radiusA = 0.05;
  const radiusB = 0.036;
  const stem = (x: number, y: number, z: number): number => {
    const wx = x - A[0];
    const wy = y - A[1];
    const wz = z - A[2];
    const t = clamp((wx * u[0] + wy * u[1] + wz * u[2]) / axisLength, 0, 1);
    const ex = wx - u[0] * t * axisLength;
    const ey = wy - u[1] * t * axisLength;
    const ez = wz - u[2] * t * axisLength;
    const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
    return d - (radiusA + (radiusB - radiusA) * t);
  };

  // The big grooves, in the side view (z, y): the lateral (Sylvian) fissure, rising backwards
  // over the temporal lobe, and the central sulcus, from the crown down and forwards to it.
  const sylvian = [0.28, -0.1 + sylTilt, 0.12, -0.075, -0.02, -0.05 - sylTilt, -0.12, -0.01 - sylTilt, -0.18, 0.05];
  const central = [-0.015 + centralLean, 0.39, 0.02 + centralLean, 0.28, 0.05, 0.17, 0.08, 0.08, 0.1, 0.0];
  const SYL_DEPTH = 0.034;
  const CEN_DEPTH = 0.022;
  const grooves = { syl: 0, cen: 0, calm: 0 };
  const carveAt = (qx: number, y: number, z: number): void => {
    const lateral = qx > 0.11 ? smooth(0.11, 0.2, qx) : 0;
    let syl = 0;
    if (lateral > 0 && z > -0.24 && z < 0.33 && y > -0.16 && y < 0.12) {
      const d2 = polyline(z, y, sylvian);
      // Widest in the middle of its run, narrowing to its ends.
      const w = 0.006 + 0.011 * Math.sin(Math.PI * clamp(along.t * 1.1, 0, 1));
      syl = Math.exp(-d2 / (w * w)) * lateral;
      grooves.calm = Math.exp(-d2 / (0.03 * 0.03)) * lateral;
    } else grooves.calm = 0;
    let cen = 0;
    if (qx > 0.004 && y > -0.06 && z > -0.06 && z < 0.16) {
      const wobble = 0.006 * Math.sin(y * 70 + noiseSeed * 1e-9) + 0.004 * Math.sin(y * 151);
      const d2 = polyline(z + wobble, y, central);
      const mask = smooth(0.004, 0.03, qx) * smooth(-0.05, 0.03, y);
      cen = Math.exp(-d2 / (0.0085 * 0.0085)) * mask * (1 - 0.45 * along.t);
      grooves.calm = Math.max(grooves.calm, Math.exp(-d2 / (0.026 * 0.026)) * mask);
    }
    grooves.syl = syl;
    grooves.cen = cen;
  };

  // Cheap lower bounds for the cerebellum and the stem, to skip them when they cannot matter.
  const cbReach = Math.max(cbr[0] + cb[0], cbr[1], cbr[2]);
  const stemMid: Vec3 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2];
  const stemReach = axisLength / 2 + radiusA;
  const sdf = (x: number, y: number, z: number): number => {
    const qx = x < 0 ? -x : x;
    let d = smin(cerebrum(qx, y, z), temporal(qx, y, z), 0.05);
    if (d < 0.06) {
      carveAt(qx, y, z);
      d += SYL_DEPTH * grooves.syl + CEN_DEPTH * grooves.cen;
    }
    const by = y - cb[1];
    const bz = z - cb[2];
    if (Math.sqrt(x * x + by * by + bz * bz) - cbReach < d) d = Math.min(d, cerebellum(x, y, z));
    const sy = y - stemMid[1];
    const sz = z - stemMid[2];
    if (Math.sqrt(x * x + sy * sy + sz * sz) - stemReach < d + 0.025) d = smin(d, stem(x, y, z), 0.025);
    return d;
  };
  let second = 1;
  const part = (x: number, y: number, z: number): number => {
    const qx = Math.abs(x);
    const c = cerebrum(qx, y, z);
    const t = temporal(qx, y, z);
    const b = cerebellum(x, y, z);
    const s = stem(x, y, z);
    const m = Math.min(c, t, b, s);
    const kind = m === s ? 3 : m === b ? 2 : m === t ? 1 : 0;
    // The cerebrum and the temporal lobe are one surface; for each, the other parts are the rest.
    second = kind === 0 || kind === 1 ? Math.min(b, s + 0.03) : kind === 2 ? Math.min(c, t, s + 0.03) : Math.min(c, t, b);
    if (kind === 1) second = Math.min(second, c + 0.012);
    return kind;
  };
  const carve = (x: number, y: number, z: number): number => {
    const qx = Math.abs(x);
    carveAt(qx, y, z);
    // The inner face, deep in the longitudinal fissure, is dark too.
    const medial = qx < 0.03 ? (1 - smooth(0.006, 0.03, qx)) * smooth(-0.02, 0.06, 0.3 - y) : 0;
    return Math.max(grooves.syl, grooves.cen * 0.9, medial * 0.85);
  };

  // The sampler: a grid of cells that touch the surface; a sample is a random point in one of
  // them, kept if it lies in the thin shell round the surface, then pushed onto it.
  // Coarse cells first (three fine cells a side), then the fine cells inside the coarse ones near the surface.
  const n = [0, 1, 2].map((c) => 3 * Math.ceil((BOX_MAX[c] - BOX_MIN[c]) / (3 * CELL_SIZE)));
  const near: number[] = [];
  const reach = BAND + 1.7 * 0.866 * CELL_SIZE;
  const coarseReach = reach + 1.7 * 0.866 * 2 * CELL_SIZE;
  for (let I = 0; I < n[0]; I += 3) {
    for (let J = 0; J < n[1]; J += 3) {
      for (let K = 0; K < n[2]; K += 3) {
        const d = sdf(BOX_MIN[0] + (I + 1.5) * CELL_SIZE, BOX_MIN[1] + (J + 1.5) * CELL_SIZE, BOX_MIN[2] + (K + 1.5) * CELL_SIZE);
        if (Math.abs(d) >= coarseReach) continue;
        for (let i = I; i < I + 3; i++) {
          for (let j = J; j < J + 3; j++) {
            for (let k = K; k < K + 3; k++) {
              const e = sdf(BOX_MIN[0] + (i + 0.5) * CELL_SIZE, BOX_MIN[1] + (j + 0.5) * CELL_SIZE, BOX_MIN[2] + (k + 0.5) * CELL_SIZE);
              if (Math.abs(e) < reach) near.push((i * n[1] + j) * n[2] + k);
            }
          }
        }
      }
    }
  }
  near.sort((a, b) => a - b);
  const cells = Int32Array.from(near);
  const E = 0.0012;
  const sample = (r: () => number, out: Float64Array): boolean => {
    const cell = cells[Math.floor(r() * cells.length)];
    const k = cell % n[2];
    const j = Math.floor(cell / n[2]) % n[1];
    const i = Math.floor(cell / (n[1] * n[2]));
    let x = BOX_MIN[0] + (i + r()) * CELL_SIZE;
    let y = BOX_MIN[1] + (j + r()) * CELL_SIZE;
    let z = BOX_MIN[2] + (k + r()) * CELL_SIZE;
    const d = sdf(x, y, z);
    if (Math.abs(d) > BAND) return false;
    // Gradient from four taps on a tetrahedron.
    const a = sdf(x + E, y - E, z - E);
    const b = sdf(x - E, y - E, z + E);
    const c = sdf(x - E, y + E, z - E);
    const e = sdf(x + E, y + E, z + E);
    let gx = a - b - c + e;
    let gy = -a - b + c + e;
    let gz = -a + b - c + e;
    const g = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (g < 1e-9) return false;
    // Uniform over the area: the shell is thinner where the field is steep, so keep in proportion.
    const slope = g / (4 * E);
    if (slope > 1 ? false : r() > slope) return false;
    gx /= g;
    gy /= g;
    gz /= g;
    const step = d / Math.max(slope, 0.5);
    x -= gx * step;
    y -= gy * step;
    z -= gz * step;
    out[0] = x;
    out[1] = y;
    out[2] = z;
    out[3] = gx;
    out[4] = gy;
    out[5] = gz;
    return true;
  };

  // The surface area, from how often a try lands in the shell (the cortex builder sizes nothing by
  // it; the atlas uses it to space its samples).
  const probe = streamFor(seed, "brain-area");
  const tmp = new Float64Array(6);
  let hits = 0;
  const tries = 4000;
  for (let t = 0; t < tries; t++) if (sample(probe, tmp)) hits++;
  const area = ((hits / tries) * cells.length * CELL_SIZE ** 3) / (2 * BAND);

  const floor = (z: number): number => {
    let prev = 0.4;
    for (let y = 0.4; y > -0.3; y -= 0.004) {
      if (sdf(0, y, z) < 0) {
        let lo = y;
        let hi = prev;
        for (let s = 0; s < 24; s++) {
          const mid = (lo + hi) / 2;
          if (sdf(0, mid, z) < 0) lo = mid;
          else hi = mid;
        }
        return lo;
      }
      prev = y;
    }
    return -Infinity;
  };

  // The occluders: the lobes, shrunk so the cortex (crests and grooves) lies outside them.
  const IN = 0.013;
  const occluders: Occluder[] = [];
  for (const side of [-1, 1]) {
    const lobe = (c: Vec3, r: Vec3, pitch = 0): void => {
      occluders.push({ center: [side * c[0], c[1], c[2]], radii: [r[0] - IN, r[1] - IN, r[2] - IN], pitch });
    };
    // The lobes' undersides are cut flat: their occluders stop above the cut.
    lobe([la.c[0], la.c[1] + 0.01, la.c[2]], [la.r[0], la.r[1] - 0.01, la.r[2]]);
    lobe([lf.c[0], lf.c[1] + 0.01, lf.c[2]], [lf.r[0], lf.r[1] - 0.01, lf.r[2]]);
    lobe([lo.c[0], lo.c[1] + 0.01, lo.c[2]], [lo.r[0], lo.r[1] - 0.01, lo.r[2]]);
    lobe(tc, tr, tp);
    lobe(cb, cbr, cp);
  }

  return {
    sdf,
    carve,
    part,
    sample,
    crease: () => second,
    calm: () => grooves.calm,
    floor,
    occluders,
    hemiCenter: (side) => (side === 0 ? [0, -0.02, 0] : [side * 0.19 * W, 0.06, -0.02]),
    folia: [0, -0.2, -0.2],
    area,
    ms: (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0,
    noiseSeed,
  };
}

let fieldCache: { seed: number; field: BrainField } | null = null;

/** The brain's shape for a vault seed. Built once per seed (the sampler's grid takes a moment). */
export function brainField(seed: number): BrainField {
  if (fieldCache?.seed === seed) return fieldCache.field;
  const field = buildField(seed);
  fieldCache = { seed, field };
  return field;
}

interface Atlas {
  positions: Float32Array; // centred, in model units
  normals: Float32Array;
  side: Int8Array;
  /** 0, 1 left and right cerebrum; 2, 3 temporal lobes; 4, 5 cerebellum; 6 brainstem. */
  part: Uint8Array;
  count: number;
}

interface Model {
  field: BrainField;
  atlas: Atlas;
  center: Vec3;
  /** Radius of the sphere round the centre that holds all samples. */
  reach: number;
  bounds: { min: Vec3; max: Vec3 };
  spacing: number;
}

function buildModel(seed: number, wanted: number): Model {
  const field = brainField(seed);
  const rnd = streamFor(seed, "brain-atlas");

  // Surface samples spread evenly (a minimum spacing), never deep in a fissure, on the inner face
  // between the hemispheres, or on an underside no camera sees: notes go where they can be seen.
  let spacing = Math.sqrt((0.7 * field.area) / wanted);
  let kept: { p: Vec3; n: Vec3 }[] = [];
  const out = new Float64Array(6);
  for (let attempt = 0; attempt < 5; attempt++) {
    const grid = new Map<number, number[]>();
    const cell = spacing;
    const key = (x: number, y: number, z: number): number => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
    kept = [];
    const tries = Math.ceil(wanted * 7 * 1.3 ** attempt);
    for (let t = 0; t < tries; t++) {
      if (!field.sample(rnd, out)) continue;
      const x = out[0];
      const y = out[1];
      const z = out[2];
      const nx = out[3];
      const ny = out[4];
      const nz = out[5];
      if (ny < -0.55 || (Math.abs(x) < 0.035 && Math.abs(nx) > 0.5) || field.carve(x, y, z) > 0.4) continue;
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const cz = Math.floor(z / cell);
      let free = true;
      for (let dx = -1; dx <= 1 && free; dx++) {
        for (let dy = -1; dy <= 1 && free; dy++) {
          for (let dz = -1; dz <= 1 && free; dz++) {
            for (const other of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
              const q = kept[other].p;
              if ((q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2 < cell * cell) {
                free = false;
                break;
              }
            }
          }
        }
      }
      if (!free) continue;
      const k = key(cx, cy, cz);
      const list = grid.get(k);
      if (list) list.push(kept.length);
      else grid.set(k, [kept.length]);
      kept.push({ p: [x, y, z], n: [nx, ny, nz] });
    }
    if (kept.length >= wanted * 0.95) break;
    spacing *= 0.88;
  }

  // Centre on the bounding box.
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { p } of kept) {
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c], p[c]);
      max[c] = Math.max(max[c], p[c]);
    }
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let reach = 0;

  const count = kept.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const side = new Int8Array(count);
  const part = new Uint8Array(count);
  kept.forEach((item, i) => {
    for (let c = 0; c < 3; c++) {
      positions[i * 3 + c] = item.p[c] - center[c];
      normals[i * 3 + c] = item.n[c];
    }
    reach = Math.max(reach, Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    const kind = field.part(item.p[0], item.p[1], item.p[2]);
    const s = item.p[0] < 0 ? -1 : 1;
    part[i] = kind === 3 ? 6 : kind * 2 + (s < 0 ? 0 : 1);
    side[i] = kind === 3 || Math.abs(item.p[0]) < 0.03 ? 0 : s;
  });

  // The cortex cloud reaches a little further than the atlas (the stem's tip, the poles): the
  // radius holds both.
  return { field, atlas: { positions, normals, side, part, count }, center, reach: reach * 1.03, bounds: { min, max }, spacing };
}

let cached: { key: string; model: Model } | null = null;

function modelFor(seed: number, wanted: number): Model {
  const key = `${seed}:${wanted}`;
  if (cached?.key === key) return cached.model;
  const model = buildModel(seed, wanted);
  cached = { key, model };
  return model;
}

/* ------------------------------------------------------------------ layout */

const clampI = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const toHex = (v: number): string => {
  const h = Math.round(clampI(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
};

/** How many cortex samples to lay out for n notes: in steps, so a new note rarely changes them. */
export function atlasSize(n: number): number {
  const want = Math.max(1500, 2.4 * n + 500);
  return Math.round(1500 * 1.18 ** Math.ceil(Math.log(want / 1500) / Math.log(1.18)));
}

export function computeBrainLayout(graph: GraphData, seed: number): BrainLayout {
  const { nodes, links } = graph;
  const n = nodes.length;
  const wanted = atlasSize(n);
  const model = modelFor(seed, wanted);
  const { atlas } = model;
  const M = atlas.count;

  // World scale: the sphere round the brain has the galaxy's radius.
  const radius = 100 * Math.max(1, Math.sqrt(n / 300));
  const L = radius / model.reach;
  const P = new Float32Array(M * 3);
  for (let i = 0; i < M * 3; i++) P[i] = atlas.positions[i] * L;
  const world = (v: Vec3): Vec3 => [(v[0] - model.center[0]) * L, (v[1] - model.center[1]) * L, (v[2] - model.center[2]) * L];
  const field = model.field;
  // 1 on the surface; a twentieth of the brain's length inside is 0, as far outside is 2.
  const inside = (x: number, y: number, z: number): number =>
    Math.min(9, 1 + 20 * field.sdf(x / L + model.center[0], y / L + model.center[1], z / L + model.center[2]));
  const interior = (side: number): Vec3 => world(field.hemiCenter(side));
  const fissureFloor = (z: number): number => (field.floor(z / L + model.center[2]) - model.center[1]) * L;
  const bounds = {
    min: world(model.bounds.min),
    max: world(model.bounds.max),
  };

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
  const hasCore = folderTotal >= 2 && rootCount <= 0.4 * n;

  const isRoot = new Uint8Array(n);
  if (hasCore) nodes.forEach((node, i) => (isRoot[i] = node.folder === "" ? 1 : 0));
  const fieldDegree = new Int32Array(n);
  for (let k = 0; k < pairs.length; k += 2) {
    const a = pairs[k];
    const b = pairs[k + 1];
    if (!isRoot[b]) fieldDegree[a]++;
    if (!isRoot[a]) fieldDegree[b]++;
  }

  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const side = new Int8Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: BrainRegion[] = [];
  const atlasRegion = new Int32Array(M).fill(-2);

  // The core: the midline strip and the brainstem. It widens with the share of unfiled notes.
  const stripHalf = 0.05 + 0.4 * (hasCore ? rootCount / Math.max(1, n) : 0);
  const coreSet: number[] = [];
  const freeSet: number[] = [];
  for (let i = 0; i < M; i++) {
    const x = atlas.positions[i * 3] + model.center[0];
    const y = atlas.normals[i * 3 + 1];
    const onMidline = (atlas.part[i] < 2 && Math.abs(x) < stripHalf && y > -0.1) || (atlas.part[i] >= 4 && atlas.part[i] < 6 && Math.abs(x) < 0.035);
    if (hasCore && (atlas.part[i] === 6 || onMidline)) coreSet.push(i);
    else freeSet.push(i);
  }
  const ap = atlas.positions;
  const d2 = (a: number, b: number): number => (ap[a * 3] - ap[b * 3]) ** 2 + (ap[a * 3 + 1] - ap[b * 3 + 1]) ** 2 + (ap[a * 3 + 2] - ap[b * 3 + 2]) ** 2;

  /** Farthest-point order of `set`, starting from `start`: k picks, evenly spread. */
  function spread(set: number[], start: number, k: number): number[] {
    const picked: number[] = [start];
    if (k <= 1 || set.length <= 1) return picked;
    const gap = new Float64Array(set.length);
    for (let s = 0; s < set.length; s++) gap[s] = d2(start, set[s]);
    while (picked.length < Math.min(k, set.length)) {
      let best = 0;
      for (let s = 1; s < set.length; s++) if (gap[s] > gap[best]) best = s;
      if (gap[best] <= 0) break;
      const chosen = set[best];
      picked.push(chosen);
      for (let s = 0; s < set.length; s++) gap[s] = Math.min(gap[s], d2(chosen, set[s]));
    }
    return picked;
  }

  /** Put notes `list` on the cortex samples `set`, round `seedAt`, in a stable shuffled order. */
  function place(list: number[], set: number[], seedAt: number, region: number): void {
    const k = list.length;
    const near = set
      .map((s) => ({ s, d: d2(seedAt, s) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, Math.min(set.length, Math.ceil(k * 2.2) + 4))
      .map((item) => item.s);
    const slots = spread(near, near[0] ?? seedAt, k);
    const order = list.map((i) => ({ i, key: streamFor(seed, nodes[i].id)() })).sort((a, b) => a.key - b.key);
    order.forEach(({ i }, rank) => {
      const rr = streamFor(seed, `${nodes[i].id}#`);
      // More notes than samples: the rest share samples with a small offset along the surface.
      const slot = slots[rank % slots.length];
      const turns = Math.floor(rank / slots.length);
      const inset = (0.002 + 0.004 * rr()) * L; // a hair under the crests of the gyri
      const jitter = turns === 0 ? 0 : model.spacing * 0.45 * L * Math.sqrt(turns);
      const angle = rr() * 2 * Math.PI;
      const nx = atlas.normals[slot * 3];
      const ny = atlas.normals[slot * 3 + 1];
      const nz = atlas.normals[slot * 3 + 2];
      // A tangent perpendicular to the normal.
      let tx = ny;
      let ty = -nx;
      let tz = 0;
      if (Math.hypot(tx, ty) < 0.2) {
        tx = 0;
        ty = nz;
        tz = -ny;
      }
      const tl = Math.hypot(tx, ty, tz) || 1;
      let x = P[slot * 3] - nx * inset + (tx / tl) * Math.cos(angle) * jitter;
      let y = P[slot * 3 + 1] - ny * inset + (ty / tl) * Math.cos(angle) * jitter;
      let z = P[slot * 3 + 2] - nz * inset + (tz / tl) * Math.cos(angle) * jitter;
      // Where the surface curves away or dips into a groove, step in until the note is inside.
      for (let step = 0; step < 6 && inside(x, y, z) > 0.999; step++) {
        x -= nx * 0.002 * L;
        y -= ny * 0.002 * L;
        z -= nz * 0.002 * L;
      }
      if (inside(x, y, z) > 0.999) {
        // Far round a bend: slide toward the middle of the hemisphere until just inside.
        const c = interior(atlas.side[slot]);
        let lo = 0;
        let hi = 1;
        for (let it = 0; it < 18; it++) {
          const t = (lo + hi) / 2;
          if (inside(x + (c[0] - x) * t, y + (c[1] - y) * t, z + (c[2] - z) * t) > 0.97) lo = t;
          else hi = t;
        }
        x += (c[0] - x) * hi;
        y += (c[1] - y) * hi;
        z += (c[2] - z) * hi;
      }
      positions.set([x, y, z], i * 3);
      normals.set([nx, ny, nz], i * 3);
      side[i] = atlas.side[slot];
      regionIndex[i] = region;
    });
  }

  if (n > 0) {
    // Folders, biggest first, at seeds spread over the free cortex.
    const folders = [...members.keys()]
      .filter((f) => !hasCore || f !== "")
      .sort((a, b) => members.get(b)!.length - members.get(a)!.length || (a < b ? -1 : a > b ? 1 : 0));
    const R = folders.length;
    const rnd = streamFor(seed, "brain-regions");
    const free = freeSet.length ? freeSet : coreSet;

    if (R > 0) {
      // Seeds: farthest-point order from a seeded start on the part of the cortex that faces the
      // opening camera (side-on, looking at the left hemisphere from +X, a little above), so even one note is in view at first.
      const upper = free.filter((i) => atlas.normals[i * 3 + 1] > 0.1 && atlas.normals[i * 3] * 0.93 + atlas.normals[i * 3 + 1] * 0.34 + atlas.normals[i * 3 + 2] * 0.13 > 0.8);
      const start = (upper.length ? upper : free)[Math.floor(rnd() * (upper.length || free.length))];
      const seeds = spread(free, start, R);
      while (seeds.length < R) seeds.push(free[Math.floor(rnd() * free.length)]);

      // Weighted Voronoi over the cortex: cells grow or shrink until each folder's share of the
      // surface matches its share of the notes. Lloyd steps keep the cells compact.
      const target = folders.map((f) => members.get(f)!.length + 1.5);
      const targetSum = target.reduce((a, b) => a + b, 0);
      const goal = target.map((t) => (t / targetSum) * free.length);
      const w = new Float64Array(R);
      const cell = new Int32Array(free.length);
      const sx = new Float64Array(R);
      const sy = new Float64Array(R);
      const sz = new Float64Array(R);
      const tally = new Int32Array(R);
      const scale = 0.83 / R; // a cell's squared radius, to scale the weights by
      const rounds = clampI(Math.floor(3e7 / (free.length * R)), 4, 16);
      const assign = (): void => {
        tally.fill(0);
        sx.fill(0);
        sy.fill(0);
        sz.fill(0);
        for (let s = 0; s < free.length; s++) {
          const i = free[s];
          let best = 0;
          let bestScore = Infinity;
          for (let r = 0; r < R; r++) {
            const score = d2(i, seeds[r]) - w[r];
            if (score < bestScore) {
              bestScore = score;
              best = r;
            }
          }
          cell[s] = best;
          tally[best]++;
          sx[best] += ap[i * 3];
          sy[best] += ap[i * 3 + 1];
          sz[best] += ap[i * 3 + 2];
        }
      };
      for (let round = 0; round < rounds; round++) {
        assign();
        for (let r = 0; r < R; r++) {
          w[r] += 0.35 * scale * clamp((goal[r] - tally[r]) / Math.max(1, goal[r]), -1, 1);
          if (round < rounds - 2 && tally[r] > 0 && goal[r] < 0.45 * free.length) {
            // Snap the seed to the sample nearest the cell's centroid.
            const cxm = sx[r] / tally[r];
            const cym = sy[r] / tally[r];
            const czm = sz[r] / tally[r];
            let bestD = Infinity;
            let bestI = seeds[r];
            for (let s = 0; s < free.length; s++) {
              if (cell[s] !== r) continue;
              const i = free[s];
              const d = (ap[i * 3] - cxm) ** 2 + (ap[i * 3 + 1] - cym) ** 2 + (ap[i * 3 + 2] - czm) ** 2;
              if (d < bestD) {
                bestD = d;
                bestI = i;
              }
            }
            seeds[r] = bestI;
          }
        }
      }
      assign();

      const cells: number[][] = folders.map(() => []);
      free.forEach((i, s) => {
        cells[cell[s]].push(i);
        atlasRegion[i] = cell[s];
      });
      folders.forEach((folder, r) => {
        const list = members.get(folder)!;
        // A folder always has a cell; an empty one borrows the samples round its seed.
        const set = cells[r].length ? cells[r] : [seeds[r]];
        const at = cells[r].includes(seeds[r]) ? seeds[r] : set[0];
        place(list, set, at, r);
        regions.push({ folder, count: list.length, r0: 0, r1: 0, a0: 0, a1: 0, center: [0, 0, 0] });
      });
    }

    if (hasCore) {
      const list = members.get("") ?? [];
      const set = coreSet.length ? coreSet : free;
      // Core notes spread along the strip: start at the front of the midline.
      let first = set[0];
      for (const i of set) if (ap[i * 3 + 2] > ap[first * 3 + 2] && atlas.part[i] < 2) first = i;
      for (const i of set) atlasRegion[i] = -1;
      place(list, set, first, -1);
    }
  }

  nodes.forEach((node, i) => {
    const deg = isRoot[i] ? node.degree : fieldDegree[i];
    const k = streamFor(seed, `${node.id}*`)();
    sizes[i] = isRoot[i] ? clampI(1.5 + 0.09 * Math.sqrt(deg), 1.5, 2.2) : clampI(1.15 + 0.2 * Math.sqrt(deg), 1.15, 1.95);
    bright[i] = isRoot[i] ? 1 : deg === 0 ? 0.8 + 0.1 * k : 0.9 + 0.1 * k;
  });

  // Anchors: the patch's seed, lifted off the surface so its label floats above it.
  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  const anchors: RegionAnchor[] = [];
  const tail = (i: number): Vec3 => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const lifted = (list: number[]): { at: Vec3; centre: Vec3 } => {
    // The note nearest the mean of the notes: a point on the patch itself.
    const mean: Vec3 = [0, 0, 0];
    for (const i of list) for (let c = 0; c < 3; c++) mean[c] += positions[i * 3 + c] / list.length;
    let best = list[0];
    let bestD = Infinity;
    for (const i of list) {
      const d = (positions[i * 3] - mean[0]) ** 2 + (positions[i * 3 + 1] - mean[1]) ** 2 + (positions[i * 3 + 2] - mean[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const p = tail(best);
    return { at: [p[0] + normals[best * 3] * 0.05 * L, p[1] + normals[best * 3 + 1] * 0.05 * L, p[2] + normals[best * 3 + 2] * 0.05 * L], centre: p };
  };
  regions.forEach((region, r) => {
    const list: number[] = [];
    for (let i = 0; i < n; i++) if (regionIndex[i] === r) list.push(i);
    const { at, centre } = lifted(list);
    region.center = centre;
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: at });
  });
  if (hasCore && rootCount > 0) {
    const list: number[] = [];
    for (let i = 0; i < n; i++) if (regionIndex[i] === -1) list.push(i);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: lifted(list).at });
  }

  return {
    radius,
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
    side,
    length: L,
    origin: model.center,
    field,
    bounds,
    inside,
    interior,
    fissureFloor,
    atlas: { positions: P, normals: atlas.normals, region: atlasRegion, part: atlas.part, spacing: model.spacing * L },
  };
}

/* ------------------------------------------------------------------- links */

// Links are thin, nearly straight lines through the inside of the brain. Within a hemisphere a
// link bows a little toward the hemisphere's middle; between the hemispheres it crosses at the
// middle, under the fissure, the way the corpus callosum does.

const ALPHA = [0.28, 0.22, 0.16]; // inside a folder, between folders, to the core

export function brainLinkKind(layout: Layout, folders: string[], a: number, b: number): 0 | 1 | 2 {
  if (layout.isRoot[a] || layout.isRoot[b]) return 2;
  return folders[a] === folders[b] ? 0 : 1;
}

/** Does the link run from one side of the midline plane to the other? Those arcs go through the middle. */
export function crossesMiddle(layout: BrainLayout, a: number, b: number): boolean {
  const xa = layout.positions[a * 3];
  const xb = layout.positions[b * 3];
  return xa * xb < 0 && Math.abs(xa) + Math.abs(xb) > 0.02 * layout.length;
}

/** How many segments a link needs to look smooth: few, the lines are nearly straight. */
export function segmentsFor(layout: BrainLayout, a: number, b: number, share = 1): number {
  const P = layout.positions;
  const chord = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]) / layout.length;
  return crossesMiddle(layout, a, b) ? Math.max(6, Math.round(10 * share)) : clampI(Math.round((chord / 0.06) * share), 2, 10);
}

/** Calls emit once per segment of the line from note a to note b. */
export function eachBrainSegment(
  layout: BrainLayout,
  a: number,
  b: number,
  emit: (p: number[], q: number[]) => void,
  segments = segmentsFor(layout, a, b),
): void {
  const P = layout.positions;
  const L = layout.length;
  const pa: Vec3 = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
  const pb: Vec3 = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
  const mid: Vec3 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
  if (crossesMiddle(layout, a, b)) {
    // Through the middle: the arc meets the midline x = 0 a little under the fissure floor.
    const floor = layout.fissureFloor(mid[2]);
    const wide = Math.abs(pa[0] - pb[0]);
    const top = Math.max(pa[1], pb[1]);
    // Never above the notes by much, and always under the fissure floor where there is one.
    // (Where the hemispheres do not reach the midline, at the ends, the arc just stays level.)
    const peak = Number.isFinite(floor) ? Math.min(floor - 0.035 * L, top + Math.min(0.35 * wide, 0.06 * L)) : top - 0.01 * L;
    // Sideways it is a bend through x = 0; in height a smooth hump reaching `peak` at the middle.
    const bend = -(pa[0] + pb[0]) / 2;
    const hump = peak - (pa[1] + pb[1]) / 2;
    let prev: number[] = pa;
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      const u = 1 - t;
      const next = [
        u * u * pa[0] + 2 * u * t * bend + t * t * pb[0],
        Math.min(layout.bounds.max[1], pa[1] + (pb[1] - pa[1]) * t + hump * Math.sin(Math.PI * t)),
        pa[2] + (pb[2] - pa[2]) * t,
      ];
      emit(prev, next);
      prev = next;
    }
    return;
  }
  // Within a hemisphere: a quadratic curve whose control point is pulled from the chord's middle
  // toward the hemisphere's centre, more for long links. Short links are straight.
  const chord = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  const side = layout.side[a] || layout.side[b] || (mid[0] < 0 ? -1 : 1);
  const c = layout.interior(side);
  const pull = 0.3 * Math.min(1, chord / (0.4 * L));
  const ctrl = [mid[0] + (c[0] - mid[0]) * pull, mid[1] + (c[1] - mid[1]) * pull, mid[2] + (c[2] - mid[2]) * pull];
  let prev: number[] = pa;
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    const next = i === segments ? pb : [0, 1, 2].map((k) => u * u * pa[k] + 2 * u * t * ctrl[k] + t * t * pb[k]);
    emit(prev, next);
    prev = next;
  }
}

export function buildBrainLinks(layout: BrainLayout, folders: string[]): LinkBuffers {
  const pairs = layout.linkPairs;
  const count = pairs.length / 2;
  const density = Math.min(1, Math.max(0.4, Math.sqrt(900 / Math.max(1, count))));
  // Long links get more segments, short ones fewer; dense vaults draw fewer segments each.
  const budget = count > 9000 ? 0.5 : count > 4000 ? 0.7 : 1;
  const plan: { kind: 0 | 1 | 2; segments: number }[] = [];
  let vertices = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const kind = brainLinkKind(layout, folders, a, b);
    const segments = segmentsFor(layout, a, b, budget);
    plan.push({ kind, segments });
    vertices += segments * 2;
  }
  const out: LinkBuffers = { position: new Float32Array(vertices * 3), alpha: new Float32Array(vertices), ranges: [] };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const rest = ALPHA[plan[k].kind] * density;
    const start = v;
    eachBrainSegment(
      layout,
      pairs[k * 2],
      pairs[k * 2 + 1],
      (p, q) => {
        for (const point of [p, q]) {
          out.position.set(point, v * 3);
          out.alpha[v++] = rest;
        }
      },
      plan[k].segments,
    );
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}
