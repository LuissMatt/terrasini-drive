import * as THREE from "three";
import { rayToEdges } from "./buildings";
import type { Spot } from "./details";
import { densify, distToPolyline, KERB_H, NearIndex, roadSurface, roadY, SURF, sidewalkAt, sidewalkWidth } from "./roads";
import type { Building, Fence, Poi, Ring, Road, SceneItem, Tree, Vec2 } from "./types";

/**
 * Arredo urbano di un chunk, in posizioni deterministiche (stesse ad ogni caricamento):
 * lampioni lungo le strade in paese, auto parcheggiate, fili elettrici tra le case affacciate,
 * alberi e palme. Nessuna dipendenza dal DOM: lo usano anche le prove di guida (auto = ostacoli).
 */
export interface ChunkProps {
  lamp: Spot[];
  /** Pali della luce alti e zincati (periferia). */
  pole: Spot[];
  bush: Spot[];
  /** Arredo delle scene: ombrelloni, fioriere, tavolini, palme in vaso, lampioni da piazza. */
  pastorale: Spot[];
  ficus: Spot[];
  lanterna: Spot[];
  lanterna_muro: Spot[];
  bench: Spot[];
  flag_it: Spot[];
  flag_de: Spot[];
  flag_eu: Spot[];
  flag_si: Spot[];
  hedge: Spot[];
  billboard: Spot[];
  umbrella: Spot[];
  planter: Spot[];
  table: Spot[];
  palmpot: Spot[];
  lamppost: Spot[];
  car: Spot[];
  van: Spot[];
  bin: Spot[];
  tree: Spot[];
  pine: Spot[];
  palm: Spot[];
  /** Ingombro di auto parcheggiate e tronchi d'albero (rettangoli), da aggiungere alle collisioni. */
  carRings: Ring[];
  /** Ingombri delle auto e dei furgoni parcheggiati (stesso ordine di nessuno: servono solo alla simulazione). */
  parkedRings: Ring[];
  /** Fili elettrici: estremi [x, y, z] sui muri. */
  wires: [number, number, number, number, number, number][];
}

