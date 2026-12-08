/**
 * Elabora i dati OSM grezzi e produce public/data/city.json + public/data/chunks/*.json
 *
 *   npm run data:build
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { featureCollection, intersect, simplify, polygon as turfPolygon } from "@turf/turf";
import { CITY } from "../config/city.ts";
import { CURATED_POIS } from "../config/pois.ts";
import { SCENES } from "../config/scenes.ts";
import { densify, offsetLine } from "../src/world/roads.ts";
import type { Place,
  Area, AreaKind, Building, BuildingKind, ChunkData, ChunkRef, CityData, Fence, GraphEdge, GraphNode,
  Line, Poi, Ring, Road, RoadKind, SceneItem, Vec2,
  Tree,
} from "../src/world/types.ts";
import { chunkKey } from "../src/world/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const RAW_PATH = join(here, "raw", `${CITY.slug}.osm.json`);
const PLACES_PATH = join(here, "raw", `${CITY.slug}.places.json`);
const OVERTURE_PATH = join(here, "raw", `${CITY.slug}.overture.geojson`);
const OUT_DIR = join(here, "..", "public", "data");
const CHUNK_DIR = join(OUT_DIR, "chunks");

// ───────────────────────────── OSM input ─────────────────────────────
type Tags = Record<string, string>;
interface OsmNode { type: "node"; id: number; lat: number; lon: number; tags?: Tags }
interface OsmWay { type: "way"; id: number; nodes: number[]; tags?: Tags }
interface OsmMember { type: "node" | "way" | "relation"; ref: number; role: string }
interface OsmRelation { type: "relation"; id: number; members: OsmMember[]; tags?: Tags }
type OsmElement = OsmNode | OsmWay | OsmRelation;

if (!existsSync(RAW_PATH)) {
  console.error(`Manca ${RAW_PATH}. Esegui prima: npm run data:fetch`);
  process.exit(1);
}
const raw = JSON.parse(readFileSync(RAW_PATH, "utf8")) as { elements: OsmElement[] };

const nodes = new Map<number, OsmNode>();
const ways = new Map<number, OsmWay>();
const relations: OsmRelation[] = [];
for (const e of raw.elements) {
  if (e.type === "node") nodes.set(e.id, e);
  else if (e.type === "way") ways.set(e.id, e);
  else relations.push(e);
}

// ───────────────────────────── Proiezione ─────────────────────────────
const R = 6371008.8;
const DEG = Math.PI / 180;
const kx = R * Math.cos(CITY.origin.lat * DEG) * DEG;
const kz = R * DEG;
const project = (lat: number, lon: number): Vec2 => [(lon - CITY.origin.lon) * kx, -(lat - CITY.origin.lat) * kz];
const r1 = (v: number): number => Math.round(v * 10) / 10;
const roundPt = (p: Vec2): Vec2 => [r1(p[0]), r1(p[1])];

const nodePos = (id: number): Vec2 | undefined => {
  const n = nodes.get(id);
  return n ? project(n.lat, n.lon) : undefined;
};
const wayPoints = (w: OsmWay): Vec2[] => w.nodes.map(nodePos).filter((p): p is Vec2 => !!p);

const [minX, minZ] = project(CITY.bbox.north, CITY.bbox.west);
const [maxX, maxZ] = project(CITY.bbox.south, CITY.bbox.east);

// ───────────────────────────── Geometria ─────────────────────────────
/** Area con segno (shoelace sul piano x,z). */
function signedArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j]![0] * r[i]![1]) - (r[i]![0] * r[j]![1]);
  return a / 2;
}
function openRing(r: Ring): Ring {
  const out = r.slice();
  if (out.length > 1) {
    const a = out[0]!, b = out[out.length - 1]!;
    if (a[0] === b[0] && a[1] === b[1]) out.pop();
  }
  return out;
}
function orient(r: Ring, positive: boolean): Ring {
  return (signedArea(r) > 0) === positive ? r : r.slice().reverse();
}
function centroid(r: Ring): Vec2 {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j]![0] * r[i]![1] - r[i]![0] * r[j]![1];
    a += f; cx += (r[j]![0] + r[i]![0]) * f; cz += (r[j]![1] + r[i]![1]) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = r.length;
    return [r.reduce((s, p) => s + p[0], 0) / n, r.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cz / (3 * a)];
}
function polylineLength(pts: Vec2[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return l;
}
function polylineMid(pts: Vec2[]): Vec2 {
  const half = polylineLength(pts) / 2;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!;
    const s = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + s >= half && s > 0) {
      const t = (half - acc) / s;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    acc += s;
  }
  return pts[0]!;
}
/** Semplifica un poligono (con buchi) con Douglas-Peucker di turf; tolleranza in metri. */
function simplifyPolygon(outer: Ring, holes: Ring[], tolerance: number): { outer: Ring; holes: Ring[] } {
  const close = (r: Ring): Ring => [...r, r[0]!];
  try {
    const poly = turfPolygon([close(outer), ...holes.map(close)]);
    const s = simplify(poly, { tolerance, highQuality: true, mutate: true });
    const rings = s.geometry.coordinates.map((r) => openRing(r as Ring));
    if (rings[0] && rings[0].length >= 3) return { outer: rings[0], holes: rings.slice(1).filter((h) => h.length >= 3) };
  } catch { /* poligono degenere: tieni l'originale */ }
  return { outer, holes };
}

/** Unisce una lista di way (come liste di id nodo) in anelli chiusi. */
function joinRings(parts: number[][]): number[][] {
  const rings: number[][] = [];
  const pool = parts.map((p) => p.slice());
  while (pool.length) {
    let cur = pool.shift()!;
    let guard = 0;
    while (cur[0] !== cur[cur.length - 1] && guard++ < 1000) {
      const end = cur[cur.length - 1];
      const idx = pool.findIndex((p) => p[0] === end || p[p.length - 1] === end);
      if (idx < 0) break;
      const next = pool.splice(idx, 1)[0]!;
      cur = cur.concat((next[0] === end ? next : next.slice().reverse()).slice(1));
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) rings.push(cur);
  }
  return rings;
}

