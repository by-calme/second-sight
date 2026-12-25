// The Horizon design's pure maths: a black hole drawn as the physics draws it, in white hairlines on black.
// A perfectly black shadow, a photon ring of tight concentric hairlines hugging it, an accretion disk seen
// nearly edge-on (hundreds of flowing orbital streamlines, thinning outward, the approaching side brighter),
// the far side of the disk bent over the top and under the bottom of the shadow by gravitational lensing, and
// a faint star field whose nearest stars are stretched into short tangential arcs. No three.js and no DOM
// here, so the tests run it in plain node. There is no motion in this design at all: everything below is a
// fixed function of the vault seed and the camera.
//
// World units: the hole sits at the origin and the disk lies in the XZ plane (+Y is its spin axis). The
// Schwarzschild radius is RS; the shadow (the capture cross-section, 2.6 RS) is SHADOW; the disk's inner edge
// is the innermost stable orbit, 3 RS.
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
export const TAU = 2 * Math.PI;

export const RS = 11.5;
/** The lens strength: a source z behind the hole at lateral offset rho is imaged at b with b^2 - rho b - LENS_K z = 0. */
export const LENS_K = 26;
/** The lens is a little weaker for gas further out, so the lensed arches stay bands hugging the shadow, not domes. */
export const lensStrength = (r: number): number => LENS_K * (R_IN / Math.max(r, R_IN)) ** 0.85;
/** Radius of the shadow (2.6 RS). The photon ring hugs it. */
export const SHADOW = 30;
/** Inner edge of the disk: the innermost stable circular orbit, 3 RS. */
export const R_IN = 3 * RS;
export const R_OUT = 185;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const BH_RADIUS = 520;
/** The opening view looks down this far from the disk's plane (an inclination of 80 degrees). */
export const ELEVATION = 10 * DEG;
/** The lensed images keep a small tilt even when seen exactly edge-on, so the arches stay arches. */
export const VIRTUAL_TILT = 0.07;
/** Notes float this far above their streamline. */
export const NOTE_LIFT = 0.35;
export const LINE_COUNT = 340;
export const LINE_SEGMENTS = 288;
export const RING_COUNT = 7;

/* --------------------------------------------------------------------------- the view */

export interface Frame {
  /** Unit vector from the hole to the camera. */
  view: Vec3;
  /** The screen's axes across the plane through the hole (the lensed images are laid out in it). */
  right: Vec3;
  up: Vec3;
  /** +1 when the camera is above the disk's plane (or edge-on), -1 below. */
  sgn: number;
  /** +1 when the screen's right side is the one approaching us (the disk turns counter-clockwise seen from +Y). */
  side: number;
}

const norm = (v: number[]): number[] => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** The frame the lensed arcs face: round the view axis, with "up" turned to the disk's own axis. */
export function viewFrame(eye: ArrayLike<number>, camUp: ArrayLike<number> = [0, 1, 0]): Frame {
  const len = Math.hypot(eye[0], eye[1], eye[2]);
  const v = len < 1e-9 ? [0, 0, 1] : [eye[0] / len, eye[1] / len, eye[2] / len];
  let u = [-v[1] * v[0], 1 - v[1] * v[1], -v[1] * v[2]];
  if (Math.hypot(u[0], u[1], u[2]) < 0.02) {
    // Seen from straight above or below: take the camera's own up.
    const d = camUp[0] * v[0] + camUp[1] * v[1] + camUp[2] * v[2];
    u = [camUp[0] - d * v[0], camUp[1] - d * v[1], camUp[2] - d * v[2]];
    if (Math.hypot(u[0], u[1], u[2]) < 1e-6) u = [0, 0, -1];
  }
  u = norm(u);
  // right = (-v) x up
  const r = norm([-(v[1] * u[2] - v[2] * u[1]), -(v[2] * u[0] - v[0] * u[2]), -(v[0] * u[1] - v[1] * u[0])]);
  return {
    view: [v[0], v[1], v[2]],
    right: [r[0], r[1], r[2]],
    up: [u[0], u[1], u[2]],
    sgn: v[1] >= 0 ? 1 : -1,
    side: r[2] * v[0] - r[0] * v[2] >= 0 ? 1 : -1,
  };
}

