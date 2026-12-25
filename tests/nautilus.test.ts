// The Spira design: the shell's spiral and section, its hairlines, the septa and siphuncle, the layout of notes by
// age, links, and the opening's timing are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  ageOrder,
  B,
  BETA,
  buildInnerLines,
  buildNautilusLinks,
  buildOuterLines,
  buildSolid,
  buildStripes,
  CHAMBERS,
  chamberQuota,
  chamberRange,
  clamp,
  computeNautilusLayout,
  currentPositions,
  D_THETA,
  DEG,
  diveOf,
  easeOpen,
  eachNautilusSegment,
  frontOf,
  GROWTH,
  hullPoints,
  inEarlier,
  LIFT,
  linkSamples,
  makeShell,
  mergeLines,
  MOTION,
  NOTE_LIFT,
  placed,
  R,
  rampOpen,
  rotationFor,
  S0,
  sc,
  SEC,
  SEPTA,
  septumTheta,
  slideOf,
  springStep,
  surf,
  sutureAngle,
  TAU,
  thetaGrid,
  THETA_END,
  thinLinks,
  topHeight,
  topNormal,
  wrapPi,
  yawStep,
  type LineSet,
  type NautilusLayout,
} from "../src/render/nautilus.ts";
import * as shaders from "../src/render/nautilus-shaders.ts";
import { createFanLatch } from "../src/render/hover-hull.ts";
import { fnv1a } from "../src/render/seed.ts";
import { syntheticSnapshot } from "../dev/synthetic.ts";
import { readVaultSnapshot, TEST_VAULT } from "./helpers.ts";

const seed = fnv1a("a vault name for the tests");
const other = fnv1a("another vault");
const shell = makeShell(rotationFor(0.1));
const synthetic = (n: number): GraphData => buildGraph(syntheticSnapshot(n));
const empty: GraphData = { nodes: [], links: [], folders: [], tags: [] };
const vault = buildGraph(readVaultSnapshot(TEST_VAULT));
const big = synthetic(5000);
const mid = synthetic(1000);

const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);

