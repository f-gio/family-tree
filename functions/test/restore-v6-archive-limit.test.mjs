import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import JSZip from "jszip";
import test from "node:test";
import {
  BACKUP_COLLECTION_NAMES, addBackupEntriesToZip, createBackupArchiveManifest
} from "../../js/backup-archive.js";
import { RESTORE_MAX_ARCHIVE_BYTES, validateArchiveBytes } from "../src/restore-core.js";

const largeAssetBytes = 19 * 1024 * 1024;
const ids = Array.from({ length: 6 }, (_, index) => `c3b-v6-limit-${index}`);

async function buildExactLimitArchive() {
  const contents = ids.slice(0, 5).map((_, index) =>
    Buffer.alloc(largeAssetBytes, index + 1)
  );
  contents.push(Buffer.alloc(4 * 1024 * 1024, 6));

  for (let attempt = 0; attempt < 5; attempt++) {
    const assets = ids.map((id, index) => ({
      documentId: id,
      pageId: "legacy-page-unassigned",
      photographId: id,
      rendition: "legacy-file",
      resourceRef: `embedded:${id}`,
      sizeBytes: contents[index].length,
      fileName: `${id}.bin`,
      mimeType: "application/octet-stream"
    }));
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    collections.documents = ids.map((id, index) => ({
      id,
      title: "Ressource synthétique de qualification",
      fileName: `${id}.bin`,
      fileSize: contents[index].length,
      mimeType: "application/octet-stream"
    }));
    const archive = await createBackupArchiveManifest({
      collections,
      assets,
      assetBytes: new Map(assets.map((asset, index) => [asset.resourceRef, contents[index]])),
      collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
      capture: { consistent: true, changeDetected: false, strategy: "qualification-limite-v6-locale" },
      createdAt: "2026-12-16T00:00:00.000Z"
    });
    const zip = new JSZip();
    addBackupEntriesToZip(zip, archive);
    const bytes = Buffer.from(await zip.generateAsync({
      type: "nodebuffer",
      compression: "STORE"
    }));
    const delta = RESTORE_MAX_ARCHIVE_BYTES - bytes.length;
    if (delta === 0) return bytes;
    const last = contents.at(-1);
    assert.ok(last.length + delta > 0, "la correction de taille conserve le dernier fichier");
    contents[contents.length - 1] = delta > 0
      ? Buffer.concat([last, Buffer.alloc(delta, 6)])
      : last.subarray(0, last.length + delta);
  }
  throw new Error("Impossible d’ajuster le ZIP V6 synthétique à la limite exacte.");
}

test("ZIP V6 synthétique valide : 100 Mio exact admis, 100 Mio + 1 refusé avant parsing", async () => {
  const bytes = await buildExactLimitArchive();
  assert.equal(bytes.length, RESTORE_MAX_ARCHIVE_BYTES);

  const validated = await validateArchiveBytes(bytes);
  assert.equal(validated.bytes.length, RESTORE_MAX_ARCHIVE_BYTES);
  assert.equal(validated.archive.integrity.valid, true);
  assert.equal(validated.archive.manifest.assets.length, ids.length);

  await assert.rejects(
    validateArchiveBytes(Buffer.concat([bytes, Buffer.alloc(1)])),
    /Taille ZIP invalide/
  );
});
