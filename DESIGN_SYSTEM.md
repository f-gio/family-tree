# Design System v2.7 — La Nostra Storia

Référentiel des neuf chapitres validés le 5 décembre 2026. Il exprime les décisions de conception; il ne certifie pas que chaque écran de la V64 les applique déjà. Les faits de code ci-dessous sont une comparaison statique de la V64 `bf7afa44576d7638bed5dc5b02077f0ed6b206d0` (`recette`, jeton `64-modals-ux-20261204-1`). Aucun résultat de cette comparaison n’autorise à lui seul un changement applicatif.

**Avant une intervention UX/UI :** consulter ce document et `docs/TECHNICAL_MAP.md`; identifier les conventions effectivement utilisées, les contrats métier et les exceptions. Réutiliser les tokens, classes et symboles présents. Ne pas déduire une conformité visuelle d’une déclaration CSS, ni l’absence d’usage d’une recherche textuelle.

### Conventions métier antérieures conservées

Dans Actions, conserver la distinction entre À faire (neutre), En cours (ambre/or doux), Terminée (vert doux) et En retard (rouge doux avec liseré danger gauche). Le retard est indépendant du statut et de la priorité; « Mes actions » est un filtre/toggle compact, pas une case à cocher brute. Le registre d’exceptions ne dispense pas de ces règles sémantiques.

Conserver aussi les principes compatibles déjà documentés : utiliser les tokens lorsqu’ils existent; éviter ombres fortes, composants surdimensionnés et scroll horizontal mobile; ne pas déplacer un composant au survol ni introduire un hover sombre; réserver les liserés à une information réellement sémantique. Badges/pills restent compacts, arrondis et peu saturés. Annuaire, Documents et Actions partagent un langage de liste dense, titre dominant, métadonnées secondaires et actions à droite sur desktop. « Mes actions » et les états de retard restent distincts.

## Architecture et preuve

- `css/design-system.css` est la feuille commune principale, chargée après le bloc historique compact de `index.html`.
- `css/print-sheet.css` est chargée après `design-system.css`; conserver cet ordre de cascade. Elle porte les conventions de la fiche imprimable.
- `index.html` conserve le sprite SVG et un bloc historique (notamment arbre, navigation et variantes locales). `js/app.js` et les modules UI génèrent aussi du markup et des états dynamiques.
- `js/ui-components.js` expose `icon()` et `emptyState()`. Les fichiers et limites métier sont cartographiés dans `docs/TECHNICAL_MAP.md`.
- Les numéros de ligne peuvent évoluer; les sélecteurs, identifiants, tokens et fichiers cités constituent les repères plus stables. Une correspondance statique n’est pas un essai du rendu.

L’audit statique V64 recensait un socle de tokens et composants mutualisés ainsi que des styles locaux et historiques. Il n’incluait aucun essai navigateur, calcul de contraste, parcours clavier/lecteur d’écran, mesure responsive ni essai sur appareil physique. Voir le relevé et ses limites dans `maintenance-recette/AUDIT-UX-01-CONTRACT.md` et `C:\Users\François\AppData\Local\Temp\opencode\AUDIT-UX-01-V64\01-AUDIT-DESIGN-SYSTEM-V64.md` (artefact de travail local, non référentiel permanent).

## DS-01 — Palette et surfaces

### Décision

Cinq rôles de surface, à appliquer selon la fonction et non comme une obligation d’imbrication :

| Rôle | Valeur | Usage |
|---|---|---|
| A — fond général | `#F7F3EA` | fond de page |
| B — groupe | `#F3EEE5` | regroupement de contenu |
| C — espace de travail | `#FFFDF8` | surface de travail |
| D — tuile, champ éditable, bouton secondaire | `#FFFFFF` | unité individuelle ou contrôle éditable |
| E — aide et complément | `#FAF7F0` | suggestion, aide, zone complémentaire |

