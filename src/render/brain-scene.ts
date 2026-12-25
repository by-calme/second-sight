// The Brain renderer: the vault as a spinning brain made of dots, white on pure black. Fills the
// same GraphRenderer contract as the galaxy (see contract.ts) and draws on demand like it. Nothing
// but the cortex cloud, notes and links is on screen: no stars, smoke, glow or colour.
//
// The spin turns the model, not the camera, so the user's orbit and zoom stay their own. All
// drawn objects live in `model`, whose rotation is the spin angle; everything that maps notes to
// the screen (project, pick, pickRegion, frameView, region anchors) applies that rotation.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { GraphData } from "../graph-data";
import type { LinkBuffers } from "./links";
import { buildBrainLinks, computeBrainLayout, eachBrainSegment, hidden, NOTE_SLACK, type BrainLayout, type Occluder } from "./brain";
import { buildCortex } from "./brain-cortex";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import { brainCortexFragment, brainCortexVertex, brainLinkVertex, brainLineFragment, brainNoteFragment, brainNoteVertex, OCCLUDERS } from "./brain-shaders";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, RendererOptions, ScreenPoint, Vec3 } from "./contract";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";
import { linear, type RGB } from "./theme";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const FACING = -0.03; // notes turned this far away from the camera are on the far side
const TURN_FULL = 60; // seconds for one turn
const TURN_CALM = 120;
const RESUME_MS = 2000; // the turn resumes this long after the last input
const FRAME_HOLD_MS = 1500; // after a frameView, the turn waits for the camera to arrive
const TILT = (20 * Math.PI) / 180; // the opening view looks down this far
const DOT = 0.0015; // cortex dot size, in brain lengths
const FILL = 0.94; // of the view's height, for the cortex the atlas covers: the whole brain then fills about 70%
const LIGHT = new THREE.Vector3(-0.45, 0.55, 0.72).normalize(); // key light, view space: upper left, toward the eye
const WHITE: RGB = [1, 1, 1];
const GREY: RGB = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

/**
 * A variant of the Brain: the same field, layout, camera, spin, picking and callouts, with its own
 * look on top (the Neural design). The Brain itself has none, and draws exactly as without this.
 */
export interface BrainVariant {
  /** A class added to the container next to ng-brain (which the callouts key off). */
  className: string;
  /** The cortex cloud's brightness: 1 is the Brain's. */
  shell: number;
  /** Fragment shader for the notes. */
  noteFragment: string;
  /** Alpha of the hovered note's links (the Brain's is 0.8). */
  highlight: number;
  /** Adjust a fresh layout before anything is built from it. */
  prepare(layout: BrainLayout): void;
  /** The links' line buffers (in place of buildBrainLinks). */
  links(layout: BrainLayout, folders: string[]): LinkBuffers;
  /** The line of one link (in place of eachBrainSegment): for the hover highlight, search paths and routes. */
  segment: SegmentFn;
  /** Its own drawn layers. */
  attach(host: VariantHost): VariantLayer;
}

export interface VariantHost {
  /** Spins; world units. */
  model: THREE.Group;
  /** Inside model; the brain's own model units (the cortex cloud's space). */
  cortexGroup: THREE.Group;
  shared: { uCenterDist: THREE.IUniform; uRadius: THREE.IUniform };
  reducedMotion: boolean;
  level(): MotionLevel;
}

export interface VariantLayer {
  /** New graph data: the layout (already prepared) and its link buffers. */
  setData(layout: BrainLayout, graph: GraphData, links: LinkBuffers, seed: number): void;
  /** Once per vault, a tick after the notes appear, with the cortex. */
  build(layout: BrainLayout, seed: number): void;
  /** The notes' state changed: hover, filter or focus. */
  paint(hover: number | undefined, visible: (i: number) => boolean, weight: (i: number) => number, narrowed: boolean): void;
  /** A note was just hovered. */
  fire(i: number): void;
  setMotion(level: MotionLevel): void;
  /** Bring moving things to time now (performance.now() ms), just before a frame is drawn. */
  update(now: number): void;
  /** True while it needs frames of its own. */
  readonly active: boolean;
  show(layers: Record<string, boolean | number | undefined>): void;
  debug(): Record<string, number>;
  dispose(): void;
}

export const createBrainRenderer: CreateRenderer = (options) => renderBrain(options);

