// The Summit design's terrain: Mount Everest and its neighbours as a hand-authored heightfield on a circular
// block. No three.js and no DOM here, so the tests run it in plain node, and no randomness: the field is a
// smooth sum of shaped crests (the three ridges of the summit pyramid, Lhotse, Nuptse, the North Col and
// Changtse, a few lesser peaks), valley floors (the Western Cwm and the Khumbu glacier, the Rongbuk, the
// Kangshung, the Imja), a broad dome under all of it, and a little fine ruggedness.
//
// Map frame (km): X east, Y north, the summit at the origin. World frame (the block's own): x east, y up,
// z south, so the block's middle is the origin. One km is KM world units across, ELEV_K units up a metre
// (the relief is drawn about 1.6 times steeper than it is).
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Radius of the block, world units. */
export const BLOCK_R = 100;
/** World units a kilometre is wide. */
export const KM = 9.5;
/** World units a metre of height is tall, and the elevation (m) at world height 0. */
export const ELEV_K = 0.0155;
export const ELEV0 = 4600;
/** The bottom of the block: the cut shows strata between here and the terrain's edge. */
export const BOTTOM = -12;
/** The map point (km) at the block's middle. */
export const CENTRE: readonly [number, number] = [-0.5, -0.3];
/** Cells a side of the height grid. */
export const GRID = 256;
export const CELL = (2 * BLOCK_R) / GRID;

export const toWorld = (X: number, Y: number): [number, number] => [(X - CENTRE[0]) * KM, -(Y - CENTRE[1]) * KM];
export const toKm = (x: number, z: number): [number, number] => [x / KM + CENTRE[0], -z / KM + CENTRE[1]];
export const elevY = (metres: number): number => (metres - ELEV0) * ELEV_K;
export const yElev = (y: number): number => y / ELEV_K + ELEV0;
/** World height of the snow line (about 5,600 m). */
export const SNOW_Y = elevY(5650);

/* --------------------------------------------------------------------------------- the crests */

/** [X km, Y km, elevation m]. */
type Pt = readonly [number, number, number];

interface Crest {
  name: string;
  /** Steepness of the flanks (relief fall per km of run near the crest, in km). */
  steep: number;
  /** 2 = a ridge of the summit pyramid (brightest), 1 = a lesser ridge line, 0 = none. */
  ridge: 0 | 1 | 2;
  pts: readonly Pt[];
}

const SUMMIT: Pt = [0, 0, 8720];

