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
function skyDome(sunDir: THREE.Vector3): THREE.Mesh {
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
        c = mix(c, vec3(1.6, 1.45, 1.2), disc);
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
  scene.add(new THREE.HemisphereLight(COLORS.hemiSky, COLORS.hemiGround, 1.1));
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
  scene.add(skyDome(SUN_OFFSET.clone().normalize()));

  addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  });

  let ground = (_x: number, _z: number) => 0;
  return {
    renderer, scene, camera, sun, isMobile, shadows,
    setGround(fn) { ground = fn; },
    followSun(x, z) {
      // passi da 20 m per evitare lo "sfarfallio" delle ombre quando ci si muove
      const sx = Math.round(x / 20) * 20, sz = Math.round(z / 20) * 20;
      const sy = Math.round(ground(sx, sz));
      sun.target.position.set(sx, sy, sz);
      sun.position.set(sx + SUN_OFFSET.x, sy + SUN_OFFSET.y, sz + SUN_OFFSET.z);
    },
  };
}
