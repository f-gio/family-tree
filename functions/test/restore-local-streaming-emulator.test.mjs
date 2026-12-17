import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import {
  createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES
} from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, ORIGINAL_BYTES, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import {
  buildRestorePhases, documentChunkId, validateArchiveBytes
} from "../src/restore-core.js";
import { selectiveChunkRecordsAsync } from "../src/restore-selective-run.js";

const require = createRequire(import.meta.url);
const { writeCapture, publishEncryptedTemp } = require("../src/streaming-archive.cjs");
const PROJECT = "demo-b3b-local";
const root = `projects/${PROJECT}/databases/(default)/documents`;
const passphrase = "secret-de-test-c3b2-local-uniquement";
const suffix = randomUUID();
const uid = `r76-local-stream-${suffix}`;
const email = "r76-local-stream@example.test";
process.env.RESTORE_OPERATOR_EMAILS = email;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-local-stream-admin-${suffix}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
const localRoot = join(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
const directory = mkdtempSync(join(localRoot, `r76-local-stream-${suffix}-`));
const fileA = join(directory, "corpus-a.v96s");
const fileB = join(directory, "corpus-b.v96s");
let fixtureOwned = false;
let selectiveOperationId;
let fullOperationId;
const sha256 = value => createHash("sha256").update(value).digest("hex");

after(async () => {
  if (fixtureOwned) {
    const chunks = await db.collection("documentChunks").where("documentId", "==", "doc").get().catch(() => null);
    await Promise.all((chunks?.docs || []).map(item => item.ref.delete()));
    for (const state of [ETAT_A, ETAT_B]) {
      for (const collection of BACKUP_COLLECTION_NAMES) {
        for (const row of state[collection] || []) {
          await db.doc(`${collection}/${row.id}`).delete().catch(() => {});
        }
      }
    }
    for (const operationId of [selectiveOperationId, fullOperationId].filter(Boolean)) {
      await db.doc(`selectiveRestoreJournals/${operationId}`).delete().catch(() => {});
      await db.doc(`backupRestoreOperations/${operationId}`).delete().catch(() => {});
    }
    const lock = await db.doc("settings/maintenance").get().catch(() => null);
    if (lock?.exists && [selectiveOperationId, fullOperationId].includes(lock.data().operationId)) {
      await lock.ref.delete().catch(() => {});
    }
    const { removeLocalUpload } = await import("../src/restore-local-upload.js");
    const transfers = await db.collection("restoreLocalTransfers").where("operatorUid", "==", uid)
      .get().catch(() => null);
    for (const item of transfers?.docs || []) {
      await removeLocalUpload(db, {
        transferId: item.id, operator: { uid, email }, allowBound: true
      }).catch(() => {});
    }
  }
  await db.doc(`users/${uid}`).delete().catch(() => {});
  rmSync(directory, { recursive: true, force: true });
  await Promise.allSettled([deleteAdmin(admin)]);
});

function restValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return Number.isSafeInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: Number.isFinite(value) ? value : String(value) };
  if (typeof value === "bigint") return { integerValue: String(value) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { bytesValue: Buffer.from(value).toString("base64") };
  }
  if (value && typeof value.toDate === "function" && Number.isFinite(value.seconds)) {
    const date = new Date(value.seconds * 1000).toISOString().slice(0, 19);
    return { timestampValue: `${date}.${String(value.nanoseconds).padStart(9, "0")}Z` };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(restValue) } };
  if (value && typeof value.latitude === "number" && value.constructor?.name === "GeoPoint") {
    return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } };
  }
  if (value && typeof value.path === "string" && value.firestore?.projectId) {
    return { referenceValue: `${root}/${value.path}` };
  }
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restValue(item)])) } };
  }
  throw new Error("Valeur de corpus synthétique non encodable.");
}

