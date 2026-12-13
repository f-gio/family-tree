import { createHash } from "node:crypto";
import { HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { validateGenealogyProof } from "../shared/js/genealogy-proofs.js";
import { assertionKindCompatibleWithFact } from "../shared/js/justification-compatibility.js";
import { createProposalDraft } from "../shared/js/genealogy-collaboration.js";
import {
  normalizeDocumentPersonMention, documentPersonMentionKeyId, createDocumentPersonMentionEvent
} from "../shared/js/document-person-mentions.js";
import {
  beginPersonFilePreparation, writePersonFileChunk, sealPersonFilePreparation, abandonPersonFilePreparation
} from "./person-file-preparation.js";

const ID = value => typeof value === "string" && value.trim().length > 0
  && value.length <= 128 && !value.includes("/");
const object = value => value && typeof value === "object" && !Array.isArray(value);
const PROOF_CONCLUSION_DEPENDENCY_MESSAGE = "Ce justificatif est utilisé par une ou plusieurs conclusions. Pour préserver la cohérence de vos recherches, vous devez d'abord modifier les conclusions concernées avant de pouvoir supprimer ce justificatif.";
const OFFICIAL_DELETION_IN_PROGRESS_MESSAGE = "Un justificatif est en cours de suppression. Rechargez avant de modifier cette conclusion ou la fiche Personne.";

function invalid(message) { throw new HttpsError("invalid-argument", message); }
function precondition(message) { throw new HttpsError("failed-precondition", message); }
function ref(db, collection, id) {
  if (!ID(id)) invalid(`Identifiant invalide pour ${collection}.`);
  return db.doc(`${collection}/${id}`);
}
function exactKeys(value, allowed, label) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid(`${label} contient des champs inattendus.`);
  }
}
function validateReason(reason) {
  if (typeof reason !== "string" || !reason.trim() || reason.length > 2000) invalid("Un motif valide est requis.");
  return reason.trim();
}
function timestamp() { return new Date(); }
function eventData({ eventId, eventType, objectType, objectId, actorUid, previousVersionId = null, newVersionId, reason }) {
  return {
    eventType, objectType, objectId, actorUid, previousVersionId, newVersionId,
    reason, createdAt: timestamp()
  };
}

export async function requireBusinessAdministrator(db, auth) {
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Connectez-vous pour cette opération.");
  const [user, access] = await Promise.all([
    db.doc(`users/${auth.uid}`).get(), db.doc("settings/access").get()
  ]);
  const approvedAdmin = user.exists && user.data().status === "approved" && user.data().role === "admin";
  const primaryAdmin = access.exists && access.data().primaryAdminUid === auth.uid;
  if (!approvedAdmin && !primaryAdmin) {
    throw new HttpsError("permission-denied", "Un compte administrateur approuvé est requis.");
  }
  return auth.uid;
}

export async function requireBusinessApprovedUser(db, auth) {
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Connectez-vous pour cette opération.");
  const [user, access] = await Promise.all([
    db.doc(`users/${auth.uid}`).get(), db.doc("settings/access").get()
  ]);
  const approved = user.exists && user.data().status === "approved";
  const primaryAdmin = access.exists && access.data().primaryAdminUid === auth.uid;
  if (!approved && !primaryAdmin) {
    throw new HttpsError("permission-denied", "Un compte approuvé est requis.");
  }
  return auth.uid;
}

const APPROVED_BUSINESS_COMMANDS = new Set([
  "person.edit-session", "person.file-begin", "person.file-chunk", "person.file-seal", "person.file-abandon"
]);
export async function requireBusinessCommandAccess(db, auth, commandName) {
  return APPROVED_BUSINESS_COMMANDS.has(commandName)
    ? requireBusinessApprovedUser(db, auth)
    : requireBusinessAdministrator(db, auth);
}

function validateAssertion(data) {
  exactKeys(data, [
    "schemaVersion", "documentId", "sourceId", "kind", "infoLabel", "literalValue", "normalizedValue",
    "translation", "interpretation", "subjects", "subjectPersonIds", "references",
    "eventDateInfo", "referenceDateInfo", "actDateInfo", "collectionDateInfo",
    "attestedPeriod", "readingUncertainty", "identificationUncertainty",
    "interpretationUncertainty", "comments"
  ], "L’affirmation");
  if (!ID(data.documentId) || (data.sourceId !== null && data.sourceId !== undefined && !ID(data.sourceId))) invalid("Document ou source invalide.");
  const kinds = ["person-name", "date", "place", "occupation", "event", "relationship", "administrative-reference", "free-text"];
  const uncertainties = ["certain", "uncertain", "unknown", "partial", "illegible"];
  const roles = ["subject", "parent", "child", "partner", "witness", "informant", "official", "mentioned", "other"];
  if (!kinds.includes(data.kind) || !Array.isArray(data.subjects) || data.subjects.length > 20
    || !Array.isArray(data.references) || data.references.length > 20) invalid("Structure de l’affirmation invalide.");
  const seen = new Set(), subjects = [];
  for (const subject of data.subjects) {
    exactKeys(subject, ["personId", "role", "identification", "label", "identificationUncertainty"], "Un sujet");
    const personId = subject.personId ?? null;
    if (personId !== null && !ID(personId)) invalid("Identifiant de sujet invalide.");
    if (personId && seen.has(personId)) invalid("Une personne ne peut apparaître deux fois dans les sujets.");
    if (personId) seen.add(personId);
    const role = subject.role ?? "subject";
    const identification = subject.identification ?? (personId ? "identified" : "unidentified");
    const identificationUncertainty = subject.identificationUncertainty ?? "certain";
    if (!roles.includes(role) || !["identified", "unidentified", "uncertain"].includes(identification)
      || !uncertainties.includes(identificationUncertainty) || (personId && identification === "unidentified")) {
      invalid("Rôle ou identification de sujet invalide.");
    }
    if (typeof (subject.label ?? "") !== "string" || (subject.label ?? "").length > 500) invalid("Libellé de sujet invalide.");
    subjects.push({ personId, role, identification, label: subject.label ?? "", identificationUncertainty });
  }
  const subjectPersonIds = [...new Set(subjects.map(subject => subject.personId).filter(Boolean))].sort();
  const references = data.references.map(reference => {
    exactKeys(reference, ["documentId", "pageId", "passageId", "photographId", "zone", "transcriptionRevisionId", "citation", "referenceUncertainty"], "Une référence");
    const documentId = reference.documentId ?? data.documentId;
    if (documentId !== data.documentId) invalid("Une référence doit appartenir au document d’origine.");
    if (reference.referenceUncertainty !== undefined && !uncertainties.includes(reference.referenceUncertainty)) invalid("Incertitude de référence invalide.");
    if (reference.citation !== undefined && (typeof reference.citation !== "string" || reference.citation.length > 2000)) invalid("Citation trop longue.");
    if ((reference.passageId || reference.transcriptionRevisionId) && (!ID(reference.pageId) || !ID(reference.transcriptionRevisionId))) invalid("Un passage exige une page et une révision de transcription exacte.");
    return { documentId, pageId: reference.pageId ?? null, passageId: reference.passageId ?? null,
      photographId: reference.photographId ?? null, zone: reference.zone ?? null,
      transcriptionRevisionId: reference.transcriptionRevisionId ?? null, citation: reference.citation ?? "",
      referenceUncertainty: reference.referenceUncertainty ?? "certain" };
  });
  const textFields = ["literalValue", "normalizedValue", "translation", "interpretation", "comments"];
  for (const key of textFields) {
    const max = key === "normalizedValue" ? 1000 : key === "comments" ? 4000 : 5000;
    if (data[key] !== null && data[key] !== undefined && (typeof data[key] !== "string" || data[key].length > max)) invalid(`${key} invalide.`);
  }
  /* Intitulé documentaire libre (lot 01-F finalisation) : facultatif, non vide,
     borné — il nomme l'information quand le type générique ne suffit pas. */
  if (data.infoLabel !== null && data.infoLabel !== undefined
    && (typeof data.infoLabel !== "string" || !data.infoLabel.trim() || data.infoLabel.length > 200)) {
    invalid("Intitulé documentaire invalide.");
  }
  for (const key of ["readingUncertainty", "identificationUncertainty", "interpretationUncertainty"]) {
    if (data[key] !== undefined && !uncertainties.includes(data[key])) invalid(`${key} invalide.`);
  }
  return {
    schemaVersion: 1, documentId: data.documentId, sourceId: data.sourceId ?? null,
    kind: data.kind, infoLabel: data.infoLabel ?? null,
    literalValue: data.literalValue ?? null, normalizedValue: data.normalizedValue ?? null,
    translation: data.translation ?? null, interpretation: data.interpretation ?? null,
    subjects, subjectPersonIds, references,
    eventDateInfo: data.eventDateInfo ?? null, referenceDateInfo: data.referenceDateInfo ?? null,
    actDateInfo: data.actDateInfo ?? null, collectionDateInfo: data.collectionDateInfo ?? null,
    attestedPeriod: data.attestedPeriod ?? null,
    readingUncertainty: data.readingUncertainty ?? "certain",
    identificationUncertainty: data.identificationUncertainty ?? "certain",
    interpretationUncertainty: data.interpretationUncertainty ?? "certain",
    comments: data.comments ?? ""
  };
}

async function validateAssertionReferences(tx, db, data, { projectedDocuments = new Set() } = {}) {
  const paths = new Set([`documents/${data.documentId}`]);
  if (data.sourceId) paths.add(`sourceDocuments/${data.sourceId}`);
  for (const id of data.subjectPersonIds) paths.add(`people/${id}`);
  for (const item of data.references) if (item.transcriptionRevisionId) paths.add(`transcriptionRevisions/${item.transcriptionRevisionId}`);
  const refs = [...paths].map(path => db.doc(path));
  const snaps = await Promise.all(refs.map(item => tx.get(item)));
  const byPath = new Map(refs.map((item, index) => [item.path, snaps[index]]));
  if (snaps.some((snapshot, index) => !snapshot.exists
    && !(refs[index].path === `documents/${data.documentId}` && projectedDocuments.has(data.documentId)))) {
    precondition("Une référence de l’affirmation n’existe plus.");
  }
  if (data.sourceId) {
    const sourceData = byPath.get(`sourceDocuments/${data.sourceId}`).data()?.data;
    if (!Array.isArray(sourceData?.documentIds) || !sourceData.documentIds.includes(data.documentId)) precondition("La source n’est pas liée au document.");
  }
  for (const item of data.references) {
    if (!item.transcriptionRevisionId) continue;
    const revision = byPath.get(`transcriptionRevisions/${item.transcriptionRevisionId}`).data();
    if (item.passageId && !revision?.data?.passages?.some(passage => passage.id === item.passageId)) {
      precondition("Le passage n’appartient pas à la révision citée.");
    }
  }
}

function writeCreatedAssertion(tx, { id, revisionId, eventId, data, reason, uid, head, revision, event }) {
  const now = timestamp();
  tx.create(head, { documentId: data.documentId, sourceId: data.sourceId, subjectPersonIds: data.subjectPersonIds,
    revisionId, version: 1, schemaVersion: 1, state: "active", createdAt: now, createdBy: uid,
    updatedAt: now, updatedBy: uid, eventId });
  tx.create(revision, { objectId: id, revisionNumber: 1, schemaVersion: 1, previousRevisionId: null,
    authorUid: uid, createdAt: now, data, eventId });
  tx.create(event, eventData({ eventId, eventType: "assertion.created", objectType: "assertion", objectId: id,
    actorUid: uid, newVersionId: revisionId, reason }));
}

async function createAssertion({ db, uid, payload }) {
  exactKeys(payload, ["id", "revisionId", "eventId", "data", "reason"], "La commande");
  const { id, revisionId, eventId } = payload;
  const data = validateAssertion(payload.data), reason = validateReason(payload.reason);
  const headRef = ref(db, "genealogyAssertions", id), revisionRef = ref(db, "genealogyAssertionRevisions", revisionId);
  const eventRef = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [head, revision, event] = await Promise.all([tx.get(headRef), tx.get(revisionRef), tx.get(eventRef)]);
    if (head.exists || revision.exists || event.exists) {
      if (head.exists && head.data().eventId === eventId && head.data().revisionId === revisionId) return { id, revisionId, version: 1, idempotent: true };
      precondition("Identifiant déjà utilisé.");
    }
    await validateAssertionReferences(tx, db, data);
    writeCreatedAssertion(tx, { id, revisionId, eventId, data, reason, uid,
      head: headRef, revision: revisionRef, event: eventRef });
    return { id, revisionId, version: 1 };
  });
}

