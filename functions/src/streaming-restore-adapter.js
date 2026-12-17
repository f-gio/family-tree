import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { resolve, relative, sep, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { GeoPoint, Timestamp } from "firebase-admin/firestore";
import { BACKUP_COLLECTION_NAMES } from "../shared/js/backup-archive.js";
import { buildRestorePhases } from "./restore-core.js";
import { inventoryKnownRestoreDependencies, prepareSelectiveRestorePlan } from "./restore-selective-plan.js";
import {
  acquireSelectiveLease, deserializePlan, finishSelectiveRun, interruptSelectiveRun,
  prepareSelectiveJournal, runSelectiveGroups, verifySelectiveDestination, verifySelectiveFragments
} from "./restore-selective-run.js";

const require = createRequire(import.meta.url);
const streaming = require("./streaming-archive.cjs");
const STREAMING_RESTORE_MAX_LOGICAL_BYTES = 64 * 1024 * 1024;
const STREAMING_RESTORE_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const STREAMING_RESTORE_COLLECTIONS = new Set([...BACKUP_COLLECTION_NAMES, "documentChunks"]);
const REST_VALUE_TYPES = new Set([
  "nullValue", "booleanValue", "integerValue", "doubleValue", "timestampValue",
  "stringValue", "bytesValue", "referenceValue", "geoPointValue", "arrayValue", "mapValue"
]);

class UnresolvedStreamingReference extends Error {
  constructor(resourceName) {
    super("Référence REST hors racine source, remappage implicite interdit.");
    this.resourceName = resourceName;
  }
}

function assertRoot(root) {
  const match = typeof root === "string"
    && root.match(/^projects\/([^/]+)\/databases\/([^/]+)\/documents$/);
  if (!match) throw new Error("Racine Streaming v2 invalide.");
  return { projectId: match[1], databaseId: match[2] };
}

function nativeValue(value, { root, db }) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Valeur REST Firestore invalide.");
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || !REST_VALUE_TYPES.has(keys[0])) {
    throw new Error("Type REST Firestore inconnu ou ambigu.");
  }
  const [type] = keys;
  const data = value[type];
  switch (type) {
    case "nullValue":
      if (data !== null) throw new Error("Valeur null REST invalide.");
      return null;
    case "booleanValue":
    case "stringValue":
      if (typeof data !== (type === "booleanValue" ? "boolean" : "string")) {
        throw new Error("Valeur REST typée invalide.");
      }
      return data;
    case "integerValue": {
      if (typeof data !== "string" || !/^-?\d+$/.test(data)) throw new Error("Entier REST invalide.");
      const integer = BigInt(data);
      if (integer < BigInt(Number.MIN_SAFE_INTEGER) || integer > BigInt(Number.MAX_SAFE_INTEGER)) {
        return integer;
      }
      return Number(integer);
    }
    case "doubleValue": {
      if (data === "NaN") return NaN;
      if (data === "Infinity") return Infinity;
      if (data === "-Infinity") return -Infinity;
      if (typeof data !== "number" || !Number.isFinite(data)) throw new Error("Double REST invalide.");
      return data;
    }
    case "timestampValue": {
      const timestamp = typeof data === "string"
        && data.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/);
      if (!timestamp) throw new Error("Horodatage REST invalide.");
      const date = new Date(data);
      const [, yearText, monthText, dayText, hourText, minuteText, secondText] = timestamp;
      const year = Number(yearText), month = Number(monthText), day = Number(dayText);
      const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
      const calendar = new Date(0);
      calendar.setUTCHours(0, 0, 0, 0);
      calendar.setUTCFullYear(year, month - 1, day);
      if (!Number.isFinite(date.getTime()) || calendar.getUTCFullYear() !== year
        || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day
        || hour > 23 || minute > 59 || second > 59
        || Number(timestamp[9] || 0) > 23 || Number(timestamp[10] || 0) > 59) {
        throw new Error("Horodatage REST invalide.");
      }
      // REST timestamps may carry sub-millisecond precision and offsets.
      const fraction = timestamp[7] || "";
      const nanos = Number((fraction + "000000000").slice(0, 9));
      const seconds = Math.floor(date.getTime() / 1000);
      return new Timestamp(seconds, nanos);
    }
    case "bytesValue":
      if (typeof data !== "string") throw new Error("Bytes REST invalides.");
      return Buffer.from(data, "base64");
    case "referenceValue": {
      if (typeof data !== "string" || !data.startsWith(`${root}/`)) {
        throw new UnresolvedStreamingReference(data);
      }
      const path = data.slice(root.length + 1);
      if (!path || path.split("/").length % 2 !== 0) throw new Error("Chemin de référence REST invalide.");
      return db.doc(path);
    }
    case "geoPointValue":
      if (!data || !Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)) {
        throw new Error("GeoPoint REST invalide.");
      }
      return new GeoPoint(data.latitude, data.longitude);
    case "arrayValue":
      if (!data || !Array.isArray(data.values || [])) throw new Error("Tableau REST invalide.");
      return (data.values || []).map(item => nativeValue(item, { root, db }));
    case "mapValue":
      if (!data || !data.fields || typeof data.fields !== "object" || Array.isArray(data.fields)) {
        throw new Error("Carte REST invalide.");
      }
      return Object.fromEntries(Object.entries(data.fields)
        .map(([key, nested]) => [key, nativeValue(nested, { root, db })]));
    default:
      throw new Error("Type REST Firestore non pris en charge.");
  }
}

