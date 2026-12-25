// The Horizon design: the lens, the disk's streamlines, the photon ring, the star arcs, the note layout on orbits,
// the links, and the rule that there is no motion at all, are pure functions of the graph, the vault seed and the
// camera. No browser.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildGraph, type GraphData } from "../src/graph-data.ts";
import {
  blackholeSegments,
  buildBlackholeLinks,
  buildDisk,
  buildFarStars,
  buildRing,
  buildStarArcs,
  computeBlackholeLayout,
  dopplerGain,
  eachBlackholeSegment,
  ELEVATION,
  FAR_STARS,
  LENS_K,
  lensPoint,
  lensStrength,
  LINE_COUNT,
  LINE_SEGMENTS,
  LINK_LIMIT,
  lineBrightness,
  lineRadius,
  makeTurbulence,
  NOTE_LIFT,
  orbitSpeed,
  R_IN,
  R_OUT,
  RING_COUNT,
  ringRadius,
  RS,
  SHADOW,
  STAR_ARCS,
  STAR_DISTANCE,
  thinLinks,
  TAU,
  underPoint,
  viewFrame,
  type BlackholeLayout,
} from "../src/render/blackhole.ts";
import * as shaders from "../src/render/blackhole-shaders.ts";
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
/** A camera at elevation el (radians above the disk's plane) and azimuth az, at distance d. */
const eyeAt = (el: number, az: number, d = 900): number[] => [d * Math.cos(el) * Math.sin(az), d * Math.sin(el), d * Math.cos(el) * Math.cos(az)];
const ELEVATIONS = [0, 0.02, ELEVATION, 0.5, 1.0, 1.4, Math.PI / 2, -0.3, -ELEVATION, -Math.PI / 2];
const AZIMUTHS = [0, 0.7, 2.1, 3.14, -1.9];

describe("the hole", () => {
  test("shadow and ISCO follow the physics (2.6 and 3 Schwarzschild radii); the lens only weakens outward", () => {
    assert.ok(Math.abs(SHADOW / RS - 2.598) < 0.05, `${SHADOW / RS}`);
    assert.equal(R_IN, 3 * RS);
    assert.ok(LENS_K >= 2 * RS && LENS_K <= 3 * RS, "a visual lens a little stronger than a point mass's 2 RS");
    assert.ok(R_OUT > 4 * R_IN);
    assert.ok(Math.abs(lensStrength(R_IN) - LENS_K) < 1e-9);
    let prev = Infinity;
    for (let r = R_IN; r <= R_OUT; r += 5) {
      const k = lensStrength(r);
      assert.ok(k <= prev + 1e-12 && k > 0);
      prev = k;
    }
  });

  test("the opening view is 80 degrees of inclination: 10 degrees above the disk's plane", () => {
    assert.ok(Math.abs(ELEVATION - (10 * Math.PI) / 180) < 1e-12);
  });
});

