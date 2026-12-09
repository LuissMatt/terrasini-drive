/**
 * Luoghi ricostruiti a mano dalle foto (Street View), sopra i dati OSM.
 *
 * OSM dà solo sagome e strade: qui si aggiunge quello che si vede davvero. Ci sono lo stile e l'altezza
 * degli edifici, le recinzioni, i lotti incolti, il marciapiede, i pali della luce e le auto in sosta.
 * La pipeline (`pipeline/build.ts`, «Scene») applica tutto e il report dice cosa ha trovato.
 *
 * Coordinate in metri sul piano locale (x = est, z = sud, origine = CITY.origin). Gli edifici si
 * scelgono con un punto qualsiasi dentro la sagoma, quindi la scelta regge anche se la pipeline
 * rinumera le case affiancate. Recinzioni e lotti si danno lungo una strada: lato (+1 / -1, come
 * `offsetLine`: +1 = a destra di chi percorre la via nel verso dei punti OSM), distanza
 * dall'asse e tratto in metri dall'inizio della via.
 */
import type { BuildingStyle, FenceKind, RoadLook, SceneItemKind, Tree, Vec2 } from "../src/world/types.ts";

export interface SceneBuilding {
  /** Punti dentro le sagome da modificare (uno per edificio). */
  at: Vec2[];
  style?: BuildingStyle;
  /** Altezza in metri (per le ville: fino alla gronda, il tetto è in più). */
  height?: number;
  color?: string;
  roof?: string;
  /** Solo "loggia": verso (x, z) in cui guarda la facciata a gradoni. */
  front?: Vec2;
  /** Terreno spianato a questa quota (m) sotto la sagoma, raccordato in 14 m: il DEM a 8 m non vede i lotti spianati. */
  level?: number;
}

/** Striscia lungo una via: lato, distanza dall'asse (m), tratto [from, to] in metri dall'inizio. */
export interface Band { side: number; offset: number; from: number; to: number }

/** `lots`: recinzione divisa in proprietà di 12–22 m con un cancello in ferro fra l'una e l'altra; si interrompe da
 *  sola agli incroci e davanti agli edifici che arrivano sul filo della strada. */
export interface SceneFence extends Band { kind: FenceKind; lots?: boolean }

/** Piante nei giardini lungo la via: una ogni `every` m a distanza `offset` [min, max] dall'asse, tipi a rotazione. */
export interface ScenePlantRow { side: number; offset: [number, number]; from: number; to: number; every: number; kinds: Tree["kind"][] }
export interface SceneArea extends Band { kind: "scrub" | "grass"; depth: number }

/** Piazza pedonale: lastre di pietra, palazzi intorno, dehors dei bar lungo i lati lunghi. */
export interface ScenePlaza {
  /** Nome dell'area OSM place=square. */
  area: string;
  /** Strade (per id OSM) da pavimentare come la piazza. */
  stoneRoads: number[];
  /** Edifici che si affacciano sulla piazza (entro `within` m dal bordo): altezza, colori, persiane. */
  frontage: { within: number; height: number; colors: string[]; shutters: number; except: Vec2[] };
  /** Dehors lungo i lati più lunghi di `minEdge` m: profondità dalla facciata, passo degli ombrelloni. */
  dehors: { minEdge: number; depth: number; every: number };
}

export interface Scene {
  id: string;
  /** Da dove viene la ricostruzione. */
  source: string;
  /** Nome della via OSM (deve esistere una sola way guidabile con questo nome, o si dà `roadId`). */
  road?: string;
  roadId?: number;
  look?: RoadLook;
  /** Prolungamento sterrato oltre la fine dell'asfalto (m). */
  trackAfterEnd?: number;
  buildings: SceneBuilding[];
  /** Recinzioni, lotti e piante: lungo `road`. */
  fences?: SceneFence[];
  areas?: SceneArea[];
  plants?: { kind: Tree["kind"]; side: number; offset: number; at: number }[];
  plaza?: ScenePlaza;
  /** Edifici lungo un tratto della via (centroide entro `within` m dall'asse, sul lato dato). */
  frontage?: { side: number; from: number; to: number; within: number; colors: string[]; height?: [number, number]; shutters?: number; plinth?: boolean; villas?: number }[];
  plantRows?: ScenePlantRow[];
  /** File di arredo lungo la via: un oggetto ogni `every` m tra `from` e `to` (lato, distanza dall'asse). */
  /** `toFacade`: l'oggetto va sulla facciata più vicina sul lato (lampioni a muro); `offset` è la distanza massima. */
  rows?: { k: SceneItemKind; side: number; offset: number; from: number; to: number; every: number; facing?: "road" | "away" | "along"; toFacade?: boolean }[];
}

const WHITE = "#f1ede3";
const BRICK = "#b4583a";
const TILES = "#b9583a";

