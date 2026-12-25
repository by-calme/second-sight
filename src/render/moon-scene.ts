// The Selene renderer: the vault as the Moon's real near side, drawn in white hairlines on pure black. The highlands
// are dense topographic contours, the maria smooth sparse flow lines inside hand-authored outlines, the craters
// bright rims with terraced walls, and Tycho, Copernicus, Kepler (and two more) throw their ray systems. It shows
// tonight's real phase, computed locally from the date: the lit side at full brightness, the night side at about
// 12% (earthshine), and a soft terminator of a few graded hairlines. Tidally locked, so there is no turntable;
// on Full a very slow libration (about six degrees in two axes over forty seconds) rocks it. Folders are vertical
// strips of the face, notes are dots on the surface, the better-linked ones on the bigger craters, and the unfiled
// core sits in Mare Tranquillitatis. Fills the same GraphRenderer contract as the other designs (see contract.ts)
// and draws on demand. No colour, glow, bloom, haze or fill.
//
// A black, depth-only ball hides the far side, so every line sits a hair above it and disappears behind the
// limb. The day and night are a multiplier computed in the vertex shaders from the surface normal and one sun
// uniform, so a phase change is one uniform and a rewrite of the (tiny) terminator buffer.
//
// Motion is frame-rate independent: the libration clock runs on a speed eased by a critically damped spring and
// its amplitude eases in and out, so nothing pops. Hovering a note (or dragging) holds it within about 300 ms;
// Calm runs at half the speed and half as often; Off eases to rest, then drawing stops. The pointer over the Moon
// itself (not a note) eases a hover value from 0 to 1 behind a 250 ms latch: the rays flare and the rims brighten.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import { createFanLatch } from "./hover-hull";
import {
  buildMoonLinks,
  computeMoonLayout,
  dayKey,
  eachMoonSegment,
  hoverStep,
  libration,
  MOON_R,
  MOTION,
  regionAt,
  springStep,
  sunDirection,
  terminatorPositions,
  tonightPhase,
  TERMINATOR,
  TERMINATOR_SEGMENTS,
  type MoonLayout,
} from "./moon";
import { buildTerrain, type LineBuffers, type Terrain } from "./moon-geo";
import {
  moonDepthFragment,
  moonLimbVertex,
  moonLineFragment,
  moonLineVertex,
  moonLinkVertex,
  moonNoteFragment,
  moonNoteVertex,
  moonSolidVertex,
  moonTerminatorVertex,
} from "./moon-shaders";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const FILL = 0.76; // of the view's half height, for the ball
const LENS = 26; // degrees: the vertical field of view
const FACING = 0.12; // notes are pickable and on screen when the ground faces the eye this much
const PHASE_CHECK_MS = 60_000; // the date is looked at once a minute
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

const segment: SegmentFn = (layout, a, b, emit, segments) => eachMoonSegment(layout as unknown as MoonLayout, a, b, emit, segments);

