# Terrasini Drive

Gioco di guida 3D nel browser: consegne in motocarro per le strade vere di Terrasini (PA),
ricostruite dai dati OpenStreetMap. Gira su PC e telefono, senza installare niente.
La specifica completa è in `SPEC.md`.

## Come si gioca

Vai al punto **giallo** per ritirare il carico, poi portalo al punto **verde** prima che scada il
tempo. Il tempo parte al ritiro e dipende dalla distanza sul grafo stradale. Più secondi avanzano,
più punti. Guidando vicino ai luoghi della città li "scopri" (33 in tutto). Record e luoghi scoperti
restano salvati nel browser.

| Tastiera | Azione |
|---|---|
| **W A S D** / frecce | guida (**S** da fermo: retromarcia) |
| **Spazio** | freno a mano |
| **H** | clacson |
| **C** | telecamera (vicina / lontana / dall'alto) |
| **M** | mappa grande |
| **N** | audio sì/no |
| **Esc** / **P** | pausa e menu |

Sul telefono compaiono i pulsanti touch: ◀ ▶ per sterzare, GAS e FRENO, più clacson, telecamera e
mappa. Il gioco va in schermo intero al primo tocco e si gioca in orizzontale.

## Sviluppo

```bash
npm install
npm run dev               # gioco su http://localhost:5173/, mappa 2D di debug su /debug/
npm run test:drive        # prove di guida senza grafica (vedi sotto)
npm run build             # controllo dei tipi + build statica in dist/
npm run preview           # serve dist/ in locale
```

`npm run test:drive` fa girare la fisica senza grafica. Controlla:
- un percorso centro → porto;
- che non si entri mai negli edifici;
- la velocità massima;
- 220 urti a 60 km/h;
- che non si entri in mare;
- che fuori strada si vada più piano;
- cinque missioni complete guidate da un pilota automatico;
- che dal ciglio delle scogliere non si possa scendere.

Le auto parcheggiate e i tronchi degli alberi sono ostacoli anche nelle prove.

Parametri URL:
- `?debug` — fps, draw call, triangoli, superficie sotto le ruote. Tasti: **F** wireframe, **B** bordi
  dei chunk, **L** collider degli edifici.
- `?orbit` — telecamera libera invece della guida. Si può aggiungere `&look=x,z&cam=x,y,z` per
  scegliere l'inquadratura (metri, origine = Piazza Duomo) e `&clean` per toglierne etichette e
  suggerimenti.
- `?at=x,z,gradi` — posizione e direzione iniziale del motocarro.
- `?touch` — forza i comandi touch.
- `?play` — salta il menu e parte subito.
- `?quality=low|medium|high` — forza un preset grafico (vedi sotto).
- `?noshadows` — disattiva le ombre.
- `?nodetails` — nasconde balconi, arredo e alberi; `?nolife` — niente traffico né pedoni.
- `?time=21.5` — ora di partenza del gioco (predefinita 7:15; un giorno dura 24 minuti).

## Dati

```bash
npm run data:fetch        # scarica OSM (Overpass) + edifici Overture + rilievo Copernicus → pipeline/raw/
npm run data:build        # elabora → public/data/city.json + public/data/chunks/*.json
```

I dati elaborati sono già in `public/data/` (circa 0,3 MB compressi), quindi questi comandi servono
solo per aggiornarli o per cambiare città.

Se Overpass non è raggiungibile:
1. esegui `npm run data:fetch -- --print-query`;
2. lancia la query su https://overpass-turbo.eu ed esporta il JSON;
3. esegui `npm run data:fetch -- --file <percorso>`.

**Edifici.** Si usano quelli di OSM, più le sagome Microsoft ML (via Overture Maps, scaricate con
DuckDB) dove OSM non ha edifici. Le altezze Microsoft non sono affidabili e vengono ignorate: si
usano valori predefiniti. Per usare una sola fonte: `npm run data:fetch -- --only osm` oppure
`--only overture`.

**Rilievo.** Le quote vengono dal Copernicus DEM GLO-30 (30 m). Si legge solo la finestra della
bbox dal GeoTIFF pubblico su AWS: `npm run data:fetch -- --only dem`. La pipeline lo trasforma in una
griglia ogni 8,3 m (`public/data/terrain.bin`), con alcune correzioni:
- fondale sotto il mare e costa bassa che scende alla battigia;
- gradino netto lungo le scogliere mappate in OSM;
- piccoli picchi isolati smussati;
- strade carrabili livellate, con pendenza massima del 25%.

Senza il DEM la città resta piatta.

**Altre città.** Si cambiano solo `config/city.ts` (bbox, origine) e `config/pois.ts` (luoghi
curati, abbinati per id OSM).


**Nomi di zona (contrade, frazioni).** Una query a parte, su un riquadro ~3 km più largo della città:
`npm run data:fetch -- --only places`. Se Overpass non risponde, stampa la query con
`npm run data:fetch -- --print-query places`, eseguila su https://overpass-turbo.eu, esporta i dati grezzi in JSON
e passali con `npm run data:fetch -- --only places --file <file>`. Poi `npm run data:build`.

## Grafica e suoni

Tutto è generato nel codice, senza texture né modelli esterni.

**Preset grafici.** Si sceglie dal menu (pulsante "Grafica") e la scelta resta salvata. Di default è
Medio su telefono e Alto su PC.

| | Basso | Medio | Alto |
|---|---|---|---|
| Risoluzione massima | 1,5× | 2× | 2× |
| Antialias | sì | sì | sì |
| Ombre del sole | no | no | sì |
| Dettagli delle facciate entro | 130 m | 180 m | 230 m |
| Balconi e arredo entro | 110 m | 150 m | 200 m |

**Luce.** Sole basso di pomeriggio da ovest-sud-ovest, luce emisferica cielo/suolo, tone mapping
ACES. Una macchia d'ombra sotto il motocarro su tutti i preset e muri più scuri alla base.

**Edifici.** Ogni chunk di 250 m diventa una sola geometria. I muri lunghi sono divisi in case
affiancate di 6–12 m, ognuna con colore, altezza, cornicione e parapetto propri. Nello shader sono
disegnati:
- finestre con cornice, davanzale e persiane aperte, chiuse o socchiuse;
- al piano terra portoni, saracinesche, vetrine con insegna e finestrelle con grata;
- grana dell'intonaco, colature e sporco in basso.

Le scelte sono deterministiche: un hash intero, identico in JS e GLSL, decide anche dove stanno i balconi.

**Suolo.** Un materiale procedurale per le strade: asfalto con grana e mezzeria, basolato di pietra
lavica nel centro storico, sterrato e lastricato. I marciapiedi sono rialzati e hanno il cordolo. Il
terreno ha grana e macchie calcolate nello shader.

**Arredo.** Balconi in ferro battuto, lampioni, auto parcheggiate, vasi, alberi e palme sono
`InstancedMesh`: una draw call per tipo, con le istanze più vicine al giocatore. I fili elettrici tra
le case fanno parte della geometria degli edifici. In OSM ci sono solo 2 alberi e 2 filari, quindi la
pipeline aggiunge alberi decorativi in parchi e prati e palme nelle piazze (segnati `osm: false`).

**Cielo.** Una cupola con gradiente, il sole e una foschia calda all'orizzonte, che coincide con la nebbia.

**Suoni.** Sintetizzati con Web Audio: motore a due tempi, gomme, urti, clacson e jingle. L'audio parte
al primo tasto o tocco, come vogliono i browser.

Obiettivi: meno di 150 draw call (in gioco circa 55 su Medio e 90 su Alto, ombre comprese), 60 fps su
PC e almeno 30 fps su telefono.

## Texture delle facciate

Le facciate sono composte di "campate" (una per colonna e per piano) prese da un texture atlas.
Quello provvisorio è disegnato dal codice (`src/world/facadeAtlas.ts`); per vederlo e scaricarlo come
modello apri il gioco con `?atlas`.

**Formato per le tue texture:** `assets/facades/atlas.png`, PNG **RGBA 2048 × 1024**, griglia di
**8 × 4 riquadri da 256 × 256 px**. Ogni riquadro è una campata larga 3,0 m e alta un piano (3,2 m),
con il pavimento sul bordo inferiore. Alfa 0 = intonaco (colore e grana li mette il gioco), alfa 1 =
elemento disegnato. Lascia 4 px trasparenti sul bordo di ogni riquadro.

| Riga | Riquadri (da sinistra) |
|---|---|
| 0 piani alti | persiane verdi aperte, chiuse, socchiuse · marroni aperte, chiuse, socchiuse · azzurre aperte, chiuse |
| 1 piani alti | tapparella a metà, abbassata · finestra moderna · porta-finestra (balcone) persiane verdi, marroni, tapparella · finestrella · finestra con fioriera |
| 2 piano terra | portone in legno, verde · saracinesca · garage con porticina · finestra con grata · vetrina · portoncino a vetri · garage in legno |
| 3 negozi | Panificio, Tabacchi, Farmacia, Pescheria, Bar, Alimentari, Macelleria, Ferramenta (insegna nella fascia 2,8–3,1 m) |

Poi `npm run assets:facades`: converte in `public/textures/facades.ktx2` (UASTC con mipmap) con `toktx`
di [KTX-Software](https://github.com/KhronosGroup/KTX-Software/releases) o `basisu`; senza nessuno dei due
copia il PNG in `public/textures/facades.png`. Il gioco usa nell'ordine KTX2, PNG e atlas provvisorio.

## Pubblicazione

La build è un sito statico: basta caricare il contenuto di `dist/` su un qualsiasi hosting statico,
come GitHub Pages, Netlify o Vercel. I percorsi sono relativi (`base: "./"`), quindi funziona anche
in una sottocartella.

Per avere l'anteprima corretta quando si condivide il link (immagine `og.png`), indica l'indirizzo
pubblico in fase di build:

```bash
SITE_URL=https://tuo-sito.example/terrasini/ npm run build
```

L'icona è in `public/icon.svg`, con le versioni PNG e il `manifest.webmanifest`. Aggiungendo il gioco
alla schermata Home del telefono, si apre a schermo intero.

## Crediti

- Dati © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licenza ODbL.
- Edifici aggiuntivi: Microsoft Building Footprints via
  [Overture Maps Foundation](https://overturemaps.org), licenza ODbL.
- Rilievo: [Copernicus DEM GLO-30](https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model)
  © DLR e.V. 2010-2014 e © Airbus Defence and Space GmbH 2014-2018, fornito nell'ambito di COPERNICUS
  dall'Unione Europea e dall'ESA.
- Grafica 3D con [three.js](https://threejs.org) (MIT).
