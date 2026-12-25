// The Horizon renderer: the vault as a black hole, drawn as the physics draws it in white hairlines on pure black.
// A black shadow; a photon ring of tight concentric hairlines hugging it; an accretion disk seen almost edge-on,
// hundreds of flowing orbital streamlines thinning outward, the approaching side (left) brighter; the far side of
// the disk bent over the top and under the bottom of the shadow by gravitational lensing; a faint star field whose
// nearest stars are stretched into short tangential arcs. Notes ride orbits in the disk (the best linked on the
// innermost). Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on demand.
// No colour, glow, bloom, haze or fill.
//
// There is NO motion in this design, at any motion level: no turntable, no animation, no redraw loop. It draws
// when something changes (the camera, a hover, a filter), and dragging the camera still works.
//
// The disk's loops, the photon ring and the star arcs are placed in vertex shaders from a few uniforms (the
// camera's frame about the hole), so a camera move costs almost nothing. Notes are lensed on the CPU with the
// same maths (lensPoint), so pick() and project() follow exactly what is drawn.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint } from "./contract";
import {
  buildBlackholeLinks,
  buildDisk,
  buildFarStars,
  buildRing,
  buildStarArcs,
  computeBlackholeLayout,
  DEG,
  eachBlackholeSegment,
  ELEVATION,
  lensPoint,
  R_OUT,
  SHADOW,
  viewFrame,
  type BillboardSet,
  type BlackholeLayout,
  type Frame,
} from "./blackhole";
import {
  blackholeBillboardVertex,
  blackholeDepthFragment,
  blackholeDiskVertex,
  blackholeLineFragment,
  blackholeNoteFragment,
  blackholeNoteVertex,
  blackholeSolidVertex,
  blackholeStarFragment,
  blackholeStarVertex,
} from "./blackhole-shaders";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const REGION_REACH = 90; // px: a region is picked when a note of it is this near
const HOP2 = 0.55; // focus: strength two hops out
const NONE = -2; // no region hovered
const FILL = 0.74; // of the view's half width, for the disk
const LENS = 26; // degrees: the vertical field of view
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

