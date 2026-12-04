/**
 * Texture delle facciate dell'autore → formato del gioco.
 *
 *   npm run assets:facades
 *
 * Ingresso: assets/facades/atlas.png, PNG RGBA 2048 × 1024 (8 × 4 riquadri da 256 px, schema in
 * src/world/facadeAtlas.ts e nel README). Uscita: public/textures/facades.ktx2 (UASTC con mipmap, sRGB),
 * convertito con `toktx` (KTX-Software) o, in mancanza, con `basisu`. Senza nessuno dei due si copia il
 * PNG in public/textures/facades.png: il gioco lo usa lo stesso (più pesante in memoria video).
 * Il gioco cerca nell'ordine facades.ktx2, facades.png e infine l'atlas provvisorio generato dal codice.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(root, "assets", "facades", "atlas.png");
const OUT_DIR = join(root, "public", "textures");
const KTX = join(OUT_DIR, "facades.ktx2");
const PNG = join(OUT_DIR, "facades.png");
const W = 2048, H = 1024;

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!existsSync(SRC)) {
  fail(`manca ${SRC}.\n  Per partire dall'atlas provvisorio: apri il gioco con ?atlas, scarica atlas.png e mettilo in assets/facades/.`);
}
// intestazione PNG: firma, poi il blocco IHDR con larghezza, altezza, profondità e tipo di colore
const head = readFileSync(SRC).subarray(0, 33);
if (head.toString("latin1", 1, 4) !== "PNG") fail("atlas.png non è un PNG");
const w = head.readUInt32BE(16), h = head.readUInt32BE(20), colorType = head[25];
if (w !== W || h !== H) fail(`atlas.png è ${w}×${h}: serve ${W}×${H} (8 × 4 riquadri da 256 px)`);
if (colorType !== 6) console.warn("⚠ atlas.png non ha il canale alfa (RGBA): l'intonaco non si vedrà sotto le campate");

mkdirSync(OUT_DIR, { recursive: true });
const has = (cmd: string) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).error === undefined;

let ok = false;
if (has("toktx")) {
  // --lower_left_maps_to_s0t0: stesso verso delle texture PNG/canvas (flipY), che il KTX2 non permette
  const r = spawnSync("toktx", [
    "--t2", "--encode", "uastc", "--uastc_quality", "2", "--zcmp", "19", "--genmipmap",
    "--assign_oetf", "srgb", "--lower_left_maps_to_s0t0", KTX, SRC,
  ], { stdio: "inherit" });
  ok = r.status === 0;
} else if (has("basisu")) {
  const r = spawnSync("basisu", ["-ktx2", "-uastc", "-uastc_level", "2", "-mipmap", "-y_flip", "-output_file", KTX, SRC], { stdio: "inherit" });
  ok = r.status === 0;
}

if (ok) {
  if (existsSync(PNG)) rmSync(PNG);
  console.log(`✓ ${KTX}`);
} else {
  copyFileSync(SRC, PNG);
  console.warn("⚠ né toktx né basisu trovati (o conversione fallita): copio il PNG.");
  console.warn("  Per il KTX2 installa KTX-Software (https://github.com/KhronosGroup/KTX-Software/releases) e rilancia.");
  console.log(`✓ ${PNG}`);
}
