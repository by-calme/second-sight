// The Cronus renderer: the vault as planet Saturn, an oblate globe tilted 27 degrees toward the viewer and
// drawn in white hairlines on pure black. Its wide, calm bands are dense streamlines of latitude that drift at
// their own speeds; the north pole carries the hexagonal jet stream as nested hexagonal streamlines round a
// small vortex. The rings are hundreds of concentric hairline loops with the real radial structure (D, C, B,
// the Cassini Division, A with the Encke Gap, F) whose brightness ripples round at the Kepler rate (inner
// lines run ahead). Folders are bands on the globe and the B, A and C ring zones; notes are dots on them; the
// unfiled core sits inside the hexagon. Titan and three small moons creep round faint orbits well outside the
// rings. Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on demand.
// No colour, glow, bloom, haze or fill.
//
// Hidden lines: a black, depth-only spheroid hides the far side of the globe and the rings behind it; the B
// and A rings carry a black depth-only annulus, so the near rings hide the globe behind them. The planet's
// shadow cuts a dark wedge out of the rings behind it, and the rings' shadow dims a thin band of the globe's
// streamlines. The streamlines, hexagon, rings and moons are positioned in shaders or from a few numbers.
//
// Motion is frame-rate independent: the turn and the live pace run on speeds eased by critically damped
// springs. Hovering a note (or dragging) eases them to a hold within about 300 ms; Calm runs at half the speed
// and half as often; Off eases to rest, then drawing stops.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import {
  bandSpeeds,
  buildBands,
  buildGraticule,
  buildPolar,
  buildRings,
  buildSaturnLinks,
  computeSaturnLayout,
  DEG,
  eachSaturnSegment,
  LINE_SLOTS,
  lonLat,
  MOONS,
  MOTION,
  moonPosition,
  orbitPoints,
  planetBlocks,
  regionAt,
  regionAtRing,
  RING,
  ringBlocks,
  ringTable,
  SAT_A,
  SAT_B,
  springStep,
  stepPhases,
  SUN,
  TILT,
  type LineSet,
  type PolarSet,
  type RingSet,
  type SaturnLayout,
  type StreamlineSet,
} from "./saturn";
import {
  saturnBandVertex,
  saturnDepthFragment,
  saturnLineFragment,
  saturnLineVertex,
  saturnMoonFragment,
  saturnMoonVertex,
  saturnNoteFragment,
  saturnNoteVertex,
  saturnOrbitFragment,
  saturnOrbitVertex,
  saturnSolidVertex,
  saturnPolarVertex,
  saturnRingFragment,
  saturnRingVertex,
  saturnShadeFragment,
} from "./saturn-shaders";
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
const ELEVATION = 0; // the opening view is level: the 27 degree tilt of the planet opens the rings
const FILL = 0.4; // of the view's half height, for the globe (the rings and orbits fill the width)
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

const segment: SegmentFn = (layout, a, b, emit, segments) => eachSaturnSegment(layout as unknown as SaturnLayout, a, b, emit, segments);

