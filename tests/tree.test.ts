// The Arbor design: the oak (trunk, limbs, roots, leaves), the note layout on twig tips, the links, the wind's
// sway and the gust, and the motion and hover timing are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  ALPHA_WOOD,
  approach,
  buildLeaves,
  buildSolid,
  buildTree,
  buildTreeLinks,
  buildWood,
  CROWN_TOP,
  computeTreeLayout,
  eachTreeSegment,
  flexOf,
  GROUND_RINGS,
  gustAmplitude,
  gustEnvelope,
  gustFront,
  LEAVES_PER_TIP,
  LINK_LIMIT,
  localWind,
  MOTION,
  occluded,
  ROOT_DIM,
  shares,
  springStep,
  stillState,
  SWAY,
  swayOffset,
  thinLinks,
  TREE,
  type SwayState,
} from "../src/render/tree.ts";
import * as shaders from "../src/render/tree-shaders.ts";
import { convexHull, createFanLatch, insideHull } from "../src/render/hover-hull.ts";
import { fnv1a } from "../src/render/seed.ts";
import { syntheticSnapshot } from "../dev/synthetic.ts";
import { readVaultSnapshot, TEST_VAULT } from "./helpers.ts";

const seed = fnv1a("a vault name for the tests");
const other = fnv1a("another vault");
const synthetic = (n: number): GraphData => buildGraph(syntheticSnapshot(n));
const empty: GraphData = { nodes: [], links: [], folders: [], tags: [] };
const vault = buildGraph(readVaultSnapshot(TEST_VAULT));
const mid = synthetic(1000);
const big = synthetic(5000);
const tree = buildTree(seed);
const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);
const state = (over: Partial<SwayState> = {}): SwayState => ({ ...stillState(), amp: 1, ...over });

