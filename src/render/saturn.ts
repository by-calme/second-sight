// The Cronus design's pure maths: the oblate globe (polar radius 0.902 of equatorial), its wide calm bands as
// streamlines of latitude, the north-polar hexagon (nested hexagonal streamlines round a small vortex), the rings
// as hundreds of concentric hairlines with the real radial structure (D, C, B, the Cassini Division, A with the
// Encke Gap, the thin F ring), the moons, and the layout of notes on bands and ring zones. No three.js and no
// DOM here, so the tests run it in plain node.
// World units: the equatorial radius is SAT_A; +Y is the polar axis (and the ring normal) in the globe's own
// frame. The scene tilts that frame 27 degrees toward the viewer and turns the globe west to east.
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";
// The Jove design's generic helpers (never edited here, only imported).
// @ts-ignore TS5097
import { clamp, DEG, driftAt, eastAt, LINK_LIMIT, orbitPoints, smoothstep, springStep, stepPhases, thinLinks, unit } from "./jupiter.ts";
import type { StreamlineSet } from "./jupiter";

export { clamp, DEG, driftAt, eastAt, LINK_LIMIT, orbitPoints, smoothstep, springStep, stepPhases, thinLinks, unit };
export type { StreamlineSet };

/** Equatorial radius, and the polar radius: Saturn is flattened by 9.8%. */
export const SAT_A = 100;
export const SAT_B = 90.2;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const SAT_RADIUS = 760;
/** The north pole leans this far toward the viewer, so the rings open. */
export const TILT = 27 * DEG;
/** Notes float this far above the surface. */
export const NOTE_LIFT = 0.9;
export const LIFTS = { graticule: 0.25, band: 0.45, polar: 0.55 };
/** Line slots for the band streamlines (the shader keeps one phase per line, four to a uniform). */
export const LINE_SLOTS = 256;
export const UNIT_DEG = (SAT_A * Math.PI) / 180;

/* ------------------------------------------------------------------- the spheroid */

/** The point of the spheroid whose outward normal is n (unit), lifted by `lift` along it. */
export function surfaceAt(n: ArrayLike<number>, lift = 0, out: number[] = [0, 0, 0]): number[] {
  const A2 = SAT_A * SAT_A;
  const B2 = SAT_B * SAT_B;
  const k = 1 / Math.sqrt(A2 * (n[0] * n[0] + n[2] * n[2]) + B2 * n[1] * n[1]);
  out[0] = A2 * n[0] * k + n[0] * lift;
  out[1] = B2 * n[1] * k + n[1] * lift;
  out[2] = A2 * n[2] * k + n[2] * lift;
  return out;
}

/** The outward unit normal at any point (the gradient of the spheroid's equation). */
export function normalAt(x: number, y: number, z: number, out: number[] = [0, 0, 0]): number[] {
  const nx = x / (SAT_A * SAT_A);
  const ny = y / (SAT_B * SAT_B);
  const nz = z / (SAT_A * SAT_A);
  const len = Math.hypot(nx, ny, nz) || 1;
  out[0] = nx / len;
  out[1] = ny / len;
  out[2] = nz / len;
  return out;
}

/** Longitude and planetographic latitude (degrees) under a point of the globe's frame. */
export function lonLat(x: number, y: number, z: number): [number, number] {
  const n = normalAt(x, y, z);
  return [Math.atan2(n[0], n[2]) / DEG, Math.atan2(n[1], Math.hypot(n[0], n[2])) / DEG];
}

/** The radius of the spheroid along a unit direction from its centre. */
export const radiusAlong = (d: ArrayLike<number>): number => 1 / Math.sqrt((d[0] * d[0] + d[2] * d[2]) / (SAT_A * SAT_A) + (d[1] * d[1]) / (SAT_B * SAT_B));

const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180;

export interface LineSet {
  pos: number[];
  alpha: number[];
}

function addPath(set: LineSet, lonlat: readonly number[], lift: number, alpha: number): void {
  const n = lonlat.length / 2;
  let prev = surfaceAt(unit(lonlat[0], lonlat[1]), lift);
  for (let i = 1; i < n; i++) {
    const next = surfaceAt(unit(lonlat[i * 2], lonlat[i * 2 + 1]), lift);
    if (!(Math.abs(lonlat[i * 2 + 1]) >= 89.99 && Math.abs(lonlat[i * 2 - 1]) >= 89.99)) {
      set.pos.push(prev[0], prev[1], prev[2], next[0], next[1], next[2]);
      set.alpha.push(alpha, alpha);
    }
    prev = next;
  }
}

/** The faint structure layer: the equator and a parallel every 30 degrees, a meridian every 30. */
export function buildGraticule(): LineSet {
  const set: LineSet = { pos: [], alpha: [] };
  for (let lat = -60; lat <= 60; lat += 30) {
    const pts: number[] = [];
    for (let lon = -180; lon <= 180; lon += 3) pts.push(lon, lat);
    addPath(set, pts, LIFTS.graticule, lat === 0 ? 0.1 : 0.06);
  }
  for (let lon = -180; lon < 180; lon += 30) {
    const pts: number[] = [];
    for (let lat = -90; lat <= 90; lat += 3) pts.push(lon, lat);
    addPath(set, pts, LIFTS.graticule, 0.06);
  }
  return set;
}

/* -------------------------------------------------------------------------- bands */

export interface BandDef {
  name: string;
  /** Latitude edges, degrees: north edge `top`, south edge `bottom`. */
  top: number;
  bottom: number;
  kind: "zone" | "belt" | "polar";
  /** Relative drift against the surface, degrees a second (neighbours run opposite ways). */
  speed: number;
}

