/**
 * Simulazione di guida senza grafica (verifica della Fase 3):
 * 1. un pilota automatico segue il grafo stradale da Piazza Duomo al porto,
 *    con la fisica e le collisioni del gioco, e controlla che il veicolo non entri mai in un edificio;
 * 2. test d'urto: a tutta velocità contro un muro, il veicolo non lo attraversa.
 *
 *   npx tsx scripts/sim-drive.ts
 */
import { readFileSync } from "node:fs";
import { CollisionWorld } from "../src/vehicle/collisions.ts";
import { VehiclePhysics, type DriveInput } from "../src/vehicle/physics.ts";
import { breakwaterOutline, extendRing, PIER_TOP } from "../src/world/sea.ts";
import { Terrain } from "../src/world/terrain.ts";
import { SurfaceIndex } from "../src/world/surface.ts";
import type { Building, ChunkData, CityData, Vec2 } from "../src/world/types.ts";
import { MissionManager, type MissionEvent } from "../src/game/missions.ts";
import { RoadGraph } from "../src/game/route.ts";
import { placeProps } from "../src/world/props.ts";

const city = JSON.parse(readFileSync("public/data/city.json", "utf8")) as CityData;
const tRef = city.meta.terrain;
const terrain = tRef
  ? Terrain.fromBuffer(tRef, new Uint8Array(readFileSync(`public/data/${tRef.file}`)).buffer)
  : Terrain.flat(city.meta.bounds);
const walls = new CollisionWorld();
const buildings: Building[] = [];
let parkedCars = 0;
for (const ref of city.chunks) {
  const c = JSON.parse(readFileSync(`public/data/${ref.file}`, "utf8")) as ChunkData;
  walls.addChunk(c.key, c.buildings);
  buildings.push(...c.buildings);
  // auto parcheggiate: ostacoli come nel gioco
  const props = placeProps(c, city.meta.chunkSize, terrain.at, city.trees ?? [], city.pois);
  // (nel gioco le auto in sosta si spostano se urtate; qui restano ostacoli fissi, caso peggiore per l'autopilota)
  walls.addRings(`cars_${c.key}`, [...props.carRings, ...props.parkedRings]);
  parkedCars += props.carRings.length + props.parkedRings.length;
}
console.log(`(ostacoli in più: auto parcheggiate e tronchi, ${parkedCars})`);
walls.addRings("breakwaters", city.lines.filter((l) => l.kind === "breakwater").map(breakwaterOutline));
const surface = new SurfaceIndex(city, city.sea.map((r) => extendRing(r, city.meta.bounds)));
surface.setGround(terrain.at, PIER_TOP);

// ── edifici con bbox per il controllo "dentro un edificio"
const bb = buildings.map((b) => {
  const xs = b.outline.map((p) => p[0]), zs = b.outline.map((p) => p[1]);
  return { b, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
});
function inRing(x: number, z: number, r: Vec2[]): boolean {
  let ins = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!, [xj, zj] = r[j]!;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) ins = !ins;
  }
  return ins;
}
function insideBuilding(x: number, z: number): Building | null {
  for (const e of bb) {
    if (x < e.minX || x > e.maxX || z < e.minZ || z > e.maxZ) continue;
    if (inRing(x, z, e.b.outline) && !(e.b.holes ?? []).some((h) => inRing(x, z, h))) return e.b;
  }
  return null;
}

