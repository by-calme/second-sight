// GLSL. No post-processing: every shader writes sRGB straight to the screen.

export const noteVertex = /* glsl */ `
attribute float aSize;
attribute float aBright;
// x: 0 normal, 1 hovered, 2 neighbour of hovered, 3 faded by hover, 4 filtered out; y: selected
attribute vec2 aFlags;
attribute float aRegion;   // region index, -1 = core
attribute float aPath;     // 1 on a search path, 2 a match
attribute float aHub;      // 1 for the best-connected notes
uniform float uScale;      // device px per world unit at distance 1
uniform float uDpr;
uniform float uCenterDist;
uniform float uRadius;
uniform float uHoverRegion; // -1 core, else region index
uniform float uHoverMix;    // 0 no region hover, 1 fully applied
uniform float uSearch;
uniform float uTime;        // ambient clock; stands still with motion off
uniform float uNow;         // effect clock
attribute float aFocus;     // 1, or less two hops out from the focused note
attribute float aLand;      // effect time at which an arriving note appears
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vRoot;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float core = clamp(aSize * uScale / max(-mv.z, 1.0), 2.6 * uDpr, 11.0 * uDpr);
  float depth = mix(1.06, 0.72, clamp((-mv.z - uCenterDist + uRadius) / (2.0 * uRadius), 0.0, 1.0));
  float inside = abs(aRegion - uHoverRegion) < 0.5 ? 1.0 : 0.0;
  float region = mix(1.0, inside > 0.5 ? 1.35 : 0.45, uHoverMix);
  core *= 1.0 + 0.18 * inside * uHoverMix;
  vMatch = uSearch > 0.5 && aPath > 1.5 ? 1.0 : 0.0;
  if (vMatch > 0.5) core = max(core * 1.25, 7.0 * uDpr);
  float search = uSearch > 0.5 && aPath < 0.5 ? 0.45 : 1.0;
  float breath = 1.0 + aHub * 0.09 * sin(uTime * 1.1 + position.x * 0.7 + position.z);
  vRadius = core * 0.5;
  vSprite = core * 3.4;
  if (aFlags.x == 1.0 || aFlags.y > 0.5 || vMatch > 0.5) vSprite = max(vSprite, 28.0 * uDpr);
  gl_PointSize = vSprite;
  vFlags = aFlags;
  vRoot = aRegion < -0.5 ? 1.0 : 0.0;
  vBright = aBright * depth * region * search * breath * aFocus;
  if (uNow < aLand) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // still falling: outside the view
}
`;

export const noteFragment = /* glsl */ `
uniform float uDpr;
uniform vec3 uNote;
uniform vec3 uRoot;
uniform vec3 uAccent;
uniform vec3 uHover;
uniform vec3 uDimmed;
varying vec2 vFlags;
varying float vRadius;
varying float vSprite;
varying float vBright;
varying float vMatch;
varying float vRoot;

float ringCoverage(float len, float radius, float width) {
  return clamp(width * 0.5 - abs(len - radius) + 0.5, 0.0, 1.0);
}

void main() {
  float len = length((gl_PointCoord - 0.5) * vSprite);
  int state = int(vFlags.x + 0.5);

  if (state == 4) {
    float a = clamp(vRadius * 0.6 - len + 0.5, 0.0, 1.0) * 0.45;
    if (a < 0.004) discard;
    gl_FragColor = vec4(uDimmed * a, a);
    return;
  }

  bool accent = vMatch > 0.5 || vFlags.y > 0.5;
  float fade = state == 3 ? 0.42 : 1.0;
  float bright = state == 1 || accent ? max(vBright, 1.15) : vBright * fade * (state == 2 ? 1.2 : 1.0);
  float r = vRadius * (state == 1 ? 1.25 : 1.0);

  // A crisp dot: solid disc with a one-pixel edge and barely a breath of light around it.
  float disc = clamp(r - len + 0.5, 0.0, 1.0);
  vec3 base = accent ? uAccent : mix(uNote, uRoot, vRoot);
  vec3 fill = mix(base, vec3(1.0), 0.28 * smoothstep(1.0, 0.0, len / r) * (accent ? 0.5 : 1.0));
  float halo = exp(-pow(len / (r * 1.7), 2.0)) * (accent ? 0.2 : 0.07) * (1.0 - disc)
    * smoothstep(vSprite * 0.5, vSprite * 0.32, len);

  float alpha = disc * min(1.0, bright);
  vec3 rgb = fill * min(1.15, bright) * disc + base * halo * bright;

  float ring = 0.0;
  vec3 ringColor = uHover;
  if (state == 1) ring = ringCoverage(len, max(vRadius * 2.2, 8.0 * uDpr), 1.1 * uDpr) * 0.85;
  if (accent) {
    float s = ringCoverage(len, max(vRadius * 2.6, 10.0 * uDpr), (vFlags.y > 0.5 ? 1.4 : 1.0) * uDpr)
      * (vFlags.y > 0.5 ? 1.0 : 0.6);
    if (s > ring) { ring = s; ringColor = uAccent; }
  }
  rgb = rgb * (1.0 - ring) + ringColor * ring;
  alpha = alpha * (1.0 - ring) + ring;

  if (alpha < 0.004 && rgb.b + rgb.r < 0.008) discard;
  gl_FragColor = vec4(rgb, alpha);
}
`;