async function reviseAssertion({ db, uid, payload }) {
  exactKeys(payload, ["id", "expectedRevisionId", "revisionId", "eventId", "data", "reason"], "La commande");
  const { id, expectedRevisionId, revisionId, eventId } = payload;
  const data = validateAssertion(payload.data), reason = validateReason(payload.reason);
  const headRef = ref(db, "genealogyAssertions", id), revisionRef = ref(db, "genealogyAssertionRevisions", revisionId);
  const previousRef = ref(db, "genealogyAssertionRevisions", expectedRevisionId), eventRef = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [headSnap, previous, next, event] = await Promise.all([tx.get(headRef), tx.get(previousRef), tx.get(revisionRef), tx.get(eventRef)]);
    if (headSnap.exists && headSnap.data().revisionId === revisionId && headSnap.data().eventId === eventId) {
      return { id, revisionId, version: headSnap.data().version, idempotent: true };
    }
    if (!headSnap.exists || headSnap.data().revisionId !== expectedRevisionId || !previous.exists
      || previous.data().objectId !== id) precondition("L’affirmation a changé : la version attendue n’est plus la version courante.");
    if (headSnap.data().state !== "active") precondition("Une information retirée ne peut plus être modifiée.");
    if (headSnap.data().documentId !== data.documentId || (headSnap.data().sourceId ?? null) !== data.sourceId) precondition("Le document et la source sont immuables.");
    if (next.exists || event.exists) {
      if (headSnap.data().revisionId === revisionId && headSnap.data().eventId === eventId) return { id, revisionId, version: headSnap.data().version, idempotent: true };
      precondition("Identifiant de révision ou d’événement déjà utilisé.");
    }
    await validateAssertionReferences(tx, db, data);
    const version = headSnap.data().version + 1, now = timestamp();
    tx.update(headRef, { subjectPersonIds: data.subjectPersonIds, revisionId, version, updatedAt: now, updatedBy: uid, eventId });
    tx.create(revisionRef, { objectId: id, revisionNumber: version, schemaVersion: 1, previousRevisionId: expectedRevisionId, authorUid: uid, createdAt: now, data, eventId });
    tx.create(eventRef, eventData({ eventId, eventType: "assertion.revised", objectType: "assertion", objectId: id,
      actorUid: uid, previousVersionId: expectedRevisionId, newVersionId: revisionId, reason }));
    return { id, revisionId, version };
  });
}

async function retractAssertion({ db, uid, payload }) {
  exactKeys(payload, ["id", "expectedRevisionId", "revisionId", "eventId", "reason"], "La commande");
  const { id, expectedRevisionId, revisionId, eventId } = payload;
  const reason = validateReason(payload.reason);
  const head = ref(db, "genealogyAssertions", id);
  const previous = ref(db, "genealogyAssertionRevisions", expectedRevisionId);
  const revision = ref(db, "genealogyAssertionRevisions", revisionId);
  const event = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [h, p, n, e] = await Promise.all([tx.get(head), tx.get(previous), tx.get(revision), tx.get(event)]);
    if (h.exists && h.data().state === "retracted" && h.data().revisionId === revisionId
      && h.data().eventId === eventId) {
      return { id, revisionId, version: h.data().version, idempotent: true };
    }
    if (!h.exists || h.data().revisionId !== expectedRevisionId || !p.exists || p.data().objectId !== id) {
      precondition("L’information a changé : la révision attendue n’est plus courante.");
    }
    if (h.data().state !== "active") precondition("Seule une information active peut être retirée.");
    if (n.exists || e.exists) precondition("Identifiant de révision ou d’événement déjà utilisé.");
    // Sans réexamen atomique des dépendances, conserver intégralement l'information.
    // Les lectures transactionnelles et le contrôle de tête des Rules protègent
    // aussi contre un nouveau rattachement concurrent.
    const proofs = await tx.get(db.collection("genealogyProofs").where("data.assertionId", "==", id).limit(450));
    const conclusions = await tx.get(db.collection("factConclusions").limit(450));
    if (proofs.size === 450 || conclusions.size === 450) {
      precondition("Retrait bloqué : le volume des dépendances dépasse la limite de vérification sûre. Aucune donnée n’a été modifiée.");
    }
    const linkedProofs = proofs.docs.filter(snapshot => snapshot.data().data?.linkState !== "detached");
    const dependentConclusions = conclusions.docs.filter(snapshot => {
      const data = snapshot.data().data || {};
      const value = data.revision || data;
      return (value.examinedAssertionIds || []).includes(id)
        || (value.examinedAssertionRevisions || []).some(reference => reference.assertionId === id);
    });
    if (linkedProofs.length || dependentConclusions.length) {
      precondition(`Retrait bloqué : ${linkedProofs.length} justificatif(s) encore rattaché(s) et ${dependentConclusions.length} conclusion(s) référencent cette information. Détachez d’abord le justificatif ou résolvez le réexamen des conclusions; aucune référence historique n’a été modifiée.`);
    }
    const now = timestamp(), version = h.data().version + 1;
    tx.update(head, { state: "retracted", revisionId, version, updatedAt: now, updatedBy: uid, eventId });
    tx.create(revision, {
      objectId: id, revisionNumber: version, schemaVersion: 1,
      previousRevisionId: expectedRevisionId, authorUid: uid, createdAt: now,
      data: p.data().data, eventId
    });
    tx.create(event, eventData({
      eventId, eventType: "assertion.retracted", objectType: "assertion", objectId: id,
      actorUid: uid, previousVersionId: expectedRevisionId, newVersionId: revisionId, reason
    }));
    return { id, revisionId, version };
  });
}

function validateFactData(data) {
  exactKeys(data, ["schemaVersion", "factType", "label", "dateInfo", "place", "attributes"], "Le fait");
  if ((data.factType !== undefined && data.factType !== "profession")
    || typeof data.label !== "string" || !data.label.trim() || data.label.length > 300) invalid("Fait invalide.");
  if (data.place != null && (typeof data.place !== "string" || data.place.length > 500)) invalid("Lieu invalide.");
  if (!object(data.attributes ?? {})) invalid("Attributs invalides.");
  const attributes = data.attributes ?? {};
  if (Object.keys(attributes).length > 16 || Object.entries(attributes).some(([key, value]) => !key.trim() || key.length > 40 || (value !== null && (typeof value !== "string" || value.length > 500)))) invalid("Attributs invalides.");
  return { schemaVersion: 1, factType: "profession", label: data.label, dateInfo: data.dateInfo ?? null, place: data.place ?? null, attributes };
}
async function createFact({ db, uid, payload }) {
  exactKeys(payload, ["id", "subjectId", "revisionId", "eventId", "data", "reason"], "La commande");
  const { id, subjectId, revisionId, eventId } = payload, data = validateFactData(payload.data), reason = validateReason(payload.reason);
  const head = ref(db, "genealogyFacts", id), rev = ref(db, "genealogyFactRevisions", revisionId), event = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [oldHead, oldRev, oldEvent, person] = await Promise.all([tx.get(head), tx.get(rev), tx.get(event), tx.get(ref(db, "people", subjectId))]);
    if (!person.exists) precondition("La personne n’existe plus.");
    if (oldHead.exists || oldRev.exists || oldEvent.exists) {
      if (oldHead.exists && oldHead.data().eventId === eventId) return { id, revisionId: oldHead.data().revisionId, version: oldHead.data().version, idempotent: true };
      precondition("Identifiant déjà utilisé.");
    }
    const now = timestamp();
    tx.create(head, { subjectKind: "person", subjectId, factType: data.factType, revisionId, version: 1, schemaVersion: 1,
      state: "active", legacyOrigin: null, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid, eventId });
    tx.create(rev, { objectId: id, revisionNumber: 1, schemaVersion: 1, previousRevisionId: null, authorUid: uid, createdAt: now, data, eventId });
    tx.create(event, eventData({ eventId, eventType: "fact.created", objectType: "fact", objectId: id, actorUid: uid, newVersionId: revisionId, reason }));
    return { id, revisionId, version: 1 };
  });
}
function factMutationRefs(db, operation) {
  return {
    operation, head: ref(db, "genealogyFacts", operation.id),
    previous: ref(db, "genealogyFactRevisions", operation.expectedRevisionId),
    next: ref(db, "genealogyFactRevisions", operation.revisionId),
    event: ref(db, "genealogyEvents", operation.eventId)
  };
}

function prepareFactMutation(state, { personId = null } = {}) {
  const { operation, headSnap, previousSnap, nextSnap, eventSnap } = state;
  const current = headSnap.exists ? headSnap.data() : null;
  if (!current || current.revisionId !== operation.expectedRevisionId
    || !previousSnap.exists || previousSnap.data().objectId !== operation.id
    || (personId && (current.subjectKind !== "person" || current.subjectId !== personId || current.state !== "active"))) {
    precondition(personId
      ? "Un fait a changé ou n’appartient plus à cette personne. Aucune modification de la session n’a été appliquée."
      : "Le fait a changé : la révision attendue n’est plus courante.");
  }
  if (operation.action === "retract" && current.state !== "active") precondition("Seul un fait actif peut être retiré.");
  if (nextSnap.exists || eventSnap.exists) precondition("Un identifiant de révision ou d’événement est déjà utilisé.");
  return {
    version: current.version + 1,
    data: operation.action === "revise" ? validateFactData(operation.data) : previousSnap.data().data,
    reason: validateReason(operation.reason)
  };
}

function writeFactMutation(tx, state, uid) {
  const { operation, head, next, event, write } = state;
  const now = timestamp();
  tx.update(head, {
    ...(operation.action === "retract" ? { state: "retracted" } : {}),
    revisionId: operation.revisionId, version: write.version, updatedAt: now, updatedBy: uid, eventId: operation.eventId
  });
  tx.create(next, {
    objectId: operation.id, revisionNumber: write.version, schemaVersion: 1,
    previousRevisionId: operation.expectedRevisionId, authorUid: uid, createdAt: now,
    data: write.data, eventId: operation.eventId
  });
  tx.create(event, eventData({
    eventId: operation.eventId, eventType: operation.action === "revise" ? "fact.revised" : "fact.retracted",
    objectType: "fact", objectId: operation.id, actorUid: uid,
    previousVersionId: operation.expectedRevisionId, newVersionId: operation.revisionId, reason: write.reason
  }));
}

async function mutateFact({ db, uid, payload }, action) {
  exactKeys(payload, ["id", "expectedRevisionId", "revisionId", "eventId", "reason",
    ...(action === "revise" ? ["data"] : [])], "La commande");
  if (action === "revise") validateFactData(payload.data);
  validateReason(payload.reason);
  const operation = { ...payload, action };
  const refs = factMutationRefs(db, operation);
  return db.runTransaction(async tx => {
    const [headSnap, previousSnap, nextSnap, eventSnap] = await Promise.all(
      [refs.head, refs.previous, refs.next, refs.event].map(item => tx.get(item)));
    if (headSnap.exists && headSnap.data().revisionId === operation.revisionId
      && headSnap.data().eventId === operation.eventId
      && (action !== "retract" || headSnap.data().state === "retracted")) {
      return { id: operation.id, revisionId: operation.revisionId, version: headSnap.data().version, idempotent: true };
    }
    const state = { ...refs, headSnap, previousSnap, nextSnap, eventSnap };
    state.write = prepareFactMutation(state);
    writeFactMutation(tx, state, uid);
    return { id: operation.id, revisionId: operation.revisionId, version: state.write.version };
  });
}
const reviseFact = context => mutateFact(context, "revise");
const retractFact = context => mutateFact(context, "retract");

function legacyCore(entry) {
  const keys = ["id", "label", "dateInfo", "year", "place", "kind", "source", "comment"];
  return Object.fromEntries(keys.filter(key => Object.hasOwn(entry, key)).sort().map(key => [key, entry[key]]));
}
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function validSessionGenealogyDate(value) {
  if (!object(value) || typeof value.type !== "string") return false;
  if (value.type === "unknown") return true;
  if (value.type === "exact") return typeof value.value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.value);
  if (value.type === "year" || value.type === "about") {
    return Number.isInteger(value.year) && value.year >= 1 && value.year <= 9999;
  }
  if (value.type === "before" || value.type === "after") {
    return (typeof value.value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.value))
      || (Number.isInteger(value.year) && value.year >= 1 && value.year <= 9999);
  }
  return value.type === "between" && Number.isInteger(value.from) && Number.isInteger(value.to)
    && value.from >= 1 && value.to <= 9999 && value.from <= value.to;
}

