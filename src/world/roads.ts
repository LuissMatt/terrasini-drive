import earcut from "earcut";
import * as THREE from "three";
import { NOISE_GLSL } from "./noise";
import { ROAD_LAYER } from "./palette";
import type { Building, Ring, Road, Vec2 } from "./types";

/**
 * Strade: nastri sul terreno con un solo materiale procedurale (una draw call per chunk).
 * Ogni vertice porta `aRoad = (u, v, tipo, semilarghezza)`: u = distanza trasversale dall'asse (m),
 * v = distanza lungo la strada (m). Lo shader disegna asfalto con grana e mezzeria, basolato,
 * sterrato, lastricato, marciapiedi e cordoli.
 */
export const SURF = {
  asphalt: 0,
  basolato: 1,
  dirt: 2,
  paving: 3,
  sidewalk: 4,
  kerb: 5,
  asphaltLine: 6,
  /** Marciapiede in lastre di cemento (periferia, vie ricostruite dalle foto). */
  concrete: 7,
  /** Lastre di pietra chiara (piazze e vie pedonali ricostruite dalle foto). */
  slabs: 8,
  /** Asfalto con linea gialla sul bordo +u (lato +1), e con la linea blu dei parcheggi sul bordo -u. Il lato
   *  del giallo in config deve essere +1: il disegno non si specchia. */
  asphaltYellowBlue: 9,
  asphaltYellow: 10,
  /** Mattoncini rosati della passeggiata a mare. */
  pavers: 11,
  /** Linea blu dei parcheggi sul bordo -u, senza altre linee. */
  asphaltBlue: 12,
  /** Marciapiede in cotto (mattonelle rosso mattone). */
  cotto: 13,
  /** Stalli bianchi dei parcheggi sul bordo -u, senza altre linee. */
  asphaltWhite: 14,
} as const;

/** Centro storico: entro questo raggio da Piazza Duomo (origine) le vie strette sono in basolato. */
export const CENTRO_RADIUS = 270;
/** Altezza del marciapiede sopra la carreggiata (m). */
export const KERB_H = 0.15;

/** Infittisce una polilinea (segmenti ≤ `max` m) perché il nastro segua il terreno. */
export function densify(pts: Vec2[], max: number): Vec2[] {
  const out: Vec2[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / max);
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** Linea parallela a distanza d (positiva = a sinistra della direzione), con mitra limitata. */
export function offsetLine(points: Vec2[], d: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[Math.max(0, i - 1)]!, next = points[Math.min(points.length - 1, i + 1)]!;
    let d1x = p[0] - prev[0], d1z = p[1] - prev[1];
    let d2x = next[0] - p[0], d2z = next[1] - p[1];
    const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
    d1x /= l1; d1z /= l1; d2x /= l2; d2z /= l2;
    if (i === 0) { d1x = d2x; d1z = d2z; }
    if (i === points.length - 1) { d2x = d1x; d2z = d1z; }
    let nx = -(d1z + d2z), nz = d1x + d2x;
    const nl = Math.hypot(nx, nz);
    if (nl < 1e-6) { nx = -d1z; nz = d1x; } else { nx /= nl; nz /= nl; }
    const cos = nx * -d1z + nz * d1x;
    const m = d / Math.max(cos, 0.5);
    out.push([p[0] + nx * m, p[1] + nz * m]);
  }
  return out;
}

/** Quota di una strada sopra il terreno: piccoli scalini per tipo, così gli incroci non sfarfallano. */
export const roadY = (r: Road): number => 0.16 + ROAD_LAYER[r.kind] * 0.012;

/** Tipo di superficie di una strada. */
export function roadSurface(r: Road): number {
  if (r.kind === "track") return SURF.dirt;
  if (r.kind === "footway") return SURF.paving;
  const p = r.points[Math.floor(r.points.length / 2)]!;
  const centro = Math.hypot(p[0], p[1]) < CENTRO_RADIUS;
  if (r.kind === "pedestrian" || r.kind === "living_street") return centro ? SURF.basolato : SURF.paving;
  if (centro && r.width <= 6 && r.kind !== "primary" && r.kind !== "secondary") return SURF.basolato;
  if ((r.kind === "secondary" || r.kind === "primary" || r.kind === "tertiary") && r.width >= 7) return SURF.asphaltLine;
  return SURF.asphalt;
}

