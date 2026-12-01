/* Modèle pur des affirmations documentaires (lot 01-C).
   Une affirmation décrit ce qu'un document mentionne ; elle ne modifie jamais
   un fait officiel. La persistance est isolée dans le module Firestore. */

import { GENEALOGY_DATE_TYPES, normalizeGenealogyDate } from "./genealogy-date.js";

export const ASSERTION_KINDS = Object.freeze([
  "person-name", "date", "place", "occupation", "event", "relationship",
  "administrative-reference", "free-text"
]);
export const ASSERTION_UNCERTAINTY = Object.freeze(["certain", "uncertain", "unknown", "partial", "illegible"]);
export const ASSERTION_SUBJECT_ROLES = Object.freeze([
  "subject", "parent", "child", "partner", "witness", "informant", "official", "mentioned", "other"
]);
export const ASSERTION_LIMITS = Object.freeze({
  subjects: 20, references: 20, text: 5000, comments: 4000, normalized: 1000, infoLabel: 200
});

const text = (value, field, max = ASSERTION_LIMITS.text, { nullable = false, nonEmpty = false } = {}) => {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || value.length > max || (nonEmpty && !value.trim())) {
    throw new TypeError(`${field} doit être ${nullable ? "une chaîne ou null" : "une chaîne"} de ${max} caractères maximum${nonEmpty ? " non vide" : ""}`);
  }
  return value;
};
const nullableId = (value, field) => {
  if (value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.includes("/")) throw new TypeError(`${field} doit être un identifiant ou null`);
  return value;
};
const dateInfo = (value, field) => {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) || !GENEALOGY_DATE_TYPES.includes(value.type)) {
    throw new TypeError(`${field} doit respecter un type de date généalogique ou être null`);
  }
  const normalized = normalizeGenealogyDate(value);
  if (normalized.type !== value.type) throw new TypeError(`${field} est invalide`);
  return structuredClone(value);
};
const uncertainty = (value, field) => {
  if (!ASSERTION_UNCERTAINTY.includes(value)) throw new TypeError(`${field} est invalide`);
  return value;
};

function validateSubject(subject, index) {
  if (!subject || typeof subject !== "object" || Array.isArray(subject)) throw new TypeError(`subjects[${index}] doit être un objet`);
  const personId = nullableId(subject.personId ?? null, `subjects[${index}].personId`);
  const role = subject.role ?? "subject";
  if (!ASSERTION_SUBJECT_ROLES.includes(role)) throw new TypeError(`Rôle du sujet ${index} invalide`);
  const identification = subject.identification ?? (personId ? "identified" : "unidentified");
  if (!["identified", "unidentified", "uncertain"].includes(identification)) throw new TypeError(`Identification du sujet ${index} invalide`);
  if (personId && identification === "unidentified") throw new TypeError(`Le sujet ${index} ne peut être identifié et déclaré non identifié`);
  return {
    personId,
    role,
    identification,
    label: text(subject.label ?? "", `subjects[${index}].label`, 500),
    identificationUncertainty: uncertainty(subject.identificationUncertainty ?? "certain", `subjects[${index}].identificationUncertainty`)
  };
}

function validateReference(reference, index, documentId) {
  if (!reference || typeof reference !== "object" || Array.isArray(reference)) throw new TypeError(`references[${index}] doit être un objet`);
  const refDocumentId = nullableId(reference.documentId ?? documentId, `references[${index}].documentId`);
  if (refDocumentId !== documentId) throw new TypeError(`references[${index}] doit appartenir au document d'origine`);
  const photographId = nullableId(reference.photographId ?? null, `references[${index}].photographId`);
  const zone = reference.zone ?? null;
  if (zone !== null) {
    if (!photographId || !zone || zone.shape !== "rect") throw new TypeError(`references[${index}].zone exige une photographie et un rectangle`);
    for (const key of ["x", "y", "width", "height"]) {
      if (!Number.isFinite(zone[key]) || zone[key] < 0 || zone[key] > 1) throw new TypeError(`references[${index}].zone.${key} doit être entre 0 et 1`);
    }
    if (zone.width <= 0 || zone.height <= 0 || zone.x + zone.width > 1 || zone.y + zone.height > 1) {
      throw new TypeError(`references[${index}].zone dépasse la photographie`);
    }
  }
  return {
    documentId: refDocumentId,
    pageId: nullableId(reference.pageId ?? null, `references[${index}].pageId`),
    passageId: nullableId(reference.passageId ?? null, `references[${index}].passageId`),
    photographId,
    zone: zone === null ? null : structuredClone(zone),
    transcriptionRevisionId: nullableId(reference.transcriptionRevisionId ?? null, `references[${index}].transcriptionRevisionId`),
    citation: text(reference.citation ?? "", `references[${index}].citation`, 2000),
    referenceUncertainty: uncertainty(reference.referenceUncertainty ?? "certain", `references[${index}].referenceUncertainty`)
  };
}

/** Valide et clone un snapshot complet d'affirmation documentaire.
    `infoLabel` (lot 01-F finalisation) : intitulé documentaire libre, porté
    quand le type générique (`kind`) ne suffit pas à identifier l'information
    (ex. « Forme du visage »). Nul pour les suggestions dont le type suffit ;
    vivra UNIQUEMENT dans la révision, jamais dupliqué sur la tête. */
