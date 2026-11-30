import assert from "node:assert/strict";
import test from "node:test";
import {
  FACT_LIMITS, FACT_SCHEMA_VERSION, createFactData, createFactHead, createFactRevision,
  describeFactChange, legacyProfessionAttestations, locateLegacyProfession,
  mergeProfessionViews, planLegacyProfessionConversion, professionEntryFingerprint,
  professionFactDataFromLegacyEntry, stableStringify
} from "../js/genealogy-facts.js";
import {
  PROOF_SCOPES, classifyDocumentaryDifference, createGenealogyProof, detachProofFromFact,
  normalizeProofScope, validateGenealogyProof, verifyProofReferences
} from "../js/genealogy-proofs.js";
import {
  computeProofReexaminationSignals, computeReexaminationSignals, createConclusionRevision,
  validateConclusionRevision
} from "../js/fact-conclusions.js";
import { createDocumentaryAssertion } from "../js/genealogy-assertions.js";

const PERSON = "person-d-1";

test("LOT 01-D 1 : création d'une profession autonome avec tête, révision et schéma", () => {
  const data = createFactData({
    factType: "profession",
    label: "cultivateur",
    dateInfo: { type: "between", from: 1900, to: 1920 },
    place: "Carmagnola"
  });
  assert.equal(data.schemaVersion, FACT_SCHEMA_VERSION);
  assert.deepEqual(data.dateInfo, { type: "between", from: 1900, to: 1920 });
  const head = createFactHead({
    id: "fact-1", subjectKind: "person", subjectId: PERSON, factType: "profession",
    revisionId: "fact-rev-1", version: 1
  });
  assert.equal(head.state, "active");
  assert.equal(head.legacyOrigin, null);
  assert.equal(head.version, 1);
  assert.equal(createFactHead({
    id: "fact-retracted", subjectKind: "person", subjectId: PERSON, factType: "profession",
    revisionId: "fact-retracted-rev-1", version: 1, state: "retracted"
  }).state, "retracted", "le retrait logique conserve la tête et l’historique du fait");
  assert.throws(() => createFactData({ factType: "profession", label: "  " }), /label/);
  assert.throws(() => createFactData({ factType: "residence", label: "Rome" }), /non pris en charge/);
  assert.throws(() => createFactHead({ id: "a/b", subjectKind: "person", subjectId: PERSON, factType: "profession", revisionId: "r" }), /slash/);
});

