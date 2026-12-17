import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { getStorage as getAdminStorage } from "firebase-admin/storage";
import { initializeApp, deleteApp as deleteClientApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile } from "firebase/auth";
import { initializeFirestore, connectFirestoreEmulator, doc, setDoc } from "firebase/firestore";
import { getStorage, connectStorageEmulator, ref, uploadBytesResumable, getBytes } from "firebase/storage";
import JSZip from "jszip";
import {
  BACKUP_COLLECTION_NAMES,
  createBackupArchiveManifest,
  addBackupEntriesToZip
} from "../../js/backup-archive.js";
import { documentChunkId } from "../../js/backup-utils.js";

const PROJECT_ID = "demo-b3b-local";
const HOST = "127.0.0.1";
const EMAIL = "b3b-restore-storage@example.test";
const PASSWORD = "Fictional-Only-2026!";
const AUTHORIZED_EMAILS = process.env.RESTORE_OPERATOR_EMAILS || EMAIL;
const ROOT_APP_NAME = `restore-storage-${Date.now()}`;
const adminApp = initializeAdminApp({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.appspot.com` }, ROOT_APP_NAME);
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp);
const adminStorage = getAdminStorage(adminApp);
const clientApp = initializeApp({
  apiKey: "local-emulator-only",
  projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`,
  appId: `1:${PROJECT_ID}:web:restore-storage-test`
}, ROOT_APP_NAME);
const clientAuth = getAuth(clientApp);
const clientDb = initializeFirestore(clientApp, { experimentalAutoDetectLongPolling: true });
const clientStorage = getStorage(clientApp);
connectAuthEmulator(clientAuth, `http://${HOST}:9099`, { disableWarnings: true });
connectFirestoreEmulator(clientDb, HOST, 8080);
connectStorageEmulator(clientStorage, HOST, 9199);

after(async () => {
  await Promise.allSettled([deleteAdminApp(adminApp), deleteClientApp(clientApp)]);
});

