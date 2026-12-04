import type { Poi, Vec2 } from "../world/types";
import type { RoadGraph, Route } from "./route";

export interface Place {
  name: string;
  pos: Vec2;
  node: number;
}

export type MissionPhase = "pickup" | "deliver" | "done" | "failed";

export interface Mission {
  cargo: string;
  from: Place;
  to: Place;
  phase: MissionPhase;
  /** Secondi rimasti (il conto parte al ritiro). */
  timeLeft: number;
  timeLimit: number;
  /** Lunghezza del percorso da A a B sul grafo (m). */
  distance: number;
  score: number;
}

export type MissionEvent =
  | { type: "new"; mission: Mission }
  | { type: "picked"; mission: Mission }
  | { type: "delivered"; mission: Mission; score: number }
  | { type: "failed"; mission: Mission };

const CARGO = [
  "una cassa di arance", "il pane fresco", "un sacco di farina", "le cassette di pesce",
  "un pacco postale", "i vasi di gerani", "le bottiglie d'olio", "un cesto di limoni",
  "le sedie per la festa", "una cassetta di pomodori", "il ghiaccio per il bar", "i giornali del mattino",
];

/** Velocità media di riferimento per il tempo limite (m/s ≈ 23 km/h) e margine fisso. */
const REF_SPEED = 6.5;
const TIME_MARGIN = 20;
/** Raggio entro cui si ritira/consegna (m). */
export const STOP_RADIUS = 9;

/**
 * Missioni di consegna: ritira in A, consegna in B entro un tempo calcolato dalla
 * distanza sul grafo stradale. A e B sono POI o punti casuali (con nome di via) sul grafo.
 */
export class MissionManager {
  mission: Mission | null = null;
  /** Percorso dal veicolo all'obiettivo corrente (per minimappa e freccia). */
  route: Route | null = null;
  sessionScore = 0;
  private readonly listeners: ((e: MissionEvent) => void)[] = [];
  private routeTimer = 0;
  private readonly candidates: Place[];
  private rnd: () => number;

  constructor(private readonly graph: RoadGraph, pois: Poi[], startNode: number, seed = Date.now()) {
    let s = seed % 2147483647 || 1;
    this.rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    // solo nodi raggiungibili dal punto di partenza (il grafo OSM ha qualche pezzo isolato)
    const reach = graph.distancesFrom(startNode);
    const places: Place[] = [];
    for (const p of pois) {
      const node = graph.nearestNode(p.pos);
      const np = graph.nodePos(node);
      if (Number.isFinite(reach[node]!) && Math.hypot(np[0] - p.pos[0], np[1] - p.pos[1]) < 60) {
        places.push({ name: p.name, pos: np, node });
      }
    }
    for (let i = 0; i < graph.nodeCount; i++) {
      const street = graph.nodeStreet(i);
      if (street && Number.isFinite(reach[i]!) && graph.degree(i) >= 2) places.push({ name: street, pos: graph.nodePos(i), node: i });
    }
    this.candidates = places;
  }

  on(fn: (e: MissionEvent) => void): void {
    this.listeners.push(fn);
  }

  private emit(e: MissionEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  /** Nuova missione vicino al giocatore: ritiro a 150–600 m, consegna a 400–1300 m dal ritiro. */
  start(playerPos: Vec2): Mission | null {
    const here = this.graph.nearestNode(playerPos);
    const fromHere = this.graph.distancesFrom(here);
    const pick = (dist: Float64Array, min: number, max: number, exclude?: string): Place | null => {
      const ok = this.candidates.filter((c) => c.name !== exclude && dist[c.node]! >= min && dist[c.node]! <= max);
      if (!ok.length) return null;
      // preferisci i POI (nomi non di vie) metà delle volte
      const pois = ok.filter((c) => !/^(via|viale|vicolo|piazza|corso|largo|lungomare|salita|traversa)\b/i.test(c.name));
      const pool = pois.length && this.rnd() < 0.5 ? pois : ok;
      return pool[Math.floor(this.rnd() * pool.length)]!;
    };
    const from = pick(fromHere, 150, 600) ?? pick(fromHere, 50, 1500);
    if (!from) return null;
    const fromA = this.graph.distancesFrom(from.node);
    const to = pick(fromA, 400, 1300, from.name) ?? pick(fromA, 150, 2500, from.name);
    if (!to) return null;
    const distance = fromA[to.node]!;
    const timeLimit = Math.round(distance / REF_SPEED + TIME_MARGIN);
    this.mission = {
      cargo: CARGO[Math.floor(this.rnd() * CARGO.length)]!,
      from, to, phase: "pickup", timeLeft: timeLimit, timeLimit, distance, score: 0,
    };
    this.routeTimer = 0;
    this.emit({ type: "new", mission: this.mission });
    return this.mission;
  }

  get target(): Place | null {
    const m = this.mission;
    if (!m) return null;
    return m.phase === "pickup" ? m.from : m.phase === "deliver" ? m.to : null;
  }

  update(playerPos: Vec2, dt: number): void {
    const m = this.mission;
    if (!m) return;
    if (m.phase === "deliver") {
      m.timeLeft = Math.max(0, m.timeLeft - dt);
      if (m.timeLeft <= 0) {
        m.phase = "failed";
        this.route = null;
        this.emit({ type: "failed", mission: m });
        return;
      }
    }
    const t = this.target;
    if (!t) return;
    if (Math.hypot(t.pos[0] - playerPos[0], t.pos[1] - playerPos[1]) <= STOP_RADIUS) {
      if (m.phase === "pickup") {
        m.phase = "deliver";
        m.timeLeft = m.timeLimit;
        this.routeTimer = 0;
        this.emit({ type: "picked", mission: m });
      } else {
        m.phase = "done";
        // punti: base per distanza + bonus per i secondi avanzati
        m.score = Math.round(m.distance / 10 + m.timeLeft * 5);
        this.sessionScore += m.score;
        this.route = null;
        this.emit({ type: "delivered", mission: m, score: m.score });
        return;
      }
    }
    // ricalcola il percorso (navigatore) ogni tanto
    this.routeTimer -= dt;
    if (this.routeTimer <= 0) {
      this.routeTimer = 1;
      this.route = this.graph.routeFromPoint(playerPos, this.target!.node);
    }
  }

  /** Punto del percorso circa `ahead` metri avanti (per la freccia 3D). */
  pointAhead(playerPos: Vec2, ahead = 25): Vec2 | null {
    const t = this.target;
    if (!t) return null;
    const pts = this.route?.points;
    if (!pts || pts.length < 2) return t.pos;
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = i === 1 ? playerPos : pts[i - 1]!, b = pts[i]!;
      const s = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (acc + s >= ahead) {
        const k = (ahead - acc) / (s || 1);
        return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
      }
      acc += s;
    }
    return t.pos;
  }
}
