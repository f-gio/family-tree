import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { after, test } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword } from "firebase/auth";
import { getStorage, connectStorageEmulator, ref, uploadBytesResumable } from "firebase/storage";
import { getFirestore, connectFirestoreEmulator, doc, setDoc, collection } from "firebase/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import JSZip from "jszip";
import { documentChunkId } from "../src/restore-core.js";

const PROJECT_ID = "demo-b3b-local";
const HOST = "127.0.0.1";
const EMAIL = "r76-storage-boundary@example.test";
const PASSWORD = "Local-Test-Password-Only-9347";
const UID = `r76-storage-boundary-${randomUUID()}`;
const TARGET_BYTES = 250 * 1024 * 1024;
const APP_NAME = `restore-storage-boundary-${randomUUID()}`;
const adminApp = initializeAdmin({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.appspot.com` }, `${APP_NAME}-admin`);
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp);
const clientApp = initializeApp({
  apiKey: "local-emulator-only", projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`, appId: `1:${PROJECT_ID}:web:restore-storage-boundary`
}, `${APP_NAME}-client`);
const clientAuth = getAuth(clientApp);
const storage = getStorage(clientApp);
connectAuthEmulator(clientAuth, `http://${HOST}:9099`, { disableWarnings: true });
connectStorageEmulator(storage, HOST, 9199);
const clientDb = getFirestore(clientApp);
connectFirestoreEmulator(clientDb, HOST, 8080);
const sha256 = value => createHash("sha256").update(value).digest("hex");
let overflowOperationId;

after(async () => {
  if (overflowOperationId) {
    const snapshot = await adminDb.collection("backupRestoreOperations").doc(overflowOperationId).get().catch(() => null);
    if (snapshot?.exists) {
      await adminDb.recursiveDelete(snapshot.ref).catch(() => {});
    }
  }
  await adminDb.doc(`users/${UID}`).delete().catch(() => {});
  await adminAuth.deleteUser(UID).catch(() => {});
  await Promise.allSettled([deleteApp(clientApp), deleteAdmin(adminApp)]);
});

function requireLocalEmulators() {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT_ID);
  for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "STORAGE_EMULATOR_HOST"]) {
    assert.match(process.env[name] || "", /^(?:https?:\/\/)?127\.0\.0\.1:\d+$/);
  }
}

