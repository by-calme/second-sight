// The designs the big view can draw. Each one is a layout and a look behind the same
// GraphRenderer contract (contract.ts); this file is the only place that knows them all.
// To add a design: write a createRenderer for it, add its name to DesignName in contract.ts and
// one line to DESIGNS and DESIGN_LABELS below. The floating panel does not use this: it
// imports the galaxy's createRenderer from scene.ts directly.
import { createNeuralRenderer } from "./neural-scene";
import { createOwlRenderer } from "./owl-scene";
import { createEarthRenderer } from "./earth-scene";
import { createJupiterRenderer } from "./jupiter-scene";
import { createSaturnRenderer } from "./saturn-scene";
import { createBlackholeRenderer } from "./blackhole-scene";
import { createEmeraldRenderer } from "./emerald-scene";
import { createAsteroidRenderer } from "./asteroid-scene";
import { createEverestRenderer } from "./everest-scene";
import { createJellyfishRenderer } from "./jellyfish-scene";
import { createMoonRenderer } from "./moon-scene";
import { createNautilusRenderer } from "./nautilus-scene";
import { createTreeRenderer } from "./tree-scene";
import type { CreateRenderer, DesignName } from "./contract";
import { createRenderer as createGalaxyRenderer } from "./scene";

export const DESIGNS: Record<DesignName, CreateRenderer> = {
  galaxy: createGalaxyRenderer,
  neural: createNeuralRenderer,
  owl: createOwlRenderer,
  earth: createEarthRenderer,
  jupiter: createJupiterRenderer,
  saturn: createSaturnRenderer,
  blackhole: createBlackholeRenderer,
  emerald: createEmeraldRenderer,
  asteroid: createAsteroidRenderer,
  everest: createEverestRenderer,
  jellyfish: createJellyfishRenderer,
  moon: createMoonRenderer,
  nautilus: createNautilusRenderer,
  tree: createTreeRenderer,
};

/** Names for the Design setting, in the order they are listed. */
export const DESIGN_LABELS: Record<DesignName, string> = {
  galaxy: "Galaxy",
  neural: "Neural",
  owl: "Nocturne",
  earth: "Terra",
  jupiter: "Jove",
  saturn: "Cronus",
  blackhole: "Horizon",
  emerald: "Beryl",
  asteroid: "Vesta",
  everest: "Summit",
  jellyfish: "Medusa",
  moon: "Selene",
  nautilus: "Spira",
  tree: "Arbor",
};

export const DEFAULT_DESIGN: DesignName = "galaxy";

export function readDesign(value: unknown): DesignName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DESIGNS, value) ? (value as DesignName) : DEFAULT_DESIGN;
}

/** The renderer for options.design (the galaxy when absent). */
export const createRenderer: CreateRenderer = (options) => DESIGNS[readDesign(options.design)](options);
