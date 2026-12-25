// The galaxy's palette: white and grey on pure black, like every other design. Every value is a
// grey (r = g = b), written as sRGB 0..1 and used as it is; only LineMaterial wants linear (theme.ts).
// theme.ts keeps the shared helpers; this file is the galaxy's own colours.
import type { VaultDesign } from "./seed";
import type { RGB } from "./theme";

const grey = (v: number): RGB => [v, v, v];
const hexGrey = (v: number): string => `#${Math.round(v * 255).toString(16).padStart(2, "0").repeat(3)}`;

export interface Palette {
  note: RGB;
  root: RGB;
  /** Search matches, the selected note, route ends: told apart by ring and size, not by hue. */
  accent: RGB;
  link: RGB;
  ring: RGB;
  /** The dust bands: a dim grey grain and a lighter one. */
  gold: RGB;
  goldBright: RGB;
}

export function palette(design: VaultDesign): Palette {
  // `tint` used to pick a hue; now it only nudges how bright the notes are (0.74 .. 0.82).
  return {
    note: grey(0.74 + 0.08 * design.tint),
    root: grey(0.92),
    accent: grey(1),
    link: grey(0.54),
    ring: grey(0.58),
    gold: grey(0.6),
    goldBright: grey(0.86),
  };
}

/** The HUD's own colours, on the container: the overlay's blue-grey text and orange accent become neutral. */
export const HUD_GREYS: Record<string, string> = {
  "--ng-accent": "#ffffff",
  "--ng-mute": "#9b9b9b",
  "--ng-text": "#cccccc",
  "--ng-fg": "#f4f4f4",
  "--ng-panel": "rgba(0, 0, 0, 0.86)",
};

export const BACKGROUND = 0x000000;
export const STATE = { hover: grey(0.95), dimmed: grey(0.3) };

/** Folder and cluster colours: eight distinct greys, #6a6a6a to #e8e8e8. The lightest is the core's. */
const LEVELS = [0x6a, 0x7f, 0x94, 0xa8, 0xbc, 0xcc, 0xda, 0xe8].map((v) => hexGrey(v / 255));
export const CORE_GREY = LEVELS[LEVELS.length - 1];
const FOLDER_GREYS = LEVELS.slice(0, -1);
/** Region i's grey. Neighbouring regions (3 apart in a set of 7) never get neighbouring greys. */
export const regionGrey = (i: number): string => FOLDER_GREYS[(i * 3) % FOLDER_GREYS.length];
