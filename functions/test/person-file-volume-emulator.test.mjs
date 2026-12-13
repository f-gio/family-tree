import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executeBusinessCommand } from "../src/business-commands.js";

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
assert.equal(projectId, "demo-b3b-local", "ce scénario n’accepte que le projet Firebase local");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore doit être relié à l’émulateur local");

const CHUNK_BYTES = 700 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const app = getApps()[0] || initializeApp({ projectId });
const db = getFirestore(app);
const suffix = randomUUID().replaceAll("-", "");
const adminUid = `v95volumeadmin${suffix}`;
const personId = `v95volumeperson${suffix}`;
let currentPersonName = "Volume";
const samples = [];
let sampleTimer;

function deterministicBytes(size) {
  const bytes = Buffer.allocUnsafe(size);
  for (let index = 0; index < size; index++) bytes[index] = (index * 31 + 17) % 256;
  return bytes;
}

function startMemorySampling() {
  samples.length = 0;
  const sample = () => {
    const usage = process.memoryUsage();
    samples.push({ rss: usage.rss, heapUsed: usage.heapUsed, external: usage.external });
  };
  sample();
  sampleTimer = setInterval(sample, 20);
}

function stopMemorySampling() {
  clearInterval(sampleTimer);
  sampleTimer = null;
  const usage = process.memoryUsage();
  samples.push({ rss: usage.rss, heapUsed: usage.heapUsed, external: usage.external });
  return {
    samples: samples.length,
    peakRssBytes: Math.max(...samples.map(item => item.rss)),
    peakHeapUsedBytes: Math.max(...samples.map(item => item.heapUsed)),
    peakExternalBytes: Math.max(...samples.map(item => item.external)),
    samplingIntervalMs: 20,
    note: "Pic échantillonné dans le processus Node du test; les pics plus courts que 20 ms peuvent échapper à l’échantillonnage."
  };
}

function makeRequest(name, requestId, payload) {
  return { name, requestId, payload };
}

async function qualifyFile({ size, label }) {
  const documentId = `v95vol${label}${suffix}`;
  const version = `v95ver${label}${suffix}`;
  const sessionEventId = `v95sess${label}${suffix}`;
  const bytes = deterministicBytes(size);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const startedAt = performance.now();
  const send = async (name, payload, requestId = `v95${label}${calls.length}${suffix}`) => {
    const request = makeRequest(name, requestId, payload);
    const payloadBytesUtf8 = Buffer.byteLength(JSON.stringify({ data: request }), "utf8");
    const callStarted = performance.now();
    const result = await executeBusinessCommand({ db, uid: adminUid, request });
    calls.push({
      name, payloadBytesUtf8, elapsedMs: Math.round(performance.now() - callStarted),
      idempotent: result?.idempotent === true
    });
    return result;
  };

  startMemorySampling();
  try {
    const begin = await send("person.file-begin", {
      documentId, personId, version, size, sha256,
      fileName: `${label}.pdf`, mimeType: "application/pdf"
    });
    assert.equal(begin.state, "preparing");

    const chunkCount = Math.ceil(size / CHUNK_BYTES);
    for (let index = 0; index < chunkCount; index++) {
      const start = index * CHUNK_BYTES;
      const chunk = bytes.subarray(start, Math.min(start + CHUNK_BYTES, size));
      const payload = { documentId, version, index, base64: chunk.toString("base64") };
      const result = await send("person.file-chunk", payload);
      assert.equal(result.idempotent, undefined);
      if (index === Math.floor(chunkCount / 2)) {
        const replay = await send("person.file-chunk", payload, `v95${label}retry${suffix}`);
        assert.equal(replay.idempotent, true, "un renvoi identique confirme le fragment sans écriture additionnelle");
      }
    }

    const seal = await send("person.file-seal", { documentId, version });
    assert.equal(seal.state, "sealed");
    assert.equal((await db.doc(`documents/${documentId}`).get()).exists, false,
      "le scellement ne publie pas la tête documentaire");

    const sessionRequest = makeRequest("person.edit-session", `v95${label}session${suffix}`, {
      personId, expected: {}, changes: {}, familyChanges: [], eventId: sessionEventId,
      reason: `Qualification volumétrique synthétique ${label}`,
      identity: {
        expected: { firstName: { exists: true, value: currentPersonName } },
        changes: { firstName: `Volume ${label}` },
        deleteFields: []
      },
      documentOperations: [{
        action: "create", id: documentId, filePreparationVersion: version,
        data: { title: `Fichier volumétrique ${label}`, type: "Document", date: "", notes: "",
          externalUrl: "", personIds: [personId], place: "" }
      }]
    });
    const sessionPayloadBytesUtf8 = Buffer.byteLength(JSON.stringify({ data: sessionRequest }), "utf8");
    const publishStarted = performance.now();
    const published = await executeBusinessCommand({ db, uid: adminUid, request: sessionRequest });
    calls.push({
      name: "person.edit-session", payloadBytesUtf8: sessionPayloadBytesUtf8,
      elapsedMs: Math.round(performance.now() - publishStarted),
      idempotent: published?.idempotent === true
    });
    assert.equal((await db.doc(`documents/${documentId}`).get()).data().chunkCount, chunkCount);
    assert.equal((await db.doc(`personFilePreparations/${documentId}`).get()).data().state, "consumed");
    currentPersonName = `Volume ${label}`;

    const storedHash = createHash("sha256");
    let bytesRead = 0;
    for (let index = 0; index < chunkCount; index++) {
      const chunkId = `${documentId}_${version}_${String(index).padStart(4, "0")}`;
      const snapshot = await db.doc(`documentChunks/${chunkId}`).get();
      assert.equal(snapshot.exists, true);
      const data = snapshot.data();
      assert.equal(data.documentId, documentId);
      assert.equal(data.version, version);
      assert.equal(data.index, index);
      const value = Buffer.from(data.data?.toUint8Array?.() || data.data);
      storedHash.update(value);
      bytesRead += value.length;
    }
    assert.equal(bytesRead, size);
    assert.equal(storedHash.digest("hex"), sha256, "le contenu relu après publication conserve son SHA-256");

    const publicationRetryStarted = performance.now();
    const publicationRetry = await executeBusinessCommand({ db, uid: adminUid, request: sessionRequest });
    calls.push({
      name: "person.edit-session-retry",
      payloadBytesUtf8: sessionPayloadBytesUtf8,
      elapsedMs: Math.round(performance.now() - publicationRetryStarted),
      idempotent: publicationRetry?.idempotent === true
    });
    assert.equal(publicationRetry.idempotent, true, "le rejeu du commit est idempotent");

    const endToEndMs = Math.round(performance.now() - startedAt);
    const memory = stopMemorySampling();
    const chunkWrites = chunkCount;
    const preparationWrites = 1 + chunkWrites + 1;
    const publicationWrites = 4;
    const preparationTransactionGets = 6 + (5 * chunkCount) + (chunkCount + 4)
      + (calls.some(call => call.name === "person.file-chunk" && call.idempotent) ? 5 : 0);
    const publicationTransactionGets = 8 + 6;
    console.log("V95_FILE_VOLUME", JSON.stringify({
      label, fileBytes: size, chunkBytes: CHUNK_BYTES, chunkCount, sha256,
      calls, callableAttempts: calls.length,
      requestBodyBytesTotal: calls.reduce((sum, call) => sum + call.payloadBytesUtf8, 0),
      preparation: {
        writes: preparationWrites, manifestCreates: 1, chunkCreates: chunkWrites, manifestSealUpdates: 1,
        estimatedTransactionGets: preparationTransactionGets,
        note: "Nombre source-calculé sans retries internes SDK; chaque chunk est une transaction séparée."
      },
      publication: {
        writes: publicationWrites, estimatedTransactionGets: publicationTransactionGets,
        note: "8 tx.get au commit et 6 au rejeu idempotent pour cette session document+identité; 4 écritures (personne, document, manifeste consommé, événement)."
      },
      verification: { bytesReadBack: bytesRead, sha256Matches: true, retryNoDuplicate: true },
      endToEndMs, memory
    }));
    return { documentId, version, chunkCount, bytes, sha256 };
  } finally {
    if (sampleTimer) stopMemorySampling();
  }
}