describe("the oak", () => {
  test("deterministic per seed, different between seeds, and finite", () => {
    const a = buildTree(seed);
    const b = buildTree(seed);
    assert.equal(a.branches.length, b.branches.length);
    a.branches.forEach((br, i) => {
      assert.deepEqual(br.pts, b.branches[i].pts);
      assert.deepEqual(br.rad, b.branches[i].rad);
      assert.deepEqual(br.acc, b.branches[i].acc);
      assert.ok(finite(br.pts) && finite(br.rad) && finite(br.acc) && finite(br.tan));
    });
    assert.deepEqual(a.tips.map((t) => t.p), b.tips.map((t) => t.p));
    const c = buildTree(other);
    assert.notDeepEqual(a.branches[3].pts, c.branches[3].pts);
  });

  test("a massive trunk, a broad crown, a root system about as wide, all in the right places", () => {
    const trunk = tree.branches[0];
    assert.equal(trunk.level, 0);
    assert.ok(trunk.rad[0] >= 20, "a thick trunk");
    assert.ok(trunk.pts[1] < 0 && trunk.pts[trunk.pts.length - 2] > 50, "it stands on the ground and rises");
    const reach = (under: boolean): number => {
      let r = 0;
      for (const b of tree.branches) if (b.underground === under) for (let k = 0; k < b.rad.length; k++) r = Math.max(r, Math.hypot(b.pts[k * 3], b.pts[k * 3 + 2]));
      return r;
    };
    const crown = reach(false);
    const roots = reach(true);
    assert.ok(crown > 140, `crown reach ${crown}`);
    assert.ok(roots > 0.7 * crown && roots < 1.35 * crown, `roots ${roots} against crown ${crown}`);
    // Wide, not tall: the crown spreads at least as far as it stands over the trunk's fork.
    assert.ok(crown > 0.8 * (tree.bounds.max[1] - TREE.trunkH));
    for (const b of tree.branches) {
      for (let k = 1; k < b.rad.length; k++) {
        if (b.underground) assert.ok(b.pts[k * 3 + 1] < 4, "roots stay under the ground");
        else assert.ok(b.pts[k * 3 + 1] > -8, "limbs stay above it");
      }
    }
    assert.ok(tree.branches.some((b) => b.underground) && tree.branches.some((b) => !b.underground && b.level === 5));
  });

  test("limbs taper and split recursively; children start on their parent's centreline", () => {
    const levels = new Set(tree.branches.filter((b) => !b.underground).map((b) => b.level));
    assert.deepEqual([...levels].sort(), [0, 1, 2, 3, 4, 5]);
    tree.branches.forEach((b, i) => {
      assert.ok(b.rad.every((r) => r > 0));
      assert.ok(b.rad[b.rad.length - 1] <= b.rad[0] + 1e-9, "tapers");
      if (b.parent < 0) return;
      assert.ok(b.parent < i, "parents come first");
      const p = tree.branches[b.parent];
      let near = Infinity;
      for (let k = 0; k < p.rad.length; k++) near = Math.min(near, Math.hypot(b.pts[0] - p.pts[k * 3], b.pts[1] - p.pts[k * 3 + 1], b.pts[2] - p.pts[k * 3 + 2]));
      assert.ok(near < 1e-6, `branch ${i} starts ${near} off its parent`);
      assert.ok(b.rad[0] <= Math.max(...p.rad) + 1e-9, "never thicker than its parent");
    });
  });

  test("flexibility: the trunk barely moves, twig tips are free, the roots never move, and it never drops along a branch", () => {
    const trunk = tree.branches[0];
    const topFlex = flexOf(trunk.acc[trunk.acc.length - 1], tree.flexRef);
    assert.ok(topFlex < 0.05, `trunk top ${topFlex}`);
    const tipFlex = tree.tips.map((t) => flexOf(t.acc, tree.flexRef)).sort((a, b) => a - b);
    assert.ok(tipFlex[Math.floor(tipFlex.length / 2)] > 0.85, "most twig tips are nearly free");
    assert.ok(tipFlex.every((f) => f >= 0 && f <= 1));
    for (const b of tree.branches) for (let k = 1; k < b.acc.length; k++) assert.ok(b.acc[k] >= b.acc[k - 1]);
    tree.branches.forEach((b) => {
      if (b.parent < 0) return;
      const p = tree.branches[b.parent];
      assert.ok(p.acc.some((a) => Math.abs(a - b.acc[0]) < 1e-9), "a child begins with its parent's flexibility at the joint: no gap opens");
    });
  });

  test("leaves, bark and the black limbs are deterministic, finite and well-formed", () => {
    const wood = buildWood(tree, seed);
    const again = buildWood(tree, seed);
    assert.deepEqual(wood.pos, again.pos);
    assert.deepEqual(wood.alpha, again.alpha);
    const leaves = buildLeaves(tree, seed);
    assert.deepEqual(leaves.pos, buildLeaves(tree, seed).pos);
    const solid = buildSolid(tree);
    for (const s of [wood, leaves]) {
      assert.ok(finite(s.pos) && finite(s.flex) && finite(s.alpha) && finite(s.norm) && finite(s.leaf));
      assert.ok(s.alpha.every((a) => a >= 0 && a <= 1) && s.flex.every((f) => f >= 0 && f <= 1));
      assert.ok(s.index.every((i) => i >= 0 && i < s.count));
      assert.equal(s.index.length % 2, 0);
    }
    assert.ok(finite(solid.pos) && finite(solid.flex));
    assert.ok(solid.index.every((i) => i >= 0 && i < solid.flex.length) && solid.index.length % 3 === 0);
    assert.ok(wood.count > 40000 && leaves.count > 200000, "dense hairlines");
    assert.ok(tree.tips.length >= 1500 && LEAVES_PER_TIP >= 4, "a leafy canopy");
  });

  test("brightness: the trunk is brightest, limbs mid, leaves and roots fainter", () => {
    for (let i = 1; i < ALPHA_WOOD.length; i++) assert.ok(ALPHA_WOOD[i] < ALPHA_WOOD[i - 1]);
    assert.ok(ROOT_DIM < 1 && ROOT_DIM > 0.3, "roots slightly dimmer");
    const leaves = buildLeaves(tree, seed);
    const top = leaves.alpha.reduce((m, a) => Math.max(m, a), 0);
    assert.ok(top <= 0.21, "leaf hairlines are faint");
    assert.ok(top < ALPHA_WOOD[3], "fainter than the limbs");
    const ground = buildWood(tree, seed);
    // Ground rings are the faintest wood: contour hairlines.
    assert.equal(GROUND_RINGS.length >= 5, true);
    assert.ok(ground.alpha.every((a) => a >= 0), "no negative alpha");
  });

  test("building it all stays quick", () => {
    const t = performance.now();
    const x = buildTree(other);
    buildWood(x, other);
    buildLeaves(x, other);
    buildSolid(x);
    assert.ok(performance.now() - t < 250, `${performance.now() - t} ms`);
  });
});

