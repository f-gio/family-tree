const COMMANDS = new Set([
  "person.edit-session",
  "person.file-begin", "person.file-chunk", "person.file-seal", "person.file-abandon",
  "assertion.create", "assertion.revise", "assertion.retract",
  "fact.create", "fact.revise", "fact.retract", "fact.convert-profession", "profession.legacy-edit",
  "conclusion.create", "conclusion.revise", "official.delete"
]);

export function createGenealogyBusinessCommand(callable, makeId) {
  if (typeof callable !== "function" || typeof makeId !== "function") {
    throw new TypeError("Une callable métier et un générateur d’identifiants sont requis");
  }
  return async (name, payload) => {
    if (!COMMANDS.has(name)) throw new TypeError("Commande métier non autorisée côté client");
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("Paramètres de commande invalides");
    const result = await callable({
      name,
      requestId: makeId(),
      payload
    });
    return result?.data ?? result;
  };
}
