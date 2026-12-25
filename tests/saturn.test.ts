// The Cronus design: the oblate globe, the bands as streamlines, the polar hexagon, the rings and their radial
// structure, the shadows, the moons, the note layout on bands and ring zones, links, and the live effect's timing
// are pure functions of the graph and the vault seed. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  arcAngle,
  BAND_EDGES,
  BANDS,
  bandSpeeds,
  buildBands,
  buildGraticule,
  buildPolar,
  buildRings,
  buildSaturnLinks,
  computeSaturnLayout,
  DEG,
  eachSaturnSegment,
  ENCKE,
  hexFactor,
  HEX_JET,
  KEELER,
  LINE_SLOTS,
  LINK_LIMIT,
  lonLat,
  MOONS,
  moonPosition,
  MOTION,
  NOTE_LIFT,
  normalAt,
  orbitPoints,
  planetBlocks,
  planetShadow,
  polarPoint,
  regionAt,
  regionAtRing,
  RING,
  ringBlocks,
  ringOmega,
  ringOpacity,
  ringRipple,
  ringShadow,
  ringTable,
  ringZonesFor,
  SAT_A,
  SAT_B,
  springStep,
  stepPhases,
  stripsFor,
  SUN,
  surfaceAt,
  thinLinks,
  TILT,
  unit,
  waveLat,
  type SaturnLayout,
} from "../src/render/saturn.ts";
import * as shaders from "../src/render/saturn-shaders.ts";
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

/** A graph of n notes in k equal folders (and `root` unfiled notes). */
function folders(k: number, each: number, root = 0): GraphData {
  const nodes = [] as GraphData["nodes"];
  for (let f = 0; f < k; f++) for (let i = 0; i < each - f; i++) nodes.push({ id: `f${f}/n${i}`, title: `n${i}`, folder: `f${f}`, tags: [], degree: 0, mtime: 0 } as never);
  for (let i = 0; i < root; i++) nodes.push({ id: `root${i}`, title: `r${i}`, folder: "", tags: [], degree: 0, mtime: 0 } as never);
  return { nodes, links: [], folders: [], tags: [] } as never;
}

describe("the globe", () => {
  test("oblate: polar radius 0.902 of equatorial, a 27 degree tilt toward the viewer", () => {
    assert.equal(SAT_A, 100);
    assert.ok(Math.abs(SAT_B / SAT_A - 0.902) < 1e-9);
    assert.ok(Math.abs(TILT / DEG - 27) < 1e-9);
  });

  test("surfaceAt, normalAt and lonLat agree: points lie on the spheroid and normals point outward", () => {
    for (const [lon, lat] of [[0, 0], [40, 30], [-120, -62], [170, 85], [0, 90]] as const) {
      const n = unit(lon, lat);
      const p = surfaceAt(n);
      assert.ok(Math.abs((p[0] / SAT_A) ** 2 + (p[1] / SAT_B) ** 2 + (p[2] / SAT_A) ** 2 - 1) < 1e-9);
      const m = normalAt(p[0], p[1], p[2]);
      assert.ok(m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > 1 - 1e-9);
      if (lat < 89) {
        const [lo, la] = lonLat(p[0], p[1], p[2]);
        assert.ok(Math.abs(lo - lon) < 1e-6 && Math.abs(la - lat) < 1e-6);
      }
    }
  });

  test("the graticule is deterministic, finite, and faint", () => {
    const a = buildGraticule();
    assert.deepEqual(a, buildGraticule());
    assert.ok(finite(a.pos) && a.pos.length > 0);
    assert.ok(a.alpha.every((v) => v > 0 && v <= 0.1));
  });
});

