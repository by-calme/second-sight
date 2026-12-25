// GLSL for the Nocturne design. White light on black: every colour here is white times an alpha, or a
// grey level. Lines are hidden behind the owl's two solids by the depth test; each solid draws only its
// own contour (where the surface turns away from the eye). The far side is a touch dimmer than the near.
//
// The live effect runs in the vertex shaders: the breast's breathing swell (breathe), the head's turn
// for notes and links that ride it (turnHead, by each vertex's share of the turn) and the blink, which
// squeezes each eye's rings toward a horizontal line on the eye's dome. The head's own solid and lines
// turn with their group's matrix.

const DEPTH = /* glsl */ `
uniform float uCenterDist; // camera distance to the owl's centre
uniform float uRadius;     // radius of the sphere round the owl
float depthFade(float viewZ, float far) {
  float t = clamp((-viewZ - uCenterDist + uRadius * 0.35) / (0.7 * uRadius), 0.0, 1.0);
  return mix(1.0, far, t);
}
`;

/** The breast's swell and the head's turn, in model (world-unit) space. Mirrors posePoint in owl.ts. */
const POSE = /* glsl */ `
uniform float uBreath;     // BREATH_AMP * breath (0 at rest)
uniform vec4 uBreathShape; // centre height, 1 / span, z0, z1 (world units)
uniform vec2 uBreathTop;   // the swell fades out between these heights (world units)
uniform float uHeadAngle;  // radians
uniform float uRoll;       // the wink's head tilt, radians (rolls about the front-back axis through the neck)
uniform float uNeckY;      // height of that axis (world units)
uniform vec3 uPivot;       // the head's turning axis passes through here (world units)
vec3 breathe(vec3 p) {
  if (uBreath == 0.0) return p;
  float s = (p.y - uBreathShape.x) * uBreathShape.y;
  float w = exp(-s * s) * smoothstep(uBreathShape.z, uBreathShape.w, p.z) * (1.0 - smoothstep(uBreathTop.x, uBreathTop.y, p.y));
  float k = uBreath * w;
  return vec3(p.x + p.x * k, p.y, p.z + p.z * k);
}
vec3 turnHead(vec3 p, float share) {
  float r = uRoll * share;
  if (r != 0.0) {
    float rc = cos(r);
    float rs = sin(r);
    float qy = p.y - uNeckY;
    p = vec3(rc * p.x - rs * qy, uNeckY + rs * p.x + rc * qy, p.z);
  }
  float a = uHeadAngle * share;
  if (a == 0.0) return p;
  float c = cos(a);
  float s = sin(a);
  vec3 q = p - uPivot;
  return uPivot + vec3(c * q.x + s * q.z, q.y, -s * q.x + c * q.z);
}
vec3 turnDir(vec3 n, float share) {
  float a = uHeadAngle * share;
  float c = cos(a);
  float s = sin(a);
  return vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
}
`;

