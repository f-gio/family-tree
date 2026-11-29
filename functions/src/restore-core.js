import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { Timestamp } from "firebase-admin/firestore";
import { Reader, TextWriter, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import {
  BACKUP_ARCHIVE_VERSION,
  BACKUP_AUXILIARY_FILE_MAX_BYTES,
  BACKUP_DOCUMENT_INDEX_PATH,
  BACKUP_COLLECTION_NAMES,
  parseBackupArchiveManifestText,
  readBackupZip,
  validateBackupAuxiliaryFiles
} from "../shared/js/backup-archive.js";
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES } from "../shared/js/backup-utils.js";

export { FILE_CHUNK_BYTES, MAX_FILE_BYTES } from "../shared/js/backup-utils.js";
export function documentChunkId(documentId, version, index) {
  return `${documentId}_${version}_${String(index).padStart(4, "0")}`;
}

export const RESTORE_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const RESTORE_MAX_EXPANDED_BYTES = 512 * 1024 * 1024;
export const RESTORE_MAX_ZIP_ENTRIES = 10_000;
export const RESTORE_MAX_RECORDS = 20_000;
export const RESTORE_BATCH_SIZE = 100;
export const RESTORE_CHUNK_BATCH_SIZE = 10;
export const RESTORE_OPERATION_COLLECTION = "backupRestoreOperations";
export const RESTORE_COLLECTIONS = Object.freeze([...BACKUP_COLLECTION_NAMES, "documentChunks"]);
const EXCLUDED_COLLECTIONS = new Set(["users", "settings", "transcriptionDrafts"]);
const SHA256 = /^[a-f0-9]{64}$/;

export function archiveSha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeZipDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("Archive ZIP invalide : répertoire central absent.");
  const count = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new Error("Les archives ZIP64 ne sont pas prises en charge.");
  }
  if (count > RESTORE_MAX_ZIP_ENTRIES || directoryOffset + directorySize > eocd) {
    throw new Error("Archive ZIP hors limites ou répertoire central incohérent.");
  }
  const names = new Set();
  let offset = directoryOffset;
  let expandedBytes = 0;
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Entrée ZIP mal formée.");
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const expandedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    if (compressedSize === 0xffffffff || expandedSize === 0xffffffff) throw new Error("Les entrées ZIP64 ne sont pas prises en charge.");
    const nameStart = offset + 46;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");
    if (!name || name.startsWith("/") || name.startsWith("\\") || name.includes("\\")
      || name.split("/").some(part => part === ".." || part === ".")) {
      throw new Error(`Chemin ZIP dangereux : ${name.slice(0, 160)}`);
    }
    if (names.has(name)) throw new Error(`Chemin ZIP dupliqué : ${name}`);
    names.add(name);
    if (expandedSize > MAX_FILE_BYTES && name.startsWith("assets/")) throw new Error(`Fichier documentaire ZIP trop volumineux : ${name}`);
    if (expandedSize > RESTORE_MAX_EXPANDED_BYTES) throw new Error(`Entrée ZIP trop volumineuse : ${name}`);
    if (name === "family-tree.json" && expandedSize > 64 * 1024 * 1024) throw new Error("Manifeste JSON supérieur à 64 Mio.");
    if (compressedSize === 0 && expandedSize > 0) throw new Error(`Taille ZIP incohérente : ${name}`);
    if (compressedSize > 0 && expandedSize / compressedSize > 250) throw new Error(`Taux de compression excessif : ${name}`);
    expandedBytes += expandedSize;
    if (expandedBytes > RESTORE_MAX_EXPANDED_BYTES) throw new Error("Taille décompressée totale supérieure à la limite de restauration.");
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  if (offset !== directoryOffset + directorySize) throw new Error("Répertoire central ZIP incohérent.");
  return { entryCount: count, expandedBytes, paths: names };
}

export function firestoreValue(value) {
  if (Array.isArray(value)) return value.map(firestoreValue);
  if (!value || typeof value !== "object") return value;
  if (Number.isInteger(value.seconds) && Number.isInteger(value.nanoseconds)
    && Object.keys(value).every(key => ["seconds", "nanoseconds", "type"].includes(key))) {
    return new Timestamp(value.seconds, value.nanoseconds);
  }
  return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, firestoreValue(nested)]));
}

