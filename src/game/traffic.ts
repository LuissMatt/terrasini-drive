import * as THREE from "three";
import type { CollisionWorld } from "../vehicle/collisions";
import { carGeometry, PartsBuilder, vanGeometry, type Spot } from "../world/details";
import type { CityData, GraphEdge, Vec2 } from "../world/types";

/**
 * Traffico: auto, Ape e autobus che girano sul grafo stradale attorno al giocatore.
 * Tengono la destra, rispettano i sensi unici, mantengono la distanza da chi precede (giocatore compreso)
 * e agli incroci si danno precedenza: l'incrocio è "prenotato" da chi arriva per primo, gli altri aspettano.
 * Urtati dal giocatore, escono di strada scivolando (il giocatore non si ferma).
 * Tutto in tre InstancedMesh (una draw call per tipo).
 */

const enum Kind { Car = 0, Ape = 1, Bus = 2, Van = 3 }
const SPEC = [
  { len: 3.9, wid: 1.7, max: 10, lane: 0.95 }, // auto ~36 km/h
  { len: 2.9, wid: 1.4, max: 6.5, lane: 0.85 }, // Ape ~23 km/h
  { len: 10.5, wid: 2.3, max: 8, lane: 1.0 }, // autobus ~29 km/h
  { len: 4.4, wid: 1.72, max: 0, lane: 0 }, // furgone (solo quelli in sosta, quando vengono urtati)
];
const CAR_KINDS = new Set(["secondary", "tertiary", "residential", "unclassified", "primary"]);
const BUS_KINDS = new Set(["secondary", "tertiary", "primary"]);
const CAR_COLORS = ["#ecebe6", "#b9bcbf", "#8e9296", "#a83a30", "#2f5d8c", "#2a2b2d", "#ecebe6", "#c9c2ad"].map((c) => new THREE.Color(c));
const APE_COLORS = ["#7fa9c9", "#e8e5da", "#5f8a54", "#c8a23a"].map((c) => new THREE.Color(c));
const BUS_COLOR = new THREE.Color("#ffffff");

interface Step { e: GraphEdge; fwd: boolean }
interface Agent {
  kind: Kind;
  e: GraphEdge; fwd: boolean; s: number;
  speed: number;
  next: Step | null;
  x: number; z: number; dx: number; dz: number; heading: number;
  color: THREE.Color;
  /** Secondi fermo: oltre un limite si toglie (ingorghi). */
  stuck: number;
  /** Urtato dal giocatore: scivola via dalla strada girando su sé stesso, poi resta fermo e sparisce. */
  knocked: { vx: number; vz: number; spin: number; t: number } | null;
  /** Era parcheggiata: non conta nel traffico e, spostata, resta dove si ferma. */
  parked?: boolean;
  /** Altezza da terra del disegno (le auto in sosta stanno sul livello della strada). */
  lift?: number;
}

function apeGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(1.3, 1.25, 1.15, 0, 1.02, 0.85, "#ffffff") // cabina
    .box(1.22, 0.5, 0.05, 0, 1.35, 1.43, "#3a434b") // parabrezza
    .box(1.36, 0.08, 1.2, 0, 1.68, 0.85, "#ffffff")
    .box(1.4, 0.12, 1.65, 0, 0.62, -0.7, "#6b6f72") // pianale
    .box(1.4, 0.42, 0.06, 0, 0.88, -1.5, "#ffffff") // sponde
    .box(0.06, 0.42, 1.6, -0.68, 0.88, -0.7, "#ffffff")
    .box(0.06, 0.42, 1.6, 0.68, 0.88, -0.7, "#ffffff")
    .box(0.22, 0.12, 0.04, 0, 0.75, 1.44, "#fff4d0");
  b.add(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 8), 0, 0.24, 1.1, "#202020", 0, Math.PI / 2);
  for (const x of [-0.6, 0.6]) b.add(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 8), x, 0.24, -0.9, "#202020", 0, Math.PI / 2);
  return b.build();
}

