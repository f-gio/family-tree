// LOT 01-E : moteur de collecte documentaire sur émulateurs (projet fictif).
// Jamais de contact réseau avec la production : la garde anti-production
// (emulator-guard.mjs) refuse tout démarrage si l'hôte n'est pas local.
// Lancement : npm run test:collection
// (firebase emulators:exec --only firestore,auth,functions --project demo-b3b-local …)
// Fichier volontairement sans suffixe .test : il n'est PAS auto-découvert par
// `node --test` nu — il échouerait sans émulateur.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from "firebase/auth";
import {
  initializeFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs,
  setDoc, updateDoc, query, where, limit, startAfter, getFirestore, runTransaction, serverTimestamp
} from "firebase/firestore";

import { assertLocalEmulator, assertFictiveProject, EMULATOR_PROJECT_ID } from "./emulator-guard.mjs";
import { createGenealogyAssertionStore } from "../js/genealogy-assertions-firestore.js";
import { createDocumentaryAssertion } from "../js/genealogy-assertions.js";
import { createGenealogyCollaborationStore } from "../js/genealogy-collaboration-firestore.js";
import { createGenealogyFactStore } from "../js/genealogy-facts-firestore.js";
import { createDocumentCollectionStore, readExploitationState } from "../js/document-collection-store.js";
import {
  addFreeItem, addGuidedItem, collectionSummary, createDocumentCollection,
  detectCollectionDuplicates, prepareItemReconciliation, prefillItemFromContext,
  prepareCollectionRegistration, selectCollectionItems, validateCollectionSelection
} from "../js/document-collection-engine.js";
import { listCollectionTemplates } from "../js/document-collection-templates.js";
import { BACKUP_ARCHIVE_VERSION, BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, verifyBackupArchive, generateBackupZip } from "../js/backup-archive.js";
import { exportableRecord, importedDataFields } from "../js/backup-utils.js";
import JSZip from "jszip";
import { archiveSha256, sameFirestoreValue } from "../functions/src/restore-core.js";

// GARDE ANTI-PRODUCTION : échoue (rouge) si l'émulateur n'est pas démarré ou non local.
const config = assertLocalEmulator(process.env);
assertFictiveProject(EMULATOR_PROJECT_ID);

const HOST = config.host;
const PORT = config.port;
const AUTH_PORT = 9099;
const FUNCTIONS_PORT = 5001;
const ADMIN_EMAIL = "admin-collecte@test-fictif.fr";
const ADMIN_PASSWORD = "admin-collecte-123";
const MEMBER_EMAIL = "membre-collecte@test-fictif.fr";
const MEMBER_PASSWORD = "membre-collecte-123";
const DOCUMENT_ID = "document-acte-deces-fictif";

console.log(`\n  [document-collection-emulator] projectId=${EMULATOR_PROJECT_ID} functions=${process.env.FUNCTIONS_EMULATOR || "inconnu"}\n`);

/** L'émulateur Functions doit être réellement en écoute : le banc exécute la
    callable métier, jamais un substitut. */
async function assertFunctionsEmulator() {
  try {
    const response = await fetch(`http://${HOST}:${FUNCTIONS_PORT}/`, { signal: AbortSignal.timeout(3000) });
    assert.ok(response.status < 500 || response.status === 404,
      `émulateur Functions inattendu sur ${HOST}:${FUNCTIONS_PORT} : HTTP ${response.status}`);
  } catch (error) {
    throw new Error(
      `Émulateur Functions indisponible sur ${HOST}:${FUNCTIONS_PORT} : ${error.message}. `
      + "Lancer le banc avec npm run test:collection (émulateurs firestore,auth,functions)."
    );
  }
}

let app;
let auth;
let db;
let adminUid;
let memberUid;
let businessCommand;
let assertionStore;
let collaborationStore;
let factStore;
let adminStore;
let memberStore;
let restoreCommand;
let documentWriter;

async function callBusinessCommand(uid, name, payload) {
  return businessCommand.run({
    data: { name, requestId: randomUUID(), payload },
    auth: { uid, token: {} }
  });
}

function makeStore(uid, role) {
  const runAs = async (name, payload) => callBusinessCommand(uid, name, payload);
  const sdk = {
    doc, collection, query, where, limit, startAfter, getDoc, getDocs,
    runTransaction, serverTimestamp, businessCommand: runAs
  };
  return createDocumentCollectionStore({
    businessCommand: runAs,
    assertionStore: createGenealogyAssertionStore(db, sdk),
    collaborationStore: createGenealogyCollaborationStore(db, sdk),
    /* Le justificatif passe par le circuit officiel existant : tête, révision
       et événement écrits dans une transaction, sous les règles actuelles. */
    proofWriter: async proof => {
      if (role !== "admin") {
        const error = new Error("Le rattachement à un fait officiel est réservé aux administrateurs.");
        error.code = "permission-denied";
        throw error;
      }
      await createGenealogyCollaborationStore(db, sdk).createOfficial({
        type: "proof",
        id: proof.id,
        revisionId: `${proof.id}-rev`,
        eventId: `${proof.id}-event`,
        data: proof,
        reason: "Rapprochement préparé par une collecte documentaire",
        actorUid: uid
      });
      return proof;
    },
    documentWriter: async (documentId, patch) => updateDoc(doc(db, "documents", documentId), patch),
    makeId: () => randomUUID(),
    now: () => new Date().toISOString()
  });
}

