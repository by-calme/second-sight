import { plural } from "./text";

const DEBOUNCE = 120;

export interface SearchHandlers {
  /** The query changed (debounced). '' = cleared, sent at once. */
  query(text: string): void;
  step(dir: 1 | -1): void;
  open(newTab: boolean): void;
  focus(): void;
  /** Escape on an already empty field. */
  leave(): void;
}

export class SearchBox {
  readonly el: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly status: HTMLSpanElement;
  private readonly view: Window;
  private timer = 0;

  constructor(
    container: HTMLElement,
    private readonly on: SearchHandlers,
  ) {
    const doc = container.ownerDocument;
    this.view = doc.defaultView ?? window;
    this.el = doc.createElement("div");
    this.el.className = "ng-search";
    this.input = doc.createElement("input");
    this.input.type = "search";
    this.input.name = "ng-search";
    this.input.placeholder = "Search notes /";
    this.input.setAttribute("aria-label", "Search notes");
    this.input.setAttribute("autocomplete", "off");
    this.input.spellcheck = false;
    this.input.dir = "auto";
    this.status = doc.createElement("span");
    this.status.className = "ng-matches";
    this.status.setAttribute("role", "status");
    this.el.append(this.input, this.status);
    container.appendChild(this.el);

    this.input.addEventListener("input", () => {
      this.view.clearTimeout(this.timer);
      this.timer = 0;
      if (!this.input.value.trim()) this.on.query("");
      else this.timer = this.view.setTimeout(() => this.flush(), DEBOUNCE);
    });
    this.input.addEventListener("focus", () => this.on.focus());
    this.input.addEventListener("keydown", (e) => this.key(e));
  }

  get value(): string {
    return this.input.value.trim();
  }

  focus(): void {
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  /** Empty the field and end the search. */
  clear(): void {
    if (!this.input.value) return;
    this.view.clearTimeout(this.timer);
    this.timer = 0;
    this.input.value = "";
    this.on.query("");
  }

  /** null = no search: the count is empty. */
  setCount(count: number | null): void {
    const text = count === null ? "" : count === 0 ? "No matches" : plural(count, "match", "matches");
    if (this.status.textContent !== text) this.status.textContent = text;
  }

  /** Run a search still waiting for the debounce. */
  private flush(): void {
    if (!this.timer) return;
    this.view.clearTimeout(this.timer);
    this.timer = 0;
    this.on.query(this.value);
  }

  private key(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const handled = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      handled();
      this.flush();
      this.on.step(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      handled();
      this.flush();
      this.on.open(e.metaKey || e.ctrlKey);
    } else if (e.key === "Escape") {
      handled();
      if (!this.input.value) return this.on.leave();
      this.view.clearTimeout(this.timer);
      this.timer = 0;
      this.input.value = "";
      this.on.query("");
    }
  }

  dispose(): void {
    this.view.clearTimeout(this.timer);
    this.el.remove();
  }
}
