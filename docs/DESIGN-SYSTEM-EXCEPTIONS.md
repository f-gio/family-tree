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
| EX-07 | Espacement libellé/champ du formulaire contextuel de justificatif | `6 px` entre le libellé et le contrôle, limité à `#personAttestationDialog #journeyInfoPanel`; valeur explicitement demandée par R56. | `css/design-system.css` règles V72 des wrappers de champs et panneaux de date; `js/app.js` `journeyDateFormMarkup` et `journeyInfoPanelMarkup`; contrat `MISSION-001E-V72-CONTRACT.md` §2. | Adaptation locale N2 : aucun token d’espacement existant ne vaut 6 px (`--space-1` 4 px, `--space-2` 8 px). Mesures Chromium de V72 qualifiées dans `tests/person-detail-page.test.mjs`; ne pas généraliser aux autres formulaires. |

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

### Expérimentation locale V66 — modale de collecte documentaire (5 et 6 décembre 2026)

Cette adaptation est strictement limitée à `#personAttestationDialog`; elle ne modifie aucun token global de la palette normative v2.7 et ne préjuge pas d’une v2.8.

| Décision | Application locale | Justification et statut |
|---|---|---|
| N1 — enveloppe | `#F1ECE3` pour la coque, l’en-tête, la navigation, le fond général, le pied et les compteurs neutres. Variables `--collection-n1` et `--collection-disabled-primary` limitées à la modale. | Distinguer visuellement l’enveloppe sans ajouter de bandeau de navigation indépendant. Couleur de compteur sans sémantique métier. |
| N2 — conteneurs | `#FAF7F1` pour les panneaux Documents, espaces de formulaire, sélection de documents, éléments préparés et commentaire par document. | Différencier les zones de travail des éléments manipulés; préserver leurs contenus, dimensions et fonctions. |
| N3 — éléments | `#FFFFFF` via le token blanc existant pour champs éditables, tuiles non sélectionnées, tuiles préparées et commandes secondaires; états sélectionnés conservés en `#E8EFE9` / `#284B3F`. | La progression N1 → N2 → N3 est expérimentale et propre à cette fenêtre. |
| Navigation | Trois colonnes égales sur N1; inactifs transparents; actif sur le fond et la bordure de sélection existants; séparateurs `1px × 24px` centrés, `#D6CCBB`, aucun aux extrémités. | Reprendre le principe de la fiche Personne sans modifier celle-ci ni les prérequis/navigations de collecte. |
| Retraits et désactivation | Moins vert réservé aux retraits du brouillon; corbeilles persistantes inchangées. CTA principal désactivé `#D8DFD9` / `#68746F`, sans opacité réduite ni effet actif. | Distinguer retrait local, dissociation, suppression persistante et fermeture. |

**Retouches finales (6 décembre 2026)**

| Retouche | Règle appliquée | Origine et qualification |
|---|---|---|
| UX-R31 — miniatures documentaires | L’aperçu réel du document reste affiché tel quel. Une miniature absente ou dont le chargement échoue laisse place à l’icône documentaire standard, sur le fond N1, avec les mêmes dimensions, arrondis et alignements. La substitution est commune aux étapes Documents et Récapitulatif (`attestationDocumentThumbMarkup` et écoute en capture de l’événement `error` dans `js/app.js`). | Le carré noir des captures de validation provenait uniquement de l’image synthétique des tests, un JPEG de 1 × 1 pixel réellement noir, et non d’un défaut du composant. Une image réellement noire n’est jamais écartée pour sa couleur. |
| UX-R32 — espacement du récapitulatif | `16 px` (`--space-4`) entre « Documents sélectionnés » et « Informations et justificatifs préparés », sur tout support. | Les deux regroupements n’étant plus accolés, le second retrouve sa bordure haute : une règle antérieure la retirait quand il touchait le bloc Documents. Fonds N2, bordures `#D6CCBB` et arrondis de 16 px sont conservés. |
| UX-R33 — titres internes du récapitulatif | Police standard (`--font-ui`), `14 px` (`--text-md`), semi-gras `600` (`--weight-medium`), `#284B3F` (`--color-brand`), casse naturelle, alignement à gauche, marges nulles. | Appliqué aux trois regroupements de l’étape, « Commentaire général » compris, pour qu’aucun titre interne ne concurrence le titre « Récapitulatif », lequel garde son style patrimonial. Le titre « Documents sélectionnés » partage famille, casse, alignement et marges avec celui de l’étape Documents; ce dernier conserve la taille et la couleur validées (12 px, 700, `#4E5B55`). |
| UX-R34 — titre « Commentaires par document » | Aucune règle nouvelle : ce titre relève déjà de la règle du titre principal « Récapitulatif ». | Égalité des styles calculés (police, taille, graisse, couleur, hauteur de ligne, marges, alignement) vérifiée dans le test navigateur. |
| UX-R35 — blocs de commentaires | Conteneur N2, bordure `1 px` `#D6CCBB`, arrondi `12 px`, marge intérieure `16 px` (12 px à 760 px et moins), écart `16 px` entre conteneurs; nom du document en titre interne (14 px, 600, `#284B3F`); champ blanc conservant le style commun des champs et une hauteur minimale de 96 px. | Références DS-05 du groupe. Aucun token global de rayon ne vaut 12 px (`--radius-md` 11 px, `--radius-lg` 16 px) : la valeur est portée par `--collection-group-radius`, limitée à cette modale. |

