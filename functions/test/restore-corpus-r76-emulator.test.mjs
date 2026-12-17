import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import JSZip from "jszip";
import { addBackupEntriesToZip, createBackupArchiveManifest } from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, ORIGINAL_BYTES, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import {
  buildRestorePhases, documentChunkId, validateArchiveBytes, verifyDestinationMentions,
  verifyManifestDestination, verifyManifestFragments, verifyNoExtraDestination, verifyDestinationReferences
} from "../src/restore-core.js";
import { executeSyntheticSelectiveRun, inventoryKnownRestoreDependencies, prepareSelectiveRestorePlan } from "../src/restore-selective-plan.js";

test("corpus A/B : collections et fragments synthétiques relus dans deux espaces fictifs isolés", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-corpus-${randomUUID()}`);
  const db = getFirestore(app);
  const runId = randomUUID();
  try {
    for (const [label, collections] of [["A", ETAT_A], ["B", ETAT_B]]) {
      const archive = await createBackupArchiveManifest(archiveInput(collections));
      const zip = new JSZip();
      addBackupEntriesToZip(zip, archive);
      const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
      const phases = buildRestorePhases(validated);
      const root = db.collection("r76CorpusSynthétique").doc(`${runId}-${label}`);
      const batch = db.batch();
      const rows = phases.flatMap(phase => phase.records);
      for (const row of rows) batch.create(root.collection(row.collection).doc(row.id), row.data);
      for (const job of phases.assetJobs) {
        assert.equal(job.chunkCount, 1);
        batch.create(root.collection("documentChunks").doc(documentChunkId(job.documentId, job.version, 0)), {
          documentId: job.documentId, version: job.version, index: 0, data: Buffer.from(ORIGINAL_BYTES)
        });
      }
      await batch.commit();
      const readRows = async (collection, ids) => {
        const snapshots = await db.getAll(...ids.map(id => root.collection(collection).doc(id)));
        return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
      };
      const listIds = async collection => (await root.collection(collection).get()).docs.map(doc => doc.id);
      assert.equal(await verifyManifestDestination(validated.archive.manifest, readRows), rows.length);
      assert.equal(await verifyManifestFragments(validated.archive.manifest, readRows), 1);
      await verifyDestinationMentions(validated.archive.manifest, readRows);
      await verifyDestinationReferences(validated.archive.manifest, readRows);
      await verifyNoExtraDestination(validated.archive.manifest, listIds);
      assert.equal((await readRows("people", ["p1"]))[0].firstName, label === "A" ? "Ada" : "Ada modifiée");
      assert.equal((await readRows("tasks", ["tache"]))[0] === null, label === "B");
      await root.collection("genealogyProofs").doc("proof").update({ documentId: "absent" });
      await assert.rejects(verifyDestinationReferences(validated.archive.manifest, readRows), /REFERENCE_MISSING/);
    }
  } finally {
    await deleteApp(app);
  }
});

test("corpus A vers B : création indépendante synthétique, divergences et blocage préservés", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-selectif-${randomUUID()}`);
  const db = getFirestore(app);
  const root = db.collection("r76SelectiveSandbox").doc(randomUUID());
  const validate = async state => {
    const archive = await createBackupArchiveManifest(archiveInput(state));
    const zip = new JSZip();
    addBackupEntriesToZip(zip, archive);
    return validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  };
  try {
    const [a, b] = await Promise.all([validate(ETAT_A), validate(ETAT_B)]);
    const rowsA = buildRestorePhases(a).flatMap(phase => phase.records);
    const rowsB = buildRestorePhases(b).flatMap(phase => phase.records);
    const batch = db.batch();
    for (const row of rowsB) batch.create(root.collection(row.collection).doc(row.id), row.data);
    await batch.commit();
    const bMap = new Map(rowsB.map(row => [`${row.collection}/${row.id}`, row.data]));
    const destination = new Map(rowsA.map(row => {
      const path = `${row.collection}/${row.id}`;
      return [path, bMap.get(path) ?? null];
    }));
    const inventory = inventoryKnownRestoreDependencies(rowsA);
    assert.deepEqual(inventory.unqualified, [], "toutes les références du corpus sont résolues");
    const plan = prepareSelectiveRestorePlan({
      archiveSha256: a.sha256, destinationId: root.path, records: rowsA,
      destination, dependencies: inventory.dependencies
    });
    assert.equal(plan.operations.find(item => item.path === "people/p4").action, "create");
    assert.equal(plan.operations.find(item => item.path === "tasks/tache").action, "blocked");
    assert.deepEqual(await executeSyntheticSelectiveRun({
      db, root, plan, records: rowsA, leaseToken: "bail-corpus-synthétique-123"
    }), { status: "verified", groups: 1 });
    assert.equal((await root.collection("people").doc("p4").get()).data().firstName, "Noé");
    assert.equal((await root.collection("people").doc("p1").get()).data().firstName, "Ada modifiée");
    assert.equal((await root.collection("documents").doc("doc").get()).data().title, "Document divergent");
    assert.equal((await root.collection("people").doc("ajout-b").get()).exists, true);
    assert.equal((await root.collection("tasks").doc("tache").get()).exists, false);
  } finally {
    await deleteApp(app);
  }
});
