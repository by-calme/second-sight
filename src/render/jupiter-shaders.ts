// GLSL for the Jove design. White light on black: every colour is white times an alpha, or a grey level.
// The globe's lines are lifted a hair above a black, depth-only spheroid, so the far side is removed by the
// depth test, and lines fade a little toward the limb, where they would crowd together. The belts' and
// zones' streamlines (and the spirals of the Great Red Spot) are positioned in the vertex shader from a
// handful of uniforms, so the flow costs no CPU per vertex.

const COMMON = /* glsl */ `
const float JA = 100.0;  // equatorial radius
const float JB = 93.5;   // polar radius
// The point of the spheroid whose outward normal is n.
vec3 surfaceAt(vec3 n) {
  float k = 1.0 / sqrt(JA * JA * (n.x * n.x + n.z * n.z) + JB * JB * n.y * n.y);
  return vec3(JA * JA * n.x, JB * JB * n.y, JA * JA * n.z) * k;
}
vec3 ellNormal(vec3 p) {
  return normalize(vec3(p.x / (JA * JA), p.y / (JB * JB), p.z / (JA * JA)));
}
// 1 on the face the camera sees, easing to floorK at the horizon (the true horizon of a spheroid: facing = 0).
float limbEdge(vec3 nW, vec3 wp, float floorK, float at, float width) {
  float f = dot(nW, normalize(cameraPosition - wp));
  return mix(floorK, 1.0, smoothstep(at, at + width, f));
}
`;

/** Fixed hairlines: the faint graticule and the note links. uLimb: how much remains at the horizon. */
export const jupiterLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uLimb;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * ellNormal(position));
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * uFade * limbEdge(nW, wp.xyz, uLimb, uLimbAt.x, uLimbAt.y);
}
`;

export const jupiterLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only spheroid that hides what is behind it. */
export const jupiterSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const jupiterDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * The belts and zones. Each vertex is a longitude on a parallel (already bent round the spot and the ovals)
 * plus two waves that travel eastward at the line's own pace: uPh holds one phase per line, four to a vec4.
 * Neighbouring bands drift opposite ways, so where they meet the lines shear into eddies. The brightness
 * rides the big wave, so crests glint as they go.
 */
export const jupiterBandVertex = /* glsl */ `
attribute float aLon;
attribute float aLat;
attribute float aAmp;
attribute vec4 aWave;      // m1, m2, p1, p2
attribute float aLine;
attribute float aAlpha;
uniform vec4 uPh[64];
uniform float uFade;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
void main() {
  int j = int(aLine + 0.5);
  int q = j / 4;
  float ph = uPh[q][j - q * 4];
  float s1 = sin(aWave.x * (aLon - ph) + aWave.z);
  float s2 = sin(aWave.y * (aLon - 2.0 * ph) + aWave.w);
  float lat = aLat + aAmp * (s1 + 0.45 * s2);
  float cl = cos(lat);
  vec3 n = vec3(cl * sin(aLon), sin(lat), cl * cos(aLon));
  vec3 p = surfaceAt(n) + n * 0.45;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * n);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * (0.8 + 0.2 * s1) * uFade * limbEdge(nW, wp.xyz, 0.0, 0.0, 0.5);
}
`;

/**
 * The spot and the ovals: spirals laid out in the tangent plane of their centre, turned about it by
 * uSpin (counter-clockwise seen from outside) times each vortex's own rate, then put back on the spheroid.
 */
export const jupiterSpiralVertex = /* glsl */ `
attribute vec3 aCentre;
attribute vec3 aEast;
attribute vec2 aRad;      // half axes in world units at this vertex
attribute vec2 aAng;      // start angle, spin multiplier
attribute float aAlpha;
uniform float uSpin;
uniform float uFade;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
void main() {
  vec3 c = normalize(aCentre);
  vec3 e = normalize(aEast);
  vec3 no = cross(c, e);
  float th = aAng.x + uSpin * aAng.y;
  vec3 q = surfaceAt(c) + e * (aRad.x * cos(th)) + no * (aRad.y * sin(th));
  vec3 n = ellNormal(q);
  vec3 p = surfaceAt(n) + n * 0.65;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * n);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vAlpha = aAlpha * uFade * limbEdge(nW, wp.xyz, 0.0, uLimbAt.x, uLimbAt.y);
}
`;

/** The Galilean moons' orbits: faint ellipses; they fade where they cross in front of the planet's disc. */
export const jupiterOrbitVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const jupiterOrbitFragment = /* glsl */ `
uniform vec3 uDisc;     // the planet's disc on screen: centre x, y and radius, in drawing-buffer px
uniform float uAlpha;
void main() {
  float d = length(gl_FragCoord.xy - uDisc.xy) / max(uDisc.z, 1.0);
  float a = uAlpha * mix(0.2, 1.0, smoothstep(0.97, 1.04, d));
  if (a < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

/** The moons: small hairline circles, with a black margin inside so no line shows through them. */
export const jupiterMoonVertex = /* glsl */ `
attribute float aSize;
uniform float uDpr;
uniform float uFade;
varying float vRadius;
varying float vSprite;
varying float vFade;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vRadius = aSize * 0.5 * uDpr;
  vSprite = aSize * uDpr + 6.0 * uDpr;
  gl_PointSize = vSprite;
  vFade = uFade;
}
`;

export const jupiterMoonFragment = /* glsl */ `
uniform float uDpr;
varying float vRadius;
varying float vSprite;
varying float vFade;
void main() {
  float len = length((gl_PointCoord - 0.5) * vSprite);
  float ring = clamp(0.5 * uDpr - abs(len - vRadius) + 0.5, 0.0, 1.0) * 0.85;
  float dot = clamp(0.7 * uDpr - len + 0.5, 0.0, 1.0) * 0.8;
  float a = max(ring, dot) * vFade;
  float cover = max(a, clamp(vRadius + 1.0 * uDpr - len + 0.5, 0.0, 1.0));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;

/** Notes: small white dots on the surface, sized by links; hubs get a fine ring. They fade as the ground turns away. */
export const jupiterNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the surface normal under the note (the globe's frame)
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

export const jupiterNoteFragment = /* glsl */ `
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
