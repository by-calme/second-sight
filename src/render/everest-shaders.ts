// GLSL for the Summit design. White light on black: every colour is white times an alpha, or a grey level.
// The terrain's lines are lifted a hair above a black, depth-only solid (the ground, the cut face and the base), so
// what lies behind a ridge is removed by the depth test; lines on ground that turns edge-on to the eye fade a little,
// where they would crowd together. The glacier's and the snow's flow lines carry a travelling shimmer, and the summit
// plume is bent and pulsed in its vertex shader from a clock, so the live effect costs no CPU per vertex.

/**
 * The engraving's hairlines. Defines: FACING (a per-vertex ground normal: fade where the ground turns edge-on) and
 * FLOW (a per-vertex arc length, speed and phase: a slow shimmer travels down the line).
 */
export const everestLineVertex = /* glsl */ `
attribute float aAlpha;
#ifdef FACING
attribute vec3 aNormal;
uniform vec2 uFace;
#endif
#ifdef FLOW
attribute vec3 aFlow;
uniform float uT;
#endif
uniform float uFade;
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float a = aAlpha * uFade;
#ifdef FACING
  vec3 nW = normalize(mat3(modelMatrix) * aNormal);
  a *= smoothstep(uFace.x, uFace.y, dot(nW, normalize(cameraPosition - wp.xyz)));
#endif
#ifdef FLOW
  a *= 0.62 + 0.38 * sin(aFlow.x * 0.32 - uT * aFlow.y * 1.6 + aFlow.z);
#endif
  vAlpha = a;
}
`;

export const everestLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only solid that hides what is behind it. */
export const everestSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const everestDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * The summit plume: hairlines streaming east. Each strand sways (uAmp) and its brightness runs in bands along it,
 * both on the clock uT; the strand fades in at the summit and out toward its tip.
 */
export const everestPlumeVertex = /* glsl */ `
attribute float aAlpha;
attribute float aAlong;
attribute float aPhase;
uniform float uT;
uniform float uAmp;
uniform float uFade;
varying float vAlpha;
void main() {
  float s = aAlong;
  vec3 p = position;
  p.y += uAmp * s * sin(6.5 * s - 0.9 * uT + aPhase);
  p.z += uAmp * 0.6 * s * cos(5.0 * s - 0.7 * uT + aPhase * 1.3);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float pulse = 0.55 + 0.45 * sin(16.0 * s - 2.1 * uT + aPhase * 2.0);
  vAlpha = aAlpha * smoothstep(0.0, 0.05, s) * (1.0 - smoothstep(0.55, 1.0, s)) * pulse * uFade;
}
`;

/** Notes: small white dots on the ground, sized by links; hubs get a fine ring. They fade as the ground turns away. */
export const everestNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the ground's up-pointing normal under the note (the block's frame)
uniform float uDpr;
uniform float uHoverRegion;
uniform float uHoverMix;
uniform float uSearch;
uniform float uDensity;    // 1 for small vaults, smaller for dense ones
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
  vBright = aBright * region * search * aFocus * vFace;
  if (vFace < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const everestNoteFragment = /* glsl */ `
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
