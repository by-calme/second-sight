// The Terra design's pure maths: the globe's frame, the layout of notes on land, link arcs, and every
// line layer (graticule, coasts, relief, cloud streamlines, terminator). No three.js and no DOM here, so
// the tests run it in plain node. World units: the globe's radius is EARTH_R; +Y is the polar axis in the
// globe's own frame (the scene tilts it by 23.4 degrees and turns it west to east).
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";
// The .ts extensions let node run this file directly in the tests (esbuild and tsc bundler resolution accept them).
// @ts-ignore TS5097
import { CELL, COLS, GROUP_COUNT, GROUPS, RANGES, ROWS, cellAt, inland, land, smooth, smoothCoasts } from "./earth-geo.ts";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const DEG = Math.PI / 180;
export const EARTH_R = 100;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const EARTH_RADIUS = 560;
export const AXIS_TILT = 23.4 * DEG;
/** Notes float this far above the surface. */
export const NOTE_LIFT = 0.9;
export const LIFTS = { graticule: 0.25, relief: 0.35, coast: 0.45, cloud: 1.6, terminator: 0.6 };

/** The unit vector for a longitude and latitude (degrees), +Z at lon 0, +X east, +Y north. */
export function unit(lon: number, lat: number, out: number[] = [0, 0, 0]): number[] {
  const a = lon * DEG;
  const b = lat * DEG;
  const c = Math.cos(b);
  out[0] = c * Math.sin(a);
  out[1] = Math.sin(b);
  out[2] = c * Math.cos(a);
  return out;
}

/** Longitude and latitude (degrees) of a vector in the globe's frame. */
export function lonLat(x: number, y: number, z: number): [number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [Math.atan2(x, z) / DEG, Math.asin(clamp(y / len, -1, 1)) / DEG];
}

export interface LineSet {
  pos: number[];
  alpha: number[];
}
const lineSet = (): LineSet => ({ pos: [], alpha: [] });

function addSegment(set: LineSet, a: number[], b: number[], alpha: number): void {
  set.pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  set.alpha.push(alpha, alpha);
}

/** A polyline of (lon, lat) pairs drawn on the sphere at height h, with an alpha per span. */
function addPath(set: LineSet, lonlat: readonly number[], h: number, alpha: number | ((t: number) => number), skip?: (i: number) => boolean): void {
  const n = lonlat.length / 2;
  let prev = unit(lonlat[0], lonlat[1]).map((v) => v * (EARTH_R + h));
  for (let i = 1; i < n; i++) {
    const next = unit(lonlat[i * 2], lonlat[i * 2 + 1]).map((v) => v * (EARTH_R + h));
    const t = (i - 0.5) / (n - 1);
    const a = typeof alpha === "number" ? alpha : alpha(t);
    if (a > 0.002 && !(skip && skip(i)) && Math.abs(lonlat[i * 2] - lonlat[i * 2 - 2]) < 180 && !(Math.abs(lonlat[i * 2 + 1]) >= 89.99 && Math.abs(lonlat[i * 2 - 1]) >= 89.99)) {
      addSegment(set, prev, next, a);
    }
    prev = next;
  }
}

/* ------------------------------------------------------------------ the lines */

/** Meridians and parallels every 15 degrees; the equator and the tropics a touch brighter. */
export function buildGraticule(): LineSet {
  const set = lineSet();
  const tropic = 23.44;
  // Parallels, split into 2-degree steps so the lines hug the sphere.
  const parallel = (lat: number, alpha: number): void => {
    const pts: number[] = [];
    for (let lon = -180; lon <= 180; lon += 2) pts.push(lon, lat);
    addPath(set, pts, LIFTS.graticule, alpha);
  };
  for (let lat = -75; lat <= 75; lat += 15) parallel(lat, lat === 0 ? 0.4 : 0.2);
  parallel(tropic, 0.3);
  parallel(-tropic, 0.3);
  for (let lon = -180; lon < 180; lon += 15) {
    const pts: number[] = [];
    for (let lat = -90; lat <= 90; lat += 2) pts.push(lon, lat);
    addPath(set, pts, LIFTS.graticule, lon === 0 ? 0.26 : 0.2);
  }
  return set;
}