export const SCENES: Scene[] = [
  {
    id: "via-salvatore-danna",
    road: "Via Salvatore D'Anna",
    source: "4 foto Street View (2024) fornite dall'autore: ca1–ca4",
    // La via (166 m) parte da Via C. A. Dalla Chiesa, sale verso NO per 88 m, piega a NE e finisce
    // in uno sterrato. Il lato +1 (NE, poi SE) è quello del complesso bianco: marciapiede in cemento
    // e pali della luce. Sul lato -1 ci sono lotti incolti, case non finite e muretti, e le auto in sosta.
    look: {
      sidewalks: [1],
      concrete: true,
      sidewalkWidth: 1.5,
      poles: [{ side: 1, every: 32, from: 16 }],
      parking: { side: -1, from: 12, to: 78 },
    },
    trackAfterEnd: 16,
    buildings: [
      {
        // il complesso residenziale bianco a gradoni (8 sagome OSM contigue): piano terra più 3 piani di logge
        at: [[-297.1, 137.8], [-290.7, 132.9], [-287.2, 124.7], [-277.4, 154.4], [-284.9, 147.1], [-255.7, 176.3], [-262.6, 169.8], [-269.1, 164.2]],
        style: "loggia", height: 12.8, color: WHITE, roof: "#e2ddd2", front: [-0.6927, 0.7213],
      },
      // lato -1 all'inizio: scheletro in cemento a tre piani (ca1, in primo piano a sinistra)
      { at: [[-274.2, 195.1]], style: "scheletro", height: 9.6, color: "#d9cdb4" },
      { at: [[-283.6, 192.9]], height: 2.6, color: "#b9b3a6", roof: "#a9a397" }, // casotto in cemento
      { at: [[-290.6, 182.6]], style: "rustico", height: 6.6, color: BRICK, roof: "#c9c2b4" },
      // in fondo alla via: le due file di case a schiera ancora in mattoni (ca1, ca2), e quella dietro il cartello (ca3)
      {
        at: [[-321.3, 169.3], [-326.2, 164.5], [-331.1, 159.6], [-336.2, 132.4], [-341.8, 138.1], [-348.6, 145.2], [-320.9, 151.0], [-313.2, 155.7]],
        style: "rustico", height: 6.6, color: BRICK, roof: "#cfc8ba",
      },
      // villa arancione con tetto in cotto oltre il lotto incolto, alla curva (ca3)
      { at: [[-312.0, 109.9]], style: "villa", height: 6.6, color: "#e19a58", roof: TILES },
      // palazzina color crema a tre piani con tetto a padiglione (ca4, a sinistra)
      { at: [[-290.2, 78.5]], style: "villa", height: 9.8, color: "#eee4cf", roof: TILES },
    ],
    fences: [
      // lato del complesso: muretto bianco e ringhiera rossa a filo del marciapiede, con un cancello rosso (ca4)
      { kind: "muro-ringhiera-rossa", side: 1, offset: 4.45, from: 7, to: 136 },
      { kind: "cancello-rosso", side: 1, offset: 4.45, from: 136, to: 140 },
      { kind: "muro-ringhiera-rossa", side: 1, offset: 4.45, from: 140, to: 152 },
      { kind: "muretto-cemento", side: 1, offset: 4.45, from: 152, to: 166 },
      // lato -1, lungo tratto verso NO: muro in pietra con cancellata davanti allo scheletro, poi muretti di cemento sull'incolto (ca1, ca2)
      { kind: "pietra-cancellata", side: -1, offset: 3.4, from: 5, to: 22 },
      { kind: "muro-pietra", side: -1, offset: 3.4, from: 24, to: 40 },
      { kind: "muretto-cemento", side: -1, offset: 3.4, from: 40, to: 84 },
      // curva: muro vecchio a blocchi e cancello di lamiera davanti alla villa (ca3)
      { kind: "muro-pietra", side: -1, offset: 3.3, from: 93, to: 104 },
      { kind: "lamiera", side: -1, offset: 3.3, from: 104, to: 108 },
      { kind: "muro-pietra", side: -1, offset: 3.3, from: 108, to: 124 },
      // ultimo tratto verso NE: muro rivestito in pietra con cancellata nera (ca4, a sinistra)
      { kind: "pietra-cancellata", side: -1, offset: 3.3, from: 127, to: 164 },
      // fine dell'asfalto: pali di un cancello aperto ai due lati dello sterrato (ca4)
      { kind: "paletti", side: 1, offset: 2.4, from: 168, to: 168.4 },
      { kind: "paletti", side: -1, offset: 2.4, from: 168, to: 168.4 },
    ],
    areas: [
      // lotto incolto a SO del lungo tratto (ca2): sterpaglia, ulivi e cespugli
      { kind: "scrub", side: -1, offset: 3.6, from: 22, to: 86, depth: 16 },
      // lotto davanti alla villa, alla curva (ca3)
      { kind: "scrub", side: -1, offset: 3.5, from: 90, to: 124, depth: 5 },
      // campo in fondo, dove finisce l'asfalto (ca4)
      { kind: "scrub", side: 1, offset: -14, from: 166, to: 196, depth: 28 },
    ],
    plants: [
      // giardini del complesso, tra la ringhiera e le case
      { kind: "bush", side: 1, offset: 5.8, at: 14 },
      { kind: "bush", side: 1, offset: 6.0, at: 27 },
      { kind: "bush", side: 1, offset: 5.7, at: 41 },
      { kind: "tree", side: 1, offset: 6.2, at: 58 },
      { kind: "bush", side: 1, offset: 5.9, at: 70 },
      { kind: "bush", side: 1, offset: 5.8, at: 79 },
      { kind: "palm", side: 1, offset: 6.6, at: 96 },
      { kind: "bush", side: 1, offset: 6.0, at: 112 },
      { kind: "tree", side: 1, offset: 6.5, at: 146 },
      // albero spoglio nel giardino a sinistra (ca1) e ulivi nell'incolto (ca2)
      { kind: "tree", side: -1, offset: 6.5, at: 30 },
      { kind: "tree", side: -1, offset: 12, at: 66 },
      { kind: "tree", side: -1, offset: 9, at: 80 },
      // palma nel giardino della palazzina crema (ca4)
      { kind: "palm", side: -1, offset: 8.5, at: 150 },
    ],
  },
  {
    id: "piazza-duomo",
    source: "3 foto (Google Maps / Street View, 2023) fornite dall'autore: la piazza verso la chiesa, di giorno e di notte, e la vista dalla chiesa verso il mare",
    // La piazza è un rettangolo lungo ~95 m e largo ~28 m che scende verso NNO. A SSE la chiude la facciata
    // della Chiesa Madre (lato NO della sua sagoma OSM, 26 m), con due campanili. Ai lati ci sono palazzi
    // color sabbia di 3 piani con bar al piano terra e i dehors: ombrelloni quadrati beige, fioriere nere,
    // palme. In mezzo resta un passaggio libero lastricato.
    buildings: [
      { at: [[25.3, 67.3]], style: "chiesa", height: 15, color: "#d9b783", roof: TILES, front: [-0.423, -0.906] },
    ],
    plaza: {
      area: "Piazza Duomo",
      // il viale pedonale al centro della piazza e il tratto di strada davanti alla chiesa (in foto è lastricato)
      stoneRoads: [737640973, 737640966, 570064617, 736910446],
      frontage: { within: 4, height: 10.4, colors: ["#e9d8b2", "#e4cfa3", "#eedfbf", "#dfc79c", "#e8d3a8"], shutters: 1, except: [[25.3, 67.3]] },
      dehors: { minEdge: 30, depth: 7.5, every: 4.6 },
    },
  },
  {
    id: "lungomare-impastato",
    source: "5 foto Street View (2023–2026) fornite dall'autore, tutte verso est (il paese), mare a sinistra",
    // Way OSM 233637538 (1578 m): parte a est vicino al porto e va verso ovest lungo la costa.
    // Il lato +1 è sempre il mare. Progressive in metri dall'estremo est. Le foto: Palazzo d'Aumale
    // (~100–170 m), il prato del Piazzale del Mediterraneo (~200–330 m), lo spiazzo col cartellone (~450 m),
    // il muretto rivestito e i campi recintati (oltre i 550 m). Le distanze dei tratti senza foto sono stimate.
    // Da 960 m a 1578 m: 8 panorami Street View (2023–2025) ogni 80 m. La passeggiata finisce a ~1000 m; poi costa
    // aperta con campi recintati verso il mare e la scarpata con le agavi a monte (linea blu fino a ~1100 m), villette
    // con muri bianchi e palme a ~1100–1170 m, poi il guardrail sulla scogliera fino alla fine. A monte: campi, un muro
    // in cemento con la rete verde (~1330–1420 m), un muro in pietra (~1420–1480 m) e le ville coi pini in fondo.
    roadId: 233637538,
    look: {
      width: 7.5,
      sidewalkRanges: [
        { side: 1, from: 0, to: 1000, width: 2.6, style: "rosa" },
        { side: -1, from: 0, to: 400, width: 2.2, style: "cemento" },
      ],
      markings: { yellow: 1, blue: { side: -1, from: 20, to: 1100 } },
      poles: [
        { side: -1, every: 26, from: 95, to: 390, kind: "pastorale" },
        { side: -1, every: 34, from: 420, to: 1578, kind: "pole" },
      ],
      parking: { side: -1, from: 25, to: 330 },
    },
    buildings: [
      // Palazzo d'Aumale (museo): rosa antico, basamento in pietra, merlatura in cima (foto 5)
      { at: [[-337.1, -174.1]], style: "palazzo", height: 10.6, level: 9, color: "#e2c4b6", roof: "#d9cfc0" },
    ],
    frontage: [
      // oltre il piazzale: case basse bianche, poche e lontane dalla strada (foto 1–3)
      { side: -1, from: 400, to: 1420, within: 70, colors: ["#f4f2ec", "#efece4", "#f6f3ea", "#ebe6da"], height: [3.6, 7.0], shutters: 3 },
      // in fondo: villette a uno o due piani nei giardini, alcune col tetto in tegole (foto 1520 m)
      { side: -1, from: 1420, to: 1578, within: 40, colors: ["#f4f2ec", "#efd9a6", "#efe9de", "#e8cfb0"], height: [3.4, 6.6], shutters: 1, villas: 0.6 },
      { side: 1, from: 1080, to: 1578, within: 40, colors: ["#f4f2ec", "#efe9de", "#ebe6da"], height: [3.4, 6.6], shutters: 3, villas: 0.4 },
    ],
    fences: [
      // ringhiera bianca a tubi sul bordo esterno della passeggiata
      { kind: "ringhiera-tubolare", side: 1, offset: 6.25, from: 2, to: 1000 },
      // lato monte: muretto rivestito con copertina in cotto (foto 2), poi campi con paletti e fili (foto 1)
      { kind: "muro-rivestito", side: -1, offset: 6.0, from: 540, to: 610 },
      { kind: "rete-paletti", side: -1, offset: 6.5, from: 640, to: 1100 },
      // lato mare oltre la passeggiata: campi con paletti, villette coi muri bianchi, poi il guardrail sulla scogliera
      { kind: "rete-paletti", side: 1, offset: 6.0, from: 1004, to: 1095 },
      { kind: "muro-cancellata", side: 1, offset: 5.2, from: 1095, to: 1175, lots: true },
      { kind: "rete-paletti", side: 1, offset: 6.0, from: 1175, to: 1235 },
      { kind: "guardrail", side: 1, offset: 4.4, from: 1235, to: 1578 },
      // lato monte: muretto di cemento davanti al campo (foto 1120 m), muro con la rete verde, muro in pietra, ville
      { kind: "muretto-cemento", side: -1, offset: 4.6, from: 1105, to: 1150 },
      { kind: "muretto-cemento", side: -1, offset: 4.6, from: 1330, to: 1420 },
      { kind: "muro-pietra", side: -1, offset: 4.6, from: 1420, to: 1480 },
      { kind: "muro-cancellata", side: -1, offset: 4.6, from: 1480, to: 1578, lots: true },
    ],
    areas: [
      // scarpata verso gli scogli: erba secca e agavi
      { kind: "scrub", side: 1, offset: 6.4, from: 0, to: 1000, depth: 7 },
      { kind: "scrub", side: 1, offset: 4.6, from: 1000, to: 1578, depth: 12 },
      // prato del Piazzale del Mediterraneo (foto 4)
      { kind: "grass", side: -1, offset: 6.2, from: 195, to: 335, depth: 16 },
      // spiazzo incolto con il cartellone (foto 3) e campi oltre la recinzione (foto 1)
      { kind: "scrub", side: -1, offset: 4.5, from: 405, to: 530, depth: 40 },
      { kind: "scrub", side: -1, offset: 7, from: 640, to: 1100, depth: 25 },
      { kind: "scrub", side: -1, offset: 5, from: 1150, to: 1330, depth: 40 },
    ],
    plants: [
      { kind: "bush", side: 1, offset: 8.5, at: 60 }, { kind: "bush", side: 1, offset: 9, at: 210 },
      { kind: "bush", side: 1, offset: 8.2, at: 380 }, { kind: "bush", side: 1, offset: 8.8, at: 520 },
      { kind: "bush", side: 1, offset: 8.4, at: 700 }, { kind: "bush", side: 1, offset: 8.6, at: 860 },
      { kind: "palm", side: -1, offset: 9, at: 230 }, { kind: "palm", side: -1, offset: 12, at: 300 },
      // palme davanti alle villette sul mare (~1120 m) e a monte (~1060 m)
      { kind: "palm", side: 1, offset: 8, at: 1110 }, { kind: "palm", side: 1, offset: 9, at: 1150 },
      { kind: "palm", side: 1, offset: 8, at: 1205 }, { kind: "palm", side: -1, offset: 10, at: 1060 },
      // cespugli e alberi oltre il guardrail
      { kind: "bush", side: 1, offset: 7, at: 1270 }, { kind: "bush", side: 1, offset: 7.5, at: 1360 },
      { kind: "tree", side: 1, offset: 8, at: 1450 }, { kind: "tree", side: 1, offset: 8, at: 1500 },
      { kind: "tree", side: 1, offset: 9, at: 1550 },
    ],
    plantRows: [
      // giardini delle ville in fondo, a monte: pini, oleandri, ulivi
      { side: -1, offset: [7, 12], from: 1425, to: 1575, every: 8, kinds: ["pine", "bush", "tree", "bush", "pine", "palm"] },
    ],
    rows: [
      // panchine rivolte al mare lungo la passeggiata
      { k: "bench", side: 1, offset: 5.4, from: 40, to: 1000, every: 45, facing: "away" },
      // pennoni con le bandiere davanti a Palazzo d'Aumale (foto 5)
      { k: "flag_si", side: 1, offset: 5.9, from: 90, to: 90, every: 0, facing: "along" },
      { k: "flag_de", side: 1, offset: 5.9, from: 104, to: 104, every: 0, facing: "along" },
      { k: "flag_eu", side: 1, offset: 5.9, from: 118, to: 118, every: 0, facing: "along" },
      { k: "flag_it", side: 1, offset: 5.9, from: 132, to: 132, every: 0, facing: "along" },
      { k: "flag_de", side: 1, offset: 5.9, from: 146, to: 146, every: 0, facing: "along" },
      { k: "flag_eu", side: 1, offset: 5.9, from: 160, to: 160, every: 0, facing: "along" },
      // prato del piazzale con le siepi (foto 4)
      { k: "hedge", side: -1, offset: 6.6, from: 200, to: 330, every: 2.6, facing: "along" },
      // cartellone nello spiazzo (foto 3)
      { k: "billboard", side: -1, offset: 9, from: 455, to: 455, every: 0, facing: "along" },
    ],
  },
  {
    id: "lungomare-impastato-sud",
    source: "Google Street View (2023–2025): 4 panorami ogni 80 m nell'ultimo tratto del lungomare",
    // Way OSM 1340238782 (303 m) verso SSE, dopo i raccordi dove finisce la way principale. Lato +1 = mare (OSO),
    // lato -1 = monte. Viale di ville senza mezzeria: a monte muri rivestiti in pietra, muri bianchi con cancellate
    // e grigliati, siepi, pini e villette col tetto in tegole; verso il mare ville coi muri bianchi, poi un tratto
    // di guardrail con lo steccato di legno e un muretto in cemento. Pali della luce e della corrente a monte.
    roadId: 1340238782,
    look: {
      width: 6.5,
      noCenterLine: true,
      sidewalkRanges: [{ side: -1, from: 0, to: 303, width: 1.2, style: "cemento" }],
      poles: [{ side: -1, every: 34, from: 10, to: 303, kind: "pole" }],
      parking: { side: 0, from: 10, to: 295, density: 0.15, inset: 0.7 },
      shops: false,
    },
    buildings: [],
    frontage: [
      { side: -1, from: 0, to: 303, within: 35, colors: ["#efd9a6", "#f4f2ec", "#efe9de", "#e8cfb0", "#e3b9a0"], height: [3.4, 6.6], shutters: 1, villas: 0.65 },
      { side: 1, from: 0, to: 303, within: 35, colors: ["#f4f2ec", "#efe9de", "#ebe6da"], height: [3.4, 6.6], shutters: 3, villas: 0.5 },
    ],
    fences: [
      { kind: "pietra-cancellata", side: -1, offset: 4.6, from: 0, to: 45 },
      { kind: "muro-cancellata", side: -1, offset: 4.6, from: 45, to: 230, lots: true },
      { kind: "pietra-cancellata", side: -1, offset: 4.6, from: 230, to: 303 },
      { kind: "muro-cancellata", side: 1, offset: 3.8, from: 0, to: 135, lots: true },
      { kind: "guardrail", side: 1, offset: 3.8, from: 140, to: 230 },
      { kind: "rete-paletti", side: 1, offset: 5.0, from: 140, to: 230 },
      { kind: "muretto-cemento", side: 1, offset: 3.8, from: 235, to: 303 },
    ],
    plantRows: [
      { side: -1, offset: [7, 12], from: 4, to: 300, every: 8, kinds: ["pine", "bush", "tree", "bush", "palm", "bush", "pine"] },
      { side: 1, offset: [6, 11], from: 6, to: 300, every: 8, kinds: ["tree", "bush", "pine", "bush", "tree", "bush"] },
    ],
  },
  {
    id: "corso-vittorio-emanuele",
    source: "Google Street View (2023–2025): 16 panorami ogni 60 m lungo la via, viste sui due lati",
    // Way OSM 50782433 (958 m, senso unico verso nord-ovest): progressive da sud (via Madonna del Ponte)
    // a nord (Palazzo d'Aumale). Lato +1 = est, lato -1 = ovest. La via è uguale per tutta la lunghezza:
    // - carreggiata di ~7,8 m senza mezzeria, auto parcheggiate sui due lati, strisce blu sul lato ovest;
    // - marciapiedi di ~1,8 m in mattonelle di cotto con cordolo chiaro (disegnati 2,6 m: arrivano alle facciate);
    // - ficus potati a palla in aiuole quadrate sui due marciapiedi, ogni ~13 m;
    // - lampioni in ghisa a due lanterne, ogni ~30 m sui due lati, sfalsati;
    // - case a schiera di 2–3 piani, intonaci pastello, zoccolo in pietra, persiane marroni, balconi in ferro.
    roadId: 50782433,
    look: {
      width: 7.8,
      noCenterLine: true,
      sidewalkRanges: [
        { side: 1, from: 0, to: 960, width: 2.6, style: "cotto" },
        { side: -1, from: 0, to: 960, width: 2.6, style: "cotto" },
      ],
      markings: { blue: { side: -1, from: 0, to: 960 } },
      poles: [],
      parking: { side: 0, from: 8, to: 950, density: 0.8, inset: 1.0 },
    },
    buildings: [],
    frontage: [
      { side: 1, from: 0, to: 960, within: 9, colors: ["#ead9b8", "#e8d097", "#e5b996", "#dcae9e", "#efe9de", "#d8b06c", "#dfa086", "#d9c6a3"], height: [6.4, 9.8], shutters: 1, plinth: true },
      { side: -1, from: 0, to: 960, within: 9, colors: ["#ead9b8", "#e8d097", "#e5b996", "#dcae9e", "#efe9de", "#d8b06c", "#dfa086", "#d9c6a3"], height: [6.4, 9.8], shutters: 1, plinth: true },
    ],
    rows: [
      { k: "ficus", side: 1, offset: 4.45, from: 8, to: 950, every: 13, facing: "along" },
      { k: "ficus", side: -1, offset: 4.45, from: 14, to: 950, every: 13, facing: "along" },
      { k: "lanterna", side: -1, offset: 4.3, from: 20.5, to: 950, every: 26, facing: "along" },
      { k: "lanterna", side: 1, offset: 4.3, from: 27.5, to: 950, every: 26, facing: "along" },
    ],
  },
  ...viaRoma(),
  ...viaOrlando(),
  ...viaFaniEvola(),
  {
    id: "viale-dalla-chiesa",
    source: "Google Street View (2023–2025): 12 panorami ogni 60–120 m, viste in avanti e sui due lati",
    // Way OSM 628145167 (990 m, doppio senso): progressive da ovest (verso la Praiola) a est (dove continua in Via
    // Roma). Lato +1 = sud-est, lato -1 = nord-ovest. Fino a ~800 m è un viale di ville: muri di cinta intonacati
    // con cancellate e cancelli in ferro, siepi, palme, oleandri e pini nei giardini, case di 1–2 piani spesso col
    // tetto in tegole. Linea gialla continua sul bordo sud-est, marciapiede largo da quel lato (in cemento, poi in
    // mattoncini rosati vicino al vivaio), stretto dall'altro; pali della luce alti a sud-est. Negli ultimi ~200 m
    // palazzine di 3–4 piani bianche, azzurre e crema, auto in sosta sui due lati e strisce blu a nord-ovest.
    roadId: 628145167,
    look: {
      width: 8,
      noCenterLine: true,
      sidewalkRanges: [
        { side: 1, from: 0, to: 420, width: 2.0, style: "cemento" },
        { side: 1, from: 420, to: 800, width: 2.0, style: "rosa" },
        { side: 1, from: 800, to: 1000, width: 2.0, style: "cemento" },
        { side: -1, from: 0, to: 1000, width: 1.4, style: "cemento" },
      ],
      markings: { yellow: 1, blue: { side: -1, from: 800, to: 1000 } },
      poles: [{ side: 1, every: 34, from: 10, to: 990, kind: "pole" }],
      parking: { side: 0, from: 20, to: 985, density: 0.45, inset: 0.7 },
    },
    buildings: [],
    frontage: [
      { side: -1, from: 0, to: 800, within: 35, colors: ["#efe9de", "#e8c3ad", "#ecdcb8", "#f4f1ea", "#e3b39b", "#dcc6a0"], height: [3.4, 6.6], shutters: 1, villas: 0.55 },
      { side: 1, from: 0, to: 800, within: 35, colors: ["#efe9de", "#e8c3ad", "#ecdcb8", "#f4f1ea", "#e3b39b", "#dcc6a0"], height: [3.4, 6.6], shutters: 1, villas: 0.55 },
      { side: -1, from: 800, to: 1000, within: 12, colors: ["#f2efe8", "#b9cde6", "#ecdcb8", "#f4f1ea", "#e9d6b9"], height: [9.6, 13.2], shutters: 3 },
      { side: 1, from: 800, to: 1000, within: 12, colors: ["#f2efe8", "#b9cde6", "#ecdcb8", "#f4f1ea", "#e9d6b9"], height: [9.6, 13.2], shutters: 3 },
    ],
    fences: [
      { kind: "muro-cancellata", side: 1, offset: 6.3, from: 0, to: 790, lots: true },
      { kind: "muro-cancellata", side: -1, offset: 5.7, from: 0, to: 790, lots: true },
    ],
    plantRows: [
      { side: -1, offset: [8, 13], from: 5, to: 790, every: 7, kinds: ["palm", "bush", "tree", "bush", "pine", "palm", "bush"] },
      { side: 1, offset: [9, 14], from: 9, to: 790, every: 7, kinds: ["bush", "palm", "bush", "tree", "palm", "bush", "pine"] },
    ],
  },
];

