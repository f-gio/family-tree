import assert from "node:assert/strict";
import test from "node:test";

import {
  DOCUMENT_EXPLOITATION_LABELS,
  DOCUMENT_EXPLOITATION_STATES,
  buildExploitationUpdate,
  createDocumentCollectionStore,
  createExploitationState,
  describeCollectionFailure,
  readExploitationState
} from "../js/document-collection-store.js";
import {
  addGuidedItem,
  createDocumentCollection,
  detectCollectionDuplicates,
  prepareItemReconciliation,
  validateCollectionSelection
} from "../js/document-collection-engine.js";
import { PROPOSAL_TYPES } from "../js/genealogy-collaboration.js";

const NOW = "2026-11-28T11:00:00.000Z";
const makeIdFactory = () => {
  let index = 0;
  return () => `generated-${++index}`;
};

function seededCollection() {
  let state = createDocumentCollection({
    documentId: "doc-death-001", documentType: "Acte de décès", makeId: makeIdFactory(), now: NOW
  });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = addGuidedItem(state, { templateKey: "residence", entry: { literalValue: "Borgata Valsesia" }, selected: true, now: NOW });
  return validateCollectionSelection(state, { now: NOW }).state;
}

test("REC-10 : les erreurs techniques sont contextualisées sans exposer le détail brut", () => {
  assert.match(describeCollectionFailure({ code: "permission-denied", message: "Missing or insufficient permissions." }),
    /Autorisation insuffisante/);
  assert.match(describeCollectionFailure({ code: "failed-precondition", message: "Failed to commit transaction." }),
    /données ont changé/);
  assert.match(describeCollectionFailure({ code: "not-found", message: "Document not found." }),
    /référence nécessaire n’est plus disponible/);
  assert.match(describeCollectionFailure({ code: "unavailable", message: "Could not reach Cloud Firestore backend." }),
    /Service temporairement indisponible/);
  assert.match(describeCollectionFailure({ code: "internal", message: "internal assertion failed at stack 0xDEADBEEF" }),
    /Échec technique non identifié/);
  assert.equal(describeCollectionFailure({ code: "invalid-argument", message: "La valeur de la date est invalide." }),
    "La valeur de la date est invalide.", "un message métier précis est conservé");
  assert.doesNotMatch(describeCollectionFailure({ code: "internal", message: "internal assertion failed at stack 0xDEADBEEF" }),
    /0xDEADBEEF|stack/);
});

/* ── CA15 : enregistrement par la callable, refus jamais contournés ───── */

test("CA15 : l’enregistrement passe par la callable métier et rapporte chaque résultat", async () => {
  const calls = [];
  const store = createDocumentCollectionStore({
    businessCommand: async (name, payload) => {
      calls.push({ name, payload });
      return { id: payload.id, revisionId: payload.revisionId, version: 1 };
    },
    makeId: makeIdFactory(),
    now: NOW
  });
  const state = seededCollection();
  const result = await store.registerSelection(state, { reason: "Collecte fictive" });
  assert.deepEqual(calls.map(call => call.name), ["assertion.create", "assertion.create"]);
  assert.equal(result.state.items.every(item => item.status === "registered"), true);
  assert.equal(result.applied.length, 2);
  assert.equal(result.partial.length, 0);
  assert.equal(result.payloads.every(request => request.payload.reason === "Collecte fictive"), true,
    "motif explicite transmis à la callable");

  /* Aucun identifiant n’est régénéré : le second essai rejoue les mêmes commandes. */
  calls.length = 0;
  const replay = await store.registerSelection(result.state, { reason: "Collecte fictive" });
  assert.equal(replay.payloads.length, 0, "rien à réenregistrer : tout est déjà enregistré");
  assert.equal(calls.length, 0);
});

