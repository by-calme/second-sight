// GLSL for the Brain design. White light on black: every colour here is a grey level.
// Shared by the cortex cloud, notes and links: the far side of the brain is dimmer than the near
// side, so a see-through drawing still reads as a solid.

/** How many occluder ellipsoids the shaders test (see BrainField.occluders). */
export const OCCLUDERS = 10;

/**
 * Is the line from p to the eye blocked by one of the occluder ellipsoids? All in the drawn
 * object's own space: centres, 1/radii, and (cos, sin) of each one's pitch about X.
 */
const OCCLUDE = /* glsl */ `
#define OCCLUDERS ${OCCLUDERS}
uniform vec3 uEye;
uniform vec3 uOccC[OCCLUDERS];
uniform vec3 uOccR[OCCLUDERS];
uniform vec2 uOccP[OCCLUDERS];
uniform float uOccSlack;  // how far the ray may run inside an occluder, unit-sphere units
float occluded(vec3 p) {
  vec3 dir = uEye - p;
  for (int i = 0; i < OCCLUDERS; i++) {
    vec3 o = p - uOccC[i];
    vec2 cs = uOccP[i];
    o = vec3(o.x, o.y * cs.x + o.z * cs.y, -o.y * cs.y + o.z * cs.x) * uOccR[i];
    vec3 d = vec3(dir.x, dir.y * cs.x + dir.z * cs.y, -dir.y * cs.y + dir.z * cs.x) * uOccR[i];
    float a = dot(d, d);
    float b = dot(o, d);
    float k = dot(o, o) - 1.0;
    float disc = b * b - a * k;
    if (disc > 0.0) {
      float root = sqrt(disc);
      float t0 = max(0.0, (-b - root) / a);
      float t1 = min(1.0, (-b + root) / a);
      if (t1 > t0 && (t1 - t0) * sqrt(a) > uOccSlack) return 1.0;
    }
  }
  return 0.0;
}
`;

/**
 * The cortex: tens of thousands of tiny square dots. Each dot's grey comes from a key light at the
 * upper left of the view, falling on the folded surface's normal; dots turned away from the camera,
 * or behind the brain, fade almost out.
 */
export const brainCortexVertex = /* glsl */ `
attribute vec3 aNormal;   // folded surface
attribute vec3 aBase;     // smooth surface
attribute float aTone;
uniform float uDpr;
uniform float uScale;     // device px per world unit at distance 1
uniform float uDot;       // dot size, world units (the cloud's own)
uniform float uFade;
uniform vec3 uLight;      // view space, unit length
${OCCLUDE}
varying float vGrey;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vec3 n = normalize(normalMatrix * aNormal);
  vec3 b = normalize(normalMatrix * aBase);
  float facing = dot(b, normalize(-mv.xyz));
  // The folded normal gives the grooves their walls; the smooth one the brain its round light.
  float diffuse = max(dot(normalize(n + 0.5 * b), uLight), 0.0);
  float light = 0.15 + 0.65 * diffuse;
  float front = mix(0.05, 1.0, smoothstep(-0.12, 0.3, facing));
  front *= 1.0 - 0.9 * occluded(position);
  vGrey = light * aTone * front * uFade;
  // A world-sized dot, so zooming in spreads the grain the way it would a real surface; never
  // under 1 CSS px or over 2.4.
  gl_PointSize = clamp(uDot * uScale / max(-mv.z, 1e-3), uDpr, 2.4 * uDpr);
}
`;

export const brainCortexFragment = /* glsl */ `
varying float vGrey;
void main() {
  if (vGrey < 0.004) discard;
  gl_FragColor = vec4(vec3(vGrey), 1.0);
}
`;

const DEPTH = /* glsl */ `
uniform float uCenterDist; // camera distance to the middle of the brain
uniform float uRadius;     // radius of the sphere round the brain
float depthFade(float viewZ, float far) {
  float t = clamp((-viewZ - uCenterDist + uRadius) / (2.0 * uRadius), 0.0, 1.0);
  return mix(1.0, far, t);
}
// 1 where the surface faces the camera, falling to 'back' on the far side.
float frontFade(vec3 normal, vec3 viewPos, float back) {
  vec3 n = normalize(mat3(modelViewMatrix) * normal);
  float facing = dot(n, normalize(-viewPos));
  return mix(back, 1.0, smoothstep(-0.2, 0.22, facing));
}
`;

