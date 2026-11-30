/* Modèle pur des faits généalogiques autonomes versionnés (lot 01-D).
   Un fait officiel est distinct : des attestations historiques imbriquées dans
   people, des affirmations documentaires (lot 01-C) et des justificatifs.
   Aucun accès Firebase, DOM ou réseau ; aucun écrit ici. La première famille
   ouverte est "profession" ; le contrat ci-dessous reste générique (sujet,
   type, tête, révisions) pour les familles ultérieures, non implémentées. */

import { GENEALOGY_DATE_TYPES, normalizeGenealogyDate } from "./genealogy-date.js";

export const FACT_TYPES = Object.freeze(["profession"]);
export const FACT_STATES = Object.freeze(["active", "retracted"]);
export const FACT_SUBJECT_KINDS = Object.freeze(["person"]);
export const FACT_SCHEMA_VERSION = 1;
export const LEGACY_PROFESSION_FIELD = "professions";
export const LEGACY_ORIGIN_KIND = "people.professions";
export const FACT_LIMITS = Object.freeze({
  label: 300,
  place: 500,
  attributes: 16,
  attributeKey: 40,
  attributeValue: 500,
  reason: 2000,
  fingerprint: 1500,
  conversionsPerPerson: 100
});
/* Champ additif borné sur la fiche personne : clé = identifiant opaque du fait,
   valeur = clé de l'entrée legacy (identifiant d'entrée, sinon empreinte).
   Ce n'est ni une nouvelle collection ni une seconde représentation officielle :
   c'est la CLAIM d'exclusivité de la transition, qui rend deux conversions
   concurrentes mutuellement excluantes, ainsi que le repère de lecture. */
export const LEGACY_PROFESSION_LINK_FIELD = "professionFactLinks";

function requireString(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(`${field} doit être une chaîne non vide de ${max} caractères maximum`);
  }
  return value;
}

function optionalString(value, field, max) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > max) throw new TypeError(`${field} doit être une chaîne ou null`);
  return value;
}

function freezeDeep(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freezeDeep);
  return Object.freeze(value);
}

function cloneValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
}

function validDateInfo(value, field) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value) || !GENEALOGY_DATE_TYPES.includes(value.type)) {
    throw new TypeError(`${field} doit respecter un type de date généalogique ou être null`);
  }
  const normalized = normalizeGenealogyDate(value);
  if (normalized.type !== value.type) throw new TypeError(`${field} est invalide`);
  return cloneValue(value);
}

/**
 * Snapshot complet du contenu officiel d'un fait. Ce n'est ni une affirmation
 * de source, ni un justificatif : `label`/`dateInfo`/`place` sont la valeur
 * officialisée, jamais l'interprétation d'un document.
 */
export function createFactData(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Un snapshot de fait doit être un objet");
  const allowedKeys = ["schemaVersion", "factType", "label", "dateInfo", "place", "attributes"];
  const unknownKey = Object.keys(input).find(key => !allowedKeys.includes(key));
  if (unknownKey) throw new TypeError(`Champ de fait non reconnu : ${unknownKey}`);
  if (input.schemaVersion !== undefined && input.schemaVersion !== FACT_SCHEMA_VERSION) {
    throw new TypeError("schemaVersion de fait non reconnu");
  }
  const { factType, label, dateInfo = null, place = null, attributes = {} } = input;
  if (!FACT_TYPES.includes(factType)) throw new TypeError("Type de fait non pris en charge pour cette version du schéma");
  const normalizedLabel = requireString(label, "fact.label", FACT_LIMITS.label);
  if (attributes === null || typeof attributes !== "object" || Array.isArray(attributes)) {
    throw new TypeError("attributes doit être une carte d'attributs");
  }
  const keys = Object.keys(attributes);
  if (keys.length > FACT_LIMITS.attributes) throw new TypeError(`attributes doit contenir au plus ${FACT_LIMITS.attributes} entrées`);
  const normalizedAttributes = {};
  for (const key of keys.sort()) {
    if (typeof key !== "string" || !key.trim() || key.length > FACT_LIMITS.attributeKey) throw new TypeError("Clé d'attribut invalide");
    const value = attributes[key];
    if (value !== null && typeof value !== "string") throw new TypeError("Un attribut de fait est soit une chaîne, soit null");
    normalizedAttributes[key] = optionalString(value, `attributes.${key}`, FACT_LIMITS.attributeValue);
  }
  return freezeDeep({
    schemaVersion: FACT_SCHEMA_VERSION,
    factType,
    label: normalizedLabel,
    dateInfo: validDateInfo(dateInfo, "dateInfo"),
    place: optionalString(place, "place", FACT_LIMITS.place),
    attributes: normalizedAttributes
  });
}

