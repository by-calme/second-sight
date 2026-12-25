// The Selene design's pure maths: tonight's real phase and the sun it implies, the terminator's graded
// hairlines, the libration and its easing, the hover state, and the layout of notes on the Moon's near side
// (the more-linked notes on the bigger craters). No three.js and no DOM, so the tests run it in plain node.
// World units: the ball's radius is MOON_R; +Z is the sub-Earth point (the camera's side at the opening view),
// +Y north, +X east (Mare Crisium on the right, as seen from the Earth).
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import type { Layout, Region } from "./layout";
import type { LinkBuffers } from "./links";
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";
// @ts-ignore TS5097
import { buildCraters, clamp, DEG, LIFTS, MARIA, MOON_R, smoothstep, unit, type Crater } from "./moon-geo.ts";

export { clamp, DEG, LIFTS, MOON_R, smoothstep, unit };
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const MOON_RADIUS = 560;
/** Notes float this far above the surface. */
export const NOTE_LIFT = 0.9;
/** Notes live on the face within this distance of the disc's centre (orthographic units): never at the limb. */
export const CAP = 0.97;

/* ------------------------------------------------------------------ phase */

/** The synodic month in days, and the reference new moon (2000-01-06 18:14 UTC). */
export const SYNODIC = 29.530588853;
export const NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14, 0);

/** The phase at an instant: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter, back to 1 = new. */
export function moonPhase(ms: number): number {
  const days = (ms - NEW_MOON_MS) / 86400000;
  const p = (days / SYNODIC) % 1;
  return p < 0 ? p + 1 : p;
}

/** The local calendar day, as a key: the phase is refreshed when it changes. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** "Tonight": the phase at nine in the evening on the local date of `d`. */
export function tonightPhase(d: Date): number {
  return moonPhase(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 21, 0, 0).getTime());
}

/** The sun's direction in the design's frame: behind the Moon at new, behind the viewer at full, on the right when waxing. */
export function sunDirection(phase: number, out: number[] = [0, 0, 0]): number[] {
  const psi = 2 * Math.PI * phase;
  out[0] = Math.sin(psi);
  out[1] = 0;
  out[2] = -Math.cos(psi);
  return out;
}

/** The lit fraction of the face. */
export const illumination = (phase: number): number => (1 - Math.cos(2 * Math.PI * phase)) / 2;

/** How bright the night side is drawn (earthshine), against 1 on the lit side. */
export const NIGHT = 0.12;

/** Lit weight at a surface normal, as the shaders compute it: 1 in the sun, NIGHT in the dark, a soft ramp between. */
export function lightAt(n: ArrayLike<number>, sun: ArrayLike<number>): number {
  const d = n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2];
  return NIGHT + (1 - NIGHT) * smoothstep(-0.05, 0.16, d);
}

/** The terminator: a few circles on the ball at graded offsets from the day/night line, brightest on it. */
export const TERMINATOR: readonly { c: number; alpha: number }[] = [
  { c: -0.055, alpha: 0.1 },
  { c: -0.034, alpha: 0.2 },
  { c: -0.016, alpha: 0.36 },
  { c: 0, alpha: 0.7 },
  { c: 0.016, alpha: 0.36 },
  { c: 0.034, alpha: 0.2 },
  { c: 0.055, alpha: 0.1 },
];
export const TERMINATOR_SEGMENTS = 160;

