import { createHash, randomBytes } from "node:crypto";
import { initializeApp, getApps } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import {
  RESTORE_COLLECTIONS,
  RESTORE_MAX_ARCHIVE_BYTES,
  RESTORE_OPERATION_COLLECTION,
  RESTORE_BATCH_SIZE,
  RESTORE_CHUNK_BATCH_SIZE,
  buildRestorePhases,
  makeRestoreAuditRecord,
  operationId,
  openStoredZip,
  readStoredAsset,
  sameFirestoreValue,
  validateArchiveBytes,
  validateOperationRequest,
  validateStoredZip,
  documentChunkId,
  FILE_CHUNK_BYTES
} from "./restore-core.js";
import { executeBusinessCommand, requireBusinessCommandAccess } from "./business-commands.js";
import { assertGenealogyEnvironment, assertRestoreEmulators } from "./environment-guard.js";

const LOCAL_PROJECT_ID = "demo-b3b-local";
const COLLECTIONS_WITHOUT_USER_OR_ACCESS = RESTORE_COLLECTIONS;
const app = getApps()[0] || initializeApp({
  projectId: process.env.GCLOUD_PROJECT
});
const db = getFirestore(app);
const MAINTENANCE_LOCK_REF = db.doc("settings/maintenance");

function restoreStorage() { return getStorage(app).bucket(`${LOCAL_PROJECT_ID}.appspot.com`); }

function allowedOperatorEmails() {
  return new Set((process.env.RESTORE_OPERATOR_EMAILS || "")
    .split(",").map(value => value.trim().toLowerCase()).filter(Boolean));
}

async function requireRestoreAuthority(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Connectez-vous pour demander une restauration.");
  const email = typeof request.auth.token.email === "string" ? request.auth.token.email.toLowerCase() : "";
  if (!email || request.auth.token.email_verified !== true || !allowedOperatorEmails().has(email)) {
    throw new HttpsError("permission-denied", "Cette identité ne possède pas l’autorisation spécifique de restauration.");
  }
  const [userSnapshot, accessSnapshot] = await Promise.all([
    db.doc(`users/${request.auth.uid}`).get(),
    db.doc("settings/access").get()
  ]);
  const approvedAdmin = userSnapshot.exists
    && userSnapshot.data().status === "approved"
    && userSnapshot.data().role === "admin";
  const primaryAdmin = accessSnapshot.exists
    && accessSnapshot.data().primaryAdminUid === request.auth.uid;
  if (!approvedAdmin && !primaryAdmin) {
    throw new HttpsError("permission-denied", "Un compte administrateur approuvé est requis en plus de l’autorisation dédiée.");
  }
  return { uid: request.auth.uid, email };
}

/* Le plafond de transport est vérifié avant tout décodage. La validation
   base64 repose sur aller-retour canonique plutôt que sur une expression
   rationnelle à quantificateurs imbriqués : V8 fait déborder la pile au-delà
   d'environ 4 millions de caractères, ce qui abaissait le plafond réel bien
   sous la limite annoncée. */
const BASE64_LENGTH_LIMIT = Math.ceil(RESTORE_MAX_ARCHIVE_BYTES / 3) * 4;

function bytesFromBase64(value) {
  if (typeof value !== "string" || value.length > BASE64_LENGTH_LIMIT) {
    throw new HttpsError("invalid-argument", "Archive absente, trop volumineuse ou encodée de façon invalide.");
  }
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value) {
    throw new HttpsError("invalid-argument", "Archive absente, trop volumineuse ou encodée de façon invalide.");
  }
  return decoded;
}

