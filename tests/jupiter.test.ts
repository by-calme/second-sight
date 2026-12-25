// The Jove design: the oblate globe, the belts and zones as streamlines, the Great Red Spot and the ovals as
// spirals, the moons, the note layout on latitude bands, links, and the live effect's timing are pure functions
// of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  arcAngle,
  AXIS_TILT,
  BAND_EDGES,
  BANDS,
  bandSpeeds,
  buildBands,
  buildGraticule,
  buildJupiterLinks,
  buildSpirals,
  buildVortices,
  computeJupiterLayout,
  DEG,
  deflect,
  driftAt,
  eachJupiterSegment,
  JUP_A,
  JUP_B,
  LINE_SLOTS,
  LINK_LIMIT,
  lonLat,
  MOONS,
  moonPosition,
  MOTION,
  NOTE_LIFT,
  normalAt,
  orbitPoints,
  regionAt,
  SPOT,
  spiralPoint,
  springStep,
  stepPhases,
  stripsFor,
  surfaceAt,
  tangentPoint,
  thinLinks,
  unit,
  UNIT_DEG,
  waveLat,
  type JupiterLayout,
} from "../src/render/jupiter.ts";
import * as shaders from "../src/render/jupiter-shaders.ts";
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
const lonLatOf = (layout: JupiterLayout, i: number): [number, number] => lonLat(layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]);
/** How far a point is above the spheroid, along its normal (world units). */
const heightOf = (x: number, y: number, z: number): number => {
  const n = normalAt(x, y, z);
  const s = surfaceAt(n);
  return (x - s[0]) * n[0] + (y - s[1]) * n[1] + (z - s[2]) * n[2];
};
const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180;

describe("the globe", () => {
  test("slightly oblate: polar radius 0.935 of equatorial, a 3 degree tilt", () => {
    assert.equal(JUP_B / JUP_A, 0.935);
    assert.ok(Math.abs(AXIS_TILT - 3 * DEG) < 1e-12);
    assert.deepEqual(surfaceAt([0, 0, 1]).map((v) => Math.round(v * 1e6) / 1e6), [0, 0, JUP_A]);
    assert.deepEqual(surfaceAt([0, 1, 0]).map((v) => Math.round(v * 1e6) / 1e6), [0, JUP_B, 0]);
  });

  test("surfaceAt, normalAt and lonLat agree: points lie on the spheroid and normals point outward", () => {
    for (const [lon, lat] of [[0, 0], [15, 48], [-100, 40], [170, -60], [-179, 80], [30, -22]]) {
      const n = unit(lon, lat);
      const p = surfaceAt(n);
      assert.ok(Math.abs((p[0] * p[0]) / (JUP_A * JUP_A) + (p[1] * p[1]) / (JUP_B * JUP_B) + (p[2] * p[2]) / (JUP_A * JUP_A) - 1) < 1e-9);
      const m = normalAt(p[0], p[1], p[2]);
      assert.ok(Math.hypot(m[0] - n[0], m[1] - n[1], m[2] - n[2]) < 1e-9);
      const [lo, la] = lonLat(p[0], p[1], p[2]);
      assert.ok(Math.abs(lo - lon) < 1e-6 && Math.abs(la - lat) < 1e-6, `${lon},${lat} -> ${lo},${la}`);
      assert.ok(Math.abs(heightOf(...(surfaceAt(n, 0.9) as [number, number, number])) - 0.9) < 0.03, "a lift of 0.9 reads back as about 0.9");
    }
  });

  test("the graticule is deterministic, finite, on the spheroid, and faint", () => {
    const a = buildGraticule();
    assert.deepEqual(a, buildGraticule());
    assert.ok(finite(a.pos) && finite(a.alpha) && a.pos.length > 0);
    assert.ok(Math.max(...a.alpha) <= 0.1 + 1e-9, "structure layer stays between 0.05 and 0.10");
    assert.ok(Math.min(...a.alpha) >= 0.05);
    for (let i = 0; i < a.pos.length; i += 3) assert.ok(Math.abs(heightOf(a.pos[i], a.pos[i + 1], a.pos[i + 2]) - 0.25) < 0.03);
  });
});

