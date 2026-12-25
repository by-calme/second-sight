// Deterministic orbit layout: folders become arcs and sectors on concentric rings, the biggest
// on the inner ones. Root notes circle the core. No simulation.
import type { GraphData } from "../graph-data";
import type { RegionAnchor, Vec3 } from "./contract";
import { gauss, streamFor, type VaultDesign } from "./seed";
import { CORE_GREY, regionGrey } from "./galaxy-theme";

/** The disc is this much wider in x than in z (all radii below are in the unstretched disc). */
export const STRETCH = 1.18;
export const SPHERE = 0.092; // core sphere radius, in galaxy radii
export const ROOT_ORBIT = 0.21;
const INNER = 0.34;
const OUTER = 0.95;
const TAU = 2 * Math.PI;

export interface Region {
  folder: string;
  count: number;
  /** Radial band in world units, and the angle range (a1 > a0) in radians. */
  r0: number;
  r1: number;
  a0: number;
  a1: number;
}

export interface Layout {
  radius: number;
  positions: Float32Array;
  sizes: Float32Array; // dot diameter, world units
  bright: Float32Array; // per-note brightness, 0..1.2
  fieldDegree: Int32Array;
  isRoot: Uint8Array;
  linkPairs: Int32Array; // 2 node indices per link
  /** Index into regions for each node; -1 = the core. */
  regionIndex: Int32Array;
  /** Ring radii in world units, inner first. */
  rings: number[];
  regions: Region[];
  anchors: RegionAnchor[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export const onDisc = (r: number, a: number, y = 0): Vec3 => [r * Math.cos(a) * STRETCH, y, r * Math.sin(a)];

export function computeLayout(graph: GraphData, design: VaultDesign): Layout {
  const { nodes, links } = graph;
  const n = nodes.length;
  const R = 100 * Math.max(1, Math.sqrt(n / 300));

  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const pairs: number[] = [];
  for (const l of links) {
    const a = index.get(l.source);
    const b = index.get(l.target);
    if (a !== undefined && b !== undefined) pairs.push(a, b);
  }

  const members = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    const list = members.get(node.folder);
    if (list) list.push(i);
    else members.set(node.folder, [i]);
  });
  const rootCount = members.get("")?.length ?? 0;
  const folderTotal = members.size - (members.has("") ? 1 : 0);
  const hasCore = folderTotal >= 2 && rootCount <= 0.4 * n;

  const isRoot = new Uint8Array(n);
  if (hasCore) nodes.forEach((node, i) => (isRoot[i] = node.folder === "" ? 1 : 0));

  const fieldDegree = new Int32Array(n);
  for (let k = 0; k < pairs.length; k += 2) {
    const a = pairs[k];
    const b = pairs[k + 1];
    if (!isRoot[b]) fieldDegree[a]++;
    if (!isRoot[a]) fieldDegree[b]++;
  }

  const K = design.rings + Math.round(Math.log2(Math.max(1, n / 300)) * 1.6);
  const rings = Array.from({ length: K }, (_, k) => (INNER + (OUTER - INNER) * (k / (K - 1)) ** design.spacing) * R);
  const step = ((OUTER - INNER) / (K - 1)) * R;

  // Biggest folders first. Each band of rings is shared by the folders that fill it: a big
  // folder takes a sector over several rings, small ones share one ring as separate arcs.
  const folders = [...members.keys()]
    .filter((f) => !hasCore || f !== "")
    .sort((a, b) => members.get(b)!.length - members.get(a)!.length || (a < b ? -1 : a > b ? 1 : 0));
  const total = folders.reduce((sum, f) => sum + members.get(f)!.length, 0);
  const radiusSum = rings.reduce((a, b) => a + b, 0);
  const share = rings.map((r) => (total * r) / radiusSum);

  const bands: { first: number; last: number; folders: string[] }[] = [];
  let ring = 0;
  let f = 0;
  while (f < folders.length && ring < K) {
    const band = { first: ring, last: ring, folders: [folders[f]] };
    let count = members.get(folders[f++])!.length;
    let room = share[ring];
    while (count > room * 1.4 && band.last < K - 1) room += share[++band.last];
    while (f < folders.length && count < room * 0.85) {
      count += members.get(folders[f])!.length;
      band.folders.push(folders[f++]);
    }
    ring = band.last + 1;
    bands.push(band);
  }
  if (bands.length) {
    const tail = bands[bands.length - 1];
    tail.folders.push(...folders.slice(f)); // out of rings
    tail.last = K - 1; // out of folders: the last band takes what is left
  }

