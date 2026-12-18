/* Runtime local du mode sélectif C1 : exclusivement l'émulateur fictif
   demo-b3b-local via la callable. Le gel réutilise le document
   settings/maintenance (état "running"/"interrupted"/"verified", sans
   expiration) ; le journal vit dans selectiveRestoreJournals et porte le plan
   compressé, l'opérateur et le point de reprise. Les empreintes réutilisent
   comparableValue du cœur : même normalisation à la préparation, à
   l'exécution et à la vérification. Aucune écriture hors émulateur et hors
   plan qualifié (préconditions relues à chaque groupe). */

import { createHash, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { Reader, ZipReader } from "@zip.js/zip.js";
import { FieldValue } from "firebase-admin/firestore";
import {
  comparableValue, FILE_CHUNK_BYTES, makeRestoreAuditRecord, operationId,
  readStoredAsset, validateStoredZip, verifyManifestFragments
} from "./restore-core.js";
import {
  inventoryKnownRestoreDependencies, prepareQualifiedSelectiveRestorePlan, recalculateSelectiveSelection,
  selectivePlanCategoryCounts
} from "./restore-selective-plan.js";

export const SELECTIVE_JOURNAL_COLLECTION = "selectiveRestoreJournals";
export const SELECTIVE_MAX_PRECONDITIONS = 10_000;
export const RESTORE_SELECTIVE_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const LEASE_MS = 240_000;

const digest = value => createHash("sha256").update(JSON.stringify(comparableValue(value))).digest("hex");
const planBody = plan => ({
  version: plan.version, archiveSha256: plan.archiveSha256, destinationId: plan.destinationId,
  ...(Number.isSafeInteger(plan.selectionRevision) ? { selectionRevision: plan.selectionRevision } : {}),
  ...(Array.isArray(plan.forcedExclusions) ? { forcedExclusions: plan.forcedExclusions } : {}),
  preconditions: plan.preconditions, operations: plan.operations, atomicGroups: plan.atomicGroups
});

export function assertSelectiveEnvironment(env = process.env, {
  db, validated, purpose = "execute"
} = {}) {
  const projectId = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || "";
  const local = projectId === "demo-b3b-local"
    && env.FUNCTIONS_EMULATOR === "true"
    && /^127\.0\.0\.1:\d+$/.test(env.FIRESTORE_EMULATOR_HOST || "")
    && (!db?.projectId || db.projectId === "demo-b3b-local");
  if (local) return "demo-b3b-local";

  const recettePreparation = projectId === "la-nostra-storia-recette"
    && !env.FUNCTIONS_EMULATOR
    && !env.FIRESTORE_EMULATOR_HOST
    && !env.FIREBASE_AUTH_EMULATOR_HOST
    && !env.STORAGE_EMULATOR_HOST
    && purpose === "prepare-v6"
    && validated?.streaming !== true
    && validated?.archive?.manifest?.version === 6
    && db?.projectId === "la-nostra-storia-recette";
  if (recettePreparation) return "la-nostra-storia-recette";

  throw new Error("Mode sélectif : exécution réservée aux émulateurs locaux; préparation recette limitée à V6.");
}

export function assertPlanCapacity(plan) {
  if (!Array.isArray(plan?.preconditions) || plan.preconditions.length > SELECTIVE_MAX_PRECONDITIONS) {
    throw new Error(`Mode sélectif : plan hors capacité locale (préconditions ${plan?.preconditions?.length}).`);
  }
}

function assertSerializedPlanCapacity(serialized) {
  // Firestore limite un document à 1 Mio. On garde une marge pour le journal,
  // les compteurs, le motif d’audit et les champs de contrôle.
  if (!Buffer.isBuffer(serialized?.planGzip) || serialized.planGzip.byteLength > 700 * 1024) {
    throw new Error("Mode sélectif : plan compressé supérieur à la capacité sûre du journal Firestore.");
  }
}

export function serializePlan(plan) {
  const body = planBody(plan);
  return { planSha256: digest(body), planGzip: gzipSync(Buffer.from(JSON.stringify(body))) };
}

export function deserializePlan(planGzip, planSha256) {
  const body = JSON.parse(gunzipSync(Buffer.from(planGzip)).toString("utf8"));
  if (digest(planBody(body)) !== planSha256) throw new Error("Empreinte du plan sélectif invalide.");
  return { ...body, planSha256 };
}

function forcedArchiveExclusions(validated) {
  const scopes = validated?.archive?.manifest?.collectionScopes || {};
  return Object.entries(scopes)
    .filter(([, scope]) => typeof scope === "string" && scope !== "all")
    .map(([collection, scope]) => ({
      selectionKey: createHash("sha256").update(`scope\u0000${validated.sha256}\u0000${collection}\u0000${scope}`).digest("hex"),
      identity: collection, kind: "collection-scope",
      label: `Périmètre limité : ${collection}`, category: "excluded",
      selected: false, selectable: false, reasonCode: "scope-limited",
      reasonText: `Le manifeste limite cette collection (${scope}).`,
      dependencyCount: 0, dependencyPreview: []
    }));
}

function categoryForOperation(operation) {
  if (operation.action === "create") return "recoverable";
  if (operation.action === "skip-identical") return "identical";
  if (operation.action === "preserve-divergent") return "preservedDivergent";
  if (operation.action === "blocked") return "blocked";
  if (operation.action === "excluded-user") return "excluded";
  throw new Error(`Catégorie de plan inconnue : ${operation.action}.`);
}

function projectOperation(operation) {
  const category = categoryForOperation(operation);
  const reasonCode = category === "blocked" ? operation.blockReason || "dependency"
    : category === "excluded" ? "user-excluded"
      : category === "identical" ? "already-identical"
        : category === "preservedDivergent" ? "divergent-preserved" : "recoverable";
  return {
    itemKey: operation.selectionKey,
    identity: operation.path,
    label: operation.path,
    kind: operation.path.split("/", 1)[0],
    category,
    selected: operation.selected === true,
    selectable: operation.baseAction === "create"
      && ["create", "excluded-user"].includes(operation.action)
      && operation.blockReason !== "atomic-group-too-large",
    reasonCode,
    reasonText: reasonCode === "external-document-history"
      ? "Document cité dans une révision historique absent de l’archive; compatibilité non démontrable, élément bloqué."
      : reasonCode === "dependency" ? "Dépendance bloquée, absente, divergente ou exclue; aucune écriture pour cet élément."
      : reasonCode === "atomic-group-too-large" ? "Groupe atomique supérieur à la limite."
        : reasonCode === "user-excluded" ? "Exclu par le choix courant."
          : reasonCode === "already-identical" ? "Déjà identique; aucune écriture."
            : reasonCode === "divergent-preserved" ? "Divergence préservée; aucun écrasement."
              : "Création compatible.",
    dependencyCount: operation.dependencies.length,
    dependencyPreview: operation.dependencies.slice(0, 5)
  };
}

function pageCategories(counts) {
  return {
    recoverable: counts.recoverable,
    identical: counts.identical,
    preservedDivergent: counts.preservedDivergent,
    blocked: counts.blocked,
    excluded: counts.excluded,
    totalAnalyzed: counts.totalAnalyzed
  };
}

export async function getSelectivePlanPage(db, {
  operationId, planSha256, offset = 0, limit = 50, operatorUid, operatorEmail
}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("Pagination du plan invalide.");
  }
  const ref = journalRef(db, operationId);
  const [snapshot, lockSnapshot] = await Promise.all([ref.get(), lockRef(db).get()]);
  const journal = snapshot.exists ? snapshot.data() : null;
  if (!journal || journal.operatorUid !== operatorUid || journal.operatorEmail !== operatorEmail) {
    throw new Error("Opération sélective inconnue.");
  }
  if (journal.status !== "prepared" || journal.planSha256 !== planSha256
    || !journal.expiresAt || Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()) {
    throw new Error("Plan sélectif périmé ou non consultable.");
  }
  if (lockSnapshot.exists) throw new Error("Un gel ou bail actif interdit la consultation du plan modifiable.");
  const plan = deserializePlan(journal.planGzip, journal.planSha256);
  const forced = plan.forcedExclusions || [];
  const rows = [...plan.operations.map(projectOperation), ...forced];
  if (offset > rows.length) throw new Error("Offset de plan hors limites.");
  const categories = pageCategories(selectivePlanCategoryCounts(plan, forced));
  const items = rows.slice(offset, offset + limit);
  return {
    operationId, planSha256: journal.planSha256,
    selectionRevision: journal.selectionRevision || 0,
    offset, limit, nextOffset: offset + items.length < rows.length ? offset + items.length : null,
    categories, items
  };
}