const PERSON_SESSION_LIST_FIELDS = new Set([
  "residences", "professions", "lifeEvents", "birthAttestations", "deathAttestations"
]);
const PERSON_SESSION_FAMILY_FIELDS = new Set([
  "partnerIds", "childIds", "parentChildLinks", "relationType", "unionDateInfo",
  "unionPlace", "unionPlaceInfo", "endType", "endDateInfo", "endPlace",
  "endPlaceInfo", "marriageAttestations", "marriageDate", "marriagePlace",
  "divorceDate", "separationDate"
]);
function validateLegacyList(field, value) {
  if (!Array.isArray(value) || value.length > 1000) invalid(`La liste ${field} est invalide.`);
  const ids = new Set();
  for (const item of value) {
    if (!object(item)) invalid(`Une entrée de ${field} est invalide.`);
    if (field.endsWith("Attestations") && !ID(item.id)) invalid(`Identifiant de justificatif invalide dans ${field}.`);
    if (item.id !== undefined) {
      if (!ID(item.id) || ids.has(item.id)) invalid(`Identifiant invalide ou dupliqué dans ${field}.`);
      ids.add(item.id);
    }
    if (item.attestations !== undefined) {
      if (!Array.isArray(item.attestations) || item.attestations.length > 200) invalid("Liste de justificatifs invalide.");
      const attestationIds = new Set();
      for (const attestation of item.attestations) {
        if (!object(attestation) || !ID(attestation.id) || attestationIds.has(attestation.id)) {
          invalid("Justificatif invalide ou dupliqué.");
        }
        attestationIds.add(attestation.id);
      }
    }
  }
}
function validateSessionFamilyPatch(change) {
  exactKeys(change, ["id", "action", "expected", "data", "deleteFields"], "Un changement familial");
  if (!ID(change.id) || !["create", "update"].includes(change.action) || !object(change.data)) invalid("Changement familial invalide.");
  const data = change.data;
  if (Object.keys(data).some(key => !PERSON_SESSION_FAMILY_FIELDS.has(key))) invalid("Le changement familial contient un champ interdit.");
  const deleteFields = change.deleteFields ?? [];
  if (!Array.isArray(deleteFields) || deleteFields.some(key => !PERSON_SESSION_FAMILY_FIELDS.has(key))
    || new Set(deleteFields).size !== deleteFields.length
    || deleteFields.some(key => Object.hasOwn(data, key))) invalid("Suppression de champ familial invalide.");
  if (change.action === "update") {
    if (!object(change.expected) || !Object.keys(data).every(key => Object.hasOwn(change.expected, key))
      || deleteFields.some(key => !Object.hasOwn(change.expected, key))) invalid("Précondition familiale manquante.");
  } else if ((change.expected !== null && change.expected !== undefined) || deleteFields.length) {
    invalid("Une création familiale ne doit pas avoir d’état initial ni de suppression de champ.");
  } else if (!Object.hasOwn(data, "partnerIds") || !Object.hasOwn(data, "childIds")) {
    invalid("Un nouveau foyer doit préciser ses partenaires et ses enfants.");
  }
  for (const key of ["partnerIds", "childIds"]) {
    if (Object.hasOwn(data, key)) {
      const ids = data[key];
      const max = key === "partnerIds" ? 2 : 1000;
      if (!Array.isArray(ids) || ids.length > max || (key === "partnerIds" && ids.length < 1)
        || ids.some(id => !ID(id)) || new Set(ids).size !== ids.length) {
        invalid(`Liste familiale ${key} invalide.`);
      }
    }
  }
  if (Object.hasOwn(data, "parentChildLinks")) {
    if (!Array.isArray(data.parentChildLinks) || data.parentChildLinks.length > 200) {
      invalid("Liens de filiation invalides.");
    }
    const linkKeys = data.parentChildLinks.map(link => `${link?.parentId}:${link?.childId}`);
    if (data.parentChildLinks.some(link => !object(link) || !ID(link.parentId) || !ID(link.childId)
      || !["unknown", "biological", "adoptive", "uncertain"].includes(link.type))
      || new Set(linkKeys).size !== linkKeys.length) invalid("Liens de filiation invalides.");
  }
  if (Object.hasOwn(data, "relationType")
    && !["marriage", "civil", "partner", "other", "unknown"].includes(data.relationType)) invalid("Type d’union invalide.");
  if (Object.hasOwn(data, "endType")
    && !["none", "separation", "divorce", "other", "unknown"].includes(data.endType)) invalid("Type de fin d’union invalide.");
  for (const field of ["unionDateInfo", "endDateInfo"]) {
    if (Object.hasOwn(data, field) && !validSessionGenealogyDate(data[field])) invalid(`Date familiale ${field} invalide.`);
  }
  for (const field of ["unionPlace", "endPlace"]) {
    if (Object.hasOwn(data, field) && (typeof data[field] !== "string" || data[field].length > 2000)) {
      invalid(`Lieu familial ${field} invalide.`);
    }
  }
  if (Object.hasOwn(data, "marriageAttestations")) validateLegacyList("marriageAttestations", data.marriageAttestations);
  return { ...change, deleteFields };
}
function validatePersonEditSessionPayload(payload) {
  exactKeys(payload, ["personId", "expected", "changes", "familyChanges", "eventId", "reason", "confirmOnly", "identity", "assertionOperations", "factOperations", "mentionOperations", "documentOperations", "collectionOperations", "proofOperations", "proposalOperations"], "La commande");
  if (!ID(payload.personId) || !ID(payload.eventId) || !object(payload.expected) || !object(payload.changes)
    || !Array.isArray(payload.familyChanges) || payload.familyChanges.length > 100
    || (payload.confirmOnly !== undefined && typeof payload.confirmOnly !== "boolean")) {
    invalid("Paramètres de session Personne invalides.");
  }
  const identity = payload.identity ?? { expected: {}, changes: {}, deleteFields: [] };
  if (!object(identity) || !object(identity.expected) || !object(identity.changes)
    || !Array.isArray(identity.deleteFields) || identity.deleteFields.length > 20) {
    invalid("Les modifications d’identité de la session Personne sont invalides.");
  }
  exactKeys(identity, ["expected", "changes", "deleteFields"], "Les modifications d’identité");
  const identityFields = new Set([
    "firstName", "middleName", "lastName", "marriedName", "gender", "branch", "place", "deathPlace",
    "photoUrl", "notes", "birthDate", "deathDate", "birthDateInfo", "deathDateInfo",
    "birthPlaceInfo", "deathPlaceInfo", "nameVariants"
  ]);
  if ([...Object.keys(identity.changes), ...identity.deleteFields].some(field => !identityFields.has(field))
    || new Set(identity.deleteFields).size !== identity.deleteFields.length
    || identity.deleteFields.some(field => Object.hasOwn(identity.changes, field))
    || Object.keys(identity.expected).length !== Object.keys(identity.changes).length + identity.deleteFields.length
    || [...Object.keys(identity.changes), ...identity.deleteFields].some(field => !Object.hasOwn(identity.expected, field))) {
    invalid("La session contient des champs d’identité interdits ou des préconditions incohérentes.");
  }
  for (const [field, value] of Object.entries(identity.changes)) {
    if (["firstName", "middleName", "lastName", "marriedName", "gender", "branch", "place", "deathPlace", "photoUrl", "notes"].includes(field)
      && (typeof value !== "string" || value.length > (field === "notes" ? 10000 : 2000))) {
      invalid(`Le champ Personne ${field} est invalide.`);
    }
    if (["birthDateInfo", "deathDateInfo", "birthPlaceInfo", "deathPlaceInfo"].includes(field)
      && (!object(value) || stableStringify(value).length > 12000)) invalid(`La valeur Personne ${field} est invalide.`);
    if (field === "nameVariants" && (!Array.isArray(value) || value.length > 100 || stableStringify(value).length > 12000)) {
      invalid("Les variantes de nom Personne sont invalides.");
    }
  }
  if (identity.changes.birthDate !== undefined && (typeof identity.changes.birthDate !== "string" || identity.changes.birthDate.length > 80)
    || identity.changes.deathDate !== undefined && (typeof identity.changes.deathDate !== "string" || identity.changes.deathDate.length > 80)) {
    invalid("Une date Personne est invalide.");
  }
  const fields = Object.keys(payload.changes);
  const assertionOperations = payload.assertionOperations ?? [];
  const factOperations = payload.factOperations ?? [];
  const mentionOperations = payload.mentionOperations ?? [];
  const documentOperations = payload.documentOperations ?? [];
  const collectionOperations = payload.collectionOperations ?? [];
  const proofOperations = payload.proofOperations ?? [];
  const proposalOperations = payload.proposalOperations ?? [];
  if (!Array.isArray(assertionOperations) || assertionOperations.length > 50
    || !Array.isArray(factOperations) || factOperations.length > 50
    || !Array.isArray(mentionOperations) || mentionOperations.length > 50
    || !Array.isArray(documentOperations) || documentOperations.length > 20
    || !Array.isArray(collectionOperations) || collectionOperations.length > 50
    || !Array.isArray(proofOperations) || proofOperations.length > 50
    || !Array.isArray(proposalOperations) || proposalOperations.length > 50
    || (!fields.length && !payload.familyChanges.length && !Object.keys(identity.changes).length
      && !identity.deleteFields.length && !assertionOperations.length && !factOperations.length
      && !mentionOperations.length && !documentOperations.length && !collectionOperations.length && !proofOperations.length && !proposalOperations.length)) {
    invalid("La session ne contient aucune modification persistante ou dépasse sa limite.");
  }
  if (fields.some(field => !PERSON_SESSION_LIST_FIELDS.has(field))) invalid("La session contient un champ Personne interdit.");
  if (fields.some(field => !Object.hasOwn(payload.expected, field))
    || Object.keys(payload.expected).some(field => !fields.includes(field))) invalid("Précondition Personne manquante ou inattendue.");
  for (const field of fields) validateLegacyList(field, payload.changes[field]);
  const seenAssertions = new Set();
  for (const operation of assertionOperations) {
    if (!object(operation) || !["create", "revise", "retract"].includes(operation.action)
      || !ID(operation.id) || (operation.action !== "create" && !ID(operation.expectedRevisionId)) || !ID(operation.revisionId) || !ID(operation.eventId)
      || seenAssertions.has(operation.id)) invalid("Opération différée sur une information invalide ou dupliquée.");
    seenAssertions.add(operation.id);
    validateReason(operation.reason);
    if (operation.action === "create") {
      exactKeys(operation, ["action", "id", "revisionId", "eventId", "reason", "data"], "La création différée");
      validateAssertion(operation.data);
    } else if (operation.action === "revise") {
      exactKeys(operation, ["action", "id", "expectedRevisionId", "revisionId", "eventId", "reason", "data"], "La révision différée");
      validateAssertion(operation.data);
    } else {
      exactKeys(operation, ["action", "id", "expectedRevisionId", "revisionId", "eventId", "reason"], "Le retrait différé");
    }
  }
  const seenFacts = new Set();
  for (const operation of factOperations) {
    if (!object(operation) || !["revise", "retract"].includes(operation.action)
      || !ID(operation.id) || !ID(operation.expectedRevisionId) || !ID(operation.revisionId) || !ID(operation.eventId)
      || seenFacts.has(operation.id)) invalid("Opération différée sur un fait invalide ou dupliquée.");
    seenFacts.add(operation.id);
    validateReason(operation.reason);
    if (operation.action === "revise") {
      exactKeys(operation, ["action", "id", "expectedRevisionId", "revisionId", "eventId", "reason", "data"], "La révision du fait");
      validateFactData(operation.data);
    } else {
      exactKeys(operation, ["action", "id", "expectedRevisionId", "revisionId", "eventId", "reason"], "Le retrait du fait");
    }
  }
  const seenMentions = new Set();
  for (const operation of mentionOperations) {
    if (!object(operation) || !["create", "revise", "retract"].includes(operation.action)
      || !ID(operation.id) || !ID(operation.eventId) || seenMentions.has(operation.id)) {
      invalid("Opération différée sur une mention invalide ou dupliquée.");
    }
    seenMentions.add(operation.id);
    if (operation.action === "create") {
      exactKeys(operation, ["action", "id", "eventId", "data"], "La création de mention");
      normalizeDocumentPersonMention(operation.data);
    } else {
      exactKeys(operation, ["action", "id", "eventId", "expectedVersion", "expectedEventId",
        ...(operation.action === "revise" ? ["data"] : [])], "La modification de mention");
      if (!Number.isInteger(operation.expectedVersion) || operation.expectedVersion < 1 || !ID(operation.expectedEventId)) {
        invalid("Précondition de mention invalide.");
      }
      if (operation.action === "revise") normalizeDocumentPersonMention(operation.data);
    }
  }
  const seenProofs = new Set();
  for (const operation of proofOperations) {
    exactKeys(operation, ["action", "id", "revisionId", "eventId", "reason", "data", "expectedRevisionId"], "Le justificatif préparé");
    if (!["create", "revise"].includes(operation.action) || !ID(operation.id) || !ID(operation.revisionId) || !ID(operation.eventId)
      || seenProofs.has(operation.id)) invalid("Justificatif préparé invalide.");
    validateReason(operation.reason);
    if (operation.action === "revise" && !ID(operation.expectedRevisionId)) invalid("Précondition de justificatif invalide.");
    seenProofs.add(operation.id);
    const validation = validateGenealogyProof(operation.data);
    if (!validation.valid) invalid(validation.errors.join(" ; "));
  }
  const seenProposals = new Set();
  for (const operation of proposalOperations) {
    exactKeys(operation, ["action", "id", "eventId", "data", "expectedRevisionId"], "La proposition préparée");
    if (operation.action !== "create" || !ID(operation.id) || !ID(operation.eventId) || seenProposals.has(operation.id)) invalid("Proposition préparée invalide.");
    seenProposals.add(operation.id);
  }
  const seenCollectionItems = new Set();
  for (const operation of collectionOperations) {
    exactKeys(operation, ["documentId", "itemIds"], "La collecte préparée");
    if (!ID(operation.documentId) || !Array.isArray(operation.itemIds) || operation.itemIds.length > 50
      || operation.itemIds.some(id => !ID(id)) || new Set(operation.itemIds).size !== operation.itemIds.length
      || seenCollectionItems.has(operation.documentId)) invalid("Collecte préparée invalide.");
    seenCollectionItems.add(operation.documentId);
  }
  const seenDocuments = new Set();
  for (const operation of documentOperations) {
    exactKeys(operation, ["action", "id", "data", "filePreparationVersion"], "Le document préparé");
    if (operation.action !== "create" || !ID(operation.id) || seenDocuments.has(operation.id)) invalid("Document préparé invalide ou dupliqué.");
    seenDocuments.add(operation.id);
    exactKeys(operation.data, ["title", "type", "date", "notes", "externalUrl", "personIds", "place", "placeInfo"], "Les métadonnées du document");
    for (const field of ["title", "type", "date", "notes", "externalUrl", "place"]) {
      if (typeof operation.data[field] !== "string" || operation.data[field].length > (field === "notes" ? 10000 : 2000)) {
        invalid(`Métadonnée documentaire ${field} invalide.`);
      }
    }
    if ((!operation.data.externalUrl.trim() && operation.filePreparationVersion === undefined)
      || (operation.filePreparationVersion !== undefined && !ID(operation.filePreparationVersion))
      || !Array.isArray(operation.data.personIds)
      || operation.data.personIds.length > 100 || operation.data.personIds.some(id => !ID(id))
      || new Set(operation.data.personIds).size !== operation.data.personIds.length
      || (operation.data.placeInfo !== undefined && (!object(operation.data.placeInfo)
        || stableStringify(operation.data.placeInfo).length > 12000))) {
      invalid("Document externe préparé invalide.");
    }
  }
  const familyChanges = payload.familyChanges.map(validateSessionFamilyPatch);
  if (new Set(familyChanges.map(change => change.id)).size !== familyChanges.length) invalid("Un foyer ne peut être modifié qu’une fois par session.");
  const estimatedWrites = 1 /* événement de la session */
    + Number(fields.length > 0 || Object.keys(identity.changes).length > 0 || identity.deleteFields.length > 0)
    + familyChanges.length
    + documentOperations.length
    + documentOperations.filter(operation => operation.filePreparationVersion !== undefined).length
    + assertionOperations.length * 3
    + factOperations.length * 3
    + mentionOperations.length * 4 /* mention, événement et au plus deux clés d’unicité */
    + proposalOperations.length * 2
    + proofOperations.length * 3
    + collectionOperations.length;
  if (estimatedWrites > 500) {
    invalid("La session dépasse la limite transactionnelle sûre de 500 écritures. Réduisez le nombre d’opérations avant de réessayer.");
  }
  return { familyChanges, identity, assertionOperations, factOperations, mentionOperations, documentOperations, collectionOperations, proofOperations, proposalOperations, reason: validateReason(payload.reason) };
}
async function editPersonSession({ db, uid, payload }) {
  const { familyChanges, identity, assertionOperations, factOperations, mentionOperations, documentOperations, collectionOperations, proofOperations, proposalOperations, reason } = validatePersonEditSessionPayload(payload);
  const commandFingerprint = `sha256:v1:${createHash("sha256").update(stableStringify({
    uid, personId: payload.personId, eventId: payload.eventId,
    expected: payload.expected, changes: payload.changes, reason,
    ...(payload.identity !== undefined || payload.assertionOperations !== undefined ? { identity, assertionOperations } : {}),
    ...(payload.factOperations !== undefined ? { factOperations } : {}),
    ...(payload.mentionOperations !== undefined ? { mentionOperations } : {}),
    ...(payload.documentOperations !== undefined ? { documentOperations } : {}),
    ...(payload.collectionOperations !== undefined ? { collectionOperations } : {}),
    ...(payload.proofOperations !== undefined ? { proofOperations } : {}),
    ...(payload.proposalOperations !== undefined ? { proposalOperations } : {}),
    familyChanges: familyChanges.map(change => ({
      ...change, expected: change.expected ?? null, deleteFields: [...change.deleteFields].sort()
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })).digest("hex")}`;
  const personRef = ref(db, "people", payload.personId);
  const eventRef = ref(db, "genealogyEvents", payload.eventId);
  const userRef = ref(db, "users", uid), accessRef = ref(db, "settings", "access");
  const maintenanceRef = ref(db, "settings", "maintenance");
  const familyRefs = familyChanges.map(change => ref(db, "families", change.id));
  const assertionRefs = assertionOperations.map(operation => ({
    operation,
    head: ref(db, "genealogyAssertions", operation.id),
    previous: operation.action === "create" ? null : ref(db, "genealogyAssertionRevisions", operation.expectedRevisionId),
    next: ref(db, "genealogyAssertionRevisions", operation.revisionId),
    event: ref(db, "genealogyEvents", operation.eventId)
  }));
  const factRefs = factOperations.map(operation => factMutationRefs(db, operation));
  const mentionRefs = mentionOperations.map(operation => ({
    operation, mention: ref(db, "documentPersonMentions", operation.id),
    event: ref(db, "genealogyEvents", operation.eventId)
  }));
  const documentRefs = documentOperations.map(operation => ({
    operation, document: ref(db, "documents", operation.id)
  }));
  const proposalRefs = proposalOperations.map(operation => ({ operation, proposal: ref(db, "genealogyProposals", operation.id), event: ref(db, "genealogyEvents", operation.eventId) }));
  const proofRefs = proofOperations.map(operation => ({
    operation, head: ref(db, "genealogyProofs", operation.id),
    previous: operation.action === "revise" ? ref(db, "genealogyProofRevisions", operation.expectedRevisionId) : null,
    next: ref(db, "genealogyProofRevisions", operation.revisionId), event: ref(db, "genealogyEvents", operation.eventId)
  }));
  const collectionRefs = collectionOperations.map(operation => ({
    operation, document: ref(db, "documents", operation.documentId)
  }));
  return db.runTransaction(async tx => {
    const [personSnap, eventSnap, userSnap, accessSnap, maintenanceSnap, ...familySnaps] = await Promise.all([
      tx.get(personRef), tx.get(eventRef), tx.get(userRef), tx.get(accessRef), tx.get(maintenanceRef),
      ...familyRefs.map(familyRef => tx.get(familyRef)),
      ...assertionRefs.flatMap(refs => [tx.get(refs.head), refs.previous ? tx.get(refs.previous) : Promise.resolve(null), tx.get(refs.next), tx.get(refs.event)]),
      ...factRefs.flatMap(refs => [tx.get(refs.head), tx.get(refs.previous), tx.get(refs.next), tx.get(refs.event)]),
      ...mentionRefs.flatMap(refs => [tx.get(refs.mention), tx.get(refs.event)]),
      ...documentRefs.map(refs => tx.get(refs.document)),
      ...collectionRefs.map(refs => tx.get(refs.document)),
      ...proofRefs.flatMap(refs => [tx.get(refs.head), refs.previous ? tx.get(refs.previous) : Promise.resolve(null), tx.get(refs.next), tx.get(refs.event)]),
      ...proposalRefs.flatMap(refs => [tx.get(refs.proposal), tx.get(refs.event)])
    ]);
    const assertionSnaps = familySnaps.slice(familyRefs.length, familyRefs.length + assertionRefs.length * 4);
    const factSnaps = familySnaps.slice(familyRefs.length + assertionRefs.length * 4,
      familyRefs.length + assertionRefs.length * 4 + factRefs.length * 4);
    const mentionStart = familyRefs.length + assertionRefs.length * 4 + factRefs.length * 4;
    const mentionSnaps = familySnaps.slice(mentionStart, mentionStart + mentionRefs.length * 2);
    const documentSnaps = familySnaps.slice(mentionStart + mentionRefs.length * 2);
    const collectionSnaps = documentSnaps.slice(documentRefs.length);
    const proofSnaps = collectionSnaps.slice(collectionRefs.length);
    const proposalSnaps = proofSnaps.slice(proofRefs.length * 4);
    const proposalStates = proposalRefs.map((refs, index) => ({ ...refs, proposalSnap: proposalSnaps[index*2], eventSnap: proposalSnaps[index*2+1] }));
    const proofStates = proofRefs.map((refs, index) => ({ ...refs, headSnap: proofSnaps[index*4], previousSnap: proofSnaps[index*4+1], nextSnap: proofSnaps[index*4+2], eventSnap: proofSnaps[index*4+3] }));
    const assertionStates = assertionRefs.map((refs, index) => ({
      ...refs, headSnap: assertionSnaps[index * 4], previousSnap: assertionSnaps[index * 4 + 1],
      nextSnap: assertionSnaps[index * 4 + 2], eventSnap: assertionSnaps[index * 4 + 3]
    }));
    const factStates = factRefs.map((refs, index) => ({
      ...refs, headSnap: factSnaps[index * 4], previousSnap: factSnaps[index * 4 + 1],
      nextSnap: factSnaps[index * 4 + 2], eventSnap: factSnaps[index * 4 + 3]
    }));
    const mentionStates = mentionRefs.map((refs, index) => ({
      ...refs, mentionSnap: mentionSnaps[index * 2], eventSnap: mentionSnaps[index * 2 + 1]
    }));
    const documentStates = documentRefs.map((refs, index) => ({ ...refs, snapshot: documentSnaps[index] }));
    const collectionStates = collectionRefs.map((refs, index) => ({ ...refs, snapshot: collectionSnaps[index] }));
    const maintenance = maintenanceSnap.exists ? maintenanceSnap.data() : null;
    if (maintenance && (typeof maintenance.expiresAt?.toMillis !== "function"
      || maintenance.expiresAt.toMillis() > Date.now())) {
      throw new HttpsError("unavailable", "L’application est temporairement en maintenance pendant une restauration.");
    }
    const approved = userSnap.exists && userSnap.data().status === "approved";
    const primaryAdmin = accessSnap.exists && accessSnap.data().primaryAdminUid === uid;
    if (!approved && !primaryAdmin) {
      throw new HttpsError("permission-denied", "Un compte approuvé est requis pour enregistrer la fiche.");
    }
    if (eventSnap.exists) {
      const existingEvent = eventSnap.data();
      if (existingEvent.eventType === "person.edit-session" && existingEvent.objectType === "person"
        && existingEvent.objectId === payload.personId && existingEvent.actorUid === uid
        && existingEvent.newVersionId === payload.eventId
        && existingEvent.commandFingerprint === commandFingerprint) {
        if (assertionStates.some(({ operation, headSnap, nextSnap, eventSnap }) =>
          !headSnap.exists || headSnap.data().revisionId !== operation.revisionId
          || !nextSnap.exists || nextSnap.data().objectId !== operation.id
          || !eventSnap.exists || eventSnap.data().eventType !== `assertion.${operation.action === "create" ? "created" : operation.action === "revise" ? "revised" : "retracted"}`)) {
          throw new HttpsError("failed-precondition",
            "La commande est enregistrée, mais une information n’a pas la révision attendue. Rechargez avant de poursuivre.",
            { personSessionOutcome: "unverified-event" });
        }
        if (factStates.some(({ operation, headSnap, nextSnap, eventSnap }) =>
          !headSnap.exists || headSnap.data().revisionId !== operation.revisionId
          || !nextSnap.exists || nextSnap.data().objectId !== operation.id
          || !eventSnap.exists || eventSnap.data().eventType !== `fact.${operation.action === "retract" ? "retracted" : "revised"}`)) {
          throw new HttpsError("failed-precondition",
            "La commande est enregistrée, mais un fait n’a pas la révision attendue. Rechargez avant de poursuivre.",
            { personSessionOutcome: "unverified-event" });
        }
        if (mentionStates.some(({ operation, mentionSnap }) =>
          !mentionSnap.exists || mentionSnap.data().eventId !== operation.eventId)) {
          throw new HttpsError("failed-precondition",
            "La commande est enregistrée, mais une mention a changé. Rechargez avant de poursuivre.",
            { personSessionOutcome: "unverified-event" });
        }
        if (documentStates.some(({ snapshot }) => !snapshot.exists)) {
          throw new HttpsError("failed-precondition", "La commande est enregistrée, mais un document préparé est introuvable.",
            { personSessionOutcome: "unverified-event" });
        }
        if (familySnaps.slice(0, familyChanges.length).some(snapshot => !snapshot.exists)) {
          throw new HttpsError("failed-precondition", "La commande est enregistrée, mais un foyer ne peut pas être confirmé.",
            { personSessionOutcome: "unverified-event" });
        }
        if (proposalStates.some(({ proposalSnap, eventSnap }) => !proposalSnap.exists || !eventSnap.exists)) {
          throw new HttpsError("failed-precondition", "La commande est enregistrée, mais une proposition n’a pas pu être confirmée.",
            { personSessionOutcome: "unverified-event" });
        }
        if (proofStates.some(({ operation, headSnap, nextSnap, eventSnap }) =>
          !headSnap.exists || headSnap.data().revisionId !== operation.revisionId
          || !nextSnap.exists || nextSnap.data().objectId !== operation.id
          || !eventSnap.exists || eventSnap.data().eventType !== `proof.${operation.action === "create" ? "created" : "revised"}`)) {
          throw new HttpsError("failed-precondition", "La commande est enregistrée, mais un justificatif n’a pas pu être confirmé.",
            { personSessionOutcome: "unverified-event" });
        }
        if (collectionStates.some(({ snapshot }) => !snapshot.exists)) {
          throw new HttpsError("failed-precondition", "La commande est enregistrée, mais une collecte n’a pas pu être confirmée.",
            { personSessionOutcome: "unverified-event" });
        }
        return {
          personId: payload.personId, eventId: payload.eventId, idempotent: true,
          assertionOperationsResult: assertionStates.map(({ operation, headSnap }) => ({
            id: operation.id, revisionId: operation.revisionId, action: operation.action,
            version: headSnap.data().version
          })),
          ...(payload.factOperations !== undefined ? { factOperationsResult: factStates.map(({ operation, headSnap }) => ({
            id: operation.id, revisionId: operation.revisionId, action: operation.action, version: headSnap.data().version
          })) } : {}),
          ...(payload.mentionOperations !== undefined ? { mentionOperationsResult: mentionStates.map(({ operation, mentionSnap }) => ({
            id: operation.id, eventId: operation.eventId, action: operation.action, version: mentionSnap.data().version
          })) } : {}),
          ...(payload.proofOperations !== undefined ? { proofOperationsResult: proofStates.map(({ operation, headSnap }) => ({
            id: operation.id, revisionId: operation.revisionId, action: operation.action, version: headSnap.data().version
          })) } : {})
        };
      }
      throw new HttpsError("failed-precondition",
        "Un événement existe déjà et son contenu ne peut pas être confirmé pour cet envoi. Vérifiez la fiche avant de poursuivre.",
        { personSessionOutcome: "unverified-event" });
    }
    if (payload.confirmOnly) {
      throw new HttpsError("failed-precondition",
        "Le premier envoi n’est pas encore confirmé. Aucune nouvelle commande n’a été exécutée.",
        { personSessionOutcome: "unverified-event" });
    }
    if ((assertionOperations.length || factOperations.length)
      && !(userSnap?.exists && userSnap.data().status === "approved" && userSnap.data().role === "admin")
      && !primaryAdmin) {
      throw new HttpsError("permission-denied", "Un compte administrateur approuvé est requis pour modifier une information documentaire ou un fait officiel.");
    }
    if (proofOperations.length) {
      const proofDeletionLocks = await Promise.all(proofOperations.map(operation =>
        tx.get(ref(db, "officialDeletionLocks/proof/objects", operation.id))
      ));
      if (proofDeletionLocks.some(snapshot => snapshot.exists)) {
        precondition(OFFICIAL_DELETION_IN_PROGRESS_MESSAGE);
      }
    }
    if (!personSnap.exists) precondition("La personne n’existe plus.");
    const current = personSnap.data();
    for (const field of [...Object.keys(identity.changes), ...identity.deleteFields]) {
      const expected = identity.expected[field];
      if (!object(expected) || typeof expected.exists !== "boolean"
        || expected.exists !== Object.hasOwn(current, field)
        || (expected.exists && stableStringify(current[field]) !== stableStringify(expected.value))) {
        precondition(`Le champ « ${field} » a changé depuis l’ouverture de la fiche; rechargez avant d’enregistrer.`);
      }
    }
    for (const field of Object.keys(payload.changes)) {
      const expected = payload.expected[field];
      if (!object(expected) || typeof expected.exists !== "boolean"
        || expected.exists !== Object.hasOwn(current, field)
        || (expected.exists && stableStringify(current[field]) !== stableStringify(expected.value))) {
        precondition(`La liste ${field} a changé depuis l’ouverture de la fiche; rechargez avant d’enregistrer.`);
      }
    }
    const professionLinks = current.professionFactLinks ?? {};
    if (!object(professionLinks)) precondition("Marqueur de conversion incohérent.");
    if (Object.hasOwn(payload.changes, "professions")) {
      const nextProfessions = payload.changes.professions;
      for (const marker of Object.values(professionLinks)) {
        const matches = nextProfessions.filter(entry => (entry.id || stableStringify(legacyCore(entry))) === marker);
        if (matches.length !== 1) precondition("Une profession convertie ne peut pas être modifiée ou supprimée par cette session.");
        const before = (current.professions || []).find(entry => (entry.id || stableStringify(legacyCore(entry))) === marker);
        if (!before || stableStringify(before) !== stableStringify(matches[0])) {
          precondition("Une profession convertie ne peut pas être modifiée par cette session.");
        }
      }
    }
    const referencedPeople = new Set();
    const finalFamilies = [];
    for (let index = 0; index < familyChanges.length; index += 1) {
      const change = familyChanges[index], snapshot = familySnaps[index];
      if (change.action === "create") {
        if (snapshot.exists) precondition("L’identifiant du nouveau foyer est déjà utilisé.");
        finalFamilies.push({ change, data: { ...change.data } });
      } else {
        if (!snapshot.exists || !object(change.expected)) precondition("Le foyer n’existe plus.");
        const before = snapshot.data();
        for (const field of [...Object.keys(change.data), ...change.deleteFields]) {
          const expected = change.expected[field];
          if (!object(expected) || typeof expected.exists !== "boolean"
            || expected.exists !== Object.hasOwn(before, field)
            || (expected.exists && stableStringify(before[field]) !== stableStringify(expected.value))) {
            precondition("Les détails familiaux ont changé depuis l’ouverture de la fiche; rechargez avant d’enregistrer.");
          }
        }
        const next = { ...before, ...change.data };
        for (const field of change.deleteFields) delete next[field];
        finalFamilies.push({ change, data: next });
      }
      const nextFamily = finalFamilies.at(-1).data;
      const partners = nextFamily.partnerIds ?? [];
      const children = nextFamily.childIds ?? [];
      if (!Array.isArray(partners) || !Array.isArray(children)
        || partners.length < 1 || partners.length > 2 || children.length > 1000
        || new Set(partners).size !== partners.length || new Set(children).size !== children.length
        || partners.some(id => children.includes(id))
        || (partners.length === 0 && children.length > 0)) {
        invalid("La composition du foyer est incohérente.");
      }
      const originalFamily = change.action === "update" ? familySnaps[index].data() : null;
      const previouslyRelated = originalFamily
        && [...(originalFamily.partnerIds || []), ...(originalFamily.childIds || [])].includes(payload.personId);
      const currentlyRelated = [...partners, ...children].includes(payload.personId);
      if (!previouslyRelated && !currentlyRelated) {
        precondition("La session ne peut modifier qu’un foyer lié à la personne concernée.");
      }
      if (!previouslyRelated && change.action === "update") {
        const allowedFields = new Set([
          ...(Object.hasOwn(change.data, "partnerIds") ? ["partnerIds"] : []),
          ...(Object.hasOwn(change.data, "childIds") ? ["childIds"] : []),
          ...(Object.hasOwn(change.data, "parentChildLinks") ? ["parentChildLinks"] : [])
        ]);
        if ([...Object.keys(change.data), ...change.deleteFields].some(field => !allowedFields.has(field))) {
          precondition("Un foyer existant ne peut pas être modifié en dehors du rattachement de la personne concernée.");
        }
      }
      for (const id of [...partners, ...children]) referencedPeople.add(id);
      for (const link of nextFamily.parentChildLinks || []) {
        if (!partners.includes(link.parentId) || !children.includes(link.childId)) {
          invalid("Un lien de filiation ne correspond pas aux personnes du foyer.");
        }
      }
    }
    const personRefs = [...referencedPeople].map(id => ref(db, "people", id));
    const peopleSnaps = await Promise.all(personRefs.map(personRefToRead => tx.get(personRefToRead)));
    if (peopleSnaps.some(snapshot => !snapshot.exists)) precondition("Une personne liée au foyer n’existe plus.");

    const retractionStates = assertionStates.filter(({ operation }) => operation.action === "retract");
    const dependentConclusions = retractionStates.length
      ? await tx.get(db.collection("factConclusions").limit(401))
      : null;
    if (dependentConclusions?.size === 401) {
      precondition("Suppression bloquée : le volume des conclusions dépasse la limite de vérification sûre. Aucune donnée n’a été modifiée.");
    }
    let remainingDependencyReadBudget = 400 - (dependentConclusions?.size || 0);
    const projectedDocumentIds = new Set(documentStates.map(state => state.operation.id));
    for (const state of assertionStates) {
      const { operation, headSnap, previousSnap, nextSnap, eventSnap } = state;
      if (operation.action === "create") {
        if (headSnap.exists || nextSnap.exists || eventSnap.exists) precondition("Un identifiant d’information, révision ou événement est déjà utilisé.");
        const data = validateAssertion(operation.data);
        await validateAssertionReferences(tx, db, data, { projectedDocuments: projectedDocumentIds });
        state.write = { version: 1, data, eventType: "assertion.created" };
        continue;
      }
      if (!headSnap.exists || headSnap.data().revisionId !== operation.expectedRevisionId
        || !previousSnap.exists || previousSnap.data().objectId !== operation.id || headSnap.data().state !== "active"
        || !(headSnap.data().subjectPersonIds || []).includes(payload.personId)) {
        precondition("Une information a changé ou n’est plus active. Aucune modification de la session n’a été appliquée.");
      }
      if (nextSnap.exists || eventSnap.exists) precondition("Un identifiant de révision ou d’événement est déjà utilisé.");
      if (operation.action === "revise") {
        const before = previousSnap.data().data;
        if (headSnap.data().documentId !== operation.data.documentId
          || (headSnap.data().sourceId ?? null) !== operation.data.sourceId) precondition("Le document et la source sont immuables.");
        await validateAssertionReferences(tx, db, operation.data);
        const version = headSnap.data().version + 1;
        state.write = { version, data: operation.data, eventType: "assertion.revised", before };
      } else {
        const proofReadLimit = Math.max(1, remainingDependencyReadBudget + 1);
        const proofs = await tx.get(db.collection("genealogyProofs").where("data.assertionId", "==", operation.id).limit(proofReadLimit));
        if (proofs.size > remainingDependencyReadBudget) {
          precondition("Retrait bloqué : le volume des dépendances dépasse la limite de vérification sûre. Aucune donnée n’a été modifiée.");
        }
        remainingDependencyReadBudget -= proofs.size;
        const linkedProofs = proofs.docs.filter(snapshot => snapshot.data().data?.linkState !== "detached");
        const linkedConclusions = dependentConclusions.docs.filter(snapshot => {
          const value = snapshot.data().data?.revision || snapshot.data().data || {};
          return (value.examinedAssertionIds || []).includes(operation.id)
            || (value.examinedAssertionRevisions || []).some(reference => reference.assertionId === operation.id);
        });
        if (linkedProofs.length || linkedConclusions.length) {
          precondition(`Suppression bloquée : ${linkedProofs.length} justificatif(s) et ${linkedConclusions.length} conclusion(s) dépendent encore de cette information. Aucun élément dépendant n’a été supprimé.`);
        }
        state.write = { version: headSnap.data().version + 1, data: previousSnap.data().data, eventType: "assertion.retracted" };
      }
    }
    for (const state of factStates) state.write = prepareFactMutation(state, { personId: payload.personId });
    const projectedDocuments = new Map(documentStates.map(state => [state.operation.id, state]));
    for (const state of proposalStates) {
      const { operation, proposalSnap, eventSnap } = state;
      if (proposalSnap.exists || eventSnap.exists) precondition("Une proposition ou son événement existe déjà.");
      state.write = createProposalDraft({ id: operation.id, type: "assertion", authorUid: uid, targetType: "document", targetId: payload.personId, payload: { ...operation.data, authorUid: uid } });
    }
    for (const state of proofStates) {
      const { operation, headSnap, previousSnap, nextSnap, eventSnap } = state;
      if (operation.action === "create") {
        if (headSnap.exists || nextSnap.exists || eventSnap.exists) precondition("Un identifiant de justificatif, révision ou événement est déjà utilisé.");
        state.write = { data: operation.data, version: 1 };
        continue;
      }
      if (!headSnap.exists || headSnap.data().revisionId !== operation.expectedRevisionId || !previousSnap.exists
        || previousSnap.data().objectId !== operation.id || nextSnap.exists || eventSnap.exists) precondition("Un justificatif a changé depuis l’ouverture.");
      state.write = { data: operation.data, version: headSnap.data().version + 1 };
    }
    for (const state of collectionStates) {
      const projected = projectedDocuments.get(state.operation.documentId);
      if (projected) {
        if (!projected.fileData) precondition("La collecte d’un document externe doit référencer un document existant.");
        continue;
      }
      if (!state.snapshot.exists) precondition("Le document de la collecte n’existe plus.");
      if (!(state.snapshot.data().personIds || []).includes(payload.personId)) precondition("Le document de la collecte n’est pas lié à la session Personne.");
    }
    for (const state of documentStates) {
      const { operation, snapshot } = state;
      if (snapshot.exists) precondition("Un document préparé existe déjà. Aucune modification n’a été appliquée.");
      const personSnaps = await Promise.all(operation.data.personIds.map(id => tx.get(ref(db, "people", id))));
      if (personSnaps.some(snapshot => !snapshot.exists)) precondition("Une personne liée au document n’existe plus.");
      if (operation.filePreparationVersion !== undefined) {
        state.manifestRef = db.doc(`personFilePreparations/${operation.id}`);
        const manifestSnap = await tx.get(state.manifestRef);
        const manifest = manifestSnap.exists ? manifestSnap.data() : null;
        if (!manifest || manifest.ownerUid !== uid || manifest.personId !== payload.personId
          || manifest.documentId !== operation.id || manifest.version !== operation.filePreparationVersion
          || manifest.state !== "sealed" || !Number.isInteger(manifest.chunkCount) || manifest.chunkCount < 1
          || !Number.isInteger(manifest.size) || manifest.size < 1 || manifest.size > 20 * 1024 * 1024
          || !/^[a-f0-9]{64}$/.test(manifest.sha256 || "")) {
          precondition("Le fichier préparé n’est pas scellé ou ne correspond plus à la session.");
        }
        state.fileData = {
          storageMode: "firestore-chunks", chunkVersion: manifest.version, chunkCount: manifest.chunkCount,
          fileName: manifest.fileName, fileSize: manifest.size, storedSize: manifest.size,
          mimeType: manifest.mimeType, compressed: false
        };
      }
    }
    const oldMentionKeys = new Map(), finalMentionKeys = new Map();
    for (const state of mentionStates) {
      const { operation, mentionSnap, eventSnap } = state;
      const current = mentionSnap.exists ? mentionSnap.data() : null;
      if (eventSnap.exists) precondition("Un événement de mention existe déjà.");
      if (operation.action === "create" ? current : !current || current.recordType !== "mention"
        || current.mentionId !== operation.id || current.status !== "active"
        || current.version !== operation.expectedVersion || current.eventId !== operation.expectedEventId) {
        precondition("Une mention a changé depuis l’ouverture de la fiche. Aucune modification n’a été appliquée.");
      }
      const next = operation.action === "retract" ? null : normalizeDocumentPersonMention(operation.data);
      if (current && next && (current.documentId !== next.documentId || current.personId !== next.personId)) {
        precondition("Le document et la personne d’une mention ne peuvent pas être remplacés.");
      }
      const target = next || current;
      const [documentSnap, mentionPersonSnap] = await Promise.all([
        tx.get(ref(db, "documents", target.documentId)), tx.get(ref(db, "people", target.personId))
      ]);
      if ((!documentSnap.exists && !projectedDocuments.has(target.documentId)) || !mentionPersonSnap.exists) {
        precondition("Le document ou la personne de cette mention n’existe plus.");
      }
      const oldKeyId = current?.duplicateKeyId || null;
      const nextKeyId = next ? documentPersonMentionKeyId(next) : null;
      if (current && (!oldKeyId || documentPersonMentionKeyId(current) !== oldKeyId)) {
        precondition("La clé d’unicité de cette mention est incohérente.");
      }
      if (oldKeyId) {
        if (oldMentionKeys.has(oldKeyId)) precondition("Plusieurs mentions revendiquent la même clé existante.");
        oldMentionKeys.set(oldKeyId, state);
      }
      if (nextKeyId) {
        if (finalMentionKeys.has(nextKeyId)) precondition("Deux mentions préparées utiliseraient la même clé.");
        finalMentionKeys.set(nextKeyId, state);
      }
      state.write = { current, next, oldKeyId, nextKeyId };
    }
    const mentionKeyIds = [...new Set([...oldMentionKeys.keys(), ...finalMentionKeys.keys()])];
    const mentionKeyRefs = mentionKeyIds.map(id => db.collection("documentPersonMentionKeys").doc(id));
    const mentionKeySnaps = await Promise.all(mentionKeyRefs.map(key => tx.get(key)));
    const mentionKeyPlans = mentionKeyIds.map((id, index) => ({
      id, ref: mentionKeyRefs[index], snapshot: mentionKeySnaps[index],
      oldState: oldMentionKeys.get(id), finalState: finalMentionKeys.get(id)
    }));
    for (const key of mentionKeyPlans) {
      if (key.oldState && (!key.snapshot.exists || key.snapshot.data().mentionId !== key.oldState.operation.id)) {
        precondition("La clé d’unicité de cette mention est absente.");
      }
      if (key.finalState && key.snapshot.exists && !key.oldState
        && key.snapshot.data().mentionId !== key.finalState.operation.id) {
        precondition("Une mention strictement identique existe déjà pour ce document.");
      }
    }
    for (const { operation, write } of proofStates) {
      if (operation.action === "revise" && write.data.assertionRevisionId) {
        const revision = await tx.get(ref(db, "genealogyAssertionRevisions", operation.data.assertionRevisionId));
        if (!revision.exists || revision.data().objectId !== operation.data.assertionId
          || !assertionKindCompatibleWithFact(revision.data().data.kind, operation.data.factType)) precondition("La révision citée n’est pas compatible avec le justificatif.");
      }
    }
    const personPatch = { ...identity.changes, ...payload.changes, updatedAt: timestamp(), updatedBy: uid };
    for (const field of identity.deleteFields) personPatch[field] = FieldValue.delete();
    if (Object.keys(personPatch).length > 2) tx.update(personRef, personPatch);
    for (const { operation, document, manifestRef, fileData } of documentStates) {
      tx.create(document, { ...operation.data, ...fileData, createdAt: timestamp(), updatedAt: timestamp() });
      if (manifestRef) tx.update(manifestRef, { state: "consumed", consumedAt: timestamp(), updatedAt: timestamp() });
    }
    for (const { change, data } of finalFamilies) {
      const familyRef = ref(db, "families", change.id);
      const patch = { ...change.data, updatedAt: timestamp() };
      for (const field of change.deleteFields) patch[field] = FieldValue.delete();
      if (change.action === "create") {
        tx.create(familyRef, { ...data, createdAt: timestamp(), updatedAt: timestamp() });
      } else {
        tx.update(familyRef, patch);
      }
    }
    for (const { operation, head, next, event, previousSnap, headSnap, write } of assertionStates) {
      if (operation.action === "create") {
        writeCreatedAssertion(tx, {
          id: operation.id, revisionId: operation.revisionId, eventId: operation.eventId,
          data: write.data, reason: validateReason(operation.reason), uid, head, revision: next, event
        });
        continue;
      }
      tx.update(head, {
        ...(operation.action === "revise" ? { subjectPersonIds: operation.data.subjectPersonIds } : {}),
        state: operation.action === "retract" ? "retracted" : "active",
        revisionId: operation.revisionId, version: write.version, updatedAt: timestamp(), updatedBy: uid,
        eventId: operation.eventId
      });
      tx.create(next, {
        objectId: operation.id, revisionNumber: write.version, schemaVersion: 1,
        previousRevisionId: operation.expectedRevisionId, authorUid: uid, createdAt: timestamp(),
        data: write.data, eventId: operation.eventId
      });
      tx.create(event, eventData({
        eventId: operation.eventId, eventType: write.eventType, objectType: "assertion",
        objectId: operation.id, actorUid: uid, previousVersionId: operation.expectedRevisionId,
        newVersionId: operation.revisionId, reason: operation.reason
      }));
    }
    for (const state of factStates) writeFactMutation(tx, state, uid);
    for (const key of mentionKeyPlans) {
      if (key.oldState?.operation.id === key.finalState?.operation.id) continue;
      if (!key.finalState) {
        if (key.snapshot.exists) tx.delete(key.ref);
        continue;
      }
      const { operation, write } = key.finalState;
      const lock = { recordType: "uniqueKey", keyId: key.id, mentionId: operation.id,
        ...write.next, createdAt: timestamp(), createdBy: uid };
      if (key.snapshot.exists) tx.set(key.ref, lock);
      else tx.create(key.ref, lock);
    }
    for (const { operation, mention, event, write } of mentionStates) {
      const now = timestamp();
      const { current, next, oldKeyId, nextKeyId } = write;
      const record = operation.action === "create"
        ? { recordType: "mention", mentionId: operation.id, ...next, status: "active", version: 1,
          duplicateKeyId: nextKeyId, eventId: operation.eventId, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid }
        : { ...current, ...(next || {}), ...(operation.action === "retract" ? { status: "retracted" } : {}),
          version: current.version + 1, duplicateKeyId: nextKeyId || oldKeyId, eventId: operation.eventId,
          updatedAt: now, updatedBy: uid };
      if (operation.action === "create") tx.create(mention, record);
      else tx.update(mention, record);
      const { id: ignored, ...audit } = createDocumentPersonMentionEvent({
        id: operation.eventId,
        eventType: `documentPersonMention.${operation.action === "create" ? "created" : operation.action === "revise" ? "revised" : "retracted"}`,
        mentionId: operation.id, actorUid: uid, previousVersionId: current?.eventId || null,
        newVersionId: operation.eventId, before: current, after: record
      });
      tx.create(event, { ...audit, createdAt: now });
      write.version = record.version;
    }
    for (const { operation, proposal, event, write } of proposalStates) {
      const now = timestamp();
      const { id: ignoredId, ...proposalData } = write;
      tx.create(proposal, { ...proposalData, authorUid: uid, createdAt: now, updatedAt: now });
      tx.create(event, eventData({ eventId: operation.eventId, eventType: "proposal.created", objectType: "proposal", objectId: operation.id, actorUid: uid, newVersionId: "draft", reason: "Création de la proposition dans la fiche Personne" }));
    }
    for (const { operation, head, previous, next, event, write } of proofStates) {
      const now = timestamp();
      if (operation.action === "create") {
        tx.create(head, { data: write.data, version: 1, revisionId: operation.revisionId, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid, eventId: operation.eventId });
      } else {
        tx.update(head, { data: write.data, technicalStatus: write.data.technicalStatus, version: write.version, revisionId: operation.revisionId, updatedAt: now, updatedBy: uid, eventId: operation.eventId });
      }
      tx.create(next, { objectId: operation.id, authorUid: uid, createdAt: now, previousRevisionId: operation.action === "create" ? null : operation.expectedRevisionId, data: write.data, eventId: operation.eventId });
      tx.create(event, eventData({ eventId: operation.eventId, eventType: operation.action === "create" ? "proof.created" : "proof.revised", objectType: "proof", objectId: operation.id, actorUid: uid, previousVersionId: operation.action === "create" ? null : operation.expectedRevisionId, newVersionId: operation.revisionId, reason: operation.reason }));
    }
    tx.create(eventRef, {
      ...eventData({
        eventId: payload.eventId, eventType: "person.edit-session", objectType: "person",
        objectId: payload.personId, actorUid: uid, newVersionId: payload.eventId, reason
      }),
      commandFingerprint
    });
    return {
      personId: payload.personId, eventId: payload.eventId,
      changedFields: Object.keys(payload.changes), familyIds: familyChanges.map(change => change.id),
      assertionOperationsResult: assertionStates.map(({ operation, write }) => ({
        id: operation.id, revisionId: operation.revisionId, action: operation.action, version: write.version
      })),
      ...(payload.factOperations !== undefined ? { factOperationsResult: factStates.map(({ operation, write }) => ({
        id: operation.id, revisionId: operation.revisionId, action: operation.action, version: write.version
      })) } : {}),
      ...(payload.mentionOperations !== undefined ? { mentionOperationsResult: mentionStates.map(({ operation, write }) => ({
        id: operation.id, eventId: operation.eventId, action: operation.action, version: write.version
      })) } : {}),
      ...(payload.proofOperations !== undefined ? { proofOperationsResult: proofStates.map(({ operation, write }) => ({ id: operation.id, revisionId: operation.revisionId, action: operation.action, version: write.version })) } : {}),
      ...(payload.proposalOperations !== undefined ? { proposalOperationsResult: proposalStates.map(({ operation, write }) => ({ id: operation.id, status: write.status })) } : {})
    };
  });
}

