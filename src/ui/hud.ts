// The HUD around the galaxy: the side panel and the controls hint bar. Plain DOM.
import type { GraphData } from "../graph-data";
import type { MotionLevel } from "../render/contract";
import { activity, recentNotes, relativeTime, vaultStats } from "./stats";
import { formatCount, truncate } from "./text";

const RECENT = 10;
/** wide = only shown when the pane has room for it. */
const HINTS: [key: string, action: string, wide?: boolean][] = [
  ["Drag", "orbit"],
  ["Right-drag", "pan", true],
  ["Wheel", "zoom"],
  ["Click", "open"],
  ["Shift-click", "route", true],
  ["/", "search"],
];
const MOTION_NAMES: Record<MotionLevel, string> = { full: "Full", calm: "Calm", off: "Off" };

export interface Card {
  body: HTMLDivElement;
  figure: HTMLSpanElement;
}

export interface HudHandlers {
  /** A recent note was clicked, or Enter was pressed on it. */
  pick(id: string, newTab: boolean): void;
  /** The panel opened or closed. */
  toggle(): void;
  /** Switch to the next Motion setting; absent = no toggle. */
  motion?(): void;
}

export class Hud {
  readonly el: HTMLElement;
  readonly hint: HTMLDivElement;
  /** The filters live here, below the stats. */
  readonly body: HTMLDivElement;
  private readonly doc: Document;
  private readonly toggle: HTMLButtonElement;
  private readonly recent: HTMLDivElement;
  private readonly today: HTMLSpanElement;
  private readonly vault: HTMLDivElement;
  readonly garden: Card;
  readonly route: Card;
  private motionButton: HTMLButtonElement | null = null;
  private graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  private drawn = "";

  constructor(
    container: HTMLElement,
    private readonly on: HudHandlers,
  ) {
    this.doc = container.ownerDocument;
    this.el = this.make("aside", "ng-side", container);
    this.el.setAttribute("aria-label", "Vault panel");
    this.toggle = this.make("button", "ng-toggle", this.el);
    this.toggle.type = "button";
    this.make("span", "ng-toggle-name", this.toggle).textContent = "Second Sight";
    this.toggle.translate = false;
    this.make("span", "ng-toggle-state", this.toggle).setAttribute("aria-hidden", "true");
    this.toggle.addEventListener("click", () => this.setOpen(!this.isOpen));
    this.body = this.make("div", "ng-body", this.el);
    [this.recent, this.today] = this.section("Recent edits");
    const card = (title: string): Card => {
      const [body, figure] = this.section(title);
      return { body, figure };
    };
    this.garden = card("Garden");
    this.route = card("Route");
    [this.vault] = this.section("Vault");
    this.body.hidden = true;
    this.toggle.setAttribute("aria-expanded", "false");

    this.hint = this.make("div", "ng-hint", container);
    for (const [key, action, wide] of HINTS) {
      const item = this.make("span", wide ? "ng-wide" : "", this.hint);
      this.make("b", "", item).textContent = key;
      item.append(` ${action}`);
    }
    if (on.motion) {
      this.motionButton = this.make("button", "ng-motion", this.make("span", "", this.hint));
      this.motionButton.type = "button";
      this.motionButton.addEventListener("click", () => on.motion!());
    }
  }

  setMotion(setting: MotionLevel): void {
    if (this.motionButton) this.motionButton.textContent = `Motion ${MOTION_NAMES[setting]}`;
  }

  get isOpen(): boolean {
    return !this.body.hidden;
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    const hadFocus = this.body.contains(this.doc.activeElement);
    this.body.hidden = !open;
    this.toggle.setAttribute("aria-expanded", String(open));
    if (!open && hadFocus) this.toggle.focus();
    this.on.toggle();
  }

  setData(graph: GraphData): void {
    this.graph = graph;
    this.el.hidden = this.hint.hidden = graph.nodes.length === 0;
    this.refresh(Date.now());
  }

  /** Redraw what depends on the data or the clock. Does nothing when nothing would change. */
  refresh(now: number): void {
    const notes = recentNotes(this.graph, RECENT);
    const times = notes.map((n) => relativeTime(n.mtime, now));
    const days = activity(this.graph, now);
    // The Garden card counts orphans (no backlinks); a second, different "Orphans" would mislead.
    const stats = vaultStats(this.graph).filter(([label]) => label !== "Orphans");
    const next = JSON.stringify([notes.map((n) => [n.id, n.name]), times, days[days.length - 1], stats]);
    if (next === this.drawn) return;
    this.drawn = next;

    this.today.textContent = `${formatCount(days[days.length - 1])} today`;
    const focused = (this.doc.activeElement as HTMLElement | null)?.dataset?.recent;
    this.recent.textContent = "";
    if (!notes.length) this.make("p", "ng-quiet", this.recent).textContent = "No edit times yet";
    const list = this.make("ul", "ng-recent", this.recent);
    notes.forEach((note, i) => {
      const button = this.make("button", "ng-recent-row", this.make("li", "", list));
      button.type = "button";
      button.dataset.recent = note.id;
      button.title = note.id; // the path tells notes with the same name apart
      const name = this.make("span", "ng-row-name", button);
      name.dir = "auto";
      name.textContent = truncate(note.name, 60);
      this.make("span", "ng-num", button).textContent = times[i];
      button.addEventListener("click", (e) => this.on.pick(note.id, e.metaKey || e.ctrlKey));
      if (focused === note.id) button.focus();
    });

    this.vault.textContent = "";
    const table = this.make("dl", "ng-stats", this.vault);
    for (const [label, value] of stats) {
      this.make("dt", "", table).textContent = label;
      this.make("dd", "", table).textContent = formatCount(value);
    }
  }

  /** A card with a title and, on its right, one figure. */
  private section(title: string): [body: HTMLDivElement, figure: HTMLSpanElement] {
    const set = this.make("section", "ng-section", this.body);
    const heading = this.make("h2", "ng-section-title", set);
    this.make("span", "", heading).textContent = title;
    const figure = this.make("span", "ng-figure", heading);
    return [this.make("div", "", set), figure];
  }

  private make<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    parent: HTMLElement,
  ): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    parent.appendChild(el);
    return el;
  }

  dispose(): void {
    this.el.remove();
    this.hint.remove();
  }
}
