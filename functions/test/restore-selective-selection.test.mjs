import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  prepareSelectiveRestorePlan, recalculateSelectiveSelection, selectivePlanCategoryCounts
} from "../src/restore-selective-plan.js";
import {
  SELECTIVE_MAX_PRECONDITIONS, assertPlanCapacity, prepareSelectiveJournal,
  serializePlan, deserializePlan
} from "../src/restore-selective-run.js";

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