/** Hash deterministico → [0,1) (seed dall'id OSM). */
function rand01(seed: number, salt = 0): number {
  let t = (seed * 2654435761 + salt * 40503 + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(arr: readonly T[], seed: number, salt: number): T => arr[Math.floor(rand01(seed, salt) * arr.length)]!;

/** Poligoni (esterno + buchi, coordinate proiettate) di una way chiusa o di un multipolygon. */
interface PolyGeom { outer: Ring; holes: Ring[] }
function wayPolygon(w: OsmWay): PolyGeom | null {
  if (w.nodes.length < 4 || w.nodes[0] !== w.nodes[w.nodes.length - 1]) return null;
  const outer = openRing(wayPoints(w));
  return outer.length >= 3 ? { outer, holes: [] } : null;
}
function relationPolygons(rel: OsmRelation): PolyGeom[] {
  const memberWays = (role: string) => rel.members
    .filter((m) => m.type === "way" && (m.role === role || (role === "outer" && m.role === "")))
    .map((m) => ways.get(m.ref)?.nodes)
    .filter((n): n is number[] => !!n);
  const toRing = (ids: number[]): Ring => openRing(ids.map(nodePos).filter((p): p is Vec2 => !!p));
  const outers = joinRings(memberWays("outer")).map(toRing);
  const inners = joinRings(memberWays("inner")).map(toRing);
  return outers.map((outer) => ({
    outer,
    holes: inners.filter((h) => h.length && pointInRing(h[0]!, outer)),
  }));
}
function pointInRing(p: Vec2, r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i]!, [xj, zj] = r[j]!;
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
/** Tutti i poligoni di un elemento OSM (way chiusa o relation multipolygon). */
function elementPolygons(e: OsmWay | OsmRelation): PolyGeom[] {
  if (e.type === "way") {
    const p = wayPolygon(e);
    return p ? [p] : [];
  }
  return e.tags?.type === "multipolygon" ? relationPolygons(e) : [];
}
const normalizePoly = (p: PolyGeom): PolyGeom => ({
  outer: orient(p.outer, true).map(roundPt),
  holes: p.holes.map((h) => orient(h, false).map(roundPt)),
});

const shapes: (OsmWay | OsmRelation)[] = [...ways.values(), ...relations];

// ───────────────────────────── Edifici ─────────────────────────────
const PALETTE = {
  walls: ["#efe6d6", "#f4efe4", "#e8d3a0", "#d9a74a", "#d7a39a", "#e3c9a8", "#f0dcc0", "#c9b08a"],
  church: ["#dcc9a3", "#d4bd92"],
  roofsFlat: ["#d8cfc0", "#cbbfae", "#e0d8ca"],
  roofsTile: ["#b5563a", "#a9472f", "#c0643f"],
};

function buildingKind(t: Tags): BuildingKind {
  const b = t.building ?? t["building:part"] ?? "yes";
  if (t.amenity === "place_of_worship" || ["church", "chapel", "cathedral", "basilica"].includes(b)) return "church";
  if (["garage", "garages", "shed", "carport", "roof", "hut", "kiosk", "cabin"].includes(b)) return "garage";
  if (["public", "civic", "school", "townhall", "train_station", "hospital", "government", "university"].includes(b)) return "public";
  if (["commercial", "retail", "hotel", "office", "supermarket"].includes(b) || t.tourism === "hotel") return "commercial";
  if (["industrial", "warehouse", "farm_auxiliary", "barn"].includes(b)) return "industrial";
  if (["house", "residential", "apartments", "detached", "terrace", "semidetached_house", "yes", "farm"].includes(b)) return "house";
  return "other";
}
const DEFAULT_HEIGHT: Record<BuildingKind, number> = {
  house: 7, church: 14, garage: 3, public: 9, commercial: 10, industrial: 6, other: 7,
};
function parseMeters(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = parseFloat(v.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
const heightSource = { height: 0, levels: 0, default: 0 };
function buildingHeight(id: number, t: Tags, kind: BuildingKind): number {
  const h = parseMeters(t.height);
  if (h) { heightSource.height++; return h; }
  const lv = parseMeters(t["building:levels"]);
  if (lv) { heightSource.levels++; return lv * 3.2 + (parseMeters(t["roof:levels"]) ?? 0) * 2.5; }
  heightSource.default++;
  return DEFAULT_HEIGHT[kind] * (0.85 + rand01(id, 1) * 0.3);
}

const buildings: Building[] = [];
/** Tag OSM di ogni edificio (per la suddivisione in case). */
const buildingTags = new Map<Building, Tags>();
let discardedSmall = 0;
for (const e of shapes) {
  const t = e.tags;
  if (!t || (!t.building && !t["building:part"]) || t.building === "no") continue;
  const kind = buildingKind(t);
  const height = r1(buildingHeight(e.id, t, kind));
  for (const poly of elementPolygons(e)) {
    const s = simplifyPolygon(poly.outer, poly.holes, 0.3);
    if (Math.abs(signedArea(s.outer)) < 6) { discardedSmall++; continue; }
    const n = normalizePoly(s);
    // a Terrasini prevalgono le terrazze piatte: cotto solo su chiese e su una parte degli edifici piccoli
    const tiled = kind === "church" || (Math.abs(signedArea(s.outer)) < 250 && rand01(e.id, 3) < 0.2);
    const b: Building = {
      id: e.id,
      outline: n.outer,
      ...(n.holes.length ? { holes: n.holes } : {}),
      height,
      kind,
      color: kind === "church" ? pick(PALETTE.church, e.id, 2) : pick(PALETTE.walls, e.id, 2),
      roof: tiled ? pick(PALETTE.roofsTile, e.id, 4) : pick(PALETTE.roofsFlat, e.id, 4),
      source: "osm",
    };
    buildings.push(b);
    buildingTags.set(b, t);
  }
}

// ───────────────────────────── Strade ─────────────────────────────
const ROAD_WIDTH: Partial<Record<string, number>> = {
  motorway: 11, trunk: 10, primary: 9, secondary: 8, tertiary: 7,
  residential: 5.5, unclassified: 5.5, living_street: 4, pedestrian: 4, service: 3.5, track: 3,
  footway: 2, path: 1.5, steps: 2, cycleway: 2, bridleway: 1.5, corridor: 1.5,
};
const NON_DRIVABLE = new Set(["footway", "steps", "path", "cycleway", "bridleway", "corridor"]);
const SKIP_HIGHWAY = new Set(["construction", "proposed", "platform", "elevator", "bus_stop", "raceway", "abandoned"]);

function roadKind(h: string): RoadKind {
  const base = h.replace(/_link$/, "");
  if (base === "motorway" || base === "trunk") return "primary";
  const known: RoadKind[] = ["primary", "secondary", "tertiary", "residential", "unclassified", "living_street", "pedestrian", "service", "track"];
  if ((known as string[]).includes(base)) return base as RoadKind;
  if (NON_DRIVABLE.has(base)) return "footway";
  return "other";
}

const roads: Road[] = [];
const drivableWays: OsmWay[] = [];
for (const w of ways.values()) {
  const t = w.tags;
  const h = t?.highway;
  if (!t || !h || SKIP_HIGHWAY.has(h) || t.area === "yes") continue;
  const base = h.replace(/_link$/, "");
  const pts = wayPoints(w);
  if (pts.length < 2) continue;
  const drivable = !NON_DRIVABLE.has(base) && t.access !== "no" && t.motor_vehicle !== "no";
  const width = parseMeters(t.width) ?? ROAD_WIDTH[base] ?? 4;
  roads.push({ id: w.id, kind: roadKind(h), ...(t.name ? { name: t.name } : {}), width, drivable, points: pts.map(roundPt) });
  if (drivable) drivableWays.push(w);
}

// Grafo stradale: nodi = estremi + incroci tra way guidabili
const useCount = new Map<number, number>();
for (const w of drivableWays) {
  w.nodes.forEach((n, i) => {
    const isEnd = i === 0 || i === w.nodes.length - 1;
    useCount.set(n, (useCount.get(n) ?? 0) + (isEnd ? 2 : 1));
  });
}
const graphNodes: GraphNode[] = [];
const graphIndex = new Map<number, number>();
const gNode = (osmId: number): number => {
  let i = graphIndex.get(osmId);
  if (i === undefined) {
    i = graphNodes.length;
    graphNodes.push({ id: osmId, p: roundPt(nodePos(osmId)!) });
    graphIndex.set(osmId, i);
  }
  return i;
};
const graphEdges: GraphEdge[] = [];
for (const w of drivableWays) {
  const t = w.tags!;
  const ow = t.oneway === "yes" || t.oneway === "1" || t.oneway === "true" || t.junction === "roundabout" || t.junction === "circular";
  const reverse = t.oneway === "-1";
  const ids = (reverse ? w.nodes.slice().reverse() : w.nodes).filter((n) => nodes.has(n));
  let start = 0;
  for (let i = 1; i < ids.length; i++) {
    const isLast = i === ids.length - 1;
    if (!isLast && (useCount.get(ids[i]!) ?? 0) < 2) continue;
    const seg = ids.slice(start, i + 1);
    const pts = seg.map((n) => roundPt(nodePos(n)!));
    if (seg[0] !== seg[seg.length - 1] || seg.length > 2) {
      graphEdges.push({
        a: gNode(seg[0]!), b: gNode(seg[seg.length - 1]!),
        length: r1(polylineLength(pts)),
        ...(t.name ? { name: t.name } : {}),
        kind: roadKind(t.highway!),
        oneway: ow || reverse,
        points: pts,
      });
    }
    start = i;
  }
}

// ───────────────────────────── Mare e costa ─────────────────────────────
type Chain = Vec2[];
function mergeChains(list: number[][]): { open: number[][]; closed: number[][] } {
  const pool = list.map((l) => l.slice());
  const open: number[][] = [], closed: number[][] = [];
  while (pool.length) {
    let cur = pool.shift()!;
    let changed = true;
    while (changed && cur[0] !== cur[cur.length - 1]) {
      changed = false;
      const ai = pool.findIndex((p) => p[0] === cur[cur.length - 1]);
      if (ai >= 0) { cur = cur.concat(pool.splice(ai, 1)[0]!.slice(1)); changed = true; continue; }
      const bi = pool.findIndex((p) => p[p.length - 1] === cur[0]);
      if (bi >= 0) { cur = pool.splice(bi, 1)[0]!.concat(cur.slice(1)); changed = true; }
    }
    (cur[0] === cur[cur.length - 1] ? closed : open).push(cur);
  }
  return { open, closed };
}

/** Clip di una polilinea al rettangolo del bbox: restituisce i tratti interni. */
function clipPolyline(pts: Vec2[]): Chain[] {
  const out: Chain[] = [];
  let cur: Chain | null = null;
  for (let i = 1; i < pts.length; i++) {
    const seg = clipSegment(pts[i - 1]!, pts[i]!);
    if (!seg) { if (cur) { out.push(cur); cur = null; } continue; }
    const [a, b, aClipped, bClipped] = seg;
    if (!cur || aClipped) { if (cur) out.push(cur); cur = [a]; }
    cur.push(b);
    if (bClipped) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter((c) => c.length >= 2);
}
function clipSegment(p: Vec2, q: Vec2): [Vec2, Vec2, boolean, boolean] | null {
  // Liang–Barsky
  let t0 = 0, t1 = 1;
  const dx = q[0] - p[0], dz = q[1] - p[1];
  const checks: [number, number][] = [[-dx, p[0] - minX], [dx, maxX - p[0]], [-dz, p[1] - minZ], [dz, maxZ - p[1]]];
  for (const [pp, qq] of checks) {
    if (pp === 0) { if (qq < 0) return null; continue; }
    const r = qq / pp;
    if (pp < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [[p[0] + t0 * dx, p[1] + t0 * dz], [p[0] + t1 * dx, p[1] + t1 * dz], t0 > 0, t1 < 1];
}
const PERIM = 2 * (maxX - minX) + 2 * (maxZ - minZ);
/** Parametro lungo il perimetro, in senso orario sulla mappa (nord in alto): NO→NE→SE→SO. */
function perimT(p: Vec2): number {
  const W = maxX - minX, H = maxZ - minZ, e = 0.01;
  if (Math.abs(p[1] - minZ) < e) return p[0] - minX;
  if (Math.abs(p[0] - maxX) < e) return W + (p[1] - minZ);
  if (Math.abs(p[1] - maxZ) < e) return W + H + (maxX - p[0]);
  return 2 * W + H + (maxZ - p[1]);
}
const CORNERS: { t: number; p: Vec2 }[] = [
  { t: 0, p: [minX, minZ] },
  { t: maxX - minX, p: [maxX, minZ] },
  { t: maxX - minX + (maxZ - minZ), p: [maxX, maxZ] },
  { t: 2 * (maxX - minX) + (maxZ - minZ), p: [minX, maxZ] },
];
const fwd = (from: number, to: number): number => ((to - from) % PERIM + PERIM) % PERIM;

const coastWays = [...ways.values()].filter((w) => w.tags?.natural === "coastline");
const { open: openCoast, closed: closedCoast } = mergeChains(coastWays.map((w) => w.nodes));
const pieces = openCoast.flatMap((ids) => clipPolyline(ids.map(nodePos).filter((p): p is Vec2 => !!p)));
// tieni solo i tratti che entrano ed escono dal bordo (gli altri sono incompleti)
const onEdge = (p: Vec2): boolean => Math.min(Math.abs(p[0] - minX), Math.abs(p[0] - maxX), Math.abs(p[1] - minZ), Math.abs(p[1] - maxZ)) < 0.01;
const boundaryPieces = pieces.filter((c) => onEdge(c[0]!) && onEdge(c[c.length - 1]!));
const droppedCoast = pieces.length - boundaryPieces.length;

const sea: Ring[] = [];
{
  const used = new Set<number>();
  for (let s = 0; s < boundaryPieces.length; s++) {
    if (used.has(s)) continue;
    const ring: Vec2[] = [];
    let i = s;
    for (let guard = 0; guard < 1000; guard++) {
      used.add(i);
      const piece = boundaryPieces[i]!;
      ring.push(...piece);
      const tExit = perimT(piece[piece.length - 1]!);
      // prossimo ingresso in senso orario
      let best = -1, bestD = Infinity;
      boundaryPieces.forEach((c, j) => {
        const d = fwd(tExit, perimT(c[0]!));
        if (d < bestD && (!used.has(j) || j === s)) { bestD = d; best = j; }
      });
      if (best < 0) break;
      for (const c of [...CORNERS].sort((a, b) => fwd(tExit, a.t) - fwd(tExit, b.t))) {
        const d = fwd(tExit, c.t);
        if (d > 0 && d < bestD) ring.push(c.p);
      }
      if (best === s) break;
      i = best;
    }
    if (ring.length >= 3) sea.push(orient(ring, true).map(roundPt));
  }
}

// ───────────────────────────── Aree e linee ─────────────────────────────
function areaKind(t: Tags): AreaKind | null {
  if (t.natural === "beach") return "beach";
  if (t.natural === "water") return "water";
  if (t.leisure === "park" || t.leisure === "garden") return "park";
  if (t.leisure === "marina" || t.landuse === "harbour" || t.landuse === "port") return "harbour";
  if (t.place === "square" || (t.highway === "pedestrian" && t.area === "yes")) return "square";
  if (t.man_made === "pier" || t.man_made === "breakwater") return "pier";
  const lu = t.landuse;
  if (!lu) return null;
  if (["grass", "meadow", "village_green", "recreation_ground", "greenfield"].includes(lu)) return "grass";
  if (["farmland", "orchard", "vineyard", "farmyard", "allotments", "plant_nursery", "olive_grove"].includes(lu)) return "farmland";
  if (lu === "residential") return "residential";
  if (lu === "cemetery") return "cemetery";
  return "other";
}
const areas: Area[] = [];
for (const e of shapes) {
  const t = e.tags;
  if (!t) continue;
  const kind = areaKind(t);
  if (!kind) continue;
  for (const poly of elementPolygons(e)) {
    if (Math.abs(signedArea(poly.outer)) < 4) continue;
    const s = simplifyPolygon(poly.outer, poly.holes, 0.5);
    const n = normalizePoly(s);
    areas.push({ id: e.id, kind, ...(t.name ? { name: t.name } : {}), outline: n.outer, ...(n.holes.length ? { holes: n.holes } : {}) });
  }
}
for (const ids of closedCoast) {
  const ring = openRing(ids.map(nodePos).filter((p): p is Vec2 => !!p));
  if (ring.length >= 3) areas.push({ id: 0, kind: "island", outline: orient(ring, true).map(roundPt) });
}

const lines: Line[] = [];
for (const w of ways.values()) {
  const t = w.tags;
  if (!t) continue;
  const kind = t.natural === "cliff" ? "cliff" : t.man_made === "pier" ? "pier" : t.man_made === "breakwater" || t.man_made === "groyne" ? "breakwater" : null;
  if (!kind) continue;
  if (kind !== "cliff" && w.nodes[0] === w.nodes[w.nodes.length - 1]) continue; // già nelle aree
  lines.push({ id: w.id, kind, points: wayPoints(w).map(roundPt) });
}

// ───────────────────────────── Edifici Overture (Microsoft ML) ─────────────────────────────
// Gli edifici OSM li abbiamo già: da Overture prendiamo solo quelli di altre fonti.
// Le altezze stimate di Microsoft non sono affidabili (mediana ~1,3 m a Terrasini): si usano i default.
interface OvertureFeature {
  properties: { id: string; source?: string | null };
  geometry: { type: string; coordinates: number[][][] | number[][][][] };
}
const overtureStats = { release: "", total: 0, osmSource: 0, added: 0, small: 0, inSquare: 0, overlapOsm: 0, onRoad: 0 };
if (existsSync(OVERTURE_PATH)) {
  const fc = JSON.parse(readFileSync(OVERTURE_PATH, "utf8")) as { release?: string; features: OvertureFeature[] };
  overtureStats.release = fc.release ?? "?";
  const squares = areas.filter((a) => a.kind === "square").map((a) => a.outline);
  const osmOutlines = buildings.map((b) => b.outline);
  const osmCentroids = osmOutlines.map(centroid);
  const roadSegs: { a: Vec2; b: Vec2; hw: number }[] = [];
  for (const r of roads) if (r.drivable) for (let i = 1; i < r.points.length; i++) roadSegs.push({ a: r.points[i - 1]!, b: r.points[i]!, hw: r.width / 2 });
  const distSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
    const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
  };
  let seq = 0;
  for (const f of fc.features) {
    overtureStats.total++;
    if (f.properties.source === "OpenStreetMap") { overtureStats.osmSource++; continue; }
    const polys = (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : []) as number[][][][];
    for (const rings of polys) {
      const toRing = (r: number[][]): Ring => openRing(r.map(([lon, lat]) => project(lat!, lon!)));
      const outer = toRing(rings[0]!);
      if (outer.length < 3) continue;
      const s = simplifyPolygon(outer, rings.slice(1).map(toRing), 0.3);
      if (Math.abs(signedArea(s.outer)) < 15) { overtureStats.small++; continue; }
      const c = centroid(s.outer);
      if (squares.some((sq) => pointInRing(c, sq))) { overtureStats.inSquare++; continue; }
      if (osmOutlines.some((o, i) => pointInRing(c, o) || pointInRing(osmCentroids[i]!, s.outer))) { overtureStats.overlapOsm++; continue; }
      if (roadSegs.some((sg) => distSeg(c, sg.a, sg.b) < sg.hw)) { overtureStats.onRoad++; continue; }
      // id numerico stabile: hash dell'id Overture (per seed di colori/altezze)
      let id = 0;
      for (const ch of f.properties.id) id = (Math.imul(id, 31) + ch.charCodeAt(0)) >>> 0;
      id = id || ++seq;
      const n = normalizePoly(s);
      buildings.push({
        id,
        outline: n.outer,
        ...(n.holes.length ? { holes: n.holes } : {}),
        height: r1(DEFAULT_HEIGHT.house * (0.85 + rand01(id, 1) * 0.3)),
        kind: "house",
        color: pick(PALETTE.walls, id, 2),
        roof: Math.abs(signedArea(s.outer)) < 250 && rand01(id, 3) < 0.2 ? pick(PALETTE.roofsTile, id, 4) : pick(PALETTE.roofsFlat, id, 4),
        source: "ms",
      });
      overtureStats.added++;
    }
  }
} else {
  console.warn(`⚠ ${OVERTURE_PATH} assente: solo edifici OSM (npm run data:fetch -- --only overture)`);
}

// ───────────────────────────── Archi non percorribili ─────────────────────────────
// Dove la mezzeria passa troppo vicino a un muro (tipicamente passaggi pedonali tra isolati,
// o sagome Microsoft che invadono la strada) il veicolo non passa: il navigatore deve evitarli.
const CLEARANCE = 1.0;
let blockedEdges = 0;
{
  const cell = 10;
  const grid = new Map<number, [Vec2, Vec2][]>();
  const key = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768);
  for (const b of buildings) {
    for (const ring of [b.outline, ...(b.holes ?? [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
        for (let ix = Math.floor(Math.min(a[0], c[0]) / cell); ix <= Math.floor(Math.max(a[0], c[0]) / cell); ix++) {
          for (let iz = Math.floor(Math.min(a[1], c[1]) / cell); iz <= Math.floor(Math.max(a[1], c[1]) / cell); iz++) {
            const k = key(ix, iz);
            const l = grid.get(k);
            if (l) l.push([a, c]); else grid.set(k, [[a, c]]);
          }
        }
      }
    }
  }
  const clearance = (p: Vec2): number => {
    let best = Infinity;
    const ix = Math.floor(p[0] / cell), iz = Math.floor(p[1] / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const [a, b] of grid.get(key(ix + dx, iz + dz)) ?? []) {
        const vx = b[0] - a[0], vz = b[1] - a[1], L = vx * vx + vz * vz;
        const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / L)) : 0;
        best = Math.min(best, Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vz));
      }
    }
    return best;
  };
  for (const e of graphEdges) {
    let blocked = false;
    for (let i = 1; i < e.points.length && !blocked; i++) {
      const a = e.points[i - 1]!, b = e.points[i]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let d = 0; d <= L && !blocked; d += 0.5) {
        const t = L ? d / L : 0;
        if (clearance([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) < CLEARANCE) blocked = true;
      }
    }
    if (blocked) { e.blocked = true; blockedEdges++; }
  }
}

// ───────────────────────────── Case affiancate ─────────────────────────────
// building=terrace e blocchi grandi (lato su strada > 20 m) diventano case singole: il poligono si taglia
// con linee perpendicolari al lato su strada, ogni 6–12 m (larghezze deterministiche dal seed dell'id).
// Ogni casa ha 2–4 piani (o building:levels del blocco), colore e cornicione propri.
// Se dentro il blocco OSM ha già edifici singoli (house/apartments/...), si usano quelli e non si divide.
const splitStats = { blocks: 0, houses: 0, terrace: 0, skippedSingles: 0, skippedHoles: 0, skippedArea: 0, lostArea: 0 };
{
  const SINGLE = new Set(["house", "apartments", "detached", "semidetached_house", "residential"]);
  const singles = buildings.filter((b) => SINGLE.has(buildingTags.get(b)?.building ?? "")).map((b) => ({ b, c: centroid(b.outline) }));
  // segmenti delle strade (escluse piste e sentieri) su griglia, per trovare i lati che danno su strada
  const cell = 25;
  const grid = new Map<number, { a: Vec2; b: Vec2; hw: number }[]>();
  const gk = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768);
  for (const r of roads) {
    if (r.kind === "footway" || r.kind === "track") continue;
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!, b = r.points[i]!;
      for (let ix = Math.floor(Math.min(a[0], b[0]) / cell) - 1; ix <= Math.floor(Math.max(a[0], b[0]) / cell) + 1; ix++)
        for (let iz = Math.floor(Math.min(a[1], b[1]) / cell) - 1; iz <= Math.floor(Math.max(a[1], b[1]) / cell) + 1; iz++) {
          const k = gk(ix, iz);
          let l = grid.get(k);
          if (!l) grid.set(k, (l = []));
          l.push({ a, b, hw: r.width / 2 });
        }
    }
  }
  /** Il lato a→c (anello antiorario) dà su una strada? Si guarda 3 m fuori dal muro, in 3 punti. */
  const facesRoad = (a: Vec2, c: Vec2): boolean => {
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const tx = (c[0] - a[0]) / len, tz = (c[1] - a[1]) / len;
    const nx = tz, nz = -tx; // esterno
    let hits = 0;
    for (const f of [0.2, 0.5, 0.8]) {
      const p: Vec2 = [a[0] + (c[0] - a[0]) * f + nx * 3, a[1] + (c[1] - a[1]) * f + nz * 3];
      const segs = grid.get(gk(Math.floor(p[0] / cell), Math.floor(p[1] / cell))) ?? [];
      if (segs.some((sg) => {
        const dx = sg.b[0] - sg.a[0], dz = sg.b[1] - sg.a[1], L = Math.hypot(dx, dz) || 1;
        if (Math.abs((dx * tx + dz * tz) / L) < 0.8) return false; // strada non parallela al lato
        const t = Math.max(0, Math.min(1, ((p[0] - sg.a[0]) * dx + (p[1] - sg.a[1]) * dz) / (L * L)));
        return Math.hypot(p[0] - sg.a[0] - t * dx, p[1] - sg.a[1] - t * dz) < sg.hw + 4;
      })) hits++;
    }
    return hits >= 2;
  };
  const hash = (a: number, b: number): number => {
    let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
    h ^= h >>> 15;
    return (Math.imul(h, 0x27d4eb2d) >>> 0) || 1;
  };
  /** Larghezze 6–12 m dal seed, riscalate perché sommino esattamente a L. */
  const widths = (L: number, seed: number): number[] => {
    const w: number[] = [];
    let sum = 0;
    for (let i = 0; sum < L; i++) { const x = 6 + 6 * rand01(seed, 100 + i); w.push(x); sum += x; }
    // ultimo pezzo: tienilo se la somma si avvicina di più a L, altrimenti toglilo
    if (w.length > 1 && Math.abs(sum - w[w.length - 1]! - L) < Math.abs(sum - L)) sum -= w.pop()!;
    return w.map((x) => (x * L) / sum);
  };

  const out: Building[] = [];
  for (const b of buildings) {
    const t = buildingTags.get(b);
    const terrace = t?.building === "terrace";
    if (b.kind !== "house" || (b.source === "osm" && !terrace && !["yes", "residential"].includes(t?.building ?? ""))) { out.push(b); continue; }
    // lato su strada più lungo
    const ring = b.outline;
    let best = -1, bestLen = 0, longest = 0, longestLen = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len > longestLen) { longest = i; longestLen = len; }
      if (len > bestLen && len > 20 && facesRoad(a, c)) { best = i; bestLen = len; }
    }
    if (best < 0 && terrace && longestLen >= 12) best = longest;
    if (best < 0) { out.push(b); continue; }
    if (b.holes?.length) { splitStats.skippedHoles++; out.push(b); continue; }
    if (singles.some((s) => s.b !== b && pointInRing(s.c, ring))) { splitStats.skippedSingles++; out.push(b); continue; }

    const a = ring[best]!, c = ring[(best + 1) % ring.length]!;
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const tx = (c[0] - a[0]) / len, tz = (c[1] - a[1]) / len;
    // estensione del poligono lungo il lato (s) e in profondità (d, verso l'interno)
    let s0 = Infinity, s1 = -Infinity, d0 = 0, d1 = 0;
    for (const p of ring) {
      const s = (p[0] - a[0]) * tx + (p[1] - a[1]) * tz;
      const d = -((p[0] - a[0]) * tz - (p[1] - a[1]) * tx);
      s0 = Math.min(s0, s); s1 = Math.max(s1, s); d0 = Math.min(d0, d); d1 = Math.max(d1, d);
    }
    const ws = widths(s1 - s0, hash(b.id, 1));
    if (ws.length < 2) { out.push(b); continue; }
    const P = (s: number, d: number): number[] => [a[0] + tx * s - tz * d, a[1] + tz * s + tx * d]; // d verso l'interno
    const shape = turfPolygon([[...ring, ring[0]!].map((p) => [p[0], p[1]])]);
    const pad = 2;
    const parentLevels = parseMeters(t?.["building:levels"]);
    const parentHeight = parseMeters(t?.height);
    const pieces: Building[] = [];
    let s = s0, cutArea = 0;
    for (let k = 0; k < ws.length; k++) {
      const sa = k === 0 ? s0 - pad : s, sb = k === ws.length - 1 ? s1 + pad : s + ws[k]!;
      s += ws[k]!;
      const strip = turfPolygon([[P(sa, d0 - pad), P(sb, d0 - pad), P(sb, d1 + pad), P(sa, d1 + pad), P(sa, d0 - pad)]]);
      const cut = intersect(featureCollection([shape, strip]));
      if (!cut) continue;
      const polys = cut.geometry.type === "Polygon" ? [cut.geometry.coordinates] : cut.geometry.coordinates;
      for (let j = 0; j < polys.length; j++) {
        const outer = openRing(polys[j]![0]!.map((q) => [q[0]!, q[1]!] as Vec2));
        if (outer.length < 3 || Math.abs(signedArea(outer)) < 4) continue;
        const id = hash(b.id, 2 + k * 16 + j);
        const levels = parentLevels ?? 2 + Math.floor(rand01(id, 5) * 3);
        const height = parentLevels || !parentHeight ? levels * 3.2 + 0.4 : parentHeight;
        cutArea += Math.abs(signedArea(outer));
        const n = normalizePoly({ outer, holes: [] });
        pieces.push({
          id,
          outline: n.outer,
          height: r1(height),
          kind: "house",
          color: pick(PALETTE.walls, id, 2),
          roof: b.roof,
          source: b.source,
          part: 1,
        });
      }
    }
    // la suddivisione deve coprire tutto il blocco: se manca anche un pezzo, si tiene il blocco intero
    const area = Math.abs(signedArea(ring));
    splitStats.lostArea = Math.max(splitStats.lostArea, 1 - cutArea / area);
    if (pieces.length < 2 || Math.abs(cutArea - area) > area * 0.01) { splitStats.skippedArea++; out.push(b); continue; }
    out.push(...pieces);
    const made = pieces.length;
    splitStats.blocks++;
    splitStats.houses += made;
    if (terrace) splitStats.terrace++;
  }
  buildings.length = 0;
  buildings.push(...out);
}