/** Positions (2 per segment, 3 per vertex) of the terminator circles for a sun direction. Fills `out` if given. */
export function terminatorPositions(sun: ArrayLike<number>, out?: Float32Array): Float32Array {
  const n = TERMINATOR_SEGMENTS;
  const pos = out ?? new Float32Array(TERMINATOR.length * n * 2 * 3);
  // Two axes across the plane perpendicular to the sun (the sun is horizontal, but any direction works).
  let ex = -sun[2];
  let ey = 0;
  let ez = sun[0];
  let hx = 0;
  let hy = 1;
  let hz = 0;
  const l = Math.hypot(ex, ez);
  if (l < 1e-6) {
    ex = 1;
    ez = 0;
  } else {
    ex /= l;
    ez /= l;
  }
  // second axis: sun x e1
  hx = sun[1] * ez - sun[2] * ey;
  hy = sun[2] * ex - sun[0] * ez;
  hz = sun[0] * ey - sun[1] * ex;
  const hl = Math.hypot(hx, hy, hz) || 1;
  hx /= hl;
  hy /= hl;
  hz /= hl;
  const R = MOON_R + LIFTS.terminator;
  let at = 0;
  TERMINATOR.forEach(({ c }) => {
    const rad = Math.sqrt(1 - c * c);
    let prev = [0, 0, 0];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * 2 * Math.PI;
      const ca = Math.cos(a) * rad;
      const sa = Math.sin(a) * rad;
      const p = [(sun[0] * c + ex * ca + hx * sa) * R, (sun[1] * c + ey * ca + hy * sa) * R, (sun[2] * c + ez * ca + hz * sa) * R];
      if (i > 0) {
        pos.set(prev, at);
        pos.set(p, at + 3);
        at += 6;
      }
      prev = p;
    }
  });
  return pos;
}

/* ----------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one libration cycle on Full (Calm: twice as long). */
  libration: 40,
  /** Peak tilt in each axis, radians. */
  amplitude: 6 * DEG,
  /** The latitude wobble trails the longitude wobble by this much. */
  lag: 1.15,
  easeHold: 16,
  easeLevel: 4.2,
  easeResume: 3.6,
  /** Seconds the hover value takes to ease between 0 and 1. */
  hoverEase: 0.32,
  /** The hover latch: it opens at once and closes only after the pointer has been away this long. */
  latch: 250,
};

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

/** The libration at a clock (seconds of motion) and an amplitude 0..1: the tilt about the east axis (x) and the north axis (y). */
export function libration(clock: number, amp = 1): { x: number; y: number } {
  const a = (2 * Math.PI * clock) / MOTION.libration;
  return { x: MOTION.amplitude * amp * Math.sin(a + MOTION.lag), y: MOTION.amplitude * amp * Math.sin(a) };
}

/** Ease the hover value toward its target (1 while the latch is open): frame-rate independent, no overshoot. */
export function hoverStep(value: number, target: number, dt: number): number {
  const k = 1 - Math.exp(-dt / (MOTION.hoverEase / 3));
  const v = value + (target - value) * k;
  return Math.abs(v - target) < 1e-3 ? target : v;
}

/* ------------------------------------------------------------------ layout */

export interface MoonRegion extends Region {
  name: string;
  /** The strip's extent across the disc (orthographic x). */
  x0: number;
  x1: number;
  center: Vec3;
  normal: Vec3;
}

export interface MoonLayout extends Layout {
  regions: MoonRegion[];
  /** Outward unit normal at each note (the Moon's own frame). */
  normals: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** How big the core's patch of Mare Tranquillitatis is drawn for this vault (1 = base size). */
  coreScale: number;
  /** The crater each note sits on (an index into `craters`), or -1. */
  craterOf: Int32Array;
  craters: Crater[];
}

/** Mare Tranquillitatis, in disc coordinates, hosts the unfiled notes. */
export const CORE = { lon: 31, lat: 9, ax: 0.15, ay: 0.095 };
const coreCentre = (): [number, number] => [Math.cos(CORE.lat * DEG) * Math.sin(CORE.lon * DEG), Math.sin(CORE.lat * DEG)];
export const coreScaleFor = (m: number): number => clamp(0.2 * Math.sqrt(Math.max(0, m)), 1, 2.4);

/** The unit normal over a point (x, y) of the disc. */
export function discNormal(x: number, y: number, out: number[] = [0, 0, 0]): number[] {
  out[0] = x;
  out[1] = y;
  out[2] = Math.sqrt(Math.max(0, 1 - x * x - y * y));
  return out;
}

