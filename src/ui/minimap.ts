import type { Building, CityData, Poi, Ring, RoadKind, Vec2 } from "../world/types";

const MPP = 2; // metri per pixel dell'immagine fuori schermo
const MARGIN = 300;

const ROAD_W: Record<RoadKind, number> = {
  primary: 9, secondary: 8, tertiary: 7, residential: 5.5, unclassified: 5.5,
  living_street: 4, pedestrian: 4, service: 3.5, track: 3, footway: 2, other: 4,
};

const C = {
  land: "#ece2c8",
  sea: "#58c4cc",
  beach: "#f2dfa6",
  park: "#b5d18a",
  square: "#e2d3b2",
  road: "#ffffff",
  roadMain: "#ffe39a",
  roadEdge: "#c9b994",
  building: "#d3bfa0",
  route: "#2a7fff",
  pickup: "#ffb627",
  deliver: "#3ddc84",
  player: "#d6336c",
  poi: "#7048e8",
  poiNew: "#9a9a9a",
};

/** La città disegnata una volta in un canvas fuori schermo; gli edifici si aggiungono quando i chunk arrivano. */
export class CityMapImage {
  readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D;
  readonly minX: number;
  readonly minZ: number;
  private readonly drawnChunks = new Set<string>();

  constructor(private readonly city: CityData) {
    const b = city.meta.bounds;
    this.minX = b.minX - MARGIN;
    this.minZ = b.minZ - MARGIN;
    this.canvas.width = Math.ceil((b.maxX - b.minX + 2 * MARGIN) / MPP);
    this.canvas.height = Math.ceil((b.maxZ - b.minZ + 2 * MARGIN) / MPP);
    this.ctx = this.canvas.getContext("2d")!;
    this.drawBase();
  }

  /** Pixel dell'immagine per un punto del mondo. */
  px(p: Vec2): Vec2 {
    return [(p[0] - this.minX) / MPP, (p[1] - this.minZ) / MPP];
  }

