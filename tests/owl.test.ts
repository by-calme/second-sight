// The Nocturne design: the owl's fields, its solids and hairlines, the note layout, the links and the
// live effect's maths are pure functions of the graph and the vault seed. No browser needed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  BLINK_MS,
  bodySdf,
  breathAt,
  buildOwlLinks,
  CENTER_Y,
  computeOwlLayout,
  CORE_Y,
  FLOOR,
  STUMP,
  EYES,
  TUFTS,
  eyeOpenAt,
  headAngleAt,
  HEAD_REST,
  headSdf,
  LINE_LIFT,
  LINK_LIMIT,
  M,
  makeSchedule,
  NOTE_LIFT,
  owlGeometry,
  posePoint,
  regionAt,
  sdf,
  thinLinks,
  TRACT,
  type OwlLayout,
} from "../src/render/owl.ts";
import * as shaders from "../src/render/owl-shaders.ts";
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

/** A note's position back in metres, and the surface point under it. */
const metres = (layout: OwlLayout, i: number): [number, number, number] => [
  layout.positions[i * 3] / M,
  layout.positions[i * 3 + 1] / M + CENTER_Y,
  layout.positions[i * 3 + 2] / M,
];
const foot = (layout: OwlLayout, i: number): [number, number, number] => {
  const p = metres(layout, i);
  return [0, 1, 2].map((k) => p[k] - layout.normals[i * 3 + k] * NOTE_LIFT) as [number, number, number];
};
const fieldOf = (layout: OwlLayout, i: number, p: number[]): number => (layout.head[i] ? headSdf(p[0], p[1], p[2]) : bodySdf(p[0], p[1], p[2]));

describe("owl", () => {
  test("is a slim perched owl, the head on top, the stump below", () => {
    const geo = owlGeometry();
    for (const mesh of [geo.head, geo.body]) {
      assert.ok(mesh.index.length > 3000);
      for (const v of mesh.pos) assert.ok(Number.isFinite(v));
    }
    const ys = (pos: Float32Array): number[] => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 1; i < pos.length; i += 3) {
        lo = Math.min(lo, pos[i]);
        hi = Math.max(hi, pos[i]);
      }
      return [lo, hi];
    };
    const [, headTop] = ys(geo.head.pos);
    const [bodyLow] = ys(geo.body.pos);
    assert.ok(headTop > 0.55 && headTop < 0.6, `tufts at ${headTop}`);
    assert.ok(bodyLow < -0.1, `the stump's foot at ${bodyLow}`);
    // The feet stand on the branch; the head sits on the body.
    assert.ok(bodySdf(0, 0.2, -0.03) < -0.05, "the body is solid");
    assert.ok(headSdf(0, 0.44, 0) < -0.05, "the head is solid");
  });

  test("solids and hairlines are deterministic and finite; lines sit just above the surface", () => {
    const geo = owlGeometry();
    for (const lines of [geo.headLines, geo.bodyLines, geo.eyes]) {
      assert.ok(lines.pos.length > 0);
      assert.equal(lines.pos.length / 3, lines.alpha.length);
      for (const v of lines.pos) assert.ok(Number.isFinite(v));
      for (const a of lines.alpha) assert.ok(a > 0 && a <= 1);
    }
    // The structure layer still has faint lines among the dense bright flow.
    const faint = [...geo.bodyLines.alpha].filter((a) => a <= 0.12).length / geo.bodyLines.alpha.length;
    assert.ok(faint > 0.01, `${faint}`);
    // Projected lines hug the surface of their own solid.
    for (const [lines, f] of [[geo.headLines, headSdf], [geo.bodyLines, bodySdf]] as const) {
      let near = 0;
      const step = Math.max(1, Math.floor(lines.pos.length / 3 / 600));
      let n = 0;
      for (let v = 0; v < lines.pos.length / 3; v += step) {
        const d = f(lines.pos[v * 3], lines.pos[v * 3 + 1], lines.pos[v * 3 + 2]);
        n++;
        if (d > -0.0004 && d < LINE_LIFT + 0.0012) near++;
      }
      assert.ok(near / n > 0.9, `${near} of ${n}`);
    }
    // Cached: the same object, so the same bytes.
    assert.equal(owlGeometry(), geo);
  });
});

