// GLSL for the Vesta design. White light on black: every colour is white times an alpha, or a grey level.
// The asteroid's lines sit a hair above a black, depth-only solid of the same shape, so the far side and
// every crater wall that faces away is removed by the depth test. The tumble is just the body's matrix; the
// shading is done here from a few uniforms: the terminator side is dimmer, the silhouette (and the
// crowded grazing lines) brightest, and a hovered body lights its engraving.
// The solid, the plain line fragment and the notes are the same as the Jove design's (white on black).
// @ts-ignore TS5097
export { jupiterDepthFragment as asteroidDepthFragment, jupiterLineFragment as asteroidLineFragment, jupiterNoteFragment as asteroidNoteFragment, jupiterNoteVertex as asteroidNoteVertex, jupiterSolidVertex as asteroidSolidVertex } from "./jupiter-shaders.ts";

const COMMON = /* glsl */ `
const float AA = 10000.0;  // AST_A squared
const float BB = 3600.0;   // AST_B squared
const float CC = 2500.0;   // AST_C squared
// The smooth outward normal of the base ellipsoid under a body-frame point (the craters and lumps are too small to matter for shading).
vec3 smoothN(vec3 p) {
  return normalize(vec3(p.x / AA, p.y / BB, p.z / CC));
}
uniform vec3 uLight;     // the sun, in world space
uniform float uHover;    // 0..1, the pointer over the body
`;

/** The engraving: contour slices, crater rims and terraces, boulder outlines, grooves, and the links. uGain: how much the hover adds. */
export const asteroidLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uGain;
uniform float uTerm;     // how much dimmer the night side is
uniform float uLimb;     // how much brighter the grazing lines are
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * smoothN(position));
  gl_Position = projectionMatrix * viewMatrix * wp;
  float f = dot(nW, normalize(cameraPosition - wp.xyz));
  float lit = dot(nW, uLight);
  float day = mix(1.0 - uTerm, 1.0, smoothstep(-0.3, 0.45, lit));
  float graze = 1.0 + uLimb * (1.0 - smoothstep(0.0, 0.34, f));
  vAlpha = aAlpha * uFade * (1.0 + uGain * uHover) * day * graze;
}
`;

/**
 * The silhouette: every edge of the solid's mesh carries the normals of the two faces that meet there; it is
 * drawn only where one face looks toward the eye and the other away, so it follows the outline (and the
 * crater rims seen edge-on), and is hidden wherever the body itself hides it.
 */
export const asteroidSilhouetteVertex = /* glsl */ `
attribute vec3 aNa;
attribute vec3 aNb;
uniform float uFade;
uniform float uBase;
${COMMON}
varying float vAlpha;
void main() {
  vec3 lifted = position + normalize(aNa + aNb + vec3(1e-4)) * 0.2;
  vec4 wp = modelMatrix * vec4(lifted, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vec3 v = cameraPosition - wp.xyz;
  mat3 m = mat3(modelMatrix);
  float fa = dot(m * aNa, v);
  float fb = dot(m * aNb, v);
  float edge = fa * fb < 0.0 ? 1.0 : 0.0;
  float lit = dot(normalize(m * smoothN(position)), uLight);
  float day = mix(0.62, 1.0, smoothstep(-0.3, 0.45, lit));
  vAlpha = edge * uBase * uFade * day * (1.0 + 0.25 * uHover);
}
`;

/** The star field: a few faint, still points on a far sphere. */
export const asteroidStarVertex = /* glsl */ `
attribute float aBright;
uniform float uDpr;
varying float vBright;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = 2.4 * uDpr;
  vBright = aBright;
}
`;

export const asteroidStarFragment = /* glsl */ `
varying float vBright;
void main() {
  float len = length(gl_PointCoord - 0.5) * 2.0;
  float a = clamp(1.0 - len, 0.0, 1.0) * vBright;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;
