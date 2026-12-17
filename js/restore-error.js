const SAFE_REFERENCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function restoreErrorCategory(error) {
  const details = error?.details && typeof error.details === "object" ? error.details : {};
  const code = String(error?.code || "").replace(/^functions\//, "");
  if (details.category) return details.category;
  if (["unavailable", "resource-exhausted", "deadline-exceeded"].includes(code)) return "temporary-unavailable";
  if (code === "permission-denied" || code === "unauthenticated") return "access-denied";
  if (code === "not-found") return "transfer-unavailable";
  if (code === "failed-precondition") return "archive-rejected";
  return "unexpected";
}

export function restoreErrorMessage(error, fallback = "L’analyse n’a pas pu aboutir.") {
  const messages = {
    "temporary-unavailable": "Le service de restauration est temporairement indisponible. Vérifiez l’état avant de réessayer.",
    "transfer-incomplete": "Le transfert n’est pas terminé ou n’est plus disponible. Un nouvel envoi peut être nécessaire.",
    "transfer-unavailable": "Le transfert n’est plus disponible. Un nouvel envoi est nécessaire.",
    "archive-incompatible": "Cette archive ne peut pas être analysée dans le format ou les limites autorisés.",
    "integrity-invalid": "Les contrôles d’intégrité de l’archive n’ont pas abouti.",
    "limit-exceeded": "L’archive dépasse une limite autorisée.",
    "access-denied": "L’accès à cette opération n’est plus autorisé.",
    "unexpected": "Une erreur technique a interrompu l’analyse. Vérifiez l’état avant toute nouvelle tentative.",
    "archive-rejected": "Le serveur a refusé cette archive ou cette opération. Vérifiez le transfert avant de réessayer."
  };
  const category = restoreErrorCategory(error);
  const message = messages[category] || fallback;
  const candidateReference = error?.details?.referenceId || error?.restoreReferenceId;
  const referenceId = SAFE_REFERENCE_PATTERN.test(candidateReference || "") ? candidateReference : "";
  return referenceId ? `${message} Référence : ${referenceId}.` : message;
}

export function restorePreflightRecoveryPresentation(state) {
  if (state === "uploaded") {
    return {
      message: "Le serveur confirme que l’archive est reçue. Vous pouvez relancer l’analyse sans la retransférer.",
      footnote: "Archive temporaire confirmée · analyse réessayable",
      primary: "Reprendre l’analyse"
    };
  }
  if (state === "unavailable") {
    return {
      message: "Le serveur ne confirme pas de transfert réutilisable. Le prochain essai renverra le fichier.",
      footnote: "Nouvel envoi nécessaire",
      primary: "Transférer à nouveau"
    };
  }
  if (state === "prepared") {
    return {
      message: "L’opération préparée est en cours de vérification.",
      footnote: "État préparé à vérifier",
      primary: "Vérifier à nouveau"
    };
  }
  return {
    message: "L’état du transfert n’a pas pu être vérifié. Aucune reprise n’est annoncée; réessayez pour vérifier son état.",
    footnote: "Aucune reprise confirmée",
    primary: "Vérifier à nouveau"
  };
}