const insideCore = (x: number, y: number, scale: number, grow: number): boolean => {
  const [cx, cy] = coreCentre();
  const u = (x - cx) / (CORE.ax * scale * grow);
  const v = (y - cy) / (CORE.ay * scale * grow);
  return u * u + v * v < 1;
};

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** The share of the capped disc's area to the left of x (0 at -CAP, 1 at CAP). */
const areaTo = (x: number): number => {
  const c = clamp(x / CAP, -1, 1);
  return (c * Math.sqrt(1 - c * c) + Math.asin(c) + Math.PI / 2) / Math.PI;
};
/** The inverse of areaTo, by bisection. */
export function xAtArea(share: number): number {
  let lo = -CAP;
  let hi = CAP;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (areaTo(mid) < share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

export function computeMoonLayout(graph: GraphData, seed: number, craters: Crater[] = buildCraters(seed)): MoonLayout {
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
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const craterOf = new Int32Array(n).fill(-1);
  const regions: MoonRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const coreScale = hasCore ? coreScaleFor(rootCount) : 1;
  const area = Math.PI * CAP * CAP;
  const spacing = n > 0 ? Math.sqrt(area / n) * MOON_R : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `moon:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));

  // The biggest folder takes the middle of the disc; the next go right, left, right... each a strip sized by its notes.
  const order: number[] = [];
  groups.forEach((_, g) => (g === 0 ? order.push(g) : g % 2 === 1 ? order.push(g) : order.unshift(g)));
  const weight = groups.map((g) => g.count + 0.3 * (groups.reduce((s, h) => s + h.count, 0) / Math.max(1, groups.length)));
  const total = order.reduce((s, g) => s + weight[g], 0) || 1;
  const strip: { x0: number; x1: number }[] = new Array(groups.length);
  let acc = 0;
  for (const g of order) {
    const x0 = acc === 0 ? -CAP : xAtArea(acc / total);
    acc += weight[g];
    const x1 = acc >= total - 1e-9 ? CAP : xAtArea(acc / total);
    strip[g] = { x0, x1 };
  }

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, nrm: ArrayLike<number>): void => {
    const p = [nrm[0] * (MOON_R + NOTE_LIFT), nrm[1] * (MOON_R + NOTE_LIFT), nrm[2] * (MOON_R + NOTE_LIFT)];
    positions.set(p, i * 3);
    normals.set([nrm[0], nrm[1], nrm[2]], i * 3);
  };

  // The core: a sunflower in Mare Tranquillitatis, the best-linked notes in the middle.
  const [ccx, ccy] = coreCentre();
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const m = list.length;
    const phase = streamFor(seed, "moon:core")() * 2 * Math.PI;
    list.forEach((i, k) => {
      const rho = 0.82 * Math.sqrt((k + 0.5) / m);
      const th = phase + k * GOLDEN;
      put(i, discNormal(ccx + CORE.ax * coreScale * rho * Math.cos(th), ccy + CORE.ay * coreScale * rho * Math.sin(th)));
    });
  }

  // Craters a note may sit on: on the face, clear of the limb and the core, big enough to see.
  const eligible: { k: number; x: number; y: number }[] = [];
  craters.forEach((c, k) => {
    const u = unit(c.lon, c.lat);
    if (u[2] < 0.3 || Math.hypot(u[0], u[1]) > CAP - 0.03 || c.rho * 330 < 3.2) return;
    if (hasCore && insideCore(u[0], u[1], coreScale, 1.2)) return;
    eligible.push({ k, x: u[0], y: u[1] });
  });
  eligible.sort((a, b) => craters[b.k].rho - craters[a.k].rho || a.k - b.k);

  groups.forEach((group, g) => {
    const { x0, x1 } = strip[g];
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `moon-strip:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    const mine = eligible.filter((e) => e.x >= x0 && e.x < x1 + (g === order[order.length - 1] ? 1e-9 : 0));
    let k = 0;
    list.forEach((i, rank) => {
      regionIndex[i] = g;
      if (rank < mine.length) {
        const e = mine[rank];
        craterOf[i] = e.k;
        put(i, unit(craters[e.k].lon, craters[e.k].lat));
        return;
      }
      let x = 0;
      let y = 0;
      let ok = false;
      for (let guard = 0; guard < 4000 && !ok; guard++, k++) {
        x = x0 + (x1 - x0) * ((o1 + 0.5 + k * A1) % 1);
        y = CAP * (2 * ((o2 + 0.5 + k * A2) % 1) - 1);
        ok = x * x + y * y < CAP * CAP * 0.98 && !(hasCore && insideCore(x, y, coreScale, 1.25));
      }
      k++;
      put(i, discNormal(x, y));
    });
    const xc = (x0 + x1) / 2;
    const yc = 0.4 * Math.sqrt(Math.max(0, CAP * CAP - xc * xc));
    const nrm = discNormal(xc, yc);
    const p = [nrm[0] * MOON_R, nrm[1] * MOON_R, nrm[2] * MOON_R];
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      name: "",
      x0,
      x1,
      center: [p[0], p[1], p[2]],
      normal: [nrm[0], nrm[1], nrm[2]],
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
    const p = [region.normal[0] * (MOON_R + 4), region.normal[1] * (MOON_R + 4), region.normal[2] * (MOON_R + 4)];
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: [p[0], p[1], p[2]] });
  });
  if (hasCore) {
    const nrm = discNormal(ccx, ccy);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [nrm[0] * (MOON_R + 4), nrm[1] * (MOON_R + 4), nrm[2] * (MOON_R + 4)] });
  }

  return {
    radius: MOON_RADIUS,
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
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    coreScale,
    craterOf,
    craters,
  };
}

