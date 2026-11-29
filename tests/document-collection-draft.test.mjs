import assert from "node:assert/strict";
import test from "node:test";

import {
  DOCUMENT_COLLECTION_DRAFT_VERSION,
  buildCollectionDraftRecord,
  collectionDraftStorageKey,
  collectionDraftWriteBlockReason,
  parseCollectionDraftRecord,
  readCollectionDraft,
  removeCollectionDraft,
  serializeCollectionDraftRecord,
  writeCollectionDraft
} from "../js/document-collection-draft.js";
import {
  addGuidedItem,
  createDocumentCollection,
  prepareCollectionRegistration,
  selectCollectionItems,
  validateCollectionSelection
} from "../js/document-collection-engine.js";

const NOW = "2026-11-28T10:15:00.000Z";
const makeIdFactory = () => {
  let index = 0;
  return () => `id-${++index}`;
};

function seededCollection() {
  let state = createDocumentCollection({
    documentId: "doc-death-001", documentType: "Acte de décès", makeId: makeIdFactory(), now: NOW
  });
  state = addGuidedItem(state, { templateKey: "profession", entry: { literalValue: "Calzolaio" }, selected: true, now: NOW });
  state = validateCollectionSelection(state, { now: NOW }).state;
  state = prepareCollectionRegistration(state, { now: NOW, makeId: makeIdFactory() }).state;
  return state;
}

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    snapshot: () => Object.fromEntries(data)
  };
}

test("la clé de brouillon est cloisonnée par propriétaire, document et collecte", () => {
  assert.equal(
    collectionDraftStorageKey("doc-1", "col-1"),
    "familyTreeDocumentCollectionDraft:doc-1|col-1"
  );
  assert.equal(
    collectionDraftStorageKey("doc-1", "col-1", "uid-a"),
    `familyTreeDocumentCollectionDraft:${encodeURIComponent("uid-a")}|doc-1|col-1`
  );
  assert.throws(() => collectionDraftStorageKey("", "col-1"), /documentId/);
  assert.throws(() => collectionDraftStorageKey("doc-1", ""), /collectionId/);
  /* Un brouillon d’un autre compte n’est ni lu ni écrasé. */
  const storage = memoryStorage();
  const state = seededCollection();
  writeCollectionDraft(storage, state.documentId, state.collectionId, buildCollectionDraftRecord(state, NOW), "uid-a");
  assert.equal(readCollectionDraft(storage, state.documentId, state.collectionId, "uid-b"), null,
    "aucun accès au brouillon d’un autre propriétaire");
  assert.ok(readCollectionDraft(storage, state.documentId, state.collectionId, "uid-a").record);
});

test("CA09 : une collecte interrompue est relue à l’identique et réinsérée sans doublon technique", () => {
  const storage = memoryStorage();
  const state = seededCollection();
  const record = buildCollectionDraftRecord(state, NOW);
  assert.equal(record.v, DOCUMENT_COLLECTION_DRAFT_VERSION);
  assert.equal(record.savedAt, NOW);
  assert.equal(record.snapshot.collectionId, state.collectionId);

  writeCollectionDraft(storage, state.documentId, state.collectionId, record);
  const stored = readCollectionDraft(storage, state.documentId, state.collectionId);
  assert.ok(stored.record, "brouillon relu");
  assert.deepEqual(stored.record.snapshot, state, "reprise fidèle : saisies, sélection, validation et identifiants figés");

  /* Reprise puis nouvel essai : les identifiants sont toujours les mêmes. */
  const resumed = stored.record.snapshot;
  const replay = prepareCollectionRegistration(resumed, { now: NOW, makeId: makeIdFactory() });
  assert.deepEqual(replay.payloads, prepareCollectionRegistration(state, { now: NOW, makeId: makeIdFactory() }).payloads,
    "la reprise ne change pas les commandes à envoyer : aucun doublon technique possible");
  assert.equal(replay.state.items[0].registration.ids.assertionId, state.items[0].registration.ids.assertionId);
});

test("l’écriture n’écrase jamais une version plus récente et la lecture ne supprime rien", () => {
  const storage = memoryStorage();
  const state = seededCollection();
  const baseline = NOW;
  writeCollectionDraft(storage, state.documentId, state.collectionId, buildCollectionDraftRecord(state, baseline));

  assert.equal(collectionDraftWriteBlockReason(storage, state.documentId, state.collectionId, baseline), null,
    "écriture autorisée avec la même référence");
  assert.equal(
    collectionDraftWriteBlockReason(storage, state.documentId, state.collectionId, "2026-11-28T09:00:00.000Z"),
    "newer", "une version plus récente (autre onglet) interdit l’écrasement"
  );
  assert.equal(
    collectionDraftWriteBlockReason(storage, state.documentId, state.collectionId, ""),
    "unknown-baseline", "aucune référence connue : réécriture refusée"
  );

  /* Un contenu corrompu n’est jamais interprété ni détruit. */
  const key = collectionDraftStorageKey(state.documentId, state.collectionId);
  storage.setItem(key, "{corrompu");
  const broken = readCollectionDraft(storage, state.documentId, state.collectionId);
  assert.equal(broken.record, null, "enregistrement illisible signalé");
  assert.equal(broken.raw, "{corrompu", "le contenu brut est conservé tel quel");
  assert.equal(collectionDraftWriteBlockReason(storage, state.documentId, state.collectionId, baseline), "unreadable");
  assert.equal(storage.getItem(key), "{corrompu", "aucune suppression automatique");

  /* Un enregistrement d’une autre version ou d’une autre collecte est rejeté. */
  const foreign = JSON.parse(serializeCollectionDraftRecord(buildCollectionDraftRecord(state, NOW)));
  assert.equal(parseCollectionDraftRecord(JSON.stringify({ ...foreign, v: 999 }), {
    documentId: state.documentId, collectionId: state.collectionId
  }), null, "version inconnue refusée");
  assert.equal(parseCollectionDraftRecord(JSON.stringify({ ...foreign, collectionId: "autre-collecte" }), {
    documentId: state.documentId, collectionId: state.collectionId
  }), null, "collecte étrangère refusée");
  assert.equal(parseCollectionDraftRecord(JSON.stringify({
    ...foreign, snapshot: { ...foreign.snapshot, items: "pas-une-liste" }
  }), { documentId: state.documentId, collectionId: state.collectionId }), null, "snapshot corrompu refusé");

  /* Le retrait reste possible, mais uniquement explicitement. */
  removeCollectionDraft(storage, state.documentId, state.collectionId);
  assert.equal(readCollectionDraft(storage, state.documentId, state.collectionId), null);
});

test("les sélecteurs de sélection et de validation restent utilisables après reprise", () => {
  const state = seededCollection();
  const resumed = parseCollectionDraftRecord(
    JSON.stringify(buildCollectionDraftRecord(state, NOW)),
    { documentId: state.documentId, collectionId: state.collectionId }
  ).snapshot;
  const deselected = selectCollectionItems(resumed, [resumed.items[0].id], { now: NOW });
  assert.equal(deselected.items[0].selected, true);
  const revalidated = validateCollectionSelection(deselected, { now: NOW });
  assert.equal(revalidated.report.validCount, 1, "validation rejouable après reprise");
  assert.equal(revalidated.state.items[0].status, "valid");
});
