/* Moteur commun de collecte documentaire (lot 01-E).

   Une « collecte » rassemble les informations relevées dans UN document, qu’elles
   proviennent de la collecte guidée (modèle déclaratif) ou de la collecte libre.
   Les deux modes alimentent la même liste et le même modèle persistant : une
   affirmation documentaire (`genealogyAssertions`).

   Responsabilités de CE module :
   - tenir l’état d’une collecte (ajout, modification, retrait, sélection) ;
   - valider explicitement une sélection et produire un résultat PAR information ;
   - préparer les commandes `assertion.create` avec des identifiants figés une
     seule fois, pour que tout nouvel essai soit idempotent côté serveur ;
   - détecter des doublons POTENTIELS sans jamais fusionner ni supprimer ;
   - préparer des rapprochements généalogiques facultatifs, jamais bloquants ;
   - présenter un contrat d’interface stable pour le lot 01-F.

   Aucun accès DOM, Firebase ou réseau ; toutes les fonctions sont pures et
   retournent un nouvel état. L’enregistrement réel est délégué au module
   `document-collection-store.js`, lui-même branché sur la callable métier
   validée en B4. */

import { ASSERTION_KINDS, ASSERTION_LIMITS, createDocumentaryAssertion } from "./genealogy-assertions.js";
import {
  COLLECTION_MODES,
  DOCUMENT_COLLECTION_TEMPLATES,
  findCollectionTemplate,
  matchCollectionTemplate
} from "./document-collection-templates.js";
import { stableStringify } from "./genealogy-facts.js";
import { PROOF_SCOPES, classifyDocumentaryDifference } from "./genealogy-proofs.js";

export const COLLECTION_SCHEMA_VERSION = 1;

/** États de vie d’une information dans la collecte. */
export const COLLECTION_ITEM_STATUSES = Object.freeze([
  "draft", "valid", "invalid", "registered", "failed", "deferred"
]);

/** Rapprochements facultatifs préparables depuis une collecte (§10). */
export const COLLECTION_RECONCILIATION_KINDS = Object.freeze([
  "fact-attachment", "partial-justification", "new-fact-candidate", "contradiction", "unlinked"
]);

/** Classification NON destructive des doublons potentiels (§11). */
export const COLLECTION_DUPLICATE_KINDS = Object.freeze([
  "none", "same-passage-identical", "identical-other-passage",
  "similar-other-document", "different-date", "different-interpretation", "contradiction"
]);

const RECONCILIATION_KIND_SET = new Set(COLLECTION_RECONCILIATION_KINDS);
const DUPLICATE_KIND_SET = new Set(COLLECTION_DUPLICATE_KINDS);
const KIND_SET = new Set(ASSERTION_KINDS);

function defaultMakeId() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isoNow(now) {
  if (now === undefined || now === null) return new Date().toISOString();
  if (now instanceof Date) return now.toISOString();
  if (typeof now === "string" && !Number.isNaN(Date.parse(now))) return new Date(now).toISOString();
  throw new TypeError("now doit être une date ou un horodatage ISO");
}

function touch(state, now) {
  state.updatedAt = isoNow(now);
  return state;
}

function clone(state) {
  return structuredClone(state);
}

function assertState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new TypeError("État de collecte invalide");
  if (state.schemaVersion !== COLLECTION_SCHEMA_VERSION) {
    throw new TypeError(`Version de collecte non prise en charge : ${state.schemaVersion}`);
  }
  if (typeof state.documentId !== "string" || !state.documentId) throw new TypeError("documentId absent de la collecte");
  if (!Array.isArray(state.items)) throw new TypeError("items absent de la collecte");
  return state;
}

function findItem(state, itemId) {
  const item = state.items.find(entry => entry.id === itemId);
  if (!item) throw new TypeError(`Information de collecte introuvable : ${itemId}`);
  return item;
}