function adaptDocument(document, { root, db }) {
  const relative = document.name.slice(root.length + 1);
  const parts = relative.split("/");
  if (parts.length !== 2) {
    return { type: "excluded", reason: "Sous-collection hors périmètre restaurable V6", path: relative };
  }
  const [collection, id] = parts;
  if (!collection || !id || collection.includes("/") || id.includes("/")) {
    throw new Error("Chemin de document Streaming v2 invalide.");
  }
  if (!STREAMING_RESTORE_COLLECTIONS.has(collection)) {
    return {
      type: "excluded",
      reason: ["users", "settings", "transcriptionDrafts"].includes(collection)
        ? "Collection privée exclue du contrat V6"
        : "Collection inconnue du contrat V6",
      path: relative,
      collection
    };
  }
  let data;
  try {
    data = Object.fromEntries(Object.entries(document.fields || {})
      .map(([key, value]) => [key, nativeValue(value, { root, db })]));
  } catch (error) {
    if (error instanceof UnresolvedStreamingReference) {
      return {
        type: "unresolved",
        reason: "Référence hors racine source, aucune conversion ni remappage implicite.",
        resourceName: error.resourceName
      };
    }
    throw error;
  }
  return {
    type: "record",
    record: { collection, id, data },
    nativeMetadata: { createTime: document.createTime, updateTime: document.updateTime }
  };
}

function summarizeRestFields(fields, counts = {}) {
  for (const value of Object.values(fields || {})) {
    const type = value && typeof value === "object" ? Object.keys(value)[0] : "invalid";
    counts[type || "invalid"] = (counts[type || "invalid"] || 0) + 1;
    if (type === "mapValue") summarizeRestFields(value.mapValue?.fields, counts);
    if (type === "arrayValue") {
      for (const item of value.arrayValue?.values || []) {
        const nestedType = item && typeof item === "object" ? Object.keys(item)[0] : "invalid";
        counts[nestedType || "invalid"] = (counts[nestedType || "invalid"] || 0) + 1;
        if (nestedType === "mapValue") summarizeRestFields(item.mapValue?.fields, counts);
      }
    }
  }
  return counts;
}

/**
 * Pure adaptation/simulation: it does not persist data. Unknown collection
 * names remain excluded; unresolved and incompatible references remain blocked
 * by the qualified C1 dependency planner rather than being remapped here.
 */