export function validLegacyOrigin(origin, { subjectKind, subjectId } = {}) {
  if (origin === null || origin === undefined) return null;
  if (typeof origin !== "object" || Array.isArray(origin)) throw new TypeError("legacyOrigin doit être un objet ou null");
  const unknown = Object.keys(origin).filter(key => !["kind", "personId", "entryId", "entryIndex", "entryFingerprint"].includes(key));
  if (unknown.length) throw new TypeError(`Champ legacyOrigin inconnu : ${unknown[0]}`);
  if (origin.kind !== LEGACY_ORIGIN_KIND) throw new TypeError("legacyOrigin.kind non reconnu");
  if (subjectKind !== "person" || origin.personId !== subjectId) {
    throw new TypeError("legacyOrigin doit pointer vers le sujet exact du fait");
  }
  if (origin.entryId !== null && typeof origin.entryId !== "string") throw new TypeError("legacyOrigin.entryId doit être une chaîne ou null");
  if (!Number.isInteger(origin.entryIndex) || origin.entryIndex < 0) throw new TypeError("legacyOrigin.entryIndex doit être un entier positif");
  if (typeof origin.entryFingerprint !== "string" || !origin.entryFingerprint
    || origin.entryFingerprint.length > FACT_LIMITS.fingerprint) {
    throw new TypeError("legacyOrigin.entryFingerprint doit être une empreinte bornée");
  }
  return freezeDeep({
    kind: origin.kind,
    personId: origin.personId,
    entryId: origin.entryId ?? null,
    entryIndex: origin.entryIndex,
    entryFingerprint: origin.entryFingerprint
  });
}

export function createFactHead({
  id, subjectKind, subjectId, factType, revisionId, version = 1, state = "active", legacyOrigin = null
} = {}) {
  requireString(id, "fact.id", 128);
  if (id.includes("/")) throw new TypeError("fact.id ne peut pas contenir de slash");
  if (!FACT_SUBJECT_KINDS.includes(subjectKind)) throw new TypeError("subjectKind non reconnu");
  requireString(subjectId, "fact.subjectId", 128);
  if (!FACT_TYPES.includes(factType)) throw new TypeError("Type de fait non pris en charge");
  requireString(revisionId, "fact.revisionId", 128);
  if (!Number.isInteger(version) || version < 1) throw new TypeError("Version de fait invalide");
  if (!FACT_STATES.includes(state)) throw new TypeError("État de fait non reconnu");
  return freezeDeep({
    id,
    subjectKind,
    subjectId,
    factType,
    revisionId,
    version,
    schemaVersion: FACT_SCHEMA_VERSION,
    state,
    legacyOrigin: validLegacyOrigin(legacyOrigin, { subjectKind, subjectId })
  });
}

export function createFactRevision({ id, factId, revisionNumber, previousRevisionId = null, data, eventId } = {}) {
  for (const [value, field] of [[id, "fact revision id"], [factId, "factId"], [eventId, "eventId"]]) {
    requireString(value, field, 128);
    if (value.includes("/")) throw new TypeError(`${field} ne peut pas contenir de slash`);
  }
  if (!Number.isInteger(revisionNumber) || revisionNumber < 1) throw new TypeError("revisionNumber invalide");
  if (previousRevisionId !== null && (typeof previousRevisionId !== "string" || !previousRevisionId.trim())) {
    throw new TypeError("previousRevisionId doit être une chaîne non vide ou null");
  }
  if (previousRevisionId === id) throw new Error("Une révision ne peut pas se référencer elle-même");
  if ((previousRevisionId === null) !== (revisionNumber === 1)) {
    throw new TypeError("La première révision seule n'a pas de révision précédente");
  }
  const snapshot = createFactData(data);
  return freezeDeep({
    objectId: factId,
    revisionNumber,
    schemaVersion: FACT_SCHEMA_VERSION,
    previousRevisionId,
    data: snapshot,
    eventId
  });
}