function baseEntry(entry = {}) {
  return {
    literalValue: entry.literalValue ?? null,
    normalizedValue: entry.normalizedValue ?? null,
    translation: entry.translation ?? null,
    interpretation: entry.interpretation ?? null,
    comments: entry.comments ?? "",
    subjects: Array.isArray(entry.subjects) ? structuredClone(entry.subjects) : [],
    dates: entry.dates && typeof entry.dates === "object" ? structuredClone(entry.dates) : {},
    readingUncertainty: entry.readingUncertainty ?? "certain",
    identificationUncertainty: entry.identificationUncertainty ?? "certain",
    interpretationUncertainty: entry.interpretationUncertainty ?? "certain",
    reference: entry.reference && typeof entry.reference === "object" ? structuredClone(entry.reference) : {}
  };
}

function toItem(itemId, source, descriptor, entry, selected, now) {
  return {
    id: itemId,
    source,
    templateKey: descriptor.templateKey ?? null,
    label: descriptor.label,
    group: descriptor.group || "Informations relevées",
    kind: descriptor.kind,
    mode: descriptor.mode || source,
    status: "draft",
    selected: Boolean(selected),
    errors: [],
    entry: baseEntry(entry),
    assertion: null,
    registration: null,
    duplicates: [],
    reconciliation: null,
    createdAt: isoNow(now),
    updatedAt: isoNow(now)
  };
}

/** Crée une collecte vide pour un document. Le modèle est choisi par son
    identifiant ou déduit du type de document ; sans modèle, seule la collecte
    libre reste disponible. */
export function createDocumentCollection({
  documentId,
  sourceId = null,
  documentType = null,
  templateId = null,
  context = {},
  now,
  makeId = defaultMakeId
} = {}) {
  if (typeof documentId !== "string" || !documentId.trim() || documentId.includes("/")) {
    throw new TypeError("documentId invalide");
  }
  if (sourceId !== null && (typeof sourceId !== "string" || !sourceId.trim() || sourceId.includes("/"))) {
    throw new TypeError("sourceId invalide");
  }
  const template = templateId
    ? findCollectionTemplate(templateId)
    : (documentType ? matchCollectionTemplate(documentType) : null);
  if (templateId && !template) throw new TypeError(`Modèle de collecte inconnu : ${templateId}`);
  if (documentType && templateId && template && !template.documentTypes.includes(documentType)) {
    throw new TypeError(`Le modèle ${template.id} ne couvre pas le type de document « ${documentType} »`);
  }
  const documentDateInfo = context.documentDateInfo ?? null;
  return assertState({
    schemaVersion: COLLECTION_SCHEMA_VERSION,
    collectionId: makeId(),
    documentId,
    sourceId,
    documentType: documentType ?? null,
    templateId: template ? template.id : null,
    mode: template ? "guided" : "free",
    context: {
      label: context.label ?? null,
      pageId: context.pageId ?? null,
      passageId: context.passageId ?? null,
      transcriptionRevisionId: context.transcriptionRevisionId ?? null,
      documentDateInfo: documentDateInfo === null ? null : structuredClone(documentDateInfo),
      personIds: Array.isArray(context.personIds) ? [...new Set(context.personIds)] : [],
      facts: Array.isArray(context.facts) ? structuredClone(context.facts) : []
    },
    items: [],
    createdAt: isoNow(now),
    updatedAt: isoNow(now)
  });
}

function templateDescriptor(state, templateKey) {
  const template = state.templateId ? findCollectionTemplate(state.templateId) : null;
  if (!template) throw new TypeError("Cette collecte n’a pas de modèle guidé");
  const descriptor = template.items.find(item => item.key === templateKey);
  if (!descriptor) throw new TypeError(`Type d’information absent du modèle ${template.id} : ${templateKey}`);
  return descriptor;
}

/** Ajoute une information issue du modèle guidé. Elle reste non sélectionnée et
    non validée : une suggestion n’est jamais une affirmation documentaire. */
export function addGuidedItem(state, { templateKey, entry = {}, selected = false, now, makeId = defaultMakeId } = {}) {
  assertState(state);
  const descriptor = templateDescriptor(state, templateKey);
  const next = clone(state);
  next.items.push(toItem(
    makeId(), "guided",
    { templateKey: descriptor.key, label: descriptor.label, group: descriptor.group, kind: descriptor.kind, mode: descriptor.mode },
    entry, selected, now
  ));
  return touch(next, now);
}

/** Ajoute une information libre (lettres, journaux, actes notariés…) : intitulé
    explicite et type d’information choisi parmi les types existants. */