Couleurs sémantiques : marque `#284B3F`, survol `#1F3D33`, sélection `#E8EFE9`, texte `#26332E`, secondaire `#68746F`, libellé `#4E5B55`; bordures `#D6CCBB`, `#E8DFD0`, renforcée `#A99B84`. Succès `#397253` / `#E6F0E9`; avertissement `#8A5A1D` / `#F7EDDA`; danger `#A64238` / `#F8E9E6`, survol `#8E352D`; information/source `#46627A` / `#E8EDF2`; justificatif `#6B4470` / `#F2E9F3`; accent `#B77745` / `#F6ECE0`. Réserver chaque couleur à sa fonction; le rouge n’est pas une décoration. Aucun conteneur ne doit être ajouté uniquement pour introduire une teinte.

Interface : Inter puis polices système. Titres éditoriaux : Georgia puis serif système. Préserver les accents typographiques propres à la généalogie.

### Correspondance V64

Les valeurs sont présentes dans `css/design-system.css:8–36`. Correspondance de rôle: A `--color-page`; B `--color-surface-muted`; C `--color-surface`; D `--color-surface-raised`; E `--color-surface-soft`. Ces tokens existent, mais le blanc C/D est bien différencié: la surface commune et `.field` utilisent actuellement `--color-surface` (`#FFFDF8`), alors que `--color-surface-raised` vaut `#FFFFFF`. L’application générale de D aux champs, tuiles et boutons secondaires n’est donc **pas démontrée** par les tokens seuls.

Les aliases historiques `--ink`, `--muted`, `--paper`, `--card`, `--brand`, `--accent`, `--soft`, `--danger` sont encore consommés par `index.html` et quelques styles. Ne pas les retirer ni les renommer par opportunité. Les styles d’arbre conservent une palette de lignées et de toile spécifique (`index.html`, bloc `<style>`); voir le registre `docs/DESIGN-SYSTEM-EXCEPTIONS.md`.

## DS-02 — CTA et boutons

Sept familles fonctionnelles :

1. **Principal** : vert foncé, texte blanc; une action dominante par zone.
2. **Secondaire** : blanc pur, bordure chaude, texte sombre.
3. **Tertiaire** : transparent, texte vert, sans bordure.
4. **Sélection** : inactif blanc; actif vert pâle avec bordure verte.
5. **Icône seule** : commande carrée blanche bordée et nom accessible.
6. **Destructif** : rouge discret sur blanc; rouge plein réservé à la confirmation finale.
7. **Fermeture** : croix sombre, fond transparent, sans bordure.

La conséquence et le rôle de l’action, non son seul libellé, déterminent sa famille. Distinguer annuler, précédent, continuer, enregistrer, retirer, dissocier et supprimer.

Références : desktop 42 px (compact 32 px), carré 42 × 42 px, cible tactile minimale 44 × 44 px, rayon 11 px, texte 14 px, padding horizontal 16 px, icône 18 px, espace icône/texte 8 px. Pied de modale desktop aligné à droite. Mobile : un CTA pleine largeur; deux côte à côte de même largeur; trois, deux secondaires côte à côte puis le principal pleine largeur.

### Correspondance V64

`.btn`/`.photo-picker`, `.primary`, `.tertiary`, `.danger`, `.small` et `.icon-btn` sont définis près de `css/design-system.css:175–258`; dimensions de base alignées sur plusieurs références (42, 32, 42×42 px; rayon 11 px; 14 px et espace 8 px). Cible tactile `--control-touch: 2.75rem` (44 px) appliquée à plusieurs familles dans des règles mobiles, sans preuve statique que toute commande sur appareil tactile la respecte.

Écarts à qualifier : bouton secondaire générique fond `--color-surface` plutôt que blanc pur; destructif `.btn.danger` est rouge transparent, et son style rouge plein n’est pas un pattern générique établi; l’état désactivé standard est `opacity: .48`, pas la paire de couleurs demandée `#D8DFD9` / `#68746F`. Les pieds responsive ont des règles communes, mais leur disposition dépend de la structure DOM et des styles locaux; conformité 2/3 CTA à chaque largeur ne se conclut pas d’une règle isolée. Aucun harmonisation globale n’est présumée.

