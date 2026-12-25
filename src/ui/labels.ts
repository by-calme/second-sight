import * as THREE from "three";
import type { GraphNode } from "../graph-data";
import type { GraphRenderer } from "../render/contract";
import { formatCount, truncate } from "./text";

const NAME_MAX = 40;
const REGION_MAX = 28;
const REGION_LIMIT = 24;
const TRIES = 400; // notes projected per frame at most
const GAP = 12;
const EDGE = 6;
const AIR = 4; // minimum space between two labels
const CALLOUT_GAP = 9; // brain callouts: from the note's square to the plate
const CALLOUT_SPREAD = 110; // brain callouts: px between two labelled notes, so they spread over the brain

export interface LabelState {
  /** Show the folder names (the core is hovered). */
  regions: boolean;
  /** The one emphasised note: name and folder. */
  full: GraphNode | null;
  /** Keep `full` inside the pane even when its star is outside it (keyboard, search). */
  pinFull: boolean;
  /** Notes to name, most important first, already filtered. */
  notes: GraphNode[];
  /** Most note labels to show, `full` included. */
  max: number;
  /** Folder display name ('Core', 'Root' or the folder). */
  folderName(folder: string): string;
  /** Folders with no visible note get no region label. */
  regionVisible(folder: string): boolean;
  /** Screen areas labels must not cover, relative to the canvas. */
  blocked: Box[];
  /**
   * The brain design only: note labels are callouts, a small "Nº 018" line over the name on a dark
   * plate beside the note, and only notes on the near half of the brain get one. Absent on the
   * galaxy, whose labels are unchanged.
   */
  callouts?: {
    /** The note's stable number, shown zero-padded to 3. */
    number(node: GraphNode): number;
    /** Notes farther from the camera than this (world units) are on the far half: no callout. */
    nearer: number;
  };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w + AIR && b.x < a.x + a.w + AIR && a.y < b.y + b.h && b.y < a.y + a.h;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface Label {
  el: HTMLDivElement;
  key: string;
  transform: string;
}

/** Labels are pooled; their sizes are cached by content, so collisions cost no layout reads. */
class Pool {
  private readonly labels: Label[] = [];
  private used = 0;

  constructor(
    private readonly layer: HTMLElement,
    private readonly sizes: Map<string, { w: number; h: number }>,
  ) {}

  private next(key: string, build: (el: HTMLDivElement) => void): Label {
    let label = this.labels[this.used];
    if (!label) {
      label = { el: this.layer.ownerDocument.createElement("div"), key: "", transform: "" };
      label.el.hidden = true;
      this.layer.appendChild(label.el);
      this.labels.push(label);
    }
    if (label.key !== key) {
      label.key = key;
      label.el.textContent = "";
      label.el.removeAttribute("style");
      label.transform = "";
      build(label.el);
    }
    return label;
  }

  size(key: string, build: (el: HTMLDivElement) => void): { w: number; h: number } {
    let size = this.sizes.get(key);
    if (!size) {
      const { el } = this.next(key, build);
      el.hidden = false;
      size = { w: el.offsetWidth, h: el.offsetHeight };
      el.hidden = true;
      if (size.w) this.sizes.set(key, size);
    }
    return size;
  }

  show(key: string, build: (el: HTMLDivElement) => void, box: Box): void {
    const label = this.next(key, build);
    this.used++;
    const next = `translate(${Math.round(box.x)}px, ${Math.round(box.y)}px)`;
    if (next !== label.transform) label.el.style.transform = label.transform = next;
    if (label.el.hidden) label.el.hidden = false;
  }

  /** Hide what this frame did not use, and start the next one. */
  end(): void {
    for (let i = this.used; i < this.labels.length; i++) {
      if (!this.labels[i].el.hidden) this.labels[i].el.hidden = true;
    }
    this.used = 0;
  }
}

function line(el: HTMLElement, className: string, text: string): void {
  const span = el.ownerDocument.createElement("span");
  span.className = className;
  span.dir = "auto";
  span.textContent = text;
  el.appendChild(span);
}

export class Labels {
  private readonly layer: HTMLDivElement;
  private readonly sizes = new Map<string, { w: number; h: number }>();
  private readonly pool: Pool;
  private readonly point = new THREE.Vector3();

  constructor(container: HTMLElement) {
    this.layer = container.ownerDocument.createElement("div");
    this.layer.className = "ng-labels";
    this.layer.setAttribute("aria-hidden", "true");
    container.appendChild(this.layer);
    this.pool = new Pool(this.layer, this.sizes);
  }

  /** Fonts or pane width changed: measure again. */
  forget(): void {
    this.sizes.clear();
  }

  layout(renderer: GraphRenderer, state: LabelState): void {
    const width = renderer.canvas.clientWidth;
    const height = renderer.canvas.clientHeight;
    if (width && height) {
      const taken = state.blocked.slice();
      this.layoutNotes(renderer, state, width, height, taken);
      if (state.regions) this.layoutRegions(renderer, state, width, height, taken);
    }
    this.pool.end();
  }

