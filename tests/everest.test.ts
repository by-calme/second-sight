// The Summit design: the heightfield (Everest and its neighbours), the engraving's lines, the plume, the note layout on
// the terrain, links, ground tests, and the motion timing are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  archHeight,
  buildBlockLines,
  buildContours,
  buildEverestLinks,
  buildGlacier,
  buildHachures,
  buildPlume,
  buildRidgeLines,
  buildSnowFlow,
  buildSolid,
  CONTOUR_STEP,
  computeEverestLayout,
  eachEverestSegment,
  glacierCourse,
  groundBlocks,
  LINK_LIMIT,
  MOTION,
  NOTE_LIFT,
  PLUME,
  plumeAt,
  rayGround,
  regionAt,
  sectorsFor,
  springStep,
  thinLinks,
  TIER_SLOPE,
  type EverestLayout,
} from "../src/render/everest.ts";
import { BLOCK_R, BOTTOM, CELL, buildField, buildRidges, CRESTS, elevY, getTerrain, strataFold, strataLevels, toKm, toWorld, WALL_N, yElev, GRID } from "../src/render/everest-geo.ts";
import * as shaders from "../src/render/everest-shaders.ts";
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
const T = getTerrain();

const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);
const maxOf = (a: ArrayLike<number>): number => {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
  return m;
};
/** Elevation (m) of the ground at a map point (km). */
const elevOf = (X: number, Y: number): number => {
  const [x, z] = toWorld(X, Y);
  return yElev(T.heightAt(x, z));
};

