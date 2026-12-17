/* LOT 01-B4 — K2 isolé : entrelacement déterministe entre une restauration
   interrompue et une écriture ordinaire, au niveau de la véritable callable
   locale et des émulateurs. Aucun navigateur, aucune attente arbitraire : la
   synchronisation repose sur l'état serveur (`interrupted`) publié après le
   premier lot confirmé.

   Lancement (project fictif uniquement) :
     B3B_E2E_LOCAL=1 RESTORE_OPERATOR_EMAILS=<opérateurs>,
     RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH=1,
     firebase emulators:exec --only firestore,auth,functions
       --project demo-b3b-local "node functions/test/restore-k2-concurrency.e2e.mjs"
*/
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const PROJECT_ID = "demo-b3b-local";
const HOST = "127.0.0.1";
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8080;
const FUNCTIONS_PORT = 5001;
const OWNER_EMAIL = "b3b-admin@example.test";
const OTHER_EMAIL = "b3b-operator2@example.test";
const MEMBER_EMAIL = "b3b-member@example.test";
const PASSWORD = "Fictional-Only-2026!";

function step(label) {
  console.log(`[K2] ${label}`);
}

function requireLocalSetup() {
  assert.equal(process.env.B3B_E2E_LOCAL, "1",
    "Définir B3B_E2E_LOCAL=1 pour armer le banc d’émulateurs fictifs.");
  assert.match(PROJECT_ID, /^demo-/, "le projet doit être un identifiant fictif de type demo-*");
  assert.equal(process.env.GCLOUD_PROJECT || PROJECT_ID, PROJECT_ID);
  assert.ok(process.env.RESTORE_OPERATOR_EMAILS?.includes(OWNER_EMAIL),
    "RESTORE_OPERATOR_EMAILS doit autoriser explicitement l’opérateur propriétaire");
  assert.equal(process.env.RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH, "1",
    "RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH=1 arme l’interruption après le premier lot");
  for (const port of [AUTH_PORT, FIRESTORE_PORT, FUNCTIONS_PORT]) {
    assert.equal(new URL(`http://${HOST}:${port}`).hostname, HOST);
  }
}

requireLocalSetup();
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${FIRESTORE_PORT}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${AUTH_PORT}`;
process.env.FIREBASE_CONFIG = JSON.stringify({
  projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`,
  apiKey: "local-emulator-only"
});
// Aucune donnée ne quitte la machine : la sonde de métadonnées GCE est rejetée
// sur la boucle locale, où elle échoue instantanément.
process.env.NO_GCE_CHECK = "true";
process.env.GCE_METADATA_HOST = `${HOST}:1`;

const [{ initializeApp }, { getAuth }, firestoreModule, { default: JSZip }, {
  BACKUP_COLLECTION_NAMES,
  createBackupArchiveManifest,
  addBackupEntriesToZip
}, { RESTORE_COLLECTIONS, RESTORE_OPERATION_COLLECTION, sameFirestoreValue }] = await Promise.all([
  import("firebase-admin/app"),
  import("firebase-admin/auth"),
  import("firebase-admin/firestore"),
  import("jszip"),
  import("../../js/backup-archive.js"),
  import("../src/restore-core.js")
]);

const app = initializeApp({ projectId: PROJECT_ID }, `b4-k2-${Date.now()}`);
const auth = getAuth(app);
const db = firestoreModule.getFirestore(app);

async function requestJson(path, body, bearer) {
  const response = await fetch(`http://${HOST}:${FUNCTIONS_PORT}/${PROJECT_ID}/us-central1/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {})
    },
    body: JSON.stringify(body)
  });
  return { response, payload: await response.json() };
}

const callRestore = (payload, bearer) => requestJson("restoreHistoricalArchive", payload, bearer);
const callBusiness = (payload, bearer) => requestJson("genealogyBusinessCommand", payload, bearer);

async function signInToken(email) {
  const response = await fetch(
    `http://${HOST}:${AUTH_PORT}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-emulator-only`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true })
    }
  );
  const payload = await response.json();
  assert.equal(response.ok, true, `Authentification émulateur : ${JSON.stringify(payload)}`);
  return payload.idToken;
}