  private layoutNotes(renderer: GraphRenderer, state: LabelState, width: number, height: number, taken: Box[]): void {
    if (state.callouts) return this.layoutCallouts(renderer, state, state.callouts, width, height, taken);
    let shown = 0;
    /** True when the label was placed. `full` labels are placed whatever they cover. */
    const put = (node: GraphNode, full: boolean): boolean => {
      const p = renderer.project(node.id);
      if (!p || (!p.onScreen && !(full && state.pinFull))) return false;
      const folder = full ? state.folderName(node.folder) : "";
      const key = full ? `F${node.id}\n${folder}` : `N${node.id}`;
      const build = (el: HTMLDivElement): void => {
        el.className = `ng-label ng-note${full ? " ng-full" : ""}`;
        el.dataset.id = node.id;
        el.dataset.folder = node.folder;
        if (full) line(el, "ng-folder", truncate(folder, NAME_MAX));
        line(el, "ng-name", truncate(node.name, NAME_MAX));
      };
      const { w, h } = this.pool.size(key, build);
      const x = clamp(p.x - w / 2, EDGE, Math.max(EDGE, width - w - EDGE));
      let y = p.y - GAP - h;
      if (y < EDGE) y = p.y + GAP;
      y = clamp(y, EDGE, Math.max(EDGE, height - h - EDGE));
      const box = { x, y, w, h };
      if (!full && taken.some((t) => overlaps(t, box))) return false;
      taken.push(box);
      this.pool.show(key, build, box);
      return true;
    };

    if (state.full && put(state.full, true)) shown++;
    const end = Math.min(state.notes.length, TRIES);
    for (let i = 0; i < end && shown < state.max; i++) {
      const node = state.notes[i];
      if (node.id !== state.full?.id && put(node, false)) shown++;
    }
  }

  /** The brain's callouts: beside the note, never over each other, only on the near half. */
  private layoutCallouts(
    renderer: GraphRenderer,
    state: LabelState,
    callouts: NonNullable<LabelState["callouts"]>,
    width: number,
    height: number,
    taken: Box[],
  ): void {
    let shown = 0;
    const points: { x: number; y: number }[] = [];
    const put = (node: GraphNode, full: boolean): boolean => {
      const p = renderer.project(node.id);
      if (!p || (!p.onScreen && !(full && state.pinFull))) return false;
      if (!full && p.depth > callouts.nearer) return false;
      if (!full && points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < CALLOUT_SPREAD)) return false;
      const number = `N\u00ba ${String(callouts.number(node)).padStart(3, "0")}`;
      const key = `C${full ? "F" : ""}${node.id}\n${number}`;
      const build = (el: HTMLDivElement): void => {
        el.className = `ng-label ng-note ng-callout${full ? " ng-full" : ""}`;
        el.dataset.id = node.id;
        el.dataset.folder = node.folder;
        line(el, "ng-index", number);
        line(el, "ng-name", truncate(node.name, NAME_MAX));
      };
      const { w, h } = this.pool.size(key, build);
      // To the right of the note, its first line level with it; to the left near the right edge.
      let x = p.x + CALLOUT_GAP;
      if (x + w > width - EDGE) x = p.x - CALLOUT_GAP - w;
      x = clamp(x, EDGE, Math.max(EDGE, width - w - EDGE));
      const y = clamp(p.y - 9, EDGE, Math.max(EDGE, height - h - EDGE));
      const box = { x, y, w, h };
      if (!full && taken.some((t) => overlaps(t, box))) return false;
      taken.push(box);
      points.push(p);
      this.pool.show(key, build, box);
      return true;
    };
    if (state.full && put(state.full, true)) shown++;
    const end = Math.min(state.notes.length, TRIES);
    for (let i = 0; i < end && shown < state.max; i++) {
      const node = state.notes[i];
      if (node.id !== state.full?.id && put(node, false)) shown++;
    }
  }

  private layoutRegions(renderer: GraphRenderer, state: LabelState, width: number, height: number, taken: Box[]): void {
    const camera = renderer.camera;
    camera.updateMatrixWorld();
    const anchors = renderer
      .regionAnchors()
      .filter((a) => a.count > 0 && state.regionVisible(a.folder))
      .sort((a, b) => b.count - a.count);
    let used = 0;
    for (const anchor of anchors) {
      if (used === REGION_LIMIT) break;
      this.point.fromArray(anchor.position).project(camera);
      if (this.point.z < -1 || this.point.z > 1) continue;
      const px = ((this.point.x + 1) / 2) * width;
      const py = ((1 - this.point.y) / 2) * height;
      if (px < 0 || px > width || py < 0 || py > height) continue;
      const key = `R${anchor.folder}\n${anchor.label}\n${anchor.count}`;
      const build = (el: HTMLDivElement): void => {
        el.className = "ng-label ng-region";
        el.dataset.folder = anchor.folder;
        line(el, "ng-name", truncate(anchor.label, REGION_MAX));
        line(el, "ng-count", formatCount(anchor.count));
      };
      const { w, h } = this.pool.size(key, build);
      const x = clamp(px - w / 2, EDGE, Math.max(EDGE, width - w - EDGE));
      // Try the anchor, then one line above or below it, before giving the name up.
      for (const dy of [0, -h, h]) {
        const box = { x, y: clamp(py - h / 2 + dy, EDGE, Math.max(EDGE, height - h - EDGE)), w, h };
        if (taken.some((t) => overlaps(t, box))) continue;
        taken.push(box);
        this.pool.show(key, build, box);
        used++;
        break;
      }
    }
  }

  dispose(): void {
    this.layer.remove();
  }
}
