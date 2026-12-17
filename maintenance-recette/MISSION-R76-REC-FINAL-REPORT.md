# R76-REC — Résultat ciblé de finalisation

## Conclusion

La cause racine du `internal` observé pendant la validation humaine n'est **pas établie** par les preuves conservées. La trace HTTP 400 (52,932 s) est associée à une vérification callable réussie; la trace HTTP 429 correspond à une indisponibilité ponctuelle d'instance, distincte. Les avertissements `MaxListenersExceededWarning` ne suffisent pas à relier ces faits à l'échec.

La consultation antérieure de 100 lignes récentes de `restoreHistoricalArchive` n'a retrouvé ni les traces citées ni l'exécution concernée. Sans trace exploitable ou identifiant d'opération exact, l'état de l'objet Storage temporaire, du journal d'opération et du verrou ne peut être confirmé. Ils ne sont pas déclarés absents. Aucun contenu familial n'a été téléchargé ou inspecté. Il reste impossible d'identifier si l'échec a eu lieu pendant le transfert, la lecture ZIP, la validation ou la préparation du plan.

## Correction locale et impacts

- Messages d'erreur callable : catégories métier conservées, explication française sûre, détails sensibles masqués; référence affichée uniquement si elle respecte le format UUID attendu.
- Reprise : l'interface ne propose « Reprendre l'analyse » que si l'inspection serveur confirme l'état `uploaded`. Un transfert `incomplete` implique un nouvel envoi; un état inconnu reste à vérifier, sans promesse de reprise.
- Correction d'un défaut constaté sur émulateur : `inspect-upload` fournit désormais `sourceOperationId` (et le client garde un repli vers `operationId`), permettant de réanalyser l'archive confirmée après échec du préflight.
- Les trois demandes UX groupées (sous-titre Données retiré, zéro traduction distingué de l'indisponibilité, descriptions simplifiées) demeurent dans le candidat et leurs qualifications précédentes sont réutilisées.
- Aucun changement Rules/IAM ou d'environnement distant. L'objet Storage réel, le modèle métier et les opérations de restauration ne sont pas modifiés par ces tests.

## Preuves ciblées

- 7/7 tests unitaires : `tests/restore-error.test.mjs`, `tests/restore-call-lock.test.mjs`, `functions/test/restore-preflight-diagnostics.test.mjs`.
- 1/1 parcours navigateur V6 sur émulateurs locaux : `tests/restore-wizard-emulator.test.mjs`. Il qualifie l'erreur d'intégrité et l'analyse réessayable, l'état incomplet, une opération inconnue, l'absence d'écritures métier lors du préflight refusé et le journal `prepared` sans écriture métier avant confirmation.
- Syntaxe des fichiers touchés et `git diff --check` : OK.
- Jeton livraison `101-r76-rec11-16-20261218-1`; `npm run check:assets` : OK, 80 occurrences cohérentes.
- `npm run build:recette` : OK, 283/283 ressources servies localement.
- `npm run test:unit` après build : 747/747 réussis. Première passe pré-build : 746/747 à cause de l'artefact précédent portant encore le jeton 100; build puis relance verte, aucune assertion modifiée.
- Les qualifications REC-14 à REC-16 et les mesures de capacité antérieures sont réutilisées, sans campagne générale. Le warning de flux reste une réserve documentée.

## Livraison

Commit de livraison : `191aed8381cee2c4a2d374e9dedd5b9638afa445` (`fix: fiabiliser la restauration R76-REC`), poussé fast-forward sur `origin/recette`. La Function `restoreHistoricalArchive` a été mise à jour avec succès en projet recette; `functions:list` la confirme v2 callable en `us-central1`, 4096 MiB, Node.js 22; le code conserve timeout 540 s, une instance/concurrence, allowlist opérateur et limite V6 250 Mio. Hosting a été publié depuis `dist-recette` du commit, 283 fichiers trouvés; l'URL recette répond HTTP 200 avec le titre attendu et le jeton `101-r76-rec11-16-20261218-1`. HEAD et `origin/recette` sont alignés sur le commit livré. Le worktree principal est resté inchangé à `81596cbff749df28c428cc5b689652a52a0b6d10`.

Écart de plateforme à signaler : pendant le déploiement Function, la CLI Firebase a annoncé la génération d'identités de service Pub/Sub et Eventarc. Aucun changement IAM manuel ni rôle n'a été appliqué; aucun changement Rules n'a été effectué. La cause historique demeure une réserve diagnostique, non identifiée et non prétendue corrigée. L'existence de l'objet Storage, du journal d'opération et du verrou historiques reste non vérifiée, aucun n'est déclaré absent. La prochaine étape est la validation humaine en recette avec l'archive réelle, uniquement jusqu'à l'écran de comparaison et sans restauration.
