// The Brain layout: a pure function of the graph and the vault seed. No browser needed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import { brainField, buildBrainLinks, computeBrainLayout, crossesMiddle, eachBrainSegment, hidden, type BrainLayout } from "../src/render/brain.ts";
import { buildCortex, CORTEX_POINTS } from "../src/render/brain-cortex.ts";
import { fnv1a } from "../src/render/seed.ts";
import { syntheticSnapshot } from "../dev/synthetic.ts";
import { readVaultSnapshot, TEST_VAULT } from "./helpers.ts";

const seed = fnv1a("a vault name for the tests");
const synthetic = (n: number): GraphData => buildGraph(syntheticSnapshot(n));
const empty: GraphData = { nodes: [], links: [], folders: [], tags: [] };

function note(layout: BrainLayout, i: number): [number, number, number] {
  return [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];
}

/** Share of filed notes that are nearer the centre of their own folder than to any other folder's. */
function nearestOwnCentre(layout: BrainLayout, graph: GraphData): number {
  const sums = layout.regions.map(() => [0, 0, 0, 0]);
  graph.nodes.forEach((_, i) => {
    const r = layout.regionIndex[i];
    if (r < 0) return;
    const p = note(layout, i);
    for (let c = 0; c < 3; c++) sums[r][c] += p[c];
    sums[r][3]++;
  });
  const centres = sums.map(([x, y, z, k]) => [x / k, y / k, z / k]);
  let good = 0;
  let total = 0;
  graph.nodes.forEach((_, i) => {
    const r = layout.regionIndex[i];
    if (r < 0) return;
    const p = note(layout, i);
    let best = -1;
    let bestD = Infinity;
    centres.forEach((c, k) => {
      const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    });
    total++;
    if (best === r) good++;
  });
  return total === 0 ? 1 : good / total;
}

