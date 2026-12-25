// Live effects: the rare asteroid, falling stars for new notes and their one-off ring.
// Two pooled objects (streaks, rings), so at most two extra draw calls; neither is drawn when idle.
import * as THREE from "three";
import type { MotionLevel } from "./contract";
import { ringFragment, ringVertex, streakFragment, streakVertex } from "./shaders";

export const FALL = 1.2; // seconds a new note takes to fall into place
export const PULSE = 0.6; // seconds of the ring after landing
export const MAX_ARRIVALS = 50;
const SLOTS = MAX_ARRIVALS + 1; // slot 0 is the asteroid
const TAIL = 0.22; // the falling star's tail is where it was this fraction of the fall ago

export interface Arrival {
  id: string;
  /** Effect-clock seconds at which the fall begins. */
  start: number;
}

export interface Effects {
  readonly group: THREE.Group;
  /** An asteroid is in flight. */
  readonly flying: boolean;
  /** Drop the asteroid and schedule the next one for this level. */
  reset(now: number, level: MotionLevel): void;
  /**
   * Move everything to effect time `now` (seconds). `at` is a note's world position, or null.
   * The camera's matrices must be up to date.
   */
  update(
    now: number,
    level: MotionLevel,
    camera: THREE.PerspectiveCamera,
    arrivals: readonly Arrival[],
    at: (id: string) => THREE.Vector3 | null,
    radius: number,
  ): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const easeOut = (x: number): number => 1 - (1 - x) ** 3;

export function createEffects(dpr: { value: number }): Effects {
  const group = new THREE.Group();
  const size = new THREE.Vector2(1, 1);
  const material = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  const dynamic = (count: number, itemSize: number): THREE.BufferAttribute =>
    new THREE.BufferAttribute(new Float32Array(count * itemSize), itemSize).setUsage(THREE.DynamicDrawUsage);

  // Streaks: one quad each, in CSS px. Vertices 0,1 are the head, 2,3 the tail.
  const streakGeometry = new THREE.BufferGeometry();
  const corner = dynamic(SLOTS * 4, 3);
  const glow = dynamic(SLOTS * 4, 1);
  streakGeometry.setAttribute("position", corner);
  streakGeometry.setAttribute("aAlpha", glow);
  const index: number[] = [];
  for (let i = 0; i < SLOTS; i++) index.push(...[0, 1, 2, 1, 3, 2].map((k) => i * 4 + k));
  streakGeometry.setIndex(index);
  const streakMaterial = material(streakVertex, streakFragment, { uSize: { value: size } });
  const streaks = new THREE.Mesh(streakGeometry, streakMaterial);

  const ringGeometry = new THREE.BufferGeometry();
  const centre = dynamic(MAX_ARRIVALS, 3);
  const age = dynamic(MAX_ARRIVALS, 1);
  ringGeometry.setAttribute("position", centre);
  ringGeometry.setAttribute("aAge", age);
  const ringMaterial = material(ringVertex, ringFragment, { uDpr: dpr });
  const rings = new THREE.Points(ringGeometry, ringMaterial);

  for (const [object, order] of [[streaks, 3], [rings, 2]] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
    object.visible = false;
    group.add(object);
  }

  // The asteroid: start and end in fractions of the canvas, so a resize does not strand it.
  let rock: { born: number; life: number; x: number; y: number; dx: number; dy: number; tail: number; alpha: number } | null = null;
  let next = Infinity;

  const gap = (level: MotionLevel): number =>
    level === "full" ? 8 + Math.random() * 17 : level === "calm" ? 40 + Math.random() * 50 : Infinity;

  function quad(n: number, hx: number, hy: number, tx: number, ty: number, width: number, alpha: number): void {
    const length = Math.hypot(hx - tx, hy - ty) || 1;
    const nx = (-(hy - ty) / length) * width * 0.5;
    const ny = ((hx - tx) / length) * width * 0.5;
    const v = n * 4;
    corner.setXY(v, hx + nx, hy + ny);
    corner.setXY(v + 1, hx - nx, hy - ny);
    corner.setXY(v + 2, tx + nx * 0.35, ty + ny * 0.35);
    corner.setXY(v + 3, tx - nx * 0.35, ty - ny * 0.35);
    glow.setX(v, alpha);
    glow.setX(v + 1, alpha);
    glow.setX(v + 2, 0);
    glow.setX(v + 3, 0);
  }

  const head = new THREE.Vector3();
  const tail = new THREE.Vector3();
  const from = new THREE.Vector3();

  return {
    group,
    get flying() {
      return rock !== null;
    },
    reset(now, level) {
      rock = null;
      next = now + gap(level);
    },
    update(now, level, camera, arrivals, at, radius) {
      let quads = 0;
      let pulses = 0;

      if (rock && now - rock.born >= rock.life) rock = null;
      if (!rock && level !== "off" && now >= next) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const slope = (12 + Math.random() * 26) * (Math.PI / 180);
        const travel = (0.18 + Math.random() * 0.16) * size.x;
        rock = {
          born: now,
          life: 0.6 + Math.random() * 0.6,
          x: 0.5 - side * (0.05 + Math.random() * 0.35),
          y: 0.08 + Math.random() * 0.45,
          dx: (side * travel * Math.cos(slope)) / size.x,
          dy: (travel * Math.sin(slope)) / size.y,
          tail: 70 + Math.random() * 70,
          alpha: 0.5 + Math.random() * 0.25,
        };
        next = now + gap(level);
      }
      if (rock) {
        const u = (now - rock.born) / rock.life; // constant speed
        const hx = (rock.x + rock.dx * u) * size.x;
        const hy = (rock.y + rock.dy * u) * size.y;
        const sx = rock.dx * size.x;
        const sy = rock.dy * size.y;
        const travelled = Math.hypot(sx, sy);
        const length = Math.min(rock.tail, travelled * u);
        const fade = Math.min(1, u / 0.15, (1 - u) / 0.35);
        quad(quads++, hx, hy, hx - (sx / travelled) * length, hy - (sy / travelled) * length, 1.7, rock.alpha * fade);
      }

      for (const arrival of arrivals) {
        const elapsed = now - arrival.start;
        if (elapsed < 0 || elapsed >= FALL + PULSE) continue;
        const end = at(arrival.id);
        if (!end) continue;
        if (elapsed >= FALL) {
          if (pulses >= MAX_ARRIVALS) continue;
          centre.setXYZ(pulses, end.x, end.y, end.z);
          age.setX(pulses++, (elapsed - FALL) / PULSE);
          continue;
        }
        if (quads >= SLOTS) continue;
        // From above and outside the disc, easing out into the note's place.
        const flat = Math.hypot(end.x, end.z) || 1;
        from.set(end.x + (end.x / flat) * 0.45 * radius, end.y + 0.55 * radius, end.z + (end.z / flat) * 0.45 * radius);
        const u = elapsed / FALL;
        head.lerpVectors(from, end, easeOut(u)).project(camera);
        tail.lerpVectors(from, end, easeOut(Math.max(0, u - TAIL))).project(camera);
        if (head.z > 1 || tail.z > 1) continue; // behind the camera
        const x = (v: THREE.Vector3): number => ((v.x + 1) / 2) * size.x;
        const y = (v: THREE.Vector3): number => ((1 - v.y) / 2) * size.y;
        quad(quads++, x(head), y(head), x(tail), y(tail), 2, 0.9 * Math.min(1, u / 0.12));
      }

      streaks.visible = quads > 0;
      streakGeometry.setDrawRange(0, quads * 6);
      if (quads) corner.needsUpdate = glow.needsUpdate = true;
      rings.visible = pulses > 0;
      ringGeometry.setDrawRange(0, pulses);
      if (pulses) centre.needsUpdate = age.needsUpdate = true;
    },
    resize(width, height) {
      size.set(width, height);
    },
    dispose() {
      streakGeometry.dispose();
      streakMaterial.dispose();
      ringGeometry.dispose();
      ringMaterial.dispose();
      group.clear();
    },
  };
}