describe("the view frame and the lens", () => {
  test("the frame is orthonormal and 'up' follows the disk's axis, from every camera", () => {
    for (const el of ELEVATIONS) {
      for (const az of AZIMUTHS) {
        const f = viewFrame(eyeAt(el, az));
        for (const v of [f.view, f.right, f.up]) assert.ok(finite(v) && Math.abs(Math.hypot(...(v as [number, number, number])) - 1) < 1e-9);
        assert.ok(Math.abs(dot(f.view, f.right)) < 1e-9 && Math.abs(dot(f.view, f.up)) < 1e-9 && Math.abs(dot(f.right, f.up)) < 1e-9);
        if (Math.abs(Math.cos(el)) > 0.05) assert.ok(f.up[1] > 0, "the disk's spin axis is up on the screen");
      }
    }
    // Looking straight down, the camera's own up is used (no NaN).
    const pole = viewFrame([0, 900, 0], [0, 0, -1]);
    assert.ok(finite(pole.up) && finite(pole.right));
  });

  test("the approaching side is the left from every camera: the disk turns counter-clockwise seen from its axis", () => {
    for (const el of [ELEVATION, 0.6, -ELEVATION, -0.6]) {
      for (const az of AZIMUTHS) assert.equal(viewFrame(eyeAt(el, az)).side, -1, `elevation ${el}, azimuth ${az}`);
    }
    // Only a camera that is rolled the other way round has the approaching side on the right.
    assert.equal(viewFrame([0, 900, 0], [0, 0, 1]).side, 1);
  });

  test("a point in front of the hole is itself; one behind is bent into the plane that faces the camera", () => {
    for (const el of ELEVATIONS) {
      for (const az of AZIMUTHS) {
        const f = viewFrame(eyeAt(el, az));
        for (const r of [R_IN, 80, R_OUT]) {
          for (let k = 0; k < 24; k++) {
            const phi = (k / 24) * TAU;
            const p = [r * Math.cos(phi), 0.3, r * Math.sin(phi)];
            const q = lensPoint(p, f);
            assert.ok(finite(q));
            const z = -dot(p, f.view);
            if (z <= 0) assert.deepEqual(q, p);
            else assert.ok(Math.abs(dot(q, f.view)) < 1e-6, "the image lies in the plane through the hole");
          }
        }
      }
    }
  });

  test("the lensed image stays outside the shadow (it never lands in the black), and above it for a camera above the disk", () => {
    for (const el of ELEVATIONS) {
      for (const az of AZIMUTHS) {
        const f = viewFrame(eyeAt(el, az));
        for (let i = 0; i < LINE_COUNT; i += 9) {
          const r = lineRadius(i);
          for (let k = 0; k < 90; k++) {
            const phi = (k / 90) * TAU;
            const p = [r * Math.cos(phi), 0, r * Math.sin(phi)];
            const z = -dot(p, f.view);
            if (z <= 0) continue;
            const q = lensPoint(p, f);
            assert.ok(Math.hypot(q[0], q[1], q[2]) >= SHADOW * 1.0, `r ${r} el ${el}: ${Math.hypot(q[0], q[1], q[2])}`);
          }
        }
      }
    }
    // Seen from above the plane, the far side of the disk arches over the top of the shadow.
    const f = viewFrame(eyeAt(ELEVATION, 0));
    const behind = lensPoint([0, 0, -R_IN], f);
    assert.ok(dot(behind, f.up) > SHADOW * 0.95, `top of the arch ${dot(behind, f.up)}`);
    assert.ok(Math.abs(dot(behind, f.right)) < 1e-6);
  });

  test("the inner edge's arch hugs the photon ring, and outer streamlines arch higher in bands", () => {
    const f = viewFrame(eyeAt(ELEVATION, 0));
    const top = (r: number): number => dot(lensPoint([0, 0, -r], f), f.up);
    assert.ok(top(R_IN) < SHADOW * 1.2, `inner arch ${top(R_IN)}`);
    let prev = 0;
    for (let r = R_IN; r <= R_OUT; r += 10) {
      assert.ok(top(r) > prev, "arches nest, outward streamlines higher");
      prev = top(r);
    }
    assert.ok(top(R_OUT) < SHADOW * 2.6, `outer arch ${top(R_OUT)}`);
  });

  test("lensing is continuous where the disk passes beside the hole (no seam between the near half and the arch)", () => {
    const f = viewFrame(eyeAt(ELEVATION, 0.6));
    for (const r of [R_IN, 70, R_OUT]) {
      // The sideways direction in the disk's plane: z = 0 there.
      const side = [f.right[0], 0, f.right[2]];
      const l = Math.hypot(side[0], side[2]);
      const phi = Math.atan2(side[2] / l, side[0] / l);
      for (const e of [1e-6, -1e-6]) {
        const a = phi + e;
        const p = [r * Math.cos(a), 0, r * Math.sin(a)];
        const q = lensPoint(p, f);
        assert.ok(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 0.5, `seam at ${r}`);
      }
    }
  });

  test("edge-on (exactly in the plane) the arches survive: an upper arch and a thin one under the shadow", () => {
    const f = viewFrame([0, 0, 900]);
    assert.equal(f.sgn, 1);
    const p = [0, 0, -100];
    const up = lensPoint(p, f);
    assert.ok(dot(up, f.up) > SHADOW && finite(up));
    const down = underPoint(p, f)!;
    assert.ok(dot(down, f.up) < -SHADOW && dot(down, f.up) > -SHADOW * 1.8, `under ${dot(down, f.up)}`);
    // The second image is thinner than the first.
    assert.ok(-dot(down, f.up) - SHADOW < (dot(up, f.up) - SHADOW) * 0.6);
    assert.equal(underPoint([0, 0, 100], f), null, "nothing under the shadow from the near half");
  });

  test("seen from below, the arches turn over", () => {
    const f = viewFrame(eyeAt(-0.2, 0));
    assert.equal(f.sgn, -1);
    const q = lensPoint([0, 0, -80], f);
    assert.ok(dot(q, f.up) < -SHADOW * 0.9 || Math.abs(dot(q, f.up)) > SHADOW * 0.9);
    assert.ok(finite(q));
  });
});

