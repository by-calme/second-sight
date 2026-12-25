// Hand-authored geography of the Moon's near side for the Selene design: the major maria as outlines (lon/lat
// lists, a degree or two of accuracy), the named craters, and the ray systems of Tycho, Copernicus, Kepler,
// Aristarchus and Proclus. Nothing is fetched: it is all written here, like earth-geo.ts does for coasts.
// On top of that sits a deterministic builder for the drawn lines: topographic contours on the highlands, smooth
// flow lines in the maria, crater rims with terraced walls, and rays. No three.js and no DOM, so the tests run it
// in plain node. Longitudes are selenographic degrees (east positive: Mare Crisium sits on the right as seen from
// the Earth), latitudes north positive, the sub-Earth point at (0, 0), which faces +Z in the design's frame.
// @ts-ignore TS5097
import { streamFor } from "./seed.ts";

export const DEG = Math.PI / 180;
/** The ball's radius in world units. */
export const MOON_R = 100;
/** Real radius in km: a crater of D km spans D / 2 / this many radians of arc. */
export const MOON_KM = 1737.4;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** The outward unit vector at a longitude and latitude (degrees). */
export function unit(lon: number, lat: number, out: number[] = [0, 0, 0]): number[] {
  const a = lon * DEG;
  const b = lat * DEG;
  const c = Math.cos(b);
  out[0] = c * Math.sin(a);
  out[1] = Math.sin(b);
  out[2] = c * Math.cos(a);
  return out;
}

export const lonLat = (x: number, y: number, z: number): [number, number] => {
  const l = Math.hypot(x, y, z) || 1;
  return [Math.atan2(x, z) / DEG, Math.asin(clamp(y / l, -1, 1)) / DEG];
};

/** The point of the ball under a unit vector, lifted by `lift` world units. */
export const surfaceAt = (n: ArrayLike<number>, lift = 0, out: number[] = [0, 0, 0]): number[] => {
  const r = MOON_R + lift;
  out[0] = n[0] * r;
  out[1] = n[1] * r;
  out[2] = n[2] * r;
  return out;
};

/* ------------------------------------------------------------------ maria */

export interface Mare {
  name: string;
  /** lon, lat pairs, closed implicitly. */
  pts: number[];
  /** Spacing of the flow lines, degrees. */
  spacing: number;
  /** Tilt of the flow lines against the parallels, degrees. */
  tilt: number;
}

export const MARIA: Mare[] = [
  {
    name: "Mare Imbrium",
    spacing: 1.55,
    tilt: -8,
    pts: [-33, 37, -32, 42, -26, 47, -18, 50, -8, 50, 0, 47, 5, 41, 6, 33, 3, 28, -3, 24, -10, 20, -17, 20, -23, 24, -30, 29],
  },
  {
    name: "Oceanus Procellarum",
    spacing: 1.9,
    tilt: 12,
    pts: [-62, 56, -52, 58, -43, 54, -38, 47, -36, 40, -35, 33, -31, 27, -26, 22, -22, 17, -20, 12, -23, 6, -25, 0, -28, -5, -34, -9, -42, -11, -52, -9, -60, -5, -67, 0, -72, 7, -76, 16, -77, 26, -73, 36, -68, 46],
  },
  {
    name: "Mare Serenitatis",
    spacing: 1.35,
    tilt: 20,
    pts: [8, 32, 10, 37, 16, 40, 24, 39, 29, 35, 30, 28, 28, 22, 22, 18, 15, 18, 10, 22, 7, 27],
  },
  {
    name: "Mare Tranquillitatis",
    spacing: 1.45,
    tilt: -14,
    pts: [23, 12, 27, 16, 33, 19, 39, 17, 42, 11, 39, 4, 36, -1, 32, -4, 27, -3, 24, 2, 21, 7],
  },
  {
    name: "Mare Crisium",
    spacing: 1.1,
    tilt: 0,
    pts: [51, 17, 52, 22, 57, 25, 63, 24, 67, 20, 68, 14, 64, 10, 57, 9, 52, 12],
  },
  {
    name: "Mare Fecunditatis",
    spacing: 1.3,
    tilt: 78,
    pts: [46, 5, 52, 6, 57, 0, 60, -8, 58, -14, 52, -17, 47, -14, 44, -7, 44, 0],
  },
  {
    name: "Mare Nubium",
    spacing: 1.45,
    tilt: -6,
    pts: [-30, -18, -24, -14, -14, -14, -6, -16, -4, -22, -8, -28, -17, -30, -25, -27, -31, -22],
  },
  { name: "Mare Humorum", spacing: 1.0, tilt: 0, pts: [-47, -23, -45, -19, -40, -17, -34, -20, -33, -26, -38, -30, -44, -29] },
  { name: "Mare Nectaris", spacing: 1.0, tilt: 0, pts: [29, -12, 32, -9, 37, -9, 40, -13, 38, -18, 33, -19, 30, -17] },
  { name: "Mare Cognitum", spacing: 0.9, tilt: 0, pts: [-27, -6, -24, -4, -19, -5, -18, -9, -22, -11, -27, -10] },
  { name: "Mare Vaporum", spacing: 0.9, tilt: 0, pts: [-1, 12, 2, 16, 7, 16, 9, 12, 6, 9, 1, 9] },
  {
    name: "Mare Frigoris",
    spacing: 0.95,
    tilt: 0,
    pts: [-55, 58, -40, 60.5, -20, 62.5, 0, 62.5, 20, 61.5, 38, 59.5, 40, 56.5, 20, 56.5, 0, 57.5, -20, 57.5, -40, 56],
  },
];

/** Bounding box of a polygon, with a margin in degrees. */
function bounds(pts: readonly number[], margin = 0): [number, number, number, number] {
  let a = Infinity;
  let b = -Infinity;
  let c = Infinity;
  let d = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    a = Math.min(a, pts[i]);
    b = Math.max(b, pts[i]);
    c = Math.min(c, pts[i + 1]);
    d = Math.max(d, pts[i + 1]);
  }
  return [a - margin, b + margin, c - margin, d + margin];
}

