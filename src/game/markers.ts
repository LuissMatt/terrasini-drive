import * as THREE from "three";
import type { Vec2 } from "../world/types";

const PICKUP = new THREE.Color("#ffb627");
const DELIVER = new THREE.Color("#3ddc84");

/**
 * Indicatori 3D della missione: una colonna di luce sull'obiettivo e
 * una freccia sopra il veicolo che indica la direzione del percorso.
 */
export class MissionMarkers {
  readonly group = new THREE.Group();
  private readonly beam: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly arrow: THREE.Group;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly arrowMat: THREE.MeshLambertMaterial;
  private t = 0;

  constructor(stopRadius: number) {
    this.group.name = "mission-markers";
    this.beamMat = new THREE.MeshBasicMaterial({ color: PICKUP, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 60, 16, 1, true).translate(0, 30, 0), this.beamMat);
    this.ringMat = new THREE.MeshBasicMaterial({ color: PICKUP, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(stopRadius - 0.6, stopRadius, 40).rotateX(-Math.PI / 2), this.ringMat);
    this.ring.position.y = 0.25;

    this.arrowMat = new THREE.MeshLambertMaterial({ color: PICKUP, emissive: PICKUP, emissiveIntensity: 0.5 });
    this.arrow = new THREE.Group();
    // freccia piatta (estrusa), che punta verso +z ed è inclinata verso la telecamera
    const shape = new THREE.Shape();
    shape.moveTo(0, 1.1);
    shape.lineTo(0.75, 0.2);
    shape.lineTo(0.28, 0.2);
    shape.lineTo(0.28, -0.8);
    shape.lineTo(-0.28, -0.8);
    shape.lineTo(-0.28, 0.2);
    shape.lineTo(-0.75, 0.2);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.18, bevelEnabled: false });
    geo.translate(0, 0, -0.09);
    geo.rotateX(Math.PI / 2); // dal piano XY al piano XZ: (x, y, z) → (x, -z, y), la punta (y+) diventa z+
    const mesh = new THREE.Mesh(geo, this.arrowMat);
    mesh.rotation.x = -0.45; // punta un po' in alto: la faccia guarda verso la telecamera, dietro e sopra
    this.arrow.add(mesh);
    this.group.add(this.beam, this.ring, this.arrow);
    this.hide();
  }

  hide(): void {
    this.group.visible = false;
  }

  update(dt: number, target: Vec2 | null, kind: "pickup" | "deliver", vehicle: Vec2, ahead: Vec2 | null, targetY = 0, vehicleY = 0): void {
    if (!target) { this.hide(); return; }
    this.group.visible = true;
    this.t += dt;
    const c = kind === "pickup" ? PICKUP : DELIVER;
    this.beamMat.color.copy(c);
    this.ringMat.color.copy(c);
    this.arrowMat.color.copy(c);
    this.arrowMat.emissive.copy(c);
    this.beam.position.set(target[0], targetY, target[1]);
    this.ring.position.set(target[0], targetY + 0.25, target[1]);
    this.beamMat.opacity = 0.25 + 0.12 * Math.sin(this.t * 3);
    const s = 1 + 0.06 * Math.sin(this.t * 4);
    this.ring.scale.set(s, 1, s);

    // freccia sopra il veicolo, nascosta quando si è quasi arrivati
    const dist = Math.hypot(target[0] - vehicle[0], target[1] - vehicle[1]);
    this.arrow.visible = dist > 15;
    const aim = ahead ?? target;
    this.arrow.position.set(vehicle[0], vehicleY + 3.2 + 0.15 * Math.sin(this.t * 3), vehicle[1]);
    this.arrow.rotation.y = Math.atan2(aim[0] - vehicle[0], aim[1] - vehicle[1]);
  }
}