async function assertEmptyOrExactDestination(phases, operationRef = null) {
  const incoming = new Map();
  for (const phase of phases) for (const row of phase.records) incoming.set(`${row.collection}/${row.id}`, row);
  const expectedChunkIds = new Set((phases.assetJobs || []).flatMap(job =>
    Array.from({ length: job.chunkCount }, (_, index) => `documentChunks/${documentChunkId(job.documentId, job.version, index)}`)));
  let existingCount = 0;
  for (const collectionName of COLLECTIONS_WITHOUT_USER_OR_ACCESS) {
    const snapshot = await db.collection(collectionName).limit(5001).get();
    if (snapshot.size > 5000) throw new Error(`Destination ${collectionName} dépasse la limite d’inspection sécurisée.`);
    for (const document of snapshot.docs) {
      const key = `${collectionName}/${document.id}`;
      const expected = incoming.get(key);
      if (!expected && expectedChunkIds.has(key)) {
        existingCount++;
        continue;
      }
      if (!expected) throw new Error(`Destination non vide : collision hors archive dans ${key}.`);
      if (!sameFirestoreValue(document.data(), expected.data)) {
        throw new Error(`Collision divergente : ${key} existe avec un contenu différent.`);
      }
      existingCount++;
    }
  }
  return existingCount;
}

async function loadAndVerifyOperation(request, operator) {
  const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
  const snapshot = await operationRef.get();
  if (!snapshot.exists) throw new HttpsError("not-found", "Opération de restauration inconnue.");
  const operation = snapshot.data();
  if (operation.operatorUid !== operator.uid || operation.operatorEmail !== operator.email) {
    throw new HttpsError("permission-denied", "Cette opération appartient à une autre identité.");
  }
  const validated = await validateStoredArchive(operation, request.data.archiveBase64);
  if (validated.sha256 !== operation.archiveSha256 || validated.manifestDigest !== operation.manifestSha256) {
    throw new HttpsError("failed-precondition", "L’archive ne correspond pas exactement à celle prévalidée.");
  }
  return { operationRef, operation: { id: snapshot.id, ...operation }, validated };
}

async function validateStoredArchive(operation, legacyBase64 = null) {
  if (operation.storageObjectPath) {
    if (operation.storageObjectPath !== `backupRestore/${operation.operatorUid}/${operation.id}/archive.zip`) {
      throw new HttpsError("permission-denied", "Chemin de sauvegarde temporaire invalide.");
    }
    let file = restoreStorage().file(operation.storageObjectPath);
    const [currentMetadata] = await file.getMetadata();
    const generation = operation.storageObjectGeneration || currentMetadata.generation;
    file = restoreStorage().file(operation.storageObjectPath, { generation: Number(generation) });
    const [metadata] = await file.getMetadata();
    if (metadata.metadata?.operatorUid !== operation.operatorUid
      || metadata.metadata?.operationId !== operation.id
      || Number(metadata.size) > RESTORE_MAX_ARCHIVE_BYTES
      || (operation.storageObjectGeneration && String(metadata.generation) !== String(operation.storageObjectGeneration))) {
      throw new HttpsError("failed-precondition", "Archive temporaire absente, expirée ou incompatible avec l’opération.");
    }
    const opened = await openStoredZip(file, Number(metadata.size));
    try {
      const validated = await validateStoredZip(opened);
      const digest = createHash("sha256");
      for await (const chunk of file.createReadStream()) digest.update(chunk);
      validated.sha256 = digest.digest("hex");
      validated.zipEntries = opened.entries;
      validated.zipReader = opened.zip;
      validated.storageFile = file;
      return validated;
    } catch (error) {
      await opened.zip.close();
      throw error;
    }
  }
  if (typeof legacyBase64 !== "string") throw new HttpsError("failed-precondition", "Archive temporaire manquante.");
  return validateArchiveBytes(bytesFromBase64(legacyBase64));
}

function activeMaintenanceLock(lock, now = Date.now()) {
  return lock?.kind === "backup-restore" && Number(lock.expiresAt?.toMillis?.() ?? lock.expiresAt) > now;
}