export function addFreeItem(state, { label, kind = "free-text", entry = {}, selected = false, now, makeId = defaultMakeId } = {}) {
  assertState(state);
  if (typeof label !== "string" || !label.trim() || label.length > ASSERTION_LIMITS.text) {
    throw new TypeError("Une information libre exige un intitulé explicite");
  }
  if (!KIND_SET.has(kind)) throw new TypeError(`Type d’information inconnu : ${kind}`);
  const next = clone(state);
  next.items.push(toItem(
    makeId(), "free",
    { label: label.trim(), group: "Informations libres", kind, mode: "free" },
    entry, selected, now
  ));
  return touch(next, now);
}

/** Modifie une information non encore enregistrée. Les saisies sont conservées :
    seules les valeurs fournies sont remplacées. */
export function updateCollectionItem(state, itemId, patch = {}, { now } = {}) {
  assertState(state);
  const next = clone(state);
  const item = findItem(next, itemId);
  if (item.status === "registered") throw new TypeError("Une information enregistrée ne peut plus être modifiée ici");
  if (patch.label !== undefined) {
    if (typeof patch.label !== "string" || !patch.label.trim()) throw new TypeError("intitulé invalide");
    item.label = patch.label.trim();
  }
  if (patch.kind !== undefined) {
    if (!KIND_SET.has(patch.kind)) throw new TypeError(`Type d’information inconnu : ${patch.kind}`);
    item.kind = patch.kind;
  }
  /* Changement de type vers/depuis une suggestion (G01) : le gabarit suit le
     type, sans jamais fabriquer d'information vide. */
  if ("templateKey" in patch) {
    if (patch.templateKey === null) {
      item.templateKey = null;
    } else if (typeof patch.templateKey === "string" && patch.templateKey) {
      templateDescriptor(next, patch.templateKey); /* valide l'existence de la suggestion */
      item.templateKey = patch.templateKey;
      if (patch.kind === undefined) item.kind = templateDescriptor(next, patch.templateKey).kind;
    }
  }
  if (patch.entry !== undefined) {
    if (!patch.entry || typeof patch.entry !== "object" || Array.isArray(patch.entry)) throw new TypeError("Saisie invalide");
    item.entry = baseEntry({ ...item.entry, ...patch.entry });
  }
  if (patch.selected !== undefined) item.selected = Boolean(patch.selected);
  item.status = "draft";
  item.errors = [];
  item.assertion = null;
  /* Les identifiants déjà émis restent figés : tant que l'information n'est
     pas enregistrée, réutiliser les mêmes identifiants garantit qu'un nouvel
     essai ne peut pas créer un doublon technique. */
  item.registration = item.registration?.ids ? { ids: item.registration.ids } : null;
  item.updatedAt = isoNow(now);
  return touch(next, now);
}

/** Retire une information tant qu’elle n’est pas enregistrée. */
export function removeCollectionItem(state, itemId, { now } = {}) {
  assertState(state);
  const next = clone(state);
  const item = findItem(next, itemId);
  if (item.status === "registered") throw new TypeError("Une information enregistrée ne peut pas être retirée de la collecte");
  next.items = next.items.filter(entry => entry.id !== itemId);
  return touch(next, now);
}

function setSelection(state, itemIds, selected, now) {
  assertState(state);
  if (!Array.isArray(itemIds) || !itemIds.length) throw new TypeError("Aucune information fournie");
  const next = clone(state);
  for (const id of itemIds) {
    const item = findItem(next, id);
    item.selected = selected;
    item.updatedAt = isoNow(now);
  }
  return touch(next, now);
}

/** Sélection explicite : seule une information sélectionnée peut être validée puis enregistrée. */
export function selectCollectionItems(state, itemIds, { now } = {}) {
  return setSelection(state, itemIds, true, now);
}

export function deselectCollectionItems(state, itemIds, { now } = {}) {
  return setSelection(state, itemIds, false, now);
}

/** Change le mode de saisie en conservant strictement toutes les informations. */
export function setCollectionMode(state, mode, { now } = {}) {
  assertState(state);
  if (!COLLECTION_MODES.includes(mode)) throw new TypeError(`Mode de collecte inconnu : ${mode}`);
  const next = clone(state);
  next.mode = mode;
  return touch(next, now);
}

