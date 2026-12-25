// The Arbor renderer: the vault as an ancient oak, drawn in white hairlines on pure black. A massive trunk with
// deep bark furrows, a broad crown of gnarled limbs ending in clusters of small leaf outlines, a root system
// mirroring the crown below ground, and a few faint contour rings of earth. Notes are the leaves at the twig tips
// (the best-linked on the bigger limbs near the trunk); folders are sectors of the crown. Fills the same
// GraphRenderer contract as the other designs (see contract.ts) and draws on demand. No colour, glow, bloom or fill.
//
// Black, depth-only tubes along the trunk and the bigger limbs hide what is behind them, so every line sits a
// hair outside its tube. The wind is all in the vertex shaders: every vertex carries a flexibility (about 0 on
// the trunk, 1 on a twig tip; 0 on the roots) and moves by one smooth function of its rest position, so the whole
// canopy sways as one thing, more with height and thinness, with the phase running through the crown. A hover
// over the tree sends a gust across it: a travelling swell with the leaves fluttering harder, then calm.
//
// Motion is frame-rate independent: the turn and the wind run on speeds eased by critically damped springs.
// Hovering a note holds the wind (within about 300 ms) so it can be read; Calm runs at half speed and half as
// often; Off eases to rest, then drawing stops.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import { convexHull, createFanLatch, insideHull } from "./hover-hull";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";
import {
  approach,
  buildLeaves,
  buildSolid,
  buildTree,
  buildTreeLinks,
  buildWood,
  computeTreeLayout,
  eachTreeSegment,
  gustAmplitude,
  gustFront,
  localWind,
  MOTION,
  occluded,
  springStep,
  stillState,
  swayOffset,
  type Strips,
  type SwayState,
  type Tree,
  type TreeLayout,
} from "./tree";
import { treeDepthFragment, treeLineFragment, treeLineVertex, treeNoteFragment, treeNoteVertex, treeSolidVertex } from "./tree-shaders";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const RESUME_MS = 2000; // the turn resumes this long after the last input
const FRAME_HOLD_MS = 1500; // after a frameView, the turn waits for the camera to arrive
const ELEVATION = (13 * Math.PI) / 180; // the opening view looks down this far: the ground rings open into ellipses
const FILL = 0.8; // of the view's half height, for the tree
const LENS = 26; // degrees: the vertical field of view
const LATCH_MS = 250;
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

const segment: SegmentFn = (layout, a, b, emit, segments) => eachTreeSegment(layout as unknown as TreeLayout, a, b, (p, q) => emit(p, q), segments);