export const CRESTS: readonly Crest[] = [
  // The West ridge: the West Shoulder, then the long rim of the Western Cwm's north side out to Lingtren, Lho La, Khumbutse and Pumori.
  { name: "west", steep: 1.5, ridge: 2, pts: [SUMMIT, [-0.55, 0.12, 8330], [-1.15, 0.3, 7720], [-2.0, 0.45, 7260], [-3.0, 0.8, 6980], [-4.2, 1.25, 6760], [-5.4, 1.5, 6749], [-6.7, 1.45, 6200], [-8.0, 2.1, 6650], [-9.6, 3.0, 7160]] },
  // The South-East ridge: the South Summit, the Balcony, the South Col, then up to Lhotse, Lhotse Middle and Lhotse Shar.
  { name: "southeast", steep: 1.55, ridge: 2, pts: [SUMMIT, [0.15, -0.38, 8749], [0.3, -0.8, 8440], [0.4, -1.2, 8090], [0.42, -1.6, 7906], [0.65, -2.25, 8200], [0.83, -2.93, 8516], [1.4, -2.97, 8414], [2.35, -3.0, 8383], [3.3, -3.4, 7500], [4.6, -4.2, 6700], [6.0, -5.0, 6100]] },
  // The North-East ridge with its steps and pinnacles, running out toward Kharta.
  { name: "northeast", steep: 1.4, ridge: 2, pts: [SUMMIT, [0.5, 0.3, 8640], [1.0, 0.75, 8380], [1.7, 1.2, 7900], [2.6, 1.9, 7200], [3.8, 2.6, 6700], [5.2, 3.4, 6200], [7.0, 4.5, 5700]] },
  // The North ridge: the shoulder, the North Col, Changtse.
  { name: "north", steep: 1.4, ridge: 1, pts: [[1.0, 0.75, 8380], [0.75, 1.4, 8050], [0.45, 2.0, 7280], [0.4, 2.45, 7020], [0.7, 3.1, 7350], [0.95, 3.8, 7543], [1.3, 5.0, 6800], [1.6, 6.3, 6100]] },
  // Nuptse, and its long ridge east to the Nuptse-Lhotse col: the south wall of the Western Cwm.
  { name: "nuptse", steep: 1.4, ridge: 1, pts: [[-8.5, -4.8, 5700], [-7.0, -3.2, 6300], [-5.4, -2.5, 7300], [-3.9, -2.3, 7861], [-2.7, -2.25, 7700], [-1.5, -2.35, 7550], [-0.5, -2.75, 7500], [0.83, -2.93, 8516]] },
  // Lesser ranges so the rest of the block is not bare.
  { name: "kangshung-south", steep: 1.2, ridge: 0, pts: [[3.2, -1.2, 6400], [4.5, -2.0, 6600], [5.8, -2.6, 6000]] },
  { name: "north-west", steep: 1.2, ridge: 0, pts: [[-4.5, 3.8, 6300], [-3.0, 4.6, 6600], [-1.8, 6.2, 6200]] },
  { name: "north-east", steep: 1.2, ridge: 0, pts: [[3.4, 5.0, 6300], [5.2, 6.6, 6000]] },
  { name: "imja-south", steep: 1.2, ridge: 0, pts: [[-1.5, -5.6, 6300], [1.5, -6.2, 6500], [3.0, -7.4, 5900]] },
  { name: "far-south-east", steep: 1.2, ridge: 0, pts: [[4.2, -6.8, 6200], [7.0, -7.8, 5800]] },
  { name: "south-west", steep: 1.25, ridge: 0, pts: [[-5.6, -5.4, 6100], [-3.4, -6.4, 6300], [-2.2, -7.6, 5900]] },
];

type Valley = readonly [number, number, number, number][]; // X, Y, floor elevation, half-width of the flat floor (km)

/** Valley floors, each a polyline: the cwm and the Khumbu glacier (out to the south-west), then the others. */
export const KHUMBU: Valley = [
  [-0.6, -1.25, 6740, 0.28], [-1.5, -0.75, 6440, 0.4], [-2.2, -0.35, 6330, 0.47], [-2.7, 0.0, 6250, 0.5], [-3.6, 0.3, 6110, 0.55], [-4.4, 0.45, 5990, 0.5],
  [-5.0, 0.4, 5600, 0.42], [-5.5, 0.2, 5420, 0.45], [-6.4, -0.5, 5330, 0.5], [-7.3, -1.5, 5230, 0.55], [-8.2, -2.8, 5140, 0.6], [-9.1, -4.3, 5050, 0.65], [-10.0, -6.0, 4960, 0.7],
];
const VALLEYS: readonly Valley[] = [
  KHUMBU,
  [[2.2, 2.5, 6300, 0.3], [2.4, 3.5, 6000, 0.4], [2.6, 4.8, 5800, 0.5], [2.7, 6.5, 5500, 0.55], [2.8, 9, 5250, 0.6], [2.9, 11, 5100, 0.65]],
  [[1.9, -0.6, 6200, 0.3], [2.8, -0.3, 5800, 0.45], [4.2, -0.5, 5500, 0.5], [6.0, -0.8, 5280, 0.55], [8.5, -1.0, 5080, 0.6], [11, -1.2, 4950, 0.65]],
  [[-1.5, -3.9, 6200, 0.35], [0.3, -4.4, 5900, 0.45], [1.5, -4.9, 5600, 0.5], [3, -5.7, 5350, 0.55], [5, -7, 5150, 0.6], [8, -8.5, 4950, 0.65]],
  [[-2.2, 2.4, 6400, 0.3], [-2.8, 4, 6000, 0.45], [-3.4, 6, 5700, 0.5], [-4, 9, 5300, 0.6]],
];

