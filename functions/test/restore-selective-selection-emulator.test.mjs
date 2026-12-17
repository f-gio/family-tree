import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import JSZip from "jszip";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { BACKUP_COLLECTION_NAMES, createBackupArchiveManifest, addBackupEntriesToZip } from "../../js/backup-archive.js";
import { ETAT_A, archiveInput } from "../../tests/fixtures/r76-c1/corpus.mjs";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const uid = `r76-selection-${suffix}`;
const email = "r76-selection@example.test";
process.env.RESTORE_OPERATOR_EMAILS = email;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-selection-admin-${suffix}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
let fixtureOwned = false;
after(async () => {
  if (fixtureOwned) {
    const rows = archiveInput(ETAT_A).collections;
    for (const collection of BACKUP_COLLECTION_NAMES) {
      for (const row of rows[collection] || []) {
        await db.doc(`${collection}/${row.id}`).delete().catch(() => {});
      }
    }
    await db.collection("documentChunks").where("documentId", "in",
      (rows.documents || []).slice(0, 10).map(row => row.id).length
        ? (rows.documents || []).slice(0, 10).map(row => row.id) : ["__unused__"])
      .get().then(snapshot => Promise.all(snapshot.docs.map(item => item.ref.delete()))).catch(() => {});
    await db.collection("selectiveRestoreJournals").where("operatorUid", "==", uid)
      .get().then(snapshot => Promise.all(snapshot.docs.map(item => item.ref.delete())));
    const lock = await db.doc("settings/maintenance").get();
    if (lock.exists && lock.data().operationId === ownedOperationId) await lock.ref.delete();
  }
  await db.doc(`users/${uid}`).delete().catch(() => {});
  await Promise.allSettled([deleteAdmin(admin)]);
});
let ownedOperationId;

async function archiveBase64() {
  const archive = await createBackupArchiveManifest(archiveInput(ETAT_A));
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  return zip.generateAsync({ type: "base64" });
}

