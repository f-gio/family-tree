import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, realpath, readdir, unlink, rmdir, chmod } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

const execFileAsync = promisify(execFile);
export const LOCAL_UPLOAD_COLLECTION = "restoreLocalTransfers";
export const LOCAL_UPLOAD_CHUNK_BYTES = 512 * 1024;
export const LOCAL_UPLOAD_MAX_BYTES = 512 * 1024 * 1024;
export const LOCAL_UPLOAD_MAX_RESERVED_BYTES = 512 * 1024 * 1024;
export const LOCAL_UPLOAD_MAX_CONCURRENT = 1;
export const LOCAL_UPLOAD_TTL_MS = 60 * 60 * 1000;
const QUOTA_REF_PATH = "settings/restoreLocalUploadsQuota";
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const sha256 = value => createHash("sha256").update(value).digest("hex");
const storageRoot = (env = process.env) => resolve(env.LOCALAPPDATA || tmpdir(), "Temp", "opencode", "restore-spool");
const transferDirectory = (id, env = process.env) => join(storageRoot(env), `transfer-${id}`);
const transferFile = (id, env = process.env) => join(transferDirectory(id, env), "archive.bin");
const quotaRef = db => db.doc(QUOTA_REF_PATH);
const transferRef = (db, id) => db.collection(LOCAL_UPLOAD_COLLECTION).doc(id);
const isExpired = (transfer, now = Date.now()) =>
  Number(transfer.expiresAt?.toMillis?.() ?? transfer.expiresAt) <= now;

function assertLocalEnvironment(env = process.env) {
  const local = value => /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):\d+$/.test(value || "");
  if (env.FUNCTIONS_EMULATOR !== "true" || (env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT) !== "demo-b3b-local"
    || !local(env.FIRESTORE_EMULATOR_HOST) || !local(env.FIREBASE_AUTH_EMULATOR_HOST)
    || !local(env.STORAGE_EMULATOR_HOST)) {
    throw new Error("Transfert local refusé hors des émulateurs fictifs.");
  }
}

function genericDiskError() {
  const error = new Error("TRANSFERT_DISQUE: stockage temporaire indisponible.");
  error.code = "TRANSFER_DISK";
  return error;
}

async function assertOrdinaryDirectory(path, allowMissing = false) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw genericDiskError();
    const actual = await realpath(path);
    if (actual !== resolve(path)) throw genericDiskError();
    return actual;
  } catch (error) {
    if (allowMissing && error?.code === "ENOENT") return null;
    if (error?.code === "TRANSFER_DISK") throw error;
    throw genericDiskError();
  }
}

async function applyPrivateAcl(path, platform = process.platform, env = process.env) {
  try {
    if (platform === "win32") {
      const username = env.USERNAME;
      const domain = env.USERDOMAIN;
      if (!username || !domain) throw genericDiskError();
      const account = `${domain}\\${username}`;
      await execFileAsync("icacls.exe", [
        path, "/inheritance:r", "/grant:r",
        `${account}:(OI)(CI)F`, "SYSTEM:(OI)(CI)F"
      ], { windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 });
    } else {
      await chmod(path, 0o700);
      const info = await lstat(path);
      if ((info.mode & 0o777) !== 0o700) throw genericDiskError();
    }
  } catch {
    throw genericDiskError();
  }
}

