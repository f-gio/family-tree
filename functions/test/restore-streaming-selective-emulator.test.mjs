/* R76-C2b : archive V96STRM2 synthétique raccordée au journal sélectif C1.
   Émulateurs fictifs uniquement; aucun accès externe ni secret journalisé. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { Timestamp } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getFirestore, setDoc } from "firebase/firestore";
import { createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES } from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, ORIGINAL_BYTES, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, documentChunkId, sameFirestoreValue, validateArchiveBytes } from "../src/restore-core.js";
import { selectiveChunkRecordsAsync } from "../src/restore-selective-run.js";

const require = createRequire(import.meta.url);
const { MAGIC, writeCapture, publishEncryptedTemp } = require("../src/streaming-archive.cjs");
const PROJECT = "demo-b3b-local";
const root = `projects/${PROJECT}/databases/(default)/documents`;
const passphrase = "secret-de-test-c2b-uniquement";
const suffix = randomUUID();
const uid = `r76-stream-${suffix}`;
const email = "r76-stream@example.test";
const deniedUid = `r76-stream-denied-${suffix}`;
const deniedEmail = "r76-stream-not-allowlisted@example.test";
process.env.RESTORE_OPERATOR_EMAILS = email;
const adminApp = initializeAdmin({ projectId: PROJECT }, `r76-stream-admin-${suffix}`);
const clientApp = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-stream-client-${suffix}`);
const db = getAdminFirestore(adminApp);
const clientDb = getFirestore(clientApp);
connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, {
  mockUserToken: { sub: uid, user_id: uid, email }
});
const operator = { uid, token: { email, email_verified: true } };
const deniedOperator = { uid: deniedUid, token: { email: deniedEmail, email_verified: true } };
const directory = mkdtempSync(join("C:/Users/François/AppData/Local/Temp/opencode", "r76-stream-selective-"));
const archiveFilePath = join(directory, "corpus-a.v96s");

function restValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return Number.isSafeInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: Number.isFinite(value) ? value : String(value) };
  if (typeof value === "bigint") return { integerValue: String(value) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { bytesValue: Buffer.from(value).toString("base64") };
  }
  if (value && typeof value.toDate === "function" && Number.isFinite(value.seconds)) {
    const date = new Date(value.seconds * 1000).toISOString().slice(0, 19);
    return { timestampValue: `${date}.${String(value.nanoseconds).padStart(9, "0")}Z` };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(restValue) } };
  if (value && typeof value.latitude === "number" && value.constructor?.name === "GeoPoint") {
    return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } };
  }
  if (value && typeof value.path === "string" && value.firestore?.projectId) {
    return { referenceValue: `${root}/${value.path}` };
  }
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restValue(item)])) } };
  }
  throw new Error("Valeur de corpus synthétique non encodable.");
}

function expectedFirestoreValue(value) {
  if (Array.isArray(value)) return value.map(expectedFirestoreValue);
  if (!value || typeof value !== "object") return value;
  if (Number.isInteger(value.seconds) && Number.isInteger(value.nanoseconds)
    && Object.keys(value).every(key => ["seconds", "nanoseconds", "type"].includes(key))) {
    return new Timestamp(value.seconds, value.nanoseconds);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expectedFirestoreValue(item)]));
}

async function zipFor(state, originalBytes = ORIGINAL_BYTES) {
  const input = archiveInput(state);
  input.assetBytes.set("embedded:doc", originalBytes);
  const manifest = await createBackupArchiveManifest(input);
  const zip = new (await import("jszip")).default();
  addBackupEntriesToZip(zip, manifest);
  return Buffer.from(await zip.generateAsync({ type: "uint8array" }));
}

async function makeStreamingArchive(state) {
  const validated = await validateArchiveBytes(await zipFor(state));
  const phases = buildRestorePhases(validated);
  const records = [
    ...phases.flatMap(phase => phase.records),
    ...await selectiveChunkRecordsAsync(validated)
  ];
  const collections = [...new Set([...BACKUP_COLLECTION_NAMES, "documentChunks"])];
  const grouped = new Map(collections.map(name => [name, []]));
  for (const row of records) grouped.get(row.collection)?.push(row);
  for (const rows of grouped.values()) rows.sort((a, b) => a.id.localeCompare(b.id));
  const api = {
    collectionIds: async parent => parent === root ? { collectionIds: collections } : { collectionIds: [] },
    documents: async (parent, collection, token, pageSize) => {
      if (parent !== root) return { documents: [] };
      const rows = grouped.get(collection) || [];
      const offset = token ? Number(token) : 0;
      const documents = rows.slice(offset, offset + pageSize).map(row => ({
        name: `${root}/${collection}/${row.id}`,
        createTime: "2026-01-01T00:00:00.123456Z",
        updateTime: "2026-01-02T00:00:00.123456Z",
        fields: Object.fromEntries(Object.entries(row.data).map(([key, value]) => [key, restValue(value)]))
      }));
      return {
        documents,
        ...(offset + pageSize < rows.length ? { nextPageToken: String(offset + pageSize) } : {})
      };
    }
  };
  // Le banc contient uniquement des octets fictifs minuscules; les seuils
  // de capacité système sont qualifiés séparément dans restore-streaming-250m.
  const capture = await writeCapture(api, root, archiveFilePath, passphrase, {
    pageSize: 25, minSystemFreeBytes: 1
  });
  publishEncryptedTemp(capture.temp, archiveFilePath);
}

async function clearDatabase() {
  await db.doc("settings/maintenance").delete().catch(() => {});
  await db.doc("settings/access").delete().catch(() => {});
  await db.doc(`users/${uid}`).delete().catch(() => {});
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks", "selectiveRestoreJournals", "backupRestoreOperations"]) {
    await db.recursiveDelete(db.collection(name));
  }
}

after(async () => {
  await clearDatabase();
  rmSync(directory, { recursive: true, force: true });
  await Promise.allSettled([deleteClient(clientApp), deleteAdmin(adminApp)]);
});

test("Streaming v2 utilise le plan C1 : A→B, confirmation, collisions préservées, gel et vérification", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  assert.equal(process.env.STORAGE_EMULATOR_HOST, "127.0.0.1:9199");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  await clearDatabase();
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc("settings/access").create({ primaryAdminUid: uid });
  const conflictingBytes = Uint8Array.from(ORIGINAL_BYTES, value => value ^ 1);
  const bArchive = await validateArchiveBytes(await zipFor(ETAT_B, conflictingBytes));
  const bRows = [
    ...buildRestorePhases(bArchive).flatMap(phase => phase.records),
    ...await selectiveChunkRecordsAsync(bArchive)
  ];
  let batch = db.batch();
  for (let index = 0; index < bRows.length; index++) {
    if (index && index % 400 === 0) {
      await batch.commit();
      batch = db.batch();
    }
    const row = bRows[index];
    batch.create(db.doc(`${row.collection}/${row.id}`), row.data);
  }
  await batch.commit();
  await makeStreamingArchive(ETAT_A);

  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth: operator });
  const plan = await invoke({
    action: "preflight-streaming-selective",
    archiveFilePath,
    passphrase
  });
  assert.equal(plan.format, "V96STRM2");
  assert.equal(plan.sourceCaptureAtomic, false);
  assert.equal(plan.counts.create, 1);
  assert.equal(plan.counts["preserve-divergent"], 2);
  assert.equal(plan.counts.blocked, 2);
  assert.ok(plan.counts["skip-identical"] >= 15);

  await assert.rejects(invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: false,
    confirmationToken: plan.confirmationToken
  }), /Confirmation explicite requise|Confirmation ou journal/);

  const result = await invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: true,
    confirmationToken: plan.confirmationToken
  });
  assert.equal(result.status, "verified");
  assert.equal(result.format, "V96STRM2");
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada modifiée");
  assert.equal((await db.doc("documents/doc").get()).data().title, "Document divergent");
  assert.equal((await db.doc("people/p4").get()).exists, true);
  const journal = (await db.doc(`selectiveRestoreJournals/${plan.operationId}`).get()).data();
  assert.equal(journal.status, "verified");
  assert.equal(journal.streaming, true);
  assert.equal(journal.sourceCaptureAtomic, false);
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified");
  await assert.rejects(setDoc(doc(clientDb, "tasks", `stream-gel-${suffix}`), { label: "Interdit sous gel" }),
    error => error.code === "permission-denied");
  await assert.rejects(invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: true,
    confirmationToken: plan.confirmationToken
  }), /impossible|confirmation/i);
});

test("Streaming v2 : droits, mauvais secret, arrêt après écriture, reprise vérifiée et réouverture C1", async () => {
  await clearDatabase();
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc("settings/access").create({ primaryAdminUid: uid });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = (data, auth = operator) => restoreHistoricalArchive.run({ data, auth });
  rmSync(archiveFilePath, { force: true });
  await makeStreamingArchive(ETAT_A);

  await assert.rejects(invoke({
    action: "preflight-streaming-selective", archiveFilePath, passphrase
  }, deniedOperator), /autorisation spécifique/i);
  await assert.rejects(invoke({
    action: "preflight-streaming-selective",
    archiveFilePath: join(directory, "..", "..", "outside.v96s"),
    passphrase
  }), /répertoire local approuvé/i);
  await assert.rejects(invoke({
    action: "preflight-streaming-selective",
    archiveFilePath,
    passphrase: "mauvaise-phrase-secrete"
  }));
  assert.equal((await db.collection("selectiveRestoreJournals").get()).size, 0);

  const plan = await invoke({
    action: "preflight-streaming-selective", archiveFilePath, passphrase
  });
  process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP = "1";
  await assert.rejects(invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: true,
    confirmationToken: plan.confirmationToken
  }), /interrompue|Interruption/i);
  delete process.env.RESTORE_SELECTIVE_INTERRUPT_AFTER_GROUP;

  const interrupted = (await db.doc(`selectiveRestoreJournals/${plan.operationId}`).get()).data();
  assert.equal(interrupted.status, "interrupted");
  assert.ok(interrupted.nextGroup > 0);
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "interrupted");
  await assert.rejects(setDoc(doc(clientDb, "tasks", `stream-interrompu-${suffix}`), { label: "Interdit" }),
    error => error.code === "permission-denied");

  const resume = await invoke({
    action: "resume-streaming-selective", operationId: plan.operationId
  });
  const resumed = await invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: true,
    confirmationToken: resume.confirmationToken
  });
  assert.equal(resumed.status, "verified");
  assert.equal((await db.doc(`selectiveRestoreJournals/${plan.operationId}`).get()).data().status, "verified");
  await assert.rejects(invoke({
    action: "execute-streaming-selective",
    operationId: plan.operationId,
    archiveFilePath,
    passphrase,
    confirmed: true,
    confirmationToken: resume.confirmationToken
  }), /impossible|confirmation/i);

  const release = await invoke({
    action: "release-freeze", operationId: plan.operationId, confirmed: true,
    reason: "Qualification synthétique C2"
  });
  assert.equal(release.status, "released");
  assert.equal((await db.doc("settings/maintenance").get()).exists, false);
  await setDoc(doc(clientDb, "tasks", `stream-reouvert-${suffix}`), { label: "Après réouverture vérifiée" });
});

test("Streaming v2 incompatible : les deux préflights refusent avant toute écriture", async () => {
  await clearDatabase();
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc("settings/access").create({ primaryAdminUid: uid });
  rmSync(archiveFilePath, { force: true });
  await makeStreamingArchive(ETAT_A);

  const incompatibleArchivePath = join(directory, "incompatible-format.v96s");
  const incompatibleBytes = readFileSync(archiveFilePath);
  incompatibleBytes.write("BADSTRM2", 0, MAGIC.length, "ascii");
  writeFileSync(incompatibleArchivePath, incompatibleBytes);
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth: operator });

  for (const action of ["preflight-streaming-selective", "preflight-streaming-full"]) {
    await assert.rejects(invoke({
      action, archiveFilePath: incompatibleArchivePath, passphrase
    }), /Format streaming inconnu/i);
  }
  assert.equal((await db.collection("selectiveRestoreJournals").get()).size, 0);
  assert.equal((await db.collection("backupRestoreOperations").get()).size, 0);
  assert.equal((await db.collection("people").get()).size, 0, "format incompatible refusé avant toute écriture métier");
  assert.equal((await db.collection("documentChunks").get()).size, 0);
  assert.equal((await db.doc("settings/maintenance").get()).exists, false);
});

test("Streaming v2 complet réutilise le moteur create-only C1, vérifie les fragments et ne remplace rien", async () => {
  await clearDatabase();
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc("settings/access").create({ primaryAdminUid: uid });
  rmSync(archiveFilePath, { force: true });
  await makeStreamingArchive(ETAT_B);
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth: operator });

  const plan = await invoke({
    action: "preflight-streaming-full", archiveFilePath, passphrase
  });
  assert.equal(plan.archiveFormat, "V96STRM2");
  assert.equal(plan.sourceCaptureAtomic, false);
  assert.ok(plan.phases.some(phase => phase.name === "fragments-streaming" && phase.count > 0));
  process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH = "1";
  await assert.rejects(invoke({
    action: "execute-streaming-full", operationId: plan.operationId,
    archiveFilePath, passphrase, confirmed: true, confirmationToken: plan.confirmationToken
  }), /interrompue|Interruption/i);
  delete process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH;
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "interrupted");
  const resume = await invoke({ action: "resume-streaming-full", operationId: plan.operationId });
  assert.equal(resume.status, "interrupted");
  const execute = () => invoke({
    action: "execute-streaming-full", operationId: plan.operationId,
    archiveFilePath, passphrase, confirmed: true, confirmationToken: resume.confirmationToken
  });
  const concurrent = await Promise.allSettled([execute(), execute()]);
  assert.equal(concurrent.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(concurrent.filter(item => item.status === "rejected").length, 1);
  const restored = concurrent.find(item => item.status === "fulfilled").value;
  assert.equal(restored.status, "succeeded");
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada modifiée");
  assert.equal((await db.doc("people/p4").get()).exists, false);
  assert.equal((await db.doc("people/ajout-b").get()).exists, true);
  assert.equal((await db.doc("tasks/ajout-tache-b").get()).exists, true);
  const document = (await db.doc("documents/doc").get()).data();
  assert.equal(document.title, "Document divergent");
  assert.equal(document.storageMode, "firestore-chunks");
  const chunkId = documentChunkId("doc", document.chunkVersion, 0);
  const chunk = (await db.doc(`documentChunks/${chunkId}`).get()).data();
  assert.equal(createHash("sha256").update(chunk.data).digest("hex"),
    createHash("sha256").update(ORIGINAL_BYTES).digest("hex"));
  const operation = (await db.doc(`backupRestoreOperations/${plan.operationId}`).get()).data();
  assert.equal(operation.status, "succeeded");
  assert.equal(operation.streaming, true);
  assert.equal(operation.sourceCaptureAtomic, false);
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified");

  for (const collection of BACKUP_COLLECTION_NAMES) {
    const expectedRows = ETAT_B[collection];
    const snapshot = await db.collection(collection).get();
    assert.deepEqual(snapshot.docs.map(row => row.id).sort(), expectedRows.map(row => row.id).sort(),
      `inventaire complet de ${collection}`);
    for (const expected of expectedRows) {
      const { id: _id, ...expectedData } = expected;
      const actual = snapshot.docs.find(row => row.id === expected.id).data();
      if (collection === "documents") {
        for (const field of ["storageMode", "chunkVersion", "chunkCount", "storedSize", "fileSize", "fileName", "mimeType", "compressed"]) {
          delete actual[field];
          delete expectedData[field];
        }
      }
      assert.equal(sameFirestoreValue(actual, expectedFirestoreValue(expectedData)), true,
        `valeur indépendante ${collection}/${expected.id}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expectedData)}`);
    }
  }

  await db.doc("people/p1").update({ firstName: "Divergence synthétique" });
  await assert.rejects(invoke({
    action: "preflight-streaming-full", archiveFilePath, passphrase
  }), /Collision divergente/);
  assert.equal((await db.doc("people/p1").get()).data().firstName, "Divergence synthétique",
    "préflight full refuse le remplacement et ne corrige pas la collision");
});