export const brainNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute vec3 aNormal;
uniform float uScale;      // device px per world unit at distance 1
uniform float uDpr;
uniform float uHoverRegion;
uniform float uHoverMix;
uniform float uSearch;
${DEPTH}
${OCCLUDE}
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  // 3 to 6 CSS px by how linked the note is (aSize runs 1.15 to 2.2).
  float core = mix(3.0, 6.0, clamp((aSize - 1.15) / 0.8, 0.0, 1.0)) * uDpr;
  float depth = depthFade(mv.z, 0.8);
  float front = frontFade(aNormal, mv.xyz, 0.16) * (1.0 - 0.82 * occluded(position));
  float inside = abs(aRegion - uHoverRegion) < 0.5 ? 1.0 : 0.0;
  float region = mix(1.0, inside > 0.5 ? 1.25 : 0.42, uHoverMix);
  core *= 1.0 + 0.15 * inside * uHoverMix;
  vMatch = uSearch > 0.5 && aPath > 1.5 ? 1.0 : 0.0;
  if (vMatch > 0.5) core = max(core * 1.25, 6.0 * uDpr);
  float search = uSearch > 0.5 && aPath < 0.5 ? 0.4 : 1.0;
  vRadius = core * 0.5;
  vSprite = core + 4.0 * uDpr;
  if (aFlags.x == 1.0 || aFlags.y > 0.5 || vMatch > 0.5) vSprite = max(vSprite, 26.0 * uDpr);
  gl_PointSize = vSprite;
  vFlags = aFlags;
  vBright = aBright * depth * front * region * search * aFocus;
}
`;

export const brainNoteFragment = /* glsl */ `
uniform float uDpr;
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;

float ringCoverage(float len, float radius, float width) {
  return clamp(width * 0.5 - abs(len - radius) + 0.5, 0.0, 1.0);
}

void main() {
  // Squares: the distance is the larger of the two offsets.
  vec2 off = abs((gl_PointCoord - 0.5) * vSprite);
  float len = max(off.x, off.y);
  int state = int(vFlags.x + 0.5);

  if (state == 4) {
    // Filtered out: a faint grey square.
    float a = clamp(vRadius * 0.8 - len + 0.5, 0.0, 1.0) * 0.3;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(0.6) * a, a);
    return;
  }

  bool lit = vMatch > 0.5 || vFlags.y > 0.5;
  float fade = state == 3 ? 0.36 : 1.0;
  float bright = state == 1 || lit ? max(vBright, 1.0) : vBright * fade * (state == 2 ? 1.2 : 1.0);
  float r = vRadius * (state == 1 ? 1.2 : 1.0);

  // A crisp square with a one-pixel edge, and nothing round it.
  float disc = clamp(r - len + 0.5, 0.0, 1.0);
  float alpha = disc * min(1.0, bright);

  // Hovered: a fine square outline round it. Selected or a match: a wider one.
  float ring = 0.0;
  if (state == 1) ring = ringCoverage(len, max(vRadius * 2.2, 7.5 * uDpr), 1.0 * uDpr) * 0.9;
  if (lit) {
    float s = ringCoverage(len, max(vRadius * 2.8, 10.0 * uDpr), (vFlags.y > 0.5 ? 1.3 : 1.0) * uDpr)
      * (vFlags.y > 0.5 ? 1.0 : 0.7);
    ring = max(ring, s);
  }
  float a = alpha * (1.0 - ring) + ring;
  // A one-pixel black margin round the square knocks the cortex dots out, so the note reads crisp.
  float margin = clamp(r + 1.5 * uDpr - len + 0.5, 0.0, 1.0) * min(1.0, bright * 1.6);
  float cover = max(a, margin * (1.0 - ring));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;

/** Links: white hairlines, alpha per vertex, fading with depth. */
export const brainLinkVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
${DEPTH}
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vAlpha = aAlpha * uFade * depthFade(mv.z, 0.3);
}
`;

export const brainLineFragment = /* glsl */ `
varying float vAlpha;
void main() { gl_FragColor = vec4(vec3(1.0), vAlpha); }
`;
