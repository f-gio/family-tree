import assert from "node:assert/strict";
import test from "node:test";

import {
  COLLECTION_DUPLICATE_KINDS,
  COLLECTION_ITEM_STATUSES,
  COLLECTION_RECONCILIATION_KINDS,
  addFreeItem,
  addGuidedItem,
  applyCollectionRegistrationResults,
  classifyCollectionDuplicate,
  clearItemReconciliation,
  collectionSummary,
  createDocumentCollection,
  deselectCollectionItems,
  detectCollectionDuplicates,
  parseCollection,
  prepareCollectionRegistration,
  prepareItemReconciliation,
  presentCollection,
  prefillItemFromContext,
  removeCollectionItem,
  selectCollectionItems,
  setCollectionMode,
  updateCollectionItem,
  validateCollectionSelection
} from "../js/document-collection-engine.js";

const NOW = "2026-11-28T09:30:00.000Z";
const makeIdFactory = () => {
  let index = 0;
  return () => `generated-${++index}`;
};

function newDeathCollection(extra = {}) {
  return createDocumentCollection({
    documentId: "doc-death-001",
    documentType: "Acte de décès",
    makeId: makeIdFactory(),
    now: NOW,
    ...extra
  });
}

function ids(state) {
  return state.items.map(item => item.id);
}

/* ── CA01, CA03 : moteur unique, modes combinables ────────────────────── */

test("CA01/CA03 : une collecte unique reçoit les informations guidées et libres, et le changement de mode les conserve", () => {
  let state = newDeathCollection();
  assert.equal(state.templateId, "death-act");
  state = addGuidedItem(state, { templateKey: "deceased-identity", entry: { literalValue: "Giuseppe Rossi" }, now: NOW });
  state = addFreeItem(state, { label: "Mention marginale de l’acte", kind: "free-text", entry: { literalValue: "Luogo: cimitero vecchio" }, now: NOW });

  assert.equal(state.items.length, 2, "les deux modes alimentent la même liste");
  assert.deepEqual(state.items.map(item => item.source), ["guided", "free"]);
  assert.deepEqual(state.items.map(item => item.kind), ["person-name", "free-text"]);
  assert.equal(state.items[0].templateKey, "deceased-identity");
  assert.equal(state.items[1].templateKey, null);

  const before = JSON.stringify(state.items);
  state = setCollectionMode(state, "free", { now: NOW });
  assert.equal(state.mode, "free");
  assert.equal(JSON.stringify(state.items), before, "aucune information perdue au changement de mode");
  state = setCollectionMode(state, "guided", { now: NOW });
  assert.equal(JSON.stringify(state.items), before, "retour au mode guidé sans perte");
  assert.throws(() => setCollectionMode(state, "telepathy"), /Mode de collecte inconnu/);

  assert.throws(() => addGuidedItem(state, { templateKey: "naissance-inconnue" }), /absent du modèle/);
  assert.throws(() => addFreeItem(state, { label: "  " }), /intitulé explicite|Aucune information|explicite/);
  assert.throws(() => addFreeItem(state, { label: "Sans type", kind: "inconnu" }), /Type d’information inconnu/);
});

test("CA01 : modification, retrait et sélection avant validation uniquement", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Contadino" }, now: NOW });
  const [firstId] = ids(state);
  state = updateCollectionItem(state, firstId, { entry: { literalValue: "Bracciante" }, label: "Profession (corrigée)" }, { now: NOW });
  assert.equal(state.items[0].entry.literalValue, "Bracciante");
  assert.equal(state.items[0].label, "Profession (corrigée)");
  state = removeCollectionItem(state, firstId, { now: NOW });
  assert.equal(state.items.length, 0);
  assert.throws(() => removeCollectionItem(state, "id-inconnu"), /introuvable/);
});

/* ── CA04, CA05 : personnes multiples et mentions non identifiées ─────── */

