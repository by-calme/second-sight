// The Galaxy renderer: a restrained HUD view of the vault. Draws on demand; see
// design/CONCEPTS.md for the look. No post-processing.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { GraphData } from "../graph-data";
import { createBackdrop } from "./backdrop";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint } from "./contract";
import { createEffects, FALL, MAX_ARRIVALS, PULSE, type Arrival } from "./effects";
import { computeLayout, onDisc, SPHERE, STRETCH, type Layout } from "./layout";
import { createMarks } from "./marks";
import { buildLinks, eachSegment, linkKind, type LinkBuffers } from "./links";
import { createPaths } from "./paths";
import { vaultDesign } from "./seed";
import { linkFragment, linkVertex, noteFragment, noteVertex, sphereFragment, sphereVertex } from "./shaders";
import { BACKGROUND, HUD_GREYS, palette, STATE } from "./galaxy-theme";
import { linear, type RGB } from "./theme";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const CORE_HIT = 0.23; // core radius for pickRegion, in galaxy radii
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const CALM_SPEED = 0.4;
const GROW = 0.6; // seconds for a new link to draw itself
const STAGGER = 0.04; // between several notes arriving at once
const LONG_AGO = -1000;
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out

export const createRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }): GraphRenderer => {
  let level: MotionLevel = motion ?? (reducedMotion ? "off" : "full");
  const design = vaultDesign(seedKey);
  const colors = palette(design);

  const gl = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", alpha: transparent, premultipliedAlpha: true });
  const win = container.ownerDocument.defaultView ?? window; // the tab may be in its own window
  const dpr = Math.min(win.devicePixelRatio || 1, 2);
  gl.setPixelRatio(dpr);
  gl.setClearColor(transparent ? 0x000000 : BACKGROUND, transparent ? 0 : 1);
  const canvas = gl.domElement;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  container.appendChild(canvas);
  // The overlay's blue-grey text and orange accent would be the only colour left: make them neutral.
  // (The floating panel has no overlay and keeps its own.)
  const restore = transparent ? [] : Object.keys(HUD_GREYS).map((name) => [name, container.style.getPropertyValue(name)] as const);
  if (!transparent) for (const [name, value] of Object.entries(HUD_GREYS)) container.style.setProperty(name, value);
  // styles.css greys the overlay's remaining near-black plates under this class.
  const hadClass = container.classList.contains("ng-galaxy");
  if (!transparent) container.classList.add("ng-galaxy");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 1, 1500);

  // uTime is the ambient clock (dust, breathing), uNow the effect clock (arrivals, asteroids).
  const view = { uScale: { value: 1 }, uDpr: { value: dpr }, uTime: { value: 0 } };
  const uNow = { value: 0 };
  const vec = (c: RGB): { value: THREE.Vector3 } => ({ value: new THREE.Vector3(...c) });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: noteVertex,
    fragmentShader: noteFragment,
    uniforms: {
      uScale: view.uScale,
      uDpr: view.uDpr,
      uTime: view.uTime,
      uNow,
      uCenterDist: { value: 1 },
      uRadius: { value: 100 },
      uHoverRegion: { value: NONE },
      uHoverMix: { value: 0 },
      uSearch: { value: 0 },
      uNote: vec(colors.note),
      uRoot: vec(colors.root),
      uAccent: vec(colors.accent),
      uHover: vec(STATE.hover),
      uDimmed: vec(STATE.dimmed),
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const linkMaterial = new THREE.ShaderMaterial({
    vertexShader: linkVertex,
    fragmentShader: linkFragment,
    uniforms: { uColor: vec(colors.link), uFade: { value: 1 }, uNow },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sphereMaterial = new THREE.ShaderMaterial({
    vertexShader: sphereVertex,
    fragmentShader: sphereFragment,
    uniforms: { uRadius: { value: 1 }, uGlow: { value: 0 }, uRim: vec(colors.root) },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const highlightMaterial = new LineMaterial({
    linewidth: 1.1,
    vertexColors: true,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const backdrop = createBackdrop(gl, design, view, transparent);
  const paths = createPaths(view.uDpr);
  paths.setStill(level === "off");
  const effects = createEffects(view.uDpr);
  effects.reset(0, level);
  const marks = createMarks(view, uNow, colors.accent, [0.84, 0.84, 0.84]);
  scene.add(backdrop.group, paths.group, effects.group, marks.object);

  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const sphere = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.8), sphereMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: LineSegments2 | null = null;
  let outline: LineSegments2 | null = null;
  for (const [object, order] of [[links, -6], [sphere, -4], [stars, 0]] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
    scene.add(object);
  }

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: Layout = computeLayout(graph, design);
  let folders: string[] = [];
  let linkData: LinkBuffers = buildLinks(layout, folders);
  let neighbours: number[][] = [];
  // Region hover eases in and out: from, to and start time of the mix.
  let fade = { from: 0, to: 0, start: 0 };
  let regionShown: boolean[] = [];
  let hoveredRegion: string | null = null;
  let pathIds: string[][] = [];
  const index = new Map<string, number>();
  let filter: ReadonlySet<string> | null = null;
  let focus: ReadonlyMap<string, number> | null = null;
  // Notes easing to new places after the vault changed, over the arrival time.
  let glide: { from: Float32Array; to: Float32Array; start: number; moved: number[]; links: number[] } | null = null;
  let shownHover: number | undefined;
  let shownSelected: number | undefined;
  let hovered: string | null = null;
  let selected: string | null = null;

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let drawn = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();
  // Arrivals in progress. They outlive a setData, so a second edit does not cut them off.
  let arrivals: Arrival[] = [];
  const growing = new Map<string, { start: number; reversed: boolean }>(); // link key -> drawing
  let received = false; // the UI's first setData never animates
  let linkKeys = new Set<string>();
  const linkKey = (a: string, b: string): string => (a < b ? `${a}\n${b}` : `${b}\n${a}`);
  const where = new THREE.Vector3();
  const positionOf = (id: string): THREE.Vector3 | null => {
    const i = index.get(id);
    return i === undefined || !visible(i) ? null : where.fromArray(layout.positions, i * 3);
  };

  const visible = (i: number): boolean =>
    (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  /** False while a new note is still falling into place. */
  const landed = (i: number): boolean => !arrivals.some((a) => a.id === graph.nodes[i].id && uNow.value < a.start + FALL);

  /* ---------------------------------------------------------------- state */

  function paintStars(): void {
    const flags = stars.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
    if (!flags) return;
    const h = hovered === null ? undefined : index.get(hovered);
    const hoverIndex = h !== undefined && visible(h) ? h : undefined;
    const near = new Set(hoverIndex === undefined ? [] : neighbours[hoverIndex]);
    const s = selected === null ? undefined : index.get(selected);
    const strength = stars.geometry.getAttribute("aFocus") as THREE.BufferAttribute;
    graph.nodes.forEach((_, i) => {
      let state = 0;
      if (!visible(i)) state = 4;
      else if (hoverIndex !== undefined) state = i === hoverIndex ? 1 : near.has(i) ? 2 : i === s ? 0 : 3;
      flags.setXY(i, state, i === s && state !== 4 ? 1 : 0);
      strength.setX(i, weight(i));
    });
    flags.needsUpdate = strength.needsUpdate = true;
    linkMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.35;
    shownHover = hoverIndex;
    shownSelected = s;
    rebuildHighlight(hoverIndex, s);
    marks.paint((i) => ({
      hot: visible(i) && (i === hoverIndex || i === s),
      dim: !visible(i) ? 0.1 : (flags.getX(i) === 3 ? 0.45 : 1) * weight(i) * (paths.active ? 0.45 : 1),
    }));
    dirty = true;
  }

  function paintLinks(): void {
    const alpha = links.geometry.getAttribute("aAlpha") as THREE.BufferAttribute | undefined;
    if (!alpha) return;
    const pairs = layout.linkPairs;
    linkData.ranges.forEach((range, k) => {
      const shown = visible(pairs[k * 2]) && visible(pairs[k * 2 + 1]);
      const strength = shown ? Math.min(weight(pairs[k * 2]), weight(pairs[k * 2 + 1])) : 0.1;
      linkData.alpha.fill(range.rest * strength, range.start, range.start + range.count);
    });
    alpha.needsUpdate = true;
  }

  function dropHighlight(): void {
    if (!highlight) return;
    scene.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function segments(positions: number[], colorList: number[], order: number): LineSegments2 {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    geometry.setColors(colorList);
    const object = new LineSegments2(geometry, highlightMaterial);
    object.renderOrder = order;
    object.frustumCulled = false;
    scene.add(object);
    return object;
  }

  function rebuildHighlight(h: number | undefined, s: number | undefined): void {
    dropHighlight();
    const positions: number[] = [];
    const colorList: number[] = [];
    const add = (from: number, rgb: RGB, alpha: number, skip: number | undefined): void => {
      if (!visible(from) || !landed(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o) && landed(o));
      if (others.length > MAX_HIGHLIGHT) {
        others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      }
      // Many links at once are drawn quieter.
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      const [r, g, b] = linear(rgb).map((c) => c * a);
      for (const other of others) {
        eachSegment(layout, linkKind(layout, folders, from, other), from, other, (p, q) => {
          positions.push(...p, ...q);
          colorList.push(r, g, b, r, g, b);
        });
      }
    };
    if (s !== undefined) add(s, colors.accent, 0.5, h);
    if (h !== undefined) add(h, STATE.hover, 0.7, undefined);
    if (positions.length) highlight = segments(positions, colorList, -5);
  }

  /** A fine bracket along the outer and inner edge of the hovered cluster. */
  function rebuildOutline(region: number): void {
    if (outline) {
      scene.remove(outline);
      outline.geometry.dispose();
      outline = null;
    }
    const r = layout.regions[region];
    if (!r) return;
    const positions: number[] = [];
    const colorList: number[] = [];
    const push = (p: number[], q: number[], alpha: number): void => {
      positions.push(...p, ...q);
      const c = linear(colors.root).map((v) => v * alpha);
      colorList.push(...c, ...c);
    };
    const inset = 0.012 * layout.radius;
    const steps = Math.max(8, Math.ceil((r.a1 - r.a0) * 24));
    for (const [radius, alpha] of [[r.r1 - inset, 0.2], [r.r0 + inset, 0.1]]) {
      for (let i = 0; i < steps; i++) {
        const at = (k: number): number[] => onDisc(radius, r.a0 + ((r.a1 - r.a0) * k) / steps);
        push(at(i), at(i + 1), alpha);
      }
    }
    for (const angle of [r.a0, r.a1]) {
      push(onDisc(r.r1 - inset, angle), onDisc(r.r1 - 0.045 * layout.radius, angle), 0.2);
    }
    outline = segments(positions, colorList, -5);
  }

  /** Which regions still have a visible note (dimmed notes do not count for hit tests). */
  function paintRegions(): void {
    regionShown = layout.regions.map(() => false);
    graph.nodes.forEach((_, i) => {
      const r = layout.regionIndex[i];
      if (r >= 0 && visible(i)) regionShown[r] = true;
    });
  }

  function hoverMix(now: number): number {
    const x = level === "off" ? 1 : Math.min(1, Math.max(0, (now - fade.start) / HOVER_MS));
    return fade.from + (fade.to - fade.from) * (1 - (1 - x) ** 3);
  }

  function paintEmphasis(): void {
    const region = hoveredRegion === null ? -1 : layout.regions.findIndex((r) => r.folder === hoveredRegion);
    // '' is the core unless the vault has no core and root is an ordinary region.
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : hoveredRegion === "" ? -1 : NONE;
    const now = performance.now();
    // While fading out, the old region stays in the uniform so it can ease back.
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    fade = { from: hoverMix(now), to: value === NONE ? 0 : 1, start: now };
    sphereMaterial.uniforms.uGlow.value = value === -1 ? 1 : 0;
    backdrop.setDim(value >= 0 ? 0.7 : 1);
    rebuildOutline(value);
    dirty = true;
  }

  function paintPaths(): void {
    const onPath = stars.geometry.getAttribute("aPath") as THREE.BufferAttribute | undefined;
    const resolved = pathIds.map((path) => path.map((id) => index.get(id)).filter((i): i is number => i !== undefined));
    if (onPath) {
      (onPath.array as Float32Array).fill(0);
      for (const path of resolved) for (const i of path) onPath.array[i] = Math.max(1, onPath.array[i]);
      for (const path of resolved) if (path.length) onPath.array[path[path.length - 1]] = 2;
      onPath.needsUpdate = true;
    }
    paths.set(layout, folders, resolved.filter((path) => path.length > 0));
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  /** Note which notes and links are new since the last data, and schedule their animations. */
  function findArrivals(next: GraphData, initial: boolean): void {
    const keys = new Set(next.links.map((l) => linkKey(l.source, l.target)));
    const before = linkKeys;
    linkKeys = keys;
    if (initial || level === "off") return;
    const fresh = next.nodes.filter((n) => !index.has(n.id)).map((n) => n.id);
    if (fresh.length > MAX_ARRIVALS) return;
    const now = uNow.value;
    fresh.forEach((id, k) => arrivals.push({ id, start: now + k * STAGGER }));
    arrivals = arrivals.slice(-MAX_ARRIVALS);
    const lands = new Map(arrivals.map((a) => [a.id, a.start + FALL]));
    for (const l of next.links) {
      const key = linkKey(l.source, l.target);
      if (before.has(key)) continue;
      const s = lands.get(l.source);
      const t = lands.get(l.target);
      // Draw towards the newcomer, once it has landed.
      growing.set(key, { start: Math.max(now, s ?? now, t ?? now), reversed: s !== undefined && t === undefined });
    }
  }

  /** Per-vertex drawing order of each link: the way along it, and when it starts. */
  function growth(): Float32Array {
    const out = new Float32Array((linkData.position.length / 3) * 2);
    const pairs = layout.linkPairs;
    linkData.ranges.forEach((range, k) => {
      const g = growing.get(linkKey(graph.nodes[pairs[k * 2]].id, graph.nodes[pairs[k * 2 + 1]].id));
      for (let j = 0; j < range.count; j++) {
        const t = (Math.floor(j / 2) + (j % 2)) / (range.count / 2);
        out[(range.start + j) * 2] = g ? (g.reversed ? 1 - t : t) : 0;
        out[(range.start + j) * 2 + 1] = g ? g.start : LONG_AGO;
      }
    });
    return out;
  }

  function setData(next: GraphData, initial = false): void {
    if (disposed) return;
    findArrivals(next, initial);
    const before = { index: new Map(index), positions: layout.positions };
    graph = next;
    layout = computeLayout(graph, design);
    glide = null;
    const moved: number[] = [];
    const to = layout.positions.slice();
    if (!initial && level !== "off") {
      graph.nodes.forEach((node, i) => {
        const was = before.index.get(node.id);
        if (was === undefined) return;
        const old = before.positions.subarray(was * 3, was * 3 + 3);
        if (old.every((v, c) => Math.abs(v - to[i * 3 + c]) < 0.01)) return;
        layout.positions.set(old, i * 3);
        moved.push(i);
      });
    }
    folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }

    const n = graph.nodes.length;
    // Only real hubs breathe: roughly the top twentieth.
    const degrees = [...layout.fieldDegree].sort((a, b) => b - a);
    const hub = Math.max(5, degrees[Math.floor(n / 20)] ?? 0);
    const starGeometry = new THREE.BufferGeometry();
    const attribute = (name: string, array: Float32Array, size: number): void => {
      starGeometry.setAttribute(name, new THREE.BufferAttribute(array, size));
    };
    attribute("position", layout.positions, 3);
    attribute("aSize", layout.sizes, 1);
    attribute("aBright", layout.bright, 1);
    attribute("aFlags", new Float32Array(n * 2), 2);
    attribute("aFocus", new Float32Array(n).fill(1), 1);
    attribute("aRegion", Float32Array.from(layout.regionIndex), 1);
    attribute("aPath", new Float32Array(n), 1);
    const lands = new Map(arrivals.map((a) => [a.id, a.start + FALL]));
    attribute("aLand", Float32Array.from(graph.nodes, (node) => lands.get(node.id) ?? LONG_AGO), 1);
    attribute("aHub", Float32Array.from(layout.fieldDegree, (d) => (d >= hub ? 1 : 0)), 1);
    stars.geometry.dispose();
    stars.geometry = starGeometry;

    linkData = buildLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    linkGeometry.setAttribute("aGrow", new THREE.BufferAttribute(growth(), 2));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    if (moved.length) {
      const set = new Set(moved);
      const pairs = layout.linkPairs;
      const touched = linkData.ranges.map((_, k) => k).filter((k) => set.has(pairs[k * 2]) || set.has(pairs[k * 2 + 1]));
      glide = { from: layout.positions.slice(), to, start: uNow.value, moved, links: touched };
    }
    marks.set(index, layout, lands);

    backdrop.setLayout(layout);
    camera.far = 15 * layout.radius;
    camera.updateProjectionMatrix();
    noteMaterial.uniforms.uRadius.value = layout.radius;
    sphereMaterial.uniforms.uRadius.value = SPHERE * layout.radius;
    gridKey = "";
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
  }

  /** Move the gliding notes, and everything drawn from their positions, to the current time. */
  function stepGlide(): void {
    if (!glide) return;
    const u = Math.min(1, Math.max(0, (uNow.value - glide.start) / FALL));
    const eased = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    const { from, to } = glide;
    for (const i of glide.moved) {
      for (let c = i * 3; c < i * 3 + 3; c++) layout.positions[c] = from[c] + (to[c] - from[c]) * eased;
    }
    const pairs = layout.linkPairs;
    for (const k of glide.links) {
      const [a, b] = [pairs[k * 2], pairs[k * 2 + 1]];
      let v = linkData.ranges[k].start * 3;
      eachSegment(layout, linkKind(layout, folders, a, b), a, b, (p, q) => {
        linkData.position.set(p, v);
        linkData.position.set(q, v + 3);
        v += 6;
      });
    }
    stars.geometry.getAttribute("position").needsUpdate = true;
    links.geometry.getAttribute("position").needsUpdate = true;
    marks.move(layout);
    rebuildHighlight(shownHover, shownSelected);
    if (pathIds.length) paintPaths();
    gridKey = "";
    dirty = true;
    if (u >= 1) glide = null;
  }

  /* ------------------------------------------------------------ projection */

  const vector = new THREE.Vector3();

  function toScreen(i: number): ScreenPoint {
    vector.fromArray(layout.positions, i * 3);
    const depth = vector.distanceTo(camera.position);
    vector.applyMatrix4(camera.matrixWorldInverse);
    const inFront = vector.z < -camera.near;
    vector.applyMatrix4(camera.projectionMatrix);
    const x = ((vector.x + 1) / 2) * width;
    const y = ((1 - vector.y) / 2) * height;
    return { x, y, depth, onScreen: inFront && x >= 0 && x <= width && y >= 0 && y <= height };
  }

  // Screen-space grid for picking, rebuilt only when the camera, size or data changed.
  const grid = new Map<string, { i: number; x: number; y: number; reach: number; depth: number }[]>();
  let gridKey = "";

  function refreshGrid(): void {
    camera.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}`;
    if (key === gridKey) return;
    gridKey = key;
    grid.clear();
    const pxPerUnit = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (let i = 0; i < graph.nodes.length; i++) {
      const p = toScreen(i);
      if (!p.onScreen) continue;
      const core = Math.min(24, Math.max(3, (layout.sizes[i] * pxPerUnit) / p.depth));
      const cell = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`;
      const item = { i, x: p.x, y: p.y, reach: Math.max(HIT_PX, core / 2 + 2), depth: p.depth };
      const list = grid.get(cell);
      if (list) list.push(item);
      else grid.set(cell, [item]);
    }
  }

  function pick(x: number, y: number): string | null {
    refreshGrid();
    const cx = Math.floor(x / CELL);
    const cy = Math.floor(y / CELL);
    let best = -1;
    let bestScore = Infinity;
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const item of grid.get(`${gx},${gy}`) ?? []) {
          if (!visible(item.i)) continue;
          const d = Math.hypot(item.x - x, item.y - y);
          if (d > item.reach) continue;
          const score = d + item.depth * 1e-5;
          if (score < bestScore) {
            bestScore = score;
            best = item.i;
          }
        }
      }
    }
    return best < 0 ? null : graph.nodes[best].id;
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const TAU = 2 * Math.PI;

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    camera.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    const { origin, direction } = raycaster.ray;
    const t = -origin.y / direction.y;
    const onPlane = t > 0 && Number.isFinite(t);
    const px = (origin.x + direction.x * t) / STRETCH;
    const pz = origin.z + direction.z * t;
    const r = Math.hypot(px, pz);
    const R = layout.radius;
    // The sphere faces the camera, so its hit area is a circle on screen.
    const toCentre = Math.sqrt(raycaster.ray.distanceSqToPoint(new THREE.Vector3()));
    const hasCore = layout.regions.every((region) => region.folder !== "");
    if (hasCore && (toCentre < SPHERE * 1.3 * R || (onPlane && r < CORE_HIT * R))) return "";
    // A note under the pointer wins over the sector it lies in.
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    if (!onPlane) return null;
    const angle = Math.atan2(pz, px);
    const k = layout.regions.findIndex(
      (region, i) =>
        regionShown[i] &&
        r >= region.r0 &&
        r <= region.r1 &&
        (((angle - region.a0) % TAU) + TAU) % TAU <= region.a1 - region.a0,
    );
    return k < 0 ? null : layout.regions[k].folder;
  }

  function defaultView(): CameraView {
    const d = defaultDistance();
    // The vault's tilt (20..33 degrees) mapped to a low 18..24 above the disc.
    const tilt = ((18 + ((design.tilt * 180) / Math.PI - 20) * (6 / 13)) * Math.PI) / 180;
    const flat = d * Math.cos(tilt);
    const lift = 0.13 * layout.radius; // the disc sits a little low: the smoke has the sky
    return {
      position: [flat * Math.sin(design.azimuth), lift + d * Math.sin(tilt), flat * Math.cos(design.azimuth)],
      target: [0, lift, 0],
    };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3));
    const centre = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    const back = new THREE.Vector3(...home.position).sub(new THREE.Vector3(...home.target)).normalize(); // target to camera
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.72; // margin for glow and labels
    const tanH = tanV * (width / height);
    let dist = 0.3 * layout.radius;
    for (const point of points) {
      const p = point.sub(centre);
      dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    }
    dist = Math.min(dist, 5 * layout.radius);
    const pos = centre.clone().addScaledVector(back, dist);
    return { position: [pos.x, pos.y, pos.z], target: [centre.x, centre.y, centre.z] };
  }

  /* -------------------------------------------------------------- drawing */

  // Never past the controls' zoom-out limit of 5R; tall panes widen the lens instead (resize).
  const defaultDistance = (): number =>
    Math.min(4.9 * layout.radius, (1.17 * layout.radius) / (Math.tan((22.5 * Math.PI) / 180) * Math.min(1, width / height / 1.45)));

  /** Run the clocks forward. Ambient time stands still when motion is off. */
  function advance(seconds: number): void {
    const was = uNow.value;
    uNow.value += seconds;
    // A highlighted link to a falling note waits until it lands.
    const lands = arrivals.some((a) => was < a.start + FALL && uNow.value >= a.start + FALL);
    view.uTime.value += seconds * (level === "full" ? 1 : level === "calm" ? CALM_SPEED : 0);
    if (arrivals.length) {
      arrivals = arrivals.filter((a) => uNow.value < a.start + FALL + PULSE);
      if (!arrivals.length) dirty = true; // one last frame without them
    }
    for (const [key, g] of growing) if (uNow.value >= g.start + GROW) growing.delete(key);
    stepGlide();
    if (lands && (hovered !== null || selected !== null)) paintStars();
  }

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    backdrop.turnSky();
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uCenterDist.value = camera.position.length();
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    if (paths.active) paths.update(now / 1000);
    effects.update(uNow.value, level, camera, arrivals, positionOf, layout.radius);
    gl.render(scene, camera);
  }

  function resize(): void {
    if (disposed) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w === 0 || h === 0) return;
    width = w;
    height = h;
    gl.setSize(w, h, false);
    paths.resize(w, h);
    effects.resize(w, h);
    marks.resize(w, h);
    camera.aspect = w / h;
    camera.fov = (2 * Math.atan(Math.max(Math.tan((22.5 * Math.PI) / 180), 0.27 / camera.aspect)) * 180) / Math.PI;
    // On wide panes the galaxy sits right of centre, clear of the side panel. Picking and
    // projection use the same matrix, so they follow.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(120, w * 0.07)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    highlightMaterial.resolution.set(w, h);
    dirty = true;
  }

  function tick(time: number): void {
    raf = win.requestAnimationFrame(tick);
    const dt = last ? time - last : 16;
    last = time;
    ticks.forEach((cb) => cb(dt));
    const flying = effects.flying;
    const busy = arrivals.length > 0 || growing.size > 0 || glide !== null;
    advance(Math.min(dt, 100) / 1000); // a stalled tab resumes, it does not jump
    let moving = false;
    if (level !== "off") {
      // Feedback (hover, search, arrivals) runs at full rate; calm caps what is only ambient.
      const feedback = paths.active || busy || time - fade.start < HOVER_MS + 50;
      moving = level === "full" || feedback || performance.now() - drawn >= CALM_MS;
    }
    // `flying` also gets the frame that removes a finished asteroid.
    if (dirty || moving || (flying && !effects.flying)) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") {
      // Whatever is in flight appears at once.
      uNow.value += FALL + PULSE + GROW + MAX_ARRIVALS * STAGGER;
      arrivals = [];
      growing.clear();
      stepGlide();
      paintStars();
    }
    paths.setStill(level === "off");
    effects.reset(uNow.value, level);
    dirty = true;
  }

  function setActive(active: boolean): void {
    if (active && !raf && !disposed) {
      last = 0;
      dirty = true;
      raf = win.requestAnimationFrame(tick);
    } else if (!active && raf) {
      win.cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  resize();
  setData(graph, true);

  const api: GraphRenderer & { __advance(ms: number): void } = {
    canvas,
    camera,
    get radius() {
      return layout.radius;
    },
    setData(next) {
      setData(next, !received);
      received = true;
    },
    setMotion,
    setFocus(_center, hops) {
      focus = hops ? new Map(hops) : null;
      paintRegions();
      paintLinks();
      paintStars();
    },
    setMarkers(next) {
      const lands = new Map(arrivals.map((a) => [a.id, a.start + FALL]));
      marks.setMarkers(next);
      marks.set(index, layout, lands);
      paintStars();
    },
    /** Debug only, not in the contract: step the clocks by ms and draw once (hidden windows). */
    __advance(ms) {
      advance(ms / 1000);
      draw();
    },
    setFilter(next) {
      filter = next;
      paintRegions();
      paintLinks();
      paintStars();
    },
    setHovered(id) {
      if (id === hovered) return;
      hovered = id;
      paintStars();
    },
    setSelected(id) {
      if (id === selected) return;
      selected = id;
      paintStars();
    },
    pick,
    pickRegion,
    setHoveredRegion(region) {
      if (region === hoveredRegion) return;
      hoveredRegion = region;
      paintEmphasis();
    },
    setPaths(next) {
      pathIds = next.map((path) => [...path]);
      paintPaths();
      paintStars(); // marks dim with the rest while a search is shown
    },
    frameView,
    project(id) {
      const i = index.get(id);
      if (i === undefined) return null;
      camera.updateMatrixWorld();
      return toScreen(i);
    },
    regionAnchors: (): RegionAnchor[] => layout.anchors.map((a) => ({ ...a, position: [...a.position] })),
    defaultView,
    resize,
    requestRender() {
      dirty = true;
    },
    renderNow: draw,
    stats: () => ({
      drawCalls: gl.info.render.calls,
      geometries: gl.info.memory.geometries,
      textures: gl.info.memory.textures,
    }),
    onTick(cb) {
      ticks.add(cb);
      return () => {
        ticks.delete(cb);
      };
    },
    setActive,
    dispose() {
      if (disposed) return;
      setActive(false);
      disposed = true;
      ticks.clear();
      grid.clear();
      dropHighlight();
      rebuildOutline(-1);
      paths.dispose();
      effects.dispose();
      marks.dispose();
      backdrop.dispose();
      stars.geometry.dispose();
      links.geometry.dispose();
      sphere.geometry.dispose();
      noteMaterial.dispose();
      linkMaterial.dispose();
      sphereMaterial.dispose();
      highlightMaterial.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
      if (!transparent && !hadClass) container.classList.remove("ng-galaxy");
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
    },
  };
  return api;
};
