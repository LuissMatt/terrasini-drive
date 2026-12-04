/**
 * Formato dei dati della città, condiviso tra pipeline (scrittura) e gioco (lettura).
 * Coordinate in metri sul piano locale: x = est, z = sud. Un punto è [x, z].
 */
export type Vec2 = [number, number];
export type Ring = Vec2[];

export type BuildingKind = "house" | "church" | "garage" | "public" | "commercial" | "industrial" | "other";

export interface Building {
  id: number; // id OSM
  outline: Ring; // anello esterno, senso antiorario (visto dall'alto, x→est, z→sud)
  holes?: Ring[];
  height: number;
  kind: BuildingKind;
  color: string; // hex muro
  roof: string; // hex tetto
  source: "osm" | "ms"; // ms = Microsoft ML Buildings via Overture
  part?: 1; // casa ricavata dalla suddivisione di un blocco: altezza e colore già propri
}

export type RoadKind =
  | "primary" | "secondary" | "tertiary" | "residential" | "unclassified"
  | "living_street" | "pedestrian" | "service" | "track" | "footway" | "other";

export interface Road {
  id: number;
  kind: RoadKind;
  name?: string;
  width: number;
  drivable: boolean;
  points: Vec2[];
}

export type AreaKind = "beach" | "park" | "grass" | "residential" | "farmland" | "harbour" | "square" | "cemetery" | "island" | "water" | "pier" | "other";

export interface Area {
  id: number;
  kind: AreaKind;
  name?: string;
  outline: Ring;
  holes?: Ring[];
}

export interface Line {
  id: number;
  kind: "cliff" | "pier" | "breakwater";
  points: Vec2[];
}

export interface Poi {
  id: string;
  name: string;
  description: string;
  pos: Vec2;
  radius: number;
  category: string;
  curated: boolean;
}

export interface GraphNode { id: number; p: Vec2 }
export interface GraphEdge {
  a: number; // indice in nodes
  b: number;
  length: number;
  name?: string;
  kind: RoadKind;
  oneway: boolean; // true = percorribile solo da a verso b
  /** Il veicolo non ci passa: un edificio è a meno di ~1 m dalla mezzeria (dati OSM/edifici non allineati). */
  blocked?: true;
  points: Vec2[]; // polilinea da a a b (estremi inclusi)
}

export interface ChunkRef { key: string; cx: number; cz: number; file: string; buildings: number; roads: number }

export interface CityMeta {
  name: string;
  generated: string;
  origin: { lat: number; lon: number };
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  chunkSize: number;
  spawn: string;
  attribution: string;
  /** Crediti delle fonti dati, da mostrare nella schermata Crediti. */
  credits: { text: string; url: string }[];
  /** Rilievo: griglia regolare di quote (file binario Int16 little-endian, decimetri). */
  terrain?: TerrainRef;
}

export interface TerrainRef {
  file: string;
  /** Angolo nord-ovest della griglia (x minimo, z minimo) e passo in metri. */
  x0: number;
  z0: number;
  step: number;
  /** Numero di vertici lungo x e lungo z (riga per riga, z crescente). */
  nx: number;
  nz: number;
}

/** Albero: da OSM (natural=tree, tree_row) o piantato dalla pipeline in parchi e piazze. */
export interface Tree {
  p: Vec2;
  kind: "tree" | "pine" | "palm";
  /** true = posizione da OSM; false = decorativo (parchi e piazze). */
  osm: boolean;
}

export interface CityData {
  meta: CityMeta;
  sea: Ring[]; // poligoni del mare
  areas: Area[];
  lines: Line[];
  pois: Poi[];
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  chunks: ChunkRef[];
  trees?: Tree[];
  /** Nomi di zona (località, spiagge, porto) per l'HUD. */
  places?: Place[];
}

export interface ChunkData {
  key: string;
  cx: number;
  cz: number;
  buildings: Building[];
  roads: Road[];
}

export const chunkKey = (cx: number, cz: number): string => `${cx}_${cz}`;

export interface Place { name: string; kind: "place" | "beach" | "harbour"; p: Vec2 }
