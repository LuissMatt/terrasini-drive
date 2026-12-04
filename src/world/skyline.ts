import earcut from "earcut";
import * as THREE from "three";

/**
 * Skyline: tutti gli edifici della città a basso dettaglio (contorno semplificato, pareti e tetto),
 * divisi in blocchi di ~750 m (una draw call per blocco, scartati fuori inquadratura).
 * Vicino al giocatore ci sono gli edifici dettagliati dei chunk: lì lo shader "chiude" quelli
 * della skyline (vertici collassati), così non si sovrappongono.
 */
interface SkylineData { colors: string[]; b: number[][] }

const BLOCK = 750;

export class Skyline {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshLambertMaterial;
  private readonly hide = { value: new THREE.Vector3(0, 0, 0) };

  private constructor(data: SkylineData, ground: (x: number, z: number) => number) {
    this.group.name = "skyline";
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const hide = this.hide;
    this.material.onBeforeCompile = (sh) => {
      sh.uniforms.uHide = hide;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aCenter;\nuniform vec3 uHide;")
        .replace("#include <begin_vertex>", `#include <begin_vertex>
if (distance(aCenter, uHide.xy) < uHide.z) transformed = vec3(0.0, -1e5, 0.0);`);
    };

    const colors = data.colors.map((c) => new THREE.Color(c));
    const blocks = new Map<string, { pos: number[]; nor: number[]; col: number[]; cen: number[] }>();
    const tmp = new THREE.Color();
    for (const rec of data.b) {
      const h = rec[0]!, wall = colors[rec[1]!]!, roof = colors[rec[2]!]!;
      const ring: [number, number][] = [];
      for (let i = 3; i + 1 < rec.length; i += 2) ring.push([rec[i]!, rec[i + 1]!]);
      if (ring.length < 3) continue;
      let cx = 0, cz = 0;
      for (const p of ring) { cx += p[0]; cz += p[1]; }
      cx /= ring.length; cz /= ring.length;
      // un po' rientrato e più basso dell'edificio dettagliato: se convivono, resta nascosto dentro
      const inset = ring.map(([x, z]): [number, number] => {
        const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1, k = Math.min(0.4, l * 0.3) / l;
        return [x + dx * k, z + dz * k];
      });
      let lo = Infinity, hi = -Infinity;
      for (const [x, z] of ring) { const g = ground(x, z); lo = Math.min(lo, g); hi = Math.max(hi, g); }
      const y0 = lo - 4, y1 = hi + h - 0.35; // pareti fino sotto il suolo: il terreno lontano è più basso
      const key = `${Math.floor(cx / BLOCK)}_${Math.floor(cz / BLOCK)}`;
      let bl = blocks.get(key);
      if (!bl) blocks.set(key, (bl = { pos: [], nor: [], col: [], cen: [] }));
      const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color) => {
        bl!.pos.push(x, y, z); bl!.nor.push(nx, ny, nz); bl!.col.push(c.r, c.g, c.b); bl!.cen.push(cx, cz);
      };
      const dark = tmp.copy(wall).multiplyScalar(0.75).clone();
      for (let i = 0; i < inset.length; i++) {
        const a = inset[i]!, b = inset[(i + 1) % inset.length]!;
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
        if (l < 1e-3) continue;
        const nx = dz / l, nz = -dx / l;
        push(a[0], y0, a[1], nx, 0, nz, dark); push(b[0], y1, b[1], nx, 0, nz, wall); push(b[0], y0, b[1], nx, 0, nz, dark);
        push(a[0], y0, a[1], nx, 0, nz, dark); push(a[0], y1, a[1], nx, 0, nz, wall); push(b[0], y1, b[1], nx, 0, nz, wall);
      }
      const flat = inset.flat();
      const idx = earcut(flat);
      for (let i = 0; i < idx.length; i += 3) {
        const p = [idx[i]!, idx[i + 1]!, idx[i + 2]!].map((k) => inset[k]!);
        const cross = (p[1]![1] - p[0]![1]) * (p[2]![0] - p[0]![0]) - (p[1]![0] - p[0]![0]) * (p[2]![1] - p[0]![1]);
        const order = cross >= 0 ? [0, 1, 2] : [0, 2, 1];
        for (const o of order) push(p[o]![0], y1, p[o]![1], 0, 1, 0, roof);
      }
    }
    for (const bl of blocks.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(bl.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(bl.nor, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(bl.col, 3));
      g.setAttribute("aCenter", new THREE.Float32BufferAttribute(bl.cen, 2));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, this.material);
      m.name = "skyline-block";
      this.group.add(m);
    }
  }

  static async load(baseUrl: string, ground: (x: number, z: number) => number): Promise<Skyline | null> {
    try {
      const r = await fetch(new URL("skyline.json", new URL(baseUrl, location.href)));
      if (!r.ok) return null;
      return new Skyline((await r.json()) as SkylineData, ground);
    } catch {
      return null;
    }
  }

  /** Nasconde gli edifici entro `radius` da (x, z): lì ci sono quelli dettagliati. */
  setHidden(x: number, z: number, radius: number): void {
    this.hide.value.set(x, z, radius);
  }
}
