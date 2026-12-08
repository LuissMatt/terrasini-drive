/** HUD in HTML sopra il canvas: tachimetro, via, missione, POI, messaggi. */
export class Hud {
  readonly root = document.createElement("div");
  private readonly speedValue: HTMLElement;
  private readonly speedArc: SVGPathElement;
  private readonly street: HTMLElement;
  private readonly streetName: HTMLElement;
  private readonly zone: HTMLElement;
  private readonly clockIcon: HTMLElement;
  private readonly clockTime: HTMLElement;
  private readonly money: HTMLElement;
  private lastZone = "";
  private lastClock = "";
  private lastMoney = -1;
  private readonly mission: HTMLElement;
  private readonly missionTitle: HTMLElement;
  private readonly missionDetail: HTMLElement;
  private readonly timer: HTMLElement;
  private readonly score: HTMLElement;
  private readonly poiCount: HTMLElement;
  private readonly toasts: HTMLElement;
  readonly menuButton: HTMLButtonElement;
  readonly muteButton: HTMLButtonElement;
  private lastSpeed = -1;
  private lastStreet: string | null = null;
  private lastTimer = "";

  constructor() {
    this.root.className = "hud";
    this.root.innerHTML = `
      <div class="hud-topleft">
        <div class="hud-buttons">
          <button class="hud-menu" aria-label="Menu">☰</button>
          <button class="hud-menu hud-mute" aria-label="Audio (N)" title="Audio (N)">🔊</button>
          <div class="hud-pois" title="Luoghi scoperti">📍 <span></span></div>
        </div>
        <div class="hud-mission hidden">
          <div class="hud-mission-title"></div>
          <div class="hud-mission-detail"></div>
          <div class="hud-mission-row"><span class="hud-timer" title="⏳ tempo per la consegna (parte al ritiro) · ⏱ tempo rimasto"></span><span class="hud-score"></span></div>
        </div>
      </div>
      <div class="hud-street"><div class="hud-street-name"></div><div class="hud-zone"></div></div>
      <div class="hud-topright">
        <div class="hud-clock"><span class="hud-clock-icon">☀</span><span class="hud-clock-time">--:--</span></div>
        <div class="hud-money" title="Guadagni delle consegne"></div>
      </div>
      <div class="hud-speed">
        <svg viewBox="0 0 120 80" aria-hidden="true">
          <path class="hud-speed-bg" d="M 14 70 A 50 50 0 1 1 106 70" />
          <path class="hud-speed-fg" d="M 14 70 A 50 50 0 1 1 106 70" />
        </svg>
        <div class="hud-speed-value">0</div>
        <div class="hud-speed-unit">km/h</div>
      </div>
      <div class="hud-toasts"></div>`;
    const q = <T extends Element>(s: string) => this.root.querySelector(s) as T;
    this.speedValue = q(".hud-speed-value");
    this.speedArc = q(".hud-speed-fg");
    this.street = q(".hud-street");
    this.streetName = q(".hud-street-name");
    this.zone = q(".hud-zone");
    this.clockIcon = q(".hud-clock-icon");
    this.clockTime = q(".hud-clock-time");
    this.money = q(".hud-money");
    this.mission = q(".hud-mission");
    this.missionTitle = q(".hud-mission-title");
    this.missionDetail = q(".hud-mission-detail");
    this.timer = q(".hud-timer");
    this.score = q(".hud-score");
    this.poiCount = q(".hud-pois span");
    this.toasts = q(".hud-toasts");
    this.menuButton = q(".hud-menu");
    this.muteButton = q(".hud-mute");
    document.body.appendChild(this.root);
    const len = this.speedArc.getTotalLength?.() ?? 250;
    this.speedArc.style.strokeDasharray = `${len}`;
    this.arcLength = len;
  }
  private readonly arcLength: number;

  setVisible(v: boolean): void {
    this.root.classList.toggle("hidden", !v);
  }

  setSpeed(kmh: number, max = 60): void {
    const v = Math.round(kmh);
    if (v === this.lastSpeed) return;
    this.lastSpeed = v;
    this.speedValue.textContent = String(v);
    const f = Math.min(1, kmh / max);
    this.speedArc.style.strokeDashoffset = `${this.arcLength * (1 - f)}`;
  }

  setStreet(name: string, zone = ""): void {
    if (name !== this.lastStreet) {
      this.lastStreet = name;
      this.streetName.textContent = name;
      this.streetName.classList.toggle("hidden", !name);
    }
    if (zone !== this.lastZone) {
      this.lastZone = zone;
      this.zone.textContent = zone;
    }
    this.street.classList.toggle("hidden", !name && !zone);
  }

  /** Orologio di gioco (ore 0..24). */
  setClock(hours: number): void {
    const m = Math.floor((((hours % 24) + 24) % 24) * 60);
    const txt = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    if (txt === this.lastClock) return;
    this.lastClock = txt;
    this.clockTime.textContent = txt;
    const h = m / 60;
    this.clockIcon.textContent = h >= 6.3 && h < 19.6 ? "☀" : h >= 5 && h < 21 ? "⛅" : "☾";
  }

  setMoney(text: string, cents: number): void {
    if (cents === this.lastMoney) return;
    this.lastMoney = cents;
    this.money.textContent = text;
  }

  setMuted(m: boolean): void {
    this.muteButton.textContent = m ? "🔇" : "🔊";
    this.muteButton.setAttribute("aria-pressed", String(m));
  }

  setPois(found: number, total: number): void {
    this.poiCount.textContent = `${found}/${total}`;
  }

  setMission(m: { title: string; detail: string; timer?: string; urgent?: boolean; score: string } | null): void {
    this.mission.classList.toggle("hidden", !m);
    if (!m) return;
    this.missionTitle.textContent = m.title;
    this.missionDetail.textContent = m.detail;
    const t = m.timer ?? "";
    if (t !== this.lastTimer) {
      this.timer.textContent = t;
      this.lastTimer = t;
    }
    this.timer.classList.toggle("urgent", !!m.urgent);
    this.score.textContent = m.score;
  }

  /** Messaggio temporaneo al centro dello schermo. */
  toast(title: string, body = "", kind: "info" | "good" | "bad" | "poi" = "info", ms = 3500): void {
    const el = document.createElement("div");
    el.className = `hud-toast ${kind}`;
    const h = document.createElement("strong");
    h.textContent = title;
    el.appendChild(h);
    if (body) {
      const p = document.createElement("span");
      p.textContent = body;
      el.appendChild(p);
    }
    this.toasts.appendChild(el);
    // massimo tre messaggi insieme
    while (this.toasts.children.length > 3) this.toasts.firstElementChild?.remove();
    setTimeout(() => el.classList.add("out"), ms);
    setTimeout(() => el.remove(), ms + 500);
  }
}

export const formatTime = (s: number): string => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
