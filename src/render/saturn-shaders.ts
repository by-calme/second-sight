// GLSL for the Cronus design. White light on black: every colour is white times an alpha, or a grey level.
// The globe's lines are lifted a hair above a black, depth-only spheroid, so the far side is removed by the depth
// test; the B and A rings carry a black, depth-only annulus too, so the near rings hide the globe behind them.
// The rings' hairlines are positioned in the vertex shader from a radius and an angle; the planet's shadow
// cuts them out (a dark wedge), and the rings' shadow dims the globe's streamlines (a thin band).

const COMMON = /* glsl */ `
const float SA = 100.0;  // equatorial radius
const float SB = 90.2;   // polar radius
const float PI = 3.14159265;
// The point of the spheroid whose outward normal is n.
vec3 surfaceAt(vec3 n) {
  float k = 1.0 / sqrt(SA * SA * (n.x * n.x + n.z * n.z) + SB * SB * n.y * n.y);
  return vec3(SA * SA * n.x, SB * SB * n.y, SA * SA * n.z) * k;
}
vec3 ellNormal(vec3 p) {
  return normalize(vec3(p.x / (SA * SA), p.y / (SB * SB), p.z / (SA * SA)));
}
// 1 on the face the camera sees, easing to floorK at the horizon (the true horizon of a spheroid: facing = 0).
float limbEdge(vec3 nW, vec3 wp, float floorK, float at, float width) {
  float f = dot(nW, normalize(cameraPosition - wp));
  return mix(floorK, 1.0, smoothstep(at, at + width, f));
}
`;

