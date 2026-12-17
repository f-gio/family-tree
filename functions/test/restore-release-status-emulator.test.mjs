import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Timestamp } from "firebase-admin/firestore";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const uid = `r76-release-status-${suffix}`;
const email = "r76-release-status@example.test";
const otherUid = `r76-release-status-other-${suffix}`;
const otherEmail = "r76-release-status-other@example.test";
const operationId = randomUUID();
process.env.RESTORE_OPERATOR_EMAILS = `${email},${otherEmail}`;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-release-status-admin-${suffix}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
after(async () => {
  await db.collection("backupRestoreOperations").doc(operationId).delete().catch(() => {});
  const lock = await db.doc("settings/maintenance").get().catch(() => null);
  if (lock?.exists && lock.data().operationId === operationId) await lock.ref.delete().catch(() => {});
  await db.doc(`users/${uid}`).delete().catch(() => {});
  await db.doc(`users/${otherUid}`).delete().catch(() => {});
  await Promise.allSettled([deleteAdmin(admin)]);
});

test("release-status read-only et release-freeze transactionnel : course anomalie/bail/droits", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${otherUid}`).create({ role: "admin", status: "approved" });
  const operationRef = db.collection("backupRestoreOperations").doc(operationId);
  const lockRef = db.doc("settings/maintenance");
  await operationRef.create({
    operatorUid: uid, operatorEmail: email, status: "succeeded",
    restoredCount: 4, anomalies: []
  });
  await lockRef.create({
    kind: "backup-restore", operationId, state: "verified",
    expiresAt: null, leaseExpiresAt: null
  });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = (data, token = auth) => restoreHistoricalArchive.run({ data, auth: token });
  const otherAuth = { uid: otherUid, token: { email: otherEmail, email_verified: true } };

  const activeStatus = await invoke({ action: "active-release-status" });
  assert.equal(activeStatus.active, true);
  assert.equal(activeStatus.operationId, operationId);
  assert.equal(activeStatus.eligible, true);
  await assert.rejects(invoke({ action: "active-release-status" }, otherAuth), /inconnue/i,
    "le verrou d'un autre opérateur ne révèle pas son identifiant");
  const statusBefore = await invoke({ action: "release-status", operationId });
  assert.equal(statusBefore.eligible, true);
  assert.equal(statusBefore.writesObserved, true);
  assert.equal(statusBefore.unresolvedAnomalyCount, 0);
  const untouched = await operationRef.get();
  assert.equal(untouched.data().maintenanceRelease, undefined, "consultation sans écriture métier");
  await assert.rejects(invoke({ action: "release-status", operationId }, otherAuth), /inconnue/i,
    "la consultation d’un autre opérateur ne révèle pas son opération");
  await assert.rejects(invoke({
    action: "release-status", operationId: randomUUID()
  }, otherAuth), /inconnue/i, "même refus pour une opération absente et une opération étrangère");

  // Course consultation → anomalie : l'action relit l'opération dans sa transaction.
  await operationRef.update({ anomalies: [{ code: "synthetic-unresolved", at: Timestamp.now() }] });
  const statusWithAnomaly = await invoke({ action: "release-status", operationId });
  assert.equal(statusWithAnomaly.eligible, false);
  assert.deepEqual(statusWithAnomaly.reasonCodes, ["unresolved-anomalies"]);
  await assert.rejects(invoke({ action: "release-freeze", operationId, confirmed: true }),
    /Anomalies non résolues/i);
  assert.equal((await lockRef.get()).exists, true);

  // Course consultation → bail actif : éligibilité UI périmée ne libère pas le gel.
  await operationRef.update({ anomalies: [] });
  assert.equal((await invoke({ action: "release-status", operationId })).eligible, true);
  await lockRef.update({
    state: "running", leaseExpiresAt: Timestamp.fromMillis(Date.now() + 60_000), leaseToken: "synthetic-lease"
  });
  const statusWithLease = await invoke({ action: "release-status", operationId });
  assert.equal(statusWithLease.eligible, false);
  assert.ok(statusWithLease.reasonCodes.includes("active-lease"));
  await assert.rejects(invoke({ action: "release-freeze", operationId, confirmed: true }), /bail/i);
  assert.equal((await lockRef.get()).exists, true);

  // Les droits sont aussi relus dans la transaction d'action.
  await lockRef.update({ state: "verified", leaseExpiresAt: null });
  await db.doc(`users/${uid}`).update({ status: "disabled" });
  const { releaseFreezeTestHooks } = await import("../src/index.js");
  await assert.rejects(releaseFreezeTestHooks.releaseMaintenanceFreeze({
    request: { data: { operationId, confirmed: true }, auth },
    operator: { uid, email }
  }), /droits administrateur/i);
  assert.equal((await lockRef.get()).exists, true);
  await db.doc(`users/${uid}`).update({ status: "approved" });

  const released = await invoke({ action: "release-freeze", operationId, confirmed: true });
  assert.equal(released.status, "released");
  assert.equal((await lockRef.get()).exists, false);
  assert.deepEqual(await invoke({ action: "active-release-status" }), { active: false });
  assert.equal((await operationRef.get()).data().maintenanceRelease.releasedBy, uid);

  // Deux réactivations simultanées : la transaction doit produire un seul
  // dégel, tandis que le rejeu concurrent reste idempotent.
  const concurrentOperationId = randomUUID();
  const concurrentOperationRef = db.collection("backupRestoreOperations").doc(concurrentOperationId);
  await concurrentOperationRef.create({
    operatorUid: uid, operatorEmail: email, status: "succeeded",
    restoredCount: 2, anomalies: []
  });
  await lockRef.create({
    kind: "backup-restore", operationId: concurrentOperationId, state: "verified",
    expiresAt: null, leaseExpiresAt: null
  });
  const concurrentResults = await Promise.all([
    invoke({ action: "release-freeze", operationId: concurrentOperationId, confirmed: true }),
    invoke({ action: "release-freeze", operationId: concurrentOperationId, confirmed: true })
  ]);
  assert.deepEqual(concurrentResults.map(result => result.status), ["released", "released"]);
  assert.equal(concurrentResults.filter(result => result.alreadyReleased === true).length, 1,
    "une seule transaction libère le gel; l’autre constate l’état déjà libéré");
  assert.equal((await lockRef.get()).exists, false, "le gel est libéré une seule fois");
  assert.equal((await concurrentOperationRef.get()).data().maintenanceRelease.releasedBy, uid);
  await concurrentOperationRef.delete();
});
