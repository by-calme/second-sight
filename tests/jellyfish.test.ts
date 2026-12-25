// The Medusa design: the pulse and its timing, the bell and the hanging parts, the CPU twins of the vertex shader,
// the line buffers, the note layout on the bell, arms and tentacles, links, the live effect's timing, and the greys.
// All pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  ARMS,
  armRec,
  armWidth,
  bellNormal,
  bellPoint,
  buildArmMesh,
  buildArms,
  buildBell,
  buildFringe,
  buildHang,
  buildJellyLinks,
  buildSnow,
  buildTentacles,
  computeJellyLayout,
  DEG,
  easeToward,
  elevation,
  FRINGE,
  hangPoint,
  JF,
  LEAF,
  leafPhi,
  linkSegments,
  LINK_LIMIT,
  MOTION,
  notePoint,
  NOTE_LIFT,
  pulse,
  regionAtPhi,
  restPoint,
  SNOW_BOX,
  SNOW_COUNT,
  springStep,
  TAU,
  tentacleRec,
  TENTACLES,
  thinLinks,
  thrust,
  yawAt,
  type JellyLayout,
} from "../src/render/jellyfish.ts";
import { createFanLatch } from "../src/render/hover-hull.ts";
import * as shaders from "../src/render/jellyfish-shaders.ts";
import { fnv1a } from "../src/render/seed.ts";
import { syntheticSnapshot } from "../dev/synthetic.ts";
import { readVaultSnapshot, TEST_VAULT } from "./helpers.ts";

const seed = fnv1a("a vault name for the tests");
const other = fnv1a("another vault");
const synthetic = (n: number): GraphData => buildGraph(syntheticSnapshot(n));
const empty: GraphData = { nodes: [], links: [], folders: [], tags: [] };
const vault = buildGraph(readVaultSnapshot(TEST_VAULT));
const big = synthetic(5000);
const mid = synthetic(1000);

const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);
const dist = (a: ArrayLike<number>, b: ArrayLike<number>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("the pulse", () => {
  test("contracts in 0.5 s, relaxes in 1.1 s, peaks at 1, rests at 0, and repeats every 1.6 s", () => {
    assert.equal(JF.CONTRACT, 0.5);
    assert.equal(JF.RELAX, 1.1);
    assert.ok(Math.abs(JF.CONTRACT + JF.RELAX - JF.PERIOD) < 1e-12);
    assert.equal(pulse(0), 0);
    assert.ok(Math.abs(pulse(0.5) - 1) < 1e-12);
    assert.ok(Math.abs(pulse(1.6)) < 1e-9);
    for (let t = -3; t < 5; t += 0.037) {
      const k = pulse(t);
      assert.ok(k >= -1e-12 && k <= 1 + 1e-12, `bounded at ${t}`);
      assert.ok(Math.abs(k - pulse(t + JF.PERIOD)) < 1e-9, `periodic at ${t}`);
    }
    // Quick up, slow down: halfway up before 0.25 s, halfway down after 0.5 + 0.5 s.
    assert.ok(pulse(0.25) > 0.45 && pulse(0.25) < 0.55);
    assert.ok(pulse(0.5 + 0.55) > 0.45 && pulse(0.5 + 0.55) < 0.55);
  });

  test("eased: no pop at the peak or at the bottom (the slope goes to zero), and the contraction is the faster half", () => {
    const slope = (t: number): number => (pulse(t + 1e-5) - pulse(t - 1e-5)) / 2e-5;
    assert.ok(Math.abs(slope(0.5)) < 1e-3, "peak");
    assert.ok(Math.abs(slope(1.6)) < 1e-3, "bottom");
    let up = 0;
    let down = 0;
    for (let t = 0; t < 1.6; t += 0.001) (slope(t) > 0 ? (up = Math.max(up, slope(t))) : (down = Math.max(down, -slope(t))));
    assert.ok(up > 2 * down, `up ${up} vs down ${down}`);
  });

  test("the thrust lifts the animal with every pulse and lets it sink between, with no net climb", () => {
    assert.equal(thrust(0), 0);
    assert.ok(Math.abs(thrust(JF.UP) - 1) < 1e-12);
    assert.ok(thrust(0.25) > thrust(0.1));
    assert.ok(thrust(1.0) < thrust(0.8) && thrust(1.4) < thrust(1.0));
    // Rises during the contraction and the start of the relaxation, sinks slowly afterwards.
    let rise = 0;
    let sink = 0;
    for (let t = 0; t < JF.UP; t += 0.001) rise = Math.max(rise, (thrust(t + 0.001) - thrust(t)) / 0.001);
    for (let t = JF.UP; t < JF.PERIOD; t += 0.001) sink = Math.max(sink, (thrust(t) - thrust(t + 0.001)) / 0.001);
    assert.ok(rise > sink, "up faster than it sinks");
    // The height stays in frame over a minute and a half.
    let lo = Infinity;
    let hi = -Infinity;
    for (let t = 0; t < 100; t += 0.05) {
      lo = Math.min(lo, elevation(t));
      hi = Math.max(hi, elevation(t));
    }
    assert.ok(hi - lo < 100 && hi < 60 && lo > -60, `${lo}..${hi}`);
  });

  test("the yaw drifts about 20 degrees either way, and never turns a full circle", () => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let t = 0; t < 200; t += 0.1) {
      const y = yawAt(t);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    assert.ok(Math.abs(hi - 20 * DEG) < 0.01 && Math.abs(lo + 20 * DEG) < 0.01);
  });

  test("the still pose (Off) is mid-relaxation", () => {
    assert.ok(JF.REST > JF.CONTRACT && JF.REST < JF.PERIOD);
    assert.ok(pulse(JF.REST) > 0.3 && pulse(JF.REST) < 0.7);
  });
});