export function factMatchesSubject(head, personId) {
  return Boolean(head && head.subjectKind === "person" && head.subjectId === personId);
}

/** JSON stable (clés triées) : base de l'empreinte d'une entrée legacy. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

/* L'identité d'une entrée profession legacy repose sur sa valeur, jamais sur sa
   position seule. Les attestations sont exclues : elles restent lisibles et
   modifiables par leur propre mécanique sans changer l'identité du fait. */
const LEGACY_IDENTITY_KEYS = Object.freeze([
  "id", "label", "dateInfo", "year", "place", "kind", "source", "comment"
]);

export function professionEntryCore(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("Une entrée de profession legacy doit être un objet");
  }
  const core = {};
  for (const key of LEGACY_IDENTITY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(entry, key)) core[key] = cloneValue(entry[key]);
  }
  return core;
}

export function professionEntryFingerprint(entry) {
  return stableStringify(professionEntryCore(entry));
}

/** Clé stable d'une entrée legacy : son identifiant, sinon son empreinte. */
export function professionFactEntryKey({ entryId = null, entryFingerprint = "" } = {}) {
  return typeof entryId === "string" && entryId.trim() ? entryId : entryFingerprint;
}

/**
 * Revendique la conversion d'une entrée dans le champ borné de la fiche
 * personne. Retourne null si une autre fait détient déjà cette entrée.
 */
export function claimProfessionFactLink(links, { factId, entryKey }) {
  if (links !== undefined && links !== null && (typeof links !== "object" || Array.isArray(links))) {
    throw new TypeError("professionFactLinks doit être une carte");
  }
  const current = { ...(links || {}) };
  if (Object.keys(current).length >= FACT_LIMITS.conversionsPerPerson && !(factId in current)) {
    throw new Error("Trop de professions déjà converties pour cette personne : conversion maintenue désactivée.");
  }
  const holder = Object.keys(current).find(key => current[key] === entryKey);
  if (holder && holder !== factId) return null;
  current[factId] = entryKey;
  return current;
}

/**
 * Convertit une entrée profession legacy en snapshot de fait autonome.
 * Aucune période n'est fabriquée : seuls `dateInfo` déjà structuré et un
 * millésime `year` entier sont repris, sous forme de date d'année.
 */
export function professionFactDataFromLegacyEntry(entry) {
  const core = professionEntryCore(entry);
  let dateInfo = null;
  if (core.dateInfo != null) dateInfo = validDateInfo(core.dateInfo, "legacy.dateInfo");
  else if (Number.isInteger(core.year) && core.year >= 1 && core.year <= 9999) dateInfo = { type: "year", year: core.year };
  return createFactData({
    factType: "profession",
    label: core.label,
    dateInfo,
    place: typeof core.place === "string" ? core.place : null
  });
}

function ambiguity(limit, message, details = {}) {
  return Object.freeze({ ok: false, limit, message, ...details });
}

/**
 * Repère SANS deviner une entrée profession legacy. Trois issues possibles :
 * "found" (entrée identifiée de façon certaine), "ambiguous" (plusieurs
 * occurrences indistinguables => conversion bloquée), "missing" (entrée
 * introuvable => l'état observé a changé).
 */
export function locateLegacyProfession(entries, { entryIndex = null, entryId = null } = {}) {
  if (!Array.isArray(entries)) throw new TypeError("entries doit être un tableau");
  const normalizedId = typeof entryId === "string" && entryId.trim() ? entryId : null;
  if (normalizedId) {
    const matches = [];
    entries.forEach((entry, index) => { if (entry?.id === normalizedId) matches.push({ entry, index }); });
    if (matches.length === 0) return { state: "missing", matches: [] };
    if (matches.length > 1) return { state: "ambiguous", matches };
    return { state: "found", matches, index: matches[0].index, entry: matches[0].entry };
  }
  if (Number.isInteger(entryIndex) && entryIndex >= 0 && entryIndex < entries.length) {
    const entry = entries[entryIndex];
    if (!entry || typeof entry !== "object") return { state: "missing", matches: [] };
    return { state: "found", matches: [{ entry, index: entryIndex }], index: entryIndex, entry };
  }
  return { state: "missing", matches: [] };
}

