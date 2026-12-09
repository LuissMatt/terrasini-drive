import earcut from "earcut";
import * as THREE from "three";
import { ATLAS } from "./facadeAtlas";
import { NIGHT, NOISE_GLSL } from "./noise";
import { color } from "./palette";
import type { Building, Fence, Ring, Road, Vec2 } from "./types";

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

/** Riquadro dell'atlas per il piano terra (stessa regola dello shader). -1 = muro pieno. */
export function groundTile(seed: number, col: number, main: boolean): number {
  const r = ihash(seed, col, 1), k = ihash(seed, col, 12);
  if (main) return r < 0.5 ? 24 + Math.floor(k * 8) : r < 0.62 ? 21 : r < 0.8 ? (k < 0.6 ? 16 : 17) : r < 0.92 ? 18 : 22;
  return r < 0.25 ? (k < 0.6 ? 16 : 17) : r < 0.45 ? (k < 0.4 ? 18 : k < 0.7 ? 19 : 23) : r < 0.7 ? 20 : r < 0.8 ? 22 : r < 0.86 ? 24 + Math.floor(k * 8) : -1;
}
const TILES_GLSL = /* glsl */ `
float upperTile(float seed, float col, float fl, bool balc) {
  float style = floor(ih(seed, 0.0, 0.0) * 5.0);   // 0 verdi, 1 marroni, 2 azzurre, 3 tapparelle, 4 moderne
  if (balc) return style < 0.5 ? 11.0 : style < 1.5 ? 12.0 : style < 2.5 ? 11.0 : 13.0;
  float r = ih(seed, col, fl * 8.0 + 4.0);
  float q = ih(seed, col, 17.0);
  if (q < 0.06) return -1.0;
  if (q < 0.12) return 14.0;
  if (q < 0.17 && style < 1.5) return 15.0;
  if (style < 0.5) return r < 0.4 ? 0.0 : r < 0.75 ? 1.0 : 2.0;
  if (style < 1.5) return r < 0.4 ? 3.0 : r < 0.75 ? 4.0 : 5.0;
  if (style < 2.5) return r < 0.5 ? 6.0 : 7.0;
  if (style < 3.5) return r < 0.6 ? 8.0 : r < 0.85 ? 9.0 : 10.0;
  return 10.0;
}
float groundTile(float seed, float col, bool mainSt) {
  float r = ih(seed, col, 1.0), k = ih(seed, col, 12.0);
  if (mainSt) return r < 0.5 ? 24.0 + floor(k * 8.0) : r < 0.62 ? 21.0 : r < 0.8 ? (k < 0.6 ? 16.0 : 17.0) : r < 0.92 ? 18.0 : 22.0;
  return r < 0.25 ? (k < 0.6 ? 16.0 : 17.0) : r < 0.45 ? (k < 0.4 ? 18.0 : k < 0.7 ? 19.0 : 23.0) : r < 0.7 ? 20.0 : r < 0.8 ? 22.0 : r < 0.86 ? 24.0 + floor(k * 8.0) : -1.0;
}`;

/** Vie principali: piano terra con negozi. */
function isMainStreet(r: Road): boolean {
  if (r.look?.shops === false) return false;
  if (!r.drivable) return r.kind === "pedestrian";
  return r.kind === "primary" || r.kind === "secondary" || r.kind === "tertiary" || /^(Corso|Via Roma|Piazza)/.test(r.name ?? "");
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

// ───────────────────────────── Stili ricostruiti dalle foto ─────────────────────────────
// Tipi di superficie (aFac.w) usati qui, disegnati nello shader:
// 3 loggia ad archi, 4 telaio in cemento con mattoni, 5 sbarre (ringhiere: il resto si scarta),
// 6 pietra a blocchi, 7 lamiera ondulata.
const K_LOGGIA = 3, K_BRICK = 4, K_BARS = 5, K_STONE = 6, K_SHEET = 7;
const SETBACK = 1.5;
const RED_RAIL = "#9a2f25";

type FB = FacadeBuilder;
const V3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Parete verticale da p0 a p1 tra le quote ya e yb, rivolta verso n; u va da 0 a L lungo la parete. */
function wallQuad(fb: FB, p0: Vec2, p1: Vec2, ya: number, yb: number, n: THREE.Vector3, k: THREE.Color, tag: [number, number], kind: number, seed: number, u0 = 0): void {
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  fb.quad(V3(p0[0], ya, p0[1]), V3(p1[0], ya, p1[1]), V3(p1[0], yb, p1[1]), V3(p0[0], yb, p0[1]), n, [k, k, k, k], tag, [u0, u0 + L, u0 + L, u0], L, seed, kind);
}

/** Parallelepipedo verticale centrato in c, lati w (lungo dir) × d, tra ya e yb (con il coperchio). */
function boxQuads(fb: FB, c: Vec2, dir: Vec2, w: number, d: number, ya: number, yb: number, k: THREE.Color, kind: number, seed: number): void {
  const t: Vec2 = dir, n: Vec2 = [t[1], -t[0]];
  const P = (a: number, b: number): Vec2 => [c[0] + t[0] * a * w / 2 + n[0] * b * d / 2, c[1] + t[1] * a * w / 2 + n[1] * b * d / 2];
  const cs: Vec2[] = [P(-1, 1), P(1, 1), P(1, -1), P(-1, -1)];
  const tag: [number, number] = [ya, yb];
  for (let i = 0; i < 4; i++) {
    const a = cs[i]!, b = cs[(i + 1) % 4]!;
    const mx = (a[0] + b[0]) / 2 - c[0], mz = (a[1] + b[1]) / 2 - c[1], l = Math.hypot(mx, mz) || 1;
    wallQuad(fb, a, b, ya, yb, V3(mx / l, 0, mz / l), k, tag, kind, seed);
  }
  fb.quad(V3(cs[0]![0], yb, cs[0]![1]), V3(cs[1]![0], yb, cs[1]![1]), V3(cs[2]![0], yb, cs[2]![1]), V3(cs[3]![0], yb, cs[3]![1]), UP, [k, k, k, k], tag, [0, 0, 0, 0], 1, seed, 1);
}

/** Muro spesso lungo una polilinea: due facce, coperchio e testate. */
function thickWall(fb: FB, pts: Vec2[], th: number, h: number, ground: (x: number, z: number) => number, k: THREE.Color, kind: number, seed: number, capK = k): void {
  let u = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    if (L < 0.05) continue;
    const nx = dz / L * th / 2, nz = -dx / L * th / 2;
    const ga = ground(a[0], a[1]), gb = ground(b[0], b[1]);
    const g = Math.min(ga, gb) - 0.3, top = Math.max(ga, gb) + h;
    const tag: [number, number] = [Math.min(ga, gb), top];
    const n = V3(dz / L, 0, -dx / L), m = V3(-dz / L, 0, dx / L);
    wallQuad(fb, [a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], g, top, n, k, tag, kind, seed, u);
    wallQuad(fb, [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz], g, top, m, k, tag, kind, seed, u);
    fb.quad(V3(a[0] + nx, top, a[1] + nz), V3(b[0] + nx, top, b[1] + nz), V3(b[0] - nx, top, b[1] - nz), V3(a[0] - nx, top, a[1] - nz), UP, [capK, capK, capK, capK], tag, [0, 0, 0, 0], 1, seed, 1);
    if (i === 1) wallQuad(fb, [a[0] - nx, a[1] - nz], [a[0] + nx, a[1] + nz], g, top, V3(-dx / L, 0, -dz / L), k, tag, 1, seed);
    if (i === pts.length - 1) wallQuad(fb, [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], g, top, V3(dx / L, 0, dz / L), k, tag, 1, seed);
    u += L;
  }
}

