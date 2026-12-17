// Qualification locale de la limite actuelle, sans émulateur ni réseau.
// Les octets sont synthétiques et l'unique ZIP créé est supprimé après mesure.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { performance } from "node:perf_hooks";
import JSZip from "jszip";
import { Reader, ZipReader } from "@zip.js/zip.js";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { RESTORE_MAX_ARCHIVE_BYTES, validateArchiveBytes, validateStoredZip } from "../src/restore-core.js";

const approved = resolve(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
const directory = await mkdtemp(join(approved, "r76-v6-250m-"));
assert.ok(resolve(directory).startsWith(`${approved}${sep}`));
const zipPath = join(directory, "synthetique-v6.zip");
const started = performance.now();
let peakRss = process.memoryUsage().rss;
const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };
const timer = setInterval(sample, 100);
let zipBytes = 0;
const totalExpandedAssetBytes = 14 * 19 * 1024 * 1024;
try {
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  const assets = [];
  const assetBytes = new Map();
  for (let index = 0; index < 14; index++) {
    const id = `document-synthetique-${index}`;
    const bytes = randomBytes(19 * 1024 * 1024);
    const resourceRef = `embedded:${id}`;
    collections.documents.push({ id, title: "Fichier synthétique", fileName: `${id}.bin`, fileSize: bytes.length });
    assets.push({ documentId: id, pageId: "legacy-page-unassigned", photographId: id, rendition: "legacy-file",
      resourceRef, sizeBytes: bytes.length, fileName: `${id}.bin`, mimeType: "application/octet-stream" });
    assetBytes.set(resourceRef, bytes);
  }
  const archive = await createBackupArchiveManifest({
    collections, assets, assetBytes,
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "mesure-synthétique-locale" },
    createdAt: "2026-12-14T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  await pipeline(zip.generateNodeStream({ type: "nodebuffer", compression: "STORE", streamFiles: true }), createWriteStream(zipPath, { flags: "wx" }));
  zipBytes = (await stat(zipPath)).size;
  assert.ok(zipBytes >= 250 * 1024 * 1024, `ZIP trop petit : ${zipBytes}`);
  const bytes = await readFile(zipPath);
  await assert.rejects(validateArchiveBytes(bytes), /Taille ZIP invalide/);
  const file = await open(zipPath, "r");
  let zipReader;
  let checked;
  try {
    const source = new Reader(null);
    source.size = zipBytes;
    source.readUint8Array = async (offset, length) => {
      const buffer = Buffer.alloc(Math.min(length, zipBytes - offset));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    };
    zipReader = new ZipReader(source, { checkCrc32: true, useWebWorkers: false });
    const entries = await zipReader.getEntries();
    checked = await validateStoredZip({ zip: zipReader, entries });
    assert.equal(checked.archive.integrity.valid, true);
    assert.equal(checked.assetInfo.size, assets.length);
    assert.ok(checked.zipInspection.expandedBytes >= totalExpandedAssetBytes);
  } finally {
    await zipReader?.close();
    await file.close();
  }
  sample();
  const report = {
    contexte: "ZIP V6 synthétique local, refus attendu du plafond actuel ; aucune restauration",
    tailleZipOctets: zipBytes,
    ressourcesDecompresseesOctets: totalExpandedAssetBytes,
    nombreRessources: assets.length,
    ressourcesShaVerifiees: checked.assetInfo.size,
    expansionZipOctets: checked.zipInspection.expandedBytes,
    plafondActuelOctets: RESTORE_MAX_ARCHIVE_BYTES,
    dureeSecondes: Number(((performance.now() - started) / 1000).toFixed(2)),
    picRssObserveOctets: peakRss,
    occupationZipDisqueOctets: zipBytes,
    resultat: "entrée actuelle refusée à 100 Mio ; lecture expérimentale par plages et SHA V6 réussis, sans restauration"
  };
  await writeFile(join(directory, "mesure.json"), JSON.stringify(report, null, 2), { flag: "wx" });
  console.log(JSON.stringify(report, null, 2));
  console.log(`Mesure locale : ${join(directory, "mesure.json")}`);
} finally {
  clearInterval(timer);
  if (zipBytes) await unlink(zipPath);
}
