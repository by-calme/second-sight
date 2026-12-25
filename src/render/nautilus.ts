// The Spira design's pure maths: a chambered nautilus shell (an exact logarithmic spiral, growth 3.1 a turn),
// its outer lines (growth lines along the spiral, stripe bands, lip, suture), its inside (about thirty septa
// with nested pearly hairlines, the siphuncle, chamber floors), the layout of notes by age (oldest in the
// innermost chambers, newest at the aperture) and the links between them. No three.js and no DOM here, so the
// tests run it in plain node.
//
// The shell: in the plane of the spiral the whorl at angle th has scale sc(th) = S0 exp(B th). Its section is
// an ellipse in (rho, z): centre c, half width rx across the whorl, half thickness rz along the axis, all times
// the scale. The whorl is deeply involute, so each whorl hides most of the one before it. A cutting plane
// (z = 0) splits it into a near half (z > 0, toward the viewer) and a far half; the near half slides away on
// hover and the far half shows the inside. Septa are domes that bulge back toward the apex.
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

/** Radius of the largest whorl's outer edge, world units. */
export const R = 100;
/** The size the UI sees: its zoom runs 0.25 to 5 of this. */
export const NAUT_RADIUS = 560;
export const GROWTH = 3.1;
export const B = Math.log(GROWTH) / TAU;
/** The whorl section (a fraction of the local scale): centre, half width, half thickness. The whorl runs rho 0.14 to 1.0. */
export const SEC = { c: 0.57, rx: 0.43, rz: 0.46 };
export const RHO_IN = SEC.c - SEC.rx;
export const SEPTA = 29;
export const CHAMBERS = SEPTA + 1;
export const D_THETA = 32 * DEG;
export const THETA_END = (SEPTA + 1.7) * D_THETA;
export const S0 = R / Math.exp(B * THETA_END);
/** How far a septum's middle bulges back toward the apex (radians of spiral angle). */
export const BETA = 0.42;
export const NOTE_LIFT = 0.9;
export const LIFT = { outer: 0.3, key: 0.45, inner: 0.5, dome: 0.45 };
/** The cutting plane's sweep direction (in the spiral plane) and the near half's slide, world units. */
export const SWEEP: [number, number] = [Math.cos(35 * DEG), Math.sin(35 * DEG)];
export const SLIDE: Vec3 = [18, 10, 34];
/** The sweep front (in units of R) at h = 0 and h = 1: beyond both ends of the shell, the far end by a whole dive, so the last notes finish sinking as the opening ends. */
export const FRONT0 = -1.15;
export const FRONT1 = 1.85;
export const FRONT_SOFT = 0.1;
export const DIVE = 0.8;

export const sc = (th: number): number => S0 * Math.exp(B * th);

/** One step of a critically damped spring toward target (frame-rate independent, no overshoot). */
export function springStep(value: number, velocity: number, target: number, omega: number, dt: number): [number, number] {
  const x = value - target;
  const e = Math.exp(-omega * dt);
  const nx = (x + (velocity + omega * x) * dt) * e;
  const nv = (velocity - omega * (velocity + omega * x) * dt) * e;
  return [target + nx, nv];
}

export const MOTION = {
  /** Seconds for one turn of the turntable on Full (Calm: twice as long). */
  turn: 80,
  /** Seconds for one bob of the float. */
  bob: 9,
  /** Seconds for the hover opening on Full (Calm: 1.6 times as long). */
  open: 0.9,
  easeHold: 16,
  easeResume: 3.4,
  easeLevel: 4.0,
  latch: 250,
};

/** The opening's display value from its linear ramp: a smoother step, so it eases in and out. */
export const easeOpen = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

/** One step of the opening's linear ramp toward target (0 or 1) over `seconds`: frame-rate independent, never overshoots. */
export const rampOpen = (hLin: number, target: number, dt: number, seconds: number): number =>
  target > hLin ? Math.min(target, hLin + dt / seconds) : Math.max(target, hLin - dt / seconds);

