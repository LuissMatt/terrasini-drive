/**
 * Rumore procedurale in GLSL, condiviso dagli shader (grana di asfalto, intonaco, terreno).
 * Valori stabili nello spazio del mondo: niente texture da scaricare.
 */
export const NOISE_GLSL = /* glsl */ `
float n_hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// value noise 0..1
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(n_hash(i), n_hash(i + vec2(1.0, 0.0)), u.x),
             mix(n_hash(i + vec2(0.0, 1.0)), n_hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// due ottave, 0..1
float fbm2(vec2 p) {
  return vnoise(p) * 0.65 + vnoise(p * 2.13 + 17.0) * 0.35;
}
// rettangolo [lo, hi] con bordi sfumati di w (antialias dei dettagli disegnati nello shader)
float band(float lo, float hi, float x, float w) {
  return smoothstep(lo - w, lo + w, x) * (1.0 - smoothstep(hi - w, hi + w, x));
}
`;

/** Quanto è notte (0..1), condiviso dai materiali che si accendono col buio (finestre, lampioni). */
export const NIGHT = { value: 0 };
