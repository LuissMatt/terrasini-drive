import * as THREE from "three";
import earcut from "earcut";
import type { Ring, Vec2 } from "./types";

/**
 * Accumula triangoli non indicizzati (normali per faccia → aspetto low-poly)
 * con colore per vertice, e produce una BufferGeometry.
 */
export class GeometryBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private uv: number[] | null;
  /** Coppia di valori per vertice opzionale (attributo `aTag`): per gli edifici, quota del suolo e del tetto. */
  private tags: number[] = [];
  tag: [number, number] = [0, 0];
  /** Se impostata, le primitive orizzontali (nastri, dischi, quadrilateri) seguono il terreno: y += ground(x, z). */
  ground: ((x: number, z: number) => number) | null = null;

  constructor(withUv = false) {
    this.uv = withUv ? [] : null;
  }

  get triangleCount(): number {
    return this.pos.length / 9;
  }

  /** Triangolo con normale data e colore uniforme (o uno per vertice). */
  tri(a: THREE.Vector3Like, b: THREE.Vector3Like, c: THREE.Vector3Like, n: THREE.Vector3Like, color: THREE.Color | [THREE.Color, THREE.Color, THREE.Color]): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i++) this.nor.push(n.x, n.y, n.z);
    const cs = Array.isArray(color) ? color : [color, color, color];
    for (const k of cs) this.col.push(k.r, k.g, k.b);
    if (this.uv) this.uv.push(a.x, a.z, b.x, b.z, c.x, c.z);
    const [t0, t1] = this.tag;
    this.tags.push(t0, t1, t0, t1, t0, t1);
  }

  /** Poligono orizzontale (con buchi) a quota y, rivolto verso l'alto. */
  flatPolygon(outline: Ring, holes: Ring[] | undefined, y: number, color: THREE.Color, uvScale = 1): void {
    const flat: number[] = [];
    const holeIdx: number[] = [];
    for (const p of outline) flat.push(p[0], p[1]);
    for (const h of holes ?? []) {
      holeIdx.push(flat.length / 2);
      for (const p of h) flat.push(p[0], p[1]);
    }
    const idx = earcut(flat, holeIdx.length ? holeIdx : undefined, 2);
    const up = UP;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]! * 2, b = idx[i + 1]! * 2, c = idx[i + 2]! * 2;
      const ax = flat[a]!, az = flat[a + 1]!, bx = flat[b]!, bz = flat[b + 1]!, cx = flat[c]!, cz = flat[c + 1]!;
      // verso l'alto (+y) il triangolo deve essere antiorario: (b-a)×(c-a) con componente y > 0
      const cross = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const A = v(ax, y, az), B = v(bx, y, bz), C = v(cx, y, cz);
      if (cross >= 0) this.tri(A, B, C, up, color);
      else this.tri(A, C, B, up, color);
    }
    if (this.uv && uvScale !== 1) {
      const n = idx.length * 2;
      for (let i = this.uv.length - n; i < this.uv.length; i++) this.uv[i]! /= uvScale;
    }
  }

  /** Prisma verticale: pareti (da y0 a y1) + tetto. `outline` positivo, buchi negativi. */
  prism(outline: Ring, holes: Ring[] | undefined, y0: number, y1: number, wall: THREE.Color, roof: THREE.Color, wallBottom?: THREE.Color, aoTop?: number): void {
    const bottom = wallBottom ?? wall;
    // occlusione ambientale finta: banda scura alla base (da y0 a aoTop), poi il colore pieno del muro
    const yb = aoTop !== undefined && aoTop > y0 && aoTop < y1 ? aoTop : null;
    for (const ring of [outline, ...(holes ?? [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) continue;
        const n = v(dz / len, 0, -dx / len); // normale verso l'esterno
        const a0 = v(a[0], y0, a[1]), b0 = v(b[0], y0, b[1]), a1 = v(a[0], y1, a[1]), b1 = v(b[0], y1, b[1]);
        if (yb === null) {
          this.tri(a0, b1, b0, n, [bottom, wall, bottom]);
          this.tri(a0, a1, b1, n, [bottom, wall, wall]);
        } else {
          const am = v(a[0], yb, a[1]), bm = v(b[0], yb, b[1]);
          this.tri(a0, bm, b0, n, [bottom, wall, bottom]);
          this.tri(a0, am, bm, n, [bottom, wall, wall]);
          this.tri(am, b1, bm, n, wall);
          this.tri(am, a1, b1, n, wall);
        }
      }
    }
    this.flatPolygon(outline, holes, y1, roof);
  }

  /** Nastro piatto lungo una polilinea (strade), con giunzioni a mitra limitate. */
  ribbon(points: Vec2[], width: number, y: number, color: THREE.Color): void {
    if (points.length < 2) return;
    const hw = width / 2;
    const left: Vec2[] = [], right: Vec2[] = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const prev = points[Math.max(0, i - 1)]!, next = points[Math.min(points.length - 1, i + 1)]!;
      let d1x = p[0] - prev[0], d1z = p[1] - prev[1];
      let d2x = next[0] - p[0], d2z = next[1] - p[1];
      const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
      d1x /= l1; d1z /= l1; d2x /= l2; d2z /= l2;
      if (i === 0) { d1x = d2x; d1z = d2z; }
      if (i === points.length - 1) { d2x = d1x; d2z = d1z; }
      // normale media (a sinistra della direzione)
      let nx = -(d1z + d2z), nz = d1x + d2x;
      const nl = Math.hypot(nx, nz);
      if (nl < 1e-6) { nx = -d1z; nz = d1x; } else { nx /= nl; nz /= nl; }
      const cos = nx * -d1z + nz * d1x;
      const m = hw / Math.max(cos, 0.5); // mitra limitata a 2×
      left.push([p[0] + nx * m, p[1] + nz * m]);
      right.push([p[0] - nx * m, p[1] - nz * m]);
    }
    for (let i = 1; i < points.length; i++) {
      const l0 = left[i - 1]!, l1 = left[i]!, r0 = right[i - 1]!, r1 = right[i]!;
      this.quadUp(l0, l1, r1, r0, y, color);
    }
    this.disc(points[0]!, hw, y, color);
    this.disc(points[points.length - 1]!, hw, y, color);
  }

  /** Quadrilatero orizzontale (orientamento corretto automaticamente). */
  quadUp(a: Vec2, b: Vec2, c: Vec2, d: Vec2, y: number, color: THREE.Color): void {
    this.triUp(a, b, c, y, color);
    this.triUp(a, c, d, y, color);
  }

  triUp(a: Vec2, b: Vec2, c: Vec2, y: number, color: THREE.Color): void {
    const cross = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    const g = this.ground;
    const A = v(a[0], g ? y + g(a[0], a[1]) : y, a[1]), B = v(b[0], g ? y + g(b[0], b[1]) : y, b[1]), C = v(c[0], g ? y + g(c[0], c[1]) : y, c[1]);
    if (!g) {
      if (cross >= 0) this.tri(A, B, C, UP, color);
      else this.tri(A, C, B, UP, color);
      return;
    }
    // sul terreno: normale vera del triangolo inclinato
    const [P, Q, R] = cross >= 0 ? [A, B, C] : [A, C, B];
    const ux = Q.x - P.x, uy = Q.y - P.y, uz = Q.z - P.z, wx = R.x - P.x, wy = R.y - P.y, wz = R.z - P.z;
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    this.tri(P, Q, R, { x: nx, y: ny, z: nz }, color);
  }

  disc(c: Vec2, r: number, y: number, color: THREE.Color, segments = 10): void {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2, a1 = ((i + 1) / segments) * Math.PI * 2;
      this.triUp(c, [c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r], [c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r], y, color);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.tags.some((t) => t !== 0)) g.setAttribute("aTag", new THREE.Float32BufferAttribute(this.tags, 2));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

const UP = { x: 0, y: 1, z: 0 };
const v = (x: number, y: number, z: number) => ({ x, y, z });

/** Contorno chiuso di un nastro attorno a una polilinea (per moli e frangiflutti estrusi). */
export function ribbonOutline(points: Vec2[], width: number): Ring {
  const hw = width / 2;
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const a = points[Math.max(0, i - 1)]!, b = points[Math.min(points.length - 1, i + 1)]!;
    let nx = -(b[1] - a[1]), nz = b[0] - a[0];
    const l = Math.hypot(nx, nz) || 1;
    nx /= l; nz /= l;
    left.push([p[0] + nx * hw, p[1] + nz * hw]);
    right.push([p[0] - nx * hw, p[1] - nz * hw]);
  }
  const ring = [...left, ...right.reverse()];
  return signedArea(ring) > 0 ? ring : ring.reverse();
}

export function signedArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
  return a / 2;
}
