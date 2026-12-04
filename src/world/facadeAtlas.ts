import * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";

/**
 * Atlas delle "campate" di facciata: 8 × 4 riquadri da 256 px, ognuno è una campata larga 3,0 m e alta
 * un piano (3,2 m). Canale alfa: 0 = intonaco (colore e grana li mette lo shader), 1 = elemento disegnato.
 * Le texture provvisorie sono generate qui col Canvas 2D; quelle dell'autore si mettono in
 * `assets/facades/atlas.png` con lo stesso schema e la pipeline le converte in KTX2 (vedi README).
 *
 *  riga 0 (piani alti)  0 persiane verdi aperte · 1 verdi chiuse · 2 verdi socchiuse · 3 marroni aperte ·
 *                       4 marroni chiuse · 5 marroni socchiuse · 6 azzurre aperte · 7 azzurre chiuse
 *  riga 1 (piani alti)  8 tapparella a metà · 9 tapparella abbassata · 10 finestra moderna · 11 porta-finestra
 *                       (balcone) persiane verdi · 12 porta-finestra persiane marroni · 13 porta-finestra con
 *                       tapparella · 14 finestrella · 15 finestra con fioriera
 *  riga 2 (piano terra) 16 portone in legno · 17 portone verde · 18 saracinesca · 19 garage con porticina ·
 *                       20 finestra con grata · 21 vetrina · 22 portoncino a vetri · 23 garage in legno
 *  riga 3 (negozi)      24 Panificio · 25 Tabacchi · 26 Farmacia · 27 Pescheria · 28 Bar · 29 Alimentari ·
 *                       30 Macelleria · 31 Ferramenta
 */
export const ATLAS = { cols: 8, rows: 4, tile: 256, bayWidth: 3.0, floorHeight: 3.2 } as const;
export const SHOP_NAMES = ["PANIFICIO", "TABACCHI", "FARMACIA", "PESCHERIA", "BAR", "ALIMENTARI", "MACELLERIA", "FERRAMENTA"];

const T = ATLAS.tile;
const PXM = T / ATLAS.bayWidth; // pixel per metro in orizzontale
const PYM = T / ATLAS.floorHeight; // in verticale
/** Da metri della campata (x dal centro, y dal pavimento) a pixel del riquadro. */
const X = (m: number) => T / 2 + m * PXM;
const Y = (m: number) => T - m * PYM;

type Ctx = CanvasRenderingContext2D;

function rect(g: Ctx, x0: number, y0: number, x1: number, y1: number, fill: string | CanvasGradient): void {
  g.fillStyle = fill;
  g.fillRect(X(x0), Y(y1), (x1 - x0) * PXM, (y1 - y0) * PYM);
}
/** Stecche orizzontali (persiane, saracinesche). */
function slats(g: Ctx, x0: number, y0: number, x1: number, y1: number, base: string, step = 0.075): void {
  rect(g, x0, y0, x1, y1, base);
  g.fillStyle = "rgba(0,0,0,0.22)";
  for (let y = y0 + step * 0.6; y < y1; y += step) g.fillRect(X(x0), Y(y), (x1 - x0) * PXM, Math.max(1, step * PYM * 0.35));
  g.fillStyle = "rgba(255,255,255,0.10)";
  for (let y = y0 + step * 0.2; y < y1; y += step) g.fillRect(X(x0), Y(y), (x1 - x0) * PXM, 1);
}
function glass(g: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  const gr = g.createLinearGradient(0, Y(y1), 0, Y(y0));
  gr.addColorStop(0, "#3d4b55");
  gr.addColorStop(0.45, "#1e252b");
  gr.addColorStop(1, "#161a1e");
  rect(g, x0, y0, x1, y1, gr);
  // riflesso diagonale
  g.save();
  g.beginPath();
  g.rect(X(x0), Y(y1), (x1 - x0) * PXM, (y1 - y0) * PYM);
  g.clip();
  g.fillStyle = "rgba(255,255,255,0.07)";
  g.beginPath();
  g.moveTo(X(x0), Y(y0 + (y1 - y0) * 0.4));
  g.lineTo(X(x0 + (x1 - x0) * 0.5), Y(y1));
  g.lineTo(X(x0 + (x1 - x0) * 0.75), Y(y1));
  g.lineTo(X(x0), Y(y0 + (y1 - y0) * 0.05));
  g.fill();
  g.restore();
}
/** Cornice in pietra chiara attorno al vano, con davanzale sporgente. */
function surround(g: Ctx, hw: number, y0: number, y1: number, sill = true): void {
  rect(g, -hw - 0.12, y0 - 0.04, hw + 0.12, y1 + 0.14, "#e9e3d6");
  rect(g, -hw - 0.12, y1 + 0.1, hw + 0.12, y1 + 0.14, "#d6cfc0");
  if (sill) {
    rect(g, -hw - 0.2, y0 - 0.16, hw + 0.2, y0 - 0.02, "#efeadf");
    rect(g, -hw - 0.2, y0 - 0.16, hw + 0.2, y0 - 0.12, "#bdb5a6");
  }
}
function windowFrame(g: Ctx, hw: number, y0: number, y1: number): void {
  glass(g, -hw, y0, hw, y1);
  g.fillStyle = "#e8e6df";
  g.fillRect(X(-0.025), Y(y1), 0.05 * PXM, (y1 - y0) * PYM);
  g.fillRect(X(-hw), Y(y1 - 0.55), 2 * hw * PXM, 0.05 * PYM);
  g.strokeStyle = "#e8e6df";
  g.lineWidth = 3;
  g.strokeRect(X(-hw), Y(y1), 2 * hw * PXM, (y1 - y0) * PYM);
}