/**
 * Via Roma, da Google Street View (2023–2025): 6 panorami ogni ~23 m, viste sui due lati e verso la Chiesa Madre.
 * Due way OSM a senso unico da Piazza Duomo verso ovest: 737640909 (96 m, fino all'incrocio dopo il Corso) e
 * 737640965 (56 m). Lato +1 = nord, lato -1 = sud. La via è stretta e senza alberi:
 * - carreggiata di ~6 m, stalli bianchi e auto in sosta sul lato sud;
 * - marciapiedi stretti in cotto, lanterne su mensola attaccate alle facciate;
 * - case di 2–3 piani con balconi in ferro, persiane marroni e zoccolo; tra la piazza e il Corso, sul lato sud,
 *   il vecchio edificio in pietra senza intonaco, con poche finestre piccole e grate.
 */
function viaRoma(): Scene[] {
  const colors = ["#ecdcb8", "#e3b25f", "#e7b9a2", "#f1ede4", "#efd99a", "#dcc6a0", "#d9673f", "#e9cfa9"];
  const look = (fromN: number, fromS: number, to: number, parkFrom: number): RoadLook => ({
    width: 6,
    noCenterLine: true,
    sidewalkRanges: [
      { side: 1, from: fromN, to, width: 2.6, style: "cotto" },
      { side: -1, from: fromS, to, width: 2.6, style: "cotto" },
    ],
    markings: { blue: { side: -1, from: parkFrom, to, white: true } },
    poles: [],
    parking: { side: -1, from: parkFrom, to, density: 0.75, inset: 1.0, clear: 5 },
    shops: false,
  });
  const rest = (to: number) => ({
    frontage: [
      { side: 1, from: 0, to, within: 9, colors, height: [6.4, 9.8] as [number, number], shutters: 1, plinth: true },
      { side: -1, from: 0, to, within: 9, colors, height: [6.4, 9.8] as [number, number], shutters: 1, plinth: true },
    ],
    rows: [
      { k: "lanterna_muro" as const, side: 1, offset: 9, from: 4, to, every: 11, facing: "road" as const, toFacade: true },
      { k: "lanterna_muro" as const, side: -1, offset: 9, from: 9, to, every: 11, facing: "road" as const, toFacade: true },
    ],
  });
  return [
    {
      id: "via-roma-est",
      source: "Google Street View (2023–2025), 4 panorami tra Piazza Duomo e il Corso",
      roadId: 737640909,
      // all'inizio, a nord, la casa è sull'asse OSM (niente marciapiede); a sud c'è la piazza
      look: look(30, 25, 96, 25),
      buildings: [
        { at: [[-14.0, 71.6], [-38.0, 83.0]], style: "antico", height: 9.2, color: "#c9b48c" },
      ],
      ...rest(96),
    },
    {
      id: "via-roma-ovest",
      source: "Google Street View (2023–2025), 2 panorami oltre il Corso",
      roadId: 737640965,
      look: look(0, 0, 56, 0),
      buildings: [],
      ...rest(56),
    },
  ];
}

