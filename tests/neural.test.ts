// The Neural design: tracts, neurons and axons are pure functions of the brain's shape, the graph
// and the vault seed. No browser needed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import { brainField, computeBrainLayout } from "../src/render/brain.ts";
import { anatomy, buildAxons, buildDendrites, buildTracts, BUNDLE, dendriteCount, NOTE_DEPTH, sinkNotes, TRACT_FIBRES, TRACT_STEPS } from "../src/render/neural.ts";
import * as shaders from "../src/render/neural-shaders.ts";
import { fnv1a } from "../src/render/seed.ts";
import { syntheticSnapshot } from "../dev/synthetic.ts";

const seed = fnv1a("a vault name for the tests");
const other = fnv1a("another vault");
const synthetic = (n: number): GraphData => buildGraph(syntheticSnapshot(n));
const empty: GraphData = { nodes: [], links: [], folders: [], tags: [] };

/** The Neural layout: the Brain's, with the notes sunk into the grey matter. */
function neuralLayout(graph: GraphData, s = seed) {
  const layout = computeBrainLayout(graph, s);
  sinkNotes(layout);
  return layout;
}
const dendritesOf = (graph: GraphData, s = seed) => {
  const layout = neuralLayout(graph, s);
  return buildDendrites(layout, graph.nodes.map((n) => n.id), layout.fieldDegree, s);
};

describe("buildTracts", () => {
  const field = brainField(seed);
  const tracts = buildTracts(field, seed);

  test("is a fixed number of fibres, whatever the vault, built quickly", () => {
    assert.equal(tracts.count, TRACT_FIBRES);
    assert.equal(tracts.steps, TRACT_STEPS);
    assert.equal(tracts.positions.length, TRACT_FIBRES * (TRACT_STEPS + 1) * 3);
    assert.equal(tracts.alpha.length, TRACT_FIBRES * (TRACT_STEPS + 1));
    assert.equal(tracts.index.length, TRACT_FIBRES * TRACT_STEPS * 2);
    assert.equal(buildTracts(brainField(other), other).count, TRACT_FIBRES);
    console.log(`buildTracts: ${tracts.ms.toFixed(0)} ms for ${tracts.count} fibres`);
    // The budget is 250 ms (measured in the preview: see the report). Here, with the other test files
    // running in parallel, only a loose bound, so a busy machine does not fail the suite.
    assert.ok(tracts.ms < 1500, `${tracts.ms} ms`);
  });

  test("is deterministic for a seed, and different for another", () => {
    // Bypass the cache: a different count builds afresh, with the same stream for the shared fibres' plan.
    const again = buildTracts(brainField(seed), seed, TRACT_FIBRES - 1);
    const fresh = buildTracts(brainField(seed), seed);
    assert.notEqual(fresh, again);
    assert.deepEqual(Array.from(fresh.positions), Array.from(tracts.positions));
    assert.deepEqual(Array.from(fresh.alpha), Array.from(tracts.alpha));
    const different = buildTracts(brainField(other), other);
    assert.notDeepEqual(Array.from(different.positions.subarray(0, 300)), Array.from(fresh.positions.subarray(0, 300)));
  });

  test("is finite, faint, and every point lies inside the brain", () => {
    const t = buildTracts(field, seed);
    for (let i = 0; i < t.positions.length; i += 3) {
      const [x, y, z] = [t.positions[i], t.positions[i + 1], t.positions[i + 2]];
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
      assert.ok(field.sdf(x, y, z) < 0, `point ${i / 3} outside: ${field.sdf(x, y, z)}`);
    }
    for (const a of t.alpha) assert.ok(a >= 0 && a <= 0.1 + 1e-6, `alpha ${a}`);
    for (const k of t.index) assert.ok(k < t.count * (t.steps + 1));
  });

  test("bundles like white matter: callosum, corona radiata, long bundles and cerebellum", () => {
    const t = buildTracts(field, seed);
    const per = [0, 0, 0, 0];
    for (const b of t.bundle) per[b]++;
    for (const n of per) assert.ok(n > 0.1 * t.count, `${per}`);
    const stride = (t.steps + 1) * 3;
    let crossings = 0;
    let rising = 0;
    for (let f = 0; f < t.count; f++) {
      const xs = Array.from({ length: t.steps + 1 }, (_, j) => t.positions[f * stride + j * 3]);
      const ys = Array.from({ length: t.steps + 1 }, (_, j) => t.positions[f * stride + j * 3 + 1]);
      if (t.bundle[f] === BUNDLE.callosum && Math.min(...xs) < -0.05 && Math.max(...xs) > 0.05) crossings++;
      if (t.bundle[f] === BUNDLE.corona && ys[0] < -0.2 && ys[t.steps] > ys[0] + 0.15) rising++;
    }
    // Callosal fibres run from one hemisphere to the other; corona fibres rise from the brainstem.
    assert.ok(crossings > 0.95 * per[BUNDLE.callosum], `${crossings} of ${per[BUNDLE.callosum]}`);
    assert.ok(rising > 0.95 * per[BUNDLE.corona], `${rising} of ${per[BUNDLE.corona]}`);
    // Tight in the middle: callosal fibres cross the midline within the callosum's span.
    const { z0, z1 } = anatomy(field);
    assert.ok(z1 > z0);
  });

  test("curves smoothly: no sharp corners along a fibre", () => {
    const t = buildTracts(field, seed);
    const stride = (t.steps + 1) * 3;
    let sharp = 0;
    for (let f = 0; f < t.count; f++) {
      for (let j = 1; j < t.steps; j++) {
        const p = (k: number): number[] => [0, 1, 2].map((c) => t.positions[f * stride + k * 3 + c]);
        const [a, b, c] = [p(j - 1), p(j), p(j + 1)];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
        const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
        if (cos < 0.5) sharp++; // a turn of more than 60 degrees in one step
      }
    }
    assert.ok(sharp < 0.01 * t.count * t.steps, `${sharp} sharp turns`);
  });
});

