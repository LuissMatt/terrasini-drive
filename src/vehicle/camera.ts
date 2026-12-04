import * as THREE from "three";
import type { VehiclePhysics } from "./physics";

export type CameraMode = "near" | "far" | "top";
const MODES: CameraMode[] = ["near", "far", "top"];

const PRESETS: Record<CameraMode, { back: number; up: number; lookAhead: number; lookUp: number; stiffness: number }> = {
  near: { back: 6.5, up: 2.8, lookAhead: 4, lookUp: 1.2, stiffness: 5 },
  far: { back: 13, up: 6, lookAhead: 6, lookUp: 1, stiffness: 4 },
  top: { back: 0.01, up: 70, lookAhead: 8, lookUp: 0, stiffness: 3 },
};

/** Telecamera in terza persona che segue il veicolo con smorzamento. */
export class FollowCamera {
  mode: CameraMode = "near";
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private initialized = false;
  /** Direzione "di inseguimento", smorzata separatamente (in retromarcia non si gira di colpo). */
  private chaseHeading = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly ground: (x: number, z: number) => number = () => 0) {}

  cycle(): CameraMode {
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]!;
    return this.mode;
  }

  update(v: VehiclePhysics, dt: number): void {
    const p = PRESETS[this.mode];
    // segue la direzione del muso, con un po' di ritardo
    let dh = v.heading - this.chaseHeading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    this.chaseHeading += dh * Math.min(1, dt * 3.5);
    const fx = Math.sin(this.chaseHeading), fz = Math.cos(this.chaseHeading);

    const back = p.back + Math.abs(v.speed) * (this.mode === "top" ? 0.6 : 0.08);
    const target = this.tmp.set(v.x - fx * back, v.y + p.up, v.z - fz * back);
    const lookTarget = new THREE.Vector3(v.x + fx * p.lookAhead, v.y + p.lookUp, v.z + fz * p.lookAhead);
    if (!this.initialized) {
      this.pos.copy(target);
      this.look.copy(lookTarget);
      this.chaseHeading = v.heading;
      this.initialized = true;
    }
    const k = 1 - Math.exp(-p.stiffness * dt);
    this.pos.lerp(target, k);
    this.look.lerp(lookTarget, Math.min(1, k * 2));
    // mai sotto il terreno (in discesa o dietro un dosso)
    const floor = this.ground(this.pos.x, this.pos.z) + 1.2;
    if (this.pos.y < floor) this.pos.y = floor;
    this.camera.position.copy(this.pos);
    if (this.mode === "top") {
      // vista dall'alto con il nord in alto: più leggibile della rotazione col veicolo
      this.camera.up.set(0, 0, -1);
    } else {
      this.camera.up.set(0, 1, 0);
    }
    this.camera.lookAt(this.look);
  }
}