async function makeStreamingArchive(state, file) {
  const input = archiveInput(state);
  input.assetBytes.set("embedded:doc", ORIGINAL_BYTES);
  const manifest = await createBackupArchiveManifest(input);
  const zip = new (await import("jszip")).default();
  addBackupEntriesToZip(zip, manifest);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "uint8array" })));
  const phases = buildRestorePhases(validated);
  const records = [
    ...phases.flatMap(phase => phase.records),
    ...await selectiveChunkRecordsAsync(validated)
  ];
  const collections = [...new Set([...BACKUP_COLLECTION_NAMES, "documentChunks"])];
  const grouped = new Map(collections.map(name => [name, []]));
  for (const row of records) grouped.get(row.collection)?.push(row);
  for (const rows of grouped.values()) rows.sort((a, b) => a.id.localeCompare(b.id));
  const api = {
    collectionIds: async parent => parent === root ? { collectionIds: collections } : { collectionIds: [] },
    documents: async (parent, collection, token, pageSize) => {
      if (parent !== root) return { documents: [] };
      const rows = grouped.get(collection) || [];
      const offset = token ? Number(token) : 0;
      const documents = rows.slice(offset, offset + pageSize).map(row => ({
        name: `${root}/${collection}/${row.id}`,
        createTime: "2026-01-01T00:00:00.123456Z",
        updateTime: "2026-01-02T00:00:00.123456Z",
        fields: Object.fromEntries(Object.entries(row.data).map(([key, value]) => [key, restValue(value)]))
      }));
      return {
        documents,
        ...(offset + pageSize < rows.length ? { nextPageToken: String(offset + pageSize) } : {})
      };
    }
  };
  const capture = await writeCapture(api, root, file, passphrase, {
    pageSize: 25, minSystemFreeBytes: 1
  });
  publishEncryptedTemp(capture.temp, file);
}

async function upload(invoke, file) {
  const bytes = readFileSync(file);
  const begun = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: bytes.length
  });
  for (let offset = 0, sequence = 0; offset < bytes.length;) {
    const block = bytes.subarray(offset, Math.min(bytes.length, offset + begun.chunkBytes));
    const receipt = await invoke({
      action: "append-local-upload-chunk", transferId: begun.transferId,
      capability: begun.uploadCapability, sequence, offset,
      chunkBase64: block.toString("base64"), chunkSha256: sha256(block)
    });
    offset += block.length;
    sequence = receipt.nextSequence;
  }
  const sealed = await invoke({
    action: "seal-local-upload", transferId: begun.transferId,
    capability: begun.uploadCapability
  });
  assert.equal(sealed.archiveSha256, sha256(bytes));
  assert.equal(sealed.formatDetected, "V96STRM2");
  return { transferId: begun.transferId, archiveSha256: sealed.archiveSha256 };
}

async function assertFixtureEmpty(states) {
  for (const state of states) {
    for (const collection of BACKUP_COLLECTION_NAMES) {
      for (const row of state[collection] || []) {
        assert.equal((await db.doc(`${collection}/${row.id}`).get()).exists, false,
          `fixture synthétique déjà présente : ${collection}/${row.id}`);
      }
    }
  }
  assert.equal((await db.collection("documentChunks").where("documentId", "==", "doc").get()).size, 0,
    "aucun fragment synthétique préexistant ne doit être touché");
  assert.equal((await db.doc("settings/maintenance").get()).exists, false,
    "aucun gel préexistant ne doit être touché");
}

async function clearState(state) {
  const chunks = await db.collection("documentChunks").where("documentId", "==", "doc").get();
  await Promise.all(chunks.docs.map(item => item.ref.delete()));
  for (const collection of BACKUP_COLLECTION_NAMES) {
    for (const row of state[collection] || []) {
      await db.doc(`${collection}/${row.id}`).delete().catch(() => {});
    }
  }
}