before(async () => {
  await assertFunctionsEmulator();
  process.env.GCLOUD_PROJECT = EMULATOR_PROJECT_ID;
  // La callable est invoquée directement via .run() dans le processus du banc.
  // Répliquer les marqueurs d’émulateur seulement après les contrôles localhost.
  process.env.FUNCTIONS_EMULATOR = "true";
  process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${PORT}`;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${AUTH_PORT}`;
  app = initializeApp({ apiKey: "test-only-fake-api-key", projectId: EMULATOR_PROJECT_ID }, `lot01e-${Date.now()}`);
  auth = getAuth(app);
  connectAuthEmulator(auth, `http://${HOST}:${AUTH_PORT}`, { disableWarnings: true });
  db = initializeFirestore(app, { experimentalForceLongPolling: true });
  connectFirestoreEmulator(db, HOST, PORT);

  /* La callable métier réelle, chargée depuis la source du dépôt. */
  const { genealogyBusinessCommand, restoreHistoricalArchive } = await import("../functions/src/index.js");
  businessCommand = genealogyBusinessCommand;
  restoreCommand = restoreHistoricalArchive;

  /* Comptes fictifs, dans l’ordre imposé par les règles de bootstrap :
     settings/access est créé AVANT le compte administrateur, qui s’y désigne ;
     le contributeur est créé en attente puis approuvé par l’administrateur. */
  const adminCredential = await createUserWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminUid = adminCredential.user.uid;
  await setDoc(doc(db, "settings/access"), { primaryAdminUid: adminUid });
  await setDoc(doc(db, "users", adminUid), {
    email: ADMIN_EMAIL, displayName: "Admin collecte", photo: "", role: "admin", status: "approved"
  });

  await signOut(auth);
  const memberCredential = await createUserWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  memberUid = memberCredential.user.uid;
  await setDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL, displayName: "Membre collecte", photo: "", role: "member", status: "pending"
  });
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL, displayName: "Membre collecte", photo: "", role: "member", status: "approved"
  });

  const sdk = {
    doc, collection, query, where, limit, startAfter, getDoc, getDocs,
    runTransaction, serverTimestamp, businessCommand: (name, payload) => callBusinessCommand(adminUid, name, payload)
  };
  assertionStore = createGenealogyAssertionStore(db, sdk);
  collaborationStore = createGenealogyCollaborationStore(db, sdk);
  factStore = createGenealogyFactStore(db, sdk);
  documentWriter = (documentId, patch) => updateDoc(doc(db, "documents", documentId), patch);

  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminStore = makeStore(adminUid, "admin");

  /* Document fictif et personne fictive : jamais de donnée réelle. */
  await setDoc(doc(db, "documents", DOCUMENT_ID), {
    title: "Acte de décès fictif", type: "Acte de décès", notes: "Fixture LOT 01-E",
    personIds: ["person-decedent-fictive"], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", "person-decedent-fictive"), {
    firstName: "Giuseppe", lastName: "Rossi", gender: "M",
    deathDateInfo: { type: "year", year: 1912 }, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });

  /* Provenance fictive réellement existante : l’affirmation ne doit jamais
     citer une révision de transcription ou un passage qui n’existe pas. */
  await collaborationStore?.createOfficial?.({
    type: "transcription",
    id: "transcription-acte-deces-fictif",
    revisionId: "transcription-rev-1",
    eventId: "transcription-event-1",
    data: {
      transcriptionIt: "Atto di morte fittizio",
      translationFr: null,
      passages: [{ id: "passage-deces", textIt: "Atto di morte fittizio" }]
    },
    actorUid: adminUid,
    reason: "Fixture fictive LOT 01-E"
  });

  /* Un fait professionnel existant, créé par la callable (lot 01-D). */
  await factStore.create({
    id: "fact-profession-fictif", subjectId: "person-decedent-fictive", factType: "profession",
    revisionId: "fact-profession-fictif-rev-1", eventId: "fact-profession-fictif-event-1",
    data: { label: "Calzolaio", dateInfo: { type: "year", year: 1904 }, place: null, attributes: {} },
    actorUid: adminUid, reason: "Fixture LOT 01-E"
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  memberStore = makeStore(memberUid, "member");
  await signOut(auth);
});

after(async () => {
  await signOut(auth).catch(() => {});
  await deleteApp(app).catch(() => {});
});

/* ── CA19 : scénario fonctionnel de référence ─────────────────────────── */

