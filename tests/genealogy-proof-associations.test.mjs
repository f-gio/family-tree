import assert from "node:assert/strict";
import test from "node:test";
import {
  genealogyLegacyAttestationsForPerson,
  genealogyPersonIdsForDocument,
  genealogyProofsForFact,
  genealogyProofsForPerson
} from "../js/genealogy-proof-associations.js";

test("résout les justificatifs directs, historiques et les unions sans assimiler les mentions", () => {
  const person = {
    id: "p-a",
    residences: [{ id: "res-a", attestations: [{ id: "att-res", proofIds: ["proof-res", "proof-res"] }] }],
    lifeEvents: [{ id: "event-military", kind: "military", proofIds: ["proof-military"] }]
  };
  const families = [{
    id: "family-a", partnerIds: ["p-a", "p-b"],
    marriageAttestations: [{ id: "att-marriage", proofIds: ["proof-union-legacy"] }]
  }];
  const proofs = [
    { id: "proof-direct", data: { personIds: ["p-a"], documentId: "doc-direct" } },
    { id: "proof-res", data: { factId: "res-a", documentId: "doc-res" } },
    { id: "proof-military", data: { factId: "event-military", documentId: "doc-military" } },
    { id: "proof-union", data: { factId: "union-a", factType: "family.union.date", familyId: "family-a" } },
    { id: "proof-union-legacy", data: { documentId: "doc-union" } },
    { id: "proof-mention-only", data: { documentId: "doc-mentioned", mentionedPersonIds: ["p-a"] } }
  ];

  assert.deepEqual(
    genealogyProofsForPerson(proofs, person, families).map(record => record.id),
    ["proof-direct", "proof-res", "proof-military", "proof-union", "proof-union-legacy"]
  );
  assert.deepEqual(
    genealogyProofsForPerson(proofs, { id: "p-b" }, families).map(record => record.id),
    ["proof-union", "proof-union-legacy"]
  );
});

test("les personnes d’un document consolident les liens directs, preuves précises et attestations historiques sans absorber R04", () => {
  const people = [
    { id: "p-a", birthAttestations: [{ id: "birth", documentIds: ["doc"] }] },
    { id: "p-b" },
    { id: "p-c" }
  ];
  const families = [{
    id: "family", partnerIds: ["p-b", "p-c"],
    marriageAttestations: [{ id: "marriage", documentIds: ["doc"] }]
  }];
  const document = { id: "doc", personIds: ["p-a"] };
  const proofs = [
    { id: "proof-direct", data: { documentId: "doc", personIds: ["p-a"] } },
    { id: "proof-fact", data: { documentId: "doc", factId: "fact-b", personIds: [] } },
    { id: "proof-family", data: { documentId: "doc", familyId: "family", personIds: [] } },
    { id: "proof-archived", data: { documentId: "doc", personIds: ["p-archived"], technicalStatus: "historical" } },
    { id: "proof-other-document", data: { documentId: "elsewhere", personIds: ["p-c"] } },
    { id: "mention", data: { documentId: "doc", mentionedPersonIds: ["p-c"] } }
  ];
  assert.deepEqual(
    genealogyPersonIdsForDocument(document, people, families, proofs, [
      { factId: "fact-b", personIds: ["p-b"] }
    ]).sort(),
    ["p-a", "p-b", "p-c"]
  );
  assert.deepEqual(
    genealogyPersonIdsForDocument({ id: "doc", personIds: [] }, people, [], [], []).sort(),
    ["p-a"],
    "l’attestation historique rattache indépendamment la personne"
  );
  assert.deepEqual(
    genealogyPersonIdsForDocument({ id: "doc", personIds: [] }, [], [], [
      { id: "mention", data: { documentId: "doc", mentionedPersonIds: ["p-c"] } }
    ]),
    [],
    "une mention R04 ne devient pas une association documentaire"
  );
  assert.ok(!genealogyPersonIdsForDocument({ id: "doc", personIds: [] }, [], [], proofs)
    .includes("p-archived"), "une preuve archivée ne maintient pas une relation documentaire active");
});

