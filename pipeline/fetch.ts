/**
 * Scarica i dati grezzi della città.
 *
 *   npm run data:fetch                          → OSM (Overpass) + edifici Overture
 *   npm run data:fetch -- --only osm|overture|dem → una sola fonte (dem = rilievo Copernicus GLO-30)
 *   npm run data:fetch -- --print-query         → stampa la query Overpass (per overpass-turbo.eu)
 *   npm run data:fetch -- --print-query places  → stampa la query dei nomi di zona (contrade, frazioni…)
 *   npm run data:fetch -- --only places --file x.json → usa l'export dei nomi di zona scaricato a mano
 *   npm run data:fetch -- --file x.json         → usa un export OSM già scaricato a mano
 *   npm run data:fetch -- --overture-release 2026-11-18.0
 */
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CITY } from "../config/city.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const RAW_PATH = join(here, "raw", `${CITY.slug}.osm.json`);
export const OVERTURE_PATH = join(here, "raw", `${CITY.slug}.overture.geojson`);
export const DEM_PATH = join(here, "raw", `${CITY.slug}.dem.json`);
export const PLACES_PATH = join(here, "raw", `${CITY.slug}.places.json`);

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const OVERTURE_BUCKET = "https://overturemaps-us-west-2.s3.amazonaws.com";

export function buildQuery(): string {
  const { south, west, north, east } = CITY.bbox;
  const b = `${south},${west},${north},${east}`;
  return `[out:json][timeout:180][bbox:${b}];
(
  way["highway"];
  way["building"];
  way["building:part"];
  relation["building"];
  way["natural"~"^(coastline|water|beach|cliff|bay)$"];
  relation["natural"~"^(water|beach)$"];
  way["leisure"="park"];
  relation["leisure"="park"];
  way["landuse"];
  relation["landuse"];
  nwr["amenity"="place_of_worship"];
  nwr["tourism"];
  nwr["historic"];
  nwr["place"="square"];
  way["highway"="pedestrian"]["area"="yes"];
  nwr["harbour"];
  nwr["man_made"~"^(pier|breakwater|groyne)$"];
  nwr["leisure"~"^(marina|slipway)$"];
  node["name"]["amenity"];
  node["natural"="tree"];
  way["natural"="tree_row"];
  node["highway"="street_lamp"];
  node["place"~"^(suburb|quarter|neighbourhood|locality|hamlet|village|isolated_dwelling)$"];
);
out body;
>;
out skel qt;`;
}

/**
 * Nomi di zona (contrade, frazioni, quartieri) in un riquadro più largo della città (~3 km in più per lato):
 * le contrade ai margini hanno spesso il punto OSM fuori dal riquadro.
 */
export function buildPlacesQuery(): string {
  const pad = 0.03;
  const { south, west, north, east } = CITY.bbox;
  const b = `${(south - pad).toFixed(3)},${(west - pad).toFixed(3)},${(north + pad).toFixed(3)},${(east + pad).toFixed(3)}`;
  return `[out:json][timeout:90][bbox:${b}];
(
  nwr["place"~"^(suburb|quarter|neighbourhood|city_block|locality|hamlet|village|isolated_dwelling|farm)$"]["name"];
);
out center tags;`;
}

interface OsmJson { elements: unknown[]; remark?: string }

function validate(text: string): OsmJson {
  const data = JSON.parse(text) as Partial<OsmJson>;
  if (!Array.isArray(data.elements)) throw new Error("File non valido: manca 'elements'");
  return data as OsmJson;
}

async function downloadOsm(query = buildQuery()): Promise<string> {
  let lastErr: unknown;
  for (const url of ENDPOINTS) {
    try {
      console.log(`→ Interrogo ${url} …`);
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "terrasini-drive-pipeline/0.1" },
        body: "data=" + encodeURIComponent(query),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const text = await res.text();
      const data = validate(text);
      if (data.remark) throw new Error(`Overpass: ${data.remark}`);
      return text;
    } catch (e) {
      console.warn(`  ✗ ${(e as Error).message}`);
      lastErr = e;
    }
  }
  throw lastErr;
}