/**
 * Where a point of the disk's frame appears. In front of the hole (nearer than the plane through it) it is
 * itself. Behind the hole its light is bent round it (a point-mass lens): the outer image of a source at lateral
 * offset rho and depth z lies at b = (rho + sqrt(rho^2 + 4 K z)) / 2 on the same side, in the plane through the
 * hole facing the camera. At z = 0 this is continuous with the unlensed point.
 */
export function lensPoint(p: ArrayLike<number>, f: Frame, out: number[] = [0, 0, 0]): number[] {
  const sx = p[0] * f.right[0] + p[1] * f.right[1] + p[2] * f.right[2];
  const sy = p[0] * f.up[0] + p[1] * f.up[1] + p[2] * f.up[2];
  const z = -(p[0] * f.view[0] + p[1] * f.view[1] + p[2] * f.view[2]);
  if (z <= 0) {
    out[0] = p[0];
    out[1] = p[1];
    out[2] = p[2];
    return out;
  }
  const sy2 = sy + z * VIRTUAL_TILT * f.sgn;
  const rho = Math.hypot(sx, sy2);
  const b = 0.5 * (rho + Math.sqrt(rho * rho + 4 * lensStrength(Math.hypot(p[0], p[2])) * z));
  const dx = rho > 1e-4 ? sx / rho : 0;
  const dy = rho > 1e-4 ? sy2 / rho : f.sgn;
  const qx = dx * b;
  const qy = dy * b;
  out[0] = f.right[0] * qx + f.up[0] * qy;
  out[1] = f.right[1] * qx + f.up[1] * qy;
  out[2] = f.right[2] * qx + f.up[2] * qy;
  return out;
}

/** The second, thin image under the bottom of the shadow (the light that went right round the hole). */
export function underPoint(p: ArrayLike<number>, f: Frame, out: number[] = [0, 0, 0]): number[] | null {
  const z = -(p[0] * f.view[0] + p[1] * f.view[1] + p[2] * f.view[2]);
  if (z <= 0) return null;
  const sx = p[0] * f.right[0] + p[1] * f.right[1] + p[2] * f.right[2];
  const sy = p[0] * f.up[0] + p[1] * f.up[1] + p[2] * f.up[2] + z * VIRTUAL_TILT * f.sgn;
  const rho = Math.hypot(sx, sy);
  const b = 0.5 * (rho + Math.sqrt(rho * rho + 4 * lensStrength(Math.hypot(p[0], p[2])) * z));
  const dx = rho > 1e-4 ? sx / rho : 0;
  const dy = rho > 1e-4 ? sy / rho : f.sgn;
  const rad = SHADOW * 1.018 + Math.max(0, b - SHADOW) * UNDER_SPREAD;
  out[0] = -(f.right[0] * dx + f.up[0] * dy) * rad;
  out[1] = -(f.right[1] * dx + f.up[1] * dy) * rad;
  out[2] = -(f.right[2] * dx + f.up[2] * dy) * rad;
  return out;
}
/** How much of the top arch's height the under arch keeps. */
export const UNDER_SPREAD = 0.22;

/** Orbital speed (fraction of c) at radius r, from the Schwarzschild circular orbit, capped. */
export const orbitSpeed = (r: number): number => clamp(BEAM_BOOST * Math.sqrt(RS / (2 * Math.max(r - RS, 1))), 0, 0.62);
/** The drawing exaggerates the beaming a little, so the far side of the disk still reads as the dim one. */
export const BEAM_BOOST = 1.5;

/**
 * The Doppler beaming gain at radius r for gas moving at an angle whose cosine to the line of sight is cosLos
 * (1 = straight at us): 1 at the innermost approaching edge, down to about 0.3 on the receding side.
 */
export function dopplerGain(r: number, cosLos: number): number {
  const beta = orbitSpeed(r);
  const gamma = 1 / Math.sqrt(1 - beta * beta);
  const D = 1 / (gamma * (1 - beta * cosLos));
  return clamp(DOPPLER_FLOOR + (1 - DOPPLER_FLOOR) * (D ** DOPPLER_POWER / DOPPLER_NORM), 0.05, 1.4);
}
export const DOPPLER_POWER = 3.6;
export const DOPPLER_NORM = 13.6;
export const DOPPLER_FLOOR = 0.08;

