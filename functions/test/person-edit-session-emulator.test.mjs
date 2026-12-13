import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executeBusinessCommand } from "../src/business-commands.js";

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
assert.equal(projectId, "demo-b3b-local", "ce scénario n’accepte que le projet Firebase local");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore doit être relié à l’émulateur local");

const app = getApps()[0] || initializeApp({ projectId });
const db = getFirestore(app);
const suffix = randomUUID().replaceAll("-", "");
const adminUid = `v95admin${suffix}`;
const userUid = `v95user${suffix}`;
const personId = `v95person${suffix}`;
const secondPersonId = `v95secondperson${suffix}`;
const documentId = `v95document${suffix}`;
const blockedProofId = `v95blockedproof${suffix}`;
const ids = {
  personEvent: `v95personEvent${suffix}`,
  assertion: `v95assertion${suffix}`,
  revision1: `v95revision1${suffix}`,
  revision2: `v95revision2${suffix}`,
  revision3: `v95revision3${suffix}`,
  assertionEvent1: `v95assertionEvent1${suffix}`,
  assertionEvent2: `v95assertionEvent2${suffix}`,
  assertionEvent3: `v95assertionEvent3${suffix}`,
  secondAssertion: `v95secondAssertion${suffix}`,
  secondRevision1: `v95secondRevision1${suffix}`,
  secondRevision2: `v95secondRevision2${suffix}`,
  secondEvent1: `v95secondEvent1${suffix}`,
  secondEvent2: `v95secondEvent2${suffix}`,
  blockedAssertion: `v95blockedAssertion${suffix}`,
  blockedRevision1: `v95blockedRevision1${suffix}`,
  blockedRevision2: `v95blockedRevision2${suffix}`,
  blockedEvent1: `v95blockedEvent1${suffix}`,
  blockedEvent2: `v95blockedEvent2${suffix}`,
  multiAssertion: `v95multiAssertion${suffix}`,
  multiRevision1: `v95multiRevision1${suffix}`,
  multiRevision2: `v95multiRevision2${suffix}`,
  multiRevision3: `v95multiRevision3${suffix}`,
  multiEvent1: `v95multiEvent1${suffix}`,
  multiEvent2: `v95multiEvent2${suffix}`,
  multiEvent3: `v95multiEvent3${suffix}`,
  multiPersonSessionEvent1: `v95multiPersonSessionEvent1${suffix}`,
  multiPersonSessionEvent2: `v95multiPersonSessionEvent2${suffix}`
};

function assertionData(literalValue, subjectPersonIds = [personId]) {
  return {
    schemaVersion: 1, documentId, sourceId: null, kind: "free-text", infoLabel: "Profession",
    literalValue, normalizedValue: literalValue, translation: null, interpretation: null,
    subjects: subjectPersonIds.map(id => ({
      personId: id, role: "subject", identification: "identified", label: "", identificationUncertainty: "certain"
    })),
    subjectPersonIds, references: [], eventDateInfo: null, referenceDateInfo: null,
    actDateInfo: null, collectionDateInfo: null, attestedPeriod: null,
    readingUncertainty: "certain", identificationUncertainty: "certain",
    interpretationUncertainty: "certain", comments: ""
  };
}

function sessionPayload({ eventId = ids.personEvent, assertionOperations = [], firstName = "Après", expectedFirstName = "Avant", confirmOnly } = {}) {
  return {
    name: "person.edit-session", requestId: `v95request${suffix}`,
    payload: {
      personId, expected: {}, changes: {}, familyChanges: [], eventId,
      reason: "Qualification synthétique V95 — commande différée",
      identity: {
        expected: { firstName: { exists: true, value: expectedFirstName } },
        changes: { firstName }, deleteFields: []
      },
      assertionOperations,
      ...(confirmOnly ? { confirmOnly: true } : {})
    }
  };
}

async function seedAssertion(id, revisionId, eventId, value, subjectPersonIds = [personId]) {
  const data = assertionData(value, subjectPersonIds);
  await db.doc(`genealogyAssertions/${id}`).set({
    documentId, sourceId: null, subjectPersonIds, revisionId,
    version: 1, schemaVersion: 1, state: "active", eventId
  });
  await db.doc(`genealogyAssertionRevisions/${revisionId}`).set({
    objectId: id, revisionNumber: 1, schemaVersion: 1, previousRevisionId: null, data
  });
}