export async function updateSelectiveSelection(db, {
  operationId, expectedPlanSha256, expectedSelectionRevision, changes, operatorUid, operatorEmail
}) {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 50
    || !Number.isSafeInteger(expectedSelectionRevision) || expectedSelectionRevision < 0) {
    throw new Error("Modification de sélection invalide.");
  }
  const ref = journalRef(db, operationId);
  const snapshot = await ref.get();
  const journal = snapshot.exists ? snapshot.data() : null;
  if (!journal || journal.operatorUid !== operatorUid || journal.operatorEmail !== operatorEmail) {
    throw new Error("Opération sélective inconnue.");
  }
  if (journal.status !== "prepared" || journal.planSha256 !== expectedPlanSha256
    || (journal.selectionRevision || 0) !== expectedSelectionRevision
    || !journal.expiresAt || Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now()) {
    throw new Error("Plan sélectif périmé ou non modifiable.");
  }
  const plan = deserializePlan(journal.planGzip, journal.planSha256);
  const operationByKey = new Map(plan.operations.map(item => [item.selectionKey, item]));
  const seen = new Set();
  const selectedPaths = new Set(plan.operations.filter(item => item.selected === true).map(item => item.path));
  for (const change of changes) {
    if (!change || typeof change.itemKey !== "string" || typeof change.selected !== "boolean"
      || seen.has(change.itemKey)) throw new Error("Clé ou valeur de sélection invalide.");
    seen.add(change.itemKey);
    const operation = operationByKey.get(change.itemKey);
    if (!operation || operation.baseAction !== "create"
      || !["create", "excluded-user"].includes(operation.action)
      || operation.blockReason === "atomic-group-too-large") {
      throw new Error("Élément non sélectionnable.");
    }
    if (change.selected) selectedPaths.add(operation.path);
    else selectedPaths.delete(operation.path);
  }
  for (let offset = 0; offset < plan.preconditions.length; offset += 100) {
    const batch = plan.preconditions.slice(offset, offset + 100);
    const snapshots = await db.getAll(...batch.map(item => {
      const [collection, id] = item.path.split("/");
      if (!collection || !id || item.path.split("/").length !== 2) throw new Error("Précondition de plan invalide.");
      return db.doc(item.path);
    }));
    snapshots.forEach((current, index) => {
      const value = current.exists ? current.data() : null;
      if (digest(value) !== batch[index].digest) {
        throw new Error("Destination modifiée depuis l’analyse; nouvelle analyse requise.");
      }
    });
  }
  const nextRevision = expectedSelectionRevision + 1;
  const nextPlan = recalculateSelectiveSelection(plan, selectedPaths, nextRevision);
  assertPlanCapacity(nextPlan);
  nextPlan.forcedExclusions = plan.forcedExclusions || [];
  const serialized = serializePlan(nextPlan);
  assertSerializedPlanCapacity(serialized);
  const confirmationToken = randomBytes(32).toString("base64url");
  const categories = selectivePlanCategoryCounts(nextPlan, nextPlan.forcedExclusions);
  const counts = { create: 0, "skip-identical": 0, "preserve-divergent": 0, blocked: 0, "excluded-user": 0 };
  for (const operation of nextPlan.operations) counts[operation.action]++;
  const blocked = nextPlan.operations.filter(item => item.action === "blocked").slice(0, 50)
    .map(item => ({ path: item.path, blockedBy: item.blockedBy }));
  await db.runTransaction(async transaction => {
    const [currentSnapshot, lockSnapshot] = await Promise.all([
      transaction.get(ref), transaction.get(lockRef(db))
    ]);
    const current = currentSnapshot.exists ? currentSnapshot.data() : null;
    if (!current || current.operatorUid !== operatorUid || current.operatorEmail !== operatorEmail
      || current.status !== "prepared" || current.planSha256 !== expectedPlanSha256
      || (current.selectionRevision || 0) !== expectedSelectionRevision
      || Number(current.expiresAt?.toMillis?.() ?? current.expiresAt) <= Date.now()) {
      throw new Error("Concurrence ou rejeu : le plan sélectif a changé.");
    }
    if (lockSnapshot.exists) throw new Error("Un gel ou bail actif interdit de modifier la sélection.");
    transaction.update(ref, {
      planSha256: serialized.planSha256, planGzip: serialized.planGzip,
      selectionRevision: nextRevision, confirmationToken,
      groupCount: nextPlan.atomicGroups.length,
      preconditionCount: nextPlan.preconditions.length,
      counts, categories, blocked, updatedAt: new Date()
    });
  });
  return {
    operationId, planSha256: serialized.planSha256,
    selectionRevision: nextRevision, confirmationToken,
    counts, categories: pageCategories(categories), groupCount: nextPlan.atomicGroups.length
  };
}

