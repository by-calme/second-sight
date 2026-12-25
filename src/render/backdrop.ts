// Everything behind the notes: smoke (baked once), far stars, orbit hairlines and grey dust bands.
import * as THREE from "three";
import { onDisc, ROOT_ORBIT, STRETCH, type Layout } from "./layout";
import { gauss, streamFor, type VaultDesign } from "./seed";
import * as S from "./shaders";
import { palette } from "./galaxy-theme";

export interface ViewUniforms {
  uScale: { value: number };
  uDpr: { value: number };
  uTime: { value: number };
}

export interface Backdrop {
  group: THREE.Group;
  /** Fit the orbits and the dust to the layout. */
  setLayout(layout: Layout): void;
  /** Turn the far stars to the current ambient time. */
  turnSky(): void;
  /** Quieten the dust while a folder is hovered. */
  setDim(dim: number): void;
  particles(): number;
  dispose(): void;
}

function shader(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
}

function geometry(data: Record<string, [number[], number]>): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const [name, [values, size]] of Object.entries(data)) geo.setAttribute(name, new THREE.Float32BufferAttribute(values, size));
  return geo;
}

function bakeSmoke(gl: THREE.WebGLRenderer, design: VaultDesign): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1024, 640, { depthBuffer: false });
  const material = shader(S.bakeVertex, S.bakeFragment, {
    uCentre: { value: new THREE.Vector2(design.nebulaX, design.nebulaY - 0.13) },
    uSeed: { value: design.nebulaSeed },
  });
  material.blending = THREE.NoBlending;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const scene = new THREE.Scene();
  scene.add(quad);
  gl.setRenderTarget(target);
  gl.render(scene, new THREE.Camera());
  gl.setRenderTarget(null);
  quad.geometry.dispose();
  material.dispose();
  return target;
}

function sky(design: VaultDesign): THREE.BufferGeometry {
  const rnd = streamFor(design.seed, "sky");
  const position: number[] = [];
  const alpha: number[] = [];
  const size: number[] = [];
  for (let i = 0; i < 2600; i++) {
    const y = rnd() * 2 - 1;
    const a = rnd() * 2 * Math.PI;
    const s = Math.sqrt(1 - y * y);
    position.push(6 * s * Math.cos(a), 6 * y, 6 * s * Math.sin(a));
    const k = rnd() ** 6;
    alpha.push(0.1 + 0.6 * k);
    size.push(1 + 1.4 * k);
  }
  return geometry({ position: [position, 3], aAlpha: [alpha, 1], aSize: [size, 1] });
}

const INNER_PERIOD = 120; // seconds per turn of the innermost band
const OUTER_PERIOD = 600; // and of the outermost

/**
 * Three to five thin pale-grey bands in the gaps between the note orbits, each with its own width and
 * density, plus grey grain and a few strays. `slots` are the gaps in galaxy radii, inner first.
 * A band turns as one, so its structure survives; loose grain turns by its own radius.
 */
