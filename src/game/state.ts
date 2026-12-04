/** Progressi salvati in localStorage (sempre dentro try/catch: modalità privata, quota, ecc.). */
export interface SaveData {
  version: 1;
  discovered: string[];
  bestDelivery: number; // miglior punteggio di una singola consegna
  bestSession: number; // miglior punteggio totale in una partita
  deliveries: number; // consegne completate in totale
}

const KEY = "terrasini-drive:save";

const empty = (): SaveData => ({ version: 1, discovered: [], bestDelivery: 0, bestSession: 0, deliveries: 0 });

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return empty();
    const d = JSON.parse(raw) as Partial<SaveData>;
    if (d.version !== 1) return empty();
    return {
      ...empty(),
      ...d,
      discovered: Array.isArray(d.discovered) ? d.discovered.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return empty();
  }
}

export function writeSave(d: SaveData): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    /* salvataggio non disponibile: si gioca lo stesso */
  }
}