// ───────────────────────────── Scene ricostruite a mano ─────────────────────────────
// config/scenes.ts: vie e piazze ricostruite dalle foto. Stile e altezza degli edifici, aspetto della strada,
// recinzioni, lotti incolti, piante, pavimentazione e dehors. Gli edifici si trovano con un punto dentro la sagoma.
const sceneFences: Fence[] = [];
const scenePlants: Tree[] = [];
const scenePlazas: { outline: Ring; axis: Vec2 }[] = [];
const sceneItems: SceneItem[] = [];
/** Piazze delle scene: niente alberi decorativi a caso (l'arredo è quello delle foto). */
const scenePlazaIds = new Set<number>();
const sceneLog: string[] = [];
const distToSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
};
const distToRing = (p: Vec2, r: Ring): number => {
  let best = Infinity;
  for (let i = 0; i < r.length; i++) best = Math.min(best, distToSeg(p, r[i]!, r[(i + 1) % r.length]!));
  return best;
};
const findBuilding = (p: Vec2): Building | undefined =>
  buildings.filter((x) => pointInRing(p, x.outline)).sort((x, y) => Math.abs(signedArea(x.outline)) - Math.abs(signedArea(y.outline)))[0];

/** Lotti da spianare (scene): sagoma e quota. */
const levelPads: { ring: Vec2[]; h: number }[] = [];
/** Edifici indicati uno per uno nelle scene: i colori "lungo la via" non li toccano. */
const explicit = new Set<Building>();
for (const sc of SCENES) {
  const parts: string[] = [];
  // edifici indicati uno per uno
  let hit = 0;
  const missing: string[] = [];
  for (const sb of sc.buildings) {
    for (const p of sb.at) {
      const b = findBuilding(p);
      if (!b) { missing.push(`[${p.join(", ")}]`); continue; }
      hit++;
      if (sb.style) b.style = sb.style;
      if (sb.height) b.height = sb.height;
      if (sb.color) b.color = sb.color;
      if (sb.roof) b.roof = sb.roof;
      if (sb.front) b.front = sb.front;
      if (sb.level !== undefined) levelPads.push({ ring: b.outline, h: sb.level });
      explicit.add(b);
      b.part = 1; // niente piani in più né colori diversi per tratto: l'edificio è già quello delle foto
    }
  }
  parts.push(`edifici ${hit}/${sc.buildings.reduce((n, b) => n + b.at.length, 0)}`);

  if (sc.road || sc.roadId) {
    const matches = roads.filter((r) => (sc.roadId ? r.id === sc.roadId : r.name === sc.road) && r.drivable);
    if (matches.length !== 1) { sceneLog.push(`⚠ ${sc.id}: ${matches.length} vie "${sc.road}" (ne serve una)`); continue; }
    const road = matches[0]!;
    if (sc.look) road.look = sc.look;
    if (sc.look?.width) road.width = sc.look.width;
    const pts = road.points;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    const total = cum[cum.length - 1]!;
    /** Punto alla progressiva s (prima dell'inizio e dopo la fine si prolunga in linea retta). */
    const at = (s: number): Vec2 => {
      let i = 1;
      while (i < pts.length - 1 && cum[i]! < s) i++;
      const a = pts[i - 1]!, b = pts[i]!;
      const t = (s - cum[i - 1]!) / Math.max(1e-6, cum[i]! - cum[i - 1]!);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    const sub = (from: number, to: number): Vec2[] => {
      const out: Vec2[] = [at(from)];
      for (let i = 0; i < pts.length; i++) if (cum[i]! > from + 0.3 && cum[i]! < to - 0.3) out.push(pts[i]!);
      out.push(at(to));
      return out;
    };
    const parallel = (from: number, to: number, side: number, offset: number): Vec2[] =>
      offsetLine(sub(from, to), side * offset).map(roundPt);

    if (sc.trackAfterEnd) {
      roads.push({ id: -road.id, kind: "track", width: 3.2, drivable: false, points: [pts[pts.length - 1]!, roundPt(at(total + sc.trackAfterEnd))] });
    }
    // recinzioni infittite ogni ~3 m: seguono il terreno tratto per tratto
    // edifici vicini alla via (per le recinzioni automatiche e le piante)
    const nearB = buildings.filter((b) => b.outline.some((v) => road.points.some((q, i) => i > 0 && distToSeg(v, road.points[i - 1]!, q) < 40)));
    const blocked = (p: Vec2, margin: number) =>
      roads.some((o) => o !== road && (o.drivable || o.kind === "pedestrian") && o.points.some((_, i) => i > 0 && distToSeg(p, o.points[i - 1]!, o.points[i]!) < o.width / 2 + margin)) ||
      nearB.some((b) => pointInRing(p, b.outline) || b.outline.some((v, i) => distToSeg(p, v, b.outline[(i + 1) % b.outline.length]!) < 0.8));
    let gates = 0;
    for (const f of sc.fences ?? []) {
      if (!f.lots) { sceneFences.push({ kind: f.kind, points: densify(parallel(f.from, f.to, f.side, f.offset), 3).map(roundPt) }); continue; }
      // a passi di 1 m: tratti liberi (niente strade laterali, niente edifici sul filo), poi lotti e cancelli
      const line = densify(parallel(f.from, f.to, f.side, f.offset), 1);
      const runs: Vec2[][] = [];
      let cur: Vec2[] = [];
      for (const p of line) {
        if (blocked(p, 2.5)) { if (cur.length) runs.push(cur); cur = []; } else cur.push(p);
      }
      if (cur.length) runs.push(cur);
      for (const run of runs) {
        let i = 0, lot = 0;
        while (i < run.length - 3) {
          const len = 12 + Math.floor(rand01(Math.round(run[i]![0] * 7 + run[i]![1] * 13), 31) * 11);
          const end = Math.min(run.length - 1, i + len);
          if (end - i >= 3) sceneFences.push({ kind: f.kind, points: densify(run.slice(i, end + 1), 3).map(roundPt) });
          const g0 = end, g1 = Math.min(run.length - 1, end + 4);
          if (g1 - g0 >= 3 && g1 < run.length - 1) { sceneFences.push({ kind: "cancello-ferro", points: [roundPt(run[g0]!), roundPt(run[g1]!)] }); gates++; }
          i = g1;
          lot++;
        }
      }
    }
    if (gates) parts.push(`cancelli ${gates}`);
    // piante dei giardini
    for (const pr of sc.plantRows ?? []) {
      let k = 0;
      for (let s = pr.from; s <= pr.to; s += pr.every, k++) {
        const h = rand01(Math.round(s * 10) + pr.side * 7919, 41);
        const off = pr.offset[0] + h * (pr.offset[1] - pr.offset[0]);
        const q = parallel(s - 0.5, s + 0.5, pr.side, off);
        const p: Vec2 = roundPt([(q[0]![0] + q[1]![0]) / 2, (q[0]![1] + q[1]![1]) / 2]);
        if (blocked(p, 3)) continue;
        scenePlants.push({ p, kind: pr.kinds[k % pr.kinds.length]!, osm: false });
      }
    }
    for (const a of sc.areas ?? []) {
      const inner = parallel(a.from, a.to, a.side, a.offset), outer = parallel(a.from, a.to, a.side, a.offset + a.depth);
      areas.push({ id: -road.id, kind: a.kind, outline: orient([...inner, ...outer.reverse()], true) });
    }
    for (const pl of sc.plants ?? []) {
      const p = parallel(pl.at - 0.5, pl.at + 0.5, pl.side, pl.offset);
      scenePlants.push({ p: roundPt([(p[0]![0] + p[1]![0]) / 2, (p[0]![1] + p[1]![1]) / 2]), kind: pl.kind, osm: false });
    }
    // edifici lungo i tratti: colori e altezze come in foto
    let fronted = 0;
    for (const fr of sc.frontage ?? []) {
      const line = sub(fr.from, fr.to);
      for (const b of buildings) {
        if (b.style || b.kind === "church" || explicit.has(b)) continue;
        const c = centroid(b.outline);
        // distanza dalla via: lo spigolo della sagoma più vicino (i blocchi profondi hanno il centroide lontano)
        let best = Infinity, sideOk = false;
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1]!, q = line[i]!;
          const d = Math.min(...b.outline.map((v) => distToSeg(v, a, q)));
          if (d < best) { best = d; sideOk = Math.sign((q[0] - a[0]) * (c[1] - a[1]) - (q[1] - a[1]) * (c[0] - a[0])) === fr.side; }
        }
        if (best > fr.within || !sideOk) continue;
        b.color = pick(fr.colors, b.id, 23);
        if (fr.height) b.height = r1(fr.height[0] + rand01(b.id, 24) * (fr.height[1] - fr.height[0]));
        if (fr.shutters !== undefined) b.shutters = fr.shutters;
        if (fr.plinth) b.plinth = true;
        // ville col tetto a padiglione in tegole, per una parte delle case
        if (fr.villas && rand01(b.id, 27) < fr.villas) { b.style = "villa"; b.roof = pick(["#b8583a", "#a84f35", "#c2653f"], b.id, 28); }
        b.part = 1;
        fronted++;
      }
    }
    // file di arredo (panchine, bandiere, siepi, cartelloni)
    let placed = 0;
    // incroci: vertici della via condivisi con altre strade carrabili; niente arredo negli ultimi 13 m (chi
    // svolta taglia la curva, e anche nelle foto gli angoli sono liberi)
    const junctions = road.points.filter((v) => roads.some((o) => o !== road && o.drivable && o.points.some((w) => Math.hypot(w[0] - v[0], w[1] - v[1]) < 0.5)));
    for (const row of sc.rows ?? []) {
      for (let s = row.from; s <= row.to + 1e-6; s += row.every || 1e9) {
        const q = parallel(s - 0.5, s + 0.5, row.side, row.offset);
        let p: Vec2 = roundPt([(q[0]![0] + q[1]![0]) / 2, (q[0]![1] + q[1]![1]) / 2]);
        const dir: Vec2 = [q[1]![0] - q[0]![0], q[1]![1] - q[0]![1]];
        // verso la strada: +z locale puntato verso l'asse
        const nrm: Vec2 = [dir[1] * row.side, -dir[0] * row.side];
        if (row.toFacade) {
          // dall'asse verso fuori fino al primo muro (entro `offset`): l'oggetto si appoggia lì
          const nl = Math.hypot(nrm[0], nrm[1]) || 1, ux = -nrm[0] / nl, uz = -nrm[1] / nl;
          const ax = p[0] - ux * row.offset, az = p[1] - uz * row.offset;
          let hit = Infinity;
          for (const b of buildings) {
            const o = b.outline;
            if (Math.abs(o[0]![0] - ax) > 80 || Math.abs(o[0]![1] - az) > 80) continue;
            for (let i = 0; i < o.length; i++) {
              const a = o[i]!, c = o[(i + 1) % o.length]!;
              const ex = c[0] - a[0], ez = c[1] - a[1], den = ux * ez - uz * ex;
              if (Math.abs(den) < 1e-9) continue;
              const tt = ((a[0] - ax) * ez - (a[1] - az) * ex) / den, uu = ((a[0] - ax) * uz - (a[1] - az) * ux) / den;
              if (tt > 0 && uu >= 0 && uu <= 1) hit = Math.min(hit, tt);
            }
          }
          if (hit > row.offset) continue;
          p = roundPt([ax + ux * (hit - 0.03), az + uz * (hit - 0.03)]);
        }
        const r = row.facing === "along" ? Math.atan2(dir[0], dir[1]) : row.facing === "away" ? Math.atan2(-nrm[0], -nrm[1]) : Math.atan2(nrm[0], nrm[1]);
        // niente arredo sulle altre strade (incroci, vialetti)
        const onRoad = roads.some((o) => o !== road && o.kind !== "footway" && o.points.some((_, i) => i > 0 && distToSeg(p, o.points[i - 1]!, o.points[i]!) < o.width / 2 + 0.8));
        if (onRoad || (!row.toFacade && junctions.some((j) => Math.hypot(j[0] - p[0], j[1] - p[1]) < 13))) continue;
        sceneItems.push({ k: row.k, p, r: Math.round(r * 1000) / 1000 });
        placed++;
      }
    }
    parts.unshift(`${sc.road ?? sc.roadId} ${total.toFixed(0)} m`);
    if (fronted) parts.push(`edifici lungo la via ${fronted}`);
    if (placed) parts.push(`arredo ${placed}`);
    parts.push(`recinzioni ${sc.fences?.length ?? 0}, lotti ${sc.areas?.length ?? 0}, piante ${sc.plants?.length ?? 0}`);
  }

  if (sc.plaza) {
    const pz = sc.plaza;
    const area = areas.find((a) => a.kind === "square" && a.name === pz.area);
    if (!area) { sceneLog.push(`⚠ ${sc.id}: piazza "${pz.area}" non trovata`); continue; }
    scenePlazaIds.add(area.id);
    const ring = area.outline;
    // lastre posate lungo il lato più lungo
    let axis: Vec2 = [1, 0], longest = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > longest) { longest = l; axis = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; }
    }
    scenePlazas.push({ outline: ring, axis });
    let stone = 0;
    for (const r of roads) if (pz.stoneRoads.includes(r.id)) { r.look = { ...r.look, stone: true, sidewalks: [] }; stone++; }
    // palazzi sulla piazza: altezza e colori come in foto, persiane marroni
    let front = 0;
    const except = pz.frontage.except.map(findBuilding);
    for (const b of buildings) {
      if (except.includes(b) || b.kind === "church") continue;
      if (!b.outline.some((p) => distToRing(p, ring) < pz.frontage.within || pointInRing(p, ring))) continue;
      b.height = pz.frontage.height;
      b.color = pick(pz.frontage.colors, b.id, 21);
      b.shutters = pz.frontage.shutters;
      b.part = 1;
      front++;
    }
    // dehors lungo i lati lunghi: ombrelloni con tavolino, fioriere nere sul bordo verso il centro, palme in vaso e lampioni
    const drivableSegs: { a: Vec2; b: Vec2; hw: number }[] = [];
    for (const r of roads) if (r.drivable)
      for (let i = 1; i < r.points.length; i++) drivableSegs.push({ a: r.points[i - 1]!, b: r.points[i]!, hw: r.width / 2 });
    const free = (p: Vec2, m: number) => pointInRing(p, ring) && distToRing(p, ring) > 0.8 && !drivableSegs.some((s) => distToSeg(p, s.a, s.b) < s.hw + m);
    const before = sceneItems.length;
    const { depth, every } = pz.dehors;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < pz.dehors.minEdge) continue;
      const t: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const n: Vec2 = [-t[1], t[0]]; // verso l'interno (anello antiorario)
      const rot = Math.atan2(t[0], t[1]);
      const P = (s: number, d: number): Vec2 => roundPt([a[0] + t[0] * s + n[0] * d, a[1] + t[1] * s + n[1] * d]);
      let k = 0;
      for (let s = 4; s < L - 3; s += every, k++) {
        const u = P(s, depth * 0.48);
        if (!free(u, 2.2)) continue;
        sceneItems.push({ k: "umbrella", p: u, r: rot }, { k: "table", p: P(s + 0.3, depth * 0.48), r: rot + k });
        if (k % 3 === 1 && free(P(s + every / 2, depth - 1.1), 1)) sceneItems.push({ k: "palmpot", p: P(s + every / 2, depth - 1.1), r: k });
      }
      // fioriere da 1,6 m, a gruppi di tre con un varco di 2,4 m
      for (let s = 3, j = 0; s < L - 3; j++) {
        if (j % 4 === 3) { s += 2.4; continue; }
        const q = P(s + 0.8, depth);
        if (free(q, 1.5)) sceneItems.push({ k: "planter", p: q, r: rot });
        s += 1.7;
      }
      for (let s = 9; s < L - 4; s += 17) {
        const q = P(s, depth + 1.0);
        if (free(q, 1.2)) sceneItems.push({ k: "lamppost", p: q, r: Math.atan2(n[0], n[1]) });
      }
    }
    parts.push(`piazza "${pz.area}": ${front} palazzi, ${stone} tratti lastricati, arredo ${sceneItems.length - before}`);
  }
  sceneLog.push(`${sc.id}: ${parts.join(", ")}`);
  for (const m of missing) sceneLog.push(`  ⚠ ${sc.id}: nessun edificio in ${m}`);
}