function dust(design: VaultDesign, slots: number[]): THREE.BufferGeometry {
  const rnd = streamFor(design.seed, "bands");
  const position: number[] = [];
  const alpha: number[] = [];
  const size: number[] = [];
  const warm: number[] = [];
  const speed: number[] = [];

  // Always the outer gap; the others are drawn without repeats.
  const want = Math.min(slots.length, 3 + Math.floor(rnd() * 3));
  const free = slots.slice(0, -1);
  const chosen = [slots[slots.length - 1]];
  while (chosen.length < want) chosen.push(...free.splice(Math.floor(rnd() * free.length), 1));
  chosen.sort((a, b) => a - b);
  const [first, last] = [chosen[0], chosen[chosen.length - 1]];
  const turn = (r: number): number =>
    (2 * Math.PI) /
    (INNER_PERIOD + (OUTER_PERIOD - INNER_PERIOD) * Math.min(1, Math.max(0, (r - first) / (last - first || 1))));

  const bands = chosen.map((r) => ({
    r: r + (rnd() - 0.5) * 0.02,
    width: 0.007 + 0.022 * rnd() ** 1.5,
    density: 0.3 + 1.4 * rnd(),
    phases: [rnd() * 6.28, rnd() * 6.28, rnd() * 6.28],
  }));
  const weight = bands.reduce((sum, b) => sum + b.density * b.r, 0);

  const grain = (r: number, a: number, height: number, gain: number, omega: number, tone = 0): void => {
    position.push(r * Math.cos(a), gauss(rnd) * height, r * Math.sin(a));
    const k = rnd() ** 5;
    alpha.push((0.16 + 0.75 * k) * gain);
    size.push(0.0021 + 0.0046 * k);
    warm.push(tone < 0 ? tone : k);
    speed.push(omega);
  };

  for (const band of bands) {
    const count = (36000 * design.dust * band.density * band.r) / weight;
    const [p, q, s] = band.phases;
    for (let i = 0; i < count; i++) {
      const a = rnd() * 2 * Math.PI;
      // A slow wave in thickness and brightness, so a band is never a drawn circle.
      const w = 0.6 + 0.25 * Math.sin(2 * a + p) + 0.15 * Math.sin(5 * a + q) + 0.1 * Math.sin(11 * a + s);
      const soft = rnd() < 0.3; // a loose skirt round a tight thread
      const r = band.r + gauss(rnd) * band.width * (soft ? 2.6 : 0.7) * (0.55 + 0.75 * w);
      grain(r, a, soft ? 0.006 : 0.003, (soft ? 0.55 : 0.95) * (0.3 + 0.95 * w), turn(band.r));
    }
  }
  // The outer band is a belt: a second, fainter thread runs just inside it.
  for (let i = 0; i < 6000 * design.dust; i++) {
    grain(last - 0.055 + gauss(rnd) * 0.02, rnd() * 2 * Math.PI, 0.006, 0.5, turn(last));
  }
  // Grey-white grain over the disc, so it has a texture between the bands.
  for (let i = 0; i < 17000 * design.dust; i++) {
    const r = first + rnd() * (last - first) + gauss(rnd) * 0.05;
    grain(r, rnd() * 2 * Math.PI, 0.008, 0.46, turn(r), -1);
  }
  for (let i = 0; i < 3500 * design.dust; i++) {
    const r = 0.72 + (rnd() - 0.5) * 0.95;
    grain(r, rnd() * 2 * Math.PI, 0.015, 0.3, turn(r));
  }
  return geometry({
    position: [position, 3],
    aAlpha: [alpha, 1],
    aSize: [size, 1],
    aWarm: [warm, 1],
    aSpeed: [speed, 1],
  });
}

/** Hairlines under the notes, with fine degree ticks just outside the last orbit. */
function orbits(layout: Layout): THREE.BufferGeometry {
  const position: number[] = [];
  const alpha: number[] = [];
  const R = layout.radius;
  const line = (r0: number, a0: number, r1: number, a1: number, value: number): void => {
    position.push(...onDisc(r0, a0), ...onDisc(r1, a1));
    alpha.push(value, value);
  };
  const circle = (r: number, value: number): void => {
    for (let i = 0; i < 180; i++) line(r, (i * Math.PI) / 90, r, ((i + 1) * Math.PI) / 90, value);
  };
  layout.rings.forEach((r) => circle(r, 0.1));
  circle(ROOT_ORBIT * R, 0.09);
  circle(1.14 * R, 0.05);
  for (let i = 0; i < 180; i++) {
    const a = (i * Math.PI) / 90;
    line(1.14 * R, a, (i % 15 === 0 ? 1.175 : 1.152) * R, a, i % 15 === 0 ? 0.2 : 0.08);
  }
  return geometry({ position: [position, 3], aAlpha: [alpha, 1] });
}

