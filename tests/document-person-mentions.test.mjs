import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDocumentPersonMention,
  documentPersonMentionSemanticKey,
  documentPersonMentionKeyId,
  createDocumentPersonMentionEvent
} from "../js/document-person-mentions.js";
import { createDocumentPersonMentionStore } from "../js/document-person-mentions-firestore.js";

test("normalise les champs facultatifs et rejette les identifiants invalides", () => {
  assert.deepEqual(normalizeDocumentPersonMention({
    documentId: "doc-1", personId: "person-1", role: "  témoin ", context: null
  }), { documentId: "doc-1", personId: "person-1", role: "témoin", context: "" });
  assert.throws(() => normalizeDocumentPersonMention({ documentId: "../doc", personId: "person-1" }), /identifiant/);
  assert.throws(() => normalizeDocumentPersonMention({ documentId: "doc-1", personId: "person-1", context: "x".repeat(501) }), /500 caractères/);
});

test("la clé sémantique canonise les quatre champs sans ambiguïté", () => {
  const first = { documentId: "doc-1", personId: "person-1", role: " témoin  principal " };
  const equivalent = { documentId: "doc-1", personId: "person-1", role: "témoin  principal" };
  assert.equal(documentPersonMentionSemanticKey(first), documentPersonMentionSemanticKey(equivalent));
  assert.notEqual(documentPersonMentionSemanticKey(first), documentPersonMentionSemanticKey({
    ...first, role: "témoin principal"
  }));
  assert.notEqual(documentPersonMentionSemanticKey(first), documentPersonMentionSemanticKey({
    ...first, context: "mention"
  }));
});

test("la clé canonique vérifiable par Rules est stable et rejette ses séparateurs réservés", () => {
  const value = { documentId: "d-é", personId: "p", role: " témoin ", context: "café | acte" };
  const semanticKey = documentPersonMentionSemanticKey(value);
  assert.equal(documentPersonMentionKeyId(value), `key_${semanticKey}`);
  assert.ok(documentPersonMentionKeyId(value).includes("café | acte"));
  assert.equal(documentPersonMentionKeyId(value), documentPersonMentionKeyId(value));
  assert.throws(() => normalizeDocumentPersonMention({
    documentId: "é".repeat(128), personId: "é".repeat(128),
    role: "é".repeat(80), context: "é".repeat(500)
  }), /limite Firestore/);
  assert.throws(() => normalizeDocumentPersonMention({
    documentId: "d", personId: "p", context: "page 1/2"
  }), /ne peut contenir/);
  assert.throws(() => normalizeDocumentPersonMention({
    documentId: "d", personId: "p", role: "témoin~proche"
  }), /ne peut contenir/);
});

test("les événements imposent des instantanés et versions pour le retrait", () => {
  const before = { version: 1, status: "active" };
  const after = { version: 2, status: "retracted" };
  assert.equal(createDocumentPersonMentionEvent({
    id: "evt-1", eventType: "documentPersonMention.retracted", mentionId: "mention-1",
    actorUid: "user-1", before, after
  }).mentionAfter, after);
  assert.throws(() => createDocumentPersonMentionEvent({
    id: "evt-2", eventType: "documentPersonMention.retracted", mentionId: "mention-1",
    actorUid: "user-1", before
  }), /nouvelle version rétractée/);
});

function fakeFirestore(seed = {}) {
  const data = new Map(Object.entries(seed).map(([path, value]) => [path, structuredClone(value)]));
  const writes = [];
  const sdk = {
    doc: (_db, ...segments) => ({ path: segments.join("/") }),
    serverTimestamp: () => "__server_timestamp__",
    runTransaction: async (_db, callback) => callback({
      get: async ref => ({
        exists: () => data.has(ref.path),
        data: () => structuredClone(data.get(ref.path)),
        id: ref.path.split("/").at(-1)
      }),
      set: (ref, value) => writes.push({ kind: "set", path: ref.path, value }),
      update: (ref, value) => writes.push({ kind: "update", path: ref.path, value }),
      delete: ref => writes.push({ kind: "delete", path: ref.path })
    })
  };
  return { data, writes, sdk };
}

test("la création transactionnelle écrit mention, verrou et événement ensemble", async () => {
  const fake = fakeFirestore({
    "documents/doc-1": { title: "Acte fictif" },
    "people/person-1": { firstName: "Donnée", lastName: "Synthétique" }
  });
  const store = createDocumentPersonMentionStore("db", fake.sdk);
  const keyId = documentPersonMentionKeyId({ documentId: "doc-1", personId: "person-1" });
  const result = await store.create({
    id: "mention-1", eventId: "event-1", actorUid: "user-1",
    data: { documentId: "doc-1", personId: "person-1" }
  });
  assert.equal(result.status, "active");
  assert.deepEqual(fake.writes.map(write => write.path).sort(), [
    `documentPersonMentionKeys/${keyId}`,
    "documentPersonMentions/mention-1",
    "genealogyEvents/event-1"
  ]);
  assert.equal(fake.writes.find(write => write.path === "genealogyEvents/event-1").value.mentionAfter.status, "active");
});
