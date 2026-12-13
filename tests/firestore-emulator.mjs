// Suite d'intégration Firestore via l'émulateur local (jamais de contact réseau avec la production).
// Lancement : npm run test:firestore (firebase emulators:exec --only firestore,auth node --test tests/firestore-emulator.mjs)
// La garde anti-production (emulator-guard.mjs) refuse tout démarrage si FIRESTORE_EMULATOR_HOST n'est pas un hôte local.
// Fichier volontairement sans suffixe .test : il n'est PAS auto-découvert par `node --test` nu — il échouerait sans émulateur.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deleteApp, initializeApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { initializeFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, deleteField, writeBatch, runTransaction, query, where, limit, startAfter, Bytes, serverTimestamp } from "firebase/firestore";
import { FILE_CHUNK_BYTES, splitBytesIntoChunks, concatByteArrays, documentChunkId, sliceIntoBatches, importedDataFields } from "../js/backup-utils.js";
import { prepareMultipleTreeTransferPlan } from "../js/tree-model.js";
import { createGenealogyCollaborationStore as createCollaborationStore } from "../js/genealogy-collaboration-firestore.js";
import { createGenealogyAssertionStore as createAssertionStore } from "../js/genealogy-assertions-firestore.js";
import { createGenealogyFactStore as createFactStore } from "../js/genealogy-facts-firestore.js";
import { createDocumentPersonMentionStore } from "../js/document-person-mentions-firestore.js";
import { createDocumentPersonMentionEvent, documentPersonMentionKeyId } from "../js/document-person-mentions.js";
import { mergeProfessionViews } from "../js/genealogy-facts.js";
import { createGenealogyProof, transitionProofStatus, detachProofFromFact } from "../js/genealogy-proofs.js";
import { createProposalDraft } from "../js/genealogy-collaboration.js";
import { createConclusionRevision } from "../js/fact-conclusions.js";
import { assertLocalEmulator, assertFictiveProject, EMULATOR_PROJECT_ID } from "./emulator-guard.mjs";

// GARDE ANTI-PRODUCTION : échoue (rouge) si l'émulateur n'est pas démarré ou non local.
const config = assertLocalEmulator(process.env);
assertFictiveProject(EMULATOR_PROJECT_ID);

const EMULATOR_PORT = config.port;
const AUTH_PORT = 9099;
const HOST = config.host;

const ADMIN_EMAIL = "admin-emulator@test-fictif.fr";
const ADMIN_PASSWORD = "admin-fictif-123";
const MEMBER_EMAIL = "membre-emulator@test-fictif.fr";
const MEMBER_PASSWORD = "membre-fictif-123";

console.log(`\n  [firestore-emulator] projectId=${EMULATOR_PROJECT_ID} FIRESTORE_EMULATOR_HOST=${process.env.FIRESTORE_EMULATOR_HOST} hôte=${HOST}:${EMULATOR_PORT}\n`);

let app;
let auth;
let db;
let adminUid;
let memberUid;
let genealogyBusinessCallable;

async function invokeBusinessCommand(name, payload) {
  if (!genealogyBusinessCallable) throw new Error("La callable métier n’a pas été initialisée pour l’émulateur.");
  return genealogyBusinessCallable.run({
    data: { name, requestId: `test-${randomUUID()}`, payload },
    auth: { uid: auth.currentUser?.uid || null, token: {} }
  });
}

function createGenealogyCollaborationStore(database, sdk) {
  return createCollaborationStore(database, { ...sdk, businessCommand: invokeBusinessCommand });
}
function createGenealogyAssertionStore(database, sdk) {
  return createAssertionStore(database, { ...sdk, businessCommand: invokeBusinessCommand });
}
function createGenealogyFactStore(database, sdk) {
  return createFactStore(database, { ...sdk, businessCommand: invokeBusinessCommand });
}
function stableTestValue(value) {
  if (Array.isArray(value)) return `[${value.map(stableTestValue).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableTestValue(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}
// Vrai si les règles chargées exigent un caractère significatif dans le
// texte italien officiel (référence firestore.rules publiée) ; faux pour un
// ancien fichier qui n'exigerait que size() > 0.
let transcriptionRulesRejectWhitespaceOnly = false;

function signIn(uid, email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

async function signOutAll() {
  try { await signOut(auth); } catch { /* aucune session */ }
}

async function expectDenied(promise) {
  await assert.rejects(promise, (error) => {
    assert.match(error.code || "", /permission-denied|PERMISSION_DENIED|aborted|unavailable|invalid-argument/i, `Code inattendu : ${error.code} — ${error.message}`);
    return true;
  });
}

async function expectPermissionDenied(promise) {
  await assert.rejects(promise, error => {
    assert.match(error.code || "", /permission-denied|PERMISSION_DENIED/i, `Refus Firestore attendu, reçu : ${error.code} — ${error.message}`);
    return true;
  });
}

async function expectR04Denied(promise, scenario) {
  await assert.rejects(promise, error => {
    assert.match(error.code || "", /permission-denied|PERMISSION_DENIED/i,
      `${scenario} : refus Firestore attendu, reçu ${error.code} — ${error.message}`);
    assert.doesNotMatch(error.message || "", /maximum of 1000 expressions to evaluate has been reached/i,
      `${scenario} : le plafond d’expressions ne constitue pas une preuve de sécurité`);
    return true;
  });
}

// Nettoyage réservé au banc : l'API owner bypass les Rules dans l'émulateur
// uniquement. La garde d'initialisation impose un hôte local et un projectId
// fictif; ce helper ne doit jamais être réutilisé par l'application.
async function deleteEmulatorFixture(pathSegments) {
  assertLocalEmulator(process.env);
  assertFictiveProject(EMULATOR_PROJECT_ID);
  const url = `http://${HOST}:${EMULATOR_PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/${pathSegments.map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, { method: "DELETE", headers: { Authorization: "Bearer owner" } });
  assert.equal(response.ok, true, `fixture supprimée par le banc local : HTTP ${response.status}`);
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// ─── Bootstrap émulateur ─────────────────────────────────────────────────────
before(async () => {
  // firestore.rules est la référence unique : son contenu est strictement
  // identique aux règles actives publiées (production et recette). Un fichier
  // complet alternatif peut être fourni pour valider un futur candidat :
  // FIRESTORE_RULES_COMPLETE=chemin (jamais de données ni de projet réel).
  let rulesWithCandidate;
  if (process.env.FIRESTORE_RULES_COMPLETE) {
    rulesWithCandidate = await readFile(new URL(process.env.FIRESTORE_RULES_COMPLETE, import.meta.url), "utf8");
    assert.ok(rulesWithCandidate.includes("validGenealogyDate"), "le fichier complet fourni doit contenir la validation des dates");
  } else {
    rulesWithCandidate = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
    assert.ok(rulesWithCandidate.includes("['exact', 'year', 'about', 'before', 'after', 'between', 'unknown']"), "firestore.rules doit contenir les sept types de dates");
    assert.ok(rulesWithCandidate.includes("hasNonEmptyItalian"), "firestore.rules doit contenir la protection des transcriptions");
  }
  // Comportement réellement chargé du contrôle italien : la référence actuelle
  // refuse aussi les textes composés uniquement de blancs ; un ancien fichier
  // fourni via FIRESTORE_RULES_COMPLETE (formule size() > 0 seule) conserve le
  // comportement historique. Le test d'espaces asserte le comportement chargé,
  // sans masquer l'un ou l'autre.
  transcriptionRulesRejectWhitespaceOnly = rulesWithCandidate.includes("transcriptionIt.matches(");
  const rulesResponse = await fetch(`http://${HOST}:${EMULATOR_PORT}/emulator/v1/projects/${EMULATOR_PROJECT_ID}:securityRules`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: rulesWithCandidate }] } })
  });
  assert.equal(rulesResponse.ok, true, `chargement des règles candidates dans l'émulateur: ${rulesResponse.status} ${await rulesResponse.text()}`);
  // Clé API factice et dédiée aux émulateurs : jamais une clé réelle ; l'émulateur
  // ne la valide pas et tous les appels restent en localhost (garde ci-dessus).
  app = initializeApp({ apiKey: "test-only-fake-api-key", projectId: EMULATOR_PROJECT_ID });
  auth = getAuth(app);
  connectAuthEmulator(auth, `http://${HOST}:${AUTH_PORT}`, { disableWarnings: true });
  db = initializeFirestore(app, { experimentalForceLongPolling: true });
  connectFirestoreEmulator(db, HOST, EMULATOR_PORT);

  // Premier compte (admin) : crée settings/access puis son profil admin approuvé.
  const adminCred = await createUserWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminUid = adminCred.user.uid;
  await setDoc(doc(db, "settings", "access"), { primaryAdminUid: adminUid });
  await setDoc(doc(db, "users", adminUid), {
    email: ADMIN_EMAIL,
    displayName: "Administrateur Émulateur",
    photo: "",
    role: "admin",
    status: "approved"
  });

  // Second compte (membre) : auto-inscription en attente, puis approuvé par l'admin.
  await signOutAll();
  const memberCred = await createUserWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  memberUid = memberCred.user.uid;
  await setDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL,
    displayName: "Membre Émulateur",
    photo: "",
    role: "member",
    status: "pending"
  });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL,
    displayName: "Membre Émulateur",
    photo: "",
    role: "member",
    status: "approved"
  });
  // Les callables sont exercées avec .run() dans ce processus de test (et non
  // via le processus Functions Emulator). Reproduire les marqueurs uniquement
  // après avoir connecté Auth/Firestore aux émulateurs locaux fictifs.
  process.env.GCLOUD_PROJECT = EMULATOR_PROJECT_ID;
  process.env.FUNCTIONS_EMULATOR = "true";
  process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${EMULATOR_PORT}`;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${AUTH_PORT}`;
  const { genealogyBusinessCommand } = await import("../functions/src/index.js");
  genealogyBusinessCallable = genealogyBusinessCommand;
  await signOutAll();
});
after(async () => {
  await signOutAll();
});

// ─── GARDE ──────────────────────────────────────────────────────────────────
test("GARDE : la configuration émulateur locale est valide", () => {
  assert.ok(["localhost", "127.0.0.1"].includes(HOST));
  assert.equal(EMULATOR_PROJECT_ID, "demo-b3b-local");
  assert.notEqual(EMULATOR_PROJECT_ID, "family-tree-c2fe2");
});

test("GARDE : la connexion Firestore passe par l'émulateur (pas de clé API, projectId fictif)", () => {
  assert.equal(app.options.projectId, EMULATOR_PROJECT_ID);
});

// ─── ACCÈS NON AUTHENTIFIÉ ─────────────────────────────────────────────────
test("publicConfig/auth est lisible sans connexion (rule allow read: if true)", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "publicConfig", "auth"), { openRegistration: true }); // admin : isAdmin → autorisé
  await signOutAll();
  const snap = await getDoc(doc(db, "publicConfig", "auth"));
  assert.equal(snap.exists(), true);
  assert.equal(snap.data().openRegistration, true);
});

test("lecture people refusée sans utilisateur connecté", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "people", "person-refus-annonyme");
  await setDoc(ref, { lastName: "Test", firstName: "X" });
  await signOutAll();
  await expectDenied(getDoc(ref));
});

test("lecture settings/access refusée sans utilisateur connecté", async () => {
  await signOutAll();
  await expectDenied(getDoc(doc(db, "settings", "access")));
});

test("lecture users/{uid} refusée sans utilisateur connecté", async () => {
  await signOutAll();
  await expectDenied(getDoc(doc(db, "users", adminUid)));
});

// ─── PERSONNES ──────────────────────────────────────────────────────────────
test("personne valide : création et mise à jour; suppression physique refusée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "people", "person-test-valide");
  await setDoc(ref, {
    lastName: "Martin",
    firstName: "Jean",
    gender: "male",
    place: "Lyon",
    photoUrl: "data:image/jpeg;base64,AAAA",
    birthDateInfo: { type: "exact", value: "1940-05-10" },
    deathDateInfo: { type: "about", year: 2015 }
  });
  const snap = await getDoc(ref);
  assert.equal(snap.exists(), true);
  assert.equal(snap.data().birthDateInfo.value, "1940-05-10");
  await updateDoc(ref, { notes: "ancêtre" });
  assert.equal((await getDoc(ref)).data().notes, "ancêtre");
  await expectDenied(deleteDoc(ref));
  assert.equal((await getDoc(ref)).exists(), true);
});

test("personne valide : les sept types structurés sont acceptés", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const cas = {
    exact: { type: "exact", value: "1869-03-14" },
    year: { type: "year", year: 1869 },
    about: { type: "about", year: 1869 },
    beforeYear: { type: "before", year: 1869 },
    afterExact: { type: "after", value: "1869-03-14" },
    between: { type: "between", from: 1867, to: 1871 },
    unknown: { type: "unknown" }
  };
  for (const [nom, info] of Object.entries(cas)) {
    const ref = doc(db, "people", `person-type-${nom}`);
    await setDoc(ref, { lastName: "Test", firstName: "X", birthDateInfo: info });
    assert.deepEqual((await getDoc(ref)).data().birthDateInfo, info);
    await expectDenied(deleteDoc(ref));
  }
});

test("personne refusée : photoUrl dépasse 8 Ko", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "people", "person-photo-trop-grosse");
  await expectDenied(setDoc(ref, { lastName: "Test", firstName: "X", photoUrl: "A".repeat(8 * 1024 + 1) }));
});

test("personne refusée : birthDateInfo exact a une valeur mal formée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "people", "person-date-invalide"), { lastName: "Test", firstName: "X", birthDateInfo: { type: "exact", value: "pas-une-date" } }));
});

test("personne refusée : birthDateInfo year hors bornes", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "people", "person-year-invalide"), { lastName: "Test", firstName: "X", birthDateInfo: { type: "year", year: 0 } }));
});

test("personne refusée : date non structurée (legacy string) en écriture directe", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "people", "person-date-string"), { lastName: "Test", firstName: "X", birthDateInfo: "1940-05-10" }));
});

// ─── FAMILLES ───────────────────────────────────────────────────────────────
test("famille valide : création avec parents, enfants, relation et filiations", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const pa = "person-famille-pa", pb = "person-famille-pb", ca = "person-famille-ca";
  await setDoc(doc(db, "people", pa), { lastName: "Parent", firstName: "A" });
  await setDoc(doc(db, "people", pb), { lastName: "Parent", firstName: "B" });
  await setDoc(doc(db, "people", ca), { lastName: "Enfant", firstName: "C" });
  const ref = doc(db, "families", "famille-test-valide");
  await setDoc(ref, {
    partnerIds: [pa, pb],
    childIds: [ca],
    relationType: "marriage",
    unionDateInfo: { type: "year", year: 1960 },
    parentChildLinks: [
      { parentId: pa, childId: ca, type: "biological" },
      { parentId: pb, childId: ca, type: "biological" }
    ]
  });
  const snap = await getDoc(ref);
  assert.equal(snap.data().partnerIds.length, 2);
  assert.equal(snap.data().childIds.length, 1);
  await expectDenied(deleteDoc(ref));
});

test("famille refusée : partnerIds se chevauche avec childIds", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "families", "famille-invalide-overlap"), {
    partnerIds: ["person-famille-pa", "person-famille-ca"],
    childIds: ["person-famille-ca"]
  }));
});

test("famille refusée : relationType hors liste", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "families", "famille-invalide-relation"), {
    partnerIds: ["person-famille-pa", "person-famille-pb"],
    childIds: [],
    relationType: "concubinage-mystere"
  }));
});

test("famille refusée : partnerIds est une liste vide", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "families", "famille-invalide-vide"), {
    partnerIds: [],
    childIds: []
  }));
});

test("LOT 01-C : affirmations autonomes, index sujets, révisions immuables et autorisations", async () => {
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ids = ["c-assert-person-1", "c-assert-person-2"];
  for (const id of ids) await setDoc(doc(db, "people", id), { firstName: id, lastName: "Fictif" });
  await setDoc(doc(db, "documents", "c-assert-document"), { title: "Document fictif C", type: "Acte de naissance" });
  const store = createGenealogyAssertionStore(db, {
    doc, collection, query, where, limit, startAfter, getDoc, getDocs, runTransaction, serverTimestamp
  });
  const data = {
    documentId: "c-assert-document", kind: "occupation", literalValue: "bracciante",
    normalizedValue: "ouvrier agricole", translation: "travailleur agricole",
    interpretation: "Lecture probable", sourceId: null,
    subjects: [
      { personId: ids[0], role: "subject" },
      { personId: ids[1], role: "witness" },
      { personId: null, label: "personne inconnue", role: "mentioned", identification: "unidentified" }
    ],
    references: [
      { pageId: "page-1", passageId: "passage-1", transcriptionRevisionId: "c-assert-transcription-rev" },
      { pageId: "page-2" }
    ],
    eventDateInfo: { type: "year", year: 1901 }, referenceDateInfo: null,
    actDateInfo: { type: "exact", value: "1901-04-12" }, collectionDateInfo: null,
    attestedPeriod: null, readingUncertainty: "partial",
    identificationUncertainty: "uncertain", interpretationUncertainty: "unknown",
    comments: "Fixture uniquement"
  };
  const collaborationStore = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  await collaborationStore.createOfficial({
    type: "transcription", id: "c-assert-transcription", revisionId: "c-assert-transcription-rev",
    eventId: "c-assert-transcription-event",
    data: { transcriptionIt: "bracciante", translationFr: null, passages: [{ id: "passage-1", textIt: "bracciante" }] },
    actorUid: adminUid, reason: "Transcription fictive"
  });
  await store.create({
    id: "c-assertion-1", revisionId: "c-assertion-rev-1", eventId: "c-assertion-event-1",
    data, actorUid: adminUid, reason: "Création fictive"
  });
  const byFirstPerson = await store.listByPerson(ids[0]);
  const bySecondPerson = await store.listByPerson(ids[1]);
  const byDocument = await store.listByDocument("c-assert-document");
  assert.equal(byFirstPerson.items[0].id, "c-assertion-1");
  assert.equal(bySecondPerson.items[0].id, "c-assertion-1");
  assert.equal(byDocument.items[0].id, "c-assertion-1");
  assert.deepEqual(byDocument.items[0].subjectPersonIds, ids);
  const oldRevision = await getDoc(doc(db, "genealogyAssertionRevisions", "c-assertion-rev-1"));
  const corrected = { ...data, literalValue: "bracciante (lecture corrigée)", readingUncertainty: "certain" };
  await store.revise({
    id: "c-assertion-1", expectedRevisionId: "c-assertion-rev-1",
    revisionId: "c-assertion-rev-2", eventId: "c-assertion-event-2",
    data: corrected, actorUid: adminUid, reason: "Correction fictive"
  });
  assert.equal((await getDoc(doc(db, "genealogyAssertions", "c-assertion-1"))).data().version, 2);
  assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", "c-assertion-rev-2"))).data().previousRevisionId, "c-assertion-rev-1");
  assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", "c-assertion-rev-1"))).data().data.literalValue, "bracciante");
  assert.equal(oldRevision.data().data.attestedPeriod, null);
  await expectPermissionDenied(updateDoc(doc(db, "genealogyAssertionRevisions", "c-assertion-rev-1"), { data: corrected }));
  await expectPermissionDenied(deleteDoc(doc(db, "genealogyAssertionRevisions", "c-assertion-rev-1")));
  await assert.rejects(store.revise({
    id: "c-assertion-1", expectedRevisionId: "c-assertion-rev-1",
    revisionId: "c-assertion-rev-stale", eventId: "c-assertion-event-stale",
    data: corrected, actorUid: adminUid, reason: "Conflit fictif"
  }), /a changé/);
  const concurrentAssertionRevisions = await Promise.allSettled(["a", "b"].map(suffix => store.revise({
    id: "c-assertion-1", expectedRevisionId: "c-assertion-rev-2",
    revisionId: `c-assertion-rev-3-${suffix}`, eventId: `c-assertion-event-3-${suffix}`,
    data: { ...corrected, literalValue: `correction concurrente ${suffix}` },
    actorUid: adminUid, reason: `Course concurrente ${suffix}`
  })));
  assert.equal(concurrentAssertionRevisions.filter(result => result.status === "fulfilled").length, 1,
    "une seule des deux commandes concurrentes peut publier la révision suivante");
  assert.equal(concurrentAssertionRevisions.filter(result => result.status === "rejected").length, 1);
  assert.equal((await getDoc(doc(db, "genealogyAssertions", "c-assertion-1"))).data().version, 3);
  assert.equal((await store.listHistory("c-assertion-1")).items.length, 3,
    "aucune révision concurrente orpheline n’est créée");
  const inconsistentBatch = writeBatch(db);
  const mismatchedData = { ...data, subjectPersonIds: [] };
  const mismatchTime = serverTimestamp();
  inconsistentBatch.set(doc(db, "genealogyAssertions", "c-assertion-mismatched-index"), {
    documentId: data.documentId, sourceId: null, subjectPersonIds: ids,
    revisionId: "c-assertion-mismatched-index-rev", version: 1, schemaVersion: 1,
    state: "active", createdAt: mismatchTime, createdBy: adminUid,
    updatedAt: mismatchTime, updatedBy: adminUid, eventId: "c-assertion-mismatched-index-event"
  });
  inconsistentBatch.set(doc(db, "genealogyAssertionRevisions", "c-assertion-mismatched-index-rev"), {
    objectId: "c-assertion-mismatched-index", revisionNumber: 1, schemaVersion: 1,
    previousRevisionId: null, authorUid: adminUid, createdAt: mismatchTime,
    data: mismatchedData, eventId: "c-assertion-mismatched-index-event"
  });
  inconsistentBatch.set(doc(db, "genealogyEvents", "c-assertion-mismatched-index-event"), {
    eventType: "assertion.created", objectType: "assertion", objectId: "c-assertion-mismatched-index",
    actorUid: adminUid, createdAt: mismatchTime, previousVersionId: null,
    newVersionId: "c-assertion-mismatched-index-rev", reason: "Test index incohérent"
  });
  await expectPermissionDenied(inconsistentBatch.commit());
  await store.create({
    id: "c-assertion-free", revisionId: "c-assertion-free-rev", eventId: "c-assertion-free-event",
    data: {
      documentId: "c-assert-document", kind: "free-text", literalValue: "Mention non identifiée",
      subjects: [{ personId: null, label: "nom illisible", role: "mentioned", identification: "unidentified", identificationUncertainty: "illegible" }]
    }, actorUid: adminUid
  });
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  assert.equal((await store.listByPerson(ids[0])).items.length, 1);
  await expectPermissionDenied(store.create({
    id: "c-assertion-member", revisionId: "c-assertion-member-rev", eventId: "c-assertion-member-event",
    data, actorUid: memberUid
  }));
  await signOutAll();
});

