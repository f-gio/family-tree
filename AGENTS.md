# AGENTS.md

Vanilla-JS, single-page genealogy app. No framework, no bundler; scripts are plain Node. The app is served as static files by Firebase Hosting (recette/production) — GitHub Pages only serves a redirect stub. All UI text, docs, and tests are in **French**.

Références rapides : `docs/TECHNICAL_MAP.md` (domaine → fichiers → contrats historiques), `docs/TEST_MATRIX.md` (fichier → commande de test), `DEMARCHES_RULES.md` (publication des règles Firestore). Les détails vivent là-bas — ne pas les dupliquer ici.

## Production Data Safety
The Firestore database holds **real production genealogical data** (people, relationships, dates, places, notes, documents). It is NEVER test data. Treat it as read-only unless the user explicitly asks for a specific write.
- Never delete, reset, clear or overwrite Firestore collections or production data.
- Never run bulk updates, migrations, cleanup scripts or destructive database operations without explicit user approval.
- Never rename or remove existing Firestore fields automatically.
- Never modify production records as part of testing; tests must NOT write to the production Firestore database.
- Never use the production database to generate test data.
- Never delete or replace existing documents or document references.
- Preserve backward compatibility with all existing records; prefer additive, backward-compatible changes to the data model.
- Any proposed data migration must be explained first and must not run without explicit approval.
- Code changes must not trigger automatic destructive migrations at app startup.
- `firestore.rules` changes are sensitive: explicitly identify them before modifying the file.