function busGeometry(): THREE.BufferGeometry {
  const b = new PartsBuilder()
    .box(2.3, 0.95, 10.4, 0, 0.85, 0, "#d9822b") // fascia bassa arancione
    .box(2.32, 1.05, 10.2, 0, 1.85, 0, "#2c3238") // finestrini
    .box(2.3, 0.45, 10.4, 0, 2.6, 0, "#f2efe8") // tetto
    .box(1.8, 0.2, 3.0, 0, 2.92, -1.0, "#d8d6cf") // clima
    .box(2.2, 1.1, 0.06, 0, 1.85, 5.2, "#232a30") // parabrezza
    .box(2.34, 0.25, 10.42, 0, 1.38, 0, "#f2efe8") // filetto
    .box(0.35, 0.16, 0.04, -0.8, 0.75, 5.21, "#fff4d0")
    .box(0.35, 0.16, 0.04, 0.8, 0.75, 5.21, "#fff4d0")
    .box(0.3, 0.2, 0.04, -0.9, 0.8, -5.21, "#b83a2e")
    .box(0.3, 0.2, 0.04, 0.9, 0.8, -5.21, "#b83a2e");
  for (const z of [3.4, -3.0]) for (const x of [-1.05, 1.05]) b.add(new THREE.CylinderGeometry(0.48, 0.48, 0.3, 10), x, 0.48, z, "#1c1c1c", 0, Math.PI / 2);
  return b.build();
}

export class Traffic {
  readonly group = new THREE.Group();
  private readonly agents: Agent[] = [];
  private readonly meshes: THREE.InstancedMesh[];
  private readonly out: Step[][];
  private readonly cum = new Map<GraphEdge, Float32Array>();
  private readonly edges: GraphEdge[];
  private readonly busEdges: GraphEdge[];
  /** Incrocio → agente che lo sta attraversando. */
  private readonly reserved = new Map<number, Agent>();
  private readonly degree: number[];
  private rng = 12345;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly yAxis = new THREE.Vector3(0, 1, 0);

