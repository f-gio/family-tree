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
