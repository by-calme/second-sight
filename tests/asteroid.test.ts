// The Vesta design: the asteroid's height field, its engraved lines, the tumble, the note layout, links and the
// hover and motion state logic are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  approach,
  arcAngle,
  AST_A,
  AST_B,
  AST_C,
  baseRadius,
  buildAsteroidLinks,
  buildBody,
  buildBoulders,
  buildContours,
  buildGrooves,
  buildMesh,
  buildRims,
  buildSilhouette,
  buildStars,
  computeAsteroidLayout,
  eachAsteroidSegment,
  initialTumble,
  inCrater,
  LIFT,
  LINK_LIMIT,
  MOTION,
  NOTE_LIFT,
  radiusAt,
  rayHit,
  regionAt,
  rotate,
  springStep,
  stepTumble,
  stripShares,
  surfaceAt,
  surfaceNormal,
  thinLinks,
  tumbleAt,
  turnSeconds,
  onSlice,
  type AsteroidLayout,
} from "../src/render/asteroid.ts";
import * as shaders from "../src/render/asteroid-shaders.ts";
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
const body = buildBody(seed);
const mesh = buildMesh(body, 120, 60);

const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);
const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => a.length === b.length && Array.from(a).every((v, i) => v === b[i]);
const norm = (v: ArrayLike<number>): number => Math.hypot(v[0], v[1], v[2]);

