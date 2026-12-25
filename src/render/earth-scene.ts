// The Terra renderer: the vault as planet Earth, a globe drawn in white hairlines on pure black. Its axis
// leans 23.4 degrees and it turns slowly west to east. Folders are landmasses (the biggest folder on
// Eurasia, then Africa, North America, South America, Antarctica and Australia; more folders split the
// largest land), notes are dots on land, and the unfiled core runs along the equator over the oceans.
// Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on demand.
// No colour, glow, bloom, haze or fill.
//
// A black, depth-only sphere hides the far side, so every line sits a hair above it and disappears behind
// the limb. The live effect: cloud streamlines drift a little faster than the surface and carry slow dashes,
// a soft dashed terminator (the day/night boundary) drifts about, and the night side is 40% dimmer.
//
// Motion is frame-rate independent: the turn, the clouds and the sun run on speeds eased by critically
// damped springs. Hovering a note (or dragging) eases them to a hold within about 300 ms; Calm runs at
// half the speed and half as often; Off eases to rest, then drawing stops.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import {
  AXIS_TILT,
  buildClouds,
  buildCoasts,
  buildEarthLinks,
  buildGraticule,
  buildRelief,
  computeEarthLayout,
  DEG,
  EARTH_R,
  eachEarthSegment,
  lonLat,
  MOTION,
  regionAt,
  springStep,
  sunDirection,
  terminatorPoints,
  type EarthLayout,
  type LineSet,
} from "./earth";
import {
  earthDepthFragment,
  earthFlowFragment,
  earthFlowVertex,
  earthLineFragment,
  earthLineVertex,
  earthNoteFragment,
  earthNoteVertex,
  earthSolidVertex,
  earthStarFragment,
  earthStarVertex,
  earthTerminatorFragment,
  earthTerminatorVertex,
} from "./earth-shaders";
import { buildContours, buildIce, buildOcean, buildStars, STAR_RADIUS } from "./earth-flow";
import { createMarks } from "./marks";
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
const ELEVATION = (24 * Math.PI) / 180; // the opening view looks down this far
const FILL = 0.76; // of the view's half height, for the globe
const LENS = 26; // degrees: the vertical field of view
const FACING = 0.12; // notes are pickable and on screen when the ground faces the eye this much
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

const segment: SegmentFn = (layout, a, b, emit, segments) => eachEarthSegment(layout as unknown as EarthLayout, a, b, emit, segments);