async function qualifyAssertionRetraction() {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  const id = "information-retrait-fictive";
  const documentId = "document-retrait-fictif";
  await setDoc(doc(db, "documents", documentId), {
    title: "Document fictif pour retrait", type: "Autre", personIds: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const data = createDocumentaryAssertion({
    documentId, kind: "occupation", literalValue: "Artisan en 1912",
    subjects: [{ personId: "person-decedent-fictive" }]
  });
  await assertionStore.create({ id, revisionId: `${id}-v1`, eventId: `${id}-creation`, data });
  const payload = {
    id, expectedRevisionId: `${id}-v1`, revisionId: `${id}-v2`,
    eventId: `${id}-retrait`, reason: "Retrait fictif pour qualification"
  };
  await assert.rejects(callBusinessCommand(memberUid, "assertion.retract", payload), /administrateur/i);
  await assert.rejects(callBusinessCommand(null, "assertion.retract", payload), /Connectez-vous/i);
  await assert.rejects(assertionStore.retract({ ...payload, expectedRevisionId: "revision-inconnue" }), /révision attendue/i);
  const before = await assertionStore.getCurrent(id);
  const result = await assertionStore.retract(payload);
  assert.equal(result.version, 2);
  assert.equal((await assertionStore.retract(payload)).idempotent, true);
  const after = await assertionStore.getCurrent(id);
  assert.equal(after.head.id, id);
  assert.equal(after.head.state, "retracted");
  assert.deepEqual(after.revision.data, before.revision.data);
  assert.equal(after.head.createdBy, before.head.createdBy);
  assert.deepEqual(after.head.createdAt, before.head.createdAt);
  assert.equal(after.revision.previousRevisionId, `${id}-v1`);
  const { id: previousId, ...previousRecord } = before.revision;
  assert.deepEqual((await getDoc(doc(db, "genealogyAssertionRevisions", previousId))).data(), previousRecord);
  assert.equal((await assertionStore.listHistory(id)).items.length, 2);
  assert.equal((await getDoc(doc(db, "genealogyEvents", payload.eventId))).data().eventType, "assertion.retracted");
  await assert.rejects(assertionStore.revise({
    id, expectedRevisionId: `${id}-v2`, revisionId: `${id}-v3`, eventId: `${id}-correction`,
    data, reason: "Correction interdite après retrait"
  }), /retirée/i);
}

test("CA19 : les huit informations d’un acte de décès fictif sont préparées, enregistrées et relues", async t => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    let state = createDocumentCollection({
      documentId: DOCUMENT_ID,
      documentType: "Acte de décès",
      makeId: () => randomUUID(),
      context: {
        label: "Acte de décès fictif",
        pageId: "page-1",
        passageId: "passage-deces",
        transcriptionRevisionId: "transcription-rev-1",
        documentDateInfo: { type: "exact", value: "1912-05-01" },
        personIds: ["person-decedent-fictive"]
      }
    });

    /* 1. date de décès ; 2. profession à une date précise ; 3. filiation ;
       4. résidence ; 5. profession du déclarant ; 6. témoin non identifié —
       collecte guidée. 7. information contradictoire ; 8. information libre. */
    state = addGuidedItem(state, {
      templateKey: "death-date",
      entry: {
        subjects: [{ personId: "person-decedent-fictive", role: "subject", identification: "identified" }],
        dates: { eventDateInfo: { type: "year", year: 1912 } }
      },
      now: NOW_REF
    });
    state = addGuidedItem(state, {
      templateKey: "profession",
      entry: {
        literalValue: "Calzolaio", normalizedValue: "cordonnier",
        subjects: [{ personId: "person-decedent-fictive", role: "subject", identification: "identified" }],
        dates: { eventDateInfo: { type: "year", year: 1904 } }
      },
      now: NOW_REF
    });
    state = addGuidedItem(state, {
      templateKey: "parents",
      entry: { subjects: [{ personId: "person-decedent-fictive", role: "parent", identification: "identified" }] },
      now: NOW_REF
    });
    state = addGuidedItem(state, { templateKey: "residence", entry: { literalValue: "Borgata Valsesia" }, now: NOW_REF });
    state = addGuidedItem(state, {
      templateKey: "profession",
      entry: {
        literalValue: "Contadino",
        subjects: [{ personId: null, role: "informant", identification: "unidentified", label: "Déclarant illisible", identificationUncertainty: "illegible" }]
      },
      now: NOW_REF
    });
    state = addGuidedItem(state, {
      templateKey: "witnesses",
      entry: { subjects: [{ personId: null, role: "witness", identification: "unidentified", label: "Témoin sans nom", identificationUncertainty: "illegible" }] },
      now: NOW_REF
    });
    state = addFreeItem(state, { label: "Mention contradictoire sur l’âge", kind: "free-text", entry: { literalValue: "42 ans selon le registre, 45 ans selon l’avis", interpretation: "deux âges inconciliables" }, now: NOW_REF });
    state = addFreeItem(state, { label: "Mention historique libre", kind: "free-text", entry: { literalValue: "Il a servi dans la garde communale avant 1884" }, now: NOW_REF });

    assert.equal(state.items.length, 8, "les huit informations cohabitent dans une même collecte");
    assert.equal(state.items.filter(item => item.source === "guided").length, 6, "six informations guidées");
    assert.equal(state.items.filter(item => item.source === "free").length, 2, "deux informations libres");

    /* Préremplissage explicite du contexte sur la première information. */
    state = prefillItemFromContext(state, state.items[0].id, { now: NOW_REF });
    assert.equal(state.items[0].entry.subjects[0].personId, "person-decedent-fictive");

    state = selectCollectionItems(state, state.items.map(item => item.id), { now: NOW_REF });
    const validated = validateCollectionSelection(state, { now: NOW_REF });
    assert.equal(validated.report.checked, 8);
    assert.equal(validated.report.invalidCount, 0, "les huit informations sont valides");
    state = validated.state;

    /* Provenance individuelle : document, passage et révision de transcription. */
    for (const item of state.items) {
      assert.equal(item.assertion.documentId, DOCUMENT_ID);
      assert.equal(item.assertion.references[0].passageId, "passage-deces");
      assert.equal(item.assertion.references[0].transcriptionRevisionId, "transcription-rev-1");
    }
    /* Temporalité : la date de l’acte n’est pas la date de l’événement. */
    assert.deepEqual(state.items[0].assertion.eventDateInfo, { type: "year", year: 1912 });
    assert.deepEqual(state.items[0].assertion.actDateInfo, { type: "exact", value: "1912-05-01" });
    assert.equal(state.items[1].assertion.attestedPeriod, null, "aucune période continue fabriquée entre 1904 et 1912");
    /* Une information historique sans personne identifiée garde un index vide. */
    const freeMention = state.items[7].assertion;
    assert.deepEqual(freeMention.subjectPersonIds, [], "aucune personne imposée à la mention libre");
    /* Mentions non identifiées conservées. */
    const unidentified = state.items[5].assertion.subjects[0];
    assert.equal(unidentified.personId, null);
    assert.equal(unidentified.label, "Témoin sans nom");
    assert.deepEqual(state.items[5].assertion.subjectPersonIds, []);

    /* Enregistrement groupé par la vraie callable. */
    const registration = await adminStore.registerSelection(state, { reason: "Scénario de référence LOT 01-E" });
    assert.equal(registration.applied.filter(entry => entry.status === "registered").length, 8,
      `huit enregistrements : ${JSON.stringify(registration.state.items.map(item => item.registration?.error || item.registration))}`);
    assert.equal(registration.partial.length, 0);
    state = registration.state;

    /* Relecture : contenu, provenance et révisions. */
    const reloaded = await adminStore.readDocumentAssertions(DOCUMENT_ID);
    assert.equal(reloaded.items.length, 8, "huit affirmations relues");
    const byLabel = new Map(reloaded.items.map(item => [item.data.literalValue, item]));
    assert.ok(byLabel.get("Calzolaio"));
    assert.deepEqual(byLabel.get("Calzolaio").data.eventDateInfo, { type: "year", year: 1904 });
    assert.equal(byLabel.get("Calzolaio").data.normalizedValue, "cordonnier");
    assert.deepEqual(byLabel.get("Calzolaio").data.subjectPersonIds, ["person-decedent-fictive"]);
    const history = await assertionStore.listHistory(reloaded.items[0].id);
    assert.equal(history.items.length, 1, "une révision exacte par affirmation");
    assert.equal(history.items[0].data.documentId, DOCUMENT_ID);

    /* subjectPersonIds est CALCULÉ par le serveur, pas repris du client. */
    const filiation = reloaded.items.find(item => item.data.subjects.some(subject => subject.role === "parent"));
    assert.deepEqual(filiation.subjectPersonIds, ["person-decedent-fictive"]);

    /* Aucune modification de la généalogie officielle. */
    const personBefore = (await getDoc(doc(db, "people", "person-decedent-fictive"))).data();
    assert.deepEqual(personBefore.professions ?? [], [], "aucune profession injectée par la collecte");
    assert.deepEqual(personBefore.deathDateInfo, { type: "year", year: 1912 }, "date de décès inchangée");

    /* La détection de doublons ne touche rien. */
    const detected = detectCollectionDuplicates(state, reloaded.items.map(item => ({ id: item.id, documentId: item.documentId, data: item.data })), { now: NOW_REF });
    assert.equal(detected.state.items.length, 8, "détection non destructive");
    assert.equal(detected.report.length, 0, `aucun faux doublon dans ce scénario : ${JSON.stringify(detected.report)}`);
  } finally {
    await signOut(auth).catch(() => {});
  }
});

const NOW_REF = "2026-11-28T12:00:00.000Z";

/* ── CA11, CA10 : rapprochements facultatifs ──────────────────────────── */

