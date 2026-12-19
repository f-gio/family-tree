# R76-REC-19/20 — Contrat utilisateur intégral

Poursuivre la mission R76-REC existante avec son contrat, son état persistant et son /goal.

BASELINE

Version livrée : 104-selective-recette-20261218-1.
Révision Function : restorehistoricalarchive-00005-xex.
Projet : la-nostra-storia-recette.
Référence de l'incident : 6a507139-ea6b-4648-b1fd-56be45ae39c2.

Réutiliser intégralement le rapport MISSION-R76-ARB-27-INCIDENT-DIAGNOSTIC.md.

NOUVELLES PREUVES NAVIGATEUR

La console Chrome de l'onglet ayant rencontré l'incident affiche :

1. Access to fetch at 'https://us-central1-la-nostra-storia-recette.cloudfunctions.net/restoreHistoricalArchive' from origin 'https://la-nostra-storia-recette.web.app' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.

2. Failed to load resource: net::ERR_FAILED.

3. Response to preflight request doesn't pass access control check: No 'Access-Control-Allow-Origin' header is present on the requested resource.

4. Failed to load resource: net::ERR_FAILED.

L'onglet Network ouvert après l'incident ne contient aucune requête historique de restauration exploitable.

Ne pas demander de nouvelles captures ni recommencer les investigations historiques déjà réalisées.

FAITS ACQUIS

- Préflight serveur réussi en 131,6 secondes.
- Journal technique créé.
- Liaison journal-transfert réussie.
- HTTP 200 côté serveur.
- Autre POST rejeté HTTP 429, 60 secondes après le début du préflight.
- Une instance, concurrence de 1.
- Blocages CORS constatés côté navigateur.
- Action exacte du POST 429 non démontrée.
- Origine exacte de l'absence des en-têtes CORS non démontrée.

REC-19 — CORRECTION DU PARCOURS NAVIGATEUR

Examiner de manière ciblée :

- la version effective du SDK Firebase et la configuration réelle du timeout callable ;
- les wrappers, délais implicites, AbortController et mécanismes intermédiaires ;
- la configuration CORS effective de la Function ;
- la distinction entre préflight HTTP OPTIONS et préflight métier ;
- les réponses d'erreur infrastructure susceptibles de ne pas contenir les en-têtes CORS ;
- le comportement du client lors d'une réponse tardive, perdue ou inaccessible.

Ne pas considérer automatiquement CORS comme la cause racine.

Ne pas introduire d'autorisation CORS générique ni désactiver les protections.

REC-20 — RÉCUPÉRATION FIABLE DU PLAN

Réutiliser les mécanismes existants inspect-upload, journal technique et liaison journal-transfert.

Concevoir et qualifier un parcours permettant de retrouver un plan déjà préparé après une interruption navigateur.

Exigences :

- aucun nouveau transfert si l'archive temporaire est confirmée ;
- aucune nouvelle analyse si un plan valide existe déjà ;
- aucune duplication de journal ;
- aucune écriture métier ;
- aucune confirmation automatique de restauration ;
- récupération réservée à l'opérateur autorisé ;
- gestion explicite des états en cours, préparé, indisponible temporairement et réellement échoué ;
- tentatives de récupération espacées, bornées et sans boucle agressive ;
- conservation de la référence technique ;
- affichage utilisateur clair, sans jargon ;
- possibilité de retrouver le plan après rechargement si les mécanismes existants le permettent de manière sûre.

Ne pas annuler une opération dont l'état serveur reste incertain.

QUALIFICATION CIBLÉE

Reproduire localement, avec données synthétiques :

1. Analyse longue dépassant 60 secondes.
2. Analyse réussie avec réponse navigateur perdue.
3. Récupération temporairement indisponible, notamment HTTP 429.
4. Réapparition du service et récupération du journal existant.
5. Accès effectif à l'écran de comparaison.
6. Absence de nouveau transfert, de nouvelle analyse, de journal dupliqué et d'écriture métier.

Utiliser une injection contrôlée des erreurs réseau si nécessaire. Distinguer clairement les comportements simulés des comportements réellement observés sur Cloud Run.

Réutiliser toutes les qualifications précédentes. Aucun nouvel audit général.

PÉRIMÈTRE ET SÉCURITÉ

Préserver REC-01 à REC-18 et les arbitrages acquis.

Aucune modification de l'archive réelle.
Aucune nouvelle lecture des données familiales.
Aucune modification du journal distant existant.
Aucune restauration distante.
Aucun changement Rules, IAM ou API.
Aucune augmentation des instances, de la concurrence ou des ressources sans arbitrage.
Aucune intervention production.
Aucun commit, push ou déploiement.

Les corrections locales ciblées sont attendues. Toute évolution d'architecture significative doit faire l'objet d'une proposition préalable.

LIVRABLE

Fournir un rapport synthétique comprenant :

- cause démontrée ou hypothèses restantes ;
- corrections REC-19 et REC-20 ;
- mécanismes existants réutilisés ;
- résultats des scénarios ciblés ;
- preuve d'accès local à la comparaison après interruption ;
- limites de qualification ;
- procédure minimale de livraison et de récupération du journal réel existant.

Actualiser le contrat et l'état persistant.

Ne pas clôturer R76. Attendre l'autorisation de livraison.

## Contexte de reprise et gouvernance