/** Transparent mode only: soft dark lying on the disc, at most 35% alpha, fading to 0 at its edge. */
const glowVertex = /* glsl */ `
varying vec2 vPos;
void main() {
  vPos = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const glowFragment = /* glsl */ `
varying vec2 vPos;
void main() {
  float d = clamp(length(vPos), 0.0, 1.0);
  float a = 0.33 * (1.0 - smoothstep(0.2, 1.0, d));
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
}
`;

export function createBackdrop(
  gl: THREE.WebGLRenderer,
  design: VaultDesign,
  view: ViewUniforms,
  transparent = false,
): Backdrop {
  const colors = palette(design);
  const group = new THREE.Group();
  const smoke = transparent ? null : bakeSmoke(gl, design);
  const radius = { value: 1 };
  const dim = { value: 1 };

  const add = <T extends THREE.Mesh | THREE.Points | THREE.LineSegments>(object: T, order: number): T => {
    object.renderOrder = order;
    object.frustumCulled = false;
    group.add(object);
    return object;
  };

  let stars: THREE.Points | null = null;
  let glow: THREE.Mesh | null = null;
  if (smoke) {
    const smokeMaterial = shader(S.smokeVertex, S.smokeFragment, { uMap: { value: smoke.texture } });
    smokeMaterial.blending = THREE.AdditiveBlending;
    add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), smokeMaterial), -20);
    stars = add(new THREE.Points(sky(design), shader(S.skyVertex, S.skyFragment, { uDpr: view.uDpr })), -19);
  } else {
    glow = add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader(glowVertex, glowFragment, {})), -30);
    glow.rotation.x = -Math.PI / 2;
  }

  const orbitMaterial = shader(S.lineVertex, S.lineFragment, {
    uColor: { value: new THREE.Vector3(...colors.ring) },
    uFade: { value: 1 },
  });
  const rings = add(new THREE.LineSegments(new THREE.BufferGeometry(), orbitMaterial), -12);

  const dustMaterial = shader(S.dustVertex, S.dustFragment, {
    uRadius: radius,
    uDim: dim,
    uScale: view.uScale,
    uDpr: view.uDpr,
    uTime: view.uTime,
    uStretch: { value: STRETCH },
    uDrift: { value: design.drift },
    uGold: { value: new THREE.Vector3(...colors.gold) },
    uBright: { value: new THREE.Vector3(...colors.goldBright) },
    uGrain: { value: new THREE.Vector3(...colors.note) },
  });
  dustMaterial.blending = THREE.AdditiveBlending;
  const gold = add(new THREE.Points(new THREE.BufferGeometry(), dustMaterial), -10);
  let dustKey = "";

  return {
    group,
    turnSky() {
      // The far grain turns with the outermost band.
      if (stars) stars.rotation.y = (-design.drift * view.uTime.value * 2 * Math.PI) / OUTER_PERIOD;
    },
    setLayout(layout) {
      const R = layout.radius;
      radius.value = R;
      rings.geometry.dispose();
      rings.geometry = orbits(layout);
      // The bands lie in the gaps between the note orbits, and one just outside them.
      const r = [ROOT_ORBIT, ...layout.rings.map((v) => v / R)];
      const slots = r.slice(1).map((v, i) => (v + r[i]) / 2);
      slots.push(1.06);
      const key = slots.map((v) => v.toFixed(3)).join();
      if (key !== dustKey) {
        dustKey = key;
        gold.geometry.dispose();
        gold.geometry = dust(design, slots);
      }
      stars?.scale.setScalar(R);
      glow?.scale.set(1.3 * STRETCH * R, 1.3 * R, 1);
    },
    setDim(value) {
      dim.value = value;
    },
    particles: () => (gold.geometry.getAttribute("position")?.count ?? 0) + (stars?.geometry.getAttribute("position").count ?? 0),
    dispose() {
      for (const child of group.children) {
        const mesh = child as THREE.Mesh;
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
      group.clear();
      smoke?.dispose();
    },
  };
}
