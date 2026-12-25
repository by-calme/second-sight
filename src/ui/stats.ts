// Pure HUD numbers, derived from the graph.
import type { GraphData, GraphNode } from "../graph-data";

export const ACTIVITY_DAYS = 14;

/** The most recently modified notes; notes with no known time are left out. */
export function recentNotes(graph: GraphData, limit = 6): GraphNode[] {
  return graph.nodes
    .filter((n) => n.mtime > 0)
    .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** "now", "17m", "3h", "2d". A time in the future (clock skew, sync) reads as now. */
export function relativeTime(mtime: number, now: number): string {
  const minutes = Math.floor((now - mtime) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const startOfDay = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/** Notes last modified on each of the last 14 local days, oldest first, today last. */
export function activity(graph: GraphData, now: number): number[] {
  const days = new Array<number>(ACTIVITY_DAYS).fill(0);
  const today = startOfDay(now);
  for (const n of graph.nodes) {
    if (n.mtime <= 0) continue;
    // Rounding absorbs the 23 and 25 hour days at clock changes.
    const ago = Math.max(0, Math.round((today - startOfDay(n.mtime)) / 86_400_000));
    if (ago < ACTIVITY_DAYS) days[ACTIVITY_DAYS - 1 - ago]++;
  }
  return days;
}

export function vaultStats(graph: GraphData): [label: string, value: number][] {
  return [
    ["Notes", graph.nodes.length],
    ["Links", graph.links.length],
    ["Folders", graph.folders.filter((f) => f !== "").length],
    ["Tags", graph.tags.length],
    ["Orphans", graph.nodes.filter((n) => n.degree === 0).length],
  ];
}