export async function inspectStreamingArchive(file, password, {
  db, expectedProject, expectedRoot, simulationLimitBytes = STREAMING_RESTORE_MAX_LOGICAL_BYTES
} = {}) {
  const root = expectedRoot || `projects/${expectedProject || "demo-b3b-local"}/databases/(default)/documents`;
  const scope = assertRoot(root);
  if (!Number.isSafeInteger(simulationLimitBytes) || simulationLimitBytes <= 0) {
    throw new Error("Plafond de simulation Streaming v2 invalide.");
  }
  const manifest = streaming.verifyFile(file, password, { expectedProject, expectedRoot: root });
  const canSimulatePlan = manifest.inventory.logicalBytes <= simulationLimitBytes;
  if (canSimulatePlan && (!db || typeof db.doc !== "function")) {
    throw new Error("Adaptateur Streaming v2 : base Firestore requise pour simuler les références.");
  }
  const records = [];
  const exclusions = [];
  const unresolvedStreamingReferences = [];
  const missingParents = [];
  const streamSummary = { documents: 0, excludedDocuments: 0, fieldTypes: {} };
  for await (const item of streaming.recoverRecords(file, password, { expectedProject, expectedRoot: root })) {
    if (item.kind === "collection") continue;
    if (item.kind === "missing") {
      if (canSimulatePlan) missingParents.push(item.name.slice(root.length + 1));
      continue;
    }
    streamSummary.documents++;
    if (!canSimulatePlan) {
      const relative = item.document.name.slice(root.length + 1);
      if (relative.split("/").length !== 2 || !STREAMING_RESTORE_COLLECTIONS.has(relative.split("/")[0])) {
        streamSummary.excludedDocuments++;
      }
      summarizeRestFields(item.document.fields, streamSummary.fieldTypes);
      continue;
    }
    const adapted = adaptDocument(item.document, { root, db });
    if (adapted.type === "excluded") exclusions.push(adapted);
    else if (adapted.type === "unresolved") unresolvedStreamingReferences.push(adapted);
    else records.push(adapted);
  }
  if (!canSimulatePlan) {
    return {
      format: streaming.MAGIC.toString("ascii"),
      root,
      inventory: manifest.inventory,
      fragments: manifest.diagnostic.fragments,
      records: [],
      exclusions: [],
      missingParents: [],
      nativeMetadata: [],
      unresolvedReferences: [],
      dependencyCoverageUnknown: ["Références métier non calculées au-delà de la limite mémoire de simulation."],
      streamSummary,
      simulation: { ready: false, reason: "Volume logique supérieur au plafond mémoire de simulation.", writes: 0 },
      guarantees: {
        framesAndManifestVerifiedBeforeRecovery: true,
        sourceCaptureAtomic: false,
        businessReferenceCompleteness: false,
        excludedCollections: ["users", "settings", "transcriptionDrafts"],
        nativeMetadataRestored: false,
        requiredV6CollectionNames: BACKUP_COLLECTION_NAMES,
        absentRequiredCollections: null
      }
    };
  }
  const eligibleRecords = records.map(item => item.record);
  const sourceCollections = new Set(Object.keys(manifest.inventory.perCollection)
    .map(path => path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path)
    .filter(path => !path.includes("/")));
  const absentCollections = BACKUP_COLLECTION_NAMES.filter(name => !sourceCollections.has(name));
  const dependencyInventory = inventoryKnownRestoreDependencies(eligibleRecords);
  const unresolvedReferences = [
    ...dependencyInventory.unresolvedReferences,
    ...unresolvedStreamingReferences
  ];
  const destination = new Map(eligibleRecords.map(item => [`${item.collection}/${item.id}`, null]));
  for (const [path, dependencies] of dependencyInventory.dependencies) {
    for (const dependency of dependencies) {
      if (!destination.has(dependency)) {
        destination.set(dependency, null);
        unresolvedReferences.push({ path, type: "dependency", id: dependency });
      }
    }
  }
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: streaming.fileSha256(file),
    destinationId: scope.projectId,
    records: eligibleRecords,
    destination,
    dependencies: dependencyInventory.dependencies
  });
  return {
    format: streaming.MAGIC.toString("ascii"),
    root,
    sha256: streaming.fileSha256(file),
    objectCount: records.length,
    inventory: manifest.inventory,
    fragments: manifest.diagnostic.fragments,
    records,
    exclusions,
    missingParents,
    nativeMetadata: records.map(item => ({ collection: item.record.collection, id: item.record.id, ...item.nativeMetadata })),
    unresolvedReferences,
    dependencyCoverageUnknown: dependencyInventory.unqualified,
    simulation: {
      ready: true,
      counts: plan.operations.reduce((counts, item) => {
        counts[item.action] = (counts[item.action] || 0) + 1;
        return counts;
      }, {}),
      planSha256: plan.planSha256,
      writes: 0
    },
    guarantees: {
      framesAndManifestVerifiedBeforeRecovery: true,
      sourceCaptureAtomic: false,
      businessReferenceCompleteness: false,
      excludedCollections: ["users", "settings", "transcriptionDrafts"],
      nativeMetadataRestored: false,
      requiredV6CollectionNames: BACKUP_COLLECTION_NAMES,
      absentRequiredCollections: absentCollections
    }
  };
}