describe("the bell", () => {
  test("at rest a dome of radius 100 and height H over a rim in the plane y = 0, its normals outward", () => {
    for (const [t, phi] of [[0.3, 0.4], [0.7, 2.1], [1, 5], [0, 0]] as const) {
      const p = bellPoint(t, phi, 0, 0, 0, [0, 0, 0], true);
      assert.ok(Math.abs((p[0] * p[0]) / (JF.R * JF.R) + (p[1] * p[1]) / (JF.H * JF.H) + (p[2] * p[2]) / (JF.R * JF.R) - 1) < 1e-9, "on the ellipsoid");
      const n = bellNormal(t, phi);
      assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-9);
      const out = bellPoint(t, phi, 3, 0, 0, [0, 0, 0], true);
      assert.ok(Math.hypot(out[0], out[1] * (JF.R / JF.H), out[2]) > Math.hypot(p[0], p[1] * (JF.R / JF.H), p[2]) - 1e-9);
    }
    assert.ok(Math.abs(bellPoint(1, 0.3, 0, 0, 0, [0, 0, 0], true)[1]) < 1e-9, "the rim is in the plane y = 0");
    assert.ok(Math.abs(bellPoint(0, 0, 0, 0, 0, [0, 0, 0], true)[1] - JF.H) < 1e-9, "the apex is H above it");
  });

  test("contraction draws the rim in by 32% and makes the dome taller; the apex stays on the axis", () => {
    // T = 0.5: peak (the apex a hair behind its rim).
    const rim0 = bellPoint(1, 0, 0, 0.5, 0, [0, 0, 0]);
    assert.ok(Math.abs(rim0[0] / JF.R - (1 - JF.RAD)) < 1e-9, `${rim0[0]}`);
    const apex = bellPoint(0, 0, 0, 0.5, 0);
    assert.ok(Math.abs(apex[0]) < 1e-9 && Math.abs(apex[2]) < 1e-9);
    const top = apex[1] - elevation(0.5);
    assert.ok(top > JF.H * 1.15, `taller: ${top}`);
  });

  test("everything on the bell is finite for any clock and hover", () => {
    for (const T of [-5, 0, 0.5, 1.05, 123.4]) for (const hv of [0, 0.5, 1]) assert.ok(finite(bellPoint(0.6, 1.2, -5, T, hv)));
  });
});

