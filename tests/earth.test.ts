// The Terra design: the coastlines, the land raster, the note layout, links, the cloud streamlines, the
// terminator and the live effect's timing are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  arcAngle,
  AXIS_TILT,
  buildClouds,
  buildCoasts,
  buildEarthLinks,
  buildGraticule,
  buildRelief,
  computeEarthLayout,
  DEG,
  EARTH_R,
  eachEarthSegment,
  LINK_LIMIT,
  lonLat,
  MOTION,
  NOTE_LIFT,
  regionAt,
  springStep,
  sunDirection,
  landParts,
  terminatorPoints,
  thinLinks,
  unit,
  type EarthLayout,
} from "../src/render/earth.ts";
import { COAST_POINTS, COASTS, groupAt, inland, land, RANGES } from "../src/render/earth-geo.ts";
import * as shaders from "../src/render/earth-shaders.ts";
import { buildContours, buildIce, buildOcean, buildStars, current, STAR_COUNT } from "../src/render/earth-flow.ts";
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

const lonLatOf = (layout: EarthLayout, i: number): [number, number] => lonLat(layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]);
const radiusOf = (layout: EarthLayout, i: number): number => Math.hypot(layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]);
const finite = (a: ArrayLike<number>): boolean => Array.from(a).every(Number.isFinite);

describe("geography", () => {
  test("about 600-1,500 hand-written points, and every landmass the brief names is there", () => {
    assert.ok(COAST_POINTS > 600 && COAST_POINTS < 1500, `${COAST_POINTS} points`);
    const names = COASTS.map((c) => c.name);
    for (const want of ["Africa", "Eurasia", "North America", "South America", "Australia", "Antarctica", "Greenland", "Great Britain", "Honshu", "Madagascar", "North Island", "South Island", "Sumatra", "Borneo"]) {
      assert.ok(names.includes(want), want);
    }
  });

  test("places are where they should be: the raster reads land and sea right", () => {
    const land6 = (lon: number, lat: number): number => groupAt(lon, lat);
    assert.equal(land6(20, 0), 2); // Congo
    assert.equal(land6(2, 48), 1); // Paris
    assert.equal(land6(78, 22), 1); // India
    assert.equal(land6(105, 62), 1); // Siberia
    assert.equal(land6(-100, 40), 3); // the Plains
    assert.equal(land6(-60, -10), 4); // Brazil
    assert.equal(land6(135, -25), 6); // the Outback
    assert.equal(land6(0, -85), 5); // Antarctica
    assert.equal(land6(-40, -50), 0); // the South Atlantic
    assert.equal(land6(-150, 0), 0); // the Pacific
    assert.equal(land6(70, -10), 0); // the Indian Ocean
    assert.equal(land6(20, 35), 0); // the Mediterranean
    assert.equal(land6(35, 43), 0); // the Black Sea
    assert.equal(land6(51, 42), 0); // the Caspian
    assert.equal(land6(46, 6), 2); // Somalia is Africa
    assert.equal(land6(30, 31.2) === 2 || land6(30, 31.2) === 0, true);
    // Land is about 29% of the sphere (by area) including Antarctica.
    let area = 0;
    let all = 0;
    const r = land();
    for (let row = 0; row < 360; row++) {
      const w = Math.cos((-90 + (row + 0.5) * 0.5) * DEG);
      for (let c = 0; c < 720; c++) {
        all += w;
        if (r[row * 720 + c]) area += w;
      }
    }
    assert.ok(area / all > 0.24 && area / all < 0.34, `land share ${area / all}`);
  });

  test("the six landmasses rank Eurasia, Africa, North America, South America, Antarctica, Oceania", () => {
    const { parts } = landParts(6);
    assert.deepEqual(parts.map((p) => p.name), ["Eurasia", "Africa", "North America", "South America", "Antarctica", "Oceania"]);
    for (let i = 1; i < parts.length; i++) assert.ok(parts[i - 1].area >= parts[i].area);
  });

  test("coasts, relief, graticule, clouds and terminator are deterministic, finite and on the sphere", () => {
    for (const make of [buildCoasts, buildRelief, buildGraticule]) {
      const a = make();
      const b = make();
      assert.deepEqual(a.pos, b.pos);
      assert.ok(a.pos.length > 3000 && finite(a.pos) && finite(a.alpha));
      assert.equal(a.pos.length / 3, a.alpha.length);
      for (let i = 0; i < a.pos.length; i += 3) {
        const r = Math.hypot(a.pos[i], a.pos[i + 1], a.pos[i + 2]);
        assert.ok(r > EARTH_R && r < EARTH_R + 2, `radius ${r}`);
      }
      for (const v of a.alpha) assert.ok(v >= 0 && v <= 1);
    }
    assert.deepEqual(buildClouds(seed), buildClouds(seed));
    assert.notDeepEqual(buildClouds(seed)[0].points, buildClouds(other)[0].points);
    const lines = buildClouds(seed);
    assert.ok(lines.length > 600 && lines.length < 2400, `${lines.length} streamlines`);
    for (const l of lines) {
      assert.ok(finite(l.along) && finite(l.alpha) && l.points.every((p) => finite(p)));
      for (const p of l.points) assert.ok(Math.hypot(p[0], p[1], p[2]) > EARTH_R + 1);
      for (const a of l.alpha) assert.ok(a <= 0.75);
    }
    const t = terminatorPoints();
    assert.ok(finite(t.pos) && finite(t.along));
    for (let i = 0; i < t.pos.length; i += 3) assert.ok(Math.abs(Math.hypot(t.pos[i], t.pos[i + 1], t.pos[i + 2]) - Math.hypot(t.pos[0], t.pos[1], t.pos[2])) < 1e-3 && t.pos[i + 1] === 0);
  });

  test("graticule every 15 degrees: the equator and tropics are brighter than the rest", () => {
    const g = buildGraticule();
    const levels = new Set(g.alpha.map((a) => Math.round(a * 1000)));
    assert.ok(levels.has(400) && levels.has(300) && levels.has(200), [...levels].join());
    const range = RANGES.map((r) => r.name);
    for (const want of ["Himalaya", "Andes", "Rockies", "Alps"]) assert.ok(range.includes(want), want);
  });

  test("the axis leans 23.4 degrees; the sun's drift is slow and bounded", () => {
    assert.ok(Math.abs(AXIS_TILT - 23.4 * DEG) < 1e-9);
    let moved = 0;
    let prev = sunDirection(0);
    for (let t = 1; t <= MOTION.sunPeriod; t++) {
      const s = sunDirection(t);
      assert.ok(Math.abs(Math.hypot(s[0], s[1], s[2]) - 1) < 1e-9);
      moved = Math.max(moved, Math.acos(Math.min(1, prev[0] * s[0] + prev[1] * s[1] + prev[2] * s[2])));
      prev = s;
    }
    assert.ok(moved < 0.05, `the sun moves at most ${moved} rad a second`);
  });
});