- Rapport d’incident à réutiliser sans altération : `MISSION-R76-ARB-27-INCIDENT-DIAGNOSTIC.md`.
- État précédent : `MISSION-R76-ARB-27-STATE.json`; code de base livré `d0e8de83bcf56a74731bb2f6c800717b85e01f7a`, jeton `104-selective-recette-20261218-1`.
- Worktree isolé courant `fix/r76-rec-delivery`; HEAD = `origin/recette` au début du lot. Préserver la copie `Documents/family-tree` et ses modifications étrangères.
- Contrat des prévols : analyse longue max serveur/client 540 s; `functions/src/index.js` journalise références et étapes; service à une instance / concurrence 1. La correspondance du POST 429 à une action callable précise et la cause exacte des en-têtes CORS absents restent non démontrées.
- Travail autorisé uniquement local/synthétique. Ne pas lire à nouveau Cloud Logging ni Firestore réel pour cette reprise. Aucun commit, push, déploiement, restauration ou écriture distante.
- Fichiers contrat/état/rapport locaux au worktree; conserver REC-01…REC-18.

## Avenant de reprise — réserve SEC-11 et qualification finale

Objectif utilisateur de la reprise :

- Lever la réserve des cinq assertions de `functions/test/restore-guard.test.mjs`. Pour chacune, consigner le scénario, le refus voulu et reçu, les codes et libellés attendus/reçus, la cause exacte et l’origine temporelle démontrable. Si les textes sont obsolètes, actualiser les assertions sans réduire leur précision; ne corriger le garde que si une mauvaise décision est démontrée.
- Vérifier à partir des preuves locales déjà acquises l’absence de nouveau préflight/analyse, de transfert et de duplication du journal en REC-20; documenter aussi le correctif et le périmètre du marqueur résiduel V6.
- Réutiliser les résultats existants; exécuter uniquement les 36 tests Functions ciblés et les contrôles directement concernés. Si seules les assertions changent, ne pas reconstruire l’application.
- Aucun audit général, investigation CORS historique, accès distant, changement Rules/IAM/API ou ressources, restauration distante, commit, push, déploiement ou intervention Production.
- Actualiser le rapport, l’acceptation et l’état; présenter les résultats et attendre une autorisation explicite de livraison.

## Avenant R76-ARB-28 — autorisation explicite de livraison Recette

L’utilisateur valide intégralement R76-ARB-28 et autorise explicitement le commit, le push et le déploiement de Hosting ainsi que de la callable `restoreHistoricalArchive` en Recette. Candidat applicatif : `105-restore-recovery-20261218-1`. Dépôt/référence de travail demandé : `C:/Users/François/Documents/family-tree`, branche distante `origin/recette`; projet Firebase exclusivement ciblé : `la-nostra-storia-recette`.

Périmètre livré : REC-19, REC-20, reset du marqueur UI résiduel V6, actualisation des cinq assertions précises SEC-11, et les éléments de contrat/état/acceptation/rapport. Qualifications déjà acquises à réutiliser : unit 751/751; Functions ciblés 36/36; assets/cache 10/10; 284/284 ressources HTTP locales; Recovery-only et parcours V6 puis Streaming qualifiés sur émulateurs. Aucun nouvel audit, campagne complète ni investigation historique CORS/429.

Actions autorisées uniquement sur ce candidat : vérifier l’isolation Git, commit ciblé, push fast-forward sur `origin/recette`, déploiement `functions:restoreHistoricalArchive` et `hosting` avec `--project la-nostra-storia-recette`, puis vérification Function active, Hosting HTTP 200 et jeton servi. Réutiliser le build 105 uniquement si ses empreintes sont concordantes; reconstruire seulement si nécessaire. Préserver la copie `Documents/family-tree` et ses modifications étrangères. Interdits persistants : aucune modification Rules/IAM/API/ressources, restauration ou écriture métier distante, suppression/manipulation du journal/transfert, Production ou `main`, force push ou secret.

### Procédure utilisateur de récupération du journal réel

Après livraison seulement, conserver la même session authentifiée et le même onglet. Recharger la page (de préférence rechargement forcé) pour recevoir le jeton 105; ne pas ouvrir un nouvel onglet et ne pas effacer les données du site, car le navigateur conserve les identifiants de récupération en `sessionStorage`. Dans Données > Importer, sélectionner le même fichier V6 local qu’au préflight, choisir le mode sélectif, puis déclencher l’action principale d’analyse/récupération. Le client recalcule l’empreinte, interroge le transfert sauvegardé par `inspect-upload`, puis reprend le journal/plan existant; l’UUID d’incident `6a507139-ea6b-4648-b1fd-56be45ae39c2` n’est pas à saisir dans un champ.

Vérifier que l’application reconnaît un transfert préparé, que le fichier est accepté comme correspondant à l’empreinte enregistrée et que le plan affiché contient les éléments attendus. La liaison repose sur l’identifiant de transfert sauvegardé, l’empreinte du même fichier et le journal trouvé par `inspect-upload`; l’interface n’affiche pas nécessairement l’UUID d’incident. Si le transfert/journal est indisponible, la référence ou l’empreinte ne concorde, ou l’interface propose un nouveau transfert au lieu de récupération, s’arrêter et demander une investigation autorisée : ne pas relancer une analyse, retransférer ou restaurer. Ne pas cocher/confirmer la restauration; la validation humaine demandée s’arrête à l’écran de comparaison.
