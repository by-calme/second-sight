// The Beryl design's pure maths: an emerald-cut gemstone (a rectangular step cut with cut corners), its rings and
// facets, the hatching that engraves each facet, the hall of mirrors inside it (the pavilion seen through the
// table, refracted and nested), the "jardin" of inclusions, the layout of notes on the crown's facets, and the
// links that ride over them. No three.js and no DOM here, so the tests run it in plain node.
// World units: the girdle is 2 HW wide and 2 HL long (+Z is the long axis), +Y is up the stone's axis.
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
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const DEG = Math.PI / 180;

/* ----------------------------------------------------------------------- proportions */

/** Half width and half length of the girdle (1 : 1.35, the classic emerald cut), and the cut of its corners. */
export const HW = 60;
export const HL = 81;
export const CUT = 24;
/** The table: about two thirds of the width. */
export const TABLE = { hw: 38, hl: 56, c: 15 };
export const GIRDLE_Y = 0.8;
export const TABLE_Y = 23;
export const KEEL_Y = -46;
/** The keel line is this fraction of the girdle's length. */
export const KEEL_LENGTH = 0.58;
export const CROWN_ROWS = 3;
export const PAVILION_ROWS = 4;
/** Where the middle of the stone is (the camera looks here and the stone turns about it). */
export const MID_Y = (TABLE_Y + KEEL_Y) / 2;
/** The bounding sphere about the middle. */
export const BERYL_R = 96;
/** What the UI sees as the design's size: its zoom runs 0.25 to 5 of this. */
export const BERYL_RADIUS = 540;
/** Notes float this far above the facet. */
export const NOTE_LIFT = 0.7;

export interface Ring {
  hw: number;
  hl: number;
  c: number;
  y: number;
}

/** The eight corners of a ring (a rectangle with its corners cut), counter-clockwise from above. */
export function ringPoints(r: Ring): Vec3[] {
  const { hw, hl, c, y } = r;
  return [
    [hw, y, hl - c],
    [hw - c, y, hl],
    [-(hw - c), y, hl],
    [-hw, y, hl - c],
    [-hw, y, -(hl - c)],
    [-(hw - c), y, -hl],
    [hw - c, y, -hl],
    [hw, y, -(hl - c)],
  ];
}

/** Crown ring k = 0 (girdle) to CROWN_ROWS (the table). */
export function crownRing(k: number): Ring {
  const u = k / CROWN_ROWS;
  return { hw: lerp(HW, TABLE.hw, u), hl: lerp(HL, TABLE.hl, u), c: lerp(CUT, TABLE.c, u), y: lerp(GIRDLE_Y, TABLE_Y, u) };
}
/** Pavilion ring j = 0 (girdle) to PAVILION_ROWS (the keel line, where the width and the cuts close to nothing). */
export function pavilionRing(j: number): Ring {
  const t = j / PAVILION_ROWS;
  return { hw: HW * (1 - t), hl: HL * (1 - t * (1 - KEEL_LENGTH)), c: CUT * (1 - t), y: lerp(-GIRDLE_Y, KEEL_Y, t) };
}
export const GIRDLE_TOP: Ring = { hw: HW, hl: HL, c: CUT, y: GIRDLE_Y };
export const GIRDLE_BOTTOM: Ring = { hw: HW, hl: HL, c: CUT, y: -GIRDLE_Y };

/* ----------------------------------------------------------------------------- facets */

