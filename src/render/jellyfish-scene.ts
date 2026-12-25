// The Medusa renderer: the vault as a moon-jelly, drawn in white hairlines on pure black. The bell is clear glass
// (radial canals, rings, a bright rim, the four-leaf gonad loops inside); four frilly oral arms hang from the
// middle, and 36 long tentacles trail after it. Folders are sectors of the bell and the arms and tentacles below
// them; the best-linked notes sit on the bell, the rest along the arms and tentacles, and the unfiled core sits on
// the gonad leaves. Fills the same GraphRenderer contract as the other designs (see contract.ts) and draws on
// demand. No colour, glow, bloom, haze or fill.
//
// The motion is all in the vertex shader: one clock T drives the pulse (a quick eased contraction, a slow eased
// relaxation), the thrust that lifts the animal with every pulse and lets it sink between, and a travelling wave
// that runs down the arms and tentacles with a lag that grows along their length. The CPU runs the same functions
// for the notes, so pick() and project() follow everything that moves. Instead of a turntable the animal's yaw
// drifts a few degrees either way. Frame-rate independent: the speed is eased by a critically damped spring;
// Calm runs at half speed and half as often; Off eases to rest mid-relax, then drawing stops.
import * as THREE from "three";
import type { GraphData } from "../graph-data";
import type { CameraView, CreateRenderer, GraphRenderer, MotionLevel, RegionAnchor, ScreenPoint, Vec3 } from "./contract";
import { convexHull, createFanLatch, insideHull } from "./hover-hull";
import {
  armRec,
  bellPoint,
  buildArmMesh,
  buildArms,
  buildBell,
  buildHang,
  buildJellyLinks,
  buildSnow,
  computeJellyLayout,
  easeToward,
  elevation,
  hangPoint,
  JF,
  MOTION,
  notePoint,
  pulse,
  regionAtPhi,
  SNOW_BOX,
  SNOW_CENTRE,
  springStep,
  tentacleRec,
  yawAt,
  type JellyLayout,
  type LineSet,
} from "./jellyfish";
import {
  jellyDepthFragment,
  jellyLineFragment,
  jellyLineVertex,
  jellyLinkVertex,
  jellyNoteFragment,
  jellyNoteVertex,
  jellySnowFragment,
  jellySnowVertex,
  jellySolidVertex,
} from "./jellyfish-shaders";
import { createMarks } from "./marks";
import { vaultDesign } from "./seed";

const MAX_HIGHLIGHT = 300;
const HIT_PX = 8;
const CELL = 24;
const HOVER_MS = 160;
const CALM_MS = 30; // calm: ambient-only frames at most 30 a second
const NONE = -2; // no region hovered
const HOP2 = 0.55; // focus: strength two hops out
const ELEVATION = (8 * Math.PI) / 180; // the opening view looks down this far
const FILL = 0.88; // of the view's half height
const LENS = 26; // degrees: the vertical field of view
const HALF_HEIGHT = 172; // half the height the opening view frames: the bell with its thrust down past the arms, the tentacles trailing on
const HALF_WIDTH = 190; // and half the width it must hold
const FRAME_Y = -50; // the middle of that height
const WHITE: [number, number, number] = [1, 1, 1];
const GREY: [number, number, number] = [0.62, 0.62, 0.62];
const PATH_PERIOD = 2.2; // seconds for a pulse to run one search path
const GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

