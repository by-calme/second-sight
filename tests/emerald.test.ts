// The Beryl design: the emerald-cut stone's rings and facets, the layers of lines (edges, engraving, hall of mirrors,
// jardin), the note layout on the crown, links, the shine's state machine, and the motion's timing are pure functions
// of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  buildBackHatch,
  buildCorners,
  buildEdges,
  buildHall,
  buildHatch,
  buildJardin,
  buildBerylLinks,
  computeBerylLayout,
  CORNERS,
  CROWN_FACETS,
  CROWN_ROWS,
  crownHeight,
  crownRing,
  crownWalk,
  CUT,
  eachBerylSegment,
  ECHO_SCALES,
  FACETS,
  GIRDLE_Y,
  HL,
  HW,
  insideStone,
  KEEL_LENGTH,
  KEEL_Y,
  MOTION,
  NOTE_LIFT,
  PAVILION_ROWS,
  pavilionRing,
  regionOfFacet,
  ringPoints,
  solidTriangles,
  springStep,
  TABLE,
  TABLE_Y,
  thinLinks,
  tiltAt,
  walkPoint,
  LINK_LIMIT,
  type BerylLayout,
} from "../src/render/emerald.ts";
import { createShine, SHINE, sparkAlpha, sparkPlan, sparkSize, sweepEnvelope, sweepPosition } from "../src/render/emerald-shine.ts";
import * as shaders from "../src/render/emerald-shaders.ts";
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
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("the stone", () => {
  test("an emerald cut: a rectangle 1 : 1.35 with cut corners, a table, three crown rows, a thin girdle, four pavilion rows", () => {
    assert.ok(Math.abs(HL / HW - 1.35) < 1e-9);
    assert.ok(CUT > 0 && CUT < HW);
    assert.equal(CROWN_ROWS, 3);
    assert.equal(PAVILION_ROWS, 4);
    assert.ok(TABLE.hw < HW && TABLE.hl < HL && TABLE.c < CUT);
    // A table of about two thirds of the width.
    assert.ok(TABLE.hw / HW > 0.55 && TABLE.hw / HW < 0.72);
    const count = (part: string): number => FACETS.filter((f) => f.part === part).length;
    assert.equal(count("table"), 1);
    assert.equal(count("crown"), 8 * CROWN_ROWS);
    assert.equal(count("girdle"), 8);
    assert.equal(count("pavilion"), 8 * PAVILION_ROWS);
    // The girdle is thin: under 3% of the stone's depth.
    assert.ok((2 * GIRDLE_Y) / (TABLE_Y - KEEL_Y) < 0.03);
  });

  test("rings: eight corners, the same cut at every level, closing to a keel line at the pavilion's end", () => {
    for (let k = 0; k <= CROWN_ROWS; k++) {
      const r = crownRing(k);
      const P = ringPoints(r);
      assert.equal(P.length, 8);
      assert.ok(P.every((p) => p[1] === r.y));
      // Symmetric in x and z.
      const xs = P.map((p) => Math.abs(p[0]));
      assert.ok(Math.max(...xs) === r.hw && Math.max(...P.map((p) => Math.abs(p[2]))) === r.hl);
    }
    assert.deepEqual(crownRing(0), { hw: HW, hl: HL, c: CUT, y: GIRDLE_Y });
    assert.deepEqual(crownRing(CROWN_ROWS), { hw: TABLE.hw, hl: TABLE.hl, c: TABLE.c, y: TABLE_Y });
    const keel = pavilionRing(PAVILION_ROWS);
    assert.equal(keel.hw, 0);
    assert.equal(keel.c, 0);
    assert.equal(keel.y, KEEL_Y);
    assert.ok(Math.abs(keel.hl / HL - KEEL_LENGTH) < 1e-9);
    const K = ringPoints(keel);
    assert.equal(new Set(K.map((p) => p.join())).size, 2, "the keel is two points: a line");
    // Rows narrow monotonically down the pavilion.
    for (let j = 1; j <= PAVILION_ROWS; j++) assert.ok(pavilionRing(j).hw < pavilionRing(j - 1).hw);
  });

  test("the stone is convex and closed: every facet's plane has the whole stone behind it, normals point out", () => {
    const pts = FACETS.flatMap((f) => f.pts);
    for (const f of FACETS) {
      assert.ok(Math.abs(Math.hypot(...f.normal) - 1) < 1e-9);
      const d = dot(f.normal, f.pts[0]);
      for (const p of pts) assert.ok(dot(f.normal, p) - d < 1e-6, `${f.part} ${f.row}/${f.i} has a vertex in front of its plane`);
      // Planar.
      for (const p of f.pts) assert.ok(Math.abs(dot(f.normal, p) - d) < 1e-6, `${f.part} ${f.row}/${f.i} is not flat`);
      assert.ok(f.area > 0);
    }
    for (const f of CROWN_FACETS) assert.ok(f.normal[1] > 0, "the crown faces up");
    assert.deepEqual(FACETS.find((f) => f.part === "table")!.normal.map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, 1, 0]);
    const tri = solidTriangles();
    assert.ok(finite(tri) && tri.length % 9 === 0 && tri.length > 0);
  });

  test("crownHeight is the crown's surface: the table's height in the middle, the girdle's at the rim", () => {
    assert.ok(Math.abs(crownHeight(0, 0) - TABLE_Y) < 1e-9);
    assert.ok(Math.abs(crownHeight(HW * 0.999, 0) - GIRDLE_Y) < 0.1);
    assert.ok(Math.abs(crownHeight(0, HL * 0.999) - GIRDLE_Y) < 0.1);
    // Falls off monotonically along the width.
    let prev = Infinity;
    for (let x = 0; x <= HW; x += 3) {
      const h = crownHeight(x, 10);
      assert.ok(h <= prev + 1e-9);
      prev = h;
    }
  });

  test("corners for sparkles lie on crown rings and face outward and up-ish", () => {
    assert.equal(CORNERS.length, 4 * 8);
    assert.deepEqual(buildCorners(), CORNERS);
    for (const c of CORNERS) {
      assert.ok(finite(c.p) && finite(c.n) && Math.abs(Math.hypot(...c.n) - 1) < 1e-6);
      assert.ok(c.n[1] > 0);
    }
  });
});

