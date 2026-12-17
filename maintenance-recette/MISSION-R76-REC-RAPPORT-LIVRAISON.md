# R76-REC — Rapport de livraison groupée (candidat local)

Base : V97 `d1c68b3e20ac87cf97a493d9e4678279b0de24bb` (worktree isolé
`r76-v6-recette`, conservé). Commit `35df36817df2ca33f800768d37e59e7f46f9f3ef`
des 19 fichiers poussé en fast-forward sur `origin/recette`. Aucune Rules n'a
encore été publiée et aucun déploiement n'a eu lieu. Contrat/état/registre :
`MISSION-R76-REC-*.md|json`.

## ARB-20 — autorisation de livraison corrective

- ARB-20.1 : candidat reçu avec les réserves identifiées.
- ARB-20.2 : commit des 19 fichiers autorisés et push vers `recette`.
- ARB-20.3 : publication manuelle des seules Rules Storage candidates à 250 Mio autorisée; aucun autre droit ne doit changer. La publication reste en attente de confirmation après remise du contenu exact ci-dessous.
- ARB-20.4/05 : après cette confirmation, déploiements ciblés de `restoreHistoricalArchive` puis Hosting recette autorisés.
- ARB-20.6 : validation visuelle finale sur le site recette autorisée après disponibilité.
- ARB-20.7 : cible R76-EXT-01 d'au moins 10 Gio logiques retenue pour conception, sans implémentation anticipée.
- Publication Storage confirmée par l'utilisateur avant déploiement : capture Console déclarée conforme aux 26 lignes candidates, dont `request.resource.size <= 262144000`; restrictions de lecture/suppression et autres conditions inchangées selon la preuve décrite. SHA-256 local du candidat fourni à titre de référence : `186E9FD5C57CC88724D6567F89B25B0C342B6388B2426412BD7A80967F23E459`. L'image de la capture n'est pas jointe au worktree; la concordance active est enregistrée sur la foi de la confirmation utilisateur.
- Précondition de livraison vérifiée avant commit : HEAD candidat et `origin/recette` à V97. Commit créé sur la branche locale isolée `fix/r76-rec-delivery`, puis push explicite `HEAD:refs/heads/recette`; contrôle fast-forward positif. Le worktree principal distinct n'a pas été modifié.

## Résultat de livraison ARB-20

- Rules Storage : publication manuelle confirmée par l'utilisateur; la capture Console rapportée montre 26 lignes correspondant au candidat, avec plafond 262 144 000 octets et restrictions inchangées. SHA-256 local du candidat : `186E9FD5C57CC88724D6567F89B25B0C342B6388B2426412BD7A80967F23E459`. Capture non jointe comme fichier local.
- Function : `firebase deploy --only functions:restoreHistoricalArchive --project la-nostra-storia-recette` terminé avec `Deploy complete`. Premier essai arrêté avant publication par le délai de découverte CLI de 10 s; reprise réussie avec `FUNCTIONS_DISCOVERY_TIMEOUT=60` (paramètre CLI temporaire, sans changement du timeout applicatif). `firebase functions:list` confirme callable Gen 2, `us-central1`, Node 22, 4096 MiB. Le code source configure `timeoutSeconds: 540`; aucun appel de la Function n'a été exécuté.
- Hosting : `firebase deploy --only hosting --project la-nostra-storia-recette` terminé; 281 fichiers trouvés, upload et release réussis. L'origine `https://la-nostra-storia-recette.web.app/` répond HTTP 200; navigateur `readyState=complete`, titre attendu, jeton `100-r76-rec-corrections-20261217-1`, aucune erreur Console. Onglet laissé ouvert pour validation humaine; aucune action de restauration effectuée.
- La CLI Functions a signalé un avertissement de version `firebase-functions`. Pendant la préparation, elle a également indiqué la génération d'identités de service Pub/Sub/Eventarc. Aucun changement IAM manuel n'a été effectué; cet effet automatique de la plateforme est consigné, sans intervention corrective.
- Aucune campagne de tests, aucun transfert d'archive et aucune restauration distante n'ont été effectués pendant cette livraison.

## Périmètre du lot

