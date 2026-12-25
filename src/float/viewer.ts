// The float viewer: runs inside the float window's page (an IIFE, injected by src/float.ts).
// Renders the vault's design with transparent:true and talks to the plugin through window.__ss.
// No Obsidian, no node, no network.
import { Vector3 } from "three";
import { buildGraph, type VaultSnapshot } from "../graph-data";
import type { DesignName, GraphRenderer, MotionLevel } from "../render/contract";
import { createRenderer, readDesign } from "../render/designs";
import { STRETCH } from "../render/layout";
import { GONE_MS, NW, PH, PW, SQ, STALE_MS } from "./page";
import { matchRanges } from "../tools/note-search";
import { FreeOrbit } from "../ui/orbit";

type FloatEvent = { type: string; [key: string]: unknown };
type Vault = { key: string; name: string; regAt: number; beat: number; count: number; json: string };

const DEG = Math.PI / 180;
const MORPH_MS = 240; // square -> panel, including the galaxy fade-in (60 ms delay + 160 ms)
const SLIDE_MS = 360; // panel <-> note
const CLOSE_MS = 290; // panel -> square (80 ms fade, 200 ms morph)
const SAVE_MS = 800; // autosave after typing stops
const SAVE_WAIT_MS = 4000; // a save nobody has answered by now has failed
const MARGIN = 0.08; // empty space around the galaxy and its glow, of the canvas width
const GLOW_X = 1.3 * STRETCH; // the glow's horizontal radius, in galaxy radii (see backdrop.ts)
const CLICK_SLOP = 5;
const DRAG_SLOP = 4; // px of pointer travel that turns a press on the square into a drag
const FRAME_MS = 33; // idle turning redraws at 30 fps at most
const SIZE_ACK_MS = 1500; // how long the page waits for the leader to resize the window
const LEADER = "#leader"; // the queue for window-level events (never a vault key: those are hashes)

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const w = window as unknown as Record<string, unknown>;
/** One queue per vault, plus the leader's: the instances pull their own (see float.ts). */
const qs: Record<string, FloatEvent[]> = { [LEADER]: [] };
w.__ssq = qs;
let counter = 0;
let curId = "";
let mode: "sq" | "pn" | "nt" = "sq";
let view: "list" | "gal" = "gal";
let names = new Map<string, string>();
let graphPending = false;
let renderer: GraphRenderer | null = null;
let controls: FreeOrbit | null = null;
let resizeObs: ResizeObserver | null = null;
let framed = false;
let snapshotJson = "";
let seedName = ""; // the vault name the renderer was seeded with
let selId = ""; // the star marked as selected (a click or a search result)

// ---- the registry: every open vault with Second Sight registers here and beats every second
const vaults = new Map<string, Vault>();
let curVault = ""; // the vault whose galaxy the renderer shows
let lastKey = ""; // the vault chosen last (listed first)
let lastAny = Date.now(); // the last beat from anyone
let sizeSeq = 0;
const acks = new Map<number, () => void>();

const api = {
  /** Set by the dev preview to receive events directly. */
  onEvent: null as ((e: FloatEvent, to: string) => void) | null,
  /** Called just before the page closes itself (the dev preview cannot close an iframe). */
  onClose: null as (() => void) | null,
  /** Set by the dev preview: the order of events around a guarded resize. */
  onTrace: null as ((step: string) => void) | null,
};

/** Record an event for an instance (a vault key, or LEADER) and wake them all: they listen for the title to change. */
function emit(e: FloatEvent, to: string = LEADER): void {
  (qs[to] ??= []).push(e);
  document.title = `ss:${++counter}`;
  api.onEvent?.(e, to);
}
/** A note event goes to the instance of the vault whose galaxy is showing. */
function emitV(e: FloatEvent): void {
  if (curVault && vaults.has(curVault)) emit({ ...e, v: curVault }, curVault);
}

/** Ask the leader to resize the window, and wait until it has (or a moment passes). */
function resize(wd: number, ht: number): Promise<void> {
  const n = ++sizeSeq;
  return new Promise((res) => {
    acks.set(n, res);
    emit({ type: "size", w: wd, h: ht, n, t: Date.now() });
    window.setTimeout(() => {
      if (acks.delete(n)) res();
    }, SIZE_ACK_MS);
  });
}

/** True while `#stage` is hidden around a square<->panel resize (the `rz` body class). */
let guarding = false;
const nextFrame = (): Promise<void> => new Promise((res) => requestAnimationFrame(() => res()));

/**
 * The square<->panel resize. macOS can draw one stale frame while the window changes size (the old square at a corner
 * of the new frame, or the new one at a corner of the old). So `#stage` is hidden first, an empty frame goes on screen,
 * then the leader resizes; the stage comes back two frames after the ack, when the window already has its new size.
 */