/** The Brain's renderer with a variant's look on top (see BrainVariant). */
export function brainRenderer(variant: BrainVariant): CreateRenderer {
  return (options) => renderBrain(options, variant);
}

function renderBrain({ container, seedKey, reducedMotion, motion, transparent = false }: RendererOptions, variant?: BrainVariant): GraphRenderer {
  let level: MotionLevel = motion ?? (reducedMotion ? "off" : "full");
  const design = vaultDesign(seedKey);
  const direction = design.drift;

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
  // The overlay's own accent colour would be the only colour left: make it white, and grey the text.
  const restore = Object.keys(GREYS).map((name) => [name, container.style.getPropertyValue(name)] as const);
  for (const [name, value] of Object.entries(GREYS)) container.style.setProperty(name, value);
  // The UI and styles.css key the brain's callout labels off this class.
  const hadClass = container.classList.contains("ng-brain");
  container.classList.add("ng-brain");
  const extraClass = variant && !container.classList.contains(variant.className) ? variant.className : null;
  if (extraClass) container.classList.add(extraClass);
  const shell = variant?.shell ?? 1;
  const segment: SegmentFn = variant?.segment ?? eachBrainSegment;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 1, 1500);
  const model = new THREE.Group(); // spins
  scene.add(model);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const shared = { uCenterDist: { value: 1 }, uRadius: { value: 100 } };
  /** Occluder uniforms for one drawn object: centres, 1/radii, pitch, and the eye, in its own space. */
  const occluderUniforms = (slack: number): Record<string, THREE.IUniform> => ({
    uEye: { value: new THREE.Vector3() },
    uOccSlack: { value: slack },
    uOccC: { value: Array.from({ length: OCCLUDERS }, () => new THREE.Vector3(0, 0, 1e6)) },
    uOccR: { value: Array.from({ length: OCCLUDERS }, () => new THREE.Vector3(1, 1, 1)) },
    uOccP: { value: Array.from({ length: OCCLUDERS }, () => new THREE.Vector2(1, 0)) },
  });
  // Notes use the same slack as the picking test; the cortex none, so the fissures stay dark.
  const noteOcclusion = occluderUniforms(NOTE_SLACK);
  const cortexOcclusion = occluderUniforms(0);
  /** Load the occluders, mapped from model units by world = (model - origin) * scale. */
  function setOccluders(u: Record<string, THREE.IUniform>, occluders: Occluder[], origin: number[], scale: number): void {
    for (let i = 0; i < OCCLUDERS; i++) {
      const o = occluders[i];
      if (!o) {
        // A tiny ellipsoid far away: never in the way.
        u.uOccC.value[i].set(0, 0, 1e6);
        u.uOccR.value[i].set(1, 1, 1);
        u.uOccP.value[i].set(1, 0);
        continue;
      }
      u.uOccC.value[i].set((o.center[0] - origin[0]) * scale, (o.center[1] - origin[1]) * scale, (o.center[2] - origin[2]) * scale);
      u.uOccR.value[i].set(1 / (o.radii[0] * scale), 1 / (o.radii[1] * scale), 1 / (o.radii[2] * scale));
      u.uOccP.value[i].set(Math.cos(o.pitch), Math.sin(o.pitch));
    }
  }
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: brainNoteVertex,
    fragmentShader: variant?.noteFragment ?? brainNoteFragment,
    uniforms: {
      uScale: view.uScale,
      uDpr: view.uDpr,
      ...shared,
      uHoverRegion: { value: NONE },
      uHoverMix: { value: 0 },
      uSearch: { value: 0 },
      ...noteOcclusion,
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const lineBlend = { transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const linkMaterial = new THREE.ShaderMaterial({
    vertexShader: brainLinkVertex,
    fragmentShader: brainLineFragment,
    uniforms: { uFade: { value: 1 }, ...shared },
    ...lineBlend,
  });
  const cortexMaterial = new THREE.ShaderMaterial({
    vertexShader: brainCortexVertex,
    fragmentShader: brainCortexFragment,
    uniforms: { uDpr: view.uDpr, uScale: view.uScale, uDot: { value: 1 }, uFade: { value: 1 }, uLight: { value: LIGHT }, ...cortexOcclusion },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
  const highlightMaterial = new LineMaterial({ linewidth: 1.1, vertexColors: true, ...lineBlend });
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  // The cortex cloud is built in model units; its group maps them to the layout's world units.
  const cortexGroup = new THREE.Group();
  const cortex = new THREE.Points(new THREE.BufferGeometry(), cortexMaterial);
  cortexGroup.add(cortex);
  model.add(cortexGroup);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: LineSegments2 | null = null;
  for (const [object, order] of [[cortex, -7], [links, -6], [stars, 0]] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
    if (object !== cortex) model.add(object);
  }
  model.add(paths.group, marks.object);
  const layer = variant?.attach({ model, cortexGroup, shared, reducedMotion, level: () => level });

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: BrainLayout = computeBrainLayout(graph, design.seed);
  let folders: string[] = [];
  let linkData = buildBrainLinks(layout, folders);
  let neighbours: number[][] = [];
  let fade = { from: 0, to: 0, start: 0 }; // region hover eases in and out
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

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let drawn = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();

  /* ----------------------------------------------------------------- spin */

  let angle = 0;
  let activity = -Infinity; // performance.now() of the last input over the view
  let dragging = false;
  let turning = false;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);

  /** Is the model turning now? Not with motion off, and not while somebody is reading. */
  function shouldTurn(now: number): boolean {
    return level !== "off" && !dragging && hovered === null && !paths.active && focus === null && now - activity >= RESUME_MS;
  }

  function setAngle(next: number): void {
    angle = next;
    model.rotation.y = angle;
    model.updateMatrixWorld(true);
    gridKey = "";
    dirty = true;
  }

  const touch = (): void => {
    activity = performance.now();
  };
  const press = (): void => {
    dragging = true;
    touch();
  };
  const release = (): void => {
    dragging = false;
    touch();
  };
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [container, "pointerdown", press, { capture: true, passive: true }],
    [container, "pointermove", touch, { capture: true, passive: true }],
    [container, "wheel", touch, { capture: true, passive: true }],
    [container, "keydown", touch, { capture: true, passive: true }],
    [win, "pointerup", release, { capture: true, passive: true }],
    [win, "pointercancel", release, { capture: true, passive: true }],
  ];
  for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const toCamera = new THREE.Vector3();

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
    linkMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.3;
    cortexMaterial.uniforms.uFade.value = (hoverIndex === undefined ? 1 : 0.72) * shell;
    layer?.paint(hoverIndex, visible, weight, filter !== null || focus !== null);
    shownHover = hoverIndex;
    shownSelected = s;
    rebuildHighlight(hoverIndex, s);
    paintMarks();
    dirty = true;
  }

  /** Garden marks follow the notes' state, and dim on the far side as the brain turns. */
  function paintMarks(): void {
    if (!marks.object.visible) return;
    const flags = stars.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
    if (!flags) return;
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    marks.paint((i) => ({
      hot: visible(i) && (i === shownHover || i === shownSelected),
      dim: !visible(i) ? 0.1 : (flags.getX(i) === 3 ? 0.45 : 1) * weight(i) * (paths.active ? 0.45 : 1) * (facing(i) > FACING ? 1 : 0.2),
    }));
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
    model.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function rebuildHighlight(h: number | undefined, s: number | undefined): void {
    dropHighlight();
    const positions: number[] = [];
    const colorList: number[] = [];
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) {
        others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      }
      // Many links at once are drawn quieter.
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      const [r, g, b] = linear([a, a, a]);
      for (const other of others) {
        segment(layout, from, other, (p, q) => {
          positions.push(...p, ...q);
          colorList.push(r, g, b, r, g, b);
        });
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, variant?.highlight ?? 0.8, undefined);
    if (!positions.length) return;
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    geometry.setColors(colorList);
    highlight = new LineSegments2(geometry, highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    model.add(highlight);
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
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    fade = { from: hoverMix(now), to: value === NONE ? 0 : 1, start: now };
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
    paths.set(layout, resolved.filter((path) => path.length > 0));
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  let cortexTimer = 0;
  let cortexSeed = -1;
  let cortexMs = 0;

  /** The cortex cloud: built once per vault (about 0.1 s), a tick after the notes appear. */
  function loadCortex(): void {
    if (disposed || cortexSeed === design.seed) return;
    const cloud = buildCortex(layout.field, design.seed);
    cortexMs = cloud.ms;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(cloud.positions, 3));
    geometry.setAttribute("aNormal", new THREE.BufferAttribute(cloud.normals, 3, true));
    geometry.setAttribute("aBase", new THREE.BufferAttribute(cloud.base, 3, true));
    geometry.setAttribute("aTone", new THREE.BufferAttribute(cloud.tone, 1));
    geometry.setDrawRange(0, cloud.count);
    cortex.geometry.dispose();
    cortex.geometry = geometry;
    cortexSeed = design.seed;
    layer?.build(layout, design.seed);
    dirty = true;
  }

  function setData(next: GraphData): void {
    if (disposed) return;
    graph = next;
    layout = computeBrainLayout(graph, design.seed);
    variant?.prepare(layout);
    folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }

    const n = graph.nodes.length;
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
    attribute("aNormal", layout.normals, 3);
    stars.geometry.dispose();
    stars.geometry = starGeometry;

    linkData = variant ? variant.links(layout, folders) : buildBrainLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    links.geometry.dispose();
    links.geometry = linkGeometry;
    layer?.setData(layout, graph, linkData, design.seed);

    // The cortex: model units mapped to this layout's world units.
    cortexGroup.scale.setScalar(layout.length);
    cortexMaterial.uniforms.uDot.value = DOT * layout.length;
    cortexGroup.position.set(-layout.origin[0] * layout.length, -layout.origin[1] * layout.length, -layout.origin[2] * layout.length);
    setOccluders(cortexOcclusion, layout.field.occluders, [0, 0, 0], 1);
    setOccluders(noteOcclusion, layout.field.occluders, layout.origin, layout.length);
    // It takes about a tenth of a second the first time: draw the notes first.
    if (cortexSeed !== design.seed) {
      win.clearTimeout(cortexTimer);
      cortexTimer = win.setTimeout(loadCortex, 0);
    }

    marks.set(index, layout, new Map());

    camera.far = 15 * layout.radius;
    camera.updateProjectionMatrix();
    shared.uRadius.value = layout.radius;
    gridKey = "";
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
  }

  /* ------------------------------------------------------------ projection */

  /** Cosine between a note's surface normal and the direction to the camera. Needs fresh matrices. */
  function facing(i: number): number {
    vector.fromArray(layout.positions, i * 3).applyMatrix4(model.matrixWorld);
    normal.fromArray(layout.normals, i * 3).applyQuaternion(model.quaternion);
    toCamera.subVectors(camera.position, vector);
    return normal.dot(toCamera) / (toCamera.length() || 1);
  }

  function toScreen(i: number): ScreenPoint & { facing: number } {
    vector.fromArray(layout.positions, i * 3).applyMatrix4(model.matrixWorld);
    const depth = vector.distanceTo(camera.position);
    normal.fromArray(layout.normals, i * 3).applyQuaternion(model.quaternion);
    const away = normal.dot(toCamera.subVectors(vector, camera.position)) / (depth || 1); // <0 faces the camera
    vector.applyMatrix4(camera.matrixWorldInverse);
    const inFront = vector.z < -camera.near;
    vector.applyMatrix4(camera.projectionMatrix);
    const x = ((vector.x + 1) / 2) * width;
    const y = ((1 - vector.y) / 2) * height;
    let onScreen = inFront && -away > FACING && x >= 0 && x <= width && y >= 0 && y <= height;
    if (onScreen) {
      // Behind a lobe (a fold or the cerebellum under the occipital lobe): not on screen either.
      const L = layout.length;
      const o = layout.origin;
      const P = layout.positions;
      onScreen = !hidden(layout.field.occluders, P[i * 3] / L + o[0], P[i * 3 + 1] / L + o[1], P[i * 3 + 2] / L + o[2], eye.x / L + o[0], eye.y / L + o[1], eye.z / L + o[2]);
    }
    return { x, y, depth, facing: -away, onScreen };
  }

  /** The camera in the model's own (spinning) space, for occlusion tests. Needs fresh matrices. */
  const eye = new THREE.Vector3();
  function locateEye(): void {
    eye.copy(camera.position);
    model.worldToLocal(eye);
  }

  // Screen-space grid for picking, rebuilt only when the camera, the spin, the size or the data changed.
  const grid = new Map<string, { i: number; x: number; y: number; reach: number; depth: number }[]>();
  let gridKey = "";

  function refreshGrid(): void {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    locateEye();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}`;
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

  const matrix = new THREE.Matrix4();

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    // A note under the pointer wins over the patch it lies in.
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    // Otherwise the nearest sample of cortex facing the camera, if the pointer is on the brain.
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(model.matrixWorld);
    const e = matrix.elements;
    const R = model.matrixWorld.elements;
    const P = layout.atlas.positions;
    const N = layout.atlas.normals;
    const region = layout.atlas.region;
    const cam = camera.position;
    const pxPerUnit = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    let best = -1;
    let bestD = Infinity;
    let reach = 12;
    for (let k = 0; k < region.length; k++) {
      if (region[k] === -2) continue;
      const px = P[k * 3];
      const py = P[k * 3 + 1];
      const pz = P[k * 3 + 2];
      const w = e[3] * px + e[7] * py + e[11] * pz + e[15];
      if (w <= camera.near) continue;
      const sx = ((((e[0] * px + e[4] * py + e[8] * pz + e[12]) / w) + 1) / 2) * width;
      const sy = ((1 - (e[1] * px + e[5] * py + e[9] * pz + e[13]) / w) / 2) * height;
      const d = Math.hypot(sx - x, sy - y);
      if (d >= bestD || d > 60) continue;
      // Facing the camera: the normal, turned with the model, against the way to the camera.
      const nx = N[k * 3];
      const ny = N[k * 3 + 1];
      const nz = N[k * 3 + 2];
      const wx = R[0] * px + R[4] * py + R[8] * pz + R[12];
      const wy = R[1] * px + R[5] * py + R[9] * pz + R[13];
      const wz = R[2] * px + R[6] * py + R[10] * pz + R[14];
      const turned = nx * R[0] + ny * R[4] + nz * R[8];
      const turnedY = nx * R[1] + ny * R[5] + nz * R[9];
      const turnedZ = nx * R[2] + ny * R[6] + nz * R[10];
      if (turned * (cam.x - wx) + turnedY * (cam.y - wy) + turnedZ * (cam.z - wz) <= 0) continue;
      bestD = d;
      best = k;
      reach = Math.max(12, (layout.atlas.spacing * pxPerUnit * 1.2) / w);
    }
    if (best < 0 || bestD > reach) return null;
    const r = region[best];
    if (r === -1) return layout.regions.every((region) => region.folder !== "") ? "" : null;
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  /** A region anchor's position follows the spin: world space, where the label will be projected. */
  const spun = (p: Vec3): Vec3 => {
    model.updateMatrixWorld();
    vector.fromArray(p).applyMatrix4(model.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  // The default view: side-on, looking at the hemisphere on +X (the front at the left of the
  // screen), about 20 degrees from above, so the temporal lobe, the lateral fissure and the
  // cerebellum all show. The brain fills about 70% of the view's height.
  function defaultView(): CameraView {
    const azimuth = Math.PI / 2 - 0.12 + design.azimuth * 0.12; // mostly side-on, a touch from the front
    const back = new THREE.Vector3(Math.sin(azimuth) * Math.cos(TILT), Math.sin(TILT), Math.cos(azimuth) * Math.cos(TILT));
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    // The brain's extent as this camera sees it (the unturned model, the brainstem left out).
    const P = layout.atlas.positions;
    const part = layout.atlas.part;
    let r0 = Infinity;
    let r1 = -Infinity;
    let u0 = Infinity;
    let u1 = -Infinity;
    let nearest = 0;
    for (let k = 0; k < part.length; k++) {
      if (part[k] === 6) continue;
      vector.fromArray(P, k * 3);
      const r = vector.dot(right);
      const u = vector.dot(up);
      r0 = Math.min(r0, r);
      r1 = Math.max(r1, r);
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      nearest = Math.max(nearest, vector.dot(back));
    }
    if (!Number.isFinite(r0)) return { position: [3 * layout.radius, layout.radius, 0], target: [0, 0, 0] };
    const target = right.clone().multiplyScalar((r0 + r1) / 2).addScaledVector(up, (u0 + u1) / 2);
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * Math.min(width / height, 3);
    const d = Math.min(4.9 * layout.radius, nearest + Math.max((u1 - u0) / (2 * FILL * tanV), (r1 - r0) / (2 * 0.85 * tanH)));
    const position = target.clone().addScaledVector(back, d);
    return { position: [position.x, position.y, position.z], target: [target.x, target.y, target.z] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS; // hold the turn while the camera glides there
    model.updateMatrixWorld();
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(model.matrixWorld));
    const centre = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    // Look at them from outside the cortex they lie on, so none is hidden on the far side: along the
    // average of their normals as the brain is turned now, kept a little above the horizon.
    const back = new THREE.Vector3(...home.position).sub(new THREE.Vector3(...home.target)).normalize();
    const out = new THREE.Vector3();
    for (const i of found) out.add(normal.fromArray(layout.normals, i * 3).applyQuaternion(model.quaternion));
    if (out.length() > 0.25 * found.length) {
      out.normalize();
      out.y = Math.min(0.9, Math.max(0.2, out.y));
      back.copy(out).normalize();
    }
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.72;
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

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    shared.uCenterDist.value = camera.position.length();
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    locateEye();
    noteOcclusion.uEye.value.copy(eye);
    cortexOcclusion.uEye.value.copy(camera.position);
    cortexGroup.updateMatrixWorld();
    cortexGroup.worldToLocal(cortexOcclusion.uEye.value);
    if (paths.active) paths.update(now / 1000);
    if (turning) paintMarks();
    layer?.update(now);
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
    camera.fov = (2 * Math.atan(Math.max(Math.tan((22.5 * Math.PI) / 180), 0.27 / camera.aspect)) * 180) / Math.PI;
    // On wide panes the brain sits right of centre, clear of the side panel.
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
    const now = performance.now();
    turning = shouldTurn(now);
    if (turning) {
      const seconds = level === "calm" ? TURN_CALM : TURN_FULL;
      setAngle(angle + (direction * 2 * Math.PI * Math.min(dt, 100)) / 1000 / seconds);
    }
    let moving = false;
    if (level !== "off") {
      const feedback = paths.active || time - fade.start < HOVER_MS + 50;
      // Calm: frames that only turn the brain are capped at 30 a second.
      const live = turning || (layer?.active ?? false);
      moving = feedback || (live && (level === "full" || now - drawn >= CALM_MS));
    }
    if (dirty || moving) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") turning = false;
    paths.setStill(level === "off");
    layer?.setMotion(level);
    paintStars();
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
  setData(graph);

  const api: GraphRenderer & {
    __advance(ms: number): void;
    __setSpin(radians: number): void;
    __spin(): number;
    __show(layers: { notes?: boolean; links?: boolean; cortex?: boolean; boost?: number; tracts?: boolean; dendrites?: boolean }): void;
    __cortex(): { count: number; ms: number; fieldMs: number };
    __variant(): Record<string, number>;
  } = {
    canvas,
    camera,
    get radius() {
      return layout.radius;
    },
    get turning() {
      return turning;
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
      marks.set(index, layout, new Map());
      paintStars();
    },
    /** Debug only, not in the contract: turn the brain for ms (whatever its state) and draw once. */
    __advance(ms) {
      const seconds = level === "calm" ? TURN_CALM : TURN_FULL;
      setAngle(angle + (direction * 2 * Math.PI * ms) / 1000 / seconds);
      draw();
    },
    __setSpin(radians) {
      setAngle(radians);
    },
    __spin: () => angle,
    /** Debug only: show or hide the layers, to judge one at a time. */
    __show(layers) {
      stars.visible = layers.notes ?? true;
      links.visible = layers.links ?? true;
      cortex.visible = layers.cortex ?? true;
      cortexMaterial.uniforms.uFade.value = (layers.boost ?? 1) * shell;
      layer?.show(layers);
      dirty = true;
    },
    /** Debug only: the cortex cloud's size and how long it took to build (0 until built). */
    /** Debug only: the variant's own counts and build times (empty on the Brain). */
    __variant: () => layer?.debug() ?? {},
    __cortex: () => ({ count: cortex.geometry.drawRange.count === Infinity ? 0 : cortex.geometry.drawRange.count, ms: cortexMs, fieldMs: layout.field.ms }),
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
      const i = id === null ? undefined : index.get(id);
      if (layer && i !== undefined && visible(i)) layer.fire(i);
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
      model.updateMatrixWorld();
      locateEye();
      const { facing: _facing, ...point } = toScreen(i);
      return point;
    },
    regionAnchors: (): RegionAnchor[] => layout.anchors.map((a) => ({ ...a, position: spun(a.position) })),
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
      for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      win.clearTimeout(cortexTimer);
      if (!hadClass) container.classList.remove("ng-brain");
      if (extraClass) container.classList.remove(extraClass);
      layer?.dispose();
      dropHighlight();
      paths.dispose();
      marks.dispose();
      stars.geometry.dispose();
      links.geometry.dispose();
      cortex.geometry.dispose();
      noteMaterial.dispose();
      linkMaterial.dispose();
      cortexMaterial.dispose();
      highlightMaterial.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
}