/**
 * Via Vittorio Emanuele Orlando, da Google Street View (2023–2025): 12 panorami ogni 80 m, viste in avanti.
 * Due way OSM a senso unico verso SSE, parallele al Corso: 233666282 (284 m, dalla curva a nord) e 233695472
 * (673 m, fino a via Paternostro e oltre). Lato +1 = ovest-sud-ovest, lato -1 = est-nord-est. Niente alberi:
 * - carreggiata di ~7 m senza mezzeria, auto in sosta; strisce blu a est nel primo tratto, poi a ovest fino a ~650 m;
 * - marciapiedi stretti in cemento grigio con cordolo chiaro sui due lati;
 * - pali della luce alti sul lato est, ogni ~32 m;
 * - palazzine di 2–4 piani: intonaci bianchi, crema, gialli, rosa e salmone, balconi in ferro, zoccoli in pietra,
 *   persiane marroni a nord, più tapparelle e saracinesche dei garage verso sud; quasi niente negozi.
 */
function viaOrlando(): Scene[] {
  const colors = ["#f1ede4", "#ecdcb8", "#e9cf94", "#e7b9a2", "#dd9a7a", "#efe2c6", "#e8c3a0", "#f4f1ea"];
  const look = (to: number, blue: { side: number; from: number; to: number }, parking: RoadLook["parking"]): RoadLook => ({
    width: 7,
    shops: false,
    noCenterLine: true,
    sidewalkRanges: [
      { side: 1, from: 0, to, width: 2.2, style: "cemento" },
      { side: -1, from: 0, to, width: 2.2, style: "cemento" },
    ],
    markings: { blue },
    poles: [{ side: -1, every: 32, from: 12, to, kind: "pole" }],
    parking,
  });
  const front = (from: number, to: number, shutters: number, height: [number, number]) => [
    { side: 1, from, to, within: 9, colors, height, shutters, plinth: true },
    { side: -1, from, to, within: 9, colors, height, shutters, plinth: true },
  ];
  return [
    {
      id: "via-orlando-nord",
      source: "Google Street View (2023–2025), 4 panorami tra la curva a nord e l'incrocio con via Pitrè",
      roadId: 233666282,
      look: look(284, { side: -1, from: 6, to: 284 }, { side: 0, from: 6, to: 280, density: 0.7, inset: 0.9 }),
      buildings: [],
      frontage: front(0, 284, 1, [7.0, 11.0]),
    },
    {
      id: "via-orlando-sud",
      source: "Google Street View (2023–2025), 8 panorami fino a via Paternostro e oltre",
      roadId: 233695472,
      look: look(673, { side: 1, from: 0, to: 370 }, { side: 1, from: 4, to: 668, density: 0.65, inset: 0.9 }),
      buildings: [],
      frontage: [...front(0, 370, 1, [7.0, 12.0]), ...front(370, 673, 3, [7.0, 12.4])],
    },
  ];
}

