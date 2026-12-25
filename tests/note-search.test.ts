import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { rankNotes, matchRanges, type SearchDoc } from "../src/tools/note-search.ts";

const NOW = Date.UTC(2026, 11, 20);
const DAY = 86400000;
const doc = (id: string, over: Partial<SearchDoc> = {}): SearchDoc => ({
  id,
  title: id.replace(/\.md$/, "").split("/").pop()!,
  folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "",
  aliases: [],
  headings: [],
  tags: [],
  mtime: NOW - 400 * DAY,
  ...over,
});
const ids = (hits: { id: string }[]): string[] => hits.map((h) => h.id);

describe("rankNotes: matching", () => {
  test("empty or blank query finds nothing", () => {
    assert.deepEqual(rankNotes([doc("a.md")], "", [], NOW), []);
    assert.deepEqual(rankNotes([doc("a.md")], "   ", [], NOW), []);
  });

  test("case-insensitive", () => {
    assert.deepEqual(ids(rankNotes([doc("Alpha.md")], "aLPHA", [], NOW)), ["Alpha.md"]);
  });

  test("ignores diacritics in both directions", () => {
    const docs = [doc("Café Notes.md"), doc("Zebra.md", { title: "Zebra", body: "a naïve résumé" })];
    assert.deepEqual(ids(rankNotes(docs, "cafe", [], NOW)), ["Café Notes.md"]);
    assert.deepEqual(ids(rankNotes(docs, "café", [], NOW)), ["Café Notes.md"]);
    assert.deepEqual(ids(rankNotes(docs, "naive resume", [], NOW)), ["Zebra.md"]);
  });

  test("decomposed (macOS) names match composed queries", () => {
    const d = doc("x.md", { title: "Cafe\u0301" });
    assert.deepEqual(ids(rankNotes([d], "caf\u00e9", [], NOW)), ["x.md"]);
  });

  test("every word must match somewhere (AND)", () => {
    const docs = [doc("Garden plan.md"), doc("Garden.md", { body: "tomatoes" }), doc("Plan.md")];
    assert.deepEqual(ids(rankNotes(docs, "garden plan", [], NOW)), ["Garden plan.md"]);
    assert.deepEqual(ids(rankNotes(docs, "garden tomatoes", [], NOW)), ["Garden.md"]);
    assert.deepEqual(rankNotes(docs, "garden zzz", [], NOW), []);
  });

  test("words may match in different fields", () => {
    const d = doc("Notes/Trips/Lisbon.md", { tags: ["travel"], headings: ["Day one"] });
    assert.deepEqual(ids(rankNotes([d], "lisbon travel trips", [], NOW)), [d.id]);
  });

  test("a note without a body (title-only phase) never matches on body words", () => {
    assert.deepEqual(rankNotes([doc("a.md")], "tomatoes", [], NOW), []);
  });

  test("aliases, headings, tags and folder all match", () => {
    const d = doc("Projects/x.md", { title: "x", aliases: ["Moonshot"], headings: ["Budget"], tags: ["urgent"] });
    for (const q of ["moonshot", "budget", "urgent", "projects"]) assert.deepEqual(ids(rankNotes([d], q, [], NOW)), [d.id], q);
  });

  test("a leading # on a tag query still matches", () => {
    const d = doc("x.md", { tags: ["urgent"] });
    assert.deepEqual(ids(rankNotes([d], "#urgent", [], NOW)), ["x.md"]);
  });
});

