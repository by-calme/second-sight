// The one-time welcome over the graph. Plain DOM: it knows nothing about Obsidian or settings.
import type { DesignName } from "../render/contract";
import { DESIGN_LABELS, readDesign } from "../render/designs";

export interface WelcomeOptions {
  /** The view's element (.ng-host). */
  container: HTMLElement;
  /** The design this vault draws now; the picker starts on it. */
  design: DesignName;
  /** Is the floating square on? Off: the welcome does not mention it. */
  float: boolean;
  /** The user picked another design. The view redraws itself and mounts a fresh welcome. */
  onDesign(design: DesignName): void;
  /** The user closed the welcome. Called at most once. */
  onDone(): void;
  /** Mounted again after onDesign: put keyboard focus back on the picker and skip the entrance. */
  remounted?: boolean;
}

export interface WelcomeLine {
  action: string;
  result: string;
  /** Draw the floating square beside the action, so people recognise it. */
  square?: boolean;
}

/** The action lines, in order. The floating square is mentioned only while it is on. */
export function welcomeLines(float: boolean): WelcomeLine[] {
  const lines: WelcomeLine[] = [
    { action: "Drag", result: "turn it. Scroll to zoom." },
    { action: "Click a note", result: "open it." },
  ];
  if (float) {
    const result = "click it to search and read notes from any app while Obsidian is open.";
    lines.push({ action: "White square", result, square: true });
  }
  return lines;
}

let mounted = 0; // two Second Sight tabs must not share an id

/** Show the welcome. Returns a dispose function, which never calls onDone. */
export function mountWelcome(options: WelcomeOptions): () => void {
  const { container } = options;
  const doc = container.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    parent: HTMLElement,
    className = "",
    text = "",
  ): HTMLElementTagNameMap[K] => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    parent.appendChild(el);
    return el;
  };

  const panel = doc.createElement("div");
  panel.className = options.remounted ? "ng-welcome ng-still" : "ng-welcome";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "Welcome to Second Sight");

  make("h2", panel, "", "Second Sight");
  make("p", panel, "", "This is your vault. Every point is a note.");

  const list = make("dl", panel);
  for (const line of welcomeLines(options.float)) {
    const action = make("dt", list, "", line.action);
    if (line.square) make("span", action, "ng-welcome-square").setAttribute("aria-hidden", "true");
    make("dd", list, "", line.result);
  }
  make("p", panel, "ng-welcome-quiet", "The orbit icon in Obsidian’s left bar opens this view.");

  const label = make("label", panel);
  make("span", label, "", "Design");
  const select = make("select", make("span", label, "ng-welcome-select"));
  for (const [name, text] of Object.entries(DESIGN_LABELS)) make("option", select, "", text).value = name;
  select.value = options.design;
  const hint = make("p", panel, "ng-welcome-quiet", "You can change this later in settings.");
  hint.id = `ng-welcome-hint-${++mounted}`;
  select.setAttribute("aria-describedby", hint.id);

  const button = make("button", panel, "", "Got it");
  button.type = "button";

  let closed = false;
  const dispose = (): void => {
    closed = true;
    panel.remove();
  };
  const done = (): void => {
    if (closed) return;
    dispose();
    options.onDone();
  };
  button.addEventListener("click", done);
  select.addEventListener("change", () => {
    if (!closed) options.onDesign(readDesign(select.value));
  });

  // What happens on the panel stays on the panel; the graph never hears of it.
  for (const type of ["pointerdown", "pointermove", "pointerup", "click", "dblclick", "wheel"]) {
    panel.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  }
  panel.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave app shortcuts alone
    e.stopPropagation();
    if (e.key !== "Escape") return;
    e.preventDefault();
    done();
  });

  container.prepend(panel); // first in Tab order: the graph keeps Tab for stepping through notes
  if (options.remounted) select.focus();
  return dispose;
}