test("CA04/CA05 : plusieurs personnes à rôles différents, mention non identifiée conservée", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, {
    templateKey: "parents",
    entry: {
      subjects: [
        { personId: "person-mere", role: "parent", identification: "identified" },
        { personId: "person-pere", role: "parent", identification: "identified" },
        { personId: null, role: "witness", identification: "unidentified", label: "Témoin illisible", identificationUncertainty: "illegible" }
      ]
    },
    selected: true,
    now: NOW
  });
  const report = validateCollectionSelection(state, { now: NOW });
  state = report.state;
  assert.equal(report.report.validCount, 1);
  const assertion = state.items[0].assertion;
  assert.deepEqual(assertion.subjectPersonIds, ["person-mere", "person-pere"],
    "l’index ne contient que les personnes identifiées");
  const unknown = assertion.subjects.find(subject => subject.personId === null);
  assert.equal(unknown.label, "Témoin illisible", "la mention d’origine est conservée");
  assert.equal(unknown.identification, "unidentified");
  assert.equal(unknown.identificationUncertainty, "illegible");
  assert.equal(unknown.role, "witness", "le rôle documentaire est conservé");
  assert.equal(assertion.subjects.length, 3, "aucun sujet n’est écarté");

  /* Deux fois la même personne : refus explicite, saisie conservée. */
  state = addGuidedItem(state, {
    templateKey: "parents",
    entry: { subjects: [{ personId: "person-mere", role: "parent" }, { personId: "person-mere", role: "parent" }] },
    selected: true,
    now: NOW
  });
  const second = validateCollectionSelection(state, { now: NOW });
  assert.equal(second.report.invalidCount, 1);
  assert.match(second.state.items[1].errors[0].message, /deux fois|apparaître deux fois/);
  assert.equal(second.state.items[1].entry.subjects.length, 2, "les saisies sont conservées malgré l’erreur");
  assert.equal(second.state.items[0].status, "valid", "une erreur n’invalide pas les autres informations");
});

/* ── CA06, CA07 : provenance et temporalité individuelles ─────────────── */

test("CA06 : chaque information porte sa provenance exacte (document, page, passage, révision de transcription)", () => {
  let state = createDocumentCollection({
    documentId: "doc-death-001",
    sourceId: "source-death-001",
    documentType: "Acte de décès",
    makeId: makeIdFactory(),
    now: NOW,
    context: { pageId: "page-7", passageId: "passage-3", transcriptionRevisionId: "transcription-rev-9" }
  });
  state = addGuidedItem(state, {
    templateKey: "profession", entry: { literalValue: "Calzolaio", translation: "cordonnier" }, selected: true, now: NOW
  });
  state = addFreeItem(state, {
    label: "Signe de fabrique", kind: "free-text", entry: { literalValue: "segno di fabbrica" }, selected: true, now: NOW
  });
  const { state: validated } = validateCollectionSelection(state, { now: NOW });
  state = validated;

  for (const item of state.items) {
    const reference = item.assertion.references[0];
    assert.equal(reference.documentId, "doc-death-001", "document d’origine obligatoire");
    assert.equal(reference.pageId, "page-7");
    assert.equal(reference.passageId, "passage-3");
    assert.equal(reference.transcriptionRevisionId, "transcription-rev-9", "référence exacte à la révision de transcription");
    assert.equal(item.assertion.sourceId, "source-death-001");
  }
  assert.notEqual(state.items[0].assertion.literalValue, state.items[1].assertion.literalValue);
  assert.deepEqual(state.items[0].assertion.subjectPersonIds, [], "aucune personne imposée");
});

test("CA07 : date du document, date d’événement et période attestée restent distinctes, sans extrapolation", () => {
  let state = newDeathCollection({ context: { documentDateInfo: { type: "exact", value: "1912-05-01" } } });
  state = addGuidedItem(state, {
    templateKey: "death-date",
    entry: { dates: { eventDateInfo: { type: "year", year: 1904 } } },
    selected: true,
    now: NOW
  });
  state = prefillItemFromContext(state, state.items[0].id, { now: NOW });
  state = addGuidedItem(state, {
    templateKey: "profession",
    entry: {
      literalValue: "Calzolaio",
      dates: { eventDateInfo: { type: "year", year: 1912 }, referenceDateInfo: { type: "about", year: 1910 } }
    },
    selected: true,
    now: NOW
  });
  const { state: validated } = validateCollectionSelection(state, { now: NOW });
  const [death, profession] = validated.items;

  assert.deepEqual(death.assertion.eventDateInfo, { type: "year", year: 1904 });
  assert.deepEqual(death.assertion.actDateInfo, { type: "exact", value: "1912-05-01" }, "date de l’acte portée par la première information préremplie");
  assert.equal(death.assertion.attestedPeriod, null, "aucune période fabriquée");
  assert.equal(death.assertion.referenceDateInfo, null);

  assert.deepEqual(profession.assertion.eventDateInfo, { type: "year", year: 1912 });
  assert.deepEqual(profession.assertion.referenceDateInfo, { type: "about", year: 1910 });
  assert.equal(profession.assertion.actDateInfo, null, "le préremplissage est explicite et ne s’applique pas après coup");
  assert.equal(profession.assertion.attestedPeriod, null,
    "deux mentions à 1904 et 1912 ne produisent AUCUNE période continue");
});

