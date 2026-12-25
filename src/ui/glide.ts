import * as THREE from "three";
import type { CameraView } from "../render/contract";

const DURATION = 1100;
const MAX_STEP = 64; // a stalled frame must not skip the whole move

/** The angle from a to b, the short way round. */
const turn = (a: number, b: number): number => THREE.MathUtils.euclideanModulo(b - a + Math.PI, 2 * Math.PI) - Math.PI;

/**
 * Eases a camera position and orbit target to a new view. Driven by the caller's tick. The camera
 * orbits the target on the way (direction and distance ease separately): a straight line to the far
 * side of a solid design would go through it.
 */
export class Glide {
  private readonly from = { position: new THREE.Vector3(), target: new THREE.Vector3() };
  private readonly to = { position: new THREE.Vector3(), target: new THREE.Vector3() };
  private readonly a = new THREE.Spherical();
  private readonly b = new THREE.Spherical();
  private readonly at = new THREE.Spherical();
  private readonly offset = new THREE.Vector3();
  private elapsed = 0;
  running = false;

  constructor(
    private readonly position: THREE.Vector3,
    private readonly target: THREE.Vector3,
  ) {}

  start(view: CameraView): void {
    this.from.position.copy(this.position);
    this.from.target.copy(this.target);
    this.to.position.fromArray(view.position);
    this.to.target.fromArray(view.target);
    this.a.setFromVector3(this.offset.subVectors(this.from.position, this.from.target));
    this.b.setFromVector3(this.offset.subVectors(this.to.position, this.to.target));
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
    this.at.set(a.radius + (b.radius - a.radius) * k, a.phi + (b.phi - a.phi) * k, a.theta + turn(a.theta, b.theta) * k);
    this.target.lerpVectors(this.from.target, this.to.target, k);
    this.position.setFromSpherical(this.at).add(this.target);
  }
}
