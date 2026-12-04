import { VEHICLE } from "../../config/vehicle";
import type { SurfaceIndex, SurfaceInfo } from "../world/surface";
import type { Vec2 } from "../world/types";
import type { CollisionWorld } from "./collisions";

export interface DriveInput {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  handbrake: boolean;
}

/**
 * Fisica arcade del motocarro: modello "a bicicletta" senza slittamento laterale,
 * con accelerazione, freno/retromarcia, sterzo dipendente dalla velocità,
 * attrito, aderenza ridotta fuori strada e collisioni che fanno scivolare lungo i muri.
 */
export class VehiclePhysics {
  x = 0;
  z = 0;
  /** Direzione: 0 = verso +z; avanti = (sin h, cos h). */
  heading = 0;
  /** Velocità lungo la direzione (m/s, negativa in retromarcia). */
  speed = 0;
  steer = 0;
  roll = 0;
  /** Distanza percorsa dalle ruote (per farle girare). */
  wheelSpin = 0;
  surface: SurfaceInfo = { kind: "road" };
  /** Ultimo urto (intensità 0..1) per effetti/suoni. */
  impact = 0;
  /** Quota e assetto sul terreno: beccheggio (muso in su > 0) e inclinazione laterale (sinistra in su > 0). */
  y = 0;
  pitch = 0;
  bank = 0;

  constructor(private readonly walls: CollisionWorld, private readonly ground: SurfaceIndex) {}

  place(p: Vec2, heading: number): void {
    this.x = p[0];
    this.z = p[1];
    this.heading = heading;
    this.speed = 0;
    this.steer = 0;
    this.settle(1);
  }

  /** Appoggia il veicolo sul terreno: quota media e assetto dai quattro punti di contatto. */
  private settle(k: number): void {
    const V = VEHICLE;
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    // sinistra del veicolo (avanti × alto ha verso destra = -sinistra)
    const lx = Math.cos(this.heading), lz = -Math.sin(this.heading);
    const L = V.length * 0.45, W = V.width * 0.5;
    const g = (dx: number, dz: number) => this.ground.heightAt(this.x + dx, this.z + dz);
    const hf = g(fx * L, fz * L), hb = g(-fx * L, -fz * L), hl = g(lx * W, lz * W), hr = g(-lx * W, -lz * W);
    const y = Math.max((hf + hb + hl + hr) / 4, g(0, 0));
    const pitch = Math.atan2(hf - hb, 2 * L), bank = Math.atan2(hl - hr, 2 * W);
    // smorzato: sui triangoli piatti del terreno l'assetto cambierebbe a scatti
    this.y += (y - this.y) * k;
    if (this.y < y - 0.05) this.y = y - 0.05;
    this.pitch += (pitch - this.pitch) * k;
    this.bank += (bank - this.bank) * k;
  }

  get kmh(): number {
    return Math.abs(this.speed) * 3.6;
  }

