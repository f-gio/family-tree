import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { FILE_CHUNK_BYTES, documentChunkId, verifyManifestFragments } from "../src/restore-core.js";
import { prepareSelectiveRestorePlan, revalidateSelectivePlan } from "../src/restore-selective-plan.js";

test("émulateur fictif : fragments et rendition sont relus et leurs altérations refusées", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-${randomUUID()}`);
  const db = getFirestore(app);
  const id = `r76-${randomUUID()}`;
  const version = "version-fictive";
  const bytes = randomBytes(FILE_CHUNK_BYTES + 31);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const base = { documentId: id, rendition: "legacy-file", resourceRef: `firestore-chunks:${id}:${version}`, sizeBytes: bytes.length, sha256 };
  const original = { documentId: id, rendition: "original", resourceRef: `legacy-document:${id}`, sizeBytes: bytes.length, sha256 };
  const manifest = { assets: [base, original] };
  const readRows = async (collection, ids) => {
    const snapshots = await db.getAll(...ids.map(rowId => db.collection(collection).doc(rowId)));
    return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
  };
  try {
    await db.doc(`documents/${id}`).create({ storageMode: "firestore-chunks", chunkVersion: version, chunkCount: 2, storedSize: bytes.length });
    for (let index = 0; index < 2; index++) {
      await db.doc(`documentChunks/${documentChunkId(id, version, index)}`).create({
        documentId: id, version, index, data: bytes.subarray(index * FILE_CHUNK_BYTES, (index + 1) * FILE_CHUNK_BYTES)
      });
    }
    assert.equal(await verifyManifestFragments(manifest, readRows), 2);
    await db.doc(`documentChunks/${documentChunkId(id, version, 1)}`).update({ data: Buffer.alloc(31) });
    await assert.rejects(verifyManifestFragments(manifest, readRows), /SHA-256 documentaire divergent/);
    original.resourceRef = "legacy-document:absent";
    await db.doc(`documentChunks/${documentChunkId(id, version, 1)}`).update({ data: bytes.subarray(FILE_CHUNK_BYTES) });
    await assert.rejects(verifyManifestFragments(manifest, readRows), /Ressource référencée non vérifiable/);
  } finally {
    await deleteApp(app);
  }
});

test("émulateur fictif : préconditions du plan relues dans une transaction et divergence refusée", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-plan-${randomUUID()}`);
  const db = getFirestore(app);
  const id = `r76-${randomUUID()}`;
  const path = `people/${id}`;
  const input = {
    archiveSha256: "a".repeat(64), destinationId: "demo-b3b-local",
    records: [{ collection: "people", id, data: { firstName: "Synthétique" } }],
    destination: new Map([[path, null]]), dependencies: new Map([[path, []]])
  };
  const plan = prepareSelectiveRestorePlan(input);
  const verify = () => db.runTransaction(transaction => revalidateSelectivePlan(plan, {
    archiveSha256: input.archiveSha256,
    destinationId: input.destinationId,
    readRows: async item => {
      const snapshot = await transaction.get(db.doc(item));
      return snapshot.exists ? snapshot.data() : null;
    }
  }));
  try {
    assert.equal(await verify(), true);
    await db.doc(path).create({ firstName: "Écriture concurrente fictive" });
    await assert.rejects(verify(), /Précondition modifiée/);
    assert.equal((await db.doc(path).get()).data().firstName, "Écriture concurrente fictive");
  } finally {
    await deleteApp(app);
  }
});
