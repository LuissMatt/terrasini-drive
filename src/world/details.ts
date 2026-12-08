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
    return this.place(geo, new THREE.Matrix4().makeRotationZ(rotZ).premultiply(new THREE.Matrix4().makeRotationX(rotX)).setPosition(x, y, z), hex);
  }
  /** Geometria trasformata da una matrice qualsiasi. */
  place(geo: THREE.BufferGeometry, m: THREE.Matrix4, hex: string): this {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.applyMatrix4(m);
    g.computeVertexNormals(); // non indicizzata: normali per faccia (aspetto low-poly)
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

// ───────────────────────────── Arredo ─────────────────────────────

const M = () => new THREE.Matrix4();

/** Lampione in ghisa con braccio verso +z (la strada) e lanterna. */
export function lampGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .cyl(0.16, 0.2, 0.6, 8, 0, 0.3, 0, "#33403b")
    .cyl(0.065, 0.08, 4.5, 6, 0, 2.6, 0, "#3a4842")
    .box(0.07, 0.07, 0.95, 0, 4.75, 0.45, "#3a4842")
    .cyl(0.05, 0.22, 0.18, 6, 0, 4.66, 0.9, "#2e3934")
    .cyl(0.16, 0.12, 0.34, 6, 0, 4.4, 0.9, "#f6e7b4")
    .build();
}

/** Utilitaria generica: carrozzeria bianca (tinta dall'istanza), vetri scuri, ruote. Guarda verso +z. */
export function carGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(1.66, 0.62, 3.85, 0, 0.62, 0, "#ffffff")
    .box(1.5, 0.5, 2.0, 0, 1.17, -0.25, "#3a434b")
    .box(1.46, 0.06, 1.9, 0, 1.45, -0.25, "#ffffff")
    .box(1.68, 0.12, 0.08, 0, 0.42, 1.93, "#8b8d8f") // paraurti
    .box(1.68, 0.12, 0.08, 0, 0.42, -1.93, "#8b8d8f")
    .box(0.3, 0.12, 0.04, -0.6, 0.72, 1.93, "#fff4d0") // fari
    .box(0.3, 0.12, 0.04, 0.6, 0.72, 1.93, "#fff4d0")
    .box(0.3, 0.12, 0.04, -0.6, 0.72, -1.93, "#b83a2e")
    .box(0.3, 0.12, 0.04, 0.6, 0.72, -1.93, "#b83a2e");
  for (const [x, z] of [[-0.78, 1.25], [0.78, 1.25], [-0.78, -1.25], [0.78, -1.25]] as const) {
    b.add(new THREE.CylinderGeometry(0.3, 0.3, 0.2, 8), x, 0.3, z, "#202020", 0, Math.PI / 2);
  }
  return b.build();
}

/** Vaso di terracotta con pianta. */
export function potGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .cyl(0.2, 0.15, 0.38, 8, 0, 0.19, 0, "#b5603a")
    .add(new THREE.IcosahedronGeometry(0.28, 0), 0, 0.55, 0, "#4f7a3a")
    .add(new THREE.IcosahedronGeometry(0.18, 0), 0.12, 0.72, 0.05, "#6a9444")
    .build();
}

/** Albero grande a chioma tonda (ficus, carrubo…): tronco robusto, chioma larga a blocchi. */
export function treeGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .cyl(0.22, 0.34, 3.6, 6, 0, 1.8, 0, "#5f4a37")
    .add(new THREE.CylinderGeometry(0.1, 0.16, 2.2, 5), 0.7, 3.6, 0.2, "#5f4a37", 0, -0.6)
    .add(new THREE.IcosahedronGeometry(2.7, 0), 0, 5.4, 0, "#3f6430")
    .add(new THREE.IcosahedronGeometry(2.1, 0), 1.8, 4.9, 0.6, "#4b7336")
    .add(new THREE.IcosahedronGeometry(2.0, 0), -1.6, 5.0, -0.9, "#456b33")
    .add(new THREE.IcosahedronGeometry(1.7, 0), 0.3, 6.6, -1.2, "#557d3c")
    .build();
}

