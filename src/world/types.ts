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
  /** Stile ricostruito a mano da foto (config/scenes.ts); assente = facciata generica. */
  style?: BuildingStyle;
  /** Per lo stile "loggia": direzione (versore x,z) verso cui guarda la facciata a gradoni. */
  front?: Vec2;
  /** Stile delle persiane forzato (0 verdi, 1 marroni, 2 azzurre, 3 tapparelle, 4 moderne). */
  shutters?: number;
  /** Zoccolo in pietra/piastrelle alto ~0,9 m alla base delle facciate (scene). */
  plinth?: boolean;
}

/**
 * Stili di edificio ricostruiti dalle foto:
 * - loggia: palazzina bianca a gradoni con logge ad arco e ringhiere rosse (anni '70–'80);
 * - rustico: casa non finita, telaio in cemento e tamponature in mattoni forati;
 * - scheletro: solo pilastri e solai in cemento, senza muri;
 * - villa: intonaco pieno e tetto a padiglione in tegole;
 * - antico: vecchio edificio in pietra senza intonaco, muri pieni (poche finestre piccole);
 * - palazzo: palazzo storico con basamento bugnato in pietra e merlatura in cima (Palazzo d'Aumale);
 * - chiesa: facciata barocca in pietra con due campanili sul lato `front`, navata con tetto in cotto.
 */
export type BuildingStyle = "loggia" | "rustico" | "scheletro" | "villa" | "chiesa" | "palazzo" | "antico";

/** Recinzioni e muretti di confine (da config/scenes.ts). */
export type FenceKind =
  | "muro-ringhiera-rossa" // muretto bianco con ringhiera rossa a sbarre
  | "cancello-rosso" // cancello in lamiera rossa
  | "pietra-cancellata" // muretto rivestito in pietra con pilastri e cancellata nera
  | "muro-pietra" // muro vecchio a blocchi di tufo
  | "muretto-cemento" // muretto basso di cemento grezzo
  | "lamiera" // cancello / recinzione in lamiera ondulata grigia
  | "paletti" // pali di un cancello aperto (fine dell'asfalto)
  | "ringhiera-tubolare" // ringhiera bianca a tubi (passeggiata a mare)
  | "rete-paletti" // paletti di legno con fili (campi)
  | "muro-rivestito" // muretto con rivestimento in piastrelle e copertina in cotto
  | "muro-cancellata" // muretto intonacato con pilastri e cancellata in ferro nero (ville)
  | "cancello-ferro" // cancello carraio in ferro tra due pilastri
  | "guardrail"; // guardrail stradale in acciaio zincato su paletti (bordo della scogliera)

export interface Fence {
  kind: FenceKind;
  points: Vec2[];
}

/** Aspetto di una strada ricostruita a mano (da config/scenes.ts). Lati: +1 / -1 come in offsetLine. */
export interface RoadLook {
  /** Lati con marciapiede (default: entrambi, dove ci sono case). */
  sidewalks?: number[];
  /** Carreggiata in lastre di pietra (vie e piazze pedonali ricostruite). */
  stone?: true;
  /** Marciapiede in lastre di cemento invece che in mattonelle. */
  concrete?: true;
  sidewalkWidth?: number;
  /** Pali della luce (alti zincati o a pastorale) sul lato indicato, ogni `every` m, nel tratto [from, to]. */
  poles?: { side: number; every: number; from: number; to?: number; kind?: "pole" | "pastorale" }[];
  /** Larghezza della carreggiata disegnata (m), se diversa da OSM. */
  width?: number;
  /** Marciapiedi a tratti: lato, progressive, larghezza e pavimentazione. Sostituisce `sidewalks`. */
  sidewalkRanges?: { side: number; from: number; to: number; width: number; style: "rosa" | "cemento" | "cotto" }[];
  /** Segnaletica: linea gialla continua sul bordo `yellow` (lato), linea blu dei parcheggi sul lato `blue`.side. */
  markings?: { yellow?: number; blue?: { side: number; from: number; to: number; white?: boolean } };
  /** Niente linea di mezzeria (senso unico stretto). */
  noCenterLine?: boolean;
  /** Auto parcheggiate solo su questo lato e in questo tratto (m dall'inizio). */
  /** Auto parcheggiate: lato (+1 / -1, 0 = entrambi), tratto e densità (0–1, default 0.62). */
  parking?: { side: number; from: number; to: number; density?: number; inset?: number; clear?: number };
  /** false: niente negozi al piano terra anche se il nome la fa sembrare una via principale. */
  shops?: boolean;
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
  look?: RoadLook;
  /** Progressiva (m) del primo punto lungo la way intera (i pezzi nei chunk ne sono tratti). */
  s0?: number;
}

export type AreaKind = "scrub" | "beach" | "park" | "grass" | "residential" | "farmland" | "harbour" | "square" | "cemetery" | "island" | "water" | "pier" | "other";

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
  kind: "tree" | "pine" | "palm" | "bush";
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
  fences?: Fence[];
  /** Piazze pavimentate in lastre di pietra; `axis` = verso in cui sono posate le lastre. */
  plazas?: { outline: Ring; axis: Vec2 }[];
  /** Arredo fisso delle scene (dehors dei bar, lampioni): tipo, posizione, rotazione. */
  items?: SceneItem[];
}

export type SceneItemKind = "umbrella" | "planter" | "table" | "lamppost" | "palmpot"
  | "ficus" | "lanterna" | "lanterna_muro" | "bench" | "flag_it" | "flag_de" | "flag_eu" | "flag_si" | "hedge" | "billboard";
export interface SceneItem { k: SceneItemKind; p: Vec2; r: number }

export const chunkKey = (cx: number, cz: number): string => `${cx}_${cz}`;

export interface Place { name: string; kind: "place" | "beach" | "harbour"; p: Vec2 }