export const createSaturnRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-saturn");
  container.classList.add("ng-saturn");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The north pole leans 27 degrees toward the viewer (tilt); the surface and its notes turn about the axis
  // (globe). The rings, the moons and their orbits share the tilt (they lie in the equatorial plane) but not
  // the turn: the ring lines are circles, so only their brightness ripples move.
  const tilt = new THREE.Group();
  tilt.rotation.x = TILT;
  scene.add(tilt);
  const globe = new THREE.Group();
  tilt.add(globe);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (limb: number, at: [number, number] = [-0.01, 0.2]): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({ vertexShader: saturnLineVertex, fragmentShader: saturnLineFragment, uniforms: { uFade: { value: 1 }, uLimb: { value: limb }, uLimbAt: { value: new THREE.Vector2(...at) } }, ...lineBlend });
  // Shared by every line on the globe that the rings shade: the sun in the globe's frame, and the rings' opacity.
  const shade = { uSunG: { value: new THREE.Vector3(SUN[0], SUN[1], SUN[2]) }, uRingOp: { value: ringTable(design.seed) } };
  const graticuleMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnLineVertex,
    fragmentShader: saturnShadeFragment,
    uniforms: { uFade: { value: 1 }, uLimb: { value: 0.15 }, uLimbAt: { value: new THREE.Vector2(-0.01, 0.2) }, ...shade },
    ...lineBlend,
  });
  const linkMaterial = lineMaterial(0, [0.04, 0.24]);
  // Band phases: one per line, four to a vec4.
  const phases = new Float32Array(LINE_SLOTS);
  const bandMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnBandVertex,
    fragmentShader: saturnShadeFragment,
    uniforms: { uPh: { value: phases }, uFade: { value: 1 }, uLimbAt: { value: new THREE.Vector2(0.0, 0.2) }, ...shade },
    ...lineBlend,
  });
  const polarMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnPolarVertex,
    fragmentShader: saturnShadeFragment,
    uniforms: { uHex: { value: 0 }, uVort: { value: 0 }, uFade: { value: 1 }, uLimbAt: { value: new THREE.Vector2(0.0, 0.2) }, ...shade },
    ...lineBlend,
  });
  const ringMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnRingVertex,
    fragmentShader: saturnRingFragment,
    uniforms: { uClock: { value: 0 }, uFade: { value: 1 }, uOmega: { value: (2 * Math.PI) / MOTION.ring }, uScale: view.uScale, uRes: { value: new THREE.Vector2(1, 1) }, uSun: { value: new THREE.Vector3(SUN[0], SUN[1], SUN[2]) } },
    ...lineBlend,
  });
  const orbitMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnOrbitVertex,
    fragmentShader: saturnOrbitFragment,
    uniforms: { uDisc: { value: new THREE.Vector3(0, 0, 1) }, uAlpha: { value: 0.1 } },
    ...lineBlend,
  });
  const moonMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnMoonVertex,
    fragmentShader: saturnMoonFragment,
    uniforms: { uDpr: view.uDpr, uFade: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnSolidVertex,
    fragmentShader: saturnDepthFragment,
    colorWrite: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  // The B and A rings are opaque: a black, depth-only annulus (pushed a hair back, so the hairlines win) hides the globe behind them.
  const ringSolidMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnSolidVertex,
    fragmentShader: saturnDepthFragment,
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const limbMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.34, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: saturnNoteVertex,
    fragmentShader: saturnNoteFragment,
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
  // The hovered note's links: the same hairline as every other line, brighter; they fade at the limb too.
  const highlightMaterial = lineMaterial(0, [0.04, 0.24]);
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
  const bandGeometry = (set: StreamlineSet): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(set.lon.length * 3), 3));
    geometry.setAttribute("aLon", new THREE.BufferAttribute(set.lon, 1));
    geometry.setAttribute("aLat", new THREE.BufferAttribute(set.lat, 1));
    geometry.setAttribute("aAmp", new THREE.BufferAttribute(set.amp, 1));
    geometry.setAttribute("aWave", new THREE.BufferAttribute(set.wave, 4));
    geometry.setAttribute("aLine", new THREE.BufferAttribute(set.line, 1));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(set.alpha, 1));
    geometry.setIndex(new THREE.BufferAttribute(set.index, 1));
    return geometry;
  };
  const polarGeometry = (set: PolarSet): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(set.alpha.length * 3), 3));
    geometry.setAttribute("aLon", new THREE.BufferAttribute(set.lon, 1));
    geometry.setAttribute("aCol", new THREE.BufferAttribute(set.col, 1));
    geometry.setAttribute("aHex", new THREE.BufferAttribute(set.hex, 1));
    geometry.setAttribute("aRot", new THREE.BufferAttribute(set.rot, 1));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(set.alpha, 1));
    geometry.setIndex(new THREE.BufferAttribute(set.index, 1));
    return geometry;
  };
  /** Every ring line a closed loop of RING_SEGMENTS vertices; the shader places them from (radius, angle). */
  const RING_SEGMENTS = 256;
  const ringGeometry = (set: RingSet): THREE.BufferGeometry => {
    const lines = set.radius.length;
    const ring = new Float32Array(lines * RING_SEGMENTS * 4);
    const index = new Uint32Array(lines * RING_SEGMENTS * 2);
    for (let l = 0; l < lines; l++) {
      for (let k = 0; k < RING_SEGMENTS; k++) {
        const v = l * RING_SEGMENTS + k;
        ring.set([set.radius[l], (k / RING_SEGMENTS) * 2 * Math.PI, set.alpha[l], set.phase[l]], v * 4);
        index[v * 2] = v;
        index[v * 2 + 1] = l * RING_SEGMENTS + ((k + 1) % RING_SEGMENTS);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(lines * RING_SEGMENTS * 3), 3));
    geometry.setAttribute("aRing", new THREE.BufferAttribute(ring, 4));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    return geometry;
  };
  const annulus = (inner: number, outer: number): THREE.Mesh => {
    const geometry = new THREE.RingGeometry(inner * SAT_A, outer * SAT_A, 192, 1);
    geometry.rotateX(-Math.PI / 2);
    return new THREE.Mesh(geometry, ringSolidMaterial);
  };

  // Fixed parts, built once.
  const build: Record<string, number> = {};
  const timed = <T>(name: string, fn: () => T): T => {
    const t = performance.now();
    const out = fn();
    build[name] = performance.now() - t;
    return out;
  };
  const solid = new THREE.Mesh(new THREE.SphereGeometry(SAT_A, 96, 64), depthMaterial);
  solid.scale.set(1, SAT_B / SAT_A, 1);
  const graticule = new THREE.LineSegments(timed("graticule", () => lineGeometry(buildGraticule())), graticuleMaterial);
  const bandLines = new THREE.LineSegments(new THREE.BufferGeometry(), bandMaterial);
  const polarLines = new THREE.LineSegments(new THREE.BufferGeometry(), polarMaterial);
  const ringLines = new THREE.LineSegments(timed("rings", () => ringGeometry(buildRings(design.seed))), ringMaterial);
  const ringSolids = [annulus(RING.B[0], RING.B[1]), annulus(RING.A[0], RING.A[1])];
  const orbits = new THREE.LineSegments(
    timed("orbits", () => {
      const all = MOONS.map((m) => orbitPoints(m.radius));
      const merged = new Float32Array(all.reduce((s, a) => s + a.length, 0));
      let at = 0;
      for (const a of all) {
        merged.set(a, at);
        at += a.length;
      }
      return new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(merged, 3));
    }),
    orbitMaterial,
  );
  const moonGeometry = new THREE.BufferGeometry();
  moonGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MOONS.length * 3), 3));
  moonGeometry.setAttribute("aSize", new THREE.BufferAttribute(Float32Array.from(MOONS.map((m) => m.size)), 1));
  const moonPoints = new THREE.Points(moonGeometry, moonMaterial);
  const LIMB_N = 360;
  const limbCircle = new THREE.LineLoop(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(LIMB_N * 3), 3)), limbMaterial);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  let hexKey = "";
  const speeds: number[] = bandSpeeds(design.seed);
  const bandSet: StreamlineSet = timed("bands", () => buildBands(design.seed, speeds));
  const lineInfo: StreamlineSet["lines"] = bandSet.lines;
  bandLines.geometry = bandGeometry(bandSet);
  /** The hexagon and its vortex depend on how big the core is drawn: rebuilt when that changes. */
  const rebuildFlow = (hex: number): void => {
    const key = hex.toFixed(3);
    if (key === hexKey) return;
    hexKey = key;
    polarLines.geometry.dispose();
    polarLines.geometry = timed("polar", () => polarGeometry(buildPolar(design.seed, hex)));
  };
  for (const mesh of ringSolids) {
    mesh.renderOrder = -11;
    mesh.frustumCulled = false;
  }
  for (const [object, order] of [
    [solid, -11],
    [graticule, -9],
    [bandLines, -8],
    [polarLines, -7],
    [ringLines, -7],
    [orbits, -7],
    [links, -6],
    [moonPoints, -2],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  limbCircle.renderOrder = -4;
  limbCircle.frustumCulled = false;
  tilt.add(solid, ...ringSolids, ringLines, orbits, moonPoints, limbCircle);
  globe.add(graticule, bandLines, polarLines, links, stars, paths.group, marks.object);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: SaturnLayout = computeSaturnLayout(graph, design.seed);
  let linkData: ReturnType<typeof buildSaturnLinks> = buildSaturnLinks(layout, []);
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

  // The first view: the Great Red Spot facing, a little right of centre, shifted a little per vault.
  let angle = (22 + design.azimuth * 70) * DEG;
  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  // Eased speeds (value, rate): the turn's pace, and the live pace (bands, spirals, moons).
  const live = {
    turn: 0,
    turnRate: 0,
    pace: 0,
    paceRate: 0,
    clock: 0, // motion seconds: drives the moons and the rings' ripples
    hex: 0, // radians the hexagon has turned
    vort: 0, // radians the polar vortex has turned
  };
  const phase = new Float64Array(LINE_SLOTS);
  const Y_AXIS = new THREE.Vector3(0, 1, 0);

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const turnTarget = (now: number): number => (shouldTurn(now) ? rate() : 0);
  const paceTarget = (): number => (!running() || holding() ? 0 : rate());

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
    return t > 0 || live.turn !== t || live.pace !== paceTarget() || live.pace > 0;
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number, now: number): void {
    const hold = holding() || !shouldTurn(now);
    ease("turn", turnTarget(now), dt, hold);
    ease("pace", paceTarget(), dt, holding());
    const full = (2 * Math.PI) / MOTION.turn;
    if (live.turn !== 0) angle += full * dt * live.turn;
    live.clock += live.pace * dt;
    live.hex += live.pace * ((2 * Math.PI) / MOTION.hex) * dt;
    live.vort += live.pace * ((2 * Math.PI) / MOTION.vortex) * dt;
    if (live.pace !== 0) stepPhases(phase, lineInfo, live.pace, dt);
    place();
  }

  function place(): void {
    globe.rotation.y = angle;
    tilt.updateMatrixWorld(true);
    for (let i = 0; i < phase.length; i++) phases[i] = phase[i];
    bandMaterial.uniforms.uPh.value = phases;
    polarMaterial.uniforms.uHex.value = live.hex % (2 * Math.PI);
    polarMaterial.uniforms.uVort.value = live.vort % (2 * Math.PI);
    ringMaterial.uniforms.uClock.value = live.clock;
    shade.uSunG.value.set(SUN[0], SUN[1], SUN[2]).applyAxisAngle(Y_AXIS, -angle);
    const at = moonGeometry.getAttribute("position") as THREE.BufferAttribute;
    MOONS.forEach((m, i) => {
      const p = moonPosition(m, live.clock);
      at.setXYZ(i, p[0], p[1], p[2]);
    });
    at.needsUpdate = true;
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
    graticuleMaterial.uniforms.uFade.value = quiet;
    bandMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.5;
    polarMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.55;
    ringMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.55;
    orbitMaterial.uniforms.uAlpha.value = hoverIndex === undefined ? 0.1 : 0.06;
    moonMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.6;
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
        eachSaturnSegment(layout, from, other, (p, q) => {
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
    layout = computeSaturnLayout(graph, design.seed);
    rebuildFlow(layout.hex);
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

    linkData = buildSaturnLinks(layout, folders);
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
    eyeAt[0] = eye.x;
    eyeAt[1] = eye.y;
    eyeAt[2] = eye.z;
    noteAt[0] = P[i * 3];
    noteAt[1] = P[i * 3 + 1];
    noteAt[2] = P[i * 3 + 2];
    // A note on a ring is hidden only when the planet is in the way; one on the globe, when its ground turns away or an opaque ring crosses the line of sight.
    if (layout.ringed[i]) return !planetBlocks(eyeAt, noteAt);
    const len = Math.hypot(dx, dy, dz) || 1;
    return (N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz) / len > FACING && !ringBlocks(eyeAt, noteAt);
  }
  const eyeAt = [0, 0, 0];
  const noteAt = [0, 0, 0];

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
    const o = ray.origin;
    const d = ray.direction;
    // Where the ray first meets the planet (squash y by A/B and it is a sphere: |o + t d|^2 = A^2) ...
    let tPlanet = Infinity;
    const k = SAT_A / SAT_B;
    const oy = o.y * k;
    const dyk = d.y * k;
    const a2 = d.x * d.x + dyk * dyk + d.z * d.z;
    const b = o.x * d.x + oy * dyk + o.z * d.z;
    const disc = b * b - a2 * (o.x * o.x + oy * oy + o.z * o.z - SAT_A * SAT_A);
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a2;
      if (t >= 0) tPlanet = t;
    }
    // ... and where it meets the ring plane (y = 0) inside a zone that has a folder.
    let tRing = Infinity;
    let ringRegion = -1;
    if (Math.abs(d.y) > 1e-9) {
      const t = -o.y / d.y;
      if (t > 0) {
        const r = regionAtRing(layout, Math.hypot(o.x + d.x * t, o.z + d.z * t));
        if (r !== null) {
          tRing = t;
          ringRegion = r;
        }
      }
    }
    if (tRing < tPlanet) return regionShown[ringRegion] ? layout.regions[ringRegion].folder : null;
    if (tPlanet === Infinity) return null;
    const hit = o.clone().addScaledVector(d, tPlanet);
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
    const d = SAT_A / Math.sin(alpha);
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
    let dist = 1.55 * SAT_A;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 1.45 * SAT_A), 7 * SAT_A);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  const limbEye = new THREE.Vector3();
  const limbAt = limbCircle.geometry.getAttribute("position") as THREE.BufferAttribute;
  /** The silhouette of the spheroid seen from the camera: squash y so it is a sphere, take its tangent circle, stretch back. */
  function drawLimb(): void {
    tilt.updateMatrixWorld(true);
    limbEye.copy(camera.position);
    tilt.worldToLocal(limbEye);
    const k = SAT_A / SAT_B;
    const cy = limbEye.y * k;
    const d = Math.hypot(limbEye.x, cy, limbEye.z);
    if (d <= SAT_A * 1.001) {
      limbCircle.visible = false;
      return;
    }
    limbCircle.visible = true;
    const ux = limbEye.x / d;
    const uy = cy / d;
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
    const out = 1.006;
    const centre = ((SAT_A * SAT_A) / d) * out;
    const radius = SAT_A * Math.sqrt(1 - (SAT_A / d) ** 2) * out;
    for (let i = 0; i < LIMB_N; i++) {
      const a = (i / LIMB_N) * 2 * Math.PI;
      const c = Math.cos(a) * radius;
      const sn = Math.sin(a) * radius;
      limbAt.setXYZ(i, ux * centre + e1x * c + e2x * sn, (uy * centre + e1y * c + e2y * sn) / k, uz * centre + e1z * c + e2z * sn);
    }
    limbAt.needsUpdate = true;
  }

  const discPoint = new THREE.Vector3();
  /** The planet's disc in drawing-buffer pixels, for the orbits' fade where they cross in front of it. */
  function placeDisc(): void {
    discPoint.set(0, 0, 0).project(camera);
    const focal = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const d = camera.position.length();
    const R = SAT_A * 0.985;
    (orbitMaterial.uniforms.uDisc.value as THREE.Vector3).set(((discPoint.x + 1) / 2) * width * dpr, ((discPoint.y + 1) / 2) * height * dpr, d > R ? (focal * R) / Math.sqrt(d * d - R * R) : 1e6);
  }

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    globe.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    (ringMaterial.uniforms.uRes.value as THREE.Vector2).set(width * dpr, height * dpr);
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    drawLimb();
    placeDisc();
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
    __setMotionState(state: { clock?: number; hex?: number; vort?: number; phase?: number }): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; graticule?: boolean; bands?: boolean; polar?: boolean; rings?: boolean; orbits?: boolean; moons?: boolean; limb?: boolean }): void;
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
    /** Debug only: run the motion for ms as if nothing held it (turn, bands, hexagon, rings, moons), then draw once. */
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
      hex: live.hex,
      vort: live.vort,
      phase0: phase[0],
      phase40: phase[40],
      phase100: phase[100],
      turning,
      moving: moving(performance.now()),
    }),
    __setMotionState(state) {
      if (state.clock !== undefined) live.clock = state.clock;
      if (state.hex !== undefined) live.hex = state.hex;
      if (state.vort !== undefined) live.vort = state.vort;
      if (state.phase !== undefined) phase.fill(state.phase);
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
      graticule.visible = layers.graticule ?? true;
      bandLines.visible = layers.bands ?? true;
      polarLines.visible = layers.polar ?? true;
      ringLines.visible = layers.rings ?? true;
      for (const mesh of ringSolids) mesh.visible = layers.rings ?? true;
      orbits.visible = layers.orbits ?? true;
      moonPoints.visible = layers.moons ?? true;
      limbCircle.visible = layers.limb ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      bandVertices: bandLines.geometry.getAttribute("aLon").count,
      bandSegments: (bandLines.geometry.index?.count ?? 0) / 2,
      bandLines: lineInfo.length,
      polarVertices: polarLines.geometry.getAttribute("aAlpha").count,
      ringVertices: ringLines.geometry.getAttribute("aRing").count,
      ringLines: buildRings(design.seed).radius.length,
      graticuleVertices: graticule.geometry.getAttribute("position").count,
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
      if (!hadClass) container.classList.remove("ng-saturn");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, ...ringSolids, graticule, bandLines, polarLines, ringLines, orbits, moonPoints, limbCircle, links, stars]) object.geometry.dispose();
      for (const material of [graticuleMaterial, bandMaterial, polarMaterial, ringMaterial, ringSolidMaterial, orbitMaterial, moonMaterial, linkMaterial, depthMaterial, limbMaterial, noteMaterial, highlightMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
