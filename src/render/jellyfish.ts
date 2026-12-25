// The Medusa design's pure maths: a moon-jelly drawn in hairlines. The bell (a dome with radial canals, rings, a
// bright rim, gonad loops), four frilly oral arms, a fringe of marginal tentacles, 36 long trailing tentacles,
// the pulse that drives them, the layout of notes on the bell, arms and tentacles, and the links. No three.js and
// no DOM here, so the tests run it in plain node.
//
// World units: the bell is R = 100 across the rim (radius) and H = 62 tall; +Y is up and the rim ring lies in the
// plane y = 0 (the origin is the middle of the rim). Every moving part is a function of ONE clock T (seconds of
// motion) and the hover value hv: the vertex shader runs the same functions (jellyfish-shaders.ts builds its GLSL
// from the constants here), and the CPU twins below place notes for pick() and project().
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const DEG = Math.PI / 180;
export const TAU = 2 * Math.PI;
const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const JELLY_RADIUS = 780;
/** Notes float this far outside the bell. */
export const NOTE_LIFT = 0.9;

/** Every number the CPU twins and the shaders share. */
export const JF = {
  R: 100,
  H: 68,
  /** The pulse: seconds. Contracts fast, relaxes slowly. */
  PERIOD: 1.6,
  CONTRACT: 0.5,
  RELAX: 1.1,
  /** How far the rim draws in (fraction of its radius) and how much taller the bell gets at full contraction. */
  RAD: 0.32,
  LIFT: 0.2,
  /** The contraction reaches the bell's apex this long after its rim (seconds). */
  BELL_LAG: 0.05,
  /** The thrust: each pulse lifts the whole animal this far (world units), over UP seconds, and it sinks back after. */
  RISE: 26,
  UP: 0.6,
  /** Speed of the contraction wave down a tentacle, an oral arm and a marginal tentacle (units a second). */
  TENT_VW: 300,
  ARM_VW: 380,
  /** Seconds of one ripple along the arms and tentacles. */
  RIPPLE: 1.15,
  /** Hover: deeper pulse, spread, livelier ripple. */
  AMP_HV: 0.15,
  SPREAD_HV: 0.14,
  RIP_HV: 0.5,
  /** The slow yaw drift: degrees either way, seconds a full cycle. */
  YAW: 20,
  YAW_PERIOD: 44,
  /** The still pose (Off): mid-relax. */
  REST: 1.05,
  /** The current: seconds of the slow sways. */
  SWAY_X: 19,
  SWAY_Z: 27,
} as const;

/* ------------------------------------------------------------------------ the pulse */

/** 0 relaxed, 1 fully contracted: quick eased contraction (0.5 s), slow eased relaxation (1.1 s). Periodic in T. */
export function pulse(T: number): number {
  const ph = mod(T, JF.PERIOD);
  if (ph < JF.CONTRACT) {
    const x = ph / JF.CONTRACT;
    return x * x * (3 - 2 * x);
  }
  const y = (ph - JF.CONTRACT) / JF.RELAX;
  return 1 - y * y * (3 - 2 * y);
}

/** 0..1 over a cycle: up fast with the contraction, then a slow sink back to where it started. */
export function thrust(T: number): number {
  const ph = mod(T, JF.PERIOD);
  if (ph < JF.UP) {
    const x = ph / JF.UP;
    return x * x * (3 - 2 * x);
  }
  const y = (ph - JF.UP) / (JF.PERIOD - JF.UP);
  return 1 - y * y * (3 - 2 * y);
}

/** The slow wander that keeps the animal drifting in the water (units). */
export const wander = (T: number): number => 14 * Math.sin((TAU * T) / 17.3) + 7 * Math.sin((TAU * T) / 7.9 + 1.3);

/** The whole animal's height at clock T: a rise with every pulse, a sink between, a slow wander. */
export const elevation = (T: number): number => JF.RISE * (thrust(T) - 0.4) + wander(T);

/** The yaw drift (radians), about the vertical axis, from the clock. */
export const yawAt = (T: number, phase = 0): number => JF.YAW * DEG * Math.sin((TAU * T) / JF.YAW_PERIOD + phase);

/* ------------------------------------------------------------------------ the bell */

/** The outward unit normal of the bell's dome at (t, phi) at rest. */
export function bellNormal(t: number, phi: number, out: number[] = [0, 0, 0]): number[] {
  const th = (t * Math.PI) / 2;
  const s = Math.sin(th);
  const nx = (s * Math.cos(phi)) / JF.R;
  const ny = Math.cos(th) / JF.H;
  const nz = (s * Math.sin(phi)) / JF.R;
  const l = Math.hypot(nx, ny, nz) || 1;
  out[0] = nx / l;
  out[1] = ny / l;
  out[2] = nz / l;
  return out;
}