/** Every coastline, smoothed, drawn bright and thin. Antarctica's pole edge and borders are land, not drawn. */
export function buildCoasts(): LineSet {
  const set = lineSet();
  for (const { coast, line } of smoothCoasts()) {
    const pts = coast.open ? line : [...line, line[0], line[1]];
    const a = coast.group === 5 ? 0.7 : 0.95;
    addPath(set, pts, LIFTS.coast, a);
    // A second pass a sixth of a degree to the side: the coast reads a pixel thicker than any other line.
    addPath(set, pts.map((v, i) => (i % 2 === 0 ? v + 0.09 : v + 0.05)), LIFTS.coast, a * 0.8);
  }
  return set;
}

/**
 * Relief: for each range, a fine ridge line, two softer contour lines either side, and short hachures
 * running downhill. Strongest in the middle of a range, fading to nothing at its ends. Sparse.
 */
export function buildRelief(): LineSet {
  const set = lineSet();
  for (const range of RANGES) {
    const centre = smooth(range.pts, false, 0.45);
    const n = centre.length / 2;
    const side = (k: number): { lon: number; lat: number; nx: number; ny: number } => {
      const a = Math.max(0, k - 1);
      const b = Math.min(n - 1, k + 1);
      const dx = (centre[b * 2] - centre[a * 2]) * Math.cos(centre[k * 2 + 1] * DEG);
      const dy = centre[b * 2 + 1] - centre[a * 2 + 1];
      const len = Math.hypot(dx, dy) || 1;
      return { lon: centre[k * 2], lat: centre[k * 2 + 1], nx: -dy / len, ny: dx / len };
    };
    const envelope = (t: number): number => 0.35 + 0.65 * Math.sin(Math.PI * t) ** 0.7;
    const a0 = 0.13 * range.strength;
    // The ridge, then contours at +-0.55 and +-1.0 of the half width, broken into dashes.
    for (const [offset, alpha, dash] of [[0, 1.0, 0], [-0.55, 0.55, 5], [0.55, 0.55, 5], [-1.0, 0.35, 3], [1.0, 0.35, 3]] as const) {
      const pts: number[] = [];
      for (let k = 0; k < n; k++) {
        const s = side(k);
        const w = range.width * offset * (0.75 + 0.25 * Math.sin(Math.PI * (k / (n - 1))));
        const lat = s.lat + s.ny * w;
        pts.push(s.lon + (s.nx * w) / Math.max(0.2, Math.cos(lat * DEG)), lat);
      }
      addPath(set, pts, LIFTS.relief, (t) => a0 * alpha * envelope(t), dash === 0 ? undefined : (i) => (i % (dash * 2) >= dash));
    }
    // Hachures: a short stroke down the slope on each side every few steps.
    for (let k = 1; k < n - 1; k += 2) {
      const t = k / (n - 1);
      const s = side(k);
      const alpha = a0 * 0.5 * envelope(t);
      for (const sign of [-1, 1]) {
        const len = range.width * (0.45 + 0.2 * ((k * 7) % 3));
        const from = [s.lon + (s.nx * sign * range.width * 0.15) / Math.max(0.2, Math.cos(s.lat * DEG)), s.lat + s.ny * sign * range.width * 0.15];
        const to = [s.lon + (s.nx * sign * (range.width * 0.15 + len)) / Math.max(0.2, Math.cos(s.lat * DEG)), s.lat + s.ny * sign * (range.width * 0.15 + len)];
        addPath(set, [...from, ...to], LIFTS.relief, alpha);
      }
    }
  }
  return set;
}

/* ---------------------------------------------------------------------- clouds */

export interface Streamline {
  /** Points on the sphere (world units, at cloud height). */
  points: number[][];
  alpha: number[];
  /** Arc length at each point, in world units. */
  along: number[];
  phase: number;
}

/**
 * Cloud streamlines: thin curves that follow a simple model of the winds (trades, westerlies, polar
 * easterlies) with a slow wave and a few spiral lows. Deterministic per vault seed.
 */
