// Search paths and routes on the brain: white hairlines along the links, with small pulses of
// light running out from the first note. White only.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { eachBrainSegment, type BrainLayout } from "./brain";
import { sparkFragment, sparkVertex } from "./shaders";

const SAMPLES = 20; // segments per link
const PERIOD = 2.2; // seconds for a pulse to run one path
const TRAIL = 9;
const FADE = 0.22; // seconds for new paths to appear

export interface BrainPaths {
  readonly group: THREE.Group;
  readonly active: boolean;
  set(layout: BrainLayout, paths: number[][]): void;
  /** Move the pulses and the fade-in to time t (seconds). */
  update(t: number): void;
  resize(width: number, height: number): void;
  /** Still: no travelling pulses and no fade-in (motion off). */
  setStill(still: boolean): void;
  dispose(): void;
}

/** Draws the line from note a to note b as segments (eachBrainSegment, or a variant's own curves). */
export type SegmentFn = (layout: BrainLayout, a: number, b: number, emit: (p: number[], q: number[]) => void, segments?: number) => void;

export function createBrainPaths(dpr: { value: number }, segment: SegmentFn = eachBrainSegment): BrainPaths {
  const group = new THREE.Group();
  const line = (linewidth: number, opacity: number): { material: LineMaterial; opacity: number } => ({
    material: new LineMaterial({
      linewidth,
      color: 0xffffff,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
    opacity,
  });
  const lines = [line(3.2, 0.07), line(1.1, 0.62)];
  const sparkMaterial = new THREE.ShaderMaterial({
    vertexShader: sparkVertex,
    fragmentShader: sparkFragment,
    uniforms: { uDpr: dpr, uColor: { value: new THREE.Vector3(1, 1, 1) } },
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
    set(layout, paths) {
      const wasActive = group.children.length > 0;
      clear();
      if (paths.length === 0) return;
      born = wasActive || still ? -1 : performance.now() / 1000;
      const segments: number[] = [];
      const done = new Set<string>();
      for (const path of paths) {
        if (path.length === 0) continue;
        const points: number[][] = [];
        if (path.length === 1) {
          const p = Array.from(layout.positions.subarray(path[0] * 3, path[0] * 3 + 3));
          points.push(p, p);
        }
        for (let j = 1; j < path.length; j++) {
          const [a, b] = [path[j - 1], path[j]];
          const fresh = !done.has(`${a},${b}`);
          done.add(`${a},${b}`);
          done.add(`${b},${a}`);
          segment(
            layout,
            a,
            b,
            (p, q) => {
              if (points.length === 0) points.push(p);
              points.push(q);
              if (fresh) segments.push(...p, ...q);
            },
            SAMPLES,
          );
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
      const moving = routes.filter((route) => route.lengths[route.lengths.length - 1] > 0);
      if (moving.length === 0) return;
      routes = moving;
      const count = routes.length * TRAIL;
      const size = new Float32Array(count);
      const alpha = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const tail = (i % TRAIL) / TRAIL;
        size[i] = 10 * (1 - 0.6 * tail);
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