/** Préremplissage explicite du contexte disponible (personnes, date d’acte,
    passage). Rien n’est imposé silencieusement : l’appelant décide. */
export function prefillItemFromContext(state, itemId, { now } = {}) {
  assertState(state);
  const next = clone(state);
  const item = findItem(next, itemId);
  if (item.status === "registered") throw new TypeError("Une information enregistrée ne peut plus être préremplie");
  const descriptor = item.templateKey ? templateDescriptor(next, item.templateKey) : null;
  /* Les personnes ne sont proposées que si le modèle suggère des rôles : un
     modèle ou une information libre n'impose jamais de sujet. */
  if (!item.entry.subjects.length && descriptor?.subjectRoles?.length && next.context.personIds.length) {
    const role = descriptor.subjectRoles[0];
    item.entry.subjects = next.context.personIds.map(personId => ({
      personId, role, identification: "identified", label: "", identificationUncertainty: "certain"
    }));
  }
  if (!item.entry.dates.actDateInfo && next.context.documentDateInfo) {
    item.entry.dates.actDateInfo = structuredClone(next.context.documentDateInfo);
  }
  if (!Object.keys(item.entry.reference).length
    && (next.context.pageId || next.context.passageId || next.context.transcriptionRevisionId)) {
    item.entry.reference = {
      pageId: next.context.pageId,
      passageId: next.context.passageId,
      transcriptionRevisionId: next.context.transcriptionRevisionId
    };
  }
  if (item.assertion) {
    item.assertion = null;
    item.status = "draft";
    item.errors = [];
  }
  item.updatedAt = isoNow(now);
  return touch(next, now);
}

/** Construit le snapshot complet d’affirmation d’une information. */
function buildAssertionData(state, item) {
  const reference = { ...(state.context.passageId || state.context.pageId || state.context.transcriptionRevisionId ? {
    pageId: state.context.pageId,
    passageId: state.context.passageId,
    transcriptionRevisionId: state.context.transcriptionRevisionId
  } : {}), ...(item.entry.reference || {}) };
  const citation = reference.citation ?? "";
  const photographId = reference.photographId ?? null;
  const zone = reference.zone ?? null;
  const pageId = reference.pageId ?? null;
  const passageId = reference.passageId ?? null;
  const transcriptionRevisionId = reference.transcriptionRevisionId ?? null;
  const documentReference = {
    documentId: state.documentId,
    pageId,
    passageId,
    photographId,
    zone,
    transcriptionRevisionId,
    citation: typeof citation === "string" ? citation : "",
    referenceUncertainty: item.entry.readingUncertainty ?? "certain"
  };
  const dates = item.entry.dates || {};
  for (const key of Object.keys(dates)) {
    if (!["eventDateInfo", "referenceDateInfo", "actDateInfo", "collectionDateInfo", "attestedPeriod"].includes(key)) {
      throw new TypeError(`Emplacement temporel inconnu : ${key}`);
    }
  }
  return createDocumentaryAssertion({
    documentId: state.documentId,
    sourceId: state.sourceId,
    kind: item.kind,
    /* Intitulé libre persisté : obligatoire quand le type générique ne suffit
       pas (type libre, information commune à intitulé propre) ; nul pour une
       suggestion dont le type générique suffit (« Grade » reste « Profession »
       — contrat documenté par la suite d'émulation). R108 : les suggestions de
       type « relationship » portent un rôle précis (Témoins, Déclarants,
       Conjoint…) que « Lien familial » dénaturerait sur le plan généalogique —
       leur libellé est donc conservé à l'enregistrement. */
    infoLabel: (item.kind === "free-text" || !item.templateKey || item.kind === "relationship")
      ? (item.label || null)
      : null,
    literalValue: item.entry.literalValue ?? null,
    normalizedValue: item.entry.normalizedValue ?? null,
    translation: item.entry.translation ?? null,
    interpretation: item.entry.interpretation ?? null,
    subjects: item.entry.subjects,
    references: [documentReference],
    eventDateInfo: dates.eventDateInfo ?? null,
    referenceDateInfo: dates.referenceDateInfo ?? null,
    actDateInfo: dates.actDateInfo ?? null,
    collectionDateInfo: dates.collectionDateInfo ?? null,
    attestedPeriod: dates.attestedPeriod ?? null,
    readingUncertainty: item.entry.readingUncertainty ?? "certain",
    identificationUncertainty: item.entry.identificationUncertainty ?? "certain",
    interpretationUncertainty: item.entry.interpretationUncertainty ?? "certain",
    comments: item.entry.comments ?? ""
  });
}