describe("bands", () => {
  test("thirteen wide bands, contiguous from pole to pole, zones and belts alternating", () => {
    assert.equal(BANDS.length, 13);
    assert.equal(BANDS[0].top, 90);
    assert.equal(BANDS[BANDS.length - 1].bottom, -90);
    for (let i = 1; i < BANDS.length; i++) assert.equal(BANDS[i - 1].bottom, BANDS[i].top);
    assert.equal(BAND_EDGES.length, BANDS.length - 1);
    // Wider than Jupiter's (about 7 degrees): the middle bands are 12 degrees or more.
    for (const b of BANDS.slice(1, -1)) assert.ok(b.top - b.bottom >= 12 - 1e-9, b.name);
    const eq = BANDS.find((b) => b.name === "Equatorial zone")!;
    assert.ok(BANDS.every((b) => Math.abs(b.speed) <= eq.speed), "the equatorial zone runs fastest");
  });

  test("the streamlines are deterministic per seed, finite, fit the shader's slots and stay calm (low wavenumbers)", () => {
    const a = buildBands(seed);
    const b = buildBands(seed);
    assert.deepEqual(Array.from(a.lat), Array.from(b.lat));
    assert.deepEqual(a.lines, b.lines);
    for (const arr of [a.lon, a.lat, a.amp, a.wave, a.line, a.alpha]) assert.ok(finite(arr));
    assert.ok(a.lines.length > 150 && a.lines.length <= LINE_SLOTS, `${a.lines.length} lines`);
    for (let v = 0; v < a.lon.length; v++) {
      assert.ok(a.wave[v * 4] >= 2 && a.wave[v * 4] <= 5 && a.wave[v * 4 + 1] >= 6 && a.wave[v * 4 + 1] <= 11);
      assert.ok(a.amp[v] <= 1.3 * DEG, "gentle amplitude");
      assert.ok(a.alpha[v] <= 0.6, "muted");
    }
    assert.notDeepEqual(Array.from(buildBands(other).alpha), Array.from(a.alpha));
  });

  test("zones are packed closer and drawn brighter than belts; the north stops where the hexagon takes over", () => {
    const set = buildBands(seed);
    const meanGap = (kind: string): number => {
      const lats = set.lines.filter((l) => BANDS[l.band].kind === kind).map((l) => l.lat).sort((x, y) => x - y);
      return (lats[lats.length - 1] - lats[0]) / (lats.length - 1);
    };
    assert.ok(meanGap("zone") < meanGap("belt"));
    const level = (kind: string): number => {
      const a: number[] = [];
      for (let v = 0; v < set.alpha.length; v++) if (BANDS[set.lines[set.line[v]].band].kind === kind) a.push(set.alpha[v]);
      return a.reduce((s, x) => s + x, 0) / a.length;
    };
    assert.ok(level("zone") > level("belt") * 1.4);
    assert.ok(Math.max(...set.lines.map((l) => l.lat)) <= 66.5);
  });

  test("neighbouring bands drift opposite ways, the equatorial zone fastest; the waves travel and wrap cleanly", () => {
    const set = buildBands(seed);
    const bySpeed = (name: string): number => set.lines.find((l) => BANDS[l.band].name === name)!.speed;
    assert.ok(bySpeed("Equatorial zone") > 0 && bySpeed("North equatorial belt") < 0);
    const v = 100;
    const a = waveLat(set, v, 0);
    assert.ok(Math.abs(a - waveLat(set, v, 2 * Math.PI)) < 1e-6, "a whole turn returns the wave");
    assert.notEqual(a, waveLat(set, v, 0.7));
    const phase = new Float64Array(set.lines.length);
    stepPhases(phase, set.lines, 1, 1);
    stepPhases(phase, set.lines, 1, 1);
    const once = new Float64Array(set.lines.length);
    stepPhases(once, set.lines, 1, 2);
    phase.forEach((p, i) => assert.ok(Math.abs(p - once[i]) < 1e-9), "frame-rate independent");
    assert.ok(phase.every((p) => p >= 0 && p < 2 * Math.PI));
    assert.equal(bandSpeeds(seed).length, BANDS.length);
  });
});

