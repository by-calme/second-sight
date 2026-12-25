// The cortex: a fixed cloud of tiny white dots over the brain's surface, built once per vault
// seed from the shape in brain.ts, and drawn in one call. It does not depend on the notes.
//
// The folds are the zero-level set of a domain-warped 3D noise field: where the noise is near
// zero the surface is pushed in (a sulcus) and the dots thin out, so the gyri read as meandering,
// connected crests of denser, brighter dots between thin dark grooves. The cerebellum has fine
// parallel folia instead. Each dot keeps the normal of the folded surface, for the shader's light.
//
// No value imports (the Node tests load this file directly): the field comes in as an argument.
import type { BrainField } from "./brain";

export const CORTEX_POINTS = 120_000;

export interface CortexCloud {
  count: number;
  /** Model units (see BrainField). */
  positions: Float32Array;
  /** Normal of the folded surface, for the light: -127..127 per component. */
  normals: Int8Array;
  /** Normal of the smooth surface, for fading the far side. */
  base: Int8Array;
  /** Resting brightness of each dot, 0..1, before the light: darker in grooves and fissures. */
  tone: Float32Array;
  /** How long the build took, ms. */
  ms: number;
}

/* ------------------------------------------------------------------- noise */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRADIENTS = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1];

/**
 * Seeded 3D gradient noise (improved Perlin), about -1..1, with its gradient: the function
 * returns the value and writes d/dx, d/dy, d/dz into `grad`.
 */