/** Valide EXPLICITEMENT la sélection. Les informations non sélectionnées sont
    laissées intactes, les saisies ne sont jamais supprimées et chaque information
    reçoit un résultat précis. */
export function validateCollectionSelection(state, { now } = {}) {
  assertState(state);
  const next = clone(state);
  const results = [];
  let validCount = 0;
  let invalidCount = 0;
  for (const item of next.items) {
    if (!item.selected || item.status === "registered") continue;
    try {
      /* Une information sans aucune valeur saisie n’est pas validable : une
         suggestion de modèle n’est jamais une affirmation documentaire. Les
         dates saisies comptent comme une valeur (information de type date). */
      const hasValue = Boolean(
        (item.entry.literalValue || "").trim()
        || (item.entry.normalizedValue || "").trim()
        || (item.entry.translation || "").trim()
        || (item.entry.interpretation || "").trim()
        || item.entry.subjects.length
        || Object.keys(item.entry.dates || {}).length
      );
      if (!hasValue) throw new TypeError("Aucune valeur saisie pour cette information");
      item.assertion = buildAssertionData(next, item);
      item.errors = [];
      item.status = "valid";
      validCount += 1;
    } catch (error) {
      item.assertion = null;
      item.errors = [{ field: /^[a-zA-Z][a-zA-Z0-9.[\]]*/.exec(error.message)?.[0] || "entry", message: error.message }];
      item.status = "invalid";
      invalidCount += 1;
    }
    item.updatedAt = isoNow(now);
    results.push({
      itemId: item.id,
      label: item.label,
      status: item.status,
      valid: item.status === "valid",
      errors: item.errors.map(entry => ({ ...entry }))
    });
  }
  touch(next, now);
  return {
    state: next,
    report: {
      checked: results.length,
      selected: next.items.filter(item => item.selected).length,
      validCount,
      invalidCount,
      results
    }
  };
}

/** Prépare l’enregistrement des informations valides et sélectionnées. Les
    identifiants sont générés UNE fois puis figés : un nouvel essai renvoie les
    mêmes identifiants, ce que la callable traite en idempotence. */
export function prepareCollectionRegistration(state, { now, makeId = defaultMakeId, reason } = {}) {
  assertState(state);
  const next = clone(state);
  const payloads = [];
  const skipped = [];
  const registrationReason = typeof reason === "string" && reason.trim()
    ? reason.trim()
    : "Enregistrement d’une collecte documentaire";
  for (const item of next.items) {
    /* Éligibles : valides, mais aussi déjà échoués ou reportés — un nouvel
       essai doit rester possible avec les mêmes identifiants. */
    const eligible = item.selected && item.assertion
      && ["valid", "failed", "deferred"].includes(item.status);
    if (!eligible) {
      if (item.selected) {
        skipped.push({ itemId: item.id, label: item.label, reason: item.status === "invalid" ? "invalid" : "not-validated" });
      }
      continue;
    }
    if (item.registration?.result) {
      skipped.push({ itemId: item.id, label: item.label, reason: "already-registered" });
      continue;
    }
    if (!item.registration?.ids) {
      item.registration = { ids: { assertionId: makeId(), revisionId: makeId(), eventId: makeId() } };
    }
    payloads.push({
      itemId: item.id,
      name: "assertion.create",
      payload: {
        id: item.registration.ids.assertionId,
        revisionId: item.registration.ids.revisionId,
        eventId: item.registration.ids.eventId,
        data: item.assertion,
        reason: registrationReason
      }
    });
    item.updatedAt = isoNow(now);
  }
  touch(next, now);
  return { state: next, payloads, skipped };
}

/** Applique le résultat de chaque enregistrement. Les écritures sont
    individuelles : un échec n’efface jamais les saisies ni les enregistrements
    déjà acquis, et l’état signale précisément les écritures partielles. */