export function comparableValue(value) {
  if (value instanceof Timestamp) return { __timestamp: [value.seconds, value.nanoseconds] };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { __bytes: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(comparableValue);
  if (!value || typeof value !== "object") return value;
  if (typeof value.toDate === "function" && Number.isFinite(value.seconds)) {
    return { __timestamp: [value.seconds, value.nanoseconds] };
  }
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, comparableValue(value[key])]));
}

export function sameFirestoreValue(left, right) {
  return JSON.stringify(comparableValue(left)) === JSON.stringify(comparableValue(right));
}

function assertAllowedCollections(manifest) {
  const collections = manifest?.collections;
  if (!collections || typeof collections !== "object" || Array.isArray(collections)) throw new Error("Manifeste sans collections.");
  const omitted = BACKUP_COLLECTION_NAMES.filter(name => !Object.hasOwn(collections, name));
  if (omitted.length) throw new Error(`Archive v6 incomplète : collections absentes (${omitted.join(", ")}).`);
  for (const [name, records] of Object.entries(collections)) {
    if (!BACKUP_COLLECTION_NAMES.includes(name) || EXCLUDED_COLLECTIONS.has(name)) {
      throw new Error(`Collection interdite dans l’archive : ${name}`);
    }
    if (!Array.isArray(records)) throw new Error(`La collection ${name} n’est pas une liste.`);
  }
  if (Object.keys(collections).some(name => EXCLUDED_COLLECTIONS.has(name))) throw new Error("L’archive contient une collection privée exclue.");
  const recordCount = Object.values(collections).reduce((sum, records) => sum + records.length, 0);
  if (recordCount > RESTORE_MAX_RECORDS) throw new Error("Nombre d’objets supérieur à la limite de restauration.");
  for (const name of BACKUP_COLLECTION_NAMES) {
    const inventory = manifest.inventory?.[name];
    const rows = collections[name];
    if (!inventory || inventory.present !== true || inventory.recordCount !== rows.length
      || JSON.stringify(inventory.ids) !== JSON.stringify(rows.map(row => row.id))) {
      throw new Error(`Inventaire incohérent pour ${name}.`);
    }
    if (JSON.stringify(manifest.identifiers?.[name]) !== JSON.stringify(rows.map(row => row.id))) {
      throw new Error(`Liste d’identifiants incohérente pour ${name}.`);
    }
  }
  if (manifest.capture?.before && manifest.capture?.after
    && JSON.stringify(manifest.capture.before) !== JSON.stringify(manifest.capture.after)) {
    throw new Error("Les marqueurs de capture diffèrent ; cette archive ne peut pas être restaurée.");
  }
  return recordCount;
}

function validateJsonShape(value) {
  const pending = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const current = pending.pop();
    if (++nodes > 1_000_000) throw new Error("Structure JSON trop volumineuse.");
    if (current.depth > 40) throw new Error("Profondeur JSON supérieure à la limite.");
    if (typeof current.value === "string" && current.value.length > 1_000_000) throw new Error("Champ texte JSON supérieur à la limite.");
    if (!current.value || typeof current.value !== "object") continue;
    for (const [key, nested] of Object.entries(current.value)) {
      if (key.length > 500) throw new Error("Clé JSON supérieure à la limite.");
      pending.push({ value: nested, depth: current.depth + 1 });
    }
  }
}

function validateOfficialHistory(manifest) {
  const collections = manifest.collections;
  const events = new Map((collections.genealogyEvents || []).map(record => [record.id, record]));
  const groups = [
    ["sourceDocuments", "sourceRevisions", "source"],
    ["transcriptionHeads", "transcriptionRevisions", "transcription"],
    ["genealogyProofs", "genealogyProofRevisions", "proof"],
    ["factConclusions", "conclusionRevisions", "conclusion"],
    ["genealogyAssertions", "genealogyAssertionRevisions", "assertion"],
    ["genealogyFacts", "genealogyFactRevisions", "fact"]
  ];
  for (const [headCollection, revisionCollection, objectType] of groups) {
    const heads = new Map((collections[headCollection] || []).map(item => [item.id, item]));
    const revisions = new Map((collections[revisionCollection] || []).map(item => [item.id, item]));
    for (const revision of revisions.values()) {
      const event = events.get(revision.eventId);
      if (!heads.has(revision.objectId) || !event
        || event.objectType !== objectType
        || event.objectId !== revision.objectId
        || event.newVersionId !== revision.id
        || (event.previousVersionId ?? null) !== (revision.previousRevisionId ?? null)) {
        throw new Error(`Révision ou événement incohérent : ${revisionCollection}/${revision.id}.`);
      }
      if (typeof revision.authorUid !== "string" || !revision.authorUid || !revision.createdAt) {
        throw new Error(`Provenance historique incomplète : ${revisionCollection}/${revision.id}.`);
      }
    }
    for (const head of heads.values()) {
      const event = events.get(head.eventId);
      const revision = revisions.get(head.revisionId);
      if (!revision || revision.objectId !== head.id || !event
        || event.objectType !== objectType || event.objectId !== head.id
        || event.newVersionId !== head.revisionId) {
        throw new Error(`Tête, révision courante ou événement incohérent : ${headCollection}/${head.id}.`);
      }
      if (typeof head.createdBy !== "string" || !head.createdBy || !head.createdAt
        || typeof head.updatedBy !== "string" || !head.updatedBy || !head.updatedAt) {
        throw new Error(`Provenance historique incomplète : ${headCollection}/${head.id}.`);
      }
    }
  }
}

