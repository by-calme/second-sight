// The Jove design's pure maths: the oblate globe's frame, the belts and zones as flowing latitude
// streamlines, the Great Red Spot and the smaller ovals as nested spirals, the Galilean moons, and the
// layout of notes on latitude bands. No three.js and no DOM here, so the tests run it in plain node.
// World units: the equatorial radius is JUP_A; +Y is the polar axis in the globe's own frame (the scene
// tilts it by 3 degrees and turns it west to east).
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
/** Equatorial and polar radius: Jupiter is flattened by 6.5%. */
export const JUP_A = 100;
export const JUP_B = 93.5;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const JUP_RADIUS = 560;
export const AXIS_TILT = 3 * DEG;
/** Notes float this far above the surface. */
export const NOTE_LIFT = 0.9;
export const LIFTS = { graticule: 0.25, band: 0.45, spiral: 0.65 };
/** World units per degree of arc at the equator. */
export const UNIT_DEG = (JUP_A * Math.PI) / 180;
/** Line slots for the band streamlines (the shader keeps one phase per line, four to a uniform). */
export const LINE_SLOTS = 256;

/* ------------------------------------------------------------------- the spheroid */

/** The outward unit normal at a longitude and (planetographic) latitude, in degrees. */
export function unit(lon: number, lat: number, out: number[] = [0, 0, 0]): number[] {
  const a = lon * DEG;
  const b = lat * DEG;
  const c = Math.cos(b);
  out[0] = c * Math.sin(a);
  out[1] = Math.sin(b);
  out[2] = c * Math.cos(a);
  return out;
}

/** The point of the spheroid whose outward normal is n (unit), lifted by `lift` along it. */
export function surfaceAt(n: ArrayLike<number>, lift = 0, out: number[] = [0, 0, 0]): number[] {
  const A2 = JUP_A * JUP_A;
  const B2 = JUP_B * JUP_B;
  const k = 1 / Math.sqrt(A2 * (n[0] * n[0] + n[2] * n[2]) + B2 * n[1] * n[1]);
  out[0] = A2 * n[0] * k + n[0] * lift;
  out[1] = B2 * n[1] * k + n[1] * lift;
  out[2] = A2 * n[2] * k + n[2] * lift;
  return out;
}