test("LOT 01-D : faits autonomes, transition individuelle, justificatifs et autorisations", async () => {
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const factStore = createGenealogyFactStore(db, {
    doc, collection, query, where, limit, getDoc, getDocs, runTransaction, serverTimestamp
  });
  const assertionStore = createGenealogyAssertionStore(db, {
    doc, collection, query, where, limit, getDoc, getDocs, runTransaction, serverTimestamp
  });
  const collaborationStore = createGenealogyCollaborationStore(db, {
    doc, runTransaction, serverTimestamp, collection, query, where, getDocs
  });
  const factData = { label: "cultivateur", dateInfo: { type: "between", from: 1900, to: 1920 } };

  // ── Fixtures fictives (aucune donnée réelle) ──────────────────────────────
  await setDoc(doc(db, "people", "d-person-fact"), { firstName: "Faits", lastName: "Fictif" });
  await setDoc(doc(db, "people", "d-person-legacy"), {
    firstName: "Legacy", lastName: "Fictif",
    professions: [
      {
        id: "d-prof-1", label: "cultivateur", dateInfo: { type: "between", from: 1900, to: 1920 },
        attestations: [{ id: "d-att-1", documentIds: ["d-doc-1"], sourceIds: [], proofIds: [] }]
      },
      { label: "meunier", dateInfo: { type: "year", year: 1899 }, attestations: [] }
    ]
  });
  await setDoc(doc(db, "people", "d-person-ambiguous"), {
    firstName: "Ambigu", lastName: "Fictif",
    professions: [
      { label: "meunier", dateInfo: { type: "year", year: 1900 } },
      { label: "meunier", dateInfo: { type: "year", year: 1900 } }
    ]
  });
  for (const id of ["d-doc-1", "d-doc-2", "d-doc-3"]) {
    await setDoc(doc(db, "documents", id), { title: `Document ${id}`, type: "Acte de naissance" });
  }

  // ── Critère 1 : création d'une profession autonome ────────────────────────
  await factStore.create({
    id: "d-fact-1", subjectId: "d-person-fact", factType: "profession",
    revisionId: "d-fact-rev-1", eventId: "d-fact-ev-1", data: factData,
    actorUid: adminUid, reason: "Création fictive"
  });
  const firstHead = (await getDoc(doc(db, "genealogyFacts", "d-fact-1"))).data();
  assert.equal(firstHead.version, 1);
  assert.equal(firstHead.subjectKind, "person");
  assert.equal(firstHead.subjectId, "d-person-fact");
  assert.equal(firstHead.factType, "profession");
  assert.equal(firstHead.revisionId, "d-fact-rev-1");
  assert.equal(firstHead.legacyOrigin, null);
  assert.equal(firstHead.state, "active");
  const listed = await factStore.listBySubject("d-person-fact", { factType: "profession" });
  assert.equal(listed.items.length, 1);
  const history = await factStore.listHistory("d-fact-1");
  assert.equal(history.items.length, 1);

  // ── Critère 2 : correction avec conservation intégrale de l'historique ────
  await factStore.revise({
    id: "d-fact-1", expectedRevisionId: "d-fact-rev-1", revisionId: "d-fact-rev-2",
    eventId: "d-fact-ev-2", data: { ...factData, dateInfo: { type: "between", from: 1900, to: 1904 } },
    actorUid: adminUid, reason: "Période attestée jusqu'en 1904"
  });
  const correctedHead = (await getDoc(doc(db, "genealogyFacts", "d-fact-1"))).data();
  assert.equal(correctedHead.version, 2);
  assert.equal(correctedHead.revisionId, "d-fact-rev-2");
  const oldRevision = (await getDoc(doc(db, "genealogyFactRevisions", "d-fact-rev-1"))).data();
  assert.equal(oldRevision.data.dateInfo.to, 1920, "l'ancienne révision est intacte");
  assert.equal(oldRevision.previousRevisionId, null);
  const newRevision = (await getDoc(doc(db, "genealogyFactRevisions", "d-fact-rev-2"))).data();
  assert.equal(newRevision.previousRevisionId, "d-fact-rev-1");
  assert.equal((await factStore.listHistory("d-fact-1")).items.length, 2);

  // ── Critère 3 : concurrence entre deux corrections ────────────────────────
  await assert.rejects(factStore.revise({
    id: "d-fact-1", expectedRevisionId: "d-fact-rev-1", revisionId: "d-fact-rev-stale",
    eventId: "d-fact-ev-stale", data: factData, actorUid: adminUid, reason: "Écriture concurrente"
  }), /changé/);
  assert.equal((await getDoc(doc(db, "genealogyFacts", "d-fact-1"))).data().version, 2);
  assert.equal((await factStore.listHistory("d-fact-1")).items.length, 2, "la concurrence ne crée aucune révision");

  // ── Critère 19 : écritures directes incohérentes refusées ────────────────
  await expectPermissionDenied(updateDoc(doc(db, "genealogyFactRevisions", "d-fact-rev-1"), {
    data: { ...oldRevision.data, label: "autre" }
  }));
  await expectPermissionDenied(deleteDoc(doc(db, "genealogyFactRevisions", "d-fact-rev-1")));
  await expectPermissionDenied(deleteDoc(doc(db, "genealogyFacts", "d-fact-1")));
  const orphanRevision = writeBatch(db);
  orphanRevision.set(doc(db, "genealogyFactRevisions", "d-fact-orphan-rev"), {
    objectId: "d-fact-inexistant", revisionNumber: 1, schemaVersion: 1, previousRevisionId: null,
    authorUid: adminUid, createdAt: serverTimestamp(),
    data: { schemaVersion: 1, factType: "profession", label: "Orphelin", dateInfo: null, place: null, attributes: {} },
    eventId: "d-fact-orphan-ev"
  });
  await expectPermissionDenied(orphanRevision.commit());
  const directHead = writeBatch(db);
  directHead.set(doc(db, "genealogyFacts", "d-fact-direct"), {
    subjectKind: "person", subjectId: "d-person-fact", factType: "profession",
    revisionId: "d-fact-direct-rev", version: 1, schemaVersion: 1, state: "active", legacyOrigin: null,
    createdAt: serverTimestamp(), createdBy: adminUid, updatedAt: serverTimestamp(), updatedBy: adminUid,
    eventId: "d-fact-direct-ev"
  });
  await expectPermissionDenied(directHead.commit());

  // ── Critères 5-8 : transition individuelle, idempotence, écriture concurrente ──
  const personBefore = (await getDoc(doc(db, "people", "d-person-legacy"))).data();
  const conversion = await factStore.convertLegacyProfession({
    personId: "d-person-legacy", entryId: "d-prof-1",
    factId: "d-fact-converted", revisionId: "d-fact-converted-rev-1",
    eventId: "d-fact-converted-ev-1", actorUid: adminUid,
    reason: "Conversion explicite d'une entrée identifiée"
  });
  assert.equal(conversion.version, 1);
  assert.equal(conversion.legacyOrigin.entryId, "d-prof-1");
  assert.equal(conversion.legacyOrigin.kind, "people.professions");
  const personAfter = (await getDoc(doc(db, "people", "d-person-legacy"))).data();
  assert.deepEqual(personAfter.professions, personBefore.professions,
    "les professions et leurs attestations historiques ne sont pas touchées");
  assert.equal(personBefore.professionFactLinks, undefined);
  assert.equal(Object.keys(personAfter.professionFactLinks).length, 1, "une seule revendication de conversion");
  assert.equal(personAfter.professionFactLinks["d-fact-converted"], "d-prof-1");
  assert.equal(personAfter.updatedBy, adminUid);
  const repeat = await factStore.convertLegacyProfession({
    personId: "d-person-legacy", entryId: "d-prof-1",
    factId: "d-fact-converted", revisionId: "d-fact-converted-rev-1",
    eventId: "d-fact-converted-ev-1", actorUid: adminUid, reason: "Conversion rappelée"
  });
  assert.equal(repeat.alreadyConverted, true, "l'opération est idempotente");
  await assert.rejects(factStore.convertLegacyProfession({
    personId: "d-person-legacy", entryId: "d-prof-1",
    factId: "d-fact-converted-duplicate", revisionId: "d-fact-duplicate-rev",
    eventId: "d-fact-duplicate-ev", actorUid: adminUid, reason: "Double conversion"
  }), /déjà convertie/);
  await assert.rejects(factStore.convertLegacyProfession({
    personId: "d-person-ambiguous", entryIndex: 0,
    factId: "d-fact-ambiguous", revisionId: "d-fact-ambiguous-rev",
    eventId: "d-fact-ambiguous-ev", actorUid: adminUid, reason: "Conversion ambiguë"
  }), /identification n'est pas démontrée/);
  const personStillWhole = (await getDoc(doc(db, "people", "d-person-ambiguous"))).data();
  assert.equal(personStillWhole.professions.length, 2, "une entrée ambiguë est conservée et non convertie");

  // Un ancien chemin d'écriture ne peut pas modifier l'entrée convertie.
  const legacySnapshot = (await getDoc(doc(db, "people", "d-person-legacy"))).data();
  await expectDenied(updateDoc(doc(db, "people", "d-person-legacy"), {
    professions: legacySnapshot.professions.map(entry => entry.id === "d-prof-1" ? { ...entry, label: " autre" } : entry)
  }));
  await expectDenied(updateDoc(doc(db, "people", "d-person-legacy"), {
    professions: legacySnapshot.professions.slice(1)
  }));
  assert.deepEqual((await getDoc(doc(db, "people", "d-person-legacy"))).data(), legacySnapshot);

  // ── Lecture commune : une seule représentation officielle, attestations conservées ──
  const convertedHead = (await getDoc(doc(db, "genealogyFacts", "d-fact-converted"))).data();
  const convertedRevision = (await getDoc(doc(db, "genealogyFactRevisions", convertedHead.revisionId))).data();
  const merged = mergeProfessionViews({
    legacyEntries: legacySnapshot.professions,
    facts: [{ ...convertedHead, id: "d-fact-converted", data: convertedRevision.data }],
    factLinks: legacySnapshot.professionFactLinks
  });
  assert.equal(merged.entries.length, 2, "aucun doublon entre représentations");
  assert.equal(merged.convertedLegacy.length, 1);
  assert.equal(merged.divergences.length, 0);
  const autonomousEntry = merged.entries.find(entry => entry.autonomous);
  assert.deepEqual(autonomousEntry.attestations, legacySnapshot.professions[0].attestations);
  assert.equal(autonomousEntry.editable, false);
  // Le champ de correspondance est strictement append-only, même pour un admin.
  await expectDenied(updateDoc(doc(db, "people", "d-person-legacy"), { professionFactLinks: {} }));
  await expectDenied(updateDoc(doc(db, "people", "d-person-legacy"), {
    professionFactLinks: { ...legacySnapshot.professionFactLinks, "d-fact-converted": "autre-cle" }
  }));

  // ── Critère 22 (E) : correction d'une profession versionnée sans réécriture des attestations ──
  await factStore.revise({
    id: "d-fact-converted", expectedRevisionId: "d-fact-converted-rev-1",
    revisionId: "d-fact-converted-rev-2", eventId: "d-fact-converted-ev-2",
    data: { label: "cultivateur", dateInfo: { type: "between", from: 1900, to: 1904 } },
    actorUid: adminUid, reason: "Correction de la période"
  });
  const untouchedLegacy = (await getDoc(doc(db, "people", "d-person-legacy"))).data();
  assert.deepEqual(untouchedLegacy.professions, personBefore.professions, "les attestations et professions historiques sont strictement identiques");
  assert.equal(Object.keys(untouchedLegacy.professionFactLinks).length, 1);
  assert.equal((await getDoc(doc(db, "genealogyFactRevisions", "d-fact-converted-rev-1"))).data().data.dateInfo.to, 1920);
  assert.equal((await getDoc(doc(db, "genealogyFacts", "d-fact-converted"))).data().version, 2);

  // ── Critères 10-11 : plusieurs affirmations par fait, une affirmation pour plusieurs faits ──
  await factStore.create({
    id: "d-fact-2", subjectId: "d-person-fact", factType: "profession",
    revisionId: "d-fact-2-rev-1", eventId: "d-fact-2-ev-1",
    data: { label: "maçon" }, actorUid: adminUid, reason: "Second fait fictif"
  });
  const assertionInput = (year, documentId) => ({
    documentId, kind: "occupation", literalValue: "cultivateur",
    subjects: [{ personId: "d-person-fact", role: "subject" }],
    references: [{ documentId }],
    referenceDateInfo: { type: "year", year },
    attestedPeriod: null,
    readingUncertainty: "certain", identificationUncertainty: "certain", interpretationUncertainty: "certain"
  });
  await assertionStore.create({
    id: "d-assertion-1", revisionId: "d-assertion-rev-1", eventId: "d-assertion-ev-1",
    data: assertionInput(1904, "d-doc-1"), actorUid: adminUid, reason: "Affirmation 1904"
  });
  await assertionStore.create({
    id: "d-assertion-2", revisionId: "d-assertion-rev-2", eventId: "d-assertion-ev-2",
    data: assertionInput(1912, "d-doc-2"), actorUid: adminUid, reason: "Affirmation 1912"
  });

  // ── Critère 9 et 22 (F) : ajout d'un justificatif sans écriture sur le fait ──
  const buildProof = ({ id, factId, factRevisionId, assertionId, assertionRevisionId, documentId, scope, personIds = ["d-person-fact"] }) => createGenealogyProof({
    id, factId, factType: "profession", personIds, documentId,
    sourceValue: "cultivateur", relation: "supports", interpretation: "Rapprochement explicite",
    assertionId, assertionRevisionId, factRevisionId, scope
  });
  const factSnapshotBeforeProof = (await getDoc(doc(db, "genealogyFacts", "d-fact-1"))).data();
  const proofOne = buildProof({
    id: "d-proof-1", factId: "d-fact-1", factRevisionId: "d-fact-rev-2",
    assertionId: "d-assertion-1", assertionRevisionId: "d-assertion-rev-1",
    documentId: "d-doc-1", scope: "punctual-mention"
  });
  await collaborationStore.createOfficial({
    type: "proof", id: "d-proof-1", revisionId: "d-proof-rev-1", eventId: "d-proof-ev-1",
    data: proofOne, actorUid: adminUid, reason: "Ajout d'un justificatif"
  });
  const proofTwo = buildProof({
    id: "d-proof-2", factId: "d-fact-1", factRevisionId: "d-fact-rev-2",
    assertionId: "d-assertion-2", assertionRevisionId: "d-assertion-rev-2",
    documentId: "d-doc-2", scope: "punctual-mention"
  });
  await collaborationStore.createOfficial({
    type: "proof", id: "d-proof-2", revisionId: "d-proof-rev-2", eventId: "d-proof-ev-2",
    data: proofTwo, actorUid: adminUid, reason: "Seconde affirmation sur le même fait"
  });
  const proofThree = buildProof({
    id: "d-proof-3", factId: "d-fact-2", factRevisionId: "d-fact-2-rev-1",
    assertionId: "d-assertion-1", assertionRevisionId: "d-assertion-rev-1",
    documentId: "d-doc-1", scope: "partial"
  });
  await collaborationStore.createOfficial({
    type: "proof", id: "d-proof-3", revisionId: "d-proof-rev-3", eventId: "d-proof-ev-3",
    data: proofThree, actorUid: adminUid, reason: "La même affirmation sert un second fait"
  });
  assert.deepEqual((await getDoc(doc(db, "genealogyFacts", "d-fact-1"))).data(), factSnapshotBeforeProof,
    "l'ajout d'un justificatif ne modifie ni la tête ni la version du fait");
  assert.equal((await factStore.listHistory("d-fact-1")).items.length, 2);
  const proofByPerson = await factStore.listBySubject("d-person-fact");
  assert.equal(proofByPerson.items.length, 2);

  // ── Critère 19 : références falsifiées refusées même en batch ─────────────
  const bogusProofBatch = writeBatch(db);
  bogusProofBatch.set(doc(db, "genealogyProofs", "d-proof-bogus"), {
    data: { ...proofOne, factRevisionId: "d-fact-rev-absente" }, version: 1, revisionId: "d-proof-bogus-rev",
    createdAt: serverTimestamp(), createdBy: adminUid, updatedAt: serverTimestamp(), updatedBy: adminUid,
    eventId: "d-proof-bogus-ev"
  });
  bogusProofBatch.set(doc(db, "genealogyProofRevisions", "d-proof-bogus-rev"), {
    objectId: "d-proof-bogus", authorUid: adminUid, createdAt: serverTimestamp(), previousRevisionId: null,
    data: { ...proofOne, factRevisionId: "d-fact-rev-absente" }, eventId: "d-proof-bogus-ev"
  });
  bogusProofBatch.set(doc(db, "genealogyEvents", "d-proof-bogus-ev"), {
    eventType: "proof.created", objectType: "proof", objectId: "d-proof-bogus", actorUid: adminUid,
    createdAt: serverTimestamp(), previousVersionId: null, newVersionId: "d-proof-bogus-rev",
    reason: "Révision de fait inexistante"
  });
  await expectPermissionDenied(bogusProofBatch.commit());

  const wrongSubjectBatch = writeBatch(db);
  wrongSubjectBatch.set(doc(db, "genealogyProofs", "d-proof-wrong-subject"), {
    data: { ...proofOne, personIds: ["d-autre-personne"] }, version: 1, revisionId: "d-proof-wrong-rev",
    createdAt: serverTimestamp(), createdBy: adminUid, updatedAt: serverTimestamp(), updatedBy: adminUid,
    eventId: "d-proof-wrong-ev"
  });
  wrongSubjectBatch.set(doc(db, "genealogyProofRevisions", "d-proof-wrong-rev"), {
    objectId: "d-proof-wrong-subject", authorUid: adminUid, createdAt: serverTimestamp(), previousRevisionId: null,
    data: { ...proofOne, personIds: ["d-autre-personne"] }, eventId: "d-proof-wrong-ev"
  });
  wrongSubjectBatch.set(doc(db, "genealogyEvents", "d-proof-wrong-ev"), {
    eventType: "proof.created", objectType: "proof", objectId: "d-proof-wrong-subject", actorUid: adminUid,
    createdAt: serverTimestamp(), previousVersionId: null, newVersionId: "d-proof-wrong-rev",
    reason: "Sujet du fait absent des sujets du justificatif"
  });
  await expectPermissionDenied(wrongSubjectBatch.commit());

  // ── Critère 14 : détachement sans perte de connaissance ──────────────────
  const detached = detachProofFromFact(proofTwo, { reason: "Le lien n'est plus pertinent" });
  await collaborationStore.reviseOfficial({
    type: "proof", id: "d-proof-2", revisionId: "d-proof-rev-4", eventId: "d-proof-ev-4",
    data: detached, reason: "Détachement explicite", actorUid: adminUid,
    expectedRevisionId: "d-proof-rev-2"
  });
  assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "d-proof-rev-2"))).data().data.linkState, "attached");
  assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "d-proof-rev-4"))).data().data.linkState, "detached");
  assert.equal((await getDoc(doc(db, "documents", "d-doc-2"))).exists(), true, "le document d'origine est conservé");
  assert.equal((await getDoc(doc(db, "genealogyAssertions", "d-assertion-2"))).exists(), true, "l'affirmation est conservée");
  assert.equal((await factStore.listHistory("d-fact-1")).items.length, 2, "le fait n'a pas été réécrit");

  // ── Conclusion référençant exactement les révisions examinées ────────────
  const conclusionData = createConclusionRevision({
    id: "d-conclusion-rev-1", conclusionId: "d-conclusion-1", factId: "d-fact-1",
    factType: "profession", subjectKind: "person", subjectId: "d-person-fact",
    status: "provisional", retainedValue: "cultivateur",
    justification: "Deux documents indépendants", reason: "Premier examen", actorRole: "admin",
    examinedProofIds: ["d-proof-1", "d-proof-2"],
    decisiveProofIds: ["d-proof-1"],
    factRevisionId: "d-fact-rev-2",
    examinedProofRevisions: [
      { proofId: "d-proof-1", revisionId: "d-proof-rev-1" },
      { proofId: "d-proof-2", revisionId: "d-proof-rev-2" }
    ],
    examinedAssertionRevisions: [
      { assertionId: "d-assertion-1", revisionId: "d-assertion-rev-1" },
      { assertionId: "d-assertion-2", revisionId: "d-assertion-rev-2" }
    ]
  });
  await collaborationStore.createOfficial({
    type: "conclusion", id: "d-conclusion-1", revisionId: "d-conclusion-rev-1",
    eventId: "d-conclusion-ev-1", data: conclusionData, actorUid: adminUid, reason: "Conclusion fictive"
  });
  assert.equal((await getDoc(doc(db, "conclusionRevisions", "d-conclusion-rev-1"))).data().data.factRevisionId, "d-fact-rev-2");

  const dependencyMessage = "Ce justificatif est utilisé par une ou plusieurs conclusions. Pour préserver la cohérence de vos recherches, vous devez d'abord modifier les conclusions concernées avant de pouvoir supprimer ce justificatif.";
  await assert.rejects(
    () => collaborationStore.deleteOfficial({ type: "proof", id: "d-proof-1", actorUid: adminUid }),
    error => error?.code === "failed-precondition" && error.message === dependencyMessage,
    "une tête de conclusion courante empêche la suppression"
  );
  // ── Les références historiques sont validées par la callable elle-même ────
  // Les Rules refusent toute écriture SDK de ces collections : le serveur doit
  // en plus refuser une révision inexistante, un couple preuve/révision
  // incohérent et un justificatif examiné sans référence exacte.
  const historyOnlyConclusionData = {
    ...conclusionData,
    conclusionId: "d-conclusion-history-only",
    examinedProofIds: ["d-proof-1"],
    examinedProofRevisions: [{ proofId: "d-proof-1", revisionId: "d-proof-rev-1" }]
  };
  await collaborationStore.createOfficial({
    type: "conclusion", id: "d-conclusion-history-only", revisionId: "d-conclusion-history-rev-1",
    eventId: "d-conclusion-history-ev-1", data: historyOnlyConclusionData,
    actorUid: adminUid, reason: "Fixture historique de dépendance"
  });
  await collaborationStore.reviseOfficial({
    type: "conclusion", id: "d-conclusion-history-only", revisionId: "d-conclusion-history-rev-2",
    eventId: "d-conclusion-history-ev-2",
    data: {
      ...historyOnlyConclusionData,
      examinedProofIds: ["d-proof-2"],
      examinedProofRevisions: [{ proofId: "d-proof-2", revisionId: "d-proof-rev-2" }]
    },
    expectedRevisionId: "d-conclusion-history-rev-1",
    actorUid: adminUid, reason: "Révision qui remplace la référence courante"
  });
  await collaborationStore.reviseOfficial({
    type: "conclusion", id: "d-conclusion-1", revisionId: "d-conclusion-rev-2",
    eventId: "d-conclusion-ev-2",
    data: {
      ...conclusionData,
      examinedProofIds: ["d-proof-2"],
      examinedProofRevisions: [{ proofId: "d-proof-2", revisionId: "d-proof-rev-2" }]
    },
    expectedRevisionId: "d-conclusion-rev-1",
    actorUid: adminUid, reason: "La référence courante passe à un autre justificatif"
  });
  await assert.rejects(
    () => collaborationStore.deleteOfficial({ type: "proof", id: "d-proof-1", actorUid: adminUid }),
    error => error?.code === "failed-precondition" && error.message === dependencyMessage,
    "une révision historique seule bloque la suppression sans révéler son contenu"
  );
  assert.equal((await getDoc(doc(db, "genealogyProofs", "d-proof-1"))).exists(), true,
    "le refus conserve la tête du justificatif");
  assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "d-proof-rev-1"))).exists(), true,
    "le refus conserve les révisions du justificatif");
  assert.equal((await getDoc(doc(db, "conclusionRevisions", "d-conclusion-history-rev-1"))).exists(), true,
    "la référence historique reste intacte");
  assert.equal((await getDoc(doc(db, "officialDeletionLocks", "proof", "objects", "d-proof-1"))).exists(), false,
    "le verrou transitoire est libéré après le refus");

  const conclusionPayload = (revisionId, eventId, dataOverrides) => ({
    id: "d-conclusion-srv", factId: "d-fact-1", factType: "profession",
    revisionId, eventId,
    data: { ...conclusionData, id: revisionId, conclusionId: "d-conclusion-srv", ...dataOverrides },
    reason: "Contrôle serveur des références historiques"
  });
  const proofDeletionLockRef = doc(db, "officialDeletionLocks", "proof", "objects", "d-proof-1");
  await setDoc(proofDeletionLockRef, {
    objectType: "proof", objectId: "d-proof-1", actorUid: adminUid,
    token: "test-lock-conclusion-race", createdAt: serverTimestamp()
  });
  try {
    await assert.rejects(
      invokeBusinessCommand("conclusion.create",
        conclusionPayload("d-conclusion-lock-race-rev", "d-conclusion-lock-race-ev", {})),
      error => error?.code === "failed-precondition" && /en cours de suppression/.test(error.message),
      "une création de conclusion concurrente respecte le verrou acquis avant la suppression"
    );
    assert.equal((await getDoc(doc(db, "factConclusions", "d-conclusion-srv"))).exists(), false,
      "le refus sous verrou ne crée pas de tête de conclusion");
    assert.equal((await getDoc(doc(db, "conclusionRevisions", "d-conclusion-lock-race-rev"))).exists(), false,
      "le refus sous verrou ne crée pas de révision");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "d-conclusion-lock-race-ev"))).exists(), false,
      "le refus sous verrou ne crée pas d’événement");
  } finally {
    await deleteDoc(proofDeletionLockRef);
  }
  const serverRefusal = error => /failed-precondition|invalid-argument/.test(error?.code || "")
    && /révision citée n’existe pas|Chaque justificatif examiné/.test(error?.message || "");
  await assert.rejects(
    invokeBusinessCommand("conclusion.create",
      conclusionPayload("d-conclusion-srv-rev", "d-conclusion-srv-ev", { factRevisionId: "d-fact-rev-absente" })),
    serverRefusal,
    "la callable refuse une révision de fait inexistante"
  );
  await assert.rejects(
    invokeBusinessCommand("conclusion.create", conclusionPayload("d-conclusion-srv-rev", "d-conclusion-srv-ev", {
      examinedProofIds: ["d-proof-1"],
      examinedProofRevisions: [{ proofId: "d-proof-1", revisionId: "d-proof-rev-absente" }]
    })),
    serverRefusal,
    "la callable refuse une révision de preuve inexistante"
  );
  await assert.rejects(
    invokeBusinessCommand("conclusion.create",
      conclusionPayload("d-conclusion-srv-rev", "d-conclusion-srv-ev", {
        examinedProofIds: ["d-proof-1", "d-proof-2", "d-proof-3"]
      })),
    serverRefusal,
    "la callable refuse un justificatif examiné sans référence exacte"
  );
  assert.equal((await getDoc(doc(db, "factConclusions", "d-conclusion-srv"))).exists(), false,
    "aucune tête n’est créée après un refus de référence");
  assert.equal((await getDoc(doc(db, "conclusionRevisions", "d-conclusion-srv-rev"))).exists(), false,
    "aucune révision n’est créée après un refus de référence");
  assert.equal((await getDoc(doc(db, "genealogyEvents", "d-conclusion-srv-ev"))).exists(), false,
    "aucun événement n’est créé après un refus de référence");
  // La même commande avec des références exactes est acceptée.
  await invokeBusinessCommand("conclusion.create",
    conclusionPayload("d-conclusion-srv-ok", "d-conclusion-srv-ok-ev", {}));
  assert.equal((await getDoc(doc(db, "factConclusions", "d-conclusion-srv"))).exists(), true,
    "création serveur acceptée avec des références exactes");
  assert.equal((await getDoc(doc(db, "conclusionRevisions", "d-conclusion-srv-ok"))).data().data.factRevisionId,
    "d-fact-rev-2", "révision de fait citée exactement conservée");
  assert.deepEqual((await getDoc(doc(db, "factConclusions", "d-conclusion-srv"))).data().data.currentRevisionId,
    "d-conclusion-srv-ok", "tête pointant vers la révision serveur créée");
  assert.equal((await getDoc(doc(db, "genealogyEvents", "d-conclusion-srv-ok-ev"))).exists(), true,
    "événement métier journalisé pour la création serveur");

  const bogusConclusionBatch = writeBatch(db);
  bogusConclusionBatch.set(doc(db, "factConclusions", "d-conclusion-bogus"), {
    data: { ...conclusionData, factRevisionId: "d-fact-rev-absente" }, version: 1,
    revisionId: "d-conclusion-bogus-rev", createdAt: serverTimestamp(), createdBy: adminUid,
    updatedAt: serverTimestamp(), updatedBy: adminUid, eventId: "d-conclusion-bogus-ev"
  });
  bogusConclusionBatch.set(doc(db, "conclusionRevisions", "d-conclusion-bogus-rev"), {
    objectId: "d-conclusion-bogus", authorUid: adminUid, createdAt: serverTimestamp(), previousRevisionId: null,
    data: { ...conclusionData, factRevisionId: "d-fact-rev-absente" }, eventId: "d-conclusion-bogus-ev"
  });
  bogusConclusionBatch.set(doc(db, "genealogyEvents", "d-conclusion-bogus-ev"), {
    eventType: "conclusion.created", objectType: "conclusion", objectId: "d-conclusion-bogus",
    actorUid: adminUid, createdAt: serverTimestamp(), previousVersionId: null,
    newVersionId: "d-conclusion-bogus-rev", reason: "Révision de fait inexistante"
  });
  await expectPermissionDenied(bogusConclusionBatch.commit());

  // ── Critère 20 : autorisations inchangées ─────────────────────────────────
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  assert.equal((await factStore.listBySubject("d-person-fact")).items.length, 2, "lecture approuvée conservée");
  await expectPermissionDenied(factStore.create({
    id: "d-fact-member", subjectId: "d-person-fact", factType: "profession",
    revisionId: "d-fact-member-rev", eventId: "d-fact-member-ev", data: { label: "Membre" },
    actorUid: memberUid, reason: "Écriture non autorisée"
  }));
  await expectPermissionDenied(updateDoc(doc(db, "people", "d-person-legacy"), {
    professionFactLinks: { "d-fact-member": "d-prof-1" }
  }));
  await expectPermissionDenied(factStore.convertLegacyProfession({
    personId: "d-person-legacy", entryIndex: 1, factId: "d-fact-member-converted",
    revisionId: "d-fact-member-rev", eventId: "d-fact-member-ev", actorUid: memberUid,
    reason: "Conversion non autorisée"
  }));
  await signOutAll();
});

test("les règles préservent les éléments relationnels et attestations déjà présents", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const personRef = doc(db, "people", "person-history-protected");
  const familyRef = doc(db, "families", "family-history-protected");
  await setDoc(personRef, { firstName: "Ancien", lastName: "Fictif", lifeEvents: [{ id: "event-1", attestations: [{ id: "att-1" }] }] });
  await expectDenied(updateDoc(personRef, { lifeEvents: [] }));
  await updateDoc(personRef, { notes: "Modification ordinaire conservée" });
  await setDoc(familyRef, { partnerIds: ["parent-1", "parent-2"], childIds: ["child-1"], marriageAttestations: [{ id: "marriage-att-1" }] });
  await expectDenied(updateDoc(familyRef, { partnerIds: ["parent-1"], childIds: ["child-1"], marriageAttestations: [] }));
  await expectDenied(deleteDoc(familyRef));
  assert.equal((await getDoc(familyRef)).data().partnerIds.length, 2);
});

test("DIFF R2 — scénarios minimaux A–J pour les règles personne, foyer et arbre", async t => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const person = id => doc(db, "people", `diff-r2-${id}`);
  const family = id => doc(db, "families", `diff-r2-${id}`);
  const runCase = async (name, id, operation, verify) => {
    await t.test(`DIFF R2 ${name} — ${id}`, async () => {
      try {
        await operation();
        await verify();
      } finally {
        await deleteEmulatorFixture(["people", `diff-r2-${id}`]);
        await deleteEmulatorFixture(["families", `diff-r2-${id}`]);
        if (id === "j") await deleteEmulatorFixture(["trees", "diff-r2-tree-j"]);
      }
    });
  };

  await runCase("A création", "a", async () => {
    await setDoc(person("a"), { firstName: "Fictive", lastName: "A" });
  }, async () => assert.equal((await getDoc(person("a"))).exists(), true));

  await runCase("B modification sans historique", "b", async () => {
    await setDoc(person("b"), { firstName: "Fictive", lastName: "B" });
    await updateDoc(person("b"), { notes: "Note corrigée" });
  }, async () => assert.equal((await getDoc(person("b"))).data().notes, "Note corrigée"));

  await runCase("C modification avec historique", "c", async () => {
    await setDoc(person("c"), {
      firstName: "Fictive", lastName: "C",
      lifeEvents: [{ id: "event-c", attestations: [{ id: "att-c" }] }]
    });
    await updateDoc(person("c"), { notes: "Historique préservé" });
  }, async () => {
    const saved = (await getDoc(person("c"))).data();
    assert.equal(saved.notes, "Historique préservé");
    assert.equal(saved.lifeEvents[0].attestations[0].id, "att-c");
  });

  await runCase("D ajout profession", "d", async () => {
    await setDoc(person("d"), {
      firstName: "Fictive", lastName: "D", professions: []
    });
    await expectPermissionDenied(updateDoc(person("d"), {
      professions: [{ id: "profession-d", label: "Maçon", attestations: [] }]
    }));
    await invokeBusinessCommand("profession.legacy-edit", {
      action: "add", personId: `diff-r2-d`, entry: { id: "profession-d", label: "Maçon" },
      eventId: "diff-r2-d-event",
      reason: "Ajout métier via callable"
    });
  }, async () => {
    assert.equal((await getDoc(person("d"))).data().professions[0].id, "profession-d");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "diff-r2-d-event"))).data().eventType, "legacy.profession.add");
  });

  await runCase("E correction profession avec attestations", "e", async () => {
    await setDoc(person("e"), {
      firstName: "Fictive", lastName: "E",
      professions: [{ id: "profession-001", label: "Maçon", year: 1900, attestations: [{ id: "att-e" }] }]
    });
    const entry = { id: "profession-001", label: "Maçon", year: 1900, attestations: [{ id: "att-e" }] };
    await expectPermissionDenied(updateDoc(person("e"), {
      professions: [{ ...entry, year: 1904 }]
    }));
    await invokeBusinessCommand("profession.legacy-edit", {
      action: "revise", personId: "diff-r2-e", entryId: entry.id,
      expectedFingerprint: stableTestValue({ id: entry.id, label: entry.label, year: entry.year }), entry: { label: "Maçon", year: 1904 },
      eventId: "diff-r2-e-event",
      reason: "Correction métier via callable"
    });
  }, async () => {
    const entry = (await getDoc(person("e"))).data().professions[0];
    assert.equal(entry.id, "profession-001");
    assert.equal(entry.year, 1904);
    assert.equal(entry.attestations[0].id, "att-e");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "diff-r2-e-event"))).data().eventType, "legacy.profession.revise");
  });

  await runCase("F ajout attestation", "f", async () => {
    await setDoc(person("f"), {
      firstName: "Fictive", lastName: "F",
      professions: [{ id: "profession-f", label: "Boulanger", attestations: [] }]
    });
    const entry = { id: "profession-f", label: "Boulanger", attestations: [] };
    await expectPermissionDenied(updateDoc(person("f"), {
      professions: [{ ...entry, attestations: [{ id: "att-f" }] }]
    }));
    await invokeBusinessCommand("profession.legacy-edit", {
      action: "add-attestation", personId: "diff-r2-f", entryId: entry.id,
      expectedFingerprint: stableTestValue({ id: entry.id, label: entry.label }),
      attestation: { id: "att-f" }, eventId: "diff-r2-f-event",
      reason: "Ajout métier d’attestation via callable"
    });
  }, async () => {
    assert.equal((await getDoc(person("f"))).data().professions[0].attestations[0].id, "att-f");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "diff-r2-f-event"))).data().eventType, "legacy.profession.add-attestation");
  });

  await runCase("G suppression destructive refusée", "g", async () => {
    await setDoc(person("g"), {
      firstName: "Fictive", lastName: "G",
      professions: [{ id: "profession-g", label: "Tisserand", attestations: [{ id: "att-g" }] }]
    });
    await expectPermissionDenied(updateDoc(person("g"), { professions: [] }));
  }, async () => assert.equal((await getDoc(person("g"))).data().professions[0].attestations[0].id, "att-g"));

  await runCase("K suppression legacy sans justificatif via commande", "k", async () => {
    const entry = { id: "profession-k", label: "Fileuse", year: 1901, attestations: [] };
    await setDoc(person("k"), { firstName: "Fictive", lastName: "K", professions: [entry] });
    await expectPermissionDenied(updateDoc(person("k"), { professions: [] }));
    await invokeBusinessCommand("profession.legacy-edit", {
      action: "delete", personId: "diff-r2-k", entryId: entry.id,
      expectedFingerprint: stableTestValue({ id: entry.id, label: entry.label, year: entry.year }),
      eventId: "diff-r2-k-event", reason: "Suppression métier d’une profession fictive"
    });
  }, async () => {
    assert.deepEqual((await getDoc(person("k"))).data().professions, []);
    assert.equal((await getDoc(doc(db, "genealogyEvents", "diff-r2-k-event"))).data().eventType, "legacy.profession.delete");
  });

  await runCase("H modification légitime foyer", "h", async () => {
    await setDoc(family("h"), {
      partnerIds: ["parent-h-1", "parent-h-2"], childIds: ["child-h"],
      parentChildLinks: [{ parentId: "parent-h-1", childId: "child-h", type: "biological" }],
      marriageAttestations: [{ id: "marriage-h" }], unionPlace: "Rome"
    });
    await updateDoc(family("h"), { unionPlace: "Turin" });
  }, async () => assert.equal((await getDoc(family("h"))).data().unionPlace, "Turin"));

  await runCase("I suppression relation dangereuse refusée", "i", async () => {
    await setDoc(family("i"), {
      partnerIds: ["parent-i-1", "parent-i-2"], childIds: [],
      marriageAttestations: [{ id: "marriage-i" }]
    });
    await expectPermissionDenied(updateDoc(family("i"), {
      partnerIds: ["parent-i-1"], marriageAttestations: []
    }));
  }, async () => {
    const saved = (await getDoc(family("i"))).data();
    assert.equal(saved.partnerIds.length, 2);
    assert.equal(saved.marriageAttestations[0].id, "marriage-i");
  });

  await runCase("J modification référence arbre", "j", async () => {
    await setDoc(doc(db, "trees", "diff-r2-tree-j"), validTreeRecord("Arbre différentiel fictif"));
    await setDoc(person("j"), { firstName: "Fictive", lastName: "J" });
    await updateDoc(person("j"), { treeId: "diff-r2-tree-j" });
  }, async () => assert.equal((await getDoc(person("j"))).data().treeId, "diff-r2-tree-j"));
});

