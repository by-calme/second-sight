// The floating panel's plugin side (src/float.ts) against a stand-in Obsidian, window and page:
// which files it will touch, what it answers when a save cannot work, and how the square opens and closes.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

class TFile {
  path: string;
  extension: string;
  basename: string;
  stat = { mtime: 1 };
  parent = { path: "/" };
  constructor(path: string) {
    this.path = path;
    this.extension = path.slice(path.lastIndexOf(".") + 1);
    this.basename = path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("."));
  }
}
const notices: string[] = [];
(globalThis as Record<string, unknown>).__obsidian = {
  TFile,
  Notice: class {
    constructor(text: string) {
      notices.push(text);
    }
  },
  debounce: () => () => undefined,
  getAllTags: () => [],
  Component: class {},
  MarkdownRenderer: {},
};
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/float.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "esm",
  plugins: [
    {
      name: "stand-ins",
      setup(b) {
        b.onResolve({ filter: /^(obsidian|virtual:float-viewer)$/ }, (a) => ({ path: a.path, namespace: "stand-in" }));
        b.onResolve({ filter: /float\/reader$/ }, () => ({ path: "reader", namespace: "stand-in" }));
        b.onLoad({ filter: /.*/, namespace: "stand-in" }, (a) => ({
          loader: "js",
          contents:
            a.path === "obsidian"
              ? "module.exports = globalThis.__obsidian"
              : a.path === "reader"
                ? "export const readNote = async (_app, f) => ({ title: f.basename, html: 'html' })"
                : "export default 'window.loaded()'",
        }));
      },
    },
  ],
});
const code = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { registerFloat } = (await import(`data:text/javascript;base64,${code}`)) as typeof import("../src/float.ts");

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000): Promise<void> => {
  for (let t = 0; t < ms && !ok(); t += 10) await wait(10);
  assert.ok(ok(), `not within ${ms} ms: ${ok}`);
};

