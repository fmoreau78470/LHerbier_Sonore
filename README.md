<p align="center"><img src="public/logo-clair.png" width="120" alt="Logo L&rsquo;Herbier sonore"></p>

# L'Herbier sonore

Application desktop légère et multiplateforme (Windows, macOS) pour **écouter, découper, normaliser, cataloguer et archiver** ses propres enregistrements audio selon le standard **UCS (Universal Category System)**, en français.

Esprit d'atelier d'écoute soigné, simple et **non destructif** : les fichiers originaux ne sont jamais modifiés ; chaque extrait validé est exporté vers un dossier cible.

**[Mode d'emploi complet](public/mode-emploi.md)** — le guide d'utilisation, aussi consultable dans l'application (bouton « ? » de l'en-tête).

---

## Publications (releases)

Chaque version est publiée sur [GitHub Releases](https://github.com/fmoreau78470/LHerbier_Sonore/releases) par le workflow CI (`.github/workflows/release.yml`, déclenché par le tag `vX.Y.Z`), avec en pièces jointes :

| Fichier | Plateforme | Rôle |
|---|---|---|
| `LHerbierSonore_X.Y.Z_universal.dmg` | macOS | Image disque à installer — un seul binaire pour Intel et Apple Silicon. |
| `LHerbierSonore_X.Y.Z_x64-setup.exe` | Windows | Installateur interactif (assistant, désinstallation depuis les Paramètres). Vérifie la présence de **FFmpeg/ffprobe** avant installation (propose `winget install Gyan.FFmpeg` si absent ; non bloquant en `/S`). WebView2 Runtime est géré nativement par Tauri (`downloadBootstrapper`). |
| `LHerbierSonore_X.Y.Z_x64_en-US.msi` | Windows | Même programme au format Windows Installer : installation silencieuse ou déployable sur un parc (GPO/Intune). Sans invite interactive (déployer `Gyan.FFmpeg` séparément). |
| `LHerbierSonore_universal.app.tar.gz` | macOS | Application brute, à décompresser et glisser dans Applications — format servi à la mise à jour automatique. |
| `Source code (zip / tar.gz)` | — | Instantanés du code au moment du tag, ajoutés automatiquement par GitHub. |

Le descriptif affiché au-dessus des pièces jointes de chaque release est entretenu dans le champ `releaseBody` de `.github/workflows/release.yml` ; pensez à le maintenir en même temps que cette section si les formats de bundles évoluent. *(Sous Windows, les exécutables CI n'étant pas encore signés numériquement, SmartScreen peut afficher un avertissement au premier lancement : « Informations complémentaires » → « Exécuter quand même ».)*

---

## Architecture

| Couche | Technologie |
|---|---|
| Coquille desktop | Tauri v2 (Rust) |
| Interface | React 18 + TypeScript + Tailwind CSS 4 (Vite 6) |
| Forme d'onde | wavesurfer.js 7 + plugin Regions |
| Traitement audio | FFmpeg / FFprobe (découpe, micro-fondus, normalisation Peak et LUFS) |
| Catalogage | Base UCS complète en français (`src/data/ucs_fr.json`) |

```
LHerbier_Sonore/
├── index.html
├── package.json
├── vite.config.ts
├── tsconfig.json
├── src/                        # Frontend React + TypeScript
│   ├── App.tsx                 # Mise en page 3 colonnes + touche Espace
│   ├── main.tsx
│   ├── index.css               # Thèmes sombre doux / clair apaisant (variables CSS)
│   ├── types.ts
│   ├── components/
│   │   ├── Header.tsx          # En-tête « L'Herbier sonore » + bascule de thème + Paramètres
│   │   ├── SettingsModal.tsx   # Paramètres : destination, format, normalisation, micro-fondus, identifiants du partage d'archivage
│   │   ├── FileList.tsx        # Dossiers mémorisés (re-balayés au démarrage) + fichiers isolés, glisser-déposer
│   │   ├── OutputPanel.tsx     # Panneau de sortie : choix du périphérique, vu-mètre, potard LEVEL
│   │   ├── WaveformPlayer.tsx  # Forme d'onde / spectrogramme, timeline, régions, boucle, zoom, gain d'écoute
│   │   └── CatalogPanel.tsx    # Panneau de catalogage UCS + aperçu du nom + export, renommage, archivage
│   ├── utils/
│   │   ├── exportPresets.ts    # Préréglages d'export (intégrés + personnalisés, localStorage)
│   │   └── ucsHelpers.ts       # Recherche sans accents, mots clés, FXName, nom UCS
│   └── data/
│       └── ucs_fr.json         # Liste UCS v8.2.1 complète (753 CatID) traduite en français
└── src-tauri/                  # Backend Rust (Tauri v2)
    ├── tauri.conf.json
    ├── Cargo.toml
    ├── capabilities/default.json
    └── src/
        ├── main.rs
        └── lib.rs              # Commandes : probe_audio, prepare_preview, is_directory,
                                # scan_files, measure_levels, source_stat,
                                # list_output_devices, set_default_output_device,
                                # export_region (FFmpeg),
                                # rename_source (renommage sans réencodage),
                                # copy_source (archivage : copie vers un
                                # partage, authentification NAS par `net use`)
                                # + protocole peaks:// (cache ReaPeaks)
```

## Fonctionnalités (v0.1.4)

- **Cache de pics instantané (façon REAPER)** : à la première analyse, les crêtes de chaque fichier audio sont écrites au format ReaPeaks de REAPER dans `peaks/<fichier>.reapeaks`, **à côté de la source** — le cache est donc partagé avec REAPER, qui le lit et l'exploite tel quel. Aux lectures suivantes, la forme d'onde s'affiche **instantanément**, sans décodage (transport via les protocoles `asset://`/`peaks://`, écriture atomique). Le cache est invalidé automatiquement si la source change (date de modification ou taille).
- **Bibliothèque par dossiers mémorisés** : déposez (ou ouvrez) un ou plusieurs dossiers — ils sont mémorisés et **re-balayés au démarrage** (commande `scan_files`, sous-dossiers inclus, fichiers audio uniquement) ; les fichiers isolés déposés en direct sont mémorisés tels quels et **retirables un à un** (bouton `×` sur la ligne, retrait aussi de la mémorisation). Quand la liste ne montre plus aucun fichier (tout effacé, dernier dossier retiré…), la **zone de lecture se vide** : lecteur démonté, lecture arrêtée, métadonnées, niveaux et région réinitialisés. La liste, groupée par dossier, persiste d'une session à l'autre.
- **Import et écoute** : glisser-déposer de dossiers et de fichiers audio ; métadonnées techniques (durée, échantillonnage, profondeur de bits, canaux) ; forme d'onde interactive avec **timeline au-dessus** (plugin timeline de wavesurfer, zone jouée et curseur alignés sur la bande), Espace (lecture/pause, inopérant dans les champs de saisie), zoom, boucle de région. Les AIFF sont convertis à la volée en WAV temporaire pour la pré-écoute.
- **Panneau de sortie matériel** : bande repliée au-dessus du panneau de catalogage, dont le premier élément est un bouton cliquable affichant le **périphérique de sortie en cours** et ouvrant un menu à la REAPER (« Périphérique audio ») listant le périphérique système et toutes les sorties avec leurs **noms système** et leur nombre de voies (`(1-2 out)`), coche sur la sortie active. Le routage est différencié par plateforme : sous **Windows** (WebView2) il passe par `setSinkId` (WebAudio) et l'app pré-accorde la permission média dans le profil WebView2 pour que Chromium expose les deviceIds même sans microphone ; sous **macOS** (WKWebView, sans `setSinkId`) le choix définit le **périphérique de sortie par défaut du système** via la commande Rust `set_default_output_device` (CoreAudio), avec un libellé explicatif dans le menu. Le choix est mémorisé et réappliqué à chaque chargement, les erreurs de routage s'affichent dans la bande. Côté Rust, `list_output_devices` fournit les noms système — énumération CoreAudio directe sous macOS (cpal n'y voit qu'une partie des périphériques), cpal sous Windows.
- **Niveaux sonores** : pour chaque fichier chargé, mesure en tâche de fond du **pic d'échantillon en dBFS** (`volumedetect`) et de la **sonorité intégrée LUFS-I** (`loudnorm`, ITU-R BS.1770), affichés dans le panneau déplié du rack.
- **Gain d'écoute (potard LEVEL)** : potentiomètre rotatif (SVG) de −∞ à +24 dB — glisser vertical (Maj = pas fin), molette, double-clic = 0 dB — appliqué dans une chaîne WebAudio dédiée (indépendant du volume du périphérique système) ; il **amplifie** au-delà de l'unité. La **forme d'onde suit le potard** (crêtes remises à l'échelle, zone écrêtée affichée à pleine amplitude) et un **vu-mètre à une barre par voie** (−48 à +6 dBFS, graduation dB, marqueur de crête), affiché **à droite de la forme d'onde**, visualise le niveau écouté. Un limiteur en bout de chaîne protège de l'écrêtage dur.
- **Voies multiples** : autant de formes d'onde et de barres de vu-mètre que la source en comporte (stéréo = 2 formes d'onde empilées + vu-mètre double étiqueté G / D ; mono = 1 + 1).
- **Découpage** : régions tracées et ajustables sur la forme d'onde, micro-fondus d'entrée/sortie paramétrables dans les Paramètres (5 ms par défaut, 0 à 200 ms). **Une seule région à la fois** : le tracé d'une nouvelle efface la précédente dès le début du glisser (pas au relâchement). Un **clic n'importe où sur la forme d'onde** (dans ou hors de la région) déplace la tête de lecture à la position cliquée, en pause comme en lecture ; la **boucle de région** ne reprend le début qu'au franchissement naturel de la fin de région — un clic au-delà de la fin joue jusqu'au bout du fichier, et un clic à l'extrémité droite ne déclenche jamais la fin de piste. Les glissiers de quelques pixels ne créent pas de micro-régions parasites.
- **Marqueurs de repérage** : des repères ponctuels posés pendant l'écoute, sans toucher à la région unique de découpe ni au clic de la forme d'onde (qui reste exclusivement un déplacement de tête). **M** pose un marqueur à la tête (lecture ou pause, anti-doublon ±0,15 s) ; **Maj+M** ouvre une saisie rapide de libellé dans la barre d'outils (position capturée à l'ouverture, Entrée valide, Échap annule) ; **Alt+Flèches** saute au marqueur précédent/suivant ; **Alt+Suppr** supprime le marqueur calé sous la tête ; un **clic sur l'épingle** supprime le marqueur ; un bouton **« Effacer marqueurs »** (visible s'il existe au moins un marqueur) les efface tous. Rendu : fine ligne verticale **pointillée ambre** traversant l'onde et le spectrogramme, surmontée d'une épingle triangulaire dans la bande de timeline, info-bulle au survol (libellé + horodatage). Positionnement impératif recalculé au défilement, au zoom et aux redessins — aligné à tout zoom sans re-rendu React. **Persistance par fichier** dans `localStorage` (`herbier.markers`, indexé par chemin) : les repères d'un fichier long se retrouvent au retour.
- **Montage au clavier pendant l'écoute** (raccourcis inopérants dans les champs de saisie, sous une modale ouverte ou avec Ctrl/Cmd/Alt) : **I / O** posent le point d'entrée / de sortie à la tête de lecture — sans région, I crée de la tête jusqu'à la fin du fichier (tête + 5 s si le reste dépasse 60 s, borné) et O de 0:00 jusqu'à la tête ; si le point est posé de l'autre côté de l'autre borne, la région est réajustée automatiquement (Out repoussé à tête + 2 s, In ramené à tête − 2 s, bornés) pour rester valide. Poser un point coupe la boucle (elle ne s'active pas soudain sur la région fraîchement posée). **Flèches** : tête ±1 s (Maj : ±0,1 s) ; **Début** : tête au début de région (ou 0:00) ; **Échap / Suppr** : effacer la région. Dès qu'une région est active, la plage est affichée près des contrôles : `Sélection : 0:24.5 → 1:54.0 (1:29.5)`.
- **Paramètres (bouton en haut à droite)** : deux onglets — « Destination & format » (destination de l'export : **arborescence UCS** avec racine mémorisée ou **choix du dossier à chaque export**, partage NAS, format de sortie) et « Réglages audio » (bloc horizontal de potards : micro-fondus entrée/sortie, filtre passe-haut, normalisation mode + cible). Les réglages vivent dans les Paramètres et sont lus au moment de l'export.
- **Rack de sortie compact** : bande repliée au-dessus du panneau de catalogage (transporté par **portail React** depuis le lecteur, `#rack-host` réservé par App ; visible seulement un fichier est chargé) — périphérique de sortie et état courant en clair (`HPF …`, `NORM …`, `VOL …`, ~28 px). **Le survol déplie un panneau** ancré au bord droit qui déborde vers la gauche sur la zone centrale : potards **HPF | NORM + CIBLE | LEVEL** et pied Peak / LUFS-I ; la souris qui quitte la bande ou le panneau le replie.
- **Coupe-bas à l'export (passe-haut)** : réglage Désactivé / 80 / 100 / 120 Hz appliqué uniquement à l'export d'un extrait (Butterworth sans résonance, avant fondus et normalisation ; la mesure Peak tient compte du filtrage). Badge `HPF 80 Hz` près du bouton d'export quand le filtre est armé.
- **Écoute : coupe-bas et normalisation** : dans le rack de sortie, potards HPF (Aucun / 80 / 100 / 120 Hz, filtre WebAudio d'écoute), NORM + CIBLE (Off / dBFS / LUFS, cible −36…0 dB, défauts −6 dBFS / −14 LUFS) et LEVEL qui calent la région ou le fichier entier sur la cible pendant l'audition — LEVEL verrouillé à 0 pendant une norm, forme d'onde et gain affichés en conséquence. N'affectent ni le fichier ni l'export.
- **Normalisation et format à l'export** : Aucune, **Peak** (mesure `volumedetect` puis gain vers la cible dBFS) ou **LUFS** (`loudnorm`). Format choisi dans les Paramètres : comme la source (conteneur et codec conservés si PCM/FLAC/ALAC), WAV 32 bits flottant / 24 / 16 bits ou FLAC 24 bits (WAV 24 bits par défaut).
- **Préréglages d'export** (`exportPresets.ts`, menu du bouton splité de `CatalogPanel.tsx`) : le bouton « Exporter l'extrait » devient un **bouton splité** — la zone principale exporte avec les réglages courants (comportement inchangé), le **chevron** à droite ouvre un menu contextuel **au-dessus du bouton**. Trois préréglages intégrés (*Brut / Archive · Comme la source*, *Nettoyage vent HPF 80 Hz · -1 dBFS*, *Diffusion / Montage · -14 LUFS*) définissent chacun un jeu cohérent (format de sortie, passe-haut, normalisation + cible, micro-fondus). Un clic sur une ligne **applique** le préréglage ; le bouton **Export** de la ligne **applique puis exporte** en un geste. Appliquer un préréglage écrit les mêmes clés `localStorage` que les Paramètres (`herbier.outputFormat`, `highPassFreq`, `normalizeEnabled`, `normalization`, `targetDb`, `fadeInMs`, `fadeOutMs`) et notifie `herbier:settings` : la modale Paramètres, le badge `HPF …`, l'aperçu du nom final (`App.tsx` resynchronise `outputFormat`) et la commande Rust `export_region` reflètent immédiatement les valeurs. Le préréglage dont les valeurs correspondent aux réglages courants est marqué « — actif ». **Personnalisation** : « Nouveau préréglage (réglages actuels)… » capture les réglages courants sous un nom, les préréglages personnalisés se suppriment (`×`) ; persistance `herbier.exportPresets` et `herbier.activePresetId`. Le chevron reste utilisable quand l'export est bloqué (aucun CatID) ; « Renommer le fichier » et « Archiver », sans réencodage, sont inchangés.
- **Catalogage UCS en français** : recherche de CatID tolérante aux accents et à la casse (catégorie, sous-catégorie, libellé, synonymes) ; mots clés saisis à la volée (Entrée ou `,`, puces supprimables, 5 max) ; FXName = description courte + mots clés fusionnés sans doublon, avec option « supprimer les accents » et nettoyage des caractères interdits ; CreatorID et SourceID mémorisés ; **Origine et matériel** : champs structurés Lieu, Enregistreur, Microphone et Perspective (grille 2×2 au-dessus de la description libre), chacun doté d'une **autocomplétion par historique** (`AutocompleteInput.tsx` : suggestions à l'ouverture et filtrage insensible aux accents/casse pendant la saisie, navigation clavier, suppression d'une entrée erronée au survol, historique par champ dans `localStorage` avec fréquence et date d'usage, mémorisation automatique à chaque export) — Perspective propose en plus les suggestions UCS Proche/Moyenne/Lointaine ; description libre strictement séparée (contexte, météo, matériel…) ; aperçu dynamique `CatID_FXName_CreatorID_SourceID_Enregistreur_Microphone.wav` (segments vides omis, l'enregistreur et le micro complètent le nom quand ils sont renseignés). L'export est bloqué (bouton grisé, message « Choisissez une catégorie ») tant qu'aucun CatID n'est sélectionné, et le bouton **Réinitialiser** vide la catégorie, la recherche, les mots clés, les champs Origine et matériel et le SourceID en conservant le CreatorID mémorisé.
- **Métadonnées intégrées aux fichiers exportés** : à l'export WAV, FFmpeg écrit les chunks RIFF/BWF (`-write_bext 1 -rf64 auto`) — `title`/INAM = FXName complet, `artist`/IART = CreatorID, `album`/IPRD = SourceID, `genre`/IGNR = CatID + libellé de catégorie, `comment`/ICMT et `description`/bext = description libre seule — plus un **chunk ID3v2.4** (`id3 `) portant une balise TXXX dédiée par champ : `UCS_CatID`, `UCS_Category`, `UCS_SubCategory`, `UCS_Keywords` (mots clés séparés par des virgules), `UCS_Location`, `UCS_Recorder`, `UCS_Microphone`, `UCS_MicPerspective` (tailles « syncsafe », textes UTF-8 : relus par FFprobe/FFmpeg, Reaper et Soundminer). Les champs bext `originator` (CreatorID, défaut « L'Herbier sonore ») et `originator_reference` (CatID + SourceID, 32 caractères max) complètent la norme BWF. Au chargement d'un fichier catalogué, ces balises individuelles sont relues (`read_source_tags` via FFprobe) et re-remplissent séparément chaque champ du panneau.
- **Catalogage d'un fichier déjà conforme UCS** : au chargement, un nom `CatID[-UserCategory]_FXName_CreatorID[_SourceID].ext` pré-remplit la catégorie, la description, le CreatorID et le SourceID (mots clés remis à zéro pour être complétés) ; l'export devient alors un **renommage sur place** (bouton « Renommer le fichier ») — le fichier importé est renommé avec le nom UCS reconstruit, sans réencodage, sans changement de format ni normalisation, et **ses métadonnées sont réécrites** (copie de flux ffmpeg + chunk ID3) pour refléter les champs complétés. Après le renommage, la liste de fichiers est re-balayée et le fichier renommé est rechargé.
- **Archivage des sources conformes UCS** : à côté de « Renommer le fichier », le bouton **« Archiver »** copie le fichier **tel quel** (nom inchangé, source conservée) vers la destination d'archivage — racine UCS + dossier de la catégorie, ou dossier choisi (réglage « destination » des Paramètres) ; anti-collision `-01`, `-02`… Pour un **partage protégé (NAS)**, les champs « Utilisateur / Mot de passe du partage » des Paramètres (stockés dans le profil, en clair) permettent une connexion Windows automatique (`net use`, sans persistance) — en cas d'erreur 1219 (connexion existante avec un autre identifiant vers ce serveur), les connexions existantes sont fermées puis la connexion reprend avec les identifiants fournis.
- **Vue spectrogramme** : bascule **Onde / Spectre** dans la barre d'outils du lecteur (ou touche **S**, mémorisée `herbier.viewMode`) — plugin officiel `spectrogram` de wavesurfer.js 7, FFT 2048 + fenêtrage Hann, échelle **logarithmique 20 Hz – 20 kHz** (graduations rondes sur le bord gauche, bornées au Nyquist), **un spectrogramme par voie étiqueté G / D** (stéréo = 2 empilés, mono = 1 sans étiquette), FFT en web worker, **étalonnage automatique** (`autoGain`) qui porte le maximum du fichier au sommet de la palette pour un rendu lisible quel que soit le niveau d'enregistrement. Le spectrogramme est posé sous la règle de temps (qui reste visible) et la forme d'onde rendue transparente : **régions, curseur, timeline, clic et glisser restent identiques** et synchronisés (zoom et redessins relancent le rendu). Palettes adaptées aux thèmes (sombre : charbon → vert sauge → ambre → blanc chaud ; clair : blanc cassé → vert sauge → vert forêt → bleu profond → ocre). Le plugin est enregistré auprès de wavesurfer (`registerPlugin`, indispensable à son insertion dans le DOM et à son premier rendu) et reçoit un **vrai buffer décodé** : quand la forme d'onde vient du cache ReaPeaks, wavesurfer ne détient qu'un pseudo-buffer fabriqué à partir des pics (rythme égal à la densité de pics) — l'app détecte ce cas et décode le fichier à la volée (`decodeAudioData`, mémorisé par fichier) pour fournir l'audio réel à la FFT. Le plugin est détruit au retour en vue Onde, au changement de fichier et quand la liste se vide ; le cache ReaPeaks n'est pas affecté. Repérage des parasites : vent et manipulations (basse fréquence), bourdonnements 50 Hz, sirènes lointaines.
- **Coche d'archivage** : chaque source exportée, renommée ou archivée porte une coche ✓ **à gauche du nom** dans la liste (« Déjà exporté au moins une fois »). Un clic sur la coche **réinitialise** le marqueur du fichier ; le bouton **« Effacer ✓ »** de l'en-tête de la liste réinitialise tous les marqueurs affichés. Le marqueur persiste d'une session à l'autre (`herbier.processed`). Le message de résultat d'une opération (renommage, archivage, export) s'efface au chargement d'un autre fichier.

## Transposer l'environnement de développement sur un autre ordinateur

Le dépôt contient tout le code ; seuls les outils doivent être installés, puis `npm install` restaure les dépendances. Procédure complète pour Windows et macOS.

### 1. Installer les outils

**Windows 10/11** (PowerShell en administrateur pour winget) :

```powershell
# Node.js 22 LTS
winget install OpenJS.NodeJS.LTS

# Rust (rustup, cible MSVC par défaut)
winget install Rustlang.Rustup
# ou : https://win.rustup.rs/x86_64 -> rustup-init.exe -y

# Outils de compilation C++ (linker MSVC, ~2 Go) — requis par Rust/Windows
winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# FFmpeg
winget install Gyan.FFmpeg
```

**macOS 10.15+** (Terminal) :

```bash
# Outils de compilation Apple (clang, git)
xcode-select --install

# Homebrew si absent : https://brew.sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

# Node.js, Rust, FFmpeg
brew install node@22 rustup ffmpeg
```

Vérification avant d'aller plus loin — les cinq commandes doivent répondre :

```bash
node --version     # v22.x
npm --version
rustc --version    # 1.80+
cargo --version
ffmpeg -version    # 7.x conseillé (6.x accepté)
```

### 2. Cloner et lancer

```bash
git clone https://github.com/fmoreau78470/LHerbier_Sonore.git
cd LHerbier_Sonore
npm install          # dépendances JS
npm run tauri dev    # compile le backend Rust (5-10 min au premier lancement) et ouvre la fenêtre
```

Rien d'autre : la première compilation Rust télécharge toutes les crates, puis `npm run tauri dev` se relance en quelques secondes. Build de production : `npm run tauri build`.

### 3. Points d'attention selon la machine

- **FFmpeg introuvable** : l'application appelle `ffmpeg`/`ffprobe` depuis le `PATH` (complété des emplacements Homebrew sous macOS, et WinGet `Links`/`Packages\Gyan.FFmpeg*\*\bin`, Chocolatey et Scoop sous Windows). Sous Windows, l'installateur NSIS (`-setup.exe`) vérifie automatiquement leur présence et propose l'installation via `winget`. Vérifier avec `ffmpeg -version` et `ffprobe -version` dans un *nouveau* terminal.
- **Windows / erreur `link.exe failed`** : les Build Tools C++ (étape 1) manquent ; relancer l'installation de la charge `VCTools` et rouvrir le terminal.
- **Windows / toolchain MinGW (`x86_64-pc-windows-gnu`)** : si `cargo`, `rustc` ou `gcc` semblent introuvables dans un terminal déjà ouvert, recharger le `PATH` combiné (`User` + `Machine`). Dans `src-tauri/Cargo.toml`, `crate-type = ["rlib"]` évite la limite PE/COFF de 65 535 symboles exportés (`ld.exe: error: export ordinal too large`) provoquée par `cdylib` sous MinGW.
- **Déploiement d'une release** : suivre les consignes de [AGENTS.md](AGENTS.md) — après le push d'un tag `vX.Y.Z`, vérifier le run GitHub Actions jusqu'à sa fin (`success`) et confirmer que la release est publiée (`draft: false`) avec toutes ses pièces jointes.
- **macOS première exécution** : macOS peut demander d'autoriser l'app dans Réglages → Confidentialité et sécurité (Gatekeeper) ; les cibles officielles sont `aarch64-apple-darwin` (Apple Silicon) et `x86_64-apple-darwin`.
- **Port 5173 occupé** : Vite doit écouter strictement sur 5173 (configuré dans `vite.config.ts`) ; libérer le port ou ajuster `devUrl` dans `src-tauri/tauri.conf.json` en même temps.
- **AIFF** : la pré-écoute convertit à la volée via FFmpeg — sans FFmpeg dans le PATH, les AIFF ne se chargeront pas (WAV/FLAC/MP3 restent lisibles).

### 4. Seulement si Node.js n'est pas installable normalement

Sur une machine sans droits administrateur, Node peut être posé en zip sans installation :

1. Télécharger `node-v22.x.x-win-x64.zip` sur https://nodejs.org/dist/ (ou `.pkg`/`tar.gz` sur macOS), décompresser où vous avez le droit d'écrire.
2. Ajouter le dossier au PATH utilisateur :
   - Windows (PowerShell, sans admin) : `[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';C:\chemin\vers\node', 'User')`
   - macOS : ajouter `export PATH="/chemin/vers/node/bin:$PATH"` à `~/.zshrc`.
3. Rouvrir le terminal et vérifier `node --version`.

## Journal des évolutions

### 0.1.24 — Vérification des mises à jour à chaque démarrage (20 décembre 2026)

- **Badge de mise à jour affiché automatiquement au démarrage** (`src/utils/updates.ts`, `Header.tsx`) : le throttle de 24 h (`herbier.lastUpdateCheck` en localStorage) était supprimé — il enregistrait l'horodatage même quand aucune vérification n'était refaite et masquait le badge « Mise à jour disponible » au lancement. La dernière version publiée est désormais lue sur l'API GitHub Releases **à chaque démarrage** (une requête par lancement, très en dessous du quota API). Le **badge de version est cliquable** : il relance le contrôle à la demande avec retour transitoire « Vérification… », « À jour » ou « Vérification impossible ». Le badge de mise à jour porte le libellé « Mise à jour disponible », avec la version et la première ligne des notes en info-bulle ; un clic ouvre la page des releases via la commande Rust `open_url`. Doc README et mode d'emploi mises à jour en conséquence.

### 0.1.23 — Vérification des prérequis dans le setup Windows et résolution FFmpeg WinGet (20 décembre 2026)

- **Vérification automatique de FFmpeg/ffprobe dans l'installateur Windows NSIS** (`src-tauri/windows/hooks.nsh`, `src-tauri/tauri.conf.json` → `bundle.windows.nsis.installerHooks`) : avant la copie des fichiers, le hook `NSIS_HOOK_PREINSTALL` contrôle la présence de `ffmpeg.exe` et `ffprobe.exe` via PowerShell 32 bits (`$SYSDIR\WindowsPowerShell\v1.0\powershell.exe`) en lisant les `PATH` **`Machine` + `User`** depuis le registre (évite les faux négatifs quand le `PATH` hérité est obsolète). Si absents et `winget` disponible, propose d'installer `Gyan.FFmpeg` automatiquement (console visible) puis revérifie ; en cas de refus, d'échec ou d'absence de `winget`, affiche les instructions manuelles avec choix OK/Annuler. Le mode silencieux (`/S`) reste non bloquant (`/SD IDNO` / `/SD IDOK`). WebView2 Runtime est déjà géré par Tauri (`downloadBootstrapper`) ; le paquet MSI reste non interactif pour les déploiements GPO/Intune.
- **Résolution FFmpeg/ffprobe étendue sous Windows** (`candidate_dirs`, `resolve_program` dans `src-tauri/src/lib.rs`) : ajout de l'extension `.exe` lors de la recherche Windows et ajout des dossiers courants WinGet (`%LOCALAPPDATA%\Microsoft\WinGet\Links` et `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin`), Chocolatey (`%ProgramData%\chocolatey\bin`) et Scoop (`%USERPROFILE%\scoop\shims`). L'application retrouve ainsi immédiatement `ffmpeg.exe`/`ffprobe.exe` même lancée depuis la fin du setup juste après `winget`, sans redémarrage de session.
- **Build Windows MinGW & suivi des releases** (déjà intégrés depuis `1f7a98b` / `ea10978`) : passage de `crate-type` à `["rlib"]` dans `src-tauri/Cargo.toml` pour éviter l'erreur MinGW `ld.exe: error: export ordinal too large`, alignement de `package-lock.json` (`0.1.18` → `0.1.22` puis `0.1.23`), et ajout de [AGENTS.md](AGENTS.md) imposant la vérification complète de la disponibilité des releases GitHub après chaque push de tag.

### 0.1.22 — Préréglages d'export dans le bouton « Exporter l'extrait » (19 décembre 2026)

- **Bouton d'export splité** (`CatalogPanel.tsx`) : la zone principale conserve l'export avec les réglages courants ; le chevron à droite ouvre un menu contextuel au-dessus du bouton listant les préréglages d'export (fermeture au clic extérieur et sur Échap).
- **Préréglages intégrés et personnalisés** (`src/utils/exportPresets.ts`) : trois préréglages prêts à l'emploi (*Brut / Archive · Comme la source*, *Nettoyage vent HPF 80 Hz · -1 dBFS*, *Diffusion / Montage · -14 LUFS*), chacun définissant format de sortie, passe-haut, normalisation + cible et micro-fondus. Un clic sur une ligne **applique** le préréglage ; le bouton « Export » de la ligne **l'applique puis exporte** immédiatement. « Nouveau préréglage (réglages actuels)… » capture les réglages courants sous un nom, les préréglages personnalisés se suppriment (`×`). Persistance `herbier.exportPresets` et `herbier.activePresetId`.
- **Cohérence avec les Paramètres** : appliquer un préréglage écrit les clés `localStorage` des Paramètres et notifie `herbier:settings` — la modale Paramètres, le badge `HPF …`, l'aperçu du nom final (`App.tsx` resynchronise `outputFormat` sur cet événement) et la commande Rust `export_region`, qui relit le localStorage au clic, reflètent les valeurs du préréglage. Le marqueur « — actif » compare les valeurs persistées au préréglage (il disparaît si un réglage est retouché). Le chevron reste utilisable quand l'export est bloqué (aucun CatID, mêmes messages d'aide) ; « Renommer le fichier » et « Archiver », sans réencodage, et les réglages d'écoute du rack de sortie sont inchangés.

### 0.1.21 — Fichiers lisibles dans l'app installée : résolution de ffmpeg/ffprobe (18 décembre 2026)

- **Binaires externes retrouvés même lancée depuis le Finder** (`new_command`, `src-tauri/src/lib.rs`) : dans l'app packagée, aucun fichier ne se chargeait (« Impossible de charger ce fichier ») alors que `tauri dev` fonctionnait. Cause : `ffprobe`/`ffmpeg` étaient résolus par le seul `PATH` du processus — une app macOS lancée depuis le Finder reçoit un `PATH` minimal (`/usr/bin:/bin:/usr/sbin:/sbin`) qui ignore Homebrew, là où un terminal le fournit complet. La commande résout désormais le programme contre le `PATH` complété de `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` et `/bin` ; affecte toutes les commandes externes (sonde ffprobe, mesure des niveaux, conversion AIFF, export). Tests unitaires dont un avec un `PATH` volontairement réduit façon Finder.

### 0.1.20 — Routage audio résilient au renommage des périphériques (18 décembre 2026)

- **Recherche du périphérique par comparaison souple** (`set_default_output_device`, `src-tauri/src/lib.rs`) : le choix mémorisé (`herbier.outputDevice`) est le **nom système** du périphérique, comparé jusqu'ici par égalité exacte. Une mise à jour macOS renomme le son intégré (« Haut-parleurs de Mac mini » → « Haut-parleurs Mac mini ») et certains pilotes ajoutent une espace finale au libellé (ex. « eqMac Export ») : la correspondance échouait et la sortie était refusée (« périphérique de sortie introuvable »). La comparaison ignore désormais la casse et les espaces de bord.
- **Repli automatique sur la sortie système** (`WaveformPlayer.tsx`) : si le périphérique sauvegardé n'existe plus côté système (renommage après mise à jour, débranchement…), l'app repasse automatiquement sur le **périphérique de sortie par défaut du système** au lieu de bloquer la lecture, avec le message « périphérique « … » introuvable : sortie sur le périphérique système » dans la bande de sortie ; le message reste affiché jusqu'au prochain choix dans le menu. Le repli s'applique aux deux points de routage : construction de la chaîne WebAudio et changement de périphérique.

### 0.1.19 — Sortie audio fonctionnelle sous macOS (17 décembre 2026)

- **Choix du périphérique de sortie différencié par plateforme** (`WaveformPlayer.tsx`, `OutputPanel.tsx`, `src-tauri/src/lib.rs`) : sous Windows (WebView2) le routage reste assuré par `AudioContext.setSinkId` ; sous macOS, WKWebView n'expose pas `setSinkId` — le message « changement de sortie non pris en charge par ce moteur » s'affichait et le choix était inopérant. La sélection définit désormais le **périphérique de sortie par défaut du système** via la nouvelle commande Rust `set_default_output_device` (CoreAudio : `kAudioHardwarePropertyDefaultOutputDevice`, avec `coreaudio-sys`/`core-foundation-sys` en dépendances ciblées macOS) ; la webview suit ce défaut. Un libellé dans le menu signale ce comportement (« macOS : le choix redéfinit la sortie par défaut du système ») ; l'identifiant mémorisé (`herbier.outputDevice`) y est le nom système du périphérique.
- **Liste des périphériques fidèle au panneau Son** (`list_output_devices`) : l'énumération cpal ne voyait qu'une partie des sorties sous macOS récent (un seul périphérique sur une machine en cinq). Sous macOS, la liste vient d'une énumération CoreAudio directe — périphériques vivants avec au moins une voie de sortie (filtre `kAudioDevicePropertyStreamConfiguration` côté sortie), noms lus via `kAudioObjectPropertyName` — soit la même liste que le panneau Son du système. Sous Windows, l'énumération cpal (MMDevice) est conservée, inchangée. Les récepteurs AirPlay (ex. Volumio) n'apparaissent que lorsqu'ils sont actifs : CoreAudio ne les expose pas tant qu'ils ne sont pas connectés, contrairement au panneau Son qui les affiche de mémoire.

### 0.1.18 — Mode d'emploi, vérification des mises à jour, logo (15 décembre 2026)

- **Mode d'emploi intégré** : le guide complet vit dans `public/mode-emploi.md` — source unique, servi en local par l'application (copié dans `dist/` au build) et rendu tel quel par GitHub, lié depuis le README. Bouton **« ? »** dans l'en-tête : une modale charge ce fichier et le rend avec un petit convertisseur markdown maison (`src/utils/markdown.ts`, HTML d'abord échappé — aucune injection possible), stylé pour les deux thèmes (`src/components/HelpModal.tsx`, styles `.help-doc` dans `index.css`). Fermeture par Échap ou clic hors de la modale, rendu mis en cache pour la session.
- **Vérification des mises à jour** (`src/utils/updates.ts`) : au démarrage, la dernière version publiée est lue sur l'API GitHub Releases du dépôt (comparaison semver, une requête par lancement). Si une version plus récente existe, un badge **« Mise à jour disponible »** apparaît dans l'en-tête à côté du numéro de version, avec la version et la première ligne des notes en info-bulle ; un clic ouvre la page des versions dans le navigateur par défaut via la commande Rust `open_url` (`src-tauri/src/lib.rs`, réutilise le lancement masqué `CREATE_NO_WINDOW` et refuse toute URL non http(s)). Le badge de version lui-même est **cliquable** : il relance le contrôle avec retour transitoire « Vérification… », « À jour » ou « Vérification impossible ». Rien n'est téléchargé ni installé automatiquement.
- **Logo et icônes** : nouveau visuel feuille + forme d'onde en versions claire (fond crème) et sombre (fond noir). Jeu d'icônes Tauri entièrement régénéré depuis la version sombre (`tauri icon` : `icon.ico`, `icon.png`, `icon.icns`, toutes tailles, logos Windows Store, Android, iOS). L'en-tête affiche le logo (30 px, coins arrondis) dans la version correspondant au thème ; le README s'ouvre sur la version claire (`public/logo-clair.png`).

### 0.1.17 — Console ffmpeg masquée, version affichée dans le header (15 décembre 2026)

- **Fenêtre cmd supprimée dans l'exe** (`src-tauri/src/lib.rs`) : chaque appel à `ffmpeg`/`ffprobe` (sondage au chargement d'un fichier, mesures de niveaux, normalisation, exports) ouvrait une invite de commandes éphémère sous Windows. Tous les appels passent désormais par un helper `new_command()` qui pose le drapeau `CREATE_NO_WINDOW` (`0x0800_0000`) via `CommandExt`, comme le faisait déjà `net use` — pas d'effet sur les autres plateformes.
- **Version affichée dans le header** (`Header.tsx`) : un badge discret « v0.1.17 » à côté du titre, lu au démarrage par l'API Tauri `getVersion()` (source : `tauri.conf.json`, couverte par la permission `core:default`), masqué si la lecture échoue.

### 0.1.16 — Marqueurs de repérage, aide restructurée (15 décembre 2026)

- **Marqueurs de repérage** (`WaveformPlayer.tsx`) : **M** pose un repère ponctuel à la tête de lecture (lecture ou pause), avec anti-doublon à ±0,15 s ; **Maj+M** ouvre une saisie de libellé inline dans la barre d'outils (position capturée à l'ouverture, l'écoute continue) ; **Alt+Flèches** saute au marqueur précédent/suivant ; **Alt+Suppr** supprime le marqueur sous la tête ; clic sur l'épingle = suppression individuelle ; bouton **« Effacer marqueurs »** près du basculeur Onde/Spectre, visible seulement s'il existe des marqueurs. Le garde clavier accepte désormais Alt pour ces seuls combos (Ctrl/Maj inchangés). Aucune interférence avec la région unique ni le clic : les marqueurs ne passent pas par le plugin Regions, ils sont rendus dans une **couche DOM impérative** au-dessus du conteneur wavesurfer (ligne pointillée ambre + épingle triangulaire dans la bande de timeline, info-bulle survol), repositionnée au défilement, au zoom, au redimensionnement et aux événements `redraw` — sans re-rendu React. **Persistance par fichier** : `herbier.markers` en localStorage, indexé par chemin (entrée supprimée quand le fichier n'a plus de marqueurs).
- **Aide du lecteur restructurée** : le paragraphe dense sous la forme d'onde devient une grille de quatre groupes étiquetés — Lecture, Région, Marqueurs, Vue & zoom — séparés par des points médians.

