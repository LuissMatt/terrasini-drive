import type { CityData, GraphEdge, Vec2 } from "../world/types";

interface Adj { to: number; edge: GraphEdge; forward: boolean }

/** Coda di priorità minimale (heap binario) per Dijkstra. */
class MinHeap {
  private items: { k: number; v: number }[] = [];
  get size(): number { return this.items.length; }
  push(v: number, k: number): void {
    const a = this.items;
    a.push({ k, v });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.k <= a[i]!.k) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): { k: number; v: number } {
    const a = this.items;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.k < a[m]!.k) m = l;
        if (r < a.length && a[r]!.k < a[m]!.k) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

export interface Route {
  points: Vec2[];
  length: number;
}

/**
 * Percorsi sul grafo stradale. I sensi unici sono ignorati: il giocatore guida dove vuole,
 * e il navigatore deve indicare la strada più breve che lui può effettivamente percorrere.
 */
export class RoadGraph {
  private readonly adj: Adj[][];
  /** Griglia di nodi per la ricerca del nodo più vicino. */
  private readonly grid = new Map<number, number[]>();
  private readonly cell = 60;
  /** Griglia dei segmenti degli archi, per trovare la strada su cui si trova un punto. */
  private readonly segGrid = new Map<number, { e: GraphEdge; i: number }[]>();
  private readonly segCell = 25;

  constructor(readonly city: CityData) {
    this.adj = city.graph.nodes.map(() => []);
    for (const e of city.graph.edges) {
      if (e.blocked) continue; // il veicolo non ci passa
      this.adj[e.a]!.push({ to: e.b, edge: e, forward: true });
      this.adj[e.b]!.push({ to: e.a, edge: e, forward: false });
    }
    for (const e of city.graph.edges) {
      for (let i = 1; i < e.points.length; i++) {
        const a = e.points[i - 1]!, b = e.points[i]!;
        const c = this.segCell;
        for (let ix = Math.floor(Math.min(a[0], b[0]) / c); ix <= Math.floor(Math.max(a[0], b[0]) / c); ix++) {
          for (let iz = Math.floor(Math.min(a[1], b[1]) / c); iz <= Math.floor(Math.max(a[1], b[1]) / c); iz++) {
            const k = this.key(ix, iz);
            const l = this.segGrid.get(k);
            if (l) l.push({ e, i }); else this.segGrid.set(k, [{ e, i }]);
          }
        }
      }
    }
    city.graph.nodes.forEach((n, i) => {
      const k = this.key(Math.floor(n.p[0] / this.cell), Math.floor(n.p[1] / this.cell));
      const l = this.grid.get(k);
      if (l) l.push(i); else this.grid.set(k, [i]);
    });
  }