/**
 * A point of the bell. t runs 0 at the apex to 1 at the rim, phi is the angle about the axis (x = cos, z = sin),
 * inset is the distance along the outward normal (negative inside). The rim draws in and the dome grows taller as
 * the pulse k rises; the apex follows the rim by BELL_LAG.
 */
export function bellPoint(t: number, phi: number, inset: number, T: number, hv = 0, out: number[] = [0, 0, 0], rest = false): number[] {
  const th = (t * Math.PI) / 2;
  const s = Math.sin(th);
  const c = Math.cos(th);
  const nx = (s * Math.cos(phi)) / JF.R;
  const ny = c / JF.H;
  const nz = (s * Math.sin(phi)) / JF.R;
  const l = Math.hypot(nx, ny, nz) || 1;
  const k = rest ? 0 : pulse(T - JF.BELL_LAG * (1 - t)) * (1 + JF.AMP_HV * hv);
  const w = smoothstep(0.08, 1, t);
  const sr = 1 - JF.RAD * k * w;
  out[0] = (JF.R * s * Math.cos(phi) + (nx / l) * inset) * sr;
  out[1] = (JF.H * c + (ny / l) * inset) * (1 + JF.LIFT * k) + (rest ? 0 : elevation(T));
  out[2] = (JF.R * s * Math.sin(phi) + (nz / l) * inset) * sr;
  return out;
}

/* ------------------------------------------------------- arms, tentacles (the hanging parts) */

/** A vertex of anything that hangs from the bell. Its rest shape is q; the rest is how it moves. */
export interface HangRec {
  /** Rest position (a hanging part's own shape, in the bell's frame). */
  q: Vec3;
  /** Seconds the contraction wave takes to reach this vertex. */
  lag: number;
  /** Amplitude of the travelling ripple, and of the slow sway (units). */
  rip: number;
  sway: number;
  phase: number;
  /** The ripple's direction in the horizontal plane. */
  dx: number;
  dz: number;
  /** How far the contraction draws this vertex inward (1 at the rim, less down the tentacle). */
  gather: number;
  /** 0 at the root, 1 at the tip. */
  grow: number;
}

/** A hanging vertex at clock T and hover hv. */
export function hangPoint(r: HangRec, T: number, hv = 0, out: number[] = [0, 0, 0], rest = false): number[] {
  if (rest) {
    out[0] = r.q[0];
    out[1] = r.q[1];
    out[2] = r.q[2];
    return out;
  }
  const tl = T - r.lag;
  const k = pulse(tl) * (1 + JF.AMP_HV * hv);
  const sr = (1 - JF.RAD * k * r.gather) * (1 + JF.SPREAD_HV * hv * r.grow);
  const wave = Math.sin((TAU * tl) / JF.RIPPLE + r.phase) * r.rip * (0.5 + 0.5 * k) * (1 + JF.RIP_HV * hv);
  const tc = T - r.lag * 1.3;
  const sx = r.sway * Math.sin((TAU * tc) / JF.SWAY_X + r.phase * 1.7);
  const sz = r.sway * 0.7 * Math.sin((TAU * tc) / JF.SWAY_Z + r.phase * 2.3 + 1);
  out[0] = r.q[0] * sr + wave * r.dx + sx;
  out[1] = r.q[1] + Math.max(r.q[1], 0) * JF.LIFT * k + elevation(tl);
  out[2] = r.q[2] * sr + wave * r.dz + sz;
  return out;
}

export const TENTACLES = 40;
export const ARMS = 4;
export const FRINGE = 240;
const ARM_TOP = 0.62 * JF.H;

export interface TentacleSpec {
  phi: number;
  len: number;
  phase: number;
  psi: number;
  bright: number;
}

/** The long tentacles: 36 round the rim, 3 to 4 bell-heights long. */
export function buildTentacles(seed: number): TentacleSpec[] {
  const rnd = streamFor(seed, "jelly:tentacles");
  const out: TentacleSpec[] = [];
  for (let k = 0; k < TENTACLES; k++) {
    const phi = (TAU * (k + (rnd() - 0.5) * 0.5)) / TENTACLES;
    out.push({ phi, len: JF.H * (3 + rnd()), phase: phi + (rnd() - 0.5) * 1.2, psi: phi + Math.PI / 2 + (rnd() - 0.5) * 0.8, bright: 0.8 + 0.4 * rnd() });
  }
  return out;
}

