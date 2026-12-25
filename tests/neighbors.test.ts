import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readVaultSnapshot } from "./helpers.ts";
const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..", "bench");
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type VaultSnapshot } from "../src/graph-data.ts";
import { neighbors } from "../src/tools/neighbors.ts";

// a - b - c - d, plus e linked only to a.
const snap: VaultSnapshot = {
  files: ["a.md", "b.md", "c.md", "d.md", "e.md"].map((path) => ({ path, tags: [] })),
  resolvedLinks: {
    "a.md": { "b.md": 1, "e.md": 1 },
    "b.md": { "c.md": 1 },
    "c.md": { "d.md": 1 },
  },
};

describe("neighbors (synthetic)", () => {
  test("depth 1 returns the note itself at 0 and direct neighbours at 1", () => {
    const m = neighbors(buildGraph(snap), "a.md", 1);
    assert.deepEqual([...m].sort(), [
      ["a.md", 0],
      ["b.md", 1],
      ["e.md", 1],
    ]);
  });

  test("depth 2 adds notes two hops away", () => {
    const m = neighbors(buildGraph(snap), "a.md", 2);
    assert.equal(m.get("c.md"), 2);
    assert.equal(m.has("d.md"), false, "three hops away is out of range");
    assert.equal(m.get("e.md"), 1);
  });

  test("links are followed in both directions", () => {
    const m = neighbors(buildGraph(snap), "c.md", 1);
    assert.equal(m.get("b.md"), 1, "incoming link from b");
    assert.equal(m.get("d.md"), 1, "outgoing link to d");
  });

  test("a note with no links returns only itself", () => {
    const g = buildGraph({ files: [{ path: "lonely.md", tags: [] }], resolvedLinks: {} });
    assert.deepEqual([...neighbors(g, "lonely.md", 2)], [["lonely.md", 0]]);
  });

  test("unknown id returns an empty Map", () => {
    assert.equal(neighbors(buildGraph(snap), "nope.md", 2).size, 0);
  });
});

describe("neighbors speed", () => {
  test("neighbors(…, 2) on bench vault-5000 takes at most 5 ms", () => {
    const snap = readVaultSnapshot(join(BENCH, "vault-5000"));
    const g = buildGraph(snap);
    const id = g.nodes[Math.floor(g.nodes.length / 2)].id;
    neighbors(g, id, 2); // warm-up (builds the adjacency cache)
    const t0 = performance.now();
    const m = neighbors(g, id, 2);
    const ms = performance.now() - t0;
    console.log(`neighbors(…, 2) vault-5000: ${ms.toFixed(3)} ms (${m.size} notes)`);
    assert.ok(ms <= 5, `took ${ms.toFixed(3)} ms`);
  });
});