function assertStreamingLocal(db) {
  if (process.env.GCLOUD_PROJECT !== "demo-b3b-local"
    || process.env.FUNCTIONS_EMULATOR !== "true"
    || !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || "")
    || db?.projectId !== "demo-b3b-local") {
    throw new Error("Streaming v2 en écriture exige les émulateurs locaux du projet fictif.");
  }
}

function assertApprovedStreamingFile(file) {
  const approvedRoot = resolve(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
  const resolved = resolve(file);
  const contained = candidate => {
    const path = relative(approvedRoot, candidate);
    return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  };
  if (!contained(resolved)) throw new Error("Archive Streaming v2 hors du répertoire local approuvé.");
  const stat = lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0
    || stat.size > STREAMING_RESTORE_MAX_ARCHIVE_BYTES) {
    throw new Error("Archive Streaming v2 invalide ou hors plafond local.");
  }
  const real = realpathSync(resolved);
  if (!contained(real)) throw new Error("Archive Streaming v2 hors du répertoire local approuvé.");
  return real;
}

function assertStreamingPlanReady(inspected) {
  if (inspected.format !== "V96STRM2" || inspected.simulation?.ready !== true
    || inspected.inventory.logicalBytes > STREAMING_RESTORE_MAX_LOGICAL_BYTES) {
    throw new Error("Archive Streaming v2 hors plafond de raccordement C1.");
  }
  if (inspected.guarantees.absentRequiredCollections?.length) {
    throw new Error("Archive Streaming v2 incomplète : collection V6 requise absente.");
  }
  if (inspected.exclusions.length || inspected.unresolvedReferences.length
    || inspected.dependencyCoverageUnknown.length || inspected.missingParents.length) {
    throw new Error("Archive Streaming v2 contient des exclusions, références inconnues ou parents absents; écriture refusée.");
  }
  const fragments = inspected.fragments;
  if (fragments.errors || fragments.unverifiable || fragments.orphan) {
    throw new Error("Inventaire de fragments Streaming v2 incomplet ou incohérent.");
  }
}