### 0.1.15 — Suppression de l'onglet Interface et du mode flottant (15 décembre 2026)

- **Onglet « Interface » retiré des Paramètres** : retour à deux onglets (« Destination & format », « Réglages audio »). Le rack au-dessus du catalogue, replié au survol, rendait ses deux réglages sans objet.
- **Mode flottant supprimé** (`OutputPanel.tsx`) : la palette déplaçable (poignée ⠿, repli ▸ / ▾, position mémorisée) et ses clés localStorage (`herbier.rackFloating`, `herbier.rackCollapsed`, `herbier.rackPos`) disparaissent, avec les props `floating`/`meterHeight` et le listener `herbier:settings` associé de `WaveformPlayer.tsx`.
- **Hauteur des vu-mètres fixe** : retour à la hauteur par défaut de 168 px (défaut du composant `LedMeter`), la clé `herbier.meterHeight` n'est plus lue ni écrite.

### 0.1.14 — Rack de sortie compact au-dessus du catalogue, déplié au survol (15 décembre 2026)

- **Rack déplacé au-dessus du panneau de catalogage** (`App.tsx`, `WaveformPlayer.tsx`) : après un passage éphémère au-dessus de l'en-tête du fichier (trop de place), le rack horizontal quitte la zone principale — la colonne de droite du lecteur est supprimée et la forme d'onde récupère la largeur. Le rack est rendu par **portail React** (`createPortal`) dans un emplacement `#rack-host` réservé par App au-dessus de l'`aside` de catalogage (wrapper colonne, aside étiré en hauteur par variante `[&>aside]`) ; il n'apparaît qu'un fichier est chargé, comme le lecteur.
- **Replié par défaut, déplié au survol** (`OutputPanel.tsx`) : la bande repliée (~28 px) affiche le **périphérique de sortie** et l'état courant en clair — `HPF Aucun/… Hz`, `NORM Off/dBFS/LUFS`, `VOL ±… dB` — plus une flèche ▾ indicatrice. Le **survol déplie un panneau** ancré au bord droit de la colonne catalogue et débordant vers la gauche sur la zone centrale (les quatre potards ne tiennent pas dans 22rem) : ordre **HPF | NORM + CIBLE | LEVEL** séparés par des filets, **Peak / LUFS-I** à droite. La souris qui quitte la bande ou le panneau le replie immédiatement (le panneau est enfant de la bande : le passage de l'un à l'autre ne clignote pas) ; le menu des périphériques passe au-dessus du panneau déplié (z-index 90 contre 70).
- **Mode flottant reformaté** : la case « Rack flottant et repliable » de l'onglet Interface détache désormais une **bande horizontale** (au lieu de la palette verticale de 200 px) — poignée ⠿, bouton périphérique, erreurs de routage et repli ▸ / ▾ dans la barre de titre, potards et Peak / LUFS-I dans le corps ; position par défaut recalée vers le haut droit de la fenêtre.
- Le réglage « Hauteur des vu-mètres » de l'onglet Interface pilote toujours les barres affichées à droite de la forme d'onde (une par voie, libellés G / D).