| Fichier | Nature |
|---|---|
| `index.html` | Textes REC-04/07, modale Données REC-08 (4 compteurs, 2 blocs, note mots de passe/droits conservée), jeton `100-r76-rec-corrections-20261217-1` |
| `css/design-system.css` | REC-01 (`display` sur `[open]` uniquement), REC-02 (centrage/visibilité + bottom sheets ≤760 px préservées), REC-08 (largeur type L ≥761 px, 960 px max) |
| `js/app.js` | REC-03 (Streaming v2 refusé hors local, avant transfert), REC-09 (limite navigateur 250 Mio + taille réelle dans le message), REC-10 (doublon supprimé, ZIP endommagé vs format inconnu, corruption manifeste), REC-05/06 (consultation `active-release-status`, panneau auto, « Réactiver les modifications », motif facultatif transmis), REC-07 (jargon retiré), avertissement non bloquant à l'export |
| `functions/src/restore-core.js` | `RESTORE_MAX_STORAGE_ARCHIVE_BYTES = 250 Mio` (transport Storage uniquement ; voie base64 historique inchangée à 100 Mio, `restore-core.js:22-23`) |
| `functions/src/index.js` | Contrôles préflight/execute alignés sur 250 Mio ; action `active-release-status` (lecture du verrou + réutilisation de `readReleaseStatus`, refus si le verrou change pendant la lecture) |
| `storage.rules` | Candidate locale : plafond 262 144 000 octets — **non publiée** |
| Tests | `restore-r76-rec-capacity.test.mjs` (nouveau), `restore-release-status-emulator.test.mjs`, `restore-storage-boundary.e2e.mjs` (modes full/selective/divergence/interrupt-full), `restore-active-release-connected.test.mjs` (nouveau), `restore-wizard-responsive.test.mjs`, `backup-archive.test.mjs`, `backup-restore.test.mjs` |

## Résultats par correction (preuves détaillées dans le registre)

- **REC-01** : cause = `display:flex` sans `[open]` ; invisible au démarrage et après actualisation (Chromium, réel + `page.reload()`).
- **REC-02** : centrage/visibilité intégrale desktop-tablette, bottom sheets ≤760 px ancrées en bas (positions V64 préservées) ; en-tête/pied fixes, corps défilant.
- **REC-03** : Streaming v2 refusé hors local ; détection locale préservée et vérifiée.
- **REC-04** : textes obsolètes supprimés ; assertion inversée dans `backup-restore.test.mjs` (aucun affaiblissement : la chaîne ne doit plus exister).
- **REC-05/06** : parcours connecté complet qualifié 1/1 (quatre émulateurs) : panneau masqué sans opération, refus `verification-required` sur interruption avec écritures (gel conservé), confirmation + motif → `released` transactionnel réel. Console navigateur sans erreur.
- **REC-07** : cinq formulations de jargon simplifiées, non couvertes par des assertions.
- **REC-08** : 4 compteurs (têtes ≠ révisions ; traductions comptées sur la révision courante ; tiret si indisponible), 2 blocs, empilement mobile, note conservée ; manifeste : traductions/révisions conservées, `transcriptionDrafts` exclu (24/24).
- **REC-08 — lecture/plan serveur** : corpus synthétique ZIP relu par le vrai `validateArchiveBytes` des Functions ; 2 têtes, 3 révisions et traductions historiques/courantes conservées, puis planifiées sans double compte des révisions (test ciblé 3/3).
- **R76-EXT-01** : cible ≥10 Gio logiques détaillée dans `MISSION-R76-REC-EXT01-CONCEPTION.md` (sections bornées, lecture/validation progressive, mémoire bornée, journal positionnel et reprise segmentée) ; conception seulement, aucune implémentation.
- **REC-09** : frontière 250 Mio (+1 refusé par Rules) 1/1 ; exécutions complète et sélective réussies sur émulateurs neufs (14 fichiers vérifiés SHA-256 par mode) ; mémoire Functions : pic RSS **437,7 Mo** (échantillonnage externe 2 s, PID 22852) ; avertissement export non bloquant (>250 Mio, taille réelle, après création du fichier).
- **REC-10** : doublon supprimé ; dépassement (taille + limite), format inconnu, ZIP endommagé et corruption de manifeste distingués.

## Campagne de qualification (Node 22.24.0)

- `test:unit` final : **742/742** (après build ; première passe 741/742 sur artefact au jeton précédent, transient corrigé par le build).
- Campagne Firestore `npm.cmd run test:firestore` : **101/101** (émulateurs locaux).
- Responsive Chromium (`restore-wizard-responsive.test.mjs`) : **1/1** (320→1920, portrait/paysage, cibles 44 px, clavier).
- Connectés (émulateurs) : réactivation **1/1** ; divergence **1/1** (`sh_28538d4e1001k2m6Jy2Wv4hu45.out`) ; interruption réelle `interrupt-full` **1/1** (`sh_2855645290015pVAuVZD31vmup.out`).
- Lecture serveur/ZIP synthétique transcriptions-révisions : `node --test functions/test/restore-r76-rec-capacity.test.mjs` **3/3**, dont validation réelle du ZIP et planification des 2 têtes / 3 révisions.
- Durées 250 Mio observées : complet 275-325 s (appel 178-200 s), sélectif 545 s (appel 221 s), préflight sélectif ~300-352 s.

