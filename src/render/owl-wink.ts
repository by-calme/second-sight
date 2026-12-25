// The owl's wink: one eye closes in ~180 ms, holds ~250 ms, reopens in ~220 ms; the other stays open.
// Pure timing and state (no browser): the scene feeds it the blink clock `beta` and reads per-eye openness,
// the head's roll and the squeeze of the facial disc. A wink never overlaps a blink.

export const WINK_CLOSE = 0.18;
export const WINK_HOLD = 0.25;
export const WINK_OPEN = 0.22;
export const WINK_TOTAL = WINK_CLOSE + WINK_HOLD + WINK_OPEN;
/** Head roll toward the winking side at the wink's peak (radians, ~2.6 degrees). */
export const WINK_TILT = 0.045;
/** The disc's lines squeeze toward the winking eye by this fraction at the peak. */
export const WINK_SQUEEZE = 0.12;
/** Automatic winks come every 25-40 s of blink time (Full; Calm runs the clock at half speed). */
export const AUTO_MIN = 25;
export const AUTO_MAX = 40;
/** A hover wink waits at most this long for a blink to clear before it is dropped. */
const PENDING_S = 1.5;
/** A blink lasts about this long (owl.ts BLINK_MS), plus a little air. */
const BLINK_SPAN = 0.3;

const ease = (u: number): number => {
  const t = Math.min(1, Math.max(0, u));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

/** How closed the winking eye is (0 open, 1 shut) t seconds after the wink began. */
export function winkAmount(t: number): number {
  if (t <= 0 || t >= WINK_TOTAL) return 0;
  if (t < WINK_CLOSE) return Math.min(1, ease(t / WINK_CLOSE));
  if (t < WINK_CLOSE + WINK_HOLD) return 1;
  return Math.max(0, 1 - ease((t - WINK_CLOSE - WINK_HOLD) / WINK_OPEN));
}

function mulberry(seed: number): () => number {
  let t = (seed ^ 0x57494e4b) >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WinkState {
  /** -1: the left eye (EYES[0]); 1: the right (EYES[1]); 0 when none. */
  side: -1 | 0 | 1;
  /** 0..1, how shut the winking eye is. */
  amount: number;
}

export interface Winker {
  /** Ask for a wink (a hover); it starts as soon as no blink is near. */
  request(beta: number): void;
  /** Advance to blink time beta; `blinks` are the scheduled blink starts. `auto` allows the self-timed winks. */
  update(beta: number, blinks: readonly number[], auto: boolean): WinkState;
  /** Debug: hold a wink at t seconds into it, on a side. */
  force(beta: number, t: number, side?: -1 | 1): WinkState;
  readonly state: WinkState;
}

const blinkNear = (blinks: readonly number[], from: number, to: number): boolean => {
  for (const s of blinks) {
    if (s > to) break;
    if (s + BLINK_SPAN >= from) return true;
  }
  return false;
};

export function createWinker(seed: number): Winker {
  const rnd = mulberry(seed);
  let nextSide: -1 | 1 = rnd() < 0.5 ? -1 : 1;
  let auto = 0;
  let last = -Infinity;
  let start = -Infinity;
  let side: -1 | 1 = nextSide;
  let pending = -Infinity; // beta the request was made at
  const interval = (): number => AUTO_MIN + (AUTO_MAX - AUTO_MIN) * rnd();
  auto = interval();
  const state: WinkState = { side: 0, amount: 0 };
  const read = (beta: number): WinkState => {
    const t = beta - start;
    const amount = winkAmount(t);
    state.amount = amount;
    state.side = amount > 0 || (t >= 0 && t < WINK_TOTAL) ? side : 0;
    return state;
  };
  const begin = (beta: number): void => {
    start = beta;
    side = nextSide;
    nextSide = side === -1 ? 1 : -1;
    pending = -Infinity;
  };
  return {
    request(beta) {
      pending = beta;
    },
    update(beta, blinks, allowAuto) {
      if (beta < last - 1e-6) {
        // The clock restarted (motion went Off and on): rest, and time the next self-wink afresh.
        start = -Infinity;
        pending = -Infinity;
        auto = beta + interval();
      }
      last = beta;
      const running = beta - start < WINK_TOTAL;
      if (!running) {
        if (pending > -Infinity && beta - pending > PENDING_S) pending = -Infinity;
        const want = pending > -Infinity || (allowAuto && beta >= auto);
        if (want && !blinkNear(blinks, beta - 0.001, beta + WINK_TOTAL)) {
          if (!(pending > -Infinity)) auto = beta + interval();
          else if (allowAuto && beta >= auto) auto = beta + interval();
          begin(beta);
        } else if (allowAuto && beta >= auto + PENDING_S) auto = beta + interval();
      }
      return read(beta);
    },
    force(beta, t, forced) {
      last = beta;
      start = beta - t;
      if (forced) side = forced;
      return read(beta);
    },
    state,
  };
}