test("CA11/CA10 : le rattachement d’une affirmation enregistrée crée un justificatif distinct", async t => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    const page = await assertionStore.listByDocument(DOCUMENT_ID, { pageSize: 50 });
    const occupation = [];
    for (const head of page.items) {
      const current = await assertionStore.getCurrent(head.id);
      if (current.revision.data.kind === "occupation" && current.revision.data.literalValue === "Calzolaio") {
        occupation.push({ head, revision: current.revision });
      }
    }
    assert.equal(occupation.length, 1, "la profession mentionnée en 1904 est retrouvée");
    const found = occupation[0];

    /* On reconstruit l’état minimal portant cette affirmation pour rattachement. */
    let state = createDocumentCollection({ documentId: DOCUMENT_ID, documentType: "Acte de décès", makeId: () => randomUUID() });
    state = addGuidedItem(state, {
      templateKey: "profession",
      entry: {
        literalValue: "Calzolaio",
        subjects: [{ personId: "person-decedent-fictive", role: "subject", identification: "identified" }]
      },
      selected: true,
      now: NOW_REF
    });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;
    state = {
      ...state,
      items: state.items.map(item => ({
        ...item,
        status: "registered",
        registration: { ids: { assertionId: found.head.id, revisionId: found.head.revisionId, eventId: found.head.eventId }, assertionId: found.head.id, revisionId: found.head.revisionId }
      }))
    };
    state = prepareItemReconciliation(state, state.items[0].id, {
      kind: "partial-justification", factId: "fact-profession-fictif",
      factRevisionId: "fact-profession-fictif-rev-1", relation: "supports", scope: "attribute", now: NOW_REF
    });

    /* Un contributeur ne rattache pas : refus, aucune écriture. */
    await assert.rejects(
      () => memberStore.applyItemReconciliation(state, state.items[0].id, { actorRole: "member" }),
      error => error?.code === "permission-denied"
    );
    assert.equal((await getDocs(collection(db, "genealogyProofs"))).docs.length, 0, "aucun justificatif en cas de refus");

    const applied = await adminStore.applyItemReconciliation(state, state.items[0].id, { actorRole: "admin" });
    assert.equal(applied.kind, "partial-justification");
    const proofs = await getDocs(collection(db, "genealogyProofs"));
    assert.equal(proofs.docs.length, 1, "un justificatif créé, action distincte");
    const proof = proofs.docs[0].data();
    assert.equal(proof.data.assertionId, found.head.id, "affirmation citée exactement");
    assert.equal(proof.data.assertionRevisionId, found.head.revisionId, "révision d’affirmation citée exacte");
    assert.equal(proof.data.factRevisionId, "fact-profession-fictif-rev-1", "révision de fait examinée citée");
    assert.equal(proof.data.documentId, DOCUMENT_ID);

    /* L’affirmation et le fait restent intacts. */
    const unchanged = await assertionStore.getCurrent(found.head.id);
    assert.equal(unchanged.revision.data.literalValue, "Calzolaio");
    assert.equal(unchanged.head.version, 1, "aucune révision supplémentaire");
    const factHead = (await getDoc(doc(db, "genealogyFacts", "fact-profession-fictif"))).data();
    assert.equal(factHead.version, 1, "le fait officiel n’a pas été modifié");
  } finally {
    await signOut(auth).catch(() => {});
  }
});

/* ── CA14, CA15 : autorisations et contribution ───────────────────────── */

test("CA14/CA15 : le contributeur prépare une proposition, l’enregistrement direct est refusé", async () => {
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    let state = createDocumentCollection({
      documentId: DOCUMENT_ID, documentType: "Acte de décès", makeId: () => randomUUID()
    });
    state = addGuidedItem(state, { templateKey: "age", entry: { literalValue: "42 ans" }, selected: true, now: NOW_REF });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;

    /* Préparation locale : aucune écriture serveur nécessaire. */
    assert.equal(state.items[0].status, "valid");

    /* Échec de l’enregistrement direct : refus serveur, reporté, non contourné. */
    const refused = await memberStore.registerSelection(state);
    assert.equal(refused.state.items[0].status, "deferred", "refus d’autorisation reporté sur l’information");
    assert.match(refused.state.items[0].registration.error.message, /administrateur approuvé/);
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).docs.length, 8,
      "aucune affirmation supplémentaire créée par le contributeur");

    /* La voie de contribution existante reste ouverte. */
    const submitted = await memberStore.submitContributionProposal(state, { actorUid: memberUid, actorRole: "member" });
    assert.equal(submitted.status, "pending");
    const proposals = await getDocs(query(
      collection(db, "genealogyProposals"),
      where("authorUid", "==", memberUid)
    ));
    assert.equal(proposals.docs.length, 1, "une proposition créée");
    const proposal = proposals.docs[0].data();
    assert.equal(proposal.type, "assertion");
    assert.equal(proposal.status, "pending");
    assert.equal(proposal.authorUid, memberUid);
    assert.equal(proposal.payload.items.length, 1);
    assert.ok(proposal.payload.items[0].assertion, "l’affirmation préparée est jointe à la proposition");
    assert.equal(proposal.targetId, DOCUMENT_ID);
    const proposalEvents = (await getDocs(collection(db, "genealogyEvents"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }))
      .filter(event => event.objectType === "proposal" && event.objectId === submitted.proposalId);
    assert.deepEqual(proposalEvents.map(event => event.eventType).sort(), ["proposal.created", "proposal.submitted"],
      "création et soumission conservent chacune leur événement immuable");
    assert.equal(new Set(proposalEvents.map(event => event.id)).size, 2);
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).docs.length, 8,
      "la proposition reste une contribution en attente, sans devenir une donnée officielle");
  } finally {
    await signOut(auth).catch(() => {});
  }
});

test("CA14 sécurité : un compte pending ne peut pas soumettre une proposition", async () => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL, displayName: "Membre collecte", photo: "", role: "member", status: "pending"
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    let state = createDocumentCollection({
      documentId: DOCUMENT_ID, documentType: "Acte de décès", makeId: () => randomUUID()
    });
    state = addGuidedItem(state, { templateKey: "age", entry: { literalValue: "44 ans" }, selected: true, now: NOW_REF });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;
    await assert.rejects(
      () => memberStore.submitContributionProposal(state, { actorUid: memberUid, actorRole: "member" }),
      error => /permission-denied|PERMISSION_DENIED/i.test(error?.code || "")
    );
  } finally {
    await signOut(auth).catch(() => {});
    await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
    assert.equal((await getDocs(collection(db, "genealogyProposals"))).docs.length, 1,
      "le compte pending n’a créé aucune proposition");
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).docs.length, 8,
      "le compte pending n’a créé aucune affirmation");
    await updateDoc(doc(db, "users", memberUid), {
      email: MEMBER_EMAIL, displayName: "Membre collecte", photo: "", role: "member", status: "approved"
    });
    await signOut(auth).catch(() => {});
  }
});

/* ── CA09 : concurrence et idempotence ────────────────────────────────── */

