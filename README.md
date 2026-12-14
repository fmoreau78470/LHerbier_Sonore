# L'Herbier sonore

Application desktop légère et multiplateforme (Windows, macOS) pour **écouter, découper, normaliser, cataloguer et archiver** ses propres enregistrements audio selon le standard **UCS (Universal Category System)**, en français.

Esprit d'atelier d'écoute soigné, simple et **non destructif** : les fichiers originaux ne sont jamais modifiés ; chaque extrait validé est exporté vers un dossier cible.

---

## Architecture

| Couche | Technologie |
|---|---|
| Coquille desktop | Tauri v2 (Rust) |
| Interface | React 18 + TypeScript + Tailwind CSS 4 (Vite 6) |
| Forme d'onde | wavesurfer.js 7 + plugin Regions |
| Traitement audio | FFmpeg / FFprobe (découpe, micro-fondus, normalisation Peak et LUFS) |
| Catalogage | Base UCS en français (`src/data/ucs_sample_fr.json`) |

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
│   │   ├── Header.tsx          # En-tête « L'Herbier sonore » + bascule de thème
│   │   ├── FileList.tsx        # Ouvrir un dossier, glisser-déposer, métadonnées
│   │   ├── WaveformPlayer.tsx  # Forme d'onde, régions, boucle, zoom
│   │   └── CatalogPanel.tsx    # Panneau de catalogage UCS + aperçu du nom
│   ├── utils/
│   │   └── ucsHelpers.ts       # Recherche sans accents, mots clés, FXName, nom UCS
│   └── data/
│       └── ucs_sample_fr.json  # ~20 catégories UCS courantes en français
└── src-tauri/                  # Backend Rust (Tauri v2)
    ├── tauri.conf.json
    ├── Cargo.toml
    ├── capabilities/default.json
    └── src/
        ├── main.rs
        └── lib.rs              # Commandes : probe_audio, prepare_preview,
                                # list_audio_files, export_region (FFmpeg)
```

## Fonctionnalités (v0.1.0)

- **Import et écoute** : glisser-déposer ou ouverture de dossier (WAV, FLAC, MP3, AIFF, OGG) ; métadonnées techniques (durée, échantillonnage, profondeur de bits, canaux) ; forme d'onde interactive avec Espace (lecture/pause, inopérante dans les champs de saisie), zoom, boucle de région. Les AIFF sont convertis à la volée en WAV temporaire pour la pré-écoute.
- **Découpage** : régions tracées et ajustables sur la forme d'onde, micro-fondu d'entrée/sortie paramétrable (5 ms par défaut).
- **Normalisation à l'export** : Aucune, **Peak** (mesure `volumedetect` puis gain vers la cible dBFS) ou **LUFS** (`loudnorm`, cible -14 / -23 LUFS). Export WAV 24 bits vers un dossier choisi.
- **Catalogage UCS en français** : recherche de CatID tolérante aux accents et à la casse (catégorie, sous-catégorie, libellé, synonymes) ; mots clés saisis à la volée (Entrée ou `,`, puces supprimables, 5 max) ; FXName = description courte + mots clés fusionnés sans doublon, avec option « supprimer les accents » et nettoyage des caractères interdits ; CreatorID et SourceID mémorisés ; description libre séparée ; aperçu dynamique `CatID_FXName_CreatorID_SourceID.wav` (segments vides omis).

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

- **FFmpeg introuvable** : l'application appelle `ffmpeg`/`ffprobe` depuis le PATH. Vérifier avec `ffmpeg -version` dans un *nouveau* terminal ; sinon ajouter le dossier d'installation au PATH.
- **Windows / erreur `link.exe failed`** : les Build Tools C++ (étape 1) manquent ; relancer l'installation de la charge `VCTools` et rouvrir le terminal.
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

### 0.1.0 — Souches initiales (14 décembre 2025)

- Mise en place de l'architecture Tauri v2 + React 18 + TypeScript + Tailwind 4 + wavesurfer.js 7.
- En-tête « L'Herbier sonore », bascule thème sombre doux / clair apaisant.
- Lecteur de forme d'onde : création et ajustement de régions, boucle de région, zoom, lecture/pause à la touche Espace (désactivée quand le focus est dans un champ de saisie).
- Liste de fichiers par dossier + glisser-déposer global ; métadonnées techniques via FFprobe ; pré-écoute AIFF via conversion FFmpeg temporaire.
- Panneau de catalogage : recherche UCS en français sans accents, mots clés d'écoute (5 max, puces supprimables), FXName fusionné sans doublon, CreatorID/SourceID mémorisés, description libre, micro-fondus, normalisation Peak/LUFS, aperçu dynamique du nom `CatID_FXName_CreatorID_SourceID.wav`.
- Backend Rust : commandes `probe_audio`, `prepare_preview`, `list_audio_files`, `export_region` (découpe FFmpeg, fondus, normalisation Peak par mesure `volumedetect`, LUFS par `loudnorm`).
- `src/data/ucs_sample_fr.json` : 22 catégories UCS courantes avec synonymes français.
- `src/utils/ucsHelpers.ts` : recherche tolérante, fusion des mots clés, nettoyage du FXName, génération du nom UCS.
- README : guide complet de transposition de l'environnement de développement sur un autre ordinateur (Windows ou macOS), avec dépannage courant.
- Correctif : forme d'onde invisible en mode sombre (le canvas de wavesurfer ne résout pas les variables CSS — les couleurs du thème sont désormais lues au moment du dessin et mises à jour au changement de thème, régions comprises).
- Lancement depuis VS Code : tâches ajoutées (`.vscode/tasks.json`) — `Ctrl+Shift+B` (ou `Cmd+Shift+B` sur macOS) lance l'application, une seconde tâche fait le build de production.

### À venir (prochaines pousses prévues)

- loudnorm deux passes (mesure puis normalisation) pour une LUFS plus fidèle.
- Export en série de toutes les régions d'un fichier.
- Base UCS complète (CatID officiels) et gestion des marqueurs persistés par fichier.
- Reprise de session (dernier dossier, régions en cours).
- Signatures macOS (codesign / notarization) pour la distribution.
