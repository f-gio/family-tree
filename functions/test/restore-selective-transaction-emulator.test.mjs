import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executeSyntheticSelectiveGroup, executeSyntheticSelectiveRun, prepareSelectiveRestorePlan } from "../src/restore-selective-plan.js";

test("émulateur fictif : cycle atomique, substitution et rejeu refusés", async () => {
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-transaction-${randomUUID()}`);
  const db = getFirestore(app);
  const root = db.collection("r76SelectiveSandbox").doc(randomUUID());
  const records = [
    { collection: "documentPersonMentions", id: "m", data: { keyId: "k" } },
    { collection: "documentPersonMentionKeys", id: "k", data: { mentionId: "m" } }
  ];
  const paths = records.map(row => `${row.collection}/${row.id}`);
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: "a".repeat(64), destinationId: root.path, records,
    destination: new Map(paths.map(path => [path, null])),
    dependencies: new Map([[paths[0], [paths[1]]], [paths[1], [paths[0]]]])
  });
  try {
    assert.deepEqual(plan.atomicGroups, [[...paths].sort()]);
    const changed = structuredClone(records);
    changed[0].data.keyId = "substitution";
    await assert.rejects(executeSyntheticSelectiveGroup({ db, root, plan, records: changed, groupIndex: 0 }), /Contenu ou action/);
    assert.equal((await root.collection("documentPersonMentions").doc("m").get()).exists, false);
    assert.equal(await executeSyntheticSelectiveGroup({ db, root, plan, records, groupIndex: 0 }), 2);
    assert.equal((await root.collection("documentPersonMentions").doc("m").get()).data().keyId, "k");
    assert.equal((await root.collection("documentPersonMentionKeys").doc("k").get()).data().mentionId, "m");
    await assert.rejects(executeSyntheticSelectiveGroup({ db, root, plan, records, groupIndex: 0 }), /Précondition modifiée/);
    assert.equal((await root.collection("documentPersonMentions").doc("m").get()).data().keyId, "k");
    const concurrentRoot = db.collection("r76SelectiveSandbox").doc(randomUUID());
    const concurrentPlan = prepareSelectiveRestorePlan({
      archiveSha256: "a".repeat(64), destinationId: concurrentRoot.path, records,
      destination: new Map(paths.map(path => [path, null])),
      dependencies: new Map([[paths[0], [paths[1]]], [paths[1], [paths[0]]]])
    });
    await concurrentRoot.collection("documentPersonMentionKeys").doc("k").create({ mentionId: "concurrent" });
    await assert.rejects(executeSyntheticSelectiveGroup({ db, root: concurrentRoot, plan: concurrentPlan, records, groupIndex: 0 }), /Précondition modifiée/);
    assert.equal((await concurrentRoot.collection("documentPersonMentions").doc("m").get()).exists, false);
    assert.equal((await concurrentRoot.collection("documentPersonMentionKeys").doc("k").get()).data().mentionId, "concurrent");
  } finally {
    await deleteApp(app);
  }
});

test("émulateur fictif : reprise de fragments synthétiques refuse toute substitution d’octets", async () => {
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-fragments-${randomUUID()}`);
  const db = getFirestore(app);
  const root = db.collection("r76SelectiveSandbox").doc(randomUUID());
  const bytes = randomBytes(700 * 1024 + 19);
  const records = [
    { collection: "documentChunks", id: "doc_v1_0000", data: { documentId: "doc", version: "v1", index: 0, data: bytes.subarray(0, 700 * 1024) } },
    { collection: "documentChunks", id: "doc_v1_0001", data: { documentId: "doc", version: "v1", index: 1, data: bytes.subarray(700 * 1024) } },
    { collection: "documents", id: "doc", data: { chunkVersion: "v1", chunkCount: 2 } }
  ];
  const paths = records.map(row => `${row.collection}/${row.id}`);
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: "c".repeat(64), destinationId: root.path, records,
    destination: new Map(paths.map(path => [path, null])),
    dependencies: new Map([[paths[0], []], [paths[1], []], [paths[2], [paths[0], paths[1]]]])
  });
  const args = { db, root, plan, records, leaseToken: "bail-fragments-fictif-123" };
  try {
    await assert.rejects(executeSyntheticSelectiveRun({ ...args, interruptAfter: 1 }), /Interruption synthétique/);
    const modified = records.map(row => ({ ...row, data: { ...row.data } }));
    modified[1].data.data = Buffer.alloc(19);
    await assert.rejects(executeSyntheticSelectiveRun({ ...args, records: modified }), /Contenu du plan invalide/);
    assert.equal((await root.collection("documents").doc("doc").get()).exists, false);
    assert.deepEqual(await executeSyntheticSelectiveRun(args), { status: "verified", groups: 3 });
    const parts = await Promise.all(["doc_v1_0000", "doc_v1_0001"].map(async id =>
      (await root.collection("documentChunks").doc(id).get()).data().data));
    const restored = Buffer.concat(parts.map(Buffer.from));
    assert.equal(restored.length, bytes.length);
    assert.equal(createHash("sha256").update(restored).digest("hex"), createHash("sha256").update(bytes).digest("hex"));
  } finally {
    await deleteApp(app);
  }
});