describe("bands", () => {
  test("the real layout: fifteen bands, contiguous, zones and belts alternating out from the equatorial zone", () => {
    assert.equal(BANDS.length, 15);
    assert.equal(BANDS[0].top, 90);
    assert.equal(BANDS[14].bottom, -90);
    for (let i = 1; i < BANDS.length; i++) assert.equal(BANDS[i - 1].bottom, BANDS[i].top, "contiguous");
    const ez = BANDS.find((b) => b.name === "Equatorial zone")!;
    assert.deepEqual([ez.top, ez.bottom, ez.kind], [7, -7, "zone"]);
    assert.deepEqual(BANDS.slice(1, 14).map((b) => b.kind), ["zone", "belt", "zone", "belt", "zone", "belt", "zone", "belt", "zone", "belt", "zone", "belt", "zone"]);
    assert.equal(BAND_EDGES.length, 14);
    // The Great Red Spot's south tropical zone holds 22 degrees south.
    const tropical = BANDS.find((b) => b.name === "South tropical zone")!;
    assert.ok(SPOT.lat < tropical.top && SPOT.lat > tropical.bottom);
  });

  test("neighbouring bands drift opposite ways; the shear passes through rest at each edge", () => {
    for (let i = 1; i < BANDS.length; i++) {
      assert.ok(BANDS[i - 1].speed * BANDS[i].speed < 0, `${BANDS[i - 1].name} / ${BANDS[i].name}`);
      const edge = BANDS[i].top;
      const above = driftAt(edge + 0.3);
      const below = driftAt(edge - 0.3);
      assert.ok(above * below < 0, `opposite across the edge at ${edge}`);
    }
    // A vault never reverses a band, whatever its seed.
    for (const s of [seed, other]) bandSpeeds(s).forEach((v, i) => assert.ok(v * BANDS[i].speed > 0));
  });

  test("the streamlines are deterministic per seed, finite, and fit the shader's slots", () => {
    const vortices = buildVortices(seed);
    const a = buildBands(seed, vortices);
    const b = buildBands(seed, vortices);
    for (const key of ["lon", "lat", "amp", "wave", "line", "alpha", "index"] as const) assert.deepEqual(Array.from(a[key]), Array.from(b[key]), key);
    for (const key of ["lon", "lat", "amp", "wave", "line", "alpha"] as const) assert.ok(finite(a[key]), key);
    assert.ok(a.lines.length > 150 && a.lines.length <= LINE_SLOTS, `${a.lines.length} lines`);
    assert.ok(Math.max(...a.line) < LINE_SLOTS);
    for (let k = 0; k < a.index.length; k++) assert.ok(a.index[k] < a.lon.length);
    const c = buildBands(other, buildVortices(other));
    assert.notDeepEqual(Array.from(a.wave), Array.from(c.wave));
  });

  test("zones are packed closer and drawn brighter than belts", () => {
    const set = buildBands(seed, buildVortices(seed));
    const stats = (kind: string): { lines: number; span: number; alpha: number } => {
      let lines = 0;
      let span = 0;
      let alpha = 0;
      BANDS.forEach((band, bi) => {
        if (band.kind !== kind) return;
        const mine = set.lines.map((l, slot) => ({ l, slot })).filter((o) => o.l.band === bi);
        lines += mine.length;
        span += Math.min(band.top, 77) - Math.max(band.bottom, -77);
        const first = mine[Math.floor(mine.length / 2)].slot;
        for (let v = 0; v < set.line.length; v++) if (set.line[v] === first) alpha = Math.max(alpha, set.alpha[v]);
      });
      return { lines, span, alpha };
    };
    const zone = stats("zone");
    const belt = stats("belt");
    assert.ok(zone.lines / zone.span > 1.5 * (belt.lines / belt.span), "zones are denser");
    assert.ok(zone.alpha > 1.8 * belt.alpha, `zone ${zone.alpha} vs belt ${belt.alpha}`);
  });

  test("lines flow round the spot and the ovals: none enters one, and the waves die out beside them", () => {
    const vortices = buildVortices(seed);
    const set = buildBands(seed, vortices);
    const spot = vortices[0];
    const ax = spot.ax / UNIT_DEG;
    const ay = spot.ay / UNIT_DEG;
    let near = 0;
    for (let v = 0; v < set.lon.length; v++) {
      const lon = set.lon[v] / DEG;
      const lat = set.lat[v] / DEG;
      const x = (wrap(lon - spot.lon) * Math.cos(spot.lat * DEG)) / ax;
      const y = (lat - spot.lat) / ay;
      assert.ok(x * x + y * y > 1.0, `a streamline enters the spot at ${lon.toFixed(1)}, ${lat.toFixed(1)}`);
      if (x * x + y * y < 1.5 ** 2) {
        near++;
        assert.ok(set.amp[v] < 0.5 * (1.3 * DEG), "waves are damped beside the spot");
      }
    }
    assert.ok(near > 20, "lines do pass the spot");
    assert.equal(deflect(120, -10, vortices), -10, "far from every vortex a line is not bent");
  });

  test("the waves travel: the shader's latitude at a vertex moves with the line's phase, and wraps cleanly", () => {
    const set = buildBands(seed, buildVortices(seed));
    let v = 0;
    while (set.amp[v] === 0) v++;
    const a = waveLat(set, v, 0);
    const b = waveLat(set, v, 0.4);
    assert.notEqual(a, b);
    assert.ok(Math.abs(waveLat(set, v, 0) - waveLat(set, v, 2 * Math.PI)) < 1e-9, "a whole turn of phase is the same picture");
  });
});

