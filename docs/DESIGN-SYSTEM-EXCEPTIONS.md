# Design System v2.7 — registre des exceptions et écarts

Référentiel associé : [`../DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md). Ce registre n’autorise pas une refonte et ne vaut pas preuve de conformité. Les références décrivent la V64 observée statiquement (`bf7afa44576d7638bed5dc5b02077f0ed6b206d0`, 5 décembre 2026); confirmer les sélecteurs et le vrai parcours avant chaque intervention.

## Taxonomie et gouvernance

- **Exception autorisée** : famille explicitement reconnue par DS-09; préserver son comportement métier. Toute nouvelle dérogation locale reste à justifier.
- **Écart statique à qualifier** : fait de code différent d’une décision de conception; ne pas le généraliser en anomalie sans examen de portée et du rendu.
- **Conformité non démontrée** : l’inspection statique ne suffit pas; identifier l’essai nécessaire.
- **Anomalie à traiter** : ne classer ainsi qu’après confirmation de la violation, de son périmètre et de son parcours. Aucune anomalie applicative nouvelle n’est déclarée confirmée par ce registre documentaire.

Pour une exception ajoutée, consigner au minimum l’identifiant, décision/règle, interface, justification, périmètre et support, date, sources techniques, statut et validation requise. N1 applique une règle établie; N2 justifie une adaptation locale dans le périmètre autorisé; N3 requiert accord préalable. Aucune catégorie n’exempte données, sécurité, droits ou accessibilité.

## Exceptions d’interface effectivement repérées

| ID | Règle / interface | Justification et périmètre | Références techniques V64 | Statut |
|---|---|---|---|---|
| EX-01 | Arbre généalogique et canvas | Palette des lignées, toile, nœuds, déplacement et contrôles du canvas propres à la visualisation; ne pas forcer les cartes et contrôles de formulaire communs dans cette zone. | `index.html` bloc historique `.tree-shell`, `.tree-svg`, `.person`, `.tree-controls`; `css/design-system.css` règles `.tree-shell.tree-fullscreen-active`; `docs/TECHNICAL_MAP.md` §B.3. | Exception de famille autorisée; variantes historiques présentes. Contraste, gestes, cibles et rendu ne sont pas validés par cet inventaire statique. |
| EX-02 | Visionneuses PDF et image | Surface de lecture, zoom/pan, plein écran et navigation de document sont spécialisées; conserver les commandes et leur adaptation dédiée. | `index.html` `.viewer-dialog`, `.viewer-body`; `css/design-system.css` règles `.viewer-dialog`; `js/document-image-viewer.js`, `js/document-pdf-viewer.js`; `docs/TECHNICAL_MAP.md` §B.7. | Exception de famille autorisée; aucun essai navigateur/physique effectué dans la comparaison DS. |
| EX-03 | Atelier de transcription | Comparaison document/texte, panneaux redimensionnables, progression, sauvegarde/conflit et outils de transcription forment une interface de travail spécifique. | `index.html` `transcriptionWorkshopView`; `css/design-system.css` `.transcription-workshop-*`; `js/transcription-workshop.js`, `js/app.js`; `docs/TECHNICAL_MAP.md` §B.8. | Exception de famille autorisée; conserver statuts spécifiques et vérifier clavier, responsive et erreurs lors d’un changement. |
| EX-04 | Impression et export | La fiche imprimable et les documents exportés ont des contraintes de pagination, mesure et fidélité qui priment sur la géométrie des composants écran. | `css/print-sheet.css` (`.print-sheet`, règles `@media print`); `js/person-print-sheet.js`; `js/tree-export.js`, `js/tree-export-cards.js`; `docs/TECHNICAL_MAP.md` §B.1, §B.3. | Exception de famille autorisée; préserver l’ordre de cascade `design-system.css` puis `print-sheet.css`. Rendu papier/PDF à vérifier si touché. |
| EX-05 | Tableaux complexes de justificatifs | Colonnes et contenus documentaires ont un comportement spécialisé; l’enveloppe peut défiler et le tableau se reconfigurer sur mobile, contrairement à une tuile standard. | `css/design-system.css` `.attestation-table-wrap`, `.attestation-table` et règles mobiles; `js/app.js` collecte documentaire; `docs/TECHNICAL_MAP.md` §B.5. | Exception de famille autorisée; le scroll horizontal propre à cette enveloppe n’est pas à généraliser. Lisibilité et clavier non revalidés ici. |
| EX-06 | Galeries de documents d’une personne | Présentation en grille de documents/miniatures avec colonnes fluides et densité spécifique. | `css/design-system.css` `.person-doc-gallery`; panneau Documents de la personne dans `index.html`/`js/app.js`; `docs/TECHNICAL_MAP.md` §B.1. | Exception de famille autorisée; gabarit présent, états de contenu et rendu non observés dans cette mission. |

Ces statuts autorisent à préserver les familles, pas à supposer que chaque détail actuel est optimal ou accessible. Une nouvelle interface ne rejoint pas automatiquement ces exceptions par ressemblance.

## Écarts et validations qui ne valent pas encore anomalies confirmées

| ID | Décision associée | Fait statique / portée | Qualification et validation requise | Statut |
|---|---|---|---|---|
| EC-01 | DS-01 surfaces; DS-04 champs; DS-05 tuiles | Les tokens distinguent page, groupe, travail, raised blanc et soft (`css/design-system.css:8–18`), mais `.field` commun utilise `--color-surface` blanc cassé (`:277–289`), tandis que D demande blanc pur. | Écart de token démontré; l’effet réel dépend des surcharges et états. Cartographier les composants touchés et observer le rendu avant toute correction. | Écart statique à qualifier; aucune correction autorisée ici. |
| EC-02 | DS-02 destructif/désactivé | `.btn.danger` est rouge transparent (`css/design-system.css:225–235`); état désactivé commun utilise `opacity: .48` (`:252–258`), pas la couleur de désactivation DS. Des variantes locales existent. | Correspondance partielle; l’acceptabilité dépend de la conséquence, du contexte et du contraste calculé. Vérifier chaque commande/confirmation avant classement. | Écart statique à qualifier; pas d’anomalie globale déclarée. |
| EC-03 | DS-02 pied responsive | Règles `.modal-actions` à 760 px organisent certains boutons en grille; exception de dialogue transcription et DOM/style locaux présents. | La disposition à deux/trois CTA dépend du markup réel, breakpoint et viewport. Mesurer chaque parcours aux largeurs pertinentes et valider actifs/désactivés. | Conformité globale non démontrée. |
| EC-04 | DS-03 actions icon-only | Sprite contient des symboles courants, mais l’inventaire consulté n’identifie pas un symbole dédié copier, moins, points, chevron haut ou rotation. `icon()` a une liste blanche distincte du sprite (`js/ui-components.js:1–13`). | Ne pas conclure à l’absence d’une construction dynamique ni ajouter de symbole sans inspection des consommateurs; vérifier chaque nom accessible. | Composant/symbole dédié non identifié dans l’inventaire; à confirmer à l’usage. |
| EC-05 | DS-07 largeur et débordement | Breakpoints principaux 760/980 px et seuils spécifiques dans les deux feuilles; le bloc historique de `index.html` applique `body { overflow-x:hidden }` sous 760 px. | Les familles DS 390/759 ne sont pas identiques aux media queries. Rechercher la cause de tout overflow et contrôler les largeurs/orientations; ne pas masquer le symptôme. | Conformité responsive non démontrée; pas de débordement réel confirmé par code seul. |
| EC-06 | DS-08 contraste et focus | Règles de focus, forced-colors et reduced-motion existent; l’état générique utilise l’opacité. | Mesurer contrastes calculés (y compris bordures/champs) et vérifier clavier, focus modales, libellés, lecteur d’écran et cibles locales. | Conformité WCAG non démontrée; aucune violation mesurée dans cet audit. |
| EC-07 | DS-06 édition directe et parcours contextuel | Les parcours de collecte contextuel et complet partagent des composants mais ont leurs étapes et fins propres; tests ciblés V64 couvrent des sous-parcours. | Vérifier le véritable crayon en édition préremplie et le parcours depuis Recherches, en distinguant Commentaire contextuel du Récapitulatif autonome. | Réserve utilisateur V64 encore ouverte; aucune équivalence REC inventée. |

## Corrections et réserves maintenues ouvertes

Ces éléments sont suivis, non implémentés par la consolidation DS:

| ID | Demande conservée | État |
|---|---|---|
| UX-R18 | Retirer la croix redondante des personnes hors arbre sélectionnées; clic sur la tuile pour désélectionner. | Correction technique qualifiée en simulation navigateur synthétique (clic, clavier, sélection multiple); validation humaine V65 en attente. |
| UX-R19 | CTA Justifier/Relever inactifs en blanc pur. | Correction technique qualifiée; styles calculés `#FFFFFF` / bordure `#D6CCBB`, sélection `#E8EFE9` / `#284B3F`; test navigateur versionné actualisé et réussi. Validation humaine V65 en attente. |
| UX-R20 | Crayon blanc uniforme pour modifier les éléments préparés. | Correction technique qualifiée en simulation navigateur synthétique: SVG partagé, nom accessible « Modifier », dimensions identiques; préremplissage des deux types vérifié, édition relevée préserve l’autre élément préparé. Validation humaine V65 en attente. |
| UX-R21 | Croix locale dans Relever; conserver documents et éléments préparés, revenir aux deux choix, restaurer Continuer lorsque pertinent. | Correction technique qualifiée en simulation navigateur synthétique: abandon local, conservation du brouillon préparé/documents et protection de la version précédente vérifiés. Validation humaine V65 en attente. |
| V64-R07 | Confirmer la hauteur utile avec un grand nombre de documents. | Réserve de validation humaine. |
| V64-R13 | Confirmer la présentation d’« Autre information » dans le menu natif. | Réserve de validation humaine; limiter du picker natif signalée. |
| V64-R14 | Confirmer la disparition du bloc des éléments préparés lorsqu’il est vide. | Réserve de validation humaine. |
| V64-R16 | Apprécier les espacements finaux du formulaire contextuel. | Réserve de validation humaine. |
| V64-EDITION | Via le véritable crayon, confirmer la modification directe et préremplie d’un justificatif existant. | Réserve utilisateur ouverte. |
| V64-CONTEXTUEL | Qualifier la collecte depuis Recherches dans la fiche Personne, dont l’étape Commentaire vs Récapitulatif. | Réserve utilisateur ouverte. |

La fiche d’acceptation `maintenance-recette/MISSION-001D-UX-V64-ACCEPTANCE.md` fournit les résultats de tests ciblés et liste les réserves humaines. Un test ciblé réussi ne ferme pas une réserve de validation humaine. Aucun identifiant REC-01 à REC-64 n’est associé ici.

### Qualification technique V65 (5 décembre 2026)

Les quatre corrections UX-R18 à UX-R21 ont été vérifiées individuellement sur le parcours de collecte avec des données synthétiques dans Chromium headless; les captures ciblées sont conservées hors dépôt sous `C:\Users\François\AppData\Local\Temp\opencode\MISSION-001D-UX-V65` et ont été examinées. R18: clic et clavier désélectionnent uniquement la mention hors arbre. R19: styles calculés des deux choix inactifs conformes aux tokens DS, chaque choix sélectionné prend la paire de couleurs de sélection. R20: les deux crayons partagent SVG, nom et dimensions; les formulaires restituent leur valeur propre et la modification relevée conserve les autres éléments préparés. R21: fermeture locale retourne aux choix, préserve documents et éléments existants, rétablit Continuer et protège l’édition abandonnée. Simulations responsives 320/375/390/768/1440 px: pas de débordement horizontal constaté, tuiles/commandes ciblées ≥44 px.

Le test `tests/document-collection-ui.test.mjs` est suivi par Git (et non non-suivi comme indiqué initialement); c’est la couverture navigateur versionnée de ces deux CTA, sans équivalent versionné identifié ailleurs. Son SHA-256 initial avant l’actualisation ciblée était `CA445FA30E854661A1231DF38FA283AAE5DCB6BD0649391F86C65DF153D15DBF`; la copie originale est conservée localement hors dépôt. Les quatre seules assertions d’état inactif qui attendaient `--color-surface` ont été ajustées à la couleur calculée `rgb(255, 255, 255)`; les assertions de bordure, contraste, focus, états sélectionnés, dimensions, libellés et parcours restent en place. Fichier entièrement relancé: 11 tests réussis, 0 échec. La couverture durable dépend de la livraison conjointe de cette mise à jour versionnée.

**Portée:** qualification technique/simulation uniquement, aucune validation humaine ni essai sur appareil physique. Les réserves V64-R07, R13, R14, R16, édition directe et parcours contextuel restent ouvertes; aucun lien REC n’est attribué.

## Portée de la revue

Sources croisées : `DESIGN_SYSTEM.md`, `AGENTS.md`, `css/design-system.css`, `css/print-sheet.css`, `index.html`, `js/ui-components.js`, `js/app.js`, `js/document-collection-form.js`, `docs/TECHNICAL_MAP.md`, contrat et acceptation UX V64. La revue est documentaire/statique : pas d’exécution générale, build, navigateur, mesure de contraste ni essai sur appareil. Les références d’audit détaillées se trouvent dans `maintenance-recette/AUDIT-UX-01-CONTRACT.md` et l’artefact local `AUDIT-UX-01-V64`.
