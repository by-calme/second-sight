// The Beryl design's shine: what happens while the pointer rests on the stone. A light sweep travels diagonally
// across the facets (about 1.2 s), then three to five sparkle stars flash on facet corners; the whole thing repeats
// gently every 2.5 s while hovered, and fades out when the pointer leaves. A pure state machine (no three.js, no DOM,
// no clock of its own): the scene feeds it the elapsed time and whether the pointer is over the stone.
// @ts-ignore TS5097
import { mulberry32 } from "./seed.ts";

export const SHINE = {
  sweepMs: 1200,
  periodMs: 2500,
  /** Sparkles begin this far through the sweep, one after another. */
  sparkAt: 0.55,
  sparkGapMs: 80,
  sparkMs: 720,
  /** The pointer's presence eases in and out. */
  enterMs: 110,
  leaveMs: 240,
  slots: 5,
  /** The sweep runs from -SPAN to +SPAN along the diagonal (in stone radii), and is this wide. */
  span: 1.45,
  width: 0.24,
  /** Off: the still frame's one sparkle, this far through its life. */
  stillLife: 0.3,
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Where the sweep's centre is along the diagonal, for progress p in 0..1 (eased in and out a little). */
export const sweepPosition = (p: number): number => {
  const q = clamp01(p);
  const eased = q * q * (3 - 2 * q) * 0.35 + q * 0.65;
  return -SHINE.span + 2 * SHINE.span * eased;
};
/** The sweep's strength through its run: it rises and falls at the ends, so it never pops. */
export const sweepEnvelope = (p: number): number => (p < 0 || p > 1 ? 0 : smooth(0, 0.14, p) * (1 - smooth(0.86, 1, p)));

/** A sparkle's size (0..1 of its full spread) and brightness for a life t in 0..1: it scales up fast and fades. */
export const sparkSize = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
export const sparkAlpha = (t: number): number => (t < 0 || t > 1 ? 0 : smooth(0, 0.07, t) * (1 - clamp01(t)) ** 1.5);

export interface SparkPlan {
  /** 3 to 5. */
  count: number;
  /** 4 or 6 points. */
  kind: (4 | 6)[];
  /** A turn of the star (radians). */
  rot: number[];
  /** 0..1: which of the visible corners (the scene picks). */
  pick: number[];
  /** Milliseconds after the sweep's start. */
  delay: number[];
}

/** The nth shine's sparkles: deterministic from the vault's seed and n. */
export function sparkPlan(seed: number, n: number): SparkPlan {
  const rnd = mulberry32((seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0);
  const count = 3 + Math.floor(rnd() * 3);
  const plan: SparkPlan = { count, kind: [], rot: [], pick: [], delay: [] };
  for (let i = 0; i < count; i++) {
    plan.kind.push(rnd() < 0.5 ? 4 : 6);
    plan.rot.push((rnd() - 0.5) * 0.5);
    plan.pick.push(rnd());
    plan.delay.push(SHINE.sweepMs * SHINE.sparkAt + i * SHINE.sparkGapMs + rnd() * 50);
  }
  return plan;
}

export interface Spark {
  /** Life 0..1, or -1 when the slot is empty or not started yet. */
  t: number;
  kind: 4 | 6;
  rot: number;
  pick: number;
  /** Changes whenever the slot starts a new sparkle (the scene chooses a corner then). */
  id: number;
}

export interface ShineState {
  /** The pointer's presence, eased 0..1. */
  hover: number;
  /** The sweep's progress 0..1, or -1 when none is running. */
  sweep: number;
  /** Strength the shader uses: envelope times presence. */
  strength: number;
  /** Sweep position along the diagonal. */
  position: number;
  sparks: Spark[];
  /** How many shines have begun. */
  events: number;
}

export interface Shine {
  readonly state: ShineState;
  /**
   * Advance by dt milliseconds of motion time. `open`: the pointer is over the stone (after the latch).
   * `running` false (motion off): no animation, the end state at once.
   */
  step(dt: number, open: boolean, running: boolean): void;
  /** Debug: freeze a moment. sweep and spark life are 0..1 (or -1 for none). */
  pose(sweep: number, sparkLife: number, hover?: number): void;
  reset(): void;
}

export function createShine(seed: number): Shine {
  const state: ShineState = { hover: 0, sweep: -1, strength: 0, position: -SHINE.span, sparks: [], events: 0 };
  const empty = (): Spark[] => Array.from({ length: SHINE.slots }, () => ({ t: -1, kind: 4 as const, rot: 0, pick: 0, id: 0 }));
  state.sparks = empty();
  let clock = 0; // ms since the current shine began
  let cycle = -1; // ms since the last one began; -1 when not hovered
  let plan: SparkPlan | null = null;
  let begun: boolean[] = [];
  let was = false;
  let nextId = 1;
  let posed = false;

  function begin(): void {
    plan = sparkPlan(seed, state.events++);
    begun = plan.delay.map(() => false);
    clock = 0;
    state.sweep = 0;
  }

  const planEnd = (p: SparkPlan): number => Math.max(SHINE.sweepMs, ...p.delay) + SHINE.sparkMs;

  function finish(): void {
    state.strength = state.sweep < 0 ? 0 : sweepEnvelope(state.sweep) * state.hover;
    state.position = sweepPosition(Math.max(0, state.sweep));
  }

  return {
    state,
    step(dt, open, running) {
      if (posed) return;
      if (!running) {
        // Still: the end state at once. One sparkle, caught at its fullest; no sweep.
        state.hover = open ? 1 : 0;
        state.sweep = -1;
        state.sparks = empty();
        if (open) state.sparks[0] = { t: SHINE.stillLife, kind: 4, rot: 0.12, pick: 0.37, id: 1 };
        was = open;
        cycle = -1;
        plan = null;
        finish();
        return;
      }
      const ms = Math.max(0, Math.min(dt, 100));
      const target = open ? 1 : 0;
      const tau = open ? SHINE.enterMs : SHINE.leaveMs;
      state.hover += (target - state.hover) * (1 - Math.exp(-ms / tau));
      if (Math.abs(target - state.hover) < 1e-3) state.hover = target;
      if (open && !was) {
        begin();
        cycle = 0;
      } else if (open) {
        cycle += ms;
        if (cycle >= SHINE.periodMs) {
          cycle -= SHINE.periodMs;
          begin();
        }
      } else {
        cycle = -1;
      }
      was = open;
      if (plan) {
        clock += ms;
        state.sweep = clock <= SHINE.sweepMs ? clock / SHINE.sweepMs : -1;
        for (let i = 0; i < plan.count && i < SHINE.slots; i++) {
          const slot = state.sparks[i];
          const t = (clock - plan.delay[i]) / SHINE.sparkMs;
          if (t < 0 || t > 1 || (!begun[i] && !open)) {
            // Not started, over, or never to start (the pointer left first).
            slot.t = -1;
            continue;
          }
          if (!begun[i]) {
            begun[i] = true;
            slot.kind = plan.kind[i];
            slot.rot = plan.rot[i];
            slot.pick = plan.pick[i];
            slot.id = nextId++;
          }
          slot.t = t;
        }
        // Over once every sparkle has run its life, or once the pointer has left and the light has faded.
        if (clock > planEnd(plan) || (!open && state.hover < 0.003)) {
          plan = null;
          state.sweep = -1;
          for (const s of state.sparks) s.t = -1;
        }
      }
      finish();
    },
    pose(sweep, sparkLife, hover = 1) {
      posed = true;
      state.hover = hover;
      state.sweep = sweep;
      state.sparks = empty();
      if (sparkLife >= 0) {
        const p = sparkPlan(seed, 0);
        for (let i = 0; i < p.count; i++) state.sparks[i] = { t: sparkLife, kind: p.kind[i], rot: p.rot[i], pick: p.pick[i], id: nextId++ };
      }
      finish();
    },
    reset() {
      posed = false;
      state.hover = 0;
      state.sweep = -1;
      state.sparks = empty();
      state.strength = 0;
      cycle = -1;
      was = false;
      plan = null;
      clock = 0;
      finish();
    },
  };
}