/** Furgoncino da lavoro (tipo Doblò): cassone alto, tinta dall'istanza. Guarda verso +z. */
export function vanGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(1.72, 1.35, 4.2, 0, 0.98, -0.1, "#ffffff")
    .box(1.6, 0.5, 0.9, 0, 0.6, 2.15, "#ffffff") // muso
    .box(1.62, 0.55, 0.06, 0, 1.25, 2.02, "#3a434b") // parabrezza
    .box(1.74, 0.42, 1.0, 0, 1.25, 1.35, "#3a434b") // finestrini cabina
    .box(1.74, 0.12, 0.08, 0, 0.42, 2.6, "#8b8d8f")
    .box(1.74, 0.12, 0.08, 0, 0.42, -2.22, "#8b8d8f")
    .box(0.3, 0.12, 0.04, -0.6, 0.75, 2.6, "#fff4d0")
    .box(0.3, 0.12, 0.04, 0.6, 0.75, 2.6, "#fff4d0")
    .box(0.18, 0.3, 0.04, -0.75, 0.95, -2.21, "#b83a2e")
    .box(0.18, 0.3, 0.04, 0.75, 0.95, -2.21, "#b83a2e");
  for (const [x, z] of [[-0.8, 1.55], [0.8, 1.55], [-0.8, -1.4], [0.8, -1.4]] as const) {
    b.add(new THREE.CylinderGeometry(0.31, 0.31, 0.2, 8), x, 0.31, z, "#202020", 0, Math.PI / 2);
  }
  return b.build();
}

/** Cassonetto stradale con coperchio, tinta dall'istanza (colori della differenziata). Fronte verso +z. */
export function binGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(1.3, 1.15, 0.95, 0, 0.72, 0, "#ffffff")
    .box(1.36, 0.1, 1.05, 0, 1.33, -0.02, "#d8d8d8")
    .box(1.1, 0.06, 0.06, 0, 1.0, 0.5, "#2a2a2a") // maniglia
    .box(0.9, 0.28, 0.02, 0, 0.75, 0.48, "#f0f0f0"); // etichetta
  for (const x of [-0.55, 0.55]) for (const z of [-0.35, 0.35]) b.cyl(0.08, 0.08, 0.14, 6, x, 0.08, z, "#1e1e1e");
  return b.build();
}

/** Pino domestico: tronco alto e chioma a ombrello. */
export function pineGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .add(new THREE.CylinderGeometry(0.16, 0.28, 6.4, 6), 0, 3.2, 0, "#7a5c44", 0, 0.06)
    .place(new THREE.IcosahedronGeometry(3.0, 1), M().makeScale(1, 0.38, 1).setPosition(0.3, 6.9, 0), "#466636")
    .place(new THREE.IcosahedronGeometry(2.0, 0), M().makeScale(1, 0.45, 1).setPosition(-0.9, 6.5, 0.8), "#52733d")
    .build();
}

/** Palma: tronco a segmenti leggermente inclinato e foglie pendenti. */
export function palmGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder();
  const H = 6.5, n = 5;
  for (let i = 0; i < n; i++) {
    const y = (i + 0.5) * (H / n);
    b.add(new THREE.CylinderGeometry(0.2, 0.24, H / n + 0.02, 7), 0.04 * i * i, y, 0, i % 2 ? "#8c7459" : "#7c6650");
  }
  const top = new THREE.Vector3(0.04 * (n - 1) * (n - 1), H, 0);
  b.add(new THREE.IcosahedronGeometry(0.4, 0), top.x, top.y, top.z, "#6b5a3c");
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2 + (k % 2) * 0.2;
    const droop = 0.45 + (k % 3) * 0.15;
    // foglia: lama sottile lunga 3,2 m che parte dalla cima e scende
    const leaf = new THREE.BoxGeometry(0.55, 0.04, 3.2).translate(0, 0, 1.6);
    const m = M().makeRotationY(a).multiply(M().makeRotationX(droop)).setPosition(top.x, top.y, top.z);
    b.place(leaf, m, k % 2 ? "#4d7a33" : "#5f8a3a");
  }
  return b.build();
}

