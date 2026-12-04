import type * as THREE from "three";
import { GeometryBuilder } from "./geom";
import { color, ROAD_COLORS, ROAD_LAYER } from "./palette";
import type { Road } from "./types";

/** Quota di una strada: piccoli scalini per tipo, così gli incroci non sfarfallano. */
export const roadY = (r: Road): number => 0.06 + ROAD_LAYER[r.kind] * 0.012;

/** Tutte le strade di un chunk come nastri in una sola geometria. */
export function buildRoadsGeometry(roads: Road[]): THREE.BufferGeometry | null {
  if (!roads.length) return null;
  const gb = new GeometryBuilder();
  const sorted = roads.slice().sort((a, b) => ROAD_LAYER[a.kind] - ROAD_LAYER[b.kind]);
  for (const r of sorted) gb.ribbon(r.points, r.width, roadY(r), color(ROAD_COLORS[r.kind]));
  return gb.build();
}
