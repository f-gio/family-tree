import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import {
  BACKUP_ARCHIVE_VERSION,
  BACKUP_MANIFEST_PATH,
  addBackupArchiveFinalEntries,
  addBackupEntriesToZip,
  adaptLegacyV4Archive,
  compareBackupCaptureMarkers,
  createBackupArchiveManifest,
  generateBackupZip,
  parseBackupArchiveManifestText,
  prepareBackupRestorePlan,
  readBackupZip,
  verifyBackupArchive
} from "../js/backup-archive.js";
import { BACKUP_FORMAT } from "../js/backup-utils.js";
import { documentPersonMentionKeyId } from "../js/document-person-mentions.js";

const bytes = values => new Uint8Array(values);
const hash = async value => [...new Uint8Array(await webcrypto.subtle.digest("SHA-256", value))].map(byte => byte.toString(16).padStart(2, "0")).join("");

function completeCollections() {
  const original = bytes([1, 2, 3, 4]);
  const preview = bytes([9, 8]);
  const mentionKeyId = documentPersonMentionKeyId({
    documentId: "doc-1", personId: "person-1", role: "témoin", context: "acte"
  });
  return {
    collections: {
      people: [{ id: "person-1", birthDate: "1870" }],
      families: [{ id: "family-1", partnerIds: ["person-1"], childIds: [] }],
      trees: [],
      documents: [{ id: "doc-1", pages: [{ id: "page-1", photographs: [{
        id: "photo-1", original: { resourceRef: "ref:original", sha256: null, sizeBytes: 4 },
        preview: { id: "preview-1", resourceRef: "ref:preview", sha256: null, sizeBytes: 2 }
      }] }] }],
      tasks: [],
      sourceDocuments: [{ id: "source-1", revisionId: "source-rev-1", data: { title: "Acte" } }],
      sourceRevisions: [{ id: "source-rev-1", objectId: "source-1", previousRevisionId: null, data: { title: "Acte" } }],
      transcriptionHeads: [{ id: "transcription-1", revisionId: "trans-rev-1" }],
      transcriptionRevisions: [{ id: "trans-rev-1", objectId: "transcription-1", previousRevisionId: null, data: { passages: [{ id: "passage-1", textIt: "Nato" }] } }],
      genealogyProofs: [{ id: "proof-1", documentId: "doc-1", transcriptionRevisionId: "trans-rev-1", factId: "fact-1" }],
      genealogyProofRevisions: [{ id: "proof-rev-1", objectId: "proof-1", previousRevisionId: null, data: { technicalStatus: "active" } }],
      factConclusions: [{ id: "conclusion-1", factId: "fact-1", revisionId: "conclusion-rev-1" }],
      conclusionRevisions: [{ id: "conclusion-rev-1", objectId: "conclusion-1", previousRevisionId: null, examinedProofIds: ["proof-1"], data: { retainedValue: null } }],
      genealogyAssertions: [],
      genealogyAssertionRevisions: [],
      genealogyFacts: [],
      genealogyFactRevisions: [],
      genealogyProposals: [{ id: "proposal-1", authorUid: "uid-history", status: "accepted", resolvedBy: "uid-admin" }],
      genealogyEvents: [
        { id: "event-1", actorUid: "uid-former-contributor" },
        {
          id: "mention-event-1", eventType: "documentPersonMention.created",
          objectType: "documentPersonMention", objectId: "mention-1", newVersionId: "mention-event-1",
          mentionAfter: { mentionId: "mention-1", version: 1, status: "active" }
        }
      ],
      documentPersonMentions: [{
        id: "mention-1", recordType: "mention", mentionId: "mention-1", documentId: "doc-1",
        personId: "person-1", role: "témoin", context: "acte", status: "active", version: 1,
        duplicateKeyId: mentionKeyId,
        eventId: "mention-event-1", createdBy: "uid-history", updatedBy: "uid-history"
      }],
      documentPersonMentionKeys: [{
        id: mentionKeyId,
        recordType: "uniqueKey", keyId: mentionKeyId,
        mentionId: "mention-1", documentId: "doc-1", personId: "person-1", role: "témoin", context: "acte",
        createdBy: "uid-history"
      }],
      genealogyNotifications: [{ id: "notif-1", recipientUid: "uid-absent" }]
    },
    assets: [
      { documentId: "doc-1", pageId: "page-1", photographId: "photo-1", rendition: "original", resourceRef: "ref:original", sizeBytes: 4, sha256: null, fileName: "acte.tif", mimeType: "image/tiff" },
      { documentId: "doc-1", pageId: "page-1", photographId: "photo-1", rendition: "preview", assetId: "preview-1", resourceRef: "ref:preview", sizeBytes: 2, sha256: null, mimeType: "image/webp" }
    ],
    assetBytes: new Map([["ref:original", original], ["ref:preview", preview]])
  };
}