const lockRef = db => db.doc("settings/maintenance");
const journalRef = (db, operationId) => db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(operationId);
const leaseActive = (lock, now = Date.now()) => lock?.kind === "backup-restore" && lock.expiresAt === null
  && lock.state === "running" && Number(lock.leaseExpiresAt?.toMillis?.() ?? lock.leaseExpiresAt) > now;
const validPath = value => typeof value === "string" && /^[^/]+\/[^/]+$/.test(value);

export async function openLocalSelectiveArchive(filePath) {
  assertSelectiveEnvironment();
  const approvedRoot = resolve(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
  const resolved = resolve(filePath);
  if (!resolved.startsWith(`${approvedRoot}${sep}`)) {
    throw new Error("Archive locale hors répertoire approuvé.");
  }
  const handle = await open(resolved, "r");
  let handleClosed = false;
  const closeHandle = async () => {
    if (!handleClosed) { handleClosed = true; await handle.close(); }
  };
  try {
    const { size } = await handle.stat();
    if (!Number.isSafeInteger(size) || size <= 0 || size > RESTORE_SELECTIVE_MAX_ARCHIVE_BYTES) {
      throw new Error(`Taille ZIP sélective invalide (limite ${RESTORE_SELECTIVE_MAX_ARCHIVE_BYTES} octets).`);
    }
    const source = new Reader(null);
    source.size = size;
    source.readUint8Array = async (offset, length) => {
      if (handleClosed) throw new Error("Archive locale fermée prématurément.");
      const buffer = Buffer.alloc(Math.min(length, size - offset));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    };
    const zip = new ZipReader(source, { checkCrc32: true, useWebWorkers: false });
    let entries;
    try {
      entries = await zip.getEntries();
    } catch (error) {
      await zip.close().catch(() => {});
      await closeHandle();
      throw error;
    }
    const opened = { zip, entries };
    try {
      const validated = await validateStoredZip(opened);
      const hash = createHash("sha256");
      let cursor = 0;
      while (cursor < size) {
        const buffer = Buffer.alloc(Math.min(4 * 1024 * 1024, size - cursor));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, cursor);
        hash.update(buffer.subarray(0, bytesRead));
        cursor += bytesRead;
      }
      validated.sha256 = hash.digest("hex");
      validated.zipEntries = opened.entries;
      validated.zipReader = opened.zip;
      // Le descripteur reste ouvert : les fragments sont relus plus tard via
      // readStoredAsset ; close() libère le lecteur et le descripteur.
      return {
        validated,
        close: async () => {
          await opened.zip.close().catch(() => {});
          await closeHandle();
        }
      };
    } catch (error) {
      await opened.zip.close().catch(() => {});
      await closeHandle();
      throw error;
    }
  } catch (error) {
    await closeHandle();
    throw error;
  }
}

