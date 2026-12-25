// Links run like bus lines: they follow the orbits (angle and radius interpolated separately),
// and spokes to root notes go straight in.
import { STRETCH, type Layout } from "./layout";

export const enum LinkKind {
  Inside,
  Between,
  Root,
}

const SEGMENTS = [8, 18, 1];
const ALPHA = [0.2, 0.044, 0.038];

export function linkKind(layout: Layout, folders: string[], a: number, b: number): LinkKind {
  if (layout.isRoot[a] || layout.isRoot[b]) return LinkKind.Root;
  return folders[a] === folders[b] ? LinkKind.Inside : LinkKind.Between;
}

/** Calls emit once per segment of the route from note a to note b. */
export function eachSegment(
  layout: Layout,
  kind: LinkKind,
  a: number,
  b: number,
  emit: (p: number[], q: number[]) => void,
  segments = SEGMENTS[kind],
): void {
  const P = layout.positions;
  const ax = P[a * 3] / STRETCH;
  const ay = P[a * 3 + 1];
  const az = P[a * 3 + 2];
  const bx = P[b * 3] / STRETCH;
  const by = P[b * 3 + 1];
  const bz = P[b * 3 + 2];
  const ra = Math.hypot(ax, az);
  const rb = Math.hypot(bx, bz);
  const start = Math.atan2(az, ax);
  const turn = Math.atan2(Math.sin(Math.atan2(bz, bx) - start), Math.cos(Math.atan2(bz, bx) - start));
  let prev = [P[a * 3], ay, az];
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    let next: number[];
    if (kind === LinkKind.Root) {
      next = [(ax + (bx - ax) * t) * STRETCH, ay + (by - ay) * t, az + (bz - az) * t];
    } else {
      const s = t * t * (3 - 2 * t);
      // Long hops dip inward, so they read as routes and do not smear along one orbit.
      const r = (ra + (rb - ra) * s) * (1 - 0.2 * Math.sin(Math.PI * t) * Math.min(1, Math.abs(turn) / 2));
      const angle = start + turn * t;
      next = [r * Math.cos(angle) * STRETCH, ay + (by - ay) * t, r * Math.sin(angle)];
    }
    emit(prev, next);
    prev = next;
  }
}

export interface LinkBuffers {
  position: Float32Array;
  alpha: Float32Array;
  /** Vertex count of each link, and its resting alpha before filtering. */
  ranges: { start: number; count: number; rest: number }[];
}

export function buildLinks(layout: Layout, folders: string[]): LinkBuffers {
  const pairs = layout.linkPairs;
  const L = pairs.length / 2;
  const density = Math.min(1, Math.max(0.2, Math.sqrt(400 / Math.max(1, L))));
  const kinds: LinkKind[] = [];
  let vertices = 0;
  for (let k = 0; k < L; k++) {
    const kind = linkKind(layout, folders, pairs[k * 2], pairs[k * 2 + 1]);
    kinds.push(kind);
    vertices += SEGMENTS[kind] * 2;
  }
  const out: LinkBuffers = { position: new Float32Array(vertices * 3), alpha: new Float32Array(vertices), ranges: [] };
  let v = 0;
  for (let k = 0; k < L; k++) {
    const rest = ALPHA[kinds[k]] * density;
    const start = v;
    eachSegment(layout, kinds[k], pairs[k * 2], pairs[k * 2 + 1], (p, q) => {
      for (const point of [p, q]) {
        out.position.set(point, v * 3);
        out.alpha[v++] = rest;
      }
    });
    out.ranges.push({ start, count: v - start, rest });
  }
  return out;
}