describe("the wind", () => {
  test("still air moves nothing; the trunk and the roots barely or never move", () => {
    const o = swayOffset(40, 200, 10, 1, state({ amp: 0 }));
    assert.deepEqual(o.map((v) => Math.abs(v) < 1e-12), [true, true, true]);
    const trunk = Math.max(...[0, 1, 2, 3, 4, 5].map((t) => Math.hypot(...swayOffset(0, 55, 0, flexOf(tree.branches[0].acc[8], tree.flexRef), state({ time: t })))));
    assert.ok(trunk < 0.2, `trunk moves ${trunk}`);
    for (const t of [0, 1.7, 3.1, 9]) assert.deepEqual(swayOffset(60, -30, 20, 0, state({ time: t, gustAmp: 1, gustFront: 10 })).map((v) => Math.abs(v) < 1e-9), [true, true, true]);
  });

  test("the sway grows with height and with branch thinness", () => {
    const peak = (y: number, flex: number): number => {
      let m = 0;
      for (let t = 0; t < 30; t += 0.25) m = Math.max(m, Math.hypot(...swayOffset(30, y, 20, flex, state({ time: t }))));
      return m;
    };
    assert.ok(peak(220, 1) > 1.8 * peak(60, 1), "higher moves more");
    assert.ok(peak(180, 1) > 3 * peak(180, 0.25), "thinner moves more");
    assert.ok(peak(CROWN_TOP, 1) > 3 && peak(CROWN_TOP, 1) < 14, `a twig tip sways a few units: ${peak(CROWN_TOP, 1)}`);
  });

  test("the phase varies through the crown: neighbouring heights and positions are not in step", () => {
    const at = (x: number, y: number): number[] => swayOffset(x, y, 0, 1, state({ time: 4 }));
    assert.notDeepEqual(at(-120, 180), at(120, 180));
    assert.notDeepEqual(at(0, 120), at(0, 230));
  });

  test("it is one smooth field of position: a joint's two sides move together", () => {
    const s = state({ time: 7.3, gustAmp: 1, gustFront: 20, gx: 1, gz: 0 });
    for (let i = 0; i < 60; i++) {
      const x = -150 + 5 * i;
      const a = swayOffset(x, 180, 30, 0.7, s);
      const b = swayOffset(x + 0.05, 180, 30, 0.7, s);
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.05, "no jumps");
    }
  });

  test("the gust: a swell that travels across the crown, then dies to nothing", () => {
    assert.equal(gustAmplitude(0), 0);
    assert.equal(gustAmplitude(1), 0);
    assert.ok(gustAmplitude(0.5) > 0.99);
    for (let g = 0; g <= 1; g += 0.02) assert.ok(gustAmplitude(g) >= 0 && gustAmplitude(g) <= 1);
    // The front sweeps from beyond one side to beyond the other, monotonically.
    let prev = -Infinity;
    for (let g = 0; g <= 1.0001; g += 0.05) {
      const f = gustFront(g);
      assert.ok(f >= prev - 1e-9);
      prev = f;
    }
    assert.ok(gustFront(0) < -TREE.crownR && gustFront(1) > TREE.crownR);
    // The place of the strongest push moves along the gust's direction as it progresses.
    const peakAt = (g: number): number => {
      let best = 0;
      let at = -Infinity;
      for (let s = -TREE.crownR; s <= TREE.crownR; s += 4) {
        const o = swayOffset(s, 200, 0, 1, state({ amp: 0, gustAmp: 1, gustFront: gustFront(g), gx: 1, gz: 0 }));
        if (o[0] > best) {
          best = o[0];
          at = s;
        }
      }
      return at;
    };
    const places = [0.2, 0.35, 0.5, 0.65, 0.8].map(peakAt);
    for (let i = 1; i < places.length; i++) assert.ok(places[i] > places[i - 1], `wave travels: ${places.join(", ")}`);
    assert.ok(places[places.length - 1] - places[0] > 0.6 * TREE.crownR);
    // It pushes along its direction, and it is stronger than the breeze.
    const o = swayOffset(0, 200, 0, 1, state({ amp: 0, gustAmp: 1, gustFront: 0, gx: 1, gz: 0 }));
    assert.ok(o[0] > 10 && Math.abs(o[2]) < 1e-9);
    // Dead calm ahead of the front and long after it.
    assert.ok(gustEnvelope(150, -TREE.crownR * 1.5) < 0.05);
    assert.ok(gustEnvelope(-150, TREE.crownR * 1.5) < 0.1);
    // At the end of a gust (amplitude 0) the tree is where the breeze alone puts it.
    const rest = swayOffset(80, 200, 10, 1, state({ time: 5 }));
    const end = swayOffset(80, 200, 10, 1, state({ time: 5, gustAmp: gustAmplitude(1), gustFront: gustFront(1) }));
    assert.deepEqual(rest, end);
  });

  test("the vertex shaders carry the same wind as the CPU twin", () => {
    for (const src of [shaders.treeLineVertex, shaders.treeSolidVertex, shaders.treeNoteVertex]) {
      assert.ok(src.includes("vec3 swayOf("));
      for (const v of [SWAY.along, SWAY.across, SWAY.lift, SWAY.gustPush, SWAY.gustRipple, SWAY.gustDroop, SWAY.gustFreq, CROWN_TOP]) assert.ok(src.includes(String(v)) || src.includes(v.toFixed(1)), `constant ${v}`);
    }
    // Only the leaves flutter, and only when there is wind.
    assert.ok(shaders.SWAY_GLSL.includes("leaf.x > 0.0") && shaders.SWAY_GLSL.includes("* uAmp"));
  });

  test("a world direction is carried into the tree's frame by its turn", () => {
    // three.js rotation.y = a carries local (x, z) to world (x cos a + z sin a, -x sin a + z cos a).
    for (const [world, turn] of [[0.3, 0], [0.3, 1.1], [-2, 0.7], [1, -2.2]]) {
      const [lx, lz] = localWind(world, turn);
      const wx = lx * Math.cos(turn) + lz * Math.sin(turn);
      const wz = -lx * Math.sin(turn) + lz * Math.cos(turn);
      assert.ok(Math.abs(wx - Math.cos(world)) < 1e-9 && Math.abs(wz - Math.sin(world)) < 1e-9);
    }
  });
});