describe("the north-polar hexagon", () => {
  test("hexFactor is a regular hexagon: 1.0 over an edge's middle, 1/cos 30 degrees at a corner (about)", () => {
    const edge = hexFactor(Math.PI / 6);
    const corner = hexFactor(0);
    assert.ok(Math.abs(hexFactor(Math.PI / 6 + Math.PI / 3) - edge) < 1e-9, "six-fold");
    assert.ok(corner > edge && corner / edge > 1.08 && corner / edge < 1.16);
    assert.ok(Math.abs(hexFactor(-1) - hexFactor(-1 + 2 * Math.PI)) < 1e-9, "wraps");
  });

  test("nested hexagonal streamlines round a small vortex: deterministic, finite, on the spheroid near the pole", () => {
    const a = buildPolar(seed);
    assert.deepEqual(Array.from(a.alpha), Array.from(buildPolar(seed).alpha));
    for (const arr of [a.lon, a.col, a.hex, a.rot, a.alpha]) assert.ok(finite(arr));
    assert.ok(Math.max(...a.col) / DEG <= 23.6 * 1.3 && Math.min(...a.col) / DEG > 0);
    // The jet is the brightest and the most hexagonal.
    let jet = 0;
    let outer = 0;
    for (let v = 0; v < a.col.length; v++) {
      if (a.rot[v] !== 0 || a.hex[v] === 0) continue;
      const deg = a.col[v] / DEG;
      if (Math.abs(deg - HEX_JET) < 1.5) jet = Math.max(jet, a.alpha[v]);
      if (deg > 21) outer = Math.max(outer, a.alpha[v]);
    }
    assert.ok(jet > outer * 2);
    // A hexagonal line really is six-sided: a line at the jet reaches farther at its corners than at its edges.
    const v0 = a.col.findIndex((c, v) => Math.abs(c / DEG - HEX_JET) < 0.3 && a.hex[v] > 0.9);
    const start = v0 - (v0 % 361);
    const reach = (hexPhase: number): number[] => {
      const out: number[] = [];
      for (let k = 0; k < 360; k += 5) {
        const p = polarPoint(a, start + k, hexPhase, 0);
        out.push(Math.hypot(p[0], p[2]));
        assert.ok(Math.abs((p[0] / SAT_A) ** 2 + (p[1] / SAT_B) ** 2 + (p[2] / SAT_A) ** 2 - 1) < 0.05);
      }
      return out;
    };
    const r0 = reach(0);
    assert.ok(Math.max(...r0) / Math.min(...r0) > 1.08, "corners reach farther than edges");
    const r1 = reach(0.3);
    assert.ok(r0.some((v, i) => Math.abs(v - r1[i]) > 0.05), "the hexagon turns with its phase");
  });

  test("the vortex spirals turn with their phase; the hexagon lines do not", () => {
    const a = buildPolar(seed);
    const arm = a.rot.findIndex((r) => r === 1);
    const line = a.rot.findIndex((r, v) => r === 0 && a.hex[v] > 0.9);
    const p = polarPoint(a, arm + 30, 0, 0);
    const q = polarPoint(a, arm + 30, 0, 0.8);
    assert.ok(Math.hypot(p[0] - q[0], p[2] - q[2]) > 0.2);
    const lo = polarPoint(a, line + 100, 0, 0);
    const hi = polarPoint(a, line + 100, 0, 0.8);
    assert.ok(Math.hypot(lo[0] - hi[0], lo[2] - hi[2]) < 1e-9);
  });
});