  private ring(r: Ring): void {
    const g = this.ctx;
    r.forEach((p, i) => {
      const [x, y] = this.px(p);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.closePath();
  }

  private drawBase(): void {
    const g = this.ctx;
    g.fillStyle = C.land;
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const b = this.city.meta.bounds;
    // il mare continua oltre il bbox come nella scena 3D
    g.fillStyle = C.sea;
    for (const r of this.city.sea) {
      const ext = r.map(([x, z]): Vec2 => [
        Math.abs(x - b.minX) < 0.25 ? x - MARGIN * 2 : Math.abs(x - b.maxX) < 0.25 ? x + MARGIN * 2 : x,
        Math.abs(z - b.minZ) < 0.25 ? z - MARGIN * 2 : Math.abs(z - b.maxZ) < 0.25 ? z + MARGIN * 2 : z,
      ]);
      g.beginPath(); this.ring(ext); g.fill();
    }
    const areaColor: Partial<Record<string, string>> = { beach: C.beach, park: C.park, grass: C.park, square: C.square, island: C.land, water: C.sea, pier: C.square, harbour: C.square };
    for (const a of this.city.areas) {
      const col = areaColor[a.kind];
      if (!col) continue;
      g.fillStyle = col;
      g.beginPath(); this.ring(a.outline); a.holes?.forEach((h) => this.ring(h)); g.fill("evenodd");
    }
    g.lineCap = g.lineJoin = "round";
    // strade: bordo, poi riempimento
    for (const pass of [0, 1]) {
      for (const e of this.city.graph.edges) {
        const main = e.kind === "primary" || e.kind === "secondary" || e.kind === "tertiary";
        g.strokeStyle = pass === 0 ? C.roadEdge : main ? C.roadMain : C.road;
        g.lineWidth = Math.max(2, ROAD_W[e.kind] / MPP) + (pass === 0 ? 1.5 : 0);
        g.beginPath();
        e.points.forEach((p, i) => {
          const [x, y] = this.px(p);
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        });
        g.stroke();
      }
    }
  }

  addBuildings(chunk: string, buildings: Building[]): void {
    if (this.drawnChunks.has(chunk)) return;
    this.drawnChunks.add(chunk);
    const g = this.ctx;
    g.fillStyle = C.building;
    g.beginPath();
    for (const b of buildings) this.ring(b.outline);
    g.fill();
  }
}

export interface MapOverlay {
  player: Vec2;
  heading: number;
  route: Vec2[] | null;
  target: Vec2 | null;
  targetKind: "pickup" | "deliver";
  pois: Poi[];
  isDiscovered: (id: string) => boolean;
}

function drawOverlay(g: CanvasRenderingContext2D, img: CityMapImage, o: MapOverlay, pxPerMeter: number, showPoiNames: boolean): void {
  const toPx = (p: Vec2) => img.px(p);
  // percorso
  if (o.route && o.route.length > 1) {
    g.strokeStyle = C.route;
    g.lineWidth = 5 / pxPerMeter / MPP;
    g.lineCap = g.lineJoin = "round";
    g.beginPath();
    o.route.forEach((p, i) => {
      const [x, y] = toPx(p);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();
  }
  // POI
  const r = 4 / pxPerMeter / MPP;
  for (const p of o.pois) {
    const [x, y] = toPx(p.pos);
    const found = o.isDiscovered(p.id);
    g.fillStyle = found ? C.poi : C.poiNew;
    g.beginPath(); g.arc(x, y, p.curated ? r * 1.4 : r, 0, Math.PI * 2); g.fill();
    if (showPoiNames && found) {
      g.font = `${12 / pxPerMeter / MPP}px system-ui`;
      g.fillStyle = "#333";
      g.fillText(p.name, x + r * 1.8, y + r);
    }
  }
  // obiettivo
  if (o.target) {
    const [x, y] = toPx(o.target);
    g.fillStyle = o.targetKind === "pickup" ? C.pickup : C.deliver;
    g.strokeStyle = "#fff";
    g.lineWidth = 2 / pxPerMeter / MPP;
    g.beginPath(); g.arc(x, y, 7 / pxPerMeter / MPP, 0, Math.PI * 2); g.fill(); g.stroke();
  }
}

function drawPlayerArrow(g: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.fillStyle = C.player;
  g.strokeStyle = "#fff";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(0, -size);
  g.lineTo(size * 0.7, size * 0.8);
  g.lineTo(0, size * 0.4);
  g.lineTo(-size * 0.7, size * 0.8);
  g.closePath();
  g.fill();
  g.stroke();
  g.restore();
}

/** Minimappa circolare, orientata secondo la direzione del veicolo. */
export class Minimap {
  readonly el = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  private readonly size: number;

  constructor(private readonly img: CityMapImage, size = 170) {
    this.size = size;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.el.width = this.el.height = Math.round(size * dpr);
    this.el.style.width = this.el.style.height = `${size}px`;
    this.el.className = "minimap";
    this.g = this.el.getContext("2d")!;
  }

  draw(o: MapOverlay, speed: number): void {
    const g = this.g;
    const W = this.el.width, R = W / 2;
    // zoom: più largo quando si va veloci (raggio visibile 110–190 m)
    const radiusM = 110 + Math.min(80, Math.abs(speed) * 5);
    const pxPerMeter = R / radiusM; // pixel del canvas per metro
    const k = pxPerMeter * MPP; // scala immagine → canvas
    g.save();
    g.clearRect(0, 0, W, W);
    g.beginPath();
    g.arc(R, R, R - 1, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = C.land;
    g.fillRect(0, 0, W, W);
    // ruota in modo che la direzione del veicolo punti in alto
    const fwdAngle = Math.atan2(Math.cos(o.heading), Math.sin(o.heading)); // angolo del vettore avanti in pixel (y verso sud)
    const rot = -Math.PI / 2 - fwdAngle;
    g.translate(R, R);
    g.rotate(rot);
    g.scale(k, k);
    const [px, py] = this.img.px(o.player);
    g.translate(-px, -py);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.img.canvas, 0, 0);
    // dimensioni dei simboli in pixel CSS: si divide per il device pixel ratio
    drawOverlay(g, this.img, o, pxPerMeter / (W / this.size), false);
    g.restore();

    // obiettivo fuori dalla mappa: freccetta sul bordo
    if (o.target) {
      const dx = o.target[0] - o.player[0], dz = o.target[1] - o.player[1];
      const d = Math.hypot(dx, dz);
      if (d > radiusM * 0.92) {
        const a = Math.atan2(dz, dx) + rot;
        const x = R + Math.cos(a) * (R - 12), y = R + Math.sin(a) * (R - 12);
        g.fillStyle = "#fff";
        g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill();
        g.fillStyle = C.route;
        g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.fill();
      }
    }
    // nord
    const na = -Math.PI / 2 + rot;
    g.font = `bold ${Math.round(W * 0.08)}px system-ui`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#fff";
    g.strokeStyle = "#0008";
    g.lineWidth = 3;
    const nx = R + Math.cos(na) * (R - W * 0.08), ny = R + Math.sin(na) * (R - W * 0.08);
    g.strokeText("N", nx, ny);
    g.fillText("N", nx, ny);
    drawPlayerArrow(g, R, R, 0, W * 0.05);
    // bordo
    g.strokeStyle = "rgba(255,255,255,0.9)";
    g.lineWidth = 3;
    g.beginPath(); g.arc(R, R, R - 1.5, 0, Math.PI * 2); g.stroke();
  }
}

/** Mappa grande a tutto schermo (tasto M), con il nord in alto. */
export class BigMap {
  readonly el = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  visible = false;

  constructor(private readonly img: CityMapImage, private readonly city: CityData) {
    this.el.className = "bigmap hidden";
    const close = document.createElement("button");
    close.className = "bigmap-close";
    close.textContent = "✕";
    close.addEventListener("click", () => this.toggle(false));
    this.el.append(this.canvas, close);
    this.g = this.canvas.getContext("2d")!;
  }

  toggle(force?: boolean): void {
    this.visible = force ?? !this.visible;
    this.el.classList.toggle("hidden", !this.visible);
  }

  draw(o: MapOverlay): void {
    if (!this.visible) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = Math.round(innerWidth * 0.9 * dpr), H = Math.round(innerHeight * 0.86 * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.canvas.style.width = `${W / dpr}px`;
      this.canvas.style.height = `${H / dpr}px`;
    }
    const b = this.city.meta.bounds;
    const pxPerMeter = Math.min(W / (b.maxX - b.minX), H / (b.maxZ - b.minZ));
    const k = pxPerMeter * MPP;
    const g = this.g;
    g.save();
    // fuori dall'area dei dati: bordo neutro (lì non sappiamo se c'è terra o mare)
    g.fillStyle = "#c9c0aa";
    g.fillRect(0, 0, W, H);
    const [cx, cz] = this.img.px([(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2]);
    g.translate(W / 2, H / 2);
    g.scale(k, k);
    g.translate(-cx, -cz);
    const [bx0, bz0] = this.img.px([b.minX, b.minZ]);
    const [bx1, bz1] = this.img.px([b.maxX, b.maxZ]);
    g.beginPath();
    g.rect(bx0, bz0, bx1 - bx0, bz1 - bz0);
    g.clip();
    g.drawImage(this.img.canvas, 0, 0);
    drawOverlay(g, this.img, o, pxPerMeter / dpr, true);
    g.restore();
    // giocatore
    const [ppx, ppy] = this.img.px(o.player);
    const sx = W / 2 + (ppx - cx) * k, sy = H / 2 + (ppy - cz) * k;
    drawPlayerArrow(g, sx, sy, Math.atan2(Math.cos(o.heading), Math.sin(o.heading)) + Math.PI / 2, 10 * dpr);
    g.font = `${13 * dpr}px system-ui`;
    g.fillStyle = "#333";
    g.textAlign = "left";
    g.fillText("© OpenStreetMap contributors", 10 * dpr, H - 10 * dpr);
  }
}