/** Wide, calm bands from the north pole to the south pole; the equatorial zone is broad and runs fastest. */
export const BANDS: readonly BandDef[] = [
  { name: "North polar region", top: 90, bottom: 70, kind: "polar", speed: -0.35 },
  { name: "North polar belt", top: 70, bottom: 58, kind: "belt", speed: -0.5 },
  { name: "North temperate zone", top: 58, bottom: 45, kind: "zone", speed: 0.6 },
  { name: "North temperate belt", top: 45, bottom: 32.5, kind: "belt", speed: -0.7 },
  { name: "North tropical zone", top: 32.5, bottom: 20.5, kind: "zone", speed: 0.9 },
  { name: "North equatorial belt", top: 20.5, bottom: 8.5, kind: "belt", speed: -0.8 },
  { name: "Equatorial zone", top: 8.5, bottom: -8.5, kind: "zone", speed: 1.9 },
  { name: "South equatorial belt", top: -8.5, bottom: -20.5, kind: "belt", speed: -0.8 },
  { name: "South tropical zone", top: -20.5, bottom: -32.5, kind: "zone", speed: 0.9 },
  { name: "South temperate belt", top: -32.5, bottom: -45, kind: "belt", speed: -0.7 },
  { name: "South temperate zone", top: -45, bottom: -58, kind: "zone", speed: 0.6 },
  { name: "South polar belt", top: -58, bottom: -70, kind: "belt", speed: -0.5 },
  { name: "South polar region", top: -70, bottom: -90, kind: "polar", speed: -0.35 },
];
/** North of this the polar streamlines (the hexagon) take over; south of the other the lines simply end. */
export const NORTH_LIMIT = 66.4;
export const SOUTH_LIMIT = 85;
/** The edges between bands, northernmost first. */
export const BAND_EDGES: readonly number[] = BANDS.slice(1).map((b) => b.top);
/** Edges the folders' strips snap to (north of the equator; the south mirrors them). */
const SNAP_EDGES = [8.5, 20.5, 32.5, 45, 58, 70];

export function bandIndex(lat: number): number {
  for (let i = 0; i < BANDS.length; i++) if (lat > BANDS[i].bottom) return i;
  return BANDS.length - 1;
}

/** The speeds with a per-vault variation of a fifth either way (never reversing a band). */
export function bandSpeeds(seed: number): number[] {
  const rnd = streamFor(seed, "saturn:speeds");
  return BANDS.map((b) => b.speed * (0.82 + 0.36 * rnd()));
}

const hash = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const SPACING = { zone: 0.62, belt: 1.0, polar: 1.4 };
const BASE_ALPHA = { zone: 0.32, belt: 0.14, polar: 0.2 };
const BASE_AMP = { zone: 0.3, belt: 0.4, polar: 0.7 };

/**
 * The bands as dense streamlines of latitude. Each line is a parallel carrying two gentle travelling waves
 * (low wavenumbers: wide, calm, softly wavy edges) whose speed is its band's drift. Zones are packed closer and
 * drawn brighter than belts. Deterministic per seed. No vortices: the pole has its own streamlines (buildPolar).
 */
export function buildBands(seed: number, speeds: readonly number[] = bandSpeeds(seed)): StreamlineSet {
  const bandList = BANDS.map((b, i) => ({ top: b.top, bottom: b.bottom, speed: speeds[i] }));
  const lon: number[] = [];
  const lat: number[] = [];
  const amp: number[] = [];
  const wave: number[] = [];
  const line: number[] = [];
  const alpha: number[] = [];
  const index: number[] = [];
  const lines: StreamlineSet["lines"] = [];
  const rnd = streamFor(seed, "saturn:bands");
  const sign = BANDS.map((_, i) => (hash(i, 3) < 0.5 ? -1 : 1));
  BANDS.forEach((band, bi) => {
    const top = Math.min(band.top, NORTH_LIMIT);
    const bottom = Math.max(band.bottom, -SOUTH_LIMIT);
    if (top <= bottom) return;
    const count = Math.max(1, Math.round((top - bottom) / SPACING[band.kind]));
    const m1 = 2 + Math.floor(hash(bi, 1) * 4);
    const m2 = 6 + Math.floor(hash(bi, 2) * 6);
    const p1 = hash(bi, 5) * 2 * Math.PI;
    const p2 = hash(bi, 6) * 2 * Math.PI;
    const mid = (top + bottom) / 2;
    for (let j = 0; j < count && lines.length < LINE_SLOTS; j++) {
      const lat0 = bottom + ((j + 0.5) * (top - bottom)) / count;
      const toEdge = Math.min(Math.abs(band.top) < 90 ? Math.abs(band.top - lat0) : Infinity, Math.abs(band.bottom) < 90 ? Math.abs(lat0 - band.bottom) : Infinity);
      const edge = Math.exp(-((toEdge / 1.2) ** 2));
      const slot = lines.length;
      lines.push({ lat: lat0, band: bi, speed: driftAt(lat0, bandList) * DEG });
      const ampBase = (BASE_AMP[band.kind] + 0.5 * edge) * DEG;
      const brightness = BASE_ALPHA[band.kind] * (0.86 + 0.28 * rnd()) * (1 + 0.5 * edge);
      const slant = 0.09 * sign[bi];
      const phase1 = p1 + slant * (lat0 - mid);
      const phase2 = p2 + slant * 2.2 * (lat0 - mid);
      const first = lon.length;
      for (let l = -180; l <= 180 + 1e-9; l += 2) {
        lon.push(l * DEG);
        lat.push(lat0 * DEG);
        amp.push(ampBase);
        wave.push(m1, m2, phase1, phase2);
        line.push(slot);
        alpha.push(brightness);
      }
      for (let k = first; k + 1 < lon.length; k++) index.push(k, k + 1);
    }
  });
  return {
    lon: Float32Array.from(lon),
    lat: Float32Array.from(lat),
    amp: Float32Array.from(amp),
    wave: Float32Array.from(wave),
    line: Float32Array.from(line),
    alpha: Float32Array.from(alpha),
    index: Uint32Array.from(index),
    lines,
  };
}

