import { debounce, getAllTags, Notice, TFile } from "obsidian";
import VIEWER from "virtual:float-viewer";
import { GONE_MS, MARKER, PAGE_HTML, SQ } from "./float/page";
import { readNote } from "./float/reader";
import { rankNotes, type SearchDoc } from "./tools/note-search";
import type SecondSightPlugin from "./main";
import { readSnapshot } from "./vault-snapshot";

// The floating galaxy: ONE frameless, transparent, always-on-top BrowserWindow shared by every open
// vault that has Second Sight. The window lives in Obsidian's main process, so it outlives a vault
// window's reload, and every vault window runs its own copy of this plugin in its own renderer.
// So an instance never assumes it made the window: it FINDS it by a marker in the page URL, joins
// its registry (src/float/viewer.ts), and keeps beating while it lives.
//   - Each instance supplies its own vault's snapshot, and does the note reads and writes for it.
//   - One instance, the leader (the page names the oldest live registration), does the window-level
//     work: resizing, the drag loop, focus. If it stops beating, the page names the next one.
// The page is a data: URL with no network; the viewer script is embedded in main.js and injected after
// load. The only write in the whole plugin lives here: a user's edit in the note view, saved with
// vault.process (it refuses to write if the file changed since the editor loaded it).
// Vault paths never go into the page: only a hashed key and the vault's name.

/* eslint-disable @typescript-eslint/no-explicit-any */
const TAG = "[second-sight float]";
const TICK_MS = 100; // the base tick (a worker, so a backgrounded vault window is not throttled)
const SLOW_EVERY = 10; // idle square: pull every 10th tick (1 s); beat on the same count
const FIND_EVERY = 20; // not attached: look for the square every 2 s

const CLOSED = "the window closed";
const ASK_MS = 5000; // a window that does not answer by now is gone
const SETTLE_MS = 5000; // closing waits this long for the last save

const DRAG_MS = 8; // the window follows the cursor this often while dragging
const DRAG_PULL_MS = 16; // and the page's queue is read this often, so drag-end arrives quickly
const DRAG_MAX_MS = 15000; // safety: a drag never runs longer than this...
const DRAG_IDLE_MS = 3000; // ...or this long without the cursor moving
const DRAG_STALE_MS = 2000; // a drag-start older than this belongs to a leader that died

const RECENT_MAX = 10; // the "recently opened" list
const BODY_CHUNK_MS = 8; // body reads work this long, then give the window a turn
const BODY_MAX_CHARS = 60000; // a note's text is searched up to here

type FloatEvent = { type: string; q?: string; id?: string; href?: string; from?: string; text?: string; base?: string; w?: number; h?: number; n?: number; t?: number };
type Box = { x: number; y: number; width: number; height: number };
type Pulled = { reg: boolean; lead: boolean; m: string; ev: FloatEvent[]; lev: FloatEvent[] };

function getRemote(): any | null {
  try {
    const r = (window as any).require?.("electron")?.remote;
    if (r?.BrowserWindow) return r;
  } catch (e) { console.warn(TAG, "electron.remote failed:", e); }
  try {
    const r = (window as any).require?.("@electron/remote");
    if (r?.BrowserWindow) return r;
  } catch (e) { console.warn(TAG, "@electron/remote failed:", e); }
  return null;
}

/** A short stable id for this vault: a hash of its folder path (the path itself never leaves this function). */
function vaultKey(app: any): string {
  let src = "";
  try { src = String(app.vault.adapter?.getBasePath?.() ?? ""); } catch { /* not a desktop adapter */ }
  if (!src) src = "name:" + app.vault.getName();
  let h1 = 0xdeadbeef ^ 7;
  let h2 = 0x41c6ce57 ^ 7;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return "v" + (h2 >>> 0).toString(36).padStart(7, "0") + (h1 >>> 0).toString(36).padStart(7, "0");
}

/** A repeating tick from a worker (not throttled when the window is in the background); falls back to a timer. */
function ticker(ms: number, fn: () => void): () => void {
  const fallback = (): (() => void) => {
    const id = window.setInterval(fn, ms);
    return () => window.clearInterval(id);
  };
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: "text/javascript" }));
    const wk = new Worker(url);
    URL.revokeObjectURL(url);
    let stop = (): void => wk.terminate();
    wk.onmessage = fn;
    wk.onerror = () => { wk.terminate(); stop = fallback(); };
    return () => stop();
  } catch { return fallback(); }
}

