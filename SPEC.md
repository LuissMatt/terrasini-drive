# SPEC — Terrasini Drive

Gioco di guida 3D nel browser ambientato a **Terrasini (PA)**, ricostruita fedelmente a partire dai dati **OpenStreetMap**. Gira su PC e smartphone, senza installazione.

> Questo documento è la fonte di verità del progetto. Prima di scrivere codice leggilo tutto, poi lavora **una fase alla volta** (vedi §9). Alla fine di ogni fase verifica i criteri di accettazione e fermati per un riepilogo.

---

## 1. Obiettivo

- Il giocatore guida un piccolo **motocarro a tre ruote** per le strade reali di Terrasini: centro storico, porto, lungomare, costa.
- Le strade e gli edifici devono avere **posizione, forma e proporzioni reali** (da OSM). Lo stile grafico è **low-poly / stilizzato**, non fotorealistico.
- Ci sono missioni semplici di consegna, punti di interesse da scoprire, una minimappa e un tachimetro.
- Deve girare a **60 fps su PC** e almeno a **30 fps su uno smartphone di fascia media**.

**Fuori scope per l'MVP:** multiplayer online, radio con musica, modelli 3D dettagliati dei monumenti, rilievo del terreno (vedi §10 per gli sviluppi futuri).

---

## 2. Stack tecnico

| Area | Scelta |
|---|---|
| Build | **Vite** + **TypeScript** (strict) |
| Rendering 3D | **three.js** |
| Fisica veicolo | Arcade fatta a mano (niente motore fisico completo nell'MVP) |
| Collisioni | 2D sul piano XZ contro i poligoni degli edifici (indice spaziale con griglia o `rbush`) |
| UI / HUD | HTML + CSS sovrapposti al canvas (niente framework UI) |
| Pipeline dati | Script **Node.js** (TypeScript, eseguiti con `tsx`) |
| Geometria | `@turf/turf` per proiezioni e operazioni sui poligoni, `earcut` per triangolare |
| Deploy | Sito statico (Netlify / Vercel / GitHub Pages) |

Niente backend nell'MVP. Tutti i dati della città vengono precalcolati e serviti come file statici.

---

## 3. Area geografica

- Città: **Terrasini (PA), Sicilia**.
- Bounding box di partenza (**da verificare** su openstreetmap.org e regolare se serve):
  - sud `38.140`, ovest `13.065`, nord `38.165`, est `13.100`
- La bbox deve comprendere il centro storico, il porto, il lungomare e un tratto della costa a ovest (zona Cala Rossa).
- Tieni la bbox in **un solo file di configurazione** (`config/city.ts`), così poi si può cambiare città modificando solo quel file.

```ts
// config/city.ts
export const CITY = {
  name: "Terrasini",
  bbox: { south: 38.140, west: 13.065, north: 38.165, east: 13.100 },
  origin: { lat: 38.1528, lon: 13.0836 }, // centro di proiezione, circa Piazza Duomo (da verificare)
  spawn: "piazza-duomo",                   // id di un POI
};
```

---

## 4. Pipeline dati (`/pipeline`)

### 4.1 Download
Script `pipeline/fetch.ts`: interroga l'**Overpass API** sulla bbox e salva il risultato grezzo in `pipeline/raw/terrasini.osm.json`.

Elementi da scaricare:
- `highway=*` (strade; escludi `footway`, `steps`, `path`, `cycleway` dalla superficie guidabile ma tienili per la grafica)
- `building=*` e `building:part=*`
- `natural=coastline`, `natural=water`, `natural=beach`, `natural=cliff`
- `leisure=park`, `landuse=*`, `amenity=place_of_worship`, `tourism=*`, `historic=*`, `place=square`, `harbour` / `man_made=pier` / `landuse=harbour`

> ⚠️ **Se l'ambiente non riesce a raggiungere Overpass** (rete limitata), **non cercare altri modi per aggirare il blocco**. Fermati e chiedimi di scaricare il file a mano: esportarlo da https://overpass-turbo.eu con la query generata dallo script e metterlo in `pipeline/raw/`. Lo script deve quindi saper **stampare la query** (`--print-query`) e **leggere un file locale** già scaricato.

### 4.2 Elaborazione
Script `pipeline/build.ts`: legge i dati grezzi e produce `public/data/city.json` (più eventuali chunk).

1. **Proiezione**: da lat/lon a metri locali (piano tangente centrato su `CITY.origin`). X = est, Z = sud (convenzione three.js), Y = altezza.
2. **Edifici**:
   - Altezza = `height` se c'è; altrimenti `building:levels × 3.2 m`; altrimenti un valore di default per tipo (casa 7 m, chiesa 14 m, garage 3 m) con una piccola variazione casuale **deterministica** (seed dall'id OSM).
   - Semplifica i poligoni (tolleranza circa 0,3 m) e scarta quelli sotto i 6 m².
   - Ogni edificio salva: contorno, altezza, tipo, colore della palette.
