import assert from "node:assert/strict";
import test from "node:test";
import { deleteDocumentAndChunks } from "../js/document-delete.js";
import { documentDeletionBlockers } from "../js/document-deletion-guard.js";

const emptyRecords = () => Object.fromEntries([
  "sourceDocuments", "sourceRevisions", "genealogyProofs", "genealogyProofRevisions",
  "transcriptionHeads", "transcriptionRevisions", "factConclusions", "conclusionRevisions",
  "genealogyProposals", "genealogyEvents", "genealogyNotifications"
].map(name => [name, []]));

test("la complétude du relevé ne suffit plus à autoriser une suppression physique", () => {
  const documentItem = { id: "document-test-isole", personIds: [] };
  const records = emptyRecords();
  assert.deepEqual(documentDeletionBlockers({ documentItem, records, snapshotComplete: false }), [
    "Les associations ne peuvent pas toutes être vérifiées. Réessayez lorsque la synchronisation sera rétablie."
  ]);
  assert.match(documentDeletionBlockers({ documentItem, records, snapshotComplete: true }).join(" "), /suspendue/);
});

test("les associations personne, source, preuve, transcription et autres données bloquent la suppression", () => {
  const documentItem = { id: "document-lie", personIds: ["person-1"] };
  const records = emptyRecords();
  records.sourceDocuments.push({ data: { documentIds: [documentItem.id] } });
  records.genealogyProofRevisions.push({ data: { documentId: documentItem.id } });
  records.transcriptionHeads.push({ data: { passages: [{ anchor: { documentId: documentItem.id } }] } });
  records.genealogyProposals.push({ payload: { targetDocumentId: documentItem.id } });

  assert.deepEqual(documentDeletionBlockers({ documentItem, records, people: [], snapshotComplete: true }), [
    "des personnes ou leurs attestations", "des Sources", "des Preuves", "des transcriptions", "d’autres données ou historiques",
    "la suppression physique est suspendue tant que les dépendances et les fragments ne peuvent pas être certifiés par la persistance"
  ]);
});

test("une mention active est une référence de document indépendante et bloque la suppression", () => {
  const documentItem = { id: "document-mention", personIds: [] };
  const records = emptyRecords();
  records.documentPersonMentions = [{
    id: "mention-1", recordType: "mention", mentionId: "mention-1",
    documentId: documentItem.id, personId: "person-mention", status: "active"
  }];
  const blockers = documentDeletionBlockers({ documentItem, records, snapshotComplete: true });
  assert.ok(blockers.includes("d’autres données ou historiques"));
  assert.match(blockers.at(-1), /suppression physique est suspendue/);
});

test("les attestations imbriquées et les collections auxiliaires ne sont pas ignorées", () => {
  const documentItem = { id: "document-attestation", personIds: [] };
  const records = emptyRecords();
  assert.deepEqual(documentDeletionBlockers({
    documentItem,
    people: [{ lifeEvents: [{ attestations: [{ documentIds: [documentItem.id] }] }] }],
    records,
    otherRecords: [{ description: { documentIds: [documentItem.id] } }],
    snapshotComplete: true
  }), ["des personnes ou leurs attestations", "d’autres données ou historiques", "la suppression physique est suspendue tant que les dépendances et les fragments ne peuvent pas être certifiés par la persistance"]);
});

test("une ressource photographique héritée bloque aussi la suppression de son document porteur", () => {
  const documentItem = { id: "document-photo" };
  assert.deepEqual(documentDeletionBlockers({
    documentItem,
    records: { sourceDocuments: [{ data: { pages: [{ photographs: [{ original: { resourceRef: "legacy-document:document-photo" } }] }] } }] },
    snapshotComplete: true
  }), ["des Sources", "la suppression physique est suspendue tant que les dépendances et les fragments ne peuvent pas être certifiés par la persistance"]);
  assert.deepEqual(documentDeletionBlockers({
    documentItem,
    records: { sourceDocuments: [{ data: { pages: [{ photographs: [{ original: { resourceRef: "legacy-document:document-photo-extra" } }] }] } }] },
    snapshotComplete: true
  }), ["la suppression physique est suspendue tant que les dépendances et les fragments ne peuvent pas être certifiés par la persistance"]);
});

test("la suppression physique refuse même un document isolé", async () => {
  const operations = [];
  let commits = 0;
  const item = { id: "document-test-isole", chunkVersion: "version-test", chunkCount: 2 };
  await assert.rejects(deleteDocumentAndChunks(item, {
    createBatch: () => ({
      delete(reference) { operations.push(reference); },
      async commit() { commits++; }
    }),
    documentReference: id => `documents/${id}`,
    chunkReference: (id, version, index) => `documentChunks/${id}/${version}/${index}`
  }), /Suppression physique suspendue/);
  assert.deepEqual(operations, []);
  assert.equal(commits, 0);
});

test("des métadonnées de chunks incohérentes ou un lot trop grand sont refusés sans écriture", async () => {
  let commits = 0;
  const createBatch = () => ({ delete() {}, async commit() { commits++; } });
  const common = { createBatch, documentReference: id => `documents/${id}`, chunkReference: () => "chunk" };
  await assert.rejects(deleteDocumentAndChunks({ id: "doc", chunkVersion: "version" }, common), /incomplètes/);
  await assert.rejects(deleteDocumentAndChunks({ id: "doc", chunkVersion: "version", chunkCount: 2 }, { ...common, maximumWrites: 2 }), /trop de blocs/);
  assert.equal(commits, 0);
});
