import assert from "node:assert/strict";
import { test } from "node:test";
import JSZip from "jszip";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip, verifyBackupArchive } from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, DIFFERENCES_ATTENDUES, ORIGINAL_BYTES, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, validateArchiveBytes } from "../src/restore-core.js";
import {
  assertCompleteRestoreDependencies, inventoryKnownRestoreDependencies,
  prepareQualifiedSelectiveRestorePlan, prepareSelectiveRestorePlan
} from "../src/restore-selective-plan.js";

test("corpus synthétique A/B : 22 collections non vides, ZIP v6 vérifié et différences connues", async () => {
  assert.equal(BACKUP_COLLECTION_NAMES.length, 22);
  for (const name of BACKUP_COLLECTION_NAMES) {
    assert.ok(ETAT_A[name].length, `${name} doit être non vide dans A`);
    assert.ok(ETAT_B[name].length, `${name} doit être non vide dans B`);
  }
  assert.deepEqual(DIFFERENCES_ATTENDUES.ajouts, ["people/ajout-b", "tasks/ajout-tache-b"]);
  assert.equal(ETAT_B.people.find(row => row.id === "p1").firstName, "Ada modifiée");
  assert.equal(ETAT_B.tasks.some(row => row.id === "tache"), false);
  assert.notEqual(ETAT_B.documents[0].title, ETAT_A.documents[0].title);
  const archive = await createBackupArchiveManifest(archiveInput());
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  assert.equal(validated.archive.integrity.valid, true);
  assert.equal(validated.archive.manifest.capture.consistent, false);
  const phases = buildRestorePhases(validated);
  const rows = phases.flatMap(phase => phase.records);
  assert.deepEqual([...new Set(rows.map(row => row.collection))].sort(), [...BACKUP_COLLECTION_NAMES].sort());
  assert.equal(phases.assetJobs[0].sizeBytes, ORIGINAL_BYTES.length);
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.unqualified, [], "le corpus de référence est entièrement qualifié : toutes ses références sont résolues");
  assert.deepEqual(inventory.unresolvedReferences, []);
  assert.deepEqual(inventory.dependencies.get("people/p1"), ["people/p2", "people/p3"]);
  assert.deepEqual(inventory.dependencies.get("families/famille"), ["people/p1", "people/p2", "people/p3"]);
  assert.deepEqual(inventory.dependencies.get("documents/doc"), ["people/p1"]);
  assert.deepEqual(inventory.dependencies.get("tasks/tache"), ["people/p1"]);
  assert.ok(inventory.dependencies.get("documentPersonMentions/mention").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("genealogyProofs/proof").includes("genealogyFactRevisions/fact-revision"));
  assert.ok(inventory.dependencies.get("genealogyProofs/proof").includes("genealogyAssertionRevisions/assertion-revision"));
  assert.ok(inventory.dependencies.get("genealogyProofs/proof").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("sourceRevisions/source-revision").includes("documents/doc"));
  assert.ok(inventory.dependencies.get("genealogyAssertionRevisions/assertion-revision").includes("people/p1"));
  assert.ok(inventory.dependencies.get("genealogyAssertions/assertion").includes("genealogyFacts/fact"));
  assert.ok(inventory.dependencies.get("factConclusions/conclusion").includes("genealogyFacts/fact"));
  assert.deepEqual(inventory.dependencies.get("genealogyEvents/source-event"), ["sourceDocuments/source", "sourceRevisions/source-revision"]);
  assert.ok(inventory.dependencies.get("genealogyEvents/mention-event").includes("documentPersonMentions/mention"));
  assert.ok(inventory.dependencies.get("conclusionRevisions/conclusion-revision").includes("genealogyProofRevisions/proof-revision"));
  assert.ok(inventory.dependencies.get("conclusionRevisions/conclusion-revision").includes("genealogyAssertionRevisions/assertion-revision"));
  const destination = new Map(rows.map(row => [`${row.collection}/${row.id}`, null]));
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: validated.sha256, destinationId: "fictive",
    records: rows, destination, dependencies: inventory.dependencies
  });
  assert.ok(plan.atomicGroups.some(group => group.includes("sourceDocuments/source") && group.includes("sourceRevisions/source-revision")));
  const mentionKey = `documentPersonMentionKeys/${ETAT_A.documentPersonMentionKeys[0].id}`;
  assert.ok(plan.atomicGroups.some(group => group.includes("documentPersonMentions/mention") && group.includes(mentionKey)));
  assert.deepEqual(inventory.unqualified, [], "le corpus de référence est entièrement qualifié : toutes ses références sont résolues");
});

