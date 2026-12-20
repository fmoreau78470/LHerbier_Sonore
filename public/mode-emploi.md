# Mode d'emploi — L'Herbier sonore

Application desktop légère (Windows, macOS) pour **écouter, découper, normaliser, cataloguer et archiver** ses propres enregistrements audio selon le standard **UCS (Universal Category System)**, en français.

Esprit d'atelier d'écoute : **non destructif**. Les fichiers originaux ne sont jamais modifiés par l'écoute ou l'export ; chaque extrait validé est exporté vers un dossier cible.

---

## Prise en main

1. **Ajouter des fichiers** : glissez-déposez des dossiers ou des fichiers audio n'importe où dans la fenêtre, ou utilisez le bouton « Choisir des dossiers à balayer » du panneau de gauche.
2. Les dossiers déposés sont **mémorisés** et re-balayés au démarrage (sous-dossiers inclus) ; les fichiers isolés sont gardés tels quels.
3. **Double-cliquez** sur un fichier pour l'ouvrir dans le lecteur ; un simple clic le charge aussi dans l'atelier de catalogage.
4. Formats reconnus : WAV, FLAC, MP3, AIFF/AIF/AIFC, OGG, M4A.

> Formats AIFF : une pré-écoute convertie est préparée automatiquement (FFmpeg), le fichier source reste intact.

---

## La fenêtre

| Zone | Rôle |
|---|---|
| En-tête | Nom de l'application, badge de version (cliquable pour forcer la vérification des mises à jour), **Mode d'emploi**, Paramètres, bascule de thème. Un badge « Mise à jour disponible » apparaît quand une version plus récente est publiée sur GitHub. |
| Panneau de gauche | Bibliothèque : dossiers mémorisés et fichiers isolés. Une coche verte marque les fichiers déjà exportés au moins une fois (cliquer dessus pour la réinitialiser). |
| Lecteur (centre) | Forme d'onde ou spectrogramme, timeline, régions, marqueurs de repérage, transport, gain d'écoute. |
| Panneau de droite | Catalogage UCS, métadonnées techniques, aperçu du nom et export. Le **rack de sortie** (périphérique, vu-mètre, potard LEVEL) est replié au-dessus du catalogue, déplié au survol. |

---

## Lecteur : écouter et repérer

- **Espace** : lecture / pause (hors champs de saisie, sous une modale ouverte, ou avec Ctrl/Cmd/Alt).
- **Flèches** : déplacer la tête de ±1 s (Maj : ±0,1 s). Retour au début, rembobinage 2 s, stop disponibles dans le transport.
- **Régions** : tracez une région sur la forme d'onde à la souris ; Échap ou Suppr l'effacent. Le bouton boucle répète la région.
- **Marqueurs de repérage** : touche **M** pour poser un marqueur à la tête (Maj + M : saisir un libellé) ; **Alt + Flèches** saute au marqueur précédent / suivant ; **Alt + Suppr** supprime le marqueur calé sous la tête. Les marqueurs sont mémorisés par fichier.
- **Vues** : touche **S** ou le bouton pour basculer forme d'onde / spectrogramme (choix mémorisé).
- **Zoom** : molette = zoom horizontal ; Ctrl/Cmd + molette = défilement horizontal ; Maj + molette = zoom vertical ; **Alt + clic** remet les deux zooms à zéro.
- **Gain d'écoute** : potentiomètre de −24 à +24 dB indépendant du volume du périphérique, avec limiteur anti-écrêtage. La forme d'onde se redessine à l'échelle du gain.

---

## Rack de sortie

Le bandeau au-dessus du panneau de catalogage affiche le périphérique de sortie en cours. Cliquez pour ouvrir le menu : « Périphérique système » puis toutes les sorties audio détectées, avec une coche sur la sortie active. Le choix est mémorisé.