function requireLocalEmulators() {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT_ID);
  for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "STORAGE_EMULATOR_HOST"]) {
    assert.match(process.env[name] || "", /^(?:https?:\/\/)?(127\.0\.0\.1|localhost):\d+$/);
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

async function uploadArchive(operation, bytes, uid) {
  const task = uploadBytesResumable(
    ref(clientStorage, operation.storageObjectPath),
    new Blob([bytes], { type: "application/zip" }),
    {
      contentType: "application/zip",
      customMetadata: { operatorUid: uid, operationId: operation.operationId }
    }
  );
  await new Promise((resolve, reject) => task.on("state_changed", undefined, reject, resolve));
}

async function fixtureArchive() {
  const documents = Array.from({ length: 5 }, (_, index) => ({
    id: `document-large-${index}`,
    bytes: randomBytes(18 * 1024 * 1024),
    resourceRef: `embedded:document-large-${index}`
  }));
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.people = Array.from({ length: 101 }, (_, index) => ({
    id: `person-large-${String(index).padStart(3, "0")}`,
    firstName: `Prénom fictif ${index}`,
    lastName: "Archive volumineuse"
  }));
  collections.documents = documents.map(({ id, bytes }) => ({
    id,
    title: "Document fictif de grande taille",
    fileName: `${id}.bin`,
    fileSize: bytes.length,
    mimeType: "application/octet-stream"
  }));
  const archive = await createBackupArchiveManifest({
    collections,
    assets: documents.map(({ id, bytes, resourceRef }) => ({
      documentId: id,
      pageId: "legacy-page-unassigned",
      photographId: id,
      rendition: "legacy-file",
      resourceRef,
      sizeBytes: bytes.length,
      fileName: `${id}.bin`,
      mimeType: "application/octet-stream"
    })),
    assetBytes: new Map(documents.map(({ bytes, resourceRef }) => [resourceRef, bytes])),
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: true, changeDetected: false, strategy: "restore-storage-emulator-fixture" },
    createdAt: "2026-11-28T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  return { documents, zip: Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })) };
}

test("restauration v6 > 6 Mio via Storage Emulator : auth, tamper, lease, reprise et vérification exacte", async () => {
  requireLocalEmulators();
  assert.ok(AUTHORIZED_EMAILS.split(",").map(value => value.trim().toLowerCase()).includes(EMAIL));

  let user;
  try { user = await adminAuth.getUserByEmail(EMAIL); await adminAuth.deleteUser(user.uid); } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
  }
  await signOutIfNeeded();
  const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  user = credential.user;
  await adminAuth.updateUser(user.uid, { emailVerified: true });
  await adminDb.doc(`users/${user.uid}`).set({ status: "approved", role: "admin", displayName: "Opératrice fictive" });
  await adminDb.doc("settings/access").set({ primaryAdminUid: user.uid });
  await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  const idToken = await clientAuth.currentUser.getIdToken(true);

  const { documents: originalDocuments, zip: archiveBytes } = await fixtureArchive();
  assert.ok(archiveBytes.byteLength > 85 * 1024 * 1024, `fixture ZIP proche de 100 Mio : ${archiveBytes.byteLength}`);
  assert.ok(archiveBytes.byteLength < 100 * 1024 * 1024);
  const archiveDigest = createHash("sha256").update(archiveBytes).digest("hex");

  const firstOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(firstOperation.ok, true, JSON.stringify(firstOperation.payload));
  await uploadArchive(firstOperation.payload, archiveBytes, user.uid);
  const firstPlan = await callFunction("restoreHistoricalArchive", {
    action: "preflight-upload",
    operationId: firstOperation.payload.operationId
  }, idToken);
  assert.equal(firstPlan.ok, true, JSON.stringify(firstPlan.payload));
  assert.equal(firstPlan.payload.archiveSha256, archiveDigest);

  // Un nouvel objet (nouvelle génération) après prévalidation ne peut pas être
  // substitué silencieusement à l’archive confirmée.
  await uploadArchive(firstOperation.payload, Buffer.from(archiveBytes).fill(0, 32, 64), user.uid);
  const tampered = await callFunction("restoreHistoricalArchive", {
    action: "execute",
    operationId: firstPlan.payload.operationId,
    confirmationToken: firstPlan.payload.confirmationToken,
    confirmed: true
  }, idToken);
  assert.equal(tampered.ok, false, "la génération Storage modifiée après prévalidation est refusée");
  assert.equal((await adminDb.collection("people").get()).size, 0, "aucune écriture métier après substitution");
  await callFunction("restoreHistoricalArchive", { action: "cancel", operationId: firstOperation.payload.operationId }, idToken);

  const operation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(operation.ok, true);
  await uploadArchive(operation.payload, archiveBytes, user.uid);
  const plan = await callFunction("restoreHistoricalArchive", {
    action: "preflight-upload",
    operationId: operation.payload.operationId
  }, idToken);
  assert.equal(plan.ok, true, JSON.stringify(plan.payload));
  assert.equal(plan.payload.archiveSha256, archiveDigest);
  assert.ok(plan.payload.integrity.valid);
  assert.equal(plan.payload.completeness.status, "complete");

  const executing = callFunction("restoreHistoricalArchive", {
    action: "execute",
    operationId: plan.payload.operationId,
    confirmationToken: plan.payload.confirmationToken,
    confirmed: true
  }, idToken);
  let lockSnapshot;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    lockSnapshot = await adminDb.doc("settings/maintenance").get();
    if (lockSnapshot.exists) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(lockSnapshot?.exists, "la Function acquiert le verrou avant les écritures");
  await assert.rejects(
    setDoc(doc(clientDb, "tasks", "task-concurrente"), { title: "écriture interdite pendant restauration" }),
    error => /permission-denied|PERMISSION_DENIED/i.test(error.code || "")
  );
  const privilegedDuringRestore = await callFunction("genealogyBusinessCommand", {
    name: "fact.create",
    requestId: "restore-maintenance-test",
    payload: {}
  }, idToken);
  assert.equal(privilegedDuringRestore.ok, false);
  assert.match(JSON.stringify(privilegedDuringRestore.payload), /maintenance/i);

  const interrupted = await executing;
  assert.equal(interrupted.ok, false, JSON.stringify(interrupted.payload));
  assert.match(JSON.stringify(interrupted.payload), /interrompue/i);
  const operationRef = adminDb.doc(`backupRestoreOperations/${plan.payload.operationId}`);
  const interruptedState = (await operationRef.get()).data();
  assert.equal(interruptedState.status, "interrupted");
  assert.equal(interruptedState.restoredCount, 100);
  const interruptedLock = (await adminDb.doc("settings/maintenance").get()).data();
  assert.equal(interruptedLock.state, "interrupted", "le gel demeure après interruption");
  assert.equal(interruptedLock.expiresAt, null, "le gel n’expire pas avec le bail");
  assert.equal(interruptedLock.leaseExpiresAt, null, "le bail d’exécution est libéré");
  await assert.rejects(
    setDoc(doc(clientDb, "tasks", "task-apres-interruption"), { title: "écriture interdite" }),
    error => /permission-denied|PERMISSION_DENIED/i.test(error.code || "")
  );
  assert.equal((await adminDb.collection("people").get()).size, 100, "seul le premier lot confirmé est présent");

  const resumed = await callFunction("restoreHistoricalArchive", {
    action: "resume",
    operationId: plan.payload.operationId
  }, idToken);
  assert.equal(resumed.ok, true, JSON.stringify(resumed.payload));
  assert.equal(resumed.payload.archiveSha256, archiveDigest);
  const restored = await callFunction("restoreHistoricalArchive", {
    action: "execute",
    operationId: plan.payload.operationId,
    confirmationToken: resumed.payload.confirmationToken,
    confirmed: true
  }, idToken);
  assert.equal(restored.ok, true, JSON.stringify(restored.payload));
  assert.equal(restored.payload.status, "succeeded");
  const expectedCount = 101 + originalDocuments.length
    + originalDocuments.reduce((sum, item) => sum + Math.ceil(item.bytes.length / (700 * 1024)), 0);
  assert.equal(restored.payload.restoredCount, expectedCount, "personnes + documents + chunks sont restaurés");
  assert.equal((await operationRef.get()).data().restoredCount, expectedCount, "la reprise ne double-compte pas les lots rejoués");

  const restoredPeople = await adminDb.collection("people").get();
  assert.equal(restoredPeople.size, 101);
  for (const original of originalDocuments) {
    const document = (await adminDb.doc(`documents/${original.id}`).get()).data();
    assert.equal(document.chunkVersion, "restore-" + createHash("sha256").update(original.bytes).digest("hex").slice(0, 20));
    assert.equal(document.chunkCount, Math.ceil(original.bytes.length / (700 * 1024)));
    const restoredParts = [];
    for (let index = 0; index < document.chunkCount; index++) {
      const chunk = (await adminDb.doc(`documentChunks/${documentChunkId(original.id, document.chunkVersion, index)}`).get()).data();
      assert.equal(chunk.index, index);
      restoredParts.push(Buffer.from(chunk.data));
    }
    const restoredDocumentBytes = Buffer.concat(restoredParts);
    assert.equal(restoredDocumentBytes.length, original.bytes.length);
    assert.equal(createHash("sha256").update(restoredDocumentBytes).digest("hex"), createHash("sha256").update(original.bytes).digest("hex"));
  }
  assert.equal((await adminStorage.bucket().file(operation.payload.storageObjectPath).exists())[0], false, "archive GCS temporaire supprimée après vérification");
  const verifiedLock = (await adminDb.doc("settings/maintenance").get()).data();
  assert.equal(verifiedLock.state, "verified", "le gel demeure jusqu’à réouverture humaine");
  assert.equal(verifiedLock.expiresAt, null);
  await assert.rejects(
    setDoc(doc(clientDb, "tasks", "task-apres-succes"), { title: "écriture interdite" }),
    error => /permission-denied|PERMISSION_DENIED/i.test(error.code || "")
  );

});

async function signOutIfNeeded() {
  if (clientAuth.currentUser) await (await import("firebase/auth")).signOut(clientAuth);
}
