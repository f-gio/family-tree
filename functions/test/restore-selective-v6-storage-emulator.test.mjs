import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { getStorage as getAdminStorage } from "firebase-admin/storage";
import { initializeApp, deleteApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from "firebase/auth";
import { connectStorageEmulator, getStorage, ref, uploadBytes } from "firebase/storage";
import JSZip from "jszip";
import { createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES } from "../../js/backup-archive.js";
import { ETAT_A, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, validateArchiveBytes } from "../src/restore-core.js";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const email = `r76-v6-selective-${suffix}@example.test`;
const adminApp = initializeAdmin({ projectId: PROJECT }, `r76-v6-selective-admin-${suffix}`);
const clientApp = initializeApp({
  projectId: PROJECT, apiKey: "local-emulator-only", storageBucket: `${PROJECT}.appspot.com`
}, `r76-v6-selective-client-${suffix}`);
const adminAuth = getAdminAuth(adminApp);
const db = getAdminFirestore(adminApp);
const adminStorage = getAdminStorage(adminApp).bucket(`${PROJECT}.appspot.com`);
const clientAuth = getAuth(clientApp);
connectAuthEmulator(clientAuth, "http://127.0.0.1:9099", { disableWarnings: true });
const storage = getStorage(clientApp);
connectStorageEmulator(storage, "127.0.0.1", 9199);
const operator = { uid: "", email };
const auth = { uid: "", token: { email, email_verified: true } };
let fixtureOwned = false;
let selectiveOperationId = "";
let transferOperationId = "";

after(async () => {
  if (fixtureOwned) {
    const records = buildRestorePhases(await validateArchiveBytes(await buildArchiveBytes())).flatMap(phase => phase.records);
    for (const row of records) await db.doc(`${row.collection}/${row.id}`).delete().catch(() => {});
    await db.collection("documentChunks").where("documentId", "==", "doc")
      .get().then(snapshot => Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    if (selectiveOperationId) {
      await db.doc(`selectiveRestoreJournals/${selectiveOperationId}`).delete().catch(() => {});
      const lock = await db.doc("settings/maintenance").get().catch(() => null);
      if (lock?.exists && lock.data().operationId === selectiveOperationId) {
        await lock.ref.delete().catch(() => {});
      }
    }
    const access = await db.doc("settings/access").get().catch(() => null);
    if (access?.exists && access.data().primaryAdminUid === operator.uid) {
      await access.ref.delete().catch(() => {});
    }
  }
  if (transferOperationId) {
    await db.doc(`backupRestoreOperations/${transferOperationId}`).delete().catch(() => {});
    await adminStorage.file(`backupRestore/${operator.uid}/${transferOperationId}/archive.zip`)
      .delete({ ignoreNotFound: true }).catch(() => {});
  }
  if (operator.uid) await db.doc(`users/${operator.uid}`).delete().catch(() => {});
  await Promise.allSettled([deleteApp(clientApp), deleteAdmin(adminApp)]);
});

async function buildArchiveBytes() {
  const archive = await createBackupArchiveManifest(archiveInput(ETAT_A));
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  return zip.generateAsync({ type: "uint8array" });
}

test("V6 sélectif : transport Storage, plan serveur, écriture vérifiée et réactivation distincte", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  assert.match(process.env.STORAGE_EMULATOR_HOST, /^(?:https?:\/\/)?127\.0\.0\.1:9199$/);

  const credential = await createUserWithEmailAndPassword(clientAuth, email, "Fictif-local-2026!");
  operator.uid = credential.user.uid;
  auth.uid = operator.uid;
  await getAdminAuth(adminApp).updateUser(operator.uid, { emailVerified: true });
  await db.doc(`users/${operator.uid}`).create({ status: "approved", role: "admin" });
  await db.doc("settings/access").create({ primaryAdminUid: operator.uid });
  process.env.RESTORE_OPERATOR_EMAILS = email;

  const fixtureRows = archiveInput(ETAT_A).collections;
  for (const [collection, rows] of Object.entries(fixtureRows)) {
    for (const row of rows) {
      assert.equal((await db.doc(`${collection}/${row.id}`).get()).exists, false,
        `fixture synthétique déjà présente : ${collection}/${row.id}`);
    }
  }
  assert.equal((await db.collection("documentChunks").where("documentId", "==", "doc").get()).empty, true,
    "aucun fragment synthétique préexistant ne doit être touché");
  assert.equal((await db.doc("settings/maintenance").get()).exists, false,
    "aucun gel préexistant ne doit être touché");
  fixtureOwned = true;

  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = async data => restoreHistoricalArchive.run({ data, auth });
  const archiveBytes = Buffer.from(await buildArchiveBytes());
  const upload = await invoke({ action: "start-upload" });
  transferOperationId = upload.operationId;
  await uploadBytes(ref(storage, upload.storageObjectPath), archiveBytes, {
    contentType: "application/zip",
    customMetadata: { operatorUid: operator.uid, operationId: upload.operationId }
  });

  const plan = await invoke({
    action: "preflight-selective-upload", operationId: upload.operationId
  });
  selectiveOperationId = plan.operationId;
  assert.equal(plan.storageSourceOperationId, upload.operationId);
  assert.match(plan.archiveSha256, /^[a-f0-9]{64}$/);
  const page = await invoke({
    action: "get-selective-plan-page", operationId: plan.operationId,
    planSha256: plan.planSha256, offset: 0, limit: 50
  });
  assert.ok(page.categories.totalAnalyzed > 0);
  assert.equal((await db.doc("people/p1").get()).exists, false,
    "le préflight ne doit produire aucune donnée métier");

  const result = await invoke({
    action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true
  });
  assert.equal(result.status, "succeeded");
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada");
  assert.equal((await invoke({ action: "release-status", operationId: plan.operationId })).eligible, true);
  const released = await invoke({
    action: "release-freeze", operationId: plan.operationId, confirmed: true
  });
  assert.equal(released.status, "released");
  assert.equal((await db.doc("settings/maintenance").get()).exists, false);
});
