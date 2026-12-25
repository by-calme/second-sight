// The only Obsidian-facing part of the view. Read-only: it never writes to the vault.
import { debounce, ItemView, WorkspaceLeaf } from "obsidian";
import { buildGraph } from "./graph-data";
import type SecondSightPlugin from "./main";
import type { GraphRenderer, GraphUI } from "./render/contract";
import { createRenderer } from "./render/designs";
import { motionFor, NEXT_MOTION, watchMotion } from "./settings";
import { mountUI } from "./ui/index";
import { mountWelcome } from "./ui/welcome";
import { readSnapshot } from "./vault-snapshot";

export const VIEW_TYPE_SECOND_SIGHT = "second-sight-view";

export class SecondSightView extends ItemView {
  private ui: GraphUI | null = null;
  private welcomeDispose: (() => void) | null = null;
  private refresh = debounce(
    () => {
      const snapshot = readSnapshot(this.app);
      this.ui?.setData(buildGraph(snapshot), snapshot);
    },
    500,
    true,
  );

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: SecondSightPlugin,
  ) {
    super(leaf);
    // Files clicked elsewhere must not take over this tab.
    this.navigation = false;
  }

  getViewType(): string {
    return VIEW_TYPE_SECOND_SIGHT;
  }

  getDisplayText(): string {
    return "Second Sight";
  }

  getIcon(): string {
    return "orbit";
  }

  async onOpen(): Promise<void> {
    const { workspace, metadataCache, vault } = this.app;
    // Before the first draw: if that one fails, a later one still follows the vault.
    const watch = (): void => watchMotion(this, this.plugin, (level) => this.ui?.setMotion(level, this.plugin.settings.motion));
    watch();
    this.registerEvent(metadataCache.on("resolved", () => this.refresh()));
    // An unlinked note can go or change its name without any file being indexed again.
    this.registerEvent(vault.on("rename", () => this.refresh()));
    this.registerEvent(vault.on("delete", () => this.refresh()));
    this.registerEvent(workspace.on("file-open", (file) => this.ui?.setSelected(file?.path ?? null)));
    // Moved to its own window (or back): draw again there, with that window's frames and focus.
    this.register(
      this.containerEl.onWindowMigrated(() => {
        watch();
        this.remount();
      }),
    );
    this.mount();
  }

  /** Draw the graph again with the Design setting in force (the setting changed). */
  remount(): void {
    this.refresh.cancel();
    this.disposeWelcome();
    this.ui?.dispose();
    this.ui = null;
    this.mount(true);
  }

  /** Put the welcome over the graph, unless it is already there or there is no graph. */
  showWelcome(remounted = false): void {
    if (!this.ui || this.welcomeDispose) return;
    this.welcomeDispose = mountWelcome({
      container: this.contentEl,
      design: this.plugin.settings.design,
      float: this.plugin.settings.float,
      onDesign: (design) => void this.plugin.setDesign(design),
      onDone: () => void this.plugin.dismissWelcome(),
      ...(remounted ? { remounted } : {}),
    });
  }

  disposeWelcome(): void {
    this.welcomeDispose?.();
    this.welcomeDispose = null;
  }

  /** Create the renderer and the UI. False when WebGL is missing. */
  private mount(remounted = false): boolean {
    const { workspace } = this.app;
    this.contentEl.empty();

    const win = this.containerEl.ownerDocument.defaultView ?? window;
    const motion = motionFor(win, this.plugin.settings.motion);
    let renderer: GraphRenderer;
    try {
      renderer = createRenderer({
        container: this.contentEl,
        seedKey: this.app.vault.getName(),
        reducedMotion: win.matchMedia("(prefers-reduced-motion: reduce)").matches,
        motion,
        design: this.plugin.settings.design,
      });
    } catch (error) {
      console.error("Second Sight: could not create the renderer", error);
      this.contentEl.empty();
      this.contentEl.createEl("p", { text: "Second Sight needs WebGL, which isn't available here." });
      return false;
    }
    const snapshot = readSnapshot(this.app);
    this.ui = mountUI(
      {
        container: this.contentEl,
        renderer,
        openNote: (id, newTab) => void this.plugin.openNote(id, newTab),
        motion,
        motionSetting: this.plugin.settings.motion,
        cycleMotion: () => void this.plugin.setMotion(NEXT_MOTION[this.plugin.settings.motion]),
      },
      buildGraph(snapshot),
      snapshot,
    );
    this.ui.setSelected(workspace.getActiveFile()?.path ?? null);
    if (this.plugin.settings.welcome) this.showWelcome(remounted);
    return true;
  }

  /** Glide to a note and name it. */
  focusNote(id: string): void {
    this.ui?.focusNote(id);
  }

  async onClose(): Promise<void> {
    this.refresh.cancel();
    this.disposeWelcome();
    this.ui?.dispose();
    this.ui = null;
    this.contentEl.empty();
  }
}