describe("rankNotes: ordering", () => {
  test("exact title > title prefix > word-start > substring > body", () => {
    const docs = [
      doc("body.md", { title: "Zebra", body: "a long story about cat food" }),
      doc("sub.md", { title: "Concatenate" }),
      doc("word.md", { title: "The big cat" }),
      doc("prefix.md", { title: "Catalog" }),
      doc("exact.md", { title: "Cat" }),
    ];
    assert.deepEqual(ids(rankNotes(docs, "cat", [], NOW)), ["exact.md", "prefix.md", "word.md", "sub.md", "body.md"]);
  });

  test("title beats alias beats heading/tag beats folder beats body", () => {
    const docs = [
      doc("z/body.md", { title: "b", body: "sail away" }),
      doc("sail/folder.md", { title: "f" }),
      doc("tag.md", { title: "t", tags: ["sail"] }),
      doc("head.md", { title: "h", headings: ["Sail"] }),
      doc("alias.md", { title: "a", aliases: ["Sail"] }),
      doc("title.md", { title: "Sail" }),
    ];
    const out = ids(rankNotes(docs, "sail", [], NOW));
    assert.equal(out[0], "title.md");
    assert.equal(out[1], "alias.md");
    assert.deepEqual(new Set(out.slice(2, 4)), new Set(["head.md", "tag.md"]));
    assert.deepEqual(out.slice(4), ["sail/folder.md", "z/body.md"]);
  });

  test("repeated body hits add a small, log-scaled bonus", () => {
    const docs = [doc("one.md", { body: "dog" }), doc("many.md", { body: "dog dog dog dog dog dog dog dog" }), doc("lots.md", { body: "dog ".repeat(5000) })];
    const hits = rankNotes(docs, "dog", [], NOW);
    assert.deepEqual(ids(hits), ["lots.md", "many.md", "one.md"].sort((a, b) => hits.findIndex((h) => h.id === a) - hits.findIndex((h) => h.id === b)));
    const s = Object.fromEntries(hits.map((h) => [h.id, h.score]));
    assert.ok(s["many.md"] > s["one.md"]);
    assert.ok(s["lots.md"] >= s["many.md"]);
    // log-scaled: 5000 hits is nowhere near 5000x the single-hit bonus, and stays below any title match
    assert.ok(s["lots.md"] < s["one.md"] * 2.5);
    const sub = rankNotes([doc("Hotdogs.md")], "dog", [], NOW)[0].score;
    assert.ok(sub > s["lots.md"]);
  });

  test("recent notes are boosted, the most recent most", () => {
    const docs = [doc("a.md", { title: "Meeting A" }), doc("b.md", { title: "Meeting B" }), doc("c.md", { title: "Meeting C" })];
    assert.deepEqual(ids(rankNotes(docs, "meeting", ["c.md", "b.md"], NOW)), ["c.md", "b.md", "a.md"]);
  });

  test("a recent mtime gives a small boost", () => {
    const docs = [doc("a.md", { title: "Meeting A", mtime: NOW - 300 * DAY }), doc("b.md", { title: "Meeting B", mtime: NOW - DAY })];
    assert.deepEqual(ids(rankNotes(docs, "meeting", [], NOW)), ["b.md", "a.md"]);
  });

  test("a strong title match still beats a weak recent note", () => {
    const docs = [
      doc("weak.md", { title: "Zebra", body: "I talked about plans", mtime: NOW }),
      doc("sub.md", { title: "Floorplans", mtime: NOW - 500 * DAY }),
      doc("strong.md", { title: "Plans", mtime: NOW - 500 * DAY }),
    ];
    assert.deepEqual(ids(rankNotes(docs, "plan", ["weak.md"], NOW)), ["strong.md", "sub.md", "weak.md"]);
    assert.deepEqual(ids(rankNotes(docs, "plans", ["weak.md"], NOW)), ["strong.md", "sub.md", "weak.md"]);
  });

  test("ties go by title, then id, and the result is deterministic", () => {
    const docs = [doc("z/Same.md", { title: "Same" }), doc("a/Same.md", { title: "Same" }), doc("Alpha one.md"), doc("Alpha two.md")];
    const a = ids(rankNotes(docs, "same", [], NOW));
    const b = ids(rankNotes([...docs].reverse(), "same", [], NOW));
    assert.deepEqual(a, ["a/Same.md", "z/Same.md"]);
    assert.deepEqual(a, b);
    assert.deepEqual(ids(rankNotes(docs, "alpha", [], NOW)), ["Alpha one.md", "Alpha two.md"]);
    assert.deepEqual(ids(rankNotes([...docs].reverse(), "alpha", [], NOW)), ["Alpha one.md", "Alpha two.md"]);
  });
});