test("CA09 : deux enregistrements concurrents du même état créent une seule affirmation", async () => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    const before = (await getDocs(collection(db, "genealogyAssertions"))).docs.length;
    let state = createDocumentCollection({ documentId: DOCUMENT_ID, documentType: "Acte de décès", makeId: () => randomUUID() });
    state = addGuidedItem(state, { templateKey: "residence", entry: { literalValue: "Via Roma 1" }, selected: true, now: NOW_REF });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;

    /* Deux sessions rejouent EXACTEMENT le même état (mêmes identifiants figés). */
    const replayableState = prepareCollectionRegistration(state, { now: NOW_REF }).state;
    const [first, second] = await Promise.all([
      adminStore.registerSelection(replayableState, { reason: "Essai concurrent A" }),
      adminStore.registerSelection(replayableState, { reason: "Essai concurrent B" })
    ]);
    const statuses = [first.state.items[0].status, second.state.items[0].status];
    assert.equal(statuses.filter(status => status === "registered").length, 2,
      `les deux rejeux aboutissent : ${statuses.join(", ")}`);
    const created = first.state.items[0].registration.assertionId;
    assert.equal(second.state.items[0].registration.assertionId, created,
      "le même identifiant : aucune seconde affirmation");
    const after = (await getDocs(collection(db, "genealogyAssertions"))).docs;
    assert.equal(after.length, before + 1, "exactement une affirmation créée");
    const history = await assertionStore.listHistory(created);
    assert.equal(history.items.length, 1, "aucune révision dupliquée");
    assert.equal((await getDocs(collection(db, "genealogyEvents"))).docs
      .filter(snapshot => snapshot.data().objectId === created).length, 1, "un seul événement");
  } finally {
    await signOut(auth).catch(() => {});
  }
});

/* ── CA13, CA17 : exploitation et sauvegarde ──────────────────────────── */

test("CA13/CA17 : l’état d’exploitation est persisté, repris et conservé par la sauvegarde v6", async () => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    const documentRef = doc(db, "documents", DOCUMENT_ID);
    const initial = readExploitationState((await getDoc(documentRef)).data());
    assert.equal(initial.value, "not-started", "document sans état : non exploité, sans migration");

    await adminStore.setDocumentExploitationState(DOCUMENT_ID, { value: "in-progress", uid: adminUid });
    const started = readExploitationState((await getDoc(documentRef)).data());
    assert.equal(started.value, "in-progress");
    assert.equal(started.updatedBy, adminUid);

    await adminStore.setDocumentExploitationState(DOCUMENT_ID, { value: "exploited", uid: adminUid });
    const exploited = readExploitationState((await getDoc(documentRef)).data());
    assert.equal(exploited.value, "exploited");

    /* Reprise explicite d’un document déjà exploité. */
    await adminStore.setDocumentExploitationState(DOCUMENT_ID, { value: "in-progress", uid: adminUid });
    assert.equal(readExploitationState((await getDoc(documentRef)).data()).value, "in-progress");

    /* Les autres métadonnées du document ne sont pas touchées. */
    const document = (await getDoc(documentRef)).data();
    assert.equal(document.title, "Acte de décès fictif");
    assert.equal(document.type, "Acte de décès");
    assert.deepEqual(Object.keys(document.exploitationState).sort(), ["updatedAt", "updatedBy", "value"]);

    /* CA17 : le champ survit au cycle export/import de la sauvegarde v6. */
    const exported = exportableRecord(document);
    assert.deepEqual(exported.exploitationState, document.exploitationState, "exporté à l’identique");
    const reimported = importedDataFields({ id: DOCUMENT_ID, createdAt: null, updatedAt: null, backupFile: null, updatedBy: null, updatedByName: null, ...exported });
    assert.deepEqual(reimported.exploitationState, document.exploitationState, "réimporté à l’identique");

    /* Archive v6 de qualification, limitée aux deux collections nécessaires au
       scénario. Les autres sont explicitement marquées non capturées; le test
       n’essaie pas de lister des collections à visibilité filtrée. */
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    const capturedCollections = [
      "documents", "people", "genealogyAssertions", "genealogyAssertionRevisions",
      "transcriptionHeads", "transcriptionRevisions", "genealogyEvents"
    ];
    for (const name of capturedCollections) {
      const snapshot = await getDocs(collection(db, name));
      collections[name] = snapshot.docs.map(entry => exportableRecord({ id: entry.id, ...entry.data() }));
    }
    const collectionScopes = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [
      name, capturedCollections.includes(name) ? "all" : "not-captured-fixture"
    ]));
    const archive = await createBackupArchiveManifest({
      collections,
      collectionScopes,
      capture: { consistent: false, changeDetected: false, strategy: "test-fixture" },
      createdAt: NOW_REF
    });
    const verified = await verifyBackupArchive(archive.manifest, archive.entries);
    assert.equal(verified.valid, true, `archive v6 valide : ${JSON.stringify(verified.errors.slice(0, 3))}`);
    const archivedDocument = archive.manifest.collections.documents.find(item => item.id === DOCUMENT_ID);
    assert.equal(archivedDocument.exploitationState.value, "in-progress", "état conservé dans l’archive");
    assert.ok(archive.manifest.collections.genealogyAssertions.length >= 8, "les affirmations collectées sont archivées");
    /* F-C01 : l'intitulé libre d'une information « autre » survit à la capture
       v6 — il vit dans la révision de l'assertion, jamais dupliqué sur la tête. */
    const archivedRevisionWithLabel = archive.manifest.collections.genealogyAssertionRevisions
      .find(item => item.data?.infoLabel);
    assert.ok(
      ["Mention contradictoire sur l’âge", "Mention historique libre"].includes(archivedRevisionWithLabel?.data?.infoLabel),
      `l'intitulé libre est conservé dans l'archive v6 : ${archivedRevisionWithLabel?.data?.infoLabel}`);
    assert.equal(
      archive.manifest.collections.genealogyAssertions.some(head => "infoLabel" in head),
      false, "la tête ne duplique pas l'intitulé");
    assert.equal(listCollectionTemplates().length, 6, "registre de modèles inchangé par la persistance");
  } finally {
    await signOut(auth).catch(() => {});
  }
});

/* ── G07 : qualification réelle de la sauvegarde et restauration v6 ─────── */

function callRestore(uid, data) {
  /* L'autorisation de restauration exige un e-mail vérifié inscrit dans
     RESTORE_OPERATOR_EMAILS (allowlist explicite) : le banc configure
     cette autorisation locale de façon déterministe. */
  process.env.RESTORE_OPERATOR_EMAILS = ADMIN_EMAIL;
  return restoreCommand.run({
    data,
    auth: { uid, token: { email: ADMIN_EMAIL, email_verified: true } }
  });
}

function bytesToBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