async function ensureSpoolRoot(env = process.env) {
  const approved = resolve(env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
  const root = storageRoot(env);
  try {
    const approvedReal = await realpath(approved);
    if (approvedReal !== approved || !(await lstat(approved)).isDirectory() || (await lstat(approved)).isSymbolicLink()) {
      throw genericDiskError();
    }
    const existing = await assertOrdinaryDirectory(root, true);
    if (!existing) {
      await mkdir(root, { mode: 0o700 });
    }
    // Le réappliquer aussi à une racine préexistante empêche qu’une ACL
    // élargie permette l’injection d’un sous-répertoire ou d’un lien.
    await applyPrivateAcl(root);
    const rootReal = await assertOrdinaryDirectory(root);
    const path = relative(approvedReal, rootReal);
    if (!path || path === ".." || path.startsWith(`..${sep}`) || resolve(approvedReal, path) !== rootReal) {
      throw genericDiskError();
    }
    return rootReal;
  } catch (error) {
    if (error?.code === "TRANSFER_DISK") throw error;
    throw genericDiskError();
  }
}

async function assertTransferFile(id, env = process.env, { allowMissing = false } = {}) {
  if (!ID_PATTERN.test(id || "")) throw new Error("TRANSFERT_INCONNU: identifiant invalide.");
  const root = await ensureSpoolRoot(env);
  const directory = transferDirectory(id, env);
  const file = transferFile(id, env);
  try {
    const directoryReal = await assertOrdinaryDirectory(directory, allowMissing);
    if (!directoryReal) return null;
    const fileInfo = await lstat(file);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw genericDiskError();
    const fileReal = await realpath(file);
    if (fileReal !== file || dirname(fileReal) !== directoryReal || !fileReal.startsWith(`${root}${sep}`)) {
      throw genericDiskError();
    }
    return { directory: directoryReal, file: fileReal, size: fileInfo.size };
  } catch (error) {
    if (error?.code === "TRANSFER_DISK") throw error;
    throw genericDiskError();
  }
}

async function createTransferFile(id, env = process.env) {
  const root = await ensureSpoolRoot(env);
  const directory = transferDirectory(id, env);
  try {
    await mkdir(directory, { mode: 0o700 });
    await applyPrivateAcl(directory);
    const info = await lstat(directory);
    const directoryReal = await realpath(directory);
    if (!info.isDirectory() || info.isSymbolicLink()
      || directoryReal !== directory || !directoryReal.startsWith(`${root}${sep}`)) {
      throw genericDiskError();
    }
    const handle = await open(transferFile(id, env), fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    try { await handle.sync(); } finally { await handle.close(); }
    await assertTransferFile(id, env);
  } catch {
    await removeTransferFiles(id, env).catch(() => {});
    throw genericDiskError();
  }
}

async function removeTransferFiles(id, env = process.env) {
  const target = await assertTransferFile(id, env, { allowMissing: true });
  if (!target) return;
  await unlink(target.file);
  await rmdir(target.directory);
}

async function readFileDigest(path) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest("hex") };
}

function decodeChunk(input) {
  if (typeof input.chunkBase64 !== "string" || input.chunkBase64.length > Math.ceil(LOCAL_UPLOAD_CHUNK_BYTES / 3) * 4
    || !HASH_PATTERN.test(input.chunkSha256 || "")) {
    throw new Error("TRANSFER_LIMIT: bloc invalide ou trop volumineux.");
  }
  const bytes = Buffer.from(input.chunkBase64, "base64");
  if (!bytes.length || bytes.length > LOCAL_UPLOAD_CHUNK_BYTES
    || bytes.toString("base64") !== input.chunkBase64 || sha256(bytes) !== input.chunkSha256) {
    throw new Error("TRANSFER_CHUNK_INTEGRITY: intégrité du bloc invalide.");
  }
  return bytes;
}

function detectedFormat(header) {
  if (header.subarray(0, 8).toString("ascii") === "V96STRM2") return "V96STRM2";
  if (header.length >= 4 && header[0] === 0x50 && header[1] === 0x4b
    && [0x03, 0x05, 0x07].includes(header[2]) && [0x04, 0x06, 0x08].includes(header[3])) return "V6-ZIP";
  return "unknown";
}

