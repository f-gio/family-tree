import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getFirestore as getClientFirestore, setDoc } from "firebase/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";

test("arrêt brutal réel après lot confirmé : gel conservé et bail expiré récupérable", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  assert.equal(new URL(process.env.STORAGE_EMULATOR_HOST).hostname, "127.0.0.1");
  assert.equal(new URL(process.env.STORAGE_EMULATOR_HOST).port, "9199");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const uid = `r76-crash-${randomUUID()}`;
  const email = "r76-crash@example.test";
  process.env.RESTORE_OPERATOR_EMAILS = email;
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-crash-parent-${uid}`);
  const db = getFirestore(app);
  const maintenanceRef = db.doc("settings/maintenance");
  assert.equal((await maintenanceRef.get()).exists, false,
    "le scénario refuse de démarrer si un gel préexistant est présent");
  const client = initializeClient({ projectId: "demo-b3b-local", apiKey: "fictif" }, `r76-crash-client-${uid}`);
  const clientDb = getClientFirestore(client);
  connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, {
    mockUserToken: { sub: uid, user_id: uid, email }
  });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const auth = { uid, token: { email, email_verified: true } };
  const call = data => restoreHistoricalArchive.run({ data, auth });
  let child;
  let unsubscribe;
  let operationId = "";
  const syntheticPersonPath = `people/crash-person-${uid}`;
  const syntheticDeniedTaskPath = `tasks/refus-${uid}`;
  try {
    await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    collections.people = [{ id: `crash-person-${uid}`, firstName: "Fictif" }];
    const archive = await createBackupArchiveManifest({
      collections, collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
      capture: { consistent: false, changeDetected: false, strategy: "test-crash-local" }
    });
    const zip = new JSZip();
    addBackupEntriesToZip(zip, archive);
    const archiveBase64 = await zip.generateAsync({ type: "base64" });
    const plan = await call({ action: "preflight", archiveBase64 });
    operationId = plan.operationId;
    const operationRef = db.doc(`backupRestoreOperations/${plan.operationId}`);
    child = fork(fileURLToPath(new URL("./restore-crash-child.mjs", import.meta.url)), [], {
      env: { ...process.env, RESTORE_EMULATOR_PAUSE_AFTER_BATCH_MS: "10000" },
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    let childOutput = "";
    child.stdout?.on("data", chunk => { childOutput += chunk; });
    child.stderr?.on("data", chunk => { childOutput += chunk; });
    child.send({ data: { action: "execute", operationId: plan.operationId, archiveBase64,
      confirmationToken: plan.confirmationToken, confirmed: true }, auth });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Lot confirmé non observé avant délai. Sortie enfant : ${childOutput.slice(-2000)}`)), 30000);
      unsubscribe = operationRef.onSnapshot(snapshot => {
        if (snapshot.data()?.status === "running" && snapshot.data()?.completedBatches === 1) {
          clearTimeout(timer);
          resolve();
        }
      }, error => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error(`Processus arrêté avant observation du lot. Sortie enfant : ${childOutput.slice(-2000)}`)); });
    });
    unsubscribe();
    unsubscribe = null;
    const exited = once(child, "exit");
    assert.equal(child.kill(), true);
    await exited;
    child = null;
    const lockRef = maintenanceRef;
    const lock = (await lockRef.get()).data();
    assert.equal(lock.expiresAt, null);
    assert.equal(lock.state, "running");
    assert.equal((await operationRef.get()).data().status, "running");
    await lockRef.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
    await assert.rejects(setDoc(doc(clientDb, "tasks", `refus-${uid}`), { label: "Tentative fictive" }),
      error => error.code === "permission-denied");
    const resume = await call({ action: "resume", operationId: plan.operationId, archiveBase64 });
    assert.equal(resume.status, "interrupted");
    assert.equal((await lockRef.get()).data().expiresAt, null);
    const result = await call({ action: "execute", operationId: plan.operationId, archiveBase64,
      confirmationToken: resume.confirmationToken, confirmed: true });
    assert.equal(result.status, "succeeded");
    assert.equal((await lockRef.get()).data().state, "verified");
    assert.equal((await db.doc(`people/crash-person-${uid}`).get()).data().firstName, "Fictif");
  } finally {
    unsubscribe?.();
    if (child) child.kill();
    const lock = await maintenanceRef.get().catch(() => null);
    if (lock?.exists && lock.data()?.operationId === operationId) await maintenanceRef.delete();
    if (operationId) await db.doc(`backupRestoreOperations/${operationId}`).delete().catch(() => {});
    await db.doc(syntheticPersonPath).delete().catch(() => {});
    await db.doc(syntheticDeniedTaskPath).delete().catch(() => {});
    await db.doc(`users/${uid}`).delete().catch(() => {});
    await deleteClient(client);
    await deleteApp(app);
  }
});