function inside(pts: readonly number[], lon: number, lat: number): boolean {
  let hit = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2];
    const yi = pts[i * 2 + 1];
    const xj = pts[j * 2];
    const yj = pts[j * 2 + 1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

const MARE_BOUNDS = MARIA.map((m) => bounds(m.pts));

/** The index of the mare under a longitude and latitude, or -1. */
export function mareAt(lon: number, lat: number): number {
  for (let k = 0; k < MARIA.length; k++) {
    const b = MARE_BOUNDS[k];
    if (lon < b[0] || lon > b[1] || lat < b[2] || lat > b[3]) continue;
    if (inside(MARIA[k].pts, lon, lat)) return k;
  }
  return -1;
}

/** Planar distance (degrees, longitude scaled by cos latitude) from a point to a polygon's edge. */
function edgeDistance(pts: readonly number[], lon: number, lat: number): number {
  const kx = Math.cos(lat * DEG);
  let best = Infinity;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = pts[j * 2] * kx;
    const ay = pts[j * 2 + 1];
    const bx = pts[i * 2] * kx;
    const by = pts[i * 2 + 1];
    const px = lon * kx;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy || 1e-9;
    const t = clamp(((px - ax) * dx + (lat - ay) * dy) / l2, 0, 1);
    best = Math.min(best, Math.hypot(px - (ax + dx * t), lat - (ay + dy * t)));
  }
  return best;
}

/** A closed polygon as a smooth curve: centripetal-free Catmull-Rom through its points, `per` steps an edge. */
export function smoothClosed(pts: readonly number[], per = 6): number[] {
  const n = pts.length / 2;
  const out: number[] = [];
  const at = (i: number, k: 0 | 1): number => pts[(((i % n) + n) % n) * 2 + k];
  for (let i = 0; i < n; i++) {
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const t2 = t * t;
      const t3 = t2 * t;
      for (const k of [0, 1] as const) {
        const p0 = at(i - 1, k);
        const p1 = at(i, k);
        const p2 = at(i + 1, k);
        const p3 = at(i + 2, k);
        out.push(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3));
      }
    }
  }
  return out;
}

/* ---------------------------------------------------------------- craters */

export interface Crater {
  name: string;
  lon: number;
  lat: number;
  /** Diameter in km (true). */
  km: number;
  /** Angular radius, radians, as drawn (a little larger than true so it reads). */
  rho: number;
  /** Young, bright craters: brighter rims. */
  young: boolean;
  named: boolean;
}

// name, lon, lat, km
const NAMED: [string, number, number, number][] = [
  ["Tycho", -11.4, -43.3, 85],
  ["Copernicus", -20.1, 9.6, 93],
  ["Kepler", -38.0, 8.1, 32],
  ["Aristarchus", -47.5, 23.7, 40],
  ["Proclus", 46.9, 16.1, 28],
  ["Plato", -9.4, 51.6, 101],
  ["Archimedes", -4.0, 29.7, 83],
  ["Aristillus", 1.2, 33.9, 55],
  ["Autolycus", 1.5, 30.7, 39],
  ["Aristoteles", 17.3, 50.2, 87],
  ["Eudoxus", 16.3, 44.3, 67],
  ["Posidonius", 29.9, 31.8, 95],
  ["Atlas", 44.4, 46.7, 87],
  ["Hercules", 39.1, 46.7, 69],
  ["Endymion", 56.4, 53.6, 123],
  ["Cleomedes", 55.5, 27.7, 126],
  ["Macrobius", 46.0, 21.2, 64],
  ["Plinius", 23.7, 15.4, 43],
  ["Menelaus", 16.3, 16.3, 27],
  ["Manilius", 9.1, 14.5, 39],
  ["Eratosthenes", -11.3, 14.5, 58],
  ["Timocharis", -13.1, 26.7, 34],
  ["Lambert", -21.0, 25.8, 30],
  ["Hipparchus", 5.2, -5.5, 138],
  ["Albategnius", 4.1, -11.2, 136],
  ["Ptolemaeus", -1.9, -9.3, 153],
  ["Alphonsus", -2.8, -13.4, 119],
  ["Arzachel", -1.9, -18.2, 97],
  ["Purbach", -2.3, -25.5, 118],
  ["Regiomontanus", -0.9, -28.0, 126],
  ["Walter", 0.9, -33.0, 140],
  ["Theophilus", 26.4, -11.4, 100],
  ["Cyrillus", 24.0, -13.2, 98],
  ["Catharina", 23.4, -18.1, 100],
  ["Fracastorius", 33.2, -21.0, 112],
  ["Piccolomini", 32.2, -29.7, 88],
  ["Maurolycus", 14.0, -42.0, 114],
  ["Stofler", 6.0, -41.1, 126],
  ["Maginus", -6.3, -50.5, 194],
  ["Clavius", -14.4, -58.8, 225],
  ["Moretus", -5.8, -70.6, 114],
  ["Longomontanus", -21.8, -49.6, 145],
  ["Pitatus", -13.5, -29.8, 106],
  ["Gassendi", -39.9, -17.6, 110],
  ["Bullialdus", -22.2, -20.7, 61],
  ["Fra Mauro", -17.0, -6.0, 95],
  ["Grimaldi", -68.5, -5.2, 172],
  ["Riccioli", -74.6, -3.3, 139],
  ["Schickard", -54.6, -44.4, 227],
  ["Schiller", -39.0, -51.8, 180],
  ["Hell", -7.8, -32.4, 33],
  ["Pythagoras", -63.0, 63.5, 142],
  ["Bailly", -69.1, -66.5, 303],
  ["Langrenus", 60.9, -8.9, 132],
  ["Petavius", 60.4, -25.3, 177],
  ["Vendelinus", 61.6, -16.4, 147],
  ["Furnerius", 60.4, -33.0, 125],
  ["Stevinus", 54.2, -32.5, 75],
  ["Rheita", 46.5, -37.1, 70],
  ["Janssen", 41.5, -45.4, 190],
  ["Taruntius", 46.5, 5.6, 56],
  ["Lansberg", -26.6, -0.3, 38],
  ["Reinhold", -22.8, 3.3, 42],
  ["Hevelius", -67.6, 2.2, 115],
  ["Cavalerius", -66.9, 5.1, 57],
  ["Mercator", -26.1, -29.3, 47],
  ["Campanus", -27.7, -28.0, 48],
  ["Capuanus", -26.7, -34.1, 60],
  ["Wilhelm", -20.8, -43.2, 106],
  ["Gauss", 79.0, 36.0, 177],
  ["Humboldt", 81.0, -27.0, 207],
  ["Julius Caesar", 15.4, 9.0, 90],
  ["Boscovich", 11.1, 9.8, 46],
  ["Agrippa", 10.5, 4.1, 46],
  ["Godin", 10.2, 1.8, 35],
  ["Delambre", 17.5, -1.9, 52],
  ["Taylor", 16.7, -5.3, 42],
  ["Gutenberg", 41.2, -8.6, 74],
  ["Goclenius", 45.0, -10.1, 72],
  ["Magelhaens", 44.1, -11.9, 41],
  ["Colombo", 45.8, -15.1, 76],
  ["Santbech", 44.0, -20.9, 64],
  ["Apianus", 7.9, -26.9, 63],
  ["Werner", 3.3, -28.0, 70],
  ["Aliacensis", 5.2, -30.6, 80],
  ["Blanchinus", 2.5, -25.4, 68],
  ["La Caille", 1.4, -23.8, 67],
  ["Eimmart", 64.8, 24.0, 46],
  ["Lick", 52.7, 12.4, 31],
  ["Yerkes", 52.1, 14.6, 36],
  ["Burckhardt", 56.5, 31.1, 56],
  ["Geminus", 56.7, 34.5, 86],
  ["Bernoulli", 60.7, 35.0, 47],
  ["Messala", 60.5, 39.2, 125],
  ["Franklin", 47.4, 38.8, 56],
  ["Williams", 37.2, 42.0, 36],
  ["Strabo", 54.3, 61.9, 55],
  ["Thales", 50.3, 61.8, 31],
  ["Meton", 19.2, 73.7, 122],
  ["Harpalus", -43.4, 52.6, 39],
  ["Herodotus", -50.2, 23.2, 35],
  ["Vasco da Gama", -83.9, 13.6, 83],
  ["Cardanus", -72.5, 13.2, 49],
  ["Struve", -77.1, 22.4, 164],
  ["Russell", -75.4, 26.5, 103],
  ["Marius", -50.8, 11.9, 41],
  ["Seleucus", -66.6, 21.0, 43],
  ["Olbers", -75.9, 7.4, 74],
  ["Encke", -36.6, 4.6, 29],
  ["Hansteen", -52.0, -11.5, 45],
  ["Billy", -50.0, -13.8, 46],
  ["Darwin", -69.5, -20.2, 130],
  ["Lamarck", -69.8, -22.9, 100],
  ["Byrgius", -65.3, -24.5, 87],
  ["Vieta", -56.3, -29.2, 84],
  ["Fourier", -53.0, -30.3, 51],
  ["Doppelmayer", -41.4, -28.5, 63],
  ["Vitello", -37.5, -30.4, 42],
  ["Lubiniezky", -23.8, -17.8, 44],
  ["Gauricus", -12.6, -33.8, 79],
  ["Wurzelbauer", -15.9, -33.9, 88],
  ["Deluc", -2.9, -55.0, 47],
  ["Pitiscus", 30.8, -50.4, 82],
  ["Hommel", 33.0, -54.7, 125],
  ["Nasireddin", 0.2, -41.0, 52],
  ["Orontius", -4.0, -40.5, 122],
  ["Saussure", -4.3, -43.4, 54],
  ["Heinsius", -17.7, -39.5, 64],
  ["Blancanus", -21.4, -63.8, 105],
  ["Scheiner", -27.5, -60.5, 110],
  ["Pontanus", 0.7, -28.4, 57],
];

