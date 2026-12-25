// GLSL for the Selene design. White light on black: every colour is white times an alpha, or a grey level.
// The surface's lines are lifted a hair above a black, depth-only ball, so the far side is removed by the depth
// test. The day and the night are one multiplier on every line, computed from the surface normal and the sun
// (a uniform that changes only when the phase does): full on the lit side, about 12% (earthshine) on the night
// side, with a soft ramp across the terminator. Hover is one uniform, mixed per vertex between two baked alphas.

const COMMON = /* glsl */ `
uniform vec3 uSun;       // the sun's direction in the world
const float NIGHT = 0.12;
float dayAt(vec3 nW) {
  return smoothstep(-0.05, 0.16, dot(nW, uSun));
}
float lightAt(vec3 nW) {
  return mix(NIGHT, 1.0, dayAt(nW));
}
// 1 on the face the camera sees, falling linearly to floorK at the horizon. Linear, because a line's crowding
// on screen grows as the ground turns edge-on: alpha that follows the facing keeps the brightness even.
float limbEdge(vec3 nW, vec3 wp, float floorK, float at, float width) {
  float f = dot(nW, normalize(cameraPosition - wp));
  return mix(floorK, 1.0, clamp((f - at) / width, 0.0, 1.0));
}
`;

/** Surface lines: contours, flow lines, outlines, crater rims, rays. aA: the alpha at rest and with the pointer over the Moon. */
export const moonLineVertex = /* glsl */ `
attribute vec2 aA;
uniform float uHover;
uniform float uFade;
uniform float uLimb;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * normalize(position));
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = mix(aA.x, aA.y, uHover) * uFade * lightAt(nW) * limbEdge(nW, wp.xyz, uLimb, uLimbAt.x, uLimbAt.y);
}
`;

export const moonLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The note links: plain alpha per vertex, dimmed at the horizon, lit like the surface. */
export const moonLinkVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * normalize(position));
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * uFade * mix(0.55, 1.0, dayAt(nW)) * limbEdge(nW, wp.xyz, 0.0, 0.04, 0.24);
}
`;

/** The terminator's hairlines: world space, no day/night multiplier (they are the line between the two). */
export const moonTerminatorVertex = /* glsl */ `
attribute vec2 aA;
uniform float uFade;
uniform float uHover;
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = mix(aA.x, aA.y, uHover) * uFade * limbEdge(nW, wp.xyz, 0.0, 0.0, 0.3);
}
`;

/** The limb: the brightest hairline of all, the lit edge at full, the dark edge still faintly there. */
export const moonLimbVertex = /* glsl */ `
attribute vec2 aA;
uniform float uHover;
${COMMON}
varying float vAlpha;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec3 nW = normalize(position);
  vAlpha = mix(aA.x, aA.y, uHover) * mix(0.3, 1.0, dayAt(nW));
}
`;

/** The black, depth-only ball that hides what is behind it. */
export const moonSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const moonDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/** Notes: small white dots on the surface, sized by links; hubs get a fine ring. They fade as the ground turns away, and dim a little in the dark. */
export const moonNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the surface normal under the note (the Moon's frame)
uniform float uDpr;
uniform float uHoverRegion;
uniform float uHoverMix;
uniform float uSearch;
uniform float uDensity;    // 1 for small vaults, smaller for dense ones
${COMMON}
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vHub;
varying float vFace;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float facing = dot(normalize(normalMatrix * aNormal), normalize(-mv.xyz));
  vFace = smoothstep(0.02, 0.22, facing);
  // Notes stay findable on the night side: they only dim to about three quarters.
  float day = dayAt(normalize(mat3(modelMatrix) * aNormal));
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
  vBright = aBright * region * search * aFocus * vFace * mix(0.74, 1.0, day);
  if (vFace < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const moonNoteFragment = /* glsl */ `
uniform float uDpr;
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vHub;
varying float vFace;

float ringCoverage(float len, float radius, float width) {
  return clamp(width * 0.5 - abs(len - radius) + 0.5, 0.0, 1.0);
}

void main() {
  float len = length((gl_PointCoord - 0.5) * vSprite);
  int state = int(vFlags.x + 0.5);

  if (state == 4) {
    float a = clamp(vRadius * 0.8 - len + 0.5, 0.0, 1.0) * 0.3 * vFace;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(0.6) * a, a);
    return;
  }

  bool lit = vMatch > 0.5 || vFlags.y > 0.5;
  float fade = state == 3 ? 0.36 : 1.0;
  float bright = state == 1 || lit ? max(vBright, vFace) : vBright * fade * (state == 2 ? 1.2 : 1.0);
  float r = vRadius * (state == 1 ? 1.2 : 1.0);

  float disc = clamp(r - len + 0.5, 0.0, 1.0);
  float alpha = disc * min(1.0, bright);

  float ring = 0.0;
  if (vHub > 0.5) ring = ringCoverage(len, r + 2.6 * uDpr, 0.9 * uDpr) * 0.55 * min(1.0, bright);
  if (state == 1) ring = max(ring, ringCoverage(len, max(vRadius * 2.2, 7.5 * uDpr), 1.0 * uDpr) * 0.9 * vFace);
  if (lit) {
    float s = ringCoverage(len, max(vRadius * 2.8, 10.0 * uDpr), (vFlags.y > 0.5 ? 1.3 : 1.0) * uDpr)
      * (vFlags.y > 0.5 ? 1.0 : 0.7) * vFace;
    ring = max(ring, s);
  }
  float a = alpha * (1.0 - ring) + ring;
  // A black margin round the dot knocks out the lines under it, so it reads crisp.
  float margin = clamp(r + 1.5 * uDpr - len + 0.5, 0.0, 1.0) * min(1.0, bright * 1.6);
  float cover = max(a, margin * (1.0 - ring));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;