async function fetchOsm(file?: string): Promise<void> {
  let text: string;
  if (file) {
    text = readFileSync(file, "utf8");
  } else {
    try {
      text = await downloadOsm();
    } catch {
      console.error(
        "\nImpossibile raggiungere Overpass.\n" +
          "Esporta i dati a mano da https://overpass-turbo.eu usando la query di\n" +
          "  npm run data:fetch -- --print-query\n" +
          `e poi: npm run data:fetch -- --only osm --file <file scaricato>`,
      );
      process.exit(1);
    }
  }
  const data = validate(text);
  writeFileSync(RAW_PATH, text);
  console.log(`✓ OSM: ${data.elements.length} elementi → ${RAW_PATH} (${(statSync(RAW_PATH).size / 1e6).toFixed(2)} MB)`);
}

async function fetchPlaces(file?: string, required = false): Promise<void> {
  let text: string;
  if (file) {
    text = readFileSync(file, "utf8");
  } else {
    try {
      text = await downloadOsm(buildPlacesQuery());
    } catch {
      console.error(
        "\nNomi di zona: Overpass non raggiungibile.\n" +
          "Esporta a mano da https://overpass-turbo.eu (Esporta → dati grezzi OSM, JSON) la query di\n" +
          "  npm run data:fetch -- --print-query places\n" +
          `e poi: npm run data:fetch -- --only places --file <file scaricato>   (oppure salvalo in ${PLACES_PATH})`,
      );
      if (required) process.exitCode = 1;
      return;
    }
  }
  const data = validate(text);
  writeFileSync(PLACES_PATH, text);
  console.log(`✓ Nomi di zona: ${data.elements.length} → ${PLACES_PATH}`);
}

/** Ultima release Overture pubblicata (dal listing del bucket S3). */
async function latestOvertureRelease(): Promise<string> {
  const res = await fetch(`${OVERTURE_BUCKET}/?list-type=2&prefix=release/&delimiter=/`);
  if (!res.ok) throw new Error(`listing Overture: HTTP ${res.status}`);
  const xml = await res.text();
  const releases = [...xml.matchAll(/<Prefix>release\/([^<]+)\/<\/Prefix>/g)].map((m) => m[1]!).sort();
  if (!releases.length) throw new Error("nessuna release Overture trovata");
  return releases[releases.length - 1]!;
}

