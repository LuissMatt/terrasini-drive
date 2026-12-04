import * as THREE from "three";
import { GeometryBuilder, ribbonOutline } from "./geom";
import { AREA_COLORS, AREA_LAYER, COLORS, color } from "./palette";
import type { CityData, Line, Ring } from "./types";

/** Di quanto si prolungano verso l'esterno, oltre il bbox, il mare e il terreno. */
const EXTEND = 4000;
const SEA_Y = 0.02;

/** Texture procedurale di increspature (bianca con variazioni chiare/scure). */
function waveTexture(): THREE.CanvasTexture {
  const size = 256;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#e6e6e6";
  g.fillRect(0, 0, size, size);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 160; i++) {
    const x = rnd() * size, y = rnd() * size, w = 10 + rnd() * 40;
    g.strokeStyle = rnd() < 0.6 ? "rgba(255,255,255,0.55)" : "rgba(170,170,170,0.35)";
    g.lineWidth = 1 + rnd() * 2;
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      g.beginPath();
      g.moveTo(x + ox - w / 2, y + oy);
      g.quadraticCurveTo(x + ox, y + oy - 3, x + ox + w / 2, y + oy);
      g.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Sposta verso l'esterno i vertici che stanno sul bordo del bbox, così il mare continua oltre. */
export function extendRing(r: Ring, b: CityData["meta"]["bounds"]): Ring {
  const e = 0.25;
  return r.map(([x, z]) => [
    Math.abs(x - b.minX) < e ? x - EXTEND : Math.abs(x - b.maxX) < e ? x + EXTEND : x,
    Math.abs(z - b.minZ) < e ? z - EXTEND : Math.abs(z - b.maxZ) < e ? z + EXTEND : z,
  ]);
}

/** Altezza dei pontili: bassa, così il veicolo ci sale senza "affondare". */
const PIER_HEIGHT = 0.12;

/** Contorno di un molo/frangiflutti lineare. */
export function breakwaterOutline(l: Line): Ring {
  return ribbonOutline(l.points, l.kind === "breakwater" ? 7 : 4);
}

export interface Environment {
  group: THREE.Group;
  update(dt: number): void;
}

/** Terreno, mare, aree (spiagge, parchi, piazze…), moli e scogliere. Pochi oggetti: non vanno a chunk. */
export function buildEnvironment(city: CityData): Environment {
  const group = new THREE.Group();
  group.name = "environment";
  const b = city.meta.bounds;

  // Terreno: un grande piano, spinto "indietro" nel depth buffer per stare sotto mare e aree
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(b.maxX - b.minX + EXTEND * 2, b.maxZ - b.minZ + EXTEND * 2).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: COLORS.ground, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }),
  );
  ground.position.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
  ground.receiveShadow = true;
  ground.name = "ground";
  group.add(ground);

  // Mare
  const seaB = new GeometryBuilder(true);
  for (const r of city.sea) seaB.flatPolygon(extendRing(r, b), undefined, SEA_Y, color("#ffffff"), 60);
  for (const a of city.areas) if (a.kind === "water") seaB.flatPolygon(a.outline, a.holes, SEA_Y + 0.03, color("#ffffff"), 60);
  const tex = waveTexture();
  const seaMat = new THREE.MeshLambertMaterial({
    color: COLORS.sea, map: tex, emissive: COLORS.seaDeep, emissiveIntensity: 0.25,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const sea = new THREE.Mesh(seaB.build(), seaMat);
  sea.name = "sea";
  sea.receiveShadow = true;
  group.add(sea);

  // Aree a terra
  const areaB = new GeometryBuilder();
  const areas = city.areas.filter((a) => AREA_COLORS[a.kind] && a.kind !== "water")
    .sort((x, y) => (AREA_LAYER[x.kind] ?? 0) - (AREA_LAYER[y.kind] ?? 0));
  for (const a of areas) {
    areaB.flatPolygon(a.outline, a.holes, 0.03 + (AREA_LAYER[a.kind] ?? 0) * 0.004, color(AREA_COLORS[a.kind]!));
  }
  // Scogliere: fascia di roccia sul terreno
  for (const l of city.lines) if (l.kind === "cliff") areaB.ribbon(l.points, 3, 0.05, color(COLORS.cliff));
  const areaMesh = new THREE.Mesh(areaB.build(), new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  areaMesh.name = "areas";
  areaMesh.receiveShadow = true;
  group.add(areaMesh);

  // Moli e frangiflutti: blocchi bassi estrusi
  const pierB = new GeometryBuilder();
  const pierCol = color(COLORS.pier);
  const pierSide = pierCol.clone().multiplyScalar(0.75);
  // moli e pontili: piani bassi su cui si può guidare; frangiflutti: muri alti (con collisione)
  for (const a of city.areas) if (a.kind === "pier") pierB.prism(a.outline, a.holes, 0, PIER_HEIGHT, pierCol, pierCol, pierSide);
  for (const l of city.lines) {
    if (l.kind === "cliff" || l.points.length < 2) continue;
    pierB.prism(breakwaterOutline(l), undefined, 0, l.kind === "breakwater" ? 2 : PIER_HEIGHT, pierCol, pierCol, pierSide);
  }
  if (pierB.triangleCount) {
    const piers = new THREE.Mesh(pierB.build(), new THREE.MeshLambertMaterial({ vertexColors: true }));
    piers.name = "piers";
    piers.castShadow = piers.receiveShadow = true;
    group.add(piers);
  }

  return {
    group,
    update(dt: number) {
      tex.offset.x += dt * 0.012;
      tex.offset.y += dt * 0.007;
    },
  };
}