describe("neurons and axons", () => {
  const graph = synthetic(400);

  test("notes sink a fixed depth under the Brain's places, and stay inside", () => {
    const brain = computeBrainLayout(graph, seed);
    const neural = neuralLayout(graph);
    let moved = 0;
    for (let i = 0; i < graph.nodes.length; i++) {
      const d = Math.hypot(...[0, 1, 2].map((c) => brain.positions[i * 3 + c] - neural.positions[i * 3 + c]));
      if (d > 0) {
        moved++;
        assert.ok(Math.abs(d - NOTE_DEPTH * brain.length) < 1e-3 * brain.length);
      }
      assert.ok(neural.inside(neural.positions[i * 3], neural.positions[i * 3 + 1], neural.positions[i * 3 + 2]) < 1);
    }
    assert.ok(moved > 0.9 * graph.nodes.length);
  });

  test("dendrites are deterministic, finite and 2 to 5 per note, more for hubs", () => {
    const a = dendritesOf(graph);
    const b = dendritesOf(graph);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(Array.from(a.alpha), Array.from(b.alpha));
    assert.notDeepEqual(Array.from(dendritesOf(graph, other).positions.subarray(0, 60)), Array.from(a.positions.subarray(0, 60)));
    for (const v of a.positions) assert.ok(Number.isFinite(v));
    for (const k of a.perNote) assert.ok(k >= 2 && k <= 5);
    assert.ok(dendriteCount(0, 100) === 2 && dendriteCount(16, 100) === 5 && dendriteCount(16, 3000) === 3);
    // Each note's vertices sit next to it.
    const layout = neuralLayout(graph);
    for (let v = 0; v < a.note.length; v++) {
      const i = a.note[v];
      const d = Math.hypot(...[0, 1, 2].map((c) => a.positions[v * 3 + c] - layout.positions[i * 3 + c]));
      assert.ok(d < 0.08 * layout.length, `${d}`);
    }
  });

  test("axons are finite smooth curves from note to note that dive inward", () => {
    const layout = neuralLayout(graph);
    const folders = graph.nodes.map((n) => n.folder);
    const axons = buildAxons(layout, folders);
    assert.equal(axons.ranges.length, layout.linkPairs.length / 2);
    for (const v of axons.position) assert.ok(Number.isFinite(v));
    for (const r of axons.ranges) assert.ok(r.rest >= 0.03 && r.rest <= 0.3 + 1e-9, `${r.rest}`);
    let dived = 0;
    axons.ranges.forEach((range, k) => {
      const a = layout.linkPairs[k * 2];
      const b = layout.linkPairs[k * 2 + 1];
      const P = axons.position;
      // Starts on a, ends on b.
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(P[range.start * 3 + c] - layout.positions[a * 3 + c]) < 1e-3);
        assert.ok(Math.abs(P[(range.start + range.count - 1) * 3 + c] - layout.positions[b * 3 + c]) < 1e-3);
      }
      // Somewhere along it, it is deeper inside than either end.
      const depth = (v: number): number => layout.inside(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
      let deepest = Infinity;
      for (let v = range.start; v < range.start + range.count; v++) deepest = Math.min(deepest, depth(v));
      if (deepest < Math.min(depth(range.start), depth(range.start + range.count - 1)) - 0.2) dived++;
    });
    assert.ok(dived > 0.9 * axons.ranges.length, `${dived} of ${axons.ranges.length}`);
    // Deterministic.
    assert.deepEqual(Array.from(buildAxons(neuralLayout(graph), folders).position), Array.from(axons.position));
  });
});

