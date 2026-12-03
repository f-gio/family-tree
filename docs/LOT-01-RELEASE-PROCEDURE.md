# Procédure consolidée — livraison contrôlée du LOT 01 en recette

Ce document prépare une livraison éventuelle, mais n’autorise aucune opération distante. Le LOT 01-H reste qualifié uniquement sur émulateurs; l’activation distante de restauration est hors de cette livraison.

## 1. Revue préalable

- Relever branche `recette`, HEAD, `merge-base main recette`, statut et diff cumulé A–H; faire examiner explicitement les changements préexistants, les fichiers non suivis, dépendances, `firestore.rules`, `storage.rules`, `firebase.json`, `functions/` et l’artefact.
- Ne pas assimiler le diff local cumulé à un lot homogène. Établir une liste approuvée des fichiers A–G généalogiques à publier, puis une liste excluant explicitement H/restauration si ces éléments ne sont pas requis.
- Vérifier les fixtures historiques gelées, les contrats des champs legacy, les dépendances Node 22 / Functions v2 et toutes les compatibilités intermédiaires avec les Functions existantes.
- Confirmer l’autorisation humaine distincte, le projet exact `la-nostra-storia-recette` et les comptes/rôles de recette. Aucun projet implicite.

## 2. Sauvegarde et retour arrière (M4)

- **DEC-140, validée le 3 décembre 2026 — politique en vigueur :** une sauvegarde complète des données recette n’est pas systématiquement requise avant chaque livraison. Cette décision remplace explicitement la règle antérieure de cette procédure (« avant toute publication, réaliser et vérifier une sauvegarde recette »), qui reste conservée ici comme historique mais ne s’applique plus aux lots à faible risque.
- Pour une correction UX/UI, de navigation, de modale ou fonctionnelle sans risque significatif pour les données : vérifier l’état Git et le périmètre du diff, documenter le risque, réussir les tests et le build de production, identifier l’artefact Hosting précédent et confirmer le retour arrière applicatif, vérifier la compatibilité des données et services existants, puis vérifier la version effectivement publiée. Aucune nouvelle sauvegarde complète n’est exigée.
- Pour une migration, suppression, modification massive ou toute intervention présentant un risque significatif pour les données : une sauvegarde adaptée, vérifiée et exploitable reste obligatoire avant publication. Pour les Rules, Functions et mécanismes sensibles de persistance, évaluer explicitement le risque et suivre leurs procédures dédiées. Les autorisations préalables restent obligatoires.
- Le retour arrière Hosting consiste à rétablir l’artefact précédent compatible. Ne pas supprimer ni restaurer par-dessus des documents métier; toute donnée partiellement écrite requiert diagnostic et décision humaine. Ne jamais utiliser les données de production comme test.
- Conserver l’artefact Hosting précédent et les versions précédentes de chaque Function/Rules ainsi que les diagnostics de santé.
- Retour arrière compatible M4 : rétablir d’abord l’artefact Hosting antérieur compatible, puis seulement les versions Functions/Rules compatibles si nécessaire. Ne pas supprimer ni restaurer par-dessus des documents métier; toute donnée partiellement écrite requiert diagnostic et décision humaine.

### Évaluation de risque — Mission 001 (3 décembre 2026)

- Lot classé **faible risque données** : correction d’accès UX dans la fiche Personne et préparation différée d’une collecte dans le brouillon de modification existant.
- Aucun changement de modèle, champ Firestore, collection, Rules, Function, mécanisme de sauvegarde/restauration ou migration. Le diff applicatif n’effectue aucune écriture au déploiement.
- Les données préparées restent dans l’état de brouillon de l’application; l’annulation de la modale restaure l’état antérieur et l’annulation de la fiche ne valide ni collecte ni association. L’enregistrement réutilise les chemins de persistance existants après la sauvegarde du parent. Les échecs partiels restent signalés par les mécanismes existants; aucun remplacement global de données n’est introduit.
- Les tests navigateur synthétiques interceptent les points d’écriture et vérifient zéro écriture avant validation, une seule validation de collecte, l’absence de création d’un document orphelin et la conservation des données antérieures. Les tests ne prouvent pas une transaction distribuée atomique; le comportement reste additif et compatible avec les fiches historiques.
- Conclusion : aucun risque significatif identifié de perte, corruption ou duplication justifiant une nouvelle sauvegarde complète pour ce lot. Cette conclusion ne vaut pas autorisation de publier : les contrôles, l’identification de la version Hosting précédente et les autorisations de livraison restent requis.

### Évaluation de risque — Mission 001B

