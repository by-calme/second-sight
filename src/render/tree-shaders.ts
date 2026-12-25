// GLSL for the Arbor design. White light on black: every colour is white times an alpha, or a grey level.
// Everything that moves (twigs, leaves, links, notes, the black depth-only limbs) is displaced in the vertex
// shader by the same wind function, swayOf, which is generated from the numbers in tree.ts (SWAY) and mirrors
// swayOffset there, so the CPU can follow a note exactly. The trunk's flexibility is near 0 and the roots' is
// 0, so they barely move or never move; a vertex's flexibility grows with its branch's thinness and the
// shader scales it with height.
// @ts-ignore TS5097
import { CROWN_TOP, SWAY, TREE } from "./tree.ts";

const f = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v));

export const SWAY_GLSL = /* glsl */ `
uniform float uTime;
uniform float uAmp;       // 0 still .. 1 breeze
uniform vec2 uWind;       // direction in the tree's frame
uniform vec4 uGust;       // front, amplitude, direction x, z
uniform float uFlutter;
vec3 swayOf(vec3 p, float flex, vec2 leaf) {
  float hs = smoothstep(0.08, 1.0, clamp(p.y / ${f(CROWN_TOP)}, 0.0, 1.0));
  float A = flex * (${f(SWAY.heightFloor)} + (1.0 - ${f(SWAY.heightFloor)}) * hs);
  vec2 w = uWind;
  vec2 n = vec2(-w.y, w.x);
  float t = uTime;
  float k1 = dot(p.xz, w) * ${f(SWAY.kAlong[0])} + p.y * ${f(SWAY.kAlong[1])};
  float k2 = dot(p.xz, n) * ${f(SWAY.kAcross[0])} + p.y * ${f(SWAY.kAcross[1])} + 1.7;
  float along = 0.62 * sin(0.82 * t - k1) + 0.38 * sin(1.61 * t - 1.9 * k1 + 0.9);
  float across = 0.8 * sin(1.07 * t - k2) + 0.2 * sin(2.31 * t - 1.4 * k2);
  float lift = sin(1.31 * t - 1.3 * k1 + 2.0);
  float shiver = sin(3.7 * t + p.x * 0.37 + p.y * 0.53 + p.z * 0.29);
  vec3 d = vec3(w.x, 0.0, w.y) * (${f(SWAY.along)} * along * A * uAmp)
         + vec3(n.x, 0.0, n.y) * (${f(SWAY.across)} * across * A * uAmp)
         + vec3(0.0, ${f(SWAY.lift)} * lift * A * uAmp, 0.0);
  float sh = ${f(SWAY.shiver)} * shiver * flex * flex * uAmp;
  d += vec3(sh, sh * 0.5, sh * 0.7);
  float env = 0.0;
  if (uGust.y > 0.0) {
    vec2 g = uGust.zw;
    float u = (uGust.x - dot(p.xz, g)) / ${f(SWAY.gustWidth * TREE.crownR)};
    env = smoothstep(-1.3, 0.0, u) * exp(-max(u, 0.0) * 0.75);
    float rip = sin(u * ${f(SWAY.gustFreq)}) * exp(-max(u, 0.0) * 0.9) * smoothstep(0.0, 0.6, u);
    float push = (env * ${f(SWAY.gustPush)} + rip * ${f(SWAY.gustRipple)}) * A * uGust.y;
    d += vec3(g.x * push, (-env * ${f(SWAY.gustDroop)} + rip) * A * uGust.y, g.y * push);
  }
  if (leaf.x > 0.0) {
    float fl = ${f(SWAY.flutter)} * leaf.x * (uFlutter + env * ${f(SWAY.flutterGust)} * uGust.y) * uAmp;
    d += vec3(sin(7.1 * t + leaf.y), 0.5 * sin(9.3 * t + 1.7 * leaf.y), cos(6.3 * t + 2.3 * leaf.y)) * fl;
  }
  return d;
}
`;

/**
 * Every hairline: bark, roots, ground rings, leaves, links, the hovered note's links. aNorm (the bark's outward
 * direction, zero elsewhere) lets the silhouette run brighter than the faces: lines turned edge-on gain up to
 * 1 / uRim over the ones facing the eye.
 */
