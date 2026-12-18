import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import { GeoPoint, Timestamp } from "firebase-admin/firestore";
import { Reader, TextWriter, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import {
  BACKUP_ARCHIVE_VERSION,
  BACKUP_AUXILIARY_FILE_MAX_BYTES,
  BACKUP_DOCUMENT_INDEX_PATH,
  BACKUP_COLLECTION_NAMES,
  parseBackupArchiveManifestText,
  readBackupZip,
  validateBackupAuxiliaryFiles,
  verifyBackupArchive
} from "../shared/js/backup-archive.js";
import { FILE_CHUNK_BYTES, MAX_FILE_BYTES } from "../shared/js/backup-utils.js";

export { FILE_CHUNK_BYTES, MAX_FILE_BYTES } from "../shared/js/backup-utils.js";
export function documentChunkId(documentId, version, index) {
  return `${documentId}_${version}_${String(index).padStart(4, "0")}`;
}

export const RESTORE_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const RESTORE_MAX_STORAGE_ARCHIVE_BYTES = 250 * 1024 * 1024;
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
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof Timestamp || value instanceof GeoPoint) return value;
  if (value.constructor?.name === "DocumentReference"
    && typeof value.path === "string" && value.firestore?.projectId) return value;
  if (Number.isInteger(value.seconds) && Number.isInteger(value.nanoseconds)
    && Object.keys(value).every(key => ["seconds", "nanoseconds", "type"].includes(key))) {
    return new Timestamp(value.seconds, value.nanoseconds);
  }
  return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, firestoreValue(nested)]));
}