const SHUTTER = { green: "#3f6b48", brown: "#6b4a30", teal: "#3c6e72" } as const;
type ShutterColor = keyof typeof SHUTTER;

function shutteredWindow(g: Ctx, color: ShutterColor, state: "open" | "closed" | "half", door = false): void {
  const hw = 0.55, y0 = door ? 0.1 : 0.95, y1 = 2.55;
  surround(g, hw, y0, y1, !door);
  windowFrame(g, hw, y0, y1);
  const c = SHUTTER[color];
  if (state === "closed") {
    slats(g, -hw, y0, hw, y1, c);
    rect(g, -0.015, y0, 0.015, y1, "rgba(0,0,0,0.45)");
  } else {
    if (state === "half") slats(g, -hw, y0, 0, y1, c);
    // ante aperte contro il muro
    slats(g, hw + 0.06, y0, hw + 0.6, y1, c);
    if (state === "open") slats(g, -hw - 0.6, y0, -hw - 0.06, y1, c);
    g.fillStyle = "rgba(0,0,0,0.18)"; // ombra delle ante sul muro
    g.fillRect(X(hw + 0.6), Y(y1), 3, (y1 - y0) * PYM);
  }
}

function tapparella(g: Ctx, frac: number, door = false): void {
  const hw = 0.55, y0 = door ? 0.1 : 0.95, y1 = 2.55;
  surround(g, hw, y0, y1, !door);
  windowFrame(g, hw, y0, y1);
  const yb = y1 - (y1 - y0) * frac;
  slats(g, -hw, yb, hw, y1, "#b9b4a8", 0.05);
  rect(g, -hw - 0.05, y1, hw + 0.05, y1 + 0.12, "#a39d90"); // cassonetto
}

function door(g: Ctx, hw: number, h: number, wood: string, panels = true): void {
  rect(g, -hw - 0.16, 0, hw + 0.16, h + 0.18, "#e3dccd");
  const gr = g.createLinearGradient(X(-hw), 0, X(hw), 0);
  gr.addColorStop(0, wood);
  gr.addColorStop(0.5, shade(wood, 1.12));
  gr.addColorStop(1, wood);
  rect(g, -hw, 0, hw, h, gr);
  if (panels) {
    g.strokeStyle = "rgba(0,0,0,0.35)";
    g.lineWidth = 2;
    for (const sx of [-1, 1]) {
      g.strokeRect(X(sx < 0 ? -hw + 0.1 : 0.1), Y(h - 0.15), (hw - 0.2) * PXM, (h * 0.42) * PYM);
      g.strokeRect(X(sx < 0 ? -hw + 0.1 : 0.1), Y(h * 0.5), (hw - 0.2) * PXM, (h * 0.42) * PYM);
    }
    rect(g, -0.015, 0, 0.015, h, "rgba(0,0,0,0.5)");
    rect(g, 0.06, h * 0.45, 0.1, h * 0.5, "#c9a653"); // maniglia
  }
}

