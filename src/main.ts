import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import "./style.css";
import { Sound } from "./audio/sound";
import { VEHICLE } from "../config/vehicle";
import { DEBUG, DebugOverlay } from "./ui/debug";
import { Input } from "./ui/input";
import { createTouchControls } from "./ui/touch";
import { formatTime, Hud } from "./ui/hud";
import { Menu } from "./ui/menus";
import { BigMap, CityMapImage, Minimap } from "./ui/minimap";
import { MissionMarkers } from "./game/markers";
import { MissionManager, STOP_RADIUS } from "./game/missions";
import { PoiTracker } from "./game/pois";
import { RoadGraph } from "./game/route";
import { deliveryPay, formatEuro, loadSave, writeSave } from "./game/state";
import { FollowCamera } from "./vehicle/camera";
import { CollisionWorld } from "./vehicle/collisions";
import { buildVehicleModel } from "./vehicle/model";
import { VehiclePhysics } from "./vehicle/physics";
import { ChunkManager } from "./world/chunks";
import { CityLoader } from "./world/loader";
import { buildPoiMarkers, updatePoiMarkers } from "./world/poiMarkers";
import { createScene, FOG_FAR, FOG_NEAR } from "./world/scene";
import { detectMobile, loadQuality, PRESETS, QUALITY_ORDER, saveQuality } from "./settings";
import { breakwaterOutline, buildEnvironment, extendRing, PIER_TOP } from "./world/sea";
import { TerrainTiles } from "./world/terrain";
import { Skyline } from "./world/skyline";
import { drawFacadeAtlas, loadFacadeAtlas } from "./world/facadeAtlas";
import { Traffic } from "./game/traffic";
import { NIGHT } from "./world/noise";
import { CENTRO_RADIUS } from "./world/roads";
import { Pedestrians, pedestrianPaths } from "./game/pedestrians";
import {
  balconyRailGeometry, balconySlabGeometry, benchGeometry, billboardGeometry, binGeometry, bushGeometry, flagDeGeometry, flagEuGeometry, flagItGeometry, flagSiGeometry, ficusGeometry, hedgeGeometry, lanternaGeometry, lanternaMuroGeometry, pastoraleGeometry, carGeometry, lamppostGeometry, palmPotGeometry, planterGeometry, poleGeometry, tableGeometry, umbrellaGeometry, vanGeometry, createRailMaterial, DetailManager, lampGeometry, palmGeometry, pineGeometry,
  potGeometry, treeGeometry,
} from "./world/details";
import { SurfaceIndex } from "./world/surface";
import type { CityData, Vec2 } from "./world/types";

const canvas = document.getElementById("game") as HTMLCanvasElement;

