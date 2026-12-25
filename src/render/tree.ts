// The Arbor design's pure maths: an ancient oak (a massive trunk with bark furrows, a broad crown of recursively
// branching limbs, a root system mirroring it below ground, a few contour rings of ground), its leaves, the layout
// of notes on twig tips, the links, the wind's sway (a CPU twin of the vertex shader) and the motion timing.
// No three.js and no DOM here, so the tests run it in plain node. World units: the ground is y = 0, the trunk
// stands on the origin; the scene shifts it down by TREE.centerY so the middle of the whole tree (crown plus
// roots) sits at the origin.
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

export const TREE = {
  /** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
  radius: 520,
  trunkH: 58,
  trunkR: 23,
  crownR: 205,
  crownCy: 134,
  crownRy: 104,
  rootR: 200,
  rootCy: -28,
  rootRy: 46,
  /** The tree's middle, vertically: the crown reaches about +242 and the roots about -106. */
  centerY: 68,
  /** Notes sit this far from a twig's tip when several share it. */
  cluster: 2.6,
};
export const CROWN_TOP = TREE.crownCy + TREE.crownRy;

/* ------------------------------------------------------------------------- wind */

/** The breeze's numbers. The vertex shader is generated from this same table (tree-shaders.ts). */
export const SWAY = {
  along: 4.4, // world units at a twig tip on a gusty moment
  across: 1.8,
  lift: 1.1,
  shiver: 0.5,
  kAlong: [0.016, 0.011],
  kAcross: [0.024, -0.015],
  heightFloor: 0.28,
  gustPush: 28,
  gustRipple: 7,
  gustDroop: 4,
  gustFreq: 6,
  gustWidth: 0.5, // of the crown's radius
  gustReach: 1.45, // the front starts and ends this many crown radii out
  flutter: 0.55,
  flutterGust: 2.6,
};

export interface SwayState {
  time: number;
  /** 0 (still) to 1 (breeze). */
  amp: number;
  /** Wind direction in the tree's own frame (unit, x and z). */
  wx: number;
  wz: number;
  /** Gust: the front's position along (gx, gz), the amplitude (0 when none), and the direction. */
  gustFront: number;
  gustAmp: number;
  gx: number;
  gz: number;
}

export const stillState = (): SwayState => ({ time: 0, amp: 0, wx: 1, wz: 0, gustFront: 0, gustAmp: 0, gx: 1, gz: 0 });

/** The gust's envelope at a point: a swell that rises ahead of the front and dies away behind it. */
export function gustEnvelope(s: number, front: number): number {
  const u = (front - s) / (SWAY.gustWidth * TREE.crownR);
  return smoothstep(-1.3, 0, u) * Math.exp(-Math.max(u, 0) * 0.75);
}

/** Where the gust's front is for a progress g in 0..1 (eased), along its direction. */
export const gustFront = (g: number): number => {
  const e = 0.5 - 0.5 * Math.cos(Math.PI * clamp(g, 0, 1));
  return (-SWAY.gustReach + 2 * SWAY.gustReach * e) * TREE.crownR;
};
/** The gust's amplitude over its progress: it swells in, holds, and dies to nothing. */
export const gustAmplitude = (g: number): number => (g <= 0 || g >= 1 ? 0 : smoothstep(0, 0.1, g) * (1 - smoothstep(0.82, 1, g)));

/**
 * How far the wind moves a point of the tree's rest pose (world units, in the tree's frame). flex is the
 * vertex's flexibility (0 trunk, 1 twig tips); it grows with height too. The CPU twin of swayOf in the shader.
 */
export function swayOffset(x: number, y: number, z: number, flex: number, s: SwayState, out: number[] = [0, 0, 0]): number[] {
  const hs = smoothstep(0.08, 1, clamp(y / CROWN_TOP, 0, 1));
  const A = flex * (SWAY.heightFloor + (1 - SWAY.heightFloor) * hs);
  const wx = s.wx;
  const wz = s.wz;
  const nx = -wz;
  const nz = wx;
  const t = s.time;
  const k1 = (x * wx + z * wz) * SWAY.kAlong[0] + y * SWAY.kAlong[1];
  const k2 = (x * nx + z * nz) * SWAY.kAcross[0] + y * SWAY.kAcross[1] + 1.7;
  const along = 0.62 * Math.sin(0.82 * t - k1) + 0.38 * Math.sin(1.61 * t - 1.9 * k1 + 0.9);
  const across = 0.8 * Math.sin(1.07 * t - k2) + 0.2 * Math.sin(2.31 * t - 1.4 * k2);
  const lift = Math.sin(1.31 * t - 1.3 * k1 + 2.0);
  const shiver = Math.sin(3.7 * t + x * 0.37 + y * 0.53 + z * 0.29);
  const a = SWAY.along * along * A * s.amp;
  const c = SWAY.across * across * A * s.amp;
  const l = SWAY.lift * lift * A * s.amp;
  const sh = SWAY.shiver * shiver * flex * flex * s.amp;
  let dx = wx * a + nx * c + sh;
  let dy = l + sh * 0.5;
  let dz = wz * a + nz * c + sh * 0.7;
  if (s.gustAmp > 0) {
    const sg = x * s.gx + z * s.gz;
    const u = (s.gustFront - sg) / (SWAY.gustWidth * TREE.crownR);
    const env = smoothstep(-1.3, 0, u) * Math.exp(-Math.max(u, 0) * 0.75);
    const rip = Math.sin(u * SWAY.gustFreq) * Math.exp(-Math.max(u, 0) * 0.9) * smoothstep(0, 0.6, u);
    const push = (env * SWAY.gustPush + rip * SWAY.gustRipple) * A * s.gustAmp;
    dx += s.gx * push;
    dz += s.gz * push;
    dy += (-env * SWAY.gustDroop + rip) * A * s.gustAmp;
  }
  out[0] = dx;
  out[1] = dy;
  out[2] = dz;
  return out;
}

/* ----------------------------------------------------------------------- the tree */

type V3 = [number, number, number];
const unit3 = (x: number, y: number, z: number): V3 => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
const cross3 = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface Branch {
  level: number;
  parent: number;
  underground: boolean;
  /** Centreline points, 3 a point; radius, raw flexibility accumulator and tangent likewise. */
  pts: number[];
  rad: number[];
  acc: number[];
  tan: number[];
  /** Per-branch phase for the bark's lobes and furrows. */
  phase: number;
}

export interface Tip {
  p: V3;
  dir: V3;
  branch: number;
  /** Raw accumulator at the tip (see Tree.flexRef). */
  acc: number;
  /** Smaller = nearer the trunk and on bigger limbs. */
  score: number;
  azimuth: number;
}