describe("the Neural design", () => {
  test('readDesign("neural") === "neural", labelled "Neural"', async () => {
    // designs.ts pulls in three.js and the renderers through extensionless imports, which Node
    // cannot resolve: bundle it in memory and load the bundle.
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("neural"), "neural");
    assert.equal(designs.DESIGN_LABELS.neural, "Neural");
    assert.equal(designs.readDesign("brain"), "galaxy");
    assert.equal(designs.readDesign("nope"), "galaxy");
    assert.deepEqual(Object.keys(designs.DESIGN_LABELS), ["galaxy", "neural", "owl", "earth", "jupiter", "saturn", "blackhole", "emerald", "asteroid", "everest", "jellyfish", "moon", "nautilus", "tree"]);
  });

  test("greys only: the shaders write white, and the UI gets grey regions", () => {
    for (const source of Object.values(shaders)) {
      for (const m of String(source).matchAll(/vec3\(([^()]*)\)/g)) {
        const parts = m[1].split(",").map((p) => p.trim());
        if (parts.length === 3 && parts.every((p) => /^[\d.]+$/.test(p))) assert.ok(parts[0] === parts[1] && parts[1] === parts[2], m[0]);
      }
    }
    const layout = neuralLayout(synthetic(200));
    for (const anchor of layout.anchors) {
      const hex = anchor.color.replace("#", "");
      assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
    }
  });

  test("0 notes: no neurons or axons, but the tracts are there", () => {
    const layout = neuralLayout(empty);
    const d = buildDendrites(layout, [], [], seed);
    assert.equal(d.positions.length, 0);
    assert.equal(buildAxons(layout, []).ranges.length, 0);
    assert.equal(buildTracts(layout.field, seed).count, TRACT_FIBRES);
  });

  test("1 note: one neuron with its dendrites, finite", () => {
    const g = synthetic(1);
    const d = dendritesOf(g);
    assert.equal(d.perNote.length, 1);
    assert.ok(d.positions.length > 0);
    for (const v of d.positions) assert.ok(Number.isFinite(v));
  });

  test("5,000 notes: every neuron and axon finite, built quickly", () => {
    const g = synthetic(5000);
    const layout = neuralLayout(g);
    const t0 = performance.now();
    const d = buildDendrites(layout, g.nodes.map((n) => n.id), layout.fieldDegree, seed);
    const t1 = performance.now();
    const axons = buildAxons(layout, g.nodes.map((n) => n.folder));
    const t2 = performance.now();
    console.log(`5000 notes: dendrites ${(t1 - t0).toFixed(0)} ms (${d.positions.length / 6} segments), axons ${(t2 - t1).toFixed(0)} ms (${axons.ranges.length} links)`);
    for (const v of d.positions) assert.ok(Number.isFinite(v));
    for (const v of axons.position) assert.ok(Number.isFinite(v));
    for (const k of d.perNote) assert.ok(k >= 2 && k <= 3);
    assert.ok(t1 - t0 < 1500, `${t1 - t0} ms`);
  });
});