export async function validateArchiveBytes(bytes) {
  const archiveBytes = Buffer.from(bytes);
  if (!archiveBytes.length || archiveBytes.length > RESTORE_MAX_ARCHIVE_BYTES) {
    throw new Error(`Taille ZIP invalide (limite ${RESTORE_MAX_ARCHIVE_BYTES} octets).`);
  }
  const zipInspection = safeZipDirectory(archiveBytes);
  const zip = await JSZip.loadAsync(archiveBytes, { checkCRC32: true, createFolders: false });
  for (const [path, entry] of Object.entries(zip.files)) {
    if (!entry.dir && !zipInspection.paths.has(path)) throw new Error(`Entrée ZIP inattendue : ${path}`);
  }
  const archive = await readBackupZip(zip);
  const manifest = archive.manifest;
  if (manifest.version !== BACKUP_ARCHIVE_VERSION || manifest.archiveSchemaVersion !== BACKUP_ARCHIVE_VERSION) {
    throw new Error("La restauration effective est réservée aux archives v6 ; v4/v5 restent consultables.");
  }
  const objectCount = assertAllowedCollections(manifest);
  validateJsonShape(manifest.collections);
  validateOfficialHistory(manifest);
  if (!archive.integrity.valid) throw new Error(`Intégrité archive invalide : ${archive.integrity.errors.map(item => item.code).join(", ")}.`);
  if (manifest.capture?.changeDetected) throw new Error("La capture a détecté des changements pendant l’export ; restauration refusée.");
  if (manifest.completeness?.missingCollections?.length) throw new Error("L’archive omet des collections requises.");
  if (manifest.missingResources?.length || (manifest.assets || []).some(asset => asset.state !== "present")) {
    throw new Error("L’archive contient des fichiers absents.");
  }
  if ((manifest.assets || []).length > RESTORE_MAX_ZIP_ENTRIES) throw new Error("Nombre de fichiers supérieur à la limite.");
  const auxiliaryFiles = validateBackupAuxiliaryFiles(manifest);
  const referencedPaths = new Set([
    "family-tree.json",
    ...(manifest.assets || []).map(asset => asset.archivePath).filter(Boolean),
    ...auxiliaryFiles.map(file => file.path)
  ]);
  for (const path of zipInspection.paths) {
    const isReferencedDirectory = path.endsWith("/") && [...referencedPaths].some(reference => reference.startsWith(path));
    if (!referencedPaths.has(path) && !isReferencedDirectory) throw new Error(`Fichier ZIP non référencé par le manifeste : ${path}`);
  }
  for (const [name, rows] of Object.entries(manifest.collections)) {
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error(`Identifiants dupliqués dans ${name}.`);
  }
  return {
    bytes: archiveBytes,
    archive,
    objectCount,
    zipInspection,
    sha256: archiveSha256(archiveBytes),
    manifestDigest: archiveSha256(Buffer.from(JSON.stringify(manifest)))
  };
}

/**
 * ZIP central-directory access is random. This Reader fetches only the requested
 * ranges from Cloud Storage instead of downloading the compressed archive into
 * a single Buffer. Entry content is subsequently verified/extracted one file
 * at a time.
 */