export interface Tree {
  branches: Branch[];
  tips: Tip[];
  /** Raw accumulator at which a point is fully flexible. */
  flexRef: number;
  /** Trunk and main limbs as capsules (x0 y0 z0 x1 y1 z1 r), for the note-behind-the-trunk test. */
  capsules: number[];
  /** The capsules grouped by branch: a bounding sphere (x y z r) and the range of capsule floats (start, end). */
  capsuleGroups: number[];
  /** The wood's extent (centrelines, crown and roots) and the tips' reach. */
  bounds: { min: V3; max: V3 };
  /** World azimuths (atan2(z, x)) of the main roots: the trunk's base swells toward them. */
  rootAzimuths: number[];
  /** Points that outline the whole tree, for the hover hull. */
  frame: V3[];
}

export const flexOf = (acc: number, ref: number): number => smoothstep(0, ref, acc);

const LV = [
  { step: 7.5, gnarl: 0.06, bend: 0.025 },
  { step: 8, gnarl: 0.13, bend: 0.1 },
  { step: 6.5, gnarl: 0.21, bend: 0.13 },
  { step: 5, gnarl: 0.28, bend: 0.14 },
  { step: 4, gnarl: 0.33, bend: 0.15 },
  { step: 3.2, gnarl: 0.38, bend: 0.15 },
];
const LEN = [58, 172, 84, 46, 26, 13.5];
const KIDS_CROWN: [number, number][] = [[0, 0], [4, 6], [3, 5], [3, 4], [2, 3], [0, 0]];
const KIDS_ROOT: [number, number][] = [[0, 0], [4, 6], [3, 5], [3, 4], [2, 3], [0, 0]];
const UP = [0.05, 0.1, 0.13, 0.15, 0.17, 0.2];
const OUT = [0, 0.1, 0.1, 0.08, 0.06, 0.05];
const RATIO = [0, 0.56, 0.62, 0.64, 0.64, 0.64];
const TAPER = [0.7, 0.42, 0.42, 0.44, 0.46, 0.5];
const TMIN = [0, 0.2, 0.18, 0.2, 0.15, 0];

/** A coarse count of wood per cell of space: branches steer toward the emptier side, so the crown fills evenly. */
class Occupancy {
  static readonly cell = 20;
  private readonly nx = 24;
  private readonly ny = 22;
  private readonly data = new Float32Array(24 * 22 * 24);
  at(x: number, y: number, z: number): number {
    const i = Math.floor(x / Occupancy.cell) + 12;
    const j = Math.floor((y + 150) / Occupancy.cell);
    const k = Math.floor(z / Occupancy.cell) + 12;
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= 24) return 6;
    return this.data[(j * 24 + k) * this.nx + i];
  }
  add(x: number, y: number, z: number, w: number): void {
    const i = Math.floor(x / Occupancy.cell) + 12;
    const j = Math.floor((y + 150) / Occupancy.cell);
    const k = Math.floor(z / Occupancy.cell) + 12;
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= 24) return;
    this.data[(j * 24 + k) * this.nx + i] += w;
  }
}

interface Pending {
  o: V3;
  d: V3;
  len: number;
  r0: number;
  r1: number;
  level: number;
  parent: number;
  acc0: number;
}

interface Ctx {
  rnd: () => number;
  under: boolean;
  branches: Branch[];
  rootAzimuths: number[];
  occ: Occupancy;
  /** Branches waiting to be grown, by level: each level is grown whole before the next, so they compete for space evenly. */
  pending: Pending[][];
}

const OCC_W = [8, 5, 3, 1.4, 0.8, 0.5];
const OCC_K = [0, 0.05, 0.08, 0.12, 0.14, 0.14];

function perpRandom(dir: V3, rnd: () => number): V3 {
  let x = rnd() * 2 - 1;
  let y = rnd() * 2 - 1;
  let z = rnd() * 2 - 1;
  const d = x * dir[0] + y * dir[1] + z * dir[2];
  x -= dir[0] * d;
  y -= dir[1] * d;
  z -= dir[2] * d;
  const l = Math.hypot(x, y, z);
  if (l < 1e-4) return Math.abs(dir[1]) < 0.9 ? unit3(-dir[2], 0, dir[0]) : [1, 0, 0];
  return [x / l, y / l, z / l];
}