const YOUNG = new Set(["Tycho", "Copernicus", "Kepler", "Aristarchus", "Proclus"]);
const HERO = new Set(["Tycho", "Copernicus", "Kepler", "Aristarchus"]);

/** The drawn angular radius of a crater of `km`: a little over true, most for the small ones, so they read. */
export function craterRho(km: number, name = ""): number {
  const scale = 1.15 + 0.85 * Math.exp(-km / 90);
  return (km / 2 / MOON_KM) * scale * (HERO.has(name) ? 1.35 : 1);
}

/** Great-circle distance in radians between two (lon, lat) points in degrees. */
export function arc(lon0: number, lat0: number, lon1: number, lat1: number): number {
  const a = unit(lon0, lat0);
  const b = unit(lon1, lat1);
  return Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
}

const MINOR_MIN_KM = 17;
const MINOR_COUNT = 560;

/** The named craters plus a seeded field of smaller ones (few in the maria, many in the highlands, dense far side). */
export function buildCraters(seed: number): Crater[] {
  const out: Crater[] = NAMED.map(([name, lon, lat, km]) => ({ name, lon, lat, km, rho: craterRho(km, name), young: YOUNG.has(name), named: true }));
  const rnd = streamFor(seed, "moon:craters");
  const units = out.map((c) => unit(c.lon, c.lat));
  let attempts = 0;
  let made = 0;
  while (made < MINOR_COUNT && attempts < 24000) {
    attempts++;
    const lon = -180 + 360 * rnd();
    const lat = Math.asin(2 * rnd() - 1) / DEG;
    if (Math.abs(lat) > 84) continue;
    const mare = mareAt(lon, lat) >= 0;
    if (mare && rnd() > 0.1) continue;
    const km = MINOR_MIN_KM / Math.sqrt(1 - rnd() * 0.97);
    if (km > 75) continue;
    const rho = craterRho(km);
    const u = unit(lon, lat);
    let clear = true;
    for (let k = 0; k < out.length && clear; k++) {
      const d = Math.acos(clamp(u[0] * units[k][0] + u[1] * units[k][1] + u[2] * units[k][2], -1, 1));
      if (d < (rho + out[k].rho) * 0.92 + 0.004) clear = false;
    }
    if (!clear) continue;
    made++;
    out.push({ name: "", lon, lat, km, rho, young: false, named: false });
    units.push(u);
  }
  return out;
}

/* ------------------------------------------------------------------- rays */

export interface RaySystem {
  crater: string;
  /** Azimuth from north, clockwise (degrees), length (degrees of arc), strength 0..1. */
  rays: [number, number, number][];
}

export const RAY_SYSTEMS: RaySystem[] = [
  {
    crater: "Tycho",
    rays: [
      [4, 54, 1], [19, 47, 0.9], [36, 34, 0.8], [51, 30, 0.7], [69, 24, 0.7], [93, 27, 0.75], [117, 19, 0.6], [139, 31, 0.8], [158, 25, 0.7],
      [184, 21, 0.6], [206, 29, 0.75], [227, 38, 0.85], [249, 26, 0.7], [271, 31, 0.8], [292, 23, 0.6], [311, 35, 0.85], [334, 42, 0.95], [352, 33, 0.8],
      [12, 22, 0.5], [27, 18, 0.45], [61, 14, 0.45], [104, 13, 0.4], [129, 12, 0.4], [196, 13, 0.4], [237, 15, 0.45], [262, 14, 0.4], [323, 17, 0.5], [343, 14, 0.45],
    ],
  },
  {
    crater: "Copernicus",
    rays: [[8, 9, 0.9], [42, 12, 0.8], [76, 7, 0.7], [118, 10, 0.8], [158, 8, 0.7], [198, 14, 0.9], [238, 11, 0.8], [274, 9, 0.7], [314, 13, 0.9], [346, 10, 0.8], [22, 6, 0.5], [296, 7, 0.5], [180, 7, 0.5]],
  },
  { crater: "Kepler", rays: [[12, 8, 0.9], [50, 10, 0.8], [96, 6, 0.7], [140, 9, 0.8], [186, 7, 0.7], [226, 11, 0.9], [270, 7, 0.7], [318, 9, 0.8], [30, 5, 0.5], [250, 5, 0.5]] },
  { crater: "Aristarchus", rays: [[20, 6, 0.9], [68, 8, 0.8], [118, 5, 0.7], [170, 7, 0.8], [222, 9, 0.9], [276, 6, 0.7], [326, 8, 0.8]] },
  { crater: "Proclus", rays: [[238, 12, 0.9], [252, 14, 1], [266, 11, 0.8], [282, 9, 0.7], [300, 6, 0.6], [218, 8, 0.7], [60, 5, 0.5], [120, 5, 0.5]] },
];