## Layout & entrypoints
- `index.html` — page unique : import map versionné (meta `asset-release`), sprite SVG, markup de toutes les vues, court bloc `<style>` ; charge `js/form-ui.js` (2ᵉ entrée : validation globale des formulaires) puis `js/app.js` (orchestrateur, ~17 600 lignes).
- `js/` : 51 modules ES, purs (aucun accès DOM/Firebase à l'import) — localisation dans `docs/TECHNICAL_MAP.md`.
- `css/design-system.css` : feuille unique, tokens `--color-* / --space-* / --radius-*` (aliases historiques `--ink`, `--brand`, `--accent`…).
- `firestore.rules` : **référence unique des règles**, publiée manuellement (Firebase Console ou API Firebaserules — procédure dans `DEMARCHES_RULES.md`, jamais `firebase deploy`). Les SHA-256 des releases actives y sont consignés.
- `tests/fixtures/v16|v17|v18` : snapshots historiques (règles + modules cœur) — **jamais modifiables automatiquement**.

## Backend constraints
- Données dans Firestore; **aucun Firebase Storage**. Contrairement à l’ancienne règle « no Cloud Functions », le projet production dispose de la callable Gen 2 `genealogyBusinessCommand` en `us-central1` (état V94 : ACTIVE; facturation activée selon le registre PROD-01). Ne pas supposer que le projet est sur l’offre Spark ni que la Function est absente; vérifier le plan/coûts pour les changements concernés. Tout déploiement Function exige une autorisation distincte et une cible explicite. Firebase JS SDK v12 vient des imports ES de `https://www.gstatic.com/firebasejs/12.2.1/...`; JSZip est importé dynamiquement de jsDelivr uniquement pendant backup/restore.
- Collections : `people`, `families`, `documents`, `tasks`, `users`, `trees`, `settings/access`, `documentChunks`, plus les familles genealogy/source/transcription. File content is stored as Firestore `Bytes` chunks (20 MB cap, 700 KB chunks), not in Storage.
- Configuration Firebase résolue par origine dans `js/firebase-environment.js` (jamais d'accès direct au projet depuis `app.js`) ; GeoNames username + endpoint Cloudflare en `<meta>` dans `index.html` (username n'est pas un secret), service optionnel.
- Recette et production contiennent des données distinctes, sans synchronisation. Les artefacts visent la parité par construction : mêmes sources applicatives, sauf configuration d’environnement et ressources propres à un site. Vérifier les empreintes des ressources communes; ne pas assimiler cette parité de sources à une preuve d’équivalence de chaque rendu ou parcours.

## Data-model legacy compatibility
- Old props must keep working: string `birthDate`/`deathDate`, `partnerIds`/`childIds`, `marriedName`, text-only `place` values. New structured dates go in `birthDateInfo`/`deathDateInfo`/`unionDateInfo`/`endDateInfo` with shape `{type: exact|year|about|before|after|between|unknown, ...}`; never fabricate a Jan 1 from a bare year.
- `lastName` = birth name (what tree cards show); `marriedName` is the "nom d'usage" legacy field.
- Tree: vertical axis is automatic by generation; manual moves only affect horizontal, persisted in localStorage.

## Style conventions
- One style layer is CSS tokens in `css/design-system.css`; historical aliases map to them. New CSS should use tokens.
- Every `<button>` needs an explicit `type` and mobile touch targets ≥ 44 px — enforced by tests.
- All UI strings (labels, empty states, toasts, confirmations), tests, and docs are in French.
- Avant tout travail UX/UI, consulter `DESIGN_SYSTEM.md` et `docs/TECHNICAL_MAP.md`; réutiliser tokens, composants et symboles SVG existants, préserver les contrats du domaine.
- Appliquer les décisions DS-01…DS-09 et les exigences responsive/accessibilité pertinentes; une correspondance CSS statique ne prouve pas le rendu ni la conformité aux technologies d’assistance.
- Consigner les exceptions locales justifiées et écarts non résolus dans `docs/DESIGN-SYSTEM-EXCEPTIONS.md`; ne pas inventer de lien REC. Tout N3 (nouvelle règle, couleur, famille de composants ou changement structurel important) exige un accord préalable.
- Qualifier chaque correction dans le parcours utilisateur réel; exécuter uniquement les tests pertinents de `docs/TEST_MATRIX.md`, sans jamais en réduire la couverture.

## Environnements et interdictions Firebase
- Projets : **recette** `la-nostra-storia-recette` · **production** `family-tree-c2fe2` · **local** `demo-b3b-local`.
- **`.firebaserc` pointe la production par défaut** : jamais de commande Firebase sans `--project` explicite ; jamais le projet implicite comme preuve de ciblage.
- Interdits : déploiement production sans instruction distincte ; `firebase deploy` global (toujours `--only <service>`) ; écriture/lecture de données réelles depuis un test ; modification d'index, Functions ou IAM hors lot dédié.
- Publication recette Hosting : `firebase deploy --only hosting --project la-nostra-storia-recette`, uniquement si des fichiers livrés ont changé, contrôles verts et artefact à jour. Les règles Firestore ne se publient que par Console/API, avec autorisation dédiée (`DEMARCHES_RULES.md`).

## Git et livraison
- Branche de travail : **`recette`** ; `main` = production (aucun dev dessus ; merge sur accord explicite, fast-forward privilégié, cherry-pick ciblé si besoin ; après publication, réconciliation documentée puis retour sur `recette`).
- Avant chaque chantier : vérifier HEAD, `merge-base` et les différences pertinentes `main ↔ recette`.
- Interdits absolus : `git add .` / `git add -A`, `reset --hard`, `clean`, `stash`, push `--force`, rebase destructif, suppression automatique de branches, résolution automatique de conflits.
- **Aucun push ni déploiement sans autorisation explicite** ; pour une vérification purement Git, ne lancer ni build ni campagne de tests inutiles.
- Avant commit : `git diff` limité au périmètre, `git diff --check`, indexation **explicite** des seuls fichiers du lot, message `feat|fix|docs|refactor|chore|security: …` court et descriptif.
- Pousser sur `origin/recette` après contrôles verts. Ne pas déployer si seules des documents ou commandes de développement ont changé (l'artefact Hosting exclut `**/*.md`, `tests/`, `scripts/`, `package.json`, `firestore.rules`).
- Préserver tout travail local étranger au lot. Les modifications préexistantes identifiées et isolables ne bloquent pas automatiquement le travail : les exclure strictement du diff, de l’indexation, du commit et du build. En cas de conflit, changement local inattendu ou impossibilité de prouver l’isolation, s’arrêter et demander.
- L’alignement de `main`/`origin/main` sur la version réellement publiée requiert une autorisation explicite et un fast-forward vérifié; sans divergence, aucun commit de fusion ni force push. Préserver le worktree sur `recette`, vérifier toutes les refs, documenter la réconciliation puis revenir/rester sur `recette`.
- Cycle de livraison : développement et qualification sur `recette`, commit/push et Hosting recette selon autorisation, validation humaine ciblée, autorisation distincte pour Production, publication des mêmes sources/artefacts qualifiés, vérification des empreintes communes et des deux sites, puis alignement Git fast-forward autorisé. Le Hosting seul ne restaure jamais les données.
- DEC-140 — Sauvegardes proportionnées au risque : ne pas refaire systématiquement une sauvegarde complète pour une retouche sans risque significatif sur les données; consigner l’évaluation, les contrôles ciblés et les possibilités de retour Hosting. Une sauvegarde adaptée vérifiée reste requise avant risque significatif sur les données, migration ou suppression massive. Une archive ne doit jamais être qualifiée de complète au-delà de son périmètre et de son intégrité vérifiés.

## Recherche ciblée
- Partir de `docs/TECHNICAL_MAP.md` : domaine → modules → tests, plutôt que de balayer le dépôt ou de relire `app.js` en entier.
- Exclure des scans : `node_modules/`, `dist-*`, `.git/`, `docs/archive/`, `tests/fixtures/` (figés).
- Une absence de référence textuelle **ne prouve pas** l'inutilisation : vérifier les constructions dynamiques (templates `${…}`, classes concaténées, `data-*`), `window`/`globalThis`, les imports dynamiques `import(…)`, les callbacks enregistrés par nom, avant de conclure.
- Dans tout rapport : distinguer fait vérifié / hypothèse ; citer `fichier:ligne` ; ne jamais présenter une suspicion comme du code mort confirmé.

## Qualification historique, sécurité et sauvegardes
- Qualifier les structures historiques et modernes, y compris les jeux mixtes, les parcours utilisateur réels et les écritures synthétiques sur émulateur local. Regrouper les critères par mécanisme commun effectivement qualifié, conserver preuves et limites, et ne jamais assimiler un succès global à une preuve individuelle.
- Les archives familiales peuvent être lues localement en mémoire pour qualification; ne jamais les importer dans un émulateur ni les transmettre à un service externe. Ne pas relancer une recette humaine exhaustive si les preuves valides couvrent déjà le changement; distinguer consultation, persistance, droits, essais physiques et validation humaine.
- Proportionner les tests à l’impact; réutiliser les preuves toujours valides, résoudre les difficultés ordinaires du harnais sans sollicitation inutile et ne jamais affaiblir une assertion. Les écritures synthétiques de tests ciblent uniquement les émulateurs locaux, jamais la production.
- Lors d’une réouverture après gel, vérifier les Rules actives, le verrou et l’état des clients; fermer les anciennes sessions et contrôler les files hors ligne avant d’activer les Rules permanentes. Cette activation marque le début potentiel des écritures directes : le verrou de maintenance ne bloque pas nécessairement tous les chemins d’écriture. Aucun test d’écriture métier en production; aucune restauration distante.
- Ne jamais exécuter `firebase login:list --json`, afficher ou copier un token/credential. Les incidents historiques doivent être consignés sans secret; ne pas prétendre qu’une révocation a eu lieu sans preuve.
- Pour une sauvegarde manuelle, donner séparément le dossier et le nom du fichier. Si Chrome refuse un chemin sous `AppData`, enregistrer dans `Downloads`, puis copier avec l’Explorateur vers la destination vérifiée.

## Jalons V94 et conception V95
- **V94 livrée et opérationnelle (2026-12-12)** : commit publié `d8d36b8072710f73960d3cd4b91bd38e15439a57`; Hosting V94 en recette et sur les sites Production; Rules permanentes production vérifiées et verrou de maintenance levé de façon contrôlée. Les références Git de Production ont ensuite été alignées sur V94 par fast-forward. État, preuves et réserves durables : `maintenance-recette/MISSION-PROD-01-STATE.json`, `MISSION-PROD-01-V94-ACCEPTANCE.md` et `MISSION-PROD-01-GIT-ALIGN-V94-ACCEPTANCE.md`.
- Les réserves V94 demeurent : tests automatisés préexistants en échec; validation serveur incomplète et risque résiduel d’anciens clients; champs tablette à 42 px; aucun essai physique ni test avec technologie d’assistance; limites et intégrité partielle de V5; limites des journaux; validation humaine visuelle, non exhaustive. Les registres cités détaillent les faits et preuves.
- **V95 — conception validée, non implémentée** :
  - Dans Personne en modification, distinguer **Modifier** (crayon vert), **Retirer** (dissocier de la personne courante) et **Supprimer** (poubelle rouge, retrait global des espaces actifs avec confirmation). Retirer conserve l’information autonome dans Document/Recherches et les associations restantes, même après retrait de la dernière personne. Supprimer préserve l’original et la traçabilité, respecte droits et dépendances, et ne supprime silencieusement aucun justificatif dépendant. Les opérations restent en brouillon jusqu’à Enregistrer; Annuler ne produit aucune écriture. Mutualiser les mécanismes Document/Recherches et démontrer l’atomicité réelle; une évolution des Rules, Functions ou du modèle exige une autorisation spécifique. Ne pas promettre l’effacement physique des historiques. En V94, la poubelle Personne dissocie : ce comportement ne doit pas être présenté comme la suppression globale demandée en conception.
  - Dans Recherches > Justificatifs, maquettes liste/grille validées : tuiles compactes sur toutes origines, surface claire, bord arrondi, type et valeur en gras, document avec icône, personnes concernées, badge de qualification, chevron décoratif et carte entière atteignable au clavier. En liste, badge/chevron à droite; en grille, badge en pied gauche et chevron à droite. Pas de bouton Consulter redondant ni de mention systématique « Portée non précisée »; les détails métier restent accessibles au détail. Préserver filtres, compteurs, archives, actions, droits et navigation; qualifier données mixtes, noms longs, multi-personnes et desktop/tablette/mobile.
  - Ne déclarer aucune mutualisation complète sans preuve : les captures V94 montrent une divergence réelle entre rendus historiques et modernes malgré des sources partagées. La qualification V94 de composants ciblés ne vaut pas preuve d’équivalence de toutes les surfaces.
- Avant tout prompt de mission, préciser si c’est une nouvelle session ou une reprise, l’agent, le modèle, l’effort, l’usage ou non de `/goal` et les actions attendues de l’utilisateur; signaler clairement les changements et actions manuelles. Nouvelle session pour mission distincte, même session pour reprise explicitement rattachée. `/goal` est pertinent pour une mission longue (objectif < 4000 caractères), pas systématique pour une retouche; contrat et état persistants ne contiennent aucune donnée sensible. Choisir le modèle selon la difficulté et ne pas le changer sans accord. Prompt autonome, révision intégrale sauf reprise explicitement liée au contrat existant; ne pas multiplier audits, rapports intermédiaires ou changements de méthode; poursuivre les travaux indépendants malgré un blocage partiel réel. AG-17 contrôle mission/rapport, AG-05 preuves, AG-14 conformité; rôles simulés.

## Modification minimale
- Toucher uniquement le périmètre du lot : pas de refactoring opportuniste, pas de renommage, pas de réorganisation « en passant ».
- Préserver : les contrats historiques (fichiers gelés listés dans `docs/TECHNICAL_MAP.md` §C — comparaison octet vs fixtures, contrat additif des dates), les fixtures v16-v18, l'icône partagée `#icon-procedures`, les champs legacy des données, les signatures publiques utilisées.
- Tout changement de `firestore.rules` exige `npm run test:firestore` et une publication séparée autorisée.

## Tests (sélection)
- Commandes, familles et matrice zone → tests : **`docs/TEST_MATRIX.md`**. Résumé :
  - `npm run test:unit [-- --filter <texte>]` — rapide, sans navigateur ni émulateur (57 fichiers, ≈3 s) ;
  - `npm run test:firestore` — **obligatoire** dès que `firestore.rules` ou la logique d'autorisation change (émulateur local uniquement,78 tests) ;
  - `npm run test:browser [-- --filter <texte>]` — navigateurs requis ;
  - `node --test tests/<fichier>.test.mjs` — un fichier ; `node --test tests/` — campagne complète (lourde, changements transversaux seulement).
- Trois niveaux de vérification proportionnés au risque :
  - **Niveau 1 — développement courant** : `node --check <fichier>.js` + le test homonyme du module touché (filtre de la matrice) ;
  - **Niveau 2 — avant publication recette** : niveau 1 + tests d'intégration de la zone + `final-qa` (+ tests responsive/visionneuses si ces zones sont touchées) ;
  - **Niveau 3 — avant publication production** : niveau 2 + `npm run test:firestore` si règles concernées + contrôle du build réellement publié.
- Lire tous les échecs ; **jamais** désactiver ou assouplir un test pour faire passer un changement. Sous Windows, utiliser `[\r\n]` dans les regex de test (fichiers en CRLF). Les suites à options (`document-viewer-pdf-production`, `interaction-responsive-smoke`) et les fixtures sont décrites dans la matrice.

## Build et version des assets
- `npm run build:recette` → `dist-recette/` ; `npm run build:production` → `dist-production/` (gitignorés ; le build exclut règles, tests, Markdown et manifestes npm ; reproductible).
- Jeton de cache : source unique = `<meta name="asset-release">` dans `index.html` ; **toutes** les références `?v=` doivent porter la même valeur (contrat `tests/hosting-cache.test.mjs`).
- **Ne jamais éditer les ~62 occurrences à la main** : `npm run check:assets` vérifie la cohérence ; `npm run bump:assets -- <jeton>` applique le bump de façon déterministe. Format du jeton : `<séquence>-<slug>-<AAAAMMJJ>-<révision>` (ex. `24-unused-definitions-20261121-1`) — jamais d'horodatage ni de valeur aléatoire générés automatiquement.
- Après un bump : `npm run test:unit` + `npm run check:assets`, puis build ; vérifier le jeton dans `dist-*/index.html` avant toute publication.

## Arrêt obligatoire (ne pas publier, documenter)
Suspendre l'intervention et expliquer le blocage si : échec de test ou artefact incohérent · diff dépassant le périmètre du lot · projet cible ambigu · `firestore.rules` modifié sans `test:firestore` · modification locale étrangère détectée · doute sur un contrat historique ou sur l'état réel d'un environnement distant. Conserver les journaux ; ne jamais corriger en élargissant le périmètre.

## Continuité des missions
- Ouvrir une nouvelle session OpenCode pour chaque nouvelle mission.
- Avant toute implémentation, enregistrer le contrat utilisateur intégral dans `maintenance-recette/MISSION-[ID]-CONTRACT.md` et vérifier que tous ses objectifs, contraintes et critères d'acceptation y figurent.
- Initialiser `maintenance-recette/MISSION-[ID]-STATE.json` (avancement, décisions, blocages, prochaine action) et `maintenance-recette/MISSION-[ID]-ACCEPTANCE.md` (un résultat et une preuve par critère). Ces fichiers restent locaux sauf décision explicite contraire.
- Actualiser l'état et renseigner le registre à chaque jalon significatif. Un rapport intermédiaire n'est pas une clôture : poursuivre les opérations autorisées jusqu'à la livraison ou un blocage réel; sur blocage partiel, continuer les travaux indépendants.
- En cas de perte de contexte, relire dans cet ordre le contrat, l'état, le registre, puis récupérer au besoin les messages depuis l'historique natif en utilisant la CLI qui correspond effectivement à la session. Ne pas demander à l'utilisateur de retransmettre des informations avant d'avoir épuisé ces possibilités locales. Ne jamais transmettre un export non expurgé à un service externe.
- Limiter les lectures et sorties de commandes au nécessaire; conserver localement les journaux détaillés lorsque requis et présenter les synthèses avec les erreurs pertinentes. Ne jamais masquer un échec. Ne pas changer le modèle, le fournisseur ou les paramètres de compaction sans autorisation explicite.
- Avant livraison, relire le contrat, vérifier chaque critère applicable et l'associer à une preuve. Distinguer tests automatisés, simulations et essais physiques; ne pas déduire la conformité individuelle d'un résultat global; vérifier que les parcours correspondent aux actions réellement effectuées par l'utilisateur. Respecter les règles de livraison et de gouvernance existantes.
