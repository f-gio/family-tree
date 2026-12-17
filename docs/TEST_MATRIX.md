# Matrice des tests ciblés — La Nostra Storia

> Objectif : choisir le bon test sans redécouvrir la structure du dépôt à chaque intervention.
> Complète `docs/TECHNICAL_MAP.md` (domaine → fichiers) et `AGENTS.md` (règles).
> **123 fichiers** `tests/*.test.mjs` au total : **70 sans Playwright** (famille `unit`), **53 avec Playwright** (famille `browser`).

## 1. Commandes

| Commande | Portée | Préparation | Mesure |
|---|---|---|---|
| `npm run test:unit` | Tous les tests **sans Playwright** (70 fichiers) | Aucune | **710 tests / ≈3 s** (mesuré) |
| `npm run test:unit -- --filter <texte>` | Sous-groupe unitaire : noms de fichiers contenant `<texte>` (ex. `person`, `tree`, `directory`) | Aucune | instantané |
| `npm run test:browser` | Tous les tests **avec Playwright** (53 fichiers), **1 fichier à la fois** | Navigateurs Playwright installés | **419 tests / ≈25 min** (mesuré) |
| `npm run test:browser -- --filter <texte>` | Sous-groupe navigateur (ex. `person` → 7 fichiers) | Navigateurs | idem |
| `npm run test:browser -- --concurrency <n>` | Jeu navigateur exécuté en parallèle (`n >= 1`) — **plus rapide mais instable** | Navigateurs | voir §3 |
| `npm run test:firestore` | Règles + intégration Firestore (**96 tests**, dont la campagne GF02 des rapprochements : refus autoritatifs, effets partiels, droits, proposition, payload falsifié, rejeu idempotent) | Émulateurs locaux auto-lancés (JAVA requis) ; projet fictif `demo-b3b-local` | **≈25–40 s** (mesuré) |
| `npm run test:collection` | Collecte documentaire avec persistance réelle (**9 tests** : moteur, callable, propositions, G01, G07 restauration) | Émulateurs Firestore/Auth/Functions | **≈35 s** (mesuré) |
| `npm run test:collection-connected` | Parcours navigateur connecté aux émulateurs (G04) — se saute sans émulateur | Émulateurs Firestore/Auth/Functions | **≈40 s** (mesuré) |
| `npm run test:restore-large` | Archive ZIP proche de 90 Mio, cinq fichiers de 18 Mio, prévalidation, altération de génération, bail, reprise et vérification SHA-256 binaire | Émulateurs Auth/Firestore/Functions/Storage locaux uniquement (`demo-b3b-local`) | ≈4 min 37 s (mesuré) |
| `node --test functions/test/environment-guard.test.mjs functions/test/genealogy-recipe-guard.test.mjs functions/test/restore-core.test.mjs functions/test/restore-guard.test.mjs` | Allowlist local/recette de `genealogyBusinessCommand`, refus auth en recette simulée, restauration strictement locale, contrats ZIP ciblés | Aucune pour les gardes et le cœur | ciblé |
| `npm run test:responsive` | Suite responsive historique (viewports réels) | Navigateurs | — |
| `node --test tests/<fichier>.test.mjs` | Un fichier précis | Selon le fichier | <1 s (unitaire) |
| `node --test tests/` | Campagne complète (109 fichiers) | Navigateurs + émulateur selon les fichiers | lourde — réservée aux changements transversaux |
| `npm run check:assets` | Cohérence du jeton de cache (`asset-release` + `?v=`) | Aucune | instantané |
| `npm run bump:assets -- <jeton>` | Bump déterministe du jeton dans `index.html` (62 occurrences) | Aucune | instantané |
| `npm run build:recette` / `npm run build:production` | Artefacts locaux **non déployés** (`dist-*`, gitignorés) | `node_modules` | quelques secondes (258 / 274 fichiers) |

Règles d'usage : le code de sortie est propagé (aucun échec masqué) ; les familles ne contactent jamais Firebase distant ; privilégier `test:unit` + le `--filter` de la zone avant toute campagne plus large. **Lancer `test:browser` sans `--concurrency`** : la concurrence 1 est la valeur validée pour une campagne complète stable (voir §3).

## 2. Matrice zone → fichiers → commandes

