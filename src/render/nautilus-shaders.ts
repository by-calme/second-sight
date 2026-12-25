// GLSL for the Spira design. White light on black: every colour is white times an alpha, or a grey level.
// The shell's lines are lifted a hair above a black, depth-only copy of the shell, so what is behind it is
// removed by the depth test. The opening is all uniforms: uFront is a cutting plane's sweep across the shell
// and uSlide how far the near half has slid away. Near-half vertices ride uSlide and vanish once the plane has
// passed them (the depth-only shell is cut by the same plane); notes and links on the surface sink into their
// chambers behind the plane. Nothing is rebuilt per frame.

const COMMON = /* glsl */ `
const float RR = 100.0;
const vec2 SWD = vec2(0.81915204, 0.57357644);   // the sweep direction in the spiral's plane
uniform float uFront;
uniform vec3 uSlide;
float sweepQ(vec2 xy) { return dot(xy, SWD) / RR; }
float diveAt(vec2 xy) { return smoothstep(0.0, 0.8, uFront - sweepQ(xy)); }
// A note or link vertex: on the surface riding the near half, then sunk into its chamber.
vec3 dived(vec3 p0, float z1) {
  float d = diveAt(p0.xy);
  return mix(p0 + uSlide, vec3(p0.xy, z1), d);
}
// 1 while the near half is still here, falling to 0 as the cutting plane passes.
float nearKeep(float near, vec2 xy) {
  return mix(1.0, smoothstep(uFront, uFront + 0.1, sweepQ(xy)), near);
}
`;

/** The shell's hairlines. aKey: 1 for lines that keep their light at the horizon (the edge lines, the inside). */
export const nautilusLineVertex = /* glsl */ `
attribute vec3 aNormal;
attribute float aAlpha;
attribute float aNear;
attribute float aKey;
uniform float uFade;
uniform vec2 uLimbAt;
uniform float uRim;
${COMMON}
varying float vAlpha;
void main() {
  vec3 p = position + uSlide * aNear;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  vec3 nW = normalize(mat3(modelMatrix) * aNormal);
  float f = dot(nW, normalize(cameraPosition - wp.xyz));
  float limb = mix(smoothstep(uLimbAt.x, uLimbAt.x + uLimbAt.y, f), 1.0, aKey);
  // The silhouette: the growth lines that graze the horizon are lit, row by row, so the outline is one bright
  // hairline that moves smoothly from line to line as the shell turns.
  float rim = uRim * (1.0 - smoothstep(0.0, 0.1, f)) * step(0.0, f) * (1.0 - smoothstep(0.1, 0.3, aKey));
  vAlpha = (aAlpha * limb + rim) * uFade * nearKeep(aNear, position.xy);
}
`;

export const nautilusLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only shell that hides what is behind it. The near half is cut away by the same plane the lines use. */
export const nautilusSolidVertex = /* glsl */ `
attribute float aNear;
${COMMON}
varying float vNear;
varying float vQ;
void main() {
  vNear = aNear;
  vQ = sweepQ(position.xy);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + uSlide * aNear, 1.0);
}
`;

export const nautilusDepthFragment = /* glsl */ `
uniform float uFront;
varying float vNear;
varying float vQ;
void main() {
  if (vNear > 0.5 && vQ < uFront + 0.05) discard;
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/** Links: (x, y, height closed) with the height open beside it. */
export const nautilusLinkVertex = /* glsl */ `
attribute float aZ1;
attribute float aAlpha;
uniform float uFade;
${COMMON}
varying float vAlpha;
void main() {
  vec3 p = dived(position, aZ1);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  // Inside the opened shell the links step back: the septa are the picture.
  vAlpha = aAlpha * uFade * mix(1.0, 0.5, diveAt(position.xy));
}
`;

/** Notes: small white dots, on the surface when the shell is closed and in their chambers when it is open. */
export const nautilusNoteVertex = /* glsl */ `
attribute float aZ1;
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the surface normal under the note when the shell is closed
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
  vec3 p = dived(position, aZ1);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  vec3 nn = normalize(mix(aNormal, vec3(0.0, 0.0, 1.0), diveAt(position.xy)));
  float facing = dot(normalize(normalMatrix * nn), normalize(-mv.xyz));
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

export const nautilusNoteFragment = /* glsl */ `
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