/** Larghezza del marciapiede (0 = niente): solo strade asfaltate in zona abitata. */
export function sidewalkWidth(r: Road, surf: number): number {
  if (r.look?.sidewalkRanges) return Math.max(...r.look.sidewalkRanges.map((x) => x.width));
  if (r.look?.sidewalks) return r.look.sidewalks.length ? r.look.sidewalkWidth ?? 1.2 : 0;
  if (surf !== SURF.asphalt && surf !== SURF.asphaltLine) return 0;
  if (r.kind === "secondary" || r.kind === "primary" || r.kind === "tertiary") return 1.6;
  if (r.kind === "residential" || r.kind === "unclassified") return 1.2;
  return 0;
}

/** Lati con marciapiede (+1 / -1 come offsetLine) e se vanno messi anche lontano dalle case. */
export function sidewalkSides(r: Road): { sides: number[]; always: boolean } {
  if (r.look?.sidewalkRanges) return { sides: [...new Set(r.look.sidewalkRanges.map((x) => x.side))], always: true };
  return r.look?.sidewalks ? { sides: r.look.sidewalks, always: true } : { sides: [1, -1], always: false };
}

/** Tratto di marciapiede (scene) sul lato `side` alla progressiva globale `s`. */
export function sidewalkAt(r: Road, side: number, s: number): { width: number; style: "rosa" | "cemento" | "cotto" } | undefined {
  return r.look?.sidewalkRanges?.find((x) => x.side === side && s >= x.from && s <= x.to);
}

/** Punti dei muri degli edifici su una griglia (per sapere se una strada è in zona abitata). */
export class NearIndex {
  private cells = new Map<number, Vec2[]>();
  constructor(private readonly cs: number) {}
  private k(ix: number, iz: number) { return (ix + 30000) * 60000 + (iz + 30000); }
  add(p: Vec2) {
    const k = this.k(Math.floor(p[0] / this.cs), Math.floor(p[1] / this.cs));
    let l = this.cells.get(k);
    if (!l) this.cells.set(k, (l = []));
    l.push(p);
  }
  any(p: Vec2, r: number): boolean {
    const ix = Math.floor(p[0] / this.cs), iz = Math.floor(p[1] / this.cs), n = Math.ceil(r / this.cs);
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) {
      for (const q of this.cells.get(this.k(ix + a, iz + b)) ?? []) if (Math.hypot(q[0] - p[0], q[1] - p[1]) < r) return true;
    }
    return false;
  }
}

export function distToPolyline(p: Vec2, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t));
  }
  return best;
}

class RoadMeshBuilder {
  pos: number[] = [];
  nor: number[] = [];
  att: number[] = [];

  /** Triangolo con normale propria; `up` = orienta verso l'alto, altrimenti verso `face`. */
  tri(P: THREE.Vector3, Q: THREE.Vector3, R: THREE.Vector3, a: number[][], face?: Vec2): void {
    const ux = Q.x - P.x, uy = Q.y - P.y, uz = Q.z - P.z, wx = R.x - P.x, wy = R.y - P.y, wz = R.z - P.z;
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    const flip = face ? nx * face[0] + nz * face[1] < 0 : ny < 0;
    const vs = flip ? [P, R, Q] : [P, Q, R];
    const as = flip ? [a[0]!, a[2]!, a[1]!] : a;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    for (let i = 0; i < 3; i++) {
      const v = vs[i]!;
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(nx, ny, nz);
      this.att.push(...as[i]!);
    }
  }

