import test from "node:test";
import assert from "node:assert/strict";

/* SEC-11 — périmètre privilégié fermé.
   La callable doit refuser toute exécution qui ne cible pas explicitement les
   émulateurs locaux fictifs. Aucun émulateur ni aucune écriture ne sont requis :
   le garde s'exécute avant toute accès à Firestore. */

process.env.GCLOUD_PROJECT = "demo-b3b-local";
process.env.GOOGLE_CLOUD_PROJECT = "demo-b3b-local";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
process.env.STORAGE_EMULATOR_HOST = "127.0.0.1:9199";
delete process.env.FUNCTIONS_EMULATOR;

const { restoreHistoricalArchive } = await import("../src/index.js");
const REQUEST = { data: { action: "status", operationId: "00000000-0000-4000-8000-000000000000" } };
const SAVED = {
  FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
  GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
  FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  STORAGE_EMULATOR_HOST: process.env.STORAGE_EMULATOR_HOST
};

function applyEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function expectRefusal(pattern) {
  await assert.rejects(() => restoreHistoricalArchive.run(REQUEST), error => {
    assert.equal(error.code, "failed-precondition", `code inattendu : ${error.code}`);
    assert.match(error.message, pattern);
    return true;
  });
}

test.after(() => applyEnv(SAVED));

test("SEC-11 : hors émulateur Functions, la restauration privilégiée est refusée", async () => {
  applyEnv({ FUNCTIONS_EMULATOR: undefined });
  await expectRefusal(/hors émulateur/i);
});

test("SEC-11 : émulateur Functions sans émulateurs Auth/Firestore, refus", async () => {
  applyEnv({
    FUNCTIONS_EMULATOR: "true",
    FIRESTORE_EMULATOR_HOST: undefined,
    FIREBASE_AUTH_EMULATOR_HOST: undefined
  });
  await expectRefusal(/émulateurs fictifs/i);
});

test("SEC-11 : projet non fictif, refus même en émulateur Functions", async () => {
  applyEnv({
    FUNCTIONS_EMULATOR: "true",
    GCLOUD_PROJECT: "family-tree-c2fe2"
  });
  await expectRefusal(/émulateurs fictifs/i);
});

test("SEC-11 : hôte d'émulateur non local, refus", async () => {
  applyEnv({
    FUNCTIONS_EMULATOR: "true",
    GCLOUD_PROJECT: "demo-b3b-local",
    FIRESTORE_EMULATOR_HOST: "firestore.googleapis.com:443"
  });
  await expectRefusal(/émulateurs fictifs/i);
});

test("SEC-11 : Storage absent ou distant, refus", async () => {
  applyEnv({
    FUNCTIONS_EMULATOR: "true",
    GCLOUD_PROJECT: "demo-b3b-local",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    STORAGE_EMULATOR_HOST: "storage.googleapis.com:443"
  });
  await expectRefusal(/Storage doivent cibler les émulateurs/i);
});
