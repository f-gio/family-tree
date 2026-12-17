# MISSION R76-REC — Corrections groupées de réception V97

## Contrat utilisateur intégral

OBJECTIF
Corriger les anomalies de validation humaine et rendre la restauration V6 compatible avec les volumes réels, sans recommencer R76.

CONTEXTE
Dépôt C:/Users/François/Documents/family-tree.
V97 livrée en recette : d1c68b3e20ac87cf97a493d9e4678279b0de24bb.
Reprendre le worktree isolé livré. Préserver le worktree principal V96 et ses modifications.
Lire AGENTS.md, référentiels 04/07/08/16, rapport R76-ACTIVATION-V6-RECETTE et contrats/états/acceptations R76 disponibles dans maintenance-recette/.
Capitaliser sur C1/C2/C3/D et ARB-01 à 19 disponibles. Créer contrat, état et acceptation persistants R76-REC.

CORRECTIONS VALIDÉES

REC-01 — Empêcher l'ouverture automatique de la modale restauration au démarrage, à la connexion et après actualisation. Identifier la cause réelle.

REC-02 — Modales centrées, intégralement visibles, conformes DS04. En-tête/pied fixes, corps défilant.

REC-03 — Formats affichés selon capacités réelles. V6 uniquement en recette. Préserver Streaming v2 local.

REC-04 — Supprimer les textes obsolètes sur la restauration distante désactivée et l'environnement local.

REC-05/06 — Masquer la réouverture en fonctionnement normal. Identifier automatiquement l'opération réelle. Présenter « Réactiver les modifications » lorsque l'état serveur le permet. Confirmation explicite, motif facultatif en détail. Préserver vérification indépendante, refus, anomalies et revalidation transactionnelle. Interruption avec écritures : reprendre et vérifier avant réouverture.

REC-07 — Supprimer jargon, descriptions redondantes et informations techniques inutiles. Présenter les précautions au moment de décider.

REC-08 — Modale Données type L, max 960 px DS06. Quatre compteurs : Personnes, Documents, Tâches, Transcriptions et traductions officielles distinctes, sans double compte des révisions. Deux blocs horizontaux : Créer une sauvegarde/Sauvegarder et Restaurer une sauvegarde/Choisir une archive. Empiler sur mobile. Conserver la note sur mots de passe et droits exclus. Vérifier la couverture effective des traductions, révisions et exclusions des brouillons.

REC-09 — Archive familiale de 106 Mo refusée au plafond 100 Mio. Objectif V6 : 250 Mio physiques minimum en recette, sélectif et complet. Réutiliser la qualification locale de 278972394 octets sans l'assimiler au transport Storage. Adapter uniquement les limites et traitements indispensables. Qualifier transport, intégrité, mémoire, durée et limites avec données synthétiques. Préparer les Rules Storage nécessaires sans publication. Avertir si une sauvegarde dépasse la capacité disponible, sans bloquer son export.

REC-10 — Supprimer le doublon « Choisir une autre archive ». Afficher taille réelle et limite autorisée. Distinguer dépassement, format incompatible et corruption.

ROADMAP
R76-EXT-01 : cible de conception d'au moins 10 Gio logiques, traitement progressif borné et reprise. Documenter sans implémenter. Préserver V4/V5 et Streaming v2.

CONTRAINTES
DS04 intégral, composants communs, sélectif non destructif, divergences conservées, complet sur destination vide ou strictement identique. Préserver protections, données, historiques et droits. Aucun affaiblissement des assertions.

QUALIFICATION
Node22. Tests ciblés sur corrections et capacité. Vérifier véritable démarrage navigateur, ouverture/fermeture, parcours, responsive 320/375/390, tablette/desktop, portrait/paysage, clavier et cibles 44 px. Réutiliser preuves valides. Aucune campagne générale répétitive.

LIVRAISON
Candidat local qualifié, build, captures, différentiel, résultats, réserves et procédure de livraison groupée. Signaler les seuls blocages réels. Préserver .env nominatif sans l'afficher.

INTERDICTIONS
Aucun accès aux archives familiales, transfert distant, restauration distante, changement IAM, publication Rules, commit/push ou déploiement sans autorisation spécifique. Aucun main, production, LOT02, reset destructif ou force push.
