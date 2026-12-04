import { Terrain } from "./terrain";
import type { ChunkData, ChunkRef, CityData } from "./types";

/** Carica i dati della città. `baseUrl` è la cartella che contiene city.json (es. "data/"). */
export class CityLoader {
  private readonly chunkCache = new Map<string, Promise<ChunkData>>();

  private constructor(readonly baseUrl: string, readonly city: CityData) {}

  static async load(baseUrl: string): Promise<CityLoader> {
    const res = await fetch(new URL("city.json", new URL(baseUrl, location.href)));
    if (!res.ok) throw new Error(`city.json: HTTP ${res.status}`);
    return new CityLoader(baseUrl, (await res.json()) as CityData);
  }

  chunk(ref: ChunkRef): Promise<ChunkData> {
    let p = this.chunkCache.get(ref.key);
    if (!p) {
      p = fetch(new URL(ref.file, new URL(this.baseUrl, location.href))).then((r) => {
        if (!r.ok) throw new Error(`${ref.file}: HTTP ${r.status}`);
        return r.json() as Promise<ChunkData>;
      });
      p.catch(() => this.chunkCache.delete(ref.key));
      this.chunkCache.set(ref.key, p);
    }
    return p;
  }

  /** Rilievo (se i dati non lo hanno: città piatta). */
  async terrain(): Promise<Terrain> {
    const ref = this.city.meta.terrain;
    if (!ref) return Terrain.flat(this.city.meta.bounds);
    const r = await fetch(new URL(ref.file, new URL(this.baseUrl, location.href)));
    if (!r.ok) throw new Error(`${ref.file}: HTTP ${r.status}`);
    return Terrain.fromBuffer(ref, await r.arrayBuffer());
  }

  allChunks(): Promise<ChunkData[]> {
    return Promise.all(this.city.chunks.map((c) => this.chunk(c)));
  }
}