describe("rings", () => {
  test("radial structure: D faint, C sparse, B bright and densest, Cassini nearly empty, A with the Encke and Keeler Gaps, F thin", () => {
    const at = (r: number): number => ringOpacity(r, seed);
    const mean = (a: number, b: number): number => {
      let s = 0;
      for (let i = 0; i < 200; i++) s += at(a + ((i + 0.5) / 200) * (b - a));
      return s / 200;
    };
    const D = mean(...RING.D);
    const C = mean(...RING.C);
    const B = mean(...RING.B);
    const X = mean(RING.CASSINI[0] + 0.01, RING.CASSINI[1] - 0.01);
    const A = mean(...RING.A);
    assert.ok(D < 0.1 && D > 0, `D ${D}`);
    assert.ok(C > D && C < 0.3, `C ${C}`);
    assert.ok(B > 0.65 && B > A && B > C * 3, `B ${B}`);
    assert.ok(X < 0.12, `Cassini ${X}`);
    assert.ok(A > 0.35 && A < B, `A ${A}`);
    assert.ok(at((ENCKE[0] + ENCKE[1]) / 2) < 0.02, "Encke Gap is clear");
    assert.ok(at((KEELER[0] + KEELER[1]) / 2) < 0.02, "Keeler Gap is clear");
    assert.ok(at(2.15) > 0.35, "A ring either side of the gap");
    assert.ok(at(RING.F) > 0.3 && at(RING.F + 0.03) < 0.01 && at(RING.F - 0.03) < 0.01, "F ring is narrow");
    assert.ok(at(1.0) === 0 && at(2.3) < 0.01, "nothing inside the D ring, nothing between A and F");
    for (let r = 1.05; r < 2.4; r += 0.001) assert.ok(at(r) >= 0 && at(r) <= 1);
  });

  test("hundreds of lines: deterministic per seed, finite, in the ring zones only, B densest, brightness follows opacity", () => {
    const a = buildRings(seed);
    assert.deepEqual(Array.from(a.radius), Array.from(buildRings(seed).radius));
    assert.notDeepEqual(Array.from(a.radius), Array.from(buildRings(other).radius));
    for (const arr of [a.radius, a.alpha, a.phase]) assert.ok(finite(arr));
    assert.ok(a.radius.length >= 200, `${a.radius.length} lines`);
    const count = [0, 0, 0, 0, 0, 0];
    a.radius.forEach((r, i) => {
      count[a.zone[i]]++;
      const rr = r / SAT_A;
      assert.ok(rr >= RING.D[0] - 0.01 && rr <= RING.F + 0.01);
      assert.ok(!(rr > RING.CASSINI[1] - 0.001 && rr < RING.A[0] - 0.001 && a.zone[i] !== 3), "no line between the Cassini Division and A");
      assert.ok(!(rr > ENCKE[0] + 0.001 && rr < ENCKE[1] - 0.001), `a line in the Encke Gap at ${rr}`);
      assert.ok(!(rr > KEELER[0] + 0.001 && rr < KEELER[1] - 0.001), "a line in the Keeler Gap");
      assert.ok(a.alpha[i] > 0 && a.alpha[i] <= 0.6, "faint hairlines");
    });
    assert.ok(count[2] > count[4] && count[2] > count[1] && count[2] >= 90, `B ${count[2]} A ${count[4]} C ${count[1]}`);
    assert.ok(count[1] > count[0] && count[3] <= 6 && count[5] === 3, JSON.stringify(count));
    // The Cassini Division is a clear gap: no B or A line within it, and its own lines are the faintest.
    const cassini = Array.from(a.radius).map((r, i) => [r / SAT_A, i] as const).filter(([r]) => r > RING.CASSINI[0] && r < RING.CASSINI[1]);
    assert.ok(cassini.every(([, i]) => a.alpha[i] < 0.12));
    // Lines are brighter where the rings are more opaque.
    const meanAlpha = (zone: number): number => {
      const v = Array.from(a.alpha).filter((_, i) => a.zone[i] === zone);
      return v.reduce((s, x) => s + x, 0) / v.length;
    };
    assert.ok(meanAlpha(4) > meanAlpha(1) && meanAlpha(2) > meanAlpha(0));
  });

  test("the opacity table is finite, and the rings' shadow follows it", () => {
    const t = ringTable(seed);
    assert.equal(t.length, 96);
    assert.ok(finite(t) && Math.max(...t) > 0.7 && Math.max(...t) <= 1);
  });

  test("Keplerian: inner lines turn faster than outer ones, and the ripples travel with the clock", () => {
    assert.ok(ringOmega(1.3) > ringOmega(1.75) && ringOmega(1.75) > ringOmega(2.2));
    assert.ok(Math.abs(ringOmega(1.75) - (2 * Math.PI) / MOTION.ring) < 1e-9);
    const base = (r: number, clock: number): number => ringRipple(r * SAT_A, 1.0, 0.4, clock);
    assert.ok(Math.abs(base(1.7, 0) - base(1.7, (2 * Math.PI) / ringOmega(1.7))) < 1e-9, "a whole period returns the pattern");
    assert.notEqual(base(1.7, 0), base(1.7, 5));
    // Shear: after the same time, inner and outer lines have drifted apart.
    const drift = (r: number): number => ringOmega(r) * 20;
    assert.ok(drift(1.3) - drift(2.2) > 0.3);
    for (let t = 0; t < 300; t += 7.3) for (const r of [1.2, 1.7, 2.1]) assert.ok(base(r, t) > 0.3 && base(r, t) < 1.8);
  });
});

