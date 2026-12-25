// The Spira renderer: the vault as a chambered nautilus shell, an exact logarithmic spiral drawn in white
// hairlines on pure black: dense growth lines along the spiral, the nautilus's stripe bands, a bright silhouette,
// the aperture lip and the suture of each whorl. Hovering the shell (not a note) opens it into a cross-section:
// a cutting plane sweeps across, the near half slides away, and the inside shows about thirty septa as domes of
// nested pearly hairlines, the siphuncle threading their middles, the chamber floors. Notes sit by age: the oldest
// in the innermost chambers, the newest at the aperture; on the closed shell they sit on the surface over their
// chamber, and when it opens they sink into it. Fills the same GraphRenderer contract as the other designs (see
// contract.ts) and draws on demand. No colour, glow, bloom, haze or fill.
//
// A black, depth-only copy of the shell hides what is behind it, so every line sits a hair above it. The opening,
// the sinking of the notes and links, the turn and the float are uniforms and group transforms: no buffer is
// rebuilt per frame. Motion is frame-rate independent: the turn and the float run on speeds eased by critically
// damped springs, the opening is a timed ramp; Calm runs at about half the speed; Off is still, with hover effects
// jumping to their end state.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import { convexHull, createFanLatch, insideHull } from "./hover-hull";
import { createMarks } from "./marks";
import {
  buildInnerLines,
  buildNautilusLinks,
  buildOuterLines,
  buildSolid,
  buildStripes,
  clamp,
  computeNautilusLayout,
  currentPositions,
  DEG,
  diveOf,
  easeOpen,
  eachNautilusSegment,
  frontOf,
  hullPoints,
  linkSamples,
  makeShell,
  mergeLines,
  MOTION,
  NAUT_RADIUS,
  R,
  rotationFor,
  slideOf,
  springStep,
  rampOpen,
  TAU,
  wrapPi,
  yawStep,
  type LineSet,
  type NautilusLayout,
} from "./nautilus";
import {
  nautilusDepthFragment,
  nautilusLineFragment,
  nautilusLineVertex,
  nautilusLinkVertex,
  nautilusNoteFragment,
  nautilusNoteVertex,
  nautilusSolidVertex,
} from "./nautilus-shaders";
import { vaultDesign } from "./seed";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const RESUME_MS = 2000; // the turn resumes this long after the last input
const FRAME_HOLD_MS = 1500; // after a frameView, the turn waits for the camera to arrive
const ELEVATION = (9 * Math.PI) / 180; // the opening view looks down this far
const FILL = 0.74; // of the view's half height, for the shell
const LENS = 26; // degrees: the vertical field of view
const FACING = 0.12; // notes are pickable and on screen when their ground faces the eye this much
const REBUILD_MS = 80; // search paths follow the opening at most this often
const FACE_RATE = 6; // how fast the shell turns to face the viewer as it opens (a rate a second)
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