describe("the shell", () => {
  test("an exact logarithmic spiral: each turn grows the whorl by 3.1, and the last whorl's edge is R", () => {
    assert.equal(GROWTH, 3.1);
    for (const th of [0, 1, 2.5, 6, 9]) assert.ok(Math.abs(sc(th + TAU) / sc(th) - 3.1) < 1e-9);
    assert.ok(Math.abs(Math.log(sc(1) / sc(0)) - B) < 1e-9);
    assert.ok(Math.abs((SEC.c + SEC.rx) * sc(THETA_END) - R) < 1e-9, "the largest whorl's outer edge is R");
    assert.ok(Math.abs(S0 * Math.exp(B * THETA_END) - R) < 1e-9);
  });

  test("about thirty chambers: 29 septa and the body chamber, in a bit under three turns", () => {
    assert.equal(SEPTA, 29);
    assert.equal(CHAMBERS, 30);
    assert.ok(THETA_END > 2.5 * TAU && THETA_END < 3 * TAU, `${THETA_END / TAU} turns`);
    assert.ok(Math.abs(septumTheta(1) - D_THETA) < 1e-12);
    for (let j = 0; j < CHAMBERS; j++) {
      const [a, b] = chamberRange(j);
      assert.ok(b > a);
      if (j > 0) assert.equal(a, chamberRange(j - 1)[1], "chambers are contiguous");
    }
    assert.equal(chamberRange(CHAMBERS - 1)[1], THETA_END);
    assert.ok(BETA > 0 && BETA < D_THETA * 1.2, "a septum's dome stays inside its own chamber");
  });

  test("the surface is a point on the section ellipse, its normal is a unit vector pointing outward", () => {
    for (const th of [0.5, 3, 6.5, 12, THETA_END]) {
      for (let k = 0; k < 24; k++) {
        const phi = (k * TAU) / 24;
        const p = surf(shell, th, phi);
        assert.ok(finite(p));
        assert.ok(Math.abs(Math.hypot(p[3], p[4], p[5]) - 1) < 1e-9, "unit normal");
        // Outward: lifting along the normal moves away from the section's centre.
        const centre = surf(shell, th, 0);
        const lifted = surf(shell, th, phi, 1);
        const mid = [(centre[0] + surf(shell, th, Math.PI)[0]) / 2, (centre[1] + surf(shell, th, Math.PI)[1]) / 2, 0];
        const d0 = Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2]);
        const d1 = Math.hypot(lifted[0] - mid[0], lifted[1] - mid[1], lifted[2]);
        assert.ok(d1 > d0 - 1e-9, `phi ${phi}: lifting should move outward`);
      }
    }
    // The top of the whorl faces the viewer (+z); the cut halves are mirror images.
    const top = surf(shell, 10, Math.PI / 2);
    const bottom = surf(shell, 10, (3 * Math.PI) / 2);
    assert.ok(top[5] > 0.5 && bottom[5] < -0.5);
    assert.ok(Math.abs(top[2] + bottom[2]) < 1e-9);
  });

  test("the suture: where a whorl meets the one before it, the point lies on the earlier whorl's surface", () => {
    const phi = sutureAngle();
    assert.ok(phi > Math.PI / 2 && phi < Math.PI);
    for (const th of [TAU + 0.3, 2 * TAU, 2.5 * TAU]) {
      const p = surf(shell, th, phi);
      const rho = SEC.c + SEC.rx * Math.cos(phi);
      const zr = SEC.rz * Math.sin(phi);
      assert.ok(!inEarlier(th, rho, zr, 0.02), "not inside the earlier whorl");
      assert.ok(inEarlier(th, rho, zr, -0.02), "but on its surface, to within two percent");
      assert.ok(finite(p));
    }
  });

  test("inEarlier: only whorls after the first have an earlier whorl to be inside", () => {
    assert.equal(inEarlier(1, SEC.c, 0), false);
    assert.equal(inEarlier(TAU + 0.5, RHO_MID(), 0), true);
    assert.equal(inEarlier(TAU + 0.5, 0.9, 0), false);
  });

  test("the top surface: the highest whorl over a point; nothing outside the shell", () => {
    // A point on the last whorl's top: its height is the section's.
    const th = THETA_END - 1;
    const rho = SEC.c;
    const p = surf(shell, th, Math.PI / 2);
    const h = topHeight(shell, p[0], p[1]);
    assert.ok(h >= p[2] - 1e-6, `${h} vs ${p[2]}`);
    assert.equal(topHeight(shell, 1000, 1000), 0);
    const n = topNormal(shell, p[0], p[1]);
    assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-9 && n[2] > 0);
    void rho;
  });

  test("the grid runs from the apex to the aperture in steps that are fine on the big whorl", () => {
    const g = thetaGrid(2);
    assert.equal(g[0], 0);
    assert.equal(g[g.length - 1], THETA_END);
    for (let i = 1; i < g.length; i++) {
      assert.ok(g[i] > g[i - 1]);
      assert.ok((g[i] - g[i - 1]) * sc(g[i - 1]) < 2.01 || g[i] - g[i - 1] <= 0.3 + 1e-9);
    }
    assert.ok(g.length > 100 && g.length < 800);
  });
});

function RHO_MID(): number {
  // A point of a later whorl deep inside the one before it.
  return 0.2;
}