/** Numero 0..1 deterministico da due valori. */
function h2(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const CAR_COLORS = ["#e8e8e4", "#a9adb0", "#a83a30", "#2f5d8c", "#2a2b2d", "#4f6b4a", "#c8b58f", "#d8b13a", "#e8e8e4", "#a9adb0"]
  .map((c) => new THREE.Color(c));
const BIN_COLORS = ["#6b7074", "#3f7a3c", "#2f5d8c", "#d8b13a", "#6b4a30", "#6b7074"].map((c) => new THREE.Color(c));
export const CAR_LEN = 3.9;
export const CAR_WID = 1.7;

/** Lati degli edifici in una griglia, per distanze e raggi veloci. */
class EdgeGrid {
  private cells = new Map<string, Building[]>();
  constructor(buildings: Building[], private readonly cs = 30) {
    for (const b of buildings) {
      const seen = new Set<string>();
      for (const p of b.outline) {
        const k = `${Math.floor(p[0] / cs)}_${Math.floor(p[1] / cs)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(b);
      }
    }
  }
  near(p: Vec2): Building[] {
    const ix = Math.floor(p[0] / this.cs), iz = Math.floor(p[1] / this.cs);
    const out = new Set<Building>();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const bd of this.cells.get(`${ix + a}_${iz + b}`) ?? []) out.add(bd);
    return [...out];
  }
  /** Distanza dal muro più vicino. */
  dist(p: Vec2): number {
    let best = Infinity;
    for (const b of this.near(p)) best = Math.min(best, distToPolyline(p, [...b.outline, b.outline[0]!]));
    return best;
  }
  /** Primo muro lungo il raggio: distanza ed edificio. */
  ray(p: Vec2, d: Vec2): { t: number; b: Building | null } {
    let best = Infinity, hit: Building | null = null;
    for (const b of this.near(p)) {
      const t = rayToEdges(p, d, [b.outline]);
      if (t < best) { best = t; hit = b; }
    }
    return { t: best, b: hit };
  }
}

export function placeProps(
  chunk: { cx: number; cz: number; roads: Road[]; buildings: Building[]; fences?: Fence[]; items?: SceneItem[] },
  chunkSize: number, ground: (x: number, z: number) => number, trees: Tree[], pois: Poi[],
  /** Edifici dei chunk vicini (le strade al bordo del chunk vedono anche quelli). */
  neighbourBuildings: Building[] = [],
): ChunkProps {
  const out: ChunkProps = { lamp: [], pole: [], bush: [], pastorale: [], ficus: [], lanterna: [], lanterna_muro: [], bench: [], flag_it: [], flag_de: [], flag_eu: [], flag_si: [], hedge: [], billboard: [], umbrella: [], planter: [], table: [], palmpot: [], lamppost: [], car: [], van: [], bin: [], tree: [], pine: [], palm: [], carRings: [], parkedRings: [], wires: [] };
  const allB = [...chunk.buildings, ...neighbourBuildings];
  const edges = new EdgeGrid(allB);
  const near = new NearIndex(10);
  for (const b of allB) for (const p of b.outline) near.add(p);
  const others = chunk.roads.filter((r) => r.kind !== "footway");
  const inOther = (p: Vec2, self: Road, margin: number) => others.some((o) => o !== self && distToPolyline(p, o.points) < o.width / 2 + margin);
  const nearPoi = (p: Vec2) => pois.some((q) => Math.hypot(q.pos[0] - p[0], q.pos[1] - p[1]) < 16);

  for (const r of chunk.roads) {
    if (r.kind === "footway" || r.kind === "track" || r.kind === "service" || r.kind === "pedestrian") continue;
    const surf = roadSurface(r);
    const sw = sidewalkWidth(r, surf);
    const hw = r.width / 2;
    const pts = densify(r.points, 2);
    if (pts.length < 2) continue;
    const s: number[] = [0];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    const total = s[s.length - 1]!;
    // punto e direzione a distanza d lungo la strada
    const at = (d: number): { p: Vec2; dir: Vec2 } => {
      let i = 1;
      while (i < s.length - 1 && s[i]! < d) i++;
      const a = pts[i - 1]!, b = pts[i]!;
      const t = (d - s[i - 1]!) / Math.max(1e-6, s[i]! - s[i - 1]!);
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] };
    };
    const y0 = roadY(r);
    const seed = Math.abs(r.id) % 100000;

    // pali della luce (alti zincati o a pastorale) da un lato, a passo fisso, nei tratti indicati (scene)
    const s0 = r.s0 ?? 0;
    const poles = r.look?.poles;
    for (const pl of poles ?? []) {
      const first = pl.from + Math.ceil(Math.max(0, s0 - pl.from) / pl.every) * pl.every - s0;
      for (let d = first; d < total - 1 && d + s0 <= (pl.to ?? Infinity); d += pl.every) {
        if (d < 0) continue;
        const { p, dir } = at(d);
        const left: Vec2 = [-dir[1], dir[0]];
        const swHere = sidewalkAt(r, pl.side, d + s0)?.width ?? (r.look?.sidewalks?.includes(pl.side) ? sw : 0);
        const off = (hw + (swHere ? swHere - 0.35 : 0.6)) * pl.side; // left = lato +1 di offsetLine
        const q: Vec2 = [p[0] + left[0] * off, p[1] + left[1] * off];
        if (inOther(q, r, 0.6)) continue;
        out[pl.kind ?? "pole"].push({ x: q[0], y: ground(q[0], q[1]) + y0 + (swHere ? KERB_H : 0), z: q[1], rot: Math.atan2(-left[0] * pl.side, -left[1] * pl.side) });
      }
    }
    // lampioni: ogni ~26 m, lati alterni, solo in paese
    let side = h2(seed, 1) < 0.5 ? 1 : -1;
    for (let d = 6 + h2(seed, 2) * 10; !poles && d < total - 3; d += 24 + h2(seed, d) * 6, side = -side) {
      const { p, dir } = at(d);
      const left: Vec2 = [-dir[1], dir[0]];
      const off = hw + (sw ? 0.45 : 0.35);
      const q: Vec2 = [p[0] + left[0] * off * side, p[1] + left[1] * off * side];
      if (!near.any(q, 14) || inOther(q, r, 0.6) || edges.dist(q) < 0.3) continue;
      out.lamp.push({ x: q[0], y: ground(q[0], q[1]) + y0 + (sw ? KERB_H : 0), z: q[1], rot: Math.atan2(-left[0] * side, -left[1] * side) });
    }

    // auto parcheggiate sui due lati, mezze sul marciapiede come d'uso; ogni tanto un gruppo di cassonetti
    if ((r.kind === "residential" || r.kind === "unclassified" || r.kind === "tertiary" || r.kind === "secondary") && (surf !== SURF.basolato || r.look?.parking) && r.width >= 5.5) {
      for (let d = 10; d < total - 10; d += 5.2) {
        const { p, dir } = at(d);
        // solo nei tratti dritti: in curva chi guida taglia verso il bordo
        const da = at(Math.max(0, d - 7)).dir, db = at(Math.min(total, d + 7)).dir;
        if (da[0] * dir[0] + da[1] * dir[1] < 0.985 || db[0] * dir[0] + db[1] * dir[1] < 0.985) continue;
        const left: Vec2 = [-dir[1], dir[0]];
        const park = r.look?.parking;
        if (park && (d + s0 < park.from || d + s0 > park.to)) continue;
        for (const sd of park ? (park.side ? [park.side] : [1, -1]) : [1, -1]) {
          const roll = h2(seed + sd * 17, d * 3.1);
          if (roll > (park ? park.density ?? 0.62 : 0.5)) continue;
          const isBins = roll < 0.035;
          const off = (hw - (isBins ? 0.65 : park?.inset ?? 0.2)) * sd;
          const c: Vec2 = [p[0] + left[0] * off, p[1] + left[1] * off];
          if ((!park && !near.any(c, 12)) || nearPoi(c)) continue;
          // scene: niente sosta a meno di 12 m dagli incroci (chi svolta largo ci finirebbe contro)
          if (park && others.some((o) => o.drivable && o.id !== r.id && distToPolyline(c, o.points) < (park.clear ?? 12))) continue;
          const len = isBins ? 4.4 : CAR_LEN, wid = isBins ? 1.25 : CAR_WID;
          const corners: Vec2[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [
            c[0] + dir[0] * a! * len / 2 + left[0] * b! * wid / 2,
            c[1] + dir[1] * a! * len / 2 + left[1] * b! * wid / 2,
          ]);
          // lato interno ad almeno 1,9 m dall'asse di ogni strada carrabile
          const innerC: Vec2 = [c[0] - left[0] * sd * wid / 2, c[1] - left[1] * sd * wid / 2];
          // (sosta delle scene sulla propria via: basta 1 m, la corsia resta dall'altra parte)
          if (others.some((o) => o.drivable && distToPolyline(innerC, o.points) < (park && o.id === r.id ? 1.0 : 1.9))) continue;
          if (corners.some((q) => inOther(q, r, 0.8)) || edges.dist(c) < wid / 2 + 0.3 || corners.some((q) => edges.dist(q) < 0.15)) continue;
          // niente sovrapposizioni (strade sovrapposte, slot vicini)
          const busy = (o: Spot) => Math.hypot(o.x - c[0], o.z - c[1]) < (len + CAR_LEN) / 2 + 0.5;
          if (out.car.some(busy) || out.van.some(busy) || out.bin.some(busy)) continue;
          const y = ground(c[0], c[1]) + y0;
          const heading = Math.atan2(dir[0], dir[1]);
          if (isBins) {
            // 3 cassonetti affiancati lungo il bordo, colori della differenziata
            for (let k = -1; k <= 1; k++) {
              const q: Vec2 = [c[0] + dir[0] * k * 1.45, c[1] + dir[1] * k * 1.45];
              out.bin.push({ x: q[0], y, z: q[1], rot: heading + (sd > 0 ? Math.PI / 2 : -Math.PI / 2), color: BIN_COLORS[Math.floor(h2(seed + k, d) * BIN_COLORS.length)]! });
            }
          } else {
            const flip = h2(seed + sd, d) < 0.5 ? 0 : Math.PI;
            const van = h2(seed + sd, d * 5.3) < 0.2;
            (van ? out.van : out.car).push({
              x: c[0], y, z: c[1], rot: heading + flip,
              color: CAR_COLORS[Math.floor(h2(seed + sd, d * 1.3) * CAR_COLORS.length)]!,
            });
          }
          // le auto in sosta non sono muri: le gestisce il traffico (urtate, si spostano)
          (isBins ? out.carRings : out.parkedRings).push(corners);
        }
      }
    }

    // alberi lungo le vie principali con marciapiede largo, sul lato esterno, lontani dai muri
    if ((r.kind === "primary" || r.kind === "secondary" || r.kind === "tertiary") && sw >= 1.6) {
      for (let d = 8 + h2(seed, 9) * 8; d < total - 6; d += 15 + h2(seed, d * 1.7) * 6) {
        if (h2(seed, d * 2.9) > 0.55) continue;
        const { p, dir } = at(d);
        const left: Vec2 = [-dir[1], dir[0]];
        const sd = h2(seed, d * 4.1) < 0.5 ? 1 : -1;
        const q: Vec2 = [p[0] + left[0] * sd * (hw + sw * 0.6), p[1] + left[1] * sd * (hw + sw * 0.6)];
        // non nelle piazze e davanti ai punti di consegna (i POI): lì serve spazio per manovrare
        if (!near.any(q, 14) || inOther(q, r, 1.2) || edges.dist(q) < 3.2 || pois.some((o) => Math.hypot(o.pos[0] - q[0], o.pos[1] - q[1]) < 40)) continue;
        if (out.tree.some((o) => Math.hypot(o.x - q[0], o.z - q[1]) < 8)) continue;
        out.tree.push({ x: q[0], y: ground(q[0], q[1]) + y0 + KERB_H - 0.05, z: q[1], rot: h2(q[0], q[1]) * 6.28, s: 0.85 + 0.3 * h2(q[1], q[0]) });
        const t = 0.3;
        out.carRings.push([[q[0] - t, q[1] - t], [q[0] + t, q[1] - t], [q[0] + t, q[1] + t], [q[0] - t, q[1] + t]]);
      }
    }

    // fili elettrici tra case affacciate
    if (surf !== SURF.dirt) {
      for (let d = 8 + h2(seed, 5) * 12; d < total - 4; d += 18 + h2(seed, d * 2.3) * 14) {
        const { p, dir } = at(d);
        const left: Vec2 = [-dir[1], dir[0]];
        const L = edges.ray(p, left), R = edges.ray(p, [-left[0], -left[1]]);
        if (!L.b || !R.b || L.t > 14 || R.t > 14 || L.t < hw || R.t < hw) continue;
        if (L.b.height < 5 || R.b.height < 5) continue;
        const a: Vec2 = [p[0] + left[0] * (L.t - 0.05), p[1] + left[1] * (L.t - 0.05)];
        const b: Vec2 = [p[0] - left[0] * (R.t - 0.05), p[1] - left[1] * (R.t - 0.05)];
        const ya = ground(a[0], a[1]) + Math.min(L.b.height - 1, 4.6 + h2(seed, d) * 1.2);
        const yb = ground(b[0], b[1]) + Math.min(R.b.height - 1, 4.6 + h2(seed, d + 1) * 1.2);
        out.wires.push([a[0], ya, a[1], b[0], yb, b[1]]);
      }
    }
  }

  // recinzioni: ostacoli sottili lungo la linea
  for (const f of chunk.fences ?? []) {
    if (f.kind === "paletti") continue;
    for (let i = 1; i < f.points.length; i++) {
      const a = f.points[i - 1]!, b = f.points[i]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.05) continue;
      const nx = ((b[1] - a[1]) / L) * 0.2, nz = (-(b[0] - a[0]) / L) * 0.2;
      out.carRings.push([[a[0] + nx, a[1] + nz], [b[0] + nx, b[1] + nz], [b[0] - nx, b[1] - nz], [a[0] - nx, a[1] - nz]]);
    }
  }

  // arredo delle scene; fioriere, vasi e pali sono ostacoli
  for (const it of chunk.items ?? []) {
    const [x, z] = it.p;
    out[it.k].push({ x, y: ground(x, z) + 0.15, z, rot: it.r });
    const half: [number, number] | null = it.k === "planter" ? [0.25, 0.8] : it.k === "hedge" ? [0.4, 1.0] : it.k === "ficus" ? [0.45, 0.45] : it.k === "lanterna" ? [0.15, 0.15] : it.k === "billboard" ? [0.2, 2.2] : it.k === "palmpot" ? [0.45, 0.45] : it.k === "lamppost" || it.k === "umbrella" ? [0.15, 0.15] : null;
    if (!half) continue;
    // la rotazione dello spot porta +z lungo (sin r, cos r): il lato lungo della fioriera è z locale
    const ax: Vec2 = [Math.cos(it.r), -Math.sin(it.r)], az: Vec2 = [Math.sin(it.r), Math.cos(it.r)];
    out.carRings.push([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [
      x + ax[0] * a! * half[0] + az[0] * b! * half[1], z + ax[1] * a! * half[0] + az[1] * b! * half[1],
    ] as Vec2));
  }

  // alberi del chunk
  const x0 = chunk.cx * chunkSize, z0 = chunk.cz * chunkSize;
  for (const t of trees) {
    if (t.p[0] < x0 || t.p[0] >= x0 + chunkSize || t.p[1] < z0 || t.p[1] >= z0 + chunkSize) continue;
    const k = h2(t.p[0], t.p[1]);
    out[t.kind].push({ x: t.p[0], y: ground(t.p[0], t.p[1]) - 0.1, z: t.p[1], rot: k * Math.PI * 2, s: 0.8 + 0.45 * h2(t.p[1], t.p[0]) });
    // tronco: ostacolo
    const r = 0.3;
    out.carRings.push([[t.p[0] - r, t.p[1] - r], [t.p[0] + r, t.p[1] - r], [t.p[0] + r, t.p[1] + r], [t.p[0] - r, t.p[1] + r]]);
  }
  return out;
}