test("G07 : export, prévalidation, restauration locale et non-écrasement du corpus v6", async () => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    /* 1. Export depuis l'état réel de l'application (toutes les collections
       visibles par l'administrateur). Les collections non lisibles sont
       exclues avec leur périmètre documenté (aucune lecture forcée). */
    const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
    const collectionScopes = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "not-captured-fixture"]));
    for (const name of BACKUP_COLLECTION_NAMES) {
      try {
        const snapshot = await getDocs(collection(db, name));
        collections[name] = snapshot.docs.map(entry => exportableRecord({ id: entry.id, ...entry.data() }));
        collectionScopes[name] = "all";
      } catch {
        /* Périmètre réellement exclu : signalé dans le manifeste. */
      }
    }
    const archive = await createBackupArchiveManifest({
      collections, collectionScopes,
      capture: { consistent: true, changeDetected: false, strategy: "test-fixture" },
      createdAt: NOW_REF
    });

    /* 2. Prévalidation locale de l'archive. */
    const verified = await verifyBackupArchive(archive.manifest, archive.entries);
    assert.equal(verified.valid, true, `archive v6 valide : ${JSON.stringify(verified.errors.slice(0, 3))}`);
    const revisionsWithLabel = archive.manifest.collections.genealogyAssertionRevisions
      .filter(item => item.data?.infoLabel);
    assert.ok(revisionsWithLabel.length >= 1, "l’intitulé libre est présent dans les révisions exportées");

    /* 3. Transport ZIP local et prévalidation serveur (preflight). */
    const zipBytes = await generateBackupZip(archive, JSZip);
    const archiveBase64 = bytesToBase64(zipBytes);
    const preflight = await callRestore(adminUid, { action: "preflight", archiveBase64 });
    assert.equal(preflight.archiveVersion, BACKUP_ARCHIVE_VERSION ??6, "version v6 reconnue");
    assert.equal(preflight.archiveSha256, archiveSha256(zipBytes), "SHA-256 du transport calculé de façon identique");
    assert.ok(preflight.objectCount > 0, "le plan contient des objets");
    assert.ok(preflight.phases.length > 0, "les phases de restauration sont planifiées");

    /* 4. Restauration effective vers la destination locale (émulateur). */
    const before = {
      person: (await getDoc(doc(db, "people", "person-decedent-fictive"))).data(),
      document: (await getDoc(doc(db, "documents", DOCUMENT_ID))).data()
    };
    const executed = await callRestore(adminUid, {
      action: "execute", operationId: preflight.operationId,
      confirmationToken: preflight.confirmationToken, archiveBase64, confirmed: true
    });
    assert.equal(executed.status, "succeeded", `restauration exécutée : ${JSON.stringify(executed)}`);
    assert.ok(executed.restoredCount >= preflight.objectCount * 0.9,
      `objets restaurés et vérifiés (${executed.restoredCount}/${preflight.objectCount})`);

    /* 5. Comparaison des objets champ par champ (aucun écrasement). */
    const afterPerson = (await getDoc(doc(db, "people", "person-decedent-fictive"))).data();
    const afterDocument = (await getDoc(doc(db, "documents", DOCUMENT_ID))).data();
    assert.equal(sameFirestoreValue(before.person, afterPerson), true, "la personne restaurée est strictement identique");
    assert.equal(sameFirestoreValue(before.document, afterDocument), true, "le document restauré est strictement identique");
    const assertionHeads = (await getDocs(collection(db, "genealogyAssertions"))).docs;
    assert.ok(assertionHeads.length >= 1, "les affirmations existent après restauration");
    const revisionWithLabel = (await getDocs(collection(db, "genealogyAssertionRevisions"))).docs
      .find(entry => entry.data().data?.infoLabel);
    assert.ok(revisionWithLabel, "l’intitulé libre survive à la restauration");
    assert.equal(typeof revisionWithLabel.data().data.infoLabel, "string");

    /* 6. Rejeu (reprise) : le même corpus se restaure à nouveau sans perte. */
    const replay = await callRestore(adminUid, { action: "preflight", archiveBase64 });
    const replayExecuted = await callRestore(adminUid, {
      action: "execute", operationId: replay.operationId,
      confirmationToken: replay.confirmationToken, archiveBase64, confirmed: true
    });
    assert.equal(replayExecuted.status, "succeeded", "reprise sans écrasement possible");
    assert.equal(sameFirestoreValue(before.person, (await getDoc(doc(db, "people", "person-decedent-fictive"))).data()), true);

    /* 7. Collision : un objet hors archive empêche toute restauration
       (déjà refusée à la prévalidation). */
    await setDoc(doc(db, "people", "person-collision-g07"), {
      firstName: "Hors", lastName: "Archive", gender: "F",
      partnerIds: [], childIds: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    await assert.rejects(
      async () => {
        const collisionPlan = await callRestore(adminUid, { action: "preflight", archiveBase64 });
        return callRestore(adminUid, {
          action: "execute", operationId: collisionPlan.operationId,
          confirmationToken: collisionPlan.confirmationToken, archiveBase64, confirmed: true
        });
      },
      error => /collision|Destination non vide/i.test(error.message || String(error)),
      "un objet hors archive bloque la restauration (aucun écrasement)"
    );
    const untouched = (await getDoc(doc(db, "people", "person-collision-g07"))).data();
    assert.equal(untouched.firstName, "Hors", "l’objet hors archive n’est ni modifié ni supprimé");
  } finally {
    await signOut(auth).catch(() => {});
  }
});


/* ── Finalisation LOT 01-F : persistance réelle des intitulés libres ────── */

const MILITARY_DOC_ID = "document-dossier-militaire-fictif";

