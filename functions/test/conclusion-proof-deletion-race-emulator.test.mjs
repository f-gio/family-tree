import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { executeBusinessCommand } from "../src/business-commands.js";

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
assert.equal(projectId, "demo-b3b-local", "ce scénario n’accepte que le projet Firebase local");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore doit être relié à l’émulateur local");

const app = getApps()[0] || initializeApp({ projectId });
const db = getFirestore(app);
const suffix = randomUUID().replaceAll("-", "");
const proofId = `v96raceproof${suffix}`;
const proofRevisionId = `v96raceproofrev${suffix}`;
const factId = `v96racefact${suffix}`;
const conclusionId = `v96raceconclusion${suffix}`;
const conclusionRevisionId = `v96raceconclusionrev${suffix}`;
const conclusionEventId = `v96raceconclusionevent${suffix}`;
const lockToken = `v96lock${suffix}`;
const lockPath = `officialDeletionLocks/proof/objects/${proofId}`;
const paths = [
  `genealogyProofs/${proofId}`,
  `genealogyProofRevisions/${proofRevisionId}`,
  `genealogyFacts/${factId}`,
  `factConclusions/${conclusionId}`,
  `conclusionRevisions/${conclusionRevisionId}`,
  `genealogyEvents/${conclusionEventId}`,
  lockPath
];

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("C07 : une création de conclusion suspendue ne peut pas référencer une preuve supprimée en parallèle", async () => {
  const proofData = { id: proofId, factId, factType: "birth.date" };
  await Promise.all([
    db.doc(`genealogyProofs/${proofId}`).set({ id: proofId, revisionId: proofRevisionId, data: proofData }),
    db.doc(`genealogyProofRevisions/${proofRevisionId}`).set({ objectId: proofId, data: proofData }),
    db.doc(`genealogyFacts/${factId}`).set({ subjectId: `v96subject${suffix}`, factType: "birth.date" })
  ]);

  const lockRead = deferred();
  const resumeConclusion = deferred();
  let pausedAtMissingLock = false;
  const transactionalDb = new Proxy(db, {
    get(target, property) {
      if (property === "runTransaction") {
        return (callback, options = {}) => target.runTransaction(transaction => callback({
          get: async reference => {
            const snapshot = await transaction.get(reference);
            if (reference.path === lockPath && !pausedAtMissingLock) {
              pausedAtMissingLock = true;
              lockRead.resolve();
              await resumeConclusion.promise;
            }
            return snapshot;
          },
          create: (...args) => transaction.create(...args),
          set: (...args) => transaction.set(...args),
          update: (...args) => transaction.update(...args),
          delete: (...args) => transaction.delete(...args)
        }), { maxAttempts: 2, ...options });
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  const conclusionData = {
    conclusionId,
    factId,
    factType: "birth.date",
    subject: { id: `v96subject${suffix}`, kind: "person" },
    status: "provisional",
    retainedValue: "valeur synthétique",
    justification: "Fixture de concurrence",
    examinedProofIds: [proofId],
    decisiveProofIds: [proofId],
    contradictoryProofIds: [],
    excludedProofs: [],
    factRevisionId: null,
    examinedProofRevisions: [{ proofId, revisionId: proofRevisionId }],
    examinedAssertionRevisions: [],
    examinedAssertionIds: []
  };
  const conclusionRequest = {
    name: "conclusion.create",
    requestId: `v96request${suffix}`,
    payload: {
      id: conclusionId,
      factId,
      factType: "birth.date",
      revisionId: conclusionRevisionId,
      eventId: conclusionEventId,
      data: conclusionData,
      reason: "Test de course concurrente"
    }
  };
  let conclusionWrite;
  try {
    conclusionWrite = executeBusinessCommand({ db: transactionalDb, uid: `v96admin${suffix}`, request: conclusionRequest });
    await lockRead.promise;

    await db.doc(lockPath).set({
      objectType: "proof", objectId: proofId, actorUid: `v96admin${suffix}`, token: lockToken
    });
    const deletion = await executeBusinessCommand({
      db, uid: `v96admin${suffix}`,
      request: {
        name: "official.delete",
        requestId: `v96delete${suffix}`,
        payload: { type: "proof", id: proofId, lockToken }
      }
    });
    assert.equal(deletion.deleted, true, "la suppression libre se termine pendant que la création est suspendue");

    resumeConclusion.resolve();
    await assert.rejects(
      conclusionWrite,
      error => error?.code === "failed-precondition",
      "la transaction de conclusion relit ses références après le conflit et refuse la preuve absente"
    );
    assert.equal((await db.doc(`factConclusions/${conclusionId}`).get()).exists, false,
      "aucune tête de conclusion orpheline n’est créée");
    assert.equal((await db.doc(`conclusionRevisions/${conclusionRevisionId}`).get()).exists, false,
      "aucune révision de conclusion orpheline n’est créée");
    assert.equal((await db.doc(`genealogyEvents/${conclusionEventId}`).get()).exists, false,
      "aucun événement partiel n’est créé");
    assert.equal((await db.doc(`genealogyProofs/${proofId}`).get()).exists, false,
      "la preuve supprimée n’est pas recréée ou modifiée");
  } finally {
    resumeConclusion.resolve();
    await conclusionWrite?.catch(() => {});
    await Promise.all(paths.map(path => db.doc(path).delete().catch(() => {})));
  }
});