  constructor(
    city: CityData, private readonly ground: (x: number, z: number) => number,
    private readonly count: number, private readonly radius: number, material: THREE.Material, shadows: boolean,
  ) {
    this.group.name = "traffic";
    const nodes = city.graph.nodes.length;
    this.out = Array.from({ length: nodes }, () => []);
    this.degree = new Array<number>(nodes).fill(0);
    this.edges = [];
    for (const e of city.graph.edges) {
      if (e.blocked || !CAR_KINDS.has(e.kind) || e.points.length < 2) continue;
      this.edges.push(e);
      this.out[e.a]!.push({ e, fwd: true });
      if (!e.oneway) this.out[e.b]!.push({ e, fwd: false });
      this.degree[e.a]!++;
      this.degree[e.b]!++;
      const c = new Float32Array(e.points.length);
      for (let i = 1; i < e.points.length; i++) c[i] = c[i - 1]! + Math.hypot(e.points[i]![0] - e.points[i - 1]![0], e.points[i]![1] - e.points[i - 1]![1]);
      this.cum.set(e, c);
    }
    this.busEdges = this.edges.filter((e) => BUS_KINDS.has(e.kind));
    const caps = [count + 24, Math.ceil(count * 0.25), Math.max(2, Math.ceil(count * 0.12)), 10];
    this.meshes = [carGeometry(), apeGeometry(), busGeometry(), vanGeometry()].map((g, i) => {
      const mesh = new THREE.InstancedMesh(g, material, caps[i]!);
      mesh.count = 0;
      mesh.castShadow = shadows;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(caps[i]! * 3), 3);
      this.group.add(mesh);
      return mesh;
    });
  }

  private rand(): number {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }

  private len(e: GraphEdge): number {
    const c = this.cum.get(e)!;
    return c[c.length - 1]!;
  }

  /** Punto e direzione di marcia a distanza s lungo l'arco (nel verso di percorrenza). */
  private sample(e: GraphEdge, fwd: boolean, s: number, out: { x: number; z: number; dx: number; dz: number }): void {
    const c = this.cum.get(e)!, L = c[c.length - 1]!;
    const d = fwd ? s : L - s;
    let i = 1;
    while (i < c.length - 1 && c[i]! < d) i++;
    const a = e.points[i - 1]!, b = e.points[i]!;
    const seg = c[i]! - c[i - 1]! || 1;
    const t = Math.max(0, Math.min(1, (d - c[i - 1]!) / seg));
    out.x = a[0] + (b[0] - a[0]) * t;
    out.z = a[1] + (b[1] - a[1]) * t;
    const sg = fwd ? 1 : -1;
    out.dx = ((b[0] - a[0]) / seg) * sg;
    out.dz = ((b[1] - a[1]) / seg) * sg;
  }

  private endNode(a: { e: GraphEdge; fwd: boolean }): number {
    return a.fwd ? a.e.b : a.e.a;
  }

  private chooseNext(a: Agent): Step | null {
    const node = this.endNode(a);
    let opts = this.out[node]!.filter((o) => o.e !== a.e);
    if (a.kind === Kind.Bus) {
      const big = opts.filter((o) => BUS_KINDS.has(o.e.kind));
      if (big.length) opts = big;
    }
    if (!opts.length) {
      // strada senza uscita: inversione (se il senso unico lo permette)
      const back = this.out[node]!.find((o) => o.e === a.e);
      return back ?? null;
    }
    return opts[Math.floor(this.rand() * opts.length)]!;
  }

  private spawn(px: number, pz: number, heading: number): void {
    const busCount = this.agents.filter((a) => a.kind === Kind.Bus).length;
    const apeCount = this.agents.filter((a) => a.kind === Kind.Ape).length;
    const r = this.rand();
    const kind = r < 0.08 && busCount < this.meshes[2]!.instanceMatrix.count && this.busEdges.length ? Kind.Bus
      : r < 0.3 && apeCount < this.meshes[1]!.instanceMatrix.count ? Kind.Ape : Kind.Car;
    const pool = kind === Kind.Bus ? this.busEdges : this.edges;
    const tmp = { x: 0, z: 0, dx: 0, dz: 0 };
    for (let tries = 0; tries < 25; tries++) {
      const e = pool[Math.floor(this.rand() * pool.length)]!;
      const L = this.len(e);
      if (L < SPEC[kind]!.len + 4) continue;
      const fwd = e.oneway ? true : this.rand() < 0.5;
      const s = SPEC[kind]!.len / 2 + this.rand() * (L - SPEC[kind]!.len);
      this.sample(e, fwd, s, tmp);
      const d = Math.hypot(tmp.x - px, tmp.z - pz);
      // né troppo vicino (comparirebbe davanti agli occhi) né oltre il raggio
      // dietro al giocatore può comparire più vicino: non si vede
      const behind = (tmp.x - px) * Math.sin(heading) + (tmp.z - pz) * Math.cos(heading) < 0;
      if (d < (behind ? 25 : 55) || d > this.radius) continue;
      if (this.agents.some((o) => Math.hypot(o.x - tmp.x, o.z - tmp.z) < 14)) continue;
      const palette = kind === Kind.Ape ? APE_COLORS : CAR_COLORS;
      const a: Agent = {
        kind, e, fwd, s, speed: SPEC[kind]!.max * 0.6, next: null, x: tmp.x, z: tmp.z, dx: tmp.dx, dz: tmp.dz,
        heading: Math.atan2(tmp.dx, tmp.dz), color: kind === Kind.Bus ? BUS_COLOR : palette[Math.floor(this.rand() * palette.length)]!, stuck: 0, knocked: null,
      };
      this.agents.push(a);
      return;
    }
  }

  private remove(a: Agent): void {
    for (const [k, v] of this.reserved) if (v === a) this.reserved.delete(k);
    this.agents.splice(this.agents.indexOf(a), 1);
  }

  update(dt: number, player: { x: number; z: number; speed: number; heading: number }): void {
    if (!this.edges.length) return;
    const { x: px, z: pz } = player;
    for (const a of [...this.agents]) {
      if (Math.hypot(a.x - px, a.z - pz) > this.radius + 60 || a.stuck > 25 || (a.knocked && !a.parked && a.knocked.t > 25)) this.remove(a);
    }
    // pochi alla volta, per non far comparire un gruppo intero nello stesso fotogramma
    const moving = this.agents.filter((a) => !a.parked).length;
    for (let k = 0; k < 4 && moving + k < this.count; k++) this.spawn(px, pz, player.heading);

    const tmp = { x: 0, z: 0, dx: 0, dz: 0 };
    for (const a of this.agents) {
      const sp = SPEC[a.kind]!;
      if (a.knocked || a.parked) { if (a.knocked) this.slide(a, dt); continue; }
      const L = this.len(a.e);
      let target = a.e.kind === "residential" || a.e.kind === "unclassified" ? sp.max * 0.8 : sp.max;

      // chi precede: altri veicoli e il giocatore, davanti e nella stessa corsia (circa)
      let gap = Infinity;
      for (const b of this.agents) {
        if (b === a) continue;
        const vx = b.x - a.x, vz = b.z - a.z;
        const along = vx * a.dx + vz * a.dz;
        if (along <= 0 || along > 25) continue;
        const lat = Math.abs(vx * a.dz - vz * a.dx);
        if (lat > 2.4 || b.dx * a.dx + b.dz * a.dz < -0.3) continue;
        gap = Math.min(gap, along - (sp.len + SPEC[b.kind]!.len) / 2);
      }
      {
        const vx = px - a.x, vz = pz - a.z;
        const along = vx * a.dx + vz * a.dz;
        const lat = Math.abs(vx * a.dz - vz * a.dx);
        if (along > 0 && along < 25 && lat < 2.6) gap = Math.min(gap, along - sp.len / 2 - 1.4);
      }
      if (gap < Infinity) target = Math.min(target, Math.max(0, (gap - 2) * 0.9));

      // incrocio in arrivo: prenotazione; chi lo trova occupato si ferma prima
      const node = this.endNode(a);
      const rem = L - a.s;
      if (this.degree[node]! >= 3 && rem < 12) {
        if (!a.next) a.next = this.chooseNext(a);
        const r = this.reserved.get(node);
        if (r && r !== a && this.agents.includes(r)) {
          target = Math.min(target, Math.max(0, (rem - sp.len / 2 - 3) * 0.8));
        } else {
          // il giocatore che sta attraversando ha la precedenza
          const np = this.nodePos(a);
          const dp = Math.hypot(np[0] - px, np[1] - pz);
          if (dp < 9 && Math.abs(player.speed) > 1 && rem > 4) target = Math.min(target, Math.max(0, (rem - sp.len / 2 - 3) * 0.8));
          else this.reserved.set(node, a);
        }
      }

      const acc = target > a.speed ? 2.5 : 6;
      a.speed += Math.max(-acc * dt, Math.min(acc * dt, target - a.speed));
      a.stuck = a.speed < 0.3 ? a.stuck + dt : 0;
      a.s += a.speed * dt;
      while (a.s > this.len(a.e)) {
        a.s -= this.len(a.e);
        const n = a.next ?? this.chooseNext(a);
        if (!n) { a.s = this.len(a.e); a.speed = 0; a.stuck = 99; break; }
        a.e = n.e; a.fwd = n.fwd; a.next = null;
      }
      // libera l'incrocio appena lasciato
      const from = a.fwd ? a.e.a : a.e.b;
      if (a.s > sp.len / 2 + 3 && this.reserved.get(from) === a) this.reserved.delete(from);

      this.sample(a.e, a.fwd, a.s, tmp);
      a.dx = tmp.dx; a.dz = tmp.dz;
      // tiene la destra
      // a senso unico si sta in mezzo alla carreggiata (con la sosta ai due lati, come nelle vie del paese)
      const lane = a.e.oneway ? 0 : Math.min(sp.lane, a.e.kind === "residential" || a.e.kind === "unclassified" ? 0.8 : sp.lane);
      a.x = tmp.x - tmp.dz * lane;
      a.z = tmp.z + tmp.dx * lane;
      // sterzata morbida
      const want = Math.atan2(tmp.dx, tmp.dz);
      let dh = want - a.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      a.heading += dh * Math.min(1, dt * 8);
    }

    // istanze
    const n = [0, 0, 0];
    for (const a of this.agents) {
      const mesh = this.meshes[a.kind]!;
      const i = n[a.kind]!;
      if (i >= mesh.instanceMatrix.count) continue;
      this.q.setFromAxisAngle(this.yAxis, a.heading);
      this.v.set(a.x, this.ground(a.x, a.z) + (a.lift ?? 0.17), a.z);
      this.m.compose(this.v, this.q, this.one);
      mesh.setMatrixAt(i, this.m);
      mesh.setColorAt(i, a.color);
      n[a.kind] = i + 1;
    }
    this.meshes.forEach((mesh, k) => {
      mesh.count = n[k]!;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });
  }

  private nodePos(a: Agent): Vec2 {
    const e = a.e;
    return a.fwd ? e.points[e.points.length - 1]! : e.points[0]!;
  }

  /**
   * Urto col giocatore: il veicolo urtato viene sbalzato di lato e fuori strada, il giocatore non si ferma
   * (perde solo un po' di velocità). Ritorna l'intensità per il suono (0 = nessun urto nuovo).
   */
  collide(p: { x: number; z: number; speed: number; heading: number }, radius = 0.9): number {
    let hit = 0;
    this.wakeParked(p.x, p.z, radius);
    const hx = Math.sin(p.heading), hz = Math.cos(p.heading);
    for (const a of this.agents) {
      const sp = SPEC[a.kind]!;
      const vx = a.x - p.x, vz = a.z - p.z;
      if (vx * vx + vz * vz > (sp.len / 2 + radius + 1) ** 2) continue;
      const fx = Math.sin(a.heading), fz = Math.cos(a.heading);
      const lz = -(vx * fx + vz * fz), lx = -(vx * fz - vz * fx); // giocatore nel riferimento del veicolo
      const ox = sp.wid / 2 + radius - Math.abs(lx), oz = sp.len / 2 + radius - Math.abs(lz);
      if (ox <= 0 || oz <= 0) continue;
      // il veicolo esce dalla sovrapposizione (si sposta lui, non il giocatore)
      if (ox < oz) { const s = -(Math.sign(lx) || 1); a.x += fz * ox * s; a.z += -fx * ox * s; }
      else { const s = -(Math.sign(lz) || 1); a.x += fx * oz * s; a.z += fz * oz * s; }
      // spinta: verso dove va il giocatore e di lato (dalla parte in cui si trova il veicolo), almeno 5 m/s
      const side = Math.sign(vx * hz - vz * hx) || 1; // >0: il veicolo è alla destra del giocatore
      const sx = hz * side, sz = -hx * side;
      const v = Math.max(5, Math.abs(p.speed) * 0.9);
      const fwd = Math.sign(p.speed) || 1;
      const kx = (hx * 0.55 * fwd + sx) * v, kz = (hz * 0.55 * fwd + sz) * v;
      const fresh = !a.knocked;
      if (a.knocked) { a.knocked.vx += kx * 0.5; a.knocked.vz += kz * 0.5; }
      else a.knocked = { vx: kx, vz: kz, spin: (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 2) * Math.min(1, v / 8), t: 0 };
      a.speed = 0; a.next = null;
      for (const [k, r] of this.reserved) if (r === a) this.reserved.delete(k);
      if (fresh) {
        hit = Math.max(hit, Math.min(1, 0.3 + Math.abs(p.speed) / 14));
        p.speed *= a.kind === Kind.Bus ? 0.75 : 0.9;
      }
    }
    return hit;
  }

  /**
   * Auto e furgoni in sosta dei chunk caricati: sono istanze fisse dei dettagli. Quando il giocatore ci arriva
   * addosso, l'istanza viene tolta dalla lista del chunk e diventa un veicolo del traffico, che l'urto sbalza via.
   */
  setParked(key: string, cars: Spot[] | null, vans: Spot[] | null): void {
    if (cars || vans) this.parkedSpots.set(key, { cars: cars ?? [], vans: vans ?? [] });
    else this.parkedSpots.delete(key);
  }
  private readonly parkedSpots = new Map<string, { cars: Spot[]; vans: Spot[] }>();
  /** Vero quando un'auto in sosta è stata tolta dai dettagli: chi disegna i dettagli deve aggiornarli. */
  parkedChanged = false;

  private wakeParked(x: number, z: number, radius: number): void {
    for (const lists of this.parkedSpots.values()) {
      for (const [list, kind] of [[lists.cars, Kind.Car], [lists.vans, Kind.Van]] as const) {
        const sp = SPEC[kind]!;
        for (let i = list.length - 1; i >= 0; i--) {
          const s = list[i]!;
          const vx = x - s.x, vz = z - s.z;
          if (vx * vx + vz * vz > (sp.len / 2 + radius + 0.3) ** 2) continue;
          const fx = Math.sin(s.rot), fz = Math.cos(s.rot);
          if (Math.abs(vx * fz - vz * fx) > sp.wid / 2 + radius + 0.05 || Math.abs(vx * fx + vz * fz) > sp.len / 2 + radius + 0.05) continue;
          list.splice(i, 1);
          this.parkedChanged = true;
          this.agents.push({
            kind, e: this.edges[0]!, fwd: true, s: 0, speed: 0, next: null,
            x: s.x, z: s.z, dx: fx, dz: fz, heading: s.rot, color: s.color ?? CAR_COLORS[0]!, stuck: 0,
            knocked: null, parked: true, lift: s.y - this.ground(s.x, s.z),
          });
        }
      }
    }
  }

  /** Veicolo urtato: scivola con attrito, gira su sé stesso e rimbalza sui muri. */
  private slide(a: Agent, dt: number): void {
    const k = a.knocked!;
    k.t += dt;
    const v = Math.hypot(k.vx, k.vz);
    if (v > 1e-3) {
      const nv = Math.max(0, v - 7 * dt); // gomme che strisciano: ~7 m/s²
      k.vx *= nv / v; k.vz *= nv / v;
    }
    k.spin *= Math.exp(-2.2 * dt);
    a.x += k.vx * dt; a.z += k.vz * dt;
    a.heading += k.spin * dt;
    if (this.walls) {
      const q: Vec2 = [a.x, a.z];
      const c = this.walls.resolveCircle(q, SPEC[a.kind]!.wid / 2 + 0.1);
      if (c) {
        a.x = q[0]; a.z = q[1];
        const into = k.vx * c.nx + k.vz * c.nz;
        if (into < 0) { k.vx -= 1.4 * into * c.nx; k.vz -= 1.4 * into * c.nz; k.vx *= 0.5; k.vz *= 0.5; }
      }
    }
    a.dx = Math.sin(a.heading); a.dz = Math.cos(a.heading);
  }

  /** Muri degli edifici: le auto urtate ci sbattono contro invece di attraversarli. */
  setWalls(w: CollisionWorld): void {
    this.walls = w;
  }
  private walls: CollisionWorld | null = null;

  get active(): number {
    return this.agents.length;
  }
}
