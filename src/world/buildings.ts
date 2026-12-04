import earcut from "earcut";
import * as THREE from "three";
import { NOISE_GLSL } from "./noise";
import { color } from "./palette";
import type { Building, Ring, Vec2 } from "./types";

/**
 * Edifici con facciate procedurali.
 * I muri lunghi sono divisi in "case" affiancate larghe 6–12 m, ognuna con colore, altezza,
 * cornicione e disegno delle finestre propri. Per vertice si passano al materiale:
 * - `aTag = (quota del suolo, quota del tetto della casa)`;
 * - `aFac = (u lungo la casa in m, larghezza della casa, seme, tipo)` con tipo 0 = facciata con
 *   finestre, 1 = superficie liscia (cornicioni, parapetti, tetti, retri).
 * Finestre, persiane, portoni, saracinesche e vetrine sono disegnati nello shader; i balconi sono
 * geometria (istanze), nelle posizioni scelte con lo stesso hash usato dallo shader.
 */

export const FLOOR_H = 3.2;
const PARAPET_H = 0.9;

/** Hash intero 0..1 identico in JS e in GLSL (solo interi piccoli: esatto anche in float32). */
export function ihash(a: number, b: number, c: number): number {
  let x = (a * 73 + b * 151 + c * 283 + 17) % 1009;
  x = (x * x * 7 + x * 13 + 5) % 1009;
  return x / 1009;
}
const IHASH_GLSL = /* glsl */ `
float ih(float a, float b, float c) {
  float x = mod(a * 73.0 + b * 151.0 + c * 283.0 + 17.0, 1009.0);
  x = mod(x * x * 7.0 + x * 13.0 + 5.0, 1009.0);
  return x / 1009.0;
}`;

/** Colonne di finestre di una casa larga L: numero e passo. */
export function facadeColumns(L: number): { n: number; w: number } {
  const n = Math.max(1, Math.floor(L / 3));
  return { n, w: L / n };
}
/** Un piano superiore ha la finestra se sta sotto il cornicione. */
export const floorFits = (fl: number, top: number): boolean => fl * FLOOR_H + 2.6 < top - 0.4;
/** Balcone davanti alla finestra (colonna `col`, piano `fl` ≥ 1)? Stessa regola nello shader. */
export function hasBalcony(seed: number, col: number, fl: number): boolean {
  return fl >= 1 && ihash(seed, col, fl * 8 + 6) < (fl === 1 ? 0.34 : 0.17);
}

/** Intonaci mediterranei (sRGB). */
const PLASTER = ["#e8dcc2", "#dcc08a", "#e3c77e", "#d8a690", "#cf9474", "#eee8dc", "#d2cabb", "#c9875f", "#cdd0b0", "#e6d2a8", "#d7b9a0", "#c4c8bf"];
const WHITE = new THREE.Color(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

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

/** Distanza dal punto p, nella direzione d, al primo lato del contorno (spessore dell'edificio). */
export function rayToEdges(p: Vec2, d: Vec2, rings: Ring[]): number {
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!, b = r[(i + 1) % r.length]!;
      const ex = b[0] - a[0], ez = b[1] - a[1];
      const den = d[0] * ez - d[1] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((a[0] - p[0]) * ez - (a[1] - p[1]) * ex) / den;
      const s = ((a[0] - p[0]) * d[1] - (a[1] - p[1]) * d[0]) / den;
      if (t > 0.05 && s >= 0 && s <= 1) best = Math.min(best, t);
    }
  }
  return best;
}

