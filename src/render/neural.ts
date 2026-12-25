// The Neural design's geometry: the Brain's shape with its nervous system drawn inside. A pure
// module, deterministic per vault seed, and the Node tests load it directly.
//
// - Tracts: a fixed set of a few thousand fine curves through the white matter, bundled the way
//   real fibres are: the corpus callosum arching under the longitudinal fissure from one
//   hemisphere to the other, the corona radiata fanning up from the brainstem, long front-to-back
//   bundles in each hemisphere (superior longitudinal, fronto-occipital, arcuate), and the
//   cerebellum's white-matter tree. Each bundle is tight along its core and fans out toward the
//   cortex. Built once per vault, independent of the notes.
// - Neurons: each note is a soma a fixed depth under the Brain's note place, with 2 to 5 short
//   forked dendrites (more for hubs).
// - Axons: each link dives inward from its note, runs alongside the nearest bundle's core and
//   rises to the other note.
//
// No value imports from other files in src/ (Node cannot resolve the extensionless imports used
// elsewhere): the field and layout come in as arguments, and the two seed helpers are copies of
// the ones in seed.ts.
import type { BrainField, BrainLayout } from "./brain";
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

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/* -------------------------------------------------------------- constants */

/** How many fibres the tracts have, whatever the vault. */
export const TRACT_FIBRES = 3600;
/** Segments per fibre: enough for a smooth curve at any zoom the view allows. */
export const TRACT_STEPS = 22;
/** How far each note sinks under the Brain's note place, into the grey matter (model units). */
export const NOTE_DEPTH = 0.01;
/** Points of fibre in one small cell that still draw at full alpha; more are dimmed (see buildTracts). */
const CROWD = 18;
/** Bundle ids, per fibre. */
export const BUNDLE = { callosum: 0, corona: 1, association: 2, cerebellum: 3 } as const;

type V = [number, number, number];

/* ------------------------------------------------------------- vector help */

const lerp3 = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const dist = (a: V, b: V): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const jitter = (rnd: () => number, p: V, amp: number): V => [p[0] + (rnd() * 2 - 1) * amp, p[1] + (rnd() * 2 - 1) * amp, p[2] + (rnd() * 2 - 1) * amp];

/** Push p into the field until its signed distance is at most `target` (Newton steps on the gradient). */
function inward(field: BrainField, p: V, target: number): V {
  const E = 0.0015;
  let [x, y, z] = p;
  for (let it = 0; it < 8; it++) {
    const d = field.sdf(x, y, z);
    if (d <= target) break;
    const gx = field.sdf(x + E, y, z) - field.sdf(x - E, y, z);
    const gy = field.sdf(x, y + E, z) - field.sdf(x, y - E, z);
    const gz = field.sdf(x, y, z + E) - field.sdf(x, y, z - E);
    const g = Math.hypot(gx, gy, gz);
    if (g < 1e-12) break;
    const step = (d - target) * 1.1 + 0.0005;
    x -= (gx / g) * step;
    y -= (gy / g) * step;
    z -= (gz / g) * step;
  }
  return [x, y, z];
}

/**
 * A centripetal Catmull-Rom curve through the control points, sampled at `steps` + 1 points,
 * spread over the spans by their lengths. Writes x, y, z into out from `at`.
 */
function spline(ctrl: V[], steps: number, out: Float32Array | Float64Array, at: number): void {
  const n = ctrl.length;
  const span: number[] = [];
  let total = 0;
  for (let i = 0; i < n - 1; i++) {
    const d = Math.max(1e-6, dist(ctrl[i], ctrl[i + 1]));
    span.push(d);
    total += d;
  }
  const P = (i: number): V => {
    if (i < 0) return [2 * ctrl[0][0] - ctrl[1][0], 2 * ctrl[0][1] - ctrl[1][1], 2 * ctrl[0][2] - ctrl[1][2]];
    if (i >= n) return [2 * ctrl[n - 1][0] - ctrl[n - 2][0], 2 * ctrl[n - 1][1] - ctrl[n - 2][1], 2 * ctrl[n - 1][2] - ctrl[n - 2][2]];
    return ctrl[i];
  };
  let s = 0;
  let k = 0;
  for (let j = 0; j <= steps; j++) {
    const want = (j / steps) * total;
    while (k < n - 2 && s + span[k] < want) s += span[k++];
    const u = clamp((want - s) / span[k], 0, 1);
    const p0 = P(k - 1);
    const p1 = P(k);
    const p2 = P(k + 1);
    const p3 = P(k + 2);
    const t1 = Math.sqrt(Math.max(1e-6, dist(p0, p1)));
    const t2 = t1 + Math.sqrt(Math.max(1e-6, dist(p1, p2)));
    const t3 = t2 + Math.sqrt(Math.max(1e-6, dist(p2, p3)));
    const t = t1 + (t2 - t1) * u;
    for (let c = 0; c < 3; c++) {
      const a1 = ((t1 - t) / t1) * p0[c] + (t / t1) * p1[c];
      const a2 = ((t2 - t) / (t2 - t1)) * p1[c] + ((t - t1) / (t2 - t1)) * p2[c];
      const a3 = ((t3 - t) / (t3 - t2)) * p2[c] + ((t - t2) / (t3 - t2)) * p3[c];
      const b1 = ((t2 - t) / t2) * a1 + (t / t2) * a2;
      const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
      out[at + j * 3 + c] = ((t2 - t) / (t2 - t1)) * b1 + ((t - t1) / (t2 - t1)) * b2;
    }
  }
}