/** Palo della luce alto (~9 m) in acciaio zincato, braccio verso +z con la lampada a piatto. */
export function poleGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .cyl(0.13, 0.16, 0.8, 8, 0, 0.4, 0, "#8e9294")
    .cyl(0.06, 0.11, 8.6, 7, 0, 4.7, 0, "#a6aaab")
    .add(new THREE.CylinderGeometry(0.045, 0.05, 1.5, 6), 0, 8.95, 0.7, "#a6aaab", Math.PI / 2 - 0.12)
    .box(0.32, 0.1, 0.62, 0, 9.0, 1.5, "#8a8e90")
    .box(0.26, 0.03, 0.52, 0, 8.94, 1.5, "#f6e7b4")
    .build();
}

/** Cespuglio mediterraneo (lentisco, oleandro): due o tre masse basse di fogliame. */
export function bushGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .place(new THREE.IcosahedronGeometry(0.95, 0), M().makeScale(1.2, 0.8, 1).setPosition(0, 0.7, 0), "#56713a")
    .place(new THREE.IcosahedronGeometry(0.7, 0), M().makeScale(1, 0.85, 1.1).setPosition(0.8, 0.55, 0.3), "#647f40")
    .place(new THREE.IcosahedronGeometry(0.6, 0), M().makeScale(1, 0.9, 1).setPosition(-0.6, 0.5, -0.5), "#4b6633")
    .build();
}

/** Ombrellone quadrato da dehors (4 × 4 m) su palo centrale, tela beige a padiglione con mantovana. */
export function umbrellaGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(0.6, 0.12, 0.6, 0, 0.06, 0, "#4a4a48")
    .cyl(0.05, 0.05, 2.9, 6, 0, 1.5, 0, "#d8d2c4");
  // tela: piramide a 4 facce, aperta sotto
  const canopy = new THREE.ConeGeometry(2.85, 0.75, 4, 1, true).rotateY(Math.PI / 4);
  b.add(canopy, 0, 3.15, 0, "#e9dcc0");
  const under = new THREE.ConeGeometry(2.8, 0.7, 4, 1, true).rotateY(Math.PI / 4).rotateX(Math.PI);
  b.add(under, 0, 3.12, 0, "#cdbf9f");
  for (const [x, z, w, d] of [[0, 2.0, 4.0, 0.04], [0, -2.0, 4.0, 0.04], [2.0, 0, 0.04, 4.0], [-2.0, 0, 0.04, 4.0]] as const) b.box(w, 0.32, d, x, 2.66, z, "#e3d5b6");
  return b.build();
}

/** Fioriera nera rettangolare (1,6 m lungo z) con siepe bassa. */
export function planterGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .box(0.5, 0.6, 1.6, 0, 0.3, 0, "#2c2d2e")
    .place(new THREE.IcosahedronGeometry(0.5, 0), M().makeScale(0.6, 0.75, 1.55).setPosition(0, 0.85, 0), "#4f7a38")
    .place(new THREE.IcosahedronGeometry(0.35, 0), M().makeScale(0.8, 1, 1.2).setPosition(0.05, 1.05, 0.4), "#62903f")
    .build();
}

/** Tavolino quadrato con quattro sedie. */
export function tableGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(0.8, 0.04, 0.8, 0, 0.74, 0, "#2b2b2b")
    .cyl(0.04, 0.04, 0.72, 5, 0, 0.36, 0, "#2b2b2b");
  for (const [x, z] of [[0.75, 0], [-0.75, 0], [0, 0.75], [0, -0.75]] as const) {
    b.box(0.42, 0.04, 0.42, x, 0.45, z, "#c9c2b4");
    b.box(0.04, 0.45, 0.42, x + Math.sign(x) * 0.2, 0.68, z, "#c9c2b4");
    if (!x) b.box(0.42, 0.45, 0.04, x, 0.68, z + Math.sign(z) * 0.2, "#c9c2b4");
    b.box(0.04, 0.45, 0.04, x, 0.22, z, "#7d7a74");
  }
  return b.build();
}

/** Palma nana (Chamaerops) in un vaso grande. */
export function palmPotGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(0.9, 0.8, 0.9, 0, 0.4, 0, "#2c2d2e")
    .cyl(0.14, 0.18, 1.6, 6, 0, 1.6, 0, "#7c6650");
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * Math.PI * 2;
    const leaf = new THREE.BoxGeometry(0.45, 0.03, 1.5).translate(0, 0, 0.75);
    b.place(leaf, M().makeRotationY(a).multiply(M().makeRotationX(-0.35 + (k % 3) * 0.25)).setPosition(0, 2.4, 0), k % 2 ? "#4d7a33" : "#5f8a3a");
  }
  return b.build();
}