// ─── DOCUMENT CHUNKS (binaire) ──────────────────────────────────────────────
test("V95 A12 : une préparation binaire est privée et bloque les écritures directes concurrentes", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const suffix = randomUUID().replaceAll("-", "");
  const personId = `v95fileperson${suffix}`, documentId = `v95filedocument${suffix}`, version = `v95fileversion${suffix}`;
  const bytes = Buffer.from("fragment strictement synthétique");
  await setDoc(doc(db, "people", personId), { firstName: "Préparation", lastName: "Synthétique" });
  await invokeBusinessCommand("person.file-begin", { documentId, personId, version, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), fileName: "preuve.png", mimeType: "image/png" });
  await invokeBusinessCommand("person.file-chunk", { documentId, version, index: 0, base64: bytes.toString("base64") });
  const chunk = doc(db, "documentChunks", documentChunkId(documentId, version, 0));
  assert.equal((await getDoc(chunk)).exists(), true, "le propriétaire approuvé peut relire sa préparation");
  await expectDenied(setDoc(doc(db, "documents", documentId), { title: "Publication directe interdite" }));
  await expectDenied(setDoc(doc(db, "documentChunks", documentChunkId(documentId, version, 1)), {
    documentId, version, index: 1, data: Bytes.fromUint8Array(new Uint8Array([1]))
  }));
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(getDoc(chunk));
  await expectDenied(getDoc(doc(db, "personFilePreparations", documentId)));
  await expectDenied(setDoc(doc(db, "documents", documentId), { title: "Publication directe interdite" }));
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await invokeBusinessCommand("person.file-seal", { documentId, version });
  assert.equal((await getDoc(doc(db, "documents", documentId))).exists(), false,
    "le scellement ne publie pas de document");
  await invokeBusinessCommand("person.edit-session", {
    personId, expected: {}, changes: {}, familyChanges: [], eventId: `v95filesession${suffix}`,
    reason: "Publication synthétique de fichier",
    documentOperations: [{ action: "create", id: documentId, filePreparationVersion: version,
      data: { title: "Fichier synthétique", type: "Document", date: "", notes: "", externalUrl: "",
        personIds: [personId], place: "" } }]
  });
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  assert.deepEqual((await getDoc(chunk)).data().data.toUint8Array(), new Uint8Array(bytes),
    "après publication atomique, un membre approuvé peut relire le fragment");
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  // Aucun fragment n’est supprimé ; l’émulateur fictif est éphémère.
});

test("chunks : un bloc de 700 Ko exact est accepté et relu octet pour octet", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const bytes = new Uint8Array(FILE_CHUNK_BYTES);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) % 256;
  const chunkId = documentChunkId("doc-bordure", "v1", 0);
  await setDoc(doc(db, "documentChunks", chunkId), {
    documentId: "doc-bordure",
    version: "v1",
    index: 0,
    data: Bytes.fromUint8Array(bytes)
  });
  const snap = await getDoc(doc(db, "documentChunks", chunkId));
  assert.deepEqual(snap.data().data.toUint8Array(), bytes);
  await expectDenied(deleteDoc(doc(db, "documentChunks", chunkId)));
});

test("chunks : un bloc de 700 Ko + 1 octet est refusé", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "documentChunks", "chunk-trop-gros"), {
    documentId: "doc-x",
    version: "v1",
    index: 0,
    data: Bytes.fromUint8Array(new Uint8Array(FILE_CHUNK_BYTES + 1))
  }));
});

test("chunks : un fichier de 1,5 Mo en 3 blocs relu via le pipeline de lecture (concat/collect)", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const taille = 1_550_000;
  const bytes = new Uint8Array(taille);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 131) % 256;
  const parties = splitBytesIntoChunks(bytes, FILE_CHUNK_BYTES);
  assert.equal(parties.length, Math.ceil(taille / FILE_CHUNK_BYTES));
  const documentId = "doc-multiblocs";
  const version = "v3";
  for (let index = 0; index < parties.length; index++) {
    await setDoc(doc(db, "documentChunks", documentChunkId(documentId, version, index)), {
      documentId,
      version,
      index,
      data: Bytes.fromUint8Array(parties[index])
    });
  }
  const reads = [];
  for (let index = 0; index < parties.length; index++) reads.push(getDoc(doc(db, "documentChunks", documentChunkId(documentId, version, index))));
  const snapshots = await Promise.all(reads);
  const reconstruit = concatByteArrays(snapshots.map(s => s.data().data.toUint8Array()));
  assert.deepEqual(reconstruit, bytes);
  for (let index = 0; index < parties.length; index++) await expectDenied(deleteDoc(doc(db, "documentChunks", documentChunkId(documentId, version, index))));
  const afterAttempts = await Promise.all(parties.map((_, index) => getDoc(doc(db, "documentChunks", documentChunkId(documentId, version, index)))));
  assert.deepEqual(
    concatByteArrays(afterAttempts.map(snapshot => snapshot.data().data.toUint8Array())),
    bytes,
    "l’original complet reste reconstructible octet pour octet après les tentatives de suppression"
  );
});

test("chunks : remplacement et purge des anciennes versions refusés par les règles", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const documentId = "doc-remplacement";
  const v1 = "v1", v2 = "v2";
  for (let index = 0; index < 3; index++) {
    await setDoc(doc(db, "documentChunks", documentChunkId(documentId, v1, index)), {
      documentId, version: v1, index, data: Bytes.fromUint8Array(new Uint8Array([index]))
    });
  }
  await setDoc(doc(db, "documents", documentId), { title: "Ancien", storageMode: "firestore-chunks", chunkVersion: v1, chunkCount: 3, storedSize: 3 });
  // Remplacement : nouvelle version, puis suppression de l'ancienne.
  await setDoc(doc(db, "documentChunks", documentChunkId(documentId, v2, 0)), {
    documentId, version: v2, index: 0, data: Bytes.fromUint8Array(new Uint8Array([42]))
  });
  await expectDenied(setDoc(doc(db, "documents", documentId), { title: "Nouveau", storageMode: "firestore-chunks", chunkVersion: v2, chunkCount: 1, storedSize: 1 }));
  for (const [field, value] of Object.entries({
    fileName: "remplacement.pdf",
    fileSize: 99,
    storedSize: 99,
    mimeType: "application/octet-stream",
    compressed: true,
    storageMode: "external",
    chunkVersion: v2,
    chunkCount: 1,
    fileData: "AA==",
    fileUrl: "https://example.invalid/autre",
    storagePath: "autre/fichier"
  })) {
    await expectDenied(updateDoc(doc(db, "documents", documentId), { [field]: value }));
  }
  await updateDoc(doc(db, "documents", documentId), { title: "Métadonnée indépendante corrigée" });
  for (let index = 0; index < 3; index++) await expectDenied(deleteDoc(doc(db, "documentChunks", documentChunkId(documentId, v1, index))));
  const metadata = (await getDoc(doc(db, "documents", documentId))).data();
  assert.equal(metadata.chunkVersion, v1);
  assert.equal(metadata.title, "Métadonnée indépendante corrigée");
  assert.equal((await getDoc(doc(db, "documentChunks", documentChunkId(documentId, v1, 0)))).exists(), true);
  assert.deepEqual((await getDoc(doc(db, "documentChunks", documentChunkId(documentId, v2, 0)))).data().data.toUint8Array(), new Uint8Array([42]));
  await expectDenied(deleteDoc(doc(db, "documents", documentId)));
  await expectDenied(deleteDoc(doc(db, "documentChunks", documentChunkId(documentId, v2, 0))));
});

test("chunks : fragment immuable même pour admin et en batch, création distincte autorisée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "documentChunks", documentChunkId("doc-immutable", "v1", 0));
  const original = {
    documentId: "doc-immutable",
    version: "v1",
    index: 0,
    data: Bytes.fromUint8Array(new Uint8Array([11, 22, 33]))
  };
  await setDoc(ref, original);

  await expectPermissionDenied(updateDoc(ref, {
    data: Bytes.fromUint8Array(new Uint8Array([99]))
  }));
  await expectPermissionDenied(setDoc(ref, {
    ...original,
    data: Bytes.fromUint8Array(new Uint8Array([98]))
  }));
  await expectPermissionDenied(setDoc(ref, {
    data: Bytes.fromUint8Array(new Uint8Array([97]))
  }, { merge: true }));
  await expectPermissionDenied(updateDoc(ref, { data: deleteField() }));
  await expectPermissionDenied(updateDoc(ref, {
    data: Bytes.fromUint8Array(new Uint8Array())
  }));
  await expectPermissionDenied(updateDoc(ref, {
    documentId: "autre-document"
  }));
  const concurrent = await Promise.allSettled([
    updateDoc(ref, { version: "v2" }),
    setDoc(ref, { ...original, index: 9 })
  ]);
  assert.ok(concurrent.every(result => result.status === "rejected"), "les mutations concurrentes du fragment existant sont refusées");
  const batch = writeBatch(db);
  batch.update(ref, { documentId: "autre-document", data: Bytes.fromUint8Array(new Uint8Array([0])) });
  await expectPermissionDenied(batch.commit());

  const stored = (await getDoc(ref)).data();
  assert.equal(stored.documentId, original.documentId);
  assert.equal(stored.version, original.version);
  assert.equal(stored.index, original.index);
  assert.deepEqual(stored.data.toUint8Array(), new Uint8Array([11, 22, 33]));

  const next = doc(db, "documentChunks", documentChunkId("doc-immutable", "v2", 0));
  await setDoc(next, { ...original, version: "v2", data: Bytes.fromUint8Array(new Uint8Array([44])) });
  assert.deepEqual((await getDoc(next)).data().data.toUint8Array(), new Uint8Array([44]));
});

// ─── DOCUMENTS ──────────────────────────────────────────────────────────────
test("documents : création et lecture; suppression physique refusée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "documents", "document-test-a");
  await setDoc(ref, { title: "Extrait de naissance", type: "Extrait", fileName: "acte.pdf", mimeType: "application/pdf", personIds: ["person-test-valide"], notes: "lisible" });
  const snap = await getDoc(ref);
  assert.equal(snap.exists(), true);
  assert.equal(snap.data().fileName, "acte.pdf");
  await expectDenied(deleteDoc(ref));
  assert.equal((await getDoc(ref)).exists(), true);
});

test("SECURITE 8B : un contributeur garde les droits documents historiques mais ne peut pas modifier une preuve officielle", async () => {
  const legacyDocumentId = "lot8b-legacy-document-contributor";
  const legacyChunkId = documentChunkId(legacyDocumentId, "legacy-v1", 0);
  const officialProofId = "lot8b-official-proof-guard";
  const documentRef = doc(db, "documents", legacyDocumentId);
  const chunkRef = doc(db, "documentChunks", legacyChunkId);
  const proofRef = doc(db, "genealogyProofs", officialProofId);

  try {
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    await setDoc(documentRef, { title: "Fixture historique de sécurité", notes: "Document témoin" });
    const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
    await store.createOfficial({
      type: "proof", id: officialProofId, revisionId: "lot8b-proof-revision", eventId: "lot8b-proof-event",
      data: { id: officialProofId, factId: "fact-fixture", factType: "birth.date", technicalStatus: "active" },
      reason: "Fixture locale de sécurité", actorUid: adminUid
    });
    await signOutAll();
    await expectDenied(getDoc(documentRef));
    const pendingEmail = "documents-pending-emulator@test-fictif.fr";
    const pendingCredential = await createUserWithEmailAndPassword(auth, pendingEmail, "documents-pending-123");
    await setDoc(doc(db, "users", pendingCredential.user.uid), {
      email: pendingEmail, displayName: "Documents pending", photo: "", role: "member", status: "pending"
    });
    await expectDenied(getDoc(documentRef));
    await expectDenied(setDoc(doc(db, "documents", "lot8b-pending-document"), { title: "Création pending refusée" }));
    await expectDenied(updateDoc(documentRef, { notes: "écriture refusée" }));
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    await updateDoc(documentRef, { notes: "Modifiable par un contributeur approuvé selon la règle historique" });
    await setDoc(chunkRef, { documentId: legacyDocumentId, version: "legacy-v1", index: 0, data: Bytes.fromUint8Array(new Uint8Array([1, 2, 3])) });
    assert.equal((await getDoc(documentRef)).data().notes, "Modifiable par un contributeur approuvé selon la règle historique");
    await expectDenied(updateDoc(proofRef, { data: { id: officialProofId, factId: "fact-fixture", technicalStatus: "historical" }, version: 2, revisionId: "lot8b-other-revision", updatedAt: serverTimestamp(), updatedBy: memberUid, eventId: "lot8b-other-event" }));
    await expectDenied(deleteDoc(documentRef));
    await expectDenied(deleteDoc(chunkRef));
  } finally {
    await signOutAll();
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    await deleteDoc(documentRef).catch(() => {});
    await deleteDoc(chunkRef).catch(() => {});
    await deleteDoc(proofRef).catch(() => {});
  }
});

// ─── TÂCHES ─────────────────────────────────────────────────────────────────
test("tâches : création, mise à jour et suppression par un membre approuvé", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const ref = doc(db, "tasks", "task-test-a");
  await setDoc(ref, { title: "Relancer les archives", status: "todo", priority: "high" });
  assert.equal((await getDoc(ref)).data().status, "todo");
  await updateDoc(ref, { status: "done", updatedAt: new Date().toISOString() });
  assert.equal((await getDoc(ref)).data().status, "done");
  await deleteDoc(ref);
  assert.equal((await getDoc(ref)).exists(), false);
});

// ─── UTILISATEURS / DROITS / RÔLES ─────────────────────────────────────────
test("users : un membre ne peut pas lire le profil d'un autre membre", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(getDoc(doc(db, "users", adminUid)));
});

test("users : un admin peut lire tous les profils", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  assert.equal((await getDoc(doc(db, "users", memberUid))).data().status, "approved");
});

test("users : auto-inscription d'un nouveau membre en attente via users/{uid}", async () => {
  await signOutAll();
  const nouveau = await createUserWithEmailAndPassword(auth, "nouveau-emulator@test-fictif.fr", "nouveau-fictif-123");
  const uid = nouveau.user.uid;
  await setDoc(doc(db, "users", uid), { email: "nouveau-emulator@test-fictif.fr", displayName: "Nouveau Membre", photo: "", role: "member", status: "pending" });
  // Un membre en attente n'est pas encore approuvé.
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const personne = doc(db, "people", "person-attente-lue");
  await setDoc(personne, { lastName: "Test", firstName: "X" });
  await signOutAll();
  await signIn(uid, "nouveau-emulator@test-fictif.fr", "nouveau-fictif-123");
  await expectDenied(getDoc(personne));
  // L'admin l'approuve, puis le nouveau membre accède aux personnes.
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", uid), { email: "nouveau-emulator@test-fictif.fr", displayName: "Nouveau Membre", photo: "", role: "member", status: "approved" });
  await signIn(uid, "nouveau-emulator@test-fictif.fr", "nouveau-fictif-123");
  assert.equal((await getDoc(personne)).exists(), true);
});

test("users : un utilisateur ne peut pas s'auto-attribuer le rôle admin", async () => {
  await signOutAll();
  const curieux = await createUserWithEmailAndPassword(auth, "curieux-emulator@test-fictif.fr", "curieux-fictif-123");
  await setDoc(doc(db, "users", curieux.user.uid), { email: "curieux-emulator@test-fictif.fr", displayName: "Curieux", photo: "", role: "member", status: "pending" });
  await expectDenied(updateDoc(doc(db, "users", curieux.user.uid), { role: "admin", status: "approved" }));
});

test("users : le profil doit respecter validUser (role inconnu refusé)", async () => {
  await signOutAll();
  const suspect = await createUserWithEmailAndPassword(auth, "suspect-emulator@test-fictif.fr", "suspect-fictif-123");
  await expectDenied(setDoc(doc(db, "users", suspect.user.uid), { email: "suspect-emulator@test-fictif.fr", displayName: "R", photo: "", role: "superuser", status: "approved" }));
});

test("settings/access : la suppression est refusée même pour l'admin", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(deleteDoc(doc(db, "settings", "access")));
});

test("settings/access : la mise à jour est refusée même pour l'admin", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(updateDoc(doc(db, "settings", "access"), { primaryAdminUid: "quelqu-un-dautre" }));
});

test("people : un membre approuvé peut écrire une personne (règle item : isApproved => write)", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const ref = doc(db, "people", "person-ecriture-membre");
  await setDoc(ref, { lastName: "Test", firstName: "X" });
  assert.equal((await getDoc(ref)).exists(), true);
  await deleteEmulatorFixture(["people", "person-ecriture-membre"]);
});

test("catch-all : écriture dans une collection inconnue refusée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(setDoc(doc(db, "inconnue", "doc"), { nimporte: 1 }));
});

// ─── Anciennes collections Démarches : refus par catch-all ──────────────────
const LEGACY_DOSSIER_ID = "legacy-procedure-emulator-test";
const LEGACY_ABSENT_DOSSIER_ID = "legacy-procedure-parent-absent-test";
const LEGACY_ACTION_ID = "legacy-action-emulator-test";
const LEGACY_ORPHAN_ACTION_ID = "legacy-orphan-action-emulator-test";
const LEGACY_DOSSIER_FIELDS = { title: "Dossier émulateur", type: "research", status: "prepare" };
const LEGACY_ACTION_FIELDS = { type: "note", date: "2026-01-02", text: "Action émulateur" };

async function seedLegacyDocument(pathSegments, fields) {
  const url = `http://${HOST}:${EMULATOR_PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/${pathSegments.map(encodeURIComponent).join("/")}`;
  const typedFields = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { stringValue: value }]));
  const response = await fetch(url, {
    method: "PATCH",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: JSON.stringify({ fields: typedFields })
  });
  assert.equal(response.ok, true, `fixture Démarches créée dans l'émulateur local : HTTP ${response.status}`);
}

async function removeLegacyDocument(pathSegments) {
  const url = `http://${HOST}:${EMULATOR_PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/${pathSegments.map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, { method: "DELETE", headers: { Authorization: "Bearer owner" } });
  assert.equal(response.ok, true, `fixture Démarches nettoyée dans l'émulateur local : HTTP ${response.status}`);
}

async function assertLegacyPathsDeniedForCurrentUser() {
  const dossierRef = doc(db, "procedures", LEGACY_DOSSIER_ID);
  const actionRef = doc(db, "procedures", LEGACY_DOSSIER_ID, "actions", LEGACY_ACTION_ID);
  const orphanActionRef = doc(db, "procedures", LEGACY_ABSENT_DOSSIER_ID, "actions", LEGACY_ORPHAN_ACTION_ID);
  const newDossierRef = doc(db, "procedures", `${LEGACY_DOSSIER_ID}-new`);
  const newActionRef = doc(db, "procedures", `${LEGACY_DOSSIER_ID}-new`, "actions", `${LEGACY_ACTION_ID}-new`);

  await expectPermissionDenied(getDoc(dossierRef));
  await expectPermissionDenied(getDocs(collection(db, "procedures")));
  await expectPermissionDenied(getDoc(actionRef));
  await expectPermissionDenied(getDocs(collection(db, "procedures", LEGACY_DOSSIER_ID, "actions")));
  await expectPermissionDenied(getDoc(orphanActionRef));
  await expectPermissionDenied(getDocs(collection(db, "procedures", LEGACY_ABSENT_DOSSIER_ID, "actions")));

  await expectPermissionDenied(setDoc(newDossierRef, LEGACY_DOSSIER_FIELDS));
  await expectPermissionDenied(updateDoc(dossierRef, { status: "done" }));
  await expectPermissionDenied(deleteDoc(dossierRef));
  await expectPermissionDenied(setDoc(newActionRef, LEGACY_ACTION_FIELDS));
  await expectPermissionDenied(updateDoc(actionRef, { text: "mise à jour interdite" }));
  await expectPermissionDenied(deleteDoc(actionRef));
  await expectPermissionDenied(setDoc(orphanActionRef, LEGACY_ACTION_FIELDS));
  await expectPermissionDenied(updateDoc(orphanActionRef, { text: "mise à jour orpheline interdite" }));
  await expectPermissionDenied(deleteDoc(orphanActionRef));
}

test("anciens chemins Démarches : lecture, liste, création, mise à jour et suppression refusées sans connexion", async () => {
  await signOutAll();
  await assertLegacyPathsDeniedForCurrentUser();
});

test("anciens chemins Démarches : accès refusé à un utilisateur en attente", async () => {
  await signOutAll();
  const email = "legacy-pending-emulator@test-fictif.fr";
  const credential = await createUserWithEmailAndPassword(auth, email, "legacy-pending-fictif-123");
  await setDoc(doc(db, "users", credential.user.uid), { email, displayName: "Legacy pending", photo: "", role: "member", status: "pending" });
  await assertLegacyPathsDeniedForCurrentUser();
});

test("anciens chemins Démarches : accès refusé même à l'admin principal", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    await seedLegacyDocument(["procedures", LEGACY_DOSSIER_ID], LEGACY_DOSSIER_FIELDS);
    await seedLegacyDocument(["procedures", LEGACY_DOSSIER_ID, "actions", LEGACY_ACTION_ID], LEGACY_ACTION_FIELDS);
    await seedLegacyDocument(["procedures", LEGACY_ABSENT_DOSSIER_ID, "actions", LEGACY_ORPHAN_ACTION_ID], LEGACY_ACTION_FIELDS);
    await assertLegacyPathsDeniedForCurrentUser();
  } finally {
    await signOutAll();
    await removeLegacyDocument(["procedures", LEGACY_DOSSIER_ID, "actions", LEGACY_ACTION_ID]);
    await removeLegacyDocument(["procedures", LEGACY_ABSENT_DOSSIER_ID, "actions", LEGACY_ORPHAN_ACTION_ID]);
    await removeLegacyDocument(["procedures", LEGACY_DOSSIER_ID]);
  }
});

test("anciens chemins Démarches : accès refusé à un membre approuvé", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await assertLegacyPathsDeniedForCurrentUser();
});

// ─── USERS — LISTE POUR LE SÉLECTEUR RESPONSABLE ──────────────────────────
// Règle testée : allow list: if isAdmin() || (isApproved() && resource.data.status == 'approved');

test("users : membre approuvé peut lister les utilisateurs via la requête du dropdown", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const q = query(collection(db, "users"), where("status", "==", "approved"));
  const snap = await getDocs(q);
  assert.ok(snap.size >= 1, "au moins l'admin et le membre approuvé");
  const emails = snap.docs.map(d => d.data().email);
  assert.ok(emails.includes(ADMIN_EMAIL), "admin présent");
  assert.ok(emails.includes(MEMBER_EMAIL), "membre présent");
});

test("users : membre approuvé ne récupère pas pending/suspended/rejected via la requête approved", async () => {
  // Créer un compte pending pour vérifier qu'il n'apparaît pas dans la requête approved
  await signOutAll();
  const pending = await createUserWithEmailAndPassword(auth, "pending-list-emulator@test-fictif.fr", "pending-list-123");
  await setDoc(doc(db, "users", pending.user.uid), { email: "pending-list-emulator@test-fictif.fr", displayName: "Pending List", photo: "", role: "member", status: "pending" });
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const q = query(collection(db, "users"), where("status", "==", "approved"));
  const snap = await getDocs(q);
  const emails = snap.docs.map(d => d.data().email);
  assert.ok(!emails.includes("pending-list-emulator@test-fictif.fr"), "pending absent de la requête approved");
  assert.ok(!emails.some(e => ["suspended-emulator@test-fictif.fr", "suspect-emulator@test-fictif.fr"].includes(e)), "suspended/rejected absent");
});

test("users : admin conserve le comportement existant (peut lister tous les utilisateurs)", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const snap = await getDocs(collection(db, "users"));
  assert.ok(snap.size >= 2, "admin voit tous les utilisateurs");
});

test("users : non authentifié ne peut pas lister les utilisateurs", async () => {
  await signOutAll();
  await expectDenied(getDocs(collection(db, "users")));
  await expectDenied(getDocs(query(collection(db, "users"), where("status", "==", "approved"))));
});

test("users : compte pending ne peut pas lister les utilisateurs", async () => {
  await signOutAll();
  const np = await createUserWithEmailAndPassword(auth, "pending-nolist@test-fictif.fr", "pending-nolist-123");
  await setDoc(doc(db, "users", np.user.uid), { email: "pending-nolist@test-fictif.fr", displayName: "Pending NoList", photo: "", role: "member", status: "pending" });
  await signIn(np.user.uid, "pending-nolist@test-fictif.fr", "pending-nolist-123");
  await expectDenied(getDocs(collection(db, "users")));
  await expectDenied(getDocs(query(collection(db, "users"), where("status", "==", "approved"))));
});

test("users : compte suspended ne peut pas lister les utilisateurs", async () => {
  // Le compte crée son propre profil en pending, puis l'admin le suspend
  await signOutAll();
  const susp = await createUserWithEmailAndPassword(auth, "suspended-nolist@test-fictif.fr", "suspended-nolist-123");
  await setDoc(doc(db, "users", susp.user.uid), { email: "suspended-nolist@test-fictif.fr", displayName: "Suspended NoList", photo: "", role: "member", status: "pending" });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", susp.user.uid), { status: "suspended" });
  await signIn(susp.user.uid, "suspended-nolist@test-fictif.fr", "suspended-nolist-123");
  await expectDenied(getDocs(collection(db, "users")));
  await expectDenied(getDocs(query(collection(db, "users"), where("status", "==", "approved"))));
});

test("users : compte rejected ne peut pas lister les utilisateurs", async () => {
  await signOutAll();
  const rej = await createUserWithEmailAndPassword(auth, "rejected-nolist@test-fictif.fr", "rejected-nolist-123");
  await setDoc(doc(db, "users", rej.user.uid), { email: "rejected-nolist@test-fictif.fr", displayName: "Rejected NoList", photo: "", role: "member", status: "pending" });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", rej.user.uid), { status: "rejected" });
  await signIn(rej.user.uid, "rejected-nolist@test-fictif.fr", "rejected-nolist-123");
  await expectDenied(getDocs(collection(db, "users")));
});

test("users : membre approuvé peut toujours lire son propre profil (comportement existant)", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const snap = await getDoc(doc(db, "users", memberUid));
  assert.equal(snap.exists(), true);
  assert.equal(snap.data().status, "approved");
});

test("users : membre approuvé ne peut pas lire le profil d'un autre membre (comportement existant)", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(getDoc(doc(db, "users", adminUid)));
});

// ─── MULTI-ARBRES — foundations (uniquement émulateur local) ───────────────
const TREE_FIXTURE_ID = "tree-multi-fixture";
const TREE_ATOMIC_ID = "tree-atomic-fixture";
const TREE_EMPTY_ID = "tree-empty-fixture";

function validTreeRecord(name = "Arbre fictif") {
  return {
    name,
    description: "Fixture émulateur uniquement",
    lifecycleState: "active",
    createdAt: new Date(),
    createdBy: adminUid,
    updatedAt: new Date(),
    updatedBy: adminUid
  };
}

async function lockTree(treeRef, token = "emulator-deletion-token-0001") {
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    if (!snapshot.exists()) throw new Error("arbre absent");
    const data = snapshot.data();
    if (data.lifecycleState !== "active" && data.lifecycleState != null) throw new Error("arbre déjà verrouillé");
    transaction.update(treeRef, {
      lifecycleState: "deleting", deletionToken: token,
      deletionStartedAt: new Date(), deletionStartedBy: adminUid,
      updatedAt: new Date(), updatedBy: adminUid
    });
  });
  return token;
}

async function recoverTree(treeRef, expectedToken) {
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    if (!snapshot.exists()) throw new Error("arbre absent");
    const data = snapshot.data();
    if (data.lifecycleState !== "deleting" || data.deletionToken !== expectedToken) throw new Error("jeton modifié");
    transaction.update(treeRef, {
      lifecycleState: "active", deletionToken: deleteField(),
      deletionStartedAt: deleteField(), deletionStartedBy: deleteField(),
      updatedAt: new Date(), updatedBy: adminUid
    });
  });
}

async function seedLegacyTreeWithoutLifecycle(treeId, name) {
  const timestamp = new Date().toISOString();
  const fields = {
    name: { stringValue: name },
    description: { stringValue: "Document historique de l’émulateur" },
    createdAt: { timestampValue: timestamp },
    createdBy: { stringValue: adminUid },
    updatedAt: { timestampValue: timestamp },
    updatedBy: { stringValue: adminUid }
  };
  const url = `http://${HOST}:${EMULATOR_PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/trees/${treeId}`;
  const response = await fetch(url, {
    method: "PATCH",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!response.ok) throw new Error(`Initialisation locale de l’arbre historique refusée : HTTP ${response.status} ${await response.text()}`);
}

test("trees : admin crée/modifie un arbre secondaire valide; main et champs invalides refusés", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "trees", TREE_FIXTURE_ID), validTreeRecord());
  await updateDoc(doc(db, "trees", TREE_FIXTURE_ID), { ...validTreeRecord("Arbre renommé"), updatedAt: new Date() });
  assert.equal((await getDoc(doc(db, "trees", TREE_FIXTURE_ID))).data().name, "Arbre renommé");
  await expectDenied(setDoc(doc(db, "trees", "main"), validTreeRecord("Arbre principal")));
  await expectDenied(setDoc(doc(db, "trees", "tree-empty-name"), validTreeRecord("")));
  await expectDenied(setDoc(doc(db, "trees", "tree-long-name"), validTreeRecord("A".repeat(81))));
  await expectDenied(setDoc(doc(db, "trees", "tree-long-description"), { ...validTreeRecord(), description: "x".repeat(201) }));
  await expectDenied(setDoc(doc(db, "trees", "tree-extra-field"), { ...validTreeRecord(), unexpected: true }));
  await expectDenied(setDoc(doc(db, "trees", "tree-invalid-lifecycle"), { ...validTreeRecord(), lifecycleState: "paused" }));
  const missingLifecycle = { ...validTreeRecord() };
  delete missingLifecycle.lifecycleState;
  await expectDenied(setDoc(doc(db, "trees", "tree-new-missing-lifecycle"), missingLifecycle));
});

