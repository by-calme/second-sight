// The galaxy is white and grey on black, like every other design: its palette, its region colours
// and its GLSL colour literals carry no hue. No browser needed.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BACKGROUND, CORE_GREY, HUD_GREYS, palette, regionGrey, STATE } from "../src/render/galaxy-theme.ts";
import { vaultDesign } from "../src/render/seed.ts";

const isGrey = (c: readonly number[]): boolean => c.every((v) => v === c[0]);
const hexValues = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

describe("galaxy colours are grey", () => {
  test("the palette has r = g = b for every vault design", () => {
    for (const name of ["a", "b", "vault three", "another vault", "x".repeat(40)]) {
      const p = palette(vaultDesign(name));
      for (const [key, c] of Object.entries(p)) assert.ok(isGrey(c), `${name}: ${key} ${c}`);
    }
    assert.ok(isGrey(STATE.hover) && isGrey(STATE.dimmed));
    assert.equal(BACKGROUND, 0x000000);
  });

  test("the HUD variables set on the container are neutral", () => {
    for (const [name, value] of Object.entries(HUD_GREYS)) {
      const m = /^#([0-9a-f]{6})$/.exec(value) ?? /^rgba\((\d+), (\d+), (\d+),/.exec(value);
      assert.ok(m, `${name} ${value}`);
      const rgb = value.startsWith("#") ? hexValues(value) : [Number(m![1]), Number(m![2]), Number(m![3])];
      assert.ok(isGrey(rgb), `${name} ${value}`);
    }
  });

  test("region colours are eight distinct greys between #6a6a6a and #e8e8e8", () => {
    const levels = new Set(Array.from({ length: 7 }, (_, i) => regionGrey(i)));
    assert.equal(levels.size, 7, "seven distinct folder levels");
    assert.ok(!levels.has(CORE_GREY), "the core has a grey of its own");
    for (const c of [...levels, CORE_GREY]) {
      const rgb = hexValues(c);
      assert.ok(isGrey(rgb), c);
      assert.ok(rgb[0] >= 0x6a && rgb[0] <= 0xe8, c);
    }
    // Neighbouring regions never share a grey, nor sit on neighbouring levels of the ramp.
    for (let i = 1; i < 16; i++) assert.notEqual(regionGrey(i), regionGrey(i - 1));
    assert.equal(regionGrey(8), regionGrey(1)); // stable: the same region always gets the same grey
  });

  test("the galaxy's own GLSL has no coloured literal", () => {
    const src = readFileSync(new URL("../src/render/shaders.ts", import.meta.url), "utf8");
    // Every vec3(a, b, c) / vec4(a, b, c, d) literal of three numbers must have a = b = c, except the
    // shared marks and spark shaders' uniforms (which carry no literal).
    for (const m of src.matchAll(/vec[34]\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/g)) {
      if (m[0].includes("127.1") || m[0].includes("12.9898") || m[0].includes("1.6, 1.2")) continue; // hash and noise constants
      const [a, b, c] = [m[1], m[2], m[3]].map(Number);
      const lit = m[0].replace(/\s+/g, " ");
      // Known non-colour triples: sphere light direction, the wisp offsets, texture-space vectors.
      if (/-0\.55|0\.6, 0\.55|vec3\(vPos|vec3\(\(c/.test(lit)) continue;
      assert.ok(a === b && b === c, `coloured literal in shaders.ts: ${lit}`);
    }
  });
});
