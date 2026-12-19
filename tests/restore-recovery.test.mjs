import assert from "node:assert/strict";
import test from "node:test";
import {
  inspectRestoreTransferWithRetry, isRetryableRestoreRecoveryError,
  RESTORE_RECOVERY_DELAYS_MS
} from "../js/restore-recovery.js";

test("la récupération réessaie de façon espacée et bornée après une indisponibilité temporaire", async () => {
  const waits = [];
  let calls = 0;
  const recovery = await inspectRestoreTransferWithRetry("synthetic-transfer", async id => {
    assert.equal(id, "synthetic-transfer");
    calls++;
    if (calls < 3) throw { code: "functions/resource-exhausted" };
    return { state: "prepared", operationId: "synthetic-journal", mode: "selective" };
  }, { wait: async delay => waits.push(delay) });

  assert.equal(recovery.result.operationId, "synthetic-journal");
  assert.equal(recovery.attempts, 3);
  assert.deepEqual(waits, RESTORE_RECOVERY_DELAYS_MS.slice(0, 2));
});

test("réponse perdue après analyse retrouve le journal sans relancer l’analyse", async () => {
  let preflightCalls = 0;
  let inspectCalls = 0;
  const preflight = async () => {
    preflightCalls++;
    throw { code: "functions/deadline-exceeded" };
  };
  const recovery = await inspectRestoreTransferWithRetry("synthetic-transfer", async () => {
    inspectCalls++;
    return { state: "prepared", operationId: "existing-journal", mode: "selective" };
  }, { wait: async () => assert.fail("pas de retry attendu") });

  await assert.rejects(preflight);
  assert.equal(recovery.result.operationId, "existing-journal");
  assert.equal(preflightCalls, 1);
  assert.equal(inspectCalls, 1);
});

test("après cinq indisponibilités, aucune requête supplémentaire n’est lancée", async () => {
  let calls = 0;
  const waits = [];
  const recovery = await inspectRestoreTransferWithRetry("synthetic-transfer", async () => {
    calls++;
    throw { code: "functions/unavailable" };
  }, { wait: async delay => waits.push(delay) });

  assert.equal(recovery.temporary, true);
  assert.equal(recovery.attempts, 6);
  assert.equal(calls, 6);
  assert.deepEqual(waits, RESTORE_RECOVERY_DELAYS_MS);
});

test("les erreurs définitives d’autorisation ou d’archive ne sont pas réessayées", async () => {
  let calls = 0;
  for (const code of ["functions/permission-denied", "functions/failed-precondition", "functions/not-found"]) {
    calls = 0;
    const recovery = await inspectRestoreTransferWithRetry("synthetic-transfer", async () => {
      calls++;
      throw { code };
    }, { wait: async () => assert.fail("erreur définitive") });
    assert.equal(calls, 1);
    assert.equal(recovery.temporary, false);
  }
  assert.equal(isRetryableRestoreRecoveryError({ code: "functions/resource-exhausted" }), true);
});
