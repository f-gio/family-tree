# Règles Firestore — référence locale et publication

`firestore.rules` est la référence locale; son SHA ne prouve pas à lui seul le
contenu d’une release active. État vérifié après publication manuelle de V70 :

| Environnement | Ruleset / date de vérification | SHA-256 du contenu exact renvoyé |
|---|---|---|
| Recette `la-nostra-storia-recette` — vérifiée le 2026-12-06 après V70 | `374959e2-9b15-4d42-9a37-f79a3779348b` | `08408a0960091a942d0f396d03fa13d8bbc3dde98f816695d0afa05ac3142292` |
| Production `family-tree-c2fe2` — dernière valeur consignée au lot 5C.3; non vérifiée pendant la préparation V70 | `50f2d73b-4d6d-4750-9bd1-212f373e1f89` | `f1d31e923dbe73426839ebf8b8ad272cbb26093ac9f0c41761c879e6cf3553dd` |

La source recette renvoyée par l’API contient des fins de ligne LF; après
normalisation EOL seulement, son contenu correspond au candidat V70 local,
SHA-256 exact `2e19ae2d4027025d487c6043e3cbd4b21468ff0812f73f43a4525c3a32018080`.
Le SHA brut actif est celui des 87 704 octets renvoyés par l’API; le candidat
local fait 88 473 octets avec des fins de ligne mixtes. Aucune différence de
contenu n’a été observée après cette seule normalisation. La production n’a pas
été consultée ni modifiée.

V70 ajoute les validations et permissions R04 aux règles V69, qui comprennent
notamment les **sept types de dates** (`exact`,
`year`, `about`, `before`, `after`, `between`, `unknown`), la validation des
transcriptions officielles (`hasNonEmptyItalian` : texte italien vide **ou**
uniquement composé de blancs refusé), les permissions partagées et le
`catch-all`. Les règles Démarches (`procedures` et sous-collection `actions`)
ont été retirées et publiées dans les deux environnements.

Les rulesets précédents, avant retrait des règles Démarches, étaient Production
`cc8f5732-749e-41fc-a359-95536d663add` et recette
`21b0044f-cc2b-4579-8a39-184ed32334eb`, au SHA-256
`8237de11f84e034d425becb74072c52ec353b7841d257aa50fbc76ce59b98648`.
Le ruleset précédent de Production a été conservé dans une archive technique
privée hors dépôt.

Les anciens fichiers secondaires — `firestore.rules.recette`,
`firestore.rules.production-candidate`, `firestore.rules.candidate` — ont été
**supprimés le 2026-11-13** : toute copie alternative créait un risque de
publication d'une ancienne version. Ne pas les recréer.

## Publication

- **Aucun `firebase deploy`** : la publication se fait en copiant le contenu
  exact de `firestore.rules` dans **Firebase Console → Firestore → Règles**,
  ou via l'API Firebaserules (`POST /v1/projects/{p}/rulesets` puis
  `PATCH /v1/projects/{p}/releases/cloud.firestore` avec le corps enveloppé
  sous `release`).
- Avant toute nouvelle publication : relever le SHA-256 local et le comparer
  à celui de la release active de l'environnement explicitement ciblé (API
  Firebaserules). Toute publication exige une autorisation dédiée, les tests
  obligatoires et une revue ciblée du diff. **Ne jamais
  publier une version historique de git** (ni l'ancien fichier à cinq types de
  dates conservé dans `tests/fixtures/v18/firestore.rules`).
- Après publication : consigner le nouvel identifiant de ruleset.
- `npm run test:firestore` est **obligatoire** dès que `firestore.rules`
  change (voir `AGENTS.md`, niveaux de vérification).

## Historique

Le fichier était autrefois gelé (pin `tests/fixtures/v18`, validation des dates à
cinq types) et les blocs « Démarches » devaient être ajoutés manuellement à la
console. Ce gel a été levé le 2026-11-13, lorsque `firestore.rules` a reçu le
contenu exact publié en production puis en recette (sept types de dates +
`hasNonEmptyItalian` renforcé). Les snapshots `tests/fixtures/v16/v17/v18`
restent historiques et ne doivent pas être modifiés.

Au lot 5C.1, les données Démarches ayant été supprimées et vérifiées dans les
deux environnements, les règles dédiées ont été retirées **du candidat local
uniquement**. Les releases actives et leurs identifiants n'ont pas été modifiés.

Au lot 5C.2, le candidat a été publié en recette sous le ruleset
`84fd9275-347d-4348-90b3-e1caf9bc5f20`. Au lot 5C.3, le même contenu a été
publié en Production sous le ruleset `50f2d73b-4d6d-4750-9bd1-212f373e1f89`.
Les deux contenus actifs ont ensuite été relus et comparés au candidat.
