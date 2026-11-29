import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import JSZip from "jszip";
import {
  BACKUP_ARCHIVE_VERSION,
  BACKUP_COLLECTION_NAMES,
  createBackupArchiveManifest,
  addBackupEntriesToZip
} from "../../js/backup-archive.js";
import {
  RESTORE_MAX_ARCHIVE_BYTES,
  buildRestorePhases,
  sameFirestoreValue,
  openStoredZip,
  readStoredAsset,
  validateArchiveBytes,
  validateOperationRequest,
  validateStoredZip
} from "../src/restore-core.js";

test("les modules d’archive empaquetés dans Functions correspondent aux sources versionnées", () => {
  for (const name of [
    "backup-archive.js",
    "backup-utils.js",
    "family-relations.js",
    "genealogy-date.js",
    "genealogy-identities.js",
    "tree-model.js"
  ]) {
    const source = new URL(`../../js/${name}`, import.meta.url);
    const packaged = new URL(`../shared/js/${name}`, import.meta.url);
    assert.deepEqual(readFileSync(packaged), readFileSync(source), `${name} doit rester synchronisé avec js/`);
  }
});

async function validV6Zip(collectionOverrides = {}) {
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.people = [{ id: "fictional-person", firstName: "Ada", lastName: "Test", createdAt: { seconds: 1700000000, nanoseconds: 0 } }];
  Object.assign(collections, collectionOverrides);
  const archive = await createBackupArchiveManifest({
    collections,
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "test-only-double-read" },
    createdAt: "2026-11-27T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

test("archive v6 réelle ZIP : validation intégrité, périmètre fermé et capture non atomique conservée", async () => {
  const bytes = await validV6Zip();
  const validated = await validateArchiveBytes(bytes);
  assert.equal(validated.archive.manifest.version, BACKUP_ARCHIVE_VERSION);
  assert.equal(validated.archive.integrity.valid, true);
  assert.equal(validated.objectCount, 1);
  assert.equal(validated.archive.manifest.capture.consistent, false);
  assert.equal(validated.zipInspection.entryCount, 1);
  assert.equal(validated.archive.manifest.completeness.status, "partial");
  assert.equal(validated.sha256.length, 64);
});

test("le plan serveur ne propose que des créations explicites, en phases ordonnées", async () => {
  const validated = await validateArchiveBytes(await validV6Zip({
    trees: [{ id: "tree-fiction", name: "Arbre fictif" }],
    families: [{ id: "family-fiction", partnerIds: ["fictional-person"], childIds: [] }],
    documents: [{ id: "document-fiction", title: "Acte fictif" }]
  }));
  const phases = buildRestorePhases(validated);
  assert.deepEqual(phases.map(item => item.name), ["arbres", "personnes-et-relations", "documents-et-tâches"]);
  assert.ok(phases.every(phase => phase.records.every(record => record.id && !record.id.includes("/"))));
});

test("les documents multi-chunks conservent le fichier et valident les références photo sans substituer l’original", async () => {
  const originalBytes = Buffer.from("contenu original fictif PDF");
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.documents = [{
    id: "document-original", fileName: "acte.pdf", mimeType: "application/pdf", fileSize: originalBytes.length, chunkVersion: "v-source", chunkCount: 1,
    pages: [{
      id: "page-1", order: 0, label: "Recto", side: "recto",
      photographs: [{
        id: "photo-1", role: "page",
        original: { originalFileName: "acte.pdf", mimeType: "application/pdf", sizeBytes: originalBytes.length, resourceRef: "legacy-document:document-original" },
        preview: null
      }]
    }]
  }];
  const archive = await createBackupArchiveManifest({
    collections,
    assets: [
      { documentId: "document-original", pageId: "legacy-page-unassigned", photographId: "document-original", rendition: "legacy-file", resourceRef: "firestore-chunks:document-original:v-source", sizeBytes: originalBytes.length, fileName: "acte.pdf", mimeType: "application/pdf" },
      { documentId: "document-original", pageId: "page-1", photographId: "photo-1", rendition: "original", resourceRef: "legacy-document:document-original", sizeBytes: originalBytes.length, fileName: "acte.pdf", mimeType: "application/pdf" }
    ],
    assetBytes: new Map([
      ["firestore-chunks:document-original:v-source", originalBytes],
      ["legacy-document:document-original", originalBytes]
    ]),
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "fixture" },
    createdAt: "2026-11-27T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  const phases = buildRestorePhases(validated);
  const restoredDocument = phases.flatMap(phase => phase.records).find(row => row.collection === "documents" && row.id === "document-original");
  assert.equal(phases.assetJobs.length, 1);
  assert.equal(phases.assetJobs[0].documentId, "document-original");
  assert.equal(phases.assetJobs[0].sizeBytes, originalBytes.length);
  assert.equal(phases.assetJobs[0].sha256, createHash("sha256").update(originalBytes).digest("hex"));
  assert.equal(restoredDocument.data.chunkVersion, "v-source");
  assert.equal(restoredDocument.data.chunkCount, 1);
  assert.equal(validated.archive.manifest.collections.documents[0].pages[0].photographs[0].original.resourceRef, "legacy-document:document-original");
});

test("lecture Storage ZIP par plages : un actif >6 Mio est vérifié/extrait sans charger l’archive entière", async () => {
  const bytes = randomBytes(7 * 1024 * 1024);
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.documents = [{ id: "document-range", fileName: "fictif.bin", fileSize: bytes.length }];
  const archive = await createBackupArchiveManifest({
    collections,
    assets: [{
      documentId: "document-range", pageId: "legacy-page-unassigned", photographId: "document-range",
      rendition: "legacy-file", resourceRef: "embedded:document-range", sizeBytes: bytes.length,
      fileName: "fictif.bin", mimeType: "application/octet-stream"
    }],
    assetBytes: new Map([["embedded:document-range", bytes]]),
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: true, changeDetected: false, strategy: "range-reader-test" },
    createdAt: "2026-11-29T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const archiveBytes = Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  const ranges = [];
  const file = {
    async download({ start, end }) {
      ranges.push({ start, end });
      return [archiveBytes.subarray(start, end + 1)];
    }
  };
  const opened = await openStoredZip(file, archiveBytes.length);
  try {
    const validated = await validateStoredZip(opened);
    assert.equal(validated.archive.integrity.valid, true);
    assert.equal(validated.assetInfo.get("embedded:document-range").sizeBytes, bytes.length);
    assert.deepEqual(await readStoredAsset(opened.entries, archive.manifest.assets[0].archivePath), bytes);
    assert.ok(ranges.length > 1);
    assert.ok(Math.max(...ranges.map(range => range.end - range.start + 1)) <= 1024 * 1024);
    assert.ok(ranges.every(range => range.end - range.start + 1 < archiveBytes.length));
  } finally {
    await opened.zip.close();
  }
});

test("comparaison de reprise distingue Timestamp et structurels équivalents", () => {
  assert.equal(sameFirestoreValue(
    { createdAt: { seconds: 100, nanoseconds: 200 } },
    { createdAt: { seconds: 100, nanoseconds: 200 } }
  ), true);
  assert.equal(sameFirestoreValue({ label: "source" }, { label: "divergent" }), false);
});

test("la requête refuse collections/chemins choisis par le client et confirmations implicites", () => {
  assert.throws(() => validateOperationRequest({
    action: "preflight", archiveBase64: "AAAA", collection: "users"
  }), /Champ de requête non autorisé/);
  assert.throws(() => validateOperationRequest({
    action: "execute", operationId: "00000000-0000-4000-8000-000000000000",
    archiveBase64: "AAAA", confirmed: false
  }), /Confirmation explicite requise/);
});

test("une archive au-dessus du plafond compressé est refusée avant lecture ZIP", async () => {
  await assert.rejects(
    validateArchiveBytes(Buffer.alloc(RESTORE_MAX_ARCHIVE_BYTES + 1)),
    /Taille ZIP invalide/
  );
});

test("la construction d’archive exclut toute collection privée hors liste blanche", async () => {
  await assert.rejects(
    createBackupArchiveManifest({ collections: { users: [{ id: "uid-fictionnel" }] } }),
    /Collection d'archive inconnue/
  );
});
