import { createHash, randomBytes, randomUUID } from "node:crypto";
import { initializeApp, getApps } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/logger";
import {
  RESTORE_COLLECTIONS,
  RESTORE_MAX_ARCHIVE_BYTES, RESTORE_MAX_STORAGE_ARCHIVE_BYTES,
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
  verifyManifestDestination,
  verifyManifestFragments,
  verifyDestinationReferences,
  verifyDestinationMentions,
  verifyNoExtraDestination,
  documentChunkId,
  FILE_CHUNK_BYTES
} from "./restore-core.js";
import { executeBusinessCommand, requireBusinessCommandAccess } from "./business-commands.js";
import {
  assertGenealogyEnvironment,
  assertRestoreActionAllowed,
  assertRestoreEmulators
} from "./environment-guard.js";
import {
  SELECTIVE_JOURNAL_COLLECTION,
  assertPlanCapacity,
  assertSelectiveEnvironment,
  abandonSelectiveRun,
  acquireSelectiveLease,
  deserializePlan,
  finishSelectiveRun,
  getSelectivePlanPage,
  interruptSelectiveRun,
  prepareSelectiveJournal,
  runSelectiveGroups,
  selectiveChunkRecordsAsync,
  updateSelectiveSelection,
  serializePlan,
  verifySelectiveDestination,
  verifySelectiveFragments
} from "./restore-selective-run.js";
import {
  assertCompleteRestoreDependencies, prepareQualifiedSelectiveRestorePlan
} from "./restore-selective-plan.js";
import {
  prepareStreamingFullInput,
  executeStreamingSelectiveJournal,
  prepareStreamingSelectiveJournal
} from "./streaming-restore-adapter.js";
import {
  appendLocalUploadChunk,
  beginLocalUpload,
  bindLocalUpload,
  completeBoundLocalUpload,
  removeLocalUpload,
  resolveSealedLocalUpload,
  resumeLocalUpload,
  sealLocalUpload
} from "./restore-local-upload.js";
import {
  classifyPreflightError, PREFLIGHT_MESSAGES, preflightCodeForFailure
} from "./restore-preflight-diagnostics.js";

const LOCAL_PROJECT_ID = "demo-b3b-local";
const RECETTE_PROJECT_ID = "la-nostra-storia-recette";
const COLLECTIONS_WITHOUT_USER_OR_ACCESS = RESTORE_COLLECTIONS;
const app = getApps()[0] || initializeApp({
  projectId: process.env.GCLOUD_PROJECT
});
const db = getFirestore(app);
const MAINTENANCE_LOCK_REF = db.doc("settings/maintenance");

function restoreStorage() {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
  const bucketName = project === LOCAL_PROJECT_ID
    ? `${LOCAL_PROJECT_ID}.appspot.com`
    : project === RECETTE_PROJECT_ID
      ? `${RECETTE_PROJECT_ID}.firebasestorage.app`
      : "";
  if (!bucketName) throw new HttpsError("failed-precondition", "Bucket restauration non autorisé pour cet environnement.");
  return getStorage(app).bucket(bucketName);
}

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
  assertCompleteRestoreDependencies(phases.flatMap(phase => phase.records));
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

function preflightReferenceId(request) {
  const candidate = request.data?.clientRequestId;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate || "")
    ? candidate : randomUUID();
}

function preflightLog(level, context, event, fields = {}) {
  logger[level]("restore_historical_archive_v6_preflight", {
    referenceId: context.referenceId,
    stage: context.stage || "dispatch",
    event,
    ...fields
  });
}