**Qualification technique :** styles calculés et interactions exercés dans Chromium headless avec des données synthétiques; le test navigateur `tests/document-collection-ui.test.mjs` et la famille unitaire `document-collection` passent. La simulation couvre 320/375/390/768/1440 px, les retouches UX-R31 à UX-R35, la palette dans le parcours contextuel réel ouvert depuis la fiche Personne, les séparateurs de navigation (aucun chevauchement avec un onglet ni avec la bordure de l’onglet actif) et les couleurs des boutons principaux désactivés dans Justifier et Relever. Les contrastes des CTA ont une assertion calculée ≥ 4,5:1; la conformité complète WCAG 2.2 AA de toutes les bordures, états et technologies d’assistance reste à confirmer humainement. Une fixture synthétique montre que deux fiches distinctes partageant exactement les mêmes champs visibles peuvent rester difficiles à distinguer; aucune donnée réelle n’a été consultée et aucune fusion n’est proposée. Si ce cas existe en usage, réutiliser seulement les métadonnées déjà présentes (dates, lieux, nom d’usage) après qualification du parcours.

**Validation humaine :** les pages 1 à 8 du PDF de validation du 5 décembre 2026 ont été examinées visuellement par l’utilisateur le 6 décembre 2026 et validées sous réserve des retouches UX-R31 à UX-R35, depuis lors réalisées. Cette validation visuelle d’un PDF ne vaut ni validation fonctionnelle dans l’application ni essai sur appareil physique; la recette humaine sur mobile et tablette reste à faire.

**Statut :** la palette N1/N2/N3 est validée pour cette modale uniquement; elle n’est pas étendue aux autres interfaces et le Design System v2.7 n’est pas modifié. La couverture durable repose sur `tests/document-collection-ui.test.mjs`, qui doit accompagner toute évolution ultérieure de cette modale. Les réserves humaines V64/V65 mentionnées ci-dessus restent ouvertes.

### Adaptation mobile V67 — collecte documentaire et Recherches (6 décembre 2026)

Adaptation locale N2, limitée aux largeurs CSS de **320 à 759 px**; aucune règle globale ni aucun token du Design System n’est modifié. Le seuil 760 px reste celui déjà utilisé par la feuille. La présentation V66 à 760 px et plus est gelée; les variantes tactiles/tablette ne sont pas ciblées.

| Interface | Adaptation V67 | Contenu et cadres conservés |
|---|---|---|
| Recherches sur la fiche Personne | Dans le chemin mobile existant, le bouton secondaire pleine largeur conserve son icône plus, adopte le libellé visible « Ajouter » et garde une cible de 44 px minimum et l’écart après les tuiles. | Titre unique, conteneur et tuiles, comportement de collecte et état vide. Les autres CTA et le chemin large ne changent pas. |
| Documents | Les cadres intermédiaires des trois groupes deviennent des sections sur N1 avec traits séparateurs; la grille s’empile sur mobile. | Groupements, rangées/tuiles, sélection, recherche, création, résultats, documents sélectionnés et leurs contrôles. Les tuiles et champs individuels restent blancs. |
| Informations, Justifier et Relever | Enveloppes décoratives retirées des panneaux de formulaire et des listes; les fieldsets sémantiques sont conservés et présentés avec séparateur. L’aide Justifier exactement redondante avec le placeholder est masquée. | Titres, champs blancs, libellés/labels, actions, suggestions et leurs surfaces, données préparées, état vide, interactions et protections du brouillon. |
| Commentaires contextuels et Récapitulatif autonome | Titres internes standardisés à 14 px / 600 / couleur marque; les groupes imbriqués deviennent des sections sur N1, séparées par un trait. Le compteur des documents du récapitulatif est visible sur mobile; le compteur supérieur d’informations préparées est masqué lorsqu’une liste le répète. | Champ de commentaire blanc/bordé (min. 96 px), tuiles blanches, miniatures/substitutions, compteurs utiles, actions, espaces déjà validés et groupes sémantiques. Un document ne reçoit pas de séparateur superflu. |