test("couverture croisée : l'inventaire couvre le validateur V6 et reste plus strict sur les documents", async () => {
  const build = async collections => {
    const { manifest, entries } = await createBackupArchiveManifest(archiveInput(collections));
    const report = await verifyBackupArchive(manifest, entries);
    const rows = Object.entries(collections).flatMap(([collection, records]) =>
      records.map(record => ({ collection, id: record.id, data: record })));
    return { manifest, entries, report, rows };
  };
  for (const state of [ETAT_A, ETAT_B]) {
    const { report, rows } = await build(state);
    assert.deepEqual(report.errors, [], `le validateur V6 accepte l'état de référence`);
    const inventory = inventoryKnownRestoreDependencies(rows);
    assert.deepEqual(inventory.unresolvedReferences, [], "l'inventaire ne remonte aucune référence non résolue sur les états de référence");
  }

  const negative = await build(ETAT_A);
  const brokenProof = structuredClone(negative.manifest.collections);
  brokenProof.genealogyProofs[0].documentId = "absent";
  const brokenReport = await verifyBackupArchive({ ...negative.manifest, collections: brokenProof }, negative.entries);
  assert.ok(brokenReport.errors.some(error => error.code === "REFERENCE_MISSING" && error.reference === "absent"),
    "le validateur V6 signale le justificatif cassé");
  assert.throws(() => inventoryKnownRestoreDependencies(negative.rows.map(row =>
    row.collection === "genealogyProofs" ? { ...row, data: { ...row.data, documentId: "absent" } } : row)),
    /Source du justificatif non inventoriée/);

  const stricter = await build(ETAT_A);
  const brokenTranscription = structuredClone(stricter.manifest.collections);
  brokenTranscription.transcriptionHeads[0].data.documentId = "absent";
  const transcriptionReport = await verifyBackupArchive({ ...stricter.manifest, collections: brokenTranscription }, stricter.entries);
  assert.deepEqual(transcriptionReport.errors, [], "le validateur V6 ne contrôle pas le document d'une transcription");
  const transcriptionInventory = inventoryKnownRestoreDependencies(stricter.rows.map(row =>
    row.collection === "transcriptionHeads" ? { ...row, data: { ...row.data, documentId: "absent" } } : row));
  assert.ok(transcriptionInventory.unresolvedReferences.some(item =>
    item.path === "transcriptionHeads/transcription" && item.type === "document" && item.id === "absent"),
    "l'inventaire est plus couvrant que le validateur sur les transcriptions");
});

test("l'export V6 et le résolveur sélectif reconnaissent un événement historique Personne", async () => {
  const input = archiveInput();
  input.collections.genealogyEvents.push({
    id: "person-session-event",
    eventType: "person.edit-session",
    objectType: "person",
    objectId: "p1",
    newVersionId: "person-session-event"
  });
  const archive = await createBackupArchiveManifest(input);
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  const rows = buildRestorePhases(validated).flatMap(phase => phase.records);
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.dependencies.get("genealogyEvents/person-session-event"), ["people/p1"],
    "l'événement V6 dépend de sa personne, pas d'une collection de révisions");
  assert.deepEqual(inventory.unresolvedReferences, []);
});

