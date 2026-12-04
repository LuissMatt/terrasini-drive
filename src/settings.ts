/**
 * Preset grafici Basso / Medio / Alto. La scelta si fa nel menu e resta salvata nel browser;
 * `?quality=low|medium|high` la forza (utile per i test). Default: Medio su telefono, Alto su PC.
 * Antialias e risoluzione si decidono alla creazione del contesto WebGL: cambiare preset ricarica la pagina.
 */
export type Quality = "low" | "medium" | "high";

export interface QualityPreset {
  label: string;
  /** Limite al devicePixelRatio del canvas. */
  maxPixelRatio: number;
  antialias: boolean;
  /** Ombre proiettate dal sole (costose: solo su Alto). */
  shadows: boolean;
  /** Raggio del suolo dettagliato attorno al veicolo (m). */
  terrainRadius: number;
  /** Metri per pixel della texture del suolo. */
  groundMetersPerPx: number;
  /** Distanza entro cui si disegnano i dettagli delle facciate (m). */
  facadeDist: number;
  /** Raggio e numero massimo di balconi e arredi in istanze. */
  detailRadius: number;
  detailCap: number;
  /** Fine della foschia (m): oltre non si disegna niente. */
  fogFar: number;
  /** Veicoli del traffico, pedoni visibili e raggio entro cui si vedono i pedoni (m). */
  traffic: number;
  peds: number;
  pedRadius: number;
}

export const PRESETS: Record<Quality, QualityPreset> = {
  low: { label: "Basso", maxPixelRatio: 1.5, antialias: true, shadows: false, terrainRadius: 320, groundMetersPerPx: 2.5, facadeDist: 250, detailRadius: 110, detailCap: 400, fogFar: 950, traffic: 14, peds: 60, pedRadius: 100 },
  medium: { label: "Medio", maxPixelRatio: 2, antialias: true, shadows: false, terrainRadius: 420, groundMetersPerPx: 2, facadeDist: 400, detailRadius: 150, detailCap: 800, fogFar: 1300, traffic: 24, peds: 120, pedRadius: 130 },
  high: { label: "Alto", maxPixelRatio: 2, antialias: true, shadows: true, terrainRadius: 520, groundMetersPerPx: 2, facadeDist: 600, detailRadius: 200, detailCap: 1500, fogFar: 1600, traffic: 36, peds: 220, pedRadius: 170 },
};

export const QUALITY_ORDER: Quality[] = ["low", "medium", "high"];
const KEY = "terrasini-drive:quality";

export function detectMobile(): boolean {
  return matchMedia("(pointer: coarse)").matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
}

const isQuality = (v: unknown): v is Quality => v === "low" || v === "medium" || v === "high";

export function loadQuality(isMobile: boolean): Quality {
  const forced = new URLSearchParams(location.search).get("quality");
  if (isQuality(forced)) return forced;
  try {
    const saved = localStorage.getItem(KEY);
    if (isQuality(saved)) return saved;
  } catch { /* localStorage non disponibile */ }
  return isMobile ? "medium" : "high";
}

export function saveQuality(q: Quality): void {
  try { localStorage.setItem(KEY, q); } catch { /* niente */ }
}
