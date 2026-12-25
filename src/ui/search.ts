// Pure search logic: no DOM, no three, so it can be unit-tested in Node.
import type { GraphData, GraphNode } from "../graph-data";

/** Lower case, with one form for accented letters (macOS file names arrive decomposed). */
export const fold = (text: string): string => text.normalize("NFC").toLowerCase();

export interface SearchEntry {
  node: GraphNode;
  name: string; // folded
}

export const searchIndex = (nodes: GraphNode[]): SearchEntry[] => nodes.map((node) => ({ node, name: fold(node.name) }));

/** All characters of `query` appear in `name`, in order. Whole code points, so emoji stay whole. */
function inOrder(name: string, chars: string[]): boolean {
  let from = 0;
  for (const c of chars) {
    const at = name.indexOf(c, from);
    if (at < 0) return false;
    from = at + c.length;
  }
  return true;
}

/** Matching note ids: prefix, then infix, then in-order characters; ties go to the higher degree. */
export function matchNotes(index: SearchEntry[], query: string): string[] {
  const q = fold(query.trim());
  if (!q) return [];
  const chars = Array.from(q);
  const tiers: GraphNode[][] = [[], [], []];
  for (const { node, name } of index) {
    if (q.length > name.length) continue;
    const at = name.indexOf(q);
    if (at === 0) tiers[0].push(node);
    else if (at > 0) tiers[1].push(node);
    else if (inOrder(name, chars)) tiers[2].push(node);
  }
  return tiers.flatMap((tier) => tier.sort((a, b) => b.degree - a.degree).map((n) => n.id));
}

const adjacency = new WeakMap<GraphData, Map<string, string[]>>();

function neighboursOf(graph: GraphData): Map<string, string[]> {
  let map = adjacency.get(graph);
  if (!map) {
    map = new Map(graph.nodes.map((n) => [n.id, [] as string[]]));
    for (const { source, target } of graph.links) {
      const a = map.get(source);
      const b = map.get(target);
      if (!a || !b) continue;
      a.push(target);
      b.push(source);
    }
    adjacency.set(graph, map);
  }
  return map;
}

/**
 * Shortest path over links from any root note (folder '') to each target: ids from the core
 * note to the target, in target order. Targets with no path to the core are left out.
 */
export function pathsFromCore(graph: GraphData, targets: string[]): string[][] {
  if (!targets.length) return [];
  const next = neighboursOf(graph);
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const n of graph.nodes) {
    if (n.folder !== "") continue;
    parent.set(n.id, null);
    queue.push(n.id);
  }
  const wanted = new Set(targets.filter((id) => next.has(id) && !parent.has(id)));
  for (let head = 0; head < queue.length && wanted.size; head++) {
    const from = queue[head];
    for (const to of next.get(from)!) {
      if (parent.has(to)) continue;
      parent.set(to, from);
      wanted.delete(to);
      queue.push(to);
    }
  }
  const paths: string[][] = [];
  for (const target of targets) {
    if (!parent.has(target)) continue;
    const path: string[] = [];
    for (let at: string | null = target; at !== null; at = parent.get(at)!) path.push(at);
    paths.push(path.reverse());
  }
  return paths;
}
