import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `export { FreeOrbit } from "./src/ui/orbit"; export { PerspectiveCamera } from "three";`,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { FreeOrbit, PerspectiveCamera } = (await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
)) as typeof import("../src/ui/orbit.ts") & typeof THREE;

const DEG = Math.PI / 180;

function setup(): { camera: THREE.PerspectiveCamera; controls: InstanceType<typeof FreeOrbit> } {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 100, 260);
  return { camera, controls: new FreeOrbit(camera, null) };
}

describe("free orbit", () => {
  for (const [name, way] of [["up", 1], ["down", -1]] as const) {
    test(`a full turn ${name}, over both poles, ends where it began`, () => {
      const { camera, controls } = setup();
      const start = camera.position.clone();
      const distance = start.length();
      let last = camera.quaternion.clone();
      let flipped = 0;
      for (let i = 0; i < 72; i++) {
        controls.rotateUp(5 * DEG * way);
        const step = camera.quaternion.angleTo(last) / DEG;
        assert.ok(Math.abs(step - 5) < 0.1, `step ${i} turned ${step} degrees`);
        assert.ok(Math.abs(camera.position.length() - distance) < 1e-6);
        if (camera.up.y < 0) flipped++;
        last = camera.quaternion.clone();
      }
      assert.ok(flipped > 30 && flipped < 42, `upside down for ${flipped} of 72 steps`);
      assert.ok(camera.position.distanceTo(start) < 0.01);
      assert.equal(camera.up.y, 1);
    });
  }

  test("a full turn sideways ends where it began", () => {
    const { camera, controls } = setup();
    const start = camera.position.clone();
    for (let i = 0; i < 72; i++) controls.rotateLeft(5 * DEG);
    assert.ok(camera.position.distanceTo(start) < 0.01);
  });

  test("the model follows the pointer sideways, upright and upside down", () => {
    const { camera, controls } = setup();
    // Where the side of the model nearest to the viewer goes on screen, for a drag to the right.
    const moved = (): number => {
      camera.updateMatrixWorld();
      const near = camera.position.clone().setLength(20);
      const before = near.clone().project(camera).x;
      controls.rotateLeft(5 * DEG);
      camera.updateMatrixWorld();
      return near.project(camera).x - before;
    };
    const upright = moved();
    for (let i = 0; i < 24; i++) controls.rotateUp(5 * DEG);
    assert.equal(camera.up.y, -1);
    assert.equal(Math.sign(moved()), Math.sign(upright));
  });
});