### 0.1.13 — Onglet Interface : rack flottant et repliable, vu-mètres à droite de la forme d'onde (15 décembre 2026)

- **Onglet « Interface » dans les Paramètres** : troisième onglet avec un curseur de **hauteur des vu-mètres** (120–280 px, pas de 8, défaut 168, persisté `herbier.meterHeight`) et une case **« Rack flottant et repliable »** (`herbier.rackFloating`). Chaque réglage est persisté immédiatement et notifié par l'événement `herbier:settings` — l'interface se met à jour en direct, sans rouvrir l'application.
- **Rack flottant** (`OutputPanel.tsx`) : quand la case est cochée, le rack de préécoute quitte la colonne de lecture et devient une **palette fixée à l'écran** (200 px, ombre portée) avec une barre de titre regroupant la **poignée ⠿** (déplacement par capture de pointeur, position bornée à la fenêtre), le **menu des périphériques de sortie** (inchangé, outside-click compris) et un bouton de **repli ▸ / ▾**. Replié, le rack ne laisse que sa barre de titre. Position (`herbier.rackPos`, JSON) et repli (`herbier.rackCollapsed`) sont mémorisés d'une session à l'autre ; le défaut s'ancre au bord droit de la fenêtre.
- **Vu-mètres déplacés à droite de la forme d'onde** : le bloc forme d'onde devient une rangée (onde + vu-mètres), les barres centrées verticalement sur l'onde — une **barre segmentée par voie** (échelle commune −48 à +6 dBFS, crête par voie) avec libellés **G / D** au-dessus des barres en stéréo (numéros de voie au-delà, rien en mono). Leur hauteur suit le réglage de l'onglet Interface. Le rack, allégé, ne contient plus que le bandeau du périphérique, les potards LEVEL, HPF, NORM/CIBLE et le pied Peak / LUFS-I — **Peak et LUFS-I migrent dans le rack** (footer à bordure supérieure, les deux modes), le bloc dupliqué sous le panneau est supprimé et les props `analysers`/`theme`/`meterHeight` quittent `OutputPanel` au profit de `WaveformPlayer`.

