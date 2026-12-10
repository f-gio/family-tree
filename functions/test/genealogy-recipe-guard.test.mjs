import test from "node:test";
import assert from "node:assert/strict";

process.env.GCLOUD_PROJECT = "la-nostra-storia-recette";
process.env.GOOGLE_CLOUD_PROJECT = "la-nostra-storia-recette";
for (const key of [
  "FUNCTIONS_EMULATOR",
  "FIRESTORE_EMULATOR_HOST",
  "FIREBASE_AUTH_EMULATOR_HOST",
  "STORAGE_EMULATOR_HOST"
]) delete process.env[key];

const { genealogyBusinessCommand } = await import("../src/index.js");

test("recette simulée : la commande franchit le garde d’environnement puis refuse l’absence d’authentification", async () => {
  await assert.rejects(
    () => genealogyBusinessCommand.run({ data: { name: "assertion.create" }, auth: null }),
    error => {
      assert.equal(error.code, "unauthenticated");
      assert.match(error.message, /Connectez-vous/);
      return true;
    }
  );
});

test("production simulée : la commande refuse l’absence d’authentification avant tout accès Firestore", async () => {
  const project = "family-tree-c2fe2";
  process.env.GCLOUD_PROJECT = project;
  process.env.GOOGLE_CLOUD_PROJECT = project;
  try {
    await assert.rejects(
      () => genealogyBusinessCommand.run({ data: { name: "assertion.create" }, auth: null }),
      { code: "unauthenticated", message: /Connectez-vous/ }
    );
  } finally {
    process.env.GCLOUD_PROJECT = "la-nostra-storia-recette";
    process.env.GOOGLE_CLOUD_PROJECT = "la-nostra-storia-recette";
  }
});
