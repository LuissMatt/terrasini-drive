/**
 * Punti di interesse curati.
 * Le coordinate NON sono scritte qui: la pipeline le ricava dai dati OSM usando `match`
 * (id OSM esatto oppure nome). Se un POI non viene trovato la pipeline lo segnala nel report.
 */
export interface CuratedPoi {
  id: string;
  name: string;
  /** 1–2 frasi. Lasciare "" (TODO) se non nota con certezza. */
  description: string;
  radius: number; // metri, raggio di scoperta
  match: {
    osm?: { type: "node" | "way" | "relation"; id: number };
    name?: string; // confronto esatto, case-insensitive
  };
  /** Perché questo elemento OSM corrisponde al luogo (documentazione). */
  note?: string;
}

export const CURATED_POIS: CuratedPoi[] = [
  {
    id: "piazza-duomo",
    name: "Piazza Duomo",
    description: "", // TODO
    radius: 30,
    match: { osm: { type: "way", id: 737640729 }, name: "Piazza Duomo" },
  },
  {
    id: "chiesa-madre",
    name: "Chiesa Madre (Maria SS. delle Grazie)",
    description: "", // TODO
    radius: 30,
    match: { osm: { type: "way", id: 362260936 } },
    note: "OSM: 'Chiesa Madre e Parrocchia Santa Maria delle Grazie'",
  },
  {
    id: "palazzo-aumale",
    name: "Palazzo d'Aumale (museo)",
    description: "Sede del Museo regionale di Terrasini.",
    radius: 35,
    match: { osm: { type: "relation", id: 3279479 } },
    note: "OSM: 'Museo regionale di Terrasini', website …/museo_dAumale/",
  },
  {
    id: "porto",
    name: "Porto di Terrasini",
    description: "", // TODO
    radius: 50,
    match: { osm: { type: "node", id: 2662975879 } },
    note: "OSM: nodo harbour=yes, leisure=marina 'Terrasini'",
  },
  {
    id: "cala-rossa",
    name: "Cala Rossa",
    description: "", // TODO
    radius: 40,
    match: { osm: { type: "way", id: 1317014963 } },
    note: "OSM: highway=steps 'Scale per Spiaggia Cala Rossa' (nessun elemento chiamato solo 'Cala Rossa')",
  },
  {
    id: "lungomare",
    name: "Lungomare / Belvedere del Terzo Millennio",
    description: "", // TODO
    radius: 35,
    match: { osm: { type: "way", id: 737640834 } },
    note: "OSM: place=square 'Belvedere del Terzo Millennio'",
  },
];