async function guardedResize(wd: number, ht: number): Promise<void> {
  guarding = true;
  document.body.classList.add("rz");
  api.onTrace?.("rz+");
  try {
    await nextFrame();
    api.onTrace?.("raf");
    await resize(wd, ht);
    api.onTrace?.("ack");
    await nextFrame();
    await nextFrame();
    api.onTrace?.("raf2");
  } finally {
    guarding = false;
    document.body.classList.remove("rz");
    api.onTrace?.("rz-");
  }
}

/** Animations and resizes run one after the other, so quick clicks end consistent. */
let chain: Promise<void> = Promise.resolve();
function later(fn: () => Promise<void> | void): Promise<void> {
  chain = chain.then(fn).catch((err) => console.warn("[second-sight float]", err));
  return chain;
}

function setMode(next: typeof mode): void {
  mode = next;
  if (next !== "pn") q.blur();
  document.body.className = next + (guarding ? " rz" : "");
}
function setView(next: typeof view): void {
  view = next;
  if (next !== "gal") q.blur();
  document.documentElement.dataset.view = next;
  renderer?.setActive(next === "gal" && mode !== "sq");
}

// ---- renderer

function applyData(): void {
  if (!renderer || !snapshotJson) return;
  const snapshot = JSON.parse(snapshotJson) as VaultSnapshot;
  const graph = buildGraph(snapshot);
  names = new Map(graph.nodes.map((n) => [n.id, n.name]));
  renderer.setData(graph);
  graphPending = false;
  if (!framed) {
    framed = true;
    frame();
  }
  renderer.requestRender();
  document.documentElement.dataset.rdy = "1"; // the galaxy may fade in now
}

function frame(): void {
  if (!renderer || !controls) return;
  const view = renderer.defaultView();
  const R = renderer.radius;
  renderer.camera.up.set(0, 1, 0);
  if (shown !== "galaxy") { // every other design already frames itself for the canvas it is in
    const target = new Vector3(...view.target);
    // Stand back a little: the search field covers the top. The owl is tall, so it needs more.
    const back = shown === "owl" ? 1.32 : 1.12;
    renderer.camera.position.fromArray(view.position).sub(target).multiplyScalar(back).add(target);
    controls.target.copy(target);
    controls.minDistance = 0.25 * R;
    controls.maxDistance = Math.max(5 * R, 1.15 * controls.getDistance());
    controls.update();
    return;
  }
  const cam = renderer.camera;
  const target = new Vector3(...view.target);
  const dir = new Vector3(...view.position).sub(target);
  // The panel is narrow: stand back until the whole disc and its glow sit inside the canvas with
  // an 8% margin, measured on the horizontal field of view. The glow's near rim is closer to the
  // camera than its centre, so half of the glow radius is added to the distance.
  const half = GLOW_X * R;
  const hfov = 2 * Math.atan(Math.tan((cam.fov * DEG) / 2) * Math.max(0.2, cam.aspect));
  const fit = half / (1 - MARGIN) / Math.tan(hfov / 2) + 0.5 * half;
  dir.setLength(fit);
  cam.position.copy(target).add(dir);
  controls.target.copy(target);
  controls.minDistance = 0.25 * R;
  controls.maxDistance = Math.max(5 * R, 1.15 * fit);
  controls.update();
}

// The shown vault's Motion setting. The panel is always calm at most; Off and the system's reduced motion are still.
const motions = new Map<string, string>();
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const level = (): MotionLevel => (reduced.matches || motions.get(curVault) === "off" ? "off" : "calm");
/** Turn the camera while idle? Not around a design that turns its own model. */
const orbits = (): boolean => level() !== "off" && renderer?.turning === undefined;
function applyMotion(): void {
  renderer?.setMotion(level());
  if (controls) controls.autoRotate = orbits();
  renderer?.requestRender();
}
reduced.addEventListener("change", applyMotion);

// Each vault's Design setting, and the design the renderer was made with.
const designs = new Map<string, DesignName>();
const designOf = (key: string): DesignName => readDesign(designs.get(key));
let shown: DesignName = "galaxy";