export function buildClouds(seed: number): Streamline[] {
  const rnd = streamFor(seed, "earth:clouds");
  const lines: Streamline[] = [];
  const R = EARTH_R + LIFTS.cloud;
  const make = (pts: [number, number][], base: number): void => {
    if (pts.length < 6) return;
    const points: number[][] = [];
    const alpha: number[] = [];
    const along: number[] = [];
    let s = 0;
    let prev: number[] | null = null;
    pts.forEach(([lon, lat], i) => {
      const p = unit(lon, lat).map((v) => v * R);
      if (prev) s += Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
      prev = p;
      const t = i / (pts.length - 1);
      points.push(p);
      alpha.push(base * Math.sin(Math.PI * t) ** 0.8);
      along.push(s);
    });
    lines.push({ points, alpha, along, phase: rnd() });
  };
  const count = 1700;
  for (let k = 0; k < count; k++) {
    // Equal-area start points, a little more in the belts than over the poles.
    const lat0 = Math.asin(rnd() * 2 - 1) / DEG;
    if (Math.abs(lat0) > 78 && rnd() < 0.7) continue;
    let lon = rnd() * 360 - 180;
    let lat = lat0;
    const wave = 2 + Math.floor(rnd() * 3);
    const phase = rnd() * 2 * Math.PI;
    const amp = 0.25 + rnd() * 0.5;
    const steps = 30 + Math.floor(rnd() * 30);
    const pts: [number, number][] = [[lon, lat]];
    for (let i = 0; i < steps; i++) {
      const phi = lat * DEG;
      const u = -Math.cos(3 * phi); // trades blow west, westerlies east
      const v = amp * Math.sin(wave * lon * DEG + phase) * Math.sin(2 * phi);
      lon += (u * 1.25) / Math.max(0.25, Math.cos(phi));
      lat = clamp(lat + v * 1.25, -84, 84);
      pts.push([lon, lat]);
    }
    make(pts, 0.34 + 0.2 * rnd());
  }
  // Cyclones: spiral lows at mid-latitudes, three arms each, turning the way each hemisphere's lows do.
  const lows: [number, number, number][] = [];
  for (let k = 0; k < 30; k++) {
    const north = k % 2 === 0;
    lows.push([-180 + ((k + rnd() * 0.7) * 360) / 30, (north ? 1 : -1) * (34 + rnd() * 24), 0.8 + rnd() * 0.7]);
  }
  for (const [clon, clat, size] of lows) {
    for (let arm = 0; arm < 4; arm++) {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 34; i++) {
        const r = (1.4 + i * 0.34) * size;
        const a = (arm * 2 * Math.PI) / 4 + i * 0.19 * (clat > 0 ? 1 : -1);
        pts.push([clon + (r * Math.cos(a)) / Math.max(0.3, Math.cos(clat * DEG)), clat + r * Math.sin(a) * 0.8]);
      }
      make(pts, 0.4);
    }
  }
  return lines;
}

/** The terminator ring: a great circle in the XZ plane (the scene turns it to face away from the sun). */
export function terminatorPoints(n = 240): { pos: Float32Array; along: Float32Array } {
  const r = EARTH_R + LIFTS.terminator;
  const pos = new Float32Array(n * 2 * 3);
  const along = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let e = 0; e < 2; e++) {
      const t = ((i + e) / n) * 2 * Math.PI;
      const k = (i * 2 + e) * 3;
      pos[k] = Math.cos(t) * r;
      pos[k + 1] = 0;
      pos[k + 2] = Math.sin(t) * r;
      along[i * 2 + e] = t * r;
    }
  }
  return { pos, along };
}

/* ---------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the surface on Full (Calm: twice as long). */
  turn: 90,
  /** The clouds drift this much faster than the surface (a fraction of the surface's rate). */
  cloudExtra: 0.3,
  /** Dashes along the streamlines, world units a second. */
  flowSpeed: 7,
  /** The sun swings this far (radians) either side of its mean, over this many seconds of motion time. */
  sunSwing: 0.35,
  sunPeriod: 240,
  easeHold: 16,
  easeResume: 3.6,
  easeLevel: 4.2,
};

