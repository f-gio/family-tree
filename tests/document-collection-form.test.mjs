import assert from "node:assert/strict";
import test from "node:test";

import {
  COMMON_KIND_LABELS,
  ITEM_STATUS_LABELS,
  SUBJECT_ROLE_LABELS,
  UNCERTAINTY_LABELS,
  collectedComposerMarkup,
  collectedItemCardMarkup,
  collectedItemDateLabel,
  collectedItemTitle,
  collectedItemValue,
  collectedItemsListMarkup,
  collectedSectionMarkup,
  collectedStatusChip,
  collectedSummaryLine,
  collectedSuggestionChips,
  preserveCollectedEntryDetails,
  documentaryInfoRowMarkup,
  exploitationChipMarkup,
  exploitationControlMarkup
} from "../js/document-collection-form.js";
import { ASSERTION_KINDS, ASSERTION_SUBJECT_ROLES } from "../js/genealogy-assertions.js";
import { DOCUMENT_EXPLOITATION_STATES } from "../js/document-collection-store.js";

function sampleItem(overrides = {}) {
  const base = {
    id: "item-1",
    documentId: "doc-1",
    label: "Profession",
    kind: "occupation",
    status: "valid",
    selected: true,
    errors: [],
    duplicates: [],
    registration: null,
    reconciliation: null,
    entry: {
      literalValue: "Calzolaio",
      normalizedValue: "cordonnier",
      translation: null,
      interpretation: null,
      comments: "",
      subjects: [{ personId: "person-1", role: "subject", identification: "identified", label: "", identificationUncertainty: "certain" }],
      dates: { eventDateInfo: { type: "year", year: 1904 } },
      readingUncertainty: "certain",
      identificationUncertainty: "certain",
      interpretationUncertainty: "certain",
      reference: {}
    }
  };
  const { entry, ...rest } = overrides;
  return { ...base, ...rest, entry: { ...base.entry, ...(entry || {}) } };
}

test("les libellés couvrent tous les types, rôles, incertitudes et statuts fermés", () => {
  for (const kind of ASSERTION_KINDS) assert.ok(COMMON_KIND_LABELS[kind], `libellé manquant pour le type ${kind}`);
  for (const role of ASSERTION_SUBJECT_ROLES) assert.ok(SUBJECT_ROLE_LABELS[role], `libellé manquant pour le rôle ${role}`);
  for (const status of ["draft", "valid", "invalid", "registered", "failed", "deferred"]) {
    assert.ok(ITEM_STATUS_LABELS[status], `statut ${status}`);
  }
  assert.equal(Object.keys(ITEM_STATUS_LABELS).length, 6, "les statuts restent fermés");
  assert.ok(UNCERTAINTY_LABELS.illegible);
});

test("le titre et la valeur d'une information restent lisibles et hiérarchisés", () => {
  const item = sampleItem();
  assert.equal(collectedItemTitle(item), "Profession");
  assert.equal(collectedItemValue(item), "Calzolaio", "la mention originale prime");
  const normalizedOnly = sampleItem({ entry: { ...sampleItem().entry, literalValue: null } });
  assert.equal(collectedItemValue(normalizedOnly), "cordonnier");
  const dateOnly = sampleItem({ entry: { ...sampleItem().entry, literalValue: null, normalizedValue: null, subjects: [], dates: { eventDateInfo: { type: "year", year: 1904 } } } });
  assert.equal(collectedItemValue(dateOnly), "1904", "la date d'événement sert de valeur de repli");
  assert.equal(collectedItemDateLabel(dateOnly), "1904");
  const period = sampleItem({ entry: { ...sampleItem().entry, literalValue: null, normalizedValue: null, translation: null, subjects: [], dates: { eventDateInfo: null, attestedPeriod: { type: "between", from: "1900", to: "1910" } } } });
  assert.match(collectedItemDateLabel(period) || "", /1900/);
  const unidentified = sampleItem({
    label: "", kind: "free-text",
    entry: { ...sampleItem().entry, literalValue: null, normalizedValue: null, dates: {}, subjects: [{ personId: null, role: "witness", identification: "unidentified", label: "Témoin illisible" }] }
  });
  assert.match(collectedItemTitle(unidentified), /Autre information/);
  assert.equal(collectedItemValue(unidentified), "Témoin illisible");
});