export const treeLineVertex = /* glsl */ `
attribute float aAlpha;
attribute float aFlex;
attribute vec2 aLeaf;     // lever and phase of a leaf's flutter, 0 elsewhere
attribute vec3 aNorm;
uniform float uFade;
uniform float uRim;
${SWAY_GLSL}
varying float vAlpha;
void main() {
  vec3 p = position + swayOf(position, aFlex, aLeaf);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float rim = 1.0;
  if (dot(aNorm, aNorm) > 0.1) {
    vec3 nW = normalize(mat3(modelMatrix) * aNorm);
    float face = abs(dot(nW, normalize(cameraPosition - wp.xyz)));
    rim = mix(uRim, 1.0, pow(1.0 - face, 1.4));
  }
  vAlpha = aAlpha * uFade * rim;
}
`;

export const treeLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only limbs that hide what is behind them. They sway with the lines drawn on them. */
export const treeSolidVertex = /* glsl */ `
attribute float aFlex;
${SWAY_GLSL}
void main() {
  vec3 p = position + swayOf(position, aFlex, vec2(0.0));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

export const treeDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/** Notes: small white dots on the twig tips, sized by links; hubs get a fine ring. They ride the sway. */
export const treeNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute float aFlex;
uniform float uDpr;
uniform float uHoverRegion;
uniform float uHoverMix;
uniform float uSearch;
uniform float uDensity;    // 1 for small vaults, smaller for dense ones
${SWAY_GLSL}
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vHub;

void main() {
  vec3 p = position + swayOf(position, aFlex, vec2(0.0));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  float core = mix(2.4, 5.0, clamp((aSize - 1.15) / 0.8, 0.0, 1.0)) * uDensity * uDpr;
  core = max(core, 1.6 * uDpr);
  float inside = abs(aRegion - uHoverRegion) < 0.5 ? 1.0 : 0.0;
  float region = mix(1.0, inside > 0.5 ? 1.25 : 0.42, uHoverMix);
  core *= 1.0 + 0.15 * inside * uHoverMix;
  vMatch = uSearch > 0.5 && aPath > 1.5 ? 1.0 : 0.0;
  if (vMatch > 0.5) core = max(core * 1.25, 5.5 * uDpr);
  float search = uSearch > 0.5 && aPath < 0.5 ? 0.4 : 1.0;
  vRadius = core * 0.5;
  vHub = aHub;
  vSprite = core + (aHub > 0.5 ? 9.0 : 4.0) * uDpr;
  if (aFlags.x == 1.0 || aFlags.y > 0.5 || vMatch > 0.5) vSprite = max(vSprite, 26.0 * uDpr);
  gl_PointSize = vSprite;
  vFlags = aFlags;
  vBright = aBright * region * search * aFocus;
}
`;

export const treeNoteFragment = /* glsl */ `
uniform float uDpr;
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vHub;

float ringCoverage(float len, float radius, float width) {
  return clamp(width * 0.5 - abs(len - radius) + 0.5, 0.0, 1.0);
}

void main() {
  float len = length((gl_PointCoord - 0.5) * vSprite);
  int state = int(vFlags.x + 0.5);

  if (state == 4) {
    float a = clamp(vRadius * 0.8 - len + 0.5, 0.0, 1.0) * 0.3;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(0.6) * a, a);
    return;
  }

  bool lit = vMatch > 0.5 || vFlags.y > 0.5;
  float fade = state == 3 ? 0.36 : 1.0;
  float bright = state == 1 || lit ? 1.0 : vBright * fade * (state == 2 ? 1.2 : 1.0);
  float r = vRadius * (state == 1 ? 1.2 : 1.0);

  float disc = clamp(r - len + 0.5, 0.0, 1.0);
  float alpha = disc * min(1.0, bright);

  float ring = 0.0;
  if (vHub > 0.5) ring = ringCoverage(len, r + 2.6 * uDpr, 0.9 * uDpr) * 0.55 * min(1.0, bright);
  if (state == 1) ring = max(ring, ringCoverage(len, max(vRadius * 2.2, 7.5 * uDpr), 1.0 * uDpr) * 0.9);
  if (lit) {
    float s = ringCoverage(len, max(vRadius * 2.8, 10.0 * uDpr), (vFlags.y > 0.5 ? 1.3 : 1.0) * uDpr)
      * (vFlags.y > 0.5 ? 1.0 : 0.7);
    ring = max(ring, s);
  }
  float a = alpha * (1.0 - ring) + ring;
  // A black margin round the dot knocks out the lines under it, so it reads crisp above every line.
  float margin = clamp(r + 1.5 * uDpr - len + 0.5, 0.0, 1.0) * min(1.0, bright * 1.6);
  float cover = max(a, margin * (1.0 - ring));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;
