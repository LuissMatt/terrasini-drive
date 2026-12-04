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
    const bottom = tmp.copy(wall).multiplyScalar(0.55).clone();
    // sui pendii: fondamenta fino al punto più basso, piani contati dal punto più alto
    const [lo, hi] = groundRange(b, ground);
    gb.tag = [hi, hi + b.height];
    // occlusione: scura al piede del muro, piena dopo ~1,6 m dal suolo
    gb.prism(b.outline, b.holes, lo - 0.4, hi + b.height, wall, color(b.roof), bottom, Math.min(hi + b.height * 0.5, (lo + hi) / 2 + 1.6));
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
varying float vTop;
// rettangolo [lo, hi] lungo x con bordi sfumati di un pixel circa (w = larghezza del pixel in unità di x):
// i dettagli disegnati nello shader non ricevono l'antialias hardware, che vale solo per i bordi dei triangoli
float band(float lo, float hi, float x, float w) {
  return smoothstep(lo - w, lo + w, x) * (1.0 - smoothstep(hi - w, hi + w, x));
}
// numero pseudo-casuale da interi (stabile: gli ingressi sono arrotondati)
float hash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
if (abs(vBNor.y) < 0.5 && vTop > 2.5 && vBPos.y > 0.0) {
  float dist = length(vViewPosition);
  float fade = 1.0 - smoothstep(70.0, 160.0, dist);
  if (fade > 0.0) {
    float s = vBPos.x * vBNor.z - vBPos.z * vBNor.x;   // coordinata lungo la parete
    float u = s / 3.4;                                  // colonne di finestre
    float col = floor(u);
    float cx = u - col;
    float fl = floor(vBPos.y / 3.2);
    float fy = vBPos.y - fl * 3.2;
    // larghezza di un pixel (derivate prese sulle coordinate continue, non su quelle "a dente di sega")
    float wu = max(fwidth(u), 1e-4) * 0.7, wy = max(fwidth(vBPos.y), 1e-4) * 0.7;
    float top = floor(vTop * 4.0 + 0.5) / 4.0;
    float h = hash3(vec3(col, fl, top * 4.0));
    float under = 1.0 - smoothstep(vTop - 0.45 - wy, vTop - 0.45 + wy, fl * 3.2 + 2.35); // non sotto il cornicione
    float win;
    vec3 glass = vec3(0.10, 0.12, 0.14);
    if (fl < 0.5) {
      // piano terra: una porta/vetrina ogni tanto
      win = band(0.28, 0.72, cx, wu) * band(0.0, 2.5, fy, wy) * step(0.45, h);
      glass = h > 0.8 ? vec3(0.32, 0.22, 0.15) : vec3(0.12, 0.14, 0.16); // portone in legno o vetrina
    } else {
      win = band(0.34, 0.66, cx, wu) * band(0.95, 2.35, fy, wy) * under;
      // persiane verdi (tipiche) socchiuse su alcune finestre
      if (h > 0.62) glass = vec3(0.16, 0.30, 0.22);
    }
    // davanzale chiaro sotto le finestre dei piani alti
    float sill = fl > 0.5 ? band(0.31, 0.69, cx, wu) * band(0.8, 0.95, fy, wy) * under : 0.0;
    diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.9 * fade);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.9, 0.84), sill * 0.8 * fade);
  }
}`);
  };
  return mat;
}
