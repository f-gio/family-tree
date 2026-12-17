/* Qualification de capacité : voie locale fichier > 250 Mio pour la
   restauration V6 sélective. Le lecteur par plages lit le ZIP depuis le
   disque (répertoire approuvé), le runtime sélectif écrit les 22 collections
   et les fragments dans l'émulateur fictif demo-b3b-local. Aucun transport
   base64, aucune Rules modifiée, aucune donnée réelle : ZIP synthétique
   supprimé après mesure. */

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { performance } from "node:perf_hooks";
import { test, after } from "node:test";
import JSZip from "jszip";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { buildRestorePhases } from "../src/restore-core.js";
import {
  RESTORE_SELECTIVE_MAX_ARCHIVE_BYTES,
  acquireSelectiveLease, deserializePlan, finishSelectiveRun, openLocalSelectiveArchive,
  prepareSelectiveJournal, runSelectiveGroups,
  selectiveChunkRecordsAsync, verifySelectiveDestination, verifySelectiveFragments
} from "../src/restore-selective-run.js";

const PROJECT = "demo-b3b-local";
const admin = initializeAdmin({ projectId: PROJECT }, `r76-250m-${randomUUID()}`);
const db = getAdminFirestore(admin);
after(async () => {
  await db.doc("settings/maintenance").delete().catch(() => {});
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks", "selectiveRestoreJournals"]) {
    await db.recursiveDelete(db.collection(name));
  }
  await deleteAdmin(admin);
});

const ASSET_COUNT = 14;
const ASSET_BYTES = 19 * 1024 * 1024;

test("voie fichier locale : ZIP V6 synthétique de plus de 250 Mio restauré sélectivement", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const approved = resolve(process.env.LOCALAPPDATA || tmpdir(), "Temp", "opencode");
  const directory = await mkdtemp(join(approved, "r76-250m-voie-"));
  const zipPath = join(directory, "synthetique-v6-250m.zip");
  const started = performance.now();
  let peakRss = process.memoryUsage().rss;
  const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };
  const timer = setInterval(sample, 200);
  try {
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    const assets = [];
    const assetBytes = new Map();
    const assetSha = new Map();
    for (let index = 0; index < ASSET_COUNT; index++) {
      const id = `document-synthetique-${index}`;
      const bytes = randomBytes(ASSET_BYTES);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const resourceRef = `embedded:${id}`;
      collections.documents.push({ id, title: "Fichier synthétique", fileName: `${id}.bin`, fileSize: bytes.length });
      assets.push({ documentId: id, pageId: "legacy-page-unassigned", photographId: id, rendition: "legacy-file",
        resourceRef, sizeBytes: bytes.length, fileName: `${id}.bin`, mimeType: "application/octet-stream" });
      assetBytes.set(resourceRef, bytes);
      assetSha.set(id, sha256);
    }
    const archive = await createBackupArchiveManifest({
      collections, assets, assetBytes,
      collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
      capture: { consistent: false, changeDetected: false, strategy: "voie-fichier-250m" },
      createdAt: "2026-12-14T00:00:00.000Z"
    });
    const zip = new JSZip();
    addBackupEntriesToZip(zip, archive);
    await pipeline(zip.generateNodeStream({ type: "nodebuffer", compression: "STORE", streamFiles: true }),
      createWriteStream(zipPath, { flags: "wx" }));
    const zipSize = (await stat(zipPath)).size;
    assert.ok(zipSize >= 250 * 1024 * 1024, `ZIP trop petit : ${zipSize}`);
    assert.ok(zipSize <= RESTORE_SELECTIVE_MAX_ARCHIVE_BYTES);

    const { validated, close } = await openLocalSelectiveArchive(zipPath);
    try {
      validated.storageSource = "local-file";
      const base = buildRestorePhases(validated).flatMap(phase => phase.records);
      const records = [...base, ...await selectiveChunkRecordsAsync(validated)];
      const journal = await prepareSelectiveJournal({
        db, validated, records, operatorUid: "operateur-fictif-fichier", operatorEmail: "r76-250m@example.test"
      });
      assert.equal(journal.counts.blocked, 0);
      assert.ok(journal.groupCount >= 1);
      assert.ok(journal.preconditionCount <= 10_000);
      const lockRef = db.doc("settings/maintenance");
      assert.equal((await lockRef.get()).exists, false, "la préparation sélective ne gèle pas encore");

      const journalDoc = (await db.collection("selectiveRestoreJournals").doc(journal.operationId).get()).data();
      const plan = deserializePlan(journalDoc.planGzip, journalDoc.planSha256);
      const readRows = async (pathsOrCollection, ids) => {
        const paths = Array.isArray(pathsOrCollection) ? pathsOrCollection
          : ids.map(id => `${pathsOrCollection}/${id}`);
        const snapshots = await db.getAll(...paths.map(path => {
          const [collection, id] = path.split("/");
          return db.doc(`${collection}/${id}`);
        }));
        return snapshots.map(snapshot => snapshot.exists ? snapshot.data() : null);
      };
      const leaseToken = await acquireSelectiveLease(db, {
        operationId: journal.operationId, planSha256: journalDoc.planSha256,
        confirmationToken: journal.confirmationToken, resume: false
      });
      const run = await runSelectiveGroups(db, { operationId: journal.operationId, plan, records, leaseToken });
      const verified = await verifySelectiveDestination(plan, readRows);
      assert.equal(verified, records.length);
      await verifySelectiveFragments(plan, validated.archive.manifest, readRows);
      await finishSelectiveRun(db, { operationId: journal.operationId, leaseToken });
      assert.equal((await lockRef.get()).data().state, "verified");

      // Vérification indépendante des octets : SHA de chaque document relus
      // depuis les fragments de destination.
      for (const [id, sha256] of assetSha) {
        const document = (await db.doc(`documents/${id}`).get()).data();
        assert.equal(document.chunkCount, Math.ceil(ASSET_BYTES / (700 * 1024)));
        const parts = [];
        for (let index = 0; index < document.chunkCount; index++) {
          const chunk = (await db.doc(`documentChunks/${id}_${document.chunkVersion}_${String(index).padStart(4, "0")}`).get()).data();
          parts.push(Buffer.from(chunk.data));
        }
        assert.equal(createHash("sha256").update(Buffer.concat(parts)).digest("hex"), sha256, `SHA divergent pour ${id}`);
      }
      sample();
      const report = {
        contexte: "voie fichier locale sélective > 250 Mio, émulateur fictif",
        tailleZipOctets: zipSize,
        ressources: ASSET_COUNT,
        fragmentsEcrits: journal.counts.create,
        groupes: run.groups,
        verificationEnregistrements: verified,
        dureeSecondes: Number(((performance.now() - started) / 1000).toFixed(2)),
        picRssObserveOctets: peakRss
      };
      await writeFile(join(directory, "mesure-voie.json"), JSON.stringify(report, null, 2), { flag: "wx" });
      console.log(JSON.stringify(report, null, 2));
      console.log(`Mesure voie fichier : ${join(directory, "mesure-voie.json")}`);
    } finally {
      await close();
    }
  } finally {
    clearInterval(timer);
    await unlink(zipPath).catch(() => {});
  }
});