export interface FloatController {
  /** Close the square if one is open, else create one (what the ribbon icon and the command do). */
  toggle(): void;
  /** Open the floating panel in this vault's galaxy; brings the square back first if it was hidden. */
  open(): Promise<void>;
  /** The Design setting changed: draw this vault's panel with the new one. */
  redesign(): void;
  /** On: join or create the square now. Off: this vault leaves it (the square closes when no vault is left). */
  setEnabled(on: boolean): void;
  /** True while a square exists (this vault's or another vault's). */
  isOpen(): boolean;
}

export function registerFloat(plugin: SecondSightPlugin): FloatController {
  const app = plugin.app;
  const key = vaultKey(app);
  const vname = app.vault.getName();
  let win: any = null;
  let remote: any = null;
  let stopTick: (() => void) | null = null;
  let onTitle: ((ev: any, title: string) => void) | null = null;
  let tick = 0;
  let lastSent = "";
  let pageMode = "sq";
  let leading = false;
  let unloaded = false;
  const pending: FloatEvent[] = [];
  let draining = false;
  let pulling = false;
  let pullAgain = false;
  let joining = false;
  let creating = false;
  let enabled = plugin.settings.float; // off: this vault never searches for, attaches to or creates a square by itself

  let manual = false; // the setting is off, but the user asked for the square: it stays until it is closed
  let square: { home: Box; last: Box } | null = null; // where the square stood before it grew, and where we last put the window

  const alive = (): boolean => { try { return !!win && !win.isDestroyed(); } catch { return false; } };
  /** Calls into the page still waiting: a destroyed window may never answer, so detach() ends them. */
  const waiting = new Set<(e: Error) => void>();
  const run = (js: string): Promise<any> =>
    new Promise((res, rej) => {
      waiting.add(rej);
      const over = <T>(fn: (v: T) => void) => (v: T): void => { waiting.delete(rej); fn(v); };
      win.webContents.executeJavaScript(js).then(over(res), over(rej));
    });
  /** The same for a window that is not ours (yet), with a time limit. */
  const ask = (w: any, js: string): Promise<any> =>
    Promise.race([w.webContents.executeJavaScript(js), new Promise((_, rej) => window.setTimeout(() => rej(new Error(CLOSED)), ASK_MS))]);
  // Anything sent into the page goes through JSON.stringify.
  const lit = (value: unknown): string => JSON.stringify(value);
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  const fail = (what: string, e: unknown): void => {
    console.warn(TAG, what, e);
    if ((e as Error)?.message === CLOSED) return; // the user closed the window meanwhile: nothing went wrong
    new Notice(`Floating galaxy: ${what} (${(e as Error)?.message ?? e})`);
  };

  // ---- finding the one square among Obsidian's windows

  const urlOf = (w: any): string => { try { return w.webContents.getURL() as string; } catch { return ""; } };
  const allSquares = (): any[] => {
    try {
      return remote.BrowserWindow.getAllWindows().filter((w: any) => !w.isDestroyed() && urlOf(w).includes(MARKER));
    } catch (e) { console.warn(TAG, "window search failed:", e); return []; }
  };
  const findSquare = (): any | null => allSquares()[0] ?? null;
  /** Squares from before the marker existed (v0.3): they would be a second one on screen. */
  const sweepLegacy = (): void => {
    try {
      for (const w of remote.BrowserWindow.getAllWindows()) {
        if (w.isDestroyed()) continue;
        const url = urlOf(w);
        if (!url.startsWith("data:text/html") || url.includes(MARKER)) continue;
        let page = "";
        try { page = decodeURIComponent(url.slice(0, 20000)); } catch { continue; }
        if (page.includes("<div id=stage>") && page.includes("<div id=nconf>")) { console.warn(TAG, "closing an old floating square"); w.destroy(); }
      }
    } catch (e) { console.warn(TAG, "legacy sweep failed:", e); }
  };

  // ---- dragging the square (the leader only): the page reports press and release, the window follows the cursor here
  let dragTimer: number | null = null;
  let dragPull: number | null = null;
  const stopDrag = (): void => {
    if (dragTimer !== null) { window.clearInterval(dragTimer); dragTimer = null; }
    if (dragPull !== null) { window.clearInterval(dragPull); dragPull = null; }
  };
  const startDrag = (): void => {
    if (!alive()) return;
    stopDrag();
    try {
      const c0 = remote.screen.getCursorScreenPoint();
      const [wx, wy] = win.getPosition();
      const dx = c0.x - wx;
      const dy = c0.y - wy;
      const t0 = Date.now();
      let last = { x: c0.x, y: c0.y };
      let lastMove = t0;
      dragTimer = window.setInterval(() => {
        try {
          if (!alive() || !leading || Date.now() - t0 > DRAG_MAX_MS) { stopDrag(); return; }
          const c = remote.screen.getCursorScreenPoint();
          if (c.x !== last.x || c.y !== last.y) { last = { x: c.x, y: c.y }; lastMove = Date.now(); }
          else if (Date.now() - lastMove > DRAG_IDLE_MS) { stopDrag(); return; }
          const wa = remote.screen.getDisplayNearestPoint(c).workArea;
          const [w, h] = win.getSize();
          win.setPosition(clamp(c.x - dx, wa.x, wa.x + wa.width - w), clamp(c.y - dy, wa.y, wa.y + wa.height - h), false);
        } catch (e) { console.warn(TAG, "drag step failed:", e); stopDrag(); }
      }, DRAG_MS);
      dragPull = window.setInterval(() => void process("drag"), DRAG_PULL_MS);
    } catch (e) { console.warn(TAG, "drag failed:", e); stopDrag(); }
  };

  /** Instantly resize, keeping the right edge and vertical centre, clamped onto the screen. */
  const place = (w: number, h: number): void => {
    const cur: Box = win.getBounds();
    const wa = remote.screen.getDisplayMatching(cur).workArea;
    // Near an edge the panel is pushed onto the screen; the square then goes back to where it was, unless the panel was dragged.
    if (cur.width === SQ) square = { home: cur, last: cur };
    else if (square && Math.abs(cur.x - square.last.x) + Math.abs(cur.y - square.last.y) > 2) square = null;
    const home = w === SQ ? square?.home : undefined;
    const x = clamp(home ? home.x : cur.x + cur.width - w, wa.x, wa.x + wa.width - w);
    const y = clamp(home ? home.y : cur.y + Math.round((cur.height - h) / 2), wa.y, wa.y + wa.height - h);
    win.setBounds({ x, y, width: w, height: h }, false);
    if (square) square.last = win.getBounds();
  };

  /**
   * The note's own window must take the keyboard while the user types in it. Only the page gets focus here.
   * Window focus and the app-level focus call would activate Obsidian, and macOS then jumps to the Space that holds
   * Obsidian's main window. The click already made the panel the keyboard's, so the keys only need to reach the page.
   */
  const focusWindow = (): void => {
    try {
      win.webContents.focus();
    } catch (err) { console.warn(TAG, "focus failed:", err); }
  };

  /** Window-level events: only the leader gets them. */
  const handleLeader = (e: FloatEvent): void => {
    switch (e.type) {
      case "size":
        if (typeof e.w === "number" && typeof e.h === "number") {
          try { place(e.w, e.h); } catch (err) { console.warn(TAG, "resize failed:", err); }
        }
        if (typeof e.n === "number") void run(`window.__ss.sized(${lit(e.n)})`).catch(() => undefined);
        break;
      case "drag-start":
        if (Date.now() - (e.t ?? 0) < DRAG_STALE_MS) startDrag();
        break;
      case "drag-end":
        stopDrag();
        break;
      case "focus":
        focusWindow();
        break;
      case "copy":
        try { remote.clipboard.writeText(e.text ?? ""); } catch (err) { fail("could not copy", err); }
        break;
    }
  };

  // ---- this vault's data and notes

  /** Sends the vault to the page, which lays it out in the background. Skips an unchanged snapshot. */
  const sendData = (): Promise<any> => {
    const snap = readSnapshot(app);
    const json = JSON.stringify(snap);
    if (json === lastSent) return Promise.resolve();
    lastSent = json;
    return run(`window.__ss.setData(${lit(key)}, ${lit(json)}, ${lit(snap.files.length)})`).catch((e: unknown) => {
      lastSent = ""; // it never arrived: the next refresh sends it again
      throw e;
    });
  };

  // ---- search (read-only: metadataCache and vault.cachedRead; its own state, off the event queue)

  const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(",").map((x) => x.trim()) : []).filter(Boolean);
  let docs: SearchDoc[] = [];
  let docsDirty = true;
  const bodies = new Map<string, { mtime: number; text: string }>(); // by path, valid while the file's mtime is the same
  let bodiesLoad: Promise<void> | null = null;
  let bodiesDone = false;
  let latest = 0; // the newest search the page asked for

  const markDirty = (): void => { docsDirty = true; };
  plugin.registerEvent(app.metadataCache.on("changed", markDirty));
  plugin.registerEvent(app.vault.on("create", markDirty));
  plugin.registerEvent(app.vault.on("delete", markDirty));
  plugin.registerEvent(app.vault.on("rename", markDirty));

  const attachBody = (d: SearchDoc): void => {
    const b = bodies.get(d.id);
    d.body = b && b.mtime === d.mtime ? b.text : undefined;
  };
  const buildDocs = (): SearchDoc[] => {
    if (!docsDirty) return docs;
    docsDirty = false;
    docs = app.vault.getMarkdownFiles().map((f) => {
      const c = app.metadataCache.getFileCache(f);
      const fm = c?.frontmatter as Record<string, unknown> | undefined;
      const d: SearchDoc = {
        id: f.path,
        title: f.basename,
        folder: f.parent?.path === "/" ? "" : (f.parent?.path ?? ""),
        aliases: [...asList(fm?.aliases), ...asList(fm?.alias)],
        headings: (c?.headings ?? []).map((h) => h.heading),
        tags: (c ? (getAllTags(c) ?? []) : []).map((t) => t.replace(/^#/, "")),
        mtime: f.stat.mtime,
      };
      attachBody(d);
      return d;
    });
    bodiesDone = docs.every((d) => d.body !== undefined); // a new or changed file needs its text read
    return docs;
  };

  /** Reads every note's text once, in short slices so the window never freezes. Cached by mtime. */
  const loadBodies = (): Promise<void> => {
    if (bodiesLoad) return bodiesLoad;
    bodiesLoad = (async () => {
      try {
        for (let i = 0; i < 1000; i++) { // a pass can be restarted by a change; this bounds the retries
          const list = buildDocs();
          let t0 = performance.now();
          for (const d of list) {
            if (unloaded) return;
            if (d.body === undefined) {
              const f = app.vault.getAbstractFileByPath(d.id);
              if (f instanceof TFile) {
                try {
                  const raw = await app.vault.cachedRead(f);
                  const text = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").slice(0, BODY_MAX_CHARS);
                  bodies.set(d.id, { mtime: d.mtime, text });
                  d.body = text;
                } catch (e) { console.warn(TAG, "could not read a note for search:", e); }
              }
            }
            if (performance.now() - t0 > BODY_CHUNK_MS) {
              await new Promise<void>((r) => window.setTimeout(r, 0));
              t0 = performance.now();
            }
          }
          if (!docsDirty) { bodiesDone = true; return; }
        }
      } finally { bodiesLoad = null; }
    })();
    return bodiesLoad;
  };

  const recentFiles = (): TFile[] => {
    const out: TFile[] = [];
    for (const path of app.workspace.getLastOpenFiles()) {
      const f = app.vault.getAbstractFileByPath(path);
      if (f instanceof TFile && f.extension === "md") out.push(f);
      if (out.length >= RECENT_MAX) break;
    }
    return out;
  };
  const folderOf = (f: TFile): string => (f.parent?.path === "/" ? "" : (f.parent?.path ?? ""));

  const reply = async (n: number, kind: "recent" | "title" | "full", items: Array<{ id: string; title: string; folder: string; snippet: string }>): Promise<void> => {
    if (alive()) await run(`window.__ss.results(${lit(key)}, ${lit(n)}, ${lit(kind)}, ${lit(JSON.stringify(items))})`);
  };

  const sendRecent = async (n: number): Promise<void> => {
    latest = n;
    await reply(n, "recent", recentFiles().map((f) => ({ id: f.path, title: f.basename, folder: folderOf(f), snippet: "" })));
  };

  /** Title-and-metadata results at once, then results that include note text when it is loaded. Never awaited by the event queue. */
  const sendSearch = async (n: number, q: string): Promise<void> => {
    latest = n;
    const send = async (kind: "title" | "full"): Promise<void> => {
      const list = buildDocs();
      const byId = new Map(list.map((d) => [d.id, d]));
      const recent = recentFiles().map((f) => f.path);
      const hits = rankNotes(list, q, recent, Date.now()).slice(0, 20);
      await reply(n, kind, hits.map((h) => { const d = byId.get(h.id)!; return { id: d.id, title: d.title, folder: d.folder, snippet: h.snippet }; }));
    };
    buildDocs();
    if (bodiesDone) { await send("full"); return; }
    await send("title");
    await loadBodies();
    if (latest === n && !unloaded) await send("full");
  };

  const showNote = async (id: string): Promise<void> => {
    const file = fileOf(id);
    if (!file) return;
    const note = await readNote(app, file);
    if (!alive()) return;
    await run(`window.__ss.showNote(${lit(key)}, ${lit(note.html)}, ${lit(note.title)}, ${lit(file.path)})`);
  };

  /** A note, or null. Only Markdown: any other file read as text and saved again would be destroyed. */
  const fileOf = (id?: string): TFile | null => {
    const f = id ? app.vault.getAbstractFileByPath(id) : null;
    return f instanceof TFile && f.extension === "md" ? f : null;
  };

  const startEdit = async (id: string): Promise<void> => {
    const file = fileOf(id);
    if (!file) return;
    const text = await app.vault.read(file);
    if (!alive()) return;
    await run(`window.__ss.startEdit(${lit(key)}, ${lit(file.path)}, ${lit(text)}, "")`);
  };

  /** The user's edit. vault.process refuses (throws) if the file is no longer what the editor loaded. */
  const save = async (e: FloatEvent): Promise<void> => {
    const file = fileOf(e.id);
    if (typeof e.text !== "string" || typeof e.base !== "string") return;
    if (!file) { // moved or deleted: the page must hear it, or it waits for ever
      if (alive()) await run(`window.__ss.failed(${lit(key)}, ${lit(e.id ?? "")}, true)`);
      return;
    }
    const text = e.text;
    const base = e.base;
    try {
      await app.vault.process(file, (current) => {
        if (current !== base && current !== text) throw new Error("changed elsewhere");
        return text;
      });
    } catch (err) {
      const changed = (err as Error)?.message === "changed elsewhere";
      if (!changed) fail("could not save", err);
      else console.warn(TAG, "save refused: the note changed in Obsidian");
      if (alive()) await run(`window.__ss.${changed ? "conflict" : "failed"}(${lit(key)}, ${lit(file.path)})`);
      return;
    }
    if (alive()) await run(`window.__ss.saved(${lit(key)}, ${lit(file.path)}, ${lit(text)})`);
  };

  const openInObsidian = async (id: string): Promise<void> => {
    await plugin.openNote(id, false);
    try { remote.getCurrentWindow().focus(); remote.app.focus({ steal: true }); } catch (err) { console.warn(TAG, "focus failed:", err); } // this vault's own window
  };

  /** Note events: the page sends them to the vault whose galaxy is showing, so they always land here for this vault. */
  const handle = async (e: FloatEvent): Promise<void> => {
    switch (e.type) {
      case "edit":
      case "reload":
        if (e.id) await startEdit(e.id);
        break;
      case "save":
        await save(e);
        break;
      case "done":
      case "open":
        if (e.id) await showNote(e.id);
        break;
      case "recent":
        if (typeof e.n === "number") void sendRecent(e.n).catch((err: unknown) => console.warn(TAG, "recent list failed:", err));
        break;
      case "search":
        if (typeof e.n === "number" && typeof e.q === "string") void sendSearch(e.n, e.q).catch((err: unknown) => console.warn(TAG, "search failed:", err));
        break;
      case "link": {
        if (!e.href) break;
        const target = app.metadataCache.getFirstLinkpathDest(e.href.split("#")[0], e.from ?? "");
        if (target?.extension === "md") await showNote(target.path);
        else if (target) await openInObsidian(target.path); // a PDF, an image, a canvas: Obsidian's own viewers
        break;
      }
      case "obsidian":
        if (e.id) await openInObsidian(e.id);
        break;
    }
  };

  /** Handles queued events strictly in order. Nothing is dropped: events that arrive meanwhile wait their turn. */
  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      while (pending.length && alive()) {
        const e = pending.shift() as FloatEvent;
        try { await handle(e); } catch (err) { fail("something went wrong", err); }
      }
    } finally { draining = false; }
  };

  /** Page events arrive on a title change (instant); the poll catches any that were missed. */
  const process = async (via: string): Promise<void> => {
    if (!alive()) return;
    if (pulling) { pullAgain = true; return; } // a title event mid-pull triggers another pull, never a wait for the poll
    pulling = true;
    try {
      do {
        pullAgain = false;
        const got = JSON.parse(await run(`window.__ss.pull(${lit(key)})`)) as Pulled;
        pageMode = got.m;
        leading = got.lead;
        if (!got.lead) stopDrag(); // a leader that lost the lead stops following the cursor
        if (!got.reg) void join(); // the page dropped us (a long stall): register again
        for (const e of got.lev) { console.debug(TAG, "leader event", e.type, "via", via); handleLeader(e); }
        for (const e of got.ev) { console.debug(TAG, "event", e.type, "via", via); pending.push(e); }
        if (got.ev.length) void drain();
      } while (pullAgain && alive());
    } catch (e) { console.warn(TAG, "pull failed:", e); }
    pulling = false;
  };

  const pointerOver = (): boolean => {
    try {
      const p = remote.screen.getCursorScreenPoint();
      const b = win.getBounds();
      return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    } catch { return false; }
  };

  // ---- joining the square

  const sendMotion = (): Promise<any> => run(`window.__ss.motion(${lit(key)}, ${lit(plugin.settings.motion)})`);
  /** The square may come from another vault's older version, which only knows the galaxy: then this does nothing. */
  const sendDesign = (): Promise<any> => run(`window.__ss.design?.(${lit(key)}, ${lit(plugin.settings.design)})`);

  /** Registers this vault in the page and sends its data. Safe to repeat. */
  const join = async (): Promise<void> => {
    if (joining || !alive()) return;
    joining = true;
    try {
      await sendDesign(); // first: registering may already draw it
      await run(`window.__ss.register(${lit(key)}, ${lit(vname)})`);
      await sendMotion();
      lastSent = "";
      await sendData();
    } catch (e) { console.warn(TAG, "join failed:", e); } finally { joining = false; }
  };

  const hook = (w: any): void => {
    try {
      const wc = w.webContents;
      wc.on("will-navigate", (ev: any) => ev.preventDefault());
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      // No ev.preventDefault() in the title listener: through electron.remote it runs asynchronously.
      onTitle = (_ev: any, title: string) => {
        if (typeof title === "string" && title.startsWith("ss:")) void process("title");
      };
      wc.on("page-title-updated", onTitle);
    } catch (e) { console.warn(TAG, "event hookup failed (polling only):", e); }
  };
  const unhook = (): void => {
    try { if (alive() && onTitle) win.webContents.removeListener("page-title-updated", onTitle); } catch { /* the window is going away */ }
    onTitle = null;
  };

  const detach = (): void => {
    stopDrag();
    unhook();
    win = null;
    square = null;
    for (const end of [...waiting]) end(new Error(CLOSED));
    waiting.clear();
    pending.length = 0;
    joining = pulling = pullAgain = false;
    lastSent = "";
    leading = false;
    pageMode = "sq";
  };

  /** Joins a square that already exists. False when it is not ready (the creator is still loading it) or is a leftover. */
  const attach = async (w: any): Promise<boolean> => {
    try {
      const ready = await ask(w, "typeof window.__ss==='object'&&typeof window.__ss.register==='function'");
      if (!ready) return false;
      const empty: number = await ask(w, "window.__ss.emptyFor()");
      if (empty >= GONE_MS) { console.warn(TAG, "closing a square nobody was feeding"); w.destroy(); return false; } // window.close() did not work
      win = w;
      hook(w);
      await join();
      return true;
    } catch (e) {
      console.warn(TAG, "attach failed:", e);
      if (win === w) detach();
      return false;
    }
  };

  /** While not attached: look for the square, so a vault joins one that another vault created. */
  let searching = false;
  const search = async (): Promise<void> => {
    if (searching || alive() || unloaded || !enabled) return;
    searching = true;
    try {
      sweepLegacy();
      const w = findSquare();
      if (w) await attach(w);
    } finally { searching = false; }
  };

  const onTick = (): void => {
    if (unloaded) return;
    tick++;
    if (!alive()) {
      if (win) detach(); // destroyed: closed by the command, by its own page, or by another vault
      if (enabled && tick % FIND_EVERY === 0) void search();
      return;
    }
    if (tick % SLOW_EVERY === 0) {
      void run(`window.__ss.beat(${lit(key)})`).then((ok: boolean) => { if (!ok) void join(); }).catch((e: unknown) => console.warn(TAG, "beat failed:", e));
    }
    if (pageMode !== "sq" || tick % SLOW_EVERY === 0) { void process("poll-fast"); return; }
    if (pointerOver()) void process("poll-hover");
  };

  const refresh = debounce(() => {
    if (alive()) void sendData().catch((e: unknown) => console.warn(TAG, "refresh failed:", e));
  }, 1500, true);

  const create = async (): Promise<void> => {
    if (creating) return;
    creating = true;
    try {
      await createSquare();
    } finally { creating = false; }
  };

  const createSquare = async (): Promise<void> => {
    try {
      sweepLegacy();
      const have = findSquare();
      if (have) { await attach(have); return; } // never a second one
      const wa = remote.screen.getPrimaryDisplay().workArea;
      const w = new remote.BrowserWindow({
        width: SQ, height: SQ, x: wa.x + wa.width - SQ, y: wa.y + Math.round((wa.height - SQ) / 2),
        type: "panel", // macOS: a non-activating panel on every Space and over full-screen apps; a click gives it the keyboard without waking Obsidian
        frame: false, transparent: true, resizable: false, hasShadow: false, skipTaskbar: true,
        alwaysOnTop: true, fullscreenable: false, show: false,
        acceptFirstMouse: true, // the first click on the unfocused square must reach the page, not just focus the window
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false },
      });
      win = w;
      hook(w);
      await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(PAGE_HTML) + "#" + MARKER);
      // Several vault windows start together: two of them can both find no square above and both make one.
      // Look again now that the page is loaded and the marker is in every URL. BrowserWindow ids only grow,
      // so the square with the lowest id is the older one: every instance agrees on it. If it is not mine,
      // I destroy mine and join that one, which leaves exactly one square.
      const older = allSquares().filter((o: any) => o !== w && o.id < w.id).sort((a: any, b: any) => a.id - b.id)[0];
      if (older) {
        unhook();
        win = null;
        try { w.destroy(); } catch (e) { console.warn(TAG, "destroy failed:", e); }
        detach();
        for (let i = 0; i < 10 && (enabled || manual) && !unloaded && !alive(); i++) { // the older one may still be loading its viewer
          if (!older.isDestroyed() && (await attach(older))) return;
          await new Promise<void>((r) => window.setTimeout(r, 300));
        }
        return; // the 2 s search joins it if it is still not ready
      }
      if (!(enabled || manual) || unloaded) { try { w.destroy(); } catch { /* gone */ } detach(); return; } // switched off while loading
      await run(VIEWER);
      await join(); // the galaxy is laid out in the background, while hidden
      w.showInactive();
      try { w.setAlwaysOnTop(true, "floating"); } catch (e) { console.warn(TAG, "on top failed:", e); }
      // skip: without it Electron hides Obsidian's Dock icon and turns it into a background app
      try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch (e) { console.warn(TAG, "all Spaces failed:", e); }
    } catch (e) {
      fail("could not open", e);
      try { if (alive()) win.destroy(); } catch (err) { console.warn(TAG, "destroy failed:", err); }
      detach();
    }
  };

  /** Save what is being typed in the panel before it closes. False: some text cannot be saved. */
  const settle = async (mine: boolean): Promise<boolean> => {
    if (!alive()) return true;
    try {
      const done = run(`window.__ss.settle(${mine ? lit(key) : ""})`) as Promise<boolean>;
      void process("settle"); // fetches the save it has just asked for
      return await Promise.race([done, new Promise<boolean>((r) => window.setTimeout(() => r(false), SETTLE_MS))]);
    } catch (e) { console.warn(TAG, "last save failed:", e); return true; } // the window has gone: nothing is left to wait for
  };

  /** Unregister this vault from the square; the square closes only when no vault is left in it. Does not stop the tick. */
  const leaveSquare = async (): Promise<void> => {
    const w = win;
    if (alive() && !(await settle(true))) new Notice("Floating galaxy: the last edit could not be saved.", 10000);
    if (!unloaded && enabled) return; // switched on again meanwhile
    if (win !== w) return;
    const was = alive();
    unhook();
    detach();
    if (!was) return;
    void w.webContents.executeJavaScript(`window.__ss.unregister(${lit(key)})`).then((left: number) => {
      if (left === 0) try { w.destroy(); } catch (e) { console.warn(TAG, "destroy failed:", e); }
    }).catch(() => undefined);
  };

  /** The plugin unloads (not on a reload of the app: then the next instance re-attaches). The last one out closes the square. */
  const leave = (): void => {
    unloaded = true;
    stopTick?.();
    stopTick = null;
    stopDrag();
    void leaveSquare();
  };

  let closing = false;
  const toggle = async (): Promise<void> => {
    if (creating || closing) return; // on its way already
    try {
      if (!remote) { fail("electron remote not available", "no remote"); return; }
      const sq = alive() ? win : findSquare();
      if (sq) { // one square for everyone: closing it closes it for every vault
        closing = true;
        if (sq === win && !(await settle(false))) {
          new Notice("Floating galaxy: the open note has text that is not saved. Choose what to do with it in the panel first.", 10000);
          return;
        }
        if (sq === win) detach();
        manual = false;
        if (!sq.isDestroyed()) sq.destroy();
        return;
      }
      manual = true;
      await create();
    } catch (e) { fail("could not open", e); } finally { closing = false; }
  };

  const open = async (): Promise<void> => {
    try {
      if (!remote) { fail("electron remote not available", "no remote"); return; }
      manual = true;
      if (!alive()) await create(); // joins the square that exists, or makes one
      if (alive()) await run(`window.__ss.open(${lit(key)})`);
    } catch (e) { fail("could not open", e); }
  };

  const setEnabled = (on: boolean): void => {
    if (on === enabled) return;
    enabled = on;
    manual = false;
    if (unloaded || !remote) return;
    if (on) void create(); // joins the square that exists, or makes one
    else void leaveSquare(); // not `unloaded`: switching back on must be able to rejoin
  };

  remote = getRemote();
  if (remote) {
    stopTick = ticker(TICK_MS, onTick);
    // Once Obsidian's layout is ready: join the square that is still there (after a reload) or make the first one.
    plugin.app.workspace.onLayoutReady(() => { if (enabled && !unloaded) void create(); });
  }

  plugin.registerEvent(app.metadataCache.on("resolved", refresh));
  plugin.registerEvent(app.vault.on("delete", (file) => { bodies.delete(file.path); refresh(); }));
  plugin.registerEvent(app.vault.on("rename", (file, from) => {
    bodies.delete(from);
    refresh();
    if (file instanceof TFile && alive()) void run(`window.__ss.renamed(${lit(key)}, ${lit(from)}, ${lit(file.path)}, ${lit(file.basename)})`).catch(() => undefined);
  }));
  plugin.register(plugin.onMotionChange(() => { if (alive()) void sendMotion().catch(() => undefined); }));
  plugin.addCommand({ id: "toggle-float", name: "Toggle floating galaxy", callback: () => void toggle() });
  plugin.register(leave);
  return { toggle: () => void toggle(), open, setEnabled, redesign: () => { if (alive()) void sendDesign().catch(() => undefined); }, isOpen: () => (remote ? alive() || findSquare() !== null : false) };
}
