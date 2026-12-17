import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import JSZip from "jszip";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getFirestore as getClientFirestore, setDoc } from "firebase/firestore";

test("callable locale : interruption, expiration du bail et reprise conservent le gel", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  assert.equal(process.env.STORAGE_EMULATOR_HOST, "127.0.0.1:9199");
  const uid = `r76-${randomUUID()}`;
  const email = "r76-operateur@test-fictif.fr";
  const otherUid = `r76-autre-${randomUUID()}`;
  const otherEmail = "r76-autre@test-fictif.fr";
  process.env.RESTORE_OPERATOR_EMAILS = `${email},${otherEmail}`;
  process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH = "1";
  const app = getApps()[0] || initializeApp({ projectId: "demo-b3b-local" });
  const db = getFirestore(app);
  const client = initializeClient({ projectId: "demo-b3b-local", apiKey: "fictif" }, `r76-client-${uid}`);
  const clientDb = getClientFirestore(client);
  connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, { mockUserToken: { sub: uid, user_id: uid, email } });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  await db.doc("settings/maintenance").delete().catch(() => {});
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks", "selectiveRestoreJournals", "backupRestoreOperations"]) {
    await db.recursiveDelete(db.collection(name));
  }
  const invoke = data => restoreHistoricalArchive.run({ data, auth: { uid, token: { email, email_verified: true } } });
  const invokeOther = data => restoreHistoricalArchive.run({
    data, auth: { uid: otherUid, token: { email: otherEmail, email_verified: true } }
  });
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${otherUid}`).create({ role: "admin", status: "approved" });
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.people = [{ id: `personne-${uid}`, firstName: "Synthétique" }];
  const archive = await createBackupArchiveManifest({
    collections, collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "test-local" },
    createdAt: "2026-12-14T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const archiveBase64 = await zip.generateAsync({ type: "base64" });
  const prepared = await invoke({ action: "preflight", archiveBase64 });
  const operationRef = db.doc(`backupRestoreOperations/${prepared.operationId}`);
  const lockRef = db.doc("settings/maintenance");
  await lockRef.create({
    kind: "backup-restore", operationId: prepared.operationId, state: "running",
    expiresAt: null, leaseToken: "bail-fictif-ancien",
    leaseExpiresAt: Timestamp.fromMillis(Date.now() + 60_000)
  });
  await operationRef.update({ status: "running", leaseToken: "bail-fictif-ancien" });
  await assert.rejects(invoke({ action: "resume", operationId: prepared.operationId, archiveBase64 }), /bail actif/i);
  assert.equal((await lockRef.get()).data().state, "running");
  await lockRef.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
  await assert.rejects(invoke({ action: "resume", operationId: prepared.operationId, archiveBase64 }), /bail actif ou le gel/i);
  assert.equal((await lockRef.get()).data().state, "running", "un verrou incomplet reste gelé");
  await lockRef.update({ acquiredAt: Timestamp.now() });
  await assert.rejects(invokeOther({ action: "resume", operationId: prepared.operationId, archiveBase64 }), /autre identité/i);
  await assert.rejects(invoke({ action: "resume", operationId: prepared.operationId, archiveBase64: Buffer.from("archive-invalide").toString("base64") }));
  assert.equal((await lockRef.get()).data().state, "running", "droits ou archive invalides ne modifient pas le gel");
  assert.equal((await operationRef.get()).data().status, "running");
  const recovered = await invoke({ action: "resume", operationId: prepared.operationId, archiveBase64 });
  assert.notEqual(recovered.confirmationToken, prepared.confirmationToken);
  assert.equal((await lockRef.get()).data().state, "interrupted");
  assert.equal((await lockRef.get()).data().expiresAt, null);
  assert.equal((await operationRef.get()).data().lastErrorCode, "lease-expired-recovered");
  await assert.rejects(invoke({ action: "execute", operationId: prepared.operationId, archiveBase64,
    confirmed: true, confirmationToken: prepared.confirmationToken }), /confirmation/i);
  await assert.rejects(invoke({ action: "execute", operationId: prepared.operationId, archiveBase64,
    confirmed: true, confirmationToken: recovered.confirmationToken }), /interrompue/i);
  let lock = (await lockRef.get()).data();
  assert.equal(lock.state, "interrupted");
  assert.equal(lock.expiresAt, null);
  assert.equal(lock.leaseExpiresAt, null);
  await lockRef.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
  await assert.rejects(setDoc(doc(clientDb, "tasks", `interdite-${uid}`), { label: "Interdit" }),
    error => error.code === "permission-denied");
  const resume = await invoke({ action: "resume", operationId: prepared.operationId, archiveBase64 });
  const result = await invoke({ action: "execute", operationId: prepared.operationId, archiveBase64,
    confirmed: true, confirmationToken: resume.confirmationToken });
  assert.equal(result.status, "succeeded");
  lock = (await lockRef.get()).data();
  assert.equal(lock.state, "verified");
  assert.equal(lock.expiresAt, null);
  assert.equal(lock.leaseExpiresAt, null);
  await lockRef.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
  await assert.rejects(invoke({ action: "execute", operationId: prepared.operationId, archiveBase64,
    confirmed: true, confirmationToken: resume.confirmationToken }), /confirmation|exécutable/i);
  assert.equal((await lockRef.get()).exists, true);
  await assert.rejects(setDoc(doc(clientDb, "tasks", `interdite-${uid}`), { label: "Interdit" }),
    error => error.code === "permission-denied");
  await lockRef.delete();
  await setDoc(doc(clientDb, "tasks", `reouverture-${uid}`), { label: "Réouverture fictive" });
  await deleteClient(client);
});