async function convertProfession({ db, uid, payload }) {
  exactKeys(payload, ["personId", "entryIndex", "entryId", "expectedFingerprint", "factId", "revisionId", "eventId", "reason"], "La commande");
  const { personId, entryIndex, entryId, expectedFingerprint, factId, revisionId, eventId } = payload;
  const reason = validateReason(payload.reason);
  const personRef = ref(db, "people", personId), headRef = ref(db, "genealogyFacts", factId);
  const revRef = ref(db, "genealogyFactRevisions", revisionId), eventRef = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [person, existingHead, existingRev, existingEvent] = await Promise.all([tx.get(personRef), tx.get(headRef), tx.get(revRef), tx.get(eventRef)]);
    if (!person.exists) precondition("La personne n’existe plus.");
    if (existingHead.exists && existingHead.data().eventId === eventId
      && existingHead.data().revisionId === revisionId
      && existingHead.data().legacyOrigin?.personId === personId
      && existingHead.data().legacyOrigin?.entryFingerprint === expectedFingerprint) {
      return { id: factId, revisionId: existingHead.data().revisionId, version: existingHead.data().version, idempotent: true, alreadyConverted: true };
    }
    const professions = person.data().professions;
    if (!Array.isArray(professions)) precondition("Aucune liste legacy de professions disponible.");
    let index = Number.isInteger(entryIndex) ? entryIndex : -1;
    if (entryId) {
      const matches = professions.map((entry, i) => entry?.id === entryId ? i : -1).filter(i => i >= 0);
      if (matches.length !== 1) precondition("L’entrée legacy est absente ou ambiguë.");
      index = matches[0];
    }
    const entry = professions[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) precondition("L’entrée legacy n’existe plus.");
    const core = legacyCore(entry), fingerprint = stableStringify(core);
    if (fingerprint !== expectedFingerprint) precondition("L’entrée legacy a changé; actualisez avant conversion.");
    if (!entryId && professions.filter(item => stableStringify(legacyCore(item)) === fingerprint).length !== 1) precondition("Entrées identiques ambiguës : conversion désactivée.");
    const links = person.data().professionFactLinks ?? {};
    if (!object(links)) precondition("Marqueur de conversion incohérent.");
    if (Object.values(links).includes(entry.id || fingerprint)) precondition("Cette entrée historique est déjà convertie par un autre fait.");
    if (Object.keys(links).length >= 100) precondition("Limite de conversions atteinte.");
    if (existingHead.exists || existingRev.exists || existingEvent.exists) precondition("Identifiant déjà utilisé ou conversion concurrente.");
    const data = validateFactData({ factType: "profession", label: entry.label, dateInfo: entry.dateInfo ?? (Number.isInteger(entry.year) ? { type: "year", year: entry.year } : null), place: entry.place ?? null, attributes: {} });
    const origin = { kind: "people.professions", personId, entryId: entry.id ?? null, entryIndex: index, entryFingerprint: fingerprint };
    const now = timestamp();
    tx.update(personRef, { professionFactLinks: { ...links, [factId]: entry.id || fingerprint }, updatedBy: uid });
    tx.create(headRef, { subjectKind: "person", subjectId: personId, factType: "profession", revisionId, version: 1, schemaVersion: 1,
      state: "active", legacyOrigin: origin, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid, eventId });
    tx.create(revRef, { objectId: factId, revisionNumber: 1, schemaVersion: 1, previousRevisionId: null, authorUid: uid, createdAt: now, data, eventId });
    tx.create(eventRef, eventData({ eventId, eventType: "fact.created", objectType: "fact", objectId: factId, actorUid: uid, newVersionId: revisionId, reason }));
    return { id: factId, revisionId, version: 1, legacyOrigin: origin, convertedEntryIndex: index };
  });
}