/**
 * Prépare la conversion d'UNE entrée profession legacy en fait autonome.
 * La fonction est pure : elle ne convertit rien et ne crée aucune identité
 * historique. Une entrée ambiguë ou sans identification démontrée bloque.
 */
export function planLegacyProfessionConversion({ personId, entries, entryIndex = null, entryId = null } = {}) {
  requireString(personId, "personId", 128);
  const located = locateLegacyProfession(entries, { entryIndex, entryId });
  if (located.state === "missing") {
    return ambiguity("entry-missing", "Cette entrée n'existe plus dans la fiche : actualisez avant de convertir.");
  }
  if (located.state === "ambiguous") {
    return ambiguity("entry-ambiguous", "Plusieurs entrées historiques sont indistinguables : choisissez une entrée identifiable sans fabriquer de correspondance.", {
      matchIndexes: located.matches.map(match => match.index)
    });
  }
  const entry = located.entry;
  const fingerprint = professionEntryFingerprint(entry);
  if (fingerprint.length > FACT_LIMITS.fingerprint) {
    return ambiguity("entry-too-large", "Cette entrée historique dépasse la taille d'empreinte autorisée : la conversion est maintenie désactivée pour elle.");
  }
  if (!entryId && entries.filter(item => professionEntryFingerprint(item) === fingerprint).length > 1) {
    return ambiguity("entry-not-unique", "Deux entrées historiques portent exactement la même valeur : l'identification n'est pas démontrée.");
  }
  const legacyOrigin = validLegacyOrigin({
    kind: LEGACY_ORIGIN_KIND, personId, entryId: entry.id ?? null,
    entryIndex: located.index, entryFingerprint: fingerprint
  }, { subjectKind: "person", subjectId: personId });
  return Object.freeze({
    ok: true,
    entry,
    entryIndex: located.index,
    entryId: entry.id ?? null,
    fingerprint,
    entryKey: professionFactEntryKey(legacyOrigin),
    legacyOrigin,
    data: professionFactDataFromLegacyEntry(entry)
  });
}

/** Attestations historiques rattachées à une entrée legacy, jamais recréées. */
export function legacyProfessionAttestations(entry) {
  if (!entry || !Array.isArray(entry.attestations)) return [];
  return entry.attestations.map(cloneValue);
}

/**
 * Lecture commune : une seule représentation officielle par fait.
 * L'entrée legacy convertie n'est plus présentée comme officielle, mais ses
 * attestations historiques sont rattachées au fait pour ne jamais disparaître.
 * Une entrée legacy qui ne correspond plus à l'empreinte enregistrée est
 * signalée, jamais fusionnée ni supprimée.
 */