/** Shortest signed angle from 0 to d, in (-pi, pi]. */
export const wrapPi = (d: number): number => ((((d + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** The turntable's yaw after dt seconds: it turns at `speed` radians a second, less as the shell opens, and as it opens it swings the short way round to face the viewer. */
export function yawStep(yaw: number, face: number, h: number, speed: number, dt: number, rate = 6): number {
  let y = yaw + speed * dt * (1 - h);
  if (h > 0.001) y += wrapPi(face - y) * (1 - Math.exp(-rate * dt * h));
  return y;
}

export const frontOf = (h: number): number => FRONT0 + (FRONT1 - FRONT0) * h;
export const slideOf = (h: number): Vec3 => [SLIDE[0] * h, SLIDE[1] * h, SLIDE[2] * h];
export const sweepQ = (x: number, y: number): number => (x * SWEEP[0] + y * SWEEP[1]) / R;
/** 0 on the surface, 1 once the cutting plane has passed a note by DIVE and it has sunk into its chamber. */
export const diveOf = (x: number, y: number, h: number): number => smoothstep(0, DIVE, frontOf(h) - sweepQ(x, y));

/** Where a note or link vertex is for an opening h: on the surface riding the near half, then sunk into its chamber. */
export function placed(x: number, y: number, z0: number, z1: number, h: number, out: number[] = [0, 0, 0]): number[] {
  const d = diveOf(x, y, h);
  const s = slideOf(h);
  out[0] = x + s[0] * (1 - d);
  out[1] = y + s[1] * (1 - d);
  out[2] = z0 * (1 - d) + z1 * d + s[2] * (1 - d);
  return out;
}

/* ------------------------------------------------------------------ the frame */

export interface Shell {
  /** The spiral turned in its plane (radians), so the aperture sits where this vault puts it. */
  rot: number;
  /** The planar centre of the footprint's bounding box: everything is shifted by it, so the shell turns about its middle. */
  cx: number;
  cy: number;
  /** Half the bounding box's size (world units). */
  hx: number;
  hy: number;
}

export function makeShell(rot: number): Shell {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let th = THETA_END - TAU; th <= THETA_END + 1e-9; th += DEG) {
    const r = sc(th);
    const a = th + rot;
    x0 = Math.min(x0, r * Math.cos(a));
    x1 = Math.max(x1, r * Math.cos(a));
    y0 = Math.min(y0, r * Math.sin(a));
    y1 = Math.max(y1, r * Math.sin(a));
  }
  return { rot, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: (x1 - x0) / 2, hy: (y1 - y0) / 2 };
}

/** The aperture's rotation for a vault: about the 4 o'clock position, a little different per vault. */
export const rotationFor = (azimuth: number): number => 78 * DEG + azimuth;

/** Planar point at spiral angle th and planar radius r. */
export function plan(sh: Shell, th: number, r: number, out: number[] = [0, 0]): number[] {
  const a = th + sh.rot;
  out[0] = r * Math.cos(a) - sh.cx;
  out[1] = r * Math.sin(a) - sh.cy;
  return out;
}

/** A point of the outer surface (th, phi), lifted along its outward normal by `lift` (negative: inward). Returns x, y, z, nx, ny, nz. */
export function surf(sh: Shell, th: number, phi: number, lift = 0, out: number[] = [0, 0, 0, 0, 0, 0]): number[] {
  const s = sc(th);
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const a = SEC.c + SEC.rx * cp;
  const ang = th + sh.rot;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  // The outward normal in the (radial, tangent, axis) basis.
  const nr = a * SEC.rz * cp;
  const nt = -B * SEC.rz * (SEC.rx * sp * sp + a * cp);
  const nz = a * SEC.rx * sp;
  const len = Math.hypot(nr, nt, nz) || 1;
  const nx = (ca * nr - sa * nt) / len;
  const ny = (sa * nr + ca * nt) / len;
  const nzz = nz / len;
  out[0] = s * a * ca - sh.cx + nx * lift;
  out[1] = s * a * sa - sh.cy + ny * lift;
  out[2] = s * SEC.rz * sp + nzz * lift;
  out[3] = nx;
  out[4] = ny;
  out[5] = nzz;
  return out;
}

/** The point at section coordinates (rho, zr), both times the local scale, at spiral angle th. */
export function sect(sh: Shell, th: number, rho: number, zr: number, out: number[] = [0, 0, 0]): number[] {
  const s = sc(th);
  plan(sh, th, s * rho, out);
  out[2] = s * zr;
  return out;
}

/**
 * Is a point of a whorl (spiral angle th, section coordinates rho and zr = z / scale) inside the whorl before it?
 * Where the whorls overlap, the later one's walls and septa do not exist inside the earlier one.
 */
export function inEarlier(th: number, rho: number, zr: number, margin = 0.004): boolean {
  if (th < TAU) return false;
  const x = (GROWTH * rho - SEC.c) / SEC.rx;
  const z = (GROWTH * zr) / SEC.rz;
  return x * x + z * z < 1 - margin;
}

/** The height of the shell's top surface over a planar point (the highest whorl there); 0 where there is no shell. */
export function topHeight(sh: Shell, x: number, y: number): number {
  const X = x + sh.cx;
  const Y = y + sh.cy;
  const r = Math.hypot(X, Y);
  if (r < 1e-6) return 0;
  let th = Math.atan2(Y, X) - sh.rot;
  th = ((th % TAU) + TAU) % TAU;
  let best = 0;
  for (; th <= THETA_END; th += TAU) {
    const s = sc(th);
    const t = (r / s - SEC.c) / SEC.rx;
    if (Math.abs(t) < 1) best = Math.max(best, SEC.rz * s * Math.sqrt(1 - t * t));
  }
  return best;
}

/** The unit normal of the top surface over a planar point. */
export function topNormal(sh: Shell, x: number, y: number, out: number[] = [0, 0, 1]): number[] {
  const e = 0.7;
  const zx = (topHeight(sh, x + e, y) - topHeight(sh, x - e, y)) / (2 * e);
  const zy = (topHeight(sh, x, y + e) - topHeight(sh, x, y - e)) / (2 * e);
  const l = Math.hypot(zx, zy, 1);
  out[0] = -zx / l;
  out[1] = -zy / l;
  out[2] = 1 / l;
  return out;
}

/* ------------------------------------------------------------------ grids */

/** Spiral angles from the apex to the aperture, spaced about `chord` world units apart along the shell. */
export function thetaGrid(chord: number, maxStep = 0.3): number[] {
  const out = [0];
  let th = 0;
  while (th < THETA_END - 1e-9) {
    th = Math.min(THETA_END, th + Math.min(maxStep, chord / sc(th)));
    out.push(th);
  }
  return out;
}

export const septumTheta = (k: number): number => k * D_THETA;
/** The chamber j (0 = the apex, 29 = the body chamber): its rear septum and front end. */
export const chamberRange = (j: number): [number, number] => [j * D_THETA, j < SEPTA ? (j + 1) * D_THETA : THETA_END];

/** The angle of the suture's line on a whorl's section, from the algebra of two touching whorls (radians, 0 to pi). */
export function sutureAngle(): number {
  const x = ((GROWTH + 1) * (SEC.c * SEC.c - SEC.rx * SEC.rx)) / (2 * SEC.c);
  return Math.acos(clamp((x / GROWTH - SEC.c) / SEC.rx, -1, 1));
}

/* ------------------------------------------------------------------ line sets */

/** Merged hairlines: one point is [x, y, z, nx, ny, nz, alpha]. near: slides away with the near half. key: no limb fade. */
export interface LineSet {
  pos: number[];
  nrm: number[];
  alpha: number[];
  near: number[];
  key: number[];
  index: number[];
}
export const lineSet = (): LineSet => ({ pos: [], nrm: [], alpha: [], near: [], key: [], index: [] });

function addRun(set: LineSet, pts: number[][], near: number, key: number): void {
  if (pts.length < 2) return;
  const base = set.alpha.length;
  for (const p of pts) {
    set.pos.push(p[0], p[1], p[2]);
    set.nrm.push(p[3], p[4], p[5]);
    set.alpha.push(p[6]);
    set.near.push(near);
    set.key.push(key);
  }
  for (let i = 0; i + 1 < pts.length; i++) set.index.push(base + i, base + i + 1);
}

/**
 * Walks parameter values ts, drawing the points where keep is true as polylines; where keep flips the boundary is
 * found by bisection, so a line ends exactly where it enters or leaves the culled region.
 */
function runs(ts: ArrayLike<number>, point: (t: number) => number[], keep: (t: number) => boolean, emit: (run: number[][]) => void): void {
  let run: number[][] = [];
  const edge = (kept: number, culled: number): number => {
    let a = kept;
    let b = culled;
    for (let i = 0; i < 9; i++) {
      const m = (a + b) / 2;
      if (keep(m)) a = m;
      else b = m;
    }
    return a;
  };
  let prevT = 0;
  let prevKeep = false;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    const k = keep(t);
    if (i > 0 && k !== prevKeep) {
      if (prevKeep) run.push(point(edge(prevT, t)));
      else run.push(point(edge(t, prevT)));
    }
    if (k) run.push(point(t));
    else if (run.length) {
      emit(run);
      run = [];
    }
    prevT = t;
    prevKeep = k;
  }
  if (run.length) emit(run);
}

const hash01 = (a: number, b: number): number => {
  let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Growth lines along the spiral: one every 2 degrees round the section; the equator and the suture are the key lines. */
export const OUTER_LINES = 240;
const OUTER_ALPHA = 0.5;

export function buildOuterLines(sh: Shell, seed: number): LineSet {
  const set = lineSet();
  const grid = thetaGrid(2.4);
  const rnd = streamFor(seed, "nautilus:growth");
  const sPhi = sutureAngle();
  for (let j = 0; j < OUTER_LINES; j++) {
    const phi = (j * TAU) / OUTER_LINES;
    const isRidge = j === 0;
    const isInner = j === OUTER_LINES / 2;
    const near = phi > 0 && phi < Math.PI ? 1 : 0;
    const gain = 0.8 + 0.4 * rnd();
    const ph = rnd() * TAU;
    const rho = SEC.c + SEC.rx * Math.cos(phi);
    const zr = SEC.rz * Math.sin(phi);
    const base = isRidge ? 0.4 : isInner ? 0.3 : OUTER_ALPHA;
    const point = (th: number): number[] => {
      const p = surf(sh, th, phi, isRidge ? LIFT.key : LIFT.outer);
      // Zones and belts: the lines brighten and dim in waves that flow along the spiral.
      const wave = isRidge || isInner ? 1 : 0.5 + 0.5 * Math.sin(7 * phi + 0.9 * Math.sin(th * 0.8 + ph));
      const a = base * gain * (isRidge || isInner ? 1 : 0.42 + 0.58 * wave) * (0.86 + 0.14 * Math.sin(1.7 * th + ph));
      return [p[0], p[1], p[2], p[3], p[4], p[5], a];
    };
    const keep = near ? (): boolean => true : (th: number): boolean => !inEarlier(th, rho, zr);
    runs(grid, point, keep, (run) => addRun(set, run, near, isRidge || isInner ? 1 : 0));
  }
  // The suture where each whorl meets the one before it: a crisp bright line, near and far.
  for (const phi of [sPhi, TAU - sPhi]) {
    const near = phi < Math.PI ? 1 : 0;
    const point = (th: number): number[] => {
      const p = surf(sh, th, phi, LIFT.key);
      return [p[0], p[1], p[2], p[3], p[4], p[5], 0.6];
    };
    runs(grid.filter((th) => th >= TAU * 0.5), point, () => true, (run) => addRun(set, run, near, 0.45));
  }
  // The aperture lip: the section at the end, three nested hairlines, brightest at the very edge.
  [[0, 0.95], [0.011, 0.55], [0.024, 0.3]].forEach(([back, a]) => {
    for (const [from, near] of [[0, 1], [Math.PI, 0]] as const) {
      const run: number[][] = [];
      for (let i = 0; i <= 40; i++) {
        const phi = from + (i / 40) * Math.PI;
        const p = surf(sh, THETA_END - back, phi, LIFT.key);
        run.push([p[0], p[1], p[2], p[3], p[4], p[5], a]);
      }
      addRun(set, run, near, 1);
    }
  });
  return set;
}

/** The nautilus's stripes: sets of parallel flowing hairlines across the last whorl, strongest on the flanks, fading toward the aperture. */
export function buildStripes(sh: Shell, seed: number): LineSet {
  const set = lineSet();
  const rnd = streamFor(seed, "nautilus:stripes");
  const BUNDLE = 7;
  const SPACING = 0.0085;
  let th = THETA_END - 0.16;
  const stop = THETA_END - TAU * 1.3;
  while (th > stop) {
    const strength = 0.55 + 0.45 * rnd();
    const wobble = rnd() * TAU;
    const lean = 0.06 + 0.04 * rnd();
    for (let m = 0; m < BUNDLE; m++) {
      const off = (m - (BUNDLE - 1) / 2) * SPACING;
      const profile = 1 - 0.5 * (Math.abs(m - (BUNDLE - 1) / 2) / ((BUNDLE - 1) / 2));
      for (const [from, near] of [[0, 1], [Math.PI, 0]] as const) {
        const run: number[][] = [];
        for (let i = 0; i <= 24; i++) {
          const phi = from + (i / 24) * Math.PI;
          // A flame: the stripe leans forward across the flank.
          const t = th + off + lean * Math.sin(phi * (near ? 1 : -1)) * 1.0 + 0.03 * Math.sin(2 * phi + wobble);
          const clampT = clamp(t, 0, THETA_END - 0.004);
          const p = surf(sh, clampT, phi, 0.38);
          const flank = Math.pow(Math.abs(Math.sin(phi)), 1.4);
          const fade = smoothstep(0, 0.85, THETA_END - clampT);
          const a = 0.58 * strength * profile * (0.22 + 0.78 * flank) * fade;
          run.push([p[0], p[1], p[2], p[3], p[4], p[5], a]);
        }
        addRun(set, run, near, 0.3);
      }
    }
    th -= 0.1 + 0.025 * rnd();
  }
  return set;
}

/**
 * The inside, on the far half only (the near half's inside is never seen: it slides away with it). Chamber floors
 * (nested pearly growth hairlines along the spiral), the walls' section, about thirty septa as domes of nested
 * contour hairlines with the siphuncle threading their middles, and the septal necks.
 */
export function buildInnerLines(sh: Shell, seed: number): LineSet {
  const set = lineSet();
  const grid = thetaGrid(2.6);
  const rnd = streamFor(seed, "nautilus:inner");

  // Chamber floors.
  const FLOOR = 72;
  for (let j = 1; j < FLOOR; j++) {
    const phi = Math.PI + (j * Math.PI) / FLOOR;
    const rho = SEC.c + SEC.rx * Math.cos(phi);
    const zr = SEC.rz * Math.sin(phi);
    const gain = 0.8 + 0.4 * rnd();
    const ph = rnd() * TAU;
    const point = (th: number): number[] => {
      const p = surf(sh, th, phi, -LIFT.inner);
      const wave = 0.5 + 0.5 * Math.sin(6 * phi + 0.9 * Math.sin(th * 0.7 + ph));
      return [p[0], p[1], p[2], p[3], p[4], p[5], 0.19 * gain * (0.4 + 0.6 * wave)];
    };
    runs(grid, point, (th) => !inEarlier(th, rho, zr), (run) => addRun(set, run, 0, 1));
  }

  // The wall in section: the cut edge and its thickness, hairline on hairline.
  [[0, 0.62], [0.011, 0.42], [0.022, 0.3], [0.034, 0.2], [0.047, 0.12]].forEach(([t, a]) => {
    const point = (th: number): number[] => {
      const p = sect(sh, th, 1 - t, 0);
      return [p[0], p[1], p[2] + LIFT.dome, 0, 0, 1, a];
    };
    runs(grid, point, (th) => !inEarlier(th, 1 - t, 0), (run) => addRun(set, run, 0, 1));
  });
  // The inner edge of the first whorl (later whorls' inner edges lie inside the one before).
  {
    const point = (th: number): number[] => {
      const p = sect(sh, th, RHO_IN, 0);
      return [p[0], p[1], p[2] + LIFT.dome, 0, 0, 1, 0.38];
    };
    runs(grid, point, (th) => !inEarlier(th, RHO_IN, 0), (run) => addRun(set, run, 0, 1));
  }

  // Septa.
  const CONTOURS = 15;
  for (let k = 1; k <= SEPTA; k++) {
    const thK = septumTheta(k);
    const gain = 0.82 + 0.3 * rnd();
    for (let m = 0; m < CONTOURS; m++) {
      // Contours spaced evenly in v squared: evenly spaced hairlines across the dome as seen from the cut.
      const v = -Math.sqrt(m / CONTOURS);
      const U = Math.sqrt(Math.max(0, 1 - v * v));
      const crest = m === 0;
      const a = crest ? 0.74 : 0.42 * (1 - m / (CONTOURS + 3)) * gain;
      const n = crest ? 44 : 30;
      const point = (g: number): number[] => {
        const u = U * Math.cos(g);
        const th = thK - BETA * (1 - u * u - v * v);
        const p = sect(sh, th, SEC.c + SEC.rx * u, SEC.rz * v);
        return [p[0], p[1], p[2] + LIFT.dome, 0, 0, 1, a];
      };
      const keep = (g: number): boolean => {
        const u = U * Math.cos(g);
        return !inEarlier(thK - BETA * (1 - u * u - v * v), SEC.c + SEC.rx * u, SEC.rz * v);
      };
      const ts = Array.from({ length: n + 1 }, (_, i) => (i / n) * Math.PI);
      runs(ts, point, keep, (run) => addRun(set, run, 0, 1));
    }
    // The rim: where the septum meets the wall.
    {
      const point = (psi: number): number[] => {
        const p = surf(sh, thK, psi, -LIFT.inner);
        return [p[0], p[1], p[2], p[3], p[4], p[5], 0.5 * gain];
      };
      const ts = Array.from({ length: 41 }, (_, i) => Math.PI + (i / 40) * Math.PI);
      runs(ts, point, (psi) => !inEarlier(thK, SEC.c + SEC.rx * Math.cos(psi), SEC.rz * Math.sin(psi)), (run) => addRun(set, run, 0, 1));
    }
  }

  // The siphuncle: a thin tube through the middle of every septum, with a collar where it passes each one.
  const U_S = -0.1;
  const RHO_S = SEC.c + SEC.rx * U_S;
  const R_S = 0.048;
  const sipFrom = D_THETA * 0.6;
  const sipTo = septumTheta(SEPTA) - BETA * (1 - U_S * U_S);
  const sipGrid = grid.filter((th) => th >= sipFrom && th <= sipTo);
  sipGrid.push(sipTo);
  sipGrid.unshift(sipFrom);
  for (const [gamma, a] of [[Math.PI, 0.7], [Math.PI * 1.25, 0.4], [Math.PI * 1.5, 0.34], [Math.PI * 1.75, 0.4], [TAU, 0.7]] as const) {
    const rho = RHO_S + R_S * Math.cos(gamma);
    const zr = R_S * Math.sin(gamma);
    const point = (th: number): number[] => {
      const p = sect(sh, th, rho, zr);
      return [p[0], p[1], p[2] + LIFT.dome, 0, 0, 1, a];
    };
    runs(sipGrid, point, () => true, (run) => addRun(set, run, 0, 1));
  }
  for (let k = 1; k <= SEPTA; k++) {
    const thN = septumTheta(k) - BETA * (1 - U_S * U_S);
    for (const off of [-0.05, 0.05]) {
      const run: number[][] = [];
      for (let i = 0; i <= 14; i++) {
        const g = Math.PI + (i / 14) * Math.PI;
        const p = sect(sh, thN + off, RHO_S + 1.45 * R_S * Math.cos(g), 1.45 * R_S * Math.sin(g));
        run.push([p[0], p[1], p[2] + LIFT.dome, 0, 0, 1, 0.42]);
      }
      addRun(set, run, 0, 1);
    }
  }
  return set;
}

/** Depth-only solids that hide the lines behind them. near: rides the near half. */
export interface Solid {
  pos: Float32Array;
  near: Float32Array;
  index: Uint32Array;
}

export function buildSolid(sh: Shell): Solid {
  const pos: number[] = [];
  const near: number[] = [];
  const index: number[] = [];
  const grid = thetaGrid(1.8, 0.2);
  const NPH = 36;
  const push = (p: number[], n: number): number => {
    pos.push(p[0], p[1], p[2]);
    near.push(n);
    return near.length - 1;
  };
  for (const [from, n] of [[0, 1], [Math.PI, 0]] as const) {
    const ids: number[][] = [];
    const fict: boolean[][] = [];
    for (let i = 0; i < grid.length; i++) {
      const row: number[] = [];
      const frow: boolean[] = [];
      for (let j = 0; j <= NPH; j++) {
        const phi = from + (j / NPH) * Math.PI;
        row.push(push(surf(sh, grid[i], phi), n));
        frow.push(inEarlier(grid[i], SEC.c + SEC.rx * Math.cos(phi), SEC.rz * Math.sin(phi), 0.003));
      }
      ids.push(row);
      fict.push(frow);
    }
    for (let i = 0; i + 1 < grid.length; i++) {
      for (let j = 0; j < NPH; j++) {
        const a = ids[i][j];
        const b = ids[i + 1][j];
        const c = ids[i + 1][j + 1];
        const d = ids[i][j + 1];
        if (!(fict[i][j] && fict[i + 1][j] && fict[i + 1][j + 1])) index.push(a, b, c);
        if (!(fict[i][j] && fict[i + 1][j + 1] && fict[i][j + 1])) index.push(a, c, d);
      }
    }
    // Caps: the aperture's section and the apex's, fanned from the middle.
    for (const th of [THETA_END, 0]) {
      const mid = push(sect(sh, th, SEC.c, 0), n);
      const ring: number[] = [];
      for (let j = 0; j <= NPH; j++) ring.push(push(surf(sh, th, from + (j / NPH) * Math.PI), n));
      for (let j = 0; j < NPH; j++) index.push(mid, ring[j], ring[j + 1]);
    }
  }
  // Septa: the far half's domes, so the lines behind a dome are hidden by it.
  const NE = 8;
  const NP = 20;
  for (let k = 1; k <= SEPTA; k++) {
    const thK = septumTheta(k);
    const ids: number[][] = [];
    const fict: boolean[][] = [];
    for (let e = 0; e <= NE; e++) {
      const row: number[] = [];
      const frow: boolean[] = [];
      for (let q = 0; q <= NP; q++) {
        const psi = Math.PI + (q / NP) * Math.PI;
        const ee = e / NE;
        const u = ee * Math.cos(psi);
        const v = ee * Math.sin(psi);
        const th = thK - BETA * (1 - ee * ee);
        row.push(push(sect(sh, th, SEC.c + SEC.rx * u, SEC.rz * v), 0));
        frow.push(inEarlier(th, SEC.c + SEC.rx * u, SEC.rz * v, 0.003));
      }
      ids.push(row);
      fict.push(frow);
    }
    for (let e = 0; e < NE; e++) {
      for (let q = 0; q < NP; q++) {
        const a = ids[e][q];
        const b = ids[e + 1][q];
        const c = ids[e + 1][q + 1];
        const d = ids[e][q + 1];
        if (!(fict[e][q] && fict[e + 1][q] && fict[e + 1][q + 1])) index.push(a, b, c);
        if (!(fict[e][q] && fict[e + 1][q + 1] && fict[e][q + 1])) index.push(a, c, d);
      }
    }
  }
  return { pos: Float32Array.from(pos), near: Float32Array.from(near), index: Uint32Array.from(index) };
}

/** Points to take the pointer-over-the-shell hull from: the outline and the thickness, in the shell's frame. */
export function hullPoints(sh: Shell): number[][] {
  const out: number[][] = [];
  for (let th = THETA_END - TAU; th <= THETA_END + 1e-9; th += 3 * DEG) {
    for (const phi of [0, Math.PI / 2, (3 * Math.PI) / 2, Math.PI]) {
      const p = surf(sh, th, phi);
      out.push([p[0], p[1], p[2]]);
    }
  }
  return out;
}

/* ------------------------------------------------------------------- layout */

export interface NautilusRegion extends Region {
  name: string;
  center: Vec3;
}

export interface NautilusLayout extends Layout {
  regions: NautilusRegion[];
  /** The surface normal under each note when the shell is closed. */
  normals: Float32Array;
  /** The height of each note inside its chamber (the shell opened), where positions[i * 3 + 2] is its height on the surface. */
  zOpen: Float32Array;
  hub: Uint8Array;
  spacing: number;
  groups: { folder: string; count: number }[];
  hasCore: boolean;
  /** The chamber each note sits in (0 = the apex, 29 = the body chamber). */
  chamber: Int32Array;
  /** Age rank 0 (oldest) to 1 (newest). */
  age: Float32Array;
  shell: Shell;
}

function toHex(v: number): string {
  const c = Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  return `#${c}${c}${c}`;
}

const PLASTIC = 1.32471795724474602596;
const A1 = 1 / PLASTIC;
const A2 = 1 / (PLASTIC * PLASTIC);

/** Notes oldest to newest: by modified time when known, else by creation order (their order in the graph). Returns indices. */
export function ageOrder(graph: GraphData): number[] {
  const idx = graph.nodes.map((_, i) => i);
  return idx.sort((a, b) => graph.nodes[a].mtime - graph.nodes[b].mtime || a - b);
}

/** How many notes each chamber takes (weighted by its area, so a note's room is much the same everywhere); chambers 0 to 3 are too small. */
export function chamberQuota(n: number): Int32Array {
  const w: number[] = [];
  for (let j = 0; j < CHAMBERS; j++) {
    const [a, b] = chamberRange(j);
    w.push(j < 4 ? 0 : Math.pow((sc(b) ** 2 - sc(a) ** 2) / (2 * B), 0.85));
  }
  const W = w.reduce((s, x) => s + x, 0);
  const out = new Int32Array(CHAMBERS);
  let given = 0;
  let acc = 0;
  for (let j = 0; j < CHAMBERS; j++) {
    acc += w[j];
    const upTo = Math.round((acc / W) * n);
    out[j] = upTo - given;
    given = upTo;
  }
  return out;
}

export function computeNautilusLayout(graph: GraphData, seed: number, sh: Shell): NautilusLayout {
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
  const zOpen = new Float32Array(n);
  const normals = new Float32Array(n * 3);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const hub = new Uint8Array(n);
  const chamber = new Int32Array(n);
  const age = new Float32Array(n);
  const regionIndex = new Int32Array(n).fill(-1);

  // Notes by age into chambers: oldest in the innermost.
  const order = ageOrder(graph);
  const quota = chamberQuota(n);
  let at = 0;
  const nrm = [0, 0, 1];
  for (let j = 0; j < CHAMBERS; j++) {
    const m = quota[j];
    if (m === 0) continue;
    const [ta, tb] = chamberRange(j);
    const o1 = streamFor(seed, `nautilus:c${j}:a`)();
    const o2 = streamFor(seed, `nautilus:c${j}:b`)();
    for (let q = 0; q < m; q++, at++) {
      const i = order[at];
      age[i] = n > 1 ? at / (n - 1) : 0;
      chamber[i] = j;
      const w = 0.08 + 0.84 * ((q + 0.5) / m);
      const t1 = (0.5 + q * A1 + o1) % 1;
      const t2 = (0.5 + q * A2 + o2) % 1;
      // The room the later whorls leave: past the whorl before it.
      const lo = ta >= TAU ? 0.4 : RHO_IN + 0.07;
      const hi = 0.92;
      const rho = Math.sqrt(lo * lo + t1 * (hi * hi - lo * lo));
      const u = clamp((rho - SEC.c) / SEC.rx, -0.96, 0.96);
      const v = -(0.1 + 0.52 * t2) * Math.sqrt(1 - u * u);
      const e2 = u * u + v * v;
      // Between the rear septum's dome and the front septum's: both are pulled back by the same amount at this depth.
      // The body chamber has no front wall: it runs to the aperture.
      const shift = BETA * (1 - e2);
      const th = clamp(j === SEPTA ? ta - shift + w * (tb - 0.05 - ta + shift) : ta - shift + w * (tb - ta), 0.02, THETA_END - 0.03);
      const s = sc(th);
      const p = plan(sh, th, s * (SEC.c + SEC.rx * u));
      const top = topHeight(sh, p[0], p[1]) || SEC.rz * s * Math.sqrt(1 - u * u);
      topNormal(sh, p[0], p[1], nrm);
      positions.set([p[0], p[1], top + NOTE_LIFT], i * 3);
      normals.set(nrm, i * 3);
      zOpen[i] = s * SEC.rz * v;
    }
  }

  const surfaceArea = Math.PI * R * R * 1.6;
  const spacing = n > 0 ? Math.sqrt(surfaceArea / n) : 0;

  const groups = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .map((folder) => ({ folder, count: members.get(folder)!.length, key: streamFor(seed, `nautilus:${folder}`)() }))
    .sort((a, b) => b.count - a.count || a.key - b.key || (a.folder < b.folder ? -1 : 1));
  const regions: NautilusRegion[] = [];
  const anchors: RegionAnchor[] = [];
  const grey = (r: number): string => toHex(0.58 + 0.36 * ((r * 0.61803398875) % 1));
  groups.forEach((group, g) => {
    const list = members.get(group.folder)!;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const i of list) {
      regionIndex[i] = g;
      cx += positions[i * 3];
      cy += positions[i * 3 + 1];
      cz += positions[i * 3 + 2];
    }
    const k = Math.max(1, list.length);
    const center: Vec3 = [cx / k, cy / k, cz / k + 4];
    regions.push({ folder: group.folder, count: group.count, r0: 0, r1: 0, a0: 0, a1: 0, name: group.folder, center });
    anchors.push({ folder: group.folder, label: group.folder === "" ? "Root" : group.folder, count: group.count, color: grey(g), position: center });
  });
  if (hasCore) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const list = members.get("")!;
    for (const i of list) {
      cx += positions[i * 3];
      cy += positions[i * 3 + 1];
      cz += positions[i * 3 + 2];
    }
    const k = Math.max(1, list.length);
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: "#ffffff", position: [cx / k, cy / k, cz / k + 4] });
  }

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

  return {
    radius: NAUT_RADIUS,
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
    zOpen,
    hub,
    spacing,
    groups: groups.map(({ folder, count }) => ({ folder, count })),
    hasCore,
    chamber,
    age,
    shell: sh,
  };
}