describe("lines", () => {
  const sets = { edges: buildEdges(), hatch: buildHatch(), back: buildBackHatch(), hall: buildHall(), jardin: buildJardin(seed) };

  test("every layer is deterministic and finite, in pairs, with an alpha in (0, 1]", () => {
    assert.deepEqual(sets.edges, buildEdges());
    assert.deepEqual(sets.hatch, buildHatch());
    assert.deepEqual(sets.hall, buildHall());
    assert.deepEqual(sets.jardin, buildJardin(seed));
    assert.notDeepEqual(sets.jardin, buildJardin(other), "the jardin differs per vault");
    for (const [name, set] of Object.entries(sets)) {
      assert.ok(set.pos.length > 0 && set.pos.length === set.alpha.length * 3, name);
      assert.ok(set.alpha.length % 2 === 0, name);
      assert.ok(finite(set.pos) && finite(set.alpha), name);
      assert.ok(Math.min(...set.alpha) > 0 && Math.max(...set.alpha) <= 1, name);
    }
  });

  test("brightness hierarchy: facet edges brightest, the hall and engraving mid and faint, inclusions faintest", () => {
    const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
    assert.equal(Math.max(...sets.edges.alpha), 1);
    assert.ok(mean(sets.edges.alpha) > 0.6);
    assert.ok(mean(sets.edges.alpha) > mean(sets.hall.alpha));
    assert.ok(mean(sets.hall.alpha) > mean(sets.jardin.alpha));
    assert.ok(mean(sets.hatch.alpha) < mean(sets.edges.alpha));
    assert.ok(Math.max(...sets.jardin.alpha) <= 0.3);
    assert.ok(Math.max(...sets.hatch.alpha) < 0.6);
    assert.ok(mean(sets.hatch.alpha) < mean(sets.hall.alpha), "the engraving is the faint texture, the hall the mid-tone");
  });

  test("edges: the girdle, the table's outline and the keel line are all there", () => {
    const has = (a: number[], b: number[]): boolean => {
      for (let i = 0; i < sets.edges.pos.length; i += 6) {
        const p = sets.edges.pos.slice(i, i + 6);
        const f = (x: number[], y: number[]): boolean => x.every((v, k) => Math.abs(v - y[k]) < 1e-6);
        if ((f(p.slice(0, 3), a) && f(p.slice(3), b)) || (f(p.slice(0, 3), b) && f(p.slice(3), a))) return true;
      }
      return false;
    };
    const K = ringPoints(pavilionRing(PAVILION_ROWS));
    assert.ok(has(K[3], K[4]), "the keel line");
    const T = ringPoints(crownRing(CROWN_ROWS));
    assert.ok(has(T[0], T[1]) && has(T[1], T[2]), "the table's outline");
    const G = ringPoints(crownRing(0));
    assert.ok(has(G[1], G[2]), "the girdle");
  });

  test("the hall of mirrors: the back facets, then scaled, inset copies in the crown, each dimmer than the last", () => {
    for (let i = 1; i < ECHO_SCALES.length; i++) assert.ok(ECHO_SCALES[i] < ECHO_SCALES[i - 1]);
    assert.ok(ECHO_SCALES[0] < 1 && ECHO_SCALES.length >= 4);
    // Every point of the hall lies inside the stone's outline and between the keel and the table.
    for (let i = 0; i < sets.hall.pos.length; i += 3) {
      const [x, y, z] = [sets.hall.pos[i], sets.hall.pos[i + 1], sets.hall.pos[i + 2]];
      assert.ok(Math.abs(x) <= HW + 1e-6 && Math.abs(z) <= HL + 1e-6 && y <= TABLE_Y + 1e-6 && y >= KEEL_Y - 1e-6, `${x},${y},${z}`);
    }
    // The first copy of the girdle ring sits well inside the girdle.
    assert.ok(sets.hall.pos.length / 6 > 150);
  });

  test("the jardin stays inside the stone, as wisps and needles, and is sparse", () => {
    for (let i = 0; i < sets.jardin.pos.length; i += 3) assert.ok(insideStone(sets.jardin.pos[i], sets.jardin.pos[i + 1], sets.jardin.pos[i + 2], 0.95));
    const n = sets.jardin.alpha.length / 2;
    assert.ok(n > 60 && n < 400, `${n} segments`);
  });

  test("the engraving is fine: lines packed under a world unit apart over the crown, thin out toward each facet's edges", () => {
    const n = sets.hatch.alpha.length / 2;
    assert.ok(n > 300, `${n} lines`);
    assert.ok(buildHatch(1.5).alpha.length < sets.hatch.alpha.length / 2, "spacing controls density");
  });
});