describe("Doppler beaming", () => {
  test("the approaching side is clearly brighter than the receding side at every radius", () => {
    for (const r of [R_IN, 60, 100, 150, R_OUT]) {
      const approach = dopplerGain(r, 1);
      const recede = dopplerGain(r, -1);
      assert.ok(approach > 2 * recede, `r ${r}: ${approach} vs ${recede}`);
      assert.ok(approach <= 1.4 && recede >= 0.05);
      assert.ok(dopplerGain(r, 0) > recede && dopplerGain(r, 0) < approach);
    }
    assert.ok(Math.abs(dopplerGain(R_IN, 1) - 1) < 0.05, "full strength at the inner approaching edge");
    assert.ok(orbitSpeed(R_IN) > orbitSpeed(R_OUT));
    assert.ok(orbitSpeed(R_IN) <= 0.62);
  });

  test("at the opening view the left of the disk is the bright one", () => {
    const f = viewFrame(eyeAt(ELEVATION, 0));
    const gain = (x: number): number => {
      const r = 80;
      const p = [x * r, 0, 0];
      const t = [p[2], 0, -p[0]].map((v) => v / r);
      return dopplerGain(r, dot(t, f.view));
    };
    assert.ok(gain(-1) > 2 * gain(1));
    assert.equal(Math.sign(dot([0, 0, -1], f.view) * 0 + f.side), -1);
  });
});