  private key(ix: number, iz: number): number {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  get nodeCount(): number {
    return this.city.graph.nodes.length;
  }

  nodePos(i: number): Vec2 {
    return this.city.graph.nodes[i]!.p;
  }

  /** Nodi collegati ad almeno un arco (escludendo isole minuscole del grafo è compito del chiamante). */
  degree(i: number): number {
    return this.adj[i]!.length;
  }

  /** Nome di una via che passa per il nodo (se ce n'è una con nome). */
  nodeStreet(i: number): string | undefined {
    return this.adj[i]!.find((a) => a.edge.name)?.edge.name;
  }

  nearestNode(p: Vec2): number {
    const ix = Math.floor(p[0] / this.cell), iz = Math.floor(p[1] / this.cell);
    let best = -1, bestD = Infinity, foundAt = -1;
    // anelli di celle crescenti; trovato un nodo si controlla ancora un anello (potrebbe essercene uno più vicino)
    for (let r = 0; r < 60; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          for (const i of this.grid.get(this.key(ix + dx, iz + dz)) ?? []) {
            const n = this.city.graph.nodes[i]!.p;
            const d = Math.hypot(n[0] - p[0], n[1] - p[1]);
            if (d < bestD) { bestD = d; best = i; }
          }
        }
      }
      if (best >= 0 && foundAt < 0) foundAt = r;
      if (foundAt >= 0 && r >= foundAt + 1) break;
    }
    return best < 0 ? 0 : best;
  }

  /** Distanze da un nodo a tutti gli altri (Dijkstra completo) e predecessori. */
  private dijkstra(from: number, to?: number): { dist: Float64Array; prev: Int32Array; prevAdj: (Adj | null)[] } {
    const n = this.nodeCount;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const prevAdj: (Adj | null)[] = new Array(n).fill(null);
    const heap = new MinHeap();
    dist[from] = 0;
    heap.push(from, 0);
    while (heap.size) {
      const { v: u, k } = heap.pop();
      if (k > dist[u]!) continue;
      if (u === to) break;
      for (const a of this.adj[u]!) {
        const nd = k + a.edge.length;
        if (nd < dist[a.to]!) {
          dist[a.to] = nd;
          prev[a.to] = u;
          prevAdj[a.to] = a;
          heap.push(a.to, nd);
        }
      }
    }
    return { dist, prev, prevAdj };
  }

  /** Distanze sul grafo da un nodo a tutti gli altri. */
  distancesFrom(from: number): Float64Array {
    return this.dijkstra(from).dist;
  }

  /** Arco più vicino a un punto (entro `maxDist`), con il segmento e la proiezione. */
  nearestEdge(p: Vec2, maxDist = 40): { edge: GraphEdge; seg: number; q: Vec2; dist: number } | null {
    const c = this.segCell;
    const ix = Math.floor(p[0] / c), iz = Math.floor(p[1] / c);
    const r = Math.ceil(maxDist / c);
    let best: { edge: GraphEdge; seg: number; q: Vec2; dist: number } | null = null;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (const { e, i } of this.segGrid.get(this.key(ix + dx, iz + dz)) ?? []) {
          const a = e.points[i - 1]!, b = e.points[i]!;
          const vx = b[0] - a[0], vz = b[1] - a[1], L = vx * vx + vz * vz;
          const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / L)) : 0;
          const q: Vec2 = [a[0] + vx * t, a[1] + vz * t];
          const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (d <= maxDist && (!best || d < best.dist)) best = { edge: e, seg: i, q, dist: d };
        }
      }
    }
    return best;
  }

  /**
   * Percorso da un punto qualsiasi a un nodo: parte dalla strada su cui si trova il punto
   * (non dal nodo più vicino, che potrebbe essere dietro un edificio) e sceglie il verso migliore.
   */
  routeFromPoint(p: Vec2, to: number): Route | null {
    const near = this.nearestEdge(p);
    if (!near) {
      const r = this.route(this.nearestNode(p), to);
      return r ? { points: [p, ...r.points], length: r.length } : null;
    }
    const { edge: e, seg, q } = near;
    const toA: Vec2[] = [q, ...e.points.slice(0, seg).reverse()]; // dalla proiezione verso a
    const toB: Vec2[] = [q, ...e.points.slice(seg)]; // dalla proiezione verso b
    const len = (pts: Vec2[]) => pts.reduce((s, pt, i) => (i ? s + Math.hypot(pt[0] - pts[i - 1]![0], pt[1] - pts[i - 1]![1]) : 0), 0);
    let best: Route | null = null;
    for (const [node, lead] of [[e.a, toA], [e.b, toB]] as [number, Vec2[]][]) {
      const r = this.route(node, to);
      if (!r) continue;
      const total = len(lead) + r.length;
      if (!best || total < best.length) best = { points: [p, ...lead, ...r.points.slice(1)], length: total };
    }
    return best;
  }

  /** Percorso più breve tra due nodi (null se non collegati). */
  route(from: number, to: number): Route | null {
    if (from === to) return { points: [this.nodePos(from)], length: 0 };
    const { dist, prev, prevAdj } = this.dijkstra(from, to);
    if (!Number.isFinite(dist[to]!)) return null;
    const pts: Vec2[] = [];
    for (let v = to; v !== from; v = prev[v]!) {
      const a = prevAdj[v]!;
      const seg = a.forward ? a.edge.points : a.edge.points.slice().reverse();
      for (let i = seg.length - 1; i >= 1; i--) pts.push(seg[i]!);
    }
    pts.push(this.nodePos(from));
    pts.reverse();
    return { points: pts, length: dist[to]! };
  }
}
