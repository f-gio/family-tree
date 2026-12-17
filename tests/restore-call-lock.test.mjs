import assert from "node:assert/strict";
import test from "node:test";
import { withRestoreCallLock } from "../js/restore-call-lock.js";

test("le verrou natif partage une section exclusive entre les parcours", async () => {
  const calls = [];
  let releaseFirst;
  const lockManager = {
    request: async (name, options, callback) => {
      calls.push({ name, options });
      return callback();
    }
  };
  const result = await withRestoreCallLock(async () => "terminé", lockManager);
  assert.equal(result, "terminé");
  assert.deepEqual(calls, [{
    name: "la-nostra-storia:restoreHistoricalArchive",
    options: { mode: "exclusive" }
  }]);

  const first = withRestoreCallLock(() => new Promise(resolve => { releaseFirst = resolve; }), null);
  const order = [];
  const second = withRestoreCallLock(() => { order.push("second"); }, null);
  await Promise.resolve();
  assert.deepEqual(order, []);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["second"]);
});

test("le verrou local est libéré après une erreur", async () => {
  await assert.rejects(withRestoreCallLock(() => { throw new Error("échec synthétique"); }, null), /échec synthétique/);
  assert.equal(await withRestoreCallLock(() => "libéré", null), "libéré");
});