export function mergeProfessionViews({ legacyEntries = [], facts = [], factLinks = null } = {}) {
  if (!Array.isArray(legacyEntries)) throw new TypeError("legacyEntries doit être un tableau");
  if (!Array.isArray(facts)) throw new TypeError("facts doit être un tableau");
  if (factLinks !== null && factLinks !== undefined && (typeof factLinks !== "object" || Array.isArray(factLinks))) {
    throw new TypeError("factLinks doit être une carte");
  }
  const links = factLinks && typeof factLinks === "object" ? factLinks : null;
  const entries = [];
  const convertedLegacy = [];
  const divergences = [];
  const claimedIndexes = new Set();
  const seenFactIds = new Set();
  const duplicateFactIds = [];

  for (const fact of facts) {
    if (fact?.factType !== "profession") continue;
    if (seenFactIds.has(fact.id)) {
      duplicateFactIds.push(fact.id);
      continue;
    }
    seenFactIds.add(fact.id);
    const origin = fact.legacyOrigin || null;
    if (fact.state === "retracted") {
      if (origin) {
        const linkValue = links?.[fact.id];
        const linkMatches = !links || linkValue === professionFactEntryKey(origin);
        const located = linkMatches
          ? locateLegacyProfession(legacyEntries, { entryIndex: origin.entryIndex, entryId: origin.entryId })
          : { state: "missing" };
        if (located.state === "found" && professionEntryFingerprint(located.entry) === origin.entryFingerprint) {
          claimedIndexes.add(located.index);
          convertedLegacy.push({ factId: fact.id, entryIndex: located.index, entryId: origin.entryId });
        } else if (located.state === "found") {
          divergences.push({
            factId: fact.id, entryIndex: located.index, reason: "legacy-entry-changed",
            message: "L'entrée historique liée a changé après le retrait du fait autonome."
          });
        } else {
          divergences.push({
            factId: fact.id, entryIndex: origin.entryIndex,
            reason: linkMatches ? "legacy-entry-missing" : "link-mismatch",
            message: "La correspondance historique du fait retiré n'est plus résolvable."
          });
        }
      }
      continue;
    }
    let matchedIndex = null;
    let linkProblem = null;
    if (links && typeof fact.id === "string") {
      const linkValue = links[fact.id];
      if (origin) {
        if (linkValue === undefined) linkProblem = "link-missing";
        else if (linkValue !== professionFactEntryKey(origin)) linkProblem = "link-mismatch";
      }
    }
    if (origin && !linkProblem) {
      const located = locateLegacyProfession(legacyEntries, { entryIndex: origin.entryIndex, entryId: origin.entryId });
      if (located.state === "found") {
        if (professionEntryFingerprint(located.entry) === origin.entryFingerprint) {
          matchedIndex = located.index;
          claimedIndexes.add(matchedIndex);
          convertedLegacy.push({ factId: fact.id, entryIndex: matchedIndex, entryId: origin.entryId });
        } else {
          divergences.push({
            factId: fact.id,
            entryIndex: located.index,
            reason: "legacy-entry-changed",
            message: "L'entrée historique liée a changé : le fait reste la seule valeur officielle, l'écart est signalé."
          });
        }
      } else {
        divergences.push({
          factId: fact.id,
          entryIndex: origin.entryIndex,
          reason: located.state === "ambiguous" ? "legacy-entry-ambiguous" : "legacy-entry-missing",
          message: "La correspondance historique enregistrée n'est plus résolvable."
        });
      }
    } else if (linkProblem) {
      divergences.push({
        factId: fact.id,
        entryIndex: origin ? origin.entryIndex : -1,
        reason: linkProblem,
        message: "La correspondance portée par la fiche personne et celle du fait ne concordent plus."
      });
    }
    const legacyAttestations = matchedIndex === null ? [] : legacyProfessionAttestations(legacyEntries[matchedIndex]);
    entries.push({
      id: fact.id,
      source: "fact",
      autonomous: true,
      factId: fact.id,
      factVersion: fact.version ?? 1,
      label: fact.data?.label ?? "",
      dateInfo: fact.data?.dateInfo ?? null,
      place: fact.data?.place ?? null,
      attestations: legacyAttestations,
      legacyEntryId: matchedIndex === null ? null : (origin?.entryId ?? legacyEntries[matchedIndex]?.id ?? null),
      editable: false
    });
  }

  if (links) {
    for (const factId of Object.keys(links)) {
      if (!seenFactIds.has(factId)) {
        divergences.push({
          factId, entryIndex: -1, reason: "link-orphan",
          message: "La fiche personne référence une conversion dont le fait n'existe plus."
        });
      }
    }
  }

  legacyEntries.forEach((entry, index) => {
    if (claimedIndexes.has(index)) return;
    const divergence = divergences.find(item => item.entryIndex === index);
    entries.push({
      ...cloneValue(entry),
      source: "legacy",
      autonomous: false,
      factId: null,
      factVersion: null,
      attestations: legacyProfessionAttestations(entry),
      editable: true,
      divergedFrom: divergence ? divergence.factId : null
    });
  });

  return freezeDeep({
    entries,
    convertedLegacy,
    divergences,
    duplicateFactIds
  });
}

/** Signale un fait officiel qui demanderait un réexamen des liens dépendants. */
export function describeFactChange({ previousRevisionId, revisionId, factId, reason }) {
  requireString(factId, "factId", 128);
  if (previousRevisionId === revisionId) throw new Error("Le fait n'a pas changé de révision");
  return freezeDeep({
    kind: "fact-revised",
    factId,
    previousRevisionId: previousRevisionId ?? null,
    revisionId,
    reason: typeof reason === "string" ? reason : ""
  });
}