/** Edifici Overture nel bbox, via DuckDB sui file GeoParquet pubblici. */
async function fetchOverture(release?: string): Promise<void> {
  const { south, west, north, east } = CITY.bbox;
  try {
    const rel = release ?? (await latestOvertureRelease());
    console.log(`→ Overture ${rel}: edifici nel bbox (può richiedere 1–2 minuti) …`);
    const { DuckDBInstance } = await import("@duckdb/node-api");
    const db = await DuckDBInstance.create(":memory:");
    const con = await db.connect();
    await con.run("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET geometry_always_xy = true;");
    const out = OVERTURE_PATH.replace(/'/g, "''");
    await con.run(`COPY (
      SELECT id, height, num_floors, subtype, class, sources[1].dataset AS source, geometry
      FROM read_parquet('s3://overturemaps-us-west-2/release/${rel}/theme=buildings/type=building/*', hive_partitioning=1)
      WHERE bbox.xmin <= ${east} AND bbox.xmax >= ${west} AND bbox.ymin <= ${north} AND bbox.ymax >= ${south}
    ) TO '${out}' WITH (FORMAT GDAL, DRIVER 'GeoJSON');`);
    const fc = JSON.parse(readFileSync(OVERTURE_PATH, "utf8")) as { features: unknown[] };
    // annota la release per il report/crediti
    writeFileSync(OVERTURE_PATH, JSON.stringify({ ...fc, release: rel }));
    console.log(`✓ Overture: ${fc.features.length} edifici → ${OVERTURE_PATH} (${(statSync(OVERTURE_PATH).size / 1e6).toFixed(2)} MB)`);
  } catch (e) {
    console.error(
      `\nDownload Overture non riuscito: ${(e as Error).message}\n` +
        "In alternativa, con la CLI ufficiale (pip install overturemaps):\n" +
        `  overturemaps download --bbox=${west},${south},${east},${north} -f geojson --type=building -o ${OVERTURE_PATH}\n` +
        "La build funziona anche senza Overture (solo edifici OSM).",
    );
    process.exitCode = 1;
  }
}

/** Formato salvato del rilievo: griglia di quote (m sul livello del mare) in coordinate geografiche. */
export interface DemRaw {
  source: string;
  /** Centro del pixel [0,0] e passo in gradi (le righe vanno da nord a sud). */
  lon0: number;
  lat0: number;
  dLon: number;
  dLat: number;
  width: number;
  height: number;
  values: number[];
}

/**
 * Rilievo da Copernicus DEM GLO-30 (risoluzione ~30 m, quote sul geoide ≈ livello del mare).
 * Le tessere sono GeoTIFF "cloud optimized" su un bucket pubblico: si legge solo la finestra della bbox.
 */
async function fetchDem(): Promise<void> {
  const { fromUrl } = await import("geotiff");
  const { south, west, north, east } = CITY.bbox;
  const pad = 0.004; // ~400 m di margine attorno alla bbox
  const lat = Math.floor(south), lon = Math.floor(west);
  if (Math.floor(north + pad) !== lat || Math.floor(east + pad) !== lon) {
    throw new Error("La bbox attraversa più tessere DEM da 1°: non gestito (servirebbe unirle).");
  }
  const tile = `Copernicus_DSM_COG_10_N${String(lat).padStart(2, "0")}_00_E${String(lon).padStart(3, "0")}_00_DEM`;
  const url = `https://copernicus-dem-30m.s3.amazonaws.com/${tile}/${tile}.tif`;
  console.log(`DEM: leggo la finestra da ${url}`);
  try {
    const tiff = await fromUrl(url);
    const img = await tiff.getImage();
    const [ox, oy] = img.getOrigin() as [number, number];
    const [rx, ry] = img.getResolution() as [number, number]; // ry < 0
    const W = img.getWidth(), H = img.getHeight();
    const x0 = Math.max(0, Math.floor((west - pad - ox) / rx));
    const x1 = Math.min(W, Math.ceil((east + pad - ox) / rx));
    const y0 = Math.max(0, Math.floor((north + pad - oy) / ry));
    const y1 = Math.min(H, Math.ceil((south - pad - oy) / ry));
    const rasters = await img.readRasters({ window: [x0, y0, x1, y1], samples: [0] });
    const band = rasters[0] as unknown as ArrayLike<number>;
    const raw: DemRaw = {
      source: tile,
      lon0: ox + (x0 + 0.5) * rx,
      lat0: oy + (y0 + 0.5) * ry,
      dLon: rx,
      dLat: ry,
      width: x1 - x0,
      height: y1 - y0,
      values: Array.from(band, (v) => Math.round(v * 100) / 100),
    };
    writeFileSync(DEM_PATH, JSON.stringify(raw));
    const vals = raw.values.filter((v) => v > -100);
    console.log(`DEM: ${raw.width}×${raw.height} pixel, quote ${Math.min(...vals).toFixed(1)}…${Math.max(...vals).toFixed(1)} m → ${DEM_PATH}`);
  } catch (err) {
    console.error(
      `Download del DEM non riuscito (${(err as Error).message}).\n` +
        `Puoi scaricare a mano la tessera ${tile}.tif da https://copernicus-dem-30m.s3.amazonaws.com/ ` +
        "(vedi https://registry.opendata.aws/copernicus-dem/) e riprovare.",
    );
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (args.includes("--print-query")) {
    console.log(arg("--print-query") === "places" ? buildPlacesQuery() : buildQuery());
    return;
  }
  mkdirSync(dirname(RAW_PATH), { recursive: true });
  const only = arg("--only");
  if (!only || only === "osm") await fetchOsm(arg("--file"));
  if (!only || only === "places") await fetchPlaces(only === "places" ? arg("--file") : undefined, only === "places");
  if (!only || only === "overture") await fetchOverture(arg("--overture-release"));
  if (!only || only === "dem") await fetchDem();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