/** Orbit hairlines and links: one colour, alpha per vertex. */
export const lineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
varying float vAlpha;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vAlpha = aAlpha * uFade;
}
`;

export const lineFragment = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() { gl_FragColor = vec4(uColor, vAlpha); }
`;

/** Links. aGrow.x is the way along a new link (0..1), aGrow.y the effect time it starts drawing. */
export const linkVertex = /* glsl */ `
attribute float aAlpha;
attribute vec2 aGrow;
uniform float uFade;
uniform float uNow;
varying float vAlpha;
varying float vAhead; // above 0: the drawing has not reached here yet
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vAlpha = aAlpha * uFade;
  float p = clamp((uNow - aGrow.y) / 0.6, -0.001, 1.0);
  // A link being drawn is a little brighter than it will rest.
  if (p < 1.0) vAlpha *= 2.5;
  vAhead = aGrow.x - (1.0 - (1.0 - p) * (1.0 - p) * (1.0 - p));
  if (p < 0.0) vAhead = 1.0;
}
`;

export const linkFragment = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
varying float vAhead;
void main() {
  if (vAhead > 0.0) discard;
  gl_FragColor = vec4(uColor, vAlpha);
}
`;

/** Asteroids and falling stars: thin quads given in CSS px. */
export const streakVertex = /* glsl */ `
attribute float aAlpha;
uniform vec2 uSize;
varying float vAlpha;
void main() {
  gl_Position = vec4(position.x / uSize.x * 2.0 - 1.0, 1.0 - position.y / uSize.y * 2.0, 0.0, 1.0);
  vAlpha = aAlpha;
}
`;

export const streakFragment = /* glsl */ `
varying float vAlpha;
void main() { gl_FragColor = vec4(vec3(0.9), vAlpha); }
`;

/** One faint ring where a new note landed. */
export const ringVertex = /* glsl */ `
attribute float aAge; // 0..1
uniform float uDpr;
varying float vAge;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = 44.0 * uDpr;
  vAge = aAge;
}
`;

export const ringFragment = /* glsl */ `
uniform float uDpr;
varying float vAge;
void main() {
  float len = length(gl_PointCoord - 0.5) * 44.0; // CSS px
  float radius = mix(3.0, 20.0, 1.0 - pow(1.0 - vAge, 3.0));
  float ring = clamp(0.5 + (0.6 - abs(len - radius)) * uDpr, 0.0, 1.0);
  if (ring < 0.01) discard;
  gl_FragColor = vec4(vec3(0.94), ring * 0.6 * (1.0 - vAge));
}
`;

/** Gold dust. Positions are in galaxy radii on the unstretched disc; each grain orbits the axis. */
export const dustVertex = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
attribute float aWarm;
attribute float aSpeed; // radians per second: inner bands run faster
uniform float uRadius;
uniform float uScale;
uniform float uDpr;
uniform float uStretch;
uniform float uTime;
uniform float uDrift;
uniform float uDim;
uniform vec3 uGold;
uniform vec3 uBright;
uniform vec3 uGrain;
varying vec4 vColor;
void main() {
  float a = uDrift * aSpeed * uTime;
  float c = cos(a), s = sin(a);
  vec3 p = vec3((c * position.x - s * position.z) * uStretch, position.y, s * position.x + c * position.z);
  vec4 mv = modelViewMatrix * vec4(p * uRadius, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = aSize * uRadius * uScale / max(-mv.z, 1.0);
  gl_PointSize = clamp(size, 1.6, 3.4 * uDpr);
  vColor = vec4(aWarm < 0.0 ? uGrain : mix(uGold, uBright, aWarm), aAlpha * clamp(size / uDpr, 0.35, 1.0) * uDim);
}
`;