// ── percorso sul grafo (Dijkstra, ignorando i sensi unici)
function nearestNode(p: Vec2): number {
  let best = 0, d = Infinity;
  city.graph.nodes.forEach((n, i) => {
    const k = Math.hypot(n.p[0] - p[0], n.p[1] - p[1]);
    if (k < d) { d = k; best = i; }
  });
  return best;
}
function route(from: number, to: number): Vec2[] {
  const adj = new Map<number, { to: number; e: number; fwd: boolean }[]>();
  city.graph.edges.forEach((e, i) => {
    (adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push({ to: e.b, e: i, fwd: true });
    (adj.get(e.b) ?? adj.set(e.b, []).get(e.b)!).push({ to: e.a, e: i, fwd: false });
  });
  const dist = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, { node: number; e: number; fwd: boolean }>();
  const open = new Set([from]);
  while (open.size) {
    let u = -1, du = Infinity;
    for (const n of open) if ((dist.get(n) ?? Infinity) < du) { du = dist.get(n)!; u = n; }
    open.delete(u);
    if (u === to) break;
    for (const a of adj.get(u) ?? []) {
      const nd = du + city.graph.edges[a.e]!.length;
      if (nd < (dist.get(a.to) ?? Infinity)) { dist.set(a.to, nd); prev.set(a.to, { node: u, e: a.e, fwd: a.fwd }); open.add(a.to); }
    }
  }
  const pts: Vec2[] = [];
  for (let n = to; n !== from; ) {
    const p = prev.get(n);
    if (!p) throw new Error("nessun percorso");
    const e = city.graph.edges[p.e]!;
    const seg = p.fwd ? e.points : e.points.slice().reverse();
    pts.unshift(...seg.slice(1));
    n = p.node;
  }
  pts.unshift(city.graph.nodes[from]!.p);
  return pts;
}

// ── pilota automatico (pure pursuit)
function drive(path: Vec2[], maxSeconds: number) {
  const phys = new VehiclePhysics(walls, surface);
  const h0 = Math.atan2(path[1]![0] - path[0]![0], path[1]![1] - path[0]![1]);
  phys.place(path[0]!, h0);
  const input: DriveInput = { throttle: false, brake: false, left: false, right: false, handbrake: false };
  const dt = 1 / 60;
  let idx = 0, t = 0, contacts = 0, maxKmh = 0, insideHits = 0, offroadTime = 0, stuck = 0;
  const end = path[path.length - 1]!;
  while (t < maxSeconds) {
    // punto obiettivo davanti sul percorso
    while (idx < path.length - 1 && Math.hypot(path[idx]![0] - phys.x, path[idx]![1] - phys.z) < 6) idx++;
    const target = path[idx]!;
    const want = Math.atan2(target[0] - phys.x, target[1] - phys.z);
    let d = want - phys.heading;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    input.left = d > 0.04;
    input.right = d < -0.04;
    // rallenta nelle curve strette
    const limit = Math.abs(d) > 0.6 ? 12 : Math.abs(d) > 0.25 ? 25 : 45;
    input.throttle = phys.kmh < limit;
    input.brake = phys.kmh > limit + 8;
    phys.update(input, dt);
    t += dt;
    if (phys.impact > 0) contacts++;
    if (phys.surface.kind === "offroad") offroadTime += dt;
    maxKmh = Math.max(maxKmh, phys.kmh);
    if (insideBuilding(phys.x, phys.z)) insideHits++;
    stuck = phys.kmh < 1 ? stuck + dt : 0;
    if (stuck > 5) break;
    if (Math.hypot(end[0] - phys.x, end[1] - phys.z) < 8) return { ok: true, t, contacts, maxKmh, insideHits, offroadTime, pos: [phys.x, phys.z] };
  }
  return { ok: false, t, contacts, maxKmh, insideHits, offroadTime, pos: [phys.x, phys.z] };
}

let failed = false;
const check = (name: string, cond: boolean, info: string) => {
  console.log(`${cond ? "✓" : "✗"} ${name} — ${info}`);
  if (!cond) failed = true;
};

// 1) Piazza Duomo → porto
const poi = (id: string) => city.pois.find((p) => p.id === id)!.pos;
const path = route(nearestNode(poi("piazza-duomo")), nearestNode(poi("porto")));
const len = path.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - path[i - 1]![0], p[1] - path[i - 1]![1]) : 0), 0);
const r = drive(path, 240);
check("centro → porto", r.ok, `${len.toFixed(0)} m in ${r.t.toFixed(1)} s, max ${r.maxKmh.toFixed(0)} km/h, contatti muro ${r.contacts} frame, fuori strada ${r.offroadTime.toFixed(1)} s, arrivo [${r.pos.map((v) => v.toFixed(0))}]`);
check("mai dentro un edificio", r.insideHits === 0, `${r.insideHits} frame dentro`);

// 2) Velocità massima su rettilineo
{
  // solo dinamica longitudinale, su strada e senza ostacoli
  let tTo50 = -1;
  const inp: DriveInput = { throttle: true, brake: false, left: false, right: false, handbrake: false };
  const fakeWalls = new CollisionWorld();
  const p2 = new VehiclePhysics(fakeWalls, { at: () => ({ kind: "road" }), heightAt: () => 0 } as unknown as SurfaceIndex);
  p2.place([0, 0], 0);
  for (let i = 0; i < 60 * 20; i++) {
    p2.update(inp, 1 / 60);
    if (tTo50 < 0 && p2.kmh >= 50) tTo50 = i / 60;
  }
  check("velocità massima ≈ 60 km/h", p2.kmh > 57 && p2.kmh <= 60.5, `${p2.kmh.toFixed(1)} km/h dopo 20 s, 0→50 in ${tTo50.toFixed(1)} s`);
}

