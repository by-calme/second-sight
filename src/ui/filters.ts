import type { GraphData } from "../graph-data";
import type { RegionAnchor } from "../render/contract";
import { formatCount, plural, truncate } from "./text";

const TAG_PAGE = 40;

/** Folder AND tag filter. `onChange` gets null when nothing is filtered out. */
export class FilterPanel {
  readonly el: HTMLDivElement;
  private readonly doc: Document;
  private readonly count: HTMLParagraphElement;
  private readonly body: HTMLDivElement;
  private readonly hiddenFolders = new Set<string>();
  private readonly tags = new Set<string>();
  private graph: GraphData = { nodes: [], links: [], folders: [], tags: [] };
  private anchors: RegionAnchor[] = [];
  private visible: Set<string> | null = null;
  private showAllTags = false;

  constructor(
    container: HTMLElement,
    private readonly onChange: (visible: ReadonlySet<string> | null) => void,
  ) {
    this.doc = container.ownerDocument;
    this.el = this.make("div", "ng-panel");
    const title = this.make("h2", "ng-section-title");
    title.textContent = "Filters";
    this.count = this.make("p", "ng-total");
    this.count.setAttribute("role", "status");
    this.body = this.make("div", "ng-filters");
    this.el.append(title, this.count, this.body);
    container.appendChild(this.el);
  }

  /** Keeps the current choices, dropping folders and tags that no longer exist. */
  setData(graph: GraphData, anchors: RegionAnchor[]): void {
    this.graph = graph;
    this.anchors = anchors;
    for (const f of this.hiddenFolders) if (!graph.folders.includes(f)) this.hiddenFolders.delete(f);
    for (const t of this.tags) if (!graph.tags.includes(t)) this.tags.delete(t);
    this.render();
    this.apply();
  }

  folderName(folder: string): string {
    return this.anchors.find((a) => a.folder === folder)?.label ?? (folder || "Root");
  }

  private apply(): void {
    const { nodes } = this.graph;
    const filtered = this.hiddenFolders.size > 0 || this.tags.size > 0;
    this.visible = filtered
      ? new Set(
          nodes
            .filter(
              (n) => !this.hiddenFolders.has(n.folder) && (!this.tags.size || n.tags.some((t) => this.tags.has(t))),
            )
            .map((n) => n.id),
        )
      : null;
    const shown = this.visible?.size ?? nodes.length;
    this.count.textContent = `${formatCount(shown)} of ${plural(nodes.length, "note")}`;
    this.el.classList.toggle("is-filtered", filtered);
    this.onChange(this.visible);
  }

  private render(): void {
    const focusKey = (this.doc.activeElement as HTMLElement | null)?.dataset?.key;
    this.body.textContent = "";
    const { nodes, folders, tags } = this.graph;

    const perFolder = new Map<string, number>();
    const perTag = new Map<string, number>();
    for (const n of nodes) {
      perFolder.set(n.folder, (perFolder.get(n.folder) ?? 0) + 1);
      for (const t of n.tags) perTag.set(t, (perTag.get(t) ?? 0) + 1);
    }

    const folderSet = this.section("Folders", [
      this.action("all", "All", () => this.hiddenFolders.clear()),
      this.action("none", "None", () => folders.forEach((f) => this.hiddenFolders.add(f))),
    ]);
    for (const folder of folders) {
      const row = this.make("label", "ng-folder-row");
      const box = this.make("input", "");
      box.type = "checkbox";
      box.checked = !this.hiddenFolders.has(folder);
      box.dataset.key = `folder:${folder}`;
      box.addEventListener("change", () => {
        if (box.checked) this.hiddenFolders.delete(folder);
        else this.hiddenFolders.add(folder);
        this.apply();
      });
      const dot = this.make("span", "ng-dot");
      dot.style.background = this.anchors.find((a) => a.folder === folder)?.color ?? "var(--ng-mute)";
      const name = this.make("span", "ng-row-name");
      name.dir = "auto";
      name.textContent = name.title = this.folderName(folder);
      const num = this.make("span", "ng-num");
      num.textContent = formatCount(perFolder.get(folder) ?? 0);
      row.append(box, dot, name, num);
      folderSet.append(row);
    }

    if (tags.length) {
      const set = this.section(
        "Tags",
        this.tags.size ? [this.action("clear-tags", "Clear", () => this.tags.clear())] : [],
      );
      const chips = this.make("div", "ng-chips");
      set.append(chips);
      const ordered = [...tags].sort((a, b) => (perTag.get(b) ?? 0) - (perTag.get(a) ?? 0));
      const shown = this.showAllTags
        ? ordered
        : ordered.filter((t, i) => i < TAG_PAGE || this.tags.has(t));
      for (const tag of shown) {
        const chip = this.button("ng-chip", `#${truncate(tag, 32)}`);
        chip.title = `#${tag}, ${plural(perTag.get(tag) ?? 0, "note")}`;
        chip.dataset.key = `tag:${tag}`;
        chip.setAttribute("aria-pressed", String(this.tags.has(tag)));
        chip.addEventListener("click", () => {
          if (this.tags.has(tag)) this.tags.delete(tag);
          else this.tags.add(tag);
          this.render();
          this.apply();
        });
        chips.append(chip);
      }
      if (ordered.length > TAG_PAGE) {
        const more = this.button("ng-link", this.showAllTags ? "Show fewer tags" : `Show all ${plural(ordered.length, "tag")}`);
        more.dataset.key = "more-tags";
        more.addEventListener("click", () => {
          this.showAllTags = !this.showAllTags;
          this.render();
        });
        set.append(more);
      }
    }

    if (focusKey) {
      const again = Array.from(this.body.querySelectorAll<HTMLElement>("[data-key]")).find(
        (e) => e.dataset.key === focusKey,
      );
      (again ?? this.body.querySelector<HTMLElement>("button, input"))?.focus();
    }
  }

  private section(title: string, actions: HTMLButtonElement[]): HTMLDivElement {
    const set = this.make("div", "ng-group");
    set.setAttribute("role", "group");
    set.setAttribute("aria-label", title);
    const head = this.make("div", "ng-group-head");
    const name = this.make("span", "ng-group-title");
    name.textContent = title;
    head.append(name, ...actions);
    set.append(head);
    this.body.append(set);
    return set;
  }

  private action(key: string, text: string, change: () => void): HTMLButtonElement {
    const b = this.button("ng-link", text);
    b.dataset.key = key;
    b.addEventListener("click", () => {
      change();
      this.render();
      this.apply();
    });
    return b;
  }

  private button(className: string, text: string): HTMLButtonElement {
    const b = this.make("button", className);
    b.type = "button";
    b.textContent = text;
    return b;
  }

  private make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    return el;
  }

  dispose(): void {
    this.el.remove();
  }
}