function pointInRing(p: Vec2, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i]!, b = r[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Posizione di un balcone: punto sul muro, quota del pavimento, direzione della normale. */
export interface BalconySpot { x: number; y: number; z: number; rot: number }

class FacadeBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  tag: number[] = [];
  fac: number[] = [];

  /** Quadrilatero a-b-c-d (in giro), visibile dal lato della normale n. */
  quad(
    a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3,
    cols: [THREE.Color, THREE.Color, THREE.Color, THREE.Color], tag: [number, number],
    us: [number, number, number, number], L: number, seed: number, kind: number,
  ): void {
    // orientamento: la faccia visibile è quella dal lato della normale
    const gx = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
    const gy = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
    const gz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const flip = gx * n.x + gy * n.y + gz * n.z < 0;
    const vs = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
    const cs = flip ? [cols[0], cols[2], cols[1], cols[0], cols[3], cols[2]] : [cols[0], cols[1], cols[2], cols[0], cols[2], cols[3]];
    const uu = flip ? [us[0], us[2], us[1], us[0], us[3], us[2]] : [us[0], us[1], us[2], us[0], us[2], us[3]];
    for (let i = 0; i < 6; i++) {
      const v = vs[i]!, k = cs[i]!;
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(n.x, n.y, n.z);
      this.col.push(k.r, k.g, k.b);
      this.tag.push(tag[0], tag[1]);
      this.fac.push(uu[i]!, L, seed, kind);
    }
  }

  private tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, k: THREE.Color, tag: [number, number]): void {
    for (const v of [a, b, c]) {
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(0, 1, 0);
      this.col.push(k.r, k.g, k.b);
      this.tag.push(tag[0], tag[1]);
      this.fac.push(0, 1, 0, 1);
    }
  }

  /** Poligono orizzontale (tetto) rivolto verso l'alto. */
  roof(outline: Ring, holes: Ring[] | undefined, y: number, k: THREE.Color, tag: [number, number]): void {
    const flat: number[] = [];
    const holeIdx: number[] = [];
    for (const p of outline) flat.push(p[0], p[1]);
    for (const h of holes ?? []) {
      holeIdx.push(flat.length / 2);
      for (const p of h) flat.push(p[0], p[1]);
    }
    const idx = earcut(flat, holeIdx.length ? holeIdx : undefined, 2);
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]! * 2, b = idx[i + 1]! * 2, c = idx[i + 2]! * 2;
      const A = new THREE.Vector3(flat[a], y, flat[a + 1]), B = new THREE.Vector3(flat[b], y, flat[b + 1]), C = new THREE.Vector3(flat[c], y, flat[c + 1]);
      const cross = (B.z - A.z) * (C.x - A.x) - (B.x - A.x) * (C.z - A.z);
      if (cross >= 0) this.tri(A, B, C, k, tag);
      else this.tri(A, C, B, k, tag);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aTag", new THREE.Float32BufferAttribute(this.tag, 2));
    g.setAttribute("aFac", new THREE.Float32BufferAttribute(this.fac, 4));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Numero pseudo-casuale deterministico da un intero. */