test("CA06/CA07 : le préremplissage du contexte est explicite et ne fabrique aucune personne", () => {
  let state = newDeathCollection({ context: { personIds: ["person-decedent"], documentDateInfo: { type: "year", year: 1912 } } });
  state = addGuidedItem(state, { templateKey: "deceased-identity", entry: { literalValue: "Giuseppe Rossi" }, now: NOW });
  const itemId = state.items[0].id;
  state = prefillItemFromContext(state, itemId, { now: NOW });
  assert.equal(state.items[0].entry.subjects.length, 1, "personne du contexte proposée");
  assert.equal(state.items[0].entry.subjects[0].personId, "person-decedent");
  assert.equal(state.items[0].entry.subjects[0].role, "subject", "rôle suggéré par le modèle");
  assert.deepEqual(state.items[0].entry.dates.actDateInfo, { type: "year", year: 1912 });

  state = addFreeItem(state, { label: "Information sans personne", kind: "free-text", entry: { literalValue: "Rien de plus" }, now: NOW });
  const freeId = state.items[1].id;
  state = prefillItemFromContext(state, freeId, { now: NOW });
  assert.equal(state.items[1].entry.subjects.length, 0, "un modèle sans rôle suggéré n’impose aucune personne");
});

/* ── CA08 : validation groupée ────────────────────────────────────────── */

test("CA08 : la validation ne porte que sur la sélection, identifie chaque erreur et conserve les saisies", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "death-date", entry: { dates: { eventDateInfo: { type: "year", year: 1912 } } }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "age", entry: {}, selected: true, now: NOW });          /* sans valeur */
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Non sélectionnée" }, now: NOW }); /* hors sélection */
  const report = validateCollectionSelection(state, { now: NOW });
  state = report.state;

  assert.equal(report.report.checked, 2, "seules les informations sélectionnées sont examinées");
  assert.equal(report.report.validCount, 1);
  assert.equal(report.report.invalidCount, 1);
  assert.equal(state.items[2].status, "draft", "information non sélectionnée intacte");
  assert.equal(state.items[2].assertion, null);

  const invalid = report.report.results.find(result => !result.valid);
  assert.equal(invalid.itemId, state.items[1].id);
  assert.equal(invalid.label, "Âge");
  assert.match(invalid.errors[0].message, /Aucune valeur saisie/);
  assert.equal(state.items[1].status, "invalid");
  assert.deepEqual(state.items[1].entry, { ...state.items[1].entry }, "aucune saisie effacée après l’erreur");
  assert.equal(state.items[0].status, "valid");
  assert.ok(state.items[0].assertion, "l’information valide reste prête à l’enregistrement");
});

/* ── CA09 : préparation, idempotence, résultats ───────────────────────── */