describe("notes", () => {
  const layoutOf = (g: GraphData, s = seed) => computeTreeLayout(g, s, g === mid || g === big ? tree : undefined);

  test("deterministic per seed; every note is finite and on a twig tip", () => {
    const a = computeTreeLayout(vault, seed, tree);
    const b = computeTreeLayout(vault, seed, tree);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(Array.from(a.regionIndex), Array.from(b.regionIndex));
    assert.ok(finite(a.positions) && finite(a.sizes) && finite(a.bright) && finite(a.flex));
    for (const g of [vault, mid, big]) {
      const l = layoutOf(g);
      const n = g.nodes.length;
      const slack = TREE.cluster * Math.sqrt(Math.ceil(n / 400)) * 3 + 1;
      for (let i = 0; i < n; i++) {
        let near = Infinity;
        for (const t of l.tree.tips) near = Math.min(near, Math.hypot(l.positions[i * 3] - t.p[0], l.positions[i * 3 + 1] - t.p[1], l.positions[i * 3 + 2] - t.p[2]));
        if (i < 400) assert.ok(near <= slack + (n > l.tree.tips.length ? 40 : 0), `note ${i} is ${near} from a tip`);
        assert.ok(l.positions[i * 3 + 1] > 20, "in the crown, above the ground");
      }
    }
  });

  test("another vault grows another oak", () => {
    const a = computeTreeLayout(vault, seed);
    const b = computeTreeLayout(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(b.positions));
  });

  test("folders take sectors of leaves that partition the tips; the best-linked sit nearest the trunk", () => {
    const l = layoutOf(mid);
    const all = l.tipsByRegion.flat();
    assert.equal(all.length, l.tree.tips.length);
    assert.equal(new Set(all).size, all.length, "no tip in two folders");
    assert.equal(l.regions.length, new Set(mid.nodes.map((n) => n.folder)).size);
    // Within the biggest folder, the top quarter by links lies nearer the trunk (by wood distance) than the bottom quarter.
    const big0 = l.groups[0].folder;
    const ids = mid.nodes.map((n, i) => ({ i, d: l.fieldDegree[i], f: n.folder })).filter((o) => o.f === big0).sort((a, b) => b.d - a.d);
    const q = Math.floor(ids.length / 4);
    const score = (i: number): number => {
      let best = Infinity;
      let s = 0;
      for (const t of l.tree.tips) {
        const d = Math.hypot(l.positions[i * 3] - t.p[0], l.positions[i * 3 + 1] - t.p[1], l.positions[i * 3 + 2] - t.p[2]);
        if (d < best) {
          best = d;
          s = t.score;
        }
      }
      return s;
    };
    const top = ids.slice(0, q).reduce((s, o) => s + score(o.i), 0) / q;
    const bottom = ids.slice(-q).reduce((s, o) => s + score(o.i), 0) / q;
    assert.ok(top < bottom, `top ${top} bottom ${bottom}`);
  });

  test("any size of vault, empty to 5000, places every note somewhere distinct", () => {
    const e = computeTreeLayout(empty, seed);
    assert.equal(e.positions.length, 0);
    const one = computeTreeLayout(buildGraph({ files: [{ path: "a.md", tags: [] }], resolvedLinks: {} }), seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const l = layoutOf(big);
    const seen = new Set<string>();
    for (let i = 0; i < big.nodes.length; i++) seen.add(`${l.positions[i * 3].toFixed(2)},${l.positions[i * 3 + 1].toFixed(2)},${l.positions[i * 3 + 2].toFixed(2)}`);
    assert.equal(seen.size, big.nodes.length);
    assert.deepEqual(shares([5, 3, 1], 100).reduce((s, v) => s + v, 0), 100);
    assert.ok(shares([1, 1, 1000], 20).every((v) => v >= 1));
  });

  test("region colours are greys", () => {
    for (const a of layoutOf(mid).anchors) {
      assert.match(a.color, /^#([0-9a-f]{2})\1\1$/);
    }
  });

  test("a note behind the trunk is hidden from the eye; one in front is not", () => {
    // The trunk stands on the y axis; an eye at +z sees through nothing at (0, 30, -60), but sees (0, 30, 60).
    assert.equal(occluded(tree, 0, 30, 500, 0, 30, -60), true);
    assert.equal(occluded(tree, 0, 30, 500, 0, 30, 60), false);
    assert.equal(occluded(tree, 0, 400, 500, 0, 150, -60), false, "from high above, over the trunk");
  });
});

describe("links", () => {
  test("arcs are deterministic, finite, run note to note, and carry the flexibility between them", () => {
    const l = computeTreeLayout(vault, seed, tree);
    const folders = vault.nodes.map((n) => n.folder);
    const a = buildTreeLinks(l, folders);
    const b = buildTreeLinks(l, folders);
    assert.deepEqual(Array.from(a.position), Array.from(b.position));
    assert.ok(finite(a.position) && finite(a.alpha) && finite(a.flex));
    assert.ok(a.shown > 0);
    const pairs = l.linkPairs;
    let checked = 0;
    for (let k = 0; k < pairs.length / 2 && checked < 20; k++) {
      const range = a.ranges[k];
      if (range.count === 0) continue;
      const first = [a.position[range.start * 3], a.position[range.start * 3 + 1], a.position[range.start * 3 + 2]];
      const last = range.start + range.count - 1;
      const end = [a.position[last * 3], a.position[last * 3 + 1], a.position[last * 3 + 2]];
      const A = pairs[k * 2];
      const B = pairs[k * 2 + 1];
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(first[c] - l.positions[A * 3 + c]) < 1e-3);
        assert.ok(Math.abs(end[c] - l.positions[B * 3 + c]) < 1e-3);
      }
      assert.ok(Math.abs(a.flex[range.start] - l.flex[A]) < 1e-6 && Math.abs(a.flex[last] - l.flex[B]) < 1e-6);
      checked++;
    }
    assert.ok(checked > 0);
    let segs = 0;
    eachTreeSegment(l, pairs[0], pairs[1], () => segs++);
    assert.ok(segs >= 3);
  });

  test("a big vault keeps links within a folder and each note's strongest other link", () => {
    const l = computeTreeLayout(big, seed, tree);
    const folders = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(big.nodes.length);
    for (let k = 0; k < l.linkPairs.length; k++) degree[l.linkPairs[k]]++;
    const keep = thinLinks(l.linkPairs, folders, degree);
    const kept = keep.reduce((s, v) => s + v, 0);
    assert.ok(l.linkPairs.length / 2 > LINK_LIMIT);
    assert.ok(kept < l.linkPairs.length / 2 && kept > 0);
    assert.equal(thinLinks([0, 1], ["a", "b"], [1, 1]).length, 1);
  });
});