async function editLegacyProfession({ db, uid, payload }) {
  exactKeys(payload, ["action", "personId", "entryId", "expectedFingerprint", "entry", "attestation", "attestationsToAdd", "eventId", "reason"], "La commande");
  const { action, personId, entryId, expectedFingerprint, eventId } = payload;
  const reason = validateReason(payload.reason);
  if (!["add", "revise", "add-attestation", "delete"].includes(action)) invalid("Opération legacy invalide.");
  const personRef = ref(db, "people", personId);
  const eventRef = ref(db, "genealogyEvents", eventId);
  return db.runTransaction(async tx => {
    const [person, event] = await Promise.all([tx.get(personRef), tx.get(eventRef)]);
    if (!person.exists) precondition("La personne n’existe plus.");
    if (event.exists) precondition("Identifiant d’événement déjà utilisé.");
    const source = person.data().professions;
    if (!Array.isArray(source)) precondition("Aucune liste legacy de professions disponible.");
    const professions = structuredClone(source);
    if (action === "add") {
      const entry = payload.entry;
      exactKeys(entry, ["id", "label", "dateInfo", "year", "place", "region", "country", "notes", "kind", "source", "comment", "attestations"], "La profession");
      if (!ID(entry.id) || professions.some(item => item?.id === entry.id)
        || typeof entry.label !== "string" || !entry.label.trim() || entry.label.length > 300) invalid("Nouvelle profession invalide.");
      const attestations = entry.attestations ?? [];
      if (!Array.isArray(attestations) || attestations.length > 50
        || attestations.some(item => !object(item) || !ID(item.id))
        || new Set(attestations.map(item => item.id)).size !== attestations.length) invalid("Attestations de profession invalides.");
      professions.push({ ...entry, attestations: structuredClone(attestations) });
    } else {
      const matches = professions.map((entry, index) => entry?.id === entryId ? index : -1).filter(index => index >= 0);
      if (matches.length !== 1) precondition("L’entrée legacy est absente ou ambiguë.");
      const index = matches[0], current = professions[index];
      const fingerprint = stableStringify(legacyCore(current));
      if (fingerprint !== expectedFingerprint) precondition("L’entrée legacy a changé; actualisez avant modification.");
      if (Object.values(person.data().professionFactLinks ?? {}).includes(current.id || stableStringify(legacyCore(current)))) {
        precondition("Une profession convertie ne peut plus être modifiée par la voie legacy.");
      }
      if (action === "delete") {
        if (Object.values(person.data().professionFactLinks ?? {}).includes(current.id || stableStringify(legacyCore(current)))) {
          precondition("Une profession convertie ne peut pas être supprimée par la voie legacy.");
        }
        if ((current.attestations || []).length) {
          precondition("Une profession portant des attestations ne peut pas être supprimée.");
        }
        professions.splice(index, 1);
      } else if (action === "revise") {
        const entry = payload.entry;
        exactKeys(entry, ["label", "dateInfo", "year", "place", "region", "country", "notes", "kind", "source", "comment"], "La correction de profession");
        if (typeof entry.label !== "string" || !entry.label.trim() || entry.label.length > 300) invalid("Profession invalide.");
        const additions = payload.attestationsToAdd ?? [];
        const existingAttestations = Array.isArray(current.attestations) ? current.attestations : [];
        if (!Array.isArray(additions) || additions.length > 50
          || additions.some(item => !object(item) || !ID(item.id))
          || new Set([...existingAttestations, ...additions].map(item => item.id)).size !== existingAttestations.length + additions.length) {
          invalid("Attestations ajoutées invalides ou dupliquées.");
        }
        professions[index] = {
          ...current, ...entry, id: current.id,
          attestations: [...structuredClone(existingAttestations), ...structuredClone(additions)]
        };
      } else {
        const attestation = payload.attestation;
        if (!object(attestation) || !ID(attestation.id)) invalid("Attestation invalide.");
        const attestations = Array.isArray(current.attestations) ? current.attestations : [];
        if (attestations.some(item => item?.id === attestation.id)) precondition("Cette attestation existe déjà.");
        professions[index] = { ...current, attestations: [...attestations, structuredClone(attestation)] };
      }
    }
    tx.update(personRef, { professions, updatedBy: uid });
    tx.create(eventRef, eventData({
      eventId, eventType: `legacy.profession.${action}`, objectType: "person", objectId: personId,
      actorUid: uid, newVersionId: eventId, reason
    }));
    return { personId, entryId: action === "add" ? payload.entry.id : entryId, action, eventId, updated: true };
  });
}