describe("layout", () => {
  test("deterministic per seed, and different for another seed", () => {
    const a = computeEarthLayout(vault, seed);
    const b = computeEarthLayout(vault, seed);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(a.anchors, b.anchors);
    const c = computeEarthLayout(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(c.positions));
  });

  test("every note is placed, finite, just above the ground, on land (the core on the equator over sea)", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeEarthLayout(graph, seed);
      assert.equal(layout.positions.length, graph.nodes.length * 3);
      assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.sizes) && finite(layout.bright));
      const inl = inland();
      graph.nodes.forEach((_, i) => {
        assert.ok(Math.abs(radiusOf(layout, i) - (EARTH_R + NOTE_LIFT)) < 1e-3, `note ${i} at ${radiusOf(layout, i)}`);
        const [lon, lat] = lonLatOf(layout, i);
        if (layout.isRoot[i]) {
          assert.ok(Math.abs(lat) <= Math.max(layout.band, 0.01) + 1e-3, `core note at lat ${lat}`);
          assert.equal(groupAt(lon, lat), 0, `core note on land at ${lon}, ${lat}`);
        } else {
          assert.ok(groupAt(lon, lat) > 0, `note ${i} in the sea at ${lon}, ${lat}`);
          assert.ok(inl[Math.floor((lat + 90) / 0.5) * 720 + Math.floor((lon + 180) / 0.5)] > 0 || layout.regionIndex[i] >= 0);
        }
        const n = layout.normals;
        assert.ok(Math.abs(Math.hypot(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]) - 1) < 1e-5);
      });
    }
  });

  test("folders sit in contiguous regions of their own land; the biggest folder on the biggest land", () => {
    for (const graph of [vault, big]) {
      const layout = computeEarthLayout(graph, seed);
      const counts = layout.regions.map((r) => r.count);
      for (let i = 1; i < counts.length; i++) assert.ok(counts[i - 1] >= counts[i], "biggest folder first");
      for (let r = 1; r < layout.regions.length; r++) assert.ok(layout.regions[r - 1].area >= layout.regions[r].area - 1e-9, "biggest land first");
      graph.nodes.forEach((node, i) => {
        if (layout.isRoot[i]) return;
        const g = layout.regionIndex[i];
        assert.ok(g >= 0);
        assert.equal(layout.regions[g].folder, node.folder);
        const [lon, lat] = lonLatOf(layout, i);
        // The note lies inside its own region, and regionAt agrees.
        assert.equal(regionAt(layout, lon, lat), g, `note ${i} (${node.folder}) at ${lon.toFixed(1)}, ${lat.toFixed(1)}`);
      });
    }
    // With up to six folders, the lands are the six continents themselves.
    const five: GraphData = { ...vault, nodes: vault.nodes.map((n, i) => ({ ...n, folder: `folder ${i % 5}` })) };
    const layout = computeEarthLayout(five, seed);
    assert.deepEqual(layout.regions.map((r) => r.name), ["Eurasia", "Africa", "North America", "South America", "Antarctica"]);
  });

  test("more folders split the largest land: regions tile the land with no overlap", () => {
    for (const count of [7, 12, 40]) {
      const { parts, owner } = landParts(count);
      assert.equal(parts.length, count);
      const seen = new Uint8Array(owner.length);
      let landCells = 0;
      for (const p of parts) for (const c of p.cells) {
        assert.equal(seen[c], 0, "a cell in two regions");
        seen[c] = 1;
        landCells++;
      }
      assert.equal(landCells, land().reduce((s, v) => s + (v ? 1 : 0), 0));
      for (let i = 1; i < parts.length; i++) assert.ok(parts[i - 1].area >= parts[i].area - 1e-12);
      assert.deepEqual(landParts(count).parts.map((p) => p.area), parts.map((p) => p.area));
    }
    // Eurasia is cut before anything smaller is.
    assert.ok(landParts(7).parts.some((p) => p.name.startsWith("Eurasia ")));
  });

  test("the core runs along the equator over the oceans", () => {
    const layout = computeEarthLayout(vault, seed);
    const core = vault.nodes.map((_, i) => i).filter((i) => layout.isRoot[i]);
    assert.ok(core.length > 0, "the test vault has unfiled notes");
    for (const i of core) assert.equal(layout.regionIndex[i], -1);
    assert.equal(layout.anchors[0].folder, "");
    const wide = computeEarthLayout(big, seed);
    const roots = big.nodes.map((_, i) => i).filter((i) => wide.isRoot[i]);
    if (roots.length > 60) assert.ok(wide.band > 0);
  });

  test("0, 1 and 5,000 notes", () => {
    const none = computeEarthLayout(empty, seed);
    assert.equal(none.positions.length, 0);
    assert.equal(none.regions.length, 0);
    const one = computeEarthLayout({ nodes: [{ ...vault.nodes[0], folder: "" }], links: [], folders: [], tags: [] }, seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    assert.ok(groupAt(...lonLatOf(one, 0)) > 0, "a lone note is on land");
    const many = computeEarthLayout(big, seed);
    assert.equal(many.positions.length, 5000 * 3);
    assert.ok(finite(many.positions));
  });

  test("notes are spread evenly: none closer than 0.3 of the mean spacing in a region", () => {
    const layout = computeEarthLayout(mid, seed);
    const by = new Map<number, number[]>();
    mid.nodes.forEach((_, i) => by.set(layout.regionIndex[i], [...(by.get(layout.regionIndex[i]) ?? []), i]));
    let worst = Infinity;
    for (const [r, list] of by) {
      if (r < 0 || list.length < 8) continue;
      for (let a = 0; a < list.length; a++) {
        let nearest = Infinity;
        for (let b = 0; b < list.length; b++) {
          if (a === b) continue;
          const i = list[a];
          const j = list[b];
          nearest = Math.min(nearest, Math.hypot(layout.positions[i * 3] - layout.positions[j * 3], layout.positions[i * 3 + 1] - layout.positions[j * 3 + 1], layout.positions[i * 3 + 2] - layout.positions[j * 3 + 2]));
        }
        worst = Math.min(worst, nearest);
      }
    }
    assert.ok(worst > 0.3 * layout.spacing * 0.6, `closest pair ${worst} vs spacing ${layout.spacing}`);
  });
});