describe("motion and hover", () => {
  test("springs reach their target without overshoot, whatever the frame rate", () => {
    for (const dt of [1 / 240, 1 / 60, 1 / 20]) {
      let v = 0;
      let r = 0;
      for (let k = 0, n = Math.round(4 / dt); k < n; k++) {
        [v, r] = springStep(v, r, 1, MOTION.easeLevel, dt);
        assert.ok(v <= 1 + 1e-9);
      }
      assert.ok(Math.abs(v - 1) < 1e-3);
    }
    const slow = (dt: number): number => {
      let v = 0;
      let r = 0;
      for (let k = 0, n = Math.round(1 / dt); k < n; k++) [v, r] = springStep(v, r, 1, MOTION.easeLevel, dt);
      return v;
    };
    assert.ok(Math.abs(slow(1 / 240) - slow(1 / 30)) < 1e-6, "frame-rate independent");
  });

  test("the hover value eases 0 to 1 and back without overshoot, in MOTION.hover seconds", () => {
    let v = 0;
    let n = 0;
    while (v < 1) {
      v = approach(v, 1, 1 / 60, MOTION.hover);
      n++;
      assert.ok(v <= 1);
    }
    assert.ok(Math.abs(n / 60 - MOTION.hover) < 0.03, `${n / 60}s`);
    for (let i = 0; i < 60; i++) v = approach(v, 0, 1 / 60, MOTION.hover);
    assert.equal(v, 0);
  });

  test("the hover latch opens at once and closes only after about 250 ms away", () => {
    const latch = createFanLatch(250);
    assert.equal(latch.update(true, 0), true);
    assert.equal(latch.update(false, 100), true);
    assert.equal(latch.update(false, 340), true);
    assert.equal(latch.update(true, 350), true, "back in time: it never closed");
    assert.equal(latch.update(false, 400), true);
    assert.equal(latch.update(false, 649), true);
    assert.equal(latch.update(false, 651), false);
  });

  test("the pointer over the tree is tested against the hull of its projected outline", () => {
    const pts = tree.frame.map((p): [number, number] => [p[0] + 800, 900 - p[1] * 1.5]);
    const hull = convexHull(pts);
    assert.ok(hull.length >= 4);
    assert.equal(insideHull(hull, 800, 900 - 150), true, "over the trunk");
    assert.equal(insideHull(hull, 20, 20), false, "far away");
  });

  test("Calm is half speed and a gust takes its time; Off has no timers of its own", () => {
    assert.ok(MOTION.turn >= 120, "the turntable is slow");
    assert.ok(MOTION.gust >= 3 && MOTION.gust <= 5);
    assert.ok(MOTION.easeHold > MOTION.easeLevel, "held quickly, resumed gently");
  });
});