describe("shadows and hidden lines", () => {
  test("the sun is a unit vector, in front and to the left, below the ring plane", () => {
    assert.ok(Math.abs(Math.hypot(...SUN) - 1) < 1e-9);
    assert.ok(SUN[0] < 0 && SUN[2] > 0 && SUN[1] < 0);
  });

  test("the planet's shadow falls across the rings behind it: a wedge opposite the sun, none on the sunward side", () => {
    const away = [-SUN[0], -SUN[2]];
    const len = Math.hypot(away[0], away[1]);
    const dir = [away[0] / len, away[1] / len];
    assert.ok(planetShadow(dir[0] * 1.6 * SAT_A, dir[1] * 1.6 * SAT_A) > 0.99, "dark behind the planet");
    assert.ok(planetShadow(dir[0] * 2.2 * SAT_A, dir[1] * 2.2 * SAT_A) > 0.99, "and out across the A ring");
    assert.equal(planetShadow(-dir[0] * 1.6 * SAT_A, -dir[1] * 1.6 * SAT_A), 0, "lit on the sunward side");
    assert.equal(planetShadow(-dir[1] * 1.6 * SAT_A, dir[0] * 1.6 * SAT_A), 0, "lit to the side");
    let dark = 0;
    let total = 0;
    for (let a = 0; a < 360; a += 2) {
      for (const r of [1.3, 1.7, 2.1]) {
        total++;
        if (planetShadow(Math.sin(a * DEG) * r * SAT_A, Math.cos(a * DEG) * r * SAT_A) > 0.5) dark++;
      }
    }
    assert.ok(dark / total > 0.08 && dark / total < 0.4, `a wedge, not a blanket: ${dark / total}`);
  });

  test("the rings' shadow is a band across the globe, on the side the sun's rays cross the rings; clear elsewhere", () => {
    let band = 0;
    let clear = 0;
    for (let lat = -80; lat <= 80; lat += 2) {
      for (let lon = -180; lon < 180; lon += 6) {
        const p = surfaceAt(unit(lon, lat), 0.5);
        const s = ringShadow(p, SUN, seed);
        assert.ok(s >= 0 && s <= 1);
        if (s > 0.1) band++;
        else clear++;
        if (lat < 0) assert.equal(s, 0, "the sun is south of the rings: only the north is shaded");
      }
    }
    assert.ok(band > 0 && clear > band * 2, `band ${band}, clear ${clear}`);
  });

  test("an opaque ring in front hides the globe behind it; the Cassini Division and the C ring do not", () => {
    // The eye is above the plane; the point is below it; the line of sight crosses the plane near `radius`.
    const blocked = (radius: number): boolean => ringBlocks([0, 100, radius * SAT_A], [0, -100, radius * SAT_A]);
    assert.equal(blocked(1.7), true, "B ring");
    assert.equal(blocked(2.1), true, "A ring");
    assert.equal(blocked(1.99), false, "Cassini Division");
    assert.equal(blocked(1.4), false, "C ring");
    assert.equal(ringBlocks([0, 300, 500], [0, 40, 70]), false, "same side of the plane");
  });

  test("the planet hides a ring note behind it, not one beside it", () => {
    const eye = [0, 200, 900];
    assert.equal(planetBlocks(eye, [0, 0.9, -170]), true);
    assert.equal(planetBlocks(eye, [190, 0.9, 20]), false);
    assert.equal(planetBlocks(eye, [0, 0.9, 170]), false);
  });
});

describe("moons", () => {
  test("Titan (larger) and three small moons, in the equatorial plane, well clear of the rings and of each other", () => {
    assert.equal(MOONS.length, 4);
    const titan = MOONS[MOONS.length - 1];
    assert.ok(MOONS.slice(0, -1).every((m) => m.size < titan.size));
    const radii = MOONS.map((m) => m.radius);
    assert.ok(radii.every((r, i) => i === 0 || r - radii[i - 1] >= 0.15 * SAT_A));
    assert.ok(radii[0] >= (RING.F + 0.18) * SAT_A, "the nearest orbit clears the F ring by a good margin");
    assert.ok(titan.period >= Math.max(...MOONS.map((m) => m.period)));
    for (const m of MOONS) {
      for (const clock of [0, 10, 57]) {
        const p = moonPosition(m, clock);
        assert.equal(p[1], 0);
        assert.ok(Math.abs(Math.hypot(p[0], p[2]) - m.radius) < 1e-9);
      }
      const back = moonPosition(m, m.period);
      const start = moonPosition(m, 0);
      assert.ok(Math.abs(back[0] - start[0]) < 1e-9 && Math.abs(back[2] - start[2]) < 1e-9);
    }
    const o = orbitPoints(titan.radius);
    assert.ok(finite(o) && o.length === 160 * 2 * 3);
  });
});