| Zone | Fichiers source principaux (voir carte) | Tests | Commandes recommandées |
|---|---|---|---|
| Personnes | `app.js` (modale et brouillon de collecte), `person-print-sheet.js`, `person-*`, `family-*` | `person-*`, `person-research-collection` (navigateur), `family-*`, `identity-ui`, `multiple-tree-transfer-ui`, `transfer-diagnostic`, `bounded-dates` | `npm run test:unit -- --filter person` + `--filter family` + `--filter identity` ; navigateur ciblé : `node --test tests/person-research-collection.test.mjs tests/person-detail-page.test.mjs` |
| Annuaire | `directory-advanced.js`, `directory-utils.js` (gelé) | `directory-filters` (runtime), `qa-70-cases`, `genealogy-model` (legacy), `directory-*`, `search-clear-click`, `compact-place-format` | `npm run test:unit -- --filter directory` ; puis `npm run test:browser -- --filter directory` ; legacy : `node --test tests/qa-70-cases.test.mjs tests/genealogy-model.test.mjs` |
| Arbre | `tree-*` (2 layouts), `tree-model` | `tree-*` (9 unitaires), `admin-treequality-sheets-lot3c` | `npm run test:unit -- --filter tree` + `npm run test:browser -- --filter tree` |
| Parcours / frise | `life-journey.js`, `life-timeline.js` | `life-journey`, `life-timeline`, `person-detail-page` (icônes) | `npm run test:unit -- --filter life` + `npm run test:browser -- --filter life` |
| Documents & preuves | `document-*` (dont `document-file-storage.js`), `genealogy-proof*`, `fact-conclusions` | `document-*` (dont `document-file-storage` ; hors viewers), `genealogy-proof*`, `fact-conclusions`, `proof-*` | `npm run test:unit -- --filter document` + `--filter proof` ; `npm run test:browser -- --filter document` |
| Collecte documentaire (lots 01-E/F/G) | `document-collection-engine|templates|draft|store|form.js`, `justification-targets.js` (table de compatibilité information ↔ fait, GF01), câblage `app.js` (modale commune, panneau Informations relevées, rapprochement direct, bloc Recherches), `firestore.rules` (contrôle autoritatif à la persistance, GF02) | `document-collection-engine`, `document-collection-store`, `document-collection-draft`, `document-collection-templates`, `document-collection-form`, `document-collection-ui` (navigateur), `document-collection-connected` (navigateur + émulateurs, G04), `justification-rules-parity` (parité table JS ↔ Rules) | `npm run test:unit -- --filter document-collection` ; `npm run test:unit -- --filter justification` ; persistance réelle : `npm run test:collection` puis `npm run test:collection-connected` ; Rules : `npm run test:firestore` ; `npm run test:browser -- --filter document-collection` |
| Sources officielles | `source-document-model.js`, `genealogy-collaboration*`, `genealogy-workspace*`, `functions/src/environment-guard.js` | `source-*`, `genealogy-collaboration`, `genealogy-workspace*`, commandes généalogiques de `firestore-emulator` | `npm run test:unit -- --filter source` + `--filter collaboration` + `--filter workspace` ; test Functions ciblé ci-dessus ; `npm run test:firestore` |
| Visionneuses PDF/image | `document-pdf-viewer.js`, `document-image-viewer.js`, `vendor/pdfjs/` | `pdf-viewer-validation`, `document-viewer-mobile`, `document-viewer-pdf-production`, `document-detail-page` | `npm run test:browser -- --filter viewer` + `--filter pdf` |
| Transcription | `transcription-*`, `document-transcription.js` | `transcription-*` (8), `document-transcription` | `npm run test:unit -- --filter transcription` + `npm run test:browser -- --filter transcription` |
| Auth & autorisations | `firebase-environment.js`, `firestore.rules` | `firestore-emulator` (78), `emulator-guard`, `firebase-environment`, `production-environment`, `blocked-services` | **`npm run test:firestore`** (obligatoire si règles changent) ; `npm run test:unit -- --filter emulator` + `--filter firebase` + `--filter blocked` |
| Firebase / persistance | `backup-utils.js`, `backup-archive.js`, `functions/src/restore-core.js`, `functions/src/index.js`, `storage.rules`, `tests/restore-wizard-emulator.test.mjs`, `tests/restore-wizard-responsive.test.mjs` | `backup-archive`, `backup-restore`, `restore-core`, `restore-guard`, `restore-storage`, `restore-wizard-emulator`, `restore-wizard-responsive` | `npm run test:unit -- --filter backup` ; responsive Chromium : `node --test tests/restore-wizard-responsive.test.mjs` ; parcours réel synthétique, émulateurs locaux seulement : définir `RESTORE_OPERATOR_EMAILS=r76-c3b3-browser@example.test`, puis `firebase emulators:exec --only firestore,auth,functions,storage --project demo-b3b-local "node --test --test-concurrency=1 tests/restore-wizard-emulator.test.mjs"` ; volume/reprise : `npm run test:restore-large` ; Rules : `npm run test:firestore` |
| Import/export & compat | `backup-*` (champs legacy), restauration v4/v5 | `backup-archive`, `backup-restore` | mêmes commandes ; restaurations réelles = interdites hors autorisation (voir rapports 5B) |
| Interfaces mobile/desktop & navigation | `index.html`, `design-system.css` + `print-sheet.css` (ordre des `<link>`), `navigation-*`, `form-ui.js`, `ui-components.js` | `navigation-*`, `modals-forms-ui`, `mobile-*`, `ios-*`, `interaction-*`, `responsive-*`, `design-system-foundation`, `page-headings`, `tile-*`, `tasks-*`, `identity-ui`, `evolution-final-qa` | `npm run test:unit -- --filter navigation` + `--filter modal` + `--filter tile` ; `npm run test:browser -- --filter mobile` + `--filter responsive` + `--filter interaction` ; `npm run test:responsive` (viewports réels) |
| Cache, version & build | `index.html` (meta), `scripts/bump-asset-release.mjs`, `scripts/build-*.mjs` | `hosting-cache`, `asset-release`, `design-system-foundation`, `build-recette-environment`, `production-environment` | `node --test tests/hosting-cache.test.mjs tests/asset-release.test.mjs` ; `npm run check:assets` ; `npm run build:recette` |
| Règles Firestore (invariants) | `firestore.rules`, `tests/firestore-rules-invariants.mjs` | `final-qa`, `interaction-language`, `responsive-accessibility` + sections de `firestore-emulator` | `npm run test:firestore` + `npm run test:unit -- --filter final` + `--filter interaction` + `--filter responsive` |