function rnd(seed: number): () => number {
  let s = (seed % 2147483646) + 1;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

export interface BuildingsResult {
  geometry: THREE.BufferGeometry;
  balconies: BalconySpot[];
  /** Vasi di fiori accanto ai portoni e sui balconi. */
  pots: BalconySpot[];
}

/** Filo elettrico: estremi [x, y, z] (con una leggera catenaria). */
export type Wire = [number, number, number, number, number, number];

/** Tutti gli edifici di un chunk uniti in una sola geometria (una draw call), più i punti dei balconi. */
export function buildBuildingsGeometry(buildings: Building[], ground: (x: number, z: number) => number = () => 0, wires: Wire[] = []): BuildingsResult | null {
  if (!buildings.length) return null;
  const fb = new FacadeBuilder();
  const balconies: BalconySpot[] = [];
  const pots: BalconySpot[] = [];
  const tmp = new THREE.Color();
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  for (const b of buildings) {
    const R = rnd((Math.abs(b.id) % 2147483000) + 7);
    const base = color(b.color);
    const roofC = color(b.roof);
    const [lo, hi] = groundRange(b, ground);
    const g = hi, y0 = lo - 0.4;
    const big = b.height >= 5;
    // altezza base: sui blocchi alti un piano in meno, che le singole case riguadagnano (0–2 piani)
    const Hb = b.height >= 9 ? b.height - FLOOR_H : b.height;
    const tiled = roofC.r > roofC.g * 1.4; // tetto a tegole: niente parapetto
    const parapet = big && !tiled;
    const houseW = 6 + R() * 6;
    const rings = [b.outline, ...(b.holes ?? [])];
    let segIdx = 0;

    fb.roof(b.outline, b.holes, g + Hb, roofC, [g, g + Hb]);

    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri]!;
      const courtyard = ri > 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
        const dx = c[0] - a[0], dz = c[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 1e-3) continue;
        const tx = dx / len, tz = dz / len;
        const n = V(tz, 0, -tx); // normale verso l'esterno
        const pieces = len < 12 ? 1 : Math.max(1, Math.round(len / houseW));
        const L = len / pieces;
        for (let k = 0; k < pieces; k++, segIdx++) {
          const seed = (Math.abs(b.id) * 7 + segIdx * 97) % 1009;
          const s0 = k * L, s1 = (k + 1) * L;
          const p0: Vec2 = [a[0] + tx * s0, a[1] + tz * s0], p1: Vec2 = [a[0] + tx * s1, a[1] + tz * s1];
          // colore della casa: il primo tratto tiene quello dell'edificio, gli altri cambiano
          const wall = new THREE.Color();
          if (big && !courtyard && pieces > 1 && k > 0) wall.set(PLASTER[Math.floor(ihash(seed, 3, 1) * PLASTER.length)]!).lerp(base, 0.25);
          else wall.copy(base);
          // piani in più (case affiancate di altezze diverse)
          let extra = 0;
          if (b.height >= 9 && !courtyard) extra = [0, 1, 1, 2][Math.floor(ihash(seed, 5, 2) * 4)]! * FLOOR_H;
          else if (b.height >= 6 && !courtyard && pieces > 1) extra = ihash(seed, 5, 2) < 0.3 ? FLOOR_H : 0;
          let depth = 0;
          if (extra > 0) {
            // profondità del volume: entro l'edificio anche vicino agli angoli rientranti
            depth = 6;
            for (const f of [0.03, 0.5, 0.97]) {
              const q: Vec2 = [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f];
              depth = Math.min(depth, 0.45 * rayToEdges(q, [-n.x, -n.z], rings));
            }
            const inside = (q: Vec2) => rings.reduce((acc, r, idx) => (pointInRing(q, r) ? (idx === 0 ? true : false) : acc), false) && rings.slice(1).every((r) => !pointInRing(q, r));
            const corner = (f: number): Vec2 => [p0[0] + (p1[0] - p0[0]) * f - n.x * depth, p0[1] + (p1[1] - p0[1]) * f - n.z * depth];
            if (depth < 2 || !inside(corner(0.01)) || !inside(corner(0.99)) || !inside(corner(0.5))) extra = 0;
          }
          const top = g + Hb + extra;
          const tag: [number, number] = [g, top];
          const wallTop = top + (parapet ? PARAPET_H : 0);
          const dark = tmp.copy(wall).multiplyScalar(0.55).clone();
          const aoTop = Math.min(top - 0.5, (lo + hi) / 2 + 1.6);
          const kind = big ? 0 : 1;
          // muro: banda di occlusione alla base, poi pieno fino al parapetto
          const A0 = V(p0[0], y0, p0[1]), B0 = V(p1[0], y0, p1[1]);
          const Am = V(p0[0], aoTop, p0[1]), Bm = V(p1[0], aoTop, p1[1]);
          const A1 = V(p0[0], wallTop, p0[1]), B1 = V(p1[0], wallTop, p1[1]);
          fb.quad(A0, B0, Bm, Am, n, [dark, dark, wall, wall], tag, [0, L, L, 0], L, seed, kind);
          fb.quad(Am, Bm, B1, A1, n, [wall, wall, wall, wall], tag, [0, L, L, 0], L, seed, kind);

          const plain = (P: THREE.Vector3, Q: THREE.Vector3, Rr: THREE.Vector3, S: THREE.Vector3, nn: THREE.Vector3, k4: THREE.Color = wall) =>
            fb.quad(P, Q, Rr, S, nn, [k4, k4, k4, k4], tag, [0, 0, 0, 0], 1, seed, 1);
          if (extra > 0) {
            // volume della casa più alta: retro, fianchi e tetto
            const ix = -n.x * depth, iz = -n.z * depth;
            const q0: Vec2 = [p0[0] + ix, p0[1] + iz], q1: Vec2 = [p1[0] + ix, p1[1] + iz];
            const yb = g + Hb, yt = wallTop;
            plain(V(q1[0], yb, q1[1]), V(q0[0], yb, q0[1]), V(q0[0], yt, q0[1]), V(q1[0], yt, q1[1]), V(-n.x, 0, -n.z));
            plain(V(q0[0], yb, q0[1]), V(p0[0], yb, p0[1]), V(p0[0], yt, p0[1]), V(q0[0], yt, q0[1]), V(-tx, 0, -tz));
            plain(V(p1[0], yb, p1[1]), V(q1[0], yb, q1[1]), V(q1[0], yt, q1[1]), V(p1[0], yt, p1[1]), V(tx, 0, tz));
            plain(V(p0[0], top, p0[1]), V(q0[0], top, q0[1]), V(q1[0], top, q1[1]), V(p1[0], top, p1[1]), UP, roofC);
          }
          if (parapet) {
            // parapetto: copertina (la faccia interna si vede solo dall'alto e si omette)
            const t = 0.25, ix = -n.x * t, iz = -n.z * t;
            const cap = tmp.copy(wall).lerp(WHITE, 0.35).clone();
            plain(V(p0[0], wallTop, p0[1]), V(p0[0] + ix, wallTop, p0[1] + iz), V(p1[0] + ix, wallTop, p1[1] + iz), V(p1[0], wallTop, p1[1]), UP, cap);
          }
          if (big && !courtyard) {
            // cornicione sotto il tetto (e su alcune case una fascia marcapiano sopra il piano terra)
            const corn = tmp.copy(wall).lerp(WHITE, 0.4).clone();
            const shade = tmp.copy(corn).multiplyScalar(0.7).clone();
            // fronte e intradosso (visti dalla strada); il sopra, largo pochi centimetri, si omette
            const band = (yA: number, yB: number, out: number) => {
              const ox = n.x * out, oz = n.z * out;
              const a0 = V(p0[0], yA, p0[1]), b0 = V(p1[0], yA, p1[1]);
              const a1 = V(p0[0] + ox, yA, p0[1] + oz), b1 = V(p1[0] + ox, yA, p1[1] + oz);
              const a2 = V(p0[0] + ox, yB, p0[1] + oz), b2 = V(p1[0] + ox, yB, p1[1] + oz);
              plain(a0, a1, b1, b0, DOWN, shade);
              plain(a1, b1, b2, a2, n, corn);
            };
            if (ihash(seed, 7, 3) < 0.8) band(top - 0.42, top - 0.1, 0.22);
            if (ihash(seed, 7, 4) < 0.3 && top - g > 6) band(g + FLOOR_H + 0.25, g + FLOOR_H + 0.45, 0.08);
          }
          // balconi
          if (kind === 0 && !courtyard && L >= 3) {
            const { n: ncol, w: cw } = facadeColumns(L);
            for (let col = 0; col < ncol; col++) {
              for (let fl = 1; floorFits(fl, top - g); fl++) {
                if (!hasBalcony(seed, col, fl)) continue;
                const u = (col + 0.5) * cw;
                balconies.push({ x: p0[0] + tx * u, y: g + fl * FLOOR_H + 0.1, z: p0[1] + tz * u, rot: Math.atan2(n.x, n.z) });
                if (ihash(seed, col, fl * 8 + 7) < 0.5) {
                  const uu = u + 0.5;
                  pots.push({ x: p0[0] + tx * uu + n.x * 0.4, y: g + fl * FLOOR_H + 0.1, z: p0[1] + tz * uu + n.z * 0.4, rot: seed });
                }
              }
              // vasi ai lati dei portoni (stessa scelta dello shader: piano terra, tipo "portone")
              const t = ihash(seed, col, 1);
              if (t >= 0.22 && t < 0.45 && ihash(seed, col, 11) < 0.55) {
                for (const du of [-1.05, 1.05]) {
                  const uu = (col + 0.5) * cw + du;
                  if (uu < 0.3 || uu > L - 0.3) continue;
                  const px = p0[0] + tx * uu + n.x * 0.32, pz = p0[1] + tz * uu + n.z * 0.32;
                  pots.push({ x: px, y: ground(px, pz) + 0.02, z: pz, rot: seed + du });
                }
              }
            }
          }
        }
      }
    }
  }
  // fili elettrici: due nastri sottili incrociati lungo una catenaria
  const wireC = new THREE.Color("#262626");
  const wtag: [number, number] = [-1000, -1000];
  for (const [ax, ay, az, bx, by, bz] of wires) {
    const N = 8, sag = 0.25 + 0.04 * Math.hypot(bx - ax, bz - az);
    const P = (t: number) => V(ax + (bx - ax) * t, ay + (by - ay) * t - sag * 4 * t * (1 - t), az + (bz - az) * t);
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
    const side = V(-dz / l, 0, dx / l), w = 0.018;
    for (let i = 0; i < N; i++) {
      const A = P(i / N), B = P((i + 1) / N);
      const up = V(0, w, 0), sd = side.clone().multiplyScalar(w);
      fb.quad(A.clone().sub(up), B.clone().sub(up), B.clone().add(up), A.clone().add(up), side, [wireC, wireC, wireC, wireC], wtag, [0, 0, 0, 0], 1, 0, 1);
      fb.quad(A.clone().sub(sd), B.clone().sub(sd), B.clone().add(sd), A.clone().add(sd), UP, [wireC, wireC, wireC, wireC], wtag, [0, 0, 0, 0], 1, 0, 1);
    }
  }
  return { geometry: fb.build(), balconies, pots };
}