describe("computeBrainLayout", () => {
  const graph = synthetic(400);
  const layout = computeBrainLayout(graph, seed);

  test("is deterministic for a seed, and different for another", () => {
    const again = computeBrainLayout(graph, seed);
    assert.deepEqual(Array.from(again.positions), Array.from(layout.positions));
    assert.deepEqual(Array.from(again.regionIndex), Array.from(layout.regionIndex));
    assert.deepEqual(again.anchors, layout.anchors);
    const other = computeBrainLayout(graph, fnv1a("another vault"));
    assert.notDeepEqual(Array.from(other.positions), Array.from(layout.positions));
  });

  test("places every note: finite numbers, distinct places, a normal and a size each", () => {
    assert.equal(layout.positions.length, graph.nodes.length * 3);
    for (const array of [layout.positions, layout.normals, layout.sizes, layout.bright]) {
      for (const v of array) assert.ok(Number.isFinite(v));
    }
    const seen = new Set<string>();
    graph.nodes.forEach((_, i) => {
      const key = note(layout, i).map((v) => v.toFixed(3)).join(",");
      assert.ok(!seen.has(key), `two notes share ${key}`);
      seen.add(key);
      assert.ok(Math.hypot(layout.normals[i * 3], layout.normals[i * 3 + 1], layout.normals[i * 3 + 2]) > 0.99);
    });
  });

  test("keeps every note inside the brain's bounds and silhouette", () => {
    const { min, max } = layout.bounds;
    graph.nodes.forEach((_, i) => {
      const p = note(layout, i);
      for (let c = 0; c < 3; c++) assert.ok(p[c] >= min[c] - 1e-3 && p[c] <= max[c] + 1e-3, `note ${i} axis ${c}`);
      assert.ok(layout.inside(...p) <= 1.0005, `note ${i} is outside the silhouette (${layout.inside(...p)})`);
    });
    // Everything lies in the sphere the contract calls the radius.
    graph.nodes.forEach((_, i) => assert.ok(Math.hypot(...note(layout, i)) <= layout.radius * 1.001));
  });

  test("is shaped like a brain: length 1 : width 0.85 : height 0.79 (brainstem included)", () => {
    const { min, max } = layout.bounds;
    const length = max[2] - min[2];
    const width = (max[0] - min[0]) / length;
    const height = (max[1] - min[1]) / length;
    assert.ok(Math.abs(width - 0.85) < 0.04, `width ${width.toFixed(3)}`);
    assert.ok(Math.abs(height - 0.79) < 0.04, `height ${height.toFixed(3)}`);
    assert.ok(Math.abs(length - layout.length) / layout.length < 0.02);
  });

  test("has a longitudinal fissure between two hemispheres", () => {
    // Notes sit on both sides of the midline, and the groove floor is well below the crown.
    const sides = new Set(Array.from(layout.side));
    assert.ok(sides.has(-1) && sides.has(1));
    const floor = layout.fissureFloor(0);
    assert.ok(Number.isFinite(floor));
    assert.ok(layout.bounds.max[1] - floor > 0.08 * layout.length, "the groove is deep enough to see");
  });

  test("gives each folder one compact patch, bigger folders bigger areas", () => {
    assert.ok(nearestOwnCentre(layout, graph) >= 0.75, `nearest own centre: ${nearestOwnCentre(layout, graph).toFixed(2)}`);
    const area = new Map<number, number>();
    for (const r of layout.atlas.region) if (r >= 0) area.set(r, (area.get(r) ?? 0) + 1);
    // Regions are ordered biggest folder first: areas follow the counts, within a margin.
    const regions = layout.regions;
    for (let a = 0; a < regions.length; a++) {
      for (let b = a + 1; b < regions.length; b++) {
        if (regions[a].count >= 2.5 * regions[b].count) {
          assert.ok((area.get(a) ?? 0) > (area.get(b) ?? 0), `${regions[a].folder} (${regions[a].count}) vs ${regions[b].folder} (${regions[b].count})`);
        }
      }
    }
  });

  test("puts unfiled notes in the core, along the midline and brainstem", () => {
    const core = graph.nodes.map((_, i) => i).filter((i) => layout.isRoot[i]);
    assert.ok(core.length > 0);
    for (const i of core) {
      assert.equal(layout.regionIndex[i], -1);
      const [x] = note(layout, i);
      assert.ok(Math.abs(x) < 0.12 * layout.length, `core note ${i} is ${(x / layout.length).toFixed(3)} L from the midline`);
    }
    assert.equal(layout.anchors[0].folder, "");
    assert.equal(layout.anchors[0].label, "Core");
  });

  test("hands the UI greys only", () => {
    for (const a of layout.anchors) {
      assert.match(a.color, /^#([0-9a-f]{2})\1\1$/, `${a.label}: ${a.color}`);
      assert.ok(a.position.every(Number.isFinite));
      assert.equal(a.label, a.folder === "" ? "Core" : a.folder);
    }
  });

  test("draws links as finite curves; those between hemispheres pass the midline under the fissure", () => {
    const folders = graph.nodes.map((n) => n.folder);
    const buffers = buildBrainLinks(layout, folders);
    assert.equal(buffers.ranges.length, layout.linkPairs.length / 2);
    for (const v of buffers.position) assert.ok(Number.isFinite(v));
    for (const a of buffers.alpha) assert.ok(a > 0 && a <= 0.45);
    let crossings = 0;
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      const [a, b] = [layout.linkPairs[k], layout.linkPairs[k + 1]];
      if (!crossesMiddle(layout, a, b)) continue;
      crossings++;
      let nearest = Infinity;
      let highest = -Infinity;
      let atMiddle: [number, number, number] = [0, 0, 0];
      eachBrainSegment(layout, a, b, (p, q) => {
        for (const v of [p, q]) {
          if (Math.abs(v[0]) < nearest) {
            nearest = Math.abs(v[0]);
            atMiddle = [v[0], v[1], v[2]];
          }
          highest = Math.max(highest, v[1]);
        }
      });
      assert.ok(nearest < 0.01 * layout.length, "the arc crosses the middle");
      // At the midline the arc runs under the floor of the groove, not over the top of the brain...
      const floor = layout.fissureFloor(atMiddle[2]);
      if (Number.isFinite(floor)) assert.ok(atMiddle[1] <= floor + 1e-3, `crosses at ${atMiddle[1]}, floor ${floor}`);
      // ...and it never rises above the crown of the brain.
      assert.ok(highest <= layout.bounds.max[1] + 1e-3);
    }
    assert.ok(crossings > 0);
  });

  test("has the anatomy: a temporal lobe, a cerebellum and a brainstem, each on the surface", () => {
    const parts = new Set(Array.from(layout.atlas.part));
    for (const p of [0, 1, 2, 3, 4, 5, 6]) assert.ok(parts.has(p), `atlas part ${p}`);
    const f = layout.field;
    // The cerebellum sits behind and below the cerebrum; the brainstem under the middle.
    assert.equal(f.part(0.1, -0.24, -0.29 - 0.12), 2);
    assert.equal(f.part(0, -0.36, 0.02), 3);
  });

  test("hides the far side: a ray through the brain is blocked, one past it is not", () => {
    const occ = layout.field.occluders;
    assert.ok(occ.length > 0 && occ.length <= 10);
    // From far out on +X, the outermost point of the left hemisphere is visible, the right one's is not.
    const f = layout.field;
    const out = new Float64Array(6);
    let most: number[] = [0, 0, 0];
    let least: number[] = [0, 0, 0];
    const rnd = (() => {
      let s = 7;
      return () => ((s = (s * 16807) % 2147483647) / 2147483647);
    })();
    for (let k = 0; k < 4000; k++) {
      if (!f.sample(rnd, out)) continue;
      if (Math.abs(out[1] - 0.05) > 0.05 || Math.abs(out[2]) > 0.1) continue;
      if (out[0] > most[0]) most = [out[0], out[1], out[2]];
      if (out[0] < least[0]) least = [out[0], out[1], out[2]];
    }
    assert.ok(most[0] > 0.3 && least[0] < -0.3);
    assert.equal(hidden(occ, most[0], most[1], most[2], 5, most[1], most[2]), false);
    assert.equal(hidden(occ, least[0], least[1], least[2], 5, least[1], least[2]), true);
    assert.equal(hidden(occ, 0, 0.9, 0, 5, 0.9, 0), false);
  });
});