function shutterGarage(g: Ctx, hw: number, h: number, base = "#8d9091"): void {
  rect(g, -hw - 0.15, 0, hw + 0.15, h + 0.15, "#ddd6c7");
  slats(g, -hw, 0, hw, h, base, 0.09);
  rect(g, -hw, h - 0.25, hw, h, shade(base, 0.8));
  // sporco in basso
  const gr = g.createLinearGradient(0, Y(0.8), 0, Y(0));
  gr.addColorStop(0, "rgba(60,50,40,0)");
  gr.addColorStop(1, "rgba(60,50,40,0.35)");
  rect(g, -hw, 0, hw, 0.8, gr);
}

function shop(g: Ctx, name: string | null, signColor: string): void {
  const hw = 1.25;
  rect(g, -hw - 0.1, 0, hw + 0.1, 2.75, "#2f3133");
  glass(g, -hw + 0.06, 0.45, hw - 0.06, 2.62);
  // merce in vetrina (macchie colorate)
  for (let i = 0; i < 7; i++) {
    const x = -hw + 0.25 + i * 0.33;
    rect(g, x, 0.5, x + 0.22, 0.5 + 0.25 + ((i * 37) % 5) * 0.08, ["#c9a060", "#b55b4a", "#e2d6b5", "#6f8f5a", "#d9c27a"][i % 5]!);
  }
  rect(g, -0.45, 0.02, 0.45, 2.5, "rgba(20,24,28,0.55)"); // porta a vetri
  rect(g, -hw - 0.1, 0, hw + 0.1, 0.45, "#3a3c3e");
  if (name) {
    rect(g, -hw - 0.1, 2.78, hw + 0.1, 3.14, signColor);
    g.fillStyle = "#fffdf5";
    g.font = `bold ${Math.round(0.27 * PYM)}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const size = g.measureText(name).width;
    const maxW = (2 * hw - 0.1) * PXM;
    g.save();
    g.translate(X(0), Y(2.96));
    if (size > maxW) g.scale(maxW / size, 1);
    g.fillText(name, 0, 1);
    g.restore();
    // tenda parasole a strisce
    for (let i = 0; i < 10; i++) {
      const x = -hw - 0.1 + i * 0.27;
      rect(g, x, 2.62, x + 0.27, 2.76, i % 2 ? signColor : "#f2efe6");
    }
  }
}

function shade(hex: string, k: number): string {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return `#${c.getHexString()}`;
}

/** Disegna l'atlas provvisorio. */
export function drawFacadeAtlas(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = ATLAS.cols * T;
  cv.height = ATLAS.rows * T;
  const g = cv.getContext("2d")!;
  const tiles: ((g: Ctx) => void)[] = [
    (g) => shutteredWindow(g, "green", "open"), (g) => shutteredWindow(g, "green", "closed"), (g) => shutteredWindow(g, "green", "half"),
    (g) => shutteredWindow(g, "brown", "open"), (g) => shutteredWindow(g, "brown", "closed"), (g) => shutteredWindow(g, "brown", "half"),
    (g) => shutteredWindow(g, "teal", "open"), (g) => shutteredWindow(g, "teal", "closed"),
    (g) => tapparella(g, 0.5), (g) => tapparella(g, 0.95),
    (g) => { surround(g, 0.6, 0.95, 2.55); windowFrame(g, 0.6, 0.95, 2.55); },
    (g) => shutteredWindow(g, "green", "open", true), (g) => shutteredWindow(g, "brown", "open", true), (g) => tapparella(g, 0.35, true),
    (g) => { surround(g, 0.32, 1.6, 2.4); windowFrame(g, 0.32, 1.6, 2.4); },
    (g) => {
      shutteredWindow(g, "green", "open");
      rect(g, -0.6, 0.8, 0.6, 1.05, "#a65a3a");
      for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? "#5d8a3f" : "#d24b5a"; g.beginPath(); g.arc(X(-0.5 + i * 0.2), Y(1.12), 9, 0, Math.PI * 2); g.fill(); }
    },
    (g) => door(g, 0.75, 2.75, "#6b4426"), (g) => door(g, 0.7, 2.6, "#2f5a40"),
    (g) => shutterGarage(g, 1.25, 2.5), (g) => { shutterGarage(g, 1.25, 2.5, "#7b8a8e"); rect(g, 0.2, 0.05, 0.75, 1.95, "rgba(0,0,0,0.22)"); },
    (g) => {
      surround(g, 0.5, 0.9, 2.2);
      windowFrame(g, 0.5, 0.9, 2.2);
      g.fillStyle = "#26282a";
      for (let x = -0.5; x <= 0.5; x += 0.16) g.fillRect(X(x) - 2, Y(2.2), 4, 1.3 * PYM);
      g.fillRect(X(-0.5), Y(1.55), PXM, 4);
    },
    (g) => shop(g, null, "#555"),
    (g) => { door(g, 0.55, 2.5, "#5b3b22", false); glass(g, -0.4, 1.2, 0.4, 2.3); rect(g, -0.55, 0, 0.55, 0.08, "#999"); },
    (g) => { rect(g, -1.35, 0, 1.35, 2.65, "#e0d9ca"); for (let i = 0; i < 6; i++) rect(g, -1.25 + i * 0.42, 0, -1.25 + i * 0.42 + 0.4, 2.5, i % 2 ? "#6a4a2f" : "#5d4029"); },
  ];
  const colors = ["#a5572f", "#2d5d8a", "#2e7d46", "#2a6f8f", "#8c2f39", "#b0772b", "#7a2a2a", "#4a4f57"];
  SHOP_NAMES.forEach((n, i) => tiles.push((g) => shop(g, n, colors[i]!)));
  tiles.forEach((fn, i) => {
    g.save();
    g.translate((i % ATLAS.cols) * T, Math.floor(i / ATLAS.cols) * T);
    g.beginPath();
    g.rect(4, 4, T - 8, T - 6); // margine trasparente: niente sbavature tra riquadri nei mipmap
    g.clip();
    fn(g);
    g.restore();
  });
  return cv;
}

