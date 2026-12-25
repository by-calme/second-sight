import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextDesign, VAULT_COUNT_KEY, type CountStorage } from "../src/first-run.ts";
import type { DesignName } from "../src/render/contract.ts";

// designs.ts pulls in every renderer, which node cannot load: read the list from its source.
const source = readFileSync(new URL("../src/render/designs.ts", import.meta.url), "utf8");
const block = /export const DESIGN_LABELS[^=]*= \{([^}]*)\}/.exec(source)![1];
const DESIGN_LABELS = Object.fromEntries(
  [...block.matchAll(/(\w+): "([^"]*)"/g)].map((m) => [m[1], m[2]]),
) as Record<DesignName, string>;

function memory(initial?: string): CountStorage & { values: Map<string, string> } {
  const values = new Map<string, string>(initial === undefined ? [] : [[VAULT_COUNT_KEY, initial]]);
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

describe("first-run design", () => {
  test("14 vaults get 14 designs starting with jupiter, the 15th is jupiter again", () => {
    const storage = memory();
    const picked = Array.from({ length: 15 }, () => nextDesign(storage, DESIGN_LABELS));
    assert.equal(picked[0], "jupiter");
    assert.equal(picked[1], "saturn");
    assert.equal(new Set(picked.slice(0, 14)).size, 14);
    assert.deepEqual(picked.slice(10, 14), ["galaxy", "neural", "owl", "earth"]);
    assert.equal(picked[14], "jupiter");
  });

  test("stores only the number", () => {
    const storage = memory();
    nextDesign(storage, DESIGN_LABELS);
    nextDesign(storage, DESIGN_LABELS);
    assert.deepEqual([...storage.values], [[VAULT_COUNT_KEY, "2"]]);
  });

  test("an invalid value counts as 0", () => {
    for (const bad of ["", "x", "-3", "1.5", "1e3", "9".repeat(30)]) {
      const storage = memory(bad);
      assert.equal(nextDesign(storage, DESIGN_LABELS), "jupiter", bad);
      assert.equal(storage.values.get(VAULT_COUNT_KEY), "1", bad);
    }
  });

  test("throwing storage gives jupiter", () => {
    const fail = (): never => {
      throw new Error("blocked");
    };
    assert.equal(nextDesign({ getItem: fail, setItem: fail }, DESIGN_LABELS), "jupiter");
    assert.equal(nextDesign({ getItem: () => "3", setItem: fail }, DESIGN_LABELS), "jupiter");
  });
});