/** A point of a tentacle s units down it. strand -1, 0, 1: the two intertwined hairlines, or the middle. */
export function tentacleRec(spec: TentacleSpec, s: number, strand = 0): HangRec {
  const f = clamp(s / spec.len, 0, 1);
  const r = JF.R * (1 - 0.34 * (1 - Math.exp(-s / 85)));
  const phi = spec.phi + 0.3 * f;
  const a = (TAU * s) / 34 + strand * Math.PI * 0.5 + spec.phase;
  const dr = 1.2 * Math.abs(strand) * Math.sin(a);
  const dt = 1.2 * Math.abs(strand) * Math.cos(a);
  const c = Math.cos(phi);
  const sn = Math.sin(phi);
  return {
    q: [(r + dr) * c - dt * sn, -s * 0.985, (r + dr) * sn + dt * c],
    lag: s / JF.TENT_VW,
    rip: 9 * f ** 1.2,
    sway: 15 * f ** 1.6,
    phase: spec.phase,
    dx: Math.cos(spec.psi),
    dz: Math.sin(spec.psi),
    gather: 1 - 0.4 * smoothstep(0, 120, s),
    grow: f ** 1.1,
  };
}

export interface FringeSpec {
  phi: number;
  len: number;
  phase: number;
}

/** The marginal fringe: short tentacles all round the rim. */
export function buildFringe(seed: number): FringeSpec[] {
  const rnd = streamFor(seed, "jelly:fringe");
  const out: FringeSpec[] = [];
  for (let j = 0; j < FRINGE; j++) out.push({ phi: (TAU * (j + (rnd() - 0.5) * 0.6)) / FRINGE, len: 9 + 8 * rnd(), phase: rnd() * TAU });
  return out;
}

export function fringeRec(spec: FringeSpec, s: number): HangRec {
  const f = clamp(s / spec.len, 0, 1);
  const r = JF.R * (1 + 0.0016 * s);
  return {
    q: [r * Math.cos(spec.phi), -s, r * Math.sin(spec.phi)],
    lag: s / JF.TENT_VW,
    rip: 0.7 * f,
    sway: 0.9 * f,
    phase: spec.phase,
    dx: -Math.sin(spec.phi),
    dz: Math.cos(spec.phi),
    gather: 1,
    grow: f,
  };
}

export interface ArmSpec {
  psi: number;
  len: number;
  phase: number;
  twist: number;
}

/** The four oral arms: hanging from the middle of the subumbrella, perradial. */
export function buildArms(seed: number): ArmSpec[] {
  const rnd = streamFor(seed, "jelly:arms");
  const base = (rnd() - 0.5) * 0.5;
  const out: ArmSpec[] = [];
  for (let a = 0; a < ARMS; a++) out.push({ psi: base + (a * Math.PI) / 2, len: JF.H * (2.2 + 0.25 * rnd()), phase: rnd() * TAU, twist: 0.9 + 0.5 * rnd() });
  return out;
}

/** The ribbon's width (units) s units down an arm of length len. */
export const armWidth = (f: number): number => 6 + 19 * Math.sin(Math.PI * clamp(f, 0, 1) ** 0.7) + 3 * f;

/** A point of an oral arm: s down its length, u across its ribbon (-1 to 1). The edges are the frilliest. */
export function armRec(spec: ArmSpec, s: number, u: number): HangRec {
  const f = clamp(s / spec.len, 0, 1);
  const rho = 7 + 24 * f ** 0.85 * (1 - 0.3 * f);
  const beta = spec.psi + Math.PI / 2 + spec.twist * f;
  const w = armWidth(f);
  const cp = Math.cos(spec.psi);
  const sp = Math.sin(spec.psi);
  const amp = (1.2 + 6.5 * f) * (0.2 + 0.8 * Math.abs(u) ** 1.4);
  const ruffle = amp * Math.sin((TAU * s) / 13 + 3.1 * u + spec.phase);
  const wig = 0.3 * amp * Math.sin((TAU * s) / 9 + 5 * u + spec.phase * 0.7);
  return {
    q: [rho * cp + 0.5 * w * u * Math.cos(beta) + ruffle * cp, ARM_TOP - s + wig, rho * sp + 0.5 * w * u * Math.sin(beta) + ruffle * sp],
    lag: s / JF.ARM_VW,
    rip: 4 * f ** 1.1,
    sway: 9 * f ** 1.5,
    phase: spec.phase,
    dx: Math.cos(beta),
    dz: Math.sin(beta),
    gather: 1 - 0.3 * smoothstep(0, 90, s),
    grow: f,
  };
}

/* ------------------------------------------------------------------ the line buffers */

/**
 * The shaders take every moving vertex as three vec4s: A = (kind, ...), B, C.
 *   bell    A = (0, t, phi, inset), B = C = 0
 *   hanging A = (1, qx, qy, qz), B = (lag, rip, sway, phase), C = (dx, dz, gather, grow)
 * style = (fade mode, coordinate): fade 0 none, 1 the bell's outside (the far side is faint), 2 inside (the far
 * half is fainter); the coordinate lets a brightness wave run along the line.
 */
