import { Plugin, TFile, WorkspaceLeaf } from "obsidian";
import type { DesignName, MotionLevel } from "./render/contract";
import { readSettings, SecondSightSettingTab, type SecondSightSettings } from "./settings";
import { SecondSightView, VIEW_TYPE_SECOND_SIGHT } from "./view";
import { registerFloat, type FloatController } from "./float";
import { nextDesign } from "./first-run";
import { DESIGN_LABELS } from "./render/designs";

export default class SecondSightPlugin extends Plugin {
  settings: SecondSightSettings = readSettings(null);
  private readonly motionListeners = new Set<() => void>();
  private markdownLeaf: WorkspaceLeaf | null = null;
  private floatController: FloatController | null = null;

  async onload(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.settings = readSettings(saved);
    // Only a vault with no saved data is new. Save at once, so a restart cannot take a second design.
    const firstRun = saved === null || saved === undefined;
    if (firstRun) {
      // Wrapped, so that reaching localStorage can fail inside nextDesign too.
      this.settings.design = nextDesign(
        {
          getItem: (key) => window.localStorage.getItem(key),
          setItem: (key, value) => window.localStorage.setItem(key, value),
        },
        DESIGN_LABELS,
      );
      this.settings.welcome = true;
      await this.saveData(this.settings);
    }

    this.registerView(VIEW_TYPE_SECOND_SIGHT, (leaf) => new SecondSightView(leaf, this));
    this.addSettingTab(new SecondSightSettingTab(this.app, this));

    this.addRibbonIcon("orbit", "Open Second Sight", () => {
      void this.activateView();
    });
    this.addCommand({
      id: "open",
      name: "Open",
      callback: () => {
        void this.activateView();
      },
    });
    this.floatController = registerFloat(this);
    this.addRibbonIcon("picture-in-picture-2", "Open floating galaxy", () => void this.floatController?.open());

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view.getViewType() === "markdown") this.markdownLeaf = leaf;
      }),
    );

    if (firstRun) this.app.workspace.onLayoutReady(() => void this.activateView());
  }

  async setMotion(motion: MotionLevel): Promise<void> {
    this.settings.motion = motion;
    for (const apply of this.motionListeners) apply();
    await this.saveData(this.settings);
  }

  /** Save the Design setting and redraw every open Second Sight tab, and the floating panel, with it. */
  async setDesign(design: DesignName): Promise<void> {
    if (design === this.settings.design) return;
    this.settings.design = design;
    await this.saveData(this.settings);
    for (const view of this.views()) view.remount();
    this.floatController?.redesign();
  }

  /** The user closed the welcome: take it off every tab and do not show it again. */
  async dismissWelcome(): Promise<void> {
    this.settings.welcome = false;
    for (const view of this.views()) view.disposeWelcome();
    await this.saveData(this.settings);
  }

  /** Open the graph with the welcome over it, also in tabs that are already open. */
  async showWelcome(): Promise<void> {
    this.settings.welcome = true;
    await this.saveData(this.settings);
    await this.activateView();
    for (const view of this.views()) view.showWelcome();
  }

  private views(): SecondSightView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_SECOND_SIGHT)
      .flatMap((leaf) => (leaf.view instanceof SecondSightView ? [leaf.view] : []));
  }

  async setFloat(on: boolean): Promise<void> {
    this.settings.float = on;
    await this.saveData(this.settings);
    this.floatController?.setEnabled(on);
  }

  toggleFloat(): void {
    this.floatController?.toggle();
  }

  floatIsOpen(): boolean {
    return this.floatController?.isOpen() ?? false;
  }

  /** Call `listener` when the Motion setting changes. Returns an unsubscribe function. */
  onMotionChange(listener: () => void): () => void {
    this.motionListeners.add(listener);
    return () => this.motionListeners.delete(listener);
  }

  async openNote(id: string, newTab: boolean): Promise<void> {
    const { workspace, vault } = this.app;
    const file = vault.getAbstractFileByPath(id);
    if (!(file instanceof TFile)) return;
    const leaf = (newTab ? null : this.recentMarkdownLeaf()) ?? workspace.getLeaf("tab");
    await leaf.openFile(file);
    await workspace.revealLeaf(leaf);
  }

  /** The markdown tab the user used last, skipping pinned tabs. */
  private recentMarkdownLeaf(): WorkspaceLeaf | null {
    const { workspace } = this.app;
    const open = workspace.getLeavesOfType("markdown").filter((leaf) => !leaf.getViewState().pinned);
    const recent = [this.markdownLeaf, workspace.getMostRecentLeaf()].find(
      (leaf): leaf is WorkspaceLeaf => leaf !== null && open.includes(leaf),
    );
    return recent ?? open[0] ?? null;
  }

  private async activateView(): Promise<WorkspaceLeaf> {
    const { workspace } = this.app;

    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_SECOND_SIGHT)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_SECOND_SIGHT, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf;
  }

}