describe("buildCortex", () => {
  const field = brainField(seed);
  const cortex = buildCortex(field, seed);

  test("is a fixed number of points, whatever the vault", () => {
    assert.equal(cortex.count, CORTEX_POINTS);
    assert.ok(CORTEX_POINTS >= 60_000 && CORTEX_POINTS <= 120_000);
    assert.equal(cortex.positions.length, CORTEX_POINTS * 3);
    assert.equal(cortex.normals.length, CORTEX_POINTS * 3);
    assert.equal(cortex.base.length, CORTEX_POINTS * 3);
    assert.equal(cortex.tone.length, CORTEX_POINTS);
    const other = buildCortex(brainField(fnv1a("another vault")), fnv1a("another vault"));
    assert.equal(other.count, CORTEX_POINTS);
  });

  test("is finite, on the surface and grey", () => {
    for (const v of cortex.positions) assert.ok(Number.isFinite(v));
    for (const t of cortex.tone) assert.ok(Number.isFinite(t) && t >= 0 && t <= 1, `tone ${t}`);
    for (let i = 0; i < cortex.count; i += 97) {
      const d = field.sdf(cortex.positions[i * 3], cortex.positions[i * 3 + 1], cortex.positions[i * 3 + 2]);
      assert.ok(Math.abs(d) < 0.03, `point ${i} is ${d.toFixed(4)} from the surface`);
    }
  });

  test("is deterministic for a seed, and different for another", () => {
    // The cloud is cached per seed: building another seed in between makes the second build a fresh one.
    const again = buildCortex(brainField(seed), seed, CORTEX_POINTS - 1);
    const other = buildCortex(brainField(fnv1a("another vault")), fnv1a("another vault"), CORTEX_POINTS - 1);
    const fresh = buildCortex(brainField(seed), seed, CORTEX_POINTS - 1);
    assert.notEqual(fresh, again);
    assert.deepEqual(Array.from(fresh.positions), Array.from(again.positions));
    assert.deepEqual(Array.from(fresh.normals), Array.from(again.normals));
    assert.deepEqual(Array.from(fresh.tone), Array.from(again.tone));
    assert.notDeepEqual(Array.from(other.positions.slice(0, 300)), Array.from(again.positions.slice(0, 300)));
  });

  test("covers both hemispheres, the temporal lobe, the cerebellum and the brainstem", () => {
    const seen = [0, 0, 0, 0];
    let left = 0;
    for (let i = 0; i < cortex.count; i += 7) {
      const x = cortex.positions[i * 3];
      seen[field.part(x, cortex.positions[i * 3 + 1], cortex.positions[i * 3 + 2])]++;
      if (x > 0) left++;
    }
    for (const k of seen) assert.ok(k > 0);
    assert.ok(Math.abs(left / (cortex.count / 7) - 0.5) < 0.05, "mirrored hemispheres");
  });
});