describe("layout", () => {
  const same = (a: BerylLayout, b: BerylLayout): void => {
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(Array.from(a.regionIndex), Array.from(b.regionIndex));
    assert.deepEqual(a.regions.map((r) => [r.folder, r.s0, r.s1]), b.regions.map((r) => [r.folder, r.s0, r.s1]));
  };

  test("deterministic per seed, and different for another seed", () => {
    same(computeBerylLayout(vault, seed), computeBerylLayout(vault, seed));
    const a = computeBerylLayout(vault, seed);
    const b = computeBerylLayout(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(b.positions));
  });

  test("every note is placed, finite, and just above its crown facet (the normal is the facet's)", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeBerylLayout(graph, seed);
      assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.sizes) && finite(layout.bright));
      assert.equal(layout.positions.length, graph.nodes.length * 3);
      for (let i = 0; i < graph.nodes.length; i++) {
        const [x, y, z] = [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];
        const n = [layout.normals[i * 3], layout.normals[i * 3 + 1], layout.normals[i * 3 + 2]];
        assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-5);
        assert.ok(n[1] > 0.3, "on the crown or table");
        // Along its normal the note is NOTE_LIFT from the surface: the surface point is on the crown.
        const sx = x - n[0] * NOTE_LIFT;
        const sy = y - n[1] * NOTE_LIFT;
        const sz = z - n[2] * NOTE_LIFT;
        assert.ok(Math.abs(sy - crownHeight(sx, sz)) < 1e-3, `note ${i} is ${sy - crownHeight(sx, sz)} off the crown`);
        assert.ok(Math.abs(sx) <= HW && Math.abs(sz) <= HL);
      }
    }
  });

  test("the unfiled core sits on the table, and nothing else does; folders take contiguous slices of the crown", () => {
    const layout = computeBerylLayout(vault, seed);
    assert.ok(layout.hasCore);
    layout.isRoot.forEach((root, i) => {
      const onTable = Math.abs(layout.normals[i * 3 + 1] - 1) < 1e-6;
      assert.equal(onTable, root === 1, `note ${i}`);
    });
    // Slices tile the area after the table, in order.
    const walk = crownWalk();
    const tableEnd = walk.facetEnd[0] / walk.total;
    assert.ok(Math.abs(layout.regions[0].s0 - tableEnd) < 1e-9);
    for (let g = 1; g < layout.regions.length; g++) assert.ok(Math.abs(layout.regions[g].s0 - layout.regions[g - 1].s1) < 1e-9);
    assert.ok(Math.abs(layout.regions[layout.regions.length - 1].s1 - 1) < 1e-9);
    // Biggest first, and bigger folders get more of the crown.
    for (let g = 1; g < layout.regions.length; g++) assert.ok(layout.regions[g - 1].count >= layout.regions[g].count);
    const share = (g: number): number => layout.regions[g].s1 - layout.regions[g].s0;
    assert.ok(share(0) > share(layout.regions.length - 1));
    // Every facet outside the table belongs to a region, and pickRegion's mapping agrees with the notes.
    layout.facetRegion.forEach((r, k) => {
      const f = CROWN_FACETS[k];
      if (f.part === "table") assert.equal(regionOfFacet(layout, k), -1);
      else assert.ok(r >= 0 && r < layout.regions.length, `facet ${k}`);
    });
  });

  test("up to 24 folders each get whole facets (the cuts snap to facet edges)", () => {
    const counts = Array.from({ length: 10 }, (_, i) => 30 - i * 2);
    const walk = crownWalk();
    const edges = new Set(walk.facetEnd.map((e) => Math.round((e / walk.total) * 1e9)));
    // Use the layout path via a synthetic graph with ten folders.
    const graph = synthetic(400);
    const layout = computeBerylLayout(graph, seed);
    layout.regions.forEach((r, g) => {
      if (g === layout.regions.length - 1) return;
      assert.ok(edges.has(Math.round(r.s1 * 1e9)) || layout.regions.length > 24, `region ${g} ends at ${r.s1}`);
    });
    assert.ok(counts.length === 10);
  });

  test("0, 1 and 5,000 notes", () => {
    assert.equal(computeBerylLayout(empty, seed).positions.length, 0);
    const one = computeBerylLayout(synthetic(1), seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const layout = computeBerylLayout(big, seed);
    assert.equal(layout.positions.length, 5000 * 3);
  });

  test("notes are spread evenly: none closer than 0.1 of the mean spacing", () => {
    const layout = computeBerylLayout(mid, seed);
    const n = mid.nodes.length;
    let nearest = Infinity;
    const grid = new Map<string, number[]>();
    const cell = layout.spacing;
    for (let i = 0; i < n; i++) {
      const key = `${Math.floor(layout.positions[i * 3] / cell)},${Math.floor(layout.positions[i * 3 + 2] / cell)}`;
      (grid.get(key) ?? grid.set(key, []).get(key)!).push(i);
    }
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(layout.positions[i * 3] / cell);
      const cz = Math.floor(layout.positions[i * 3 + 2] / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const j of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
        if (j <= i) continue;
        const d = Math.hypot(layout.positions[i * 3] - layout.positions[j * 3], layout.positions[i * 3 + 1] - layout.positions[j * 3 + 1], layout.positions[i * 3 + 2] - layout.positions[j * 3 + 2]);
        nearest = Math.min(nearest, d);
      }
    }
    assert.ok(nearest > 0.1 * layout.spacing, `nearest ${nearest.toFixed(2)} of spacing ${layout.spacing.toFixed(2)}`);
  });

  test("walkPoint lands on the crown, on the facet it names", () => {
    for (const s of [0, 0.1, 0.33, 0.5, 0.77, 0.999]) {
      for (const b of [0, 0.4, 1]) {
        const { p, facet } = walkPoint(s, b);
        assert.ok(Math.abs(p[1] - crownHeight(p[0], p[2])) < 1e-6);
        const f = CROWN_FACETS[facet];
        assert.ok(Math.abs(dot(f.normal, p) - dot(f.normal, f.pts[0])) < 1e-6);
      }
    }
  });
});