### 0.1.12 — Spectrogrammes par voie étiquetés, échelle 20 Hz – 20 kHz, potard HPF fiabilisé (15 décembre 2026)

- **Spectrogrammes par voie, étiquetés G / D** (`WaveformPlayer.tsx`) : en mode Spectre, un spectrogramme par voie est réellement visible — la hauteur passée au plugin est désormais la hauteur **de chaque voie** (le plugin l'interprète ainsi et empile les voies lui-même ; elle était auparavant la hauteur totale du wrapper, la 2e voie se retrouvait rognée par le débordement masqué), et le wrapper du plugin reçoit la hauteur exacte des voies empilées. Chaque voie porte une étiquette **G** (haut) / **D** (dessous) dans la marge — étiquettes posées seulement à partir de deux canaux, le mono n'en a pas.
- **Échelle de fréquences 20 Hz – 20 kHz garantie** : les étiquettes du plugin (en nombre `hauteur/256×5`, souvent non entier) s'arrêtaient avant le haut de l'échelle (7,3 kHz pour 120 px, 15,2 kHz pour 160 px). Elles sont remplacées par une **échelle maison** : graduations rondes 20, 50, 100, 200, 500 Hz, 1, 2, 5, 10 et 20 kHz réparties en logarithmique sur chaque voie (bornée au Nyquist pour les faibles taux d'échantillonnage, bornage de 8 px aux extrémités), identique quelle que soit la hauteur.
- **Mode Spectre plus lisible** : hauteur par voie élargie (160 px en mono, 120 px par voie en stéréo, contre 96 px auparavant) et restaurée au retour en vue Onde ; le spectrogramme est posé **sous la règle de temps** (24 px), qui redevient visible en mode Spectre — curseur de lecture et régions restent alignés sur la zone des spectres.
- **Potard HPF : plus de « undefined Hz »** (`Knob.tsx`) : la position normalisée est bornée à [0, 1] à la molette comme au glisser — avant, un cran de molette au-delà de la butée (120 Hz) dépassait la dernière position du tableau et affichait « undefined Hz ». Le bornage protège aussi le potard CIBLE et les fondus des Paramètres, qui auraient pu franchir leurs bornes par le même chemin.

### 0.1.11 — Coupe-bas et normalisation, à l'écoute comme à l'export (15 décembre 2026)

- **Coupe-bas (passe-haut) à l'export** : nouveau réglage « Filtre passe-haut » des Paramètres (Désactivé / 80 / 100 / 120 Hz, persisté `herbier.highPassFreq`) — retire le grave sous la coupure (Butterworth `highpass=f=<hz>:poles=2`, sans résonance) pour nettoyer vent et manipulations, **uniquement à l'export d'un extrait** (jamais au fichier original, ni au renommage ou à l'archivage, qui restent sans réencodage). Chaîne FFmpeg réordonnée : passe-haut → micro-fondus → normalisation, et la passe de mesure `volumedetect` applique le même filtre quand la normalisation Peak est active, pour que le gain atteigne exactement la cible dBFS après filtrage. Un badge discret `HPF 80 Hz` près du bouton « Exporter l'extrait » rappelle que le filtre est armé.
- **Coupe-bas d'écoute (potard HPF)** : potard rotatif 4 crans (Aucun / 80 / 100 / 120 Hz, persisté `herbier.monitorHighPass`) sous le vu-mètre — filtre Butterworth WebAudio (BiquadFilter, Q = 1/√2) inséré entre la source et le gain d'écoute ; « Aucun » bypass (type allpass) sans recâblage. N'affecte ni le fichier ni l'export.
- **Normalisation d'écoute (NORM + CIBLE)** : sélecteur 3 positions (Off / dBFS / LUFS, persisté `herbier.monitorNorm`) et potard de cible (−36 à 0 dB, pas 0,5, Maj = 0,1) à côté du HPF — cale la région sélectionnée (mesure dédiée `measure_levels` avec bornes, cache par région) ou le fichier entier (niveaux déjà mesurés) sur la cible pendant l'écoute. Cibles par défaut par mode : −6 dBFS / −14 LUFS (double-clic CIBLE pour y revenir). Quand une norm est active, le potard LEVEL est **verrouillé à 0** (grisé, interactions ignorées) et la **forme d'onde suit le gain de norm** (crêtes remises à l'échelle, écrêtage affiché à ±1). Le **gain réellement appliqué** est affiché dans la zone NORM (« Gain +4,5 dB », couleur accent une fois la mesure disponible, « Mesure… » pendant le calcul).
- **Potard générique et Paramètres repensés** : nouveau composant partagé `Knob.tsx` (arc 270°, crans optionnels, glisser vertical, molette avec Maj = pas fin, double-clic de réinitialisation, état grisé) — les potards HPF/NORM/CIBLE d'écoute comme ceux des Paramètres en dérivent. Les Paramètres s'organisent en **deux onglets** : « Destination & format » (destination, racine UCS, partage NAS, format de sortie) et « Réglages audio » — un bloc horizontal de trois colonnes reprenant les mêmes contrôles visuels : **Micro-fondus** (FONDU E / FONDU S, 0–200 ms), **Passe-haut** (HPF 4 crans) et **Normalisation** (NORM Off/dBFS/LUFS + CIBLE −36…0 dB, grisée si Off ; double-clic CIBLE = cible par défaut du mode −1 dBFS / −14 LUFS). Les clés `localStorage` de l'export sont inchangées (`herbier.normalizeEnabled`, `herbier.normalization`, `herbier.targetDb`, `herbier.fadeInMs`, `herbier.fadeOutMs`, `herbier.highPassFreq`) : le comportement des exports reste identique.