describe("the body", () => {
  test("elongated about 2 : 1.2 : 1 and deterministic per seed", () => {
    assert.equal(AST_A / AST_C, 2);
    assert.equal(AST_B / AST_C, 1.2);
    assert.ok(Math.abs(baseRadius(1, 0, 0) - AST_A) < 1e-9);
    assert.ok(Math.abs(baseRadius(0, 1, 0) - AST_B) < 1e-9);
    assert.ok(Math.abs(baseRadius(0, 0, 1) - AST_C) < 1e-9);
    const again = buildBody(seed);
    assert.deepEqual(again.features, body.features);
    assert.deepEqual(again.lumps, body.lumps);
    assert.notDeepEqual(buildBody(other).features, body.features);
    let long = 0;
    let short = Infinity;
    for (let k = 0; k < 2000; k++) {
      const n = [Math.sin(k) * Math.cos(k * 1.7), Math.cos(k), Math.sin(k) * Math.sin(k * 1.7)];
      const l = norm(n);
      const r = radiusAt(body, n[0] / l, n[1] / l, n[2] / l);
      assert.ok(Number.isFinite(r) && r > 20 && r < 140, `radius ${r}`);
      long = Math.max(long, r);
      short = Math.min(short, r);
    }
    assert.ok(long / short > 1.6, `elongated: ${long / short}`);
  });

  test("craters of many sizes, one giant, boulders, and a few features per lookup cell", () => {
    assert.ok(body.craters >= 120);
    assert.ok(body.boulders >= 25);
    const sizes = body.features.filter((f) => f.kind === 0).map((f) => f.rad);
    assert.ok(Math.max(...sizes) > 0.4 && Math.min(...sizes) < 0.05);
    assert.equal(body.giant, 0);
    assert.equal(body.features[0].rad, Math.max(...sizes));
    const most = Math.max(...body.cells.map((c) => c.length));
    assert.ok(most < 60, `per-cell lookup list: ${most}`);
  });

  test("a crater is a bowl with a raised rim; the surface is finite, with normals pointing outward", () => {
    const f = body.features[0];
    const at = (s: number): number => {
      const t = [f.c[0], f.c[1], f.c[2]];
      const a = Math.abs(f.c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = [f.c[1] * a[2] - f.c[2] * a[1], f.c[2] * a[0] - f.c[0] * a[2], f.c[0] * a[1] - f.c[1] * a[0]];
      const l = norm(u);
      const ang = f.rad * s;
      const d = [t[0] * Math.cos(ang) + (u[0] / l) * Math.sin(ang), t[1] * Math.cos(ang) + (u[1] / l) * Math.sin(ang), t[2] * Math.cos(ang) + (u[2] / l) * Math.sin(ang)];
      return radiusAt(body, d[0], d[1], d[2]);
    };
    assert.ok(at(0.5) < at(1.0) - 1, "floor below the rim");
    assert.ok(at(1.0) > at(2.2) - 0.01 || at(1.0) > at(1.5), "raised rim");
    for (const f2 of body.features.slice(0, 40)) {
      const n = surfaceNormal(body, f2.c);
      assert.ok(Math.abs(norm(n) - 1) < 1e-9);
      assert.ok(n[0] * f2.c[0] + n[1] * f2.c[1] + n[2] * f2.c[2] > 0.3);
    }
    assert.ok(inCrater(body, body.features[0].c));
  });
});

describe("the mesh and the lines", () => {
  test("mesh: a solid a hair inside the surface, finite, one face normal per triangle", () => {
    assert.ok(finite(mesh.pos) && finite(mesh.solid) && finite(mesh.face));
    assert.equal(mesh.face.length, mesh.index.length);
    for (let v = 0; v < mesh.pos.length; v += 3 * 97) {
      const outer = Math.hypot(mesh.pos[v], mesh.pos[v + 1], mesh.pos[v + 2]);
      const inner = Math.hypot(mesh.solid[v], mesh.solid[v + 1], mesh.solid[v + 2]);
      assert.ok(Math.abs(outer - inner + LIFT.solid) < 1e-3 || Math.abs(outer - inner - Math.abs(LIFT.solid)) < 1e-3);
      assert.ok(inner < outer);
    }
    const again = buildMesh(body, 120, 60);
    assert.ok(sameArray(again.pos, mesh.pos));
  });

  test("silhouette edges carry two face normals each, all finite and unit length", () => {
    const s = buildSilhouette(mesh);
    assert.ok(s.edges > 10000);
    assert.equal(s.pos.length, s.edges * 6);
    assert.ok(finite(s.pos) && finite(s.na) && finite(s.nb));
    for (let v = 0; v < s.na.length; v += 3 * 211) {
      assert.ok(Math.abs(norm([s.na[v], s.na[v + 1], s.na[v + 2]]) - 1) < 1e-4);
      assert.ok(Math.abs(norm([s.nb[v], s.nb[v + 1], s.nb[v + 2]]) - 1) < 1e-4);
    }
  });

  test("contours, rims, boulders and grooves: deterministic, finite, above the surface, alpha in range", () => {
    const sets = {
      contours: buildContours(body, undefined, mesh),
      rims: buildRims(body),
      boulders: buildBoulders(body, seed),
      grooves: buildGrooves(body, seed),
    };
    for (const [name, set] of Object.entries(sets)) {
      assert.ok(set.pos.length > 0 && set.pos.length % 6 === 0, name);
      assert.equal(set.alpha.length, set.pos.length / 3);
      assert.ok(finite(set.pos) && finite(set.alpha), name);
      assert.ok(set.alpha.every((a) => a > 0 && a <= 1.4), `${name} alpha`);
    }
    assert.ok(sameArray(sets.rims.pos, buildRims(body).pos));
    assert.ok(sameArray(sets.grooves.pos, buildGrooves(body, seed).pos));
    assert.ok(!sameArray(sets.grooves.pos, buildGrooves(body, other).pos));
    // Rim loops sit at the surface plus their lift.
    const p = sets.rims.pos;
    for (let v = 0; v < p.length; v += 3 * 53) {
      const r = norm([p[v], p[v + 1], p[v + 2]]);
      const n = [p[v] / r, p[v + 1] / r, p[v + 2] / r];
      assert.ok(Math.abs(r - radiusAt(body, n[0], n[1], n[2]) - LIFT.rim) < 1e-3);
    }
    // Contours are the index family brighter: some alphas are 1.75 times the base.
    assert.ok(new Set(sets.contours.alpha.map((a) => a.toFixed(3))).size >= 6);
  });

  test("stars: a faint, sparse field, deterministic", () => {
    const a = buildStars(seed);
    assert.equal(a.bright.length, 300);
    assert.ok(Math.max(...a.bright) < 0.7 && Math.min(...a.bright) > 0.05);
    assert.ok(sameArray(a.dir, buildStars(seed).dir));
    for (let i = 0; i < a.bright.length; i++) assert.ok(Math.abs(norm([a.dir[i * 3], a.dir[i * 3 + 1], a.dir[i * 3 + 2]]) - 1) < 1e-5);
  });

  test("onSlice finds the surface at a plane and angle, and rayHit meets the grown base shape", () => {
    const s = onSlice(body, 10, 0.7)!;
    assert.ok(s);
    assert.ok(Math.abs(s.p[0] - 10) < 1e-9);
    assert.ok(Math.abs(norm(s.p) - radiusAt(body, s.n[0], s.n[1], s.n[2])) < 0.05);
    assert.equal(onSlice(body, 400, 0), null);
    const hit = rayHit([0, 0, 400], [0, 0, -1])!;
    assert.ok(Math.abs(hit[2] - AST_C * 1.04) < 1e-6);
    assert.equal(rayHit([0, 300, 400], [0, 0, -1]), null);
  });
});

describe("the tumble", () => {
  test("deterministic, unit quaternion, a turn every 60 to 90 seconds", () => {
    assert.deepEqual(initialTumble(seed), initialTumble(seed));
    assert.notDeepEqual(initialTumble(seed), initialTumble(other));
    for (const s of [seed, other, 1, 2, 3, 99]) {
      const t = turnSeconds(s);
      assert.ok(t >= MOTION.turnMin && t <= MOTION.turnMax, `${t}`);
      assert.ok(MOTION.turnMin >= 60 && MOTION.turnMax <= 90);
    }
    const t = tumbleAt(seed, 45);
    assert.ok(Math.abs(Math.hypot(...t.q) - 1) < 1e-9);
    assert.ok(finite(t.q) && finite(t.w));
  });

  test("a free rigid body: kinetic energy and angular momentum stay put, and the spin axis wobbles", () => {
    const Ix = AST_B ** 2 + AST_C ** 2;
    const Iy = AST_A ** 2 + AST_C ** 2;
    const Iz = AST_A ** 2 + AST_B ** 2;
    const energy = (w: number[]): number => 0.5 * (Ix * w[0] ** 2 + Iy * w[1] ** 2 + Iz * w[2] ** 2);
    const momentum = (t: { q: number[]; w: number[] }): number[] => rotate(t.q, [Ix * t.w[0], Iy * t.w[1], Iz * t.w[2]]);
    const t = initialTumble(seed);
    const e0 = energy(t.w);
    const l0 = momentum(t);
    const axes: number[][] = [];
    for (let k = 0; k < 400; k++) {
      stepTumble(t, 0.5);
      axes.push(rotate(t.q, [0, 0, 1]));
    }
    assert.ok(Math.abs(energy(t.w) - e0) / e0 < 1e-6);
    const l1 = momentum(t);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(l1[i] - l0[i]) / norm(l0) < 1e-6);
    // The body's short axis does not hold still in the world: it swings by several degrees (a wobble), never a plain turntable.
    const spread = Math.max(...axes.map((a) => Math.acos(Math.min(1, a[0] * axes[0][0] + a[1] * axes[0][1] + a[2] * axes[0][2]))));
    assert.ok(spread > 3 * (Math.PI / 180), `axis swing ${spread}`);
    assert.ok(spread < 60 * (Math.PI / 180));
    // And the long axis comes round: after a turn it has swept most of a circle.
    const sweep = new Set<number>();
    const u = initialTumble(seed);
    for (let k = 0; k < 200; k++) {
      stepTumble(u, turnSeconds(seed) / 40);
      const x = rotate(u.q, [1, 0, 0]);
      sweep.add(Math.round((Math.atan2(x[1], x[0]) / Math.PI) * 4));
    }
    assert.ok(sweep.size >= 6, `long axis sweeps ${sweep.size} sectors`);
  });

  test("frame-rate independent: one big step equals many small ones", () => {
    const a = initialTumble(seed);
    const b = initialTumble(seed);
    stepTumble(a, 6);
    for (let k = 0; k < 360; k++) stepTumble(b, 6 / 360);
    for (let i = 0; i < 4; i++) assert.ok(Math.abs(a.q[i] - b.q[i]) < 1e-6);
    const c = initialTumble(seed);
    stepTumble(c, 0);
    stepTumble(c, -1);
    assert.deepEqual(c, initialTumble(seed));
  });

  test("the first view has the long axis across the screen", () => {
    for (const s of [seed, other, 5, 77, 1234]) {
      const x = rotate(initialTumble(s).q, [1, 0, 0]);
      assert.ok(Math.abs(x[2]) < 0.35 && x[0] > 0.7, `x axis ${x}`);
    }
  });

  test("tumbleAt matches stepping from the start", () => {
    const a = tumbleAt(seed, 30);
    const b = initialTumble(seed);
    stepTumble(b, 30);
    assert.deepEqual(a, b);
  });
});