async function writeAll(path, bytes, offset) {
  let handle;
  try {
    const checked = await assertTransferFile(path.id);
    handle = await open(checked.file, "r+");
    let written = 0;
    while (written < bytes.length) {
      const result = await handle.write(bytes, written, bytes.length - written, offset + written);
      if (!result.bytesWritten) throw genericDiskError();
      written += result.bytesWritten;
    }
    await handle.sync();
  } catch {
    throw genericDiskError();
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function truncateTo(path, length) {
  let handle;
  try {
    const checked = await assertTransferFile(path.id);
    handle = await open(checked.file, "r+");
    await handle.truncate(length);
    await handle.sync();
  } catch {
    throw genericDiskError();
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function removeExpiredUploads(db, env = process.env) {
  const snapshot = await db.collection(LOCAL_UPLOAD_COLLECTION).get();
  for (const document of snapshot.docs) {
    const transfer = document.data();
    if (!["allocating", "uploading", "sealed", "deleting"].includes(transfer.status)
      || transfer.status !== "deleting" && !isExpired(transfer)) continue;
    await removeLocalUpload(db, {
      transferId: document.id,
      operator: { uid: transfer.operatorUid, email: transfer.operatorEmail },
      env
    });
  }
}

export async function beginLocalUpload(db, {
  operator, byteLength, formatHint = "V96STRM2", chunkBytes = LOCAL_UPLOAD_CHUNK_BYTES, env = process.env
}) {
  assertLocalEnvironment(env);
  if (!Number.isSafeInteger(byteLength) || byteLength <= 0 || byteLength > LOCAL_UPLOAD_MAX_BYTES
    || formatHint !== "V96STRM2" || chunkBytes !== LOCAL_UPLOAD_CHUNK_BYTES) {
    throw new Error("TRANSFER_LIMIT: ce transport local est réservé à Streaming v2, dans ses limites physiques.");
  }
  await removeExpiredUploads(db, env);
  await ensureSpoolRoot(env);
  const id = randomUUID();
  const capability = randomBytes(32).toString("base64url");
  const ref = transferRef(db, id);
  await db.runTransaction(async transaction => {
    const quotaSnapshot = await transaction.get(quotaRef(db));
    const quota = quotaSnapshot.exists ? quotaSnapshot.data() : { activeTransfers: 0, reservedBytes: 0 };
    if (quota.activeTransfers >= LOCAL_UPLOAD_MAX_CONCURRENT
      || quota.reservedBytes + byteLength > LOCAL_UPLOAD_MAX_RESERVED_BYTES) {
      throw new Error("TRANSFER_BUSY: quota temporaire locale atteint.");
    }
    const now = new Date();
    transaction.create(ref, {
      transferId: id, operatorUid: operator.uid, operatorEmail: operator.email,
      formatHint, status: "allocating", declaredBytes: byteLength, receivedBytes: 0, nextSequence: 0,
      capabilitySha256: sha256(capability), createdAt: now,
      expiresAt: new Date(now.getTime() + LOCAL_UPLOAD_TTL_MS),
      lastChunk: null, appendPending: null, archiveSha256: null, formatDetected: null
    });
    transaction.set(quotaRef(db), {
      activeTransfers: quota.activeTransfers + 1,
      reservedBytes: quota.reservedBytes + byteLength,
      updatedAt: now
    });
  });
  try {
    await createTransferFile(id, env);
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const transfer = snapshot.exists ? snapshot.data() : null;
      if (!transfer || transfer.status !== "allocating" || transfer.operatorUid !== operator.uid
        || isExpired(transfer)) throw new Error("TRANSFER_BUSY: allocation locale modifiée ou expirée.");
      transaction.update(ref, { status: "uploading", updatedAt: new Date() });
    });
  } catch (error) {
    await removeLocalUpload(db, { transferId: id, operator, env }).catch(() => {});
    throw error;
  }
  return {
    transferId: id, uploadCapability: capability,
    chunkBytes: LOCAL_UPLOAD_CHUNK_BYTES, nextSequence: 0, receivedBytes: 0,
    totalBytes: byteLength, expiresAt: new Date(Date.now() + LOCAL_UPLOAD_TTL_MS).toISOString()
  };
}

async function getOwnedTransfer(db, { transferId, operator, capability, requireCapability = true }) {
  if (!ID_PATTERN.test(transferId || "")) throw new Error("TRANSFER_UNAUTHORIZED: transfert inconnu.");
  const ref = transferRef(db, transferId);
  const snapshot = await ref.get();
  const transfer = snapshot.exists ? snapshot.data() : null;
  if (!transfer || transfer.operatorUid !== operator.uid || transfer.operatorEmail !== operator.email) {
    throw new Error("TRANSFER_UNAUTHORIZED: transfert inconnu.");
  }
  if (requireCapability) {
    const received = Buffer.from(sha256(String(capability || "")), "hex");
    const expected = Buffer.from(transfer.capabilitySha256 || "", "hex");
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      throw new Error("TRANSFER_UNAUTHORIZED: transfert inconnu.");
    }
  }
  return { ref, transfer };
}

async function recoverPendingAppend(db, ref, transfer, env) {
  if (!transfer.appendPending) return transfer;
  const target = await assertTransferFile(transfer.transferId, env);
  if (target.size < transfer.receivedBytes) {
    throw new Error("TRANSFER_FILE_MISMATCH: le fichier est plus court que l’offset confirmé.");
  }
  if (target.size !== transfer.receivedBytes) await truncateTo({ id: transfer.transferId }, transfer.receivedBytes);
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.appendPending?.token !== transfer.appendPending.token) {
      throw new Error("TRANSFER_BUSY: état d’append modifié.");
    }
    transaction.update(ref, { appendPending: null, updatedAt: new Date() });
  });
  return { ...transfer, appendPending: null };
}