## DS-03 — Iconographie

Réutiliser le sprite SVG inline, sans ajouter de bibliothèque. Sens de référence : crayon = modifier directement; œil = consulter; plus = ajouter; copie = dupliquer; loupe = rechercher; lien = associer; lien rompu vert = dissocier sans supprimer; moins vert = retirer du brouillon; corbeille rouge = supprimer une donnée persistante; croix sombre = fermer/abandonner la saisie locale; coche verte = sélection; flèche gauche = retour; chevrons gauche/droite = précédent/suivant; chevrons bas/haut = déployer/replier; points = actions complémentaires.

Distinguer aussi import, téléchargement, export, impression, lien externe, zoom, rotation et plein écran. Bleu = information, vert = succès, ambre = avertissement, rouge = erreur; verrou et horloge restent neutres. Référence de trait 1,8; tailles 14, 18, 20 et 28 px. Icône décorative masquée aux technologies d’assistance; toute commande icon-only a un nom accessible. Préserver les symboles généalogiques et `#icon-procedures`.

### Correspondance V64

Sprite déclaré dans `index.html` (71 symboles dans l’inventaire d’audit); `icon()` dans `js/ui-components.js:1–13` vérifie une liste blanche, utilise `info` en repli et marque le SVG `aria-hidden="true"`. Le parent interactif doit donc porter le nom accessible. Références courantes comprennent `#icon-edit`, `#icon-eye`, `#icon-plus`, `#icon-search`, `#icon-link`, `#icon-unlink`, `#icon-trash`, `#icon-close`, `#icon-check`, `#icon-chevron-left/right`, `#icon-chevron-down`, `#icon-upload/download`, `#icon-print`, `#icon-external-link`, `#icon-zoom-in/out`, `#icon-expand/maximize/minimize` (`index.html`, sprite). Le helper historique `icon()` n’autorise pas nécessairement chacun de ces symboles: ne pas inférer qu’il peut les rendre sans vérifier les appels et chemins de rendu.

Correspondances non identifiées dans le relevé statique : symbole dédié « copier », « moins », « points », chevron haut ou rotation. Ce constat est limité au relevé consulté, pas preuve d’une absence de toute alternative ou construction dynamique. La frise choisit des icônes par table dynamique dans `js/app.js`; une recherche des seuls appels directs ne suffit pas. Nom accessible et sémantique doivent être confirmés sur chaque commande générée.

## DS-04 — Champs et formulaires

Champ éditable blanc pur en normal, focus et erreur. Libellé à gauche au-dessus; aide discrète; obligatoire explicitement indiqué. Le placeholder complète, ne remplace jamais le libellé. Lecture seule `#FAF7F0`; désactivé `#F3EEE5`; erreur: bordure rouge et message explicite.

Menus: catégories en gras, options indentées, entrées autonomes au bon niveau. « Autre information » est une entrée autonome sélectionnable. Recherche contextuelle: fermer les résultats après sélection, conserver les choix et permettre une nouvelle recherche sans doublon.

Aligner champ et bouton Ajouter à la même hauteur; plusieurs mentions de personnes hors arbre ne doivent pas créer automatiquement une personne. Réutiliser les contrôles de date/période, modes existants, compatibilité des anciennes valeurs et synchronisation JJ/MM/AAAA avec le sélecteur natif iOS; ne jamais fabriquer un 1er janvier à partir d’une année seule.

Références : hauteur 42 px desktop / 44 px tactile, rayon 11 px, padding horizontal 12 px, texte 14 px desktop / 16 px mobile, libellé-champ 6 px, entre champs 16 px, sections 24 px, padding de groupe 16 px; textarea initiale min. 96 px. Création et modification partagent la structure, l’édition étant préremplie. Préserver provenance, valeurs historiques et champs masqués.

### Correspondance V64