/* ------------------------------------------------------------------------ the disk */

/** The streamline radius of line i of n: denser toward the hot inner edge, thinning outward. */
export function lineRadius(i: number, n = LINE_COUNT): number {
  const u = (i + 0.5) / n;
  return R_IN + (R_OUT - R_IN) * u ** 1.15;
}

const hash = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const BAND = 6; // radial width of a turbulence band, world units
const BANDS = Math.ceil((R_OUT - R_IN) / BAND) + 2;

export interface Turb {
  /** Radial wobble of the streamline, world units. */
  dr: number;
  /** Lift out of the plane. */
  dy: number;
  /** Brightness along the line, 0.18 to 1. */
  glow: number;
}

/** The gentle turbulence: each band of lines flows in step, bands blend into their neighbours, so no line ever crosses another. */
export function makeTurbulence(seed: number): (r0: number, phi: number, out?: Turb) => Turb {
  const rnd = streamFor(seed, "blackhole:turbulence");
  const band = Array.from({ length: BANDS }, () => ({
    m1: 2 + Math.floor(rnd() * 7),
    m2: 9 + Math.floor(rnd() * 12),
    m3: 3 + Math.floor(rnd() * 9),
    m4: 11 + Math.floor(rnd() * 16),
    m5: 2 + Math.floor(rnd() * 6),
    p: [rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU, rnd() * TAU],
    k: (0.03 + 0.04 * rnd()) * (rnd() < 0.5 ? -1 : 1),
    a: 0.8 + 0.4 * rnd(),
  }));
  const eval1 = (b: (typeof band)[number], r0: number, phi: number): [number, number, number] => {
    const dr = b.a * (Math.sin(b.m1 * phi + b.p[0] + b.k * r0) + 0.55 * Math.sin(b.m2 * phi + b.p[1] + 2.1 * b.k * r0));
    const dy = Math.sin(b.m5 * phi + b.p[4] + 0.7 * b.k * r0);
    const g = 0.6 * Math.sin(b.m3 * phi + b.p[2] + 1.4 * b.k * r0) + 0.4 * Math.sin(b.m4 * phi + b.p[3] + 2.6 * b.k * r0);
    return [dr, dy, g];
  };
  return (r0, phi, out = { dr: 0, dy: 0, glow: 1 }) => {
    const t = Math.max(0, (r0 - R_IN) / BAND);
    const b0 = Math.floor(t);
    const f = smoothstep(0, 1, t - b0);
    const a = eval1(band[b0], r0, phi);
    const b = eval1(band[b0 + 1], r0, phi);
    const amp = 0.3 + 0.0048 * r0;
    out.dr = amp * (a[0] + (b[0] - a[0]) * f);
    const flare = 0.16 + 0.006 * r0;
    out.dy = flare * (a[1] + (b[1] - a[1]) * f);
    const g = 0.5 + 0.5 * (a[2] + (b[2] - a[2]) * f);
    out.glow = 0.18 + 0.82 * clamp(g, 0, 1) ** 1.15;
    return out;
  };
}

export interface DiskSet {
  /** Three a vertex, in the disk's frame. */
  pos: Float32Array;
  alpha: Float32Array;
  index: Uint32Array;
  lines: number;
  radii: Float32Array;
}

/** The resting brightness of a streamline at radius r0 (before beaming): hot and bright inside, thin and faint outside. */
export function lineBrightness(r0: number): number {
  const u = clamp((r0 - R_IN) / (R_OUT - R_IN), 0, 1);
  const gaps = [0.19, 0.43, 0.66].reduce((s, g) => s * (1 - 0.85 * Math.exp(-(((u - g) / 0.016) ** 2))), 1);
  return 4.8 * (R_IN / r0) ** 0.45 * (1 - 0.5 * smoothstep(0.35, 1, u)) * (1 - 0.9 * smoothstep(0.86, 1, u)) * gaps;
}