test("v6 décrit inventaire, IDs, binaires distincts, SHA-256 et auteurs sans droits", async () => {
  const input = completeCollections();
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: true, strategy: "test-coherent" }, cryptoProvider: webcrypto });
  const { manifest, entries } = result;
  assert.equal(manifest.version, BACKUP_ARCHIVE_VERSION);
  assert.deepEqual(manifest.identifiers.people, ["person-1"]);
  assert.equal(manifest.collections.genealogyProposals[0].authorUid, "uid-history");
  assert.equal(manifest.collections.genealogyNotifications[0].recipientUid, "uid-absent");
  assert.equal(manifest.collections.documentPersonMentions[0].mentionId, "mention-1");
  assert.equal(manifest.collections.documentPersonMentionKeys[0].mentionId, "mention-1");
  assert.equal(manifest.collections.users, undefined);
  assert.equal(manifest.completeness.status, "complete");
  assert.equal(manifest.assets.find(asset => asset.rendition === "original").isOriginal, true);
  assert.equal(manifest.assets.find(asset => asset.rendition === "preview").isOriginal, false);
  assert.notEqual(...entries.keys());
  const originalAsset = manifest.assets.find(asset => asset.rendition === "original");
  assert.equal(originalAsset.sha256, await hash(input.assetBytes.get("ref:original")));
  assert.equal((await verifyBackupArchive(manifest, entries, { cryptoProvider: webcrypto, requireComplete: true })).valid, true);
});

test("v6 conserve transcription, traduction et révisions officielles sans inclure les brouillons privés", async () => {
  const input = completeCollections();
  input.collections.transcriptionHeads[0].revisionId = "trans-rev-2";
  input.collections.transcriptionRevisions[0].data.passages[0].translationFr = "Né";
  input.collections.transcriptionRevisions.push({
    id: "trans-rev-2", objectId: "transcription-1", previousRevisionId: "trans-rev-1",
    data: { passages: [{ id: "passage-1", textIt: "Nato a Torino", translationFr: "Né à Turin" }] }
  });
  const archive = await createBackupArchiveManifest({
    ...input, capture: { consistent: true, strategy: "qualification-synthétique" }, cryptoProvider: webcrypto
  });
  assert.equal(archive.manifest.collections.transcriptionHeads.length, 1);
  assert.equal(archive.manifest.collections.transcriptionHeads[0].revisionId, "trans-rev-2");
  assert.equal(archive.manifest.collections.transcriptionRevisions.length, 2);
  assert.deepEqual(archive.manifest.collections.transcriptionRevisions.map(revision => ({
    id: revision.id, previousRevisionId: revision.previousRevisionId,
    textIt: revision.data.passages[0].textIt, translationFr: revision.data.passages[0].translationFr
  })), [
    { id: "trans-rev-1", previousRevisionId: null, textIt: "Nato", translationFr: "Né" },
    { id: "trans-rev-2", previousRevisionId: "trans-rev-1", textIt: "Nato a Torino", translationFr: "Né à Turin" }
  ]);
  assert.equal(archive.manifest.collections.transcriptionDrafts, undefined);
  assert.equal((await verifyBackupArchive(archive.manifest, archive.entries, {
    cryptoProvider: webcrypto, requireComplete: true
  })).valid, true);
  await assert.rejects(createBackupArchiveManifest({
    ...input, collections: { ...input.collections, transcriptionDrafts: [{ id: "brouillon-prive" }] },
    cryptoProvider: webcrypto
  }), /Collection d.archive inconnue.*transcriptionDrafts/);
});