### 0.1.10 — Vue spectrogramme (15 décembre 2026)

- **Bascule Onde / Spectre** (`WaveformPlayer.tsx`) : sélecteur à deux états dans la barre d'outils du lecteur + touche **S** (même gardes que les autres raccourcis) ; mode mémorisé (`herbier.viewMode`). Implémentation : plugin officiel `spectrogram` de wavesurfer.js 7 (FFT 2048, fenêtrage Hann, échelle logarithmique 20 Hz – Nyquist avec graduations, `splitChannels` pour un spectrogramme par voie, FFT en web worker) monté **dans le wrapper de wavesurfer** — son conteneur de canvas (z 4) passe sous le conteneur des régions (z 5) — et forme d'onde rendue transparente (le curseur reste dessiné). Tout l'existant reste donc actif et parfaitement aligné en mode Spectre : régions (tracé, poignées, raccourcis I/O), timeline, curseur, clic de seek, glisser de sélection, zoom horizontal (le `redraw` de wavesurfer relance le rendu du plugin), gain d'écoute. Palettes RGBA interpolées sur 256 entrées par thème (sombre : charbon → sauge → ambre → blanc chaud, tons moyens relevés pour plus de vivacité ; clair : blanc cassé → sauge → vert forêt → bleu profond → ocre), étiquettes de fréquences colorées aux variables du thème. Cycle de vie : le plugin est créé à l'entrée en mode Spectre et détruit au retour en Onde, au changement de fichier et au vidage de la liste ; le cache ReaPeaks n'est pas affecté.
- **Rendu et échelle exacts du spectrogramme** : trois points d'intégration avec wavesurfer étaient nécessaires. Le plugin doit être **enregistré** (`ws.registerPlugin`) — sans lui, il reste hors du DOM et muet, sans erreur. Avec le cache ReaPeaks, wavesurfer détient un **pseudo-buffer fabriqué à partir des pics** (`sampleRate` = densité de pics, quelques centaines de Hz) : l'app détecte ce cas (`sampleRate` < 8 kHz) et **décode le fichier à la volée** (`fetch` + `decodeAudioData` sur le contexte audio partagé, mémorisé par fichier via `decodedRef`) pour fournir à la FFT l'audio réel — sinon l'échelle s'arrêtait à ~260 Hz. Enfin `autoGain: true` porte le maximum du fichier au sommet de la palette (les points fixes du plugin, blanc à −20 dB, rendaient sombres les niveaux d'écoute courants, LUFS −27 typique) ; garde d'annulation si le changement de fichier survient pendant le décodage.