**Qualification technique :** `tests/document-collection-ui.test.mjs` passe en entier (13 tests, 0 échec), avec données synthétiques dans Chromium headless. Contrôles CSS/rendu aux largeurs 320, 375, 390 et 430 px; Recherches également à 759/760, 961, 1024, 1180 et 1440 px; états vides/remplis, commentaire unique/multiple, nom documentaire long, cibles et débordement horizontal sont exercés. Les captures V66 et V67 restent locales sous `C:\Users\François\AppData\Local\Temp\opencode\MISSION-001D-UX-V67`; elles ne sont pas un essai Safari/iOS, une validation clavier/technologies d’assistance ni une recette humaine. Les comparaisons Desktop/tablette et contrôles de livraison sont consignés dans `maintenance-recette/MISSION-001D-UX-V67-ACCEPTANCE.md`.

**Statut :** adaptation mobile uniquement; aucune extension à une autre interface et aucune modification du Design System v2.7. La recette humaine sur smartphone demeure ouverte; les réserves V64, la mission 001E et LOT 01 bis ne sont pas clôturés.

### Retouches mobiles V68 — collecte documentaire (6 décembre 2026)

Adaptation locale N2, limitée à `#personAttestationDialog` et aux largeurs CSS **320–759 px**. Aucun token global, palette N1/N2/N3 ou comportement métier n’est modifié.

| Retouche | Règle locale | Périmètre et statut |
|---|---|---|
| UX-R38 — CTA Justifier/Relever | `16 px` entre le titre et les choix; `16 px` entre les choix et le formulaire, le séparateur ou le contenu suivant. Lorsqu’un séparateur prend en charge cet écart, la marge n’est pas doublée. | États inactifs/actifs, formulaire présent/absent et éléments préparés présents/absents; libellés, dimensions, couleurs et interactions inchangés. |
| UX-R39 — tuiles préparées | Le badge de statut/qualification et les actions crayon/moins sont regroupés sur une ligne, centrés verticalement; le flex autorise un retour naturel si la largeur manque. Les cibles restent au moins `44 × 44 px`. | Seulement informations et justificatifs préparés de la modale commune. Les autres familles de tuiles ne sont pas ciblées. Le wrapper structurel neutre conserve la disposition historique dès 760 px. |
| UX-R40 — séparateurs | Traits `1 px`, `#D6CCBB`, espacements mutuellement partagés de `16 px` avant et après. Les gaps de conteneur redondants sont neutralisés uniquement dans les groupes concernés. | Documents, Informations, Commentaire et Récapitulatif. Aucun trait d’en-tête, d’onglet, de pied de modale, « ou » ou bordure individuelle n’est modifié. |

**Qualification technique :** un scénario Playwright ciblé, avec données synthétiques, vérifie les mesures à 320 et 390 px, les tuiles d’information et de justification, les cibles tactiles, les séparateurs et l’absence de cumul. Contrôle limité des mêmes composants à 768 et 1440 px; aucune campagne générale, capture systématique ni PDF. Cette simulation ne constitue pas un nouvel essai physique Safari/iOS et ne certifie pas la conformité complète aux technologies d’assistance. Preuves détaillées et réserves dans `maintenance-recette/MISSION-001D-UX-V68-ACCEPTANCE.md`.

**Statut :** adaptation locale mobile; les rendus desktop/tablette sont préservés par le scénario ciblé. Aucun lien REC n’est inventé; les réserves humaines antérieures restent ouvertes.

### Correction locale V71 — formulaire contextuel de justificatif (6 décembre 2026)

Adaptation N2 limitée à `#personAttestationDialog` et au formulaire contextuel existant. Aucun token, couleur, géométrie générale de modale ou composant partagé hors de cette fenêtre n’est modifié.

| Retouche | Règle locale | Périmètre et statut |
|---|---|---|
| R51 — espacements | `16 px` entre le titre et le conteneur, `16 px` d’espace intérieur supérieur sur desktop/tablette; présentation simplifiée V69 préservée sous 760 px. Le rendu contextuel n’insère pas le wrapper vide des choix d’action, qui ajoutait un rang/gap sans contenu. | Ajout et modification dans le moteur commun. La mesure porte les rectangles rendus; aucune dimension de modale n’est changée. |
| R52 — effacement attesté | Croix sombre sans bordure, superposée dans le champ, nom accessible explicite, focus visible et cible `44 × 44 px`; masquée lorsque la valeur est vide. | Dates/périodes, texte et lieux du seul formulaire de justification. La valeur et ses métadonnées sont effacées ensemble, sans action sur le fait officiel. |

