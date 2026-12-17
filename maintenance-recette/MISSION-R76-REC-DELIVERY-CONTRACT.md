# R76-REC — Contrat de livraison des corrections REC-11 à REC-16

## Contrat utilisateur intégral

R76-REC — Livraison recette des corrections complémentaires REC-11 à REC-16.

Poursuivre la mission existante. Conserver le contrat, l'état persistant et le /goal actuel.

AUTORISATION

Le candidat local REC-11 à REC-16 est réceptionné avec réserves.

L'utilisateur autorise le commit, le push sur recette et le déploiement ciblé de restoreHistoricalArchive et Hosting en recette uniquement.

Dépôt : C:/Users/François/Documents/family-tree.
Branche : recette.
Baseline distante : 5fd98b83f0d068cabf7638c3a73b0d96763a8ed9.
Projet Firebase : la-nostra-storia-recette.

PÉRIMÈTRE

Livrer exclusivement les corrections REC-11 à REC-16 et leurs preuves associées.

Préserver toutes les modifications locales préexistantes hors périmètre.

Réutiliser les procédures de livraison isolée déjà validées lors des précédentes promotions R76.

Ne pas rouvrir les investigations concernant l'incident historique.

RÉSERVES ACCEPTÉES

- Cause exacte de internal inconnue.
- Warning PassThrough sans impact fonctionnel significatif démontré.
- Ancien objet temporaire, journal et verrou non vérifiés.
- Validation réelle restant à effectuer après livraison.
- Courses inter-onglets non explicitement qualifiées.

Ne pas présenter ces réserves comme résolues.

PRÉPARATION

1. Vérifier la liste exacte des fichiers du candidat.
2. Préserver les modifications locales hors périmètre.
3. Actualiser le jeton de version des ressources pour garantir le renouvellement du cache navigateur.
4. Vérifier la cohérence des références d'assets et produire le build final recette.
5. Conserver les preuves de qualification existantes : 70/70 tests précédents, 7/7 complémentaires, parcours intégré final 1/1, qualifications UX et capacité déjà acquises.

Ne pas recommencer une campagne générale de tests.

LIVRAISON

1. Commit ciblé des corrections et des preuves associées.
2. Push sur origin/recette.
3. Déployer uniquement la Function restoreHistoricalArchive dans le projet la-nostra-storia-recette.
4. Vérifier son état actif et sa configuration attendue.
5. Déployer Hosting depuis le même candidat Git.
6. Vérifier l'accessibilité de l'application et la présence du nouveau jeton de version.
7. Vérifier l'alignement Git recette/origin/recette.

Conserver la configuration existante de la Function, les autorisations opérateur et la limite V6 de 250 Mio.

SÉCURITÉ

Aucune modification Firestore Rules, Storage Rules, IAM ou API.

Aucune modification main ou production.

Aucune restauration distante, aucun transfert d'archive familiale, aucune écriture métier distante de test.

Aucune suppression des ressources temporaires historiques.

Aucun reset destructif, force push ou exposition de secrets.

Préserver la possibilité de rollback Hosting.

RAPPORT FINAL

Fournir un rapport synthétique comprenant :

- commit livré et état Git ;
- fichiers inclus ;
- nouveau jeton de version ;
- état Function ;
- état Hosting ;
- nombre de ressources du build final ;
- contrôles réalisés ;
- réserves maintenues ;
- éventuels écarts ou blocages.

Ne pas clôturer R76.

La prochaine étape est la validation humaine en recette avec l'archive familiale réelle, uniquement jusqu'à l'écran de comparaison et sans déclencher de restauration.

## État initial vérifié

- Worktree isolé : `C:/Users/François/.local/share/opencode/worktree/f22ffa/r76-v6-recette`.
- Branche candidat : `fix/r76-rec-delivery`, HEAD `5fd98b83f0d068cabf7638c3a73b0d96763a8ed9`.
- `origin/recette` au même baseline; `main` et `origin/main` à `81596cbff749df28c428cc5b689652a52a0b6d10`.
- Worktree principal `C:/Users/François/Documents/family-tree` reste sur `recette` à `81596cbff749df28c428cc5b689652a52a0b6d10`; il ne sera pas modifié.
- Les fichiers de LOT-01-BIS et autres artefacts locaux non liés restent exclus.