/** Lampione moderno da piazza (~6 m): palo scuro e lanterna a braccio verso +z. */
export function lamppostGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .cyl(0.1, 0.12, 0.5, 8, 0, 0.25, 0, "#3b3d3e")
    .cyl(0.05, 0.07, 5.8, 7, 0, 3.0, 0, "#45484a")
    .box(0.06, 0.06, 0.9, 0, 5.85, 0.42, "#45484a")
    .box(0.34, 0.16, 0.34, 0, 5.78, 0.9, "#3b3d3e")
    .box(0.28, 0.03, 0.28, 0, 5.69, 0.9, "#f6e7b4")
    .build();
}

/** Panchina in legno con schienale e piedi in ghisa; chi si siede guarda verso +z. */
export function benchGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder();
  for (const z of [-0.12, 0.02, 0.16]) b.box(1.8, 0.04, 0.11, 0, 0.45, z, "#8a6a48");
  for (const y of [0.62, 0.76]) b.box(1.8, 0.1, 0.04, 0, y, -0.24, "#8a6a48");
  for (const x of [-0.75, 0.75]) {
    b.box(0.06, 0.45, 0.5, x, 0.22, 0, "#2d2f30");
    b.box(0.06, 0.45, 0.05, x, 0.68, -0.25, "#2d2f30");
  }
  return b.build();
}

/** Pennone con bandiera a strisce (colori dall'alto o da sinistra), lungo l'asse x locale. */
function flagGeometry(stripes: string[], vertical: boolean, emblem?: string): THREE.BufferGeometry {
  const b = new PartsBuilder().cyl(0.04, 0.05, 7.5, 6, 0, 3.75, 0, "#d9d9d6").add(new THREE.SphereGeometry(0.08, 6, 4), 0, 7.55, 0, "#c9a640");
  const W = 1.8, H = 1.2, n = stripes.length;
  stripes.forEach((c, i) => {
    if (vertical) b.box(W / n, H, 0.02, 0.05 + (i + 0.5) * (W / n), 6.8, 0, c);
    else b.box(W, H / n, 0.02, 0.05 + W / 2, 6.8 + H / 2 - (i + 0.5) * (H / n), 0, c);
  });
  if (emblem) b.box(0.5, 0.5, 0.03, 0.05 + W * 0.3, 6.95, 0, emblem);
  return b.build();
}
export const flagItGeometry = () => flagGeometry(["#1f8a4c", "#f4f4f2", "#cf2b37"], true);
export const flagDeGeometry = () => flagGeometry(["#1c1c1c", "#d5232a", "#f2c200"], false);
export const flagSiGeometry = () => flagGeometry(["#f4f4f2", "#1f4fa0", "#d5232a"], false, "#1f4fa0");
export function flagEuGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder().cyl(0.04, 0.05, 7.5, 6, 0, 3.75, 0, "#d9d9d6").box(1.8, 1.2, 0.02, 0.95, 6.8, 0, "#1f3f99");
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    b.box(0.08, 0.08, 0.04, 0.95 + Math.cos(a) * 0.35, 6.8 + Math.sin(a) * 0.35, 0, "#f2c200");
  }
  return b.build();
}

/** Siepe squadrata (pitosforo) lunga 2 m lungo z. */
export function hedgeGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .box(0.8, 0.9, 2.0, 0, 0.45, 0, "#3f6a2e")
    .box(0.7, 0.12, 1.9, 0, 0.94, 0, "#4c7a35")
    .build();
}

/** Cartellone pubblicitario su due pali: pannello 4 × 2,6 m lungo z, visibile dai due lati. */
export function billboardGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .box(0.16, 6.2, 0.16, 0, 3.1, -1.9, "#6e7275")
    .box(0.16, 6.2, 0.16, 0, 3.1, 1.9, "#6e7275")
    .box(0.12, 0.14, 4.2, 0, 6.15, 0, "#6e7275")
    .box(0.1, 2.6, 4.0, 0, 4.6, 0, "#3a2a2a")
    .box(0.12, 1.2, 1.6, 0, 4.9, -0.9, "#c6463a")
    .box(0.12, 0.8, 1.5, 0, 4.3, 1.0, "#e8c27a")
    .box(0.12, 0.3, 3.6, 0, 3.55, 0, "#f0ead8")
    .build();
}

