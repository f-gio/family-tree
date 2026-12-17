import assert from "node:assert/strict";

assert.equal(process.env.GCLOUD_PROJECT, "demo-b3b-local");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
assert.equal(process.env.FUNCTIONS_EMULATOR, "true");
assert.equal(process.env.NO_GCE_CHECK, "true");
assert.equal(process.env.GCE_METADATA_HOST, "127.0.0.1:1");
process.once("message", async ({ data, auth }) => {
  try {
    const { restoreHistoricalArchive } = await import("../src/index.js");
    const result = await restoreHistoricalArchive.run({ data, auth });
    process.send?.({ result });
  } catch (error) {
    process.send?.({ error: error.message });
  }
});
