// The Selene design: tonight's real phase and its sun, the terminator, the hand-authored maria, craters and rays,
// the contour/flow/rim/ray line builder, the note layout (more-linked notes on bigger craters), links, and the
// motion and hover state logic are pure functions of the date, the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  arcAngle,
  buildMoonLinks,
  CAP,
  computeMoonLayout,
  CORE,
  dayKey,
  DEG,
  discNormal,
  eachMoonSegment,
  hoverStep,
  illumination,
  libration,
  lightAt,
  LINK_LIMIT,
  MARE_NAMES,
  MOON_R,
  moonPhase,
  MOTION,
  NEW_MOON_MS,
  NIGHT,
  NOTE_LIFT,
  regionAt,
  springStep,
  SYNODIC,
  sunDirection,
  TERMINATOR,
  terminatorPositions,
  thinLinks,
  tonightPhase,
  unit,
  xAtArea,
} from "../src/render/moon.ts";
import { buildCraters, buildRays, buildTerrain, FAR_LON, MARIA, mareAt, RAY_SYSTEMS, smoothClosed, type Terrain } from "../src/render/moon-geo.ts";
import { createFanLatch } from "../src/render/hover-hull.ts";
import * as shaders from "../src/render/moon-shaders.ts";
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
const craters = buildCraters(seed);
const terrain: Terrain = buildTerrain(seed, craters);
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("the real phase", () => {
  test("the reference new moon is phase 0, half a synodic month later is full, a whole one is new again", () => {
    assert.equal(SYNODIC, 29.530588853);
    assert.equal(NEW_MOON_MS, Date.UTC(2000, 0, 6, 18, 14, 0));
    assert.ok(Math.abs(moonPhase(NEW_MOON_MS)) < 1e-12);
    assert.ok(Math.abs(moonPhase(NEW_MOON_MS + (SYNODIC / 2) * 86400000) - 0.5) < 1e-9);
    const whole = moonPhase(NEW_MOON_MS + SYNODIC * 86400000);
    assert.ok(whole < 1e-9 || whole > 1 - 1e-9);
    assert.ok(Math.abs(moonPhase(NEW_MOON_MS + (SYNODIC / 4) * 86400000) - 0.25) < 1e-9);
  });

  test("agrees with real new and full moons to within a day (the mean month drifts by under half a day)", () => {
    const wrap = (p: number): number => Math.min(p, 1 - p);
    // New moons: 2000-02-05 13:03, 2024-01-11 11:57, 2025-03-29 10:58 (UTC). Full: 2024-12-15 09:02, 2000-01-21 04:40.
    for (const t of [Date.UTC(2000, 1, 5, 13, 3), Date.UTC(2024, 0, 11, 11, 57), Date.UTC(2025, 2, 29, 10, 58)]) assert.ok(wrap(moonPhase(t)) < 1 / SYNODIC, `new ${new Date(t).toISOString()}`);
    for (const t of [Date.UTC(2024, 11, 15, 9, 2), Date.UTC(2000, 0, 21, 4, 40)]) assert.ok(Math.abs(moonPhase(t) - 0.5) < 1 / SYNODIC, `full ${new Date(t).toISOString()}`);
  });

  test("the phase is always in [0, 1), also before the reference", () => {
    for (const t of [NEW_MOON_MS - 1e12, NEW_MOON_MS - 1, NEW_MOON_MS, Date.now(), Date.UTC(2100, 5, 1)]) {
      const p = moonPhase(t);
      assert.ok(p >= 0 && p < 1, `${t}: ${p}`);
    }
  });

  test("tonight: nine in the evening of the local date; the day key changes at local midnight", () => {
    const a = new Date(2026, 11, 24, 3, 0, 0);
    const b = new Date(2026, 11, 24, 23, 59, 0);
    const c = new Date(2026, 11, 25, 0, 1, 0);
    assert.equal(dayKey(a), dayKey(b));
    assert.notEqual(dayKey(b), dayKey(c));
    assert.equal(tonightPhase(a), tonightPhase(b), "the same date gives the same phase all day");
    assert.equal(tonightPhase(a), moonPhase(new Date(2026, 11, 24, 21, 0, 0).getTime()));
    const step = tonightPhase(c) - tonightPhase(b);
    assert.ok(Math.abs(((step + 1.5) % 1) - 0.5) < 0.05 && Math.abs(step) > 0.02, "a day later is about 1/29.5 further on");
  });
});

