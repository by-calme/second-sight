import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph, type VaultSnapshot } from "../src/graph-data.ts";
import { gardenReport } from "../src/tools/garden.ts";
import { TEST_VAULT, linklessNotes, readVaultSnapshot } from "./helpers.ts";

const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..", "bench");
const files = (...paths: string[]) => paths.map((path) => ({ path, tags: [] }));

// ---------- synthetic ----------

describe("gardenReport (synthetic)", () => {
  // a <-> b, c -> a, d and e have no links to other notes.
  const snap: VaultSnapshot = {
    files: files("a.md", "b.md", "c.md", "d.md", "e.md"),
    resolvedLinks: {
      "a.md": { "b.md": 1, "a.md": 1 }, // self-link ignored
      "b.md": { "a.md": 1 },
      "c.md": { "a.md": 1, "ghost.md": 1, "photo.png": 1 }, // ghost and attachment ignored
    },
    unresolvedLinks: {
      "a.md": { "create a link": 1, Missing: 2 },
      "c.md": { Missing: 1 },
      "ghost.md": { x: 1 }, // not a note: ignored
    },
  };
  const g = buildGraph(snap);
  const r = gardenReport(snap, g);

  test("orphans: notes with no backlink from another note", () => {
    assert.deepEqual(r.orphans, ["c.md", "d.md", "e.md"]);
  });

  test("deadEnds: notes with no outgoing link to another note", () => {
    assert.deepEqual(r.deadEnds, ["d.md", "e.md"]);
  });

  test("isolated: degree 0, also listed as orphan and dead end", () => {
    assert.deepEqual(r.isolated, ["d.md", "e.md"]); // d and e have no links at all
  });

  test("broken: one per (source, target), sorted by source then target, non-notes ignored", () => {
    assert.deepEqual(r.broken, [
      { source: "a.md", target: "Missing" },
      { source: "a.md", target: "create a link" },
      { source: "c.md", target: "Missing" },
    ]);
  });

  test("missing unresolvedLinks means no broken links", () => {
    const noUnresolved = { ...snap, unresolvedLinks: undefined };
    assert.deepEqual(gardenReport(noUnresolved, buildGraph(noUnresolved)).broken, []);
  });

  test("a note whose only link is to itself is an orphan, dead end and isolated", () => {
    const s: VaultSnapshot = { files: files("solo.md"), resolvedLinks: { "solo.md": { "solo.md": 3 } } };
    const rep = gardenReport(s, buildGraph(s));
    assert.deepEqual(rep.orphans, ["solo.md"]);
    assert.deepEqual(rep.deadEnds, ["solo.md"]);
    assert.deepEqual(rep.isolated, ["solo.md"]);
  });

  test("empty vault: every list is empty", () => {
    const s: VaultSnapshot = { files: [], resolvedLinks: {} };
    assert.deepEqual(gardenReport(s, buildGraph(s)), {
      orphans: [],
      deadEnds: [],
      isolated: [],
      hubs: [],
      broken: [],
    });
  });

  test("hubs: degree at least max(8, ceil(mean + 2 sd)), sorted by degree desc then id", () => {
    // hub.md links to 9 spokes; spokes have degree 1. mean 1.8, sd 2.4, threshold max(8, 7) = 8.
    const spokes = Array.from({ length: 9 }, (_, i) => `s${i}.md`);
    const s: VaultSnapshot = {
      files: files("hub.md", ...spokes),
      resolvedLinks: { "hub.md": Object.fromEntries(spokes.map((p) => [p, 1])) },
    };
    assert.deepEqual(gardenReport(s, buildGraph(s)).hubs, ["hub.md"]);
  });

  test("hubs: nothing is a hub in a small, even graph", () => {
    const s: VaultSnapshot = {
      files: files("a.md", "b.md", "c.md"),
      resolvedLinks: { "a.md": { "b.md": 1 }, "b.md": { "c.md": 1 } },
    };
    assert.deepEqual(gardenReport(s, buildGraph(s)).hubs, []);
  });
});

// ---------- test vault (read only) ----------

describe("gardenReport (test vault)", () => {
  const snap = readVaultSnapshot(TEST_VAULT);
  const g = buildGraph(snap);
  const r = gardenReport(snap, g);

  test("a vault whose links all resolve has no broken links", () => {
    assert.deepEqual(r.broken, []);
  });

  test("the isolated notes are the ones with no link in their files", () => {
    const dir = join(BENCH, "vault-1000");
    const big = readVaultSnapshot(dir);
    const expected = linklessNotes(dir);
    assert.ok(expected.length > 0, "the generated vault has some");
    assert.deepEqual([...gardenReport(big, buildGraph(big)).isolated].sort(), expected.sort());
  });

  test("prints orphan, dead-end and hub counts", () => {
    console.log(`garden test vault: orphans ${r.orphans.length}, deadEnds ${r.deadEnds.length}, hubs ${r.hubs.length}`);
    console.log(`garden test vault hubs: ${r.hubs.join(", ")}`);
  });
});

// ---------- speed (bench vault-5000) ----------

describe("gardenReport speed", () => {
  test("gardenReport on bench vault-5000 takes at most 20 ms", () => {
    const snap = readVaultSnapshot(join(BENCH, "vault-5000"));
    const g = buildGraph(snap);
    gardenReport(snap, g); // warm-up
    const t0 = performance.now();
    gardenReport(snap, g);
    const ms = performance.now() - t0;
    console.log(`gardenReport vault-5000: ${ms.toFixed(2)} ms`);
    assert.ok(ms <= 20, `took ${ms.toFixed(2)} ms`);
  });
});