// ───────────────────────────── POI ─────────────────────────────
const slugify = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function elementPosition(e: OsmElement): Vec2 | null {
  if (e.type === "node") return project(e.lat, e.lon);
  if (e.type === "way") {
    const polys = elementPolygons(e);
    if (polys[0]) return centroid(polys[0].outer);
    const pts = wayPoints(e);
    return pts.length ? polylineMid(pts) : null;
  }
  const polys = elementPolygons(e);
  if (polys[0]) return centroid(polys[0].outer);
  const n = e.members.map((m) => (m.type === "node" ? nodes.get(m.ref) : undefined)).find(Boolean);
  return n ? project(n.lat, n.lon) : null;
}
const findElement = (type: string, id: number): OsmElement | undefined =>
  type === "node" ? nodes.get(id) : type === "way" ? ways.get(id) : relations.find((r) => r.id === id);

const pois: Poi[] = [];
const curatedOsm = new Set<string>();
const missingCurated: string[] = [];
const curatedLog: string[] = [];
for (const c of CURATED_POIS) {
  let el: OsmElement | undefined;
  if (c.match.osm) el = findElement(c.match.osm.type, c.match.osm.id);
  if (!el && c.match.name) {
    const target = c.match.name.toLowerCase();
    el = raw.elements.find((e) => e.tags?.name?.toLowerCase() === target);
  }
  const pos = el ? elementPosition(el) : null;
  if (!el || !pos) { missingCurated.push(c.name); continue; }
  curatedOsm.add(`${el.type}/${el.id}`);
  curatedLog.push(`${c.id} ← ${el.type}/${el.id} "${el.tags?.name ?? ""}"`);
  pois.push({ id: c.id, name: c.name, description: c.description, pos: roundPt(pos), radius: c.radius, category: "curated", curated: true });
}