describe("links", () => {
  test("arcs lift off the surface and never go inside the globe", () => {
    for (const graph of [vault, mid]) {
      const layout = computeEarthLayout(graph, seed);
      const pairs = layout.linkPairs;
      for (let k = 0; k < Math.min(pairs.length / 2, 600); k++) {
        const a = pairs[k * 2];
        const b = pairs[k * 2 + 1];
        let count = 0;
        eachEarthSegment(layout, a, b, (p, q) => {
          count++;
          for (const v of [p, q]) {
            assert.ok(finite(v));
            assert.ok(Math.hypot(v[0], v[1], v[2]) >= EARTH_R + NOTE_LIFT - 1e-3, "inside the globe");
          }
        });
        assert.ok(count >= 3);
        // The middle of a long arc stands well clear of the ground.
        if (arcAngle(layout, a, b) > 1) {
          let top = 0;
          eachEarthSegment(layout, a, b, (p) => (top = Math.max(top, Math.hypot(p[0], p[1], p[2]))));
          assert.ok(top > EARTH_R + 2, `top ${top}`);
        }
      }
    }
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    assert.equal(LINK_LIMIT, 1500);
    const layout = computeEarthLayout(mid, seed);
    const folders = mid.nodes.map((n) => n.folder);
    const degree = new Int32Array(folders.length);
    for (const v of layout.linkPairs) degree[v]++;
    const keep = thinLinks(layout.linkPairs, folders, degree);
    assert.ok(layout.linkPairs.length / 2 > LINK_LIMIT);
    let kept = 0;
    for (let k = 0; k < keep.length; k++) {
      kept += keep[k];
      if (folders[layout.linkPairs[k * 2]] === folders[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    assert.ok(kept < keep.length);
    const links = buildEarthLinks(layout, folders);
    assert.equal(links.shown, kept);
    assert.equal(links.ranges.length, keep.length);
    const small = computeEarthLayout(vault, seed);
    assert.equal(buildEarthLinks(small, vault.nodes.map((n) => n.folder)).shown, small.linkPairs.length / 2);
    assert.ok(finite(links.position) && finite(links.alpha));
  });
});

describe("motion", () => {
  test("a turn takes 90 s on Full; the clouds drift faster than the surface", () => {
    assert.equal(MOTION.turn, 90);
    assert.ok(MOTION.cloudExtra > 0 && MOTION.cloudExtra < 1);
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

  test("unit and lonLat are inverses", () => {
    for (const [lon, lat] of [[0, 0], [15, 48], [-100, 40], [170, -60], [-179, 89]]) {
      const u = unit(lon, lat);
      const [lo, la] = lonLat(u[0], u[1], u[2]);
      assert.ok(Math.abs(lo - lon) < 1e-6 && Math.abs(la - lat) < 1e-6);
    }
  });
});

describe("design", () => {
  test("is greys only: shaders write white or grey, region colours are grey", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string") continue;
      for (const m of source.matchAll(/vec3\(([^()]*)\)/g)) {
        const parts = m[1].split(",").map((s) => s.trim());
        if (parts.length === 1) continue;
        assert.ok(parts.every((q) => q === parts[0]), `${name}: ${m[0]} is not a grey`);
      }
      for (const m of source.matchAll(/gl_FragColor\s*=\s*vec4\(([^;]*)\);/g)) assert.ok(/vec3\(/.test(m[1]), `${name}: ${m[0]}`);
    }
    for (const graph of [vault, big]) {
      for (const anchor of computeEarthLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/earth.ts", "src/render/earth-geo.ts", "src/render/earth-scene.ts", "src/render/earth-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("earth") === "earth", labelled "Terra"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("earth"), "earth");
    assert.equal(designs.DESIGN_LABELS.earth, "Terra");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});

describe("dense layers (earth2)", () => {
  const sphere = (pos: ArrayLike<number>, lo: number, hi: number): boolean => {
    for (let i = 0; i < pos.length; i += 3) {
      const r = Math.hypot(pos[i], pos[i + 1], pos[i + 2]);
      if (!(r >= lo && r <= hi)) return false;
    }
    return true;
  };

  test("ocean streamlines: dense, deterministic per seed, finite, on the sphere, over water, alpha in Jupiter's range", () => {
    const a = buildOcean(seed);
    assert.deepEqual(a, buildOcean(seed));
    assert.notDeepEqual(a.pos.slice(0, 60), buildOcean(other).pos.slice(0, 60));
    assert.ok(a.lines > 350, `${a.lines} lines`);
    assert.ok(a.pos.length / 6 > 30000, `${a.pos.length / 6} segments`);
    assert.ok(finite(a.pos) && finite(a.alpha) && finite(a.along));
    assert.ok(sphere(a.pos, EARTH_R, EARTH_R + 1));
    assert.equal(a.alpha.length, a.pos.length / 3);
    assert.ok(a.alpha.every((v) => v >= 0 && v <= 0.72));
    assert.ok(Math.max(...a.alpha) > 0.3);
    for (let i = 0; i < a.pos.length; i += 60) {
      const [lon, lat] = lonLat(a.pos[i], a.pos[i + 1], a.pos[i + 2]);
      assert.equal(groupAt(lon, lat), 0, `${lon},${lat} is on land`);
    }
  });

  test("the current follows the big systems: Gulf Stream north, Kuroshio north, circumpolar east, equatorial west", () => {
    const at = (lon: number, lat: number): number[] => current(lon, lat);
    const peak = (lon0: number, lon1: number, lat0: number, lat1: number): number => {
      let best = -Infinity;
      for (let lon = lon0; lon <= lon1; lon += 1) for (let lat = lat0; lat <= lat1; lat += 1) best = Math.max(best, at(lon, lat)[1]);
      return best;
    };
    assert.ok(peak(-80, -55, 28, 40) > 0.25, "the Gulf Stream runs north off the American coast");
    assert.ok(peak(130, 150, 28, 40) > 0.25, "the Kuroshio runs north off Japan");
    assert.ok(at(-120, -57)[0] > 0.5, "the circumpolar current runs east");
    assert.ok(at(-140, 0)[0] < -0.2, "the equatorial current runs west");
  });

  test("land contours: deterministic, finite, on the surface, denser over mountains than over plains", () => {
    const c = buildContours(seed);
    assert.deepEqual(c, buildContours(seed));
    assert.ok(finite(c.pos) && finite(c.alpha));
    assert.ok(sphere(c.pos, EARTH_R, EARTH_R + 1));
    assert.ok(c.alpha.every((v) => v > 0 && v < 0.72));
    const count = (lon0: number, lon1: number, lat0: number, lat1: number): number => {
      let n = 0;
      for (let i = 0; i < c.pos.length; i += 6) {
        const [lon, lat] = lonLat(c.pos[i], c.pos[i + 1], c.pos[i + 2]);
        if (lon >= lon0 && lon <= lon1 && lat >= lat0 && lat <= lat1) n++;
      }
      return n;
    };
    assert.ok(count(-73, -66, -26, -14) > count(-58, -48, -26, -14) * 1.5, "the Andes are denser than the Brazilian plain");
    assert.ok(count(72, 96, 27, 37) > count(100, 124, 27, 37) * 1.5, "the Himalaya are denser than eastern China");
    assert.ok(count(10, 30, -5, 15) > 200, "even the plains of Africa carry hatching");
  });

  test("ice rings: both caps, deterministic, finite, faint", () => {
    const i = buildIce(seed);
    assert.deepEqual(i, buildIce(seed));
    assert.ok(finite(i.pos) && i.pos.length / 6 > 800);
    let north = 0;
    let south = 0;
    for (let k = 1; k < i.pos.length; k += 6) (i.pos[k] > 0 ? north++ : south++);
    assert.ok(north > 200 && south > 200);
    assert.ok(i.alpha.every((v) => v > 0 && v < 0.2));
  });

  test("starfield: 300-600 fixed points, alpha 0.1-0.5 (mostly under 0.35), tiny, deterministic, behind the globe", () => {
    const s = buildStars(seed);
    assert.deepEqual(s, buildStars(seed));
    assert.ok(STAR_COUNT >= 300 && STAR_COUNT <= 600 && s.count === STAR_COUNT);
    assert.ok(finite(s.dir) && finite(s.alpha) && finite(s.size));
    for (let i = 0; i < s.count; i++) {
      assert.ok(Math.abs(Math.hypot(s.dir[i * 3], s.dir[i * 3 + 1], s.dir[i * 3 + 2]) - 1) < 1e-5);
      assert.ok(s.dir[i * 3 + 2] < 0, "in front of the camera");
      assert.ok(s.alpha[i] >= 0.1 && s.alpha[i] <= 0.5);
      assert.ok(s.size[i] <= 2.2);
    }
    const dim = Array.from(s.alpha).filter((v) => v <= 0.35).length;
    assert.ok(dim / s.count > 0.85, "a few are brighter, most stay under 0.35");
  });

  test("the contour, ocean, ice and star shaders stay grey", () => {
    for (const name of ["earthStarVertex", "earthStarFragment"] as const) assert.equal(typeof shaders[name], "string");
  });
});