export async function appendLocalUploadChunk(db, {
  transferId, operator, capability, sequence, offset, chunkBase64, chunkSha256, env = process.env
}) {
  assertLocalEnvironment(env);
  const bytes = decodeChunk({ chunkBase64, chunkSha256 });
  const { ref, transfer: loaded } = await getOwnedTransfer(db, { transferId, operator, capability });
  if (isExpired(loaded)) throw new Error("TRANSFER_EXPIRED: transfert expiré.");
  if (loaded.status !== "uploading") throw new Error("TRANSFER_SEQUENCE: transfert non modifiable.");
  if (loaded.appendPending) throw new Error("TRANSFER_BUSY: append à réconcilier; reprendre le transfert.");
  if (loaded.lastChunk && sequence === loaded.lastChunk.sequence && offset === loaded.lastChunk.offset
    && bytes.length === loaded.lastChunk.bytes && chunkSha256 === loaded.lastChunk.sha256) {
    return {
      transferId, nextSequence: loaded.nextSequence, receivedBytes: loaded.receivedBytes,
      totalBytes: loaded.declaredBytes, duplicate: true
    };
  }
  if (!Number.isSafeInteger(sequence) || !Number.isSafeInteger(offset) || offset < 0
    || sequence !== loaded.nextSequence || offset !== loaded.receivedBytes
    || offset + bytes.length > loaded.declaredBytes) {
    throw new Error("TRANSFER_SEQUENCE: séquence ou offset non contigu.");
  }
  const pendingToken = randomUUID();
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.operatorUid !== operator.uid || current.operatorEmail !== operator.email
      || current.status !== "uploading" || current.appendPending
      || current.nextSequence !== sequence || current.receivedBytes !== offset || isExpired(current)) {
      throw new Error("TRANSFER_BUSY: état du transfert modifié.");
    }
    transaction.update(ref, {
      appendPending: { token: pendingToken, sequence, offset, bytes: bytes.length, sha256: chunkSha256 },
      updatedAt: new Date()
    });
  });
  await writeAll({ id: transferId }, bytes, offset);
  const receivedBytes = offset + bytes.length;
  const nextSequence = sequence + 1;
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.appendPending?.token !== pendingToken
      || current.receivedBytes !== offset || current.nextSequence !== sequence) {
      throw new Error("TRANSFER_BUSY: journal d’append modifié.");
    }
    transaction.update(ref, {
      receivedBytes, nextSequence, appendPending: null,
      lastChunk: { sequence, offset, bytes: bytes.length, sha256: chunkSha256 },
      updatedAt: new Date()
    });
  });
  return { transferId, nextSequence, receivedBytes, totalBytes: loaded.declaredBytes, duplicate: false };
}

export async function resumeLocalUpload(db, { transferId, operator, env = process.env }) {
  assertLocalEnvironment(env);
  const { ref, transfer: loaded } = await getOwnedTransfer(db, {
    transferId, operator, requireCapability: false
  });
  if (loaded.status !== "uploading" || isExpired(loaded)) {
    throw new Error(isExpired(loaded) ? "TRANSFER_EXPIRED: transfert expiré." : "TRANSFER_SEQUENCE: transfert non reprenable.");
  }
  let transfer = await recoverPendingAppend(db, ref, loaded, env);
  const capability = randomBytes(32).toString("base64url");
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.operatorUid !== operator.uid || current.status !== "uploading"
      || current.appendPending || current.receivedBytes !== transfer.receivedBytes
      || current.nextSequence !== transfer.nextSequence || isExpired(current)) {
      throw new Error("TRANSFER_BUSY: reprise concurrente ou état expiré.");
    }
    transaction.update(ref, { capabilitySha256: sha256(capability), updatedAt: new Date() });
  });
  return {
    transferId, uploadCapability: capability, chunkBytes: LOCAL_UPLOAD_CHUNK_BYTES,
    nextSequence: transfer.nextSequence, receivedBytes: transfer.receivedBytes,
    totalBytes: transfer.declaredBytes, expiresAt: new Date(
      Number(transfer.expiresAt?.toMillis?.() ?? transfer.expiresAt)
    ).toISOString()
  };
}