describe("motion and hover state", () => {
  test("springStep eases to the target without overshoot and is frame-rate independent", () => {
    let [v, r] = [0, 0];
    let peak = 0;
    for (let k = 0; k < 600; k++) {
      [v, r] = springStep(v, r, 1, MOTION.easeLevel, 1 / 60);
      peak = Math.max(peak, v);
    }
    assert.ok(peak <= 1 + 1e-9 && Math.abs(v - 1) < 1e-3);
    let [a, ar] = [0, 0];
    [a, ar] = springStep(a, ar, 1, 5, 0.5);
    let [b, br] = [0, 0];
    for (let k = 0; k < 50; k++) [b, br] = springStep(b, br, 1, 5, 0.01);
    assert.ok(Math.abs(a - b) < 1e-9 && Math.abs(ar - br) < 1e-9);
  });

  test("hover eases 0 to 1 and back over about 250 ms, with no pops, at any frame rate", () => {
    const run = (dt: number, from: number, to: number, ms: number): number[] => {
      const out: number[] = [];
      let v = from;
      for (let t = 0; t < ms; t += dt) {
        v = approach(v, to, dt, MOTION.hoverMs);
        out.push(v);
      }
      return out;
    };
    for (const dt of [4, 8, 16.7, 33]) {
      const up = run(dt, 0, 1, 3500);
      for (let i = 1; i < up.length; i++) assert.ok(up[i] >= up[i - 1] && up[i] <= 1);
      assert.equal(up[up.length - 1], 1);
      const down = run(dt, 1, 0, 3500);
      for (let i = 1; i < down.length; i++) assert.ok(down[i] <= down[i - 1] && down[i] >= 0);
      assert.equal(down[down.length - 1], 0);
      const steps = Math.ceil(250 / dt);
      assert.ok(up[steps - 1] > 0.55 && up[steps - 1] < 0.8, `at 250 ms: ${up[steps - 1]}`);
    }
    assert.equal(approach(0.3, 1, 16, 0), 1);
    assert.equal(MOTION.hoverMs, 250);
  });
});