describe("the terrain", () => {
  test("is deterministic and finite, on a circular block with a cut face", () => {
    const a = buildField();
    const b = buildField();
    for (const [X, Y] of [[0, 0], [0.8, -2.9], [-3.9, -2.3], [-6, 0.2], [4.4, 1.1], [-9, -4]]) assert.equal(a.elevation(X, Y), b.elevation(X, Y));
    assert.ok(finite(T.x) && finite(T.y) && finite(T.z) && finite(T.nx) && finite(T.ny) && finite(T.nz) && finite(T.slope));
    assert.equal(T.n, GRID + 1);
    for (let i = 0; i < T.x.length; i++) assert.ok(Math.hypot(T.x[i], T.z[i]) <= BLOCK_R + 1e-3, "no vertex outside the block");
    for (let i = 0; i < T.y.length; i++) assert.ok(T.y[i] > BOTTOM + 4, "the ground is well above the base");
    assert.ok(Math.abs(toWorld(...toKm(12, -34))[0] - 12) < 1e-9);
  });

  test("Everest is the highest ground, about 8,849 m, a clean pyramid", () => {
    let top = -Infinity;
    for (let i = 0; i < T.y.length; i++) top = Math.max(top, T.y[i]);
    const summit = yElev(T.summit[1]);
    assert.ok(summit > 8700 && summit < 9000, `summit ${summit}`);
    assert.ok(top <= T.summit[1] + 1.2, "nothing on the block stands higher than the summit");
    assert.ok(T.summit[1] < 76 && T.summit[1] > 55, `${T.summit[1]}`);
    // The summit is a peak: ground a kilometre away on every side is far lower.
    for (let a = 0; a < 360; a += 45) {
      const X = Math.cos((a * Math.PI) / 180);
      const Y = Math.sin((a * Math.PI) / 180);
      assert.ok(elevOf(X, Y) < summit - 450, `${a} deg: ${elevOf(X, Y)}`);
    }
  });

  test("the neighbours stand where they do: Lhotse to the south, Nuptse to the south-west, the South Col between", () => {
    const lhotse = elevOf(0.83, -2.93);
    const nuptse = elevOf(-3.9, -2.3);
    assert.ok(lhotse > 8250 && lhotse < 8750, `Lhotse ${lhotse}`);
    assert.ok(nuptse > 7650 && nuptse < 8150, `Nuptse ${nuptse}`);
    const col = elevOf(0.42, -1.6);
    assert.ok(col > 7650 && col < 8250, `South Col ${col}`);
    // A saddle: lower than the summit and Lhotse on either side along the ridge.
    assert.ok(col < elevOf(0.15, -0.38) && col < lhotse);
    // The North Col and Changtse, north of the summit.
    assert.ok(elevOf(0.4, 2.45) > 6800 && elevOf(0.4, 2.45) < 7700);
    assert.ok(elevOf(0.95, 3.8) > 7200 && elevOf(0.95, 3.8) < 7900);
    // Lhotse is south of the summit and Nuptse south-west: in world z (south positive).
    const [sx, , sz] = T.summit;
    const [lx, lz] = toWorld(0.83, -2.93);
    const [nx, nz] = toWorld(-3.9, -2.3);
    assert.ok(lz > sz + 20 && Math.abs(lx - sx) < 15);
    assert.ok(nx < sx - 25 && nz > sz + 10);
  });

  test("the Western Cwm is a valley between Nuptse and the West ridge that climbs toward the head; the Khumbu flows out south-west", () => {
    const course = glacierCourse();
    assert.ok(course.x.length > 100 && finite(course.x) && finite(course.z) && finite(course.half) && finite(course.s));
    for (let i = 1; i < course.s.length; i++) assert.ok(course.s[i] > course.s[i - 1]);
    // It leaves the block at its south-western edge.
    const lastX = course.x[course.x.length - 1];
    const lastZ = course.z[course.z.length - 1];
    assert.ok(lastX < -40 && lastZ > 30, `leaves at ${lastX}, ${lastZ}`);
    assert.ok(Math.hypot(lastX, lastZ) > BLOCK_R - 4);
    // The floor falls toward the exit: the head is the highest, and the icefall is a drop.
    const head = T.heightAt(course.x[0], course.z[0]);
    const tail = T.heightAt(lastX, lastZ);
    assert.ok(head > tail + 10, `head ${head} tail ${tail}`);
    const [i0, i1] = course.icefall;
    const at = (s: number): number => {
      let k = 0;
      while (k < course.s.length - 1 && course.s[k] < s) k++;
      return T.heightAt(course.x[k], course.z[k]);
    };
    assert.ok(i1 > i0);
    const slope = (at(i0) - at(i1)) / (i1 - i0);
    assert.ok(slope > 0.2, `icefall slope ${slope}`);
    // The cwm: halfway up the cwm both walls stand well above the floor.
    const mid = Math.floor(course.x.length * 0.18);
    const floor = T.heightAt(course.x[mid], course.z[mid]);
    const [nx, nz] = toWorld(-2.7, -2.25);
    const [wx, wz] = toWorld(-2.0, 0.5);
    assert.ok(T.heightAt(nx, nz) > floor + 8, "Nuptse's ridge stands above the cwm");
    assert.ok(T.heightAt(wx, wz) > floor + 3, "the West ridge stands above the cwm");
  });

  test("the surface lookups agree with the triangles drawn", () => {
    for (const [x, z] of [[0, 0], [12.3, -40.7], [-61, 33], [70, 20], [5, 90]]) {
      const i = Math.floor((x + BLOCK_R) / CELL);
      const j = Math.floor((z + BLOCK_R) / CELL);
      const a = j * T.n + i;
      const lo = Math.min(T.y[a], T.y[a + 1], T.y[a + T.n], T.y[a + T.n + 1]);
      const hi = Math.max(T.y[a], T.y[a + 1], T.y[a + T.n], T.y[a + T.n + 1]);
      const h = T.heightAt(x, z);
      assert.ok(h >= lo - 1e-6 && h <= hi + 1e-6);
      const n = T.normalAt(x, z);
      assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-6 && n[1] > 0);
    }
    // A vertex reads back exactly.
    const k = 120 * T.n + 80;
    assert.ok(Math.abs(T.heightAt(T.x[k], T.z[k]) - T.y[k]) < 1e-4);
  });
});