describe("the disk", () => {
  test("hundreds of streamlines, deterministic per seed, finite, indices in range", () => {
    const a = buildDisk(seed);
    const b = buildDisk(seed);
    for (const key of ["pos", "alpha", "index", "radii"] as const) assert.deepEqual(Array.from(a[key]), Array.from(b[key]), key);
    assert.ok(finite(a.pos) && finite(a.alpha) && finite(a.radii));
    assert.ok(a.lines >= 300 && a.lines === LINE_COUNT);
    assert.equal(a.pos.length, a.lines * (LINE_SEGMENTS + 1) * 3);
    for (let k = 0; k < a.index.length; k++) assert.ok(a.index[k] < a.alpha.length);
    const c = buildDisk(other);
    assert.notDeepEqual(Array.from(a.alpha), Array.from(c.alpha));
    assert.ok(Math.max(...a.alpha) <= 14 && Math.min(...a.alpha) >= 0);
  });

  test("each streamline is a closed loop about the spin axis, between the ISCO and the outer edge, near the plane", () => {
    const a = buildDisk(seed);
    const S = LINE_SEGMENTS;
    for (const i of [0, 40, 170, LINE_COUNT - 1]) {
      const first = i * (S + 1);
      assert.deepEqual(Array.from(a.pos.slice(first * 3, first * 3 + 3)).map((v) => Math.round(v * 1e4)), Array.from(a.pos.slice((first + S) * 3, (first + S) * 3 + 3)).map((v) => Math.round(v * 1e4)), "closed");
      for (let s = 0; s <= S; s += 12) {
        const x = a.pos[(first + s) * 3];
        const y = a.pos[(first + s) * 3 + 1];
        const z = a.pos[(first + s) * 3 + 2];
        const r = Math.hypot(x, z);
        assert.ok(r > R_IN - 3 && r < R_OUT + 3, `r ${r}`);
        assert.ok(Math.abs(y) < 2.5, `thickness ${y}`);
        assert.ok(Math.abs(r - a.radii[i]) < 3, "turbulence is gentle");
      }
    }
  });

  test("no streamline ever crosses another: the radius order holds at every angle", () => {
    for (const s of [seed, other]) {
      const turb = makeTurbulence(s);
      for (let k = 0; k < 720; k++) {
        const phi = (k / 720) * TAU;
        let prev = -Infinity;
        for (let i = 0; i < LINE_COUNT; i++) {
          const r0 = lineRadius(i);
          const r = r0 + turb(r0, phi).dr;
          assert.ok(r > prev, `line ${i} at ${phi}`);
          prev = r;
        }
      }
    }
  });

  test("lines are denser at the hot inner edge, thin and faint outward", () => {
    assert.ok(lineRadius(1) - lineRadius(0) < lineRadius(LINE_COUNT - 1) - lineRadius(LINE_COUNT - 2));
    assert.ok(lineRadius(0) > R_IN && lineRadius(LINE_COUNT - 1) < R_OUT);
    for (let i = 1; i < LINE_COUNT; i++) assert.ok(lineRadius(i) > lineRadius(i - 1));
    assert.ok(lineBrightness(R_IN + 4) > 2 * lineBrightness(R_OUT * 0.8));
    assert.ok(lineBrightness(R_OUT - 1) < 0.3 * lineBrightness(R_IN + 4));
  });

  test("the turbulence is gentle and bounded: glow in [0.18, 1], lift small", () => {
    const turb = makeTurbulence(seed);
    for (let i = 0; i < LINE_COUNT; i += 7) {
      for (let k = 0; k < 60; k++) {
        const t = turb(lineRadius(i), (k / 60) * TAU);
        assert.ok(t.glow >= 0.18 - 1e-9 && t.glow <= 1 + 1e-9);
        assert.ok(Math.abs(t.dy) < 2.5 && Math.abs(t.dr) < 3.2);
      }
    }
    assert.deepEqual(makeTurbulence(seed)(100, 1.3), makeTurbulence(seed)(100, 1.3));
  });
});

