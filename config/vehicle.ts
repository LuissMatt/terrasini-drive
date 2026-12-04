/** Parametri del motocarro (fisica arcade). Unità: metri, secondi, radianti. */
export const VEHICLE = {
  /** Velocità massima in avanti: 60 km/h. */
  maxSpeed: 60 / 3.6,
  maxReverse: 15 / 3.6,
  /** Accelerazione a bassa velocità (cala avvicinandosi alla massima). */
  accel: 4.2,
  brake: 10,
  reverseAccel: 2.5,
  /** Attrito di rotolamento (m/s²) e resistenza aerodinamica (× v²). */
  rolling: 0.7,
  drag: 0.012,
  handbrake: 7,

  /** Sterzo massimo da fermo; si riduce con la velocità. */
  maxSteer: 0.62,
  steerSpeedFalloff: 0.11,
  steerRate: 3.2,
  steerReturn: 5,
  wheelbase: 1.9,
  /** Moltiplicatore della rotazione con il freno a mano tirato (derapata arcade). */
  handbrakeYaw: 1.6,

  /** Fuori strada: aderenza ridotta del 40%. */
  offroadGrip: 0.6,

  /** Rollio in curva (rad per m/s² di accelerazione laterale), con limite. */
  rollFactor: 0.018,
  maxRoll: 0.13,

  /** Pendenze: quota della gravità che frena in salita/spinge in discesa, e pendenza massima (tan, ~35°). */
  slopeGravity: 0.6,
  maxSlope: 0.7,

  /** Collisione: due cerchi lungo l'asse del veicolo. */
  colliderRadius: 0.75,
  colliderOffset: 0.75,

  /** Dimensioni del modello. */
  length: 3.1,
  width: 1.45,
  wheelRadius: 0.3,
};