async function validateConclusionReferences(tx, db, data) {
  const proofIds = [...new Set([
    ...(data.examinedProofIds || []),
    ...(data.examinedProofRevisions || []).map(item => item.proofId)
  ])];
  const deletionLocks = await Promise.all(proofIds.map(id =>
    tx.get(ref(db, "officialDeletionLocks/proof/objects", id))
  ));
  if (deletionLocks.some(snapshot => snapshot.exists)) {
    precondition(OFFICIAL_DELETION_IN_PROGRESS_MESSAGE);
  }
  const all = [];
  if (data.factRevisionId) all.push(["genealogyFactRevisions", data.factRevisionId, data.factId]);
  for (const item of data.examinedProofRevisions || []) all.push(["genealogyProofRevisions", item.revisionId, item.proofId]);
  for (const item of data.examinedAssertionRevisions || []) all.push(["genealogyAssertionRevisions", item.revisionId, item.assertionId]);
  for (const item of data.examinedProofIds || []) if (!(data.examinedProofRevisions || []).some(ref => ref.proofId === item)) precondition("Chaque justificatif examiné doit avoir une référence exacte de révision.");
  const unique = new Set();
  const refs = all.map(([collection, revisionId, objectId]) => {
    const key = `${collection}/${revisionId}`;
    if (unique.has(key)) invalid("Référence de révision dupliquée.");
    unique.add(key);
    return { collection, objectId, ref: ref(db, collection, revisionId) };
  });
  const snaps = await Promise.all(refs.map(item => tx.get(item.ref)));
  if (snaps.some((snap, i) => !snap.exists || snap.data().objectId !== refs[i].objectId)) {
    precondition("Une révision citée n’existe pas ou appartient à un autre objet.");
  }
  const factHead = await tx.get(ref(db, "genealogyFacts", data.factId));
  if (!factHead.exists || factHead.data().subjectId !== data.subject?.id || factHead.data().factType !== data.factType) {
    precondition("Le fait cible n’existe pas ou ne correspond pas au sujet/type de conclusion.");
  }
  if ((data.examinedAssertionRevisions || []).length) {
    const heads = await Promise.all(data.examinedAssertionRevisions.map(item => tx.get(ref(db, "genealogyAssertions", item.assertionId))));
    if (heads.some((head, index) => !head.exists || head.data().documentId == null
      || head.data().revisionId == null || !refs.some(item => item.collection === "genealogyAssertionRevisions"
        && item.objectId === data.examinedAssertionRevisions[index].assertionId))) {
      precondition("Une affirmation examinée n’a pas de tête cohérente.");
    }
  }
}
function validateConclusion(data) {
  if (!object(data) || !ID(data.factId) || !ID(data.factType) || !object(data.subject)
    || !ID(data.subject.id) || !ID(data.subject.kind) || !Array.isArray(data.examinedProofIds)
    || !Array.isArray(data.examinedProofRevisions) || !Array.isArray(data.examinedAssertionRevisions)
    || !Array.isArray(data.examinedAssertionIds ?? [])) invalid("Conclusion invalide.");
  if (data.examinedProofRevisions.length > 50 || data.examinedAssertionRevisions.length > 50) invalid("Trop de références historiques.");
  for (const [items, key] of [[data.examinedProofRevisions, "proofId"], [data.examinedAssertionRevisions, "assertionId"]]) {
    const ids = items.map(item => item?.[key]);
    if (items.some(item => !object(item) || !ID(item[key]) || !ID(item.revisionId)) || new Set(ids).size !== ids.length) invalid("Références examinées invalides ou dupliquées.");
  }
  return structuredClone(data);
}
async function writeConclusion({ db, uid, payload }, revise) {
  exactKeys(payload, ["id", "factId", "factType", "expectedRevisionId", "revisionId", "eventId", "data", "reason"], "La commande");
  const { id, factId, factType, expectedRevisionId, revisionId, eventId } = payload;
  const data = validateConclusion(payload.data), reason = validateReason(payload.reason);
  if (data.conclusionId !== id || data.factId !== factId || data.factType !== factType) invalid("La conclusion ne correspond pas aux paramètres.");
  await db.runTransaction(async tx => {
    const headRef = ref(db, "factConclusions", id), revRef = ref(db, "conclusionRevisions", revisionId), eventRef = ref(db, "genealogyEvents", eventId);
    const [headSnap, revSnap, eventSnap] = await Promise.all([tx.get(headRef), tx.get(revRef), tx.get(eventRef)]);
    if (revise && headSnap.exists && headSnap.data().data?.currentRevisionId === revisionId && headSnap.data().eventId === eventId) {
      return { id, revisionId, version: headSnap.data().version, idempotent: true };
    }
    let previousId = null, version = 1;
    if (revise) {
      if (!headSnap.exists || headSnap.data().data?.factId !== factId
        || headSnap.data().data?.currentRevisionId !== expectedRevisionId) precondition("La conclusion a changé; rechargez-la avant correction.");
      const oldRef = ref(db, "conclusionRevisions", expectedRevisionId), oldSnap = await tx.get(oldRef);
      if (!oldSnap.exists || oldSnap.data().objectId !== id || oldSnap.data().data?.factId !== factId) precondition("Révision précédente invalide.");
      previousId = expectedRevisionId;
      version = (headSnap.data().version || 1) + 1;
    } else if (headSnap.exists) precondition("Une conclusion existe déjà pour ce fait.");
    if (revSnap.exists || eventSnap.exists) precondition("Identifiant de révision ou d’événement déjà utilisé.");
    await validateConclusionReferences(tx, db, data);
    const now = timestamp();
    const canonicalRevision = { ...data, id: revisionId, conclusionId: id, previousRevisionId: previousId, authorUid: uid, createdAt: now.toISOString() };
    const headData = {
      id, factId, factType, currentRevisionId: revisionId, revision: canonicalRevision
    };
    if (revise) {
      tx.update(headRef, {
        data: headData, revisionId, version, updatedAt: now, updatedBy: uid, eventId
      });
    } else {
      tx.create(headRef, {
        data: headData, revisionId, version, createdAt: now, createdBy: uid,
        updatedAt: now, updatedBy: uid, eventId
      });
    }
    tx.create(revRef, { objectId: id, authorUid: uid, createdAt: now, previousRevisionId: previousId, data: canonicalRevision, eventId });
    tx.create(eventRef, eventData({ eventId, eventType: revise ? "conclusion.revised" : "conclusion.created", objectType: "conclusion", objectId: id,
      actorUid: uid, previousVersionId: previousId, newVersionId: revisionId, reason }));
  });
  return { id, revisionId, version: 1 };
}
const createConclusion = context => writeConclusion(context, false);
const reviseConclusion = context => writeConclusion(context, true);