async function acquireMaintenanceLease(operationRef, operationIdValue, confirmationToken) {
  const leaseToken = randomBytes(24).toString("base64url");
  await db.runTransaction(async transaction => {
    const [lockSnapshot, operationSnapshot] = await Promise.all([
      transaction.get(MAINTENANCE_LOCK_REF),
      transaction.get(operationRef)
    ]);
    if (!operationSnapshot.exists) throw new HttpsError("not-found", "Opération de restauration inconnue.");
    const operation = operationSnapshot.data();
    if (!["prepared", "interrupted"].includes(operation.status)
      || operation.confirmationToken !== confirmationToken) {
      throw new HttpsError("failed-precondition", "L’opération ou son jeton de confirmation a changé.");
    }
    const currentLock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (activeMaintenanceLock(currentLock)) {
      throw new HttpsError("aborted", "Une autre restauration détient le verrou de maintenance.");
    }
    transaction.set(MAINTENANCE_LOCK_REF, {
      kind: "backup-restore",
      operationId: operationIdValue,
      leaseToken,
      acquiredAt: currentLock?.operationId === operationIdValue ? currentLock.acquiredAt : new Date(),
      expiresAt: new Date(Date.now() + 240_000)
    });
    transaction.update(operationRef, {
      status: "running",
      leaseToken,
      confirmationToken: FieldValue.delete(),
      updatedAt: new Date(),
      lastErrorCode: null
    });
  });
  return leaseToken;
}

async function renewMaintenanceLease(operationRef, operationIdValue, leaseToken) {
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(MAINTENANCE_LOCK_REF);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!activeMaintenanceLock(current) || current.operationId !== operationIdValue || current.leaseToken !== leaseToken) {
      throw new Error("Le verrou de maintenance a expiré ou appartient à une autre opération.");
    }
    transaction.update(MAINTENANCE_LOCK_REF, { expiresAt: new Date(Date.now() + 240_000) });
    transaction.update(operationRef, { leaseRenewedAt: new Date(), updatedAt: new Date() });
  });
}

async function finishMaintenanceOperation(operationRef, operationIdValue, leaseToken, result) {
  await db.runTransaction(async transaction => {
    const [lockSnapshot, operationSnapshot] = await Promise.all([
      transaction.get(MAINTENANCE_LOCK_REF),
      transaction.get(operationRef)
    ]);
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
    if (!activeMaintenanceLock(lock) || lock.operationId !== operationIdValue || lock.leaseToken !== leaseToken
      || operation?.leaseToken !== leaseToken || operation.status !== "running") {
      throw new Error("La restauration a perdu son verrou avant la finalisation.");
    }
    transaction.update(operationRef, result);
    transaction.delete(MAINTENANCE_LOCK_REF);
  });
}

async function interruptMaintenanceOperation(operationRef, operationIdValue, leaseToken, error) {
  return db.runTransaction(async transaction => {
    const [lockSnapshot, operationSnapshot] = await Promise.all([
      transaction.get(MAINTENANCE_LOCK_REF),
      transaction.get(operationRef)
    ]);
    if (!operationSnapshot.exists || operationSnapshot.data().leaseToken !== leaseToken
      || operationSnapshot.data().status !== "running") return false;
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (lock?.operationId === operationIdValue && lock.leaseToken === leaseToken) transaction.delete(MAINTENANCE_LOCK_REF);
    transaction.update(operationRef, {
      status: "interrupted",
      confirmationToken: randomBytes(32).toString("base64url"),
      updatedAt: new Date(),
      lastErrorCode: error.code || "restore-interrupted",
      anomalies: FieldValue.arrayUnion({ code: error.code || "restore-interrupted", at: new Date() })
    });
    return true;
  });
}

async function runCreateOnlyBatch(records, operationIdValue, leaseToken) {
  if (records.length > RESTORE_BATCH_SIZE) throw new Error("Lot interne supérieur à la limite.");
  const refs = records.map(row => db.doc(`${row.collection}/${row.id}`));
  return db.runTransaction(async transaction => {
    const lockSnapshot = await transaction.get(MAINTENANCE_LOCK_REF);
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (!activeMaintenanceLock(lock) || lock.operationId !== operationIdValue || lock.leaseToken !== leaseToken) {
      throw new Error("Écriture interrompue : le verrou de maintenance n’appartient plus à cette opération.");
    }
    const snapshots = await transaction.getAll(...refs);
    let createdCount = 0;
    snapshots.forEach((snapshot, index) => {
      const row = records[index];
      if (snapshot.exists && !sameFirestoreValue(snapshot.data(), row.data)) {
        throw new Error(`Collision divergente pendant l’écriture : ${row.collection}/${row.id}.`);
      }
      if (!snapshot.exists) {
        transaction.create(refs[index], row.data);
        createdCount++;
      }
    });
    return createdCount;
  }, { maxAttempts: 5 });
}