/** The outward unit normal at any point (the gradient of the spheroid's equation). */
export function normalAt(x: number, y: number, z: number, out: number[] = [0, 0, 0]): number[] {
  const nx = x / (JUP_A * JUP_A);
  const ny = y / (JUP_B * JUP_B);
  const nz = z / (JUP_A * JUP_A);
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

/** Where a point at (dx east, dy north) world units from a centre lands on the surface. */
export function tangentPoint(centre: ArrayLike<number>, east: ArrayLike<number>, dx: number, dy: number, lift = 0): number[] {
  const base = surfaceAt(centre);
  const north = [centre[1] * east[2] - centre[2] * east[1], centre[2] * east[0] - centre[0] * east[2], centre[0] * east[1] - centre[1] * east[0]];
  const q = [base[0] + east[0] * dx + north[0] * dy, base[1] + east[1] * dx + north[1] * dy, base[2] + east[2] * dx + north[2] * dy];
  return surfaceAt(normalAt(q[0], q[1], q[2]), lift);
}

/** The unit east vector at a longitude. */
export const eastAt = (lon: number): number[] => [Math.cos(lon * DEG), 0, -Math.sin(lon * DEG)];

const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180;

export interface LineSet {
  pos: number[];
  alpha: number[];
}
const lineSet = (): LineSet => ({ pos: [], alpha: [] });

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
  const set = lineSet();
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

/** The real layout from the north pole to the south pole (planetographic latitude). */
export const BANDS: readonly BandDef[] = [
  { name: "North polar region", top: 90, bottom: 56, kind: "polar", speed: -0.45 },
  { name: "North north temperate zone", top: 56, bottom: 47, kind: "zone", speed: 0.55 },
  { name: "North north temperate belt", top: 47, bottom: 40, kind: "belt", speed: -0.8 },
  { name: "North temperate zone", top: 40, bottom: 33, kind: "zone", speed: 0.65 },
  { name: "North temperate belt", top: 33, bottom: 26, kind: "belt", speed: -1.15 },
  { name: "North tropical zone", top: 26, bottom: 18, kind: "zone", speed: 0.95 },
  { name: "North equatorial belt", top: 18, bottom: 7, kind: "belt", speed: -1.25 },
  { name: "Equatorial zone", top: 7, bottom: -7, kind: "zone", speed: 1.7 },
  { name: "South equatorial belt", top: -7, bottom: -18, kind: "belt", speed: -1.25 },
  { name: "South tropical zone", top: -18, bottom: -26, kind: "zone", speed: 0.95 },
  { name: "South temperate belt", top: -26, bottom: -33, kind: "belt", speed: -1.0 },
  { name: "South temperate zone", top: -33, bottom: -40, kind: "zone", speed: 0.65 },
  { name: "South south temperate belt", top: -40, bottom: -47, kind: "belt", speed: -0.8 },
  { name: "South south temperate zone", top: -47, bottom: -56, kind: "zone", speed: 0.55 },
  { name: "South polar region", top: -56, bottom: -90, kind: "polar", speed: -0.45 },
];
/** Band streamlines stop here; poleward of it the polar cyclones take over. */
export const POLAR_LIMIT = 77;
/** The edges between bands, northernmost first. */
export const BAND_EDGES: readonly number[] = BANDS.slice(1).map((b) => b.top);

export function bandIndex(lat: number): number {
  for (let i = 0; i < BANDS.length; i++) if (lat > BANDS[i].bottom) return i;
  return BANDS.length - 1;
}

/** Drift (degrees a second) at a latitude: each band's own speed, blending through the shear at its edges. */
export function driftAt(lat: number, bands: ReadonlyArray<{ top: number; bottom: number; speed: number }> = BANDS, width = 0.8): number {
  let b = 0;
  for (let i = 0; i < bands.length; i++) {
    if (lat > bands[i].bottom) {
      b = i;
      break;
    }
    b = i;
  }
  let v = bands[b].speed;
  const toTop = bands[b].top - lat;
  const toBottom = lat - bands[b].bottom;
  if (b > 0 && toTop < width) v += (bands[b - 1].speed - v) * 0.5 * (1 - toTop / width);
  else if (b < bands.length - 1 && toBottom < width) v += (bands[b + 1].speed - v) * 0.5 * (1 - toBottom / width);
  return v;
}

/** The speeds with a per-vault variation of a fifth either way (never reversing a band). */
export function bandSpeeds(seed: number): number[] {
  const rnd = streamFor(seed, "jupiter:speeds");
  return BANDS.map((b) => b.speed * (0.82 + 0.36 * rnd()));
}

/* ------------------------------------------------------------------------ vortices */

export interface Vortex {
  lon: number;
  lat: number;
  /** Half axes in world units (along the parallel and along the meridian). */
  ax: number;
  ay: number;
  kind: "spot" | "oval" | "eddy" | "pole";
  /** +1 turns counter-clockwise seen from outside, -1 clockwise; magnitude scales the rate. */
  spin: number;
  arms: number;
  turns: number;
  alpha: number;
}

/** The Great Red Spot: about 16,000 by 12,000 km on a globe of 71,500 km radius, at 22 degrees south. */
/** Drawn a third larger than true (the real spot is a modest 11% of the disc): it is the design's one focal point. */
const SPOT_SIZE = 1.35;
export const SPOT = { lon: 0, lat: -22, ax: (8000 / 71492) * JUP_A * SPOT_SIZE, ay: (6000 / 71492) * JUP_A * SPOT_SIZE };

/** How big the spot is drawn for a core of m unfiled notes (the true size up to about 17). */
export const spotScale = (m: number): number => clamp(0.2 * Math.sqrt(Math.max(0, m)), 1, 2.4);

/** The spot, the white ovals in the southern belts, the polar eddies, and the polar cyclone clusters. */
export function buildVortices(seed: number, scale = 1): Vortex[] {
  const rnd = streamFor(seed, "jupiter:vortices");
  const out: Vortex[] = [{ lon: SPOT.lon, lat: SPOT.lat, ax: SPOT.ax * scale, ay: SPOT.ay * scale, kind: "spot", spin: 1, arms: 2, turns: 1.8, alpha: 0.72 }];
  const jitter = (): number => (rnd() - 0.5) * 24;
  const oval = (lon: number, lat: number, ax: number, ay: number): void => {
    out.push({ lon: wrap(SPOT.lon + lon + jitter()), lat, ax, ay, kind: "oval", spin: 1.6, arms: 1, turns: 1.5, alpha: 0.55 });
  };
  // White ovals in the southern belts (the largest, at 33 degrees, a long-lived storm).
  oval(118, -33.2, 4.4, 3.4);
  oval(-82, -40.4, 3.6, 2.8);
  oval(-158, -27.8, 3.2, 2.5);
  oval(42, -46.2, 3.8, 2.9);
  // Smaller eddies where the polar regions break up.
  for (let k = 0; k < 5; k++) {
    for (const sign of [1, -1]) {
      const lat = sign * (60 + rnd() * 12);
      out.push({ lon: wrap(-180 + (k + rnd() * 0.8) * 72), lat, ax: 2.6 + rnd() * 1.6, ay: 2.1 + rnd() * 1.1, kind: "eddy", spin: sign * 1.2, arms: 1, turns: 1.3, alpha: 0.4 });
    }
  }
  // Polar cyclones: one at each pole and a ring round it (eight in the north, five in the south).
  for (const [sign, count, colat, radius] of [[1, 8, 9.5, 5.2], [-1, 5, 11.5, 5.6]] as const) {
    out.push({ lon: 0, lat: sign * 90, ax: radius * 1.15, ay: radius * 1.15, kind: "pole", spin: sign * 1.1, arms: 2, turns: 1.6, alpha: 0.42 });
    const start = rnd() * 360;
    for (let k = 0; k < count; k++) {
      out.push({ lon: wrap(start + (k * 360) / count), lat: sign * (90 - colat), ax: radius, ay: radius, kind: "pole", spin: sign * 1.1, arms: 2, turns: 1.6, alpha: 0.4 });
    }
  }
  return out;
}

/** Half axes in degrees of arc: the unit the band streamlines are bent in. */
const arcDeg = (units: number): number => units / UNIT_DEG;

/** The latitude a streamline at (lon, lat) is bent to, so that it flows round the vortices (degrees). */
export function deflect(lon: number, lat: number, vortices: readonly Vortex[]): number {
  let out = lat;
  for (const v of vortices) {
    if (v.kind === "pole") continue;
    const ax = arcDeg(v.ax) * 1.14;
    const ay = arcDeg(v.ay) * 1.14;
    const y = out - v.lat;
    if (Math.abs(y) > ay * 4) continue;
    const x = wrap(lon - v.lon) * Math.cos(v.lat * DEG);
    if (Math.abs(x) >= ax) continue;
    const w = ay * Math.sqrt(1 - (x / ax) ** 2);
    out = v.lat + (y >= 0 ? 1 : -1) * Math.sqrt(y * y + w * w);
  }
  return out;
}

/** 0 inside a vortex, 1 well clear of it (where the waves may run at full amplitude). */
export function vortexMask(lon: number, lat: number, vortices: readonly Vortex[]): number {
  let m = 1;
  for (const v of vortices) {
    if (v.kind === "pole") continue;
    const ax = arcDeg(v.ax);
    const ay = arcDeg(v.ay);
    const x = (wrap(lon - v.lon) * Math.cos(v.lat * DEG)) / ax;
    const y = (lat - v.lat) / ay;
    if (Math.abs(x) > 3 || Math.abs(y) > 3) continue;
    m = Math.min(m, smoothstep(1.1, 2.2, Math.hypot(x, y)));
  }
  return m;
}

/* -------------------------------------------------------------------- streamlines */

export interface StreamlineSet {
  lon: Float32Array; // radians
  lat: Float32Array; // radians, before the waves
  amp: Float32Array; // radians
  wave: Float32Array; // 4 per vertex: m1, m2, p1, p2
  line: Float32Array; // slot of the vertex's line
  alpha: Float32Array;
  index: Uint32Array; // two per segment
  /** Per line: latitude in degrees, and its drift at full speed in radians a second. */
  lines: { lat: number; band: number; speed: number }[];
}

const hash = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const SPACING = { zone: 0.52, belt: 0.95, polar: 1.25 };
const BASE_ALPHA = { zone: 0.46, belt: 0.17, polar: 0.28 };
const BASE_AMP = { zone: 0.45, belt: 0.6, polar: 1.1 };

/**
 * The belts and zones as dense streamlines of latitude. Each line is a parallel bent round the vortices,
 * carrying two travelling waves whose speed (the line's slot in the shader) is its band's drift. Zones are
 * packed closer and drawn brighter than belts; the waves grow where bands meet. Deterministic per seed.
 */
export function buildBands(seed: number, vortices: readonly Vortex[] = buildVortices(seed), speeds: readonly number[] = bandSpeeds(seed)): StreamlineSet {
  const bandList = BANDS.map((b, i) => ({ top: b.top, bottom: b.bottom, speed: speeds[i] }));
  const lon: number[] = [];
  const lat: number[] = [];
  const amp: number[] = [];
  const wave: number[] = [];
  const line: number[] = [];
  const alpha: number[] = [];
  const index: number[] = [];
  const lines: StreamlineSet["lines"] = [];
  const rnd = streamFor(seed, "jupiter:bands");
  const sign = BANDS.map((_, i) => (hash(i, 3) < 0.5 ? -1 : 1));
  BANDS.forEach((band, bi) => {
    const top = Math.min(band.top, POLAR_LIMIT);
    const bottom = Math.max(band.bottom, -POLAR_LIMIT);
    const count = Math.max(2, Math.round((top - bottom) / SPACING[band.kind]));
    const m1 = 4 + Math.floor(hash(bi, 1) * 7);
    const m2 = 13 + Math.floor(hash(bi, 2) * 12);
    const p1 = hash(bi, 5) * 2 * Math.PI;
    const p2 = hash(bi, 6) * 2 * Math.PI;
    const mid = (top + bottom) / 2;
    for (let j = 0; j < count && lines.length < LINE_SLOTS; j++) {
      const lat0 = bottom + ((j + 0.5) * (top - bottom)) / count;
      const toEdge = Math.min(Math.abs(band.top) < 90 ? Math.abs(band.top - lat0) : Infinity, Math.abs(band.bottom) < 90 ? Math.abs(lat0 - band.bottom) : Infinity);
      const edge = Math.max(band.kind === "polar" ? 0.2 : 0, Math.exp(-((toEdge / 0.95) ** 2)));
      const slot = lines.length;
      lines.push({ lat: lat0, band: bi, speed: driftAt(lat0, bandList) * DEG });
      const ampBase = (BASE_AMP[band.kind] + 0.85 * edge) * DEG;
      const brightness = BASE_ALPHA[band.kind] * (0.86 + 0.28 * rnd()) * (1 + 0.6 * edge);
      const slant = 0.13 * sign[bi];
      const phase1 = p1 + slant * (lat0 - mid);
      const phase2 = p2 + slant * 2.2 * (lat0 - mid);
      // Longitudes: every 2 degrees, finer where the line passes a vortex.
      const first = lon.length;
      let l = -180;
      while (l <= 180 + 1e-9) {
        const lat1 = deflect(l, lat0, vortices);
        const mask = vortexMask(l, lat1, vortices);
        lon.push(l * DEG);
        lat.push(lat1 * DEG);
        amp.push(ampBase * mask);
        wave.push(m1, m2, phase1, phase2);
        line.push(slot);
        alpha.push(brightness * (0.5 + 0.5 * smoothstep(0.0, 0.5, mask)));
        const bent = Math.abs(lat1 - lat0) > 0.02 || mask < 0.999;
        l += bent ? 0.45 : 2;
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
  const m1 = set.wave[v * 4];
  const m2 = set.wave[v * 4 + 1];
  const s1 = Math.sin(m1 * (set.lon[v] - phase) + set.wave[v * 4 + 2]);
  const s2 = Math.sin(m2 * (set.lon[v] - 2 * phase) + set.wave[v * 4 + 3]);
  return set.lat[v] + set.amp[v] * (s1 + 0.45 * s2);
}

export interface SpiralSet {
  centre: Float32Array; // 3 per vertex: the outward normal at the vortex centre
  east: Float32Array; // 3
  radius: Float32Array; // 2: half axes in world units at this vertex
  angle: Float32Array; // 2: start angle, spin multiplier
  alpha: Float32Array;
  index: Uint32Array;
}

/**
 * Every vortex as nested spirals: its outline (an ellipse), a second ring just inside, and spiral arms
 * winding in toward the middle. The shader turns each by an angle that grows with the clock, so they flow.
 */
export function buildSpirals(vortices: readonly Vortex[]): SpiralSet {
  const centre: number[] = [];
  const east: number[] = [];
  const radius: number[] = [];
  const angle: number[] = [];
  const alpha: number[] = [];
  const index: number[] = [];
  vortices.forEach((v, vi) => {
    const c = unit(v.lon, v.lat);
    const e = v.kind === "pole" && Math.abs(v.lat) > 89.9 ? [1, 0, 0] : eastAt(v.lon);
    const push = (rho: number, theta: number, a: number): void => {
      centre.push(c[0], c[1], c[2]);
      east.push(e[0], e[1], e[2]);
      radius.push(v.ax * rho, v.ay * rho);
      angle.push(theta, v.spin);
      alpha.push(a);
    };
    const strand = (n: number, rho: (t: number) => number, theta: (t: number) => number, a: (t: number) => number): void => {
      const first = alpha.length;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        push(rho(t), theta(t), a(t));
      }
      for (let k = first; k + 1 < alpha.length; k++) index.push(k, k + 1);
    };
    const big = v.kind === "spot" ? 1 : v.kind === "oval" ? 0.7 : 0.55;
    const nRing = v.kind === "spot" ? 96 : 56;
    strand(nRing, () => 1, (t) => t * 2 * Math.PI, () => v.alpha);
    if (v.kind !== "eddy") strand(nRing, () => 0.88, (t) => t * 2 * Math.PI, () => v.alpha * 0.3);
    const nArm = v.kind === "spot" ? 150 : 80;
    const dir = 1;
    for (let arm = 0; arm < v.arms; arm++) {
      const a0 = ((arm + hash(vi, 9) * 0.3) / v.arms) * 2 * Math.PI;
      strand(
        nArm,
        (t) => 0.1 + 0.88 * t ** 0.9,
        (t) => a0 + dir * v.turns * 2 * Math.PI * t,
        (t) => v.alpha * big * 1.15 * (0.25 + 0.75 * smoothstep(0, 0.12, t)) * (1 - 0.35 * smoothstep(0.7, 1, t)),
      );
    }
  });
  return {
    centre: Float32Array.from(centre),
    east: Float32Array.from(east),
    radius: Float32Array.from(radius),
    angle: Float32Array.from(angle),
    alpha: Float32Array.from(alpha),
    index: Uint32Array.from(index),
  };
}

/** The CPU twin of the spiral vertex shader: where vertex v of a SpiralSet sits when the clock is `spin` radians. */
export function spiralPoint(set: SpiralSet, v: number, spin: number, lift = LIFTS.spiral): number[] {
  const th = set.angle[v * 2] + spin * set.angle[v * 2 + 1];
  const c = [set.centre[v * 3], set.centre[v * 3 + 1], set.centre[v * 3 + 2]];
  const e = [set.east[v * 3], set.east[v * 3 + 1], set.east[v * 3 + 2]];
  return tangentPoint(c, e, set.radius[v * 2] * Math.cos(th), set.radius[v * 2 + 1] * Math.sin(th), lift);
}

/* ------------------------------------------------------------------------- moons */

export interface Moon {
  name: string;
  /** Orbit radius in world units. These are scaled right down from the real 5.9 to 26 planet radii. */
  radius: number;
  /** Diameter of the ring, CSS px. */
  size: number;
  /** Seconds for one orbit on Full (real ratios: 1 : 2.0 : 4.0 : 9.4). */
  period: number;
  phase: number;
}

export const MOONS: readonly Moon[] = [
  { name: "Io", radius: 1.27 * JUP_A, size: 6.5, period: 80, phase: 0.6 },
  { name: "Europa", radius: 1.43 * JUP_A, size: 5.5, period: 160.5, phase: 3.4 },
  { name: "Ganymede", radius: 1.6 * JUP_A, size: 9, period: 323.6, phase: 1.9 },
  { name: "Callisto", radius: 1.8 * JUP_A, size: 8, period: 754.6, phase: 5.0 },
];

/** A moon's position in the tilted frame (the equatorial plane), for an orbit clock in seconds. */
export function moonPosition(m: Moon, clock: number): Vec3 {
  const a = m.phase + (2 * Math.PI * clock) / m.period;
  return [m.radius * Math.sin(a), 0, m.radius * Math.cos(a)];
}

export function orbitPoints(radius: number, n = 160): Float32Array {
  const out = new Float32Array(n * 2 * 3);
  for (let i = 0; i < n; i++) {
    for (let e = 0; e < 2; e++) {
      const a = ((i + e) / n) * 2 * Math.PI;
      out.set([radius * Math.sin(a), 0, radius * Math.cos(a)], (i * 2 + e) * 3);
    }
  }
  return out;
}

/* ---------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the planet on Full (Calm: twice as long). */
  turn: 90,
  /** Seconds for one turn of the Great Red Spot's spirals (counter-clockwise). */
  spot: 120,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
};

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/** Advance every line's drift phase by dt seconds at `pace` (0 held, 1 Full). Phases stay in [0, 2 pi). */
export function stepPhases(phase: Float64Array, lines: ReadonlyArray<{ speed: number }>, pace: number, dt: number): void {
  const tau = 2 * Math.PI;
  for (let i = 0; i < lines.length; i++) {
    const p = (phase[i] + lines[i].speed * pace * dt) % tau;
    phase[i] = p < 0 ? p + tau : p;
  }
}

/* ---------------------------------------------------------------------- regions */

export interface Strip {
  /** Latitude edges in degrees: south, north. */
  lat0: number;
  lat1: number;
}

/** Planetographic latitude of an area coordinate u in [0, 1] (0 = south pole), and back. */
export const latOfArea = (u: number): number => Math.atan(((JUP_A / JUP_B) * (2 * clamp(u, 0, 1) - 1)) / Math.sqrt(Math.max(1e-12, 1 - (2 * clamp(u, 0, 1) - 1) ** 2))) / DEG;
export const areaOfLat = (lat: number): number => {
  const beta = Math.atan(Math.tan(lat * DEG) * (JUP_B / JUP_A));
  return (1 + Math.sin(beta)) / 2;
};

/**
 * Latitude strips for folders (biggest first). The biggest takes the middle and always holds the
 * equatorial zone; the rest are laid out away from it, alternating north and south, each sized by its
 * folder. With up to 15 folders the cuts snap to the real edges between belts and zones.
 */
export function stripsFor(counts: readonly number[], northFirst: boolean): Strip[] {
  const k = counts.length;
  if (k === 0) return [];
  if (k === 1) return [{ lat0: -90, lat1: 90 }];
  const total = counts.reduce((s, c) => s + c, 0);
  const mean = total / k;
  const w = counts.map((c) => c + 0.3 * mean);
  const W = w.reduce((s, x) => s + x, 0);
  const north: number[] = [];
  const south: number[] = [];
  for (let j = 1; j < k; j++) ((j % 2 === 1) === northFirst ? north : south).push(j);
  const share = (j: number): number => Math.max(0.022, w[j] / W);
  // Equatorial strip first: half height in area units.
  const sumN = north.reduce((s, j) => s + share(j), 0);
  const sumS = south.reduce((s, j) => s + share(j), 0);
  const a0 = Math.max(0.14, 1 - sumN - sumS);
  const rest = 1 - a0;
  const scale = sumN + sumS > rest ? rest / (sumN + sumS) : 1;
  let hN: number;
  let hS: number;
  if (north.length && south.length) {
    hN = hS = a0 / 2;
  } else if (north.length) {
    hS = 0.5;
    hN = Math.max(0.07, 0.5 - sumN * scale);
  } else {
    hN = 0.5;
    hS = Math.max(0.07, 0.5 - sumS * scale);
  }
  const cutsOf = (list: number[], half: number, avail: number): number[] => {
    // Cuts from the equatorial strip's edge outward, in area coordinate offsets from the equator.
    const total = list.reduce((s, j) => s + share(j), 0) || 1;
    const out: number[] = [];
    let at = half;
    for (let n = 0; n < list.length; n++) {
      out.push(at);
      at += (avail - half) * (share(list[n]) / total);
    }
    return out;
  };
  const snap = (offsets: number[], sign: 1 | -1): number[] => {
    // To latitudes (positive degrees north of the equator for this side), snapped to the real edges.
    const raw = offsets.map((o) => Math.abs(latOfArea(0.5 + sign * o)));
    const edges = BAND_EDGES.filter((e) => e > 0).sort((a, b) => a - b);
    if (raw.length > edges.length || k > BANDS.length) return raw;
    const out: number[] = [];
    let from = 0;
    raw.forEach((r, n) => {
      const left = raw.length - 1 - n;
      const usable = edges.slice(from, edges.length - left);
      let best = usable[0];
      for (const e of usable) if (Math.abs(e - r) < Math.abs(best - r)) best = e;
      out.push(best);
      from = edges.indexOf(best) + 1;
    });
    return out;
  };
  const northCuts = snap(cutsOf(north, hN, 0.5), 1);
  const southCuts = snap(cutsOf(south, hS, 0.5), -1);
  const strips: Strip[] = new Array(k);
  strips[0] = { lat0: south.length ? -southCuts[0] : -90, lat1: north.length ? northCuts[0] : 90 };
  north.forEach((j, n) => (strips[j] = { lat0: northCuts[n], lat1: n + 1 < north.length ? northCuts[n + 1] : 90 }));
  south.forEach((j, n) => (strips[j] = { lat0: n + 1 < south.length ? -southCuts[n + 1] : -90, lat1: -southCuts[n] }));
  return strips;
}

/* ----------------------------------------------------------------------- layout */

export interface JupiterRegion extends Region {
  name: string;
  lat0: number;
  lat1: number;
  area: number;
  center: Vec3;
  normal: Vec3;
}

export interface JupiterLayout extends Layout {
  regions: JupiterRegion[];
  /** Outward unit normal at each note (the globe's frame). */
  normals: Float32Array;
  lon: Float32Array;
  lat: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** How big the Great Red Spot is drawn for this vault (1 = true size). */
  spot: number;
  vortices: Vortex[];
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** Is (lon, lat) inside a vortex's outline grown by `grow`? */
function insideVortex(v: Vortex, lon: number, lat: number, grow: number): boolean {
  const x = (wrap(lon - v.lon) * Math.cos(v.lat * DEG)) / (arcDeg(v.ax) * grow);
  const y = (lat - v.lat) / (arcDeg(v.ay) * grow);
  return x * x + y * y < 1;
}

export function computeJupiterLayout(graph: GraphData, seed: number): JupiterLayout {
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
  const lonA = new Float32Array(n);
  const latA = new Float32Array(n);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: JupiterRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const scale = hasCore ? spotScale(rootCount) : 1;
  const vortices = buildVortices(seed, scale);
  const surfaceArea = 4 * Math.PI * ((JUP_A * JUP_A * 2 + JUP_B * JUP_B) / 3);
  const spacing = n > 0 ? Math.sqrt(surfaceArea / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `jupiter:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const strips = stripsFor(groups.map((g) => g.count), streamFor(seed, "jupiter:side")() < 0.5);

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, p: number[], nrm: number[], lon: number, lat: number): void => {
    positions.set(p, i * 3);
    normals.set(nrm, i * 3);
    lonA[i] = lon;
    latA[i] = lat;
  };
  const putLonLat = (i: number, lon: number, lat: number): void => {
    const u = unit(lon, lat);
    put(i, surfaceAt(u, NOTE_LIFT), u, lon, lat);
  };

  // The core: a sunflower inside the Great Red Spot, the best-linked notes in the middle.
  const spot = vortices[0];
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const c = unit(spot.lon, spot.lat);
    const e = eastAt(spot.lon);
    const phase = streamFor(seed, "jupiter:core")() * 2 * Math.PI;
    list.forEach((i, k) => {
      const rho = 0.8 * Math.sqrt((k + 0.5) / m);
      const th = phase + k * GOLDEN;
      const p = tangentPoint(c, e, spot.ax * rho * Math.cos(th), spot.ay * rho * Math.sin(th), NOTE_LIFT);
      const nrm = normalAt(p[0], p[1], p[2]);
      const [lo, la] = lonLat(p[0], p[1], p[2]);
      put(i, p, nrm, lo, la);
    });
  }

  groups.forEach((group, g) => {
    const strip = strips[g];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `jupiter-strip:${group.folder}`);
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
        ok = !vortices.some((v) => v.kind !== "pole" && (v.kind !== "spot" || hasCore) && insideVortex(v, lon, lat, 1.3));
      }
      k++;
      putLonLat(i, lon, lat);
      regionIndex[i] = g;
    }
    const midLat = (clamp(strip.lat0, -80, 80) + clamp(strip.lat1, -80, 80)) / 2;
    const lead = list.length ? lonA[list[0]] : 0;
    const centre = unit(lead, midLat);
    const sp = surfaceAt(centre);
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      name: BANDS[bandIndex(midLat)].name,
      lat0: strip.lat0,
      lat1: strip.lat1,
      area: Math.abs(areaOfLat(strip.lat1) - areaOfLat(strip.lat0)),
      center: [sp[0], sp[1], sp[2]],
      normal: [centre[0], centre[1], centre[2]],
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
    const p = surfaceAt(region.normal, 4);
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [p[0], p[1], p[2]] });
  });
  if (hasCore) {
    const p = surfaceAt(unit(spot.lon, spot.lat), 4);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [p[0], p[1], p[2]] });
  }

  return {
    radius: JUP_RADIUS,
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
    lon: lonA,
    lat: latA,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    spot: scale,
    vortices,
  };
}

/** Which region lies under a longitude and latitude: its index, -1 inside the Great Red Spot (the core), null for none. */
export function regionAt(layout: JupiterLayout, lon: number, lat: number): number | null {
  if (layout.hasCore && insideVortex(layout.vortices[0], lon, lat, 1.05)) return -1;
  for (let r = 0; r < layout.regions.length; r++) {
    const { lat0, lat1 } = layout.regions[r];
    if (lat >= lat0 && lat <= lat1) return r;
  }
  return layout.regions.length ? layout.regions.length - 1 : null;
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

/** The angle (radians) between two notes' normals. */
export function arcAngle(layout: JupiterLayout, a: number, b: number): number {
  const N = layout.normals;
  return Math.acos(clamp(N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2], -1, 1));
}

export function jupiterSegments(layout: JupiterLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((4 + (arcAngle(layout, a, b) / DEG) / 3.2) * share), 3, 34);
}

/** The arc's height above the surface (world units) at its middle, for an angle between its ends. */
export const arcHeight = (angle: number): number => JUP_A * (0.012 + 0.07 * Math.sin(angle / 2) ** 2);

/**
 * Calls emit once per segment of the arc from note a to note b: the normals are turned along a great circle
 * and the arc rides the spheroid under them, rising in a smooth arch so it never cuts through the globe.
 */
export function eachJupiterSegment(layout: JupiterLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = jupiterSegments(layout, a, b)): void {
  const N = layout.normals;
  const ua = [N[a * 3], N[a * 3 + 1], N[a * 3 + 2]];
  const ub = [N[b * 3], N[b * 3 + 1], N[b * 3 + 2]];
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
    const len = Math.hypot(x, y, z);
    // Antipodal notes: any plane works; the sum can vanish.
    if (len < 1e-6) {
      x = -ua[2];
      y = 0;
      z = ua[0];
    }
    const l = Math.hypot(x, y, z) || 1;
    return surfaceAt([x / l, y / l, z / l], NOTE_LIFT + height * Math.sin(Math.PI * t));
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
export function buildJupiterLinks(layout: JupiterLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = jupiterSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      eachJupiterSegment(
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