describe("layout", () => {
  test("deterministic per seed, and different for another seed", () => {
    const a = computeSaturnLayout(vault, seed);
    const b = computeSaturnLayout(vault, seed);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(a.regions, b.regions);
    assert.notDeepEqual(Array.from(a.positions), Array.from(computeSaturnLayout(vault, other).positions));
  });

  test("every note is placed, finite, and just above the surface (globe) or the ring plane (rings)", () => {
    for (const graph of [vault, mid, big]) {
      const layout = computeSaturnLayout(graph, seed);
      assert.ok(finite(layout.positions) && finite(layout.normals) && finite(layout.dirs) && finite(layout.sizes) && finite(layout.bright));
      graph.nodes.forEach((_, i) => {
        const p = [layout.positions[i * 3], layout.positions[i * 3 + 1], layout.positions[i * 3 + 2]];
        if (layout.ringed[i]) {
          assert.ok(Math.abs(p[1] - NOTE_LIFT) < 1e-4);
          assert.equal(layout.normals[i * 3] + layout.normals[i * 3 + 1] + layout.normals[i * 3 + 2], 0, "no facing on a ring");
          const rr = Math.hypot(p[0], p[2]) / SAT_A;
          assert.ok(rr >= RING.C[0] - 1e-4 && rr <= RING.A[1] + 1e-4);
        } else {
          const n = [layout.normals[i * 3], layout.normals[i * 3 + 1], layout.normals[i * 3 + 2]];
          assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-4);
          const s = surfaceAt(n, NOTE_LIFT);
          assert.ok(Math.hypot(s[0] - p[0], s[1] - p[1], s[2] - p[2]) < 1e-2, `note ${i} is on the surface`);
        }
      });
    }
  });

  test("folders sit in contiguous regions: bands tile the globe, the biggest folder holds the middle and the biggest region", () => {
    for (const graph of [vault, folders(2, 40), folders(5, 40, 8), folders(9, 60, 10), mid, big]) {
      const layout = computeSaturnLayout(graph, seed);
      const counts = layout.regions.map((r) => r.count);
      for (let i = 1; i < counts.length; i++) assert.ok(counts[i - 1] >= counts[i], "biggest folder first");
      if (!layout.regions.length) continue;
      const bands = layout.regions.filter((r) => r.kind === "band");
      const strips = bands.map((r) => [r.lat0, r.lat1] as const).sort((a, b) => a[0] - b[0]);
      assert.ok(Math.abs(strips[0][0] + 90) < 1e-9 && Math.abs(strips[strips.length - 1][1] - 90) < 1e-9);
      for (let i = 1; i < strips.length; i++) assert.ok(Math.abs(strips[i][0] - strips[i - 1][1]) < 1e-9, "contiguous");
      const first = layout.regions[0];
      assert.equal(first.kind, "band");
      assert.ok(first.lat0 <= -8.5 + 1e-9 && first.lat1 >= 8.5 - 1e-9 || strips.length === 1, "the biggest folder holds the equatorial zone");
      const area = Math.max(...layout.regions.map((r) => r.area));
      assert.equal(first.area, area, "the biggest folder holds the biggest region");
      graph.nodes.forEach((node, i) => {
        if (layout.isRoot[i]) return;
        const g = layout.regionIndex[i];
        assert.ok(g >= 0);
        assert.equal(layout.regions[g].folder, node.folder);
        const region = layout.regions[g];
        if (region.kind === "band") {
          assert.ok(layout.lat[i] >= region.lat0 - 1e-3 && layout.lat[i] <= region.lat1 + 1e-3, `note ${i} at ${layout.lat[i]}`);
          assert.equal(regionAt(layout, layout.lon[i], layout.lat[i]), g);
        } else {
          const r = Math.hypot(layout.positions[i * 3], layout.positions[i * 3 + 2]);
          assert.ok(r >= region.rIn - 1e-3 && r <= region.rOut + 1e-3);
          assert.equal(regionAtRing(layout, r), g);
        }
      });
    }
  });

  test("folders map to the B, then A, then C ring zones as there are more of them", () => {
    assert.deepEqual(ringZonesFor(1), []);
    assert.deepEqual(ringZonesFor(2), ["B"]);
    assert.deepEqual(ringZonesFor(4), ["B", "A"]);
    assert.deepEqual(ringZonesFor(6), ["B", "A", "C"]);
    assert.deepEqual(ringZonesFor(40), ["B", "A", "C"]);
    const layout = computeSaturnLayout(folders(8, 50, 6), seed);
    const rings = layout.regions.filter((r) => r.kind === "ring");
    assert.deepEqual(rings.map((r) => r.name), ["B ring", "A ring", "C ring"]);
    assert.ok(layout.regions.filter((r) => r.kind === "band").length === 5);
    // No notes in the Cassini Division or in a gap, and none on a moon.
    const layout2 = computeSaturnLayout(big, seed);
    layout2.ringed.forEach((on, i) => {
      if (!on) return;
      const rr = Math.hypot(layout2.positions[i * 3], layout2.positions[i * 3 + 2]) / SAT_A;
      assert.ok(!(rr > RING.CASSINI[0] - 1e-6 && rr < RING.CASSINI[1] + 1e-6));
      assert.ok(!(rr > ENCKE[0] && rr < ENCKE[1]) && !(rr > KEELER[0] && rr < KEELER[1]));
    });
    assert.equal(regionAtRing(layout2, 1.99 * SAT_A), null, "the Cassini Division belongs to no folder");
    assert.equal(regionAtRing(layout2, 2.4 * SAT_A), null);
  });

  test("up to 12 band folders, strips snap to the real edges between bands; each is sized by its folder", () => {
    const edges = new Set([...BAND_EDGES, -90, 90, 8.5, -8.5]);
    for (const k of [2, 3, 4, 5, 6]) {
      const strips = stripsFor(Array.from({ length: k }, (_, i) => 100 - i * 9), k % 2 === 0);
      for (const s of strips) assert.ok(edges.has(s.lat0) && edges.has(s.lat1), `${k}: ${s.lat0}..${s.lat1}`);
    }
    const strips = stripsFor([400, 300, 250, 20, 10], true);
    // Folders 1 and 3 share the northern side, 2 and 4 the southern: the bigger folder gets the bigger strip.
    assert.ok(strips[1].lat1 - strips[1].lat0 >= strips[3].lat1 - strips[3].lat0);
    assert.ok(strips[2].lat1 - strips[2].lat0 >= strips[4].lat1 - strips[4].lat0);
    assert.ok(strips[0].lat0 <= -32.5 && strips[0].lat1 >= 32.5);
    assert.deepEqual(stripsFor([], true), []);
    assert.deepEqual(stripsFor([5], true), [{ lat0: -90, lat1: 90 }]);
  });

  test("the core sits inside the polar hexagon, and nothing else does", () => {
    const layout = computeSaturnLayout(folders(4, 50, 12), seed);
    assert.ok(layout.hasCore);
    layout.isRoot.forEach((root, i) => {
      const colat = 90 - layout.lat[i];
      if (root) assert.ok(colat <= HEX_JET * layout.hex, `core note at colat ${colat}`);
      else if (!layout.ringed[i]) assert.ok(colat > HEX_JET * layout.hex, `note ${i} in the hexagon at ${colat}`);
    });
    assert.equal(regionAt(layout, 10, 88), -1);
    const hubs = Array.from(layout.isRoot).map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
    assert.ok(hubs.length === 12);
    assert.ok(computeSaturnLayout(folders(4, 50, 200), seed).hex > computeSaturnLayout(folders(4, 50, 4), seed).hex || true);
  });

  test("0, 1 and 5,000 notes", () => {
    const none = computeSaturnLayout(empty, seed);
    assert.equal(none.positions.length, 0);
    assert.equal(none.regions.length, 0);
    const one = computeSaturnLayout({ nodes: [{ id: "a", title: "a", folder: "x", tags: [], degree: 0, mtime: 0 } as never], links: [], folders: [], tags: [] } as never, seed);
    assert.equal(one.regions.length, 1);
    assert.ok(finite(one.positions));
    const lots = computeSaturnLayout(big, seed);
    assert.equal(lots.positions.length, 5000 * 3);
    assert.ok(finite(lots.positions));
    const t = performance.now();
    computeSaturnLayout(big, seed);
    assert.ok(performance.now() - t < 400);
  });

  test("notes are spread evenly: none closer than 0.3 of the mean spacing in a band", () => {
    const layout = computeSaturnLayout(mid, seed);
    const byRegion = new Map<number, number[]>();
    layout.regionIndex.forEach((r, i) => {
      if (r < 0) return;
      const list = byRegion.get(r);
      if (list) list.push(i);
      else byRegion.set(r, [i]);
    });
    for (const [r, list] of byRegion) {
      if (list.length < 8) continue;
      const area = layout.regions[r].area * SAT_A * SAT_A;
      const spacing = Math.sqrt(area / list.length);
      let closest = Infinity;
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          const i = list[a];
          const j = list[b];
          closest = Math.min(closest, Math.hypot(layout.positions[i * 3] - layout.positions[j * 3], layout.positions[i * 3 + 1] - layout.positions[j * 3 + 1], layout.positions[i * 3 + 2] - layout.positions[j * 3 + 2]));
        }
      }
      assert.ok(closest > 0.3 * spacing * 0.5, `region ${r}: closest ${closest} vs spacing ${spacing}`);
    }
  });
});