export function createDocumentaryAssertion({
  documentId, sourceId = null, kind, infoLabel = null, literalValue = null, normalizedValue = null,
  translation = null, interpretation = null, subjects = [], references = [],
  eventDateInfo = null, referenceDateInfo = null, actDateInfo = null,
  collectionDateInfo = null, attestedPeriod = null, readingUncertainty = "certain",
  identificationUncertainty = "certain", interpretationUncertainty = "certain",
  comments = ""
} = {}) {
  nullableId(documentId, "documentId");
  if (!documentId) throw new TypeError("documentId est obligatoire");
  nullableId(sourceId, "sourceId");
  if (!ASSERTION_KINDS.includes(kind)) throw new TypeError("kind d'affirmation non reconnu");
  if (!Array.isArray(subjects) || subjects.length > ASSERTION_LIMITS.subjects) throw new TypeError(`subjects doit contenir au plus ${ASSERTION_LIMITS.subjects} éléments`);
  if (!Array.isArray(references) || references.length > ASSERTION_LIMITS.references) throw new TypeError(`references doit contenir au plus ${ASSERTION_LIMITS.references} éléments`);
  if (new Set(subjects.map(s => s?.personId).filter(Boolean)).size !== subjects.filter(s => s?.personId).length) {
    throw new TypeError("Une personne ne peut apparaître deux fois dans subjects");
  }
  const normalizedSubjects = subjects.map(validateSubject);
  const normalizedReferences = references.map((ref, index) => validateReference(ref, index, documentId));
  for (const ref of normalizedReferences) {
    if (ref.passageId && (!ref.pageId || !ref.transcriptionRevisionId)) {
      throw new TypeError("Un passage exige une page et une révision de transcription exacte");
    }
  }
  return Object.freeze({
    schemaVersion: 1,
    documentId,
    sourceId,
    kind,
    infoLabel: text(infoLabel, "infoLabel", ASSERTION_LIMITS.infoLabel, { nullable: true, nonEmpty: true }),
    literalValue: text(literalValue, "literalValue", ASSERTION_LIMITS.text, { nullable: true }),
    normalizedValue: text(normalizedValue, "normalizedValue", ASSERTION_LIMITS.normalized, { nullable: true }),
    translation: text(translation, "translation", ASSERTION_LIMITS.text, { nullable: true }),
    interpretation: text(interpretation, "interpretation", ASSERTION_LIMITS.text, { nullable: true }),
    subjects: normalizedSubjects,
    subjectPersonIds: [...new Set(normalizedSubjects.map(subject => subject.personId).filter(Boolean))].sort(),
    references: normalizedReferences,
    eventDateInfo: dateInfo(eventDateInfo, "eventDateInfo"),
    referenceDateInfo: dateInfo(referenceDateInfo, "referenceDateInfo"),
    actDateInfo: dateInfo(actDateInfo, "actDateInfo"),
    collectionDateInfo: dateInfo(collectionDateInfo, "collectionDateInfo"),
    attestedPeriod: dateInfo(attestedPeriod, "attestedPeriod"),
    readingUncertainty: uncertainty(readingUncertainty, "readingUncertainty"),
    identificationUncertainty: uncertainty(identificationUncertainty, "identificationUncertainty"),
    interpretationUncertainty: uncertainty(interpretationUncertainty, "interpretationUncertainty"),
    comments: text(comments, "comments", ASSERTION_LIMITS.comments)
  });
}

export function createAssertionHead({ id, documentId, sourceId = null, subjectPersonIds, revisionId, version = 1, state = "active" } = {}) {
  for (const [value, field] of [[id, "id"], [documentId, "documentId"], [revisionId, "revisionId"]]) {
    if (typeof value !== "string" || !value.trim() || value.includes("/")) throw new TypeError(`${field} invalide`);
  }
  nullableId(sourceId, "sourceId");
  if (!Array.isArray(subjectPersonIds) || subjectPersonIds.length > ASSERTION_LIMITS.subjects
    || subjectPersonIds.some(id => typeof id !== "string" || !id.trim()) || new Set(subjectPersonIds).size !== subjectPersonIds.length) {
    throw new TypeError("subjectPersonIds invalide");
  }
  if (!Number.isInteger(version) || version < 1 || !["active", "retracted"].includes(state)) throw new TypeError("Version ou état de tête invalide");
  return Object.freeze({ id, documentId, sourceId, subjectPersonIds: [...subjectPersonIds].sort(), revisionId, version, state });
}

export function createAssertionRevision({ id, assertionId, previousRevisionId = null, revisionNumber, data, eventId } = {}) {
  for (const [value, field] of [[id, "revision id"], [assertionId, "assertionId"], [eventId, "eventId"]]) {
    if (typeof value !== "string" || !value.trim() || value.includes("/")) throw new TypeError(`${field} invalide`);
  }
  nullableId(previousRevisionId, "previousRevisionId");
  if (!Number.isInteger(revisionNumber) || revisionNumber < 1) throw new TypeError("revisionNumber invalide");
  const validatedData = createDocumentaryAssertion(data);
  if ((previousRevisionId === null) !== (revisionNumber === 1)) throw new TypeError("La première révision seule n'a pas de révision précédente");
  return Object.freeze({ id, assertionId, previousRevisionId, revisionNumber, schemaVersion: 1, data: validatedData, eventId });
}

/** Recherche inverse à partir de l'index dérivé, sans rescanner les sujets. */
export function assertionMatchesPerson(head, personId) {
  return Boolean(head && Array.isArray(head.subjectPersonIds) && head.subjectPersonIds.includes(personId));
}