/** The sun's direction in the world at a motion clock (seconds): from the left and a little above. */
export function sunDirection(clock: number): Vec3 {
  const az = -62 * DEG + MOTION.sunSwing * Math.sin((2 * Math.PI * clock) / MOTION.sunPeriod);
  const el = 14 * DEG;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
}

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/* ---------------------------------------------------------------------- regions */

interface Part {
  name: string;
  group: number;
  cells: number[];
  area: number; // fraction of the sphere
  s0: number; // sin(latitude) range of the cells
  s1: number;
}

const cellLat = (cell: number): number => -90 + (Math.floor(cell / COLS) + 0.5) * CELL;
const cellLon = (cell: number): number => -180 + ((cell % COLS) + 0.5) * CELL;

function makePart(name: string, group: number, cells: number[]): Part {
  let area = 0;
  let s0 = 1;
  let s1 = -1;
  for (const c of cells) {
    const lat = cellLat(c);
    area += (Math.cos(lat * DEG) * CELL * CELL * DEG * DEG) / (4 * Math.PI);
    s0 = Math.min(s0, Math.sin((lat - CELL / 2) * DEG));
    s1 = Math.max(s1, Math.sin((lat + CELL / 2) * DEG));
  }
  return { name, group, cells, area, s0, s1 };
}

/** Cut a part in two at the weighted median along its principal axis (found by power iteration). */
function splitPart(part: Part, n: number): [Part, Part] {
  const v: number[][] = part.cells.map((c) => unit(cellLon(c), cellLat(c)));
  const w = part.cells.map((c) => Math.cos(cellLat(c) * DEG));
  const mean = [0, 0, 0];
  let total = 0;
  v.forEach((p, i) => {
    for (let d = 0; d < 3; d++) mean[d] += p[d] * w[i];
    total += w[i];
  });
  for (let d = 0; d < 3; d++) mean[d] /= total;
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  v.forEach((p, i) => {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[a * 3 + b] += w[i] * (p[a] - mean[a]) * (p[b] - mean[b]);
  });
  let axis = [0.577, 0.5, 0.64];
  for (let it = 0; it < 24; it++) {
    const next = [0, 1, 2].map((a) => cov[a * 3] * axis[0] + cov[a * 3 + 1] * axis[1] + cov[a * 3 + 2] * axis[2]);
    const len = Math.hypot(next[0], next[1], next[2]) || 1;
    axis = next.map((x) => x / len);
  }
  const order = part.cells.map((_, i) => i).sort((a, b) => {
    const pa = (v[a][0] - mean[0]) * axis[0] + (v[a][1] - mean[1]) * axis[1] + (v[a][2] - mean[2]) * axis[2];
    const pb = (v[b][0] - mean[0]) * axis[0] + (v[b][1] - mean[1]) * axis[1] + (v[b][2] - mean[2]) * axis[2];
    return pa - pb || part.cells[a] - part.cells[b];
  });
  let acc = 0;
  let cut = order.length;
  for (let k = 0; k < order.length; k++) {
    acc += w[order[k]];
    if (acc >= total / 2) {
      cut = k + 1;
      break;
    }
  }
  const lo = order.slice(0, cut).map((i) => part.cells[i]);
  const hi = order.slice(cut).map((i) => part.cells[i]);
  return [makePart(`${part.name} ${n}a`, part.group, lo), makePart(`${part.name} ${n}b`, part.group, hi)];
}

export interface Parts {
  /** Biggest first; folder g gets parts[g]. */
  parts: Part[];
  /** Region index of each raster cell, -1 where none. */
  owner: Int16Array;
}

const partCache = new Map<number, Parts>();

/**
 * The land regions for a vault with `count` folders. Six landmasses to start: Eurasia, Africa, North
 * America, South America, Antarctica, Oceania (Australia, New Guinea, New Zealand). With more folders the
 * largest region is cut in two, again and again.
 */