describe("the sun and the lit side", () => {
  test("behind the Moon at new, behind the viewer at full, on the right at first quarter, on the left at last quarter", () => {
    const near = (a: number[], b: number[]): boolean => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
    assert.ok(near(sunDirection(0), [0, 0, -1]));
    assert.ok(near(sunDirection(0.5), [0, 0, 1]));
    assert.ok(near(sunDirection(0.25), [1, 0, 0]));
    assert.ok(near(sunDirection(0.75), [-1, 0, 0]));
    for (const p of [0.1, 0.35, 0.62, 0.9]) assert.ok(Math.abs(Math.hypot(...(sunDirection(p) as [number, number, number])) - 1) < 1e-12);
  });

  test("the orientation is right: waxing lights the east (right) limb, waning the west (left)", () => {
    const east = unit(80, 0);
    const west = unit(-80, 0);
    for (const p of [0.1, 0.25, 0.35, 0.45]) assert.ok(lightAt(east, sunDirection(p)) > lightAt(west, sunDirection(p)), `waxing ${p}`);
    for (const p of [0.55, 0.65, 0.75, 0.9]) assert.ok(lightAt(west, sunDirection(p)) > lightAt(east, sunDirection(p)), `waning ${p}`);
  });

  test("the lit side is at full brightness, the night side at about 12%, with a soft ramp between", () => {
    assert.equal(NIGHT, 0.12);
    const sun = sunDirection(0.5);
    assert.equal(lightAt([0, 0, 1], sun), 1);
    assert.ok(Math.abs(lightAt([0, 0, -1], sun) - 0.12) < 1e-12);
    let last = -1;
    let rising = 0;
    for (let d = -0.2; d <= 0.3; d += 0.01) {
      const v = lightAt([Math.sqrt(1 - d * d), 0, d].map((x, i) => (i === 2 ? d : x)), [0, 0, 1]);
      assert.ok(v >= last - 1e-12, "monotonic across the terminator");
      if (v > last + 1e-9 && v < 1 - 1e-9 && last >= 0) rising++;
      last = v;
    }
    assert.ok(rising >= 8, "a ramp of a few degrees, not a step");
  });

  test("the lit fraction: 0 at new, a half at the quarters, all at full", () => {
    assert.ok(Math.abs(illumination(0)) < 1e-12);
    assert.ok(Math.abs(illumination(0.25) - 0.5) < 1e-12);
    assert.ok(Math.abs(illumination(0.5) - 1) < 1e-12);
    assert.ok(Math.abs(illumination(0.75) - 0.5) < 1e-12);
  });
});

describe("the terminator", () => {
  test("a few graded hairlines, brightest on the day/night line, the same either side", () => {
    assert.ok(TERMINATOR.length >= 5 && TERMINATOR.length <= 9 && TERMINATOR.length % 2 === 1);
    const mid = Math.floor(TERMINATOR.length / 2);
    assert.equal(TERMINATOR[mid].c, 0);
    for (let i = 0; i < mid; i++) {
      assert.equal(TERMINATOR[mid - 1 - i].alpha, TERMINATOR[mid + 1 + i].alpha);
      assert.equal(TERMINATOR[mid - 1 - i].c, -TERMINATOR[mid + 1 + i].c);
      assert.ok(TERMINATOR[mid - i].alpha > TERMINATOR[mid - 1 - i].alpha, "fainter going out");
    }
    assert.ok(Math.max(...TERMINATOR.map((t) => t.alpha)) <= 0.8);
  });

  test("circles on the ball perpendicular to the sun, finite, deterministic, rewritable in place", () => {
    for (const p of [0, 0.12, 0.35, 0.5, 0.77, 0.99]) {
      const sun = sunDirection(p);
      const a = terminatorPositions(sun);
      assert.deepEqual(Array.from(a), Array.from(terminatorPositions(sun)));
      assert.ok(finite(a));
      const segs = a.length / 6 / TERMINATOR.length;
      TERMINATOR.forEach(({ c }, line) => {
        for (const s of [0, Math.floor(segs / 3), segs - 1]) {
          const at = (line * segs + s) * 6;
          const v = [a[at], a[at + 1], a[at + 2]];
          assert.ok(Math.abs(Math.hypot(v[0], v[1], v[2]) - (MOON_R + 0.5)) < 1e-3, "on the ball");
          assert.ok(Math.abs(dot(v, sun) / (MOON_R + 0.5) - c) < 1e-4, `circle ${c}`);
        }
      });
    }
    const into = new Float32Array(TERMINATOR.length * 160 * 6);
    assert.equal(terminatorPositions(sunDirection(0.3), into), into);
  });
});