3. **Strade**:
   - Linee convertite in nastri di larghezza per tipo: `primary` 9 m, `secondary` 8 m, `tertiary` 7 m, `residential` / `unclassified` 5,5 m, `living_street` / `pedestrian` 4 m, `service` 3,5 m.
   - Salva anche il **grafo stradale** (nodi + archi) per minimappa, GPS e missioni.
4. **Mare e costa**: costruisci il poligono del mare a partire da `natural=coastline` dentro la bbox. Spiagge e scogliere come aree separate.
5. **POI**: estrai i punti di interesse dai tag (`name` + `tourism` / `historic` / `amenity` / `place`). Uniscili con la lista curata in `config/pois.ts` (§6).
6. **Chunking**: dividi la città in celle da 250 × 250 m per caricare e mostrare solo quelle vicine.
7. **Report**: alla fine stampa i numeri (edifici, km di strade, POI trovati, peso dei file).

Peso massimo dei dati: **meno di 5 MB compressi in gzip** per tutta la città.

---

## 5. Gioco (`/src`)

### 5.1 Scena
- Terreno piatto a quota 0 per l'MVP. Il mare è un piano animato in modo leggero (shader semplice o UV scorrevoli).
- Edifici estrusi con `ExtrudeGeometry` o con geometria custom, **uniti per chunk** (un solo mesh per chunk) per ridurre le draw call.
- Palette mediterranea: intonaco chiaro, ocra, rosa antico, tetti in cotto; mare turchese; cielo caldo.
- Luce direzionale (sole) + luce ambientale/emisferica. Ombre attive solo su PC (disattivabili).
- Nebbia leggera per nascondere il caricamento dei chunk lontani.

### 5.2 Veicolo
- Motocarro a tre ruote modellato con primitive three.js (cassone, cabina, 3 ruote). Niente modelli esterni nell'MVP.
- Fisica arcade: accelerazione, freno/retromarcia, sterzo che dipende dalla velocità, attrito, velocità massima circa 60 km/h. Leggero rollio in curva.
- Fuori dalle strade si rallenta (es. 40% di aderenza in meno), ma si può comunque passare.
- Collisioni con gli edifici: il veicolo scivola lungo il muro senza attraversarlo. Niente danni nell'MVP.
- Clacson (suono generato con WebAudio, niente file esterni).