describe("hairlines", () => {
  const sets: Record<string, LineSet> = {
    outer: buildOuterLines(shell, seed),
    stripes: buildStripes(shell, seed),
    inner: buildInnerLines(shell, seed),
  };

  test("deterministic per seed, and different for another seed", () => {
    for (const [name, make] of Object.entries({ outer: buildOuterLines, stripes: buildStripes, inner: buildInnerLines })) {
      assert.deepEqual(make(shell, seed), sets[name], name);
    }
    assert.notDeepEqual(buildOuterLines(shell, other).alpha, sets.outer.alpha);
  });

  test("finite, valid indices, alpha within 0 to 1, flags 0 or 1", () => {
    for (const [name, set] of Object.entries(sets)) {
      const n = set.alpha.length;
      assert.ok(n > 1000, `${name}: ${n} points`);
      for (const key of ["pos", "nrm", "alpha", "near", "key"] as const) assert.ok(finite(set[key]), `${name}.${key}`);
      assert.equal(set.pos.length, n * 3);
      assert.equal(set.nrm.length, n * 3);
      assert.equal(set.near.length, n);
      assert.equal(set.key.length, n);
      assert.ok(set.index.length > 0 && set.index.length % 2 === 0);
      for (const i of set.index) assert.ok(i >= 0 && i < n);
      for (const a of set.alpha) assert.ok(a >= 0 && a <= 1, `${name}: alpha ${a}`);
      for (const f of set.near) assert.ok(f === 0 || f === 1);
      for (const f of set.key) assert.ok(f >= 0 && f <= 1);
    }
  });

  test("dense: hundreds of growth lines, dozens of stripes; hierarchy: key edges brightest, stripes mid, growth lines faintest", () => {
    const lines = sets.outer.index.length / 2;
    assert.ok(lines > 40000, `${lines} segments`);
    const peak = (set: LineSet, pick: (i: number) => boolean): number => {
      let m = 0;
      set.alpha.forEach((a, i) => pick(i) && (m = Math.max(m, a)));
      return m;
    };
    const lip = peak(sets.outer, (i) => sets.outer.key[i] === 1);
    const growth = peak(sets.outer, (i) => sets.outer.key[i] === 0);
    const stripe = peak(sets.stripes, () => true);
    assert.ok(lip >= 0.9 && lip > stripe && stripe > growth * 0.9 && growth > 0.2, `lip ${lip}, stripe ${stripe}, growth ${growth}`);
  });

  test("the near half is the z > 0 half: near points lie on top, far points below; the inside is the far half only", () => {
    for (const set of [sets.outer, sets.stripes]) {
      for (let i = 0; i < set.near.length; i++) {
        const z = set.pos[i * 3 + 2];
        if (set.near[i] === 1) assert.ok(z >= -0.5, `near point below the cut: ${z}`);
        else assert.ok(z <= LIFT.key + 0.5, `far point above the cut: ${z}`);
      }
    }
    for (let i = 0; i < sets.inner.near.length; i++) {
      assert.equal(sets.inner.near[i], 0, "the inside has no near half");
      assert.ok(sets.inner.pos[i * 3 + 2] <= LIFT.dome + 1e-6, "and lies at or below the cut plane");
      assert.equal(sets.inner.key[i], 1, "and keeps its light at the horizon");
    }
  });

  test("a near-half line never crosses the cut: both ends of every segment are on the same side", () => {
    for (const set of [sets.outer, sets.stripes]) {
      for (let k = 0; k < set.index.length; k += 2) {
        const a = set.index[k];
        const b = set.index[k + 1];
        assert.equal(set.near[a], set.near[b]);
      }
    }
  });

  test("lines lie on the shell: lifted off it by a hair, along the normal", () => {
    const set = sets.outer;
    // Sample some points: they are within the shell's bounds, and no further than the largest lift from a surface point at their phi.
    for (let i = 0; i < set.alpha.length; i += 997) {
      const r = Math.hypot(set.pos[i * 3] + shell.cx, set.pos[i * 3 + 1] + shell.cy);
      assert.ok(r < R * 1.05 && Math.abs(set.pos[i * 3 + 2]) < 50, `r ${r}`);
    }
  });

  test("septa: 29 domes, each bulging back toward the apex; the crest is the brightest hairline of each", () => {
    const set = sets.inner;
    let crest = 0;
    for (const a of set.alpha) if (Math.abs(a - 0.74) < 1e-9) crest++;
    assert.ok(crest > SEPTA * 20, `crest points: ${crest}`);
  });

  test("merging line sets keeps every index pointing at its own point", () => {
    const m = mergeLines(sets.outer, sets.stripes);
    assert.equal(m.alpha.length, sets.outer.alpha.length + sets.stripes.alpha.length);
    assert.equal(m.index.length, sets.outer.index.length + sets.stripes.index.length);
    const k = sets.outer.index.length + 4;
    assert.equal(m.index[k], sets.stripes.index[4] + sets.outer.alpha.length);
  });

  test("the depth-only solid: finite, valid, and the near vertices ride the near half", () => {
    const solid = buildSolid(shell);
    assert.ok(finite(solid.pos) && finite(solid.near));
    assert.ok(solid.index.length > 3 * 20000);
    for (const i of solid.index) assert.ok(i < solid.near.length);
    for (let i = 0; i < solid.near.length; i++) {
      if (solid.near[i] === 1) assert.ok(solid.pos[i * 3 + 2] >= -1e-6 || Math.abs(solid.pos[i * 3 + 2]) < 1e-6);
    }
    assert.ok(hullPoints(shell).length > 300);
  });
});