test("la pastille de statut échappe la valeur et reste connue", () => {
  assert.match(collectedStatusChip("valid"), /collected-status--valid/);
  assert.match(collectedStatusChip("deferred"), /En attente d’autorisation/);
  assert.match(collectedStatusChip("inconnu><script>"), /inconnu&gt;&lt;script&gt;/);
  assert.doesNotMatch(collectedStatusChip("inconnu><script>"), /<script>/);
});

test("la ligne de synthèse compte les informations sans rien inventer", () => {
  assert.equal(collectedSummaryLine({}), "Aucune information relevée pour l’instant");
  const line = collectedSummaryLine({ items: 3, registered: 1, invalid: 1, pending: 1, reconciliations: 2, reconciliationsRegistered: 1 });
  assert.match(line, /3 informations relevées/);
  assert.match(line, /1 enregistrée/);
  assert.match(line, /1 à corriger/);
  assert.match(line, /2 rapprochements \(1 préparé, 1 enregistré\)/, "statuts des rapprochements explicites (G02)");
  const errored = collectedSummaryLine({ items: 1, reconciliations: 1, reconciliationsFailed: 1 });
  assert.match(errored, /1 rapprochement \(1 en erreur\)/, "un rapprochement en erreur n’est jamais présenté comme enregistré");
});

test("les suggestions restent non restrictives et sans écriture automatique", () => {
  const chips = collectedSuggestionChips("death-act");
  assert.ok(chips.includes("Date du décès"));
  assert.ok(chips.includes("data-collected-suggest=\"death-date\""));
  assert.equal(collectedSuggestionChips(null), "", "sans modèle, aucune suggestion inventée");
  const composer = collectedComposerMarkup({
    composer: { kind: "", templateKey: "", subjects: [], dates: {} },
    templateId: "birth-act"
  });
  assert.match(composer, /data-collected-suggestion-select/);
  assert.match(composer, /Choisir une suggestion/);
  assert.match(composer, /value="birth-date-place"/);
  assert.match(composer, /Facultatif/);
  assert.doesNotMatch(collectedComposerMarkup({
    composer: { kind: "", subjects: [], dates: {} }, templateId: null
  }), /data-collected-suggestion-select/);
});

test("le composer générique expose le formulaire simplifié sans perdre les contrôles historiques", () => {
  const markup = collectedComposerMarkup({
    composer: {
      kind: "occupation", freeLabel: "", literalValue: "occhi castani",
      subjects: [{ personId: "p-1", role: "subject", identification: "identified", label: "" }, { personId: null, role: "witness", identification: "unidentified", label: "" }],
      dates: {}, subjectQuery: ""
    },
    documentOptions: [{ id: "doc-1", label: "Dossier militaire fictif" }],
    templateId: "death-act"
  });
  assert.doesNotMatch(markup, /Précisions complémentaires|Valeur normalisée|Traduction|Incertitude de lecture|Page ou passage/);
  assert.doesNotMatch(markup, /data-collection-discard|Abandonner cette saisie/);
  assert.ok(!markup.includes("data-collected-add"), "l’information ne s’ajoute pas depuis le formulaire : le CTA de l’étape Informations porte cette action");
  assert.ok(markup.includes("Autre information"), "le type libre reste toujours proposé");
  assert.ok(markup.includes("Mentionner une personne absente de l’arbre"));
  assert.ok(markup.includes('placeholder="Nom ou description figurant dans le document"'));
  assert.match(markup, /data-collected-unknown-confirm disabled>Ajouter/);
  const namedMarkup = collectedComposerMarkup({ composer: { kind: "free-text", unknownLabel: "Témoin", subjects: [], dates: {} } });
  assert.match(namedMarkup, /data-collected-unknown-confirm>Ajouter/);
  assert.ok(!markup.includes("Dossier militaire fictif"), "un document unique est déjà sélectionné et n’a pas besoin d’un sélecteur redondant");
  assert.ok(markup.includes("Profession indiquée dans le document") || markup.includes("Valeur relevée"));
  assert.ok(markup.includes('data-collected-field="literalValue"'));
  const dateMarkup = collectedComposerMarkup({ composer: { kind: "date", subjects: [], dates: {} } });
  assert.ok(dateMarkup.includes("Date précise") && dateMarkup.includes("Entre") && dateMarkup.includes("Inconnue"),
    "les modes de date du formulaire principal restent accessibles");
  const freeMarkup = collectedComposerMarkup({ composer: { kind: "free-text", subjects: [], dates: {} }, documentOptions: [], templateId: null });
  assert.ok(!freeMarkup.includes("hidden\" data-collected-free-label"), "le champ intitulé apparaît pour un type libre");
  assert.match(freeMarkup, /<option class="collected-kind-free-option" value="free-text"/);
});

