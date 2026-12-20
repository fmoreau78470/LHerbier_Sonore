# Consignes projet — L'Herbier sonore

## Sobriété & périmètre (Vibe)

- Réponses courtes et factuelles : aller droit au but, éviter les longs résumés.
- Cibler uniquement les fichiers nécessaires à la tâche ; ne jamais inspecter `node_modules/`, `dist/`, `src-tauri/target/` ni les fichiers générés ou volumineux.
- Faire des modifications minimales et localisées : ne pas réécrire un fichier entier ni modifier d'autres dossiers (ex. `src-tauri`, `.github`) sans demande explicite.
- Ne pas installer de dépendances, lancer de builds lourds ou faire du refactoring hors périmètre sans demande explicite.
- En cas d'erreur de commande ou de test, corriger de façon ciblée sans relancer de boucles répétitives inutiles.

## Multi-plateforme (macOS & Windows)

- L'application cible macOS et Windows (builds Tauri via `.github/workflows/release.yml` produisant `.dmg`, `-setup.exe`, `.msi`, `.app.tar.gz`)[span_2](start_span)[span_2](end_span).
- Adapter toujours les commandes shell et vérifications à l'OS actif de la session courante ; ne pas lancer de commandes propres à un autre OS ni de boucles de diagnostic en cas d'outil absent.
- Sous Windows, si `cargo`, `rustc` ou `gcc` semblent introuvables dans un terminal déjà ouvert, recharger le `PATH` combiné (`User` + `Machine`)[span_3](start_span)[span_3](end_span).

## Conventions Git / Build

- Ne jamais commiter de binaires locaux temporaires (ex. installateurs téléchargés à la racine)[span_4](start_span)[span_4](end_span).

## Vérification après déploiement d'une release

Après chaque `git push` d'un tag de release (`vX.Y.Z`) déclenchant `.github/workflows/release.yml`[span_5](start_span)[span_5](end_span) :

1. **Ne pas s'arrêter au push** : vérifier immédiatement que le run GitHub Actions associé au tag a démarré[span_6](start_span)[span_6](end_span).
   - Si `gh` est disponible : `gh run list --branch vX.Y.Z` puis `gh release view vX.Y.Z`[span_7](start_span)[span_7](end_span).
   - Sinon (sous Windows sans `gh`) : interroger l'API REST publique GitHub via PowerShell (`Invoke-RestMethod`) sur `/repos/fmoreau78470/LHerbier_Sonore/actions/runs`, `/actions/runs/{id}/jobs` et `/releases/tags/vX.Y.Z`[span_8](start_span)[span_8](end_span).
2. **Suivre jusqu'à disponibilité** : si le workflow est `in_progress`, programmer des vérifications espacées avec `schedule` (sans boucle `sleep` shell) jusqu'à ce qu'il soit `completed` (référence observée pour `v0.1.21` : ~6 min 40 s, Windows + macOS en parallèle)[span_9](start_span)[span_9](end_span).
3. **Confirmer la publication réelle** : ne déclarer la release « disponible » qu'après avoir vérifié[span_10](start_span)[span_10](end_span) :
   - tous les jobs CI sont en `success` (sinon rapporter le job en échec et son erreur)[span_11](start_span)[span_11](end_span) ;
   - la release existe (plus en `404`), `draft: false`[span_12](start_span)[span_12](end_span) ;
   - les pièces jointes attendues sont présentes (`.dmg`, `-setup.exe`, `.msi`, `.app.tar.gz`) et indiquer l'heure de publication (`published_at`) et l'URL[span_13](start_span)[span_13](end_span).