## 3. Préparations et pièges par famille

| Fichier / famille | Particularité |
|---|---|
| `firestore-emulator.mjs` | **Jamais lancé directement** : uniquement via `npm run test:firestore` (garde anti-production). Nom sans `.test` pour échapper à la découverte automatique. |
| `proof-guided-creation.test.mjs` | Nécessite l'émulateur ; se saute proprement sinon (reste dans `unit`). |
| `interaction-responsive-smoke.test.mjs` | Nécessite une variable d'environnement ; skip silencieux sinon. |
| `document-viewer-pdf-production.test.mjs` | Playwright **Chromium + WebKit** et serveur local requis. |
| `emulator-guard.test.mjs` | Pur : valide les gardes avec des environnements factices, aucun émulateur. |
| `helpers.mjs` | Non un test : serveur statique + garde réseau partagés par les tests navigateur. |
| `scripts/run-tests.mjs` | Sélecteur de familles + option `--concurrency`. **La famille `browser` tourne avec `--test-concurrency=1` par défaut** : en concurrence native (7 fichiers simultanés sur 8 cœurs), 3 campagnes complètes sur 3 ont échoué (2 à 5 échecs, toujours des tests différents, tous verts isolément). À 1 worker, la même campagne est verte : 408 tests / 0 échec / ≈18 min. La cause est la charge, pas le code — aucun test désactivé, aucun délai relevé. |
| Fixtures `tests/fixtures/v16-v18` | **Jamais exécutées, jamais modifiées** (snapshots historiques, §C de la carte). |
| Tests qui lisent des fichiers vivants | `final-qa`, `interaction-language`, `responsive-accessibility` : relisent `index.html`, `design-system.css`, `app.js`, `firestore.rules` — un changement de ces fichiers les concerne. |

## 4. Sélection recommandée par type de changement

| Changement | Minimum | Renfort |
|---|---|---|
| Module pur (`genealogy-*`, `tree-model`, `backup-*`…) | `node --check` + test homonyme (filtre) | `npm run test:unit` |
| `js/app.js` / `index.html` / `css/` | `npm run test:unit` | tests de la zone (filtres ci-dessus) + `final-qa` |
| `firestore.rules` / autorisations | **`npm run test:firestore` (obligatoire)** | `npm run test:unit -- --filter final` |
| Visionneuses / atelier | tests de la zone (famille browser) | `npm run test:unit` |
| Livraison publiable | `npm run test:unit` + `check:assets` + build | tests de la zone modifiée ; `test:browser` si UI touchée |

Ne jamais masquer un échec ni assouplir un test pour faire passer un changement ; en cas de doute, conserver et documenter (AGENTS.md §Arrêt).