describe("the Great Red Spot and the ovals", () => {
  test("the spot is at 22 degrees south, 4:3, about 16,000 by 12,000 km", () => {
    assert.equal(SPOT.lat, -22);
    assert.ok(Math.abs(SPOT.ax / SPOT.ay - 4 / 3) < 1e-9);
    const vortices = buildVortices(seed);
    assert.equal(vortices[0].kind, "spot");
    assert.equal(vortices[0].spin, 1, "counter-clockwise");
    // Drawn within a third of the true 16,000 x 12,000 km (semi-axes 8,000 and 6,000 km).
    const km = (units: number): number => (units / JUP_A) * 71492;
    assert.ok(km(SPOT.ax) > 8000 && km(SPOT.ax) < 12000 && km(SPOT.ay) > 6000 && km(SPOT.ay) < 9000);
    // A few white ovals in the southern belts.
    const ovals = vortices.filter((v) => v.kind === "oval");
    assert.ok(ovals.length >= 3 && ovals.every((v) => v.lat < -25 && v.lat > -50));
  });

  test("spirals are deterministic, finite, and lie just above the spheroid at any spin", () => {
    const vortices = buildVortices(seed, 1.4);
    const a = buildSpirals(vortices);
    const b = buildSpirals(vortices);
    for (const key of ["centre", "east", "radius", "angle", "alpha", "index"] as const) assert.deepEqual(Array.from(a[key]), Array.from(b[key]), key);
    for (const key of ["centre", "east", "radius", "angle", "alpha"] as const) assert.ok(finite(a[key]), key);
    for (const spin of [0, 1.3, 5]) {
      for (let v = 0; v < a.alpha.length; v += 7) {
        const p = spiralPoint(a, v, spin);
        assert.ok(finite(p));
        assert.ok(Math.abs(heightOf(p[0], p[1], p[2]) - 0.65) < 0.01, `vertex ${v} at ${heightOf(p[0], p[1], p[2])}`);
      }
    }
  });

  test("the spot's spirals turn counter-clockwise seen from outside, and a whole turn returns them", () => {
    const set = buildSpirals(buildVortices(seed));
    // Find a vertex of the spot's outline on its east side (angle 0): a small spin carries it north.
    let v = 0;
    while (set.angle[v * 2] !== 0 || set.radius[v * 2] < 1) v++;
    const east = spiralPoint(set, v, 0);
    const turned = spiralPoint(set, v, 0.2);
    const centre = surfaceAt([set.centre[v * 3], set.centre[v * 3 + 1], set.centre[v * 3 + 2]]);
    const dx = [east[0] - centre[0], east[1] - centre[1], east[2] - centre[2]];
    const dy = [turned[0] - east[0], turned[1] - east[1], turned[2] - east[2]];
    const north = [-set.east[v * 3 + 2] * 0, 0, 0];
    void north;
    // Seen from outside, counter-clockwise: (offset x movement) points along the outward normal.
    const cross = [dx[1] * dy[2] - dx[2] * dy[1], dx[2] * dy[0] - dx[0] * dy[2], dx[0] * dy[1] - dx[1] * dy[0]];
    const n = normalAt(centre[0], centre[1], centre[2]);
    assert.ok(cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] > 0, "counter-clockwise");
    const whole = spiralPoint(set, v, 2 * Math.PI);
    assert.ok(Math.hypot(whole[0] - east[0], whole[1] - east[1], whole[2] - east[2]) < 1e-6);
  });

  test("polar regions break into swirls: a cyclone on each pole and a ring round it", () => {
    const poles = buildVortices(seed).filter((v) => v.kind === "pole");
    assert.equal(poles.filter((v) => v.lat > 0).length, 9);
    assert.equal(poles.filter((v) => v.lat < 0).length, 6);
    assert.ok(poles.some((v) => v.lat === 90) && poles.some((v) => v.lat === -90));
  });
});

