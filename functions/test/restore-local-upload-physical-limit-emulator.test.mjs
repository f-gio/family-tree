import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import { localUploadTestHelpers } from "../src/restore-local-upload.js";

const PROJECT = "demo-b3b-local";
const uid = `r76-physical-${randomUUID()}`;
const email = "r76-callable-http@example.test";
const password = "Local-Test-Password-Only-9347";
const physicalBytes = 512 * 1024 * 1024;
const chunkBytes = 512 * 1024;
const adminApp = initializeAdmin({ projectId: PROJECT }, `r76-physical-admin-${uid}`);
const adminAuth = getAdminAuth(adminApp);
const db = getAdminFirestore(adminApp);
const clientApp = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-physical-client-${uid}`);
const clientAuth = getAuth(clientApp);
const functions = getFunctions(clientApp, "us-central1");
connectAuthEmulator(clientAuth, "http://127.0.0.1:9099", { disableWarnings: true });
connectFunctionsEmulator(functions, "127.0.0.1", 5001);
let transferId;
let capability;

after(async () => {
  if (transferId && clientAuth.currentUser) {
    await httpsCallable(functions, "restoreHistoricalArchive")({
      action: "cancel-local-upload", transferId
    }).catch(() => {});
  }
  await db.doc(`users/${uid}`).delete().catch(() => {});
  await adminAuth.deleteUser(uid).catch(() => {});
  await signOut(clientAuth).catch(() => {});
  await Promise.allSettled([deleteClient(clientApp), deleteAdmin(adminApp)]);
});

const sha256 = value => createHash("sha256").update(value).digest("hex");

test("Callable HTTP locale : transfert Streaming v2 physique exact de 512 Mio, scellement et nettoyage", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:/);
  assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST, /^127\.0\.0\.1:/);

  await adminAuth.createUser({ uid, email, password, emailVerified: true });
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await signInWithEmailAndPassword(clientAuth, email, password);
  const invoke = async data => (await httpsCallable(functions, "restoreHistoricalArchive")(data)).data;
  const begun = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: physicalBytes
  });
  transferId = begun.transferId;
  capability = begun.uploadCapability;
  assert.equal(begun.totalBytes, physicalBytes);
  assert.equal(begun.chunkBytes, chunkBytes);

  const archiveHash = createHash("sha256");
  let maxCallableJsonBytes = 0;
  const startedAt = performance.now();
  for (let sequence = 0, offset = 0; offset < physicalBytes; sequence++, offset += chunkBytes) {
    const bytes = Buffer.alloc(chunkBytes, 0x41);
    if (sequence === 0) Buffer.from("V96STRM2").copy(bytes);
    archiveHash.update(bytes);
    const request = {
      action: "append-local-upload-chunk", transferId: begun.transferId, capability,
      sequence, offset, chunkBase64: bytes.toString("base64"), chunkSha256: sha256(bytes)
    };
    maxCallableJsonBytes = Math.max(
      maxCallableJsonBytes, Buffer.byteLength(JSON.stringify({ data: request }))
    );
    const receipt = await invoke(request);
    assert.equal(receipt.nextSequence, sequence + 1);
    assert.equal(receipt.receivedBytes, offset + chunkBytes);
  }
  const uploadMs = performance.now() - startedAt;
  const sealed = await invoke({
    action: "seal-local-upload", transferId: begun.transferId, capability
  });
  assert.equal(sealed.status, "sealed");
  assert.equal(sealed.physicalBytes, physicalBytes);
  assert.equal(sealed.formatDetected, "V96STRM2");
  assert.equal(sealed.archiveSha256, archiveHash.digest("hex"));
  assert.equal(sealed.inspectionState, "physical-sealed-format-detected");
  assert.ok(maxCallableJsonBytes < 1024 * 1024);

  const path = localUploadTestHelpers.transferFile(begun.transferId);
  const removed = await invoke({ action: "cancel-local-upload", transferId: begun.transferId });
  transferId = undefined;
  assert.equal(removed.status, "removed");
  await assert.rejects(lstat(path), { code: "ENOENT" });
  assert.equal((await db.collection("restoreLocalTransfers").where("operatorUid", "==", uid).get()).size, 0);

  console.log(`C3b2_PHYSICAL_512M_HTTP ${JSON.stringify({
    physicalBytes, chunks: physicalBytes / chunkBytes, maxCallableJsonBytes,
    uploadMs: Number(uploadMs.toFixed(1)),
    throughputMiBPerSecond: Number((physicalBytes / 1024 / 1024 / (uploadMs / 1000)).toFixed(2)),
    sealVerified: true, spoolRemoved: true
  })}`);
});