/** The positions of every note (the shell's frame) for an opening h: for picking, projecting, markers and paths. */
export function currentPositions(layout: NautilusLayout, h: number, out: Float32Array = new Float32Array(layout.positions.length)): Float32Array {
  const P = layout.positions;
  const tmp = [0, 0, 0];
  for (let i = 0; i < layout.zOpen.length; i++) {
    placed(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], layout.zOpen[i], h, tmp);
    out[i * 3] = tmp[0];
    out[i * 3 + 1] = tmp[1];
    out[i * 3 + 2] = tmp[2];
  }
  return out;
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

/** Link arcs lift off the surface by this much at most (world units). */
export const LINK_LIFT = 0.8;

export interface LinkSamples {
  /** Per sample: planar x, y, the height on the closed shell, the height inside the opened one, and 1 where there is shell. */
  x: number[];
  y: number[];
  z0: number[];
  z1: number[];
  on: number[];
}

export function nautilusSegments(layout: NautilusLayout, a: number, b: number, share = 1): number {
  const P = layout.positions;
  const d = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1]);
  return clamp(Math.round((3 + d / 4.5) * share), 3, 30);
}

/** The path of a link: a gentle bow across the shell, riding its surface when closed and floating between the chambers when open. */
export function linkSamples(layout: NautilusLayout, a: number, b: number, segments = nautilusSegments(layout, a, b)): LinkSamples {
  const P = layout.positions;
  const ax = P[a * 3];
  const ay = P[a * 3 + 1];
  const bx = P[b * 3];
  const by = P[b * 3 + 1];
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const sign = hash01(a, b) < 0.5 ? -1 : 1;
  const bulge = 0.12 * len * sign;
  const mx = (ax + bx) / 2 - (dy / len) * bulge;
  const my = (ay + by) / 2 + (dx / len) * bulge;
  const out: LinkSamples = { x: [], y: [], z0: [], z1: [], on: [] };
  const za1 = layout.zOpen[a];
  const zb1 = layout.zOpen[b];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const m = 1 - t;
    const x = m * m * ax + 2 * m * t * mx + t * t * bx;
    const y = m * m * ay + 2 * m * t * my + t * t * by;
    const arch = Math.sin(Math.PI * t);
    let z0: number;
    let on = 1;
    if (i === 0) z0 = P[a * 3 + 2];
    else if (i === segments) z0 = P[b * 3 + 2];
    else {
      const top = topHeight(layout.shell, x, y);
      on = top > 0 ? 1 : 0;
      z0 = top + NOTE_LIFT * 0.6 + LINK_LIFT * arch;
    }
    out.x.push(x);
    out.y.push(y);
    out.z0.push(z0);
    out.z1.push(za1 * m + zb1 * t + 1.2 * arch);
    out.on.push(on);
  }
  return out;
}