test("la modification conserve exactement les précisions masquées et ne change que la date affichée", () => {
  const historical = {
    literalValue: "valeur ancienne",
    normalizedValue: "forme normalisée",
    translation: "traduction",
    interpretation: "lecture prudente",
    comments: "note",
    dates: {
      eventDateInfo: { type: "before", year: 1900, legacyMarker: "event" },
      referenceDateInfo: { type: "between", from: "1880", to: "1890", legacyMarker: "ref" },
      attestedPeriod: { type: "unknown", legacyMarker: "period" },
      actDateInfo: { type: "exact", value: "12 juin 1890", legacyMarker: "act" }
    },
    reference: { pageId: "p. 7", passageId: "ligne 4", transcriptionRevisionId: "transcription-rev-fixture" },
    readingUncertainty: "illegible",
    identificationUncertainty: "uncertain",
    interpretationUncertainty: "plausible"
  };
  const edited = preserveCollectedEntryDetails(historical, {
    literalValue: "valeur corrigée",
    normalizedValue: null,
    translation: null,
    interpretation: null,
    comments: "",
    dates: { eventDateInfo: { type: "year", year: 1899 } },
    reference: {},
    readingUncertainty: "certain",
    identificationUncertainty: "certain",
    interpretationUncertainty: "certain"
  }, "eventDateInfo");
  assert.equal(edited.literalValue, "valeur corrigée", "le champ visible reste modifiable");
  assert.deepEqual(edited.normalizedValue, historical.normalizedValue);
  assert.deepEqual(edited.translation, historical.translation);
  assert.deepEqual(edited.interpretation, historical.interpretation);
  assert.deepEqual(edited.comments, historical.comments);
  assert.deepEqual(edited.reference, historical.reference);
  assert.deepEqual(edited.dates, {
    ...historical.dates,
    eventDateInfo: { type: "year", year: 1899 }
  });
  assert.equal(edited.readingUncertainty, "illegible");
  assert.equal(edited.identificationUncertainty, "uncertain");
  assert.equal(edited.interpretationUncertainty, "plausible");
  assert.deepEqual(historical.dates.eventDateInfo, { type: "before", year: 1900, legacyMarker: "event" }, "la fixture historique n’est pas mutée");
  const withoutVisibleDate = preserveCollectedEntryDetails(historical, { dates: {} });
  assert.deepEqual(withoutVisibleDate.dates, historical.dates, "une édition sans champ de date visible préserve toutes les dates historiques");
});

