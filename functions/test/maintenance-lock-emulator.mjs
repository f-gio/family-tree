import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { Timestamp, getFirestore } from "firebase-admin/firestore";
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } from "firebase/auth";
import { getFirestore as getClientFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, initializeFirestore } from "firebase/firestore";

const projectId = "demo-b3b-local";
assert.equal(process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT, projectId,
  "projet fictif de l’émulateur exigé");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "émulateur Firestore requis");
assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, "émulateur Auth requis");
process.env.FUNCTIONS_EMULATOR = "true";
const { genealogyBusinessCommand } = await import("../src/index.js");

const suffix = randomUUID().replaceAll("-", "");
const adminApp = initializeAdminApp({ projectId }, `maintenance-admin-${suffix}`);
const adminDb = getFirestore(adminApp);
const adminAuth = getAdminAuth(adminApp);
const clientApp = initializeClientApp({ apiKey: "local-emulator-only", projectId }, `maintenance-client-${suffix}`);
const auth = getAuth(clientApp);
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST.replace(/^https?:\/\//, "");
connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST.replace(/^https?:\/\//, "");
const [firestoreHostname, firestorePort] = firestoreHost.split(":");
const clientDb = initializeFirestore(clientApp, { experimentalForceLongPolling: true });
connectFirestoreEmulator(clientDb, firestoreHostname, Number(firestorePort));

const email = `maintenance-${suffix}@test-fictif.fr`;
const password = "mot-de-passe-fictif-123";
let uid;
const taskId = `maintenance-task-${suffix}`;
const personId = `maintenance-person-${suffix}`;
const familyId = `maintenance-family-${suffix}`;

try {
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  uid = credential.user.uid;
  await adminDb.doc(`settings/access`).set({ primaryAdminUid: uid });
  await adminDb.doc(`users/${uid}`).set({
    email, displayName: "Admin fictif", photo: "", role: "admin", status: "approved"
  });

  const taskRef = doc(clientDb, "tasks", taskId);
  const personRef = doc(clientDb, "people", personId);
  const familyRef = doc(clientDb, "families", familyId);
  await setDoc(taskRef, { label: "Écriture de contrôle" });
  await adminDb.doc(`people/${personId}`).set({ firstName: "Avant", lastName: "Test" });
  await adminDb.doc(`families/${familyId}`).set({
    partnerIds: [`parent-${suffix}`], childIds: [], relationType: "unknown"
  });
  await updateDoc(personRef, { firstName: "Contrôle préalable" });
  await updateDoc(familyRef, { relationType: "marriage" });
  await adminDb.doc(`people/${personId}`).update({ firstName: "Avant" });
  await adminDb.doc(`families/${familyId}`).update({ relationType: "unknown" });
  await assert.rejects(
    setDoc(doc(clientDb, "settings", "maintenance"), { kind: "backup-restore" }),
    error => /permission-denied/i.test(error.code || "")
  );

  const lockRef = adminDb.doc("settings/maintenance");
  await lockRef.set({
    kind: "backup-restore",
    operationId: `manual-maintenance-${suffix}`,
    leaseToken: suffix,
    acquiredAt: Timestamp.now(),
    expiresAt: Timestamp.fromMillis(Date.now() + 180_000)
  });

  await assert.rejects(
    updateDoc(taskRef, { label: "Ancienne session encore ouverte" }),
    error => /permission-denied/i.test(error.code || "")
  );
  await assert.rejects(
    updateDoc(personRef, { firstName: "Ancienne session personne" }),
    error => /permission-denied/i.test(error.code || "")
  );
  await assert.rejects(
    updateDoc(familyRef, { relationType: "marriage" }),
    error => /permission-denied/i.test(error.code || "")
  );
  await assert.rejects(
    genealogyBusinessCommand.run({
      data: {
        name: "person.edit-session",
        requestId: `maintenance-request-${suffix}`,
        payload: {}
      },
      auth: { uid, token: { email } }
    }),
    error => error.code === "unavailable"
  );

  await lockRef.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
  await updateDoc(taskRef, { label: "Le bail expiré rouvre les écritures" });
  await assert.rejects(
    genealogyBusinessCommand.run({
      data: {
        name: "person.edit-session",
        requestId: `expired-request-${suffix}`,
        payload: {}
      },
      auth: { uid, token: { email } }
    }),
    error => error.code === "invalid-argument"
  );
  console.log("Verrou maintenance émulateur : Firestore direct et callable bloqués sous bail actif; reprise après expiration vérifiée.");
} finally {
  await adminDb.doc("settings/maintenance").delete().catch(() => {});
  await adminDb.doc(`tasks/${taskId}`).delete().catch(() => {});
  await adminDb.doc(`people/${personId}`).delete().catch(() => {});
  await adminDb.doc(`families/${familyId}`).delete().catch(() => {});
  if (uid) {
    await adminDb.doc(`users/${uid}`).delete().catch(() => {});
    await adminDb.doc("settings/access").delete().catch(() => {});
    await adminAuth.deleteUser(uid).catch(() => {});
  }
  await deleteClientApp(clientApp);
  await deleteAdminApp(adminApp);
}