/** The shader's displaced latitude, in radians (for tests and for the CPU twin of the vertex shader). */
export function waveLat(set: StreamlineSet, v: number, phase: number): number {
  const s1 = Math.sin(set.wave[v * 4] * (set.lon[v] - phase) + set.wave[v * 4 + 2]);
  const s2 = Math.sin(set.wave[v * 4 + 1] * (set.lon[v] - 2 * phase) + set.wave[v * 4 + 3]);
  return set.lat[v] + set.amp[v] * (s1 + 0.45 * s2);
}

/* ------------------------------------------------------------------ polar hexagon */

/** Apothem (colatitude, degrees) of the hexagonal jet's centre line, and of its inner edge. */
export const HEX_JET = 14.2;
export const HEX_INNER = 11.8;
/** How big the hexagon is drawn for a core of m unfiled notes (1 = true size). */
export const hexScale = (m: number): number => clamp(0.2 * Math.sqrt(Math.max(0, m)), 1, 1.3);
/** Radius (degrees of colatitude) of the polar vortex at the centre, for a hexagon scale. */
export const vortexRadius = (scale: number): number => 4.2 * (0.85 + 0.15 * scale);
/** The hexagon's radius factor at an angle: a regular hexagon has this much more reach at a corner than at an edge. */
export const hexFactor = (angle: number): number => {
  const m = ((((angle % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3)) - Math.PI / 6) * 0.93;
  return 0.93 / Math.cos(m);
};

export interface PolarSet {
  lon: Float32Array; // radians
  col: Float32Array; // radians of colatitude (the hexagon's apothem for hexagonal lines)
  hex: Float32Array; // how hexagonal the line is: 1 fully, 0 a circle
  rot: Float32Array; // the vortex's spin multiplier (0 for the hexagon's own lines)
  alpha: Float32Array;
  index: Uint32Array;
}

/**
 * The north pole: nested hexagonal streamlines (the jet in the middle packed closest and brightest, the outer
 * ones relaxing to circles), and a small two-armed vortex at the centre. The scene turns the hexagon slowly.
 */
export function buildPolar(seed: number, scale = 1): PolarSet {
  const lon: number[] = [];
  const col: number[] = [];
  const hex: number[] = [];
  const rot: number[] = [];
  const alpha: number[] = [];
  const index: number[] = [];
  const rnd = streamFor(seed, "saturn:polar");
  const strand = (n: number, lonAt: (t: number) => number, colAt: (t: number) => number, w: number, spin: number, a: (t: number) => number): void => {
    const first = lon.length;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      lon.push(lonAt(t));
      col.push(colAt(t) * DEG);
      hex.push(w);
      rot.push(spin);
      alpha.push(a(t));
    }
    for (let k = first; k + 1 < lon.length; k++) index.push(k, k + 1);
  };
  const apothems: number[] = [];
  for (let a = 23.4; a > 16.5; a -= 1.15) apothems.push(a);
  for (let a = 16.2; a >= 11.7; a -= 0.42) apothems.push(a);
  for (let a = 10.9; a >= 5.2; a -= 0.95) apothems.push(a);
  for (const a0 of apothems) {
    const a = a0 * (1 + (scale - 1) * (1 - smoothstep(14.5, 23.5, a0)));
    const w = smoothstep(3.0, 8.0, a0) * (1 - smoothstep(15.6, 23.6, a0));
    const jet = Math.exp(-(((a0 - HEX_JET + 0.3) / 2.4) ** 2));
    const brightness = (0.13 + 0.36 * jet) * (0.88 + 0.24 * rnd());
    strand(360, (t) => -Math.PI + t * 2 * Math.PI, () => a, w, 0, () => brightness);
  }
  // The small vortex at the pole: two arms winding in, and the outline of its eye.
  const vr = vortexRadius(scale);
  const start = rnd() * 2 * Math.PI;
  for (let arm = 0; arm < 2; arm++) {
    const a0 = start + arm * Math.PI;
    strand(70, (t) => a0 + 1.7 * 2 * Math.PI * t, (t) => 0.35 + (vr - 0.35) * t ** 0.9, 0, 1, (t) => 0.5 * (0.3 + 0.7 * smoothstep(0, 0.15, t)) * (1 - 0.3 * smoothstep(0.7, 1, t)));
  }
  strand(72, (t) => t * 2 * Math.PI, () => vr * 1.06, 0, 0, () => 0.3);
  return {
    lon: Float32Array.from(lon),
    col: Float32Array.from(col),
    hex: Float32Array.from(hex),
    rot: Float32Array.from(rot),
    alpha: Float32Array.from(alpha),
    index: Uint32Array.from(index),
  };
}

/** The CPU twin of the polar vertex shader: where vertex v sits (the globe's frame) for a hexagon phase and a vortex phase. */
export function polarPoint(set: PolarSet, v: number, hexPhase: number, vortexPhase: number, lift = LIFTS.polar): number[] {
  const lonR = set.lon[v] + set.rot[v] * vortexPhase;
  const colat = set.col[v] * (1 + set.hex[v] * (hexFactor(lonR - hexPhase) - 1));
  const s = Math.sin(colat);
  return surfaceAt([s * Math.sin(lonR), Math.cos(colat), s * Math.cos(lonR)], lift);
}