Sous macOS, choisir une sortie redéfinit la sortie par défaut du système (c'est la voie qu'offre WebKit, qui ne permet pas de router la sortie d'une seule application) ; les récepteurs AirPlay n'apparaissent que lorsqu'ils sont actifs. Sous Windows, le routage est propre à l'application et sans effet sur le reste du système.

Si le périphérique mémorisé n'existe plus (renommage après une mise à jour du système, périphérique débranché…), l'app repasse automatiquement sur le périphérique système et le signalé dans le bandeau : il suffit de rechoisir la sortie souhaitée dans le menu.

À droite : vu-mètre par voie (graduation 0 à −48 dB, crête avec retention) et potard **LEVEL** (−∞ à +24 dB) — glisser vertical (Maj : pas fin), molette, double-clic = remise à 0 dB.

---

## Catalogage UCS

1. **Catégorie** : tapez dans le champ de recherche (sans accents, FR ou EN) et choisissez dans les suggestions. La base contient les **753 CatID de la v8.2.1** traduits en français. L'export reste verrouillé tant qu'aucun CatID n'est choisi.
2. **Description et mots clés** : la description libre va dans le commentaire du fichier ; jusqu'à 5 mots clés d'écoute complètent le FXName.
3. **CreatorID / SourceID** : mémorisés d'une session à l'autre, pré-remplis dans le nom.
4. **Aperçu du nom** : `CatID_FXName_CreatorID[_SourceID].ext` se construit en direct.

### Fichiers déjà conformes UCS

Quand le nom du fichier suit déjà `CatID[-UserCategory]_FXName_CreatorID[_SourceID].ext`, l'application le reconnaît : catégorie, description et identifiants sont pré-remplis depuis le nom et les métadonnées, et le bouton d'export devient **« Renommer le fichier »** — renommage sur place **sans réencodage** (les métadonnées sont réécrites). Le bouton **« Archiver »** copie alors le fichier tel quel (nom inchangé, source conservée) vers la destination d'archivage.

### Export

- Sans région tracée, le **fichier entier** est exporté ; avec une région, seul l'extrait l'est (micro-fondus appliqués).
- Destination : soit l'**arborescence UCS** (racine réglée dans les Paramètres, sous-dossier par catégorie de 1er niveau), soit une boîte de dialogue à chaque export.
- Format : comme la source, WAV 32 bits flottant / 24 / 16 bits, FLAC 24 bits.
- Normalisation : Off / **dBFS** (pic) / **LUFS** (intégrée), cible réglable ; passe-haut optionnel (80/100/120 Hz).
- **Bouton d'export splité** : la zone principale (« Exporter l'extrait ») exporte avec les réglages courants, comme avant ; le **chevron** à droite ouvre un menu contextuel au-dessus du bouton listant les **préréglages d'export**.
  - **Préréglages intégrés** : *Brut / Archive · Comme la source*, *Nettoyage vent HPF 80 Hz · -1 dBFS*, *Diffusion / Montage · -14 LUFS*. Un clic sur une ligne **applique** le préréglage (format, passe-haut, normalisation et cible, micro-fondus — les mêmes réglages que les Paramètres) et le marque « — actif » quand ses valeurs correspondent aux réglages courants ; le bouton **Export** de la ligne **applique puis exporte** immédiatement.
  - **Personnalisation** : « Nouveau préréglage (réglages actuels)… » enregistre les réglages d'export courants sous un nom ; les préréglages personnalisés se suppriment avec `×`. Préréglages et dernier préréglage utilisé sont mémorisés d'une session à l'autre.
  - Le chevron reste accessible quand l'export est verrouillé (aucun CatID) pour consulter ou appliquer un préréglage. Le renommage (« Renommer le fichier ») et l'archivage (« Archiver »), sans réencodage, ne sont pas affectés par les préréglages.
- **Métadonnées écrites** : `title` (FXName), `artist` (CreatorID), `album` (SourceID), `genre` (CatID + libellé), plus les frames ID3 `UCS_CatID`, `UCS_Category`, `UCS_SubCategory`, `UCS_Keywords`, `UCS_Location`, `UCS_Recorder`, `UCS_Microphone`, `UCS_MicPerspective` — lisibles dans Reaper et Soundminer.
- Après l'export, le fichier source est marqué « traité » (coche dans la liste).

---

## Paramètres

Ouvrez-les avec le bouton engrenage de l'en-tête.

- **Destination & format** : racine de la bibliothèque UCS ou « choisir à chaque export », format de sortie, identifiants du partage d'archivage (NAS) utilisés si la copie directe échoue.
- **Réglages audio** : micro-fondus entrée / sortie (0 à 200 ms, 5 ms par défaut), passe-haut, normalisation (mode et cible).

Tous les réglages sont persistés et relus au moment de l'export.

---

## Mises à jour

L'application vérifie sur GitHub (dépôt `fmoreau78470/LHerbier_Sonore`, page des versions) qu'une version plus récente que la vôtre est publiée, au plus tard une fois par 24 heures. Si oui, un badge « Mise à jour disponible » apparaît dans l'en-tête, à côté du numéro de version : cliquez dessus pour ouvrir la page des versions dans votre navigateur et télécharger la nouvelle version. Rien n'est installé automatiquement. Vous pouvez aussi cliquer sur le **badge de version** pour forcer une vérification immédiate (sans attendre les 24 heures) : l'en-tête affiche alors « Vérification… », puis « À jour » ou « Vérification impossible ».

---

## Divers

- **Thème** : sombre doux ou clair apaisant, bouton dans l'en-tête (choix mémorisé).
- **Cache de pics** : les formes d'onde sont mises en cache au format ReaPeaks (`peaks/<fichier>.reapeaks` à côté des sources) et **partagées avec REAPER** — ré-affichage instantané au rechargement.
- **Touche Espace** : désactivée quand le focus est dans un champ de saisie ou qu'une modale est ouverte.
