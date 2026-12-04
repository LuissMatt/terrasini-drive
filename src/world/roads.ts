import type * as THREE from "three";
import { GeometryBuilder } from "./geom";
import { color, ROAD_COLORS, ROAD_LAYER } from "./palette";
import type { Road, Vec2 } from "./types";

/** Infittisce una polilinea (segmenti ≤ `max` m) perché il nastro segua il terreno. */
function densify(pts: Vec2[], max: number): Vec2[] {
  const out: Vec2[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / max);
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** Quota di una strada: piccoli scalini per tipo, così gli incroci non sfarfallano. */
export const roadY = (r: Road): number => 0.06 + ROAD_LAYER[r.kind] * 0.012;

/** Tutte le strade di un chunk come nastri in una sola geometria. */
export function buildRoadsGeometry(roads: Road[], ground: ((x: number, z: number) => number) | null = null): THREE.BufferGeometry | null {
  if (!roads.length) return null;
  const gb = new GeometryBuilder();
  gb.ground = ground;
  const sorted = roads.slice().sort((a, b) => ROAD_LAYER[a.kind] - ROAD_LAYER[b.kind]);
  for (const r of sorted) {
    const pts = ground ? densify(r.points, 2.5) : r.points;
    // sul terreno un po' più su: i triangoli del suolo e del nastro non coincidono tra un vertice e l'altro
    gb.ribbon(pts, r.width, roadY(r) + (ground ? 0.1 : 0), color(ROAD_COLORS[r.kind]));
  }
  return gb.build();
}
