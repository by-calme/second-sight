import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type VaultSnapshot } from "../src/graph-data.ts";
import { TEST_VAULT, readVaultSnapshot } from "./helpers.ts";


// ---------- unit tests on synthetic snapshots ----------

describe("buildGraph (synthetic)", () => {
  test("merges A→B and B→A into one link", () => {
    const snap: VaultSnapshot = {
      files: [
        { path: "a.md", tags: [] },
        { path: "b.md", tags: [] },
      ],
      resolvedLinks: {
        "a.md": { "b.md": 1 },
        "b.md": { "a.md": 1 },
      },
    };
    const g = buildGraph(snap);
    assert.deepEqual(g.links, [{ source: "a.md", target: "b.md" }]);
    assert.equal(g.nodes.find((n) => n.id === "a.md")!.degree, 1);
    assert.equal(g.nodes.find((n) => n.id === "b.md")!.degree, 1);
  });

  test("drops self-links", () => {
    const snap: VaultSnapshot = {
      files: [{ path: "a.md", tags: [] }],
      resolvedLinks: { "a.md": { "a.md": 2 } },
    };
    const g = buildGraph(snap);
    assert.deepEqual(g.links, []);
    assert.equal(g.nodes[0].degree, 0);
  });

  test("drops dangling targets (not in files)", () => {
    const snap: VaultSnapshot = {
      files: [{ path: "a.md", tags: [] }],
      resolvedLinks: { "a.md": { "missing.md": 1, "image.png": 1 } },
    };
    const g = buildGraph(snap);
    assert.deepEqual(g.links, []);
    assert.equal(g.nodes[0].degree, 0);
  });

  test("root files get folder ''", () => {
    const snap: VaultSnapshot = {
      files: [
        { path: "root.md", tags: [] },
        { path: "Projects/x.md", tags: [] },
        { path: "Projects/Deep/y.md", tags: [] },
      ],
      resolvedLinks: {},
    };
    const g = buildGraph(snap);
    assert.equal(g.nodes.find((n) => n.id === "root.md")!.folder, "");
    assert.equal(g.nodes.find((n) => n.id === "Projects/x.md")!.folder, "Projects");
    assert.equal(g.nodes.find((n) => n.id === "Projects/Deep/y.md")!.folder, "Projects");
    assert.deepEqual(g.folders, ["", "Projects"]);
    assert.equal(g.nodes.find((n) => n.id === "root.md")!.name, "root");
  });

  test("tag normalisation: lowercase, no '#', unique, sorted", () => {
    const snap: VaultSnapshot = {
      files: [{ path: "a.md", tags: ["#Foo", "foo", "#bar", "Baz"] }],
      resolvedLinks: {},
    };
    const g = buildGraph(snap);
    assert.deepEqual(g.nodes[0].tags, ["bar", "baz", "foo"]);
    assert.deepEqual(g.tags, ["bar", "baz", "foo"]);
  });

  test("degree counts unique neighbours, not links in both directions", () => {
    const snap: VaultSnapshot = {
      files: [
        { path: "a.md", tags: [] },
        { path: "b.md", tags: [] },
        { path: "c.md", tags: [] },
      ],
      resolvedLinks: {
        "a.md": { "b.md": 1, "c.md": 3 },
        "b.md": { "a.md": 1 },
        "c.md": { "a.md": 1, "b.md": 1 },
      },
    };
    const g = buildGraph(snap);
    const deg = Object.fromEntries(g.nodes.map((n) => [n.id, n.degree]));
    assert.deepEqual(deg, { "a.md": 2, "b.md": 2, "c.md": 2 });
    assert.equal(g.links.length, 3);
    assert.deepEqual(g.links[0], { source: "a.md", target: "b.md" });
  });
});

// ---------- integration against the test vault ----------

describe("buildGraph (test vault integration)", () => {
  test("builds a graph for every note in the test vault", () => {
    const snap = readVaultSnapshot(TEST_VAULT);
    const g = buildGraph(snap);

    console.log(`nodes: ${g.nodes.length}`);
    console.log(`links: ${g.links.length}`);
    console.log(`folders: ${g.folders.length} (${g.folders.map((f) => JSON.stringify(f)).join(", ")})`);
    console.log(`tags: ${g.tags.length} [${g.tags.join(", ")}]`);

    assert.equal(g.nodes.length, 122);
    assert.ok(g.links.length > 0, "expected at least one link in the test vault");
    for (const l of g.links) assert.ok(l.source < l.target, "links must be ordered source < target");
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const l of g.links) {
      assert.ok(ids.has(l.source) && ids.has(l.target), "link endpoints must be nodes");
    }
  });
});
