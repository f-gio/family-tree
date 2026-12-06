import assert from "node:assert/strict";
import test from "node:test";
import { genealogyProofsForFact, genealogyProofsForPerson } from "../js/genealogy-proof-associations.js";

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

test("la résolution d’un fait précis conserve les faits répétés distincts et déduplique les IDs", () => {
  const proofs = [
    { id: "a", data: { factId: "residence-1" } },
    { id: "b", data: { factId: "residence-2" } },
    { id: "a", data: { factId: "residence-1" } }
  ];
  assert.deepEqual(genealogyProofsForFact(proofs, ["residence-1", "residence-1"]).map(record => record.id), ["a"]);
});