export function applyCollectionRegistrationResults(state, results = [], { now } = {}) {
  assertState(state);
  if (!Array.isArray(results)) throw new TypeError("Résultats d’enregistrement invalides");
  const next = clone(state);
  const applied = [];
  for (const result of results) {
    const item = next.items.find(entry => entry.id === result?.itemId);
    if (!item) throw new TypeError(`Résultat pour une information inconnue : ${result?.itemId}`);
    if (result.ok) {
      const value = result.result || {};
      item.status = "registered";
      item.errors = [];
      item.registration = {
        ...(item.registration || {}),
        assertionId: value.id || item.registration?.ids?.assertionId || null,
        revisionId: value.revisionId || item.registration?.ids?.revisionId || null,
        eventId: value.eventId || item.registration?.ids?.eventId || null,
        version: value.version ?? 1,
        idempotent: Boolean(value.idempotent),
        at: isoNow(now)
      };
      applied.push({ itemId: item.id, status: "registered", idempotent: item.registration.idempotent });
    } else {
      const error = result.error || {};
      const deferred = error.code === "permission-denied";
      item.status = deferred ? "deferred" : "failed";
      item.registration = {
        ...(item.registration || {}),
        error: { code: error.code || "unknown", message: error.message || "Enregistrement impossible" },
        at: isoNow(now)
      };
      item.errors = [{ field: "registration", message: item.registration.error.message }];
      applied.push({ itemId: item.id, status: item.status, code: item.registration.error.code });
    }
    item.updatedAt = isoNow(now);
  }
  touch(next, now);
  return { state: next, applied, partial: applied.filter(entry => entry.status !== "registered") };
}

/* ── Doublons potentiels (non destructifs) ────────────────────────────── */

/** Empreinte de contenu INDEPENDANTE de l’emplacement : deux documents ou deux
    passages peuvent porter le même contenu, ce qui n’est pas un doublon à
    supprimer mais un rapprochement à signaler. */
function assertionFingerprint(data) {
  return stableStringify({
    kind: data.kind,
    literalValue: data.literalValue ?? null,
    normalizedValue: data.normalizedValue ?? null,
    subjects: (data.subjects || []).map(subject => [subject.personId ?? null, subject.role, subject.identification]),
    dates: [data.eventDateInfo ?? null, data.referenceDateInfo ?? null, data.actDateInfo ?? null],
    interpretation: data.interpretation ?? null
  });
}

function normalizeForComparison(source, data, { documentId, passageId } = {}) {
  return {
    id: source.id ?? null,
    documentId: documentId ?? data?.documentId ?? null,
    passageId: passageId ?? data?.references?.[0]?.passageId ?? null,
    factId: source.factId ?? null,
    relation: source.relation ?? "mentions",
    scope: source.scope ?? null,
    sourceValue: data?.normalizedValue ?? data?.literalValue ?? null,
    interpretation: data?.interpretation ?? null,
    kind: data?.kind ?? null,
    referenceDateInfo: data?.eventDateInfo ?? data?.referenceDateInfo ?? null,
    fingerprint: data ? assertionFingerprint(data) : null
  };
}

/** Compare deux informations (ou une information et une affirmation existante)
    et rend une classification explicite. Aucune écriture, aucune fusion. */
export function classifyCollectionDuplicate(left, right) {
  if (!left || !right) throw new TypeError("Deux informations sont requises");
  if (left.id !== null && left.id === right.id) return "none";
  const sameDocument = left.documentId !== null && left.documentId === right.documentId;
  const samePassage = (left.passageId ?? null) === (right.passageId ?? null) && left.passageId !== null;
  if (left.fingerprint !== null && left.fingerprint === right.fingerprint) {
    if (samePassage) return "same-passage-identical";
    if (sameDocument) return "identical-other-passage";
    return "similar-other-document";
  }
  if (left.kind !== null && right.kind !== null && left.kind !== right.kind) return "none";
  const difference = classifyDocumentaryDifference({
    left: {
      factId: left.factId ?? null, sourceValue: left.sourceValue,
      relation: left.relation, scope: left.scope, referenceDateInfo: left.referenceDateInfo
    },
    right: {
      factId: right.factId ?? null, sourceValue: right.sourceValue,
      relation: right.relation, scope: right.scope, referenceDateInfo: right.referenceDateInfo
    }
  });
  if (left.interpretation !== null && right.interpretation !== null
    && left.interpretation !== right.interpretation && samePassage) {
    return "different-interpretation";
  }
  if (difference.kind === "contradiction") return "contradiction";
  if (left.referenceDateInfo && right.referenceDateInfo
    && stableStringify(left.referenceDateInfo) !== stableStringify(right.referenceDateInfo)) {
    return "different-date";
  }
  /* Sans dates de référence comparables, une valeur différente n’établit PAS
     une date différente : aucune catégorie n’est forcée. */
  return "none";
}