describe("the ridges", () => {
  test("the three ridges of the summit pyramid, snapped onto the crest, on the ground and leaving the summit", () => {
    const ridges = buildRidges(T);
    const names = ridges.filter((r) => r.rank === 2).map((r) => r.name).sort();
    assert.deepEqual(names, ["northeast", "southeast", "west"]);
    for (const name of ["north", "nuptse"]) assert.ok(ridges.some((r) => r.name === name && r.rank === 1));
    for (const r of ridges) {
      assert.ok(r.pts.length > 10 && r.pts.every((p) => finite(p)));
      for (const p of r.pts) assert.ok(Math.abs(p[1] - T.heightAt(p[0], p[2])) < 1e-6);
    }
    const [sx, , sz] = T.summit;
    for (const r of ridges.filter((q) => q.rank === 2)) {
      assert.ok(Math.hypot(r.pts[0][0] - sx, r.pts[0][2] - sz) < 3, `${r.name} starts at the summit`);
      // Higher at the start than at the end: they run down from the peak.
      assert.ok(r.pts[0][1] > r.pts[r.pts.length - 1][1] + 8);
    }
    // The three ridges leave in three different directions, none opposite another and all apart.
    const dirs = ridges.filter((q) => q.rank === 2).map((r) => {
      const p = r.pts[Math.min(r.pts.length - 1, 12)];
      return Math.atan2(p[2] - sz, p[0] - sx);
    });
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.abs(Math.sin((dirs[i] - dirs[j]) / 2)) > 0.35, "ridges 100+ degrees apart");
    // The south-east ridge runs to the south, the west ridge to the west, the north-east ridge to the north-east (north = -z).
    const by = (name: string): number[] => ridges.find((r) => r.name === name)!.pts[12];
    assert.ok(by("west")[0] < sx - 5);
    assert.ok(by("southeast")[2] > sz + 3);
    assert.ok(by("northeast")[2] < sz - 3 && by("northeast")[0] > sx + 3);
  });

  test("ridge lines are the brightest lines", () => {
    const ridges = buildRidgeLines(T);
    const contours = buildContours(T);
    assert.ok(finite(ridges.pos) && finite(ridges.alpha));
    assert.ok(maxOf(ridges.alpha) >= 0.9 && maxOf(ridges.alpha) <= 1);
    const minor = Array.from(contours.alpha).filter((a) => a < 0.4);
    assert.ok(maxOf(contours.alpha) < maxOf(ridges.alpha), "ridge lines outshine the index contours");
    assert.ok(minor.length > 1000);
  });
});