/** Where the icefall is, in map km along the Khumbu valley (its head and foot). */
export const ICEFALL: readonly [number, number] = [-4.45, -5.45];

/* ---------------------------------------------------------------------- polylines, smoothed */

/** A Catmull-Rom curve through the points (X, Y), the rest linear, cut into steps of at most `step` km. */
function smooth<T extends readonly number[]>(pts: readonly T[], step: number): number[][] {
  const out: number[][] = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const m = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < m; k++) {
      const t = k / m;
      const t2 = t * t;
      const t3 = t2 * t;
      const cr = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      const row = [cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1])];
      for (let c = 2; c < p1.length; c++) row.push(lerp(p1[c], p2[c], t));
      out.push(row);
    }
  }
  const last = pts[n - 1];
  out.push(Array.from(last));
  return out;
}

/** A crest, smoothed and laid out for fast distance tests. */
interface CrestData {
  name: string;
  steep: number;
  ridge: 0 | 1 | 2;
  /** Smoothed path: X, Y, elevation. */
  path: number[][];
  ax: Float64Array;
  ay: Float64Array;
  dx: Float64Array;
  dy: Float64Array;
  len2: Float64Array;
  e0: Float64Array;
  e1: Float64Array;
  box: [number, number, number, number];
  cut: number;
}

const Q = 0.75;
const EPS = 0.1;
const EPS_Q = EPS ** Q;
/** The crest's fall in km at a distance d km from it: a concave profile, steepest near the top, with a rounded crest. */
const fall = (d: number, steep: number): number => steep * (Math.pow(d * d + EPS * EPS, Q / 2) - EPS_Q);
const FLOOR = 4750;

function crestData(c: Crest): CrestData {
  const path = smooth(c.pts, 0.42);
  const n = path.length - 1;
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  const len2 = new Float64Array(n);
  const e0 = new Float64Array(n);
  const e1 = new Float64Array(n);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let top = 0;
  for (let i = 0; i < n; i++) {
    ax[i] = path[i][0];
    ay[i] = path[i][1];
    dx[i] = path[i + 1][0] - path[i][0];
    dy[i] = path[i + 1][1] - path[i][1];
    len2[i] = Math.max(1e-9, dx[i] * dx[i] + dy[i] * dy[i]);
    e0[i] = path[i][2];
    e1[i] = path[i + 1][2];
  }
  for (const p of path) {
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]);
    maxY = Math.max(maxY, p[1]);
    top = Math.max(top, p[2]);
  }
  // Beyond this distance the crest is lower than anything on the block.
  const drop = (top - FLOOR) / 1000;
  const cut = Math.sqrt(Math.max(0, Math.pow(drop / c.steep + EPS_Q, 2 / Q) - EPS * EPS));
  return { name: c.name, steep: c.steep, ridge: c.ridge, path, ax, ay, dx, dy, len2, e0, e1, box: [minX, minY, maxX, maxY], cut };
}

interface ValleyData {
  ax: Float64Array;
  ay: Float64Array;
  dx: Float64Array;
  dy: Float64Array;
  len2: Float64Array;
  f0: Float64Array;
  f1: Float64Array;
  w0: Float64Array;
  w1: Float64Array;
  box: [number, number, number, number];
  path: number[][];
}

function valleyData(v: Valley): ValleyData {
  const path = smooth(v, 0.4);
  const n = path.length - 1;
  const o: ValleyData = {
    ax: new Float64Array(n), ay: new Float64Array(n), dx: new Float64Array(n), dy: new Float64Array(n), len2: new Float64Array(n),
    f0: new Float64Array(n), f1: new Float64Array(n), w0: new Float64Array(n), w1: new Float64Array(n), box: [Infinity, Infinity, -Infinity, -Infinity], path,
  };
  for (let i = 0; i < n; i++) {
    o.ax[i] = path[i][0];
    o.ay[i] = path[i][1];
    o.dx[i] = path[i + 1][0] - path[i][0];
    o.dy[i] = path[i + 1][1] - path[i][1];
    o.len2[i] = Math.max(1e-9, o.dx[i] * o.dx[i] + o.dy[i] * o.dy[i]);
    o.f0[i] = path[i][2];
    o.f1[i] = path[i + 1][2];
    o.w0[i] = path[i][3];
    o.w1[i] = path[i + 1][3];
  }
  for (const p of path) {
    o.box[0] = Math.min(o.box[0], p[0]);
    o.box[1] = Math.min(o.box[1], p[1]);
    o.box[2] = Math.max(o.box[2], p[0]);
    o.box[3] = Math.max(o.box[3], p[1]);
  }
  return o;
}