### 0.1.9 — Montage à la volée au clavier dans le lecteur (15 décembre 2026)

- **Raccourcis de découpe pendant l'écoute** (`WaveformPlayer.tsx`) : **I / O** posent le point d'entrée / de sortie à la position courante de la tête (en lecture comme en pause). Sans région : I crée de la tête jusqu'à la fin du fichier (ou tête + 5 s quand le reste dépasse 60 s, borné à la durée) et O de 0:00 jusqu'à la tête ; avec une région, le point est déplacé, et s'il atterrit de l'autre côté de l'autre borne la région est réajustée automatiquement (Out → tête + 2 s, In → tête − 2 s, bornés) pour rester valide. Poser un point **coupe la boucle** (sinon la lecture se mettait à boucler aussitôt sur la région créée). **Flèches gauche/droite** : tête ±1 s (**Maj** : ±0,1 s) ; **Début** : tête au début de la région (ou 0:00) ; **Échap / Suppr / Backspace** : efface la région (le bouton « Effacer régions » est retiré de la barre de transport). Tous ces raccourcis sont ignorés dans les champs de saisie, sous une modale ouverte (attribut `data-modal-open`, vérifié aussi pour Espace dans `App.tsx`) ou avec Ctrl/Cmd/Alt maintenu.
- **Affichage de la sélection** : dès qu'une région est active, la barre de transport affiche `Sélection : début → fin (durée)` (état réactif `selRange`, mis à jour par création, poignées, raccourcis, effacement et changement de fichier). Détail d'implémentation : `Region.setOptions` n'émet pas `region-updated` (réservé aux poignées) — les modifications clavier propagent donc explicitement vers `onRegionChange` (l'export suit) et vers l'affichage.

### 0.1.8 — Archivage des sources conformes UCS, coche réinitialisable, seuil de rendu fixé (15 décembre 2026)

- **Archivage des sources conformes UCS** (`copy_source`, Rust) : pour un fichier déjà conforme UCS, le bouton **« Archiver »** (à côté de « Renommer le fichier ») copie le fichier **tel quel** — nom inchangé, **source conservée** — vers la destination d'archivage : racine UCS + dossier de la catégorie de 1er niveau, ou dossier choisi dans une boîte de dialogue (réglage « destination » des Paramètres). Anti-collision `-01`, `-02`… avant l'extension. Le fichier copié est marqué traité, la liste est re-balayée.
- **Partage d'archive protégé (NAS)** : deux champs « Utilisateur / Mot de passe du partage » dans les Paramètres, sous la racine UCS (persistés `herbier.nasUser` / `herbier.nasPassword`, **en clair** dans le profil). Si la copie échoue d'abord, une connexion Windows est ouverte vers le partage (`net use \\serveur\partage … /persistent:no`, fenêtre masquée, format `DOMAINE\utilisateur` accepté) puis la copie reprise. L'erreur **1219** (connexion existante avec un autre identifiant vers ce serveur — lecteur mappé…) est traitée : les connexions existantes vers le serveur sont fermées (`/delete /y`) et la connexion reprend avec les identifiants fournis. En chemin local, les identifiants sont ignorés.
- **Coche d'archivage déplacée et réinitialisable** (`FileList.tsx`, `App.tsx`) : la coche « traité » passe **à gauche du nom** (posée dans la gouttière, les noms ne se décalent plus selon l'état) et devient cliquable — un clic **réinitialise** le marqueur du fichier ; le bouton **« Effacer ✓ »** de l'en-tête (visible dès qu'un fichier affiché est marqué) réinitialise tous les marqueurs. Nouvelles actions `unmarkProcessed` / `clearProcessed` sur `herbier.processed` ; plusieurs fichiers = un clic par coche.
- **Seuil de bascule du rendu waveform fixé** : le passage aire remplie → courbe d'échantillons est réglé à **50 échantillons par pixel** (`FILL_SAMPLES_PER_PX`, valeur calée sur le rendu de REAPER) ; les deux témoins de débogage (compteur temps réel éch./px et seuil saisissable persisté) sont retirés, la ligne d'aide retrouve son texte d'origine.
- **Message d'opération effacé au changement de fichier** : le résultat (succès ou erreur) d'un renommage, archivage ou export disparaît dès qu'un autre fichier est chargé.