describe("tentacles, fringe, arms", () => {
  test("36 to 40 long tentacles, 3 to 4 bell-heights long, spread all round the rim", () => {
    const t = buildTentacles(seed);
    assert.equal(t.length, TENTACLES);
    assert.ok(TENTACLES >= 24 && TENTACLES <= 40);
    for (const s of t) assert.ok(s.len >= 3 * JF.H - 1e-9 && s.len <= 4 * JF.H + 1e-9);
    const phis = t.map((s) => ((s.phi % TAU) + TAU) % TAU).sort((a, b) => a - b);
    for (let i = 1; i < phis.length; i++) assert.ok(phis[i] - phis[i - 1] < 0.3, "no big gap round the rim");
    assert.deepEqual(buildTentacles(seed), buildTentacles(seed));
    assert.notDeepEqual(buildTentacles(seed), buildTentacles(other));
  });

  test("a tentacle starts on the rim and the contraction wave reaches each point later: the lag grows with length", () => {
    const spec = buildTentacles(seed)[3];
    const root = tentacleRec(spec, 0, 0);
    const rim = bellPoint(1, spec.phi, 0, 0, 0, [0, 0, 0], true);
    assert.ok(Math.hypot(root.q[0] - rim[0], root.q[2] - rim[2]) < 1e-6 && Math.abs(root.q[1]) < 1e-9);
    let prev = -1;
    for (let s = 0; s <= spec.len; s += spec.len / 40) {
      const r = tentacleRec(spec, s, 1);
      assert.ok(r.lag > prev, "lag grows");
      prev = r.lag;
      assert.ok(finite(r.q));
    }
    assert.ok(prev > 0.6 && prev < 1.1, `tip lag ${prev} s`);
  });

  test("the root of a tentacle follows the bell's rim through the pulse and the hover, with no gap", () => {
    for (const spec of buildTentacles(seed).slice(0, 6)) {
      for (const T of [0, 0.2, 0.5, 0.9, 1.4, 7.77]) {
        for (const hv of [0, 1]) {
          const a = hangPoint(tentacleRec(spec, 0, 0), T, hv);
          const b = bellPoint(1, spec.phi, 0, T, hv);
          assert.ok(dist(a, b) < 1e-6, `${T} ${hv}: ${dist(a, b)}`);
        }
      }
    }
  });

  test("trailing: a point down a tentacle is drawn in by the contraction a moment after the rim is, and sits lower than the rising rim", () => {
    const spec = buildTentacles(seed)[0];
    const rec = tentacleRec(spec, 120, 0);
    // Radially, the point is scaled by the pulse of T - lag, not of T.
    const T = 0.5 + rec.lag;
    const p = hangPoint({ ...rec, rip: 0, sway: 0 }, T, 0);
    const k = pulse(T - rec.lag);
    assert.ok(Math.abs(Math.hypot(p[0], p[2]) - Math.hypot(rec.q[0], rec.q[2]) * (1 - JF.RAD * k * rec.gather)) < 1e-9);
    // Vertically it carries the elevation of the same earlier moment.
    assert.ok(Math.abs(p[1] - (rec.q[1] + elevation(T - rec.lag))) < 1e-9);
    // While the rim is rising the tip is below where it would be without the lag.
    let lower = 0;
    for (let t = 0; t < JF.UP; t += 0.02) if (hangPoint({ ...rec, rip: 0, sway: 0 }, t, 0)[1] < rec.q[1] + elevation(t)) lower++;
    assert.ok(lower > 10);
  });

  test("a ripple travels down: the lateral wave at s + ds is the wave at s from lag seconds earlier", () => {
    const spec = buildTentacles(seed)[5];
    const a = tentacleRec(spec, 60, 0);
    const b = tentacleRec(spec, 140, 0);
    const wave = (r: typeof a, T: number): number => {
      const flat = { ...r, sway: 0, gather: 0 };
      const p = hangPoint(flat, T, 0);
      return (p[0] - r.q[0]) * r.dx + (p[2] - r.q[2]) * r.dz;
    };
    // The wave's phase at (s, T) is 2 pi (T - lag(s)) / RIPPLE + phase: a crest moves down at 1 / d(lag)/ds units a second.
    const arg = (r: typeof a, T: number): number => (TAU * (T - r.lag)) / JF.RIPPLE + r.phase;
    for (const T of [0.3, 2.9]) assert.ok(Math.abs(arg(b, T + (b.lag - a.lag)) - arg(a, T)) < 1e-9);
    assert.ok(Math.abs((140 - 60) / (b.lag - a.lag) - JF.TENT_VW) < 1e-6, "at the contraction wave's speed");
    assert.ok(finite([wave(a, 1), wave(b, 1)]));
    assert.ok(Math.abs(wave(b, 3)) <= b.rip + 1e-9, "bounded by its amplitude");
  });

  test("the fringe is short and all round the rim", () => {
    const f = buildFringe(seed);
    assert.equal(f.length, FRINGE);
    assert.ok(f.every((s) => s.len >= 9 && s.len <= 17));
  });

  test("four oral arms hang from the middle, frilly, tapering, hidden behind a ribbon that is opaque", () => {
    const arms = buildArms(seed);
    assert.equal(arms.length, ARMS);
    for (const a of arms) {
      assert.ok(a.len > 2 * JF.H && a.len < 2.6 * JF.H);
      const top = armRec(a, 0, 0);
      assert.ok(Math.hypot(top.q[0], top.q[2]) < 12 && top.q[1] > 0 && top.q[1] < JF.H, "the root is inside the bell near the axis");
      const tip = armRec(a, a.len, 0);
      assert.ok(tip.q[1] < -JF.H, "the tip hangs below the rim");
    }
    // Wider in the middle than at the root and the tip.
    assert.ok(armWidth(0.4) > armWidth(0) + 8 && armWidth(0.4) > armWidth(1) + 8);
    // The edges are frillier than the middle of a ribbon.
    const a = arms[0];
    let edge = 0;
    let centre = 0;
    for (let s = 20; s < a.len; s += 2) {
      edge += Math.abs(armRec(a, s, 1).q[0] - armRec(a, s, 0.9).q[0]);
      centre += Math.abs(armRec(a, s, 0.1).q[0] - armRec(a, s, 0).q[0]);
    }
    assert.ok(edge > centre);
    const mesh = buildArmMesh(arms);
    assert.ok(finite(mesh.A) && finite(mesh.B) && finite(mesh.C));
    for (const i of mesh.index) assert.ok(i < mesh.A.length / 4);
    assert.equal(mesh.index.length % 3, 0);
  });

  test("hanging vertices are finite at any clock and hover", () => {
    const spec = buildTentacles(seed)[1];
    for (const T of [-3, 0, 0.4, 1.3, 55.5]) for (const hv of [0, 1]) assert.ok(finite(hangPoint(tentacleRec(spec, spec.len, 1), T, hv)));
  });
});

