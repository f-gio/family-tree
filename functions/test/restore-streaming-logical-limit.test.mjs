import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inspectStreamingArchive } from "../src/streaming-restore-adapter.js";

const require = createRequire(import.meta.url);
const { writeCapture, publishEncryptedTemp } = require("../src/streaming-archive.cjs");
const { stringify } = require("../src/json-fidele.cjs");
const PROJECT = "demo-b3b-local";
const root = `projects/${PROJECT}/databases/(default)/documents`;
const passphrase = "secret-de-test-logical-limit-c3b2";
const logicalLimitBytes = 64 * 1024 * 1024;
const documentCount = 130;
const tempRoot = join(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
const directory = mkdtempSync(join(tempRoot, "r76-stream-logical-limit-"));

function documentRecord(index, payloadLength) {
  const id = `p${String(index).padStart(3, "0")}`;
  return {
    kind: "document",
    document: {
      name: `${root}/people/${id}`,
      createTime: "2026-01-01T00:00:00Z",
      updateTime: "2026-01-01T00:00:00Z",
      fields: { payload: { stringValue: "x".repeat(payloadLength) } }
    }
  };
}

function payloadLengths(targetBytes) {
  const fixedBytes = Buffer.byteLength(stringify({ kind: "collection", path: `${root}/people` }) + "\n")
    + Array.from({ length: documentCount }, (_, index) =>
      Buffer.byteLength(stringify(documentRecord(index, 0)) + "\n")
    ).reduce((total, size) => total + size, 0);
  const remaining = targetBytes - fixedBytes;
  assert.ok(remaining > 0);
  const each = Math.floor(remaining / documentCount);
  const remainder = remaining % documentCount;
  const lengths = Array.from({ length: documentCount }, (_, index) => each + (index < remainder ? 1 : 0));
  assert.ok(Math.max(...lengths) < 1_048_000, "chaque document synthétique reste sous 1 Mio");
  return lengths;
}

async function createArchive(file, targetBytes) {
  const lengths = payloadLengths(targetBytes);
  const documents = lengths.map((length, index) => {
    const record = documentRecord(index, length).document;
    return {
      name: record.name,
      createTime: record.createTime,
      updateTime: record.updateTime,
      fields: record.fields
    };
  });
  const api = {
    collectionIds: async parent => parent === root ? { collectionIds: ["people"] } : { collectionIds: [] },
    documents: async (parent, collection, token, pageSize) => {
      if (parent !== root || collection !== "people") return { documents: [] };
      const offset = token ? Number(token) : 0;
      return {
        documents: documents.slice(offset, offset + pageSize),
        ...(offset + pageSize < documents.length ? { nextPageToken: String(offset + pageSize) } : {})
      };
    }
  };
  const capture = await writeCapture(api, root, file, passphrase, {
    pageSize: 8, maxLogicalBytes: targetBytes, minDiskFreeBytes: 1, minSystemFreeBytes: 1
  });
  publishEncryptedTemp(capture.temp, file);
  assert.equal(capture.inventory.inventory.logicalBytes, targetBytes);
}

test("Streaming v2 : frontière logique exacte de 64 Mio et refus à +1", async () => {
  const exactFile = join(directory, "exact.v96s");
  const overFile = join(directory, "over.v96s");
  try {
    await createArchive(exactFile, logicalLimitBytes);
    const exact = await inspectStreamingArchive(exactFile, passphrase, {
      expectedProject: PROJECT,
      expectedRoot: root,
      db: { doc: path => ({ path }) }
    });
    assert.equal(exact.inventory.logicalBytes, logicalLimitBytes);
    assert.equal(exact.simulation.ready, true, "la limite exacte reste admissible");
    assert.equal(exact.simulation.writes, 0);

    await createArchive(overFile, logicalLimitBytes + 1);
    const over = await inspectStreamingArchive(overFile, passphrase, {
      expectedProject: PROJECT,
      expectedRoot: root
    });
    assert.equal(over.inventory.logicalBytes, logicalLimitBytes + 1);
    assert.equal(over.simulation.ready, false, "le premier octet au-dessus du plafond bloque la simulation");
    assert.deepEqual(over.records, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