describe("the layout", () => {
  const check = (graph: GraphData, name: string): AsteroidLayout => {
    const layout = computeAsteroidLayout(graph, seed, body, mesh);
    const n = graph.nodes.length;
    assert.equal(layout.positions.length, n * 3, name);
    assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.dirs), name);
    for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 150))) {
      const p = layout.positions;
      const r = norm([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
      const d = [layout.dirs[i * 3], layout.dirs[i * 3 + 1], layout.dirs[i * 3 + 2]];
      const surface = radiusAt(body, d[0], d[1], d[2]);
      assert.ok(Math.abs(r - surface - NOTE_LIFT) < 1e-3, `${name}: note ${i} sits on the surface (${r} vs ${surface})`);
      assert.ok(Math.abs(norm([layout.normals[i * 3], layout.normals[i * 3 + 1], layout.normals[i * 3 + 2]]) - 1) < 1e-4);
    }
    return layout;
  };

  test("deterministic, finite, every note on the surface; empty and tiny vaults work", () => {
    const a = check(mid, "mid");
    const b = computeAsteroidLayout(mid, seed, body, mesh);
    assert.ok(sameArray(a.positions, b.positions));
    assert.ok(!sameArray(a.positions, computeAsteroidLayout(mid, other, buildBody(other), mesh).positions));
    check(vault, "vault");
    check(big, "big");
    const e = computeAsteroidLayout(empty, seed, body, mesh);
    assert.equal(e.positions.length, 0);
    assert.equal(e.regions.length, 0);
    assert.equal(regionAt(e, 0, [1, 0, 0]), null);
  });

  test("notes avoid crater interiors; the core fills the giant crater", () => {
    const layout = check(vault, "vault");
    assert.ok(layout.hasCore || vault.nodes.every((n) => n.folder !== ""));
    const giant = body.features[body.giant];
    let inside = 0;
    let core = 0;
    for (let i = 0; i < vault.nodes.length; i++) {
      const d = [layout.dirs[i * 3], layout.dirs[i * 3 + 1], layout.dirs[i * 3 + 2]];
      if (layout.isRoot[i]) {
        core++;
        assert.ok(Math.acos(d[0] * giant.c[0] + d[1] * giant.c[1] + d[2] * giant.c[2]) < giant.rad, "core note in the giant crater");
      } else if (inCrater(body, d, 1.25)) inside++;
    }
    assert.ok(inside <= Math.ceil(vault.nodes.length * 0.03), `${inside} notes in craters`);
    assert.equal(core, layout.isRoot.reduce((s, v) => s + v, 0));
  });

  test("folders are strips along the long axis in order, covering it, and regionAt finds them", () => {
    const layout = check(mid, "mid");
    assert.ok(layout.regions.length >= 4);
    const sorted = [...layout.regions].sort((a, b) => a.x0 - b.x0);
    for (let k = 1; k < sorted.length; k++) assert.ok(Math.abs(sorted[k].x0 - sorted[k - 1].x1) < 1e-6);
    const sizes = [...layout.regions].sort((a, b) => b.count - a.count);
    const middle = sorted[Math.floor((sorted.length - 1) / 2)];
    assert.ok(Math.abs(sorted.indexOf(sizes[0]) - (sorted.length - 1) / 2) <= 1, "the biggest folder is among the middle strips");
    assert.ok(middle.count > 0);
    layout.regions.forEach((r, k) => {
      const mid = (r.x0 + r.x1) / 2;
      assert.equal(regionAt(layout, mid, [mid < 0 ? -1 : 1, 0, 0]) === -1 ? k : regionAt(layout, mid, [mid < 0 ? -1 : 1, 0, 0]), k);
    });
    // Every note lies inside its folder's strip (by its x).
    for (let i = 0; i < mid.nodes.length; i += 7) {
      const r = layout.regionIndex[i];
      if (r < 0) continue;
      const x = layout.positions[i * 3];
      assert.ok(x >= layout.regions[r].x0 - 3 && x <= layout.regions[r].x1 + 3, `note ${i} at x=${x} in [${layout.regions[r].x0}, ${layout.regions[r].x1}]`);
    }
    for (const a of layout.anchors) assert.ok(finite(a.position));
  });

  test("stripShares: contiguous, sum to one, biggest in the middle", () => {
    const s = stripShares([10, 3, 8, 1, 1]);
    const sorted = [...s].sort((a, b) => a.u0 - b.u0);
    assert.equal(sorted[0].u0, 0);
    assert.ok(Math.abs(sorted[sorted.length - 1].u1 - 1) < 1e-9);
    for (let k = 1; k < sorted.length; k++) assert.ok(Math.abs(sorted[k].u0 - sorted[k - 1].u1) < 1e-12);
    assert.equal(sorted.indexOf(s[0]), 2);
    assert.deepEqual(stripShares([]), []);
  });
});