// 3) Urto frontale a tutta velocità contro gli edifici: mai attraversati
{
  let through = 0, tests = 0;
  const sample = buildings.filter((_, i) => i % 40 === 0);
  for (const b of sample) {
    // parte da 30 m a sud del baricentro e punta dritto verso l'edificio
    const cx = b.outline.reduce((s, p) => s + p[0], 0) / b.outline.length;
    const cz = b.outline.reduce((s, p) => s + p[1], 0) / b.outline.length;
    for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const sx = cx - Math.sin(ang) * 30, sz = cz - Math.cos(ang) * 30;
      if (insideBuilding(sx, sz)) continue;
      const ph = new VehiclePhysics(walls, { at: () => ({ kind: "road" }), heightAt: () => 0 } as unknown as SurfaceIndex);
      ph.place([sx, sz], ang);
      ph.speed = 60 / 3.6;
      const inp: DriveInput = { throttle: true, brake: false, left: false, right: false, handbrake: false };
      let inside = false;
      for (let i = 0; i < 60 * 6; i++) {
        ph.update(inp, 1 / 60);
        if (insideBuilding(ph.x, ph.z) === b) inside = true;
      }
      tests++;
      if (inside) through++;
    }
  }
  check("urti a 60 km/h", through === 0, `${tests} prove, ${through} attraversamenti`);
}

// 4) Verso il mare dal lungomare e dal porto: il veicolo si ferma sulla riva
{
  let inSea = 0, tests = 0;
  for (const id of ["lungomare", "porto", "palazzo-aumale", "cala-rossa"]) {
    const start = city.graph.nodes[nearestNode(poi(id))]!.p;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const ph = new VehiclePhysics(new CollisionWorld(), surface); // senza edifici: solo il mare
      ph.place(start, ang);
      const inp: DriveInput = { throttle: true, brake: false, left: false, right: false, handbrake: false };
      for (let i = 0; i < 60 * 15; i++) {
        ph.update(inp, 1 / 60);
        if (surface.at([ph.x, ph.z]).kind === "blocked") inSea++;
      }
      tests++;
    }
  }
  check("non si entra in mare", inSea === 0, `${tests} prove verso tutte le direzioni, ${inSea} frame in acqua`);
}

// 5) Fuori strada si rallenta
{
  const off = new VehiclePhysics(new CollisionWorld(), { at: () => ({ kind: "offroad" }), heightAt: () => 0 } as unknown as SurfaceIndex);
  off.place([0, 0], 0);
  const inp: DriveInput = { throttle: true, brake: false, left: false, right: false, handbrake: false };
  for (let i = 0; i < 60 * 20; i++) off.update(inp, 1 / 60);
  check("fuori strada più lento", off.kmh < 40, `velocità massima fuori strada ${off.kmh.toFixed(1)} km/h`);
}

