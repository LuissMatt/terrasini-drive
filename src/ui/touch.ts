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
  // pointerup e non pointerdown: per il tocco è quello che conta come gesto dell'utente per il fullscreen
  root.addEventListener("pointerup", goFullscreen, { once: true });

  document.body.appendChild(root);
  preventBrowserZoom(root);
  return root;
}

/**
 * Su telefono il browser interpreta due dita (es. GAS + sterzo) come un pizzico, e un doppio tocco
 * come zoom: la pagina si ingrandisce e i pedali escono dallo schermo. `user-scalable=no` non basta
 * (iOS lo ignora), quindi si bloccano i gesti a mano e, se uno zoom passa comunque, si torna a scala 1.
 */
function preventBrowserZoom(controls: HTMLElement): void {
  const stop = (e: Event) => { if (e.cancelable) e.preventDefault(); };
  // sui comandi e sul canvas nessun gesto del browser (gli eventi pointer arrivano lo stesso)
  for (const el of [controls, document.getElementById("game")]) {
    el?.addEventListener("touchstart", stop, { passive: false });
    el?.addEventListener("touchmove", stop, { passive: false });
    el?.addEventListener("touchend", stop, { passive: false });
  }
  // ovunque: niente pizzichi a più dita, niente gesti Safari, niente doppio clic/menu contestuale
  document.addEventListener("touchmove", (e) => { if (e.touches.length > 1) stop(e); }, { passive: false });
  for (const t of ["gesturestart", "gesturechange", "gestureend", "dblclick", "contextmenu"]) {
    document.addEventListener(t, stop, { passive: false });
  }
  // rete di sicurezza: se la pagina risulta ingrandita, si riscrive il viewport per riportarla a 1
  const vv = window.visualViewport;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (vv && meta) {
    const base = meta.content;
    vv.addEventListener("resize", () => {
      if (vv.scale > 1.01) {
        meta.content = `${base}, minimum-scale=1`;
        requestAnimationFrame(() => { meta.content = base; });
      }
    });
  }
}