test("R63 : une association projetée disparaît avec son dernier fondement sans réécrire les IDs manuels", () => {
  const document = { id: "doc", personIds: [] };
  const person = { id: "p-a" };
  const activeProof = { id: "proof-active", data: { documentId: "doc", personIds: ["p-a"], technicalStatus: "active" } };
  const historicalProof = { ...activeProof, data: { ...activeProof.data, technicalStatus: "historical" } };
  assert.deepEqual(genealogyPersonIdsForDocument(document, [person], [], [activeProof]), ["p-a"],
    "le dernier fondement actif projette la personne sans recopier son ID dans le document");
  assert.deepEqual(genealogyPersonIdsForDocument(document, [person], [], [historicalProof]), [],
    "la projection disparaît lorsque ce fondement devient historique");
  assert.deepEqual(document.personIds, [], "la projection n’écrit pas de personId manuel");
  const ambiguousManualLink = { id: "doc", personIds: ["p-a"] };
  assert.deepEqual(genealogyPersonIdsForDocument(ambiguousManualLink, [person], [], [historicalProof]), ["p-a"],
    "un personId préexistant d’origine indéterminable est conservé par précaution");
});

test("la résolution d’un fait précis conserve les faits répétés distincts et déduplique les IDs", () => {
  const proofs = [
    { id: "a", data: { factId: "residence-1" } },
    { id: "b", data: { factId: "residence-2" } },
    { id: "a", data: { factId: "residence-1" } }
  ];
  assert.deepEqual(genealogyProofsForFact(proofs, ["residence-1", "residence-1"]).map(record => record.id), ["a"]);
});

test("un justificatif de filiation lié au fait précis reste rattaché à la personne sans lien personIds", () => {
  const person = { id: "p-child" };
  const family = {
    id: "family-parent-child",
    partnerIds: ["p-parent", "p-other"],
    parentChildLinks: [{ id: "relation-parent-child", parentId: "p-parent", childId: "p-child" }]
  };
  const proof = {
    id: "proof-parent-child",
    data: { factId: "fact-parent-child", factType: "family.parentChild.parent", documentId: "doc-parent-child", personIds: [] }
  };
  assert.deepEqual(
    genealogyProofsForPerson([proof], person, [family], ["fact-parent-child"]),
    [proof],
    "le lien dépend de l’identité exacte du fait et non d’un personId recopié"
  );
  assert.deepEqual(
    genealogyProofsForPerson([proof], person, [family], ["another-fact"]),
    [],
    "un fait de filiation distinct n’est pas assimilé par catégorie"
  );
});

test("les rattachements précis sans personIds et les attestations historiques sans valeur restent lisibles", () => {
  const person = {
    id: "p-historical",
    birthAttestations: [
      { id: "birth-one", documentIds: ["same-document"], comment: "Acte conservé" },
      { id: "birth-two", documentIds: ["same-document"] }
    ],
    residences: [{
      id: "residence-a",
      attestations: [{ id: "residence-proof", documentIds: ["same-document"] }]
    }],
    lifeEvents: [{
      id: "event-a",
      kind: "military",
      attestations: [{ id: "event-proof", documentIds: ["event-document"] }]
    }]
  };
  const proofs = [
    { id: "proof-exact-fact", data: { factId: "birth-fact", documentId: "same-document" } },
    { id: "proof-other-fact", data: { factId: "birth-fact-2", documentId: "same-document" } }
  ];
  assert.deepEqual(
    genealogyProofsForPerson(proofs, person, [], ["birth-fact"]).map(record => record.id),
    ["proof-exact-fact"]
  );
  const historical = genealogyLegacyAttestationsForPerson(person);
  historical.push(...genealogyLegacyAttestationsForPerson(person, [{
    id: "family-historical",
    partnerIds: ["p-historical", "p-partner"],
    marriageAttestations: [{ id: "marriage-proof", documentIds: ["marriage-document"] }]
  }]).filter(row => row.field === "marriageAttestations"));
  assert.deepEqual(historical.map(row => row.key), [
    "person:p-historical:birthAttestations::birth-one",
    "person:p-historical:birthAttestations::birth-two",
    "person:p-historical:residences:residence-a:residence-proof",
    "person:p-historical:lifeEvents:event-a:event-proof",
    "family:family-historical:marriageAttestations::marriage-proof"
  ]);
  assert.equal(historical[0].attestation.date, undefined, "aucune date n’est fabriquée");
  assert.equal(historical.filter(row => row.attestation.documentIds.includes("same-document")).length, 3,
    "les justificatifs du même document conservent leur identité distincte");
});