export async function prepareSelectiveJournal({
  db, validated, records, operatorUid, operatorEmail, transferId
}) {
  const destinationId = assertSelectiveEnvironment(process.env, {
    db, validated, purpose: "prepare-v6"
  });
  const destination = new Map();
  for (let offset = 0; offset < records.length; offset += 100) {
    const batch = records.slice(offset, offset + 100);
    const snapshots = await db.getAll(...batch.map(row => db.doc(`${row.collection}/${row.id}`)));
    snapshots.forEach((snapshot, index) => {
      destination.set(`${batch[index].collection}/${batch[index].id}`, snapshot.exists ? snapshot.data() : null);
    });
  }
  const inventory = inventoryKnownRestoreDependencies(records);
  if (inventory.unresolvedReferences.length || inventory.unqualified.length) {
    // Garder le garde central : seules les dépendances historiques explicitement
    // classées ci-dessus peuvent passer en blocage local.
    prepareQualifiedSelectiveRestorePlan({
      archiveSha256: validated.sha256, destinationId, records, destination
    });
  }
  const externalPaths = [...new Set([...inventory.externalDependencies.values()].flat())];
  for (let offset = 0; offset < externalPaths.length; offset += 100) {
    const batch = externalPaths.slice(offset, offset + 100);
    const snapshots = await db.getAll(...batch.map(path => db.doc(path)));
    snapshots.forEach((snapshot, index) => {
      destination.set(batch[index], snapshot.exists ? snapshot.data() : null);
    });
  }
  const plan = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: validated.sha256, destinationId, records, destination
  });
  assertPlanCapacity(plan);
  plan.forcedExclusions = forcedArchiveExclusions(validated);
  const counts = { create: 0, "skip-identical": 0, "preserve-divergent": 0, blocked: 0 };
  for (const item of plan.operations) counts[item.action]++;
  const blocked = plan.operations.filter(item => item.action === "blocked").slice(0, 50)
    .map(item => ({ path: item.path, blockedBy: item.blockedBy }));
  const { planSha256, planGzip } = serializePlan(plan);
  assertSerializedPlanCapacity({ planGzip });
  const id = operationId();
  const confirmationToken = randomBytes(32).toString("base64url");
  const audit = makeRestoreAuditRecord({ uid: operatorUid, email: operatorEmail, destination: destinationId, validated });
  if (validated.streaming === true) {
    audit.streaming = true;
    audit.archiveFormat = "V96STRM2";
    audit.sourceCaptureAtomic = false;
    audit.streamingInventory = validated.archive.manifest.streaming.inventory;
    audit.streamingFragments = validated.archive.manifest.streaming.diagnostic;
  }
  await db.collection(SELECTIVE_JOURNAL_COLLECTION).doc(id).create({
    ...audit, id, status: "prepared", selective: true, confirmationToken,
    ...(transferId ? { transferId, localTransferBound: false } : {}),
    planSha256, planGzip, groupCount: plan.atomicGroups.length,
    selectionRevision: 0, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    preconditionCount: plan.preconditions.length, counts,
    categories: selectivePlanCategoryCounts(plan, plan.forcedExclusions),
    forcedExclusionCount: plan.forcedExclusions.length, blocked,
    storageSource: validated.storageSource || "unknown", updatedAt: new Date()
  });
  return {
    operationId: id, confirmationToken, archiveSha256: validated.sha256, destinationId,
    planSha256, selectionRevision: 0, counts,
    categories: selectivePlanCategoryCounts(plan, plan.forcedExclusions),
    blocked, groupCount: plan.atomicGroups.length, preconditionCount: plan.preconditions.length,
    objectCount: validated.objectCount
  };
}