/** Détecte les doublons potentiels entre les informations de la collecte et des
    affirmations déjà enregistrées. Le rapport est purement indicatif. */
export function detectCollectionDuplicates(state, existingAssertions = [], { now } = {}) {
  assertState(state);
  if (!Array.isArray(existingAssertions)) throw new TypeError("Liste d’affirmations existantes invalide");
  const next = clone(state);
  const existing = existingAssertions.map(entry => normalizeForComparison(
    { id: entry.id ?? null, factId: entry.factId ?? null, relation: entry.relation ?? "mentions", scope: entry.scope ?? null },
    entry.data || entry,
    { documentId: entry.documentId ?? entry.data?.documentId ?? null }
  ));
  const report = [];
  for (const item of next.items) {
    if (!item.assertion) {
      item.duplicates = [];
      continue;
    }
    const mine = normalizeForComparison({
      id: item.id,
      scope: item.reconciliation?.scope ?? null,
      relation: item.reconciliation?.relation ?? "mentions"
    }, item.assertion, { documentId: next.documentId });
    const matches = [];
    for (const other of existing) {
      if (item.registration?.assertionId && item.registration.assertionId === other.id) continue;
      const kind = classifyCollectionDuplicate(mine, other);
      if (kind !== "none") matches.push({ kind, otherId: other.id, otherDocumentId: other.documentId, scope: "existing" });
    }
    for (const peer of next.items) {
      if (peer.id === item.id || !peer.assertion) continue;
      const other = normalizeForComparison({
        id: peer.id,
        scope: peer.reconciliation?.scope ?? null,
        relation: peer.reconciliation?.relation ?? "mentions"
      }, peer.assertion, { documentId: next.documentId });
      const kind = classifyCollectionDuplicate(mine, other);
      if (kind !== "none") matches.push({ kind, otherId: peer.id, otherDocumentId: next.documentId, scope: "collection" });
    }
    item.duplicates = matches;
    if (matches.length) report.push({ itemId: item.id, label: item.label, matches: matches.map(entry => ({ ...entry })) });
    item.updatedAt = isoNow(now);
  }
  touch(next, now);
  return { state: next, report };
}

/* ── Rapprochements généalogiques facultatifs ─────────────────────────── */

/** Prépare un rapprochement SANS jamais bloquer l’enregistrement de
    l’affirmation et sans écrire de `factId` dans celle-ci. */
export function prepareItemReconciliation(state, itemId, {
  kind, factId = null, factRevisionId = null, factType = null, factOwnerPersonId = null,
  relation = "mentions", scope = null, reason = "", now
} = {}) {
  assertState(state);
  if (!RECONCILIATION_KIND_SET.has(kind)) throw new TypeError(`Rapprochement inconnu : ${kind}`);
  if (["fact-attachment", "partial-justification"].includes(kind) && !factId) {
    throw new TypeError("Ce rapprochement exige un fait existant");
  }
  if (kind === "contradiction" && relation !== "contradicts") {
    throw new TypeError("Une information contradictoire exige la relation « contradicts »");
  }
  if (scope !== null && !PROOF_SCOPES.includes(scope)) throw new TypeError(`Portée de justificatif inconnue : ${scope}`);
  const next = clone(state);
  const item = findItem(next, itemId);
  item.reconciliation = {
    kind,
    factId: factId ?? null,
    factRevisionId: factRevisionId ?? null,
    factType: factType ?? null,
    factOwnerPersonId: factOwnerPersonId ?? null,
    relation: kind === "unlinked" ? null : relation,
    scope: scope ?? null,
    reason: typeof reason === "string" ? reason : "",
    preparedAt: isoNow(now)
  };
  item.updatedAt = isoNow(now);
  return touch(next, now);
}