/** Grows one branch as a wandering polyline, then its children. Returns the branch's index. */
function grow(c: Ctx, o: V3, d0: V3, len: number, r0: number, r1: number, level: number, parent: number, acc0: number): number {
  const spec = LV[level];
  const rnd = c.rnd;
  const steps = Math.max(3, Math.round(len / spec.step));
  const ds = len / steps;
  const pts: number[] = [o[0], o[1], o[2]];
  const rad: number[] = [r0];
  const acc: number[] = [acc0];
  const tan: number[] = [];
  let dir = unit3(d0[0], d0[1], d0[2]);
  tan.push(dir[0], dir[1], dir[2]);
  let bend = perpRandom(dir, rnd);
  const bendMag = spec.bend * (0.5 + rnd()) * (rnd() < 0.5 ? -1 : 1);
  let x = o[0];
  let y = o[1];
  let z = o[2];
  let a = acc0;
  const cy = c.under ? TREE.rootCy : TREE.crownCy;
  const ry = c.under ? TREE.rootRy : TREE.crownRy;
  const rx = c.under ? TREE.rootR : TREE.crownR;
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    const j = perpRandom(dir, rnd);
    const g = spec.gnarl * (0.5 + rnd());
    let nx = dir[0] + j[0] * g + bend[0] * bendMag;
    let ny = dir[1] + j[1] * g + bend[1] * bendMag;
    let nz = dir[2] + j[2] * g + bend[2] * bendMag;
    const hr = Math.hypot(x, z) || 1;
    if (!c.under) {
      const upBias = level === 1 ? UP[1] - 0.24 * t : UP[level];
      ny += upBias;
      nx += (x / hr) * OUT[level];
      nz += (z / hr) * OUT[level];
      if (level >= 2 && y < 44 && hr > 16) ny += 0.3 * (1 - y / 44);
      if (level >= 2 && hr < 20 && y < TREE.trunkH + 14) {
        nx += (x / hr) * 0.5;
        nz += (z / hr) * 0.5;
      }
    } else {
      ny -= 0.1 + 0.02 * level;
      nx += (x / hr) * 0.09;
      nz += (z / hr) * 0.09;
      if (y > -6 && k > 1) ny -= 0.9 + 0.1 * level;
    }
    const e = Math.sqrt((x / rx) ** 2 + ((y - cy) / ry) ** 2 + (z / rx) ** 2);
    if (e > 0.9) {
      const px = -x;
      const py = cy - y;
      const pz = -z;
      const pl = Math.hypot(px, py, pz) || 1;
      const pull = (e - 0.9) * 3.4;
      nx += (px / pl) * pull;
      ny += (py / pl) * pull;
      nz += (pz / pl) * pull;
    }
    if (level >= 1) {
      const h = Occupancy.cell;
      const here = c.occ.at(x, y, z);
      const kk = OCC_K[level] / (1 + here);
      nx += (c.occ.at(x - h, y, z) - c.occ.at(x + h, y, z)) * kk;
      ny += (c.occ.at(x, y - h, z) - c.occ.at(x, y + h, z)) * kk;
      nz += (c.occ.at(x, y, z - h) - c.occ.at(x, y, z + h)) * kk;
    }
    dir = unit3(nx, ny, nz);
    const db = bend[0] * dir[0] + bend[1] * dir[1] + bend[2] * dir[2];
    bend = unit3(bend[0] - dir[0] * db, bend[1] - dir[1] * db, bend[2] - dir[2] * db);
    if (!Number.isFinite(bend[0])) bend = perpRandom(dir, rnd);
    x += dir[0] * ds;
    y += dir[1] * ds;
    z += dir[2] * ds;
    if (c.under && y > -1.5) y = -1.5; // roots never break the ground
    const r = r0 + (r1 - r0) * Math.pow(t, 0.85);
    a += ds / Math.max(0.12, (r + rad[rad.length - 1]) / 2);
    pts.push(x, y, z);
    rad.push(r);
    acc.push(a);
    tan.push(dir[0], dir[1], dir[2]);
    c.occ.add(x, y, z, OCC_W[level]);
  }
  const index = c.branches.length;
  c.branches.push({ level, parent, underground: c.under, pts, rad, acc, tan, phase: rnd() * TAU });

  const span = (k: number): { p: V3; t: V3; r: number; a: number } => ({
    p: [pts[k * 3], pts[k * 3 + 1], pts[k * 3 + 2]],
    t: [tan[k * 3], tan[k * 3 + 1], tan[k * 3 + 2]],
    r: rad[k],
    a: acc[k],
  });

  if (level === 0 && !c.under) {
    // The fork: four main limbs at the top, three lower ones reaching sideways.
    const a0 = rnd() * TAU;
    const limb = (k: number, az: number, elev: number, lenK: number, rk: number): void => {
      const s = span(k);
      const d = unit3(Math.cos(elev) * Math.cos(az), Math.sin(elev), Math.cos(elev) * Math.sin(az));
      c.pending[1].push({ o: s.p, d, len: LEN[1] * lenK, r0: s.r * rk * (0.92 + 0.16 * rnd()), r1: s.r * rk * TAPER[1] * (0.9 + 0.2 * rnd()), level: 1, parent: index, acc0: s.a });
    };
    for (let j = 0; j < 5; j++) limb(steps, a0 + (j * TAU) / 5 + (rnd() - 0.5) * 0.6, (26 + rnd() * 34) * DEG, 0.8 + 0.3 * rnd(), 0.5);
    const low: [number, number, number][] = [[0.48, 0.8, 8], [0.62, 0.95, 12], [0.76, 0.85, 18], [0.9, 0.7, 24]];
    low.forEach(([t, lk, el], j) => limb(Math.round(steps * t), a0 + 0.6 + j * 1.6 + (rnd() - 0.5) * 0.5, (el + rnd() * 8) * DEG, lk * (0.85 + 0.3 * rnd()), 0.46));
    return index;
  }

  const [lo, hi] = (c.under ? KIDS_ROOT : KIDS_CROWN)[level];
  const count = hi > 0 ? lo + Math.floor(rnd() * (hi - lo + 1)) : 0;
  if (count === 0 || level >= 5) return index;
  const phi0 = rnd() * TAU;
  for (let j = 0; j < count; j++) {
    const t = TMIN[level] + (1 - TMIN[level]) * ((j + 0.25 + 0.6 * rnd()) / count);
    const k = clamp(Math.round(t * steps), 1, steps);
    const s = span(k);
    const e1 = perpRandom(s.t, rnd);
    const e2 = cross3(s.t, e1);
    const alpha = (c.under ? 38 + 30 * rnd() : 40 + 40 * rnd()) * DEG;
    const phi = phi0 + j * 2.39996 + (rnd() - 0.5) * 0.8;
    let dx = s.t[0] * Math.cos(alpha) + (e1[0] * Math.cos(phi) + e2[0] * Math.sin(phi)) * Math.sin(alpha);
    let dy = s.t[1] * Math.cos(alpha) + (e1[1] * Math.cos(phi) + e2[1] * Math.sin(phi)) * Math.sin(alpha);
    let dz = s.t[2] * Math.cos(alpha) + (e1[2] * Math.cos(phi) + e2[2] * Math.sin(phi)) * Math.sin(alpha);
    const hr = Math.hypot(s.p[0], s.p[2]) || 1;
    if (!c.under) {
      dy += 0.3;
      dx += (s.p[0] / hr) * 0.2;
      dz += (s.p[2] / hr) * 0.2;
    } else {
      dy -= 0.32;
      dx += (s.p[0] / hr) * 0.14;
      dz += (s.p[2] / hr) * 0.14;
    }
    const childLen = LEN[level + 1] * (0.75 + 0.5 * rnd()) * (1 - 0.42 * t);
    const cr0 = s.r * RATIO[level + 1] * (0.85 + 0.3 * rnd());
    c.pending[level + 1].push({ o: s.p, d: unit3(dx, dy, dz), len: childLen, r0: cr0, r1: cr0 * TAPER[level + 1], level: level + 1, parent: index, acc0: s.a });
  }
  return index;
}