### 0.1.7 — Liste de fichiers : retrait individuel et zone de lecture vidée (15 décembre 2026)

- **Retrait individuel des fichiers déposés** : chaque fichier isolé déposé en direct (hors dossiers balayés) affiche un bouton `×` — un clic le retire de la liste et de la mémorisation (`herbier.extraFiles`), il ne revient pas au prochain démarrage. Les fichiers issus des dossiers balayés restent gérés par les puces de dossier.
- **Zone de lecture vidée quand la liste est vide** : quand plus aucun fichier n'est visible (tout effacé, dernier dossier retiré…), le lecteur est démonté — lecture arrêtée, forme d'onde, vu-mètre, métadonnées, niveaux, région et erreurs de chargement réinitialisés ; le panneau central retrouve son message d'accueil (`FileList` signale l'état vide à `App` via `onListEmpty`).

### 0.1.6 — Clic et boucle sur la forme d'onde, région unique, nom de fichier complété (15 décembre 2026)

- **Clic = déplacement du point de lecture** : un clic n'importe où sur la forme d'onde (dans ou hors de la région) place la tête de lecture à la position cliquée, en pause comme en lecture — avant, tout clic dans la région rejouait depuis son début. Le seek natif de wavesurfer, inopérant dans cette configuration, est remplacé par un écouteur unique sur le wrapper (`interact: false` : plus de double seek en course avec la boucle). Un clic à l'extrémité droite est borné juste sous la fin du fichier (ne déclenche plus « ended »/pause).
- **Boucle de région corrigée** : le retour au début de région ne se produit qu'au **franchissement naturel** de la fin (lecture qui la traverse). Un clic explicite au-delà de la fin de région joue jusqu'à la fin du fichier ; le bouton lecture redémarre toujours depuis le début de la région quand la tête est au-delà de la fin avec la boucle active.
- **Région unique** : le tracé d'une nouvelle région efface la précédente **dès le début du glisser** (`region-initialized`, pas au relâchement). Les glissiers de quelques pixels ne créent plus de micro-régions parasites (supprimées à la création — elles figeaient la lecture en boucle sur place).
- **Nom de fichier complété** : `CatID_FXName_CreatorID_SourceID_Enregistreur_Microphone.ext` — l'enregistreur et le microphone renseignés dans « Origine et matériel » complètent le nom (segments omis s'ils sont vides, option « supprimer les accents » appliquée). À la lecture, le parseur tient compte de ces segments : CreatorID toujours en 2e position, et le 3e segment n'est accepté comme SourceID que s'il a la forme d'un identifiant (majuscules/chiffres) — l'enregistreur n'est plus recopié par erreur dans le SourceID ; enregistreur et micro sont relus des balises `UCS_Recorder`/`UCS_Microphone`.
- **Aucun écrasement de fichier** : à l'export comme au renommage, si le fichier cible existe déjà, un incrément `-01`, `-02`… est inséré avant l'extension (`..._FMO-01.wav`) ; le message de confirmation affiche le nom réellement produit.

### 0.1.5 — Origine et matériel, métadonnées dédiées et renommage corrigé (15 décembre 2026)