describe("computeBrainLayout on the test vault", () => {
  const snapshot = readVaultSnapshot(TEST_VAULT);
  const graph = buildGraph(snapshot);
  const layout = computeBrainLayout(graph, seed);

  test("lays out all of it, with one patch per folder", () => {
    assert.equal(layout.positions.length, graph.nodes.length * 3);
    for (const v of layout.positions) assert.ok(Number.isFinite(v));
    const folders = new Set(graph.nodes.filter((n) => !layout.isRoot[graph.nodes.indexOf(n)]).map((n) => n.folder));
    assert.equal(layout.regions.length, folders.size);
    assert.ok(nearestOwnCentre(layout, graph) >= 0.75);
  });
});

describe("computeBrainLayout at the edges", () => {
  test("0 notes: no positions, but the brain's structure is still there", () => {
    const l = computeBrainLayout(empty, seed);
    assert.equal(l.positions.length, 0);
    assert.equal(l.regions.length, 0);
    assert.equal(l.anchors.length, 0);
    assert.equal(l.radius, 100);
    assert.ok(l.field.area > 0, "the brain's surface is still there");
    assert.equal(buildBrainLinks(l, []).ranges.length, 0);
    assert.ok(l.atlas.region.every((r) => r === -2));
  });

  test("1 note: one finite place on the brain", () => {
    const g = synthetic(1);
    const l = computeBrainLayout(g, seed);
    assert.equal(g.nodes.length, 1);
    assert.equal(l.positions.length, 3);
    for (const v of l.positions) assert.ok(Number.isFinite(v));
    assert.ok(l.inside(...note(l, 0)) <= 1.0005);
    assert.equal(l.regions.length, 1);
    assert.equal(l.regionIndex[0], 0);
  });

  test("a vault of one folder and a vault with no folders", () => {
    const one: GraphData = buildGraph({ files: ["Only/a.md", "Only/b.md", "Only/c.md"].map((path) => ({ path, tags: [] })), resolvedLinks: { "Only/a.md": { "Only/b.md": 1 } } });
    const flat: GraphData = buildGraph({ files: ["a.md", "b.md", "c.md", "d.md"].map((path) => ({ path, tags: [] })), resolvedLinks: {} });
    for (const g of [one, flat]) {
      const l = computeBrainLayout(g, seed);
      assert.equal(l.positions.length, g.nodes.length * 3);
      for (const v of l.positions) assert.ok(Number.isFinite(v));
      g.nodes.forEach((_, i) => assert.ok(l.inside(...note(l, i)) <= 1.0005));
      assert.ok(l.regions.length >= 1);
    }
  });

  test("5,000 notes: all placed inside the brain, patches intact, and quick enough", () => {
    const g = synthetic(5000);
    const t0 = performance.now();
    const l = computeBrainLayout(g, seed);
    const ms = performance.now() - t0;
    const links = buildBrainLinks(l, g.nodes.map((n) => n.folder));
    console.log(`computeBrainLayout 5000 notes: ${ms.toFixed(0)} ms, ${links.ranges.length} links`);
    assert.equal(l.positions.length, 5000 * 3);
    for (const v of l.positions) assert.ok(Number.isFinite(v));
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const p = note(l, i);
      assert.ok(l.inside(...p) <= 1.0005, `note ${i}: ${l.inside(...p)}`);
      seen.add(p.map((v) => v.toFixed(2)).join(","));
    }
    assert.ok(seen.size > 4990, "notes keep their own places");
    assert.ok(nearestOwnCentre(l, g) >= 0.75);
    assert.ok(Math.abs(l.radius - 100 * Math.sqrt(5000 / 300)) < 1e-6);
    assert.ok(ms < 4000, `${ms.toFixed(0)} ms`);
    for (const v of links.position) assert.ok(Number.isFinite(v));
  });
});