test("trees : lecture réservée aux comptes approuvés; membre et comptes pending/suspended refusés", async () => {
  await signOutAll();
  await expectDenied(getDoc(doc(db, "trees", TREE_FIXTURE_ID)));
  await expectDenied(getDocs(collection(db, "trees")));

  const pendingEmail = "tree-pending-emulator@test-fictif.fr";
  await createUserWithEmailAndPassword(auth, pendingEmail, "tree-pending-123");
  const pendingUid = auth.currentUser.uid;
  await setDoc(doc(db, "users", pendingUid), { email: pendingEmail, displayName: "Tree pending", photo: "", role: "member", status: "pending" });
  await expectDenied(getDoc(doc(db, "trees", TREE_FIXTURE_ID)));

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const suspendedEmail = "tree-suspended-emulator@test-fictif.fr";
  await createUserWithEmailAndPassword(auth, suspendedEmail, "tree-suspended-123");
  const suspendedUid = auth.currentUser.uid;
  await setDoc(doc(db, "users", suspendedUid), { email: suspendedEmail, displayName: "Tree suspended", photo: "", role: "member", status: "pending" });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", suspendedUid), { email: suspendedEmail, displayName: "Tree suspended", photo: "", role: "member", status: "suspended" });
  await signIn(suspendedUid, suspendedEmail, "tree-suspended-123");
  await expectDenied(getDoc(doc(db, "trees", TREE_FIXTURE_ID)));

  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  assert.equal((await getDoc(doc(db, "trees", TREE_FIXTURE_ID))).data().name, "Arbre renommé");
  assert.ok((await getDocs(collection(db, "trees"))).size >= 1, "un compte approuvé peut lister les arbres");
});

test("trees : seuls les admins peuvent créer/modifier et aucune suppression n'est permise", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(setDoc(doc(db, "trees", "tree-member-create"), validTreeRecord()));
  await expectDenied(updateDoc(doc(db, "trees", TREE_FIXTURE_ID), { name: "Modification membre", updatedAt: new Date(), updatedBy: memberUid }));
  await expectDenied(deleteDoc(doc(db, "trees", TREE_FIXTURE_ID)));

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "trees", TREE_EMPTY_ID), validTreeRecord("Arbre vide"));
  // Refusé même vide : les règles seules ne savent pas vérifier qu'aucune personne
  // n'a treeId=tree-empty-fixture. Une future suppression nécessite un protocole sûr.
  await expectDenied(deleteDoc(doc(db, "trees", TREE_EMPTY_ID)));
  await expectDenied(deleteDoc(doc(db, "trees", TREE_FIXTURE_ID)));
});

test("cycle de vie : arbre vide supprimé après verrou, relecture du jeton et requête serveur exhaustive", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const treeRef = doc(db, "trees", "tree-lifecycle-empty");
  await setDoc(treeRef, validTreeRecord("Arbre vide lifecycle"));
  const token = await lockTree(treeRef, "emulator-empty-delete-token-001");
  const members = await getDocs(query(collection(db, "people"), where("treeId", "==", treeRef.id)));
  assert.equal(members.empty, true);
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    assert.equal(snapshot.data().lifecycleState, "deleting");
    assert.equal(snapshot.data().deletionToken, token);
    transaction.delete(treeRef);
  });
  assert.equal((await getDoc(treeRef)).exists(), false);
});

test("compatibilité Firestore : un arbre historique sans lifecycleState reste actif et verrouillable", async () => {
  const treeId = "tree-lifecycle-legacy";
  const treeRef = doc(db, "trees", treeId);
  const personRef = doc(db, "people", "tree-lifecycle-legacy-member");
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await seedLegacyTreeWithoutLifecycle(treeId, "Arbre historique sans état");
  assert.equal((await getDoc(treeRef)).data().lifecycleState, undefined);
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await setDoc(personRef, { firstName: "Historique", lastName: "Compatible", treeId });
  assert.equal((await getDoc(personRef)).data().treeId, treeId, "création historique compatible dans l’arbre sans état");
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const token = await lockTree(treeRef, "emulator-legacy-lock-token-001");
  assert.equal((await getDoc(treeRef)).data().lifecycleState, "deleting");
  await recoverTree(treeRef, token);
  assert.equal((await getDoc(treeRef)).data().lifecycleState, "active");
});

test("barrière lifecycle : bloque toute nouvelle destination, conserve les éditions ordinaires et autorise les sorties", async () => {
  const treeRef = doc(db, "trees", "tree-lifecycle-barrier");
  const memberRef = doc(db, "people", "tree-lifecycle-existing-member");
  const hiddenRef = doc(db, "people", "tree-lifecycle-hidden-member");
  const unassignedRef = doc(db, "people", "tree-lifecycle-unassigned");
  const individualTransferRef = doc(db, "people", "tree-lifecycle-individual-transfer");
  const incomingRef = doc(db, "people", "tree-lifecycle-incoming");
  const multiARef = doc(db, "people", "tree-lifecycle-multi-a");
  const multiBRef = doc(db, "people", "tree-lifecycle-multi-b");
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(treeRef, validTreeRecord("Arbre barrière"));
  await setDoc(memberRef, { firstName: "Déjà", lastName: "Affecté", treeId: treeRef.id });
  await setDoc(hiddenRef, { firstName: "Masquée", lastName: "Affectée", treeId: treeRef.id, inTree: false });
  await setDoc(unassignedRef, { firstName: "Sans", lastName: "Arbre", treeId: "", treeAssignmentState: "unassigned" });
  await setDoc(individualTransferRef, { firstName: "Transfert", lastName: "Individuel" });
  await setDoc(multiARef, { firstName: "Multi A", lastName: "Fictif" });
  await setDoc(multiBRef, { firstName: "Multi B", lastName: "Fictif" });
  const beforeLock = await getDocs(query(collection(db, "people"), where("treeId", "==", treeRef.id)));
  assert.equal(beforeLock.size, 2, "la fiche masquée compte, la personne sans arbre ne compte pas");

  const token = await lockTree(treeRef, "emulator-barrier-token-001");
  await expectDenied(updateDoc(treeRef, { name: "Renommage interdit pendant le verrou", updatedAt: new Date(), updatedBy: adminUid }));
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(setDoc(incomingRef, { firstName: "Arrivée", lastName: "Refusée", treeId: treeRef.id }));
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  // 4C : main → destination verrouillée refusé avant toute écriture.
  await expectDenied(updateDoc(individualTransferRef, { treeId: treeRef.id }));
  assert.equal((await getDoc(individualTransferRef)).data().treeId, undefined);
  await updateDoc(memberRef, { firstName: "Édition permise" });
  assert.equal((await getDoc(memberRef)).data().treeId, treeRef.id, "édition métier autorisée sans changement d’appartenance");
  // Une fiche réellement dans l'arbre peut en sortir vers main ou Aucun arbre.
  await updateDoc(memberRef, { treeId: "main" });
  await updateDoc(hiddenRef, { treeId: "", treeAssignmentState: "unassigned" });
  assert.equal((await getDoc(memberRef)).data().treeId, "main");
  assert.equal((await getDoc(hiddenRef)).data().treeAssignmentState, "unassigned");

  // 4F : unassigned → arbre verrouillé refusé.
  await expectDenied(updateDoc(unassignedRef, { treeId: treeRef.id, treeAssignmentState: deleteField() }));
  // 4D : transaction multi-document entièrement refusée, aucune écriture partielle.
  await expectDenied(runTransaction(db, async transaction => {
    await Promise.all([transaction.get(multiARef), transaction.get(multiBRef)]);
    transaction.update(multiARef, { treeId: treeRef.id });
    transaction.update(multiBRef, { treeId: treeRef.id });
  }));
  assert.equal((await getDoc(multiARef)).data().treeId, undefined);
  assert.equal((await getDoc(multiBRef)).data().treeId, undefined);

  // La tentative ayant vu les deux membres réactive l'arbre uniquement avec son jeton.
  await recoverTree(treeRef, token);
  assert.equal((await getDoc(treeRef)).data().lifecycleState, "active");
  assert.equal("deletionToken" in (await getDoc(treeRef)).data(), false);
});

test("transition lifecycle : admin seulement, jeton, récupération conditionnelle et suppression finale", async () => {
  const treeRef = doc(db, "trees", "tree-lifecycle-recovery");
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(treeRef, validTreeRecord("Arbre secondaire"));
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(updateDoc(treeRef, {
    lifecycleState: "deleting", deletionToken: "member-forbidden-token",
    deletionStartedAt: new Date(), deletionStartedBy: memberUid,
    updatedAt: new Date(), updatedBy: memberUid
  }));

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const token = await lockTree(treeRef, "emulator-recovery-token-001");
  await assert.rejects(lockTree(treeRef, "emulator-recovery-token-duplicate"), /arbre déjà verrouillé/);
  await assert.rejects(recoverTree(treeRef, "jeton-perime-invalide"), /jeton modifié/);
  assert.equal((await getDoc(treeRef)).data().deletionToken, token, "un jeton incorrect ne lève pas le verrou");
  await recoverTree(treeRef, token);
  assert.equal((await getDoc(treeRef)).data().lifecycleState, "active");
  await assert.rejects(runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    if (!snapshot.exists() || snapshot.data().lifecycleState !== "deleting" || snapshot.data().deletionToken !== token) {
      throw new Error("jeton périmé");
    }
    transaction.delete(treeRef);
  }), /jeton périmé/);

  const currentToken = await lockTree(treeRef, "emulator-recovery-token-002");
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    assert.equal(snapshot.data().deletionToken, currentToken);
    transaction.delete(treeRef);
  });
  assert.equal((await getDoc(treeRef)).exists(), false);
  await assert.rejects(runTransaction(db, async transaction => {
    const snapshot = await transaction.get(treeRef);
    if (!snapshot.exists()) throw new Error("arbre absent");
    transaction.delete(treeRef);
  }), /arbre absent/);
});

test("concurrence : une création avant le verrou bloque, une affectation lue avant le verrou est réévaluée", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const treeRef = doc(db, "trees", "tree-lifecycle-concurrent");
  const targetRef = doc(db, "people", "tree-lifecycle-concurrent-target");
  const arrivingRef = doc(db, "people", "tree-lifecycle-concurrent-arriving");
  await setDoc(treeRef, validTreeRecord("Arbre concurrent"));
  await setDoc(targetRef, { firstName: "Cible", lastName: "Fictive" });

  let signalRead;
  let releaseTransaction;
  const readFinished = new Promise(resolve => { signalRead = resolve; });
  const continueTransaction = new Promise(resolve => { releaseTransaction = resolve; });
  let attempts = 0;
  const assigning = runTransaction(db, async transaction => {
    attempts++;
    const treeSnapshot = await transaction.get(treeRef);
    if (attempts === 1) { signalRead(); await continueTransaction; }
    if (treeSnapshot.data().lifecycleState !== "active") throw new Error("destination locked");
    transaction.update(targetRef, { treeId: treeRef.id });
  });
  await readFinished;
  const token = await lockTree(treeRef, "emulator-concurrent-token-001");
  releaseTransaction();
  await assert.rejects(assigning, /destination locked|permission-denied/i);
  assert.ok(attempts >= 1, "la tentative a lu la destination avant son refus conditionnel");
  assert.equal((await getDoc(targetRef)).data().treeId, undefined, "pas d’affectation après le verrou");
  await expectDenied(setDoc(arrivingRef, { firstName: "Création", lastName: "Refusée", treeId: treeRef.id }));

  // Une création déjà validée avant le verrou apparaît dans la requête serveur.
  await recoverTree(treeRef, token);
  await setDoc(arrivingRef, { firstName: "Créée avant", lastName: "Verrou", treeId: treeRef.id, inTree: false });
  const secondToken = await lockTree(treeRef, "emulator-concurrent-token-002");
  const completeRead = await getDocs(query(collection(db, "people"), where("treeId", "==", treeRef.id)));
  assert.deepEqual(completeRead.docs.map(snapshot => snapshot.id), [arrivingRef.id]);
  await recoverTree(treeRef, secondToken);
});

test("deux sessions administrateur concurrentes : une seule obtient le verrou du même arbre", async () => {
  const secondEmail = "second-admin-emulator@test-fictif.fr";
  const secondPassword = "second-admin-fictif-123";
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const secondCredential = await createUserWithEmailAndPassword(auth, secondEmail, secondPassword);
  const secondUid = secondCredential.user.uid;
  await setDoc(doc(db, "users", secondUid), {
    email: secondEmail, displayName: "Second administrateur", photo: "", role: "member", status: "pending"
  });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", secondUid), {
    email: secondEmail, displayName: "Second administrateur", photo: "", role: "admin", status: "approved"
  });

  const secondApp = initializeApp({ apiKey: "test-only-fake-api-key", projectId: EMULATOR_PROJECT_ID }, "second-admin-session");
  const secondAuth = getAuth(secondApp);
  connectAuthEmulator(secondAuth, `http://${HOST}:${AUTH_PORT}`, { disableWarnings: true });
  const secondDb = initializeFirestore(secondApp, { experimentalForceLongPolling: true });
  connectFirestoreEmulator(secondDb, HOST, EMULATOR_PORT);
  try {
    await signInWithEmailAndPassword(secondAuth, secondEmail, secondPassword);
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    const treeId = "tree-lifecycle-two-admins";
    const firstTreeRef = doc(db, "trees", treeId);
    const secondTreeRef = doc(secondDb, "trees", treeId);
    await setDoc(firstTreeRef, validTreeRecord("Arbre à verrouiller deux fois"));

    let readCount = 0;
    let signalBothReads;
    let releaseBoth;
    const bothRead = new Promise(resolve => { signalBothReads = resolve; });
    const gate = new Promise(resolve => { releaseBoth = resolve; });
    const beginLock = (clientDb, treeRef, uid, token) => {
      let firstAttempt = true;
      return runTransaction(clientDb, async transaction => {
        const snapshot = await transaction.get(treeRef);
        if (firstAttempt) {
          firstAttempt = false;
          readCount++;
          if (readCount === 2) signalBothReads();
          await gate;
        }
        if (!snapshot.exists() || (snapshot.data().lifecycleState !== "active" && snapshot.data().lifecycleState != null)) {
          throw new Error("un autre administrateur a verrouillé l’arbre");
        }
        transaction.update(treeRef, {
          lifecycleState: "deleting", deletionToken: token,
          deletionStartedAt: new Date(), deletionStartedBy: uid,
          updatedAt: new Date(), updatedBy: uid
        });
      });
    };

    const first = beginLock(db, firstTreeRef, adminUid, "first-admin-lock-token-001");
    const second = beginLock(secondDb, secondTreeRef, secondUid, "second-admin-lock-token-01");
    await bothRead;
    releaseBoth();
    const outcomes = await Promise.allSettled([first, second]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(result => result.status === "rejected").length, 1);
    const locked = (await getDoc(firstTreeRef)).data();
    assert.equal(locked.lifecycleState, "deleting");
    assert.ok(["first-admin-lock-token-001", "second-admin-lock-token-01"].includes(locked.deletionToken));
    await recoverTree(firstTreeRef, locked.deletionToken);
  } finally {
    await signOut(secondAuth);
    await deleteApp(secondApp);
  }
});

test("people.treeId : membre approuvé crée dans un arbre existant; seul admin déplace une fiche", async () => {
  const memberMain = doc(db, "people", "tree-person-main-member");
  const memberNullMain = doc(db, "people", "tree-person-null-main-member");
  const memberSecondary = doc(db, "people", "tree-person-secondary-member");
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await setDoc(memberMain, { firstName: "Main", lastName: "Fictif", updatedBy: memberUid, updatedByName: "Membre Émulateur" });
  await setDoc(memberNullMain, { firstName: "Main nul", lastName: "Fictif", treeId: null });
  await updateDoc(memberNullMain, { firstName: "Main nul modifié" });
  assert.equal((await getDoc(memberNullMain)).data().treeId, null, "treeId null reste compatible lors d’une édition sans déplacement");
  await setDoc(doc(db, "people", "tree-person-explicit-main"), { firstName: "Main", lastName: "Explicite", treeId: "main" });
  await setDoc(memberSecondary, { firstName: "Secondaire", lastName: "Fictif", treeId: TREE_FIXTURE_ID });
  assert.equal((await getDoc(memberSecondary)).data().treeId, TREE_FIXTURE_ID);
  await expectDenied(setDoc(doc(db, "people", "tree-person-missing-tree"), { firstName: "Absent", lastName: "Fictif", treeId: "tree-unknown" }));
  await expectDenied(setDoc(doc(db, "people", "tree-person-invalid-id"), { firstName: "Invalide", lastName: "Fictif", treeId: "tree/a" }));

  await signOutAll();
  const pendingEmail = "tree-person-pending-emulator@test-fictif.fr";
  const pending = await createUserWithEmailAndPassword(auth, pendingEmail, "tree-person-pending-123");
  await setDoc(doc(db, "users", pending.user.uid), { email: pendingEmail, displayName: "Tree pending", photo: "", role: "member", status: "pending" });
  await expectDenied(setDoc(doc(db, "people", "tree-person-pending-secondary"), { firstName: "Pending", lastName: "Fictif", treeId: TREE_FIXTURE_ID }));

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "people", "tree-person-admin-secondary"), { firstName: "Secondaire admin", lastName: "Fictif", treeId: TREE_FIXTURE_ID });
  await expectDenied(deleteDoc(doc(db, "trees", TREE_FIXTURE_ID)));
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(updateDoc(memberMain, { treeId: TREE_FIXTURE_ID }));
  await expectDenied(runTransaction(db, async transaction => {
    const snapshot = await transaction.get(memberMain);
    transaction.update(memberMain, { treeId: TREE_FIXTURE_ID });
    return snapshot.exists();
  }));
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await runTransaction(db, async transaction => {
    const snapshot = await transaction.get(memberMain);
    assert.equal(snapshot.exists(), true);
    transaction.update(memberMain, { treeId: TREE_FIXTURE_ID, updatedBy: adminUid, updatedByName: "Administrateur Émulateur" });
  });
  assert.equal((await getDoc(memberMain)).data().treeId, TREE_FIXTURE_ID);
  await updateDoc(memberMain, { treeId: "main" });
  assert.equal((await getDoc(memberMain)).data().treeId, "main");
});

test("transaction de transfert refuse une source changée concurremment", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ref = doc(db, "people", "tree-person-transfer-concurrent");
  await setDoc(ref, { firstName: "Concurrence", lastName: "Fictive" });
  let attempts = 0;
  let signalRead;
  let releaseTransaction;
  const readFinished = new Promise(resolve => { signalRead = resolve; });
  const continueTransaction = new Promise(resolve => { releaseTransaction = resolve; });
  const transfer = runTransaction(db, async transaction => {
    attempts++;
    const snapshot = await transaction.get(ref);
    const currentTreeId = snapshot.data().treeId == null ? "main" : snapshot.data().treeId;
    if (attempts === 1) {
      signalRead();
      await continueTransaction;
    }
    if (currentTreeId !== "main") throw new Error("L'appartenance a changé depuis l'aperçu");
    transaction.update(ref, { treeId: TREE_FIXTURE_ID, updatedBy: adminUid });
  });

  await readFinished;
  await updateDoc(ref, { treeId: TREE_FIXTURE_ID, updatedBy: adminUid });
  releaseTransaction();
  await assert.rejects(transfer, /appartenance a changé/);
  assert.ok(attempts >= 2, "la transaction a relu la personne après conflit");
  assert.equal((await getDoc(ref)).data().treeId, TREE_FIXTURE_ID, "le transfert concurrent n'est pas écrasé");
});

test("transfert multiple atomique : seuls les identifiants sélectionnés changent", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ids = ["multi-emulator-jean", "multi-emulator-marie", "multi-emulator-paul", "multi-emulator-sophie"];
  const familyId = "multi-emulator-parents-paul";
  const familyRef = doc(db, "families", familyId);
  const selectedIds = [ids[0], ids[2]];
  try {
    await setDoc(doc(db, "people", ids[0]), { firstName: "Jean", lastName: "Fictif", notes: "Préservée" });
    await setDoc(doc(db, "people", ids[1]), { firstName: "Marie", lastName: "Fictif", treeId: null });
    await setDoc(doc(db, "people", ids[2]), { firstName: "Paul", lastName: "Fictif", inTree: false, notes: "Masqué conservé" });
    await setDoc(doc(db, "people", ids[3]), { firstName: "Sophie", lastName: "Fictif", treeId: TREE_FIXTURE_ID });
    await setDoc(familyRef, {
      partnerIds: [ids[0], ids[1]], childIds: [ids[2]],
      parentChildLinks: [
        { parentId: ids[0], childId: ids[2], type: "biological" },
        { parentId: ids[1], childId: ids[2], type: "biological" }
      ]
    });
    const familyBefore = (await getDoc(familyRef)).data();
    const personSnapshots = await Promise.all(ids.map(id => getDoc(doc(db, "people", id))));
    const treeSnapshot = await getDoc(doc(db, "trees", TREE_FIXTURE_ID));
    const initialPeople = personSnapshots.map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const expected = prepareMultipleTreeTransferPlan({
      personIds: selectedIds, people: initialPeople, families: [{ id: familyId, ...familyBefore }],
      trees: [{ id: TREE_FIXTURE_ID, name: treeSnapshot.data().name }], destinationTreeId: TREE_FIXTURE_ID
    });
    const refsToRead = [...new Set([...selectedIds, ...expected.affectedFamilies.flatMap(family => family.memberIds)])];
    await runTransaction(db, async transaction => {
      const personReads = await Promise.all(refsToRead.map(id => transaction.get(doc(db, "people", id))));
      const familyReads = await Promise.all(expected.affectedFamilies.map(family => transaction.get(doc(db, "families", family.familyId))));
      const targetTree = await transaction.get(doc(db, "trees", TREE_FIXTURE_ID));
      assert.equal(targetTree.exists(), true);
      const txPeople = personReads.filter(snapshot => snapshot.exists()).map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
      const txFamilies = familyReads.filter(snapshot => snapshot.exists()).map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
      const actual = prepareMultipleTreeTransferPlan({
        personIds: selectedIds, people: txPeople, families: txFamilies,
        trees: [{ id: TREE_FIXTURE_ID, name: targetTree.data().name }], destinationTreeId: TREE_FIXTURE_ID
      });
      assert.equal(actual.fingerprint, expected.fingerprint);
      for (const id of selectedIds) transaction.update(doc(db, "people", id), { treeId: TREE_FIXTURE_ID });
    });
    for (const id of selectedIds) assert.equal((await getDoc(doc(db, "people", id))).data().treeId, TREE_FIXTURE_ID);
    assert.equal((await getDoc(doc(db, "people", ids[1]))).data().treeId, null, "Marie non sélectionnée reste dans main");
    assert.equal((await getDoc(doc(db, "people", ids[3]))).data().treeId, TREE_FIXTURE_ID, "Sophie non sélectionnée n'est pas réécrite");
    const paulAfter = (await getDoc(doc(db, "people", ids[2]))).data();
    assert.equal(paulAfter.inTree, false);
    assert.equal(paulAfter.notes, "Masqué conservé");
    assert.deepEqual((await getDoc(familyRef)).data(), familyBefore, "aucune famille ni relation n'est écrite");
  } finally {
    for (const id of ids) await deleteEmulatorFixture(["people", id]);
    await deleteEmulatorFixture(["families", familyId]);
  }
});

test("transfert multiple : conflit concurrent réel sur une personne annule le transfert en bloc", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const personA = "multi-emulator-conflict-a", personB = "multi-emulator-conflict-b";
  const familyRef = doc(db, "families", "multi-emulator-conflict-family");
  try {
    await setDoc(doc(db, "people", personA), { firstName: "A", lastName: "Fictif" });
    await setDoc(doc(db, "people", personB), { firstName: "B", lastName: "Fictif" });
    await setDoc(familyRef, { partnerIds: [personA, personB], childIds: [], parentChildLinks: [] });
    const initial = await Promise.all([getDoc(doc(db, "people", personA)), getDoc(doc(db, "people", personB)), getDoc(familyRef), getDoc(doc(db, "trees", TREE_FIXTURE_ID))]);
    const expected = prepareMultipleTreeTransferPlan({
      personIds: [personA, personB], people: initial.slice(0, 2).map(snapshot => ({ id: snapshot.id, ...snapshot.data() })),
      families: [{ id: familyRef.id, ...initial[2].data() }],
      trees: [{ id: TREE_FIXTURE_ID, name: initial[3].data().name }], destinationTreeId: TREE_FIXTURE_ID
    });

    let signalRead;
    let releaseTransaction;
    const readFinished = new Promise(resolve => { signalRead = resolve; });
    const continueTransaction = new Promise(resolve => { releaseTransaction = resolve; });
    let attempts = 0;
    const transfer = runTransaction(db, async transaction => {
      attempts++;
      const personReads = await Promise.all([personA, personB].map(id => transaction.get(doc(db, "people", id))));
      const familyRead = await transaction.get(familyRef);
      const treeRead = await transaction.get(doc(db, "trees", TREE_FIXTURE_ID));
      if (attempts === 1) { signalRead(); await continueTransaction; }
      const actual = prepareMultipleTreeTransferPlan({
        personIds: [personA, personB], people: personReads.filter(snapshot => snapshot.exists()).map(snapshot => ({ id: snapshot.id, ...snapshot.data() })),
        families: familyRead.exists() ? [{ id: familyRead.id, ...familyRead.data() }] : [],
        trees: treeRead.exists() ? [{ id: TREE_FIXTURE_ID, name: treeRead.data().name }] : [],
        destinationTreeId: TREE_FIXTURE_ID
      });
      if (actual.fingerprint !== expected.fingerprint) throw new Error("Relations modifiées pendant le transfert");
      transaction.update(doc(db, "people", personA), { treeId: TREE_FIXTURE_ID });
      transaction.update(doc(db, "people", personB), { treeId: TREE_FIXTURE_ID });
    });

    await readFinished;
    await expectPermissionDenied(updateDoc(familyRef, { parentChildLinks: [{ parentId: personA, childId: personB, type: "adoptive" }] }));
    await updateDoc(doc(db, "people", personA), { treeId: TREE_FIXTURE_ID });
    releaseTransaction();
    await assert.rejects(transfer, /Choisissez un arbre différent|Toutes les personnes sélectionnées|relations modifiées/i);
    assert.ok(attempts >= 2, "Firestore a relu la transaction après la mutation concurrente persistée");
    assert.equal((await getDoc(doc(db, "people", personA))).data().treeId, TREE_FIXTURE_ID, "la modification concurrente légitime est préservée");
    assert.equal((await getDoc(doc(db, "people", personB))).data().treeId, undefined, "aucun transfert partiel du second membre");
    assert.deepEqual((await getDoc(familyRef)).data().parentChildLinks, [], "la relation reste intacte");
  } finally {
    await deleteEmulatorFixture(["people", personA]);
    await deleteEmulatorFixture(["people", personB]);
    await deleteEmulatorFixture(["families", "multi-emulator-conflict-family"]);
  }
});

test("limite du transfert multiple : 20 treeId se mettent à jour dans une seule transaction", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ids = Array.from({ length: 20 }, (_, index) => `multi-emulator-cap-${index}`);
  try {
    for (const id of ids) await setDoc(doc(db, "people", id), { firstName: "Test", lastName: `Groupe ${id}` });
    await runTransaction(db, async transaction => {
      const personSnapshots = await Promise.all(ids.map(id => transaction.get(doc(db, "people", id))));
      const targetTree = await transaction.get(doc(db, "trees", TREE_FIXTURE_ID));
      assert.equal(targetTree.exists(), true);
      assert.ok(personSnapshots.every(snapshot => snapshot.exists()));
      for (const id of ids) transaction.update(doc(db, "people", id), { treeId: TREE_FIXTURE_ID });
    });
    for (const id of ids) assert.equal((await getDoc(doc(db, "people", id))).data().treeId, TREE_FIXTURE_ID);
  } finally {
    for (const id of ids) await deleteEmulatorFixture(["people", id]);
  }
});

