// Search paths: thin bright routes, with small eased pulses of light running out from the core.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { onDisc, ROOT_ORBIT, SPHERE, STRETCH, type Layout } from "./layout";
import { eachSegment, linkKind, LinkKind } from "./links";
import { sparkFragment, sparkVertex } from "./shaders";
import { hex } from "./theme";

const SAMPLES = 24; // segments per link
const PERIOD = 2.2; // seconds for a pulse to run one path
const TRAIL = 9;
const FADE = 0.22; // seconds for new paths to appear
const CLEAR = SPHERE * 1.3; // paths stay this far from the centre, in galaxy radii

/** Does the straight line from note a to note b pass too close to the core sphere? */
function crossesCore(layout: Layout, a: number, b: number): boolean {
  const P = layout.positions;
  const d = [0, 1, 2].map((c) => P[b * 3 + c] - P[a * 3 + c]);
  const along = -(d[0] * P[a * 3] + d[1] * P[a * 3 + 1] + d[2] * P[a * 3 + 2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2 || 1);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(...[0, 1, 2].map((c) => P[a * 3 + c] + d[c] * t)) < CLEAR * layout.radius;
}

/** The same two notes joined by an arc round the sphere: angle and radius interpolated. */
function arcRoundCore(layout: Layout, a: number, b: number, emit: (p: number[], q: number[]) => void): void {
  const P = layout.positions;
  const polar = (i: number): { r: number; angle: number; y: number } => ({
    r: Math.hypot(P[i * 3] / STRETCH, P[i * 3 + 2]),
    angle: Math.atan2(P[i * 3 + 2], P[i * 3] / STRETCH),
    y: P[i * 3 + 1],
  });
  const from = polar(a);
  const to = polar(b);
  const turn = Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle));
  let prev = Array.from(P.subarray(a * 3, a * 3 + 3));
  for (let i = 1; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const line = from.r + (to.r - from.r) * t;
    const r = line + Math.max(0, ROOT_ORBIT * layout.radius - line) * Math.sin(Math.PI * t);
    const next = onDisc(r, from.angle + turn * t, from.y + (to.y - from.y) * t);
    emit(prev, next);
    prev = next;
  }
}

export interface Paths {
  readonly group: THREE.Group;
  readonly active: boolean;
  set(layout: Layout, folders: string[], paths: number[][]): void;
  /** Move the pulses and the fade-in to time t (seconds). */
  update(t: number): void;
  resize(width: number, height: number): void;
  /** Still: no travelling pulses and no fade-in (motion off). */
  setStill(still: boolean): void;
  dispose(): void;
}

export function createPaths(dpr: { value: number }): Paths {
  const group = new THREE.Group();
  const line = (linewidth: number, opacity: number): { material: LineMaterial; opacity: number } => ({
    material: new LineMaterial({
      linewidth,
      color: 0xe0e0e0,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
    opacity,
  });
  const lines = [line(3.5, 0.09), line(1.1, 0.6)];
  const sparkMaterial = new THREE.ShaderMaterial({
    vertexShader: sparkVertex,
    fragmentShader: sparkFragment,
    uniforms: { uDpr: dpr, uColor: { value: new THREE.Vector3(...hex("#ffffff")) } },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  let routes: { points: number[][]; lengths: number[] }[] = [];
  let sparks: THREE.Points | null = null;
  let born = -1;
  let still = false;

  function clear(): void {
    for (const child of group.children) (child as THREE.Mesh).geometry.dispose();
    group.clear();
    sparks = null;
    routes = [];
  }

  function at(route: (typeof routes)[number], s: number): number[] {
    const { points, lengths } = route;
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < s) i++;
    const t = Math.min(1, Math.max(0, (s - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1)));
    return [0, 1, 2].map((c) => points[i - 1][c] + (points[i][c] - points[i - 1][c]) * t);
  }

  return {
    group,
    get active() {
      return group.children.length > 0;
    },
    set(layout, folders, paths) {
      const wasActive = group.children.length > 0;
      clear();
      if (paths.length === 0) return;
      born = wasActive || still ? -1 : performance.now() / 1000;
      const segments: number[] = [];
      const done = new Set<string>();
      for (const path of paths) {
        if (path.length === 0) continue;
        const points: number[][] = [];
        // Out of the core: a short lead from the sphere to the first root note.
        const first = path[0];
        if (layout.isRoot[first]) {
          const p = Array.from(layout.positions.subarray(first * 3, first * 3 + 3));
          const d = Math.hypot(p[0] / STRETCH, p[2]) || 1;
          const k = (CLEAR * layout.radius) / d;
          points.push([p[0] * k, 0, p[2] * k], p);
          if (!done.has(`core,${first}`)) segments.push(...points[0], ...p);
          done.add(`core,${first}`);
        }
        for (let j = 1; j < path.length; j++) {
          const [a, b] = [path[j - 1], path[j]];
          const fresh = !done.has(`${a},${b}`);
          done.add(`${a},${b}`);
          const emit = (p: number[], q: number[]): void => {
            if (points.length === 0) points.push(p);
            points.push(q);
            if (fresh) segments.push(...p, ...q);
          };
          const kind = linkKind(layout, folders, a, b);
          // Only the straight spokes can cross the core; orbit routes never come that close.
          if (kind === LinkKind.Root && crossesCore(layout, a, b)) arcRoundCore(layout, a, b, emit);
          else eachSegment(layout, kind, a, b, emit, SAMPLES);
        }
        if (points.length < 2) continue;
        const lengths = [0];
        for (let i = 1; i < points.length; i++) {
          const [p, q] = [points[i - 1], points[i]];
          lengths.push(lengths[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
        }
        routes.push({ points, lengths });
      }

      const add = (object: THREE.Object3D, order: number): void => {
        object.renderOrder = order;
        object.frustumCulled = false;
        group.add(object);
      };
      if (segments.length) {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(segments);
        lines.forEach(({ material }, i) => add(new LineSegments2(geometry, material), -2 + i * 0.1));
      }
      if (routes.length === 0) return;
      const count = routes.length * TRAIL;
      const size = new Float32Array(count);
      const alpha = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const tail = (i % TRAIL) / TRAIL;
        size[i] = 11 * (1 - 0.6 * tail);
        alpha[i] = 0.95 * (1 - tail) ** 1.7;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      geometry.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
      geometry.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));
      sparks = new THREE.Points(geometry, sparkMaterial);
      sparks.visible = !still;
      add(sparks, 1);
    },
    update(t) {
      const x = born < 0 ? 1 : Math.min(1, (t - born) / FADE);
      for (const { material, opacity } of lines) material.opacity = opacity * (1 - (1 - x) ** 3);
      if (!sparks || still) return;
      const position = sparks.geometry.getAttribute("position") as THREE.BufferAttribute;
      let v = 0;
      routes.forEach((route, r) => {
        const total = route.lengths[route.lengths.length - 1];
        const phase = (((t / PERIOD + r * 0.21) % 1) + 1) % 1;
        for (let j = 0; j < TRAIL; j++) {
          // Ease in and out along the whole route; the tail is the same curve a moment earlier.
          const u = Math.max(0, phase - j * 0.012);
          const eased = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
          position.array.set(at(route, eased * total), v++ * 3);
        }
      });
      position.needsUpdate = true;
    },
    resize(width, height) {
      for (const { material } of lines) material.resolution.set(width, height);
    },
    setStill(value) {
      still = value;
      if (sparks) sparks.visible = !value;
      if (value) born = -1;
    },
    dispose() {
      clear();
      for (const { material } of lines) material.dispose();
      sparkMaterial.dispose();
    },
  };
}
