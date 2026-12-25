import * as THREE from "three";
import type { CameraView } from "../render/contract";

const DURATION = 1100;
const MAX_STEP = 64; // a stalled frame must not skip the whole move

/** A camera's place around its target. phi runs on past the poles: outside 0 to 180 degrees the camera is upside down. */
export interface Orbit {
  radius: number;
  phi: number;
  theta: number;
}

const POLE = 1e-5; // exactly over a pole the direction round it would be lost
const spherical = new THREE.Spherical();
const offset = new THREE.Vector3();

export function orbitOf(position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3): Orbit {
  const { radius, phi, theta } = spherical.setFromVector3(offset.subVectors(position, target));
  return up.y < 0 ? { radius, phi: -phi, theta: theta + Math.PI } : { radius, phi, theta };
}

/** Puts the camera at `at`, and turns its up vector over past a pole. */
export function placeOrbit(position: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3, at: Orbit): void {
  const phi = turn(0, at.phi); // -180 to 180 degrees
  const over = phi < 0;
  const polar = Math.min(Math.PI - POLE, Math.max(POLE, Math.abs(phi)));
  spherical.set(at.radius, polar, over ? at.theta + Math.PI : at.theta);
  position.setFromSpherical(spherical).add(target);
  up.set(0, over ? -1 : 1, 0);
}

/** The angle from a to b, the short way round. */
const turn = (a: number, b: number): number => THREE.MathUtils.euclideanModulo(b - a + Math.PI, 2 * Math.PI) - Math.PI;

/**
 * Eases a camera position and orbit target to a new view. Driven by the caller's tick. The camera
 * orbits the target on the way (direction and distance ease separately): a straight line to the far
 * side of a solid design would go through it.
 */
export class Glide {
  private readonly from = new THREE.Vector3();
  private readonly to = { position: new THREE.Vector3(), target: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  private a: Orbit = { radius: 1, phi: 0, theta: 0 };
  private b: Orbit = { radius: 1, phi: 0, theta: 0 };
  private elapsed = 0;
  running = false;

  constructor(
    private readonly position: THREE.Vector3,
    private readonly target: THREE.Vector3,
    private readonly up = new THREE.Vector3(0, 1, 0),
  ) {}

  /** `over`: the view is upside down. */
  start(view: CameraView, over = false): void {
    this.from.copy(this.target);
    this.to.position.fromArray(view.position);
    this.to.target.fromArray(view.target);
    this.to.up.set(0, over ? -1 : 1, 0);
    this.a = orbitOf(this.position, this.target, this.up);
    this.b = orbitOf(this.to.position, this.to.target, this.to.up);
    this.elapsed = 0;
    this.running = true;
  }

  cancel(): void {
    this.running = false;
  }

  /** Land a running move at once. */
  finish(): void {
    if (!this.running) return;
    this.position.copy(this.to.position);
    this.target.copy(this.to.target);
    this.up.copy(this.to.up);
    this.running = false;
  }

  tick(dtMs: number): void {
    if (!this.running) return;
    this.elapsed += Math.min(dtMs, MAX_STEP);
    const t = Math.min(1, this.elapsed / DURATION);
    const k = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    if (t === 1) {
      this.finish();
      return;
    }
    const { a, b } = this;
    this.target.lerpVectors(this.from, this.to.target, k);
    placeOrbit(this.position, this.target, this.up, {
      radius: a.radius + (b.radius - a.radius) * k,
      phi: a.phi + turn(a.phi, b.phi) * k,
      theta: a.theta + turn(a.theta, b.theta) * k,
    });
  }
}
