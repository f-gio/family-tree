import {
  documentPersonMentionKeyId,
  normalizeDocumentPersonMention,
  createDocumentPersonMentionEvent
} from "./document-person-mentions.js";

function requireSdk(sdk) {
  for (const name of ["doc", "runTransaction", "serverTimestamp"]) {
    if (typeof sdk?.[name] !== "function") throw new TypeError(`SDK Firestore incomplet : ${name}`);
  }
}

function nonEmpty(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label} doit être une chaîne non vide`);
  return value;
}

function refsFor(db, sdk) {
  return {
    mention: id => sdk.doc(db, "documentPersonMentions", id),
    key: id => sdk.doc(db, "documentPersonMentionKeys", id),
    document: id => sdk.doc(db, "documents", id),
    person: id => sdk.doc(db, "people", id),
    event: id => sdk.doc(db, "genealogyEvents", id)
  };
}

function eventData(sdk, event, timestamp) {
  return { ...event, createdAt: timestamp };
}

async function snapshotMention(ref, transaction) {
  const snapshot = await transaction.get(ref);
  return snapshot.exists() ? snapshot.data() : null;
}

export function createDocumentPersonMentionStore(db, sdk) {
  requireSdk(sdk);
  const refs = refsFor(db, sdk);

  async function requireReferences(transaction, mention) {
    const [documentSnapshot, personSnapshot] = await Promise.all([
      transaction.get(refs.document(mention.documentId)),
      transaction.get(refs.person(mention.personId))
    ]);
    if (!documentSnapshot.exists() || !personSnapshot.exists()) {
      throw new Error("Le document ou la personne de cette mention n’existe plus.");
    }
  }

  return Object.freeze({
    async create({ id, eventId, data, actorUid }) {
      nonEmpty(id, "mention.id");
      nonEmpty(eventId, "eventId");
      nonEmpty(actorUid, "actorUid");
      const mention = normalizeDocumentPersonMention(data);
      const keyId = documentPersonMentionKeyId(mention);
      return sdk.runTransaction(db, async transaction => {
        const mentionRef = refs.mention(id);
        const keyRef = refs.key(keyId);
        const eventRef = refs.event(eventId);
        const [current, key, existingEvent] = await Promise.all([
          snapshotMention(mentionRef, transaction),
          snapshotMention(keyRef, transaction),
          snapshotMention(eventRef, transaction)
        ]);
        if (current) throw new Error("Cette mention existe déjà.");
        if (key) throw new Error("Une mention strictement identique existe déjà pour ce document.");
        if (existingEvent) throw new Error("Cet événement de mention existe déjà.");
        await requireReferences(transaction, mention);
        const timestamp = sdk.serverTimestamp();
        const record = {
          recordType: "mention", mentionId: id, ...mention,
          status: "active", version: 1, duplicateKeyId: keyId, eventId,
          createdAt: timestamp, createdBy: actorUid,
          updatedAt: timestamp, updatedBy: actorUid
        };
        const lock = {
          recordType: "uniqueKey", keyId, mentionId: id, ...mention,
          createdAt: timestamp, createdBy: actorUid
        };
        const event = eventData(sdk, createDocumentPersonMentionEvent({
          id: eventId, eventType: "documentPersonMention.created", mentionId: id,
          actorUid, newVersionId: eventId, after: record
        }), timestamp);
        transaction.set(mentionRef, record);
        transaction.set(keyRef, lock);
        transaction.set(eventRef, event);
        return { id, ...record };
      });
    },

    async revise({ id, eventId, data, actorUid }) {
      nonEmpty(id, "mention.id");
      nonEmpty(eventId, "eventId");
      nonEmpty(actorUid, "actorUid");
      const nextMention = normalizeDocumentPersonMention(data);
      const nextKeyId = documentPersonMentionKeyId(nextMention);
      return sdk.runTransaction(db, async transaction => {
        const mentionRef = refs.mention(id);
        const eventRef = refs.event(eventId);
        const [current, existingEvent] = await Promise.all([
          snapshotMention(mentionRef, transaction),
          snapshotMention(eventRef, transaction)
        ]);
        if (!current || current.recordType !== "mention" || current.mentionId !== id || current.status !== "active") {
          throw new Error("La mention à modifier n’existe plus.");
        }
        if (existingEvent) throw new Error("Cet événement de mention existe déjà.");
        if (current.documentId !== nextMention.documentId || current.personId !== nextMention.personId) {
          throw new Error("Le document et la personne d’une mention ne peuvent pas être remplacés.");
        }
        await requireReferences(transaction, nextMention);
        const oldKeyRef = refs.key(current.duplicateKeyId);
        const nextKeyRef = refs.key(nextKeyId);
        const [oldKey, nextKey] = await Promise.all([
          snapshotMention(oldKeyRef, transaction),
          nextKeyId === current.duplicateKeyId ? Promise.resolve(null) : snapshotMention(nextKeyRef, transaction)
        ]);
        if (!oldKey || oldKey.mentionId !== id) throw new Error("La clé d’unicité de cette mention est absente.");
        if (nextKey && nextKey.mentionId !== id) {
          throw new Error("Une mention strictement identique existe déjà pour ce document.");
        }
        const timestamp = sdk.serverTimestamp();
        const record = {
          ...current, ...nextMention, version: current.version + 1, duplicateKeyId: nextKeyId,
          eventId, updatedAt: timestamp, updatedBy: actorUid
        };
        const event = eventData(sdk, createDocumentPersonMentionEvent({
          id: eventId, eventType: "documentPersonMention.revised", mentionId: id,
          actorUid, previousVersionId: current.eventId, newVersionId: eventId,
          before: current, after: record
        }), timestamp);
        if (nextKeyId !== current.duplicateKeyId) {
          transaction.delete(oldKeyRef);
          if (!nextKey) transaction.set(nextKeyRef, {
            recordType: "uniqueKey", keyId: nextKeyId, mentionId: id, ...nextMention,
            createdAt: timestamp, createdBy: actorUid
          });
        }
        transaction.update(mentionRef, record);
        transaction.set(eventRef, event);
        return { id, ...record };
      });
    },

    async retract({ id, eventId, actorUid }) {
      nonEmpty(id, "mention.id");
      nonEmpty(eventId, "eventId");
      nonEmpty(actorUid, "actorUid");
      return sdk.runTransaction(db, async transaction => {
        const mentionRef = refs.mention(id);
        const eventRef = refs.event(eventId);
        const [current, event] = await Promise.all([
          snapshotMention(mentionRef, transaction),
          snapshotMention(eventRef, transaction)
        ]);
        if (!current || current.recordType !== "mention" || current.mentionId !== id || current.status !== "active") {
          throw new Error("La mention à retirer n’existe plus.");
        }
        if (event) throw new Error("Cet événement de mention existe déjà.");
        const keyRef = refs.key(current.duplicateKeyId);
        const key = await snapshotMention(keyRef, transaction);
        if (!key || key.mentionId !== id) throw new Error("La clé d’unicité de cette mention est absente.");
        const timestamp = sdk.serverTimestamp();
        const retracted = {
          ...current, status: "retracted", version: current.version + 1, eventId,
          updatedAt: timestamp, updatedBy: actorUid
        };
        const audit = eventData(sdk, createDocumentPersonMentionEvent({
          id: eventId, eventType: "documentPersonMention.retracted", mentionId: id,
          actorUid, previousVersionId: current.eventId, newVersionId: eventId,
          before: current, after: retracted
        }), timestamp);
        transaction.update(mentionRef, retracted);
        transaction.delete(keyRef);
        transaction.set(eventRef, audit);
        return { id, ...retracted };
      });
    }
  });
}