export async function acquireSelectiveLease(db, { operationId, planSha256, confirmationToken, resume = false }) {
  const leaseToken = randomBytes(24).toString("base64url");
  await db.runTransaction(async transaction => {
    const [lockSnapshot, journalSnapshot] = await Promise.all([
      transaction.get(lockRef(db)), transaction.get(journalRef(db, operationId))
    ]);
    const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
    if (!journal || journal.planSha256 !== planSha256 || !["prepared", "interrupted"].includes(journal.status)
      || journal.confirmationToken !== confirmationToken) {
      throw new Error("Opération sélective, empreinte ou confirmation invalide.");
    }
    const expired = Number(journal.expiresAt?.toMillis?.() ?? journal.expiresAt) <= Date.now();
    if (expired && !(journal.status === "interrupted" && Number(journal.nextGroup || 0) > 0)) {
      throw new Error("Préparation sélective expirée avant toute écriture.");
    }
    if (resume !== (journal.status === "interrupted")) {
      throw new Error("Reprise sélective incohérente avec l'état du journal.");
    }
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (lock && !(lock.operationId === operationId && lock.state === "interrupted"
      && lock.expiresAt === null && !leaseActive(lock) && lock.leaseToken == null)) {
      throw new Error("Le gel de maintenance appartient à une autre opération ou un bail est actif.");
    }
    transaction.set(lockRef(db), {
      kind: "backup-restore", operationId, leaseToken,
      acquiredAt: new Date(), expiresAt: null, leaseExpiresAt: new Date(Date.now() + LEASE_MS), state: "running"
    }, { merge: true });
    transaction.update(journalSnapshot.ref, {
      status: "running", leaseToken, confirmationToken: FieldValue.delete(), updatedAt: new Date()
    });
  });
  return leaseToken;
}