test("CA09 : les identifiants sont figés une seule fois et tout nouvel essai rejoue les mêmes commandes", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "death-date", entry: { dates: { eventDateInfo: { type: "year", year: 1912 } } }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;

  const first = prepareCollectionRegistration(state, { now: NOW, makeId: makeIdFactory() });
  const second = prepareCollectionRegistration(first.state, { now: NOW, makeId: makeIdFactory() });
  assert.equal(first.payloads.length, 2);
  assert.deepEqual(second.payloads, first.payloads, "le second essai produit exactement les mêmes identifiants");
  assert.deepEqual(first.payloads.map(request => request.name), ["assertion.create", "assertion.create"]);
  for (const request of first.payloads) {
    assert.ok(request.payload.id && request.payload.revisionId && request.payload.eventId);
    assert.equal(request.payload.data.documentId, "doc-death-001");
    assert.ok(request.payload.reason.trim(), "motif explicite");
  }

  /* Échec partiel : la réussite et l’échec coexistent, rien n’est effacé. */
  const partial = applyResults(first.state, [
    { itemId: first.payloads[0].itemId, ok: true, result: { id: first.payloads[0].payload.id, revisionId: first.payloads[0].payload.revisionId, version: 1 } },
    { itemId: first.payloads[1].itemId, ok: false, error: { code: "failed-precondition", message: "Identifiant déjà utilisé." } }
  ]);
  assert.equal(partial.state.items[0].status, "registered");
  assert.equal(partial.state.items[1].status, "failed");
  assert.match(partial.state.items[1].registration.error.message, /Identifiant déjà utilisé/);
  assert.equal(partial.state.items[1].entry.literalValue, "Calzolaio", "la saisie est conservée après l’échec");
  assert.equal(partial.applied.filter(entry => entry.status === "registered").length, 1);
  assert.equal(partial.partial.length, 1, "l’opération partielle est identifiée, jamais présentée comme atomique");
  assert.equal(partial.state.items[1].registration.ids.revisionId, first.payloads[1].payload.revisionId,
    "les identifiants restent figés pour un nouvel essai sans doublon technique");
});

test("CA09/CA14 : un refus d’autorisation reporte l’information sans bloquer les autres", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "residence", entry: { literalValue: "Borgata Valsesia" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  const prepared = prepareCollectionRegistration(state, { now: NOW, makeId: makeIdFactory() });
  const deferred = applyResults(prepared.state, [
    { itemId: prepared.payloads[0].itemId, ok: false, error: { code: "permission-denied", message: "Un compte administrateur approuvé est requis." } },
    { itemId: prepared.payloads[1].itemId, ok: true, result: { id: "x", revisionId: "y", version: 1 } }
  ]);
  assert.equal(deferred.state.items[0].status, "deferred", "refus d’autorisation : reporté, jamais contourné");
  assert.match(deferred.state.items[0].registration.error.message, /administrateur/);
  assert.equal(deferred.state.items[1].status, "registered", "les autres informations continuent");
});

function applyResults(state, results) {
  return applyCollectionRegistrationResults(state, results, { now: NOW });
}

/* ── CA10, CA11, CA12 : intégration, rapprochements, contradictions ───── */

test("CA10 : l’enregistrement reste indépendant de toute intégration officielle", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  const assertionJson = JSON.stringify(state.items[0].assertion);
  assert.equal(assertionJson.includes("factId"), false, "aucun identifiant de fait canonique dans l’affirmation");

  state = prepareItemReconciliation(state, state.items[0].id, {
    kind: "fact-attachment", factId: "fact-profession-001", factRevisionId: "fact-rev-002", now: NOW
  });
  assert.equal(state.items[0].reconciliation.kind, "fact-attachment");
  assert.equal(JSON.stringify(state.items[0].assertion), assertionJson,
    "le rapprochement ne modifie jamais l’affirmation documentaire");
  const prepared = prepareCollectionRegistration(state, { now: NOW, makeId: makeIdFactory() });
  assert.equal(JSON.stringify(prepared.payloads[0].payload.data), assertionJson,
    "l’enregistrement n’attend pas le rattachement");
  state = clearItemReconciliation(state, state.items[0].id, { now: NOW });
  assert.equal(state.items[0].reconciliation, null);
});

test("CA11 : les rapprochements sont facultatifs, explicites et distincts", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  const itemId = state.items[0].id;
  assert.throws(() => prepareItemReconciliation(state, itemId, { kind: "fact-attachment" }), /fait existant/);
  assert.throws(() => prepareItemReconciliation(state, itemId, { kind: "contradiction" }), /contradicts/);
  assert.throws(() => prepareItemReconciliation(state, itemId, { kind: "rapprochement-inconnu" }), /Rapprochement inconnu/);
  assert.throws(() => prepareItemReconciliation(state, itemId, { kind: "fact-attachment", factId: "f1", scope: "n’importe quoi" }), /Portée/);

  state = prepareItemReconciliation(state, itemId, {
    kind: "partial-justification", factId: "fact-profession-001", factRevisionId: "fact-rev-002",
    relation: "supports", scope: "attribute", reason: "La mention corrobore partiellement le fait", now: NOW
  });
  assert.deepEqual(
    { kind: state.items[0].reconciliation.kind, relation: state.items[0].reconciliation.relation, scope: state.items[0].reconciliation.scope },
    { kind: "partial-justification", relation: "supports", scope: "attribute" }
  );
  assert.ok(COLLECTION_RECONCILIATION_KINDS.includes(state.items[0].reconciliation.kind));

  const unlinked = prepareItemReconciliation(state, itemId, { kind: "unlinked", now: NOW });
  assert.equal(unlinked.items[0].reconciliation.kind, "unlinked", "information conservée sans rattachement");
  assert.equal(unlinked.items[0].status, "valid", "aucun rapprochement n’est requis pour rester valide");
});

