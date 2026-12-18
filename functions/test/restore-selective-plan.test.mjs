import assert from "node:assert/strict";
import { test } from "node:test";
import { inventoryKnownRestoreDependencies, prepareQualifiedSelectiveRestorePlan, prepareSelectiveRestorePlan, revalidateSelectivePlan } from "../src/restore-selective-plan.js";
import { buildLegacyParentChildIdentityId } from "../../js/genealogy-identities.js";

test("simulation sélective : crée, ignore, préserve et bloque les dépendances divergentes ou absentes", () => {
  const records = [
    { collection: "people", id: "absente", data: { name: "Anne" } },
    { collection: "people", id: "identique", data: { name: "Luc" } },
    { collection: "people", id: "divergente", data: { name: "Marie" } },
    { collection: "documents", id: "bloque", data: { personId: "divergente" } },
    { collection: "tasks", id: "cascade", data: { documentId: "bloque" } },
    { collection: "tasks", id: "orpheline", data: { personId: "manquante" } }
  ];
  const destination = new Map([
    ["people/absente", null], ["people/identique", { name: "Luc" }],
    ["people/divergente", { name: "Autre" }], ["documents/bloque", null],
    ["tasks/cascade", null], ["tasks/orpheline", null], ["people/manquante", { name: "Non vérifiable" }]
  ]);
  const dependencies = new Map(records.map(row => [`${row.collection}/${row.id}`, []]));
  dependencies.set("documents/bloque", ["people/divergente"]);
  dependencies.set("tasks/cascade", ["documents/bloque"]);
  dependencies.set("tasks/orpheline", ["people/manquante"]);
  const input = { archiveSha256: "a".repeat(64), destinationId: "emulateur-fictif", records, destination, dependencies };
  const plan = prepareSelectiveRestorePlan(input);
  assert.deepEqual(plan.operations.map(row => row.action), ["create", "skip-identical", "preserve-divergent", "blocked", "blocked", "blocked"]);
  assert.deepEqual(plan.operations[4].blockedBy, ["documents/bloque"]);
  assert.equal(destination.get("people/divergente").name, "Autre");
  assert.equal(plan.planSha256.length, 64);
  assert.equal(plan.planSha256, prepareSelectiveRestorePlan(input).planSha256);
  const changedRecords = structuredClone(records);
  changedRecords[0].data.name = "Contenu substitué";
  assert.notEqual(plan.planSha256, prepareSelectiveRestorePlan({ ...input, records: changedRecords }).planSha256,
    "le plan est lié aux valeurs à créer, pas seulement aux chemins");
  destination.set("people/absente", { name: "Nouveau" });
  assert.notEqual(plan.planSha256, prepareSelectiveRestorePlan(input).planSha256);
  assert.notEqual(plan.planSha256, prepareSelectiveRestorePlan({ ...input, destinationId: "autre" }).planSha256);
  assert.notEqual(plan.planSha256, prepareSelectiveRestorePlan({ ...input, archiveSha256: "b".repeat(64) }).planSha256);
  dependencies.delete("people/identique");
  assert.throws(() => prepareSelectiveRestorePlan(input), /dépendances non inventoriées/);
});

test("simulation sélective : refuse une dépendance non lue, au lieu de supposer son existence", () => {
  assert.throws(() => prepareSelectiveRestorePlan({
    archiveSha256: "c".repeat(64), destinationId: "locale",
    records: [{ collection: "documents", id: "d", data: {} }],
    destination: new Map([["documents/d", null]]),
    dependencies: new Map([["documents/d", ["people/inconnue"]]])
  }), /Dépendance non inventoriée/);
});

