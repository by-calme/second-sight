// The pointer-over-object helpers: a hover latch that closes only after the pointer has been away a while, and a
// convex hull with a point-in-hull test. The owl uses them.

/**
 * The hover latch: open as soon as the pointer is over the object, close only once it has been away for
 * `delay` ms, so it never flickers at the object's edge.
 */
export function createFanLatch(delay: number): { update(inside: boolean, now: number): boolean; readonly open: boolean; force(open: boolean): void } {
  let open = false;
  let away = -1;
  return {
    update(inside, now) {
      if (inside) {
        open = true;
        away = -1;
      } else if (open) {
        if (away < 0) away = now;
        if (now - away >= delay) {
          open = false;
          away = -1;
        }
      }
      return open;
    },
    get open() {
      return open;
    },
    force(next) {
      open = next;
      away = -1;
    },
  };
}

/** The convex hull of 2-D points (monotone chain), counter-clockwise in a y-down frame's terms. */
export function convexHull(points: readonly (readonly [number, number])[]): [number, number][] {
  const p = points.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])).map((q) => [q[0], q[1]] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: number[], a: number[], b: number[]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Is (x, y) inside a convex hull from convexHull? */
export function insideHull(hull: readonly (readonly [number, number])[], x: number, y: number): boolean {
  if (hull.length < 3) return false;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
  }
  return true;
}