test("v6 vérifie les références, l’événement courant et la clé des mentions", async () => {
  const input = completeCollections();
  input.collections.documentPersonMentions[0].personId = "personne-absente";
  input.collections.documentPersonMentionKeys = [];
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.equal(archive.manifest.completeness.status, "partial");
  assert.ok(archive.manifest.completeness.warnings.some(item => item.code === "REFERENCES_INVALID"));
  assert.ok(archive.manifest.integrity.errors.some(item => item.code === "MENTION_KEY_MISSING"));
});

test("v6 refuse une clé de mention non canonique même si sa référence de verrou est cohérente", async () => {
  const input = completeCollections();
  const forgedKey = `key_${"A".repeat(64)}`;
  input.collections.documentPersonMentions[0].duplicateKeyId = forgedKey;
  input.collections.documentPersonMentionKeys[0].id = forgedKey;
  input.collections.documentPersonMentionKeys[0].keyId = forgedKey;
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.ok(archive.manifest.integrity.errors.some(item => item.code === "MENTION_KEY_INVALID"));
});

test("une capture multi-collection non atomique ou une ressource absente ne se dit pas complète", async () => {
  const input = completeCollections();
  input.assetBytes.delete("ref:original");
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: false }, cryptoProvider: webcrypto });
  assert.equal(result.manifest.completeness.status, "partial");
  assert.equal(result.manifest.missingResources.length, 1);
  assert.ok(result.manifest.completeness.warnings.some(item => item.code === "SNAPSHOT_NOT_ATOMIC"));
  assert.equal((await verifyBackupArchive(result.manifest, result.entries, { cryptoProvider: webcrypto, requireComplete: true })).valid, false);
});

test("une référence historique d'original vers un WebP reste liée sans le déclarer original", async () => {
  const stored = bytes([7, 6, 5]);
  const resourceRef = "legacy-document:legacy-doc";
  const archive = await createBackupArchiveManifest({
    collections: {
      documents: [{
        id: "legacy-doc",
        pages: [{ id: "page-1", photographs: [{
          id: "photo-1",
          original: { resourceRef, sizeBytes: 12, sha256: await hash(stored), originalFileName: "acte.jpg" },
          preview: null
        }] }]
      }]
    },
    assets: [{
      documentId: "legacy-doc", pageId: "page-1", photographId: "photo-1",
      rendition: "legacy-optimized", assetId: "legacy-doc", resourceRef,
      sizeBytes: stored.byteLength, sha256: await hash(stored), mimeType: "image/webp"
    }],
    assetBytes: new Map([[resourceRef, stored]]),
    capture: { consistent: true },
    cryptoProvider: webcrypto
  });
  const verified = await verifyBackupArchive(archive.manifest, archive.entries, { cryptoProvider: webcrypto });
  assert.equal(archive.manifest.assets[0].isOriginal, false);
  assert.equal(archive.manifest.assets[0].sizeBytes, stored.byteLength);
  assert.equal(verified.valid, true);
  assert.ok(verified.warnings.some(warning => warning.code === "LEGACY_ORIGINAL_OPTIMIZED"));
});

test("les marqueurs de collections détectent une écriture concurrente pendant la capture", () => {
  assert.deepEqual(compareBackupCaptureMarkers({ people: "v1", documents: "v3" }, { people: "v2", documents: "v3" }), {
    consistent: false, changeDetected: true, changedCollections: ["people"], strategy: "per-collection-update-markers"
  });
  assert.equal(compareBackupCaptureMarkers({ people: "v1" }, { people: "v1" }).consistent, true);
});

