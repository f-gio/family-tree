import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  RESTORE_MAX_ARCHIVE_BYTES, RESTORE_MAX_STORAGE_ARCHIVE_BYTES, openStoredZip
} from "../src/restore-core.js";

test("les limites V6 séparent le transport Storage de la voie historique en mémoire", async () => {
  assert.equal(RESTORE_MAX_ARCHIVE_BYTES, 100 * 1024 * 1024);
  assert.equal(RESTORE_MAX_STORAGE_ARCHIVE_BYTES, 250 * 1024 * 1024);
  const rules = await readFile(new URL("../../storage.rules", import.meta.url), "utf8");
  assert.match(rules, /request\.resource\.size <= 262144000/);
  assert.match(rules, /allow read: if false/);
  assert.match(rules, /allow delete: if false/);
  const app = await readFile(new URL("../../js/app.js", import.meta.url), "utf8");
  assert.equal((app.match(/file\.size > 250 \* 1024 \* 1024/g) || []).length, 2);
});

test("le lecteur Storage rejette 250 Mio + 1 avant toute lecture", async () => {
  let called = false;
  const file = { download() { called = true; throw new Error("lecture inattendue"); } };
  await assert.rejects(openStoredZip(file, RESTORE_MAX_STORAGE_ARCHIVE_BYTES + 1), /Taille ZIP invalide/);
  assert.equal(called, false);
});

test("le corpus transcriptions/traductions synthétique survit au ZIP et à la validation serveur", async () => {
  const { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } =
    await import("../../js/backup-archive.js");
  const { validateArchiveBytes, buildRestorePhases } = await import("../src/restore-core.js");
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  const revisionRecord = (id, objectId, previousRevisionId, eventId, translationFr, textIt) => ({
    id, objectId, previousRevisionId, eventId,
    authorUid: "uid-historique-synthetique", createdAt: "2026-12-01T00:00:00.000Z",
    data: { documentId: "doc-synthetique", pageId: `page-${objectId}`,
      passages: [{ id: "p1", textIt, translationFr }] }
  });
  const eventRecord = (id, objectId, newVersionId, previousVersionId) => ({
    id, objectType: "transcription", objectId, newVersionId, previousVersionId
  });
  const provenance = {
    createdBy: "uid-historique-synthetique", createdAt: "2026-12-01T00:00:00.000Z",
    updatedBy: "uid-historique-synthetique", updatedAt: "2026-12-17T00:00:00.000Z"
  };
  collections.transcriptionHeads = [
    { id: "transcription-page-a", revisionId: "trans-rev-2", eventId: "event-a2", ...provenance },
    { id: "transcription-page-b", revisionId: "trans-rev-b1", eventId: "event-b1", ...provenance }
  ];
  collections.transcriptionRevisions = [
    revisionRecord("trans-rev-1", "transcription-page-a", null, "event-a1", "ancienne traduction", "Nato"),
    revisionRecord("trans-rev-2", "transcription-page-a", "trans-rev-1", "event-a2", "Né à Turin", "Nato a Torino"),
    revisionRecord("trans-rev-b1", "transcription-page-b", null, "event-b1", "Traduit", "Testo")
  ];
  collections.genealogyEvents = [
    eventRecord("event-a1", "transcription-page-a", "trans-rev-1", null),
    eventRecord("event-a2", "transcription-page-a", "trans-rev-2", "trans-rev-1"),
    eventRecord("event-b1", "transcription-page-b", "trans-rev-b1", null)
  ];
  const archive = await createBackupArchiveManifest({
    collections, assets: [],
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: true, changeDetected: false, strategy: "r76-rec-translations-zip" },
    createdAt: "2026-12-17T00:00:00.000Z"
  });
  const zip = new (await import("jszip")).default();
  addBackupEntriesToZip(zip, archive);
  const bytes = Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));

  // Lecture par le vrai chemin serveur (fonctions) sur les octets ZIP.
  const validated = await validateArchiveBytes(bytes);
  const restored = validated.archive.manifest.collections;
  assert.equal(restored.transcriptionHeads.length, 2);
  assert.deepEqual(restored.transcriptionRevisions.map(revision => ({
    id: revision.id, previousRevisionId: revision.previousRevisionId,
    translationFr: revision.data.passages[0].translationFr
  })), [
    { id: "trans-rev-1", previousRevisionId: null, translationFr: "ancienne traduction" },
    { id: "trans-rev-2", previousRevisionId: "trans-rev-1", translationFr: "Né à Turin" },
    { id: "trans-rev-b1", previousRevisionId: null, translationFr: "Traduit" }
  ], "les traductions historiques et courantes sont relues depuis le ZIP");
  const phases = buildRestorePhases(validated);
  const planned = phases.flatMap(phase => phase.records)
    .filter(record => record.collection.startsWith("transcription"));
  assert.equal(planned.filter(record => record.collection === "transcriptionHeads").length, 2);
  assert.equal(planned.filter(record => record.collection === "transcriptionRevisions").length, 3,
    "les révisions (y compris historiques) sont planifiées sans être comptées comme têtes");
});
