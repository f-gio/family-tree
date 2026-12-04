# LOT 01 bis — registre des anomalies navigateur préexistantes

**État : ouvertes, non corrigées.** Ce registre conserve les 65 échecs du candidat V61 reproduits sur V60 (`3c1572560a25e02cf04d765988270e141bcb0cb3`). Il ne vaut pas correction, ni suppression/assouplissement de test.

La dérogation utilisateur du **4 décembre 2026** autorise exclusivement la livraison Hosting recette de la Mission 001D après qualification différentielle complète; elle ne modifie pas les règles générales de livraison.

## Résultat différentiel

| V61 candidate full browser | Résultat |
|---|---:|
| Tests | 431 |
| Réussis | 359 |
| Échoués | 65 |
| Ignorés | 7 |

Les 65 cas ci-dessous ont chacun été reproduits sur le worktree détaché V60, avec les mêmes noms et causes que dans le journal candidat. Aucun test de campagne complète n’a été relancé pour cette confirmation; seules les suites ciblées indiquées au rapport différentiel ont été exécutées. Résultat : 65 préexistants, 0 régression démontrée, 0 intermittent, 0 cas non classé. Ne jamais présenter la campagne complète comme verte.

## Taxonomie des causes observées

| Cause | Cas | Nombre | Nature / état |
|---|---|---:|---|
| `genealogyAssertionRevisions` absent du seed synthétique avant `renderResearchInformations(...).map(...)` | D01–D02, D12–D31, D32–D64, D65 | 56 | Fixtures synthétiques incomplètes pour la forme attendue par le rendu. Le chargement normal initialise les collections; ce défaut de fixture n’est pas traité comme corrigé. |
| Étape/entrée documentaire préalable absente dans les parcours de test | D04–D11 | 8 | Le CTA d’attestation/commentaire est encore masqué ou désactivé quand le test l’attend; les tests accèdent au résumé avant d’avoir sélectionné un document ou atteint l’étape utile. Précondition/ordre de test à réexaminer, sans contournement dans 001D. |
| Interception pointer-events par la barre compte | D03 | 1 | `accountAvatar`/`accountMenuBtn` recouvre la cible du menu d’arbre. Obstruction UI reproduite; origine exacte (superposition ou conditions de viewport/test) à diagnostiquer dans un lot distinct. |

Les 8 attentes hidden/disabled établissent un écart observé dans le parcours de test, mais ne permettent pas seules de conclure à un défaut produit indépendant des préconditions du test. Le cas D03 établit une interception dans le navigateur, sans identifier son correctif. Aucune anomalie n’est déclarée résolue.

Le précédent résumé ne totalisait que 43 : ses « 31 transcriptions » incluaient les 20 tests draft/validation, les 7 tests métier workshop/B1/B2 et les 4 wrappers responsives. Les **22 entrées manquantes** sont les sous-tests individuels Chromium/WebKit : 8 atelier, 6 B1, 6 B2 mobile et 2 rerendus PDF (D34–D41, D45–D50, D56–D61, D63–D64). Le total des transcriptions est donc 53; avec les 12 autres cas il atteint 65.

## Inventaire individuel

Chaque entrée ci-dessous échoue sur V60 et candidat avec la cause groupée indiquée. Les identifiants D01–D65 correspondent au rapport différentiel local `maintenance-recette/MISSION-001D-RESIDUAL-DIFFERENTIAL.md`.

### Preuve, Source et navigation — fixture incomplète

| ID | Test |
|---|---|
| D01 | `proof-detail-page.test.mjs` — la page Preuve restitue chaque origine et conserve les parcours métier |
| D02 | `source-detail-page.test.mjs` — la page Source conserve les parcours, les associations et l’ergonomie mobile |

### Dates et parcours familiaux — préconditions de test manquantes