/** Calls emit once per segment of the link from a to b as it is at opening h (the shell's frame). */
export function eachNautilusSegment(layout: NautilusLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments = nautilusSegments(layout, a, b), h = 0): void {
  const s = linkSamples(layout, a, b, segments);
  let prev = placed(s.x[0], s.y[0], s.z0[0], s.z1[0], h);
  for (let i = 1; i <= segments; i++) {
    const next = placed(s.x[i], s.y[i], s.z0[i], s.z1[i], h);
    emit(prev, next);
    prev = next;
  }
}

const ALPHA = [0.22, 0.12, 0.08]; // within a folder, between folders, to the core

export interface NautilusLinks extends LinkBuffers {
  shown: number;
  /** Per vertex: the height inside the opened shell. */
  z1: Float32Array;
}

/** The links' buffers: vertices are (x, y, z closed) with the open height beside them, so the shader moves them with the shell. */
export function buildNautilusLinks(layout: NautilusLayout, folders: readonly string[]): NautilusLinks {
  const pairs = layout.linkPairs;
  const count = pairs.length / 2;
  const degree = new Int32Array(folders.length);
  for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;
  const keep = thinLinks(pairs, folders, degree);
  let shown = 0;
  for (let k = 0; k < count; k++) shown += keep[k];
  const density = clamp(Math.sqrt(240 / Math.max(1, shown)), 0.2, 1);
  const budget = shown > 6000 ? 0.45 : shown > 2500 ? 0.7 : 1;
  const plan2 = new Int32Array(count);
  let vertices = 0;
  for (let k = 0; k < count; k++) {
    if (!keep[k]) continue;
    plan2[k] = nautilusSegments(layout, pairs[k * 2], pairs[k * 2 + 1], budget);
    vertices += plan2[k] * 2;
  }
  const out: NautilusLinks = { position: new Float32Array(vertices * 3), alpha: new Float32Array(vertices), z1: new Float32Array(vertices), ranges: [], shown };
  let v = 0;
  for (let k = 0; k < count; k++) {
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    const hubFactor = clamp(Math.sqrt(8 / Math.max(degree[a], degree[b], 1)), 0.4, 1);
    const rest = ALPHA[layout.isRoot[a] || layout.isRoot[b] ? 2 : folders[a] === folders[b] ? 0 : 1] * density * hubFactor;
    const start = v;
    if (keep[k]) {
      const segments = plan2[k];
      const s = linkSamples(layout, a, b, segments);
      for (let i = 0; i < segments; i++) {
        for (const j of [i, i + 1]) {
          out.position[v * 3] = s.x[j];
          out.position[v * 3 + 1] = s.y[j];
          out.position[v * 3 + 2] = s.z0[j];
          out.z1[v] = s.z1[j];
          // Where the arc leaves the shell it is not drawn; it also fades toward its middle when long.
          out.alpha[v] = rest * (s.on[j] && s.on[i] && s.on[i + 1] ? 1 : 0);
          v++;
        }
      }
    }
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}

/** Several line sets as one (their indices shifted to follow the points before them). */
export function mergeLines(...sets: LineSet[]): LineSet {
  const out = lineSet();
  for (const s of sets) {
    const base = out.alpha.length;
    for (const v of s.pos) out.pos.push(v);
    for (const v of s.nrm) out.nrm.push(v);
    for (const v of s.alpha) out.alpha.push(v);
    for (const v of s.near) out.near.push(v);
    for (const v of s.key) out.key.push(v);
    for (const i of s.index) out.index.push(base + i);
  }
  return out;
}
