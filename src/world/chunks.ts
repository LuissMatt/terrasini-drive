import * as THREE from "three";
import { buildBuildingsGeometry, createBuildingMaterial } from "./buildings";
import type { CityLoader } from "./loader";
import { buildRoadsGeometry, createRoadMaterial } from "./roads";
import type { Spot } from "./details";
import { placeProps } from "./props";
import type { ChunkData, ChunkRef, Poi, Ring, Tree } from "./types";

export interface LoadedChunk {
  ref: ChunkRef;
  data: ChunkData;
  group: THREE.Group;
  /** Dettagli in istanze (balconi, arredo), per tipo. */
  details: Record<string, Spot[]>;
  /** Ostacoli in più (auto parcheggiate). */
  colliders: Ring[];
}

export interface ChunkManagerOptions {
  /** Raggio entro cui i chunk vengono caricati e mostrati (m). */
  loadRadius: number;
  /** Margine oltre il raggio prima di scaricare (isteresi). */
  unloadMargin: number;
  shadows: boolean;
  /** Distanza dei dettagli delle facciate (m). */
  facadeDist?: number;
  /** Texture delle campate di facciata (uniform condivisa: si può sostituire a caldo). */
  facadeAtlas?: { value: THREE.Texture | null };
  /** Alberi della città e POI (per non parcheggiare auto sui punti di consegna). */
  trees?: Tree[];
  pois?: Poi[];
  /** Quota del terreno (per appoggiare edifici e strade). */
  ground: (x: number, z: number) => number;
}

/**
 * Carica, costruisce e scarica i chunk in base alla distanza da un punto (camera o veicolo).
 * Per chunk: 1 mesh edifici + 1 mesh strade, con materiali condivisi → 2 draw call.
 */
export class ChunkManager {
  readonly group = new THREE.Group();
  readonly loaded = new Map<string, LoadedChunk>();
  readonly buildingMaterial: THREE.MeshLambertMaterial;
  readonly roadMaterial = createRoadMaterial();
  /** Altri materiali che seguono il wireframe di debug (es. il terreno). */
  readonly extraMaterials: THREE.MeshLambertMaterial[] = [];
  private pending = new Set<string>();
  private readonly listeners: ((c: LoadedChunk, added: boolean) => void)[] = [];

  constructor(private readonly loader: CityLoader, private readonly opts: ChunkManagerOptions) {
    this.group.name = "chunks";
    this.buildingMaterial = createBuildingMaterial(opts.facadeDist, opts.facadeAtlas);
  }

  onChange(fn: (c: LoadedChunk, added: boolean) => void): void {
    this.listeners.push(fn);
  }

  private distanceTo(ref: ChunkRef, x: number, z: number): number {
    const cs = this.loader.city.meta.chunkSize;
    // distanza dal punto al rettangolo della cella
    const dx = Math.max(ref.cx * cs - x, 0, x - (ref.cx + 1) * cs);
    const dz = Math.max(ref.cz * cs - z, 0, z - (ref.cz + 1) * cs);
    return Math.hypot(dx, dz);
  }

  /** Aggiorna i chunk attorno a (x, z). Restituisce una promise risolta quando i chunk richiesti sono pronti. */
  update(x: number, z: number): Promise<void> {
    const { loadRadius, unloadMargin } = this.opts;
    const jobs: Promise<void>[] = [];
    for (const ref of this.loader.city.chunks) {
      const d = this.distanceTo(ref, x, z);
      const isLoaded = this.loaded.has(ref.key);
      if (d <= loadRadius && !isLoaded && !this.pending.has(ref.key)) {
        this.pending.add(ref.key);
        jobs.push(
          this.loader.chunk(ref).then(
            (data) => {
              this.pending.delete(ref.key);
              // nel frattempo potremmo esserci allontanati
              if (this.distanceTo(ref, this.lastX, this.lastZ) <= loadRadius + unloadMargin) this.add(ref, data);
            },
            (err: unknown) => {
              this.pending.delete(ref.key);
              console.warn("chunk non caricato", ref.key, err);
            },
          ),
        );
      } else if (isLoaded && d > loadRadius + unloadMargin) {
        this.remove(ref.key);
      }
    }
    this.lastX = x;
    this.lastZ = z;
    return Promise.all(jobs).then(() => undefined);
  }
  private lastX = 0;
  private lastZ = 0;

  private add(ref: ChunkRef, data: ChunkData): void {
    const group = new THREE.Group();
    group.name = `chunk_${ref.key}`;
    const props = placeProps(data, this.loader.city.meta.chunkSize, this.opts.ground, this.opts.trees ?? [], this.opts.pois ?? []);
    const details: Record<string, Spot[]> = { lamp: props.lamp, pole: props.pole, bush: props.bush, pastorale: props.pastorale, ficus: props.ficus, lanterna: props.lanterna, lanterna_muro: props.lanterna_muro, bench: props.bench, flag_it: props.flag_it, flag_de: props.flag_de, flag_eu: props.flag_eu, flag_si: props.flag_si, hedge: props.hedge, billboard: props.billboard, umbrella: props.umbrella, planter: props.planter, table: props.table, palmpot: props.palmpot, lamppost: props.lamppost, car: props.car, van: props.van, bin: props.bin, tree: props.tree, pine: props.pine, palm: props.palm };
    const built = buildBuildingsGeometry(data.buildings, this.opts.ground, props.wires, data.roads, data.fences);
    if (built) {
      details.balcony = built.balconies;
      details.pot = built.pots;
      const m = new THREE.Mesh(built.geometry, this.buildingMaterial);
      m.name = "buildings";
      m.castShadow = m.receiveShadow = this.opts.shadows;
      group.add(m);
    }
    const rg = buildRoadsGeometry(data.roads, this.opts.ground, data.buildings, data.plazas);
    if (rg) {
      const m = new THREE.Mesh(rg, this.roadMaterial);
      m.name = "roads";
      m.receiveShadow = this.opts.shadows;
      group.add(m);
    }
    const chunk = { ref, data, group, details, colliders: props.carRings };
    this.loaded.set(ref.key, chunk);
    this.group.add(group);
    for (const fn of this.listeners) fn(chunk, true);
  }

  private remove(key: string): void {
    const c = this.loaded.get(key);
    if (!c) return;
    this.group.remove(c.group);
    c.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.loaded.delete(key);
    for (const fn of this.listeners) fn(c, false);
  }

  setWireframe(on: boolean): void {
    this.buildingMaterial.wireframe = on;
    this.roadMaterial.wireframe = on;
    for (const m of this.extraMaterials) m.wireframe = on;
  }
}