async function clearDestination() {
  for (const name of [...RESTORE_COLLECTIONS, RESTORE_OPERATION_COLLECTION, "officialDeletionLocks"]) {
    const collection = db.collection(name);
    for (const snapshot of (await collection.limit(100).get()).docs) await snapshot.ref.delete();
  }
  for (const type of ["proof", "source"]) {
    const locks = db.collection(`officialDeletionLocks/${type}/objects`);
    for (const snapshot of (await locks.get()).docs) await snapshot.ref.delete();
  }
}

async function createFixtureAccounts() {
  const emails = [OWNER_EMAIL, OTHER_EMAIL, MEMBER_EMAIL];
  for (const email of emails) {
    try {
      const existing = await auth.getUserByEmail(email);
      await auth.deleteUser(existing.uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
  }
  const owner = await auth.createUser({ email: OWNER_EMAIL, password: PASSWORD, emailVerified: true, displayName: "Opérateur K2" });
  const other = await auth.createUser({ email: OTHER_EMAIL, password: PASSWORD, emailVerified: true, displayName: "Opérateur K2 secondaire" });
  const member = await auth.createUser({ email: MEMBER_EMAIL, password: PASSWORD, emailVerified: true, displayName: "Membre K2" });
  for (const [uid, role, name] of [[owner.uid, "admin", "Opérateur K2"], [other.uid, "admin", "Opérateur K2 secondaire"], [member.uid, "admin", "Membre K2"]]) {
    await db.doc(`users/${uid}`).set({ status: "approved", role, displayName: name });
  }
  await db.doc("settings/access").set({ primaryAdminUid: owner.uid });
  return { owner, other, member };
}

async function buildArchive() {
  const collections = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  const createdAt = { seconds: 1700000000, nanoseconds: 0 };
  collections.trees = [{ id: "tree-k2", name: "Arbre fictif K2", createdAt }];
  collections.people = [
    { id: "person-000", firstName: "Ada", lastName: "Rossi", gender: "F", professions: [], createdAt },
    { id: "person-001", firstName: "Carlo", lastName: "Rossi", gender: "M", professions: [], createdAt }
  ];
  collections.families = [{ id: "family-k2", partnerIds: ["person-000", "person-001"], childIds: [], createdAt }];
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

const expectRefusal = (result, pattern, label) => {
  assert.equal(result.response.ok, false, `${label} : appel refusé`);
  assert.match(JSON.stringify(result.payload), pattern, `${label} : ${JSON.stringify(result.payload)}`);
  return result.payload;
};

async function run() {
  step("1. environnement local");
  await clearDestination();
  const accounts = await createFixtureAccounts();
  const archiveBytes = await buildArchive();
  const archiveBase64 = archiveBytes.toString("base64");
  const ownerToken = await signInToken(OWNER_EMAIL);
  const otherToken = await signInToken(OTHER_EMAIL);
  const memberToken = await signInToken(MEMBER_EMAIL);

  step("2. autorisations (aucun affaiblissement)");
  expectRefusal(
    await callRestore({ data: { action: "status", operationId: "00000000-0000-4000-8000-000000000000" } }),
    /UNAUTHENTICATED/, "appel anonyme");
  expectRefusal(
    await callRestore({ data: { action: "preflight", archiveBase64 } }, memberToken),
    /PERMISSION_DENIED/, "administrateur hors allowlist de restauration");

  const unknownBeforeFreeze = await callBusiness({
    data: { name: "restore.execute", requestId: "k2-unknown-before", payload: { archiveBase64 } }
  }, ownerToken);
  expectRefusal(unknownBeforeFreeze, /inconnue/i, "commande métier hors registre avant gel");

  const missingPersonWrite = await callBusiness({
    data: {
      name: "profession.legacy-edit", requestId: "k2-absent-before-restore",
      payload: {
        action: "add", personId: "person-000", eventId: "event-k2-before-restore",
        entry: { id: "profession-k2", label: "Typographe" },
        reason: "Vérification d'une personne absente"
      }
    }
  }, ownerToken);
  expectRefusal(missingPersonWrite, /n’existe plus/i, "personne absente avant restauration");

  step("3. prévalidation");
  const preflight = await callRestore({ data: { action: "preflight", archiveBase64 } }, ownerToken);
  assert.equal(preflight.response.ok, true, `prévalidation acceptée : ${JSON.stringify(preflight.payload)}`);
  const prepared = preflight.payload.result;
  const initialToken = prepared.confirmationToken;
  assert.ok(initialToken && initialToken.length >= 32, "jeton de confirmation émis");
  const statusAfterPreflight = (await callRestore(
    { data: { action: "status", operationId: prepared.operationId } }, ownerToken)).payload.result;
  assert.equal(statusAfterPreflight.status, "prepared", "état initial préparé");

  step("4. exécution interrompue après le premier lot");
  const interrupted = await callRestore({
    data: { action: "execute", operationId: prepared.operationId, confirmationToken: initialToken, archiveBase64, confirmed: true }
  }, ownerToken);
  assert.equal(interrupted.response.ok, false, `interruption attendue : ${JSON.stringify(interrupted.payload)}`);
  assert.match(JSON.stringify(interrupted.payload), /interrompue/i, "message d’interruption serveur");
  let operationSnapshot = await db.doc(`${RESTORE_OPERATION_COLLECTION}/${prepared.operationId}`).get();
  assert.ok(operationSnapshot.exists, "opération persistée");
  let operation = operationSnapshot.data();
  assert.equal(operation.status, "interrupted", "état serveur interrompu");
  assert.equal(operation.completedBatches, 1, "exactement un lot confirmé avant interruption");
  assert.equal(operation.emulatorInterruptionInjected, true, "interruption locale tracée");
  assert.ok(operation.confirmationToken && operation.confirmationToken !== initialToken,
    "jeton reconduit après interruption (acquisition du verrou serveur)");
  assert.equal((await db.doc("trees/tree-k2").get()).exists, true, "premier lot (arbres) confirmé");
  assert.equal((await db.doc("people/person-000").get()).exists, false, "aucun lot personne écrit (pas d’écriture partielle)");
  assert.equal((await db.collection("families").get()).size, 0, "aucune relation écrite");

  step("5. propriété de l’opération (verrou d’identité)");
  expectRefusal(
    await callRestore({ data: { action: "resume", operationId: prepared.operationId, archiveBase64 } }, otherToken),
    /appartient à une autre identité/i, "second opérateur apprové");

  step("6. écriture administrateur synthétique intercalée malgré le gel");
  const frozenLock = (await db.doc("settings/maintenance").get()).data();
  assert.equal(frozenLock.state, "interrupted");
  assert.equal(frozenLock.expiresAt, null);
  const ordinaryRef = db.doc("people/person-ordinary-k2");
  await ordinaryRef.set({ firstName: "Écriture", lastName: "Ordinaire", professions: [], treeId: null, k2: true });
  const ordinarySnapshot = await ordinaryRef.get();
  assert.equal(ordinarySnapshot.exists, true, "écriture ordinaire persistée");

  step("7. opérations incompatibles refusées pendant l’état interrompu");
  expectRefusal(
    await callRestore({ data: { action: "preflight", archiveBase64 } }, ownerToken),
    /Destination non vide/i, "nouvelle prévalidation pendant l’interruption");
  expectRefusal(
    await callRestore({
      data: { action: "execute", operationId: prepared.operationId, confirmationToken: "jeton-invalide", archiveBase64, confirmed: true }
    }, ownerToken),
    /Confirmation invalide/i, "exécution avec jeton forgé");

  step("8. commandes métier : registre fermé et verrou obligatoire");
  const unknownCommand = await callBusiness({
    data: { name: "restore.execute", requestId: "k2-unknown-command", payload: { archiveBase64 } }
  }, ownerToken);
  expectRefusal(unknownCommand, /maintenance/i, "commande métier bloquée pendant le gel");
  // Une fiche officielle réelle et sa révision : seule l'association au verrou
  // exactement acquise pourrait autoriser la suppression.
  const proofRef = db.doc("genealogyProofs/proof-k2");
  const proofRevisionRef = db.doc("genealogyProofRevisions/proof-revision-k2");
  await proofRevisionRef.set({ objectId: "proof-k2", authorUid: accounts.owner.uid });
  await proofRef.set({ revisionId: "proof-revision-k2", factRevisionId: null, createdBy: accounts.owner.uid });
  const forgedDelete = await callBusiness({
    data: { name: "official.delete", requestId: "k2-forged-delete", payload: { type: "proof", id: "proof-k2", lockToken: "forged-token" } }
  }, ownerToken);
  expectRefusal(forgedDelete, /maintenance/i, "suppression officielle bloquée par le gel");
  assert.equal((await proofRef.get()).exists, true, "la fiche officielle est intacte après le refus");
  assert.equal((await proofRevisionRef.get()).exists, true, "sa révision est intacte après le refus");
  await proofRevisionRef.delete();
  await proofRef.delete();
  const outOfBandWrite = await callBusiness({
    data: {
      name: "profession.legacy-edit", requestId: "k2-out-of-band",
      payload: {
        action: "add", personId: "person-000", eventId: "event-k2-during-restore",
        entry: { id: "profession-k2", label: "Typographe" },
        reason: "Tentative de contournement pendant la restauration"
      }
    }
  }, ownerToken);
  expectRefusal(outOfBandWrite, /maintenance/i, "écriture métier bloquée pendant le gel");
  assert.equal((await db.doc("people/person-000").get()).exists, false, "la commande n’a pas fabriqué la destination");
  assert.equal((await db.doc("genealogyEvents/event-k2-during-restore").get()).exists, false,
    "aucun événement métier créé pendant l’interruption");

  step("9. reprise refusée tant que l’écriture ordinaire occupe la destination");
  const blockedResume = await callRestore(
    { data: { action: "resume", operationId: prepared.operationId, archiveBase64 } }, ownerToken);
  expectRefusal(blockedResume, /Destination non vide/i, "reprise face à l’écriture concurrente");
  assert.deepEqual((await ordinaryRef.get()).data(), ordinarySnapshot.data(),
    "l’écriture concurrente est conservée à l’identique");
  operation = (await db.doc(`${RESTORE_OPERATION_COLLECTION}/${prepared.operationId}`).get()).data();
  assert.equal(operation.status, "interrupted", "l’état interrompu est conservé après le refus");
  assert.equal((await db.doc("people/person-000").get()).exists, false, "toujours aucune écriture partielle");

  step("10. destination libérée : reprise légitime");
  await ordinaryRef.delete();
  assert.equal((await ordinaryRef.get()).exists, false, "écriture ordinaire retirée de la destination");
  const resume = await callRestore(
    { data: { action: "resume", operationId: prepared.operationId, archiveBase64 } }, ownerToken);
  assert.equal(resume.response.ok, true, `reprise acceptée : ${JSON.stringify(resume.payload)}`);
  const resumedToken = resume.payload.result.confirmationToken;
  assert.ok(resumedToken, "jeton de reprise restitué à l’opérateur propriétaire");

  step("11. exécution finale");
  const finished = await callRestore({
    data: { action: "execute", operationId: prepared.operationId, confirmationToken: resumedToken, archiveBase64, confirmed: true }
  }, ownerToken);
  assert.equal(finished.response.ok, true, `restauration terminée : ${JSON.stringify(finished.payload)}`);
  assert.equal(finished.payload.result.status, "succeeded", "état final réussi");

  step("12. vérification exacte, gel maintenu, aucune duplication");
  operation = (await db.doc(`${RESTORE_OPERATION_COLLECTION}/${prepared.operationId}`).get()).data();
  assert.equal(operation.status, "succeeded", "état serveur final");
  assert.equal(operation.confirmationToken, undefined, "jeton de verrou consommé et libéré");
  assert.equal((await db.doc("settings/maintenance").get()).data().state, "verified", "gel maintenu après vérification");
  const { buildRestorePhases } = await import("../src/restore-core.js");
  const { validateArchiveBytes } = await import("../src/restore-core.js");
  const validated = await validateArchiveBytes(archiveBytes);
  const divergences = [];
  for (const phase of buildRestorePhases(validated)) {
    for (const record of phase.records) {
      const snapshot = await db.doc(`${record.collection}/${record.id}`).get();
      if (!snapshot.exists) divergences.push(`${record.collection}/${record.id} absent`);
      else if (!sameFirestoreValue(snapshot.data(), record.data)) divergences.push(`${record.collection}/${record.id} divergent`);
    }
  }
  assert.deepEqual(divergences, [], `destination exacte : ${divergences.join(" · ")}`);
  assert.equal((await db.collection("people").get()).size, 2, "personnes restaurées sans doublon");
  expectRefusal(
    await callRestore({
      data: { action: "execute", operationId: prepared.operationId, confirmationToken: resumedToken, archiveBase64, confirmed: true }
    }, ownerToken),
    /non exécutable|Confirmation invalide/i, "seconde exécution du même jeton");
  // La prévalidation n'est réacceptée après succès que si la destination est
  // strictement identique à l'archive ; toute écriture étrangère la refuse.
  const exactAgain = await callRestore({ data: { action: "preflight", archiveBase64 } }, ownerToken);
  assert.equal(exactAgain.response.ok, true,
    `prévalidation possible seulement à destination identique : ${JSON.stringify(exactAgain.payload)}`);
  await ordinaryRef.set({ firstName: "Écriture", lastName: "Post-restauration", professions: [], k2: true });
  expectRefusal(
    await callRestore({ data: { action: "preflight", archiveBase64 } }, ownerToken),
    /Destination non vide/i, "prévalidation face à une écriture post-restauration");
  assert.equal((await db.collection("people").get()).size, 3, "l’écriture post-restauration n’est pas écrasée");
  await ordinaryRef.delete();

  step("12 bis. réouverture humaine simulée et suppression falsifiée toujours refusée");
  await db.doc("settings/maintenance").delete();
  await proofRevisionRef.set({ objectId: "proof-k2", authorUid: accounts.owner.uid });
  await proofRef.set({ revisionId: "proof-revision-k2", factRevisionId: null, createdBy: accounts.owner.uid });
  const forgedDeleteAfterReopen = await callBusiness({
    data: { name: "official.delete", requestId: "k2-forged-delete-after", payload: { type: "proof", id: "proof-k2", lockToken: "forged-token" } }
  }, ownerToken);
  expectRefusal(forgedDeleteAfterReopen, /verrou de suppression/i, "suppression sans verrou après réouverture");
  assert.equal((await proofRef.get()).exists, true);
  assert.equal((await proofRevisionRef.get()).exists, true);
  await proofRevisionRef.delete();
  await proofRef.delete();

  step("13. opérations légitimes après restauration");
  const afterRestore = await callBusiness({
    data: {
      name: "profession.legacy-edit", requestId: "k2-after-restore",
      payload: {
        action: "add", personId: "person-000", eventId: "event-k2-after-restore",
        entry: { id: "profession-k2", label: "Typographe" },
        reason: "Vérification post-restauration"
      }
    }
  }, ownerToken);
  assert.equal(afterRestore.response.ok, true, `commande légitime acceptée : ${JSON.stringify(afterRestore.payload)}`);
  const restoredPerson = (await db.doc("people/person-000").get()).data();
  assert.equal(restoredPerson.professions.length, 1, "profession ajoutée après restauration");
  assert.equal(restoredPerson.professions[0].label, "Typographe");
  assert.equal((await db.doc("genealogyEvents/event-k2-after-restore").get()).exists, true,
    "événement métier journalisé après restauration");

  console.log(JSON.stringify({
    result: "PASS",
    project: PROJECT_ID,
    operationId: prepared.operationId,
    interruptedBatches: 1,
    interleave: "privileged synthetic write preserved, resume refused, destination restored exactly",
    lockLifecycle: "persistent freeze → interruption → verified → simulated human release",
    archiveBytes: archiveBytes.length
  }, null, 2));
}

try {
  await run();
} finally {
  await app.delete();
}