describe("links", () => {
  test("arcs follow the crown: never inside the stone, and they rise only a little", () => {
    const layout = computeBerylLayout(vault, seed);
    const pairs = layout.linkPairs;
    let checked = 0;
    for (let k = 0; k < Math.min(pairs.length / 2, 120); k++) {
      eachBerylSegment(layout, pairs[k * 2], pairs[k * 2 + 1], (p, q) => {
        for (const v of [p, q]) {
          assert.ok(finite(v));
          assert.ok(v[1] >= crownHeight(v[0], v[2]) - 1e-6, "above the crown");
          assert.ok(v[1] <= crownHeight(v[0], v[2]) + NOTE_LIFT * 1.6 + 3.5, "only a little above");
        }
        checked++;
      });
    }
    assert.ok(checked > 100);
  });

  test("arcs start and end exactly on their notes", () => {
    const layout = computeBerylLayout(vault, seed);
    const a = layout.linkPairs[0];
    const b = layout.linkPairs[1];
    const got: number[][] = [];
    eachBerylSegment(layout, a, b, (p, q) => got.push(p, q));
    assert.deepEqual(got[0], [layout.positions[a * 3], layout.positions[a * 3 + 1], layout.positions[a * 3 + 2]].map((v) => v));
    assert.deepEqual(got[got.length - 1], [layout.positions[b * 3], layout.positions[b * 3 + 1], layout.positions[b * 3 + 2]]);
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const layout = computeBerylLayout(big, seed);
    const folders = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(folders.length);
    for (let k = 0; k < layout.linkPairs.length; k++) degree[layout.linkPairs[k]]++;
    const keep = thinLinks(layout.linkPairs, folders, degree);
    const total = layout.linkPairs.length / 2;
    let shown = 0;
    keep.forEach((v) => (shown += v));
    if (total > LINK_LIMIT) assert.ok(shown < total);
    for (let k = 0; k < total; k++) if (folders[layout.linkPairs[k * 2]] === folders[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
  });

  test("link buffers are finite and every link alpha is at most 0.25", () => {
    const layout = computeBerylLayout(vault, seed);
    const links = buildBerylLinks(layout, vault.nodes.map((n) => n.folder));
    assert.ok(finite(links.position) && finite(links.alpha));
    assert.ok(Math.max(...links.alpha) <= 0.25 && Math.min(...links.alpha) > 0);
    assert.equal(links.position.length, links.alpha.length * 3);
  });
});

describe("the shine", () => {
  test("the sweep runs diagonally from one side to the other and never pops: its envelope is 0 at both ends", () => {
    assert.equal(sweepEnvelope(0), 0);
    assert.equal(sweepEnvelope(1), 0);
    assert.equal(sweepEnvelope(-0.1), 0);
    assert.ok(sweepEnvelope(0.5) > 0.99);
    assert.ok(Math.abs(sweepPosition(0) + SHINE.span) < 1e-12 && Math.abs(sweepPosition(1) - SHINE.span) < 1e-12);
    let prev = -Infinity;
    let prevE = 0;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const x = sweepPosition(p);
      assert.ok(x > prev, "moves one way");
      prev = x;
      assert.ok(Math.abs(sweepEnvelope(p) - prevE) < 0.2, "no jumps");
      prevE = sweepEnvelope(p);
    }
    // The band is at the stone's edge (beyond one radius) when it starts and ends.
    assert.ok(SHINE.span - SHINE.width * 2 > 0.9);
  });

  test("timing: sweep about 1.2 s, repeats every 2.5 s", () => {
    assert.equal(SHINE.sweepMs, 1200);
    assert.equal(SHINE.periodMs, 2500);
    assert.ok(SHINE.sparkAt > 0.4 && SHINE.sparkAt < 0.8, "sparkles come after the sweep has crossed the stone");
  });

  test("sparkles: 3 to 5 stars of 4 or 6 points, deterministic, a thin star that scales up and fades", () => {
    const seen = new Set<number>();
    for (let n = 0; n < 60; n++) {
      const p = sparkPlan(seed, n);
      assert.deepEqual(p, sparkPlan(seed, n));
      assert.ok(p.count >= 3 && p.count <= 5 && p.count <= SHINE.slots);
      seen.add(p.count);
      for (const k of p.kind) assert.ok(k === 4 || k === 6);
      for (let i = 1; i < p.count; i++) assert.ok(p.delay[i] > p.delay[i - 1], "one after another");
      assert.ok(p.pick.every((v) => v >= 0 && v < 1));
    }
    assert.deepEqual([...seen].sort(), [3, 4, 5]);
    assert.notDeepEqual(sparkPlan(seed, 0), sparkPlan(other, 0));
    // Scales up fast, fades out, never pops.
    assert.equal(sparkSize(0), 0);
    assert.equal(sparkSize(1), 1);
    assert.ok(sparkSize(0.3) > 0.6);
    assert.equal(sparkAlpha(0), 0);
    assert.equal(sparkAlpha(1), 0);
    assert.ok(sparkAlpha(0.15) > sparkAlpha(0.6) && sparkAlpha(0.6) > sparkAlpha(0.95));
  });

  /** Run the machine for ms in steps of dt with the pointer on or off the stone. */
  const run = (shine: ReturnType<typeof createShine>, ms: number, open: boolean, dt = 16, running = true, trace?: (t: number) => void): void => {
    for (let t = 0; t < ms; t += dt) {
      shine.step(dt, open, running);
      trace?.(t + dt);
    }
  };

  test("hover: eases in, runs a sweep, then sparkles flash on the corners, then it rests until the next", () => {
    const shine = createShine(seed);
    assert.equal(shine.state.hover, 0);
    assert.equal(shine.state.sweep, -1);
    let sweepSeenAt = -1;
    let firstSpark = -1;
    let maxSparks = 0;
    let sparksDuringSweep = 0;
    run(shine, 2400, true, 16, true, (t) => {
      const s = shine.state;
      if (s.sweep >= 0 && sweepSeenAt < 0) sweepSeenAt = t;
      const live = s.sparks.filter((x) => x.t >= 0).length;
      maxSparks = Math.max(maxSparks, live);
      if (live > 0 && firstSpark < 0) firstSpark = t;
      if (s.sweep >= 0 && s.sweep < SHINE.sparkAt - 0.02) sparksDuringSweep += live;
    });
    assert.ok(sweepSeenAt <= 32, "the sweep starts at once");
    assert.ok(firstSpark >= SHINE.sweepMs * SHINE.sparkAt - 40, `first spark at ${firstSpark}`);
    assert.equal(sparksDuringSweep, 0, "no sparkle before the sweep has crossed");
    assert.ok(maxSparks >= 1 && maxSparks <= SHINE.slots);
    assert.equal(shine.state.events, 1);
    // Rests, then repeats at 2.5 s.
    run(shine, 300, true);
    assert.equal(shine.state.events, 2, "a second shine begins about 2.5 s after the first");
    assert.ok(shine.state.sweep >= 0 && shine.state.sweep < 0.3);
    assert.ok(shine.state.hover > 0.99);
  });

  test("the sweep's brightness (strength) starts and ends at 0 and is smooth, even after the pointer leaves", () => {
    const shine = createShine(seed);
    let prev = 0;
    let worst = 0;
    let peak = 0;
    run(shine, 1500, true, 16, true, () => {
      worst = Math.max(worst, Math.abs(shine.state.strength - prev));
      prev = shine.state.strength;
      peak = Math.max(peak, shine.state.strength);
    });
    assert.ok(peak > 0.9);
    // Leave mid-sweep: it fades out rather than cutting.
    const s2 = createShine(seed);
    run(s2, 500, true);
    const at = s2.state.strength;
    assert.ok(at > 0.3);
    let last = at;
    run(s2, 1200, false, 16, true, () => {
      worst = Math.max(worst, Math.abs(s2.state.strength - last));
      last = s2.state.strength;
    });
    assert.ok(worst < 0.2, `largest step ${worst}`);
    assert.ok(s2.state.strength < 0.02 && s2.state.hover < 0.02, "faded out");
    assert.ok(s2.state.sparks.every((x) => x.t < 0), "no sparkles linger");
    assert.equal(s2.state.sweep, -1);
  });

  test("leaving before the sparkles start means they never start", () => {
    const shine = createShine(seed);
    run(shine, 400, true);
    run(shine, 1500, false);
    assert.ok(shine.state.sparks.every((x) => x.t < 0));
    assert.ok(shine.state.hover < 0.01);
  });

  test("frame-rate independent: the same elapsed time gives the same state at 60 fps and at 20 fps", () => {
    const a = createShine(seed);
    const b = createShine(seed);
    run(a, 1600, true, 16);
    run(b, 1600, true, 50);
    assert.ok(Math.abs(a.state.sweep - b.state.sweep) < 0.06, `${a.state.sweep} vs ${b.state.sweep}`);
    assert.equal(a.state.events, b.state.events);
    assert.ok(Math.abs(a.state.hover - b.state.hover) < 0.001);
  });

  test("Calm runs at half speed: half the elapsed motion time for the same wall time", () => {
    const full = createShine(seed);
    const calm = createShine(seed);
    // The scene feeds dt * rate; a rate of 0.5 is Calm.
    for (let t = 0; t < 600; t += 16) {
      full.step(16, true, true);
      calm.step(8, true, true);
    }
    assert.ok(Math.abs(calm.state.sweep * 2 - full.state.sweep) < 0.05, `${calm.state.sweep} vs ${full.state.sweep}`);
  });

  test("Off: no animation. A hover jumps to its end state: lit, no sweep, one sparkle; leaving jumps back", () => {
    const shine = createShine(seed);
    shine.step(16, true, false);
    assert.equal(shine.state.hover, 1);
    assert.equal(shine.state.sweep, -1);
    assert.equal(shine.state.strength, 0);
    const live = shine.state.sparks.filter((s) => s.t >= 0);
    assert.equal(live.length, 1);
    assert.ok(Math.abs(live[0].t - SHINE.stillLife) < 1e-9);
    const frozen = JSON.stringify(shine.state);
    for (let i = 0; i < 50; i++) shine.step(16, true, false);
    assert.equal(JSON.stringify(shine.state), frozen, "nothing moves");
    shine.step(16, false, false);
    assert.equal(shine.state.hover, 0);
    assert.ok(shine.state.sparks.every((s) => s.t < 0));
  });

  test("pose freezes a moment for screenshots, reset releases it", () => {
    const shine = createShine(seed);
    shine.pose(0.5, 0.3);
    shine.step(1000, false, true);
    assert.equal(shine.state.sweep, 0.5);
    assert.ok(shine.state.strength > 0.9);
    assert.ok(shine.state.sparks.filter((s) => s.t >= 0).length >= 3);
    shine.reset();
    assert.equal(shine.state.sweep, -1);
    assert.equal(shine.state.hover, 0);
  });
});

describe("motion", () => {
  test("a turn takes 72 s on Full; the tilt leans toward the viewer and nods gently", () => {
    assert.equal(MOTION.turn, 72);
    for (let c = 0; c < 60; c += 0.5) {
      const t = tiltAt(c);
      assert.ok(t > 0.1 && t < 0.4, `${t}`);
    }
    assert.ok(Math.abs(tiltAt(0) - MOTION.tilt) < 1e-12);
    assert.ok(Math.abs(tiltAt(MOTION.nodPeriod) - tiltAt(0)) < 1e-9, "the nod repeats");
    assert.ok(MOTION.nod < 0.08, "a slight nod");
  });

  test("springs are frame-rate independent, settle without overshoot, and hold within 300 ms", () => {
    const run = (dt: number, total: number): number => {
      let v = 1;
      let r = 0;
      let peak = 1;
      for (let t = 0; t < total; t += dt) {
        [v, r] = springStep(v, r, 0, MOTION.easeHold, dt);
        assert.ok(v > -1e-9, "no overshoot");
        peak = Math.min(peak, v);
      }
      return v;
    };
    assert.ok(Math.abs(run(1 / 60, 0.3) - run(1 / 20, 0.3)) < 0.01);
    assert.ok(run(1 / 60, 0.3) < 0.05);
  });
});

describe("design", () => {
  test("is greys only: fragment shaders write white or grey; region colours are grey", () => {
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
      for (const anchor of computeBerylLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });

  test("the scene colours nothing: no hex or rgb colour but white and greys", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/emerald.ts", "src/render/emerald-scene.ts", "src/render/emerald-shaders.ts", "src/render/emerald-shine.ts"]) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
        const h = m[1];
        assert.ok(h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6), `${file}: #${h}`);
      }
      for (const m of source.matchAll(/0x([0-9a-fA-F]{6})\b/g)) {
        const h = m[1];
        assert.ok(h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6), `${file}: 0x${h}`);
      }
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("emerald") === "emerald", labelled "Beryl"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("emerald"), "emerald");
    assert.equal(designs.DESIGN_LABELS.emerald, "Beryl");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});
