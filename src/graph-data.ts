// Pure graph-data layer. Must not import from "obsidian" so Node tests can run it.

export interface VaultSnapshot {
  files: { path: string; tags: string[]; mtime?: number }[]; // markdown files only; mtime = last modified (ms epoch)
  resolvedLinks: Record<string, Record<string, number>>; // shape of app.metadataCache.resolvedLinks
  unresolvedLinks?: Record<string, Record<string, number>>; // shape of app.metadataCache.unresolvedLinks: source path -> link text -> count
}

export interface GraphNode {
  id: string; // = file path
  name: string; // basename without .md
  folder: string; // top-level folder name; '' for files at the vault root
  tags: string[]; // lowercase, no leading '#', unique, sorted
  degree: number; // number of unique neighbours
  mtime: number; // last modified, ms since epoch; 0 if unknown
}

export interface GraphLink {
  source: string;
  target: string;
} // node ids

export interface GraphData {
  nodes: GraphNode[]; // sorted by id
  links: GraphLink[]; // one per unordered pair, source < target (string order), sorted
  folders: string[]; // sorted, '' first if present
  tags: string[]; // sorted
}

function normaliseTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").toLowerCase();
}

function baseName(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return file.endsWith(".md") ? file.slice(0, -3) : file;
}

function topFolder(path: string): string {
  const idx = path.indexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildGraph(s: VaultSnapshot): GraphData {
  const fileList = [...s.files].sort((a, b) => compareStrings(a.path, b.path));
  const known = new Set<string>();
  for (const f of fileList) known.add(f.path);

  // Undirected neighbour sets, keyed by node id. Dangling targets and self-links are dropped.
  const neighbours = new Map<string, Set<string>>();
  for (const f of fileList) neighbours.set(f.path, new Set<string>());

  for (const [source, targets] of Object.entries(s.resolvedLinks)) {
    if (!known.has(source)) continue;
    for (const target of Object.keys(targets)) {
      if (!known.has(target) || target === source) continue;
      neighbours.get(source)!.add(target);
      neighbours.get(target)!.add(source);
    }
  }

  const nodes: GraphNode[] = fileList.map((f) => ({
    id: f.path,
    name: baseName(f.path),
    folder: topFolder(f.path),
    tags: [...new Set(f.tags.map(normaliseTag).filter((t) => t.length > 0))].sort(compareStrings),
    degree: neighbours.get(f.path)!.size,
    mtime: f.mtime ?? 0,
  }));

  const links: GraphLink[] = [];
  for (const [id, set] of neighbours) {
    for (const other of set) {
      if (id < other) links.push({ source: id, target: other });
    }
  }
  links.sort((a, b) => compareStrings(a.source, b.source) || compareStrings(a.target, b.target));

  const folders = [...new Set(nodes.map((n) => n.folder))].sort(compareStrings);
  const tags = [...new Set(nodes.flatMap((n) => n.tags))].sort(compareStrings);

  return { nodes, links, folders, tags };
}