function ensureRenderer(): void {
  if (renderer) return;
  const gal = $("gal");
  seedName = vaults.get(curVault)?.name ?? "vault";
  shown = designOf(curVault);
  renderer = createRenderer({ container: gal, seedKey: seedName, design: shown, reducedMotion: reduced.matches, motion: level(), transparent: true });
  const canvas = renderer.canvas;
  controls = new FreeOrbit(renderer.camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.rotateSpeed = 1; // a drag over the full height is one full turn
  controls.zoomSpeed = 0.8;
  controls.enablePan = false;
  controls.autoRotate = orbits();
  controls.autoRotateSpeed = 0.3;
  wire(canvas, renderer);
  resizeObs = new ResizeObserver(() => {
    renderer?.resize();
    if (framed && !interacting) frame(); // the fit depends on the aspect ratio
    renderer?.requestRender();
  });
  resizeObs.observe(gal);
  const r = renderer;
  let last = 0;
  r.onTick(() => {
    if (!controls || mode !== "pn") return;
    const changed = controls.update();
    const now = performance.now();
    if (changed && (interacting || now - last >= FRAME_MS)) {
      last = now;
      r.requestRender();
    }
  });
  if (graphPending) applyData();
}

function disposeRenderer(): void {
  resizeObs?.disconnect();
  resizeObs = null;
  controls?.dispose();
  controls = null;
  renderer?.dispose();
  renderer = null;
  framed = false;
  interacting = false;
  graphPending = false;
  names = new Map();
  selId = "";
  $("tip").classList.remove("on");
  delete document.documentElement.dataset.rdy; // the new galaxy fades in once it is laid out
}

/** Shows this vault's galaxy: a fresh renderer seeded with the vault's name, so every vault keeps its own look. */
function useVault(key: string): void {
  const v = vaults.get(key);
  if (!v || (curVault === key && renderer)) return;
  disposeRenderer();
  curVault = key;
  snapshotJson = v.json;
  graphPending = !!v.json;
  ensureRenderer();
  if (graphPending) window.setTimeout(() => graphPending && applyData(), 30);
  resetSearch();
  renderHeader();
}

/** The shown vault has another design now: draw it again, and keep everything else as it is (an open note too). */
function redesign(): void {
  if (!renderer || designOf(curVault) === shown) return;
  const marked = selId;
  disposeRenderer();
  graphPending = !!snapshotJson;
  ensureRenderer(); // lays the notes out at once
  if (renderer && marked && names.has(marked)) (renderer as GraphRenderer).setSelected((selId = marked));
  (renderer as GraphRenderer | null)?.setActive(mode !== "sq" && view === "gal");
}

// ---- pointer: hover name, click to open

let interacting = false;
function wire(canvas: HTMLCanvasElement, r: GraphRenderer): void {
  const tip = $("tip");
  let hovered: string | null = null;
  let down: { x: number; y: number; t: number } | null = null;
  const local = (e: PointerEvent): { x: number; y: number } => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const hover = (id: string | null, x = 0, y = 0): void => {
    if (id !== hovered) {
      hovered = id;
      r.setHovered(id);
      r.requestRender();
    }
    if (id === null) {
      tip.classList.remove("on");
      return;
    }
    tip.textContent = names.get(id) ?? id;
    tip.classList.add("on");
    const box = canvas.getBoundingClientRect();
    tip.style.transform = `translate(${Math.max(4, Math.min(box.width - tip.offsetWidth - 4, x + 12))}px,${Math.max(32, y + 14)}px)`;
  };
  canvas.addEventListener("pointerdown", (e) => {
    interacting = true;
    if (e.button === 0) down = { ...local(e), t: performance.now() };
    hover(null);
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = local(e);
    if (e.buttons === 0) hover(r.pick(p.x, p.y), p.x, p.y);
    if (controls) controls.autoRotate = false;
  });
  canvas.addEventListener("pointerleave", () => {
    hover(null);
    if (controls) controls.autoRotate = orbits();
  });
  const up = (e: PointerEvent): void => {
    interacting = false;
    const d = down;
    down = null;
    if (!d || e.type === "pointercancel") return;
    const p = local(e);
    if (Math.hypot(p.x - d.x, p.y - d.y) > CLICK_SLOP || performance.now() - d.t > 600) return;
    const id = r.pick(p.x, p.y);
    if (id) {
      selId = id;
      r.setSelected(id);
      r.requestRender();
      emitV({ type: "open", id });
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
}

// ---- editing: a plain textarea over the note's raw markdown

const note = $("note");
const ta = $<HTMLTextAreaElement>("ned");
const stat = $("nstat");
const editBtn = $("edit");
let editing = false;
let base = ""; // the text the plugin last gave us (what the file held when we last synced)
let dirty = false;
let inflight = false;
/** Why the text cannot be saved now ("" = it can). The bar over the editor then offers the ways on. */
let stuck: "" | "conflict" | "failed" | "gone" = "";
let crlf = false; // the file uses Windows line endings; a textarea only ever holds \n
let saveTimer: number | undefined;
let waiters: Array<(ok: boolean) => void> = [];

function status(text: string, err = false): void {
  stat.textContent = text;
  stat.classList.toggle("err", err);
}
/** The editor's text as it goes into the file. */
const edited = (): string => (crlf ? ta.value.replace(/\n/g, "\r\n") : ta.value);
/** True while the editor holds text that is not in the file. */
const unsaved = (): boolean => editing && (dirty || inflight || stuck !== "");
function setStuck(why: typeof stuck): void {
  stuck = why;
  note.classList.toggle("conf", why !== "");
  $("nwhy").textContent = why === "conflict" ? "Changed in Obsidian." : why === "gone" ? "Moved or deleted." : why === "failed" ? "Could not save." : "";
  $("reload").textContent = why === "conflict" ? "Use that version" : "Try again";
  $("reload").style.display = why === "gone" ? "none" : "";
  if (why) status("Not saved", true);
}
function release(): void {
  const ok = !stuck && !dirty && !inflight;
  if (!ok && !stuck) return;
  const list = waiters;
  waiters = [];
  for (const fn of list) fn(ok);
}
/** Emit a save now, unless one is in flight (then the acknowledgement sends the next). */
function flush(): void {
  window.clearTimeout(saveTimer);
  if (stuck === "failed") setStuck(""); // worth another try; a conflict or a missing file is not
  if (!editing || !dirty || inflight || stuck) return;
  inflight = true;
  status("Saving\u2026");
  emitV({ type: "save", id: curId, text: edited(), base });
}
function scheduleSave(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, SAVE_MS);
}
/** Resolves true once everything typed has been saved; false if something blocks it (the bar then says what). */
function settle(): Promise<boolean> {
  flush();
  if (stuck) return Promise.resolve(false);
  if (!dirty && !inflight) return Promise.resolve(true);
  return new Promise((r) => {
    waiters.push(r);
    window.setTimeout(() => {
      if (!waiters.includes(r)) return; // answered
      waiters = waiters.filter((x) => x !== r);
      if (editing && inflight) { // nobody answers: never leave the user locked in
        inflight = false;
        setStuck("failed");
      }
      r(!unsaved());
    }, SAVE_WAIT_MS);
  });
}
function setEditing(on: boolean): void {
  editing = on;
  note.classList.toggle("ed", on);
  editBtn.classList.toggle("on", on);
  editBtn.textContent = on ? "Done" : "\u270e Edit";
  if (!on) {
    window.clearTimeout(saveTimer);
    dirty = inflight = false;
    setStuck("");
    status("");
    const list = waiters;
    waiters = [];
    for (const fn of list) fn(false);
  }
}
ta.addEventListener("input", () => {
  dirty = true;
  if (stuck && stuck !== "failed") return; // the bar stays until the user chooses
  status("Unsaved");
  scheduleSave();
});
ta.addEventListener("keydown", (e) => {
  if (e.isComposing) return; // Escape cancels the conversion, not the edit
  if (e.key === "Escape") {
    e.preventDefault();
    void finishEdit();
  } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    flush();
  }
});
/** Save everything, then ask the plugin to show the reading view again. */
async function finishEdit(): Promise<void> {
  if (!editing) return;
  if (await settle()) emitV({ type: "done", id: curId });
}
/** Save before leaving the note some other way (back, close, a link), then run the move. */
async function leave(fn: () => Promise<void> | void): Promise<void> {
  if (editing && !(await settle())) return;
  await later(fn);
}

// ---- search: the field under the vault chip. The vault's own instance ranks (see float.ts); the page only shows.

type Item = { id: string; title: string; folder: string; snippet: string };
const q = $<HTMLInputElement>("q");
const res = $("res");
const SEARCH_MS = 120; // typing pauses this long before a search is asked for
let sSeq = 0; // the newest request: older answers are dropped
let items: Item[] = [];
let sel = 0;
let rKind: "recent" | "title" | "full" | "none" = "none";
let sTimer: number | undefined;
let asked = ""; // the text of the newest request
let shownFor: string | null = null; // the text the items on screen answer
let enter = false; // Enter came before its answer: open the first hit when it arrives

/** `text` into `el`, with the query's matches in bold: DOM nodes only, never markup. */
function fill(el: HTMLElement, text: string, query: string): void {
  let at = 0;
  for (const [a, b] of matchRanges(text, query)) {
    if (a > at) el.appendChild(document.createTextNode(text.slice(at, a)));
    const bold = document.createElement("b");
    bold.textContent = text.slice(a, b);
    el.appendChild(bold);
    at = b;
  }
  if (at < text.length) el.appendChild(document.createTextNode(text.slice(at)));
}

function renderResults(): void {
  res.textContent = "";
  const open = document.activeElement === q && rKind !== "none";
  res.classList.toggle("on", open);
  if (!open) return;
  const query = rKind === "recent" ? "" : q.value;
  if (rKind === "recent") {
    const h = document.createElement("div");
    h.className = "rh";
    h.textContent = "RECENTLY OPENED";
    res.appendChild(h);
  }
  items.forEach((it, i) => {
    const b = document.createElement("button");
    b.className = "ri" + (i === sel ? " sel" : "");
    b.dataset.i = String(i);
    const top = document.createElement("div");
    top.className = "rt";
    const t = document.createElement("span");
    t.className = "rn1";
    fill(t, it.title, query);
    const f = document.createElement("span");
    f.className = "rf";
    f.textContent = it.folder;
    top.append(t, f);
    b.appendChild(top);
    if (it.snippet) {
      const s = document.createElement("div");
      s.className = "rs";
      fill(s, it.snippet, query);
      b.appendChild(s);
    }
    res.appendChild(b);
  });
  const note = document.createElement("div");
  note.className = "rn";
  if (!items.length) note.textContent = rKind === "recent" ? "Nothing opened yet." : rKind === "title" ? "Searching\u2026" : "No notes found.";
  else if (rKind === "title") note.textContent = "Searching note text\u2026";
  if (note.textContent) res.appendChild(note);
}

function resetSearch(): void {
  window.clearTimeout(sTimer);
  sSeq++;
  q.value = "";
  items = [];
  sel = 0;
  enter = false;
  shownFor = null;
  rKind = "none";
  renderResults();
}

/** Asks the shown vault: the recent list for an empty field, a ranked search otherwise. */
function ask(): void {
  window.clearTimeout(sTimer);
  const text = (asked = q.value.trim());
  emitV({ type: text ? "search" : "recent", q: text, n: ++sSeq });
}

function openHit(i: number): void {
  const it = items[i];
  if (!it) return;
  selId = it.id;
  renderer?.setSelected(it.id);
  renderer?.requestRender();
  q.blur();
  emitV({ type: "open", id: it.id });
}

function moveSel(to: number): void {
  if (!items.length) return;
  sel = (to + items.length) % items.length;
  res.querySelectorAll(".ri").forEach((el, i) => el.classList.toggle("sel", i === sel));
  res.querySelectorAll(".ri")[sel]?.scrollIntoView({ block: "nearest" });
}

q.addEventListener("focus", () => {
  emit({ type: "focus" }); // typing needs the window to be the keyboard's
  ask();
});
q.addEventListener("blur", () => {
  enter = false;
  window.clearTimeout(sTimer);
  renderResults();
});
q.addEventListener("input", () => {
  enter = false;
  window.clearTimeout(sTimer);
  if (q.value.trim()) sTimer = window.setTimeout(ask, SEARCH_MS);
  else ask();
});
q.addEventListener("keydown", (e) => {
  if (e.isComposing) return; // Enter accepts the conversion
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    moveSel(sel + (e.key === "ArrowDown" ? 1 : -1));
  } else if (e.key === "Enter") {
    e.preventDefault();
    window.clearTimeout(sTimer);
    const text = q.value.trim();
    if (shownFor === text && items.length) openHit(sel);
    else {
      if (asked !== text) ask(); // the list on screen belongs to an earlier text
      enter = true;
    }
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (q.value) {
      q.value = ""; // first Esc empties the field (the recent list returns)...
      ask();
    } else q.blur(); // ...the next one leaves it
  }
});
// A click on a result must not take the focus from the field (the list would close before the click lands).
res.addEventListener("mousedown", (e) => e.preventDefault());
res.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>(".ri");
  if (b?.dataset.i) openHit(Number(b.dataset.i));
});