  build(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("aRoad", new THREE.Float32BufferAttribute(this.att, 4));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Tutte le strade di un chunk, con marciapiedi e cordoli, in una sola geometria. */
export function buildRoadsGeometry(
  roads: Road[], ground: (x: number, z: number) => number = () => 0, buildings: Building[] = [],
  plazas: { outline: Ring; axis: Vec2 }[] = [],
): THREE.BufferGeometry | null {
  if (!roads.length && !plazas.length) return null;
  const mb = new RoadMeshBuilder();
  const V = (p: Vec2, y: number) => new THREE.Vector3(p[0], ground(p[0], p[1]) + y, p[1]);

  // piazze lastricate: triangoli suddivisi fino a lati di ~3 m, così il pavimento segue il terreno
  for (const pl of plazas) {
    const flat: number[] = [];
    for (const p of pl.outline) flat.push(p[0], p[1]);
    const idx = earcut(flat, undefined, 2);
    const [ax, az] = pl.axis;
    const A = (p: Vec2) => [p[0] * -az + p[1] * ax, p[0] * ax + p[1] * az, SURF.slabs, 50];
    const emit = (a: Vec2, b: Vec2, c: Vec2, depth: number): void => {
      const lab = Math.hypot(b[0] - a[0], b[1] - a[1]), lbc = Math.hypot(c[0] - b[0], c[1] - b[1]), lca = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const m = Math.max(lab, lbc, lca);
      if (m > 3 && depth < 14) {
        if (m === lab) { const q: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; emit(a, q, c, depth + 1); emit(q, b, c, depth + 1); }
        else if (m === lbc) { const q: Vec2 = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]; emit(a, b, q, depth + 1); emit(a, q, c, depth + 1); }
        else { const q: Vec2 = [(c[0] + a[0]) / 2, (c[1] + a[1]) / 2]; emit(a, b, q, depth + 1); emit(q, b, c, depth + 1); }
        return;
      }
      mb.tri(V(a, 0.15), V(b, 0.15), V(c, 0.15), [A(a), A(b), A(c)]);
    };
    const P = (i: number): Vec2 => [flat[i * 2]!, flat[i * 2 + 1]!];
    for (let i = 0; i < idx.length; i += 3) emit(P(idx[i]!), P(idx[i + 1]!), P(idx[i + 2]!), 0);
  }

  const near = new NearIndex(10);
  for (const b of buildings) {
    const o = b.outline;
    for (let i = 0; i < o.length; i++) {
      const a = o[i]!, c = o[(i + 1) % o.length]!;
      const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / 4));
      for (let k = 0; k < n; k++) near.add([a[0] + ((c[0] - a[0]) * k) / n, a[1] + ((c[1] - a[1]) * k) / n]);
    }
  }
  const others = roads.filter((r) => r.kind !== "footway");

  const sorted = roads.slice().sort((a, b) => ROAD_LAYER[a.kind] - ROAD_LAYER[b.kind]);
  for (const r of sorted) {
    const pts = densify(r.points, 3.5);
    if (pts.length < 2) continue;
    // basolato e lastricato si disegnano come asfalto normale (la classificazione resta per marciapiedi e arredo)
    const kind = roadSurface(r);
    const surf0 = r.look?.stone ? SURF.slabs : kind === SURF.basolato || kind === SURF.paving ? SURF.asphalt : kind;
    const mk = r.look?.markings;
    const s0 = r.look ? r.s0 ?? 0 : 0;
    /** Superficie del tratto alla progressiva globale g, con la segnaletica delle scene (giallo a +u, blu a -u). */
    const surfAt = (g: number): number => {
      const plain = r.look?.noCenterLine && surf0 === SURF.asphaltLine ? SURF.asphalt : surf0;
      if (!mk || (plain !== SURF.asphalt && plain !== SURF.asphaltLine)) return plain;
      const blue = !!mk.blue && g >= mk.blue.from && g <= mk.blue.to;
      if (!mk.yellow) return blue ? (mk.blue!.white ? SURF.asphaltWhite : SURF.asphaltBlue) : plain;
      return blue ? SURF.asphaltYellowBlue : SURF.asphaltYellow;
    };
    const surf = surf0;
    const y = roadY(r);
    const hw = r.width / 2;
    const s: number[] = [s0];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    const L = offsetLine(pts, hw), R = offsetLine(pts, -hw);
    for (let i = 1; i < pts.length; i++) {
      const code = surfAt((s[i - 1]! + s[i]!) / 2);
      // lo shader disegna il blu a -u: per il blu sul lato +1 (senza linea gialla) si ribalta u
      const flip = mk?.blue && mk.blue.side > 0 && !mk.yellow && (code === SURF.asphaltBlue || code === SURF.asphaltWhite) ? -1 : 1;
      const a = (u: number, k: number) => [u * flip, s[k]!, code, hw];
      const l0 = V(L[i - 1]!, y), l1 = V(L[i]!, y), r0 = V(R[i - 1]!, y), r1 = V(R[i]!, y);
      mb.tri(l0, l1, r1, [a(hw, i - 1), a(hw, i), a(-hw, i)]);
      mb.tri(l0, r1, r0, [a(hw, i - 1), a(-hw, i), a(-hw, i - 1)]);
    }
    // estremi arrotondati (raccordi agli incroci), senza mezzeria
    const capSurf = surf === SURF.asphaltLine ? SURF.asphalt : surf;
    for (const k of [0, pts.length - 1]) {
      const c = pts[k]!, seg = 10;
      const q0 = pts[k === 0 ? 0 : k - 1]!, q1 = pts[k === 0 ? 1 : k]!;
      const dl = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) || 1;
      const dx = (q1[0] - q0[0]) / dl, dz = (q1[1] - q0[1]) / dl;
      // coordinate (u, v) della strada prolungate nel raccordo: il disegno resta continuo
      const at = (p: Vec2) => [(p[0] - c[0]) * -dz + (p[1] - c[1]) * dx, s[k]! + (p[0] - c[0]) * dx + (p[1] - c[1]) * dz, capSurf, hw];
      for (let j = 0; j < seg; j++) {
        const a0 = (j / seg) * Math.PI * 2, a1 = ((j + 1) / seg) * Math.PI * 2;
        const p0: Vec2 = [c[0] + Math.cos(a0) * hw, c[1] + Math.sin(a0) * hw];
        const p1: Vec2 = [c[0] + Math.cos(a1) * hw, c[1] + Math.sin(a1) * hw];
        mb.tri(V(c, y - 0.004), V(p0, y - 0.004), V(p1, y - 0.004), [at(c), at(p0), at(p1)]);
      }
    }

    // marciapiedi rialzati con cordolo, ai due lati, dove ci sono case e nessun'altra strada
    const sw = sidewalkWidth(r, surf);
    if (!sw) continue;
    const blocked = (p: Vec2) => {
      for (const o of others) {
        if (o === r) continue;
        if (distToPolyline(p, o.points) < o.width / 2 + 0.3) return true;
      }
      return false;
    };
    const { sides, always } = sidewalkSides(r);
    const ranges = r.look?.sidewalkRanges;
    const swCode0 = r.look?.concrete ? SURF.concrete : SURF.sidewalk;
    // con i tratti delle scene: una passata per larghezza (lato, larghezza, stile)
    const passes = ranges ? [...new Map(ranges.map((x) => [`${x.side}_${x.width}_${x.style}`, x])).values()].map((x) => ({ side: x.side, w: x.width, style: x.style }))
      : sides.map((side) => ({ side, w: sw, style: "" }));
    for (const pass of passes) {
      const side = pass.side, sw = pass.w;
      const swCode = pass.style === "rosa" ? SURF.pavers : pass.style === "cotto" ? SURF.cotto : pass.style === "cemento" ? SURF.concrete : swCode0;
      const inner = offsetLine(pts, side * hw), outer = offsetLine(pts, side * (hw + sw));
      for (let i = 1; i < pts.length; i++) {
        const mid: Vec2 = [(outer[i - 1]![0] + outer[i]![0]) / 2, (outer[i - 1]![1] + outer[i]![1]) / 2];
        if (ranges) {
          const here = sidewalkAt(r, side, (s[i - 1]! + s[i]!) / 2);
          if (!here || here.width !== sw || here.style !== pass.style) continue;
        }
        if (!always && !near.any(mid, 16)) continue;
        if (blocked(outer[i - 1]!) || blocked(outer[i]!) || blocked(inner[i - 1]!) || blocked(inner[i]!)) continue;
        const top = y + KERB_H;
        const i0 = V(inner[i - 1]!, top), i1 = V(inner[i]!, top), o0 = V(outer[i - 1]!, top), o1 = V(outer[i]!, top);
        const A = (u: number, k: number) => [u, s[k]!, swCode, sw];
        mb.tri(i0, i1, o1, [A(0, i - 1), A(0, i), A(sw, i)]);
        mb.tri(i0, o1, o0, [A(0, i - 1), A(sw, i), A(sw, i - 1)]);
        // cordolo: faccia verticale verso la carreggiata
        const b0 = V(inner[i - 1]!, y - 0.05), b1 = V(inner[i]!, y - 0.05);
        const face: Vec2 = [pts[i]![0] - inner[i]![0], pts[i]![1] - inner[i]![1]];
        const K = (h: number, k: number) => [h, s[k]!, SURF.kerb, sw];
        mb.tri(b0, b1, i1, [K(0, i - 1), K(0, i), K(1, i)], face);
        mb.tri(b0, i1, i0, [K(0, i - 1), K(1, i), K(1, i - 1)], face);
      }
    }
  }
  return mb.build();
}