test("CA15 : un refus serveur est reporté sur l’information concernée, sans écriture parallèle", async () => {
  let attempt = 0;
  const store = createDocumentCollectionStore({
    businessCommand: async (name, payload) => {
      attempt += 1;
      if (attempt === 1) {
        const error = new Error("Un compte administrateur approuvé est requis.");
        error.code = "permission-denied";
        throw error;
      }
      return { id: payload.id, revisionId: payload.revisionId, version: 1 };
    },
    makeId: makeIdFactory(),
    now: NOW
  });
  const state = seededCollection();
  const first = await store.registerSelection(state);
  assert.equal(first.state.items[0].status, "deferred", "refus d’autorisation : reporté, jamais contourné");
  assert.equal(first.state.items[1].status, "registered", "l’information suivante est enregistrée");
  assert.match(first.state.items[0].registration.error.message, /administrateur approuvé/);
  assert.equal(first.partial.length, 1, "écriture partielle identifiée");

  /* Nouvel essai : mêmes identifiants, et le serveur peut maintenant accepter. */
  const second = await store.registerSelection(first.state);
  assert.equal(second.state.items[0].status, "registered");
  assert.equal(second.payloads[0].payload.id, first.payloads[0].payload.id,
    "le rejeu n’émet pas de nouvel identifiant : aucun doublon technique");
});

test("CA15 : la callable est obligatoire et aucun chemin d’écriture directe n’est proposé", async () => {
  const store = createDocumentCollectionStore({ makeId: makeIdFactory(), now: NOW });
  await assert.rejects(() => store.registerSelection(seededCollection()), /callable métier est obligatoire/);
  assert.deepEqual(Object.keys(store).sort(), [
    "applyItemReconciliation", "buildAssertionProposal", "readDocumentAssertions",
    "reconcileRegisteredAssertion",
    "registerSelection", "setDocumentExploitationState", "submitContributionProposal"
  ], "le store n'expose aucune écriture Firestore directe");
});

/* ── CA14 : contribution des non-administrateurs ──────────────────────── */

test("CA14 : un contributeur prépare et soumet une proposition, sans écrire d’affirmation", async () => {
  const written = [];
  const collaborationStore = {
    createProposal: async ({ proposal, eventId, actorUid }) => {
      written.push({ kind: "create", proposal, eventId, actorUid });
    },
    submitProposal: async ({ proposalId, eventId, actorUid }) => {
      written.push({ kind: "submit", proposalId, eventId, actorUid });
    }
  };
  const store = createDocumentCollectionStore({
    collaborationStore,
    makeId: makeIdFactory(),
    now: NOW
  });
  const state = seededCollection();
  const proposal = store.buildAssertionProposal(state, { actorUid: "member-1" });
  assert.equal(proposal.proposal.type, "assertion", "type de proposition déjà prévu par les règles");
  assert.ok(PROPOSAL_TYPES.includes(proposal.proposal.type));
  assert.equal(proposal.proposal.status, "draft");
  assert.equal(proposal.proposal.targetType, "document");
  assert.equal(proposal.proposal.targetId, "doc-death-001");
  assert.equal(proposal.proposal.payload.items.length, 2, "la proposition porte les informations sélectionnées");
  assert.ok(proposal.proposal.payload.items[0].assertion, "l’affirmation préparée est jointe, jamais écrite");
  assert.equal(proposal.selection.length, 2);

  const submitted = await store.submitContributionProposal(state, { actorUid: "member-1", actorRole: "member" });
  assert.equal(submitted.status, "pending", "soumission ouverte au contributeur auteur");
  assert.deepEqual(written.map(entry => entry.kind), ["create", "submit"]);
  assert.notEqual(written[0].eventId, written[1].eventId,
    "la création et la soumission sont deux événements immuables distincts");
  assert.equal(written[0].proposal.payload.items.length, 2);

  const asAdministrator = await store.submitContributionProposal(state, { actorUid: "admin-1", actorRole: "admin" });
  assert.equal(asAdministrator.status, "draft", "le rôle admin ne soumet pas au nom d’un autre auteur");
  assert.equal(written.filter(entry => entry.kind === "submit").length, 1);

  assert.throws(() => store.buildAssertionProposal(state, { actorUid: "" }), /actorUid/);
  const empty = createDocumentCollection({ documentId: "doc-vide", makeId: makeIdFactory(), now: NOW });
  assert.throws(() => store.buildAssertionProposal(empty, { actorUid: "member-1" }), /Aucune information sélectionnée/);
});

