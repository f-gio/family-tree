import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { after, test } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword } from "firebase/auth";
import { getStorage, connectStorageEmulator, ref, uploadBytesResumable } from "firebase/storage";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import JSZip from "jszip";

const PROJECT_ID = "demo-b3b-local";
const HOST = "127.0.0.1";
const EMAIL = "r76-storage-boundary@example.test";
const PASSWORD = "Local-Test-Password-Only-9347";
const UID = `r76-storage-boundary-${randomUUID()}`;
const TARGET_BYTES = 100 * 1024 * 1024;
const APP_NAME = `restore-storage-boundary-${randomUUID()}`;
const adminApp = initializeAdmin({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.appspot.com` }, `${APP_NAME}-admin`);
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp);
const clientApp = initializeApp({
  apiKey: "local-emulator-only", projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`, appId: `1:${PROJECT_ID}:web:restore-storage-boundary`
}, `${APP_NAME}-client`);
const clientAuth = getAuth(clientApp);
const storage = getStorage(clientApp);
connectAuthEmulator(clientAuth, `http://${HOST}:9099`, { disableWarnings: true });
connectStorageEmulator(storage, HOST, 9199);
const sha256 = value => createHash("sha256").update(value).digest("hex");
let overflowOperationId;

after(async () => {
  if (overflowOperationId) {
    const snapshot = await adminDb.collection("backupRestoreOperations").doc(overflowOperationId).get().catch(() => null);
    if (snapshot?.exists) {
      await adminDb.recursiveDelete(snapshot.ref).catch(() => {});
    }
  }
  await adminDb.doc(`users/${UID}`).delete().catch(() => {});
  await adminAuth.deleteUser(UID).catch(() => {});
  await Promise.allSettled([deleteApp(clientApp), deleteAdmin(adminApp)]);
});

function requireLocalEmulators() {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT_ID);
  for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "STORAGE_EMULATOR_HOST"]) {
    assert.match(process.env[name] || "", /^(?:https?:\/\/)?127\.0\.0\.1:\d+$/);
  }
}

async function callFunction(name, data, idToken) {
  const response = await fetch(`http://${HOST}:5001/${PROJECT_ID}/us-central1/${name}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(idToken ? { authorization: `Bearer ${idToken}` } : {})
    },
    body: JSON.stringify({ data })
  });
  const payload = await response.json();
  return { ok: response.ok, payload: payload.result || payload };
}

async function createExactV6Archive() {
  const lengths = Array.from({ length: 5 }, () => 18 * 1024 * 1024).concat(1);
  let archiveBytes;

  for (let attempt = 0; attempt < 4; attempt++) {
    const documents = lengths.map((length, index) => ({
      id: `document-boundary-${index}`,
      bytes: randomBytes(length),
      resourceRef: `embedded:document-boundary-${index}`
    }));
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    collections.people = Array.from({ length: 2 }, (_, index) => ({
      id: `person-boundary-${index}`, firstName: `Synthétique ${index}`, lastName: "R76"
    }));
    collections.documents = documents.map(({ id, bytes }) => ({
      id, title: "Document synthétique de frontière",
      fileName: `${id}.bin`, fileSize: bytes.length, mimeType: "application/octet-stream"
    }));
    const manifest = await createBackupArchiveManifest({
      collections,
      assets: documents.map(({ id, bytes, resourceRef }) => ({
        documentId: id, pageId: "legacy-page-unassigned", photographId: id,
        rendition: "legacy-file", resourceRef, sizeBytes: bytes.length,
        fileName: `${id}.bin`, mimeType: "application/octet-stream"
      })),
      assetBytes: new Map(documents.map(({ bytes, resourceRef }) => [resourceRef, bytes])),
      collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
      capture: { consistent: true, changeDetected: false, strategy: "r76-storage-boundary-synthetic" },
      createdAt: "2026-12-17T00:00:00.000Z"
    });
    const zip = new JSZip();
    addBackupEntriesToZip(zip, manifest);
    archiveBytes = Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "STORE" }));
    if (archiveBytes.length === TARGET_BYTES) break;
    lengths[lengths.length - 1] += TARGET_BYTES - archiveBytes.length;
    assert.ok(lengths.at(-1) > 0 && lengths.at(-1) < 20 * 1024 * 1024,
      `le fichier de calage reste sous 20 Mio par document (${lengths.at(-1)})`);
  }
  assert.equal(archiveBytes.length, TARGET_BYTES, "le ZIP V6 produit mesure exactement 100 Mio");
  return archiveBytes;
}

async function upload(operation, bytes, uid) {
  const task = uploadBytesResumable(
    ref(storage, operation.storageObjectPath),
    new Blob([bytes], { type: "application/zip" }),
    {
      contentType: "application/zip",
      customMetadata: { operatorUid: uid, operationId: operation.operationId }
    }
  );
  await new Promise((resolve, reject) => task.on("state_changed", undefined, reject, resolve));
}

test("Storage Emulator : V6 valide de 100 Mio accepté, 100 Mio + 1 octet refusé", async () => {
  requireLocalEmulators();
  const existing = await adminAuth.getUserByEmail(EMAIL).catch(() => null);
  if (existing) await adminAuth.deleteUser(existing.uid);
  const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
  await adminDb.doc(`users/${credential.user.uid}`).set({
    status: "approved", role: "admin", displayName: "Opératrice synthétique"
  });
  await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  const idToken = await clientAuth.currentUser.getIdToken(true);
  const archive = await createExactV6Archive();
  const digest = sha256(archive);

  const exactOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(exactOperation.ok, true, JSON.stringify(exactOperation.payload));
  assert.equal(exactOperation.payload.maxBytes, TARGET_BYTES);
  await upload(exactOperation.payload, archive, credential.user.uid);
  const exactPlan = await callFunction("restoreHistoricalArchive", {
    action: "preflight-upload", operationId: exactOperation.payload.operationId
  }, idToken);
  assert.equal(exactPlan.ok, true, `prévalidation V6 exacte : ${JSON.stringify(exactPlan.payload)}`);
  assert.equal(exactPlan.payload.archiveVersion, 6);
  assert.equal(exactPlan.payload.archiveSha256, digest);
  assert.equal(exactPlan.payload.integrity.valid, true);

  const overflow = Buffer.concat([archive, Buffer.from([0])]);
  assert.equal(overflow.length, TARGET_BYTES + 1);
  const overflowOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(overflowOperation.ok, true, JSON.stringify(overflowOperation.payload));
  overflowOperationId = overflowOperation.payload.operationId;
  await assert.rejects(upload(overflowOperation.payload, overflow, credential.user.uid),
    error => /unauthorized|permission-denied/i.test(error.code || ""),
    "Storage Emulator refuse la règle de taille à 100 Mio + 1 avant stockage");

  console.log(`R76_STORAGE_V6_BOUNDARY ${JSON.stringify({
    targetBytes: TARGET_BYTES, exactUploadedAndPreflighted: true,
    exactSha256: digest, overflowBytes: overflow.length,
    overflowRejectedByStorageRule: true
  })}`);
});