async function preflightStage(context, stage, callback) {
  context.stage = stage;
  const startedAt = Date.now();
  preflightLog("info", context, "stage_started");
  try {
    const result = await callback();
    preflightLog("info", context, "stage_completed", { durationMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    const category = classifyPreflightError(error, stage);
    const failureCode = /^[a-z0-9._-]{1,64}$/i.test(String(error?.code || ""))
      ? String(error.code) : null;
    preflightLog("warn", context, "stage_failed", {
      durationMs: Date.now() - startedAt,
      category,
      ...(failureCode ? { failureCode } : {}),
      errorName: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error"
    });
    throw error;
  }
}

async function runUploadedPreflight(request, operator, selective) {
  const context = { referenceId: preflightReferenceId(request), stage: "dispatch" };
  const startedAt = Date.now();
  preflightLog("info", context, "preflight_started", { mode: selective ? "selective" : "full" });
  try {
    const result = await (selective
      ? prepareUploadedSelectiveArchive(request, operator, context)
      : prepareUploadedArchive(request, operator, context));
    preflightLog("info", context, "preflight_completed", {
      durationMs: Date.now() - startedAt,
      mode: selective ? "selective" : "full"
    });
    return { ...result, diagnosticReference: context.referenceId };
  } catch (error) {
    const category = classifyPreflightError(error, context.stage);
    const failureCode = /^[a-z0-9._-]{1,64}$/i.test(String(error?.code || ""))
      ? String(error.code) : null;
    preflightLog("error", context, "preflight_failed", {
      durationMs: Date.now() - startedAt,
      category,
      ...(failureCode ? { failureCode } : {}),
      errorName: typeof error?.name === "string" ? error.name.slice(0, 40) : "Error"
    });
    const code = preflightCodeForFailure(category, error instanceof HttpsError ? error.code : null);
    throw new HttpsError(code, `${PREFLIGHT_MESSAGES[category] || PREFLIGHT_MESSAGES.unexpected} Référence : ${context.referenceId}.`, {
      category, referenceId: context.referenceId
    });
  }
}

async function validateStoredArchive(operation, legacyBase64 = null, diagnostics = null) {
  if (operation.storageObjectPath) {
    if (operation.storageObjectPath !== `backupRestore/${operation.operatorUid}/${operation.id}/archive.zip`) {
      throw new HttpsError("permission-denied", "Chemin de sauvegarde temporaire invalide.");
    }
    let file = restoreStorage().file(operation.storageObjectPath);
    let metadata;
    if (operation.storageObjectGeneration) {
      file = restoreStorage().file(operation.storageObjectPath, { generation: Number(operation.storageObjectGeneration) });
      [metadata] = await (diagnostics
        ? preflightStage(diagnostics, "storage-metadata", () => file.getMetadata()).then(([value]) => [value])
        : file.getMetadata());
    } else {
      [metadata] = await (diagnostics
        ? preflightStage(diagnostics, "storage-metadata", () => file.getMetadata()).then(([value]) => [value])
        : file.getMetadata());
      file = restoreStorage().file(operation.storageObjectPath, { generation: Number(metadata.generation) });
    }
    if (metadata.metadata?.operatorUid !== operation.operatorUid
      || metadata.metadata?.operationId !== operation.id
      || metadata.contentType !== "application/zip"
      || Number(metadata.size) <= 0
      || Number(metadata.size) > RESTORE_MAX_STORAGE_ARCHIVE_BYTES
      || (operation.storageObjectGeneration && String(metadata.generation) !== String(operation.storageObjectGeneration))) {
      throw new HttpsError("failed-precondition", "Archive temporaire absente, expirée ou incompatible avec l’opération.");
    }
    if (!operation.storageObjectGeneration) {
      file = restoreStorage().file(operation.storageObjectPath, { generation: Number(metadata.generation) });
    }
    const opened = await (diagnostics
      ? preflightStage(diagnostics, "zip-directory", () => openStoredZip(file, Number(metadata.size)))
      : openStoredZip(file, Number(metadata.size)));
    try {
      const validated = await (diagnostics
        ? preflightStage(diagnostics, "archive-validation", () => validateStoredZip(opened))
        : validateStoredZip(opened));
      const digest = createHash("sha256");
      await (diagnostics ? preflightStage(diagnostics, "archive-fingerprint", async () => {
        for await (const chunk of file.createReadStream()) digest.update(chunk);
      }) : (async () => {
        for await (const chunk of file.createReadStream()) digest.update(chunk);
      })());
      validated.sha256 = digest.digest("hex");
      validated.storageObjectGeneration = String(metadata.generation);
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
  const validated = await validateArchiveBytes(bytesFromBase64(legacyBase64));
  if (!validated.zipEntries) {
    // Chemin base64 : readStoredAsset attend des entrées ZIP à .getData ;
    // les octets déjà vérifiés en mémoire servent d'adaptateur, sans relecture.
    validated.zipEntries = (validated.archive.manifest.assets || []).map(asset => ({
      filename: asset.archivePath,
      getData: async () => validated.archive.entries.get(asset.resourceRef)
    }));
  }
  return validated;
}

function activeMaintenanceLock(lock, now = Date.now()) {
  return Boolean(lock) && (lock.expiresAt == null
    || Number(lock.expiresAt?.toMillis?.() ?? lock.expiresAt) > now);
}

function activeMaintenanceLease(lock, now = Date.now()) {
  return lock?.kind === "backup-restore" && lock.expiresAt === null
    && Number(lock.leaseExpiresAt?.toMillis?.() ?? lock.leaseExpiresAt) > now;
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
    const resumingOwnInterruptedLock = currentLock?.kind === "backup-restore"
      && currentLock.operationId === operationIdValue && currentLock.state === "interrupted"
      && operation.status === "interrupted" && !activeMaintenanceLease(currentLock);
    if (currentLock && !resumingOwnInterruptedLock) {
      throw new HttpsError("aborted", "Une autre restauration détient le verrou de maintenance.");
    }
    transaction.set(MAINTENANCE_LOCK_REF, {
      kind: "backup-restore",
      operationId: operationIdValue,
      leaseToken,
      acquiredAt: currentLock?.operationId === operationIdValue ? currentLock.acquiredAt : new Date(),
      expiresAt: null,
      leaseExpiresAt: new Date(Date.now() + 240_000),
      state: "running"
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
    if (!activeMaintenanceLease(current) || current.operationId !== operationIdValue || current.leaseToken !== leaseToken) {
      throw new Error("Le verrou de maintenance a expiré ou appartient à une autre opération.");
    }
    transaction.update(MAINTENANCE_LOCK_REF, { leaseExpiresAt: new Date(Date.now() + 240_000) });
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
    if (!activeMaintenanceLease(lock) || lock.operationId !== operationIdValue || lock.leaseToken !== leaseToken
      || operation?.leaseToken !== leaseToken || operation.status !== "running") {
      throw new Error("La restauration a perdu son verrou avant la finalisation.");
    }
    transaction.update(operationRef, result);
    transaction.update(MAINTENANCE_LOCK_REF, { state: "verified", leaseExpiresAt: null, leaseToken: FieldValue.delete() });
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
    if (lock?.operationId !== operationIdValue || lock.leaseToken !== leaseToken || lock.expiresAt !== null) return false;
    transaction.update(MAINTENANCE_LOCK_REF, { state: "interrupted", leaseExpiresAt: null, leaseToken: FieldValue.delete() });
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

async function recoverExpiredMaintenanceLease(operationRef, operationIdValue) {
  return db.runTransaction(async transaction => {
    const [lockSnapshot, operationSnapshot] = await Promise.all([
      transaction.get(MAINTENANCE_LOCK_REF),
      transaction.get(operationRef)
    ]);
    const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
    if (operation?.status !== "running") return operation;
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (lock?.kind !== "backup-restore" || lock.operationId !== operationIdValue
      || lock.expiresAt !== null || lock.state !== "running"
      || !lock.leaseToken || operation.leaseToken !== lock.leaseToken
      || typeof lock.acquiredAt?.toMillis !== "function"
      || !lock.leaseExpiresAt?.toMillis || lock.leaseExpiresAt.toMillis() > Date.now()) {
      throw new HttpsError("failed-precondition", "Le bail actif ou le gel ne permet pas une récupération.");
    }
    const confirmationToken = randomBytes(32).toString("base64url");
    const updatedAt = new Date();
    transaction.update(MAINTENANCE_LOCK_REF, {
      state: "interrupted", leaseExpiresAt: null, leaseToken: FieldValue.delete()
    });
    transaction.update(operationRef, {
      status: "interrupted", confirmationToken, leaseToken: FieldValue.delete(), updatedAt,
      lastErrorCode: "lease-expired-recovered",
      anomalies: FieldValue.arrayUnion({ code: "lease-expired-recovered", at: updatedAt })
    });
    return { ...operation, status: "interrupted", confirmationToken };
  });
}

async function runCreateOnlyBatch(records, operationIdValue, leaseToken) {
  if (records.length > RESTORE_BATCH_SIZE) throw new Error("Lot interne supérieur à la limite.");
  const refs = records.map(row => db.doc(`${row.collection}/${row.id}`));
  return db.runTransaction(async transaction => {
    const lockSnapshot = await transaction.get(MAINTENANCE_LOCK_REF);
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (!activeMaintenanceLease(lock) || lock.operationId !== operationIdValue || lock.leaseToken !== leaseToken) {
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

async function executeRestore({ request, operator, operationRef, operation, validated, restorePhases }) {
  if (request.data.confirmed !== true || request.data.confirmationToken !== operation.confirmationToken) {
    throw new HttpsError("failed-precondition", "Confirmation invalide ou déjà utilisée.");
  }
  const phases = restorePhases || buildRestorePhases(validated);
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
  let createdCount = Number(operation.createdCount) || 0;
  try {
    const recordBatch = async (records, phaseIndex, phaseName) => {
      const batchCreatedCount = await runCreateOnlyBatch(records, operationRef.id, leaseToken);
      completedBatches++;
      createdCount += batchCreatedCount;
      restoredCount += batchCreatedCount;
      await operationRef.update({
        phaseIndex,
        phase: phaseName,
        completedBatches,
        restoredCount,
        createdCount,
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
    const readDestinationRows = async (collection, ids) => {
      const snapshots = await db.getAll(...ids.map(id => db.doc(`${collection}/${id}`)));
      return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
    };
    await verifyManifestDestination(validated.archive.manifest, readDestinationRows);
    await verifyManifestFragments(validated.archive.manifest, readDestinationRows);
    await verifyDestinationMentions(validated.archive.manifest, readDestinationRows);
    await verifyDestinationReferences(validated.archive.manifest, readDestinationRows);
    await verifyNoExtraDestination(validated.archive.manifest, async collection => {
      const snapshot = await db.collection(collection).limit(5001).get();
      if (snapshot.size > 5000) throw new Error(`Destination ${collection} dépasse la limite d’inspection sécurisée.`);
      return snapshot.docs.map(document => document.id);
    });
    await finishMaintenanceOperation(operationRef, operationRef.id, leaseToken, {
      status: "succeeded",
      completedAt: new Date(),
      verifiedCount: finalCount,
      createdCount,
      updatedAt: new Date(),
      confirmationToken: FieldValue.delete(),
      anomalies: []
    });
    if (operation.storageObjectPath) {
      try { await restoreStorage().file(operation.storageObjectPath).delete({ ignoreNotFound: true }); }
      catch (cleanupError) { console.error("Nettoyage archive temporaire différé", cleanupError?.code || "storage-cleanup"); }
    }
    return { operationId: operationRef.id, status: "succeeded", restoredCount: finalCount, verifiedCount: finalCount, createdCount, phases: phases.map(item => item.name) };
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
  return { operationId: id, storageObjectPath: objectPath, expiresAt: expiresAt.toISOString(), maxBytes: RESTORE_MAX_STORAGE_ARCHIVE_BYTES };
}

async function inspectUploadedArchive(request, operator) {
  const sourceRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
  const snapshot = await sourceRef.get();
  const source = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  if (!source || source.operatorUid !== operator.uid || source.operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération de transfert inconnue.");
  }
  if (source.status === "prepared" && source.selectiveOperationId) {
    const journalSnapshot = await db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(source.selectiveOperationId).get();
    const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
    if (!journal || journal.operatorUid !== operator.uid || journal.operatorEmail !== operator.email
      || journal.storageSourceOperationId !== source.id) {
      return { state: "unavailable", reasonCode: "operation-link-unverified" };
    }
    return {
      state: "prepared", mode: "selective", operationId: journalSnapshot.id,
      sourceOperationId: source.id, status: journal.status,
      archiveSha256: source.archiveSha256 || journal.archiveSha256
    };
  }
  if (source.status === "prepared") {
    return {
      state: "prepared", mode: "full", operationId: source.id,
      sourceOperationId: source.id, status: source.status,
      archiveSha256: source.archiveSha256 || null
    };
  }
  if (source.status !== "uploading") {
    return { state: "unavailable", reasonCode: `operation-${String(source.status || "unknown").slice(0, 24)}` };
  }
  if (Date.now() > Number(source.expiresAt?.toMillis?.() ?? source.expiresAt)) {
    return { state: "unavailable", reasonCode: "transfer-expired" };
  }
  if (source.storageObjectPath !== `backupRestore/${operator.uid}/${source.id}/archive.zip`) {
    return { state: "unavailable", reasonCode: "transfer-path-invalid" };
  }
  let metadata;
  try {
    [metadata] = await restoreStorage().file(source.storageObjectPath).getMetadata();
  } catch (error) {
    if (error?.code === 404 || error?.code === "404" || error?.code === "storage/object-not-found") {
      return { state: "incomplete", reasonCode: "object-not-available" };
    }
    throw error;
  }
  const sizeBytes = Number(metadata.size);
  if (metadata.contentType !== "application/zip" || !Number.isSafeInteger(sizeBytes)
    || sizeBytes <= 0 || sizeBytes > RESTORE_MAX_STORAGE_ARCHIVE_BYTES
    || metadata.metadata?.operatorUid !== operator.uid
    || metadata.metadata?.operationId !== source.id) {
    return { state: "unavailable", reasonCode: "object-metadata-mismatch" };
  }
  return {
    state: "uploaded", mode: "selective-or-full", operationId: source.id,
    sourceOperationId: source.id, sizeBytes, generation: String(metadata.generation),
    expiresAt: source.expiresAt?.toDate?.().toISOString?.() || null
  };
}

async function prepareUploadedArchive(request, operator, diagnostics = null) {
  const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
  const snapshot = await (diagnostics
    ? preflightStage(diagnostics, "operation-record", () => operationRef.get())
    : operationRef.get());
  if (!snapshot.exists || snapshot.data().operatorUid !== operator.uid
    || snapshot.data().operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération de transfert inconnue.");
  }
  const operation = { id: snapshot.id, ...snapshot.data() };
  if (operation.status !== "uploading" || Date.now() > operation.expiresAt.toMillis()) {
    throw new HttpsError("failed-precondition", "Le transfert est expiré ou ne peut plus être validé.");
  }
  let file = restoreStorage().file(operation.storageObjectPath);
  const [metadata] = await (diagnostics
    ? preflightStage(diagnostics, "storage-metadata", () => file.getMetadata())
    : file.getMetadata());
  if (metadata.metadata?.operatorUid !== operator.uid
    || metadata.metadata?.operationId !== operation.id
    || metadata.contentType !== "application/zip"
    || Number(metadata.size) <= 0
    || Number(metadata.size) > RESTORE_MAX_STORAGE_ARCHIVE_BYTES) {
    throw new HttpsError("failed-precondition", "Archive absente ou hors des limites autorisées.");
  }
  file = restoreStorage().file(operation.storageObjectPath, { generation: Number(metadata.generation) });
  const opened = await (diagnostics
    ? preflightStage(diagnostics, "zip-directory", () => openStoredZip(file, Number(metadata.size)))
    : openStoredZip(file, Number(metadata.size)));
  try {
    const validated = await (diagnostics
      ? preflightStage(diagnostics, "archive-validation", () => validateStoredZip(opened))
      : validateStoredZip(opened));
    const digest = createHash("sha256");
    await (diagnostics ? preflightStage(diagnostics, "archive-fingerprint", async () => {
      for await (const chunk of file.createReadStream()) digest.update(chunk);
    }) : (async () => {
      for await (const chunk of file.createReadStream()) digest.update(chunk);
    })());
    validated.sha256 = digest.digest("hex");
    validated.storageObjectGeneration = String(metadata.generation);
    if (request.data.expectedArchiveSha256
      && validated.sha256 !== request.data.expectedArchiveSha256) {
      throw new HttpsError("failed-precondition", "L’archive transférée diffère du fichier sélectionné.");
    }
    const phases = await (diagnostics
      ? preflightStage(diagnostics, "restore-plan", async () => buildRestorePhases(validated))
      : Promise.resolve(buildRestorePhases(validated)));
    const destinationMatchedCount = await (diagnostics
      ? preflightStage(diagnostics, "destination-check", () => assertEmptyOrExactDestination(phases))
      : assertEmptyOrExactDestination(phases));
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
      destinationMatchedCount,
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
    destinationMatchedCount,
    phases: phases.map(phase => ({ name: phase.name, count: phase.records.length })),
    warnings: validated.archive.integrity.warnings
    };
  } finally {
    await opened.zip.close().catch(() => {});
  }
}

async function prepareUploadedSelectiveArchive(request, operator, diagnostics = null) {
  const sourceRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
  const snapshot = await (diagnostics
    ? preflightStage(diagnostics, "operation-record", () => sourceRef.get())
    : sourceRef.get());
  const source = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  if (!source || source.operatorUid !== operator.uid || source.operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération de transfert inconnue.");
  }
  if (source.status !== "uploading" || Date.now() > Number(source.expiresAt?.toMillis?.() ?? source.expiresAt)) {
    throw new HttpsError("failed-precondition", "Le transfert est expiré ou ne peut plus être validé.");
  }
  if (source.storageObjectPath !== `backupRestore/${operator.uid}/${source.id}/archive.zip`) {
    throw new HttpsError("failed-precondition", "Chemin de transfert V6 invalide.");
  }
  const validated = await validateStoredArchive(source, null, diagnostics);
  try {
    if (request.data.expectedArchiveSha256
      && validated.sha256 !== request.data.expectedArchiveSha256) {
      throw new HttpsError("failed-precondition", "L’archive transférée diffère du fichier sélectionné.");
    }
    const plan = await (diagnostics
      ? preflightStage(diagnostics, "selective-plan", () => prepareSelectiveOperation({ request, operator, validated }))
      : prepareSelectiveOperation({ request, operator, validated }));
    const journalRef = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(plan.operationId);
    await (diagnostics
      ? preflightStage(diagnostics, "operation-link", () => db.runTransaction(async transaction => {
        transaction.update(journalRef, { storageSourceOperationId: source.id });
        transaction.update(sourceRef, {
          status: "prepared", selectiveOperationId: plan.operationId,
          archiveSha256: validated.sha256, manifestSha256: validated.manifestDigest,
          storageObjectGeneration: validated.storageObjectGeneration,
          updatedAt: new Date()
        });
      }))
      : db.runTransaction(async transaction => {
        transaction.update(journalRef, { storageSourceOperationId: source.id });
        transaction.update(sourceRef, {
          status: "prepared", selectiveOperationId: plan.operationId,
          archiveSha256: validated.sha256, manifestSha256: validated.manifestDigest,
          storageObjectGeneration: validated.storageObjectGeneration,
          updatedAt: new Date()
        });
      }));
    return { ...plan, storageSourceOperationId: source.id };
  } finally {
    await validated.zipReader?.close().catch(() => {});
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
    const restoreEnvironment = assertRestoreEmulators();
    try {
      assertRestoreActionAllowed(restoreEnvironment, request.data?.action);
    } catch (error) {
      throw new HttpsError("failed-precondition", error.message);
    }
    validateOperationRequest(request.data);
    const operator = await requireRestoreAuthority(request);
    if (request.data.action === "begin-local-upload") {
      return await beginLocalUpload(db, {
        operator, byteLength: request.data.byteLength, formatHint: request.data.formatHint
      });
    }
    if (request.data.action === "append-local-upload-chunk") {
      return await appendLocalUploadChunk(db, { ...request.data, operator });
    }
    if (request.data.action === "resume-local-upload") {
      return await resumeLocalUpload(db, { transferId: request.data.transferId, operator });
    }
    if (request.data.action === "seal-local-upload") {
      return await sealLocalUpload(db, {
        transferId: request.data.transferId, capability: request.data.capability, operator
      });
    }
    if (request.data.action === "cancel-local-upload") {
      return await removeLocalUpload(db, {
        transferId: request.data.transferId, operator, allowBound: true
      });
    }
    if (request.data.action === "preflight-local-streaming-full") {
      return await prepareLocalStreamingFull({ request, operator });
    }
    if (request.data.action === "preflight-local-streaming-selective") {
      return await prepareLocalStreamingSelective({ request, operator });
    }
    if (request.data.action === "resume-local-streaming-full") {
      return await resumeLocalStreamingFull({ operationId: request.data.operationId, operator });
    }
    if (request.data.action === "resume-local-streaming-selective") {
      return await resumeLocalStreamingSelective({ operationId: request.data.operationId, operator });
    }
    if (request.data.action === "execute-local-streaming-full") {
      return await executeLocalStreamingFull({ request, operator });
    }
    if (request.data.action === "execute-local-streaming-selective") {
      return await executeLocalStreamingSelective({ request, operator });
    }
    if (request.data.action === "get-selective-plan-page") {
      return await getSelectivePlanPage(db, {
        operationId: request.data.operationId, planSha256: request.data.planSha256,
        offset: request.data.offset, limit: request.data.limit,
        operatorUid: operator.uid, operatorEmail: operator.email
      });
    }
    if (request.data.action === "update-selective-selection") {
      return await updateSelectiveSelection(db, {
        operationId: request.data.operationId,
        expectedPlanSha256: request.data.expectedPlanSha256,
        expectedSelectionRevision: request.data.expectedSelectionRevision,
        changes: request.data.changes, operatorUid: operator.uid, operatorEmail: operator.email
      });
    }
    if (request.data.action === "active-release-status") {
      const before = await MAINTENANCE_LOCK_REF.get();
      if (!before.exists) return { active: false };
      const lock = before.data();
      if (lock.kind !== "backup-restore" || !/^[0-9a-f-]{36}$/.test(lock.operationId || "")) {
        throw new HttpsError("failed-precondition", "L’état de maintenance doit être vérifié.");
      }
      const status = await readReleaseStatus({ operationId: lock.operationId, operator });
      const after = await MAINTENANCE_LOCK_REF.get();
      if (!after.exists || !after.updateTime.isEqual(before.updateTime)) {
        throw new HttpsError("aborted", "L’état de maintenance a changé ; vérifiez à nouveau.");
      }
      return { active: true, ...status };
    }
    if (request.data.action === "release-status") {
      return await readReleaseStatus({ operationId: request.data.operationId, operator });
    }
    if (request.data.action === "start-upload") return await startArchiveUpload(operator);
    if (request.data.action === "inspect-upload") return await inspectUploadedArchive(request, operator);
    if (request.data.action === "preflight-upload") return await runUploadedPreflight(request, operator, false);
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
      if (operation.selectiveOperationId) {
        const selective = await db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(operation.selectiveOperationId).get();
        const journal = selective.exists ? selective.data() : null;
        if (journal && (journal.operatorUid !== operator.uid
          || !["prepared", "interrupted", "abandoned"].includes(journal.status)
          || Number(journal.nextGroup || 0) > 0)) {
          throw new HttpsError("failed-precondition", "Le transfert est lié à une restauration sélective active ou ayant écrit; l’archive doit être conservée pour vérification ou reprise.");
        }
        if (journal && ["prepared", "interrupted"].includes(journal.status)) {
          await abandonSelectiveRun(db, { operationId: operation.selectiveOperationId, operatorUid: operator.uid });
        }
      }
      if (operation.storageObjectPath) await restoreStorage().file(operation.storageObjectPath).delete({ ignoreNotFound: true });
      await ref.update({ status: "cancelled", cancelledAt: new Date(), confirmationToken: FieldValue.delete() });
      if (operation.transferId) await completeBoundLocalUpload(db, { transferId: operation.transferId, operator });
      return { operationId: ref.id, status: "cancelled" };
    }
    if (request.data.action === "resume") {
      const { operationRef, operation: loadedOperation, validated } = await loadAndVerifyOperation(request, operator);
      try {
        const operation = loadedOperation.status === "running"
          ? await recoverExpiredMaintenanceLease(operationRef, operationRef.id)
          : loadedOperation;
        if (!["prepared", "interrupted"].includes(operation.status)) {
          throw new HttpsError("failed-precondition", `Reprise impossible depuis l’état ${operation.status}.`);
        }
         const phases = buildRestorePhases(validated);
         const destinationMatchedCount = await assertEmptyOrExactDestination(phases, operationRef);
        return {
        operationId: operationRef.id,
        confirmationToken: operation.confirmationToken,
        archiveSha256: validated.sha256,
         archiveVersion: validated.archive.manifest.version,
         objectCount: validated.objectCount,
         assetCount: validated.archive.manifest.assets?.length || 0,
         destinationMatchedCount,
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
      await assertEmptyOrExactDestination(phases);      const id = operationId();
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
    if (request.data.action === "preflight-selective") {
      const validated = await validateArchiveBytes(bytesFromBase64(request.data.archiveBase64));
      return await prepareSelectiveOperation({ request, operator, validated });
    }
    if (request.data.action === "preflight-selective-upload") {
      return await runUploadedPreflight(request, operator, true);
    }
    if (request.data.action === "preflight-streaming-full") {
      const { inspected, validated, phases } = await prepareStreamingFullInput({
        db, file: request.data.archiveFilePath, password: request.data.passphrase,
        expectedProject: LOCAL_PROJECT_ID
      });
      const destinationMatchedCount = await assertEmptyOrExactDestination(phases);
      const id = operationId();
      const confirmationToken = randomBytes(32).toString("base64url");
      const audit = makeRestoreAuditRecord({
        uid: operator.uid, email: operator.email, destination: LOCAL_PROJECT_ID, validated
      });
      const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(id);
      await operationRef.create({
        ...audit, id, archiveFormat: "V96STRM2", streaming: true,
        sourceCaptureAtomic: false, confirmationToken, requestedAt: new Date(),
        updatedAt: new Date(), status: "prepared", destinationMatchedCount,
        phases: phases.map(phase => ({
          name: phase.name, count: phase.records.length
        }))
      });
      return {
        operationId: id, confirmationToken, archiveSha256: inspected.sha256,
        archiveVersion: 2, archiveFormat: "V96STRM2", sourceCaptureAtomic: false,
        capture: validated.archive.manifest.capture, objectCount: validated.objectCount,
        destinationMatchedCount,
        phases: phases.map(phase => ({ name: phase.name, count: phase.records.length }))
      };
    }
    if (request.data.action === "resume-streaming-full") {
      const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
      const snapshot = await operationRef.get();
      if (!snapshot.exists || snapshot.data().operatorUid !== operator.uid
        || snapshot.data().operatorEmail !== operator.email || snapshot.data().streaming !== true
        || snapshot.data().archiveFormat !== "V96STRM2" || snapshot.data().transferId) {
        throw new HttpsError("not-found", "Opération Streaming v2 inconnue.");
      }
      let operation = { id: snapshot.id, ...snapshot.data() };
      if (operation.status === "running") {
        operation = await recoverExpiredMaintenanceLease(operationRef, operationRef.id);
      }
      if (!["prepared", "interrupted"].includes(operation.status)) {
        throw new HttpsError("failed-precondition", `Reprise Streaming v2 impossible depuis l’état ${operation.status}.`);
      }
      return {
        operationId: operationRef.id, confirmationToken: operation.confirmationToken,
        status: operation.status, archiveSha256: operation.archiveSha256,
        nextBatch: operation.completedBatches || 0
      };
    }
    if (request.data.action === "execute-streaming-full") {
      const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(request.data.operationId);
      const snapshot = await operationRef.get();
      const operation = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
      if (!operation || operation.operatorUid !== operator.uid || operation.operatorEmail !== operator.email
        || operation.streaming !== true || operation.archiveFormat !== "V96STRM2" || operation.transferId) {
        throw new HttpsError("not-found", "Opération Streaming v2 inconnue.");
      }
      const { inspected, validated, phases } = await prepareStreamingFullInput({
        db, file: request.data.archiveFilePath, password: request.data.passphrase,
        expectedProject: LOCAL_PROJECT_ID
      });
      if (inspected.sha256 !== operation.archiveSha256) {
        throw new HttpsError("failed-precondition", "L’archive Streaming v2 diffère du plan préparé.");
      }
      await assertEmptyOrExactDestination(phases, operationRef);
      return await executeRestore({
        request, operator, operationRef, operation, validated, restorePhases: phases
      });
    }
    if (request.data.action === "preflight-streaming-selective") {
      return await prepareStreamingSelectiveJournal({
        db, file: request.data.archiveFilePath, password: request.data.passphrase,
        operatorUid: operator.uid, operatorEmail: operator.email, expectedProject: LOCAL_PROJECT_ID
      });
    }
    if (request.data.action === "resume-streaming-selective") {
      const { ref, journal } = await selectiveJournalSnapshot(request, operator);
      if (!journal.streaming || journal.transferId
        || !["prepared", "interrupted"].includes(journal.status)) {
        throw new HttpsError("failed-precondition", "Reprise Streaming v2 impossible depuis l’état courant.");
      }
      return {
        operationId: ref.id, confirmationToken: journal.confirmationToken,
        status: journal.status, nextGroup: journal.nextGroup ?? 0, groupCount: journal.groupCount,
        counts: journal.counts, archiveSha256: journal.archiveSha256
      };
    }
    if (request.data.action === "execute-streaming-selective") {
      const { journal } = await selectiveJournalSnapshot(request, operator);
      if (!journal.streaming || journal.transferId || request.data.confirmed !== true
        || typeof request.data.confirmationToken !== "string") {
        throw new HttpsError("failed-precondition", "Confirmation ou journal Streaming v2 invalide.");
      }
      return await executeStreamingSelectiveJournal({
        db, file: request.data.archiveFilePath, password: request.data.passphrase,
        operationId: request.data.operationId, confirmationToken: request.data.confirmationToken,
        operatorUid: operator.uid, operatorEmail: operator.email,
        resume: journal.status === "interrupted", expectedProject: LOCAL_PROJECT_ID
      });
    }
    if (request.data.action === "execute-selective" || request.data.action === "resume-selective") {
      const { ref: journalRef, journal } = await selectiveJournalSnapshot(request, operator);
      if (request.data.action === "resume-selective") {
        if (!["prepared", "interrupted"].includes(journal.status)) {
          throw new HttpsError("failed-precondition", `Reprise sélective impossible depuis l’état ${journal.status}.`);
        }
        if (Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()
          && !(journal.status === "interrupted" && Number(journal.nextGroup || 0) > 0)) {
          throw new HttpsError("failed-precondition", "Préparation sélective expirée avant toute écriture.");
        }
        return {
          operationId: journalRef.id, confirmationToken: journal.confirmationToken, status: journal.status,
          nextGroup: journal.nextGroup ?? 0, groupCount: journal.groupCount, counts: journal.counts,
          planSha256: journal.planSha256, selectionRevision: journal.selectionRevision || 0,
          storageSourceOperationId: journal.storageSourceOperationId || null
        };
      }
      return await executeSelectiveOperation({ request, operator, journal, journalRef });
    }
    if (request.data.action === "status-selective") {
      const { ref: journalRef, journal } = await selectiveJournalSnapshot(request, operator);
      const { confirmationToken: _privateToken, planGzip: _planGzip, ...safe } = journal;
      return { operationId: journalRef.id, ...safe };
    }
    if (request.data.action === "cancel-selective") {
      const { ref: journalRef, journal } = await selectiveJournalSnapshot(request, operator);
      if (["prepared", "interrupted"].includes(journal.status)) {
        const result = await abandonSelectiveRun(db, { operationId: journalRef.id, operatorUid: operator.uid });
        if (journal.transferId && Number(journal.nextGroup || 0) === 0) {
          await completeBoundLocalUpload(db, { transferId: journal.transferId, operator });
        }
        return result;
      }
      throw new HttpsError("failed-precondition", "Cette opération sélective ne peut plus être abandonnée sans perdre des données restaurées.");
    }
    if (request.data.action === "release-freeze") {
      return await releaseMaintenanceFreeze({ request, operator });
    }
    const { operationRef, operation, validated: boundArchive } = await loadAndVerifyOperation(request, operator);
    if (request.data.action !== "execute") throw new HttpsError("invalid-argument", "Action invalide.");
    return await executeRestore({ request, operator, operationRef, operation, validated: boundArchive });
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("failed-precondition", error.message || "Prévalidation/restauration impossible.");
  }
});

async function prepareLocalStreamingFull({ request, operator }) {
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: request.data.transferId, operator
  });
  const { inspected, validated, phases } = await prepareStreamingFullInput({
    db, file, password: request.data.passphrase, expectedProject: LOCAL_PROJECT_ID
  });
  if (inspected.sha256 !== transfer.archiveSha256) {
    throw new HttpsError("failed-precondition", "L’archive relue diffère de son scellement physique.");
  }
  const destinationMatchedCount = await assertEmptyOrExactDestination(phases);
  const id = operationId();
  const confirmationToken = randomBytes(32).toString("base64url");
  const audit = makeRestoreAuditRecord({
    uid: operator.uid, email: operator.email, destination: LOCAL_PROJECT_ID, validated
  });
  const operationRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(id);
  await operationRef.create({
    ...audit, id, transferId: request.data.transferId, localTransferBound: false,
    archiveFormat: "V96STRM2", streaming: true, sourceCaptureAtomic: false,
    physicalBytes: transfer.declaredBytes, logicalBytes: inspected.inventory.logicalBytes,
    confirmationToken, requestedAt: new Date(), updatedAt: new Date(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    status: "prepared", destinationMatchedCount,
    phases: phases.map(phase => ({ name: phase.name, count: phase.records.length }))
  });
  await bindLocalUpload(db, {
    transferId: request.data.transferId, operator, operationId: id,
    planKind: "full", operationRef
  });
  return {
    operationId: id, transferId: request.data.transferId,
    confirmationToken, archiveSha256: inspected.sha256,
    archiveVersion: 2, archiveFormat: "V96STRM2", sourceCaptureAtomic: false,
    physicalBytes: transfer.declaredBytes, logicalBytes: inspected.inventory.logicalBytes,
    logicalLimitBytes: 64 * 1024 * 1024,
    inspectionState: "cryptographic-and-logical-validation-passed",
    capture: validated.archive.manifest.capture, objectCount: validated.objectCount,
    destinationMatchedCount,
    phases: phases.map(phase => ({ name: phase.name, count: phase.records.length }))
  };
}

async function prepareLocalStreamingSelective({ request, operator }) {
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: request.data.transferId, operator
  });
  const result = await prepareStreamingSelectiveJournal({
    db, file, password: request.data.passphrase,
    operatorUid: operator.uid, operatorEmail: operator.email,
    expectedProject: LOCAL_PROJECT_ID, transferId: request.data.transferId
  });
  if (result.archiveSha256 !== transfer.archiveSha256) {
    throw new HttpsError("failed-precondition", "L’archive relue diffère de son scellement physique.");
  }
  const operationRef = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(result.operationId);
  await bindLocalUpload(db, {
    transferId: request.data.transferId, operator, operationId: result.operationId,
    planKind: "selective", operationRef
  });
  return { ...result, transferId: request.data.transferId };
}

async function ownedLocalFullOperation(operationIdValue, operator) {
  const ref = db.collection(RESTORE_OPERATION_COLLECTION).doc(operationIdValue);
  const snapshot = await ref.get();
  const operation = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  if (!operation || operation.operatorUid !== operator.uid || operation.operatorEmail !== operator.email
    || operation.streaming !== true || operation.archiveFormat !== "V96STRM2"
    || operation.localTransferBound !== true || !operation.transferId) {
    throw new HttpsError("not-found", "Opération locale Streaming v2 inconnue.");
  }
  return { ref, operation };
}

async function ownedLocalSelectiveJournal(operationIdValue, operator) {
  const ref = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(operationIdValue);
  const snapshot = await ref.get();
  const journal = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  if (!journal || journal.operatorUid !== operator.uid || journal.operatorEmail !== operator.email
    || journal.streaming !== true || typeof journal.transferId !== "string"
    || journal.localTransferBound !== true) {
    throw new HttpsError("not-found", "Opération sélective locale inconnue.");
  }
  return { ref, journal };
}

async function resumeLocalStreamingFull({ operationId: operationIdValue, operator }) {
  const { ref, operation: loadedOperation } = await ownedLocalFullOperation(operationIdValue, operator);
  let operation = loadedOperation;
  const restored = Number(operation.restoredCount || 0);
  const expiredWithoutWrites = Number(operation.expiresAt?.toMillis?.() ?? operation.expiresAt) <= Date.now()
    && !(operation.status === "interrupted" && restored > 0);
  if (expiredWithoutWrites) {
    throw new HttpsError("failed-precondition", "Préparation locale expirée sans écriture.");
  }
  if (operation.status === "running") {
    operation = await recoverExpiredMaintenanceLease(ref, ref.id);
  }
  if (!["prepared", "interrupted"].includes(operation.status)) {
    throw new HttpsError("failed-precondition", `Reprise locale impossible depuis l’état ${operation.status}.`);
  }
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: operation.transferId, operator, operationId: ref.id
  });
  if (transfer.boundOperationId !== ref.id) throw new HttpsError("failed-precondition", "Archive liée à une autre opération.");
  return {
    operationId: ref.id, transferId: transfer.transferId, confirmationToken: operation.confirmationToken,
    status: operation.status, archiveSha256: operation.archiveSha256,
    restoredCount: restored, nextBatch: operation.completedBatches || 0,
    createdCount: Number(operation.createdCount) || 0,
    destinationMatchedCount: Number(operation.destinationMatchedCount) || 0
  };
}

async function resumeLocalStreamingSelective({ operationId: operationIdValue, operator }) {
  const { journal } = await ownedLocalSelectiveJournal(operationIdValue, operator);
  const expiredWithoutWrites = Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()
    && !(journal.status === "interrupted" && Number(journal.nextGroup || 0) > 0);
  if (expiredWithoutWrites) {
    throw new HttpsError("failed-precondition", "Préparation sélective locale expirée sans écriture.");
  }
  if (!["prepared", "interrupted"].includes(journal.status)) {
    throw new HttpsError("failed-precondition", `Reprise sélective impossible depuis l’état ${journal.status}.`);
  }
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: journal.transferId, operator, operationId: journal.id
  });
  return {
    operationId: journal.id, transferId: transfer.transferId,
    confirmationToken: journal.confirmationToken, status: journal.status,
    nextGroup: journal.nextGroup ?? 0, groupCount: journal.groupCount,
    counts: journal.counts, categories: journal.categories,
    planSha256: journal.planSha256, selectionRevision: journal.selectionRevision || 0,
    archiveSha256: journal.archiveSha256
  };
}

async function executeLocalStreamingFull({ request, operator }) {
  const { ref, operation } = await ownedLocalFullOperation(request.data.operationId, operator);
  const expiredWithoutWrites = Number(operation.expiresAt?.toMillis?.() ?? operation.expiresAt) <= Date.now()
    && !(operation.status === "interrupted" && Number(operation.restoredCount || 0) > 0);
  if (!["prepared", "interrupted"].includes(operation.status)
    || expiredWithoutWrites) {
    throw new HttpsError("failed-precondition", "Opération locale absente, expirée ou non exécutable.");
  }
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: operation.transferId, operator, operationId: ref.id
  });
  if (transfer.boundOperationId !== ref.id) throw new HttpsError("failed-precondition", "Archive liée à une autre opération.");
  const { inspected, validated, phases } = await prepareStreamingFullInput({
    db, file, password: request.data.passphrase, expectedProject: LOCAL_PROJECT_ID
  });
  if (inspected.sha256 !== operation.archiveSha256 || inspected.sha256 !== transfer.archiveSha256) {
    throw new HttpsError("failed-precondition", "L’archive locale diffère du plan préparé.");
  }
  await assertEmptyOrExactDestination(phases, ref);
  const result = await executeRestore({
    request, operator, operationRef: ref, operation, validated, restorePhases: phases
  });
  let cleanupPending = false;
  if (result.status === "succeeded") {
    try { await completeBoundLocalUpload(db, { transferId: transfer.transferId, operator }); }
    catch { cleanupPending = true; }
  }
  return cleanupPending ? { ...result, cleanupPending: true } : result;
}

async function executeLocalStreamingSelective({ request, operator }) {
  const { journal } = await ownedLocalSelectiveJournal(request.data.operationId, operator);
  const expiredWithoutWrites = Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()
    && !(journal.status === "interrupted" && Number(journal.nextGroup || 0) > 0);
  if (!["prepared", "interrupted"].includes(journal.status)
    || expiredWithoutWrites) {
    throw new HttpsError("failed-precondition", "Journal sélectif absent, expiré ou non exécutable.");
  }
  const { transfer, file } = await resolveSealedLocalUpload(db, {
    transferId: journal.transferId, operator, operationId: journal.id
  });
  if (transfer.boundOperationId !== journal.id) throw new HttpsError("failed-precondition", "Archive liée à une autre opération.");
  const result = await executeStreamingSelectiveJournal({
    db, file, password: request.data.passphrase,
    operationId: journal.id, confirmationToken: request.data.confirmationToken,
    operatorUid: operator.uid, operatorEmail: operator.email,
    resume: journal.status === "interrupted", expectedProject: LOCAL_PROJECT_ID
  });
  let cleanupPending = false;
  if (result.status === "verified") {
    try { await completeBoundLocalUpload(db, { transferId: transfer.transferId, operator }); }
    catch { cleanupPending = true; }
  }
  return cleanupPending ? { ...result, cleanupPending: true } : result;
}

/* Mode sélectif C1 : uniquement l'émulateur fictif local, plan qualifié lié à
   l'archive et à la destination, gel partagé avec le moteur historique,
   confirmation unique, journal et reprise. Le moteur create-only historique
   reste inchangé. */
async function selectiveJournalSnapshot(request, operator) {
  const ref = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(request.data.operationId);
  const snapshot = await ref.get();
  const journal = snapshot.exists ? snapshot.data() : null;
  if (!journal || journal.operatorUid !== operator.uid || journal.operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération sélective inconnue.");
  }
  return { ref, journal };
}

async function selectiveRecords(validated) {
  const base = buildRestorePhases(validated).flatMap(phase => phase.records);
  return [...base, ...await selectiveChunkRecordsAsync(validated)];
}

async function prepareSelectiveOperation({ request, operator, validated }) {
  const records = await selectiveRecords(validated);
  return prepareSelectiveJournal({ db, validated, records, operatorUid: operator.uid, operatorEmail: operator.email });
}

async function executeSelectiveOperation({ request, operator, journal, journalRef }) {
  assertSelectiveEnvironment();
  if (!["prepared", "interrupted"].includes(journal.status)) {
    throw new HttpsError("failed-precondition", `Mode sélectif non exécutable depuis l’état ${journal.status}.`);
  }
  if (Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()
    && !(journal.status === "interrupted" && Number(journal.nextGroup || 0) > 0)) {
    throw new HttpsError("failed-precondition", "Préparation sélective expirée avant toute écriture.");
  }
  const validated = journal.storageSourceOperationId
    ? await (async () => {
      const sourceRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(journal.storageSourceOperationId);
      const sourceSnapshot = await sourceRef.get();
      const source = sourceSnapshot.exists ? { id: sourceSnapshot.id, ...sourceSnapshot.data() } : null;
      if (!source || source.operatorUid !== operator.uid || source.operatorEmail !== operator.email) {
        throw new HttpsError("not-found", "Archive associée à l’opération sélective introuvable.");
      }
      return validateStoredArchive(source);
    })()
    : await validateArchiveBytes(bytesFromBase64(request.data.archiveBase64));
  if (validated.sha256 !== journal.archiveSha256) {
    await validated.zipReader?.close().catch(() => {});
    throw new HttpsError("failed-precondition", "L’archive ne correspond pas à l’opération sélective préparée.");
  }
  const plan = deserializePlan(journal.planGzip, journal.planSha256);
  const records = await selectiveRecords(validated);
  const readRows = async (pathsOrCollection, ids) => {
    if (Array.isArray(pathsOrCollection)) {
      const snapshots = await db.getAll(...pathsOrCollection.map(path => {
        const [collection, id] = path.split("/");
        return db.doc(`${collection}/${id}`);
      }));
      return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
    }
    const snapshots = await db.getAll(...ids.map(id => db.doc(`${pathsOrCollection}/${id}`)));
    return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
  };
  const leaseToken = await acquireSelectiveLease(db, {
    operationId: journalRef.id, planSha256: journal.planSha256,
    confirmationToken: request.data.confirmationToken, resume: journal.status === "interrupted"
  });
  let executedGroups = 0;
  try {
    const run = await runSelectiveGroups(db, { operationId: journalRef.id, plan, records, leaseToken });
    executedGroups = run.executedGroups;
    const verified = await verifySelectiveDestination(plan, readRows);
    await verifySelectiveFragments(plan, validated.archive.manifest, readRows);
    await finishSelectiveRun(db, { operationId: journalRef.id, leaseToken });
    if (journal.storageSourceOperationId) {
      const sourceRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(journal.storageSourceOperationId);
      try {
        await restoreStorage().file(`backupRestore/${operator.uid}/${journal.storageSourceOperationId}/archive.zip`).delete({ ignoreNotFound: true });
        await sourceRef.update({ status: "succeeded", completedAt: new Date(), updatedAt: new Date(), confirmationToken: FieldValue.delete() });
      } catch {
        // Le journal vérifié demeure autoritatif si le nettoyage temporaire échoue.
      }
    }
    return { operationId: journalRef.id, status: "succeeded", ...run, verifiedCount: verified };
  } catch (error) {
    const interrupted = await interruptSelectiveRun(db, { operationId: journalRef.id, leaseToken, error });
    if (!interrupted) throw new HttpsError("aborted", "Le bail sélectif a été remplacé ; aucune écriture supplémentaire n’a été effectuée.");
    throw new HttpsError("aborted", `Mode sélectif interrompu après ${executedGroups} groupe(s) ; les données partielles sont conservées et reprenables avec la même archive. ${error.message}`);
  } finally {
    await validated.zipReader?.close().catch(() => {});
  }
}

export const restoreSelectiveActions = { prepareSelectiveOperation, executeSelectiveOperation };

function evaluateReleaseEligibility(status, {
  anomalies = [], nextGroup = 0, restoredCount = 0
} = {}) {
  if (Array.isArray(anomalies) && anomalies.length) {
    return { eligible: false, writes: Number(nextGroup) > 0 || Number(restoredCount) > 0,
      reasonCodes: ["unresolved-anomalies"] };
  }
  if (status === "succeeded" || status === "verified") {
    return { eligible: true, writes: Number(nextGroup) > 0 || Number(restoredCount) > 0, reasonCodes: [] };
  }
  if (status === "abandoned") {
    const writes = Number(nextGroup) > 0 || Number(restoredCount) > 0;
    return writes
      ? { eligible: false, writes, reasonCodes: ["abandoned-after-writes"] }
      : { eligible: true, writes: false, reasonCodes: [] };
  }
  const reason = status === "running" ? "operation-running"
    : status === "interrupted" ? "verification-required" : "operation-not-verified";
  return { eligible: false, writes: Number(nextGroup) > 0 || Number(restoredCount) > 0, reasonCodes: [reason] };
}

function operationPairSnapshots(historicalSnapshot, selectiveSnapshot, operationIdValue, operator) {
  if (historicalSnapshot.exists === selectiveSnapshot.exists) {
    throw new HttpsError("not-found", "Opération éligible à la réouverture inconnue.");
  }
  const snapshot = historicalSnapshot.exists ? historicalSnapshot : selectiveSnapshot;
  const operation = snapshot.data();
  if (snapshot.id !== operationIdValue || operation.operatorUid !== operator.uid
    || operation.operatorEmail !== operator.email) {
    throw new HttpsError("not-found", "Opération éligible à la réouverture inconnue.");
  }
  return { ref: snapshot.ref, operation, kind: historicalSnapshot.exists ? "full" : "selective" };
}

function eligibilityDetails(operation, kind) {
  return evaluateReleaseEligibility(operation.status, {
    anomalies: operation.anomalies,
    nextGroup: kind === "selective" ? operation.nextGroup : 0,
    restoredCount: kind === "full" ? operation.restoredCount : 0
  });
}

function lockMatchesOperation(operation, lock) {
  const expected = {
    running: "running",
    interrupted: "interrupted",
    succeeded: "verified",
    verified: "verified",
    abandoned: "interrupted"
  }[operation.status];
  return expected === lock.state;
}

function lockReleaseReasons(lock, operationIdValue, now = Date.now()) {
  if (!lock) return [];
  const reasons = [];
  if (lock.operationId !== operationIdValue) reasons.push("other-maintenance-lock");
  if (lock.kind !== "backup-restore") reasons.push("inconsistent-maintenance-lock");
  if (lock.state === "running") reasons.push("operation-running");
  if (Number(lock.leaseExpiresAt?.toMillis?.() ?? lock.leaseExpiresAt) > now) reasons.push("active-lease");
  return [...new Set(reasons)];
}

async function readReleaseStatus({ operationId: operationIdValue, operator }) {
  const historicalRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(operationIdValue);
  const selectiveRef = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(operationIdValue);
  const [historicalSnapshot, selectiveSnapshot, lockSnapshot] = await Promise.all([
    historicalRef.get(), selectiveRef.get(), MAINTENANCE_LOCK_REF.get()
  ]);
  const { operation, kind } = operationPairSnapshots(
    historicalSnapshot, selectiveSnapshot, operationIdValue, operator
  );
  const decision = eligibilityDetails(operation, kind);
  const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
  const lockReasons = lockReleaseReasons(lock, operationIdValue);
  if (lock && !lockMatchesOperation(operation, lock)) {
    lockReasons.push("inconsistent-maintenance-lock");
  }
  const reasonCodes = [...new Set([...decision.reasonCodes, ...lockReasons])];
  return {
    operationId: operationIdValue, status: operation.status,
    eligible: decision.eligible && reasonCodes.length === 0,
    reasonCodes,
    unresolvedAnomalyCount: Array.isArray(operation.anomalies) ? operation.anomalies.length : 0,
    writesObserved: decision.writes,
    lockState: lock ? (lock.operationId === operationIdValue ? lock.state || "unknown" : "other-operation") : "absent",
    blockedBeforeWrites: Number(operation.counts?.blocked || 0),
    plannedExclusionCount: Number(operation.forcedExclusionCount || 0),
    observedAt: new Date().toISOString()
  };
}

async function assertReleaseAuthorityInTransaction(transaction, operator, request) {
  if (request.auth?.token?.email_verified !== true || !allowedOperatorEmails().has(operator.email)) {
    throw new HttpsError("permission-denied", "Autorisation de restauration révoquée.");
  }
  const [userSnapshot, accessSnapshot] = await Promise.all([
    transaction.get(db.doc(`users/${operator.uid}`)),
    transaction.get(db.doc("settings/access"))
  ]);
  const approvedAdmin = userSnapshot.exists
    && userSnapshot.data().status === "approved" && userSnapshot.data().role === "admin";
  const primaryAdmin = accessSnapshot.exists && accessSnapshot.data().primaryAdminUid === operator.uid;
  if (!approvedAdmin && !primaryAdmin) {
    throw new HttpsError("permission-denied", "Les droits administrateur ont changé; réouverture refusée.");
  }
}

async function releaseMaintenanceFreeze({ request, operator }) {
  const operationIdValue = request.data.operationId;
  const historicalRef = db.collection(RESTORE_OPERATION_COLLECTION).doc(operationIdValue);
  const selectiveRef = db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(operationIdValue);
  return db.runTransaction(async transaction => {
    const [historicalSnapshot, selectiveSnapshot, lockSnapshot] = await Promise.all([
      transaction.get(historicalRef), transaction.get(selectiveRef), transaction.get(MAINTENANCE_LOCK_REF)
    ]);
    await assertReleaseAuthorityInTransaction(transaction, operator, request);
    const { ref, operation, kind } = operationPairSnapshots(
      historicalSnapshot, selectiveSnapshot, operationIdValue, operator
    );
    const decision = eligibilityDetails(operation, kind);
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    const lockReasons = lockReleaseReasons(lock, operationIdValue);
    if (lock && !lockMatchesOperation(operation, lock)) {
      lockReasons.push("inconsistent-maintenance-lock");
    }
    const reasons = [...new Set([...decision.reasonCodes, ...lockReasons])];
    if (!decision.eligible || reasons.length) {
      if (reasons.includes("unresolved-anomalies")) {
        throw new HttpsError("failed-precondition", "Anomalies non résolues : la réouverture est refusée.");
      }
      if (reasons.includes("active-lease") || reasons.includes("operation-running")) {
        throw new HttpsError("failed-precondition", "Le bail de restauration est actif ; la réouverture est refusée.");
      }
      if (reasons.includes("other-maintenance-lock")) {
        throw new HttpsError("failed-precondition", "Le gel de maintenance appartient à une autre opération.");
      }
      if (reasons.includes("inconsistent-maintenance-lock")) {
        throw new HttpsError("failed-precondition", "Le journal et le gel de maintenance sont incohérents.");
      }
      if (reasons.includes("abandoned-after-writes")) {
        throw new HttpsError("failed-precondition", "Abandon avec écritures : la réouverture est refusée.");
      }
      throw new HttpsError("failed-precondition", `État non vérifié (${operation.status}) : la réouverture est refusée.`);
    }
    if (!lock) {
      transaction.update(ref, {
        maintenanceRelease: {
          releasedAt: new Date(), releasedBy: operator.uid,
          reason: typeof request.data.reason === "string" ? request.data.reason : ""
        }
      });
      return { operationId: operationIdValue, status: "released", alreadyReleased: true };
    }
    if (lock.operationId !== operationIdValue) {
      throw new HttpsError("failed-precondition", "Le gel de maintenance appartient à une autre opération.");
    }
    transaction.delete(MAINTENANCE_LOCK_REF);
    transaction.update(ref, {
      maintenanceRelease: {
        releasedAt: new Date(), releasedBy: operator.uid,
        reason: typeof request.data.reason === "string" ? request.data.reason : ""
      }
    });
    return { operationId: operationIdValue, status: "released", previousState: lock.state };
  });
}

// Point d’injection interne au banc d’émulateur pour simuler une révocation
// entre l’autorisation d’entrée et la transaction de libération. Non callable.
export const releaseFreezeTestHooks = Object.freeze({ releaseMaintenanceFreeze });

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