export interface Ray {
  /** Unit vector of the start and the great-circle direction (unit tangent) at it. */
  from: number[];
  dir: number[];
  /** Radians. */
  start: number;
  length: number;
  strength: number;
}

/** The unit tangent at point c heading azimuth az (degrees from north, clockwise). */
export function heading(c: ArrayLike<number>, az: number): number[] {
  // east = up x c, north = c x east; the poles never come up (every crater here sits within 80 degrees)
  let ex = c[2];
  let ez = -c[0];
  const l = Math.hypot(ex, ez) || 1;
  ex /= l;
  ez /= l;
  const nx = c[1] * ez; // c x e with e = (ex, 0, ez)
  const ny = c[2] * ex - c[0] * ez;
  const nz = -c[1] * ex;
  const a = az * DEG;
  return [nx * Math.cos(a) + ex * Math.sin(a), ny * Math.cos(a), nz * Math.cos(a) + ez * Math.sin(a)];
}

/** The point at angular distance d (radians) from c along the great circle heading dir. */
export function along(c: ArrayLike<number>, dir: ArrayLike<number>, d: number, out: number[] = [0, 0, 0]): number[] {
  const cd = Math.cos(d);
  const sd = Math.sin(d);
  out[0] = c[0] * cd + dir[0] * sd;
  out[1] = c[1] * cd + dir[1] * sd;
  out[2] = c[2] * cd + dir[2] * sd;
  return out;
}

