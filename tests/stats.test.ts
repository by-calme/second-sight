import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type VaultSnapshot } from "../src/graph-data.ts";
import { activity, recentNotes, relativeTime, vaultStats } from "../src/ui/stats.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_VAULT, linklessNotes, readVaultSnapshot } from "./helpers.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function graphWithTimes(files: { path: string; mtime: number }[]) {
  const snap: VaultSnapshot = {
    files: files.map((f) => ({ path: f.path, tags: [], mtime: f.mtime })),
    resolvedLinks: {},
  };
  return buildGraph(snap);
}

describe("recentNotes", () => {
  test("newest first, ties by name, notes without a time left out", () => {
    const g = graphWithTimes([
      { path: "x.md", mtime: 300 },
      { path: "y.md", mtime: 0 },
      { path: "q.md", mtime: 500 },
      { path: "p.md", mtime: 500 },
    ]);
    assert.deepEqual(
      recentNotes(g).map((n) => n.id),
      ["p.md", "q.md", "x.md"],
    );
  });

  test("the limit is applied after sorting", () => {
    const g = graphWithTimes([
      { path: "a.md", mtime: 1 },
      { path: "b.md", mtime: 3 },
      { path: "c.md", mtime: 2 },
    ]);
    assert.deepEqual(
      recentNotes(g, 2).map((n) => n.id),
      ["b.md", "c.md"],
    );
  });
});

describe("relativeTime", () => {
  const now = 1_000_000_000_000;
  test("now, minutes, hours and days", () => {
    assert.equal(relativeTime(now, now), "now");
    assert.equal(relativeTime(now - 30_000, now), "now");
    assert.equal(relativeTime(now - 17 * MIN, now), "17m");
    assert.equal(relativeTime(now - 3 * HOUR, now), "3h");
    assert.equal(relativeTime(now - 2 * DAY, now), "2d");
  });

  test("a time in the future reads as now", () => {
    assert.equal(relativeTime(now + 5 * MIN, now), "now");
  });
});

describe("activity", () => {
  // Local-time dates, so the day buckets are the same in any time zone.
  const now = new Date(2026, 11, 20, 12, 0).getTime();
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h).getTime();

  test("counts notes per local day over 14 days, oldest first, today last", () => {
    const g = graphWithTimes([
      { path: "today.md", mtime: at(2026, 11, 20, 9) }, // index 13
      { path: "future.md", mtime: now + HOUR }, // clock skew: counts as today, index 13
      { path: "yesterday.md", mtime: at(2026, 11, 19, 8) }, // index 12
      { path: "13-days.md", mtime: at(2026, 11, 7, 10) }, // index 0
      { path: "14-days.md", mtime: at(2026, 11, 6, 10) }, // outside the window
      { path: "no-time.md", mtime: 0 }, // no known time
    ]);
    const days = activity(g, now);
    assert.equal(days.length, 14);
    assert.deepEqual(days, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
  });
});

describe("vaultStats", () => {
  test("generated vault: the counts match its expected.json and its files", () => {
    const expected = JSON.parse(readFileSync(join(TEST_VAULT, "expected.json"), "utf8")) as { notes: number; uniqueUndirectedLinks: number; folders: number };
    const g = buildGraph(readVaultSnapshot(TEST_VAULT));
    assert.deepEqual(vaultStats(g), [
      ["Notes", expected.notes],
      ["Links", expected.uniqueUndirectedLinks],
      ["Folders", expected.folders],
      ["Tags", 1],
      ["Orphans", linklessNotes(TEST_VAULT).length],
    ]);
  });
});
