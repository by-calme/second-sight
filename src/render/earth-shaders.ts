// GLSL for the Terra design. White light on black: every colour is white times an alpha, or a grey level.
// The globe's lines are lifted a hair above a black, depth-only sphere, so the far side is removed by the
// depth test. Everything on the night side is about 40% dimmer (a soft edge at the terminator), and lines
// fade a little toward the limb, where they would crowd together. Positions are on a sphere centred on the
// origin, so a point's world direction is just its normalised world position.

const COMMON = /* glsl */ `
uniform vec3 uSun;       // the sun's direction in the world
uniform float uNight;    // brightness on the night side (0.6)
uniform float uRadius;   // the globe's radius
float dayK(vec3 n, float night) {
  return mix(night, 1.0, smoothstep(-0.10, 0.10, dot(n, uSun)));
}
// 1 on the face the camera sees, easing to "floor" at the horizon.
float limbEdge(vec3 n, float floorK, float at, float width) {
  float f = dot(n, normalize(cameraPosition));
  float h = uRadius / length(cameraPosition);
  return mix(floorK, 1.0, smoothstep(h + at, h + at + width, f));
}
float limbK(vec3 n, float floorK) {
  return limbEdge(n, floorK, -0.02, 0.26);
}
`;

/** Fixed hairlines: graticule, coasts, relief, links. uLimb: how much remains at the horizon. */
export const earthLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uLimb;
uniform vec2 uLimbAt;    // where the fade starts (past the horizon) and how wide it is
uniform float uDay;      // 1: the night side is dimmed; 0: not
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * uFade * dayK(n, mix(1.0, uNight, uDay)) * limbEdge(n, uLimb, uLimbAt.x, uLimbAt.y);
}
`;

export const earthLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only sphere that hides what is behind it. */
export const earthSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const earthDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * Cloud streamlines: faint lines; on Full short brighter dashes run along them, on Calm slower and on half
 * of them, with motion off none. uFlow: world units travelled so far.
 */
export const earthFlowVertex = /* glsl */ `
attribute float aAlpha;
attribute float aAlong;
attribute float aPhase;
uniform float uFade;
${COMMON}
varying float vAlpha;
varying float vAlong;
varying float vPhase;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * uFade * dayK(n, uNight) * limbK(n, 0.0);
  vAlong = aAlong;
  vPhase = aPhase;
}
`;

export const earthFlowFragment = /* glsl */ `
uniform float uFlow;
uniform float uDashes;     // 0 off, 1 calm (half the lines), 2 full
varying float vAlpha;
varying float vAlong;
varying float vPhase;
const float PERIOD = 16.0; // world units between dashes
void main() {
  float on = uDashes > 1.5 ? 1.0 : (uDashes > 0.5 && vPhase < 0.5 ? 1.0 : 0.0);
  on *= clamp(uDashes, 0.0, 1.0);
  float p = fract((vAlong - uFlow) / PERIOD + vPhase);
  float dash = smoothstep(0.0, 0.03, p) * (1.0 - smoothstep(0.08, 0.30, p));
  // Lines rest at about 0.1; a dash lifts them by at most 70%.
  float a = vAlpha * (1.0 + on * dash * 0.7);
  if (a < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

/** The terminator: a soft dashed great circle. Its own motion is the sun's drift, done on the CPU. */
export const earthTerminatorVertex = /* glsl */ `
attribute float aAlong;
${COMMON}
varying float vAlong;
varying float vLimb;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlong = aAlong;
  vLimb = limbK(n, 0.15);
}
`;

export const earthTerminatorFragment = /* glsl */ `
uniform float uFade;
varying float vAlong;
varying float vLimb;
const float PERIOD = 8.0;
void main() {
  float p = fract(vAlong / PERIOD);
  float dash = smoothstep(0.0, 0.18, p) * (1.0 - smoothstep(0.50, 0.70, p));
  float a = 0.5 * dash * vLimb * uFade;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

/** Notes: small white dots on the land, sized by links; hubs get a fine ring. They fade as the ground turns away. */
export const earthNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the radial direction under the note (the globe's frame)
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
  vec3 wn = normalize((modelMatrix * vec4(aNormal, 0.0)).xyz);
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
  vBright = aBright * dayK(wn, 0.82) * region * search * aFocus * vFace;
  if (vFace < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const earthNoteFragment = /* glsl */ `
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

/**
 * The starfield: faint round points far behind the globe, fixed in the world (they never turn with it).
 * Smaller and far dimmer than a note's dot, and depth-tested, so the globe hides the ones behind it.
 */
export const earthStarVertex = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
uniform float uDpr;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uDpr;
  vAlpha = aAlpha;
}
`;

export const earthStarFragment = /* glsl */ `
varying float vAlpha;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float a = vAlpha * (1.0 - smoothstep(0.3, 0.5, r));
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;
