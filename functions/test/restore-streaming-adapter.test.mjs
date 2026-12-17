import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { decodeStreamingFirestoreValue, inspectStreamingArchive } from "../src/streaming-restore-adapter.js";
import { ETAT_A, ETAT_B } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { BACKUP_COLLECTION_NAMES } from "../shared/js/backup-archive.js";

const require = createRequire(import.meta.url);
const { writeCapture, publishEncryptedTemp, verifyFile, recoverRecords } = require("../src/streaming-archive.cjs");
const root = "projects/demo-b3b-local/databases/(default)/documents";
const password = "secret-de-test-synthetique-non-reutilisable";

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
  if (value instanceof Date || (value && typeof value.toDate === "function")) {
    const seconds = value instanceof Date ? Math.floor(value.getTime() / 1000) : value.seconds;
    const nanos = value instanceof Date ? (value.getTime() - seconds * 1000) * 1_000_000 : value.nanoseconds;
    return { timestampValue: `${new Date(seconds * 1000).toISOString().slice(0, 19)}.${String(nanos).padStart(9, "0")}Z` };
  }
  if (value && typeof value === "object" && Number.isInteger(value.seconds)
    && Number.isInteger(value.nanoseconds)
    && Object.keys(value).every(key => ["seconds", "nanoseconds", "type"].includes(key))) {
    return restValue({ toDate: () => new Date(value.seconds * 1000), seconds: value.seconds, nanoseconds: value.nanoseconds });
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(restValue) } };
  if (value && typeof value === "object" && value.constructor?.name === "GeoPoint") {
    return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } };
  }
  if (value && typeof value === "object" && value.firestore?.projectId && typeof value.path === "string") {
    return { referenceValue: `${root}/${value.path}` };
  }
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, restValue(nested)])) } };
  }
  throw new Error("Type synthétique non pris en charge par le fixture.");
}

test("décode explicitement les types REST sans coercition implicite", () => {
  const db = { doc: path => ({ path }) };
  const decode = value => decodeStreamingFirestoreValue(value, { root, db });
  assert.equal(decode({ integerValue: "9007199254740993" }), 9007199254740993n);
  assert.ok(Number.isNaN(decode({ doubleValue: "NaN" })));
  assert.equal(decode({ timestampValue: "2026-01-02T03:04:05.123456789Z" }).nanoseconds, 123456789);
  assert.equal(decode({ timestampValue: "2026-01-02T04:04:05.123456789+01:00" }).nanoseconds, 123456789);
  assert.throws(() => decode({ timestampValue: "2026-02-30T00:00:00Z" }), /Horodatage/);
  assert.deepEqual(decode({ bytesValue: "AQID" }), Buffer.from([1, 2, 3]));
  const point = decode({ geoPointValue: { latitude: 12.5, longitude: -4 } });
  assert.equal(point.latitude, 12.5);
  assert.equal(point.longitude, -4);
  assert.throws(() => decode({ futureType: true }), /inconnu|ambigu/);
  assert.throws(() => decode({
    referenceValue: "projects/other/databases/(default)/documents/people/p1"
  }), /remappage implicite interdit/);
});