/* ------------------------------------------------------------------------------- the field */

const smax = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};
const smin = (a: number, b: number, k: number): number => -smax(-a, -b, k);

const K_CREST = 260;
const K_VALLEY = 150;
/** A little less than the true summit height is asked of the crests: the soft joins add a few metres back. */
const SUMMIT_TRIM = 0;

/** Slope of the dome under the massif: high at the summit, falling to the valleys at the block's edge. */
const dome = (X: number, Y: number): number => {
  const r = Math.hypot(X, Y);
  return 5850 - 1000 * Math.min(1.4, r / 10.8);
};

/** Fine ruggedness, in about [-2, 2]: four octaves of crossed waves, fixed. */
const rugged = (X: number, Y: number): number =>
  Math.sin(X * 1.9 + Y * 0.7 + 1.3) * Math.sin(Y * 2.3 - X * 0.9 + 0.4) +
  0.55 * Math.sin(X * 4.1 - Y * 3.3 + 2.2) * Math.sin(X * 2.7 + Y * 4.9 + 1.1) +
  0.3 * Math.sin(X * 8.3 + Y * 6.1 + 0.2) * Math.sin(Y * 7.7 - X * 5.3 + 2.6) +
  0.16 * Math.sin(X * 15.7 - Y * 12.9) * Math.sin(X * 11.3 + Y * 14.1 + 1.9);

export interface Field {
  crests: CrestData[];
  valleys: ValleyData[];
  /** Elevation in metres at a map point (km). */
  elevation(X: number, Y: number): number;
  /** The same, with how flat-floored (glacier) the ground is there, 0 to 1. */
  sample(X: number, Y: number, out: { elev: number; flat: number }): void;
  /** The smooth part alone (no ruggedness), and the ruggedness added to a smooth height. */
  smooth(X: number, Y: number, out: { elev: number; flat: number }): void;
  detail(X: number, Y: number, h: number, flat: number): number;
}


/** Spurs off the ridges, like the ribs of a big mountain: fixed, from a small generator seeded with the year of the first ascent. */
function spurs(crests: readonly CrestData[]): Crest[] {
  let a = 1953;
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: Crest[] = [];
  for (const c of crests) {
    if (c.ridge === 0) continue;
    let run = 0.5 + rnd() * 0.4;
    for (let i = 1; i < c.path.length; i++) {
      const p = c.path[i - 1];
      const q = c.path[i];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      run -= len;
      if (run > 0) continue;
      run += 0.55 + rnd() * 0.5;
      const tx = (q[0] - p[0]) / (len || 1);
      const ty = (q[1] - p[1]) / (len || 1);
      for (const side of [-1, 1]) {
        if (rnd() < 0.18) continue;
        const turn = (rnd() - 0.5) * 0.9;
        const nx = -ty * side;
        const ny = tx * side;
        const dx = nx * Math.cos(turn) - ny * Math.sin(turn);
        const dy = nx * Math.sin(turn) + ny * Math.cos(turn);
        const length = 0.9 + rnd() * 1.7;
        const start = q[2] - 120 - 260 * rnd();
        const end = start - length * 1000 * (0.28 + 0.16 * rnd());
        const mid = lerp(start, end, 0.5) + 90 * (rnd() - 0.3);
        out.push({
          name: "spur",
          steep: 1.1 + 0.25 * rnd(),
          ridge: 0,
          pts: [[q[0], q[1], start], [q[0] + dx * length * 0.5, q[1] + dy * length * 0.5, mid], [q[0] + dx * length, q[1] + dy * length, end]],
        });
      }
    }
  }
  return out;
}