/* --------------------------------------------------------------------- the rings */

/** Ring edges in planet radii (the true ones). */
export const RING = {
  D: [1.111, 1.236],
  C: [1.239, 1.526],
  B: [1.526, 1.951],
  CASSINI: [1.951, 2.025],
  A: [2.025, 2.269],
  F: 2.326,
} as const;
/** The Encke Gap (drawn wider than true, so it reads) and the Keeler Gap, in planet radii. */
export const ENCKE = [2.208, 2.2245] as const;
export const KEELER = [2.2605, 2.2665] as const;
/** The ring opacity table the globe's shader samples to cast the rings' shadow. */
export const RING_TABLE = { min: 1.08, max: 2.35, size: 96 };

const box = (r: number, a: number, b: number, w: number): number => smoothstep(a - w, a + w, r) * (1 - smoothstep(b - w, b + w, r));
const bump = (x: number, c: number, w: number): number => Math.exp(-(((x - c) / w) ** 2));
const noiseParams = new Map<number, number[]>();
function ringNoise(r: number, seed: number): number {
  let p = noiseParams.get(seed);
  if (!p) {
    const rnd = streamFor(seed, "saturn:ringlets");
    p = [];
    for (let k = 0; k < 6; k++) p.push(140 + rnd() * 330, rnd() * 2 * Math.PI);
    noiseParams.set(seed, p);
  }
  let s = 0;
  for (let k = 0; k < 6; k++) s += Math.sin(r * p[k * 2] + p[k * 2 + 1]);
  return clamp(s / 3.2, -1, 1);
}

/**
 * How opaque the rings are at a radius (planet radii), 0 to 1: the faint D ring, the sparse C ring with its
 * plateaus, the bright B ring (ramping up from its inner edge), the nearly empty Cassini Division with a
 * ringlet in it, the A ring with the Encke and Keeler Gaps, and the narrow F ring. Fine ringlets vary per vault.
 */
export function ringOpacity(r: number, seed = 0): number {
  const n = ringNoise(r, seed);
  let o = box(r, RING.D[0], RING.D[1], 0.004) * (0.05 + 0.03 * smoothstep(1.11, 1.236, r) + 0.014 * n);
  const c = 0.13 + 0.07 * smoothstep(1.24, 1.52, r) + 0.1 * bump(r, 1.292, 0.014) + 0.08 * bump(r, 1.47, 0.02) - 0.07 * bump(r, 1.4, 0.012) + 0.05 * n;
  o = Math.max(o, box(r, RING.C[0], RING.C[1], 0.003) * clamp(c, 0.02, 1) * (1 - 0.85 * bump(r, 1.4505, 0.003)));
  const b = (0.4 + 0.55 * smoothstep(1.526, 1.67, r)) * (1 - 0.3 * bump(r, 1.8, 0.035)) * (1 - 0.16 * smoothstep(1.86, 1.95, r)) + 0.12 * n;
  o = Math.max(o, box(r, RING.B[0], RING.B[1], 0.003) * clamp(b, 0.2, 1));
  const x = 0.04 + 0.14 * bump(r, 1.99, 0.005) + 0.07 * bump(r, 1.965, 0.004) + 0.02 * n;
  o = Math.max(o, box(r, RING.CASSINI[0] + 0.004, RING.CASSINI[1] - 0.004, 0.003) * clamp(x, 0, 1));
  const a = (0.62 - 0.1 * smoothstep(2.1, 2.27, r) + 0.07 * n) * (1 - box(r, ENCKE[0], ENCKE[1], 0.0012)) * (1 - box(r, KEELER[0], KEELER[1], 0.0008));
  o = Math.max(o, box(r, RING.A[0], RING.A[1], 0.003) * clamp(a, 0, 1));
  o = Math.max(o, 0.5 * bump(r, RING.F, 0.0035));
  return clamp(o, 0, 1);
}

/** The opacity at evenly spaced radii: what the globe's shader samples for the rings' shadow. */
export function ringTable(seed: number): Float32Array {
  const out = new Float32Array(RING_TABLE.size);
  for (let i = 0; i < RING_TABLE.size; i++) out[i] = ringOpacity(RING_TABLE.min + ((RING_TABLE.max - RING_TABLE.min) * i) / (RING_TABLE.size - 1), seed);
  return out;
}

export interface RingSet {
  /** World radius, base alpha and a per-line phase for the spokes, one per line. */
  radius: Float32Array;
  alpha: Float32Array;
  phase: Float32Array;
  /** 0 D, 1 C, 2 B, 3 Cassini, 4 A, 5 F */
  zone: Uint8Array;
}

const ZONES = [
  { range: RING.D, count: 10, gain: 0.2, floor: 0.03 },
  { range: RING.C, count: 46, gain: 0.27, floor: 0.0 },
  { range: RING.B, count: 100, gain: 0.5, floor: 0.0 },
  { range: RING.CASSINI, count: 5, gain: 0.1, floor: 0.02 },
  { range: RING.A, count: 70, gain: 0.42, floor: 0.0 },
] as const;

/**
 * Hundreds of concentric hairlines. Each zone's lines are spaced by its own opacity (the quantiles of the
 * zone's opacity profile), so the bright B ring is packed close, the C ring sparse, and the gaps are empty.
 * Brightness follows opacity. Deterministic per seed.
 */
