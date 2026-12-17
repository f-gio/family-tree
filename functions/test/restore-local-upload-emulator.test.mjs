import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { open, lstat, writeFile, rm, mkdir, rename, rmdir, symlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { test, after } from "node:test";
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";

const PROJECT = "demo-b3b-local";
const suffix = randomUUID();
const uid = `r76-upload-${suffix}`;
const email = "r76-upload@example.test";
const otherUid = `r76-upload-other-${suffix}`;
const otherEmail = "r76-upload-other@example.test";
const noAdminUid = `r76-upload-no-admin-${suffix}`;
const noAdminEmail = "r76-upload-no-admin@example.test";
const noAllowUid = `r76-upload-no-allow-${suffix}`;
const noAllowEmail = "r76-upload-no-allow@example.test";
process.env.RESTORE_OPERATOR_EMAILS = `${email},${otherEmail},${noAdminEmail}`;
const admin = initializeAdmin({ projectId: PROJECT }, `r76-upload-admin-${suffix}`);
const db = getAdminFirestore(admin);
const auth = { uid, token: { email, email_verified: true } };
const otherAuth = { uid: otherUid, token: { email: otherEmail, email_verified: true } };
after(async () => {
  const { removeLocalUpload } = await import("../src/restore-local-upload.js");
  const transfers = await db.collection("restoreLocalTransfers")
    .where("operatorUid", "in", [uid, otherUid]).get().catch(() => null);
  for (const snapshot of transfers?.docs || []) {
    const data = snapshot.data();
    await removeLocalUpload(db, {
      transferId: snapshot.id,
      operator: { uid: data.operatorUid, email: data.operatorEmail }
    }).catch(() => {});
  }
  for (const id of [uid, otherUid, noAdminUid, noAllowUid]) {
    await db.doc(`users/${id}`).delete().catch(() => {});
  }
  await Promise.allSettled([deleteAdmin(admin)]);
});

async function cleanupOwnedTransfers() {
  const { removeLocalUpload } = await import("../src/restore-local-upload.js");
  const transfers = await db.collection("restoreLocalTransfers")
    .where("operatorUid", "in", [uid, otherUid]).get();
  for (const snapshot of transfers.docs) {
    const data = snapshot.data();
    await removeLocalUpload(db, {
      transferId: snapshot.id,
      operator: { uid: data.operatorUid, email: data.operatorEmail }
    });
  }
}

function bytesOf(size) {
  const result = Buffer.alloc(size, 0x5a);
  Buffer.from("V96STRM2").copy(result);
  return result;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertPrivateAcl(path) {
  const acl = execFileSync("icacls.exe", [path], { encoding: "utf8", windowsHide: true });
  assert.match(acl, /SYSTEM|AUTORITE NT\\Syst/i);
  assert.equal(acl.split(/\r?\n/).filter(line => /(?:(?:\(OI\)\(CI\))|\(I\))?\(F\)/.test(line)).length, 2,
    `ACL locale limitée à l’identité de l’émulateur et SYSTEM (${path.split(/[\\/]/).at(-1)})`);
}

async function uploadBytes(invoke, bytes, {
  transferId, capability, offset = 0, sequence = 0
}, chunkBytes) {
  for (; offset < bytes.length; offset += chunkBytes) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkBytes));
    const result = await invoke({
      action: "append-local-upload-chunk", transferId,
      capability, sequence, offset,
      chunkBase64: chunk.toString("base64"), chunkSha256: sha256(chunk)
    });
    sequence = result.nextSequence;
  }
}

