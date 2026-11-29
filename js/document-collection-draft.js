/* Persistance locale des brouillons de collecte documentaire (lot 01-E).

   Adaptateur dédié : ni DOM, ni Firebase, ni logique métier. Le stockage est
   injecté (localStorage côté application, substitut mémoire côté tests), sur le
   MÊME patron que les brouillons de transcription (lot 2B.2) : chaque écriture
   porte un horodatage `savedAt` qui interdit d'écraser silencieusement une
   version plus récente, la lecture ne supprime jamais rien, et seul un abandon
   explicite de l'utilisateur retire une donnée.

   Une collecte est identifiée par documentId + collectionId, cloisonnée par
   propriétaire. Le contenu réutilise le contrat de sérialisation du moteur
   (`serializeCollection` / `parseCollection`) : aucun format parallèle.

   localStorage n'est PAS une sauvegarde synchronisée entre appareils : la
   reprise d'une collecte interrompue est garantie sur l'appareil de saisie ;
   l'enregistrement officiel des affirmations reste un mécanisme distinct. */

import { parseCollection, serializeCollection } from "./document-collection-engine.js";

export const DOCUMENT_COLLECTION_DRAFT_PREFIX = "familyTreeDocumentCollectionDraft:";
export const DOCUMENT_COLLECTION_DRAFT_VERSION = 1;

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label} doit être une chaîne non vide`);
  return value;
}

/** Clé isolée par propriétaire, document et collecte :
    `…:{uid encodé}|document|collection` ; sans propriétaire, `…:document|collection`. */
export function collectionDraftStorageKey(documentId, collectionId, ownerUid = null) {
  requireNonEmptyString(documentId, "documentId");
  requireNonEmptyString(collectionId, "collectionId");
  if (ownerUid == null) return `${DOCUMENT_COLLECTION_DRAFT_PREFIX}${documentId}|${collectionId}`;
  return `${DOCUMENT_COLLECTION_DRAFT_PREFIX}${encodeURIComponent(requireNonEmptyString(ownerUid, "ownerUid"))}|${documentId}|${collectionId}`;
}

/** Sérialise uniquement ce qui sert à reprendre la collecte : l'état complet du
    moteur (informations, saisies, sélection, identifiants déjà émis), jamais
    l'état d'interface ni les résultats de rendu. */
export function buildCollectionDraftRecord(state, savedAt) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new TypeError("state doit être un état de collecte");
  requireNonEmptyString(state.documentId, "state.documentId");
  requireNonEmptyString(state.collectionId, "state.collectionId");
  requireNonEmptyString(savedAt, "savedAt");
  return {
    v: DOCUMENT_COLLECTION_DRAFT_VERSION,
    documentId: state.documentId,
    collectionId: state.collectionId,
    savedAt,
    snapshot: JSON.parse(serializeCollection(state))
  };
}

export function serializeCollectionDraftRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new TypeError("record doit être un objet");
  return JSON.stringify(record);
}

/** Enregistrement valide et apparié aux identifiants attendus, sinon null.
    Un contenu corrompu, d'une autre version ou d'une autre collecte est rejeté —
    jamais interprété comme le brouillon de la collecte demandée. */
export function parseCollectionDraftRecord(raw, { documentId, collectionId }) {
  if (typeof raw !== "string" || !raw) return null;
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  if (record.v !== DOCUMENT_COLLECTION_DRAFT_VERSION) return null;
  if (record.documentId !== documentId || record.collectionId !== collectionId) return null;
  if (typeof record.savedAt !== "string" || Number.isNaN(Date.parse(record.savedAt))) return null;
  try {
    parseCollection(record.snapshot);
  } catch {
    return null;
  }
  return record;
}

/** Lit le brouillon local d'une collecte.
    - `null` : aucune donnée (ou stockage indisponible) ;
    - `{ record, raw }` : enregistrement valide ;
    - `{ record: null, raw }` : enregistrement présent mais illisible.
    LA LECTURE NE SUPPRIME JAMAIS rien. */
export function readCollectionDraft(storage, documentId, collectionId, ownerUid = null) {
  const key = collectionDraftStorageKey(documentId, collectionId, ownerUid);
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw == null) return null;
  const record = parseCollectionDraftRecord(raw, { documentId, collectionId });
  if (!record) return { record: null, raw };
  return { record, raw };
}

/** Écrit l'enregistrement. Toute erreur (quota, stockage indisponible) remonte
    à l'appelant : aucun remplacement partiel n'est possible. */
export function writeCollectionDraft(storage, documentId, collectionId, record, ownerUid = null) {
  const key = collectionDraftStorageKey(documentId, collectionId, ownerUid);
  const raw = serializeCollectionDraftRecord(record);
  storage.setItem(key, raw);
  return raw;
}

/** Retrait limité à l'espace du propriétaire indiqué : un brouillon d'un autre
    compte (ou hérité sans propriétaire) n'est jamais touché. */
export function removeCollectionDraft(storage, documentId, collectionId, ownerUid = null) {
  storage.removeItem(collectionDraftStorageKey(documentId, collectionId, ownerUid));
}

/** Raison d'interdire une écriture (identique au patron de transcription) :
    - "newer" : un enregistrement plus récent existe déjà (autre onglet) ;
    - "unknown-baseline" : un enregistrement existe sans référence connue ;
    - "unreadable" : un enregistrement présent est illisible.
    null = écriture autorisée. */
export function collectionDraftWriteBlockReason(storage, documentId, collectionId, baselineSavedAt, ownerUid = null) {
  const stored = readCollectionDraft(storage, documentId, collectionId, ownerUid);
  if (!stored) return null;
  if (!stored.record) return "unreadable";
  if (typeof baselineSavedAt !== "string" || !baselineSavedAt) return "unknown-baseline";
  return stored.record.savedAt > baselineSavedAt ? "newer" : null;
}