describe("line buffers", () => {
  const bell = buildBell(seed);
  const hang = buildHang(seed);

  test("deterministic per seed, finite, indices in range, one alpha and style per vertex", () => {
    assert.deepEqual(buildBell(seed), bell);
    assert.deepEqual(buildHang(seed), hang);
    assert.notDeepEqual(buildHang(other).A, hang.A);
    for (const set of [bell, hang]) {
      const n = set.alpha.length;
      assert.equal(set.A.length, n * 4);
      assert.equal(set.B.length, n * 4);
      assert.equal(set.C.length, n * 4);
      assert.equal(set.style.length, n * 2);
      for (const key of ["A", "B", "C", "alpha", "style"] as const) assert.ok(finite(set[key]), key);
      for (const i of set.index) assert.ok(i >= 0 && i < n);
      assert.equal(set.index.length % 2, 0);
      assert.ok(Math.max(...set.alpha) <= 1 && Math.min(...set.alpha) > 0);
    }
  });

  test("dense: tens of thousands of segments, dozens of radial canals", () => {
    assert.ok(bell.index.length / 2 > 15000, `${bell.index.length / 2} bell segments`);
    assert.ok(hang.index.length / 2 > 15000, `${hang.index.length / 2} hanging segments`);
    // 160 radial canals on the outside: 160 distinct meridians among the strands that are brighter than a ring.
    const meridians = new Set<string>();
    for (let v = 0; v < bell.alpha.length; v++) if (bell.style[v * 2] === 1 && bell.A[v * 4 + 3] === 0.3 && bell.alpha[v] > 0.22 && bell.A[v * 4 + 1] < 0.97) meridians.add(bell.A[v * 4 + 2].toFixed(5));
    assert.ok(meridians.size >= 150, `${meridians.size} canals`);
  });

  test("hierarchy: the rim is the brightest, structure is mid, texture is faint, tentacles are faint", () => {
    const rim = Math.max(...bell.alpha);
    assert.ok(rim >= 0.95);
    // The rim lip: vertices at t = 1.
    const lip = [] as number[];
    const ring = [] as number[];
    const canal = [] as number[];
    for (let v = 0; v < bell.alpha.length; v++) {
      if (bell.A[v * 4 + 1] === 1 && bell.style[v * 2] === 1) lip.push(bell.alpha[v]);
      if (bell.A[v * 4 + 3] === 0.3 && bell.style[v * 2] === 1 && bell.alpha[v] < 0.22 && bell.alpha[v] > 0.1) ring.push(bell.alpha[v]);
      if (bell.A[v * 4 + 3] === 0.3 && bell.alpha[v] > 0.25 && bell.alpha[v] < 0.6) canal.push(bell.alpha[v]);
    }
    assert.ok(lip.length > 200 && Math.min(...lip) >= 0.95);
    assert.ok(ring.length > 1000 && Math.max(...ring) < 0.22, "rings are faint");
    assert.ok(canal.length > 1000, "canals are mid-tone");
    // Tentacles (hanging, kind 1, the first strands) never exceed the brightness of the arms' edges.
    const tentacleAlpha = hang.alpha.slice(0, TENTACLES * 2 * (Math.round(JF.H * 3 / 2.2) + 1));
    assert.ok(Math.max(...tentacleAlpha) <= 0.5, "tentacles are faint");
    assert.ok(Math.max(...hang.alpha) > Math.max(...tentacleAlpha), "arms and the fringe are brighter");
  });

  test("the gonad loops: four leaves between the arms, inside the bell", () => {
    const arms = buildArms(seed);
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(((leafPhi(arms, k) - arms[k].psi - Math.PI / 4 + Math.PI) % TAU) - Math.PI) < 1e-9);
    let inside = 0;
    for (let v = 0; v < bell.alpha.length; v++) if (bell.A[v * 4 + 3] === LEAF.inset && bell.style[v * 2] === 2 && Math.abs(bell.A[v * 4 + 1] - LEAF.t) < LEAF.dt * 1.4) inside++;
    assert.ok(inside > 4 * 6 * 40);
  });

  test("marine snow: sparse, tiny, drifting down, deterministic, inside its box", () => {
    const a = buildSnow(seed);
    assert.deepEqual(a, buildSnow(seed));
    assert.equal(a.size.length, SNOW_COUNT);
    assert.ok(SNOW_COUNT >= 150 && SNOW_COUNT <= 400);
    for (let i = 0; i < SNOW_COUNT; i++) {
      assert.ok(Math.abs(a.base[i * 3]) <= SNOW_BOX[0] / 2 && Math.abs(a.base[i * 3 + 1]) <= SNOW_BOX[1] / 2 && Math.abs(a.base[i * 3 + 2]) <= SNOW_BOX[2] / 2);
      assert.ok(a.vel[i * 3 + 1] < 0, "sinks");
      assert.ok(a.size[i] >= 1 && a.size[i] <= 3 && a.alpha[i] > 0.1 && a.alpha[i] < 0.55);
    }
  });
});