/* ── CA06 : relecture des affirmations enregistrées ───────────────────── */

test("CA06 : la relecture restitue l’affirmation avec sa révision courante", async () => {
  const heads = [
    { id: "assertion-1", documentId: "doc-death-001", sourceId: null, revisionId: "rev-1", version: 2, subjectPersonIds: ["person-a"] },
    { id: "assertion-2", documentId: "doc-death-001", sourceId: "source-1", revisionId: "rev-2", version: 1, subjectPersonIds: [] }
  ];
  const store = createDocumentCollectionStore({
    assertionStore: {
      listByDocument: async (documentId, { pageSize }) => {
        assert.equal(documentId, "doc-death-001");
        assert.equal(pageSize, 50);
        return { items: heads, nextCursor: null };
      },
      getCurrent: async id => ({ head: heads.find(head => head.id === id), revision: { id: `rev-of-${id}`, data: { literalValue: `contenu-${id}` } } })
    },
    makeId: makeIdFactory(),
    now: NOW
  });
  const page = await store.readDocumentAssertions("doc-death-001");
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].data.literalValue, "contenu-assertion-1");
  assert.deepEqual(page.items[0].subjectPersonIds, ["person-a"]);
  assert.equal(page.items[1].sourceId, "source-1");
  assert.equal(page.nextCursor, null);
  await assert.rejects(() => store.readDocumentAssertions(""), /documentId/);
  const withoutReader = createDocumentCollectionStore();
  await assert.rejects(() => withoutReader.readDocumentAssertions("doc-1"), /lecteur d’affirmations/);
});

/* ── CA11 : application d’un rapprochement ────────────────────────────── */

test("CA11 : le rattachement est une action distincte, autorisée et citant les révisions exactes", async () => {
  const proofs = [];
  const store = createDocumentCollectionStore({
    proofWriter: async proof => { proofs.push(proof); return proof; },
    makeId: makeIdFactory(),
    now: NOW
  });
  /* G01 : une confirmation porte sur une information à sujet identifié. */
  let state = (() => {
    let local = createDocumentCollection({ documentId: "doc-death-001", documentType: "Acte de décès", makeId: makeIdFactory(), now: NOW });
    local = addGuidedItem(local, { templateKey: "profession", entry: { literalValue: "Calzolaio", subjects: [{ personId: "person-decedent", role: "subject", identification: "identified" }] }, selected: true, now: NOW });
    return validateCollectionSelection(local, { now: NOW }).state;
  })();
  const itemId = state.items[0].id;

  await assert.rejects(
    () => store.applyItemReconciliation(state, itemId, { actorRole: "admin" }),
    /Aucun rapprochement/
  );

  state = prepareItemReconciliation(state, itemId, {
    kind: "partial-justification", factId: "fact-1", factRevisionId: "fact-rev-1",
    relation: "supports", scope: "attribute", now: NOW
  });

  /* Sans affirmation enregistrée : refus explicite. */
  await assert.rejects(
    () => store.applyItemReconciliation(state, itemId, { actorRole: "admin" }),
    /affirmation déjà enregistrée/
  );

  /* Enregistrée puis appliquée par un administrateur. */
  state = { ...state, items: state.items.map((item, index) => index === 0 ? {
    ...item, status: "registered",
    registration: { ids: { assertionId: "assertion-1", revisionId: "rev-1", eventId: "ev-1" }, assertionId: "assertion-1", revisionId: "rev-1", eventId: "ev-1" }
  } : item) };

  await assert.rejects(
    () => store.applyItemReconciliation(state, itemId, { actorRole: "member" }),
    error => error?.code === "permission-denied" && /administrateur/.test(error.message),
    "un contributeur ne modifie pas les données officielles"
  );
  assert.equal(proofs.length, 0, "aucune écriture en cas de refus");

  const applied = await store.applyItemReconciliation(state, itemId, { actorRole: "admin" });
  assert.equal(proofs.length, 1);
  assert.equal(applied.kind, "partial-justification");
  const proof = proofs[0];
  assert.equal(proof.assertionId, "assertion-1", "citation de l’affirmation exacte");
  assert.equal(proof.assertionRevisionId, "rev-1", "citation de la révision exacte");
  assert.equal(proof.factRevisionId, "fact-rev-1", "révision de fait examinée citée");
  assert.equal(proof.relation, "supports");
  assert.equal(proof.documentId, "doc-death-001");
  assert.equal(proof.sourceValue, "Calzolaio");
  assert.deepEqual(proof.personIds, ["person-decedent"], "sujet du fait conservé");
  assert.equal(proof.scope, "attribute");
});