describe("rankNotes: snippets", () => {
  test("empty when the match is in the title", () => {
    const h = rankNotes([doc("Garden.md", { body: "the garden is big" })], "garden", [], NOW)[0];
    assert.equal(h.snippet, "");
  });

  test("around the first body match, plain text, at most 120 chars", () => {
    const body = "# Heading\n\n" + "intro words ".repeat(30) + "\n\nThe **quick** brown [[fox]] jumps over the lazy dog.\n" + "tail ".repeat(60);
    const h = rankNotes([doc("n.md", { title: "n", body })], "lazy", [], NOW)[0];
    assert.ok(h.snippet.length > 0 && h.snippet.length <= 120, String(h.snippet.length));
    assert.match(h.snippet, /lazy/);
    assert.doesNotMatch(h.snippet, /[*\n\[\]#]/);
  });

  test("a match at the very start has no leading ellipsis", () => {
    const h = rankNotes([doc("n.md", { title: "n", body: "tomatoes are red and many more words follow here" })], "tomatoes", [], NOW)[0];
    assert.ok(h.snippet.startsWith("tomatoes"));
  });

  test("diacritics: the snippet shows the original text", () => {
    const h = rankNotes([doc("n.md", { title: "n", body: "Un café très noir" })], "cafe", [], NOW)[0];
    assert.match(h.snippet, /café/);
  });

  test("a hit with no body gets an empty snippet", () => {
    assert.equal(rankNotes([doc("Alpha.md", { folder: "x" })], "x", [], NOW)[0].snippet, "");
  });
});

describe("matchRanges (for bolding)", () => {
  test("returns merged ranges of every word, diacritics and case ignored", () => {
    assert.deepEqual(matchRanges("Un Café très noir", "cafe noir"), [[3, 7], [13, 17]]);
    assert.deepEqual(matchRanges("aaa", "aa a"), [[0, 3]]);
    assert.deepEqual(matchRanges("abc", ""), []);
  });
});

describe("rankNotes: speed", () => {
  test("5,000 docs with bodies rank in 30 ms or less", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "vault-5000");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((p) => p.endsWith(".md")).sort();
    assert.equal(files.length, 5000);
    const prose = "The quick brown fox jumps over the lazy dog while planning a garden near the harbour. ".repeat(12);
    const docs: SearchDoc[] = files.map((p, i) => {
      const path = p.split("\\").join("/");
      const text = readFileSync(join(dir, path), "utf8");
      const base = path.slice(path.lastIndexOf("/") + 1, -3);
      return {
        id: path,
        title: base,
        folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
        aliases: i % 7 === 0 ? [`alias ${base}`] : [],
        headings: [base],
        tags: ["note"],
        body: `${text}\n${prose} ${i % 11 === 0 ? "harbour master" : ""}`,
        mtime: NOW - (i % 400) * DAY,
      };
    });
    const recent = docs.slice(0, 10).map((d) => d.id);
    rankNotes(docs, "warm", recent, NOW); // the first call builds the folded forms, which the instance keeps between keystrokes
    let best = 0;
    for (const q of ["note 12", "harbour master", "gard", "zzzzqq", "fox lazy dog"]) {
      const t0 = performance.now();
      const hits = rankNotes(docs, q, recent, NOW);
      const ms = performance.now() - t0;
      best = Math.max(best, ms);
      if (q === "harbour master") assert.ok(hits.length > 400);
      if (q === "zzzzqq") assert.equal(hits.length, 0);
    }
    console.log(`rankNotes 5000 docs, slowest of 5 queries: ${best.toFixed(1)} ms`);
    assert.ok(best <= 30, `${best} ms`);
  });
});
