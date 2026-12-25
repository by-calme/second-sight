// The Vesta renderer: the vault as a rubble-pile asteroid, drawn in white hairlines on pure black. The body is an
// elongated, lumpy, cratered shape (a deterministic height field); its surface is engraved with dense contour
// slices that bend round craters, bright crater rims with terraced walls and nested rings, boulders as small
// outlined blobs, and fine grooves. The silhouette is the brightest line; the side turned from the sun is dimmer.
// Folders are strips along the long axis, notes are dots on the surface, and the unfiled core sits in the giant
// crater. Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on demand.
// No colour, glow, bloom, haze or fill.
//
// A black, depth-only solid of the same shape hides what is behind it, so every line sits a hair above it and
// disappears behind rims and the far side. The asteroid itself tumbles (a torque-free rigid body: the spin axis
// wobbles and precesses), there is no camera turntable; notes ride the surface, and pick/project follow them.
//
// Motion is frame-rate independent: the tumble's pace is eased by a critically damped spring. Hovering a note (or
// dragging) eases it to a hold; Calm runs at half the pace and half as often; Off eases to rest, then drawing stops.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import {
  approach,
  buildAsteroidLinks,
  buildBody,
  buildBoulders,
  buildContours,
  buildGrooves,
  buildMesh,
  buildRims,
  buildSilhouette,
  buildStars,
  computeAsteroidLayout,
  eachAsteroidSegment,
  initialTumble,
  MOTION,
  rayHit,
  regionAt,
  springStep,
  stepTumble,
  tumbleAt,
  type AsteroidLayout,
  type LineSet,
  type Tumble,
} from "./asteroid";
import {
  asteroidDepthFragment,
  asteroidLineFragment,
  asteroidLineVertex,
  asteroidNoteFragment,
  asteroidNoteVertex,
  asteroidSilhouetteVertex,
  asteroidSolidVertex,
  asteroidStarFragment,
  asteroidStarVertex,
} from "./asteroid-shaders";
import { createFanLatch } from "./hover-hull";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const RESUME_MS = 2000; // the tumble resumes this long after the last input
const FRAME_HOLD_MS = 1500; // after a frameView, the tumble waits for the camera to arrive
const ELEVATION = (9 * Math.PI) / 180; // the opening view looks down this far
const BOUND = 108; // the body fits in a sphere of this radius
const FILL = 0.76; // of the view's half height, for the bounding sphere
const LENS = 26; // degrees: the vertical field of view
const FACING = 0.12; // notes are pickable and on screen when the ground faces the eye this much
const SIL_BASE = 0.95;
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

const segment: SegmentFn = (layout, a, b, emit, segments) => eachAsteroidSegment(layout as unknown as AsteroidLayout, a, b, emit, segments);