/** One plugin instance, its vault, and the page's side of the window it opens. */
function world(files: Record<string, string>, float = true, missing: string[] = []) {
  const vaultFiles = new Map(Object.entries(files).map(([path, text]) => [path, { file: new TFile(path), text }]));
  const calls: unknown[][] = [];
  const page = { queue: [] as object[], leader: [] as object[], settle: async (): Promise<boolean> => true };
  const events: Record<string, (...args: unknown[]) => unknown> = {};
  const windows: FakeWindow[] = [];
  const unload: (() => void)[] = [];
  const opened: string[] = [];
  let title: (...args: unknown[]) => void = () => undefined; // the page wakes the plugin by changing its title
  let count = 0;
  const ss: Record<string, unknown> = {
    pull: () => JSON.stringify({ reg: true, lead: true, m: "sq", ev: page.queue.splice(0), lev: page.leader.splice(0) }),
    settle: () => page.settle(),
    beat: () => true,
    unregister: () => 0,
    emptyFor: () => 0,
  };
  for (const name of ["design", "register", "setData", "motion", "showNote", "startEdit", "saved", "conflict", "failed", "open", "sized", "renamed"]) ss[name] = (...args: unknown[]) => void calls.push([name, ...args.slice(name === "sized" ? 0 : 1)]);

  for (const name of missing) delete ss[name];

  class FakeWindow {
    id = windows.length + 1;
    gone = false;
    bounds: { x: number; y: number; width: number; height: number };
    webContents = {
      on: (type: string, fn: (...args: unknown[]) => void) => void (type === "page-title-updated" && (title = fn)),
      removeListener: () => undefined,
      setWindowOpenHandler: () => undefined,
      getURL: () => "data:text/html,#second-sight-float-v1",
      focus: () => undefined,
      executeJavaScript: async (js: string) => (js === "window.loaded()" ? 0 : (new Function("window", `return ${js}`)({ __ss: ss }) as unknown)),
    };
    constructor(o: { x: number; y: number; width: number; height: number }) {
      this.bounds = { x: o.x, y: o.y, width: o.width, height: o.height };
      windows.push(this);
    }
    loadURL = async (): Promise<void> => wait(20);
    isDestroyed = (): boolean => this.gone;
    destroy = (): void => void (this.gone = true);
    getBounds = () => ({ ...this.bounds });
    setBounds = (b: typeof this.bounds): void => void (this.bounds = { ...b });
    showInactive = (): void => undefined;
    setAlwaysOnTop = (): void => undefined;
    setVisibleOnAllWorkspaces = (): void => undefined;
  }
  const area = { workArea: { x: 0, y: 0, width: 1440, height: 875 } };
  const remote = {
    BrowserWindow: Object.assign(FakeWindow, { getAllWindows: () => windows.filter((w) => !w.gone) }),
    screen: { getPrimaryDisplay: () => area, getDisplayMatching: () => area, getDisplayNearestPoint: () => area, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    getCurrentWindow: () => ({ focus: () => undefined }),
    app: { focus: () => undefined },
  };
  (globalThis as Record<string, unknown>).window = Object.assign(Object.create(globalThis) as object, { require: () => ({ remote }), setInterval, clearInterval, setTimeout });
  const on = (type: string, fn: (...args: unknown[]) => unknown): object => ((events[type] = fn), {});
  const app = {
    vault: {
      getName: () => "Demo",
      adapter: { getBasePath: () => "/demo" },
      getMarkdownFiles: () => [...vaultFiles.values()].map((v) => v.file).filter((f) => f.extension === "md"),
      getAbstractFileByPath: (p: string) => vaultFiles.get(p)?.file ?? null,
      read: async (f: TFile) => vaultFiles.get(f.path)!.text,
      process: async (f: TFile, fn: (t: string) => string) => {
        const v = vaultFiles.get(f.path)!;
        v.text = fn(v.text);
      },
      on,
    },
    metadataCache: { on, getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {}, getFirstLinkpathDest: (p: string) => vaultFiles.get(p)?.file ?? null },
    workspace: { onLayoutReady: (fn: () => void) => fn(), getLastOpenFiles: () => [] },
  };
  const plugin = {
    app,
    settings: { float, motion: "full", design: "jupiter" },
    registerEvent: () => undefined,
    register: (fn: () => void) => void unload.push(fn),
    addCommand: () => undefined,
    onMotionChange: () => () => undefined,
    openNote: async (id: string) => void opened.push(id),
  };
  const controller = registerFloat(plugin as never);
  return { controller, plugin, page, wake: () => title(null, `ss:${++count}`), calls, windows, vaultFiles, opened, events, live: () => windows.filter((w) => !w.gone), named: (n: string) => calls.filter((c) => c[0] === n), end: () => unload.forEach((fn) => fn()) };
}

describe("floating panel: only notes are read or written", () => {
  test("a link to a PDF opens in Obsidian; an edit or save aimed at it never touches it", async () => {
    const w = world({ "a.md": "text", "paper.pdf": "%PDF raw" });
    await until(() => w.named("setData").length > 0);
    w.page.queue.push({ type: "link", href: "paper.pdf", from: "a.md" }, { type: "edit", id: "paper.pdf" }, { type: "save", id: "paper.pdf", text: "x", base: "%PDF raw" });
    w.wake();
    await until(() => w.named("failed").length > 0);
    assert.deepEqual(w.opened, ["paper.pdf"]);
    assert.equal(w.named("showNote").length + w.named("startEdit").length, 0);
    assert.equal(w.vaultFiles.get("paper.pdf")!.text, "%PDF raw");
    w.end();
  });

  test("saving: writes, refuses a changed note, accepts a repeat, and answers for a missing one", async () => {
    const w = world({ "a.md": "one", "b.md": "theirs" });
    await until(() => w.named("setData").length > 0);
    w.page.queue.push(
      { type: "save", id: "a.md", text: "two", base: "one" },
      { type: "save", id: "a.md", text: "two", base: "one" },
      { type: "save", id: "b.md", text: "mine", base: "old" },
      { type: "save", id: "gone.md", text: "x", base: "y" },
    );
    w.wake();
    await until(() => w.named("failed").length > 0);
    assert.equal(w.vaultFiles.get("a.md")!.text, "two");
    assert.deepEqual(w.named("saved"), [["saved", "a.md", "two"], ["saved", "a.md", "two"]]);
    assert.equal(w.vaultFiles.get("b.md")!.text, "theirs");
    assert.deepEqual(w.named("conflict"), [["conflict", "b.md"]]);
    assert.deepEqual(w.named("failed"), [["failed", "gone.md", true]]);
    w.end();
  });
});

describe("floating panel: the vault's design", () => {
  test("is known before the vault is drawn, and follows the setting while the square is there", async () => {
    const w = world({ "a.md": "one" });
    await until(() => w.named("setData").length > 0);
    const order = w.calls.map((c) => c[0]);
    assert.ok(order.indexOf("design") >= 0 && order.indexOf("design") < order.indexOf("register"));
    assert.deepEqual(w.named("design"), [["design", "jupiter"]]);
    w.plugin.settings.design = "moon";
    w.controller.redesign();
    await until(() => w.named("design").length === 2);
    assert.deepEqual(w.named("design")[1], ["design", "moon"]);
    w.controller.toggle();
    await until(() => w.live().length === 0);
    w.controller.redesign(); // no square: nothing to tell, and no error
    await wait(20);
    assert.equal(w.named("design").length, 2);
    w.end();
  });
});

describe("floating panel: a square made by an older version", () => {
  test("can still be joined", async () => {
    const w = world({ "a.md": "one" }, true, ["design"]);
    await until(() => w.named("setData").length > 0);
    assert.equal(w.named("register").length, 1);
    w.controller.redesign();
    await wait(20);
    assert.equal(w.live().length, 1);
    w.end();
  });
});

describe("floating panel: opening and closing", () => {
  test("closing saves the last typing first, and stays open when that is impossible", async () => {
    const w = world({ "a.md": "one" });
    await until(() => w.named("setData").length > 0);
    w.page.settle = async () => false;
    w.controller.toggle();
    await wait(60);
    assert.equal(w.live().length, 1, "unsaved text: the square stays");
    assert.match(notices.at(-1) ?? "", /not saved/);
    w.page.settle = async () => {
      w.page.queue.push({ type: "save", id: "a.md", text: "last words", base: "one" });
      await until(() => w.named("saved").length > 0);
      return true;
    };
    w.controller.toggle();
    await until(() => w.live().length === 0);
    assert.equal(w.vaultFiles.get("a.md")!.text, "last words");
    w.end();
  });

  test("with the setting off nothing opens by itself, but the button still works", async () => {
    const w = world({ "a.md": "one" }, false);
    await wait(80);
    assert.equal(w.windows.length, 0);
    w.controller.toggle();
    await until(() => w.named("setData").length > 0);
    assert.equal(w.live().length, 1);
    w.end();
  });

  test("a second toggle while it loads is ignored", async () => {
    const before = notices.length;
    const w = world({ "a.md": "one" }, false);
    w.controller.toggle();
    w.controller.toggle();
    await until(() => w.named("setData").length > 0);
    assert.equal(w.live().length, 1);
    assert.equal(notices.length, before);
    w.end();
  });

  test("the square goes back to the corner it came from", async () => {
    const w = world({ "a.md": "one" });
    await until(() => w.named("setData").length > 0);
    const win = w.live()[0];
    for (const [x, y] of [[1384, 0], [0, 400], [700, 819]]) {
      win.setBounds({ x, y, width: 56, height: 56 });
      for (const [i, size] of [[420, 520], [820, 520], [420, 520], [56, 56]].entries()) {
        const n = w.named("sized").length;
        w.page.leader.push({ type: "size", w: size[0], h: size[1], n: i + 1 });
        w.wake();
        await until(() => w.named("sized").length > n);
      }
      assert.deepEqual(win.getBounds(), { x, y, width: 56, height: 56 });
    }
    w.end();
  });
});
