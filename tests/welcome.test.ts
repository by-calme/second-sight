// The one-time welcome: which lines it shows, and when it calls back. No browser: welcome.ts is
// bundled with esbuild (it imports the design names the way the app does) and mounted on a
// stand-in that has only the few element calls it makes.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/ui/welcome.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "esm",
});
const code = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { mountWelcome, welcomeLines } = (await import(`data:text/javascript;base64,${code}`)) as typeof import("../src/ui/welcome.ts");

class El {
  className = "";
  textContent = "";
  value = "";
  id = "";
  type = "";
  focused = false;
  parent: El | null = null;
  children: El[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  ownerDocument = { createElement: (tag: string) => new El(tag) };
  tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  appendChild(child: El): void {
    child.parent = this;
    this.children.push(child);
  }
  prepend(child: El): void {
    child.parent = this;
    this.children.unshift(child);
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  focus(): void {
    this.focused = true;
  }
  fire(type: string, event: object = {}): void {
    for (const fn of this.listeners[type] ?? []) fn({ stopPropagation() {}, preventDefault() {}, ...event });
  }
  find(tag: string): El[] {
    return this.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...c.find(tag)]);
  }
}

function mount(extra: { float?: boolean; remounted?: boolean } = {}) {
  const container = new El("div");
  const calls = { done: 0, designs: [] as string[] };
  const dispose = mountWelcome({
    container: container as unknown as HTMLElement,
    design: "jupiter",
    float: true,
    onDesign: (d) => calls.designs.push(d),
    onDone: () => calls.done++,
    ...extra,
  });
  return { container, calls, dispose, panel: container.children[0] };
}

describe("welcomeLines", () => {
  test("the white square is mentioned only while it is on", () => {
    assert.deepEqual(welcomeLines(true).map((l) => l.action), ["Drag", "Click a note", "White square"]);
    assert.deepEqual(welcomeLines(false).map((l) => l.action), ["Drag", "Click a note"]);
    assert.deepEqual(welcomeLines(true).filter((l) => l.square).map((l) => l.action), ["White square"]);
  });
});

describe("mountWelcome", () => {
  test("a labelled region with the picker on the current design, focus left alone", () => {
    const { panel } = mount();
    assert.equal(panel.attributes.role, "region");
    assert.ok(panel.attributes["aria-label"]);
    const [select] = panel.find("select");
    assert.equal(select.value, "jupiter");
    assert.ok(select.children.some((o) => o.value === "jupiter" && o.textContent === "Jove"));
    assert.equal(select.focused, false);
    assert.equal(panel.find("dt").length, 3);
    assert.equal(mount({ float: false }).panel.find("dt").length, 2);
  });

  test("remounted: no entrance, focus on the picker", () => {
    const { panel } = mount({ remounted: true });
    assert.match(panel.className, /ng-still/);
    assert.equal(panel.find("select")[0].focused, true);
  });

  test("Got it calls onDone once and removes the panel", () => {
    const { container, calls, panel } = mount();
    const [button] = panel.find("button");
    button.fire("click");
    button.fire("click");
    panel.fire("keydown", { key: "Escape" });
    assert.equal(calls.done, 1);
    assert.equal(container.children.length, 0);
  });

  test("Escape inside the panel closes it; other keys do not", () => {
    const { container, calls, panel } = mount();
    panel.fire("keydown", { key: "Enter" });
    assert.equal(calls.done, 0);
    panel.fire("keydown", { key: "Escape" });
    assert.equal(calls.done, 1);
    assert.equal(container.children.length, 0);
  });

  test("dispose removes the panel and never calls onDone", () => {
    const { container, calls, dispose, panel } = mount();
    dispose();
    panel.find("button")[0].fire("click");
    assert.equal(calls.done, 0);
    assert.equal(container.children.length, 0);
  });

  test("a change of the picker reports the design", () => {
    const { calls, panel } = mount();
    const [select] = panel.find("select");
    select.value = "moon";
    select.fire("change");
    assert.deepEqual(calls.designs, ["moon"]);
    assert.equal(calls.done, 0);
  });
});