async function executeRestore({ request, operator, operationRef, operation, validated }) {
  if (request.data.confirmed !== true || request.data.confirmationToken !== operation.confirmationToken) {
    throw new HttpsError("failed-precondition", "Confirmation invalide ou déjà utilisée.");
  }
  const phases = buildRestorePhases(validated);
  const alreadyPresentCount = await assertEmptyOrExactDestination(phases, operationRef);
  const currentSnapshot = await operationRef.get();
  const current = currentSnapshot.data();
  if (!["prepared", "interrupted"].includes(current.status)
    || current.operatorUid !== operator.uid || current.operatorEmail !== operator.email
    || current.confirmationToken !== request.data.confirmationToken) {
    throw new HttpsError("failed-precondition", "Opération non exécutable ou confirmation invalide.");
  }
  const leaseToken = await acquireMaintenanceLease(operationRef, operationRef.id, request.data.confirmationToken);
  let completedBatches = Number(operation.completedBatches) || 0;
  let restoredCount = alreadyPresentCount;
  try {
    const recordBatch = async (records, phaseIndex, phaseName) => {
      const createdCount = await runCreateOnlyBatch(records, operationRef.id, leaseToken);
      completedBatches++;
      restoredCount += createdCount;
      await operationRef.update({
        phaseIndex,
        phase: phaseName,
        completedBatches,
        restoredCount,
        updatedAt: new Date(),
        lastProgressAt: new Date()
      });
      await renewMaintenanceLease(operationRef, operationRef.id, leaseToken);
      const pauseMs = Number(process.env.RESTORE_EMULATOR_PAUSE_AFTER_BATCH_MS);
      if (process.env.FUNCTIONS_EMULATOR === "true" && Number.isFinite(pauseMs) && pauseMs > 0) {
        await new Promise(resolve => setTimeout(resolve, Math.min(pauseMs, 10_000)));
      }
      if (process.env.FUNCTIONS_EMULATOR === "true"
        && Number(process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH) === completedBatches
        && operation.emulatorInterruptionInjected !== true) {
        await operationRef.update({ emulatorInterruptionInjected: true });
        operation.emulatorInterruptionInjected = true;
        throw new Error("Interruption locale injectée après un lot confirmé.");
      }
    };
    for (let phaseIndex = 0; phaseIndex < phases.length; phaseIndex++) {
      const phase = phases[phaseIndex];
      for (let start = 0; start < phase.records.length; start += RESTORE_BATCH_SIZE) {
        await recordBatch(phase.records.slice(start, start + RESTORE_BATCH_SIZE), phaseIndex, phase.name);
      }
    }
    for (const job of phases.assetJobs || []) {
      const bytes = await readStoredAsset(validated.zipEntries, job.archivePath);
      if (bytes.length !== job.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== job.sha256) {
        throw new Error(`Intégrité du fichier documentaire modifiée : ${job.archivePath}`);
      }
      for (let startIndex = 0; startIndex < job.chunkCount; startIndex += RESTORE_CHUNK_BATCH_SIZE) {
        const records = [];
        const endIndex = Math.min(job.chunkCount, startIndex + RESTORE_CHUNK_BATCH_SIZE);
        for (let index = startIndex; index < endIndex; index++) {
          const start = index * FILE_CHUNK_BYTES;
          records.push({
            collection: "documentChunks",
            id: documentChunkId(job.documentId, job.version, index),
            data: {
              documentId: job.documentId,
              version: job.version,
              index,
              data: Buffer.from(bytes.subarray(start, Math.min(bytes.length, start + FILE_CHUNK_BYTES)))
            }
          });
        }
        await recordBatch(records, phases.length, "fichiers-documentaires");
      }
    }
    const finalCount = await verifyRestored(phases, validated.zipEntries);
    await finishMaintenanceOperation(operationRef, operationRef.id, leaseToken, {
      status: "succeeded",
      completedAt: new Date(),
      verifiedCount: finalCount,
      updatedAt: new Date(),
      confirmationToken: FieldValue.delete(),
      anomalies: []
    });
    if (operation.storageObjectPath) {
      try { await restoreStorage().file(operation.storageObjectPath).delete({ ignoreNotFound: true }); }
      catch (cleanupError) { console.error("Nettoyage archive temporaire différé", cleanupError?.code || "storage-cleanup"); }
    }
    return { operationId: operationRef.id, status: "succeeded", restoredCount: finalCount, phases: phases.map(item => item.name) };
  } catch (error) {
    const interrupted = await interruptMaintenanceOperation(operationRef, operationRef.id, leaseToken, error);
    if (!interrupted) throw new HttpsError("aborted", "Le bail de maintenance a été remplacé ou a expiré ; aucune écriture supplémentaire n’a été effectuée.");
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("aborted", `Restauration interrompue après ${completedBatches} lot(s) ; les données partielles sont conservées et reprenables avec la même archive. ${error.message}`);
  } finally {
    await validated.zipReader?.close().catch(() => {});
  }
}