/** Which region lies under a unit normal of the Moon's own frame: its index, -1 inside the core, null for none. */
export function regionAt(layout: MoonLayout, nx: number, ny: number, nz: number): number | null {
  if (nz < 0 || !layout.regions.length) return null;
  if (layout.hasCore && insideCore(nx, ny, layout.coreScale, 1.05)) return -1;
  let best = 0;
  let bestGap = Infinity;
  for (let r = 0; r < layout.regions.length; r++) {
    const gap = Math.max(layout.regions[r].x0 - nx, nx - layout.regions[r].x1, 0);
    if (gap < bestGap) {
      bestGap = gap;
      best = r;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ links */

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
export function arcAngle(layout: MoonLayout, a: number, b: number): number {
  const N = layout.normals;
  return Math.acos(clamp(N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2], -1, 1));
}

export function moonSegments(layout: MoonLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((4 + (arcAngle(layout, a, b) / DEG) / 3.2) * share), 3, 34);
}

/** The arc's height above the surface (world units) at its middle, for an angle between its ends. */
export const arcHeight = (angle: number): number => MOON_R * (0.012 + 0.07 * Math.sin(angle / 2) ** 2);

/** Calls emit once per segment of the arc from note a to note b: along a great circle, rising in a smooth arch. */
export function eachMoonSegment(layout: MoonLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = moonSegments(layout, a, b)): void {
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
    if (Math.hypot(x, y, z) < 1e-6) {
      x = -ua[2];
      y = 0;
      z = ua[0];
    }
    const l = Math.hypot(x, y, z) || 1;
    const r = MOON_R + NOTE_LIFT + height * Math.sin(Math.PI * t);
    return [(x / l) * r, (y / l) * r, (z / l) * r];
  };
  let prev = [layout.positions[a * 3], layout.positions[a * 3 + 1], layout.positions[a * 3 + 2]];
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? [layout.positions[b * 3], layout.positions[b * 3 + 1], layout.positions[b * 3 + 2]] : at(i / segments);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.2, 0.11, 0.08]; // within a folder, between folders, to the core

/** The links' buffers. Thinned links keep their range with no vertices. shape: long arcs fade toward their middle. */
export function buildMoonLinks(layout: MoonLayout, folders: readonly string[]): LinkBuffers & { shown: number; shape: Float32Array } {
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
    plan[k] = moonSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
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
      eachMoonSegment(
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

/** The maria's names, for the tests and the report. */
export const MARE_NAMES: string[] = MARIA.map((m) => m.name);