export const createEarthRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-earth");
  container.classList.add("ng-earth");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The axis leans (tilt); the surface turns about its own axis (globe); the clouds turn a little faster.
  const tilt = new THREE.Group();
  tilt.rotation.z = -AXIS_TILT;
  scene.add(tilt);
  const globe = new THREE.Group();
  const cloudGroup = new THREE.Group();
  tilt.add(globe, cloudGroup);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const sun = new THREE.Vector3(...sunDirection(0));
  const shared = { uSun: { value: sun }, uNight: { value: 0.6 }, uRadius: { value: EARTH_R } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (limb: number, day = 1, at: [number, number] = [-0.02, 0.26]): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({ vertexShader: earthLineVertex, fragmentShader: earthLineFragment, uniforms: { uFade: { value: 1 }, uLimb: { value: limb }, uLimbAt: { value: new THREE.Vector2(...at) }, uDay: { value: day }, ...shared }, ...lineBlend });
  const graticuleMaterial = lineMaterial(0.12);
  const coastMaterial = lineMaterial(0.5);
  const reliefMaterial = lineMaterial(0.2);
  const linkMaterial = lineMaterial(0, 1, [0.05, 0.3]);
  const flowMaterial = new THREE.ShaderMaterial({
    vertexShader: earthFlowVertex,
    fragmentShader: earthFlowFragment,
    uniforms: { uFade: { value: 1 }, uFlow: { value: 0 }, uDashes: { value: 0 }, ...shared },
    ...lineBlend,
  });
  // The ocean currents: the same streamline shader as the clouds, with its own (slower) dash clock.
  const oceanMaterial = new THREE.ShaderMaterial({
    vertexShader: earthFlowVertex,
    fragmentShader: earthFlowFragment,
    uniforms: { uFade: { value: 1 }, uFlow: { value: 0 }, uDashes: { value: 0 }, ...shared },
    ...lineBlend,
  });
  const contourMaterial = lineMaterial(0, 1, [0.1, 0.45]);
  const iceMaterial = lineMaterial(0.2);
  const starMaterial = new THREE.ShaderMaterial({
    vertexShader: earthStarVertex,
    fragmentShader: earthStarFragment,
    uniforms: { uDpr: view.uDpr },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const terminatorMaterial = new THREE.ShaderMaterial({
    vertexShader: earthTerminatorVertex,
    fragmentShader: earthTerminatorFragment,
    uniforms: { uFade: { value: 1 }, ...shared },
    ...lineBlend,
  });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: earthSolidVertex,
    fragmentShader: earthDepthFragment,
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const limbMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: earthNoteVertex,
    fragmentShader: earthNoteFragment,
    uniforms: {
      uDpr: view.uDpr,
      ...shared,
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
  // The hovered note's links: the same hairline as every other line, brighter; they fade at the limb too.
  const highlightMaterial = lineMaterial(0, 0, [0.05, 0.3]);
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  // Search paths and routes are hidden behind the limb like everything else.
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
  const solid = new THREE.Mesh(new THREE.SphereGeometry(EARTH_R, 96, 64), depthMaterial);
  const graticule = new THREE.LineSegments(timed("graticule", () => lineGeometry(buildGraticule())), graticuleMaterial);
  const coasts = new THREE.LineSegments(timed("coasts", () => lineGeometry(buildCoasts())), coastMaterial);
  const relief = new THREE.LineSegments(timed("relief", () => lineGeometry(buildRelief())), reliefMaterial);
  const cloudLines = new THREE.LineSegments(new THREE.BufferGeometry(), flowMaterial);
  const oceanGeometry = (): THREE.BufferGeometry => {
    const o = buildOcean(design.seed);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(o.pos, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(o.alpha, 1));
    geometry.setAttribute("aAlong", new THREE.Float32BufferAttribute(o.along, 1));
    geometry.setAttribute("aPhase", new THREE.Float32BufferAttribute(o.phase, 1));
    return geometry;
  };
  const ocean = new THREE.LineSegments(timed("ocean", oceanGeometry), oceanMaterial);
  const contours = new THREE.LineSegments(timed("contours", () => lineGeometry(buildContours(design.seed))), contourMaterial);
  const ice = new THREE.LineSegments(timed("ice", () => lineGeometry(buildIce(design.seed))), iceMaterial);
  const starGeometry = (): THREE.BufferGeometry => {
    const field = buildStars(design.seed);
    const geometry = new THREE.BufferGeometry();
    const pos = new Float32Array(field.dir.length);
    for (let i = 0; i < pos.length; i++) pos[i] = field.dir[i] * STAR_RADIUS;
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(field.alpha, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(field.size, 1));
    return geometry;
  };
  const starfield = new THREE.Points(timed("starfield", starGeometry), starMaterial);
  const terminatorGroup = new THREE.Group();
  const terminator = new THREE.LineSegments(
    timed("terminator", () => {
      const t = terminatorPoints();
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(t.pos, 3));
      geometry.setAttribute("aAlong", new THREE.BufferAttribute(t.along, 1));
      return geometry;
    }),
    terminatorMaterial,
  );
  terminatorGroup.add(terminator);
  const limbCircle = new THREE.LineLoop(
    new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(Array.from({ length: 360 }, (_, i) => [Math.cos((i / 360) * 2 * Math.PI), Math.sin((i / 360) * 2 * Math.PI), 0]).flat(), 3)),
    limbMaterial,
  );
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  const rebuildClouds = (): void => {
    const lines = buildClouds(design.seed);
    const pos: number[] = [];
    const alpha: number[] = [];
    const along: number[] = [];
    const phase: number[] = [];
    for (const line of lines) {
      for (let i = 0; i + 1 < line.points.length; i++) {
        pos.push(...line.points[i], ...line.points[i + 1]);
        alpha.push(line.alpha[i], line.alpha[i + 1]);
        along.push(line.along[i], line.along[i + 1]);
        phase.push(line.phase, line.phase);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alpha, 1));
    geometry.setAttribute("aAlong", new THREE.Float32BufferAttribute(along, 1));
    geometry.setAttribute("aPhase", new THREE.Float32BufferAttribute(phase, 1));
    cloudLines.geometry.dispose();
    cloudLines.geometry = geometry;
  };
  timed("clouds", rebuildClouds);
  for (const [object, order] of [
    [solid, -11],
    [starfield, -10],
    [graticule, -9],
    [ocean, -9],
    [contours, -8],
    [ice, -8],
    [relief, -8],
    [coasts, -8],
    [cloudLines, -7],
    [links, -6],
    [terminator, -5],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  limbCircle.renderOrder = -4;
  limbCircle.frustumCulled = false;
  tilt.add(solid);
  globe.add(graticule, ocean, contours, ice, relief, coasts, links, stars, paths.group, marks.object);
  cloudGroup.add(cloudLines);
  scene.add(starfield, terminatorGroup, limbCircle);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: EarthLayout = computeEarthLayout(graph, design.seed);
  let linkData: ReturnType<typeof buildEarthLinks> = buildEarthLinks(layout, []);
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

  // The first view: Europe and Africa facing, shifted a little per vault.
  let angle = -((15 + design.azimuth * 140) * DEG);
  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  // Eased speeds (value, rate): the turn's pace, the live pace (clouds, sun, dashes' clock), the dashes' level.
  const live = {
    turn: 0,
    turnRate: 0,
    pace: 0,
    paceRate: 0,
    dashes: 0,
    dashRate: 0,
    clock: 0, // motion seconds: drives the sun's drift
    cloud: 0, // radians the clouds have drifted ahead of the surface
    flow: 0, // world units the dashes have run
  };

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const turnTarget = (now: number): number => (shouldTurn(now) ? rate() : 0);
  const paceTarget = (): number => (!running() || holding() ? 0 : rate());
  const dashTarget = (): number => (!running() ? 0 : level === "calm" ? 1 : 2);

  function shouldTurn(now: number): boolean {
    return level !== "off" && !reducedMotion && !dragging && hovered === null && !paths.active && focus === null && now - activity >= RESUME_MS;
  }

  /** Ease one (value, rate) pair toward target: quickly to a hold, gently back. */
  function ease(key: "turn" | "pace" | "dashes", target: number, dt: number, hold: boolean): void {
    const rateKey = ({ turn: "turnRate", pace: "paceRate", dashes: "dashRate" } as const)[key];
    const omega = target < live[key] ? (hold ? MOTION.easeHold : MOTION.easeLevel) : target > live[key] && live[key] < 1e-3 ? MOTION.easeResume : MOTION.easeLevel;
    const [v, r] = springStep(live[key], live[rateKey], target, omega, dt);
    const settled = Math.abs(v - target) < 1e-4 && Math.abs(r) < 1e-4;
    live[key] = settled ? target : v;
    live[rateKey] = settled ? 0 : r;
  }

  /** Is anything still moving (or about to)? */
  function moving(now: number): boolean {
    const t = turnTarget(now);
    return t > 0 || live.turn !== t || live.pace !== paceTarget() || live.pace > 0 || live.dashes !== dashTarget();
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number, now: number): void {
    const hold = holding() || !shouldTurn(now);
    ease("turn", turnTarget(now), dt, hold);
    ease("pace", paceTarget(), dt, holding());
    ease("dashes", dashTarget(), dt, false);
    const full = (2 * Math.PI) / MOTION.turn;
    if (live.turn !== 0) angle += full * dt * live.turn;
    live.clock += live.pace * dt;
    live.cloud += live.pace * full * MOTION.cloudExtra * dt;
    live.flow += live.pace * MOTION.flowSpeed * dt;
    place();
  }

  const axisY = new THREE.Vector3(0, 1, 0);
  function place(): void {
    globe.rotation.y = angle;
    cloudGroup.rotation.y = angle + live.cloud;
    tilt.updateMatrixWorld(true);
    sun.set(...sunDirection(live.clock));
    // The terminator's plane faces the sun, so its ring is the great circle 90 degrees from it.
    terminatorGroup.quaternion.setFromUnitVectors(axisY, sun);
    flowMaterial.uniforms.uFlow.value = live.flow;
    oceanMaterial.uniforms.uFlow.value = live.flow * 0.4;
    oceanMaterial.uniforms.uDashes.value = live.dashes;
    flowMaterial.uniforms.uDashes.value = live.dashes;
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

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the globe's own frame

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
    // The rest of the globe steps back a little while a note is read.
    const quiet = hoverIndex === undefined ? 1 : 0.7;
    for (const m of [graticuleMaterial, coastMaterial, reliefMaterial, contourMaterial, iceMaterial]) m.uniforms.uFade.value = quiet;
    flowMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.45;
    oceanMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.5;
    terminatorMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.6;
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
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      for (const other of others) {
        eachEarthSegment(layout, from, other, (p, q) => {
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
    layout = computeEarthLayout(graph, design.seed);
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
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    seenFlag = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildEarthLinks(layout, folders);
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
    globe.worldToLocal(eye);
  }

  /** Can the camera see note i? Its ground must face the eye (the globe is convex: nothing else can be in the way). */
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
    globe.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(layout.positions, i * 3).applyMatrix4(globe.matrixWorld);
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
    // Otherwise the region under the pointer: where its ray first meets the globe.
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(globe.matrixWorld).invert();
    const ray = raycaster.ray.clone().applyMatrix4(inverse);
    // Ray-sphere: |o + t d|^2 = R^2.
    const b = ray.origin.dot(ray.direction);
    const c = ray.origin.lengthSq() - EARTH_R * EARTH_R;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t < 0) return null;
    const hit = ray.origin.clone().addScaledVector(ray.direction, t);
    const [lon, lat] = lonLat(hit.x, hit.y, hit.z);
    const r = regionAt(layout, lon, lat);
    if (r === null) return null;
    if (r === -1) return "";
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: Vec3): Vec3 => {
    globe.updateMatrixWorld(true);
    vector.fromArray(p).applyMatrix4(globe.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the globe, filling about three quarters of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const alpha = Math.atan(FILL * Math.min(tanV, tanH));
    const d = EARTH_R / Math.sin(alpha);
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
    // Look at the notes from straight above them, a little raised; the globe stays centred.
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    if (centre.lengthSq() < 1e-6) centre.set(0, 0, 1);
    const back = centre.clone().normalize().add(new THREE.Vector3(0, 0.22, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 1.55 * EARTH_R;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 1.45 * EARTH_R), 4.2 * EARTH_R);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  function drawLimb(): void {
    const d = camera.position.length();
    if (d <= EARTH_R * 1.001) {
      limbCircle.visible = false;
      return;
    }
    limbCircle.visible = true;
    const u = camera.position.clone().divideScalar(d);
    const k = (EARTH_R * EARTH_R) / d;
    const radius = EARTH_R * Math.sqrt(1 - (EARTH_R / d) ** 2) * 1.007;
    limbCircle.position.copy(u).multiplyScalar(k * 1.007);
    limbCircle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), u);
    limbCircle.scale.setScalar(radius);
  }

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    drawLimb();
    // The starfield rides the camera's orientation: fixed on screen, so it never turns with the globe.
    starfield.position.copy(camera.position);
    starfield.quaternion.copy(camera.quaternion);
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
    // On wide panes the globe sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(120, w * 0.07)), 0, w, h);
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
    __setSpin(radians: number): void;
    __spin(): number;
    __motion(): Record<string, number | boolean>;
    __setMotionState(state: { cloud?: number; flow?: number; clock?: number; dashes?: number }): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; coasts?: boolean; graticule?: boolean; relief?: boolean; clouds?: boolean; ocean?: boolean; contours?: boolean; ice?: boolean; starfield?: boolean; terminator?: boolean; limb?: boolean }): void;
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
    /** Debug only: run the motion for ms as if nothing held it (turn, clouds, sun, dashes), then draw once. */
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
      cloudAngle: angle + live.cloud,
      turn: live.turn,
      pace: live.pace,
      cloud: live.cloud,
      flow: live.flow,
      clock: live.clock,
      dashes: live.dashes,
      sunX: sun.x,
      sunY: sun.y,
      sunZ: sun.z,
      turning,
      moving: moving(performance.now()),
    }),
    __setMotionState(state) {
      if (state.cloud !== undefined) live.cloud = state.cloud;
      if (state.flow !== undefined) live.flow = state.flow;
      if (state.clock !== undefined) live.clock = state.clock;
      if (state.dashes !== undefined) live.dashes = state.dashes;
      place();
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
      coasts.visible = layers.coasts ?? true;
      graticule.visible = layers.graticule ?? true;
      relief.visible = layers.relief ?? true;
      cloudLines.visible = layers.clouds ?? true;
      ocean.visible = layers.ocean ?? true;
      contours.visible = layers.contours ?? true;
      ice.visible = layers.ice ?? true;
      starfield.visible = layers.starfield ?? true;
      terminator.visible = layers.terminator ?? true;
      limbCircle.visible = layers.limb ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      coastVertices: coasts.geometry.getAttribute("position").count,
      graticuleVertices: graticule.geometry.getAttribute("position").count,
      reliefVertices: relief.geometry.getAttribute("position").count,
      cloudVertices: cloudLines.geometry.getAttribute("position").count,
      oceanVertices: ocean.geometry.getAttribute("position").count,
      contourVertices: contours.geometry.getAttribute("position").count,
      iceVertices: ice.geometry.getAttribute("position").count,
      starCount: starfield.geometry.getAttribute("position").count,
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
      if (!hadClass) container.classList.remove("ng-earth");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, graticule, coasts, relief, cloudLines, ocean, contours, ice, starfield, terminator, limbCircle, links, stars]) object.geometry.dispose();
      for (const material of [graticuleMaterial, coastMaterial, reliefMaterial, contourMaterial, iceMaterial, oceanMaterial, starMaterial, linkMaterial, flowMaterial, terminatorMaterial, depthMaterial, limbMaterial, noteMaterial, highlightMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
