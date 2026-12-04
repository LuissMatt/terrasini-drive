import type { DriveInput } from "../vehicle/physics";

export type Action = "camera" | "map" | "horn";

/**
 * Stato dei comandi, alimentato da tastiera e pulsanti touch.
 * PC: frecce/WASD, Spazio freno a mano, H clacson, C telecamera, M mappa.
 */
export class Input implements DriveInput {
  throttle = false;
  brake = false;
  left = false;
  right = false;
  handbrake = false;
  horn = false;

  private readonly keys = new Set<string>();
  /** Sorgenti touch attive per ciascun comando (più dita possono premere lo stesso tasto). */
  private readonly touch = new Map<keyof Input, number>();
  private readonly listeners: ((a: Action) => void)[] = [];

  constructor() {
    addEventListener("keydown", (e) => {
      if (e.repeat) return;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === "KeyC") this.emit("camera");
      if (e.code === "KeyM") this.emit("map");
      if (e.code === "KeyH") this.emit("horn");
      this.refresh();
    });
    addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      this.refresh();
    });
    // finestra che perde il focus: rilascia tutto
    addEventListener("blur", () => {
      this.keys.clear();
      this.touch.clear();
      this.refresh();
    });
  }

  onAction(fn: (a: Action) => void): void {
    this.listeners.push(fn);
  }

  emit(a: Action): void {
    for (const fn of this.listeners) fn(a);
  }

  /** Pressione/rilascio da un controllo touch. */
  setTouch(control: "throttle" | "brake" | "left" | "right" | "handbrake" | "horn", down: boolean): void {
    const n = Math.max(0, (this.touch.get(control) ?? 0) + (down ? 1 : -1));
    if (n) this.touch.set(control, n);
    else this.touch.delete(control);
    if (control === "horn" && down) this.emit("horn");
    this.refresh();
  }

  private refresh(): void {
    const k = (...codes: string[]) => codes.some((c) => this.keys.has(c));
    const t = (c: keyof Input) => (this.touch.get(c) ?? 0) > 0;
    this.throttle = k("KeyW", "ArrowUp") || t("throttle");
    this.brake = k("KeyS", "ArrowDown") || t("brake");
    this.left = k("KeyA", "ArrowLeft") || t("left");
    this.right = k("KeyD", "ArrowRight") || t("right");
    this.handbrake = k("Space") || t("handbrake");
    this.horn = k("KeyH") || t("horn");
  }
}