export function buildRings(seed: number): RingSet {
  const radius: number[] = [];
  const alpha: number[] = [];
  const phase: number[] = [];
  const zone: number[] = [];
  const rnd = streamFor(seed, "saturn:rings");
  ZONES.forEach((z, zi) => {
    const [a, b] = z.range;
    const N = 800;
    const cum = new Float64Array(N + 1);
    const dens = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      dens[i] = ringOpacity(a + ((i + 0.5) / N) * (b - a), seed) + z.floor;
      cum[i + 1] = cum[i] + dens[i];
    }
    const total = cum[N];
    if (total <= 0) return;
    let i = 0;
    for (let j = 0; j < z.count; j++) {
      const target = ((j + 0.5) / z.count) * total;
      while (i < N - 1 && cum[i + 1] < target) i++;
      const f = dens[i] > 0 ? (target - cum[i]) / dens[i] : 0.5;
      const r = a + ((i + clamp(f, 0, 1)) / N) * (b - a);
      const op = ringOpacity(r, seed);
      if (op < 0.012 && z.floor === 0) continue;
      radius.push(r * SAT_A);
      alpha.push(clamp((0.6 + 0.4 * op) * z.gain * (0.8 + 0.4 * rnd()), 0.025, 0.6));
      phase.push(rnd() * 2 * Math.PI);
      zone.push(zi);
    }
  });
  // The F ring: three thin strands.
  for (const [dr, al] of [[-0.0042, 0.34], [0, 0.5], [0.0044, 0.3]] as const) {
    radius.push((RING.F + dr) * SAT_A);
    alpha.push(al);
    phase.push(rnd() * 2 * Math.PI);
    zone.push(5);
  }
  return { radius: Float32Array.from(radius), alpha: Float32Array.from(alpha), phase: Float32Array.from(phase), zone: Uint8Array.from(zone) };
}

/** The rings' angular speed (radians a second) at a radius in planet radii: Keplerian, so inner lines run faster. */
export const ringOmega = (rr: number): number => ((2 * Math.PI) / MOTION.ring) * (1.75 / rr) ** 1.5;

/** The CPU twin of the ring shader's brightness ripple (the spokes): a factor near 1 for a line at theta and a clock in seconds. */
export function ringRipple(radius: number, theta: number, phase: number, clock: number): number {
  const rr = radius / SAT_A;
  const th = theta - ringOmega(rr) * clock;
  const amp = 0.22 + 0.2 * smoothstep(1.5, 1.6, rr) * (1 - smoothstep(1.95, 2.0, rr));
  return 1 + amp * (0.6 * Math.sin(5 * th + phase) + 0.4 * Math.sin(11 * th + 2 * phase + 1.3));
}

/** The sun, a unit vector in the ring frame: in front and to the left, a little below the ring plane. Its light casts the shadows. */
export const SUN: Vec3 = (() => {
  const e = -16 * DEG;
  const hx = -0.55;
  const hz = 0.835;
  const l = Math.hypot(hx, hz);
  return [(Math.cos(e) * hx) / l, Math.sin(e), (Math.cos(e) * hz) / l] as Vec3;
})();

/** How far into the planet's shadow a point of the ring plane is: 0 lit, 1 dark (soft edge). p in the ring frame (x, z). */
export function planetShadow(x: number, z: number): number {
  const k = SAT_A / SAT_B;
  const sx = SUN[0];
  const sy = SUN[1] * k;
  const sz = SUN[2];
  const a = sx * sx + sy * sy + sz * sz;
  const b = x * sx + z * sz;
  if (b >= 0) return 0;
  const d = Math.sqrt(Math.max(0, x * x + z * z - (b * b) / a));
  return 1 - smoothstep(SAT_A - 2, SAT_A + 2, d);
}

/** How strongly the rings shade a point of the globe (its own frame, sun in the same frame): 0 clear, up to the rings' opacity. */
export function ringShadow(p: ArrayLike<number>, sun: ArrayLike<number>, seed = 0): number {
  if (p[1] * sun[1] >= 0) return 0;
  const t = -p[1] / sun[1];
  const rr = Math.hypot(p[0] + sun[0] * t, p[2] + sun[2] * t) / SAT_A;
  if (rr < RING_TABLE.min || rr > RING_TABLE.max) return 0;
  const n = normalAt(p[0], p[1], p[2]);
  const lit = smoothstep(-0.05, 0.15, n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]);
  return ringOpacity(rr, seed) * lit;
}

/** Does a ring (B or A, the opaque ones) lie between the eye and a point? Both in the globe's frame (the ring plane is y = 0). */
export function ringBlocks(eye: ArrayLike<number>, p: ArrayLike<number>): boolean {
  if (eye[1] * p[1] >= 0) return false;
  const t = eye[1] / (eye[1] - p[1]);
  if (t <= 0 || t >= 1) return false;
  const rr = Math.hypot(eye[0] + t * (p[0] - eye[0]), eye[2] + t * (p[2] - eye[2])) / SAT_A;
  return (rr >= RING.B[0] && rr <= RING.B[1]) || (rr >= RING.A[0] && rr <= RING.A[1]);
}

/** Does the planet lie between the eye and a point outside it? Both in the globe's frame. */
export function planetBlocks(eye: ArrayLike<number>, p: ArrayLike<number>): boolean {
  const k = SAT_A / SAT_B;
  const ex = eye[0];
  const ey = eye[1] * k;
  const ez = eye[2];
  const dx = p[0] - ex;
  const dy = p[1] * k - ey;
  const dz = p[2] - ez;
  const a = dx * dx + dy * dy + dz * dz;
  const b = ex * dx + ey * dy + ez * dz;
  const c = ex * ex + ey * ey + ez * ez - SAT_A * SAT_A;
  const disc = b * b - a * c;
  if (disc <= 0 || a === 0) return false;
  const t = (-b - Math.sqrt(disc)) / a;
  return t > 0 && t < 0.999;
}