export const createMoonRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-moon");
  container.classList.add("ng-moon");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // Everything on the surface lives in `moon`, which rocks with the libration; the ball, terminator and limb are
  // world-fixed (the sun does not turn with the Moon's wobble, and the ball is round).
  const moon = new THREE.Group();
  scene.add(moon);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const sun = { value: new THREE.Vector3(0, 0, 1) };
  const hover = { value: 0 };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  /** A surface line material: `limb` is how much remains at the horizon, `at` where the fade starts and how wide it is. */
  const surfaceMaterial = (limb: number, at: [number, number]): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: moonLineVertex,
      fragmentShader: moonLineFragment,
      uniforms: { uSun: sun, uHover: hover, uFade: { value: 1 }, uLimb: { value: limb }, uLimbAt: { value: new THREE.Vector2(...at) } },
      ...lineBlend,
    });
  const contourMaterial = surfaceMaterial(0.04, [0.0, 0.62]);
  const hatchMaterial = surfaceMaterial(0.06, [0.0, 0.5]);
  const outlineMaterial = surfaceMaterial(0.2, [0.0, 0.4]);
  const craterMaterial = surfaceMaterial(0.12, [0.0, 0.5]);
  const rayMaterial = surfaceMaterial(0.15, [0.0, 0.5]);
  const linkMaterial = new THREE.ShaderMaterial({ vertexShader: moonLinkVertex, fragmentShader: moonLineFragment, uniforms: { uSun: sun, uFade: { value: 1 } }, ...lineBlend });
  const highlightMaterial = new THREE.ShaderMaterial({ vertexShader: moonLinkVertex, fragmentShader: moonLineFragment, uniforms: { uSun: sun, uFade: { value: 1 } }, ...lineBlend });
  const terminatorMaterial = new THREE.ShaderMaterial({
    vertexShader: moonTerminatorVertex,
    fragmentShader: moonLineFragment,
    uniforms: { uSun: sun, uHover: hover, uFade: { value: 1 } },
    ...lineBlend,
  });
  const limbMaterial = new THREE.ShaderMaterial({
    vertexShader: moonLimbVertex,
    fragmentShader: moonLineFragment,
    uniforms: { uSun: sun, uHover: hover },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: moonSolidVertex,
    fragmentShader: moonDepthFragment,
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: moonNoteVertex,
    fragmentShader: moonNoteFragment,
    uniforms: {
      uSun: sun,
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
  const paths = createBrainPaths(view.uDpr, (layout, a, b, emit, segments) => segment(layout, a, b, emit, segments));
  paths.setStill(level === "off");
  // Search paths and routes are hidden behind the limb like everything else.
  const occlude = (): void => {
    paths.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.depthTest = true;
    });
  };
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);

  const lineGeometry = (set: LineBuffers): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(set.pos, 3));
    geometry.setAttribute("aA", new THREE.BufferAttribute(set.alpha, 2));
    if (set.index) geometry.setIndex(new THREE.BufferAttribute(set.index, 1));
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
  const terrain: Terrain = timed("terrain", () => buildTerrain(design.seed));
  const solid = new THREE.Mesh(new THREE.SphereGeometry(MOON_R, 96, 64), depthMaterial);
  const contour = new THREE.LineSegments(timed("contour", () => lineGeometry(terrain.contour)), contourMaterial);
  const contourFar = new THREE.LineSegments(lineGeometry(terrain.contourFar), contourMaterial);
  const hatch = new THREE.LineSegments(lineGeometry(terrain.hatch), hatchMaterial);
  const outline = new THREE.LineSegments(lineGeometry(terrain.outline), outlineMaterial);
  const craters = new THREE.LineSegments(lineGeometry(terrain.craters), craterMaterial);
  const rays = new THREE.LineSegments(lineGeometry(terrain.rays), rayMaterial);
  // The terminator: a few circles, rewritten (not reallocated) when the phase changes.
  const termPos = new Float32Array(TERMINATOR.length * TERMINATOR_SEGMENTS * 2 * 3);
  const termAlpha = new Float32Array(TERMINATOR.length * TERMINATOR_SEGMENTS * 2 * 2);
  TERMINATOR.forEach(({ alpha }, line) => {
    for (let v = 0; v < TERMINATOR_SEGMENTS * 2; v++) {
      const at = (line * TERMINATOR_SEGMENTS * 2 + v) * 2;
      termAlpha[at] = alpha;
      termAlpha[at + 1] = Math.min(1, alpha * 1.3);
    }
  });
  const termGeometry = new THREE.BufferGeometry();
  const termAttr = new THREE.BufferAttribute(termPos, 3);
  termGeometry.setAttribute("position", termAttr);
  termGeometry.setAttribute("aA", new THREE.BufferAttribute(termAlpha, 2));
  const terminator = new THREE.LineSegments(termGeometry, terminatorMaterial);
  // The limb: the brightest hairline, with a faint second one just outside it.
  const LIMB_N = 360;
  const limbLoop = (a0: number, a1: number): THREE.LineLoop => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(LIMB_N * 3), 3));
    g.setAttribute("aA", new THREE.BufferAttribute(new Float32Array(LIMB_N * 2).map((_, i) => (i % 2 === 0 ? a0 : a1)), 2));
    const loop = new THREE.LineLoop(g, limbMaterial);
    loop.frustumCulled = false;
    return loop;
  };
  const limbMain = limbLoop(0.95, 1);
  const limbOuter = limbLoop(0.3, 0.42);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [solid, -11],
    [contour, -9],
    [contourFar, -9],
    [hatch, -8],
    [outline, -7],
    [craters, -7],
    [rays, -6],
    [links, -6],
    [terminator, -5],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  limbMain.renderOrder = -4;
  limbOuter.renderOrder = -4;
  scene.add(solid, terminator, limbMain, limbOuter);
  moon.add(contour, contourFar, hatch, outline, craters, rays, links, stars, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: MoonLayout = computeMoonLayout(graph, design.seed, terrain.craterList);
  let linkData: ReturnType<typeof buildMoonLinks> = buildMoonLinks(layout, []);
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
  let showFar = true;

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let drawn = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();

  /* ------------------------------------------------------------ the phase */

  const sunArr = [0, 0, 1];
  let phase = 0;
  let phaseOverride: number | null = null;
  let phaseDay = "";
  function applyPhase(p: number): void {
    phase = p - Math.floor(p);
    sunDirection(phase, sunArr);
    sun.value.set(sunArr[0], sunArr[1], sunArr[2]);
    terminatorPositions(sunArr, termPos);
    termAttr.needsUpdate = true;
    dirty = true;
  }
  function checkDate(): void {
    if (disposed || phaseOverride !== null) return;
    const now = new Date();
    const key = dayKey(now);
    if (key === phaseDay) return;
    phaseDay = key;
    applyPhase(tonightPhase(now));
  }
  checkDate();
  // Once a minute: no frame loop for it. A new day rewrites the sun and the terminator and asks for one redraw.
  const phaseTimer = setInterval(checkDate, PHASE_CHECK_MS);

  /* --------------------------------------------------------------- motion */

  let dragging = false;
  let turning = false;
  // Eased values (value, rate): the libration clock's pace, its amplitude, and the hover.
  const live = {
    pace: 0,
    paceRate: 0,
    amp: 0,
    ampRate: 0,
    clock: 0, // motion seconds: drives the libration
    hover: 0,
  };
  // The pointer over the Moon itself (not a note), with a latch so it never flickers at the edge.
  const latch = createFanLatch(MOTION.latch);
  let over: { x: number; y: number } | null = null;
  let forcedHover: boolean | null = null;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const paceTarget = (): number => (!running() || holding() ? 0 : rate());
  const ampTarget = (): number => (running() ? 1 : 0);
  const hoverTarget = (): number => (latch.open && hovered === null && !dragging ? 1 : 0);

  /** Ease one (value, rate) pair toward target: quickly to a hold, gently back. */
  function ease(key: "pace" | "amp", target: number, dt: number, hold: boolean): void {
    const rateKey = ({ pace: "paceRate", amp: "ampRate" } as const)[key];
    const slow = key === "amp";
    const omega = slow
      ? 1.7
      : target < live[key]
        ? hold
          ? MOTION.easeHold
          : MOTION.easeLevel
        : target > live[key] && live[key] < 1e-3
          ? MOTION.easeResume
          : MOTION.easeLevel;
    const [v, r] = springStep(live[key], live[rateKey], target, omega, dt);
    const settled = Math.abs(v - target) < 1e-4 && Math.abs(r) < 1e-4;
    live[key] = settled ? target : v;
    live[rateKey] = settled ? 0 : r;
  }

  /** Is anything still moving (or about to)? */
  function moving(): boolean {
    return live.pace > 0 || live.pace !== paceTarget() || live.amp !== ampTarget() || live.hover !== hoverTarget();
  }

  /** The pointer over the Moon's disc? (CSS px in the canvas, with the Moon's projected centre and radius.) */
  function pointerInside(): boolean {
    if (over === null) return false;
    camera.updateMatrixWorld();
    const c = new THREE.Vector3(0, 0, 0).project(camera);
    const d = camera.position.length();
    if (d <= MOON_R) return false;
    const focal = height / 2 / Math.tan((camera.fov * Math.PI) / 360);
    const radius = (focal * MOON_R) / Math.sqrt(d * d - MOON_R * MOON_R);
    return Math.hypot(over.x - ((c.x + 1) / 2) * width, over.y - ((1 - c.y) / 2) * height) <= radius;
  }

  function stepHover(now: number): void {
    if (over === null && !latch.open && forcedHover === null) return;
    latch.update(forcedHover ?? pointerInside(), now);
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number): void {
    ease("pace", paceTarget(), dt, holding());
    ease("amp", ampTarget(), dt, false);
    live.clock += live.pace * dt;
    const target = hoverTarget();
    live.hover = level === "off" || reducedMotion ? target : hoverStep(live.hover, target, dt);
    place();
  }

  function place(): void {
    const lib = libration(live.clock, live.amp);
    moon.rotation.set(lib.x, lib.y, 0);
    hover.value = live.hover;
    moon.updateMatrixWorld(true);
    viewKey = "";
    dirty = true;
  }

  const press = (): void => {
    dragging = true;
  };
  const release = (): void => {
    dragging = false;
  };
  const onOver = (e: Event): void => {
    const p = e as PointerEvent;
    if (p.pointerType === "touch") return;
    const rect = canvas.getBoundingClientRect();
    over = { x: p.clientX - rect.left, y: p.clientY - rect.top };
    syncHover();
  };
  const onOut = (): void => {
    over = null;
    syncHover();
  };
  /** With motion off there is no loop: the pointer's entry or exit lands on the end state at once. */
  function syncHover(): void {
    if (level !== "off" && !reducedMotion) return;
    const now = performance.now();
    latch.update(forcedHover ?? pointerInside(), now);
    if (over === null) latch.force(false);
    if (live.hover !== hoverTarget()) {
      live.hover = hoverTarget();
      place();
    }
  }
  canvas.addEventListener("pointermove", onOver, { passive: true });
  canvas.addEventListener("pointerleave", onOut, { passive: true });
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [container, "pointerdown", press, { capture: true, passive: true }],
    [win, "pointerup", release, { capture: true, passive: true }],
    [win, "pointercancel", release, { capture: true, passive: true }],
  ];
  for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the Moon's own frame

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
    const reading = hoverIndex === undefined;
    linkMaterial.uniforms.uFade.value = reading ? 1 : 0.3;
    // The rest of the Moon steps back a little while a note is read.
    contourMaterial.uniforms.uFade.value = reading ? 1 : 0.6;
    hatchMaterial.uniforms.uFade.value = reading ? 1 : 0.6;
    outlineMaterial.uniforms.uFade.value = reading ? 1 : 0.7;
    craterMaterial.uniforms.uFade.value = reading ? 1 : 0.65;
    rayMaterial.uniforms.uFade.value = reading ? 1 : 0.65;
    terminatorMaterial.uniforms.uFade.value = reading ? 1 : 0.7;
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
    moon.remove(highlight);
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
        eachMoonSegment(layout, from, other, (p, q) => {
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
    moon.add(highlight);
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
    layout = computeMoonLayout(graph, design.seed, terrain.craterList);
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
    attribute("aNormal", layout.normals, 3);
    attribute("aSize", layout.sizes, 1);
    attribute("aBright", layout.bright, 1);
    attribute("aFlags", new Float32Array(n * 2), 2);
    attribute("aFocus", new Float32Array(n).fill(1), 1);
    attribute("aRegion", Float32Array.from(layout.regionIndex), 1);
    attribute("aPath", new Float32Array(n), 1);
    attribute("aHub", Float32Array.from(layout.hub), 1);
    stars.geometry.dispose();
    stars.geometry = starGeometry;
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.5, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildMoonLinks(layout, folders);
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
    moon.worldToLocal(eye);
  }

  /** Can the camera see note i? Its ground must face the eye (the ball is convex: nothing else can be in the way). */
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
    moon.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${moon.rotation.x}|${moon.rotation.y}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(layout.positions, i * 3).applyMatrix4(moon.matrixWorld);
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

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const inverse = new THREE.Matrix4();

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    // Otherwise the region under the pointer: where its ray first meets the ball.
    camera.updateMatrixWorld();
    moon.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(moon.matrixWorld).invert();
    const ray = raycaster.ray.clone().applyMatrix4(inverse);
    const a2 = ray.direction.lengthSq();
    const b = ray.origin.dot(ray.direction);
    const c = ray.origin.lengthSq() - MOON_R * MOON_R;
    const disc = b * b - a2 * c;
    if (disc < 0) return null;
    const t = (-b - Math.sqrt(disc)) / a2;
    if (t < 0) return null;
    const hit = ray.origin.clone().addScaledVector(ray.direction, t).divideScalar(MOON_R);
    const r = regionAt(layout, hit.x, hit.y, hit.z);
    if (r === null) return null;
    if (r === -1) return "";
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: Vec3): Vec3 => {
    moon.updateMatrixWorld(true);
    vector.fromArray(p).applyMatrix4(moon.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: straight at the near side, the ball filling about three quarters of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const alpha = Math.atan(FILL * Math.min(tanV, tanH));
    const d = MOON_R / Math.sin(alpha);
    return { position: [0, 0, d], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    moon.updateMatrixWorld(true);
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(moon.matrixWorld));
    // Look at the notes from straight above them, a little raised; the ball stays centred.
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    if (centre.lengthSq() < 1e-6) centre.set(0, 0, 1);
    const back = centre.clone().normalize().add(new THREE.Vector3(0, 0.22, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 1.55 * MOON_R;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 1.45 * MOON_R), 4.2 * MOON_R);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  const limbEye = new THREE.Vector3();
  /** The silhouette of the ball seen from the camera: the circle of tangent points, in the world frame. */
  function drawLimb(): void {
    limbEye.copy(camera.position);
    const d = limbEye.length();
    if (d <= MOON_R * 1.001) {
      limbMain.visible = limbOuter.visible = false;
      return;
    }
    limbMain.visible = limbOuter.visible = true;
    const ux = limbEye.x / d;
    const uy = limbEye.y / d;
    const uz = limbEye.z / d;
    // Two axes across the circle's plane.
    let hx = 0;
    let hy = 1;
    if (Math.abs(uy) > 0.95) {
      hx = 1;
      hy = 0;
    }
    let e1x = hy * uz;
    let e1y = -hx * uz;
    let e1z = hx * uy - hy * ux;
    const l1 = Math.hypot(e1x, e1y, e1z) || 1;
    e1x /= l1;
    e1y /= l1;
    e1z /= l1;
    const e2x = uy * e1z - uz * e1y;
    const e2y = uz * e1x - ux * e1z;
    const e2z = ux * e1y - uy * e1x;
    for (const [loop, out] of [[limbMain, 1.004], [limbOuter, 1.017]] as const) {
      const at = loop.geometry.getAttribute("position") as THREE.BufferAttribute;
      const centre = ((MOON_R * MOON_R) / d) * out;
      const radius = MOON_R * Math.sqrt(1 - (MOON_R / d) ** 2) * out;
      for (let i = 0; i < LIMB_N; i++) {
        const a = (i / LIMB_N) * 2 * Math.PI;
        const c = Math.cos(a) * radius;
        const sn = Math.sin(a) * radius;
        at.setXYZ(i, ux * centre + e1x * c + e2x * sn, uy * centre + e1y * c + e2y * sn, uz * centre + e1z * c + e2z * sn);
      }
      at.needsUpdate = true;
    }
  }

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    moon.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    drawLimb();
    // The far side's contours are drawn only once the camera has come round enough to see their edge.
    locateEye();
    contourFar.visible = showFar && Math.abs(Math.atan2(eye.x, eye.z)) > 8 * (Math.PI / 180);
    if (paths.active) paths.update(now / 1000);
    if (turning || live.pace > 0) paintMarks();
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
    // On wide panes the Moon sits right of centre, clear of the side panel.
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
    stepHover(now);
    turning = running() && live.pace > 0.01 && live.amp > 0.01;
    const busy = moving();
    if (busy) step(Math.min(dt, 100) / 1000);
    const feedback = level !== "off" && (paths.active || time - fade.start < HOVER_MS + 50);
    // Full: every frame. Calm: at most 30 frames a second. Off: things come to rest, then drawing stops.
    const go = feedback || (busy && (level !== "calm" || now - drawn >= CALM_MS));
    if (dirty || go) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") turning = false;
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
    __phase(p?: number | null): number;
    __motion(): Record<string, number | boolean>;
    __setMotionState(state: { clock?: number; amp?: number; hover?: number }): void;
    __hover(on: boolean | null): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; contours?: boolean; flow?: boolean; outlines?: boolean; craters?: boolean; rays?: boolean; terminator?: boolean; limb?: boolean }): void;
    __build(): Record<string, number>;
  } = {
    canvas,
    camera,
    get radius() {
      return layout.radius;
    },
    // Tidally locked: no turntable, so the UI must not turn the camera on its own. True while the libration rocks it.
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
    /** Debug only: run the motion for ms as if nothing held it (the libration), then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      for (let k = 0; k < steps; k++) step(ms / steps / 1000);
      draw();
    },
    /** Debug only: show the Moon at phase p (0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter). No argument: report. null: back to tonight. */
    __phase(p) {
      if (p === undefined) return phase;
      if (p === null) {
        phaseOverride = null;
        phaseDay = "";
        checkDate();
      } else {
        phaseOverride = p;
        applyPhase(p);
      }
      return phase;
    },
    __motion: () => ({
      pace: live.pace,
      amp: live.amp,
      clock: live.clock,
      hover: live.hover,
      latch: latch.open,
      rotX: moon.rotation.x,
      rotY: moon.rotation.y,
      phase,
      turning,
      moving: moving(),
    }),
    __setMotionState(state) {
      if (state.clock !== undefined) live.clock = state.clock;
      if (state.amp !== undefined) live.amp = state.amp;
      if (state.hover !== undefined) live.hover = state.hover;
      place();
    },
    /** Debug only: pretend the pointer is over the Moon (true), off it (false), or let the real pointer decide (null). */
    __hover(on) {
      forcedHover = on;
      latch.update(on ?? pointerInside(), performance.now());
      if (on === null && over === null) latch.force(false);
      if (level === "off" || reducedMotion) {
        live.hover = hoverTarget();
        place();
      }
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
      contour.visible = layers.contours ?? true;
      showFar = layers.contours ?? true;
      hatch.visible = layers.flow ?? true;
      outline.visible = layers.outlines ?? true;
      craters.visible = layers.craters ?? true;
      rays.visible = layers.rays ?? true;
      terminator.visible = layers.terminator ?? true;
      limbMain.visible = limbOuter.visible = layers.limb ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      contourVertices: contour.geometry.getAttribute("position").count,
      contourFarVertices: contourFar.geometry.getAttribute("position").count,
      contourSegments: terrain.stats.contourSegments,
      hatchVertices: hatch.geometry.getAttribute("position").count,
      crateVertices: craters.geometry.getAttribute("position").count,
      rayVertices: rays.geometry.getAttribute("position").count,
      craters: terrain.craterList.length,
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
      clearInterval(phaseTimer);
      ticks.clear();
      grid.clear();
      canvas.removeEventListener("pointermove", onOver);
      canvas.removeEventListener("pointerleave", onOut);
      for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-moon");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, contour, contourFar, hatch, outline, craters, rays, terminator, limbMain, limbOuter, links, stars]) object.geometry.dispose();
      for (const material of [contourMaterial, hatchMaterial, outlineMaterial, craterMaterial, rayMaterial, linkMaterial, terminatorMaterial, limbMaterial, depthMaterial, noteMaterial, highlightMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