export const createJellyfishRenderer: CreateRenderer = ({ container, seedKey, reducedMotion, motion, transparent = false }) => {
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
  const hadClass = container.classList.contains("ng-jellyfish");
  container.classList.add("ng-jellyfish");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 20, 9000);
  // The animal; its yaw drifts. The marine snow stays in the scene, fixed in the water.
  const model = new THREE.Group();
  scene.add(model);
  const yawBase = design.azimuth * 0.6;

  const view = { uScale: { value: 1 }, uDpr: { value: dpr } };
  // Shared by every material that moves: the clock and the hover value.
  const shared = { uT: { value: JF.REST as number }, uHv: { value: 0 }, uDist: { value: 900 } };
  const lineBlend = { transparent: true, depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
  const lineMaterial = (gain: number): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({ vertexShader: jellyLineVertex, fragmentShader: jellyLineFragment, uniforms: { ...shared, uFade: { value: 1 }, uGain: { value: gain } }, ...lineBlend });
  const bellMaterial = lineMaterial(1.32);
  const hangMaterial = lineMaterial(1.5);
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: jellySolidVertex,
    fragmentShader: jellyDepthFragment,
    uniforms: { ...shared },
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 4,
  });
  const notesTexture = new THREE.DataTexture(new Float32Array(4 * 768), 768, 1, THREE.RGBAFormat, THREE.FloatType);
  notesTexture.minFilter = notesTexture.magFilter = THREE.NearestFilter;
  notesTexture.needsUpdate = true;
  const linkUniforms = { ...shared, uNotes: { value: notesTexture }, uFade: { value: 1 }, uTravel: { value: 0 }, uPulse: { value: 0 } };
  const linkMaterial = new THREE.ShaderMaterial({ vertexShader: jellyLinkVertex, fragmentShader: jellyLineFragment, uniforms: linkUniforms, ...lineBlend });
  // The hovered note's links and the search paths: the same hairline, brighter.
  const highlightMaterial = new THREE.ShaderMaterial({ vertexShader: jellyLinkVertex, fragmentShader: jellyLineFragment, uniforms: { ...linkUniforms, uFade: { value: 1 } }, ...lineBlend });
  const pathMaterial = new THREE.ShaderMaterial({ vertexShader: jellyLinkVertex, fragmentShader: jellyLineFragment, uniforms: { ...linkUniforms, uFade: { value: 1 } }, ...lineBlend });
  const snowUniforms = { uSnow: { value: 0 }, uDpr: view.uDpr, uBox: { value: new THREE.Vector3(...SNOW_BOX) }, uCentre: { value: new THREE.Vector3(...SNOW_CENTRE) } };
  const snowMaterial = new THREE.ShaderMaterial({ vertexShader: jellySnowVertex, fragmentShader: jellySnowFragment, uniforms: snowUniforms, ...lineBlend });
  const noteMaterial = new THREE.ShaderMaterial({
    vertexShader: jellyNoteVertex,
    fragmentShader: jellyNoteFragment,
    uniforms: {
      ...shared,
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
  const marks = createMarks(view, { value: 0 }, WHITE, GREY);

  const vec4s = (a: ArrayLike<number>): THREE.BufferAttribute => new THREE.BufferAttribute(Float32Array.from(a as ArrayLike<number> as number[]), 4);
  const lineGeometry = (set: LineSet): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(set.alpha.length * 3), 3));
    geometry.setAttribute("aA", vec4s(set.A));
    geometry.setAttribute("aB", vec4s(set.B));
    geometry.setAttribute("aC", vec4s(set.C));
    geometry.setAttribute("aAlpha", new THREE.Float32BufferAttribute(set.alpha, 1));
    geometry.setAttribute("aStyle", new THREE.Float32BufferAttribute(set.style, 2));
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
  const arms = buildArms(design.seed);
  const bellLines = new THREE.LineSegments(timed("bell", () => lineGeometry(buildBell(design.seed, arms))), bellMaterial);
  const hangLines = new THREE.LineSegments(timed("hang", () => lineGeometry(buildHang(design.seed, arms))), hangMaterial);
  const armSolid = new THREE.Mesh(
    timed("ribbons", () => {
      const mesh = buildArmMesh(arms);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array((mesh.A.length / 4) * 3), 3));
      geometry.setAttribute("aA", vec4s(mesh.A));
      geometry.setAttribute("aB", vec4s(mesh.B));
      geometry.setAttribute("aC", vec4s(mesh.C));
      geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(mesh.index), 1));
      return geometry;
    }),
    depthMaterial,
  );
  const snow = timed("snow", () => {
    const set = buildSnow(design.seed);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(set.base, 3));
    geometry.setAttribute("aVel", new THREE.BufferAttribute(set.vel, 3));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(set.size, 1));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(set.alpha, 1));
    return new THREE.Points(geometry, snowMaterial);
  });
  const links = new THREE.LineSegments(new THREE.BufferGeometry(), linkMaterial);
  const stars = new THREE.Points(new THREE.BufferGeometry(), noteMaterial);
  let highlight: THREE.LineSegments | null = null;
  let pathLines: THREE.LineSegments | null = null;
  for (const [object, order] of [
    [armSolid, -11],
    [bellLines, -8],
    [hangLines, -7],
    [links, -6],
    [snow, -3],
    [stars, 0],
  ] as const) {
    object.renderOrder = order;
    object.frustumCulled = false;
  }
  model.add(armSolid, bellLines, hangLines, links, stars, marks.object);
  scene.add(snow);

  let graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  let layout: JellyLayout = computeJellyLayout(graph, design.seed);
  let linkData: ReturnType<typeof buildJellyLinks> = buildJellyLinks(layout, []);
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

  let dragging = false;
  let turning = false;
  // Eased pace (value, rate), the clock T and the hover value.
  const live = {
    pace: 0,
    paceRate: 0,
    clock: JF.REST as number, // motion seconds: drives the pulse, the thrust, the trailing and the yaw
    snow: 0,
    hv: 0, // 0..1: the pointer is over the animal
    hvTarget: 0,
  };
  const latch = createFanLatch(MOTION.hoverLatch);
  let over: { x: number; y: number } | null = null;

  const visible = (i: number): boolean => (!filter || filter.has(graph.nodes[i].id)) && (!focus || focus.has(graph.nodes[i].id));
  const weight = (i: number): number => (focus && focus.get(graph.nodes[i].id) === 2 ? HOP2 : 1);
  const running = (): boolean => level !== "off" && !reducedMotion;
  const holding = (): boolean => dragging || hovered !== null;
  const rate = (): number => (level === "calm" ? 0.5 : 1);
  const paceTarget = (): number => (!running() ? 0 : holding() ? MOTION.hold * rate() : rate());

  /** Ease the pace toward its target: quickly to a hold, gently back. */
  function easePace(dt: number): void {
    const target = paceTarget();
    const omega = target < live.pace ? (holding() ? MOTION.easeHold : MOTION.easeLevel) : target > live.pace && live.pace < 1e-3 ? MOTION.easeResume : MOTION.easeLevel;
    const [v, r] = springStep(live.pace, live.paceRate, target, omega, dt);
    const settled = Math.abs(v - target) < 1e-4 && Math.abs(r) < 1e-4;
    live.pace = settled ? target : v;
    live.paceRate = settled ? 0 : r;
  }

  /** Is anything still moving (or about to)? */
  function moving(): boolean {
    return live.pace !== paceTarget() || live.pace > 0 || live.hv !== live.hvTarget;
  }

  /** Advance every motion by dt seconds of elapsed time: frame-rate independent. */
  function step(dt: number): void {
    easePace(dt);
    live.clock += live.pace * dt;
    live.snow += live.pace * dt;
    if (live.hv !== live.hvTarget) live.hv = easeToward(live.hv, live.hvTarget, dt);
    place();
  }

  function place(): void {
    shared.uT.value = live.clock;
    shared.uHv.value = live.hv;
    snowUniforms.uSnow.value = live.snow;
    model.rotation.y = yawBase + yawAt(live.clock, design.phase);
    model.updateMatrixWorld(true);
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
  };
  const onOut = (): void => {
    over = null;
  };
  const listeners: [EventTarget, string, EventListener, AddEventListenerOptions][] = [
    [container, "pointerdown", press, { capture: true, passive: true }],
    [win, "pointerup", release, { capture: true, passive: true }],
    [win, "pointercancel", release, { capture: true, passive: true }],
    [canvas, "pointermove", onOver, { passive: true }],
    [canvas, "pointerleave", onOut, { passive: true }],
  ];
  for (const [target, type, fn, options] of listeners) target.addEventListener(type, fn, options);

  /* ---------------------------------------------------------------- state */

  const vector = new THREE.Vector3();
  const eye = new THREE.Vector3(); // the camera in the animal's own frame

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
    // The rest of the animal steps back a little while a note is read.
    bellMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.62;
    hangMaterial.uniforms.uFade.value = hoverIndex === undefined ? 1 : 0.6;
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
      dim: seenFlag[i] !== 1 ? 0 : !visible(i) ? 0.1 : (flags.getX(i) === 3 ? 0.45 : 1) * weight(i) * (pathLines ? 0.45 : 1),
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

  /** A run of link segments between note pairs, in the links' vertex format (aS along each path, or -1). */
  function linkLines(pairs: readonly (readonly [number, number])[], alpha: number, along?: readonly number[], segments = 10): THREE.BufferGeometry {
    const total = pairs.length * segments * 2;
    const link = new Float32Array(total * 3);
    const a = new Float32Array(total).fill(alpha);
    const s = new Float32Array(total).fill(-1);
    let v = 0;
    pairs.forEach(([from, to], k) => {
      for (let j = 0; j < segments; j++) {
        for (const t of [j / segments, (j + 1) / segments]) {
          link.set([from, to, t], v * 3);
          if (along) s[v] = along[k] + (along[k + 1] - along[k]) * t;
          v++;
        }
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(total * 3), 3));
    geometry.setAttribute("aLink", new THREE.BufferAttribute(link, 3));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(a, 1));
    geometry.setAttribute("aS", new THREE.BufferAttribute(s, 1));
    return geometry;
  }

  function dropHighlight(): void {
    if (!highlight) return;
    model.remove(highlight);
    highlight.geometry.dispose();
    highlight = null;
  }

  function rebuildHighlight(h: number | undefined, s: number | undefined): void {
    dropHighlight();
    const pairs: [number, number][] = [];
    const alphas: number[] = [];
    const add = (from: number, alpha: number, skip: number | undefined): void => {
      if (!visible(from)) return;
      let others = neighbours[from].filter((o) => o !== skip && visible(o));
      if (others.length > MAX_HIGHLIGHT) others = others.sort((a, b) => neighbours[b].length - neighbours[a].length).slice(0, MAX_HIGHLIGHT);
      const a = alpha * Math.min(1, Math.max(0.22, Math.sqrt(14 / Math.max(1, others.length))));
      for (const other of others) {
        pairs.push([from, other]);
        alphas.push(a);
      }
    };
    if (s !== undefined) add(s, 0.5, h);
    if (h !== undefined) add(h, 0.8, undefined);
    if (!pairs.length) return;
    const geometry = linkLines(pairs, 1);
    const alpha = geometry.getAttribute("aAlpha") as THREE.BufferAttribute;
    const per = (alpha.count / pairs.length) | 0;
    alphas.forEach((a, k) => (alpha.array as Float32Array).fill(a, k * per, (k + 1) * per));
    highlight = new THREE.LineSegments(geometry, highlightMaterial);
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

  function paintEmphasis(): void {
    const region = hoveredRegion === null ? -1 : layout.regions.findIndex((r) => r.folder === hoveredRegion);
    const value = hoveredRegion === null ? NONE : region >= 0 ? region : hoveredRegion === "" ? -1 : NONE;
    const now = performance.now();
    if (value !== NONE) noteMaterial.uniforms.uHoverRegion.value = value;
    fade = { from: hoverMix(now), to: value === NONE ? 0 : 1, start: now };
    dirty = true;
  }

  function dropPaths(): void {
    if (!pathLines) return;
    model.remove(pathLines);
    pathLines.geometry.dispose();
    pathLines = null;
  }

  function paintPaths(): void {
    const onPath = stars.geometry.getAttribute("aPath") as THREE.BufferAttribute | undefined;
    const resolved = pathIds.map((path) => path.map((id) => index.get(id)).filter((i): i is number => i !== undefined)).filter((path) => path.length > 0);
    if (onPath) {
      (onPath.array as Float32Array).fill(0);
      for (const path of resolved) for (const i of path) onPath.array[i] = Math.max(1, onPath.array[i]);
      for (const path of resolved) onPath.array[path[path.length - 1]] = 2;
      onPath.needsUpdate = true;
    }
    dropPaths();
    const pairs: [number, number][] = [];
    const along: number[] = [];
    const done = new Set<string>();
    for (const path of resolved) {
      for (let j = 1; j < path.length; j++) {
        const key = `${path[j - 1]},${path[j]}`;
        if (done.has(key)) continue;
        done.add(key).add(`${path[j]},${path[j - 1]}`);
        pairs.push([path[j - 1], path[j]]);
        along.push((j - 1) / (path.length - 1), j / (path.length - 1));
      }
    }
    if (pairs.length) {
      // `along` holds a start and an end per pair: linkLines wants one run of boundaries, so hand it per pair.
      const geometry = linkLines(pairs, 0.5, undefined, 14);
      const s = geometry.getAttribute("aS") as THREE.BufferAttribute;
      const per = s.count / pairs.length;
      pairs.forEach((_, k) => {
        for (let v = 0; v < per; v++) {
          const t = Math.floor(v / 2) / (per / 2) + (v % 2) / (per / 2);
          s.array[k * per + v] = along[k * 2] + (along[k * 2 + 1] - along[k * 2]) * t;
        }
      });
      pathLines = new THREE.LineSegments(geometry, pathMaterial);
      pathLines.renderOrder = -4;
      pathLines.frustumCulled = false;
      model.add(pathLines);
    }
    noteMaterial.uniforms.uSearch.value = pathLines ? 1 : 0;
    linkUniforms.uPulse.value = running() ? 1 : 0;
    dirty = true;
  }

  /* ----------------------------------------------------------------- data */

  function writeNotes(): void {
    const n = graph.nodes.length;
    const rows = Math.max(1, Math.ceil(n / 256));
    const data = new Float32Array(768 * rows * 4);
    for (let i = 0; i < n; i++) {
      const at = ((Math.floor(i / 256) * 768 + (i % 256) * 3) * 4) | 0;
      data.set(layout.A.subarray(i * 4, i * 4 + 4), at);
      data.set(layout.B.subarray(i * 4, i * 4 + 4), at + 4);
      data.set(layout.C.subarray(i * 4, i * 4 + 4), at + 8);
    }
    notesTexture.dispose();
    notesTexture.image = { data, width: 768, height: rows } as unknown as typeof notesTexture.image;
    notesTexture.needsUpdate = true;
  }

  function setData(next: GraphData): void {
    if (disposed) return;
    const t = performance.now();
    graph = next;
    layout = computeJellyLayout(graph, design.seed);
    const folders = graph.nodes.map((n) => n.folder);
    index.clear();
    graph.nodes.forEach((n, i) => index.set(n.id, i));
    neighbours = graph.nodes.map(() => []);
    for (let k = 0; k < layout.linkPairs.length; k += 2) {
      neighbours[layout.linkPairs[k]].push(layout.linkPairs[k + 1]);
      neighbours[layout.linkPairs[k + 1]].push(layout.linkPairs[k]);
    }
    writeNotes();

    const n = graph.nodes.length;
    const starGeometry = new THREE.BufferGeometry();
    const attribute = (name: string, array: Float32Array, size: number): void => {
      starGeometry.setAttribute(name, new THREE.BufferAttribute(array, size));
    };
    attribute("position", layout.positions, 3);
    attribute("aA", layout.A, 4);
    attribute("aB", layout.B, 4);
    attribute("aC", layout.C, 4);
    attribute("aNormal", layout.normals, 4);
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
    posLive = new Float32Array(n * 3);

    linkData = buildJellyLinks(layout, folders);
    const linkGeometry = new THREE.BufferGeometry();
    linkGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array((linkData.link.length / 3) * 3), 3));
    linkGeometry.setAttribute("aLink", new THREE.BufferAttribute(linkData.link, 3));
    linkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(linkData.alpha, 1));
    linkGeometry.setAttribute("aS", new THREE.BufferAttribute(new Float32Array(linkData.alpha.length).fill(-1), 1));
    links.geometry.dispose();
    links.geometry = linkGeometry;

    marks.set(index, { positions: layout.positions, sizes: layout.sizes }, new Map());
    viewKey = "";
    gridKey = ""; // other notes at the same view: the hover grid is stale too
    paintRegions();
    paintLinks();
    paintStars();
    paintEmphasis();
    paintPaths();
    layoutMs = performance.now() - t;
  }

  /* ------------------------------------------------------------ projection */

  let seenFlag = new Uint8Array(0);
  let screen = new Float32Array(0);
  let posLive = new Float32Array(0);
  let viewKey = "";
  let gridKey = "";
  const grid = new Map<string, { i: number; x: number; y: number; reach: number; depth: number }[]>();
  const scratch = [0, 0, 0];

  /** Each note's place now (the CPU twin of the vertex shader), on screen, and whether its ground faces the eye. */
  function refreshView(): void {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${live.clock}|${live.hv}|${model.rotation.y}|${graph.nodes.length}`;
    if (key === viewKey) return;
    viewKey = key;
    eye.copy(camera.position);
    model.worldToLocal(eye);
    const N = layout.normals;
    for (let i = 0; i < graph.nodes.length; i++) {
      notePoint(layout.A, layout.B, layout.C, i, live.clock, live.hv, scratch);
      posLive[i * 3] = scratch[0];
      posLive[i * 3 + 1] = scratch[1];
      posLive[i * 3 + 2] = scratch[2];
      vector.set(scratch[0], scratch[1], scratch[2]).applyMatrix4(model.matrixWorld);
      const depth = vector.distanceTo(camera.position);
      vector.applyMatrix4(camera.matrixWorldInverse);
      const inFront = vector.z < -camera.near;
      vector.applyMatrix4(camera.projectionMatrix);
      const x = ((vector.x + 1) / 2) * width;
      const y = ((1 - vector.y) / 2) * height;
      screen[i * 3] = x;
      screen[i * 3 + 1] = y;
      screen[i * 3 + 2] = depth;
      // Does its ground face the eye? Notes on the arms, tentacles and gonad leaves show from a wider angle.
      const dx = eye.x - scratch[0];
      const dy = eye.y - scratch[1];
      const dz = eye.z - scratch[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      const facing = (N[i * 4] * dx + N[i * 4 + 1] * dy + N[i * 4 + 2] * dz) / len;
      const faces = facing > (N[i * 4 + 3] > 0.5 ? -0.3 : 0.12);
      seenFlag[i] = inFront && x >= 0 && x <= width && y >= 0 && y <= height && faces ? 1 : 0;
    }
  }

  function ensureGrid(): void {
    refreshView();
    if (gridKey === viewKey) return;
    gridKey = viewKey;
    grid.clear();
    const density = noteMaterial.uniforms.uDensity.value as number;
    for (let i = 0; i < graph.nodes.length; i++) {
      if (seenFlag[i] !== 1) continue;
      const x = screen[i * 3];
      const y = screen[i * 3 + 1];
      const core = (2.4 + 2.6 * Math.min(1, Math.max(0, (layout.sizes[i] - 1.15) / 0.8))) * density;
      const cell = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      const item = { i, x, y, reach: Math.max(HIT_PX, core / 2 + 2), depth: screen[i * 3 + 2] };
      const list = grid.get(cell);
      if (list) list.push(item);
      else grid.set(cell, [item]);
    }
  }

  function pick(x: number, y: number): string | null {
    ensureGrid();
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
    // Otherwise the sector of the bell under the pointer: where its ray first meets the dome as it is now.
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    raycaster.setFromCamera(pointer, camera);
    inverse.copy(model.matrixWorld).invert();
    const ray = raycaster.ray.clone().applyMatrix4(inverse);
    const k = pulse(live.clock) * (1 + JF.AMP_HV * live.hv);
    const ax = JF.R * (1 - JF.RAD * 0.45 * k);
    const ay = JF.H * (1 + JF.LIFT * k);
    ray.origin.y -= elevation(live.clock);
    ray.origin.x /= ax;
    ray.origin.z /= ax;
    ray.origin.y /= ay;
    ray.direction.x /= ax;
    ray.direction.z /= ax;
    ray.direction.y /= ay;
    const a2 = ray.direction.lengthSq();
    const b = ray.origin.dot(ray.direction);
    const c = ray.origin.lengthSq() - 1;
    const disc = b * b - a2 * c;
    if (disc < 0) return null;
    const t = (-b - Math.sqrt(disc)) / a2;
    if (t < 0) return null;
    const hit = ray.origin.clone().addScaledVector(ray.direction, t);
    if (hit.y < 0) return null;
    const r = regionAtPhi(layout, Math.atan2(hit.z, hit.x));
    if (r === null) return null;
    return regionShown[r] ? layout.regions[r].folder : null;
  }

  const spun = (p: Vec3): Vec3 => {
    model.updateMatrixWorld(true);
    vector.fromArray(p).applyMatrix4(model.matrixWorld);
    return [vector.x, vector.y, vector.z];
  };

  /** The opening view: a slight look down on the animal, thrust and all, filling most of the height. */
  function defaultView(): CameraView {
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const d = Math.max(HALF_HEIGHT / (FILL * tanV), HALF_WIDTH / (FILL * tanH));
    return { position: [0, FRAME_Y + d * Math.sin(ELEVATION), d * Math.cos(ELEVATION)], target: [0, FRAME_Y, 0] };
  }

  function frameView(ids: string[]): CameraView {
    const found = ids.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
    const home = defaultView();
    if (found.length === 0) return home;
    refreshView();
    const points = found.map((i) => new THREE.Vector3().fromArray(posLive, i * 3).applyMatrix4(model.matrixWorld));
    const centre = points.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(points.length);
    // Look at the notes from outside the animal, a little raised.
    const out = new THREE.Vector3(centre.x, 0, centre.z);
    if (out.lengthSq() < 1e-6) out.set(0, 0, 1);
    const back = out.normalize().add(new THREE.Vector3(0, 0.2, 0)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
    const up = back.clone().cross(right);
    const tanV = Math.tan((camera.fov * Math.PI) / 360) * 0.78;
    const tanH = tanV * (width / height);
    let dist = 1.4 * JF.R;
    for (const p of points) {
      const d = p.clone().sub(centre);
      dist = Math.max(dist, d.dot(back) + Math.max(Math.abs(d.dot(right)) / tanH, Math.abs(d.dot(up)) / tanV));
    }
    dist = Math.min(Math.max(dist, 1.4 * JF.R), 4.2 * JF.R);
    const pos = centre.clone().addScaledVector(back, dist);
    return { position: [pos.x, pos.y, pos.z], target: [centre.x, centre.y, centre.z] };
  }

  /* -------------------------------------------------------------- drawing */

  const hullEye = new THREE.Vector3();
  let hullKey = "";
  let hull: [number, number][] = [];
  /** The convex hull, on screen, of the animal's body: the bell, the arms and the tentacles' upper halves. */
  function bodyHull(): [number, number][] {
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const key = `${camera.matrixWorld.elements.join()}|${camera.projectionMatrix.elements.join()}|${width}x${height}|${live.clock}|${live.hv}|${model.rotation.y}`;
    if (key === hullKey) return hull;
    hullKey = key;
    const pts: [number, number][] = [];
    const add = (p: number[]): void => {
      hullEye.set(p[0], p[1], p[2]).applyMatrix4(model.matrixWorld).project(camera);
      pts.push([((hullEye.x + 1) / 2) * width, ((1 - hullEye.y) / 2) * height]);
    };
    const T = live.clock;
    const hv = live.hv;
    for (let j = 0; j < 24; j++) add(bellPoint(1, (j / 24) * 2 * Math.PI, 0.4, T, hv));
    for (let j = 0; j < 12; j++) add(bellPoint(0.5, (j / 12) * 2 * Math.PI, 0.4, T, hv));
    add(bellPoint(0, 0, 0.4, T, hv));
    for (const spec of layout.arms) for (const f of [0.5, 0.95]) add(hangPoint(armRec(spec, spec.len * f, 0), T, hv));
    for (const spec of layout.tentacles) add(hangPoint(tentacleRec(spec, spec.len * 0.45), T, hv));
    hull = convexHull(pts);
    return hull;
  }

  /** The pointer over the animal (not a note) latches the hover on, and off a moment after it leaves. */
  function updateHover(now: number): void {
    const inside = over !== null && hovered === null && !dragging && insideHull(bodyHull(), over.x, over.y);
    latch.update(inside, now);
    const target = latch.open ? 1 : 0;
    if (target === live.hvTarget) return;
    live.hvTarget = target;
    if (!running()) {
      live.hv = target; // hover effects jump to their end state
      place();
    }
  }

  function draw(): void {
    if (disposed) return;
    dirty = false;
    camera.updateMatrixWorld();
    model.updateMatrixWorld();
    const now = performance.now();
    drawn = now;
    view.uScale.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    noteMaterial.uniforms.uHoverMix.value = hoverMix(now);
    shared.uDist.value = camera.position.distanceTo(vector.set(0, elevation(live.clock) + FRAME_Y * 0.4, 0));
    if (pathLines) linkUniforms.uTravel.value = now / 1000 / PATH_PERIOD;
    if (marks.object.visible) {
      refreshView();
      marks.move({ positions: posLive, sizes: layout.sizes });
      if (live.pace > 0) paintMarks();
    }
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
    marks.resize(w, h);
    camera.aspect = w / h;
    camera.fov = (2 * Math.atan(Math.max(Math.tan((LENS / 2) * (Math.PI / 180)), 0.2 / camera.aspect)) * 180) / Math.PI;
    // On wide panes the animal sits right of centre, clear of the side panel.
    if (w > 900) camera.setViewOffset(w, h, -Math.round(Math.min(165, w * 0.1)), 0, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    viewKey = "";
    dirty = true;
  }

  function tick(time: number): void {
    raf = win.requestAnimationFrame(tick);
    frame(time);
  }

  /** One tick of the loop at `time` ms (the requestAnimationFrame timestamp). */
  function frame(time: number): void {
    const dt = last ? time - last : 16;
    last = time;
    ticks.forEach((cb) => cb(dt));
    const now = performance.now();
    turning = running() && !holding();
    updateHover(now);
    const busy = moving();
    if (busy) step(Math.min(dt, 100) / 1000);
    const feedback = level !== "off" && (pathLines !== null || time - fade.start < HOVER_MS + 50);
    // Full: every frame. Calm: at most 30 frames a second. Off: things come to rest, then drawing stops.
    const go = feedback || (busy && (level !== "calm" || now - drawn >= CALM_MS));
    if (dirty || go) draw();
  }

  function setMotion(next: MotionLevel): void {
    if (next === level || disposed) return;
    level = next;
    if (level === "off") turning = false;
    linkUniforms.uPulse.value = running() ? 1 : 0;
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
    __frame(time: number): void;
    __motion(): Record<string, number | boolean>;
    __setMotionState(state: { clock?: number; hv?: number; pace?: number }): void;
    __camera(view: { eye: number[]; target: number[]; up?: number[]; fov: number }): void;
    __show(layers: { notes?: boolean; links?: boolean; bell?: boolean; hang?: boolean; snow?: boolean }): void;
    __build(): Record<string, number>;
    __hull(): [number, number][];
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
    /** Debug only: run the motion for ms as if nothing held it, then draw once. */
    __advance(ms) {
      const steps = Math.max(1, Math.ceil(ms / 16));
      for (let k = 0; k < steps; k++) {
        live.pace = rate();
        live.paceRate = 0;
        step(ms / steps / 1000);
      }
      draw();
    },
    /** Debug only: run one tick of the loop as if requestAnimationFrame fired at `time` ms (for pages whose frames are paused). */
    __frame: frame,
    __motion: () => ({
      clock: live.clock,
      pace: live.pace,
      hv: live.hv,
      hvTarget: live.hvTarget,
      pulse: pulse(live.clock),
      yaw: model.rotation.y,
      turning,
      moving: moving(),
    }),
    __setMotionState(state) {
      if (state.clock !== undefined) live.clock = state.clock;
      if (state.hv !== undefined) live.hv = live.hvTarget = state.hv;
      if (state.pace !== undefined) live.pace = state.pace;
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
      bellLines.visible = layers.bell ?? true;
      hangLines.visible = layers.hang ?? true;
      snow.visible = layers.snow ?? true;
      dirty = true;
    },
    __build: () => ({
      ...build,
      fixedMs: Object.values(build).reduce((s, v) => s + v, 0),
      layoutMs,
      bellVertices: bellLines.geometry.getAttribute("aAlpha").count,
      hangVertices: hangLines.geometry.getAttribute("aAlpha").count,
      bellSegments: (bellLines.geometry.index?.count ?? 0) / 2,
      hangSegments: (hangLines.geometry.index?.count ?? 0) / 2,
      linkVertices: links.geometry.getAttribute("aLink")?.count ?? 0,
      linksShown: linkData.shown,
      regions: layout.regions.length,
    }),
    __hull: () => bodyHull().map((p) => [p[0], p[1]] as [number, number]),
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
    regionAnchors: (): RegionAnchor[] =>
      layout.anchors.map((a, k) => {
        const [t, phi, inset] = layout.anchorAt[k];
        const p = bellPoint(t, phi, inset, live.clock, live.hv);
        return { ...a, position: spun([p[0], p[1], p[2]]) };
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
      for (const [name, value] of restore) {
        if (value) container.style.setProperty(name, value);
        else container.style.removeProperty(name);
      }
      if (!hadClass) container.classList.remove("ng-jellyfish");
      dropHighlight();
      dropPaths();
      marks.dispose();
      for (const object of [armSolid, bellLines, hangLines, links, snow, stars]) object.geometry.dispose();
      for (const material of [bellMaterial, hangMaterial, depthMaterial, linkMaterial, highlightMaterial, pathMaterial, snowMaterial, noteMaterial]) material.dispose();
      notesTexture.dispose();
      gl.dispose();
      gl.forceContextLoss();
      canvas.remove();
    },
  };
  return api;
};
