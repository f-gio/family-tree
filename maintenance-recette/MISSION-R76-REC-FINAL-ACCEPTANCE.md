# R76-REC — Acceptation finale REC-11 à REC-16

| Critère | Résultat | Preuve |
|---|---|---|
| REC-11 coordination, intégrité, ressources | Qualifié avec réserve | Verrou navigateur déjà testé; traitement Storage inchangé; aucune cause de fuite/consommation excessive établie dans les mesures acquises. La cause distante de `internal` demeure indéterminée. |
| REC-12 erreur callable, code utile, message et référence | Qualifié localement | `tests/restore-error.test.mjs` et `functions/test/restore-preflight-diagnostics.test.mjs`; catégorie utile conservée, message sûr et UUID seulement, détail privé masqué. |
| REC-13 transfert incomplet | Qualifié sur émulateur | `tests/restore-wizard-emulator.test.mjs` observe `state: incomplete`; ce transfert n'est pas annoncé réutilisable. |
| REC-13 archive reçue, analyse échouée | Qualifié sur émulateur | Préflight refusé pour empreinte; `inspect-upload` confirme `uploaded`, l'analyse est relançable et réutilise `sourceOperationId` (repli `operationId`). |
| REC-13 état inconnu / transfert indisponible | Qualifié par tests ciblés | UUID inconnu refusé par callable (`functions/not-found`); tests unitaires couvrent `unknown`, `unavailable`, `incomplete` sans annoncer de reprise. |
| Préflight sans écriture métier | Qualifié sur émulateur | Avant préparation et après refus : collections métier vides; après préflight réussi, journal `prepared` présent, mais aucune donnée métier écrite avant confirmation. |
| REC-14 à REC-16 | Réutilisé | Chromium responsive passé précédemment; code inchangé dans cette reprise. |
| Build recette et candidat local | Qualifié localement | `check:assets` OK (80 occurrences); build `dist-recette` 283/283 ressources servies, jeton inchangé. |

Réserves : la cause racine de l'incident distant n'est pas identifiable à partir des traces conservées. La trace HTTP 400 citée est une vérification callable réussie (52,932 s); la trace HTTP 429 est une indisponibilité ponctuelle d'instance distincte. Les 100 dernières lignes consultées antérieurement ne contenaient pas ces exécutions. Faute d'identifiant d'opération exact et d'une requête Cloud Logging filtrée par trace, l'existence actuelle de l'objet temporaire, du journal et du verrou n'est pas vérifiée; ne pas les déclarer absents. Aucune donnée familiale n'a été lue. Le `MaxListenersExceededWarning` reste une réserve, sans fuite ni consommation anormale significative démontrée.

## Préparation de livraison

- Jeton renouvelé : `101-r76-rec11-16-20261218-1`.
- `npm run check:assets` : 80/80 occurrences cohérentes.
- `npm run build:recette` : 283 ressources; 283/283 servies en local; meta de `dist-recette/index.html` conforme.
- Après régénération du build, `npm run test:unit` : 747/747 réussis. Une première exécution avant rebuild avait relevé l'ancien jeton dans le `dist-recette` précédent; elle a été corrigée en respectant l'ordre bump → build → tests, sans changement d'assertion.
- Les qualifications déjà acquises sont réutilisées : 70/70 tests ciblés antérieurs, 7/7 complémentaires, parcours émulateur intégré 1/1, responsive UX déjà passé, mesures de capacité antérieures.
- Configuration distante observée avant déploiement via `firebase functions:list --project la-nostra-storia-recette` : `restoreHistoricalArchive`, v2 callable, `us-central1`, 4096 MiB, Node.js 22.
- Hors périmètre et laissés intacts : fichiers LOT-01-BIS, différentiels/captures R76 historiques non nécessaires au lot, état persistant local et tout changement préexistant non listé au manifeste de commit.

## Résultat de livraison autorisée

- Commit de code et preuves ciblées `191aed8381cee2c4a2d374e9dedd5b9638afa445` (`fix: fiabiliser la restauration R76-REC`), poussé fast-forward à `origin/recette`.
- Function `restoreHistoricalArchive` : mise à jour réussie, puis inventaire la confirme v2 callable, active/présente, `us-central1`, 4096 MiB, Node.js 22; définition source inchangée pour timeout 540 s, `maxInstances: 1`, `concurrency: 1`; seuil Storage 250 Mio et allowlist opérateur conservés.
- Hosting recette : publication réussie à `https://la-nostra-storia-recette.web.app/`; GET HTTP 200, titre attendu, jeton `101-r76-rec11-16-20261218-1`.
- Build livré : 283 ressources; Hosting a trouvé 283 fichiers dans `dist-recette`.
- Effet CLI à signaler : pendant le déploiement Function, Firebase CLI a annoncé la génération d'identités de service Pub/Sub et Eventarc. Aucun changement de rôle IAM n'a été demandé ou appliqué manuellement. Aucun changement Rules, appel métier, transfert ou restauration n'a été fait.
- Git après push : `HEAD` et `origin/recette` alignés sur le commit livré. Le worktree principal reste à son HEAD préexistant `81596cbff749df28c428cc5b689652a52a0b6d10`.