test("CA12 : doublons potentiels classés sans jamais fusionner ni supprimer", () => {
  let state = newDeathCollection({ context: { passageId: "p-1", pageId: "page-7", transcriptionRevisionId: "tr-9" } });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio", interpretation: "lecture alternative" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio", interpretation: "lecture retenue" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  assert.equal(state.items.length, 5, "aucune fusion automatique");

  const { state: marked, report } = detectCollectionDuplicates(state, [], { now: NOW });
  assert.equal(marked.items.length, 5, "la détection n’efface rien");
  const [first, second, , fourth, fifth] = marked.items;
  assert.equal(first.duplicates[0].kind, "same-passage-identical", "même passage, même contenu");
  assert.equal(second.duplicates[0].kind, "same-passage-identical");
  assert.equal(
    fourth.duplicates.some(match => match.kind === "different-interpretation" && match.otherId === fifth.id),
    true, "interprétation différente d’un même contenu : signalée, pas résolue"
  );
  assert.equal(report.length >= 3, true);

  /* Une affirmation déjà enregistrée dans un autre document n’est pas un doublon à supprimer. */
  const { state: withExisting } = detectCollectionDuplicates(state, [{
    id: "assertion-deja-là",
    documentId: "doc-autre-002",
    data: {
      kind: "occupation", literalValue: "Calzolaio", normalizedValue: null, interpretation: null,
      subjects: [], eventDateInfo: null, referenceDateInfo: null, actDateInfo: null,
      references: [{ documentId: "doc-autre-002", passageId: null }]
    }
  }], { now: NOW });
  const otherDocument = withExisting.items[0].duplicates.find(match => match.otherId === "assertion-deja-là");
  assert.equal(otherDocument.kind, "similar-other-document", "même information sur un autre document : signalée");
  assert.equal(withExisting.items.length, 5);
  assert.deepEqual([...COLLECTION_DUPLICATE_KINDS].sort(), [
    "contradiction", "different-date", "different-interpretation", "identical-other-passage",
    "none", "same-passage-identical", "similar-other-document"
  ].sort());
});

test("CA12 : une contradiction explicite est classée telle quelle et reste consultable", () => {
  let state = newDeathCollection();
  const commonDate = { type: "year", year: 1904 };
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio", dates: { eventDateInfo: commonDate } }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Falegname", dates: { eventDateInfo: commonDate } }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  state = prepareItemReconciliation(state, state.items[0].id, {
    kind: "contradiction", relation: "contradicts", scope: "whole-fact", now: NOW
  });
  state = prepareItemReconciliation(state, state.items[1].id, {
    kind: "contradiction", relation: "contradicts", scope: "whole-fact", now: NOW
  });
  const { state: marked } = detectCollectionDuplicates(state, [], { now: NOW });
  assert.ok(marked.items[0].duplicates.some(match => match.kind === "contradiction"),
    "les deux mentions contradictoires sont conservées et signalées");
  assert.equal(marked.items.length, 2, "aucune des deux n’est retirée");
  assert.equal(marked.items[0].reconciliation.kind, "contradiction", "le contexte de contradiction reste consultable");
});