## Build recette

- Jeton : `100-r76-rec-corrections-20261217-1` ; `check:assets` OK (80 occurrences).
- `build:recette` : **281 ressources, 10 186 876 octets** ; meta de `dist-recette/index.html` conforme.
- Vérification HTTP locale : 281/281 ressources servies.
- Captures (`maintenance-recette/r76-rec/captures/`) : `build-recette-accueil-1280x900.png` (surface statique du build) ; la garde du build a refusé l'initialisation Firebase sur hostname local (`unrecognized-hostname`) — comportement conforme, capturé comme preuve. La validation visuelle complète du build (Données, wizard) doit se faire sur l'origine recette après publication autorisée ; les captures UI complètes portent sur la source (famille `selection-*.png`, `plan-*.png`, `resultat-…`).
- `git diff --check` : propre. Différentiel UTF-8 reconstruit depuis la base V97 avec périmètre explicite : 19 fichiers (sources/tests et six documents R76-REC), incluant le nouveau test serveur/ZIP et la conception EXT-01. `git apply --stat` et `git apply --reverse --check` réussis ; les fichiers étrangers LOT-01-BIS et les captures binaires sont exclus.

## Réserves et limites

1. Rules Storage candidate **non publiée** : la capacité 250 Mio n'existe qu'en local tant que la publication n'est pas autorisée (`DEMARCHES_RULES.md`).
2. `MaxListenersExceededWarning` (`PassThrough` de `@google-cloud/storage`) persistants sur les bancs ; cause exacte non établie, aucune incidence observée sur les résultats (déjà consigné en C1).
3. Interruption réelle à 250 Mio : **qualifiée** (essai 5, `sh_2855645290015pVAuVZD31vmup.out`) ; les essais 1-4 (harnais) restent documentés.
4. Divergences à 250 Mio : **qualifiées** (essai 2, `sh_28538d4e1001k2m6Jy2Wv4hu45.out`).
5. Export grand volume (>250 Mio) : avertissement qualifié par frontière synthétique et ordre des voies ; **aucun export réel** de cette taille n'a été exercé.
6. Mesures RSS échantillonnées toutes les 2 s : pas des maxima garantis ; conditions machine influencent les durées.
7. Aucun essai physique (mobile réel), aucun test de technologie d'assistance ; qualification navigateur = simulation Chromium/Node.
8. Le test connecté `succeeded` est un état de journal placé par Admin SDK, pas une restauration réelle exécutée dans ce parcours.
9. `.env` nominatif préservé, jamais lu ni affiché ; exclus de Git et du paquet Functions (`firebase.json`, `.git/info/exclude`).

## Procédure de livraison groupée (sous autorisations distinctes)

1. **Relecture humaine** du différentiel et des captures ; GO explicite.
2. **Commit** (autorisé séparément) : indexer explicitement les 6 fichiers applicatifs/Rules, 7 tests et 6 documents R76-REC contenus dans le différentiel ; message proposé : `fix: corrections réception R76-REC et capacité V6 250 Mio`. Ne jamais `git add .`.
3. **Rules Storage** : si le GO capacité est donné, publication dédiée via Console/API (jamais `firebase deploy`), après `npm run test:firestore` et comparaison Console ; sinon conserver 100 Mio actif et le candidat reste bloqué en local.
4. **Functions** : déploiement unique `firebase deploy --only functions:restoreHistoricalArchive --project la-nostra-storia-recette` ; vérifier mémoire 4 GiB/timeout 540 s et variable d'environnement inchangée (`.env` nominatif non modifié).
5. **Hosting** : `firebase deploy --only hosting --project la-nostra-storia-recette` sur l'artefact courant ; vérifier jeton `100-r76-rec-corrections-20261217-1` dans `dist-recette/index.html` et sur l'URL publique.
6. **Validation humaine recette** (cible) : démarrage sans modale, Données (compteurs/blocs), sélection >250 Mio impossible côté client mais ~110 Mo accepté, refus Streaming, réactivation si restauration réelle autorisée (GO restauration distinct, gel + sauvegarde DEC-140 au préalable).
7. Retour arrière : Hosting Releases précédente ; Functions : redeployer avec `RESTORE_V6_RECETTE_ENABLED` inchangé (la limite serveur dépend du code, pas d'une variable) ; Rules : revenir à la version précédente via Console. Aucun rollback ne restaure des données.

## Blocages réels signalés

- Aucun blocage bloquant la livraison locale : les qualifications demandées pour ce lot (frontière, deux modes, divergences, interruption réelle, mémoire, réactivation connectée) sont toutes acquises sur émulateurs. Restent des réserves : publication Rules Storage (autorisations distinctes), export réel >250 Mio, essais physiques, avertissements `MaxListenersExceededWarning`.