**Qualification technique :** les tests Playwright `tests/person-research-collection.test.mjs` et `tests/justification-precise-association.test.mjs` utilisent des données synthétiques et mesurent le rendu à 1440, 768, 390, 375 et 320 px; vérification unitaire ciblée des associations. Résultats et mesures détaillés dans `maintenance-recette/MISSION-001E-V71-ACCEPTANCE.md`. Cette simulation Chromium ne vaut ni essai physique, ni revue exhaustive par lecteur d’écran, ni validation humaine de recette.

### Correction des non-conformités V68 — UX-R39/R40 (6 décembre 2026)

Adaptation locale à `#personAttestationDialog`, strictement sous 760 px. R38 est conservé; aucun token global, couleur, icône ou style à partir de 760 px n’est modifié.

| Retouche | Règle locale | Périmètre et statut |
|---|---|---|
| UX-R39 — tuiles préparées | Le contenu (titre, personne, référence et détails) occupe la largeur intérieure complète. Une ligne flex pleine largeur est placée ensuite, avec qualification à gauche et actions à droite, centrées verticalement; retour naturel seulement si nécessaire. | Informations et justificatifs préparés du moteur commun. Actions de modification/retrait inchangées; cibles ≥ `44 × 44 px`. Wrapper neutre hors mobile conservé. |
| UX-R40 — séparateurs | Règle commune : gap nul dans les conteneurs de section concernés; marge supérieure `16 px`, trait `1 px` `#D6CCBB`, puis `16 px` de padding intérieur. Marge inférieure nulle pour éviter tout cumul. Mesures Chromium : `16,5 px` avant et `15,5 px` après à 320 et 390 px (tolérance ≤1 px). | Documents (avant Recherche et Documents sélectionnés), Informations préparées, Commentaire, Récapitulatif autonome. CTA R38 neutralisés seulement quand le séparateur suivant prend en charge les 16 px. En-tête, onglets, pied, séparateur « ou » et bordures individuelles exclus. |

**Cause des faux positifs V68 :** R39 vérifiait uniquement l’ordre horizontal badge/actions, leur centrage, les dimensions tactiles et l’absence de débordement; la grille mobile les plaçait pourtant dans la deuxième colonne de la première rangée, à côté du titre. R40 appliquait une marge haute et basse de 16 px sur les deux sections voisines, sans neutraliser partout les gaps historiques (dont les 12 px de `.attestation-doc-panels`), ce qui cumulait les espaces avant certains traits. En parallèle, le padding supérieur des sections séparées était remis à zéro, collant le titre au trait. Les tests comparaient des valeurs CSS et des rectangles de conteneurs avec un plafond `≤17 px`, sans mesurer les rangées visibles, la ligne, puis le titre.

**Qualification technique :** un scénario Playwright ciblé mesure les rectangles de contenu/ligne d’actions et les écarts réels des trois transitions signalées, à 320 et 390 px; les autres sections partagent la règle CSS. Contrôle limité des composants modifiés à 768 et 1440 px. Deux captures 390 px examinées et conservées hors dépôt : `C:\Users\François\AppData\Local\Temp\opencode\MISSION-001D-UX-V69\V69-documents-recherche-et-selection-390x900.png` et `...\V69-informations-justificatif-prepare-390x900.png`. La simulation ne vaut pas essai physique Safari/iOS. Détails et réserves : `maintenance-recette/MISSION-001D-UX-V69-ACCEPTANCE.md`.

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

### Ajustement ciblé V83 — suggestions guidées mobiles (10 décembre 2026)

Adaptation N2 limitée au formulaire existant `#personAttestationDialog` sous 760 px. Le composant mobile expose le même catalogue de suggestions dans un sélecteur natif pleine largeur, avec la surface de sélection DS (`--color-brand-soft`), sans remplacer le composant desktop ni créer d’écran supplémentaire. Le champ documentaire conserve son ordre préalable au bloc mobile quand plusieurs documents sont proposés; le reste du formulaire conserve ses champs et son moteur commun.

**Qualification :** simulation Playwright Chromium à 375 px (sélecteur visible, hauteur ≥ 44 px, largeur de contenu complète, aucun débordement, choix Témoins prérempli); les parcours V82 desktop et collecte libre sont rejoués. Capture locale V83 examinée. Pas d’essai physique Safari/iPhone ni de validation lecteur d’écran.

**Statut :** adaptation locale N2 autorisée par le parcours utilisateur V83; aucun changement aux tokens globaux, modèles ou suggestions.