export interface LineSet {
  A: number[];
  B: number[];
  C: number[];
  alpha: number[];
  style: number[];
  index: number[];
}
export const newLineSet = (): LineSet => ({ A: [], B: [], C: [], alpha: [], style: [], index: [] });

function pushBell(set: LineSet, t: number, phi: number, inset: number, alpha: number, fade: number, coord: number): number {
  set.A.push(0, t, phi, inset);
  set.B.push(0, 0, 0, 0);
  set.C.push(0, 0, 0, 0);
  set.alpha.push(alpha);
  set.style.push(fade, coord);
  return set.alpha.length - 1;
}

export function packHang(r: HangRec): { A: number[]; B: number[]; C: number[] } {
  return { A: [1, r.q[0], r.q[1], r.q[2]], B: [r.lag, r.rip, r.sway, r.phase], C: [r.dx, r.dz, r.gather, r.grow] };
}

function pushHang(set: LineSet, r: HangRec, alpha: number, fade: number, coord: number): number {
  const p = packHang(r);
  set.A.push(...p.A);
  set.B.push(...p.B);
  set.C.push(...p.C);
  set.alpha.push(alpha);
  set.style.push(fade, coord);
  return set.alpha.length - 1;
}

const link = (set: LineSet, first: number, last: number): void => {
  for (let v = first; v < last; v++) set.index.push(v, v + 1);
};

/** A strand on the bell: n segments, param u from 0 to 1. */
function bellStrand(set: LineSet, n: number, at: (u: number) => [number, number, number], alpha: (u: number) => number, fade: number, coord: (u: number) => number): void {
  let first = -1;
  let last = -1;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const [t, phi, inset] = at(u);
    last = pushBell(set, t, phi, inset, alpha(u), fade, coord(u));
    if (first < 0) first = last;
  }
  link(set, first, last);
}

/** The leaves (the four gonad loops sit between the arms) and the shape of one. */
export const LEAF = { t: 0.4, dt: 0.17, dphi: 0.46, inset: -6 };
export const leafPhi = (arms: readonly ArmSpec[], k: number): number => arms[k % arms.length].psi + Math.PI / 4;

/**
 * The bell: radial canals that branch toward the rim, faint latitude rings, the bright rim (a lip, its ring canal),
 * the subumbrella with its canals and muscle ring, the four-leaf gonad loops, and the rim of the manubrium.
 */
export function buildBell(seed: number, arms: readonly ArmSpec[] = buildArms(seed)): LineSet {
  const set = newLineSet();
  const rnd = streamFor(seed, "jelly:bell");
  const flow = (u: number): number => u;
  // Radial canals on the outside: every 8th reaches the apex, the finer ones begin farther out.
  const NM = 160;
  for (let m = 0; m < NM; m++) {
    const level = m % 8 === 0 ? 0 : m % 4 === 0 ? 1 : m % 2 === 0 ? 2 : 3;
    const t0 = [0.03, 0.15, 0.34, 0.52][level];
    const base = [0.52, 0.44, 0.36, 0.28][level];
    const phi = (TAU * m) / NM + (rnd() - 0.5) * 0.01;
    const n = Math.max(8, Math.round((0.985 - t0) * 70));
    bellStrand(set, n, (u) => [t0 + (0.985 - t0) * u, phi, 0.3], (u) => base * (0.7 + 0.3 * smoothstep(0, 0.35, u)) * (1 - 0.18 * smoothstep(0.9, 1, u)), 1, (u) => t0 + (0.985 - t0) * flow(u));
  }
  // Rings of latitude: faint structure.
  const NR = 38;
  for (let j = 0; j < NR; j++) {
    const t = 0.1 + (0.86 * j) / (NR - 1);
    bellStrand(set, 288, (u) => [t + 0.008 * Math.sin(TAU * 36 * u + 3 * j), TAU * u, 0.3], () => 0.13 + 0.07 * smoothstep(0.3, 0.95, t), 1, (u) => u * 0.6 + t);
  }
  // The rim: the lip (the bell's brightest line), a line just inside it, and the ring canal.
  bellStrand(set, 220, (u) => [1, TAU * u, 0.4], () => 0.98, 1, (u) => u);
  bellStrand(set, 220, (u) => [0.972, TAU * u, 0.2], () => 0.72, 1, (u) => u);
  bellStrand(set, 220, (u) => [0.93, TAU * u, -1.5], () => 0.52, 1, (u) => u);
  // Inside (the subumbrella): canals, a muscle ring and thin rings.
  const NS = 64;
  for (let m = 0; m < NS; m++) {
    const phi = (TAU * (m + 0.5)) / NS;
    const t0 = m % 2 === 0 ? 0.1 : 0.3;
    bellStrand(set, Math.round((0.93 - t0) * 60), (u) => [t0 + (0.93 - t0) * u, phi, -5], (u) => 0.3 * (0.6 + 0.4 * smoothstep(0, 0.4, u)), 2, (u) => u);
  }
  for (const [t, a] of [[0.24, 0.1], [0.4, 0.1], [0.56, 0.12], [0.7, 0.14], [0.82, 0.34]] as const) bellStrand(set, 128, (u) => [t, TAU * u, -5], () => a, 2, (u) => u);
  bellStrand(set, 64, (u) => [0.075, TAU * u, -6], () => 0.4, 2, (u) => u);
  // The four-leaf gonad loops: nested horseshoes, open toward the middle.
  for (let k = 0; k < 4; k++) {
    const phi0 = leafPhi(arms, k);
    for (let m = 0; m < 6; m++) {
      const scale = 1 - m * 0.15;
      const a0 = -Math.PI / 2 + 0.55;
      const a1 = (3 * Math.PI) / 2 - 0.55;
      bellStrand(
        set,
        56,
        (u) => {
          const ang = a0 + (a1 - a0) * u;
          return [LEAF.t + LEAF.dt * scale * Math.sin(ang) * (1 + 0.1 * Math.sin(9 * ang + m)), phi0 + LEAF.dphi * scale * Math.cos(ang) * (1 + 0.1 * Math.sin(7 * ang + 2 * m)), LEAF.inset];
        },
        () => 0.44 - 0.03 * m,
        2,
        (u) => u,
      );
    }
  }
  return set;
}