test("adapte les corpus A/B historiques, modernes et mixtes sans perte ni écriture", async () => {
  const directory = mkdtempSync(join("C:/Users/François/AppData/Local/Temp/opencode", "r76-stream-corpus-"));
  try {
    for (const [label, corpus] of [["a", ETAT_A], ["b", ETAT_B]]) {
      const file = join(directory, `corpus-${label}.v96s`);
      const rowsByCollection = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [
        name, corpus[name].map(row => {
          const { id, ...data } = row;
          return {
            name: `${root}/${name}/${id}`,
            createTime: "2026-01-01T00:00:00Z",
            updateTime: "2026-01-01T00:00:00Z",
            fields: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, restValue(value)]))
          };
        }).sort((left, right) => left.name.localeCompare(right.name))
      ]));
      const api = {
        collectionIds: async parent => parent === root ? { collectionIds: [...BACKUP_COLLECTION_NAMES] } : { collectionIds: [] },
        documents: async (parent, collection, token, pageSize) => {
          if (parent !== root) return { documents: [] };
          const rows = rowsByCollection[collection] || [];
          const offset = token ? Number(token) : 0;
          const documents = rows.slice(offset, offset + pageSize);
          return {
            documents,
            ...(offset + pageSize < rows.length ? { nextPageToken: String(offset + pageSize) } : {})
          };
        }
      };
      const total = Object.values(corpus).reduce((sum, rows) => sum + rows.length, 0);
      const capture = await writeCapture(api, root, file, password, { pageSize: 25 });
      publishEncryptedTemp(capture.temp, file);
      const result = await inspectStreamingArchive(file, password, {
        expectedProject: "demo-b3b-local",
        expectedRoot: root,
        db: { doc: path => ({ path }) }
      });
      assert.equal(result.inventory.collectionCount, BACKUP_COLLECTION_NAMES.length);
      assert.equal(result.inventory.documentCount, total);
      assert.equal(result.records.length, total);
      assert.equal(result.exclusions.length, 0);
      assert.equal(result.simulation.writes, 0);
      assert.equal(result.guarantees.absentRequiredCollections.length, 0);
      assert.ok(result.unresolvedReferences.length === 0, `corpus ${label.toUpperCase()} sans dépendance inconnue`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("inspecte un V96STRM2 synthétique, expose inventaire/exclusions et simule zéro écriture", async () => {
  const directory = mkdtempSync(join("C:/Users/François/AppData/Local/Temp/opencode", "r76-stream-c2-"));
  const file = join(directory, "synthetic.v96s");
  try {
    const api = {
      collectionIds: async parent => parent === root ? { collectionIds: ["people", "users"] } : { collectionIds: [] },
      documents: async (parent, id) => parent === root && id === "people"
        ? { documents: [{
          name: `${root}/people/p1`,
          createTime: "2026-01-01T00:00:00.123456Z",
          updateTime: "2026-01-02T00:00:00.123456Z",
          fields: {
            firstName: { stringValue: "Synthétique" },
            age: { integerValue: "42" },
            photo: { bytesValue: "AQID" }
          }
        }, {
          name: `${root}/people/p2`,
          createTime: "2026-01-01T00:00:00Z",
          updateTime: "2026-01-01T00:00:00Z",
          fields: {
            externalLink: {
              referenceValue: "projects/other-project/databases/(default)/documents/people/p9"
            }
          }
        }] }
        : parent === root && id === "users"
          ? { documents: [{
            name: `${root}/users/private-user`,
            createTime: "2026-01-01T00:00:00Z",
            updateTime: "2026-01-01T00:00:00Z",
            fields: { email: { stringValue: "synthetic@example.invalid" } }
          }] }
          : { documents: [] }
    };
    const capture = await writeCapture(api, root, file, password, { pageSize: 5 });
    publishEncryptedTemp(capture.temp, file);
    const result = await inspectStreamingArchive(file, password, {
      expectedProject: "demo-b3b-local",
      expectedRoot: root,
      db: { doc: path => ({ path }) }
    });
    assert.equal(result.format, "V96STRM2");
    assert.equal(result.inventory.documentCount, 3, "l’inventaire conserve aussi les éléments exclus ou non restaurables");
    assert.equal(result.exclusions.length, 1);
    assert.match(result.exclusions[0].reason, /privée exclue/);
    assert.deepEqual(result.records[0].record, {
      collection: "people",
      id: "p1",
      data: { age: 42, firstName: "Synthétique", photo: Buffer.from([1, 2, 3]) }
    });
    assert.equal(result.unresolvedReferences.length, 1);
    assert.equal(result.nativeMetadata.length, 1);
    assert.equal(result.guarantees.sourceCaptureAtomic, false);
    assert.equal(result.guarantees.businessReferenceCompleteness, false);
    assert.ok(result.guarantees.absentRequiredCollections.includes("families"));
    assert.equal(result.simulation.writes, 0);
    assert.equal(result.simulation.counts.create, 1);
    assert.ok(Array.isArray(result.dependencyCoverageUnknown));
    const bounded = await inspectStreamingArchive(file, password, {
      expectedProject: "demo-b3b-local",
      expectedRoot: root,
      simulationLimitBytes: 1
    });
    assert.equal(bounded.simulation.ready, false);
    assert.equal(bounded.simulation.writes, 0);
    assert.deepEqual(bounded.records, [], "le mode borné ne matérialise aucun jeu d’enregistrements");
    assert.equal(bounded.streamSummary.documents, 3);
    assert.equal(bounded.streamSummary.excludedDocuments, 1);
    assert.equal(bounded.dependencyCoverageUnknown.length, 1);
    assert.throws(() => verifyFile(file, "mauvais-secret-synthetique", {
      expectedProject: "demo-b3b-local", expectedRoot: root
    }));
    const bytes = readFileSync(file);
    const corrupted = Buffer.from(bytes);
    corrupted[corrupted.length - 1] ^= 0x01;
    const corruptFile = join(directory, "corrupt.v96s");
    const truncatedFile = join(directory, "truncated.v96s");
    writeFileSync(corruptFile, corrupted);
    writeFileSync(truncatedFile, bytes.subarray(0, -7));
    assert.throws(() => verifyFile(corruptFile, password, {
      expectedProject: "demo-b3b-local", expectedRoot: root
    }));
    assert.throws(() => verifyFile(truncatedFile, password, {
      expectedProject: "demo-b3b-local", expectedRoot: root
    }));
    for (const damagedFile of [corruptFile, truncatedFile]) {
      await assert.rejects(async () => {
        for await (const _record of recoverRecords(damagedFile, password, {
          expectedProject: "demo-b3b-local", expectedRoot: root
        })) { /* parcours sans persistance */ }
      });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