test("les collections limitées à la visibilité du compte restent signalées partielles", async () => {
  const input = completeCollections();
  const archive = await createBackupArchiveManifest({ ...input, collectionScopes: { genealogyProposals: "authorUid=member-1", genealogyNotifications: "recipientUid=member-1" }, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.equal(archive.manifest.completeness.status, "partial");
  assert.deepEqual(archive.manifest.collectionScopes.genealogyProposals, "authorUid=member-1");
  assert.ok(archive.manifest.completeness.warnings.some(warning => warning.code === "COLLECTION_SCOPE_LIMITED"));
});

test("les photos multiples gardent une entrée par version ; un WebP historique n'est jamais un original", async () => {
  const input = completeCollections();
  input.assets.push({ documentId: "doc-1", pageId: "page-1", photographId: "photo-legacy", rendition: "legacy-optimized", resourceRef: "ref:webp-only", sizeBytes: 2, sha256: null, mimeType: "image/webp", provenance: "old-document-optimized" });
  input.assets.push({ documentId: "doc-1", pageId: "page-1", photographId: "photo-2", rendition: "original", resourceRef: "ref:second-original", sizeBytes: 1, sha256: null });
  input.assetBytes.set("ref:webp-only", bytes([7, 7]));
  input.assetBytes.set("ref:second-original", bytes([6]));
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const legacy = result.manifest.assets.find(asset => asset.photographId === "photo-legacy");
  assert.equal(legacy.isOriginal, false);
  assert.equal(legacy.rendition, "legacy-optimized");
  assert.equal(legacy.provenance, "old-document-optimized");
  assert.equal(result.manifest.assets.length, 4, "deux photos distinctes de la même page gardent leurs fichiers séparés");
});

test("le contrôle d'archive distingue ressource absente, SHA invalide et référence cassée", async () => {
  const input = completeCollections();
  input.collections.genealogyProofs[0].transcriptionRevisionId = "missing-revision";
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.ok(result.manifest.integrity.errors.some(error => error.code === "REVISION_MISSING"));
  const badBytes = new Map(result.entries);
  badBytes.set(result.manifest.assets[0].archivePath, bytes([0, 0, 0, 0]));
  const verified = await verifyBackupArchive(result.manifest, badBytes, { cryptoProvider: webcrypto });
  assert.ok(verified.errors.some(error => error.code === "SHA256_MISMATCH"));
  badBytes.delete(result.manifest.assets[0].archivePath);
  assert.ok((await verifyBackupArchive(result.manifest, badBytes, { cryptoProvider: webcrypto })).errors.some(error => error.code === "FILE_MISSING"));
  const mismatchedInput = completeCollections();
  mismatchedInput.assets[0].sha256 = "f".repeat(64);
  await assert.rejects(createBackupArchiveManifest({ ...mismatchedInput, capture: { consistent: true }, cryptoProvider: webcrypto }), /SHA-256 incorrect/);
});

test("les révisions cassées et les références conclusion-preuve invalide sont signalées", async () => {
  const input = completeCollections();
  input.collections.sourceRevisions[0].previousRevisionId = "missing-source-revision";
  input.collections.conclusionRevisions[0].examinedProofIds = ["missing-proof"];
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const codes = result.manifest.integrity.errors.map(error => error.code);
  assert.ok(codes.includes("REVISION_CHAIN_BROKEN"));
  assert.ok(codes.includes("REFERENCE_MISSING"));
  assert.equal(result.manifest.completeness.status, "partial");
});

test("v6 archive les faits autonomes, leurs révisions et leurs liens", async () => {
  const input = completeCollections();
  const factData = {
    schemaVersion: 1, factType: "profession", label: "cultivateur",
    dateInfo: { type: "between", from: 1900, to: 1920 }, place: null, attributes: {}
  };
  input.collections.genealogyFacts = [{
    id: "fact-1", subjectKind: "person", subjectId: "person-1", factType: "profession",
    revisionId: "fact-rev-1", version: 1, schemaVersion: 1, state: "active", eventId: "event-fact-1",
    legacyOrigin: {
      kind: "people.professions", personId: "person-1", entryId: "profession-1",
      entryIndex: 0, entryFingerprint: "{\"id\":\"profession-1\",\"label\":\"cultivateur\"}"
    }
  }];
  input.collections.genealogyFactRevisions = [{
    id: "fact-rev-1", objectId: "fact-1", revisionNumber: 1, schemaVersion: 1,
    previousRevisionId: null, data: factData, eventId: "event-fact-1"
  }];
  input.collections.genealogyEvents.push({
    id: "event-fact-1", eventType: "fact.created", objectType: "fact", objectId: "fact-1",
    newVersionId: "fact-rev-1", previousVersionId: null
  });
  input.collections.genealogyProofs[0].factRevisionId = "fact-rev-1";
  input.collections.genealogyProofRevisions[0].data = { technicalStatus: "active", factRevisionId: "fact-rev-1" };
  input.collections.factConclusions[0].factId = "fact-1";
  input.collections.conclusionRevisions[0].data = {
    factId: "fact-1", factRevisionId: "fact-rev-1", retainedValue: "cultivateur",
    examinedProofRevisions: [{ proofId: "proof-1", revisionId: "proof-rev-1" }]
  };
  const { manifest, entries } = await createBackupArchiveManifest({
    ...input, capture: { consistent: true }, cryptoProvider: webcrypto
  });
  assert.equal(manifest.completeness.status, "complete");
  assert.equal(manifest.collections.genealogyFacts[0].legacyOrigin.entryId, "profession-1");
  assert.equal((await verifyBackupArchive(manifest, entries, { cryptoProvider: webcrypto, requireComplete: true })).valid, true);

  const orphanRevision = structuredClone(manifest.collections);
  delete orphanRevision.genealogyFactRevisions;
  assert.ok((await verifyBackupArchive({ ...manifest, collections: orphanRevision }, entries, { cryptoProvider: webcrypto })).errors
    .some(error => error.code === "REVISION_MISSING" && error.objectId === "fact-1"));

  const wrongSubject = structuredClone(manifest.collections);
  wrongSubject.genealogyFacts[0].legacyOrigin.personId = "person-autre";
  assert.ok((await verifyBackupArchive({ ...manifest, collections: wrongSubject }, entries, { cryptoProvider: webcrypto })).errors
    .some(error => error.code === "LEGACY_ORIGIN_MISMATCH"));

  const brokenProof = structuredClone(manifest.collections);
  brokenProof.genealogyProofs[0].factRevisionId = "fact-rev-absente";
  assert.ok((await verifyBackupArchive({ ...manifest, collections: brokenProof }, entries, { cryptoProvider: webcrypto })).errors
    .some(error => error.code === "REVISION_MISSING" && error.objectId === "proof-1"));
});

test("v6 archive les affirmations, leur historique, leurs sujets et leur événement", async () => {
  const input = completeCollections();
  const data = {
    schemaVersion: 1, documentId: "doc-1", sourceId: "source-1", kind: "occupation",
    literalValue: "bracciante", normalizedValue: null, translation: null, interpretation: null,
    subjects: [{ personId: "person-1", role: "subject" }], subjectPersonIds: ["person-1"],
    references: [{ documentId: "doc-1", pageId: "page-1", passageId: null, photographId: null, zone: null, transcriptionRevisionId: null, citation: "", referenceUncertainty: "certain" }],
    eventDateInfo: null, referenceDateInfo: null, actDateInfo: null,
    collectionDateInfo: null, attestedPeriod: null,
    readingUncertainty: "certain", identificationUncertainty: "certain",
    interpretationUncertainty: "certain", comments: ""
  };
  input.collections.genealogyAssertions = [{
    id: "assertion-1", documentId: "doc-1", sourceId: "source-1",
    subjectPersonIds: ["person-1"], revisionId: "assertion-rev-1",
    version: 1, eventId: "assertion-event-1"
  }];
  input.collections.genealogyAssertionRevisions = [{
    id: "assertion-rev-1", objectId: "assertion-1", revisionNumber: 1,
    schemaVersion: 1, previousRevisionId: null, data, eventId: "assertion-event-1"
  }];
  input.collections.genealogyEvents.push({
    id: "assertion-event-1", eventType: "assertion.created", objectType: "assertion",
    objectId: "assertion-1", newVersionId: "assertion-rev-1", previousVersionId: null
  });
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.equal(archive.manifest.version, 6);
  assert.equal(archive.manifest.collections.genealogyAssertions[0].revisionId, "assertion-rev-1");
  assert.equal(archive.manifest.completeness.status, "complete");
  const corrupt = structuredClone(archive.manifest);
  corrupt.collections.genealogyAssertions[0].subjectPersonIds = [];
  const verified = await verifyBackupArchive(corrupt, archive.entries, { cryptoProvider: webcrypto });
  assert.ok(verified.errors.some(error => error.code === "ASSERTION_SUBJECT_INDEX_MISMATCH"));
});

test("le lecteur v6 conserve la compatibilité du manifeste v5 sans le déclarer enrichi", () => {
  const oldV5 = {
    format: BACKUP_FORMAT, version: 5, archiveSchemaVersion: 5,
    people: [], families: [],
    collections: { people: [], families: [], documents: [] },
    inventory: {}, assets: [], completeness: { status: "partial", warnings: [] }
  };
  const parsed = parseBackupArchiveManifestText(JSON.stringify(oldV5));
  assert.equal(parsed.version, 5);
  assert.equal(parsed.collections.genealogyAssertions, undefined);
});

test("une boucle de révisions est une incohérence explicite", async () => {
  const input = completeCollections();
  input.collections.sourceRevisions.push({ id: "source-rev-2", objectId: "source-1", previousRevisionId: "source-rev-1", data: {} });
  input.collections.sourceRevisions[0].previousRevisionId = "source-rev-2";
  const result = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  assert.ok(result.manifest.integrity.errors.some(error => error.code === "REVISION_CHAIN_CYCLE"));
});

test("l'adaptateur v4 conserve les IDs et avertit des collections absentes", async () => {
  const legacy = { format: BACKUP_FORMAT, version: 4, exportedAt: "2025-02-03T00:00:00.000Z", people: [{ id: "legacy-person", lastName: "Rossi" }], families: [], trees: [], tasks: [], documents: [{ id: "legacy-doc", backupFile: "documents/legacy-doc/acte.webp", mimeType: "image/webp" }] };
  const manifest = parseBackupArchiveManifestText(JSON.stringify(legacy));
  assert.equal(manifest.sourceProvenance, "legacy-v4");
  assert.equal(manifest.collections.people[0].id, "legacy-person");
  assert.equal(manifest.completeness.status, "partial");
  assert.ok(manifest.completeness.warnings.some(warning => warning.code === "LEGACY_V4_ADAPTED"));
  assert.ok(manifest.completeness.missingCollections.includes("genealogyEvents"));
  const upgraded = await adaptLegacyV4Archive(legacy, new Map([["documents/legacy-doc/acte.webp", bytes([4, 5])]]), { cryptoProvider: webcrypto });
  assert.equal(upgraded.assets[0].isOriginal, false);
  assert.match(upgraded.assets[0].provenance, /legacy-v4/);
  class LegacyZip {
    file(path) {
      const value = path === BACKUP_MANIFEST_PATH ? JSON.stringify(legacy) : path === "documents/legacy-doc/acte.webp" ? bytes([4, 5]) : null;
      return value == null ? null : { async: async kind => kind === "string" ? value : value };
    }
  }
  const readLegacy = await readBackupZip(new LegacyZip(), { cryptoProvider: webcrypto });
  assert.equal(readLegacy.manifest.sourceProvenance, "legacy-v4");
  assert.equal(readLegacy.manifest.assets[0].isOriginal, false);
  assert.equal(readLegacy.integrity.complete, false);
});

test("le plan de restauration est en lecture seule, exige une politique et ne restaure aucun rôle", async () => {
  const input = completeCollections();
  const { manifest } = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const partial = await createBackupArchiveManifest({ ...completeCollections(), capture: { consistent: false }, cryptoProvider: webcrypto });
  assert.throws(() => prepareBackupRestorePlan(partial.manifest), /incomplète|complete/i);
  const plan = prepareBackupRestorePlan(manifest, {
    conflictPolicy: "abort", existing: { people: ["person-1"] }, activeUserIds: ["uid-admin"], preflight: true
  });
  assert.equal(plan.preflightOnly, true);
  assert.equal(plan.writesPerformed, false);
  assert.equal(plan.blocked, true);
  assert.equal(plan.conflicts[0].policy, "abort");
  assert.equal(plan.requiresPrivilegedServerForOfficialData, true);
  assert.ok(plan.historicalAuthorUids.includes("uid-history"));
  assert.ok(!plan.operations.some(operation => operation.collection === "users"));
  assert.deepEqual(plan.operations.filter(operation => operation.collection === "documentPersonMentions").map(operation => operation.id), ["mention-1"]);
  const expectedKeyId = documentPersonMentionKeyId({
    documentId: "doc-1", personId: "person-1", role: "témoin", context: "acte"
  });
  assert.deepEqual(plan.operations.filter(operation => operation.collection === "documentPersonMentionKeys").map(operation => operation.id), [expectedKeyId]);
  assert.throws(() => prepareBackupRestorePlan(manifest, { conflictPolicy: "overwrite-everything" }), /Politique/);
  const keepPlan = prepareBackupRestorePlan(manifest, { conflictPolicy: "keep-existing", existing: { people: ["person-1"] }, activeUserIds: [] });
  const replacePlan = prepareBackupRestorePlan(manifest, { conflictPolicy: "replace-existing", existing: { people: ["person-1"] }, activeUserIds: [] });
  assert.equal(keepPlan.operations.find(item => item.id === "person-1").action, "skip");
  assert.equal(replacePlan.operations.find(item => item.id === "person-1").action, "replace");
  assert.ok(keepPlan.warnings.some(warning => warning.code === "HISTORICAL_AUTHORS_NOT_ACTIVE"));
});

test("l'adaptateur JSZip reçoit uniquement les octets et le manifeste v6", async () => {
  const input = completeCollections();
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const files = new Map();
  const zip = { file(path, value) { files.set(path, value); } };
  addBackupEntriesToZip(zip, archive);
  assert.ok(files.has(BACKUP_MANIFEST_PATH));
  assert.ok(files.has("INDEX-DOCUMENTS.csv"));
  assert.ok(files.has(archive.manifest.assets[0].archivePath));
  const writtenManifest = JSON.parse(files.get(BACKUP_MANIFEST_PATH));
  assert.equal(writtenManifest.version, 6);
  const indexDeclaration = writtenManifest.auxiliaryFiles[0];
  assert.equal(indexDeclaration.path, "INDEX-DOCUMENTS.csv");
  assert.equal(indexDeclaration.role, "human-readable-document-index");
  assert.equal(indexDeclaration.restoreData, false);
  const indexBytes = files.get("INDEX-DOCUMENTS.csv");
  assert.equal(indexDeclaration.sizeBytes, indexBytes.byteLength);
  assert.equal(indexDeclaration.sha256, await hash(indexBytes));
  assert.deepEqual([...indexBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "BOM UTF-8 pour Excel");
  const index = new TextDecoder().decode(indexBytes);
  assert.match(index, /Nom du fichier original/);
  assert.match(index, /acte\.tif/);
  assert.match(index, /assets\/doc-1\//);
});

test("l’export ZIP progressif écrit l’index déclaré avant le manifeste et attend chaque ajout", async () => {
  const input = completeCollections();
  const writes = [];
  class BinaryReader { constructor(value) { this.value = value; } }
  class TextReader { constructor(value) { this.value = value; } }
  const writer = {
    async add(path, reader) {
      await Promise.resolve();
      writes.push({ path, reader });
    },
    async close() { writes.push({ path: "CLOSE" }); }
  };
  const archive = await createBackupArchiveManifest({
    ...input, capture: { consistent: true }, cryptoProvider: webcrypto, retainEntries: false,
    onAssetEntry: async (path, value) => writer.add(path, new BinaryReader(new Blob([value])))
  });
  await addBackupArchiveFinalEntries(writer, archive, { BlobReader: BinaryReader, TextReader });
  await writer.close();
  const assetPaths = archive.manifest.assets.map(asset => asset.archivePath);
  assert.deepEqual(writes.map(item => item.path), [...assetPaths, "INDEX-DOCUMENTS.csv", BACKUP_MANIFEST_PATH, "CLOSE"]);
  assert.equal(new Set(writes.map(item => item.path)).size, writes.length, "aucune entrée ZIP n’est dupliquée");
  for (const [index, path] of assetPaths.entries()) {
    const bytes = new Uint8Array(await writes[index].reader.value.arrayBuffer());
    const asset = archive.manifest.assets[index];
    assert.equal(bytes.byteLength, asset.sizeBytes);
    assert.equal(await hash(bytes), asset.sha256, "l’original ou l’aperçu conserve son empreinte");
  }
  const indexBytes = new Uint8Array(await writes[assetPaths.length].reader.value.arrayBuffer());
  assert.equal(indexBytes.byteLength, archive.manifest.auxiliaryFiles[0].sizeBytes);
  assert.equal(await hash(indexBytes), archive.manifest.auxiliaryFiles[0].sha256);
  assert.equal(JSON.parse(writes[assetPaths.length + 1].reader.value).auxiliaryFiles[0].path, "INDEX-DOCUMENTS.csv");
  assert.equal(writes.at(-1).path, "CLOSE", "la finalisation intervient après l’index et le manifeste");
});

test("l’export ZIP progressif échoue sans écrire le manifeste si une entrée déclarée manque", async () => {
  const input = completeCollections();
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  archive.auxiliaryEntries.delete("INDEX-DOCUMENTS.csv");
  archive.entries.delete("INDEX-DOCUMENTS.csv");
  const writes = [];
  class Reader {}
  await assert.rejects(
    addBackupArchiveFinalEntries({ async add(path) { writes.push(path); } }, archive, { BlobReader: Reader, TextReader: Reader }),
    /entrée auxiliaire déclarée est absente/
  );
  assert.deepEqual(writes, [], "aucune archive incohérente n’atteint l’étape manifeste");
});

test("une archive v6 déclarant un index absent est incohérente, les anciennes v6 sans champ restent lisibles", async () => {
  const input = completeCollections();
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const missingIndexZip = new Map(archive.entries);
  missingIndexZip.delete("INDEX-DOCUMENTS.csv");
  class SyntheticZip {
    file(path) {
      if (path === BACKUP_MANIFEST_PATH) return { async: async () => JSON.stringify(archive.manifest) };
      const value = missingIndexZip.get(path);
      return value == null ? null : { async: async () => value };
    }
  }
  const invalid = await readBackupZip(new SyntheticZip(), { cryptoProvider: webcrypto });
  assert.equal(invalid.integrity.valid, false);
  assert.ok(invalid.integrity.errors.some(error => error.code === "FILE_MISSING" && error.path === "INDEX-DOCUMENTS.csv"));

  const oldV6 = structuredClone(archive.manifest);
  delete oldV6.auxiliaryFiles;
  const legacyZip = new SyntheticZip();
  legacyZip.file = path => path === BACKUP_MANIFEST_PATH
    ? { async: async () => JSON.stringify(oldV6) }
    : archive.entries.has(path) ? { async: async () => archive.entries.get(path) } : null;
  const compatible = await readBackupZip(legacyZip, { cryptoProvider: webcrypto });
  assert.equal(compatible.integrity.valid, true);
});

test("l'index explicite l’absence totale d’actif original", async () => {
  const archive = await createBackupArchiveManifest({
    collections: { people: [], families: [] },
    capture: { consistent: true },
    cryptoProvider: webcrypto
  });
  const index = new TextDecoder().decode(archive.entries.get("INDEX-DOCUMENTS.csv"));
  assert.match(index, /Aucun actif original n’est déclaré dans cette archive/);
});

test("l’index CSV conserve les accents et neutralise les cellules interprétables comme formules", async () => {
  const input = completeCollections();
  input.collections.documents[0].title = "Étoiles d’Italie";
  input.collections.documents[0].fileName = '=HYPERLINK("https://example.invalid";"ouvrir")';
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  const index = new TextDecoder().decode(archive.entries.get("INDEX-DOCUMENTS.csv"));
  assert.match(index, /Étoiles d’Italie/);
  assert.match(index, /"'=HYPERLINK\(""https:\/\/example\.invalid"";""ouvrir""\)"/,
    "le préfixe apostrophe empêche Excel d’exécuter une formule et les guillemets sont échappés");
});

test("l'assembleur ZIP utilise JSZip injecté et le lecteur vérifie son contenu", async () => {
  const input = completeCollections();
  const archive = await createBackupArchiveManifest({ ...input, capture: { consistent: true }, cryptoProvider: webcrypto });
  class FakeZip {
    files = new Map();
    file(path, value) {
      if (value === undefined) {
        const stored = this.files.get(path);
        return stored == null ? null : { async: async type => type === "string" ? stored : stored };
      }
      this.files.set(path, typeof value === "string" ? value : new Uint8Array(value));
    }
    async generateAsync() { return new Uint8Array([1]); }
  }
  const generated = await generateBackupZip(archive, FakeZip);
  assert.deepEqual([...generated], [1]);
  const zip = new FakeZip();
  addBackupEntriesToZip(zip, archive);
  const read = await readBackupZip(zip, { cryptoProvider: webcrypto });
  assert.equal(read.manifest.version, 6);
  assert.equal(read.integrity.valid, true);
  assert.equal(read.manifest.collections.documentPersonMentions[0].mentionId, "mention-1");
  assert.equal(read.manifest.collections.documentPersonMentionKeys[0].mentionId, "mention-1");
  assert.equal(read.entries.size, 2);
  assert.ok(zip.files.has("INDEX-DOCUMENTS.csv"), "l'entrée d'index supplémentaire ne perturbe pas la lecture/restauration v6");
});