test("une référence documentaire historique absente devient une dépendance externe bloquante", () => {
  const rows = [{
    collection: "sourceRevisions",
    id: "revision-historique-synthetique",
    data: { data: { documentIds: ["document-absent-synthetique"] } }
  }];
  const inventory = inventoryKnownRestoreDependencies(rows);
  assert.deepEqual(inventory.unresolvedReferences, []);
  assert.deepEqual(inventory.unqualified, []);
  assert.throws(() => assertCompleteRestoreDependencies(rows), /Restauration complète refusée/);
  assert.deepEqual(inventory.externalDependencies.get("sourceRevisions/revision-historique-synthetique"), [
    "documents/document-absent-synthetique"
  ]);
  const plan = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: "c".repeat(64),
    destinationId: "destination-synthetique",
    records: rows,
    destination: new Map([
      ["sourceRevisions/revision-historique-synthetique", null],
      ["documents/document-absent-synthetique", { id: "synthetique" }]
    ])
  });
  assert.equal(plan.operations[0].action, "blocked");
  assert.equal(plan.operations[0].blockReason, "external-document-history");
  assert.deepEqual(plan.operations[0].blockedBy, ["documents/document-absent-synthetique"]);
  assert.ok(plan.preconditions.some(item => item.path === "documents/document-absent-synthetique"),
    "la référence destination est incluse dans les préconditions de lecture");
  const absentPlan = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: "c".repeat(64),
    destinationId: "destination-synthetique",
    records: rows,
    destination: new Map([
      ["sourceRevisions/revision-historique-synthetique", null],
      ["documents/document-absent-synthetique", null]
    ])
  });
  assert.equal(absentPlan.operations[0].action, "blocked");
  assert.equal(absentPlan.operations[0].blockReason, "external-document-history",
    "l'absence destination ne transforme pas la dépendance en référence ignorée");
});

test("corpus A vers B : divergences conservées et création dépendante bloquée", async () => {
  const validate = async collections => {
    const archive = await createBackupArchiveManifest(archiveInput(collections));
    const zip = new JSZip();
    addBackupEntriesToZip(zip, archive);
    return validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  };
  const [a, b] = await Promise.all([validate(ETAT_A), validate(ETAT_B)]);
  const rowsA = buildRestorePhases(a).flatMap(phase => phase.records);
  const rowsB = buildRestorePhases(b).flatMap(phase => phase.records);
  const bMap = new Map(rowsB.map(row => [`${row.collection}/${row.id}`, row.data]));
  const before = structuredClone(ETAT_B);
  const destination = new Map(rowsA.map(row => {
    const path = `${row.collection}/${row.id}`;
    return [path, bMap.get(path) ?? null];
  }));
  const inventory = inventoryKnownRestoreDependencies(rowsA);
  const qualified = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: a.sha256, destinationId: "destination-b-fictive", records: rowsA, destination
  });
  const qualifiedByPath = new Map(qualified.operations.map(item => [item.path, item]));
  assert.equal(qualifiedByPath.get("people/p4").action, "create");
  assert.equal(qualifiedByPath.get("people/p1").action, "preserve-divergent");
  assert.equal(qualifiedByPath.get("documents/doc").action, "preserve-divergent");
  assert.equal(qualifiedByPath.get("people/p2").action, "skip-identical");
  assert.equal(qualifiedByPath.get("tasks/tache").action, "blocked");
  assert.equal(destination.get("people/p1").firstName, "Ada modifiée", "la planification qualifiée ne modifie pas la destination");
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: a.sha256, destinationId: "destination-b-fictive", records: rowsA,
    destination, dependencies: inventory.dependencies
  });
  const operation = path => plan.operations.find(item => item.path === path);
  assert.equal(operation("people/p1").action, "preserve-divergent");
  assert.equal(operation("documents/doc").action, "preserve-divergent");
  assert.equal(operation("people/p2").action, "skip-identical");
  assert.equal(operation("people/p4").action, "create");
  assert.equal(operation("tasks/tache").action, "blocked");
  assert.deepEqual(operation("tasks/tache").blockedBy, ["people/p1"]);
  assert.equal(plan.operations.some(item => item.path === "people/ajout-b"), false);
  assert.deepEqual(ETAT_B, before, "la simulation ne modifie pas la destination");
  assert.deepEqual(inventory.unqualified, [], "le scénario A→B qualifie toutes les références du corpus");
});