/** The hanging parts: arms (strands across the ribbon, and cross-lines for the frill), tentacles, marginal fringe. */
export function buildHang(seed: number, arms: readonly ArmSpec[] = buildArms(seed)): LineSet {
  const set = newLineSet();
  const tentacles = buildTentacles(seed);
  // Long tentacles: two intertwined hairlines each, faint and graceful, brighter near the bell.
  for (const spec of tentacles) {
    const n = Math.round(spec.len / 2.2);
    for (const strand of [-1, 1]) {
      let first = -1;
      let last = -1;
      for (let i = 0; i <= n; i++) {
        const s = (spec.len * i) / n;
        const f = s / spec.len;
        last = pushHang(set, tentacleRec(spec, s, strand), spec.bright * 0.38 * (1 - 0.5 * f ** 1.3), 0, f);
        if (first < 0) first = last;
      }
      link(set, first, last);
    }
  }
  // Marginal fringe: bright, short.
  for (const spec of buildFringe(seed)) {
    let first = -1;
    let last = -1;
    for (let i = 0; i <= 4; i++) {
      const s = (spec.len * i) / 4;
      last = pushHang(set, fringeRec(spec, s), 0.55 * (1 - 0.45 * (s / spec.len)), 0, 0);
      if (first < 0) first = last;
    }
    link(set, first, last);
  }
  // Oral arms.
  const NU = 21;
  for (const spec of arms) {
    const n = 110;
    for (let j = 0; j < NU; j++) {
      const u = -1 + (2 * j) / (NU - 1);
      let first = -1;
      let last = -1;
      for (let i = 0; i <= n; i++) {
        const s = (spec.len * i) / n;
        const f = s / spec.len;
        last = pushHang(set, armRec(spec, s, u), (0.26 + 0.38 * Math.abs(u) ** 2) * (0.75 + 0.25 * f), 0, f);
        if (first < 0) first = last;
      }
      link(set, first, last);
    }
    // Cross-lines: the frill seen edge to edge.
    for (let c = 0; c < 46; c++) {
      const s = spec.len * (0.03 + (0.94 * c) / 45);
      let first = -1;
      let last = -1;
      for (let i = 0; i <= 10; i++) {
        last = pushHang(set, armRec(spec, s, -1 + (2 * i) / 10), 0.13, 0, s / spec.len);
        if (first < 0) first = last;
      }
      link(set, first, last);
    }
  }
  return set;
}

export interface MeshSet {
  A: number[];
  B: number[];
  C: number[];
  index: number[];
}

/** The oral arms as depth-only ribbons: opaque tissue that hides what is behind it. */
export function buildArmMesh(arms: readonly ArmSpec[]): MeshSet {
  const mesh: MeshSet = { A: [], B: [], C: [], index: [] };
  const NS = 72;
  const NU = 16;
  for (const spec of arms) {
    const base = mesh.A.length / 4;
    for (let i = 0; i <= NS; i++) {
      for (let j = 0; j <= NU; j++) {
        const p = packHang(armRec(spec, (spec.len * i) / NS, -1 + (2 * j) / NU));
        mesh.A.push(...p.A);
        mesh.B.push(...p.B);
        mesh.C.push(...p.C);
      }
    }
    for (let i = 0; i < NS; i++) {
      for (let j = 0; j < NU; j++) {
        const a = base + i * (NU + 1) + j;
        const b = a + 1;
        const c = a + NU + 1;
        mesh.index.push(a, b, c, b, c + 1, c);
      }
    }
  }
  return mesh;
}

