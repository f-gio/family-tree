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

test("une révision historique reste persistée dans la session atomique Personne", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const uid = `c07admin${suffix}`;
  const personId = `c07person${suffix}`;
  const eventId = `c07event${suffix}`;
  const userRef = db.doc(`users/${uid}`);
  const personRef = db.doc(`people/${personId}`);
  const eventRef = db.doc(`genealogyEvents/${eventId}`);
  const before = [{
    id: `c07att${suffix}`,
    date: { type: "year", year: 1890 },
    comment: "Attestation historique",
    documentIds: [`c07doc${suffix}`],
    sourceIds: [`c07source${suffix}`],
    proofIds: [`c07proof${suffix}`],
    relation: "supports"
  }];
  const after = [{
    ...before[0],
    comment: "Attestation historique révisée",
    relation: "contradicts"
  }];

  try {
    await userRef.set({ status: "approved", role: "admin" });
    await personRef.set({ firstName: "Témoin synthétique", birthAttestations: before });

    const result = await executeBusinessCommand({
      db,
      uid,
      request: {
        name: "person.edit-session",
        requestId: `c07request${suffix}`,
        payload: {
          personId,
          expected: { birthAttestations: { exists: true, value: before } },
          changes: { birthAttestations: after },
          familyChanges: [],
          eventId,
          reason: "Révision synthétique d’une attestation historique"
        }
      }
    });

    assert.deepEqual((await personRef.get()).data().birthAttestations, after,
      "la session enregistre les valeurs révisées en préservant IDs et références");
    assert.deepEqual(result.changedFields, ["birthAttestations"]);
    const event = (await eventRef.get()).data();
    assert.equal(event.eventType, "person.edit-session");
    assert.equal(event.objectId, personId);
  } finally {
    await Promise.all([userRef, personRef, eventRef].map(ref => ref.delete()));
  }
});