/* ------------------------------------------------------------ bundle cores */

/** A bundle's core: the line it runs along, tight, in model units. Axons follow these. */
export interface Core {
  bundle: number;
  /** -1 left, 1 right, 0 crossing the midline. */
  side: number;
  points: V[];
}

interface Anatomy {
  /** The deepest height on the midline at z, where the hemispheres meet (callosum). */
  midY(z: number): number;
  /** z range where the callosum can cross. */
  z0: number;
  z1: number;
  cores: Core[];
}

const anatomyCache = new WeakMap<BrainField, Anatomy>();

/** The midline crossing and the bundle cores for a brain shape. */
export function anatomy(field: BrainField): Anatomy {
  const hit = anatomyCache.get(field);
  if (hit) return hit;
  // The deepest point of the midline at each z: the hemispheres join below the fissure floor.
  const zs: number[] = [];
  const ys: number[] = [];
  const ds: number[] = [];
  // Only just under the fissure floor: lower down is the brainstem, not the callosum.
  for (let z = -0.32; z <= 0.26 + 1e-9; z += 0.01) {
    let best = Infinity;
    let at = 0;
    for (let y = -0.07; y <= 0.03; y += 0.002) {
      const d = field.sdf(0, y, z);
      if (d < best) {
        best = d;
        at = y;
      }
    }
    zs.push(z);
    ys.push(at);
    ds.push(best);
  }
  // The hemispheres meet in a thin sheet there: a few thousandths deep is enough to cross.
  const ok = ds.map((d) => d < -0.004);
  // The longest run of z where the crossing is well inside: the callosum's extent.
  let bestStart = 0;
  let bestLen = 0;
  for (let i = 0; i < ok.length; ) {
    if (!ok[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < ok.length && ok[j]) j++;
    if (j - i > bestLen) {
      bestLen = j - i;
      bestStart = i;
    }
    i = j;
  }
  const z0 = bestLen ? zs[bestStart] + 0.005 : 0.04;
  const z1 = bestLen ? zs[bestStart + bestLen - 1] - 0.005 : 0.16;
  const midY = (z: number): number => {
    const f = clamp((z - zs[0]) / 0.01, 0, zs.length - 1);
    const i = Math.min(zs.length - 2, Math.floor(f));
    const t = f - i;
    return ys[i] + (ys[i + 1] - ys[i]) * t;
  };

  const cores: Core[] = [];
  const core = (bundle: number, side: number, pts: V[]): void => {
    cores.push({ bundle, side, points: pts.map((p) => inward(field, p, -0.02)) });
  };
  // The callosum: a sheet, here four lines across it from front to back.
  for (let k = 0; k < 4; k++) {
    const z = z0 + ((z1 - z0) * (k + 0.5)) / 4;
    const y = midY(z);
    core(BUNDLE.callosum, 0, [
      [-0.17, y + 0.07, z],
      [-0.06, y + 0.012, z],
      [0, y, z],
      [0.06, y + 0.012, z],
      [0.17, y + 0.07, z],
    ]);
  }
  for (const s of [-1, 1]) {
    // The corona radiata: up from the brainstem through the internal capsule, three fans.
    for (const z of [-0.12, 0.02, 0.16]) {
      core(BUNDLE.corona, s, [
        [s * 0.012, -0.3, -0.005],
        [s * 0.016, -0.17, 0.03],
        [s * 0.03, -0.085, 0.04],
        [s * 0.07, -0.03, 0.02 + z * 0.4],
        [s * 0.12, 0.13, z],
      ]);
    }
    // Long bundles front to back: superior longitudinal, fronto-occipital, arcuate.
    core(BUNDLE.association, s, [
      [s * 0.19, 0.15, 0.22],
      [s * 0.2, 0.18, 0.0],
      [s * 0.19, 0.15, -0.22],
    ]);
    core(BUNDLE.association, s, [
      [s * 0.18, 0.02, 0.26],
      [s * 0.21, -0.03, 0.06],
      [s * 0.21, -0.02, -0.14],
      [s * 0.16, 0.03, -0.33],
    ]);
    core(BUNDLE.association, s, [
      [s * 0.24, 0.1, 0.15],
      [s * 0.26, 0.1, -0.04],
      [s * 0.27, 0.02, -0.15],
      [s * 0.28, -0.08, -0.08],
    ]);
    // The cerebellum's white matter.
    core(BUNDLE.cerebellum, s, [
      [s * 0.055, -0.235, -0.215],
      [s * 0.085, -0.24, -0.26],
      [s * 0.12, -0.25, -0.32],
    ]);
  }
  const result = { midY, z0, z1, cores };
  anatomyCache.set(field, result);
  return result;
}

/* ------------------------------------------------------------------ tracts */

export interface Tracts {
  count: number;
  steps: number;
  /** count * (steps + 1) points, model units, fibre after fibre. */
  positions: Float32Array;
  /** Per point: the fibre's faint alpha (0.04-0.10), tapered toward its ends. */
  alpha: Float32Array;
  /** Per fibre: its bundle (see BUNDLE). */
  bundle: Uint8Array;
  /** Segment pairs into positions: one draw call of line segments. */
  index: Uint32Array;
  ms: number;
}

interface Pool {
  /** x, y, z, nx, ny, nz per sample. */
  p: Float64Array;
  /** Indices of samples in each group. */
  cerebrum: [number[], number[]];
  temporal: [number[], number[]];
  cerebellum: [number[], number[]];
}

/** Surface samples to end fibres on, grouped by part and side. */
function surfacePool(field: BrainField, rnd: () => number, want: number): Pool {
  const p = new Float64Array(want * 6);
  const out = new Float64Array(6);
  const pool: Pool = { p, cerebrum: [[], []], temporal: [[], []], cerebellum: [[], []] };
  let count = 0;
  for (let tries = 0; count < want && tries < want * 60; tries++) {
    if (!field.sample(rnd, out)) continue;
    const part = field.part(out[0], out[1], out[2]);
    if (part === 3 || Math.abs(out[0]) < 0.012) continue;
    p.set(out, count * 6);
    const side = out[0] < 0 ? 0 : 1;
    (part === 0 ? pool.cerebrum : part === 1 ? pool.temporal : pool.cerebellum)[side].push(count);
    count++;
  }
  return pool;
}

const tractCache = new Map<string, Tracts>();

/**
 * The fibre tracts for a brain shape: `count` fibres of TRACT_STEPS segments, all inside the
 * brain. Deterministic per seed; cached.
 */
export function buildTracts(field: BrainField, seed: number, count = TRACT_FIBRES): Tracts {
  const key = `${seed}|${count}|${field.noiseSeed}`;
  const hit = tractCache.get(key);
  if (hit) return hit;
  const t0 = now();
  const rnd = streamFor(seed, "neural-tracts");
  const ana = anatomy(field);
  const pool = surfacePool(field, streamFor(seed, "neural-pool"), 7000);
  const P = pool.p;
  const at = (i: number): V => [P[i * 6], P[i * 6 + 1], P[i * 6 + 2]];
  /** A fibre's end: a surface sample, sunk under the grey matter. */
  const end = (i: number): V => {
    const depth = 0.02 + 0.014 * rnd();
    return inward(field, [P[i * 6] - P[i * 6 + 3] * depth, P[i * 6 + 1] - P[i * 6 + 4] * depth, P[i * 6 + 2] - P[i * 6 + 5] * depth], -0.012);
  };
  /** A random sample from list that passes test (a few tries, then any). */
  const pick = (list: number[], test: (p: V) => boolean): number => {
    if (list.length === 0) return -1;
    for (let k = 0; k < 40; k++) {
      const i = list[Math.floor(rnd() * list.length)];
      if (test(at(i))) return i;
    }
    return list[Math.floor(rnd() * list.length)];
  };
  /** The sample in list nearest to p. */
  const nearest = (list: number[], p: V): number => {
    let best = list[0] ?? -1;
    let bestD = Infinity;
    for (const i of list) {
      const d = (P[i * 6] - p[0]) ** 2 + (P[i * 6 + 1] - p[1]) ** 2 + (P[i * 6 + 2] - p[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  };

  const steps = TRACT_STEPS;
  const stride = (steps + 1) * 3;
  const positions = new Float32Array(count * stride);
  const alpha = new Float32Array(count * (steps + 1));
  const bundle = new Uint8Array(count);
  const scratch = new Float64Array(stride);

  // Shares of the fibres per bundle.
  const plan: [number, number][] = [
    [BUNDLE.callosum, 0.28],
    [BUNDLE.corona, 0.32],
    [BUNDLE.association, 0.27],
    [BUNDLE.cerebellum, 0.13],
  ];
  const kinds: number[] = [];
  for (const [kind, share] of plan) for (let k = 0; k < Math.round(share * count); k++) kinds.push(kind);
  while (kinds.length < count) kinds.push(BUNDLE.corona);
  kinds.length = count;

  /** Control points of one fibre of the given bundle, or null when the pool has nothing there. */
  const fibre = (kind: number): V[] | null => {
    const s = rnd() < 0.5 ? -1 : 1;
    const si = s < 0 ? 0 : 1;
    if (kind === BUNDLE.callosum) {
      const upper = (p: V): boolean => p[1] > -0.05 && p[2] > -0.42 && p[2] < 0.4;
      const a = pick(pool.cerebrum[0], upper);
      if (a < 0 || pool.cerebrum[1].length === 0) return null;
      const pa = at(a);
      // The other end: about the mirror place on the other side (homotopic fibres).
      const b = nearest(pool.cerebrum[1], jitter(rnd, [-pa[0], pa[1], pa[2]], 0.06));
      const ea = end(a);
      const eb = end(b);
      const zm = (ea[2] + eb[2]) / 2;
      const z = clamp(ana.z0 + (ana.z1 - ana.z0) * clamp((zm + 0.4) / 0.78, 0, 1) + (rnd() * 2 - 1) * 0.01, ana.z0, ana.z1);
      const y = ana.midY(z) + (rnd() * 2 - 1) * 0.005;
      const fan = (e: V, sx: number): V => jitter(rnd, [sx * 0.12, y + 0.035 + (e[1] - y) * 0.3, z + (e[2] - z) * 0.4], 0.012);
      return [ea, fan(ea, -1), [-0.03, y + 0.003, z], [0.03, y + 0.003, z], fan(eb, 1), eb];
    }
    if (kind === BUNDLE.corona) {
      const e = pick(pool.cerebrum[si], (p) => p[1] > -0.03 && p[2] > -0.42 && p[2] < 0.42);
      if (e < 0) return null;
      const ee = end(e);
      const zc = -0.04 + 0.14 * clamp((ee[2] + 0.4) / 0.82, 0, 1);
      // Up the brainstem, out through the internal capsule (tight), then fanning to the cortex.
      const ic = jitter(rnd, [s * 0.07, -0.03, zc], 0.014);
      return [
        jitter(rnd, [s * 0.016, -0.32, -0.01], 0.02),
        jitter(rnd, [s * 0.018, -0.17, 0.03], 0.022),
        jitter(rnd, [s * 0.03, -0.085, 0.04], 0.016),
        ic,
        jitter(rnd, lerp3(ic, ee, 0.5), 0.022),
        ee,
      ];
    }
    if (kind === BUNDLE.association) {
      const r = rnd();
      if (r < 0.42) {
        // Superior longitudinal: frontal to parietal and occipital, high in the hemisphere.
        const a = pick(pool.cerebrum[si], (p) => p[2] > 0.18 && p[1] > 0.02);
        const b = pick(pool.cerebrum[si], (p) => p[2] < -0.2 && p[1] > 0.0);
        if (a < 0 || b < 0) return null;
        const [ea, eb] = [end(a), end(b)];
        const c: V[] = [jitter(rnd, [s * 0.19, 0.15, 0.2], 0.018), jitter(rnd, [s * 0.2, 0.18, 0.0], 0.02), jitter(rnd, [s * 0.19, 0.15, -0.2], 0.018)];
        return [ea, jitter(rnd, lerp3(c[0], ea, 0.5), 0.016), ...c, jitter(rnd, lerp3(c[2], eb, 0.5), 0.016), eb];
      }
      if (r < 0.75) {
        // Fronto-occipital: low, from the front pole to the back pole.
        const a = pick(pool.cerebrum[si], (p) => p[2] > 0.25 && p[1] < 0.12);
        const b = pick(pool.cerebrum[si], (p) => p[2] < -0.33);
        if (a < 0 || b < 0) return null;
        const [ea, eb] = [end(a), end(b)];
        const c: V[] = [
          jitter(rnd, [s * 0.18, 0.02, 0.24], 0.016),
          jitter(rnd, [s * 0.21, -0.03, 0.06], 0.016),
          jitter(rnd, [s * 0.21, -0.02, -0.14], 0.016),
          jitter(rnd, [s * 0.16, 0.03, -0.31], 0.016),
        ];
        return [ea, jitter(rnd, lerp3(c[0], ea, 0.5), 0.014), ...c, jitter(rnd, lerp3(c[3], eb, 0.5), 0.014), eb];
      }
      // Arcuate: from the frontal lobe back round the lateral fissure and down into the temporal lobe.
      const a = pick(pool.cerebrum[si], (p) => p[2] > 0.08 && p[2] < 0.34 && p[1] > -0.02 && p[1] < 0.2);
      const b = pick(pool.temporal[si], (p) => p[2] > -0.15 && p[2] < 0.22);
      if (a < 0 || b < 0) return null;
      const [ea, eb] = [end(a), end(b)];
      const c: V[] = [
        jitter(rnd, [s * 0.24, 0.1, 0.14], 0.016),
        jitter(rnd, [s * 0.26, 0.1, -0.04], 0.016),
        jitter(rnd, [s * 0.27, 0.02, -0.15], 0.016),
        jitter(rnd, [s * 0.28, -0.08, -0.08], 0.016),
      ];
      return [ea, jitter(rnd, lerp3(c[0], ea, 0.5), 0.014), ...c, jitter(rnd, lerp3(c[3], eb, 0.45), 0.014), eb];
    }
    // The cerebellum: from its hilum out to the folia.
    const e = pick(pool.cerebellum[si], () => true);
    if (e < 0) return null;
    const ee = end(e);
    const c = jitter(rnd, [s * 0.085, -0.24, -0.26], 0.01);
    return [jitter(rnd, [s * 0.055, -0.235, -0.215], 0.006), c, jitter(rnd, lerp3(c, ee, 0.5), 0.014), ee];
  };

  const accepted: number[] = [];
  let made = 0;
  for (let f = 0; f < count; f++) {
    const kind = kinds[f];
    let ok = false;
    for (let attempt = 0; attempt < 6 && !ok; attempt++) {
      const ctrl = fibre(kind);
      if (!ctrl) break;
      for (let i = 0; i < ctrl.length; i++) ctrl[i] = inward(field, ctrl[i], -0.008);
      spline(ctrl, steps, scratch, 0);
      ok = true;
      for (let j = 0; j <= steps; j++) {
        const x = scratch[j * 3];
        const y = scratch[j * 3 + 1];
        const z = scratch[j * 3 + 2];
        if (field.sdf(x, y, z) > -0.003) {
          const q = inward(field, [x, y, z], -0.005);
          scratch[j * 3] = q[0];
          scratch[j * 3 + 1] = q[1];
          scratch[j * 3 + 2] = q[2];
          if (!(field.sdf(q[0], q[1], q[2]) < -0.001)) ok = false;
        }
      }
    }
    if (!ok) continue;
    positions.set(scratch, made * stride);
    const a = 0.04 + 0.06 * rnd() ** 1.3;
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      // Faint at both ends: a fibre thins out into the grey matter rather than stopping.
      const taper = Math.min(1, t / 0.28, (1 - t) / 0.28) ** 1.5;
      // Every corona fibre runs up the same thin brainstem: quieter there, or it burns white.
      const stem = kind === BUNDLE.corona ? 0.4 + 0.6 * clamp((scratch[j * 3 + 1] + 0.1) / 0.08, 0, 1) : 1;
      alpha[made * (steps + 1) + j] = a * (0.15 + 0.85 * taper) * stem;
    }
    bundle[made] = kind;
    accepted.push(made);
    made++;
  }
  // A fixed count: in the unlikely case some fibres could not be fitted, repeat earlier ones.
  for (let k = 0; made < count && accepted.length; k++, made++) {
    const src = accepted[k % accepted.length];
    positions.copyWithin(made * stride, src * stride, (src + 1) * stride);
    alpha.copyWithin(made * (steps + 1), src * (steps + 1), (src + 1) * (steps + 1));
    bundle[made] = bundle[src];
  }
  // Bundles are where fibres crowd: additive lines would burn them white. Each point is dimmed by
  // how crowded its neighbourhood is, so a bundle reads as dense silk, not a tube of light.
  const CELL = 0.022;
  const crowd = new Map<number, number>();
  const cellOf = (j: number): number =>
    ((Math.floor(positions[j * 3] / CELL) + 64) * 128 + (Math.floor(positions[j * 3 + 1] / CELL) + 64)) * 128 + (Math.floor(positions[j * 3 + 2] / CELL) + 64);
  const points = count * (steps + 1);
  for (let j = 0; j < points; j++) {
    const c = cellOf(j);
    crowd.set(c, (crowd.get(c) ?? 0) + 1);
  }
  for (let j = 0; j < points; j++) alpha[j] *= Math.min(1, Math.max(0.05, Math.sqrt(CROWD / crowd.get(cellOf(j))!)));
  const index = new Uint32Array(count * steps * 2);
  for (let f = 0, w = 0; f < count; f++) {
    for (let j = 0; j < steps; j++) {
      index[w++] = f * (steps + 1) + j;
      index[w++] = f * (steps + 1) + j + 1;
    }
  }
  const tracts: Tracts = { count, steps, positions, alpha, bundle, index, ms: now() - t0 };
  tractCache.clear();
  tractCache.set(key, tracts);
  return tracts;
}

/* ------------------------------------------------------------------ neurons */

/** Sink every note a fixed depth under its Brain place, into the grey matter. Mutates the layout. */
export function sinkNotes(layout: BrainLayout, depth = NOTE_DEPTH): void {
  const P = layout.positions;
  const N = layout.normals;
  const L = layout.length;
  for (let i = 0; i < P.length / 3; i++) {
    const x = P[i * 3] - N[i * 3] * depth * L;
    const y = P[i * 3 + 1] - N[i * 3 + 1] * depth * L;
    const z = P[i * 3 + 2] - N[i * 3 + 2] * depth * L;
    // Only where it stays inside (a thin lobe edge could be crossed).
    if (layout.inside(x, y, z) < 0.999) {
      P[i * 3] = x;
      P[i * 3 + 1] = y;
      P[i * 3 + 2] = z;
    }
  }
}

export interface Dendrites {
  /** Segment pairs, world units. */
  positions: Float32Array;
  /** Resting alpha per vertex: brighter at the soma, fainter at the tips. */
  alpha: Float32Array;
  /** The note each vertex belongs to. */
  note: Float32Array;
  /** The note's outward normal per vertex, for fading the far side. */
  normals: Float32Array;
  /** Dendrites per note. */
  perNote: Uint8Array;
  ms: number;
}

/** How many dendrites a note grows: 2 to 5, more for hubs; at most 3 in big vaults. */
export function dendriteCount(degree: number, notes: number): number {
  const k = clamp(2 + Math.floor(Math.sqrt(Math.max(0, degree))), 2, 5);
  return notes > 2000 ? Math.min(k, 3) : k;
}

const SEGMENTS_PER_DENDRITE = 6;

/**
 * Each note's dendrites: short forked hairlines from the soma, mostly along the surface and a
 * little inward. Deterministic per note (its id and the vault seed).
 */
export function buildDendrites(layout: BrainLayout, ids: readonly string[], degrees: ArrayLike<number>, seed: number): Dendrites {
  const t0 = now();
  const n = ids.length;
  const perNote = new Uint8Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) total += perNote[i] = dendriteCount(degrees[i], n);
  const verts = total * SEGMENTS_PER_DENDRITE * 2;
  const positions = new Float32Array(verts * 3);
  const alpha = new Float32Array(verts);
  const note = new Float32Array(verts);
  const normals = new Float32Array(verts * 3);
  const P = layout.positions;
  const N = layout.normals;
  const L = layout.length;
  const o = layout.origin;
  const field = layout.field;
  const insideAt = (p: V): boolean => field.sdf(p[0] / L + o[0], p[1] / L + o[1], p[2] / L + o[2]) < -0.001;
  let v = 0;
  const seg = (a: V, b: V, aa: number, ab: number, i: number): void => {
    positions.set(a, v * 3);
    positions.set(b, v * 3 + 3);
    alpha[v] = aa;
    alpha[v + 1] = ab;
    note[v] = note[v + 1] = i;
    normals.set([N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], v * 3);
    normals.set([N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], v * 3 + 3);
    v += 2;
  };
  for (let i = 0; i < n; i++) {
    const rnd = streamFor(seed, `${ids[i]}~dendrites`);
    const p: V = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    const nn: V = [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]];
    // A tangent basis round the normal.
    let t1: V = Math.abs(nn[1]) < 0.9 ? [nn[2], 0, -nn[0]] : [0, -nn[2], nn[1]];
    const l1 = Math.hypot(...t1) || 1;
    t1 = [t1[0] / l1, t1[1] / l1, t1[2] / l1];
    const t2: V = [nn[1] * t1[2] - nn[2] * t1[1], nn[2] * t1[0] - nn[0] * t1[2], nn[0] * t1[1] - nn[1] * t1[0]];
    const k = perNote[i];
    const hub = Math.min(1, Math.sqrt(Math.max(0, degrees[i])) / 4);
    const turn = rnd() * 2 * Math.PI;
    for (let j = 0; j < k; j++) {
      const angle = turn + (2 * Math.PI * (j + 0.2 + 0.6 * rnd())) / k;
      let sink = 0.2 + 0.3 * rnd();
      const len = (0.02 + 0.016 * rnd() + 0.01 * hub) * L;
      const bendAmt = (rnd() * 2 - 1) * 0.35;
      const forkA = 0.35 + 0.3 * rnd();
      const forkB = 0.3 + 0.3 * rnd();
      const branchA = 0.45 + 0.3 * rnd();
      const branchB = 0.4 + 0.3 * rnd();
      let pts: V[] = [];
      for (let tryIn = 0; tryIn < 4; tryIn++) {
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        let d: V = [c * t1[0] + s * t2[0] - nn[0] * sink, c * t1[1] + s * t2[1] - nn[1] * sink, c * t1[2] + s * t2[2] - nn[2] * sink];
        const dl = Math.hypot(...d);
        d = [d[0] / dl, d[1] / dl, d[2] / dl];
        // Sideways, in the plane of the surface: the trunk bends a little that way, the branches split across it.
        const side: V = [-s * t1[0] + c * t2[0], -s * t1[1] + c * t2[1], -s * t1[2] + c * t2[2]];
        const at = (t: number, off: number): V => [p[0] + d[0] * len * t + side[0] * len * off, p[1] + d[1] * len * t + side[1] * len * off, p[2] + d[2] * len * t + side[2] * len * off];
        const mid = at(0.42, bendAmt * 0.06);
        const fork = at(0.75, bendAmt * 0.1);
        const branch = (spread: number, length: number, sign: number): V[] => {
          const bx = d[0] * Math.cos(spread) + side[0] * Math.sin(spread) * sign;
          const by = d[1] * Math.cos(spread) + side[1] * Math.sin(spread) * sign;
          const bz = d[2] * Math.cos(spread) + side[2] * Math.sin(spread) * sign;
          const bl = len * length;
          const half: V = [fork[0] + bx * bl * 0.5 + d[0] * bl * 0.06, fork[1] + by * bl * 0.5 + d[1] * bl * 0.06, fork[2] + bz * bl * 0.5 + d[2] * bl * 0.06];
          const tip: V = [fork[0] + bx * bl + d[0] * bl * 0.15, fork[1] + by * bl + d[1] * bl * 0.15, fork[2] + bz * bl + d[2] * bl * 0.15];
          return [half, tip];
        };
        const [a1, a2] = branch(forkA, branchA, 1);
        const [b1, b2] = branch(forkB, branchB, -1);
        pts = [mid, fork, a1, a2, b1, b2];
        if (pts.every(insideAt)) break;
        sink += 0.35; // turn it further in
      }
      const [mid, fork, a1, a2, b1, b2] = pts;
      seg(p, mid, 0.34, 0.28, i);
      seg(mid, fork, 0.28, 0.22, i);
      seg(fork, a1, 0.22, 0.15, i);
      seg(a1, a2, 0.15, 0.06, i);
      seg(fork, b1, 0.22, 0.15, i);
      seg(b1, b2, 0.15, 0.06, i);
    }
  }
  return { positions, alpha, note, normals, perNote, ms: now() - t0 };
}

/* -------------------------------------------------------------------- axons */

const AXON_ALPHA = [0.3, 0.25, 0.2]; // inside a folder, between folders, to the core
const DIVE = 0.05; // how deep a link dives before it joins a bundle (model units)
const AXON_STEPS = 18;

/** Nearest point on a polyline to p: its index along the line (segment + fraction) and the distance. */
function onCore(points: V[], p: V): { t: number; d: number; q: V } {
  let best = { t: 0, d: Infinity, q: points[0] };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const ab: V = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
    const u = clamp(((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2, 0, 1);
    const q = lerp3(a, b, u);
    const d = dist(p, q);
    if (d < best.d) best = { t: i + u, d, q };
  }
  return best;
}

/**
 * The axon from note a to note b as a polyline of steps + 1 points, world units: it dives inward
 * from a, runs alongside the nearest bundle's core, and rises to b.
 */
export function axonPoints(layout: BrainLayout, a: number, b: number, steps = AXON_STEPS): Float32Array {
  const L = layout.length;
  const o = layout.origin;
  const P = layout.positions;
  const N = layout.normals;
  const field = layout.field;
  const model = (i: number): V => [P[i * 3] / L + o[0], P[i * 3 + 1] / L + o[1], P[i * 3 + 2] / L + o[2]];
  const pa = model(a);
  const pb = model(b);
  // Each link its own: a hub's axons leave it at slightly different depths and angles.
  const rnd = mulberry32((Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ 0x5bd1e995) >>> 0);
  const dive = (p: V, i: number): V => {
    const depth = DIVE * (0.7 + 0.6 * rnd());
    return inward(field, jitter(rnd, [p[0] - N[i * 3] * depth, p[1] - N[i * 3 + 1] * depth, p[2] - N[i * 3 + 2] * depth], 0.03), -0.012);
  };
  const da = dive(pa, a);
  const db = dive(pb, b);
  const ctrl: V[] = [pa, da];
  if (dist(da, db) > 0.07) {
    let best: { core: Core; ta: number; tb: number; cost: number } | null = null;
    for (const core of anatomy(field).cores) {
      const A = onCore(core.points, da);
      const B = onCore(core.points, db);
      const cost = A.d + B.d;
      if (!best || cost < best.cost) best = { core, ta: A.t, tb: B.t, cost };
    }
    if (best) {
      // Alongside the core, not on it: a small offset of its own, the same all along.
      const off: V = [(rnd() * 2 - 1) * 0.024, (rnd() * 2 - 1) * 0.024, (rnd() * 2 - 1) * 0.024];
      const { core, ta, tb } = best;
      const pt = (t: number): V => {
        const i = Math.min(core.points.length - 2, Math.floor(t));
        const q = lerp3(core.points[i], core.points[i + 1], t - i);
        return [q[0] + off[0], q[1] + off[1], q[2] + off[2]];
      };
      // Join the core where the dive meets it, but never at its very end: links whose dives lie
      // past the end would all meet in one point there.
      const last = core.points.length - 1;
      const interior = (t: number): boolean => t > 0.08 && t < last - 0.08;
      if (interior(ta)) ctrl.push(pt(ta));
      const dir = tb > ta ? 1 : -1;
      // The core's own bends between the two places.
      for (let k = dir > 0 ? Math.floor(ta) + 1 : Math.ceil(ta) - 1; dir > 0 ? k < tb : k > tb; k += dir) {
        if (k > 0 && k < last && Math.abs(k - ta) > 0.15 && Math.abs(k - tb) > 0.15) ctrl.push(pt(k));
      }
      if (interior(tb)) ctrl.push(pt(tb));
    }
  }
  ctrl.push(db, pb);
  // Drop control points that sit on top of each other (a note right on the core).
  const clean: V[] = [ctrl[0]];
  for (let i = 1; i < ctrl.length; i++) if (dist(ctrl[i], clean[clean.length - 1]) > 0.004 || i === ctrl.length - 1) clean.push(ctrl[i]);
  if (clean.length < 2) clean.push(pb);
  const out = new Float32Array((steps + 1) * 3);
  spline(clean, steps, out, 0);
  for (let j = 0; j <= steps; j++) {
    out[j * 3] = (out[j * 3] - o[0]) * L;
    out[j * 3 + 1] = (out[j * 3 + 1] - o[1]) * L;
    out[j * 3 + 2] = (out[j * 3 + 2] - o[2]) * L;
  }
  // The ends sit exactly on the notes.
  out.set(P.subarray(a * 3, a * 3 + 3), 0);
  out.set(P.subarray(b * 3, b * 3 + 3), steps * 3);
  return out;
}

const axonCache = new WeakMap<BrainLayout, Map<number, Float32Array>>();

/** Steps for an axon: fewer in dense vaults. */
function axonSteps(links: number): number {
  return links > 9000 ? 10 : links > 4000 ? 13 : AXON_STEPS;
}

/** The axon polyline for a link (cached per layout). */
function axon(layout: BrainLayout, a: number, b: number): Float32Array {
  let cache = axonCache.get(layout);
  if (!cache) axonCache.set(layout, (cache = new Map()));
  const n = layout.positions.length / 3;
  const key = a * n + b;
  const hit = cache.get(key);
  if (hit) return hit;
  const back = cache.get(b * n + a);
  let pts: Float32Array;
  if (back) {
    // The same axon, walked the other way.
    const m = back.length / 3;
    pts = new Float32Array(back.length);
    for (let j = 0; j < m; j++) pts.set(back.subarray((m - 1 - j) * 3, (m - j) * 3), j * 3);
  } else pts = axonPoints(layout, a, b, axonSteps(layout.linkPairs.length / 2));
  cache.set(key, pts);
  return pts;
}

/** Calls emit once per segment of the axon from note a to note b (the same shape as eachBrainSegment). */
export function eachAxonSegment(layout: BrainLayout, a: number, b: number, emit: (p: number[], q: number[]) => void): void {
  const pts = axon(layout, a, b);
  const m = pts.length / 3;
  let prev = [pts[0], pts[1], pts[2]];
  for (let j = 1; j < m; j++) {
    const next = [pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2]];
    emit(prev, next);
    prev = next;
  }
}

/** Every link as an axon, in one buffer of line segments (the same layout as buildBrainLinks). */
export function buildAxons(layout: BrainLayout, folders: string[]): LinkBuffers {
  const pairs = layout.linkPairs;
  const count = pairs.length / 2;
  // Up to a few hundred links each keeps its full alpha; a dense vault's axons are quieter, so they
  // stay nerves among the tracts and do not turn into a web.
  const density = Math.min(1, Math.max(0.35, Math.sqrt(600 / Math.max(1, count))));
  const steps = axonSteps(count);
  const degree = new Int32Array(layout.positions.length / 3);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;
  const out: LinkBuffers = { position: new Float32Array(count * steps * 2 * 3), alpha: new Float32Array(count * steps * 2), ranges: [] };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const kind = layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1;
    // A hub's axons share their way out of it: each is a little quieter, so they read as a bundle, not a rope.
    const hub = Math.min(1, Math.max(0.5, Math.sqrt(8 / Math.max(degree[a], degree[b]))));
    const rest = AXON_ALPHA[kind] * density * hub;
    const start = v;
    eachAxonSegment(layout, a, b, (p, q) => {
      out.position.set(p, v * 3);
      out.alpha[v++] = rest;
      out.position.set(q, v * 3);
      out.alpha[v++] = rest;
    });
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}