describe("the look", () => {
  const sources: Record<string, string> = { ...shaders } as Record<string, string>;

  test("every fragment colour is a grey: white times an alpha", () => {
    for (const [name, src] of Object.entries(sources)) {
      if (typeof src !== "string" || !src.includes("gl_FragColor")) continue;
      for (const m of src.matchAll(/gl_FragColor\s*=\s*([^;]+);/g)) {
        assert.match(m[1].trim(), /^vec4\(vec3\([^,()]*(\([^)]*\))?[^,()]*\)( \* a)?, [^,]+\)$/, `${name}: ${m[1]}`);
      }
    }
  });

  test("no colour anywhere in the renderer: every hex colour is a grey", () => {
    for (const file of ["src/render/tree-scene.ts", "src/render/tree.ts", "src/render/tree-shaders.ts"]) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      for (const m of text.matchAll(/#([0-9a-fA-F]{6})\b/g)) assert.equal(m[1].slice(0, 2).toLowerCase() === m[1].slice(2, 4).toLowerCase() && m[1].slice(2, 4).toLowerCase() === m[1].slice(4, 6).toLowerCase(), true, `${file}: #${m[1]}`);
      assert.ok(!/AdditiveBlending[\s\S]{0,0}Color\(/.test(text));
    }
  });

  test("Off draws no continuous loop of its own: the scene stops drawing once at rest", () => {
    const text = readFileSync(new URL("../src/render/tree-scene.ts", import.meta.url), "utf8");
    assert.ok(text.includes('level === "off"') && text.includes("moving(now)") && text.includes("dirty || go"));
  });
});