// 6) Missioni di consegna complete, guidate seguendo il navigatore del gioco
{
  const graph = new RoadGraph(city);
  const startNode = graph.nearestNode(poi("piazza-duomo"));
  let delivered = 0, failedM = 0, inside = 0;
  const details: string[] = [];
  for (const seed of [1, 2, 3, 4, 5]) {
    const mm = new MissionManager(graph, city.pois, startNode, seed);
    const events: MissionEvent["type"][] = [];
    mm.on((e) => events.push(e.type));
    const ph = new VehiclePhysics(walls, surface);
    ph.place(graph.nodePos(startNode), 0);
    const m = mm.start([ph.x, ph.z])!;
    const inp: DriveInput = { throttle: false, brake: false, left: false, right: false, handbrake: false };
    let t = 0, stuck = 0, reverse = 0;
    while (t < 600 && m.phase !== "done" && m.phase !== "failed") {
      const pos: Vec2 = [ph.x, ph.z];
      mm.update(pos, 1 / 60);
      // pilota: guarda più avanti quando va veloce, rallenta se la strada più avanti curva
      const near = mm.pointAhead(pos, 8 + Math.abs(ph.speed) * 0.9) ?? pos;
      const far = mm.pointAhead(pos, 20 + Math.abs(ph.speed) * 1.5) ?? pos;
      const ang = (q: Vec2) => {
        const a = Math.atan2(q[0] - ph.x, q[1] - ph.z) - ph.heading;
        return Math.atan2(Math.sin(a), Math.cos(a));
      };
      // la curva che arriva: angolo tra la direzione verso il punto vicino e quella verso il punto lontano
      const d = ang(near);
      let bend = Math.abs(ang(far) - d);
      bend = Math.max(Math.min(bend, 2 * Math.PI - bend), Math.abs(d) * 0.6);
      const limit = bend > 1.0 ? 12 : bend > 0.5 ? 20 : bend > 0.25 ? 32 : 50;
      if (reverse > 0) {
        reverse -= 1 / 60;
        inp.throttle = false; inp.brake = true;
        inp.left = d < 0; inp.right = d > 0; // in retromarcia lo sterzo è invertito
      } else {
        // pure pursuit: angolo di sterzo ideale verso il punto davanti, inseguito con i tasti
        const look = Math.max(4, Math.hypot(near[0] - ph.x, near[1] - ph.z));
        const want = Math.atan((2 * 1.9 * Math.sin(d)) / look);
        inp.left = ph.steer < want - 0.03;
        inp.right = ph.steer > want + 0.03;
        inp.throttle = ph.kmh < limit;
        inp.brake = ph.kmh > limit + 6;
        stuck = ph.kmh < 3 ? stuck + 1 / 60 : 0;
        if (stuck > 1.5) { reverse = 2.5; stuck = 0; }
      }
      ph.update(inp, 1 / 60);
      if (insideBuilding(ph.x, ph.z)) inside++;
      t += 1 / 60;
    }
    if (m.phase === "done") delivered++; else failedM++;
    details.push(`${m.from.name} → ${m.to.name}: ${m.phase}, ${m.distance.toFixed(0)} m, limite ${m.timeLimit} s, avanzati ${m.timeLeft.toFixed(0)} s, punti ${m.score} [${events.join(",")}]`);
  }
  for (const d of details) console.log(`    ${d}`);
  check("missioni di consegna", delivered === 5 && inside === 0, `${delivered}/5 consegnate, ${failedM} fallite, ${inside} frame dentro edifici`);
}

// 7) Scogliere: dal ciglio verso il mare non si scende (pendio troppo ripido = muro)
if (!terrain.isFlat) {
  let tries = 0, fell = 0, under = 0;
  const inp: DriveInput = { throttle: true, brake: false, left: false, right: false, handbrake: false };
  for (const l of city.lines.filter((x) => x.kind === "cliff")) {
    for (let k = 1; k < l.points.length; k += 3) {
      const a = l.points[k - 1]!, b = l.points[k]!;
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
      // le due normali: il lato più alto è l'altopiano, si parte da lì verso il basso
      const n1: Vec2 = [-tz / tl, tx / tl];
      const s = terrain.heightAt(mx + n1[0] * 12, mz + n1[1] * 12) > terrain.heightAt(mx - n1[0] * 12, mz - n1[1] * 12) ? 1 : -1;
      const start: Vec2 = [mx + n1[0] * 12 * s, mz + n1[1] * 12 * s];
      const top = terrain.heightAt(start[0], start[1]);
      const low = terrain.heightAt(mx - n1[0] * 12 * s, mz - n1[1] * 12 * s);
      // vicino a una strada carrabile la discesa può essere una rampa vera: si esclude
      const nearRoad = city.graph.edges.some((e) => e.points.some((q) => Math.hypot(q[0] - start[0], q[1] - start[1]) < 25));
      if (top - low < 8 || nearRoad || insideBuilding(start[0], start[1]) || surface.at(start).kind === "blocked") continue;
      const ph = new VehiclePhysics(new CollisionWorld(), surface);
      ph.place(start, Math.atan2(-n1[0] * s, -n1[1] * s));
      let minY = Infinity;
      for (let i = 0; i < 60 * 4; i++) {
        ph.update(inp, 1 / 60);
        minY = Math.min(minY, ph.y);
        if (ph.y < surface.heightAt(ph.x, ph.z) - 0.1) under++;
      }
      tries++;
      if (minY < top - 4) { fell++; console.log(`    discesa da [${start.map((v) => v.toFixed(0))}] quota ${top.toFixed(1)} → ${minY.toFixed(1)}, fine [${ph.x.toFixed(0)},${ph.z.toFixed(0)}]`); }
    }
  }
  check("scogliere invalicabili", tries > 10 && fell === 0 && under === 0, `${tries} prove dal ciglio verso il mare, ${fell} discese, ${under} frame sotto il suolo`);
}

process.exit(failed ? 1 : 0);