/* ── CA13 : exploitation progressive du document ──────────────────────── */

test("CA13 : les trois états d’exploitation sont distincts et la reprise est explicite", () => {
  assert.deepEqual([...DOCUMENT_EXPLOITATION_STATES], ["not-started", "in-progress", "exploited"]);
  assert.deepEqual(Object.keys(DOCUMENT_EXPLOITATION_LABELS).sort(), [...DOCUMENT_EXPLOITATION_STATES].sort());

  /* Document historique sans état : aucune migration, lecture seule. */
  assert.deepEqual(readExploitationState({ id: "doc-1" }), {
    value: "not-started", updatedAt: null, updatedBy: null
  });
  assert.deepEqual(readExploitationState({ id: "doc-1", exploitationState: { value: "inconnu" } }).value, "not-started",
    "valeur hétérogène rabattue, jamais acceptée telle quelle");
  const existing = readExploitationState({
    id: "doc-1",
    exploitationState: { value: "exploited", updatedAt: "2026-11-27T08:00:00.000Z", updatedBy: "uid-1" }
  });
  assert.equal(existing.value, "exploited");
  assert.equal(existing.updatedBy, "uid-1");

  assert.throws(() => createExploitationState({ value: "terminé" }), /État d’exploitation inconnu/);
  assert.throws(() => createExploitationState({ value: "exploited", uid: "" }), /uid/);

  const started = createExploitationState({ value: "in-progress", uid: "uid-1", now: NOW });
  assert.deepEqual(started, { value: "in-progress", updatedAt: NOW, updatedBy: "uid-1" });
  assert.deepEqual(buildExploitationUpdate("exploited", { uid: "uid-1", now: NOW }).exploitationState.value, "exploited");

  /* Reprise d’un document déjà considéré comme exploité : décision explicite. */
  const resumed = createExploitationState({ value: "in-progress", uid: "uid-2", now: NOW });
  assert.equal(resumed.value, "in-progress");
  assert.equal(resumed.updatedAt, NOW);
  assert.notEqual(resumed.updatedBy, existing.updatedBy);
});

test("CA13 : l’écriture de l’état est déléguée et bornée à la clé document", async () => {
  const writes = [];
  const store = createDocumentCollectionStore({
    documentWriter: async (documentId, patch) => writes.push({ documentId, patch }),
    makeId: makeIdFactory(),
    now: NOW
  });
  const applied = await store.setDocumentExploitationState("doc-death-001", { value: "exploited", uid: "uid-1" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].documentId, "doc-death-001");
  assert.deepEqual(Object.keys(writes[0].patch), ["exploitationState"], "aucun autre champ du document n’est touché");
  assert.equal(applied.exploitationState.value, "exploited");

  const detached = createDocumentCollectionStore({ makeId: makeIdFactory(), now: NOW });
  const payload = await detached.setDocumentExploitationState("doc-death-001", { value: "in-progress", uid: "uid-1" });
  assert.deepEqual(Object.keys(payload.patch), ["exploitationState"], "sans dépendance, le payload est retourné");
  await assert.rejects(() => detached.setDocumentExploitationState("", { value: "in-progress" }), /documentId/);
});

test("le store accepte une horloge injectée sous forme de fonction", async () => {
  const store = createDocumentCollectionStore({
    documentWriter: async (_documentId, patch) => patch,
    now: () => NOW
  });
  const result = await store.setDocumentExploitationState("doc-death-001", { value: "in-progress", uid: "uid-1" });
  assert.equal(result.exploitationState.updatedAt, NOW);
});

/* ── Doublons relus depuis la persistance ─────────────────────────────── */

