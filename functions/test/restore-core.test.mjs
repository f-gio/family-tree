import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import JSZip from "jszip";
import { GeoPoint, Timestamp } from "firebase-admin/firestore";
import { documentPersonMentionKeyId } from "../../js/document-person-mentions.js";
import {
  BACKUP_ARCHIVE_VERSION,
  BACKUP_COLLECTION_NAMES,
  BACKUP_DOCUMENT_INDEX_PATH,
  createBackupArchiveManifest,
  addBackupEntriesToZip
} from "../../js/backup-archive.js";
import {
  RESTORE_MAX_ARCHIVE_BYTES,
  RESTORE_PHASE_STRATEGIES,
  assertRestorePhaseStrategies,
  buildRestorePhases,
  firestoreValue,
  sameFirestoreValue,
  openStoredZip,
  readStoredAsset,
  validateArchiveBytes,
  validateOperationRequest,
  validateStoredZip,
  verifyManifestDestination,
  verifyManifestFragments,
  verifyDestinationMentions,
  verifyNoExtraDestination
} from "../src/restore-core.js";
import { selectiveChunkRecordsAsync } from "../src/restore-selective-run.js";
import { inventoryKnownRestoreDependencies, prepareQualifiedSelectiveRestorePlan } from "../src/restore-selective-plan.js";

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

test("comparaison des dates typées : Date, Timestamp et objet vide restent distincts selon leur valeur", () => {
  const date = new Date("1969-12-31T23:59:59.123Z");
  assert.equal(sameFirestoreValue(date, Timestamp.fromMillis(date.getTime())), true);
  assert.equal(sameFirestoreValue(date, {}), false);
  assert.equal(sameFirestoreValue(date, new Date("1969-12-31T23:59:59.124Z")), false);
  assert.throws(() => sameFirestoreValue(new Date("invalide"), {}), /Date invalide/);
});

test("firestoreValue préserve Bytes, GeoPoint, références et Timestamp déjà typés", () => {
  const bytes = Buffer.from([1, 2, 3]);
  const point = new GeoPoint(12.5, -4);
  const timestamp = new Timestamp(1_700_000_000, 123_000_000);
  class DocumentReference {
    constructor() {
      this.path = "people/p1";
      this.firestore = { projectId: "demo-b3b-local" };
    }
  }
  const reference = new DocumentReference();
  const converted = firestoreValue({ bytes, point, timestamp, reference });
  assert.deepEqual(converted.bytes, bytes);
  assert.ok(Buffer.isBuffer(converted.bytes));
  assert.equal(converted.point, point);
  assert.equal(converted.timestamp, timestamp);
  assert.equal(converted.reference, reference);
});

test("comparaison typée : un objet ne peut imiter un timestamp, des octets ou un nombre spécial", () => {
  const timestamp = new Timestamp(10, 20);
  assert.equal(sameFirestoreValue(timestamp, { __timestamp: [10, 20] }), false);
  assert.equal(sameFirestoreValue(Buffer.from([1, 2]), { __bytes: "AQI=" }), false);
  assert.equal(sameFirestoreValue(NaN, null), false);
  assert.equal(sameFirestoreValue(Infinity, null), false);
  assert.equal(sameFirestoreValue(NaN, NaN), true);
  assert.equal(sameFirestoreValue({ a: [1, 2] }, { a: [1, 2] }), true);
  assert.throws(() => sameFirestoreValue({ a: undefined }, {}), /non comparable/);
});

