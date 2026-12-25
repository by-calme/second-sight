// The owl's wink: timing, side alternation, no overlap with blinks, deterministic auto schedule.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AUTO_MAX, AUTO_MIN, createWinker, winkAmount, WINK_CLOSE, WINK_HOLD, WINK_OPEN, WINK_TOTAL } from "../src/render/owl-wink.ts";

const run = (seed: number, blinks: number[], until: number, request: number[] = []) => {
  const w = createWinker(seed);
  const starts: { t: number; side: number }[] = [];
  let prev = 0;
  const log: number[] = [];
  for (let t = 0; t <= until; t += 0.01) {
    if (request.some((r) => Math.abs(r - t) < 0.005)) w.request(t);
    const s = w.update(t, blinks, true);
    if (s.amount > 0 && prev === 0) starts.push({ t, side: s.side });
    prev = s.amount;
    log.push(s.amount);
  }
  return { starts, log };
};

describe("owl wink", () => {
  test("timing: ~180 ms close, ~250 ms hold, ~220 ms open, finite and in 0..1", () => {
    assert.equal(winkAmount(0), 0);
    assert.equal(winkAmount(WINK_TOTAL), 0);
    assert.equal(winkAmount(WINK_CLOSE), 1);
    assert.equal(winkAmount(WINK_CLOSE + WINK_HOLD / 2), 1);
    assert.ok(Math.abs(WINK_TOTAL - 0.65) < 1e-9);
    let prev = 0;
    for (let t = 0; t <= WINK_CLOSE; t += 0.002) {
      const a = winkAmount(t);
      assert.ok(Number.isFinite(a) && a >= prev - 1e-12);
      prev = a;
    }
    prev = 1;
    for (let t = WINK_CLOSE + WINK_HOLD; t <= WINK_TOTAL; t += 0.002) {
      const a = winkAmount(t);
      assert.ok(a <= prev + 1e-12 && a >= 0);
      prev = a;
    }
    assert.ok(WINK_OPEN > WINK_CLOSE);
  });

  test("auto winks come every 25-40 s, alternate sides, and are deterministic", () => {
    const a = run(7, [], 200);
    const b = run(7, [], 200);
    assert.deepEqual(a.starts, b.starts);
    assert.ok(a.starts.length >= 4);
    assert.ok(a.starts[0].t >= AUTO_MIN - 0.02 && a.starts[0].t <= AUTO_MAX + 0.02);
    for (let i = 1; i < a.starts.length; i++) {
      const gap = a.starts[i].t - a.starts[i - 1].t;
      assert.ok(gap >= AUTO_MIN - 0.02 && gap <= AUTO_MAX + WINK_TOTAL + 0.02, `gap ${gap}`);
      assert.notEqual(a.starts[i].side, a.starts[i - 1].side);
    }
    for (const v of a.log) assert.ok(v >= 0 && v <= 1);
  });

  test("a wink never overlaps a blink, and a hover wink waits for one to clear", () => {
    const blinks: number[] = [];
    for (let s = 1; s < 59; s += 6.5) blinks.push(s);
    const req = [1.1, 7.7, 14.3, 20.9, 27.5];
    const { log } = run(3, blinks, 60, req);
    const winkAt = (t: number): number => log[Math.round(t / 0.01)];
    for (const s of blinks) for (let t = s; t < s + 0.25; t += 0.01) assert.equal(winkAt(t), 0, `wink during blink at ${s}`);
    assert.ok(log.some((v) => v > 0));
  });

  test("a hover requests one wink, on alternating eyes; the clock restarting resets it", () => {
    const w = createWinker(1);
    w.request(10);
    const first = { ...w.update(10.01, [], false) };
    assert.ok(first.side !== 0);
    for (let t = 10.02; t < 10.7; t += 0.02) w.update(t, [], false);
    assert.equal(w.update(10.8, [], false).amount, 0);
    w.request(11);
    const second = w.update(11.01, [], false);
    assert.equal(second.side, -first.side);
    assert.equal(w.update(0.5, [], false).amount, 0);
  });
});
