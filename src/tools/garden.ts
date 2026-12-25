// Vault "garden" report: orphans, dead ends, isolated notes, hubs and broken links. No "obsidian" import.
import type { GraphData, VaultSnapshot } from "../graph-data";

export interface BrokenLink {
  source: string; // note id
  target: string; // link text as written
}

export interface GardenReport {
  orphans: string[]; // notes that no OTHER note links to (no backlinks). Sorted ids.
  deadEnds: string[]; // notes with no outgoing link to another note in the graph. Sorted ids.
  isolated: string[]; // notes with degree 0 (also listed in orphans and deadEnds). Sorted ids.
  hubs: string[]; // degree >= max(8, ceil(mean + 2 * standard deviation)). Sorted by degree desc, then id.
  broken: BrokenLink[]; // one per (source, target) pair, sorted by source then target.
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function gardenReport(snapshot: VaultSnapshot, graph: GraphData): GardenReport {
  const ids = new Set(graph.nodes.map((n) => n.id));

  // Directed, de-duplicated, ignoring self-links and targets that are not notes (attachments).
  const hasBacklink = new Set<string>();
  const hasOutgoing = new Set<string>();
  for (const [source, targets] of Object.entries(snapshot.resolvedLinks)) {
    if (!ids.has(source)) continue;
    for (const target of Object.keys(targets)) {
      if (target === source || !ids.has(target)) continue;
      hasOutgoing.add(source);
      hasBacklink.add(target);
    }
  }

  const orphans = graph.nodes.filter((n) => !hasBacklink.has(n.id)).map((n) => n.id);
  const deadEnds = graph.nodes.filter((n) => !hasOutgoing.has(n.id)).map((n) => n.id);
  const isolated = graph.nodes.filter((n) => n.degree === 0).map((n) => n.id);

  let hubs: string[] = [];
  if (graph.nodes.length > 0) {
    const mean = graph.nodes.reduce((sum, n) => sum + n.degree, 0) / graph.nodes.length;
    const variance = graph.nodes.reduce((sum, n) => sum + (n.degree - mean) ** 2, 0) / graph.nodes.length;
    const threshold = Math.max(8, Math.ceil(mean + 2 * Math.sqrt(variance)));
    hubs = graph.nodes
      .filter((n) => n.degree >= threshold)
      .sort((a, b) => b.degree - a.degree || cmp(a.id, b.id))
      .map((n) => n.id);
  }

  const seen = new Set<string>();
  const broken: BrokenLink[] = [];
  for (const [source, texts] of Object.entries(snapshot.unresolvedLinks ?? {})) {
    if (!ids.has(source)) continue;
    for (const target of Object.keys(texts)) {
      const key = `${source}\u0000${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      broken.push({ source, target });
    }
  }
  broken.sort((a, b) => cmp(a.source, b.source) || cmp(a.target, b.target));

  return { orphans, deadEnds, isolated, hubs, broken };
}