/* ------------------------------------------------------------------------- moons */

export interface Moon {
  name: string;
  /** Orbit radius in world units, well clear of the F ring (2.33 planet radii). */
  radius: number;
  /** Diameter of the ring, CSS px. */
  size: number;
  /** Seconds for one orbit on Full. */
  period: number;
  phase: number;
}

/** Three small moons and Titan, scaled in close and well apart from the rings. */
export const MOONS: readonly Moon[] = [
  { name: "Tethys", radius: 2.56 * SAT_A, size: 4.5, period: 70, phase: 0.8 },
  { name: "Dione", radius: 2.78 * SAT_A, size: 5, period: 105, phase: 3.9 },
  { name: "Rhea", radius: 3.0 * SAT_A, size: 5.5, period: 152, phase: 2.1 },
  { name: "Titan", radius: 3.32 * SAT_A, size: 10, period: 260, phase: 5.2 },
];

/** A moon's position in the ring frame (the equatorial plane), for an orbit clock in seconds. */
export function moonPosition(m: Moon, clock: number): Vec3 {
  const a = m.phase + (2 * Math.PI * clock) / m.period;
  return [m.radius * Math.sin(a), 0, m.radius * Math.cos(a)];
}

/* ---------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the planet on Full (Calm: twice as long). */
  turn: 90,
  /** Seconds for one turn of the polar hexagon, and of the vortex at its centre. */
  hex: 420,
  vortex: 55,
  /** Seconds for one turn of the B ring's middle (the rest follow Kepler's law). */
  ring: 150,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
};

/* ---------------------------------------------------------------------- regions */

export interface Strip {
  /** Latitude edges in degrees: south, north. */
  lat0: number;
  lat1: number;
}

const GLOBE_AREA = 4 * Math.PI * ((SAT_A * SAT_A * 2 + SAT_B * SAT_B) / 3);
/** Planetographic latitude of an area coordinate u in [0, 1] (0 = south pole), and back. */
export const latOfArea = (u: number): number => Math.atan(((SAT_A / SAT_B) * (2 * clamp(u, 0, 1) - 1)) / Math.sqrt(Math.max(1e-12, 1 - (2 * clamp(u, 0, 1) - 1) ** 2))) / DEG;
export const areaOfLat = (lat: number): number => {
  const beta = Math.atan(Math.tan(lat * DEG) * (SAT_B / SAT_A));
  return (1 + Math.sin(beta)) / 2;
};

/**
 * Latitude strips for the folders that live on the globe (biggest first). The biggest takes the middle (always
 * at least half the globe, so it is the biggest region of all); the rest are laid out away from it, alternating
 * north and south, each sized by its folder, their cuts snapped to the real edges between bands.
 */
export function stripsFor(counts: readonly number[], northFirst: boolean): Strip[] {
  const k = counts.length;
  if (k === 0) return [];
  if (k === 1) return [{ lat0: -90, lat1: 90 }];
  const mean = counts.reduce((s, c) => s + c, 0) / k;
  const w = counts.map((c) => c + 0.3 * mean);
  const W = w.reduce((s, x) => s + x, 0);
  const north: number[] = [];
  const south: number[] = [];
  for (let j = 1; j < k; j++) ((j % 2 === 1) === northFirst ? north : south).push(j);
  const sum = (list: number[]): number => list.reduce((s, j) => s + w[j], 0);
  const e = clamp(w[0] / W, 0.5, 0.85);
  let hN: number; // half height of the equatorial strip above the equator, in area units
  let hS: number;
  if (north.length && south.length) hN = hS = e / 2;
  else if (north.length) {
    hS = 0.5;
    hN = Math.max(0.07, e - 0.5);
  } else {
    hN = 0.5;
    hS = Math.max(0.07, e - 0.5);
  }
  const cutsOf = (list: number[], half: number): number[] => {
    const total = sum(list) || 1;
    const out: number[] = [];
    let at = half;
    for (const j of list) {
      out.push(at);
      at += (0.5 - half) * (w[j] / total);
    }
    return out;
  };
  const snap = (offsets: number[], sign: 1 | -1): number[] => {
    const raw = offsets.map((o) => Math.abs(latOfArea(0.5 + sign * o)));
    // With more than four strips a side the cuts stay free (the equatorial strip is still half the globe).
    // The last strip is kept clear of the polar cap (the core's hexagon): cuts stop at 64 degrees, 1.5 apart at least.
    if (raw.length > SNAP_EDGES.length - 2) return raw.map((r, n) => Math.min(r, 64 - (raw.length - 1 - n) * 1.5));
    const out: number[] = [];
    // The equatorial strip always reaches 32.5 degrees (half the globe), so it is the biggest region of all.
    let from = 2;
    raw.forEach((r, n) => {
      const usable = SNAP_EDGES.slice(from, SNAP_EDGES.length - (raw.length - 1 - n));
      let best = usable[0];
      for (const edge of usable) if (Math.abs(edge - r) < Math.abs(best - r)) best = edge;
      out.push(best);
      from = SNAP_EDGES.indexOf(best) + 1;
    });
    return out;
  };
  const northCuts = snap(cutsOf(north, hN), 1);
  const southCuts = snap(cutsOf(south, hS), -1);
  const strips: Strip[] = new Array(k);
  strips[0] = { lat0: south.length ? -southCuts[0] : -90, lat1: north.length ? northCuts[0] : 90 };
  north.forEach((j, n) => (strips[j] = { lat0: northCuts[n], lat1: n + 1 < north.length ? northCuts[n + 1] : 90 }));
  south.forEach((j, n) => (strips[j] = { lat0: n + 1 < south.length ? -southCuts[n + 1] : -90, lat1: -southCuts[n] }));
  return strips;
}

