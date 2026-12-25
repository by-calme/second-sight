// The Nocturne renderer: the vault as a great horned owl perched on a short branch, drawn in white
// hairlines on pure black like a precise feather study in light, turning slowly. Fills the same
// GraphRenderer contract as the other designs (see contract.ts) and draws on demand like them. No
// colour, glow, bloom, shadow, reflections or vignette.
//
// The owl is two smooth signed-distance solids (owl.ts): the head, and the rest. Black depth-only solids
// hide everything behind them and draw only their own contours, so the silhouette is crisp; the
// feather edges (scale-like rows on the breast, long overlapping edges on the wings) are the faint
// structure layer. Folders are feather tracts and notes are dots evenly spread over them; links are
// hairline arcs that lift gently off the surface.
//
// Live: every 12-18 s the owl slowly turns its head to one side (up to about 70 degrees), holds and
// turns back; about every 6-9 s it blinks; its breast swells faintly as it breathes. Notes on the head
// ride it. Calm runs at half the speed and half as often; Off and reduced motion ease to rest and stop.
// Hovering a note eases the motion to a hold. The turntable rotates the model about the vertical axis
// with the Brain's timing and pause rules, so the user's orbit and zoom stay their own.
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { GraphData } from "../graph-data";
import {
  BREATH,
  BREATH_AMP,
  breathAt,
  buildOwlLinks,
  bodySdf,
  CENTER_Y,
  computeOwlLayout,
  eachOwlSegment,
  EYE_R,
  EYES,
  eyeOpenAt,
  framePoints,
  HEAD_REST,
  GRID_BOX,
  bodyField,
  headField,
  headAngleAt,
  headSdf,
  headShare,
  M,
  makeSchedule,
  WINK_NECK_Y,
  OWL_RADIUS,
  owlGeometry,
  PIVOT,
  posePoint,
  regionAt,
  regionBorders,
  turnXZ,
  type OwlLayout,
} from "./owl";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import {
  owlContourFragment,
  owlDepthFragment,
  owlEyeVertex,
  owlLineFragment,
  owlLineVertex,
  owlLinkVertex,
  owlNoteFragment,
  owlNoteVertex,
  owlSolidVertex,
} from "./owl-shaders";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import { createMarks } from "./marks";
import { convexHull, createFanLatch, insideHull } from "./hover-hull";
import { createWinker, WINK_SQUEEZE, WINK_TILT } from "./owl-wink";
import { vaultDesign } from "./seed";
import { linear, type RGB } from "./theme";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55;
const TURN_FULL = 60; // seconds for one turn (the Brain's)
const TURN_CALM = 120;
const RESUME_MS = 2000;
const FRAME_HOLD_MS = 1500;
const AZIMUTH = HEAD_REST + 0.17; // the opening camera: the body three-quarter on, the head looking back (a little to the left of the lens, as in the photo)
const EYE_Y = 0.2; // the opening camera stands at the owl's breast (metres)
const FILL = 0.84;
const REACH = 0.8;
const TURN_SAMPLES = 24;
const LENS = 20;
const FACING = 0.12;
const BORDER_ALPHA = 0.05;
// The live effect's ramps (ms): to a hold, back from it, between Full and Calm, and Off's ease to rest.
const HOLD_MS = 300;
const UNHOLD_MS = 1200;
const RATE_MS = 800;
const REST_MS = 1300;
const REBUILD_MS = 80; // the hover highlight and search paths follow a moving pose at most this often
const WHITE: RGB = [1, 1, 1];
const GREY: RGB = [0.62, 0.62, 0.62];
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

const worldArray = (metres: Float32Array): Float32Array => {
  const out = new Float32Array(metres.length);
  for (let i = 0; i < metres.length; i += 3) {
    out[i] = metres[i] * M;
    out[i + 1] = (metres[i + 1] - CENTER_Y) * M;
    out[i + 2] = metres[i + 2] * M;
  }
  return out;
};
const worldPoint = (p: readonly number[]): THREE.Vector3 => new THREE.Vector3(p[0] * M, (p[1] - CENTER_Y) * M, p[2] * M);