describe("layout", () => {
  test("is deterministic per seed, and differs between seeds", () => {
    const a = computeOwlLayout(mid, seed);
    const b = computeOwlLayout(mid, seed);
    const c = computeOwlLayout(mid, other);
    assert.deepEqual(a.positions, b.positions);
    assert.deepEqual(a.regionIndex, b.regionIndex);
    assert.notDeepEqual(a.positions, c.positions);
  });

  test("places every note, finite, on or just above the surface, never on the eyes, beak or feet", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeOwlLayout(graph, seed);
      for (let i = 0; i < graph.nodes.length; i++) {
        const p = metres(layout, i);
        for (const v of p) assert.ok(Number.isFinite(v));
        const d = fieldOf(layout, i, p);
        assert.ok(d > NOTE_LIFT - 0.0012 && d < NOTE_LIFT + 0.0012, `note ${i} at ${d}`);
        const f = foot(layout, i);
        const r = regionAt(layout, layout.head[i] === 1, f[0], f[1], f[2]);
        assert.ok(r !== null, `note ${i} is on no tract`);
      }
    }
  });

  test("folders sit in contiguous regions; the biggest folder gets the biggest region", () => {
    const geo = owlGeometry();
    for (const graph of [vault, mid, big]) {
      const layout = computeOwlLayout(graph, seed);
      const { regions } = layout;
      assert.ok(regions.length > 0);
      for (let i = 0; i < graph.nodes.length; i++) {
        const r = layout.regionIndex[i];
        const f = foot(layout, i);
        if (r < 0) {
          assert.equal(regionAt(layout, false, f[0], f[1], f[2]), -1, `core note ${i} is off the centre line`);
          assert.ok(Math.abs(f[0]) <= layout.core + 0.004 && f[1] > CORE_Y[0] - 0.01 && f[1] < CORE_Y[1] + 0.01 && f[2] > 0);
          continue;
        }
        assert.equal(regions[r].folder, graph.nodes[i].folder);
        assert.equal(regions[r].head, layout.head[i] === 1);
        assert.equal(regionAt(layout, layout.head[i] === 1, f[0], f[1], f[2]), r, `note ${i} is outside its folder's region`);
      }
      // Each region is one piece: its mesh vertices form one connected patch (a few strays allowed).
      for (const head of [true, false]) {
        const mesh = head ? geo.head : geo.body;
        const vertices = mesh.pos.length / 3;
        const label = new Int32Array(vertices);
        for (let v = 0; v < vertices; v++) label[v] = regionAt(layout, head, mesh.pos[v * 3], mesh.pos[v * 3 + 1], mesh.pos[v * 3 + 2]) ?? -2;
        const parent = new Int32Array(vertices).map((_, i) => i);
        const find = (i: number): number => {
          while (parent[i] !== i) i = parent[i] = parent[parent[i]];
          return i;
        };
        for (let t = 0; t < mesh.index.length; t += 3) {
          for (const [a, b] of [[mesh.index[t], mesh.index[t + 1]], [mesh.index[t + 1], mesh.index[t + 2]], [mesh.index[t + 2], mesh.index[t]]]) {
            if (label[a] === label[b]) parent[find(a)] = find(b);
          }
        }
        for (let r = 0; r < regions.length; r++) {
          if (regions[r].head !== head) continue;
          const sizes = new Map<number, number>();
          for (let v = 0; v < vertices; v++) if (label[v] === r) sizes.set(find(v), (sizes.get(find(v)) ?? 0) + 1);
          const parts = [...sizes.values()].sort((a, b) => b - a);
          const total = parts.reduce((s, p) => s + p, 0);
          assert.ok(total > 0, `region ${regions[r].leaf.name} has no surface`);
          assert.ok(parts[0] >= 0.95 * total, `region ${regions[r].leaf.name} is in pieces: ${parts.slice(0, 4).join(", ")}`);
        }
      }
      const top = regions.reduce((best, r) => (r.count > best.count ? r : best), regions[0]);
      assert.ok(regions.every((r) => r.leaf.area <= top.leaf.area + 1e-9), `${top.folder} is not on the biggest region`);
    }
    // Uncut, the tracts are the eight feather tracts; the biggest leads, and the stump is the smallest of the big ones.
    const few = computeOwlLayout(synthetic(30), seed);
    assert.equal(few.leaves.length, 8);
    for (let k = 1; k < few.leaves.length; k++) assert.ok(few.leaves[k - 1].area >= few.leaves[k].area - 1e-9);
    assert.ok(few.leaves[0].tract !== TRACT.branch, "the stump is not the biggest tract");
  });

  test("the 0-, 1- and 5,000-note cases", () => {
    const none = computeOwlLayout(empty, seed);
    assert.equal(none.positions.length, 0);
    assert.equal(none.regions.length, 0);
    assert.equal(buildOwlLinks(none, []).ranges.length, 0);
    const one = computeOwlLayout(synthetic(1), seed);
    assert.equal(one.positions.length, 3);
    for (const v of one.positions) assert.ok(Number.isFinite(v));
    const many = computeOwlLayout(big, seed);
    assert.equal(many.positions.length, 5000 * 3);
  });

  test("evenly spread: no two notes of a region on top of each other", () => {
    const layout = computeOwlLayout(mid, seed);
    for (let i = 0; i < mid.nodes.length; i += 7) {
      for (let j = 0; j < mid.nodes.length; j++) {
        if (j === i || layout.regionIndex[j] !== layout.regionIndex[i] || layout.regionIndex[i] < 0) continue;
        const a = metres(layout, i), b = metres(layout, j);
        assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.002, `notes ${i} and ${j} overlap`);
      }
    }
  });
});

