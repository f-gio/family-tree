# R76-REC-19/20 — Rapport de qualification

## Résultat

Corrections client REC-19/20 développées localement. Le parcours synthétique de récupération atteint l’écran de comparaison après une réponse callable perdue, et récupère après une indisponibilité HTTP 429 temporaire. Aucune confirmation de restauration n’est faite dans ce parcours.

La qualification REC-19/20 ciblée et la campagne complète `restore-wizard-emulator` sont maintenant vertes après correction d’un état de récupération V6 résiduel qui empêchait le démarrage Streaming séquentiel. La livraison reste suspendue : il manque la validation humaine du parcours réel sur Recette et l’autorisation explicite.

## Défauts démontrables et diagnostic

- Le timeout callable client est `540000` ms dans `js/app.js`; la Function est configurée à 540 s. La valeur n’explique pas à elle seule une interruption vers 60 s.
- Le client historique lançait une inspection immédiate à l’échec du préflight. Un rejet transitoire de cette inspection pouvait masquer l’état réel pendant que la Function sérialisée était encore occupée.
- La référence client et l’ID du transfert sélectif sont maintenant persistés avant le préflight. Une erreur ambiguë ne déclenche pas automatiquement un nouveau préflight : le client inspecte le transfert, réessaie l’inspection de façon bornée, retrouve le journal lié et ouvre le plan.
- Le bouton ne propose plus de nouvel upload depuis les états inconnus/incomplets; l’annulation de l’opération n’est pas exposée dans l’écran d’interruption.
- Dans le cas réel documenté, le serveur a fini le préflight en 131,625 s, créé le journal et lié ce journal au transfert. Une autre requête a reçu HTTP 429 faute d’instance disponible; son action callable précise reste inconnue.
- Firebase Functions v2 utilise CORS true par défaut pour `onCall`; aucune modification CORS n’a été apportée. Le lien causal entre les erreurs CORS navigateur et le POST 429 n’est pas démontré. Une réponse d’infrastructure sans en-tête CORS reste une hypothèse.

## Corrections

- `js/restore-recovery.js` : retry commun borné (six requêtes max, délais 5/10/20/30/30 s) et refus de réessayer les erreurs définitives.
- `js/app.js` : callable de récupération à timeout court, référence et transfert conservés, `inspect-upload` puis lecture de statut/journal, affichage de progression compréhensible, aucun préflight rejoué automatiquement après une réponse ambiguë. Après rechargement, l’opérateur doit sélectionner de nouveau le même fichier local; son contenu est comparé à l’empreinte persistée avant toute reprise.
- `js/restore-error.js` : états temporaire, incomplet et indisponible distincts; plus de proposition automatique de retransfert.
- `tests/restore-wizard-emulator.test.mjs` : injection synthétique HTTP 429, perte de réponse après 61 s, assertions sur plan existant, un seul journal, aucun transfert supplémentaire et aucune écriture métier avant confirmation; mode `R76_RECOVERY_ONLY=true` pour isoler REC-19/20 sans supprimer d’assertions de la campagne normale.

## Preuves

- `npm.cmd run test:unit` : 751/751 succès.
- `node --test tests/restore-error.test.mjs tests/restore-recovery.test.mjs` : 7/7 succès.
- `node --check js/app.js`, `js/restore-recovery.js`, `tests/restore-wizard-emulator.test.mjs` : succès.
- Exécution émulateur Recovery-only sur projet fictif `demo-b3b-local` : 1/1, 105,9 s. Le log montre inspection HTTP 429, inspection rétablie, préflight synthétique complété, réponse client abandonnée après 61 s, récupération par `inspect-upload`, statut et pages du plan lus, puis arrêt avant confirmation.
- Campagne complète post-correction sur émulateurs locaux : 1/1, 150,7 s. Elle passe les parcours V6 sélectif/complet et atteint les scénarios Streaming sélectif/complet; les appels `begin-local-upload` et `append-local-upload-chunk` sont interceptés, le transfert repris, plan sélectif affiché et exécutions complétées.
- Assertions émulateur : 1 journal préparé, 2 opérations de transfert au total (une opération d’essai incomplète préalable et le transfert V6), collections métier vides et case de confirmation décochée.
- La réponse de préflight du test est différée après la fin serveur : cette preuve qualifie la longue attente/perte de réponse client (>60 s), pas une Function synthétique dont le calcul durerait 61 s. La durée réelle serveur de 131,6 s est couverte par les journaux antérieurs, mais pas par une nouvelle expérience distante.

## Échec de campagne et réserve

