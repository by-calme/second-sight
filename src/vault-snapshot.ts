import { App, getAllTags } from "obsidian";
import type { VaultSnapshot } from "./graph-data";

// Read-only: only reads from the vault and metadata cache, never writes.
export function readSnapshot(app: App): VaultSnapshot {
  const files = app.vault.getMarkdownFiles().map((file) => {
    const cache = app.metadataCache.getFileCache(file);
    const tags = cache ? (getAllTags(cache) ?? []) : [];
    return { path: file.path, tags, mtime: file.stat.mtime };
  });

  return {
    files,
    resolvedLinks: app.metadataCache.resolvedLinks,
    unresolvedLinks: app.metadataCache.unresolvedLinks,
  };
}