export async function openStoredZip(file, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > RESTORE_MAX_ARCHIVE_BYTES) {
    throw new Error("Taille ZIP invalide.");
  }
  const source = new Reader(null);
  source.size = size;
  const rangeSize = 1024 * 1024;
  const cache = new Map();
  const loadRange = async page => {
    if (!cache.has(page)) {
      const start = page * rangeSize;
      const end = Math.min(size - 1, start + rangeSize - 1);
      const pending = file.download({ start, end }).then(([bytes]) => Buffer.from(bytes));
      cache.set(page, pending);
      if (cache.size > 4) cache.delete(cache.keys().next().value);
    }
    return cache.get(page);
  };
  source.readUint8Array = async (offset, length) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset >= size) {
      return new Uint8Array();
    }
    const actualLength = Math.min(length, size - offset);
    if (!actualLength) return new Uint8Array();
    const firstPage = Math.floor(offset / rangeSize);
    const lastPage = Math.floor((offset + actualLength - 1) / rangeSize);
    if (firstPage === lastPage) {
      const bytes = await loadRange(firstPage);
      const start = offset - firstPage * rangeSize;
      return new Uint8Array(bytes.buffer, bytes.byteOffset + start, actualLength);
    }
    const chunks = [];
    let remaining = actualLength;
    let cursor = offset;
    while (remaining > 0) {
      const page = Math.floor(cursor / rangeSize);
      const bytes = await loadRange(page);
      const start = cursor - page * rangeSize;
      const take = Math.min(remaining, bytes.length - start);
      if (take <= 0) throw new Error("Lecture ZIP tronquée dans Cloud Storage.");
      chunks.push(bytes.subarray(start, start + take));
      cursor += take;
      remaining -= take;
    }
    return new Uint8Array(Buffer.concat(chunks, actualLength));
  };
  const zip = new ZipReader(source, { checkCrc32: true, useWebWorkers: false });
  const entries = await zip.getEntries();
  if (entries.length > RESTORE_MAX_ZIP_ENTRIES) {
    await zip.close();
    throw new Error("Nombre d’entrées ZIP supérieur à la limite.");
  }
  return { zip, entries };
}