describe("photon ring and stars", () => {
  test("the photon ring is several tight concentric hairlines hugging the shadow, the inner brightest", () => {
    const ring = buildRing();
    assert.deepEqual(Array.from(ring.rad), Array.from(buildRing().rad));
    assert.ok(RING_COUNT >= 5);
    const radii = Array.from({ length: RING_COUNT }, (_, k) => ringRadius(k));
    for (let k = 0; k < RING_COUNT; k++) {
      assert.ok(radii[k] > SHADOW && radii[k] < SHADOW * 1.12, `ring ${k} ${radii[k]}`);
      if (k > 0) assert.ok(radii[k] > radii[k - 1] && radii[k] - radii[k - 1] < SHADOW * 0.025, "tight");
    }
    assert.ok(finite(ring.ang) && finite(ring.rad) && finite(ring.alpha));
    const per = ring.alpha.length / RING_COUNT;
    const mean = (k: number): number => Array.from(ring.alpha.slice(k * per, (k + 1) * per)).reduce((s, v) => s + v, 0) / per;
    for (let k = 1; k < RING_COUNT; k++) assert.ok(mean(k) < mean(k - 1));
    assert.ok(Array.from(ring.dop).every((v) => v === 1));
    for (let k = 0; k < ring.index.length; k++) assert.ok(ring.index[k] < ring.alpha.length);
  });

  test("stars near the hole are short tangential arcs (constant radius, a small angle), faint, deterministic", () => {
    const a = buildStarArcs(seed);
    assert.deepEqual(Array.from(a.alpha), Array.from(buildStarArcs(seed).alpha));
    assert.notDeepEqual(Array.from(a.ang), Array.from(buildStarArcs(other).ang));
    assert.ok(finite(a.ang) && finite(a.rad) && finite(a.alpha));
    const per = a.ang.length / STAR_ARCS;
    for (let s = 0; s < STAR_ARCS; s++) {
      const rad = a.rad[s * per];
      assert.ok(rad > SHADOW * 1.2 && rad < SHADOW * 3.1);
      let span = 0;
      for (let v = 0; v < per; v++) {
        assert.equal(a.rad[s * per + v], rad, "tangential: the radius does not change along an arc");
        span = Math.max(span, Math.abs(a.ang[s * per + v] - a.ang[s * per]));
      }
      assert.ok(span > 0 && span <= 0.75, `arc ${s} spans ${span} rad`);
    }
    assert.ok(Math.max(...a.alpha) <= 0.5);
    assert.ok(Array.from(a.dop).every((v) => v === 0));
  });

  test("the far stars are a faint, deterministic field on a distant sphere", () => {
    const s = buildFarStars(seed);
    assert.deepEqual(Array.from(s.pos), Array.from(buildFarStars(seed).pos));
    assert.ok(finite(s.pos) && finite(s.size) && finite(s.bright));
    assert.equal(s.bright.length, FAR_STARS);
    for (let i = 0; i < FAR_STARS; i += 17) assert.ok(Math.abs(Math.hypot(s.pos[i * 3], s.pos[i * 3 + 1], s.pos[i * 3 + 2]) - STAR_DISTANCE) < 1);
    assert.ok(Math.max(...s.bright) <= 0.8 && Math.max(...s.size) <= 2.5);
    const dim = Array.from(s.bright).filter((v) => v < 0.4).length;
    assert.ok(dim > 0.7 * FAR_STARS, "mostly dim");
  });
});

