// GLSL for the Medusa design. White light on black: every colour is white times an alpha, or a grey level.
// Everything that moves is placed in the vertex shader from two uniforms: the clock uT (seconds of motion) and the
// hover value uHv. The functions below are the GLSL twins of bellPoint and hangPoint in jellyfish.ts (the constants
// are written into the source from there), so a note drawn here sits where pick() and project() say it does.
// Lines are drawn at their own alpha, additively; the oral arms also have a black, depth-only ribbon that hides what
// is behind them; the bell itself is clear glass (its far side shows faintly through).
// @ts-ignore TS5097
import { JF, SNOW_BOX, SNOW_CENTRE } from "./jellyfish.ts";

const f = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v));

const COMMON = /* glsl */ `
uniform float uT;
uniform float uHv;
const float TAU = 6.28318530718;
const float J_R = ${f(JF.R)};
const float J_H = ${f(JF.H)};
const float PERIOD = ${f(JF.PERIOD)};
const float CONTRACT = ${f(JF.CONTRACT)};
const float RELAX = ${f(JF.RELAX)};
const float RAD = ${f(JF.RAD)};
const float LIFT = ${f(JF.LIFT)};
const float BELL_LAG = ${f(JF.BELL_LAG)};
const float RISE = ${f(JF.RISE)};
const float UP = ${f(JF.UP)};
const float RIPPLE = ${f(JF.RIPPLE)};
const float AMP_HV = ${f(JF.AMP_HV)};
const float SPREAD_HV = ${f(JF.SPREAD_HV)};
const float RIP_HV = ${f(JF.RIP_HV)};
const float SWAY_X = ${f(JF.SWAY_X)};
const float SWAY_Z = ${f(JF.SWAY_Z)};

// 0 relaxed .. 1 contracted: quick eased contraction, slow eased relaxation.
float jfPulse(float T) {
  float ph = mod(T, PERIOD);
  if (ph < CONTRACT) {
    float x = ph / CONTRACT;
    return x * x * (3.0 - 2.0 * x);
  }
  float y = (ph - CONTRACT) / RELAX;
  return 1.0 - y * y * (3.0 - 2.0 * y);
}
float jfThrust(float T) {
  float ph = mod(T, PERIOD);
  if (ph < UP) {
    float x = ph / UP;
    return x * x * (3.0 - 2.0 * x);
  }
  float y = (ph - UP) / (PERIOD - UP);
  return 1.0 - y * y * (3.0 - 2.0 * y);
}
float jfElev(float T) {
  return RISE * (jfThrust(T) - 0.4) + 14.0 * sin(TAU * T / 17.3) + 7.0 * sin(TAU * T / 7.9 + 1.3);
}
vec3 jfBellN(float t, float phi) {
  float th = t * 1.57079632679;
  float s = sin(th);
  return normalize(vec3(s * cos(phi) / J_R, cos(th) / J_H, s * sin(phi) / J_R));
}
// A point of the bell: t 0 apex .. 1 rim, phi about the axis, inset along the outward normal.
vec3 jfBell(float t, float phi, float inset) {
  vec3 n = jfBellN(t, phi);
  float th = t * 1.57079632679;
  float s = sin(th);
  float c = cos(th);
  float k = jfPulse(uT - BELL_LAG * (1.0 - t)) * (1.0 + AMP_HV * uHv);
  float w = smoothstep(0.08, 1.0, t);
  float sr = 1.0 - RAD * k * w;
  return vec3(
    (J_R * s * cos(phi) + n.x * inset) * sr,
    (J_H * c + n.y * inset) * (1.0 + LIFT * k) + jfElev(uT),
    (J_R * s * sin(phi) + n.z * inset) * sr
  );
}
// A point of anything that hangs: rest shape q, B = (lag, rip, sway, phase), C = (dx, dz, gather, grow).
vec3 jfHang(vec3 q, vec4 B, vec4 C) {
  float tl = uT - B.x;
  float k = jfPulse(tl) * (1.0 + AMP_HV * uHv);
  float sr = (1.0 - RAD * k * C.z) * (1.0 + SPREAD_HV * uHv * C.w);
  float wave = sin(TAU * tl / RIPPLE + B.w) * B.y * (0.5 + 0.5 * k) * (1.0 + RIP_HV * uHv);
  float tc = uT - B.x * 1.3;
  float sx = B.z * sin(TAU * tc / SWAY_X + B.w * 1.7);
  float sz = B.z * 0.7 * sin(TAU * tc / SWAY_Z + B.w * 2.3 + 1.0);
  return vec3(q.x * sr + wave * C.x + sx, q.y + max(q.y, 0.0) * LIFT * k + jfElev(tl), q.z * sr + wave * C.y + sz);
}
vec3 jfPos(vec4 A, vec4 B, vec4 C) {
  if (A.x < 0.5) return jfBell(A.y, A.z, A.w);
  return jfHang(A.yzw, B, C);
}
`;

/**
 * Every hairline of the animal: the bell's canals, rings, rim and gonad loops, the arms' strands and frill, the
 * tentacles and the fringe. A = (kind, ...), B, C as in jellyfish.ts; aStyle = (fade mode, coordinate).
 */
