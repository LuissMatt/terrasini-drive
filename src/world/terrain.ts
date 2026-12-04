import * as THREE from "three";
import { NOISE_GLSL } from "./noise";
import { AREA_COLORS, AREA_LAYER, COLORS } from "./palette";
import type { CityData, TerrainRef } from "./types";

/**
 * Rilievo del terreno: griglia regolare di quote (dal DEM, vedi pipeline/build.ts).
 * Ogni cella della griglia è divisa in due triangoli lungo la diagonale (i+1,j)–(i,j+1):
 * `heightAt` interpola sugli stessi triangoli della mesh, così strade, edifici e ruote
 * poggiano esattamente sulla superficie disegnata.
 */
export class Terrain {
  private constructor(readonly ref: TerrainRef, private readonly h: Float32Array) {}

  /** Città piatta (dati senza rilievo): tutto a quota 0. */
  static flat(bounds: CityData["meta"]["bounds"]): Terrain {
    const ref: TerrainRef = { file: "", x0: bounds.minX, z0: bounds.minZ, step: Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ), nx: 2, nz: 2 };
    return new Terrain(ref, new Float32Array(4));
  }

  /** Dai byte del file (Int16 little-endian, decimetri). */
  static fromBuffer(ref: TerrainRef, buf: ArrayBuffer): Terrain {
    const view = new DataView(buf);
    const n = ref.nx * ref.nz;
    if (buf.byteLength < n * 2) throw new Error(`terrain: attesi ${n * 2} byte, trovati ${buf.byteLength}`);
    const h = new Float32Array(n);
    for (let i = 0; i < n; i++) h[i] = view.getInt16(i * 2, true) / 10;
    return new Terrain(ref, h);
  }

  get isFlat(): boolean {
    return this.ref.nx === 2;
  }

  /** Quota del vertice (i, j) della griglia, con gli indici limitati ai bordi. */
  vertex(i: number, j: number): number {
    const { nx, nz } = this.ref;
    i = i < 0 ? 0 : i >= nx ? nx - 1 : i;
    j = j < 0 ? 0 : j >= nz ? nz - 1 : j;
    return this.h[j * nx + i]!;
  }

  /** Quota del terreno in (x, z). Fuori dalla griglia si prolunga il bordo. */
  heightAt(x: number, z: number): number {
    const { x0, z0, step, nx, nz } = this.ref;
    let fx = (x - x0) / step, fz = (z - z0) / step;
    fx = fx < 0 ? 0 : fx > nx - 1.0001 ? nx - 1.0001 : fx;
    fz = fz < 0 ? 0 : fz > nz - 1.0001 ? nz - 1.0001 : fz;
    const i = Math.floor(fx), j = Math.floor(fz);
    const u = fx - i, v = fz - j;
    const row = j * nx + i;
    const h00 = this.h[row]!, h10 = this.h[row + 1]!, h01 = this.h[row + nx]!, h11 = this.h[row + nx + 1]!;
    if (u + v <= 1) return h00 + (h10 - h00) * u + (h01 - h00) * v;
    return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
  }

  /** Funzione quota legata all'istanza (comoda da passare in giro). */
  readonly at = (x: number, z: number): number => this.heightAt(x, z);
}

// ───────────────────────────── Mesh ─────────────────────────────

const ROCK = new THREE.Color(COLORS.cliff);
const GROUND = new THREE.Color(COLORS.ground);
/** Tinta che, moltiplicata per la texture del suolo, dà il colore della roccia. */
const ROCK_TINT = new THREE.Color(ROCK.r / GROUND.r, ROCK.g / GROUND.g, ROCK.b / GROUND.b);

/**
 * Mesh a triangoli piatti (stile low-poly) su una griglia con coordinate qualsiasi.
 * `xs`/`zs` sono le coordinate delle colonne/righe, `hAt(i, j)` la quota del vertice.
 * I pendii ripidi prendono il colore della roccia.
 */