export const createOwlRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
  let level: MotionLevel = motion ?? (reducedMotion ? "off" : "full");
  const design = vaultDesign(seedKey);
  const direction = design.drift;
  const schedule = makeSchedule(design.seed);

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
  const hadClass = container.classList.contains("ng-owl");
  container.classList.add("ng-owl");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 5, 2000);
  const model = new THREE.Group(); // turns
  scene.add(model);
  // The head turns about a vertical axis through the pivot (model space).
  const head = new THREE.Group();
  head.matrixAutoUpdate = false;
  model.add(head);
  const pivot = new THREE.Vector3(PIVOT[0] * M, 0, PIVOT[1] * M);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const shared = { uCenterDist: { value: 1 }, uRadius: { value: OWL_RADIUS } };
  const pose = {
    uBreath: { value: 0 },
    uBreathShape: { value: new THREE.Vector4((BREATH.y - CENTER_Y) * M, 1 / (BREATH.span * M), BREATH.z0 * M, BREATH.z1 * M) },
    uBreathTop: { value: new THREE.Vector2((BREATH.top0 - CENTER_Y) * M, (BREATH.top1 - CENTER_Y) * M) },
    uHeadAngle: { value: 0 },
    uRoll: { value: 0 },
    uNeckY: { value: (WINK_NECK_Y - CENTER_Y) * M },
    uPivot: { value: pivot },
  };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const flowU = { uTime: { value: 0 }, uFlow: { value: 0 }, uWink: { value: new THREE.Vector4() }, uWinkR: { value: 0.05 * M } };
  const lineMaterial = (): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({ vertexShader: owlLineVertex, fragmentShader: owlLineFragment, uniforms: { uFade: { value: 1 }, ...shared, ...pose, ...flowU }, ...lineBlend });
  const featherMaterial = lineMaterial();
  const borderMaterial = lineMaterial();
  const linkMaterial = new THREE.ShaderMaterial({ vertexShader: owlLinkVertex, fragmentShader: owlLineFragment, uniforms: { uFade: { value: 1 }, ...shared, ...pose }, ...lineBlend });
  const eyeMaterial = new THREE.ShaderMaterial({
    vertexShader: owlEyeVertex,
    fragmentShader: owlLineFragment,
    uniforms: {
      uFade: { value: 1 },
      uOpen: { value: new THREE.Vector2(1, 1) },
      uEyeC: { value: EYES.map((e) => worldPoint(e.centre)) },
      uEyeUp: { value: EYES.map((e) => new THREE.Vector3(...e.up)) },
      uEyeAxis: { value: EYES.map((e) => new THREE.Vector3(...e.axis)) },
      ...shared,
    },
    ...lineBlend,
  });
  const offset = { polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2, side: THREE.DoubleSide } as const;
  const depthMaterial = new THREE.ShaderMaterial({ vertexShader: owlSolidVertex, fragmentShader: owlDepthFragment, uniforms: { ...shared, ...pose }, colorWrite: false, depthWrite: true, ...offset });
  const contourMaterial = new THREE.ShaderMaterial({
    vertexShader: owlSolidVertex,
    fragmentShader: owlContourFragment,
    uniforms: { uContour: { value: 1.0 }, uFade: { value: 1 }, ...shared, ...pose },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    ...offset,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: owlNoteVertex,
    fragmentShader: owlNoteFragment,
    uniforms: {
      uDpr: view.uDpr,
      ...shared,
      ...pose,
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
  const highlightMaterial = new LineMaterial({ linewidth: 1.1, vertexColors: true, transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending });

  // Fixed parts, built once (and cached across renderers: the owl does not depend on the vault).
  const build: Record<string, number> = {};
  const t0 = performance.now();
  const geo = owlGeometry();
  build.geometry = performance.now() - t0;
  const t1 = performance.now();
  const solid = (mesh: typeof geo.head): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(worldArray(mesh.pos), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(mesh.normal, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.index, 1));
    return g;
  };
  const lines = (pos: Float32Array, alpha: Float32Array, extra?: [string, Float32Array]): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(worldArray(pos), 3));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));
    if (extra) g.setAttribute(extra[0], new THREE.BufferAttribute(extra[1], 1));
    return g;
  };
  const headSolid = solid(geo.head);
  const bodySolid = solid(geo.body);
  const headDepth = new THREE.Mesh(headSolid, depthMaterial);
  const headContour = new THREE.Mesh(headSolid, contourMaterial);
  const bodyDepth = new THREE.Mesh(bodySolid, depthMaterial);
  const bodyContour = new THREE.Mesh(bodySolid, contourMaterial);
  const headFeathers = new THREE.LineSegments(lines(geo.headLines.pos, geo.headLines.alpha), featherMaterial);
  const bodyFeathers = new THREE.LineSegments(lines(geo.bodyLines.pos, geo.bodyLines.alpha), featherMaterial);
  const eyes = new THREE.LineSegments(lines(geo.eyes.pos, geo.eyes.alpha, ["aEye", geo.eyes.eye]), eyeMaterial);
  const frame = framePoints();
  build.buffers = performance.now() - t1;
  const headBorders = new THREE.LineSegments(new THREE.BufferGeometry(), borderMaterial);
  const bodyBorders = new THREE.LineSegments(new THREE.BufferGeometry(), borderMaterial);
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: LineSegments2 | null = null;
  for (const [object, order] of [
    [headDepth, -11],
    [bodyDepth, -11],
    [headContour, -10],
    [bodyContour, -10],
    [headFeathers, -8],
    [bodyFeathers, -8],
    [eyes, -8],
    [headBorders, -7.5],
    [bodyBorders, -7.5],
    [links, -6],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  head.add(headDepth, headContour, headFeathers, eyes, headBorders);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: OwlLayout = computeOwlLayout(graph, design.seed);
  /** The notes where they are now (world units, model space): the rest layout, breathed and turned. */
  let posed = new Float32Array(0);
  let posedNormals = new Float32Array(0);
  const posedLayout = (): OwlLayout => ({ ...layout, positions: posed, normals: posedNormals });

  /** The lines of one link as they are now, for the hover highlight, search paths and routes. */
  const segment: SegmentFn = (_layout, a, b, emit, segments) => {
    const ha = layout.head[a];
    const hb = layout.head[b];
    const p = [0, 0, 0];
    const q = [0, 0, 0];
    eachOwlSegment(
      layout,
      a,
      b,
      (pp, qq, _np, _nq, t0, t1) => {
        posePoint(pp[0], pp[1], pp[2], headShare(ha, hb, t0), current.angle, current.breath, p, current.roll);
        posePoint(qq[0], qq[1], qq[2], headShare(ha, hb, t1), current.angle, current.breath, q, current.roll);
        emit([...p], [...q]);
      },
      segments,
    );
  };
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);
  model.add(bodyDepth, bodyContour, bodyFeathers, bodyBorders, links, stars, paths.group, marks.object);

  let linkData: ReturnType<typeof buildOwlLinks> = buildOwlLinks(layout, []);
  let borderRanges: { start: number; count: number }[][] = [[], []];
  let coreRanges: { start: number; count: number }[] = [{ start: 0, count: 0 }, { start: 0, count: 0 }];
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
  let layoutParts: Record<string, number> = {};

  let width = 1;
  let height = 1;
  let dirty = true;
  let raf = 0;
  let last = 0;
  let drawn = 0;
  let disposed = false;
  const ticks = new Set<(dt: number) => void>();

  /* ----------------------------------------------------------------- turn */

  let angle = 0;
  let activity = -Infinity;
  let dragging = false;
  let turning = false;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  /** The live effect runs unless motion is off (or reduced). */
  const running = (): boolean => level !== "off" && !reducedMotion;

  function shouldTurn(now: number): boolean {
    return level !== "off" && !dragging && hovered === null && !paths.active && focus === null && now - activity >= RESUME_MS;
  }

  function setAngle(next: number): void {
    angle = next;
    model.rotation.y = angle;
    model.updateMatrixWorld(true);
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
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [container, "pointerdown", press, { capture: true, passive: true }],
    [container, "pointermove", touch, { capture: true, passive: true }],
    [container, "wheel", touch, { capture: true, passive: true }],
    [container, "keydown", touch, { capture: true, passive: true }],
    [win, "pointerup", release, { capture: true, passive: true }],
    [win, "pointercancel", release, { capture: true, passive: true }],
  ];
  for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);

  /* ------------------------------------------------------------ live effect */

  // tau: motion time (head turns, breath); beta: blink time. Both run at `rate` (1 Full, 0.5 Calm);
  // tau also at `pace` (0 while a note is hovered or a search shown). `live` eases to 0 for Off.
  let tau = 0;
  let beta = 0;
  let rate = level === "calm" ? 0.5 : 1;
  let pace = 1;
  let live = running() ? 1 : 0;
  const current = { angle: HEAD_REST, breath: 0, open: 1, roll: 0, winkSide: 0, wink: 0, openL: 1, openR: 1 };
  const winker = createWinker(design.seed);
  // The head rests turned (HEAD_REST): the GPU starts there, whatever the motion level.
  let poseKey = `${HEAD_REST}|0|0|1|1|1|0`;
  pose.uHeadAngle.value = HEAD_REST;
  head.matrix.makeTranslation(pivot.x, 0, pivot.z).multiply(new THREE.Matrix4().makeRotationY(HEAD_REST)).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, 0, -pivot.z));
  head.matrixWorldNeedsUpdate = true;
  let rebuildAt = 0;
  let rebuildDue = false;

  const held = (): boolean => hovered !== null || paths.active;
  const approach = (value: number, target: number, dt: number, ms: number): number => {
    if (value === target) return value;
    const k = 1 - Math.exp(-dt / (ms / 4));
    const next = value + (target - value) * k;
    return Math.abs(next - target) < 1e-4 ? target : next;
  };
  /** The live pose at the current clocks, scaled by `live`. */
  function computePose(): void {
    const plan = schedule.at(Math.max(tau, beta));
    const e = live * live * (3 - 2 * live);
    current.angle = HEAD_REST + headAngleAt(plan, tau) * e;
    current.breath = breathAt(tau) * e;
    // A wink never overlaps a blink: the winker waits for a clear moment, and a blink in progress holds it back.
    const w = running() ? winker.update(beta, plan.blinks, level !== "off" && live > 0.99) : winker.state;
    const k = w.amount * e;
    const blinkOpen = 1 - (1 - eyeOpenAt(plan, beta)) * e;
    current.open = k > 0 ? 1 : blinkOpen;
    current.wink = k;
    current.winkSide = k > 0 ? w.side : current.winkSide;
    current.openL = k > 0 && w.side === -1 ? 1 - k : current.open;
    current.openR = k > 0 && w.side === 1 ? 1 - k : current.open;
    current.roll = k > 0 ? -w.side * WINK_TILT * k : 0;
  }
  /** Push the pose to the GPU and the CPU copies; true when it changed. */
  function applyPose(): boolean {
    const key = `${current.angle}|${current.breath}|${current.roll}|${current.open}|${current.openL}|${current.openR}|${current.wink}`;
    if (key === poseKey) return false;
    const moved = poseKey.split("|").slice(0, 3).join("|") !== `${current.angle}|${current.breath}|${current.roll}`;
    poseKey = key;
    pose.uHeadAngle.value = current.angle;
    flowU.uTime.value = tau;
    flowU.uFlow.value = level === "off" ? 0 : level === "calm" ? 0.5 : 1;
    pose.uBreath.value = BREATH_AMP * current.breath;
    pose.uRoll.value = current.roll;
    eyeMaterial.uniforms.uOpen.value.set(current.openL, current.openR);
    if (current.wink > 0) {
      const c = eyeMaterial.uniforms.uEyeC.value[current.winkSide === 1 ? 1 : 0] as THREE.Vector3;
      flowU.uWink.value.set(c.x, c.y, c.z, WINK_SQUEEZE * current.wink);
    } else flowU.uWink.value.w = 0;
    head.matrix
      .makeTranslation(pivot.x, 0, pivot.z)
      .multiply(new THREE.Matrix4().makeRotationY(current.angle))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, 0, -pivot.z))
      .multiply(new THREE.Matrix4().makeTranslation(0, pose.uNeckY.value, 0))
      .multiply(new THREE.Matrix4().makeRotationZ(current.roll))
      .multiply(new THREE.Matrix4().makeTranslation(0, -pose.uNeckY.value, 0));
    head.matrixWorldNeedsUpdate = true;
    if (moved) {
      poseNotes();
      viewKey = "";
      if (marks.object.visible) marks.move(posedLayout());
      rebuildDue = true;
    }
    dirty = true;
    return true;
  }
  const scratch = [0, 0, 0];
  function poseNotes(): void {
    const P = layout.positions;
    const N = layout.normals;
    const c = Math.cos(current.angle);
    const s = Math.sin(current.angle);
    for (let i = 0; i < graph.nodes.length; i++) {
      const w = layout.head[i];
      posePoint(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], w, current.angle, current.breath, scratch, current.roll);
      posed[i * 3] = scratch[0];
      posed[i * 3 + 1] = scratch[1];
      posed[i * 3 + 2] = scratch[2];
      const nx = N[i * 3], nz = N[i * 3 + 2];
      posedNormals[i * 3] = w ? c * nx + s * nz : nx;
      posedNormals[i * 3 + 1] = N[i * 3 + 1];
      posedNormals[i * 3 + 2] = w ? -s * nx + c * nz : nz;
    }
  }
  /** The hover highlight and search paths follow the pose, at most every REBUILD_MS. */
  function followPose(now: number, force = false): void {
    if (!rebuildDue || (!force && now - rebuildAt < REBUILD_MS)) return;
    rebuildDue = false;
    rebuildAt = now;
    if (highlight) rebuildHighlight(shownHover, shownSelected);
    if (paths.active) paintPaths(false);
  }
  /* ------------------------------------------------------------ hover wink */

  // Pointer over the bird itself (not a note): its projected hull, with a ~250 ms latch.
  // Each entry winks once. The renderer owns its canvas, so it listens there itself.
  const winkLatch = createFanLatch(250);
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
  function owlHull(): [number, number][] {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}`;
    if (key === hullAt) return hull;
    hullAt = key;
    const v = new THREE.Vector3();
    hull = convexHull(
      frame.map((p): [number, number] => {
        v.set(p[0], p[1], p[2]).applyMatrix4(model.matrixWorld).project(camera);
        return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
      }),
    );
    return hull;
  }
  function stepHover(now: number): void {
    if (over === null && !winkLatch.open) return;
    const was = winkLatch.open;
    const inside = over !== null && insideHull(owlHull(), over.x, over.y);
    const isOpen = winkLatch.update(inside, now);
    if (isOpen && !was && running() && live > 0.5) winker.request(beta);
  }

  /** Advance the clocks by dt ms; true while anything is still moving. */
  function step(dt: number): boolean {
    const run = running();
    rate = approach(rate, level === "calm" ? 0.5 : 1, dt, RATE_MS);
    pace = approach(pace, held() ? 0 : 1, dt, held() ? HOLD_MS : UNHOLD_MS);
    const liveBefore = live;
    live = run ? approach(live, 1, dt, REST_MS) : approach(live, 0, dt, REST_MS);
    const s = Math.min(dt, 100) / 1000;
    if (run) {
      tau += s * rate * pace;
      beta += s * rate;
    } else if (live === 0) {
      // At rest: the clocks start again from zero (where everything is at rest too).
      tau = 0;
      beta = 0;
    }
    computePose();
    const changed = applyPose();
    return changed || live !== liveBefore;
  }

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the model's own space, metres (y from the floor)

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
    // The rest of the owl steps back a little while a note is read.
    const quiet = hoverIndex === undefined ? 1 : 0.65;
    featherMaterial.uniforms.uFade.value = quiet;
    borderMaterial.uniforms.uFade.value = quiet;
    eyeMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.8;
    contourMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.8;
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
    marks.paint((i) => {
      const on = onScreen(i);
      return {
        hot: visible(i) && (i === shownHover || i === shownSelected) && on,
        dim: !on ? 0 : !visible(i) ? 0.1 : (flags.getX(i) === 3 ? 0.45 : 1) * weight(i) * (paths.active ? 0.45 : 1),
      };
    });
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
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      const [r, g, b] = linear([a, a, a]);
      for (const other of others) {
        segment(layout as unknown as BrainLayout, from, other, (p, q) => {
          positions.push(...p, ...q);
          colorList.push(r, g, b, r, g, b);
        });
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, 0.8, undefined);
    if (!positions.length) return;
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    geometry.setColors(colorList);
    highlight = new LineSegments2(geometry, highlightMaterial);
    highlight.renderOrder = -5;
    highlight.frustumCulled = false;
    model.add(highlight);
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

  /** The region borders: faint, the hovered region's brighter. */
  function paintBorders(region: number): void {
    [headBorders, bodyBorders].forEach((object, h) => {
      const alpha = object.geometry.getAttribute("aAlpha") as THREE.BufferAttribute | undefined;
      if (!alpha) return;
      const array = alpha.array as Float32Array;
      array.fill(BORDER_ALPHA);
      const range = region >= 0 ? borderRanges[h][region] : region === -1 ? coreRanges[h] : undefined;
      if (range) for (let v = range.start; v < range.start + range.count; v++) array[v] = BORDER_ALPHA * 6;
      alpha.needsUpdate = true;
    });
  }

  function paintEmphasis(): void {
    const region = hoveredRegion === null ? -1 : layout.regions.findIndex((r) => r.folder === hoveredRegion);
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : hoveredRegion === "" ? -1 : NONE;
    const now = performance.now();
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    fade = { from: hoverMix(now), to: value === NONE ? 0 : 1, start: now };
    paintBorders(value === NONE ? -2 : value);
    dirty = true;
  }

  function paintPaths(stars_ = true): void {
    const onPath = stars.geometry.getAttribute("aPath") as THREE.BufferAttribute | undefined;
    const resolved = pathIds.map((path) => path.map((id) => index.get(id)).filter((i): i is number => i !== undefined));
    if (onPath && stars_) {
      (onPath.array as Float32Array).fill(0);
      for (const path of resolved) for (const i of path) onPath.array[i] = Math.max(1, onPath.array[i]);
      for (const path of resolved) if (path.length) onPath.array[path[path.length - 1]] = 2;
      onPath.needsUpdate = true;
    }
    paths.set(posedLayout() as unknown as BrainLayout, resolved.filter((path) => path.length > 0));
    noteMaterial.uniforms.uSearch.value = paths.active ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  function setData(next: GraphData): void {
    if (disposed) return;
    const t = performance.now();
    graph = next;
    layout = computeOwlLayout(graph, design.seed);
    const tLayout = performance.now();
    const folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }

    const n = graph.nodes.length;
    posed = Float32Array.from(layout.positions);
    posedNormals = Float32Array.from(layout.normals);
    poseNotes();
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
    attribute("aHead", Float32Array.from(layout.head), 1);
    stars.geometry.dispose();
    stars.geometry = starGeometry;
    noteMaterial.uniforms.uDensity.value = Math.min(1, Math.max(0.55, Math.sqrt(400 / Math.max(1, n))));
    facingFlag = new Uint8Array(n);
    occlusion = new Uint8Array(n);
    screen = new Float32Array(n * 3);

    linkData = buildOwlLinks(layout, folders);
    const tLinks = performance.now();
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(linkData.position, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    linkGeometry.setAttribute("aNormal", new THREE.BufferAttribute(linkData.normal, 3));
    linkGeometry.setAttribute("aHead", new THREE.BufferAttribute(linkData.head, 1));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    // Region borders, per solid, grouped by region so a hovered region's own lines are one range.
    const borders = regionBorders(layout);
    borderRanges = [[], []];
    coreRanges = [{ start: 0, count: 0 }, { start: 0, count: 0 }];
    [headBorders, bodyBorders].forEach((object, h) => {
      const mine: number[] = [];
      for (let s = 0; s < borders.region.length; s++) if (borders.head[s] === (h === 0 ? 1 : 0)) mine.push(s);
      mine.sort((a, b) => borders.region[a] - borders.region[b]);
      const pos = new Float32Array(mine.length * 6);
      const ranges = layout.regions.map(() => ({ start: 0, count: 0 }));
      const core = { start: 0, count: 0 };
      mine.forEach((s, k) => {
        for (let c = 0; c < 6; c += 3) {
          pos[k * 6 + c] = borders.pos[s * 6 + c] * M;
          pos[k * 6 + c + 1] = (borders.pos[s * 6 + c + 1] - CENTER_Y) * M;
          pos[k * 6 + c + 2] = borders.pos[s * 6 + c + 2] * M;
        }
        const r = borders.region[s];
        const range = r === -1 ? core : ranges[r];
        if (range) {
          if (range.count === 0) range.start = k * 2;
          range.count += 2;
        }
      });
      borderRanges[h] = ranges;
      coreRanges[h] = core;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("aAlpha", new THREE.BufferAttribute(new Float32Array(mine.length * 2).fill(BORDER_ALPHA), 1));
      object.geometry.dispose();
      object.geometry = g;
    });
    const tBorders = performance.now();

    marks.set(index, posedLayout(), new Map());
    camera.far = 15 * layout.radius;
    camera.updateProjectionMatrix();
    viewKey = "";
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
    layoutMs = performance.now() - t;
    layoutParts = { layout: tLayout - t, links: tLinks - tLayout, borders: tBorders - tLinks };
  }

  /* ------------------------------------------------------------ projection */

  function locateEye(): void {
    eye.copy(camera.position);
    model.worldToLocal(eye);
    eye.set(eye.x / M, eye.y / M + CENTER_Y, eye.z / M);
  }

  /** The owl's field as posed now (metres): the rest, and the head turned. Breathing is ignored (under a millimetre). */
  const posedField = (x: number, y: number, z: number): number => {
    const b = bodyField(x, y, z);
    if (y < 0.285) return b;
    const [hx, hz] = turnXZ(x, z, -current.angle);
    return Math.min(b, headField(hx, y, hz));
  };

  /** Is nothing of the owl between the eye and note i? Needs a fresh eye. */
  function clearSight(i: number): boolean {
    const px = posed[i * 3] / M;
    const py = posed[i * 3 + 1] / M + CENTER_Y;
    const pz = posed[i * 3 + 2] / M;
    const dx = eye.x - px;
    const dy = eye.y - py;
    const dz = eye.z - pz;
    const len = Math.hypot(dx, dy, dz) || 1;
    let s = 0.006;
    for (let guard = 0; guard < 160 && s < len; guard++) {
      const t = s / len;
      const f = posedField(px + dx * t, py + dy * t, pz + dz * t);
      if (f < -0.001) return false;
      if (f > 0.15) break;
      s += Math.max(0.0025, f * 0.9);
    }
    return true;
  }

  let facingFlag = new Uint8Array(0); // in front, on the canvas, its surface facing the eye
  let occlusion = new Uint8Array(0); // 0 unknown, 1 clear, 2 hidden (per view)
  let screen = new Float32Array(0);
  let viewKey = "";

  /** Is note i on screen: facing, and (tested lazily) not hidden behind the owl? */
  function onScreen(i: number): boolean {
    if (!facingFlag[i]) return false;
    if (occlusion[i] === 0) occlusion[i] = clearSight(i) ? 1 : 2;
    return occlusion[i] === 1;
  }

  /** Every note's screen point and facing, once per camera, turn, pose and size. */
  function refreshView(): void {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}|${poseKey}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    occlusion.fill(0);
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(posed, i * 3).applyMatrix4(model.matrixWorld);
      const depth = vector.distanceTo(camera.position);
      vector.applyMatrix4(camera.matrixWorldInverse);
      const inFront = vector.z < -camera.near;
      vector.applyMatrix4(camera.projectionMatrix);
      const x = ((vector.x + 1) / 2) * width;
      const y = ((1 - vector.y) / 2) * height;
      screen[i * 3] = x;
      screen[i * 3 + 1] = y;
      screen[i * 3 + 2] = depth;
      const px = posed[i * 3] / M, py = posed[i * 3 + 1] / M + CENTER_Y, pz = posed[i * 3 + 2] / M;
      const dx = eye.x - px, dy = eye.y - py, dz = eye.z - pz;
      const len = Math.hypot(dx, dy, dz) || 1;
      const facing = (posedNormals[i * 3] * dx + posedNormals[i * 3 + 1] * dy + posedNormals[i * 3 + 2] * dz) / len > FACING;
      const on = inFront && x >= 0 && x <= width && y >= 0 && y <= height && facing;
      facingFlag[i] = on ? 1 : 0;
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
    const found: { i: number; score: number }[] = [];
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const item of grid.get(`${gx},${gy}`) ?? []) {
          if (!visible(item.i)) continue;
          const d = Math.hypot(item.x - x, item.y - y);
          if (d > item.reach) continue;
          found.push({ i: item.i, score: d + item.depth * 1e-5 });
        }
      }
    }
    found.sort((a, b) => a.score - b.score);
    for (const f of found) if (onScreen(f.i)) return graph.nodes[f.i].id;
    return null;
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const inverse = new THREE.Matrix4();

  /** Where a canvas point's ray first meets the owl: the point in the rest pose (metres) and whether it is on the head. */
  function owlHit(x: number, y: number): { p: number[]; head: boolean } | null {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(model.matrixWorld).invert();
    raycaster.ray.applyMatrix4(inverse);
    const o = [raycaster.ray.origin.x / M, raycaster.ray.origin.y / M + CENTER_Y, raycaster.ray.origin.z / M];
    const d = [raycaster.ray.direction.x, raycaster.ray.direction.y, raycaster.ray.direction.z];
    let t0 = 0;
    let t1 = Infinity;
    for (let k = 0; k < 3; k++) {
      const lo = GRID_BOX.min[k] - 0.08;
      const hi = GRID_BOX.max[k] + 0.08;
      if (Math.abs(d[k]) < 1e-12) {
        if (o[k] < lo || o[k] > hi) return null;
        continue;
      }
      const a = (lo - o[k]) / d[k];
      const b = (hi - o[k]) / d[k];
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 > t1) return null;
    let t = t0;
    for (let guard = 0; guard < 200 && t <= t1; guard++) {
      const px = o[0] + d[0] * t, py = o[1] + d[1] * t, pz = o[2] + d[2] * t;
      const fb = bodySdf(px, py, pz);
      const [hx, hz] = turnXZ(px, pz, -current.angle);
      const fh = headSdf(hx, py, hz);
      const f = Math.min(fb, fh);
      if (f < 0.0003) return fh < fb ? { p: [hx, py, hz], head: true } : { p: [px, py, pz], head: false };
      t += Math.max(f * 0.95, 0.0002);
    }
    return null;
  }

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    const found = owlHit(x, y);
    if (!found) return null;
    const r = regionAt(layout, found.head, found.p[0], found.p[1], found.p[2]);
    if (r === null) return null;
    if (r === -1) return layout.core > 0 ? "" : null;
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: Vec3, onHead: boolean): Vec3 => {
    model.updateMatrixWorld();
    posePoint(p[0], p[1], p[2], onHead ? 1 : 0, current.angle, 0, scratch);
    vector.fromArray(scratch).applyMatrix4(model.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  function axes(back: THREE.Vector3): { right: THREE.Vector3; up: THREE.Vector3 } {
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    return { right, up: back.clone().cross(right) };
  }

  // The opening view: a front three-quarter from shoulder height; the owl fills about 84% of the view's
  // height. The target stays on the turntable's axis, so the owl turns in place.
  function defaultView(): CameraView {
    const az = AZIMUTH;
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const eyeY = (EYE_Y - CENTER_Y) * M;
    let d = 6 * OWL_RADIUS;
    let ty = 0;
    let back = new THREE.Vector3();
    const turned = new THREE.Vector3();
    for (let pass = 0; pass < 8; pass++) {
      const sinT = Math.max(-0.5, Math.min(0.5, (eyeY - ty) / d));
      const cosT = Math.sqrt(1 - sinT * sinT);
      back = new THREE.Vector3(Math.sin(az) * cosT, sinT, Math.cos(az) * cosT);
      const { right, up } = axes(back);
      let u0 = Infinity;
      let u1 = -Infinity;
      let reach = 0;
      for (let k = 0; k < TURN_SAMPLES; k++) {
        const s = (k / TURN_SAMPLES) * 2 * Math.PI;
        const c = Math.cos(s);
        const n = Math.sin(s);
        for (const p of frame) {
          turned.set(p[0] * c + p[2] * n, p[1] - ty, -p[0] * n + p[2] * c);
          const depth = d - turned.dot(back);
          const sx = turned.dot(right) / depth;
          const sy = turned.dot(up) / depth;
          reach = Math.max(reach, Math.abs(sx));
          if (k === 0) {
            u0 = Math.min(u0, sy);
            u1 = Math.max(u1, sy);
          }
        }
      }
      const scale = Math.max((u1 - u0) / (2 * FILL * tanV), reach / (REACH * tanH));
      ty += (((u0 + u1) / 2) * d) / Math.max(1e-6, up.y);
      d *= scale;
    }
    const target = new THREE.Vector3(0, ty, 0);
    d = Math.min(d, 4.9 * OWL_RADIUS);
    const position = target.clone().addScaledVector(back, d);
    return { position: [position.x, position.y, position.z], target: [target.x, target.y, target.z] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS;
    model.updateMatrixWorld();
    const points = found.map((i) => new THREE.Vector3().fromArray(posed, i * 3).applyMatrix4(model.matrixWorld));
    const centre = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    normal.set(0, 0, 0);
    for (const i of found) normal.add(vector.fromArray(posedNormals, i * 3));
    normal.applyQuaternion(model.quaternion);
    normal.y = 0;
    if (normal.lengthSq() < 1e-6) normal.set(centre.x, 0, centre.z);
    if (normal.lengthSq() < 1e-6) normal.set(Math.sin(AZIMUTH), 0, Math.cos(AZIMUTH));
    normal.normalize();
    const lift = (12 * Math.PI) / 180;
    const back = normal.clone().multiplyScalar(Math.cos(lift)).add(new THREE.Vector3(0, Math.sin(lift), 0)).normalize();
    const { right, up } = axes(back);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.72;
    const tanH = tanV * (width / height);
    let dist = 0.35 * OWL_RADIUS;
    for (const point of points) {
      const p = point.sub(centre);
      dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    }
    dist = Math.min(Math.max(dist, 0.9 * OWL_RADIUS), 5 * OWL_RADIUS);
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
    followPose(now, true);
    if (paths.active) paths.update(now / 1000);
    if (turning || rebuildDue) paintMarks();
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
    camera.fov = (2 * Math.atan(Math.max(Math.tan((LENS / 2) * (Math.PI / 180)), 0.12 / camera.aspect)) * 180) / Math.PI;
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(120, w * 0.07)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    highlightMaterial.resolution.set(w, h);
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
    const s = Math.min(dt, 100) / 1000;
    if (turning) setAngle(angle + (direction * 2 * Math.PI * s) / (level === "calm" ? TURN_CALM : TURN_FULL));
    stepHover(now);
    const alive = step(dt);
    let moving = false;
    const feedback = paths.active || time - fade.start < HOVER_MS + 50;
    if (level !== "off") moving = feedback || ((turning || alive) && (level === "full" || now - drawn >= CALM_MS));
    else moving = alive;
    if (dirty || moving) draw();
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
  setData(graph);

  const api: GraphRenderer & {
    __advance(ms: number): void;
    __setSpin(radians: number): void;
    __spin(): number;
    __setLive(tauSeconds: number, betaSeconds?: number): void;
    __live(): { tau: number; beta: number; angle: number; breath: number; open: number; openL: number; openR: number; roll: number; pace: number; live: number; rate: number };
    __schedule(until: number): ReturnType<ReturnType<typeof makeSchedule>["at"]>;
    __wink(t: number, side?: -1 | 1): void;
    __hull(): [number, number][];
    __show(layers: { notes?: boolean; links?: boolean; feathers?: boolean; solids?: boolean; contour?: boolean; borders?: boolean; eyes?: boolean }): void;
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
      marks.set(index, posedLayout(), new Map());
      paintStars();
    },
    /** Debug only: turn the owl and run the live effect for ms (whatever its state), and draw once. */
    __advance(ms) {
      const seconds = level === "calm" ? TURN_CALM : TURN_FULL;
      setAngle(angle + (direction * 2 * Math.PI * ms) / 1000 / seconds);
      for (let left = ms; left > 0; left -= 16) step(Math.min(16, left));
      draw();
    },
    __setSpin(radians) {
      setAngle(radians);
    },
    __spin: () => angle,
    /** Debug only: set the live clocks (seconds) at full strength and draw once. */
    __setLive(tauSeconds, betaSeconds) {
      tau = tauSeconds;
      beta = betaSeconds ?? tauSeconds;
      live = 1;
      computePose();
      applyPose();
      followPose(performance.now(), true);
      draw();
    },
    __live: () => ({ tau, beta, angle: current.angle, breath: current.breath, open: current.open, openL: current.openL, openR: current.openR, roll: current.roll, pace, live, rate }),
    __schedule: (until) => schedule.at(until),
    /** Debug only: hold a wink t seconds in (on a side), at full strength, and draw once. */
    __wink(t, side) {
      live = 1;
      winker.force(beta, t, side);
      computePose();
      applyPose();
      draw();
    },
    __hull: () => owlHull(),
    __show(layers) {
      stars.visible = layers.notes ?? true;
      links.visible = layers.links ?? true;
      headFeathers.visible = bodyFeathers.visible = layers.feathers ?? true;
      eyes.visible = layers.eyes ?? true;
      headDepth.visible = bodyDepth.visible = layers.solids ?? true;
      headContour.visible = bodyContour.visible = (layers.solids ?? true) && (layers.contour ?? true);
      headBorders.visible = bodyBorders.visible = layers.borders ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      ...Object.fromEntries(Object.entries(geo.ms).map(([k, v]) => [`geo_${k}`, v])),
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      ...layoutParts,
      solidTriangles: (geo.head.index.length + geo.body.index.length) / 3,
      featherSegments: (geo.headLines.pos.length + geo.bodyLines.pos.length) / 6,
      eyeSegments: geo.eyes.pos.length / 6,
      borderSegments: ((headBorders.geometry.getAttribute("position")?.count ?? 0) + (bodyBorders.geometry.getAttribute("position")?.count ?? 0)) / 2,
      linkVertices: links.geometry.getAttribute("position")?.count ?? 0,
      linksShown: linkData.shown,
      regions: layout.regions.length,
      eyeRadius: EYE_R,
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
      const point: ScreenPoint = { x: screen[i * 3], y: screen[i * 3 + 1], depth: screen[i * 3 + 2], onScreen: onScreen(i) };
      return point;
    },
    regionAnchors: (): RegionAnchor[] =>
      layout.anchors.map((a) => {
        const region = layout.regions.find((r) => r.folder === a.folder && a.label !== "Core");
        return { ...a, position: spun(a.position, region?.head ?? false) };
      }),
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
      if (!hadClass) container.classList.remove("ng-owl");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [headDepth, bodyDepth, headFeathers, bodyFeathers, eyes, headBorders, bodyBorders, links, stars]) object.geometry.dispose();
      for (const material of [featherMaterial, borderMaterial, linkMaterial, eyeMaterial, depthMaterial, contourMaterial, noteMaterial, highlightMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