  update(input: DriveInput, dt: number): void {
    const V = VEHICLE;
    this.surface = this.ground.at([this.x, this.z]);
    const grip = this.surface.kind === "offroad" ? V.offroadGrip : 1;
    const vmax = V.maxSpeed * grip;

    // ── spinta e freni
    let a = 0;
    const v = this.speed;
    if (input.throttle) {
      if (v < -0.3) a += V.brake; // in retromarcia: l'acceleratore frena
      else a += V.accel * grip * Math.max(0, 1 - (v / vmax) ** 2);
    }
    if (input.brake) {
      if (v > 0.3) a -= V.brake;
      else a -= V.reverseAccel * grip * Math.max(0, 1 + v / V.maxReverse);
    }
    // attriti (sempre opposti al moto)
    // con l'acceleratore premuto la curva di spinta include già gli attriti (arcade):
    // in rilascio il motocarro rallenta per attrito e resistenza dell'aria
    const coasting = !input.throttle && !input.brake;
    const rolling = coasting ? V.rolling * (grip < 1 ? 2.5 : 1) + V.drag * v * v : 0;
    const resist = rolling + (input.handbrake ? V.handbrake : 0);
    // pendenza: la gravità lungo la salita (ridotta, è un gioco)
    a -= 9.81 * Math.sin(this.pitch) * V.slopeGravity;
    // oltre la massima (es. entrando fuori strada) rallenta deciso
    const over = v > vmax ? (v - vmax) * 1.5 : 0;
    let nv = v + a * dt;
    const dec = (resist + over) * dt;
    if (nv > 0) nv = Math.max(0, nv - dec);
    else if (nv < 0) nv = Math.min(0, nv + dec);
    this.speed = nv;

    // ── sterzo: meno angolo ad alta velocità
    const steerIn = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const maxSteer = V.maxSteer / (1 + Math.abs(this.speed) * V.steerSpeedFalloff);
    const target = steerIn * maxSteer;
    const rate = steerIn === 0 ? V.steerReturn : V.steerRate;
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));

    let yawRate = (this.speed / V.wheelbase) * Math.tan(this.steer);
    if (input.handbrake && Math.abs(this.speed) > 3) yawRate *= V.handbrakeYaw;
    yawRate *= 0.75 + 0.25 * grip;

    // ── integrazione a sotto-passi, con collisioni
    const dist = Math.abs(this.speed * dt);
    const steps = Math.max(1, Math.ceil(dist / 0.25));
    const h = dt / steps;
    this.impact = 0;
    for (let i = 0; i < steps; i++) {
      this.heading += yawRate * h;
      const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
      const px = this.x, pz = this.z;
      this.x += fx * this.speed * h;
      this.z += fz * this.speed * h;
      this.collide(fx, fz);
      // mare/acqua e pendii troppo ripidi (scogliere): non si passa
      if (this.ground.at([this.x, this.z]).kind === "blocked" || this.tooSteep(px, pz, this.x, this.z)) this.blockAt(px, pz);
    }
    this.settle(Math.min(1, dt * 14));

    // ── effetti visivi
    const lateral = this.speed * yawRate; // accelerazione laterale (m/s²)
    const targetRoll = Math.max(-V.maxRoll, Math.min(V.maxRoll, lateral * V.rollFactor));
    this.roll += (targetRoll - this.roll) * Math.min(1, dt * 6);
    this.wheelSpin += (this.speed * dt) / V.wheelRadius;
  }

  /** Due cerchi (davanti e dietro) contro i muri degli edifici; la velocità perde la componente contro il muro. */
  private collide(fx: number, fz: number): void {
    const V = VEHICLE;
    for (const s of [V.colliderOffset, -V.colliderOffset]) {
      const p: Vec2 = [this.x + fx * s, this.z + fz * s];
      const c = this.walls.resolveCircle(p, V.colliderRadius);
      if (!c) continue;
      this.x = p[0] - fx * s;
      this.z = p[1] - fz * s;
      const into = -(fx * c.nx + fz * c.nz) * Math.sign(this.speed || 1); // 1 = frontale
      if (into > 0) {
        this.impact = Math.max(this.impact, into * Math.min(1, Math.abs(this.speed) / 10));
        this.speed *= 1 - into * 0.85;
        // allinea leggermente il muso al muro: si scivola lungo il muro invece di fermarsi
        const tx = -c.nz, tz = c.nx;
        const side = fx * tx + fz * tz >= 0 ? 1 : -1;
        const want = Math.atan2(tx * side, tz * side);
        let d = want - this.heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.heading += d * 0.15 * into;
      }
    }
  }

  /** Pendenza oltre il limite tra due punti vicini (in salita o in discesa). */
  private tooSteep(ax: number, az: number, bx: number, bz: number): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    if (d < 1e-4) return false;
    // si guarda un po' avanti (mezzo metro) per non "salire" a piccoli passi
    const ux = (bx - ax) / d, uz = (bz - az) / d;
    const h0 = this.ground.heightAt(ax, az), h1 = this.ground.heightAt(bx + ux * 0.5, bz + uz * 0.5);
    return Math.abs(h1 - h0) / (d + 0.5) > VEHICLE.maxSlope;
  }

  /** Bordo del mare o pendio: torna indietro e prova a scivolare lungo un solo asse. */
  private blockAt(px: number, pz: number): void {
    const nx = this.x, nz = this.z;
    const ok = (x: number, z: number) => this.ground.at([x, z]).kind !== "blocked" && !this.tooSteep(px, pz, x, z);
    if (ok(nx, pz)) { this.z = pz; }
    else if (ok(px, nz)) { this.x = px; }
    else { this.x = px; this.z = pz; }
    this.speed *= 0.9;
  }
}
