# R76-REC — Analyse préalable de capacité V6

État initial observé sur le candidat local issu de `d1c68b3` ; aucune archive familiale,
aucun accès distant ni changement de limites n'ont été nécessaires à cette analyse.

## Chaîne actuelle et frontières

| Étape | Fait vérifié dans les sources | Conséquence |
|---|---|---|
| Détection navigateur | `js/app.js:20850-20856` refuse un ZIP au-delà de 100 Mio avant lecture du manifeste ; `js/app.js:21500-21502` applique une seconde limite et lit tout le fichier en mémoire pour son SHA-256. | Les deux gardes doivent rester cohérentes avec la capacité effectivement livrée ; la mémoire et le temps navigateur doivent être mesurés. |
| Création/transfert | `js/app.js:21570-21620` crée une opération serveur puis transfère le fichier par `uploadBytesResumable` ; l'identité et l'opération sont inscrites dans les métadonnées. | Qualifier le vrai transport local Storage, pas seulement la lecture d'un fichier. |
| Rules Storage | `storage.rules:16-23` autorise création/mise à jour de ZIP jusqu'à 104 857 600 octets pour administrateur approuvé, chemin nominatif et UUID ; lecture et suppression client refusées. | Une Rules candidate est nécessaire pour 250 Mio physiques. Conserver toutes les autres restrictions, tester les bornes et ne pas publier. |
| Serveur, les deux modes | `functions/src/index.js:531-550,553-575,626-646` annonce et contrôle `RESTORE_MAX_ARCHIVE_BYTES` pour le transfert et les deux prévalidations ; `functions/src/restore-core.js:22,289-295` fixe actuellement 100 Mio. | Changer seulement l'interface ne permet pas la restauration ; le seuil serveur doit correspondre aux Rules candidates. |
| Lecture et intégrité serveur | `functions/src/restore-core.js:283-341,344-435` lit Storage par pages de 1 Mio, cache quatre pages, puis vérifie CRC et SHA des ressources. `functions/src/index.js:175-200,575-582` vérifie également l'empreinte complète et la génération de l'objet. | Conserver ces contrôles ; mesurer temps et mémoire aux volumes cibles. Le cache ne prouve pas une mémoire globale bornée pour toute l'opération. |
| Autres limites | `functions/src/restore-core.js:23-25,355-366` conserve notamment 512 Mio décompressés, 10 000 entrées ZIP, 20 000 enregistrements et les limites par fichier/manifeste. | Un ZIP physique de 250 Mio peut rester refusé pour une limite logique ou structurelle indépendante ; ne pas promettre l'admission de toute archive de cette taille. |
| Base64 historique | `functions/src/index.js:116-131` dérive sa limite base64 du plafond commun ; `functions/src/restore-core.js:235-245` copie et parse l'archive en mémoire. | Un simple relèvement commun augmenterait aussi cette surface en mémoire ; examiner une limite distincte sans casser la compatibilité historique. |
| Streaming local | `functions/src/restore-local-upload.js:433-434` applique une limite propre aux transferts locaux V6 ; `functions/src/streaming-restore-adapter.js:18` fixe séparément 512 Mio physiques pour Streaming. | Ne pas assimiler ces voies à Storage ni modifier implicitement les capacités Streaming. |

## Preuves réutilisables et limites

`MISSION-R76-C1-RECEPTION-ADDENDUM.md:38-40` du worktree principal consigne un
ZIP synthétique de **278 972 394 octets**, sélectif par voie fichier locale,
406/406 créations vérifiées, 202,8 s et RSS échantillonné 1 290 620 928 octets.
Ce n'est **ni** une preuve de transport Storage **ni** une preuve du mode
complet. La référence V97 rapportait séparément un test de frontière 100 Mio
et un parcours Storage synthétique ; aucune preuve existante citée ici ne
qualifie Storage à 250 Mio pour les deux modes.

Le test existant `functions/test/restore-storage-boundary.e2e.mjs` exerce
Storage/Auth/Functions en émulateurs et compare SHA/intégrité au plafond actuel.
Son corpus comporte cinq fichiers de 18 Mio plus un fichier de calage : le
nombre de fichiers devra être adapté pour atteindre 250 Mio sans violer la
limite documentaire. Tester exactement 262 144 000 octets et un octet de plus,
ainsi que sélectif et complet et leurs refus de divergence. Isoler les émulateurs
fictifs et générer exclusivement des données synthétiques ; mesurer mémoire et
durée sans confondre l'échantillonnage RSS avec un maximum garanti.

## R76-EXT-01 — conception ultérieure, non implémentée

Cible : au moins **10 Gio logiques**, avec traitement progressif borné,
journalisation et reprise après interruption, vérification d'intégrité et
réévaluation de la destination avant toute écriture. Étudier séparément la
capture/export, les formats V6 et Streaming v2, le transfert reprenable, les
limites ZIP et fichiers, les quotas, les coûts et le temps d'exécution. Préserver
la consultation V4/V5 et les protections existantes. Cette cible n'est pas une
capacité actuelle et exige une conception, des arbitrages et une qualification
propres avant implémentation.

