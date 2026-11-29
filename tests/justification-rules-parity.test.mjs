import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ASSERTION_KIND_TARGET_RULES_PUBLIC,
  KNOWN_TARGET_TYPES,
  enumerateJustificationTargets
} from "../js/justification-targets.js";

/* GF02 : la table de compatibilité vit en deux endroits — le registre des
   cibles (interface et store) et les Rules Firestore (persistance
   autoritative). Ce test garantit que les deux restent STRICTEMENT équivalentes :
   toute évolution de l'une sans l'autre échoue ici. */

const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");

function extractFunctionBody(name) {
  const start = rules.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `fonction ${name} absente de firestore.rules`);
  const open = rules.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < rules.length; index++) {
    if (rules[index] === "{") depth += 1;
    else if (rules[index] === "}") {
      depth -= 1;
      if (depth === 0) return rules.slice(open + 1, index);
    }
  }
  throw new Error(`corps de ${name} incomplet`);
}

function parseRulesCompatibilityTable() {
  const body = extractFunctionBody("compatibleAssertionFactTypes");
  const table = {};
  for (const match of body.matchAll(/kind == '([^']+)' \? \[([^\]]*)\]/g)) {
    table[match[1]] = match[2]
      .split(",")
      .map(value => value.trim().replace(/^'|'$/g, ""))
      .filter(Boolean);
  }
  assert.match(body, /: \[\]\s*;?\s*$/, "repli explicite : toute autre nature n’ouvre aucune cible");
  return table;
}

function parseRulesEncodedFactKind() {
  const body = extractFunctionBody("encodedProofFactKind");
  const table = {};
  for (const match of body.matchAll(/factType == '([^']+)' \? '([^']+)'/g)) {
    table[match[1]] = match[2];
  }
  return table;
}

function expandJsRules(rules_) {
  const expanded = [];
  for (const rule of rules_) {
    if (rule === "*") expanded.push(...KNOWN_TARGET_TYPES);
    else if (rule.endsWith(".")) expanded.push(...KNOWN_TARGET_TYPES.filter(type => type.startsWith(rule)));
    else expanded.push(rule);
  }
  return [...new Set(expanded)];
}

test("GF02 : les Rules Firestore et le registre des cibles classent exactement les mêmes faits", () => {
  const rulesTable = parseRulesCompatibilityTable();
  const kinds = Object.keys(ASSERTION_KIND_TARGET_RULES_PUBLIC);
  assert.deepEqual(Object.keys(rulesTable).sort(),
    kinds.filter(kind => ASSERTION_KIND_TARGET_RULES_PUBLIC[kind].length).sort(),
    "chaque nature ouvrant des cibles a sa ligne dans les Rules");
  for (const kind of kinds) {
    const expected = expandJsRules(ASSERTION_KIND_TARGET_RULES_PUBLIC[kind]);
    const actual = rulesTable[kind] || [];
    assert.deepEqual([...actual].sort(), [...expected].sort(),
      `table incohérente pour la nature « ${kind} »`);
    for (const type of actual) assert.ok(KNOWN_TARGET_TYPES.includes(type), `cible inconnue ${type}`);
  }
});

test("GF02 : le kind encodé dans l’identifiant dérivé concorde avec le registre", () => {
  const mapping = parseRulesEncodedFactKind();
  const person = {
    id: "parity-person",
    firstName: "Parité", lastName: "Fictif",
    birthDateInfo: { type: "year", year: 1900 },
    place: "Rome",
    deathDateInfo: { type: "year", year: 1970 },
    deathPlace: "Milan",
    gender: "F",
    professions: [{ id: "parity-prof", label: "maçon", dateInfo: { type: "year", year: 1931 } }],
    residences: [{ id: "parity-res", place: "Turin" }],
    lifeEvents: [{ id: "parity-event", label: "Migration", dateInfo: { type: "year", year: 1920 } }],
    nameVariants: [{ id: "parity-variant", kind: "given", value: "Paola" }]
  };
  const family = {
    id: "parity-family", partnerIds: ["parity-person"], childIds: ["parity-child"],
    relationType: "married",
    parentChildLinks: [{ parentId: "parity-person", childId: "parity-child", type: "biological" }]
  };
  const child = { id: "parity-child", firstName: "Enfant", lastName: "Fictif" };
  const { targets } = enumerateJustificationTargets({ people: [person, child], families: [family] });
  assert.ok(targets.length > 30, `cibles énumérées (${targets.length})`);
  for (const target of targets) {
    if (!target.id.startsWith("fact~")) continue;
    const parts = target.id.split("~");
    assert.equal(parts.length, 4, `identifiant dérivé inattendu : ${target.id}`);
    const expected = mapping[target.targetType] ?? target.targetType;
    assert.equal(parts[3], expected,
      `kind encodé incohérent pour ${target.targetType} (règles : ${JSON.stringify(mapping)})`);
  }
});