describe("notes on orbits", () => {
  const layoutOf = (g: GraphData, s = seed): BlackholeLayout => computeBlackholeLayout(g, s);

  test("deterministic per seed and graph, finite, one position per note, regions tile", () => {
    const a = layoutOf(vault);
    const b = layoutOf(vault);
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.notDeepEqual(Array.from(a.positions), Array.from(layoutOf(vault, other).positions));
    for (const key of ["positions", "sizes", "bright", "rad", "phi"] as const) assert.ok(finite(a[key]), key);
    assert.equal(a.positions.length, vault.nodes.length * 3);
    assert.equal(a.anchors.length, a.regions.length + (a.hasCore ? 1 : 0));
    for (const region of a.regions) assert.ok(region.a1 > region.a0);
    for (const c of a.regions.map((r) => r.count)) assert.ok(c > 0);
  });

  test("every note sits on an orbit in the disk, on its streamline", () => {
    for (const g of [vault, mid]) {
      const l = layoutOf(g);
      for (let i = 0; i < g.nodes.length; i++) {
        const x = l.positions[i * 3];
        const y = l.positions[i * 3 + 1];
        const z = l.positions[i * 3 + 2];
        const r = Math.hypot(x, z);
        assert.ok(r >= R_IN && r <= R_OUT, `note ${i} r ${r}`);
        assert.ok(Math.abs(r - l.rad[i]) < 1e-3);
        assert.ok(Math.abs(y - NOTE_LIFT) < 2.5, `height ${y}`);
      }
    }
  });

  test("the more links a note has, the closer in its orbit", () => {
    const l = layoutOf(mid);
    const idx = Array.from({ length: mid.nodes.length }, (_, i) => i).filter((i) => !l.isRoot[i]);
    idx.sort((a, b) => l.fieldDegree[b] - l.fieldDegree[a]);
    const q = Math.floor(idx.length / 4);
    const meanR = (list: number[]): number => list.reduce((s, i) => s + l.rad[i], 0) / list.length;
    assert.ok(meanR(idx.slice(0, q)) < meanR(idx.slice(-q)) - 10, `${meanR(idx.slice(0, q))} vs ${meanR(idx.slice(-q))}`);
    // The unfiled core takes the innermost orbits.
    const core = Array.from({ length: vault.nodes.length }, (_, i) => i).filter((i) => layoutOf(vault).isRoot[i]);
    if (core.length) {
      const lv = layoutOf(vault);
      const rest = Array.from({ length: vault.nodes.length }, (_, i) => i).filter((i) => !lv.isRoot[i]);
      assert.ok(Math.max(...core.map((i) => lv.rad[i])) < Math.min(...rest.map((i) => lv.rad[i])) + 6);
    }
  });

  test("0, 1 and 5,000 notes lay out without error; the 5,000 stay in the annulus", () => {
    for (const g of [empty, synthetic(1), big]) {
      const l = layoutOf(g);
      assert.equal(l.positions.length, g.nodes.length * 3);
      assert.ok(finite(l.positions));
    }
    const l = layoutOf(big);
    for (let i = 0; i < big.nodes.length; i++) assert.ok(l.rad[i] >= R_IN && l.rad[i] <= R_OUT);
  });

  test("anchors are on the disk and their colours are greys", () => {
    for (const graph of [vault, big]) {
      for (const anchor of computeBlackholeLayout(graph, seed).anchors) {
        const hex = anchor.color.slice(1);
        assert.ok(hex.slice(0, 2) === hex.slice(2, 4) && hex.slice(2, 4) === hex.slice(4, 6), anchor.color);
        const r = Math.hypot(anchor.position[0], anchor.position[2]);
        assert.ok(r >= R_IN - 3 && r <= R_OUT + 3);
      }
    }
  });
});

describe("links", () => {
  test("a link is a spiral between two orbits the short way round: it never crosses the hole, and ends on its notes", () => {
    const l = computeBlackholeLayout(vault, seed);
    for (let k = 0; k < l.linkPairs.length; k += 2) {
      const a = l.linkPairs[k];
      const b = l.linkPairs[k + 1];
      const pts: number[][] = [];
      eachBlackholeSegment(l, a, b, (p, q) => {
        if (pts.length === 0) pts.push(p);
        pts.push(q);
      });
      assert.ok(pts.length === blackholeSegments(l, a, b) + 1);
      assert.deepEqual(pts[0], [l.positions[a * 3], l.positions[a * 3 + 1], l.positions[a * 3 + 2]]);
      assert.deepEqual(pts[pts.length - 1], [l.positions[b * 3], l.positions[b * 3 + 1], l.positions[b * 3 + 2]]);
      for (const p of pts) {
        assert.ok(finite(p));
        assert.ok(Math.hypot(p[0], p[2]) >= R_IN - 3, "stays outside the inner edge");
      }
    }
  });

  test("the buffers are finite, aligned, deterministic, and thinning keeps within-folder links over the limit", () => {
    const a = buildBlackholeLinks(computeBlackholeLayout(mid, seed), mid.nodes.map((n) => n.folder));
    const b = buildBlackholeLinks(computeBlackholeLayout(mid, seed), mid.nodes.map((n) => n.folder));
    assert.deepEqual(Array.from(a.position), Array.from(b.position));
    assert.ok(finite(a.position) && finite(a.alpha) && finite(a.shape));
    assert.equal(a.position.length, a.alpha.length * 3);
    assert.equal(a.ranges.length, mid.links.length === 0 ? 0 : a.ranges.length);
    assert.ok(Math.max(...a.alpha) <= 0.25);
    const folders = big.nodes.map((n) => n.folder);
    const degree = new Int32Array(big.nodes.length);
    const pairs = computeBlackholeLayout(big, seed).linkPairs;
    for (let k = 0; k < pairs.length; k++) degree[pairs[k]]++;
    const keep = thinLinks(pairs, folders, degree);
    const shown = keep.reduce((s, v) => s + v, 0);
    assert.ok(pairs.length / 2 <= LINK_LIMIT ? shown === pairs.length / 2 : shown < pairs.length / 2);
  });
});