// ---- the moves. Growing: the leader resizes first, then animate. Shrinking: animate first, then resize.

const liveVaults = (): Vault[] =>
  [...vaults.values()].sort((a, b) => Number(b.key === lastKey) - Number(a.key === lastKey) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

function renderHeader(): void {
  const vn = $("vn");
  vn.textContent = vaults.get(curVault)?.name ?? "";
  vn.classList.toggle("pick", vaults.size >= 2);
}

/** The picker: vault name and note count, the vault chosen last first. */
function renderList(): void {
  const box = $("li");
  box.textContent = "";
  const list = liveVaults();
  if (!list.length) {
    const none = document.createElement("div");
    none.className = "none";
    none.textContent = "No vault is open.";
    box.appendChild(none);
    return;
  }
  for (const v of list) {
    const b = document.createElement("button");
    b.className = "vi" + (v.key === lastKey ? " last" : "");
    b.dataset.key = v.key;
    const t = document.createElement("span");
    t.className = "vt";
    t.textContent = v.name;
    const c = document.createElement("span");
    c.className = "vc";
    c.textContent = `${v.count.toLocaleString("en-US")} ${v.count === 1 ? "note" : "notes"}`;
    b.append(t, c);
    box.appendChild(b);
  }
}

function showList(): void {
  setView("list");
  renderList();
}

function pickVault(key: string): void {
  if (!vaults.has(key)) return;
  lastKey = key;
  useVault(key);
  setView("gal");
  renderHeader();
  renderer?.requestRender();
}

/** The window grows first, then the page morphs. */
async function growPanel(): Promise<void> {
  await guardedResize(PW, PH);
  renderer?.setActive(view === "gal");
  renderer?.requestRender();
  setMode("pn");
  await wait(MORPH_MS);
}

async function expandPanel(): Promise<void> {
  const list = liveVaults();
  if (!list.length) return;
  if (list.length === 1) {
    lastKey = list[0].key;
    useVault(list[0].key); // one vault: straight to its galaxy
    if (graphPending) applyData();
    setView("gal");
  } else {
    showList();
  }
  await growPanel();
}

/** From the square, straight into one vault's galaxy (never the list). Unknown key: the normal expand. */
async function openPanel(key: string): Promise<void> {
  if (mode !== "sq") return;
  if (!vaults.has(key)) { await expandPanel(); return; }
  lastKey = key;
  useVault(key);
  if (graphPending) applyData();
  setView("gal");
  await growPanel();
}

async function backNote(): Promise<void> {
  setEditing(false);
  if (mode !== "nt") return;
  setMode("pn");
  await wait(SLIDE_MS);
  await resize(PW, PH);
}

async function collapsePanel(): Promise<void> {
  setEditing(false);
  setMode("sq"); // the page shows the square again first...
  await wait(CLOSE_MS);
  renderer?.setActive(false);
  await guardedResize(SQ, SQ); // ...and only then does the window shrink
}

async function toggle(): Promise<void> {
  if (mode === "sq") await expandPanel();
  else {
    if (mode === "nt") await backNote();
    await collapsePanel();
  }
}

/** The vault being shown has gone: back to the list, or to the square when none is left. */
function lostCurrent(): void {
  disposeRenderer();
  curVault = "";
  resetSearch();
  renderHeader();
  if (mode === "sq") return;
  void later(async () => {
    if (mode === "nt") await backNote();
    if (mode === "pn") {
      if (vaults.size) showList();
      else await collapsePanel();
    }
  });
}

// ---- the registry's upkeep

function leaderKey(): string {
  let best: Vault | null = null;
  const now = Date.now();
  // A vault kept only for its unsaved text no longer beats: it cannot lead.
  for (const v of vaults.values()) if (now - v.beat <= STALE_MS) if (!best || v.regAt < best.regAt || (v.regAt === best.regAt && v.key < best.key)) best = v;
  return best?.key ?? "";
}

/** Drops vaults that stopped beating, and closes the page when nobody has beaten for a while. */
let lastSweep = Date.now();
function sweep(): void {
  const now = Date.now();
  // This page itself stood still (the computer slept): nobody could beat, so nobody is stale yet.
  if (now - lastSweep > STALE_MS - 1000) {
    for (const v of vaults.values()) v.beat = now;
    lastAny = now;
  }
  lastSweep = now;
  let changed = false;
  for (const v of [...vaults.values()]) {
    if (now - v.beat <= STALE_MS) continue;
    if (v.key === curVault && unsaved()) continue; // its text may still be saved or copied
    vaults.delete(v.key);
    delete qs[v.key];
    changed = true;
    if (v.key === curVault) lostCurrent();
  }
  if (changed) {
    renderHeader();
    if (view === "list") renderList();
  }
  if (!vaults.size && now - lastAny > GONE_MS) {
    api.onClose?.();
    try { window.close(); } catch { /* the plugin side destroys a window that stays */ }
  }
}
window.setInterval(sweep, 1000);

// ---- the plugin's handle (every instance calls this with its own vault key)

Object.assign(api, {
  /** A vault's instance joins (or re-joins after a reload: the same key keeps its place and its data). */
  register(key: string, name: string): void {
    const now = Date.now();
    const old = vaults.get(key);
    vaults.set(key, { key, name, regAt: old?.regAt ?? now, beat: now, count: old?.count ?? 0, json: old?.json ?? "" });
    qs[key] = []; // a fresh instance never inherits events meant for the one before it
    if (key === curVault && inflight) { // ...so a save that was on its way is sent again
      inflight = false;
      dirty = true;
      window.setTimeout(flush, 0);
    }
    lastAny = now;
    if (!curVault && vaults.size === 1) useVault(key); // laid out in the background, while hidden
    renderHeader();
    if (view === "list") renderList();
  },
  /** Every second. false = the page had dropped this vault: register again. */
  beat(key: string): boolean {
    const v = vaults.get(key);
    if (!v) return false;
    v.beat = lastAny = Date.now();
    return true;
  },
  /** The instance leaves cleanly. Returns how many vaults remain. */
  unregister(key: string): number {
    if (vaults.delete(key)) {
      delete qs[key];
      if (key === curVault) lostCurrent();
      renderHeader();
      if (view === "list") renderList();
    }
    return vaults.size;
  },
  /** The vault's Motion setting: "off" stills the panel too. */
  motion(key: string, setting: string): void {
    motions.set(key, setting);
    if (key === curVault) applyMotion();
  },
  /** The vault's Design setting. Sent before the vault registers, and again when it changes. */
  design(key: string, name: string): void {
    designs.set(key, readDesign(name));
    if (key === curVault) void later(redesign); // after any opening or closing that is under way
  },
  /** Save what is being typed (in vault `key`'s note, or any when absent). False: text is left that cannot be saved. */
  settle: (key?: string): Promise<boolean> => (editing && (!key || key === curVault) ? settle() : Promise.resolve(true)),
  /** A note got a new path while it is open here. */
  renamed(key: string, from: string, to: string, title: string): void {
    if (key !== curVault || curId !== from) return;
    curId = to;
    $("ntitle").textContent = title;
    if (inflight) { // that save named the old path: send it again
      inflight = false;
      dirty = true;
      scheduleSave();
    }
  },
  /** The vault's answer to a search or a recent-list request (items as JSON). Older answers are dropped. */
  results(key: string, n: number, kind: string, json: string): void {
    if (key !== curVault || n !== sSeq || (kind !== "recent" && kind !== "title" && kind !== "full")) return;
    const list = JSON.parse(json) as Item[];
    shownFor = asked;
    items = list.filter((it) => it && typeof it.id === "string").slice(0, kind === "recent" ? 10 : 20);
    sel = 0;
    rKind = kind;
    renderResults();
    if (enter && items.length) openHit(0);
    if (kind !== "title") enter = false; // that was the last answer
  },
  /** The oldest live registration does the window-level work. */
  leader: (): string => {
    sweep();
    return leaderKey();
  },
  /** For the plugin side: how long the registry has been empty (0 while any vault is registered). */
  emptyFor: (): number => (vaults.size ? 0 : Date.now() - lastAny),
  /** Test hook: who is registered. */
  list: (): string => JSON.stringify(liveVaults().map((v) => ({ key: v.key, name: v.name, count: v.count }))),
  view: (): string => JSON.stringify({ mode, view, cur: curVault, last: lastKey, leader: leaderKey(), seed: seedName, selected: selId, design: shown }),
  /** Test hook: a note event, as if a star had been clicked. */
  testEmit: (e: FloatEvent): void => emitV(e),
  /** This vault's snapshot (JSON of a VaultSnapshot) and note count. The layout runs here, in the background. */
  setData(key: string, json: string, count: number): void {
    const v = vaults.get(key);
    if (!v) return;
    v.json = json;
    v.count = count;
    if (view === "list") renderList();
    if (key !== curVault) return;
    snapshotJson = json;
    graphPending = true;
    if (renderer) window.setTimeout(() => graphPending && applyData(), 30);
  },
  /** One instance's turn: its own events, and the leader's when it leads. */
  pull(key: string): string {
    sweep();
    const lead = leaderKey() === key;
    const out = { reg: vaults.has(key), lead, m: mode, ev: qs[key]?.splice(0) ?? [], lev: lead ? qs[LEADER].splice(0) : [] };
    return JSON.stringify(out);
  },
  /** Sidebar button: open the panel in vault `key`'s galaxy. Does nothing when the panel or a note is open. */
  open(key: string): Promise<void> {
    return later(() => openPanel(key));
  },
  /** The leader has resized the window. */
  sized(n: number): void {
    acks.get(n)?.();
    acks.delete(n);
  },
  /** html is already sanitised by the plugin. Always shows the reading view. */
  async showNote(key: string, html: string, title: string, id: string): Promise<void> {
    if (key !== curVault || mode === "sq" || (mode === "pn" && view !== "gal")) return;
    if (unsaved()) return; // typed on after Done: stay in the editor
    setEditing(false);
    curId = id;
    $("ntitle").textContent = title;
    const body = $("nbody");
    body.innerHTML = html || '<p class="empty">This note is empty.</p>';
    body.scrollTop = 0;
    $("tip").classList.remove("on");
    if (mode !== "nt") {
      await later(async () => {
        if (mode !== "pn") return;
        await resize(NW, PH);
        setMode("nt");
        await wait(SLIDE_MS);
      });
    }
  },
  /** The raw markdown (frontmatter included), for the editor. `text` is also the new save base. */
  startEdit(key: string, id: string, text: string, message = ""): void {
    // A late answer (the user has gone back) or a second one (a double click) must not touch the editor.
    if (key !== curVault || mode !== "nt" || id !== curId || (editing && stuck !== "conflict")) return;
    setEditing(false); // clears any earlier conflict or unsaved state
    setEditing(true);
    base = text;
    const ends = text.match(/\r?\n/g) ?? [];
    crlf = ends.filter((x) => x.length === 2).length * 2 > ends.length;
    ta.value = text;
    status(message);
    emit({ type: "focus" }); // the note's window must take the keyboard while the user types
    ta.focus();
    ta.setSelectionRange(0, 0);
    ta.scrollTop = 0;
  },
  /** The plugin wrote `text`: it is the new base. */
  saved(key: string, id: string, text: string): void {
    if (key !== curVault || !editing || id !== curId) return;
    base = text;
    inflight = false;
    if (stuck === "failed") setStuck(""); // a slow answer, not a failed one
    if (edited() === text) {
      dirty = false;
      status("Saved");
    } else {
      status("Unsaved");
      if (waiters.length) flush(); // someone is waiting to leave
      else scheduleSave();
    }
    release();
  },
  /** The file changed under us: keep the user's text and offer to reload. */
  conflict(key: string, id: string): void {
    if (key !== curVault || !editing || id !== curId) return;
    inflight = false;
    setStuck("conflict");
    release();
  },
  /** The save did not work: the file is gone, or could not be written. */
  failed(key: string, id: string, gone = false): void {
    if (key !== curVault || !editing || id !== curId) return;
    inflight = false;
    setStuck(gone ? "gone" : "failed");
    release();
  },
  /** Test hook: where the editor stands. */
  editState: () => ({ editing, dirty, inflight, conflict: stuck === "conflict", stuck, base, text: ta.value }),
});
w.__ss = api;

// ---- buttons
const on = (id: string, fn: () => void): void => $(id).addEventListener("click", fn);
// The square: the whole thing is one target. A press starts the window following the pointer at
// once (the leader moves it); moving more than DRAG_SLOP makes it a drag, releasing sooner is a click.
{
  const hit = $("hit");
  let down: { id: number; x: number; y: number } | null = null;
  let dragging = false;
  const endDrag = (): void => { dragging = false; document.body.classList.remove("dg"); };
  hit.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || down || mode !== "sq") return;
    down = { id: e.pointerId, x: e.screenX, y: e.screenY }; // screen coordinates: the window moves under the pointer
    try { hit.setPointerCapture(e.pointerId); } catch { /* synthetic pointers */ }
    emit({ type: "drag-start", t: Date.now() });
  });
  hit.addEventListener("pointermove", (e) => {
    if (!down || e.pointerId !== down.id || dragging) return;
    if (Math.hypot(e.screenX - down.x, e.screenY - down.y) > DRAG_SLOP) { dragging = true; document.body.classList.add("dg"); }
  });
  const release = (e: PointerEvent, cancelled: boolean): void => {
    if (!down || e.pointerId !== down.id) return;
    down = null;
    try { hit.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    const wasDrag = dragging;
    endDrag();
    emit({ type: "drag-end", t: Date.now() });
    if (!wasDrag && !cancelled) void later(toggle); // a click flips the square: two quick clicks are open, then close
  };
  hit.addEventListener("pointerup", (e) => release(e, false));
  hit.addEventListener("pointercancel", (e) => release(e, true));
  hit.addEventListener("lostpointercapture", (e) => release(e, true));
}
const closeAll = async (): Promise<void> => {
  if (mode === "nt") await backNote();
  if (mode === "pn") await collapsePanel();
};
on("x", () => void later(closeAll));
on("x2", () => void leave(closeAll));
on("back", () => void leave(backNote));
on("strip", () => void leave(backNote));
on("obs", () => void leave(() => emitV({ type: "obsidian", id: curId })));
on("edit", () => {
  if (editing) void finishEdit();
  else emitV({ type: "edit", id: curId });
});
on("reload", () => (stuck === "conflict" ? emitV({ type: "reload", id: curId }) : flush()));
on("copy", () => {
  const { selectionStart, selectionEnd } = ta;
  ta.focus();
  ta.select();
  const ok = document.execCommand("copy"); // a data: page has no navigator.clipboard
  ta.setSelectionRange(selectionStart, selectionEnd);
  if (!ok) emit({ type: "copy", text: ta.value }); // the plugin side has a clipboard of its own
  status("Copied");
});
on("drop", () => void later(backNote));
on("vn", () => {
  if (vaults.size >= 2 && mode === "pn" && view === "gal") showList();
});
$("li").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>(".vi");
  if (b?.dataset.key) pickVault(b.dataset.key);
});
window.addEventListener("focus", () => {
  if (editing) ta.focus();
});
$("nbody").addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest("a");
  e.preventDefault();
  const href = a?.getAttribute("data-href");
  if (href) void leave(() => emitV({ type: "link", href, from: curId }));
});
// A page this small never needs to navigate, scroll the window or show a menu.
document.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => e.preventDefault());