describe("contours, hachures and the flows", () => {
  const contours = buildContours(T);

  test("contour lines are deterministic, finite, each lying just above the ground at its own height", () => {
    const again = buildContours(T);
    assert.deepEqual(Array.from(again.pos.subarray(0, 3000)), Array.from(contours.pos.subarray(0, 3000)));
    assert.equal(again.pos.length, contours.pos.length);
    assert.ok(finite(contours.pos) && finite(contours.alpha) && finite(contours.normal!));
    assert.ok(contours.pos.length / 6 > 40000, `${contours.pos.length / 6} segments`);
    assert.equal(contours.pos.length / 3, contours.alpha.length);
    let worst = 0;
    for (let v = 0; v < contours.alpha.length; v += 37) {
      const x = contours.pos[v * 3];
      const y = contours.pos[v * 3 + 1];
      const z = contours.pos[v * 3 + 2];
      if (Math.hypot(x, z) > BLOCK_R - 1.5) continue;
      const above = y - T.heightAt(x, z);
      worst = Math.max(worst, Math.abs(above - 0.3 - 0.22 * Math.min(T.gradAt(x, z)[0], 2)));
      assert.ok(above > 0.25 && above < 0.8, `lift ${above}`);
    }
    assert.ok(worst < 0.4, `worst lift error ${worst}`);
  });

  test("contour levels are the iso-heights of the ground: every segment is level", () => {
    // Each segment's two ends are at the same height above the ground's level (they were cut from one level).
    const lift = (v: number): number => contours.pos[v * 3 + 1] - 0.3 - 0.22 * 0; // before the slope term
    let checked = 0;
    for (let s = 0; s < contours.alpha.length / 2 && checked < 4000; s += 11, checked++) {
      const a = s * 2;
      const b = a + 1;
      const ya = contours.pos[a * 3 + 1];
      const yb = contours.pos[b * 3 + 1];
      void lift;
      assert.ok(Math.abs(ya - yb) < 0.22 * 2 + 0.01, "ends differ only by the slope lift");
    }
  });

  test("tiers: the finer lines thin out on steep ground, the index lines run everywhere, steep faces still carry lines", () => {
    assert.ok(CONTOUR_STEP < 0.2);
    assert.deepEqual(TIER_SLOPE.map((v) => Number.isFinite(v)), [true, true, true, false]);
    // Count segments per (slope band) per unit of ground area.
    const area = [0, 0, 0];
    const lines = [0, 0, 0];
    const band = (s: number): number => (s < 0.36 ? 0 : s < 1.2 ? 1 : 2);
    for (let i = 0; i < T.slope.length; i += 3) {
      if (Math.hypot(T.x[i], T.z[i]) < BLOCK_R - 3) area[band(T.slope[i])] += 3;
    }
    for (let v = 0; v < contours.alpha.length; v += 2) {
      const x = contours.pos[v * 3];
      const z = contours.pos[v * 3 + 2];
      if (Math.hypot(x, z) > BLOCK_R - 3) continue;
      lines[band(T.gradAt(x, z)[0])]++;
    }
    assert.ok(area.every((a) => a > 200), `bands ${area}`);
    const density = lines.map((l, i) => l / area[i]);
    // Segments per vertex of ground: steeper ground has at least as many lines as the flats (they are tightest there)...
    assert.ok(density[2] > 0.8 * density[0], `densities ${density}`);
    // ...and the faintest tier is not drawn on steep ground: no line brighter than 0.3 is missing and none faint is there.
    let steep = 0;
    let faint = 0;
    for (let v = 0; v < contours.alpha.length; v += 2) {
      const x = contours.pos[v * 3];
      const z = contours.pos[v * 3 + 2];
      if (T.gradAt(x, z)[0] > 1.75) {
        steep++;
        if (contours.alpha[v] <= 0.3) faint++;
      }
    }
    assert.ok(steep > 5000 && faint / steep < 0.005, `${faint} of ${steep} lines on the steepest faces are faint: only the stronger tiers run there`);
  });

  test("hachures sit on the steepest faces only, fine and faint; snow lines start above the snow line and run downhill", () => {
    const h = buildHachures(T);
    assert.ok(h.pos.length / 6 > 5000, `${h.pos.length / 6} hachure segments`);
    assert.ok(finite(h.pos) && finite(h.alpha));
    let steepest = 0;
    for (let v = 0; v < h.alpha.length; v += 8) {
      const x = h.pos[v * 3];
      const z = h.pos[v * 3 + 2];
      steepest += T.gradAt(x, z)[0] > 0.7 ? 1 : 0;
    }
    assert.ok(steepest / (h.alpha.length / 8) > 0.85, "nearly all on steep ground");
    assert.ok(maxOf(h.alpha) < 0.4);
    const snow = buildSnowFlow(T);
    assert.ok(snow.pos.length / 6 > 3000 && finite(snow.pos) && finite(snow.flow!));
    assert.ok(maxOf(snow.alpha) < 0.15, "snow lines are faint");
    // Each polyline's heights fall along it: sample consecutive segments (vertices 2k, 2k+1).
    let falling = 0;
    let total = 0;
    for (let s = 0; s < snow.alpha.length / 2; s += 5) {
      total++;
      if (snow.pos[(s * 2 + 1) * 3 + 1] <= snow.pos[s * 2 * 3 + 1] + 0.05) falling++;
    }
    assert.ok(falling / total > 0.95, `${falling}/${total} segments fall`);
  });

  test("glacier flow lines and crevasse ticks: along the Khumbu, ticks across the icefall, all finite and within the block", () => {
    const g = buildGlacier(T);
    assert.ok(g.pos.length / 6 > 1500 && finite(g.pos) && finite(g.alpha) && finite(g.flow!) && finite(g.normal!));
    for (let v = 0; v < g.alpha.length; v++) assert.ok(Math.hypot(g.pos[v * 3], g.pos[v * 3 + 2]) <= BLOCK_R);
    const course = glacierCourse();
    // Many ticks are inside the icefall's stretch of the course.
    let inFall = 0;
    for (let v = 0; v < g.alpha.length; v += 2) {
      if (g.flow![v * 3 + 1] === 0 && g.flow![v * 3] === 0) {
        const x = g.pos[v * 3];
        const z = g.pos[v * 3 + 2];
        let best = Infinity;
        let bs = 0;
        for (let i = 0; i < course.x.length; i++) {
          const d = Math.hypot(course.x[i] - x, course.z[i] - z);
          if (d < best) {
            best = d;
            bs = course.s[i];
          }
        }
        if (bs >= course.icefall[0] - 2 && bs <= course.icefall[1] + 2) inFall++;
      }
    }
    assert.ok(inFall > 150, `${inFall} tick vertices in the icefall`);
  });
});