export function buildRays(craters: readonly Crater[]): Ray[] {
  const out: Ray[] = [];
  for (const sys of RAY_SYSTEMS) {
    const c = craters.find((k) => k.name === sys.crater);
    if (!c) continue;
    const from = unit(c.lon, c.lat);
    for (const [az, len, strength] of sys.rays) {
      out.push({ from, dir: heading(from, az), start: c.rho * 1.1, length: len * DEG, strength });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ noise */

const LAT = 64;
/** A seeded 3-D value noise on a wrapping lattice, in [-1, 1]. */
export function makeNoise(seed: number): (x: number, y: number, z: number) => number {
  const rnd = streamFor(seed, "moon:noise");
  const g = new Float32Array(LAT * LAT * LAT);
  for (let i = 0; i < g.length; i++) g[i] = rnd() * 2 - 1;
  const M = LAT - 1;
  return (x, y, z) => {
    const xf = Math.floor(x);
    const yf = Math.floor(y);
    const zf = Math.floor(z);
    let fx = x - xf;
    let fy = y - yf;
    let fz = z - zf;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const x0 = xf & M;
    const x1 = (xf + 1) & M;
    const y0 = (yf & M) * LAT;
    const y1 = ((yf + 1) & M) * LAT;
    const z0 = (zf & M) * LAT * LAT;
    const z1 = ((zf + 1) & M) * LAT * LAT;
    const a = g[x0 + y0 + z0] + (g[x1 + y0 + z0] - g[x0 + y0 + z0]) * fx;
    const b = g[x0 + y1 + z0] + (g[x1 + y1 + z0] - g[x0 + y1 + z0]) * fx;
    const c = g[x0 + y0 + z1] + (g[x1 + y0 + z1] - g[x0 + y0 + z1]) * fx;
    const d = g[x0 + y1 + z1] + (g[x1 + y1 + z1] - g[x0 + y1 + z1]) * fx;
    const e = a + (b - a) * fy;
    const f = c + (d - c) * fy;
    return e + (f - e) * fz;
  };
}

/* ---------------------------------------------------------------- builders */

export interface LineBuffers {
  /** 3 per vertex. */
  pos: Float32Array;
  /** 2 per vertex: the alpha at rest and with the pointer over the Moon. */
  alpha: Float32Array;
  /** Pairs of vertex indices (absent for plain segment lists, where vertices pair up). */
  index: Uint32Array | null;
}

class Builder {
  pos: number[] = [];
  a: number[] = [];
  idx: number[] = [];
  vertex(n: ArrayLike<number>, lift: number, a0: number, a1 = a0): number {
    const r = MOON_R + lift;
    this.pos.push(n[0] * r, n[1] * r, n[2] * r);
    this.a.push(a0, a1);
    return this.a.length / 2 - 1;
  }
  segment(p: ArrayLike<number>, q: ArrayLike<number>, lift: number, a0: number, a1: number): void {
    this.vertex(p, lift, a0, a1);
    this.vertex(q, lift, a0, a1);
  }
  /** Indexed line through already-pushed vertices. */
  chain(ids: number[], close = false): void {
    for (let i = 0; i + 1 < ids.length; i++) this.idx.push(ids[i], ids[i + 1]);
    if (close && ids.length > 2) this.idx.push(ids[ids.length - 1], ids[0]);
  }
  done(indexed: boolean): LineBuffers {
    return { pos: Float32Array.from(this.pos), alpha: Float32Array.from(this.a), index: indexed ? Uint32Array.from(this.idx) : null };
  }
}

export interface Terrain {
  contour: LineBuffers;
  /** The far side's contours (|longitude| > FAR_LON), a third as dense: only drawn once the camera has come round. */
  contourFar: LineBuffers;
  hatch: LineBuffers;
  outline: LineBuffers;
  craters: LineBuffers;
  rays: LineBuffers;
  craterList: Crater[];
  rayList: Ray[];
  /** Counts for the report. */
  stats: { contourSegments: number; step: number; spacingDeg: number };
}

export const LIFTS = { contour: 0.28, hatch: 0.3, outline: 0.34, crater: 0.38, ray: 0.42, terminator: 0.5, limb: 0.4 };

/** Beyond this longitude (either side of the sub-Earth point) the contours live in their own, thinner mesh. */
export const FAR_LON = 100;
const CELL = 0.75; // degrees: the contour grid
const LAT_MAX = 80;
const TARGET_SPACING = 0.36; // degrees between neighbouring contours on average, in the highlands
/** Flow lines in the maria: spacing against the authored one, and their brightness. */
const FLOW_SPACING = 0.5;
const FLOW_ALPHA = 0.92;
const FLOW_MARGIN = 0.4;
const FLOW = { amp1: 3.2, f1: 3.0, amp2: 1.0, f2: 8.0 };
const CONTOUR_ALPHA = { major: 1.0, minor: 0.74 };

/** A hash for per-item variation that never changes with the vault (the Moon is the Moon). */
const hash = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** How many segments a ring of angular radius rho needs. */
const ringSegments = (rho: number): number => clamp(Math.round(10 + rho * 330 * 1.1), 14, 72);

/**
 * All the drawn lines of the surface. The seed varies only what is not the real Moon: the small craters and the
 * grain of the contours. Deterministic.
 */
export function buildTerrain(seed: number, craterList: Crater[] = buildCraters(seed)): Terrain {
  const noise = makeNoise(seed);
  const rays = buildRays(craterList);

  /* --- the exclusion tests for the contours: craters (inside their rim) and ray channels --- */
  const BIN = 4;
  const BW = 360 / BIN;
  const BH = 180 / BIN;
  const bins: (number[] | undefined)[] = new Array(BW * BH);
  const binOf = (lon: number, lat: number): number => Math.min(BW - 1, Math.max(0, Math.floor((lon + 180) / BIN))) * BH + Math.min(BH - 1, Math.max(0, Math.floor((lat + 90) / BIN)));
  craterList.forEach((c, k) => {
    if (c.rho * 330 < 4.5) return;
    const r = (c.rho / DEG) * 1.1;
    const lonSpan = Math.min(180, r / Math.max(0.2, Math.cos(c.lat * DEG)));
    for (let i = Math.floor((c.lon - lonSpan + 180) / BIN); i <= Math.floor((c.lon + lonSpan + 180) / BIN); i++) {
      for (let j = Math.floor((c.lat - r + 90) / BIN); j <= Math.floor((c.lat + r + 90) / BIN); j++) {
        if (j < 0 || j >= BH) continue;
        const key = (((i % BW) + BW) % BW) * BH + j;
        const list = bins[key];
        if (list) list.push(k);
        else bins[key] = [k];
      }
    }
  });
  const craterUnits = craterList.map((c) => unit(c.lon, c.lat));
  const craterCos = craterList.map((c) => Math.cos(c.rho * 0.94));
  const inCrater = (x: number, y: number, z: number, bin: number): boolean => {
    const list = bins[bin];
    if (!list) return false;
    for (let q = 0; q < list.length; q++) {
      const u = craterUnits[list[q]];
      if (x * u[0] + y * u[1] + z * u[2] > craterCos[list[q]]) return true;
    }
    return false;
  };
  // Rays, grouped by their crater: a cone test first, then each ray's own channel.
  const groups: { from: number[]; reach: number; rays: { plane: number[]; reach: number; dir: number[] }[] }[] = [];
  for (const r of rays) {
    let g = groups.find((q) => q.from === r.from);
    if (!g) {
      g = { from: r.from, reach: -1, rays: [] };
      groups.push(g);
    }
    g.rays.push({ plane: [r.from[1] * r.dir[2] - r.from[2] * r.dir[1], r.from[2] * r.dir[0] - r.from[0] * r.dir[2], r.from[0] * r.dir[1] - r.from[1] * r.dir[0]], reach: Math.cos(r.length * 0.72), dir: r.dir });
    g.reach = Math.max(g.reach, Math.cos(r.length + 0.03) < 0 ? -1 : 0);
  }
  for (const g of groups) g.reach = Math.min(...g.rays.map((q) => q.reach));
  // Near a ray the contours thin out smoothly, so the ray reads as a bright line in a quiet channel.
  const CH0 = Math.sin(0.28 * DEG);
  const CH1 = Math.sin(1.15 * DEG);
  const rayFade = (p: ArrayLike<number>): number => {
    const x = p[0];
    const y = p[1];
    const z = p[2];
    let fade = 1;
    for (let q = 0; q < groups.length; q++) {
      const g = groups[q];
      const dot = x * g.from[0] + y * g.from[1] + z * g.from[2];
      if (dot < g.reach) continue;
      for (let r = 0; r < g.rays.length; r++) {
        const ray = g.rays[r];
        if (dot < ray.reach) continue;
        const m = ray.plane;
        const d = Math.abs(x * m[0] + y * m[1] + z * m[2]);
        if (d > CH1) continue;
        const dr = ray.dir;
        if (x * dr[0] + y * dr[1] + z * dr[2] <= 0 && dot <= 0.9995) continue;
        const t = clamp((d - CH0) / (CH1 - CH0), 0, 1);
        fade = Math.min(fade, 0.06 + 0.94 * t * t * (3 - 2 * t));
      }
    }
    return fade;
  };

  /* --- the relief: a field on the ball (the maria get flow lines instead of contours) --- */
  const NX = Math.round(360 / CELL);
  const NY = Math.round((2 * LAT_MAX) / CELL);
  const stride = NX + 1;
  const sinLon = new Float64Array(NX + 1);
  const cosLon = new Float64Array(NX + 1);
  for (let i = 0; i <= NX; i++) {
    sinLon[i] = Math.sin((-180 + i * CELL) * DEG);
    cosLon[i] = Math.cos((-180 + i * CELL) * DEG);
  }
  const field = new Float32Array(stride * (NY + 1));
  const cornerX = new Float32Array(field.length);
  const cornerY = new Float32Array(field.length);
  const cornerZ = new Float32Array(field.length);
  const ox = 17.3;
  const oy = -9.1;
  const oz = 5.7;
  let gradSum = 0;
  let gradN = 0;
  for (let j = 0; j <= NY; j++) {
    const lat = (-LAT_MAX + j * CELL) * DEG;
    const c = Math.cos(lat);
    const y = Math.sin(lat);
    for (let i = 0; i <= NX; i++) {
      const x = c * sinLon[i];
      const z = c * cosLon[i];
      const at = j * stride + i;
      cornerX[at] = x;
      cornerY[at] = y;
      cornerZ[at] = z;
      const h =
        0.55 * noise(x * 3.1 + ox, y * 3.1 + oy, z * 3.1 + oz) +
        0.31 * noise(x * 6.9 - oy, y * 6.9 + ox, z * 6.9 - oz) +
        0.2 * noise(x * 13.1 + oz, y * 13.1 - ox, z * 13.1 + oy) +
        0.1 * noise(x * 19.3 - ox, y * 19.3 + oz, z * 19.3 - oy);
      field[at] = h;
      if (i > 0) {
        gradSum += Math.abs(h - field[at - 1]);
        gradN++;
      }
    }
  }
  // Even out the line density: divide the field by a smoothed local gradient, so crowded and open stretches of the
  // relief both come out at about the same spacing (no glare where the ground is steep, no gaps where it is flat).
  const grad = new Float32Array(field.length);
  for (let j = 0; j <= NY; j++) {
    for (let i = 0; i <= NX; i++) {
      const at = j * stride + i;
      const gx = Math.abs(field[at + (i < NX ? 1 : 0)] - field[at - (i > 0 ? 1 : 0)]);
      const gy = Math.abs(field[at + (j < NY ? stride : 0)] - field[at - (j > 0 ? stride : 0)]);
      grad[at] = gx + gy;
    }
  }
  const R = 7;
  const tmp = new Float32Array(field.length);
  for (let j = 0; j <= NY; j++) {
    let acc = 0;
    for (let i = -R; i <= R; i++) acc += grad[j * stride + Math.min(NX, Math.max(0, i))];
    for (let i = 0; i <= NX; i++) {
      tmp[j * stride + i] = acc / (2 * R + 1);
      acc += grad[j * stride + Math.min(NX, i + R + 1)] - grad[j * stride + Math.max(0, i - R)];
    }
  }
  let meanSmooth = 0;
  for (let i = 0; i < field.length; i++) {
    meanSmooth += tmp[i];
    grad[i] = 0;
  }
  meanSmooth /= field.length;
  for (let i = 0; i <= NX; i++) {
    let acc = 0;
    for (let j = -R; j <= R; j++) acc += tmp[Math.min(NY, Math.max(0, j)) * stride + i];
    for (let j = 0; j <= NY; j++) {
      grad[j * stride + i] = acc / (2 * R + 1);
      acc += tmp[Math.min(NY, j + R + 1) * stride + i] - tmp[Math.max(0, j - R) * stride + i];
    }
  }
  gradSum = 0;
  gradN = 0;
  for (let j = 0; j <= NY; j++) {
    for (let i = 0; i <= NX; i++) {
      const at = j * stride + i;
      field[at] = field[at] / Math.max(0.4, grad[at] / meanSmooth);
      if (i > 0) {
        gradSum += Math.abs(field[at] - field[at - 1]);
        gradN++;
      }
    }
  }
  // The level step: the mean change across one cell, scaled so neighbouring contours sit TARGET_SPACING apart.
  const step = (gradSum / gradN) * (TARGET_SPACING / CELL);

  // Which cells lie in a mare: `kind` 1 = well inside (flow lines only), 2 = on the shore (both, clipped exactly
  // to the outline), 0 = highland. `owner` is the mare that cell belongs to or borders.
  const owner = new Uint8Array(NX * NY);
  const kind = new Uint8Array(NX * NY);
  MARIA.forEach((mare, mi) => {
    const [x0, x1, y0, y1] = MARE_BOUNDS[mi];
    for (let j = Math.max(0, Math.floor((y0 + LAT_MAX) / CELL)); j < Math.min(NY, Math.ceil((y1 + LAT_MAX) / CELL)); j++) {
      for (let i = Math.max(0, Math.floor((x0 + 180) / CELL)); i < Math.min(NX, Math.ceil((x1 + 180) / CELL)); i++) {
        if (inside(mare.pts, -180 + (i + 0.5) * CELL, -LAT_MAX + (j + 0.5) * CELL)) owner[j * NX + i] = mi + 1;
      }
    }
  });
  const centre = owner.slice();
  for (let j = 1; j < NY - 1; j++) {
    for (let i = 1; i < NX - 1; i++) {
      const c = j * NX + i;
      let around = 0;
      let who = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const o = centre[c + dj * NX + di];
          if (o) {
            around++;
            who = o;
          }
        }
      }
      if (around === 0) continue;
      owner[c] = who;
      kind[c] = centre[c] && around === 9 ? 1 : 2;
    }
  }

  /* --- marching squares, with the vertices shared along each grid edge and level --- */
  const contour = new Builder();
  const contourFar = new Builder();
  const hatch = new Builder();
  let cur = contour;
  let farFlag = 0;
  let segments = 0;
  const HSIZE = 1 << 21;
  const hashKey = new Int32Array(HSIZE).fill(-1);
  const hashVal = new Int32Array(HSIZE);
  const tt = [0, 0, 0, 0];
  const pa = [0, 0, 0];
  const pb = [0, 0, 0];
  const fa = [0, 0];
  const fb = [0, 0];
  /** One end of a crossing: the unit vector (and the fractional grid position) along edge 0 bottom, 1 right, 2 top, 3 left. */
  const edgePoint = (edge: number, at: number, i: number, j: number, out: number[], frac: number[]): number => {
    const a = edge === 0 ? at : edge === 1 ? at + 1 : edge === 2 ? at + stride : at;
    const b = edge === 0 ? at + 1 : edge === 1 ? at + stride + 1 : edge === 2 ? at + stride + 1 : at + stride;
    const t = tt[edge];
    const x = cornerX[a] + (cornerX[b] - cornerX[a]) * t;
    const y = cornerY[a] + (cornerY[b] - cornerY[a]) * t;
    const z = cornerZ[a] + (cornerZ[b] - cornerZ[a]) * t;
    const l = 1 / (Math.hypot(x, y, z) || 1);
    out[0] = x * l;
    out[1] = y * l;
    out[2] = z * l;
    frac[0] = edge === 1 ? i + 1 : edge === 3 ? i : i + t;
    frac[1] = edge === 0 ? j : edge === 2 ? j + 1 : j + t;
    // the edge's id: horizontal edges numbered even, vertical odd
    return edge === 0 ? at * 2 : edge === 2 ? (at + stride) * 2 : edge === 3 ? at * 2 + 1 : (at + 1) * 2 + 1;
  };
  const vertexFor = (edgeId: number, k: number, p: number[], alpha: number, lift: number, fadeRays = false): number => {
    const key = (k + 1024) * (2 * field.length) + edgeId + farFlag;
    let h = (Math.imul(key, 0x9e3779b1) >>> 11) & (HSIZE - 1);
    while (hashKey[h] !== -1) {
      if (hashKey[h] === key) return hashVal[h];
      h = (h + 1) & (HSIZE - 1);
    }
    const a = fadeRays ? alpha * rayFade(p) : alpha;
    const id = cur.vertex(p, lift, a, a);
    hashKey[h] = key;
    hashVal[h] = id;
    return id;
  };
  let cellBin = 0;
  let cellKind = 0;
  let cellOwner = 0;
  let mareAlpha = false;
  const lonOf = (f: number): number => -180 + f * CELL;
  const latOf = (f: number): number => -LAT_MAX + f * CELL;
  const emit = (e0: number, e1: number, at: number, i: number, j: number, k: number, alpha: number): void => {
    const id0 = edgePoint(e0, at, i, j, pa, fa);
    const id1 = edgePoint(e1, at, i, j, pb, fb);
    const mx = pa[0] + pb[0];
    const my = pa[1] + pb[1];
    const mz = pa[2] + pb[2];
    const ml = 1 / (Math.hypot(mx, my, mz) || 1);
    if (inCrater(mx * ml, my * ml, mz * ml, cellBin)) return;
    if (cellKind === 2) {
      // On the shore: exact. The contours stop at the outline, the flow lines stop a little short of it.
      const lonM = lonOf((fa[0] + fb[0]) / 2);
      const latM = latOf((fa[1] + fb[1]) / 2);
      if (mareAlpha) {
        const pts = MARIA[cellOwner - 1].pts;
        if (!inside(pts, lonOf(fa[0]), latOf(fa[1])) || !inside(pts, lonOf(fb[0]), latOf(fb[1])) || edgeDistance(pts, lonM, latM) < FLOW_MARGIN) return;
      } else if (mareAt(lonM, latM) >= 0 || mareAt(lonOf(fa[0]), latOf(fa[1])) >= 0 || mareAt(lonOf(fb[0]), latOf(fb[1])) >= 0) return;
    }
    if (mareAlpha) {
      // glints: brighter and fainter stretches along a flow line
      const streak = 0.5 + 0.5 * noise(pa[0] * 3.4 + 3.1, pa[1] * 3.4 - 1.7, pa[2] * 3.4 + 8.3);
      const a = Math.min(1, FLOW_ALPHA * (0.55 + 0.9 * streak));
      cur.idx.push(vertexFor(id0, k, pa, a * rayFade(pa), LIFTS.hatch), vertexFor(id1, k, pb, a * rayFade(pb), LIFTS.hatch));
    } else {
      cur.idx.push(vertexFor(id0, k, pa, alpha, LIFTS.contour, true), vertexFor(id1, k, pb, alpha, LIFTS.contour, true));
    }
    segments++;
  };
  /** Marching squares over every cell that `wanted` accepts, on `values` (levels at integer multiples of `stepK`). */
  const march = (values: Float32Array, stepK: number, wanted: (c: number) => boolean, far: boolean): void => {
    for (let j = 0; j < NY; j++) {
      const latC = -LAT_MAX + (j + 0.5) * CELL;
      // Poleward the contours thin out: the ground is foreshortened there and the cells crowd.
      const poleMult = !far ? 1 : Math.abs(latC) > 70 ? 3 : Math.abs(latC) > 58 ? 2 : 1;
      for (let i = 0; i < NX; i++) {
        const c = j * NX + i;
        if (!wanted(c)) continue;
        const lonC = -180 + (i + 0.5) * CELL;
        // The far side is only glimpsed (by dragging round): a third of the contours.
        const mult = far ? Math.max(poleMult, Math.abs(lonC) > FAR_LON ? 3 : Math.abs(lonC) > 76 ? 2 : 1) : 1;
        const at = j * stride + i;
        const v00 = values[at];
        const v10 = values[at + 1];
        const v11 = values[at + stride + 1];
        const v01 = values[at + stride];
        const lo = Math.min(v00, v10, v11, v01);
        const hi = Math.max(v00, v10, v11, v01);
        const k0 = Math.ceil(lo / stepK);
        const k1 = Math.floor(hi / stepK);
        if (k1 < k0) continue;
        cellBin = binOf(lonC, latC);
        cellKind = kind[c];
        cellOwner = owner[c];
        if (far) {
          cur = Math.abs(lonC) > FAR_LON ? contourFar : contour;
          farFlag = cur === contourFar ? 536870912 : 0;
        }
        for (let k = k0; k <= k1; k++) {
          if (mult > 1 && ((k % mult) + mult) % mult !== 0) continue;
          const L = k * stepK;
          const code = (v00 > L ? 1 : 0) | (v10 > L ? 2 : 0) | (v11 > L ? 4 : 0) | (v01 > L ? 8 : 0);
          if (code === 0 || code === 15) continue;
          tt[0] = (L - v00) / (v10 - v00);
          tt[1] = (L - v10) / (v11 - v10);
          tt[2] = (L - v01) / (v11 - v01);
          tt[3] = (L - v00) / (v01 - v00);
          // Every fourth contour is an index contour, as on a map.
          const alpha = (((k % 4) + 4) % 4) === 0 ? CONTOUR_ALPHA.major : CONTOUR_ALPHA.minor;
          switch (code) {
            case 1: case 14: emit(3, 0, at, i, j, k, alpha); break;
            case 2: case 13: emit(0, 1, at, i, j, k, alpha); break;
            case 3: case 12: emit(3, 1, at, i, j, k, alpha); break;
            case 4: case 11: emit(1, 2, at, i, j, k, alpha); break;
            case 6: case 9: emit(0, 2, at, i, j, k, alpha); break;
            case 7: case 8: emit(3, 2, at, i, j, k, alpha); break;
            case 5: case 10: {
              const above = (v00 + v10 + v11 + v01) / 4 > L;
              if ((code === 5) === above) {
                emit(0, 1, at, i, j, k, alpha);
                emit(2, 3, at, i, j, k, alpha);
              } else {
                emit(3, 0, at, i, j, k, alpha);
                emit(1, 2, at, i, j, k, alpha);
              }
              break;
            }
          }
        }
      }
    }
  };
  march(field, step, (c) => kind[c] !== 1, true);

  /* --- the maria's flow lines: level sets of a stream function, psi = (across the mare) + a smooth swirl, in units
     of the line spacing. Level sets never cross; where the swirl is strong they close into eddies. --- */
  const psi = new Float32Array(field.length);
  const have = new Uint8Array(field.length);
  const frames = MARIA.map((mare, mi) => {
    const [x0, x1, y0, y1] = MARE_BOUNDS[mi];
    return { lonC: (x0 + x1) / 2, latC: (y0 + y1) / 2, kx: Math.cos(((y0 + y1) / 2) * DEG), cp: Math.cos(mare.tilt * DEG), sp: Math.sin(mare.tilt * DEG), unit: mare.spacing * FLOW_SPACING, o: mi * 2.7 };
  });
  for (let j = 0; j < NY; j++) {
    for (let i = 0; i < NX; i++) {
      const c = j * NX + i;
      if (!kind[c]) continue;
      const f = frames[owner[c] - 1];
      for (const at of [j * stride + i, j * stride + i + 1, (j + 1) * stride + i, (j + 1) * stride + i + 1]) {
        if (have[at]) continue;
        have[at] = 1;
        const x = (-180 + (at % stride) * CELL - f.lonC) * f.kx;
        const y = -LAT_MAX + Math.floor(at / stride) * CELL - f.latC;
        const v = -x * f.sp + y * f.cp;
        const nx = cornerX[at];
        const ny = cornerY[at];
        const nz = cornerZ[at];
        psi[at] = (v + FLOW.amp1 * noise(nx * FLOW.f1 + f.o, ny * FLOW.f1 - 2.1, nz * FLOW.f1 + 4.4) + FLOW.amp2 * noise(nx * FLOW.f2 - f.o, ny * FLOW.f2 + 6.3, nz * FLOW.f2 - 1.2)) / f.unit;
      }
    }
  }
  hashKey.fill(-1);
  cur = hatch;
  farFlag = 0;
  mareAlpha = true;
  march(psi, 1, (c) => kind[c] !== 0, false);
  mareAlpha = false;

  /* --- the outlines of the maria --- */
  const outline = new Builder();
  for (const mare of MARIA) {
    const smooth = smoothClosed(mare.pts, 6);
    const ids: number[] = [];
    for (let i = 0; i < smooth.length; i += 2) ids.push(outline.vertex(unit(smooth[i], smooth[i + 1]), LIFTS.outline, 0.78, 0.95));
    outline.chain(ids, true);
  }

  /* --- craters: bright rims, terraced walls, central peaks --- */
  const crat = new Builder();
  const ring = (c: Crater, e1: number[], e2: number[], center: number[], scale: number, segs: number, a0: number, a1: number, seedIndex: number, wobble: number, shift: number): void => {
    const ids: number[] = [];
    const p1 = hash(seedIndex, 11) * 6.283;
    const p2 = hash(seedIndex, 12) * 6.283;
    const p3 = hash(seedIndex, 13) * 6.283;
    for (let s = 0; s < segs; s++) {
      const th = (s / segs) * 2 * Math.PI;
      const wob = 1 + wobble * (Math.sin(3 * th + p1) * 0.55 + Math.sin(5 * th + p2) * 0.3 + Math.sin(8 * th + p3) * 0.15);
      const d = c.rho * scale * wob;
      // a terrace slumps a little toward one side
      const off = shift * c.rho * Math.cos(th - p1);
      const dd = Math.max(0.0005, d + off);
      const cd = Math.cos(dd);
      const sd = Math.sin(dd);
      const ct = Math.cos(th);
      const st = Math.sin(th);
      const q = [center[0] * cd + (e1[0] * ct + e2[0] * st) * sd, center[1] * cd + (e1[1] * ct + e2[1] * st) * sd, center[2] * cd + (e1[2] * ct + e2[2] * st) * sd];
      ids.push(crat.vertex(q, LIFTS.crater, a0, a1));
    }
    crat.chain(ids, true);
  };
  craterList.forEach((c, k) => {
    const rpx = c.rho * 330;
    if (rpx < 2.4) return;
    const center = craterUnits[k];
    const e1 = heading(center, 0);
    const e2 = heading(center, 90);
    const segs = ringSegments(c.rho);
    const power = c.young ? 1 : c.named ? 0.85 : 0.6;
    const rim = clamp(power * (c.young ? 1 : 0.9), 0, 1);
    ring(c, e1, e2, center, 1.0, segs, rim, Math.min(1, rim * 1.25), k, 0.03, 0);
    ring(c, e1, e2, center, 0.9, segs, rim * 0.5, rim * 0.6, k + 1000, 0.025, 0);
    if (rpx >= 8) ring(c, e1, e2, center, 0.72, Math.max(14, Math.round(segs * 0.8)), 0.3 * power + 0.1, 0.4 * power + 0.1, k + 2000, 0.05, 0.05);
    if (rpx >= 14) {
      ring(c, e1, e2, center, 0.55, Math.max(14, Math.round(segs * 0.7)), 0.24 * power + 0.08, 0.32 * power + 0.08, k + 3000, 0.06, 0.07);
      ring(c, e1, e2, center, 0.38, Math.max(12, Math.round(segs * 0.55)), 0.2 * power + 0.06, 0.28 * power + 0.06, k + 4000, 0.07, 0.08);
    }
    if (rpx >= 11) ring(c, e1, e2, center, 0.1, 12, 0.5 * power + 0.2, 0.62 * power + 0.2, k + 5000, 0.2, 0);
  });

  /* --- rays: a centre line and two edges that open then close, fading with distance --- */
  const rayB = new Builder();
  const mid = [0, 0, 0];
  rays.forEach((r, k) => {
    const n = clamp(Math.round(r.length / DEG / 0.9), 8, 64);
    const perp = [r.from[1] * r.dir[2] - r.from[2] * r.dir[1], r.from[2] * r.dir[0] - r.from[0] * r.dir[2], r.from[0] * r.dir[1] - r.from[1] * r.dir[0]];
    const lines: number[][] = [[], [], []];
    for (let s = 0; s <= n; s++) {
      const t = s / n;
      const d = r.start + (r.length - r.start) * t;
      along(r.from, r.dir, d, mid);
      const half = 0.43 * DEG * Math.sin(Math.PI * Math.min(1, Math.pow(t, 0.55))) * (0.55 + 0.45 * hash(k, 3));
      const rest = r.strength * 1.0 * (1 - t) ** 0.85;
      const hover = Math.min(1, r.strength * 1.05) * (1 - t) ** 0.62;
      [0, -1, 1].forEach((sideSign, li) => {
        const q = [mid[0] + perp[0] * half * sideSign, mid[1] + perp[1] * half * sideSign, mid[2] + perp[2] * half * sideSign];
        const l = Math.hypot(q[0], q[1], q[2]) || 1;
        const k2 = li === 0 ? 1 : 0.5;
        lines[li].push(rayB.vertex([q[0] / l, q[1] / l, q[2] / l], LIFTS.ray, rest * k2, hover * k2));
      });
    }
    for (const line of lines) rayB.chain(line);
  });

  return {
    contour: contour.done(true),
    contourFar: contourFar.done(true),
    hatch: hatch.done(true),
    outline: outline.done(true),
    craters: crat.done(true),
    rays: rayB.done(true),
    craterList,
    rayList: rays,
    stats: { contourSegments: segments, step, spacingDeg: TARGET_SPACING },
  };
}
