/* Résolution de lecture des justificatifs, y compris les liens historiques
   conservés dans les attestations Personne/Foyer. Aucune écriture ni fusion de
   données : un justificatif conserve son identité propre. */

function proofData(record) {
  return record?.data && typeof record.data === "object" ? record.data
    : record && typeof record === "object" ? record : null;
}

function linkedProofIds(owner) {
  const ids = new Set();
  const add = attestations => {
    if (!Array.isArray(attestations)) return;
    for (const attestation of attestations) {
      if (!Array.isArray(attestation?.proofIds)) continue;
      for (const id of attestation.proofIds) if (typeof id === "string" && id) ids.add(id);
    }
  };
  add(owner?.birthAttestations);
  add(owner?.deathAttestations);
  add(owner?.marriageAttestations);
  for (const field of ["residences", "professions", "lifeEvents"]) {
    const entries = owner?.[field];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      add(entry?.attestations);
      add([entry]);
    }
  }
  return ids;
}

function legacyAttestationRows(owner, ownerKind, ownerId, field, factType, entryId = "", attestationField = field) {
  const rows = [];
  const attestations = owner?.[attestationField];
  if (!Array.isArray(attestations)) return rows;
  for (const [index, attestation] of attestations.entries()) {
    if (!attestation || typeof attestation !== "object" || Array.isArray(attestation)) continue;
    rows.push({
      key: `${ownerKind}:${ownerId}:${field}:${entryId}:${attestation.id || index}`,
      ownerKind,
      ownerId,
      field,
      entryId,
      factType,
      attestation
    });
  }
  return rows;
}

/**
 * Legacy attestations are still rendered under their Personne/Foyer fact even
 * when they have only documentIds and no genealogyProof record. Return those
 * original rows as read references; never infer values or create new records.
 */
export function genealogyLegacyAttestationsForPerson(person, families = []) {
  if (!person || typeof person.id !== "string" || !person.id) return [];
  const rows = [
    ...legacyAttestationRows(person, "person", person.id, "birthAttestations", "birth"),
    ...legacyAttestationRows(person, "person", person.id, "deathAttestations", "death")
  ];
  for (const family of Array.isArray(families) ? families : []) {
    if ((family?.partnerIds || []).includes(person.id)) {
      rows.push(...legacyAttestationRows(family, "family", family.id, "marriageAttestations", "marriage"));
    }
  }
  for (const [field, factType] of [["residences", "residence"], ["professions", "profession"], ["lifeEvents", "event"]]) {
    const entries = Array.isArray(person[field]) ? person[field] : [];
    for (const entry of entries) {
      rows.push(...legacyAttestationRows(entry, "person", person.id, field, factType, entry?.id || "", "attestations"));
    }
  }
  return rows;
}

/** Toutes les attestations historiques une seule fois, sans répéter un foyer
 * pour chacun de ses partenaires. */
export function genealogyLegacyAttestations(people = [], families = []) {
  const rows = [];
  for (const person of Array.isArray(people) ? people : []) {
    if (!person?.id) continue;
    rows.push(...genealogyLegacyAttestationsForPerson(person, []));
  }
  for (const family of Array.isArray(families) ? families : []) {
    if (!family?.id) continue;
    rows.push(...legacyAttestationRows(family, "family", family.id, "marriageAttestations", "marriage"));
  }
  return rows;
}

/** Projection ciblée sur les références documentIds réellement persistées. */
export function genealogyLegacyAttestationsForDocument(documentId, people = [], families = []) {
  if (typeof documentId !== "string" || !documentId) return [];
  return genealogyLegacyAttestations(people, families)
    .filter(row => Array.isArray(row.attestation?.documentIds)
      && row.attestation.documentIds.includes(documentId));
}

/**
 * Renvoie les justificatifs associés à une personne depuis leurs liens
 * explicites actuels, leurs attestations imbriquées historiques ou une union
 * dont elle est partenaire. Les mentions documentaires ne sont pas consultées.
 */