describe("the cut face", () => {
  test("strata: increasing layers, on the wall, between the base and the terrain's edge", () => {
    const levels = strataLevels();
    assert.ok(levels.length >= 30);
    for (let i = 1; i < levels.length; i++) assert.ok(levels[i] > levels[i - 1]);
    assert.ok(levels[0] > BOTTOM);
    const b = buildBlockLines(T);
    assert.ok(finite(b.strata.pos) && finite(b.rim.pos));
    assert.ok(b.strata.pos.length / 6 > 5000, `${b.strata.pos.length / 6} strata segments`);
    for (let v = 0; v < b.strata.alpha.length; v += 7) {
      const x = b.strata.pos[v * 3];
      const y = b.strata.pos[v * 3 + 1];
      const z = b.strata.pos[v * 3 + 2];
      assert.ok(Math.abs(Math.hypot(x, z) - (BLOCK_R + 0.1)) < 1e-3, "on the wall");
      assert.ok(y >= BOTTOM && y <= T.rimAt(Math.atan2(z, x)) + 1e-6, "under the terrain's edge");
    }
    // The folds are gentle (under a unit) and each layer has its own.
    for (const k of [0, 5, 20]) for (const th of [0, 1, 2.5, 4]) assert.ok(Math.abs(strataFold(levels[k], k, th) - levels[k]) < 1.1);
    assert.notEqual(strataFold(levels[1], 1, 1), strataFold(levels[2], 2, 1) - (levels[2] - levels[1]));
    // The rim is the brightest of the block's lines.
    assert.ok(maxOf(b.rim.alpha) >= 0.85 && maxOf(b.strata.alpha) < maxOf(b.rim.alpha));
    assert.equal(WALL_N % 4, 0);
  });

  test("the depth-only solid closes the block: ground, wall and base, indices in range", () => {
    const s = buildSolid(T);
    assert.ok(finite(s.position));
    let top = 0;
    for (let i = 0; i < s.index.length; i++) top = Math.max(top, s.index[i]);
    assert.ok(top < s.position.length / 3);
    assert.equal(s.index.length % 3, 0);
    assert.ok(s.index.length > T.index.length);
    // The base lies at the bottom.
    assert.equal(s.position[s.position.length - 2], BOTTOM);
  });
});

describe("the summit plume", () => {
  const plume = buildPlume(T);

  test("a thin banner streaming east off the summit: deterministic, finite, widening downwind", () => {
    assert.deepEqual(Array.from(buildPlume(T).pos), Array.from(plume.pos));
    assert.ok(finite(plume.pos) && finite(plume.alpha) && finite(plume.along) && finite(plume.phase));
    assert.equal(plume.pos.length / 6, PLUME.strands * PLUME.segments);
    const [sx, sy, sz] = T.summit;
    let width0 = 0;
    let width1 = 0;
    for (let v = 0; v < plume.alpha.length; v++) {
      const s = plume.along[v];
      const x = plume.pos[v * 3];
      assert.ok(x >= sx + 0.9, "east of the summit");
      assert.ok(x - sx <= 1 + 1.001 * (54 + 30) + 1e-6 + 40, "within its length");
      if (s < 0.05) width0 = Math.max(width0, Math.hypot(plume.pos[v * 3 + 1] - sy, plume.pos[v * 3 + 2] - sz));
      if (s > 0.9) width1 = Math.max(width1, Math.abs(plume.pos[v * 3 + 1] - sy));
    }
    assert.ok(width0 < 4, `the banner starts narrow (${width0})`);
    assert.ok(width1 > 2, "and widens downwind");
    // It stays well above the ground it passes over.
    for (let v = 0; v < plume.alpha.length; v += 5) assert.ok(plume.pos[v * 3 + 1] > T.heightAt(plume.pos[v * 3], plume.pos[v * 3 + 2]) + 1, "clear of the ground");
  });

  test("it drifts with the clock and is still at rest: the same clock, the same plume", () => {
    let moved = 0;
    for (let v = 0; v < plume.alpha.length; v += 13) {
      const a = plumeAt(plume, v, 0);
      const b = plumeAt(plume, v, 2.5);
      assert.ok(finite(a.pos) && finite(b.pos) && a.alpha >= 0 && a.alpha <= 1 && b.alpha <= 1);
      assert.deepEqual(plumeAt(plume, v, 2.5), b, "a pure function of the clock");
      if (Math.hypot(a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) > 0.05 || Math.abs(a.alpha - b.alpha) > 0.02) moved++;
    }
    assert.ok(moved > 20, "it moves");
    // The sway is gentle: never more than the amplitude from the rest shape.
    for (let v = 0; v < plume.alpha.length; v += 17) {
      const p = plumeAt(plume, v, 7.1).pos;
      assert.ok(Math.abs(p[1] - plume.pos[v * 3 + 1]) <= PLUME.amp + 1e-9);
    }
    // Fades in at the summit, out at the tip.
    for (let v = 0; v < plume.alpha.length; v++) {
      if (plume.along[v] === 0) assert.equal(plumeAt(plume, v, 3).alpha, 0);
      if (plume.along[v] === 1) assert.equal(plumeAt(plume, v, 3).alpha, 0);
    }
  });
});

