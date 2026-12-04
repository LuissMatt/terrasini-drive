import * as THREE from "three";
import type { QualityPreset } from "../settings";
import { COLORS } from "./palette";

export interface SceneSetup {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  /** Sposta la zona d'ombra del sole attorno a un punto. */
  followSun(x: number, z: number): void;
  /** Quota del terreno, per centrare le ombre (impostata dopo il caricamento del rilievo). */
  setGround(fn: (x: number, z: number) => number): void;
  isMobile: boolean;
  shadows: boolean;
  /** Ora del giorno (0..24): sole, cielo, luci e foschia. Ritorna quanto è notte (0 giorno … 1 notte). */
  setTime(hours: number): number;
}

/**
 * Ciclo del giorno: colori e intensità a orari chiave, interpolati. Il sole sorge a est (+x), è a sud (+z)
 * a mezzogiorno e tramonta a ovest; di notte la luce "direzionale" è la luna, fredda e debole.
 */
interface Key { h: number; top: string; mid: string; hor: string; horSun: string; sun: string; sunI: number; hemiSky: string; hemiGround: string; hemiI: number; exp: number; night: number }
const DAY: Key[] = [
  { h: 0, top: "#070d1f", mid: "#121c36", hor: "#1f2741", horSun: "#262c46", sun: "#8ea2d6", sunI: 0.8, hemiSky: "#4a5c88", hemiGround: "#2a2530", hemiI: 1.0, exp: 1.1, night: 1 },
  { h: 5, top: "#0d1730", mid: "#2a3354", hor: "#4a4560", horSun: "#6a4a55", sun: "#8ea2d6", sunI: 0.75, hemiSky: "#4f5a80", hemiGround: "#2e262c", hemiI: 0.95, exp: 1.1, night: 1 },
  { h: 6.3, top: "#3a5a8a", mid: "#c69a8a", hor: "#f0b88a", horSun: "#ffa060", sun: "#ffb070", sunI: 1.6, hemiSky: "#a8b4cc", hemiGround: "#8a6a50", hemiI: 0.85, exp: 1.05, night: 0.25 },
  { h: 8, top: "#4a90d0", mid: "#a8cde2", hor: "#e6dccb", horSun: "#f3d8b0", sun: "#fff0d8", sunI: 3.0, hemiSky: "#cfe0f0", hemiGround: "#b8946a", hemiI: 1.05, exp: 1.05, night: 0 },
  { h: 13, top: "#3b88cb", mid: "#a3c9df", hor: "#e6d9c4", horSun: "#f0cfa0", sun: "#fff4e4", sunI: 3.5, hemiSky: "#cfe0f0", hemiGround: "#b8946a", hemiI: 1.15, exp: 1.05, night: 0 },
  { h: 17.3, top: "#3b88cb", mid: "#a3c9df", hor: "#e6d9c4", horSun: "#f0cfa0", sun: "#ffe2b8", sunI: 3.4, hemiSky: "#cfe0f0", hemiGround: "#b8946a", hemiI: 1.1, exp: 1.05, night: 0 },
  { h: 19.3, top: "#34507a", mid: "#d89a78", hor: "#f2a66a", horSun: "#ff8a40", sun: "#ff9a50", sunI: 1.7, hemiSky: "#a0a8c0", hemiGround: "#8a6048", hemiI: 0.8, exp: 1.05, night: 0.3 },
  { h: 20.6, top: "#101c38", mid: "#2a3458", hor: "#4a4560", horSun: "#6a4a50", sun: "#8ea2d6", sunI: 0.75, hemiSky: "#4f5a80", hemiGround: "#2e262c", hemiI: 0.95, exp: 1.1, night: 0.9 },
  { h: 24, top: "#070d1f", mid: "#121c36", hor: "#1f2741", horSun: "#262c46", sun: "#8ea2d6", sunI: 0.8, hemiSky: "#4a5c88", hemiGround: "#2a2530", hemiI: 1.0, exp: 1.1, night: 1 },
];
const MOON_DIR = new THREE.Vector3(0.35, 0.75, -0.55).normalize();

/** Direzione verso il sole all'ora h (di notte: verso la luna). */
export function sunDirAt(h: number, out = new THREE.Vector3()): THREE.Vector3 {
  if (h < 5.6 || h > 20.2) return out.copy(MOON_DIR);
  const a = ((h - 6) / 12) * Math.PI;
  return out.set(Math.cos(a), Math.max(0.12, Math.sin(a) * 0.95), Math.sin(a) * 0.55).normalize();
}

/** Direzione del sole (verso il sole): ovest-sud-ovest, alto ~28° sull'orizzonte. */
export const SUN_DIR = new THREE.Vector3(-0.8, 0.53, 0.28).normalize();

/** Inizio e fine predefiniti della foschia (m); la fine dipende dal preset grafico. */
export const FOG_NEAR = 220;
export const FOG_FAR = 1300;

/**
 * Cupola del cielo: gradiente secondo la direzione dello sguardo (l'orizzonte coincide sempre con quello
 * vero e con il colore della nebbia), più un alone attorno al sole. Segue la camera; disegnata per prima.
 */