/** Which ring zone folders go to, by how many folders there are: B (the biggest zone), then A, then C. */
export function ringZonesFor(folders: number): ("B" | "A" | "C")[] {
  const n = folders < 2 ? 0 : folders < 4 ? 1 : folders < 6 ? 2 : 3;
  return (["B", "A", "C"] as const).slice(0, n) as ("B" | "A" | "C")[];
}

/* ----------------------------------------------------------------------- layout */

export interface SaturnRegion extends Region {
  name: string;
  kind: "band" | "ring";
  lat0: number;
  lat1: number;
  /** Ring zone edges in world units (rings only). */
  rIn: number;
  rOut: number;
  /** In planet radii squared. */
  area: number;
  center: Vec3;
  normal: Vec3;
}

export interface SaturnLayout extends Layout {
  regions: SaturnRegion[];
  /** Outward unit normal at each note (the globe's frame); zero for a note on a ring. */
  normals: Float32Array;
  /** The unit direction from the planet's centre, and the distance, for the links. */
  dirs: Float32Array;
  dist: Float32Array;
  lon: Float32Array;
  lat: Float32Array;
  hub: Uint8Array;
  /** 1 for a note on a ring (its ground faces both ways). */
  ringed: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** How big the hexagon is drawn for this vault (1 = true size). */
  hex: number;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Is a ring radius (planet radii) inside a gap, or off the zone? */
const inGap = (rr: number): boolean => (rr > ENCKE[0] - 0.004 && rr < ENCKE[1] + 0.004) || (rr > KEELER[0] - 0.002 && rr < KEELER[1] + 0.002);

export function computeSaturnLayout(graph: GraphData, seed: number): SaturnLayout {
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
  const dist = new Float32Array(n);
  const lonA = new Float32Array(n);
  const latA = new Float32Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const ringed = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: SaturnRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const scale = hasCore ? hexScale(rootCount) : 1;
  const spacing = n > 0 ? Math.sqrt((GLOBE_AREA + Math.PI * (RING.B[1] ** 2 - RING.B[0] ** 2 + RING.A[1] ** 2 - RING.A[0] ** 2 + RING.C[1] ** 2 - RING.C[0] ** 2) * SAT_A * SAT_A) / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `saturn:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  // The biggest folder takes the globe's middle; the next ones take the B, A and C rings; the rest the other bands.
  const zones = ringZonesFor(groups.length);
  const ringGroups = groups.slice(1, 1 + zones.length);
  const planetGroups = [groups[0], ...groups.slice(1 + zones.length)].filter(Boolean);
  const strips = stripsFor(planetGroups.map((g) => g.count), streamFor(seed, "saturn:side")() < 0.5);

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const finish = (i: number, p: number[], nrm: number[] | null, lon: number, lat: number): void => {
    positions.set(p, i * 3);
    if (nrm) normals.set(nrm, i * 3);
    const d = Math.hypot(p[0], p[1], p[2]) || 1;
    dirs.set([p[0] / d, p[1] / d, p[2] / d], i * 3);
    dist[i] = d;
    lonA[i] = lon;
    latA[i] = lat;
  };
  const putLonLat = (i: number, lon: number, lat: number): void => {
    const u = unit(lon, lat);
    finish(i, surfaceAt(u, NOTE_LIFT), u, lon, lat);
  };

  // The core: a sunflower inside the polar hexagon, the best-linked notes nearest the vortex.
  const coreColat = (HEX_INNER - 1.2) * scale;
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const phase = streamFor(seed, "saturn:core")() * 2 * Math.PI;
    list.forEach((i, k) => {
      const rho = coreColat * Math.sqrt((k + 0.5) / m);
      const th = phase + k * GOLDEN;
      const lon = wrap(th / DEG);
      putLonLat(i, lon, 90 - Math.max(rho, 0.35));
    });
  }

  const midOf = (lat0: number, lat1: number): number => (clamp(lat0, -80, 80) + clamp(lat1, -80, 80)) / 2;
  planetGroups.forEach((group, pg) => {
    const g = groups.indexOf(group);
    const strip = strips[pg];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `saturn-strip:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    const u0 = areaOfLat(strip.lat0);
    const u1 = areaOfLat(strip.lat1);
    let k = 0;
    for (const i of list) {
      let lon = 0;
      let lat = 0;
      let ok = false;
      for (let guard = 0; guard < 4000 && !ok; guard++, k++) {
        lon = -180 + 360 * ((o1 + 0.5 + k * A1) % 1);
        lat = latOfArea(u0 + (u1 - u0) * ((o2 + 0.5 + k * A2) % 1));
        ok = !hasCore || lat < 90 - (HEX_JET + 1.4) * scale;
      }
      k++;
      putLonLat(i, lon, lat);
      regionIndex[i] = g;
    }
    const midLat = midOf(strip.lat0, strip.lat1);
    const lead = list.length ? lonA[list[0]] : 0;
    const centre = unit(lead, midLat);
    const sp = surfaceAt(centre);
    regions[g] = {
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      name: BANDS[bandIndex(midLat)].name,
      kind: "band",
      lat0: strip.lat0,
      lat1: strip.lat1,
      rIn: 0,
      rOut: 0,
      area: (Math.abs(areaOfLat(strip.lat1) - areaOfLat(strip.lat0)) * GLOBE_AREA) / (SAT_A * SAT_A),
      center: [sp[0], sp[1], sp[2]],
      normal: [centre[0], centre[1], centre[2]],
    };
  });

