import test from "node:test";
import assert from "node:assert/strict";
import { assertGenealogyEnvironment, assertRestoreEmulators } from "../src/environment-guard.js";

const local = {
  FUNCTIONS_EMULATOR: "true",
  GCLOUD_PROJECT: "demo-b3b-local",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099"
};

test("commande généalogique : émulateurs fictifs autorisés sans Storage", () => {
  assert.equal(assertGenealogyEnvironment(local), "local");
});

test("commande généalogique : recette exacte autorisée sans configuration Storage", () => {
  assert.equal(assertGenealogyEnvironment({ GCLOUD_PROJECT: "la-nostra-storia-recette" }), "recette");
});

test("commande généalogique : refus du projet production et des projets inconnus", () => {
  for (const project of ["family-tree-c2fe2", "demo-b3b-local", "autre-projet"]) {
    assert.throws(
      () => assertGenealogyEnvironment({ GCLOUD_PROJECT: project }),
      /seuls les émulateurs fictifs locaux ou le projet recette/
    );
  }
});

test("commande généalogique : refus des émulateurs mixtes ou non locaux en recette", () => {
  assert.throws(
    () => assertGenealogyEnvironment({
      GCLOUD_PROJECT: "la-nostra-storia-recette",
      STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
    }),
    /projet recette explicitement identifié/
  );
  assert.throws(
    () => assertGenealogyEnvironment({ ...local, FIRESTORE_EMULATOR_HOST: "firestore.googleapis.com:443" }),
    /émulateurs Auth\/Firestore locaux/
  );
});

test("restauration : émulateurs locaux complets requis, jamais recette", () => {
  assert.equal(assertRestoreEmulators({ ...local, STORAGE_EMULATOR_HOST: "127.0.0.1:9199" }), "local");
  assert.throws(() => assertRestoreEmulators(local), /Storage doivent cibler/);
  assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "la-nostra-storia-recette" }), /désactivée hors émulateur/);
});