/** Lampione a pastorale (~7 m): palo grigio e due bracci curvi con lanterna, verso ±z. */
export function pastoraleGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .cyl(0.13, 0.16, 0.6, 8, 0, 0.3, 0, "#5d6164")
    .cyl(0.06, 0.09, 6.6, 7, 0, 3.6, 0, "#6c7073");
  for (const s of [1, -1]) {
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 0.75;
      b.add(new THREE.BoxGeometry(0.06, 0.06, 0.32), 0, 6.75 + Math.sin(a) * 0.45, s * (0.12 + (1 - Math.cos(a)) * 0.45 + k * 0.08), "#6c7073");
    }
    b.cyl(0.05, 0.2, 0.28, 6, 0, 7.05, s * 0.85, "#5d6164");
    b.cyl(0.15, 0.1, 0.3, 6, 0, 6.8, s * 0.85, "#f6e7b4");
  }
  return b.build();
}

/** Ficus potato a palla in un'aiuola quadrata col bordo in cemento (alberature del corso). */
export function ficusGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(0.9, 0.14, 0.1, 0, 0.07, 0.4, "#cfcac0").box(0.9, 0.14, 0.1, 0, 0.07, -0.4, "#cfcac0")
    .box(0.1, 0.14, 0.7, 0.4, 0.07, 0, "#cfcac0").box(0.1, 0.14, 0.7, -0.4, 0.07, 0, "#cfcac0")
    .box(0.7, 0.04, 0.7, 0, 0.06, 0, "#5a4636")
    .cyl(0.07, 0.1, 2.3, 6, 0, 1.15, 0, "#8d8579");
  const crown = (r: number, x: number, y: number, z: number, c: string) => b.add(new THREE.IcosahedronGeometry(r, 1), x, y, z, c);
  crown(1.05, 0, 2.9, 0, "#3f7a32");
  crown(0.7, 0.45, 3.25, 0.2, "#4d8a3a");
  crown(0.65, -0.4, 2.75, -0.3, "#3a6f2e");
  return b.build();
}

/** Lampione in ghisa con due lanterne su un braccio a mensola (lungo ±z), ~4,5 m. */
export function lanternaGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .cyl(0.14, 0.17, 0.7, 8, 0, 0.35, 0, "#3a3c3d")
    .cyl(0.06, 0.08, 3.6, 7, 0, 2.4, 0, "#45484a")
    .box(0.05, 0.05, 1.0, 0, 4.0, 0, "#45484a")
    .box(0.04, 0.3, 0.04, 0, 3.85, 0.25, "#45484a").box(0.04, 0.3, 0.04, 0, 3.85, -0.25, "#45484a");
  for (const s of [1, -1]) {
    b.cyl(0.03, 0.03, 0.12, 5, 0, 4.07, s * 0.48, "#3a3c3d");
    b.cyl(0.17, 0.11, 0.38, 6, 0, 4.32, s * 0.48, "#f6e7b4");
    b.cyl(0.02, 0.21, 0.14, 6, 0, 4.57, s * 0.48, "#3a3c3d");
  }
  b.cyl(0.03, 0.06, 0.35, 6, 0, 4.3, 0, "#45484a");
  return b.build();
}

/** Lanterna a muro su mensola in ferro: piastra sul muro a z = 0, la lanterna sporge verso +z (la strada). */
export function lanternaMuroGeometry(): THREE.BufferGeometry {
  return new PartsBuilder()
    .box(0.14, 0.4, 0.04, 0, 3.75, 0.02, "#3a3c3d")
    .box(0.04, 0.04, 0.62, 0, 3.92, 0.33, "#3a3c3d")
    .box(0.03, 0.3, 0.03, 0, 3.75, 0.18, "#3a3c3d")
    .cyl(0.02, 0.02, 0.14, 5, 0, 3.83, 0.6, "#3a3c3d")
    .cyl(0.15, 0.1, 0.34, 6, 0, 3.6, 0.6, "#f6e7b4")
    .cyl(0.02, 0.19, 0.13, 6, 0, 3.83, 0.6, "#3a3c3d")
    .build();
}