export function landParts(count: number): Parts {
  const key = Math.min(count, 4096);
  const hit = partCache.get(key);
  if (hit) return hit;
  const raster = land();
  const byGroup: number[][] = Array.from({ length: GROUP_COUNT + 1 }, () => []);
  for (let c = 0; c < raster.length; c++) if (raster[c]) byGroup[raster[c]].push(c);
  let parts = byGroup
    .slice(1)
    .map((cells, g) => makePart(GROUPS[g + 1], g + 1, cells))
    .sort((a, b) => b.area - a.area || a.group - b.group);
  let splits = 0;
  while (parts.length < key) {
    parts.sort((a, b) => b.area - a.area || (a.name < b.name ? -1 : 1));
    const [x, y] = splitPart(parts[0], splits++);
    parts = [x, y, ...parts.slice(1)];
  }
  parts.sort((a, b) => b.area - a.area || (a.name < b.name ? -1 : 1));
  parts = parts.slice(0, Math.max(key, 0));
  const owner = new Int16Array(raster.length).fill(-1);
  parts.forEach((p, g) => {
    for (const c of p.cells) owner[c] = g;
  });
  const out = { parts, owner };
  if (partCache.size > 12) partCache.clear();
  partCache.set(key, out);
  return out;
}

/* ----------------------------------------------------------------------- layout */

export interface EarthRegion extends Region {
  /** The land group this region lies on. */
  group: number;
  name: string;
  area: number;
  center: Vec3;
  normal: Vec3;
}

export interface EarthLayout extends Layout {
  regions: EarthRegion[];
  /** Outward unit normal at each note (the globe's frame). */
  normals: Float32Array;
  lon: Float32Array;
  lat: Float32Array;
  hub: Uint8Array;
  owner: Int16Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  /** Half height of the core's band about the equator, in degrees; 0 with no core. */
  band: number;
  hasCore: boolean;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);

export function computeEarthLayout(graph: GraphData, seed: number): EarthLayout {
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
  const regions: EarthRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const landArea = 0.29 * 4 * Math.PI * EARTH_R * EARTH_R;
  const spacing = n > 0 ? Math.sqrt(landArea / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `earth:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const { parts, owner } = landParts(groups.length);
  const raster = inland();

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, lon: number, lat: number): void => {
    const u = unit(lon, lat);
    const r = EARTH_R + NOTE_LIFT;
    positions.set([u[0] * r, u[1] * r, u[2] * r], i * 3);
    normals.set(u, i * 3);
    lonA[i] = lon;
    latA[i] = lat;
  };

  // The core: along the equator, over the oceans only (a band when there are many).
  let band = 0;
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    band = m <= 60 ? 0 : clamp(((m * spacing * spacing) / (2 * 2 * Math.PI * EARTH_R * 0.7)) / DEG / EARTH_R, 0.8, 9);
    const rowOcean = (lat: number, lon: number): boolean => {
      for (const dl of [-1, -0.5, 0, 0.5, 1]) {
        for (const dt of [-1, 0, 1]) if (land()[cellAt(lon + dl, lat + dt)] !== 0) return false;
      }
      return true;
    };
    if (band === 0) {
      // Evenly along the equator, by ocean length.
      const oceans: number[] = [];
      for (let lon = -180; lon < 180; lon += 0.5) if (rowOcean(0, lon + 0.25)) oceans.push(lon + 0.25);
      list.forEach((i, k) => {
        const lon = oceans.length ? oceans[Math.min(oceans.length - 1, Math.floor(((k + 0.5) / m) * oceans.length))] : -30 + (k / m) * 20;
        put(i, lon, 0);
      });
    } else {
      const rnd = streamFor(seed, "earth:core");
      const o1 = rnd();
      const o2 = rnd();
      let k = 0;
      for (const i of list) {
        let lon = 0;
        let lat = 0;
        for (let guard = 0; guard < 4000; guard++, k++) {
          lon = -180 + 360 * ((o1 + 0.5 + k * A1) % 1);
          lat = band * (2 * ((o2 + 0.5 + k * A2) % 1) - 1);
          if (rowOcean(lat, lon)) break;
        }
        k++;
        put(i, lon, lat);
      }
    }
  }

  groups.forEach((group, g) => {
    const part = parts[g];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `earth-part:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    let k = 0;
    for (const i of list) {
      let lon = 0;
      let lat = 0;
      let ok = false;
      for (let guard = 0; guard < 300000 && !ok; guard++, k++) {
        lon = -180 + 360 * ((o1 + 0.5 + k * A1) % 1);
        const s = part.s0 + (part.s1 - part.s0) * ((o2 + 0.5 + k * A2) % 1);
        lat = Math.asin(clamp(s, -1, 1)) / DEG;
        const cell = cellAt(lon, lat);
        ok = raster[cell] !== 0 && owner[cell] === g;
      }
      k++;
      if (!ok) {
        const cell = part.cells[(i * 7919) % part.cells.length];
        lon = cellLon(cell);
        lat = cellLat(cell);
      }
      put(i, lon, lat);
      regionIndex[i] = g;
    }
    // The region's centre: the land cell nearest the mean direction.
    const mean = [0, 0, 0];
    for (const c of part.cells) {
      const u = unit(cellLon(c), cellLat(c));
      const w = Math.cos(cellLat(c) * DEG);
      for (let d = 0; d < 3; d++) mean[d] += u[d] * w;
    }
    const ml = Math.hypot(mean[0], mean[1], mean[2]) || 1;
    let best = part.cells[0];
    let bestDot = -2;
    for (const c of part.cells) {
      const u = unit(cellLon(c), cellLat(c));
      const dot = (u[0] * mean[0] + u[1] * mean[1] + u[2] * mean[2]) / ml;
      if (dot > bestDot) {
        bestDot = dot;
        best = c;
      }
    }
    const centre = unit(cellLon(best), cellLat(best));
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      group: part.group,
      name: part.name,
      area: part.area,
      center: [centre[0] * EARTH_R, centre[1] * EARTH_R, centre[2] * EARTH_R],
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
    const nn = region.normal;
    const rr = EARTH_R + 4;
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [nn[0] * rr, nn[1] * rr, nn[2] * rr] });
  });
  if (hasCore) {
    const lon = (() => {
      const ids = [...Array(n).keys()].filter((i) => isRoot[i]);
      const sorted = ids.map((i) => lonA[i]).sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? -25;
    })();
    const u = unit(lon, 0);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [u[0] * (EARTH_R + 4), u[1] * (EARTH_R + 4), u[2] * (EARTH_R + 4)] });
  }

  return {
    radius: EARTH_RADIUS,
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
    owner,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    band,
    hasCore,
  };
}