/* ------------------------------------------------------------------------ marine snow */

export interface SnowSet {
  base: Float32Array; // 3
  vel: Float32Array; // 3 (units a second)
  size: Float32Array;
  alpha: Float32Array;
}
/** The box the snow lives in (x, y, z), centred on SNOW_CENTRE. */
export const SNOW_BOX: Vec3 = [1300, 900, 1000];
export const SNOW_CENTRE: Vec3 = [0, -70, 0];
export const SNOW_COUNT = 260;

export function buildSnow(seed: number): SnowSet {
  const rnd = streamFor(seed, "jelly:snow");
  const base = new Float32Array(SNOW_COUNT * 3);
  const vel = new Float32Array(SNOW_COUNT * 3);
  const size = new Float32Array(SNOW_COUNT);
  const alpha = new Float32Array(SNOW_COUNT);
  for (let i = 0; i < SNOW_COUNT; i++) {
    base.set([(rnd() - 0.5) * SNOW_BOX[0], (rnd() - 0.5) * SNOW_BOX[1], (rnd() - 0.5) * SNOW_BOX[2]], i * 3);
    vel.set([(rnd() - 0.5) * 5, -(2.5 + 4 * rnd()), (rnd() - 0.5) * 5], i * 3);
    size[i] = 1.1 + 1.5 * rnd() ** 2;
    alpha[i] = 0.14 + 0.36 * rnd();
  }
  return { base, vel, size, alpha };
}

/* ---------------------------------------------------------------------------- motion */

export const MOTION = {
  /** Eased speeds: to a hold, back from it, between levels. */
  easeHold: 14,
  easeResume: 3.4,
  easeLevel: 4.2,
  /** Pace while a note is read or the model is dragged: a slow-motion hold. */
  hold: 0.08,
  /** The hover value eases over about this long (seconds) and the latch holds this long (ms). */
  hoverEase: 0.2,
  hoverLatch: 250,
};

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/** Ease a value toward target with a time constant (frame-rate independent). */
export const easeToward = (value: number, target: number, dt: number, tau = MOTION.hoverEase): number => {
  const next = target + (value - target) * Math.exp(-dt / tau);
  return Math.abs(next - target) < 1e-3 ? target : next;
};

/* --------------------------------------------------------------------------- layout */

export interface JellyRegion extends Region {
  name: string;
  /** The sector of the bell (radians about the axis) this folder holds. */
  phi0: number;
  phi1: number;
  center: Vec3;
  normal: Vec3;
}

