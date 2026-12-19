# R76-REC-19/20 — Résultats et preuves

## Portée

Qualification locale synthétique uniquement. Aucun accès aux données réelles, au journal réel ou à un service distant; aucune restauration ni écriture métier distante. Aucun commit, push ou déploiement.

## Critères

| Critère | Résultat | Preuve |
|---|---|---|
| Cause racine CORS/429 déterminée | Non démontrée | Diagnostic repris de `MISSION-R76-ARB-27-INCIDENT-DIAGNOSTIC.md`; le journal server indique 200 et le POST distinct 429, sans action callable connue. Le SDK callable configure un timeout client de 540000 ms; Firebase Functions v2 utilise CORS true par défaut. L’attribution des erreurs CORS au 429 demeure une hypothèse. |
| Aucun préflight rejoué après réponse ambiguë | Implémenté, qualification unitaire | `js/app.js`: après échec du préflight, seul `inspect-upload` est réessayé; un transfert confirmé `uploaded` peut reprendre le préflight sous la référence client sauvegardée; un journal `prepared` est consulté par son ID. |
| Récupération temporaire bornée | Implémenté, qualification unitaire | `js/restore-recovery.js`: six appels maximum, délais de 5/10/20/30/30 secondes, codes définitifs non réessayés. |
| Pas de nouveau transfert si état préexistant réutilisable | Implémenté | L’état source et son SHA sont persistés avant le préflight; au retour/rechargement, la sélection du même fichier mène d’abord à `inspect-upload`. Un nouvel envoi n’est pas proposé par l’état incomplet/inconnu. |
| Pas de duplication de journal après perte de réponse | Protection côté client; validation serveur historique | La référence de requête est persistée avant le préflight et le préflight n’est pas répété automatiquement après ambiguïté; `inspect-upload` retrouve le journal lié au transfert. La non-duplication par rejeu serveur concurrent n’est pas prouvée par un test de concurrence. |
| Pas d’écriture métier automatique | Qualifié localement | Le parcours REC-19/20 s’arrête au plan avant confirmation; assertions vérifient l’absence des documents synthétiques métier et l’absence de coche de confirmation. |
| Réponse >60 s, réponse perdue et plan récupéré | Qualifié localement, avec limite | Sur émulateurs et corpus synthétique, réponse callable de préflight réussie retenue 61 s puis abandonnée; `inspect-upload` retrouve le journal lié, puis statut et page du plan affichés. Le temps de calcul serveur de ce test reste <1 s : la simulation porte sur la latence/perte de réponse, pas sur un calcul serveur artificiellement ralenti. |
| HTTP 429 temporaire puis service rétabli | Qualifié localement | La première inspection est remplacée par une réponse callable HTTP 429 `RESOURCE_EXHAUSTED`; la tentative bornée suivante réussit et le parcours continue sans annulation. |
| Un seul journal et aucun transfert supplémentaire | Qualifié localement | Après récupération : un journal préparé au lieu de deux; deux opérations de transfert au total (transfert incomplet de garde + transfert V6, aucun nouveau transfert de reprise). |
| Streaming v2 sélectif isolé | Qualifié localement | `R76_STREAMING_ONLY=true` : 1/1; la Callable atteint `begin-local-upload`, puis `append-local-upload-chunk` est intercepté. Cela ne qualifie pas le séquencement complet après V6. |
| Parcours intégral `restore-wizard-emulator` | Qualifié localement après correctif | Avant correction, l’état pré-clic montrait `preflightRecoveryState="checking"` résiduel après V6 et détournait Streaming vers le sélecteur. Après remise à zéro lors du choix d’une nouvelle archive et d’une récupération sélective réussie, la campagne séquentielle complète passe et atteint les scénarios Streaming sélectif et complet. |

## Tests