export async function runSelectiveGroups(db, { operationId, plan, records, leaseToken }) {
  const groups = plan.atomicGroups;
  const flattened = groups.flat();
  const creates = plan.operations.filter(item => item.action === "create").map(item => item.path);
  if (new Set(flattened).size !== flattened.length || flattened.length !== creates.length
    || creates.some(path => !flattened.includes(path))) {
    throw new Error("Groupes atomiques du plan sélectif incohérents.");
  }
  const rows = new Map(records.filter(row => validPath(`${row.collection}/${row.id}`)).map(row => [`${row.collection}/${row.id}`, row.data]));
  const operations = new Map(plan.operations.map(item => [item.path, item]));
  for (const path of creates) {
    const operation = operations.get(path);
    if (!operation || operation.action !== "create" || !validPath(path) || !rows.has(path)
      || digest(rows.get(path)) !== operation.dataSha256) {
      throw new Error(`Contenu du plan sélectif invalide : ${path}.`);
    }
  }
  const position = new Map(groups.flatMap((group, index) => group.map(path => [path, index])));
  for (const path of creates) for (const dep of operations.get(path).dependencies) {
    if (position.has(dep) && position.get(dep) > position.get(path)) throw new Error(`Dépendance hors ordre : ${path}.`);
  }
  const reference = path => {
    const [collection, id] = path.split("/");
    return db.collection(collection).doc(id);
  };
  let executed = 0;
  while (true) {
    const result = await db.runTransaction(async transaction => {
      const [lockSnapshot, journalSnapshot] = await Promise.all([
        transaction.get(lockRef(db)), transaction.get(journalRef(db, operationId))
      ]);
      const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
      const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
      if (!leaseActive(lock) || lock.operationId !== operationId || lock.leaseToken !== leaseToken
        || !journal || journal.planSha256 !== plan.planSha256 || journal.leaseToken !== leaseToken
        || journal.status !== "running") {
        throw new Error("Bail ou journal sélectif invalide pendant l'exécution.");
      }
      const next = journal.nextGroup ?? 0;
      if (next >= groups.length) return { done: true };
      // Sémantique historique : l'injection N interrompt au démarrage du
      // groupe N+1, les N groupes précédents étant confirmés (écritures
      // existantes, reprise possible).
      if (process.env.FUNCTIONS_EMULATOR === "true"
        && Number(process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP) > 0
        && next >= Number(process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP)) {
        throw new Error("Interruption sélective injectée après un groupe confirmé.");
      }
      const prior = new Set(groups.slice(0, next).flat());
      const expectedDigest = new Map(plan.preconditions.map(item => [item.path,
        prior.has(item.path) ? operations.get(item.path).dataSha256 : item.digest]));
      for (const { path } of plan.preconditions) {
        const snapshot = await transaction.get(reference(path));
        if (digest(snapshot.exists ? snapshot.data() : null) !== expectedDigest.get(path)) {
          throw new Error(`Précondition modifiée : ${path}.`);
        }
      }
      for (const path of groups[next]) transaction.create(reference(path), rows.get(path));
      const renew = { leaseExpiresAt: new Date(Date.now() + LEASE_MS) };
      transaction.update(lockSnapshot.ref, renew);
      transaction.update(journalSnapshot.ref, { nextGroup: next + 1, updatedAt: new Date(), ...renew });
      return { done: false, group: next };
    });
    if (result.done) return { executedGroups: executed, groups: groups.length };
    executed++;
  }
}

