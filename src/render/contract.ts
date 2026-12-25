import type { PerspectiveCamera } from "three";
import type { GraphData, VaultSnapshot } from "../graph-data";

/**
 * Contract between the renderer (src/render, owned by the galaxy build) and the UI layer
 * (src/ui and src/view.ts, owned by UX). Nothing in src/render or src/ui may import
 * 'obsidian': only src/view.ts talks to Obsidian, so the dev preview (dev/) can run both
 * layers in a plain browser.
 *
 * World space: +Y is up and the middle of the design is at the origin. The galaxy disc lies in the
 * XZ plane; the brain's length runs along Z (front +Z).
 */

export type Vec3 = [number, number, number];

/** A note's position on screen. x and y are CSS pixels from the canvas's top-left corner. */
export interface ScreenPoint {
  x: number;
  y: number;
  /** Distance from the camera in world units. */
  depth: number;
  /** False when the point is behind the camera or outside the canvas. */
  onScreen: boolean;
}

export interface RegionAnchor {
  /** '' = notes at the vault root (the core). */
  folder: string;
  /** Display name; 'Core' for ''. */
  label: string;
  /** Number of notes in this folder. */
  count: number;
  /** CSS hex colour of the region. */
  color: string;
  /** World-space point for the region label. */
  position: Vec3;
}

export interface CameraView {
  position: Vec3;
  target: Vec3;
}

/**
 * Ambient motion. full: flowing dust, asteroids, arrival animations. calm: slower dust, rarer
 * asteroids, ambient-only frames capped at 30 fps. off: no ambient motion and no continuous
 * redraws (draw only on demand); arrivals appear instantly.
 */
export type MotionLevel = "full" | "calm" | "off";

/** Garden findings (see src/tools/garden.ts). */
export type MarkerKind = "orphan" | "deadEnd" | "hub" | "broken";
export interface NoteMarker {
  id: string;
  kind: MarkerKind;
}

/** The looks the renderer can draw. See designs.ts for the registry. */
export type DesignName = "galaxy" | "neural" | "owl" | "earth" | "jupiter" | "saturn" | "blackhole" | "emerald" | "asteroid" | "everest" | "jellyfish" | "moon" | "nautilus" | "tree";

export interface RendererOptions {
  /** The renderer appends its own <canvas>, sized to fill this element. */
  container: HTMLElement;
  /** Vault name. Drives the per-vault design: the same key always gives the same look. */
  seedKey: string;
  reducedMotion: boolean;
  /** Initial motion level. Default: reducedMotion ? 'off' : 'full'. */
  motion?: MotionLevel;
  /**
   * For the floating panel over other apps: transparent clear colour, no sky, smoke, nebula or
   * far stars; notes, links, core and dust bands stay, with a soft dark glow behind the disc so
   * stars read over white pages. Default false (the big view, unchanged).
   */
  transparent?: boolean;
  /**
   * Which design to draw. Default 'galaxy', unchanged. 'brain': the vault as a spinning brain of
   * white lines on black. Each design has its own layout and look but fills this same contract.
   * createRenderer in designs.ts picks the design; scene.ts always draws the galaxy.
   */
  design?: DesignName;
}

export interface GraphRenderer {
  readonly canvas: HTMLCanvasElement;
  /** The UI attaches orbit controls to this camera. */
  readonly camera: PerspectiveCamera;
  /** Galaxy radius R in world units (zoom limits are 0.25R to 5R). Valid after setData. */
  readonly radius: number;
  /**
   * Only on designs that turn the model by themselves (the brain): true while it is turning now,
   * false while paused (a note hovered, the user dragging or just active, a search shown) or
   * with motion off. Absent on the galaxy. The UI then skips its own idle camera turn, and
   * re-picks under a resting pointer while the model moves.
   */
  readonly turning?: boolean;

  /**
   * Replace the graph: recompute layout and buffers. Notes and links that were not in the
   * previous setData animate in (a falling star that settles; a link drawn from end to end),
   * except on the first setData, when motion is 'off', or when more than 50 notes are new.
   * Note positions never move otherwise.
   */
  setData(graph: GraphData): void;
  /** Change the ambient motion level (see MotionLevel). Note positions never move. */
  setMotion(level: MotionLevel): void;
  /**
   * Local focus. hops maps note id -> hop distance from center (0 = center), e.g. the result of
   * neighbors(graph, center, 2) from src/tools/neighbors.ts. Notes not in hops are dimmed and
   * not pickable (like setFilter); hop 1 full, hop 2 softer. null = focus off.
   */
  setFocus(center: string | null, hops: ReadonlyMap<string, number> | null): void;
  /**
   * Garden markers on notes, in the HUD style ([] clears). 'broken' also draws a short stub
   * line leaving the note toward nothing.
   */
  setMarkers(markers: readonly NoteMarker[]): void;
  /** null = everything visible. Otherwise notes not in the set are dimmed and not pickable. */
  setFilter(visible: ReadonlySet<string> | null): void;
  setHovered(id: string | null): void;
  setSelected(id: string | null): void;