function gradientNoise(seed: number): (x: number, y: number, z: number, grad: Float64Array) => number {
  const rnd = mulberry32(seed);
  const perm = new Uint8Array(512);
  const base = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = base[i & 255];
  const G = Int8Array.from(GRADIENTS);
  return (x, y, z, grad) => {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const X = fx & 255;
    const Y = fy & 255;
    const Z = fz & 255;
    x -= fx;
    y -= fy;
    z -= fz;
    const u = x * x * x * (x * (x * 6 - 15) + 10);
    const v = y * y * y * (y * (y * 6 - 15) + 10);
    const w = z * z * z * (z * (z * 6 - 15) + 10);
    const du = 30 * x * x * (x * (x - 2) + 1);
    const dv = 30 * y * y * (y * (y - 2) + 1);
    const dw = 30 * z * z * (z * (z - 2) + 1);
    const A = perm[X] + Y;
    const B = perm[X + 1] + Y;
    const ha = (perm[perm[A] + Z] & 15) * 3;
    const hb = (perm[perm[B] + Z] & 15) * 3;
    const hc = (perm[perm[A + 1] + Z] & 15) * 3;
    const hd = (perm[perm[B + 1] + Z] & 15) * 3;
    const he = (perm[perm[A] + Z + 1] & 15) * 3;
    const hf = (perm[perm[B] + Z + 1] & 15) * 3;
    const hg = (perm[perm[A + 1] + Z + 1] & 15) * 3;
    const hh = (perm[perm[B + 1] + Z + 1] & 15) * 3;
    const va = G[ha] * x + G[ha + 1] * y + G[ha + 2] * z;
    const vb = G[hb] * (x - 1) + G[hb + 1] * y + G[hb + 2] * z;
    const vc = G[hc] * x + G[hc + 1] * (y - 1) + G[hc + 2] * z;
    const vd = G[hd] * (x - 1) + G[hd + 1] * (y - 1) + G[hd + 2] * z;
    const ve = G[he] * x + G[he + 1] * y + G[he + 2] * (z - 1);
    const vf = G[hf] * (x - 1) + G[hf + 1] * y + G[hf + 2] * (z - 1);
    const vg = G[hg] * x + G[hg + 1] * (y - 1) + G[hg + 2] * (z - 1);
    const vh = G[hh] * (x - 1) + G[hh + 1] * (y - 1) + G[hh + 2] * (z - 1);
    const k1 = vb - va;
    const k2 = vc - va;
    const k3 = ve - va;
    const k4 = va - vb - vc + vd;
    const k5 = va - vc - ve + vg;
    const k6 = va - vb - ve + vf;
    const k7 = -va + vb + vc - vd + ve - vf - vg + vh;
    for (let c = 0; c < 3; c++) {
      const ga = G[ha + c];
      const gb = G[hb + c];
      const gc = G[hc + c];
      const gd = G[hd + c];
      const ge = G[he + c];
      const gf = G[hf + c];
      const gg = G[hg + c];
      const gh = G[hh + c];
      grad[c] =
        ga +
        u * (gb - ga) +
        v * (gc - ga) +
        w * (ge - ga) +
        u * v * (ga - gb - gc + gd) +
        v * w * (ga - gc - ge + gg) +
        w * u * (ga - gb - ge + gf) +
        u * v * w * (-ga + gb + gc - gd + ge - gf - gg + gh);
    }
    grad[0] += du * (k1 + v * k4 + w * k6 + v * w * k7);
    grad[1] += dv * (k2 + w * k5 + u * k4 + w * u * k7);
    grad[2] += dw * (k3 + u * k6 + v * k5 + u * v * k7);
    return va + u * k1 + v * k2 + w * k3 + u * v * k4 + v * w * k5 + w * u * k6 + u * v * w * k7;
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ cortex */

// Tuned against the reference by eye; see the design-brain2 report.
const GYRUS_FREQ = 9.5; // noise cycles per brain length: about 30 gyri on a hemisphere's side
const WARP_FREQ = 2.4;
const WARP = 1.45; // in noise cycles: how far the domain is pushed round
const STRETCH = 0.72; // the folds run a little longer front to back than up and down
const FINE = 0.18; // a finer octave, for branching
const SULCUS = 0.15; // |n| below this is groove: the dots thin out
const GYRUS = 0.5; // |n| over which the surface rounds up from the groove to the crest
const SULCUS_DEPTH = 0.016; // model units
const FOLIA = 50; // folia per unit of distance from the cerebellum's folia centre
const FOLIA_WIDTH = 0.3; // of a folium's period: groove
const FOLIA_DEPTH = 0.006;
const DOTS = 3; // dots spread round each exact surface sample

let cache: { seed: number; count: number; cloud: CortexCloud } | null = null;

/**
 * The cortex cloud for a vault: count dots, the same for the same seed. Cached per seed.
 *
 * Exact surface samples come from the field, two at a time (the base shape is mirror-symmetric,
 * so each sample also gives its mirror image; the folds are not mirrored). The fold field and its
 * gradient are taken once per sample; each sample then spreads DOTS dots over its tangent plane,
 * the fold value carried to each by the gradient. That keeps the build under 200 ms.
 */
export function buildCortex(field: BrainField, seed: number, count = CORTEX_POINTS): CortexCloud {
  if (cache && cache.seed === seed && cache.count === count) return cache.cloud;
  const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const t0 = now();
  const rnd = mulberry32((seed ^ 0x5bd1e995) >>> 0);
  const noise = gradientNoise(field.noiseSeed);
  const wx = gradientNoise(field.noiseSeed + 1);
  const wy = gradientNoise(field.noiseSeed + 2);
  const wz = gradientNoise(field.noiseSeed + 3);
  const fine = gradientNoise(field.noiseSeed + 4);
  const g0 = new Float64Array(3);
  const g1 = new Float64Array(3);
  const g2 = new Float64Array(3);
  const g3 = new Float64Array(3);
  const g4 = new Float64Array(3);

  /** The fold field at p: its zero set is the sulci. Writes its gradient (model units) into grad. */
  const folds = (x: number, y: number, z: number, grad: Float64Array): number => {
    const a = WARP_FREQ;
    const ax = wx(x * a, y * a, z * a, g1);
    const ay = wy(x * a + 5.2, y * a + 1.3, z * a, g2);
    const az = wz(x * a, y * a + 7.7, z * a + 3.1, g3);
    const qx = x * GYRUS_FREQ + WARP * ax;
    const qy = y * GYRUS_FREQ + WARP * ay;
    const qz = z * GYRUS_FREQ * STRETCH + WARP * az;
    const n = noise(qx, qy, qz, g0) + FINE * fine(qx * 2.1, qy * 2.1, qz * 2.1, g4);
    // d n / d q, then through the warp: dq_i/dp_j = f d_ij + WARP a dw_i/dp_j.
    const nx = g0[0] + FINE * 2.1 * g4[0];
    const ny = g0[1] + FINE * 2.1 * g4[1];
    const nz = g0[2] + FINE * 2.1 * g4[2];
    const k = WARP * a;
    for (let j = 0; j < 3; j++) grad[j] = GYRUS_FREQ * (j === 0 ? nx : j === 1 ? ny : nz * STRETCH) + k * (nx * g1[j] + ny * g2[j] + nz * g3[j]);
    return n;
  };
  const fcx = field.folia[0];
  const fcy = field.folia[1];
  const fcz = field.folia[2];
  /** The folia phase on the cerebellum: shells round the folia centre, a little wavy. */
  const folia = (x: number, y: number, z: number, grad: Float64Array): number => {
    const dx = x - fcx;
    const dy = y - fcy;
    const dz = z - fcz;
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const wave = 0.35 * fine(x * 14, y * 14, z * 14, g4);
    for (let j = 0; j < 3; j++) grad[j] = (FOLIA * (j === 0 ? dx : j === 1 ? dy : dz)) / r + 0.35 * 14 * g4[j];
    return r * FOLIA + wave;
  };

  const positions = new Float32Array(count * 3);
  const normals = new Int8Array(count * 3);
  const base = new Int8Array(count * 3);
  const tone = new Float32Array(count);
  const out = new Float64Array(6);
  const grad = new Float64Array(3);
  // Spread radius: about the spacing of the exact samples.
  const spread = Math.sqrt(field.area / (count / (DOTS * 0.8))) * 1.15;
  let kept = 0;
  let guard = 0;

  /** Spread dots round one exact surface sample. */
  const emit = (x: number, y: number, z: number, nx: number, ny: number, nz: number): void => {
    const part = field.part(x, y, z);
    // Creases where two parts meet (the gap over the cerebellum, the lateral fissure) are dark.
    const crease = 0.12 + 0.88 * smooth(0.004, 0.06, field.crease());
    const carve = field.carve(x, y, z);
    const calm = field.calm();
    let value = part === 2 ? folia(x, y, z, grad) : part === 3 ? 0 : folds(x, y, z, grad);
    if (calm > 0.01 && part < 2) {
      // Beside the lateral fissure and the central sulcus: no small folds, a long gyrus each side.
      const lift = 1 - 0.85 * calm;
      value = value < 0 ? value * lift - 0.45 * calm : value * lift + 0.45 * calm;
      for (let j = 0; j < 3; j++) grad[j] *= lift;
    }
    // Tangent frame.
    let t1x = -nz;
    let t1y = 0;
    let t1z = nx;
    if (t1x * t1x + t1z * t1z < 0.04) {
      t1x = 0;
      t1y = nz;
      t1z = -ny;
    }
    const tl = Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z);
    t1x /= tl;
    t1y /= tl;
    t1z /= tl;
    const t2x = ny * t1z - nz * t1y;
    const t2y = nz * t1x - nx * t1z;
    const t2z = nx * t1y - ny * t1x;
    // The fold gradient along the surface.
    const gn = grad[0] * nx + grad[1] * ny + grad[2] * nz;
    const gx = grad[0] - gn * nx;
    const gy = grad[1] - gn * ny;
    const gz = grad[2] - gn * nz;
    // Grooves near a carved fissure follow its walls: there each dot is put back on the surface.
    const steep = carve > 0.02;
    // The cerebellum is denser, so its folia read; the brainstem sparser.
    const dots = part === 2 ? DOTS + 2 : DOTS;
    for (let k = 0; k < dots && kept < count; k++) {
      // A uniform point in the disc round the sample.
      const rr = spread * Math.sqrt(rnd());
      const th = rnd() * 2 * Math.PI;
      const a = rr * Math.cos(th);
      const b = rr * Math.sin(th);
      let px = x + t1x * a + t2x * b;
      let py = y + t1y * a + t2y * b;
      let pz = z + t1z * a + t2z * b;
      if (steep) {
        const d = field.sdf(px, py, pz);
        px -= nx * d;
        py -= ny * d;
        pz -= nz * d;
      }
      const v = value + gx * (px - x) + gy * (py - y) + gz * (pz - z);
      // m: distance from the groove in fold units; g: 1 in the groove (thinned, darker);
      // h: how far the surface is pushed in, rounded across the whole gyrus; dh: its slope against v.
      let m = 0;
      let sign = 1;
      let groove = SULCUS;
      let round = GYRUS;
      let depth = 0;
      if (part === 2) {
        const f = v - Math.floor(v);
        m = f < 0.5 ? f : 1 - f;
        sign = f < 0.5 ? 1 : -1;
        groove = FOLIA_WIDTH;
        round = 0.5;
        depth = FOLIA_DEPTH;
      } else if (part !== 3) {
        m = Math.abs(v);
        sign = v < 0 ? -1 : 1;
        depth = SULCUS_DEPTH;
      }
      const tg = Math.min(1, m / groove);
      const g = part === 3 ? 0 : 1 - tg * tg * (3 - 2 * tg);
      const tr = Math.min(1, m / round);
      const h = depth * (1 - tr * tr * (3 - 2 * tr));
      const dh = m < round ? (-depth * 6 * tr * (1 - tr) * sign) / round : 0;
      // Thin the dots out in the grooves.
      const keep = part === 3 ? 0.3 : part === 2 ? 0.08 + 0.92 * (1 - g) : 0.05 + 0.95 * (1 - g) * (1 - g);
      if (rnd() > keep) continue;
      // Tilt the normal by the slope of the push.
      let fx = nx;
      let fy = ny;
      let fz = nz;
      if (depth > 0) {
        fx = nx + dh * gx;
        fy = ny + dh * gy;
        fz = nz + dh * gz;
        const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
        fx /= fl;
        fy /= fl;
        fz /= fl;
      }
      const crest = 1 - (1 - tr) * (1 - tr);
      const shade = Math.min(1, (part === 3 ? 0.55 : (0.45 + 0.55 * crest) * (1 - 0.8 * carve)) * crease * (part === 2 ? 1.15 : 1));
      const i = kept++;
      positions[i * 3] = px - nx * h;
      positions[i * 3 + 1] = py - ny * h;
      positions[i * 3 + 2] = pz - nz * h;
      normals[i * 3] = Math.round(fx * 127);
      normals[i * 3 + 1] = Math.round(fy * 127);
      normals[i * 3 + 2] = Math.round(fz * 127);
      base[i * 3] = Math.round(nx * 127);
      base[i * 3 + 1] = Math.round(ny * 127);
      base[i * 3 + 2] = Math.round(nz * 127);
      tone[i] = shade;
    }
  };

  while (kept < count && guard++ < count * 20) {
    if (!field.sample(rnd, out)) continue;
    emit(out[0], out[1], out[2], out[3], out[4], out[5]);
    emit(-out[0], out[1], out[2], -out[3], out[4], out[5]);
  }
  const cloud: CortexCloud = { count: kept, positions, normals, base, tone, ms: now() - t0 };
  cache = { seed, count, cloud };
  return cloud;
}
