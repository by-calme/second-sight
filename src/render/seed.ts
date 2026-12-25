// Per-vault variation. Same vault name, same galaxy. Nothing is stored.

export function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random stream for one item (a note, the dust, the starfield), independent of all others. */
export function streamFor(vaultSeed: number, key: string): () => number {
  return mulberry32((fnv1a(key) ^ Math.imul(vaultSeed, 0x9e3779b1)) >>> 0);
}

/** Standard normal from a uniform stream. */
export function gauss(rnd: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
}

export interface VaultDesign {
  seed: number;
  rings: number; // orbit rings before a big vault adds more
  spacing: number; // exponent of the ring spacing: under 1 packs the outer rings
  phase: number; // radians, where the first folder starts
  tilt: number; // radians above the disc
  azimuth: number; // radians, small: the wide axis stays roughly horizontal
  dust: number; // gold dust density
  dustAt: number; // 0..1, how far out the gold band sits
  nebulaX: number; // 0..1 across the canvas
  nebulaY: number; // 0..1 from the bottom
  nebulaSeed: number;
  tint: number; // 0 = lavender, 1 = silver
  accentHue: number; // degrees, warm only
  drift: 1 | -1;
  twin: boolean; // a second, finer gold thread further in
}

export function vaultDesign(seedKey: string): VaultDesign {
  const seed = fnv1a(seedKey);
  const r = mulberry32(seed);
  const deg = Math.PI / 180;
  // Draw order is part of the format: only ever append.
  return {
    seed,
    rings: 4 + Math.floor(r() * 2.6),
    spacing: 0.8 + r() * 0.45,
    phase: r() * 2 * Math.PI,
    tilt: (20 + r() * 13) * deg,
    azimuth: (r() - 0.5) * 0.5,
    dust: 0.7 + r() * 0.45,
    dustAt: r(),
    nebulaX: 0.25 + r() * 0.5,
    nebulaY: 0.63 + r() * 0.12,
    nebulaSeed: r() * 50,
    tint: r(),
    accentHue: 19 + r() * 16,
    drift: r() < 0.5 ? -1 : 1,
    twin: r() >= 0.5,
  };
}