  /** The note under a canvas point (CSS px), or null. Ignores dimmed notes. */
  pick(x: number, y: number): string | null;
  /**
   * The region under a canvas point (CSS px): '' = the galactic core, a folder name = that
   * folder's cluster, null = empty space. Hit areas are the projected cluster and core shapes,
   * not single stars. Ignores dimmed notes.
   */
  pickRegion(x: number, y: number): string | null;
  /** Visual emphasis for the hovered region ('' = the core); null = none. */
  setHoveredRegion(region: string | null): void;
  /**
   * Glowing search paths. Each path is a list of note ids from a core note to a search match;
   * consecutive ids are linked notes. [] clears them. While any path is shown the renderer
   * animates: light pulses travel along each path from the core outward.
   */
  setPaths(paths: string[][]): void;
  /** A camera view that frames the given notes so all are in view; [] = defaultView(). */
  frameView(ids: string[]): CameraView;
  project(id: string): ScreenPoint | null;
  regionAnchors(): RegionAnchor[];
  /** Seeded opening camera view for this vault. */
  defaultView(): CameraView;

  /** Call after the container's size changes. */
  resize(): void;
  /** Ask for a redraw on the next tick. */
  requestRender(): void;
  /**
   * Draw one frame now, synchronously, even when inactive or when the page is hidden (no
   * requestAnimationFrame). For screenshots, tests and benchmarks; the plugin never needs it.
   */
  renderNow(): void;
  /** From three's renderer.info: draw calls of the last frame, and live GPU geometries/textures. */
  stats(): { drawCalls: number; geometries: number; textures: number };
  /**
   * Called on every tick while active, before drawing. Callbacks may call requestRender().
   * Returns an unsubscribe function.
   */
  onTick(cb: (dtMs: number) => void): () => void;
  /**
   * true: run a requestAnimationFrame loop. Each tick runs the onTick callbacks, then draws
   * if a redraw was requested (or the renderer is animating). false: cancel the loop
   * entirely, so there are no ticks and no draws until it is set true again.
   */
  setActive(active: boolean): void;
  /** Stop the loop, free all GPU resources and remove the canvas. Safe to call twice. */
  dispose(): void;
}

export type CreateRenderer = (options: RendererOptions) => GraphRenderer;

/** What the Obsidian view (or the dev preview) gives the UI layer. */
export interface UIHost {
  /** The view's content element. The UI adds its overlay DOM inside it. */
  container: HTMLElement;
  renderer: GraphRenderer;
  /** Open the note. newTab = the user asked for a new tab (Cmd/Ctrl-click). */
  openNote(id: string, newTab: boolean): void;
  /** Motion level at mount. Default: 'off' with reduced motion, else 'full'. */
  motion?: MotionLevel;
  /** The user's Motion setting, shown in the hint bar (it can differ from the level in use). */
  motionSetting?: MotionLevel;
  /** Switch to the next Motion setting. When absent, the hint bar has no toggle. */
  cycleMotion?(): void;
}

export interface GraphUI {
  /**
   * New graph data (the vault changed). Keeps the camera where it is. snapshot is the raw
   * vault data the graph was built from (link directions and unresolved links, for Garden).
   */
  setData(graph: GraphData, snapshot: VaultSnapshot): void;
  /** The active note changed outside the graph. */
  setSelected(id: string | null): void;
  /** The view became visible (true) or hidden (false). */
  setActive(active: boolean): void;
  /** Apply the motion level in use; setting is the user's choice, for the hint bar. */
  setMotion(level: MotionLevel, setting?: MotionLevel): void;
  /** Glide to a note and name it (the sidebar's "Open in Second Sight"). */
  focusNote(id: string): void;
  /** Remove all DOM, listeners, observers and controls, and dispose the renderer. */
  dispose(): void;
}

export type MountUI = (host: UIHost, graph: GraphData, snapshot: VaultSnapshot) => GraphUI;
