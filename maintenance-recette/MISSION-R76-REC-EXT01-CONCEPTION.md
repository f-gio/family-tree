# R76-EXT-01 — Conception de capacité étendue (document, non implémenté)

Cible : restaurer des archives V6 d'au moins **10 Gio logiques** (contenu
décompressé), physique pouvant être supérieure, avec traitement progressif
borné et reprise après interruption. Ce document est une **cible de
conception** : rien n'est implémenté, aucun plafond actuel n'est modifié.
V4/V5 (consultation) et Streaming v2 (local) sont préservés.

## État atteint par ce lot (point de départ)

| Mécanisme | Capabilité qualifiée (émulateurs, Node 22) |
|---|---|
| Transport Storage | ZIP physique ≤ 250 Mio (frontière +1 refusée par Rules candidate) |
| Lecture serveur | ZIP par plages 1 Mio, cache 4 pages, CRC + SHA par ressource (`restore-core.js:289-341`) |
| Limites logiques | Décompressé ≤ 512 Mio, manifeste ≤ 64 Mio, 10 000 entrées ZIP, 20 000 enregistrements, ressource documentaire ≤ MAX_FILE_BYTES |
| Exécution | Lots 100/10 (chunks), bail + verrou, journal, reprise vérifiée (391 écritures, 250 Mio) |
| Mémoire serveur | Pic RSS 437,7 Mo à 250 Mio (échantillonnage 2 s) |

L'écart vers 10 Gio logiques est donc **structurel**, pas seulement numérique :
les limites décompressées (512 Mio), le manifeste monolithique, le comptage des
enregistrements et le modèle de bail ont été dimensionnés pour 250 Mio.

## Conception cible

### 1. Traitement progressif borné

- **Lecture ZIP par plages généralisée** : conserver le lecteur par plages de
  Storage et l'étendre à toute taille ; les plages restent bornées (1 Mio,
  cache court) → la mémoire serveur ne doit pas croître avec la taille.
- **Découpage du manifeste** : le manifeste V6 monolithique (64 Mio max) ne
  peut pas décrire 10 Gio de manière fiable dans un seul JSON lisible d'un
  bloc. Cible : manifeste **index + sections** (ex. `manifest/index.json`
  listant des sections `manifest/collections/<n>.json` et
  `manifest/assets/<lot>.json`), chaque section bornée (ex. 8 Mio), vérifiée
  par SHA-256 dans l'index. Compatibilité : les archives v6 monolithiques
  restent acceptées (lecture des deux formes).
- **Inventaire paresseux** : l'inventaire complet n'est plus requis avant
  exécution ; la validation devient **progressive** (intégrité d'une section
  vérifiée avant son traitement), avec agrégation finale des empreintes pour
  le verdict global et le journal.
- **Limites redéfinies** : décompressé total remplacé par des bornes par
  section + total suivi en compteur (jamais chargé) ; `RESTORE_MAX_RECORDS`
  devient une borne par section plus un plafond global configurable ; le
  compteur d'écritures reste dans l'opération (pas de stat en mémoire).
- **Écritures** : conserver les lots (100/10) et le bail ; le **point de
  reprise** doit passer de « lot suivant dans le plan » à « position
  (section, collection, index) » pour reprendre sans relire les sections
  déjà vérifiées.

### 2. Reprise et interruption

- Journal d'exécution persistant par section (position + SHA de section
  traitée) ; à la reprise, revalider **uniquement** la section en cours, puis
  continuer — la relecture des sections terminées reste interdite (pas de
  double écriture).
- Le bail et le verrou de maintenance restent inchangés (déjà qualifiés à
  250 Mio) ; la durée du bail est à recalibrer pour des exécutions longues
  (heures) sans dépasser les timeouts Function — ce qui implique soit une
  Function à exécution multiple pilotée par le journal (pas de dépasser
  `timeoutSeconds`), soit Cloud Tasks.
- **Coût/durée** : extrapolation à partir des mesures (250 Mio ≈ 3-5,5 min
  banc, appel 3-4 min) : 10 Gio ≈ 40× le volume → 2-3 h d'appel si un seul
  appel, hors des 540 s actuels → **exécution segmentée obligatoire**
  (plusieurs invocations, chaque segment borné, reprise entre segments).

### 3. Sécurité et contraintes inchangées

- Aucune écriture destructive ; sélectif create-only avec préservation des
  divergences ; complet sur destination vide ou strictement identique ;
  refus si changement détecté pendant la capture.
- La vérification indépendante post-écriture reste globale mais progressive
  (vérifier par section, agréger) ; la réouverture humaine transactionnelle
  ne change pas.
- Streaming v2 (local) et consultation V4/V5 restent hors de ce chantier.

### 4. Points ouverts (arbitrages futurs)

1. **Format d'archive** : sections manifeste (cassé le format v6 unique ?
   version 7 ?) — compatibilité ascendante obligatoire.
2. **Transport** : au-delà de 5 Gio physiques, l'upload resumable navigateur
   (et le délai Rules) est à requalifier ; alternative : multi-objets ou
   multipart via Function.
3. **Coûts** : Storage (egress 0, mais opérations de plages nombreuses),
   Firestore (écritures), Function (durée segmentée) — estimation à produire
   avant tout GO.
4. **Destination** : le mode complet à 10 Gio exige une comparaison
   destination vide/identique progressive — arbitrer entre pré-scan et
   comparaison à la volée avec journal.
5. **UI** : progression par section, estimation de durée, précautions au
   moment de décider (REC-07) — maquette à valider.
6. **Quota** : `RESTORE_MAX_RECORDS` global vs par section, et effet sur le
   plan sélectif paginé.

### 5. Non-objectifs

- Aucune modification des plafonds actuels en production.
- Aucune suppression d'historiques ; aucun effacement.
- Pas de dépendance à un service non déjà autorisé (pas de nouveau service
  implicite).

## Critères de qualification futurs (proposition)

- Banc synthétique ≥ 10 Gio logiques sur émulateurs : mémoire serveur
  échantillonnée stable (pas de croissance linéaire), reprise après
  interruption en cours de section, intégrité globale vérifiée.
- Divergences et interruption qualifiées à ce volume (mêmes critères que
  R76-REC).
- Mesure de coûts réels (Storage ops, Firestore, Function) et plafond
  budgétaire humain écrit avant activation.