export const jellyLineVertex = /* glsl */ `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
attribute float aAlpha;
attribute vec2 aStyle;
uniform float uFade;
uniform float uGain;
uniform float uDist;   // the camera's distance from the middle of the animal
${COMMON}
varying float vAlpha;
void main() {
  vec3 p = jfPos(aA, aB, aC);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float a = aAlpha * uGain;
  if (aA.x < 0.5) {
    vec3 view = normalize(cameraPosition - wp.xyz);
    if (aStyle.x < 1.5) {
      // The outside of the bell: clear glass. The side facing away is faint; at the silhouette it is brightest.
      float f = dot(normalize(mat3(modelMatrix) * jfBellN(aA.y, aA.z)), view);
      float front = smoothstep(-0.28, 0.22, f);
      float edge = 1.0 - abs(f);
      a *= mix(0.36, 1.0, front) * (1.0 + 0.9 * edge * edge * edge);
      a *= 1.0 + 0.12 * uHv;
    } else {
      // Inside: the half behind the middle is fainter.
      float dz = (length(cameraPosition - wp.xyz) - uDist) / 100.0;
      a *= mix(1.0, 0.42, smoothstep(-0.25, 0.8, dz)) * (1.0 + 0.3 * uHv);
    }
    a *= 0.86 + 0.14 * sin(aStyle.y * 17.0 - uT * 3.2);
  } else {
    // Hanging parts: the contraction wave runs down them as a brightening.
    float k = jfPulse(uT - aB.x);
    a *= (0.8 + 0.5 * k) * (1.0 + 0.3 * uHv);
  }
  vAlpha = min(a, 1.0) * uFade;
}
`;

export const jellyLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The oral arms' depth-only ribbons. */
export const jellySolidVertex = /* glsl */ `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
${COMMON}
void main() {
  vec4 wp = modelMatrix * vec4(jfPos(aA, aB, aC), 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const jellyDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * Links: each vertex names its two notes (aLink = a, b, fraction along); the shader reads both from the notes
 * texture (three vec4s a note, 256 notes a row), places them and arches the line outward, so the link rides the
 * animal. aS runs along a search path (-1 = not a path): a travelling brightening is drawn as light on the line.
 */
export const jellyLinkVertex = /* glsl */ `
attribute vec3 aLink;
attribute float aAlpha;
attribute float aS;
uniform sampler2D uNotes;
uniform float uFade;
uniform float uDist;
uniform float uTravel;
uniform float uPulse;
${COMMON}
varying float vAlpha;
vec3 jfNoteAt(float idx) {
  int i = int(idx + 0.5);
  int row = i / 256;
  int col = (i - row * 256) * 3;
  vec4 A = texelFetch(uNotes, ivec2(col, row), 0);
  vec4 B = texelFetch(uNotes, ivec2(col + 1, row), 0);
  vec4 C = texelFetch(uNotes, ivec2(col + 2, row), 0);
  return jfPos(A, B, C);
}
void main() {
  vec3 pa = jfNoteAt(aLink.x);
  vec3 pb = jfNoteAt(aLink.y);
  vec3 mid = 0.5 * (pa + pb);
  vec3 out3 = vec3(mid.x, 0.0, mid.z);
  float l = length(out3);
  out3 = l > 0.001 ? out3 / l : vec3(0.0, 1.0, 0.0);
  vec3 p = mix(pa, pb, aLink.z) + out3 * ${f(0.08)} * length(pb - pa) * sin(3.14159265 * aLink.z);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float dz = (length(cameraPosition - wp.xyz) - uDist) / 100.0;
  float a = aAlpha * mix(1.0, 0.45, smoothstep(-0.3, 0.9, dz));
  if (aS >= 0.0) a = aAlpha * (0.55 + 1.7 * uPulse * exp(-fract(uTravel - aS) * 9.0));
  vAlpha = min(a, 1.0) * uFade;
}
`;

/** Marine snow: tiny points drifting in the water, wrapped into a box round the animal. */
export const jellySnowVertex = /* glsl */ `
attribute vec3 aVel;
attribute float aSize;
attribute float aAlpha;
uniform float uSnow;
uniform float uDpr;
uniform vec3 uBox;
uniform vec3 uCentre;
varying float vAlpha;
void main() {
  vec3 p = position + aVel * uSnow;
  p = mod(p + 0.5 * uBox, uBox) - 0.5 * uBox + uCentre;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float d = -mv.z;
  gl_PointSize = max(1.0, aSize * uDpr * clamp(900.0 / d, 0.5, 1.7));
  vAlpha = aAlpha * smoothstep(2600.0, 900.0, d) * smoothstep(60.0, 260.0, d);
}
`;

export const jellySnowFragment = /* glsl */ `
varying float vAlpha;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = vAlpha * clamp(1.6 - 1.6 * r, 0.0, 1.0);
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

export const SNOW_UNIFORMS = { box: SNOW_BOX, centre: SNOW_CENTRE };

/** Notes: small white dots on the animal, sized by links; hubs get a fine ring. They fade as the ground turns away. */
export const jellyNoteVertex = /* glsl */ `
attribute vec4 aA;
attribute vec4 aB;
attribute vec4 aC;
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec4 aNormal;    // the direction its ground faces (the animal's frame); w = 1 for notes on parts that show from any side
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
  vec3 p = jfPos(aA, aB, aC);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float facing = dot(normalize(mat3(modelMatrix) * aNormal.xyz), normalize(cameraPosition - wp.xyz));
  float lo = aNormal.w > 0.5 ? -0.42 : 0.02;
  vFace = smoothstep(lo, lo + 0.2, facing);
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

export const jellyNoteFragment = /* glsl */ `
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
