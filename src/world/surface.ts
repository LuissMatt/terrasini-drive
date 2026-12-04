import { ribbonOutline } from "./geom";
import type { CityData, GraphEdge, Ring, RoadKind, Vec2 } from "./types";

/** Larghezza della carreggiata per tipo (come nella pipeline). */
const WIDTH: Record<RoadKind, number> = {
  primary: 9, secondary: 8, tertiary: 7, residential: 5.5, unclassified: 5.5,
  living_street: 4, pedestrian: 4, service: 3.5, track: 3, footway: 2, other: 4,
};
/** Tolleranza oltre il bordo della strada (marciapiede): ancora "su strada". */
const MARGIN = 0.8;

interface Seg { ax: number; az: number; bx: number; bz: number; hw: number; edge: GraphEdge }

export type SurfaceKind = "road" | "offroad" | "blocked";

export interface SurfaceInfo {
  kind: SurfaceKind;
  /** Arco del grafo più vicino (per il nome della via), se su strada. */
  edge?: GraphEdge;
}

function pointInRing(x: number, z: number, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!, [xj, zj] = r[j]!;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

interface Poly { ring: Ring; minX: number; minZ: number; maxX: number; maxZ: number }
const toPoly = (ring: Ring): Poly => ({
  ring,
  minX: Math.min(...ring.map((p) => p[0])), maxX: Math.max(...ring.map((p) => p[0])),
  minZ: Math.min(...ring.map((p) => p[1])), maxZ: Math.max(...ring.map((p) => p[1])),
});
const inPoly = (x: number, z: number, p: Poly) =>
  x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ && pointInRing(x, z, p.ring);

/**
 * Che cosa c'è sotto le ruote: strada (aderenza piena), fuori strada (aderenza ridotta)
 * o mare (non si passa). Usa il grafo stradale, che è globale (non a chunk).
 */
export class SurfaceIndex {
  private readonly cells = new Map<number, Seg[]>();
  private readonly paved: Poly[];
  private readonly piers: Poly[];
  private readonly sea: Poly[];
  private readonly land: Poly[];

  constructor(city: CityData, seaRings: Ring[], private readonly cellSize = 20) {
    for (const e of city.graph.edges) {
      const hw = WIDTH[e.kind] / 2 + MARGIN;
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1]!, b = e.points[i]!;
        this.insert({ ax: a[0], az: a[1], bx: b[0], bz: b[1], hw, edge: e });
      }
    }
    this.paved = city.areas.filter((a) => a.kind === "square" || a.kind === "harbour").map((a) => toPoly(a.outline));
    this.piers = [
      ...city.areas.filter((a) => a.kind === "pier").map((a) => toPoly(a.outline)),
      // i frangiflutti sono muri (vedi CollisionWorld), non superficie guidabile
      ...city.lines.filter((l) => l.kind === "pier" && l.points.length > 1).map((l) => toPoly(ribbonOutline(l.points, 4))),
    ];
    this.sea = [...seaRings, ...city.areas.filter((a) => a.kind === "water").map((a) => a.outline)].map(toPoly);
    this.land = city.areas.filter((a) => a.kind === "island").map((a) => toPoly(a.outline));
  }

  private key(ix: number, iz: number): number {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  private insert(s: Seg): void {
    const cs = this.cellSize;
    const x0 = Math.floor((Math.min(s.ax, s.bx) - s.hw) / cs), x1 = Math.floor((Math.max(s.ax, s.bx) + s.hw) / cs);
    const z0 = Math.floor((Math.min(s.az, s.bz) - s.hw) / cs), z1 = Math.floor((Math.max(s.az, s.bz) + s.hw) / cs);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = this.key(ix, iz);
        let l = this.cells.get(k);
        if (!l) { l = []; this.cells.set(k, l); }
        l.push(s);
      }
    }
  }

  /** Arco stradale più vicino entro la carreggiata (o null). */
  roadAt(x: number, z: number): { edge: GraphEdge; dist: number } | null {
    const list = this.cells.get(this.key(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize)));
    if (!list) return null;
    let best: { edge: GraphEdge; dist: number } | null = null;
    for (const s of list) {
      const dx = s.bx - s.ax, dz = s.bz - s.az, L = dx * dx + dz * dz;
      const t = L ? Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / L)) : 0;
      const d = Math.hypot(x - s.ax - t * dx, z - s.az - t * dz);
      if (d <= s.hw && (!best || d < best.dist)) best = { edge: s.edge, dist: d };
    }
    return best;
  }

  /** Quota del terreno (impostata dopo aver caricato il rilievo; di default piatto). */
  private terrainAt: (x: number, z: number) => number = () => 0;
  /** Quota del piano dei moli. */
  private pierTop = 0;

  setGround(terrainAt: (x: number, z: number) => number, pierTop: number): void {
    this.terrainAt = terrainAt;
    this.pierTop = pierTop;
  }

  /** Quota su cui poggiano le ruote: terreno, oppure il piano dei moli se più alto. */
  heightAt(x: number, z: number): number {
    const h = this.terrainAt(x, z);
    if (h < this.pierTop && this.piers.some((q) => inPoly(x, z, q))) return this.pierTop;
    return h;
  }

  at(p: Vec2): SurfaceInfo {
    const [x, z] = p;
    const road = this.roadAt(x, z);
    if (road) return { kind: "road", edge: road.edge };
    if (this.piers.some((q) => inPoly(x, z, q))) return { kind: "road" };
    if (this.sea.some((q) => inPoly(x, z, q)) && !this.land.some((q) => inPoly(x, z, q))) return { kind: "blocked" };
    if (this.paved.some((q) => inPoly(x, z, q))) return { kind: "road" };
    return { kind: "offroad" };
  }
}