/** Materiale unico delle strade: colori e disegni procedurali per tipo di superficie. */
export function createRoadMaterial(): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec4 aRoad;
varying vec4 vRoad;
varying vec2 vWP;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vRoad = aRoad;
vWP = position.xz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec4 vRoad;
varying vec2 vWP;
${NOISE_GLSL}
vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
// lastre/pietre su una griglia (coordinate in metri, misura della pietra), giunti scuri: 1 = pietra
float stones(vec2 p, vec2 size, out vec2 id) {
  vec2 q = p / size;
  q.x += step(1.0, mod(floor(q.y), 2.0)) * 0.5; // file sfalsate
  id = floor(q);
  vec2 f = fract(q);
  vec2 w = fwidth(q) * 0.8 + 0.0001;
  vec2 j = 0.045 / size;
  float sx = smoothstep(j.x - w.x, j.x + w.x, f.x) * (1.0 - smoothstep(1.0 - j.x - w.x, 1.0 - j.x + w.x, f.x));
  float sy = smoothstep(j.y - w.y, j.y + w.y, f.y) * (1.0 - smoothstep(1.0 - j.y - w.y, 1.0 - j.y + w.y, f.y));
  // da lontano il disegno sfuma nel colore medio
  float far = smoothstep(0.25, 0.6, max(w.x, w.y));
  return mix(sx * sy, 0.82, far);
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  float code = floor(vRoad.z + 0.5);
  float u = vRoad.x, v = vRoad.y, hw = vRoad.w;
  float grain = vnoise(vWP * 9.0) * 0.6 + vnoise(vWP * 23.0) * 0.4;
  float blotch = fbm2(vWP * 0.12);
  vec3 c;
  vec2 id;
  bool lineY = code > 8.5 && code < 10.5, lineB = (code > 8.5 && code < 9.5) || (code > 11.5 && code < 12.5) || code > 13.5, lineW = code > 13.5;
  if (code < 0.5 || (code > 5.5 && code < 6.5) || lineY || lineB) {
    // asfalto scuro: grana, chiazze, bordi polverosi, rattoppi, macchie d'olio, solchi delle ruote
    float wu = fwidth(u) * 0.8 + 0.001, wv = fwidth(v) * 0.8 + 0.001;
    float far = smoothstep(0.08, 0.3, max(wu, wv));
    c = srgb(vec3(0.34, 0.34, 0.355)) * (0.82 + 0.3 * grain) * (0.86 + 0.28 * blotch);
    // rattoppi: rettangoli di asfalto più nuovo (o più vecchio) con bordo sigillato
    float side = u < 0.0 ? 0.0 : 1.0;
    float cell = floor(v / 11.0);
    float hr = n_hash(vec2(cell * 3.1 + side, hw * 7.0));
    if (hr < 0.4) {
      float v0 = cell * 11.0 + 1.0 + n_hash(vec2(cell, 2.0 + side)) * 5.0;
      float len = 1.4 + n_hash(vec2(cell, 5.0 + side)) * 3.5;
      float w0 = 0.2 + n_hash(vec2(cell, 9.0 + side)) * hw * 0.5;
      float w1 = min(hw - 0.15, w0 + 0.9 + n_hash(vec2(cell, 13.0 + side)) * 1.6);
      float au = abs(u);
      float inP = band(w0, w1, au, wu) * band(v0, v0 + len, v, wv);
      float rim = inP * (1.0 - band(w0 + 0.06, w1 - 0.06, au, wu) * band(v0 + 0.06, v0 + len - 0.06, v, wv));
      vec3 pc = hr < 0.22 ? srgb(vec3(0.28, 0.28, 0.29)) : srgb(vec3(0.41, 0.405, 0.40));
      c = mix(c, pc * (0.88 + 0.22 * grain), inP * (1.0 - far * 0.6));
      c = mix(c, srgb(vec3(0.2, 0.2, 0.21)), rim * 0.6 * (1.0 - far));
    }
    // macchie d'olio al centro delle corsie
    float oc = floor(v / 6.0);
    float lane = hw * 0.5 * (u < 0.0 ? -1.0 : 1.0);
    vec2 oil = vec2(u - lane - (n_hash(vec2(oc, side + 31.0)) - 0.5) * 0.8, v - (oc + 0.5) * 6.0 - (n_hash(vec2(oc, side + 37.0)) - 0.5) * 3.0);
    float ol = n_hash(vec2(oc, side + 41.0)) < 0.45 ? smoothstep(0.55, 0.1, length(oil * vec2(1.0, 0.6)) + 0.25 * vnoise(vWP * 4.0)) : 0.0;
    c *= 1.0 - 0.28 * ol;
    // solchi delle ruote: un po' più lucidi e scuri
    float tr = smoothstep(0.45, 0.0, abs(abs(u) - hw * 0.5 + 0.8)) + smoothstep(0.45, 0.0, abs(abs(u) - hw * 0.5 - 0.8));
    c *= 1.0 - 0.07 * tr * step(2.4, hw);
    float edge = smoothstep(hw - 0.6, hw, abs(u));
    c = mix(c, srgb(vec3(0.40, 0.38, 0.34)), edge * 0.4);
    if (lineY || lineB) {
      // linea gialla continua sul bordo verso il mare; linea blu dei posti a pagamento sull'altro bordo
      float wear = 0.7 + 0.3 * vnoise(vWP * 3.0);
      float y = band(hw - 0.55, hw - 0.42, u, wu);
      if (lineY) c = mix(c, srgb(vec3(0.85, 0.66, 0.18)), y * wear * (1.0 - far * 0.4));
      if (lineB) {
        float b = band(-hw + 0.3, -hw + 0.42, u, wu) + band(-hw + 0.3, -hw + 2.3, u, wu) * band(0.0, 0.12, mod(v, 5.0), wv);
        c = mix(c, lineW ? srgb(vec3(0.88, 0.87, 0.82)) : srgb(vec3(0.14, 0.33, 0.78)), clamp(b, 0.0, 1.0) * wear * (1.0 - far * 0.4));
      }
    } else if (code > 5.5) {
      float wear = 0.6 + 0.4 * vnoise(vWP * 3.0); // vernice consumata
      float mid = band(-0.07, 0.07, u, wu) * band(0.0, 3.0, mod(v, 7.0), wv);
      float edgeL = band(hw - 0.42, hw - 0.3, abs(u), wu) * step(3.2, hw);
      c = mix(c, srgb(vec3(0.90, 0.89, 0.84)), max(mid, edgeL) * wear * (1.0 - far * 0.5));
    }
  } else if (code < 1.5) {
    // basolato di pietra lavica, posato lungo la via
    float st = stones(vec2(v, u + 50.0), vec2(0.9, 0.55), id);
    float tone = 0.82 + 0.3 * n_hash(id);
    vec3 stone = srgb(vec3(0.47, 0.45, 0.42)) * tone * (0.9 + 0.2 * grain);
    c = mix(srgb(vec3(0.24, 0.23, 0.21)), stone, st);
  } else if (code < 2.5) {
    // sterrato: terra battuta con sassolini
    c = srgb(vec3(0.62, 0.53, 0.40)) * (0.78 + 0.4 * grain) * (0.85 + 0.3 * blotch);
    float track = smoothstep(0.25, 0.0, abs(abs(u) - hw * 0.45)) * 0.12;
    c *= 1.0 - track;
  } else if (code < 3.5) {
    // lastricato chiaro (zone pedonali)
    float st = stones(vWP, vec2(0.6, 0.6), id);
    vec3 stone = srgb(vec3(0.80, 0.76, 0.68)) * (0.9 + 0.15 * n_hash(id)) * (0.94 + 0.1 * grain);
    c = mix(srgb(vec3(0.58, 0.55, 0.49)), stone, st);
  } else if (code < 4.5) {
    // marciapiede: mattonelle grigie, cordolo chiaro lungo il bordo della carreggiata
    // mattonelle quadrate allineate alla via, qualcuna più chiara o macchiata
    float st = stones(vec2(v, u), vec2(0.33, 0.33), id);
    float th = n_hash(id + 7.0);
    vec3 tile = srgb(vec3(0.63, 0.61, 0.58)) * (0.9 + 0.14 * n_hash(id)) * (0.94 + 0.1 * grain);
    if (th > 0.93) tile *= 1.12; else if (th < 0.05) tile *= 0.78;
    tile *= 0.9 + 0.12 * blotch;
    c = mix(srgb(vec3(0.48, 0.46, 0.42)), tile, st);
    float wu = fwidth(u) * 0.8 + 0.001;
    c = mix(srgb(vec3(0.85, 0.83, 0.78)) * (0.92 + 0.1 * grain), c, smoothstep(0.22 - wu, 0.22 + wu, u));
  } else if (code > 10.5 && code < 13.5) {
    // mattoncini rosati (passeggiata a mare) o mattonelle in cotto (corso), cordolo chiaro verso la strada
    bool cotto = code > 12.5;
    vec2 q = vec2(v, u) / (cotto ? vec2(0.3, 0.15) : vec2(0.2, 0.1));
    float row = floor(q.y);
    q.x += mod(row, 2.0) * 0.5;
    id = floor(q);
    vec2 f = fract(q), w = fwidth(q) * 0.8 + 0.0001;
    float st = smoothstep(0.06 - w.x, 0.06 + w.x, f.x) * smoothstep(0.08 - w.y, 0.08 + w.y, f.y);
    st = mix(st, 0.85, smoothstep(0.25, 0.6, max(w.x, w.y)));
    vec3 brick = srgb(cotto ? vec3(0.62, 0.36, 0.30) : vec3(0.76, 0.55, 0.50)) * (0.88 + 0.16 * n_hash(id)) * (0.93 + 0.1 * grain) * (0.9 + 0.14 * blotch);
    c = mix(srgb(vec3(0.62, 0.55, 0.50)), brick, st);
    float wu = fwidth(u) * 0.8 + 0.001;
    c = mix(srgb(vec3(0.86, 0.84, 0.80)) * (0.92 + 0.1 * grain), c, smoothstep(0.25 - wu, 0.25 + wu, u));
  } else if (code > 7.5) {
    // lastre di pietra chiara posate a file sfalsate (piazze): grandi, lisce, con qualche lastra più scura o lucida
    float st = stones(vec2(v, u), vec2(0.95, 0.62), id);
    float th = n_hash(id + 3.0);
    vec3 slab = srgb(vec3(0.74, 0.71, 0.65)) * (0.92 + 0.1 * n_hash(id)) * (0.96 + 0.06 * grain) * (0.92 + 0.12 * blotch);
    if (th > 0.93) slab *= 1.06; else if (th < 0.05) slab *= 0.88;
    c = mix(srgb(vec3(0.60, 0.57, 0.52)), slab, st);
  } else if (code > 6.5) {
    // marciapiede in lastre di cemento: lastre grandi, giunti con erbacce, macchie; cordolo in pietra chiara
    float st = stones(vec2(v, u), vec2(1.2, 1.5), id);
    vec3 slab = srgb(vec3(0.74, 0.72, 0.68)) * (0.9 + 0.1 * n_hash(id)) * (0.92 + 0.12 * grain) * (0.88 + 0.18 * blotch);
    vec3 joint = mix(srgb(vec3(0.45, 0.43, 0.38)), srgb(vec3(0.42, 0.47, 0.28)), step(0.6, vnoise(vWP * 1.3)));
    c = mix(joint, slab, st);
    float wu = fwidth(u) * 0.8 + 0.001;
    c = mix(srgb(vec3(0.84, 0.82, 0.77)) * (0.9 + 0.12 * grain), c, smoothstep(0.25 - wu, 0.25 + wu, u));
  } else {
    // faccia del cordolo
    c = srgb(vec3(0.80, 0.78, 0.73)) * (0.88 + 0.15 * grain);
  }
  diffuseColor.rgb = c;
}`);
  };
  return mat;
}
