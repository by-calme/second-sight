import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type GraphData, type GraphNode, type VaultSnapshot } from "../src/graph-data.ts";
import { matchNotes, pathsFromCore, searchIndex } from "../src/ui/search.ts";
import { TEST_VAULT, readVaultSnapshot } from "./helpers.ts";

function nodeList(ids: { id: string; degree?: number }[]): GraphNode[] {
  return ids.map(({ id, degree = 0 }) => ({
    id,
    name: id.slice(id.lastIndexOf("/") + 1).replace(/\.md$/, ""),
    folder: id.includes("/") ? id.slice(0, id.indexOf("/")) : "",
    tags: [],
    degree,
    mtime: 0,
  }));
}

function indexOf(ids: { id: string; degree?: number }[]) {
  return searchIndex(nodeList(ids));
}

describe("matchNotes", () => {
  test("ranks prefix before infix before in-order fuzzy, regardless of degree", () => {
    const index = indexOf([
      { id: "d-e-s-i-g-n.md", degree: 99 }, // fuzzy only: d, e, s, i, g, n in order
      { id: "my-design.md", degree: 5 }, // infix
      { id: "design-notes.md", degree: 0 }, // prefix
    ]);
    assert.deepEqual(matchNotes(index, "design"), ["design-notes.md", "my-design.md", "d-e-s-i-g-n.md"]);
  });

  test("is case-insensitive in both directions", () => {
    const index = indexOf([{ id: "Design-Notes.md" }]);
    assert.deepEqual(matchNotes(index, "DESIGN"), ["Design-Notes.md"]);
    assert.deepEqual(matchNotes(index, "design"), ["Design-Notes.md"]);
  });

  test("an empty or whitespace-only query matches nothing", () => {
    const index = indexOf([{ id: "a.md" }, { id: "b.md" }]);
    assert.deepEqual(matchNotes(index, ""), []);
    assert.deepEqual(matchNotes(index, "   "), []);
  });

  test("regex metacharacters are literal, not patterns", () => {
    const index = indexOf([{ id: "a(.*)[b.md" }, { id: "anything.md" }]);
    assert.doesNotThrow(() => matchNotes(index, "(.*)["));
    assert.deepEqual(matchNotes(index, "(.*)["), ["a(.*)[b.md"]);
    // ".*" is not a wildcard: it matches only a note that contains those two characters.
    assert.deepEqual(matchNotes(indexOf([{ id: "anything.md" }]), ".*"), []);
  });

  test("fuzzy needs the characters in order", () => {
    const index = indexOf([{ id: "design-graph.md" }]);
    assert.deepEqual(matchNotes(index, "dsg"), ["design-graph.md"]);
    assert.deepEqual(matchNotes(index, "gsd"), []);
  });

  test("ties within a tier go to the higher degree", () => {
    const index = indexOf([
      { id: "alpha-low.md", degree: 1 },
      { id: "alpha-high.md", degree: 7 },
    ]);
    assert.deepEqual(matchNotes(index, "alpha"), ["alpha-high.md", "alpha-low.md"]);
  });
});

describe("pathsFromCore (synthetic graph)", () => {
  // Roots: r1.md, r2.md (folder ''). Links: r1-a1, a1-a2, r2-a2, r1-b1. C/c1 is isolated.
  const graph: GraphData = buildGraph({
    files: [
      { path: "r1.md", tags: [] },
      { path: "r2.md", tags: [] },
      { path: "A/a1.md", tags: [] },
      { path: "A/a2.md", tags: [] },
      { path: "B/b1.md", tags: [] },
      { path: "C/c1.md", tags: [] },
    ],
    resolvedLinks: {
      "r1.md": { "A/a1.md": 1, "B/b1.md": 1 },
      "A/a1.md": { "A/a2.md": 1 },
      "r2.md": { "A/a2.md": 1 },
    },
  });

  test("each path starts at a root note and ends at its target", () => {
    const paths = pathsFromCore(graph, ["A/a1.md", "B/b1.md", "A/a2.md", "r2.md"]);
    for (const p of paths) {
      assert.equal(graph.nodes.find((n) => n.id === p[0])!.folder, "", `path ${p.join(" > ")} starts at a root`);
    }
    assert.deepEqual(paths.map((p) => p[p.length - 1]), ["A/a1.md", "B/b1.md", "A/a2.md", "r2.md"]);
  });

  test("consecutive ids in a path are linked", () => {
    const linked = (x: string, y: string) =>
      graph.links.some((l) => (l.source === x && l.target === y) || (l.source === y && l.target === x));
    for (const p of pathsFromCore(graph, ["A/a1.md", "B/b1.md", "A/a2.md"])) {
      for (let i = 1; i < p.length; i++) assert.ok(linked(p[i - 1], p[i]), `${p[i - 1]} - ${p[i]} is a link`);
    }
  });

  test("a shortest path is chosen", () => {
    // a2 is 2 hops via r2 and 3 hops via r1-a1; the 2-hop path must win.
    const [path] = pathsFromCore(graph, ["A/a2.md"]);
    assert.deepEqual(path, ["r2.md", "A/a2.md"]);
  });

  test("an unreachable target gets no path, and the others keep their order", () => {
    const paths = pathsFromCore(graph, ["A/a1.md", "C/c1.md", "B/b1.md"]);
    assert.deepEqual(paths, [
      ["r1.md", "A/a1.md"],
      ["r1.md", "B/b1.md"],
    ]);
  });

  test("no targets gives no paths", () => {
    assert.deepEqual(pathsFromCore(graph, []), []);
  });
});

describe("search on the test vault", () => {
  const graph = buildGraph(readVaultSnapshot(TEST_VAULT) as VaultSnapshot);
  const index = searchIndex(graph.nodes);

  test('"note-1" matches the names with a 1 in them, and every path is valid', () => {
    const matches = matchNotes(index, "note-1");
    assert.deepEqual([...matches].sort(), graph.nodes.filter((n) => n.name.slice(5).includes("1")).map((n) => n.id).sort());
    assert.ok(matches.length > 1);

    const paths = pathsFromCore(graph, matches);
    const linked = (x: string, y: string) =>
      graph.links.some((l) => (l.source === x && l.target === y) || (l.source === y && l.target === x));
    for (const p of paths) {
      assert.equal(graph.nodes.find((n) => n.id === p[0])!.folder, "", "path starts at a root note");
      assert.ok(matches.includes(p[p.length - 1]), "path ends at a match");
      for (let i = 1; i < p.length; i++) assert.ok(linked(p[i - 1], p[i]), "consecutive ids are linked");
    }
    console.log(`note-1: ${matches.length} matches, ${paths.length} with a path to a root note`);
  });
});