/** Which region lies under a longitude and latitude: its index, -1 on the core's band, null for none. */
export function regionAt(layout: EarthLayout, lon: number, lat: number): number | null {
  if (layout.hasCore) {
    if (land()[cellAt(lon, lat)] === 0 && Math.abs(lat) <= Math.max(layout.band, 1.5)) return -1;
  }
  const g = layout.owner[cellAt(lon, lat)];
  return g >= 0 && g < layout.regions.length ? g : null;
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

/** The angle (radians) between two notes as seen from the globe's centre. */
export function arcAngle(layout: EarthLayout, a: number, b: number): number {
  const N = layout.normals;
  return Math.acos(clamp(N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2], -1, 1));
}

export function earthSegments(layout: EarthLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((4 + (arcAngle(layout, a, b) / DEG) / 3.2) * share), 3, 34);
}

/** The arc's height above the surface (world units) at its middle, for an angle between its ends. */
export const arcHeight = (angle: number): number => EARTH_R * (0.012 + 0.07 * Math.sin(angle / 2) ** 2);

/**
 * Calls emit once per segment of the arc from note a to note b: a great circle that lifts off the surface
 * in a smooth arch, so it never cuts through the globe. World units.
 */
export function eachEarthSegment(layout: EarthLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = earthSegments(layout, a, b)): void {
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
    const len = Math.hypot(x, y, z) || 1;
    // Antipodal notes: any plane works; the sum can vanish.
    if (len < 1e-6) {
      x = -ua[2];
      y = 0;
      z = ua[0];
    }
    const r = EARTH_R + NOTE_LIFT + height * Math.sin(Math.PI * t);
    const k = r / (Math.hypot(x, y, z) || 1);
    return [x * k, y * k, z * k];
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
export function buildEarthLinks(layout: EarthLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = earthSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      eachEarthSegment(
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

export { COLS, ROWS };