`.field` est défini dans `css/design-system.css:277–289` (hauteur minimale 42 px, padding 12 px, rayon 11 px, 14 px); textarea `.field` a `min-height: 5.5rem` (`:361`); `.field:disabled` passe à la surface muted (`:365–369`); `.field:focus-visible` partage le focus visible (`:371–391`). La règle générale donne au champ le fond `--color-surface` (`#FFFDF8`), et non le blanc D pur (`#FFFFFF`); les styles historiques et spécialisés peuvent en outre différer. Pas de règle générale `readonly` établie par le relevé.

Le formulaire commun et ses rangées sont dans `js/document-collection-form.js`; parcours commun et branchements dans `js/app.js`, cartographiés en §B de `docs/TECHNICAL_MAP.md`. Les valeurs historiques masquées et leur sérialisation relèvent des contrats métier: ne jamais conclure à leur conservation d’après le seul markup.

## DS-05 — Tuiles et conteneurs

Groupe intermédiaire `#F3EEE5`; tuiles individuelles blanches. Compteur près du titre. Hauteur adaptée au contenu, sous-titres contenus dans la tuile, actions à droite et centrées verticalement. Sélection: tuile blanche inactive, vert pâle active avec bordure et coche; clic sur la tuile pour désélectionner, sans croix redondante.

Contenu attendu: personne — nom, dates, contexte et photo existante; document — titre complet, miniature/icône, métadonnées et source; information — type, valeur, personne, temporalité et provenance; justificatif — repère violet et actions explicites de dissociation vs suppression. Une ou deux actions directes; compléments en menu si approprié. Groupe permanent vide: état vide explicite; groupe temporaire vide: masqué.

Références: tuile rayon 11 px, groupe 12 px, bordure 1 px, padding 12/16 px, écarts 8/16 px; titre 14 px semi-gras, secondaire 13 px, métadonnées 12 px. Préserver les étiquettes personnes beige-gris hors sélection et les exceptions photographiques spécialisées.

### Correspondance V64

`emptyState()` partagé (`js/ui-components.js:15–22`); règles de cartes/groupes mutualisés notamment `.content-card`, `.directory-entry`, `.relation-card`, `.family-detail-section` (`css/design-system.css:484–500`). Plusieurs cartes et rangées sont cependant spécifiques, produites par `app.js` et des modules. Les couleurs de surface et la hauteur entièrement contenue varient selon le composant; la conformité de toutes les tuiles n’est pas établie par l’existence du style mutualisé.

## DS-06 — Modales et navigation

Quatre zones possibles : en-tête fixe; étapes/onglets fixes si utiles; corps défilant; pied fixe. Titre dynamique selon action et fait, non selon type du document; sous-titre contextuel toujours présent, retour à la ligne permis. Référence titre 20 px desktop / 18 px mobile; sous-titre 13 px; écart 4 px; padding 20/16 px.

Familles de largeur cible maximale : S 420, M 640, L 960, XL 1280 px. **Ne pas appliquer ces mesures comme demande de redimensionnement global**: préserver les largeurs/positions validées en V64. Géométrie stable entre étapes, sauf adaptation nécessaire au clavier/viewport.

Précédent préserve le brouillon; Continuer valide l’étape; Enregistrer respecte le cycle de vie du parcours; Annuler abandonne uniquement le périmètre défini; croix locale abandonne uniquement la saisie locale. Confirmer seulement une perte réelle de changements. Édition directe: formulaire prérempli sans écran intermédiaire inutile.

Préserver les deux parcours et leur moteur commun: contextuel **Documents / Information / Commentaire**; complet **Documents / Informations / Récapitulatif**. Préserver les variantes métier validées. Personne: opérations dépendantes en brouillon jusqu’à Enregistrer. Document et Recherches: opérations autonomes selon droits.

### Correspondance V64 et réserve

Dialogues natifs `<dialog>`, classes de tailles, `.modal-head`, corps et actions, mobile-sheets et surcharges sont présents dans `index.html` et `css/design-system.css`; `--modal-sm/md/lg/xl` existent (`:105–109`). Leurs valeurs (28/36.25/45/57.5 rem) et les largeurs appliquées ne constituent pas une identité vérifiée des familles 420/640/960/1280 px. Les variantes par dialogue restent une exception à préserver, non un défaut à corriger globalement.

