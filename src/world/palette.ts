import * as THREE from "three";
import type { AreaKind, RoadKind } from "./types";

/** Palette mediterranea. */
export const COLORS = {
  skyTop: "#3b88cb",
  skyMid: "#a3c9df",
  /** Foschia calda all'orizzonte (anche colore della nebbia): luce di pomeriggio. */
  horizon: "#e6d9c4",
  /** Foschia verso il sole, più dorata. */
  horizonSun: "#f0cfa0",
  /** Terra mediterranea un po' olivastra: ben distinta dagli intonaci color sabbia. */
  ground: "#a99d78",
  sea: "#2fb7c0",
  seaDeep: "#1d8fa6",
  sun: "#ffe2b8",
  hemiSky: "#cfe0f0",
  hemiGround: "#b8946a",
  cliff: "#8c6a4c",
  pier: "#bdb5a7",
};

export const ROAD_COLORS: Record<RoadKind, string> = {
  primary: "#5d5c5a",
  secondary: "#626160",
  tertiary: "#686764",
  residential: "#6f6d69",
  unclassified: "#6f6d69",
  living_street: "#9d9284",
  pedestrian: "#c8b896",
  service: "#7a7772",
  track: "#b39a70",
  footway: "#d3c3a2",
  other: "#7a7772",
};

/** Ordine di sovrapposizione: strade più importanti sopra. */
export const ROAD_LAYER: Record<RoadKind, number> = {
  footway: 0, track: 1, service: 2, other: 2, pedestrian: 3, living_street: 3,
  unclassified: 4, residential: 4, tertiary: 5, secondary: 6, primary: 7,
};

export const AREA_COLORS: Partial<Record<AreaKind, string>> = {
  beach: "#ecd8a0",
  park: "#9dbd6a",
  grass: "#b3c57d",
  /** Incolto: erba secca e sterpaglia dei lotti vuoti. */
  scrub: "#a6a067",
  farmland: "#c8bf86",
  cemetery: "#a8b88a",
  harbour: "#cdc6b8",
  square: "#d2c9b6",
  island: "#c9b48c",
  water: COLORS.sea,
  // residential/other: si lascia il colore del terreno
};
export const AREA_LAYER: Partial<Record<AreaKind, number>> = {
  farmland: 0, scrub: 1, grass: 1, cemetery: 1, park: 2, harbour: 2, beach: 3, island: 3, square: 4, water: 4,
};

const cache = new Map<string, THREE.Color>();
/** Colore three.js (in spazio lineare) da hex sRGB, con cache. */
export function color(hex: string): THREE.Color {
  let c = cache.get(hex);
  if (!c) {
    c = new THREE.Color(hex);
    cache.set(hex, c);
  }
  return c;
}