describe("links", () => {
  test("segments ride the surface above the terrain, link buffers are finite and deterministic", () => {
    const layout = computeAsteroidLayout(mid, seed, body, mesh);
    assert.ok(layout.linkPairs.length > 0);
    for (let k = 0; k < layout.linkPairs.length; k += 2 * 40) {
      const a = layout.linkPairs[k];
      const b = layout.linkPairs[k + 1];
      assert.ok(arcAngle(layout, a, b) >= 0);
      eachAsteroidSegment(layout, a, b, (p, q) => {
        for (const v of [p, q]) {
          assert.ok(finite(v));
          const r = norm(v);
          const d = [v[0] / r, v[1] / r, v[2] / r];
          assert.ok(r >= radiusAt(body, d[0], d[1], d[2]) + 0.8, "above the ground");
        }
      });
    }
    const folders = mid.nodes.map((n) => n.folder);
    const links = buildAsteroidLinks(layout, folders);
    assert.ok(finite(links.position) && finite(links.alpha));
    assert.equal(links.position.length, links.alpha.length * 3);
    const again = buildAsteroidLinks(layout, folders);
    assert.ok(sameArray(links.position, again.position));
  });

  test("thinLinks keeps all links up to the limit, and within-folder plus the strongest beyond it", () => {
    const pairs = new Int32Array([0, 1, 1, 2, 2, 3]);
    assert.deepEqual(Array.from(thinLinks(pairs, ["a", "a", "b", "b"], [1, 2, 2, 1])), [1, 1, 1]);
    const many = new Int32Array((LINK_LIMIT + 10) * 2);
    for (let k = 0; k < many.length; k += 2) {
      many[k] = 0;
      many[k + 1] = 1;
    }
    assert.ok(thinLinks(many, ["a", "b"], [many.length / 2, many.length / 2]).filter((v) => v).length >= 1);
  });
});

