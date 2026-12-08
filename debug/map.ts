/** Pagina di debug: mappa 2D vista dall'alto dei dati elaborati dalla pipeline. */
import { CityLoader } from "../src/world/loader";
import type { AreaKind, ChunkData, Ring, RoadKind, Vec2 } from "../src/world/types";

const canvas = document.getElementById("map") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;
const stats = document.getElementById("stats")!;

const AREA_COLORS: Record<AreaKind, string> = {
  scrub: "#a3a064",
  beach: "#f1dca0", park: "#b9d98f", grass: "#c8e0a0", residential: "#ebe3d6", farmland: "#e4e6b8",
  harbour: "#d9d4e6", square: "#e8ddc8", cemetery: "#c7d4bb", island: "#e6dcc4", water: "#7fd0d8",
  pier: "#bdb6aa", other: "#e2dccf",
};
const ROAD_COLORS: Partial<Record<RoadKind, string>> = {
  primary: "#f2b66d", secondary: "#f5cf7d", tertiary: "#fbe7a2", pedestrian: "#e0d6c8",
  footway: "#c98a7a", track: "#b99a6a",
};
const AREA_ORDER: AreaKind[] = ["residential", "farmland", "scrub", "grass", "other", "cemetery", "park", "harbour", "beach", "square", "water", "island", "pier"];

const layers: Record<string, boolean> = {};
document.querySelectorAll<HTMLInputElement>("input[data-layer]").forEach((el) => {
  layers[el.dataset.layer!] = el.checked;
  el.addEventListener("change", () => { layers[el.dataset.layer!] = el.checked; draw(); });
});

const loader = await CityLoader.load("../data/");
const city = loader.city;
const chunks: ChunkData[] = await loader.allChunks();


// Vista: centro (in metri) e scala (pixel per metro)
const view = { cx: 0, cz: 0, scale: 0.35 };
const { minX, minZ, maxX, maxZ } = city.meta.bounds;
view.cx = (minX + maxX) / 2;
view.cz = (minZ + maxZ) / 2;

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  if (!resized) {
    view.scale = Math.min(innerWidth / (maxX - minX), innerHeight / (maxZ - minZ)) * 0.95;
    // vista iniziale da URL: ?x=<m>&z=<m>&s=<px/m>
    const q = new URLSearchParams(location.search);
    if (q.has("x")) view.cx = Number(q.get("x"));
    if (q.has("z")) view.cz = Number(q.get("z"));
    if (q.has("s")) view.scale = Number(q.get("s"));
    resized = true;
  }
  draw();
}
let resized = false;

const toScreen = (p: Vec2): Vec2 => [(p[0] - view.cx) * view.scale + innerWidth / 2, (p[1] - view.cz) * view.scale + innerHeight / 2];
const toWorld = (sx: number, sy: number): Vec2 => [(sx - innerWidth / 2) / view.scale + view.cx, (sy - innerHeight / 2) / view.scale + view.cz];

