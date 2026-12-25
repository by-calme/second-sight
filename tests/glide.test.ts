import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import { readFileSync } from "node:fs";

// glide.ts uses TypeScript that node cannot strip by itself.
const source = readFileSync(fileURLToPath(new URL("../src/ui/glide.ts", import.meta.url)), "utf8").replace('from "three"', `from "${import.meta.resolve("three")}"`);
const { code } = await transform(source, { loader: "ts" });
const { Glide } = (await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)) as typeof import("../src/ui/glide.ts");

function fly(from: number[], to: number[], target = [0, 0, 0]): THREE.Vector3[] {
  const position = new THREE.Vector3(...(from as [number, number, number]));
  const at = new THREE.Vector3();
  const glide = new Glide(position, at);
  glide.start({ position: to as [number, number, number], target: target as [number, number, number] });
  const path = [position.clone()];
  for (let i = 0; i < 200 && glide.running; i++) {
    glide.tick(16);
    path.push(position.clone());
  }
  assert.equal(glide.running, false, "it ends");
  assert.deepEqual(position.toArray(), to, "exactly on the new view");
  assert.deepEqual(at.toArray(), target);
  return path;
}

describe("camera glide", () => {
  test("to the far side it goes around the model, never through it", () => {
    for (const to of [[0, 20, -300], [-300, 0, 10], [5, -80, -290]]) {
      const path = fly([0, 20, 300], to);
      const nearest = Math.min(...path.map((p) => p.length()));
      assert.ok(nearest > 0.98 * Math.min(path[0].length(), path.at(-1)!.length()), `nearest ${nearest}`);
    }
  });

  test("it takes the short way round, without a jump", () => {
    const angle = (deg: number): number[] => [300 * Math.sin((deg * Math.PI) / 180), 0, 300 * Math.cos((deg * Math.PI) / 180)];
    const path = fly(angle(170), angle(-170));
    let length = 0;
    for (let i = 1; i < path.length; i++) {
      const step = path[i].distanceTo(path[i - 1]);
      length += step;
      assert.ok(step < 5, `step ${step}`);
    }
    assert.ok(length < 120, `length ${length}`);
  });

  test("a new target and distance: every point stays finite", () => {
    for (const p of fly([0, 300, 0], [10, 40, 60], [10, 5, -5])) assert.ok(p.toArray().every(Number.isFinite));
  });

  test("from upside down it turns back upright without a jump", () => {
    const position = new THREE.Vector3(0, 200, -200); // came over the top
    const up = new THREE.Vector3(0, -1, 0);
    const glide = new Glide(position, new THREE.Vector3(), up);
    const eye = new THREE.PerspectiveCamera();
    const look = (): THREE.Quaternion => {
      eye.up.copy(up);
      eye.position.copy(position);
      eye.lookAt(0, 0, 0);
      return eye.quaternion.clone();
    };
    glide.start({ position: [0, 100, 260], target: [0, 0, 0] });
    let last = look();
    while (glide.running) {
      glide.tick(16);
      const now = look();
      assert.ok(last.angleTo(now) < 0.12, `turned ${last.angleTo(now)}`);
      last = now;
    }
    assert.deepEqual(up.toArray(), [0, 1, 0]);
    assert.deepEqual(position.toArray(), [0, 100, 260]);
  });
});
