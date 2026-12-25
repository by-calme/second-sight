// Reads a note for the float panel's reading view. Read-only: it only reads, never writes.
import { App, Component, MarkdownRenderer, TFile } from "obsidian";

const MAX_CHARS = 60000;
// Elements that are dropped with everything inside them.
const DROP = new Set(["script", "style", "iframe", "object", "embed", "svg", "img", "video", "audio", "canvas", "link", "meta", "button", "form", "textarea", "select", "base", "math", "template", "noscript"]);
// Elements that are kept (with only safe attributes). Anything else is unwrapped to its children.
const KEEP = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "a", "strong", "em", "b", "i", "u", "code", "pre", "blockquote", "hr", "br", "table", "thead", "tbody", "tr", "th", "td", "span", "div", "del", "s", "mark", "sup", "sub"]);

function clean(node: Element, doc: Document): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) {
      child.remove();
      continue;
    }
    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP.has(tag) || el.classList.contains("copy-code-button") || el.classList.contains("edit-block-button")) {
      el.remove();
      continue;
    }
    if (tag === "input") {
      // Task list checkboxes become plain text.
      const done = (el as HTMLInputElement).checked;
      el.replaceWith(doc.createTextNode(done ? "\u2611 " : "\u2610 "));
      continue;
    }
    clean(el, doc);
    if (!KEEP.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    const classes = Array.from(el.classList).filter((c) => /^[a-z0-9-]{1,40}$/i.test(c));
    const href = tag === "a" ? el.getAttribute("data-href") : null;
    for (const name of el.getAttributeNames()) el.removeAttribute(name);
    if (classes.length) el.setAttribute("class", classes.join(" "));
    if (tag === "a") {
      if (href && classes.includes("internal-link")) el.setAttribute("data-href", href);
      else {
        // External links and tags are text: the float page never navigates.
        const span = doc.createElement("span");
        if (classes.length) span.setAttribute("class", classes.join(" "));
        span.append(...Array.from(el.childNodes));
        el.replaceWith(span);
      }
    }
  }
}

/** The note as safe HTML (a fixed tag list, no scripts, images, styles or handlers). */
export async function readNote(app: App, file: TFile): Promise<{ title: string; html: string }> {
  let md = await app.vault.read(file);
  md = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  if (md.length > MAX_CHARS) md = md.slice(0, MAX_CHARS) + "\n\n\u2026";
  const holder = document.createElement("div");
  const component = new Component();
  component.load();
  try {
    await MarkdownRenderer.render(app, md, holder, file.path, component);
    await new Promise((r) => setTimeout(r, 30)); // let post-processors finish
    clean(holder, document);
  } finally {
    component.unload();
  }
  return { title: file.basename, html: holder.innerHTML };
}