export const dustFragment = /* glsl */ `
varying vec4 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - smoothstep(0.4, 1.0, d)));
}
`;

/** Far stars, fixed pixel size. */
export const skyVertex = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
uniform float uDpr;
varying float vAlpha;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = max(1.5, aSize * uDpr);
  vAlpha = aAlpha;
}
`;

export const skyFragment = /* glsl */ `
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(vec3(0.84), vAlpha * (1.0 - smoothstep(0.3, 1.0, d)));
}
`;

/** Bakes the smoke once: alpha only, placed in the upper part of the canvas. */
export const bakeVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const bakeFragment = /* glsl */ `
uniform vec2 uCentre;
uniform float uSeed;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 6; i++) {
    s += a * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    a *= 0.5;
  }
  return s;
}
void main() {
  vec2 p = vUv * vec2(1.6, 1.0) * 3.2 + uSeed;
  vec2 warp = vec2(fbm(p + 3.1), fbm(p + 7.7));
  float smoke = fbm(p + 2.2 * warp);
  float wisps = fbm(p * 2.4 - 1.8 * warp);
  vec2 d = (vUv - uCentre) * vec2(1.9, 3.0) + (warp - 0.5) * 1.3;
  float mask = exp(-dot(d, d));
  float a = mask * smoothstep(0.34, 0.78, smoke) * (0.55 + 0.9 * wisps);
  gl_FragColor = vec4(clamp(a, 0.0, 1.0), smoothstep(0.4, 0.7, wisps), 0.0, 1.0);
}
`;

export const smokeVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const smokeFragment = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(uMap, vUv);
  vec3 colour = vec3(mix(0.32, 0.52, s.g)); // grey only; the haze is held well down
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(vec3(colour * s.r * 0.2 + dither), 1.0);
}
`;

/** The vault: a camera-facing sphere impostor with a thin rim and one outer hairline circle. */
export const sphereVertex = /* glsl */ `
uniform float uRadius; // sphere radius, world units
varying vec2 vPos;     // in sphere radii
void main() {
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vPos = position.xy;
  mv.xy += position.xy * uRadius;
  gl_Position = projectionMatrix * mv;
}
`;

export const sphereFragment = /* glsl */ `
uniform float uGlow; // 0 at rest, 1 hovered
uniform vec3 uRim;
varying vec2 vPos;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float len = length(vPos);
  float px = fwidth(len);
  float inside = clamp((1.0 - len) / px + 0.5, 0.0, 1.0);
  vec3 n = vec3(vPos, sqrt(max(0.0, 1.0 - len * len)));
  float light = max(0.0, dot(n, normalize(vec3(-0.55, 0.6, 0.55))));
  vec2 q = vPos / (0.6 + 0.4 * n.z); // wrap the mottling around the ball
  float maria = noise(q * 2.6 + 4.0) * 0.6 + noise(q * 6.5) * 0.3 + noise(q * 15.0) * 0.1;
  vec3 body = mix(vec3(0.05), vec3(0.41), pow(light, 1.25)) * (0.68 + 0.6 * maria);
  // A fine graticule, like a survey globe.
  float lat = asin(clamp(n.y * 0.94 - n.z * 0.342, -1.0, 1.0));
  float lon = atan(n.x, n.z * 0.94 + n.y * 0.342);
  vec2 g = vec2(lon, lat) * 2.5465; // eight meridians to the half turn
  vec2 line = abs(fract(g) - 0.5) / max(fwidth(g), vec2(1e-4));
  float grid = (1.0 - clamp(min(line.x, line.y), 0.0, 1.0)) * n.z;
  body = mix(body, uRim, grid * (0.2 + 0.12 * uGlow));
  float rim = clamp(1.0 - abs(len - 1.0 + px) / px, 0.0, 1.0);
  body = mix(body, uRim, rim * (0.42 + 0.5 * uGlow) + pow(1.0 - n.z, 3.0) * (0.14 + 0.3 * uGlow));
  float orbit = clamp(1.0 - abs(len - 1.3) / px, 0.0, 1.0) * (0.2 + 0.35 * uGlow);
  float alpha = max(inside, orbit);
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(mix(uRim, body, inside), alpha);
}
`;

