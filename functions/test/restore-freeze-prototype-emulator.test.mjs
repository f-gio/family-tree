import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Timestamp } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, disableNetwork, doc, enableNetwork, getDoc, getFirestore, setDoc, updateDoc } from "firebase/firestore";

test("prototype : gel sans expiration distinct du bail, Rules et reprise humaine simulées", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const suffix = randomUUID();
  const uid = `r76-${suffix}`;
  const admin = initializeAdmin({ projectId: "demo-b3b-local" }, `r76-freeze-admin-${suffix}`);
  const client = initializeClient({ projectId: "demo-b3b-local", apiKey: "fictif" }, `r76-freeze-client-${suffix}`);
  const db = getAdminFirestore(admin);
  const clientDb = getFirestore(client);
  connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, {
    mockUserToken: { sub: uid, user_id: uid, email: `${uid}@test-fictif.fr` }
  });
  const lock = db.doc("settings/maintenance");
  const task = doc(clientDb, "tasks", `r76-${suffix}`);
  const adminOnlyTask = db.doc(`tasks/r76-admin-bypass-${suffix}`);
  try {
    assert.equal((await lock.get()).exists, false, "émulateur isolé requis");
    await db.doc(`users/${uid}`).create({ status: "approved", role: "member" });
    await setDoc(task, { label: "Avant le gel" });
    await disableNetwork(clientDb);
    const queuedWrite = updateDoc(task, { label: "Écriture cliente mise en attente hors ligne" });
    await lock.create({
      kind: "backup-restore", operationId: `r76-${suffix}`,
      expiresAt: null, leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000)
    });
    await enableNetwork(clientDb);
    await assert.rejects(queuedWrite, error => error.code === "permission-denied",
      "une écriture mise en attente est revalidée contre les Rules actuelles au retour réseau");
    assert.equal((await getDoc(task)).data().label, "Avant le gel");
    await adminOnlyTask.create({ label: "Écriture Admin synthétique pendant gel" });
    assert.equal((await adminOnlyTask.get()).data().label, "Écriture Admin synthétique pendant gel",
      "l’Admin SDK contourne les Rules : ses writers doivent vérifier le gel dans leur propre code");
    await assert.rejects(updateDoc(task, { label: "Bail expiré" }), error => error.code === "permission-denied");
    await lock.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() + 60_000), leaseToken: "reprise-fictive" });
    await assert.rejects(updateDoc(task, { label: "Bail repris" }), error => error.code === "permission-denied");
    await lock.update({ leaseExpiresAt: Timestamp.fromMillis(Date.now() - 60_000), state: "interrupted" });
    await assert.rejects(updateDoc(task, { label: "Après interruption" }), error => error.code === "permission-denied");
    await lock.delete();
    await updateDoc(task, { label: "Réouverture humaine simulée" });
    assert.equal((await getDoc(task)).data().label, "Réouverture humaine simulée");
  } finally {
    const lockState = await lock.get().catch(() => null);
    if (lockState?.exists && lockState.data()?.operationId === `r76-${suffix}`) await lock.delete();
    await Promise.all([
      db.doc(`tasks/r76-${suffix}`).delete().catch(() => {}),
      adminOnlyTask.delete().catch(() => {}),
      db.doc(`users/${uid}`).delete().catch(() => {})
    ]);
    await deleteClient(client);
    await deleteAdmin(admin);
  }
});