export const createNautilusRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-nautilus");
  container.classList.add("ng-nautilus");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The float (a slow bob and a slight sway) carries the turntable, which carries the shell.
  const floater = new THREE.Group();
  const turntable = new THREE.Group();
  scene.add(floater);
  floater.add(turntable);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  // Shared by every material: how far the cutting plane has swept and how far the near half has slid.
  const open = { uFront: { value: frontOf(0) }, uSlide: { value: new THREE.Vector3() } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = new THREE.ShaderMaterial({
    vertexShader: nautilusLineVertex,
    fragmentShader: nautilusLineFragment,
    uniforms: { ...open, uFade: { value: 1 }, uLimbAt: { value: new THREE.Vector2(0.0, 0.34) }, uRim: { value: 0.62 } },
    ...lineBlend,
  });
  const linkMaterial = new THREE.ShaderMaterial({ vertexShader: nautilusLinkVertex, fragmentShader: nautilusLineFragment, uniforms: { ...open, uFade: { value: 1 } }, ...lineBlend });
  const highlightMaterial = new THREE.ShaderMaterial({ vertexShader: nautilusLinkVertex, fragmentShader: nautilusLineFragment, uniforms: { ...open, uFade: { value: 1 } }, ...lineBlend });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: nautilusSolidVertex,
    fragmentShader: nautilusDepthFragment,
    uniforms: { ...open },
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: nautilusNoteVertex,
    fragmentShader: nautilusNoteFragment,
    uniforms: {
      ...open,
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

  // The shell's current opening (0 closed, 1 open), read by the search paths when they are rebuilt.
  let h = 0;
  // It places the notes itself, so it needs the whole layout and not the current positions paths.set() is given.
  const segment: SegmentFn = (_current, a, b, emit, segments) => eachNautilusSegment(layout, a, b, emit, segments, h);
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  // Search paths and routes are hidden by the shell like everything else.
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
    geometry.setAttribute("aNormal", new THREE.Float32BufferAttribute(set.nrm, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(set.alpha, 1));
    geometry.setAttribute("aNear", new THREE.Float32BufferAttribute(set.near, 1));
    geometry.setAttribute("aKey", new THREE.Float32BufferAttribute(set.key, 1));
    geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(set.index), 1));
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
  const shell = makeShell(rotationFor(design.azimuth));
  const solidData = timed("solid", () => buildSolid(shell));
  const solidGeometry = new THREE.BufferGeometry();
  solidGeometry.setAttribute("position", new THREE.BufferAttribute(solidData.pos, 3));
  solidGeometry.setAttribute("aNear", new THREE.BufferAttribute(solidData.near, 1));
  solidGeometry.setIndex(new THREE.BufferAttribute(solidData.index, 1));
  const solid = new THREE.Mesh(solidGeometry, depthMaterial);
  const outerSet = timed("outer", () => mergeLines(buildOuterLines(shell, design.seed), buildStripes(shell, design.seed)));
  const outerLines = new THREE.LineSegments(lineGeometry(outerSet), lineMaterial);
  const innerSet = timed("inner", () => buildInnerLines(shell, design.seed));
  const innerLines = new THREE.LineSegments(lineGeometry(innerSet), lineMaterial);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  const hull0 = hullPoints(shell);
  for (const [object, order] of [
    [solid, -11],
    [outerLines, -8],
    [innerLines, -8],
    [links, -6],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  turntable.add(solid, outerLines, innerLines, links, stars, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: NautilusLayout = computeNautilusLayout(graph, design.seed, shell);
  let linkData: ReturnType<typeof buildNautilusLinks> = buildNautilusLinks(layout, []);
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

  // The first view: the shell a little turned, shifted a little per vault.
  let yaw = (14 + design.azimuth * 60) * DEG;
  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  // Eased speeds (value, rate): the turn's pace, and the float's.
  const live = { turn: 0, turnRate: 0, pace: 0, paceRate: 0, clock: 0 };
  // The opening: a linear ramp (hLin) and its eased display value (h). debugOpen pins it for tests and screenshots.
  let hLin = 0;
  let debugOpen: number | null = null;
  let fakeInside: boolean | null = null;
  // Pointer over the shell itself (not a note): its projected hull, with a ~250 ms latch like the owl's wink.
  const latch = createFanLatch(MOTION.latch);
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

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const openTarget = (): number => (debugOpen !== null ? debugOpen : latch.open ? 1 : 0);
  const turnTarget = (now: number): number => (shouldTurn(now) ? rate() : 0);
  const paceTarget = (): number => (!running() || holding() || h > 0.001 ? 0 : rate());

  function shouldTurn(now: number): boolean {
    return level !== "off" && !reducedMotion && !dragging && hovered === null && !paths.active && focus === null && !latch.open && h < 0.001 && now - activity >= RESUME_MS;
  }

  /** The viewer's azimuth round the shell: where the turntable should be to face them. */
  function faceYaw(): number {
    return Math.atan2(camera.position.x, camera.position.z);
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
    const facing = h > 0.001 && Math.abs(wrapPi(faceYaw() - yaw)) > 1e-3;
    return t > 0 || live.turn !== t || live.pace !== paceTarget() || live.pace > 0 || hLin !== openTarget() || facing;
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number, now: number): void {
    const hold = holding() || !shouldTurn(now);
    ease("turn", turnTarget(now), dt, hold);
    ease("pace", paceTarget(), dt, holding());
    const target = openTarget();
    if (debugOpen !== null || !running()) hLin = target;
    else {
      hLin = rampOpen(hLin, target, dt, MOTION.open * (level === "calm" ? 1.6 : 1));
    }
    h = debugOpen !== null ? debugOpen : easeOpen(hLin);
    // The turntable pauses as the shell opens, and opening turns it to face the viewer (the short way round).
    if (!running() && h > 0.999) yaw += wrapPi(faceYaw() - yaw);
    else yaw = yawStep(yaw, faceYaw(), h, ((2 * Math.PI) / MOTION.turn) * live.turn, dt, FACE_RATE);
    live.clock += live.pace * dt;
    place();
  }

  function place(): void {
    turntable.rotation.y = yaw;
    const p = live.pace;
    const t = (live.clock * TAU) / MOTION.bob;
    floater.position.y = 1.7 * Math.sin(t) * p;
    floater.rotation.x = 0.022 * Math.sin(t * 0.77 + 1.1) * p;
    floater.rotation.z = 0.018 * Math.sin(t * 0.61 + 2.3) * p;
    open.uFront.value = frontOf(h);
    const s = slideOf(h);
    open.uSlide.value.set(s[0], s[1], s[2]);
    floater.updateMatrixWorld(true);
    viewKey = "";
    dirty = true;
  }

  function setYaw(next: number): void {
    yaw = next;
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

  /* ---------------------------------------------------------------- hover */

  let hullAt = "";
  let hull: [number, number][] = [];
  const vector = new THREE.Vector3();
  function shellHull(): [number, number][] {
    camera.updateMatrixWorld();
    turntable.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${yaw}|${floater.position.y}|${floater.rotation.x}`;
    if (key === hullAt) return hull;
    hullAt = key;
    hull = convexHull(
      hull0.map((p): [number, number] => {
        vector.set(p[0], p[1], p[2]).applyMatrix4(turntable.matrixWorld).project(camera);
        return [((vector.x + 1) / 2) * width, ((1 - vector.y) / 2) * height];
      }),
    );
    return hull;
  }

  /** The pointer over the shell (and not a note) opens it; leaving closes it after a short latch. Returns true if the state changed. */
  function stepHover(now: number): boolean {
    // While the viewer drags the view round, the shell holds whatever state it is in.
    if (dragging || (fakeInside === null && over === null && !latch.open)) return false;
    const was = latch.open;
    const inside = fakeInside !== null ? fakeInside : over !== null && insideHull(shellHull(), over.x, over.y);
    // A note under the pointer does not open the shell, but does not close it either.
    latch.update(inside && (latch.open || hovered === null), now);
    return latch.open !== was;
  }

  /* ---------------------------------------------------------------- state */

  const eye = new THREE.Vector3(); // the camera in the shell's own frame

  function paintStars(): void {
    const flags = stars.geometry.getAttribute("aFlags") as THREE.BufferAttribute | undefined;
    if (!flags) return;
    const hv = hovered === null ? undefined : index.get(hovered);
    const hoverIndex = hv !== undefined && visible(hv) ? hv : undefined;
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
    // The rest of the shell steps back a little while a note is read.
    lineMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.62;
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
      for (let v = range.start; v < range.start + range.count; v++) alpha.setX(v, linkData.alpha[v] > 0 ? value : 0);
    });
    alpha.needsUpdate = true;
  }

  function dropHighlight(): void {
    if (!highlight) return;
    turntable.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function rebuildHighlight(hv: number | undefined, s: number | undefined): void {
    dropHighlight();
    const position: number[] = [];
    const z1: number[] = [];
    const alphas: number[] = [];
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      for (const other of others) {
        const samples = linkSamples(layout, from, other);
        for (let i = 0; i < samples.x.length - 1; i++) {
          for (const j of [i, i + 1]) {
            position.push(samples.x[j], samples.y[j], samples.z0[j]);
            z1.push(samples.z1[j]);
            alphas.push(samples.on[i] && samples.on[i + 1] && samples.on[j] ? a : 0);
          }
        }
      }
    };
    if (s !== undefined) add(s, 0.5, hv);
    if (hv !== undefined) add(hv, 0.8, undefined);
    if (!position.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute("aZ1", new THREE.Float32BufferAttribute(z1, 1));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alphas, 1));
    highlight = new THREE.LineSegments(geometry, highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    turntable.add(highlight);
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

  let pathsAt = 0;
  function paintPaths(): void {
    const onPath = stars.geometry.getAttribute("aPath") as THREE.BufferAttribute | undefined;
    const resolved = pathIds.map((path) => path.map((id) => index.get(id)).filter((i): i is number => i !== undefined));
    if (onPath) {
      (onPath.array as Float32Array).fill(0);
      for (const path of resolved) for (const i of path) onPath.array[i] = Math.max(1, onPath.array[i]);
      for (const path of resolved) if (path.length) onPath.array[path[path.length - 1]] = 2;
      onPath.needsUpdate = true;
    }
    refreshCurrent();
    paths.set(curLayout as unknown as BrainLayout, resolved.filter((path) => path.length > 0));
    occlude();
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    pathsAt = performance.now();
    pathsH = h;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  // The notes' positions in the shell's frame at the current opening: for picking, projecting, markers and paths.
  let cur = new Float32Array(0);
  let curH = -1;
  let pathsH = 0;
  let curLayout: { positions: Float32Array; sizes: Float32Array } = { positions: cur, sizes: layout.sizes };

  function refreshCurrent(): void {
    if (curH === h && cur.length === layout.positions.length) return;
    if (cur.length !== layout.positions.length) cur = new Float32Array(layout.positions.length);
    currentPositions(layout, h, cur);
    curH = h;
    curLayout = { positions: cur, sizes: layout.sizes };
    marks.move(curLayout);
  }

  function setData(next: GraphData): void {
    if (disposed) return;
    const t = performance.now();
    graph = next;
    layout = computeNautilusLayout(graph, design.seed, shell);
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
    attribute("aZ1", layout.zOpen, 1);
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
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildNautilusLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aZ1", new THREE.BufferAttribute(linkData.z1, 1));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(Float32Array.from(linkData.alpha), 1));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    curH = -1;
    refreshCurrent();
    marks.set(index, curLayout, new Map());
    marks.move(curLayout);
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
    turntable.worldToLocal(eye);
  }

  /** Can the camera see note i? Its ground (the surface when closed, the cut face once it has sunk in) must face the eye. */
  function seen(i: number): boolean {
    const P = cur;
    const N = layout.normals;
    const d = diveOf(layout.positions[i * 3], layout.positions[i * 3 + 1], h);
    const nx = N[i * 3] * (1 - d);
    const ny = N[i * 3 + 1] * (1 - d);
    const nz = N[i * 3 + 2] * (1 - d) + d;
    const dx = eye.x - P[i * 3];
    const dy = eye.y - P[i * 3 + 1];
    const dz = eye.z - P[i * 3 + 2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return (nx * dx + ny * dy + nz * dz) / (len * (Math.hypot(nx, ny, nz) || 1)) > FACING;
  }

  let seenFlag = new Uint8Array(0);
  let screen = new Float32Array(0);
  let viewKey = "";

  function refreshView(): void {
    camera.updateMatrixWorld();
    turntable.updateMatrixWorld();
    refreshCurrent();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${yaw}|${h}|${floater.position.y}|${floater.rotation.x}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(cur, i * 3).applyMatrix4(turntable.matrixWorld);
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

  /** The region under the pointer: the folder of the note it is on or very near; the shell's own surface has no folders. */
  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    let best = -1;
    let bestD = 26;
    for (let i = 0; i < graph.nodes.length; i++) {
      if (seenFlag[i] !== 1 || !visible(i)) continue;
      const d = Math.hypot(screen[i * 3] - x, screen[i * 3 + 1] - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return null;
    return layout.isRoot[best] ? "" : regionShown[layout.regionIndex[best]] ? graph.nodes[best].folder : null;
  }

  const spun = (p: Vec3): Vec3 => {
    turntable.updateMatrixWorld(true);
    const s = slideOf(h);
    vector.set(p[0] + s[0], p[1] + s[1], p[2] + s[2]).applyMatrix4(turntable.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the shell, filling about three quarters of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const alpha = Math.atan(FILL * Math.min(tanV, tanH));
    const ext = Math.hypot(shell.hx, shell.hy) * 0.88;
    const d = ext / Math.sin(alpha);
    return { position: [0, d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS;
    turntable.updateMatrixWorld(true);
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(turntable.matrixWorld));
    // Look at the notes from straight above them, a little raised; the shell stays centred.
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    if (centre.lengthSq() < 1e-6) centre.set(0, 0, 1);
    const back = centre.clone().normalize().add(new THREE.Vector3(0, 0.22, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    const near = 1.1 * R;
    let dist = near;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 1.3 * R), 4.2 * R);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    floater.updateMatrixWorld(true);
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    if (paths.active) {
      if (pathsH !== h && now - pathsAt >= REBUILD_MS) paintPaths();
      paths.update(now / 1000);
    }
    if (turning || live.turn > 0 || h > 0) paintMarks();
    gl.render(scene, camera);
  }

  function resize(): void {
    if (disposed) return;
    const w = container.clientWidth;
    const hh = container.clientHeight;
    if (w === 0 || hh === 0) return;
    width = w;
    height = hh;
    gl.setSize(w, hh, false);
    paths.resize(w, hh);
    marks.resize(w, hh);
    camera.aspect = w / hh;
    camera.fov = (2 * Math.atan(Math.max(Math.tan((LENS / 2) * (Math.PI / 180)), 0.2 / camera.aspect)) * 180) / Math.PI;
    // On wide panes the shell sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, hh, -Math.round(Math.min(165, w * 0.1)), 0, w, hh);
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
    turning = shouldTurn(now);
    const changed = stepHover(now);
    const busy = moving(now);
    if (busy || changed) step(Math.min(dt, 100) / 1000, now);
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
    step(0, performance.now());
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
    __setOpen(value: number | null): void;
    __hover(inside: boolean | null): void;
    __hull(): { over: { x: number; y: number } | null; hull: [number, number][] };
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; outer?: boolean; inner?: boolean; solid?: boolean }): void;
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
      refreshCurrent();
      marks.set(index, curLayout, new Map());
      paintStars();
    },
    /** Debug only: run the motion for ms as if nothing held it (turn, float, the opening), then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      for (let k = 0; k < steps; k++) step(ms / steps / 1000, performance.now() + RESUME_MS + 1e6);
      draw();
    },
    __setSpin(radians) {
      setYaw(radians);
    },
    __spin: () => yaw,
    __motion: () => ({
      yaw,
      turn: live.turn,
      pace: live.pace,
      clock: live.clock,
      h,
      hLin,
      latch: latch.open,
      turning,
      moving: moving(performance.now()),
    }),
    /** Debug only: pin the opening at value (0 closed to 1 open), or null to let the pointer drive it again. */
    __setOpen(value) {
      debugOpen = value === null ? null : clamp(value, 0, 1);
      if (debugOpen !== null) {
        hLin = debugOpen;
        h = debugOpen;
        latch.force(debugOpen > 0.5);
      }
      place();
      paintStars();
    },
    /** Debug only: pretend the pointer is over the shell (true), away from it (false), or hand it back (null). */
    __hover(inside) {
      fakeInside = inside;
      dirty = true;
    },
    __hull: () => ({ over, hull: shellHull() }),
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
      hullAt = "";
      dirty = true;
    },
    __show(layers) {
      notesShown = layers.notes ?? true;
      stars.visible = notesShown;
      links.visible = layers.links ?? true;
      outerLines.visible = layers.outer ?? true;
      innerLines.visible = layers.inner ?? true;
      solid.visible = layers.solid ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      outerVertices: outerLines.geometry.getAttribute("aAlpha").count,
      innerVertices: innerLines.geometry.getAttribute("aAlpha").count,
      solidVertices: solid.geometry.getAttribute("position").count,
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
      canvas.removeEventListener("pointermove", onOver);
      canvas.removeEventListener("pointerleave", onOut);
      for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-nautilus");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, outerLines, innerLines, links, stars]) object.geometry.dispose();
      for (const material of [lineMaterial, linkMaterial, depthMaterial, noteMaterial, highlightMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