const ACCOMMODATION = new Set(["guest_house", "apartment", "hotel", "hostel", "motel", "camp_site", "caravan_site", "chalet"]);
const CULTURAL_AMENITY = new Set(["place_of_worship", "townhall", "theatre", "library", "arts_centre", "fountain", "marketplace"]);
const usedIds = new Set(pois.map((p) => p.id));
for (const e of raw.elements) {
  const t = e.tags;
  if (!t?.name || curatedOsm.has(`${e.type}/${e.id}`)) continue;
  let category: string | null = null;
  if (t.historic) category = "historic";
  else if (t.tourism && !ACCOMMODATION.has(t.tourism)) category = t.tourism;
  else if (t.amenity && CULTURAL_AMENITY.has(t.amenity)) category = t.amenity;
  else if (t.place === "square") category = "square";
  if (!category) continue;
  const pos = elementPosition(e);
  if (!pos) continue;
  if (pos[0] < minX || pos[0] > maxX || pos[1] < minZ || pos[1] > maxZ) continue;
  let id = slugify(t.name) || `poi-${e.id}`;
  if (usedIds.has(id)) id = `${id}-${e.id}`;
  usedIds.add(id);
  pois.push({ id, name: t.name, description: "", pos: roundPt(pos), radius: 25, category, curated: false });
}