/** Pannello sottile visibile dai due lati (ringhiere, lamiere) tra quota ya e ya + h sopra il terreno. */
function panel(fb: FB, pts: Vec2[], ya: number, h: number, ground: (x: number, z: number) => number, k: THREE.Color, kind: number, seed: number): void {
  let u = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
    if (L < 0.05) continue;
    const ga = ground(a[0], a[1]), gb = ground(b[0], b[1]);
    const y0 = Math.max(ga, gb) + ya;
    const tag: [number, number] = [y0, y0 + h];
    wallQuad(fb, a, b, y0, y0 + h, V3(dz / L, 0, -dx / L), k, tag, kind, seed, u);
    wallQuad(fb, b, a, y0, y0 + h, V3(-dz / L, 0, dx / L), k, tag, kind, seed, u);
    u += L;
  }
}

/** Punti ogni `step` m lungo una polilinea (estremi inclusi), con la direzione locale. */
function alongLine(pts: Vec2[], step: number): { p: Vec2; d: Vec2 }[] {
  const out: { p: Vec2; d: Vec2 }[] = [];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-6) continue;
    const d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    for (let s = carry; s <= L; s += step) out.push({ p: [a[0] + d[0] * s, a[1] + d[1] * s], d });
    carry = step - ((L - carry) % step);
    if (i === pts.length - 1 && carry < step - 0.3) out.push({ p: b, d });
  }
  return out;
}

/** Intonaci dei muri di cinta delle ville. */
const VILLA_WALLS = ["#ece4d4", "#e3b9a0", "#efe9de", "#dcc39a", "#e8cfb0", "#d9a58c", "#f2ede2"].map((c) => new THREE.Color(c));

const FENCE_COLORS = {
  white: new THREE.Color("#ece8de"),
  cap: new THREE.Color("#d9d4c8"),
  red: new THREE.Color(RED_RAIL),
  stone: new THREE.Color("#cfb68e"),
  oldStone: new THREE.Color("#b9ad94"),
  iron: new THREE.Color("#222222"),
  concrete: new THREE.Color("#b6b2a8"),
  sheet: new THREE.Color("#8d9599"),
  rust: new THREE.Color("#6b4a35"),
  wood: new THREE.Color("#7a6248"),
  tiles: new THREE.Color("#a58472"),
  cotto: new THREE.Color("#b5603f"),
  steel: new THREE.Color("#a9adae"),
};

/** Recinzioni e muretti di confine. */
function buildFences(fb: FB, fences: Fence[], ground: (x: number, z: number) => number): void {
  const C = FENCE_COLORS;
  fences.forEach((f, i) => {
    const seed = (i * 37 + 11) % 1009;
    const pts = f.points;
    switch (f.kind) {
      case "muro-ringhiera-rossa":
        thickWall(fb, pts, 0.25, 0.95, ground, C.white, 1, seed, C.cap);
        panel(fb, pts, 0.95, 1.05, ground, C.red, K_BARS, seed);
        break;
      case "cancello-rosso":
        thickWall(fb, pts, 0.25, 0.12, ground, C.white, 1, seed);
        panel(fb, pts, 0.12, 1.9, ground, C.red, K_SHEET, seed);
        for (const p of [pts[0]!, pts[pts.length - 1]!]) {
          const d = pts[1]![0] - pts[0]![0], e = pts[1]![1] - pts[0]![1], l = Math.hypot(d, e) || 1;
          boxQuads(fb, p, [d / l, e / l], 0.4, 0.4, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 2.2, C.white, 1, seed);
        }
        break;
      case "pietra-cancellata":
        thickWall(fb, pts, 0.35, 0.85, ground, C.stone, K_STONE, seed, C.cap);
        panel(fb, pts, 0.85, 1.0, ground, C.iron, K_BARS, seed + 1);
        for (const { p, d } of alongLine(pts, 3.2)) boxQuads(fb, p, d, 0.5, 0.5, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 2.05, C.stone, K_STONE, seed);
        break;
      case "muro-pietra":
        thickWall(fb, pts, 0.5, 1.25, ground, C.oldStone, K_STONE, seed + 2);
        break;
      case "muretto-cemento":
        thickWall(fb, pts, 0.3, 0.75, ground, C.concrete, 1, seed);
        break;
      case "lamiera":
        panel(fb, pts, -0.1, 2.1, ground, C.sheet, K_SHEET, seed);
        for (const p of [pts[0]!, pts[pts.length - 1]!]) {
          const d = pts[1]![0] - pts[0]![0], e = pts[1]![1] - pts[0]![1], l = Math.hypot(d, e) || 1;
          boxQuads(fb, p, [d / l, e / l], 0.12, 0.12, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 2.2, C.iron, 1, seed);
        }
        break;
      case "ringhiera-tubolare": {
        // passeggiata rialzata di un cordolo: la ringhiera parte da lì; montanti ogni 2,4 m, due correnti
        const base = 0.3;
        for (const { p, d } of alongLine(pts, 2.4)) {
          const y = ground(p[0], p[1]) + base;
          boxQuads(fb, p, d, 0.06, 0.06, y - 0.4, y + 1.05, C.white, 1, seed);
        }
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1]!, b = pts[k]!, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (L < 0.05) continue;
          const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          const y = Math.max(ground(a[0], a[1]), ground(b[0], b[1])) + base;
          for (const h of [0.5, 1.0]) boxQuads(fb, mid, d, L + 0.04, 0.05, y + h, y + h + 0.05, C.white, 1, seed);
        }
        break;
      }
      case "rete-paletti": {
        // paletti di legno storti ogni 2,6 m e tre fili
        for (const { p, d } of alongLine(pts, 2.6)) {
          const y = ground(p[0], p[1]);
          const lean = Math.sin(p[0] * 3.1 + p[1] * 1.7) * 0.06;
          boxQuads(fb, [p[0] + d[1] * lean, p[1] - d[0] * lean], d, 0.1, 0.1, y - 0.3, y + 1.35 + lean, C.wood, 1, seed);
        }
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1]!, b = pts[k]!, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (L < 0.05) continue;
          const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          const y = (ground(a[0], a[1]) + ground(b[0], b[1])) / 2;
          for (const h of [0.45, 0.85, 1.2]) boxQuads(fb, mid, d, L, 0.015, y + h, y + h + 0.015, C.iron, 1, seed);
        }
        break;
      }
      case "muro-cancellata": {
        // un colore d'intonaco per proprietà (ogni recinzione è un lotto)
        const k = VILLA_WALLS[seed % VILLA_WALLS.length]!;
        thickWall(fb, pts, 0.28, 0.85, ground, k, 1, seed, C.cap);
        panel(fb, pts, 0.85, 0.95, ground, C.iron, K_BARS, seed + 1);
        for (const { p, d } of alongLine(pts, 3.4)) boxQuads(fb, p, d, 0.42, 0.42, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 1.95, k, 1, seed);
        break;
      }
      case "cancello-ferro": {
        thickWall(fb, pts, 0.2, 0.08, ground, C.cap, 1, seed);
        panel(fb, pts, 0.08, 1.75, ground, C.iron, K_BARS, seed + 2);
        const k = VILLA_WALLS[seed % VILLA_WALLS.length]!;
        for (const p of [pts[0]!, pts[pts.length - 1]!]) {
          const d: Vec2 = [pts[pts.length - 1]![0] - pts[0]![0], pts[pts.length - 1]![1] - pts[0]![1]];
          const L = Math.hypot(d[0], d[1]) || 1;
          boxQuads(fb, p, [d[0] / L, d[1] / L], 0.5, 0.5, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 2.15, k, 1, seed);
        }
        break;
      }
      case "muro-rivestito":
        // muretto con rivestimento a piastrelle e copertina in cotto (foto: lato monte del lungomare)
        thickWall(fb, pts, 0.35, 1.35, ground, C.tiles, K_STONE, seed + 3, C.cotto);
        break;
      case "guardrail": {
        // paletti zincati ogni 2 m e la lama a doppia onda tra 0,45 e 0,8 m
        for (const { p, d } of alongLine(pts, 2)) {
          const y = ground(p[0], p[1]);
          boxQuads(fb, p, d, 0.1, 0.12, y - 0.3, y + 0.75, C.steel, 1, seed);
        }
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1]!, b = pts[k]!, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (L < 0.05) continue;
          const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          const y = (ground(a[0], a[1]) + ground(b[0], b[1])) / 2;
          boxQuads(fb, mid, d, L + 0.05, 0.06, y + 0.45, y + 0.8, C.steel, 1, seed);
        }
        break;
      }
      case "paletti":
        for (const p of [pts[0]!, pts[pts.length - 1]!]) boxQuads(fb, p, [1, 0], 0.16, 0.16, ground(p[0], p[1]) - 0.3, ground(p[0], p[1]) + 1.9, C.rust, 1, seed);
        break;
    }
  });
}