test("V95 A12 : charge multichunk, plafond 20 Mio, reprise, intégrité et refus du dépassement", async t => {
  await db.doc(`users/${adminUid}`).set({ status: "approved", role: "admin" });
  await db.doc(`people/${personId}`).set({
    firstName: "Volume", lastName: "Synthétique", partnerIds: [], childIds: []
  });

  await t.test("une réservation V95 refuse un document historique déjà présent", async () => {
    const documentId = `v95legacydocument${suffix}`;
    const version = `v95legacyversion${suffix}`;
    await db.doc(`documents/${documentId}`).set({
      title: "Document synthétique créé par le chemin historique",
      personIds: [personId]
    });
    await assert.rejects(executeBusinessCommand({
      db, uid: adminUid,
      request: makeRequest("person.file-begin", `v95legacybegin${suffix}`, {
        documentId, personId, version, size: 1,
        sha256: createHash("sha256").update(Buffer.from([1])).digest("hex"),
        fileName: "historique.pdf", mimeType: "application/pdf"
      })
    }), /Un document existe déjà/);
    assert.equal((await db.doc(`personFilePreparations/${documentId}`).get()).exists, false);
    assert.equal((await db.doc(`documents/${documentId}`).get()).data().title,
      "Document synthétique créé par le chemin historique");
  });

  await t.test("fichier synthétique représentatif de plusieurs Mio", async () => {
    const result = await qualifyFile({ size: 3 * 1024 * 1024 + 19, label: "3mio" });
    assert.equal(result.chunkCount, 5);
  });

  await t.test("fichier synthétique exactement au plafond de 20 Mio", async () => {
    const result = await qualifyFile({ size: MAX_FILE_BYTES, label: "20mio" });
    assert.equal(result.chunkCount, 30);
  });

  await t.test("dépassement du plafond explicitement refusé avant toute écriture", async () => {
    const documentId = `v95overflow${suffix}`;
    const version = `v95overflowver${suffix}`;
    const started = performance.now();
    await assert.rejects(executeBusinessCommand({
      db, uid: adminUid,
      request: makeRequest("person.file-begin", `v95overflowreq${suffix}`, {
        documentId, personId, version, size: MAX_FILE_BYTES + 1, sha256: "a".repeat(64),
        fileName: "trop-grand.pdf", mimeType: "application/pdf"
      })
    }), error => error.code === "invalid-argument" && /Fichier préparé invalide/.test(error.message));
    assert.equal((await db.doc(`personFilePreparations/${documentId}`).get()).exists, false);
    assert.equal((await db.doc(`documentChunks/${documentId}_${version}_0000`).get()).exists, false);
    console.log("V95_FILE_LIMIT_REJECTION", JSON.stringify({
      requestedBytes: MAX_FILE_BYTES + 1, limitBytes: MAX_FILE_BYTES,
      response: "invalid-argument", writes: 0, elapsedMs: Math.round(performance.now() - started)
    }));
  });
});
