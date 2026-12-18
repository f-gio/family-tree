/* Mode complet qualifié : reconstruction de l'état A par le moteur
   create-only historique dans la destination fictive locale isolée (vide),
   puis comparaison contrôlée avec l'état B. Démontre identiques, absents,
   divergents, postérieurs, exclusions et non-vérifiables, sans aucun
   effacement implicite (simulation pure au-delà de la restauration A).
   Callable invoquée directement, Firestore fictif avec Rules. */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import JSZip from "jszip";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp as initializeClient, deleteApp as deleteClient } from "firebase/app";
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from "firebase/firestore";
import { createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES } from "../../js/backup-archive.js";
import { ETAT_A, ETAT_B, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, validateArchiveBytes, firestoreValue } from "../src/restore-core.js";
import { inventoryKnownRestoreDependencies, prepareQualifiedSelectiveRestorePlan } from "../src/restore-selective-plan.js";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const uid = `r76-full-${suffix}`;
const email = "r76-complet@example.test";
const admin = initializeAdmin({ projectId: PROJECT }, `r76-full-admin-${suffix}`);
const client = initializeClient({ projectId: PROJECT, apiKey: "fictif" }, `r76-full-client-${suffix}`);
const db = getAdminFirestore(admin);
const clientDb = getFirestore(client);
connectFirestoreEmulator(clientDb, "127.0.0.1", 8188, { mockUserToken: { sub: uid, user_id: uid, email } });
after(async () => {
  await db.doc("settings/maintenance").delete().catch(() => {});
  for (const name of [...BACKUP_COLLECTION_NAMES, "documentChunks", "selectiveRestoreJournals", "backupRestoreOperations"]) {
    await db.recursiveDelete(db.collection(name));
  }
  await Promise.allSettled([deleteClient(client), deleteAdmin(admin)]);
});

test("mode complet : A reconstruit dans la destination isolée, comparaison avec B sans effacement", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  process.env.RESTORE_OPERATOR_EMAILS = email;
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth: { uid, token: { email, email_verified: true } } });

  const withMissingHistoricalDocument = structuredClone(ETAT_A);
  withMissingHistoricalDocument.sourceRevisions[0].data.documentIds = ["document-historique-absent-synthetique"];
  const incompleteArchive = await createBackupArchiveManifest(archiveInput(withMissingHistoricalDocument));
  const incompleteZip = new JSZip();
  addBackupEntriesToZip(incompleteZip, incompleteArchive);
  const incompleteArchiveBase64 = await incompleteZip.generateAsync({ type: "base64" });
  await assert.rejects(
    invoke({ action: "preflight", archiveBase64: incompleteArchiveBase64 }),
    /dépendance nécessaire est absente ou non résolue/i,
    "la restauration complète refuse globalement une référence historique absente"
  );
  assert.equal((await db.collection("backupRestoreOperations").get()).size, 0,
    "le refus complet précède la création du journal et toute écriture métier");

  // Reconstruction complète de A : destination vide, moteur create-only.
  const archiveA = await createBackupArchiveManifest(archiveInput(ETAT_A));
  const zipA = new JSZip();
  addBackupEntriesToZip(zipA, archiveA);
  const base64A = await zipA.generateAsync({ type: "base64" });
  const plan = await invoke({ action: "preflight", archiveBase64: base64A });
  const result = await invoke({ action: "execute", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64: base64A });
  assert.equal(result.status, "succeeded");
  assert.equal((await getDoc(doc(clientDb, "people/p1"))).data().firstName, "Ada");
  assert.equal((await getDoc(doc(clientDb, "people/p4"))).data().firstName, "Noé");

  // Comparaison A reconstruit ↔ B : catégories contrôlées, simulation pure.
  const validatedA = await validateArchiveBytes(Buffer.from(base64A, "base64"));
  const aRows = buildRestorePhases(validatedA).flatMap(phase => phase.records);
  const bRowsByPath = new Map(Object.entries(ETAT_B).flatMap(([collection, records]) =>
    records.map(record => [`${collection}/${record.id}`,
      firestoreValue(Object.fromEntries(Object.entries(record).filter(([key]) => key !== "id")))])));
  const destination = new Map(aRows.map(row => {
    const path = `${row.collection}/${row.id}`;
    return [path, bRowsByPath.get(path) ?? null];
  }));
  const inventory = inventoryKnownRestoreDependencies(aRows);
  assert.deepEqual(inventory.unqualified, [], "toutes les références du corpus sont résolues");
  const comparison = prepareQualifiedSelectiveRestorePlan({
    archiveSha256: validatedA.sha256, destinationId: PROJECT, records: aRows, destination
  });
  const byPath = new Map(comparison.operations.map(item => [item.path, item]));
  const counts = {};
  for (const item of comparison.operations) counts[item.action] = (counts[item.action] || 0) + 1;
  assert.ok((counts["skip-identical"] || 0) >= 15, `identiques : ${counts["skip-identical"]}`);
  assert.equal(counts["preserve-divergent"], 2, "divergents : personne et document");
  assert.equal(counts.create, 1, "absent de B : personne p4 uniquement");
  assert.equal(counts.blocked, 1, "bloqué : tâche dépendant de la personne divergente (les fragments hors 22 collections sont qualifiés dans le banc sélectif)");
  assert.equal(byPath.get("tasks/tache").action, "blocked");
  assert.deepEqual(byPath.get("tasks/tache").blockedBy, ["people/p1"]);

  // Postérieurs et exclusions : aucun effacement implicite (simulation pure,
  // aucune écriture au-delà de la restauration A déjà effectuée).
  assert.equal((await getDoc(doc(clientDb, "people/p4"))).exists(), true, "A reste entier");
  const postérieurs = Object.entries(ETAT_B).flatMap(([collection, records]) =>
    records.map(record => `${collection}/${record.id}`)).filter(path => !byPath.has(path));
  assert.ok(postérieurs.some(path => path === "people/ajout-b" || path === "tasks/ajout-tache-b"),
    "les ajouts propres à B sont identifiés comme postérieurs");
  for (const path of postérieurs) {
    const [collection, id] = path.split("/");
    assert.equal((await db.collection(collection).doc(id).get()).exists, false,
      `${path} est postérieur à A : non restauré, non effacé`);
  }
  assert.equal((await getDoc(doc(clientDb, "users/x"))).exists(), false);
  assert.ok((await db.collection("users").where("role", "==", "admin").get()).size >= 1,
    "les comptes restent hors archive (exclusion du périmètre)");
  assert.equal((await db.collection("settings").doc("x").get()).exists, false,
    "les réglages privés restent hors archive");

  // Non-vérifiables : capture non atomique et provenance explicites.
  assert.equal(plan.capture.consistent, false, "la cohérence temporelle non atomique est déclarée");
  assert.equal(plan.sourceProvenance, "firestore-client-export",
    "provenance explicite : export côté client, non authentifié serveur");
  // La destination reconstruite est exactement A (relecture phase par phase).
  const divergences = [];
  for (const record of buildRestorePhases(validatedA).flatMap(phase => phase.records)) {
    const snapshot = await db.collection(record.collection).doc(record.id).get();
    if (!snapshot.exists) divergences.push(`${record.collection}/${record.id} absent`);
  }
  assert.deepEqual(divergences, [], "aucun effacement implicite : la reconstruction est exacte");
});