/** The disk's streamlines: closed loops about the spin axis, each bent by the turbulence and given a brightness that streaks along it. */
export function buildDisk(seed: number): DiskSet {
  const turb = makeTurbulence(seed);
  const rnd = streamFor(seed, "blackhole:lines");
  const n = LINE_COUNT;
  const S = LINE_SEGMENTS;
  const pos = new Float32Array(n * (S + 1) * 3);
  const alpha = new Float32Array(n * (S + 1));
  const index = new Uint32Array(n * S * 2);
  const radii = new Float32Array(n);
  const t: Turb = { dr: 0, dy: 0, glow: 1 };
  let v = 0;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const r0 = lineRadius(i, n);
    radii[i] = r0;
    // Every 23rd line is a bright hairline across the band: the engraver's marker lines.
    const base = lineBrightness(r0) * (0.85 + 0.3 * rnd()) * (i % 23 === 11 ? 1.9 : 1);
    const first = v;
    for (let s = 0; s <= S; s++) {
      const phi = ((s % S) / S) * TAU;
      turb(r0, phi, t);
      const r = r0 + t.dr;
      pos[v * 3] = r * Math.cos(phi);
      pos[v * 3 + 1] = t.dy;
      pos[v * 3 + 2] = r * Math.sin(phi);
      alpha[v] = base * t.glow;
      v++;
    }
    for (let s = 0; s < S; s++) {
      index[k++] = first + s;
      index[k++] = first + s + 1;
    }
  }
  return { pos, alpha, index, lines: n, radii };
}

/* ------------------------------------------------------------- photon ring and stars */

export interface BillboardSet {
  /** Angle about the view axis (0 = screen right, counter-clockwise), and radius, per vertex. */
  ang: Float32Array;
  rad: Float32Array;
  alpha: Float32Array;
  /** 1 on the photon ring (it takes the beaming), 0 on stars. */
  dop: Float32Array;
  index: Uint32Array;
}

const RING_ALPHA = [0.95, 0.8, 0.66, 0.54, 0.44, 0.36, 0.28];
export const RING_SEGMENTS = 256;

export function ringRadius(k: number): number {
  return SHADOW * (1.012 + 0.0068 * k + 0.0009 * k * k);
}

/** The photon ring: several tight concentric hairlines hugging the shadow, the innermost brightest. */
export function buildRing(): BillboardSet {
  const S = RING_SEGMENTS;
  const n = RING_COUNT * (S + 1);
  const out: BillboardSet = { ang: new Float32Array(n), rad: new Float32Array(n), alpha: new Float32Array(n), dop: new Float32Array(n).fill(1), index: new Uint32Array(RING_COUNT * S * 2) };
  let v = 0;
  let k = 0;
  for (let c = 0; c < RING_COUNT; c++) {
    const first = v;
    for (let s = 0; s <= S; s++) {
      out.ang[v] = (s / S) * TAU;
      out.rad[v] = ringRadius(c);
      out.alpha[v] = RING_ALPHA[c];
      v++;
    }
    for (let s = 0; s < S; s++) {
      out.index[k++] = first + s;
      out.index[k++] = first + s + 1;
    }
  }
  return out;
}

export const STAR_ARCS = 190;
const ARC_SEGMENTS = 6;

/** Stars near the hole: short tangential arcs, longer and brighter the nearer the shadow (lensing smears them round it). */
export function buildStarArcs(seed: number): BillboardSet {
  const rnd = streamFor(seed, "blackhole:arcs");
  const n = STAR_ARCS * (ARC_SEGMENTS + 1);
  const out: BillboardSet = { ang: new Float32Array(n), rad: new Float32Array(n), alpha: new Float32Array(n), dop: new Float32Array(n), index: new Uint32Array(STAR_ARCS * ARC_SEGMENTS * 2) };
  let v = 0;
  let k = 0;
  for (let a = 0; a < STAR_ARCS; a++) {
    const b0 = SHADOW * Math.sqrt(1.6 + (9 - 1.6) * rnd());
    const psi = rnd() * TAU;
    const near = (SHADOW / b0) ** 2;
    const half = clamp(0.02 + 0.4 * near * (0.5 + rnd()), 0.02, 0.36);
    const al = (0.08 + 0.22 * rnd()) * (0.5 + 0.7 * near ** 0.5);
    const first = v;
    for (let s = 0; s <= ARC_SEGMENTS; s++) {
      const u = s / ARC_SEGMENTS - 0.5;
      out.ang[v] = psi + u * 2 * half;
      out.rad[v] = b0;
      // The ends thin out.
      out.alpha[v] = al * (1 - 0.7 * (2 * Math.abs(u)) ** 2);
      v++;
    }
    for (let s = 0; s < ARC_SEGMENTS; s++) {
      out.index[k++] = first + s;
      out.index[k++] = first + s + 1;
    }
  }
  return out;
}

