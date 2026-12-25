// The HUD palette: near-black, grey, lavender, gold and one warm accent. All colours are sRGB
// 0..1 and are written to the screen as they are; only LineMaterial wants linear (see linear()).
import type { VaultDesign } from "./seed";

export type RGB = [number, number, number];

export function hex(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function toHex(c: RGB): string {
  return `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
}

export const linear = (c: RGB): RGB =>
  c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as RGB;

export const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export function hsl(h: number, s: number, l: number): RGB {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

export interface Palette {
  note: RGB;
  root: RGB;
  accent: RGB;
  link: RGB;
  ring: RGB;
  gold: RGB;
  goldBright: RGB;
}

export function palette(design: VaultDesign): Palette {
  return {
    note: mix(hex("#9697fa"), hex("#b4bce0"), design.tint),
    root: mix(hex("#dcdcfa"), hex("#e8e9ee"), design.tint),
    accent: hsl(design.accentHue, 0.95, 0.6),
    link: hex("#868ca6"),
    ring: hex("#9497ae"),
    gold: hex("#b79a62"),
    goldBright: hex("#f0dbab"),
  };
}

export const BACKGROUND = 0x040409;
export const STATE = { hover: hex("#f2f3fb"), dimmed: hex("#4a4d5c") };