// ───────────────────────────── Chunking ─────────────────────────────
const CS = CITY.chunkSize;
const cellOf = (p: Vec2): [number, number] => [Math.floor(p[0] / CS), Math.floor(p[1] / CS)];
const chunkMap = new Map<string, ChunkData>();
const getChunk = (cx: number, cz: number): ChunkData => {
  const key = chunkKey(cx, cz);
  let c = chunkMap.get(key);
  if (!c) { c = { key, cx, cz, buildings: [], roads: [] }; chunkMap.set(key, c); }
  return c;
};
for (const b of buildings) {
  const [cx, cz] = cellOf(centroid(b.outline));
  getChunk(cx, cz).buildings.push(b);
}
for (const pl of scenePlazas) (getChunk(...cellOf(centroid(pl.outline))).plazas ??= []).push(pl);
for (const it of sceneItems) (getChunk(...cellOf(it.p)).items ??= []).push(it);
for (const f of sceneFences) {
  const m = f.points[Math.floor(f.points.length / 2)]!;
  const c = getChunk(...cellOf(m));
  (c.fences ??= []).push(f);
}
for (const r of roads) {
  // spezza la polilinea in tratti di segmenti consecutivi nella stessa cella
  let runStart = 0;
  let runCell: string | null = null;
  const cumR = [0];
  for (let i = 1; i < r.points.length; i++) cumR.push(cumR[i - 1]! + Math.hypot(r.points[i]![0] - r.points[i - 1]![0], r.points[i]![1] - r.points[i - 1]![1]));
  const flush = (end: number) => {
    if (runCell === null || end <= runStart) return;
    const [cx, cz] = runCell.split("_").map(Number) as [number, number];
    getChunk(cx, cz).roads.push({ ...r, points: r.points.slice(runStart, end + 1), ...(r.look && runStart ? { s0: r1(cumR[runStart]!) } : {}) });
  };
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1]!, b = r.points[i]!;
    const [cx, cz] = cellOf([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    const key = chunkKey(cx, cz);
    if (key !== runCell) { flush(i - 1); runStart = i - 1; runCell = key; }
  }
  flush(r.points.length - 1);
}


// ───────────────────────────── Rilievo (DEM) ─────────────────────────────
/**
 * Griglia di quote dal Copernicus DEM (30 m) con due correzioni:
 * - mare: fondale sotto il livello del mare;
 * - costa: lungo le scogliere OSM si tiene la quota dell'altopiano fino al bordo (il DEM a 30 m
 *   le smusserebbe in scivoli); altrove il terreno scende dolce fino a ~0,6 m sulla battigia.
 */
const DEM_PATH = join(here, "raw", `${CITY.slug}.dem.json`);
const TERRAIN_STEP = CITY.chunkSize / 30;
interface DemRaw { source: string; lon0: number; lat0: number; dLon: number; dLat: number; width: number; height: number; values: number[] }
let terrainRef: CityData["meta"]["terrain"];
let terrainStats = "";
let terrainStats2 = "";
let terrainBin: Buffer | null = null;
let demSource = "";
if (existsSync(DEM_PATH)) {
  const dem = JSON.parse(readFileSync(DEM_PATH, "utf8")) as DemRaw;
  demSource = dem.source;
  // levigatura 3×3 (gaussiana): toglie il "rumore" di alberi e tetti del modello di superficie;
  const W = dem.width, H = dem.height;
  // due passate: con le facce piatte del terreno anche piccoli dossi si notano
  let smooth = Float32Array.from(dem.values);
  const K = [1, 2, 1];
  for (let pass = 0; pass < 2; pass++) {
    const src = smooth;
    smooth = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let sum = 0, wsum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(W - 1, Math.max(0, x + dx)), yy = Math.min(H - 1, Math.max(0, y + dy));
            const w = K[dx + 1]! * K[dy + 1]!;
            sum += src[yy * W + xx]! * w;
            wsum += w;
          }
        }
        smooth[y * W + x] = sum / wsum;
      }
    }
  }
  const demAt = (p: Vec2): number => {
    const lon = CITY.origin.lon + p[0] / kx, lat = CITY.origin.lat - p[1] / kz;
    const fx = Math.min(W - 1.001, Math.max(0, (lon - dem.lon0) / dem.dLon));
    const fy = Math.min(H - 1.001, Math.max(0, (lat - dem.lat0) / dem.dLat));
    const x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y;
    const v = (i: number, j: number) => smooth[j * W + i]!;
    return (v(x, y) * (1 - tx) + v(x + 1, y) * tx) * (1 - ty) + (v(x, y + 1) * (1 - tx) + v(x + 1, y + 1) * tx) * ty;
  };

  // segmenti di costa (bordi del mare che non stanno sul bordo della bbox) e scogliere, in una griglia
  type Seg = [Vec2, Vec2];
  const SEG_CELL = 50;
  const segGrid = (segs: Seg[]) => {
    const g = new Map<string, Seg[]>();
    for (const sg of segs) {
      const [a, b] = sg;
      for (let ix = Math.floor(Math.min(a[0], b[0]) / SEG_CELL); ix <= Math.floor(Math.max(a[0], b[0]) / SEG_CELL); ix++) {
        for (let iz = Math.floor(Math.min(a[1], b[1]) / SEG_CELL); iz <= Math.floor(Math.max(a[1], b[1]) / SEG_CELL); iz++) {
          const k = `${ix}_${iz}`;
          const l = g.get(k);
          if (l) l.push(sg); else g.set(k, [sg]);
        }
      }
    }
    return g;
  };
  const nearest = (g: Map<string, Seg[]>, p: Vec2, maxD: number): { d: number; q: Vec2 } | null => {
    const r = Math.ceil(maxD / SEG_CELL);
    const ix = Math.floor(p[0] / SEG_CELL), iz = Math.floor(p[1] / SEG_CELL);
    let best: { d: number; q: Vec2 } | null = null;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (const [a, b] of g.get(`${ix + dx}_${iz + dz}`) ?? []) {
          const vx = b[0] - a[0], vz = b[1] - a[1], L = vx * vx + vz * vz;
          const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / L)) : 0;
          const q: Vec2 = [a[0] + vx * t, a[1] + vz * t];
          const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (d <= maxD && (!best || d < best.d)) best = { d, q };
        }
      }
    }
    return best;
  };
  const coastSegs: Seg[] = [];
  for (const ring of sea) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      if (onEdge(a) && onEdge(b)) continue;
      coastSegs.push([a, b]);
    }
  }
  const islands = areas.filter((a) => a.kind === "island");
  for (const isl of islands) for (let i = 0; i < isl.outline.length; i++) coastSegs.push([isl.outline[i]!, isl.outline[(i + 1) % isl.outline.length]!]);
  const coastGrid = segGrid(coastSegs);
  const cliffSegs: Seg[] = [];
  for (const l of lines) if (l.kind === "cliff") for (let i = 1; i < l.points.length; i++) cliffSegs.push([l.points[i - 1]!, l.points[i]!]);
  const cliffGrid = segGrid(cliffSegs);
  // strade carrabili: dove passano non si "alza" la scogliera (la rampa al mare resta percorribile)
  const roadSegs: Seg[] = [];
  for (const e of graphEdges) for (let i = 1; i < e.points.length; i++) roadSegs.push([e.points[i - 1]!, e.points[i]!]);
  const roadGrid = segGrid(roadSegs);
  const underwater = (p: Vec2): boolean =>
    sea.some((r) => pointInRing(p, r)) && !islands.some((a) => pointInRing(p, a.outline));

  const COAST_RAMP = 40; // m su cui una costa bassa scende alla battigia
  const CLIFF_NEAR = 25; // m da una scogliera mappata
  const CLIFF_INLAND = 35; // m verso l'interno da cui si prende la quota dell'altopiano
  const x0 = Math.floor(minX / CITY.chunkSize) * CITY.chunkSize;
  const z0 = Math.floor(minZ / CITY.chunkSize) * CITY.chunkSize;
  const x1 = Math.ceil(maxX / CITY.chunkSize) * CITY.chunkSize;
  const z1 = Math.ceil(maxZ / CITY.chunkSize) * CITY.chunkSize;
  const nx = Math.round((x1 - x0) / TERRAIN_STEP) + 1;
  const nz = Math.round((z1 - z0) / TERRAIN_STEP) + 1;
  const hs = new Int16Array(nx * nz);
  let nWater = 0, nCliff = 0, nBeach = 0, hMin = Infinity, hMax = -Infinity;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const p: Vec2 = [x0 + i * TERRAIN_STEP, z0 + j * TERRAIN_STEP];
      let h: number;
      if (underwater(p)) {
        const c = nearest(coastGrid, p, 60);
        h = -2.5 - Math.min(6, (c ? c.d : 60) * 0.1);
        nWater++;
      } else {
        h = Math.max(0.3, demAt(p));
        const c = nearest(coastGrid, p, Math.max(COAST_RAMP, CLIFF_INLAND));
        if (c) {
          const cliff = nearest(cliffGrid, p, CLIFF_NEAR);
          if (cliff && c.d < CLIFF_INLAND && !nearest(roadGrid, p, 10)) {
            // altopiano: quota presa più all'interno, lungo la direzione costa → punto
            const dx = p[0] - c.q[0], dz = p[1] - c.q[1], L = Math.hypot(dx, dz) || 1;
            const k = CLIFF_INLAND - c.d;
            h = Math.max(h, demAt([p[0] + (dx / L) * k, p[1] + (dz / L) * k]));
            nCliff++;
          } else if (c.d < COAST_RAMP) {
            const t = c.d / COAST_RAMP;
            const s = t * t * (3 - 2 * t);
            h = 0.6 + (Math.max(0.6, h) - 0.6) * s;
            nBeach++;
          }
        }
      }
      const dm = Math.round(h * 10);
      hs[j * nx + i] = dm;
      hMin = Math.min(hMin, dm / 10);
      hMax = Math.max(hMax, dm / 10);
    }
  }
  // ── Scogliere nell'entroterra (e rifinitura di quelle sul mare): gradino netto lungo la linea OSM.
  // Il lato alto si riconosce confrontando il DEM 25 m a destra e a sinistra.
  {
    const NEAR = 9, PROBE = 25;
    let stepped = 0;
    for (const [a, b] of cliffSegs) {
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 0.5) continue;
      const nxv = -dz / L, nzv = dx / L; // normale "sinistra"
      const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const hl = demAt([mid[0] + nxv * PROBE, mid[1] + nzv * PROBE]), hr = demAt([mid[0] - nxv * PROBE, mid[1] - nzv * PROBE]);
      if (Math.abs(hl - hr) < 3) continue; // il DEM non vede dislivello: non si inventa
      const up = hl > hr ? 1 : -1;
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - NEAR - x0) / TERRAIN_STEP));
      const i1 = Math.min(nx - 1, Math.ceil((Math.max(a[0], b[0]) + NEAR - x0) / TERRAIN_STEP));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - NEAR - z0) / TERRAIN_STEP));
      const j1 = Math.min(nz - 1, Math.ceil((Math.max(a[1], b[1]) + NEAR - z0) / TERRAIN_STEP));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const idx = j * nx + i;
          if (hs[idx]! < 0) continue;
          const p: Vec2 = [x0 + i * TERRAIN_STEP, z0 + j * TERRAIN_STEP];
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (L * L)));
          const qx = a[0] + dx * t, qz = a[1] + dz * t;
          const d = Math.hypot(p[0] - qx, p[1] - qz);
          if (d > NEAR || nearest(roadGrid, p, 10)) continue;
          const side = (p[0] - qx) * nxv + (p[1] - qz) * nzv >= 0 ? 1 : -1;
          const cur = hs[idx]! / 10;
          const k = PROBE - d;
          const probe = demAt([p[0] + nxv * side * k, p[1] + nzv * side * k]);
          const h = side === up ? Math.max(cur, probe) : Math.min(cur, Math.max(0.6, probe));
          if (Math.abs(h - cur) > 0.05) { hs[idx] = Math.round(h * 10); stepped++; }
        }
      }
    }
    terrainStats2 += `; scogliere: ${stepped} punti a gradino`;
  }

  // ── Anti-picchi: sulla costa frastagliata un vertice di terra può restare alto in mezzo a vicini bassi
  // (una "piramide"). Un vertice non supera di oltre 1,5 m il terzo più alto degli 8 vicini:
  // un vero ciglio di scogliera ha sempre più vicini in alto, quindi resta com'è.
  {
    let capped = 0;
    for (let pass = 0; pass < 3; pass++) {
      const src = hs.slice();
      for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
          const idx = j * nx + i;
          if (src[idx]! < 0) continue;
          const nb: number[] = [];
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            if (!di && !dj) continue;
            const ii = i + di, jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < nx && jj < nz) nb.push(src[jj * nx + ii]!);
          }
          nb.sort((a, b) => b - a);
          const cap = (nb[2] ?? nb[nb.length - 1]!) + 15;
          if (src[idx]! > cap) { hs[idx] = cap; capped++; }
        }
      }
    }
    terrainStats2 += `; picchi smussati: ${capped}`;
  }

  // ── Livellatura delle strade carrabili: profilo levigato con pendenza massima, e terreno adattato
  // nella fascia della strada (le strade vere sono "spianate"; il DEM no, specie vicino alle scogliere).
  {
    const MAX_GRADE = 0.25, SAMPLE = 2, CORE = 5, BLEND = 12;
    const H = (x: number, z: number): number => {
      let fx = (x - x0) / TERRAIN_STEP, fz = (z - z0) / TERRAIN_STEP;
      fx = Math.min(nx - 1.0001, Math.max(0, fx)); fz = Math.min(nz - 1.0001, Math.max(0, fz));
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, r = j * nx + i;
      const h00 = hs[r]! / 10, h10 = hs[r + 1]! / 10, h01 = hs[r + nx]! / 10, h11 = hs[r + nx + 1]! / 10;
      return u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
    };
    // quota degli incroci: media del terreno nei dintorni (15 m)
    const nodeH = graphNodes.map((n) => {
      let sum = 0, c = 0;
      for (let dx = -15; dx <= 15; dx += 5) for (let dz = -15; dz <= 15; dz += 5) { sum += H(n.p[0] + dx, n.p[1] + dz); c++; }
      return Math.max(0.6, sum / c);
    });
    type RS = { p: Vec2; h: number };
    const samples: RS[] = [];
    for (const e of graphEdges) {
      const pts: Vec2[] = [];
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1]!, b = e.points[i]!;
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / SAMPLE));
        for (let k = i === 1 ? 0 : 1; k <= n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      const raw = pts.map((p) => Math.max(0.6, H(p[0], p[1])));
      // media mobile su ±10 m
      const W = 5;
      let prof = raw.map((_, i) => {
        let sum = 0, c = 0;
        for (let k = Math.max(0, i - W); k <= Math.min(raw.length - 1, i + W); k++) { sum += raw[k]!; c++; }
        return sum / c;
      });
      // raccordo agli incroci: correzione lineare perché gli estremi coincidano con le quote dei nodi
      const da = nodeH[e.a]! - prof[0]!, db = nodeH[e.b]! - prof[prof.length - 1]!;
      prof = prof.map((h, i) => h + da + ((db - da) * i) / Math.max(1, prof.length - 1));
      // pendenza massima: due passate (avanti e indietro)
      const dStep = (i: number) => Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
      for (let i = 1; i < prof.length; i++) prof[i] = Math.min(prof[i - 1]! + MAX_GRADE * dStep(i), Math.max(prof[i - 1]! - MAX_GRADE * dStep(i), prof[i]!));
      for (let i = prof.length - 2; i >= 0; i--) prof[i] = Math.min(prof[i + 1]! + MAX_GRADE * dStep(i + 1), Math.max(prof[i + 1]! - MAX_GRADE * dStep(i + 1), prof[i]!));
      pts.forEach((p, i) => samples.push({ p, h: prof[i]! }));
    }
    const SC = 20;
    const sg = new Map<string, RS[]>();
    for (const r of samples) {
      const k = `${Math.floor(r.p[0] / SC)}_${Math.floor(r.p[1] / SC)}`;
      const l = sg.get(k);
      if (l) l.push(r); else sg.set(k, [r]);
    }
    let graded = 0;
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = j * nx + i;
        if (hs[idx]! < 0) continue; // fondale
        const p: Vec2 = [x0 + i * TERRAIN_STEP, z0 + j * TERRAIN_STEP];
        const ix = Math.floor(p[0] / SC), iz = Math.floor(p[1] / SC);
        let best: RS | null = null, bd = BLEND;
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          for (const r of sg.get(`${ix + dx}_${iz + dz}`) ?? []) {
            const d = Math.hypot(r.p[0] - p[0], r.p[1] - p[1]);
            if (d < bd) { bd = d; best = r; }
          }
        }
        if (!best) continue;
        const w = bd <= CORE ? 1 : 1 - (bd - CORE) / (BLEND - CORE);
        const s2 = w * w * (3 - 2 * w);
        hs[idx] = Math.round((hs[idx]! / 10 + (best.h - hs[idx]! / 10) * s2) * 10);
        graded++;
      }
    }
    terrainStats2 += `; strade livellate (pendenza ≤ ${MAX_GRADE * 100}%): ${graded} punti del terreno adattati`;
  }

  // ── Lotti spianati delle scene: quota fissa dentro la sagoma, raccordo morbido intorno
  {
    const BL = 14;
    let pads = 0;
    for (const pad of levelPads) {
      const xs = pad.ring.map((p) => p[0]), zs = pad.ring.map((p) => p[1]);
      const i0 = Math.max(0, Math.floor((Math.min(...xs) - BL - x0) / TERRAIN_STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(...xs) + BL - x0) / TERRAIN_STEP));
      const j0 = Math.max(0, Math.floor((Math.min(...zs) - BL - z0) / TERRAIN_STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(...zs) + BL - z0) / TERRAIN_STEP));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const idx = j * nx + i;
        if (hs[idx]! < 0) continue;
        const p: Vec2 = [x0 + i * TERRAIN_STEP, z0 + j * TERRAIN_STEP];
        let d = 0;
        if (!pointInRing(p, pad.ring)) {
          d = Infinity;
          for (let k = 0; k < pad.ring.length; k++) d = Math.min(d, distToSeg(p, pad.ring[k]!, pad.ring[(k + 1) % pad.ring.length]!));
        }
        if (d >= BL) continue;
        const w = 1 - d / BL, s2 = w * w * (3 - 2 * w);
        hs[idx] = Math.round((hs[idx]! / 10 + (pad.h - hs[idx]! / 10) * s2) * 10);
        pads++;
      }
    }
    if (pads) terrainStats2 += `; lotti spianati: ${pads} punti`;
  }

  terrainBin = Buffer.from(hs.buffer);
  terrainRef = { file: "terrain.bin", x0, z0, step: TERRAIN_STEP, nx, nz };
  const spawnPoi = pois.find((p) => p.id === CITY.spawn);
  const hAt = (p: Vec2) => hs[Math.round((p[1] - z0) / TERRAIN_STEP) * nx + Math.round((p[0] - x0) / TERRAIN_STEP)]! / 10;
  terrainStats = `Rilievo: ${nx}×${nz} punti ogni ${TERRAIN_STEP.toFixed(2)} m da ${dem.source}; quote ${hMin}…${hMax} m` +
    `${spawnPoi ? `, ${spawnPoi.name} ${hAt(spawnPoi.pos).toFixed(1)} m` : ""}; mare ${nWater}, scogliera ${nCliff}, costa bassa ${nBeach}`;
} else {
  terrainStats = `Rilievo: manca ${DEM_PATH} (npm run data:fetch -- --only dem): città piatta`;
}