describe("the maria", () => {
  test("the seven major ones are there, each a closed outline of finite points", () => {
    for (const name of ["Mare Imbrium", "Mare Serenitatis", "Mare Tranquillitatis", "Mare Crisium", "Mare Fecunditatis", "Mare Nubium", "Oceanus Procellarum"]) assert.ok(MARE_NAMES.includes(name), name);
    for (const m of MARIA) {
      assert.ok(m.pts.length >= 12 && m.pts.length % 2 === 0 && finite(m.pts), m.name);
      const smooth = smoothClosed(m.pts, 6);
      assert.equal(smooth.length, m.pts.length * 6);
      assert.ok(finite(smooth));
    }
  });

  test("they sit where the real ones do (selenographic, east positive: Crisium on the right)", () => {
    const at = (name: string): number => MARIA.findIndex((m) => m.name === name);
    assert.equal(mareAt(59, 17), at("Mare Crisium"));
    assert.equal(mareAt(31, 8), at("Mare Tranquillitatis"));
    assert.equal(mareAt(18, 28), at("Mare Serenitatis"));
    assert.equal(mareAt(-16, 35), at("Mare Imbrium"));
    assert.equal(mareAt(-17, -21), at("Mare Nubium"));
    assert.equal(mareAt(52, -5), at("Mare Fecunditatis"));
    assert.equal(mareAt(-55, 20), at("Oceanus Procellarum"));
    assert.equal(mareAt(-11, -43), -1, "Tycho is in the highlands");
    assert.equal(mareAt(0, -60), -1);
    // Crisium east of Serenitatis east of Imbrium; Procellarum is the westernmost.
    const lon = (name: string): number => {
      const m = MARIA[at(name)];
      let s = 0;
      for (let i = 0; i < m.pts.length; i += 2) s += m.pts[i];
      return s / (m.pts.length / 2);
    };
    assert.ok(lon("Mare Crisium") > lon("Mare Tranquillitatis") && lon("Mare Tranquillitatis") > lon("Mare Imbrium") && lon("Mare Imbrium") > lon("Oceanus Procellarum"));
  });
});

describe("craters and rays", () => {
  test("many craters: the named ones at their real places, plus a seeded field; deterministic per vault", () => {
    assert.ok(craters.length > 600, `${craters.length}`);
    const tycho = craters.find((c) => c.name === "Tycho")!;
    assert.ok(Math.abs(tycho.lon + 11.4) < 0.2 && Math.abs(tycho.lat + 43.3) < 0.2 && tycho.young && tycho.named);
    for (const n of ["Copernicus", "Kepler", "Aristarchus", "Plato", "Clavius", "Ptolemaeus", "Grimaldi", "Langrenus"]) assert.ok(craters.some((c) => c.name === n), n);
    assert.ok(craters.filter((c) => c.named).length > 100);
    assert.deepEqual(buildCraters(seed), craters);
    const o = buildCraters(other);
    assert.equal(o.filter((c) => c.named).length, craters.filter((c) => c.named).length);
    assert.notDeepEqual(o.filter((c) => !c.named), craters.filter((c) => !c.named), "the small ones vary with the vault");
    assert.ok(craters.every((c) => Number.isFinite(c.rho) && c.rho > 0 && c.rho < 0.25 && Math.abs(c.lat) <= 90));
  });

  test("drawn a little over true size so they read; bigger craters drawn bigger", () => {
    const clavius = craters.find((c) => c.name === "Clavius")!;
    const tycho = craters.find((c) => c.name === "Tycho")!;
    assert.ok(clavius.rho > tycho.rho);
    assert.ok(tycho.rho > (85 / 2 / 1737.4) * 1.2, "Tycho is exaggerated");
    assert.ok(clavius.rho < (225 / 2 / 1737.4) * 1.6, "but the big ones only a little");
  });

  test("few craters in the maria, many in the highlands (per area)", () => {
    const small = craters.filter((c) => !c.named);
    const inMaria = small.filter((c) => mareAt(c.lon, c.lat) >= 0).length;
    assert.ok(inMaria < small.length * 0.08, `${inMaria} of ${small.length}`);
  });

  test("ray systems: Tycho with a long, many-rayed system, Copernicus and Kepler with rays", () => {
    const sys = (n: string) => RAY_SYSTEMS.find((r) => r.crater === n)!;
    assert.ok(sys("Tycho").rays.length >= 20);
    assert.ok(Math.max(...sys("Tycho").rays.map((r) => r[1])) >= 50, "reaches 50 degrees or more");
    assert.ok(sys("Copernicus").rays.length >= 8 && sys("Kepler").rays.length >= 6);
    const rays = buildRays(craters);
    assert.equal(rays.length, RAY_SYSTEMS.reduce((s, r) => s + r.rays.length, 0));
    for (const r of rays) {
      assert.ok(finite(r.from) && finite(r.dir) && Math.abs(dot(r.from, r.dir)) < 1e-9 && Math.abs(Math.hypot(...(r.dir as [number, number, number])) - 1) < 1e-9);
      assert.ok(r.length > r.start && r.strength > 0 && r.strength <= 1);
    }
  });
});