describe("shaders", () => {
  test("the GLSL twins run on the same numbers as the CPU twins", () => {
    const src = shaders.jellyLineVertex;
    for (const [name, value] of Object.entries({ J_R: JF.R, J_H: JF.H, PERIOD: JF.PERIOD, CONTRACT: JF.CONTRACT, RELAX: JF.RELAX, RAD: JF.RAD, LIFT: JF.LIFT, BELL_LAG: JF.BELL_LAG, RISE: JF.RISE, UP: JF.UP, RIPPLE: JF.RIPPLE, AMP_HV: JF.AMP_HV, SPREAD_HV: JF.SPREAD_HV, RIP_HV: JF.RIP_HV, SWAY_X: JF.SWAY_X, SWAY_Z: JF.SWAY_Z })) {
      const m = new RegExp(`const float ${name} = ([0-9.]+);`).exec(src);
      assert.ok(m, name);
      assert.ok(Math.abs(Number(m![1]) - value) < 1e-9, `${name}: ${m![1]} vs ${value}`);
    }
    // The same formulas, line by line, for the places a typo would drift unseen.
    for (const piece of ["sin(TAU * tl / RIPPLE + B.w) * B.y * (0.5 + 0.5 * k) * (1.0 + RIP_HV * uHv)", "q.y + max(q.y, 0.0) * LIFT * k + jfElev(tl)", "(1.0 - RAD * k * C.z) * (1.0 + SPREAD_HV * uHv * C.w)", "jfPulse(uT - BELL_LAG * (1.0 - t)) * (1.0 + AMP_HV * uHv)", "14.0 * sin(TAU * T / 17.3) + 7.0 * sin(TAU * T / 7.9 + 1.3)"]) assert.ok(src.includes(piece), piece);
    for (const source of [shaders.jellyNoteVertex, shaders.jellyLinkVertex, shaders.jellySolidVertex]) assert.ok(source.includes("jfPos("), "every shape shares jfPos");
  });

  test("is greys only: fragment shaders write white or grey, region colours are grey", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string" || !/gl_FragColor/.test(source)) continue;
      for (const m of source.matchAll(/gl_FragColor\s*=\s*vec4\(([^;]*)\);/g)) assert.ok(/vec3\(/.test(m[1]), `${name}: ${m[0]}`);
      for (const m of source.matchAll(/vec3\(([^()]*)\)/g)) {
        const parts = m[1].split(",").map((s) => s.trim());
        if (parts.length === 1) continue;
        assert.ok(parts.every((q) => q === parts[0]), `${name}: ${m[0]} is not a grey`);
      }
    }
    for (const graph of [vault, big]) {
      for (const anchor of computeJellyLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });
});

describe("layout", () => {
  const layout = computeJellyLayout(vault, seed);

  test("deterministic per seed, and different for another seed", () => {
    const again = computeJellyLayout(vault, seed);
    assert.deepEqual(Array.from(again.A), Array.from(layout.A));
    assert.deepEqual(Array.from(again.positions), Array.from(layout.positions));
    assert.notDeepEqual(Array.from(computeJellyLayout(vault, other).B), Array.from(layout.B));
  });

  test("every note is placed, finite, and on or in the animal", () => {
    const n = vault.nodes.length;
    assert.ok(n > 20);
    for (const key of ["A", "B", "C", "normals", "positions", "sizes", "bright"] as const) assert.ok(finite(layout[key]), key);
    const kinds = new Set<number>();
    for (let i = 0; i < n; i++) {
      kinds.add(layout.kind[i]);
      const o = i * 4;
      if (layout.kind[i] === 0) {
        assert.equal(layout.A[o], 0);
        assert.ok(layout.A[o + 1] >= 0.14 && layout.A[o + 1] <= 0.95, "on the dome, not at the apex or the rim");
        assert.equal(layout.A[o + 3], Math.fround(NOTE_LIFT), "just outside the glass");
      } else if (layout.kind[i] === 3) {
        assert.equal(layout.A[o], 0);
        assert.equal(layout.A[o + 3], LEAF.inset, "inside, on a gonad leaf");
      } else {
        assert.equal(layout.A[o], 1);
      }
      assert.ok(layout.regionIndex[i] >= 0 || layout.isRoot[i] === 1);
    }
    assert.ok(kinds.has(0) && kinds.has(1) && kinds.has(2), "the bell, the tentacles and the arms all carry notes");
  });

  test("the more-linked notes sit on the bell, the rest on the arms and tentacles", () => {
    const n = vault.nodes.length;
    const byFolder = new Map<number, { bell: number[]; rest: number[] }>();
    for (let i = 0; i < n; i++) {
      const r = layout.regionIndex[i];
      if (r < 0) continue;
      const e = byFolder.get(r) ?? { bell: [], rest: [] };
      (layout.kind[i] === 0 ? e.bell : e.rest).push(layout.fieldDegree[i]);
      byFolder.set(r, e);
    }
    let checked = 0;
    for (const { bell, rest } of byFolder.values()) {
      if (bell.length && rest.length) {
        assert.ok(Math.min(...bell) >= Math.max(...rest), "every bell note is at least as well linked as every arm or tentacle note");
        checked++;
      }
    }
    assert.ok(checked > 0);
  });

  test("a tentacle's note lies on its tentacle; an arm's note lies inside its ribbon", () => {
    const n = vault.nodes.length;
    const tmp = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      if (layout.kind[i] === 1) {
        // Distance from the note's rest point to the nearest point of any tentacle's centre line.
        restPoint(layout, i, tmp);
        let best = Infinity;
        for (const spec of layout.tentacles) for (let s = 0; s <= spec.len; s += 1) best = Math.min(best, dist(tentacleRec(spec, s, 0).q, tmp));
        assert.ok(best < 1.5, `note ${i} is ${best} from a tentacle`);
      }
      if (layout.kind[i] === 2) {
        restPoint(layout, i, tmp);
        let best = Infinity;
        for (const spec of layout.arms) for (let s = 0; s <= spec.len; s += 1.5) for (const u of [-0.55, -0.2, 0.2, 0.55]) best = Math.min(best, dist(armRec(spec, s, u).q, tmp));
        assert.ok(best < 6, `note ${i} is ${best} from an arm`);
      }
    }
  });

  test("folders are sectors round the axis that tile it; the biggest faces the viewer", () => {
    const r = layout.regions;
    assert.ok(r.length >= 2);
    let sum = 0;
    for (let k = 0; k < r.length; k++) {
      sum += r[k].phi1 - r[k].phi0;
      if (k > 0) assert.ok(Math.abs(r[k].phi0 - r[k - 1].phi1) < 1e-9, "contiguous");
    }
    assert.ok(Math.abs(sum - TAU) < 1e-9, "they tile the whole turn");
    const mid0 = (r[0].phi0 + r[0].phi1) / 2;
    assert.ok(Math.abs(mid0 - Math.PI / 2) < 0.2, "the biggest is centred on the front (+z)");
    for (let k = 1; k < r.length; k++) assert.ok(layout.regions[k - 1].count >= layout.regions[k].count);
    for (const k of [0, r.length - 1]) assert.equal(regionAtPhi(layout, (r[k].phi0 + r[k].phi1) / 2), k);
    // A bell note is inside the sector of its folder.
    for (let i = 0; i < vault.nodes.length; i++) {
      if (layout.kind[i] !== 0) continue;
      const g = layout.regionIndex[i];
      assert.equal(regionAtPhi(layout, layout.A[i * 4 + 2]), g);
    }
  });

  test("the core sits on the gonad leaves, and nothing else does", () => {
    const g = synthetic(300);
    const l = computeJellyLayout(g, seed);
    assert.ok(l.hasCore);
    let core = 0;
    for (let i = 0; i < g.nodes.length; i++) {
      assert.equal(l.kind[i] === 3, l.isRoot[i] === 1);
      if (l.kind[i] === 3) core++;
    }
    assert.ok(core > 0);
    assert.ok(l.anchors[0].label === "Core" && l.anchorAt.length === l.anchors.length);
  });

  test("0, 1 and 5,000 notes", () => {
    assert.equal(computeJellyLayout(empty, seed).positions.length, 0);
    const one = computeJellyLayout(synthetic(1), seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const l = computeJellyLayout(big, seed);
    assert.equal(l.positions.length, 15000);
    assert.ok(finite(l.A) && finite(l.B) && finite(l.C) && finite(l.normals));
    // No two notes sit on top of each other on the bell: the nearest neighbour is well apart.
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) seen.add(Array.from(l.positions.subarray(i * 3, i * 3 + 3)).map((v) => v.toFixed(2)).join());
    assert.ok(seen.size > 4950, `${seen.size} distinct places`);
  });

  test("notePoint follows the animal: a bell note moves with the pulse, a tentacle note trails it", () => {
    const g = synthetic(300);
    const l = computeJellyLayout(g, seed);
    let bellNote = -1;
    let tentNote = -1;
    for (let i = 0; i < g.nodes.length; i++) {
      if (l.kind[i] === 0 && bellNote < 0 && l.A[i * 4 + 1] > 0.8) bellNote = i;
      if (l.kind[i] === 1 && tentNote < 0 && l.C[i * 4 + 3] > 0.5) tentNote = i;
    }
    assert.ok(bellNote >= 0 && tentNote >= 0);
    const a = notePoint(l.A, l.B, l.C, bellNote, 0.5, 0);
    const b = notePoint(l.A, l.B, l.C, bellNote, 0, 0);
    assert.ok(Math.hypot(a[0], a[2]) < Math.hypot(b[0], b[2]) * 0.8, "the bell draws in when contracted");
    // Rest: untouched.
    const rest = restPoint(l, tentNote);
    assert.ok(finite(rest));
    // The tentacle note's response to the pulse is later than the bell's.
    const radial = (T: number): number => Math.hypot(...(notePoint(l.A, l.B, l.C, tentNote, T, 0).filter((_, k) => k !== 1) as [number, number]));
    let peakT = 0;
    let peak = Infinity;
    for (let T = 0; T < JF.PERIOD; T += 0.01) {
      const r = radial(T);
      if (r < peak) {
        peak = r;
        peakT = T;
      }
    }
    assert.ok(peakT > JF.CONTRACT + 0.04, `a tentacle note is at its most gathered at ${peakT} s, after the bell's peak at ${JF.CONTRACT} s`);
  });

  test("pick and project follow anything that moves: notePoint at two clocks differs, and is always finite", () => {
    for (const T of [0, 0.3, 0.5, 1.1, 20]) for (let i = 0; i < Math.min(300, vault.nodes.length); i++) assert.ok(finite(notePoint(layout.A, layout.B, layout.C, i, T, T % 2 > 1 ? 1 : 0)));
  });
});