test("les affirmations relues alimentent la détection de doublons sans écriture", () => {
  const state = seededCollection();
  const { state: marked, report } = detectCollectionDuplicates(state, [{
    id: "assertion-existante",
    documentId: "doc-death-001",
    data: { ...state.items[0].assertion, references: [{ documentId: "doc-death-001", passageId: null }] }
  }], { now: NOW });
  assert.equal(report.length, 1, "un rapprochement est signalé");
  assert.equal(marked.items[0].duplicates[0].otherId, "assertion-existante");
  assert.equal(marked.items.length, 2, "aucune information retirée");
});

/* ── G01 : intégrité des rapprochements (contrôles avant écriture) ─────── */

function registeredStateFor(kind, { subjects = [], factType = "person.profession.label", owner = null, relation = null } = {}) {
  let state = createDocumentCollection({ documentId: "doc-death-001", documentType: "Acte de décès", makeId: makeIdFactory(), now: NOW });
  const entry = { literalValue: "muratore", subjects };
  if (kind !== "free-text") {
    const templateKey = kind === "occupation" ? "profession" : "residence";
    state = addGuidedItem(state, { templateKey, entry, selected: true, now: NOW });
  } else {
    state = addGuidedItem(state, { templateKey: "age", entry, selected: true, now: NOW });
  }
  state = validateCollectionSelection(state, { now: NOW }).state;
  const itemId = state.items[0].id;
  state = prepareItemReconciliation(state, itemId, {
    kind: "fact-attachment", factId: "fact-1", factType, factOwnerPersonId: owner,
    relation: relation || (subjects.length ? "supports" : "mentions"), scope: "whole-fact", now: NOW
  });
  return { state, itemId };
}

test("G01 : un rapprochement structurellement incompatible est refusé avant toute écriture", async () => {
  const proofs = [];
  const store = createDocumentCollectionStore({
    proofWriter: async proof => { proofs.push(proof); return proof; },
    makeId: makeIdFactory(), now: NOW
  });
  const { state, itemId } = registeredStateFor("occupation", {
    subjects: [{ personId: "person-1", role: "subject", identification: "identified" }],
    factType: "person.gender"
  });
  const registered = { ...state, items: state.items.map((item, index) => index === 0 ? {
    ...item, status: "registered",
    registration: { ids: { assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }, assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }
  } : item) };
  await assert.rejects(
    () => store.applyItemReconciliation(registered, itemId, { actorRole: "admin" }),
    /pas compatible avec la nature/
  );
  assert.equal(proofs.length, 0, "aucune preuve n’est écrite pour un fait incompatible");
});

test("G01 : le fait sélectionné doit appartenir aux sujets de l’information", async () => {
  const proofs = [];
  const store = createDocumentCollectionStore({
    proofWriter: async proof => { proofs.push(proof); return proof; },
    makeId: makeIdFactory(), now: NOW
  });
  const { state, itemId } = registeredStateFor("occupation", {
    subjects: [{ personId: "person-1", role: "subject", identification: "identified" }],
    factType: "person.profession.label", owner: "person-autre"
  });
  const registered = { ...state, items: state.items.map((item, index) => index === 0 ? {
    ...item, status: "registered",
    registration: { ids: { assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }, assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }
  } : item) };
  await assert.rejects(
    () => store.applyItemReconciliation(registered, itemId, { actorRole: "admin" }),
    /absente des sujets/
  );
  assert.equal(proofs.length, 0, "aucune écriture");
});

