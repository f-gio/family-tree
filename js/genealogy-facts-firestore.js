/* Persistance transactionnelle des faits généalogiques autonomes (lot 01-D).
   Chaque écriture est atomique tête + révision + événement. Aucune écriture sur
   people, aucune migration et aucun accès réseau hors SDK injecté par l'app. */

import { createGenealogyEvent } from "./genealogy-collaboration.js";
import {
  FACT_LIMITS, FACT_SCHEMA_VERSION, LEGACY_PROFESSION_LINK_FIELD, claimProfessionFactLink,
  createFactData, createFactHead, createFactRevision, planLegacyProfessionConversion
} from "./genealogy-facts.js";

const COLLECTIONS = Object.freeze({
  heads: "genealogyFacts",
  revisions: "genealogyFactRevisions",
  events: "genealogyEvents"
});

function requireSdk(sdk) {
  for (const name of ["doc", "collection", "query", "where", "limit", "getDoc", "getDocs", "runTransaction", "serverTimestamp"]) {
    if (typeof sdk?.[name] !== "function") throw new TypeError(`SDK Firestore incomplet : ${name}`);
  }
}

function eventRecord(sdk, { eventId, factId, actorUid, previousRevisionId, revisionId, reason }) {
  const event = createGenealogyEvent({
    id: eventId,
    eventType: previousRevisionId ? "fact.revised" : "fact.created",
    objectType: "fact",
    objectId: factId,
    actorUid,
    previousVersionId: previousRevisionId,
    newVersionId: revisionId,
    reason
  });
  const { id, ...data } = event;
  return { ...data, createdAt: sdk.serverTimestamp() };
}

function checkReason(reason, label) {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!text || text.length > FACT_LIMITS.reason) throw new TypeError(`Un motif ${label} valide est requis`);
  return text;
}