function showAtlas(): void {
  const cv = drawFacadeAtlas();
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;inset:0;z-index:50;overflow:auto;background:repeating-conic-gradient(#bbb 0 25%,#ddd 0 50%) 0 0/24px 24px;padding:12px";
  const a = document.createElement("a");
  a.textContent = "Scarica atlas.png (2048 × 1024, 8 × 4 campate da 256 px)";
  a.download = "atlas.png";
  a.href = cv.toDataURL("image/png");
  a.style.cssText = "display:inline-block;margin-bottom:8px;padding:8px 12px;background:#fff;border-radius:8px;font:600 15px system-ui";
  cv.style.cssText = "display:block;max-width:100%";
  box.append(a, cv);
  document.body.appendChild(box);
}
const loading = document.getElementById("loading")!;
const params = new URLSearchParams(location.search);
const ORBIT = params.has("orbit");

/** Punto di partenza: il nodo del grafo stradale più vicino al POI di spawn, orientato lungo la strada. */
function findSpawn(city: CityData): { pos: Vec2; heading: number } {
  const poi = city.pois.find((p) => p.id === city.meta.spawn)?.pos ?? [0, 0];
  let best = 0, bestD = Infinity;
  city.graph.nodes.forEach((n, i) => {
    const d = Math.hypot(n.p[0] - poi[0], n.p[1] - poi[1]);
    if (d < bestD) { bestD = d; best = i; }
  });
  const node = city.graph.nodes[best]!;
  const edge = city.graph.edges.find((e) => e.a === best) ?? city.graph.edges.find((e) => e.b === best);
  let heading = 0;
  if (edge) {
    const pts = edge.a === best ? edge.points : edge.points.slice().reverse();
    const next = pts[1] ?? pts[0]!;
    heading = Math.atan2(next[0] - node.p[0], next[1] - node.p[1]);
  }
  return { pos: node.p, heading };
}

async function start(): Promise<void> {
  const t0 = performance.now();
  const loader = await CityLoader.load("data/");
  const city = loader.city;

  const isMobile = detectMobile();
  const quality = loadQuality(isMobile);
  const preset = PRESETS[quality];
  const setup = createScene(canvas, { preset, isMobile, shadows: params.has("noshadows") ? false : undefined });
  const { renderer, scene, camera } = setup;

  const terrain = await loader.terrain();
  const ground = terrain.at;
  setup.setGround(ground);
  const env = buildEnvironment(city);
  scene.add(env.group);
  // suolo dettagliato vicino (meno lontano su telefono), mesh a bassa risoluzione oltre
  const terrainTiles = new TerrainTiles(terrain, city, {
    tileSize: city.meta.chunkSize,
    radius: ORBIT ? 700 : preset.terrainRadius,
    shadows: setup.shadows,
    metersPerPx: preset.groundMetersPerPx,
  });
  scene.add(terrainTiles.group);

  // campate di facciata: atlas provvisorio generato dal codice, sostituito da quello dell'autore se c'è
  const facadeAtlas: { value: THREE.Texture | null } = { value: null };
  facadeAtlas.value = loadFacadeAtlas(renderer, "./", (t) => { facadeAtlas.value = t; });
  // ?atlas: mostra l'atlas provvisorio delle facciate e permette di scaricarlo come modello
  if (params.has("atlas")) showAtlas();
  const chunks = new ChunkManager(loader, {
    loadRadius: ORBIT ? 900 : 700, unloadMargin: 150, shadows: setup.shadows, ground, facadeDist: preset.facadeDist,
    trees: city.trees ?? [], pois: city.pois, facadeAtlas,
  });
  scene.add(chunks.group);
  chunks.extraMaterials.push(terrainTiles.material);

  // skyline: la città intera a basso dettaglio, oltre il raggio dei chunk
  const skyline = await Skyline.load("data/", ground);
  if (skyline) {
    scene.add(skyline.group);
    chunks.extraMaterials.push(skyline.material);
  }
  /** Gli edifici dettagliati coprono il raggio dei chunk: lì la skyline si nasconde. */
  const hideSkyline = (x: number, z: number) => skyline?.setHidden(x, z, (ORBIT ? 900 : 700) - 60);

  // dettagli in istanze: una draw call per tipo
  const details = new DetailManager();
  details.addKind("balcony", [balconySlabGeometry(), balconyRailGeometry()], [new THREE.MeshLambertMaterial({ vertexColors: true }), createRailMaterial()], preset.detailCap, preset.detailRadius, setup.shadows);
  const lambertVC = new THREE.MeshLambertMaterial({ vertexColors: true });
  // di notte si accendono le lampade dei lampioni (riconosciute dal colore del vetro)
  lambertVC.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = NIGHT;
    const bulb = new THREE.Color("#f6e7b4");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
if (uNight > 0.01 && distance(vColor.rgb, vec3(${bulb.r.toFixed(4)}, ${bulb.g.toFixed(4)}, ${bulb.b.toFixed(4)})) < 0.02) totalEmissiveRadiance += vec3(1.0, 0.8, 0.5) * 2.5 * uNight;`);
  };
  const R = preset.detailRadius;
  details.addKind("lamp", [lampGeometry()], [lambertVC], 300, R * 1.4, setup.shadows);
  details.addKind("pole", [poleGeometry()], [lambertVC], 120, R * 1.6, setup.shadows);
  details.addKind("pastorale", [pastoraleGeometry()], [lambertVC], 80, R * 1.6, setup.shadows);
  details.addKind("ficus", [ficusGeometry()], [lambertVC], 400, R * 1.2, setup.shadows);
  details.addKind("lanterna", [lanternaGeometry()], [lambertVC], 200, R * 1.2, setup.shadows);
  details.addKind("lanterna_muro", [lanternaMuroGeometry()], [lambertVC], 200, R, false);
  details.addKind("bench", [benchGeometry()], [lambertVC], 120, R, false);
  for (const [k, g] of [["flag_it", flagItGeometry()], ["flag_de", flagDeGeometry()], ["flag_eu", flagEuGeometry()], ["flag_si", flagSiGeometry()]] as const)
    details.addKind(k, [g], [lambertVC], 30, R * 1.4, setup.shadows);
  details.addKind("hedge", [hedgeGeometry()], [lambertVC], 300, R * 1.1, setup.shadows);
  details.addKind("billboard", [billboardGeometry()], [lambertVC], 20, R * 1.6, setup.shadows);
  details.addKind("umbrella", [umbrellaGeometry()], [new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })], 200, R * 1.4, setup.shadows);
  details.addKind("planter", [planterGeometry()], [lambertVC], 400, R * 1.1, false);
  details.addKind("table", [tableGeometry()], [lambertVC], 200, R * 0.9, false);
  details.addKind("palmpot", [palmPotGeometry()], [lambertVC], 80, R * 1.2, setup.shadows);
  details.addKind("lamppost", [lamppostGeometry()], [lambertVC], 80, R * 1.4, setup.shadows);
  details.addKind("bush", [bushGeometry()], [lambertVC], 300, R * 1.2, setup.shadows);
  details.addKind("car", [carGeometry()], [lambertVC], 500, R * 1.6, setup.shadows);
  details.addKind("van", [vanGeometry()], [lambertVC], 150, R * 1.4, setup.shadows);
  details.addKind("bin", [binGeometry()], [lambertVC], 150, R * 1.1, false);
  details.addKind("pot", [potGeometry()], [lambertVC], preset.detailCap, R * 0.8, false);
  details.addKind("tree", [treeGeometry()], [lambertVC], 400, 450, setup.shadows);
  details.addKind("pine", [pineGeometry()], [lambertVC], 100, 450, setup.shadows);
  details.addKind("palm", [palmGeometry()], [lambertVC], 100, 450, setup.shadows);
  if (!params.has("nodetails")) scene.add(details.group);
  // pedoni sui marciapiedi dei chunk caricati
  const peds = new Pedestrians(ground, preset.peds, preset.pedRadius);
  if (!params.has("nolife")) scene.add(peds.mesh);
  chunks.onChange((c, added) => {
    if (added) {
      details.setChunk(c.ref.key, c.details);
      peds.setChunk(c.ref.key, pedestrianPaths(c.data.roads, c.data.buildings, ground), c.ref.cx * 1000 + c.ref.cz);
    } else {
      details.removeChunk(c.ref.key);
      peds.removeChunk(c.ref.key);
    }
  });
  let detailX = Infinity, detailZ = Infinity;
  /** Aggiorna le istanze quando ci si è spostati di qualche metro. */
  const updateDetails = (x: number, z: number, force = false) => {
    if (!force && Math.hypot(x - detailX, z - detailZ) < 15) return;
    detailX = x; detailZ = z;
    details.update(x, z);
  };

  // Collisioni: muri degli edifici dei chunk caricati
  const walls = new CollisionWorld();
  chunks.onChange((c, added) => {
    if (added) {
      walls.addChunk(c.ref.key, c.data.buildings);
      walls.addRings(`cars_${c.ref.key}`, c.colliders);
    } else {
      walls.removeChunk(c.ref.key);
      walls.removeChunk(`cars_${c.ref.key}`);
    }
  });
  walls.addRings("breakwaters", city.lines.filter((l) => l.kind === "breakwater").map(breakwaterOutline));
  const surface = new SurfaceIndex(city, city.sea.map((r) => extendRing(r, city.meta.bounds)));
  surface.setGround(ground, PIER_TOP);

  const poiMarkers = buildPoiMarkers(city.pois.filter((p) => p.curated), ground);
  scene.add(poiMarkers);

  const debug = DEBUG ? new DebugOverlay(renderer, scene, chunks, city.meta.chunkSize) : null;
  const fog = scene.fog as THREE.Fog;
  const updateFog = () => {
    // la nebbia si allontana quando la camera sale, così la vista dall'alto resta leggibile
    const lift = Math.max(0, camera.position.y - ground(camera.position.x, camera.position.z) - 20) * 0.9;
    fog.near = FOG_NEAR * (preset.fogFar / FOG_FAR) + lift;
    fog.far = preset.fogFar + lift;
    if (Math.abs(camera.far - (fog.far + 200)) > 20) {
      camera.far = fog.far + 200;
      camera.updateProjectionMatrix();
    }
  };

  const timer = new THREE.Timer();
  const hint = document.querySelector<HTMLElement>(".hint")!;

  if (ORBIT) {
    // ── Telecamera libera (esplorazione / debug)
    const spawn = city.pois.find((p) => p.id === city.meta.spawn)?.pos ?? [0, 0];
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(spawn[0], ground(spawn[0], spawn[1]), spawn[1]);
    camera.position.set(spawn[0] - 160, 140, spawn[1] + 160);
    const cam = params.get("cam")?.split(",").map(Number);
    const look = params.get("look")?.split(",").map(Number);
    if (look?.length === 2) controls.target.set(look[0]!, ground(look[0]!, look[1]!), look[1]!);
    if (cam?.length === 3) camera.position.set(cam[0]!, cam[1]!, cam[2]!);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.minDistance = 15;
    controls.maxDistance = 1200;
    controls.screenSpacePanning = false;
    controls.update();

    terrainTiles.update(controls.target.x, controls.target.z);
    await chunks.update(controls.target.x, controls.target.z);
    loading.classList.add("hidden");
    hint.textContent = "Trascina per ruotare · tasto destro / due dita per spostare · rotella per zoom · WASD per muoversi";
    // ?clean: inquadratura pulita (per immagini di presentazione), senza etichette né suggerimenti
    if (params.has("clean")) {
      scene.remove(poiMarkers);
      hint.remove();
    }

    const keys = new Set<string>();
    addEventListener("keydown", (e) => keys.add(e.code));
    addEventListener("keyup", (e) => keys.delete(e.code));
    const fwd = new THREE.Vector3(), right = new THREE.Vector3(), move = new THREE.Vector3();
    let chunkTimer = 0;
    renderer.setAnimationLoop((time: number) => {
      timer.update(time);
      const dt = Math.min(timer.getDelta(), 0.1);
      move.set(0, 0, 0);
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      fwd.normalize();
      right.crossVectors(fwd, camera.up).normalize();
      if (keys.has("KeyW") || keys.has("ArrowUp")) move.add(fwd);
      if (keys.has("KeyS") || keys.has("ArrowDown")) move.sub(fwd);
      if (keys.has("KeyD") || keys.has("ArrowRight")) move.add(right);
      if (keys.has("KeyA") || keys.has("ArrowLeft")) move.sub(right);
      if (move.lengthSq() > 0) {
        move.normalize().multiplyScalar((40 + camera.position.distanceTo(controls.target) * 0.8) * dt);
        controls.target.add(move);
        camera.position.add(move);
      }
      controls.update();
      chunkTimer -= dt;
      if (chunkTimer <= 0) {
        chunkTimer = 0.3;
        void chunks.update(controls.target.x, controls.target.z);
        terrainTiles.update(controls.target.x, controls.target.z);
        updateDetails(controls.target.x, controls.target.z, true);
      }
      setup.followSun(controls.target.x, controls.target.z);
      hideSkyline(controls.target.x, controls.target.z);
      updateFog();
      env.update(dt);
      updatePoiMarkers(poiMarkers, camera);
      renderer.render(scene, camera);
      debug?.update(dt, `target x ${controls.target.x.toFixed(0)} z ${controls.target.z.toFixed(0)}`);
    });
    console.info(`Terrasini caricata in ${((performance.now() - t0) / 1000).toFixed(2)} s`);
    return;
  }

  // ── Guida
  camera.near = 0.3;
  camera.updateProjectionMatrix();
  // le etichette 3D dei POI servono solo nella vista libera: in gioco si scoprono guidando
  scene.remove(poiMarkers);

  const vehicle = buildVehicleModel();
  scene.add(vehicle.root);
  const physics = new VehiclePhysics(walls, surface);
  const spawn = findSpawn(city);
  // per i test: ?at=x,z,direzioneInGradi
  const at = params.get("at")?.split(",").map(Number);
  if (at && at.length >= 2) physics.place([at[0]!, at[1]!], ((at[2] ?? 0) * Math.PI) / 180);
  else physics.place(spawn.pos, spawn.heading);

  // Mappa: immagine della città, minimappa e mappa grande
  const mapImage = new CityMapImage(city);
  chunks.onChange((c, added) => {
    if (added) mapImage.addBuildings(c.ref.key, c.data.buildings);
  });

  // Stato di gioco
  const save = loadSave();
  const graph = new RoadGraph(city);
  // traffico sul grafo stradale
  const traffic = new Traffic(city, ground, preset.traffic, 150, lambertVC, setup.shadows);
  traffic.setWalls(walls);
  // auto in sosta: il traffico le "sveglia" quando vengono urtate
  for (const c of chunks.loaded.values()) traffic.setParked(c.ref.key, c.details.car ?? null, c.details.van ?? null);
  chunks.onChange((c, added) => traffic.setParked(c.ref.key, added ? c.details.car ?? null : null, added ? c.details.van ?? null : null));
  if (!params.has("nolife")) scene.add(traffic.group);
  const tracker = new PoiTracker(city.pois, save.discovered);
  const missions = new MissionManager(graph, city.pois, graph.nearestNode(spawn.pos));
  const markers = new MissionMarkers(STOP_RADIUS);
  scene.add(markers.group);

  const hud = new Hud();
  const touchMode = isMobile || params.has("touch");
  // sui telefoni in orizzontale lo schermo è basso: la minimappa sta in ~un quarto dell'altezza
  const mapSize = touchMode ? Math.round(Math.max(88, Math.min(130, Math.min(innerWidth, innerHeight) * 0.26))) : 170;
  const minimap = new Minimap(mapImage, mapSize);
  hud.root.style.setProperty("--map-size", `${mapSize}px`);
  hud.root.appendChild(minimap.el);
  const bigMap = new BigMap(mapImage, city);
  hud.root.appendChild(bigMap.el);
  hud.setPois(tracker.count, tracker.total);

  const input = new Input();
  const sound = new Sound();
  hud.setMuted(sound.muted);
  hud.muteButton.addEventListener("click", () => hud.setMuted(sound.toggleMuted()));
  addEventListener("keydown", (e) => {
    if (e.code === "KeyN" && !e.repeat) hud.setMuted(sound.toggleMuted());
  });
  const follow = new FollowCamera(camera, ground);
  // muri degli edifici (non auto parcheggiate né alberi) che coprono la vista
  follow.occlusion = (ax, az, bx, bz) => {
    let best = 1;
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, r = Math.hypot(bx - ax, bz - az) / 2 + 2;
    for (const w of walls.wallsNear(mx, mz, r)) {
      if (w.chunk.startsWith("cars_") || w.chunk === "breakwaters") continue;
      const ex = w.bx - w.ax, ez = w.bz - w.az, dx = bx - ax, dz = bz - az;
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((w.ax - ax) * ez - (w.az - az) * ex) / den;
      const u = ((w.ax - ax) * dz - (w.az - az) * dx) / den;
      if (t > 0.02 && t < best && u >= 0 && u <= 1) best = t;
    }
    return best;
  };
  input.onAction((a) => {
    if (menu.open) return;
    if (a === "camera") follow.cycle();
    if (a === "horn") sound.beep();
    if (a === "map") bigMap.toggle();
  });
  if (touchMode) {
    document.body.classList.add("touch");
    createTouchControls(input);
  }
  hint.remove();

  const persist = () => {
    save.discovered = tracker.discoveredIds;
    writeSave(save);
  };
  tracker.onDiscover((p) => {
    sound.jingle("poi");
    hud.toast(`Hai scoperto: ${p.name}`, p.description || `${tracker.count} luoghi su ${tracker.total}`, "poi", 4000);
    hud.setPois(tracker.count, tracker.total);
    persist();
  });

  let nextMissionIn = 2;
  missions.on((e) => {
    const m = e.mission;
    sound.jingle(e.type);
    if (e.type === "new") {
      hud.toast("Nuova consegna", `Ritira ${m.cargo}: ${m.from.name}`, "info");
    } else if (e.type === "picked") {
      hud.toast("Carico ritirato!", `Porta ${m.cargo} a ${m.to.name} entro ${formatTime(m.timeLimit)}`, "info");
    } else if (e.type === "delivered") {
      const record = e.score > save.bestDelivery;
      const pay = deliveryPay(m.distance, m.timeLeft);
      save.money = (save.money ?? 0) + pay;
      save.deliveries++;
      save.bestDelivery = Math.max(save.bestDelivery, e.score);
      save.bestSession = Math.max(save.bestSession, missions.sessionScore);
      persist();
      hud.toast(`Consegnato! +${formatEuro(pay)}`, `${record ? `Nuovo record: ${e.score} punti · ` : ""}tempo avanzato ${formatTime(m.timeLeft)}`, "good", 4500);
      nextMissionIn = 4;
    } else {
      hud.toast("Tempo scaduto", `${m.cargo} non è arrivato a ${m.to.name}`, "bad", 4500);
      nextMissionIn = 4;
    }
  });

  const menu = new Menu(city.meta, () => {
    sound.unlock();
    document.body.classList.remove("menu-open");
    hud.setVisible(true);
    timer.reset();
  }, () => ({
    bestDelivery: save.bestDelivery,
    bestSession: save.bestSession,
    deliveries: save.deliveries,
    discovered: tracker.count,
    totalPois: tracker.total,
  }), {
    label: () => preset.label,
    next: () => {
      saveQuality(QUALITY_ORDER[(QUALITY_ORDER.indexOf(quality) + 1) % QUALITY_ORDER.length]!);
      // antialias e risoluzione si scelgono alla creazione del contesto WebGL: si ricarica
      const url = new URL(location.href);
      url.searchParams.delete("quality");
      location.replace(url);
    },
  });
  document.body.classList.add("menu-open");
  hud.setVisible(false);
  hud.menuButton.addEventListener("click", () => {
    document.body.classList.add("menu-open");
    hud.setVisible(false);
    bigMap.toggle(false);
    menu.show();
  });
  addEventListener("keydown", (e) => {
    if ((e.code === "Escape" || e.code === "KeyP") && menu.open) {
      document.body.classList.add("menu-open");
      hud.setVisible(false);
      bigMap.toggle(false);
    }
  });

  terrainTiles.update(physics.x, physics.z);
  await chunks.update(physics.x, physics.z);
  loading.classList.add("hidden");
  // ?play: salta il menu (per screenshot e prove)
  if (params.has("play")) menu.play();
  console.info(`Terrasini caricata in ${((performance.now() - t0) / 1000).toFixed(2)} s`);

  // Debug: collider degli edifici vicini (tasto L)
  let colliderLines: THREE.LineSegments | null = null;
  let showColliders = params.has("colliders");
  let colliderTimer = 0;
  if (debug) {
    addEventListener("keydown", (e) => {
      if (e.code === "KeyL") showColliders = !showColliders;
    });
  }
  const colliderMat = new THREE.LineBasicMaterial({ color: 0xff00ff, depthTest: false, fog: false });
  const updateColliders = () => {
    if (colliderLines) {
      scene.remove(colliderLines);
      colliderLines.geometry.dispose();
      colliderLines = null;
    }
    if (!showColliders) return;
    const pos: number[] = [];
    for (const w of walls.wallsNear(physics.x, physics.z, 60)) pos.push(w.ax, ground(w.ax, w.az) + 0.4, w.az, w.bx, ground(w.bx, w.bz) + 0.4, w.bz);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    colliderLines = new THREE.LineSegments(g, colliderMat);
    colliderLines.renderOrder = 10;
    scene.add(colliderLines);
  };

  // Nome della via: si tiene l'ultimo per un attimo quando si attraversa un incrocio o si esce di strada
  let streetName = "", streetHold = 0;
  let chunkTimer = 0, mapTimer = 0, menuOrbit = 0;
  let chunksChanged = true;
  chunks.onChange(() => { chunksChanged = true; });
  const NO_NAME = "";
  // ora di partenza: mattina (o ?time=21.5 per provare la sera)
  let gameHours = Number(params.get("time") ?? 7.25);
  if (!Number.isFinite(gameHours)) gameHours = 7.25;
  // zona (quartiere/contrada): località OSM vicina, porto, spiaggia, centro storico, altrimenti il paese
  const places = city.places ?? [];
  const zoneAt = (p: Vec2): string => {
    let best = "", bestD = Infinity;
    for (const z of places) {
      const d = Math.hypot(z.p[0] - p[0], z.p[1] - p[1]);
      const reach = z.kind === "place" ? 900 : z.kind === "harbour" ? 260 : 200;
      if (d < reach && d / reach < bestD) { bestD = d / reach; best = z.kind === "harbour" ? "Porto" : z.name; }
    }
    if (best) return best;
    if (Math.hypot(p[0], p[1]) < CENTRO_RADIUS) return "Centro storico";
    return city.meta.name;
  };
  let zoneName = "", zoneTimer = 0;
  renderer.setAnimationLoop((time: number) => {
    timer.update(time);
    const dt = Math.min(timer.getDelta(), 0.05);
    const pos: Vec2 = [physics.x, physics.z];

    if (menu.open) {
      // dietro al menu: lenta panoramica attorno al veicolo
      menuOrbit += dt * 0.08;
      camera.up.set(0, 1, 0);
      camera.position.set(physics.x + Math.sin(menuOrbit) * 90, physics.y + 55, physics.z + Math.cos(menuOrbit) * 90);
      camera.lookAt(physics.x, physics.y, physics.z);
    } else {
      physics.update(input, dt);
      traffic.update(dt, physics);
      const bump = traffic.collide(physics);
      if (bump > 0) physics.impact = Math.max(physics.impact, bump);
      if (traffic.parkedChanged) { traffic.parkedChanged = false; updateDetails(physics.x, physics.z, true); }
      follow.update(physics, dt);

      tracker.update(pos);
      if (!missions.mission || missions.mission.phase === "done" || missions.mission.phase === "failed") {
        nextMissionIn -= dt;
        if (nextMissionIn <= 0) {
          nextMissionIn = 5;
          missions.start(pos);
        }
      }
      missions.update(pos, dt);
    }

    peds.update(dt, camera, physics.x, physics.z);
    if (debug) document.documentElement.dataset.life = `traffico ${traffic.active} pedoni ${peds.mesh.count}`;

    // modello
    vehicle.root.position.set(physics.x, physics.y, physics.z);
    // assetto sul terreno: direzione, poi beccheggio (muso in su = rotazione x negativa), poi inclinazione
    vehicle.root.rotation.set(-physics.pitch, physics.heading, physics.bank, "YXZ");
    vehicle.body.rotation.z = -physics.roll;
    vehicle.fork.rotation.y = physics.steer;
    vehicle.frontWheel.rotation.x = physics.wheelSpin;
    for (const w of vehicle.rearWheels) w.rotation.x = physics.wheelSpin;

    // missione: indicatori 3D e HUD
    const m = missions.mission;
    const target = missions.target;
    const kind = m?.phase === "deliver" ? "deliver" : "pickup";
    markers.update(dt, target?.pos ?? null, kind, pos, missions.pointAhead(pos), target ? ground(target.pos[0], target.pos[1]) : 0, physics.y);
    if (m && target) {
      const left = missions.route?.length ?? Math.hypot(target.pos[0] - pos[0], target.pos[1] - pos[1]);
      hud.setMission({
        title: m.phase === "pickup" ? `Ritira ${m.cargo}` : `Consegna ${m.cargo}`,
        detail: `${m.phase === "pickup" ? "📦" : "🏁"} ${target.name} · ${left < 1000 ? `${Math.round(left / 10) * 10} m` : `${(left / 1000).toFixed(1)} km`}`,
        // durante il ritiro il conto alla rovescia non è ancora partito: si mostra il tempo che si avrà
        timer: m.phase === "deliver" ? `⏱ ${formatTime(m.timeLeft)}` : `⏳ ${formatTime(m.timeLimit)}`,
        urgent: m.phase === "deliver" && m.timeLeft < 15,
        score: `★ ${missions.sessionScore}`,
      });
    } else {
      hud.setMission(m ? { title: "In attesa della prossima consegna…", detail: "", score: `★ ${missions.sessionScore}` } : null);
    }

    const edgeName = physics.surface.edge?.name;
    if (edgeName) { streetName = edgeName; streetHold = 1.5; }
    else if ((streetHold -= dt) <= 0) streetName = NO_NAME;
    zoneTimer -= dt;
    if (zoneTimer <= 0) { zoneTimer = 0.5; zoneName = zoneAt(pos); }
    hud.setStreet(streetName, zoneName);
    // orologio di gioco: un minuto ogni secondo (un giorno in 24 minuti)
    if (!menu.open) gameHours = (gameHours + dt / 60) % 24;
    NIGHT.value = setup.setTime(gameHours);
    hud.setClock(gameHours);
    hud.setMoney(formatEuro(save.money ?? 0), save.money ?? 0);
    hud.setSpeed(physics.kmh);

    // minimappa a ~30 fps, mappa grande quando aperta
    mapTimer -= dt;
    if (mapTimer <= 0) {
      mapTimer = 1 / 30;
      const overlay = {
        player: pos, heading: physics.heading, route: missions.route?.points ?? null,
        target: target?.pos ?? null, targetKind: kind as "pickup" | "deliver",
        pois: city.pois, isDiscovered: (id: string) => tracker.isDiscovered(id),
      };
      minimap.draw(overlay, physics.speed);
      bigMap.draw(overlay);
    }

    chunkTimer -= dt;
    if (chunkTimer <= 0) {
      chunkTimer = 0.4;
      void chunks.update(physics.x, physics.z);
      terrainTiles.update(physics.x, physics.z);
      updateDetails(physics.x, physics.z, chunksChanged);
      chunksChanged = false;
    }
    if (debug) {
      colliderTimer -= dt;
      if (colliderTimer <= 0) {
        colliderTimer = 0.3;
        updateColliders();
      }
    }
    const fast = Math.abs(physics.speed) > 4;
    sound.update(dt, {
      speedFrac: physics.speed / VEHICLE.maxSpeed,
      throttle: !menu.open && input.throttle,
      slip: (input.handbrake && fast ? 0.9 : 0) + (input.brake && physics.speed > 8 ? 0.45 : 0),
      impact: physics.impact,
      horn: input.horn,
      active: !menu.open,
    });

    setup.followSun(physics.x, physics.z);
    hideSkyline(physics.x, physics.z);
    updateFog();
    env.update(dt);
    renderer.render(scene, camera);
    debug?.update(
      dt,
      `${physics.kmh.toFixed(0)} km/h · ${physics.surface.kind}${edgeName ? ` (${edgeName})` : ""}` +
        ` · x ${physics.x.toFixed(0)} z ${physics.z.toFixed(0)} · cam ${follow.mode}\n[L] collider edifici`,
    );
  });

  // Hook di test (solo con ?debug): permette di pilotare la simulazione da script
  if (DEBUG) {
    (window as unknown as { __game: unknown }).__game = { physics, input, follow, walls, surface, missions, tracker, menu, graph, sound, scene, traffic, peds };
  }
}

start().catch((err: unknown) => {
  console.error(err);
  loading.textContent = `Errore nel caricamento: ${(err as Error).message}`;
});