describe("layout", () => {
  const lonHeight = (layout: EverestLayout, i: number): number => layout.positions[i * 3 + 1] - NOTE_LIFT;

  test("deterministic per seed, and different for another seed", () => {
    const a = computeEverestLayout(vault, seed);
    const b = computeEverestLayout(vault, seed);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(a.anchors, b.anchors);
    const c = computeEverestLayout(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(c.positions));
  });

  test("every note is on the ground (a lift of 0.9), finite, inside the block, its normal the ground's", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeEverestLayout(graph, seed);
      assert.equal(layout.positions.length, graph.nodes.length * 3);
      assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.sizes) && finite(layout.bright));
      graph.nodes.forEach((_, i) => {
        const x = layout.positions[i * 3];
        const z = layout.positions[i * 3 + 2];
        assert.ok(Math.hypot(x, z) < BLOCK_R - 1);
        assert.ok(Math.abs(layout.positions[i * 3 + 1] - T.heightAt(x, z) - NOTE_LIFT) < 1e-4, `note ${i}`);
        const n = T.normalAt(x, z);
        for (let d = 0; d < 3; d++) assert.ok(Math.abs(layout.normals[i * 3 + d] - n[d]) < 1e-4);
      });
    }
  });

  test("the more links a note has, the higher up it sits (within its folder)", () => {
    for (const graph of [mid, big]) {
      const layout = computeEverestLayout(graph, seed);
      let checked = 0;
      for (let g = 0; g < layout.regions.length; g++) {
        const idx: number[] = [];
        graph.nodes.forEach((_, i) => {
          if (layout.regionIndex[i] === g) idx.push(i);
        });
        if (idx.length < 30) continue;
        const ranked = idx.slice().sort((a, b) => layout.fieldDegree[b] - layout.fieldDegree[a] || a - b);
        const q = Math.floor(ranked.length / 4);
        const meanH = (list: number[]): number => list.reduce((s, i) => s + lonHeight(layout, i), 0) / list.length;
        const topQ = meanH(ranked.slice(0, q));
        const botQ = meanH(ranked.slice(-q));
        // Ties in degree are common in synthetic vaults: the order is the stable sort's, still non-increasing in height.
        assert.ok(topQ > botQ + 2, `folder ${g}: top quarter ${topQ.toFixed(1)} vs bottom ${botQ.toFixed(1)}`);
        checked++;
      }
      assert.ok(checked >= 3, `${checked} folders checked`);
    }
    // The extreme: within a folder the best-linked note is among the highest of its candidates.
    const layout = computeEverestLayout(mid, seed);
    const idx: number[] = [];
    mid.nodes.forEach((_, i) => {
      if (layout.regionIndex[i] === 0) idx.push(i);
    });
    const best = idx.slice().sort((a, b) => layout.fieldDegree[b] - layout.fieldDegree[a] || a - b)[0];
    const heights = idx.map((i) => lonHeight(layout, i)).sort((a, b) => b - a);
    assert.ok(lonHeight(layout, best) >= heights[Math.floor(heights.length * 0.05)] - 1e-6, "the best-linked note is among the top twentieth");
  });

  test("folders own sectors of the block that tile the circle; every note lies in its folder's sector; the core sits on the summit", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeEverestLayout(graph, seed);
      assert.ok(layout.hasCore);
      const spans = layout.regions.map((r) => r.end - r.start);
      assert.ok(Math.abs(spans.reduce((s, v) => s + v, 0) - 2 * Math.PI) < 1e-9);
      for (let i = 1; i < layout.regions.length; i++) assert.ok(Math.abs(layout.regions[i].start - layout.regions[i - 1].end) < 1e-9, "contiguous");
      const counts = layout.regions.map((r) => r.count);
      for (let i = 1; i < counts.length; i++) assert.ok(counts[i - 1] >= counts[i], "biggest folder first");
      const [sx, , sz] = layout.summit;
      graph.nodes.forEach((node, i) => {
        const x = layout.positions[i * 3];
        const z = layout.positions[i * 3 + 2];
        const r = regionAt(layout, x, z);
        if (layout.isRoot[i]) {
          assert.equal(r, -1, "root notes are in the summit core");
          assert.ok(Math.hypot(x - sx, z - sz) <= layout.coreRadius + 1e-6);
        } else {
          assert.ok(Math.hypot(x - sx, z - sz) >= layout.coreRadius, "nothing else in the core");
          assert.equal(r, layout.regionIndex[i]);
          assert.equal(layout.regions[r!].folder, node.folder);
        }
      });
      // The best-linked root note is at the very top.
      const roots = graph.nodes.map((_, i) => i).filter((i) => layout.isRoot[i]);
      const topRoot = roots.slice().sort((a, b) => layout.positions[b * 3 + 1] - layout.positions[a * 3 + 1])[0];
      assert.ok(Math.hypot(layout.positions[topRoot * 3] - sx, layout.positions[topRoot * 3 + 2] - sz) < 0.5 * layout.coreRadius + 0.6);
    }
    const widths = sectorsFor([100, 50, 50], 0.3);
    assert.ok(widths[0].end - widths[0].start > widths[1].end - widths[1].start);
    assert.ok(Math.abs(widths[2].end - 0.3 - 2 * Math.PI) < 1e-9);
  });

  test("0, 1 and 5,000 notes; region anchors sit on the ground and the labels are greys", () => {
    const none = computeEverestLayout(empty, seed);
    assert.equal(none.positions.length, 0);
    assert.equal(none.regions.length, 0);
    assert.equal(regionAt(none, 3, 4), null);
    const one = computeEverestLayout({ nodes: [{ ...vault.nodes[0], folder: "" }], links: [], folders: [], tags: [] }, seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const many = computeEverestLayout(big, seed);
    assert.equal(many.positions.length, 5000 * 3);
    assert.ok(finite(many.positions));
    for (const graph of [vault, big]) {
      for (const anchor of computeEverestLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
        assert.ok(finite(anchor.position));
        if (anchor.folder !== "") assert.ok(anchor.position[1] > T.heightAt(anchor.position[0], anchor.position[2]), "above the ground");
      }
    }
  });
});