test("FINALISATION F-C01 : les intitulés libres survivent à l’enregistrement, à la proposition, à la validation et à la révision", async t => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    /* Fixtures : dossier militaire fictif, deux personnes fictives. */
    await setDoc(doc(db, "documents", MILITARY_DOC_ID), {
      title: "Dossier militaire fictif de Carlo Bianchi", type: "Registre matricule",
      personIds: ["person-militaire-fictive"], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    await setDoc(doc(db, "people", "person-militaire-fictive"), {
      firstName: "Carlo", lastName: "Bianchi", gender: "M",
      birthDateInfo: { type: "year", year: 1898 }, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    await setDoc(doc(db, "people", "person-camarade-fictive"), {
      firstName: "Luigi", lastName: "Verdi", gender: "M",
      birthDateInfo: { type: "year", year: 1899 }, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });

    /* ── Scénario A : collecte mixte, intitulés libres compris ───────────── */
    let state = createDocumentCollection({
      documentId: MILITARY_DOC_ID, documentType: "Registre matricule",
      context: { personIds: ["person-militaire-fictive"], documentDateInfo: { type: "year", year: 1925 } }
    });
    state = addGuidedItem(state, { templateKey: "rank", entry: { literalValue: "Soldato", normalizedValue: "soldat", subjects: [{ personId: "person-militaire-fictive", role: "subject", identification: "identified" }] }, selected: true, now: NOW_REF });
    state = addGuidedItem(state, { templateKey: "taille", entry: { literalValue: "m 1,72" }, selected: true, now: NOW_REF });
    state = addGuidedItem(state, { templateKey: "eye-color", entry: { literalValue: "occhi castani", normalizedValue: "Marron" }, selected: true, now: NOW_REF });
    state = addFreeItem(state, { label: "Forme du visage", kind: "free-text", entry: { literalValue: "Ovale" }, selected: true, now: NOW_REF });
    state = addFreeItem(state, { label: "Niveau d’instruction", kind: "free-text", entry: { literalValue: "Sait lire et écrire" }, selected: true, now: NOW_REF });
    state = addFreeItem(state, { label: "Camarade d’unité", kind: "relationship", entry: { subjects: [
      { personId: "person-camarade-fictive", role: "mentioned", identification: "identified" },
      { personId: null, role: "witness", identification: "unidentified", label: "Témoin illisible", identificationUncertainty: "illegible" }
    ] }, selected: true, now: NOW_REF });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;
    assert.equal(state.items.filter(item => item.status === "valid").length, 6, "les six informations sont validées");

    const registration = await adminStore.registerSelection(state, { reason: "Relevé du dossier militaire fictif" });
    assert.ok(registration.applied.every(item => item.status === "registered"),
      `enregistrement complet : ${JSON.stringify(registration.applied.filter(item => item.status !== "registered"))}`);

    /* Relecture : intitulés, mention originale et normalisation distinctes. */
    const read = await adminStore.readDocumentAssertions(MILITARY_DOC_ID, { pageSize: 50 });
    const byLabel = new Map(read.items.map(item => [item.data.infoLabel || `kind:${item.data.kind}`, item.data]));
    const face = byLabel.get("Forme du visage");
    assert.equal(face?.literalValue, "Ovale", "l’intitulé libre et sa valeur sont conservés");
    const eyes = byLabel.get("Couleur des yeux");
    assert.equal(eyes?.literalValue, "occhi castani", "la mention originale ne cède pas à la normalisation");
    assert.equal(eyes?.normalizedValue, "Marron", "la normalisation explicitement renseignée est conservée");
    assert.equal(eyes?.infoLabel, "Couleur des yeux", "l’intitulé de la suggestion à type générique est conservé");
    assert.equal(byLabel.get("kind:occupation")?.infoLabel ?? null, null,
      "une suggestion dont le type suffit (grade) ne duplique pas d’intitulé");
    const comrades = read.items.find(item => item.data.infoLabel === "Camarade d’unité");
    assert.deepEqual(comrades?.data?.subjectPersonIds, ["person-camarade-fictive"],
      "l’autre personne reste indexée");
    assert.ok(comrades?.data?.subjects.some(subject => subject.personId === null && subject.label === "Témoin illisible"),
      "la mention non identifiée est conservée");
    const height = byLabel.get("Taille");
    assert.equal(height?.literalValue, "m 1,72", "la taille libre reste une valeur libre, sans catalogue");

    /* ── Scénario G : le membre soumet, l’intitulé traverse la proposition ── */
    await signOut(auth);
    await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
    let memberState = createDocumentCollection({
      documentId: MILITARY_DOC_ID, documentType: "Registre matricule",
      context: { personIds: ["person-militaire-fictive"] }
    });
    memberState = addFreeItem(memberState, { label: "Blessure déclarée", kind: "free-text", entry: { literalValue: "Plaie à la jambe gauche, 1927" }, selected: true, now: NOW_REF });
    memberState = validateCollectionSelection(memberState, { now: NOW_REF }).state;
    const submitted = await memberStore.submitContributionProposal(memberState, { actorUid: memberUid, actorRole: "member" });
    assert.equal(submitted.status, "pending");
    const proposalSnap = await getDoc(doc(db, "genealogyProposals", submitted.proposalId));
    const proposalItem = proposalSnap.data().payload.items[0];
    assert.equal(proposalItem.assertion.infoLabel, "Blessure déclarée", "l’intitulé libre voyage dans la proposition");

    await signOut(auth);
    await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
    await collaborationStore.decideProposal({
      proposalId: submitted.proposalId, decision: "accepted", reason: "Relevé vérifié sur le dossier fictif",
      eventId: "finalisation-decision-event", notificationId: "finalisation-decision-notification", actorUid: adminUid
    });
    /* Après validation autorisée, l’assertion est créée via la commande métier :
       l’intitulé passe la validation serveur. */
    const memberRegistration = await adminStore.registerSelection(memberState, { reason: "Intégration après validation de la proposition" });
    assert.ok(memberRegistration.applied.every(item => item.status === "registered"),
      `intégration après validation : ${JSON.stringify(memberRegistration.applied.filter(item => item.status !== "registered"))}`);
    const integrated = await adminStore.readDocumentAssertions(MILITARY_DOC_ID, { pageSize: 50 });
    const integratedLabel = integrated.items.find(item => item.data.infoLabel === "Blessure déclarée");
    assert.equal(integratedLabel?.data?.literalValue, "Plaie à la jambe gauche, 1927",
      "l’intitulé libre soumis par le membre est conservé dans l’assertion validée");

    /* ── Scénario H : versionnement de l’intitulé ─────────────────────────── */
    const head = integrated.items.find(item => item.data.infoLabel === "Forme du visage");
    const current = await assertionStore.getCurrent(head.id);
    const nextRevisionId = `${head.revisionId}-rev2`;
    const nextEventId = `${head.id}-finalisation-event-2`;
    await assertionStore.revise({
      id: head.id, expectedRevisionId: head.revisionId, revisionId: nextRevisionId, eventId: nextEventId,
      data: { ...current.revision.data, infoLabel: "Forme du visage (corrigée)" },
      actorUid: adminUid, reason: "Intitulé précisé après relecture du dossier"
    });
    const revised = await assertionStore.getCurrent(head.id);
    assert.equal(revised.revision.data.infoLabel, "Forme du visage (corrigée)", "la révision courante porte l’intitulé corrigé");
    const history = await assertionStore.listHistory(head.id);
    assert.equal(history.items.length, 2, "les deux révisions coexistent");
    assert.equal(history.items.find(item => item.revisionNumber === 1)?.data?.infoLabel, "Forme du visage",
      "la révision précédente conserve l’intitulé d’origine");
  } finally {
    await signOut(auth).catch(() => {});
  }
});


/* ── G01 : intégrité des rapprochements avec persistance réelle ─────────── */

test("G01 : les rapprochements incompatibles sont refusés avant écriture, les compatibles persistés avec leurs références", async () => {
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    /* Une affirmation RÉELLEMENT enregistrée (les Rules exigent que la
       révision citée existe) : la collecte passe par la callable. */
    let state = createDocumentCollection({
      documentId: DOCUMENT_ID, documentType: "Acte de décès",
      context: { personIds: ["person-decedent-fictive"] }
    });
    state = addGuidedItem(state, {
      templateKey: "profession",
      entry: { literalValue: "muratore", normalizedValue: "maçon", subjects: [{ personId: "person-decedent-fictive", role: "subject", identification: "identified" }] },
      selected: true, now: NOW_REF
    });
    state = validateCollectionSelection(state, { now: NOW_REF }).state;
    const registered = await adminStore.registerSelection(state, { reason: "Relevé du dossier fictif (G01)" });
    assert.ok(registered.applied.every(item => item.status === "registered"),
      `enregistrement : ${JSON.stringify(registered.applied.filter(item => item.status !== "registered"))}`);
    const read = await adminStore.readDocumentAssertions(DOCUMENT_ID, { pageSize: 50 });
    const assertionHead = read.items.find(item => item.data.literalValue === "muratore");
    assert.ok(assertionHead, "l’affirmation relue existe côté serveur");
    /* L’identifiant vit sur la tête, le contenu dans la révision. */
    const assertion = { id: assertionHead.id, ...assertionHead.data };

    /* Refus structurel : une profession ne confirme pas un sexe/genre. */
    await assert.rejects(
      () => adminStore.reconcileRegisteredAssertion({
        assertion, assertionRevisionId: assertionHead.revisionId,
        factId: "fact~person.r1~person-decedent-fictive~person.gender", factType: "person.gender",
        factOwnerPersonId: "person-decedent-fictive", relation: "supports", scope: "whole-fact"
      }),
      /pas compatible avec la nature/
    );
    /* Refus de sujet : le fait concerne une personne hors des sujets. */
    await assert.rejects(
      () => adminStore.reconcileRegisteredAssertion({
        assertion, assertionRevisionId: assertionHead.revisionId,
        factId: "fact~person.r1~person-absente~person.profession.label", factType: "person.profession.label",
        factOwnerPersonId: "person-absente", relation: "supports", scope: "whole-fact"
      }),
      /absente des sujets/
    );
    const before = await getDocs(collection(db, "genealogyProofs"));
    assert.equal(before.docs.some(docSnap => docSnap.data().data?.assertionId === assertionHead.id), false,
      "aucune preuve lors des refus");

    /* Rapprochement compatible : la preuve persiste avec ses références. */
    const applied = await adminStore.reconcileRegisteredAssertion({
      assertion, assertionRevisionId: assertionHead.revisionId,
      factId: "fact~person.r1~person-decedent-fictive~person.profession.label", factType: "person.profession.label",
      factOwnerPersonId: "person-decedent-fictive", relation: "supports", scope: "whole-fact",
      reason: "Profession relevée sur l’acte fictif"
    });
    const stored = await getDoc(doc(db, "genealogyProofs", applied.proof.id));
    assert.equal(stored.exists(), true, "le justificatif est persisté");
    const proofData = stored.data().data;
    assert.equal(proofData.assertionId, assertionHead.id, "identifiant de l’affirmation conservé");
    assert.equal(proofData.assertionRevisionId, assertionHead.revisionId, "révision exacte citée");
    assert.equal(proofData.documentId, DOCUMENT_ID, "provenance conservée");
    assert.deepEqual(proofData.personIds, ["person-decedent-fictive"], "sujets conservés");
    assert.equal(proofData.relation, "supports");
    assert.equal(proofData.citation.textIt, "muratore", "mention originale conservée");
    const revisions = await getDocs(collection(db, "genealogyProofRevisions"));
    assert.ok(revisions.docs.some(docSnap => docSnap.data().objectId === applied.proof.id),
      "la révision du justificatif existe");
    const events = await getDocs(collection(db, "genealogyEvents"));
    assert.ok(events.docs.some(docSnap => docSnap.data().objectId === applied.proof.id),
      "l’événement officiel journalise le rapprochement");
    /* L’affirmation d’origine est intacte (identifiants, révision, sujets). */
    const unchanged = await adminStore.readDocumentAssertions(DOCUMENT_ID, { pageSize: 50 });
    const reread = unchanged.items.find(item => item.id === assertionHead.id);
    assert.equal(reread.revisionId, assertionHead.revisionId, "la révision de l’affirmation n’a pas bougé");
    assert.deepEqual(reread.data.subjectPersonIds, ["person-decedent-fictive"], "sujets intacts");
  } finally {
    await signOut(auth).catch(() => {});
  }
});

test("Retrait logique : droits, concurrence, idempotence, dépendances et références historiques", async () => {
  await qualifyAssertionRetraction();
  const proofs = await getDocs(collection(db, "genealogyProofs"));
  const proofSnapshot = proofs.docs.find(snapshot => snapshot.data().data?.assertionId && snapshot.data().data?.factRevisionId);
  assert.ok(proofSnapshot, "un justificatif connecté avec référence exacte existe");
  const proof = { id: proofSnapshot.id, ...proofSnapshot.data() };
  const current = await assertionStore.getCurrent(proof.data.assertionId);
  const conclusionId = "conclusion-dependance-fictive";
  await collaborationStore.createOfficial({
    type: "conclusion", id: conclusionId,
    revisionId: "conclusion-dependance-fictive-v1", eventId: "conclusion-dependance-fictive-event",
    actorUid: adminUid, reason: "Conclusion fictive pour qualifier le blocage",
    data: {
      conclusionId, factId: proof.data.factId, factType: proof.data.factType,
      subject: { kind: "person", id: proof.data.personIds[0] },
      status: "established", retainedValue: "Valeur issue de l’information citée",
      justification: "Référence de test", factRevisionId: proof.data.factRevisionId,
      examinedProofIds: [proof.id], examinedProofRevisions: [{
        proofId: proof.id, revisionId: proof.revisionId
      }],
      examinedAssertionIds: [current.head.id],
      examinedAssertionRevisions: [{
        assertionId: current.head.id, revisionId: current.head.revisionId
      }],
      decisiveProofIds: [proof.id], contradictoryProofIds: [], excludedProofs: []
    }
  });
  await assert.rejects(assertionStore.retract({
    id: current.head.id, expectedRevisionId: current.head.revisionId,
    revisionId: "retrait-dependance-interdit", eventId: "retrait-dependance-evenement",
    reason: "Vérification du blocage d’un justificatif dépendant"
  }), /Retrait bloqué.*1 justificatif.*1 conclusion/);
  assert.equal((await assertionStore.getCurrent(current.head.id)).head.revisionId, current.head.revisionId);
  assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", "retrait-dependance-interdit"))).exists(), false);
  await assert.rejects(collaborationStore.createOfficial({
    type: "proof", id: "justificatif-retrait-interdit",
    revisionId: "justificatif-retrait-interdit-v1", eventId: "justificatif-retrait-interdit-evenement",
    data: { ...proof.data, assertionId: "information-retrait-fictive",
      assertionRevisionId: "information-retrait-fictive-v1", documentId: "document-retrait-fictif" },
    actorUid: adminUid, reason: "Tentative de rattachement à une information retirée"
  }), error => error.code === "permission-denied");
  assert.equal((await getDoc(doc(db, "genealogyProofs", "justificatif-retrait-interdit"))).exists(), false);
});