export type Part = "table" | "crown" | "girdle" | "pavilion";
export interface Facet {
  part: Part;
  /** Row (0 outermost for the crown, from the girdle for the pavilion) and position round the ring. */
  row: number;
  i: number;
  pts: Vec3[];
  normal: Vec3;
  area: number;
  /** The two rings' edges the facet lies between (for hatching), as [a0, a1, b0, b1]; absent for the table. */
  quad?: [Vec3, Vec3, Vec3, Vec3];
}

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const same = (a: Vec3, b: Vec3): boolean => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 1e-6;
const mix = (a: ArrayLike<number>, b: ArrayLike<number>, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function makeFacet(part: Part, row: number, i: number, raw: Vec3[], quad?: [Vec3, Vec3, Vec3, Vec3]): Facet | null {
  const pts: Vec3[] = [];
  for (const p of raw) if (!pts.length || !same(pts[pts.length - 1], p)) pts.push(p);
  if (pts.length > 1 && same(pts[0], pts[pts.length - 1])) pts.pop();
  if (pts.length < 3) return null;
  // Newell's normal; turned to point away from the stone's middle.
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    const q = pts[(k + 1) % pts.length];
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  if (l < 1e-9) return null;
  let n: Vec3 = [nx / l, ny / l, nz / l];
  const c = pts.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]).map((v) => v / pts.length);
  if (dot(n, sub(c, [0, MID_Y, 0])) < 0) n = [-n[0], -n[1], -n[2]];
  return { part, row, i, pts, normal: n, area: l / 2, quad };
}

/** Every facet: the table, three crown rows, the girdle, and four pavilion rows. Deterministic, no seed. */
export function buildFacets(): Facet[] {
  const out: Facet[] = [];
  const add = (f: Facet | null): void => {
    if (f) out.push(f);
  };
  add(makeFacet("table", 0, 0, ringPoints(crownRing(CROWN_ROWS))));
  // Crown: row 0 touches the girdle, the last row touches the table.
  for (let row = 0; row < CROWN_ROWS; row++) {
    const A = ringPoints(crownRing(row));
    const B = ringPoints(crownRing(row + 1));
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      add(makeFacet("crown", row, i, [A[i], A[j], B[j], B[i]], [A[i], A[j], B[i], B[j]]));
    }
  }
  {
    const A = ringPoints(GIRDLE_TOP);
    const B = ringPoints(GIRDLE_BOTTOM);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      add(makeFacet("girdle", 0, i, [A[i], A[j], B[j], B[i]], [A[i], A[j], B[i], B[j]]));
    }
  }
  for (let row = 0; row < PAVILION_ROWS; row++) {
    const A = ringPoints(pavilionRing(row));
    const B = ringPoints(pavilionRing(row + 1));
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      add(makeFacet("pavilion", row, i, [A[i], A[j], B[j], B[i]], [A[i], A[j], B[i], B[j]]));
    }
  }
  return out;
}
export const FACETS: readonly Facet[] = buildFacets();
export const CROWN_FACETS: readonly Facet[] = FACETS.filter((f) => f.part === "table" || f.part === "crown");

/** The closed solid as triangles (for the depth-only shape that hides the far side). Flat xyz. */
export function solidTriangles(): Float32Array {
  const out: number[] = [];
  for (const f of FACETS) for (let k = 1; k + 1 < f.pts.length; k++) out.push(...f.pts[0], ...f.pts[k], ...f.pts[k + 1]);
  return Float32Array.from(out);
}

/** The height of the crown's surface above (x, z): the crown is convex, so it is the lowest of its facets' planes. */
export function crownHeight(x: number, z: number): number {
  let h = Infinity;
  for (const f of CROWN_FACETS) {
    if (f.normal[1] < 0.05) continue;
    const p = f.pts[0];
    h = Math.min(h, p[1] - (f.normal[0] * (x - p[0]) + f.normal[2] * (z - p[2])) / f.normal[1]);
  }
  return h;
}

/* ------------------------------------------------------------------------------ lines */

export interface LineSet {
  pos: number[];
  alpha: number[];
}
export const lineSet = (): LineSet => ({ pos: [], alpha: [] });
function seg(set: LineSet, p: ArrayLike<number>, q: ArrayLike<number>, a: number): void {
  if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6) return;
  set.pos.push(p[0], p[1], p[2], q[0], q[1], q[2]);
  set.alpha.push(a, a);
}
function ringEdges(set: LineSet, r: Ring, a: number): void {
  const P = ringPoints(r);
  for (let i = 0; i < 8; i++) seg(set, P[i], P[(i + 1) % 8], a);
}
function joinRings(set: LineSet, ra: Ring, rb: Ring, a: number): void {
  const A = ringPoints(ra);
  const B = ringPoints(rb);
  for (let i = 0; i < 8; i++) seg(set, A[i], B[i], a);
}

