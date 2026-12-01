import assert from "node:assert/strict";
import test from "node:test";
import {
  assertionMatchesPerson, createAssertionHead, createAssertionRevision,
  createDocumentaryAssertion
} from "../js/genealogy-assertions.js";

const base = {
  documentId: "doc-1",
  kind: "occupation",
  literalValue: "bracciante",
  subjects: [
    { personId: "person-1", role: "subject" },
    { personId: "person-2", role: "witness" },
    { personId: null, label: "un uomo non identificato", role: "mentioned", identification: "unidentified" }
  ],
  references: [
    { documentId: "doc-1", pageId: "page-1", passageId: "passage-1", transcriptionRevisionId: "trans-rev-1" },
    { documentId: "doc-1", pageId: "page-2", photographId: "photo-2" }
  ],
  eventDateInfo: { type: "year", year: 1901 },
  referenceDateInfo: { type: "about", year: 1902 },
  actDateInfo: { type: "exact", value: "1901-05-04" },
  collectionDateInfo: null,
  attestedPeriod: null,
  readingUncertainty: "partial",
  identificationUncertainty: "uncertain",
  interpretationUncertainty: "unknown"
};

test("une affirmation structurée conserve document, sujets multiples, rôles, références et temporalités séparées", () => {
  const assertion = createDocumentaryAssertion(base);
  assert.equal(assertion.documentId, "doc-1");
  assert.equal(assertion.sourceId, null);
  assert.deepEqual(assertion.subjectPersonIds, ["person-1", "person-2"]);
  assert.equal(assertion.subjects[1].role, "witness");
  assert.equal(assertion.subjects[2].identification, "unidentified");
  assert.equal(assertion.references.length, 2);
  assert.deepEqual(assertion.eventDateInfo, { type: "year", year: 1901 });
  assert.deepEqual(assertion.actDateInfo, { type: "exact", value: "1901-05-04" });
  assert.deepEqual(assertion.referenceDateInfo, { type: "about", year: 1902 });
  assert.equal(assertion.attestedPeriod, null, "une mention ponctuelle ne crée aucune période");
  assert.equal(assertion.readingUncertainty, "partial");
  assert.equal(assertion.identificationUncertainty, "uncertain");
  assert.equal(assertion.interpretationUncertainty, "unknown");
});

test("une affirmation libre ou sans personne identifiée est représentable", () => {
  const assertion = createDocumentaryAssertion({
    documentId: "doc-1", kind: "free-text", literalValue: "Texte libre",
    subjects: [{ personId: null, label: "nom illisible", identification: "uncertain", identificationUncertainty: "illegible" }]
  });
  assert.equal(assertion.subjectPersonIds.length, 0);
  assert.equal(assertion.literalValue, "Texte libre");
});

test("l'index personne est dérivé du snapshot et sert à retrouver tous les sujets identifiés", () => {
  const assertion = createDocumentaryAssertion(base);
  const head = createAssertionHead({
    id: "assertion-1", documentId: assertion.documentId, subjectPersonIds: assertion.subjectPersonIds,
    revisionId: "revision-1"
  });
  assert.equal(assertionMatchesPerson(head, "person-1"), true);
  assert.equal(assertionMatchesPerson(head, "person-2"), true);
  assert.equal(assertionMatchesPerson(head, "person-absent"), false);
  assert.throws(() => createAssertionHead({
    id: "assertion-1", documentId: assertion.documentId, subjectPersonIds: ["person-1", "person-1"],
    revisionId: "revision-1"
  }), /subjectPersonIds/);
});

test("une affirmation retirée conserve une tête versionnée et le même index de sujets", () => {
  const assertion = createDocumentaryAssertion(base);
  const head = createAssertionHead({
    id: "assertion-retiree", documentId: assertion.documentId,
    subjectPersonIds: assertion.subjectPersonIds, revisionId: "revision-retrait",
    version: 2, state: "retracted"
  });
  assert.equal(head.state, "retracted");
  assert.equal(head.version, 2);
  assert.equal(assertionMatchesPerson(head, "person-2"), true);
  assert.throws(() => createAssertionHead({
    id: "assertion-invalid", documentId: assertion.documentId,
    subjectPersonIds: assertion.subjectPersonIds, revisionId: "revision-invalide",
    state: "deleted"
  }), /état de tête/);
});

test("le passage cité exige une page et une révision de transcription exacte", () => {
  assert.throws(() => createDocumentaryAssertion({
    documentId: "doc-1", kind: "date",
    references: [{ passageId: "passage-1" }]
  }), /page et une révision/);
});

test("les listes sont bornées et chaque rôle ou incertitude est validé", () => {
  assert.throws(() => createDocumentaryAssertion({
    documentId: "doc-1", kind: "date",
    subjects: Array.from({ length: 21 }, (_, i) => ({ personId: `p-${i}` }))
  }), /au plus 20/);
  assert.throws(() => createDocumentaryAssertion({
    documentId: "doc-1", kind: "date", readingUncertainty: "guess"
  }), /readingUncertainty/);
  assert.throws(() => createDocumentaryAssertion({
    documentId: "doc-1", kind: "date", subjects: [{ personId: "p-1", role: "invented" }]
  }), /Rôle/);
});

test("révisions complètes valident la racine de l'historique", () => {
  const data = createDocumentaryAssertion(base);
  assert.equal(createAssertionRevision({
    id: "rev-1", assertionId: "assertion-1", revisionNumber: 1, data, eventId: "event-1"
  }).previousRevisionId, null);
  assert.throws(() => createAssertionRevision({
    id: "rev-2", assertionId: "assertion-1", revisionNumber: 2, data, eventId: "event-2"
  }), /première révision/);
});