/**
 * Materiale degli edifici: Lambert con facciate disegnate nello shader
 * (nessuna texture). Dettagli con bordi sfumati di un pixel e dissolti con la distanza.
 */
export function createBuildingMaterial(detailDist = 230): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const F = FLOOR_H.toFixed(1);
  const D1 = detailDist.toFixed(1), D0 = (detailDist * 0.55).toFixed(1);
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec2 aTag;
attribute vec4 aFac;
varying vec3 vWPos;
varying vec3 vNrm;
varying vec2 vTagV;
varying vec4 vFac;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vWPos = position;
vNrm = normal;
vTagV = aTag;
vFac = aFac;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWPos;
varying vec3 vNrm;
varying vec2 vTagV;
varying vec4 vFac;
${NOISE_GLSL}
${IHASH_GLSL}
vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
// rettangolo centrato: |x| < hx, y tra y0 e y1
float rect(float x, float hx, float y, float y0, float y1, float wu, float wy) {
  return band(-hx, hx, x, wu) * band(y0, y1, y, wy);
}
// stecche orizzontali (persiane, saracinesche); da lontano un tono medio
float slats(float y, float period, float wy) {
  float f = fract(y / period);
  float s = 0.78 + 0.22 * smoothstep(0.35, 0.65, f);
  return mix(s, 0.89, smoothstep(0.25, 0.6, wy / period));
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  vec3 n = normalize(vNrm);
  float y = vWPos.y - vTagV.x;      // quota sopra il suolo dell'edificio
  float top = vTagV.y - vTagV.x;    // quota del tetto della casa
  float dist = length(vViewPosition);
  if (abs(n.y) < 0.5) {
    vec2 p = vec2(vWPos.x * n.z - vWPos.z * n.x, vWPos.y);  // coordinate sulla parete
    float fwp = fwidth(p.x * 5.0);
    float grain = mix(vnoise(p * 5.0) * 0.5 + vnoise(p * 13.0) * 0.5, 0.5, smoothstep(0.4, 1.2, fwp));
    vec3 c = diffuseColor.rgb;
    c *= 0.93 + 0.12 * grain;
    c *= 0.93 + 0.12 * fbm2(p * 0.3);
    float kind = vFac.w;
    if (kind < 0.5 && y > -0.5 && top > 2.5 && dist < ${D1}) {
      float fade = 1.0 - smoothstep(${D0}, ${D1}, dist);
      float u = vFac.x, L = vFac.y, seed = vFac.z;
      float ncol = max(1.0, floor(L / 3.0));
      float cw = L / ncol;
      float col = clamp(floor(u / cw), 0.0, ncol - 1.0);
      float cx = u - (col + 0.5) * cw;              // metri dal centro della colonna
      float fl = floor(y / ${F});
      float fy = y - fl * ${F};
      float wu = fwidth(u) * 0.8 + 1e-4, wy = fwidth(y) * 0.8 + 1e-4;
      // colori della casa
      float hs = ih(seed, 0.0, 0.0);
      vec3 shutter = hs < 0.4 ? srgb(vec3(0.25, 0.42, 0.30)) : hs < 0.65 ? srgb(vec3(0.42, 0.29, 0.19)) : hs < 0.85 ? srgb(vec3(0.25, 0.42, 0.44)) : srgb(vec3(0.80, 0.78, 0.72));
      vec3 frameC = mix(c, srgb(vec3(0.93, 0.91, 0.86)), 0.6);
      vec3 glass = srgb(vec3(0.10, 0.12, 0.14)) + srgb(vec3(0.20, 0.24, 0.28)) * smoothstep(0.4, 2.6, fy) * 0.5;
      vec3 outC = c;
      if (fl < 0.5) {
        // zoccolo in pietra su alcune case
        if (ih(seed, 0.0, 2.0) > 0.55) outC = mix(outC, srgb(vec3(0.62, 0.58, 0.52)) * (0.9 + 0.15 * grain), band(-1.0, 0.85, y, wy));
        float t = ih(seed, col, 1.0);
        float hw = min(cw * 0.5 - 0.25, 1.2);
        if (t < 0.22) {
          // saracinesca: metallo grigio a stecche, cornice in pietra
          float fr = rect(cx, hw + 0.14, fy, 0.0, 2.64, wu, wy);
          float sh = rect(cx, hw, fy, 0.0, 2.5, wu, wy);
          vec3 metal = srgb(vec3(0.56, 0.57, 0.56)) * slats(fy, 0.09, wy) * (0.9 + 0.15 * vnoise(p * 3.0));
          outC = mix(outC, frameC, fr * 0.8);
          outC = mix(outC, metal, sh);
        } else if (t < 0.45) {
          // portone in legno a due ante con cornice
          float fr = rect(cx, 0.8, fy, 0.0, 2.85, wu, wy);
          float dr = rect(cx, 0.65, fy, 0.0, 2.7, wu, wy);
          vec3 wood = (ih(seed, col, 9.0) < 0.5 ? srgb(vec3(0.36, 0.22, 0.13)) : srgb(vec3(0.22, 0.30, 0.25))) * (0.85 + 0.25 * vnoise(vec2(cx * 2.0, fy * 25.0)));
          float panel = 1.0 - 0.25 * (band(-0.03, 0.03, cx, wu) + band(0.08, 0.12, abs(abs(cx) - 0.33), wu) * band(0.3, 2.4, fy, wy) * 0.5);
          outC = mix(outC, frameC, fr * 0.9);
          outC = mix(outC, wood * panel, dr);
        } else if (t < 0.62) {
          // vetrina con insegna
          float fr = rect(cx, hw + 0.08, fy, 0.3, 2.68, wu, wy);
          float gl = rect(cx, hw, fy, 0.38, 2.6, wu, wy);
          vec3 shop = srgb(vec3(0.16, 0.19, 0.21)) + srgb(vec3(0.35, 0.33, 0.28)) * (0.3 + 0.3 * vnoise(vec2(cx * 1.5, fy * 0.7)));
          outC = mix(outC, srgb(vec3(0.20, 0.20, 0.21)), fr);
          outC = mix(outC, shop, gl);
          float hs2 = ih(seed, col, 10.0);
          if (hs2 < 0.6) {
            vec3 sign = hs2 < 0.2 ? srgb(vec3(0.70, 0.18, 0.14)) : hs2 < 0.4 ? srgb(vec3(0.16, 0.36, 0.58)) : srgb(vec3(0.20, 0.45, 0.25));
            outC = mix(outC, sign, rect(cx, hw, fy, 2.78, 3.08, wu, wy));
          }
        } else if (t < 0.86) {
          // finestrella con grata
          float fr = rect(cx, 0.62, fy, 0.88, 2.32, wu, wy);
          float gl = rect(cx, 0.5, fy, 1.0, 2.2, wu, wy);
          float bars = (1.0 - smoothstep(0.02, 0.02 + wu, abs(fract(cx / 0.18 + 0.5) - 0.5) * 0.18)) * (1.0 - smoothstep(0.3, 0.8, wu / 0.18));
          outC = mix(outC, frameC, fr * 0.85);
          outC = mix(outC, mix(glass, srgb(vec3(0.12, 0.12, 0.12)), bars * 0.8), gl);
        }
      } else if (fl * ${F} + 2.6 < top - 0.4) {
        // piani alti: finestre (o porte-finestre sui balconi) con cornice, davanzale e persiane
        bool balc = ih(seed, col, fl * 8.0 + 6.0) < (fl < 1.5 ? 0.34 : 0.17);
        float y0 = balc ? 0.1 : 0.95, y1 = 2.55, hw = 0.55;
        if (ih(seed, 0.0, 3.0) > 0.25) outC = mix(outC, frameC, rect(cx, hw + 0.13, fy, y0 - (balc ? 0.0 : 0.13), y1 + 0.13, wu, wy));
        if (!balc) outC = mix(outC, srgb(vec3(0.88, 0.86, 0.80)), rect(cx, hw + 0.2, fy, y0 - 0.14, y0, wu, wy));
        float st = ih(seed, col, fl * 8.0 + 4.0);       // 0 aperta, 1 chiusa, 2 socchiusa
        float state = st < 0.38 ? 0.0 : st < 0.72 ? 1.0 : 2.0;
        float open = rect(cx, hw, fy, y0, y1, wu, wy);
        vec3 inside = glass;
        // telaio bianco a croce
        inside = mix(inside, srgb(vec3(0.85, 0.84, 0.80)), clamp(band(-0.03, 0.03, cx, wu) + band(y1 - 0.62, y1 - 0.57, fy, wy), 0.0, 1.0) * 0.8);
        vec3 leaf = shutter * slats(fy, 0.075, wy) * (0.9 + 0.12 * grain);
        if (state > 0.5) {
          float closedPart = state > 1.5 ? step(cx, 0.0) : 1.0;   // socchiusa: un'anta chiusa
          float split = band(-0.015, 0.015, cx, wu);
          inside = mix(inside, leaf * (1.0 - 0.4 * split), closedPart);
        }
        outC = mix(outC, inside, open);
        // ante aperte appoggiate al muro ai lati
        float leftLeaf = rect(cx + hw + 0.3, 0.28, fy, y0, y1, wu, wy);
        float rightLeaf = rect(cx - hw - 0.3, 0.28, fy, y0, y1, wu, wy);
        float side = state < 0.5 ? leftLeaf + rightLeaf : state > 1.5 ? rightLeaf : 0.0;
        outC = mix(outC, leaf * 0.92, clamp(side, 0.0, 1.0));
        // colature sotto il davanzale
        if (!balc) {
          float streak = band(-0.45, 0.45, cx, wu) * smoothstep(0.0, 0.95, fy) * (1.0 - step(0.95, fy));
          outC *= 1.0 - 0.10 * streak * vnoise(vec2(cx * 7.0, y * 0.9));
        }
      }
      c = mix(c, outC, fade);
    }
    // sporco in basso: umidità e schizzi
    float dirt = (1.0 - smoothstep(0.0, 1.6 + 1.2 * fbm2(p * 0.6), y)) * (0.35 + 0.25 * vnoise(p * 2.0));
    c = mix(c, c * vec3(0.62, 0.58, 0.52), clamp(dirt, 0.0, 1.0) * step(-0.5, y));
    diffuseColor.rgb = c;
  } else if (n.y > 0.5) {
    diffuseColor.rgb *= 0.92 + 0.14 * vnoise(vWPos.xz * 0.7);
  }
}`);
  };
  return mat;
}