test("transfert multiple : treeId sélectionnés atomiques, foyers et non-sélectionnés intacts", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const ids = ["multi-emulator-jean", "multi-emulator-marie", "multi-emulator-paul", "multi-emulator-sophie"];
  const familyId = "multi-emulator-parents-paul";
  const familyRef = doc(db, "families", familyId);
  const selectedIds = [ids[0], ids[2]]; // Jean et Paul uniquement ; Marie reste dans main.
  try {
    await setDoc(doc(db, "people", ids[0]), { firstName: "Jean", lastName: "Fictif", notes: "Préservée" });
    await setDoc(doc(db, "people", ids[1]), { firstName: "Marie", lastName: "Fictif", treeId: null });
    await setDoc(doc(db, "people", ids[2]), { firstName: "Paul", lastName: "Fictif", inTree: false, notes: "Masqué conservé" });
    await setDoc(doc(db, "people", ids[3]), { firstName: "Sophie", lastName: "Fictif", treeId: TREE_FIXTURE_ID });
    await setDoc(familyRef, {
      partnerIds: [ids[0], ids[1]], childIds: [ids[2]],
      parentChildLinks: [
        { parentId: ids[0], childId: ids[2], type: "biological" },
        { parentId: ids[1], childId: ids[2], type: "biological" }
      ]
    });
    const familyBefore = (await getDoc(familyRef)).data();
    const personSnapshots = await Promise.all(ids.map(id => getDoc(doc(db, "people", id))));
    const treeSnapshot = await getDoc(doc(db, "trees", TREE_FIXTURE_ID));
    const initialPeople = personSnapshots.map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const expected = prepareMultipleTreeTransferPlan({
      personIds: selectedIds, people: initialPeople, families: [{ id: familyId, ...familyBefore }],
      trees: [{ id: TREE_FIXTURE_ID, name: treeSnapshot.data().name }], destinationTreeId: TREE_FIXTURE_ID
    });
    const refsToRead = [...new Set([...selectedIds, ...expected.affectedFamilies.flatMap(family => family.memberIds)])];
    await runTransaction(db, async transaction => {
      const personReads = await Promise.all(refsToRead.map(id => transaction.get(doc(db, "people", id))));
      const familyReads = await Promise.all(expected.affectedFamilies.map(family => transaction.get(doc(db, "families", family.familyId))));
      const targetTree = await transaction.get(doc(db, "trees", TREE_FIXTURE_ID));
      assert.equal(targetTree.exists(), true);
      const txPeople = personReads.filter(snapshot => snapshot.exists()).map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
      const txFamilies = familyReads.filter(snapshot => snapshot.exists()).map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
      const actual = prepareMultipleTreeTransferPlan({ personIds: selectedIds, people: txPeople, families: txFamilies, trees: [{ id: TREE_FIXTURE_ID, name: targetTree.data().name }], destinationTreeId: TREE_FIXTURE_ID });
      assert.equal(actual.fingerprint, expected.fingerprint);
      for (const id of selectedIds) transaction.update(doc(db, "people", id), { treeId: TREE_FIXTURE_ID });
    });
    for (const id of selectedIds) assert.equal((await getDoc(doc(db, "people", id))).data().treeId, TREE_FIXTURE_ID);
    assert.equal((await getDoc(doc(db, "people", ids[1]))).data().treeId, null, "Marie non sélectionnée reste dans main");
    assert.equal((await getDoc(doc(db, "people", ids[3]))).data().treeId, TREE_FIXTURE_ID, "Sophie préexistante n'est pas déplacée ni réécrite");
    const paulAfter = (await getDoc(doc(db, "people", ids[2]))).data();
    assert.equal(paulAfter.inTree, false, "inTree false reste inchangé");
    assert.equal(paulAfter.notes, "Masqué conservé");
    assert.deepEqual((await getDoc(familyRef)).data(), familyBefore, "aucune relation n'est réécrite");
  } finally {
    for (const id of ids) await deleteEmulatorFixture(["people", id]);
    await deleteEmulatorFixture(["families", familyId]);
  }
});

test("transfert multiple : conflit concurrent sur métadonnée relit puis préserve les données", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const personA = "multi-emulator-conflict-a", personB = "multi-emulator-conflict-b";
  const familyId = "multi-emulator-conflict-family";
  const familyRef = doc(db, "families", familyId);
  try {
    await setDoc(doc(db, "people", personA), { firstName: "A", lastName: "Fictif" });
    await setDoc(doc(db, "people", personB), { firstName: "B", lastName: "Fictif" });
    await setDoc(familyRef, { partnerIds: [personA, personB], childIds: [], parentChildLinks: [] });
    const snapshots = await Promise.all([getDoc(doc(db, "people", personA)), getDoc(doc(db, "people", personB)), getDoc(familyRef), getDoc(doc(db, "trees", TREE_FIXTURE_ID))]);
    const expected = prepareMultipleTreeTransferPlan({
      personIds: [personA, personB], people: snapshots.slice(0, 2).map(snapshot => ({ id: snapshot.id, ...snapshot.data() })),
      families: [{ id: familyId, ...snapshots[2].data() }], trees: [{ id: TREE_FIXTURE_ID, name: snapshots[3].data().name }], destinationTreeId: TREE_FIXTURE_ID
    });
    let signalRead;
    let releaseTransaction;
    const readFinished = new Promise(resolve => { signalRead = resolve; });
    const continueTransaction = new Promise(resolve => { releaseTransaction = resolve; });
    let attempts = 0;
    const transfer = runTransaction(db, async transaction => {
      attempts++;
      const personReads = await Promise.all([personA, personB].map(id => transaction.get(doc(db, "people", id))));
      const familyRead = await transaction.get(familyRef);
      const treeRead = await transaction.get(doc(db, "trees", TREE_FIXTURE_ID));
      if (attempts === 1) { signalRead(); await continueTransaction; }
      const actual = prepareMultipleTreeTransferPlan({
        personIds: [personA, personB], people: personReads.filter(s => s.exists()).map(s => ({ id: s.id, ...s.data() })),
        families: familyRead.exists() ? [{ id: familyRead.id, ...familyRead.data() }] : [],
        trees: treeRead.exists() ? [{ id: TREE_FIXTURE_ID, name: treeRead.data().name }] : [], destinationTreeId: TREE_FIXTURE_ID
      });
      if (actual.fingerprint !== expected.fingerprint) throw new Error("Relations modifiées pendant le transfert");
      transaction.update(doc(db, "people", personA), { treeId: TREE_FIXTURE_ID });
      transaction.update(doc(db, "people", personB), { treeId: TREE_FIXTURE_ID });
    });

    await readFinished;
    await expectPermissionDenied(updateDoc(familyRef, { parentChildLinks: [{ parentId: personA, childId: personB, type: "adoptive" }] }));
    await updateDoc(doc(db, "people", personA), { notes: "Note concurrente préservée" });
    releaseTransaction();
    await transfer;
    assert.ok(attempts >= 2, "Firestore a relu après une véritable écriture concurrente sur le document lu");
    assert.equal((await getDoc(doc(db, "people", personA))).data().treeId, TREE_FIXTURE_ID);
    assert.equal((await getDoc(doc(db, "people", personB))).data().treeId, TREE_FIXTURE_ID);
    assert.equal((await getDoc(doc(db, "people", personA))).data().notes, "Note concurrente préservée");
    assert.deepEqual((await getDoc(familyRef)).data().parentChildLinks, []);
  } finally {
    await deleteEmulatorFixture(["people", personA]);
    await deleteEmulatorFixture(["people", personB]);
    await deleteEmulatorFixture(["families", familyId]);
  }
});

test("trees + people : arbre et première personne peuvent être créés atomiquement", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const batch = writeBatch(db);
  batch.set(doc(db, "trees", TREE_ATOMIC_ID), validTreeRecord("Arbre atomique"));
  batch.set(doc(db, "people", "tree-person-atomic"), { firstName: "Atomique", lastName: "Fictif", treeId: TREE_ATOMIC_ID });
  await batch.commit();
  assert.equal((await getDoc(doc(db, "trees", TREE_ATOMIC_ID))).exists(), true);
  assert.equal((await getDoc(doc(db, "people", "tree-person-atomic"))).data().treeId, TREE_ATOMIC_ID);
});

test("lecture Sources & preuves : les requêtes sans résultat sont des snapshots réussis pour admin et membre approuvé", async () => {
  const officialCollections = [
    "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
    "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions", "genealogyEvents"
  ];
  const readEmptyCollections = async () => {
    for (const name of officialCollections) {
      const snapshot = await getDocs(query(collection(db, name), where("id", "==", "aucune-entree-fixture-emulator")));
      assert.equal(snapshot.empty, true, `requête sans résultat sur ${name} acceptée`);
    }
  };

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await readEmptyCollections();
  assert.ok((await getDocs(collection(db, "genealogyProposals"))).docs, "admin peut lire les propositions");
  assert.equal((await getDocs(query(collection(db, "genealogyNotifications"), where("recipientUid", "==", adminUid)))).empty, true,
    "admin peut recevoir un résultat vide pour sa portée de notifications");

  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await readEmptyCollections();
  assert.ok((await getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", memberUid)))).docs,
    "membre approuvé peut lire sa requête de propositions");
  assert.equal((await getDocs(query(collection(db, "genealogyNotifications"), where("recipientUid", "==", memberUid), where("id", "==", "aucune-entree-fixture-emulator")))).empty, true,
    "membre approuvé peut lire sa requête de notifications sans résultat");
});

test("session Personne : compte approuvé, listes et relations passent par la commande transactionnelle", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const personId = `edit-session-${randomUUID()}`;
  const relativeId = `edit-relative-${randomUUID()}`;
  const familyId = `edit-family-${randomUUID()}`;
  const eventId = `edit-session-event-${randomUUID()}`;
  const historicalEventId = `edit-session-historical-${randomUUID()}`;
  const nextEventId = `edit-session-next-${randomUUID()}`;
  const personRef = doc(db, "people", personId);
  const relativeRef = doc(db, "people", relativeId);
  const familyRef = doc(db, "families", familyId);
  const unrelatedPersonId = `edit-unrelated-${randomUUID()}`;
  const unrelatedFamilyId = `edit-unrelated-family-${randomUUID()}`;
  const originalEvents = [{ id: "event-before", kind: "other", label: "Événement fictif" }];
  const originalProfessions = [{ id: "profession-before", label: "Activité fictive" }];
  try {
    await setDoc(personRef, {
      firstName: "Personne", lastName: "Fictive",
      lifeEvents: originalEvents, professions: originalProfessions,
      updatedBy: memberUid, updatedByName: "Membre Émulateur"
    });
    await setDoc(relativeRef, { firstName: "Proche", lastName: "Fictif", updatedBy: memberUid });
    await setDoc(doc(db, "people", unrelatedPersonId), { firstName: "Sans lien", lastName: "Fictif", updatedBy: memberUid });
    await setDoc(familyRef, {
      partnerIds: [personId], childIds: [], parentChildLinks: [],
      relationType: "unknown", unionDateInfo: { type: "unknown" }, endType: "none",
      endDateInfo: { type: "unknown" }, unionPlace: "", endPlace: ""
    });
    await setDoc(doc(db, "families", unrelatedFamilyId), {
      partnerIds: [unrelatedPersonId], childIds: [], relationType: "marriage",
      unionDateInfo: { type: "unknown" }, endType: "none",
      endDateInfo: { type: "unknown" }, unionPlace: "", endPlace: ""
    });
    const personBefore = (await getDoc(personRef)).data();
    const familyBefore = (await getDoc(familyRef)).data();
    const payload = {
      personId,
      expected: {
        lifeEvents: { exists: true, value: personBefore.lifeEvents },
        professions: { exists: true, value: personBefore.professions }
      },
      changes: {
        lifeEvents: [],
        professions: [...originalProfessions, { id: "profession-after", label: "Nouvelle activité fictive" }]
      },
      familyChanges: [{
        id: familyId, action: "update",
        expected: { partnerIds: { exists: true, value: familyBefore.partnerIds } },
        data: { partnerIds: [personId, relativeId] }, deleteFields: []
      }],
      eventId, reason: "Qualification émulateur d’une session Personne"
    };
    await expectPermissionDenied(updateDoc(personRef, { lifeEvents: [] }));
    await expectPermissionDenied(updateDoc(familyRef, { partnerIds: [personId, relativeId] }));

    const eventRef = doc(db, "genealogyEvents", eventId);
    await assert.rejects(invokeBusinessCommand("person.edit-session", { ...payload, confirmOnly: true }),
      { code: "failed-precondition", details: { personSessionOutcome: "unverified-event" } });
    assert.equal((await getDoc(eventRef)).exists(), false, "une vérification incertaine ne crée aucun événement");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, originalEvents);

    const result = await invokeBusinessCommand("person.edit-session", payload);
    assert.equal(result.personId, personId);
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, []);
    assert.deepEqual((await getDoc(personRef)).data().professions, payload.changes.professions);
    assert.deepEqual((await getDoc(familyRef)).data().partnerIds, [personId, relativeId]);

    const committedEvent = (await getDoc(eventRef)).data();
    assert.match(committedEvent.commandFingerprint, /^sha256:v1:[0-9a-f]{64}$/);
    const replay = await invokeBusinessCommand("person.edit-session", {
      ...payload, changes: { professions: payload.changes.professions, lifeEvents: [] },
      reason: ` ${payload.reason} `, confirmOnly: true
    });
    assert.equal(replay.idempotent, true, "la reprise du même événement ne duplique pas les modifications");
    assert.deepEqual((await getDoc(eventRef)).data(), committedEvent, "le rejeu ne modifie pas l’historique");

    const newLifeEvents = [{ id: "event-after", kind: "other", label: "Dernière intention" }];
    await assert.rejects(invokeBusinessCommand("person.edit-session", {
      ...payload, changes: { ...payload.changes, lifeEvents: newLifeEvents }
    }), { code: "failed-precondition", details: { personSessionOutcome: "unverified-event" } });
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, [], "le premier envoi seul est confirmé");

    await seedLegacyDocument(["genealogyEvents", historicalEventId], {
      eventType: "person.edit-session", objectType: "person", objectId: personId,
      actorUid: memberUid, newVersionId: historicalEventId
    });
    const historicalRef = doc(db, "genealogyEvents", historicalEventId);
    const historicalBefore = (await getDoc(historicalRef)).data();
    await assert.rejects(invokeBusinessCommand("person.edit-session", { ...payload, eventId: historicalEventId }),
      { code: "failed-precondition", details: { personSessionOutcome: "unverified-event" } });
    assert.deepEqual((await getDoc(historicalRef)).data(), historicalBefore, "aucune empreinte ajoutée après coup");

    await assert.rejects(
      invokeBusinessCommand("person.edit-session", {
        ...payload,
        eventId: `edit-session-stale-${randomUUID()}`
      }),
      error => {
        assert.match(error.message, /a changé depuis l’ouverture/);
        return true;
      }
    );
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, [], "le conflit ne restaure ni n’écrase la valeur persistée");

    const unrelatedFamilyRef = doc(db, "families", unrelatedFamilyId);
    const unrelatedFamilyBefore = (await getDoc(unrelatedFamilyRef)).data();
    await assert.rejects(
      invokeBusinessCommand("person.edit-session", {
        ...payload,
        expected: {},
        changes: {},
        familyChanges: [{
          id: unrelatedFamilyId, action: "update",
          expected: { relationType: { exists: true, value: unrelatedFamilyBefore.relationType } },
          data: { relationType: "civil" }, deleteFields: []
        }],
        eventId: `edit-session-unrelated-${randomUUID()}`
      }),
      error => {
        assert.match(error.message, /foyer lié à la personne/);
        return true;
      }
    );
    assert.equal((await getDoc(unrelatedFamilyRef)).data().relationType, "marriage",
      "la commande ne modifie pas un foyer étranger à la fiche");

    await updateDoc(familyRef, { relationType: "marriage" });
    await assert.rejects(
      invokeBusinessCommand("person.edit-session", {
        ...payload,
        expected: {},
        changes: {},
        familyChanges: [{
          id: familyId, action: "update",
          expected: { relationType: { exists: true, value: familyBefore.relationType } },
          data: { relationType: "civil" }, deleteFields: []
        }],
        eventId: `edit-session-family-stale-${randomUUID()}`
      }),
      error => {
        assert.match(error.message, /détails familiaux ont changé/);
        return true;
      }
    );
    assert.equal((await getDoc(familyRef)).data().relationType, "marriage",
      "la transaction préserve la modification familiale concurrente");

    const next = {
      ...payload, eventId: nextEventId, familyChanges: [],
      expected: { lifeEvents: { exists: true, value: [] } }, changes: { lifeEvents: newLifeEvents }
    };
    await invokeBusinessCommand("person.edit-session", next);
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, newLifeEvents);
    assert.deepEqual((await getDoc(eventRef)).data(), committedEvent);

    await assert.rejects(
      invokeBusinessCommand("assertion.create", {}),
      error => {
        assert.match(error.code || "", /permission-denied/i, "un membre approuvé ne valide pas une information officielle");
        return true;
      }
    );
  } finally {
    await deleteEmulatorFixture(["people", personId]);
    await deleteEmulatorFixture(["people", relativeId]);
    await deleteEmulatorFixture(["people", unrelatedPersonId]);
    await deleteEmulatorFixture(["families", familyId]);
    await deleteEmulatorFixture(["families", unrelatedFamilyId]);
    await deleteEmulatorFixture(["genealogyEvents", eventId]);
    await deleteEmulatorFixture(["genealogyEvents", historicalEventId]);
    await deleteEmulatorFixture(["genealogyEvents", nextEventId]);
  }
});

