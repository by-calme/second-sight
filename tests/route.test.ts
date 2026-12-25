import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readVaultSnapshot } from "./helpers.ts";
const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..", "bench");
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type VaultSnapshot } from "../src/graph-data.ts";
import { shortestRoute } from "../src/tools/route.ts";

const files = (...paths: string[]) => paths.map((path) => ({ path, tags: [] }));

describe("shortestRoute (synthetic)", () => {
  test("follows a chain of links", () => {
    const g = buildGraph({
      files: files("a.md", "b.md", "c.md"),
      resolvedLinks: { "a.md": { "b.md": 1 }, "b.md": { "c.md": 1 } },
    });
    assert.deepEqual(shortestRoute(g, "a.md", "c.md"), ["a.md", "b.md", "c.md"]);
  });

  test("works in reverse direction (undirected)", () => {
    const g = buildGraph({
      files: files("a.md", "b.md", "c.md"),
      resolvedLinks: { "a.md": { "b.md": 1 }, "b.md": { "c.md": 1 } },
    });
    assert.deepEqual(shortestRoute(g, "c.md", "a.md"), ["c.md", "b.md", "a.md"]);
  });

  test("same note gives a one-element route", () => {
    const g = buildGraph({ files: files("a.md"), resolvedLinks: {} });
    assert.deepEqual(shortestRoute(g, "a.md", "a.md"), ["a.md"]);
  });

  test("ties between equal-length routes go to the smaller id at the first difference", () => {
    // s -> x -> t and s -> y -> t are both length 2; "x.md" < "y.md".
    const snap: VaultSnapshot = {
      files: files("s.md", "x.md", "y.md", "t.md"),
      resolvedLinks: {
        "s.md": { "y.md": 1, "x.md": 1 },
        "x.md": { "t.md": 1 },
        "y.md": { "t.md": 1 },
      },
    };
    assert.deepEqual(shortestRoute(buildGraph(snap), "s.md", "t.md"), ["s.md", "x.md", "t.md"]);
  });

  test("unreachable note gives null", () => {
    const g = buildGraph({
      files: files("a.md", "b.md", "island.md"),
      resolvedLinks: { "a.md": { "b.md": 1 } },
    });
    assert.equal(shortestRoute(g, "a.md", "island.md"), null);
  });

  test("unknown id gives null", () => {
    const g = buildGraph({ files: files("a.md"), resolvedLinks: {} });
    assert.equal(shortestRoute(g, "a.md", "ghost.md"), null);
    assert.equal(shortestRoute(g, "ghost.md", "a.md"), null);
  });
});

describe("shortestRoute speed", () => {
  test("shortestRoute on bench vault-5000 takes at most 5 ms", () => {
    const snap = readVaultSnapshot(join(BENCH, "vault-5000"));
    const g = buildGraph(snap);
    const from = g.nodes[0].id;
    const to = g.nodes[g.nodes.length - 1].id;
    shortestRoute(g, from, to); // warm-up (builds the adjacency cache)
    const t0 = performance.now();
    const route = shortestRoute(g, from, to);
    const ms = performance.now() - t0;
    console.log(`shortestRoute vault-5000: ${ms.toFixed(3)} ms (${route ? route.length : "no"} ids)`);
    assert.ok(ms <= 5, `took ${ms.toFixed(3)} ms`);
  });
});