/**
 * Via Vittime di Via Fani e Via Monsignor F. P. Evola, da Google Street View (2011–2025): 11 panorami.
 * - Via Fani (way 362260819, 168 m, senso unico verso SE): lato +1 = SO, lato -1 = NE. Marciapiedi in mattonelle
 *   rosse, auto in sosta e pali alti a SO. A NE il muretto bianco con la cancellata colorata della scuola, un
 *   cantiere e palazzine di 3–4 piani; a SO ville coi muri e le cancellate, palme e pini.
 * - Via Evola (way 50782431, 356 m, da est verso OSO, incrocia il Corso e Via Orlando): lato +1 = NNO, lato -1 =
 *   SSE. Come Via Roma: case di 2–3 piani gialle, crema e bianche con balconi in ferro e zoccolo, marciapiedi in
 *   cotto, lanterne a muro, qualche palo alto, auto in sosta sui due lati; in fondo un vecchio edificio in pietra.
 * - Via Mons. F. P. Evola (way 362260818, 128 m, da ovest verso l'incrocio con Via Fani): lato +1 = SSE, lato -1 =
 *   NNO. Stradina quasi di campagna senza marciapiedi: muri in pietra, un campo con la serra, villette bianche e rosa.
 */
function viaFaniEvola(): Scene[] {
  const centro = ["#efd99a", "#ecdcb8", "#f1ede4", "#e9cf94", "#e7b9a2", "#f4f1ea", "#e3b25f", "#e8c3a0"];
  return [
    {
      id: "via-vittime-via-fani",
      source: "Google Street View (2023–2025), 3 panorami ogni ~65 m",
      roadId: 362260819,
      look: {
        width: 6,
        noCenterLine: true,
        shops: false,
        sidewalkRanges: [
          { side: 1, from: 0, to: 168, width: 1.6, style: "cotto" },
          { side: -1, from: 0, to: 168, width: 1.6, style: "cotto" },
        ],
        poles: [{ side: 1, every: 30, from: 15, to: 160, kind: "pole" }],
        parking: { side: 1, from: 6, to: 150, density: 0.6, inset: 0.8 },
      },
      buildings: [],
      frontage: [
        { side: 1, from: 0, to: 168, within: 25, colors: ["#f1ede4", "#efd9a6", "#e8c3a0", "#f4f1ea"], height: [6.4, 10.4], shutters: 1, villas: 0.4 },
        { side: -1, from: 0, to: 168, within: 15, colors: ["#efe2c6", "#e8c3a0", "#f4f1ea", "#ecdcb8"], height: [9.6, 13.2], shutters: 3 },
      ],
      fences: [
        // a NE il muretto della scuola con la cancellata; a SO i muri delle ville
        { kind: "muro-cancellata", side: -1, offset: 4.7, from: 2, to: 55 },
        { kind: "muro-cancellata", side: 1, offset: 4.7, from: 2, to: 62, lots: true },
        { kind: "muro-cancellata", side: 1, offset: 4.7, from: 85, to: 135, lots: true },
      ],
      plants: [
        { kind: "palm", side: 1, offset: 7, at: 10 }, { kind: "bush", side: 1, offset: 6.5, at: 35 },
        { kind: "pine", side: 1, offset: 9, at: 60 }, { kind: "tree", side: 1, offset: 7, at: 110 },
        { kind: "tree", side: -1, offset: 7, at: 30 },
      ],
    },
    {
      id: "via-evola",
      source: "Google Street View (2023–2025), 5 panorami ogni 80 m",
      roadId: 50782431,
      look: {
        width: 6.5,
        noCenterLine: true,
        shops: false,
        sidewalkRanges: [
          { side: 1, from: 0, to: 356, width: 2.4, style: "cotto" },
          { side: -1, from: 0, to: 356, width: 2.4, style: "cotto" },
        ],
        poles: [{ side: 1, every: 45, from: 30, to: 356, kind: "pole" }],
        parking: { side: 0, from: 8, to: 350, density: 0.45, inset: 0.9, clear: 6 },
      },
      buildings: [],
      frontage: [
        { side: 1, from: 0, to: 356, within: 9, colors: centro, height: [6.4, 9.8], shutters: 1, plinth: true },
        { side: -1, from: 0, to: 356, within: 9, colors: centro, height: [6.4, 9.8], shutters: 1, plinth: true },
      ],
      rows: [
        { k: "lanterna_muro", side: -1, offset: 9, from: 12, to: 356, every: 22, facing: "road", toFacade: true },
        { k: "lanterna_muro", side: 1, offset: 9, from: 40, to: 356, every: 44, facing: "road", toFacade: true },
      ],
    },
    {
      id: "via-evola-ovest",
      source: "Google Street View (2011), 3 panorami ogni ~40 m",
      roadId: 362260818,
      look: {
        width: 5,
        noCenterLine: true,
        shops: false,
        sidewalks: [],
        poles: [{ side: -1, every: 40, from: 20, to: 128, kind: "pole" }],
        parking: { side: 1, from: 60, to: 120, density: 0.25, inset: 0.6 },
      },
      buildings: [],
      frontage: [
        { side: 1, from: 0, to: 128, within: 25, colors: ["#e9c3d0", "#f4f2ec", "#efe9de"], height: [3.4, 9.6], shutters: 3 },
        { side: -1, from: 0, to: 128, within: 25, colors: ["#f4f2ec", "#efe9de", "#ecdcb8"], height: [3.4, 9.6], shutters: 3 },
      ],
      fences: [
        // campo con la serra dietro i pilastri in tufo e la rete; muretto basso davanti alla villa rosa
        { kind: "muro-pietra", side: -1, offset: 3.0, from: 0, to: 35 },
        { kind: "muretto-cemento", side: 1, offset: 3.0, from: 0, to: 40 },
        // il vecchio muro a blocchi lungo il giardino incolto
        { kind: "muro-pietra", side: 1, offset: 3.0, from: 45, to: 110 },
        { kind: "muretto-cemento", side: -1, offset: 3.0, from: 70, to: 110 },
      ],
      areas: [
        { kind: "scrub", side: -1, offset: 3.4, from: 0, to: 35, depth: 15 },
        { kind: "scrub", side: 1, offset: 3.6, from: 45, to: 108, depth: 10 },
      ],
      plants: [
        { kind: "palm", side: 1, offset: 8, at: 25 }, { kind: "tree", side: 1, offset: 6, at: 70 },
        { kind: "bush", side: 1, offset: 5, at: 90 }, { kind: "tree", side: -1, offset: 6, at: 55 },
        { kind: "tree", side: -1, offset: 6.5, at: 78 },
      ],
    },
  ];
}