test("émulateur fictif : journal et bail permettent une reprise multi-groupes sans écrasement", async () => {
  assert.equal(process.env.NO_GCE_CHECK, "true");
  assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
  const app = initializeApp({ projectId: "demo-b3b-local" }, `r76-reprise-${randomUUID()}`);
  const db = getFirestore(app);
  const root = db.collection("r76SelectiveSandbox").doc(randomUUID());
  const records = [
    { collection: "people", id: "p", data: { firstName: "Synthétique" } },
    { collection: "tasks", id: "t", data: { personId: "p" } }
  ];
  const plan = prepareSelectiveRestorePlan({
    archiveSha256: "b".repeat(64), destinationId: root.path, records,
    destination: new Map([["people/p", null], ["tasks/t", null]]),
    dependencies: new Map([["people/p", []], ["tasks/t", ["people/p"]]])
  });
  const args = { db, root, plan, records, leaseToken: "bail-fictif-unique-123" };
  try {
    assert.deepEqual(plan.atomicGroups, [["people/p"], ["tasks/t"]]);
    await assert.rejects(executeSyntheticSelectiveRun({ ...args, interruptAfter: 1 }), /Interruption synthétique/);
    assert.equal((await root.collection("people").doc("p").get()).exists, true);
    assert.equal((await root.collection("tasks").doc("t").get()).exists, false);
    assert.equal((await root.collection("_controle").doc("operation").get()).data().nextGroup, 1);
    await assert.rejects(executeSyntheticSelectiveRun({ ...args, leaseToken: "autre-bail-fictif-123" }), /Bail ou journal/);
    assert.deepEqual(await executeSyntheticSelectiveRun(args), { status: "verified", groups: 2 });
    assert.equal((await root.collection("tasks").doc("t").get()).data().personId, "p");
    await assert.rejects(executeSyntheticSelectiveRun(args), /Bail ou journal/);
    assert.equal((await root.collection("people").doc("p").get()).data().firstName, "Synthétique");
    const expiredRoot = db.collection("r76SelectiveSandbox").doc(randomUUID());
    const expiredPlan = prepareSelectiveRestorePlan({
      archiveSha256: "b".repeat(64), destinationId: expiredRoot.path, records,
      destination: new Map([["people/p", null], ["tasks/t", null]]),
      dependencies: new Map([["people/p", []], ["tasks/t", ["people/p"]]])
    });
    const expiredArgs = { db, root: expiredRoot, plan: expiredPlan, records, leaseToken: "bail-fictif-expire-123" };
    await assert.rejects(executeSyntheticSelectiveRun({ ...expiredArgs, interruptAfter: 1 }), /Interruption synthétique/);
    await expiredRoot.collection("_controle").doc("operation").update({ leaseExpiresAt: new Date(Date.now() - 60_000) });
    await assert.rejects(executeSyntheticSelectiveRun(expiredArgs), /Bail ou journal/);
    assert.equal((await expiredRoot.collection("people").doc("p").get()).data().firstName, "Synthétique");
    assert.equal((await expiredRoot.collection("tasks").doc("t").get()).exists, false);
    assert.equal((await expiredRoot.collection("_controle").doc("operation").get()).data().nextGroup, 1);
  } finally {
    await deleteApp(app);
  }
});
