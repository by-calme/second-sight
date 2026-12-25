// GLSL for the Neural design: hairlines, white on black, alpha per vertex. Every colour is a grey.
// No imports, so the Node tests can read these sources.

const DEPTH = /* glsl */ `
uniform float uCenterDist; // camera distance to the middle of the brain
uniform float uRadius;     // radius of the sphere round the brain
float depthFade(float viewZ, float far) {
  float t = clamp((-viewZ - uCenterDist + uRadius) / (2.0 * uRadius), 0.0, 1.0);
  return mix(1.0, far, t);
}
`;

/** Tracts and firing pulses: per-vertex alpha, quieter toward the far side of the brain. */
export const neuralLineVertex = /* glsl */ `
attribute float aAlpha;
uniform float uFade;
uniform float uFar;        // what is left of a line at the far side
${DEPTH}
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vAlpha = aAlpha * uFade * depthFade(mv.z, uFar);
}
`;

/**
 * Dendrites: the hovered note's light up (to about 0.9 at the soma), the rest dim with uFade.
 * Those of notes turned away from the camera fade, like their soma.
 */
export const neuralDendriteVertex = /* glsl */ `
attribute float aAlpha;
attribute float aNote;
attribute vec3 aNormal;
uniform float uHover;      // index of the hovered note, -1 for none
uniform float uFade;
${DEPTH}
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vec3 n = normalize(mat3(modelViewMatrix) * aNormal);
  float facing = dot(n, normalize(-mv.xyz));
  float front = mix(0.2, 1.0, smoothstep(-0.2, 0.22, facing));
  if (abs(aNote - uHover) < 0.5) vAlpha = min(0.9, aAlpha * 2.7);
  else vAlpha = aAlpha * uFade * front * depthFade(mv.z, 0.35);
}
`;

export const neuralLineFragment = /* glsl */ `
varying float vAlpha;
void main() {
  if (vAlpha < 0.002) discard;
  gl_FragColor = vec4(vec3(1.0), vAlpha);
}
`;

/** The note shader's square, made round: a soma. (Applied to the Brain's note fragment.) */
export const SQUARE = "float len = max(off.x, off.y);";
export const ROUND = "float len = length(off);";
