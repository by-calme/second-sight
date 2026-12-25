import type { VaultSnapshot } from "../src/graph-data";

/** Deterministic fake vault of n notes for the dev preview: skewed folder sizes, ~2.5 links per note. */
export function syntheticSnapshot(n: number): VaultSnapshot {
  let s = 0x9e3779b9;
  const rnd = (): number => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const folderCount = Math.max(1, Math.min(40, Math.round(Math.sqrt(n) / 2)));
  const files: VaultSnapshot["files"] = [];
  const byFolder = new Map<string, string[]>();
  for (let i = 0; i < n; i++) {
    const folder = i < 3 ? "" : `Folder ${String(Math.floor(rnd() ** 2 * folderCount)).padStart(2, "0")}`;
    const path = folder ? `${folder}/note-${i}.md` : `note-${i}.md`;
    files.push({ path, tags: rnd() < 0.1 ? ["index"] : ["note"], mtime: Date.now() - Math.floor(rnd() ** 3 * 30 * 86400000) });
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), path]);
  }
  const resolvedLinks: VaultSnapshot["resolvedLinks"] = {};
  for (const f of files) {
    const targets: Record<string, number> = {};
    const k = Math.floor(rnd() * 6);
    const own = byFolder.get(f.path.includes("/") ? f.path.split("/")[0] : "") ?? [];
    for (let j = 0; j < k; j++) {
      const pool = rnd() < 0.75 && own.length > 1 ? own : files.map((x) => x.path);
      targets[pool[Math.floor(rnd() * pool.length)]] = 1;
    }
    resolvedLinks[f.path] = targets;
  }
  // About one dangling wikilink per 50 notes, deterministic: a note that links to a name that does not exist.
  const unresolvedLinks: NonNullable<VaultSnapshot["unresolvedLinks"]> = {};
  for (let i = 0; i < files.length; i += 50) {
    unresolvedLinks[files[i].path] = { [`Missing note ${i}`]: 1 };
  }
  return { files, resolvedLinks, unresolvedLinks };
}