test("Sécurité Sources & preuves : matrice des accès sur les 11 collections", async () => {
  const allCollections = [
    "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
    "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
    "genealogyProposals", "genealogyEvents", "genealogyNotifications"
  ];

  // ── Visiteur non authentifié : aucune lecture, aucune écriture ──
  await signOutAll();
  for (const name of allCollections.filter(n => n !== "genealogyNotifications")) {
    await expectDenied(getDocs(collection(db, name)));
  }
  await expectDenied(getDocs(query(collection(db, "genealogyNotifications"), where("recipientUid", "==", "anonyme"))));
  await expectDenied(setDoc(doc(db, "genealogyProposals", "securite-anon-proposal"), {
    type: "source", status: "draft", authorUid: "anon", targetType: "source", targetId: "x",
    payload: {}, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));

  // ── Utilisateur authentifié non approuvé : aucune lecture, aucune écriture ──
  const unapprovedEmail = "non-approuve-securite@test-fictif.fr";
  const unapprovedCred = await createUserWithEmailAndPassword(auth, unapprovedEmail, "non-approuve-sec");
  await setDoc(doc(db, "users", unapprovedCred.user.uid), {
    email: unapprovedEmail, displayName: "Non Approuvé", photo: "", role: "member", status: "pending"
  });
  await signIn(unapprovedCred.user.uid, unapprovedEmail, "non-approuve-sec");
  for (const name of allCollections.filter(n => n !== "genealogyNotifications")) {
    await expectDenied(getDocs(collection(db, name)));
  }
  await expectDenied(getDocs(query(collection(db, "genealogyNotifications"), where("recipientUid", "==", unapprovedCred.user.uid))));
  await expectDenied(setDoc(doc(db, "genealogyProposals", "securite-unapproved-proposal"), {
    type: "source", status: "draft", authorUid: unapprovedCred.user.uid, targetType: "source",
    targetId: "x", payload: {}, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
  await signOutAll();

  // ── Membre approuvé : lecture autorisée (portée restreinte), écriture officielle interdite ──
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  for (const name of allCollections.filter(n => n !== "genealogyProposals" && n !== "genealogyNotifications")) {
    const snap = await getDocs(query(collection(db, name), where("eventId", "==", "inexistant-emulator")));
    assert.equal(snap.empty, true, `membre : lecture vide acceptée sur ${name}`);
  }
  const myProposals = await getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", memberUid)));
  assert.ok(myProposals.docs !== undefined, "membre : lecture de ses propositions acceptée");

  await expectDenied(setDoc(doc(db, "sourceDocuments", "securite-member-source"), {
    data: { title: "Interdite" }, version: 1, revisionId: "rev-sec", createdAt: serverTimestamp(),
    createdBy: memberUid, updatedAt: serverTimestamp(), updatedBy: memberUid, eventId: "evt-sec"
  }));
  await expectDenied(setDoc(doc(db, "factConclusions", "securite-member-conclusion"), {
    data: { status: "established" }, version: 1, revisionId: "rev-sec", createdAt: serverTimestamp(),
    createdBy: memberUid, updatedAt: serverTimestamp(), updatedBy: memberUid, eventId: "evt-sec"
  }));
  await expectDenied(setDoc(doc(db, "genealogyEvents", "securite-member-event"), {
    eventType: "source.created", objectType: "source", objectId: "x", actorUid: memberUid,
    createdAt: serverTimestamp(), previousVersionId: null, newVersionId: "r", reason: "test"
  }));
  await expectDenied(setDoc(doc(db, "genealogyNotifications", "securite-member-notif"), {
    recipientUid: memberUid, type: "proposal-accepted", objectType: "proposal", objectId: "x",
    eventId: "evt", createdAt: serverTimestamp(), read: false
  }));
  await signOutAll();

  // ── Administrateur : lecture complète des 11 collections ──
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  for (const name of allCollections.filter(n => n !== "genealogyNotifications")) {
    const snap = await getDocs(collection(db, name));
    assert.ok(snap !== null, `admin : lecture acceptée sur ${name}`);
  }
  const adminNotifs = await getDocs(query(collection(db, "genealogyNotifications"), where("recipientUid", "==", adminUid)));
  assert.ok(adminNotifs !== null, "admin : lecture acceptée sur genealogyNotifications");
  await signOutAll();

  // ── Accès croisé : un membre ne lit pas les propositions ni les notifications d'autrui ──
  const otherEmail = "autre-securite-emulator@test-fictif.fr";
  const otherCred = await createUserWithEmailAndPassword(auth, otherEmail, "autre-securite-123");
  await setDoc(doc(db, "users", otherCred.user.uid), {
    email: otherEmail, displayName: "Autre Membre", photo: "", role: "member", status: "pending"
  });
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", otherCred.user.uid), { status: "approved" });
  await signIn(otherCred.user.uid, otherEmail, "autre-securite-123");
  await expectDenied(getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", memberUid))));
  await signOutAll();
});

test("LOT 6 : propositions, données officielles, historique immuable, notifications privées et atomicité", async () => {
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const proposalId = "lot6-proposal-member";
  const rejectedProposalId = "lot6-proposal-rejected";
  const proposalEventId = "lot6-proposal-created";
  const decisionEventId = "lot6-proposal-accepted-event";
  const notificationId = "lot6-proposal-notification";

  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await store.createProposal({
    proposal: { id: proposalId, type: "source", targetType: "source", targetId: "source-example", payload: { title: "Source proposée" } },
    eventId: proposalEventId, actorUid: memberUid
  });
  await store.submitProposal({ proposalId, eventId: "lot6-proposal-submitted", actorUid: memberUid });
  await store.createProposal({
    proposal: { id: rejectedProposalId, type: "proof", targetType: "proof", targetId: "proof-rejected-example", payload: { relation: "ambiguous" } },
    eventId: "lot6-rejected-proposal-created", actorUid: memberUid
  });
  await store.submitProposal({ proposalId: rejectedProposalId, eventId: "lot6-rejected-proposal-submitted", actorUid: memberUid });
  const ownProposals = await getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", memberUid)));
  assert.deepEqual(new Set(ownProposals.docs.map(snapshot => snapshot.id)), new Set([proposalId, rejectedProposalId]));
  await expectDenied(setDoc(doc(db, "sourceDocuments", "lot6-member-source"), {
    data: { title: "Interdite" }, version: 1, revisionId: "rev", createdAt: new Date(), createdBy: memberUid,
    updatedAt: new Date(), updatedBy: memberUid, eventId: "event"
  }));
  await expectDenied(store.decideProposal({
    proposalId, decision: "accepted", reason: "Fraude", eventId: "lot6-fraud-decision", notificationId: "lot6-fraud-notification", actorUid: memberUid
  }));
  await expectDenied(store.createReexaminationEvent({
    type: "proof", objectId: "proof-example", eventId: "lot6-member-review-event", reason: "Faux réexamen",
    administratorUids: [adminUid], notificationIds: ["lot6-member-review-notification"], actorUid: memberUid
  }));
  await expectDenied(setDoc(doc(db, "factConclusions", "lot6-member-conclusion"), {
    data: { status: "established" }, version: 1, revisionId: "member-conclusion-revision",
    createdAt: serverTimestamp(), createdBy: memberUid, updatedAt: serverTimestamp(), updatedBy: memberUid,
    eventId: "member-conclusion-event"
  }));

  await signOutAll();
  const otherEmail = "autre-membre-emulator@test-fictif.fr";
  const otherCredential = await createUserWithEmailAndPassword(auth, otherEmail, "autre-fictif-123");
  const otherUid = otherCredential.user.uid;
  await setDoc(doc(db, "users", otherUid), {
    email: otherEmail, displayName: "Autre membre", photo: "", role: "member", status: "pending"
  });
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", otherUid), { status: "approved" });
  await signIn(otherUid, otherEmail, "autre-fictif-123");
  await expectDenied(getDoc(doc(db, "genealogyProposals", proposalId)));
  await expectDenied(getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", memberUid))));
  assert.equal((await getDocs(query(collection(db, "genealogyProposals"), where("authorUid", "==", otherUid)))).size, 0);
  await expectDenied(updateDoc(doc(db, "genealogyProposals", proposalId), { payload: { title: "Volée" }, updatedAt: serverTimestamp() }));
  await expectDenied(updateDoc(doc(db, "genealogyProposals", rejectedProposalId), { payload: { relation: "supports" }, updatedAt: serverTimestamp() }));
  await signOutAll();

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await store.notifyAdministrators({
    type: "proposal-submitted", objectType: "proposal", objectId: proposalId,
    eventId: "lot6-proposal-submitted", administratorUids: [adminUid],
    notificationIds: ["lot6-submitted-notification"]
  });
  assert.equal((await getDoc(doc(db, "genealogyNotifications", "lot6-submitted-notification"))).data().recipientUid, adminUid);
  await store.decideProposal({
    proposalId, decision: "accepted", reason: "Vérification éditoriale terminée", eventId: decisionEventId,
    notificationId, actorUid: adminUid
  });
  await store.decideProposal({
    proposalId: rejectedProposalId, decision: "rejected", reason: "Preuve source insuffisante",
    eventId: "lot6-proposal-rejected-event", notificationId: "lot6-proposal-rejected-notification", actorUid: adminUid
  });
  const proposal = await getDoc(doc(db, "genealogyProposals", proposalId));
  assert.equal(proposal.data().status, "accepted");
  assert.equal(proposal.data().resolvedBy, adminUid);
  assert.equal((await getDoc(doc(db, "genealogyProposals", rejectedProposalId))).data().status, "rejected");
  await expectDenied(updateDoc(doc(db, "genealogyProposals", proposalId), {
    status: "rejected", updatedAt: serverTimestamp(), resolvedAt: serverTimestamp(), resolvedBy: adminUid, resolutionReason: "réécriture"
  }));
  await expectDenied(updateDoc(doc(db, "genealogyProposals", rejectedProposalId), {
    status: "accepted", updatedAt: serverTimestamp(), resolvedAt: serverTimestamp(), resolvedBy: adminUid, resolutionReason: "réécriture"
  }));
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(updateDoc(doc(db, "genealogyProposals", proposalId), { payload: { title: "modification après acceptation" }, updatedAt: serverTimestamp() }));
  await expectDenied(updateDoc(doc(db, "genealogyProposals", rejectedProposalId), { payload: { relation: "supports" }, updatedAt: serverTimestamp() }));
  const notification = await getDoc(doc(db, "genealogyNotifications", notificationId));
  assert.equal(notification.data().recipientUid, memberUid);
  assert.equal(notification.data().read, false);
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(getDoc(doc(db, "genealogyNotifications", notificationId)));
  await signOutAll();
  await signIn(otherUid, otherEmail, "autre-fictif-123");
  await expectDenied(getDoc(doc(db, "genealogyNotifications", notificationId)));
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expectDenied(deleteDoc(doc(db, "genealogyEvents", decisionEventId)));
  await expectDenied(updateDoc(doc(db, "genealogyEvents", decisionEventId), { reason: "altération" }));
  await expectDenied(updateDoc(doc(db, "sourceRevisions", "lot6-source-revision"), { data: { title: "altération" } }));

  const linkedDocumentIds = ["lot6-link-document-a", "lot6-link-document-b"];
  for (const [index, documentId] of linkedDocumentIds.entries()) {
    await setDoc(doc(db, "documents", documentId), { title: `Document de bibliothèque ${index + 1}`, type: "Acte de naissance" });
  }
  await store.createOfficial({
    type: "source", id: "lot6-official-source", revisionId: "lot6-source-revision", eventId: "lot6-source-created-event",
    data: { title: "Source officielle", schemaVersion: 1, documentIds: linkedDocumentIds, personIds: ["lot6-person-mentioned"] }, reason: "Création documentée", actorUid: adminUid
  });
  await store.createOfficial({
    type: "source", id: "lot6-official-source-second", revisionId: "lot6-source-second-revision",
    eventId: "lot6-source-second-event", data: { title: "Autre analyse du même document", schemaVersion: 1, documentIds: [linkedDocumentIds[0]] },
    reason: "Document réutilisé sans copie", actorUid: adminUid
  });
  const official = await getDoc(doc(db, "sourceDocuments", "lot6-official-source"));
  assert.equal(official.data().revisionId, "lot6-source-revision");
  assert.deepEqual(official.data().data.documentIds, linkedDocumentIds, "une source conserve plusieurs IDs de documents existants");
  await store.reviseOfficial({
    type: "source", id: "lot6-official-source", revisionId: "lot6-source-revision-2", eventId: "lot6-source-revised-event",
    data: { title: "Source corrigée", schemaVersion: 1, documentIds: [linkedDocumentIds[1]] }, reason: "Correction de cote", actorUid: adminUid
  });
  assert.deepEqual((await getDoc(doc(db, "sourceRevisions", "lot6-source-revision"))).data().data.documentIds, linkedDocumentIds,
    "la révision précédente reste immuable avec ses références originales");
  const revision = await getDoc(doc(db, "sourceRevisions", "lot6-source-revision-2"));
  assert.equal(revision.data().previousRevisionId, "lot6-source-revision");
  assert.deepEqual(revision.data().data.documentIds, [linkedDocumentIds[1]]);
  assert.deepEqual((await getDoc(doc(db, "sourceDocuments", "lot6-official-source-second"))).data().data.documentIds, [linkedDocumentIds[0]],
    "la suppression du lien d'une source n'altère pas l'association d'une autre source");
  await store.reviseOfficial({
    type: "source", id: "lot6-official-source", revisionId: "lot6-source-revision-3", eventId: "lot6-source-unlinked-event",
    data: { title: "Source corrigée", schemaVersion: 1, documentIds: [], personIds: ["lot6-person-mentioned"], status: "archived" }, reason: "Retrait du dernier document lié et archivage", actorUid: adminUid
  });
  assert.deepEqual((await getDoc(doc(db, "sourceDocuments", "lot6-official-source"))).data().data.documentIds, [],
    "le dernier lien peut être retiré sans supprimer la source");
  assert.deepEqual((await getDoc(doc(db, "sourceDocuments", "lot6-official-source"))).data().data.personIds, ["lot6-person-mentioned"],
    "la personne descriptive est conservée et ne bloque pas l’archivage");
  assert.equal((await getDoc(doc(db, "sourceDocuments", "lot6-official-source"))).data().data.status, "archived");
  assert.deepEqual((await getDoc(doc(db, "sourceRevisions", "lot6-source-revision-2"))).data().data.documentIds, [linkedDocumentIds[1]],
    "la révision précédente reste immuable après le retrait du dernier lien");
  assert.equal((await getDoc(doc(db, "genealogyEvents", "lot6-source-unlinked-event"))).data().eventType, "source.revised");
  await store.reviseOfficial({
    type: "source", id: "lot6-official-source", revisionId: "lot6-source-restored-revision", eventId: "lot6-source-restored-event",
    data: { title: "Source corrigée", schemaVersion: 1, documentIds: [], personIds: ["lot6-person-mentioned"], status: "active" }, reason: "Source restaurée", actorUid: adminUid
  });
  assert.equal((await getDoc(doc(db, "sourceDocuments", "lot6-official-source"))).data().data.status, "active");
  assert.equal((await getDoc(doc(db, "genealogyEvents", "lot6-source-restored-event"))).data().eventType, "source.revised");
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(store.reviseOfficial({
    type: "source", id: "lot6-official-source", revisionId: "lot6-source-member-archive-revision", eventId: "lot6-source-member-archive-event",
    data: { title: "Source corrigée", schemaVersion: 1, documentIds: [], personIds: ["lot6-person-mentioned"], status: "archived" },
    reason: "Tentative membre", actorUid: memberUid
  }));
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  assert.deepEqual((await getDoc(doc(db, "documents", linkedDocumentIds[0]))).data(), { title: "Document de bibliothèque 1", type: "Acte de naissance" },
    "la création et la révision des sources ne copient ni ne modifient la fiche/fichier Documents");
  await expectDenied(updateDoc(doc(db, "sourceRevisions", "lot6-source-revision-2"), { data: { title: "effacée" } }));
  await assert.rejects(store.createOfficial({
    type: "conclusion", id: "lot6-official-conclusion", revisionId: "lot6-conclusion-revision",
    eventId: "lot6-conclusion-created-event", data: { status: "provisional", retainedValue: null },
    reason: "Conclusion documentée", actorUid: adminUid
  }), /Conclusion invalide|invalide/);
  assert.equal((await getDoc(doc(db, "factConclusions", "lot6-official-conclusion"))).exists(), false,
    "une conclusion incomplète ne crée aucun objet");
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(updateDoc(doc(db, "factConclusions", "lot6-official-conclusion"), { data: { status: "established" } }));
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);

  await store.createReexaminationEvent({
    type: "proof", objectId: "proof-reexamination-example", eventId: "lot6-proof-review-event",
    reason: "Une transcription liée a changé", administratorUids: [adminUid], notificationIds: ["lot6-proof-review-notification"], actorUid: adminUid
  });
  const reviewEvent = await getDoc(doc(db, "genealogyEvents", "lot6-proof-review-event"));
  assert.equal(reviewEvent.data().eventType, "proof.reexamination.required");
  const reviewNotification = await getDoc(doc(db, "genealogyNotifications", "lot6-proof-review-notification"));
  assert.equal(reviewNotification.data().type, "proof-reexamination");
  assert.equal(reviewNotification.data().read, false);

  await store.createOfficial({
    type: "proof", id: "lot6-official-proof", revisionId: "lot6-proof-revision", eventId: "lot6-proof-created-event",
    data: { technicalStatus: "active", relation: "supports" }, reason: "Création de preuve", actorUid: adminUid
  });
  await store.reviseOfficial({
    type: "proof", id: "lot6-official-proof", revisionId: "lot6-proof-suspended-revision", eventId: "lot6-proof-suspended-event",
    data: { technicalStatus: "suspended", relation: "supports" }, eventType: "proof.suspended",
    reason: "Le passage cité est à vérifier", actorUid: adminUid
  });
  assert.equal((await getDoc(doc(db, "genealogyEvents", "lot6-proof-suspended-event"))).data().eventType, "proof.suspended");

  const archivableProof = createGenealogyProof({
    id: "lot6-proof-archivable", factId: "lot6-fact-archivable", factType: "birthDate", personIds: ["lot6-person-archivable"],
    documentId: linkedDocumentIds[0], sourceValue: null, relation: "supports", authorUid: adminUid
  });
  await store.createOfficial({
    type: "proof", id: "lot6-proof-archivable", revisionId: "lot6-proof-archivable-rev-1", eventId: "lot6-proof-archivable-created-event",
    data: archivableProof, reason: "Preuve créée pour test d’archivage", actorUid: adminUid
  });
  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await expectDenied(store.reviseOfficial({
    type: "proof", id: "lot6-proof-archivable", revisionId: "lot6-proof-member-rev", eventId: "lot6-proof-member-event",
    data: { ...archivableProof, technicalStatus: "historical" }, reason: "Tentative membre", actorUid: memberUid
  }));
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const archiveEventId = "lot6-proof-archivable-event";
  const archivedProof = transitionProofStatus(archivableProof, {
    to: "historical", reason: "Preuve erronée archivée", eventId: archiveEventId, actorUid: adminUid, at: new Date().toISOString()
  });
  await store.reviseOfficial({
    type: "proof", id: "lot6-proof-archivable", revisionId: "lot6-proof-archivable-rev-2", eventId: archiveEventId,
    data: archivedProof, reason: "Preuve erronée archivée", actorUid: adminUid
  });
  assert.equal((await getDoc(doc(db, "genealogyProofs", "lot6-proof-archivable"))).data().data.technicalStatus, "historical");
  assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "lot6-proof-archivable-rev-1"))).data().data.technicalStatus, "active",
    "l’ancienne révision de preuve reste immuable");
  assert.equal((await getDoc(doc(db, "genealogyEvents", archiveEventId))).data().eventType, "proof.revised");

  await signOutAll();
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  await store.markNotificationRead({ notificationId, actorUid: memberUid });
  assert.equal((await getDoc(doc(db, "genealogyNotifications", notificationId))).data().read, true);
  await expectDenied(updateDoc(doc(db, "genealogyNotifications", notificationId), { read: false, readAt: null }));
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);

  await expectDenied(setDoc(doc(db, "genealogyEvents", "lot6-falsified-event"), {
    eventType: "source.created", objectType: "source", objectId: "fake", actorUid: memberUid,
    createdAt: new Date(), previousVersionId: null, newVersionId: "fake-revision", reason: "faux"
  }));
  await expectDenied(setDoc(doc(db, "genealogyEvents", "lot6-falsified-date-event"), {
    eventType: "source.created", objectType: "source", objectId: "fake", actorUid: adminUid,
    createdAt: new Date(0), previousVersionId: null, newVersionId: "fake-revision", reason: "date falsifiée"
  }));

  // Une collision d'événement fait échouer la transaction entière : aucun brouillon orphelin.
  await expectDenied(store.createProposal({
    proposal: { id: "lot6-atomicity-proposal", type: "proof", targetType: "proof", targetId: "proof", payload: {} },
    eventId: decisionEventId, actorUid: adminUid
  }));
  assert.equal((await getDoc(doc(db, "genealogyProposals", "lot6-atomicity-proposal"))).exists(), false);

  await signOutAll();
  const unapprovedEmail = "sans-validation-emulator@test-fictif.fr";
  await createUserWithEmailAndPassword(auth, unapprovedEmail, "sans-validation-123");
  await expectDenied(getDocs(collection(db, "sourceDocuments")));
  await expectDenied(getDocs(collection(db, "genealogyEvents")));
  await expectDenied(setDoc(doc(db, "genealogyProposals", "lot6-unapproved-proposal"), {
    type: "source", status: "draft", authorUid: auth.currentUser.uid, targetType: "source", targetId: "x", payload: {},
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
});

// ─── SUPPRESSION DÉFINITIVE DES PREUVES ET SOURCES ──────────────────────────
test("suppression définitive : preuve isolée, révisions, événements et notifications", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  try {
    const proofData = {
      id: "supp-proof-free", factId: "fact-supp", factType: "death.date", personIds: [], documentId: null,
      pageId: null, passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
      citation: { textIt: null, translationFr: null }, sourceValue: null, relation: "supports",
      interpretation: "", technicalStatus: "active"
    };
    await store.createOfficial({ type: "proof", id: "supp-proof-free", revisionId: "supp-rev-p1", eventId: "supp-ev-p1", data: proofData, reason: "Fixture suppression", actorUid: adminUid });
    await store.reviseOfficial({ type: "proof", id: "supp-proof-free", revisionId: "supp-rev-p2", eventId: "supp-ev-p2", data: proofData, reason: "Deuxième révision", actorUid: adminUid });
    await store.createReexaminationEvent({
      type: "proof", objectId: "supp-proof-free", eventId: "supp-ev-reexam",
      reason: "Réexamen avant suppression", administratorUids: [adminUid],
      notificationIds: ["supp-notif-1"], actorUid: adminUid
    });
    await expectDenied(deleteDoc(doc(db, "genealogyProofs", "supp-proof-free")));
    const deletion = await store.deleteOfficial({ type: "proof", id: "supp-proof-free", actorUid: adminUid });
    assert.equal(deletion.deleted, true, "la callable admin exécute la suppression validée");
    assert.equal((await getDoc(doc(db, "genealogyProofs", "supp-proof-free"))).exists(), false, "tête supprimée via la commande serveur");
    assert.equal((await getDocs(query(collection(db, "genealogyProofRevisions"), where("objectId", "==", "supp-proof-free")))).size, 0, "révisions supprimées atomiquement");
    assert.equal((await getDocs(query(collection(db, "genealogyEvents"), where("objectId", "==", "supp-proof-free")))).size, 0, "événements supprimés atomiquement");
    assert.equal((await getDoc(doc(db, "genealogyNotifications", "supp-notif-1"))).exists(), false, "notification du demandeur supprimée");
  } finally {
    await signOutAll();
  }
});

test("suppression définitive : permissions et dépendances", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const sourceData = { id: "supp-source-b", title: "Source dépendante", documentIds: [], personIds: [], status: "active" };
  const proofData = {
    id: "supp-proof-linked", factId: "fact-linked", factType: "birth.date", personIds: ["person-x"], documentId: "supp-source-b",
    pageId: null, passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
    citation: { textIt: null, translationFr: null }, sourceValue: null, relation: "supports",
    interpretation: "", technicalStatus: "active"
  };
  try {
    await store.createOfficial({ type: "source", id: "supp-source-b", revisionId: "supp-rev-sb", eventId: "supp-ev-sb", data: sourceData, reason: "Fixture dépendance", actorUid: adminUid });
    await store.createOfficial({ type: "proof", id: "supp-proof-linked", revisionId: "supp-rev-pl", eventId: "supp-ev-pl", data: proofData, reason: "Fixture dépendance", actorUid: adminUid });
    await assert.rejects(
      () => invokeBusinessCommand("official.delete", {
        type: "proof", id: "supp-proof-linked", lockToken: "admin-call-without-client-lock"
      }),
      error => error?.code === "permission-denied",
      "même un administrateur ne contourne pas l’acquisition du verrou par un appel direct"
    );
    assert.equal((await getDoc(doc(db, "genealogyProofs", "supp-proof-linked"))).exists(), true,
      "l’appel direct refusé ne modifie pas la preuve");
    // 1. suppression d'une source référencée par une preuve : refus explicite
    await assert.rejects(
      () => store.deleteOfficial({ type: "source", id: "supp-source-b", actorUid: adminUid }),
      /Suppression impossible/,
      "source référencée : refus avec indication des dépendances"
    );
    assert.equal((await getDoc(doc(db, "sourceDocuments", "supp-source-b"))).exists(), true, "la source est conservée après le refus");
    assert.equal((await getDoc(doc(db, "genealogyProofs", "supp-proof-linked"))).exists(), true, "la preuve est intacte après le refus");
    // 2. un membre ne peut pas supprimer (règles Firestore)
    await signOutAll();
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    await expectDenied(deleteDoc(doc(db, "genealogyProofs", "supp-proof-linked")));
    await expectDenied(deleteDoc(doc(db, "sourceDocuments", "supp-source-b")));
    await assert.rejects(
      () => invokeBusinessCommand("official.delete", { type: "proof", id: "supp-proof-linked", lockToken: "member-forbidden-token" }),
      error => error?.code === "permission-denied",
      "la callable de suppression est réservée à l’administrateur approuvé"
    );
    await signOutAll();
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    // 3. la suppression d'une révision seule (head encore présent) est refusée par les règles
    await expectDenied(deleteDoc(doc(db, "genealogyProofRevisions", "supp-rev-pl")));
    // 4. suppression admin officielle par commande serveur, puis retrait de la source devenue sans dépendance.
    await store.deleteOfficial({ type: "proof", id: "supp-proof-linked", actorUid: adminUid });
    assert.equal((await getDoc(doc(db, "genealogyProofs", "supp-proof-linked"))).exists(), false, "preuve supprimée via la commande serveur");
    await store.deleteOfficial({ type: "source", id: "supp-source-b", actorUid: adminUid });
    assert.equal((await getDoc(doc(db, "sourceDocuments", "supp-source-b"))).exists(), false, "source supprimée après retrait de sa dépendance");
  } finally {
    await signOutAll();
  }
});

test("suppression définitive : refus sans association ni type non pris en charge", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  await assert.rejects(() => store.deleteOfficial({ type: "proof", id: "supp-inexistant", actorUid: adminUid }), /n'existe plus/);
  await assert.rejects(() => store.deleteOfficial({ type: "transcription", id: "t", actorUid: adminUid }), /réservée aux preuves et aux sources/);
  await assert.rejects(() => store.deleteOfficial({ type: "proof", id: "supp-x", actorUid: "" }), /authentifié/);
  await signOutAll();
});

test("suppression définitive : une révision concurrente est refusée sous verrou", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const proofId = "supp-race-proof";
  const proofData = {
    id: proofId, factId: "fact-race-proof", factType: "death.date", personIds: [], documentId: null,
    pageId: null, passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
    citation: { textIt: null, translationFr: null }, sourceValue: null, relation: "supports",
    interpretation: "", technicalStatus: "active"
  };
  const collectionStarted = deferred();
  const continueCollection = deferred();
  const revisionRead = deferred();
  const continueRevision = deferred();
  let paused = false;
  const deletionStore = createGenealogyCollaborationStore(db, {
    doc, runTransaction, serverTimestamp, collection, query, where,
    getDocs: async target => {
      if (!paused) {
        paused = true;
        collectionStarted.resolve();
        await continueCollection.promise;
      }
      return getDocs(target);
    }
  });
  const pausingTransactionStore = createGenealogyCollaborationStore(db, {
    doc, serverTimestamp, collection, query, where, getDocs,
    runTransaction: (database, updateFunction) => runTransaction(database, transaction => updateFunction({
      get: async reference => {
        const snapshot = await transaction.get(reference);
        revisionRead.resolve();
        await continueRevision.promise;
        return snapshot;
      },
      set: (...args) => transaction.set(...args),
      update: (...args) => transaction.update(...args),
      delete: (...args) => transaction.delete(...args)
    }))
  });
  let deletion;
  let revision;
  try {
    await store.createOfficial({ type: "proof", id: proofId, revisionId: "supp-race-proof-r1", eventId: "supp-race-proof-e1", data: proofData, actorUid: adminUid });
    revision = pausingTransactionStore.reviseOfficial({
      type: "proof", id: proofId, revisionId: "supp-race-proof-r2", eventId: "supp-race-proof-e2",
      data: { ...proofData, interpretation: "révision concurrente" }, reason: "Test concurrence", actorUid: adminUid
    });
    await revisionRead.promise;
    deletion = deletionStore.deleteOfficial({ type: "proof", id: proofId, actorUid: adminUid });
    await collectionStarted.promise;
    assert.equal((await getDoc(doc(db, "officialDeletionLocks", "proof", "objects", proofId))).exists(), true, "le verrou précède la collecte");
    continueRevision.resolve();
    await expectDenied(revision);
    continueCollection.resolve();
    assert.equal((await deletion).deleted, true, "après refus de la révision concurrente, la commande supprime sous le verrou détenu");
    assert.equal((await getDoc(doc(db, "genealogyProofs", proofId))).exists(), false, "tête supprimée par la commande serveur");
    assert.equal((await getDocs(query(collection(db, "genealogyProofRevisions"), where("objectId", "==", proofId)))).size, 0, "historique supprimé dans la même transaction");
    assert.equal((await getDocs(query(collection(db, "genealogyEvents"), where("objectId", "==", proofId)))).size, 0, "événement supprimé dans la même transaction");
    assert.equal((await getDoc(doc(db, "officialDeletionLocks", "proof", "objects", proofId))).exists(), false, "verrou supprimé atomiquement par la commande");
  } finally {
    continueRevision.resolve();
    continueCollection.resolve();
    await revision?.catch(() => {});
    await deletion?.catch(() => {});
    await store.deleteOfficial({ type: "proof", id: proofId, actorUid: adminUid }).catch(() => {});
    await signOutAll();
  }
});

test("R04 : création, doublon concurrent, modification et retrait historisés", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const suffix = randomUUID();
  const documentId = `r04-document-${suffix}`;
  const personId = `r04-person-${suffix}`;
  const mentionId = `r04-mention-${suffix}`;
  await setDoc(doc(db, "documents", documentId), { title: "Acte fictif R04" });
  await setDoc(doc(db, "people", personId), { firstName: "Personne", lastName: "Synthétique" });
  const store = createDocumentPersonMentionStore(db, { doc, runTransaction, serverTimestamp });
  const data = { documentId, personId, role: "témoin", context: "mention synthétique" };
  const missingReferenceId = `r04-missing-person-${suffix}`;
  const missingReferenceEventId = `r04-missing-person-event-${suffix}`;
  const missingReferenceData = { ...data, personId: `r04-absent-person-${suffix}` };
  const missingReferenceKeyId = documentPersonMentionKeyId(missingReferenceData);
  const missingReferenceTimestamp = serverTimestamp();
  const missingReferenceHead = {
    recordType: "mention", mentionId: missingReferenceId, ...missingReferenceData,
    status: "active", version: 1, duplicateKeyId: missingReferenceKeyId,
    eventId: missingReferenceEventId, createdAt: missingReferenceTimestamp,
    createdBy: adminUid, updatedAt: missingReferenceTimestamp, updatedBy: adminUid
  };
  const missingReferenceBatch = writeBatch(db);
  missingReferenceBatch.set(doc(db, "documentPersonMentions", missingReferenceId), missingReferenceHead);
  missingReferenceBatch.set(doc(db, "documentPersonMentionKeys", missingReferenceKeyId), {
    recordType: "uniqueKey", keyId: missingReferenceKeyId, mentionId: missingReferenceId,
    ...missingReferenceData, createdAt: missingReferenceTimestamp, createdBy: adminUid
  });
  missingReferenceBatch.set(doc(db, "genealogyEvents", missingReferenceEventId), {
    ...createDocumentPersonMentionEvent({
      id: missingReferenceEventId, eventType: "documentPersonMention.created",
      mentionId: missingReferenceId, actorUid: adminUid,
      newVersionId: missingReferenceEventId, after: missingReferenceHead
    }),
    createdAt: missingReferenceTimestamp
  });
  await expectR04Denied(missingReferenceBatch.commit(), "référence personne absente");
  assert.equal((await getDoc(doc(db, "documentPersonMentions", missingReferenceId))).exists(), false,
    "les Rules refusent une référence personne absente sans écriture partielle");
  assert.equal((await getDoc(doc(db, "documentPersonMentionKeys", missingReferenceKeyId))).exists(), false,
    "le refus de référence ne crée pas de clé orpheline");
  assert.equal((await getDoc(doc(db, "genealogyEvents", missingReferenceEventId))).exists(), false,
    "le refus de référence ne crée pas d’événement isolé");
  const create = () => store.create({
    id: mentionId, eventId: `r04-create-${suffix}`, data, actorUid: adminUid
  });
  const results = await Promise.allSettled([create(), create()]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1,
    `une seule transaction crée la mention (${results.map(result => result.status === "rejected" ? result.reason?.message : "ok").join(" | ")})`);
  assert.equal((await getDocs(query(collection(db, "documentPersonMentions"), where("recordType", "==", "mention"))))
    .docs.filter(snapshot => snapshot.id === mentionId).length, 1);
  const multiMentionIds = [0, 1, 2].map(index => `r04-multi-${index}-${suffix}`);
  const multiMentionWrites = [];
  const multiMentionRecords = multiMentionIds.map((id, index) => {
    const eventId = `r04-multi-event-${index}-${suffix}`;
    const mentionData = { ...data, role: `rôle ${index}`, context: `relation multi-écriture ${index}` };
    const keyId = documentPersonMentionKeyId(mentionData);
    const timestamp = serverTimestamp();
    const record = {
      recordType: "mention", mentionId: id, ...mentionData,
      status: "active", version: 1, duplicateKeyId: keyId, eventId,
      createdAt: timestamp, createdBy: adminUid, updatedAt: timestamp, updatedBy: adminUid
    };
    multiMentionWrites.push([doc(db, "documentPersonMentions", id), record]);
    multiMentionWrites.push([doc(db, "documentPersonMentionKeys", keyId), {
      recordType: "uniqueKey", keyId, mentionId: id, ...mentionData,
      createdAt: timestamp, createdBy: adminUid
    }]);
    multiMentionWrites.push([doc(db, "genealogyEvents", eventId), {
      ...createDocumentPersonMentionEvent({
        id: eventId, eventType: "documentPersonMention.created", mentionId: id,
        actorUid: adminUid, newVersionId: eventId, after: record
      }),
      createdAt: timestamp
    }]);
    return { id, eventId, keyId };
  });
  await runTransaction(db, async transaction => {
    const [documentSnapshot, personSnapshot] = await Promise.all([
      transaction.get(doc(db, "documents", documentId)),
      transaction.get(doc(db, "people", personId))
    ]);
    assert.equal(documentSnapshot.exists(), true);
    assert.equal(personSnapshot.exists(), true);
    for (const [reference, value] of multiMentionWrites) transaction.set(reference, value);
  });
  for (const { id, eventId, keyId } of multiMentionRecords) {
    assert.equal((await getDoc(doc(db, "documentPersonMentions", id))).data().status, "active",
      "chaque mention du batch multi-associations est créée");
    assert.equal((await getDoc(doc(db, "documentPersonMentionKeys", keyId))).data().mentionId, id,
      "chaque mention garde son verrou canonique indépendant");
    assert.equal((await getDoc(doc(db, "genealogyEvents", eventId))).data().mentionAfter.mentionId, id,
      "chaque mention est historisée atomiquement");
  }
  const forgedDuplicateId = `r04-forged-duplicate-${suffix}`;
  const forgedDuplicateEventId = `r04-forged-duplicate-event-${suffix}`;
  const forgedDuplicateKeyId = `key_${"a".repeat(64)}`;
  const forgedDuplicateTimestamp = serverTimestamp();
  const forgedDuplicateHead = {
    recordType: "mention", mentionId: forgedDuplicateId, ...data,
    status: "active", version: 1, duplicateKeyId: forgedDuplicateKeyId,
    eventId: forgedDuplicateEventId, createdAt: forgedDuplicateTimestamp, createdBy: adminUid,
    updatedAt: forgedDuplicateTimestamp, updatedBy: adminUid
  };
  const forgedDuplicateBatch = writeBatch(db);
  forgedDuplicateBatch.set(doc(db, "documentPersonMentions", forgedDuplicateId), forgedDuplicateHead);
  forgedDuplicateBatch.set(doc(db, "documentPersonMentionKeys", forgedDuplicateKeyId), {
    recordType: "uniqueKey", keyId: forgedDuplicateKeyId, mentionId: forgedDuplicateId, ...data,
    createdAt: forgedDuplicateTimestamp, createdBy: adminUid
  });
  forgedDuplicateBatch.set(doc(db, "genealogyEvents", forgedDuplicateEventId), {
    ...createDocumentPersonMentionEvent({
      id: forgedDuplicateEventId, eventType: "documentPersonMention.created",
      mentionId: forgedDuplicateId, actorUid: adminUid,
      newVersionId: forgedDuplicateEventId, after: forgedDuplicateHead
    }),
    createdAt: forgedDuplicateTimestamp
  });
  await expectR04Denied(
    forgedDuplicateBatch.commit(),
    "clé canonique falsifiée"
  );
  assert.equal((await getDoc(doc(db, "documentPersonMentions", forgedDuplicateId))).exists(), false,
    "une seconde mention équivalente ne peut pas employer une clé de verrou arbitraire");
  assert.equal((await getDoc(doc(db, "documentPersonMentionKeys", forgedDuplicateKeyId))).exists(), false,
    "une clé alternative ne laisse pas de verrou orphelin");
  const reservedMentionId = `r04-reserved-separator-${suffix}`;
  const reservedData = { ...data, role: "témoin~proche" };
  const reservedKeyId = `key_${reservedData.documentId}~${reservedData.personId}~${reservedData.role}~${reservedData.context}`;
  const reservedEventId = `r04-reserved-event-${suffix}`;
  const reservedTimestamp = serverTimestamp();
  const reservedHead = {
    recordType: "mention", mentionId: reservedMentionId, ...reservedData,
    status: "active", version: 1, duplicateKeyId: reservedKeyId, eventId: reservedEventId,
    createdAt: reservedTimestamp, createdBy: adminUid, updatedAt: reservedTimestamp, updatedBy: adminUid
  };
  const reservedBatch = writeBatch(db);
  reservedBatch.set(doc(db, "documentPersonMentions", reservedMentionId), reservedHead);
  reservedBatch.set(doc(db, "documentPersonMentionKeys", reservedKeyId), {
    recordType: "uniqueKey", keyId: reservedKeyId, mentionId: reservedMentionId, ...reservedData,
    createdAt: reservedTimestamp, createdBy: adminUid
  });
  reservedBatch.set(doc(db, "genealogyEvents", reservedEventId), {
    ...createDocumentPersonMentionEvent({
      id: reservedEventId, eventType: "documentPersonMention.created",
      mentionId: reservedMentionId, actorUid: adminUid,
      newVersionId: reservedEventId, after: reservedHead
    }),
    createdAt: reservedTimestamp
  });
  await expectR04Denied(
    reservedBatch.commit(),
    "séparateur réservé dans le tuple"
  );
  assert.equal((await getDoc(doc(db, "documentPersonMentions", reservedMentionId))).exists(), false,
    "les séparateurs réservés ne peuvent pas rendre le tuple ambigu");
  const independentMentionId = `r04-mention-independent-${suffix}`;
  await store.create({
    id: independentMentionId, eventId: `r04-independent-create-${suffix}`,
    data: { ...data, role: "lecteur", context: "relation documentaire distincte" }, actorUid: adminUid
  });
  assert.equal((await getDoc(doc(db, "documentPersonMentions", independentMentionId))).data().status, "active",
    "une seconde relation indépendante document-personne est admise");
  const mentionRef = doc(db, "documentPersonMentions", mentionId);
  const before = (await getDoc(mentionRef)).data();
  assert.equal(before.status, "active");
  assert.equal(before.version, 1);
  await store.revise({
    id: mentionId, eventId: `r04-revise-${suffix}`,
    data: { ...data, role: "parent", context: "relation distincte et révisée" }, actorUid: adminUid
  });
  const revised = (await getDoc(mentionRef)).data();
  assert.equal(revised.version, 2);
  assert.equal(revised.role, "parent");
  const revisionEvent = (await getDoc(doc(db, "genealogyEvents", `r04-revise-${suffix}`))).data();
  assert.equal(revisionEvent.mentionBefore.version, 1);
  assert.equal(revisionEvent.mentionAfter.version, 2);
  const staleKeyEventId = `r04-stale-key-${suffix}`;
  const staleKeyAfter = {
    ...revised, role: "role sans nouvelle clé", version: revised.version + 1,
    eventId: staleKeyEventId, updatedAt: serverTimestamp(), updatedBy: adminUid
  };
  const staleKeyBatch = writeBatch(db);
  staleKeyBatch.update(mentionRef, {
    role: staleKeyAfter.role, version: staleKeyAfter.version, eventId: staleKeyEventId,
    updatedAt: staleKeyAfter.updatedAt, updatedBy: adminUid
  });
  staleKeyBatch.set(doc(db, "genealogyEvents", staleKeyEventId), {
    id: staleKeyEventId,
    eventType: "documentPersonMention.revised", objectType: "documentPersonMention",
    objectId: mentionId, actorUid: adminUid, createdAt: serverTimestamp(),
    previousVersionId: revised.eventId, newVersionId: staleKeyEventId,
    reason: "Modification avec ancienne clé",
    mentionBefore: revised, mentionAfter: staleKeyAfter
  });
  await expectR04Denied(staleKeyBatch.commit(), "ancienne clé après modification du rôle");
  assert.equal((await getDoc(mentionRef)).data().role, "parent",
    "une modification de rôle ne conserve pas une clé devenue incohérente");
  for (const [label, eventType, previousVersionId, before] of [
    ["created", "documentPersonMention.created", null, null],
    ["revised", "documentPersonMention.revised", revised.eventId, revised],
    ["retracted", "documentPersonMention.retracted", revised.eventId, revised]
  ]) {
    const isolatedEventId = `r04-isolated-${label}-${suffix}`;
    await expectR04Denied(setDoc(doc(db, "genealogyEvents", isolatedEventId), {
      id: isolatedEventId,
      eventType, objectType: "documentPersonMention", objectId: mentionId,
      actorUid: adminUid, createdAt: serverTimestamp(), previousVersionId,
      newVersionId: isolatedEventId, reason: `Événement ${label} isolé`,
      mentionBefore: before, mentionAfter: revised
    }), `événement ${label} isolé`);
    assert.equal((await getDoc(doc(db, "genealogyEvents", isolatedEventId))).exists(), false,
      `un événement ${label} sans transition de tête est refusé`);
  }
  const mismatchedEventId = `r04-mismatched-event-id-${suffix}`;
  const mismatchedAfter = {
    ...revised, version: revised.version + 1, eventId: `different-${mismatchedEventId}`,
    updatedAt: serverTimestamp(), updatedBy: adminUid
  };
  const mismatchedEventBatch = writeBatch(db);
  mismatchedEventBatch.update(mentionRef, {
    version: mismatchedAfter.version, eventId: mismatchedAfter.eventId,
    updatedAt: mismatchedAfter.updatedAt, updatedBy: adminUid
  });
  mismatchedEventBatch.set(doc(db, "genealogyEvents", mismatchedEventId), {
    id: mismatchedEventId,
    eventType: "documentPersonMention.revised", objectType: "documentPersonMention",
    objectId: mentionId, actorUid: adminUid, createdAt: serverTimestamp(),
    previousVersionId: revised.eventId, newVersionId: mismatchedEventId,
    reason: "Identifiant d’événement non lié à la tête",
    mentionBefore: revised, mentionAfter: mismatchedAfter
  });
  await expectR04Denied(mismatchedEventBatch.commit(), "eventId discordant");
  assert.equal((await getDoc(mentionRef)).data().version, revised.version,
    "l’identifiant de l’événement doit être celui de la nouvelle tête");
  const activeKeyRef = doc(db, "documentPersonMentionKeys", revised.duplicateKeyId);
  await expectR04Denied(updateDoc(activeKeyRef, { role: "contournement" }), "clé d’unicité immuable");
  await expectR04Denied(deleteDoc(activeKeyRef), "suppression directe de clé active");
  const forgedEventId = `r04-forged-${suffix}`;
  const forgedAfter = {
    ...revised, version: 3, eventId: forgedEventId, updatedAt: serverTimestamp(), updatedBy: adminUid
  };
  const forgedEvent = writeBatch(db);
  forgedEvent.update(mentionRef, {
    version: 3, eventId: forgedEventId, updatedAt: serverTimestamp(), updatedBy: adminUid
  });
  forgedEvent.set(doc(db, "genealogyEvents", forgedEventId), {
    id: forgedEventId,
    eventType: "documentPersonMention.revised", objectType: "documentPersonMention",
    objectId: mentionId, actorUid: adminUid, createdAt: serverTimestamp(),
    previousVersionId: revised.eventId, newVersionId: forgedEventId,
    reason: "Tentative synthétique avec snapshot falsifié",
    mentionBefore: { ...revised, role: "snapshot falsifié" }, mentionAfter: forgedAfter
  });
  await expectR04Denied(forgedEvent.commit(), "snapshot avant falsifié");
  assert.equal((await getDoc(mentionRef)).data().version, 2, "le snapshot avant falsifié ne modifie pas la tête");
  const forgedAfterEventId = `r04-forged-after-${suffix}`;
  const forgedAfterHead = {
    ...revised, version: 3, eventId: forgedAfterEventId,
    updatedAt: serverTimestamp(), updatedBy: adminUid
  };
  const forgedAfterSnapshot = { ...forgedAfterHead, context: "snapshot après falsifié" };
  const forgedAfterBatch = writeBatch(db);
  forgedAfterBatch.update(mentionRef, {
    version: 3, eventId: forgedAfterEventId,
    updatedAt: forgedAfterHead.updatedAt, updatedBy: adminUid
  });
  forgedAfterBatch.set(doc(db, "genealogyEvents", forgedAfterEventId), {
    id: forgedAfterEventId, eventType: "documentPersonMention.revised",
    objectType: "documentPersonMention", objectId: mentionId, actorUid: adminUid,
    createdAt: serverTimestamp(), previousVersionId: revised.eventId,
    newVersionId: forgedAfterEventId, reason: "Snapshot après falsifié",
    mentionBefore: revised, mentionAfter: forgedAfterSnapshot
  });
  await expectR04Denied(forgedAfterBatch.commit(), "snapshot après falsifié");
  assert.equal((await getDoc(mentionRef)).data().version, 2, "le snapshot après falsifié ne modifie pas la tête");
  const mismatchedTypeEventId = `r04-mismatched-type-${suffix}`;
  const mismatchedTypeTimestamp = serverTimestamp();
  const mismatchedTypeAfter = {
    ...revised, status: "retracted", version: revised.version + 1,
    eventId: mismatchedTypeEventId, updatedAt: mismatchedTypeTimestamp, updatedBy: adminUid
  };
  const mismatchedTypeBatch = writeBatch(db);
  mismatchedTypeBatch.update(mentionRef, {
    status: "retracted", version: mismatchedTypeAfter.version, eventId: mismatchedTypeEventId,
    updatedAt: mismatchedTypeTimestamp, updatedBy: adminUid
  });
  mismatchedTypeBatch.delete(activeKeyRef);
  mismatchedTypeBatch.set(doc(db, "genealogyEvents", mismatchedTypeEventId), {
    id: mismatchedTypeEventId, eventType: "documentPersonMention.revised",
    objectType: "documentPersonMention", objectId: mentionId, actorUid: adminUid,
    createdAt: mismatchedTypeTimestamp, previousVersionId: revised.eventId,
    newVersionId: mismatchedTypeEventId, reason: "Type révisé pour un retrait",
    mentionBefore: revised, mentionAfter: mismatchedTypeAfter
  });
  await expectR04Denied(mismatchedTypeBatch.commit(), "type d’événement discordant");
  assert.equal((await getDoc(mentionRef)).data().status, "active",
    "un retrait ne peut pas être historisé comme une révision");
  await store.retract({ id: mentionId, eventId: `r04-retract-${suffix}`, actorUid: adminUid });
  const retracted = (await getDoc(mentionRef)).data();
  assert.equal(retracted.status, "retracted", "le retrait reste une tombstone auditée");
  assert.equal(retracted.version, 3);
  const retractEvent = (await getDoc(doc(db, "genealogyEvents", `r04-retract-${suffix}`))).data();
  assert.equal(retractEvent.mentionBefore.version, 2);
  assert.equal(retractEvent.mentionAfter.version, 3);
  assert.equal(retractEvent.mentionAfter.status, "retracted");
  assert.equal((await getDoc(doc(db, "documentPersonMentionKeys", before.duplicateKeyId))).exists(), false);
  assert.equal((await getDoc(doc(db, "documentPersonMentions", independentMentionId))).data().status, "active",
    "le retrait ne touche pas une autre relation indépendante");
  assert.equal((await getDoc(doc(db, "genealogyEvents", `r04-create-${suffix}`))).exists(), true);
  await expectR04Denied(updateDoc(mentionRef, { createdBy: "falsification" }), "auteur de création immuable");
  await expectR04Denied(deleteDoc(mentionRef), "suppression directe de mention");
  await signOutAll();
  const pendingEmail = `r04-pending-${suffix}@test-fictif.fr`;
  const pendingCredential = await createUserWithEmailAndPassword(auth, pendingEmail, "r04-pending-fictif-123");
  await setDoc(doc(db, "users", pendingCredential.user.uid), {
    email: pendingEmail, displayName: "R04 en attente", photo: "", role: "member", status: "pending"
  });
  await expectDenied(getDoc(mentionRef));
  await expectR04Denied(store.create({
    id: `r04-pending-write-${suffix}`, eventId: `r04-pending-event-${suffix}`,
    data: { ...data, context: "écriture non approuvée" }, actorUid: pendingCredential.user.uid
  }), "écriture par utilisateur non approuvé");
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const maintenanceUrl = `http://${HOST}:${EMULATOR_PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/settings/maintenance`;
  const maintenanceResponse = await fetch(maintenanceUrl, {
    method: "PATCH",
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: { expiresAt: { timestampValue: new Date(Date.now() + 60_000).toISOString() } }
    })
  });
  assert.equal(maintenanceResponse.ok, true, `verrou de maintenance synthétique créé dans l’émulateur : HTTP ${maintenanceResponse.status}`);
  try {
    const maintenanceMentionId = `r04-maintenance-${suffix}`;
    await expectR04Denied(store.create({
      id: maintenanceMentionId, eventId: `r04-maintenance-event-${suffix}`,
      data: { ...data, context: "écriture pendant la maintenance" }, actorUid: adminUid
    }), "écriture pendant la maintenance");
    assert.equal((await getDoc(doc(db, "documentPersonMentions", maintenanceMentionId))).exists(), false,
      "la maintenance bloque la mention sans écriture partielle");
  } finally {
    await deleteEmulatorFixture(["settings", "maintenance"]);
  }
  await signOutAll();
});