test("inventaire indicatif : mentions, clés et historiques, sans prétendre une couverture complète", () => {
  const rows = [
    { collection: "documentPersonMentions", id: "m", data: { documentId: "d", personId: "p", eventId: "e", duplicateKeyId: "k", status: "active" } },
    { collection: "documentPersonMentionKeys", id: "k", data: { mentionId: "m", documentId: "d", personId: "p" } },
    { collection: "genealogyFactRevisions", id: "r", data: { objectId: "f", previousRevisionId: "ancien", eventId: "e" } },
    { collection: "tasks", id: "t", data: { arbitraryReference: "inconnue" } },
    { collection: "documents", id: "d", data: {} },
    { collection: "people", id: "p", data: {} },
    { collection: "genealogyEvents", id: "e", data: { objectType: "fact", objectId: "f", newVersionId: "r" } },
    { collection: "genealogyFacts", id: "f", data: { subjectKind: "person", subjectId: "p" } }
  ];
  const result = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(result.dependencies.get("documentPersonMentions/m"), ["documentPersonMentionKeys/k", "documents/d", "genealogyEvents/e", "people/p"]);
  assert.deepEqual(result.dependencies.get("genealogyFactRevisions/r"), ["genealogyEvents/e", "genealogyFactRevisions/ancien", "genealogyFacts/f"]);
  assert.deepEqual(result.unqualified, [], "toutes les références calculées de ces enregistrements sont résolues");
  assert.throws(() => inventoryKnownRestoreDependencies([{ collection: "documentPersonMentions", id: "m", data: { documentId: "a/b" } }]), /Référence invalide/);
  const legacy = inventoryKnownRestoreDependencies([
    { collection: "factConclusions", id: "c", data: { factId: "identite-historique-sans-fait-autonome" } }
  ]);
  assert.equal(legacy.dependencies.get("factConclusions/c").includes("genealogyFacts/identite-historique-sans-fait-autonome"), false,
    "une identité historique ne fabrique pas un fait autonome");
  assert.deepEqual(legacy.unqualified, [],
    "une conclusion historique sans fait autonome reste compatible, comme le permet le validateur V6");
});

test("l'inventaire des dépendances ignore les octets binaires des chunks", () => {
  const rows = [{
    collection: "documentChunks", id: "chunk",
    data: { documentId: "document", data: Buffer.alloc(8 * 1024 * 1024, 1) }
  }];
  const result = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(result.dependencies.get("documentChunks/chunk"), ["documents/document"]);
});

test("dépendances d'une relation : foyer explicite ou identité historique, jamais ignorée", () => {
  const family = { collection: "families", id: "f", data: {
    partnerIds: ["p"], childIds: ["c"], parentChildLinks: [{ id: "lien", parentId: "p", childId: "c" }]
  } };
  const proof = id => ({ collection: "genealogyProofs", id: "preuve", data: { relationshipId: id } });
  for (const relationshipId of ["lien", buildLegacyParentChildIdentityId("f", "p", "c")]) {
    const inventory = inventoryKnownRestoreDependencies([family, proof(relationshipId)]);
    assert.ok(inventory.dependencies.get("genealogyProofs/preuve").includes("families/f"));
    assert.deepEqual(inventory.unqualified, [], "la relation est résolue, l'enregistrement est qualifié");
  }
  assert.throws(() => inventoryKnownRestoreDependencies([family, proof("relation-absente")]), /Relation du justificatif non inventoriée/);
});

test("les renditions pointant vers un autre document créent une dépendance explicite", () => {
  const photo = reference => ({ collection: "documents", id: "album", data: {
    pages: [{ photographs: [{ original: { resourceRef: reference } }] }]
  } });
  const target = { collection: "documents", id: "original", data: {} };
  for (const reference of ["legacy-document:original", "embedded:original", "firestore-chunks:original:v1"]) {
    const inventory = inventoryKnownRestoreDependencies([photo(reference), target]);
    assert.deepEqual(inventory.dependencies.get("documents/album"), ["documents/original"]);
    assert.deepEqual(inventory.unqualified, [], "la rendition est résolue");
  }
  const rows = [photo("legacy-document:original"), target];
  const inventory = inventoryKnownRestoreDependencies(rows);
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: "d".repeat(64), destinationId: "locale", records: rows,
    destination: new Map([["documents/album", null], ["documents/original", { title: "Divergent" }]]),
    dependencies: inventory.dependencies
  });
  assert.equal(plan.operations.find(item => item.path === "documents/album").action, "blocked");
  assert.deepEqual(plan.operations.find(item => item.path === "documents/album").blockedBy, ["documents/original"]);
  assert.throws(() => inventoryKnownRestoreDependencies([photo("legacy-document:absent"), target]), /Ressource documentaire non inventoriée/);
  assert.throws(() => inventoryKnownRestoreDependencies([photo("ref:inconnue"), target]), /Ressource documentaire non inventoriée/);
});