export async function validateStoredZip({ zip, entries }) {
  const byName = new Map();
  let expandedBytes = 0;
  for (const entry of entries) {
    const name = entry.filename;
    if (!name || name.startsWith("/") || name.startsWith("\\") || name.includes("\\")
      || name.split("/").some(part => part === ".." || part === ".")) {
      throw new Error(`Chemin ZIP dangereux : ${String(name).slice(0, 160)}`);
    }
    if (byName.has(name)) throw new Error(`Chemin ZIP dupliqué : ${name}`);
    byName.set(name, entry);
    const expandedSize = Number(entry.uncompressedSize) || 0;
    const compressedSize = Number(entry.compressedSize) || 0;
    if (expandedSize > RESTORE_MAX_EXPANDED_BYTES
      || (name.startsWith("assets/") && expandedSize > MAX_FILE_BYTES)
      || (name === "family-tree.json" && expandedSize > 64 * 1024 * 1024)
      || (name === BACKUP_DOCUMENT_INDEX_PATH && expandedSize > BACKUP_AUXILIARY_FILE_MAX_BYTES)
      || (compressedSize === 0 && expandedSize > 0)
      || (compressedSize > 0 && expandedSize / compressedSize > 250)) {
      throw new Error(`Entrée ZIP hors limites : ${name}`);
    }
    expandedBytes += expandedSize;
    if (expandedBytes > RESTORE_MAX_EXPANDED_BYTES) throw new Error("Taille décompressée totale supérieure à la limite de restauration.");
  }
  const manifestEntry = byName.get("family-tree.json");
  if (!manifestEntry || manifestEntry.directory) throw new Error("Archive incomplète : manifeste family-tree.json absent.");
  const manifestText = await manifestEntry.getData(new TextWriter());
  const manifest = parseBackupArchiveManifestText(manifestText);
  if (manifest.version !== BACKUP_ARCHIVE_VERSION || manifest.archiveSchemaVersion !== BACKUP_ARCHIVE_VERSION) {
    throw new Error("La restauration effective est réservée aux archives v6 ; v4/v5 restent consultables.");
  }
  const objectCount = assertAllowedCollections(manifest);
  validateJsonShape(manifest.collections);
  validateOfficialHistory(manifest);
  if (manifest.capture?.changeDetected) throw new Error("La capture a détecté des changements pendant l’export ; restauration refusée.");
  if (manifest.completeness?.missingCollections?.length || manifest.missingResources?.length
    || (manifest.assets || []).some(asset => asset.state !== "present")) {
    throw new Error("L’archive contient des données ou fichiers absents.");
  }
  const auxiliaryFiles = validateBackupAuxiliaryFiles(manifest);
  const expected = new Set(["family-tree.json", ...auxiliaryFiles.map(file => file.path)]);
  const assetInfo = new Map();
  const errors = [];
  for (const asset of manifest.assets || []) {
    if (!asset.archivePath || expected.has(asset.archivePath)) throw new Error(`Chemin de fichier absent ou dupliqué : ${asset.archivePath}`);
    expected.add(asset.archivePath);
    const entry = byName.get(asset.archivePath);
    if (!entry || entry.directory) {
      errors.push({ code: "FILE_MISSING", path: asset.archivePath });
      continue;
    }
    if (Number(entry.uncompressedSize) !== asset.sizeBytes) {
      errors.push({ code: "FILE_SIZE_MISMATCH", path: asset.archivePath });
      continue;
    }
    const hash = createHash("sha256");
    let byteLength = 0;
    await entry.getData(new WritableStream({
      write(chunk) {
        byteLength += chunk.byteLength;
        hash.update(chunk);
      }
    }));
    const actual = hash.digest("hex");
    if (byteLength !== asset.sizeBytes || actual !== asset.sha256) {
      errors.push({ code: "SHA256_MISMATCH", path: asset.archivePath });
      continue;
    }
    assetInfo.set(asset.resourceRef, { archivePath: asset.archivePath, sizeBytes: byteLength, sha256: actual });
  }
  for (const file of auxiliaryFiles) {
    const entry = byName.get(file.path);
    if (!entry || entry.directory) {
      errors.push({ code: "FILE_MISSING", path: file.path });
      continue;
    }
    if (Number(entry.uncompressedSize) !== file.sizeBytes) {
      errors.push({ code: "FILE_SIZE_MISMATCH", path: file.path });
      continue;
    }
    const hash = createHash("sha256");
    let byteLength = 0;
    await entry.getData(new WritableStream({
      write(chunk) {
        byteLength += chunk.byteLength;
        hash.update(chunk);
      }
    }));
    if (byteLength !== file.sizeBytes || hash.digest("hex") !== file.sha256) {
      errors.push({ code: "SHA256_MISMATCH", path: file.path });
    }
  }
  if (errors.length) throw new Error(`Intégrité archive invalide : ${errors.map(item => item.code).join(", ")}.`);
  for (const entry of entries) {
    if (!entry.directory && !expected.has(entry.filename)) {
      throw new Error(`Fichier ZIP non référencé par le manifeste : ${entry.filename}`);
    }
  }
  if ((manifest.assets || []).length > RESTORE_MAX_ZIP_ENTRIES) throw new Error("Nombre de fichiers supérieur à la limite.");
  const referencedPaths = new Set([
    "family-tree.json",
    ...(manifest.assets || []).map(asset => asset.archivePath),
    ...auxiliaryFiles.map(file => file.path)
  ]);
  for (const entry of entries) {
    if (entry.directory && [...referencedPaths].some(path => path.startsWith(entry.filename))) continue;
    if (!entry.directory && !referencedPaths.has(entry.filename)) throw new Error(`Fichier ZIP non référencé par le manifeste : ${entry.filename}`);
  }
  for (const [name, rows] of Object.entries(manifest.collections)) {
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error(`Identifiants dupliqués dans ${name}.`);
  }
  return {
    archive: {
      manifest,
      integrity: { valid: true, complete: manifest.completeness?.status === "complete", errors: [], warnings: manifest.completeness?.warnings || [] }
    },
    assetInfo,
    objectCount,
    zipInspection: { entryCount: entries.length, expandedBytes },
    sha256: null,
    manifestDigest: archiveSha256(Buffer.from(JSON.stringify(manifest)))
  };
}

export async function readStoredAsset(zipEntries, archivePath) {
  const entry = zipEntries.find(item => item.filename === archivePath);
  if (!entry || entry.directory) throw new Error(`Ressource ZIP absente : ${archivePath}`);
  return Buffer.from(await entry.getData(new Uint8ArrayWriter()));
}

