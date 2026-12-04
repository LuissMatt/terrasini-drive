import * as THREE from "three";

/**
 * Dettagli ripetuti (balconi, lampioni, auto, vasi, alberi…) disegnati con InstancedMesh:
 * una draw call per tipo, per tutta la città. Ogni chunk caricato consegna le sue posizioni;
 * periodicamente si riempiono le istanze con quelle entro il raggio del tipo, le più vicine prima.
 */
export interface Spot {
  x: number;
  y: number;
  z: number;
  /** Rotazione attorno a y (rad). */
  rot: number;
  /** Scala uniforme (default 1). */
  s?: number;
  /** Colore dell'istanza (moltiplica i colori dei vertici). */
  color?: THREE.Color;
}

export interface DetailKind {
  /** Una o più mesh che condividono le stesse istanze (es. soletta + ringhiera). */
  meshes: THREE.InstancedMesh[];
  radius: number;
}

export class DetailManager {
  readonly group = new THREE.Group();
  private readonly kinds = new Map<string, DetailKind>();
  private readonly chunks = new Map<string, Record<string, Spot[]>>();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();
  private readonly ax = new THREE.Vector3(0, 1, 0);

  constructor() {
    this.group.name = "details";
  }

  addKind(name: string, geometries: THREE.BufferGeometry[], materials: THREE.Material[], capacity: number, radius: number, shadows = false): void {
    const meshes = geometries.map((g, i) => {
      const mesh = new THREE.InstancedMesh(g, materials[i]!, capacity);
      mesh.count = 0;
      mesh.frustumCulled = false; // le istanze cambiano: il volume si calcola male, ma sono tutte vicine
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.name = `${name}${i ? `_${i}` : ""}`;
      this.group.add(mesh);
      return mesh;
    });
    this.kinds.set(name, { meshes, radius });
  }

  setChunk(key: string, items: Record<string, Spot[]>): void {
    this.chunks.set(key, items);
  }

  removeChunk(key: string): void {
    this.chunks.delete(key);
  }

  /** Riempie le istanze attorno a (x, z). */
  update(x: number, z: number): void {
    for (const [name, kind] of this.kinds) {
      const r2 = kind.radius * kind.radius;
      const cands: [number, Spot][] = [];
      for (const items of this.chunks.values()) {
        for (const s of items[name] ?? []) {
          const d = (s.x - x) ** 2 + (s.z - z) ** 2;
          if (d < r2) cands.push([d, s]);
        }
      }
      const cap = kind.meshes[0]!.instanceMatrix.count;
      if (cands.length > cap) cands.sort((a, b) => a[0] - b[0]);
      const n = Math.min(cap, cands.length);
      for (let i = 0; i < n; i++) {
        const s = cands[i]![1];
        this.q.setFromAxisAngle(this.ax, s.rot);
        const k = s.s ?? 1;
        this.m.compose(this.p.set(s.x, s.y, s.z), this.q, this.sc.set(k, k, k));
        for (const mesh of kind.meshes) {
          mesh.setMatrixAt(i, this.m);
          if (s.color) mesh.setColorAt(i, s.color);
        }
      }
      for (const mesh of kind.meshes) {
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  get instanceCount(): number {
    let n = 0;
    for (const k of this.kinds.values()) n += k.meshes[0]!.count;
    return n;
  }
}

// ───────────────────────────── Geometrie ─────────────────────────────

/** Box colorato (per vertice) con centro dato; si accumulano e si fondono in una geometria. */
export class PartsBuilder {
  private parts: THREE.BufferGeometry[] = [];
  box(w: number, h: number, d: number, x: number, y: number, z: number, hex: string): this {
    return this.add(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
  }
  cyl(rTop: number, rBot: number, h: number, seg: number, x: number, y: number, z: number, hex: string): this {
    return this.add(new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y, z, hex);
  }
  add(geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: string, rotX = 0, rotZ = 0): this {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (rotX) g.rotateX(rotX);
    if (rotZ) g.rotateZ(rotZ);
    g.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = g.getAttribute("position").count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal" && name !== "color") g.deleteAttribute(name);
    this.parts.push(g);
    return this;
  }
  build(): THREE.BufferGeometry {
    const out = mergeAll(this.parts);
    for (const g of this.parts) g.dispose();
    return out;
  }
}

function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0;
  for (const g of parts) n += g.getAttribute("position").count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    const c = g.getAttribute("position").count;
    pos.set(g.getAttribute("position").array as Float32Array, o * 3);
    nor.set(g.getAttribute("normal").array as Float32Array, o * 3);
    col.set(g.getAttribute("color").array as Float32Array, o * 3);
    o += c;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

/** Soletta del balcone: 1,6 m × 0,65 m, sporge verso +z dal muro; il piano di calpestio è a y = 0. */
export function balconySlabGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .box(1.7, 0.14, 0.68, 0, -0.07, 0.34, "#d9d2c4")
    .build();
}

/** Ringhiera: tre pannelli (fronte e fianchi) con coordinate in metri per il disegno del ferro battuto. */
export function balconyRailGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  const H = 0.95, W = 0.8, D = 0.64;
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], ua: number, ub: number) => {
    for (const [v, u, h] of [[a, ua, 0], [b, ub, 0], [c, ub, H], [a, ua, 0], [c, ub, H], [d, ua, H]] as [number[], number, number][]) {
      pos.push(v[0]!, v[1]!, v[2]!);
      nor.push(n[0]!, n[1]!, n[2]!);
      uv.push(u, h);
    }
  };
  quad([-W, 0, D], [W, 0, D], [W, H, D], [-W, H, D], [0, 0, 1], 0, 2 * W);
  quad([W, 0, 0], [W, 0, D], [W, H, D], [W, H, 0], [1, 0, 0], 0, D);
  quad([-W, 0, D], [-W, 0, 0], [-W, H, 0], [-W, H, D], [-1, 0, 0], 0, D);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("aUV", new THREE.Float32BufferAttribute(uv, 2));
  g.computeBoundingSphere();
  return g;
}

/** Ferro battuto: corrimano, sbarre verticali e una fascia di riccioli; i vuoti si scartano. */
export function createRailMaterial(): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: "#2b2724", side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aUV;\nvarying vec2 vRail;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRail = aUV;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec2 vRail;`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
{
  vec2 r = vRail;
  vec2 w = fwidth(r);
  float iron = 0.0;
  iron = max(iron, step(0.90, r.y));                                   // corrimano
  iron = max(iron, step(r.y, 0.05));                                   // traversa bassa
  iron = max(iron, step(abs(r.y - 0.62), 0.018));                      // traversa alta
  float bx = abs(fract(r.x / 0.12) - 0.5) * 0.12;
  // le sbarre non scendono sotto ~0,6 pixel: da lontano la ringhiera si fa piena e scura, senza sfarfallio
  float bw = max(0.011, w.x * 0.6);
  iron = max(iron, step(bx, bw) * step(r.y, 0.62));                    // sbarre
  vec2 q = vec2((fract(r.x / 0.24) - 0.5) * 0.24, r.y - 0.76);
  iron = max(iron, step(abs(length(q) - 0.1), max(0.012, w.x * 0.6)) * step(0.62, r.y)); // riccioli
  float cover = iron;
  if (cover < 0.5) discard;
}`);
  };
  return mat;
}