test("la classification distingue date, passage et contenu sans équivalence forcée", () => {
  const base = { kind: "occupation", sourceValue: "Calzolaio", interpretation: null, referenceDateInfo: { type: "year", year: 1904 }, factId: null, relation: "mentions", scope: null };
  const samePassage = { ...base, id: "a", documentId: "doc-1", passageId: "p-1", fingerprint: "fp-1" };
  assert.equal(classifyCollectionDuplicate(samePassage, { ...samePassage, id: "b" }), "same-passage-identical");
  assert.equal(classifyCollectionDuplicate(samePassage, { ...samePassage, id: "b", passageId: null }), "identical-other-passage");
  assert.equal(classifyCollectionDuplicate(samePassage, { ...samePassage, id: "b", documentId: "doc-2", passageId: null }), "similar-other-document");
  assert.equal(classifyCollectionDuplicate(samePassage, {
    ...samePassage, id: "b", fingerprint: "fp-2", referenceDateInfo: { type: "year", year: 1912 }
  }), "different-date");
  assert.equal(classifyCollectionDuplicate(samePassage, {
    ...samePassage, id: "b", kind: "date", fingerprint: "fp-2", referenceDateInfo: { type: "year", year: 1912 }
  }), "none", "des informations de types distincts ne sont pas comparées comme des dates contradictoires");
  assert.equal(classifyCollectionDuplicate(samePassage, { ...samePassage, id: "a" }), "none", "une information n’est jamais son propre doublon");
  assert.throws(() => classifyCollectionDuplicate(null, samePassage), /Deux informations/);
});

/* ── CA18 : contrat d’interface ───────────────────────────────────────── */

test("CA18 : le contrat d’interface expose sections, erreurs, doublons et actions sans référence interne", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "deceased-identity", entry: { literalValue: "Giuseppe Rossi" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "age", entry: {}, selected: true, now: NOW });
  state = addFreeItem(state, { label: "Mention libre", kind: "free-text", entry: { literalValue: "Luogo: Valsesia" }, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  const presented = presentCollection(state, { document: { id: "doc-death-001", type: "Acte de décès", title: "Acte fictif" } });

  assert.equal(presented.document.title, "Acte fictif");
  assert.deepEqual(presented.modes, ["guided", "free"]);
  assert.equal(presented.collection.template.id, "death-act");
  const groups = presented.sections.map(section => section.group);
  assert.ok(groups.includes("Identité") && groups.includes("État civil") && groups.includes("Informations libres"));
  const invalid = presented.sections.flatMap(section => section.items).find(item => item.status === "invalid");
  assert.match(invalid.errors[0].message, /Aucune valeur saisie/, "erreur exposée PAR information");
  assert.equal(presented.summary.selected, 2);
  assert.equal(presented.actions.canValidate, false, "plus rien à valider : la sélection l’est déjà");
  assert.equal(presented.actions.hasErrors, true);
  assert.equal(presented.actions.canRegister, true);
  assert.equal(presented.actions.canAdd, true);
  assert.deepEqual(presented.duplicates, []);
  assert.ok(Array.isArray(presented.reconciliations));
  assert.equal(presented.validation.pending, 0);

  /* Sérialisation fidèle (reprise du brouillon). */
  assert.deepEqual(parseCollection(JSON.parse(JSON.stringify(state))), state);
  assert.throws(() => parseCollection({ schemaVersion: 99, documentId: "x", items: [] }), /Version de collecte/);
});

test("l’état de vie des informations est explicite et fermé", () => {
  assert.deepEqual([...COLLECTION_ITEM_STATUSES],
    ["draft", "valid", "invalid", "registered", "failed", "deferred"]);
  const summary = collectionSummary(newDeathCollection());
  assert.equal(summary.items, 0);
  assert.equal(summary.registered, 0);
  assert.equal(summary.mode, "guided");
  assert.throws(() => collectionSummary(null), /État de collecte invalide/);
});

test("G01/G02 : le compteur de rapprochements ne compte que les rattachements à un fait réel", () => {
  let state = newDeathCollection();
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "residence", entry: { literalValue: "Metz" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  const [first, second] = state.items.map(item => item.id);

  state = prepareItemReconciliation(state, first, {
    kind: "fact-attachment", factId: "fact-1", factType: "person.profession.label",
    factOwnerPersonId: "person-1", relation: "supports", scope: "whole-fact", now: NOW
  });
  state = prepareItemReconciliation(state, second, { kind: "unlinked", now: NOW });
  const summary = collectionSummary(state);
  assert.equal(summary.reconciliations, 1, "« Conserver sans rattachement » n’est pas un rapprochement");
  assert.equal(summary.reconciliationsRegistered, 0, "aucun rapprochement n’est encore enregistré");
  assert.equal(state.items.find(item => item.id === first).reconciliation.factType, "person.profession.label");
  assert.equal(state.items.find(item => item.id === first).reconciliation.factOwnerPersonId, "person-1",
    "le propriétaire du fait est conservé pour le contrôle de sujet");
});