async function verifyRestored(phases, zipEntries) {
  let verifiedCount = 0;
  const verifyRows = async rows => {
    for (let offset = 0; offset < rows.length; offset += RESTORE_BATCH_SIZE) {
      const batch = rows.slice(offset, offset + RESTORE_BATCH_SIZE);
      const snapshots = await db.getAll(...batch.map(row => db.doc(`${row.collection}/${row.id}`)));
      snapshots.forEach((snapshot, index) => {
        const row = batch[index];
        if (!snapshot.exists || !sameFirestoreValue(snapshot.data(), row.data)) {
          throw new Error(`Vérification finale divergente : ${row.collection}/${row.id}.`);
        }
      });
      verifiedCount += batch.length;
    }
  };
  await verifyRows(phases.flatMap(phase => phase.records));
  for (const job of phases.assetJobs || []) {
    const bytes = await readStoredAsset(zipEntries, job.archivePath);
    for (let startIndex = 0; startIndex < job.chunkCount; startIndex += RESTORE_BATCH_SIZE) {
      const rows = [];
      const endIndex = Math.min(job.chunkCount, startIndex + RESTORE_BATCH_SIZE);
      for (let index = startIndex; index < endIndex; index++) {
        const start = index * FILE_CHUNK_BYTES;
        const expectedBytes = bytes.subarray(start, Math.min(bytes.length, start + FILE_CHUNK_BYTES));
        rows.push({
          collection: "documentChunks",
          id: documentChunkId(job.documentId, job.version, index),
          data: { documentId: job.documentId, version: job.version, index, data: expectedBytes }
        });
      }
      await verifyRows(rows);
    }
  }
  return verifiedCount;
}

async function assertMaintenanceFree() {
  const snapshot = await MAINTENANCE_LOCK_REF.get();
  if (snapshot.exists && activeMaintenanceLock(snapshot.data())) {
    throw new HttpsError("unavailable", "L’application est temporairement en maintenance pendant une restauration.");
  }
}

async function startArchiveUpload(operator) {
  const id = operationId();
  const objectPath = `backupRestore/${operator.uid}/${id}/archive.zip`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.collection(RESTORE_OPERATION_COLLECTION).doc(id).create({
    id,
    schemaVersion: 1,
    status: "uploading",
    operatorUid: operator.uid,
    operatorEmail: operator.email,
    destination: process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT,
    storageObjectPath: objectPath,
    expiresAt,
    requestedAt: new Date(),
    updatedAt: new Date(),
    completedBatches: 0,
    restoredCount: 0,
    anomalies: []
  });
  return { operationId: id, storageObjectPath: objectPath, expiresAt: expiresAt.toISOString(), maxBytes: RESTORE_MAX_ARCHIVE_BYTES };
}