export interface FarStars {
  pos: Float32Array;
  size: Float32Array;
  bright: Float32Array;
}
export const FAR_STARS = 1500;
export const STAR_DISTANCE = 3600;

/** The faint background: points on a far sphere, mostly dim. */
export function buildFarStars(seed: number): FarStars {
  const rnd = streamFor(seed, "blackhole:stars");
  const pos = new Float32Array(FAR_STARS * 3);
  const size = new Float32Array(FAR_STARS);
  const bright = new Float32Array(FAR_STARS);
  for (let i = 0; i < FAR_STARS; i++) {
    const y = 2 * rnd() - 1;
    const a = rnd() * TAU;
    const c = Math.sqrt(1 - y * y);
    pos[i * 3] = c * Math.cos(a) * STAR_DISTANCE;
    pos[i * 3 + 1] = y * STAR_DISTANCE;
    pos[i * 3 + 2] = c * Math.sin(a) * STAR_DISTANCE;
    const m = rnd();
    bright[i] = 0.16 + 0.55 * m ** 3;
    size[i] = 1.2 + 1.1 * m ** 4;
  }
  return { pos, size, bright };
}

/* ----------------------------------------------------------------------- layout */

export interface BlackholeLayout extends Layout {
  regions: (Region & { name: string })[];
  /** Orbit radius (the streamline's) and angle of each note, in the disk's frame. */
  rad: Float32Array;
  phi: Float32Array;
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
const A1 = 1 / PLASTIC;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const wrapPi = (d: number): number => ((((d + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** The position of a note on the streamline nearest to orbit radius r, at angle phi. */
export function onStreamline(turb: (r0: number, phi: number, out?: Turb) => Turb, r: number, phi: number, out: number[] = [0, 0, 0]): number[] {
  const i = clamp(Math.round(((r - R_IN) / (R_OUT - R_IN)) ** (1 / 1.15) * LINE_COUNT - 0.5), 0, LINE_COUNT - 1);
  const r0 = lineRadius(i);
  const t = turb(r0, phi);
  const rr = r0 + t.dr;
  out[0] = rr * Math.cos(phi);
  out[1] = t.dy + NOTE_LIFT;
  out[2] = rr * Math.sin(phi);
  return out;
}

export function computeBlackholeLayout(graph: GraphData, seed: number): BlackholeLayout {
  const { nodes, links } = graph;
  const n = nodes.length;
  const turb = makeTurbulence(seed);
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
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const rad = new Float32Array(n);
  const phi = new Float32Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: BlackholeLayout["regions"] = [];
  const anchors: RegionAnchor[] = [];

  const area = Math.PI * (R_OUT * R_OUT - R_IN * R_IN);
  const spacing = n > 0 ? Math.sqrt(area / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `blackhole:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const tmp = [0, 0, 0];
  const put = (i: number, r: number, angle: number): void => {
    onStreamline(turb, r, angle, tmp);
    positions.set(tmp, i * 3);
    rad[i] = Math.hypot(tmp[0], tmp[2]);
    phi[i] = angle;
  };

  // The core: the unfiled notes take the innermost orbits all the way round, the best linked closest in.
  const coreWidth = hasCore ? clamp(8 + 1.6 * rootCount, 14, 46) : 0;
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const start = streamFor(seed, "blackhole:core")() * TAU;
    list.forEach((i, k) => {
      const r = R_IN + 5 + coreWidth * Math.sqrt((k + 0.5) / m);
      put(i, r, start + k * GOLDEN);
    });
  }

  // The rest: folders are wedges of the disk (the biggest first, each as wide as its share), and the more
  // links a note has, the closer in its orbit.
  const fieldNotes = groups.flatMap((g) => members.get(g.folder)!);
  const m = fieldNotes.length;
  const rank = new Map<number, number>();
  byLinks(fieldNotes).forEach((i, k) => rank.set(i, k));
  const rA = R_IN + (hasCore ? coreWidth + 12 : 7);
  const rB = R_OUT - 14;
  const total = Math.max(1, m);
  const wedgeStart = streamFor(seed, "blackhole:wedges")() * TAU;
  let at = wedgeStart;
  groups.forEach((group, g) => {
    const share = group.count / total;
    const width = TAU * share;
    const a0 = at;
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `blackhole-wedge:${group.folder}`);
    const o1 = rnd();
    list.forEach((i, k) => {
      const t = ((rank.get(i) ?? 0) + 0.5) / total;
      const r = rA + (rB - rA) * t ** 0.85;
      const angle = a0 + width * (0.04 + 0.92 * ((o1 + 0.5 + k * A1) % 1));
      put(i, r, angle);
      regionIndex[i] = g;
    });
    const mid = a0 + width / 2;
    const meanR = list.reduce((s, i) => s + rad[i], 0) / Math.max(1, list.length);
    const p = onStreamline(turb, meanR, mid);
    regions.push({ folder: group.folder, count: group.count, r0: rA, r1: rB, a0, a1: a0 + width, name: group.folder });
    anchors.push({ folder: group.folder, label: group.folder === "" ? "Root" : group.folder, count: group.count, color: toHex(0.58 + 0.36 * ((g * 0.61803398875) % 1)), position: [p[0], p[1] + 2.5, p[2]] });
    at += width;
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

  if (hasCore) {
    const p = onStreamline(turb, R_IN + 5 + coreWidth * 0.5, 0.4);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [p[0], p[1] + 2.5, p[2]] });
  }

  return {
    radius: BH_RADIUS,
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
    rad,
    phi,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
  };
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

export function blackholeSegments(layout: BlackholeLayout, a: number, b: number, share = 1): number {
  const dphi = Math.abs(wrapPi(layout.phi[b] - layout.phi[a]));
  return clamp(Math.round((3 + dphi / (7 * DEG) + Math.abs(layout.rad[b] - layout.rad[a]) / 14) * share), 3, 26);
}

/**
 * Calls emit once per segment of the link from note a to note b: a spiral between their two orbits the short way
 * round (so a link never crosses the hole), lifted a little at its middle. Points are in the disk's frame.
 */
export function eachBlackholeSegment(layout: BlackholeLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = blackholeSegments(layout, a, b)): void {
  const P = layout.positions;
  const ra = layout.rad[a];
  const rb = layout.rad[b];
  const pa = layout.phi[a];
  const d = wrapPi(layout.phi[b] - pa);
  const lift = 0.9 + 0.012 * Math.abs(d) * (ra + rb);
  const at = (t: number): number[] => {
    const r = ra + (rb - ra) * t;
    const ang = pa + d * t;
    const y = P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t + lift * Math.sin(Math.PI * t) * 0.35;
    return [r * Math.cos(ang), y, r * Math.sin(ang)];
  };
  let prev = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]] : at(i / segments);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.2, 0.11, 0.08]; // within a folder, between folders, to the core

/** The links' buffers. Thinned links keep their range with no vertices. shape: long links fade toward their middle. */
export function buildBlackholeLinks(layout: BlackholeLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = blackholeSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      const dip = 0.7 * smoothstep(0.4, 2.4, Math.abs(wrapPi(layout.phi[b] - layout.phi[a])));
      const segments = plan[k];
      let j = 0;
      eachBlackholeSegment(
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

/** Which folder lies nearest a screen point, among notes the screen shows: used for region picking. */
export function nearestFolder(points: ReadonlyArray<{ x: number; y: number; folder: string }>, x: number, y: number, reach: number): string | null {
  let best: string | null = null;
  let bestD = reach;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) {
      bestD = d;
      best = p.folder;
    }
  }
  return best;
}
