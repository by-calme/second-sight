// Garden marks on the galaxy's notes: thin instrument marks, one draw call for all of them.
import * as THREE from "three";
import type { MarkerKind, NoteMarker } from "./contract";
import type { Layout } from "./layout";
import { markFragment, markVertex } from "./shaders";
import { hex, type RGB } from "./theme";

const BIT: Record<MarkerKind, number> = { orphan: 1, deadEnd: 2, hub: 4, broken: 8 };

/** What marks need of a layout: where the notes are and how big. */
type MarkLayout = Pick<Layout, "positions" | "sizes">;

export interface Marks {
  readonly object: THREE.Points;
  setMarkers(markers: readonly NoteMarker[]): void;
  /** Rebuild for the current notes. `lands` holds the landing time of notes still falling. */
  set(index: ReadonlyMap<string, number>, layout: MarkLayout, lands: ReadonlyMap<string, number>): void;
  /** Follow notes that moved. */
  move(layout: MarkLayout): void;
  /** Update emphasis; `look` is asked per note index. */
  paint(look: (i: number) => { hot: boolean; dim: number }): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

export function createMarks(
  view: { uScale: { value: number }; uDpr: { value: number } },
  uNow: { value: number },
  accent: RGB,
  color: RGB = hex("#d6d8e2"),
): Marks {
  const uAspect = { value: 1 };
  const material = new THREE.ShaderMaterial({
    vertexShader: markVertex,
    fragmentShader: markFragment,
    uniforms: {
      uScale: view.uScale,
      uDpr: view.uDpr,
      uNow,
      uAspect,
      uColor: { value: new THREE.Vector3(...color) },
      uAccent: { value: new THREE.Vector3(...accent) },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const object = new THREE.Points(new THREE.BufferGeometry(), material);
  object.renderOrder = 0.5;
  object.frustumCulled = false;
  object.visible = false;

  let masks = new Map<string, number>();
  let notes: number[] = []; // node index of each vertex

  const attribute = (name: string): THREE.BufferAttribute => object.geometry.getAttribute(name) as THREE.BufferAttribute;

  function move(layout: MarkLayout): void {
    if (!notes.length) return;
    const position = attribute("position");
    notes.forEach((i, v) => position.array.set(layout.positions.subarray(i * 3, i * 3 + 3), v * 3));
    position.needsUpdate = true;
  }

  return {
    object,
    setMarkers(markers) {
      masks = new Map();
      for (const { id, kind } of markers) masks.set(id, (masks.get(id) ?? 0) | BIT[kind]);
    },
    set(index, layout, lands) {
      const found = [...masks].filter(([id]) => index.has(id));
      notes = found.map(([id]) => index.get(id)!);
      const geometry = new THREE.BufferGeometry();
      const add = (name: string, values: number[] | Float32Array, size = 1): void => {
        geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, size));
      };
      add("position", new Float32Array(found.length * 3), 3);
      add("aSize", notes.map((i) => layout.sizes[i]));
      add("aMask", found.map(([, mask]) => mask));
      add("aHot", new Float32Array(found.length));
      add("aDim", new Float32Array(found.length).fill(1));
      add("aLand", found.map(([id]) => lands.get(id) ?? -1000));
      object.geometry.dispose();
      object.geometry = geometry;
      object.visible = found.length > 0;
      move(layout);
    },
    move,
    paint(look) {
      if (!notes.length) return;
      const hot = attribute("aHot");
      const dim = attribute("aDim");
      notes.forEach((i, v) => {
        const state = look(i);
        hot.setX(v, state.hot ? 1 : 0);
        dim.setX(v, state.dim);
      });
      hot.needsUpdate = dim.needsUpdate = true;
    },
    resize(width, height) {
      uAspect.value = width / height;
    },
    dispose() {
      object.geometry.dispose();
      material.dispose();
    },
  };
}