/**
 * Texture dell'atlas: prima quella dell'autore in KTX2 (o PNG), altrimenti quella generata dal codice.
 * Ritorna subito la provvisoria; `onReady` riceve quella definitiva se c'è.
 */
export function loadFacadeAtlas(renderer: THREE.WebGLRenderer, baseUrl: string, onReady: (t: THREE.Texture) => void): THREE.Texture {
  const gen = new THREE.CanvasTexture(drawFacadeAtlas());
  setup(gen, renderer);
  const url = (f: string) => new URL(f, new URL(baseUrl, location.href)).href;
  const tryPng = () => {
    fetch(url("textures/facades.png"), { method: "HEAD" }).then((r) => {
      if (!r.ok || (r.headers.get("content-type") ?? "").includes("text/html")) return;
      new THREE.TextureLoader().load(url("textures/facades.png"), (t) => { setup(t, renderer); onReady(t); });
    }).catch(() => {});
  };
  fetch(url("textures/facades.ktx2"), { method: "HEAD" }).then((r) => {
    // il server di sviluppo risponde con la pagina HTML ai file mancanti
    if (!r.ok || (r.headers.get("content-type") ?? "").includes("text/html")) return tryPng();
    const ktx = new KTX2Loader().setTranscoderPath(url("basis/")).detectSupport(renderer);
    ktx.load(url("textures/facades.ktx2"), (t) => { setup(t, renderer); onReady(t); }, undefined, () => tryPng());
  }).catch(tryPng);
  return gen;
}

function setup(t: THREE.Texture, renderer: THREE.WebGLRenderer): void {
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
}