## Candidat local ultérieur

Le plafond Storage candidat et les deux gardes navigateur sont maintenant fixés
à 262 144 000 octets, ainsi que la Rules Storage locale. Le plafond de la voie
historique base64 reste à 104 857 600 octets. Les autres contrôles et les
limites de décompression demeurent inchangés. Tests unitaires du cœur et des
constantes : 22/22 sous Node 22.24.0. Un banc de frontière Storage a été adapté
à 250 Mio puis lancé sur émulateurs locaux ; il a été interrompu par le délai
de 120 secondes pendant la prévalidation (SIGTERM, aucun résultat final).
De nombreux avertissements `MaxListenersExceededWarning` ont été émis ; leur
cause et leur incidence restent à établir. Journal conservé dans le harnais :
`sh_28496e0b20016IypHL9UBhVJPq.out`. Ces
contrôles ne prouvent pas encore la capacité de restauration de bout en bout.
La Rules candidate n'est pas publiée.

Diagnostic du délai : le journal montre un premier appel terminé, puis un second
appel commencé sans fin enregistrée avant SIGTERM. Le banc n'appelle ce second
préflight qu'après le transfert (`functions/test/restore-storage-boundary.e2e.mjs`).
La voie fichier locale historique avait demandé 202,8 secondes pour une
qualification différente : ce chiffre justifie un délai de banc plus long, sans
prouver la cause exacte de la lenteur Storage. L'addendum C1 signale déjà des
avertissements similaires de `PassThrough` associés à `@google-cloud/storage`,
mais leur cause précise et leur incidence restent non confirmées. Rejeu du même
banc et de ses assertions lancé avec délai de 1 200 secondes : **1/1 réussi**
en 95,5 s, prévalidation complète en 55,96 s. Le ZIP synthétique de
262 144 000 octets a été transféré puis prévalidé, SHA et intégrité vérifiés ;
262 144 001 octets ont été refusés par les Rules Storage de l'émulateur.
Journal `sh_284995d2f001aRq7fwtFpU11pK.out`. La mémoire n'a pas été mesurée
et aucune exécution de restauration n'a été effectuée. Les avertissements
`MaxListenersExceededWarning` ont persisté ; leur incidence reste non établie.

Un banc d'exécution complémentaire paramétré `full`/`selective` a été ajouté à
`functions/test/restore-storage-boundary.e2e.mjs` : archive synthétique de
250 Mio, transfert et préflight Storage, exécution confirmée, comparaison SHA-256
et longueur de chaque fichier reconstruit, vérification du gel, durée et RSS
échantillonné du **client de test uniquement**. Le serveur est un processus
distinct dont la mémoire n'est pas mesurée par ce compteur. Le mode complet est
lancé sur des émulateurs fictifs : **1/1 réussi**, 14 fichiers vérifiés,
274 991 ms au total, RSS client échantillonné 1 635 807 232 octets ; la mémoire
serveur n'a pas été mesurée. L'exécution callable a duré 178 346 ms. Journal
`sh_2849cb0de001cVheCbuZLgRtR1.out` ; avertissements répétés inchangés.
Le mode sélectif sur un jeu d'émulateurs neuf a également réussi **1/1** :
14 fichiers vérifiés, 545 190 ms au total, RSS client échantillonné
1 927 245 824 octets ; appel d'exécution 220 859 ms. Journal
`sh_284a1856d001Bny48QBkMEh5qt.out`. La durée totale du banc inclut plusieurs
appels et traitements client et n'est pas la durée d'une seule Function.
Ces scénarios utilisent une destination vide ; ils ne démontrent pas les
divergences à ce volume. La mémoire serveur demeure non mesurée et les
avertissements demeurent à analyser.

## Mémoire du runtime Functions pendant l'exécution complète 250 Mio

Banc rejoué en mode complet (`sh_28528b686001eRxB4yQ3M4YUNs.out`, 1/1, 14
fichiers vérifiés, 325 250 ms au total, callable 200 078 ms) avec un
échantillonneur RSS **externe** (Win32_Process, toutes les 2 s, filtré sur les
processus Node du worktree à l'exclusion du processus de test). Résultats
(`sh_28528a510001b13ap9rWIChJsq.out`, 138 lignes) :

| PID | Échantillons | RSS maximal |
|---|---|---|
| 22852 | 136 | 437 Mo |
| 26148 | 2 | 93 Mo |

Le PID 22852 est identifié comme le runtime Functions par les avertissements
`(node:22852) MaxListenersExceededWarning` émis dans le journal du banc. Le
pic observé de 437 Mo reste très en dessous des 4 096 Mio configurés sur la
Function recette. Limites : le RSS est échantillonné toutes les 2 s par le
système, pas un maximum garanti ; la configuration machine influence la mesure ;
le PID 26148 n'est pas attribué formellement à un composant.
