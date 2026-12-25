// The Neural renderer: the Brain with its nervous system showing through. The same field, layout,
// camera, spin, picking and callouts as the Brain (brain-scene.ts draws it, with this variant on
// top). What changes:
// - the cortex cloud is a faint glass shell, a third of the Brain's brightness;
// - fibre tracts inside it, a few thousand fine curves in one draw call (neural.ts);
// - notes are neurons: a round soma a little under the surface, with forked dendrites;
// - links are axons that dive in, run along a bundle and rise to the other note;
// - firing: tiny pulses, short bright pieces of line, travel slowly along the axons.
// White and grey on black only; no glow sprites, no bloom.
import * as THREE from "three";
import { brainRenderer, type BrainVariant, type VariantHost, type VariantLayer } from "./brain-scene";
import { brainNoteFragment } from "./brain-shaders";
import type { CreateRenderer, MotionLevel } from "./contract";
import type { LinkBuffers } from "./links";
import { buildAxons, buildDendrites, buildTracts, eachAxonSegment, sinkNotes } from "./neural";
import { neuralDendriteVertex, neuralLineFragment, neuralLineVertex, ROUND, SQUARE } from "./neural-shaders";
import type { BrainLayout } from "./brain";
import type { GraphData } from "../graph-data";

const SHELL = 0.35; // the cortex at this share of the Brain's brightness
const PULSES = { full: 40, calm: 12, off: 0 } as const; // at most this many at once
const SPAWN = { full: 4.5, calm: 1.2, off: 0 } as const; // new ambient pulses a second
const SPEED = 0.16; // brain lengths a second: slow
const TRAIL = 0.035; // a pulse's length, brain lengths
const TRAIL_SEGMENTS = 4;
const PULSE_ALPHA = 0.85;

/** Line material for hairlines: additive, no depth, alpha per vertex. */
function lineMaterial(uniforms: Record<string, THREE.IUniform>, vertexShader = neuralLineVertex): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: neuralLineFragment,
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

interface Pulse {
  link: number;
  forward: boolean;
  /** World units travelled from its start. */
  s: number;
  ambient: boolean;
}

interface Track {
  points: Float32Array;
  /** Cumulative length at each point, world units. */
  lengths: Float32Array;
}

