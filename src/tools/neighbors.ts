// Pure graph queries shared by the tools. No "obsidian" import.
import type { GraphData } from "../graph-data";

const cache = new WeakMap<GraphData, Map<string, string[]>>();

/** Undirected adjacency per node id, each list sorted in string order. Cached per GraphData object. */
export function adjacencyOf(graph: GraphData): Map<string, string[]> {
  let map = cache.get(graph);
  if (!map) {
    map = new Map(graph.nodes.map((n) => [n.id, [] as string[]]));
    for (const { source, target } of graph.links) {
      map.get(source)?.push(target);
      map.get(target)?.push(source);
    }
    for (const list of map.values()) list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    cache.set(graph, map);
  }
  return map;
}

/** Notes within `depth` hops of `id` (0 = the note itself). Unknown id gives an empty Map. */
export function neighbors(graph: GraphData, id: string, depth: 1 | 2): Map<string, number> {
  const adj = adjacencyOf(graph);
  const hops = new Map<string, number>();
  if (!adj.has(id)) return hops;
  hops.set(id, 0);
  let frontier = [id];
  for (let d = 1; d <= depth; d++) {
    const next: string[] = [];
    for (const from of frontier) {
      for (const to of adj.get(from)!) {
        if (hops.has(to)) continue;
        hops.set(to, d);
        next.push(to);
      }
    }
    frontier = next;
  }
  return hops;
}