export const createBlackholeRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
  let level: MotionLevel = motion ?? (reducedMotion ? "off" : "full");
  const design = vaultDesign(seedKey);

  const gl = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", alpha: transparent, premultipliedAlpha: true });
  const win = container.ownerDocument.defaultView ?? window; // the tab may be in its own window
  const dpr = Math.min(win.devicePixelRatio || 1, 2);
  gl.setPixelRatio(dpr);
  gl.setClearColor(0x000000, transparent ? 0 : 1);
  const canvas = gl.domElement;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  container.appendChild(canvas);
  const restore = Object.keys(GREYS).map((name) => [name, container.style.getPropertyValue(name)] as const);
  for (const [name, value] of Object.entries(GREYS)) container.style.setProperty(name, value);
  // The UI and styles.css key the callout labels off this class.
  const hadClass = container.classList.contains("ng-blackhole");
  container.classList.add("ng-blackhole");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);

  // Uniforms every lensed material shares: the camera's frame about the hole.
  const frameUniforms = {
    uView: { value: new THREE.Vector3(0, 0, 1) },
    uRight: { value: new THREE.Vector3(1, 0, 0) },
    uUp: { value: new THREE.Vector3(0, 1, 0) },
    uSgn: { value: 1 },
    uSide: { value: -1 },
    uSin: { value: 0.17 },
  };
  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const diskMaterial = (under: number, beam: number, depthTest = true): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: blackholeDiskVertex,
      fragmentShader: blackholeLineFragment,
      uniforms: { ...frameUniforms, uFade: { value: 1 }, uUnder: { value: under }, uBeam: { value: beam } },
      ...lineBlend,
      depthTest,
    });
  const topMaterial = diskMaterial(0, 1);
  const underMaterial = diskMaterial(1, 1);
  const linkMaterial = diskMaterial(0, 0.35);
  const highlightMaterial = diskMaterial(0, 0.35);
  const billboardMaterial = (): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: blackholeBillboardVertex,
      fragmentShader: blackholeLineFragment,
      uniforms: { ...frameUniforms, uFade: { value: 1 } },
      ...lineBlend,
      depthTest: false,
    });
  const ringMaterial = billboardMaterial();
  const arcMaterial = billboardMaterial();
  const starMaterial = new THREE.ShaderMaterial({
    vertexShader: blackholeStarVertex,
    fragmentShader: blackholeStarFragment,
    uniforms: { uDpr: view.uDpr, uFade: { value: 1 } },
    ...lineBlend,
  });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: blackholeSolidVertex,
    fragmentShader: blackholeDepthFragment,
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: blackholeNoteVertex,
    fragmentShader: blackholeNoteFragment,
    uniforms: {
      uDpr: view.uDpr,
      uHoverRegion: { value: NONE },
      uHoverMix: { value: 0 },
      uSearch: { value: 0 },
      uDensity: { value: 1 },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });

  // Where a point of the disk's frame appears under the current camera (for search paths and anchors).
  let frame: Frame = viewFrame([0, 0, 1]);
  const lens = (p: number[]): number[] => lensPoint(p, frame, [0, 0, 0]);
  const segment: SegmentFn = (_layout, a, b, emit, segments) => eachBlackholeSegment(layout, a, b, (p, q) => emit(lens(p), lens(q)), segments);
  const paths = createBrainPaths(view.uDpr, segment);
  // Search paths hold still here: no travelling pulses, no fade-in.
  paths.setStill(true);
  const occlude = (): void => {
    paths.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.depthTest = false;
    });
  };
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);

  const lineGeometry = (positions: Float32Array, alpha: Float32Array, index?: Uint32Array): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));
    if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return geometry;
  };
  const billboardGeometry = (set: BillboardSet): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(set.ang.length * 3), 3));
    geometry.setAttribute("aAng", new THREE.BufferAttribute(set.ang, 1));
    geometry.setAttribute("aRad", new THREE.BufferAttribute(set.rad, 1));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(set.alpha, 1));
    geometry.setAttribute("aDop", new THREE.BufferAttribute(set.dop, 1));
    geometry.setIndex(new THREE.BufferAttribute(set.index, 1));
    return geometry;
  };

  // Fixed parts, built once.
  const build: Record<string, number> = {};
  const timed = <T>(name: string, fn: () => T): T => {
    const t = performance.now();
    const out = fn();
    build[name] = performance.now() - t;
    return out;
  };
  const solid = new THREE.Mesh(new THREE.SphereGeometry(SHADOW * 0.995, 72, 48), depthMaterial);
  const diskSet = timed("disk", () => buildDisk(design.seed));
  const diskGeometry = lineGeometry(diskSet.pos, diskSet.alpha, diskSet.index);
  const disk = new THREE.LineSegments(diskGeometry, topMaterial);
  const under = new THREE.LineSegments(diskGeometry, underMaterial);
  const ring = new THREE.LineSegments(timed("ring", () => billboardGeometry(buildRing())), ringMaterial);
  const arcs = new THREE.LineSegments(timed("arcs", () => billboardGeometry(buildStarArcs(design.seed))), arcMaterial);
  const far = timed("stars", () => buildFarStars(design.seed));
  const farGeometry = new THREE.BufferGeometry();
  farGeometry.setAttribute("position", new THREE.BufferAttribute(far.pos, 3));
  farGeometry.setAttribute("aSize", new THREE.BufferAttribute(far.size, 1));
  farGeometry.setAttribute("aBright", new THREE.BufferAttribute(far.bright, 1));
  const farStars = new THREE.Points(farGeometry, starMaterial);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [solid, -11],
    [farStars, -10],
    [arcs, -9],
    [disk, -8],
    [under, -8],
    [ring, -7],
    [links, -6],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  scene.add(solid, farStars, arcs, disk, under, ring, links, stars, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: BlackholeLayout = computeBlackholeLayout(graph, design.seed);
  let linkData: ReturnType<typeof buildBlackholeLinks> = buildBlackholeLinks(layout, []);
  let neighbours: number[][] = [];
  let regionShown: boolean[] = [];
  let hoveredRegion: string | null = null;
  let pathIds: string[][] = [];
  const index = new Map<string, number>();
  let filter: ReadonlySet<string> | null = null;
  let focus: ReadonlyMap<string, number> | null = null;
  let hovered: string | null = null;
  let selected: string | null = null;
  let shownHover: number | undefined;
  let shownSelected: number | undefined;
  let layoutMs = 0;
  let notesShown = true;
  /** The notes' positions as drawn: lensed for the current camera, in world space. */
  let world = new Float32Array(0);

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const point = [0, 0, 0];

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
    // The rest steps back a little while a note is read (a still change of level, not an animation).
    const quiet = hoverIndex === undefined;
    linkMaterial.uniforms.uFade.value = quiet ? 1 : 0.3;
    topMaterial.uniforms.uFade.value = underMaterial.uniforms.uFade.value = quiet ? 1 : 0.6;
    ringMaterial.uniforms.uFade.value = quiet ? 1 : 0.8;
    arcMaterial.uniforms.uFade.value = starMaterial.uniforms.uFade.value = quiet ? 1 : 0.6;
    shownHover = hoverIndex;
    shownSelected = s;
    rebuildHighlight(hoverIndex, s);
    paintMarks();
    dirty = true;
  }

  function paintMarks(): void {
    if (!marks.object.visible) return;
    const flags = stars.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
    if (!flags) return;
    refreshView();
    marks.paint((i) => ({
      hot: visible(i) && (i === shownHover || i === shownSelected) && seenFlag[i] === 1,
      dim: seenFlag[i] !== 1 ? 0 : !visible(i) ? 0.1 : (flags.getX(i) === 3 ? 0.45 : 1) * weight(i) * (paths.active ? 0.45 : 1),
    }));
  }

  function paintLinks(): void {
    const alpha = links.geometry.getAttribute("aAlpha") as THREE.BufferAttribute | undefined;
    if (!alpha) return;
    const pairs = layout.linkPairs;
    linkData.ranges.forEach((range, k) => {
      if (range.count === 0) return;
      const shown = visible(pairs[k * 2]) && visible(pairs[k * 2 + 1]);
      const strength = shown ? Math.min(weight(pairs[k * 2]), weight(pairs[k * 2 + 1])) : 0.1;
      const value = range.rest * strength;
      for (let v = range.start; v < range.start + range.count; v++) linkData.alpha[v] = value * linkData.shape[v];
    });
    alpha.needsUpdate = true;
  }

  function dropHighlight(): void {
    if (!highlight) return;
    scene.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function rebuildHighlight(h: number | undefined, s: number | undefined): void {
    dropHighlight();
    const positions: number[] = [];
    const alphas: number[] = [];
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      for (const other of others) {
        eachBlackholeSegment(layout, from, other, (p, q) => {
          positions.push(...p, ...q);
          alphas.push(a, a);
        });
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, 0.8, undefined);
    if (!positions.length) return;
    highlight = new THREE.LineSegments(lineGeometry(new Float32Array(positions), new Float32Array(alphas)), highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    scene.add(highlight);
  }

  function paintRegions(): void {
    regionShown = layout.regions.map(() => false);
    graph.nodes.forEach((_, i) => {
      const r = layout.regionIndex[i];
      if (r >= 0 && visible(i)) regionShown[r] = true;
    });
  }

  function paintEmphasis(): void {
    const region = hoveredRegion === null ? -1 : layout.regions.findIndex((r) => r.folder === hoveredRegion);
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : hoveredRegion === "" ? -1 : NONE;
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    // Still: the emphasis jumps straight to its end state.
    noteMaterial.uniforms.uHoverMix.value = value === NONE ? 0 : 1;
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
    paths.set({ ...layout, positions: world } as unknown as BrainLayout, resolved.filter((path) => path.length > 0));
    occlude();
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  function setData(next: GraphData): void {
    if (disposed) return;
    const t = performance.now();
    graph = next;
    layout = computeBlackholeLayout(graph, design.seed);
    const folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }

    const n = graph.nodes.length;
    world = new Float32Array(n * 3);
    const starGeometry = new THREE.BufferGeometry();
    const attribute = (name: string, array: Float32Array, size: number): void => {
      starGeometry.setAttribute(name, new THREE.BufferAttribute(array, size));
    };
    attribute("position", world, 3);
    attribute("aSize", layout.sizes, 1);
    attribute("aBright", layout.bright, 1);
    attribute("aFlags", new Float32Array(n * 2), 2);
    attribute("aFocus", new Float32Array(n).fill(1), 1);
    attribute("aRegion", Float32Array.from(layout.regionIndex), 1);
    attribute("aPath", new Float32Array(n), 1);
    attribute("aHub", Float32Array.from(layout.hub), 1);
    stars.geometry.dispose();
    stars.geometry = starGeometry;
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildBlackholeLinks(layout, folders);
    const linkGeometry = lineGeometry(linkData.position, linkData.alpha);
    links.geometry.dispose();
    links.geometry = linkGeometry;

    frameKey = "";
    viewKey = "";
    updateFrame();
    marks.set(index, { positions: world, sizes: layout.sizes }, new Map());
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
    layoutMs = performance.now() - t;
  }

  /* ------------------------------------------------------------ projection */

  let frameKey = "";
  let viewKey = "";
  let seenFlag = new Uint8Array(0);
  let screen = new Float32Array(0);
  const grid = new Map<string, { i: number; x: number; y: number; reach: number; depth: number }[]>();

  /** Follow the camera: the frame about the hole, the lensed notes, and whatever is drawn in their places. */
  function updateFrame(): void {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const key = `${e[12].toFixed(3)},${e[13].toFixed(3)},${e[14].toFixed(3)}|${e[4].toFixed(4)},${e[5].toFixed(4)},${e[6].toFixed(4)}|${graph.nodes.length}`;
    if (key === frameKey) return;
    frameKey = key;
    frame = viewFrame([e[12], e[13], e[14]], [e[4], e[5], e[6]]);
    frameUniforms.uView.value.fromArray(frame.view);
    frameUniforms.uRight.value.fromArray(frame.right);
    frameUniforms.uUp.value.fromArray(frame.up);
    frameUniforms.uSgn.value = frame.sgn;
    frameUniforms.uSide.value = frame.side;
    frameUniforms.uSin.value = Math.abs(frame.view[1]);
    const P = layout.positions;
    for (let i = 0; i < graph.nodes.length; i++) {
      point[0] = P[i * 3];
      point[1] = P[i * 3 + 1];
      point[2] = P[i * 3 + 2];
      lensPoint(point, frame, point);
      world[i * 3] = point[0];
      world[i * 3 + 1] = point[1];
      world[i * 3 + 2] = point[2];
    }
    const position = stars.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (position) position.needsUpdate = true;
    viewKey = "";
    if (marks.object.visible) marks.move({ positions: world, sizes: layout.sizes });
    if (paths.active) {
      paintPathsGeometry();
    }
    dirty = true;
  }

  /** The search paths follow the lensed notes: rebuilt (still, without a fade) when the camera moves. */
  function paintPathsGeometry(): void {
    const resolved = pathIds.map((path) => path.map((id) => index.get(id)).filter((i): i is number => i !== undefined)).filter((path) => path.length > 0);
    paths.set({ ...layout, positions: world } as unknown as BrainLayout, resolved);
    occlude();
  }

  function refreshView(): void {
    updateFrame();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(world, i * 3);
      const depth = vector.distanceTo(camera.position);
      vector.applyMatrix4(camera.matrixWorldInverse);
      const inFront = vector.z < -camera.near;
      vector.applyMatrix4(camera.projectionMatrix);
      const x = ((vector.x + 1) / 2) * width;
      const y = ((1 - vector.y) / 2) * height;
      screen[i * 3] = x;
      screen[i * 3 + 1] = y;
      screen[i * 3 + 2] = depth;
      const on = inFront && x >= 0 && x <= width && y >= 0 && y <= height;
      seenFlag[i] = on ? 1 : 0;
      if (!on) continue;
      const core = (2.4 + 2.6 * Math.min(1, Math.max(0, (layout.sizes[i] - 1.15) / 0.8))) * density;
      const cell = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      const item = { i, x, y, reach: Math.max(HIT_PX, core / 2 + 2), depth };
      const list = grid.get(cell);
      if (list) list.push(item);
      else grid.set(cell, [item]);
    }
  }

  function pick(x: number, y: number): string | null {
    refreshView();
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

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    // Otherwise the region of the nearest note on screen.
    let best = -1;
    let bestD = REGION_REACH;
    for (let i = 0; i < graph.nodes.length; i++) {
      if (seenFlag[i] !== 1 || !visible(i)) continue;
      const d = Math.hypot(screen[i * 3] - x, screen[i * 3 + 1] - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return null;
    return layout.isRoot[best] ? "" : graph.nodes[best].folder;
  }

  /** The opening view: 10 degrees above the disk's plane (an inclination of 80 degrees), the whole disk in view. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const d = (R_OUT * 1.1) / (FILL * Math.min(tanH, tanV * 1.6));
    return { position: [0, d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    // Look at the notes from above, on the near side of the disk, so none sit on the lensed far half.
    let sx = 0;
    let sz = 0;
    let reach = 0;
    for (const i of found) {
      sx += layout.positions[i * 3];
      sz += layout.positions[i * 3 + 2];
      reach = Math.max(reach, layout.rad[i]);
    }
    const len = Math.hypot(sx, sz);
    const dx = len < 1e-6 ? 0 : sx / len;
    const dz = len < 1e-6 ? 1 : sz / len;
    const el = 32 * DEG;
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    const dist = Math.min(Math.max(Math.max((reach * 1.15) / tanH, (reach * 0.6) / tanV), 260), 2300);
    return { position: [dx * Math.cos(el) * dist, Math.sin(el) * dist, dz * Math.cos(el) * dist], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    updateFrame();
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    if (paths.active) paths.update(0);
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
    marks.resize(w, h);
    camera.aspect = w / h;
    camera.fov = (2 * Math.atan(Math.max(Math.tan((LENS / 2) * (Math.PI / 180)), 0.2 / camera.aspect)) * 180) / Math.PI;
    // On wide panes the hole sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(165, w * 0.1)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    viewKey = "";
    dirty = true;
  }

  // No motion: the loop only asks whether something changed.
  let last = 0;
  function tick(time: number): void {
    raf = win.requestAnimationFrame(tick);
    const dt = last ? time - last : 16; // the camera's glide, zoom and damping run on this
    last = time;
    ticks.forEach((cb) => cb(dt));
    if (dirty) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (disposed) return;
    level = next;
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
  setData(graph);

  const api: GraphRenderer & {
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __edgeOn(distance?: number): void;
    __show(layers: { notes?: boolean; links?: boolean; disk?: boolean; under?: boolean; ring?: boolean; arcs?: boolean; stars?: boolean; shadow?: boolean }): void;
    __frame(): Frame & { level: MotionLevel };
    __world(id: string): number[] | null;
    __build(): Record<string, number>;
  } = {
    canvas,
    camera,
    get radius() {
      return layout.radius;
    },
    // This design never turns by itself: the UI must not add its own idle camera turn either.
    get turning() {
      return false;
    },
    setData,
    setMotion,
    setFocus(_center, hops) {
      focus = hops ? new Map(hops) : null;
      paintRegions();
      paintLinks();
      paintStars();
    },
    setMarkers(next) {
      marks.setMarkers(next);
      marks.set(index, { positions: world, sizes: layout.sizes }, new Map());
      paintStars();
    },
    /** Debug only: look from a camera you place. */
    __camera(c) {
      setActive(false);
      camera.position.fromArray(c.eye);
      camera.up.fromArray(c.up ?? [0, 1, 0]);
      camera.lookAt(new THREE.Vector3().fromArray(c.target));
      camera.fov = c.fov;
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      frameKey = "";
      viewKey = "";
      dirty = true;
    },
    /** Debug only: exactly in the disk's plane (an inclination of 90 degrees). */
    __edgeOn(distance) {
      const d = distance ?? camera.position.length();
      api.__camera({ eye: [0, 0, d], target: [0, 0, 0], fov: camera.fov });
      api.renderNow();
    },
    __show(layers) {
      notesShown = layers.notes ?? true;
      stars.visible = notesShown;
      links.visible = layers.links ?? true;
      disk.visible = layers.disk ?? true;
      under.visible = layers.under ?? true;
      ring.visible = layers.ring ?? true;
      arcs.visible = layers.arcs ?? true;
      farStars.visible = layers.stars ?? true;
      solid.visible = layers.shadow ?? true;
      dirty = true;
    },
    __frame: () => ({ ...frame, level }),
    __world(id) {
      const i = index.get(id);
      if (i === undefined) return null;
      updateFrame();
      return [world[i * 3], world[i * 3 + 1], world[i * 3 + 2]];
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      diskVertices: diskGeometry.getAttribute("position").count,
      diskLines: diskSet.lines,
      linkVertices: links.geometry.getAttribute("position")?.count ?? 0,
      linksShown: linkData.shown,
      regions: layout.regions.length,
    }),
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
      paintStars();
    },
    frameView,
    project(id) {
      const i = index.get(id);
      if (i === undefined) return null;
      refreshView();
      const p: ScreenPoint = { x: screen[i * 3], y: screen[i * 3 + 1], depth: screen[i * 3 + 2], onScreen: notesShown && seenFlag[i] === 1 };
      return p;
    },
    regionAnchors: (): RegionAnchor[] => {
      updateFrame();
      return layout.anchors.map((a) => {
        const p = lensPoint(a.position, frame, [0, 0, 0]);
        return { ...a, position: [p[0], p[1], p[2]] };
      });
    },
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
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-blackhole");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, farStars, arcs, disk, ring, links, stars]) object.geometry.dispose();
      for (const material of [topMaterial, underMaterial, linkMaterial, highlightMaterial, ringMaterial, arcMaterial, starMaterial, depthMaterial, noteMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