function proofConclusionDependencyQueries(db, proofId, proofRevisionIds) {
  const queries = [];
  for (const field of ["examinedProofIds", "decisiveProofIds", "contradictoryProofIds"]) {
    queries.push(
      db.collection("factConclusions")
        .where(`data.revision.${field}`, "array-contains", proofId).limit(1),
      db.collection("factConclusions")
        .where(`data.${field}`, "array-contains", proofId).limit(1),
      db.collection("conclusionRevisions")
        .where(`data.${field}`, "array-contains", proofId).limit(1)
    );
  }
  const references = proofRevisionIds.map(revisionId => ({ proofId, revisionId }));
  for (let offset = 0; offset < references.length; offset += 30) {
    const batch = references.slice(offset, offset + 30);
    queries.push(
      db.collection("factConclusions")
        .where("data.revision.examinedProofRevisions", "array-contains-any", batch).limit(1),
      db.collection("factConclusions")
        .where("data.examinedProofRevisions", "array-contains-any", batch).limit(1),
      db.collection("conclusionRevisions")
        .where("data.examinedProofRevisions", "array-contains-any", batch).limit(1)
    );
  }
  return queries;
}

async function assertNoProofConclusionDependencies(transaction, db, proofId, proofRevisionIds) {
  const snapshots = await Promise.all(proofConclusionDependencyQueries(db, proofId, proofRevisionIds)
    .map(query => transaction.get(query)));
  if (snapshots.some(snapshot => !snapshot.empty)) {
    precondition(PROOF_CONCLUSION_DEPENDENCY_MESSAGE);
  }
}

