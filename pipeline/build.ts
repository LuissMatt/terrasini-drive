/**
 * Elabora i dati OSM grezzi e produce public/data/city.json + public/data/chunks/*.json
 *
 *   npm run data:build
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { simplify, polygon as turfPolygon } from "@turf/turf";
import { CITY } from "../config/city.ts";
import { CURATED_POIS } from "../config/pois.ts";
import type {
  Area, AreaKind, Building, BuildingKind, ChunkData, ChunkRef, CityData, GraphEdge, GraphNode,
  Line, Poi, Ring, Road, RoadKind, Vec2,
} from "../src/world/types.ts";
import { chunkKey } from "../src/world/types.ts";

const here = dirname(fileURLToPath(import.meta.url));
const RAW_PATH = join(here, "raw", `${CITY.slug}.osm.json`);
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
    buildings.push({
      id: e.id,
      outline: n.outer,
      ...(n.holes.length ? { holes: n.holes } : {}),
      height,
      kind,
      color: kind === "church" ? pick(PALETTE.church, e.id, 2) : pick(PALETTE.walls, e.id, 2),
      roof: tiled ? pick(PALETTE.roofsTile, e.id, 4) : pick(PALETTE.roofsFlat, e.id, 4),
      source: "osm",
    });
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
for (const r of roads) {
  // spezza la polilinea in tratti di segmenti consecutivi nella stessa cella
  let runStart = 0;
  let runCell: string | null = null;
  const flush = (end: number) => {
    if (runCell === null || end <= runStart) return;
    const [cx, cz] = runCell.split("_").map(Number) as [number, number];
    getChunk(cx, cz).roads.push({ ...r, points: r.points.slice(runStart, end + 1) });
  };
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1]!, b = r.points[i]!;
    const [cx, cz] = cellOf([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    const key = chunkKey(cx, cz);
    if (key !== runCell) { flush(i - 1); runStart = i - 1; runCell = key; }
  }
  flush(r.points.length - 1);
}

// ───────────────────────────── Output ─────────────────────────────
if (existsSync(CHUNK_DIR)) rmSync(CHUNK_DIR, { recursive: true });
mkdirSync(CHUNK_DIR, { recursive: true });

let totalRaw = 0, totalGz = 0;
const writeJson = (path: string, data: unknown): number => {
  const s = JSON.stringify(data);
  writeFileSync(path, s);
  totalRaw += Buffer.byteLength(s);
  const gz = gzipSync(s).length;
  totalGz += gz;
  return gz;
};

const chunkRefs: ChunkRef[] = [];
for (const c of [...chunkMap.values()].sort((a, b) => a.cz - b.cz || a.cx - b.cx)) {
  const file = `chunks/${c.key}.json`;
  writeJson(join(OUT_DIR, file), c);
  chunkRefs.push({ key: c.key, cx: c.cx, cz: c.cz, file, buildings: c.buildings.length, roads: c.roads.length });
}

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
    ],
  },
  sea,
  areas,
  lines,
  pois,
  graph: { nodes: graphNodes, edges: graphEdges },
  chunks: chunkRefs,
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
console.log(`Chunk: ${chunkRefs.length} celle da ${CS} m`);
console.log(`File: city.json ${(cityGz / 1024).toFixed(0)} KB gz · totale ${(totalRaw / 1e6).toFixed(2)} MB (${(totalGz / 1e6).toFixed(2)} MB gzip, limite 5 MB)`);
if (totalGz > 5e6) console.log("  ⚠ supera il limite di 5 MB gzip!");