function attach(host: VariantHost): VariantLayer {
  const { model, cortexGroup, shared, reducedMotion } = host;

  // Tracts: model units, in the cortex's group.
  const tractMaterial = lineMaterial({ uFade: { value: 1 }, uFar: { value: 0.32 }, ...shared });
  const tracts = new THREE.LineSegments(new THREE.BufferGeometry(), tractMaterial);
  tracts.renderOrder = -6.5;
  tracts.frustumCulled = false;
  cortexGroup.add(tracts);
  let tractSeed = -1;
  let tractMs = 0;

  // Dendrites: world units, with the notes.
  const dendriteMaterial = lineMaterial({ uFade: { value: 1 }, uHover: { value: -1 }, ...shared }, neuralDendriteVertex);
  const dendrites = new THREE.LineSegments(new THREE.BufferGeometry(), dendriteMaterial);
  dendrites.renderOrder = -5.5;
  dendrites.frustumCulled = false;
  model.add(dendrites);
  let restAlpha: Float32Array = new Float32Array(0);
  let noteOf: Float32Array = new Float32Array(0);
  let narrowedBefore = false;
  let dendriteMs = 0;

  // Pulses: a few short pieces of line, rewritten every frame they move.
  const pulseCap = PULSES.full;
  const pulseVertices = pulseCap * TRAIL_SEGMENTS * 2;
  const pulseGeometry = new THREE.BufferGeometry();
  const pulsePosition = new THREE.BufferAttribute(new Float32Array(pulseVertices * 3), 3);
  const pulseAlpha = new THREE.BufferAttribute(new Float32Array(pulseVertices), 1);
  pulsePosition.setUsage(THREE.DynamicDrawUsage);
  pulseAlpha.setUsage(THREE.DynamicDrawUsage);
  pulseGeometry.setAttribute("position", pulsePosition);
  pulseGeometry.setAttribute("aAlpha", pulseAlpha);
  pulseGeometry.setDrawRange(0, 0);
  const pulseMaterial = lineMaterial({ uFade: { value: 1 }, uFar: { value: 0.4 }, ...shared });
  const pulseLines = new THREE.LineSegments(pulseGeometry, pulseMaterial);
  pulseLines.renderOrder = -4;
  pulseLines.frustumCulled = false;
  model.add(pulseLines);

  let layout: BrainLayout | null = null;
  let links: LinkBuffers | null = null;
  let pairs: Int32Array = new Int32Array(0);
  let linksOf: number[][] = [];
  let tracks = new Map<number, Track>();
  let pulses: Pulse[] = [];
  let visible: (i: number) => boolean = () => true;
  let last = -1;
  let spawnDebt = 0;
  let rnd = Math.random;
  let level: MotionLevel = host.level();

  const still = (): boolean => reducedMotion || level === "off";
  const cap = (): number => (still() ? 0 : PULSES[level]);

  /** The link's axon as a polyline (from the link buffer), with its lengths. */
  function track(k: number): Track | null {
    const hit = tracks.get(k);
    if (hit) return hit;
    if (!links) return null;
    const range = links.ranges[k];
    if (!range || range.count < 2) return null;
    const m = range.count / 2 + 1;
    const points = new Float32Array(m * 3);
    const lengths = new Float32Array(m);
    const P = links.position;
    points.set(P.subarray(range.start * 3, range.start * 3 + 3), 0);
    for (let j = 1; j < m; j++) {
      const v = range.start + (j - 1) * 2 + 1;
      points.set(P.subarray(v * 3, v * 3 + 3), j * 3);
      lengths[j] = lengths[j - 1] + Math.hypot(points[j * 3] - points[j * 3 - 3], points[j * 3 + 1] - points[j * 3 - 2], points[j * 3 + 2] - points[j * 3 - 1]);
    }
    const result = { points, lengths };
    tracks.set(k, result);
    return result;
  }

  /** The point at distance s along a track (clamped), into out at offset. */
  function along(t: Track, s: number, out: Float32Array, at: number): void {
    const { points, lengths } = t;
    const total = lengths[lengths.length - 1];
    const d = Math.min(total, Math.max(0, s));
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < d) i++;
    const u = (d - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
    for (let c = 0; c < 3; c++) out[at + c] = points[(i - 1) * 3 + c] + (points[i * 3 + c] - points[(i - 1) * 3 + c]) * u;
  }

  function spawn(link: number, forward: boolean, ambient: boolean): void {
    const limit = cap();
    if (limit === 0) return;
    if (pulses.length >= limit) {
      if (ambient) return;
      // A hover's pulse makes room: the oldest ambient one goes first.
      const old = pulses.findIndex((p) => p.ambient);
      pulses.splice(old >= 0 ? old : 0, 1);
    }
    pulses.push({ link, forward, s: 0, ambient });
  }

  function write(): void {
    const P = pulsePosition.array as Float32Array;
    const A = pulseAlpha.array as Float32Array;
    const L = layout?.length ?? 1;
    const piece = (TRAIL * L) / TRAIL_SEGMENTS;
    let v = 0;
    for (const p of pulses) {
      const t = track(p.link);
      if (!t) continue;
      const total = t.lengths[t.lengths.length - 1];
      for (let j = 0; j < TRAIL_SEGMENTS; j++) {
        const head = p.s - j * piece;
        const tail = head - piece;
        const sh = p.forward ? head : total - head;
        const st = p.forward ? tail : total - tail;
        along(t, sh, P, v * 3);
        A[v++] = head > total || head < 0 ? 0 : PULSE_ALPHA * (1 - j / TRAIL_SEGMENTS);
        along(t, st, P, v * 3);
        A[v++] = tail > total || tail < 0 ? 0 : PULSE_ALPHA * (1 - (j + 1) / TRAIL_SEGMENTS);
      }
    }
    pulseGeometry.setDrawRange(0, v);
    pulsePosition.needsUpdate = true;
    pulseAlpha.needsUpdate = true;
  }

  return {
    get active() {
      return !still() && pairs.length > 0;
    },
    setData(next, graph: GraphData, buffers, seed) {
      layout = next;
      links = buffers;
      pairs = next.linkPairs;
      tracks = new Map();
      pulses = [];
      rnd = (() => {
        let a = (seed ^ 0x2545f491) >>> 0;
        return () => {
          a = (a + 0x6d2b79f5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      })();
      linksOf = graph.nodes.map(() => []);
      for (let k = 0; k < pairs.length / 2; k++) {
        linksOf[pairs[k * 2]].push(k);
        linksOf[pairs[k * 2 + 1]].push(k);
      }
      const built = buildDendrites(next, graph.nodes.map((n) => n.id), next.fieldDegree, seed);
      dendriteMs = built.ms;
      restAlpha = built.alpha;
      noteOf = built.note;
      narrowedBefore = false;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(built.positions, 3));
      geometry.setAttribute("aAlpha", new THREE.BufferAttribute(new Float32Array(built.alpha), 1));
      geometry.setAttribute("aNote", new THREE.BufferAttribute(built.note, 1));
      geometry.setAttribute("aNormal", new THREE.BufferAttribute(built.normals, 3));
      dendrites.geometry.dispose();
      dendrites.geometry = geometry;
      write();
    },
    build(next, seed) {
      if (tractSeed === seed) return;
      const t = buildTracts(next.field, seed);
      tractMs = t.ms;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(t.positions, 3));
      geometry.setAttribute("aAlpha", new THREE.BufferAttribute(t.alpha, 1));
      geometry.setIndex(new THREE.BufferAttribute(t.index, 1));
      tracts.geometry.dispose();
      tracts.geometry = geometry;
      tractSeed = seed;
    },
    paint(hover, isVisible, weight, narrowed) {
      visible = isVisible;
      dendriteMaterial.uniforms.uHover.value = hover ?? -1;
      dendriteMaterial.uniforms.uFade.value = hover === undefined ? 1 : 0.35;
      tractMaterial.uniforms.uFade.value = hover === undefined ? 1 : 0.6;
      // Filtered or focused: the dendrites of the notes left out go quiet with them.
      const alpha = dendrites.geometry.getAttribute("aAlpha") as THREE.BufferAttribute | undefined;
      if (alpha && (narrowed || narrowedBefore)) {
        const A = alpha.array as Float32Array;
        for (let v = 0; v < A.length; v++) {
          const i = noteOf[v];
          A[v] = narrowed ? restAlpha[v] * (isVisible(i) ? weight(i) : 0.1) : restAlpha[v];
        }
        alpha.needsUpdate = true;
      }
      narrowedBefore = narrowed;
      if (narrowed) pulses = pulses.filter((p) => isVisible(pairs[p.link * 2]) && isVisible(pairs[p.link * 2 + 1]));
    },
    fire(i) {
      for (const k of linksOf[i] ?? []) {
        if (visible(pairs[k * 2]) && visible(pairs[k * 2 + 1])) spawn(k, pairs[k * 2] === i, false);
      }
    },
    setMotion(next) {
      level = next;
      if (still()) {
        pulses = [];
        write();
      }
    },
    update(now) {
      const dt = last < 0 ? 16 : Math.min(100, Math.max(0, now - last));
      last = now;
      if (still() || !layout) {
        if (pulses.length) pulses = [];
        pulseGeometry.setDrawRange(0, 0);
        return;
      }
      const count = pairs.length / 2;
      const limit = cap();
      spawnDebt = Math.min(limit, spawnDebt + (SPAWN[level] * dt) / 1000);
      for (let tries = 0; spawnDebt >= 1 && count > 0 && tries < 8; tries++) {
        const k = Math.floor(rnd() * count);
        if (!visible(pairs[k * 2]) || !visible(pairs[k * 2 + 1])) continue;
        spawn(k, rnd() < 0.5, true);
        spawnDebt -= 1;
      }
      const step = (SPEED * layout.length * dt) / 1000;
      const tail = TRAIL * layout.length;
      pulses = pulses.filter((p) => {
        p.s += step;
        const t = track(p.link);
        return t !== null && p.s - tail < t.lengths[t.lengths.length - 1];
      });
      write();
    },
    show(layers) {
      tracts.visible = layers.tracts !== false;
      dendrites.visible = layers.dendrites !== false;
    },
    debug: () => ({
      tracts: tractSeed < 0 ? 0 : (tracts.geometry.index?.count ?? 0) / 2,
      tractMs,
      dendrites: (dendrites.geometry.getAttribute("position")?.count ?? 0) / 2,
      dendriteMs,
      pulses: pulses.length,
    }),
    dispose() {
      cortexGroup.remove(tracts);
      model.remove(dendrites, pulseLines);
      tracts.geometry.dispose();
      dendrites.geometry.dispose();
      pulseGeometry.dispose();
      tractMaterial.dispose();
      dendriteMaterial.dispose();
      pulseMaterial.dispose();
    },
  };
}

const neural: BrainVariant = {
  className: "ng-neural",
  shell: SHELL,
  // The Brain's square notes, made round: somata.
  noteFragment: brainNoteFragment.includes(SQUARE) ? brainNoteFragment.replace(SQUARE, ROUND) : brainNoteFragment,
  highlight: 0.9,
  prepare: (layout) => sinkNotes(layout),
  links: buildAxons,
  segment: eachAxonSegment,
  attach,
};

export const createNeuralRenderer: CreateRenderer = brainRenderer(neural);