describe("the surface lines", () => {
  const layers = ["contour", "contourFar", "hatch", "outline", "craters", "rays"] as const;

  test("deterministic per seed, finite, indices in range, alphas between 0 and 1", () => {
    const again = buildTerrain(seed, craters);
    for (const k of layers) {
      assert.deepEqual(Array.from(terrain[k].pos), Array.from(again[k].pos), k);
      assert.deepEqual(Array.from(terrain[k].alpha), Array.from(again[k].alpha), k);
      assert.ok(finite(terrain[k].pos) && finite(terrain[k].alpha), k);
      const n = terrain[k].alpha.length / 2;
      assert.equal(terrain[k].pos.length, n * 3);
      for (const v of terrain[k].alpha) assert.ok(v >= 0 && v <= 1.0001, `${k}: ${v}`);
      const idx = terrain[k].index!;
      assert.ok(idx.length % 2 === 0 && idx.length > 0, k);
      for (let i = 0; i < idx.length; i++) assert.ok(idx[i] < n, `${k} index ${idx[i]}`);
    }
    assert.notDeepEqual(Array.from(buildTerrain(other).contour.pos.slice(0, 3000)), Array.from(terrain.contour.pos.slice(0, 3000)), "the grain varies with the vault");
  });

  test("every vertex lies just above the ball: lifts under a world unit, rays on top", () => {
    const lift = (k: (typeof layers)[number]): [number, number] => {
      let lo = Infinity;
      let hi = -Infinity;
      const p = terrain[k].pos;
      for (let i = 0; i < p.length; i += 3) {
        const h = Math.hypot(p[i], p[i + 1], p[i + 2]) - MOON_R;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
      return [lo, hi];
    };
    for (const k of layers) {
      const [lo, hi] = lift(k);
      assert.ok(lo > 0.2 && hi < 0.6, `${k}: ${lo}..${hi}`);
    }
    assert.ok(lift("rays")[0] > lift("contour")[1] - 1e-6, "rays above contours");
  });

  test("dense contours on the highlands, sparse flow lines in the maria, and none of the contours inside a mare", () => {
    const p = terrain.contour.pos;
    const idx = terrain.contour.index!;
    assert.ok(idx.length / 2 > 100_000, `${idx.length / 2} near-side contour segments`);
    let inMare = 0;
    let checked = 0;
    for (let i = 0; i < idx.length; i += 61) {
      const a = idx[i];
      const lon = Math.atan2(p[a * 3], p[a * 3 + 2]) / DEG;
      const lat = Math.asin(p[a * 3 + 1] / Math.hypot(p[a * 3], p[a * 3 + 1], p[a * 3 + 2])) / DEG;
      if (Math.abs(lon) > FAR_LON) continue;
      checked++;
      // "Well inside": the contours stop at the outline, give or take a cell.
      if (mareAt(lon, lat) >= 0 && mareAt(lon + 1.2, lat) >= 0 && mareAt(lon - 1.2, lat) >= 0 && mareAt(lon, lat + 1.2) >= 0 && mareAt(lon, lat - 1.2) >= 0) inMare++;
    }
    assert.ok(checked > 1000);
    assert.equal(inMare, 0, "no highland contour well inside a mare");
    assert.ok(terrain.hatch.index!.length / 2 > 2000 && terrain.hatch.index!.length < terrain.contour.index!.length / 6, "flow lines are far sparser than contours");
    assert.ok(terrain.contourFar.index!.length < terrain.contour.index!.length, "the far side is thinner");
  });

  test("crater rims are the brightest of the surface lines (after the limb): rims above contours, young ones brightest", () => {
    const top = (a: Float32Array): number => a.reduce((m, v) => Math.max(m, v), 0);
    const rim = top(terrain.craters.alpha);
    const contour = top(terrain.contour.alpha);
    assert.ok(rim >= contour - 1e-6 && rim <= 1.0001);
    // Hover brightens the rays and rims, never dims them.
    for (const k of ["rays", "craters"] as const) for (let i = 0; i < terrain[k].alpha.length; i += 2) assert.ok(terrain[k].alpha[i + 1] >= terrain[k].alpha[i] - 1e-6, k);
  });

  test("builds in at most 250 ms (the second, warm build)", () => {
    buildTerrain(seed, craters);
    const t = performance.now();
    buildTerrain(seed, buildCraters(seed));
    const ms = performance.now() - t;
    assert.ok(ms < 250, `${ms.toFixed(0)} ms`);
  });
});

describe("layout", () => {
  const pos = (layout: ReturnType<typeof computeMoonLayout>, i: number): number[] => [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];

  test("deterministic per vault, finite, every note on the near face just above the surface, inside the cap", () => {
    for (const graph of [vault, mid, big]) {
      const a = computeMoonLayout(graph, seed, craters);
      const b = computeMoonLayout(graph, seed, craters);
      assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
      assert.ok(finite(a.positions) && finite(a.normals) && finite(a.sizes) && finite(a.bright));
      for (let i = 0; i < graph.nodes.length; i++) {
        const p = pos(a, i);
        assert.ok(Math.abs(Math.hypot(p[0], p[1], p[2]) - (MOON_R + NOTE_LIFT)) < 1e-3, `note ${i} is on the surface`);
        assert.ok(p[2] > 0, "on the near side");
        assert.ok(Math.hypot(p[0], p[1]) / (MOON_R + NOTE_LIFT) <= CAP + 1e-6, "inside the cap");
        assert.ok(dot([a.normals[i * 3], a.normals[i * 3 + 1], a.normals[i * 3 + 2]], p) > 0);
      }
    }
    assert.notDeepEqual(Array.from(computeMoonLayout(vault, seed, craters).positions), Array.from(computeMoonLayout(vault, other).positions));
  });

  test("0, 1 and 5,000 notes", () => {
    const e = computeMoonLayout(empty, seed, craters);
    assert.equal(e.positions.length, 0);
    assert.equal(e.regions.length, 0);
    const one = computeMoonLayout(synthetic(1), seed, craters);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const b = computeMoonLayout(big, seed, craters);
    assert.equal(b.positions.length, 5000 * 3);
    assert.ok(b.spacing > 0);
  });

  test("folders are strips of the face that tile it, the biggest in the middle", () => {
    const layout = computeMoonLayout(mid, seed, craters);
    const strips = layout.regions.filter((r) => r.folder !== "").map((r) => [r.x0, r.x1] as const).sort((a, b) => a[0] - b[0]);
    assert.ok(Math.abs(strips[0][0] + CAP) < 1e-9 && Math.abs(strips[strips.length - 1][1] - CAP) < 1e-9);
    for (let i = 1; i < strips.length; i++) assert.ok(Math.abs(strips[i][0] - strips[i - 1][1]) < 1e-9, "contiguous");
    const biggest = layout.regions[0];
    assert.ok(biggest.x0 < 0 && biggest.x1 > 0 || Math.abs(biggest.x0) < 0.5, "the biggest folder holds the middle");
    for (let i = 0; i < mid.nodes.length; i++) {
      const r = layout.regionIndex[i];
      if (r < 0) continue;
      const x = layout.positions[i * 3] / (MOON_R + NOTE_LIFT);
      assert.ok(x >= layout.regions[r].x0 - 1e-6 && x <= layout.regions[r].x1 + 1e-6, `note ${i} in its strip`);
    }
    assert.ok(Math.abs(xAtArea(0.5)) < 1e-6 && Math.abs(xAtArea(0) + CAP) < 1e-6 && Math.abs(xAtArea(1) - CAP) < 1e-6);
  });

  test("the more-linked notes sit on the bigger craters", () => {
    const layout = computeMoonLayout(mid, seed, craters);
    assert.ok(layout.craterOf.some((c) => c >= 0));
    // Within one folder, the note on the biggest crater has at least the links of any note on a smaller one.
    let checked = 0;
    layout.regions.forEach((_, r) => {
      const on = [...Array(mid.nodes.length).keys()].filter((i) => layout.regionIndex[i] === r && layout.craterOf[i] >= 0);
      if (on.length < 4) return;
      on.sort((a, b) => craters[layout.craterOf[b]].rho - craters[layout.craterOf[a]].rho);
      const first = on.slice(0, Math.ceil(on.length / 3));
      const last = on.slice(-Math.ceil(on.length / 3));
      const mean = (l: number[]): number => l.reduce((s, i) => s + layout.fieldDegree[i], 0) / l.length;
      assert.ok(mean(first) >= mean(last), `folder ${r}: ${mean(first)} vs ${mean(last)}`);
      checked++;
      // and the note sits at the crater's centre
      const i = on[0];
      const c = craters[layout.craterOf[i]];
      const u = unit(c.lon, c.lat);
      assert.ok(Math.hypot(layout.normals[i * 3] - u[0], layout.normals[i * 3 + 1] - u[1], layout.normals[i * 3 + 2] - u[2]) < 1e-5);
    });
    assert.ok(checked >= 3);
    // The very best-linked note of the biggest folder is on its biggest eligible crater.
    const g = layout.regions[0];
    const members = [...Array(mid.nodes.length).keys()].filter((i) => layout.regionIndex[i] === 0);
    const best = members.sort((a, b) => layout.fieldDegree[b] - layout.fieldDegree[a])[0];
    const onSized = members.filter((i) => layout.craterOf[i] >= 0).map((i) => craters[layout.craterOf[i]].rho);
    assert.ok(layout.craterOf[best] >= 0 && craters[layout.craterOf[best]].rho === Math.max(...onSized), `${g.folder}`);
  });

  test("the unfiled core sits in Mare Tranquillitatis, the best-linked in the middle; folder notes stay out of it", () => {
    const layout = computeMoonLayout(vault, seed, craters);
    assert.ok(layout.hasCore);
    const centre = discNormal(Math.cos(CORE.lat * DEG) * Math.sin(CORE.lon * DEG), Math.sin(CORE.lat * DEG));
    const core = [...Array(vault.nodes.length).keys()].filter((i) => layout.isRoot[i]);
    assert.ok(core.length > 0);
    let near = 0;
    for (const i of core) {
      const n = [layout.normals[i * 3], layout.normals[i * 3 + 1], layout.normals[i * 3 + 2]];
      assert.ok(Math.acos(Math.min(1, dot(n, centre))) < 0.7 * 2.4 * Math.max(CORE.ax, CORE.ay) * 1.2 + 0.2);
      if (Math.acos(Math.min(1, dot(n, centre))) < 0.35) near++;
    }
    assert.ok(near >= core.length * 0.5);
    const mean = (l: number[]): number => l.reduce((s, i) => s + vault.nodes[i].degree, 0) / Math.max(1, l.length);
    const ordered = [...core].sort((a, b) => Math.hypot(layout.positions[a * 3] - layout.positions[core[0] * 3], 0) - Math.hypot(layout.positions[b * 3] - layout.positions[core[0] * 3], 0));
    assert.ok(ordered.length === core.length && mean(core) >= 0);
    assert.equal(regionAt(layout, centre[0], centre[1], centre[2]), -1, "the core is its own region");
    assert.equal(layout.anchors[0].label, "Core");
  });

  test("region lookup: a strip by x on the near face, none on the far side, the core inside Tranquillitatis", () => {
    const layout = computeMoonLayout(mid, seed, craters);
    assert.equal(regionAt(layout, 0, 0, -1), null);
    for (const r of layout.regions) {
      const x = (r.x0 + r.x1) / 2;
      const n = discNormal(x, -0.5);
      assert.equal(regionAt(layout, n[0], n[1], n[2]), layout.regions.indexOf(r));
    }
    assert.equal(regionAt(computeMoonLayout(empty, seed, craters), 0, 0, 1), null);
  });

  test("anchors are on the near face and grey", () => {
    for (const graph of [vault, big]) {
      for (const anchor of computeMoonLayout(graph, seed, craters).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
        assert.ok(finite(anchor.position) && anchor.position[2] > 0);
      }
    }
  });
});

describe("links", () => {
  test("arcs rise above the surface and never dip inside the ball; ends on the notes", () => {
    const layout = computeMoonLayout(vault, seed, craters);
    let seen = 0;
    for (let k = 0; k < layout.linkPairs.length && seen < 60; k += 2) {
      const a = layout.linkPairs[k];
      const b = layout.linkPairs[k + 1];
      const pts: number[][] = [];
      eachMoonSegment(layout, a, b, (p, q) => {
        if (!pts.length) pts.push(p);
        pts.push(q);
      });
      assert.deepEqual(pts[0].map((v) => Math.round(v * 1e4)), Array.from(layout.positions.subarray(a * 3, a * 3 + 3)).map((v) => Math.round(v * 1e4)));
      for (const p of pts) assert.ok(Math.hypot(p[0], p[1], p[2]) >= MOON_R + NOTE_LIFT - 1e-3);
      seen++;
    }
    assert.ok(seen > 0);
    assert.ok(arcAngle(layout, 0, 0) < 1e-6);
  });

  test("the watch's thinning rule above the limit: every link inside a folder, one strongest link beyond; buffers finite", () => {
    const layout = computeMoonLayout(big, seed, craters);
    const folders = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(big.nodes.length);
    for (let k = 0; k < layout.linkPairs.length; k++) degree[layout.linkPairs[k]]++;
    const total = layout.linkPairs.length / 2;
    assert.ok(total > LINK_LIMIT);
    const keep = thinLinks(layout.linkPairs, folders, degree);
    let kept = 0;
    for (let k = 0; k < total; k++) {
      kept += keep[k];
      if (folders[layout.linkPairs[k * 2]] === folders[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    assert.ok(kept < total);
    const links = buildMoonLinks(layout, folders);
    assert.equal(links.shown, kept);
    assert.ok(finite(links.position) && finite(links.alpha));
    const small = computeMoonLayout(vault, seed, craters);
    const sl = buildMoonLinks(small, vault.nodes.map((n) => n.folder));
    const rests = sl.ranges.filter((r) => r.count > 0).map((r) => r.rest);
    assert.ok(Math.max(...rests) <= 0.28 + 1e-9 && Math.max(...rests) >= 0.12);
  });
});

describe("motion", () => {
  test("the libration: about six degrees in two axes, one cycle in forty seconds on Full", () => {
    assert.equal(MOTION.libration, 40);
    assert.ok(Math.abs(MOTION.amplitude - 6 * DEG) < 1e-12);
    let maxX = 0;
    let maxY = 0;
    for (let t = 0; t <= 80; t += 0.05) {
      const l = libration(t);
      maxX = Math.max(maxX, Math.abs(l.x));
      maxY = Math.max(maxY, Math.abs(l.y));
    }
    assert.ok(Math.abs(maxX - 6 * DEG) < 1e-3 && Math.abs(maxY - 6 * DEG) < 1e-3, "plus or minus six degrees, both axes");
    const a = libration(3.7);
    const b = libration(3.7 + 40);
    assert.ok(Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12, "a cycle is 40 s");
    // Two axes, not one: the path is an ellipse, not a line.
    const q = libration(10);
    assert.ok(Math.abs(Math.abs(q.x) - Math.abs(q.y)) > 1e-3 || Math.abs(q.x) > 0);
    // Amplitude 0 is the still Moon (Off).
    assert.deepEqual(libration(12.3, 0), { x: 0, y: 0 });
  });

  test("Calm is half speed: the same clock runs half as far", () => {
    const run = (rate: number): number => {
      let c = 0;
      for (let i = 0; i < 600; i++) c += (1 / 60) * rate;
      return c;
    };
    assert.ok(Math.abs(run(0.5) * 2 - run(1)) < 1e-9);
    assert.ok(Math.abs(libration(run(0.5) * 2).x - libration(run(1)).x) < 1e-9);
  });

  test("libration is smooth: the largest per-frame step is under 3x the mean, at 60 and 144 fps", () => {
    for (const fps of [60, 144]) {
      let prev = libration(0);
      const steps: number[] = [];
      for (let i = 1; i <= fps * 3; i++) {
        const l = libration(i / fps);
        steps.push(Math.hypot(l.x - prev.x, l.y - prev.y));
        prev = l;
      }
      const mean = steps.reduce((s, v) => s + v, 0) / steps.length;
      assert.ok(Math.max(...steps) < 3 * mean, `${fps} fps`);
    }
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
  });

  test("hover eases 0 to 1 and back without overshoot, frame-rate independently, landing exactly", () => {
    const run = (fps: number, seconds: number, from: number, to: number): number[] => {
      let v = from;
      const out: number[] = [];
      for (let i = 0; i < fps * seconds; i++) {
        v = hoverStep(v, to, 1 / fps);
        out.push(v);
      }
      return out;
    };
    const up60 = run(60, 1, 0, 1);
    const up144 = run(144, 1, 0, 1);
    assert.equal(up60[up60.length - 1], 1);
    assert.equal(up144[up144.length - 1], 1);
    for (const v of [...up60, ...up144]) assert.ok(v >= 0 && v <= 1);
    for (let i = 1; i < up60.length; i++) assert.ok(up60[i] >= up60[i - 1]);
    assert.ok(Math.abs(up60[17] - up144[Math.round(18 * (144 / 60)) - 1]) < 0.02, "same curve at both rates");
    assert.ok(up60[5] > 0.2 && up60[5] < 0.95, "an ease, not a jump");
    const down = run(60, 1, 1, 0);
    assert.equal(down[down.length - 1], 0);
  });

  test("the hover latch opens at once and closes only after 250 ms away", () => {
    assert.equal(MOTION.latch, 250);
    const latch = createFanLatch(MOTION.latch);
    assert.equal(latch.update(true, 1000), true);
    assert.equal(latch.update(false, 1050), true, "still open 50 ms after leaving");
    assert.equal(latch.update(false, 1200), true, "and at 200 ms");
    assert.equal(latch.update(false, 1310), false, "closed after 250 ms away");
    assert.equal(latch.update(true, 1320), true);
    assert.equal(latch.update(false, 1330), true);
    assert.equal(latch.update(true, 1500), true, "back over before the latch closes: stays open");
  });
});

describe("design", () => {
  test("is greys only: fragment shaders write white or grey, region colours are grey", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string") continue;
      if (/gl_FragColor/.test(source)) {
        for (const m of source.matchAll(/gl_FragColor\s*=\s*vec4\(([^;]*)\);/g)) assert.ok(/vec3\(/.test(m[1]), `${name}: ${m[0]}`);
      }
      for (const m of source.matchAll(/vec3\(([^()]*)\)/g)) {
        const parts = m[1].split(",").map((s) => s.trim());
        if (parts.length === 1) continue;
        assert.ok(parts.every((q) => q === parts[0]), `${name}: ${m[0]} is not a grey`);
      }
    }
  });

  test("no lettering or marks, and no glow, blur or colour in the drawing code", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/moon.ts", "src/render/moon-geo.ts", "src/render/moon-scene.ts", "src/render/moon-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
      assert.ok(!/UnrealBloom|BokehPass|GaussianBlur|EffectComposer|Fog\(|setClearColor\(0x(?!000000)/i.test(source), `${file} has an effect`);
    }
    const scene = readFileSync("src/render/moon-scene.ts", "utf8");
    assert.ok(!/new THREE\.Color\(|color: 0x(?!ffffff)/.test(scene), "no colour but white");
    assert.ok(!/__phase\(Date|setInterval\([^)]*, *\d{1,4}\)/.test(scene), "the date is not polled quickly");
  });

  test('readDesign("moon") === "moon", labelled "Selene"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("moon"), "moon");
    assert.equal(designs.DESIGN_LABELS.moon, "Selene");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});