/**
 * Palazzina a gradoni con logge ad arco (stile "loggia"): ogni piano arretra di SETBACK m sul lato
 * che guarda verso `front`; davanti a ogni piano resta una terrazza con la ringhiera rossa.
 */
function buildLoggia(fb: FB, b: Building, g: number, y0: number, wall: THREE.Color, roofC: THREE.Color): void {
  const f = b.front ?? [0, 0];
  const ring = b.outline, N = ring.length;
  const nF = Math.max(2, Math.round(b.height / FLOOR_H));
  const top = g + nF * FLOOR_H;
  const seed = Math.abs(b.id) % 1009;
  const faces = ring.map((a, i) => {
    const c = ring[(i + 1) % N]!, l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
    return ((c[1] - a[1]) / l) * f[0] + (-(c[0] - a[0]) / l) * f[1] > 0.7;
  });
  const moves = ring.map((_, i) => faces[i] || faces[(i + N - 1) % N]);
  const ringAt = (k: number): Ring => ring.map((p, i) => (moves[i] ? [p[0] - f[0] * SETBACK * k, p[1] - f[1] * SETBACK * k] : p));
  const red = color(RED_RAIL);
  const corn = wall.clone().lerp(WHITE, 0.3);
  const shade = corn.clone().multiplyScalar(0.7);
  const tag: [number, number] = [g, top];
  for (let k = 0; k < nF; k++) {
    const r = ringAt(Math.max(0, k));
    const ya = k === 0 ? y0 : g + k * FLOOR_H, yb = g + (k + 1) * FLOOR_H;
    for (let i = 0; i < N; i++) {
      const a = r[i]!, c = r[(i + 1) % N]!;
      const dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 1e-3) continue;
      const n = V3(dz / L, 0, -dx / L);
      const front = faces[i]!;
      // facciata: base scura per l'occlusione al piede del muro del piano terra
      if (k === 0) {
        const aoTop = g + 1.4, dark = wall.clone().multiplyScalar(0.6);
        fb.quad(V3(a[0], ya, a[1]), V3(c[0], ya, c[1]), V3(c[0], aoTop, c[1]), V3(a[0], aoTop, a[1]), n, [dark, dark, wall, wall], tag, [0, L, L, 0], L, seed, front ? K_LOGGIA : 1);
        wallQuad(fb, a, c, aoTop, yb, n, wall, tag, front ? K_LOGGIA : 1, seed);
      } else {
        wallQuad(fb, a, c, ya, yb, n, wall, tag, front ? K_LOGGIA : 1, seed);
      }
      if (!front) continue;
      // solaio in vista: fascia bianca che sporge sopra le aperture
      const ox = n.x * 0.18, oz = n.z * 0.18;
      const y1 = yb - 0.05, y2 = yb + 0.22;
      fb.quad(V3(a[0], y1, a[1]), V3(a[0] + ox, y1, a[1] + oz), V3(c[0] + ox, y1, c[1] + oz), V3(c[0], y1, c[1]), DOWN, [shade, shade, shade, shade], tag, [0, 0, 0, 0], 1, seed, 1);
      fb.quad(V3(a[0] + ox, y1, a[1] + oz), V3(c[0] + ox, y1, c[1] + oz), V3(c[0] + ox, y2, c[1] + oz), V3(a[0] + ox, y2, a[1] + oz), n, [corn, corn, corn, corn], tag, [0, 0, 0, 0], 1, seed, 1);
      // ringhiera rossa sul bordo della terrazza (o del tetto) davanti al piano superiore
      const railTag: [number, number] = [yb + 0.22, yb + 1.15];
      const ra: Vec2 = [a[0] + n.x * 0.1, a[1] + n.z * 0.1], rc: Vec2 = [c[0] + n.x * 0.1, c[1] + n.z * 0.1];
      wallQuad(fb, ra, rc, yb + 0.22, yb + 1.15, n, red, railTag, K_BARS, seed);
      wallQuad(fb, rc, ra, yb + 0.22, yb + 1.15, n.clone().negate(), red, railTag, K_BARS, seed);
    }
    // terrazza / tetto del piano
    fb.roof(r, undefined, yb, roofC, [g, top]);
  }
}

/** Scheletro in cemento: pilastri lungo il contorno, solai a ogni piano, ferri che spuntano in cima. */
function buildSkeleton(fb: FB, b: Building, g: number, y0: number, k: THREE.Color): void {
  const nF = Math.max(1, Math.round(b.height / FLOOR_H));
  const seed = Math.abs(b.id) % 1009;
  const ring = b.outline;
  const inset: Ring = ring.map((p) => {
    const c = b.outline.reduce((s, q) => [s[0] + q[0] / ring.length, s[1] + q[1] / ring.length], [0, 0]);
    const dx = c[0] - p[0], dz = c[1] - p[1], l = Math.hypot(dx, dz) || 1;
    return [p[0] + (dx / l) * 0.2, p[1] + (dz / l) * 0.2];
  });
  const dark = k.clone().multiplyScalar(0.78);
  for (const { p, d } of alongLine([...inset, inset[0]!], 4.2)) boxQuads(fb, p, d, 0.3, 0.3, y0, g + nF * FLOOR_H + 0.6, k, 1, seed);
  for (let fl = 1; fl <= nF; fl++) {
    const y = g + fl * FLOOR_H;
    fb.roof(ring, undefined, y, k, [g, y]);
    // intradosso del solaio (si vede dalla strada) e bordo
    const flat: number[] = [];
    for (const p of ring) flat.push(p[0], p[1]);
    const idx = earcut(flat, undefined, 2);
    for (let i = 0; i < idx.length; i += 3) {
      const A = V3(flat[idx[i]! * 2]!, y - 0.25, flat[idx[i]! * 2 + 1]!);
      const B = V3(flat[idx[i + 1]! * 2]!, y - 0.25, flat[idx[i + 1]! * 2 + 1]!);
      const Cc = V3(flat[idx[i + 2]! * 2]!, y - 0.25, flat[idx[i + 2]! * 2 + 1]!);
      fb.quad(A, B, Cc, Cc, DOWN, [dark, dark, dark, dark], [g, y], [0, 0, 0, 0], 1, seed, 1);
    }
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
      const dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz) || 1;
      wallQuad(fb, a, c, y - 0.25, y, V3(dz / L, 0, -dx / L), k, [g, y], 1, seed);
    }
  }
}