test("V95-A — session Personne et opérations documentaires sont atomiques sur l’émulateur", async t => {
  const cleanup = [
    `users/${adminUid}`, `users/${userUid}`, `people/${personId}`, `people/${secondPersonId}`,
    `documents/${documentId}`, `genealogyProofs/${blockedProofId}`,
    ...Object.entries(ids).flatMap(([key, value]) => key.toLowerCase().includes("revision")
      || key.startsWith("blockedRevision") ? [`genealogyAssertionRevisions/${value}`]
        : key.includes("Event") ? [`genealogyEvents/${value}`]
          : [`genealogyAssertions/${value}`])
  ];
  try {
    await db.doc(`users/${adminUid}`).set({ status: "approved", role: "admin" });
    await db.doc(`users/${userUid}`).set({ status: "approved", role: "user" });
    await db.doc(`people/${personId}`).set({ firstName: "Avant", lastName: "Témoin" });
    await db.doc(`people/${secondPersonId}`).set({ firstName: "Autre", lastName: "Témoin" });
    await db.doc(`documents/${documentId}`).set({ title: "Document synthétique V95", personIds: [personId] });
    await seedAssertion(ids.assertion, ids.revision1, ids.assertionEvent1, "Valeur initiale");
    await seedAssertion(ids.secondAssertion, ids.secondRevision1, ids.secondEvent1, "À retirer");
    await seedAssertion(ids.blockedAssertion, ids.blockedRevision1, ids.blockedEvent1, "Valeur protégée");
    await seedAssertion(ids.multiAssertion, ids.multiRevision1, ids.multiEvent1, "Valeur multi-personnes",
      [personId, secondPersonId]);

    await t.test("aucune écriture avant la commande", async () => {
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
      assert.equal((await db.doc(`genealogyAssertions/${ids.assertion}`).get()).data().revisionId, ids.revision1);
    });

    await t.test("préparation binaire : propriétaire, intégrité, interruption et reprise idempotente", async () => {
      const documentId = `v95file${suffix}`, version = `v95version${suffix}`;
      const bytes = Buffer.from("fragment synthétique V95", "utf8");
      const hash = createHash("sha256").update(bytes).digest("hex");
      const send = (uid, name, payload) => executeBusinessCommand({ db, uid, request: {
        name, requestId: `v95fileRequest${suffix}`, payload
      } });
      const begin = { documentId, personId, version, size: bytes.length, sha256: hash,
        fileName: "synthetique.png", mimeType: "image/png" };
      assert.equal((await send(adminUid, "person.file-begin", begin)).state, "preparing");
      assert.equal((await send(adminUid, "person.file-begin", begin)).idempotent, true);
      await assert.rejects(send(userUid, "person.file-seal", { documentId, version }),
        error => error.code === "permission-denied");
      await assert.rejects(send(adminUid, "person.file-seal", { documentId, version }), /fragment manquant/);
      assert.equal((await db.doc(`documents/${documentId}`).get()).exists, false);
      const fragment = { documentId, version, index: 0, base64: bytes.toString("base64") };
      await send(adminUid, "person.file-chunk", fragment);
      assert.equal((await send(adminUid, "person.file-chunk", fragment)).idempotent, true);
      await assert.rejects(send(adminUid, "person.file-chunk", {
        ...fragment, base64: Buffer.alloc(bytes.length, 7).toString("base64")
      }), /fragment différent/);
      assert.equal((await send(adminUid, "person.file-seal", { documentId, version })).state, "sealed");
      assert.equal((await send(adminUid, "person.file-seal", { documentId, version })).idempotent, true);
      assert.equal((await db.doc(`documents/${documentId}`).get()).exists, false,
        "un fichier scellé ne publie aucune tête documentaire");
      const badDocumentId = `v95badfile${suffix}`;
      await send(adminUid, "person.file-begin", { ...begin, documentId: badDocumentId, sha256: "0".repeat(64) });
      await send(adminUid, "person.file-chunk", { ...fragment, documentId: badDocumentId });
      await assert.rejects(send(adminUid, "person.file-seal", { documentId: badDocumentId, version }), /intégrité/);
      assert.equal((await db.doc(`documents/${badDocumentId}`).get()).exists, false);
      await assert.rejects(send(userUid, "person.file-abandon", { documentId: badDocumentId, version }),
        error => error.code === "permission-denied");
      assert.equal((await send(adminUid, "person.file-abandon", { documentId: badDocumentId, version })).state, "abandoned");
      assert.equal((await send(adminUid, "person.file-abandon", { documentId: badDocumentId, version })).idempotent, true);
      await assert.rejects(send(adminUid, "person.file-seal", { documentId: badDocumentId, version }), /ne peut pas être scellée/);
      assert.equal((await db.doc(`documentChunks/${badDocumentId}_${version}_0000`).get()).exists, true,
        "les fragments abandonnés sont signalés mais jamais supprimés");
      // Aucun fragment n’est supprimé : l’émulateur fictif est éphémère.
    });

    await t.test("document binaire scellé et mention sont publiés avec la fiche ou pas du tout", async () => {
      const docId = `v95sealedDoc${suffix}`, version = `v95sealedVersion${suffix}`;
      const mentionId = `v95sealedMention${suffix}`, mentionEvent = `v95sealedMentionEvent${suffix}`;
      const sessionEvent = `v95sealedSessionEvent${suffix}`;
      const bytes = Buffer.from("image synthétique scellée");
      const send = (name, payload) => executeBusinessCommand({ db, uid: adminUid, request: {
        name, requestId: `v95sealedRequest${suffix}`, payload
      } });
      await send("person.file-begin", { documentId: docId, personId, version, size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"), fileName: "synthetique.png", mimeType: "image/png" });
      await send("person.file-chunk", { documentId: docId, version, index: 0, base64: bytes.toString("base64") });
      await send("person.file-seal", { documentId: docId, version });
      const request = sessionPayload({ eventId: sessionEvent });
      request.payload.documentOperations = [{ action: "create", id: docId, filePreparationVersion: version,
        data: { title: "Fichier synthétique", type: "Document", date: "", notes: "",
          externalUrl: "", personIds: [personId], place: "" } }];
      request.payload.mentionOperations = [{ action: "create", id: mentionId, eventId: mentionEvent,
        data: { documentId: docId, personId: `v95missingfileperson${suffix}`, role: "", context: "" } }];
      await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request }), /personne de cette mention/);
      assert.equal((await db.doc(`documents/${docId}`).get()).exists, false);
      assert.equal((await db.doc(`personFilePreparations/${docId}`).get()).data().state, "sealed");
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
      request.payload.mentionOperations[0].data.personId = secondPersonId;
      await executeBusinessCommand({ db, uid: adminUid, request });
      const saved = (await db.doc(`documents/${docId}`).get()).data();
      assert.equal(saved.chunkVersion, version);
      assert.equal(saved.chunkCount, 1);
      assert.equal(saved.fileSize, bytes.length);
      assert.equal((await db.doc(`documentPersonMentions/${mentionId}`).get()).data().documentId, docId);
      assert.equal((await db.doc(`personFilePreparations/${docId}`).get()).data().state, "consumed");
      assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);
      await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      // Aucune suppression physique de fragments, y compris dans l’émulateur.
    });

    await t.test("les commandes de fait autonomes conservent leurs révisions et leur reprise idempotente", async () => {
      const id = `v95standaloneFact${suffix}`;
      const rev1 = `v95standaloneRev1${suffix}`, rev2 = `v95standaloneRev2${suffix}`, rev3 = `v95standaloneRev3${suffix}`;
      const event1 = `v95standaloneEvent1${suffix}`, event2 = `v95standaloneEvent2${suffix}`, event3 = `v95standaloneEvent3${suffix}`;
      const refs = [
        `genealogyFacts/${id}`, ...[rev1, rev2, rev3].map(key => `genealogyFactRevisions/${key}`),
        ...[event1, event2, event3].map(key => `genealogyEvents/${key}`)
      ].map(path => db.doc(path));
      const data = { factType: "profession", label: "Profession initiale", dateInfo: null, place: null, attributes: {} };
      const call = (name, payload) => executeBusinessCommand({ db, uid: adminUid,
        request: { name, requestId: `v95standaloneRequest${suffix}`, payload } });
      try {
        await call("fact.create", { id, subjectId: personId, revisionId: rev1, eventId: event1, data, reason: "Création synthétique" });
        const revise = { id, expectedRevisionId: rev1, revisionId: rev2, eventId: event2,
          data: { ...data, label: "Profession révisée" }, reason: "Révision synthétique" };
        assert.equal((await call("fact.revise", revise)).version, 2);
        assert.equal((await call("fact.revise", revise)).idempotent, true);
        await assert.rejects(call("fact.revise", { ...revise, revisionId: rev3, eventId: event3 }),
          /révision attendue/);
        const retract = { id, expectedRevisionId: rev2, revisionId: rev3, eventId: event3, reason: "Retrait synthétique" };
        assert.equal((await call("fact.retract", retract)).version, 3);
        assert.equal((await call("fact.retract", retract)).idempotent, true);
        assert.equal((await refs[0].get()).data().state, "retracted");
        assert.equal((await refs[2].get()).data().data.label, "Profession révisée");
        assert.equal((await refs[3].get()).data().data.label, "Profession révisée");
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("les mentions sont atomiques avec l’identité et refusent les versions périmées", async () => {
      const id = `v95mention${suffix}`;
      const event1 = `v95mentionEvent1${suffix}`, event2 = `v95mentionEvent2${suffix}`, event3 = `v95mentionEvent3${suffix}`;
      const session1 = `v95mentionSession1${suffix}`, session2 = `v95mentionSession2${suffix}`, session3 = `v95mentionSession3${suffix}`;
      const originalKey = `key_${documentId}~${secondPersonId}~témoin~`;
      const revisedKey = `key_${documentId}~${secondPersonId}~parent~`;
      const refs = [
        `documentPersonMentions/${id}`, `documentPersonMentionKeys/${originalKey}`,
        `documentPersonMentionKeys/${revisedKey}`,
        ...[event1, event2, event3, session1, session2, session3].map(key => `genealogyEvents/${key}`)
      ].map(path => db.doc(path));
      const data = { documentId, personId: secondPersonId, role: "témoin", context: "" };
      try {
        const request = sessionPayload({ eventId: session1 });
        request.payload.mentionOperations = [{ action: "create", id, eventId: event1, data }];
        const created = await executeBusinessCommand({ db, uid: adminUid, request });
        assert.equal(created.mentionOperationsResult[0].version, 1);
        assert.equal((await refs[0].get()).data().status, "active");
        assert.equal((await refs[1].get()).data().mentionId, id);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);

        const revise = sessionPayload({ eventId: session2, expectedFirstName: "Après", firstName: "Ne pas écrire" });
        revise.payload.mentionOperations = [{ action: "revise", id, eventId: event2,
          expectedVersion: 2, expectedEventId: event1, data: { ...data, role: "parent" } }];
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request: revise }), /mention a changé/);
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
        assert.equal((await refs[0].get()).data().version, 1);
        assert.equal((await refs[2].get()).exists, false);
        revise.payload.mentionOperations[0].expectedVersion = 1;
        revise.payload.identity.changes.firstName = "Après";
        await executeBusinessCommand({ db, uid: adminUid, request: revise });
        assert.equal((await refs[0].get()).data().version, 2);
        assert.equal((await refs[1].get()).exists, false);
        assert.equal((await refs[2].get()).data().mentionId, id);
        const retract = sessionPayload({ eventId: session3, expectedFirstName: "Après", firstName: "Après" });
        retract.payload.mentionOperations = [{ action: "retract", id, eventId: event3,
          expectedVersion: 2, expectedEventId: event2 }];
        await executeBusinessCommand({ db, uid: adminUid, request: retract });
        assert.equal((await refs[0].get()).data().status, "retracted");
        assert.equal((await refs[2].get()).exists, false);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request: retract })).idempotent, true);
        await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("deux mentions peuvent permuter leurs clés sans doublon ni écriture partielle", async () => {
      const a = `v95swapA${suffix}`, b = `v95swapB${suffix}`;
      const events = [1, 2, 3, 4, 5, 6].map(n => `v95swapEvent${n}${suffix}`);
      const keyA = `key_${documentId}~${secondPersonId}~témoin~`;
      const keyB = `key_${documentId}~${secondPersonId}~parent~`;
      const refs = [
        `documentPersonMentions/${a}`, `documentPersonMentions/${b}`,
        `documentPersonMentionKeys/${keyA}`, `documentPersonMentionKeys/${keyB}`,
        ...events.map(event => `genealogyEvents/${event}`)
      ].map(path => db.doc(path));
      const data = role => ({ documentId, personId: secondPersonId, role, context: "" });
      try {
        const create = sessionPayload({ eventId: events[4], firstName: "Avant" });
        create.payload.mentionOperations = [
          { action: "create", id: a, eventId: events[0], data: data("témoin") },
          { action: "create", id: b, eventId: events[1], data: data("parent") }
        ];
        await executeBusinessCommand({ db, uid: adminUid, request: create });
        const swap = sessionPayload({ eventId: events[5], firstName: "Avant" });
        swap.payload.mentionOperations = [
          { action: "revise", id: a, eventId: events[2], expectedVersion: 1, expectedEventId: events[0], data: data("parent") },
          { action: "revise", id: b, eventId: events[3], expectedVersion: 1, expectedEventId: events[1], data: data("témoin") }
        ];
        await executeBusinessCommand({ db, uid: adminUid, request: swap });
        assert.equal((await refs[0].get()).data().duplicateKeyId, keyB);
        assert.equal((await refs[1].get()).data().duplicateKeyId, keyA);
        assert.equal((await refs[2].get()).data().mentionId, b);
        assert.equal((await refs[3].get()).data().mentionId, a);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request: swap })).idempotent, true);
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("une mention peut référencer un document externe préparé dans la même transaction", async () => {
      const newDocumentId = `v95preparedDocument${suffix}`, mentionId = `v95preparedMention${suffix}`;
      const eventId = `v95preparedMentionEvent${suffix}`, sessionEvent = `v95preparedSessionEvent${suffix}`;
      const keyId = `key_${newDocumentId}~${secondPersonId}~témoin~`;
      const refs = [
        `documents/${newDocumentId}`, `documentPersonMentions/${mentionId}`,
        `documentPersonMentionKeys/${keyId}`, `genealogyEvents/${eventId}`, `genealogyEvents/${sessionEvent}`
      ].map(path => db.doc(path));
      const request = sessionPayload({ eventId: sessionEvent });
      request.payload.documentOperations = [{
        action: "create", id: newDocumentId,
        data: { title: "Document synthétique", type: "Document", date: "", notes: "",
          externalUrl: "https://example.invalid/synthese", personIds: [personId], place: "" }
      }];
      request.payload.mentionOperations = [{
        action: "create", id: mentionId, eventId,
        data: { documentId: newDocumentId, personId: `v95missing${suffix}`, role: "témoin", context: "" }
      }];
      try {
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request }), /personne de cette mention/);
        assert.equal((await refs[0].get()).exists, false, "le document ne doit pas être publié lors de l’échec");
        assert.equal((await refs[1].get()).exists, false, "la mention ne doit pas être publiée lors de l’échec");
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
        request.payload.mentionOperations[0].data.personId = secondPersonId;
        await executeBusinessCommand({ db, uid: adminUid, request });
        assert.equal((await refs[0].get()).data().externalUrl, "https://example.invalid/synthese");
        assert.equal((await refs[1].get()).data().documentId, newDocumentId);
        assert.equal((await refs[2].get()).data().mentionId, mentionId);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);
        await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("une collecte peut créer une affirmation liée à un document préparé sans écriture partielle", async () => {
      const newDocumentId = `v95collectionDoc${suffix}`, assertionId = `v95collectionAssertion${suffix}`;
      const revisionId = `v95collectionRev${suffix}`, eventId = `v95collectionEvent${suffix}`;
      const sessionEvent = `v95collectionSession${suffix}`;
      const refs = [
        `documents/${newDocumentId}`, `genealogyAssertions/${assertionId}`,
        `genealogyAssertionRevisions/${revisionId}`, `genealogyEvents/${eventId}`, `genealogyEvents/${sessionEvent}`
      ].map(path => db.doc(path));
      const request = sessionPayload({ eventId: sessionEvent });
      request.payload.documentOperations = [{
        action: "create", id: newDocumentId,
        data: { title: "Document de collecte", type: "Document", date: "", notes: "",
          externalUrl: "https://example.invalid/collecte", personIds: [personId], place: "" }
      }];
      request.payload.assertionOperations = [{
        action: "create", id: assertionId, revisionId, eventId, reason: "Collecte synthétique",
        data: { ...assertionData("Information relevée"), documentId: newDocumentId,
          subjects: [{ personId: `v95missing${suffix}`, role: "subject" }] }
      }];
      try {
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request }), /référence de l’affirmation/);
        assert.equal((await refs[0].get()).exists, false);
        assert.equal((await refs[1].get()).exists, false);
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
        request.payload.assertionOperations[0].data.subjects = [{ personId, role: "subject" }];
        await assert.rejects(executeBusinessCommand({ db, uid: userUid, request }),
          error => error.code === "permission-denied");
        assert.equal((await refs[0].get()).exists, false);
        const result = await executeBusinessCommand({ db, uid: adminUid, request });
        assert.equal(result.assertionOperationsResult[0].version, 1);
        assert.equal((await refs[0].get()).exists, true);
        assert.equal((await refs[1].get()).data().documentId, newDocumentId);
        assert.deepEqual((await refs[1].get()).data().subjectPersonIds, [personId]);
        assert.equal((await refs[2].get()).data().data.literalValue, "Information relevée");
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);
        await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("une proposition de membre est écrite avec la session sans enregistrement officiel", async () => {
      const proposalId = `v95proposal${suffix}`, eventId = `v95proposalEvent${suffix}`, sessionEvent = `v95proposalSession${suffix}`;
      const refs = [`genealogyProposals/${proposalId}`, `genealogyEvents/${eventId}`, `genealogyEvents/${sessionEvent}`].map(path => db.doc(path));
      const request = sessionPayload({ eventId: sessionEvent, firstName: "Avant" });
      request.payload.proposalOperations = [{ action: "create", id: proposalId, eventId,
        data: { collectionId: "collecte-synthetique", documentId, items: [] } }];
      try {
        await executeBusinessCommand({ db, uid: userUid, request });
        assert.equal((await refs[0].get()).data().status, "draft");
        assert.equal((await refs[0].get()).data().authorUid, userUid);
        assert.equal((await refs[0].get()).data().type, "assertion");
        assert.equal((await executeBusinessCommand({ db, uid: userUid, request })).idempotent, true);
      } finally { await Promise.all(refs.map(ref => ref.delete())); }
    });

    await t.test("un justificatif de session est validé et écrit avec l’affirmation projetée", async () => {
      const docId = `v95sessionProofDoc${suffix}`, assertionId = `v95sessionProofAssertion${suffix}`;
      const assertionRev = `v95sessionProofAssertionRev${suffix}`, assertionEvent = `v95sessionProofAssertionEvent${suffix}`;
      const proofId = `v95sessionProof${suffix}`, proofRev = `v95sessionProofRev${suffix}`, proofEvent = `v95sessionProofEvent${suffix}`;
      const sessionEvent = `v95sessionProofSession${suffix}`;
      const refs = [`documents/${docId}`, `genealogyAssertions/${assertionId}`,
        `genealogyAssertionRevisions/${assertionRev}`, `genealogyProofs/${proofId}`,
        `genealogyProofRevisions/${proofRev}`, `genealogyEvents/${sessionEvent}`,
        `genealogyEvents/${proofEvent}`, `genealogyEvents/${assertionEvent}`].map(path => db.doc(path));
      const proofData = { id: proofId, factId: `fact~session~${personId}~person.profession.label`,
        factType: `person.profession.label`, personIds: [personId], documentId: docId, pageId: null,
        passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
        citation: { textIt: null, translationFr: null }, sourceValue: "Profession",
        referenceDateInfo: null, relation: "supports", interpretation: "", authorUid: adminUid,
        createdAt: "2026-12-13T00:00:00.000Z", technicalStatus: "active", suspension: null,
        statusHistory: [], assertionId, assertionRevisionId: assertionRev, factRevisionId: null,
        factOwnerPersonId: personId, scope: "whole-fact", linkState: "attached", detachment: null };
      const request = sessionPayload({ eventId: sessionEvent });
      request.payload.documentOperations = [{ action: "create", id: docId,
        data: { title: "Preuve synthétique", type: "Document", date: "", notes: "",
          externalUrl: "https://example.invalid/proof", personIds: [personId], place: "" } }];
      request.payload.assertionOperations = [{ action: "create", id: assertionId,
        revisionId: assertionRev, eventId: assertionEvent, reason: "Affirmation projetée",
        data: assertionData("Profession") }];
      request.payload.proofOperations = [{ action: "create", id: proofId, revisionId: proofRev,
        eventId: proofEvent, reason: "Preuve synthétique", data: proofData }];
      const deletionLockRef = db.doc(`officialDeletionLocks/proof/objects/${proofId}`);
      await deletionLockRef.set({
        objectType: "proof", objectId: proofId, actorUid: adminUid, token: `lock-${suffix}`
      });
      try {
        await assert.rejects(
          executeBusinessCommand({ db, uid: adminUid, request }),
          error => error?.code === "failed-precondition" && /en cours de suppression/.test(error.message),
          "la session Personne respecte un verrou de suppression de preuve"
        );
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant",
          "le refus sous verrou ne modifie pas la personne");
        assert.equal((await refs[0].get()).exists, false, "le refus sous verrou ne crée pas le document");
        assert.equal((await refs[1].get()).exists, false, "le refus sous verrou ne crée pas l’affirmation");
        assert.equal((await refs[3].get()).exists, false, "le refus sous verrou ne crée pas le justificatif");
        assert.equal((await refs[5].get()).exists, false, "le refus sous verrou ne crée pas l’événement de session");
        await deletionLockRef.delete();
        const committed = await executeBusinessCommand({ db, uid: adminUid, request });
        assert.deepEqual(committed.proofOperationsResult, [{ id: proofId, revisionId: proofRev, action: "create", version: 1 }]);
        assert.equal((await refs[3].get()).exists, true);
        assert.equal((await refs[3].get()).data().data.assertionRevisionId, assertionRev);
        assert.equal((await refs[4].get()).data().objectId, proofId);
        const retry = await executeBusinessCommand({ db, uid: adminUid, request });
        assert.equal(retry.idempotent, true);
        assert.deepEqual(retry.proofOperationsResult, committed.proofOperationsResult,
          "la réponse idempotente confirme la preuve et sa version, elle ne la recrée pas");
        assert.equal((await refs[3].get()).data().version, 1);
        await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      } finally {
        await deletionLockRef.delete();
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("la session refuse avant transaction un assemblage dépassant les 500 écritures Firestore", async () => {
      const eventId = `v95writeLimitEvent${suffix}`;
      const before = (await db.doc(`people/${personId}`).get()).data();
      const request = sessionPayload({ eventId, expectedFirstName: "Valeur qui ne sera jamais évaluée" });
      request.payload.familyChanges = Array.from({ length: 100 }, (_, index) => ({
        id: `v95writeLimitFamily${index}${suffix}`, action: "create", expected: null, deleteFields: [],
        data: { partnerIds: [personId, secondPersonId], childIds: [] }
      }));
      request.payload.documentOperations = Array.from({ length: 20 }, (_, index) => ({
        action: "create", id: `v95writeLimitDoc${index}${suffix}`,
        data: { title: "Document synthétique", type: "Document", date: "", notes: "",
          externalUrl: "https://example.invalid/write-limit", personIds: [personId], place: "" }
      }));
      request.payload.assertionOperations = Array.from({ length: 50 }, (_, index) => ({
        action: "create", id: `v95writeLimitAssertion${index}${suffix}`,
        revisionId: `v95writeLimitAssertionRev${index}${suffix}`,
        eventId: `v95writeLimitAssertionEvent${index}${suffix}`,
        reason: "Limite transactionnelle synthétique", data: assertionData(`Valeur ${index}`)
      }));
      request.payload.proposalOperations = Array.from({ length: 50 }, (_, index) => ({
        action: "create", id: `v95writeLimitProposal${index}${suffix}`,
        eventId: `v95writeLimitProposalEvent${index}${suffix}`,
        data: { documentId, items: [] }
      }));
      request.payload.proofOperations = Array.from({ length: 50 }, (_, index) => {
        const id = `v95writeLimitProof${index}${suffix}`;
        return {
          action: "create", id, revisionId: `v95writeLimitProofRev${index}${suffix}`,
          eventId: `v95writeLimitProofEvent${index}${suffix}`, reason: "Limite transactionnelle synthétique",
          data: { id, factId: `fact~session~${personId}~person.profession.label`,
            factType: "person.profession.label", personIds: [personId], documentId, pageId: null,
            passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
            citation: { textIt: null, translationFr: null }, sourceValue: `Valeur ${index}`,
            referenceDateInfo: null, relation: "supports", interpretation: "", authorUid: adminUid,
            createdAt: "2026-12-13T00:00:00.000Z", technicalStatus: "active", suspension: null,
            statusHistory: [], assertionId: null, assertionRevisionId: null, factRevisionId: null,
            factOwnerPersonId: personId, scope: null, linkState: "attached", detachment: null }
        };
      });
      try {
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request }),
          /limite transactionnelle sûre de 500 écritures/);
        assert.deepEqual((await db.doc(`people/${personId}`).get()).data(), before,
          "le refus de limite précède toute mutation métier");
        assert.equal((await db.doc(`genealogyEvents/${eventId}`).get()).exists, false,
          "aucun événement de session n’est créé");
      } finally {
        await Promise.all([
          ...request.payload.familyChanges.map(change => db.doc(`families/${change.id}`).delete()),
          ...request.payload.documentOperations.map(operation => db.doc(`documents/${operation.id}`).delete()),
          ...request.payload.assertionOperations.flatMap(operation => [
            db.doc(`genealogyAssertions/${operation.id}`).delete(),
            db.doc(`genealogyAssertionRevisions/${operation.revisionId}`).delete(),
            db.doc(`genealogyEvents/${operation.eventId}`).delete()
          ]),
          ...request.payload.proposalOperations.flatMap(operation => [
            db.doc(`genealogyProposals/${operation.id}`).delete(), db.doc(`genealogyEvents/${operation.eventId}`).delete()
          ]),
          ...request.payload.proofOperations.flatMap(operation => [
            db.doc(`genealogyProofs/${operation.id}`).delete(),
            db.doc(`genealogyProofRevisions/${operation.revisionId}`).delete(),
            db.doc(`genealogyEvents/${operation.eventId}`).delete()
          ])
        ]);
      }
    });

    await t.test("le verrou de maintenance bloque la transaction sans écriture métier", async () => {
      const maintenanceRef = db.doc("settings/maintenance");
      const existing = await maintenanceRef.get();
      assert.equal(existing.exists, false, "le scénario ne doit pas écraser un verrou préexistant");
      const eventId = `v95maintenanceEvent${suffix}`;
      try {
        await maintenanceRef.create({ kind: "backup-restore", expiresAt: new Date(Date.now() + 60000) });
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid,
          request: sessionPayload({ eventId }) }), error => error.code === "unavailable");
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
        assert.equal((await db.doc(`genealogyEvents/${eventId}`).get()).exists, false);
      } finally {
        await maintenanceRef.delete();
      }
    });

    await t.test("un compte révoqué ne peut plus enregistrer la fiche", async () => {
      const eventId = `v95revokedEvent${suffix}`;
      const userRef = db.doc(`users/${userUid}`);
      try {
        await userRef.update({ status: "blocked" });
        await assert.rejects(executeBusinessCommand({ db, uid: userUid,
          request: sessionPayload({ eventId }) }), error => error.code === "permission-denied");
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
        assert.equal((await db.doc(`genealogyEvents/${eventId}`).get()).exists, false);
      } finally {
        await userRef.update({ status: "approved" });
      }
    });

    await t.test("une commande V94 déjà enregistrée reste confirmable après mise à jour de la Function", async () => {
      const eventId = `v94compatEvent${suffix}`;
      const payload = {
        personId, expected: { professions: { exists: false } },
        changes: { professions: [] }, familyChanges: [], eventId,
        reason: "Compatibilité synthétique V94"
      };
      const stable = value => value === null || typeof value !== "object"
        ? JSON.stringify(value ?? null)
        : Array.isArray(value) ? `[${value.map(stable).join(",")}]`
          : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
      const fingerprint = `sha256:v1:${createHash("sha256").update(stable({
        uid: adminUid, personId, eventId, expected: payload.expected, changes: payload.changes,
        reason: payload.reason, familyChanges: []
      })).digest("hex")}`;
      const eventRef = db.doc(`genealogyEvents/${eventId}`);
      try {
        await eventRef.set({ eventType: "person.edit-session", objectType: "person", objectId: personId,
          actorUid: adminUid, newVersionId: eventId, commandFingerprint: fingerprint });
        const result = await executeBusinessCommand({ db, uid: adminUid,
          request: { name: "person.edit-session", requestId: `v94compatRequest${suffix}`, payload } });
        assert.equal(result.idempotent, true, "la reprise V94 confirme le commit antérieur sans le rejouer");
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
      } finally {
        await eventRef.delete();
      }
    });

    await t.test("un fait périmé bloque aussi identité et affirmation, puis la reprise les enregistre ensemble", async () => {
      const factId = `v95atomicFact${suffix}`;
      const factRev1 = `v95atomicFactRev1${suffix}`;
      const factRev2 = `v95atomicFactRev2${suffix}`;
      const factEvent = `v95atomicFactEvent${suffix}`;
      const assertionId = `v95atomicAssertion${suffix}`;
      const assertionRev1 = `v95atomicAssertionRev1${suffix}`;
      const assertionRev2 = `v95atomicAssertionRev2${suffix}`;
      const assertionEvent = `v95atomicAssertionEvent${suffix}`;
      const sessionEvent = `v95atomicSessionEvent${suffix}`;
      const refs = [
        `genealogyFacts/${factId}`, `genealogyFactRevisions/${factRev1}`, `genealogyFactRevisions/${factRev2}`,
        `genealogyEvents/${factEvent}`, `genealogyAssertions/${assertionId}`,
        `genealogyAssertionRevisions/${assertionRev1}`, `genealogyAssertionRevisions/${assertionRev2}`,
        `genealogyEvents/${assertionEvent}`, `genealogyEvents/${sessionEvent}`
      ].map(path => db.doc(path));
      const factData = { schemaVersion: 1, factType: "profession", label: "Fait initial", dateInfo: null, place: null, attributes: {} };
      try {
        await refs[0].set({ subjectKind: "person", subjectId: personId, state: "active", revisionId: factRev1, version: 1 });
        await refs[1].set({ objectId: factId, revisionNumber: 1, data: factData });
        await seedAssertion(assertionId, assertionRev1, `v95initialEvent${suffix}`, "Information initiale");
        const assertionOp = {
          action: "revise", id: assertionId, expectedRevisionId: assertionRev1,
          revisionId: assertionRev2, eventId: assertionEvent,
          reason: "Dissociation synthétique", data: assertionData("Information initiale", [])
        };
        const factOp = {
          action: "revise", id: factId, expectedRevisionId: `v95staleFact${suffix}`,
          revisionId: factRev2, eventId: factEvent, reason: "Révision synthétique",
          data: { ...factData, label: "Fait modifié" }
        };
        const request = sessionPayload({ eventId: sessionEvent, assertionOperations: [assertionOp] });
        request.payload.factOperations = [factOp];
        await assert.rejects(executeBusinessCommand({ db, uid: adminUid, request }), /Un fait a changé/);
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Avant");
        assert.equal((await refs[4].get()).data().revisionId, assertionRev1);
        assert.equal((await refs[0].get()).data().revisionId, factRev1);
        assert.equal((await refs[8].get()).exists, false);
        factOp.expectedRevisionId = factRev1;
        const result = await executeBusinessCommand({ db, uid: adminUid, request });
        assert.equal(result.factOperationsResult[0].revisionId, factRev2);
        assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
        assert.equal((await refs[4].get()).data().revisionId, assertionRev2);
        assert.equal((await refs[0].get()).data().revisionId, factRev2);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);
        await db.doc(`people/${personId}`).update({ firstName: "Avant" });
      } finally {
        await Promise.all(refs.map(ref => ref.delete()));
      }
    });

    await t.test("une nouvelle commande V94 sans champs V95 reste exécutable et idempotente", async () => {
      const eventId = `v94freshEvent${suffix}`;
      const eventRef = db.doc(`genealogyEvents/${eventId}`);
      const request = {
        name: "person.edit-session", requestId: `v94freshRequest${suffix}`,
        payload: {
          personId: secondPersonId, expected: { professions: { exists: false } },
          changes: { professions: [] }, familyChanges: [], eventId,
          reason: "Commande synthétique V94"
        }
      };
      try {
        await executeBusinessCommand({ db, uid: adminUid, request });
        assert.deepEqual((await db.doc(`people/${secondPersonId}`).get()).data().professions, []);
        assert.equal((await executeBusinessCommand({ db, uid: adminUid, request })).idempotent, true);
      } finally {
        await eventRef.delete();
      }
    });

    await t.test("une commande révise l’information et la personne dans la même transaction", async () => {
      const operation = {
        action: "revise", id: ids.assertion, expectedRevisionId: ids.revision1,
        revisionId: ids.revision2, eventId: ids.assertionEvent2,
        reason: "Modification documentaire synthétique",
        data: assertionData("Valeur modifiée")
      };
      const secondOperation = {
        action: "retract", id: ids.secondAssertion, expectedRevisionId: ids.secondRevision1,
        revisionId: ids.secondRevision2, eventId: ids.secondEvent2,
        reason: "Retrait différé synthétique"
      };
      const request = sessionPayload({ assertionOperations: [operation, secondOperation] });
      const result = await executeBusinessCommand({ db, uid: adminUid, request });
      assert.equal(result.assertionOperationsResult[0].version, 2);
      assert.equal(result.assertionOperationsResult[1].action, "retract");
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
      assert.equal((await db.doc(`genealogyAssertionRevisions/${ids.revision2}`).get()).data().data.literalValue, "Valeur modifiée");
      assert.equal((await db.doc(`genealogyAssertions/${ids.secondAssertion}`).get()).data().state, "retracted");
      assert.equal((await db.doc(`genealogyEvents/${ids.personEvent}`).get()).exists, true);
      const retry = await executeBusinessCommand({ db, uid: adminUid, request });
      assert.equal(retry.idempotent, true, "la répétition confirme le commit sans doubler les révisions");
    });

    await t.test("un justificatif dépendant bloque la suppression sans écriture partielle", async () => {
      await db.doc(`genealogyProofs/${blockedProofId}`).set({
        data: { assertionId: ids.blockedAssertion, linkState: "attached" }
      });
      const operation = {
        action: "retract", id: ids.blockedAssertion, expectedRevisionId: ids.blockedRevision1,
        revisionId: ids.blockedRevision2, eventId: ids.blockedEvent2,
        reason: "Suppression globale synthétique"
      };
      await assert.rejects(executeBusinessCommand({
        db, uid: adminUid,
        request: sessionPayload({ eventId: `v95blockedPersonEvent${suffix}`, expectedFirstName: "Après", firstName: "Ne doit pas être écrit", assertionOperations: [operation] })
      }), /dépendent encore de cette information/);
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
      assert.equal((await db.doc(`genealogyAssertions/${ids.blockedAssertion}`).get()).data().state, "active");
      assert.equal((await db.doc(`genealogyAssertionRevisions/${ids.blockedRevision2}`).get()).exists, false);
    });

    await t.test("une opération documentaire dans Personne exige les droits administrateur", async () => {
      const operation = {
        action: "revise", id: ids.assertion, expectedRevisionId: ids.revision2,
        revisionId: ids.revision3, eventId: ids.assertionEvent3,
        reason: "Tentative non autorisée",
        data: assertionData("Valeur interdite")
      };
      await assert.rejects(executeBusinessCommand({
        db, uid: userUid,
        request: sessionPayload({
          eventId: `v95deniedEvent${suffix}`, firstName: "Interdit", expectedFirstName: "Après",
          assertionOperations: [operation]
        })
      }), error => error.code === "permission-denied");
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
      assert.equal((await db.doc(`genealogyAssertions/${ids.assertion}`).get()).data().revisionId, ids.revision2);
    });

    await t.test("une précondition périmée annule toutes les mutations", async () => {
      const operation = {
        action: "retract", id: ids.assertion, expectedRevisionId: ids.revision1,
        revisionId: `v95staleRevision${suffix}`, eventId: `v95staleEvent${suffix}`,
        reason: "Retrait périmé"
      };
      await assert.rejects(executeBusinessCommand({
        db, uid: adminUid,
        request: sessionPayload({ eventId: `v95stalePersonEvent${suffix}`, expectedFirstName: "Après", firstName: "Stale", assertionOperations: [operation] })
      }));
      assert.equal((await db.doc(`people/${personId}`).get()).data().firstName, "Après");
      assert.equal((await db.doc(`genealogyAssertions/${ids.assertion}`).get()).data().revisionId, ids.revision2);
    });

    await t.test("Retirer préserve les autres personnes, puis l’information reste autonome après la dernière dissociation", async () => {
      const request = (revisionId, eventId, sessionEventId, targetPersonId, expectedFirstName,
        expectedRevisionId, subjects, requestId) => ({
        ...sessionPayload({ eventId: sessionEventId, expectedFirstName, firstName: expectedFirstName }),
        requestId,
        payload: {
          ...sessionPayload({ eventId: sessionEventId, expectedFirstName, firstName: expectedFirstName }).payload,
          personId: targetPersonId,
          assertionOperations: [{
            action: "revise", id: ids.multiAssertion, expectedRevisionId,
            revisionId, eventId, reason: "Dissociation synthétique depuis Personne",
            data: assertionData("Valeur multi-personnes", subjects)
          }]
        }
      });
      await executeBusinessCommand({
        db, uid: adminUid,
        request: request(ids.multiRevision2, ids.multiEvent2, ids.multiPersonSessionEvent1,
          personId, "Après", ids.multiRevision1, [secondPersonId],
          `v95multiPersonRequestOne${suffix}`)
      });
      let head = (await db.doc(`genealogyAssertions/${ids.multiAssertion}`).get()).data();
      assert.equal(head.state, "active");
      assert.deepEqual(head.subjectPersonIds, [secondPersonId],
        "la première dissociation conserve l’association restante");
      await executeBusinessCommand({
        db, uid: adminUid,
        request: request(ids.multiRevision3, ids.multiEvent3, ids.multiPersonSessionEvent2,
          secondPersonId, "Autre", ids.multiRevision2, [],
          `v95multiPersonRequestTwo${suffix}`)
      });
      head = (await db.doc(`genealogyAssertions/${ids.multiAssertion}`).get()).data();
      assert.equal(head.state, "active", "la dernière dissociation ne rétracte pas l’information");
      assert.deepEqual(head.subjectPersonIds, [], "l’information persiste sans association de personne");
      assert.equal((await db.doc(`documents/${documentId}`).get()).exists, true,
        "la source documentaire demeure indépendante");
    });
  } finally {
    await Promise.all(cleanup.map(path => db.doc(path).delete().catch(() => {})));
  }
});