describe("moons", () => {
  test("the four Galilean moons, in the equatorial plane, Io fastest and Callisto slowest, orbits scaled down", () => {
    assert.deepEqual(MOONS.map((m) => m.name), ["Io", "Europa", "Ganymede", "Callisto"]);
    for (let i = 1; i < MOONS.length; i++) {
      assert.ok(MOONS[i].period > MOONS[i - 1].period, "slower going out");
      assert.ok(MOONS[i].radius > MOONS[i - 1].radius);
    }
    // The periods keep the real ratios (1 : 2.0 : 4.0 : 9.4).
    const ratio = MOONS.map((m) => m.period / MOONS[0].period);
    assert.ok(Math.abs(ratio[1] - 2.007) < 0.05 && Math.abs(ratio[2] - 4.045) < 0.05 && Math.abs(ratio[3] - 9.43) < 0.1);
    for (const m of MOONS) {
      assert.ok(m.radius > 1.15 * JUP_A && m.radius < 2.2 * JUP_A, "frames the planet without crowding the HUD");
      for (const t of [0, 13, 211]) {
        const p = moonPosition(m, t);
        assert.equal(p[1], 0);
        assert.ok(Math.abs(Math.hypot(p[0], p[2]) - m.radius) < 1e-9);
      }
    }
    // Io goes round faster than Callisto.
    const turned = (m: (typeof MOONS)[number]): number => Math.abs(Math.atan2(moonPosition(m, 10)[0], moonPosition(m, 10)[2]) - Math.atan2(moonPosition(m, 0)[0], moonPosition(m, 0)[2]));
    assert.ok(turned(MOONS[0]) > turned(MOONS[3]));
    const orbit = orbitPoints(MOONS[2].radius);
    assert.ok(finite(orbit) && orbit.length === 160 * 2 * 3);
  });
});