test("les suggestions contextualisent les champs et cachent type/intitulé déjà déterminés", () => {
  const marriage = collectedComposerMarkup({
    composer: { templateKey: "union-date", kind: "date", subjects: [], dates: { eventDateInfo: null } },
    documentOptions: [{ id: "doc-marriage", label: "Acte de mariage" }],
    templateId: "marriage-act"
  });
  assert.match(marriage, /Date indiquée — date du mariage/);
  assert.match(marriage, /Quels sont les époux concernés/);
  assert.match(marriage, /collected-field collected-field--kind hidden/);
  assert.match(marriage, /collected-field collected-field--label hidden/);

  const occupation = collectedComposerMarkup({
    composer: { templateKey: "profession", kind: "occupation", subjects: [], dates: {} },
    documentOptions: [],
    templateId: "death-act"
  });
  assert.match(occupation, /Profession indiquée dans le document/);
  assert.match(occupation, /De qui est la profession/);
  assert.match(occupation, /collected-field collected-field--kind hidden/);

  const eyes = collectedComposerMarkup({
    composer: { templateKey: "eye-color", kind: "free-text", subjects: [], dates: {} },
    documentOptions: [],
    templateId: "military-document"
  });
  assert.match(eyes, /Couleur des yeux indiquée/);
  assert.match(eyes, /À qui correspond cette description/);
  assert.match(eyes, /data-collected-field="literalValue"/);
});

test("la personne de contexte n’est ni ajoutée ni présentée dans une liste secondaire", () => {
  const suggested = collectedComposerMarkup({
    composer: {
      kind: "free-text",
      suggestedSubjectId: "person-1",
      suggestedSubjectLabel: "Carlo Rossi",
      subjects: [],
      dates: {}
    },
    documentOptions: [{ id: "doc-1", label: "Acte" }]
  });
  assert.doesNotMatch(suggested, /Ajouter la personne de la fiche : Carlo Rossi/);
  assert.doesNotMatch(suggested, /data-collected-subject-row=/);

  const explicitlyAdded = collectedComposerMarkup({
    composer: {
      kind: "free-text",
      suggestedSubjectId: "person-1",
      suggestedSubjectLabel: "Carlo Rossi",
      subjects: [{ personId: "person-1", personLabel: "Carlo Rossi", role: "subject" }],
      dates: {}
    },
    documentOptions: [{ id: "doc-1", label: "Acte" }]
  });
  assert.doesNotMatch(explicitlyAdded, /data-collected-subject-row=/, "les sujets sélectionnés restent dans la liste principale, sans liste dupliquée");
  assert.doesNotMatch(explicitlyAdded, /data-collected-subject-role=/, "aucun rôle n’est redemandé dans le parcours");
  assert.doesNotMatch(explicitlyAdded, /data-collected-subject-suggest=/);
});

test("la carte d'information protège contre l'injection et porte erreurs, doublons et rapprochement", () => {
  const hostile = sampleItem({ label: "<script>x</script>", entry: { ...sampleItem().entry, literalValue: "\"><img src=x>" } });
  const card = collectedItemCardMarkup(hostile, { documentLabels: { "doc-1": "Acte" } });
  assert.doesNotMatch(card, /<script>x/);
  assert.ok(card.includes("&lt;script&gt;"));
  assert.ok(card.includes("&quot;&gt;&lt;img"));
  const withError = sampleItem({ status: "invalid", errors: [{ field: "entry", message: "Aucune valeur saisie pour cette information" }], duplicates: [{ kind: "same-passage-identical", otherId: "item-2" }] });
  const errorCard = collectedItemCardMarkup(withError, { documentLabels: { "doc-1": "Acte" } });
  assert.match(errorCard, /role="alert"/);
  assert.match(errorCard, /Aucune valeur saisie/);
  assert.match(errorCard, /même information au même passage/);
  const reconcileCard = collectedItemCardMarkup(sampleItem(), {
    canReconcile: true,
    relationLabels: { supports: "Confirme", contradicts: "Contredit" },
    factOptions: [{ factId: "profession-1", label: "Profession · Maçon" }, { factId: "residence-2", label: "Résidence · Metz" }],
    documentLabels: { "doc-1": "Acte" }
  });
  assert.match(reconcileCard, /Conserver sans rattachement/);
  assert.match(reconcileCard, /Rapprochement généalogique/);
  assert.match(reconcileCard, /Profession · Maçon/);
  const neutral = collectedItemCardMarkup(sampleItem({
    reconciliation: { kind: "fact-attachment", factId: "profession-1", relation: null, scope: null }
  }), {
    canReconcile: true,
    relationLabels: { supports: "Confirme", mentions: "Mentionne" },
    factOptions: [{ factId: "profession-1", label: "Profession · Maçon" }],
    documentLabels: { "doc-1": "Acte" }
  });
  assert.match(neutral, /<option value="mentions" selected>Mentionne<\/option>/,
    "un rapprochement préparé ne confirme jamais le fait par défaut");
  const linked = sampleItem({ reconciliation: { kind: "fact-attachment", factId: "profession-1", relation: "supports", scope: "whole-fact" } });
  const linkedCard = collectedItemCardMarkup(linked, {
    canReconcile: true,
    relationLabels: { supports: "Confirme" },
    factOptions: [{ factId: "profession-1", label: "Profession · Maçon" }],
    documentLabels: { "doc-1": "Acte" }
  });
  assert.match(linkedCard, /Retirer le rattachement/);
  assert.match(linkedCard, /data-collected-unlink=/);
  const registered = sampleItem({ status: "registered" });
  const registeredCard = collectedItemCardMarkup(registered, { documentLabels: { "doc-1": "Acte" } });
  assert.doesNotMatch(registeredCard, /data-collected-remove=/, "une information enregistrée n'est plus retirable ici");
});