/** Fixed hairlines on the globe: the faint graticule and the note links. uLimb: how much remains at the horizon. */
export const saturnLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uLimb;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
varying vec3 vG;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * ellNormal(position));
  gl_Position = projectionMatrix * viewMatrix * wp;
  vG = position;
  vAlpha = aAlpha * uFade * limbEdge(nW, wp.xyz, uLimb, uLimbAt.x, uLimbAt.y);
}
`;

export const saturnLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** Lines on the globe that the rings shade: the sun's rays that pass through a ring dim them. */
export const saturnShadeFragment = /* glsl */ `
uniform vec3 uSunG;          // the sun, in the globe's own frame
uniform float uRingOp[96];   // the rings' opacity at evenly spaced radii
varying float vAlpha;
varying vec3 vG;
const float TAB_MIN = 1.08;
const float TAB_SPAN = 1.27;
float ringShade(vec3 p) {
  if (p.y * uSunG.y >= 0.0) return 0.0;
  float t = -p.y / uSunG.y;
  float rr = length(p.xz + uSunG.xz * t) / 100.0;
  float f = (rr - TAB_MIN) / TAB_SPAN * 95.0;
  if (f < 0.0 || f > 95.0) return 0.0;
  int i = int(floor(f));
  int j = min(i + 1, 95);
  float op = mix(uRingOp[i], uRingOp[j], f - float(i));
  vec3 n = normalize(vec3(p.x / 10000.0, p.y / 8136.04, p.z / 10000.0));
  return op * smoothstep(-0.05, 0.15, dot(n, uSunG));
}
void main() {
  float a = vAlpha * (1.0 - 0.9 * ringShade(vG));
  if (a < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

/** The black, depth-only spheroid (and ring annuli) that hide what is behind them. */
export const saturnSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const saturnDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * The bands. Each vertex is a longitude on a parallel plus two gentle waves that travel eastward at the line's
 * own pace: uPh holds one phase per line, four to a vec4. Neighbouring bands drift opposite ways, so where they
 * meet the lines shear softly. The brightness rides the big wave, so crests glint as they go.
 */
export const saturnBandVertex = /* glsl */ `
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
varying vec3 vG;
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
  vG = p;
  vAlpha = aAlpha * (0.82 + 0.18 * s1) * uFade * limbEdge(nW, wp.xyz, 0.0, 0.0, 0.5);
}
`;

/**
 * The north pole: nested hexagonal streamlines (the hexagon turns slowly with uHex) and the small vortex at
 * its centre (its arms turn with uVort). A hexagonal line's radius is its apothem over cos of the angle
 * from the nearest edge's middle; the outer and inner lines relax to circles (aHex fades to 0).
 */
export const saturnPolarVertex = /* glsl */ `
attribute float aLon;
attribute float aCol;
attribute float aHex;
attribute float aRot;
attribute float aAlpha;
uniform float uHex;
uniform float uVort;
uniform float uFade;
uniform vec2 uLimbAt;
${COMMON}
varying float vAlpha;
varying vec3 vG;
void main() {
  float lonR = aLon + aRot * uVort;
  float m = (mod(lonR - uHex + 600.0 * PI, PI / 3.0) - PI / 6.0) * 0.93;
  float colat = aCol * (1.0 + aHex * (0.93 / cos(m) - 1.0));
  vec3 n = vec3(sin(colat) * sin(lonR), cos(colat), sin(colat) * cos(lonR));
  vec3 p = surfaceAt(n) + n * 0.55;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vec3 nW = normalize(mat3(modelMatrix) * n);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vG = p;
  vAlpha = aAlpha * uFade * limbEdge(nW, wp.xyz, 0.0, uLimbAt.x, uLimbAt.y);
}
`;

/**
 * The rings: one closed loop of hairline per line, at radius aRing.x. Its brightness ripples round it (the spokes),
 * the pattern turning at the Kepler rate for its radius, so inner lines run ahead of outer ones. The loop fades
 * a little as the view comes edge-on, where every line would pile on one row.
 */
export const saturnRingVertex = /* glsl */ `
attribute vec4 aRing;       // radius (world units), angle, base alpha, phase
uniform float uClock;       // seconds of ring time
uniform float uFade;
uniform float uOmega;       // radians a second at 1.75 planet radii
uniform vec2 uRes;          // drawing buffer, px
uniform float uScale;       // focal length, px
varying float vAlpha;
varying vec2 vXZ;
void main() {
  float r = aRing.x;
  float rr = r / 100.0;
  vec3 p = vec3(r * sin(aRing.y), 0.0, r * cos(aRing.y));
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float th = aRing.y - uOmega * pow(1.75 / rr, 1.5) * uClock;
  float amp = 0.22 + 0.2 * smoothstep(1.5, 1.6, rr) * (1.0 - smoothstep(1.95, 2.0, rr));
  float ripple = 1.0 + amp * (0.6 * sin(5.0 * th + aRing.w) + 0.4 * sin(11.0 * th + 2.0 * aRing.w + 1.3));
  vec3 nW = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
  float open = abs(dot(nW, normalize(cameraPosition - wp.xyz)));
  // Where the view squeezes the loops together (the near and far arcs of a tilted ring) each line is drawn
  // fainter, so the ring reads evenly bright all round instead of piling up to a flat white there.
  vec4 c1 = projectionMatrix * viewMatrix * modelMatrix * vec4(r * sin(aRing.y + 0.02), 0.0, r * cos(aRing.y + 0.02), 1.0);
  vec4 c2 = projectionMatrix * viewMatrix * modelMatrix * vec4(p * 1.01, 1.0);
  vec2 s0 = gl_Position.xy / gl_Position.w * 0.5 * uRes;
  vec2 tg = c1.xy / c1.w * 0.5 * uRes - s0;
  vec2 rd = c2.xy / c2.w * 0.5 * uRes - s0;
  float pitch = abs(tg.x * rd.y - tg.y * rd.x) / max(length(tg), 1e-4);
  float face = 0.01 * r * uScale / max(length(cameraPosition - wp.xyz), 1.0);
  float squeeze = clamp(pitch / max(face, 1e-4), 0.12, 1.0);
  vAlpha = aRing.z * ripple * uFade * squeeze * mix(0.3, 1.0, smoothstep(0.015, 0.4, open));
  vXZ = p.xz;
}
`;

export const saturnRingFragment = /* glsl */ `
uniform vec3 uSun;         // in the ring frame
varying float vAlpha;
varying vec2 vXZ;
void main() {
  // The planet's shadow: the ring plane's points whose ray to the sun passes through the spheroid are cut out.
  float k = 100.0 / 90.2;
  vec3 s = vec3(uSun.x, uSun.y * k, uSun.z);
  float a = dot(s, s);
  float b = dot(vXZ, s.xz);
  float shadow = 0.0;
  if (b < 0.0) {
    float d = sqrt(max(0.0, dot(vXZ, vXZ) - b * b / a));
    shadow = 1.0 - smoothstep(98.0, 102.0, d);
  }
  float alpha = vAlpha * (1.0 - 0.97 * shadow);
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), alpha);
}
`;

/** The moons' orbits: faint ellipses; they fade where they cross in front of the planet's disc. */
export const saturnOrbitVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const saturnOrbitFragment = /* glsl */ `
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
export const saturnMoonVertex = /* glsl */ `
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

export const saturnMoonFragment = /* glsl */ `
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
export const saturnNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the surface normal under the note (the globe's frame); zero on a ring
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
  // A note on a ring sits on a plane that faces both ways: the depth test hides it behind the planet.
  if (dot(aNormal, aNormal) < 0.25) vFace = 1.0;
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

export const saturnNoteFragment = /* glsl */ `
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