export function buildField(): Field {
  const crests = CRESTS.map(crestData);
  for (const spur of spurs(crests)) crests.push(crestData(spur));
  const valleys = VALLEYS.map(valleyData);
  const reach = 3.0; // km from a valley floor beyond which the valley cannot cut the ground
  const smooth = (X: number, Y: number, out: { elev: number; flat: number }): void => {
    let h = dome(X, Y);
    for (const c of crests) {
      const bx = Math.max(c.box[0] - X, 0, X - c.box[2]);
      const by = Math.max(c.box[1] - Y, 0, Y - c.box[3]);
      if (bx * bx + by * by > c.cut * c.cut) continue;
      let best = Infinity;
      let bt = 0;
      let bi = 0;
      for (let i = 0; i < c.ax.length; i++) {
        const px = X - c.ax[i];
        const py = Y - c.ay[i];
        let t = (px * c.dx[i] + py * c.dy[i]) / c.len2[i];
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - c.dx[i] * t;
        const qy = py - c.dy[i] * t;
        const d2 = qx * qx + qy * qy;
        if (d2 < best) {
          best = d2;
          bt = t;
          bi = i;
        }
      }
      if (best > c.cut * c.cut) continue;
      const crest = c.e0[bi] + (c.e1[bi] - c.e0[bi]) * bt;
      h = smax(h, crest - 1000 * fall(Math.sqrt(best), c.steep), K_CREST);
    }
    // The valleys are cut last: a floor, flat across the glacier, rising at the valley's sides.
    let flat = 0;
    for (const v of valleys) {
      if (X < v.box[0] - reach || X > v.box[2] + reach || Y < v.box[1] - reach || Y > v.box[3] + reach) continue;
      let best = Infinity;
      let bt = 0;
      let bi = 0;
      for (let i = 0; i < v.ax.length; i++) {
        const px = X - v.ax[i];
        const py = Y - v.ay[i];
        let t = (px * v.dx[i] + py * v.dy[i]) / v.len2[i];
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - v.dx[i] * t;
        const qy = py - v.dy[i] * t;
        const d2 = qx * qx + qy * qy;
        if (d2 < best) {
          best = d2;
          bt = t;
          bi = i;
        }
      }
      const d = Math.sqrt(best);
      const hw = lerp(v.w0[bi], v.w1[bi], bt);
      const floor = lerp(v.f0[bi], v.f1[bi], bt);
      // The valley's edge wanders a little, so it does not follow its centre line like a ruler.
      const side = Math.max(0, d - hw + 0.16 * Math.sin(X * 2.1 + Y * 1.3 + 0.7) * Math.sin(Y * 1.7 - X * 2.3 + 1.9));
      // Carve toward the floor with a weight that fades out over the valley's flanks, so a peak beside the
      // valley is not cut down: full within 0.12 km of the flat floor, none beyond 0.8 km.
      const w = 1 - smoothstep(0.12, 0.8, side);
      if (w > 0) {
        flat = Math.max(flat, 1 - smoothstep(0, 0.25, side));
        const target = floor + 600 * side;
        if (h > target) h -= w * (h - target);
      }
    }
    out.elev = h;
    out.flat = flat;
  };
  /** Ruggedness grows with height and dies on the glacier floors. */
  const detail = (X: number, Y: number, h: number, flat: number): number => {
    const rugg = clamp((h - 5300) / 2400, 0.12, 1) * (1 - 0.9 * flat);
    return clamp(h + 46 * rugg * rugged(X, Y), 4800, 9100);
  };
  const sample = (X: number, Y: number, out: { elev: number; flat: number }): void => {
    smooth(X, Y, out);
    out.elev = detail(X, Y, out.elev, out.flat);
  };
  const scratch = { elev: 0, flat: 0 };
  return {
    crests,
    valleys,
    elevation(X, Y) {
      sample(X, Y, scratch);
      return scratch.elev;
    },
    sample,
    smooth,
    detail,
  };
}

/* ----------------------------------------------------------------------------- the grid */