/** Travelling light on search paths. Size in CSS px. */
export const sparkVertex = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uDpr;
varying float vAlpha;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uDpr;
  vAlpha = aAlpha;
}
`;

export const sparkFragment = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * 2.0;
  float d = dot(p, p);
  float light = exp(-d * 9.0) + 0.18 * exp(-d * 3.0);
  gl_FragColor = vec4(uColor, min(1.0, light) * vAlpha * max(0.0, 1.0 - d));
}
`;

/**
 * Garden marks: one sprite per marked note, in CSS px around its dot. aMask bits: 1 orphan
 * (dashed ring), 2 dead end (open bracket), 4 hub (double ring), 8 broken link (stub and cross).
 */
export const markVertex = /* glsl */ `
attribute float aSize;
attribute float aMask;
attribute float aHot;   // hovered or selected
attribute float aDim;
attribute float aLand;
uniform float uScale;
uniform float uDpr;
uniform float uNow;
uniform float uAspect;
varying float vMask;
varying float vHot;
varying float vDim;
varying float vRadius;
varying float vSprite;  // CSS px
varying vec2 vOut;      // screen direction away from the core, y down

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vec4 far = projectionMatrix * modelViewMatrix * vec4(position * 1.04, 1.0);
  vec2 d = (far.xy / far.w - gl_Position.xy / gl_Position.w) * vec2(uAspect, -1.0);
  vOut = dot(d, d) > 1e-10 ? normalize(d) : vec2(0.707, -0.707);
  vRadius = clamp(aSize * uScale / max(-mv.z, 1.0), 2.6 * uDpr, 11.0 * uDpr) * 0.5 / uDpr;
  // Only the broken-link stub needs a wide sprite; small ones keep the fill cost down.
  vSprite = aMask > 7.5 ? 56.0 : vRadius * 2.0 + 24.0;
  gl_PointSize = vSprite * uDpr;
  vMask = aMask;
  vHot = aHot;
  vDim = aDim;
  if (uNow < aLand) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const markFragment = /* glsl */ `
uniform float uDpr;
uniform vec3 uColor;
uniform vec3 uAccent;
varying float vMask;
varying float vHot;
varying float vDim;
varying float vRadius;
varying float vSprite;
varying vec2 vOut;

// Coverage of a line of the given width (CSS px) at distance d (CSS px).
float line(float d, float width) { return clamp((width * 0.5 - d) * uDpr + 0.5, 0.0, 1.0); }
float bit(float b) { return step(1.0, mod(floor((vMask + 0.5) / b), 2.0)); }

void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSprite;
  float len = length(p);
  float ring = max(vRadius + 3.5, 6.0);
  float orphan = bit(1.0), dead = bit(2.0), hub = bit(4.0), broken = bit(8.0);
  float a = 0.0;

  // Eight dashes, each an even length of arc.
  float turn = fract(atan(p.y, p.x) / 6.28318 * 8.0);
  float dash = clamp((0.29 - abs(turn - 0.5)) * len * 0.785 * uDpr + 0.5, 0.0, 1.0);
  a = max(a, orphan * line(abs(len - ring), 1.0) * dash);

  float outer = ring + orphan * 2.5;
  a = max(a, hub * max(line(abs(len - outer), 0.9), line(abs(len - outer - 2.8), 0.9)) * 0.9);

  // An open bracket to the right: the trail ends here.
  float x = hub > 0.5 ? outer + 5.3 : orphan > 0.5 ? ring + 2.8 : max(vRadius + 3.0, 4.8);
  float upright = line(abs(p.x - x), 1.0) * step(abs(p.y), 3.8);
  float ticks = line(abs(abs(p.y) - 3.3), 1.0) * step(x - 2.5, p.x) * step(p.x, x + 0.5);
  a = max(a, dead * max(upright, ticks) * mix(0.85, 1.0, vHot)); // the commonest mark: quieter

  // A stub that leaves the note and fades out, with a small cross where it should have arrived.
  float along = dot(p, vOut);
  float across = abs(p.x * vOut.y - p.y * vOut.x);
  float from = vRadius + 1.5;
  float stub = line(across, 1.2) * step(from, along) * clamp(1.0 - (along - from) / 14.0, 0.0, 1.0);
  vec2 q = p - vOut * (vRadius + 18.0);
  float cross = line(min(abs(q.x - q.y), abs(q.x + q.y)) * 0.707, 1.0) * step(max(abs(q.x), abs(q.y)), 2.6);
  a = max(a, broken * max(stub, cross * 0.9));

  float alpha = a * mix(0.72, 1.0, vHot) * vDim;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(mix(uColor, uAccent, vHot), alpha);
}
`;