/** The oak for a vault seed. Deterministic. */
export function buildTree(seed: number): Tree {
  const fresh = (rnd: () => number, under: boolean): Ctx => ({ rnd, under, branches: [], rootAzimuths: [], occ: new Occupancy(), pending: [[], [], [], [], [], [], []] });
  /** Grows everything queued, a level at a time, in a seeded shuffled order. */
  const finish = (c: Ctx): void => {
    for (let level = 1; level <= 5; level++) {
      const list = c.pending[level];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(c.rnd() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      for (const q of list) grow(c, q.o, q.d, q.len, q.r0, q.r1, q.level, q.parent, q.acc0);
    }
  };
  const crown = fresh(streamFor(seed, "arbor:crown"), false);
  const lean: V3 = [(crown.rnd() - 0.5) * 0.16, 1, (crown.rnd() - 0.5) * 0.16];
  grow(crown, [0, -3, 0], lean, TREE.trunkH + 3, TREE.trunkR, TREE.trunkR * 0.7, 0, -1, 0);
  finish(crown);

  const roots = fresh(streamFor(seed, "arbor:roots"), true);
  const n = 9;
  const r0 = roots.rnd() * TAU;
  for (let j = 0; j < n; j++) {
    const az = r0 + (j * TAU) / n + (roots.rnd() - 0.5) * 0.5;
    crown.rootAzimuths.push(az);
    const el = -(3 + roots.rnd() * 9) * DEG;
    roots.pending[1].push({ o: [0, -2, 0], d: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)], len: 160 + roots.rnd() * 36, r0: 5.6 + roots.rnd() * 1.2, r1: 1.8, level: 1, parent: -1, acc0: 0 });
  }
  finish(roots);
  // Roots attach to the trunk's base: branch index -1 is the trunk for them (they start inside it).
  const branches = [...crown.branches, ...roots.branches].map((b, i) => (i >= crown.branches.length && b.parent >= 0 ? { ...b, parent: b.parent + crown.branches.length } : b));

  // Tips: the ends of the finest crown branches carry the leaves; ranked by distance from the trunk along the wood.
  const tips: Tip[] = [];
  const reach = new Map<number, number>();
  branches.forEach((b, i) => {
    const n3 = b.rad.length;
    let len = 0;
    for (let k = 1; k < n3; k++) len += Math.hypot(b.pts[k * 3] - b.pts[(k - 1) * 3], b.pts[k * 3 + 1] - b.pts[(k - 1) * 3 + 1], b.pts[k * 3 + 2] - b.pts[(k - 1) * 3 + 2]);
    const base = b.parent >= 0 ? (reach.get(b.parent) ?? 0) : 0;
    reach.set(i, base + len);
  });
  branches.forEach((b, i) => {
    if (b.underground || b.level < 4) return;
    const k = b.rad.length - 1;
    const p: V3 = [b.pts[k * 3], b.pts[k * 3 + 1], b.pts[k * 3 + 2]];
    tips.push({ p, dir: [b.tan[k * 3], b.tan[k * 3 + 1], b.tan[k * 3 + 2]], branch: i, acc: b.acc[k], score: (reach.get(i) ?? 0) + 22 * b.level, azimuth: Math.atan2(p[2], p[0]) });
  });
  const sorted = tips.map((t) => t.acc).sort((a, b) => a - b);
  const flexRef = sorted.length ? sorted[Math.floor(sorted.length * 0.4)] : 1;

  const capsules: number[] = [];
  const capsuleGroups: number[] = [];
  branches.forEach((b) => {
    if (b.underground || b.level > 1) return;
    const start = capsules.length;
    let lo: V3 = [Infinity, Infinity, Infinity];
    let hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k + 1 < b.rad.length; k++) {
      capsules.push(b.pts[k * 3], b.pts[k * 3 + 1], b.pts[k * 3 + 2], b.pts[k * 3 + 3], b.pts[k * 3 + 4], b.pts[k * 3 + 5], 0.9 * Math.min(b.rad[k], b.rad[k + 1]));
    }
    for (let k = 0; k < b.rad.length; k++) {
      lo = [Math.min(lo[0], b.pts[k * 3] - b.rad[k]), Math.min(lo[1], b.pts[k * 3 + 1] - b.rad[k]), Math.min(lo[2], b.pts[k * 3 + 2] - b.rad[k])];
      hi = [Math.max(hi[0], b.pts[k * 3] + b.rad[k]), Math.max(hi[1], b.pts[k * 3 + 1] + b.rad[k]), Math.max(hi[2], b.pts[k * 3 + 2] + b.rad[k])];
    }
    const cx = (lo[0] + hi[0]) / 2;
    const cy = (lo[1] + hi[1]) / 2;
    const cz = (lo[2] + hi[2]) / 2;
    capsuleGroups.push(cx, cy, cz, Math.hypot(hi[0] - cx, hi[1] - cy, hi[2] - cz), start, capsules.length);
  });
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const b of branches) {
    for (let k = 0; k < b.rad.length; k++) {
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a], b.pts[k * 3 + a] - b.rad[k]);
        max[a] = Math.max(max[a], b.pts[k * 3 + a] + b.rad[k]);
      }
    }
  }
  for (const t of tips) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], t.p[a] - 6);
      max[a] = Math.max(max[a], t.p[a] + 6);
    }
  }

  const frame: V3[] = [];
  const ringN = 12;
  for (let i = 0; i < ringN; i++) frame.push([TREE.trunkR * 1.4 * Math.cos((i / ringN) * TAU), 0, TREE.trunkR * 1.4 * Math.sin((i / ringN) * TAU)]);
  const step = Math.max(1, Math.floor(tips.length / 220));
  tips.forEach((t, i) => {
    if (i % step === 0) frame.push(t.p);
  });
  branches.forEach((b) => {
    if (!b.underground || b.level < 3) return;
    const k = b.rad.length - 1;
    if (k % 2 === 0) frame.push([b.pts[k * 3], b.pts[k * 3 + 1], b.pts[k * 3 + 2]]);
  });
  return { branches, tips, flexRef, capsules, capsuleGroups, bounds: { min, max }, rootAzimuths: crown.rootAzimuths, frame };
}

/** Does the segment from the eye (o) to the note (t) pass through a capsule of caps[from..to) (7 floats each)? */
export function rayHitsCapsule(ox: number, oy: number, oz: number, tx: number, ty: number, tz: number, caps: ArrayLike<number>, from = 0, to = caps.length): boolean {
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  const dd = dx * dx + dy * dy + dz * dz || 1;
  for (let i = from; i < to; i += 7) {
    const ax = caps[i];
    const ay = caps[i + 1];
    const az = caps[i + 2];
    const ex = caps[i + 3] - ax;
    const ey = caps[i + 4] - ay;
    const ez = caps[i + 5] - az;
    const r = caps[i + 6];
    // Closest points between the line o->t (parameter s in 0..1) and the segment a->a+e (parameter u in 0..1).
    const wx = ox - ax;
    const wy = oy - ay;
    const wz = oz - az;
    const b = dx * ex + dy * ey + dz * ez;
    const ee = ex * ex + ey * ey + ez * ez || 1;
    const d = dx * wx + dy * wy + dz * wz;
    const e = ex * wx + ey * wy + ez * wz;
    const den = dd * ee - b * b;
    let s = den > 1e-9 ? (b * e - ee * d) / den : 0;
    s = clamp(s, 0, 0.985);
    let u = clamp((e + b * s) / ee, 0, 1);
    s = clamp((b * u - d) / dd, 0, 0.985);
    u = clamp((e + b * s) / ee, 0, 1);
    const px = ox + dx * s - (ax + ex * u);
    const py = oy + dy * s - (ay + ey * u);
    const pz = oz + dz * s - (az + ez * u);
    if (px * px + py * py + pz * pz < r * r) return true;
  }
  return false;
}

