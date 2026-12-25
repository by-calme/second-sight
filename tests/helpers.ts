// Disk-reading helpers shared by the tests. Read-only: nothing here writes to a vault.
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import process from "node:process";
import type { VaultSnapshot } from "../src/graph-data.ts";

/** A generated vault (see "pretest" in package.json). Set SECOND_SIGHT_TEST_VAULT to run the same tests on another vault. */
export const TEST_VAULT = process.env.SECOND_SIGHT_TEST_VAULT ?? join(import.meta.dirname, "..", "bench", "vault-122");

function listMarkdown(vaultDir: string): string[] {
  const all = readdirSync(vaultDir, { recursive: true, encoding: "utf8" });
  return all
    .filter((p) => p.endsWith(".md"))
    .map((p) => p.split(sep).join("/"))
    .filter((p) => !p.split("/").some((part) => part.startsWith("."))) // dot-folders (.obsidian, ...) are not notes
    .sort();
}

export function parseFrontmatterTags(content: string): string[] {
  if (!content.startsWith("---")) return [];
  const end = content.indexOf("\n---", 3);
  if (end === -1) return [];
  const lines = content.slice(3, end).split(/\r?\n/);
  const tags: string[] = [];
  const clean = (t: string) => t.trim().replace(/^["']|["']$/g, "").replace(/^#/, "");

  for (let i = 0; i < lines.length; i++) {
    const m = /^tags\s*:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const rest = m[1].trim();
    if (rest.startsWith("[")) {
      // inline list: tags: [a, b]
      for (const t of rest.replace(/^\[|\]$/g, "").split(",")) if (clean(t)) tags.push(clean(t));
    } else if (rest.length > 0) {
      // single scalar or comma-separated: tags: a
      for (const t of rest.split(",")) if (clean(t)) tags.push(clean(t));
    } else {
      // block list: tags:\n  - a\n  - b
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s*-\s+(.*)$/.exec(lines[j]);
        if (!item) break;
        if (clean(item[1])) tags.push(clean(item[1]));
      }
    }
  }
  return tags;
}

/** Link text as written, before any |alias or #heading (the exporter's key for unresolved links). */
export function parseUnresolvedTexts(content: string): string[] {
  const re = /!?\[\[([^\]|#]+)/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const text = m[1].trim();
    if (text) out.push(text);
  }
  return out;
}

export function parseWikilinkTargets(content: string): string[] {
  // Matches [[x]], [[x|alias]], [[x#heading]], ![[x]] (embeds are links too).
  const re = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const target = m[1].trim();
    if (target) out.push(target);
  }
  return out;
}

/** Notes with no link in or out, read straight from the files (the generated vaults only link [[note-n]]). */
export function linklessNotes(vaultDir: string): string[] {
  const paths = listMarkdown(vaultDir);
  const linked = new Set<string>();
  for (const p of paths) {
    const targets = parseWikilinkTargets(readFileSync(join(vaultDir, p), "utf8"));
    if (targets.length) linked.add(p.slice(p.lastIndexOf("/") + 1, -3));
    for (const t of targets) linked.add(t);
  }
  return paths.filter((p) => !linked.has(p.slice(p.lastIndexOf("/") + 1, -3)));
}

/** Reads every .md file under vaultDir into a VaultSnapshot, resolving wikilinks by basename. */
export function readVaultSnapshot(vaultDir: string): VaultSnapshot {
  const paths = listMarkdown(vaultDir);

  // Resolve link targets by basename (case-insensitive), like Obsidian's shortest-path rule.
  const byBasename = new Map<string, string>();
  for (const p of paths) {
    const base = p.slice(p.lastIndexOf("/") + 1, -3).toLowerCase();
    if (!byBasename.has(base)) byBasename.set(base, p);
  }

  const files: VaultSnapshot["files"] = [];
  const resolvedLinks: VaultSnapshot["resolvedLinks"] = {};
  const unresolvedLinks: NonNullable<VaultSnapshot["unresolvedLinks"]> = {};

  for (const p of paths) {
    const content = readFileSync(join(vaultDir, p), "utf8");
    files.push({ path: p, tags: parseFrontmatterTags(content) });

    const counts: Record<string, number> = {};
    for (const raw of parseWikilinkTargets(content)) {
      // Targets may include a folder prefix; use the last segment for basename resolution.
      const key = raw.slice(raw.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase();
      const target = byBasename.get(key);
      if (target) counts[target] = (counts[target] ?? 0) + 1;
    }
    if (Object.keys(counts).length > 0) resolvedLinks[p] = counts;

    // Same rule as dev/export-snapshot.mjs: a link whose basename does not resolve, keyed by its text.
    const unresolved: Record<string, number> = {};
    for (const text of parseUnresolvedTexts(content)) {
      const key = text.slice(text.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase();
      if (!byBasename.has(key)) unresolved[text] = (unresolved[text] ?? 0) + 1;
    }
    if (Object.keys(unresolved).length > 0) unresolvedLinks[p] = unresolved;
  }

  return { files, resolvedLinks, unresolvedLinks };
}