test("G01 : sans sujet identifié, aucune confirmation certaine — mais mentions et contradictions restent possibles", async () => {
  const proofs = [];
  const store = createDocumentCollectionStore({
    proofWriter: async proof => { proofs.push(proof); return proof; },
    makeId: makeIdFactory(), now: NOW
  });
  const asRegistered = state => ({ ...state, items: state.items.map((item, index) => index === 0 ? {
    ...item, status: "registered",
    registration: { ids: { assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }, assertionId: "a-1", revisionId: "r-1", eventId: "e-1" }
  } : item) });

  const confirms = registeredStateFor("occupation", { subjects: [], factType: "person.profession.label", relation: "supports" });
  await assert.rejects(
    () => store.applyItemReconciliation(asRegistered(confirms.state), confirms.itemId, { actorRole: "admin" }),
    /confirmation exige un sujet identifié/
  );
  assert.equal(proofs.length, 0, "une mention non nommée n’est jamais présentée comme une confirmation");

  /* Même mention sans sujet : « Mentionne » reste possible. */
  const mentions = registeredStateFor("occupation", { subjects: [], factType: "person.profession.label" });
  const appliedMentions = await store.applyItemReconciliation(asRegistered(mentions.state), mentions.itemId, { actorRole: "admin" });
  assert.equal(proofs.length, 1, "la qualification prudente est acceptée");
  assert.equal(appliedMentions.proof.relation, "mentions");
});

test("G01 : le rapprochement direct rattache une affirmation enregistrée sans la recréer", async () => {
  const proofs = [];
  const store = createDocumentCollectionStore({
    proofWriter: async proof => { proofs.push(proof); return proof; },
    makeId: makeIdFactory(), now: NOW
  });
  const assertion = {
    id: "assertion-7", kind: "occupation", documentId: "doc-death-001",
    subjectPersonIds: ["person-1"], literalValue: "muratore", normalizedValue: "maçon",
    references: [{ documentId: "doc-death-001", pageId: "page-2", passageId: "passage-9", transcriptionRevisionId: "tr-9" }],
    eventDateInfo: { type: "year", year: 1931 }
  };

  /* Rapprochement valide : la preuve cite l’affirmation et sa révision exactes. */
  const result = await store.reconcileRegisteredAssertion({
    assertion, assertionRevisionId: "assertion-7-rev",
    factId: "fact-profession-1", factType: "person.profession.label",
    factOwnerPersonId: "person-1", relation: "supports", scope: "whole-fact", reason: "Relevé 1931"
  });
  assert.equal(proofs.length, 1);
  assert.equal(result.assertionId, "assertion-7");
  const proof = proofs[0];
  assert.equal(proof.assertionId, "assertion-7", "identifiant de l’affirmation conservé");
  assert.equal(proof.assertionRevisionId, "assertion-7-rev", "révision exacte citée");
  assert.equal(proof.documentId, "doc-death-001", "provenance conservée");
  assert.equal(proof.pageId, "page-2");
  assert.equal(proof.passageId, "passage-9");
  assert.deepEqual(proof.personIds, ["person-1"], "sujets conservés");
  assert.equal(proof.citation?.textIt, "muratore", "mention originale citée");
  assert.equal(proof.sourceValue, "maçon");
  assert.equal(proof.factRevisionId, null, "fait legacy sans révision autonome");
  assert.equal(result.proof.id, proofs[0].id);

  /* Incompatibilité structurelle : refus, aucune écriture. */
  await assert.rejects(
    () => store.reconcileRegisteredAssertion({
      assertion, assertionRevisionId: "assertion-7-rev",
      factId: "fact-gender", factType: "person.gender", relation: "supports", scope: "whole-fact"
    }),
    /pas compatible avec la nature/
  );
  /* Sujet du fait hors des sujets de l’information : refus. */
  await assert.rejects(
    () => store.reconcileRegisteredAssertion({
      assertion, assertionRevisionId: "assertion-7-rev",
      factId: "fact-profession-2", factType: "person.profession.label",
      factOwnerPersonId: "person-autre", relation: "supports", scope: "whole-fact"
    }),
    /absente des sujets/
  );
  /* Révision d’affirmation absente : refus. */
  await assert.rejects(
    () => store.reconcileRegisteredAssertion({
      assertion, factId: "fact-profession-1", factType: "person.profession.label",
      relation: "mentions", scope: "attribute"
    }),
    /révision exacte/
  );
  /* Portée absente : refus. */
  await assert.rejects(
    () => store.reconcileRegisteredAssertion({
      assertion, assertionRevisionId: "assertion-7-rev",
      factId: "fact-profession-1", factType: "person.profession.label", relation: "mentions"
    }),
    /portée/
  );
  assert.equal(proofs.length, 1, "aucune écriture lors des refus");
});
