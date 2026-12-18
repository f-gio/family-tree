import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  inventoryKnownRestoreDependencies, prepareSelectiveRestorePlan,
  recalculateSelectiveSelection, selectivePlanCategoryCounts
} from "../src/restore-selective-plan.js";
import {
  SELECTIVE_JOURNAL_COLLECTION, SELECTIVE_MAX_PRECONDITIONS, assertPlanCapacity,
  assertSelectiveEnvironment, deserializePlan, getSelectivePlanPage, prepareSelectiveJournal, serializePlan
} from "../src/restore-selective-run.js";

test("garde sélectif : local complet, préparation V6 recette seulement, exécution recette refusée", () => {
  const v6 = { archive: { manifest: { version: 6 } } };
  const streaming = { ...v6, streaming: true };
  const recetteDb = { projectId: "la-nostra-storia-recette" };
  assert.equal(assertSelectiveEnvironment({
    GCLOUD_PROJECT: "la-nostra-storia-recette"
  }, { db: recetteDb, validated: v6, purpose: "prepare-v6" }), "la-nostra-storia-recette");

  for (const [env, options] of [
    [{ GCLOUD_PROJECT: "la-nostra-storia-recette" }, { db: recetteDb, validated: v6 }],
    [{ GCLOUD_PROJECT: "la-nostra-storia-recette" }, { db: recetteDb, validated: streaming, purpose: "prepare-v6" }],
    [{ GCLOUD_PROJECT: "la-nostra-storia-recette", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" },
      { db: recetteDb, validated: v6, purpose: "prepare-v6" }],
    [{ GCLOUD_PROJECT: "family-tree-c2fe2" }, { db: { projectId: "family-tree-c2fe2" }, validated: v6, purpose: "prepare-v6" }],
    [{ GCLOUD_PROJECT: "autre-projet" }, { db: { projectId: "autre-projet" }, validated: v6, purpose: "prepare-v6" }]
  ]) {
    assert.throws(() => assertSelectiveEnvironment(env, options));
  }
  assert.equal(assertSelectiveEnvironment({
    GCLOUD_PROJECT: "demo-b3b-local", FUNCTIONS_EMULATOR: "true",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080"
  }), "demo-b3b-local");
});

test("sélection réversible : fermeture des dépendances, hash/révision et catégories exclusives", () => {
  const records = [
    { collection: "people", id: "p", data: { firstName: "Ada" } },
    { collection: "families", id: "f", data: { parentIds: ["p"] } },
    { collection: "tasks", id: "same", data: { title: "Identique" } },
    { collection: "documents", id: "divergent", data: { title: "Archive" } }
  ];
  const dependencies = new Map([
    ["people/p", []], ["families/f", ["people/p"]],
    ["tasks/same", []], ["documents/divergent", []]
  ]);
  const destination = new Map([
    ["people/p", null], ["families/f", null],
    ["tasks/same", { title: "Identique" }],
    ["documents/divergent", { title: "Destination" }]
  ]);
  const base = prepareSelectiveRestorePlan({
    archiveSha256: "a".repeat(64), destinationId: "demo-b3b-local",
    records, destination, dependencies
  });
  const selected = new Set(base.operations.filter(item => item.baseAction === "create").map(item => item.path));
  const initial = recalculateSelectiveSelection(base, selected, 0);
  assert.deepEqual(selectivePlanCategoryCounts(initial), {
    recoverable: 2, identical: 1, preservedDivergent: 1, blocked: 0, excluded: 0, totalAnalyzed: 4
  });
  const parent = initial.operations.find(item => item.path === "people/p");
  const child = initial.operations.find(item => item.path === "families/f");
  const deselected = new Set(selected);
  deselected.delete(parent.path);
  const revised = recalculateSelectiveSelection(initial, deselected, 1);
  assert.notEqual(serializePlan(initial).planSha256, serializePlan(revised).planSha256);
  assert.equal(revised.selectionRevision, 1);
  assert.equal(revised.operations.find(item => item.path === parent.path).action, "excluded-user");
  assert.equal(revised.operations.find(item => item.path === child.path).action, "blocked");
  assert.deepEqual(revised.operations.find(item => item.path === child.path).blockedBy, ["people/p"]);
  assert.deepEqual(selectivePlanCategoryCounts(revised), {
    recoverable: 0, identical: 1, preservedDivergent: 1, blocked: 1, excluded: 1, totalAnalyzed: 4
  });
  const reselected = recalculateSelectiveSelection(revised, selected, 2);
  assert.equal(reselected.operations.find(item => item.path === parent.path).action, "create");
  assert.equal(reselected.operations.find(item => item.path === child.path).action, "create");
  assert.deepEqual(reselected.atomicGroups, [["people/p"], ["families/f"]]);
  const saved = serializePlan(reselected);
  const opened = deserializePlan(saved.planGzip, saved.planSha256);
  assert.deepEqual(opened.operations.map(item => item.action), ["create", "create", "skip-identical", "preserve-divergent"]);
});

test("clés de sélection déterministes et seules les créations sont modifiables", () => {
  const input = {
    archiveSha256: "b".repeat(64), destinationId: "demo-b3b-local",
    records: [
      { collection: "people", id: "new", data: { name: "Nouveau" } },
      { collection: "people", id: "same", data: { name: "Même" } },
      { collection: "people", id: "other", data: { name: "Archive" } }
    ],
    destination: new Map([
      ["people/new", null], ["people/same", { name: "Même" }], ["people/other", { name: "Autre" }]
    ]),
    dependencies: new Map([["people/new", []], ["people/same", []], ["people/other", []]])
  };
  const first = prepareSelectiveRestorePlan(input);
  const second = prepareSelectiveRestorePlan(input);
  assert.equal(first.planSha256, second.planSha256);
  assert.deepEqual(first.operations.map(item => item.selectionKey), second.operations.map(item => item.selectionKey));
  assert.throws(() => recalculateSelectiveSelection(first, new Set(["people/same"]), 1), /non sélectionnable/);
  assert.throws(() => recalculateSelectiveSelection(first, new Set(["people/absent"]), 1), /non sélectionnable/);
});

test("une référence source historique externe bloque localement sa fermeture et s'affiche dans la comparaison", async () => {
  const records = [{ collection: "people", id: "independant-synthetique", data: { firstName: "Synthétique" } }];
  for (const suffix of ["a", "b"]) {
    const sourceId = `source-synthetique-${suffix}`;
    const historicalRevisionId = `revision-historique-${suffix}`;
    const currentRevisionId = `revision-courante-${suffix}`;
    const historicalEventId = `event-historique-${suffix}`;
    const currentEventId = `event-courant-${suffix}`;
    records.push(
      { collection: "sourceDocuments", id: sourceId, data: {
        revisionId: currentRevisionId, eventId: currentEventId
      } },
      { collection: "sourceRevisions", id: historicalRevisionId, data: {
        objectId: sourceId, previousRevisionId: null, eventId: historicalEventId,
        data: { documentIds: ["document-externe-synthetique"] }
      } },
      { collection: "sourceRevisions", id: currentRevisionId, data: {
        objectId: sourceId, previousRevisionId: historicalRevisionId, eventId: currentEventId,
        data: { documentIds: [] }
      } },
      { collection: "genealogyEvents", id: historicalEventId, data: {
        objectType: "source", objectId: sourceId, newVersionId: historicalRevisionId
      } },
      { collection: "genealogyEvents", id: currentEventId, data: {
        objectType: "source", objectId: sourceId,
        newVersionId: currentRevisionId, previousVersionId: historicalRevisionId
      } }
    );
  }
  const inventory = inventoryKnownRestoreDependencies(records);
  assert.deepEqual(inventory.unresolvedReferences, []);
  assert.equal(inventory.externalDependencies.get("sourceRevisions/revision-historique-a").length, 1);
  assert.equal(inventory.externalDependencies.get("sourceRevisions/revision-historique-b").length, 1);

  const destinationValues = new Map(records.map(row => [`${row.collection}/${row.id}`, null]));
  destinationValues.set("documents/document-externe-synthetique", { title: "Valeur synthétique en destination" });
  const requestedPaths = [];
  const journals = new Map();
  const db = {
    projectId: "la-nostra-storia-recette",
    doc: path => ({
      path,
      get: async () => ({ exists: false })
    }),
    getAll: async (...refs) => refs.map(ref => {
      requestedPaths.push(ref.path);
      const value = destinationValues.get(ref.path);
      return { exists: value !== null && value !== undefined, data: () => value };
    }),
    collection: name => ({
      doc: id => ({
        create: async value => {
          assert.equal(name, SELECTIVE_JOURNAL_COLLECTION);
          journals.set(id, value);
        },
        get: async () => ({
          exists: journals.has(id),
          data: () => journals.get(id)
        })
      })
    })
  };
  const previousEnvironment = {
    project: process.env.GCLOUD_PROJECT,
    functions: process.env.FUNCTIONS_EMULATOR,
    firestore: process.env.FIRESTORE_EMULATOR_HOST,
    auth: process.env.FIREBASE_AUTH_EMULATOR_HOST,
    storage: process.env.STORAGE_EMULATOR_HOST
  };
  process.env.GCLOUD_PROJECT = "la-nostra-storia-recette";
  delete process.env.FUNCTIONS_EMULATOR;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  delete process.env.STORAGE_EMULATOR_HOST;
  try {
    const collections = Object.fromEntries([
      "sourceDocuments", "sourceRevisions", "genealogyEvents", "people"
    ].map(collection => [collection, []]));
    const prepared = await prepareSelectiveJournal({
      db,
      validated: {
        sha256: "d".repeat(64), manifestDigest: "e".repeat(64), objectCount: records.length,
        archive: { manifest: { version: 6, sourceProvenance: "synthetic", collections, assets: [] } }
      },
      records, operatorUid: "synthetic-operator", operatorEmail: "synthetic@example.test"
    });
    assert.ok(requestedPaths.includes("documents/document-externe-synthetique"),
      "le chemin externe est lu dans la destination, sans supposer sa compatibilité");
    assert.equal(prepared.counts.blocked, 10);
    assert.equal(prepared.counts.create, 1, "l'élément sans dépendance reste préparé");
    assert.equal(prepared.categories.blocked, 10);
    assert.equal(journals.size, 1, "le journal n'existe que dans le faux adaptateur mémoire du test");
    const journal = [...journals.values()][0];
    assert.equal(journal.destination, "la-nostra-storia-recette");
    assert.equal(journal.counts.blocked, 10);
    assert.ok(journal.planGzip.byteLength > 0);

    const page = await getSelectivePlanPage(db, {
      operationId: prepared.operationId, planSha256: prepared.planSha256,
      operatorUid: "synthetic-operator", operatorEmail: "synthetic@example.test"
    });
    const blocked = page.items.filter(item => item.category === "blocked");
    assert.equal(blocked.length, 10);
    assert.ok(blocked.every(item => item.selectable === false));
    const direct = blocked.find(item => item.identity === "sourceRevisions/revision-historique-a");
    assert.equal(direct.reasonCode, "external-document-history");
    assert.match(direct.reasonText, /document cité.*révision historique.*absent de l’archive/i);
    assert.equal(blocked.filter(item => item.reasonCode === "dependency"
      && /dépendance bloquée/i.test(item.reasonText)).length,
    8, "les huit éléments transitivement bloqués exposent aussi leur motif");
    assert.equal(page.items.find(item => item.identity === "people/independant-synthetique").category, "recoverable");
  } finally {
    for (const [key, value] of Object.entries({
      GCLOUD_PROJECT: previousEnvironment.project,
      FUNCTIONS_EMULATOR: previousEnvironment.functions,
      FIRESTORE_EMULATOR_HOST: previousEnvironment.firestore,
      FIREBASE_AUTH_EMULATOR_HOST: previousEnvironment.auth,
      STORAGE_EMULATOR_HOST: previousEnvironment.storage
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("les capacités 10 000 préconditions et 700 Kio sont refusées avant journalisation", async () => {
  assert.doesNotThrow(() => assertPlanCapacity({
    preconditions: Array(SELECTIVE_MAX_PRECONDITIONS).fill(null)
  }));
  assert.throws(() => assertPlanCapacity({
    preconditions: Array(SELECTIVE_MAX_PRECONDITIONS + 1).fill(null)
  }), /hors capacité locale/);

  const previousEnvironment = {
    project: process.env.GCLOUD_PROJECT,
    functions: process.env.FUNCTIONS_EMULATOR,
    firestore: process.env.FIRESTORE_EMULATOR_HOST
  };
  process.env.GCLOUD_PROJECT = "demo-b3b-local";
  process.env.FUNCTIONS_EMULATOR = "true";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  try {
    const records = Array.from({ length: 7500 }, () => ({
      collection: "people", id: randomBytes(24).toString("hex"), data: { firstName: "Synthétique" }
    }));
    let journalCreateCalled = false;
    const db = {
      doc: path => ({ path }),
      getAll: async (...refs) => refs.map(() => ({ exists: false })),
      collection: () => ({ doc: () => ({ create: async () => { journalCreateCalled = true; } }) })
    };
    await assert.rejects(prepareSelectiveJournal({
      db,
      validated: {
        sha256: "a".repeat(64), manifestDigest: "b".repeat(64), objectCount: records.length,
        archive: { manifest: {
          version: "v2", sourceProvenance: "synthetic", collections: { people: [] }, assets: []
        } }
      },
      records, operatorUid: "synthetic-capacity", operatorEmail: "synthetic-capacity@example.test"
    }), /plan compressé supérieur/i);
    assert.equal(journalCreateCalled, false, "le dépassement n’écrit aucun journal");
  } finally {
    for (const [key, value] of Object.entries({
      GCLOUD_PROJECT: previousEnvironment.project,
      FUNCTIONS_EMULATOR: previousEnvironment.functions,
      FIRESTORE_EMULATOR_HOST: previousEnvironment.firestore
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