async function releaseOfficialDeletionLock(db, lockRef, uid, lockToken) {
  return db.runTransaction(async transaction => {
    const lock = await transaction.get(lockRef);
    if (!lock.exists || lock.data().actorUid !== uid || lock.data().token !== lockToken) return false;
    transaction.delete(lockRef);
    return true;
  });
}

async function deleteOfficial({ db, uid, payload }) {
  exactKeys(payload, ["type", "id", "lockToken"], "La suppression officielle");
  const { type, id, lockToken } = payload;
  if (!["proof", "source"].includes(type) || !ID(id) || typeof lockToken !== "string" || !lockToken.trim()) {
    invalid("Paramètres de suppression officielle invalides.");
  }
  const headCollection = type === "proof" ? "genealogyProofs" : "sourceDocuments";
  const revisionCollection = type === "proof" ? "genealogyProofRevisions" : "sourceRevisions";
  const headRef = db.doc(`${headCollection}/${id}`);
  const lockRef = db.doc(`officialDeletionLocks/${type}/objects/${id}`);
  try {
    return await db.runTransaction(async transaction => {
      const [currentHead, currentLock, revisions, events, notifications] = await Promise.all([
        transaction.get(headRef), transaction.get(lockRef),
        transaction.get(db.collection(revisionCollection).where("objectId", "==", id)),
        transaction.get(db.collection("genealogyEvents").where("objectId", "==", id)),
        transaction.get(db.collection("genealogyNotifications").where("objectId", "==", id)
          .where("recipientUid", "==", uid))
      ]);
      if (!currentHead.exists) precondition("Cette fiche n'existe plus.");
      if (!currentLock.exists || currentLock.data().objectType !== type || currentLock.data().objectId !== id
        || currentLock.data().actorUid !== uid || currentLock.data().token !== lockToken) {
        throw new HttpsError("permission-denied", "Le verrou de suppression est invalide ou a changé.");
      }
      if (!revisions.docs.some(snapshot => snapshot.id === currentHead.data().revisionId)) {
        precondition("La révision officielle est introuvable ; aucune donnée n'a été supprimée.");
      }
      if (type === "proof") {
        await assertNoProofConclusionDependencies(
          transaction, db, id, revisions.docs.map(snapshot => snapshot.id)
        );
      } else {
        const proofs = await transaction.get(db.collection("genealogyProofs")
          .where("data.documentId", "==", id).limit(1));
        if (!proofs.empty) precondition("Suppression impossible : une preuve référence encore cette source.");
      }
      if (1 + revisions.size + events.size + notifications.size + 1 > 450) {
        precondition("Suppression refusée : le volume dépasse le plafond transactionnel sécurisé.");
      }
      transaction.delete(headRef);
      for (const snapshot of [...revisions.docs, ...events.docs, ...notifications.docs]) {
        transaction.delete(snapshot.ref);
      }
      transaction.delete(lockRef);
      return { deleted: true, revisions: revisions.size, events: events.size, notifications: notifications.size };
    });
  } catch (error) {
    try {
      await releaseOfficialDeletionLock(db, lockRef, uid, lockToken);
    } catch (releaseError) {
      throw new HttpsError("failed-precondition",
        `La suppression a été refusée (${error.message}), mais le verrou temporaire n'a pas pu être libéré (${releaseError.message}).`);
    }
    throw error;
  }
}

export async function executeBusinessCommand({ db, uid, request }) {
  const commands = {
    "person.edit-session": editPersonSession,
    "person.file-begin": beginPersonFilePreparation,
    "person.file-chunk": writePersonFileChunk,
    "person.file-seal": sealPersonFilePreparation,
    "person.file-abandon": abandonPersonFilePreparation,
    "assertion.create": createAssertion,
    "assertion.revise": reviseAssertion,
    "assertion.retract": retractAssertion,
    "fact.create": createFact,
    "fact.revise": reviseFact,
    "fact.retract": retractFact,
    "fact.convert-profession": convertProfession,
    "profession.legacy-edit": editLegacyProfession,
    "conclusion.create": createConclusion,
    "conclusion.revise": reviseConclusion,
    "official.delete": deleteOfficial
  };
  if (!object(request)) invalid("Commande invalide.");
  exactKeys(request, ["name", "requestId", "payload"], "La commande");
  if (typeof request.name !== "string" || !Object.hasOwn(commands, request.name)) {
    throw new HttpsError("unimplemented", "Commande métier inconnue.");
  }
  if (!ID(request.requestId)) invalid("Identifiant de commande invalide.");
  if (!object(request.payload)) invalid("Paramètres de commande invalides.");
  const handler = commands[request.name];
  return handler({ db, uid, payload: request.payload });
}

export const BUSINESS_COMMAND_NAMES = Object.freeze([
  "person.edit-session",
  "person.file-begin", "person.file-chunk", "person.file-seal",
  "person.file-abandon",
  "assertion.create", "assertion.revise", "assertion.retract", "fact.create", "fact.revise", "fact.retract",
  "fact.convert-profession", "profession.legacy-edit", "conclusion.create", "conclusion.revise",
  "official.delete"
]);