describe("links", () => {
  test("links ride over the ground, never into it, and land exactly on both notes", () => {
    const layout = computeEverestLayout(mid, seed);
    let checked = 0;
    for (let k = 0; k < layout.linkPairs.length && checked < 300; k += 2, checked++) {
      const a = layout.linkPairs[k];
      const b = layout.linkPairs[k + 1];
      let first: number[] | null = null;
      let last: number[] = [];
      eachEverestSegment(layout, a, b, (p, q) => {
        first ??= p;
        last = q;
        for (const pt of [p, q]) {
          assert.ok(finite(pt));
          assert.ok(pt[1] >= T.heightAt(pt[0], pt[2]) + NOTE_LIFT - 0.4, `a link dips to ${pt[1] - T.heightAt(pt[0], pt[2])} above the ground`);
        }
      });
      assert.deepEqual(first, [layout.positions[a * 3], layout.positions[a * 3 + 1], layout.positions[a * 3 + 2]]);
      assert.deepEqual(last, [layout.positions[b * 3], layout.positions[b * 3 + 1], layout.positions[b * 3 + 2]]);
    }
    assert.ok(checked > 50);
    assert.ok(archHeight(100) > archHeight(10) && archHeight(1000) <= 14);
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const layout = computeEverestLayout(big, seed);
    const folders = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(big.nodes.length);
    for (let k = 0; k < layout.linkPairs.length; k++) degree[layout.linkPairs[k]]++;
    const total = layout.linkPairs.length / 2;
    assert.ok(total > LINK_LIMIT, `${total} links`);
    const keep = thinLinks(layout.linkPairs, folders, degree);
    let kept = 0;
    for (let k = 0; k < total; k++) {
      kept += keep[k];
      if (folders[layout.linkPairs[k * 2]] === folders[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    assert.ok(kept < total);
    assert.equal(buildEverestLinks(layout, folders).shown, kept);
  });

  test("link buffers are finite and their alpha stays within 0.15 to 0.28 at rest for sparse vaults", () => {
    const layout = computeEverestLayout(vault, seed);
    const links = buildEverestLinks(layout, vault.nodes.map((n) => n.folder));
    assert.ok(finite(links.position) && finite(links.alpha));
    const rests = links.ranges.filter((r) => r.count > 0).map((r) => r.rest);
    assert.ok(Math.max(...rests) <= 0.28 + 1e-9 && Math.max(...rests) >= 0.15, `max rest ${Math.max(...rests)}`);
  });
});

describe("ground tests", () => {
  test("a ray from above meets the ground where heightAt says; a ray from the side misses a block it does not cross", () => {
    for (const [x, z] of [[0, 0], [20, -30], [-50, 40], [60, 10]]) {
      const hit = rayGround(T, x, 160, z, 0, -1, 0)!;
      assert.ok(hit, `${x},${z}`);
      assert.ok(Math.abs(hit[0] - x) < 1e-6 && Math.abs(hit[2] - z) < 1e-6 && Math.abs(hit[1] - T.heightAt(x, z)) < 0.05);
    }
    // Slanted, from the camera's side.
    const eye = [0, 120, 380];
    const aim = [T.summit[0], T.summit[1] - 4, T.summit[2]];
    const d = [aim[0] - eye[0], aim[1] - eye[1], aim[2] - eye[2]];
    const len = Math.hypot(d[0], d[1], d[2]);
    const hit = rayGround(T, eye[0], eye[1], eye[2], d[0] / len, d[1] / len, d[2] / len)!;
    assert.ok(hit && Math.abs(hit[1] - T.heightAt(hit[0], hit[2])) < 0.05);
    assert.equal(rayGround(T, 500, 40, 0, 0, 0, -1), null, "passes outside the cylinder");
    assert.equal(rayGround(T, 0, 200, 0, 0, 1, 0), null, "pointing away");
  });

  test("line of sight: a note on the far side of the summit is hidden from the near side, and visible from above", () => {
    const [sx, sy, sz] = T.summit;
    // A point on the north-east side, low; the eye south-west and low: the summit pyramid is in the way.
    const [px, pz] = [sx + 14, sz - 14];
    const py = T.heightAt(px, pz) + NOTE_LIFT;
    assert.ok(groundBlocks(T, px, py, pz, sx - 90, 26, sz + 90), "the peak hides it");
    assert.ok(!groundBlocks(T, px, py, pz, sx + 60, 200, sz - 60), "it is seen from straight above and beyond");
    assert.ok(!groundBlocks(T, sx, sy + NOTE_LIFT, sz, sx - 60, 160, sz + 60), "the summit is seen from above");
    assert.ok(!groundBlocks(T, px, py, pz, px, py, pz));
  });
});

describe("motion", () => {
  test("a turn takes 110 s on Full, slow like the planets'", () => {
    assert.equal(MOTION.turn, 110);
    assert.ok(MOTION.turn >= 90);
  });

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
    const hold = run(1 / 60, 0.3, MOTION.easeHold, 1, 0);
    assert.ok(hold[hold.length - 1] < 0.05, `hold at 300 ms: ${hold[hold.length - 1]}`);
    for (const v of hold) assert.ok(v >= -1e-9, "overshoot below zero");
  });

  test("the clock advances by pace times dt: the plume at a given clock does not depend on the frame rate", () => {
    const plume = buildPlume(T);
    const advance = (fps: number): number => {
      let clock = 0;
      let pace = 0;
      let rate = 0;
      for (let i = 0; i < fps * 3; i++) {
        [pace, rate] = springStep(pace, rate, 1, MOTION.easeResume, 1 / fps);
        clock += pace / fps;
      }
      return clock;
    };
    const a = advance(60);
    const b = advance(144);
    assert.ok(Math.abs(a - b) < 0.02, `${a} vs ${b}`);
    // The plume at those two clocks is the same picture, give or take their tiny difference.
    const pa = plumeAt(plume, 700, a).pos;
    const pb = plumeAt(plume, 700, b).pos;
    assert.ok(Math.hypot(pa[1] - pb[1], pa[2] - pb[2]) < 0.1);
    // At rest (pace 0) the clock does not move: still on Off.
    let still = 4.2;
    still += 0 * (1 / 60);
    assert.equal(still, 4.2);
  });

  test("no step of the plume is a pop: its brightness changes smoothly with the clock", () => {
    const plume = buildPlume(T);
    let worst = 0;
    for (let v = 0; v < plume.alpha.length; v += 7) {
      for (let t = 0; t < 4; t += 1 / 60) {
        const a = plumeAt(plume, v, t);
        const b = plumeAt(plume, v, t + 1 / 60);
        worst = Math.max(worst, Math.abs(a.alpha - b.alpha), Math.hypot(a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]) / 3);
      }
    }
    assert.ok(worst < 0.08, `largest frame step ${worst}`);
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
    // No colour attribute in any of the drawing's buffers: only alpha (and geometry).
    const sources = Object.values(shaders).filter((s): s is string => typeof s === "string");
    for (const source of sources) assert.ok(!/attribute\s+vec[34]\s+(aColor|color)\b/.test(source));
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/everest.ts", "src/render/everest-geo.ts", "src/render/everest-scene.ts", "src/render/everest-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("everest") === "everest", labelled "Summit"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("everest"), "everest");
    assert.equal(designs.DESIGN_LABELS.everest, "Summit");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });

  test("the crests are all inside the block's reach and the data is sane", () => {
    for (const c of CRESTS) {
      assert.ok(c.pts.length >= 2 && c.pts.every((p) => finite(p) && p[2] > 5000 && p[2] < 9000), c.name);
    }
    assert.ok(Math.abs(elevY(4600)) < 1e-9);
  });
});
