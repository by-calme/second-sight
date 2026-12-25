// The Beryl renderer: the vault as a large emerald-cut gemstone, drawn in white hairlines on pure black. The table,
// the three steps of the crown and the four of the pavilion are facet edges (brightest); every facet is engraved with
// fine parallel lines (the faintest layer, lit by how it faces the light); inside the clear stone sit the back facets
// seen through the table, scaled refractions of them nested like a hall of mirrors, and the emerald's jardin of
// feathery inclusions. Folders are slices of the crown's facets (the unfiled core sits on the table), notes are dots
// on the facets. Pointing at the stone makes it shine: a light sweep runs diagonally across the facets, then a few
// hairline stars flash on facet corners; it repeats gently while the pointer stays, and fades when it leaves.
// Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on demand. No colour,
// glow, bloom, haze or fill: light is drawn as lines.
//
// A black, depth-only copy of the stone hides the far side. Everything that moves (the sweep, the stars, the slow
// shimmer along the engraving) is done in shaders from a handful of uniforms; no buffer is rebuilt per frame.
//
// Motion is frame-rate independent: the turn runs on a speed eased by a critically damped spring. Hovering a note (or
// dragging) eases it to a hold; Calm runs at half the speed; Off is still, with no redraw loop, and a hover jumps to
// its end state (the stone lit, one sparkle).
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { BrainLayout } from "./brain";
import { createBrainPaths, type SegmentFn } from "./brain-paths";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint } from "./contract";
import {
  BERYL_R,
  buildBerylLinks,
  buildEdges,
  buildBackHatch,
  buildHall,
  buildHatch,
  buildJardin,
  computeBerylLayout,
  CORNERS,
  CROWN_FACETS,
  CROWN_ROWS,
  crownRing,
  eachBerylSegment,
  GIRDLE_BOTTOM,
  GIRDLE_TOP,
  MID_Y,
  MOTION,
  PAVILION_ROWS,
  pavilionRing,
  regionOfFacet,
  ringPoints,
  solidTriangles,
  springStep,
  tiltAt,
  type BerylLayout,
  type LineSet,
} from "./emerald";
import { createShine, SHINE } from "./emerald-shine";
import { emeraldDepthFragment, emeraldLineFragment, emeraldLineVertex, emeraldNoteFragment, emeraldNoteVertex, emeraldSolidVertex, emeraldStarVertex } from "./emerald-shaders";
import { convexHull, createFanLatch, insideHull } from "./hover-hull";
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
const ELEVATION = (27 * Math.PI) / 180; // the opening view looks down this far (the stone's own tilt adds to it)
const FILL = 1.1; // of the view's half height, for the stone's bounding sphere
const LENS = 26; // degrees: the vertical field of view
const FACING = 0.1; // notes are pickable and on screen when the facet faces the eye this much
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
/** How much light the sweep adds to each layer: the faint ones gain most, so the band reads as a pass of light. */
const BOOST = { edges: 0.5, hatch: 0.7, hall: 0.6, jardin: 0.55, links: 0.3 };
const STAR_REACH = 38; // CSS px: the full spread of a sparkle star

const segment: SegmentFn = (layout, a, b, emit, segments) => eachBerylSegment(layout as unknown as BerylLayout, a, b, emit, segments);