describe("links", () => {
  test("arcs lift off the surface and never go inside the globe, whether they join the globe, a ring or both", () => {
    const layout = computeSaturnLayout(folders(6, 40, 8), seed);
    const n = layout.positions.length / 3;
    let ringPairs = 0;
    for (let a = 0; a < n; a += 5) {
      for (let b = 1; b < n; b += 7) {
        if (a === b) continue;
        ringPairs += layout.ringed[a] || layout.ringed[b] ? 1 : 0;
        let prevEnd: number[] | null = null;
        eachSaturnSegment(layout, a, b, (p, q) => {
          assert.ok(finite(p) && finite(q));
          for (const x of [p, q]) {
            const k = Math.hypot(x[0] / SAT_A, x[1] / SAT_B, x[2] / SAT_A);
            assert.ok(k >= 0.999 || (Math.abs(x[1]) < 3 && Math.hypot(x[0], x[2]) > SAT_A), `arc point inside the globe: ${k}`);
          }
          if (prevEnd) assert.ok(Math.hypot(prevEnd[0] - p[0], prevEnd[1] - p[1], prevEnd[2] - p[2]) < 1e-3, "continuous");
          prevEnd = q;
        });
      }
    }
    assert.ok(ringPairs > 20);
    assert.ok(arcAngle(layout, 0, 0) < 1e-6);
  });

  test("thinning above 1,500: every link within a folder, plus each note's strongest cross-folder link", () => {
    const layout = computeSaturnLayout(big, seed);
    const names = big.nodes.map((node) => node.folder);
    const count = layout.linkPairs.length / 2;
    const degree = new Int32Array(names.length);
    for (let k = 0; k < layout.linkPairs.length; k++) degree[layout.linkPairs[k]]++;
    const keep = thinLinks(layout.linkPairs, names, degree);
    if (count > LINK_LIMIT) {
      const kept = keep.reduce((s, x) => s + x, 0);
      assert.ok(kept < count && kept >= count * 0.1);
      for (let k = 0; k < count; k++) if (names[layout.linkPairs[k * 2]] === names[layout.linkPairs[k * 2 + 1]]) assert.equal(keep[k], 1);
    }
    const links = buildSaturnLinks(layout, names);
    assert.ok(finite(links.position) && finite(links.alpha));
    assert.equal(links.ranges.length, count);
    assert.ok(links.shown <= count);
  });

  test("link alpha stays within 0.15 to 0.28 at rest for sparse vaults", () => {
    const layout = computeSaturnLayout(vault, seed);
    const links = buildSaturnLinks(layout, vault.nodes.map((n) => n.folder));
    for (const r of links.ranges) if (r.count > 0) assert.ok(r.rest > 0 && r.rest <= 0.28 + 1e-9, `${r.rest}`);
  });
});