function streamingValidated(inspected) {
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  const chunks = [];
  for (const { record } of inspected.records) {
    if (record.collection === "documentChunks") chunks.push({ id: record.id, ...record.data });
    else collections[record.collection].push({ id: record.id, ...record.data });
  }
  const identifiers = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [
    name, collections[name].map(record => record.id)
  ]));
  const inventory = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, {
    present: true,
    recordCount: collections[name].length,
    ids: identifiers[name]
  }]));
  const chunksByDocument = new Map();
  for (const chunk of chunks) {
    const key = `${chunk.documentId}\u0000${chunk.version}`;
    if (!chunksByDocument.has(key)) chunksByDocument.set(key, []);
    chunksByDocument.get(key).push(chunk);
  }
  const assets = [];
  for (const document of collections.documents) {
    if (document.storageMode !== "firestore-chunks") continue;
    const version = document.chunkVersion;
    const group = chunksByDocument.get(`${document.id}\u0000${version}`) || [];
    group.sort((left, right) => left.index - right.index);
    if (!version || !Number.isSafeInteger(document.chunkCount) || document.chunkCount < 1
      || group.length !== document.chunkCount
      || group.some((chunk, index) => chunk.index !== index)
      || !Number.isSafeInteger(document.storedSize) || document.storedSize < 0) {
      throw new Error(`Fragments Streaming v2 incomplets pour le document ${document.id}.`);
    }
    const hash = createHash("sha256");
    let sizeBytes = 0;
    for (const chunk of group) {
      const bytes = Buffer.from(chunk.data);
      hash.update(bytes);
      sizeBytes += bytes.byteLength;
    }
    if (sizeBytes !== document.storedSize) {
      throw new Error(`Taille des fragments Streaming v2 divergente pour le document ${document.id}.`);
    }
    assets.push({
      documentId: document.id,
      pageId: `streaming:${document.id}`,
      photographId: document.id,
      rendition: "legacy-file",
      resourceRef: `firestore-chunks:${document.id}:${version}`,
      archivePath: `streaming/${encodeURIComponent(document.id)}.bin`,
      sizeBytes,
      sha256: hash.digest("hex"),
      fileName: document.fileName || document.id,
      mimeType: document.mimeType || "application/octet-stream"
    });
  }
  const manifest = {
    version: 2,
    sourceProvenance: "V96STRM2",
    collections,
    identifiers,
    inventory,
    assets,
    capture: { consistent: false, changeDetected: false, strategy: "single-pass-streaming-capture" },
    streaming: {
      inventory: inspected.inventory,
      chunks,
      diagnostic: inspected.fragments,
      sourceCaptureAtomic: false
    }
  };
  return {
    sha256: inspected.sha256,
    manifestDigest: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"),
    objectCount: inspected.objectCount,
    archive: { manifest, integrity: { valid: true, warnings: ["Capture source non atomique."] } },
    streaming: true,
    auditRecord: {
      schemaVersion: 1,
      archiveVersion: 2,
      sourceProvenance: "V96STRM2",
      capture: manifest.capture,
      streamingInventory: inspected.inventory,
      streamingFragments: inspected.fragments
    }
  };
}

export async function prepareStreamingSelectiveJournal({
  db, file, password, operatorUid, operatorEmail, expectedProject = "demo-b3b-local", transferId
}) {
  assertStreamingLocal(db);
  file = assertApprovedStreamingFile(file);
  const inspected = await inspectStreamingArchive(file, password, {
    db,
    expectedProject,
    expectedRoot: `projects/${expectedProject}/databases/(default)/documents`,
    simulationLimitBytes: STREAMING_RESTORE_MAX_LOGICAL_BYTES
  });
  assertStreamingPlanReady(inspected);
  const validated = streamingValidated(inspected);
  const operation = await prepareSelectiveJournal({
    db, validated, records: inspected.records.map(item => item.record),
    operatorUid, operatorEmail, transferId
  });
  return {
    ...operation,
    ...(transferId ? { transferId } : {}),
    format: "V96STRM2",
    sourceCaptureAtomic: false,
    archiveSha256: inspected.sha256,
    physicalBytes: statSync(file).size,
    logicalBytes: inspected.inventory.logicalBytes,
    logicalLimitBytes: STREAMING_RESTORE_MAX_LOGICAL_BYTES,
    inspectionState: "cryptographic-and-logical-validation-passed"
  };
}