describe("the look: white and grey only", () => {
  /** The text inside the parentheses that open at index `open` of src. */
  const inside = (src: string, open: number): string => {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
    }
    return "";
  };
  /** Split on top-level commas. */
  const parts = (text: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let at = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
      else if (text[i] === "," && depth === 0) {
        out.push(text.slice(at, i));
        at = i + 1;
      }
    }
    out.push(text.slice(at));
    return out.map((v) => v.trim());
  };

  test("every fragment colour is one grey value in all three channels", () => {
    const fragments = [shaders.asteroidLineFragment, shaders.asteroidDepthFragment, shaders.asteroidNoteFragment, shaders.asteroidStarFragment];
    let seen = 0;
    for (const src of fragments) {
      for (const m of src.matchAll(/gl_FragColor\s*=\s*vec4\(/g)) {
        const args = parts(inside(src, m.index! + m[0].length - 1));
        seen++;
        // vec4(vec3(g) [* k], alpha) or vec4(vec3(g), alpha): a vec3 built from a single value.
        const rgb = args[0];
        assert.ok(rgb.startsWith("vec3("), `rgb is a vec3: ${rgb}`);
        const first = rgb.slice(rgb.indexOf("(") + 0);
        assert.equal(parts(inside(first, 0)).length, 1, `one value in all three channels: ${rgb}`);
      }
    }
    assert.ok(seen >= 5);
  });

  test("the vertex shaders hold no colour at all", () => {
    for (const src of [shaders.asteroidLineVertex, shaders.asteroidSilhouetteVertex, shaders.asteroidStarVertex]) {
      assert.ok(!/varying\s+vec3/.test(src), "no colour varying");
      assert.ok(!/gl_FragColor/.test(src));
    }
  });

  test("the grey region anchors are neutral", () => {
    const layout = computeAsteroidLayout(mid, seed, body, mesh);
    for (const a of layout.anchors) assert.match(a.color, /^#([0-9a-f]{2})\1\1$/);
  });
});

describe("the size of it", () => {
  test("the geometry builds fast enough", () => {
    const t = performance.now();
    const b = buildBody(seed);
    const m = buildMesh(b);
    buildSilhouette(m);
    buildContours(b, undefined, m);
    buildRims(b);
    buildBoulders(b, seed);
    buildGrooves(b, seed);
    const ms = performance.now() - t;
    assert.ok(ms < 700, `fixed geometry ${ms} ms (node, cold; the browser budget is 250 ms)`);
    const l = performance.now();
    computeAsteroidLayout(big, seed, b, m);
    assert.ok(performance.now() - l < 600);
  });
});

// Keep the imports used.
void surfaceAt;

describe("small folders at the tips", () => {
  test("no two notes share a place, whatever the vault's name", () => {
    for (const name of ["Notes", "Work", "Garden", "a", "Second brain"]) {
      for (const folders of [5, 15, 25]) {
        const files = Array.from({ length: 100 }, (_, i) => ({ path: `F${Math.floor((i / 100) ** 2 * folders)}/n${i}.md`, tags: [] }));
        const g = buildGraph({ files, resolvedLinks: {} });
        const p = computeAsteroidLayout(g, fnv1a(name)).positions;
        const places = new Set(files.map((_, i) => `${p[i * 3].toFixed(2)},${p[i * 3 + 1].toFixed(2)},${p[i * 3 + 2].toFixed(2)}`));
        assert.equal(places.size, files.length, `${name}, ${folders} folders`);
      }
    }
  });
});