describe("links", () => {
  test("lift off the owl and never cut through it; head shares run 0..1", () => {
    const layout = computeOwlLayout(vault, seed);
    const buffers = buildOwlLinks(layout, vault.nodes.map((n) => n.folder));
    assert.ok(buffers.position.length > 0);
    for (let v = 0; v < buffers.position.length / 3; v++) {
      const x = buffers.position[v * 3] / M, y = buffers.position[v * 3 + 1] / M + CENTER_Y, z = buffers.position[v * 3 + 2] / M;
      assert.ok(Number.isFinite(x + y + z));
      assert.ok(sdf(x, y, z) > -0.0015, `link vertex ${v} inside the owl`);
      assert.ok(buffers.head[v] >= 0 && buffers.head[v] <= 1);
    }
  });

  test("above 1,500: only links within a folder plus each note's strongest link to another folder", () => {
    const layout = computeOwlLayout(mid, seed);
    const folders = mid.nodes.map((n) => n.folder);
    const pairs = layout.linkPairs;
    const count = pairs.length / 2;
    assert.ok(count > LINK_LIMIT);
    const degree = new Int32Array(folders.length);
    for (const i of pairs) degree[i]++;
    const keep = thinLinks(pairs, folders, degree);
    let kept = 0;
    for (let k = 0; k < count; k++) {
      kept += keep[k];
      if (folders[pairs[k * 2]] === folders[pairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    assert.ok(kept < count);
    const buffers = buildOwlLinks(layout, folders);
    assert.equal(buffers.ranges.length, count);
    assert.equal(buffers.shown, kept);
  });
});

describe("live effect", () => {
  test("head turns, blinks and breath are deterministic, finite, eased and at rest at time 0", () => {
    const a = makeSchedule(seed).at(400);
    const b = makeSchedule(seed).at(400);
    assert.deepEqual(a, b);
    assert.notDeepEqual(makeSchedule(other).at(100).turns, a.turns.slice(0, makeSchedule(other).at(100).turns.length));
    assert.equal(headAngleAt(a, 0), 0);
    assert.equal(eyeOpenAt(a, 0), 1);
    assert.equal(breathAt(0), 0);
    // Turns: every 12-18 s, up to about 70 degrees, smooth (no jumps between 10 ms steps).
    for (let k = 1; k < a.turns.length; k++) {
      const gap = a.turns[k].start - a.turns[k - 1].start;
      assert.ok(gap >= 12 && gap <= 18, `${gap}`);
    }
    for (const t of a.turns) assert.ok(Math.abs(t.angle) <= (71 * Math.PI) / 180 && Math.abs(t.angle) >= (45 * Math.PI) / 180);
    let prev = 0;
    let peak = 0;
    for (let t = 0; t < 120; t += 0.01) {
      const v = headAngleAt(a, t);
      assert.ok(Number.isFinite(v));
      assert.ok(Math.abs(v - prev) < 0.015, `jump at ${t}`);
      peak = Math.max(peak, Math.abs(v));
      prev = v;
    }
    assert.ok(peak > 0.8);
    // Blinks: every 6-9 s, shut in the middle and open again within BLINK_MS.
    for (let k = 1; k < a.blinks.length; k++) {
      const gap = a.blinks[k] - a.blinks[k - 1];
      assert.ok(gap >= 6 && gap <= 9, `${gap}`);
    }
    const s = a.blinks[0];
    assert.ok(eyeOpenAt(a, s + 0.09) < 0.01);
    assert.equal(eyeOpenAt(a, s + BLINK_MS / 1000 + 0.001), 1);
    for (let t = 0; t < 20; t += 0.05) assert.ok(breathAt(t) >= 0 && breathAt(t) <= 1);
  });

  test("the pose moves head notes rigidly about the pivot, and body notes by under a millimetre", () => {
    const layout = computeOwlLayout(vault, seed);
    const out = [0, 0, 0];
    let headSeen = 0;
    for (let i = 0; i < vault.nodes.length; i++) {
      const p = [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];
      posePoint(p[0], p[1], p[2], layout.head[i], 1.2, 1, out);
      assert.ok(out.every(Number.isFinite));
      assert.equal(out[1], p[1]);
      const moved = Math.hypot(out[0] - p[0], out[2] - p[2]) / M;
      if (layout.head[i]) headSeen++;
      else assert.ok(moved < 0.0012, `body note ${i} moved ${moved}`);
    }
    assert.ok(headSeen > 0);
    posePoint(10, 20, 30, 1, 0, 0, out);
    assert.deepEqual(out, [10, 20, 30]);
  });
});

describe("photo form (a white-faced scops owl)", () => {
  test("the head rests turned against the body, to face the opening camera", () => {
    assert.ok(HEAD_REST < -0.5 && HEAD_REST > -1.3, `${HEAD_REST}`);
    // At rest the posed head notes are the layout turned by HEAD_REST about the pivot, the body notes are not.
    const layout = computeOwlLayout(vault, seed);
    const out = [0, 0, 0];
    for (let i = 0; i < vault.nodes.length; i++) {
      const p = [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];
      posePoint(p[0], p[1], p[2], layout.head[i], HEAD_REST, 0, out);
      assert.ok(out.every(Number.isFinite));
      if (!layout.head[i]) assert.equal(out[0], p[0]);
    }
  });

  test("two pointed ear tufts up and out, two forward eyes under the brows, a stump with a rough edge", () => {
    for (const t of TUFTS) {
      assert.ok(t.b[1] > t.a[1] + 0.06, "tufts rise");
      assert.ok(Math.abs(t.b[0]) > Math.abs(t.a[0]), "tufts lean outward");
      assert.ok(t.r2 < t.r1 / 3, "tufts are pointed");
    }
    assert.equal(EYES.length, 2);
    assert.ok(EYES[0].centre[0] < 0 && EYES[1].centre[0] > 0);
    assert.ok(Math.abs(EYES[0].centre[1] - EYES[1].centre[1]) < 1e-9);
    // The stump's top is at FLOOR (rough within a centimetre) and the feet stand on it.
    for (const sx of [-1, 1]) {
      const x = STUMP.c[0] + sx * STUMP.R * 0.9, z = STUMP.c[2];
      assert.ok(bodySdf(x, FLOOR - 0.02, z) < 0, "inside the stump");
      assert.ok(bodySdf(x, FLOOR + 0.03, z) > 0, "above the stump");
    }
  });

  test("the hairlines have bright strokes (the face rim, the eyes, the scapular spots) over a faint structure layer", () => {
    const geo = owlGeometry();
    const bright = (a: Float32Array): number => [...a].filter((v) => v >= 0.5).length;
    assert.ok(bright(geo.headLines.alpha) > 400, `head ${bright(geo.headLines.alpha)}`);
    assert.ok(bright(geo.eyes.alpha) > 200);
    assert.ok(bright(geo.bodyLines.alpha) > 100, `body ${bright(geo.bodyLines.alpha)}`);
    assert.ok([...geo.bodyLines.alpha].some((v) => v <= 0.1));
  });
});

describe("design", () => {
  test("is greys only: shaders write white or grey, region colours are grey", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string") continue;
      for (const m of source.matchAll(/vec3\(([^()]*)\)/g)) {
        const parts = m[1].split(",").map((s) => s.trim());
        if (parts.length === 1) continue;
        if (parts.some((q) => /[a-z]/i.test(q.replace(/^-?[\d.]+$/, "")))) continue; // vector maths, not a colour
        assert.ok(parts.every((q) => q === parts[0]), `${name}: ${m[0]} is not a grey`);
      }
      for (const m of source.matchAll(/gl_FragColor\s*=\s*vec4\(([^;]*)\);/g)) assert.ok(/vec3\(/.test(m[1]), `${name}: ${m[0]}`);
    }
    for (const graph of [vault, big]) {
      for (const anchor of computeOwlLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });

  test('readDesign("owl") === "owl", labelled "Nocturne"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("owl"), "owl");
    assert.equal(designs.DESIGN_LABELS.owl, "Nocturne");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});
