import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";

const PROJECT = "demo-b3b-local";
const uid = `r76-http-${randomUUID()}`;
const email = "r76-callable-http@example.test";
const password = "Local-Test-Password-Only-9347";
const adminApp = initializeAdmin({ projectId: PROJECT }, `r76-http-admin-${uid}`);
const adminAuth = getAdminAuth(adminApp);
const db = getAdminFirestore(adminApp);
const clientApp = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-http-client-${uid}`);
const clientAuth = getAuth(clientApp);
const functions = getFunctions(clientApp, "us-central1");
connectAuthEmulator(clientAuth, "http://127.0.0.1:9099", { disableWarnings: true });
connectFunctionsEmulator(functions, "127.0.0.1", 5001);
let transferId;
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
function payload(size) {
  const bytes = Buffer.alloc(size, 0x41);
  Buffer.from("V96STRM2").copy(bytes);
  return bytes;
}

test("Callable HTTP locale : payloads 64/128/256/512 Kio, limites enveloppe et appels", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:/);
  assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST, /^127\.0\.0\.1:/);
  const created = await adminAuth.createUser({ uid, email, password, emailVerified: true });
  assert.equal(created.uid, uid);
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await signInWithEmailAndPassword(clientAuth, email, password);
  const invoke = async data => (await httpsCallable(functions, "restoreHistoricalArchive")(data)).data;
  const sizes = [64, 128, 256, 512].map(kib => kib * 1024);
  const file = payload(1024 * 1024);
  const results = [];
  for (const chunkBytes of sizes) {
    const begun = await invoke({
      action: "begin-local-upload", formatHint: "V96STRM2", byteLength: file.length
    });
    transferId = begun.transferId;
    let sequence = 0;
    let maxRequestBytes = 0;
    const start = performance.now();
    const before = process.memoryUsage();
    for (let offset = 0; offset < file.length;) {
      const bytes = file.subarray(offset, Math.min(file.length, offset + chunkBytes));
      const request = {
        action: "append-local-upload-chunk", transferId: begun.transferId,
        capability: begun.uploadCapability, sequence, offset,
        chunkBase64: bytes.toString("base64"), chunkSha256: sha256(bytes)
      };
      maxRequestBytes = Math.max(maxRequestBytes, Buffer.byteLength(JSON.stringify({ data: request })));
      const receipt = await invoke(request);
      offset += bytes.length;
      sequence = receipt.nextSequence;
    }
    const elapsedMs = performance.now() - start;
    const afterMemory = process.memoryUsage();
    const sealed = await invoke({
      action: "seal-local-upload", transferId: begun.transferId,
      capability: begun.uploadCapability
    });
    assert.equal(sealed.archiveSha256, sha256(file));
    const cancelStart = performance.now();
    await invoke({ action: "cancel-local-upload", transferId: begun.transferId });
    transferId = undefined;
    results.push({
      chunkKiB: chunkBytes / 1024, chunks: sequence,
      elapsedMs: Number(elapsedMs.toFixed(1)),
      throughputMiBPerSecond: Number((file.length / 1024 / 1024 / (elapsedMs / 1000)).toFixed(2)),
      maxCallableJsonBytes: maxRequestBytes,
      rssDeltaBytes: afterMemory.rss - before.rss,
      externalDeltaBytes: afterMemory.external - before.external,
      cleanupMs: Number((performance.now() - cancelStart).toFixed(1))
    });
  }
  console.log(`C3b2_CALLABLE_HTTP_BENCH ${JSON.stringify(results)}`);
  assert.deepEqual(results.map(item => item.chunkKiB), [64, 128, 256, 512]);
  assert.ok(results.every(item => item.maxCallableJsonBytes < 1024 * 1024));
  assert.equal((await db.collection("restoreLocalTransfers").where("operatorUid", "==", uid).get()).size, 0);
});