function gridMesh(
  xs: ArrayLike<number>, zs: ArrayLike<number>, hAt: (i: number, j: number) => number,
  uv: (x: number, z: number) => [number, number],
): THREE.BufferGeometry {
  const cols = xs.length, rows = zs.length;
  const tris = (cols - 1) * (rows - 1) * 2;
  const pos = new Float32Array(tris * 9), nor = new Float32Array(tris * 9), col = new Float32Array(tris * 9), uvs = new Float32Array(tris * 6);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3(), k = new THREE.Color();
  let t = 0;
  const put = (p: THREE.Vector3, q: THREE.Vector3, r: THREE.Vector3) => {
    n.crossVectors(e1.subVectors(q, p), e2.subVectors(r, p));
    if (n.y < 0) { const s = q; q = r; r = s; n.negate(); }
    n.normalize();
    // 0 in piano, 1 su pareti oltre ~55°
    const steep = Math.min(1, Math.max(0, (1 - n.y - 0.22) / 0.3));
    k.setRGB(1, 1, 1).lerp(ROCK_TINT, steep);
    for (const v of [p, q, r]) {
      pos.set([v.x, v.y, v.z], t * 3);
      nor.set([n.x, n.y, n.z], t * 3);
      col.set([k.r, k.g, k.b], t * 3);
      uvs.set(uv(v.x, v.z), t * 2);
      t++;
    }
  };
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      a.set(xs[i]!, hAt(i, j), zs[j]!);
      b.set(xs[i + 1]!, hAt(i + 1, j), zs[j]!);
      c.set(xs[i]!, hAt(i, j + 1), zs[j + 1]!);
      put(a.clone(), b.clone(), c.clone());
      a.set(xs[i + 1]!, hAt(i + 1, j + 1), zs[j + 1]!);
      put(b.clone(), a.clone(), c.clone());
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

/**
 * Texture del suolo per tutta la griglia: colore del terreno con leggere variazioni,
 * più le aree (spiagge, prati, piazze, porto…) dipinte sopra.
 */
function groundTexture(city: CityData, ref: TerrainRef, metersPerPx: number): THREE.CanvasTexture {
  const Wm = (ref.nx - 1) * ref.step, Hm = (ref.nz - 1) * ref.step;
  const cv = document.createElement("canvas");
  cv.width = Math.min(2048, Math.ceil(Wm / metersPerPx));
  cv.height = Math.min(2048, Math.ceil(Hm / metersPerPx));
  const g = cv.getContext("2d")!;
  const sx = cv.width / Wm, sz = cv.height / Hm;
  g.fillStyle = COLORS.ground;
  g.fillRect(0, 0, cv.width, cv.height);
  // variazioni del terreno: macchie chiare e scure appena percettibili
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < (cv.width * cv.height) / 90; i++) {
    g.fillStyle = rnd() < 0.5 ? "rgba(255,255,255,0.05)" : "rgba(110,90,60,0.06)";
    const r = 1 + rnd() * 4;
    g.fillRect(rnd() * cv.width, rnd() * cv.height, r, r);
  }
  const path = (ring: [number, number][]) => {
    ring.forEach(([x, z], i) => {
      const px = (x - ref.x0) * sx, pz = (z - ref.z0) * sz;
      if (i) g.lineTo(px, pz); else g.moveTo(px, pz);
    });
    g.closePath();
  };
  const areas = city.areas
    .filter((a) => AREA_COLORS[a.kind] || a.kind === "pier")
    .sort((x, y) => (AREA_LAYER[x.kind] ?? 0) - (AREA_LAYER[y.kind] ?? 0));
  for (const a of areas) {
    g.beginPath();
    path(a.outline);
    for (const h of a.holes ?? []) path(h);
    g.fillStyle = a.kind === "pier" ? COLORS.pier : AREA_COLORS[a.kind]!;
    g.fill("evenodd");
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export interface TerrainTilesOptions {
  /** Lato di una tessera (m), multiplo del passo della griglia (= lato dei chunk). */
  tileSize: number;
  /** Raggio entro cui si mostrano le tessere dettagliate (m). */
  radius: number;
  shadows: boolean;
  /** Metri per pixel della texture del suolo. */
  metersPerPx: number;
}

/**
 * Terreno visibile: tessere a piena risoluzione attorno al giocatore (una draw call ciascuna)
 * e, sotto, una mesh unica a bassa risoluzione per il paesaggio lontano, prolungata di 4 km
 * oltre i bordi. La mesh lontana usa per ogni vertice la quota minima dei dintorni ed è abbassata:
 * così non spunta mai sopra le tessere dettagliate (es. davanti alle scogliere).
 */
export class TerrainTiles {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshLambertMaterial;
  private readonly tiles = new Map<string, THREE.Mesh>();
  private readonly per: number;
  private readonly uv: (x: number, z: number) => [number, number];

  constructor(private readonly terrain: Terrain, city: CityData, private readonly opts: TerrainTilesOptions) {
    this.group.name = "terrain";
    const ref = terrain.ref;
    const Wm = (ref.nx - 1) * ref.step, Hm = (ref.nz - 1) * ref.step;
    this.uv = (x, z) => [(x - ref.x0) / Wm, 1 - (z - ref.z0) / Hm];
    this.material = new THREE.MeshLambertMaterial({ map: groundTexture(city, ref, opts.metersPerPx), vertexColors: true });
    // grana fine del terreno e macchie ampie (erba secca più verde, terra più bruna), calcolate nello shader
    this.material.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vWP;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWP = position.xz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
varying vec2 vWP;
${NOISE_GLSL}`)
        .replace("#include <color_fragment>", `#include <color_fragment>
{
  float grain = vnoise(vWP * 3.1) * 0.55 + vnoise(vWP * 11.0) * 0.45;
  float blotch = fbm2(vWP * 0.045);
  float fw = fwidth(vWP.x * 3.1);
  grain = mix(grain, 0.5, smoothstep(0.3, 1.0, fw));
  diffuseColor.rgb *= (0.84 + 0.3 * grain) * (0.9 + 0.2 * blotch);
  diffuseColor.rgb *= mix(vec3(1.06, 0.98, 0.9), vec3(0.94, 1.03, 0.92), smoothstep(0.35, 0.7, fbm2(vWP * 0.02 + 7.0)));
}`);
    };
    this.per = Math.max(1, Math.round(opts.tileSize / ref.step));
    this.group.add(this.buildFar());
  }

  private buildFar(): THREE.Mesh {
    const t = this.terrain, ref = t.ref;
    if (t.isFlat) {
      const g = gridMesh([ref.x0 - 4000, ref.x0 + 2 * ref.step + 4000], [ref.z0 - 4000, ref.z0 + 2 * ref.step + 4000], () => 0, this.uv);
      return new THREE.Mesh(g, this.material);
    }
    const f = 4; // un vertice ogni 4 della griglia
    const xs: number[] = [ref.x0 - 4000], zs: number[] = [ref.z0 - 4000];
    const ii: number[] = [0], jj: number[] = [0];
    for (let i = 0; i < ref.nx; i += f) { xs.push(ref.x0 + i * ref.step); ii.push(i); }
    if (ii[ii.length - 1] !== ref.nx - 1) { xs.push(ref.x0 + (ref.nx - 1) * ref.step); ii.push(ref.nx - 1); }
    for (let j = 0; j < ref.nz; j += f) { zs.push(ref.z0 + j * ref.step); jj.push(j); }
    if (jj[jj.length - 1] !== ref.nz - 1) { zs.push(ref.z0 + (ref.nz - 1) * ref.step); jj.push(ref.nz - 1); }
    xs.push(xs[xs.length - 1]! + 4000); ii.push(ref.nx - 1);
    zs.push(zs[zs.length - 1]! + 4000); jj.push(ref.nz - 1);
    const hAt = (a: number, b: number) => {
      const ci = ii[a]!, cj = jj[b]!;
      let m = Infinity;
      for (let dj = -f; dj <= f; dj++) for (let di = -f; di <= f; di++) m = Math.min(m, t.vertex(ci + di, cj + dj));
      return m - 0.8;
    };
    const mesh = new THREE.Mesh(gridMesh(xs, zs, hAt, this.uv), this.material);
    mesh.name = "terrain-far";
    mesh.receiveShadow = this.opts.shadows;
    return mesh;
  }

  /** Mostra le tessere entro il raggio da (x, z) e toglie quelle lontane. */
  update(x: number, z: number): void {
    const t = this.terrain, ref = t.ref;
    if (t.isFlat) return;
    const size = this.per * ref.step;
    const tx = Math.ceil((ref.nx - 1) / this.per), tz = Math.ceil((ref.nz - 1) / this.per);
    const keep = new Set<string>();
    for (let b = 0; b < tz; b++) {
      for (let a = 0; a < tx; a++) {
        const minX = ref.x0 + a * size, minZ = ref.z0 + b * size;
        const dx = Math.max(minX - x, 0, x - (minX + size)), dz = Math.max(minZ - z, 0, z - (minZ + size));
        const d = Math.hypot(dx, dz);
        const key = `${a}_${b}`;
        const has = this.tiles.has(key);
        if (d <= this.opts.radius || (has && d <= this.opts.radius + 120)) {
          keep.add(key);
          if (!has) {
            const mesh = this.buildTile(a, b);
            if (mesh) { this.tiles.set(key, mesh); this.group.add(mesh); } else keep.delete(key);
          }
        }
      }
    }
    for (const [key, mesh] of this.tiles) {
      if (keep.has(key)) continue;
      this.group.remove(mesh);
      mesh.geometry.dispose();
      this.tiles.delete(key);
    }
  }

  private buildTile(a: number, b: number): THREE.Mesh | null {
    const t = this.terrain, ref = t.ref;
    const i0 = a * this.per, j0 = b * this.per;
    const i1 = Math.min(ref.nx - 1, i0 + this.per), j1 = Math.min(ref.nz - 1, j0 + this.per);
    // tessera tutta sott'acqua: non serve (il mare la copre)
    let above = false;
    for (let j = j0; j <= j1 && !above; j++) for (let i = i0; i <= i1; i++) if (t.vertex(i, j) > -0.6) { above = true; break; }
    if (!above) return null;
    const xs: number[] = [], zs: number[] = [];
    for (let i = i0; i <= i1; i++) xs.push(ref.x0 + i * ref.step);
    for (let j = j0; j <= j1; j++) zs.push(ref.z0 + j * ref.step);
    const mesh = new THREE.Mesh(gridMesh(xs, zs, (i, j) => t.vertex(i0 + i, j0 + j), this.uv), this.material);
    mesh.name = `terrain_${a}_${b}`;
    mesh.receiveShadow = this.opts.shadows;
    // davanti alla mesh lontana nel depth buffer
    return mesh;
  }

  get tileCount(): number {
    return this.tiles.size;
  }
}
