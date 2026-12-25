// The Route card: the shortest chain of links between two notes. Plain DOM.
import type { GraphData, GraphNode } from "../graph-data";
import { shortestRoute } from "../tools/route";
import { matchNotes, type SearchEntry } from "./search";
import { plural, truncate } from "./text";

const SUGGEST_MAX = 6;

export interface RouteHandlers {
  index(): SearchEntry[];
  graph(): GraphData;
  node(id: string): GraphNode | undefined;
  folderName(folder: string): string;
  /** A name in the chain was chosen. */
  pick(id: string, newTab: boolean): void;
  /**
   * The drawn route changed. route = null with attempted = true means there is none between
   * the two notes; attempted = false means the card was cleared. move = the user asked for it.
   */
  show(route: string[] | null, attempted: boolean, move: boolean): void;
  focus(): void;
}

interface Field {
  input: HTMLInputElement;
  list: HTMLUListElement;
  id: string | null;
  options: string[];
  at: number;
}

let nextId = 0;

export class RouteCard {
  private readonly doc: Document;
  private readonly fields: Field[];
  private readonly result: HTMLDivElement;
  private route: string[] | null = null;
  private attempted = false;

  constructor(
    body: HTMLElement,
    private readonly figure: HTMLElement,
    private readonly on: RouteHandlers,
  ) {
    this.doc = body.ownerDocument;
    this.fields = [this.field(body, "From"), this.field(body, "To")];
    this.result = this.make("div", "ng-route", body);
    this.result.setAttribute("aria-live", "polite");
  }

  /** The route on screen, or null. */
  get current(): string[] | null {
    return this.route;
  }

  /** Fill both ends and draw the route (Shift-click). */
  between(from: string, to: string): void {
    this.choose(this.fields[0], from, false);
    this.choose(this.fields[1], to, false);
    this.compute(true);
  }

  /** New data: drop ends that are gone and recompute, without moving the camera. */
  update(): void {
    for (const f of this.fields) {
      this.close(f);
      if (!f.id) continue;
      const n = this.on.node(f.id);
      f.id = n ? f.id : null;
      f.input.value = n?.name ?? "";
    }
    if (this.attempted) this.compute(false);
  }

  /** Empty both fields and the result. False when they were already empty. */
  clear(): boolean {
    const had = this.fields.some((f) => f.input.value);
    for (const f of this.fields) {
      f.id = null;
      f.input.value = "";
      this.close(f);
    }
    const drawn = this.attempted;
    this.attempted = false;
    this.route = null;
    this.render();
    if (drawn) this.on.show(null, false, false);
    return had || drawn;
  }

  private field(body: HTMLElement, label: string): Field {
    const wrap = this.make("div", "ng-field", body);
    const id = `ng-route-${++nextId}`;
    const name = this.make("label", "ng-field-label", wrap);
    name.textContent = label;
    name.htmlFor = id;
    const input = this.make("input", "ng-field-input", wrap);
    input.id = id;
    input.type = "text";
    input.name = `ng-route-${label.toLowerCase()}`;
    input.placeholder = "Note name…";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.dir = "auto";
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", `${id}-list`);
    const list = this.make("ul", "ng-suggest", body);
    list.id = `${id}-list`;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", `${label} suggestions`);
    list.hidden = true;
    const field: Field = { input, list, id: null, options: [], at: 0 };
    input.addEventListener("focus", () => this.on.focus());
    input.addEventListener("input", () => {
      field.id = null;
      if (this.attempted) {
        this.attempted = false;
        this.route = null;
        this.render();
        this.on.show(null, false, false);
      }
      this.suggest(field);
    });
    input.addEventListener("blur", () => this.close(field));
    input.addEventListener("keydown", (e) => this.key(field, e));
    return field;
  }

  private suggest(f: Field): void {
    f.options = matchNotes(this.on.index(), f.input.value).slice(0, SUGGEST_MAX);
    f.at = 0;
    this.options(f);
  }

  private options(f: Field): void {
    f.list.textContent = "";
    const open = f.input.value.trim() !== "";
    f.list.hidden = !open;
    f.input.setAttribute("aria-expanded", String(open));
    f.input.removeAttribute("aria-activedescendant");
    if (!open) return;
    if (!f.options.length) {
      this.make("li", "ng-quiet ng-option-none", f.list).textContent = "No matches";
      return;
    }
    f.options.forEach((id, i) => {
      const n = this.on.node(id)!;
      const option = this.make("li", "ng-option", f.list);
      option.id = `${f.list.id}-${i}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(i === f.at));
      option.title = n.id;
      const name = this.make("span", "ng-row-name", option);
      name.dir = "auto";
      name.textContent = truncate(n.name, 50);
      this.make("span", "ng-option-folder", option).textContent = truncate(this.on.folderName(n.folder), 14);
      // pointerdown, so the field keeps focus and the list is still there.
      option.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.choose(f, id, true);
      });
      if (i === f.at) f.input.setAttribute("aria-activedescendant", option.id);
    });
    f.list.children[f.at]?.scrollIntoView?.({ block: "nearest" });
  }

  private close(f: Field): void {
    f.list.hidden = true;
    f.list.textContent = "";
    f.input.setAttribute("aria-expanded", "false");
    f.input.removeAttribute("aria-activedescendant");
  }

  private choose(f: Field, id: string, compute: boolean): void {
    f.id = id;
    f.input.value = this.on.node(id)?.name ?? "";
    this.close(f);
    if (!compute) return;
    if (this.fields.every((x) => x.id)) this.compute(true);
    else this.fields.find((x) => !x.id)!.input.focus();
  }

  private key(f: Field, e: KeyboardEvent): void {
    if (e.isComposing) return;
    const handled = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    const open = !f.list.hidden;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && open && f.options.length) {
      handled();
      f.at = (f.at + (e.key === "ArrowDown" ? 1 : -1) + f.options.length) % f.options.length;
      this.options(f);
    } else if (e.key === "Enter") {
      handled();
      if (open && f.options.length) this.choose(f, f.options[f.at], true);
    } else if (e.key === "Escape" && open) {
      handled();
      this.close(f);
    }
    // Any other Escape bubbles to the panel, which clears the route.
  }

  private compute(move: boolean): void {
    const [from, to] = this.fields.map((f) => f.id);
    this.attempted = Boolean(from && to);
    const next = from && to ? shortestRoute(this.on.graph(), from, to) : null;
    this.route = next;
    this.render();
    this.on.show(next, this.attempted, move);
  }

  private render(): void {
    this.figure.textContent = this.route ? plural(this.route.length - 1, "hop") : "";
    this.result.textContent = "";
    if (!this.attempted) return;
    if (!this.route) {
      this.make("p", "ng-none", this.result).textContent = "No route between these notes";
      return;
    }
    const chain = this.make("ol", "ng-chain", this.result);
    for (const id of this.route) {
      const n = this.on.node(id)!;
      const b = this.make("button", "ng-link-name", this.make("li", "", chain));
      b.type = "button";
      b.title = n.name;
      b.dir = "auto";
      b.textContent = truncate(n.name, 60);
      b.addEventListener("click", (e) => this.on.pick(id, e.metaKey || e.ctrlKey));
    }
  }

  private make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: HTMLElement) {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    parent.appendChild(el);
    return el;
  }
}
