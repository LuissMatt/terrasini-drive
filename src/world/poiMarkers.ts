import * as THREE from "three";
import type { Poi } from "./types";

/** Etichette 3D (sprite) sopra i POI. */
export function buildPoiMarkers(pois: Poi[], ground: (x: number, z: number) => number = () => 0, height = 28): THREE.Group {
  const group = new THREE.Group();
  group.name = "poi-markers";
  for (const p of pois) {
    const cv = document.createElement("canvas");
    const g = cv.getContext("2d")!;
    const font = "600 44px system-ui, sans-serif";
    g.font = font;
    const w = Math.ceil(g.measureText(p.name).width) + 48;
    cv.width = w;
    cv.height = 76;
    g.font = font;
    g.fillStyle = "rgba(255,250,240,0.92)";
    g.beginPath();
    g.roundRect(2, 2, w - 4, 72, 30);
    g.fill();
    g.strokeStyle = "#c2553a";
    g.lineWidth = 4;
    g.stroke();
    g.fillStyle = "#3a2a1c";
    g.textBaseline = "middle";
    g.fillText(p.name, 24, 40);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    // dimensione fissa sullo schermo (sizeAttenuation: false): l'altezza è una frazione del viewport
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, sizeAttenuation: false, fog: false }));
    const h = 0.045;
    sprite.scale.set((cv.width / cv.height) * h, h, 1);
    sprite.position.set(p.pos[0], ground(p.pos[0], p.pos[1]) + height, p.pos[1]);
    sprite.center.set(0.5, 0);
    sprite.userData.poi = p.id;
    group.add(sprite);
  }
  return group;
}

/** Nasconde le etichette troppo vicine alla camera (coprirebbero la scena). */
export function updatePoiMarkers(group: THREE.Group, camera: THREE.Camera, minDistance = 70): void {
  for (const s of group.children) s.visible = s.position.distanceTo(camera.position) > minDistance;
}
