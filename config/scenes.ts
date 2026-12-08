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
import type { BuildingStyle, FenceKind, RoadLook, Tree, Vec2 } from "../src/world/types.ts";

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
}

/** Striscia lungo una via: lato, distanza dall'asse (m), tratto [from, to] in metri dall'inizio. */
export interface Band { side: number; offset: number; from: number; to: number }

export interface SceneFence extends Band { kind: FenceKind }
export interface SceneArea extends Band { kind: "scrub"; depth: number }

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
  /** Nome della via OSM (deve esistere una sola way guidabile con questo nome). */
  road?: string;
  look?: RoadLook;
  /** Prolungamento sterrato oltre la fine dell'asfalto (m). */
  trackAfterEnd?: number;
  buildings: SceneBuilding[];
  /** Recinzioni, lotti e piante: lungo `road`. */
  fences?: SceneFence[];
  areas?: SceneArea[];
  plants?: { kind: Tree["kind"]; side: number; offset: number; at: number }[];
  plaza?: ScenePlaza;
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
      poles: { side: 1, every: 32, from: 16 },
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
];
