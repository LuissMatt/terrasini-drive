import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { VEHICLE } from "../../config/vehicle";

export interface VehicleModel {
  /** Radice: posizione e direzione (rotation.y). Il modello guarda verso +z. */
  root: THREE.Group;
  /** Corpo: riceve il rollio. */
  body: THREE.Group;
  frontWheel: THREE.Object3D;
  /** Forcella anteriore: ruota con lo sterzo. */
  fork: THREE.Group;
  rearWheels: THREE.Object3D[];
}

/** Motocarro a tre ruote fatto di primitive: cabina davanti, cassone dietro. */
export function buildVehicleModel(): VehicleModel {
  const root = new THREE.Group();
  root.name = "vehicle";
  const body = new THREE.Group();
  root.add(body);

  // Tutte le parti fisse sono box colorati per vertice e unite in una sola mesh (1 draw call).
  const parts: THREE.BufferGeometry[] = [];
  const tmp = new THREE.Color();
  const box = (w: number, h: number, d: number, hex: string, x: number, y: number, z: number, emissive = 1) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    tmp.set(hex).multiplyScalar(emissive);
    const n = g.getAttribute("position").count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([tmp.r, tmp.g, tmp.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.deleteAttribute("uv");
    parts.push(g);
  };
  const paint = "#3d8fd6", paintDark = "#2b6ea8", glass = "#a9d8ea", black = "#2a2a2a", wood = "#b5834c", chrome = "#d8d8d0";

  const r = VEHICLE.wheelRadius;
  const W = VEHICLE.width;
  // telaio
  box(0.5, 0.12, 2.6, black, 0, r + 0.08, -0.1);
  // cabina (davanti, z positivo)
  box(1.25, 1.05, 1.0, paint, 0, r + 0.75, 0.95);
  box(1.25, 0.12, 1.05, paintDark, 0, r + 1.33, 0.95); // tetto
  box(1.1, 0.5, 0.04, glass, 0, r + 1.0, 1.46); // parabrezza
  box(0.04, 0.42, 0.6, glass, 0.63, r + 1.0, 0.95);
  box(0.04, 0.42, 0.6, glass, -0.63, r + 1.0, 0.95);
  box(0.18, 0.12, 0.05, "#fff6d0", 0, r + 0.55, 1.47, 1.6); // faro
  box(1.3, 0.1, 0.12, chrome, 0, r + 0.25, 1.46); // paraurti
  // cassone (dietro)
  box(W, 0.1, 1.6, wood, 0, r + 0.42, -0.75);
  box(W, 0.4, 0.06, paintDark, 0, r + 0.67, -1.53);
  box(0.06, 0.4, 1.6, paintDark, W / 2 - 0.03, r + 0.67, -0.75);
  box(0.06, 0.4, 1.6, paintDark, -W / 2 + 0.03, r + 0.67, -0.75);
  box(W, 0.4, 0.06, paintDark, 0, r + 0.67, 0.04);
  // un paio di cassette nel cassone
  box(0.5, 0.35, 0.45, "#d2a85f", 0.3, r + 0.65, -0.6);
  box(0.45, 0.3, 0.4, "#7aa35a", -0.3, r + 0.62, -1.1);

  const shell = new THREE.Mesh(mergeGeometries(parts)!, new THREE.MeshLambertMaterial({ vertexColors: true }));
  shell.castShadow = true;
  shell.name = "shell";
  body.add(shell);
  for (const g of parts) g.dispose();

  const tyreMat = new THREE.MeshLambertMaterial({ color: black });
  const hubMat = new THREE.MeshLambertMaterial({ color: chrome });
  const wheelGeo = new THREE.CylinderGeometry(r, r, 0.22, 12).rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(r * 0.45, r * 0.45, 0.24, 8).rotateZ(Math.PI / 2);
  const makeWheel = () => {
    const g = new THREE.Group();
    const tyre = new THREE.Mesh(wheelGeo, tyreMat);
    tyre.castShadow = true;
    g.add(tyre, new THREE.Mesh(hubGeo, hubMat));
    return g;
  };

  const fork = new THREE.Group();
  fork.position.set(0, r, 1.25);
  const frontWheel = makeWheel();
  fork.add(frontWheel);
  body.add(fork);

  const rearWheels = [-1, 1].map((s) => {
    const w = makeWheel();
    w.position.set(s * (W / 2 - 0.08), r, -0.7);
    body.add(w);
    return w;
  });

  // macchia d'ombra morbida sotto il veicolo (su tutti i preset, anche senza ombre proiettate)
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 3.6).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
    map: blobTexture(), transparent: true, depthWrite: false, opacity: 0.6,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  }));
  blob.position.set(0, 0.28, 0.05);
  blob.renderOrder = 2;
  blob.name = "blob-shadow";
  root.add(blob);

  return { root, body, frontWheel, fork, rearWheels };
}

/** Gradiente radiale scuro → trasparente, un po' allungato. */
function blobTexture(): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 64;
  const g = cv.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  grad.addColorStop(0, "rgba(20,16,10,0.85)");
  grad.addColorStop(0.55, "rgba(20,16,10,0.5)");
  grad.addColorStop(1, "rgba(20,16,10,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