- Le scénario Streaming v2 isolé (mode `R76_STREAMING_ONLY=true`, données et émulateurs fictifs) passe 1/1 : `begin-local-upload`, puis le premier `append-local-upload-chunk` est intercepté et relâché. Il n’y a pas d’échec autonome dans ce scénario isolé.
- Dans la campagne séquentielle après plusieurs parcours V6, Streaming échoue avec « Aucun appel append-local-upload-chunk intercepté sous 30 s », dialogue encore à « Choisir le mode de restauration ». L’état juste avant le clic confirme `preflightRecoveryState="checking"` malgré `format="V96STRM2"` et un nouveau fichier sélectionné. Le gestionnaire principal interprète tout état de récupération résiduel comme une demande de réentrée V6; pour un format Streaming, il rouvre le sélecteur au lieu de lancer l’analyse/transfert. Cela explique le non-démarrage et n’est pas causé par les erreurs réseau historiques.
- Correction d’attribution : les réponses 404/400/429 relevées précédemment étaient conservées dans un tableau réseau depuis le début du test. Elles correspondent aux actions antérieures explicitement exercées par le banc (inspect d’un ID inconnu → 404; empreinte volontairement divergente → 400; inspection temporairement remplacée par 429). Elles ne prouvent pas qu’une de ces erreurs s’est produite pendant Streaming; `ERR_FAILED` peut de même être historique. Ne pas utiliser ces statuts comme cause de l’échec Streaming.
- Correction ciblée dans `js/app.js` : remise à zéro de l’état/erreur de récupération quand une nouvelle archive est choisie et après récupération réussie d’un plan sélectif. Le test séquentiel vérifie désormais que le marqueur V6 est nul avant de lancer Streaming.
- La cause est identifiée et la correction locale est qualifiée : la campagne complète passe après le changement. Les réserves de livraison (parcours réel Recette, causes de CORS/429 non prouvées) restent ouvertes.

## Suite et gouvernance

Qualifications locales acquises et réutilisées : `check:assets`; assets/cache 10/10; 751 tests unitaires; 36 tests Functions ciblés après correction des assertions; syntaxe et `git diff --check`; build local 105 servi en HTTP (284/284 ressources). Les réserves détaillées (notamment CORS/429 non attribués, absence de validation humaine réelle et absence de compteur runtime de préflight) sont conservées.

Livraison achevée depuis un worktree isolé. Commit applicatif `aca88d9c12a70164258071cc937c38d43ac71694` (`fix: fiabiliser la restauration R76-REC`), 12 fichiers R76; parent `d0e8de83bcf56a74731bb2f6c800717b85e01f7a`. Push fast-forward confirmé. Commit documentaire post-déploiement `5b412ac` (`docs: consigner livraison R76-REC`) poussé en fast-forward; `origin/recette` final pointe sur `5b412ac`. Ce commit ne modifie aucun fichier applicatif, Function ou build, donc les sources déployées restent celles d’`aca88d9`. Le worktree local `Documents/family-tree`, ses modifications étrangères, `main`, Rules et données n’ont pas été modifiés.

Déploiement autorisé exécuté avec `firebase deploy --only functions:restoreHistoricalArchive,hosting --project la-nostra-storia-recette` : Hosting publié et `restoreHistoricalArchive(us-central1)` indique « Successful update operation ». Après déploiement, `firebase functions:list --project la-nostra-storia-recette` liste la callable v2 `restoreHistoricalArchive`, Node.js 22, 4096 MiB. GET `https://la-nostra-storia-recette.web.app/` renvoie HTTP 200 et le meta effectivement servi vaut `105-restore-recovery-20261218-1`. Pas d’identifiant de révision Cloud Run distinct relevé; aucune requête callable de test ni opération métier envoyée.

Incidents/écarts : première tentative stoppée avant analyse et Hosting faute de `firebase-functions` local; installation `npm ci --prefix functions --ignore-scripts` dans le worktree a ajouté des dépendances locales uniquement et n’a pas changé les fichiers suivis. La CLI a affiché un avertissement de version `firebase-functions` outdated et npm une vulnérabilité high; aucune mise à niveau ni audit n’a été lancé. Le déploiement a aussi affiché « ensuring required API » (Cloud Functions, Cloud Build, Artifact Registry, Firebase Extensions, Run, Eventarc, Pub/Sub, Storage) et « generating the service identity » pour Pub/Sub/Eventarc. Aucun changement IAM/API manuel n’a été effectué; si ces identités n’existaient pas auparavant, leur génération automatique est un écart potentiel aux interdictions R76-ARB-28. Cet état n’a pas été vérifié séparément et aucune suppression ne sera tentée.

## Reprise ciblée SEC-11

Les cinq échecs étaient dus à des attentes de message restées au contrat historique du garde, non à des refus manquants ou à une régression du code. `git blame` situe les attentes dans `7b26012` (29-11-2026) et l’évolution légitime des messages/politique du garde dans `d1c68b3` (17-12-2026); le garde actuel était identique à HEAD avant cette reprise. Le helper vérifiait déjà `failed-precondition` avant chaque comparaison de texte : ce code attendu était donc également le code effectivement obtenu dans les cinq cas.