test("types Firestore dédiés : GeoPoint et références préservés sans collision d'objet", () => {
  const geopoint = new GeoPoint(45.75, 4.85);
  assert.equal(sameFirestoreValue(geopoint, new GeoPoint(45.75, 4.85)), true);
  assert.equal(sameFirestoreValue(geopoint, new GeoPoint(45.75, 4.86)), false);
  assert.equal(sameFirestoreValue(geopoint, { latitude: 45.75, longitude: 4.85 }), false,
    "un objet ressemblant ne remplace pas un GeoPoint");
  const reference = { path: "people/personne-1", firestore: { projectId: "demo-b3b-local" } };
  assert.equal(sameFirestoreValue(reference, { path: "people/personne-1", firestore: { projectId: "demo-b3b-local" } }), true);
  assert.equal(sameFirestoreValue(reference, { path: "people/personne-2", firestore: { projectId: "demo-b3b-local" } }), false);
  assert.equal(sameFirestoreValue(reference, { path: "people/personne-1" }), false,
    "une référence sans base Firestore n'est pas assimilée");
  const stored = { place: geopoint, sujet: reference };
  const reloaded = { place: new GeoPoint(45.75, 4.85), sujet: { path: "people/personne-1", firestore: { projectId: "demo-b3b-local" } } };
  assert.equal(sameFirestoreValue(stored, reloaded), true, "les valeurs rechargées depuis Firestore restent comparables");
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

async function legacyV6ZipWithoutIndex() {
  const zip = await JSZip.loadAsync(await validV6Zip());
  const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));
  delete manifest.auxiliaryFiles;
  zip.remove(BACKUP_DOCUMENT_INDEX_PATH);
  zip.file("family-tree.json", JSON.stringify(manifest));
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

async function validateLocalStoredZip(bytes) {
  const file = {
    async download({ start, end }) {
      return [bytes.subarray(start, end + 1)];
    }
  };
  const opened = await openStoredZip(file, bytes.length);
  try {
    return await validateStoredZip(opened);
  } finally {
    await opened.zip.close();
  }
}

test("archive v6 réelle ZIP : validation intégrité, périmètre fermé et capture non atomique conservée", async () => {
  const bytes = await validV6Zip();
  const validated = await validateArchiveBytes(bytes);
  assert.equal(validated.archive.manifest.version, BACKUP_ARCHIVE_VERSION);
  assert.equal(validated.archive.integrity.valid, true);
  assert.equal(validated.objectCount, 1);
  assert.equal(validated.archive.manifest.capture.consistent, false);
  assert.equal(validated.zipInspection.entryCount, 2);
  assert.equal(validated.archive.manifest.completeness.status, "partial");
  assert.equal(validated.sha256.length, 64);
  assert.equal(validated.archive.manifest.auxiliaryFiles[0].path, BACKUP_DOCUMENT_INDEX_PATH);
  assert.equal(validated.archive.manifest.auxiliaryFiles[0].restoreData, false);
  assert.equal(buildRestorePhases(validated).flatMap(phase => phase.records).some(row => row.collection === "auxiliaryFiles"), false,
    "le fichier auxiliaire n’est jamais converti en donnée métier");
});

test("la restauration v6 reste compatible avec les archives historiques sans index", async () => {
  const validated = await validateArchiveBytes(await legacyV6ZipWithoutIndex());
  assert.equal(validated.archive.manifest.auxiliaryFiles, undefined);
  assert.equal(validated.objectCount, 1);
  assert.equal(validated.zipInspection.entryCount, 1);
});

test("le ZIP v6 refuse un index déclaré absent/altéré et tout fichier supplémentaire non déclaré", async () => {
  const original = await validV6Zip();

  const missing = await JSZip.loadAsync(original);
  missing.remove(BACKUP_DOCUMENT_INDEX_PATH);
  await assert.rejects(
    validateArchiveBytes(Buffer.from(await missing.generateAsync({ type: "nodebuffer" }))),
    /Intégrité archive invalide/
  );

  const altered = await JSZip.loadAsync(original);
  altered.file(BACKUP_DOCUMENT_INDEX_PATH, "contenu altéré");
  await assert.rejects(
    validateArchiveBytes(Buffer.from(await altered.generateAsync({ type: "nodebuffer" }))),
    /Intégrité archive invalide/
  );

  const extra = await JSZip.loadAsync(original);
  extra.file("NOT-DECLARED.txt", "donnée inattendue");
  await assert.rejects(
    validateArchiveBytes(Buffer.from(await extra.generateAsync({ type: "nodebuffer" }))),
    /Fichier ZIP non référencé par le manifeste : NOT-DECLARED\.txt/
  );
});

test("le contenu de l’index déclaré ne sert jamais de source de restauration", async () => {
  const zip = await JSZip.loadAsync(await validV6Zip());
  const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));
  const falseBusinessData = Buffer.from("document-factice;Titre métier forgé\r\n");
  manifest.auxiliaryFiles[0].sizeBytes = falseBusinessData.length;
  manifest.auxiliaryFiles[0].sha256 = createHash("sha256").update(falseBusinessData).digest("hex");
  zip.file("family-tree.json", JSON.stringify(manifest));
  zip.file(BACKUP_DOCUMENT_INDEX_PATH, falseBusinessData);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  const records = buildRestorePhases(validated).flatMap(phase => phase.records);
  assert.equal(records.some(record => record.id === "document-factice" || record.data?.title === "Titre métier forgé"), false);
  assert.equal(records.length, 1, "seules les collections du manifeste alimentent le plan métier");
});

