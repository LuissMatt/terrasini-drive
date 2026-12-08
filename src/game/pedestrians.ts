import * as THREE from "three";
import { densify, NearIndex, offsetLine, KERB_H, roadSurface, roadY, sidewalkSides, sidewalkWidth } from "../world/roads";
import type { Building, Road, Vec2 } from "../world/types";

/**
 * Pedoni: sprite "billboard" animati (4 fotogrammi di camminata, 8 figure diverse) generati dal codice,
 * che passeggiano avanti e indietro sui marciapiedi e nelle zone pedonali dei chunk caricati.
 * Una sola InstancedMesh; il billboard (sempre rivolto alla telecamera, solo attorno all'asse verticale),
 * la scelta del fotogramma e il verso dello sprite sono nello shader.
 */

const VARIANTS = 8, FRAMES = 4, TW = 32, TH = 64;

interface Path { pts: Vec2[]; cum: number[]; len: number; y: number }
interface Ped { path: Path; s: number; dir: 1 | -1; speed: number; variant: number; phase: number; pause: number; x: number; z: number; y: number }

function h2(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Foglio degli sprite: righe = figure, colonne = fotogrammi; di profilo, rivolti a destra. */
export function drawPedestrianSheet(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = TW * FRAMES;
  cv.height = TH * VARIANTS;
  const g = cv.getContext("2d")!;
  const skins = ["#e6b994", "#c98e64", "#f0caa8", "#8d5a3b"];
  const shirts = ["#d24b4b", "#3d6fb0", "#f2f0e8", "#4f8a4a", "#e0a43a", "#6b4c8a", "#2b2f36", "#e78fb0"];
  const pants = ["#2e3a55", "#3b3b3b", "#7a6a55", "#24324d", "#55524b", "#1f1f22", "#6d7f9a", "#3a2d24"];
  const hairs = ["#2a1e17", "#5a3b22", "#1b1b1b", "#c9a56b", "#8a8a8a", "#3d2a1d", "#1b1b1b", "#6b3d1e"];
  for (let v = 0; v < VARIANTS; v++) {
    const skin = skins[v % skins.length]!, shirt = shirts[v]!, pant = pants[v]!, hair = hairs[v]!;
    const skirt = v === 7 || v === 4;
    for (let f = 0; f < FRAMES; f++) {
      const ox = f * TW, oy = v * TH;
      const sw = [0.9, 0, -0.9, 0][f]!; // oscillazione di gambe e braccia
      const bob = f % 2 ? 1 : 0;
      const R = (x: number, y: number, w: number, h: number, c: string) => { g.fillStyle = c; g.fillRect(ox + x, oy + y - bob, w, h); };
      const limb = (x: number, y: number, len: number, ang: number, w: number, c: string) => {
        g.save();
        g.translate(ox + x, oy + y - bob);
        g.rotate(ang);
        g.fillStyle = c;
        g.fillRect(-w / 2, 0, w, len);
        g.restore();
      };
      // gamba dietro, braccio dietro (più scuri)
      limb(16, 38, 22, sw * 0.45, 5, shade(pant, 0.75));
      limb(16, 22, 15, -sw * 0.5, 4, shade(shirt, 0.75));
      // busto, testa, capelli
      R(12, 20, 9, 19, shirt);
      if (skirt) R(11, 34, 11, 9, pant);
      limb(16, 38, 22, -sw * 0.45, 5, pant);
      R(11, 59 - (f === 0 ? 1 : 0), 8, 3, "#2a2422"); // scarpa
      R(13, 9, 8, 11, skin);
      R(12, 7, 9, 4, hair);
      R(12, 9, 3, 6, hair);
      R(19, 13, 2, 2, shade(skin, 0.8)); // naso
      limb(16, 22, 15, sw * 0.5, 4, shirt);
      limb(16 + Math.sin(sw * 0.5) * -15, 22 + Math.cos(sw * 0.5) * 15, 3, 0, 4, skin); // mano
    }
  }
  return cv;
}

function shade(hex: string, k: number): string {
  return `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`;
}

/** Percorsi pedonali di un chunk: centro del marciapiede ai due lati e strade pedonali. */
export function pedestrianPaths(roads: Road[], buildings: Building[], ground: (x: number, z: number) => number): Path[] {
  const near = new NearIndex(10);
  for (const b of buildings) for (const p of b.outline) near.add(p);
  const out: Path[] = [];
  const add = (pts: Vec2[], y: number) => {
    if (pts.length < 2) return;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    if (cum[cum.length - 1]! < 8) return;
    out.push({ pts, cum, len: cum[cum.length - 1]!, y });
  };
  for (const r of roads) {
    const surf = roadSurface(r);
    const pts = densify(r.points, 4);
    if (pts.length < 2 || !pts.some((p) => near.any(p, 14))) continue;
    if (r.kind === "pedestrian" || r.kind === "living_street" || r.kind === "footway") {
      const k = r.kind === "footway" ? 0 : r.width * 0.25;
      for (const off of k ? [-k, k] : [0]) add(offsetLine(pts, off), roadY(r) + 0.02);
      continue;
    }
    const sw = sidewalkWidth(r, surf);
    if (!sw) {
      // vicoli senza marciapiede: si cammina rasente ai muri
      if (r.kind === "track" || r.kind === "service" || r.width > 9) continue;
      for (const side of [1, -1]) {
        const line = offsetLine(pts, side * (r.width / 2 - 0.45));
        let run: Vec2[] = [];
        for (const p of line) {
          if (near.any(p, 5)) run.push(p);
          else { add(run, roadY(r) + 0.01); run = []; }
        }
        add(run, roadY(r) + 0.01);
      }
      continue;
    }
    // tratti di marciapiede vicino alle case, lato per lato (dove manca, il percorso si spezza)
    const { sides, always } = sidewalkSides(r);
    for (const side of sides) {
      const line = offsetLine(pts, side * (r.width / 2 + sw * 0.72));
      let run: Vec2[] = [];
      for (const p of line) {
        if (always || near.any(p, 9)) run.push(p);
        else { add(run, roadY(r) + KERB_H); run = []; }
      }
      add(run, roadY(r) + KERB_H);
    }
  }
  void ground;
  return out;
}

export class Pedestrians {
  readonly mesh: THREE.InstancedMesh;
  private readonly byChunk = new Map<string, Ped[]>();
  private readonly time = { value: 0 };
  private readonly aSprite: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly camRight = new THREE.Vector3();

  constructor(private readonly ground: (x: number, z: number) => number, private readonly cap: number, private readonly radius: number) {
    const tex = new THREE.CanvasTexture(drawPedestrianSheet());
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const geo = new THREE.PlaneGeometry(0.85, 1.75).translate(0, 0.875, 0);
    this.aSprite = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.aSprite.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aSprite", this.aSprite);
    const mat = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide });
    const time = this.time;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `#include <common>
attribute vec3 aSprite; // figura, fase, verso (+1 destra, -1 sinistra)
uniform float uTime;`)
        .replace("#include <beginnormal_vertex>", "vec3 objectNormal = vec3(0.0, 1.0, 0.0);")
        .replace("#include <uv_vertex>", `#include <uv_vertex>
{
  float moving = step(0.0, aSprite.y);
  float frame = moving > 0.5 ? mod(floor(uTime * 7.0 + aSprite.y), ${FRAMES}.0) : 1.0;
  float u = aSprite.z > 0.0 ? uv.x : 1.0 - uv.x;
  vMapUv = vec2((frame + u) / ${FRAMES}.0, (${VARIANTS - 1}.0 - aSprite.x + uv.y) / ${VARIANTS}.0);
}`)
        .replace("#include <project_vertex>", `
vec3 center = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
vec3 right = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]) + vec3(1e-5, 0.0, 0.0));
vec3 world = center + right * position.x + vec3(0.0, position.y, 0.0);
vec4 mvPosition = viewMatrix * vec4(world, 1.0);
gl_Position = projectionMatrix * mvPosition;`);
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.name = "pedestrians";
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  setChunk(key: string, paths: Path[], seed: number): void {
    const peds: Ped[] = [];
    let k = 0;
    for (const path of paths) {
      // ~1 pedone ogni 10 m di marciapiede, ogni 12 m nei vicoli e nelle vie pedonali
      const n = Math.floor(path.len / (path.y < 0.25 ? 12 : 10) + h2(seed, k));
      for (let i = 0; i < n; i++, k++) {
        const r = h2(seed + k, i * 1.7);
        peds.push({
          path, s: h2(seed, k * 3.3) * path.len, dir: r < 0.5 ? 1 : -1, speed: 1.0 + 0.6 * h2(k, seed),
          variant: Math.floor(h2(k * 2.1, seed) * VARIANTS), phase: h2(k, i) * 4, pause: 0, x: 0, z: 0, y: 0,
        });
      }
    }
    this.byChunk.set(key, peds);
  }

  removeChunk(key: string): void {
    this.byChunk.delete(key);
  }

  update(dt: number, camera: THREE.Camera, px: number, pz: number): void {
    this.time.value += dt;
    this.camRight.setFromMatrixColumn(camera.matrixWorld, 0);
    const near: Ped[] = [];
    const r2 = this.radius * this.radius;
    for (const peds of this.byChunk.values()) {
      for (const p of peds) {
        // posizione approssimata per la selezione: quella dell'ultimo aggiornamento
        if (p.x !== 0 || p.z !== 0) {
          const dx = p.x - px, dz = p.z - pz;
          if (dx * dx + dz * dz > r2 * 1.3) continue;
        }
        near.push(p);
      }
    }
    // si muovono tutti quelli vicini; si disegnano i più vicini al giocatore
    const shown: { p: Ped; d: number; fx: number; fz: number }[] = [];
    for (const p of near) {
      // si cammina, ogni tanto ci si ferma, in fondo si torna indietro
      if (p.pause > 0) p.pause -= dt;
      else {
        p.s += p.dir * p.speed * dt;
        if (p.s < 0 || p.s > p.path.len) { p.dir = (p.dir * -1) as 1 | -1; p.s = Math.max(0, Math.min(p.path.len, p.s)); }
        if (h2(p.phase, Math.floor(this.time.value * 0.2)) < 0.0015) p.pause = 2 + p.phase;
      }
      const c = p.path.cum;
      let i = 1;
      while (i < c.length - 1 && c[i]! < p.s) i++;
      const a = p.path.pts[i - 1]!, b = p.path.pts[i]!;
      const t = (p.s - c[i - 1]!) / (c[i]! - c[i - 1]! || 1);
      p.x = a[0] + (b[0] - a[0]) * t;
      p.z = a[1] + (b[1] - a[1]) * t;
      const dx = p.x - px, dz = p.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > r2) continue;
      shown.push({ p, d: d2, fx: (b[0] - a[0]) * p.dir, fz: (b[1] - a[1]) * p.dir });
    }
    if (shown.length > this.cap) shown.sort((u, v) => u.d - v.d);
    let n = 0;
    for (const { p, fx: mx, fz: mz } of shown) {
      if (n >= this.cap) break;
      const dx = p.x - px, dz = p.z - pz;
      // scansa il furgone: se è vicino, si sposta di lato
      let sx = 0, sz = 0;
      const d = Math.hypot(dx, dz);
      if (d < 2.2) { sx = (dx / (d || 1)) * (2.2 - d); sz = (dz / (d || 1)) * (2.2 - d); }
      p.y = this.ground(p.x, p.z) + p.path.y;
      this.m.makeTranslation(p.x + sx, p.y, p.z + sz);
      this.mesh.setMatrixAt(n, this.m);
      // verso dello sprite: a destra se cammina verso la destra dello schermo
      const facing = mx * this.camRight.x + mz * this.camRight.z >= 0 ? 1 : -1;
      this.aSprite.setXYZ(n, p.variant, p.pause > 0 ? -1 : p.phase, facing);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.aSprite.needsUpdate = true;
  }
}
