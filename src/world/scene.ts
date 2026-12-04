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

export const FOG_NEAR = 250;
export const FOG_FAR = 750;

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
      uniform vec3 top, mid, horizon, sunColor, sunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.07, h));
        c = mix(c, top, smoothstep(0.07, 0.45, h));
        float s = max(dot(d, sunDir), 0.0);
        c += sunColor * (pow(s, 800.0) * 1.2 + pow(s, 60.0) * 0.15);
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

  const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 1, FOG_FAR + 200);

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
