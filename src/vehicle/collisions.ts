import type { Building, Ring, Vec2 } from "../world/types";

/** Segmento di muro (contorno di un edificio) sul piano XZ. */
export interface Wall {
  ax: number; az: number; bx: number; bz: number;
  chunk: string;
}

export interface Contact {
  /** Normale di uscita (dal muro verso il cerchio). */
  nx: number;
  nz: number;
  depth: number;
}

/**
 * Indice spaziale a griglia dei muri degli edifici, aggiornato quando i chunk
 * vengono caricati o scaricati.
 */
export class CollisionWorld {
  private readonly cells = new Map<number, Wall[]>();
  private readonly chunkCells = new Map<string, Set<number>>();

  constructor(private readonly cellSize = 12) {}

  private key(ix: number, iz: number): number {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  addChunk(chunk: string, buildings: Building[]): void {
    this.addRings(chunk, buildings.flatMap((b) => [b.outline, ...(b.holes ?? [])]));
  }

  /** Muri statici qualsiasi (es. frangiflutti), raggruppati sotto un nome. */
  addRings(chunk: string, rings: Ring[]): void {
    const touched = this.chunkCells.get(chunk) ?? new Set<number>();
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!, c = ring[(i + 1) % ring.length]!;
        this.insert({ ax: a[0], az: a[1], bx: c[0], bz: c[1], chunk }, touched);
      }
    }
    this.chunkCells.set(chunk, touched);
  }

  removeChunk(chunk: string): void {
    const touched = this.chunkCells.get(chunk);
    if (!touched) return;
    for (const k of touched) {
      const list = this.cells.get(k);
      if (!list) continue;
      const kept = list.filter((w) => w.chunk !== chunk);
      if (kept.length) this.cells.set(k, kept);
      else this.cells.delete(k);
    }
    this.chunkCells.delete(chunk);
  }

  private insert(w: Wall, touched: Set<number>): void {
    const cs = this.cellSize;
    const x0 = Math.floor(Math.min(w.ax, w.bx) / cs), x1 = Math.floor(Math.max(w.ax, w.bx) / cs);
    const z0 = Math.floor(Math.min(w.az, w.bz) / cs), z1 = Math.floor(Math.max(w.az, w.bz) / cs);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = this.key(ix, iz);
        let list = this.cells.get(k);
        if (!list) { list = []; this.cells.set(k, list); }
        list.push(w);
        touched.add(k);
      }
    }
  }

  /** Muri vicini a un punto (entro `radius`). */
  query(x: number, z: number, radius: number, out: Set<Wall> = new Set()): Set<Wall> {
    const cs = this.cellSize;
    const x0 = Math.floor((x - radius) / cs), x1 = Math.floor((x + radius) / cs);
    const z0 = Math.floor((z - radius) / cs), z1 = Math.floor((z + radius) / cs);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const list = this.cells.get(this.key(ix, iz));
        if (list) for (const w of list) out.add(w);
      }
    }
    return out;
  }

  /**
   * Risolve un cerchio contro i muri: restituisce la spinta totale per uscirne
   * e la normale del contatto più profondo (o null se nessun contatto).
   */
  resolveCircle(p: Vec2, radius: number): Contact | null {
    const walls = this.query(p[0], p[1], radius + 0.1);
    let best: Contact | null = null;
    // qualche iterazione: negli angoli il cerchio tocca due muri
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (const w of walls) {
        const dx = w.bx - w.ax, dz = w.bz - w.az;
        const L = dx * dx + dz * dz;
        const t = L > 0 ? Math.max(0, Math.min(1, ((p[0] - w.ax) * dx + (p[1] - w.az) * dz) / L)) : 0;
        const cx = w.ax + t * dx, cz = w.az + t * dz;
        let nx = p[0] - cx, nz = p[1] - cz;
        const d = Math.hypot(nx, nz);
        if (d >= radius) continue;
        if (d > 1e-6) { nx /= d; nz /= d; } else {
          // centro esattamente sul muro: spingi lungo la normale del segmento
          const l = Math.sqrt(L) || 1;
          nx = dz / l; nz = -dx / l;
        }
        const depth = radius - d;
        p[0] += nx * depth;
        p[1] += nz * depth;
        moved = true;
        if (!best || depth > best.depth) best = { nx, nz, depth };
      }
      if (!moved) break;
    }
    return best;
  }

  /** Segmenti nel raggio (per la visualizzazione di debug). */
  wallsNear(x: number, z: number, radius: number): Wall[] {
    return [...this.query(x, z, radius)];
  }
}