export const createAsteroidRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-asteroid");
  container.classList.add("ng-asteroid");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 12000);
  // The asteroid: everything of its own is a child, and the tumble is this group's quaternion.
  const rock = new THREE.Group();
  scene.add(rock);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const shared = { uLight: { value: new THREE.Vector3(-0.55, 0.5, 0.67).normalize() }, uHover: { value: 0 } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (gain: number, term = 0.5, limb = 0.7): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: asteroidLineVertex,
      fragmentShader: asteroidLineFragment,
      uniforms: { uFade: { value: 1 }, uGain: { value: gain }, uTerm: { value: term }, uLimb: { value: limb }, ...shared },
      ...lineBlend,
    });
  const contourMaterial = lineMaterial(0.5);
  const rimMaterial = lineMaterial(0.45, 0.35, 0.5);
  const boulderMaterial = lineMaterial(1.0, 0.4, 0.4);
  const grooveMaterial = lineMaterial(0.9, 0.4, 0.4);
  const linkMaterial = lineMaterial(0, 0.2, 0);
  const highlightMaterial = lineMaterial(0, 0.1, 0);
  const silMaterial = new THREE.ShaderMaterial({
    vertexShader: asteroidSilhouetteVertex,
    fragmentShader: asteroidLineFragment,
    uniforms: { uFade: { value: 1 }, uBase: { value: SIL_BASE }, ...shared },
    ...lineBlend,
  });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: asteroidSolidVertex,
    fragmentShader: asteroidDepthFragment,
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const starMaterial = new THREE.ShaderMaterial({
    vertexShader: asteroidStarVertex,
    fragmentShader: asteroidStarFragment,
    uniforms: { uDpr: view.uDpr },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: asteroidNoteVertex,
    fragmentShader: asteroidNoteFragment,
    uniforms: {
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
  // Search paths and routes are hidden behind the body like everything else.
  const occlude = (): void => {
    paths.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.depthTest = true;
    });
  };
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);

  const lineGeometry = (set: LineSet): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(set.pos, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(set.alpha, 1));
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
  const body = timed("body", () => buildBody(design.seed));
  const mesh = timed("mesh", () => buildMesh(body));
  const solidGeometry = new THREE.BufferGeometry();
  solidGeometry.setAttribute("position", new THREE.BufferAttribute(mesh.solid, 3));
  solidGeometry.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  const solid = new THREE.Mesh(solidGeometry, depthMaterial);
  const silhouette = timed("silhouette", () => buildSilhouette(mesh));
  const silGeometry = new THREE.BufferGeometry();
  silGeometry.setAttribute("position", new THREE.BufferAttribute(silhouette.pos, 3));
  silGeometry.setAttribute("aNa", new THREE.BufferAttribute(silhouette.na, 3));
  silGeometry.setAttribute("aNb", new THREE.BufferAttribute(silhouette.nb, 3));
  const outline = new THREE.LineSegments(silGeometry, silMaterial);
  const contours = new THREE.LineSegments(
    timed("contours", () => lineGeometry(buildContours(body, undefined, mesh))),
    contourMaterial,
  );
  const rims = new THREE.LineSegments(
    timed("rims", () => lineGeometry(buildRims(body))),
    rimMaterial,
  );
  const boulders = new THREE.LineSegments(
    timed("boulders", () => lineGeometry(buildBoulders(body, design.seed))),
    boulderMaterial,
  );
  const grooves = new THREE.LineSegments(
    timed("grooves", () => lineGeometry(buildGrooves(body, design.seed))),
    grooveMaterial,
  );
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const notes = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  const field = timed("stars", () => buildStars(design.seed));
  const starGeometry = new THREE.BufferGeometry();
  {
    const far = new Float32Array(field.dir.length);
    for (let i = 0; i < far.length; i++) far[i] = field.dir[i] * 5200;
    starGeometry.setAttribute("position", new THREE.BufferAttribute(far, 3));
    starGeometry.setAttribute("aBright", new THREE.BufferAttribute(field.bright, 1));
  }
  const starfield = new THREE.Points(starGeometry, starMaterial);
  let highlight: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [starfield, -14],
    [solid, -11],
    [contours, -9],
    [grooves, -8],
    [boulders, -8],
    [rims, -7],
    [outline, -7],
    [links, -6],
    [notes, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  scene.add(starfield);
  rock.add(solid, contours, grooves, boulders, rims, outline, links, notes, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: AsteroidLayout = computeAsteroidLayout(graph, design.seed, body);
  let linkData: ReturnType<typeof buildAsteroidLinks> = buildAsteroidLinks(layout, []);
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

  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  const tumble: Tumble = initialTumble(design.seed);
  let pose = 0; // counts attitude changes: part of the view key
  // The tumble's eased pace (value, rate): 0 held, 1 Full, 0.5 Calm.
  const live = { turn: 0, turnRate: 0, seconds: 0 };
  // The pointer over the body (not a note): a value that eases 0 to 1, behind a latch.
  const latch = createFanLatch(250);
  let over: { x: number; y: number } | null = null;
  let hoverValue = 0;
  let hoverTarget = 0;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const turnTarget = (now: number): number => (shouldTurn(now) ? rate() : 0);

  function shouldTurn(now: number): boolean {
    return level !== "off" && !reducedMotion && !dragging && hovered === null && !paths.active && focus === null && now - activity >= RESUME_MS;
  }

  /** Ease the tumble's pace toward target: quickly to a hold, gently back. */
  function easeTurn(target: number, dt: number, hold: boolean): void {
    const omega = target < live.turn ? (hold ? MOTION.easeHold : MOTION.easeLevel) : target > live.turn && live.turn < 1e-3 ? MOTION.easeResume : MOTION.easeLevel;
    const [v, r] = springStep(live.turn, live.turnRate, target, omega, dt);
    const settled = Math.abs(v - target) < 1e-4 && Math.abs(r) < 1e-4;
    live.turn = settled ? target : v;
    live.turnRate = settled ? 0 : r;
  }

  /** Is anything still moving (or about to)? */
  function moving(now: number): boolean {
    const t = turnTarget(now);
    return t > 0 || live.turn !== t || hoverValue !== hoverTarget;
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number, now: number): void {
    easeTurn(turnTarget(now), dt, holding() || !shouldTurn(now));
    if (live.turn !== 0) {
      stepTumble(tumble, dt * live.turn);
      live.seconds += dt * live.turn;
      place();
    }
    hoverValue = running() ? approach(hoverValue, hoverTarget, dt * 1000, MOTION.hoverMs) : hoverTarget;
    shared.uHover.value = hoverValue;
    dirty = true;
  }

  function place(): void {
    rock.quaternion.set(tumble.q[1], tumble.q[2], tumble.q[3], tumble.q[0]);
    rock.updateMatrixWorld(true);
    pose++;
    viewKey = "";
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
  const onOver = (e: Event): void => {
    const p = e as PointerEvent;
    if (p.pointerType === "touch") return;
    const rect = canvas.getBoundingClientRect();
    over = { x: p.clientX - rect.left, y: p.clientY - rect.top };
    judgeHover(performance.now());
  };
  const onOut = (): void => {
    over = null;
    judgeHover(performance.now());
  };
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [container, "pointerdown", press, { capture: true, passive: true }],
    [container, "pointermove", touch, { capture: true, passive: true }],
    [container, "wheel", touch, { capture: true, passive: true }],
    [container, "keydown", touch, { capture: true, passive: true }],
    [win, "pointerup", release, { capture: true, passive: true }],
    [win, "pointercancel", release, { capture: true, passive: true }],
    [canvas, "pointermove", onOver, { passive: true }],
    [canvas, "pointerleave", onOut, { passive: true }],
  ];
  for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const inverse = new THREE.Matrix4();
  const localRay = new THREE.Ray();

  /** The ray under a canvas point, in the body's own frame. */
  function bodyRay(x: number, y: number): THREE.Ray {
    camera.updateMatrixWorld();
    rock.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(rock.matrixWorld).invert();
    return localRay.copy(raycaster.ray).applyMatrix4(inverse);
  }

  /** Is the pointer over the body itself (and not a note)? The latch keeps it from flickering at the edge. */
  function judgeHover(now: number): void {
    let inside = false;
    if (over !== null && hovered === null) {
      const ray = bodyRay(over.x, over.y);
      inside = rayHit(ray.origin.toArray(), ray.direction.toArray()) !== null;
    }
    const open = latch.update(inside, now);
    const next = open ? 1 : 0;
    if (next !== hoverTarget) {
      hoverTarget = next;
      if (!running()) {
        hoverValue = hoverTarget;
        shared.uHover.value = hoverValue;
        dirty = true;
      }
    }
  }

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the body's own frame

  function paintStars(): void {
    const flags = notes.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
    if (!flags) return;
    const h = hovered === null ? undefined : index.get(hovered);
    const hoverIndex = h !== undefined && visible(h) ? h : undefined;
    const near = new Set(hoverIndex === undefined ? [] : neighbours[hoverIndex]);
    const s = selected === null ? undefined : index.get(selected);
    const strength = notes.geometry.getAttribute("aFocus") as THREE.BufferAttribute;
    graph.nodes.forEach((_, i) => {
      let state = 0;
      if (!visible(i)) state = 4;
      else if (hoverIndex !== undefined) state = i === hoverIndex ? 1 : near.has(i) ? 2 : i === s ? 0 : 3;
      flags.setXY(i, state, i === s && state !== 4 ? 1 : 0);
      strength.setX(i, weight(i));
    });
    flags.needsUpdate = strength.needsUpdate = true;
    linkMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.3;
    // The rest of the body steps back a little while a note is read.
    const quiet = hoverIndex === undefined;
    contourMaterial.uniforms.uFade.value = quiet ? 1 : 0.55;
    rimMaterial.uniforms.uFade.value = quiet ? 1 : 0.6;
    boulderMaterial.uniforms.uFade.value = quiet ? 1 : 0.6;
    grooveMaterial.uniforms.uFade.value = quiet ? 1 : 0.6;
    shownHover = hoverIndex;
    shownSelected = s;
    rebuildHighlight(hoverIndex, s);
    paintMarks();
    dirty = true;
  }

  function paintMarks(): void {
    if (!marks.object.visible) return;
    const flags = notes.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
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
    rock.remove(highlight);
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
        eachAsteroidSegment(layout, from, other, (p, q) => {
          positions.push(...p, ...q);
          alphas.push(a, a);
        });
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, 0.8, undefined);
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alphas, 1));
    highlight = new THREE.LineSegments(geometry, highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    rock.add(highlight);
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
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : hoveredRegion === "" ? -1 : NONE;
    const now = performance.now();
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    fade = { from: hoverMix(now), to: value === NONE ? 0 : 1, start: now };
    dirty = true;
  }

  function paintPaths(): void {
    const onPath = notes.geometry.getAttribute("aPath") as THREE.BufferAttribute | undefined;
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
    layout = computeAsteroidLayout(graph, design.seed, body);
    const folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }

    const n = graph.nodes.length;
    const noteGeometry = new THREE.BufferGeometry();
    const attribute = (name: string, array: Float32Array, size: number): void => {
      noteGeometry.setAttribute(name, new THREE.BufferAttribute(array, size));
    };
    attribute("position", layout.positions, 3);
    attribute("aNormal", layout.normals, 3);
    attribute("aSize", layout.sizes, 1);
    attribute("aBright", layout.bright, 1);
    attribute("aFlags", new Float32Array(n * 2), 2);
    attribute("aFocus", new Float32Array(n).fill(1), 1);
    attribute("aRegion", Float32Array.from(layout.regionIndex), 1);
    attribute("aPath", new Float32Array(n), 1);
    attribute("aHub", Float32Array.from(layout.hub), 1);
    notes.geometry.dispose();
    notes.geometry = noteGeometry;
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildAsteroidLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    marks.set(index, layout, new Map());
    viewKey = "";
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
    rock.worldToLocal(eye);
  }

  /** Can the camera see note i? Its ground must face the eye (craters are shallow, and notes avoid them). */
  function seen(i: number): boolean {
    const P = layout.positions;
    const N = layout.normals;
    const dx = eye.x - P[i * 3];
    const dy = eye.y - P[i * 3 + 1];
    const dz = eye.z - P[i * 3 + 2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return (N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz) / len > FACING;
  }

  let seenFlag = new Uint8Array(0);
  let screen = new Float32Array(0);
  let viewKey = "";

  function refreshView(): void {
    camera.updateMatrixWorld();
    rock.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${pose}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(layout.positions, i * 3).applyMatrix4(rock.matrixWorld);
      const depth = vector.distanceTo(camera.position);
      vector.applyMatrix4(camera.matrixWorldInverse);
      const inFront = vector.z < -camera.near;
      vector.applyMatrix4(camera.projectionMatrix);
      const x = ((vector.x + 1) / 2) * width;
      const y = ((1 - vector.y) / 2) * height;
      screen[i * 3] = x;
      screen[i * 3 + 1] = y;
      screen[i * 3 + 2] = depth;
      const on = inFront && x >= 0 && x <= width && y >= 0 && y <= height && seen(i);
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

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    // Otherwise the region under the pointer: where its ray first meets the body (the base shape, a little grown).
    const ray = bodyRay(x, y);
    const hit = rayHit(ray.origin.toArray(), ray.direction.toArray());
    if (!hit) return null;
    const len = Math.hypot(hit[0], hit[1], hit[2]) || 1;
    const r = regionAt(layout, hit[0], [hit[0] / len, hit[1] / len, hit[2] / len]);
    if (r === null) return null;
    if (r === -1) return "";
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: Vec3): Vec3 => {
    rock.updateMatrixWorld(true);
    vector.fromArray(p).applyMatrix4(rock.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the asteroid, its bounding sphere filling about seven tenths of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const alpha = Math.atan(FILL * Math.min(tanV, tanH));
    const d = BOUND / Math.sin(alpha);
    return { position: [0, d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS;
    rock.updateMatrixWorld(true);
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(rock.matrixWorld));
    // Look at the notes from straight above them, a little raised; the asteroid stays centred.
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    if (centre.lengthSq() < 1e-6) centre.set(0, 0, 1);
    const back = centre.clone().normalize().add(new THREE.Vector3(0, 0.22, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 1.5 * BOUND;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 1.4 * BOUND), 4.2 * BOUND);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    rock.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    shared.uHover.value = hoverValue;
    if (paths.active) paths.update(now / 1000);
    if (turning || live.turn > 0) paintMarks();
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
    // On wide panes the asteroid sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(165, w * 0.1)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    viewKey = "";
    dirty = true;
  }

  function tick(time: number): void {
    raf = win.requestAnimationFrame(tick);
    const dt = last ? time - last : 16;
    last = time;
    ticks.forEach((cb) => cb(dt));
    const now = performance.now();
    turning = shouldTurn(now);
    if (over !== null || latch.open) judgeHover(now);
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
      hoverValue = hoverTarget;
      shared.uHover.value = hoverValue;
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
    __setTumble(seconds: number): void;
    __tumble(): { q: number[]; w: number[]; seconds: number };
    __motion(): Record<string, number | boolean>;
    __hover(value: number): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; contours?: boolean; rims?: boolean; boulders?: boolean; grooves?: boolean; outline?: boolean; stars?: boolean }): void;
    __build(): Record<string, number>;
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
    /** Debug only: run the tumble for ms as if nothing held it, then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      live.turn = rate();
      live.turnRate = 0;
      for (let k = 0; k < steps; k++) step(ms / steps / 1000, performance.now() + RESUME_MS + 1e6);
      draw();
    },
    /** Debug only: put the asteroid where it is `seconds` of full-pace tumble after the start. */
    __setTumble(seconds) {
      const t = tumbleAt(design.seed, seconds);
      tumble.q = t.q;
      tumble.w = t.w;
      live.seconds = seconds;
      place();
    },
    __tumble: () => ({ q: [...tumble.q], w: [...tumble.w], seconds: live.seconds }),
    __motion: () => ({
      turn: live.turn,
      seconds: live.seconds,
      hover: hoverValue,
      hoverTarget,
      latch: latch.open,
      turning,
      moving: moving(performance.now()),
    }),
    __hover(value) {
      hoverTarget = value;
      hoverValue = value;
      shared.uHover.value = value;
      dirty = true;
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
      notes.visible = notesShown;
      links.visible = layers.links ?? true;
      contours.visible = layers.contours ?? true;
      rims.visible = layers.rims ?? true;
      boulders.visible = layers.boulders ?? true;
      grooves.visible = layers.grooves ?? true;
      outline.visible = layers.outline ?? true;
      starfield.visible = layers.stars ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      contourVertices: contours.geometry.getAttribute("position").count,
      rimVertices: rims.geometry.getAttribute("position").count,
      boulderVertices: boulders.geometry.getAttribute("position").count,
      grooveVertices: grooves.geometry.getAttribute("position").count,
      silhouetteEdges: silhouette.edges,
      craters: body.craters,
      boulders: body.boulders,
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
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-asteroid");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, contours, grooves, boulders, rims, outline, links, notes, starfield]) object.geometry.dispose();
      for (const material of [contourMaterial, rimMaterial, boulderMaterial, grooveMaterial, linkMaterial, highlightMaterial, silMaterial, depthMaterial, starMaterial, noteMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