  const positions = new Float32Array(n * 3);
  const sizes = new Float32Array(n);
  const bright = new Float32Array(n);
  const regionIndex = new Int32Array(n).fill(-1);
  const regions: Region[] = [];

  bands.forEach((band, b) => {
    const weights = band.folders.map((name) => members.get(name)!.length + 2.5);
    const sum = weights.reduce((a, c) => a + c, 0);
    const gap = Math.min(0.2, (0.35 * TAU) / band.folders.length);
    const usable = TAU - gap * band.folders.length;
    let angle = design.phase + b * 2.39996; // golden angle: the gaps never line up
    const ringList = rings.slice(band.first, band.last + 1);
    const ringSum = ringList.reduce((a, c) => a + c, 0);
    // Wide bands of dense vaults spread off their rings, so they read as a belt, not as beads.
    const spread = clamp((band.folders.reduce((a, c) => a + members.get(c)!.length, 0) / ringSum) * 0.9, 0.022, 0.24) * step;

    band.folders.forEach((folder, j) => {
      const list = members.get(folder)!;
      const span = (usable * weights[j]) / sum;
      const a0 = angle;
      angle += span + gap;
      const id = regions.length;
      regions.push({ folder, count: list.length, r0: ringList[0] - step / 2, r1: ringList[ringList.length - 1] + step / 2, a0, a1: a0 + span });

      // A stable shuffle, so adding a note barely moves the others.
      const order = list.map((i) => ({ i, key: streamFor(design.seed, nodes[i].id)() })).sort((p, q) => p.key - q.key);
      let at = 0;
      let covered = 0;
      ringList.forEach((r, k) => {
        covered += r;
        const end = k === ringList.length - 1 ? order.length : Math.round((order.length * covered) / ringSum);
        const here = order.slice(at, end);
        at = end;
        here.forEach(({ i }, m) => {
          const rnd = streamFor(design.seed, `${nodes[i].id}#`);
          const slot = span / here.length;
          const a = a0 + slot * (m + 0.5 + (rnd() - 0.5) * 0.75);
          const rr = r + clamp(gauss(rnd), -2, 2) * spread;
          positions.set(onDisc(rr, a, clamp(gauss(rnd), -2, 2) * 0.004 * R), i * 3);
          regionIndex[i] = id;
        });
      });
    });
  });

  const rootList = hasCore ? (members.get("") ?? []) : [];
  rootList.forEach((i, k) => {
    const rnd = streamFor(design.seed, nodes[i].id);
    const spread = rootList.length <= 28;
    const a = spread ? design.phase + (TAU * k) / rootList.length : rnd() * TAU;
    const rr = ROOT_ORBIT * R * (spread ? 1 : 0.85 + rnd() * 0.4);
    positions.set(onDisc(rr, a), i * 3);
  });

  nodes.forEach((node, i) => {
    const deg = isRoot[i] ? node.degree : fieldDegree[i];
    const k = streamFor(design.seed, `${node.id}*`)();
    sizes[i] = isRoot[i] ? clamp(1.6 + 0.09 * Math.sqrt(deg), 1.6, 2.4) : clamp(1.25 + 0.22 * Math.sqrt(deg), 1.25, 2.1);
    bright[i] = isRoot[i] ? 1 : deg === 0 ? 0.62 + 0.15 * k : 0.82 + 0.18 * k;
  });

  const anchors: RegionAnchor[] = regions.map((region, i) => ({
    folder: region.folder,
    label: region.folder === "" ? "Root" : region.folder,
    count: region.count,
    color: regionGrey(i),
    position: onDisc(region.r1, (region.a0 + region.a1) / 2, 0.02 * R),
  }));
  if (hasCore && rootCount > 0) {
    anchors.unshift({ folder: "", label: "Core", count: rootCount, color: CORE_GREY, position: [0, 0.14 * R, 0] });
  }

  return { radius: R, positions, sizes, bright, fieldDegree, isRoot, linkPairs: Int32Array.from(pairs), regionIndex, rings, regions, anchors };
}
