// The Garden card: what in the vault needs tending. Plain DOM; it never changes a note.
import type { GraphData, GraphNode } from "../graph-data";
import type { MarkerKind, NoteMarker } from "../render/contract";
import type { GardenReport } from "../tools/garden";
import { formatCount, truncate } from "./text";

const CATEGORIES: [kind: MarkerKind, label: string][] = [
  ["orphan", "Orphans"],
  ["deadEnd", "Dead ends"],
  ["hub", "Hubs"],
  ["broken", "Broken links"],
];

export interface GardenEntry {
  id: string; // the note to glide to and open (for a broken link: the note that has it)
  name: string;
  folder: string;
  /** Broken links only: the link text that resolves to nothing. */
  missing?: string;
}

export interface GardenHandlers {
  /** The marked notes changed ([] = none). */
  mark(markers: NoteMarker[]): void;
  /** A name in the list was chosen. */
  pick(id: string, newTab: boolean): void;
  folderName(folder: string): string;
}

export class GardenCard {
  private readonly doc: Document;
  private entries = new Map<MarkerKind, GardenEntry[]>();
  private selected: MarkerKind | null = null;
  private sent = "[]";
  private drawn = "";

  constructor(
    private readonly body: HTMLElement,
    private readonly figure: HTMLElement,
    private readonly on: GardenHandlers,
  ) {
    this.doc = body.ownerDocument;
  }

  /** True while a category is selected. */
  get active(): boolean {
    return this.selected !== null;
  }

  get markers(): NoteMarker[] {
    const kind = this.selected;
    if (!kind) return [];
    return [...new Set(this.entries.get(kind)!.map((e) => e.id))].map((id) => ({ id, kind }));
  }

  update(report: GardenReport, graph: GraphData): void {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const entry = (id: string, missing?: string): GardenEntry => {
      const n = byId.get(id) as GraphNode;
      return { id, name: n.name, folder: n.folder, missing };
    };
    this.entries = new Map([
      ["orphan", report.orphans.map((id) => entry(id))],
      ["deadEnd", report.deadEnds.map((id) => entry(id))],
      ["hub", report.hubs.map((id) => entry(id))],
      ["broken", report.broken.map((b) => entry(b.source, b.target))],
    ]);
    if (this.selected && !this.entries.get(this.selected)!.length) this.selected = null;
    this.render();
    this.send();
  }

  /** Drop the selection. False when there was none. */
  clear(): boolean {
    if (!this.selected) return false;
    this.selected = null;
    this.render();
    this.send();
    return true;
  }

  private send(): void {
    const markers = this.markers;
    const key = JSON.stringify(markers);
    if (key === this.sent) return;
    this.sent = key;
    this.on.mark(markers);
  }

  private render(): void {
    const total = CATEGORIES.reduce((sum, [kind]) => sum + this.entries.get(kind)!.length, 0);
    // Obsidian re-resolves after every save; leave the list (and its scroll) alone when nothing changed.
    const next = JSON.stringify([this.selected, [...this.entries]]);
    if (next === this.drawn) return;
    this.drawn = next;

    const focused = (this.doc.activeElement as HTMLElement | null)?.dataset?.garden;
    const scrolled = this.body.querySelector(".ng-garden-list")?.scrollTop ?? 0;
    this.figure.textContent = formatCount(total);
    this.body.textContent = "";
    if (!total) {
      this.make("p", "ng-quiet", this.body).textContent = "Nothing to tend";
      return;
    }
    for (const [kind, label] of CATEGORIES) {
      const entries = this.entries.get(kind)!;
      const open = this.selected === kind;
      const row = this.button("ng-cat", this.body, `cat:${kind}`);
      row.disabled = !entries.length;
      row.setAttribute("aria-expanded", String(open));
      this.make("span", "ng-row-name", row).textContent = label;
      this.make("span", "ng-num", row).textContent = formatCount(entries.length);
      row.addEventListener("click", () => {
        this.selected = open ? null : kind;
        this.render();
        this.send();
      });
      if (open) this.list(entries).scrollTop = scrolled;
    }
    if (focused) {
      const again = Array.from(this.body.querySelectorAll<HTMLElement>("[data-garden]")).find(
        (e) => e.dataset.garden === focused,
      );
      again?.focus({ preventScroll: true });
    }
  }

  private list(entries: GardenEntry[]): HTMLDivElement {
    const list = this.make("div", "ng-garden-list", this.body);
    const folders = new Map<string, GardenEntry[]>();
    for (const e of entries) {
      const group = folders.get(e.folder);
      if (group) group.push(e);
      else folders.set(e.folder, [e]);
    }
    for (const folder of [...folders.keys()].sort((a, b) => a.localeCompare(b))) {
      const head = this.make("h3", "ng-folder-head", list);
      head.dir = "auto";
      head.textContent = head.title = this.on.folderName(folder);
      for (const e of folders.get(folder)!) {
        const row = this.button("ng-entry", list, `note:${e.id}\n${e.missing ?? ""}`);
        row.title = e.missing === undefined ? e.name : `${e.name} → ${e.missing}`;
        const name = this.make("span", "ng-entry-name", row);
        name.dir = "auto";
        name.textContent = truncate(e.name, 60);
        if (e.missing !== undefined) {
          const missing = this.make("span", "ng-missing", row);
          missing.dir = "auto";
          missing.textContent = `→ ${truncate(e.missing, 60)}`;
        }
        row.addEventListener("click", (ev) => this.on.pick(e.id, ev.metaKey || ev.ctrlKey));
      }
    }
    return list;
  }

  private button(className: string, parent: HTMLElement, key: string): HTMLButtonElement {
    const b = this.make("button", className, parent);
    b.type = "button";
    b.dataset.garden = key;
    return b;
  }

  private make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: HTMLElement) {
    const el = this.doc.createElement(tag);
    el.className = className;
    parent.appendChild(el);
    return el;
  }
}
