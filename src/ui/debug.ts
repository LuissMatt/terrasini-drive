import * as THREE from "three";
import type { ChunkManager } from "../world/chunks";

export const DEBUG = new URLSearchParams(location.search).has("debug");

/**
 * Strumenti di debug (attivi con ?debug nell'URL):
 * contatore fps / draw call, F = wireframe, B = bordi dei chunk.
 */
export class DebugOverlay {
  private readonly el = document.createElement("div");
  private frames = 0;
  private acc = 0;
  private fps = 0;
  private readonly borders = new THREE.Group();
  private wireframe = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    private readonly chunks: ChunkManager,
    private readonly chunkSize: number,
  ) {
    this.el.className = "debug-overlay";
    document.body.appendChild(this.el);
    this.borders.visible = false;
    this.borders.name = "debug-chunk-borders";
    scene.add(this.borders);

    chunks.onChange((c, added) => {
      const name = `border_${c.ref.key}`;
      if (!added) {
        const o = this.borders.getObjectByName(name);
        if (o instanceof THREE.LineSegments) { this.borders.remove(o); o.geometry.dispose(); }
        return;
      }
      this.borders.add(this.chunkBorder(c.ref.cx, c.ref.cz, name));
    });

    addEventListener("keydown", (e) => {
      if (e.code === "KeyF") {
        this.wireframe = !this.wireframe;
        chunks.setWireframe(this.wireframe);
      } else if (e.code === "KeyB") {
        this.borders.visible = !this.borders.visible;
      }
    });
  }

  private readonly borderMat = new THREE.LineBasicMaterial({ color: 0xff3355, fog: false });
  private chunkBorder(cx: number, cz: number, name: string): THREE.LineSegments {
    const cs = this.chunkSize;
    const x0 = cx * cs, z0 = cz * cs, x1 = x0 + cs, z1 = z0 + cs, y = 1, h = 30;
    const p = [
      x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0,
      x0, 0, z0, x0, h, z0,
    ];
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    const l = new THREE.LineSegments(g, this.borderMat);
    l.name = name;
    return l;
  }
  /** Da chiamare dopo renderer.render(). */
  update(dt: number, extra = ""): void {
    this.frames++;
    this.acc += dt;
    if (this.acc >= 0.5 || this.fps === 0) {
      this.fps = this.frames / this.acc;
      this.frames = 0;
      this.acc = 0;
      const i = this.renderer.info;
      this.el.textContent =
        `${this.fps.toFixed(0)} fps · ${i.render.calls} draw call · ${(i.render.triangles / 1000).toFixed(0)}k tri\n` +
        `chunk caricati: ${this.chunks.loaded.size} · geometrie: ${i.memory.geometries}\n` +
        `[F] wireframe  [B] bordi chunk` + (extra ? `\n${extra}` : "");
    }
  }
}
