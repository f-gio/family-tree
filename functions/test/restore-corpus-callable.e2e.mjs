import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp, deleteApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, signInWithEmailAndPassword } from "firebase/auth";
import { connectStorageEmulator, getStorage, ref, uploadBytes } from "firebase/storage";
import JSZip from "jszip";
import { createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { archiveInput, ORIGINAL_BYTES } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { documentChunkId } from "../src/restore-core.js";

const projectId = "demo-b3b-local";
const name = `r76-callable-${randomUUID()}`;
const admin = initializeAdmin({ projectId }, name);
const client = initializeApp({ projectId, apiKey: "local-emulator-only", storageBucket: `${projectId}.appspot.com` }, name);
const auth = getAuth(client);
connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
const storage = getStorage(client);
connectStorageEmulator(storage, "127.0.0.1", 9199);
const db = getAdminFirestore(admin);
after(async () => { await Promise.allSettled([deleteApp(client), deleteAdmin(admin)]); });

test("callable locale : corpus A, fragments et références destination", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  assert.match(process.env.STORAGE_EMULATOR_HOST || "", /^(?:http:\/\/)?127\.0\.0\.1:9199$/);
  const email = "r76-corpus-operateur@example.test";
  const password = "Fictif-local-2026!";
  assert.ok((process.env.RESTORE_OPERATOR_EMAILS || "").split(",").includes(email));
  const user = (await createUserWithEmailAndPassword(auth, email, password)).user;
  await getAdminAuth(admin).updateUser(user.uid, { emailVerified: true });
  await db.doc(`users/${user.uid}`).create({ status: "approved", role: "admin" });
  await db.doc("settings/access").create({ primaryAdminUid: user.uid });
  await signInWithEmailAndPassword(auth, email, password);
  const token = await auth.currentUser.getIdToken(true);
  const call = async data => {
    const response = await fetch(`http://127.0.0.1:5001/${projectId}/us-central1/restoreHistoricalArchive`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ data })
    });
    const payload = await response.json();
    assert.equal(response.ok, true, JSON.stringify(payload));
    return payload.result;
  };
  const archive = await createBackupArchiveManifest(archiveInput());
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const upload = await call({ action: "start-upload" });
  await uploadBytes(ref(storage, upload.storageObjectPath), bytes, {
    contentType: "application/zip",
    customMetadata: { operatorUid: user.uid, operationId: upload.operationId }
  });
  const plan = await call({ action: "preflight-upload", operationId: upload.operationId });
  const result = await call({ action: "execute", operationId: plan.operationId, confirmationToken: plan.confirmationToken, confirmed: true });
  assert.equal(result.status, "succeeded");
  assert.equal((await db.doc("documentPersonMentions/mention").get()).data().personId, "p1");
  const doc = (await db.doc("documents/doc").get()).data();
  const chunk = (await db.doc(`documentChunks/${documentChunkId("doc", doc.chunkVersion, 0)}`).get()).data();
  assert.equal(createHash("sha256").update(chunk.data).digest("hex"), createHash("sha256").update(ORIGINAL_BYTES).digest("hex"));
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified");
});
