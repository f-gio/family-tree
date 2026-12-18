export const PREFLIGHT_MESSAGES = Object.freeze({
  "temporary-unavailable": "Le service de restauration est temporairement indisponible. Vérifiez l’état avant de réessayer.",
  "transfer-incomplete": "Le transfert n’est pas terminé ou n’est plus disponible. Un nouvel envoi peut être nécessaire.",
  "transfer-unavailable": "Le transfert n’est plus disponible. Un nouvel envoi est nécessaire.",
  "archive-incompatible": "Cette archive ne respecte pas un format ou une limite acceptés.",
  "integrity-invalid": "Les contrôles d’intégrité de l’archive n’ont pas abouti.",
  "limit-exceeded": "L’archive dépasse une limite autorisée.",
  "access-denied": "L’accès à cette opération n’est plus autorisé.",
  unexpected: "Une erreur technique a interrompu l’analyse. Vérifiez l’état avant toute nouvelle tentative."
});

export function classifyPreflightError(error, stage = "") {
  const code = String(error?.code || "").replace(/^functions\//, "").toLowerCase();
  const message = String(error?.message || "").toLowerCase();
  if (code === "restore-plan-document-assets-conflict") return "archive-incompatible";
  if (["unavailable", "resource-exhausted", "deadline-exceeded", "aborted"].includes(code)
    || ["econnreset", "etimedout", "eai_again"].includes(code)) return "temporary-unavailable";
  if (["permission-denied", "unauthenticated"].includes(code)) return "access-denied";
  if (code === "not-found" || ["object-not-found", "enoent", "404"].includes(code)
    || /archive temporaire absente|transfert.*(?:interrompu|expiré|indisponible)/i.test(message)) {
    return "transfer-incomplete";
  }
  if (/limite|trop volumine|hors capacité|supérieur.*(?:mio|limite)|taille zip invalide/i.test(message)) {
    return "limit-exceeded";
  }
  if (/intégrité|empreinte|sha-?256|diffère du fichier sélectionné|crc|tronquée|répertoire central|zip invalide|corrompue/i.test(message)) {
    return "integrity-invalid";
  }
  if (/format|manifeste|collection|zip64|incompatib|archive incomplète|chemin zip|entrée zip/i.test(message)
    || ["zip-directory", "archive-validation"].includes(stage)) return "archive-incompatible";
  if (stage === "storage-object") return "transfer-incomplete";
  return "unexpected";
}

export function preflightCodeForFailure(category, existingCode = null) {
  if (existingCode) return existingCode;
  if (category === "temporary-unavailable") return "unavailable";
  if (category === "limit-exceeded") return "resource-exhausted";
  if (category === "access-denied") return "permission-denied";
  if (category === "unexpected") return "internal";
  return "failed-precondition";
}