function recordsInCollection(manifest, name) {
  return (manifest.collections[name] || []).map(record => ({
    id: record.id,
    data: firestoreValue(Object.fromEntries(Object.entries(record).filter(([key]) => key !== "id" && key !== "archiveAssets")))
  }));
}

export function buildRestorePhases(validated) {
  const { manifest } = validated.archive;
  const phase = (name, collections) => ({
    name,
    records: collections.flatMap(collectionName => recordsInCollection(manifest, collectionName).map(record => ({ collection: collectionName, ...record })))
  });
  const phases = [
    phase("arbres", ["trees"]),
    phase("personnes-et-relations", ["people", "families"]),
    phase("documents-et-tâches", ["documents", "tasks"]),
    phase("révisions-officielles", ["sourceRevisions", "transcriptionRevisions", "genealogyProofRevisions", "conclusionRevisions", "genealogyAssertionRevisions", "genealogyFactRevisions"]),
    phase("événements", ["genealogyEvents"]),
    phase("têtes-officielles", ["sourceDocuments", "transcriptionHeads", "genealogyProofs", "factConclusions", "genealogyAssertions", "genealogyFacts"]),
    phase("collaboration", ["genealogyProposals", "genealogyNotifications"])
  ].filter(item => item.records.length);
  const documentFiles = new Map();
  const documentRows = new Map(phases.flatMap(item => item.records)
    .filter(item => item.collection === "documents").map(item => [item.id, item]));
  const baseAssets = (manifest.assets || []).filter(asset => ["legacy-file", "legacy-optimized"].includes(asset.rendition));
  const referenceAssets = (manifest.assets || []).filter(asset => !["legacy-file", "legacy-optimized"].includes(asset.rendition));
  const assetJobs = [];
  for (const asset of baseAssets) {
    const info = validated.assetInfo?.get(asset.resourceRef) || {
      sizeBytes: validated.archive.entries?.get(asset.resourceRef)?.byteLength,
      sha256: validated.archive.entries?.has(asset.resourceRef)
        ? archiveSha256(validated.archive.entries.get(asset.resourceRef))
        : null
    };
    if (!info || !Number.isFinite(info.sizeBytes)) throw new Error(`Ressource vérifiée absente : ${asset.resourceRef}`);
    if (info.sizeBytes > MAX_FILE_BYTES) throw new Error(`Le fichier ${asset.resourceRef} dépasse le plafond de stockage de ${MAX_FILE_BYTES} octets.`);
    if (!asset.documentId || !documentRows.has(asset.documentId)) {
      throw new Error(`Métadonnées du document ${asset.documentId || "inconnu"} absentes pour ${asset.resourceRef}.`);
    }
    const chunkReference = asset.resourceRef.startsWith("firestore-chunks:")
      ? asset.resourceRef.slice("firestore-chunks:".length).split(":")
      : [];
    const referencedDocumentId = chunkReference.length > 1 ? chunkReference.slice(0, -1).join(":") : null;
    const originalVersion = chunkReference.length > 1 ? chunkReference.at(-1) : null;
    if (referencedDocumentId && referencedDocumentId !== asset.documentId) {
      throw new Error(`La référence ${asset.resourceRef} pointe vers un autre document que ${asset.documentId}.`);
    }
    if (!originalVersion && !["embedded:", "legacy-document:"].some(prefix => asset.resourceRef === `${prefix}${asset.documentId}`)) {
      throw new Error(`Référence de fichier non restaurable exactement : ${asset.resourceRef}`);
    }
    const version = originalVersion || `restore-${info.sha256.slice(0, 20)}`;
    const prior = documentFiles.get(asset.documentId);
    if (prior && (prior.version !== version || prior.sha256 !== info.sha256 || prior.sizeBytes !== info.sizeBytes)) {
      throw new Error(`Plusieurs fichiers incompatibles ciblent le document ${asset.documentId}.`);
    }
    documentFiles.set(asset.documentId, { version, sha256: info.sha256, sizeBytes: info.sizeBytes, asset });
    const chunkCount = Math.ceil(info.sizeBytes / FILE_CHUNK_BYTES);
    const document = documentRows.get(asset.documentId);
    Object.assign(document.data, {
      storageMode: "firestore-chunks",
      chunkVersion: version,
      chunkCount,
      storedSize: info.sizeBytes,
      fileSize: document.data.fileSize || asset.sizeBytes,
      fileName: asset.fileName || document.data.fileName || asset.documentId,
      mimeType: asset.mimeType || document.data.mimeType || "application/octet-stream",
      compressed: asset.rendition === "legacy-optimized"
    });
    assetJobs.push({ archivePath: info.archivePath || asset.archivePath, documentId: asset.documentId, version, sizeBytes: info.sizeBytes, sha256: info.sha256, chunkCount });
  }
  for (const asset of referenceAssets) {
    const info = validated.assetInfo?.get(asset.resourceRef) || {
      sizeBytes: validated.archive.entries?.get(asset.resourceRef)?.byteLength,
      sha256: validated.archive.entries?.has(asset.resourceRef)
        ? archiveSha256(validated.archive.entries.get(asset.resourceRef))
        : null
    };
    if (!info || !Number.isFinite(info.sizeBytes)) throw new Error(`Ressource vérifiée absente : ${asset.resourceRef}`);
    let targetDocumentId = null;
    let targetVersion = null;
    if (asset.resourceRef.startsWith("legacy-document:")) {
      targetDocumentId = asset.resourceRef.slice("legacy-document:".length);
    } else if (asset.resourceRef.startsWith("firestore-chunks:")) {
      const parts = asset.resourceRef.slice("firestore-chunks:".length).split(":");
      targetVersion = parts.pop();
      targetDocumentId = parts.join(":");
    } else if (asset.resourceRef.startsWith("embedded:")) {
      targetDocumentId = asset.resourceRef.slice("embedded:".length);
    }
    const stored = targetDocumentId && documentFiles.get(targetDocumentId);
    if (!stored || (targetVersion && stored.version !== targetVersion)
      || stored.sha256 !== info.sha256 || stored.sizeBytes !== info.sizeBytes) {
      throw new Error(`La rendition ${asset.rendition} (${asset.resourceRef}) n’a pas de fichier documentaire exact restaurable ; elle n’est pas ignorée.`);
    }
    if (asset.rendition === "original" && stored.asset.rendition === "legacy-optimized") {
      throw new Error(`L’original ${asset.resourceRef} ne peut pas être remplacé par une rendition optimisée.`);
    }
  }
  const all = phases.flatMap(item => item.records);
  for (const item of all) {
    if (!RESTORE_COLLECTIONS.includes(item.collection) || !item.id || item.id.includes("/")) {
      throw new Error(`Cible d’écriture invalide : ${item.collection}/${item.id}`);
    }
  }
  phases.assetJobs = assetJobs;
  return phases;
}