test("suppression définitive : une nouvelle dépendance Source → Preuve est refusée sous verrou", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const sourceId = "supp-race-source";
  const sourceData = { id: sourceId, title: "Source verrouillée", documentIds: [], personIds: [], status: "active" };
  const proofId = "supp-race-dependent-proof";
  const proofData = {
    id: proofId, factId: "fact-race-dependent", factType: "birth.date", personIds: [], documentId: sourceId,
    pageId: null, passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
    citation: { textIt: null, translationFr: null }, sourceValue: null, relation: "supports",
    interpretation: "", technicalStatus: "active"
  };
  const dependencyQueryStarted = deferred();
  const continueCollection = deferred();
  const creationRead = deferred();
  const continueCreation = deferred();
  const deletionStore = createGenealogyCollaborationStore(db, {
    doc, runTransaction, serverTimestamp, collection, query, where,
    getDocs: async target => {
      dependencyQueryStarted.resolve();
      await continueCollection.promise;
      return getDocs(target);
    }
  });
  const pausingTransactionStore = createGenealogyCollaborationStore(db, {
    doc, serverTimestamp, collection, query, where, getDocs,
    runTransaction: (database, updateFunction) => runTransaction(database, transaction => updateFunction({
      get: async reference => {
        const snapshot = await transaction.get(reference);
        creationRead.resolve();
        await continueCreation.promise;
        return snapshot;
      },
      set: (...args) => transaction.set(...args),
      update: (...args) => transaction.update(...args),
      delete: (...args) => transaction.delete(...args)
    }))
  });
  let deletion;
  let proofCreation;
  try {
    await store.createOfficial({ type: "source", id: sourceId, revisionId: "supp-race-source-r1", eventId: "supp-race-source-e1", data: sourceData, actorUid: adminUid });
    proofCreation = pausingTransactionStore.createOfficial({
      type: "proof", id: proofId, revisionId: "supp-race-dependent-r1", eventId: "supp-race-dependent-e1",
      data: proofData, actorUid: adminUid
    });
    await creationRead.promise;
    deletion = deletionStore.deleteOfficial({ type: "source", id: sourceId, actorUid: adminUid });
    await dependencyQueryStarted.promise;
    assert.equal((await getDoc(doc(db, "officialDeletionLocks", "source", "objects", sourceId))).exists(), true, "le verrou Source est acquis avant la recherche des dépendances");
    continueCreation.resolve();
    await expectDenied(proofCreation);
    assert.equal((await getDoc(doc(db, "genealogyProofs", proofId))).exists(), false, "la tentative refusée ne crée pas de head partiel");
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "supp-race-dependent-r1"))).exists(), false, "la tentative refusée ne crée pas de révision orpheline");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "supp-race-dependent-e1"))).exists(), false, "la tentative refusée ne crée pas d'événement partiel");
    continueCollection.resolve();
    assert.equal((await deletion).deleted, true, "la callable finalise après le refus de la dépendance concurrente");
    assert.equal((await getDoc(doc(db, "sourceDocuments", sourceId))).exists(), false, "source supprimée sans dépendance");
    assert.equal((await getDocs(query(collection(db, "genealogyProofs"), where("data.documentId", "==", sourceId)))).size, 0, "la tentative de dépendance concurrente est absente");
    assert.equal((await getDocs(query(collection(db, "sourceRevisions"), where("objectId", "==", sourceId)))).size, 0, "révision supprimée dans la transaction serveur");
    assert.equal((await getDoc(doc(db, "officialDeletionLocks", "source", "objects", sourceId))).exists(), false, "verrou supprimé atomiquement");
  } finally {
    continueCreation.resolve();
    continueCollection.resolve();
    await proofCreation?.catch(() => {});
    await deletion?.catch(() => {});
    await store.deleteOfficial({ type: "proof", id: proofId, actorUid: adminUid }).catch(() => {});
    await store.deleteOfficial({ type: "source", id: sourceId, actorUid: adminUid }).catch(() => {});
    await signOutAll();
  }
});

test("suppression définitive : une erreur de collecte ne présente pas une suppression partielle", async () => {
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const proofId = "supp-query-failure-proof";
  const proofData = {
    id: proofId, factId: "fact-query-failure", factType: "death.date", personIds: [], documentId: null,
    pageId: null, passageId: null, transcriptionRevisionId: null, photographId: null, zone: null,
    citation: { textIt: null, translationFr: null }, sourceValue: null, relation: "supports",
    interpretation: "", technicalStatus: "active"
  };
  try {
    await store.createOfficial({ type: "proof", id: proofId, revisionId: "supp-query-failure-r1", eventId: "supp-query-failure-e1", data: proofData, actorUid: adminUid });
    const failingStore = createGenealogyCollaborationStore(db, {
      doc, runTransaction, serverTimestamp, collection, query, where,
      getDocs: async () => { throw new Error("Échec de lecture simulé"); }
    });
    await assert.rejects(
      () => failingStore.deleteOfficial({ type: "proof", id: proofId, actorUid: adminUid }),
      /Échec de lecture simulé/,
      "l'appel ne retourne pas un succès si la collecte échoue"
    );
    assert.equal((await getDoc(doc(db, "genealogyProofs", proofId))).exists(), true, "le head est conservé");
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "supp-query-failure-r1"))).exists(), true, "la révision est conservée");
    assert.equal((await getDoc(doc(db, "officialDeletionLocks", "proof", "objects", proofId))).exists(), false, "le verrou est libéré après l'échec");
    assert.equal((await getDoc(doc(db, "genealogyEvents", "supp-query-failure-e1"))).exists(), true, "l'événement est conservé");
  } finally {
    await store.deleteOfficial({ type: "proof", id: proofId, actorUid: adminUid }).catch(() => {});
    await signOutAll();
  }
});

// ─── LOT 2B.2 : BROUILONS SYNCHRONISÉS (transcriptionDrafts) ────────────────
// Collection privée par propriétaire : aucun test n'écrit ailleurs que dans
// l'espace du compte connecté, aucune donnée de production n'est concernée.

function transcriptionDraftRef(ownerUid) {
  return doc(db, "transcriptionDrafts", ownerUid, "documents", "doc-sync", "pages", "page-sync");
}

function transcriptionDraftPayload(ownerUid, overrides = {}) {
  const now = new Date().toISOString();
  return {
    ownerUid,
    documentId: "doc-sync",
    pageId: "page-sync",
    snapshot: {
      documentId: "doc-sync",
      pageId: "page-sync",
      original: [],
      passages: [{ id: "p-1", order: 0, textIt: "Anno 1891", translationFr: "L'annee 1891" }],
      createdIds: [],
      selectedPassageId: "p-1"
    },
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: ownerUid,
    ...overrides
  };
}

test("LOT 2B.2 — brouillons : création, lecture, incrémentation de version et nettoyage par le propriétaire", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    const ref = transcriptionDraftRef(memberUid);
    await setDoc(ref, transcriptionDraftPayload(memberUid));
    const created = await getDoc(ref);
    assert.equal(created.exists(), true, "création acceptée pour le propriétaire");
    assert.equal(created.data().version, 1, "première version = 1");
    assert.equal(created.data().updatedBy, memberUid, "écrivain = propriétaire");
    assert.equal(created.data().ownerUid, memberUid, "propriétaire porté par le document");
    // Écriture concurrente type application : relecture, incrémentation stricte.
    await runTransaction(db, async transaction => {
      const live = await transaction.get(ref);
      assert.equal(live.data().version, 1);
      transaction.set(ref, {
        ...live.data(),
        snapshot: { ...live.data().snapshot, passages: [{ id: "p-1", order: 0, textIt: "Anno 1892", translationFr: null }] },
        version: live.data().version + 1,
        updatedAt: new Date().toISOString()
      });
    });
    const updated = await getDoc(ref);
    assert.equal(updated.data().version, 2, "incrémentation acceptée");
    assert.equal(updated.data().snapshot.passages[0].textIt, "Anno 1892", "contenu distant mis à jour");
    await deleteDoc(ref);
    assert.equal((await getDoc(ref)).exists(), false, "nettoyage du propriétaire accepté");
  } finally {
    await signOutAll();
  }
});

test("LOT 2B.2 — brouillons : isolation stricte entre comptes et hors connexion", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const memberRef = transcriptionDraftRef(memberUid);
  await setDoc(memberRef, transcriptionDraftPayload(memberUid));
  await signOutAll();
  try {
    await expectDenied(getDoc(memberRef), "lecture anonyme refusée");
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expectDenied(getDoc(memberRef), "un autre compte (même admin) ne lit pas les brouillons d'autrui");
    await expectDenied(deleteDoc(memberRef), "suppression par autrui refusée");
    await expectDenied(setDoc(memberRef, { ...transcriptionDraftPayload(memberUid), version: 2, updatedAt: new Date().toISOString() }), "écriture par autrui refusée");
    // Le compte admin peut créer son propre espace privé — jamais celui d'autrui.
    const adminOwnRef = transcriptionDraftRef(adminUid);
    await setDoc(adminOwnRef, transcriptionDraftPayload(adminUid));
    assert.equal((await getDoc(adminOwnRef)).exists(), true, "espace privé du compte lui-même");
    await deleteDoc(adminOwnRef);
    await signOutAll();
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    await deleteDoc(memberRef);
  } finally {
    await signOutAll();
  }
});

test("LOT 2B.2 — brouillons : deux écritures concurrentes ne s'écrasent jamais", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const ref = transcriptionDraftRef(memberUid);
  try {
    await setDoc(ref, transcriptionDraftPayload(memberUid)); // v1 — appareil A
    // Appareil A publie la version 2.
    await runTransaction(db, async transaction => {
      const live = await transaction.get(ref);
      transaction.set(ref, {
        ...live.data(),
        snapshot: { ...live.data().snapshot, passages: [{ id: "p-1", order: 0, textIt: "Appareil A", translationFr: null }] },
        version: live.data().version + 1,
        updatedAt: new Date().toISOString()
      });
    });
    // Appareil B, avec une base obsolète, tente la version 2 sans incrémentation :
    // refusé par les règles — l'état distant n'est pas écrasé.
    await expectDenied(runTransaction(db, async transaction => {
      const live = await transaction.get(ref);
      transaction.set(ref, {
        ...live.data(),
        snapshot: { ...live.data().snapshot, passages: [{ id: "p-1", order: 0, textIt: "Appareil B", translationFr: null }] },
        version: live.data().version,
        updatedAt: new Date().toISOString()
      });
    }), "écriture sans incrémentation refusée");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, {
      snapshot: { ...transcriptionDraftPayload(memberUid).snapshot, passages: [{ id: "p-1", order: 0, textIt: "Appareil B", translationFr: null }] }
    })), "réécriture en version 1 sur un document existant refusée");
    const survivor = await getDoc(ref);
    assert.equal(survivor.data().version, 2, "la version la plus récente reste en place");
    assert.equal(survivor.data().snapshot.passages[0].textIt, "Appareil A", "le contenu de l'appareil A n'a jamais été écrasé");
  } finally {
    await deleteDoc(ref).catch(() => {});
    await signOutAll();
  }
});

test("LOT 2B.2 — brouillons : suppression du propriétaire autorisée à toute version, sans aucune tombstone", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const ref = transcriptionDraftRef(memberUid);
  try {
    await setDoc(ref, transcriptionDraftPayload(memberUid)); // v1
    await runTransaction(db, async transaction => {
      const live = await transaction.get(ref);
      transaction.set(ref, { ...live.data(), version: live.data().version + 1, updatedAt: new Date().toISOString() });
    });
    assert.equal((await getDoc(ref)).data().version, 2, "version portée à 2 avant suppression");
    // Suppression du propriétaire : les règles ne la conditionnent PAS à une
    // version (le pur gé est une décision applicative, testée dans le plan pur
    // et en navigateur) ; le compte échoue désormais la lecture, sans trace.
    await deleteDoc(ref);
    assert.equal((await getDoc(ref)).exists(), false, "après suppression : aucune donnée résiduelle");
    await expectDenied(getDoc(transcriptionDraftRef(adminUid)), "l'espace privé reste fermé aux autres comptes même après suppression");
    // Re-création immédiate du propriétaire autorisée par les règles : rien ne
    // marque « supprimé » — c'est la logique applicative (conflit sur version
    // connue) qui empêche une réapparition silencieuse, pas Firestore.
    await setDoc(ref, transcriptionDraftPayload(memberUid));
    const recreated = await getDoc(ref);
    assert.equal(recreated.exists(), true, "re-création du propriétaire acceptée (choix explicite possible)");
    assert.equal(recreated.data().version, 1, "re-création en version 1");
    await deleteDoc(ref);
  } finally {
    await deleteDoc(ref).catch(() => {});
    await signOutAll();
  }
});

test("LOT 2B.2 — brouillons : identifiants, champs et structure vérifiés", async () => {
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  const ref = transcriptionDraftRef(memberUid);
  try {
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { extraField: "ajoute" })), "champ inconnu refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { updatedBy: adminUid })), "écrivain différent du propriétaire refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { ownerUid: adminUid })), "propriétaire déclaré différent refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { version: "1" })), "version non entière refusée");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { version: 0 })), "version inférieure à 1 refusée");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { updatedAt: "31/10/2026" })), "horodatage hors format ISO refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, { createdAt: "2026-10-31" })), "horodatage de création hors format refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, {
      snapshot: { ...transcriptionDraftPayload(memberUid).snapshot, documentId: "autre-doc" }
    })), "snapshot d'un autre document refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, {
      snapshot: { ...transcriptionDraftPayload(memberUid).snapshot, commentaire: "champ libre" }
    })), "champ inconnu dans le snapshot refusé");
    await expectDenied(setDoc(ref, transcriptionDraftPayload(memberUid, {
      snapshot: { ...transcriptionDraftPayload(memberUid).snapshot, passages: "pas-une-liste" }
    })), "passages hors tableau refusé");
    // Mise à jour : la date de création ne peut pas être réécrite.
    await setDoc(ref, transcriptionDraftPayload(memberUid));
    await expectDenied(updateDoc(ref, transcriptionDraftPayload(memberUid, { version: 2, updatedAt: new Date().toISOString(), createdAt: "2000-01-01T00:00:00.000Z" })), "createdAt réécrit en update refusé");
    const stored = await getDoc(ref);
    await expectDenied(updateDoc(ref, { ...transcriptionDraftPayload(memberUid), version: 1, createdAt: stored.data().createdAt, updatedAt: new Date().toISOString() }), "update sans incrémentation refusée");
    await deleteDoc(ref);
  } finally {
    await deleteDoc(ref).catch(() => {});
    await signOutAll();
  }
});

// ─── LOT 2B.2 INCRÉMENT 2 : VALIDATION OFFICIELLE DES TRANSCRIPTIONS ────────
// Les permissions existantes ne sont PAS élargies : seule la création/la
// révision admin reste possible, avec deux invariants ajoutés — texte italien
// non vide côté base, immuabilité des révisions et versions strictement
// croissantes (aucune donnée de production n'est concernée).

function transcriptionOfficialContent({ textIt = "Ada, figlia di Giuseppe", translationFr = null, documentId = "doc-inc2", pageId = "page-inc2", changeKind = "initial" } = {}) {
  return {
    documentId,
    pageId,
    passages: [{
      id: "p-1", order: 0, textIt, translationFr, separatorAfter: "", unreadable: false,
      hypotheses: [], anchor: null, lineLabel: "l. 1",
      translationState: translationFr == null ? "not-started" : "current"
    }],
    transcriptionIt: textIt,
    translationFr,
    changeKind,
    justification: "Validation de la transcription",
    authorUid: adminUid,
    previousRevisionId: null
  };
}

test("LOT 2B.2 incrément 2 — transcriptions officielles : droits inchangés, italien non vide, révisions immuables", async () => {
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });
  const headRef = doc(db, "transcriptionHeads", "tx-inc2");

  /* Membre approuvé : aucune écriture officielle (permissions non élargies). */
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    await expectDenied(store.createOfficial({
      type: "transcription", id: "tx-inc2-member", revisionId: "tx-inc2-m-rev", eventId: "tx-inc2-m-ev",
      data: transcriptionOfficialContent({ documentId: "doc-member", pageId: "page-member" }),
      reason: "Validation d'un membre", actorUid: memberUid
    }), "création officielle interdite hors administrateur");
    await expectDenied(setDoc(doc(db, "transcriptionHeads", "tx-inc2-member"), {
      data: transcriptionOfficialContent(), version: 1,
      revisionId: "x", createdAt: serverTimestamp(), createdBy: memberUid,
      updatedAt: serverTimestamp(), updatedBy: memberUid, eventId: "x"
    }), "écriture directe interdite hors administrateur");
  } finally {
    await signOutAll();
  }

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    /* Première validation : version 1, SANS traduction française (facultative),
       head + révision + événement atomiques. */
    await store.createOfficial({
      type: "transcription", id: "tx-inc2", revisionId: "tx-inc2-rev1", eventId: "tx-inc2-ev1",
      data: transcriptionOfficialContent({ textIt: "Ada, figlia di Giuseppe", translationFr: null }),
      reason: "Validation de la transcription", actorUid: adminUid
    });
    const head = await getDoc(headRef);
    assert.equal(head.exists(), true, "en-tête créé");
    assert.equal(head.data().version, 1, "première version = 1");
    assert.equal(head.data().data.translationFr, null, "traduction française absente : acceptée");
    assert.equal((await getDoc(doc(db, "transcriptionRevisions", "tx-inc2-rev1"))).exists(), true, "révision immuable créée");

    /* Texte italien vide : refusé côté base (création ET révision). */
    await expectDenied(store.createOfficial({
      type: "transcription", id: "tx-inc2-empty", revisionId: "tx-inc2-e-rev", eventId: "tx-inc2-e-ev",
      data: transcriptionOfficialContent({ textIt: "" }),
      reason: "Validation invalide", actorUid: adminUid
    }), "création avec texte italien vide refusée");
    await expectDenied(store.reviseOfficial({
      type: "transcription", id: "tx-inc2", revisionId: "tx-inc2-e-rev2", eventId: "tx-inc2-e-ev2",
      data: transcriptionOfficialContent({ textIt: "", changeKind: "transcription-correction" }),
      reason: "Révision vide", actorUid: adminUid
    }), "révision avec texte italien vide refusée");

    /* Révision : version courante vérifiée puis version 2 écrite. */
    await store.reviseOfficial({
      type: "transcription", id: "tx-inc2", revisionId: "tx-inc2-rev2", eventId: "tx-inc2-ev2",
      data: transcriptionOfficialContent({ textIt: "Ada Rossi, figlia di Giuseppe", translationFr: null, changeKind: "transcription-correction" }),
      reason: "Validation de la révision", actorUid: adminUid, expectedRevisionId: "tx-inc2-rev1"
    });
    const revised = await getDoc(headRef);
    assert.equal(revised.data().version, 2, "révision publiée en version 2");
    assert.equal(revised.data().revisionId, "tx-inc2-rev2", "en-tête pointé vers la révision courante");
    const rev2 = await getDoc(doc(db, "transcriptionRevisions", "tx-inc2-rev2"));
    assert.equal(rev2.data().previousRevisionId, "tx-inc2-rev1", "chaîne des versions conservée");

    /* Validation concurrente / double clic : version courante périmée refusée,
       aucune écriture, aucune révision supplémentaire. */
    await assert.rejects(store.reviseOfficial({
      type: "transcription", id: "tx-inc2", revisionId: "tx-inc2-rev3", eventId: "tx-inc2-ev3",
      data: transcriptionOfficialContent({ textIt: "Encore", changeKind: "transcription-correction" }),
      reason: "Double validation", actorUid: adminUid, expectedRevisionId: "tx-inc2-rev1"
    }), /version officielle a changé/, "expectedRevisionId périmé refusé");
    assert.equal((await getDoc(headRef)).data().version, 2, "tête inchangée après tentative périmée");
    assert.equal((await getDoc(doc(db, "transcriptionRevisions", "tx-inc2-rev3"))).exists(), false, "aucune révision créée par la tentative refusée");
    await expectDenied(updateDoc(headRef, { version: 2 }), "réécriture de version sans incrémentation refusée");

    /* Immuabilité : révisions et en-tête ne sont jamais modifiables ni
       supprimables rétroactivement. */
    await expectDenied(updateDoc(doc(db, "transcriptionRevisions", "tx-inc2-rev1"), { data: transcriptionOfficialContent({ textIt: "Piraté" }) }), "mise à jour d'une révision refusée");
    await expectDenied(deleteDoc(doc(db, "transcriptionRevisions", "tx-inc2-rev1")), "suppression d'une révision refusée");
    await expectDenied(deleteDoc(headRef), "suppression de l'en-tête refusée");

    /* Lecture d'un historique pour un membre approuvé (consultation seule). */
  } finally {
    await signOutAll();
  }
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    const readable = await getDoc(headRef);
    assert.equal(readable.exists(), true, "membre approuvé : lecture de l'historique officiel");
  } finally {
    await signOutAll();
  }
});

// ─── LOT 2B.2 INCRÉMENT 3 : TRANSCRIPTION PROGRESSIVE ET RÉVISION SANS ──────
// L'italien non vide n'est exigé QUE sur transcriptionHeads (création ET
// révision). Les brouillons restent libres même incomplets, une révision qui
// n'affecte pas le texte italien reste acceptée, et le comportement du
// contrôle pour un texte d'espaces seuls est figé par ces assertions.

