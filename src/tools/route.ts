// Shortest route between two notes over undirected links. No "obsidian" import.
import type { GraphData } from "../graph-data";

// Own copy of the adjacency builder from neighbors.ts: a relative value import would need a
// ".ts" extension, which tsconfig (outside this task) does not allow.
const cache = new WeakMap<GraphData, Map<string, string[]>>();

function adjacencyOf(graph: GraphData): Map<string, string[]> {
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

/**
 * BFS from `from`. Neighbour lists are sorted and the queue is FIFO, so the first parent found
 * for each node gives the string-smallest shortest route.
 */
export function shortestRoute(graph: GraphData, from: string, to: string): string[] | null {
  const adj = adjacencyOf(graph);
  if (!adj.has(from) || !adj.has(to)) return null;
  if (from === to) return [from];

  const parent = new Map<string, string>();
  const seen = new Set<string>([from]);
  let frontier = [from];
  while (frontier.length && !seen.has(to)) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const other of adj.get(node)!) {
        if (seen.has(other)) continue;
        seen.add(other);
        parent.set(other, node);
        next.push(other);
      }
    }
    frontier = next;
  }
  if (!seen.has(to)) return null;

  const route = [to];
  for (let at = to; at !== from; ) {
    at = parent.get(at)!;
    route.push(at);
  }
  return route.reverse();
}