export function clearItemReconciliation(state, itemId, { now } = {}) {
  assertState(state);
  const next = clone(state);
  findItem(next, itemId).reconciliation = null;
  return touch(next, now);
}

/* ── Synthèse, sérialisation, contrat d’interface ─────────────────────── */

export function collectionSummary(state) {
  assertState(state);
  const count = status => state.items.filter(item => item.status === status).length;
  /* G01/G02 : seuls les rattachements à un FAIT réellement préparés sont
     comptés — « Conserver sans rattachement » n'est pas un rapprochement. */
  const reconciled = state.items.filter(item => item.reconciliation
    && item.reconciliation.factId && item.reconciliation.kind !== "unlinked");
  return {
    collectionId: state.collectionId,
    documentId: state.documentId,
    templateId: state.templateId,
    documentType: state.documentType,
    mode: state.mode,
    items: state.items.length,
    guided: state.items.filter(item => item.source === "guided").length,
    free: state.items.filter(item => item.source === "free").length,
    selected: state.items.filter(item => item.selected).length,
    draft: count("draft"),
    valid: count("valid"),
    invalid: count("invalid"),
    registered: count("registered"),
    failed: count("failed"),
    deferred: count("deferred"),
    duplicates: state.items.filter(item => item.duplicates.length).length,
    reconciliations: reconciled.length,
    reconciliationsRegistered: reconciled.filter(item => item.status === "registered").length
  };
}

export function serializeCollection(state) {
  assertState(state);
  return JSON.stringify(state);
}

export function parseCollection(raw) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  return assertState(structuredClone(parsed));
}

/**
 * Contrat d’interface du lot 01-F : une vue plane et stable, sans référence aux
 * structures internes. Les sections regroupent les informations par libellé de
 * modèle ; les erreurs, doublons et rapprochements sont portés PAR information.
 */
export function presentCollection(state, { document = null, existingAssertions = [] } = {}) {
  assertState(state);
  const summary = collectionSummary(state);
  const groups = new Map();
  for (const item of state.items) {
    const key = item.group || "Informations relevées";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      id: item.id,
      label: item.label,
      kind: item.kind,
      source: item.source,
      mode: item.mode,
      templateKey: item.templateKey,
      status: item.status,
      selected: item.selected,
      errors: item.errors.map(entry => ({ ...entry })),
      literalValue: item.entry.literalValue ?? null,
      normalizedValue: item.entry.normalizedValue ?? null,
      subjects: structuredClone(item.entry.subjects),
      dates: structuredClone(item.entry.dates),
      registered: item.status === "registered",
      registration: item.registration ? structuredClone(item.registration) : null,
      duplicates: structuredClone(item.duplicates),
      reconciliation: item.reconciliation ? structuredClone(item.reconciliation) : null
    });
  }
  const template = state.templateId ? findCollectionTemplate(state.templateId) : null;
  return {
    document: document ? structuredClone(document) : { id: state.documentId, type: state.documentType },
    collection: {
      id: state.collectionId,
      mode: state.mode,
      template: template ? { id: template.id, label: template.label } : null,
      documentType: state.documentType,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt
    },
    modes: [...COLLECTION_MODES],
    sections: [...groups].map(([group, items]) => ({ group, items })),
    summary,
    validation: {
      validated: summary.valid + summary.invalid,
      pending: state.items.filter(item => item.selected && item.status === "draft").length
    },
    duplicates: state.items.filter(item => item.duplicates.length)
      .map(item => ({ itemId: item.id, label: item.label, matches: structuredClone(item.duplicates) })),
    reconciliations: state.items.filter(item => item.reconciliation)
      .map(item => ({ itemId: item.id, label: item.label, ...structuredClone(item.reconciliation) })),
    actions: {
      canAdd: true,
      canValidate: state.items.some(item => item.selected && item.status === "draft"),
      canRegister: state.items.some(item => item.selected && item.status === "valid" && !item.registration?.result),
      hasErrors: summary.invalid > 0 || summary.failed > 0,
      hasPartialRegistration: summary.registered > 0 && (summary.failed > 0 || summary.deferred > 0 || summary.valid > 0)
    },
    existingAssertionCount: existingAssertions.length
  };
}
