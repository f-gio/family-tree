/* Banc du mode sélectif raccordé : callable locale, Firestore fictif avec Rules,
   droits allowlist, confirmation unique, journal, reprise, gel partagé.
   Données intégralement synthétiques (corpus A/B), destination = projet
   fictif ; émulateur arrêté ensuite. */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import JSZip from "jszip";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getDoc, getFirestore, setDoc } from "firebase/firestore";
import { createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES } from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, validateArchiveBytes } from "../src/restore-core.js";

const PROJECT = "demo-b3b-local";
const uid = `r76-sel-${randomUUID()}`;
const email = "r76-selectif@example.test";
const otherUid = `r76-autre-${randomUUID()}`;
const otherEmail = "r76-selectif-autre@example.test";
const noAllowUid = `r76-hors-${randomUUID()}`;
const noAllowEmail = "r76-selectif-hors-liste@example.test";

process.env.RESTORE_OPERATOR_EMAILS = `${email},${otherEmail}`;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-sel-admin-${uid}`);
const client = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-sel-client-${uid}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
const authOther = { uid: otherUid, token: { email: otherEmail, email_verified: true } };
const clientDb = getFirestore(client);
connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, { mockUserToken: { sub: uid, user_id: uid, email } });
after(async () => { await Promise.allSettled([deleteClient(client), deleteAdmin(admin)]); });

async function archiveBase64(state) {
  const archive = await createBackupArchiveManifest(archiveInput(state));
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const bytes = await zip.generateAsync({ type: "uint8array" });
  assert.equal((await validateArchiveBytes(bytes)).archive.integrity.valid, true);
  return Buffer.from(bytes).toString("base64");
}

async function loadSelectiveRuntime() {
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = (data, token = auth) => restoreHistoricalArchive.run({ data, auth: token });
  return { invoke };
}

async function clearFixture() {
  await db.recursiveDelete(db.collection("selectiveRestoreJournals"));
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks"]) {
    await db.recursiveDelete(db.collection(name));
  }
  await db.doc("settings/maintenance").delete().catch(() => {});
}

async function writeFixtureB() {
  const validated = await validateArchiveBytes(Buffer.from((await archiveBase64(ETAT_B)).split("").reverse().join(""), "base64"));
  throw new Error("inutilisé");
}

test("mode sélectif raccordé : corpus A vers B, droits, confirmation, journal, reprise et abandon", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${otherUid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${noAllowUid}`).create({ role: "admin", status: "approved" });
  // Destination = état B (fixture Admin, données synthétiques).
  const bValidated = await validateArchiveBytes(Buffer.from(await archiveBase64(ETAT_B), "base64"));
  const bRows = buildRestorePhases(bValidated).flatMap(phase => phase.records);
  let batch = db.batch();
  bRows.forEach((row, index) => {
    if (index && index % 400 === 0) { batch = db.batch(); }
    batch.create(db.collection(row.collection).doc(row.id), row.data);
  });
  await batch.commit();

  const { invoke } = await loadSelectiveRuntime();
  const base64 = await archiveBase64(ETAT_A);

  // Droits : un compte admin hors allowlist est refusé avant tout gel.
  await assert.rejects(invoke({ action: "preflight-selective", archiveBase64: base64 },
    { uid: noAllowUid, token: { email: noAllowEmail, email_verified: true } }), /autorisation/i);
  assert.equal((await db.doc("settings/maintenance").get()).exists, false);

  const plan = await invoke({ action: "preflight-selective", archiveBase64: base64 });
  assert.equal(plan.counts.create, 1);
  assert.equal(plan.counts["preserve-divergent"], 2);
  assert.equal(plan.counts.blocked, 2);
  assert.equal(plan.blocked[0].path, "tasks/tache");
  assert.deepEqual(plan.blocked[0].blockedBy, ["people/p1"]);
  assert.match(plan.blocked[1].path, /^documentChunks\/doc_restore-/);
  assert.deepEqual(plan.blocked[1].blockedBy, ["documents/doc"]);
  assert.ok(plan.counts["skip-identical"] >= 15);

  const result = await invoke({ action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64: base64 });
  assert.equal(result.status, "succeeded");
  assert.equal((await getDoc(doc(clientDb, "people/p4"))).data().firstName, "Noé");
  assert.equal((await getDoc(doc(clientDb, "people/p1"))).data().firstName, "Ada modifiée");
  assert.equal((await getDoc(doc(clientDb, "documents/doc"))).data().title, "Document divergent");
  assert.equal((await getDoc(doc(clientDb, "tasks/tache"))).exists(), false);
  assert.equal((await getDoc(doc(clientDb, "people/ajout-b"))).exists(), true);
  assert.equal((await getDoc(doc(clientDb, "tasks/ajout-tache-b"))).exists(), true);
  const journal = (await db.collection("selectiveRestoreJournals").doc(plan.operationId).get()).data();
  assert.equal(journal.status, "verified");
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified");
  await assert.rejects(invoke({ action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64: base64 }), /non exécutable|Confirmation/);
  await assert.rejects(setDoc(doc(clientDb, "tasks", `gel-apres-${uid}`), { label: "Interdit" }),
    error => error.code === "permission-denied");
});

test("mode sélectif : interruption injectée, écriture refusée sous gel, reprise, abandon", async () => {
  await clearFixture();
  const { invoke } = await loadSelectiveRuntime();
  const base64 = await archiveBase64(ETAT_A);
  const plan = await invoke({ action: "preflight-selective", archiveBase64: base64 });
  process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP = "1";
  await assert.rejects(invoke({ action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64: base64 }), /interrompu/i);
  delete process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP;
  const lock = (await db.doc("settings/maintenance").get()).data();
  assert.equal(lock.state, "interrupted");
  assert.equal(lock.expiresAt, null);
  await assert.rejects(setDoc(doc(clientDb, "tasks", `gel-interrompu-${uid}`), { label: "Interdit" }),
    error => error.code === "permission-denied");
  const resume = await invoke({ action: "resume-selective", operationId: plan.operationId });
  assert.ok(resume.confirmationToken);
  const resumed = await invoke({ action: "execute-selective", operationId: plan.operationId,
    confirmationToken: resume.confirmationToken, confirmed: true, archiveBase64: base64 });
  assert.equal(resumed.status, "succeeded");
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified");

  const abandon = await invoke({ action: "preflight-selective", archiveBase64: base64 });
  const cancelled = await invoke({ action: "cancel-selective", operationId: abandon.operationId });
  assert.equal(cancelled.status, "abandoned");
  const journal = (await db.collection("selectiveRestoreJournals").doc(abandon.operationId).get()).data();
  assert.equal(journal.status, "abandoned");
  await assert.rejects(setDoc(doc(clientDb, "tasks", `gel-apres-abandon-${uid}`), { label: "Interdit" }),
    error => error.code === "permission-denied");
  await db.doc("settings/maintenance").delete();
  await setDoc(doc(clientDb, "tasks", `reouverture-${uid}`), { label: "Réouverture fictive" });
  assert.equal((await getDoc(doc(clientDb, `tasks/reouverture-${uid}`))).exists(), true);
});

after(async () => { await clearFixture(); });
