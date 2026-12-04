import * as THREE from "three";
import { GeometryBuilder } from "./geom";
import { color } from "./palette";
import type { Building } from "./types";

/** Quote del terreno sotto un edificio: minima e massima sui vertici e sul baricentro. */
function groundRange(b: Building, ground: (x: number, z: number) => number): [number, number] {
  let lo = Infinity, hi = -Infinity, cx = 0, cz = 0;
  for (const [x, z] of b.outline) {
    const h = ground(x, z);
    lo = Math.min(lo, h); hi = Math.max(hi, h);
    cx += x; cz += z;
  }
  const hc = ground(cx / b.outline.length, cz / b.outline.length);
  return [Math.min(lo, hc), Math.max(hi, hc)];
}

/** Tutti gli edifici di un chunk uniti in una sola geometria (una draw call). */
export function buildBuildingsGeometry(buildings: Building[], ground: (x: number, z: number) => number = () => 0): THREE.BufferGeometry | null {
  if (!buildings.length) return null;
  const gb = new GeometryBuilder();
  const tmp = new THREE.Color();
  for (const b of buildings) {
    const wall = color(b.color);
    // base delle pareti leggermente più scura: finta occlusione ambientale
    const bottom = tmp.copy(wall).multiplyScalar(0.72).clone();
    // sui pendii: fondamenta fino al punto più basso, piani contati dal punto più alto
    const [lo, hi] = groundRange(b, ground);
    gb.tag = [hi, hi + b.height];
    gb.prism(b.outline, b.holes, lo - 0.4, hi + b.height, wall, color(b.roof), bottom);
  }
  return gb.build();
}

/**
 * Materiale degli edifici: Lambert con finestre disegnate nello shader
 * (nessuna geometria o texture in più). File di finestre ogni 3,2 m di piano,
 * colonne ogni 3,4 m lungo la parete; al piano terra porte e vetrine.
 * Le finestre svaniscono con la distanza per evitare lo sfarfallio.
 */
export function createBuildingMaterial(): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec2 aTag;
varying vec3 vBPos;
varying vec3 vBNor;
varying float vTop;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vBPos = vec3(position.x, position.y - aTag.x, position.z); // quota rispetto al suolo dell'edificio
vBNor = normal;
vTop = aTag.y - aTag.x;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vBPos;
varying vec3 vBNor;
varying float vTop;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
if (abs(vBNor.y) < 0.5 && vTop > 2.5 && vBPos.y > 0.0) {
  float dist = length(vViewPosition);
  float fade = 1.0 - smoothstep(70.0, 160.0, dist);
  if (fade > 0.0) {
    float s = vBPos.x * vBNor.z - vBPos.z * vBNor.x;   // coordinata lungo la parete
    float col = floor(s / 3.4);
    float cx = fract(s / 3.4);
    float fl = floor(vBPos.y / 3.2);
    float fy = vBPos.y - fl * 3.2;
    float h = fract(sin(col * 12.9898 + fl * 78.233 + vTop * 3.7) * 43758.5453);
    float win;
    vec3 glass = vec3(0.10, 0.12, 0.14);
    if (fl < 0.5) {
      // piano terra: una porta/vetrina ogni tanto
      win = step(0.28, cx) * step(cx, 0.72) * step(0.0, fy) * step(fy, 2.5) * step(0.45, h);
      glass = h > 0.8 ? vec3(0.32, 0.22, 0.15) : vec3(0.12, 0.14, 0.16); // portone in legno o vetrina
    } else {
      win = step(0.34, cx) * step(cx, 0.66) * step(0.95, fy) * step(fy, 2.35);
      win *= step(fl * 3.2 + 2.35, vTop - 0.45);               // non sotto il cornicione
      // persiane verdi (tipiche) socchiuse su alcune finestre
      if (h > 0.62) glass = vec3(0.16, 0.30, 0.22);
    }
    // davanzale chiaro sotto le finestre dei piani alti
    float sill = fl > 0.5 ? step(0.31, cx) * step(cx, 0.69) * step(0.8, fy) * step(fy, 0.95) * step(fl * 3.2 + 2.35, vTop - 0.45) : 0.0;
    diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.9 * fade);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.9, 0.84), sill * 0.8 * fade);
  }
}`);
  };
  return mat;
}