test("le lecteur ZIP par plages vérifie aussi l’index et refuse les entrées non déclarées", async () => {
  const valid = await validateLocalStoredZip(await validV6Zip());
  assert.equal(valid.archive.integrity.valid, true);
  assert.equal(valid.zipInspection.entryCount, 2);

  const altered = await JSZip.loadAsync(await validV6Zip());
  altered.file(BACKUP_DOCUMENT_INDEX_PATH, "CSV modifié");
  await assert.rejects(
    validateLocalStoredZip(Buffer.from(await altered.generateAsync({ type: "nodebuffer" }))),
    /Intégrité archive invalide/
  );

  const extra = await JSZip.loadAsync(await validV6Zip());
  extra.file("fichier-inattendu.txt", "non déclaré");
  await assert.rejects(
    validateLocalStoredZip(Buffer.from(await extra.generateAsync({ type: "nodebuffer" }))),
    /Fichier ZIP non référencé par le manifeste/
  );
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

test("les mentions documentaires sont planifiées et toute stratégie omise ou répétée bloque", async () => {
  const identity = { documentId: "document-fiction", personId: "fictional-person", role: "témoin", context: "acte" };
  const keyId = documentPersonMentionKeyId(identity);
  const validated = await validateArchiveBytes(await validV6Zip({
    documents: [{ id: "document-fiction", title: "Acte fictif" }],
    genealogyEvents: [{
      id: "evenement-mention", eventType: "documentPersonMention.created",
      objectType: "documentPersonMention", objectId: "mention-fiction", newVersionId: "evenement-mention",
      mentionAfter: { mentionId: "mention-fiction", version: 1, status: "active" }
    }],
    documentPersonMentions: [{
      id: "mention-fiction", recordType: "mention", mentionId: "mention-fiction", ...identity,
      status: "active", version: 1, duplicateKeyId: keyId, eventId: "evenement-mention",
      createdBy: "auteur-fictif", updatedBy: "auteur-fictif"
    }],
    documentPersonMentionKeys: [{
      id: keyId, recordType: "uniqueKey", keyId, mentionId: "mention-fiction",
      ...identity, createdBy: "auteur-fictif"
    }]
  }));
  const rows = buildRestorePhases(validated).flatMap(phase => phase.records);
  assert.equal(rows.find(row => row.collection === "documentPersonMentions").id, "mention-fiction");
  assert.equal(rows.find(row => row.collection === "documentPersonMentionKeys").data.mentionId, "mention-fiction");
  const destination = new Map(rows.map(row => [`${row.collection}/${row.id}`, row.data]));
  const readRows = async (collection, ids) => ids.map(id => destination.get(`${collection}/${id}`) ?? null);
  assert.equal(await verifyManifestDestination(validated.archive.manifest, readRows), rows.length);
  await verifyDestinationMentions(validated.archive.manifest, readRows);
  const listIds = async collection => [...destination.keys()]
    .filter(key => key.startsWith(`${collection}/`)).map(key => key.slice(collection.length + 1));
  await verifyNoExtraDestination(validated.archive.manifest, listIds);
  destination.set("people/hors-manifeste", {});
  await assert.rejects(verifyNoExtraDestination(validated.archive.manifest, listIds), /hors manifeste : people\/hors-manifeste/);
  destination.delete("people/hors-manifeste");
  destination.set("documentChunks/fragment-inattendu", {});
  await assert.rejects(verifyNoExtraDestination(validated.archive.manifest, listIds), /hors manifeste : documentChunks\/fragment-inattendu/);
  destination.delete("documentChunks/fragment-inattendu");
  const savedDocument = destination.get("documents/document-fiction");
  destination.delete("documents/document-fiction");
  await assert.rejects(verifyDestinationMentions(validated.archive.manifest, readRows), /Références de mention divergentes/);
  destination.set("documents/document-fiction", savedDocument);
  destination.delete("documentPersonMentions/mention-fiction");
  await assert.rejects(verifyManifestDestination(validated.archive.manifest, readRows), /Vérification indépendante divergente : documentPersonMentions\/mention-fiction/);
  destination.set("documentPersonMentions/mention-fiction", { ...rows.find(row => row.id === "mention-fiction").data, role: "autre" });
  await assert.rejects(verifyManifestDestination(validated.archive.manifest, readRows), /Vérification indépendante divergente : documentPersonMentions\/mention-fiction/);
  assert.deepEqual(RESTORE_PHASE_STRATEGIES.flatMap(([, names]) => names).sort(), [...BACKUP_COLLECTION_NAMES].sort());
  assert.throws(() => assertRestorePhaseStrategies(RESTORE_PHASE_STRATEGIES.filter(([name]) => name !== "mentions-documentaires")), /absentes=documentPersonMentions,documentPersonMentionKeys/);
  assert.throws(() => assertRestorePhaseStrategies([...RESTORE_PHASE_STRATEGIES, ["doublon", ["people"]]]), /dupliquées=people/);
  assert.throws(() => assertRestorePhaseStrategies([...RESTORE_PHASE_STRATEGIES, ["inconnue", ["inconnue"]]]), /inconnues=inconnue/);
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
  const destination = new Map([
    ["documents/document-original", restoredDocument.data],
    ["documentChunks/document-original_v-source_0000", { documentId: "document-original", version: "v-source", index: 0, data: originalBytes }]
  ]);
  const readRows = async (collection, ids) => ids.map(id => destination.get(`${collection}/${id}`) ?? null);
  assert.equal(await verifyManifestFragments(validated.archive.manifest, readRows), 1);
  const changedReference = structuredClone(validated.archive.manifest);
  changedReference.assets.find(asset => asset.rendition === "original").sha256 = "0".repeat(64);
  await assert.rejects(verifyManifestFragments(changedReference, readRows), /Ressource référencée non vérifiable/);
  changedReference.assets.find(asset => asset.rendition === "original").resourceRef = "legacy-document:absent";
  await assert.rejects(verifyManifestFragments(changedReference, readRows), /Ressource référencée non vérifiable/);
  destination.set("documentChunks/document-original_v-source_0000", { documentId: "document-original", version: "v-source", index: 0, data: Buffer.alloc(originalBytes.length) });
  await assert.rejects(verifyManifestFragments(validated.archive.manifest, readRows), /SHA-256 documentaire divergent/);
  destination.delete("documentChunks/document-original_v-source_0000");
  await assert.rejects(verifyManifestFragments(validated.archive.manifest, readRows), /Fragment documentaire divergent/);
});

test("les versions historiques optimisées identiques d’un document restent planifiables et vérifiables", async () => {
  const bytes = Buffer.from("contenu synthétique identique, versions distinctes");
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  collections.documents = [{ id: "document-multi-version", fileName: "fictif.webp", mimeType: "image/webp" }];
  const refs = ["v-ancien", "v-courant"].map(version => `firestore-chunks:document-multi-version:${version}`);
  const archive = await createBackupArchiveManifest({
    collections,
    assets: refs.map((resourceRef, index) => ({
      documentId: "document-multi-version", pageId: `page-${index}`, photographId: `photo-${index}`,
      rendition: "legacy-optimized", resourceRef, sizeBytes: bytes.length,
      fileName: "fictif.webp", mimeType: "image/webp"
    })),
    assetBytes: new Map(refs.map(resourceRef => [resourceRef, bytes])),
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "synthetic-multi-version" },
    createdAt: "2026-12-18T00:00:00.000Z"
  });
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
  const assets = validated.archive.manifest.assets;
  assert.equal(assets.length, 2);
  assert.equal(new Set(assets.map(asset => asset.sha256)).size, 1);
  assert.equal(new Set(assets.map(asset => asset.resourceRef.split(":").at(-1))).size, 2);
  assert.equal(
    assets.every(asset => asset.sha256 === assets[0].sha256 && asset.sizeBytes === assets[0].sizeBytes)
      && new Set(assets.map(asset => asset.resourceRef.split(":").at(-1))).size === assets.length,
    true,
    "le scénario représente des versions différentes du même contenu vérifié"
  );

  const phases = buildRestorePhases(validated);
  const document = phases.flatMap(phase => phase.records)
    .find(row => row.collection === "documents" && row.id === "document-multi-version");
  assert.equal(document.data.chunkVersion, "v-ancien",
    "la version primaire est stable et déterministe");
  assert.equal(phases.assetJobs.length, 2, "les deux versions physiques sont conservées");
  assert.deepEqual(phases.assetJobs.map(job => job.version).sort(), ["v-ancien", "v-courant"]);

  const chunkRecords = await selectiveChunkRecordsAsync(validated);
  assert.deepEqual(chunkRecords.map(row => row.id).sort(), [
    "document-multi-version_v-ancien_0000", "document-multi-version_v-courant_0000"
  ]);
  const records = [...phases.flatMap(phase => phase.records), ...chunkRecords];
  const inventory = inventoryKnownRestoreDependencies(records);
  assert.deepEqual(inventory.unresolvedReferences, []);
  for (const row of chunkRecords) {
    assert.deepEqual(inventory.dependencies.get(`documentChunks/${row.id}`), ["documents/document-multi-version"]);
  }
  const destination = new Map(records.map(row => [`${row.collection}/${row.id}`, null]));
  const plan = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: validated.sha256, destinationId: "synthetic-destination", records, destination,
    dependencies: inventory.dependencies
  });
  assert.deepEqual(plan.operations.filter(item => item.path.startsWith("documentChunks/"))
    .map(item => item.action), ["create", "create"]);
  assert.equal(plan.atomicGroups.length, 1,
    "document et ses deux versions de fragments restent un groupe atomique");

  const destinationAfter = new Map(records.map(row => [`${row.collection}/${row.id}`, row.data]));
  const readRows = async (collection, ids) => ids.map(id => destinationAfter.get(`${collection}/${id}`) ?? null);
  assert.equal(await verifyManifestFragments(validated.archive.manifest, readRows), 2,
    "la vérification retrouve chaque version par sa référence exacte");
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

test("les actions Streaming v2 imposent leurs paramètres et une confirmation unique sans exposer la phrase", () => {
  const operationId = "00000000-0000-4000-8000-000000000000";
  assert.doesNotThrow(() => validateOperationRequest({
    action: "preflight-streaming-selective", archiveFilePath: "C:/outside/archive.v96s",
    passphrase: "phrase-de-test-valide"
  }));
  assert.throws(() => validateOperationRequest({
    action: "preflight-streaming-selective", archiveFilePath: "C:/local/archive.v96s",
    passphrase: "court"
  }), /Phrase|invalide/i);
  assert.throws(() => validateOperationRequest({
    action: "execute-streaming-selective", operationId, archiveFilePath: "C:/local/archive.v96s",
    passphrase: "phrase-de-test-valide", confirmed: false
  }), /Confirmation explicite requise/);
  assert.doesNotThrow(() => validateOperationRequest({
    action: "resume-streaming-selective", operationId
  }));
  assert.doesNotThrow(() => validateOperationRequest({
    action: "preflight-streaming-full", archiveFilePath: "C:/local/archive.v96s",
    passphrase: "phrase-de-test-valide"
  }));
  assert.throws(() => validateOperationRequest({
    action: "execute-streaming-full", operationId, archiveFilePath: "C:/local/archive.v96s",
    passphrase: "phrase-de-test-valide", confirmed: false
  }), /Confirmation explicite requise/);
  assert.throws(() => validateOperationRequest({
    action: "execute", operationId, archiveFilePath: "C:/local/archive.v96s",
    passphrase: "phrase-de-test-valide", confirmed: true, confirmationToken: "token"
  }), /invalide/);
});

test("le préflight sélectif V6 réutilise le transfert Storage existant et exige son opération", () => {
  const operationId = "00000000-0000-4000-8000-000000000000";
  assert.doesNotThrow(() => validateOperationRequest({
    action: "preflight-selective-upload", operationId
  }));
  assert.throws(() => validateOperationRequest({
    action: "preflight-selective-upload"
  }), /Identifiant d’opération invalide/);
  assert.doesNotThrow(() => validateOperationRequest({
    action: "execute-selective", operationId, confirmed: true, confirmationToken: "token"
  }));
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