// ───────────────────────────── Output ─────────────────────────────
// si svuota la cartella senza eliminarla: il server di sviluppo (Vite) continua a vederla
mkdirSync(CHUNK_DIR, { recursive: true });
for (const f of readdirSync(CHUNK_DIR)) if (f.endsWith(".json")) rmSync(join(CHUNK_DIR, f));

let totalRaw = 0, totalGz = 0;
const writeJson = (path: string, data: unknown): number => {
  const s = JSON.stringify(data);
  writeFileSync(path, s);
  totalRaw += Buffer.byteLength(s);
  const gz = gzipSync(s).length;
  totalGz += gz;
  return gz;
};

if (terrainBin) {
  writeFileSync(join(OUT_DIR, "terrain.bin"), terrainBin);
  totalRaw += terrainBin.length;
  totalGz += gzipSync(terrainBin).length;
}

const chunkRefs: ChunkRef[] = [];
for (const c of [...chunkMap.values()].sort((a, b) => a.cz - b.cz || a.cx - b.cx)) {
  const file = `chunks/${c.key}.json`;
  writeJson(join(OUT_DIR, file), c);
  chunkRefs.push({ key: c.key, cx: c.cx, cz: c.cz, file, buildings: c.buildings.length, roads: c.roads.length });
}

// ───────────────────────────── Alberi ─────────────────────────────
// Da OSM (alberi isolati e filari), più alcuni alberi decorativi in parchi e prati e palme nelle piazze
// (posizioni pseudo-casuali ma deterministiche, lontane da strade ed edifici).
const trees: Tree[] = [];
{
  const roadSegs = roads.map((r) => ({ pts: r.points, hw: r.width / 2 }));
  const nearRoad = (p: Vec2, m: number) => roadSegs.some((r) => {
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1]!, b = r.pts[i]!;
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
      if (Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t) < r.hw + m) return true;
    }
    return false;
  });
  const bGrid = new Map<string, Building[]>();
  for (const b of buildings) {
    const c = centroid(b.outline);
    const k = `${Math.floor(c[0] / 50)}_${Math.floor(c[1] / 50)}`;
    (bGrid.get(k) ?? bGrid.set(k, []).get(k)!).push(b);
  }
  const inBuilding = (p: Vec2) => {
    const ix = Math.floor(p[0] / 50), iz = Math.floor(p[1] / 50);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const bd of bGrid.get(`${ix + a}_${iz + b}`) ?? []) if (pointInRing(p, bd.outline)) return true;
    }
    return false;
  };
  const inSea = (p: Vec2) => sea.some((r) => pointInRing(p, r));
  const ok = (p: Vec2, m: number) => p[0] > minX && p[0] < maxX && p[1] > minZ && p[1] < maxZ && !inSea(p) && !inBuilding(p) && !nearRoad(p, m);
  for (const e of raw.elements) {
    const t = (e as OsmElement & { tags?: Tags }).tags;
    if (e.type === "node" && t?.natural === "tree") {
      const n = e as OsmNode;
      const p = roundPt(project(n.lat, n.lon));
      if (ok(p, 0)) trees.push({ p, kind: t.leaf_type === "needleleaved" ? "pine" : t.genus === "Phoenix" || t.genus === "Washingtonia" ? "palm" : "tree", osm: true });
    }
    if (e.type === "way" && t?.natural === "tree_row") {
      const pts = wayPoints(e as OsmWay);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!, b = pts[i]!;
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 7));
        for (let k = 0; k < n; k++) {
          const p = roundPt([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
          if (ok(p, 0)) trees.push({ p, kind: t.leaf_type === "needleleaved" ? "pine" : "tree", osm: true });
        }
      }
    }
  }
  // piante delle scene, e cespugli (qualche albero) sparsi negli incolti
  for (const t of scenePlants) if (!inBuilding(t.p)) trees.push(t);
  for (const a of areas) {
    if (a.kind !== "scrub") continue;
    const xs = a.outline.map((q) => q[0]), zs = a.outline.map((q) => q[1]);
    for (let x = Math.min(...xs); x < Math.max(...xs); x += 4) {
      for (let z = Math.min(...zs); z < Math.max(...zs); z += 4) {
        const seed = Math.abs(a.id % 100000) + Math.round(x * 7 + z * 13);
        if (rand01(seed, 11) > 0.16) continue;
        const p = roundPt([x + (rand01(seed, 12) - 0.5) * 3, z + (rand01(seed, 13) - 0.5) * 3]);
        if (!pointInRing(p, a.outline) || !ok(p, 1.6)) continue;
        trees.push({ p, kind: rand01(seed, 14) < 0.12 ? "tree" : "bush", osm: false });
      }
    }
  }
  for (const a of areas) {
    if (scenePlazaIds.has(a.id)) continue;
    const decor = a.kind === "park" ? { step: 9, kind: "tree" as const, p: 0.75 } : a.kind === "grass" ? { step: 14, kind: "tree" as const, p: 0.4 }
      : a.kind === "square" ? { step: 13, kind: "palm" as const, p: 0.55 } : null;
    if (!decor) continue;
    const xs = a.outline.map((q) => q[0]), zs = a.outline.map((q) => q[1]);
    let placed = 0;
    for (let x = Math.min(...xs); x < Math.max(...xs); x += decor.step) {
      for (let z = Math.min(...zs); z < Math.max(...zs); z += decor.step) {
        const seed = Math.abs(a.id) + Math.round(x * 7 + z * 13);
        if (rand01(seed, 1) > decor.p) continue;
        const p = roundPt([x + (rand01(seed, 2) - 0.5) * decor.step * 0.7, z + (rand01(seed, 3) - 0.5) * decor.step * 0.7]);
        if (!pointInRing(p, a.outline) || (a.holes ?? []).some((h) => pointInRing(p, h))) continue;
        if (!ok(p, 2.5)) continue;
        const kind = decor.kind === "tree" && rand01(seed, 4) < 0.3 ? "pine" : decor.kind;
        trees.push({ p, kind, osm: false });
        if (++placed >= (a.kind === "square" ? 10 : 80)) break;
      }
    }
  }
}