export async function sealLocalUpload(db, { transferId, operator, capability, env = process.env }) {
  assertLocalEnvironment(env);
  const { ref, transfer } = await getOwnedTransfer(db, { transferId, operator, capability });
  if (isExpired(transfer)) throw new Error("TRANSFER_EXPIRED: transfert expiré.");
  if (transfer.status === "sealed") {
    return { transferId, status: "sealed", physicalBytes: transfer.declaredBytes,
      archiveSha256: transfer.archiveSha256, formatDetected: transfer.formatDetected };
  }
  if (transfer.status !== "uploading" || transfer.appendPending
    || transfer.receivedBytes !== transfer.declaredBytes) {
    throw new Error("TRANSFER_SEQUENCE: transfert incomplet ou append non réconcilié.");
  }
  const target = await assertTransferFile(transferId, env);
  if (target.size !== transfer.declaredBytes) throw new Error("TRANSFER_FILE_MISMATCH: taille physique divergente.");
  const digest = await readFileDigest(target.file);
  if (digest.bytes !== transfer.declaredBytes) throw new Error("TRANSFER_FILE_MISMATCH: taille physique divergente.");
  const handle = await open(target.file, "r");
  let header;
  try {
    header = Buffer.alloc(24);
    const result = await handle.read(header, 0, header.length, 0);
    header = header.subarray(0, result.bytesRead);
  } finally {
    await handle.close();
  }
  const formatDetected = detectedFormat(header);
  if (formatDetected === "unknown") throw new Error("TRANSFER_FILE_MISMATCH: format d’archive inconnu.");
  if (formatDetected === "V6-ZIP" && transfer.declaredBytes > 100 * 1024 * 1024) {
    throw new Error("TRANSFER_LIMIT: archive V6 supérieure à 100 Mio.");
  }
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    if (!current || current.operatorUid !== operator.uid || current.status !== "uploading"
      || current.receivedBytes !== current.declaredBytes || current.appendPending
      || current.capabilitySha256 !== transfer.capabilitySha256 || isExpired(current)) {
      throw new Error("TRANSFER_BUSY: état de scellement modifié.");
    }
    transaction.update(ref, {
      status: formatDetected === "V96STRM2" ? "sealed" : "v6-existing-transport-required",
      archiveSha256: digest.sha256, formatDetected, sealedAt: new Date(), updatedAt: new Date()
    });
  });
  if (formatDetected !== "V96STRM2") {
    throw new Error("TRANSFER_FORMAT: V6 doit conserver son transport qualifié existant.");
  }
  return { transferId, status: "sealed", physicalBytes: digest.bytes,
    archiveSha256: digest.sha256, formatDetected,
    inspectionState: "physical-sealed-format-detected" };
}

export async function resolveSealedLocalUpload(db, {
  transferId, operator, operationId, env = process.env
}) {
  assertLocalEnvironment(env);
  const { ref, transfer } = await getOwnedTransfer(db, {
    transferId, operator, requireCapability: false
  });
  const allowedState = transfer.status === "sealed" || transfer.status === "bound"
    && transfer.boundOperationId === operationId;
  if (!allowedState || transfer.formatDetected !== "V96STRM2"
    || transfer.status !== "bound" && isExpired(transfer)) {
    throw new Error(transfer.status !== "bound" && isExpired(transfer)
      ? "TRANSFER_EXPIRED: transfert expiré." : "TRANSFER_FILE_MISMATCH: archive non scellée.");
  }
  const target = await assertTransferFile(transferId, env);
  if (target.size !== transfer.declaredBytes) throw new Error("TRANSFER_FILE_MISMATCH: taille physique modifiée.");
  const digest = await readFileDigest(target.file);
  if (digest.bytes !== transfer.declaredBytes || digest.sha256 !== transfer.archiveSha256) {
    throw new Error("TRANSFER_FILE_MISMATCH: archive modifiée après scellement.");
  }
  return { ref, transfer, file: target.file };
}

export async function bindLocalUpload(db, { transferId, operator, operationId, planKind, operationRef }) {
  const { ref } = await getOwnedTransfer(db, { transferId, operator, requireCapability: false });
  await db.runTransaction(async transaction => {
    const [snapshot, operationSnapshot] = await Promise.all([
      transaction.get(ref), transaction.get(operationRef)
    ]);
    const transfer = snapshot.exists ? snapshot.data() : null;
    const operation = operationSnapshot.exists ? operationSnapshot.data() : null;
    if (!operation || operation.transferId !== transferId
      || operation.operatorUid !== operator.uid || operation.operatorEmail !== operator.email) {
      throw new Error("TRANSFER_BUSY: opération à lier incohérente.");
    }
    if (transfer?.status === "bound" && transfer.boundOperationId === operationId
      && transfer.operatorUid === operator.uid) return;
    if (!transfer || transfer.operatorUid !== operator.uid || transfer.status !== "sealed"
      || isExpired(transfer) || transfer.boundOperationId) {
      throw new Error("TRANSFER_BUSY: transfert scellé déjà lié, inconnu ou expiré.");
    }
    const operationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    transaction.update(ref, {
      status: "bound", boundOperationId: operationId, planKind,
      operationExpiresAt, expiresAt: operationExpiresAt, updatedAt: new Date()
    });
    transaction.update(operationRef, { localTransferBound: true, updatedAt: new Date() });
  });
}