test("raccord spool → Streaming v2 sélectif et complet sur corpus synthétiques A/B", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:/);
  await assertFixtureEmpty([ETAT_A, ETAT_B]);
  fixtureOwned = true;
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const { localUploadTestHelpers } = await import("../src/restore-local-upload.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth });

  await makeStreamingArchive(ETAT_A, fileA);
  const selectiveTransfer = await upload(invoke, fileA);
  const selectivePlan = await invoke({
    action: "preflight-local-streaming-selective",
    transferId: selectiveTransfer.transferId, passphrase
  });
  selectiveOperationId = selectivePlan.operationId;
  assert.equal(selectivePlan.archiveSha256, selectiveTransfer.archiveSha256);
  assert.equal(selectivePlan.format, "V96STRM2");
  assert.equal(selectivePlan.transferId, selectiveTransfer.transferId);
  assert.ok(selectivePlan.physicalBytes > 0);
  assert.ok(selectivePlan.logicalBytes > 0);
  assert.equal(selectivePlan.logicalLimitBytes, 64 * 1024 * 1024);
  assert.equal(selectivePlan.inspectionState, "cryptographic-and-logical-validation-passed");
  await assert.rejects(invoke({
    action: "execute-streaming-selective", operationId: selectivePlan.operationId,
    archiveFilePath: localUploadTestHelpers.transferFile(selectiveTransfer.transferId),
    passphrase, confirmed: true, confirmationToken: selectivePlan.confirmationToken
  }), /journal Streaming v2 invalide/i);
  const page = await invoke({
    action: "get-selective-plan-page", operationId: selectivePlan.operationId,
    planSha256: selectivePlan.planSha256, offset: 0, limit: 50
  });
  assert.ok(page.items.some(item => item.identity === "people/p1" && item.category === "recoverable"));
  const resultSelective = await invoke({
    action: "execute-local-streaming-selective", operationId: selectivePlan.operationId,
    passphrase, confirmed: true, confirmationToken: selectivePlan.confirmationToken
  });
  assert.equal(resultSelective.status, "verified");
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada");
  assert.equal((await db.doc(`selectiveRestoreJournals/${selectivePlan.operationId}`).get()).data().status, "verified");
  assert.equal((await db.doc(`restoreLocalTransfers/${selectiveTransfer.transferId}`).get()).exists, false,
    "le spool sélectif est nettoyé après vérification");
  await invoke({ action: "release-freeze", operationId: selectivePlan.operationId, confirmed: true });
  await clearState(ETAT_A);

  await makeStreamingArchive(ETAT_B, fileB);
  const fullTransfer = await upload(invoke, fileB);
  const fullPlan = await invoke({
    action: "preflight-local-streaming-full",
    transferId: fullTransfer.transferId, passphrase
  });
  fullOperationId = fullPlan.operationId;
  assert.equal(fullPlan.archiveSha256, fullTransfer.archiveSha256);
  assert.equal(fullPlan.archiveFormat, "V96STRM2");
  assert.equal(fullPlan.sourceCaptureAtomic, false);
  assert.ok(fullPlan.physicalBytes > 0);
  assert.ok(fullPlan.logicalBytes > 0);
  assert.equal(fullPlan.logicalLimitBytes, 64 * 1024 * 1024);
  assert.equal(fullPlan.inspectionState, "cryptographic-and-logical-validation-passed");
  await assert.rejects(invoke({
    action: "execute-streaming-full", operationId: fullPlan.operationId,
    archiveFilePath: localUploadTestHelpers.transferFile(fullTransfer.transferId),
    passphrase, confirmed: true, confirmationToken: fullPlan.confirmationToken
  }), /inconnue/i);
  const restored = await invoke({
    action: "execute-local-streaming-full", operationId: fullPlan.operationId,
    passphrase, confirmed: true, confirmationToken: fullPlan.confirmationToken
  });
  assert.equal(restored.status, "succeeded");
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada modifiée");
  assert.equal((await db.doc("people/ajout-b").get()).exists, true);
  const document = (await db.doc("documents/doc").get()).data();
  assert.equal(document.storageMode, "firestore-chunks");
  const chunk = (await db.doc(`documentChunks/${documentChunkId("doc", document.chunkVersion, 0)}`).get()).data();
  assert.equal(sha256(chunk.data), sha256(ORIGINAL_BYTES));
  assert.equal((await db.doc(`backupRestoreOperations/${fullPlan.operationId}`).get()).data().status, "succeeded");
  assert.equal((await db.doc(`restoreLocalTransfers/${fullTransfer.transferId}`).get()).exists, false,
    "le spool complet est nettoyé après vérification");
  await invoke({ action: "release-freeze", operationId: fullPlan.operationId, confirmed: true });
  await clearState(ETAT_B);
});