/** Tetto a padiglione in tegole sul rettangolo orientato che contiene la sagoma, con gronda e sottogronda. */
function buildHipRoof(fb: FB, b: Building, y: number, k: THREE.Color, wall: THREE.Color): void {
  const ring = b.outline;
  let best = 0, bl = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
    const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (l > bl) { bl = l; best = i; }
  }
  const a0 = ring[best]!, a1 = ring[(best + 1) % ring.length]!;
  let t: Vec2 = [(a1[0] - a0[0]) / bl, (a1[1] - a0[1]) / bl];
  let n: Vec2 = [-t[1], t[0]];
  let s0 = Infinity, s1 = -Infinity, d0 = Infinity, d1 = -Infinity;
  for (const p of ring) {
    const s = p[0] * t[0] + p[1] * t[1], d = p[0] * n[0] + p[1] * n[1];
    s0 = Math.min(s0, s); s1 = Math.max(s1, s); d0 = Math.min(d0, d); d1 = Math.max(d1, d);
  }
  const OV = 0.45;
  s0 -= OV; s1 += OV; d0 -= OV; d1 += OV;
  if (s1 - s0 < d1 - d0) { [t, n] = [n, t]; [s0, s1, d0, d1] = [d0, d1, s0, s1]; }
  const P = (s: number, d: number, h: number) => V3(t[0] * s + n[0] * d, h, t[1] * s + n[1] * d);
  const B = (d1 - d0) / 2, sm = (s0 + s1) / 2, dm = (d0 + d1) / 2;
  const H = B * 0.5;
  const ye = y - 0.15;
  const c00 = P(s0, d0, ye), c10 = P(s1, d0, ye), c11 = P(s1, d1, ye), c01 = P(s0, d1, ye);
  const r0 = P(Math.min(sm, s0 + B), dm, ye + H), r1 = P(Math.max(sm, s1 - B), dm, ye + H);
  const tag: [number, number] = [y, y + H];
  const seed = Math.abs(b.id) % 1009;
  const face = (A: THREE.Vector3, Bv: THREE.Vector3, Cv: THREE.Vector3, D: THREE.Vector3) => {
    const nn = new THREE.Vector3().subVectors(Bv, A).cross(new THREE.Vector3().subVectors(Cv, A)).normalize();
    if (nn.y < 0) nn.negate();
    fb.quad(A, Bv, Cv, D, nn, [k, k, k, k], tag, [0, 0, 0, 0], 1, seed, 1);
  };
  face(c00, c10, r1, r0);
  face(c11, c01, r0, r1);
  face(c10, c11, r1, r1);
  face(c01, c00, r0, r0);
  const soffit = wall.clone().multiplyScalar(0.8);
  fb.quad(c00, c10, c11, c01, DOWN, [soffit, soffit, soffit, soffit], tag, [0, 0, 0, 0], 1, seed, 1);
  // bordo della gronda
  const e = 0.15;
  for (const [A, Bv] of [[c00, c10], [c10, c11], [c11, c01], [c01, c00]] as const) {
    const ctr = P(sm, dm, ye);
    const mx = (A.x + Bv.x) / 2 - ctr.x, mz = (A.z + Bv.z) / 2 - ctr.z, l = Math.hypot(mx, mz) || 1;
    fb.quad(A.clone(), Bv.clone(), V3(Bv.x, Bv.y + e, Bv.z), V3(A.x, A.y + e, A.z), V3(mx / l, 0, mz / l), [k, k, k, k], tag, [0, 0, 0, 0], 1, seed, 1);
  }
}

// Chiesa (stile "chiesa"): superfici disegnate nello shader con tipi 8 (facciata), 9 (fusto del campanile), 10 (cella campanaria).
const K_FACADE = 8, K_TOWER = 9, K_BELFRY = 10;

/**
 * Chiesa madre barocca: facciata in pietra a due ordini con timpano, due campanili ai lati
 * (fusto con orologio, cella campanaria ad archi, cupolino) e navata con tetto a capanna.
 * La facciata sta sul lato della sagoma che guarda verso `front`.
 */
