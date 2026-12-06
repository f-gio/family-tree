const MAX_ID_LENGTH = 128;
const MAX_ROLE_LENGTH = 80;
const MAX_CONTEXT_LENGTH = 500;

function requiredId(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID_LENGTH || value.includes("/") || value.includes("~")) {
    throw new TypeError(`${label} doit être un identifiant valide sans « / » ni « ~ »`);
  }
  return value;
}

function optionalText(value, label, maximum) {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > maximum) {
    throw new TypeError(`${label} doit être un texte de ${maximum} caractères maximum`);
  }
  if (value.includes("/") || value.includes("~")) throw new TypeError(`${label} ne peut contenir « / » ni « ~ »`);
  return value.trim();
}

function canonicalKeyMaterial(mention) {
  return [mention.documentId, mention.personId, mention.role, mention.context].join("~");
}

export function normalizeDocumentPersonMention(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("La mention documentaire doit être un objet");
  }
  const mention = {
    documentId: requiredId(value.documentId, "documentId"),
    personId: requiredId(value.personId, "personId"),
    role: optionalText(value.role, "role", MAX_ROLE_LENGTH),
    context: optionalText(value.context, "context", MAX_CONTEXT_LENGTH)
  };
  if (new TextEncoder().encode(`key_${canonicalKeyMaterial(mention)}`).byteLength > 1500) {
    throw new TypeError("La combinaison des champs de la mention dépasse la limite Firestore de clé d’unicité");
  }
  return Object.freeze(mention);
}

export function documentPersonMentionSemanticKey(value) {
  const mention = normalizeDocumentPersonMention(value);
  return canonicalKeyMaterial(mention);
}

export function documentPersonMentionKeyId(value) {
  return `key_${documentPersonMentionSemanticKey(value)}`;
}

export function createDocumentPersonMentionEvent({
  id, eventType, mentionId, actorUid, previousVersionId = null, newVersionId = null,
  before = null, after = null
} = {}) {
  if (typeof id !== "string" || !id.trim()) throw new TypeError("event.id doit être une chaîne non vide");
  if (!["documentPersonMention.created", "documentPersonMention.revised", "documentPersonMention.retracted"].includes(eventType)) {
    throw new TypeError("Type d’événement de mention non reconnu");
  }
  requiredId(mentionId, "mentionId");
  if (typeof actorUid !== "string" || !actorUid.trim()) throw new TypeError("event.actorUid doit être une chaîne non vide");
  if (before !== null && (!before || typeof before !== "object" || Array.isArray(before))) {
    throw new TypeError("event.before doit être une mention ou null");
  }
  if (after !== null && (!after || typeof after !== "object" || Array.isArray(after))) {
    throw new TypeError("event.after doit être une mention ou null");
  }
  if (eventType === "documentPersonMention.created" && (before !== null || after?.version !== 1)) {
    throw new TypeError("La création doit historiser uniquement la première version");
  }
  if (eventType === "documentPersonMention.revised"
    && (!before || !after || after.version !== before.version + 1)) {
    throw new TypeError("La modification doit conserver les deux versions consécutives");
  }
  if (eventType === "documentPersonMention.retracted"
    && (!before || !after || after.status !== "retracted" || after.version !== before.version + 1)) {
    throw new TypeError("Le retrait doit historiser la nouvelle version rétractée");
  }
  return Object.freeze({
    id,
    eventType,
    objectType: "documentPersonMention",
    objectId: mentionId,
    actorUid,
    previousVersionId,
    newVersionId,
    reason: eventType === "documentPersonMention.created" ? "Mention documentaire ajoutée"
      : eventType === "documentPersonMention.revised" ? "Mention documentaire modifiée"
        : "Mention documentaire retirée",
    mentionBefore: before,
    mentionAfter: after
  });
}