export function comparableValue(value) {
  if (value instanceof Timestamp) return ["timestamp", value.seconds, value.nanoseconds];
  if (value instanceof Date) {
    const millis = value.getTime();
    if (!Number.isFinite(millis)) throw new Error("Date invalide dans une valeur Firestore.");
    const seconds = Math.floor(millis / 1000);
    return ["timestamp", seconds, (millis - seconds * 1000) * 1_000_000];
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return ["bytes", Buffer.from(value).toString("base64")];
  if (Array.isArray(value)) return ["array", value.map(comparableValue)];
  if (value === null) return ["null"];
  if (typeof value === "number") {
    if (Number.isNaN(value)) return ["number", "NaN"];
    if (value === Infinity) return ["number", "+Infinity"];
    if (value === -Infinity) return ["number", "-Infinity"];
    if (Object.is(value, -0)) return ["number", "-0"];
    return ["number", value];
  }
  if (["string", "boolean"].includes(typeof value)) return [typeof value, value];
  if (typeof value === "bigint") return ["bigint", value.toString()];
  if (typeof value !== "object") throw new Error("Valeur Firestore non comparable.");
  if (typeof value.toDate === "function" && Number.isFinite(value.seconds)) {
    return ["timestamp", value.seconds, value.nanoseconds];
  }
  // Types Firestore dédiés : un objet métier ne peut pas imiter un GeoPoint
  // ni une référence par simple ressemblance de champs. Les références sont
  // comparées par chemin complet, sémantique préservée.
  if (typeof value.latitude === "number" && typeof value.longitude === "number"
    && typeof value.constructor?.name === "string" && value.constructor.name === "GeoPoint") {
    return ["geopoint", value.latitude, value.longitude];
  }
  if (typeof value.path === "string" && value.path.includes("/") && value.firestore?.projectId) {
    return ["reference", value.path];
  }
  return ["object", Object.keys(value).sort().map(key => [key, comparableValue(value[key])])];
}

export function sameFirestoreValue(left, right) {
  return JSON.stringify(comparableValue(left)) === JSON.stringify(comparableValue(right));
}

export function assertAllowedCollections(manifest) {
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

export function validateJsonShape(value) {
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

export function validateOfficialHistory(manifest) {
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
  if (!Number.isSafeInteger(size) || size <= 0 || size > RESTORE_MAX_STORAGE_ARCHIVE_BYTES) {
    throw new Error("Taille ZIP invalide.");
  }
  const source = new Reader(null);
  source.size = size;
  const rangeSize = 1024 * 1024;
  const cache = new Map();
  const settledPages = new Set();
  const loadRange = async page => {
    if (!cache.has(page)) {
      const start = page * rangeSize;
      const end = Math.min(size - 1, start + rangeSize - 1);
      let pending;
      pending = file.download({ start, end }).then(([bytes]) => {
        settledPages.add(page);
        return Buffer.from(bytes);
      }).catch(error => {
        if (cache.get(page) === pending) cache.delete(page);
        settledPages.delete(page);
        throw error;
      });
      cache.set(page, pending);
      while (cache.size > 4) {
        const oldestSettled = [...cache.keys()].find(key => key !== page && settledPages.has(key));
        if (oldestSettled === undefined) break;
        cache.delete(oldestSettled);
        settledPages.delete(oldestSettled);
      }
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
  const closeZip = zip.close.bind(zip);
  let closed = false;
  zip.close = async () => {
    if (closed) return;
    closed = true;
    cache.clear();
    settledPages.clear();
    await closeZip();
  };
  try {
    const entries = await zip.getEntries();
    if (entries.length > RESTORE_MAX_ZIP_ENTRIES) {
      throw new Error("Nombre d’entrées ZIP supérieur à la limite.");
    }
    return { zip, entries };
  } catch (error) {
    await zip.close().catch(() => {});
    throw error;
  }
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

export const RESTORE_PHASE_STRATEGIES = Object.freeze([
  ["arbres", ["trees"]],
  ["personnes-et-relations", ["people", "families"]],
  ["documents-et-tâches", ["documents", "tasks"]],
  ["révisions-officielles", ["sourceRevisions", "transcriptionRevisions", "genealogyProofRevisions", "conclusionRevisions", "genealogyAssertionRevisions", "genealogyFactRevisions"]],
  ["événements", ["genealogyEvents"]],
  ["têtes-officielles", ["sourceDocuments", "transcriptionHeads", "genealogyProofs", "factConclusions", "genealogyAssertions", "genealogyFacts"]],
  ["mentions-documentaires", ["documentPersonMentions", "documentPersonMentionKeys"]],
  ["collaboration", ["genealogyProposals", "genealogyNotifications"]]
].map(([name, collections]) => Object.freeze([name, Object.freeze(collections)])));

export function assertRestorePhaseStrategies(strategies) {
  const collections = strategies.flatMap(([, names]) => names);
  const missing = BACKUP_COLLECTION_NAMES.filter(name => !collections.includes(name));
  const unexpected = collections.filter(name => !BACKUP_COLLECTION_NAMES.includes(name));
  const duplicate = collections.filter((name, index) => collections.indexOf(name) !== index);
  if (missing.length || unexpected.length || duplicate.length) {
    throw new Error(`Stratégies de restauration incohérentes : absentes=${missing.join(",")}; inconnues=${unexpected.join(",")}; dupliquées=${duplicate.join(",")}.`);
  }
}

// Ce contrôle parcourt le manifeste lui-même, jamais les phases d'écriture.
// Les métadonnées de stockage historiques sont vérifiées séparément avec les
// fragments ; les autres champs documentaires restent comparés au manifeste.
export async function verifyManifestDestination(manifest, readRows) {
  assertAllowedCollections(manifest);
  const documentStorageFields = new Set([
    "storageMode", "chunkVersion", "chunkCount", "storedSize", "fileSize",
    "fileName", "mimeType", "compressed"
  ]);
  const documentsWithAssets = new Set((manifest.assets || [])
    .filter(asset => ["legacy-file", "legacy-optimized"].includes(asset.rendition))
    .map(asset => asset.documentId));
  let verifiedCount = 0;
  for (const collection of BACKUP_COLLECTION_NAMES) {
    const records = recordsInCollection(manifest, collection);
    for (let offset = 0; offset < records.length; offset += RESTORE_BATCH_SIZE) {
      const batch = records.slice(offset, offset + RESTORE_BATCH_SIZE);
      const snapshots = await readRows(collection, batch.map(row => row.id));
      if (!Array.isArray(snapshots) || snapshots.length !== batch.length) {
        throw new Error(`Lecture indépendante incomplète : ${collection}.`);
      }
      batch.forEach((row, index) => {
        const actual = snapshots[index];
        const stripStorage = data => Object.fromEntries(Object.entries(data)
          .filter(([key]) => !documentStorageFields.has(key)));
        const strip = collection === "documents" && documentsWithAssets.has(row.id);
        if (actual == null || !sameFirestoreValue(strip ? stripStorage(actual) : actual, strip ? stripStorage(row.data) : row.data)) {
          throw new Error(`Vérification indépendante divergente : ${collection}/${row.id}.`);
        }
      });
      verifiedCount += batch.length;
    }
  }
  return verifiedCount;
}

export async function verifyDestinationMentions(manifest, readRows) {
  for (const mention of manifest.collections.documentPersonMentions) {
    const [mentions, documents, people, events] = await Promise.all([
      readRows("documentPersonMentions", [mention.id]),
      readRows("documents", [mention.documentId]),
      readRows("people", [mention.personId]),
      readRows("genealogyEvents", [mention.eventId])
    ]);
    const actual = mentions?.[0];
    const event = events?.[0];
    if (!actual || !documents?.[0] || !people?.[0] || !event
      || event.objectType !== "documentPersonMention" || event.objectId !== mention.id
      || event.newVersionId !== mention.eventId || event.mentionAfter?.mentionId !== mention.id
      || event.mentionAfter?.version !== actual.version || event.mentionAfter?.status !== actual.status) {
      throw new Error(`Références de mention divergentes : ${mention.id}.`);
    }
    if (actual.status === "active") {
      const keys = await readRows("documentPersonMentionKeys", [actual.duplicateKeyId]);
      const key = keys?.[0];
      if (!key || key.mentionId !== mention.id || key.documentId !== actual.documentId
        || key.personId !== actual.personId || key.role !== actual.role || key.context !== actual.context) {
        throw new Error(`Clé de mention divergente : ${mention.id}.`);
      }
    }
  }
}

export async function verifyNoExtraDestination(manifest, listIds) {
  assertAllowedCollections(manifest);
  const expected = new Map(BACKUP_COLLECTION_NAMES.map(name => [
    name, new Set(manifest.collections[name].map(row => row.id))
  ]));
  const chunks = new Set();
  for (const asset of (manifest.assets || []).filter(item => ["legacy-file", "legacy-optimized"].includes(item.rendition))) {
    let version;
    if (asset.resourceRef?.startsWith("firestore-chunks:")) {
      const parts = asset.resourceRef.slice("firestore-chunks:".length).split(":");
      version = parts.pop();
      if (!version || parts.join(":") !== asset.documentId) throw new Error(`Référence documentaire invalide : ${asset.resourceRef}.`);
    } else if (["embedded:", "legacy-document:"].some(prefix => asset.resourceRef === `${prefix}${asset.documentId}`) && SHA256.test(asset.sha256 || "")) {
      version = `restore-${asset.sha256.slice(0, 20)}`;
    } else {
      throw new Error(`Référence documentaire non vérifiable : ${asset.resourceRef}.`);
    }
    if (!Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes < 0 || asset.sizeBytes > MAX_FILE_BYTES) {
      throw new Error(`Taille documentaire invalide : ${asset.resourceRef}.`);
    }
    for (let index = 0; index < Math.ceil(asset.sizeBytes / FILE_CHUNK_BYTES); index++) {
      chunks.add(documentChunkId(asset.documentId, version, index));
    }
  }
  expected.set("documentChunks", chunks);
  for (const [collection, allowed] of expected) {
    const ids = await listIds(collection);
    if (!Array.isArray(ids)) throw new Error(`Inventaire destination illisible : ${collection}.`);
    for (const id of ids) {
      if (!allowed.has(id)) throw new Error(`Élément destination hors manifeste : ${collection}/${id}.`);
    }
  }
}

export async function verifyManifestFragments(manifest, readRows) {
  let verifiedCount = 0;
  const verifiedFiles = new Map();
  const baseAssets = (manifest.assets || []).filter(item => ["legacy-file", "legacy-optimized"].includes(item.rendition));
  const versionsByDocument = new Map();
  for (const asset of baseAssets) {
    const prefix = "firestore-chunks:";
    const version = asset.resourceRef.startsWith(prefix)
      ? asset.resourceRef.slice(prefix.length).split(":").at(-1)
      : `restore-${asset.sha256?.slice(0, 20)}`;
    const versions = versionsByDocument.get(asset.documentId) || new Map();
    const prior = [...versions.values()][0];
    if (prior && (prior.sha256 !== asset.sha256 || prior.sizeBytes !== asset.sizeBytes
      || prior.rendition !== asset.rendition)) {
      throw new Error(`Ressources documentaires incompatibles : ${asset.documentId}.`);
    }
    versions.set(version, { version, sha256: asset.sha256, sizeBytes: asset.sizeBytes, rendition: asset.rendition });
    versionsByDocument.set(asset.documentId, versions);
  }
  for (const asset of baseAssets) {
    if (!SHA256.test(asset.sha256 || "") || !Number.isSafeInteger(asset.sizeBytes)
      || asset.sizeBytes < 0 || asset.sizeBytes > MAX_FILE_BYTES || !asset.documentId) {
      throw new Error(`Ressource documentaire non vérifiable : ${asset.resourceRef}.`);
    }
    const prefix = "firestore-chunks:";
    let version;
    if (asset.resourceRef.startsWith(prefix)) {
      const parts = asset.resourceRef.slice(prefix.length).split(":");
      version = parts.pop();
      if (!version || parts.join(":") !== asset.documentId) throw new Error(`Référence documentaire invalide : ${asset.resourceRef}.`);
    } else if (["embedded:", "legacy-document:"].some(value => asset.resourceRef === `${value}${asset.documentId}`)) {
      version = `restore-${asset.sha256.slice(0, 20)}`;
    } else {
      throw new Error(`Référence documentaire non vérifiable : ${asset.resourceRef}.`);
    }
    const count = Math.ceil(asset.sizeBytes / FILE_CHUNK_BYTES);
    const documents = await readRows("documents", [asset.documentId]);
    const document = documents?.[0];
    const allowedVersions = versionsByDocument.get(asset.documentId);
    if (!document || document.storageMode !== "firestore-chunks" || !allowedVersions?.has(document.chunkVersion)
      || document.chunkCount !== count || document.storedSize !== asset.sizeBytes) {
      throw new Error(`Métadonnées documentaires divergentes : ${asset.documentId}.`);
    }
    const hash = createHash("sha256");
    let size = 0;
    for (let start = 0; start < count; start += RESTORE_BATCH_SIZE) {
      const ids = Array.from({ length: Math.min(RESTORE_BATCH_SIZE, count - start) },
        (_, offset) => documentChunkId(asset.documentId, version, start + offset));
      const chunks = await readRows("documentChunks", ids);
      if (!Array.isArray(chunks) || chunks.length !== ids.length) throw new Error(`Lecture des fragments incomplète : ${asset.documentId}.`);
      chunks.forEach((chunk, offset) => {
        const index = start + offset;
        const bytes = chunk?.data;
        const expectedSize = Math.min(FILE_CHUNK_BYTES, asset.sizeBytes - index * FILE_CHUNK_BYTES);
        if (chunk?.documentId !== asset.documentId || chunk.version !== version || chunk.index !== index
          || !(bytes instanceof Uint8Array) || bytes.byteLength !== expectedSize) {
          throw new Error(`Fragment documentaire divergent : ${asset.documentId}/${index}.`);
        }
        hash.update(bytes);
        size += bytes.byteLength;
      });
      verifiedCount += chunks.length;
    }
    if (size !== asset.sizeBytes || hash.digest("hex") !== asset.sha256) {
      throw new Error(`SHA-256 documentaire divergent : ${asset.documentId}.`);
    }
    const previous = verifiedFiles.get(asset.documentId);
    if (previous && (previous.sha256 !== asset.sha256
      || previous.sizeBytes !== asset.sizeBytes || previous.rendition !== asset.rendition)) {
      throw new Error(`Ressources documentaires incompatibles : ${asset.documentId}.`);
    }
    verifiedFiles.set(asset.documentId, { version, sha256: asset.sha256, sizeBytes: asset.sizeBytes, rendition: asset.rendition });
  }
  for (const asset of (manifest.assets || []).filter(item => !["legacy-file", "legacy-optimized"].includes(item.rendition))) {
    let target;
    let version = null;
    if (typeof asset.resourceRef === "string" && asset.resourceRef.startsWith("firestore-chunks:")) {
      const parts = asset.resourceRef.slice("firestore-chunks:".length).split(":");
      version = parts.pop();
      target = parts.join(":");
    } else if (typeof asset.resourceRef === "string") {
      const prefix = ["legacy-document:", "embedded:"].find(value => asset.resourceRef.startsWith(value));
      if (prefix) target = asset.resourceRef.slice(prefix.length);
    }
    const verified = verifiedFiles.get(target);
    if (!verified || !SHA256.test(asset.sha256 || "") || (version !== null && verified.version !== version)
      || verified.sha256 !== asset.sha256 || verified.sizeBytes !== asset.sizeBytes
      || (asset.rendition === "original" && verified.rendition === "legacy-optimized")) {
      throw new Error(`Ressource référencée non vérifiable : ${asset.resourceRef}.`);
    }
  }
  return verifiedCount;
}

// Réutilise les règles de références V6 sur les enregistrements et les octets
// relus en destination, indépendamment des phases. Les fichiers auxiliaires
// ne sont pas des données restaurées et restent vérifiés lors de la lecture ZIP.
export async function verifyDestinationReferences(manifest, readRows) {
  const collections = {};
  for (const name of BACKUP_COLLECTION_NAMES) {
    collections[name] = [];
    const ids = (manifest.collections[name] || []).map(row => row.id);
    for (let offset = 0; offset < ids.length; offset += RESTORE_BATCH_SIZE) {
      const batch = ids.slice(offset, offset + RESTORE_BATCH_SIZE);
      const values = await readRows(name, batch);
      if (!Array.isArray(values) || values.length !== batch.length || values.some(value => value == null)) {
        throw new Error(`Références : lecture destination incomplète pour ${name}.`);
      }
      collections[name].push(...values.map((value, index) => ({ ...value, id: batch[index] })));
    }
  }
  const entries = new Map();
  for (const asset of manifest.assets || []) {
    const reference = asset.resourceRef || "";
    let target;
    if (reference.startsWith("firestore-chunks:")) {
      const parts = reference.slice("firestore-chunks:".length).split(":");
      parts.pop();
      target = parts.join(":");
    } else {
      const prefix = ["legacy-document:", "embedded:"].find(value => reference.startsWith(value));
      target = prefix ? reference.slice(prefix.length) : null;
    }
    if (!target || !asset.archivePath) throw new Error(`Référence documentaire non vérifiable : ${reference}.`);
    const docs = await readRows("documents", [target]);
    const doc = docs?.[0];
    if (!doc || typeof doc.chunkVersion !== "string" || !Number.isSafeInteger(doc.chunkCount) || doc.chunkCount < 0
      || doc.chunkCount > Math.ceil(MAX_FILE_BYTES / FILE_CHUNK_BYTES)) {
      throw new Error(`Métadonnées documentaires non vérifiables : ${target}.`);
    }
    const parts = [];
    for (let start = 0; start < doc.chunkCount; start += RESTORE_BATCH_SIZE) {
      const ids = Array.from({ length: Math.min(RESTORE_BATCH_SIZE, doc.chunkCount - start) },
        (_, index) => documentChunkId(target, doc.chunkVersion, start + index));
      const chunks = await readRows("documentChunks", ids);
      if (!Array.isArray(chunks) || chunks.length !== ids.length
        || chunks.some(chunk => !(chunk?.data instanceof Uint8Array))) {
        throw new Error(`Fragments absents pour les références : ${target}.`);
      }
      parts.push(...chunks.map(chunk => Buffer.from(chunk.data)));
    }
    entries.set(asset.archivePath, Buffer.concat(parts));
  }
  const { auxiliaryFiles: _archiveOnlyAuxiliaryFiles, ...destinationManifest } = manifest;
  const report = await verifyBackupArchive({ ...destinationManifest, collections }, entries);
  if (!report.valid) throw new Error(`Références ou ressources destination invalides : ${report.errors.map(item => item.code).join(", ")}.`);
  return { warnings: report.warnings };
}

export function buildRestorePhases(validated) {
  const { manifest } = validated.archive;
  assertRestorePhaseStrategies(RESTORE_PHASE_STRATEGIES);
  const phase = (name, collections) => ({
    name,
    records: collections.flatMap(collectionName => recordsInCollection(manifest, collectionName).map(record => ({ collection: collectionName, ...record })))
  });
  const phases = RESTORE_PHASE_STRATEGIES.map(([name, collections]) => phase(name, collections))
    .filter(item => item.records.length);
  const documentFiles = new Map();
  const documentFileVersions = new Map();
  const scheduledAssetVersions = new Set();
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
    if (prior && (prior.sha256 !== info.sha256 || prior.sizeBytes !== info.sizeBytes
      || prior.asset.rendition !== asset.rendition)) {
      const error = new Error(`Plusieurs contenus incompatibles ciblent le document ${asset.documentId}.`);
      error.code = "restore-plan-document-assets-conflict";
      throw error;
    }
    const versions = documentFileVersions.get(asset.documentId) || new Map();
    const stored = versions.get(version) || { version, sha256: info.sha256, sizeBytes: info.sizeBytes, asset };
    versions.set(version, stored);
    documentFileVersions.set(asset.documentId, versions);
    if (!prior || version.localeCompare(prior.version) < 0) {
      documentFiles.set(asset.documentId, stored);
      const document = documentRows.get(asset.documentId);
      Object.assign(document.data, {
        storageMode: "firestore-chunks",
        chunkVersion: version,
        chunkCount: Math.ceil(info.sizeBytes / FILE_CHUNK_BYTES),
        storedSize: info.sizeBytes,
        fileSize: document.data.fileSize || asset.sizeBytes,
        fileName: asset.fileName || document.data.fileName || asset.documentId,
        mimeType: asset.mimeType || document.data.mimeType || "application/octet-stream",
        compressed: asset.rendition === "legacy-optimized"
      });
    }
    const versionKey = `${asset.documentId}\u0000${version}`;
    if (scheduledAssetVersions.has(versionKey)) continue;
    scheduledAssetVersions.add(versionKey);
    const chunkCount = Math.ceil(info.sizeBytes / FILE_CHUNK_BYTES);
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
    const storedVersions = targetDocumentId && documentFileVersions.get(targetDocumentId);
    const stored = storedVersions && [...storedVersions.values()].find(candidate =>
      (!targetVersion || candidate.version === targetVersion)
      && candidate.sha256 === info.sha256 && candidate.sizeBytes === info.sizeBytes);
    if (!stored) {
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
  const allowed = new Set([
    "action", "archiveBase64", "archiveFilePath", "passphrase", "operationId",
    "clientRequestId", "expectedArchiveSha256",
    "confirmationToken", "confirmed", "reason", "transferId", "formatHint",
    "byteLength", "capability", "sequence", "offset", "chunkBase64", "chunkSha256",
    "planSha256", "expectedPlanSha256", "expectedSelectionRevision", "selectionRevision",
    "changes", "limit"
  ]);
  if (Object.keys(data).some(key => !allowed.has(key))) throw new Error("Champ de requête non autorisé.");
  if ("clientRequestId" in data
    && (typeof data.clientRequestId !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.clientRequestId))) {
    throw new Error("Référence de demande invalide.");
  }
  if ("expectedArchiveSha256" in data
    && (typeof data.expectedArchiveSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(data.expectedArchiveSha256))) {
    throw new Error("Empreinte de l’archive sélectionnée invalide.");
  }
  if ("expectedArchiveSha256" in data
    && !["preflight-upload", "preflight-selective-upload"].includes(data.action)) {
    throw new Error("Empreinte de l’archive hors du préflight V6.");
  }
  if ("reason" in data && data.action !== "release-freeze") throw new Error("Champ de requête non autorisé.");
  const streamingActions = new Set([
    "preflight-streaming-selective", "execute-streaming-selective", "resume-streaming-selective",
    "preflight-streaming-full", "execute-streaming-full", "resume-streaming-full"
  ]);
  const localStreamingActions = new Set([
    "preflight-local-streaming-selective", "execute-local-streaming-selective", "resume-local-streaming-selective",
    "preflight-local-streaming-full", "execute-local-streaming-full", "resume-local-streaming-full"
  ]);
  const legacyPathStreamingActions = new Set([
    "preflight-streaming-selective", "execute-streaming-selective",
    "preflight-streaming-full", "execute-streaming-full"
  ]);
  const streamingArchiveActions = new Set([
    "preflight-streaming-selective", "execute-streaming-selective",
    "preflight-streaming-full", "execute-streaming-full"
  ]);
  if ((("archiveFilePath" in data || "passphrase" in data) && !streamingActions.has(data.action))
    && !localStreamingActions.has(data.action)) throw new Error("Fichier local ou phrase secrète Streaming v2 invalide.");
  if (("archiveFilePath" in data && !legacyPathStreamingActions.has(data.action))
    || ("archiveBase64" in data && (streamingActions.has(data.action) || localStreamingActions.has(data.action)))
    || (streamingArchiveActions.has(data.action)
      && (typeof data.archiveFilePath !== "string" || data.archiveFilePath.length > 2048
        || typeof data.passphrase !== "string" || data.passphrase.length < 16 || data.passphrase.length > 4096))) {
    throw new Error("Fichier local ou phrase secrète Streaming v2 invalide.");
  }
  if (!["start-upload", "preflight", "preflight-upload", "resume", "execute", "status", "cancel",
    "preflight-selective", "preflight-selective-upload", "execute-selective", "resume-selective", "status-selective", "cancel-selective",
    ...streamingActions,
    ...localStreamingActions,
    "begin-local-upload", "append-local-upload-chunk", "resume-local-upload",
    "seal-local-upload", "cancel-local-upload", "get-selective-plan-page", "inspect-upload",
    "update-selective-selection", "release-status", "active-release-status",
    "release-freeze"].includes(data.action)) {
    throw new Error("Action de restauration inconnue.");
  }
  const requiresOperationId = ![
    "start-upload", "preflight", "preflight-selective", "preflight-streaming-selective",
    "preflight-streaming-full", "begin-local-upload", "append-local-upload-chunk",
    "resume-local-upload", "seal-local-upload", "cancel-local-upload",
    "preflight-local-streaming-selective", "preflight-local-streaming-full", "active-release-status"
  ].includes(data.action);
  if (requiresOperationId && (typeof data.operationId !== "string" || !/^[0-9a-f-]{36}$/.test(data.operationId))) {
    throw new Error("Identifiant d’opération invalide.");
  }
  if (data.action === "preflight" && typeof data.archiveBase64 !== "string") throw new Error("Archive manquante.");
  if (data.action === "preflight-selective" && typeof data.archiveBase64 !== "string") throw new Error("Archive manquante.");
  if (data.action === "preflight-upload" && typeof data.operationId !== "string") throw new Error("Identifiant d’opération invalide.");
  if (data.action === "execute" && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
  if (data.action === "execute-selective" && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
  if (data.action === "execute-streaming-selective"
    && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
  if (data.action === "execute-streaming-full"
    && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
  if (["execute-local-streaming-full", "execute-local-streaming-selective"].includes(data.action)
    && (data.confirmed !== true || typeof data.confirmationToken !== "string")) {
    throw new Error("Confirmation explicite requise.");
  }
  if (data.action === "release-freeze" && (data.confirmed !== true
    || (data.reason !== undefined && (typeof data.reason !== "string" || data.reason.length > 200)))) {
    throw new Error("Confirmation explicite requise.");
  }
  const localTransferActions = new Set([
    "append-local-upload-chunk", "resume-local-upload", "seal-local-upload",
    "cancel-local-upload", "preflight-local-streaming-full",
    "preflight-local-streaming-selective"
  ]);
  if (localTransferActions.has(data.action)
    && (typeof data.transferId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.transferId))) {
    throw new Error("Identifiant de transfert invalide.");
  }
  if (data.action === "begin-local-upload"
    && (data.formatHint !== "V96STRM2" || !Number.isSafeInteger(data.byteLength)
      || data.byteLength <= 0 || data.byteLength > 512 * 1024 * 1024)) {
    throw new Error("Taille ou format de transfert invalide.");
  }
  if (["append-local-upload-chunk", "seal-local-upload"].includes(data.action)
    && (typeof data.capability !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(data.capability))) {
    throw new Error("Capability de transfert invalide.");
  }
  if (data.action === "append-local-upload-chunk"
    && (!Number.isSafeInteger(data.sequence) || data.sequence < 0
      || !Number.isSafeInteger(data.offset) || data.offset < 0
      || typeof data.chunkBase64 !== "string" || data.chunkBase64.length > 700_000
      || !/^[a-f0-9]{64}$/.test(data.chunkSha256 || ""))) {
    throw new Error("Bloc de transfert invalide.");
  }
  const localStreamingPreflight = ["preflight-local-streaming-full", "preflight-local-streaming-selective"];
  const localStreamingExecution = ["execute-local-streaming-full", "execute-local-streaming-selective"];
  if (localStreamingPreflight.includes(data.action)
    && (typeof data.transferId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.transferId)
      || typeof data.passphrase !== "string" || data.passphrase.length < 16 || data.passphrase.length > 4096)) {
    throw new Error("Transfert local ou phrase secrète Streaming v2 invalide.");
  }
  if (localStreamingExecution.includes(data.action)
    && (typeof data.passphrase !== "string" || data.passphrase.length < 16 || data.passphrase.length > 4096)) {
    throw new Error("Transfert local ou phrase secrète Streaming v2 invalide.");
  }
  if (["get-selective-plan-page", "update-selective-selection"].includes(data.action)
    && !/^[a-f0-9]{64}$/.test((data.action === "get-selective-plan-page" ? data.planSha256 : data.expectedPlanSha256) || "")) {
    throw new Error("Empreinte de plan sélectif invalide.");
  }
  if (data.action === "get-selective-plan-page"
    && (!Number.isSafeInteger(data.offset) || data.offset < 0
      || !Number.isSafeInteger(data.limit) || data.limit < 1 || data.limit > 50)) {
    throw new Error("Pagination du plan sélectif invalide.");
  }
  if (data.action === "update-selective-selection"
    && (!Number.isSafeInteger(data.expectedSelectionRevision) || data.expectedSelectionRevision < 0
      || !Array.isArray(data.changes) || data.changes.length < 1 || data.changes.length > 50
      || data.changes.some(change => !change || typeof change.itemKey !== "string"
        || !/^[a-f0-9]{64}$/.test(change.itemKey)
        || typeof change.selected !== "boolean"))) {
    throw new Error("Modification de sélection invalide.");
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
