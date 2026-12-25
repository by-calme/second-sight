// GLSL for the Horizon design. White light on black: every colour is white times an alpha, or a grey level.
// The disk's streamlines are real 3-D loops about the spin axis. In the vertex shader the half of each loop
// behind the hole is bent round it (a point-mass lens, the same maths as lensPoint in blackhole.ts) into the
// plane through the hole that faces the camera, so the far side of the disk arches over the top of the shadow,
// and a thin second image runs under the bottom. A black, depth-only sphere hides whatever the shadow covers.

const LENS = /* glsl */ `
const float LENS_K = 26.0;
const float TILT = 0.07;
const float SHADOW = 30.0;
const float RSH = 11.5;
const float UNDER = 0.22;
uniform vec3 uView;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uSgn;
uniform float uSide;
uniform float uSin;
`;

/** Disk streamlines and links: placed (and lensed) in the vertex shader. uUnder = 1 draws the thin image under the shadow. */
export const blackholeDiskVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uUnder;
uniform float uBeam;     // 1 for the disk, less for links
${LENS}
varying float vAlpha;

void main() {
  vec3 P = position;
  float r = max(length(P.xz), 1.0);
  // Doppler beaming from the gas's own motion (counter-clockwise seen from +Y).
  float beta = clamp(1.5 * sqrt(RSH / (2.0 * max(r - RSH, 1.0))), 0.0, 0.62);
  vec3 t = vec3(P.z, 0.0, -P.x) / r;
  float cosLos = dot(t, uView);
  float gamma = 1.0 / sqrt(1.0 - beta * beta);
  float D = 1.0 / (gamma * (1.0 - beta * cosLos));
  float gain = clamp(0.08 + 0.92 * (pow(D, 3.6) / 13.6), 0.05, 1.4);
  gain = mix(1.0, gain, uBeam);

  float sx = dot(P, uRight);
  float sy = dot(P, uUp);
  float z = -dot(P, uView);
  vec3 W = P;
  float w = 1.0;
  if (z > 0.0) {
    float sy2 = sy + z * TILT * uSgn;
    float rho = length(vec2(sx, sy2));
    float K = LENS_K * pow(34.5 / max(r, 34.5), 0.85);
    float b = 0.5 * (rho + sqrt(rho * rho + 4.0 * K * z));
    vec2 dir = rho > 1e-4 ? vec2(sx, sy2) / rho : vec2(0.0, uSgn);
    vec2 q = dir * b;
    if (uUnder > 0.5) {
      float rad = SHADOW * 1.018 + max(b - SHADOW, 0.0) * UNDER;
      q = -dir * rad;
      w = 0.55 * smoothstep(0.35, 0.95, (b - rho) / b);
    }
    W = uRight * q.x + uUp * q.y;
  } else if (uUnder > 0.5) {
    w = 0.0;
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(W, 1.0);
  vAlpha = aAlpha * gain * w * uFade;
  if (w <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const blackholeLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The photon ring and the stars smeared round the hole: laid out in the plane through the hole that faces the camera. */
export const blackholeBillboardVertex = /* glsl */ `
attribute float aAng;
attribute float aRad;
attribute float aAlpha;
attribute float aDop;
uniform float uFade;
${LENS}
varying float vAlpha;
void main() {
  vec3 W = uRight * (aRad * cos(aAng)) + uUp * (aRad * sin(aAng));
  gl_Position = projectionMatrix * viewMatrix * vec4(W, 1.0);
  float app = uSide * cos(aAng);
  float gain = mix(1.0, mix(0.42, 1.0, 0.5 + 0.5 * app), aDop);
  // The near side of the disk crosses in front of the lower photon ring and hides it.
  float x = aRad * cos(aAng);
  float yEdge = -uSgn * uSin * sqrt(max(34.5 * 34.5 - x * x, 0.0));
  float covered = uSgn * (yEdge - aRad * sin(aAng));
  float cover = aDop > 0.5 ? mix(1.0, 0.12, smoothstep(0.0, 1.5, covered)) : 1.0;
  vAlpha = aAlpha * gain * cover * uFade;
}
`;

/** The black, depth-only sphere of the shadow: hides the far side of the disk and the stars behind it. */
export const blackholeSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const blackholeDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/** The far stars: small hard dots. */
export const blackholeStarVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
uniform float uDpr;
uniform float uFade;
varying float vBright;
void main() {
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uDpr;
  vBright = aBright * uFade;
}
`;

export const blackholeStarFragment = /* glsl */ `
varying float vBright;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = clamp(0.5 - d, 0.0, 0.5) * 2.0 * vBright;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

/** Notes: small white dots on their streamlines, sized by links; hubs get a fine ring. */
export const blackholeNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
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

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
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

export const blackholeNoteFragment = /* glsl */ `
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
  float bright = state == 1 || lit ? max(vBright, 1.0) : vBright * fade * (state == 2 ? 1.2 : 1.0);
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
  // A black margin round the dot knocks out the lines under it, so it reads crisp.
  float margin = clamp(r + 1.5 * uDpr - len + 0.5, 0.0, 1.0) * min(1.0, bright * 1.6);
  float cover = max(a, margin * (1.0 - ring));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;