- **Section « Origine et matériel »** : quatre nouveaux champs structurés dans le panneau de catalogage — Lieu, Enregistreur, Microphone et Perspective — regroupés en grille 2×2 au-dessus de la description libre, le pied « Nom final + Exporter » restant épinglé en bas.
- **Autocomplétion par historique** (`AutocompleteInput.tsx`) : composant réutilisable branché sur CreatorID, SourceID, Lieu, Enregistreur, Microphone et Perspective. Historique par champ dans `localStorage` (`herbier_history_<champ>`, avec nombre d'utilisations et date du dernier usage), liste déroulante à l'ouverture du champ, filtrage insensible aux accents et à la casse pendant la saisie, navigation clavier (flèches, Entrée, Échap), bouton `×` au survol pour supprimer une entrée erronée. Les valeurs sont mémorisées automatiquement à chaque clic sur Exporter / Renommer. Perspective ajoute les suggestions UCS fixes Proche / Moyenne / Lointaine.
- **Métadonnées dédiées par champ dans les WAV exportés** : le commentaire RIFF et la description BWF ne contiennent plus que la description libre (les champs structurés ne sont plus jamais concaténés dedans, ni à l'écriture ni au chargement). Chaque information vit dans sa propre balise : `title`/INAM (FXName), `artist`/IART (CreatorID), `album`/IPRD (SourceID), `genre`/IGNR (CatID + libellé), plus huit frames ID3 TXXX (`UCS_CatID`, `UCS_Category`, `UCS_SubCategory`, `UCS_Keywords`, `UCS_Location`, `UCS_Recorder`, `UCS_Microphone`, `UCS_MicPerspective`) dans un chunk `id3 ` ID3v2.4 ajouté en fin de fichier — tailles syncsafe et UTF-8, format lu à l'identique par FFmpeg/FFprobe, Reaper et Soundminer. Les champs Origine et matériel laissés vides sont écrits `...` (balise visible dans Soundminer/Reaper, traitée comme vide à la relecture — les champs affichent aussi `...` en indicatif quand ils sont vides). Bext : `originator` = CreatorID (défaut « L'Herbier sonore »), `originator_reference` = CatID + SourceID tronqué à 32 caractères.
- **Lecture individuelle au chargement** (`read_source_tags`, remplace `read_source_comment`) : toutes les balises du fichier via FFprobe ; CreatorID et SourceID reprennent leur champ, Lieu/Enregistreur/Microphone/Perspective leurs balises UCS_*, la description libre son `comment`, les mots clés leur `UCS_Keywords` — chaque champ re-rempli séparément, la valeur `...` étant traitée comme vide.
- **Renommage** : `RenameResult` sérialisé en camelCase (le message « Fichier renommé : undefined » est corrigé et affiche le vrai nom généré) ; renommage à nom identique ne fait plus d'erreur et réécrit simplement les métadonnées ; les métadonnées (RIFF, BWF et chunk ID3) sont réécrites dans le fichier renommé.

### 0.1.4 — Paramètres, base UCS complète et catalogage des fichiers déjà conformes (15 décembre 2026)

- **Base UCS complète en français** (`src/data/ucs_fr.json`) : les 753 CatID officiels de la v8.2.1 avec les traductions françaises du fichier de traductions officiel (catégorie, sous-catégorie, libellés, synonymes FR + EN fusionnés et dédoublonnés sans accents) ; libellés désambiguïsés (`Catégorie – Sous-catégorie` quand la sous-catégorie se répète). L'ancien échantillon (`ucs_sample_fr.json`) est supprimé ; les CatID inventés de la première mouture sont remplacés par les identifiants officiels.
- **Modale Paramètres** (`SettingsModal.tsx`, bouton « Paramètres » de l'en-tête) : les réglages de traitement quittent le panneau de catalogage — destination de l'export (arborescence UCS avec racine mémorisée `herbier.ucsRoot`, ou case « Choisir le répertoire à chaque export » `herbier.destination`), format de sortie (`herbier.outputFormat` : comme la source, WAV 32 f / 24 / 16 bits, FLAC 24 bits — la source PCM/FLAC/ALAC garde son conteneur et son codec via FFprobe), normalisation (activée, mode Peak/LUFS, cible dB) et micro-fondus entrée/sortie (0 à 200 ms, 5 ms par défaut). Tous les réglages sont persistés et lus au moment du clic sur Exporter.
- **Export verrouillé sans catégorie** : le bouton Exporter est grisé et le message « Choisissez une catégorie (CatID) pour activer l'export. » est affiché tant qu'aucune catégorie n'est sélectionnée.
- **Fichiers déjà conformes UCS reconnus et pré-remplis** : au chargement d'un fichier dont le nom suit `CatID[-UserCategory]_FXName_CreatorID[_SourceID].ext`, le CatID est retrouvé dans la base (exact puis sans casse) et la catégorie, la description, le CreatorID et le SourceID sont pré-remplis ; les mots clés repartent de zéro pour être complétés.
- **Renommage sur place à l'export** (`rename_source`, Rust) : pour ces fichiers, le bouton devient « Renommer le fichier » — le fichier importé est renommé avec le nom UCS reconstruit (extension d'origine conservée), sans réencodage, sans changement de format ni normalisation ; l'opération sert à compléter ou corriger les mots clés. La **description libre est relue** depuis les métadonnées du fichier au chargement (`read_source_comment`, balise `comment`/ICMT via FFprobe) et, si elle a été modifiée, **réécrite dans le fichier renommé** par copie de flux ffmpeg (aucun réencodage). En cas d'échec (fichier verrouillé en lecture, cible déjà existante…), l'erreur l'indique. Après le renommage, la liste de fichiers est re-balayée et le fichier renommé est rechargé (le pré-remplissage se rejoue sur le nouveau nom).
- **Réinitialiser** : bouton du panneau de catalogage qui vide catégorie, recherche, description, mots clés et SourceID (et le SourceID mémorisé) en conservant le CreatorID.
- Export : création automatique du dossier de destination manquant (`create_dir_all`).

### 0.1.3 — Panneau de sortie, timeline et bibliothèque mémorisée (14 décembre 2026)

- **Panneau de sortie matériel** (`OutputPanel.tsx`, remplace `VuMeter.tsx`) : bandeau cliquable affichant le périphérique de sortie en cours (suffixe de pilote retiré, nom complet en info-bulle) et ouvrant un menu à la REAPER — entrée « Périphérique système » puis toutes les sorties Windows avec nom système (via la commande Rust `list_output_devices`, cpal) et voies `(1-N out)`, coche sur la sortie active. Routage réel du son via `AudioContext.setSinkId`, choix mémorisé (`herbier.outputDevice`) et réappliqué à chaque création du contexte, erreurs affichées sous le bandeau.
- **Autorisation média sans invite, même sans microphone** : WebView2 masque les deviceIds des sorties tant qu'aucune permission micro n'est accordée à l'origine, et sur une machine sans périphérique d'entrée Chromium ne déclenche jamais la demande. L'app écrit donc l'exception `media_stream_mic = allow` (origines de dev et de production) dans les préférences du profil WebView2 avant la création de la webview, et conserve un handler `on_permission_request` côté Rust. Les noms système sont appariés par index aux deviceIds de `enumerateDevices` (entrées virtuelles « default »/« communications » écartées).
- **Vu-mètre et potard repensés** : barres segmentées par voie avec graduation dB étiquetée (0 à −48, tirets sur chaque barre), et potard rotatif LEVEL (SVG, −∞ à +24 dB, glisser vertical 1,2 dB/px ou 0,25 avec Maj, molette, double-clic = 0) à la place de l'ancien slider.
- **Timeline au-dessus de la forme d'onde** : le plugin timeline de wavesurfer est inséré en bande dans le flux (24 px) et la zone jouée ainsi que le curseur sont décalés d'autant — la progression reste alignée avec la vague et suit le défilement horizontal.
- **Bibliothèque par dossiers mémorisés** : l'arborescence explorateur (`FileTree.tsx`, commandes `list_dir`/`list_drives`) laisse place à une liste plate groupée par dossier — dossiers déposés mémorisés et re-balayés au démarrage (`scan_files`, sous-dossiers inclus), fichiers isolés mémorisés tels quels, persistance locale (`herbier.roots`, `herbier.extraFiles`).
- Divers : suppression de la ligne d'information de debug sous la forme d'onde (les libellés « Lecture du cache de pics… » / « Calcul des crêtes… » de l'overlay sont conservés).

### 0.1.2 — Cache de pics partagé avec REAPER, réactivité et fiabilité (14 décembre 2026)

- **Cache de pics au format ReaPeaks, à côté des sources** : les crêtes signées extraites à l'analyse (trois mipmaps ~300/20/1 pics par seconde, paires max/min i16) sont écrites dans `peaks/<fichier>.reapeaks` à côté du fichier audio, au conteneur standard de REAPER (v1.0 « RPKM », v1.1 « RPKN », v1.2 « RPKL » en encodage large domaine reconnu) : REAPER et l'application partagent le même cache. Écriture atomique via le protocole personnalisé `peaks://` (fichier temporaire puis renommage, en-tête portant mtime et taille de la source) ; lecture via `asset://` après un stat `source_stat` qui sert aussi de clé d'invalidation — la forme d'onde s'affiche instantanément sans décodage quand le cache existe et correspond à la source.
- **Réactivité : plus de blocage à l'ouverture des fichiers** : les commandes Rust longues (`measure_levels` — mesure dBFS/LUFS-I par FFmpeg sur tout le fichier, `prepare_preview` — conversion AIFF, `export_region`) sont désormais asynchrones (`spawn_blocking`). Sur Windows, une commande IPC synchrone s'exécutait sur le fil principal de WebView2 et bloquait **toutes** les requêtes de la webview (IPC comme protocoles personnalisés) : l'affichage d'un fichier attendait la fin de la mesure ffmpeg du fichier précédent (plusieurs secondes). Le blocage disparaît ; les mesures partent toujours en tâche de fond.
- **Arborescence réactive au cache** : quand le lecteur crée le sous-dossier `peaks/` après une première analyse, l'explorateur recharge le listing du dossier concerné (événement `herbier:refresh-dir`) et affiche le nouveau sous-dossier sans intervention.
- **Correction** : la mémorisation du dernier dossier exploré était aléatoire — le calcul de « ouverture vs fermeture » était fait dans le *updater* de `setState`, que React évalue de façon différée ou anticipée selon le batching. Il est désormais calculé depuis l'état courant du rendu ; chaque dossier déplié est mémorisé de façon fiable (fin du phénomène « c'est le dernier disque qui est retenu »).

### 0.1.1 — Explorateur, niveaux et gain d'écoute (14 décembre 2026)

- **Arborescence explorateur** : le bouton « Ouvrir un dossier » disparaît ; le panneau latéral devient un explorateur du système (racine « Poste de travail », lecteurs via la commande Rust `list_drives`, dossiers dépliables à chargement paresseux via `list_dir` — sous-dossiers et fichiers audio triés, entrées cachées ignorées). Déposer un dossier dans la fenêtre déplie l'arbre vers lui (`is_directory` distingue dossiers et fichiers au dépôt).
- **Mémoire du dernier dossier exploré** : le dossier le plus récemment déplié (ou le parent du dernier fichier chargé) est conservé dans le stockage local et rouvert au démarrage ; si le dossier a disparu (disque externe retiré…), la mémorisation est effacée.
- **Mesure des niveaux** : nouvelle commande `measure_levels` — une seule passe FFmpeg (`volumedetect` + `loudnorm print_format=json`) renvoie le pic d'échantillon dBFS et la LUFS intégrée ; affichage dans « Métadonnées techniques », calcul en tâche de fond, silences numériques (-inf) renvoyés en null.
- **Gain d'écoute** : chaîne WebAudio dédiée (source média → GainNode → analyseur → limiteur → sortie) ; potentiomètre de −24 à +24 dB indépendant du volume du périphérique, avec limiteur anti-écrêtage (threshold −1 dBFS, ratio 20:1). Le volume de l'élément `<audio>` reste à 1.
- **Forme d'onde à gain variable** : les crêtes signées extraites au chargement sont remises à l'échelle par le gain (écrêtage affiché à ±1) et la forme d'onde est redessinée sans recharger l'audio ; retour à 0 dB = affichage d'origine.
- **Vu-mètre vertical** : nouveau composant `VuMeter` (canvas, 60 i/s) gradué de −48 à +6 dBFS, segments vert/ambre/rouge, repère 0 dBFS et marqueur de crête avec retention ; il mesure le niveau après le potar. Le potar et le vu-mètre sont groupés verticalement à droite de la fenêtre de preview.
- Nouveaux composants : `FileTree.tsx`, `VuMeter.tsx` ; `FileList.tsx` recentré sur le dépôt et les métadonnées ; `WaveformPlayer.tsx` réorganisé (preview en deux colonnes).

### 0.1.0 — Souches initiales (14 décembre 2026)

- Mise en place de l'architecture Tauri v2 + React 18 + TypeScript + Tailwind 4 + wavesurfer.js 7.
- En-tête « L'Herbier sonore », bascule thème sombre doux / clair apaisant.
- Lecteur de forme d'onde : création et ajustement de régions, boucle de région, zoom, lecture/pause à la touche Espace (désactivée quand le focus est dans un champ de saisie).
- Liste de fichiers par dossier + glisser-déposer global ; métadonnées techniques via FFprobe ; pré-écoute AIFF via conversion FFmpeg temporaire.
- Panneau de catalogage : recherche UCS en français sans accents, mots clés d'écoute (5 max, puces supprimables), FXName fusionné sans doublon, CreatorID/SourceID mémorisés, description libre, micro-fondus, normalisation Peak/LUFS, aperçu dynamique du nom `CatID_FXName_CreatorID_SourceID.wav`.
- Backend Rust : commandes `probe_audio`, `prepare_preview`, `list_audio_files`, `export_region` (découpe FFmpeg, fondus, normalisation Peak par mesure `volumedetect`, LUFS par `loudnorm`).
- `src/data/ucs_fr.json` : liste UCS v8.2.1 officielle complète (82 catégories, 753 CatID) avec traductions françaises officielles (catégorie, sous-catégorie, synonymes FR + EN) et labels désambiguïsés (`Catégorie – Sous-catégorie` quand la sous-catégorie se répète).
- `src/utils/ucsHelpers.ts` : recherche tolérante, fusion des mots clés, nettoyage du FXName, génération du nom UCS.
- README : guide complet de transposition de l'environnement de développement sur un autre ordinateur (Windows ou macOS), avec dépannage courant.
- Correctif : forme d'onde invisible en mode sombre (le canvas de wavesurfer ne résout pas les variables CSS — les couleurs du thème sont désormais lues au moment du dessin et mises à jour au changement de thème, régions comprises).
- Lancement depuis VS Code : tâches ajoutées (`.vscode/tasks.json`) — `Ctrl+Shift+B` (ou `Cmd+Shift+B` sur macOS) lance l'application, une seconde tâche fait le build de production.

### À venir (prochaines pousses prévues)

- loudnorm deux passes (mesure puis normalisation) pour une LUFS plus fidèle.
- Export en série de toutes les régions d'un fichier.
- Reprise de session des régions en cours (le dernier dossier exploré est déjà mémorisé depuis la 0.1.1).
- Signatures macOS (codesign / notarization) pour la distribution.