export function genealogyProofsForPerson(proofs = [], person, families = [], factIds = []) {
  if (!Array.isArray(proofs)) throw new TypeError("proofs doit être un tableau");
  if (!person || typeof person.id !== "string" || !person.id) return [];
  const legacyIds = linkedProofIds(person);
  const personFamilies = (Array.isArray(families) ? families : [])
    .filter(family => (family?.partnerIds || []).includes(person.id));
  const partnerFamilyIds = new Set(personFamilies.map(family => family.id));
  const familyLegacyIds = new Set(personFamilies.flatMap(family => [...linkedProofIds(family)]));
  const wantedFactIds = new Set((Array.isArray(factIds) ? factIds : [factIds])
    .filter(id => typeof id === "string" && id));
  const seen = new Set();
  return proofs.filter(record => {
    const id = typeof record?.id === "string" ? record.id : proofData(record)?.id;
    if (!id || seen.has(id)) return false;
    const data = proofData(record);
    if (!data) return false;
    const linked = (Array.isArray(data.personIds) && data.personIds.includes(person.id))
      || legacyIds.has(id) || familyLegacyIds.has(id)
      || wantedFactIds.has(data.factId)
      || (data.familyId && partnerFamilyIds.has(data.familyId)
        && (data.factType === "marriage" || data.factType === "union"
          || String(data.factType || "").startsWith("family.union.")));
    if (!linked) return false;
    seen.add(id);
    return true;
  });
}

/** Identité précise du fait : plusieurs faits de même catégorie restent distincts. */
export function genealogyProofsForFact(proofs = [], factIds = []) {
  if (!Array.isArray(proofs)) throw new TypeError("proofs doit être un tableau");
  const wanted = new Set((Array.isArray(factIds) ? factIds : [factIds]).filter(id => typeof id === "string" && id));
  const seen = new Set();
  return proofs.filter(record => {
    const id = typeof record?.id === "string" ? record.id : proofData(record)?.id;
    const data = proofData(record);
    if (!id || seen.has(id) || !data || !wanted.has(data.factId)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Personnes reliées à un document par une association explicite, un
 * justificatif ou une attestation imbriquée historique. Les mentions R04 ne
 * sont volontairement pas consultées : elles restent une relation distincte.
 * `factSubjects` apporte les identités précises résolues par le registre des
 * faits, sans déduire une relation d'une valeur affichée.
 */
export function genealogyPersonIdsForDocument(document, people = [], families = [], proofs = [], factSubjects = []) {
  const documentId = document?.id;
  if (typeof documentId !== "string" || !documentId) return [];
  const ids = new Set((Array.isArray(document.personIds) ? document.personIds : [])
    .filter(id => typeof id === "string" && id));
  const familyById = new Map((Array.isArray(families) ? families : [])
    .filter(family => typeof family?.id === "string").map(family => [family.id, family]));
  const ownersByFact = new Map();
  for (const subject of Array.isArray(factSubjects) ? factSubjects : []) {
    if (typeof subject?.factId !== "string" || !subject.factId) continue;
    const subjects = ownersByFact.get(subject.factId) || [];
    subjects.push(...(Array.isArray(subject.personIds) ? subject.personIds : []));
    ownersByFact.set(subject.factId, subjects);
  }
  for (const record of Array.isArray(proofs) ? proofs : []) {
    const data = proofData(record);
    if (!data || data.documentId !== documentId || data.technicalStatus === "historical") continue;
    for (const id of Array.isArray(data.personIds) ? data.personIds : []) {
      if (typeof id === "string" && id) ids.add(id);
    }
    const familyId = data.familyId || data.relationshipId;
    const family = familyById.get(familyId);
    for (const id of Array.isArray(family?.partnerIds) ? family.partnerIds : []) {
      if (typeof id === "string" && id) ids.add(id);
    }
    for (const id of ownersByFact.get(data.factId) || []) {
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  for (const person of Array.isArray(people) ? people : []) {
    if (!person?.id) continue;
    if (legacyAttestationRows(person, "person", person.id, "birthAttestations", "birth")
      .concat(legacyAttestationRows(person, "person", person.id, "deathAttestations", "death"))
      .some(row => (row.attestation.documentIds || []).includes(documentId))) ids.add(person.id);
    for (const field of ["residences", "professions", "lifeEvents"]) {
      for (const entry of Array.isArray(person[field]) ? person[field] : []) {
        if (legacyAttestationRows(entry, "person", person.id, field, field, entry.id || "", "attestations")
          .some(row => (row.attestation.documentIds || []).includes(documentId))) ids.add(person.id);
      }
    }
  }
  for (const family of Array.isArray(families) ? families : []) {
    const rows = legacyAttestationRows(family, "family", family.id, "marriageAttestations", "marriage");
    if (rows.some(row => (row.attestation.documentIds || []).includes(documentId))) {
      for (const id of Array.isArray(family.partnerIds) ? family.partnerIds : []) {
        if (typeof id === "string" && id) ids.add(id);
      }
    }
  }
  return [...ids];
}