export async function prepareStreamingFullInput({ db, file, password, expectedProject = "demo-b3b-local" }) {
  assertStreamingLocal(db);
  file = assertApprovedStreamingFile(file);
  const inspected = await inspectStreamingArchive(file, password, {
    db,
    expectedProject,
    expectedRoot: `projects/${expectedProject}/databases/(default)/documents`,
    simulationLimitBytes: STREAMING_RESTORE_MAX_LOGICAL_BYTES
  });
  assertStreamingPlanReady(inspected);
  const validated = streamingValidated(inspected);
  validated.zipEntries = new Map();
  // Les fragments existent déjà comme documents Firestore et sont projetés
  // en phases ci-dessous. Ne pas demander au constructeur ZIP C1 de recréer
  // les assetJobs : le manifeste garde néanmoins les assets pour ses
  // vérifications SHA indépendantes après écriture.
  const phases = buildRestorePhases({
    ...validated,
    archive: {
      ...validated.archive,
      manifest: { ...validated.archive.manifest, assets: [] }
    }
  });
  const chunks = inspected.records
    .filter(item => item.record.collection === "documentChunks")
    .map(item => item.record);
  if (chunks.length) phases.push({ name: "fragments-streaming", records: chunks });
  phases.assetJobs = [];
  return { inspected, validated, phases };
}

export async function executeStreamingSelectiveJournal({
  db, file, password, operationId, confirmationToken, operatorUid, operatorEmail, resume = false,
  expectedProject = "demo-b3b-local"
}) {
  assertStreamingLocal(db);
  file = assertApprovedStreamingFile(file);
  const inspected = await inspectStreamingArchive(file, password, {
    db,
    expectedProject,
    expectedRoot: `projects/${expectedProject}/databases/(default)/documents`,
    simulationLimitBytes: STREAMING_RESTORE_MAX_LOGICAL_BYTES
  });
  assertStreamingPlanReady(inspected);
  const validated = streamingValidated(inspected);
  const snapshot = await db.collection("selectiveRestoreJournals").doc(operationId).get();
  const journal = snapshot.exists ? snapshot.data() : null;
  if (!journal || journal.operatorUid !== operatorUid || journal.operatorEmail !== operatorEmail
    || journal.archiveSha256 !== inspected.sha256 || journal.selective !== true) {
    throw new Error("Journal sélectif Streaming v2 inconnu ou archive différente.");
  }
  const plan = deserializePlan(journal.planGzip, journal.planSha256);
  const leaseToken = await acquireSelectiveLease(db, {
    operationId, planSha256: journal.planSha256, confirmationToken, resume
  });
  try {
    const execution = await runSelectiveGroups(db, {
      operationId, plan, records: inspected.records.map(item => item.record), leaseToken
    });
    const readRows = async paths => {
      const snapshots = await db.getAll(...paths.map(path => db.doc(path)));
      return snapshots.map(item => item.exists ? item.data() : null);
    };
    const verifiedCount = await verifySelectiveDestination(plan, readRows);
    await verifySelectiveFragments(plan, validated.archive.manifest, async (collection, ids) => {
      const snapshots = await db.getAll(...ids.map(id => db.doc(`${collection}/${id}`)));
      return snapshots.map(item => item.exists ? item.data() : null);
    });
    await finishSelectiveRun(db, { operationId, leaseToken });
    return {
      operationId, status: "verified", verifiedCount, execution,
      archiveSha256: inspected.sha256, format: "V96STRM2",
      sourceCaptureAtomic: false
    };
  } catch (error) {
    await interruptSelectiveRun(db, { operationId, leaseToken, error });
    throw error;
  }
}

export { nativeValue as decodeStreamingFirestoreValue };