/**
 * The facet edges, the brightest layer: the girdle and the table's outline strongest, then the crown's steps, then the
 * pavilion's (which is mostly seen through the stone), the keel line bright again.
 */
export function buildEdges(): LineSet {
  const set = lineSet();
  ringEdges(set, GIRDLE_TOP, 1);
  ringEdges(set, crownRing(CROWN_ROWS), 0.95);
  for (let k = 1; k < CROWN_ROWS; k++) ringEdges(set, crownRing(k), 0.8);
  for (let k = 0; k < CROWN_ROWS; k++) joinRings(set, crownRing(k), crownRing(k + 1), 0.78);
  ringEdges(set, GIRDLE_BOTTOM, 0.9);
  joinRings(set, GIRDLE_TOP, GIRDLE_BOTTOM, 0.5);
  for (let j = 1; j < PAVILION_ROWS; j++) ringEdges(set, pavilionRing(j), 0.62);
  ringEdges(set, pavilionRing(PAVILION_ROWS), 0.9);
  for (let j = 0; j < PAVILION_ROWS; j++) joinRings(set, pavilionRing(j), pavilionRing(j + 1), 0.62);
  return set;
}

const LIGHT: Vec3 = (() => {
  const v: Vec3 = [-0.38, 0.8, 0.46];
  const l = len(v);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
const hash1 = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** World units between hatching lines: close enough that the facets read as engraved with flowing hairlines. */
export const HATCH = 0.62;
/** The pavilion's engraving, seen through the stone, runs across its facets and is a little coarser. */
export const HATCH_BACK = 0.95;

/**
 * The engraving: fine lines across every facet, parallel to its long edges, each facet as bright as it faces the
 * light, so the stone reads as a luminous line drawing. The crown, girdle and table (drawn with the depth test).
 */
export function buildHatch(spacing = HATCH): LineSet {
  const set = lineSet();
  FACETS.forEach((f, fi) => {
    if (f.part === "pavilion") return;
    const lit = Math.max(0, dot(f.normal, LIGHT));
    const base = 0.08 + 0.4 * lit ** 1.4;
    // Lines dim toward their facet's edges, so each facet reads as its own bevel and the edges stand out.
    const line = (p: Vec3, q: Vec3, k: number, v = 0.5): void => seg(set, p, q, base * (0.72 + 0.56 * hash1(fi, k)) * (0.12 + 0.88 * Math.sin(Math.PI * v) ** 0.85));
    if (f.part === "table") {
      // Long lines down the table, side to side.
      // The table is the stone's window: only a few faint lines, so the hall of mirrors beneath shows through.
      const n = Math.floor((2 * TABLE.hw) / (spacing * 2.6));
      for (let k = 1; k < n; k++) {
        const x = -TABLE.hw + (k * 2 * TABLE.hw) / n;
        const flat = TABLE.hw - TABLE.c;
        const half = Math.abs(x) <= flat ? TABLE.hl : TABLE.hl - (Math.abs(x) - flat);
        line([x, TABLE_Y, -half], [x, TABLE_Y, half], k, 0.5 + 0.5 * Math.sin(k * 2.3) * 0.2);
      }
      return;
    }
    if (!f.quad) return;
    const [a0, a1, b0, b1] = f.quad;
    const width = len(sub(mix(a0, a1, 0.5), mix(b0, b1, 0.5)));
    const n = Math.max(1, Math.round(width / spacing));
    for (let k = 1; k < n; k++) {
      const v = k / n;
      line(mix(a0, b0, v), mix(a1, b1, v), k, v);
    }
  });
  return set;
}

/**
 * The pavilion's engraving, drawn across its facets (down the slope), so that seen through the table it crosses the
 * crown's lines. Meant to be drawn without the depth test, with the hall of mirrors.
 */
export function buildBackHatch(spacing = HATCH_BACK): LineSet {
  const set = lineSet();
  FACETS.forEach((f, fi) => {
    if (f.part !== "pavilion" || !f.quad) return;
    const [a0, a1, b0, b1] = f.quad;
    const across = len(sub(a1, a0));
    const n = Math.round(across / spacing);
    const lit = 0.5 + 0.5 * dot(f.normal, LIGHT);
    // Dimmer toward the keel, where the lines crowd together.
    const base = (0.1 + 0.16 * (1 - lit)) * (f.row === PAVILION_ROWS - 1 ? 0.35 : 1 - 0.2 * f.row);
    for (let k = 1; k < n; k++) {
      const u = k / n;
      // The last row stops short of the keel: lines crowding into it would blaze there.
      const run = f.row === PAVILION_ROWS - 1 ? 0.62 : 1;
      seg(set, mix(a0, a1, u), mix(mix(a0, b0, run), mix(a1, b1, run), u), base * (0.7 + 0.6 * hash1(fi, k + 99)));
    }
  });
  return set;
}

/** The pavilion's edges as bare segments: seen through the table, they are the stone's back facets. */
function pavilionWire(): [Vec3, Vec3, number][] {
  const out: [Vec3, Vec3, number][] = [];
  const add = (p: Vec3, q: Vec3, depth: number): void => {
    if (len(sub(p, q)) > 1e-6) out.push([p, q, depth]);
  };
  for (let j = 0; j <= PAVILION_ROWS; j++) {
    const P = ringPoints(pavilionRing(j));
    for (let i = 0; i < 8; i++) add(P[i], P[(i + 1) % 8], j / PAVILION_ROWS);
  }
  for (let j = 0; j < PAVILION_ROWS; j++) {
    const A = ringPoints(pavilionRing(j));
    const B = ringPoints(pavilionRing(j + 1));
    for (let i = 0; i < 8; i++) add(A[i], B[i], (j + 0.5) / PAVILION_ROWS);
  }
  return out;
}

/** The refracted copies' scales: each generation of reflection is smaller and dimmer. */
export const ECHO_SCALES = [0.85, 0.72, 0.6, 0.5, 0.41, 0.33, 0.26];
const ECHO_Y = 3;

/** Where an edge of the pavilion lands in its nth refracted copy: shrunk about the axis, turned over and lifted into the crown. */
export function echoPoint(p: ArrayLike<number>, s: number): Vec3 {
  return [p[0] * s, ECHO_Y + s * 0.5 * -p[1], p[2] * s];
}

/**
 * Inside the stone, the middle layer: the back facets seen through the table (the pavilion's own edges), then
 * a scaled, inset copy of them for each generation of internal reflection, nested like a hall of mirrors, and the
 * table's outline repeated down the crown. Meant to be drawn without the depth test (a clear stone shows its back).
 */
export function buildHall(): LineSet {
  const set = lineSet();
  const wire = pavilionWire();
  for (const [p, q, d] of wire) seg(set, p, q, 0.58 - 0.2 * d);
  ECHO_SCALES.forEach((s, g) => {
    const a = 0.58 * 0.8 ** g;
    for (const [p, q, d] of wire) seg(set, echoPoint(p, s), echoPoint(q, s), a * (1 - 0.75 * d ** 4));
  });
  // The table's own reflection, repeated down into the stone.
  for (let k = 1; k <= 9; k++) {
    const r = crownRing(CROWN_ROWS);
    const s = 1 - 0.065 * k;
    ringEdges(set, { hw: r.hw * s, hl: r.hl * s, c: r.c * s, y: TABLE_Y - 1.7 * k }, 0.46 * 0.86 ** (k - 1));
  }
  // The crown's steps, mirrored in the pavilion's face: a ghost of each row just below the girdle.
  for (let k = 1; k < CROWN_ROWS; k++) {
    const r = crownRing(k);
    ringEdges(set, { hw: r.hw * 0.74, hl: r.hl * 0.74, c: r.c * 0.74, y: -8 - 7 * k }, 0.2);
  }
  return set;
}

/** Is (x, y, z) well inside the stone? A cheap conservative test (margin 0..1 of the local size). */
export function insideStone(x: number, y: number, z: number, margin = 0.78): boolean {
  if (y > TABLE_Y - 1.5 || y < KEEL_Y + 3) return false;
  let hw: number;
  let hl: number;
  if (y >= GIRDLE_Y) {
    const u = (y - GIRDLE_Y) / (TABLE_Y - GIRDLE_Y);
    hw = lerp(HW, TABLE.hw, u);
    hl = lerp(HL, TABLE.hl, u);
  } else {
    const t = clamp((-y - GIRDLE_Y) / (GIRDLE_Y - KEEL_Y), 0, 1);
    hw = HW * (1 - t);
    hl = HL * (1 - t * (1 - KEEL_LENGTH));
  }
  return Math.abs(x) < hw * margin && Math.abs(z) < hl * margin;
}

/**
 * The jardin: the emerald's own garden of inclusions. Short feathery wisps (a drifting spine with fine barbs to
 * either side, fewer and shorter along it) and long fine needles. Seeded per vault; the faintest layer.
 */
export function buildJardin(seed: number): LineSet {
  const set = lineSet();
  const rnd = streamFor(seed, "beryl:jardin");
  const inside = (x: number, y: number, z: number): boolean => insideStone(x, y, z, 0.72);
  const anchor = (): Vec3 => {
    for (let g = 0; g < 200; g++) {
      const p: Vec3 = [(rnd() * 2 - 1) * HW * 0.7, lerp(-26, 17, rnd()), (rnd() * 2 - 1) * HL * 0.7];
      if (inside(p[0], p[1], p[2])) return p;
    }
    return [0, 4, 0];
  };
  const wisps = 16;
  for (let w = 0; w < wisps; w++) {
    let p = anchor();
    let heading = rnd() * 2 * Math.PI;
    let pitch = (rnd() - 0.5) * 1.1;
    const steps = 6 + Math.floor(rnd() * 6);
    const step = 1.1 + rnd() * 1.1;
    const a0 = 0.16 + 0.12 * rnd();
    for (let s = 0; s < steps; s++) {
      heading += (rnd() - 0.5) * 0.9;
      pitch += (rnd() - 0.5) * 0.5;
      const d: Vec3 = [Math.cos(heading) * Math.cos(pitch), Math.sin(pitch), Math.sin(heading) * Math.cos(pitch)];
      const q: Vec3 = [p[0] + d[0] * step, p[1] + d[1] * step, p[2] + d[2] * step];
      if (!inside(q[0], q[1], q[2])) break;
      const a = a0 * (1 - 0.5 * (s / steps));
      seg(set, p, q, a);
      // Barbs: two fine feathers, swept back.
      if (s % 2 === 0) {
        for (const side of [-1, 1]) {
          const ang = heading + side * (0.7 + 0.5 * rnd());
          const blen = step * (0.55 + 0.9 * rnd()) * (1 - 0.5 * (s / steps));
          const e: Vec3 = [p[0] + Math.cos(ang) * blen, p[1] + (rnd() - 0.5) * blen * 0.5, p[2] + Math.sin(ang) * blen];
          if (inside(e[0], e[1], e[2])) seg(set, p, e, a * 0.72);
        }
      }
      p = q;
    }
  }
  // Needles: long, fine, nearly parallel (rutile-like), a few lying close to the stone's long axis.
  const needles = 11;
  const lean = rnd() * Math.PI;
  for (let k = 0; k < needles; k++) {
    const p = anchor();
    const ang = lean + (rnd() - 0.5) * 0.5;
    const l = 4 + rnd() * 11;
    const d: Vec3 = [Math.cos(ang) * 0.9, (rnd() - 0.5) * 0.5, Math.sin(ang) * 0.9];
    const m = len(d);
    const q: Vec3 = [p[0] + (d[0] / m) * l, p[1] + (d[1] / m) * l, p[2] + (d[2] / m) * l];
    if (inside(q[0], q[1], q[2])) seg(set, p, q, 0.14 + 0.14 * rnd());
  }
  return set;
}

/** Facet corners a sparkle may flash on: the crown's ring corners, with the way each faces. */
export interface Corner {
  p: Vec3;
  n: Vec3;
}
export function buildCorners(): Corner[] {
  const out: Corner[] = [];
  for (const row of [0, 1, 2, 3]) {
    const P = ringPoints(crownRing(row));
    P.forEach((p) => {
      let n: Vec3 = [0, 0, 0];
      for (const f of CROWN_FACETS) if (f.pts.some((q) => same(q, p))) n = [n[0] + f.normal[0], n[1] + f.normal[1], n[2] + f.normal[2]];
      const l = len(n) || 1;
      out.push({ p, n: [n[0] / l, n[1] / l, n[2] / l] });
    });
  }
  return out;
}
export const CORNERS: readonly Corner[] = buildCorners();

/* ----------------------------------------------------------------------------- layout */

export interface BerylRegion extends Region {
  /** The region's share of the crown's area, as cumulative-area bounds. */
  s0: number;
  s1: number;
  center: Vec3;
  normal: Vec3;
}

export interface BerylLayout extends Layout {
  regions: BerylRegion[];
  normals: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** Per crown facet (CROWN_FACETS order): the region it belongs to; -1 = the core. */
  facetRegion: Int32Array;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);

/** The crown walked from the table out to the girdle: facets in this order, then the cumulative area. */
export interface Walk {
  order: number[];
  tris: { facet: number; p: [Vec3, Vec3, Vec3]; area: number }[];
  cum: number[];
  /** Cumulative area at the end of each facet in `order`. */
  facetEnd: number[];
  total: number;
}

export function crownWalk(): Walk {
  // Table, then the row against the table outward to the girdle, each row once round.
  const order: number[] = [];
  const idx = (part: Part, row: number): number[] => CROWN_FACETS.map((f, k) => (f.part === part && f.row === row ? k : -1)).filter((k) => k >= 0);
  order.push(...idx("table", 0));
  for (let row = CROWN_ROWS - 1; row >= 0; row--) order.push(...idx("crown", row));
  const tris: Walk["tris"] = [];
  const cum: number[] = [];
  const facetEnd: number[] = [];
  let total = 0;
  for (const fi of order) {
    const f = CROWN_FACETS[fi];
    for (let k = 1; k + 1 < f.pts.length; k++) {
      const p: [Vec3, Vec3, Vec3] = [f.pts[0], f.pts[k], f.pts[k + 1]];
      const area = len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2;
      cum.push(total);
      total += area;
      tris.push({ facet: fi, p, area });
    }
    facetEnd.push(total);
  }
  return { order, tris, cum, facetEnd, total };
}
const WALK = crownWalk();

/** The point a fraction s of the crown's area along the walk, and which facet it is on. `b` spreads it across the triangle. */
export function walkPoint(s: number, b: number, walk: Walk = WALK): { p: Vec3; facet: number } {
  const target = clamp(s, 0, 1 - 1e-9) * walk.total;
  let lo = 0;
  let hi = walk.tris.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (walk.cum[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  const t = walk.tris[lo];
  const a = clamp((target - walk.cum[lo]) / t.area, 0, 1);
  const r = Math.sqrt(a);
  const w0 = 1 - r;
  const w1 = r * (1 - b);
  const w2 = r * b;
  return { p: [t.p[0][0] * w0 + t.p[1][0] * w1 + t.p[2][0] * w2, t.p[0][1] * w0 + t.p[1][1] * w1 + t.p[2][1] * w2, t.p[0][2] * w0 + t.p[1][2] * w1 + t.p[2][2] * w2], facet: t.facet };
}

/** Folders' cuts along the walk (fractions of the area from `from` to 1), snapped to facet edges when there are facets enough. */
export function sliceCuts(counts: readonly number[], from: number, walk: Walk = WALK): number[] {
  const k = counts.length;
  if (k === 0) return [];
  const total = counts.reduce((s, c) => s + c, 0);
  const mean = total / k;
  const w = counts.map((c) => Math.max(0.0001, c + 0.3 * mean));
  const W = w.reduce((s, x) => s + x, 0);
  const raw: number[] = [];
  let acc = 0;
  for (let g = 0; g < k - 1; g++) {
    acc += w[g];
    raw.push(from + (1 - from) * (acc / W));
  }
  const edges = walk.facetEnd.map((e) => e / walk.total).filter((e) => e > from + 1e-9 && e < 1 - 1e-9);
  if (raw.length > edges.length) return raw;
  const out: number[] = [];
  let first = 0;
  raw.forEach((r, n) => {
    const left = raw.length - 1 - n;
    const usable = edges.slice(first, edges.length - left);
    let best = usable[0];
    for (const e of usable) if (Math.abs(e - r) < Math.abs(best - r)) best = e;
    out.push(best);
    first = edges.indexOf(best) + 1;
  });
  return out;
}

export function computeBerylLayout(graph: GraphData, seed: number): BerylLayout {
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
  const regions: BerylRegion[] = [];
  const anchors: RegionAnchor[] = [];

  const walk = WALK;
  const spacing = n > 0 ? Math.sqrt(walk.total / n) : 0;
  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `beryl:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const tableEnd = walk.facetEnd[0] / walk.total;
  const from = hasCore ? tableEnd : 0;
  const cuts = sliceCuts(groups.map((g) => g.count), from, walk);

  const byLinks = (list: number[]): number[] =>
    list
      .map((i) => ({ i, d: fieldDegree[i], k: streamFor(seed, nodes[i].id)() }))
      .sort((a, b) => b.d - a.d || a.k - b.k)
      .map((o) => o.i);

  const put = (i: number, p: Vec3, facet: number): void => {
    const nrm = CROWN_FACETS[facet].normal;
    positions[i * 3] = p[0] + nrm[0] * NOTE_LIFT;
    positions[i * 3 + 1] = p[1] + nrm[1] * NOTE_LIFT;
    positions[i * 3 + 2] = p[2] + nrm[2] * NOTE_LIFT;
    normals.set(nrm, i * 3);
  };

  // The core: the best-linked notes in the middle of the table, spread on its area.
  if (hasCore) {
    const list = byLinks(members.get("")!);
    const o1 = streamFor(seed, "beryl:core")();
    list.forEach((i, k) => {
      const s = tableEnd * (0.04 + 0.92 * ((k + 0.5) / list.length));
      const w = walkPoint(s * 0.999, (o1 + 0.5 + k * A2) % 1, walk);
      put(i, w.p, w.facet);
    });
  }

  const facetRegion = new Int32Array(CROWN_FACETS.length).fill(-1);
  groups.forEach((group, g) => {
    const s0 = g === 0 ? from : cuts[g - 1];
    const s1 = g < cuts.length ? cuts[g] : 1;
    const list = byLinks(members.get(group.folder)!);
    const rnd = streamFor(seed, `beryl-slice:${group.folder}`);
    const o1 = rnd();
    const o2 = rnd();
    list.forEach((i, k) => {
      const s = s0 + (s1 - s0) * ((o1 + 0.5 + k * A1) % 1);
      const w = walkPoint(s, (o2 + 0.5 + k * A2) % 1, walk);
      put(i, w.p, w.facet);
      regionIndex[i] = g;
    });
    const mid = walkPoint((s0 + s1) / 2, 0.5, walk);
    const nrm = CROWN_FACETS[mid.facet].normal;
    regions.push({
      folder: group.folder,
      count: group.count,
      r0: 0,
      r1: 0,
      a0: 0,
      a1: 0,
      s0,
      s1,
      center: mid.p,
      normal: nrm,
    });
  });
  // Facets belong to the region their middle falls in.
  walk.order.forEach((fi, pos) => {
    const startS = (pos === 0 ? 0 : walk.facetEnd[pos - 1]) / walk.total;
    const mid = (startS + walk.facetEnd[pos] / walk.total) / 2;
    if (hasCore && mid < tableEnd) return;
    const r = regions.findIndex((reg) => mid >= reg.s0 && mid < reg.s1);
    facetRegion[fi] = r >= 0 ? r : regions.length - 1;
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
    const p: Vec3 = [region.center[0] + region.normal[0] * 4, region.center[1] + region.normal[1] * 4, region.center[2] + region.normal[2] * 4];
    anchors.push({ folder: region.folder, label: region.folder === "" ? "Root" : region.folder, count: region.count, color: grey(r), position: p });
  });
  if (hasCore) {
    const c = walkPoint(tableEnd * 0.5, 0.5, walk);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [c.p[0], c.p[1] + 4, c.p[2]] });
  }

  return {
    radius: BERYL_RADIUS,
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
    facetRegion,
  };
}

/** The region under a crown facet: its index, -1 on the table when it holds the core, or the last region otherwise. */
export function regionOfFacet(layout: BerylLayout, facet: number): number | null {
  if (facet < 0 || facet >= layout.facetRegion.length) return null;
  const r = layout.facetRegion[facet];
  if (r >= 0) return r;
  return layout.hasCore ? -1 : layout.regions.length ? layout.regions.length - 1 : null;
}

/* ------------------------------------------------------------------------------ links */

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

const dist = (layout: BerylLayout, a: number, b: number): number => {
  const P = layout.positions;
  return Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
};
export function berylSegments(layout: BerylLayout, a: number, b: number, share = 1): number {
  return clamp(Math.round((2 + dist(layout, a, b) / 3.2) * share), 3, 34);
}
/** The arc's rise above the crown at its middle, for a link of this length. */
export const arcRise = (d: number): number => Math.min(3, 0.35 + 0.012 * d);

/**
 * Calls emit once per segment of the route from note a to note b: it follows the crown's own surface (a straight
 * line over the plan, the height of the facets beneath it, and a smooth rise between), so it never cuts through the stone.
 */
export function eachBerylSegment(layout: BerylLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = berylSegments(layout, a, b)): void {
  const P = layout.positions;
  const pa = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
  const pb = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
  const rise = arcRise(dist(layout, a, b));
  const at = (t: number): number[] => {
    const x = lerp(pa[0], pb[0], t);
    const z = lerp(pa[2], pb[2], t);
    // The two ends sit a lift above their facets; blend that lift into the arc.
    const e0 = pa[1] - crownHeight(pa[0], pa[2]);
    const e1 = pb[1] - crownHeight(pb[0], pb[2]);
    return [x, crownHeight(x, z) + lerp(e0, e1, t) + rise * Math.sin(Math.PI * t), z];
  };
  let prev = pa;
  for (let i = 1; i <= segments; i++) {
    const next = i === segments ? pb : at(i / segments);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.2, 0.11, 0.075]; // within a folder, between folders, to the core

/** The links' buffers. Thinned links keep their range with no vertices. */
export function buildBerylLinks(layout: BerylLayout, folders: readonly string[]): LinkBuffers & { shown: number } {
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
    plan[k] = berylSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
    vertices += plan[k] * 2;
  }
  const out: LinkBuffers & { shown: number } = { position: new Float32Array(vertices * 3), alpha: new Float32Array(vertices), ranges: [], shown };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(4 / Math.max(degree[a], degree[b], 1)), 0.22, 1);
    const rest = ALPHA[layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      eachBerylSegment(
        layout,
        a,
        b,
        (p, q) => {
          out.position.set(p, v * 3);
          out.alpha[v++] = rest;
          out.position.set(q, v * 3);
          out.alpha[v++] = rest;
        },
        plan[k],
      );
    }
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}

/* ---------------------------------------------------------------------------- motion */

export const MOTION = {
  /** Seconds for one turn of the stone on Full (Calm: twice as long). */
  turn: 72,
  /** The tilt toward the viewer (radians), and the gentle nod about it. */
  tilt: 0.24,
  nod: 0.05,
  /** Seconds for one nod. */
  nodPeriod: 30,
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

/** The tilt about the X axis (toward the viewer) for a motion clock in seconds. */
export const tiltAt = (clock: number): number => MOTION.tilt + MOTION.nod * Math.sin((2 * Math.PI * clock) / MOTION.nodPeriod);