test("dépendances d'arbre et familles : formats principal, secondaire et historiques", () => {
  const rows = [
    { collection: "people", id: "principal", data: { treeId: "main" } },
    { collection: "people", id: "historique", data: {} },
    { collection: "people", id: "sans-arbre", data: { treeId: "", treeAssignmentState: "unassigned" } },
    { collection: "people", id: "secondaire", data: { treeId: "arbre" } },
    { collection: "families", id: "f", data: { parentIds: ["principal"], spouseIds: ["historique"], links: [{ fromId: "principal", toId: "secondaire" }] } }
  ];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.dependencies.get("people/principal"), []);
  assert.deepEqual(inventory.dependencies.get("people/historique"), []);
  assert.deepEqual(inventory.dependencies.get("people/sans-arbre"), []);
  assert.deepEqual(inventory.dependencies.get("people/secondaire"), ["trees/arbre"]);
  assert.deepEqual(inventory.dependencies.get("families/f"), ["people/historique", "people/principal", "people/secondaire"]);
  assert.throws(() => inventoryKnownRestoreDependencies([{ collection: "people", id: "p", data: { treeId: "arbre", treeAssignmentState: "unassigned" } }]), /Affectation d'arbre invalide/);
});

test("les marqueurs de professions converties dépendent des faits autonomes", () => {
  const rows = [
    { collection: "people", id: "p", data: { professionFactLinks: { fact: "profession-historique" } } },
    { collection: "genealogyFacts", id: "fact", data: { subjectKind: "person", subjectId: "p" } }
  ];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.dependencies.get("people/p"), ["genealogyFacts/fact"]);
  assert.deepEqual(inventory.dependencies.get("genealogyFacts/fact"), ["people/p"]);
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: "a".repeat(64), destinationId: "fictive", records: rows,
    destination: new Map([["people/p", null], ["genealogyFacts/fact", { subjectKind: "person", subjectId: "autre" }]]),
    dependencies: inventory.dependencies
  });
  assert.equal(plan.operations[0].action, "blocked");
  assert.deepEqual(plan.operations[0].blockedBy, ["genealogyFacts/fact"]);
  assert.equal(plan.operations[1].action, "preserve-divergent");
  assert.throws(() => inventoryKnownRestoreDependencies([
    { collection: "people", id: "p", data: { professionFactLinks: { fact: 42 } } }
  ]), /Marqueur de fait invalide/);
});

test("propositions et notifications : les cibles présentes sont reliées, les cibles absentes sont signalées", () => {
  const records = [
    { collection: "documents", id: "doc", data: {} },
    { collection: "genealogyProposals", id: "p", data: { targetType: "document", targetId: "doc", authorUid: "ancien-auteur" } },
    { collection: "genealogyProposals", id: "historique", data: { targetType: "proof", targetId: "cible-absente" } },
    { collection: "genealogyNotifications", id: "n", data: { objectType: "document", objectId: "doc", eventId: "event", recipientUid: "ancien-destinataire" } }
  ];
  const inventory = inventoryKnownRestoreDependencies(records);
  assert.deepEqual(inventory.dependencies.get("genealogyProposals/p"), ["documents/doc"]);
  assert.deepEqual(inventory.dependencies.get("genealogyNotifications/n"), ["documents/doc", "genealogyEvents/event"]);
  assert.deepEqual(inventory.unresolvedReferences, [{ path: "genealogyProposals/historique", type: "proof", id: "cible-absente" }]);
  assert.equal(inventory.dependencies.get("genealogyProposals/p").some(path => path.startsWith("users/")), false);
  assert.deepEqual(inventory.unqualified, ["genealogyProposals/historique"],
    "seuls les chemins à référence non résolue restent interdits à l'entrée qualifiée");
});

test("événements de proposition : dépendance conservée et objet inconnu signalé", () => {
  const records = [
    { collection: "genealogyProposals", id: "p", data: {} },
    { collection: "genealogyEvents", id: "e", data: { objectType: "proposal", objectId: "p" } },
    { collection: "genealogyEvents", id: "futur", data: { objectType: "objet-futur", objectId: "x" } }
  ];
  const inventory = inventoryKnownRestoreDependencies(records);
  assert.deepEqual(inventory.dependencies.get("genealogyEvents/e"), ["genealogyProposals/p"]);
  assert.deepEqual(inventory.unresolvedReferences, [{ path: "genealogyEvents/futur", type: "objet-futur", id: "x" }]);
  assert.throws(() => prepareQualifiedSelectiveRestorePlan({
    archiveSha256: "a".repeat(64), destinationId: "fictive",
    records, destination: new Map(records.map(row => [`${row.collection}/${row.id}`, null]))
  }), /référence\(s\) non résolue/);
});

