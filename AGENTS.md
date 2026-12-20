# Consignes projet — L'Herbier sonore

## Vérification après déploiement d'une release

Après chaque `git push` d'un tag de release (`vX.Y.Z`) déclenchant `.github/workflows/release.yml` :

1. **Ne pas s'arrêter au push** : vérifier immédiatement que le run GitHub Actions associé au tag a démarré.
   - Si `gh` est disponible : `gh run list --branch vX.Y.Z` puis `gh release view vX.Y.Z`.
   - Sinon (cas actuel sous Windows sans `gh`) : interroger l'API REST publique GitHub via PowerShell (`Invoke-RestMethod`) sur `/repos/fmoreau78470/LHerbier_Sonore/actions/runs`, `/actions/runs/{id}/jobs` et `/releases/tags/vX.Y.Z`.
2. **Suivre jusqu'à disponibilité** : si le workflow est `in_progress`, programmer des vérifications espacées avec `schedule` (sans boucle `sleep` shell) jusqu'à ce qu'il soit `completed`. Référence observée pour `v0.1.21` : ~6 min 40 s (Windows + macOS en parallèle).
3. **Confirmer la publication réelle** : ne déclarer la release « disponible » qu'après avoir vérifié :
   - tous les jobs CI sont en `success` (sinon rapporter le job en échec et son erreur) ;
   - la release existe (plus en `404`), `draft: false` ;
   - les pièces jointes attendues sont présentes (`.dmg`, `-setup.exe`, `.msi`, `.app.tar.gz`) et indiquer l'heure de publication (`published_at`) et l'URL.

## Conventions Git / Build

- Ne jamais commiter de binaires locaux temporaires (ex. installateurs téléchargés à la racine).
- Sous Windows, si `cargo`, `rustc` ou `gcc` semblent introuvables dans un terminal déjà ouvert, recharger le `PATH` combiné (`User` + `Machine`).