test("la liste affiche un état vide explicite et les cartes dans l'ordre", () => {
  assert.match(collectedItemsListMarkup({}), /Aucune information relevée/);
  const list = collectedItemsListMarkup({ items: [sampleItem({ id: "a" }), sampleItem({ id: "b" })], documentLabels: { "doc-1": "Acte" } });
  assert.equal([...list.matchAll(/data-collected-item=/g)].length, 2);
});

test("la section porte le titre, la numérotation et les hôtes de rendu", () => {
  const section = collectedSectionMarkup({ summaryHtml: "2 informations relevées", composerHtml: "<div>composer</div>", itemsHtml: "<div>items</div>" });
  assert.match(section, /Informations relevées/);
  assert.match(section, /data-collected-composer-host/);
  assert.match(section, /data-collected-items-list/);
  assert.match(section, /aria-labelledby="collectedSectionTitle"/);
});

test("le panneau de consultation documentaire reste compact et échappé", () => {
  const row = documentaryInfoRowMarkup({
    kindLabel: "Couleur des yeux", value: "Marron", originalValue: "occhi castani", dateLabel: "1931",
    subjectLabels: ["Carlo Rossi"], documentLabel: "Dossier militaire", comment: "Lecture à confirmer.", proofLabel: "Justificatif associé"
  });
  assert.match(row, /Marron/);
  assert.match(row, /Mention originale : occhi castani/, "la mention originale reste accessible à côté de la normalisation");
  assert.match(row, /Dossier militaire/);
  assert.match(row, /Commentaire : Lecture à confirmer/);
  const hostile = documentaryInfoRowMarkup({ kindLabel: "<b>x</b>", value: "" });
  assert.doesNotMatch(hostile, /<b>x<\/b>/);
  const linked = documentaryInfoRowMarkup({
    kindLabel: "Profession", value: "muratore",
    proofLabel: "Justificatif associé", proofAction: { proofId: "proof-1", documentId: "doc-1" }
  });
  assert.match(linked, /data-collected-proof-open="proof-1"/, "l'accès au justificatif lié passe par un lien explicite");
  assert.doesNotMatch(linked, /data-collected-proof-open=""/);
});

test("le contrôle d'exploitation expose les trois états sans transition automatique", () => {
  const control = exploitationControlMarkup({
    value: "in-progress",
    states: DOCUMENT_EXPLOITATION_STATES,
    labels: { "not-started": "Non exploité", "in-progress": "En cours d’exploitation", "exploited": "Exploité" }
  });
  assert.equal([...control.matchAll(/<option /g)].length, 3);
  assert.match(control, /selected>En cours/);
  const chip = exploitationChipMarkup({ label: "Non exploité" });
  assert.match(chip, /data-exploitation-chip/);
});