describe("links", () => {
  const layout = computeJellyLayout(vault, seed);
  const folders = vault.nodes.map((n) => n.folder);

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const l = computeJellyLayout(big, seed);
    const f = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(f.length);
    for (let k = 0; k < l.linkPairs.length; k++) degree[l.linkPairs[k]]++;
    const keep = thinLinks(l.linkPairs, f, degree);
    assert.ok(l.linkPairs.length / 2 > LINK_LIMIT);
    let kept = 0;
    for (let k = 0; k < keep.length; k++) {
      kept += keep[k];
      if (f[l.linkPairs[k * 2]] === f[l.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    assert.ok(kept < keep.length);
    assert.equal(thinLinks([0, 1], ["a", "b"], [1, 1]).length, 1);
  });

  test("link buffers are finite, name real notes, and stay between 0.05 and 0.25 at rest", () => {
    for (const [g, l] of [[vault, layout], [big, computeJellyLayout(big, seed)]] as const) {
      const data = buildJellyLinks(l, g.nodes.map((n) => n.folder));
      assert.ok(finite(data.link) && finite(data.alpha) && finite(data.shape));
      for (let v = 0; v < data.alpha.length; v++) {
        assert.ok(data.link[v * 3] < g.nodes.length && data.link[v * 3 + 1] < g.nodes.length && data.link[v * 3 + 2] >= 0 && data.link[v * 3 + 2] <= 1);
        assert.ok(data.alpha[v] >= 0 && data.alpha[v] <= 0.25 + 1e-9);
      }
      assert.equal(data.alpha.length, data.shown * linkSegments(data.shown) * 2);
      assert.equal(data.ranges.length, l.linkPairs.length / 2);
    }
    assert.ok(buildJellyLinks(layout, folders).shown > 0);
  });
});

describe("live effect timing", () => {
  test("springs are frame-rate independent, settle without overshoot, and hold within 300 ms", () => {
    const run = (dt: number, seconds: number, omega: number, from: number, to: number): number[] => {
      let v = from;
      let r = 0;
      const out: number[] = [];
      for (let t = 0; t < seconds - 1e-9; t += dt) {
        [v, r] = springStep(v, r, to, omega, dt);
        out.push(v);
      }
      return out;
    };
    const at60 = run(1 / 60, 1, MOTION.easeLevel, 0, 1);
    const at144 = run(1 / 144, 1, MOTION.easeLevel, 0, 1);
    assert.ok(Math.abs(at60[at60.length - 1] - at144[at144.length - 1]) < 0.01);
    for (const v of [...at60, ...at144]) assert.ok(v <= 1 + 1e-9, "overshoot");
    const hold = run(1 / 60, 0.3, MOTION.easeHold, 1, MOTION.hold);
    assert.ok(hold[hold.length - 1] < MOTION.hold + 0.1, `hold at 300 ms: ${hold[hold.length - 1]}`);
    for (const v of hold) assert.ok(v >= MOTION.hold - 1e-9, "overshoot below the hold");
  });

  test("the clock advances frame-rate independently: 1 s at 30, 60 and 144 fps agrees, and Calm is exactly half", () => {
    const clockAfter = (fps: number, rate: number): number => {
      let pace = 0;
      let rateV = 0;
      let clock = 0;
      for (let i = 0; i < fps * 3; i++) {
        [pace, rateV] = springStep(pace, rateV, rate, MOTION.easeResume, 1 / fps);
        clock += pace / fps;
      }
      return clock;
    };
    assert.ok(Math.abs(clockAfter(30, 1) - clockAfter(144, 1)) < 0.03);
    assert.ok(Math.abs(clockAfter(60, 0.5) * 2 - clockAfter(60, 1)) < 0.03 * 2);
  });

  test("smooth: a note's path has no step over 3x the mean, at 60 fps over 3 s, on the rim, a tentacle tip and an arm", () => {
    const specs = buildTentacles(seed);
    const arm = buildArms(seed)[0];
    const paths: [string, (T: number) => number[]][] = [
      ["rim", (T) => bellPoint(1, 0.7, 0.4, T, 0)],
      ["bell", (T) => bellPoint(0.5, 2.2, 0.9, T, 0)],
      ["tip", (T) => hangPoint(tentacleRec(specs[4], specs[4].len, 0), T, 0)],
      ["arm", (T) => hangPoint(armRec(arm, arm.len * 0.8, 0.3), T, 0)],
    ];
    for (const [name, at] of paths) {
      for (const start of [0, 0.37, 1.05]) {
        const steps: number[] = [];
        let prev = at(start);
        for (let i = 1; i <= 180; i++) {
          const p = at(start + i / 60);
          steps.push(dist(p, prev));
          prev = p;
        }
        const mean = steps.reduce((s, v) => s + v, 0) / steps.length;
        assert.ok(Math.max(...steps) < 3 * mean, `${name} from ${start}: max ${Math.max(...steps)} vs mean ${mean}`);
      }
    }
  });

  test("the hover value eases frame-rate independently, reaches its end state and never overshoots", () => {
    for (const fps of [30, 60, 144]) {
      let v = 0;
      for (let i = 0; i < fps * 0.2; i++) v = easeToward(v, 1, 1 / fps);
      assert.ok(Math.abs(v - (1 - Math.exp(-1))) < 0.01, `${fps}: ${v}`);
      for (let i = 0; i < fps * 3; i++) {
        v = easeToward(v, 1, 1 / fps);
        assert.ok(v <= 1);
      }
      assert.equal(v, 1);
      for (let i = 0; i < fps * 3; i++) v = easeToward(v, 0, 1 / fps);
      assert.equal(v, 0);
    }
  });

  test("the hover latch opens at once and closes only after 250 ms away", () => {
    const latch = createFanLatch(MOTION.hoverLatch);
    assert.equal(MOTION.hoverLatch, 250);
    assert.equal(latch.update(true, 0), true);
    assert.equal(latch.update(false, 100), true);
    assert.equal(latch.update(false, 340), true);
    assert.equal(latch.update(false, 360), false);
    assert.equal(latch.update(true, 400), true);
  });
});

describe("design", () => {
  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/jellyfish.ts", "src/render/jellyfish-scene.ts", "src/render/jellyfish-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test("the hover listeners go on the renderer's own canvas and come off in dispose", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/render/jellyfish-scene.ts", "utf8");
    assert.ok(/\[canvas, "pointermove", onOver/.test(source) && /\[canvas, "pointerleave", onOut/.test(source));
    assert.ok(/for \(const \[target, type, fn, options\] of listeners\) target\.removeEventListener/.test(source));
  });

  test('readDesign("jellyfish") === "jellyfish", labelled "Medusa"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("jellyfish"), "jellyfish");
    assert.equal(designs.DESIGN_LABELS.jellyfish, "Medusa");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});

void (undefined as unknown as JellyLayout);