  // The ring zones: notes on the ring plane, spread evenly over the annulus (no notes in a gap).
  ringGroups.forEach((group, rg) => {
    const g = groups.indexOf(group);
    const zone = zones[rg];
    const [r0, r1] = RING[zone];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `saturn-ring:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    let k = 0;
    let lead = 0;
    list.forEach((i, at) => {
      let th = 0;
      let rr = 0;
      let ok = false;
      for (let guard = 0; guard < 4000 && !ok; guard++, k++) {
        th = 2 * Math.PI * ((o1 + 0.5 + k * A1) % 1);
        rr = Math.sqrt(r0 * r0 + (r1 * r1 - r0 * r0) * ((o2 + 0.5 + k * A2) % 1));
        ok = !inGap(rr);
      }
      k++;
      if (at === 0) lead = th;
      const x = rr * SAT_A * Math.sin(th);
      const z = rr * SAT_A * Math.cos(th);
      finish(i, [x, NOTE_LIFT, z], null, 0, 0);
      dirs.set([Math.sin(th), 0, Math.cos(th)], i * 3);
      ringed[i] = 1;
      regionIndex[i] = g;
    });
    const mid = ((r0 + r1) / 2) * SAT_A;
    regions[g] = {
      folder: group.folder,
      count: group.count,
      r0: r0 * SAT_A,
      r1: r1 * SAT_A,
      a0: 0,
      a1: 2 * Math.PI,
      name: `${zone} ring`,
      kind: "ring",
      lat0: 0,
      lat1: 0,
      rIn: r0 * SAT_A,
      rOut: r1 * SAT_A,
      area: Math.PI * (r1 * r1 - r0 * r0),
      center: [mid * Math.sin(lead), 0, mid * Math.cos(lead)],
      normal: [Math.sin(lead), 0, Math.cos(lead)],
    };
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
    const p = region.kind === "ring" ? [region.center[0], 4, region.center[2]] : surfaceAt(region.normal, 4);
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [p[0], p[1], p[2]] });
  });
  if (hasCore) {
    const p = surfaceAt(unit(0, 90), 4);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [p[0], p[1], p[2]] });
  }

  return {
    radius: SAT_RADIUS,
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
    dirs,
    dist,
    lon: lonA,
    lat: latA,
    hub,
    ringed,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    hex: scale,
  };
}

/** Which region lies under a longitude and latitude of the globe: its index, -1 inside the polar hexagon (the core), null for none. */
export function regionAt(layout: SaturnLayout, lon: number, lat: number): number | null {
  if (layout.hasCore && lat > 90 - HEX_JET * layout.hex) return -1;
  for (let r = 0; r < layout.regions.length; r++) {
    const region = layout.regions[r];
    if (region.kind === "band" && lat >= region.lat0 && lat <= region.lat1) return r;
  }
  const bands = layout.regions.map((r, i) => (r.kind === "band" ? i : -1)).filter((i) => i >= 0);
  return bands.length ? bands[bands.length - 1] : null;
}

/** Which region owns the ring plane at a world radius: its index, or null in a gap, on an unowned zone, or off the rings. */
export function regionAtRing(layout: SaturnLayout, radius: number): number | null {
  if (inGap(radius / SAT_A)) return null;
  for (let r = 0; r < layout.regions.length; r++) {
    const region = layout.regions[r];
    if (region.kind === "ring" && radius >= region.rIn && radius <= region.rOut) return r;
  }
  return null;
}

/* ------------------------------------------------------------------------ links */

/** The angle (radians) between two notes' directions from the centre. */
export function arcAngle(layout: SaturnLayout, a: number, b: number): number {
  const N = layout.dirs;
  return Math.acos(clamp(N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2], -1, 1));
}

export function saturnSegments(layout: SaturnLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((4 + (arcAngle(layout, a, b) / DEG) / 3.2) * share), 3, 34);
}

/** The arc's height above the surface (world units) at its middle, for an angle between its ends. */
export const arcHeight = (angle: number): number => SAT_A * (0.012 + 0.07 * Math.sin(angle / 2) ** 2);

/**
 * Calls emit once per segment of the arc from note a to note b: the direction from the centre is turned along a
 * great circle and the distance blends from one end to the other, never less than the spheroid's own radius
 * there, plus a smooth arch. A chord between two notes on rings arches upward, off the plane.
 */
export function eachSaturnSegment(layout: SaturnLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = saturnSegments(layout, a, b)): void {
  const N = layout.dirs;
  const ua = [N[a * 3], N[a * 3 + 1], N[a * 3 + 2]];
  const ub = [N[b * 3], N[b * 3 + 1], N[b * 3 + 2]];
  const omega = arcAngle(layout, a, b);
  const sinO = Math.sin(omega);
  const height = arcHeight(omega);
  const both = layout.ringed[a] === 1 && layout.ringed[b] === 1;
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
    // Antipodal notes: any plane works; the sum can vanish.
    if (Math.hypot(x, y, z) < 1e-6) {
      x = -ua[2];
      y = 0;
      z = ua[0];
    }
    const l = Math.hypot(x, y, z) || 1;
    x /= l;
    y /= l;
    z /= l;
    const arch = height * Math.sin(Math.PI * t);
    const d = Math.max(layout.dist[a] + (layout.dist[b] - layout.dist[a]) * t, radiusAlong([x, y, z]) + NOTE_LIFT);
    return both ? [x * d, y * d + arch, z * d] : [x * (d + arch), y * (d + arch), z * (d + arch)];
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
export function buildSaturnLinks(layout: SaturnLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = saturnSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      eachSaturnSegment(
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