| Scénario SEC-11 | Attente de libellé obsolète → libellé exact reçu | Code |
|---|---|---|
| Functions emulator absent, mais variables d’émulateurs locales encore présentes (mélange incohérent) | `/hors émulateur/i` → `Garde restauration : projet inconnu, environnement incohérent ou émulateur substitué.` | `failed-precondition` attendu et reçu |
| Functions emulator avec Auth et Firestore absents | `/émulateurs fictifs/i` → `Garde restauration : projet fictif et émulateurs Auth/Firestore/Storage locaux requis.` | `failed-precondition` attendu et reçu |
| Projet Production au lieu de `demo-b3b-local` sous Functions emulator | même ancienne regex → même libellé agrégé ci-dessus | `failed-precondition` attendu et reçu |
| Hôte Firestore distant | même ancienne regex → même libellé agrégé ci-dessus | `failed-precondition` attendu et reçu |
| Hôte Storage distant | `/Storage doivent cibler les émulateurs/i` → même libellé agrégé ci-dessus | `failed-precondition` attendu et reçu |

Correction : assertions remplacées par une égalité sur chacun des cinq libellés exacts; le scénario 1 a aussi été renommé pour nommer explicitement l’incohérence testée. Les setups négatifs distincts et l’assertion précise du code d’erreur sont conservés. Aucun changement de garde ni affaiblissement de sécurité. Les 36 tests ciblés passent (36/36); syntaxe et `git diff --check` ciblés passent.

REC-20 a déjà prouvé, en émulateur synthétique, qu’après réponse de préflight réussie puis perdue après 61 s, le plan est retrouvé, le journal reste unique et les opérations de transfert restent à deux (un essai incomplet antérieur et le transfert V6; aucun nouveau transfert de reprise), sans écriture métier avant confirmation (`tests/restore-wizard-emulator.test.mjs:450-466`). Au niveau du parcours, la branche d’erreur de `analyzeSelectiveUpload` enchaîne `inspect-upload` avec reprises bornées et ouverture du plan (`js/app.js:21663-21687`); elle ne rappelle pas `preflight-selective-upload`. Cette preuve de non-réanalyse est le chemin de code combiné à la simulation existante; le test n’expose pas de compteur runtime dédié de préflights.

Le correctif V6 est strictement un reset d’état UI/client : au choix d’une nouvelle archive, `restoreWizardChoose` remet à zéro le marqueur et l’erreur de récupération (`js/app.js:20909-20918`); après reprise réussie d’un plan sélectif, ces champs sont également nettoyés avant affichage (`js/app.js:21639-21647`). Justification : empêcher qu’un `checking` laissé par la récupération V6 détourne le clic de la nouvelle archive Streaming vers l’ancien dialogue. Le test séquentiel contrôle le marqueur nul avant ce parcours (`tests/restore-wizard-emulator.test.mjs:647-650`). Ce reset ne supprime ni transfert, ni journal, ni état serveur.

## R76-ARB-28 — livraison et récupération réelle

L’autorisation explicite couvre uniquement `origin/recette` et le projet `la-nostra-storia-recette`, avec commit ciblé, push fast-forward et déploiement Hosting + `restoreHistoricalArchive`. Le build 105 existant a 284 ressources : 281 fichiers correspondent au byte près aux sources ou fichiers npm mappés, deux fichiers texte (`css/design-system.css`, `js/restore-call-lock.js`) correspondent après normalisation CRLF/LF et ont le même blob Git que le candidat, et `js/firebase-environment.js` est la transformation Recette prévue (test ciblé 3/3). Le contrôle HTTP local précédemment réalisé sert 284/284 ressources. Aucun rebuild nécessaire. État de livraison, SHA du commit, état Function, HTTP/jeton Hosting et éventuels écarts seront consignés après chaque étape; ces preuves ne sont pas encore des résultats de déploiement.

Procédure destinée à l’utilisateur : dans le même onglet et la même session authentifiée, effectuer un rechargement forcé pour charger le jeton 105; préserver `sessionStorage` (ne pas ouvrir un nouvel onglet ni effacer les données du site). Ouvrir Données > Importer, sélectionner le même fichier V6 et le mode sélectif, puis utiliser l’action principale d’analyse/récupération. L’UUID d’incident `6a507139-ea6b-4648-b1fd-56be45ae39c2` n’est pas un champ à saisir : le navigateur retrouve le transfert via son identifiant persisté et `inspect-upload`, puis vérifie l’empreinte du fichier et le journal lié. Confirmer visuellement que le fichier correspond et que le plan récupéré présente les éléments attendus; l’interface peut ne pas montrer l’UUID de l’incident. Si le transfert/journal ou l’empreinte est indisponible/incohérent, ou si un nouveau transfert est proposé, s’arrêter et demander une décision; ne pas relancer le préflight, retransférer ou restaurer. La validation attendue s’arrête à l’écran de comparaison, sans cocher ni confirmer.

R76 reste ouverte jusqu’à la validation humaine réelle de ce parcours au plan de comparaison. Les causes historiques CORS/429 ne sont pas démontrées; aucune restauration n’a été lancée.