/** Is the note at t hidden from the eye at o by the trunk or a main limb? (Bounding spheres first, then capsules.) */
export function occluded(tree: Tree, ox: number, oy: number, oz: number, tx: number, ty: number, tz: number): boolean {
  const g = tree.capsuleGroups;
  const dx = tx - ox;
  const dy = ty - oy;
  const dz = tz - oz;
  const dd = dx * dx + dy * dy + dz * dz || 1;
  for (let i = 0; i < g.length; i += 6) {
    const wx = g[i] - ox;
    const wy = g[i + 1] - oy;
    const wz = g[i + 2] - oz;
    const s = clamp((wx * dx + wy * dy + wz * dz) / dd, 0, 1);
    const px = wx - dx * s;
    const py = wy - dy * s;
    const pz = wz - dz * s;
    if (px * px + py * py + pz * pz > g[i + 3] * g[i + 3]) continue;
    if (rayHitsCapsule(ox, oy, oz, tx, ty, tz, tree.capsules, g[i + 4], g[i + 5])) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ line geometry */

/** Growable geometry: vertex attributes plus line-pair indices. */
export class Strips {
  pos: number[] = [];
  flex: number[] = [];
  alpha: number[] = [];
  norm: number[] = [];
  leaf: number[] = [];
  index: number[] = [];
  vertex(x: number, y: number, z: number, flex: number, alpha: number, nx = 0, ny = 0, nz = 0, lever = 0, phase = 0): number {
    this.pos.push(x, y, z);
    this.flex.push(flex);
    this.alpha.push(Math.min(1, Math.max(0, alpha)));
    this.norm.push(nx, ny, nz);
    this.leaf.push(lever, phase);
    return this.flex.length - 1;
  }
  line(a: number, b: number): void {
    this.index.push(a, b);
  }
  get count(): number {
    return this.flex.length;
  }
}

export const ALPHA_WOOD = [0.8, 0.62, 0.46, 0.34, 0.27, 0.22];
export const ROOT_DIM = 0.5;

/** The bark's radius multiplier at a point of a branch: lobes and, at the trunk's foot, the swell toward each root. */
export function barkRadius(tree: Tree, branch: Branch, y: number, t: number, theta: number): number {
  if (branch.level === 0 && !branch.underground) {
    let f = 1 + 0.07 * Math.sin(3 * theta + branch.phase + 2 * t) + 0.05 * Math.sin(5 * theta + 2 * branch.phase - 3 * t);
    const foot = Math.exp(-Math.max(y, 0) / 13);
    let swell = 0;
    for (const az of tree.rootAzimuths) {
      let dth = theta + az; // the trunk's frame measures theta from +x toward -z
      dth = Math.atan2(Math.sin(dth), Math.cos(dth));
      swell += Math.exp(-(dth * dth) / 0.16);
    }
    f += 0.62 * foot * Math.min(1.2, swell);
    return f;
  }
  if (branch.level === 1) return 1 + 0.09 * Math.sin(2 * theta + branch.phase + 3 * t) + 0.05 * Math.sin(4 * theta + branch.phase * 2);
  return 1 + 0.04 * Math.sin(2 * theta + branch.phase);
}

interface Frames {
  u: Float64Array;
  v: Float64Array;
}

/** Parallel-transported frames along a branch's centreline. */
export function frames(branch: Branch): Frames {
  const n = branch.rad.length;
  const u = new Float64Array(n * 3);
  const v = new Float64Array(n * 3);
  let t = [branch.tan[0], branch.tan[1], branch.tan[2]];
  let cur: V3 = Math.abs(t[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  for (let k = 0; k < n; k++) {
    t = [branch.tan[k * 3], branch.tan[k * 3 + 1], branch.tan[k * 3 + 2]];
    const d = dot3(cur, t);
    cur = unit3(cur[0] - t[0] * d, cur[1] - t[1] * d, cur[2] - t[2] * d);
    const w = cross3(t, cur);
    u.set(cur, k * 3);
    v.set(w, k * 3);
  }
  return { u, v };
}

export function lineCount(radius: number, level: number): number {
  return clamp(Math.round(3.0 * radius + 0.6), 1, level === 0 ? 48 : 30);
}

/**
 * The wood: bark lines along every branch (many on the trunk, a few on twigs), faint rings of ground, and the
 * roots a little dimmer. Brightest on the trunk, mid on the limbs.
 */
export function buildWood(tree: Tree, seed: number): Strips {
  const out = new Strips();
  const rnd = streamFor(seed, "arbor:bark");
  const { flexRef } = tree;
  tree.branches.forEach((b) => {
    const n = b.rad.length;
    const f = frames(b);
    const rmid = (b.rad[0] + b.rad[n - 1]) / 2;
    const nl = lineCount(rmid, b.level);
    const dim = b.underground ? ROOT_DIM : 1;
    const base = ALPHA_WOOD[b.level] * dim;
    for (let j = 0; j < nl; j++) {
      const th0 = (j / nl) * TAU + (rnd() - 0.5) * (TAU / nl) * 0.7;
      const wob = (b.level <= 1 ? 0.3 : 0.12) * (0.5 + rnd());
      const fr = 0.6 + rnd() * 2.2;
      const ph = rnd() * TAU;
      const twist = (rnd() - 0.5) * (b.level === 0 ? 0.8 : 1.6);
      const span = b.level <= 1 && rnd() < 0.55 ? 0.5 + 0.5 * rnd() : 1;
      const k0 = span < 1 && rnd() < 0.5 ? Math.floor((n - 1) * (1 - span)) : 0;
      const k1 = span < 1 && k0 === 0 ? Math.max(2, Math.floor((n - 1) * span)) : n - 1;
      const a = base * (0.7 + 0.6 * rnd());
      let prev = -1;
      for (let k = k0; k <= k1; k++) {
        const t = k / (n - 1);
        const theta = th0 + twist * t + wob * Math.sin(TAU * fr * t + ph);
        const r = b.rad[k] * barkRadius(tree, b, b.pts[k * 3 + 1], t, theta);
        const cu = Math.cos(theta);
        const su = Math.sin(theta);
        const nx = f.u[k * 3] * cu + f.v[k * 3] * su;
        const ny = f.u[k * 3 + 1] * cu + f.v[k * 3 + 1] * su;
        const nz = f.u[k * 3 + 2] * cu + f.v[k * 3 + 2] * su;
        const fl = b.underground ? 0 : flexOf(b.acc[k], flexRef);
        // Lines fade at their cut ends so partial furrows do not stop dead.
        const edge = Math.min(1, (k - k0) / 2 + 0.2, (k1 - k) / 2 + 0.2);
        const idx = out.vertex(b.pts[k * 3] + nx * r, b.pts[k * 3 + 1] + ny * r, b.pts[k * 3 + 2] + nz * r, fl, a * edge, nx, ny, nz);
        if (prev >= 0) out.line(prev, idx);
        prev = idx;
      }
    }
  });
  addRings(tree, out, seed);
  addGround(out, seed);
  return out;
}

/** Cross-section rings round the thick wood, like a hatching engraver's: the back halves hide behind the black tubes. */
function addRings(tree: Tree, out: Strips, seed: number): void {
  const rnd = streamFor(seed, "arbor:rings");
  const { flexRef } = tree;
  tree.branches.forEach((b) => {
    if (b.level > 2 || (b.underground && b.level > 1)) return;
    const n = b.rad.length;
    const f = frames(b);
    const pitch = [2.1, 3.4, 4.6][b.level];
    const sides = [30, 22, 14][b.level];
    const dim = b.underground ? ROOT_DIM : 1;
    const alpha = ALPHA_WOOD[b.level] * 0.42 * dim;
    for (let k = 0; k + 1 < n; k++) {
      const seg = Math.hypot(b.pts[k * 3 + 3] - b.pts[k * 3], b.pts[k * 3 + 4] - b.pts[k * 3 + 1], b.pts[k * 3 + 5] - b.pts[k * 3 + 2]);
      const m = Math.max(1, Math.round(seg / pitch));
      for (let q = 0; q < m; q++) {
        const e = (q + 0.5 + (rnd() - 0.5) * 0.5) / m;
        const lerp = (arr: ArrayLike<number>, o: number): number => arr[k * 3 + o] + (arr[k * 3 + 3 + o] - arr[k * 3 + o]) * e;
        const c = [lerp(b.pts, 0), lerp(b.pts, 1), lerp(b.pts, 2)];
        const uu = unit3(lerp(f.u, 0), lerp(f.u, 1), lerp(f.u, 2));
        const vv = unit3(lerp(f.v, 0), lerp(f.v, 1), lerp(f.v, 2));
        const r = b.rad[k] + (b.rad[k + 1] - b.rad[k]) * e;
        const fl = b.underground ? 0 : flexOf(b.acc[k] + (b.acc[k + 1] - b.acc[k]) * e, flexRef);
        const t = (k + e) / (n - 1);
        const wob = 0.05 * rnd();
        let first = -1;
        let prev = -1;
        for (let s = 0; s < sides; s++) {
          const th = (s / sides) * TAU;
          const rr = r * barkRadius(tree, b, c[1], t, th) * (1 + wob * Math.sin(3 * th + q));
          const cu = Math.cos(th);
          const su = Math.sin(th);
          const nx = uu[0] * cu + vv[0] * su;
          const ny = uu[1] * cu + vv[1] * su;
          const nz = uu[2] * cu + vv[2] * su;
          const idx = out.vertex(c[0] + nx * rr, c[1] + ny * rr, c[2] + nz * rr, fl, alpha * (0.7 + 0.6 * rnd()), nx, ny, nz);
          if (first < 0) first = idx;
          if (prev >= 0) out.line(prev, idx);
          prev = idx;
        }
        out.line(prev, first);
      }
    }
  });
}

/** Radii of the ground's contour rings. */
export const GROUND_RINGS = [30, 48, 68, 92, 120, 152, 186, 222];

function addGround(out: Strips, seed: number): void {
  const rnd = streamFor(seed, "arbor:ground");
  GROUND_RINGS.forEach((rho, i) => {
    const p1 = rnd() * TAU;
    const p2 = rnd() * TAU;
    const m = 160;
    let prev = -1;
    let first = -1;
    for (let k = 0; k < m; k++) {
      const th = (k / m) * TAU;
      const r = rho * (1 + 0.05 * Math.sin(2 * th + p1) + 0.035 * Math.sin(3 * th + p2));
      const y = 7 * Math.exp(-((r / 72) ** 2)) + 0.8 * Math.sin(3 * th + p2) * (1 - i / 8);
      const idx = out.vertex(r * Math.cos(th), y, r * Math.sin(th), 0, 0.3 - 0.026 * i);
      if (first < 0) first = idx;
      if (prev >= 0) out.line(prev, idx);
      prev = idx;
    }
    out.line(prev, first);
  });
}

export interface Solid {
  pos: number[];
  flex: number[];
  index: number[];
}

/** Black, depth-only tubes along the trunk and the bigger limbs and roots: they hide what is behind them. */
export function buildSolid(tree: Tree): Solid {
  const out: Solid = { pos: [], flex: [], index: [] };
  const { flexRef } = tree;
  tree.branches.forEach((b) => {
    if (b.level > 3 || b.rad[0] < 0.8) return;
    const n = b.rad.length;
    const sides = b.level === 0 ? 16 : b.level === 1 ? 10 : b.level === 2 ? 8 : 6;
    const f = frames(b);
    const first = out.flex.length;
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1);
      const fl = b.underground ? 0 : flexOf(b.acc[k], flexRef);
      for (let s = 0; s < sides; s++) {
        const theta = (s / sides) * TAU;
        const r = 0.86 * b.rad[k] * barkRadius(tree, b, b.pts[k * 3 + 1], t, theta);
        const cu = Math.cos(theta);
        const su = Math.sin(theta);
        out.pos.push(
          b.pts[k * 3] + (f.u[k * 3] * cu + f.v[k * 3] * su) * r,
          b.pts[k * 3 + 1] + (f.u[k * 3 + 1] * cu + f.v[k * 3 + 1] * su) * r,
          b.pts[k * 3 + 2] + (f.u[k * 3 + 2] * cu + f.v[k * 3 + 2] * su) * r,
        );
        out.flex.push(fl);
      }
    }
    for (let k = 0; k + 1 < n; k++) {
      for (let s = 0; s < sides; s++) {
        const a = first + k * sides + s;
        const bb = first + k * sides + ((s + 1) % sides);
        const c = a + sides;
        const d = bb + sides;
        out.index.push(a, bb, c, bb, d, c);
      }
    }
    // Caps: the tip, and the foot.
    for (const k of [0, n - 1]) {
      const centre = out.flex.length;
      out.pos.push(b.pts[k * 3], b.pts[k * 3 + 1], b.pts[k * 3 + 2]);
      out.flex.push(b.underground ? 0 : flexOf(b.acc[k], flexRef));
      for (let s = 0; s < sides; s++) out.index.push(centre, first + k * sides + s, first + k * sides + ((s + 1) % sides));
    }
  });
  return out;
}

/** Leaves per twig tip. */
export const LEAVES_PER_TIP = 6;
export const LEAF_LEN = 8.2;

/** One oak leaf's outline in its own plane: a lobed oval, base at the origin, tip at x = len. */
export function leafOutline(len: number, width: number): [number, number][] {
  const top: [number, number][] = [];
  const bottom: [number, number][] = [];
  const m = 7;
  for (let i = 0; i <= m; i++) {
    const s = i / m;
    const hw = 0.5 * width * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.8)), 0.8) * (1 + 0.28 * Math.cos(TAU * 3.4 * s));
    top.push([s * len, hw]);
    if (i > 0 && i < m) bottom.push([s * len, -hw]);
  }
  return [...top, ...bottom.reverse()];
}

