export interface BBox { south: number; west: number; north: number; east: number }

export const CITY = {
  name: "Terrasini",
  slug: "terrasini",
  bbox: { south: 38.140, west: 13.065, north: 38.165, east: 13.100 } as BBox,
  origin: { lat: 38.15207, lon: 13.08367 }, // centro di proiezione = centroide OSM di Piazza Duomo (way 737640729)
  spawn: "piazza-duomo", // id di un POI
  chunkSize: 250, // metri
};