export interface JellyLayout extends Layout {
  regions: JellyRegion[];
  /** 0 bell, 1 tentacle, 2 oral arm, 3 gonad leaf (the core). */
  kind: Uint8Array;
  /** Each note's three vec4s (see LineSet), and the direction its ground faces (xyz) with a relaxed-visibility flag (w). */
  A: Float32Array;
  B: Float32Array;
  C: Float32Array;
  normals: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  arms: ArmSpec[];
  tentacles: TentacleSpec[];
  /** Where each anchor sits on the bell (t, phi, inset). */
  anchorAt: Vec3[];
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const angDist = (a: number, b: number): number => Math.abs(mod(a - b + Math.PI, TAU) - Math.PI);

/** The rest pose of a note: the animal at pulse 0, with no lift. */
export function restPoint(layout: Pick<JellyLayout, "A" | "B" | "C">, i: number, out: number[] = [0, 0, 0]): number[] {
  return notePoint(layout.A, layout.B, layout.C, i, 0, 0, out, true);
}

/** A note's position at clock T and hover hv (the CPU twin of the shader). */
export function notePoint(A: ArrayLike<number>, B: ArrayLike<number>, C: ArrayLike<number>, i: number, T: number, hv: number, out: number[] = [0, 0, 0], rest = false): number[] {
  const o = i * 4;
  if (A[o] < 0.5) return bellPoint(A[o + 1], A[o + 2], A[o + 3], T, hv, out, rest);
  return hangPoint({ q: [A[o + 1], A[o + 2], A[o + 3]], lag: B[o], rip: B[o + 1], sway: B[o + 2], phase: B[o + 3], dx: C[o], dz: C[o + 1], gather: C[o + 2], grow: C[o + 3] }, T, hv, out, rest);
}

export function computeJellyLayout(graph: GraphData, seed: number): JellyLayout {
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

  const arms = buildArms(seed);
  const tentacles = buildTentacles(seed);
  const positions = new Float32Array(n * 3);
  const A = new Float32Array(n * 4);
  const B = new Float32Array(n * 4);
  const C = new Float32Array(n * 4);
  const normals = new Float32Array(n * 4);
  const kind = new Uint8Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: JellyRegion[] = [];
  const anchors: RegionAnchor[] = [];
  const anchorAt: Vec3[] = [];

  const bellArea = 2 * Math.PI * JF.R * JF.R * 0.8;
  const spacing = n > 0 ? Math.sqrt(bellArea / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `jelly:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const setBell = (i: number, t: number, phi: number, inset: number, k: number, relaxed: number, facing = phi): void => {
    A.set([0, t, phi, inset], i * 4);
    const nrm = relaxed ? [Math.cos(facing), 0, Math.sin(facing)] : bellNormal(t, phi);
    normals.set([nrm[0], nrm[1], nrm[2], relaxed], i * 4);
    kind[i] = k;
  };
  const setHang = (i: number, rec: HangRec, k: number, facing: number): void => {
    const p = packHang(rec);
    A.set(p.A, i * 4);
    B.set(p.B, i * 4);
    C.set(p.C, i * 4);
    normals.set([Math.cos(facing), 0, Math.sin(facing), 1], i * 4);
    kind[i] = k;
  };

  // The core: a sunflower in the four gonad leaves, the best-linked notes in the middle of each.
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = Math.ceil(list.length / 4);
    const spin = streamFor(seed, "jelly:core")() * TAU;
    list.forEach((i, k) => {
      const leaf = k % 4;
      const idx = Math.floor(k / 4);
      const rho = 0.82 * Math.sqrt((idx + 0.5) / m);
      const th = spin + idx * GOLDEN;
      const phi0 = leafPhi(arms, leaf);
      setBell(i, LEAF.t + LEAF.dt * rho * Math.sin(th), phi0 + LEAF.dphi * rho * Math.cos(th), LEAF.inset, 3, 1, phi0);
    });
  }

  // Folders: sectors of the bell (and the arms and tentacles beneath), the biggest facing the viewer.
  const total = groups.reduce((s, g) => s + g.count, 0);
  const mean = groups.length ? total / groups.length : 0;
  const weights = groups.map((g) => g.count + 0.45 * mean);
  const W = weights.reduce((s, x) => s + x, 0) || 1;
  const front = Math.PI / 2 + (streamFor(seed, "jelly:front")() - 0.5) * 0.3;
  let cursor = groups.length ? front - (TAU * weights[0]) / W / 2 : 0;
  const slot = new Int32Array(TENTACLES);
  groups.forEach((group, g) => {
    const phi0 = cursor;
    const phi1 = cursor + (TAU * weights[g]) / W;
    cursor = phi1;
    const mid = (phi0 + phi1) / 2;
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `jelly-sector:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    const o3 = rnd();
    const nBell = Math.max(1, Math.ceil(0.42 * list.length));
    const nArm = Math.floor(0.12 * list.length);
    // The tentacles under this sector, or the nearest one.
    let own = tentacles.map((s, k) => ({ s, k })).filter(({ s }) => angDist(s.phi, mid) <= (phi1 - phi0) / 2 + 1e-9);
    if (own.length === 0) {
      let best = 0;
      tentacles.forEach((s, k) => {
        if (angDist(s.phi, mid) < angDist(tentacles[best].phi, mid)) best = k;
      });
      own = [{ s: tentacles[best], k: best }];
    }
    let nearest = 0;
    arms.forEach((a, k) => {
      if (angDist(a.psi, mid) < angDist(arms[nearest].psi, mid)) nearest = k;
    });
    let bi = 0;
    let ti = 0;
    let ai = 0;
    list.forEach((i, rank) => {
      regionIndex[i] = g;
      if (rank < nBell) {
        const phi = phi0 + (phi1 - phi0) * (0.04 + 0.92 * ((o1 + 0.5 + bi * A1) % 1));
        const t = 0.14 + 0.8 * Math.sqrt((o2 + 0.5 + bi * A2) % 1);
        bi++;
        setBell(i, t, phi, NOTE_LIFT, 0, 0);
      } else if (rank < nBell + nArm) {
        const spec = arms[nearest];
        const s = spec.len * (0.12 + 0.83 * ((o3 + 0.5 + ai * A1) % 1));
        const u = -0.55 + 1.1 * ((o1 + 0.5 + ai * A2) % 1);
        ai++;
        setHang(i, armRec(spec, s, u), 2, spec.psi);
      } else {
        const pick = own[ti % own.length];
        const spec = pick.s;
        const j = slot[pick.k]++;
        ti++;
        const s = spec.len * (0.07 + 0.9 * ((o3 + 0.5 + j * A1) % 1));
        setHang(i, tentacleRec(spec, s, 0), 1, spec.phi);
      }
    });
    const t = 0.55;
    const center = bellPoint(t, mid, 4, 0, 0, [0, 0, 0], true);
    const nrm = bellNormal(t, mid);
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: phi0,
      a1: phi1,
      name: group.folder === "" ? "Root" : group.folder,
      phi0,
      phi1,
      center: [center[0], center[1], center[2]],
      normal: [nrm[0], nrm[1], nrm[2]],
    });
    anchorAt.push([t, mid, 4]);
  });

  const tmp = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    restPoint({ A, B, C }, i, tmp);
    positions.set(tmp, i * 3);
  }

  let sum = 0;
  for (let i = 0; i < n; i++) sum += degree[i] / Math.max(1, n);
  const hubAt = Math.max(6, 3 * sum);
  nodes.forEach((node, i) => {
    const deg = isRoot[i] ? node.degree : fieldDegree[i];
    const kk = streamFor(seed, `${node.id}*`)();
    sizes[i] = clamp(1.15 + 0.2 * Math.sqrt(deg), 1.15, 1.95);
    bright[i] = deg === 0 ? 0.78 + 0.1 * kk : 0.9 + 0.1 * kk;
    hub[i] = degree[i] >= hubAt ? 1 : 0;
  });

  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  regions.forEach((region, r) => {
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [region.center[0], region.center[1], region.center[2]] });
  });
  if (hasCore) {
    let best = 0;
    for (let k = 1; k < 4; k++) if (angDist(leafPhi(arms, k), Math.PI / 2) < angDist(leafPhi(arms, best), Math.PI / 2)) best = k;
    const p = bellPoint(LEAF.t, leafPhi(arms, best), LEAF.inset, 0, 0, [0, 0, 0], true);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [p[0], p[1], p[2]] });
    anchorAt.unshift([LEAF.t, leafPhi(arms, best), LEAF.inset]);
  }

  return {
    radius: JELLY_RADIUS,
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
    kind,
    A,
    B,
    C,
    normals,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    arms,
    tentacles,
    anchorAt,
  };
}

