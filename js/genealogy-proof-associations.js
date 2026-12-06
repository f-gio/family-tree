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