Les deux parcours sont cartographiés dans `docs/TECHNICAL_MAP.md` §B. « Édition directe » et la qualification utilisateur du parcours contextuel restent des réserves V64 ouvertes: voir `docs/DESIGN-SYSTEM-EXCEPTIONS.md`. Les preuves ciblées des UX-R11–R17 ne ferment pas ces réserves.

## DS-07 — Responsive

Familles normatives selon largeur CSS disponible: desktop ≥1180 px; intermédiaire 760–1179 px; mobile 390–759 px; compact 320–389 px. Seuils complémentaires 560 et 980 px possibles si justifiés. Vérifier les bornes exactes des media queries avant toute adaptation.

Desktop: colonnes logiques; tablette/intermédiaire: une ou deux colonnes; mobile: une colonne, hormis champs courts adaptés. Documents: deux colonnes desktop, empilées mobile avec sélection conservée.

Marges extérieures desktop/tablette/mobile: 24/16/12 px; padding groupes: 16/16/12 px; écarts tuiles 8 px, champs 16 px, sections 24/24/16 px. Champ mobile 16 px (zoom iOS). Cibles tactiles ≥44 × 44 px pour tout appareil tactile. Préserver accès, brouillon, focus, zones sûres, orientation portrait/paysage et clavier virtuel. Aucun débordement horizontal involontaire; ne pas cacher la cause avec `overflow-x:hidden`.

Largeurs de vérification selon périmètre: 320, 375, 390, 768, 1024, 1280, 1920 px. Distinguer simulation navigateur d’essai physique Safari iOS/Chrome Android.

### Correspondance V64

Breakpoints communs `--breakpoint-mobile: 760px`, `--breakpoint-tablet: 980px` et `--control-touch: 44px` (`css/design-system.css:96–104`), auxquels s’ajoutent des seuils spécialisés (dont 390, 560 et 1180+) et règles historiques dans `index.html`. Les media queries à 760 px ne garantissent pas la convention 390/759 définissant ici la famille mobile. `font-size:16px` existe à certains endroits, pas preuve d’application à tous les champs mobiles. Le body historique masque horizontalement le débordement sous 760 px (`index.html`, bloc `<style>`); ceci ne démontre ni l’absence de débordement ni sa correction. Voir les validations nécessaires au registre.

## DS-08 — États et accessibilité

Documenter selon pertinence: normal, survol, focus, pressé, sélectionné, désactivé, chargement, lecture seule, vide, succès, avertissement et erreur. Principal désactivé cible `#D8DFD9` avec texte `#68746F`; secondaire désactivé `#F3EEE5`. Le focus doit être visible sans déplacement; la sélection doit être compréhensible autrement que par la couleur.

Messages explicites avec icône et texte; erreur locale près du champ, erreur générale persistante, succès non bloquant et confirmé. Distinguer incertitude historique, contradiction documentaire et erreur technique. Empêcher double soumission, préserver les données si échec, permettre reprise sûre.

Clavier: ordre logique, focus initial pertinent, confinement dans modale et restauration à la fermeture; Échap respecte la protection du brouillon. Objectif WCAG 2.2 AA: texte courant 4,5:1; grand texte 3:1; limites/indicateurs nécessaires 3:1. Vérifier les bordures nécessaires aux champs. Les couleurs théoriques ou la présence de CSS ne certifient pas le contraste. Animations sobres: survol 120–150 ms, état 150 ms, modale/section 150–200 ms; respecter réduction des animations et contraste forcé.

### Correspondance V64

`--color-focus`, `.field:focus-visible`, styles forced-colors, `prefers-contrast` et `prefers-reduced-motion` sont présents dans `css/design-system.css`; des attributs ARIA sont présents dans plusieurs gabarits. Le bouton désactivé générique est atténué par opacité; le couple de couleurs DS n’est pas un style global identifié. Aucun calcul de contraste ni revue exhaustive des labels, focus, focus trap, lecteurs d’écran, états de chargement, messages, boutons icon-only ou cibles locales n’a été réalisé dans l’audit statique V64: conformité non démontrée, pas anomalie confirmée.