// ───────────────────────────── Zone ─────────────────────────────
// Nomi di zona per l'HUD (quartiere/contrada): località OSM, spiagge, porto. Solo dati OSM.
const places: Place[] = [];
for (const e of raw.elements) {
  const t = e.tags;
  if (!t?.name) continue;
  let kind: Place["kind"] | null = null;
  if (t.place && t.place !== "square" && t.place !== "islet") kind = "place";
  else if (t.natural === "beach") kind = "beach";
  else if (t.leisure === "marina" || t.harbour) kind = "harbour";
  if (!kind) continue;
  let p: Vec2 | null = null;
  if (e.type === "node") p = project(e.lat, e.lon);
  else if (e.type === "way") {
    const pts = wayPoints(e);
    if (pts.length) p = [pts.reduce((a, q) => a + q[0], 0) / pts.length, pts.reduce((a, q) => a + q[1], 0) / pts.length];
  }
  if (!p || places.some((o) => o.name === t.name && o.kind === kind)) continue;
  places.push({ name: t.name, kind, p: roundPt(p) });
}
// contrade e frazioni dal file a parte (riquadro più largo), se c'è
if (existsSync(PLACES_PATH)) {
  const extra = JSON.parse(readFileSync(PLACES_PATH, "utf8")) as { elements: { type: string; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Tags }[] };
  for (const e of extra.elements) {
    const name = e.tags?.name;
    const ll = e.center ?? (e.lat !== undefined && e.lon !== undefined ? { lat: e.lat, lon: e.lon } : null);
    if (!name || !ll || places.some((o) => o.name === name)) continue;
    const p = project(ll.lat, ll.lon);
    // fino a 1,5 km fuori dalla città: oltre non serve
    if (p[0] < minX - 1500 || p[0] > maxX + 1500 || p[1] < minZ - 1500 || p[1] > maxZ + 1500) continue;
    places.push({ name, kind: "place", p: roundPt(p) });
  }
} else {
  console.log(`(nomi di zona: manca ${PLACES_PATH}; npm run data:fetch -- --only places)`);
}
console.log(`Zone: ${places.map((z) => `${z.name} (${z.kind})`).join(", ") || "nessuna"}`);

// ───────────────────────────── Skyline ─────────────────────────────
// Tutti gli edifici a basso dettaglio (contorno semplificato, altezza, colore): il gioco li mostra
// oltre il raggio dei chunk, così la città si vede anche da lontano.
const skyColors: string[] = [];
const skyline: number[][] = [];
for (const b of buildings) {
  const s = simplifyPolygon(b.outline, [], 1.2).outer;
  const ring = s.length >= 3 ? s : b.outline;
  let ci = skyColors.indexOf(b.color);
  if (ci < 0) { ci = skyColors.length; skyColors.push(b.color); }
  let ri = skyColors.indexOf(b.roof);
  if (ri < 0) { ri = skyColors.length; skyColors.push(b.roof); }
  skyline.push([Math.round(b.height * 10) / 10, ci, ri, ...ring.flatMap((p) => [Math.round(p[0] * 2) / 2, Math.round(p[1] * 2) / 2])]);
}
const skyGz = writeJson(join(OUT_DIR, "skyline.json"), { colors: skyColors, b: skyline });

const spawnOk = pois.some((p) => p.id === CITY.spawn);
const city: CityData = {
  meta: {
    name: CITY.name,
    generated: new Date().toISOString(),
    origin: CITY.origin,
    bounds: { minX: r1(minX), minZ: r1(minZ), maxX: r1(maxX), maxZ: r1(maxZ) },
    chunkSize: CS,
    spawn: CITY.spawn,
    attribution: "© OpenStreetMap contributors (ODbL)",
    credits: [
      { text: "© OpenStreetMap contributors (ODbL)", url: "https://www.openstreetmap.org/copyright" },
      ...(overtureStats.added
        ? [{ text: `Edifici aggiuntivi: Microsoft Building Footprints via Overture Maps Foundation (ODbL), release ${overtureStats.release}`, url: "https://docs.overturemaps.org/attribution/" }]
        : []),
      ...(terrainRef
        ? [{ text: `Rilievo: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 e © Airbus Defence and Space GmbH 2014-2018, fornito nell'ambito di COPERNICUS dall'Unione Europea e dall'ESA (${demSource})`, url: "https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model" }]
        : []),
    ],
    ...(terrainRef ? { terrain: terrainRef } : {}),
  },
  sea,
  areas,
  lines,
  pois,
  graph: { nodes: graphNodes, edges: graphEdges },
  chunks: chunkRefs,
  trees,
  places,
};
const cityGz = writeJson(join(OUT_DIR, "city.json"), city);

// ───────────────────────────── Report ─────────────────────────────
const km = (rs: Road[]) => (rs.reduce((s, r) => s + polylineLength(r.points), 0) / 1000).toFixed(1);
const count = <T extends string>(arr: T[]) => Object.entries(arr.reduce<Record<string, number>>((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {}))
  .sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");

console.log(`\n══════ Report ${CITY.name} ══════`);
console.log(`Area: ${((maxX - minX) / 1000).toFixed(2)} × ${((maxZ - minZ) / 1000).toFixed(2)} km`);
console.log(`Edifici: ${buildings.length} — OSM ${buildings.filter((b) => b.source === "osm").length} (scartati < 6 m²: ${discardedSmall}), Microsoft/Overture ${overtureStats.added}`);
if (overtureStats.total) {
  console.log(`  Overture ${overtureStats.release}: ${overtureStats.total} totali, ${overtureStats.osmSource} già OSM; scartati: < 15 m² ${overtureStats.small}, in piazza ${overtureStats.inSquare}, sovrapposti a OSM ${overtureStats.overlapOsm}, su strada ${overtureStats.onRoad}`);
}
console.log(`  case affiancate: ${splitStats.blocks} blocchi divisi (di cui terrace ${splitStats.terrace}) in ${splitStats.houses} case; non divisi: ${splitStats.skippedSingles} con edifici singoli OSM dentro, ${splitStats.skippedHoles} con cortili, ${splitStats.skippedArea} con taglio incompleto`);
console.log(`  tipi: ${count(buildings.map((b) => b.kind))}`);
console.log(`  altezza OSM da: height ${heightSource.height}, building:levels ${heightSource.levels}, default ${heightSource.default}`);
console.log(`Strade: ${roads.length} way, ${km(roads)} km totali, ${km(roads.filter((r) => r.drivable))} km guidabili`);
console.log(`  tipi: ${count(roads.map((r) => r.kind))}`);
console.log(`Grafo: ${graphNodes.length} nodi, ${graphEdges.length} archi (${blockedEdges} non percorribili: edificio a < ${CLEARANCE} m dalla mezzeria)`);
console.log(`Mare: ${sea.length} poligoni (costa: ${openCoast.length} catene aperte, ${closedCoast.length} isole, ${droppedCoast} tratti scartati)`);
console.log(`Aree: ${areas.length} (${count(areas.map((a) => a.kind))})`);
console.log(`Linee: ${lines.length} (${count(lines.map((l) => l.kind))})`);
console.log(`POI: ${pois.length} (curati ${pois.filter((p) => p.curated).length}/${CURATED_POIS.length}, da OSM ${pois.filter((p) => !p.curated).length})`);
for (const l of curatedLog) console.log(`  ✓ ${l}`);
for (const m of missingCurated) console.log(`  ⚠ POI curato NON trovato in OSM: ${m}`);
const todo = pois.filter((p) => p.curated && !p.description).map((p) => p.id);
if (todo.length) console.log(`  TODO descrizioni mancanti: ${todo.join(", ")}`);
if (!spawnOk) console.log(`  ⚠ spawn "${CITY.spawn}" non è un POI valido`);
console.log(terrainStats + terrainStats2);
console.log(`Scene ricostruite: ${SCENES.length}`);
for (const l of sceneLog) console.log(`  ${l}`);
console.log(`Alberi: ${trees.length} (da OSM ${trees.filter((t) => t.osm).length}; decorativi: ${count(trees.filter((t) => !t.osm).map((t) => t.kind))})`);
console.log(`Chunk: ${chunkRefs.length} celle da ${CS} m; skyline ${(skyGz / 1024).toFixed(0)} KB gz`);
console.log(`File: city.json ${(cityGz / 1024).toFixed(0)} KB gz · totale ${(totalRaw / 1e6).toFixed(2)} MB (${(totalGz / 1e6).toFixed(2)} MB gzip, limite 5 MB)`);
if (totalGz > 5e6) console.log("  ⚠ supera il limite di 5 MB gzip!");