async function prepareUploadedArchive(request, operator) {
  const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
  const snapshot = await operationRef.get();
  if (!snapshot.exists || snapshot.data().operatorUid !== operator.uid
    || snapshot.data().operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération de transfert inconnue.");
  }
  const operation = { id: snapshot.id, ...snapshot.data() };
  if (operation.status !== "uploading" || Date.now() > operation.expiresAt.toMillis()) {
    throw new HttpsError("failed-precondition", "Le transfert est expiré ou ne peut plus être validé.");
  }
  let file = restoreStorage().file(operation.storageObjectPath);
  const [currentMetadata] = await file.getMetadata();
  file = restoreStorage().file(operation.storageObjectPath, { generation: Number(currentMetadata.generation) });
  const [metadata] = await file.getMetadata();
  if (metadata.metadata?.operatorUid !== operator.uid
    || metadata.metadata?.operationId !== operation.id
    || metadata.contentType !== "application/zip"
    || Number(metadata.size) <= 0
    || Number(metadata.size) > RESTORE_MAX_ARCHIVE_BYTES) {
    throw new HttpsError("failed-precondition", "Archive absente ou hors des limites autorisées.");
  }
  const opened = await openStoredZip(file, Number(metadata.size));
  try {
    const validated = await validateStoredZip(opened);
    const digest = createHash("sha256");
    for await (const chunk of file.createReadStream()) digest.update(chunk);
    validated.sha256 = digest.digest("hex");
    const phases = buildRestorePhases(validated);
    await assertEmptyOrExactDestination(phases);
    const confirmationToken = randomBytes(32).toString("base64url");
    const audit = makeRestoreAuditRecord({
      uid: operator.uid,
      email: operator.email,
      destination: operation.destination,
      validated
    });
    await operationRef.update({
      ...audit,
      id: operation.id,
      status: "prepared",
      storageObjectPath: operation.storageObjectPath,
      storageObjectGeneration: String(metadata.generation),
      expiresAt: operation.expiresAt,
      confirmationToken,
      updatedAt: new Date()
    });
    return {
    operationId: operation.id,
    confirmationToken,
    archiveSha256: validated.sha256,
    archiveVersion: validated.archive.manifest.version,
    sourceProvenance: validated.archive.manifest.sourceProvenance || "archive-provenance-unverified",
    capture: validated.archive.manifest.capture,
    completeness: validated.archive.manifest.completeness,
    collectionScopes: validated.archive.manifest.collectionScopes,
    integrity: {
      valid: validated.archive.integrity.valid,
      verifiedFiles: validated.archive.manifest.integrity?.verifiedFileCount || 0,
      expandedBytes: validated.zipInspection.expandedBytes
    },
    objectCount: validated.objectCount,
    assetCount: validated.archive.manifest.assets?.length || 0,
    phases: phases.map(phase => ({ name: phase.name, count: phase.records.length })),
    warnings: validated.archive.integrity.warnings
    };
  } finally {
    await opened.zip.close().catch(() => {});
  }
}