test("révisions d'affirmation et conclusion : sujets, passages et justificatifs référencés", () => {
  const rows = [
    { collection: "genealogyAssertionRevisions", id: "ar", data: {
      objectId: "a", data: { subjects: [{ personId: "p" }, { personId: null }],
        references: [{ documentId: "d", transcriptionRevisionId: "tr", passageId: "passage" }] }
    } },
    { collection: "conclusionRevisions", id: "cr", data: {
      objectId: "c", data: { subject: { kind: "family", id: "f" }, examinedProofIds: ["p1"],
        decisiveProofIds: ["p1"], contradictoryProofIds: ["p2"], excludedProofs: [{ proofId: "p3", reason: "fictif" }] }
    } },
    { collection: "documents", id: "d", data: {} }
  ];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.dependencies.get("genealogyAssertionRevisions/ar"),
    ["documents/d", "genealogyAssertions/a", "people/p", "transcriptionRevisions/tr"]);
  assert.deepEqual(inventory.dependencies.get("conclusionRevisions/cr"),
    ["factConclusions/c", "families/f", "genealogyProofs/p1", "genealogyProofs/p2", "genealogyProofs/p3"]);
  assert.deepEqual(inventory.unqualified, [], "les références calculées sont résolues");
});

test("scan générique : transcriptions, attestations et instantanés d'événements", () => {
  const rows = [
    { collection: "documents", id: "doc", data: {} },
    { collection: "transcriptionHeads", id: "t", data: { documentId: "doc" } },
    { collection: "people", id: "p", data: { birthAttestations: [{ documentId: "doc" }, { documentId: "absent" }] } },
    { collection: "genealogyEvents", id: "e", data: { objectType: "documentPersonMention",
      mentionAfter: { mentionId: "m", documentId: "doc", eventId: "e" } } },
    { collection: "genealogyProposals", id: "prop", data: { targetType: "proof", targetId: "preuve-1" } }
  ];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.ok(inventory.dependencies.get("transcriptionHeads/t").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("people/p").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("genealogyEvents/e").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("genealogyEvents/e").includes("genealogyEvents/e") === false);
  assert.deepEqual(inventory.unresolvedReferences, [
    { path: "people/p", type: "document", id: "absent" },
    { path: "genealogyProposals/prop", type: "proof", id: "preuve-1" }
  ]);
  // Les propositions restent au traitement typé : targetId d'un justificatif
  // ne doit pas devenir une fausse référence documentaire.
  assert.equal(inventory.dependencies.get("genealogyProposals/prop").some(path => path.startsWith("documents/")), false);
  assert.throws(() => prepareQualifiedSelectiveRestorePlan({
    archiveSha256: "b".repeat(64), destinationId: "fictive",
    records: rows.filter(row => row.collection !== "genealogyProposals"),
    destination: new Map([["documents/doc", null], ["transcriptionHeads/t", null], ["people/p", null], ["genealogyEvents/e", null]])
  }), /référence\(s\) non résolue/);
});

test("les sources relient leurs personnes et les documents de leurs renditions", () => {
  const rows = [
    { collection: "documents", id: "album", data: {} },
    { collection: "sourceDocuments", id: "source", data: {
      personIds: ["p"],
      pages: [{ photographs: [{ original: { resourceRef: "embedded:album" }, preview: { resourceRef: "firestore-chunks:album:v1" } }] }]
    } }
  ];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.dependencies.get("sourceDocuments/source"), ["documents/album", "people/p"]);
  assert.throws(() => inventoryKnownRestoreDependencies([
    rows[0],
    { collection: "sourceDocuments", id: "invalide", data: {
      pages: [{ photographs: [{ original: { resourceRef: "ref:inconnue" } }] }] }
    }
  ]), /Ressource de source non inventoriée/);
});