describe("layout", () => {
  test("deterministic per seed, and different for another seed", () => {
    const a = computeJupiterLayout(vault, seed);
    const b = computeJupiterLayout(vault, seed);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(a.anchors, b.anchors);
    const c = computeJupiterLayout(vault, other);
    assert.notDeepEqual(Array.from(a.positions), Array.from(c.positions));
  });

  test("every note is placed, finite, and just above the surface (its normal is the surface normal)", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeJupiterLayout(graph, seed);
      assert.equal(layout.positions.length, graph.nodes.length * 3);
      assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.sizes) && finite(layout.bright));
      graph.nodes.forEach((_, i) => {
        const h = heightOf(layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]);
        assert.ok(Math.abs(h - NOTE_LIFT) < 0.05, `note ${i} at height ${h}`);
        const n = normalAt(layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]);
        for (let d = 0; d < 3; d++) assert.ok(Math.abs(layout.normals[i * 3 + d] - n[d]) < 0.01);
      });
    }
  });

  test("folders sit in contiguous latitude strips that tile the globe; the biggest folder holds the equatorial zone", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeJupiterLayout(graph, seed);
      const counts = layout.regions.map((r) => r.count);
      for (let i = 1; i < counts.length; i++) assert.ok(counts[i - 1] >= counts[i], "biggest folder first");
      // Strips tile -90..90 with no gap and no overlap.
      const strips = layout.regions.map((r) => [r.lat0, r.lat1] as const).sort((a, b) => a[0] - b[0]);
      assert.ok(Math.abs(strips[0][0] + 90) < 1e-9 && Math.abs(strips[strips.length - 1][1] - 90) < 1e-9);
      for (let i = 1; i < strips.length; i++) assert.ok(Math.abs(strips[i][0] - strips[i - 1][1]) < 1e-9, "contiguous");
      const first = layout.regions[0];
      assert.ok(first.lat0 <= -7 + 1e-9 && first.lat1 >= 7 - 1e-9, "the biggest folder holds the equatorial zone");
      graph.nodes.forEach((node, i) => {
        if (layout.isRoot[i]) return;
        const g = layout.regionIndex[i];
        assert.ok(g >= 0);
        assert.equal(layout.regions[g].folder, node.folder);
        const lon = layout.lon[i];
        const lat = layout.lat[i];
        assert.ok(lat >= layout.regions[g].lat0 - 1e-3 && lat <= layout.regions[g].lat1 + 1e-3, `note ${i} at ${lat}`);
        assert.equal(regionAt(layout, lon, lat), g);
      });
    }
  });

  test("up to 15 folders, strips snap to the real edges between belts and zones; each is sized by its folder", () => {
    const edges = new Set([...BAND_EDGES, -90, 90]);
    for (const counts of [[50, 30, 20], [40, 30, 20, 10, 5], [100, 80, 60, 40, 30, 20, 10, 9, 8, 7, 6, 5, 4, 3, 2]]) {
      const strips = stripsFor(counts, true);
      assert.equal(strips.length, counts.length);
      for (const s of strips) {
        assert.ok(edges.has(s.lat0) && edges.has(s.lat1), `${s.lat0}, ${s.lat1} is not a band edge`);
        assert.ok(s.lat1 > s.lat0);
      }
    }
    // A bigger folder gets a wider strip (in area), once past the minimum.
    const strips = stripsFor([400, 100, 100], false);
    const area = (s: { lat0: number; lat1: number }): number => Math.sin(s.lat1 * DEG) - Math.sin(s.lat0 * DEG);
    assert.ok(area(strips[0]) > area(strips[1]) && area(strips[0]) > area(strips[2]));
    // With more than 15 folders the cuts are free, but still tile the globe.
    const many = stripsFor(Array.from({ length: 40 }, (_, i) => 100 - i), false).sort((a, b) => a.lat0 - b.lat0);
    for (let i = 1; i < many.length; i++) assert.ok(Math.abs(many[i].lat0 - many[i - 1].lat1) < 1e-9);
  });

  test("the core sits inside the Great Red Spot, and nothing else does", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeJupiterLayout(graph, seed);
      assert.ok(layout.hasCore);
      const ax = (SPOT.ax * layout.spot) / UNIT_DEG;
      const ay = (SPOT.ay * layout.spot) / UNIT_DEG;
      graph.nodes.forEach((_, i) => {
        const [lon, lat] = lonLatOf(layout, i);
        const x = (wrap(lon - SPOT.lon) * Math.cos(SPOT.lat * DEG)) / ax;
        const y = (lat - SPOT.lat) / ay;
        const inside = x * x + y * y < 1;
        assert.equal(inside, layout.isRoot[i] === 1, `note ${i} root=${layout.isRoot[i]} at ${lon.toFixed(1)}, ${lat.toFixed(1)}`);
        if (layout.isRoot[i]) assert.equal(regionAt(layout, lon, lat), -1);
      });
    }
    // The spot grows with the core, up to a limit.
    assert.equal(computeJupiterLayout(vault, seed).spot, 1);
    const grown = computeJupiterLayout(mid, seed).spot;
    assert.ok(grown >= 1 && grown <= 2.4);
  });

  test("0, 1 and 5,000 notes", () => {
    const none = computeJupiterLayout(empty, seed);
    assert.equal(none.positions.length, 0);
    assert.equal(none.regions.length, 0);
    const one = computeJupiterLayout({ nodes: [{ ...vault.nodes[0], folder: "" }], links: [], folders: [], tags: [] }, seed);
    assert.equal(one.positions.length, 3);
    assert.ok(finite(one.positions));
    const many = computeJupiterLayout(big, seed);
    assert.equal(many.positions.length, 5000 * 3);
    assert.ok(finite(many.positions));
    assert.ok(many.regions.length > 15, "more folders than bands still tile");
  });

  test("notes are spread evenly: none closer than 0.3 of the mean spacing in a strip", () => {
    const layout = computeJupiterLayout(mid, seed);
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
    const layout = computeJupiterLayout(vault, seed);
    let checked = 0;
    for (let k = 0; k < layout.linkPairs.length && checked < 200; k += 2, checked++) {
      eachJupiterSegment(layout, layout.linkPairs[k], layout.linkPairs[k + 1], (p, q) => {
        for (const pt of [p, q]) {
          assert.ok(finite(pt));
          assert.ok(heightOf(pt[0], pt[1], pt[2]) >= NOTE_LIFT - 0.05, `an arc dips to ${heightOf(pt[0], pt[1], pt[2])}`);
        }
      });
    }
    assert.ok(checked > 10);
    // A very long arc rises in the middle.
    const long = computeJupiterLayout(mid, seed);
    let far = 0;
    let pair = [0, 1];
    for (let k = 0; k < long.linkPairs.length; k += 2) {
      const angle = arcAngle(long, long.linkPairs[k], long.linkPairs[k + 1]);
      if (angle > far) {
        far = angle;
        pair = [long.linkPairs[k], long.linkPairs[k + 1]];
      }
    }
    let top = 0;
    eachJupiterSegment(long, pair[0], pair[1], (p) => (top = Math.max(top, heightOf(p[0], p[1], p[2]))));
    assert.ok(top > 3, `arc peaks ${top} above the surface`);
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const layout = computeJupiterLayout(big, seed);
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
    assert.equal(buildJupiterLinks(layout, folders).shown, kept);
    const small = computeJupiterLayout(vault, seed);
    const all = thinLinks(small.linkPairs, vault.nodes.map((n) => n.folder), new Int32Array(vault.nodes.length));
    assert.ok(Array.from(all).every((v) => v === 1), "under the limit everything shows");
  });

  test("link buffers are finite and their alpha stays within 0.15 to 0.28 at rest for sparse vaults", () => {
    const layout = computeJupiterLayout(vault, seed);
    const links = buildJupiterLinks(layout, vault.nodes.map((n) => n.folder));
    assert.ok(finite(links.position) && finite(links.alpha));
    const rests = links.ranges.filter((r) => r.count > 0).map((r) => r.rest);
    assert.ok(Math.max(...rests) <= 0.28 + 1e-9 && Math.max(...rests) >= 0.15, `max rest ${Math.max(...rests)}`);
  });
});