export const restoreHistoricalArchive = onCall({
  region: "us-central1",
  memory: "4GiB",
  timeoutSeconds: 540,
  maxInstances: 1,
  concurrency: 1,
  enforceAppCheck: false
}, async request => {
  try {
    assertRestoreEmulators();
    validateOperationRequest(request.data);
    const operator = await requireRestoreAuthority(request);
    if (request.data.action === "start-upload") return await startArchiveUpload(operator);
    if (request.data.action === "preflight-upload") return await prepareUploadedArchive(request, operator);
    if (request.data.action === "status") {
      const ref = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
      const snapshot = await ref.get();
      if (!snapshot.exists || snapshot.data().operatorUid !== operator.uid
        || snapshot.data().operatorEmail !== operator.email) {
        throw new HttpsError("not-found", "Opération inconnue.");
      }
      const { confirmationToken: _privateToken, ...safe } = snapshot.data();
      return { operationId: ref.id, ...safe };
    }
    if (request.data.action === "cancel") {
      const ref = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
      const snapshot = await ref.get();
      if (!snapshot.exists || snapshot.data().operatorUid !== operator.uid) throw new HttpsError("not-found", "Opération inconnue.");
      const operation = snapshot.data();
      if (!["uploading", "prepared"].includes(operation.status)) throw new HttpsError("failed-precondition", "Cette opération ne peut plus être annulée sans perdre des données restaurées.");
      if (operation.storageObjectPath) await restoreStorage().file(operation.storageObjectPath).delete({ ignoreNotFound: true });
      await ref.update({ status: "cancelled", cancelledAt: new Date(), confirmationToken: FieldValue.delete() });
      return { operationId: ref.id, status: "cancelled" };
    }
    if (request.data.action === "resume") {
      const { operationRef, operation, validated } = await loadAndVerifyOperation(request, operator);
      try {
        if (!["prepared", "interrupted"].includes(operation.status)) {
          throw new HttpsError("failed-precondition", `Reprise impossible depuis l’état ${operation.status}.`);
        }
        const phases = buildRestorePhases(validated);
        await assertEmptyOrExactDestination(phases, operationRef);
        return {
        operationId: operationRef.id,
        confirmationToken: operation.confirmationToken,
        archiveSha256: validated.sha256,
        archiveVersion: validated.archive.manifest.version,
        objectCount: validated.objectCount,
        assetCount: validated.archive.manifest.assets?.length || 0,
        phases: phases.map(phase => ({ name: phase.name, count: phase.records.length })),
        status: operation.status,
        restoredCount: operation.restoredCount || 0,
        capture: validated.archive.manifest.capture,
        completeness: validated.archive.manifest.completeness,
        collectionScopes: validated.archive.manifest.collectionScopes
        };
      } finally {
        await validated.zipReader?.close().catch(() => {});
      }
    }
    if (request.data.action === "preflight") {
    const validated = await validateArchiveBytes(bytesFromBase64(request.data.archiveBase64));
    const phases = buildRestorePhases(validated);
      await assertEmptyOrExactDestination(phases);
      const id = operationId();
      const confirmationToken = randomBytes(32).toString("base64url");
      const audit = makeRestoreAuditRecord({
        uid: operator.uid,
        email: operator.email,
        destination: process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT,
        validated
      });
      const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(id);
      await operationRef.create({ ...audit, id, confirmationToken, requestedAt: new Date(), updatedAt: new Date() });
      return {
        operationId: id,
        confirmationToken,
        archiveSha256: validated.sha256,
        archiveVersion: validated.archive.manifest.version,
        sourceProvenance: validated.archive.manifest.sourceProvenance || "archive-provenance-unverified",
        capture: validated.archive.manifest.capture,
        completeness: validated.archive.manifest.completeness,
        collectionScopes: validated.archive.manifest.collectionScopes,
        integrity: {
          valid: validated.archive.integrity.valid,
          verifiedFiles: validated.archive.manifest.integrity?.verifiedFileCount || 0,
          expandedBytes: validated.zipInspection.expandedBytes
        },
        objectCount: validated.objectCount,
        assetCount: validated.archive.manifest.assets?.length || 0,
        phases: phases.map(phase => ({ name: phase.name, count: phase.records.length })),
        warnings: validated.archive.integrity.warnings
      };
    }
    const { operationRef, operation, validated: boundArchive } = await loadAndVerifyOperation(request, operator);
    if (request.data.action !== "execute") throw new HttpsError("invalid-argument", "Action invalide.");
    return await executeRestore({ request, operator, operationRef, operation, validated: boundArchive });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("failed-precondition", error.message || "Prévalidation/restauration impossible.");
  }
});

/* Registre métier fermé : cette callable ne reçoit jamais un chemin Firestore
   ni une opération Admin libre. Elle est permise sur l'émulateur fictif et les
   projets recette et production identifiés; la restauration reste locale. */
export const genealogyBusinessCommand = onCall({
  region: "us-central1",
  timeoutSeconds: 60,
  minInstances: 0,
  maxInstances: 5,
  enforceAppCheck: false
}, async request => {
  try {
    assertGenealogyEnvironment();
    const uid = await requireBusinessCommandAccess(db, request.auth, request.data?.name);
    await assertMaintenanceFree();
    return await executeBusinessCommand({ db, uid, request: request.data });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    console.error("genealogyBusinessCommand refusée", {
      uid: request.auth?.uid || null,
      command: typeof request.data?.name === "string" ? request.data.name : null,
      code: error?.code || "internal"
    });
    throw new HttpsError("failed-precondition", error?.message || "Commande métier refusée.");
  }
});