export interface Terrain {
  /** Vertices a side. */
  n: number;
  /** Vertex positions (world x, y up, z); vertices outside the circle are pulled onto it. */
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Outward (up) unit normal at each vertex. */
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  /** Steepness at each vertex: rise over run. */
  slope: Float32Array;
  /** Glacier-floor weight at each vertex, 0 to 1. */
  flat: Float32Array;
  /** Two triangles a cell, indices into the vertex arrays. */
  index: Uint32Array;
  field: Field;
  /** Height of the ground at a world point (the same surface the triangles make). */
  heightAt(x: number, z: number): number;
  /** The up-pointing unit normal there (from the slope of the ground). */
  normalAt(x: number, z: number, out?: number[]): number[];
  /** Rise over run there, and the unit direction it falls (downhill) in x and z. */
  gradAt(x: number, z: number, out?: number[]): number[];
  /** Height of the block's edge at an angle (radians). */
  rimAt(theta: number): number;
  /** The summit's world position (on the ground). */
  summit: [number, number, number];
  buildMs: number;
}

let cached: Terrain | null = null;

export function getTerrain(): Terrain {
  if (cached) return cached;
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const field = buildField();
  const n = GRID + 1;
  const count = n * n;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const z = new Float32Array(count);
  const flat = new Float32Array(count);
  const out = { elev: 0, flat: 0 };
  // The smooth field is evaluated on every other lattice point and interpolated (Catmull-Rom); the ruggedness, which is
  // cheap, on every point. Points near the edge, pulled onto the circle, are evaluated exactly.
  const half = GRID / 2 + 1;
  const coarseH = new Float32Array(half * half);
  const coarseF = new Float32Array(half * half);
  for (let j = 0; j < half; j++) {
    for (let i = 0; i < half; i++) {
      let wx = -BLOCK_R + i * 2 * CELL;
      let wz = -BLOCK_R + j * 2 * CELL;
      const r = Math.hypot(wx, wz);
      if (r > BLOCK_R) {
        wx *= BLOCK_R / r;
        wz *= BLOCK_R / r;
      }
      const [X, Y] = toKm(wx, wz);
      field.smooth(X, Y, out);
      coarseH[j * half + i] = out.elev;
      coarseF[j * half + i] = out.flat;
    }
  }
  const cr = (a: number, b: number, c: number, d: number, t: number): number => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  const bicubic = (arr: Float32Array, i: number, j: number): number => {
    // lattice (i, j) on the fine grid: the coarse cell is (i >> 1, j >> 1) with fraction 0 or 0.5
    const ci = i >> 1;
    const cj = j >> 1;
    const fx = (i & 1) * 0.5;
    const fz = (j & 1) * 0.5;
    const at = (a: number, b: number): number => arr[clamp(b, 0, half - 1) * half + clamp(a, 0, half - 1)];
    if (fx === 0 && fz === 0) return at(ci, cj);
    const row = (b: number): number => cr(at(ci - 1, b), at(ci, b), at(ci + 1, b), at(ci + 2, b), fx);
    return cr(row(cj - 1), row(cj), row(cj + 1), row(cj + 2), fz);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let wx = -BLOCK_R + i * CELL;
      let wz = -BLOCK_R + j * CELL;
      const r = Math.hypot(wx, wz);
      const k = j * n + i;
      let h: number;
      let f: number;
      if (r > BLOCK_R - 2.4 * CELL) {
        if (r > BLOCK_R) {
          wx *= BLOCK_R / r;
          wz *= BLOCK_R / r;
        }
        const [X, Y] = toKm(wx, wz);
        field.smooth(X, Y, out);
        h = out.elev;
        f = out.flat;
      } else {
        h = bicubic(coarseH, i, j);
        f = clamp(bicubic(coarseF, i, j), 0, 1);
      }
      const [X, Y] = toKm(wx, wz);
      x[k] = wx;
      z[k] = wz;
      y[k] = elevY(field.detail(X, Y, h, f));
      flat[k] = f;
    }
  }
  // Normals and slopes from the lattice (central differences).
  const nx = new Float32Array(count);
  const ny = new Float32Array(count);
  const nz = new Float32Array(count);
  const slope = new Float32Array(count);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(n - 1, i + 1);
      const j0 = Math.max(0, j - 1);
      const j1 = Math.min(n - 1, j + 1);
      const gx = (y[j * n + i1] - y[j * n + i0]) / ((i1 - i0) * CELL);
      const gz = (y[j1 * n + i] - y[j0 * n + i]) / ((j1 - j0) * CELL);
      const len = Math.hypot(gx, 1, gz);
      const k = j * n + i;
      nx[k] = -gx / len;
      ny[k] = 1 / len;
      nz[k] = -gz / len;
      slope[k] = Math.hypot(gx, gz);
    }
  }
  const index = new Uint32Array(GRID * GRID * 6);
  let w = 0;
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = a + n;
      index[w++] = a;
      index[w++] = b;
      index[w++] = c;
      index[w++] = a;
      index[w++] = c;
      index[w++] = d;
    }
  }

  const cellOf = (px: number, pz: number): [number, number, number, number] => {
    const u = clamp((px + BLOCK_R) / CELL, 0, GRID - 1e-6);
    const v = clamp((pz + BLOCK_R) / CELL, 0, GRID - 1e-6);
    const i = Math.floor(u);
    const j = Math.floor(v);
    return [i, j, u - i, v - j];
  };
  const heightAt = (px: number, pz: number): number => {
    const [i, j, fx, fz] = cellOf(px, pz);
    const a = j * n + i;
    const h00 = y[a];
    const h10 = y[a + 1];
    const h01 = y[a + n];
    const h11 = y[a + n + 1];
    return fx >= fz ? h00 + fx * (h10 - h00) + fz * (h11 - h10) : h00 + fx * (h11 - h01) + fz * (h01 - h00);
  };
  const gradAt = (px: number, pz: number, o: number[] = [0, 0, 0]): number[] => {
    const [i, j, fx, fz] = cellOf(px, pz);
    const a = j * n + i;
    const h00 = y[a];
    const h10 = y[a + 1];
    const h01 = y[a + n];
    const h11 = y[a + n + 1];
    const gx = (fx >= fz ? h10 - h00 : h11 - h01) / CELL;
    const gz = (fx >= fz ? h11 - h10 : h01 - h00) / CELL;
    const m = Math.hypot(gx, gz);
    o[0] = m; // rise over run
    o[1] = m > 1e-9 ? -gx / m : 0; // downhill direction
    o[2] = m > 1e-9 ? -gz / m : 0;
    return o;
  };
  const normalAt = (px: number, pz: number, o: number[] = [0, 0, 0]): number[] => {
    // Smooth: the lattice normals, bilinear.
    const [i, j, fx, fz] = cellOf(px, pz);
    const a = j * n + i;
    const w00 = (1 - fx) * (1 - fz);
    const w10 = fx * (1 - fz);
    const w01 = (1 - fx) * fz;
    const w11 = fx * fz;
    let vx = nx[a] * w00 + nx[a + 1] * w10 + nx[a + n] * w01 + nx[a + n + 1] * w11;
    let vy = ny[a] * w00 + ny[a + 1] * w10 + ny[a + n] * w01 + ny[a + n + 1] * w11;
    let vz = nz[a] * w00 + nz[a + 1] * w10 + nz[a + n] * w01 + nz[a + n + 1] * w11;
    const len = Math.hypot(vx, vy, vz) || 1;
    vx /= len;
    vy /= len;
    vz /= len;
    o[0] = vx;
    o[1] = vy;
    o[2] = vz;
    return o;
  };
  const rimAt = (theta: number): number => heightAt(BLOCK_R * Math.cos(theta), BLOCK_R * Math.sin(theta));
  const [sx, sz] = toWorld(0, 0);
  const terrain: Terrain = {
    n, x, y, z, nx, ny, nz, slope, flat, index, field, heightAt, normalAt, gradAt, rimAt,
    summit: [sx, heightAt(sx, sz), sz],
    buildMs: 0,
  };
  terrain.buildMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  cached = terrain;
  return terrain;
}