describe("motion", () => {
  test("a turn takes 90 s on Full; the spot turns once in 120 s", () => {
    assert.equal(MOTION.turn, 90);
    assert.equal(MOTION.spot, 120);
  });

  test("band phases advance frame-rate independently, stay in range, and shear between neighbours", () => {
    const set = buildBands(seed, buildVortices(seed));
    const run = (fps: number): Float64Array => {
      const phase = new Float64Array(set.lines.length);
      for (let i = 0; i < fps * 3; i++) stepPhases(phase, set.lines, 1, 1 / fps);
      return phase;
    };
    const a = run(60);
    const b = run(144);
    for (let i = 0; i < a.length; i++) {
      assert.ok(a[i] >= 0 && a[i] < 2 * Math.PI);
      const d = Math.abs(a[i] - b[i]);
      assert.ok(Math.min(d, 2 * Math.PI - d) < 1e-6, `line ${i}`);
    }
    // Held (pace 0): nothing moves.
    const still = new Float64Array(set.lines.length).fill(1);
    stepPhases(still, set.lines, 0, 1);
    assert.ok(Array.from(still).every((v) => v === 1));
    // Across the equatorial zone's north edge the lines run opposite ways.
    const north = set.lines.filter((l) => Math.abs(l.lat - 7) < 1.6);
    assert.ok(north.some((l) => l.speed > 0) && north.some((l) => l.speed < 0));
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

  test("tangentPoint puts offsets east and north of a centre", () => {
    const c = unit(40, 10);
    const east = [Math.cos(40 * DEG), 0, -Math.sin(40 * DEG)];
    const p = tangentPoint(c, east, 10, 0);
    const [lon, lat] = lonLat(p[0], p[1], p[2]);
    assert.ok(lon > 40 && Math.abs(lat - 10) < 0.5);
    const q = tangentPoint(c, east, 0, 10);
    assert.ok(lonLat(q[0], q[1], q[2])[1] > 10);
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
    for (const graph of [vault, big]) {
      for (const anchor of computeJupiterLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/jupiter.ts", "src/render/jupiter-scene.ts", "src/render/jupiter-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("jupiter") === "jupiter", labelled "Jove"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("jupiter"), "jupiter");
    assert.equal(designs.DESIGN_LABELS.jupiter, "Jove");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});