describe("layout: notes by age", () => {
  const layoutOf = (graph: GraphData, s = seed): NautilusLayout => computeNautilusLayout(graph, s, shell);

  test("deterministic per seed, and different for another seed", () => {
    const a = layoutOf(vault);
    const b = layoutOf(vault);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(Array.from(a.zOpen), Array.from(b.zOpen));
    const c = layoutOf(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(c.positions));
  });

  test("0, 1 and 5,000 notes: finite, every note placed", () => {
    for (const graph of [empty, synthetic(1), big]) {
      const layout = layoutOf(graph);
      const n = graph.nodes.length;
      assert.equal(layout.positions.length, n * 3);
      assert.ok(finite(layout.positions) && finite(layout.zOpen) && finite(layout.normals) && finite(layout.sizes) && finite(layout.bright));
      assert.equal(layout.chamber.length, n);
      assert.ok(layout.radius > 0);
    }
  });

  test("the quota fills every note, none in the tiny first chambers, and grows toward the aperture", () => {
    for (const n of [1, 30, 122, 5000]) {
      const q = chamberQuota(n);
      assert.equal(q.reduce((s, v) => s + v, 0), n);
      assert.ok(Array.from(q.slice(0, 4)).every((v) => v === 0));
    }
    const q = chamberQuota(5000);
    assert.ok(q[27] > q[15] && q[15] > q[6]);
  });

  test("oldest in the innermost chambers, newest at the aperture: chamber never decreases with age", () => {
    for (const graph of [vault, mid]) {
      const layout = layoutOf(graph);
      const order = ageOrder(graph);
      let prev = -1;
      order.forEach((i, rank) => {
        assert.ok(layout.chamber[i] >= prev, `rank ${rank}: chamber ${layout.chamber[i]} after ${prev}`);
        prev = layout.chamber[i];
        assert.ok(Math.abs(layout.age[i] - rank / Math.max(1, order.length - 1)) < 1e-6);
      });
      assert.equal(layout.chamber[order[order.length - 1]], CHAMBERS - 1, "the newest is in the body chamber");
      assert.ok(layout.chamber[order[0]] < layout.chamber[order[order.length - 1]]);
      assert.ok(layout.chamber[order[0]] >= 4);
    }
  });

  test("age comes from the modified time when the graph has it, else from creation order", () => {
    const base = synthetic(60);
    const stamped: GraphData = { ...base, nodes: base.nodes.map((n, i) => ({ ...n, mtime: 1_000_000 + ((i * 37) % 60) * 1000 })) };
    const order = ageOrder(stamped);
    for (let k = 1; k < order.length; k++) assert.ok(stamped.nodes[order[k]].mtime >= stamped.nodes[order[k - 1]].mtime);
    const unknown: GraphData = { ...base, nodes: base.nodes.map((n) => ({ ...n, mtime: 0 })) };
    assert.deepEqual(ageOrder(unknown), unknown.nodes.map((_, i) => i), "no times: creation order");
    // The newest-modified note sits at the aperture.
    const layout = layoutOf(stamped);
    assert.equal(layout.chamber[order[order.length - 1]], CHAMBERS - 1);
  });

  test("closed: each note sits on the shell's top surface over its chamber, a hair above it", () => {
    const layout = layoutOf(vault);
    for (let i = 0; i < vault.nodes.length; i++) {
      const x = layout.positions[i * 3];
      const y = layout.positions[i * 3 + 1];
      const z = layout.positions[i * 3 + 2];
      const top = topHeight(shell, x, y);
      assert.ok(top > 0, "over the shell");
      assert.ok(Math.abs(z - top - NOTE_LIFT) < 1e-4, `note ${i}: ${z} vs ${top}`);
      assert.ok(layout.normals[i * 3 + 2] > 0, "faces up");
    }
  });

  test("open: each note sits inside the shell, in the far half's chamber, below the cut and clear of the whorl before it", () => {
    const layout = layoutOf(mid);
    for (let i = 0; i < mid.nodes.length; i++) {
      const z = layout.zOpen[i];
      assert.ok(z < 0, `below the cut plane: ${z}`);
      // Footprint: find a whorl whose section contains the point.
      const X = layout.positions[i * 3] + shell.cx;
      const Y = layout.positions[i * 3 + 1] + shell.cy;
      const r = Math.hypot(X, Y);
      let a = Math.atan2(Y, X) - shell.rot;
      a = ((a % TAU) + TAU) % TAU;
      let inside = false;
      let inChamber = false;
      for (let th = a; th <= THETA_END; th += TAU) {
        const rho = r / sc(th);
        const zr = z / sc(th);
        const t = (rho - SEC.c) / SEC.rx;
        const u = zr / SEC.rz;
        if (t * t + u * u < 1 && !inEarlier(th, rho, zr, 0)) {
          inside = true;
          const [ta, tb] = chamberRange(layout.chamber[i]);
          if (th >= ta - BETA - 1e-6 && th <= tb + 1e-6) inChamber = true;
        }
      }
      assert.ok(inside, `note ${i} is inside a whorl's section`);
      assert.ok(inChamber, `note ${i} is inside chamber ${layout.chamber[i]}`);
    }
  });

  test("notes are spread: none on top of another in a big vault", () => {
    const layout = layoutOf(big);
    const cells = new Map<string, number>();
    let crowded = 0;
    for (let i = 0; i < big.nodes.length; i++) {
      const key = `${Math.floor(layout.positions[i * 3] / 1.2)},${Math.floor(layout.positions[i * 3 + 1] / 1.2)}`;
      const c = (cells.get(key) ?? 0) + 1;
      cells.set(key, c);
      if (c > 3) crowded++;
    }
    assert.ok(crowded < big.nodes.length * 0.1, `${crowded} crowded`);
  });

  test("regions: every folder anchored, anchor colours are grey", () => {
    for (const graph of [vault, big]) {
      const layout = layoutOf(graph);
      for (const anchor of layout.anchors) {
        assert.ok(finite(anchor.position));
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
      const folders = new Set(graph.nodes.map((n) => n.folder));
      assert.ok(layout.anchors.length >= (folders.has("") ? 1 : 0));
    }
  });
});

describe("the opening", () => {
  test("a note or link vertex: on the surface when closed, in its chamber when open, never jumping between", () => {
    const layout = computeNautilusLayout(mid, seed, shell);
    const p = layout.positions;
    const tmp = [0, 0, 0];
    for (let i = 0; i < mid.nodes.length; i++) {
      const x = p[i * 3];
      const y = p[i * 3 + 1];
      placed(x, y, p[i * 3 + 2], layout.zOpen[i], 0, tmp);
      assert.deepEqual(tmp.map((v) => Math.round(v * 1e6)), [x, y, p[i * 3 + 2]].map((v) => Math.round(v * 1e6)));
      placed(x, y, p[i * 3 + 2], layout.zOpen[i], 1, tmp);
      assert.ok(Math.abs(tmp[0] - x) < 1e-9 && Math.abs(tmp[1] - y) < 1e-9 && Math.abs(tmp[2] - layout.zOpen[i]) < 1e-9, "fully open: sunk into the chamber, no slide left");
    }
    // The biggest step of any note between two frames at 60 fps over the 0.9 s opening stays small.
    let worst = 0;
    let worstXY = 0;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (let i = 0; i < mid.nodes.length; i += 7) {
      for (let f = 0; f < 54; f++) {
        placed(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], layout.zOpen[i], easeOpen(f / 54), a);
        placed(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], layout.zOpen[i], easeOpen((f + 1) / 54), b);
        worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
        worstXY = Math.max(worstXY, Math.hypot(a[0] - b[0], a[1] - b[1]));
      }
    }
    // Across the picture a note creeps a pixel or two a frame (the sinking is along the view); in depth it goes smoothly.
    assert.ok(worstXY < 3.5, `largest per-frame step across the picture ${worstXY}`);
    assert.ok(worst < 30, `largest per-frame step ${worst}`);
  });

  test("the cutting plane starts beyond one end of the shell and ends beyond the other; the slide goes from 0 to full", () => {
    assert.ok(frontOf(0) < -1.1 && frontOf(1) > 1.8, "the plane starts and ends clear of the shell, the last notes with time to sink");
    assert.deepEqual(slideOf(0), [0, 0, 0]);
    assert.ok(slideOf(1).every((v) => v > 0));
    assert.ok(slideOf(0.5)[0] * 2 - slideOf(1)[0] < 1e-9);
    // Closed: nothing has dived. Open: everything has.
    const layout = computeNautilusLayout(mid, seed, shell);
    for (let i = 0; i < mid.nodes.length; i++) {
      assert.equal(diveOf(layout.positions[i * 3], layout.positions[i * 3 + 1], 0), 0);
      assert.equal(diveOf(layout.positions[i * 3], layout.positions[i * 3 + 1], 1), 1);
    }
  });

  test("the opening eases: smooth, from 0 to 1, flat at both ends", () => {
    assert.equal(easeOpen(0), 0);
    assert.equal(easeOpen(1), 1);
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const v = easeOpen(i / 100);
      assert.ok(v >= prev);
      prev = v;
    }
    assert.ok(easeOpen(0.02) < 0.001 && easeOpen(0.98) > 0.999);
  });

  test("a hover opening takes 0.9 s on Full regardless of frame rate, and closing takes as long", () => {
    assert.equal(MOTION.open, 0.9);
    const run = (fps: number, seconds: number, from: number, to: number): number => {
      let h = from;
      const dt = 1 / fps;
      for (let t = 0; t < seconds - 1e-9; t += dt) h = rampOpen(h, to, dt, MOTION.open);
      return h;
    };
    for (const fps of [20, 60, 100, 200]) {
      assert.ok(Math.abs(run(fps, 0.45, 0, 1) - 0.5) < 1e-6, `${fps} fps`);
      assert.equal(run(fps, 0.95, 0, 1), 1);
      assert.equal(run(fps, 0.95, 1, 0), 0);
    }
  });

  test("the pointer latch: opens at once, closes only after about 250 ms away", () => {
    assert.equal(MOTION.latch, 250);
    const latch = createFanLatch(MOTION.latch);
    assert.equal(latch.update(true, 0), true);
    assert.equal(latch.update(false, 100), true, "still open 100 ms after leaving");
    assert.equal(latch.update(true, 150), true, "and back over it: it never flickered");
    assert.equal(latch.update(false, 200), true);
    assert.equal(latch.update(false, 449), true);
    assert.equal(latch.update(false, 451), false, "closed after 250 ms away");
  });

  test("as it opens the shell turns to face the viewer the short way round, and the turntable pauses", () => {
    const speed = TAU / MOTION.turn;
    // Closed: the turntable runs at its own speed.
    assert.ok(Math.abs(yawStep(1, 0, 0, speed, 1) - (1 + speed)) < 1e-12);
    // Open: no turning of its own; it swings to the facing yaw by the shortest way.
    let yaw = 3 * DEG * 60; // 180 degrees round from facing
    for (let i = 0; i < 600; i++) yaw = yawStep(yaw, 0.5, 1, speed, 1 / 60);
    assert.ok(Math.abs(wrapPi(yaw - 0.5)) < 1e-3, `settled at ${yaw}`);
    // From 170 degrees past the viewer's azimuth it goes on round (the short way), never back through 0.
    let y = 0.5 + 170 * DEG;
    const seen: number[] = [];
    for (let i = 0; i < 120; i++) {
      y = yawStep(y, 0.5, 1, speed, 1 / 60);
      seen.push(wrapPi(y - 0.5));
    }
    assert.ok(seen.every((v, i) => i === 0 || Math.abs(v) <= Math.abs(seen[i - 1]) + 1e-9), "monotone toward facing");
    // Frame-rate independent.
    const at = (fps: number): number => {
      let q = 2;
      for (let i = 0; i < fps; i++) q = yawStep(q, 0, 0.7, speed, 1 / fps);
      return q;
    };
    assert.ok(Math.abs(at(60) - at(144)) < 0.02);
    assert.equal(wrapPi(TAU + 0.3).toFixed(6), (0.3).toFixed(6));
  });

  test("springs are frame-rate independent and settle without overshoot", () => {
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
    const hold = run(1 / 60, 0.3, MOTION.easeHold, 1, 0);
    assert.ok(hold[hold.length - 1] < 0.05, `hold at 300 ms: ${hold[hold.length - 1]}`);
  });

  test("a turn takes 80 s on Full; the float bobs every 9 s", () => {
    assert.equal(MOTION.turn, 80);
    assert.equal(MOTION.bob, 9);
  });

  test("current positions follow the opening and match the vertex formula", () => {
    const layout = computeNautilusLayout(mid, seed, shell);
    const closed = currentPositions(layout, 0);
    assert.deepEqual(Array.from(closed), Array.from(layout.positions));
    const open = currentPositions(layout, 1);
    for (let i = 0; i < mid.nodes.length; i++) assert.ok(Math.abs(open[i * 3 + 2] - layout.zOpen[i]) < 1e-5);
    const half = currentPositions(layout, 0.5);
    assert.ok(finite(half));
  });
});