function ringPath(r: Ring): void {
  r.forEach((p, i) => {
    const [x, y] = toScreen(p);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
}
function polyPath(outline: Ring, holes?: Ring[]): void {
  ctx.beginPath();
  ringPath(outline);
  holes?.forEach(ringPath);
}
function linePath(pts: Vec2[]): void {
  ctx.beginPath();
  pts.forEach((p, i) => {
    const [x, y] = toScreen(p);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
}

function draw(): void {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#f3eee4";
  ctx.fillRect(0, 0, innerWidth, innerHeight);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // mare
  ctx.fillStyle = "#4fc3c9";
  for (const r of city.sea) { polyPath(r); ctx.fill("evenodd"); }

  if (layers.areas) {
    for (const kind of AREA_ORDER) {
      ctx.fillStyle = AREA_COLORS[kind];
      for (const a of city.areas) if (a.kind === kind) { polyPath(a.outline, a.holes); ctx.fill("evenodd"); }
    }
    ctx.strokeStyle = "#8a6d4b";
    for (const l of city.lines) {
      ctx.lineWidth = l.kind === "cliff" ? 2 : Math.max(1, 3 * view.scale);
      ctx.setLineDash(l.kind === "cliff" ? [4, 3] : []);
      linePath(l.points); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  if (layers.roads) {
    for (const pass of [0, 1]) {
      for (const c of chunks) for (const r of c.roads) {
        const w = Math.max(r.drivable ? 1.2 : 0.6, r.width * view.scale);
        if (pass === 0) {
          if (!r.drivable) continue;
          ctx.strokeStyle = "#9c9080"; ctx.lineWidth = w + 1.5;
        } else {
          ctx.strokeStyle = ROAD_COLORS[r.kind] ?? "#ffffff"; ctx.lineWidth = w;
          ctx.setLineDash(r.drivable ? [] : [3, 2]);
        }
        linePath(r.points); ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  if (layers.buildings) {
    ctx.strokeStyle = "#6b5a48";
    ctx.lineWidth = 0.6;
    for (const c of chunks) for (const b of c.buildings) {
      polyPath(b.outline, b.holes);
      ctx.fillStyle = layers.source && b.source === "ms" ? "#1c7ed6aa" : b.color;
      ctx.fill("evenodd");
      ctx.stroke();
    }
  }

  if (layers.graph) {
    ctx.strokeStyle = "#2a6fdb";
    ctx.lineWidth = 1;
    for (const e of city.graph.edges) { linePath(e.points); ctx.stroke(); }
    ctx.fillStyle = "#2a6fdb";
    for (const n of city.graph.nodes) {
      const [x, y] = toScreen(n.p);
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
  }

  if (layers.chunks) {
    const cs = city.meta.chunkSize;
    ctx.strokeStyle = "#d33a";
    ctx.fillStyle = "#d33";
    ctx.lineWidth = 1;
    ctx.font = "10px system-ui";
    for (const c of city.chunks) {
      const [x, y] = toScreen([c.cx * cs, c.cz * cs]);
      ctx.strokeRect(x, y, cs * view.scale, cs * view.scale);
      if (cs * view.scale > 50) ctx.fillText(`${c.key} (${c.buildings}b)`, x + 3, y + 12);
    }
  }

  // bordo del bbox
  ctx.strokeStyle = "#0006";
  ctx.setLineDash([6, 4]);
  const [bx, by] = toScreen([minX, minZ]);
  ctx.strokeRect(bx, by, (maxX - minX) * view.scale, (maxZ - minZ) * view.scale);
  ctx.setLineDash([]);

  if (layers.pois) {
    ctx.font = "12px system-ui";
    for (const p of city.pois) {
      const [x, y] = toScreen(p.pos);
      ctx.beginPath();
      ctx.arc(x, y, p.curated ? 6 : 4, 0, Math.PI * 2);
      ctx.fillStyle = p.curated ? "#d6336c" : "#7048e8";
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (p.curated || view.scale > 1.2) {
        ctx.fillStyle = "#222";
        ctx.strokeStyle = "#fffd";
        ctx.lineWidth = 3;
        ctx.strokeText(p.name, x + 8, y + 4);
        ctx.fillText(p.name, x + 8, y + 4);
      }
    }
  }
  // origine
  const [ox, oy] = toScreen([0, 0]);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(ox - 6, oy); ctx.lineTo(ox + 6, oy); ctx.moveTo(ox, oy - 6); ctx.lineTo(ox, oy + 6); ctx.stroke();
}

// Interazione: trascina per spostare, rotella / pinch per zoomare
let drag: { x: number; y: number } | null = null;
canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", (e) => {
  const [wx, wz] = toWorld(e.clientX, e.clientY);
  stats.textContent = baseStats + `\ncursore: x ${wx.toFixed(0)} m, z ${wz.toFixed(0)} m`;
  if (!drag) return;
  view.cx -= (e.clientX - drag.x) / view.scale;
  view.cz -= (e.clientY - drag.y) / view.scale;
  drag = { x: e.clientX, y: e.clientY };
  draw();
});
canvas.addEventListener("pointerup", () => { drag = null; });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const before = toWorld(e.clientX, e.clientY);
  view.scale *= Math.exp(-e.deltaY * 0.0015);
  view.scale = Math.min(20, Math.max(0.05, view.scale));
  const after = toWorld(e.clientX, e.clientY);
  view.cx += before[0] - after[0];
  view.cz += before[1] - after[1];
  draw();
}, { passive: false });

const nB = chunks.reduce((s, c) => s + c.buildings.length, 0);
const baseStats = `${nB} edifici · ${city.graph.edges.length} archi · ${city.pois.length} POI · ${city.chunks.length} chunk\n` +
  `generato ${new Date(city.meta.generated).toLocaleString("it-IT")}`;
stats.textContent = baseStats;

addEventListener("resize", resize);
resize();
