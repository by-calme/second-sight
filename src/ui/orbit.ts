// Orbit controls without a stop at the poles: a model can be turned all the way round in every direction.
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { PerspectiveCamera } from "three";
import { orbitOf, placeOrbit } from "./glide";

/**
 * OrbitControls holds the camera's polar angle between straight above and straight below. Here the turn is applied
 * before its own update, on an angle that runs on past the pole: there the camera's up vector flips, so the picture
 * carries on turning. Zoom, pan and damping stay OrbitControls' own.
 */
export class FreeOrbit extends OrbitControls {
  private turnX = 0;
  private turnY = 0;

  /** OrbitControls calls these two for a drag, its keyboard steps and the idle turn. */
  _rotateLeft(angle: number): void {
    this.turnX -= angle;
  }
  _rotateUp(angle: number): void {
    this.turnY -= angle;
  }

  override update(dt: number | null = null): boolean {
    if (this.turnX || this.turnY) { // both undefined in the parent's constructor
      const camera = this.object as PerspectiveCamera;
      const part = this.enableDamping ? this.dampingFactor : 1;
      const at = orbitOf(camera.position, this.target, camera.up);
      // Upside down, left and right swap: this keeps the model moving with the pointer.
      at.theta += this.turnX * part * (camera.up.y < 0 ? -1 : 1);
      at.phi += this.turnY * part;
      placeOrbit(camera.position, this.target, camera.up, at);
      this.turnX = Math.abs(this.turnX) < 1e-6 ? 0 : this.turnX * (1 - part);
      this.turnY = Math.abs(this.turnY) < 1e-6 ? 0 : this.turnY * (1 - part);
    }
    return super.update(dt);
  }
}