## DS-09 — Exceptions et gouvernance

Familles d’exceptions autorisées, avec conventions propres préservées: arbre généalogique, visionneuses, atelier de transcription, impression/export, tableaux complexes et galeries. Elles restent soumises aux protections de données, droits, sécurité et accessibilité applicables.

- **N1** — appliquer de façon autonome une règle établie.
- **N2** — adaptation locale justifiée dans le périmètre autorisé, documenter son effet et sa portée.
- **N3** — nouvelle règle, couleur, famille de composants ou changement structurel significatif: validation préalable.

Toute exception documente identifiant, règle, interface, justification, périmètre/support, date, référence technique et statut dans `docs/DESIGN-SYSTEM-EXCEPTIONS.md`. Pas de design system parallèle ni refonte générale. Le registre distingue exception autorisée, conformité non démontrée et anomalie à traiter.

## Corrections ouvertes et traçabilité V64

Ne pas considérer ces points comme implémentés par ce référentiel; ne pas leur inventer de lien REC :

- **UX-R18** — retirer la croix redondante des personnes hors arbre sélectionnées; désélection par clic sur la tuile.
- **UX-R19** — CTA Justifier/Relever inactifs en blanc pur.
- **UX-R20** — crayon blanc uniforme pour modifier les éléments préparés.
- **UX-R21** — croix locale dans Relever, conservant documents et éléments préparés, retour aux deux choix, restauration de Continuer lorsque pertinent.
- **Réserves V64** — validation humaine UX-R07 (hauteur utile avec beaucoup de documents), UX-R13 (présentation d’« Autre information »), UX-R14 (disparition du groupe vide), UX-R16 (espacements du formulaire contextuel); édition directe via le véritable crayon; qualification du parcours contextuel depuis Recherches et distinction Commentaire/Récapitulatif.

Le rapport d’acceptation V64 indique des validations ciblées pour UX-R07–R17, mais conserve les réserves humaines listées ci-dessus. Les tests ciblés ne valent pas observation physique ni clôture de la validation humaine. Aucun rapprochement REC-01 à REC-64 n’est établi dans cette mission.

## Gouvernance des changements

1. Consulter ce référentiel, `docs/TECHNICAL_MAP.md`, puis `docs/TEST_MATRIX.md` pour la zone réelle.
2. Avant code, relever la convention existante, la portée, les écrans et parcours touchés; qualifier l’exception ou l’écart dans le registre.
3. Réutiliser les tokens/composants/symboles existants et conserver contrats métier, accessibilité et données historiques.
4. N1/N2 selon autorisations et périmètre; N3 après décision préalable explicite. Ce document n’autorise ni correction des points ouverts, ni publication.
5. Vérifier le véritable parcours dans les tests pertinents; compléter par inspection dynamique/navigation clavier/mesures ou appareil physique lorsque le critère l’exige. Ne jamais affaiblir un test.
6. Rapporter séparément tests automatisés, simulations, observation navigateur et essais physiques. Ne pas généraliser un résultat ponctuel.

## Repères techniques

- Palette, typo, espacement, formes, tailles de contrôles, media queries: `css/design-system.css`.
- Styles hérités, sprite SVG et structure des vues: `index.html`.
- Icon helper et état vide: `js/ui-components.js`.
- Collecte et gabarits: `js/document-collection-form.js`, `js/app.js`, `js/document-collection-*`.
- Impression: `css/print-sheet.css` (chargée après le socle).
- Cartographie des contrats, tests et exceptions de domaine: `docs/TECHNICAL_MAP.md`; tests: `docs/TEST_MATRIX.md`.
- Exceptions et contrôles à compléter: `docs/DESIGN-SYSTEM-EXCEPTIONS.md`.
