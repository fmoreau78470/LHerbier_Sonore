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

## Prérequis

- **Node.js** ≥ 20 (22 LTS recommandé)
- **Rust** via rustup (cible `x86_64-pc-windows-msvc` sur Windows)
- **Visual Studio Build Tools 2022** avec la charge « Développement d'applications natives de bureau C++ » (linker MSVC)
- **FFmpeg + FFprobe** accessibles dans le PATH
- Windows 10/11 avec WebView2 (préinstallé) ou macOS 10.15+

## Lancer en développement

```bash
npm install
npm run tauri dev
```

`npm run tauri dev` lance automatiquement le serveur Vite (`npm run dev`, port 5173) puis compile et ouvre la fenêtre native.

Build de production : `npm run tauri build`.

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

### À venir (prochaines pousses prévues)

- loudnorm deux passes (mesure puis normalisation) pour une LUFS plus fidèle.
- Export en série de toutes les régions d'un fichier.
- Base UCS complète (CatID officiels) et gestion des marqueurs persistés par fichier.
- Reprise de session (dernier dossier, régions en cours).
- Signatures macOS (codesign / notarization) pour la distribution.