- `node --check js/app.js` et `node --check js/restore-recovery.js` : verts.
- `node --test tests/restore-error.test.mjs tests/restore-recovery.test.mjs` : 7/7 verts.
- `npm.cmd run test:unit` : 751/751 tests verts.
- `firebase emulators:exec --only firestore,auth,functions,storage --project demo-b3b-local "node --test --test-concurrency=1 tests/restore-wizard-emulator.test.mjs"` avec `RESTORE_OPERATOR_EMAILS=r76-c3b3-browser@example.test` : après correctif, 1/1 réussite, 150,7 s; campagne séquentielle V6 puis Streaming sélectif et complet. Le premier append est intercepté, puis reprises, plans et exécutions Streaming sont atteints.
- Même commande avec `R76_RECOVERY_ONLY=true` : 1/1 test réussi, 105,9 s; comprend le 429 transitoire, la réponse perdue après 61 s, l’affichage du plan, le décompte journal/transfert et l’absence d’écriture avant confirmation.
- Même commande avec `R76_STREAMING_ONLY=true` : 1/1 réussi en isolé. Après correctif, la campagne séquentielle complète passe également.
- Vérifications post-bump : `npm.cmd run check:assets` vert (jeton `105-restore-recovery-20261218-1`, 83 références versionnées + meta); `npm.cmd run build:recette` vert, artefact généré localement (284 ressources, contrôle HTTP local 284/284); `node --check` sur les modules et tests modifiés et `git diff --check` verts. Le build n'a contacté aucun service Firebase.
- `node --test tests/hosting-cache.test.mjs tests/asset-release.test.mjs` : 10/10 verts après déclaration des dépendances locales manquantes dans l'import map. Le build courant a été régénéré après ces ajouts.
- `node --test functions/test/environment-guard.test.mjs functions/test/genealogy-recipe-guard.test.mjs functions/test/restore-core.test.mjs functions/test/restore-guard.test.mjs` : **36/36 verts** après remplacement des cinq regex obsolètes par l’égalité exacte avec le message courant; chaque scénario garde son setup indépendant et l’assertion du code `failed-precondition`. `functions/src/environment-guard.js` n’a pas été modifié.
- Cause historique des cinq désaccords : le test date du commit `7b26012` (29 novembre 2026); les messages et la politique autorisant explicitement Recette ont évolué dans `d1c68b3` (17 décembre 2026), sans actualisation des attentes du test. `git blame` attribue ces deux évolutions; les fichiers étaient identiques au HEAD avant cette reprise. Aucun changement récent REC-19/20 n’a modifié le garde Functions.
- Détail SEC-11 : (1) sans `FUNCTIONS_EMULATOR`, mais avec des surcharges Auth/Firestore/Storage locales, refus `failed-precondition`; ancienne attente « hors émulateur », message actuel « projet inconnu, environnement incohérent ou émulateur substitué »; le scénario est un environnement mixte, donc refus cohérent. (2) Functions emulator avec Auth et Firestore absents; (3) projet production substitué à `demo-b3b-local`; (4) Firestore sur hôte distant; (5) Storage sur hôte distant. Pour les quatre derniers : code attendu et reçu `failed-precondition`; anciennes attentes respectives « émulateurs fictifs » (trois cas) et « Storage doivent cibler les émulateurs » (un cas); message actuel exact commun « projet fictif et émulateurs Auth/Firestore/Storage locaux requis ». La garde agrège ces quatre causes dans la même branche de refus, avec toutes les valeurs de scénario vérifiées par le setup. Les cinq assertions comparent désormais le message exact, pas une simple existence de refus.
- Contrôles de reprise SEC-11 : `node --check functions/test/restore-guard.test.mjs` et `git diff --check -- functions/test/restore-guard.test.mjs` verts. Aucun rebuild applicatif (test seulement).
- Aucun changement dans `firestore.rules`, `storage.rules` ou `functions/src`; seul `functions/test/restore-guard.test.mjs` a été retouché pour aligner ses attentes exactes. Aucun commit, push, déploiement ou accès distant effectué.

## R76-ARB-28 — livraison autorisée et procédure utilisateur

- Autorisation explicite reçue pour commit ciblé, push fast-forward, déploiements Hosting et `functions:restoreHistoricalArchive` sur `la-nostra-storia-recette`; aucune cible Production.
- État de préparation : les worktrees de développement et `Documents/family-tree` sont étrangers au périmètre et contiennent des modifications locales importantes. La livraison est isolée sur un nouveau worktree créé à partir de `origin/recette` (SHA de base `d0e8de83bcf56a74731bb2f6c800717b85e01f7a`); seuls les fichiers R76 seront copiés et indexés.
- Concordance préalable du build : jeton source et artefact `105-restore-recovery-20261218-1`; 284 fichiers. Parmi les 283 ressources non transformées, 281 correspondent au byte près aux sources ou fichiers npm mappés par `scripts/build-recette.mjs`; `css/design-system.css` et `js/restore-call-lock.js` ont la même empreinte Git et correspondent après normalisation CRLF/LF (`core.autocrlf=true`). Le résolveur Firebase est la transformation Recette prévue par le script (test ciblé 3/3). Contrôle HTTP local préalablement acquis : 284/284. Aucun rebuild nécessaire.
- Après déploiement : recharger de force la page Recette dans le même onglet authentifié; conserver `sessionStorage` et ne pas ouvrir un autre onglet/effacer les données du site. Dans Données > Importer, choisir le même fichier V6, mode sélectif, puis l’action principale d’analyse/récupération. Le client réutilise l’identifiant de transfert sauvegardé, vérifie l’empreinte du fichier, puis appelle `inspect-upload` pour retrouver le journal/plan existant; l’UUID `6a507139-ea6b-4648-b1fd-56be45ae39c2` n’est pas à saisir. Vérifier la concordance du fichier, le transfert préparé et les éléments du plan. Si état/empreinte/journal indisponible ou si un nouveau transfert est proposé, s’arrêter; ne pas relancer l’analyse ni retransférer. Ne pas confirmer ou exécuter la restauration; arrêter à l’écran de comparaison.

## Limites et réserves

- Aucun essai navigateur sur le service Recette, aucune preuve visuelle du nouvel artefact servi.
- Aucun nouvel examen historique ni accès distant effectué.
- L’effet exact du POST 429 sur le navigateur et la cause des en-têtes CORS absents restent inconnus.
- La récupération après rechargement exige que l’opérateur sélectionne de nouveau le même fichier local; le navigateur ne persiste pas le `File`.
- Revue humaine ciblée du parcours réel Recette requise avant livraison; aucun parcours servi par Recette n’a été validé dans cette qualification locale.
- La campagne complète utilise des données synthétiques sur émulateurs et produit des captures locales; elle ne prouve ni le rendu exact de l’artefact servi, ni le comportement avec le corpus réel.