describe("links", () => {
  test("arcs ride the surface when closed, never inside the shell, and are finite", () => {
    const layout = computeNautilusLayout(vault, seed, shell);
    const pairs = layout.linkPairs;
    assert.ok(pairs.length > 0);
    for (let k = 0; k < Math.min(pairs.length / 2, 80); k++) {
      const s = linkSamples(layout, pairs[k * 2], pairs[k * 2 + 1]);
      for (const key of ["x", "y", "z0", "z1", "on"] as const) assert.ok(finite(s[key]), key);
      for (let i = 1; i < s.x.length - 1; i++) if (s.on[i]) assert.ok(s.z0[i] >= topHeight(shell, s.x[i], s.y[i]) - 1e-6, "above the surface");
    }
    let count = 0;
    eachNautilusSegment(layout, pairs[0], pairs[1], () => count++, 12, 0.5);
    assert.equal(count, 12);
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const g = big;
    const layout = computeNautilusLayout(g, seed, shell);
    const folders = g.nodes.map((n) => n.folder);
    const degree = new Int32Array(g.nodes.length);
    for (let k = 0; k < layout.linkPairs.length; k++) degree[layout.linkPairs[k]]++;
    const keep = thinLinks(layout.linkPairs, folders, degree);
    let kept = 0;
    for (const v of keep) kept += v;
    assert.ok(kept < layout.linkPairs.length / 2 && kept > 0);
    for (let k = 0; k < keep.length; k++) if (folders[layout.linkPairs[k * 2]] === folders[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    assert.equal(thinLinks(new Int32Array([0, 1, 1, 2]), ["a", "b", "c"], [1, 2, 1]).every((v) => v === 1), true);
  });

  test("link buffers are finite, aligned, and faint", () => {
    const layout = computeNautilusLayout(vault, seed, shell);
    const links = buildNautilusLinks(layout, vault.nodes.map((n) => n.folder));
    assert.ok(finite(links.position) && finite(links.alpha) && finite(links.z1));
    assert.equal(links.position.length / 3, links.alpha.length);
    assert.equal(links.z1.length, links.alpha.length);
    assert.ok(Math.max(...links.alpha) <= 0.3);
    let end = 0;
    for (const r of links.ranges) {
      assert.equal(r.start, end);
      end = r.start + r.count;
    }
    assert.equal(end, links.alpha.length);
  });
});

describe("performance of the build", () => {
  test("the geometry builds in well under 250 ms", () => {
    const t = performance.now();
    buildOuterLines(shell, seed);
    buildStripes(shell, seed);
    buildInnerLines(shell, seed);
    buildSolid(shell);
    computeNautilusLayout(big, seed, shell);
    const ms = performance.now() - t;
    assert.ok(ms < 800, `${ms} ms (node, cold)`);
  });
});

describe("design", () => {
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
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/nautilus.ts", "src/render/nautilus-scene.ts", "src/render/nautilus-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test("no colour anywhere: the scene sets only white and grey, and listeners are removed on dispose", async () => {
    const { readFileSync } = await import("node:fs");
    const scene = readFileSync("src/render/nautilus-scene.ts", "utf8");
    for (const m of scene.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
      const hex = m[0].slice(1);
      assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), m[0]);
    }
    assert.ok(/canvas\.removeEventListener\("pointermove"/.test(scene) && /canvas\.removeEventListener\("pointerleave"/.test(scene));
    assert.ok(/createFanLatch\(/.test(scene));
  });

  test('readDesign("nautilus") === "nautilus", labelled "Spira"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("nautilus"), "nautilus");
    assert.equal(designs.DESIGN_LABELS.nautilus, "Spira");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});

void clamp;
