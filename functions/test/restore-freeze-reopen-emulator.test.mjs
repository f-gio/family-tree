/* Réouverture humaine du gel : action privileged de la callable locale,
   opérateur autorisé, liée à une opération terminée ou interrompue, refus
   tant qu'un bail est actif, aucun dégel automatique après échec non résolu.
   Émulateur fictif uniquement ; écritures synthétiques. */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import JSZip from "jszip";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Timestamp } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getDoc, getFirestore, setDoc } from "firebase/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { ETAT_A, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const uid = `r76-reopen-${suffix}`;
const email = "r76-reopen@example.test";
const otherUid = `r76-reopen2-${suffix}`;
const otherEmail = "r76-reopen2@example.test";
process.env.RESTORE_OPERATOR_EMAILS = `${email},${otherEmail}`;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-reopen-admin-${suffix}`);
const client = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-reopen-client-${suffix}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
const authOther = { uid: otherUid, token: { email: otherEmail, email_verified: true } };
const clientDb = getFirestore(client);
connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, { mockUserToken: { sub: uid, user_id: uid, email } });
after(async () => {
  await db.doc("settings/maintenance").delete().catch(() => {});
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks", "selectiveRestoreJournals"]) {
    await db.recursiveDelete(db.collection(name));
  }
  await Promise.allSettled([deleteClient(client), deleteAdmin(admin)]);
});

test("réouverture humaine : gel libéré après vérification, refus sous bail actif, aucun dégel automatique", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${otherUid}`).create({ role: "admin", status: "approved" });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = (data, token = auth) => restoreHistoricalArchive.run({ data, auth: token });

  const archiveManifest = await createBackupArchiveManifest(archiveInput(ETAT_A));
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archiveManifest);
  const archiveBase64 = await zip.generateAsync({ type: "base64" });
  const plan = await invoke({ action: "preflight-selective", archiveBase64 });
  const result = await invoke({ action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64 });
  assert.equal(result.status, "succeeded");
  const lockRef = db.doc("settings/maintenance");
  assert.equal((await lockRef.get()).data().state, "verified");

  // Refus : opérateur différent, opération inconnue, confirmation absente.
  await assert.rejects(invoke({ action: "release-freeze", operationId: plan.operationId, confirmed: true }, authOther),
    /inconnue/i);
  await assert.rejects(invoke({ action: "release-freeze", operationId: `00000000-0000-4000-8000-000000000000`, confirmed: true }),
    /inconnue/i);
  await assert.rejects(invoke({ action: "release-freeze", operationId: plan.operationId }), /Confirmation/);

  // Réouverture humaine explicite, tracée, avec motif.
  const released = await invoke({ action: "release-freeze", operationId: plan.operationId,
    confirmed: true, reason: "Qualification locale de la réouverture humaine" });
  assert.equal(released.status, "released");
  assert.equal(released.previousState, "verified");
  assert.equal((await lockRef.get()).exists, false);
  const journal = (await db.collection("selectiveRestoreJournals").doc(plan.operationId).get()).data();
  assert.equal(journal.maintenanceRelease.releasedBy, uid);
  assert.match(journal.maintenanceRelease.reason, /réouverture humaine/);
  await setDoc(doc(clientDb, "tasks", `reouverte-${suffix}`), { label: "Écriture après réouverture" });
  assert.equal((await getDoc(doc(clientDb, `tasks/reouverte-${suffix}`))).exists(), true);

  // Second appel : aucun gel à libérer, réponse idempotente.
  const again = await invoke({ action: "release-freeze", operationId: plan.operationId, confirmed: true });
  assert.equal(again.alreadyReleased, true);

  // R76-B : interruption avec écritures (état non vérifié) → refus ; la
  // reprise exécutée jusqu'à vérification reste la voie de réparation.
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks"]) {
    await db.recursiveDelete(db.collection(name));
  }
  process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP = "1";
  const interruptedPlan = await invoke({ action: "preflight-selective", archiveBase64 });
  await assert.rejects(invoke({ action: "execute-selective", operationId: interruptedPlan.operationId,
    confirmationToken: interruptedPlan.confirmationToken, confirmed: true, archiveBase64 }), /interrompu/i);
  delete process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP;
  const interruptedJournal = (await db.collection("selectiveRestoreJournals").doc(interruptedPlan.operationId).get()).data();
  assert.equal(interruptedJournal.status, "interrupted");
  assert.ok((interruptedJournal.nextGroup ?? 0) > 0, "des écritures existent");
  await lockRef.set({
    kind: "backup-restore", operationId: interruptedPlan.operationId, state: "interrupted",
    expiresAt: null, leaseExpiresAt: null, acquiredAt: Timestamp.now()
  });
  await assert.rejects(invoke({ action: "release-freeze", operationId: interruptedPlan.operationId,
    confirmed: true, reason: "Réparation après interruption" }), /non vérifié|Reprenez/i);
  assert.equal((await lockRef.get()).data().state, "interrupted", "le gel est maintenu sur état non vérifié");

  // R76-B : abandon sans aucune écriture → rouvrable.
  const emptyPlan = await invoke({ action: "preflight-selective", archiveBase64 });
  await invoke({ action: "cancel-selective", operationId: emptyPlan.operationId });
  const emptyJournal = (await db.collection("selectiveRestoreJournals").doc(emptyPlan.operationId).get()).data();
  assert.equal(emptyJournal.nextGroup ?? 0, 0);
  await lockRef.set({
    kind: "backup-restore", operationId: emptyPlan.operationId, state: "interrupted",
    expiresAt: null, leaseExpiresAt: null, acquiredAt: Timestamp.now()
  });
  const abandonedClean = await invoke({ action: "release-freeze", operationId: emptyPlan.operationId,
    confirmed: true, reason: "Abandon sans écriture" });
  assert.equal(abandonedClean.status, "released");
  assert.equal((await lockRef.get()).exists, false);

  // R76-B : abandon avec écritures → refus.
  const writtenPlan = await invoke({ action: "preflight-selective", archiveBase64 });
  const writtenJournal = db.collection("selectiveRestoreJournals").doc(writtenPlan.operationId);
  await writtenJournal.update({ status: "abandoned", nextGroup: 2 });
  await lockRef.set({
    kind: "backup-restore", operationId: writtenPlan.operationId, state: "interrupted",
    expiresAt: null, leaseExpiresAt: null, acquiredAt: Timestamp.now()
  });
  await assert.rejects(invoke({ action: "release-freeze", operationId: writtenPlan.operationId, confirmed: true }),
    /Abandon avec écritures/);
  assert.equal((await lockRef.get()).data().state, "interrupted");

  // R76-B : anomalies non résolues sur une opération historique réussie → refus.
  const anomalyId = `00000000-0000-4000-8000-${suffix.slice(0, 12).padStart(12, "0")}`;
  await db.collection("backupRestoreOperations").doc(anomalyId).create({
    operatorUid: uid, operatorEmail: email, status: "succeeded",
    anomalies: [{ code: "restore-interrupted", at: Timestamp.now() }]
  });
  await lockRef.set({
    kind: "backup-restore", operationId: anomalyId, state: "interrupted",
    expiresAt: null, leaseExpiresAt: null, acquiredAt: Timestamp.now()
  });
  await assert.rejects(invoke({ action: "release-freeze", operationId: anomalyId, confirmed: true }),
    /Anomalies non résolues/);
  assert.equal((await lockRef.get()).exists, true);

  // Historique réussi sans anomalies → rouvrable.
  await lockRef.delete();
  const cleanId = `00000000-0000-4000-8000-${suffix.slice(0, 11).padStart(11, "0")}1`;
  await db.collection("backupRestoreOperations").doc(cleanId).create({
    operatorUid: uid, operatorEmail: email, status: "succeeded", anomalies: []
  });
  const clean = await invoke({ action: "release-freeze", operationId: cleanId, confirmed: true });
  assert.equal(clean.status, "released");

  // Bail actif : refus même pour une opération éligible.
  await lockRef.set({
    kind: "backup-restore", operationId: cleanId, state: "running",
    expiresAt: null, leaseExpiresAt: Timestamp.fromMillis(Date.now() + 60_000), leaseToken: "bail-fictif"
  });
  await assert.rejects(invoke({ action: "release-freeze", operationId: cleanId, confirmed: true }),
    /bail/i);
  assert.equal((await lockRef.get()).exists, true);
});