export const createEmeraldRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-emerald");
  container.classList.add("ng-emerald");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The stone leans toward the viewer (tilt) and turns about its own axis (spin); its middle is the origin.
  const tilt = new THREE.Group();
  scene.add(tilt);
  const spin = new THREE.Group();
  tilt.add(spin);
  const stone = new THREE.Group();
  stone.position.y = -MID_Y;
  spin.add(stone);

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  const sweep = { value: new THREE.Vector3(-SHINE.span, SHINE.width, 0) };
  const clock = { value: 0 };
  const lineBlend = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (boost: number, depthTest: boolean, flow: number): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: emeraldLineVertex,
      fragmentShader: emeraldLineFragment,
      uniforms: { uSweep: sweep, uBoost: { value: boost }, uFade: { value: 1 }, uClock: clock, uFlow: { value: flow } },
      depthTest,
      ...lineBlend,
    });
  const edgeMaterial = lineMaterial(BOOST.edges, true, 0);
  const hatchMaterial = lineMaterial(BOOST.hatch, true, 1);
  const hallMaterial = lineMaterial(BOOST.hall, false, 0.6);
  const jardinMaterial = lineMaterial(BOOST.jardin, false, 0.8);
  const linkMaterial = lineMaterial(BOOST.links, true, 0);
  const highlightMaterial = lineMaterial(BOOST.links, true, 0);
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: emeraldSolidVertex,
    fragmentShader: emeraldDepthFragment,
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 3,
    polygonOffsetUnits: 3,
  });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: emeraldNoteVertex,
    fragmentShader: emeraldNoteFragment,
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
  const starUniforms = {
    uAt: { value: Array.from({ length: SHINE.slots }, () => new THREE.Vector3()) },
    uStar: { value: Array.from({ length: SHINE.slots }, () => new THREE.Vector4(-1, 4, 0, 0)) },
    uViewport: { value: new THREE.Vector2(1, 1) },
    uReach: { value: STAR_REACH },
    uStrength: { value: 0 },
  };
  const starMaterial = new THREE.ShaderMaterial({
    vertexShader: emeraldStarVertex,
    fragmentShader: emeraldLineFragment,
    uniforms: starUniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const paths = createBrainPaths(view.uDpr, segment);
  paths.setStill(level === "off");
  // Search paths and routes are hidden behind the stone like everything else on its surface.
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
  const solid = new THREE.Mesh(timed("solid", () => new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(solidTriangles(), 3))), depthMaterial);
  const edges = new THREE.LineSegments(timed("edges", () => lineGeometry(buildEdges())), edgeMaterial);
  const hatch = new THREE.LineSegments(timed("hatch", () => lineGeometry(buildHatch())), hatchMaterial);
  const hall = new THREE.LineSegments(
    timed("hall", () => {
      const a = buildHall();
      const b = buildBackHatch();
      return lineGeometry({ pos: [...a.pos, ...b.pos], alpha: [...a.alpha, ...b.alpha] });
    }),
    hallMaterial,
  );
  const jardin = new THREE.LineSegments(new THREE.BufferGeometry(), jardinMaterial);
  jardin.geometry = timed("jardin", () => lineGeometry(buildJardin(design.seed)));
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  const sparkGeometry = new THREE.BufferGeometry();
  {
    const spokes: number[] = [];
    const tips: number[] = [];
    for (let slot = 0; slot < SHINE.slots; slot++) {
      for (let s = 0; s < 6; s++) {
        spokes.push(slot, s, slot, s);
        tips.push(0, 1);
      }
    }
    sparkGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(spokes.length / 2 * 3), 3));
    sparkGeometry.setAttribute("aSpoke", new THREE.BufferAttribute(Float32Array.from(spokes), 2));
    sparkGeometry.setAttribute("aTip", new THREE.BufferAttribute(Float32Array.from(tips), 1));
  }
  const sparks = new THREE.LineSegments(sparkGeometry, starMaterial);
  let highlight: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [solid, -11],
    [edges, -9],
    [hatch, -8],
    [hall, -7],
    [jardin, -7],
    [links, -6],
    [sparks, -1],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  stone.add(solid, hatch, hall, jardin, edges, links, stars, sparks, paths.group, marks.object);

  // Every corner of every ring: the stone's outline on screen is their convex hull.
  const outline: number[][] = [];
  for (let k = 0; k <= CROWN_ROWS; k++) outline.push(...ringPoints(crownRing(k)));
  outline.push(...ringPoints(GIRDLE_TOP), ...ringPoints(GIRDLE_BOTTOM));
  for (let j = 1; j <= PAVILION_ROWS; j++) outline.push(...ringPoints(pavilionRing(j)));

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: BerylLayout = computeBerylLayout(graph, design.seed);
  let linkData: ReturnType<typeof buildBerylLinks> = buildBerylLinks(layout, []);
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

  // The first view: the stone turned a little, a little differently for each vault.
  let angle = (90 + design.azimuth * 50) * (Math.PI / 180);
  let activity = -Infinity;
  let dragging = false;
  let turning = false;
  // Eased speeds (value, rate): the turn's pace, and the live pace (the nod, the shimmer).
  const live = { turn: 0, turnRate: 0, pace: 0, paceRate: 0, clock: 0 };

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

  /* ----------------------------------------------------------------- shine */

  const shine = createShine(design.seed);
  const latch = createFanLatch(LATCH_MS);
  let over: { x: number; y: number } | null = null;
  let forced = false; // debug: the pointer is held on the stone
  let shineWas = false;
  // Which corner each sparkle slot flashes on, kept for as long as the sparkle's id does not change.
  const slotId = new Int32Array(SHINE.slots);
  const slotCorner = new Int32Array(SHINE.slots).fill(-1);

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
  function stoneHull(): [number, number][] {
    camera.updateMatrixWorld();
    stone.updateMatrixWorld(true);
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${stone.matrixWorld.elements.join()}`;
    if (key === hullAt) return hull;
    hullAt = key;
    const v = new THREE.Vector3();
    hull = convexHull(
      outline.map((p): [number, number] => {
        v.set(p[0], p[1], p[2]).applyMatrix4(stone.matrixWorld).project(camera);
        return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
      }),
    );
    return hull;
  }

  /** The pointer over the stone itself (not a note), through the latch: true while the shine's hover is open. */
  function stepHover(now: number): boolean {
    if (forced) return true;
    if (over === null && !latch.open) return false;
    const inside = over !== null && hovered === null && insideHull(stoneHull(), over.x, over.y);
    return latch.update(inside, now);
  }

  const shineBusy = (): boolean => shine.state.hover > 0 || shine.state.sweep >= 0 || shine.state.sparks.some((s) => s.t >= 0);

  const tmpV = new THREE.Vector3();
  const tmpN = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  /** Which corners are in view right now (facing the camera, on screen)? */
  function visibleCorners(): number[] {
    camera.updateMatrixWorld();
    stone.updateMatrixWorld(true);
    normalMat.getNormalMatrix(stone.matrixWorld);
    const out: number[] = [];
    CORNERS.forEach((c, k) => {
      tmpV.set(c.p[0], c.p[1], c.p[2]).applyMatrix4(stone.matrixWorld);
      tmpN.set(c.n[0], c.n[1], c.n[2]).applyMatrix3(normalMat).normalize();
      const face = tmpN.dot(camera.position.clone().sub(tmpV).normalize());
      const p = tmpV.clone().project(camera);
      const x = ((p.x + 1) / 2) * width;
      const y = ((1 - p.y) / 2) * height;
      if (face > 0.3 && x > 20 && x < width - 20 && y > 20 && y < height - 20) out.push(k);
    });
    return out;
  }

  /** Put the shine's state into the uniforms: the sweep, and each sparkle on its corner. */
  function applyShine(): void {
    const s = shine.state;
    sweep.value.set(s.position, SHINE.width, s.strength);
    let any = 0;
    normalMat.getNormalMatrix(stone.matrixWorld);
    for (let k = 0; k < SHINE.slots; k++) {
      const sp = s.sparks[k];
      const at = starUniforms.uAt.value[k];
      const st = starUniforms.uStar.value[k];
      if (sp.t < 0) {
        st.set(-1, 4, 0, 0);
        slotCorner[k] = -1;
        continue;
      }
      if (slotId[k] !== sp.id || slotCorner[k] < 0) {
        const seen = visibleCorners();
        // Different slots take different corners, if there are enough.
        const taken = new Set<number>();
        for (let j = 0; j < SHINE.slots; j++) if (j !== k && slotCorner[j] >= 0) taken.add(slotCorner[j]);
        const free = seen.filter((c) => !taken.has(c));
        const pool = free.length ? free : seen;
        slotId[k] = sp.id;
        slotCorner[k] = pool.length ? pool[Math.min(pool.length - 1, Math.floor(sp.pick * pool.length))] : -1;
      }
      const c = slotCorner[k] < 0 ? null : CORNERS[slotCorner[k]];
      if (!c) {
        st.set(-1, 4, 0, 0);
        continue;
      }
      at.set(c.p[0], c.p[1], c.p[2]);
      tmpV.copy(at).applyMatrix4(stone.matrixWorld);
      tmpN.set(c.n[0], c.n[1], c.n[2]).applyMatrix3(normalMat).normalize();
      const face = tmpN.dot(camera.position.clone().sub(tmpV).normalize());
      const f = Math.min(1, Math.max(0, (face - 0.1) / 0.3));
      st.set(sp.t, sp.kind, sp.rot, f);
      any++;
    }
    starUniforms.uStrength.value = s.hover;
    sparks.visible = any > 0;
  }

  let shineForce = false; // the level changed: take the new level's end state at the next step
  /** Advance the shine by dt ms of motion time. */
  function stepShine(dt: number, now: number): void {
    const open = stepHover(now);
    if (!open && !shineWas && !shineBusy() && !shineForce) return;
    shineForce = false;
    const sig = (): number => shine.state.hover * 7 + shine.state.sweep * 13 + shine.state.sparks.reduce((a, k, i) => a + (k.t + 2) * (i + 3), 0) + (shineWas ? 1 : 0);
    const before = sig();
    shine.step(dt * rate(), open, running());
    // Off: a hover is a still frame, so a redraw only when it changes; the loop does not run.
    if (open !== shineWas || sig() !== before) dirty = true;
    shineWas = open;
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
    place();
  }

  function place(): void {
    spin.rotation.y = angle;
    tilt.rotation.x = tiltAt(live.clock);
    tilt.rotation.z = 0.045;
    tilt.updateMatrixWorld(true);
    clock.value = live.clock % 1000;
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
  const eye = new THREE.Vector3(); // the camera in the stone's own frame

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
    // The rest of the stone steps back a little while a note is read.
    const quiet = hoverIndex === undefined ? 1 : 0.7;
    hatchMaterial.uniforms.uFade.value = quiet;
    hallMaterial.uniforms.uFade.value = quiet;
    jardinMaterial.uniforms.uFade.value = quiet;
    edgeMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.85;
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
      for (let v = range.start; v < range.start + range.count; v++) linkData.alpha[v] = value;
    });
    alpha.needsUpdate = true;
  }

  function dropHighlight(): void {
    if (!highlight) return;
    stone.remove(highlight);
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
        eachBerylSegment(layout, from, other, (p, q) => {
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
    stone.add(highlight);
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
    layout = computeBerylLayout(graph, design.seed);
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

    linkData = buildBerylLinks(layout, folders);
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
    stone.worldToLocal(eye);
  }

  /** Can the camera see note i? Its facet must face the eye (the crown is convex: nothing else can be in the way). */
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
    stone.updateMatrixWorld(true);
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${angle}|${tilt.rotation.x}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    locateEye();
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      vector.fromArray(layout.positions, i * 3).applyMatrix4(stone.matrixWorld);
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
  const hit = new THREE.Vector3();
  const triA = new THREE.Vector3();
  const triB = new THREE.Vector3();
  const triC = new THREE.Vector3();

  function pickRegion(x: number, y: number): string | null {
    if (graph.nodes.length === 0 || (filter && filter.size === 0)) return null;
    const star = pick(x, y);
    if (star !== null) {
      const i = index.get(star)!;
      return layout.isRoot[i] ? "" : graph.nodes[i].folder;
    }
    // Otherwise the facet under the pointer: where its ray first meets the crown.
    camera.updateMatrixWorld();
    stone.updateMatrixWorld(true);
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(stone.matrixWorld).invert();
    const ray = raycaster.ray.clone().applyMatrix4(inverse);
    let bestT = Infinity;
    let facet = -1;
    CROWN_FACETS.forEach((f, k) => {
      if (f.normal[0] * ray.direction.x + f.normal[1] * ray.direction.y + f.normal[2] * ray.direction.z >= 0) return;
      for (let j = 1; j + 1 < f.pts.length; j++) {
        triA.fromArray(f.pts[0]);
        triB.fromArray(f.pts[j]);
        triC.fromArray(f.pts[j + 1]);
        const h = ray.intersectTriangle(triA, triB, triC, false, hit);
        if (h) {
          const t = h.distanceTo(ray.origin);
          if (t < bestT) {
            bestT = t;
            facet = k;
          }
        }
      }
    });
    if (facet < 0) return null;
    const r = regionOfFacet(layout, facet);
    if (r === null) return null;
    if (r === -1) return "";
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: readonly number[]): [number, number, number] => {
    stone.updateMatrixWorld(true);
    vector.fromArray(p as number[]).applyMatrix4(stone.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the stone, its bounding sphere filling most of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const alpha = Math.atan(FILL * Math.min(tanV, tanH));
    const d = BERYL_R / Math.sin(alpha);
    return { position: [0, d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, 0, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    touch();
    activity += FRAME_HOLD_MS;
    stone.updateMatrixWorld(true);
    const points = found.map((i) => new THREE.Vector3().fromArray(layout.positions, i * 3).applyMatrix4(stone.matrixWorld));
    // Look at the notes from straight above them, a little raised; the stone stays centred.
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    if (centre.lengthSq() < 1e-6) centre.set(0, 0, 1);
    const back = centre.clone().normalize().add(new THREE.Vector3(0, 0.22, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 1.05 * BERYL_R;
    for (const p of points) dist = Math.max(dist, p.dot(back) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
    dist = Math.min(Math.max(dist, 0.9 * BERYL_R), 3.2 * BERYL_R);
    const pos = back.multiplyScalar(dist);
    return { position: [pos.x, pos.y, pos.z], target: [0, 0, 0] };
  }

  /* -------------------------------------------------------------- drawing */

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    stone.updateMatrixWorld(true);
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    starUniforms.uViewport.value.set(width, height);
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    applyShine();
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
    // On wide panes the stone sits right of centre, clear of the side panel.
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
    stepShine(dt, now);
    const feedback = level !== "off" && (paths.active || time - fade.start < HOVER_MS + 50 || shineBusy());
    // Full: every frame. Calm: at most 30 frames a second. Off: things come to rest, then drawing stops.
    const go = feedback || (busy && (level !== "calm" || now - drawn >= CALM_MS));
    if (dirty || go) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") turning = false;
    paths.setStill(level === "off");
    // The shine takes its end state for the new level at the next step.
    shineForce = true;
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
    __hover(open: boolean | null): void;
    __shine(sweep: number, spark: number, hover?: number): void;
    __shineState(): Record<string, unknown>;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; edges?: boolean; hatch?: boolean; hall?: boolean; jardin?: boolean }): void;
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
    /** Debug only: run the motion (and a held hover's shine) for ms as if nothing held it, then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      for (let k = 0; k < steps; k++) {
        step(ms / steps / 1000, performance.now() + RESUME_MS + 1e6);
        const open = stepHover(performance.now());
        shine.step((ms / steps) * rate(), open, running());
        shineWas = open;
      }
      draw();
    },
    __setSpin(radians) {
      setAngle(radians);
    },
    __spin: () => angle,
    __motion: () => ({
      angle,
      tilt: tilt.rotation.x,
      turn: live.turn,
      pace: live.pace,
      clock: live.clock,
      turning,
      moving: moving(performance.now()),
    }),
    /** Debug only: hold the pointer on the stone (true), off it (false), or hand control back to the real pointer (null). */
    __hover(open) {
      if (open === null) {
        forced = false;
        latch.force(false);
        shine.reset();
      } else {
        forced = open;
        latch.force(open);
        if (!open) shine.reset();
      }
      dirty = true;
    },
    /** Debug only: freeze the shine at sweep progress and spark life (0..1, or -1 for none). */
    __shine(sweepAt, sparkAt, hover = 1) {
      forced = false;
      shine.pose(sweepAt, sparkAt, hover);
      slotCorner.fill(-1);
      dirty = true;
      draw();
    },
    __shineState: () => ({ ...shine.state, open: latch.open, corners: Array.from(slotCorner), stars: starUniforms.uStar.value.map((v) => v.toArray()), shown: sparks.visible, at: Array.from(slotCorner).map((k) => { if (k < 0) return null; const v = new THREE.Vector3(...CORNERS[k].p).applyMatrix4(stone.matrixWorld).project(camera); return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height]; }) }),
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
      edges.visible = layers.edges ?? true;
      hatch.visible = layers.hatch ?? true;
      hall.visible = layers.hall ?? true;
      jardin.visible = layers.jardin ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      edgeVertices: edges.geometry.getAttribute("position").count,
      hatchVertices: hatch.geometry.getAttribute("position").count,
      hallVertices: hall.geometry.getAttribute("position").count,
      jardinVertices: jardin.geometry.getAttribute("position").count,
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
      canvas.removeEventListener("pointermove", onOver);
      canvas.removeEventListener("pointerleave", onOut);
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-emerald");
      dropHighlight();
      paths.dispose();
      marks.dispose();
      for (const object of [solid, edges, hatch, hall, jardin, links, stars, sparks]) object.geometry.dispose();
      for (const material of [edgeMaterial, hatchMaterial, hallMaterial, jardinMaterial, linkMaterial, highlightMaterial, depthMaterial, noteMaterial, starMaterial]) material.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
