import {
  createAssertionHead, createAssertionRevision, createDocumentaryAssertion
} from "./genealogy-assertions.js";
import { createGenealogyEvent } from "./genealogy-collaboration.js";

const COLLECTIONS = Object.freeze({
  heads: "genealogyAssertions",
  revisions: "genealogyAssertionRevisions",
  events: "genealogyEvents"
});

function requireSdk(sdk) {
  for (const name of ["doc", "collection", "query", "where", "limit", "getDoc", "getDocs", "runTransaction", "serverTimestamp"]) {
    if (typeof sdk?.[name] !== "function") throw new TypeError(`SDK Firestore incomplet : ${name}`);
  }
}

function eventRecord(sdk, { eventId, assertionId, actorUid, previousRevisionId, revisionId, reason }) {
  const event = createGenealogyEvent({
    id: eventId, eventType: previousRevisionId ? "assertion.revised" : "assertion.created",
    objectType: "assertion", objectId: assertionId, actorUid,
    previousVersionId: previousRevisionId, newVersionId: revisionId, reason
  });
  const { id, ...data } = event;
  return { ...data, createdAt: sdk.serverTimestamp() };
}

async function assertReferencesExist(transaction, db, sdk, data) {
  const refsByPath = new Map();
  const add = (path, id) => refsByPath.set(`${path}/${id}`, sdk.doc(db, path, id));
  add("documents", data.documentId);
  if (data.sourceId) add("sourceDocuments", data.sourceId);
  data.subjectPersonIds.forEach(id => add("people", id));
  data.references.forEach(reference => {
    if (reference.transcriptionRevisionId) add("transcriptionRevisions", reference.transcriptionRevisionId);
  });
  const refs = [...refsByPath.values()];
  const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
  if (snapshots.some(snapshot => !snapshot.exists())) {
    throw new Error("Une référence de l’affirmation (document, source, personne ou transcription) n’existe plus.");
  }
  const byPath = new Map(refs.map((ref, index) => [`${ref.path}`, snapshots[index]]));
  if (data.sourceId) {
    const sourceData = byPath.get(`sourceDocuments/${data.sourceId}`).data()?.data;
    if (!Array.isArray(sourceData?.documentIds) || !sourceData.documentIds.includes(data.documentId)) {
      throw new Error("La source référencée n’est pas liée au document d’origine.");
    }
  }
  for (const reference of data.references) {
    if (!reference.passageId) continue;
    const revisionData = byPath.get(`transcriptionRevisions/${reference.transcriptionRevisionId}`).data()?.data;
    if (!Array.isArray(revisionData?.passages) || !revisionData.passages.some(passage => passage.id === reference.passageId)) {
      throw new Error("Le passage n’existe pas dans la révision de transcription référencée.");
    }
  }
}

/**
 * Persistence officielle d'affirmations. Les contributeurs proposent via le
 * store de collaboration existant ; seule la validation officielle admin écrit
 * ces collections. Toute transition head/révision/événement est transactionnelle.
 */
export function createGenealogyAssertionStore(db, sdk) {
  requireSdk(sdk);
  if (typeof sdk.businessCommand !== "function") throw new TypeError("La callable métier est obligatoire pour les écritures d’affirmations");
  const stamp = () => sdk.serverTimestamp();
  const headRef = id => sdk.doc(db, COLLECTIONS.heads, id);
  const revisionRef = id => sdk.doc(db, COLLECTIONS.revisions, id);
  const eventRef = id => sdk.doc(db, COLLECTIONS.events, id);

  return Object.freeze({
    async create({ id, revisionId, eventId, data, actorUid, reason = "Création d’une affirmation documentaire" }) {
      const snapshot = createDocumentaryAssertion(data);
      const reasonText = typeof reason === "string" ? reason.trim() : "";
      if (!reasonText || reasonText.length > 2000) throw new TypeError("Un motif de création valide est requis");
      return sdk.businessCommand("assertion.create", { id, revisionId, eventId, data: snapshot, reason: reasonText });
    },

    async revise({ id, expectedRevisionId, revisionId, eventId, data, actorUid, reason }) {
      const snapshot = createDocumentaryAssertion(data);
      const reasonText = typeof reason === "string" ? reason.trim() : "";
      if (!reasonText || reasonText.length > 2000) throw new TypeError("Un motif de correction valide est requis");
      return sdk.businessCommand("assertion.revise", { id, expectedRevisionId, revisionId, eventId, data: snapshot, reason: reasonText });
    },

    async retract({ id, expectedRevisionId, revisionId, eventId, reason }) {
      const reasonText = typeof reason === "string" ? reason.trim() : "";
      if (!reasonText || reasonText.length > 2000) throw new TypeError("Un motif de retrait valide est requis");
      return sdk.businessCommand("assertion.retract", { id, expectedRevisionId, revisionId, eventId, reason: reasonText });
    },

    async getCurrent(id) {
      const snapshot = await sdk.getDoc(headRef(id));
      if (!snapshot.exists()) return null;
      const head = { id: snapshot.id, ...snapshot.data() };
      const revisionSnapshot = await sdk.getDoc(revisionRef(head.revisionId));
      if (!revisionSnapshot.exists()) throw new Error("Révision courante introuvable.");
      return { head, revision: { id: revisionSnapshot.id, ...revisionSnapshot.data() } };
    },

    async listByDocument(documentId, { pageSize = 50, cursor = null } = {}) {
      return this._list(sdk.where("documentId", "==", documentId), pageSize, cursor);
    },

    async listByPerson(personId, { pageSize = 50, cursor = null } = {}) {
      return this._list(sdk.where("subjectPersonIds", "array-contains", personId), pageSize, cursor);
    },

    async _list(constraint, pageSize, cursor) {
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new RangeError("pageSize doit être entre 1 et 100");
      const constraints = [constraint];
      if (cursor) {
        if (typeof sdk.startAfter !== "function") throw new TypeError("SDK Firestore incomplet : startAfter");
        constraints.push(sdk.startAfter(cursor));
      }
      constraints.push(sdk.limit(pageSize));
      const result = await sdk.getDocs(sdk.query(sdk.collection(db, COLLECTIONS.heads), ...constraints));
      return { items: result.docs.map(doc => ({ id: doc.id, ...doc.data() })), nextCursor: result.docs.at(-1) || null };
    },

    async listHistory(id, { pageSize = 50, cursor = null } = {}) {
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new RangeError("pageSize doit être entre 1 et 100");
      const constraints = [sdk.where("objectId", "==", id)];
      if (cursor) {
        if (typeof sdk.startAfter !== "function") throw new TypeError("SDK Firestore incomplet : startAfter");
        constraints.push(sdk.startAfter(cursor));
      }
      constraints.push(sdk.limit(pageSize));
      const result = await sdk.getDocs(sdk.query(sdk.collection(db, COLLECTIONS.revisions), ...constraints));
      return { items: result.docs.map(doc => ({ id: doc.id, ...doc.data() })), nextCursor: result.docs.at(-1) || null };
    }
  });
}
