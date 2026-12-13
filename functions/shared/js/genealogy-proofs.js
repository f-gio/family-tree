/* Validation et échelle de preuve partagées avec la Function. */

const PROOF_RELATIONS = Object.freeze(["supports", "contradicts", "mentions", "ambiguous"]);
const PROOF_STATUSES = Object.freeze(["active", "suspended", "historical"]);
const PROOF_SCOPES = Object.freeze(["whole-fact", "attribute", "punctual-mention", "attested-period", "partial", "indeterminate"]);
const PROOF_LINK_STATES = Object.freeze(["attached", "detached"]);
function validReferenceDateInfo(value) {
  if (value === null || value === undefined) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const type = value.type;
  return ["exact", "year", "about", "before", "after", "between", "unknown"].includes(type);
}
function removedReferenceDateInfo(value) {
  if (value === null || value === undefined) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  return GENEALOGY_DATE_TYPES.includes(value.type);
}
function validateZone(zone) {
  if (zone == null) return [];
  const errors = [];
  if (!zone || typeof zone !== "object" || Array.isArray(zone)) return ["zone doit être un objet ou null"];
  if (zone.shape !== "rect") errors.push("zone.shape doit être rect");
  if (zone.photographId == null || typeof zone.photographId !== "string" || !zone.photographId.trim()) errors.push("zone.photographId doit identifier une photographie");
  if (["x", "y", "width", "height"].some(key => typeof zone[key] !== "number" || !Number.isFinite(zone[key]))) errors.push("zone doit contenir des nombres finis");
  if (errors.length) return errors;
  if (zone.x < 0 || zone.y < 0 || zone.x + zone.width > 1 || zone.y + zone.height > 1) errors.push("zone doit être dans les limites de la photographie");
  if (zone.width <= 0 || zone.height <= 0) errors.push("Largeur et hauteur de zone doivent être positives");
  return errors;
}

export function validateGenealogyProof(proof) {
  const errors = [];
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return { valid: false, errors: ["La preuve doit être un objet"] };
  for (const [value, label] of [[proof.id, "id"], [proof.factId, "factId"], [proof.factType, "factType"]]) {
    if (typeof value !== "string" || !value.trim()) errors.push(`${label} doit être une chaîne non vide`);
  }
  if (proof.documentId !== null && (typeof proof.documentId !== "string" || !proof.documentId.trim())) errors.push("documentId doit être une chaîne non vide ou null");
  if (proof.documentId == null && (proof.pageId != null || proof.passageId != null || proof.transcriptionRevisionId != null || proof.photographId != null)) {
    errors.push("pageId, passageId, photographId et transcriptionRevisionId exigent un document d'origine");
  }
  if (!Array.isArray(proof.personIds) || proof.personIds.some(id => typeof id !== "string" || !id.trim())) errors.push("personIds doit être un tableau d'identifiants de personnes");
  if (Array.isArray(proof.personIds) && new Set(proof.personIds).size !== proof.personIds.length) errors.push("personIds contient des doublons");
  if (proof.pageId !== null && (typeof proof.pageId !== "string" || !proof.pageId.trim())) errors.push("pageId doit être une chaîne non vide ou null");
  if (proof.passageId != null && (typeof proof.passageId !== "string" || !proof.passageId.trim())) errors.push("passageId doit être une chaîne non vide ou null");
  if (proof.passageId != null && proof.pageId == null) errors.push("Un passage cité doit référencer sa page");
  if (proof.passageId != null && (typeof proof.transcriptionRevisionId !== "string" || !proof.transcriptionRevisionId.trim())) errors.push("Un passage cité doit référencer sa révision de transcription");
  if (proof.relationshipId != null && (typeof proof.relationshipId !== "string" || !proof.relationshipId.trim())) errors.push("relationshipId doit être une chaîne non vide ou null");
  if (proof.familyId != null && (typeof proof.familyId !== "string" || !proof.familyId.trim())) errors.push("familyId doit être une chaîne non vide ou null");
  if (proof.photographId != null && (typeof proof.photographId !== "string" || !proof.photographId.trim())) errors.push("photographId doit être une chaîne non vide ou null");
  if (!Object.prototype.hasOwnProperty.call(proof, "sourceValue")) errors.push("sourceValue doit être présent ; null représente une valeur inconnue");
  if (!validReferenceDateInfo(proof.referenceDateInfo ?? null)) errors.push("referenceDateInfo doit être une date structurée reconnue ou null");
  if (!PROOF_RELATIONS.includes(proof.relation)) errors.push("relation non reconnue");
  if (proof.assertionId != null && (typeof proof.assertionId !== "string" || !proof.assertionId.trim())) errors.push("assertionId invalide");
  if (proof.assertionId != null && proof.assertionRevisionId == null) errors.push("Une affirmation référencée impose sa révision exacte");
  if (proof.assertionRevisionId != null && (typeof proof.assertionRevisionId !== "string" || !proof.assertionRevisionId.trim())) errors.push("assertionRevisionId invalide");
  if (proof.assertionRevisionId != null && proof.assertionId == null) errors.push("assertionRevisionId exige assertionId");
  if (proof.factRevisionId != null && (typeof proof.factRevisionId !== "string" || !proof.factRevisionId.trim())) errors.push("factRevisionId invalide");
  if (proof.factRevisionId != null && !(typeof proof.factId === "string" && proof.factId.trim())) errors.push("factRevisionId exige factId");
  if (proof.factOwnerPersonId != null && (typeof proof.factOwnerPersonId !== "string" || !proof.factOwnerPersonId.trim() || proof.factOwnerPersonId.includes("/"))) {
    errors.push("factOwnerPersonId doit être un identifiant ou null");
  }
  if (proof.scope != null && !PROOF_SCOPES.includes(proof.scope)) errors.push("scope non reconnu");
  if (proof.linkState != null && !PROOF_LINK_STATES.includes(proof.linkState)) errors.push("linkState non reconnu");
  if (proof.linkState === "detached" && (!proof.detachment || typeof proof.detachment.reason !== "string" || !proof.detachment.reason.trim())) {
    errors.push("Un justificatif détaché conserve le motif de retrait");
  }
  if (proof.linkState !== "detached" && proof.detachment != null) errors.push("Un lien rattaché ne porte pas de motif de retrait");
  if (!PROOF_STATUSES.includes(proof.technicalStatus)) errors.push("technicalStatus non reconnu");
  if (typeof proof.interpretation !== "string") errors.push("interpretation doit être une chaîne");
  if (!proof.citation || typeof proof.citation !== "object") errors.push("citation doit être présente");
  else {
    if (proof.citation.textIt !== null && typeof proof.citation.textIt !== "string") errors.push("citation.textIt doit être une chaîne ou null");
    if (proof.citation.translationFr !== null && typeof proof.citation.translationFr !== "string") errors.push("citation.translationFr doit être une chaîne ou null");
  }
  errors.push(...validateZone(proof.zone));
  if (proof.zone != null && (proof.photographId == null || proof.zone.photographId !== proof.photographId)) {
    errors.push("La zone et la preuve doivent référencer la même photographie");
  }
  if (proof.technicalStatus === "suspended" && (!proof.suspension || typeof proof.suspension.reason !== "string" || !proof.suspension.reason.trim())) {
    errors.push("Une preuve suspendue doit conserver un motif");
  }
  if (!Array.isArray(proof.statusHistory)) errors.push("statusHistory doit être un tableau");
  return { valid: errors.length === 0, errors };
}