async function callFunction(name, data, idToken) {
  const response = await fetch(`http://${HOST}:5001/${PROJECT_ID}/us-central1/${name}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(idToken ? { authorization: `Bearer ${idToken}` } : {})
    },
    body: JSON.stringify({ data }),
    // Les préflights 250 Mio dépassent la limite par défaut d'undici (300 s).
    signal: AbortSignal.timeout(900_000)
  });
  const payload = await response.json();
  return { ok: response.ok, payload: payload.result || payload };
}

async function createExactV6Archive() {
  const lengths = Array.from({ length: 13 }, () => 18 * 1024 * 1024).concat(1);
  let archiveBytes;

  for (let attempt = 0; attempt < 4; attempt++) {
    const documents = lengths.map((length, index) => ({
      id: `document-boundary-${index}`,
      bytes: randomBytes(length),
      resourceRef: `embedded:document-boundary-${index}`
    }));
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    collections.people = Array.from({ length: 2 }, (_, index) => ({
      id: `person-boundary-${index}`, firstName: `Synthétique ${index}`, lastName: "R76"
    }));
    collections.documents = documents.map(({ id, bytes }) => ({
      id, title: "Document synthétique de frontière",
      fileName: `${id}.bin`, fileSize: bytes.length, mimeType: "application/octet-stream"
    }));
    const manifest = await createBackupArchiveManifest({
      collections,
      assets: documents.map(({ id, bytes, resourceRef }) => ({
        documentId: id, pageId: "legacy-page-unassigned", photographId: id,
        rendition: "legacy-file", resourceRef, sizeBytes: bytes.length,
        fileName: `${id}.bin`, mimeType: "application/octet-stream"
      })),
      assetBytes: new Map(documents.map(({ bytes, resourceRef }) => [resourceRef, bytes])),
      collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
      capture: { consistent: true, changeDetected: false, strategy: "r76-storage-boundary-synthetic" },
      createdAt: "2026-12-17T00:00:00.000Z"
    });
    const zip = new JSZip();
    addBackupEntriesToZip(zip, manifest);
    archiveBytes = Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "STORE" }));
    if (archiveBytes.length === TARGET_BYTES) break;
    lengths[lengths.length - 1] += TARGET_BYTES - archiveBytes.length;
    assert.ok(lengths.at(-1) > 0 && lengths.at(-1) < 20 * 1024 * 1024,
      `le fichier de calage reste sous 20 Mio par document (${lengths.at(-1)})`);
  }
  assert.equal(archiveBytes.length, TARGET_BYTES, "le ZIP V6 produit mesure exactement 250 Mio");
  return archiveBytes;
}

async function upload(operation, bytes, uid) {
  const task = uploadBytesResumable(
    ref(storage, operation.storageObjectPath),
    new Blob([bytes], { type: "application/zip" }),
    {
      contentType: "application/zip",
      customMetadata: { operatorUid: uid, operationId: operation.operationId }
    }
  );
  await new Promise((resolve, reject) => task.on("state_changed", undefined, reject, resolve));
}

test("Storage Emulator : V6 valide de 250 Mio accepté, 250 Mio + 1 octet refusé", async () => {
  requireLocalEmulators();
  const existing = await adminAuth.getUserByEmail(EMAIL).catch(() => null);
  if (existing) await adminAuth.deleteUser(existing.uid);
  const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
  await adminDb.doc(`users/${credential.user.uid}`).set({
    status: "approved", role: "admin", displayName: "Opératrice synthétique"
  });
  await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
  const idToken = await clientAuth.currentUser.getIdToken(true);
  const archive = await createExactV6Archive();
  const digest = sha256(archive);

  const exactOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(exactOperation.ok, true, JSON.stringify(exactOperation.payload));
  assert.equal(exactOperation.payload.maxBytes, TARGET_BYTES);
  await upload(exactOperation.payload, archive, credential.user.uid);
  const exactPlan = await callFunction("restoreHistoricalArchive", {
    action: "preflight-upload", operationId: exactOperation.payload.operationId
  }, idToken);
  assert.equal(exactPlan.ok, true, `prévalidation V6 exacte : ${JSON.stringify(exactPlan.payload)}`);
  assert.equal(exactPlan.payload.archiveVersion, 6);
  assert.equal(exactPlan.payload.archiveSha256, digest);
  assert.equal(exactPlan.payload.integrity.valid, true);

  const overflow = Buffer.concat([archive, Buffer.from([0])]);
  assert.equal(overflow.length, TARGET_BYTES + 1);
  const overflowOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
  assert.equal(overflowOperation.ok, true, JSON.stringify(overflowOperation.payload));
  overflowOperationId = overflowOperation.payload.operationId;
  await assert.rejects(upload(overflowOperation.payload, overflow, credential.user.uid),
    error => /unauthorized|permission-denied/i.test(error.code || ""),
    "Storage Emulator refuse la règle de taille à 250 Mio + 1 avant stockage");

  console.log(`R76_STORAGE_V6_BOUNDARY ${JSON.stringify({
    targetBytes: TARGET_BYTES, exactUploadedAndPreflighted: true,
    exactSha256: digest, overflowBytes: overflow.length,
    overflowRejectedByStorageRule: true
  })}`);
});

const executionMode = process.env.R76_REC_EXECUTION_MODE;
test("restauration synthétique 250 Mio via Storage : intégrité des fichiers", {
  skip: !["full", "selective"].includes(executionMode)
}, async () => {
  requireLocalEmulators();
  const started = Date.now();
  let peakClientRss = process.memoryUsage().rss;
  const sampler = setInterval(() => {
    peakClientRss = Math.max(peakClientRss, process.memoryUsage().rss);
  }, 100);
  try {
    const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
    await adminDb.doc(`users/${credential.user.uid}`).create({ status: "approved", role: "admin" });
    await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    const idToken = await clientAuth.currentUser.getIdToken(true);
    const archive = await createExactV6Archive();
    const archiveDigest = sha256(archive);
    const zip = await JSZip.loadAsync(archive);
    const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));
    assert.equal(manifest.assets.length, 14);
    assert.equal((await adminDb.collection("documents").get()).size, 0);
    assert.equal((await adminDb.doc("settings/maintenance").get()).exists, false);

    const uploadOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
    assert.equal(uploadOperation.ok, true, JSON.stringify(uploadOperation.payload));
    await upload(uploadOperation.payload, archive, credential.user.uid);
    const preflight = await callFunction("restoreHistoricalArchive", {
      action: executionMode === "selective" ? "preflight-selective-upload" : "preflight-upload",
      operationId: uploadOperation.payload.operationId
    }, idToken);
    assert.equal(preflight.ok, true, JSON.stringify(preflight.payload));
    assert.equal(preflight.payload.archiveSha256, archiveDigest);
    assert.equal((await adminDb.collection("documents").get()).size, 0, "le préflight n'écrit pas de documents");

    const result = await callFunction("restoreHistoricalArchive", {
      action: executionMode === "selective" ? "execute-selective" : "execute",
      operationId: preflight.payload.operationId,
      confirmationToken: preflight.payload.confirmationToken,
      confirmed: true
    }, idToken);
    assert.equal(result.ok, true, JSON.stringify(result.payload));
    assert.equal(result.payload.status, "succeeded");
    assert.equal((await adminDb.collection("documents").get()).size, manifest.assets.length);
    for (const asset of manifest.assets) {
      const doc = (await adminDb.doc(`documents/${asset.documentId}`).get()).data();
      assert.ok(doc?.chunkCount > 0, `fragments absents pour ${asset.documentId}`);
      const hash = createHash("sha256");
      let total = 0;
      for (let index = 0; index < doc.chunkCount; index++) {
        const chunk = (await adminDb.doc(`documentChunks/${documentChunkId(asset.documentId, doc.chunkVersion, index)}`).get()).data();
        assert.equal(chunk.index, index);
        const bytes = Buffer.from(chunk.data);
        total += bytes.length;
        hash.update(bytes);
      }
      assert.equal(total, asset.sizeBytes);
      assert.equal(hash.digest("hex"), asset.sha256, `empreinte restaurée ${asset.documentId}`);
    }
    const lock = await adminDb.doc("settings/maintenance").get();
    assert.equal(lock.exists, true);
    assert.equal(lock.data().state, "verified");
    console.log(`R76_REC_EXECUTION ${JSON.stringify({
      mode: executionMode, archiveBytes: archive.length, assetsVerified: manifest.assets.length,
      elapsedMs: Date.now() - started, peakClientRssSampled: peakClientRss,
      serverRss: "non mesuré"
    })}`);
  } finally {
    clearInterval(sampler);
  }
});

test("divergences à 250 Mio : complet refusé avant écriture, sélectif préserve la divergence", {
  skip: executionMode !== "divergence"
}, async () => {
  requireLocalEmulators();
  const started = Date.now();
  try {
    const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
    await adminDb.doc(`users/${credential.user.uid}`).create({ status: "approved", role: "admin" });
    await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    const idToken = await clientAuth.currentUser.getIdToken(true);
    const archive = await createExactV6Archive();
    const zip = await JSZip.loadAsync(archive);
    const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));

    // Destination divergente : person-boundary-0 existe avec un autre contenu.
    await adminDb.doc("people/person-boundary-0").create({
      firstName: "Contenu divergent", lastName: "R76", birthDate: "1900"
    });
    assert.equal((await adminDb.collection("documents").get()).size, 0);

    const refuseOperation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
    assert.equal(refuseOperation.ok, true);
    await upload(refuseOperation.payload, archive, credential.user.uid);
    const refusePreflight = await callFunction("restoreHistoricalArchive", {
      action: "preflight-upload", operationId: refuseOperation.payload.operationId
    }, idToken);
    assert.equal(refusePreflight.ok, false, JSON.stringify(refusePreflight.payload));
    assert.match(JSON.stringify(refusePreflight.payload), /divergente|vide/i,
      "le mode complet refuse une destination divergente");
    assert.equal((await adminDb.collection("documents").get()).size, 0,
      "aucune écriture après refus complet");
    assert.equal((await adminDb.doc("people/person-boundary-0").get()).data().firstName, "Contenu divergent");

    const selectiveUpload = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
    assert.equal(selectiveUpload.ok, true);
    await upload(selectiveUpload.payload, archive, credential.user.uid);
    const selectivePreflight = await callFunction("restoreHistoricalArchive", {
      action: "preflight-selective-upload", operationId: selectiveUpload.payload.operationId
    }, idToken);
    assert.equal(selectivePreflight.ok, true, JSON.stringify(selectivePreflight.payload));
    const selectiveResult = await callFunction("restoreHistoricalArchive", {
      action: "execute-selective", operationId: selectivePreflight.payload.operationId,
      confirmationToken: selectivePreflight.payload.confirmationToken, confirmed: true
    }, idToken);
    assert.equal(selectiveResult.ok, true, JSON.stringify(selectiveResult.payload));
    assert.equal(selectiveResult.payload.status, "succeeded");

    const divergent = (await adminDb.doc("people/person-boundary-0").get()).data();
    assert.equal(divergent.firstName, "Contenu divergent",
      "la personne divergente est préservée telle quelle");
    assert.equal(divergent.birthDate, "1900", "aucun champ divergent n'est écrasé");
    const created = (await adminDb.doc("people/person-boundary-1").get()).data();
    assert.match(created.firstName, /Synthétique 1/,
      "la personne compatible absente de la destination est créée");
    assert.equal((await adminDb.collection("documents").get()).size, manifest.assets.length,
      "les fichiers compatibles sont créés");
    for (const asset of manifest.assets) {
      const doc = (await adminDb.doc(`documents/${asset.documentId}`).get()).data();
      assert.ok(doc?.chunkCount > 0, `fragments sélectifs absents pour ${asset.documentId}`);
    }
    const lock = await adminDb.doc("settings/maintenance").get();
    assert.equal(lock.exists, true);
    console.log(`R76_REC_DIVERGENCE ${JSON.stringify({
      archiveBytes: archive.length, divergentPreserved: true,
      createdPerson: "person-boundary-1", documentsCreated: manifest.assets.length,
      elapsedMs: Date.now() - started
    })}`);
  } finally {
    // Nettoyage du jeu synthétique de divergence.
    for (const id of ["person-boundary-0", "person-boundary-1"]) {
      await adminDb.doc(`people/${id}`).delete().catch(() => {});
    }
    await adminDb.collection("documents").get().then(snapshot =>
      Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    await adminDb.collection("documentChunks").get().then(snapshot =>
      Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    await adminDb.doc("settings/maintenance").delete().catch(() => {});
    const ownedOps = await adminDb.collection("backupRestoreOperations").get().catch(() => null);
    for (const item of ownedOps?.docs || []) await item.ref.delete().catch(() => {});
    const ownedJournals = await adminDb.collection("selectiveRestoreJournals").get().catch(() => null);
    for (const item of ownedJournals?.docs || []) await item.ref.delete().catch(() => {});
  }
});

test("interruption réelle à 250 Mio : gel conservé, écritures refusées, reprise et vérification", {
  skip: executionMode !== "interrupt-full"
}, async () => {
  requireLocalEmulators();
  assert.ok(process.env.FUNCTIONS_EMULATOR === "true" || process.env.FUNCTIONS_EMULATOR === undefined,
    "la callable est exercée uniquement via l’émulateur Functions");
  assert.equal(process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH, "1",
    "le banc exige l'injection d'interruption locale après un lot confirmé");
  const started = Date.now();
  let interruptedOperationId = "";
  try {
    const credential = await createUserWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
    await adminDb.doc(`users/${credential.user.uid}`).create({ status: "approved", role: "admin" });
    await signInWithEmailAndPassword(clientAuth, EMAIL, PASSWORD);
    const idToken = await clientAuth.currentUser.getIdToken(true);
    const archive = await createExactV6Archive();
    const archiveDigest = sha256(archive);
    const zip = await JSZip.loadAsync(archive);
    const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));
    assert.equal((await adminDb.collection("documents").get()).size, 0);

    const operation = await callFunction("restoreHistoricalArchive", { action: "start-upload" }, idToken);
    assert.equal(operation.ok, true);
    interruptedOperationId = operation.payload.operationId;
    await upload(operation.payload, archive, credential.user.uid);
    const preflight = await callFunction("restoreHistoricalArchive", {
      action: "preflight-upload", operationId: interruptedOperationId
    }, idToken);
    assert.equal(preflight.ok, true, JSON.stringify(preflight.payload));
    assert.equal(preflight.payload.archiveSha256, archiveDigest);

    const executing = callFunction("restoreHistoricalArchive", {
      action: "execute", operationId: interruptedOperationId,
      confirmationToken: preflight.payload.confirmationToken, confirmed: true
    }, idToken);
    let lockSnapshot;
    // L'acquisition du verrou suit la prévalidation de l'archive stockée
    // (~70 s sur 250 Mio) : la fenêtre doit couvrir cette phase.
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      lockSnapshot = await adminDb.doc("settings/maintenance").get();
      if (lockSnapshot.exists) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(lockSnapshot?.exists, "le verrou est acquis pendant l'exécution");
    await assert.rejects(
      setDoc(doc(clientDb, "tasks", "task-interrompue"), { title: "écriture interdite pendant restauration" }),
      error => /permission-denied|PERMISSION_DENIED/i.test(error.code || ""),
      "les écritures clientes sont refusées sous gel"
    );
    const interrupted = await executing;
    assert.equal(interrupted.ok, false, JSON.stringify(interrupted.payload));
    assert.match(JSON.stringify(interrupted.payload), /interrompu/i);
    const interruptedState = (await adminDb.doc(`backupRestoreOperations/${interruptedOperationId}`).get()).data();
    assert.equal(interruptedState.status, "interrupted");
    const partialCount = Number(interruptedState.restoredCount) || 0;
    assert.ok(partialCount >= 1 && partialCount < 100,
      `un lot partiel confirmé est conservé (${partialCount})`);
    const interruptedLock = (await adminDb.doc("settings/maintenance").get()).data();
    assert.equal(interruptedLock.state, "interrupted", "le gel demeure après interruption");
    assert.equal(interruptedLock.expiresAt, null);
    assert.equal(interruptedLock.leaseExpiresAt, null, "le bail est libéré");
    const peopleAfterInterrupt = (await adminDb.collection("people").get()).size;
    const documentsAfterInterrupt = (await adminDb.collection("documents").get()).size;
    assert.equal(peopleAfterInterrupt + documentsAfterInterrupt, partialCount,
      `le lot confirmé correspond aux enregistrements réellement présents (${peopleAfterInterrupt} personnes, ${documentsAfterInterrupt} documents)`);

    const resumed = await callFunction("restoreHistoricalArchive", {
      action: "resume", operationId: interruptedOperationId
    }, idToken);
    assert.equal(resumed.ok, true, JSON.stringify(resumed.payload));
    assert.equal(resumed.payload.archiveSha256, archiveDigest);
    const restored = await callFunction("restoreHistoricalArchive", {
      action: "execute", operationId: interruptedOperationId,
      confirmationToken: resumed.payload.confirmationToken, confirmed: true
    }, idToken);
    assert.equal(restored.ok, true, JSON.stringify(restored.payload));
    assert.equal(restored.payload.status, "succeeded");
    const finalState = (await adminDb.doc(`backupRestoreOperations/${interruptedOperationId}`).get()).data();
    const peopleAfterResume = (await adminDb.collection("people").get()).size;
    const documentsAfterResume = (await adminDb.collection("documents").get()).size;
    const chunksAfterResume = (await adminDb.collection("documentChunks").get()).size;
    assert.equal(finalState.restoredCount, peopleAfterResume + documentsAfterResume + chunksAfterResume,
      `le comptage final correspond aux enregistrements présents (${peopleAfterResume} personnes, ${documentsAfterResume} documents, ${chunksAfterResume} fragments), sans double compte du lot repris`);
    for (const asset of manifest.assets) {
      const record = (await adminDb.doc(`documents/${asset.documentId}`).get()).data();
      assert.ok(record?.chunkCount > 0);
      const hash = createHash("sha256");
      let total = 0;
      for (let index = 0; index < record.chunkCount; index++) {
        const chunk = (await adminDb.doc(`documentChunks/${documentChunkId(asset.documentId, record.chunkVersion, index)}`).get()).data();
        const bytes = Buffer.from(chunk.data);
        total += bytes.length;
        hash.update(bytes);
      }
      assert.equal(total, asset.sizeBytes);
      assert.equal(hash.digest("hex"), asset.sha256, `empreinte après reprise ${asset.documentId}`);
    }
    const verifiedLock = (await adminDb.doc("settings/maintenance").get()).data();
    assert.equal(verifiedLock.state, "verified", "le gel demeure en état vérifié jusqu'à réactivation");
    console.log(`R76_REC_INTERRUPT_FULL ${JSON.stringify({
      archiveBytes: archive.length, partialCount, resumeVerified: manifest.assets.length,
      elapsedMs: Date.now() - started
    })}`);
  } finally {
    if (interruptedOperationId) {
      await adminDb.doc(`backupRestoreOperations/${interruptedOperationId}`).delete().catch(() => {});
    }
    await adminDb.collection("documents").get().then(snapshot =>
      Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    await adminDb.collection("documentChunks").get().then(snapshot =>
      Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    await adminDb.doc("settings/maintenance").delete().catch(() => {});
    await adminDb.doc("tasks/task-interrompue").delete().catch(() => {});
  }
});