test("API paginée : sélection réversible, closure, ancien token et exécution create-only", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  const fixtureRows = archiveInput(ETAT_A).collections;
  for (const [collection, rows] of Object.entries(fixtureRows)) {
    for (const row of rows) {
      assert.equal((await db.doc(`${collection}/${row.id}`).get()).exists, false,
        `fixture synthétique déjà présente : ${collection}/${row.id}`);
    }
  }
  assert.equal((await db.doc("settings/maintenance").get()).exists, false,
    "aucun gel préexistant ne doit être touché");
  fixtureOwned = true;
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth });
  const payload = await archiveBase64();
  const plan = await invoke({ action: "preflight-selective", archiveBase64: payload });
  ownedOperationId = plan.operationId;
  assert.equal(plan.selectionRevision, 0);
  assert.match(plan.planSha256, /^[a-f0-9]{64}$/);

  const collectItems = async (sha, revision) => {
    const items = [];
    let offset = 0;
    do {
      const page = await invoke({
        action: "get-selective-plan-page", operationId: plan.operationId,
        planSha256: sha, offset, limit: 7
      });
      assert.equal(page.selectionRevision, revision);
      items.push(...page.items);
      offset = page.nextOffset;
    } while (offset !== null);
    return items;
  };
  const initialItems = await collectItems(plan.planSha256, 0);
  const firstMaximumPage = await invoke({
    action: "get-selective-plan-page", operationId: plan.operationId,
    planSha256: plan.planSha256, offset: 0, limit: 50
  });
  assert.ok(firstMaximumPage.items.length <= 50);
  const emptyPage = await invoke({
    action: "get-selective-plan-page", operationId: plan.operationId,
    planSha256: plan.planSha256, offset: initialItems.length, limit: 50
  });
  assert.deepEqual(emptyPage.items, []);
  await assert.rejects(invoke({
    action: "get-selective-plan-page", operationId: plan.operationId,
    planSha256: plan.planSha256, offset: -1, limit: 50
  }), /invalide|limite/i);
  await assert.rejects(invoke({
    action: "get-selective-plan-page", operationId: plan.operationId,
    planSha256: plan.planSha256, offset: 0, limit: 51
  }), /invalide|limite/i);
  const person = initialItems.find(item => item.identity === "people/p1");
  const optional = initialItems.find(item => item.identity === "people/p4");
  assert.ok(person?.selectable && person.selected);
  assert.ok(optional?.selectable && optional.selected);
  assert.equal(initialItems.some(item => "data" in item || "record" in item), false);

  await db.doc("people/p4").create({ firstName: "Dérive synthétique temporaire" });
  await assert.rejects(invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: plan.planSha256, expectedSelectionRevision: 0,
    changes: [{ itemKey: person.itemKey, selected: false }]
  }), /destination modifiée/i);
  await db.doc("people/p4").delete();

  const deselectDependency = await invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: plan.planSha256, expectedSelectionRevision: 0,
    changes: [{ itemKey: person.itemKey, selected: false }]
  });
  assert.equal(deselectDependency.selectionRevision, 1);
  assert.notEqual(deselectDependency.planSha256, plan.planSha256);
  assert.notEqual(deselectDependency.confirmationToken, plan.confirmationToken);
  const dependentPage = await collectItems(deselectDependency.planSha256, 1);
  assert.equal(dependentPage.find(item => item.identity === "people/p1").category, "excluded");
  assert.equal(dependentPage.find(item => item.identity === "tasks/tache").category, "blocked");
  assert.ok(dependentPage.find(item => item.identity === "tasks/tache").reasonCode === "dependency");

  const reselectDependency = await invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: deselectDependency.planSha256, expectedSelectionRevision: 1,
    changes: [{ itemKey: person.itemKey, selected: true }]
  });
  assert.equal(reselectDependency.selectionRevision, 2);
  const excludeOptional = await invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: reselectDependency.planSha256, expectedSelectionRevision: 2,
    changes: [{ itemKey: optional.itemKey, selected: false }]
  });
  assert.equal(excludeOptional.categories.excluded, 1);
  assert.equal(excludeOptional.categories.totalAnalyzed,
    excludeOptional.categories.recoverable + excludeOptional.categories.identical
      + excludeOptional.categories.preservedDivergent + excludeOptional.categories.blocked
      + excludeOptional.categories.excluded);

  await assert.rejects(invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: reselectDependency.planSha256, expectedSelectionRevision: 2,
    changes: [{ itemKey: optional.itemKey, selected: false }]
  }), /périmé|rejeu|concurrence/i);
  await assert.rejects(invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: excludeOptional.planSha256, expectedSelectionRevision: 3,
    changes: [{ itemKey: "0".repeat(64), selected: false }]
  }), /non sélectionnable/i);
  const concurrentSelection = await Promise.allSettled([1, 2].map(() => invoke({
    action: "update-selective-selection", operationId: plan.operationId,
    expectedPlanSha256: excludeOptional.planSha256, expectedSelectionRevision: 3,
    changes: [{ itemKey: optional.itemKey, selected: false }]
  })));
  assert.equal(concurrentSelection.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(concurrentSelection.filter(item => item.status === "rejected").length, 1,
    "une seule mutation gagne la comparaison hash/révision transactionnelle");
  const finalPlan = concurrentSelection.find(item => item.status === "fulfilled").value;
  await assert.rejects(invoke({
    action: "execute-selective", operationId: plan.operationId,
    confirmationToken: plan.confirmationToken, confirmed: true, archiveBase64: payload
  }), /Confirmation|invalide/i);

  await db.doc("people/p1").create({ firstName: "Dérive synthétique après confirmation" });
  await assert.rejects(invoke({
    action: "execute-selective", operationId: plan.operationId,
    confirmationToken: finalPlan.confirmationToken, confirmed: true, archiveBase64: payload
  }), /Précondition modifiée|interrompu/i);
  assert.equal((await db.doc("people/p1").get()).data().firstName,
    "Dérive synthétique après confirmation", "une destination périmée n’est jamais écrasée");
  await db.doc("people/p1").delete();

  const interrupted = await invoke({ action: "resume-selective", operationId: plan.operationId });
  assert.equal(interrupted.status, "interrupted");
  const result = await invoke({
    action: "execute-selective", operationId: plan.operationId,
    confirmationToken: interrupted.confirmationToken, confirmed: true, archiveBase64: payload
  });
  assert.equal(result.status, "succeeded");
  assert.equal((await db.doc("people/p1").get()).exists, true);
  assert.equal((await db.doc("people/p4").get()).exists, false);
  assert.equal((await db.doc("tasks/tache").get()).exists, true);
});
