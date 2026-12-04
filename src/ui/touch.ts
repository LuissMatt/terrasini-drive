import type { Input } from "./input";

type Control = "throttle" | "brake" | "left" | "right" | "handbrake" | "horn";

/**
 * Comandi touch: a sinistra sterzo (◀ ▶), a destra pedali (freno, acceleratore),
 * in alto clacson e cambio telecamera.
 */
export function createTouchControls(input: Input): HTMLElement {
  const root = document.createElement("div");
  root.className = "touch-controls";
  root.innerHTML = `
    <div class="tc-left">
      <button class="tc-btn tc-steer" data-c="left" aria-label="Sinistra">◀</button>
      <button class="tc-btn tc-steer" data-c="right" aria-label="Destra">▶</button>
    </div>
    <div class="tc-right">
      <button class="tc-btn tc-pedal tc-brake" data-c="brake" aria-label="Freno / retromarcia">FRENO</button>
      <button class="tc-btn tc-pedal tc-gas" data-c="throttle" aria-label="Acceleratore">GAS</button>
    </div>
    <div class="tc-top">
      <button class="tc-btn tc-small" data-c="horn" aria-label="Clacson">📯</button>
      <button class="tc-btn tc-small" data-a="camera" aria-label="Cambia telecamera">🎥</button>
      <button class="tc-btn tc-small" data-a="map" aria-label="Mappa">🗺</button>
    </div>`;

  root.querySelectorAll<HTMLButtonElement>("button[data-c]").forEach((btn) => {
    const c = btn.dataset.c as Control;
    const active = new Set<number>();
    const down = (e: PointerEvent) => {
      e.preventDefault();
      if (active.has(e.pointerId)) return;
      active.add(e.pointerId);
      btn.classList.add("pressed");
      input.setTouch(c, true);
    };
    const up = (e: PointerEvent) => {
      if (!active.delete(e.pointerId)) return;
      if (!active.size) btn.classList.remove("pressed");
      input.setTouch(c, false);
    };
    btn.addEventListener("pointerdown", down);
    btn.addEventListener("pointerup", up);
    btn.addEventListener("pointercancel", up);
    btn.addEventListener("pointerleave", up);
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  });
  root.querySelectorAll<HTMLButtonElement>("button[data-a]").forEach((btn) => {
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      input.emit(btn.dataset.a as "camera" | "map");
    });
  });

  // Al primo tocco: schermo intero e blocco in orizzontale, dove il browser lo permette
  const goFullscreen = () => {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      el.requestFullscreen({ navigationUI: "hide" })
        .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
        .catch(() => { /* non supportato (es. iOS): pazienza */ });
    }
  };
  root.addEventListener("pointerdown", goFullscreen, { once: true });

  document.body.appendChild(root);
  return root;
}
