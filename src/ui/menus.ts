import type { CityMeta } from "../world/types";

export interface MenuStats {
  bestDelivery: number;
  bestSession: number;
  deliveries: number;
  discovered: number;
  totalPois: number;
}

type Screen = "main" | "controls" | "credits";

/** Schermata iniziale / pausa con "Gioca", "Comandi", "Crediti". */
export class Menu {
  readonly el = document.createElement("div");
  private screen: Screen = "main";
  private started = false;
  open = true;

  constructor(
    private readonly meta: CityMeta,
    private readonly onPlay: () => void,
    private stats: () => MenuStats,
    /** Preset grafico: etichetta attuale e passaggio al successivo. */
    private readonly graphics?: { label: () => string; next: () => void },
  ) {
    this.el.className = "menu";
    document.body.appendChild(this.el);
    this.render();
    addEventListener("keydown", (e) => {
      if (e.code === "Escape" || e.code === "KeyP") {
        if (this.open && this.started) this.play();
        else if (!this.open) this.show();
      } else if (this.open && this.screen === "main" && (e.code === "Enter" || e.code === "Space")) {
        e.preventDefault();
        this.play();
      }
    });
  }

  show(screen: Screen = "main"): void {
    this.open = true;
    this.screen = screen;
    this.el.classList.remove("hidden");
    this.render();
  }

  private play(): void {
    this.open = false;
    this.started = true;
    this.el.classList.add("hidden");
    this.onPlay();
  }

  private render(): void {
    const s = this.stats();
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    let body = "";
    if (this.screen === "main") {
      body = `
        <h1>${esc(this.meta.name)} <span>Drive</span></h1>
        <p class="menu-sub">Consegne in motocarro per le strade vere di ${esc(this.meta.name)}</p>
        <div class="menu-buttons">
          <button data-go="play" class="primary">${this.started ? "Riprendi" : "Gioca"}</button>
          <button data-go="controls">Comandi</button>
          <button data-go="credits">Crediti</button>
          ${this.graphics ? `<button data-go="graphics" class="small" title="Cambia la qualità grafica (ricarica la pagina)">Grafica: ${esc(this.graphics.label())}</button>` : ""}
        </div>
        <dl class="menu-stats">
          <div><dt>Record consegna</dt><dd>${s.bestDelivery}</dd></div>
          <div><dt>Record partita</dt><dd>${s.bestSession}</dd></div>
          <div><dt>Consegne</dt><dd>${s.deliveries}</dd></div>
          <div><dt>Luoghi scoperti</dt><dd>${s.discovered}/${s.totalPois}</dd></div>
        </dl>`;
    } else if (this.screen === "controls") {
      body = `
        <h2>Comandi</h2>
        <div class="menu-cols">
          <div>
            <h3>Tastiera</h3>
            <ul>
              <li><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> o frecce — guida</li>
              <li><kbd>S</kbd> / <kbd>↓</kbd> da fermo — retromarcia</li>
              <li><kbd>Spazio</kbd> — freno a mano</li>
              <li><kbd>H</kbd> — clacson</li>
              <li><kbd>C</kbd> — cambia telecamera</li>
              <li><kbd>M</kbd> — mappa grande</li>
              <li><kbd>N</kbd> — audio sì/no</li>
              <li><kbd>Esc</kbd> / <kbd>P</kbd> — pausa</li>
            </ul>
          </div>
          <div>
            <h3>Touch</h3>
            <ul>
              <li><b>◀ ▶</b> — sterzo</li>
              <li><b>GAS</b> / <b>FRENO</b> — pedali (FRENO da fermo: retromarcia)</li>
              <li>📯 clacson · 🎥 telecamera · 🗺 mappa</li>
            </ul>
            <h3>Come si gioca</h3>
            <p>Vai al punto <b class="c-pickup">giallo</b> per ritirare il carico, poi portalo al punto <b class="c-deliver">verde</b> prima che scada il tempo. Avvicinati ai luoghi della città per scoprirli.</p>
          </div>
        </div>
        <div class="menu-buttons"><button data-go="main">Indietro</button></div>`;
    } else {
      const credits = this.meta.credits.map((c) =>
        `<li><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.text)}</a></li>`).join("");
      body = `
        <h2>Crediti</h2>
        <p>Strade, edifici, costa, rilievo e luoghi di ${esc(this.meta.name)} provengono dai dati aperti:</p>
        <ul class="menu-credits">${credits}</ul>
        <p>Grafica 3D generata nel codice con <a href="https://threejs.org" target="_blank" rel="noopener">three.js</a>; suoni sintetizzati con Web Audio. Nessun asset esterno.</p>
        <div class="menu-buttons"><button data-go="main">Indietro</button></div>`;
    }
    this.el.innerHTML = `<div class="menu-card">${body}</div>`;
    this.el.querySelectorAll<HTMLButtonElement>("button[data-go]").forEach((b) => {
      b.addEventListener("click", () => {
        const go = b.dataset.go!;
        if (go === "play") this.play();
        else if (go === "graphics") this.graphics?.next();
        else { this.screen = go as Screen; this.render(); }
      });
    });
  }
}
