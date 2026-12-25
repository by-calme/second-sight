// Plugin settings and the motion level. The only thing this plugin ever writes is its own settings.
import { App, ItemView, PluginSettingTab, Setting } from "obsidian";
import type SecondSightPlugin from "./main";
import type { DesignName, MotionLevel } from "./render/contract";
import { DESIGN_LABELS, readDesign } from "./render/designs";

export interface SecondSightSettings {
  motion: MotionLevel;
  /** The floating galaxy: on unless the saved value is exactly false. */
  float: boolean;
  /** Which look the big view draws. Saved with the vault; the floating panel is always the galaxy. */
  design: DesignName;
  /** True while the welcome still has to be shown. */
  welcome: boolean;
}

export function readSettings(data: unknown): SecondSightSettings {
  const saved = (data ?? {}) as Partial<SecondSightSettings>;
  const motion = saved.motion === "calm" || saved.motion === "off" ? saved.motion : "full";
  return { motion, float: saved.float !== false, design: readDesign(saved.design), welcome: saved.welcome === true };
}

export const NEXT_MOTION: Record<MotionLevel, MotionLevel> = { full: "calm", calm: "off", off: "full" };

const reducedQuery = "(prefers-reduced-motion: reduce)";

/** The level to use now: off with reduced motion or in an unfocused window, else the setting. */
export function motionFor(win: Window, setting: MotionLevel): MotionLevel {
  return win.matchMedia(reducedQuery).matches || !win.document.hasFocus() ? "off" : setting;
}

/** Call `apply` whenever the level for this view may have changed. Cleaned up with the view. */
export function watchMotion(view: ItemView, plugin: SecondSightPlugin, apply: (level: MotionLevel) => void): void {
  const win = view.containerEl.ownerDocument.defaultView ?? window;
  const update = (): void => {
    // The tab may have moved to another window since (then that window's own watch speaks for it).
    if ((view.containerEl.ownerDocument.defaultView ?? window) === win) apply(motionFor(win, plugin.settings.motion));
  };
  // hasFocus() is only right once the focus event has finished (it may be moving into an iframe).
  const later = (): void => void win.setTimeout(update, 0);
  view.registerDomEvent(win, "focus", later);
  view.registerDomEvent(win, "blur", later);
  const query = win.matchMedia(reducedQuery);
  query.addEventListener("change", update);
  view.register(() => query.removeEventListener("change", update));
  view.register(plugin.onMotionChange(update));
}

export class SecondSightSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: SecondSightPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName("Motion")
      .setDesc(
        "Full: flowing dust, asteroids and arrivals. Calm: slower and rarer. Off: nothing moves by itself. " +
          "Your system’s reduced motion setting and an unfocused window always mean Off.",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("full", "Full")
          .addOption("calm", "Calm")
          .addOption("off", "Off")
          .setValue(this.plugin.settings.motion)
          .onChange((value) => void this.plugin.setMotion(value as MotionLevel)),
      );
    new Setting(this.containerEl)
      .setName("Design")
      .setDesc("How this vault is drawn in the Second Sight tab. Open tabs redraw at once.")
      .addDropdown((dropdown) => {
        for (const [name, label] of Object.entries(DESIGN_LABELS)) dropdown.addOption(name, label);
        dropdown.setValue(this.plugin.settings.design).onChange((value) => void this.plugin.setDesign(readDesign(value)));
      });
    new Setting(this.containerEl)
      .setName("Floating galaxy")
      .setDesc("A small square over every app while Obsidian is open. Click it to search, read and edit this vault’s notes. Off: this vault leaves it.")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.float).onChange((value) => void this.plugin.setFloat(value)));
    new Setting(this.containerEl)
      .setName("Show floating galaxy now")
      .addButton((button) =>
        button.setButtonText("Show").onClick(() => {
          if (!this.plugin.floatIsOpen()) this.plugin.toggleFloat();
        }),
      );
    new Setting(this.containerEl)
      .setName("Show welcome again")
      .setDesc("The short introduction over the graph. Close Settings to see it.")
      .addButton((button) => button.setButtonText("Show").onClick(() => void this.plugin.showWelcome()));
  }
}