| ID | Test |
|---|---|
| D04 | `bounded-dates.test.mjs` — union et parcours détaillé : même rangée de boutons ; attestations inchangées |
| D05 | `bounded-dates.test.mjs` — Safari WebKit mobile : modale familiale à la hauteur Personne et options défilables sans retour |
| D06 | `bounded-dates.test.mjs` — formulaires de création : sept précisions sur une ligne et CTA d’attestation sous la date |
| D07 | `family-links-lot3.test.mjs` — deux parents avec union renseignée s’enregistrent une fois, sans doublon |
| D08 | `family-links-lot3.test.mjs` — un parent seul s’ajoute sans aucune écriture d’union |
| D09 | `family-links-lot3.test.mjs` — création d’un partenaire enregistre union, fin et attestation préparée sur le foyer |
| D10 | `family-links-lot3.test.mjs` — ajout d’un partenaire à un foyer monoparental conserve les enfants et attestations déjà associés |
| D11 | `family-parent-addition-ui.test.mjs` — ajout d’un second parent depuis Modifier les parents ne rattache aucun autre enfant |

### Transcription — fixture `genealogyAssertionRevisions` absente

| ID | Test |
|---|---|
| D12 | `transcription-draft-remote.test.mjs` — brouillons synchronisés : migration de l’ordinateur, délai ~5 s et reprise sur le mobile |
| D13 | `transcription-draft-remote.test.mjs` — brouillons synchronisés : conflits à choix explicite, hors ligne et récupération |
| D14 | `transcription-draft-remote.test.mjs` — scénario 1-2 : suppression distante explicite, jamais de réapparition silencieuse |
| D15 | `transcription-draft-remote.test.mjs` — scénario 4 : retour en ligne après modification distante = conflit, jamais d’écrasement |
| D16 | `transcription-draft-remote.test.mjs` — scénario 5 : changement de compte pendant une écriture en attente = envoi abandonné |
| D17 | `transcription-draft-remote.test.mjs` — isolation locale : deux comptes sur le même navigateur, brouillon non synchronisé et retour du compte |
| D18 | `transcription-draft-remote.test.mjs` — PC → iPhone → PC sans modification concurrente : adoption automatique, aucun conflit |
| D19 | `transcription-draft-remote.test.mjs` — statut du pied : un contenu modifié n’est jamais présenté comme synchronisé |
| D20 | `transcription-draft-remote.test.mjs` — reprise d’un ancien brouillon sans UID : explicite, non destructive, jamais synchronisée en l’état |
| D21 | `transcription-draft-remote.test.mjs` — après validation : un brouillon distant hérité n’est jamais restauré ni faux-conflit |
| D22 | `transcription-draft-remote.test.mjs` — sortie de l’atelier : envoi immédiat en attente |
| D23 | `transcription-draft-remote.test.mjs` — fiche Document bascule sur Reprendre quand un brouillon distant existe |
| D24 | `transcription-validation.test.mjs` — badges et états : Brouillon, Validée · vN, Révision en cours · vN |
| D25 | `transcription-validation.test.mjs` — la carte Document propose Ajouter quand la page ne contient aucune transcription |
| D26 | `transcription-validation.test.mjs` — suppression d’un passage hérité : révision locale, officiel et abandon préservés |
| D27 | `transcription-validation.test.mjs` — versionnement : +0 sans changement réel, +1 par validation d’un ensemble |
| D28 | `transcription-validation.test.mjs` — validation : confirmation précise, échec réseau sans perte du brouillon, boutons distincts |
| D29 | `transcription-validation.test.mjs` — historique : versions listées avec auteur et date, consultation en lecture seule |
| D30 | `transcription-validation.test.mjs` — repli du volet Document : vue étendue, contenu et défilement conservés |
| D31 | `transcription-validation.test.mjs` — transcription consultée : header mobile harmonisé, atelier intact |
| D32 | `transcription-workshop.test.mjs` — régression atelier : le brouillon survit à la fermeture, réouverture et rechargement |
| D33 | `transcription-workshop.test.mjs` — atelier mobile : en-tête lisible sans débordement et ouverture en haut (suite parente) |
| D34 | Même test atelier mobile — Chromium 320×780 |
| D35 | Même test atelier mobile — Chromium 375×812 |
| D36 | Même test atelier mobile — Chromium 390×844 |
| D37 | Même test atelier mobile — Chromium 760×900 |
| D38 | Même test atelier mobile — WebKit 320×780 |
| D39 | Même test atelier mobile — WebKit 375×812 |
| D40 | Même test atelier mobile — WebKit 390×844 |
| D41 | Même test atelier mobile — WebKit 760×900 |
| D42 | `transcription-zone-b1.test.mjs` — B1 consultation : zone du passage actif, sans contrôle d’édition |
| D43 | `transcription-zone-b1.test.mjs` — B1 édition : tracé, confirmation, annulation, ajustement, suppression et alignement |
| D44 | `transcription-zone-b1.test.mjs` — B1 mobile : tracé tactile depuis Original, poignées et A3 (suite parente) |
| D45 | Même test B1 mobile — Chromium 320×780 |
| D46 | Même test B1 mobile — Chromium 390×844 |
| D47 | Même test B1 mobile — Chromium 760×900 |
| D48 | Même test B1 mobile — WebKit 320×780 |
| D49 | Même test B1 mobile — WebKit 390×844 |
| D50 | Même test B1 mobile — WebKit 760×900 |
| D51 | `transcription-zone-b2-pdf.test.mjs` — B2 initialisation : un PDF sans transcription ouvre directement l’atelier |
| D52 | `transcription-zone-b2-pdf.test.mjs` — B2 consultation : zones PDF alignées, navigation multipage |
| D53 | `transcription-zone-b2-pdf.test.mjs` — B2 édition : tracé, confirmation, ajustement, suppression et navigation |
| D54 | `transcription-zone-b2-pdf.test.mjs` — B2 secours : PDF illisible → fallback natif, sans délimitation |
| D55 | `transcription-zone-b2-pdf.test.mjs` — B2 mobile : tracé tactile et commandes accessibles (suite parente) |
| D56 | Même test B2 mobile — Chromium 320×780 |
| D57 | Même test B2 mobile — Chromium 390×844 |
| D58 | Même test B2 mobile — Chromium 760×900 |
| D59 | Même test B2 mobile — WebKit 320×780 |
| D60 | Même test B2 mobile — WebKit 390×844 |
| D61 | Même test B2 mobile — WebKit 760×900 |
| D62 | `transcription-zone-b2-pdf.test.mjs` — B2 PDF 320×780 pendant rerendu (suite parente) |
| D63 | Même test B2 PDF rerendu — WebKit |
| D64 | Même test B2 PDF rerendu — Chromium |

### Sélecteur d’arbre et restauration

| ID | Test | Cause |
|---|---|---|
| D03 | `tree-selector.test.mjs` — menus Arbre et Branche longs : défilement interne, placement mobile et création atteignable | Interception par `accountAvatar`/`accountMenuBtn`; origine exacte non résolue |
| D65 | `navigation-detail-restore.test.mjs` — fiche inexistante : retour à la vue d’origine sans fiche fantôme | Fixture synthétique sans `genealogyAssertionRevisions` |

## Impact, état et traitement

- F01–F10 : aucune incidence bloquante démontrée par ces échecs; les 16 preuves ciblées F10 restent distinctes de la campagne globale.
- Les 20 acquis humains V60 sont consignés individuellement dans le registre F10 de la mission; qualification candidate automatisée, sans revendiquer une nouvelle recette humaine.
- Ces anomalies restent non résolues et hors périmètre de la Mission 001D. Aucun test n’est ignoré ou affaibli.
- Référence des preuves, détails causes et commandes par groupes : `maintenance-recette/MISSION-001D-RESIDUAL-DIFFERENTIAL.md` (suivi local de mission).
- La campagne complète demeure **359 réussis, 65 échoués, 7 ignorés**. Ce registre n’en change pas le résultat.
