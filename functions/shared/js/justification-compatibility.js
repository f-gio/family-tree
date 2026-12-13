/* Compatibilité déclarative partagée entre interface et commande serveur. */
export const ASSERTION_KIND_TARGET_RULES = Object.freeze({
  "person-name": ["person.name.", "person.death.aliveAt", "person.death.deceasedAt"],
  occupation: ["person.profession."],
  place: ["person.residence.place", "person.residence.address", "person.birth.place", "person.death.place",
    "person.profession.place", "family.union.place", "person.lifeEvent.place"],
  date: ["person.birth.date", "person.death.date", "person.residence.date", "person.profession.date",
    "person.lifeEvent.date", "family.union.date", "family.union.endDate",
    "person.death.aliveAt", "person.death.deceasedAt"],
  relationship: ["family.union.partners", "family.parentChild.", "family.sibling", "family.union.spouse"],
  event: ["person.lifeEvent.", "person.death.aliveAt", "person.death.deceasedAt"],
  "administrative-reference": [],
  "free-text": []
});

export function assertionKindCompatibleWithFact(kind, targetType, { factTargets = null } = {}) {
  const rules = ASSERTION_KIND_TARGET_RULES[kind];
  if (!Array.isArray(rules)) return false;
  const type = typeof targetType === "string" ? targetType : "";
  if (!type) return false;
  const byNature = rules.some(rule => rule === "*" || (rule.endsWith(".") ? type.startsWith(rule) : type === rule));
  if (!byNature) return false;
  if (factTargets === null || factTargets === undefined) return true;
  if (!Array.isArray(factTargets)) return false;
  return factTargets.includes(type);
}
