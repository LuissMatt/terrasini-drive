/**
 * Scarica i dati grezzi della città.
 *
 *   npm run data:fetch                          → OSM (Overpass) + edifici Overture
 *   npm run data:fetch -- --only osm|overture   → una sola fonte
 *   npm run data:fetch -- --print-query         → stampa la query Overpass (per overpass-turbo.eu)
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
);
out body;
>;
out skel qt;`;
}

interface OsmJson { elements: unknown[]; remark?: string }

function validate(text: string): OsmJson {
  const data = JSON.parse(text) as Partial<OsmJson>;
  if (!Array.isArray(data.elements)) throw new Error("File non valido: manca 'elements'");
  return data as OsmJson;
}

async function downloadOsm(): Promise<string> {
  const query = buildQuery();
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

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (args.includes("--print-query")) {
    console.log(buildQuery());
    return;
  }
  mkdirSync(dirname(RAW_PATH), { recursive: true });
  const only = arg("--only");
  if (!only || only === "osm") await fetchOsm(arg("--file"));
  if (!only || only === "overture") await fetchOverture(arg("--overture-release"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