test("entrée qualifiée : les références inconnues bloquent, les résolues arment un plan sans écriture", () => {
  const input = {
    archiveSha256: "a".repeat(64), destinationId: "fictive",
    destination: new Map([["people/p", null]])
  };
  const armed = prepareQualifiedSelectiveRestorePlan({
    ...input, records: [{ collection: "people", id: "p", data: { name: "Anne" } }]
  });
  assert.deepEqual(armed.operations.map(item => [item.path, item.action]), [["people/p", "create"]]);
  assert.equal(input.destination.get("people/p"), null, "la planification qualifiée reste sans écriture");
  assert.throws(() => prepareQualifiedSelectiveRestorePlan({
    ...input,
    records: [{ collection: "genealogyProposals", id: "p", data: { targetType: "proof", targetId: "absente" } }]
  }), /référence\(s\) non résolue/);
  assert.equal(input.destination.get("people/p"), null);
});

test("revalidation en lecture : refuse archive, destination, plan ou précondition modifiés", async () => {
  const input = {
    archiveSha256: "d".repeat(64), destinationId: "locale",
    records: [{ collection: "people", id: "p", data: { name: "Anne" } }],
    destination: new Map([["people/p", null]]), dependencies: new Map([["people/p", []]])
  };
  const plan = prepareSelectiveRestorePlan(input);
  const options = { archiveSha256: input.archiveSha256, destinationId: input.destinationId, readRows: async path => input.destination.get(path) };
  assert.equal(await revalidateSelectivePlan(plan, options), true);
  await assert.rejects(revalidateSelectivePlan(plan, { ...options, destinationId: "autre" }), /Archive ou destination/);
  await assert.rejects(revalidateSelectivePlan({ ...plan, operations: [] }, options), /Empreinte du plan invalide/);
  input.destination.set("people/p", { name: "concurrent" });
  await assert.rejects(revalidateSelectivePlan(plan, options), /Précondition modifiée/);
});

test("les cycles sont groupés atomiquement et un cycle trop grand bloque ses dépendants", () => {
  const records = Array.from({ length: 101 }, (_, index) => ({ collection: "people", id: `p${index}`, data: { index } }));
  records.push({ collection: "tasks", id: "dependante", data: {} });
  const destination = new Map(records.map(row => [`${row.collection}/${row.id}`, null]));
  const dependencies = new Map(records.map((row, index) => [
    `${row.collection}/${row.id}`,
    index < 101 ? [`people/p${(index + 1) % 101}`] : ["people/p0"]
  ]));
  const input = { archiveSha256: "e".repeat(64), destinationId: "fictive", records, destination, dependencies };
  const blocked = prepareSelectiveRestorePlan(input);
  assert.ok(blocked.operations.every(item => item.action === "blocked"));
  assert.deepEqual(blocked.operations.at(-1).blockedBy, ["people/p0"]);
  const smallRecords = records.slice(0, 3);
  const smallDestination = new Map(smallRecords.map(row => [`${row.collection}/${row.id}`, null]));
  const smallDependencies = new Map([["people/p0", ["people/p1"]], ["people/p1", ["people/p0"]], ["people/p2", ["people/p0"]]]);
  const small = prepareSelectiveRestorePlan({ ...input, records: smallRecords, destination: smallDestination, dependencies: smallDependencies });
  assert.deepEqual(small.atomicGroups, [["people/p0", "people/p1"], ["people/p2"]]);
});

test("une référence identique mais dépendant d'un divergent ne rend pas ses créations compatibles", () => {
  const records = [
    { collection: "people", id: "p", data: { name: "Archive" } },
    { collection: "documents", id: "d", data: { personId: "p" } },
    { collection: "tasks", id: "t", data: { documentId: "d" } }
  ];
  const destination = new Map([
    ["people/p", { name: "Destination" }],
    ["documents/d", { personId: "p" }],
    ["tasks/t", null]
  ]);
  const dependencies = new Map([
    ["people/p", []], ["documents/d", ["people/p"]], ["tasks/t", ["documents/d"]]
  ]);
  const plan = prepareSelectiveRestorePlan({ archiveSha256: "f".repeat(64), destinationId: "locale", records, destination, dependencies });
  assert.equal(plan.operations[0].action, "preserve-divergent");
  assert.equal(plan.operations[1].action, "skip-identical");
  assert.deepEqual(plan.operations[1].blockedBy, ["people/p"]);
  assert.equal(plan.operations[2].action, "blocked");
  assert.deepEqual(plan.operations[2].blockedBy, ["documents/d"]);
  assert.equal(destination.get("documents/d").personId, "p");
});