export async function verifySelectiveDestination(plan, readRows) {
  const digests = new Map(plan.preconditions.map(item => [item.path, item.digest]));
  let verified = 0;
  for (let offset = 0; offset < plan.operations.length; offset += 100) {
    const batch = plan.operations.slice(offset, offset + 100);
    const values = await readRows(batch.map(item => item.path));
    if (!Array.isArray(values) || values.length !== batch.length) throw new Error("Vérification sélective : lecture incomplète.");
    batch.forEach((operation, index) => {
      const current = values[index];
      const currentDigest = digest(current);
      if (operation.action === "create" || operation.action === "skip-identical") {
        if (!current || currentDigest !== operation.dataSha256) {
          throw new Error(`Vérification sélective divergente : ${operation.path}.`);
        }
      } else if (operation.action === "preserve-divergent") {
        if (!current || currentDigest !== digests.get(operation.path) || currentDigest === operation.dataSha256) {
          throw new Error(`Enregistrement divergent non préservé : ${operation.path}.`);
        }
      } else if (currentDigest !== digests.get(operation.path)) {
        throw new Error(`Enregistrement bloqué modifié : ${operation.path}.`);
      }
      verified++;
    });
  }
  return verified;
}

export async function verifySelectiveFragments(plan, manifest, readRows) {
  const divergent = new Set(plan.operations
    .filter(item => item.path.startsWith("documents/")
      && !["create", "skip-identical"].includes(item.action))
    .map(item => item.path.split("/")[1]));
  const assets = (manifest.assets || []).filter(asset => !divergent.has(asset.documentId));
  if (!assets.length) return 0;
  return verifyManifestFragments({ ...manifest, assets }, readRows);
}

export function selectiveChunkRecords(validated) {
  const entries = validated.archive?.entries;
  const records = [];
  for (const asset of validated.archive.manifest.assets || []) {
    if (!["legacy-file", "legacy-optimized"].includes(asset.rendition)) continue;
    const bytes = entries?.get(asset.resourceRef) ?? validated.assetInfo?.get(asset.resourceRef);
    const source = bytes ?? null;
    if (!source) throw new Error(`Ressource sélective absente : ${asset.resourceRef}.`);
    const resolved = source instanceof Uint8Array ? source : null;
    if (!resolved) throw new Error(`Ressource sélective non lisible en mémoire : ${asset.resourceRef}.`);
    const version = asset.resourceRef.startsWith("firestore-chunks:")
      ? asset.resourceRef.slice("firestore-chunks:".length).split(":").pop()
      : `restore-${asset.sha256.slice(0, 20)}`;
    const count = Math.ceil(asset.sizeBytes / FILE_CHUNK_BYTES);
    for (let index = 0; index < count; index++) {
      const start = index * FILE_CHUNK_BYTES;
      records.push({
        collection: "documentChunks",
        id: `${asset.documentId}_${version}_${String(index).padStart(4, "0")}`,
        data: { documentId: asset.documentId, version, index, data: Buffer.from(resolved.subarray(start, Math.min(resolved.length, start + FILE_CHUNK_BYTES))) }
      });
    }
  }
  return records;
}