test("LOT 2B.2 incrément 3 — brouillon incomplet autorisé, révision traduction seule acceptée, espaces seuls documentés", async () => {
  const store = createGenealogyCollaborationStore(db, { doc, runTransaction, serverTimestamp, collection, query, where, getDocs });

  /* 1) Brouillon dont le texte italien est vide : accepté — la transcription
        progressive (sauvegardes au fil de l'eau) n'est pas bloquée par le
        contrôle officiel, qui ne vise que la collection des en-têtes. */
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    const draftRef = doc(db, "transcriptionDrafts", memberUid, "documents", "doc-sync", "pages", "page-sync");
    await setDoc(draftRef, transcriptionDraftPayload(memberUid, {
      snapshot: {
        documentId: "doc-sync", pageId: "page-sync", original: [],
        passages: [{ id: "p-1", order: 0, textIt: "", translationFr: null }],
        createdIds: [], selectedPassageId: "p-1"
      }
    }));
    assert.equal((await getDoc(draftRef)).exists(), true, "brouillon incomplet accepté (transcription progressive)");
    await deleteDoc(draftRef);
  } finally {
    await signOutAll();
  }

  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    /* 2) Blancs seuls : la référence actuelle refuse tout texte italien
          composé uniquement de blancs — espaces, retour à la ligne, blancs
          Unicode (propriété White_Space, même jeu que le trim applicatif).
          Un ancien fichier fourni via FIRESTORE_RULES_COMPLETE (formule
          size() > 0 seule) conserve le comportement historique, asserté tel
          quel selon les règles réellement chargées. */
    if (transcriptionRulesRejectWhitespaceOnly) {
      const whitespaceCases = [
        ["espaces", "   "],
        ["retour à la ligne", "\n"],
        ["blancs Unicode (NBSP)", "\u00A0\u00A0"]
      ];
      for (let index = 0; index < whitespaceCases.length; index++) {
        const [label, textIt] = whitespaceCases[index];
        await expectDenied(store.createOfficial({
          type: "transcription", id: `tx-inc3-ws-${index}`, revisionId: `tx-inc3-ws-${index}-rev`, eventId: `tx-inc3-ws-${index}-ev`,
          data: transcriptionOfficialContent({ textIt, translationFr: null }),
          reason: `Blancs seuls : ${label}`, actorUid: adminUid
        }), `texte italien de ${label} seuls refusé`);
      }
    } else {
      await store.createOfficial({
        type: "transcription", id: "tx-inc3-spaces", revisionId: "tx-inc3-s-rev", eventId: "tx-inc3-s-ev",
        data: transcriptionOfficialContent({ textIt: "   ", translationFr: null }),
        reason: "Espaces seuls", actorUid: adminUid
      });
      assert.equal((await getDoc(doc(db, "transcriptionHeads", "tx-inc3-spaces"))).exists(), true,
        "ancien fichier fourni (formule historique size() > 0) : espaces seuls encore acceptés");
    }

    /* 3) Création officielle avec texte italien réel, puis révision qui ne
          change que la traduction française (italien identique) : acceptée —
          aucune modification sans rapport avec l'italien n'est bloquée. */
    await store.createOfficial({
      type: "transcription", id: "tx-inc3", revisionId: "tx-inc3-rev1", eventId: "tx-inc3-ev1",
      data: transcriptionOfficialContent({ textIt: "Ada, figlia di Giuseppe", translationFr: null }),
      reason: "Validation de la transcription", actorUid: adminUid
    });
    await store.reviseOfficial({
      type: "transcription", id: "tx-inc3", revisionId: "tx-inc3-rev2", eventId: "tx-inc3-ev2",
      data: transcriptionOfficialContent({ textIt: "Ada, figlia di Giuseppe", translationFr: "Ada, fille de Giuseppe", changeKind: "translation-correction" }),
      reason: "Traduction française ajoutée", actorUid: adminUid, expectedRevisionId: "tx-inc3-rev1"
    });
    const head = await getDoc(doc(db, "transcriptionHeads", "tx-inc3"));
    assert.equal(head.data().version, 2, "révision limitée à la traduction acceptée (v2)");
    assert.equal(head.data().data.translationFr, "Ada, fille de Giuseppe", "traduction française enregistrée");
    assert.equal(head.data().data.transcriptionIt, "Ada, figlia di Giuseppe", "texte italien inchangé");
  } finally {
    await signOutAll();
  }
});


// ─── LOT 01-B2-F : index de sujets et marqueur de conversion ────────────────

test("B4 : index sujet calculé par callable; falsifications SDK directes refusées", async () => {
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    const documentId = "b2f-assert-document";
    await setDoc(doc(db, "people", "b2f-person-a"), { firstName: "Ada", lastName: "Fictif" });
    await setDoc(doc(db, "people", "b2f-person-b"), { firstName: "Grace", lastName: "Fictif" });
    await setDoc(doc(db, "documents", documentId), { title: "Acte fictif B2-F", type: "Acte de naissance" });

    const buildAssertion = (suffix, subjects, subjectPersonIds) => {
      const batch = writeBatch(db);
      const stamp = serverTimestamp();
      batch.set(doc(db, "genealogyAssertions", suffix), {
        documentId, sourceId: null, subjectPersonIds, revisionId: `${suffix}-rev`,
        version: 1, schemaVersion: 1, state: "active", createdAt: stamp, createdBy: adminUid,
        updatedAt: stamp, updatedBy: adminUid, eventId: `${suffix}-ev`
      });
      batch.set(doc(db, "genealogyAssertionRevisions", `${suffix}-rev`), {
        objectId: suffix, revisionNumber: 1, schemaVersion: 1, previousRevisionId: null,
        authorUid: adminUid, createdAt: stamp, eventId: `${suffix}-ev`,
        data: {
          schemaVersion: 1, documentId, sourceId: null, kind: "person-name",
          literalValue: "Ada", normalizedValue: "Ada", translation: null, interpretation: null,
          subjects, subjectPersonIds, references: [],
          eventDateInfo: null, referenceDateInfo: null, actDateInfo: null, collectionDateInfo: null,
          attestedPeriod: null, readingUncertainty: "certain", identificationUncertainty: "certain",
          interpretationUncertainty: "certain", comments: "Fixture B2-F"
        }
      });
      batch.set(doc(db, "genealogyEvents", `${suffix}-ev`), {
        eventType: "assertion.created", objectType: "assertion", objectId: suffix,
        actorUid: adminUid, createdAt: stamp, previousVersionId: null,
        newVersionId: `${suffix}-rev`, reason: "Fixture B2-F"
      });
      return batch;
    };

    const oneSubject = [{ personId: "b2f-person-a", role: "subject" }];

    // Les anciens clients n'ont plus le droit d'écrire directement la tête,
    // même si leur incohérence paraît détectable par les Rules.
    await expectPermissionDenied(
      buildAssertion("b2f-foreign", oneSubject, ["b2f-person-a", "b2f-person-inconnue"]).commit());
    assert.equal((await getDoc(doc(db, "genealogyAssertions", "b2f-foreign"))).exists(), false,
      "aucune tête n'est créée pour un index contenant une personne étrangère");

    await expectPermissionDenied(
      buildAssertion("b2f-duplicate", oneSubject, ["b2f-person-a", "b2f-person-a"]).commit());
    assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", "b2f-duplicate-rev"))).exists(), false,
      "aucune révision n'est créée pour un index dupliqué");

    await expectPermissionDenied(buildAssertion("b2f-falsified", oneSubject, ["b2f-person-autre"]).commit());
    assert.equal((await getDoc(doc(db, "genealogyAssertions", "b2f-falsified"))).exists(), false);

    const store = createGenealogyAssertionStore(db, {
      doc, collection, query, where, limit, startAfter, getDoc, getDocs, runTransaction, serverTimestamp
    });
    await store.create({
      id: "b2f-unidentified", revisionId: "b2f-unidentified-rev", eventId: "b2f-unidentified-event",
      data: { documentId, kind: "free-text", literalValue: "Mention", subjects: [
        { personId: null, label: "nom illisible", role: "mentioned", identification: "unidentified", identificationUncertainty: "illegible" }
      ] }, actorUid: adminUid
    });
    assert.equal((await getDoc(doc(db, "genealogyAssertions", "b2f-unidentified"))).exists(), true,
      "une affirmation sans personne identifiée reste créable avec un index vide");
    await store.create({
      id: "b2f-multi", revisionId: "b2f-multi-rev", eventId: "b2f-multi-event",
      data: { documentId, kind: "relationship", subjects: [
        { personId: "b2f-person-a", role: "parent" }, { personId: "b2f-person-b", role: "child" }
      ], subjectPersonIds: ["b2f-person-foreign"] }, actorUid: adminUid
    });
    const saved = (await getDoc(doc(db, "genealogyAssertions", "b2f-multi"))).data();
    assert.deepEqual(saved.subjectPersonIds, ["b2f-person-a", "b2f-person-b"]);
    assert.equal((await store.listByPerson("b2f-person-a")).items.some(item => item.id === "b2f-multi"), true);
    assert.equal((await store.listByPerson("b2f-person-b")).items.some(item => item.id === "b2f-multi"), true);
    assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", "b2f-multi-rev"))).data().data.subjectPersonIds.join(","), "b2f-person-a,b2f-person-b");
  } finally {
    await signOutAll();
  }
});

test("B4 : les anciens clients ne peuvent pas créer, remplacer ni supprimer des marqueurs de conversion", async () => {
  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  try {
    const professions = [{ id: "b2f-entry-0", label: "Maçon", attestations: [] }];
    await setDoc(doc(db, "people", "b2f-marker-99"), {
      firstName: "Fictif", lastName: "QuatreVingtDixNeuf", professions
    });
    await expectPermissionDenied(updateDoc(doc(db, "people", "b2f-marker-99"), {
      professionFactLinks: { forged: "b2f-entry-0" }
    }));
    await expectPermissionDenied(updateDoc(doc(db, "people", "b2f-marker-99"), { professions: [] }));
    const untouched = (await getDoc(doc(db, "people", "b2f-marker-99"))).data().professions;
    assert.deepEqual(untouched, professions,
      "les attestations et l'entrée legacy sont conservées après les refus directs");
    assert.equal("professionFactLinks" in (await getDoc(doc(db, "people", "b2f-marker-99"))).data(), false);
    await signOutAll();
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    await assert.rejects(invokeBusinessCommand("profession.legacy-edit", {
      action: "add", personId: "b2f-marker-99", entry: { id: "forged-entry", label: "Usurpée" },
      eventId: "b2f-member-event", reason: "Tentative non autorisée"
    }), error => /permission-denied/i.test(error?.code || ""));
    assert.deepEqual((await getDoc(doc(db, "people", "b2f-marker-99"))).data().professions, professions,
      "la callable refuse également le membre sans mutation partielle");
  } finally {
    await signOutAll();
  }
});

/* ── GF01/GF02 : la compatibilité information ↔ fait est autoritative à la
   persistance. Les refus viennent des Rules Firestore (écriture SDK directe
   comprise), jamais du seul filtre d'interface. ─────────────────────────── */
test("GF02 : rapprochements compatibles, refus autoritatifs, droits et effets partiels", async () => {
  const strictRules = await readFile(new URL("../firestore.rules", import.meta.url), "utf8");
  const CONTROL = "|| proofAssertionLinkConsistent(data);";
  const preControlRules = strictRules.replace(CONTROL, "|| true;");
  assert.notEqual(preControlRules, strictRules,
    "la simulation des règles d’avant le contrôle doit réellement neutraliser le contrôle");
  const putRules = async content => {
    const response = await fetch(`http://${HOST}:${EMULATOR_PORT}/emulator/v1/projects/${EMULATOR_PROJECT_ID}:securityRules`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content }] } })
    });
    assert.equal(response.ok, true, `chargement des règles : ${response.status} ${await response.text()}`);
  };

  await signOutAll();
  await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
  const collaboration = createGenealogyCollaborationStore(db, {
    doc, collection, query, where, limit, getDoc, getDocs, runTransaction, serverTimestamp
  });
  const assertionStore = createGenealogyAssertionStore(db, {
    doc, collection, query, where, limit, getDoc, getDocs, runTransaction, serverTimestamp
  });

  /* ── Fixtures fictives (aucune donnée réelle) ───────────────────────────── */
  for (const id of ["gf-person-a", "gf-person-b", "gf-person-c", "gf-person-d"]) {
    await setDoc(doc(db, "people", id), { firstName: "Fictif", lastName: id.slice(-1).toUpperCase() });
  }
  await setDoc(doc(db, "families", "gf-family"), {
    partnerIds: ["gf-person-a", "gf-person-b"], childIds: [], relationType: "marriage"
  });
  await setDoc(doc(db, "families", "gf-family-other"), {
    partnerIds: ["gf-person-c", "gf-person-d"], childIds: [], relationType: "marriage"
  });
  await setDoc(doc(db, "documents", "gf-doc"), { title: "Document fictif GF02", type: "Acte de mariage" });
  await setDoc(doc(db, "documents", "gf-doc-2"), { title: "Second document fictif GF02", type: "Acte de naissance" });

  const assertionInput = (kind, subjectIds) => ({
    documentId: "gf-doc",
    kind,
    literalValue: "valeur fictive",
    subjects: subjectIds.map(personId => ({ personId, role: "subject" })),
    references: [{ documentId: "gf-doc" }]
  });
  const createAssertion = (id, kind, subjectIds) => assertionStore.create({
    id, revisionId: `${id}-rev-1`, eventId: `${id}-ev-1`,
    data: assertionInput(kind, subjectIds), actorUid: adminUid, reason: "Affirmation fictive GF02"
  });
  await createAssertion("gf-assertion-name", "person-name", ["gf-person-a"]);
  await createAssertion("gf-assertion-occupation", "occupation", ["gf-person-a"]);
  await createAssertion("gf-assertion-free", "free-text", ["gf-person-a"]);
  await createAssertion("gf-assertion-date", "date", ["gf-person-a", "gf-person-b"]);

  const buildProof = ({ id, factId, factType, owner, assertionId, relation = "supports", scope = "whole-fact", personIds = ["gf-person-a"] }) => createGenealogyProof({
    id, factId, factType, factOwnerPersonId: owner ?? null, personIds, documentId: "gf-doc",
    sourceValue: "valeur fictive", relation, scope,
    assertionId: assertionId ?? null,
    assertionRevisionId: assertionId ? `${assertionId}-rev-1` : null
  });
  const writeProof = (proof, reason = "Rapprochement fictif GF02") => collaboration.createOfficial({
    type: "proof", id: proof.id, revisionId: `${proof.id}-rev-1`, eventId: `${proof.id}-ev-1`,
    data: proof, actorUid: adminUid, reason
  });
  const expectNoPartialEffect = async (id, promise) => {
    await expectPermissionDenied(promise);
    assert.equal((await getDoc(doc(db, "genealogyProofs", id))).exists(), false, `${id} : aucune tête écrite`);
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", `${id}-rev-1`))).exists(), false, `${id} : aucune révision écrite`);
    assert.equal((await getDoc(doc(db, "genealogyEvents", `${id}-ev-1`))).exists(), false, `${id} : aucun événement métier écrit`);
  };

  try {
    /* ── 1. Données historiques : un rapprochement incompatible existe déjà.
       Il est semé avec les règles d’avant le contrôle, exactement comme les
       données écrites avant la mise en place de GF02. ─────────────────────── */
    await putRules(preControlRules);
    const historical = buildProof({
      id: "gf-proof-historical", factId: "fact~person.r1~gf-person-a~person.gender",
      factType: "person.gender", owner: "gf-person-a", assertionId: "gf-assertion-name",
      relation: "mentions", scope: "attribute"
    });
    await writeProof(historical, "Rapprochement historique fictif (avant le contrôle)");
    await putRules(strictRules);

    const stored = (await getDoc(doc(db, "genealogyProofs", "gf-proof-historical"))).data();
    assert.equal(stored.data.assertionRevisionId, "gf-assertion-name-rev-1",
      "le rapprochement historique reste lisible avec ses références");
    assert.equal(stored.version, 1);

    /* Sa révision (lien inchangé) et son détachement restent possibles. */
    const revisedHistorical = { ...stored.data, sourceValue: "valeur corrigée" };
    await collaboration.reviseOfficial({
      type: "proof", id: "gf-proof-historical", revisionId: "gf-proof-historical-rev-2",
      eventId: "gf-proof-historical-ev-2", data: revisedHistorical,
      reason: "Correction de la valeur documentaire", actorUid: adminUid,
      expectedRevisionId: "gf-proof-historical-rev-1"
    });
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", "gf-proof-historical-rev-2"))).data().data.sourceValue,
      "valeur corrigée", "la révision d’un lien historique reste possible");
    const detached = detachProofFromFact(revisedHistorical, {
      reason: "Détachement fictif", eventId: "gf-proof-historical-ev-3", actorUid: adminUid
    });
    await collaboration.reviseOfficial({
      type: "proof", id: "gf-proof-historical", revisionId: "gf-proof-historical-rev-3",
      eventId: "gf-proof-historical-ev-3", data: detached,
      reason: "Détachement du rapprochement historique", actorUid: adminUid,
      expectedRevisionId: "gf-proof-historical-rev-2"
    });
    assert.equal((await getDoc(doc(db, "genealogyProofs", "gf-proof-historical"))).data().data.linkState,
      "detached", "le détachement d’un rapprochement historique reste possible");

    /* ── 2. Refus autoritatifs : toute nouvelle tentative incompatible échoue
       dans les Rules, sans aucun effet métier partiel. ───────────────────── */
    await expectNoPartialEffect("gf-proof-nature", writeProof(buildProof({
      id: "gf-proof-nature", factId: "fact~person.r1~gf-person-a~person.gender",
      factType: "person.gender", owner: "gf-person-a", assertionId: "gf-assertion-occupation"
    })));
    /* Même tentative, refusée par une écriture directe sur la collection
       (contournement du circuit tête + révision + événement). */
    await expectPermissionDenied(setDoc(doc(db, "genealogyProofs", "gf-proof-direct"), {
      data: buildProof({ id: "gf-proof-direct", factId: "fact~person.r1~gf-person-a~person.gender", factType: "person.gender", owner: "gf-person-a", assertionId: "gf-assertion-occupation" }),
      version: 1, revisionId: "gf-proof-direct-rev-1", createdAt: serverTimestamp(), createdBy: adminUid,
      updatedAt: serverTimestamp(), updatedBy: adminUid, eventId: "gf-proof-direct-ev-1"
    }));

    /* Un nom de personne ne justifie jamais un sexe (GF-CA02). */
    await expectNoPartialEffect("gf-proof-name-gender", writeProof(buildProof({
      id: "gf-proof-name-gender", factId: "fact~person.r1~gf-person-a~person.gender",
      factType: "person.gender", owner: "gf-person-a", assertionId: "gf-assertion-name"
    })));

    /* Une information libre n’a aucune compatibilité universelle (GF-CA03). */
    await expectNoPartialEffect("gf-proof-free-profession", writeProof(buildProof({
      id: "gf-proof-free-profession", factId: "fact~person.r1~gf-person-a~person.profession.label",
      factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-free"
    })));

    /* Sujet incompatible : le fait concerne une autre personne. */
    await expectNoPartialEffect("gf-proof-other-subject", writeProof(buildProof({
      id: "gf-proof-other-subject", factId: "fact~person.r1~gf-person-b~person.profession.label",
      factType: "person.profession.label", owner: "gf-person-b", assertionId: "gf-assertion-occupation"
    })));

    /* Contournement : type déclaré compatible, fait réellement visé autre. */
    await expectNoPartialEffect("gf-proof-forged-type", writeProof(buildProof({
      id: "gf-proof-forged-type", factId: "fact~person.r1~gf-person-a~person.gender",
      factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-occupation"
    })));

    /* Révision d'affirmation inexistante. */
    await expectNoPartialEffect("gf-proof-ghost-revision", collaboration.createOfficial({
      type: "proof", id: "gf-proof-ghost-revision", revisionId: "gf-proof-ghost-revision-rev-1",
      eventId: "gf-proof-ghost-revision-ev-1",
      data: { ...buildProof({ id: "gf-proof-ghost-revision", factId: "fact~person.r1~gf-person-a~person.profession.label", factType: "person.profession.label", owner: "gf-person-a" }), assertionId: "gf-assertion-occupation", assertionRevisionId: "gf-revision-fantome" },
      actorUid: adminUid, reason: "Révision fantôme"
    }));

    /* Fait de foyer n'appartenant à aucun sujet de l'information. */
    await expectNoPartialEffect("gf-proof-other-family", writeProof(buildProof({
      id: "gf-proof-other-family", factId: "fact~family.r1~gf-family-other~family.union.date",
      factType: "family.union.date", owner: "gf-family-other", assertionId: "gf-assertion-date",
      personIds: ["gf-person-a", "gf-person-b"]
    })));

    for (const id of ["gf-assertion-name", "gf-assertion-occupation", "gf-assertion-free", "gf-assertion-date"]) {
      assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", `${id}-rev-1`))).exists(), true,
        `la révision ${id}-rev-1 existe avant les écritures légitimes`);
    }
    assert.equal((await getDoc(doc(db, "families", "gf-family"))).exists(), true, "le Foyer fictif existe");
    assert.equal((await getDoc(doc(db, "families", "gf-family-other"))).exists(), true, "le second Foyer fictif existe");
    /* ── 3. Chemins légitimes : contradictions, mentions partielles et faits
       de foyer restent possibles. ────────────────────────────────────────── */
    const allowed = [
      ["gf-proof-dateperson", { factId: "fact~person~gf-person-a~birth.date", factType: "person.birth.date", owner: "gf-person-a", assertionId: "gf-assertion-date", personIds: ["gf-person-a", "gf-person-b"] }],
      ["gf-proof-family", { factId: "fact~family.r1~gf-family~family.union.date", factType: "family.union.date", owner: "gf-family", assertionId: "gf-assertion-date", personIds: ["gf-person-a", "gf-person-b"] }],
      ["gf-proof-compatible", { factId: "fact~person.r1~gf-person-a~person.profession.label", factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-occupation" }],
      ["gf-proof-contradiction", { factId: "fact~person.r1~gf-person-a~person.profession.label", factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-occupation", relation: "contradicts", scope: "attribute" }],
      ["gf-proof-partial", { factId: "fact~person.r1~gf-person-a~person.profession.label", factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-occupation", relation: "mentions", scope: "partial" }]
    ];
    for (const [id, spec] of allowed) {
      await writeProof({ ...buildProof({ id, ...spec }), id });
      assert.equal((await getDoc(doc(db, "genealogyProofs", id))).exists(), true, `${id} : rapprochement compatible accepté`);
      assert.equal((await getDoc(doc(db, "genealogyProofRevisions", `${id}-rev-1`))).exists(), true, `${id} : révision écrite`);
      assert.equal((await getDoc(doc(db, "genealogyEvents", `${id}-ev-1`))).exists(), true, `${id} : événement métier écrit`);
    }
    const familyProof = (await getDoc(doc(db, "genealogyProofs", "gf-proof-family"))).data().data;
    assert.equal(familyProof.factOwnerPersonId, "gf-family", "le propriétaire du fait de foyer est conservé");
    assert.deepEqual(familyProof.personIds, ["gf-person-a", "gf-person-b"], "les sujets sont conservés");

    /* ── 4. Un membre non administrateur ne peut pas écrire de justificatif. ── */
    await signOutAll();
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    await expectPermissionDenied(writeProof(buildProof({
      id: "gf-proof-member", factId: "fact~person.r1~gf-person-a~person.profession.label",
      factType: "person.profession.label", owner: "gf-person-a", assertionId: "gf-assertion-occupation"
    })));
    assert.equal((await getDoc(doc(db, "genealogyProofs", "gf-proof-member"))).exists(), false,
      "aucune écriture de membre sur les justificatifs");

    /* ── 5. Proposition : contribution autorisée, décision conforme, et
       l'intégration officielle incompatible reste refusée. ───────────────── */
    const proposal = createProposalDraft({
      id: "gf-proposal-1", type: "proof", authorUid: memberUid,
      targetType: "document", targetId: "gf-doc",
      payload: { factId: "fact~person.r1~gf-person-a~person.gender", factType: "person.gender" }
    });
    await collaboration.createProposal({ proposal, eventId: "gf-proposal-ev-1", actorUid: memberUid });
    await collaboration.submitProposal({ proposalId: "gf-proposal-1", eventId: "gf-proposal-ev-2", actorUid: memberUid });
    await signOutAll();
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    await collaboration.decideProposal({
      proposalId: "gf-proposal-1", decision: "accepted", reason: "Validée après examen",
      eventId: "gf-proposal-ev-3", notificationId: "gf-proposal-notif-1", actorUid: adminUid
    });
    const decided = (await getDoc(doc(db, "genealogyProposals", "gf-proposal-1"))).data();
    assert.equal(decided.status, "accepted", "la proposition compatible est validée selon les droits existants");
    /* Les notifications sont privées : seul leur destinataire peut les lire. */
    await signOutAll();
    await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
    assert.equal((await getDoc(doc(db, "genealogyNotifications", "gf-proposal-notif-1"))).data().recipientUid, memberUid,
      "l’auteur est notifié");
    await signOutAll();
    await signIn(adminUid, ADMIN_EMAIL, ADMIN_PASSWORD);
    assert.equal((await getDoc(doc(db, "genealogyProofs", "gf-proof-from-proposal"))).exists(), false,
      "l’acceptation ne crée aucune donnée officielle par elle-même");
    await expectNoPartialEffect("gf-proof-from-proposal", writeProof(buildProof({
      id: "gf-proof-from-proposal", factId: "fact~person.r1~gf-person-a~person.gender",
      factType: "person.gender", owner: "gf-person-a", assertionId: "gf-assertion-name"
    })));

    /* ── 6. Commande serveur appelée avec un payload falsifié. ────────────── */
    await assert.rejects(invokeBusinessCommand("assertion.create", {
      id: "gf-assertion-forged", revisionId: "gf-assertion-forged-rev-1", eventId: "gf-assertion-forged-ev-1",
      data: { ...assertionInput("occupation", ["gf-person-a"]), references: [{ documentId: "gf-doc-2" }] },
      reason: "Payload falsifié"
    }), error => /invalid-argument/i.test(error?.code || ""),
    "une référence forgée est refusée par la callable");
    assert.equal((await getDoc(doc(db, "genealogyAssertions", "gf-assertion-forged"))).exists(), false,
      "aucune affirmation n’est créée par un payload falsifié");

    /* ── 7. Rejeu idempotent d’une commande déjà traitée. ─────────────────── */
    const replay = await invokeBusinessCommand("assertion.create", {
      id: "gf-assertion-occupation", revisionId: "gf-assertion-occupation-rev-1",
      eventId: "gf-assertion-occupation-ev-1", data: assertionInput("occupation", ["gf-person-a"]),
      reason: "Rejeu de la même commande"
    });
    assert.equal(replay.idempotent, true, "le rejeu est absorbé en idempotence");
    const heads = await getDocs(query(collection(db, "genealogyAssertions")));
    const occupationHeads = heads.docs.filter(snapshot => snapshot.id === "gf-assertion-occupation");
    assert.equal(occupationHeads.length, 1, "aucune affirmation dupliquée par le rejeu");
  } finally {
    await putRules(strictRules);
    await signOutAll();
  }
});

/* ── D4 — arbitrage du 12 décembre 2026 : qualification des attestations
   historiques. CONVENTION MÉTIER HUMAINE (MISSION-PROD-01-CONT-01-CONTRACT.md
   §3), et non une valeur lue dans les données. Contrôles d'écriture sur
   structures synthétiques représentatives : aucune archive familiale n'est
   importée dans l'émulateur. ─────────────────────────────────────────────── */
test("D4 : la qualification d'une attestation historique est acceptée, persistée et jamais réinitialisée", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const personId = `d4-attest-person-${suffix}`;
  const eventId = `d4-attest-event-${suffix}`;
  const attestationId = `d4-attest-${suffix}`;
  const personRef = doc(db, "people", personId);
  const base = {
    id: attestationId,
    date: { type: "year", year: 1901 },
    documentIds: ["d4-doc"],
    sourceIds: [],
    proofIds: [],
    comment: "Attestation synthétique D4"
  };
  const withSupports = [{ ...base, relation: "supports" }];
  const withMentions = [{ ...base, relation: "mentions" }];
  const session = (id, reason, before, after, extra = {}) => invokeBusinessCommand("person.edit-session", {
    personId,
    expected: { birthAttestations: { exists: true, value: before } },
    changes: { birthAttestations: after },
    familyChanges: [],
    eventId: id,
    reason,
    ...extra
  });
  await signIn(memberUid, MEMBER_EMAIL, MEMBER_PASSWORD);
  try {
    await setDoc(doc(db, "people", personId), {
      firstName: "D4", lastName: "Fictif", lifeEvents: [], professions: [],
      birthAttestations: [base], updatedBy: memberUid
    });

    /* 1. Les Rules continuent de refuser l'écriture directe d'une liste legacy :
       aucune modification de Rules n'a été nécessaire ni introduite. */
    await expectPermissionDenied(updateDoc(personRef, { birthAttestations: withSupports }));

    /* 2. La commande métier accepte la clé `relation` et la persiste. */
    await session(eventId, "D4 : qualification initiale d'une attestation historique", [base], withSupports);
    let stored = (await getDoc(personRef)).data().birthAttestations[0];
    assert.equal(stored.relation, "supports", "la qualification initiale est réellement enregistrée");
    assert.equal(stored.id, attestationId, "l'identifiant est préservé");
    assert.deepEqual(stored.documentIds, ["d4-doc"], "les références documentaires sont préservées");
    assert.equal(stored.comment, "Attestation synthétique D4", "le commentaire est préservé");

    /* 3. Modification vers une autre valeur autorisée, persistée après relecture. */
    const secondEventId = `d4-attest-event-2-${suffix}`;
    await session(secondEventId, "D4 : modification de la qualification", withSupports, withMentions);
    stored = (await getDoc(personRef)).data().birthAttestations[0];
    assert.equal(stored.relation, "mentions", "la modification est persistée");

    /* 4. Un réenregistrement qui ne touche pas la qualification ne la
       réinitialise jamais vers « Confirme ». */
    const thirdEventId = `d4-attest-event-3-${suffix}`;
    const revised = [{ ...withMentions[0], comment: "Commentaire revu" }];
    await session(thirdEventId, "D4 : réenregistrement sans toucher la qualification", withMentions, revised);
    stored = (await getDoc(personRef)).data().birthAttestations[0];
    assert.equal(stored.relation, "mentions", "aucune réinitialisation vers Confirme lors d'un réenregistrement");
    assert.equal(stored.comment, "Commentaire revu", "l'autre modification est bien enregistrée");

    /* 5. Une session dont l'état attendu ne correspond plus est refusée : aucune
       écriture partielle, la qualification déjà enregistrée reste intacte. C'est
       la garantie persistante qu'une session abandonnée ne modifie rien. */
    const storedBefore = (await getDoc(personRef)).data();
    await assert.rejects(
      session(`d4-attest-event-4-${suffix}`, "D4 : session ouverte sur un état obsolète",
        [{ ...withMentions[0], comment: "État obsolète" }], withSupports),
      { code: "failed-precondition" }
    );
    assert.deepEqual((await getDoc(personRef)).data(), storedBefore,
      "une session refusée ne modifie ni la qualification ni les autres champs");
    assert.equal((await getDoc(doc(db, "genealogyEvents", `d4-attest-event-4-${suffix}`))).exists(), false,
      "aucun événement de traçabilité n'est créé pour une session refusée");
  } finally {
    await deleteEmulatorFixture(["people", personId]);
    await deleteEmulatorFixture(["genealogyEvents", eventId]);
    await deleteEmulatorFixture(["genealogyEvents", `d4-attest-event-2-${suffix}`]);
    await deleteEmulatorFixture(["genealogyEvents", `d4-attest-event-3-${suffix}`]);
  }
});