test("transport local : offsets, rejeu, reprise après append non commité, scellement et quota", async () => {
  await cleanupOwnedTransfers();
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^127\.0\.0\.1:/);
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${otherUid}`).create({ role: "admin", status: "approved" });
  await db.doc(`users/${noAdminUid}`).create({ role: "user", status: "approved" });
  await db.doc(`users/${noAllowUid}`).create({ role: "admin", status: "approved" });
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const { localUploadTestHelpers } = await import("../src/restore-local-upload.js");
  const invoke = (data, token = auth) => restoreHistoricalArchive.run({ data, auth: token });
  const assertSafeStorageRefusal = async promise => {
    const error = await promise.then(
      () => assert.fail("le refus de stockage devait être explicite"),
      reason => reason
    );
    assert.match(String(error), /stockage temporaire|disque/i);
    for (const sensitive of [localUploadTestHelpers.storageRoot(), transferRoot, filePath, "phrase-secrete"]) {
      assert.equal(String(error).includes(sensitive), false, "aucun chemin ou secret dans l’erreur");
    }
  };
  const begin = { action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 4 };
  await assert.rejects(restoreHistoricalArchive.run({ data: begin }), /Connectez-vous/i);
  await assert.rejects(invoke(begin, {
    uid, token: { email, email_verified: false }
  }), /autorisation spécifique/i);
  await assert.rejects(invoke(begin, {
    uid: noAdminUid, token: { email: noAdminEmail, email_verified: true }
  }), /administrateur approuvé/i);
  await assert.rejects(invoke(begin, {
    uid: noAllowUid, token: { email: noAllowEmail, email_verified: true }
  }), /autorisation spécifique/i);
  await assert.rejects(invoke({
    action: "resume-local-upload", transferId: "..\\..\\outside"
  }), /identifiant de transfert invalide/i);
  const archive = bytesOf(1536 * 1024 + 19);
  const begun = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: archive.length
  });
  assert.equal(begun.chunkBytes, 512 * 1024);
  assert.match(begun.transferId, /^[0-9a-f-]{36}$/i);
  assert.equal("archiveFilePath" in begun, false);
  const ref = db.collection("restoreLocalTransfers").doc(begun.transferId);
  const spoolRoot = localUploadTestHelpers.storageRoot();
  const transferRoot = localUploadTestHelpers.transferDirectory(begun.transferId);
  const filePath = localUploadTestHelpers.transferFile(begun.transferId);
  for (const path of [spoolRoot, transferRoot, filePath]) assertPrivateAcl(path);

  await assert.rejects(invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 1
  }), /quota|TRANSFERT_BUSY/i);
  await assert.rejects(invoke({
    action: "seal-local-upload", transferId: begun.transferId, capability: begun.uploadCapability
  }, otherAuth), /inconnu|autorisation/i);
  await assert.rejects(invoke({
    action: "resume-local-upload", transferId: randomUUID()
  }), /inconnu/i);
  await assert.rejects(invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 0
  }), /taille|limite/i);
  await assert.rejects(invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 512 * 1024 * 1024 + 1
  }), /taille|limite/i);
  await assert.rejects(invoke({
    action: "begin-local-upload", formatHint: "V6-ZIP", byteLength: 1
  }), /taille ou format/i);

  const first = archive.subarray(0, 64 * 1024);
  const firstRequest = {
    action: "append-local-upload-chunk", transferId: begun.transferId,
    capability: begun.uploadCapability, sequence: 0, offset: 0,
    chunkBase64: first.toString("base64"), chunkSha256: sha256(first)
  };
  await assert.rejects(invoke({ ...firstRequest, capability: "capability-forgée" }), /Capability|inconnu|autorisation/i);
  const junctionTarget = join(dirname(localUploadTestHelpers.storageRoot()), `junction-target-${suffix}`);
  await rename(transferRoot, junctionTarget);
  try {
    await symlink(junctionTarget, transferRoot, "junction");
    await assertSafeStorageRefusal(invoke(firstRequest));
  } finally {
    await rmdir(transferRoot).catch(() => {});
    await rename(junctionTarget, transferRoot);
  }
  const afterJunctionRecovery = await invoke({ action: "resume-local-upload", transferId: begun.transferId });
  firstRequest.capability = afterJunctionRecovery.uploadCapability;
  await rm(filePath);
  await mkdir(filePath);
  await assertSafeStorageRefusal(invoke(firstRequest));
  await rmdir(filePath);
  const recoveredFile = await open(filePath, "wx", 0o600);
  await recoveredFile.sync();
  await recoveredFile.close();
  execFileSync("icacls.exe", [
    filePath, "/inheritance:r", "/grant:r",
    `${process.env.USERDOMAIN}\\${process.env.USERNAME}:(F)`, "SYSTEM:(F)"
  ], { encoding: "utf8", windowsHide: true });
  const afterDiskRecovery = await invoke({ action: "resume-local-upload", transferId: begun.transferId });
  firstRequest.capability = afterDiskRecovery.uploadCapability;
  await assert.rejects(invoke({ ...firstRequest, chunkSha256: "0".repeat(64) }), /intégrité/i);
  await assert.rejects(invoke({
    action: "cancel-local-upload", transferId: begun.transferId
  }, otherAuth), /inconnu|autorisation/i);
  await assert.rejects((async () => {
    const receipt = await invoke(firstRequest);
    assert.equal(receipt.receivedBytes, first.length);
    throw new Error("réponse simulée perdue après commit");
  })(), /réponse simulée perdue/);
  const replayAfterLostResponse = await invoke(firstRequest);
  assert.equal(replayAfterLostResponse.duplicate, true,
    "un rejeu après réponse perdue confirme le commit sans réécrire le bloc");
  await assert.rejects(invoke({ ...firstRequest, sequence: 2, offset: first.length }), /séquence|contigu/i);

  // Simulation synthétique d’un arrêt après fsync fichier mais avant commit Firestore.
  const uncommitted = Buffer.from("bloc non confirmé");
  const handle = await open(filePath, "r+");
  try {
    await handle.write(uncommitted, 0, uncommitted.length, first.length);
    await handle.sync();
  } finally { await handle.close(); }
  await ref.update({
    appendPending: {
      token: randomUUID(), sequence: 1, offset: first.length,
      bytes: uncommitted.length, sha256: sha256(uncommitted)
    }
  });
  const resumed = await invoke({ action: "resume-local-upload", transferId: begun.transferId });
  assert.equal(resumed.receivedBytes, first.length);
  assert.equal((await lstat(filePath)).size, first.length, "le préfixe non confirmé est tronqué");
  assert.notEqual(resumed.uploadCapability, begun.uploadCapability);

  const concurrentChunk = archive.subarray(first.length, first.length + 4096);
  const concurrentRequest = {
    action: "append-local-upload-chunk", transferId: begun.transferId,
    capability: resumed.uploadCapability, sequence: resumed.nextSequence, offset: first.length,
    chunkBase64: concurrentChunk.toString("base64"), chunkSha256: sha256(concurrentChunk)
  };
  const concurrent = await Promise.allSettled([
    invoke(concurrentRequest), invoke(concurrentRequest)
  ]);
  assert.equal(concurrent.filter(item => item.status === "fulfilled").length, 1,
    "un seul append concurrent obtient le bail");
  assert.equal(concurrent.filter(item => item.status === "rejected").length, 1);
  await uploadBytes(invoke, archive, {
    transferId: begun.transferId, capability: resumed.uploadCapability,
    offset: first.length + concurrentChunk.length, sequence: resumed.nextSequence + 1
  }, 128 * 1024);
  const sealed = await invoke({
    action: "seal-local-upload", transferId: begun.transferId,
    capability: resumed.uploadCapability
  });
  assert.equal(sealed.status, "sealed");
  assert.equal(sealed.physicalBytes, archive.length);
  assert.equal(sealed.archiveSha256, sha256(archive));
  assert.equal(sealed.formatDetected, "V96STRM2");
  assert.equal(sealed.inspectionState, "physical-sealed-format-detected");
  const stored = (await ref.get()).data();
  assert.equal(stored.capabilitySha256, sha256(resumed.uploadCapability));
  assert.equal("uploadCapability" in stored, false);
  assert.equal("passphrase" in stored, false);
  const tampered = Buffer.from(archive);
  tampered[32] ^= 0x01;
  await writeFile(filePath, tampered);
  await assert.rejects(invoke({
    action: "preflight-local-streaming-full", transferId: begun.transferId,
    passphrase: "phrase-secrete-synthetique-1234"
  }), /modifiée après scellement/i);
  await writeFile(filePath, archive);
  await rm(filePath);
  await mkdir(filePath);
  await assertSafeStorageRefusal(invoke({ action: "cancel-local-upload", transferId: begun.transferId }));
  assert.equal((await ref.get()).data().status, "deleting",
    "un échec de nettoyage conserve une réservation reprenable");
  assert.equal((await db.doc("settings/restoreLocalUploadsQuota").get()).data().activeTransfers, 1);
  await rmdir(filePath);
  const replacementFile = await open(filePath, "wx", 0o600);
  await replacementFile.sync();
  await replacementFile.close();
  execFileSync("icacls.exe", [
    filePath, "/inheritance:r", "/grant:r",
    `${process.env.USERDOMAIN}\\${process.env.USERNAME}:(F)`, "SYSTEM:(F)"
  ], { encoding: "utf8", windowsHide: true });
  await invoke({ action: "cancel-local-upload", transferId: begun.transferId });
  assert.equal((await ref.get()).exists, false);
  assert.equal((await lstat(transferRoot).catch(() => null)), null);
  assert.equal((await db.doc("settings/restoreLocalUploadsQuota").get()).data().activeTransfers, 0);
  const atLimit = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 512 * 1024 * 1024
  });
  assert.equal(atLimit.totalBytes, 512 * 1024 * 1024);
  await invoke({ action: "cancel-local-upload", transferId: atLimit.transferId });

  const expired = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 4
  });
  const expiredRef = db.collection("restoreLocalTransfers").doc(expired.transferId);
  await expiredRef.update({ expiresAt: new Date(Date.now() - 1) });
  await assert.rejects(invoke({
    action: "append-local-upload-chunk", transferId: expired.transferId,
    capability: expired.uploadCapability, sequence: 0, offset: 0,
    chunkBase64: Buffer.from("V96S").toString("base64"), chunkSha256: sha256(Buffer.from("V96S"))
  }), /expiré/i);
  await invoke({ action: "cancel-local-upload", transferId: expired.transferId });

  const interruptedAllocation = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 4
  });
  const interruptedRef = db.collection("restoreLocalTransfers").doc(interruptedAllocation.transferId);
  const interruptedDirectory = localUploadTestHelpers.transferDirectory(interruptedAllocation.transferId);
  await rm(interruptedDirectory, { recursive: true, force: true });
  await interruptedRef.update({ status: "allocating", expiresAt: new Date(Date.now() - 1) });
  const afterAllocationCrash = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 4
  });
  assert.equal((await interruptedRef.get()).exists, false,
    "une allocation expirée est nettoyée sans laisser sa réservation quota");
  await invoke({ action: "cancel-local-upload", transferId: afterAllocationCrash.transferId });

  const v6 = await invoke({
    action: "begin-local-upload", formatHint: "V96STRM2", byteLength: 4
  });
  const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  await invoke({
    action: "append-local-upload-chunk", transferId: v6.transferId,
    capability: v6.uploadCapability, sequence: 0, offset: 0,
    chunkBase64: zipSignature.toString("base64"), chunkSha256: sha256(zipSignature)
  });
  await assert.rejects(invoke({
    action: "seal-local-upload", transferId: v6.transferId, capability: v6.uploadCapability
  }), /transport qualifié/i);
  await invoke({ action: "cancel-local-upload", transferId: v6.transferId });
});

test("mesure locale des blocs : tailles comparées, enveloppe Callable, débit et mémoire", async () => {
  await cleanupOwnedTransfers();
  await db.doc(`users/${uid}`).create({ role: "admin", status: "approved" }).catch(() => {});
  const { restoreHistoricalArchive } = await import("../src/index.js");
  const invoke = data => restoreHistoricalArchive.run({ data, auth });
  const sizes = [64, 128, 256, 512].map(kib => kib * 1024);
  const fileBytes = bytesOf(1024 * 1024);
  const results = [];
  for (const chunkBytes of sizes) {
    const begun = await invoke({
      action: "begin-local-upload", formatHint: "V96STRM2", byteLength: fileBytes.length
    });
    const start = performance.now();
    const before = process.memoryUsage();
    let sequence = 0;
    let maxRequestBytes = 0;
    for (let offset = 0; offset < fileBytes.length; offset += chunkBytes) {
      const bytes = fileBytes.subarray(offset, Math.min(fileBytes.length, offset + chunkBytes));
      const request = {
        action: "append-local-upload-chunk", transferId: begun.transferId,
        capability: begun.uploadCapability, sequence, offset,
        chunkBase64: bytes.toString("base64"), chunkSha256: sha256(bytes)
      };
      maxRequestBytes = Math.max(maxRequestBytes, Buffer.byteLength(JSON.stringify({ data: request })));
      const receipt = await invoke(request);
      sequence = receipt.nextSequence;
    }
    const elapsedMs = performance.now() - start;
    const after = process.memoryUsage();
    const sealed = await invoke({
      action: "seal-local-upload", transferId: begun.transferId,
      capability: begun.uploadCapability
    });
    assert.equal(sealed.archiveSha256, sha256(fileBytes));
    await invoke({ action: "cancel-local-upload", transferId: begun.transferId });
    results.push({
      chunkKiB: chunkBytes / 1024, chunks: sequence, elapsedMs: Number(elapsedMs.toFixed(1)),
      throughputMiBPerSecond: Number((fileBytes.length / 1024 / 1024 / (elapsedMs / 1000)).toFixed(2)),
      maxCallableJsonBytes: maxRequestBytes,
      rssDeltaBytes: after.rss - before.rss, externalDeltaBytes: after.external - before.external
    });
  }
  console.log(`C3b2_TRANSFER_BENCH ${JSON.stringify(results)}`);
  assert.deepEqual(results.map(item => item.chunkKiB), [64, 128, 256, 512]);
  assert.ok(results.every(item => item.maxCallableJsonBytes < 1024 * 1024));
});