export function createGenealogyFactStore(db, sdk) {
  requireSdk(sdk);
  if (typeof sdk.businessCommand !== "function") throw new TypeError("La callable métier est obligatoire pour les écritures de faits");
  const stamp = () => sdk.serverTimestamp();
  const headRef = id => sdk.doc(db, COLLECTIONS.heads, id);
  const revisionRef = id => sdk.doc(db, COLLECTIONS.revisions, id);
  const eventRef = id => sdk.doc(db, COLLECTIONS.events, id);

  function headDocument(head, revisionId, eventId, actorUid, timestamp, version) {
    return {
      subjectKind: head.subjectKind,
      subjectId: head.subjectId,
      factType: head.factType,
      revisionId,
      version,
      schemaVersion: FACT_SCHEMA_VERSION,
      state: head.state,
      legacyOrigin: head.legacyOrigin,
      createdAt: timestamp,
      createdBy: actorUid,
      updatedAt: timestamp,
      updatedBy: actorUid,
      eventId
    };
  }

  function revisionDocument(revision, revisionId, authorUid, timestamp) {
    return {
      objectId: revision.objectId,
      revisionNumber: revision.revisionNumber,
      schemaVersion: FACT_SCHEMA_VERSION,
      previousRevisionId: revision.previousRevisionId,
      authorUid,
      createdAt: timestamp,
      data: revision.data,
      eventId: revision.eventId
    };
  }

  async function assertSubjectExists(transaction, subjectKind, subjectId) {
    if (subjectKind !== "person") throw new TypeError("Seul un sujet personne est pris en charge");
    const snapshot = await transaction.get(sdk.doc(db, "people", subjectId));
    if (!snapshot.exists()) throw new Error("La personne sujet de ce fait n'existe plus.");
    return snapshot;
  }

  return Object.freeze({
    async create({ id, subjectId, factType, revisionId, eventId, data, actorUid, reason = "Création d’un fait généalogique" }) {
      const snapshot = createFactData({ ...data, factType });
      const reasonText = checkReason(reason, "de création");
      const head = createFactHead({ id, subjectKind: "person", subjectId, factType, revisionId, version: 1 });
      const revision = createFactRevision({ id: revisionId, factId: id, revisionNumber: 1, data: snapshot, eventId });
      return sdk.businessCommand("fact.create", { id, subjectId, revisionId, eventId, data: snapshot, reason: reasonText });
      /* La transaction historique reste supprimée ci-dessous : aucune écriture
         directe parallèle n'est conservée. */
      return sdk.runTransaction(db, async transaction => {
        const [existingHead, existingRevision, existingEvent] = await Promise.all([
          transaction.get(headRef(id)), transaction.get(revisionRef(revisionId)), transaction.get(eventRef(eventId))
        ]);
        if (existingHead.exists() || existingRevision.exists() || existingEvent.exists()) {
          throw new Error("Identifiant de fait, de révision ou d’événement déjà utilisé.");
        }
        await assertSubjectExists(transaction, head.subjectKind, head.subjectId);
        const timestamp = stamp();
        transaction.set(headRef(id), headDocument(head, revisionId, eventId, actorUid, timestamp, 1));
        transaction.set(revisionRef(revisionId), revisionDocument(revision, revisionId, actorUid, timestamp));
        transaction.set(eventRef(eventId), eventRecord(sdk, {
          eventId, factId: id, actorUid, previousRevisionId: null, revisionId, reason: reasonText
        }));
        return { id, revisionId, version: 1, legacyOrigin: head.legacyOrigin };
      });
    },

    async revise({ id, expectedRevisionId, revisionId, eventId, data, actorUid, reason }) {
      const reasonText = checkReason(reason, "de correction");
      return sdk.businessCommand("fact.revise", { id, expectedRevisionId, revisionId, eventId, data, reason: reasonText });
      return sdk.runTransaction(db, async transaction => {
        const current = await transaction.get(headRef(id));
        if (!current.exists()) throw new Error("Fait généalogique introuvable.");
        const head = current.data();
        if (head.revisionId !== expectedRevisionId) {
          throw new Error("La version officielle a changé pendant l’opération ; aucune écriture n’a été effectuée.");
        }
        const previousRevision = await transaction.get(revisionRef(expectedRevisionId));
        const newRevision = await transaction.get(revisionRef(revisionId));
        const event = await transaction.get(eventRef(eventId));
        if (!previousRevision.exists() || previousRevision.data().objectId !== id) {
          throw new Error("La révision courante est absente ou appartient à un autre objet.");
        }
        if (newRevision.exists() || event.exists()) throw new Error("Identifiant de révision ou d’événement déjà utilisé.");
        if (!["person"].includes(head.subjectKind)) throw new TypeError("Sujet de fait non pris en charge");
        const snapshot = createFactData({ ...data, factType: head.factType });
        const revision = createFactRevision({
          id: revisionId, factId: id, revisionNumber: head.version + 1,
          previousRevisionId: expectedRevisionId, data: snapshot, eventId
        });
        await transaction.get(sdk.doc(db, "people", head.subjectId));
        const version = head.version + 1;
        const timestamp = stamp();
        transaction.update(headRef(id), {
          revisionId, version, updatedAt: timestamp, updatedBy: actorUid, eventId
        });
        transaction.set(revisionRef(revisionId), revisionDocument(revision, revisionId, actorUid, timestamp));
        transaction.set(eventRef(eventId), eventRecord(sdk, {
          eventId, factId: id, actorUid, previousRevisionId: expectedRevisionId, revisionId, reason: reasonText
        }));
        return { id, revisionId, version };
      });
    },

    async retract({ id, expectedRevisionId, revisionId, eventId, reason }) {
      const reasonText = checkReason(reason, "de retrait");
      return sdk.businessCommand("fact.retract", { id, expectedRevisionId, revisionId, eventId, reason: reasonText });
    },

    /**
     * Conversion INDIVIDUELLE et explicite d'une entrée profession historique.
     * La transaction relit la personne, identifie sans ambiguïté l'entrée
     * observée, refuse une conversion concurrente ou déjà effectuée, puis crée la
     * tête, la première révision et l'événement. Aucun champ de people n'est
     * écrit : la correspondance est portée par `legacyOrigin` sur la tête.
     * L'opération est idempotente.
     */
    async convertLegacyProfession({ personId, entryIndex = null, entryId = null, factId, revisionId, eventId, actorUid, reason }) {
      const reasonText = checkReason(reason, "de conversion");
      const entries = await sdk.getDoc(sdk.doc(db, "people", personId));
      if (!entries.exists()) throw new Error("La personne cible n’existe plus.");
      const sourceEntries = Array.isArray(entries.data().professions) ? entries.data().professions : [];
      const { planLegacyProfessionConversion } = await import("./genealogy-facts.js");
      const plan = planLegacyProfessionConversion({ personId, entries: sourceEntries, entryIndex, entryId });
      if (!plan.ok) throw new Error(plan.message);
      return sdk.businessCommand("fact.convert-profession", {
        personId, entryIndex, entryId, expectedFingerprint: plan.fingerprint,
        factId, revisionId, eventId, reason: reasonText
      });
      /* Le serveur relit l'entrée dans sa transaction; le snapshot client ne
         sert qu'à afficher une erreur anticipée et ne fait jamais autorité. */
      return sdk.runTransaction(db, async transaction => {
        const personSnapshot = await transaction.get(sdk.doc(db, "people", personId));
        if (!personSnapshot.exists()) throw new Error("La personne cible n’existe plus.");
        const entries = Array.isArray(personSnapshot.data().professions) ? personSnapshot.data().professions : [];
        const plan = planLegacyProfessionConversion({ personId, entries, entryIndex, entryId });
        if (!plan.ok) throw new Error(plan.message);

        const existingFact = await transaction.get(headRef(factId));
        const existingRevision = await transaction.get(revisionRef(revisionId));
        const existingEvent = await transaction.get(eventRef(eventId));
        const links = claimProfessionFactLink(personSnapshot.data()[LEGACY_PROFESSION_LINK_FIELD], {
          factId, entryKey: plan.entryKey
        });
        if (links === null) {
          throw new Error("Cette entrée historique est déjà convertie par un autre fait.");
        }
        if (existingFact.exists()) {
          const origin = existingFact.data().legacyOrigin;
          const same = origin && origin.entryFingerprint === plan.fingerprint
            && (origin.entryId ?? null) === plan.entryId;
          if (same) {
            return {
              id: factId, alreadyConverted: true, revisionId: existingFact.data().revisionId,
              version: existingFact.data().version, legacyOrigin: origin
            };
          }
          throw new Error("Un fait occupe déjà cette entrée historique ; aucune conversion concurrente n’est acceptée.");
        }
        if (existingRevision.exists() || existingEvent.exists()) {
          throw new Error("Identifiant de révision ou d’événement déjà utilisé.");
        }

        const head = createFactHead({
          id: factId, subjectKind: "person", subjectId: personId, factType: "profession",
          revisionId, version: 1, legacyOrigin: plan.legacyOrigin
        });
        const revision = createFactRevision({
          id: revisionId, factId: factId, revisionNumber: 1, data: plan.data, eventId
        });
        const timestamp = stamp();
        /* La revendication est écrite sur LA fiche personne : deux conversions
           concurrentes se disputent ce même document et Firestore ne peut en
           valider qu'une seule. C'est le verrou d'exclusivité de la transition. */
        transaction.update(sdk.doc(db, "people", personId), {
          [LEGACY_PROFESSION_LINK_FIELD]: links, updatedBy: actorUid
        });
        transaction.set(headRef(factId), headDocument(head, revisionId, eventId, actorUid, timestamp, 1));
        transaction.set(revisionRef(revisionId), revisionDocument(revision, revisionId, actorUid, timestamp));
        transaction.set(eventRef(eventId), eventRecord(sdk, {
          eventId, factId, actorUid, previousRevisionId: null, revisionId, reason: reasonText
        }));
        return { id: factId, revisionId, version: 1, legacyOrigin: head.legacyOrigin, convertedEntryIndex: plan.entryIndex };
      });
    },

    async getCurrent(id) {
      const snapshot = await sdk.getDoc(headRef(id));
      if (!snapshot.exists()) return null;
      const head = { id: snapshot.id, ...snapshot.data() };
      const revisionSnapshot = await sdk.getDoc(revisionRef(head.revisionId));
      if (!revisionSnapshot.exists()) throw new Error("Révision courante introuvable.");
      return { head, revision: { id: revisionSnapshot.id, ...revisionSnapshot.data() } };
    },

    async listBySubject(subjectId, { factType = null, state = "active", pageSize = 50, cursor = null } = {}) {
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new RangeError("pageSize doit être entre 1 et 100");
      // Requête mono-champ (subjectId) : aucun index composite n'est exigé ; le
      // type et l'état sont affinés en mémoire sur une page bornée.
      const constraints = [sdk.where("subjectId", "==", subjectId)];
      if (cursor) {
        if (typeof sdk.startAfter !== "function") throw new TypeError("SDK Firestore incomplet : startAfter");
        constraints.push(sdk.startAfter(cursor));
      }
      constraints.push(sdk.limit(pageSize));
      const result = await sdk.getDocs(sdk.query(sdk.collection(db, COLLECTIONS.heads), ...constraints));
      const items = result.docs.map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(head => (!factType || head.factType === factType) && (!state || head.state === state));
      return { items, nextCursor: result.docs.at(-1) || null };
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