/** The leaves: small hairline oak leaves in clusters at every twig tip, and a few along the finest twigs. */
export function buildLeaves(tree: Tree, seed: number): Strips {
  const out = new Strips();
  const rnd = streamFor(seed, "arbor:leaves");
  const { flexRef } = tree;
  const leaf = (p: V3, dir: V3, acc: number, spray: number, strength: number): void => {
    const fl = flexOf(acc, flexRef);
    const back = rnd() * spray;
    const ax = p[0] - dir[0] * back;
    const ay = p[1] - dir[1] * back;
    const az = p[2] - dir[2] * back;
    let rx = rnd() * 2 - 1;
    let ry = rnd() * 2 - 1;
    let rz = rnd() * 2 - 1;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl;
    ry /= rl;
    rz /= rl;
    const axis = unit3(0.4 * dir[0] + 1.0 * rx, 0.4 * dir[1] + 1.0 * ry - 0.15, 0.4 * dir[2] + 1.0 * rz);
    const side0 = cross3(axis, perpRandom(axis, rnd));
    const side = unit3(side0[0], side0[1], side0[2]);
    const size = 0.8 + 0.5 * rnd();
    const len = LEAF_LEN * size;
    const stem = 1.3;
    const outline = leafOutline(len, len * (0.5 + 0.1 * rnd()));
    const phase = rnd() * TAU;
    const a = (0.12 + 0.08 * rnd()) * strength;
    const total = stem + len;
    const at = (x: number, y: number): V3 => [ax + axis[0] * (stem + x) + side[0] * y, ay + axis[1] * (stem + x) + side[1] * y, az + axis[2] * (stem + x) + side[2] * y];
    const put = (q: V3, alpha: number): number => {
      const d = Math.hypot(q[0] - ax, q[1] - ay, q[2] - az);
      return out.vertex(q[0], q[1], q[2], fl, alpha, 0, 0, 0, clamp(d / total, 0, 1), phase);
    };
    const ids = outline.map(([x, y]) => put(at(x, y), a));
    for (let i = 0; i < ids.length; i++) out.line(ids[i], ids[(i + 1) % ids.length]);
    out.line(put(at(0, 0), a * 0.8), put(at(len * 0.9, 0), a * 0.6));
    out.line(put([ax, ay, az], a * 0.8), put(at(0, 0), a * 0.8));
    // Side veins: two pairs, slanting toward the tip.
    for (const [s0, s1] of [[0.3, 0.5], [0.55, 0.72]]) {
      const hw = 0.5 * len * 0.55 * Math.pow(Math.sin(Math.PI * Math.pow(s1, 0.8)), 0.8) * 0.8;
      for (const sign of [1, -1]) out.line(put(at(len * s0, 0), a * 0.5), put(at(len * s1, sign * hw), a * 0.5));
    }
  };
  for (const tip of tree.tips) for (let l = 0; l < LEAVES_PER_TIP; l++) leaf(tip.p, tip.dir, tip.acc, 6, 1);
  // Along the finest twigs: one leaf mid-way on the finest, two on the next.
  tree.branches.forEach((b) => {
    if (b.underground || b.level < 4) return;
    const n = b.rad.length;
    const marks = b.level === 5 ? [0.5] : [0.4, 0.75];
    for (const t of marks) {
      const k = clamp(Math.round(t * (n - 1)), 1, n - 2);
      leaf([b.pts[k * 3], b.pts[k * 3 + 1], b.pts[k * 3 + 2]], [b.tan[k * 3], b.tan[k * 3 + 1], b.tan[k * 3 + 2]], b.acc[k], 1, 0.85);
    }
  });
  return out;
}