/* ------------------------------------------------------------------------------ ridges */

/**
 * The ridge lines: each marked crest's path, snapped sideways onto the highest ground within a short reach
 * (the crest of the sum, not of the single shape), smoothed so it does not jitter. World points, on the ground.
 */
export interface RidgeLine {
  name: string;
  rank: 1 | 2;
  pts: number[][]; // x, y, z on the ground
}

export function buildRidges(terrain: Terrain): RidgeLine[] {
  const out: RidgeLine[] = [];
  for (const c of terrain.field.crests) {
    if (c.ridge === 0) continue;
    // Resample the smoothed path every ~1.1 world units.
    const raw: number[][] = [];
    for (const p of c.path) {
      const [wx, wz] = toWorld(p[0], p[1]);
      if (Math.hypot(wx, wz) > BLOCK_R - 1.5) continue;
      raw.push([wx, wz]);
    }
    const pts: number[][] = [];
    for (let i = 0; i + 1 < raw.length; i++) {
      const len = Math.hypot(raw[i + 1][0] - raw[i][0], raw[i + 1][1] - raw[i][1]);
      const m = Math.max(1, Math.ceil(len / 1.1));
      for (let k = 0; k < m; k++) pts.push([lerp(raw[i][0], raw[i + 1][0], k / m), lerp(raw[i][1], raw[i + 1][1], k / m)]);
    }
    if (raw.length) pts.push(raw[raw.length - 1]);
    if (pts.length < 2) continue;
    // Snap: the offset along the path's normal with the highest ground.
    const off = new Float64Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const tx = b[0] - a[0];
      const tz = b[1] - a[1];
      const tl = Math.hypot(tx, tz) || 1;
      const nxn = -tz / tl;
      const nzn = tx / tl;
      let best = 0;
      let bh = -Infinity;
      for (let s = -1.8; s <= 1.8001; s += 0.3) {
        const h = terrain.heightAt(pts[i][0] + nxn * s, pts[i][1] + nzn * s) - 0.02 * Math.abs(s);
        if (h > bh) {
          bh = h;
          best = s;
        }
      }
      off[i] = best;
    }
    for (let pass = 0; pass < 4; pass++) {
      const next = new Float64Array(off.length);
      for (let i = 0; i < off.length; i++) {
        let s = 0;
        let w = 0;
        for (let d = -3; d <= 3; d++) {
          const j = i + d;
          if (j < 0 || j >= off.length) continue;
          const wt = 4 - Math.abs(d);
          s += off[j] * wt;
          w += wt;
        }
        next[i] = s / w;
      }
      off.set(next);
    }
    const line: number[][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const tl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const px = pts[i][0] + (-(b[1] - a[1]) / tl) * off[i];
      const pz = pts[i][1] + ((b[0] - a[0]) / tl) * off[i];
      line.push([px, terrain.heightAt(px, pz), pz]);
    }
    out.push({ name: c.name, rank: c.ridge, pts: line });
  }
  return out;
}