function buildChurch(fb: FB, b: Building, g: number, y0: number, stone: THREE.Color, roofC: THREE.Color): void {
  const f = b.front ?? [0, -1];
  const ring = b.outline, N = ring.length;
  const seed = Math.abs(b.id) % 1009;
  // lato della facciata: quello con la normale più vicina a `front`
  let fi = 0, fbest = -2;
  for (let i = 0; i < N; i++) {
    const a = ring[i]!, c = ring[(i + 1) % N]!, l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
    const d = ((c[1] - a[1]) / l) * f[0] + (-(c[0] - a[0]) / l) * f[1];
    if (d > fbest) { fbest = d; fi = i; }
  }
  const A = ring[fi]!, B = ring[(fi + 1) % N]!;
  const W = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const t: Vec2 = [(B[0] - A[0]) / W, (B[1] - A[1]) / W];
  const n: Vec2 = [t[1], -t[0]]; // verso la piazza
  /** Punto: s lungo la facciata da A, d in avanti (verso la piazza; negativo = dentro). */
  const P = (s: number, d: number): Vec2 => [A[0] + t[0] * s + n[0] * d, A[1] + t[1] * s + n[1] * d];
  const NV = V3(n[0], 0, n[1]);
  const light = stone.clone().lerp(WHITE, 0.18);
  const shade = stone.clone().multiplyScalar(0.75);
  const darkStone = stone.clone().multiplyScalar(0.88);
  /** Parallelepipedo: s in [s0,s1], d in [d0,d1], quote assolute; `kind` sulle pareti, tag dal suolo. */
  const box = (s0: number, s1: number, d0: number, d1: number, ya: number, yb: number, k: THREE.Color, kind = 1, base = g): void => {
    const c = [P(s0, d1), P(s1, d1), P(s1, d0), P(s0, d0)];
    const ns = [NV, V3(t[0], 0, t[1]), NV.clone().negate(), V3(-t[0], 0, -t[1])];
    const tag: [number, number] = [base, yb];
    for (let i = 0; i < 4; i++) wallQuad(fb, c[i]!, c[(i + 1) % 4]!, ya, yb, ns[i]!, k, tag, kind, seed);
    fb.quad(V3(c[0]![0], yb, c[0]![1]), V3(c[1]![0], yb, c[1]![1]), V3(c[2]![0], yb, c[2]![1]), V3(c[3]![0], yb, c[3]![1]), UP, [k, k, k, k], tag, [0, 0, 0, 0], 1, seed, 1);
    fb.quad(V3(c[0]![0], ya, c[0]![1]), V3(c[1]![0], ya, c[1]![1]), V3(c[2]![0], ya, c[2]![1]), V3(c[3]![0], ya, c[3]![1]), DOWN, [shade, shade, shade, shade], tag, [0, 0, 0, 0], 1, seed, 1);
  };
  /** Cupolino a spicchi (piramide schiacciata a 8 lati) centrato in (s, d). */
  const dome = (s: number, d: number, r: number, ya: number, yb: number, k: THREE.Color): void => {
    const c = P(s, d), top = V3(c[0], yb, c[1]);
    for (let i = 0; i < 8; i++) {
      const a0 = (i / 8) * Math.PI * 2, a1 = ((i + 1) / 8) * Math.PI * 2;
      const p0 = V3(c[0] + Math.cos(a0) * r, ya, c[1] + Math.sin(a0) * r), p1 = V3(c[0] + Math.cos(a1) * r, ya, c[1] + Math.sin(a1) * r);
      const mid = V3((p0.x + p1.x) / 2 - c[0], 0, (p0.z + p1.z) / 2 - c[1]).normalize();
      const nn = mid.multiplyScalar(yb - ya).setY(r).normalize();
      fb.quad(p0, p1, top, top, nn, [k, k, k, k], [ya, yb], [0, 0, 0, 0], 1, seed, 1);
    }
  };

  // proporzioni (dalle foto): campanili larghi ~1/5 della facciata
  const T = Math.min(5.4, W * 0.19);
  const H1 = 11, H2 = 17.5, HP = 21.5, HT = H2 + 0.8, HB = HT + 7.6;
  const sL = T, sR = W - T, mid = W / 2;
  // sagoma intera fino alla gronda della navata, lisce (fianchi e retro)
  let depth = 0;
  for (const p of ring) depth = Math.max(depth, -((p[0] - A[0]) * n[0] + (p[1] - A[1]) * n[1]));
  for (let i = 0; i < N; i++) {
    if (i === fi) continue;
    const a = ring[i]!, c = ring[(i + 1) % N]!, l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
    const nn = V3((c[1] - a[1]) / l, 0, -(c[0] - a[0]) / l);
    const dk = stone.clone().multiplyScalar(0.62);
    fb.quad(V3(a[0], y0, a[1]), V3(c[0], y0, c[1]), V3(c[0], g + 1.2, c[1]), V3(a[0], g + 1.2, a[1]), nn, [dk, dk, stone, stone], [g, g + b.height], [0, l, l, 0], l, seed, K_STONE);
    wallQuad(fb, a, c, g + 1.2, g + b.height, nn, stone, [g, g + b.height], 1, seed);
  }
  // tetto a capanna della navata (dietro la facciata), colmo lungo la profondità
  {
    const ye = g + b.height, yr = ye + Math.min(5, (sR - sL) * 0.28);
    const e0 = P(sL - 0.3, -1), e1 = P(sR + 0.3, -1), e2 = P(sR + 0.3, -depth - 0.3), e3 = P(sL - 0.3, -depth - 0.3);
    const r0 = P(mid, -1), r1 = P(mid, -depth - 0.3);
    const Vv = (p: Vec2, y: number) => V3(p[0], y, p[1]);
    const up = (a: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => { const v = new THREE.Vector3().subVectors(c, a).cross(new THREE.Vector3().subVectors(d, a)).normalize(); return v.y < 0 ? v.negate() : v; };
    const tag: [number, number] = [ye, yr];
    const q1 = [Vv(e0, ye), Vv(e3, ye), Vv(r1, yr), Vv(r0, yr)] as const;
    fb.quad(q1[0], q1[1], q1[2], q1[3], up(q1[0], q1[1], q1[2]), [roofC, roofC, roofC, roofC], tag, [0, 0, 0, 0], 1, seed, 1);
    const q2 = [Vv(e1, ye), Vv(e2, ye), Vv(r1, yr), Vv(r0, yr)] as const;
    fb.quad(q2[0], q2[1], q2[2], q2[3], up(q2[0], q2[1], q2[2]), [roofC, roofC, roofC, roofC], tag, [0, 0, 0, 0], 1, seed, 1);
    const back = NV.clone().negate();
    fb.quad(Vv(e3, ye), Vv(e2, ye), Vv(r1, yr), Vv(r1, yr), back, [stone, stone, stone, stone], tag, [0, 0, 0, 0], 1, seed, 1);
  }
  // corpo centrale della facciata: due ordini (porta, finestre, nicchia con la statua)
  box(sL, sR, -1.2, 0, y0, g + H2, stone, K_FACADE);
  // timpano triangolare con cornice
  {
    const a = P(sL - 0.2, 0.35), c = P(sR + 0.2, 0.35), m = P(mid, 0.35), ab = P(sL - 0.2, -1.2), cb = P(sR + 0.2, -1.2), mb = P(mid, -1.2);
    const ya = g + H2 + 0.8, yt = g + HP;
    fb.quad(V3(a[0], ya, a[1]), V3(c[0], ya, c[1]), V3(m[0], yt, m[1]), V3(m[0], yt, m[1]), NV, [stone, stone, light, light], [g, yt], [0, 0, 0, 0], 1, seed, 1);
    const slope = (p: Vec2, pb: Vec2) => {
      const v = new THREE.Vector3(m[0] - p[0], yt - ya, m[1] - p[1]).cross(new THREE.Vector3(pb[0] - p[0], 0, pb[1] - p[1])).normalize();
      if (v.y < 0) v.negate();
      fb.quad(V3(p[0], ya, p[1]), V3(m[0], yt, m[1]), V3(mb[0], yt, mb[1]), V3(pb[0], ya, pb[1]), v, [light, light, light, light], [g, yt], [0, 0, 0, 0], 1, seed, 1);
    };
    slope(a, ab); slope(c, cb);
    // croce in ferro sul colmo
    const cr = P(mid, -0.4);
    boxQuads(fb, cr, t, 0.14, 0.14, yt, yt + 2.6, FENCE_COLORS.iron, 1, seed);
    const cc = P(mid, -0.4);
    boxQuads(fb, cc, t, 1.3, 0.12, yt + 1.7, yt + 1.86, FENCE_COLORS.iron, 1, seed);
  }
  // trabeazioni: sopra il primo ordine e sotto il timpano, sporgenti, su tutta la larghezza
  box(-0.3, W + 0.3, -1.2, 0.55, g + H1, g + H1 + 0.9, light);
  box(sL - 0.3, sR + 0.3, -1.2, 0.5, g + H2, g + H2 + 0.8, light);
  // colonne e lesene: due coppie ai lati della porta (primo ordine), lesene più sottili sopra
  for (const off of [-4.4, -2.7, 2.7, 4.4]) {
    box(mid + off - 0.38, mid + off + 0.38, -0.2, 0.75, g + 0.9, g + H1, light);
    box(mid + off - 0.55, mid + off + 0.55, -0.2, 0.9, y0, g + 0.9, darkStone); // plinto
    box(mid + off - 0.3, mid + off + 0.3, -0.2, 0.4, g + H1 + 0.9, g + H2, light);
  }
  // statue sugli acroteri ai lati del timpano
  for (const s of [sL + 0.6, sR - 0.6]) box(s - 0.3, s + 0.3, -0.6, -0.1, g + H2 + 0.8, g + H2 + 2.6, light);
  // gradini davanti alla porta
  for (let k = 0; k < 3; k++) box(mid - 5 - k * 0.4, mid + 5 + k * 0.4, 0, 1.5 - k * 0.45, y0, g + 0.15 + (2 - k) * 0.17 - 0.2, light);
  // campanili
  for (const [s0, s1] of [[0, T], [W - T, W]] as const) {
    const sc = (s0 + s1) / 2;
    box(s0, s1, -T, 0.35, y0, g + H1, stone, K_TOWER);
    box(s0, s1, -T, 0.35, g + H1 + 0.9, g + H2, stone, K_TOWER);
    box(s0 - 0.25, s1 + 0.25, -T - 0.25, 0.6, g + H2, g + HT, light);
    const i = T * 0.12;
    box(s0 + i, s1 - i, -T + i, 0.35 - i, g + HT, g + HB, stone, K_BELFRY, g + HT);
    box(s0 + i - 0.2, s1 - i + 0.2, -T + i - 0.2, 0.35 - i + 0.2, g + HB, g + HB + 0.6, light);
    // vasi agli angoli della cella, tamburo e cupolino con lanterna
    const dc = (-T + 0.35) / 2;
    box(sc - T * 0.3, sc + T * 0.3, dc - T * 0.3, dc + T * 0.3, g + HB + 0.6, g + HB + 1.6, stone);
    dome(sc, dc, T * 0.4, g + HB + 1.6, g + HB + 4.4, stone);
    box(sc - 0.35, sc + 0.35, dc - 0.35, dc + 0.35, g + HB + 4.2, g + HB + 5.2, light);
    dome(sc, dc, 0.45, g + HB + 5.2, g + HB + 6.2, stone);
    for (const [a, c] of [[s0 + i, -T + i], [s1 - i, -T + i], [s0 + i, 0.35 - i], [s1 - i, 0.35 - i]] as const)
      box(a - 0.2, a + 0.2, c - 0.2, c + 0.2, g + HB + 0.6, g + HB + 1.5, light);
  }
}

/** Merlatura (merli squadrati) lungo il parapetto del tetto: stile "palazzo". */
function buildBattlements(fb: FB, b: Building, g: number, wall: THREE.Color): void {
  const seed = Math.abs(b.id) % 1009;
  const top = g + b.height + 0.9; // sopra il parapetto
  const k = wall.clone().lerp(WHITE, 0.2);
  const ring = b.outline;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
    const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (L < 1.5) continue;
    const d: Vec2 = [(c[0] - a[0]) / L, (c[1] - a[1]) / L], nIn: Vec2 = [-d[1], d[0]];
    const n = Math.floor(L / 1.2);
    for (let j = 0; j < n; j++) {
      const s = (j + 0.5) * (L / n);
      const p: Vec2 = [a[0] + d[0] * s + nIn[0] * 0.15, a[1] + d[1] * s + nIn[1] * 0.15];
      boxQuads(fb, p, d, 0.55, 0.3, top - 0.05, top + 0.6, k, 1, seed);
    }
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
export function buildBuildingsGeometry(
  buildings: Building[], ground: (x: number, z: number) => number = () => 0, wires: Wire[] = [], roads: Road[] = [],
  fences: Fence[] = [],
): BuildingsResult | null {
  const mains = roads.filter(isMainStreet);
  const onMain = (p: Vec2): boolean => mains.some((r) => {
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!, b = r.points[i]!;
      const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
      if (Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t) < r.width / 2 + 7) return true;
    }
    return false;
  });
  if (!buildings.length && !fences.length) return null;
  const fb = new FacadeBuilder();
  buildFences(fb, fences, ground);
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
    if (b.style === "loggia") { buildLoggia(fb, b, g, y0, base, roofC); continue; }
    if (b.style === "scheletro") { buildSkeleton(fb, b, g, y0, base); continue; }
    if (b.style === "chiesa") { buildChurch(fb, b, g, y0, base, roofC); continue; }
    if (b.style === "palazzo") buildBattlements(fb, b, g, base);
    const rustico = b.style === "rustico";
    if (b.style === "villa") buildHipRoof(fb, b, g + b.height, color(b.roof), base);
    const big = b.height >= 5;
    // altezza base: sui blocchi alti un piano in meno, che le singole case riguadagnano (0–2 piani)
    const Hb = b.height >= 9 && !b.part ? b.height - FLOOR_H : b.height;
    const tiled = roofC.r > roofC.g * 1.4 || b.style === "villa"; // tetto a tegole: niente parapetto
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
        const pieces = len < 12 || b.part ? 1 : Math.max(1, Math.round(len / houseW));
        const L = len / pieces;
        for (let k = 0; k < pieces; k++, segIdx++) {
          let seed = (Math.abs(b.id) * 7 + segIdx * 97) % 1009;
          // persiane forzate (scene): il primo seme vicino che nello shader dà lo stile voluto
          if (b.shutters !== undefined) for (let tries = 0; tries < 200 && Math.floor(ihash(seed, 0, 0) * 5) !== b.shutters; tries++) seed = (seed + 1) % 1009;
          const s0 = k * L, s1 = (k + 1) * L;
          const p0: Vec2 = [a[0] + tx * s0, a[1] + tz * s0], p1: Vec2 = [a[0] + tx * s1, a[1] + tz * s1];
          // colore della casa: il primo tratto tiene quello dell'edificio, gli altri cambiano
          const wall = new THREE.Color();
          if (big && !courtyard && pieces > 1 && k > 0) wall.set(PLASTER[Math.floor(ihash(seed, 3, 1) * PLASTER.length)]!).lerp(base, 0.25);
          else wall.copy(base);
          // piani in più (case affiancate di altezze diverse)
          let extra = 0;
          if (b.part) extra = 0;
          else if (b.height >= 9 && !courtyard) extra = [0, 1, 1, 2][Math.floor(ihash(seed, 5, 2) * 4)]! * FLOOR_H;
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
          // tipo: 0 facciata, 2 facciata su via principale (negozi al piano terra), 1 liscia
          const kind0 = !big ? 1 : rustico ? K_BRICK : !courtyard && onMain([(p0[0] + p1[0]) / 2 + n.x * 2, (p0[1] + p1[1]) / 2 + n.z * 2]) ? 2 : 0;
          // zoccolo (scene): codificato come parte frazionaria del tipo, solo sulle facciate disegnate dall'atlas
          const kind = b.style === "antico" ? K_STONE : b.plinth && !courtyard && (kind0 === 0 || kind0 === 2) ? kind0 + 0.25 : kind0;
          // muro: banda di occlusione alla base, poi pieno fino al parapetto
          const A0 = V(p0[0], y0, p0[1]), B0 = V(p1[0], y0, p1[1]);
          const Am = V(p0[0], aoTop, p0[1]), Bm = V(p1[0], aoTop, p1[1]);
          const A1 = V(p0[0], wallTop, p0[1]), B1 = V(p1[0], wallTop, p1[1]);
          if (b.style === "palazzo" && !courtyard) {
            // basamento bugnato in pietra chiara fino al primo marcapiano
            const yB = g + 3.6, stoneK = tmp.copy(wall).lerp(color("#d8c7a6"), 0.7).clone();
            const Ab = V(p0[0], yB, p0[1]), Bb = V(p1[0], yB, p1[1]);
            fb.quad(A0, B0, Bb, Ab, n, [stoneK.clone().multiplyScalar(0.7), stoneK.clone().multiplyScalar(0.7), stoneK, stoneK], tag, [0, L, L, 0], L, seed, K_STONE);
            fb.quad(Ab, Bb, B1, A1, n, [wall, wall, wall, wall], tag, [0, L, L, 0], L, seed, kind);
          } else {
            fb.quad(A0, B0, Bm, Am, n, [dark, dark, wall, wall], tag, [0, L, L, 0], L, seed, kind);
            fb.quad(Am, Bm, B1, A1, n, [wall, wall, wall, wall], tag, [0, L, L, 0], L, seed, kind);
          }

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
          if (big && !courtyard && !rustico) {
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
          if ((kind === 0 || kind === 2) && !courtyard && L >= 3) {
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
              const t = groundTile(seed, col, kind === 2);
              if ((t === 16 || t === 17) && ihash(seed, col, 11) < 0.55) {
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
export function createBuildingMaterial(detailDist = 400, atlas: { value: THREE.Texture | null } = { value: null }): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const F = FLOOR_H.toFixed(1);
  const D1 = detailDist.toFixed(1), D0 = (detailDist * 0.55).toFixed(1);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.tFacade = atlas;
    sh.uniforms.uNight = NIGHT;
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
uniform sampler2D tFacade;
uniform float uNight;
${NOISE_GLSL}
${IHASH_GLSL}
${TILES_GLSL}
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
    if (kind > 2.5) {
      // stili ricostruiti dalle foto
      float u = vFac.x, L = vFac.y, seed = vFac.z;
      float wu = fwidth(u) * 0.8 + 0.001, wy = fwidth(y) * 0.8 + 0.001;
      float near1 = 1.0 - smoothstep(${D0}, ${D1}, dist);
      if (kind < 3.5) {
        // loggia: piano terra con finestre e tapparelle, ai piani logge ad arco con ringhiera rossa
        float ncol = max(1.0, floor(L / 3.2));
        float cw = L / ncol;
        float col = clamp(floor(u / cw), 0.0, ncol - 1.0);
        float cx = u - (col + 0.5) * cw;
        float fl = floor(y / ${F});
        float fy = y - fl * ${F};
        if (fl < 0.5) {
          float door = step(ih(seed, col, 3.0), 0.3);
          float y0 = door > 0.5 ? 0.02 : 0.95;
          float m = rect(cx, min(0.75, cw * 0.28), fy, y0, 2.3, wu, wy);
          float sh = 2.3 - (0.25 + 0.6 * ih(seed, col, 4.0)) * (2.3 - y0);
          vec3 glass = srgb(vec3(0.15, 0.16, 0.17));
          vec3 roll = srgb(vec3(0.80, 0.79, 0.76)) * slats(fy, 0.07, wy);
          c = mix(c, fy > sh ? roll : glass, m * near1);
        } else if (fl * ${F} + 2.6 < top + 0.1) {
          float hx = cw * 0.5 - 0.3;
          float spring = 2.62 - hx;
          float inRect = band(-hx, hx, cx, wu) * band(0.02, spring, fy, wy);
          float inArc = (1.0 - smoothstep(hx - wu, hx + wu, length(vec2(cx, fy - spring)))) * step(spring, fy);
          float open = max(inRect, inArc);
          // dentro la loggia: muro in ombra, più scuro sotto il soffitto, una porta-finestra
          vec3 inside = c * (0.36 + 0.2 * smoothstep(2.6, 0.3, fy));
          inside = mix(inside, srgb(vec3(0.10, 0.11, 0.12)), rect(cx - cw * 0.15, 0.5, fy, 0.02, 2.15, wu, wy) * 0.9);
          // condizionatore in qualche loggia
          inside = mix(inside, srgb(vec3(0.85, 0.85, 0.82)), rect(cx + cw * 0.25, 0.4, fy, 1.6, 2.15, wu, wy) * step(ih(seed, col, fl + 30.0), 0.35));
          // ringhiera rossa dentro l'arco
          float bx = abs(fract(cx / 0.13) - 0.5) * 0.13;
          float rail = max(band(0.92, 1.0, fy, wy), band(0.02, 0.95, fy, wy) * step(bx, max(0.012, wu * 0.6)));
          inside = mix(inside, srgb(vec3(0.55, 0.15, 0.11)), clamp(rail, 0.0, 1.0));
          // tenda da sole a strisce in alcune logge
          float awn = step(ih(seed, col, fl + 40.0), 0.22) * band(spring - 0.2, 2.62, fy, wy);
          inside = mix(inside, srgb(vec3(0.86, 0.84, 0.78)), awn);
          c = mix(c, inside, open * mix(0.75, 1.0, near1));
        }
      } else if (kind < 4.5) {
        // casa non finita: telaio in cemento (pilastri e travi) e tamponature in mattoni forati
        float ncol = max(1.0, floor(L / 3.8));
        float cw = L / ncol;
        float col = clamp(floor(u / cw), 0.0, ncol - 1.0);
        float cx = u - (col + 0.5) * cw;
        float fl = floor(y / ${F});
        float fy = y - fl * ${F};
        float edge = min(u, L - u);
        float frame = max(1.0 - band(0.16, cw - 0.16, mod(u, cw), wu), band(${F} - 0.3, ${F} + 0.1, fy, wy));
        frame = max(frame, 1.0 - smoothstep(0.18, 0.18 + wu, edge));
        frame = max(frame, step(top - 0.15, y));
        vec2 bq = vec2(u / 0.5 + step(1.0, mod(floor(y / 0.25), 2.0)) * 0.5, y / 0.25);
        vec2 bf = fract(bq), bw = fwidth(bq) + 0.001;
        float mortar = 1.0 - smoothstep(0.0, 0.08 + bw.x, bf.x) * smoothstep(0.0, 0.1 + bw.y, bf.y);
        mortar *= 1.0 - smoothstep(0.15, 0.5, max(bw.x, bw.y));
        vec3 brick = c * (0.86 + 0.24 * n_hash(floor(bq)));
        brick = mix(brick, srgb(vec3(0.72, 0.68, 0.62)), mortar * 0.7);
        vec3 concrete = srgb(vec3(0.70, 0.67, 0.61)) * (0.85 + 0.2 * grain);
        c = mix(brick, concrete, clamp(frame, 0.0, 1.0));
        // vani di porte e finestre senza infissi
        float isDoor = step(fl, 0.5) * step(ih(seed, col, 5.0), 0.35);
        float hole = isDoor > 0.5 ? rect(cx, 0.6, fy, 0.0, 2.3, wu, wy) : rect(cx, 0.6, fy, 0.95, 2.3, wu, wy);
        hole *= (1.0 - frame) * step(ih(seed, col, fl + 7.0), 0.85) * step(y, top - 0.6);
        c = mix(c, srgb(vec3(0.09, 0.08, 0.08)), hole * near1);
      } else if (kind < 5.5) {
        // sbarre di ringhiere e cancellate: corrimano, traversa bassa, sbarre e montanti
        float fy = y / max(top, 0.01);
        float bx = abs(fract(u / 0.12) - 0.5) * 0.12;
        float px = abs(fract(u / 2.4) - 0.5) * 2.4;
        float bwid = max(0.011, wu * 0.6);
        float metal = max(step(0.93, fy), step(fy, 0.05));
        metal = max(metal, step(bx, bwid));
        metal = max(metal, step(px, max(0.035, wu * 0.6)));
        if (metal < 0.5) discard;
        c = diffuseColor.rgb * (0.9 + 0.15 * grain);
      } else if (kind < 6.5) {
        // pietra a blocchi irregolari (tufo, calcarenite) con giunti
        float row = floor(y / 0.32);
        float off = n_hash(vec2(row, seed)) * 0.7;
        float bl = 0.45 + 0.25 * n_hash(vec2(row, 3.0));
        vec2 q = vec2((u + off) / bl, y / 0.32);
        vec2 qf = fract(q), qw = fwidth(q) + 0.001;
        float joint = 1.0 - smoothstep(0.0, 0.06 + qw.x, qf.x) * smoothstep(0.0, 0.09 + qw.y, qf.y);
        joint *= 1.0 - smoothstep(0.2, 0.5, max(qw.x, qw.y));
        vec3 st = c * (0.82 + 0.3 * n_hash(floor(q) + seed)) * (0.9 + 0.15 * vnoise(p * 3.0));
        c = mix(st, st * 0.62, joint);
      } else if (kind < 7.5) {
        // lamiera ondulata o grecata: costole verticali
        float r = 0.5 + 0.5 * sin(u * 6.2831 / 0.15);
        float far = smoothstep(0.03, 0.08, wu);
        c *= mix(0.78 + 0.3 * r, 0.93, far);
        c *= 0.9 + 0.15 * fbm2(vec2(u * 0.5, y * 3.0));
      } else {
        // chiesa: conci di pietra a filari, poi porta, finestre, nicchia, orologio e archi della cella campanaria
        float uc = u - L * 0.5;
        float course = band(-0.02, 0.02, fract(y / 0.48) - 0.5, wy * 2.0) * (1.0 - smoothstep(0.03, 0.1, wy));
        c *= 1.0 - 0.1 * course;
        vec3 dark = srgb(vec3(0.10, 0.09, 0.08));
        if (kind < 8.5) {
          // facciata: portone in legno con cornice e timpanino, due finestrelle in alto, nicchia ad arco con statua
          float frame = rect(uc, 1.75, y, 0.0, 6.1, wu, wy);
          c = mix(c, c * 1.12, frame);
          float door = rect(uc, 1.3, y, 0.0, 5.5, wu, wy);
          vec3 wood = srgb(vec3(0.24, 0.16, 0.10)) * (0.85 + 0.2 * step(0.5, fract(uc / 0.65 + 0.5)));
          c = mix(c, wood, door);
          c = mix(c, c * 0.8, rect(uc, 2.2, y, 6.3, 6.55, wu, wy));
          for (int i = 0; i < 2; i++) {
            float wx = (i == 0 ? -1.0 : 1.0) * L * 0.31;
            c = mix(c, dark, rect(uc - wx, 0.55, y, 8.2, 9.3, wu, wy) * near1);
          }
          float nr = 0.75, ny = 15.2;
          float niche = max(rect(uc, nr, y, 12.4, ny, wu, wy), (1.0 - smoothstep(nr - wu, nr + wu, length(vec2(uc, y - ny)))) * step(ny, y));
          vec3 inN = c * 0.45;
          float statue = max(rect(uc, 0.28, y, 12.5, 15.1, wu, wy), 1.0 - smoothstep(0.2, 0.22, length(vec2(uc, y - 15.35))));
          inN = mix(inN, c * 1.1, statue);
          c = mix(c, inN, niche * near1);
        } else if (kind < 9.5) {
          // fusto del campanile: finestrella ad arco in basso, orologio in alto
          float win = max(rect(uc, 0.4, y, 7.0, 8.4, wu, wy), (1.0 - smoothstep(0.4 - wu, 0.4 + wu, length(vec2(uc, y - 8.4)))) * step(8.4, y));
          c = mix(c, dark, win * near1);
          vec2 q = vec2(uc, y - 15.3);
          float r = length(q);
          float face = 1.0 - smoothstep(0.85 - wu, 0.85 + wu, r);
          vec3 cf = mix(srgb(vec3(0.86, 0.9, 0.78)), srgb(vec3(0.28, 0.42, 0.3)), smoothstep(0.62, 0.68, r));
          float ang = atan(q.x, q.y);
          float hand = max(step(abs(q.x), 0.05) * step(0.0, q.y) * step(q.y, 0.6), step(abs(q.y + q.x * 0.3), 0.05) * step(0.0, q.x) * step(q.x, 0.45));
          cf = mix(cf, dark, hand);
          c = mix(c, cf, face);
          if (uNight > 0.01) totalEmissiveRadiance += vec3(0.6, 1.0, 0.5) * 0.6 * face * uNight;
        } else {
          // cella campanaria: grande arco aperto con la campana in ombra
          float hx = L * 0.3, atop = 6.0, sp = atop - hx;
          float arch = max(rect(uc, hx, y, 1.0, sp, wu, wy), (1.0 - smoothstep(hx - wu, hx + wu, length(vec2(uc, y - sp)))) * step(sp, y));
          vec3 inside = dark;
          float bell = (1.0 - smoothstep(0.6, 0.65, length(vec2(uc * 1.1, y - 4.0)))) * step(3.3, y);
          inside = mix(inside, srgb(vec3(0.35, 0.27, 0.14)), bell);
          c = mix(c, inside, arch);
          if (uNight > 0.01) totalEmissiveRadiance += vec3(1.0, 0.7, 0.35) * 0.9 * arch * (1.0 - bell) * uNight;
        }
        // di notte la facciata è illuminata dai fari, più forte in basso
        if (uNight > 0.01) totalEmissiveRadiance += c * vec3(1.0, 0.78, 0.5) * (0.55 + 0.35 * (1.0 - smoothstep(0.0, 22.0, y))) * uNight;
      }
    } else if (kind != 1.0 && y > -0.5 && top > 2.5 && dist < ${D1}) {
      // campate dall'atlas: una per colonna e per piano, larga ${ATLAS.bayWidth} m, centrata nella colonna
      float fade = 1.0 - smoothstep(${D0}, ${D1}, dist);
      float u = vFac.x, L = vFac.y, seed = vFac.z;
      float ncol = max(1.0, floor(L / 3.0));
      float cw = L / ncol;
      float col = clamp(floor(u / cw), 0.0, ncol - 1.0);
      float cx = u - (col + 0.5) * cw;
      float fl = floor(y / ${F});
      float fy = y - fl * ${F};
      if (fract(kind) > 0.1) {
        // zoccolo in lastre di pietra chiara (le porte dell'atlas ci vanno sopra)
        vec2 q = vec2(u / 0.6, (y + 0.4) / 0.3);
        q.x += mod(floor(q.y), 2.0) * 0.5;
        vec2 f = fract(q), w = fwidth(q) + 0.0001;
        float st = smoothstep(0.03 - w.x, 0.03 + w.x, f.x) * smoothstep(0.05 - w.y, 0.05 + w.y, f.y);
        vec3 stoneC = srgb(vec3(0.74, 0.66, 0.55)) * (0.85 + 0.25 * ih(floor(q.x), floor(q.y), 3.0));
        float band = 1.0 - smoothstep(0.88, 0.92, y);
        c = mix(c, mix(stoneC * 0.6, stoneC, st), band * fade);
      }
      float tile = -1.0;
      if (fl < 0.5) tile = groundTile(seed, col, kind > 1.5);
      else if (fl * ${F} + 2.6 < top - 0.4) tile = upperTile(seed, col, fl, ih(seed, col, fl * 8.0 + 6.0) < (fl < 1.5 ? 0.34 : 0.17));
      float tx = cx / ${ATLAS.bayWidth.toFixed(1)} + 0.5, ty = fy / ${F};
      if (tile >= 0.0 && tx > 0.0 && tx < 1.0) {
        float tc = mod(tile, ${ATLAS.cols}.0), tr = floor(tile / ${ATLAS.cols}.0);
        vec2 uv = vec2((tc + tx) / ${ATLAS.cols}.0, (${ATLAS.rows - 1}.0 - tr + ty) / ${ATLAS.rows}.0);
        // derivate da coordinate continue (niente cuciture tra campate nei mipmap)
        vec2 cont = vec2(u / ${ATLAS.bayWidth.toFixed(1)} / ${ATLAS.cols}.0, y / ${F} / ${ATLAS.rows}.0);
        vec4 tex = textureGrad(tFacade, uv, dFdx(cont), dFdy(cont));
        c = mix(c, tex.rgb * (0.94 + 0.1 * grain), tex.a * fade);
        // di notte: vetri accesi in una finestra su tre, sempre nelle vetrine dei negozi
        if (uNight > 0.01) {
          // vetro: scuro e appena azzurrato (non le cornici grigie, non le insegne colorate)
          float ratio = tex.b / (tex.r + 0.002);
          float glassy = tex.a * (1.0 - smoothstep(0.08, 0.14, dot(tex.rgb, vec3(0.333)))) * step(1.45, ratio) * step(ratio, 4.0);
          float on = tile >= 21.0 && tile != 22.0 && tile != 23.0 ? 1.0 : step(ih(seed, col, fl * 8.0 + 9.0), 0.36);
          totalEmissiveRadiance += vec3(1.0, 0.68, 0.32) * 0.8 * on * glassy * fade * uNight;
        }
      }
    }
    // sporco in basso: umidità e schizzi
    float dirt = (1.0 - smoothstep(0.0, 1.6 + 1.2 * fbm2(p * 0.6), y)) * (0.35 + 0.25 * vnoise(p * 2.0));
    if (kind > 4.5 && kind < 5.5 || kind > 6.5) dirt *= 0.3;
    c = mix(c, c * vec3(0.62, 0.58, 0.52), clamp(dirt, 0.0, 1.0) * step(-0.5, y));
    diffuseColor.rgb = c;
  } else if (n.y > 0.5) {
    diffuseColor.rgb *= 0.92 + 0.14 * vnoise(vWPos.xz * 0.7);
  }
}`);
  };
  return mat;
}