export async function selectiveChunkRecordsAsync(validated) {
  const records = [];
  for (const asset of validated.archive.manifest.assets || []) {
    if (!["legacy-file", "legacy-optimized"].includes(asset.rendition)) continue;
    const bytes = validated.archive?.entries?.get(asset.resourceRef)
      ?? await readStoredAsset(validated.zipEntries, asset.archivePath);
    const version = asset.resourceRef.startsWith("firestore-chunks:")
      ? asset.resourceRef.slice("firestore-chunks:".length).split(":").pop()
      : `restore-${asset.sha256.slice(0, 20)}`;
    const count = Math.ceil(asset.sizeBytes / FILE_CHUNK_BYTES);
    for (let index = 0; index < count; index++) {
      const start = index * FILE_CHUNK_BYTES;
      records.push({
        collection: "documentChunks",
        id: `${asset.documentId}_${version}_${String(index).padStart(4, "0")}`,
        data: { documentId: asset.documentId, version, index, data: Buffer.from(bytes.subarray(start, Math.min(bytes.length, start + FILE_CHUNK_BYTES))) }
      });
    }
  }
  return records;
}

export async function finishSelectiveRun(db, { operationId, leaseToken }) {
  await db.runTransaction(async transaction => {
    const [lockSnapshot, journalSnapshot] = await Promise.all([
      transaction.get(lockRef(db)), transaction.get(journalRef(db, operationId))
    ]);
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
    if (!leaseActive(lock) || lock.operationId !== operationId || lock.leaseToken !== leaseToken
      || !journal || journal.leaseToken !== leaseToken || journal.status !== "running"
      || (journal.nextGroup ?? 0) < journal.groupCount) {
      throw new Error("La restauration sélective a perdu son bail avant la finalisation.");
    }
    transaction.update(journalSnapshot.ref, {
      status: "verified", leaseToken: FieldValue.delete(), leaseExpiresAt: null, verifiedAt: new Date(), updatedAt: new Date()
    });
    transaction.update(lockSnapshot.ref, { state: "verified", leaseToken: FieldValue.delete(), leaseExpiresAt: null });
  });
}

export async function interruptSelectiveRun(db, { operationId, leaseToken, error }) {
  return db.runTransaction(async transaction => {
    const [lockSnapshot, journalSnapshot] = await Promise.all([
      transaction.get(lockRef(db)), transaction.get(journalRef(db, operationId))
    ]);
    const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
    if (!journal || journal.leaseToken !== leaseToken || journal.status !== "running") return false;
    const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
    if (lock?.operationId === operationId && lock.leaseToken === leaseToken && lock.expiresAt === null) {
      transaction.update(lockSnapshot.ref, { state: "interrupted", leaseToken: FieldValue.delete(), leaseExpiresAt: null });
    }
    const confirmationToken = randomBytes(32).toString("base64url");
    transaction.update(journalSnapshot.ref, {
      status: "interrupted", confirmationToken, leaseToken: FieldValue.delete(), leaseExpiresAt: null,
      lastErrorCode: error?.code || "selective-interrupted", updatedAt: new Date()
    });
    return true;
  });
}

export async function abandonSelectiveRun(db, { operationId, operatorUid }) {
  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(journalRef(db, operationId));
    const journal = snapshot.exists ? snapshot.data() : null;
    if (!journal || journal.operatorUid !== operatorUid) throw new Error("Opération sélective inconnue.");
    if (!["prepared", "interrupted"].includes(journal.status)) {
      throw new Error("Cette opération ne peut plus être abandonnée sans perdre des données restaurées.");
    }
    transaction.update(snapshot.ref, { status: "abandoned", abandonedAt: new Date(), confirmationToken: FieldValue.delete(), updatedAt: new Date() });
    return { status: "abandoned" };
  });
}