export const createTreeRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-tree");
  container.classList.add("ng-tree");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The tree turns about its own trunk; the group is shifted down so the middle of crown plus roots is the origin.
  const globe = new THREE.Group();
  scene.add(globe);

  const build: Record<string, number> = {};
  const timed = <T>(name: string, fn: () => T): T => {
    const t = performance.now();
    const out = fn();
    build[name] = performance.now() - t;
    return out;
  };
  const tree: Tree = timed("tree", () => buildTree(design.seed));
  const centreY = (tree.bounds.min[1] + tree.bounds.max[1]) / 2;
  const reachX = Math.max(Math.abs(tree.bounds.min[0]), Math.abs(tree.bounds.max[0]), Math.abs(tree.bounds.min[2]), Math.abs(tree.bounds.max[2]));
  const halfH = (tree.bounds.max[1] - tree.bounds.min[1]) / 2;
  globe.position.y = -centreY;

  // The wind's uniforms, shared by every material that moves.
  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const windUniforms = {
    uTime: { value: 0 },
    uAmp: { value: 0 },
    uWind: { value: new THREE.Vector2(1, 0) },
    uGust: { value: new THREE.Vector4(0, 0, 1, 0) },
    uFlutter: { value: 1 },
  };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (rim: number): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({ vertexShader: treeLineVertex, fragmentShader: treeLineFragment, uniforms: { ...windUniforms, uFade: { value: 1 }, uRim: { value: rim } }, ...lineBlend });
  const woodMaterial = lineMaterial(0.34);
  const leafMaterial = lineMaterial(1);
  const linkMaterial = lineMaterial(1);
  const highlightMaterial = lineMaterial(1);
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: treeSolidVertex,
    fragmentShader: treeDepthFragment,
    uniforms: { ...windUniforms },
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: treeNoteVertex,
    fragmentShader: treeNoteFragment,
    uniforms: {
      ...windUniforms,
      uDpr: view.uDpr,
      uHoverRegion: { value: NONE },
      uHoverMix: { value: 0 },
      uSearch: { value: 0 },
      uDensity: { value: 1 },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  // Search paths and routes are hidden behind the limbs like everything else.
  const occlude = (): void => {
    paths.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.depthTest = true;
    });
  };
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);

  const stripGeometry = (set: Strips): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(set.pos, 3));
    geometry.setAttribute("aFlex", new THREE.Float32BufferAttribute(set.flex, 1));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(set.alpha, 1));
    geometry.setAttribute("aNorm", new THREE.Float32BufferAttribute(set.norm, 3));
    geometry.setAttribute("aLeaf", new THREE.Float32BufferAttribute(set.leaf, 2));
    geometry.setIndex(new THREE.BufferAttribute(set.index.length > 65000 ? Uint32Array.from(set.index) : Uint16Array.from(set.index), 1));
    return geometry;
  };

  // Fixed parts, built once.
  const wood = new THREE.LineSegments(
    timed("wood", () => stripGeometry(buildWood(tree, design.seed))),
    woodMaterial,
  );
  const leaves = new THREE.LineSegments(
    timed("leaves", () => stripGeometry(buildLeaves(tree, design.seed))),
    leafMaterial,
  );
  const solid = new THREE.Mesh(
    timed("solid", () => {
      const s = buildSolid(tree);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(s.pos, 3));
      g.setAttribute("aFlex", new THREE.Float32BufferAttribute(s.flex, 1));
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(s.index), 1));
      return g;
    }),
    depthMaterial,
  );
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [solid, -11],
    [wood, -9],
    [leaves, -8],
    [links, -6],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  globe.add(solid, wood, leaves, links, stars, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: TreeLayout = computeTreeLayout(graph, design.seed, tree);
  let linkData: ReturnType<typeof buildTreeLinks> = buildTreeLinks(layout, []);
  let neighbours: number[][] = [];
  let fade = { from: 0, to: 0, start: 0 };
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

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let drawn = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();

  /* --------------------------------------------------------------- motion */

  // The first view: a little off front-on, shifted a little per vault.
  let angle = design.azimuth * 0.5;
  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  const windAngle = design.azimuth * 1.6;
  // Eased speeds (value, rate): the turn's pace, and the wind's strength. The clock runs the sway.
  const live = {
    turn: 0,
    turnRate: 0,
    pace: 0,
    paceRate: 0,
    clock: 0, // motion seconds: drives the breeze
    hover: 0, // 0..1, the pointer over the tree (latched)
    gustT: -1, // seconds into the running gust, -1 when none
    gustAngle: 0, // world direction the gust travels
  };
  /** Debug: a frozen gust progress (0..1), or null. */
  let gustPin: number | null = null;
  const sway: SwayState = stillState();
  let swayVersion = 0;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  /** The wind is held while a note is read or search paths are drawn (they do not sway). */
  const holding = (): boolean => hovered !== null || paths.active;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const turnTarget = (now: number): number => (shouldTurn(now) ? rate() : 0);
  const paceTarget = (): number => (!running() || holding() ? 0 : 1);
  const gustSeconds = (): number => MOTION.gust / rate();

  function shouldTurn(now: number): boolean {
    return level !== "off" && !reducedMotion && !dragging && hovered === null && !paths.active && focus === null && now - activity >= RESUME_MS;
  }

  /** Ease one (value, rate) pair toward target: quickly to a hold, gently back. */
  function ease(key: "turn" | "pace", target: number, dt: number, hold: boolean): void {
    const rateKey = ({ turn: "turnRate", pace: "paceRate" } as const)[key];
    const omega = target < live[key] ? (hold ? MOTION.easeHold : MOTION.easeLevel) : target > live[key] && live[key] < 1e-3 ? MOTION.easeResume : MOTION.easeLevel;
    const [v, r] = springStep(live[key], live[rateKey], target, omega, dt);
    const settled = Math.abs(v - target) < 1e-4 && Math.abs(r) < 1e-4;
    live[key] = settled ? target : v;
    live[rateKey] = settled ? 0 : r;
  }

  /** Is anything still moving (or about to)? */
  function moving(now: number): boolean {
    const t = turnTarget(now);
    return t > 0 || live.turn !== t || live.pace !== paceTarget() || live.pace > 0 || live.gustT >= 0 || live.hover !== (latch.open ? 1 : 0);
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number, now: number): void {
    const hold = holding() || !shouldTurn(now);
    ease("turn", turnTarget(now), dt, hold);
    ease("pace", paceTarget(), dt, holding());
    const full = (2 * Math.PI) / MOTION.turn;
    if (live.turn !== 0) angle += full * dt * live.turn;
    if (live.pace > 0) live.clock += dt * rate();
    live.hover = approach(live.hover, latch.open ? 1 : 0, dt, MOTION.hover);
    if (live.gustT >= 0 && gustPin === null) {
      live.gustT += dt;
      if (live.gustT >= gustSeconds()) live.gustT = -1;
    }
    place();
  }

  /** The gust's progress, 0..1 (or -1 when none). */
  const gustProgress = (): number => (gustPin !== null ? gustPin : live.gustT < 0 ? -1 : live.gustT / gustSeconds());

  function place(): void {
    globe.rotation.y = angle;
    globe.updateMatrixWorld(true);
    const g = gustProgress();
    const w = localWind(windAngle, angle);
    sway.time = live.clock;
    sway.amp = live.pace;
    sway.wx = w[0];
    sway.wz = w[1];
    if (g >= 0) {
      const gd = localWind(live.gustAngle, angle);
      sway.gx = gd[0];
      sway.gz = gd[1];
      sway.gustFront = gustFront(g);
      sway.gustAmp = gustAmplitude(g) * (gustPin !== null ? 1 : Math.min(1, live.pace * 1.2));
    } else {
      sway.gustAmp = 0;
    }
    windUniforms.uTime.value = sway.time;
    windUniforms.uAmp.value = sway.amp;
    windUniforms.uWind.value.set(sway.wx, sway.wz);
    windUniforms.uGust.value.set(sway.gustFront, sway.gustAmp, sway.gx, sway.gz);
    windUniforms.uFlutter.value = 1 + 0.5 * live.hover;
    swayVersion++;
    viewKey = "";
    dirty = true;
  }

  function setAngle(next: number): void {
    angle = next;
    place();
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

  /* ----------------------------------------------------------- hover gust */

  // The pointer over the tree itself (not a note): its projected hull, with a ~250 ms latch like the owl's. Each
  // entry sends one gust across the crown, from the side the pointer came in on.
  const latch = createFanLatch(LATCH_MS);
  let over: { x: number; y: number } | null = null;
  const onOver = (e: Event): void => {
    const p = e as PointerEvent;
    if (p.pointerType === "touch") return;
    const rect = canvas.getBoundingClientRect();
    over = { x: p.clientX - rect.left, y: p.clientY - rect.top };
  };
  const onOut = (): void => {
    over = null;
  };
  canvas.addEventListener("pointermove", onOver, { passive: true });
  canvas.addEventListener("pointerleave", onOut, { passive: true });

  let hullAt = "";
  let hull: [number, number][] = [];
  function treeHull(): [number, number][] {
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}`;
    if (key === hullAt) return hull;
    hullAt = key;
    const v = new THREE.Vector3();
    hull = convexHull(
      tree.frame.map((p): [number, number] => {
        v.set(p[0], p[1], p[2]).applyMatrix4(globe.matrixWorld).project(camera);
        return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
      }),
    );
    return hull;
  }

  /** Start a gust travelling across the crown, away from the side of the tree the pointer is on. */
  function startGust(fromX: number): void {
    camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const mid = treeHull().reduce((s, p) => s + p[0], 0) / Math.max(1, hull.length);
    const dir = fromX < mid ? 1 : -1;
    live.gustAngle = Math.atan2(right.z * dir, right.x * dir);
    live.gustT = 0;
  }

  function stepHover(now: number): void {
    if (over === null && !latch.open) return;
    const was = latch.open;
    const inside = over !== null && insideHull(treeHull(), over.x, over.y);
    const isOpen = latch.update(inside, now);
    if (isOpen && !was) {
      if (running() && hovered === null && !paths.active && live.gustT < 0 && over) startGust(over.x);
      // Off or reduced motion: the effect's end state (calm) is already showing; the latched value just jumps.
      if (!running()) live.hover = 1;
    }
    if (!isOpen && was && !running()) live.hover = 0;
    dirty = dirty || live.hover !== (latch.open ? 1 : 0);
  }

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the tree's own frame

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
    // The rest of the tree steps back a little while a note is read.
    woodMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.75;
    leafMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.55;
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
    globe.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function rebuildHighlight(h: number | undefined, s: number | undefined): void {
    dropHighlight();
    const positions: number[] = [];
    const alphas: number[] = [];
    const flexes: number[] = [];
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      for (const other of others) {
        eachTreeSegment(layout, from, other, (p, q, ta, tb) => {
          positions.push(...p, ...q);
          alphas.push(a, a);
          flexes.push(layout.flex[from] + (layout.flex[other] - layout.flex[from]) * ta, layout.flex[from] + (layout.flex[other] - layout.flex[from]) * tb);
        });
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, 0.8, undefined);
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alphas, 1));
    geometry.setAttribute("aFlex", new THREE.Float32BufferAttribute(flexes, 1));
    geometry.setAttribute("aNorm", new THREE.Float32BufferAttribute(new Float32Array(positions.length), 3));
    geometry.setAttribute("aLeaf", new THREE.Float32BufferAttribute(new Float32Array(alphas.length * 2), 2));
    highlight = new THREE.LineSegments(geometry, highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    globe.add(highlight);
  }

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
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : NONE;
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
    paths.set(layout as unknown as BrainLayout, resolved.filter((path) => path.length > 0));
    occlude();
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  function setData(next: GraphData): void {
    if (disposed) return;
    const t = performance.now();
    graph = next;
    layout = computeTreeLayout(graph, design.seed, tree);
    const folders = graph.nodes.map((n) => n.folder);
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
    attribute("aHub", Float32Array.from(layout.hub), 1);
    attribute("aFlex", layout.flex, 1);
    stars.geometry.dispose();
    stars.geometry = starGeometry;
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);
    swayed = new Float32Array(n * 3);

    linkData = buildTreeLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    linkGeometry.setAttribute("aFlex", new THREE.BufferAttribute(linkData.flex, 1));
    linkGeometry.setAttribute("aNorm", new THREE.BufferAttribute(new Float32Array(linkData.position.length), 3));
    linkGeometry.setAttribute("aLeaf", new THREE.BufferAttribute(new Float32Array(linkData.alpha.length * 2), 2));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    marks.set(index, { positions: layout.positions, sizes: layout.sizes }, new Map());
    viewKey = "";
    regionHullKey = "";
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
    layoutMs = performance.now() - t;
  }

  /* ------------------------------------------------------------ projection */

  function locateEye(): void {
    eye.copy(camera.position);
    globe.worldToLocal(eye);
  }

  let seenFlag = new Uint8Array(0);
  let screen = new Float32Array(0);
  /** The notes where the wind has put them (the tree's frame). */
  let swayed = new Float32Array(0);
  let viewKey = "";
  const offset = [0, 0, 0];

  function refreshView(): void {
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}|${graph.nodes.length}|${swayVersion}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    const P = layout.positions;
    const moves = sway.amp > 0 || sway.gustAmp > 0;
    for (let i = 0; i < graph.nodes.length; i++) {
      let x0 = P[i * 3];
      let y0 = P[i * 3 + 1];
      let z0 = P[i * 3 + 2];
      if (moves) {
        swayOffset(x0, y0, z0, layout.flex[i], sway, offset);
        x0 += offset[0];
        y0 += offset[1];
        z0 += offset[2];
      }
      swayed[i * 3] = x0;
      swayed[i * 3 + 1] = y0;
      swayed[i * 3 + 2] = z0;
      vector.set(x0, y0, z0).applyMatrix4(globe.matrixWorld);
      const depth = vector.distanceTo(camera.position);
      vector.applyMatrix4(camera.matrixWorldInverse);
      const inFront = vector.z < -camera.near;
      vector.applyMatrix4(camera.projectionMatrix);
      const x = ((vector.x + 1) / 2) * width;
      const y = ((1 - vector.y) / 2) * height;
      screen[i * 3] = x;
      screen[i * 3 + 1] = y;
      screen[i * 3 + 2] = depth;
      const on = inFront && x >= 0 && x <= width && y >= 0 && y <= height && !occluded(tree, eye.x, eye.y, eye.z, x0, y0, z0);
      seenFlag[i] = on ? 1 : 0;
      if (!on) continue;
      const core = (2.4 + 2.6 * Math.min(1, Math.max(0, (layout.sizes[i] - 1.15) / 0.8))) * density;
      const cell = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      const item = { i, x, y, reach: Math.max(HIT_PX, core / 2 + 2), depth };
      const list = grid.get(cell);
      if (list) list.push(item);
      else grid.set(cell, [item]);
    }
    // Garden marks follow the notes as they sway.
    if (moves && marks.object.visible) marks.move({ positions: swayed, sizes: layout.sizes });
  }

  const grid = new Map<string, { i: number; x: number; y: number; reach: number; depth: number }[]>();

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

  // Regions: the hull of each folder's projected leaves (at rest), the smallest one under the pointer.
  let regionHullKey = "";
  let regionHulls: { hull: [number, number][]; area: number }[] = [];
  function refreshRegionHulls(): void {
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}|${graph.nodes.length}`;
    if (key === regionHullKey) return;
    regionHullKey = key;
    const v = new THREE.Vector3();
    regionHulls = layout.tipsByRegion.map((tips) => {
      const pts = tips.map((t): [number, number] => {
        const p = tree.tips[t].p;
        v.set(p[0], p[1], p[2]).applyMatrix4(globe.matrixWorld).project(camera);
        return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
      });
      const h = convexHull(pts);
      let area = 0;
      for (let i = 0; i < h.length; i++) {
        const a = h[i];
        const b = h[(i + 1) % h.length];
        area += a[0] * b[1] - b[0] * a[1];
      }
      return { hull: h, area: Math.abs(area) / 2 };
    });
  }

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) return graph.nodes[index.get(star)!].folder;
    refreshRegionHulls();
    let best = -1;
    let bestArea = Infinity;
    regionHulls.forEach((r, i) => {
      if (!regionShown[i] || r.area >= bestArea || !insideHull(r.hull, x, y)) return;
      bestArea = r.area;
      best = i;
    });
    return best < 0 ? null : layout.regions[best].folder;
  }

  const spun = (p: Vec3): Vec3 => {
    globe.updateMatrixWorld(true);
    vector.fromArray(p).applyMatrix4(globe.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the tree, filling about four fifths of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const d = Math.max(halfH / (FILL * tanV), reachX / (FILL * tanH)) + 0.5 * reachX;
    return { position: [0, d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS;
    globe.updateMatrixWorld(true);
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(globe.matrixWorld));
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    // Look at the notes from outside the crown, a little raised, with the tree behind them.
    const back = new THREE.Vector3(centre.x, 0, centre.z);
    if (back.lengthSq() < 1) back.set(0, 0, 1);
    back.normalize().add(new THREE.Vector3(0, 0.2, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 150;
    for (const p of points) {
      const q = p.clone().sub(centre);
      dist = Math.max(dist, -q.dot(back) + Math.max(Math.abs(q.dot(right)) / tanH, Math.abs(q.dot(up)) / tanV));
    }
    dist = Math.min(Math.max(dist, 150), 3.2 * reachX);
    const pos = centre.clone().addScaledVector(back, dist);
    return { position: [pos.x, pos.y, pos.z], target: [centre.x, centre.y, centre.z] };
  }

  /* -------------------------------------------------------------- drawing */

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    if (paths.active) paths.update(now / 1000);
    if ((turning || live.turn > 0 || live.pace > 0) && marks.object.visible) paintMarks();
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
    // On wide panes the tree sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(165, w * 0.1)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    viewKey = "";
    hullAt = "";
    dirty = true;
  }

  function tick(time: number): void {
    raf = win.requestAnimationFrame(tick);
    const dt = last ? time - last : 16;
    last = time;
    ticks.forEach((cb) => cb(dt));
    const now = performance.now();
    stepHover(now);
    turning = shouldTurn(now);
    const busy = moving(now);
    if (busy) step(Math.min(dt, 100) / 1000, now);
    const feedback = level !== "off" && (paths.active || time - fade.start < HOVER_MS + 50);
    // Full: every frame. Calm: at most 30 frames a second. Off: things come to rest, then drawing stops.
    const go = feedback || (busy && (level !== "calm" || now - drawn >= CALM_MS));
    if (dirty || go) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") {
      turning = false;
      live.gustT = -1;
    }
    paths.setStill(level === "off");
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
  place();
  setData(graph);

  const api: GraphRenderer & {
    __advance(ms: number): void;
    __setSpin(radians: number): void;
    __spin(): number;
    __motion(): Record<string, number | boolean>;
    __setMotionState(state: { clock?: number; pace?: number }): void;
    __gust(progress: number | null, fromLeft?: boolean): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; wood?: boolean; leaves?: boolean; solid?: boolean }): void;
    __build(): Record<string, number>;
    __sway(i: number): number[];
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
      marks.set(index, { positions: layout.positions, sizes: layout.sizes }, new Map());
      paintStars();
    },
    /** Debug only: run the motion for ms as if nothing held it (turn, breeze, gust), then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      for (let k = 0; k < steps; k++) step(ms / steps / 1000, performance.now() + RESUME_MS + 1e6);
      draw();
    },
    __setSpin(radians) {
      setAngle(radians);
    },
    __spin: () => angle,
    __motion: () => ({
      angle,
      turn: live.turn,
      pace: live.pace,
      clock: live.clock,
      hover: live.hover,
      latched: latch.open,
      gust: gustProgress(),
      turning,
      moving: moving(performance.now()),
    }),
    __setMotionState(state) {
      if (state.clock !== undefined) live.clock = state.clock;
      if (state.pace !== undefined) {
        live.pace = state.pace;
        live.paceRate = 0;
      }
      place();
    },
    /** Debug only: freeze a gust at progress 0..1 (travelling left to right on screen unless fromLeft is false), or null to release. */
    __gust(progress, fromLeft = true) {
      gustPin = progress;
      if (progress !== null) {
        camera.updateMatrixWorld();
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        const dir = fromLeft ? 1 : -1;
        live.gustAngle = Math.atan2(right.z * dir, right.x * dir);
        if (live.gustT < 0) live.gustT = 0;
      } else live.gustT = -1;
      place();
      draw();
    },
    __camera(c) {
      setActive(false);
      camera.position.fromArray(c.eye);
      camera.up.fromArray(c.up ?? [0, 1, 0]);
      camera.lookAt(new THREE.Vector3().fromArray(c.target));
      camera.fov = c.fov;
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      viewKey = "";
      dirty = true;
    },
    __show(layers) {
      notesShown = layers.notes ?? true;
      stars.visible = notesShown;
      links.visible = layers.links ?? true;
      wood.visible = layers.wood ?? true;
      leaves.visible = layers.leaves ?? true;
      solid.visible = layers.solid ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      woodVertices: wood.geometry.getAttribute("position").count,
      woodSegments: (wood.geometry.index?.count ?? 0) / 2,
      leafVertices: leaves.geometry.getAttribute("position").count,
      leafSegments: (leaves.geometry.index?.count ?? 0) / 2,
      solidTriangles: (solid.geometry.index?.count ?? 0) / 3,
      linkVertices: links.geometry.getAttribute("position")?.count ?? 0,
      linksShown: linkData.shown,
      tips: tree.tips.length,
      branches: tree.branches.length,
      regions: layout.regions.length,
    }),
    /** Debug only: where the wind has put note i, in the tree's frame. */
    __sway(i) {
      refreshView();
      return [swayed[i * 3], swayed[i * 3 + 1], swayed[i * 3 + 2]];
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
      paintStars();
    },
    frameView,
    project(id) {
      const i = index.get(id);
      if (i === undefined) return null;
      refreshView();
      const point: ScreenPoint = { x: screen[i * 3], y: screen[i * 3 + 1], depth: screen[i * 3 + 2], onScreen: notesShown && seenFlag[i] === 1 };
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
      canvas.removeEventListener("pointermove", onOver);
      canvas.removeEventListener("pointerleave", onOut);
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-tree");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, wood, leaves, links, stars]) object.geometry.dispose();
      for (const material of [woodMaterial, leafMaterial, linkMaterial, highlightMaterial, depthMaterial, noteMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