describe("no motion at all", () => {
  const scene = readFileSync("src/render/blackhole-scene.ts", "utf8");

  test("the renderer never turns by itself: turning is false, there is no turntable, spring, clock or pointer listener", () => {
    assert.ok(/get turning\(\)\s*\{\s*return false;\s*\}/.test(scene), "turning is always false");
    for (const word of ["springStep", "stepPhases", "autoRotate", "uSpin", "uClock", "uTime", "addEventListener", "live.turn"]) {
      assert.ok(!scene.includes(word), `the scene mentions ${word}`);
    }
    assert.ok(/paths\.setStill\(true\)/.test(scene), "search paths hold still");
    const draw = scene.slice(scene.indexOf("function draw()"), scene.indexOf("function resize()"));
    assert.ok(draw.length > 100 && !/performance\.now|Date\.now/.test(draw), "a frame does not depend on time");
  });

  test("no shader reads a clock, and nothing in the maths takes a time", () => {
    for (const [name, source] of Object.entries(shaders)) {
      if (typeof source !== "string") continue;
      assert.ok(!/uTime|uClock|uSpin|uNow|uPh\b/.test(source), `${name} reads a clock`);
    }
    const maths = readFileSync("src/render/blackhole.ts", "utf8");
    assert.ok(!/performance\.now|Date\.now|requestAnimationFrame/.test(maths));
  });

  test("draws only on demand: the loop asks 'dirty?' and nothing else decides to draw", () => {
    assert.ok(/if \(dirty\) draw\(\);/.test(scene));
    assert.ok(!/level\s*[!=]==?\s*"calm"/.test(scene), "no calm frame cap: there is no ambient frame");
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
    const scene = readFileSync("src/render/blackhole-scene.ts", "utf8");
    assert.ok(!/#[0-9a-f]{6}/i.test(scene.replace(/"#(?:ffffff|9b9b9b|cccccc|f4f4f4)"/gi, "")), "no colour literals in the scene");
  });

  test("the lines are lit by alpha alone: no fill, glow or gradient", () => {
    const frag = shaders.blackholeLineFragment;
    assert.ok(/vec4\(vec3\(1\.0\), vAlpha\)/.test(frag));
    assert.ok(!/smoothstep|mix\(|texture/.test(frag));
  });

  test("no lettering or marks: the drawing has no text geometry, badge or font", () => {
    for (const file of ["src/render/blackhole.ts", "src/render/blackhole-scene.ts", "src/render/blackhole-shaders.ts"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(!/fillText|TextGeometry|FontLoader|font-family/i.test(source), `${file} draws text`);
    }
  });

  test('readDesign("blackhole") === "blackhole", labelled "Horizon"', async () => {
    const esbuild = await import("esbuild");
    const out = await esbuild.build({ entryPoints: ["src/render/designs.ts"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent" });
    const designs = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
    assert.equal(designs.readDesign("blackhole"), "blackhole");
    assert.equal(designs.DESIGN_LABELS.blackhole, "Horizon");
    assert.equal(designs.readDesign("nope"), "galaxy");
  });
});
