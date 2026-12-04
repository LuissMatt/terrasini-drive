import type { Poi, Vec2 } from "../world/types";

/** Tiene traccia dei punti di interesse scoperti avvicinandosi. */
export class PoiTracker {
  private readonly discovered: Set<string>;
  private readonly listeners: ((p: Poi) => void)[] = [];

  constructor(readonly pois: Poi[], discovered: Iterable<string>) {
    const ids = new Set(pois.map((p) => p.id));
    this.discovered = new Set([...discovered].filter((id) => ids.has(id)));
  }

  onDiscover(fn: (p: Poi) => void): void {
    this.listeners.push(fn);
  }

  isDiscovered(id: string): boolean {
    return this.discovered.has(id);
  }

  get count(): number {
    return this.discovered.size;
  }

  get total(): number {
    return this.pois.length;
  }

  get discoveredIds(): string[] {
    return [...this.discovered];
  }

  update(pos: Vec2): void {
    for (const p of this.pois) {
      if (this.discovered.has(p.id)) continue;
      if (Math.hypot(p.pos[0] - pos[0], p.pos[1] - pos[1]) <= p.radius) {
        this.discovered.add(p.id);
        for (const fn of this.listeners) fn(p);
      }
    }
  }
}