async function assertBoundOperationTerminal(db, transfer, operator) {
  const operationId = transfer.boundOperationId;
  if (!ID_PATTERN.test(operationId || "")) throw new Error("TRANSFER_BUSY: opération liée inconnue.");
  const [fullSnapshot, selectiveSnapshot] = await Promise.all([
    db.collection("backupRestoreOperations").doc(operationId).get(),
    db.collection("selectiveRestoreJournals").doc(operationId).get()
  ]);
  if (fullSnapshot.exists === selectiveSnapshot.exists) {
    throw new Error("TRANSFER_BUSY: opération liée ambiguë ou absente.");
  }
  const operation = fullSnapshot.exists ? fullSnapshot.data() : selectiveSnapshot.data();
  if (operation.operatorUid !== operator.uid || operation.operatorEmail !== operator.email
    || operation.transferId !== transfer.transferId) {
    throw new Error("TRANSFER_UNAUTHORIZED: opération liée non vérifiable.");
  }
  const noWrites = fullSnapshot.exists
    ? Number(operation.restoredCount || 0) === 0
    : Number(operation.nextGroup || 0) === 0;
  const anomalies = Array.isArray(operation.anomalies) && operation.anomalies.length > 0;
  const terminal = ["succeeded", "verified", "cancelled"].includes(operation.status)
    || (operation.status === "abandoned" && noWrites && !anomalies);
  if (!terminal || anomalies || (operation.status === "abandoned" && !noWrites)) {
    throw new Error("TRANSFER_BUSY: l’archive est nécessaire à une opération active ou non vérifiée.");
  }
}

export async function removeLocalUpload(db, { transferId, operator, env = process.env, allowBound = false }) {
  const { ref, transfer } = await getOwnedTransfer(db, {
    transferId, operator, requireCapability: false
  });
  if (!["allocating", "uploading", "sealed", "v6-existing-transport-required", "deleting"].includes(transfer.status)
    && !(allowBound && transfer.status === "bound")) {
    throw new Error("TRANSFER_BUSY: le transfert est lié à une opération qui doit être conservée.");
  }
  if (transfer.status === "bound" && allowBound) {
    await assertBoundOperationTerminal(db, transfer, operator);
  }
  if (transfer.status !== "deleting") {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? snapshot.data() : null;
      if (!current || current.operatorUid !== operator.uid || current.status !== transfer.status
        || (current.status === "bound" && !allowBound)) {
        throw new Error("TRANSFER_BUSY: état modifié pendant le nettoyage.");
      }
      transaction.update(ref, { status: "deleting", updatedAt: new Date() });
    });
  }
  await removeTransferFiles(transferId, env);
  await db.runTransaction(async transaction => {
    const [snapshot, quotaSnapshot] = await Promise.all([
      transaction.get(ref), transaction.get(quotaRef(db))
    ]);
    const current = snapshot.exists ? snapshot.data() : null;
    const quota = quotaSnapshot.exists ? quotaSnapshot.data() : { activeTransfers: 0, reservedBytes: 0 };
    if (!current || current.status !== "deleting") return;
    transaction.delete(ref);
    transaction.set(quotaRef(db), {
      activeTransfers: Math.max(0, quota.activeTransfers - 1),
      reservedBytes: Math.max(0, quota.reservedBytes - current.declaredBytes),
      updatedAt: new Date()
    });
  });
  return { transferId, status: "removed" };
}

export async function completeBoundLocalUpload(db, { transferId, operator, env = process.env }) {
  const { transfer } = await getOwnedTransfer(db, {
    transferId, operator, requireCapability: false
  });
  if (transfer.status !== "bound") throw new Error("TRANSFER_BUSY: opération locale non liée.");
  return removeLocalUpload(db, { transferId, operator, env, allowBound: true });
}

export const localUploadTestHelpers = Object.freeze({
  detectedFormat, decodeChunk, ensureSpoolRoot, assertTransferFile, applyPrivateAcl,
  storageRoot, transferDirectory, transferFile
});