/* ----------------------------------------------------------------------- layout */

export interface TreeRegion extends Region {
  /** The azimuth sector the folder's leaves occupy, radians (a0 to a1, wrapped). */
  center: Vec3;
}

export interface TreeLayout extends Layout {
  regions: TreeRegion[];
  /** Flexibility of the twig each note sits on (0..1). */
  flex: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  /** Per region, the tips (indices into tree.tips) its folder owns. */
  tipsByRegion: number[][];
  tree: Tree;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

/** How many tips each of the folders gets (by note count, at least one, summing to the total). */
export function shares(counts: readonly number[], total: number): number[] {
  const n = counts.reduce((s, c) => s + c, 0) || 1;
  const raw = counts.map((c) => (c / n) * total);
  const out = raw.map((r) => Math.max(1, Math.floor(r)));
  let diff = total - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; diff > 0; k++, diff--) out[order[k % order.length].i]++;
  for (let k = 0; diff < 0; k++) {
    const big = out.indexOf(Math.max(...out));
    if (out[big] > 1) {
      out[big]--;
      diff++;
    } else if (k > 1e5) break;
  }
  return out;
}

export function computeTreeLayout(graph: GraphData, seed: number, tree: Tree = buildTree(seed)): TreeLayout {
  const { nodes, links } = graph;
  const n = nodes.length;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const pairs: number[] = [];
  for (const l of links) {
    const a = index.get(l.source);
    const b = index.get(l.target);
    if (a !== undefined && b !== undefined) pairs.push(a, b);
  }
  const degree = new Int32Array(n);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;

  const members = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    const list = members.get(node.folder);
    if (list) list.push(i);
    else members.set(node.folder, [i]);
  });
  const groups = [...members.keys()]
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `arbor:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));

  const positions = new Float32Array(n * 3);
  const flex = new Float32Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: TreeRegion[] = [];
  const anchors: RegionAnchor[] = [];
  const tipOf = new Int32Array(n).fill(-1);
  const tipsByRegion: number[][] = [];

  // Tips in azimuth order round the trunk, from a seeded start; each folder takes one run of them.
  const start = streamFor(seed, "arbor:start")() * TAU;
  const wrapA = (a: number): number => (((a - start) % TAU) + TAU) % TAU;
  const ring = tree.tips.map((t, i) => ({ i, a: wrapA(t.azimuth) })).sort((x, y) => x.a - y.a || x.i - y.i);
  const counts = groups.map((g) => g.count);
  const give = n > 0 ? shares(counts, Math.max(ring.length, groups.length)) : [];

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: degree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  let at = 0;
  groups.forEach((group, g) => {
    const run = ring.slice(at, at + give[g]).map((r) => r.i);
    at += give[g];
    // Best tips first: nearest the trunk on the bigger limbs.
    run.sort((a, b) => tree.tips[a].score - tree.tips[b].score || a - b);
    const list = byLinks(members.get(group.folder)!);
    const m = list.length;
    const U = Math.min(run.length, m);
    const per = Math.ceil(m / U);
    // Spread over the whole run, so the best-linked sit on the best limbs and the rest reach out to the twigs.
    const chosen: number[] = [];
    for (let j = 0; j < U; j++) chosen.push(run[Math.min(run.length - 1, Math.floor(((j + 0.5) * run.length) / U))]);
    list.forEach((i, k) => {
      const slot = Math.floor(k / per);
      const within = k - slot * per;
      const t = chosen[Math.min(slot, chosen.length - 1)];
      const tip = tree.tips[t];
      // Several notes on one twig: a small spiral round the tip.
      const ang = within * 2.39996 + slot;
      const rr = within === 0 ? 0 : TREE.cluster * Math.sqrt(within);
      const e1 = perpRandom(tip.dir, streamFor(seed, `arbor:slot:${t}`));
      const e2 = cross3(tip.dir, e1);
      positions[i * 3] = tip.p[0] + (e1[0] * Math.cos(ang) + e2[0] * Math.sin(ang)) * rr;
      positions[i * 3 + 1] = tip.p[1] + (e1[1] * Math.cos(ang) + e2[1] * Math.sin(ang)) * rr;
      positions[i * 3 + 2] = tip.p[2] + (e1[2] * Math.cos(ang) + e2[2] * Math.sin(ang)) * rr;
      flex[i] = flexOf(tip.acc, tree.flexRef);
      tipOf[i] = t;
      regionIndex[i] = g;
    });
    // The folder's label sits at the middle of its leaves, a little above.
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const t of run) {
      cx += tree.tips[t].p[0];
      cy += tree.tips[t].p[1];
      cz += tree.tips[t].p[2];
    }
    const q = Math.max(1, run.length);
    const centre: Vec3 = [cx / q, cy / q + 8, cz / q];
    const a0 = run.length ? Math.min(...run.map((t) => wrapA(tree.tips[t].azimuth))) : 0;
    const a1 = run.length ? Math.max(...run.map((t) => wrapA(tree.tips[t].azimuth))) : 0;
    regions.push({ folder: group.folder, count: group.count, r0: 0, r1: 0, a0, a1, center: centre });
    tipsByRegion.push(run);
  });

  let mean = 0;
  for (let i = 0; i < n; i++) mean += degree[i] / Math.max(1, n);
  const hubAt = Math.max(6, 3 * mean);
  nodes.forEach((node, i) => {
    const deg = degree[i];
    const kk = streamFor(seed, `${node.id}*`)();
    sizes[i] = clamp(1.15 + 0.2 * Math.sqrt(deg), 1.15, 1.95);
    bright[i] = deg === 0 ? 0.78 + 0.1 * kk : 0.9 + 0.1 * kk;
    hub[i] = deg >= hubAt ? 1 : 0;
  });
  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  regions.forEach((region, r) => {
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [...region.center] as Vec3 });
  });

  const area = Math.PI * TREE.crownR * TREE.crownR;
  return {
    radius: TREE.radius,
    positions,
    sizes,
    bright,
    fieldDegree: degree,
    isRoot: new Uint8Array(n),
    linkPairs: Int32Array.from(pairs),
    regionIndex,
    rings: [],
    regions,
    anchors,
    flex,
    hub,
    spacing: n > 0 ? Math.sqrt(area / n) : 0,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    tipsByRegion,
    tree,
  };
}

/* ------------------------------------------------------------------------ links */

export const LINK_LIMIT = 1500;

/** All links up to LINK_LIMIT; above it, links within a folder plus each note's strongest other link. */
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

export function treeSegments(layout: TreeLayout, a: number, b: number, share = 1): number {
  const P = layout.positions;
  const len = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
  return clamp(Math.round((4 + len / 9) * share), 3, 18);
}

/** An arc's height above the chord at its middle: leafy links swell upward through the canopy. */
export const arcLift = (len: number): number => clamp(0.16 * len, 3, 34);

/**
 * Calls emit once per segment of the arc from note a to note b (a shallow arch through the canopy), with the
 * arc parameter at each end of the segment, so callers can blend per-vertex values (the flexibility).
 */
export function eachTreeSegment(layout: TreeLayout, a: number, b: number, emit: (p: number[], q: number[], ta: number, tb: number) => void, segments = treeSegments(layout, a, b)): void {
  const P = layout.positions;
  const ax = P[a * 3];
  const ay = P[a * 3 + 1];
  const az = P[a * 3 + 2];
  const bx = P[b * 3];
  const by = P[b * 3 + 1];
  const bz = P[b * 3 + 2];
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const lift = arcLift(len);
  const at = (t: number): number[] => [ax + (bx - ax) * t, ay + (by - ay) * t + lift * Math.sin(Math.PI * t), az + (bz - az) * t];
  let prev = [ax, ay, az];
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? [bx, by, bz] : at(i / segments);
    emit(prev, next, (i - 1) / segments, i / segments);
    prev = next;
  }
}

const ALPHA_LINK = [0.17, 0.09];

export interface TreeLinkBuffers extends LinkBuffers {
  shown: number;
  shape: Float32Array;
  flex: Float32Array;
}

/** The links' buffers. Thinned links keep their range with no vertices. */
export function buildTreeLinks(layout: TreeLayout, folders: readonly string[]): TreeLinkBuffers {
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
    plan[k] = treeSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
    vertices += plan[k] * 2;
  }
  const out: TreeLinkBuffers = {
    position: new Float32Array(vertices * 3),
    alpha: new Float32Array(vertices),
    ranges: [],
    shown,
    shape: new Float32Array(vertices),
    flex: new Float32Array(vertices),
  };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(8 / Math.max(degree[a], degree[b], 1)), 0.4, 1);
    const rest = ALPHA_LINK[folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      eachTreeSegment(
        layout,
        a,
        b,
        (p, q, ta, tb) => {
          for (const [point, t] of [[p, ta], [q, tb]] as const) {
            out.position.set(point, v * 3);
            out.shape[v] = 1 - 0.55 * Math.sin(Math.PI * t);
            out.alpha[v] = rest * out.shape[v];
            out.flex[v] = layout.flex[a] + (layout.flex[b] - layout.flex[a]) * t;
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

/* ---------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the tree on Full (Calm: twice as long). */
  turn: 150,
  /** Seconds a gust takes to cross the crown on Full (Calm: twice as long). */
  gust: 3.8,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
  /** Seconds for the hover value to ease to 1 and back. */
  hover: 0.28,
};

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/** Moves value toward target at a rate that takes `seconds` to cross 0..1, never overshooting. */
export function approach(value: number, target: number, dt: number, seconds: number): number {
  const step = dt / Math.max(1e-6, seconds);
  return value < target ? Math.min(target, value + step) : Math.max(target, value - step);
}

/**
 * A world direction (an angle in the xz plane, from +x toward +z) in the tree's own frame, when the tree has
 * turned by `turn` radians about the vertical (three.js rotation.y: it carries local (x, z) to world
 * (x cos + z sin, -x sin + z cos)).
 */
export function localWind(worldAngle: number, turn: number): [number, number] {
  const a = worldAngle + turn;
  return [Math.cos(a), Math.sin(a)];
}
