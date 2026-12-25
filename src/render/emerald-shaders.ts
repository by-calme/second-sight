// GLSL for the Beryl design. White light on black: every colour is white times an alpha, or a grey level.
// The stone's facet edges and engraving sit on a black, depth-only copy of the stone, so the far side is hidden;
// the hall of mirrors and the inclusions are inside the stone and drawn without the depth test (a clear gem
// shows its back). The light sweep is a band along a screen-diagonal that brightens every line it passes over.

const SWEEP = /* glsl */ `
uniform vec3 uSweep;     // x: position along the diagonal (stone radii), y: width, z: strength 0..1
uniform float uBoost;    // how much light the sweep adds to this layer
uniform float uFade;
uniform float uClock;    // motion seconds, for the slow flow along the engraving
uniform float uFlow;     // how much the flow modulates this layer
const vec3 STONE_MID = vec3(0.0, -11.5, 0.0);
const vec2 DIAG = vec2(0.8, 0.6);
const float STONE_R = 92.0;
float sweepBand(vec4 mv, vec4 mid) {
  float d = dot(mv.xy - mid.xy, DIAG) / STONE_R;
  float x = (d - uSweep.x) / uSweep.y;
  return exp(-x * x);
}
`;

/** All the stone's line layers: edges, engraving, hall of mirrors, inclusions. */
export const emeraldLineVertex = /* glsl */ `
attribute float aAlpha;
${SWEEP}
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 mid = modelViewMatrix * vec4(STONE_MID, 1.0);
  gl_Position = projectionMatrix * mv;
  float band = sweepBand(mv, mid) * uSweep.z;
  // A slow shimmer drifting along the lines, so the engraving is never quite still.
  float flow = 1.0 + uFlow * 0.22 * sin(dot(position, vec3(0.37, 0.21, 0.29)) * 0.9 - uClock * 0.9);
  float rest = aAlpha * uFade * flow * (1.0 - 0.3 * uSweep.z * (1.0 - band));
  vAlpha = min(1.0, rest + uBoost * band);
}
`;

export const emeraldLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The black, depth-only stone that hides the far side. */
export const emeraldSolidVertex = /* glsl */ `
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const emeraldDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/**
 * The sparkle stars: for each of a few slots, thin hairline spokes in screen space from a facet corner. A star has
 * four or six points, scales up quickly and fades. uStar holds each slot's (life, kind, rotation, facing).
 */
export const emeraldStarVertex = /* glsl */ `
attribute vec2 aSpoke;       // x: slot, y: spoke index 0..5
attribute float aTip;        // 0 at the centre, 1 at the tip
uniform vec3 uAt[5];         // the corner, in the stone's frame
uniform vec4 uStar[5];       // life 0..1 (-1 none), kind 4 or 6, rotation, facing 0..1
uniform vec2 uViewport;      // CSS px
uniform float uReach;        // the full spread, CSS px
uniform float uStrength;
varying float vAlpha;
void main() {
  int slot = int(aSpoke.x + 0.5);
  vec3 at = uAt[0];
  vec4 st = uStar[0];
  for (int k = 1; k < 5; k++) {
    if (k == slot) {
      at = uAt[k];
      st = uStar[k];
    }
  }
  float life = st.x;
  float kind = st.y;
  float spoke = aSpoke.y;
  vec4 c = projectionMatrix * modelViewMatrix * vec4(at, 1.0);
  bool used = life >= 0.0 && (kind > 5.0 || spoke < 3.5);
  float size = 1.0 - pow(1.0 - clamp(life, 0.0, 1.0), 3.0);
  float fade = smoothstep(0.0, 0.05, life) * pow(1.0 - clamp(life, 0.0, 1.0), 0.9);
  // Four points: a cross (long spokes) at 90 degrees. Six: three lines at 60 degrees, the middle one longer.
  float ang = kind > 5.0 ? spoke * 1.0471976 : spoke * 1.5707963;
  ang += st.z + (kind > 5.0 ? 0.5235988 : 0.0);
  float longer = kind > 5.0 ? (mod(spoke, 3.0) < 0.5 ? 1.0 : 0.66) : (mod(spoke, 2.0) < 0.5 ? 1.0 : 0.72);
  float r = uReach * (0.18 + 0.82 * size) * longer * aTip;
  vec2 offset = vec2(cos(ang), sin(ang)) * r / uViewport * 2.0;
  gl_Position = vec4(c.xy + offset * c.w, c.z, c.w);
  // The line fades toward its tip; the whole star by its life and by facing away.
  vAlpha = used ? min(1.0, fade * 1.5) * st.w * uStrength * (1.0 - 0.85 * pow(aTip, 1.4)) : 0.0;
  if (!used) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

/** Notes: small white dots on the facets, sized by links; hubs get a fine ring. They fade as the facet turns away. */
export const emeraldNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute vec3 aNormal;    // the facet's normal (the stone's frame)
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

export const emeraldNoteFragment = /* glsl */ `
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