function skyDome(sunDir: THREE.Vector3): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      top: { value: new THREE.Color(COLORS.skyTop) },
      mid: { value: new THREE.Color(COLORS.skyMid) },
      horizon: { value: new THREE.Color(COLORS.horizon) },
      horizonSun: { value: new THREE.Color(COLORS.horizonSun) },
      sunColor: { value: new THREE.Color(COLORS.sun) },
      sunDir: { value: sunDir },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 top, mid, horizon, horizonSun, sunColor, sunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        // foschia all'orizzonte più calda dalla parte del sole
        vec2 dh = normalize(d.xz + 1e-5), sh = normalize(sunDir.xz);
        float toward = pow(max(dot(dh, sh), 0.0), 3.0);
        vec3 haze = mix(horizon, horizonSun, toward * 0.45 * (1.0 - smoothstep(0.0, 0.25, h)));
        vec3 c = mix(haze, mid, smoothstep(0.0, 0.12, h));
        c = mix(c, top, smoothstep(0.1, 0.6, h));
        // sole: disco netto con alone caldo
        float s = max(dot(d, sunDir), 0.0);
        float disc = smoothstep(0.99985, 0.99992, s);
        c = mix(c, sunColor * 1.5, disc);
        c += sunColor * (pow(s, 600.0) * 0.6 + pow(s, 40.0) * 0.22 + pow(s, 6.0) * 0.08);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 24, 12), mat);
  dome.name = "sky";
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  dome.onBeforeRender = (_r, _s, cam) => {
    dome.matrixWorld.setPosition(cam.position);
  };
  return dome;
}

export function createScene(canvas: HTMLCanvasElement, opts: { preset: QualityPreset; isMobile: boolean; shadows?: boolean }): SceneSetup {
  const { preset, isMobile } = opts;
  const shadows = opts.shadows ?? preset.shadows;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: preset.antialias, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, preset.maxPixelRatio));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(COLORS.horizon, FOG_NEAR, FOG_FAR);

  const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 1, FOG_FAR + 200);

  // luce di pomeriggio: sole basso (~28°) da ovest-sud-ovest, così le pareti con orientamenti diversi
  // ricevono luce diversa; cielo azzurro sopra e riflesso caldo del suolo sotto (luce emisferica)
  const hemi = new THREE.HemisphereLight(COLORS.hemiSky, COLORS.hemiGround, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(COLORS.sun, 3.4);
  const SUN_OFFSET = SUN_DIR.clone().multiplyScalar(320);
  sun.position.copy(SUN_OFFSET);
  sun.castShadow = shadows;
  if (shadows) {
    sun.shadow.mapSize.set(2048, 2048);
    const s = sun.shadow.camera;
    s.left = -200; s.right = 200; s.top = 200; s.bottom = -200;
    s.near = 10; s.far = 900;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.6;
  }
  scene.add(sun, sun.target);
  const sky = skyDome(SUN_OFFSET.clone().normalize());
  scene.add(sky);
  const fog = scene.fog as THREE.Fog;
  const ca = new THREE.Color(), cb = new THREE.Color();
  const lerpHex = (out: THREE.Color, a: string, b: string, t: number) => out.copy(ca.set(a)).lerp(cb.set(b), t);

  addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  });

  let ground = (_x: number, _z: number) => 0;
  let lastX = 0, lastZ = 0;
  return {
    renderer, scene, camera, sun, isMobile, shadows,
    setGround(fn) { ground = fn; },
    setTime(hours) {
      const h = ((hours % 24) + 24) % 24;
      let i = 1;
      while (i < DAY.length - 1 && DAY[i]!.h < h) i++;
      const A = DAY[i - 1]!, B = DAY[i]!;
      const t = (h - A.h) / (B.h - A.h || 1);
      const u = sky.material.uniforms;
      lerpHex(u.top!.value as THREE.Color, A.top, B.top, t);
      lerpHex(u.mid!.value as THREE.Color, A.mid, B.mid, t);
      lerpHex(u.horizon!.value as THREE.Color, A.hor, B.hor, t);
      lerpHex(u.horizonSun!.value as THREE.Color, A.horSun, B.horSun, t);
      lerpHex(u.sunColor!.value as THREE.Color, A.sun, B.sun, t);
      fog.color.copy(u.horizon!.value as THREE.Color);
      lerpHex(sun.color, A.sun, B.sun, t);
      sun.intensity = A.sunI + (B.sunI - A.sunI) * t;
      lerpHex(hemi.color, A.hemiSky, B.hemiSky, t);
      lerpHex(hemi.groundColor, A.hemiGround, B.hemiGround, t);
      hemi.intensity = A.hemiI + (B.hemiI - A.hemiI) * t;
      renderer.toneMappingExposure = A.exp + (B.exp - A.exp) * t;
      sunDirAt(h, SUN_OFFSET).multiplyScalar(320);
      (u.sunDir!.value as THREE.Vector3).copy(SUN_OFFSET).normalize();
      this.followSun(lastX, lastZ);
      return A.night + (B.night - A.night) * t;
    },
    followSun(x, z) {
      lastX = x; lastZ = z;
      // passi da 20 m per evitare lo "sfarfallio" delle ombre quando ci si muove
      const sx = Math.round(x / 20) * 20, sz = Math.round(z / 20) * 20;
      const sy = Math.round(ground(sx, sz));
      sun.target.position.set(sx, sy, sz);
      sun.position.set(sx + SUN_OFFSET.x, sy + SUN_OFFSET.y, sz + SUN_OFFSET.z);
    },
  };
}