/** Fixed hairlines on the owl (feathers, seams, region borders): they breathe with the breast. */
export const owlLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uTime; // motion time (s); the dense hairlines shimmer along the feather flow
uniform float uFlow; // 1 Full, 0.5 Calm, 0 Off
uniform vec4 uWink;  // the winking eye's centre (xyz, world units) and the squeeze (0 at rest)
uniform float uWinkR; // reach of the squeeze round the eye
${DEPTH}
${POSE}
varying float vAlpha;
void main() {
  vec3 sq = position;
  if (uWink.w != 0.0) {
    vec3 d = position - uWink.xyz;
    float u = dot(d, d) / (uWinkR * uWinkR);
    sq = position - d * uWink.w * exp(-u);
  }
  vec4 mv = modelViewMatrix * vec4(breathe(sq), 1.0);
  gl_Position = projectionMatrix * mv;
  float flow = 1.0 + uFlow * 0.28 * sin(position.y * 0.55 + position.x * 0.2 - uTime * 1.3);
  vAlpha = aAlpha * uFade * flow * depthFade(mv.z, 0.55);
}
`;

export const owlLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/**
 * The eyes' rings. Each eye is a dome (a sphere of radius uEyeR round uEyeC); a blink squeezes the
 * rings' height on the dome by uOpen, so they narrow to a line and open again.
 */
export const owlEyeVertex = /* glsl */ `
attribute float aAlpha;
attribute float aEye;
uniform float uFade;
uniform vec2 uOpen; // each eye's openness: a blink shuts both, a wink one
uniform vec3 uEyeC[2];
uniform vec3 uEyeUp[2];
uniform vec3 uEyeAxis[2];
${DEPTH}
varying float vAlpha;
void main() {
  int k = aEye > 0.5 ? 1 : 0;
  vec3 c = k == 1 ? uEyeC[1] : uEyeC[0];
  vec3 up = k == 1 ? uEyeUp[1] : uEyeUp[0];
  vec3 ax = k == 1 ? uEyeAxis[1] : uEyeAxis[0];
  vec3 d = position - c;
  float r2 = dot(d, d);
  float b = dot(d, up);
  float h = dot(d, ax);
  vec3 side = d - b * up - h * ax;
  float open = k == 1 ? uOpen.y : uOpen.x;
  float b2 = b * open;
  float h2 = sqrt(max(r2 - dot(side, side) - b2 * b2, 0.0));
  vec3 p = c + side + b2 * up + h2 * ax;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  // A shut eye's line is a touch softer than the open rings.
  vAlpha = aAlpha * uFade * depthFade(mv.z, 0.55) * mix(0.7, 1.0, open);
}
`;

/** Links: hairline arcs that ride the breath and, by their share, the head's turn; they fade where they wrap away. */
export const owlLinkVertex = /* glsl */ `
attribute float aAlpha;
attribute float aHead;
attribute vec3 aNormal;
uniform float uFade;
${DEPTH}
${POSE}
varying float vAlpha;
void main() {
  vec3 p = turnHead(breathe(position), aHead);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float facing = dot(normalize(normalMatrix * turnDir(aNormal, aHead)), normalize(-mv.xyz));
  vAlpha = aAlpha * uFade * depthFade(mv.z, 0.6) * smoothstep(-0.1, 0.35, facing);
}
`;

/** The solids: drawn twice, first for depth only, then for their contour where depth is equal. They breathe. */
export const owlSolidVertex = /* glsl */ `
${DEPTH}
${POSE}
varying vec3 vNormal;
varying vec3 vView;
varying float vFar;
void main() {
  vec4 mv = modelViewMatrix * vec4(breathe(position), 1.0);
  gl_Position = projectionMatrix * mv;
  vNormal = normalMatrix * normal;
  vView = mv.xyz;
  vFar = depthFade(mv.z, 0.6);
}
`;

/** The contour: a hairline where the surface's normal turns perpendicular to the eye. */
export const owlContourFragment = /* glsl */ `
uniform float uContour;
uniform float uFade;
varying vec3 vNormal;
varying vec3 vView;
varying float vFar;
void main() {
  float d = dot(normalize(vNormal), normalize(-vView));
  float w = max(fwidth(d), 1e-4);
  float a = (1.0 - smoothstep(0.0, 1.8 * w, abs(d))) * uContour * uFade * vFar;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0), a);
}
`;

export const owlDepthFragment = /* glsl */ `
void main() {
  gl_FragColor = vec4(vec3(0.0), 1.0);
}
`;

/** Notes: small white dots on the owl, sized by links; hubs get a fine ring. Head notes turn with the head. */
export const owlNoteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aFocus;    // 1, or less two hops out from the focused note
attribute float aHub;
attribute float aHead;     // 1 on the head
attribute vec3 aNormal;    // the surface's normal under the note
uniform float uDpr;
uniform float uHoverRegion;
uniform float uHoverMix;
uniform float uSearch;
uniform float uDensity;    // 1 for small vaults, smaller for dense ones
${DEPTH}
${POSE}
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vHub;
varying float vFace;

void main() {
  vec4 mv = modelViewMatrix * vec4(turnHead(breathe(position), aHead), 1.0);
  gl_Position = projectionMatrix * mv;
  float facing = dot(normalize(normalMatrix * turnDir(aNormal, aHead)), normalize(-mv.xyz));
  vFace = smoothstep(0.04, 0.26, facing);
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
  vBright = aBright * depthFade(mv.z, 0.85) * region * search * aFocus * vFace;
  if (vFace < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const owlNoteFragment = /* glsl */ `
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
  float margin = clamp(r + 2.6 * uDpr - len + 0.5, 0.0, 1.0) * min(1.0, bright * 1.6);
  float cover = max(a, margin * (1.0 - ring));
  if (cover < 0.004) discard;
  gl_FragColor = vec4(vec3(a), cover);
}
`;