/* ------------------------------------------------------------------------------- strata */

export const WALL_N = 480;

/** The rock layers on the block's cut face: the heights (world y) of each layer's bottom at an angle, from the bottom up. */
export function strataLevels(): number[] {
  // Fixed thicknesses, thick and thin, like bedded rock.
  const steps = [1.1, 1.6, 0.9, 2.2, 1.2, 1.0, 1.8, 0.8, 1.4, 2.0, 1.0, 1.3, 0.9, 1.7, 1.1, 2.1, 0.9, 1.2, 1.5, 1.0, 1.9, 1.1, 0.9, 1.4, 1.6, 1.0, 1.2, 2.0, 1.1, 0.9, 1.5, 1.3, 1.0, 1.8, 1.2, 0.9, 1.6, 1.1, 1.4, 2.0];
  const out: number[] = [];
  let y = BOTTOM;
  for (const s of steps) {
    y += s;
    out.push(y);
  }
  return out;
}

/** A layer's height at an angle: gently folded, a different fold for each layer. */
export const strataFold = (level: number, k: number, theta: number): number =>
  level + 0.55 * Math.sin(2 * theta + 0.7 * k + 0.5) + 0.3 * Math.sin(5 * theta + 1.9 * k) + 0.14 * Math.sin(11 * theta + 0.6 * k + 2.0);