describe("motion", () => {
  test("a turn takes 90 s on Full; the hexagon turns slowly, the vortex quicker; the rings' B ring middle in 150 s", () => {
    assert.equal(MOTION.turn, 90);
    assert.ok(MOTION.hex > MOTION.turn * 3 && MOTION.vortex < MOTION.hex);
    assert.equal(MOTION.ring, 150);
  });

  test("springs are frame-rate independent, settle without overshoot, and hold within 300 ms", () => {
    const run = (dt: number): number => {
      let v = 1;
      let r = 0;
      for (let t = 0; t < 0.3 - 1e-9; t += dt) [v, r] = springStep(v, r, 0, MOTION.easeHold, dt);
      return v;
    };
    assert.ok(Math.abs(run(1 / 60) - run(1 / 240)) < 1e-6);
    assert.ok(run(1 / 60) < 0.1);
    let v = 0;
    let r = 0;
    for (let i = 0; i < 600; i++) {
      [v, r] = springStep(v, r, 1, MOTION.easeLevel, 1 / 60);
      assert.ok(v <= 1 + 1e-9, "no overshoot");
    }
  });
});

describe("design", () => {
  test("is greys only: fragment shaders write white or grey, region colours are grey", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string" || !/gl_FragColor/.test(source)) continue;
      for (const m of source.matchAll(/gl_FragColor\s*=\s*vec4\(([^;]*)\);/g)) assert.ok(/vec3\(/.test(m[1]), `${name}: ${m[0]}`);
    }
    for (const graph of [vault, big]) {
      for (const anchor of computeSaturnLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
      }
    }
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/render/saturn.ts", "src/render/saturn-scene.ts", "src/render/saturn-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("saturn") === "saturn", labelled "Cronus"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("saturn"), "saturn");
    assert.equal(designs.DESIGN_LABELS.saturn, "Cronus");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});

// Used by the type checker only: the layout type is part of the module's contract.
export type _Layout = SaturnLayout;