### 5.3 Telecamera
- Terza persona che segue il veicolo con smorzamento. Tasto per cambiare vista (vicina / lontana / dall'alto).

### 5.4 Comandi
- **PC**: frecce o WASD, Spazio = freno a mano, H = clacson, C = cambia telecamera, M = mappa grande.
- **Mobile**: due pulsanti per sterzare (sinistra/destra), pedali acceleratore/freno, pulsante clacson. Layout orizzontale, no zoom, a schermo intero (meta tag già pronti per web app).

### 5.5 HUD
- Tachimetro (km/h).
- Minimappa in alto a destra, orientata secondo la direzione del veicolo, con strade, mare, il giocatore e l'obiettivo della missione.
- Nome della via in cui ci si trova (dal grafo stradale).
- Popup quando ci si avvicina a un POI ("Hai scoperto: …"), con un contatore dei POI scoperti.

### 5.6 Missioni (MVP)
- Missione di **consegna**: ritira in A, consegna in B, con un tempo limite calcolato dalla distanza sul grafo stradale.
- A e B scelti tra i POI e i punti casuali sul grafo.
- Freccia/indicatore 3D verso l'obiettivo + percorso evidenziato sulla minimappa.
- Punteggio e record salvati in `localStorage` (dentro `try/catch`).

### 5.7 Menu
- Schermata iniziale: titolo, "Gioca", "Comandi", "Crediti".
- La schermata **Crediti** deve mostrare: `© OpenStreetMap contributors` con il link a https://www.openstreetmap.org/copyright (licenza ODbL). L'attribuzione deve essere visibile anche in un angolo della schermata di gioco.

---

## 6. Punti di interesse curati (`config/pois.ts`)

Lista di partenza. **Le coordinate non vanno inventate**: cercale nei dati OSM scaricati (per nome) e, se un luogo non si trova, segnalalo nel report invece di indovinare.

- Piazza Duomo
- Chiesa Madre (Maria SS. delle Grazie)
- Palazzo d'Aumale (museo)
- Porto di Terrasini
- Cala Rossa
- Lungomare / belvedere sul mare

Ogni POI ha: `id`, `name`, `description` (1–2 frasi, **da lasciare vuota con TODO** se non è nota con certezza), coordinate, raggio di scoperta.

---

## 7. Struttura del progetto

```
terrasini-drive/
├─ config/        city.ts, pois.ts, vehicle.ts
├─ pipeline/      fetch.ts, build.ts, raw/ (ignorata da git)
├─ public/data/   city.json + chunk generati
├─ src/
│  ├─ main.ts
│  ├─ world/      loader, chunks, buildings, roads, sea
│  ├─ vehicle/    model, physics, collisions
│  ├─ game/       missions, pois, state
│  ├─ ui/         hud, minimap, menus, touch controls
│  └─ audio/      horn
├─ SPEC.md
└─ README.md     (come rigenerare i dati, avviare, fare il deploy)
```

Comandi npm: `data:fetch`, `data:build`, `dev`, `build`, `preview`.

---

## 8. Requisiti di qualità

- TypeScript strict, niente `any` se non motivato.
- Prestazioni: meno di 150 draw call per frame, dati di gioco caricati in meno di 3 s su 4G.
- Con `?debug` nell'URL: contatore fps, wireframe, bordi dei chunk, collider degli edifici.
- Niente asset protetti da copyright. Solo geometrie create nel codice, suoni generati, font open source.

---

## 9. Fasi di lavoro e criteri di accettazione

**Fase 1 — Dati**
- `data:fetch` + `data:build` funzionano. Il report mostra numeri plausibili (centinaia/migliaia di edifici).
- ✅ Una pagina di debug mostra la mappa 2D vista dall'alto (canvas) con edifici, strade e mare. Il centro di Terrasini è riconoscibile confrontandolo con openstreetmap.org.

**Fase 2 — Città 3D**
- Edifici estrusi, strade, mare e chunk caricati in base alla distanza. Telecamera libera (orbit) per esplorare.
- ✅ 60 fps su PC; la piazza e il porto sono riconoscibili.

**Fase 3 — Guida**
- Veicolo, fisica arcade, collisioni, telecamera che segue, comandi da tastiera e touch.
- ✅ Si può guidare dal centro al porto senza attraversare edifici; su mobile si gioca con i pulsanti.

**Fase 4 — Gioco**
- HUD, minimappa, nome della via, POI, missioni di consegna, menu e crediti.
- ✅ Una missione completa si può giocare dall'inizio alla fine; i record restano salvati.

**Fase 5 — Rifinitura e deploy**
- Palette, luci, nebbia, suoni, icona e meta tag per la condivisione, README.
- ✅ Build di produzione pubblicata come sito statico e testata su un telefono vero.

**Fase 5b — Rilievo** (fatta su richiesta, era tra gli sviluppi futuri)
- Rilievo da Copernicus DEM GLO-30, scogliere dalle linee OSM, strade livellate, assetto del veicolo sul terreno.
- ✅ Dal ciglio delle scogliere non si scende; le missioni restano completabili.

**Fase 6 — Realismo** ✅

Si lavora una sotto-fase alla volta; alla fine di ognuna ci si ferma con uno screenshot.
Vincoli: solo asset generati da codice o CC0; su mobile almeno 30 fps; preset grafici **Basso / Medio / Alto**
(scelta nel menu, salvata nel browser; default Medio su telefono, Alto su PC).

- **6.1 Nitidezza.** Antialias attivo; `pixelRatio = min(devicePixelRatio, 2)` (1,5 sul preset Basso).
  ✅ I bordi di strade ed edifici non sono più seghettati.
- **6.2 Luce.** Sole direzionale basso e inclinato (luce di pomeriggio), così pareti orientate diversamente
  hanno luminosità diverse; luce emisferica cielo/terra; tone mapping ACES e output sRGB corretto;
  ombre sul preset Alto, macchia d'ombra sotto il veicolo su tutti i preset; ombreggiatura (AO) alla base
  dei muri nei colori dei vertici. ✅
- **6.3 Suolo.** Materiali separati per asfalto (grigio scuro con grana), marciapiedi rialzati con cordolo,
  terreno/sterrato (basolato e lastricato rimossi su richiesta: tutte le vie sono in asfalto); colori ben distinti dagli intonaci. ✅
- **6.4 Facciate.** Muri lunghi divisi in case affiancate (larghezza 6–12 m) con colore, altezza e cornicione
  diversi; finestre con cornice, davanzale e persiane (aperte, chiuse o socchiuse, in modo deterministico);
  balconi in ferro battuto ai piani alti; piano terra con saracinesche, portoni e vetrine; parapetto sui
  tetti piani; grana dell'intonaco e sporco in basso con rumore procedurale nello shader. ✅
  Nella pipeline (`pipeline/build.ts`, «Case affiancate») i `building=terrace` e i blocchi generici
  (`yes`/`residential` OSM e sagome Microsoft) con un lato su strada > 20 m sono tagliati in case vere con linee
  perpendicolari a quel lato, ogni 6–12 m (larghezze dal seed dell'id); ogni casa ha 2–4 piani
  (o `building:levels` del blocco), colore e cornicione propri (`part: 1`, il gioco non la ridivide).
  Non si dividono i blocchi con cortili né quelli che contengono già edifici singoli OSM
  (house/apartments/…); il report stampa i conteggi. Se i pezzi non coprono esattamente l'area del blocco (±1%) il blocco resta intero. Il controllo degli archi non percorribili usa la
  sagoma originale del blocco. ✅
- **6.5 Arredo.** Lampioni, auto parcheggiate, vasi, fili elettrici tra le case, qualche albero e palma da
  OSM; tutto con `InstancedMesh`. ✅ (In OSM ci sono solo 2 alberi e 2 filari: si aggiungono alberi
  decorativi in parchi e prati e palme nelle piazze, segnati `osm: false` nei dati.)
- **6.6 Atmosfera.** Cielo con gradiente e sole, nebbia calda in lontananza. ✅

**Fase 7 — Stile e vita**

Riferimento per il livello di resa (non per gli asset): visuale alta, città fitta e animata.
Si lavora una sotto-fase alla volta, con uno screenshot alla fine di ognuna.
Vincoli: 30 fps su un iPhone recente con preset Medio; LOD e culling per chunk; solo asset generati da codice,
CC0 o dell'autore.

- ✅ **7.1 Telecamera.** Visuale alta e arretrata, FOV ~65, foschia calda in lontananza; skyline lontano visibile
  (edifici a basso dettaglio oltre il raggio dei chunk).
- ✅ **7.2 Facciate modulari.** "Campate" da un texture atlas: finestra con persiane, balcone in ferro battuto,
  tapparella, negozio con insegna, portone, garage. Ogni edificio sceglie in modo deterministico la sequenza di
  campate, il colore dell'intonaco e i cornicioni. Sulle vie principali il piano terra ha negozi con insegne
  generiche (Panificio, Tabacchi, Farmacia, Pescheria, Bar…). Le texture provvisorie sono generate dal codice;
  la pipeline accetta quelle dell'autore in `/assets/facades` (formato nel README) e le converte in KTX2.
- ✅ **7.3 Strade.** Asfalto scuro con rattoppi e macchie, strisce di mezzeria e di bordo, marciapiedi con
  mattonelle e cordolo.
- ✅ **7.4 Vita statica.** Auto parcheggiate sui due lati (modelli low-poly generati, colori vari), alberi grandi e
  palme, lampioni, cassonetti. Tutto con InstancedMesh.
- ✅ **7.5 Vita dinamica.** Traffico sul grafo stradale (auto, Ape, autobus) con precedenza e distanza di
  sicurezza; pedoni come sprite billboard animati sui marciapiedi. Se il giocatore urta un veicolo del traffico,
  quello viene sbalzato di lato e fuori strada: scivola girando su sé stesso, rimbalza sui muri e sparisce dopo
  25 s. Il motocarro non viene respinto e perde solo il 10% della velocità (25% contro un autobus), così non
  resta mai bloccato nel traffico. Anche le auto e i furgoni in sosta non sono più muri fissi: al primo contatto
  l'istanza viene tolta dai dettagli e diventa un veicolo che l'urto sbalza via, poi resta dove si è fermato (il
  test di guida li tiene comunque come ostacoli fissi, il caso peggiore).
- ✅ **7.6 HUD.** Nome della via con quartiere/contrada, orologio di gioco con ciclo giorno/notte, soldi guadagnati
  con le consegne.
  Note: un giorno di gioco dura 24 minuti (si parte alle 7:15, `?time=` per provare altre ore); di notte si
  accendono finestre, vetrine e lampioni. La zona viene dai nomi OSM (località, spiagge, porto); dove non ce ne
  sono si mostra "Centro storico" nel centro e il nome del paese altrove: OSM nel riquadro ha una sola località
  (Magaggiari). Compenso di una consegna: 2,50 € + 1 € ogni 300 m + 4 centesimi per secondo avanzato.

**Scene ricostruite dalle foto** (`config/scenes.ts`)
- Vie rifatte a mano da foto reali, sopra i dati OSM. Gli edifici si scelgono con un punto dentro la sagoma e
  prendono stile, altezza e colori. Gli stili sono `loggia` (palazzina bianca a gradoni con archi e ringhiere
  rosse), `rustico` (telaio in cemento e mattoni), `scheletro` (solo pilastri e solai) e `villa` (tetto a
  padiglione in cotto). Recinzioni, lotti incolti e piante si danno lungo la via (lato, distanza, tratto).
  La via può avere marciapiede da un lato solo in cemento, pali della luce alti e sosta da un lato. Il report
  della pipeline elenca cosa ha trovato.
- ✅ Via Salvatore D'Anna (4 foto Street View).
- ✅ Piazza Duomo (3 foto): piazza in lastre di pietra, palazzi color sabbia di 3 piani con persiane marroni, dehors
  dei bar (ombrelloni, tavolini, fioriere, palme in vaso, lampioni) lungo i lati lunghi e passaggio libero al centro.
  La Chiesa Madre ha una facciata a due ordini con timpano, due campanili con orologio, cella campanaria e
  cupolino, e la navata con tetto a capanna; di notte è illuminata. Il tratto di strada davanti alla chiesa è
  lastricato come in foto, anche se OSM lo segna in asfalto. Lo stile `chiesa` si aggiunge agli stili delle scene.
- ✅ Lungomare Peppino Impastato, primo chilometro da est (5 foto): passeggiata a mare in mattoncini rosati con
  ringhiera bianca a tubi, panchine e scarpata incolta verso gli scogli. La strada è in asfalto, con una linea gialla
  verso il mare e le strisce blu dei parcheggi sul lato monte. Palazzo d'Aumale ha basamento in pietra e merlatura
  (stile `palazzo`) su un lotto spianato, e davanti ci sono i pennoni con le bandiere. Seguono il prato del Piazzale
  del Mediterraneo con le siepi e i lampioni a pastorale, lo spiazzo col cartellone, il muretto rivestito con
  copertina in cotto, i campi con paletti e fili e le case basse bianche. Le scene ora possono usare: marciapiedi a
  tratti, segnaletica, pali per tratti, edifici lungo la via, file di arredo e lotti spianati (`level`).
- ✅ Corso Vittorio Emanuele (way 50782433, 958 m), dai panorami di Google Street View presi dal browser: 16 punti
  ogni 60 m, guardando i due lati. La carreggiata non ha mezzeria e ha auto in sosta sui due lati, con le strisce
  blu sul lato ovest. I marciapiedi sono in cotto, con ficus potati a palla in aiuole quadrate e lampioni in ghisa a
  due lanterne. Le case a schiera sono di 2–3 piani, con intonaci pastello, zoccolo in pietra e persiane marroni.
  Vicino agli incroci non ci sono sosta né arredo, come nella realtà, e chi svolta non ci sbatte contro.
- ✅ Via Roma (way 737640909 e 737640965, 153 m), da 6 panorami di Street View: senso unico stretto, auto in sosta
  negli stalli bianchi sul lato sud, marciapiedi in cotto, lanterne su mensola attaccate alle facciate e case
  senza negozi al piano terra. Tra la piazza e il Corso, sul lato sud, c'è il vecchio edificio in pietra senza
  intonaco (stile `antico`). Nelle vie a senso unico il traffico ora sta al centro della carreggiata.
- ✅ Viale Carlo Alberto Dalla Chiesa (way 628145167, 990 m), da 12 panorami di Street View. Per circa 800 m è un
  viale di ville: muri di cinta intonacati con cancellate e cancelli in ferro, divisi per proprietà e interrotti da
  soli agli incroci e davanti alle case sul filo della strada. Nei giardini ci sono palme, oleandri e pini, e più
  di metà delle case ha il tetto in tegole. La strada ha una linea gialla e il marciapiede largo a sud-est (in
  mattoncini rosati vicino al vivaio), con i pali alti. Negli ultimi 200 m ci sono palazzine di 3–4 piani e
  strisce blu.

---

## 10. Sviluppi futuri (non nell'MVP)

- Modelli 3D più curati per Chiesa Madre e Palazzo d'Aumale.
- Altri veicoli, traffico e pedoni semplici.
- Radio con musica in licenza libera.
- Multiplayer online (server WebSocket, es. Colyseus).
- Altre città, cambiando solo `config/city.ts` e `config/pois.ts`.
