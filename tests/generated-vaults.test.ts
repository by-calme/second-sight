import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "../src/graph-data.ts";
import { readVaultSnapshot } from "./helpers.ts";

const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..", "bench");

for (const n of [1000, 5000]) {
  describe(`buildGraph on generated vault-${n}`, () => {
    test(`node, link and folder counts match expected.json`, () => {
      const dir = join(BENCH, `vault-${n}`);
      const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as {
        notes: number;
        uniqueUndirectedLinks: number;
        folders: number;
      };

      const snap = readVaultSnapshot(dir);
      const t0 = performance.now();
      const g = buildGraph(snap);
      const ms = performance.now() - t0;
      console.log(`buildGraph vault-${n}: ${ms.toFixed(2)} ms (${g.nodes.length} nodes, ${g.links.length} links)`);

      assert.equal(g.nodes.length, expected.notes);
      assert.equal(g.links.length, expected.uniqueUndirectedLinks);
      // expected.folders counts named folders; the root ('') is listed separately.
      assert.equal(g.folders.filter((f) => f !== "").length, expected.folders);
      assert.equal(g.folders.includes(""), true, "generated vault has root notes");
    });
  });
}