test("LOT 01-D 2 : la correction produit une révision complète liée, jamais un patch", () => {
  const first = createFactRevision({
    id: "fact-rev-1", factId: "fact-1", revisionNumber: 1,
    data: { factType: "profession", label: "cultivateur" }, eventId: "ev-1"
  });
  const second = createFactRevision({
    id: "fact-rev-2", factId: "fact-1", revisionNumber: 2, previousRevisionId: "fact-rev-1",
    data: { factType: "profession", label: "cultivateur", dateInfo: { type: "between", from: 1900, to: 1904 } },
    eventId: "ev-2"
  });
  assert.equal(first.previousRevisionId, null);
  assert.equal(second.previousRevisionId, "fact-rev-1");
  assert.equal(second.data.label, "cultivateur");
  assert.throws(() => createFactRevision({
    id: "fact-rev-9", factId: "fact-1", revisionNumber: 2, previousRevisionId: null,
    data: { factType: "profession", label: "X" }, eventId: "ev-9"
  }), /première révision/);
  assert.throws(() => createFactRevision({
    id: "fact-rev-9", factId: "fact-1", revisionNumber: 1, previousRevisionId: null,
    data: { factType: "profession", label: "X", extra: 1 }, eventId: "ev-9"
  }), /Champ de fait non reconnu/);
  assert.equal(describeFactChange({ factId: "fact-1", previousRevisionId: "fact-rev-1", revisionId: "fact-rev-2", reason: "Période corrigée" }).kind, "fact-revised");
  assert.throws(() => describeFactChange({ factId: "fact-1", previousRevisionId: "r", revisionId: "r" }), /n'a pas changé/);
});

test("LOT 01-D 5 : la transition identifie l'entrée sans fabriquer d'identité historique", () => {
  const entries = [
    { id: "profession-001", label: "Maçon", dateInfo: { type: "year", year: 1900 }, attestations: [{ id: "att-1" }] },
    { label: "Meunier", dateInfo: { type: "year", year: 1899 }, attestations: [{ id: "att-2" }] }
  ];
  const plan = planLegacyProfessionConversion({ personId: PERSON, entries, entryId: "profession-001" });
  assert.equal(plan.ok, true);
  assert.equal(plan.legacyOrigin.kind, "people.professions");
  assert.equal(plan.legacyOrigin.personId, PERSON);
  assert.equal(plan.legacyOrigin.entryId, "profession-001");
  assert.equal(plan.legacyOrigin.entryIndex, 0);
  assert.equal(plan.data.dateInfo.year, 1900);
  // L'entrée sans identifiant n'est convertible que si son occurrence est certaine.
  const anonymous = planLegacyProfessionConversion({ personId: PERSON, entries, entryIndex: 1 });
  assert.equal(anonymous.ok, true);
  assert.equal(anonymous.legacyOrigin.entryId, null);
  const missing = planLegacyProfessionConversion({ personId: PERSON, entries, entryId: "profession-inexistante" });
  assert.equal(missing.ok, false);
  assert.equal(missing.limit, "entry-missing");
  const duplicated = planLegacyProfessionConversion({
    personId: PERSON,
    entries: [{ label: "Meunier", dateInfo: { type: "year", year: 1899 } }, { label: "Meunier", dateInfo: { type: "year", year: 1899 } }],
    entryIndex: 0
  });
  assert.equal(duplicated.ok, false);
  assert.equal(duplicated.limit, "entry-not-unique");
  assert.equal(locateLegacyProfession(entries, { entryId: "profession-001" }).state, "found");
  assert.equal(locateLegacyProfession(entries, { entryId: "absente" }).state, "missing");
});

test("LOT 01-D 6-7 : lecture commune sans doublon et conservation des attestations historiques", () => {
  const legacyEntries = [
    { id: "profession-001", label: "Maçon", dateInfo: { type: "year", year: 1900 }, attestations: [{ id: "att-1", documentIds: ["doc-1"] }] },
    { id: "profession-002", label: "Meunier", attestations: [{ id: "att-2" }] }
  ];
  const plan = planLegacyProfessionConversion({ personId: PERSON, entries: legacyEntries, entryId: "profession-001" });
  const fact = {
    id: "fact-1", factType: "profession", subjectKind: "person", subjectId: PERSON,
    state: "active", version: 1, revisionId: "fact-rev-1", legacyOrigin: plan.legacyOrigin, data: plan.data
  };
  const merged = mergeProfessionViews({ legacyEntries, facts: [fact] });
  assert.equal(merged.entries.length, 2, "aucune représentation officielle dupliquée");
  const autonomous = merged.entries.filter(entry => entry.autonomous);
  const historical = merged.entries.filter(entry => !entry.autonomous);
  assert.equal(autonomous.length, 1);
  assert.equal(autonomous[0].label, "Maçon");
  assert.deepEqual(autonomous[0].attestations, [{ id: "att-1", documentIds: ["doc-1"] }], "les attestations historiques restent visibles");
  assert.equal(autonomous[0].editable, false, "la valeur officielle n'est plus éditée par l'ancien chemin");
  assert.deepEqual(historical.map(entry => entry.id), ["profession-002"], "l'entrée convertie n'est plus présentée comme officielle");
  assert.equal(merged.convertedLegacy.length, 1);
  assert.equal(merged.divergences.length, 0);
  assert.deepEqual(legacyProfessionAttestations({}), []);
  assert.equal(mergeProfessionViews({
    legacyEntries: [], facts: [{ ...fact, state: "retracted" }]
  }).entries.length, 0, "un fait retiré n’est plus présenté dans les professions actives");
  const afterRetraction = mergeProfessionViews({
    legacyEntries,
    facts: [{ ...fact, state: "retracted" }],
    factLinks: { "fact-1": "profession-001" }
  });
  assert.deepEqual(afterRetraction.entries.map(entry => entry.id), ["profession-002"],
    "le retrait d’un fait converti ne fait pas réapparaître sa valeur legacy comme profession officielle");

  const mutated = [{ id: "profession-001", label: "Autre métier", attestations: [] }];
  const diverged = mergeProfessionViews({ legacyEntries: mutated, facts: [fact] });
  assert.equal(diverged.divergences[0].reason, "legacy-entry-changed");
  assert.equal(diverged.entries.filter(entry => entry.autonomous).length, 1, "le fait reste la seule valeur officielle");
  assert.equal(diverged.entries.filter(entry => !entry.autonomous).length, 1);
});

test("LOT 01-D 6 : aucune période n'est déduite de mentions ponctuelles ni d'un millésime", () => {
  const punctual = professionFactDataFromLegacyEntry({ id: "p1", label: "Boulanger", year: 1904 });
  assert.deepEqual(punctual.dateInfo, { type: "year", year: 1904 }, "un millésime reste une année, jamais un jour ni une période");
  const withoutDate = professionFactDataFromLegacyEntry({ id: "p2", label: "Tisserand" });
  assert.equal(withoutDate.dateInfo, null);
  assert.equal(withoutDate.attributes !== undefined, true);
  const entries = [{ label: "A", year: 1904 }, { label: "A", year: 1912 }];
  const merged = mergeProfessionViews({ legacyEntries: entries, facts: [] });
  assert.equal(merged.entries.length, 2, "deux mentions ponctuelles restent deux entrées");
});

test("LOT 01-D 8 : l'empreinte d'une entrée ignore les attestations sans perdre son identité", () => {
  const base = { id: "profession-001", label: "Maçon", dateInfo: { type: "year", year: 1900 } };
  const withAttestation = { ...base, attestations: [{ id: "att-1" }, { id: "att-2" }] };
  assert.equal(professionEntryFingerprint(base), professionEntryFingerprint(withAttestation));
  assert.notEqual(professionEntryFingerprint(base), professionEntryFingerprint({ ...base, label: "Maçon qualifié" }));
  assert.equal(typeof stableStringify({ b: 1, a: 2 }), typeof "");
});

test("LOT 01-D 8 (modèle) : les bornes du schéma sont fermées", () => {
  assert.throws(() => createFactData({
    factType: "profession", label: "X",
    attributes: Object.fromEntries(Array.from({ length: FACT_LIMITS.attributes + 1 }, (_, i) => [`k${i}`, "v"]))
  }), /at most|16|attributes/i);
  assert.deepEqual(PROOF_SCOPES, [
    "whole-fact", "attribute", "punctual-mention", "attested-period", "partial", "indeterminate"
  ]);
});

test("LOT 01-D 9-11 : portées bornées, affirmation réutilisable et justificatifs indépendants", () => {
  const factId = "fact-cultivateur";
  const assertion = createDocumentaryAssertion({
    documentId: "doc-1", kind: "occupation", literalValue: "bracciante",
    subjects: [{ personId: PERSON, role: "subject" }],
    references: [{ documentId: "doc-1" }],
    referenceDateInfo: { type: "year", year: 1904 },
    attestedPeriod: null
  });
  const proof = createGenealogyProof({
    id: "proof-1", factId, factType: "profession", personIds: [PERSON], documentId: "doc-1",
    sourceValue: "bracciante", relation: "supports", interpretation: "Lecture de l'acte",
    assertionId: "assertion-1", assertionRevisionId: "assertion-rev-1", factRevisionId: "fact-rev-1",
    scope: "punctual-mention"
  });
  assert.equal(proof.scope, "punctual-mention");
  assert.equal(normalizeProofScope({}), "indeterminate");
  const reused = createGenealogyProof({
    id: "proof-2", factId: "fact-autre", factType: "profession", personIds: [PERSON], documentId: "doc-1",
    sourceValue: "bracciante", relation: "mentions", assertionId: "assertion-1",
    assertionRevisionId: "assertion-rev-1", scope: "partial"
  });
  assert.equal(reused.assertionId, proof.assertionId, "une affirmation sert plusieurs faits");
  assert.throws(() => createGenealogyProof({
    id: "proof-3", factId, factType: "profession", personIds: [PERSON], documentId: "doc-1",
    sourceValue: null, relation: "supports", assertionId: "assertion-1"
  }), /révision exacte/);
  assert.equal(assertion.subjectPersonIds[0], PERSON);
});

test("LOT 01-D 12 : justification ponctuelle sur une période officialisée 1900-1920", () => {
  const fact = createFactData({
    factType: "profession", label: "cultivateur", dateInfo: { type: "between", from: 1900, to: 1920 }
  });
  const build = (year) => {
    const assertion = createDocumentaryAssertion({
      documentId: `doc-${year}`, kind: "occupation", literalValue: "cultivateur",
      subjects: [{ personId: PERSON, role: "subject" }],
      references: [{ documentId: `doc-${year}` }],
      referenceDateInfo: { type: "year", year },
      attestedPeriod: null
    });
    const proof = createGenealogyProof({
      id: `proof-${year}`, factId: "fact-cultivateur", factType: "profession", personIds: [PERSON],
      documentId: `doc-${year}`, sourceValue: "cultivateur", relation: "supports",
      assertionId: `assertion-${year}`, assertionRevisionId: `assertion-rev-${year}`,
      factRevisionId: "fact-rev-1", scope: "punctual-mention"
    });
    return { assertion, proof };
  };
  const first = build(1904);
  const second = build(1912);

  assert.deepEqual(fact.dateInfo, { type: "between", from: 1900, to: 1920 }, "la période officialisée est conservée telle quelle");
  assert.equal(first.proof.scope, "punctual-mention");
  assert.equal(second.proof.scope, "punctual-mention");
  assert.notEqual(first.proof.assertionId, second.proof.assertionId, "deux justificatifs distincts");
  assert.equal(first.assertion.referenceDateInfo.year, 1904);
  assert.equal(second.assertion.referenceDateInfo.year, 1912);
  assert.equal(first.assertion.attestedPeriod, null);
  assert.equal(second.assertion.attestedPeriod, null);
  const covered = [first, second].filter(item => item.proof.scope === "whole-fact");
  assert.equal(covered.length, 0, "aucune des deux mentions ne démonte 1900-1920");
});

test("LOT 01-D 13 : une autre profession à une autre date n'est pas une contradiction", () => {
  const base = {
    factId: "fact-cultivateur", factType: "profession", personIds: [PERSON], documentId: "doc-1",
    sourceValue: "cultivateur", relation: "supports", referenceDateInfo: { type: "year", year: 1904 }
  };
  const otherPeriod = {
    factId: "fact-cultivateur", factType: "profession", personIds: [PERSON], documentId: "doc-2",
    sourceValue: "maçon", relation: "supports", referenceDateInfo: { type: "year", year: 1912 }
  };
  const samePeriodOtherValue = {
    ...otherPeriod, referenceDateInfo: { type: "year", year: 1904 }, relation: "contradicts"
  };
  assert.equal(classifyDocumentaryDifference({ left: base, right: otherPeriod }).kind, "different-context");
  assert.equal(classifyDocumentaryDifference({ left: base, right: otherPeriod }).contradiction, false);
  assert.equal(classifyDocumentaryDifference({ left: base, right: samePeriodOtherValue }).kind, "divergent-partial");
  const wholeLeft = { ...base, scope: "whole-fact", relation: "contradicts" };
  const wholeRight = { ...samePeriodOtherValue, scope: "whole-fact" };
  assert.equal(classifyDocumentaryDifference({ left: wholeLeft, right: wholeRight }).contradiction, true);
  assert.equal(classifyDocumentaryDifference({ left: base, right: { ...otherPeriod, factId: "autre-fait" } }).kind, "distinct-facts");
});

test("LOT 01-D 14 : le détachement crée une révision sans rien supprimer", () => {
  const proof = createGenealogyProof({
    id: "proof-detach", factId: "fact-cultivateur", factType: "profession", personIds: [PERSON],
    documentId: "doc-1", pageId: "page-1", passageId: "passage-1", transcriptionRevisionId: "trans-rev-1",
    sourceValue: "bracciante", relation: "supports", assertionId: "assertion-1",
    assertionRevisionId: "assertion-rev-1", factRevisionId: "fact-rev-1", scope: "attribute"
  });
  const detached = detachProofFromFact(proof, { reason: "Le fait a été corrigé", actorUid: "uid-1" });
  assert.equal(detached.linkState, "detached");
  assert.equal(detached.detachment.reason, "Le fait a été corrigé");
  assert.equal(detached.assertionId, "assertion-1", "l'affirmation documentaire est conservée");
  assert.equal(detached.documentId, "doc-1", "le document d'origine est conservé");
  assert.equal(detached.factId, "fact-cultivateur", "la correspondance historique est conservée");
  assert.equal(validateGenealogyProof(detached).valid, true);
  assert.equal(proof.linkState, "attached", "la version d'origine reste intacte");
  assert.throws(() => detachProofFromFact(detached, { reason: "Encore" }), /déjà détaché/);
  const check = verifyProofReferences(detached, {
    facts: [{ id: "fact-cultivateur", factType: "profession", subjectId: PERSON }],
    factRevisions: [{ id: "fact-rev-1", objectId: "fact-cultivateur" }],
    assertions: [{ id: "assertion-1" }],
    assertionRevisions: [{ id: "assertion-rev-1", objectId: "assertion-1" }]
  });
  assert.equal(check.checks.factRevision, "valid");
  assert.equal(check.checks.assertionRevision, "valid");
  const broken = verifyProofReferences({ ...detached, factRevisionId: "fact-rev-autre" }, {
    facts: [{ id: "fact-cultivateur", factType: "profession", subjectId: PERSON }],
    factRevisions: [{ id: "fact-rev-autre", objectId: "autre-fait" }]
  });
  assert.equal(broken.checks.factRevision, "mismatch");
  const wrongSubject = verifyProofReferences({ ...detached, personIds: ["autre-personne"] }, {
    facts: [{ id: "fact-cultivateur", factType: "profession", subjectId: PERSON }]
  });
  assert.equal(wrongSubject.checks.fact, "mismatch");
});

test("LOT 01-D 15-17 : conclusions référencées exactement et réexamen calculé", () => {
  const revision = createConclusionRevision({
    id: "conclusion-rev-1", conclusionId: "conclusion-1", factId: "fact-cultivateur",
    factType: "profession", subjectKind: "person", subjectId: PERSON, status: "provisional",
    justification: "Deux actes indépendants", reason: "Premier examen", actorRole: "admin",
    examinedProofIds: ["proof-1", "proof-2"],
    decisiveProofIds: ["proof-1"],
    factRevisionId: "fact-rev-1",
    examinedProofRevisions: [
      { proofId: "proof-1", revisionId: "proof-rev-1" },
      { proofId: "proof-2", revisionId: "proof-rev-2" }
    ],
    examinedAssertionRevisions: [{ assertionId: "assertion-1", revisionId: "assertion-rev-1" }]
  });
  assert.equal(revision.factRevisionId, "fact-rev-1");
  assert.equal(validateConclusionRevision(revision).valid, true);

  const stable = computeReexaminationSignals({
    conclusionRevision: revision,
    currentFactRevisionId: "fact-rev-1",
    currentProofRevisionIds: new Map([["proof-1", "proof-rev-1"], ["proof-2", "proof-rev-2"]]),
    currentAssertionRevisionIds: new Map([["assertion-1", "assertion-rev-1"]]),
    proofStates: new Map([["proof-1", "attached"], ["proof-2", "attached"]])
  });
  assert.equal(stable.requiresReexamination, false);

  const revised = computeReexaminationSignals({
    conclusionRevision: revision,
    currentFactRevisionId: "fact-rev-3",
    currentProofRevisionIds: new Map([["proof-1", "proof-rev-9"]]),
    currentAssertionRevisionIds: new Map([["assertion-1", "assertion-rev-4"]]),
    proofStates: new Map([["proof-2", "detached"]])
  });
  assert.equal(revised.requiresReexamination, true);
  assert.deepEqual(revised.reasons.map(reason => reason.kind).sort(),
    ["assertion-revised", "fact-revised", "proof-detached", "proof-revised"]);
  assert.equal(revision.examinedProofRevisions[0].revisionId, "proof-rev-1",
    "les références historiques exactes sont conservées");

  const conclusionSignal = computeProofReexaminationSignals({
    proof: { id: "proof-1", factId: "fact-cultivateur", factRevisionId: "fact-rev-1", assertionId: "assertion-1", assertionRevisionId: "assertion-rev-1", linkState: "attached", technicalStatus: "active" },
    currentFactRevisionId: "fact-rev-2"
  });
  assert.equal(conclusionSignal.requiresReexamination, true);
  assert.equal(conclusionSignal.reasons[0].kind, "fact-revised");
});

test("LOT 01-D 17 : une conclusion historique sans référence autonome reste lisible", () => {
  const historical = {
    id: "conclusion-rev-ancien", conclusionId: "conclusion-ancien", factId: "fact-identity-legacy",
    factType: "profession", subject: { kind: "person", id: PERSON },
    previousRevisionId: null, status: "established", retainedValue: "cultivateur",
    justification: "Examen historique", examinedProofIds: ["proof-ancien"],
    decisiveProofIds: ["proof-ancien"], contradictoryProofIds: [], excludedProofs: [], authorUid: "uid-ancien",
    createdAt: "2024-01-01T00:00:00.000Z", reason: "Premier examen"
  };
  assert.equal(validateConclusionRevision(historical).valid, true);
  const signal = computeReexaminationSignals({ conclusionRevision: historical, currentFactRevisionId: null });
  assert.equal(signal.requiresReexamination, false);
  assert.throws(() => createConclusionRevision({
    id: "r", conclusionId: "c", factId: "f", factType: "profession", subjectKind: "person",
    subjectId: PERSON, status: "provisional", justification: "x", reason: "y", actorRole: "member"
  }), /administrateurs/);
  assert.throws(() => createConclusionRevision({
    id: "r", conclusionId: "c", factId: "f", factType: "profession", subjectKind: "person",
    subjectId: PERSON, status: "provisional", justification: "x", reason: "y", actorRole: "admin",
    examinedProofIds: ["proof-1"], factRevisionId: "fact-rev-1",
    examinedProofRevisions: [{ proofId: "proof-9", revisionId: "proof-rev-9" }]
  }), /examinées/);
  assert.throws(() => createConclusionRevision({
    id: "r", conclusionId: "c", factId: "f", factType: "profession", subjectKind: "person",
    subjectId: PERSON, status: "provisional", justification: "x", reason: "y", actorRole: "admin",
    examinedProofIds: ["proof-1"], examinedProofRevisions: [{ proofId: "proof-1", revisionId: " " }]
  }), /révision exacte/);
});

test("LOT 01-D 18 : les attestations historiques sont lues sans réécriture", () => {
  const entry = { id: "profession-1", label: "Cultivateur", attestations: [{ id: "att-1", comment: "mention" }] };
  const copy = structuredClone(entry);
  planLegacyProfessionConversion({ personId: PERSON, entries: [entry], entryId: "profession-1" });
  mergeProfessionViews({ legacyEntries: [entry], facts: [] });
  assert.deepEqual(entry, copy, "aucune mutation des données historiques");
});