export function operationId() {
  return randomUUID();
}

export function validateOperationRequest(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Requête invalide.");
  const allowed = new Set(["action", "archiveBase64", "operationId", "confirmationToken", "confirmed"]);
  if (Object.keys(data).some(key => !allowed.has(key))) throw new Error("Champ de requête non autorisé.");
  if (!["start-upload", "preflight", "preflight-upload", "resume", "execute", "status", "cancel"].includes(data.action)) throw new Error("Action de restauration inconnue.");
  const requiresOperationId = !["start-upload", "preflight"].includes(data.action);
  if (requiresOperationId && (typeof data.operationId !== "string" || !/^[0-9a-f-]{36}$/.test(data.operationId))) {
    throw new Error("Identifiant d’opération invalide.");
  }
  if (data.action === "preflight" && typeof data.archiveBase64 !== "string") throw new Error("Archive manquante.");
  if (data.action === "preflight-upload" && typeof data.operationId !== "string") throw new Error("Identifiant d’opération invalide.");
  if (data.action === "execute" && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
}

export function makeRestoreAuditRecord({ uid, email, destination, validated, status = "prepared", now = new Date() }) {
  return {
    schemaVersion: 1,
    operatorUid: uid,
    operatorEmail: email,
    requestedAt: now,
    updatedAt: now,
    destination,
    archiveSha256: validated.sha256,
    manifestSha256: validated.manifestDigest,
    archiveVersion: validated.archive.manifest.version,
    sourceProvenance: validated.archive.manifest.sourceProvenance || "unknown-unverified",
    collectionCounts: Object.fromEntries(Object.entries(validated.archive.manifest.collections).map(([name, records]) => [name, records.length])),
    assetCount: validated.archive.manifest.assets?.length || 0,
    objectCount: validated.objectCount,
    status,
    phaseIndex: 0,
    completedIds: [],
    anomalies: []
  };
}