- Lot classé **faible risque données** : mutualisation d’un formulaire existant, préparation d’un nouveau document dans la session Personne et révision d’une affirmation documentaire existante.
- Aucun changement de schéma, migration, Rules, Function, accès ou restauration. Les nouveaux documents restent en mémoire avec leur fiche et ne rejoignent Firestore (métadonnées et chunks) qu’à l’enregistrement explicite de la fiche Personne ; l’annulation de la modale ou de la fiche abandonne ce brouillon.
- Une affirmation existante est révisée via le store officiel déjà utilisé, avec le même identifiant et la révision courante attendue. Le formulaire part du snapshot complet et ne remplace que ses champs représentés ; source, documents, références, sujets et champs non édités sont préservés. La nouvelle révision suit la transaction et l’historique existants.
- Les tests navigateur synthétiques interceptent les écritures et couvrent annulation, création différée, révision avec contrôle de l’identifiant/version, conservation des références et absence de doublon. Les tests de store/émulateur restent complémentaires ; aucune donnée distante n’est utilisée.
- Conclusion DEC-140 : aucun risque significatif identifié justifiant une sauvegarde complète recette supplémentaire. La réversibilité applicative reste le retour à l’artefact Hosting recette précédent ; aucune donnée métier ne doit être effacée ou restaurée par-dessus.

## 3. Périmètre et ordre de publication

Composants du correctif courant à inclure si la callable généalogique fait partie du sous-lot approuvé : `functions/src/environment-guard.js`, `functions/src/index.js`, les dépendances déclarées dans `functions/package.json`, `index.html`, `js/app.js` et les tests associés. Le code généalogique LOT 01 correspondant (`genealogyBusinessCommand`, `business-commands.js` et adaptateurs appelants) est à vérifier avec son diff cumulé; il n’est pas à remplacer par le seul correctif de garde. Les Firestore Rules déjà modifiées ne changent pas dans cette correction, mais restent à inclure si elles sont nécessaires aux fonctionnalités retenues et doivent être publiées/testées séparément. `restore-core.js`, `restoreHistoricalArchive`, `storage.rules` et l’activation du bucket ne sont pas nécessaires à la disponibilité des commandes généalogiques; ne pas les inclure dans la publication recette sans décision distincte.

1. **Firestore Rules** : publier seulement les règles requises par le sous-lot approuvé, après `npm run test:firestore`, contrôle du diff et procédure manuelle `DEMARCHES_RULES.md`. Publication Console/API autorisée séparément; jamais `firebase deploy`.
2. **Functions** : publier uniquement les Functions requises au LOT 01, avec Node 22 / Functions v2 vérifiés. La callable généalogique accepte seulement l’émulateur fictif ou le projet recette exact; la callable de restauration reste bloquée hors des émulateurs. Vérifier l’authentification, le rôle administrateur, le registre fermé des commandes, les validations métier et le bail de maintenance.
3. **Hosting recette** : après Functions/Règles compatibles, reconstruire `dist-recette`, vérifier son jeton d’assets et les ressources, exécuter les tests ciblés, puis publier uniquement Hosting avec `--project la-nostra-storia-recette` après autorisation explicite. Ne jamais faire de déploiement global.
4. Après chaque étape, vérifier les erreurs d’autorisation, logs, santé et comportement; arrêter immédiatement à tout écart avant de poursuivre.

Les Rules Storage, le bucket, CORS, IAM, rétention et la callable de restauration ne sont pas nécessaires pour les commandes généalogiques et ne doivent pas être publiés/activés dans cette livraison. Le code de restauration refuse les environnements distants; l’interface masque le parcours hors local. Les sauvegardes/export ZIP disponibles sont conservés.

## 4. Critères d’arrêt

Arrêter et demander une décision si : diff non expliqué ou local étranger; cible, rôle ou périmètre ambigu; échec de test/build; incohérence du jeton/artefact; Function incompatible avec une version intermédiaire; accès refusé inattendu; commande hors registre; verrou actif non attendu; anomalie de données, coût ou journal; ou besoin d’activer Storage/restauration pour poursuivre.

Ne pas assouplir les Rules, l’authentification, l’autorisation, la validation ou les contrôles de concurrence pour contourner un arrêt.

## 5. Recette humaine post-publication

Faire valider sur comptes fictifs approuvés et données de recette :

- desktop : authentification/rôles, commandes généalogiques concernées, références et historique, sauvegarde/export, erreurs et retours arrière;
- mobile : parcours principal, modales, saisie, navigation et cibles tactiles;
- tablette : mises en page, panneaux, dialogues et actions.

Confirmer sur les trois formats que la sauvegarde/export reste disponible et qu’aucune restauration distante n’est proposée. Ne jamais restaurer une archive réelle dans cette recette sans autorisation séparée.