/** The region whose sector holds an angle about the axis (radians), or null. */
export function regionAtPhi(layout: JellyLayout, phi: number): number | null {
  const r = layout.regions;
  if (r.length === 0) return null;
  for (let k = 0; k < r.length; k++) {
    const span = r[k].phi1 - r[k].phi0;
    if (mod(phi - r[k].phi0, TAU) < span) return k;
  }
  return r.length - 1;
}

/* ------------------------------------------------------------------------- links */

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

const ALPHA = [0.2, 0.11, 0.08]; // within a folder, between folders, to the core

export interface JellyLinks {
  /** Per vertex: the two notes (indices) and the fraction along. */
  link: Float32Array;
  alpha: Float32Array;
  shape: Float32Array;
  ranges: { start: number; count: number; rest: number }[];
  shown: number;
}

/** The distance (rest pose) between two notes. */
export function restChord(layout: JellyLayout, a: number, b: number): number {
  const P = layout.positions;
  return Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
}

/** Segments per link: finer for few links. */
export const linkSegments = (shown: number): number => (shown > 6000 ? 4 : shown > 2500 ? 6 : 10);

/**
 * The links' buffers. A link is a run of segments between two notes: the shader finds both ends each frame, so the
 * link rides the pulse and the trailing. Thinned links keep their range with no vertices.
 */
export function buildJellyLinks(layout: JellyLayout, folders: readonly string[]): JellyLinks {
  const pairs = layout.linkPairs;
  const count = pairs.length / 2;
  const degree = new Int32Array(folders.length);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;
  const keep = thinLinks(pairs, folders, degree);
  let shown = 0;
  for (let k = 0; k < count; k++) shown += keep[k];
  const density = clamp(Math.sqrt(240 / Math.max(1, shown)), 0.2, 1);
  const m = linkSegments(shown);
  const vertices = shown * m * 2;
  const out: JellyLinks = { link: new Float32Array(vertices * 3), alpha: new Float32Array(vertices), shape: new Float32Array(vertices), ranges: [], shown };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(8 / Math.max(degree[a], degree[b], 1)), 0.4, 1);
    const rest = ALPHA[layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      const dip = 0.7 * smoothstep(60, 220, restChord(layout, a, b));
      for (let j = 0; j < m; j++) {
        for (const t of [j / m, (j + 1) / m]) {
          out.link.set([a, b, t], v * 3);
          out.shape[v] = 1 - dip * Math.sin(Math.PI * t);
          out.alpha[v] = rest * out.shape[v];
          v++;
        }
      }
    }
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}

/** How far a link arches outward from the body (fraction of its length): the shader uses the same. */
export const LINK_ARCH = 0.08;
