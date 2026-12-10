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

test("commande généalogique : production exacte autorisée hors émulateur", () => {
  assert.equal(assertGenealogyEnvironment({ GOOGLE_CLOUD_PROJECT: "family-tree-c2fe2" }), "production");
});

test("commande généalogique : refus du projet fictif hors émulateur et des projets inconnus", () => {
  for (const project of ["demo-b3b-local", "autre-projet", "family-tree-c2fe2-autre", ""]) {
    assert.throws(
      () => assertGenealogyEnvironment({ GCLOUD_PROJECT: project }),
      /seuls les émulateurs fictifs locaux ou les projets recette et production/
    );
  }
});

test("commande généalogique : refus des émulateurs mixtes ou non locaux en recette", () => {
  assert.throws(
    () => assertGenealogyEnvironment({
      GCLOUD_PROJECT: "la-nostra-storia-recette",
      STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
    }),
    /projets recette et production explicitement identifiés/
  );
  assert.throws(
    () => assertGenealogyEnvironment({ ...local, FIRESTORE_EMULATOR_HOST: "firestore.googleapis.com:443" }),
    /émulateurs Auth\/Firestore locaux/
  );
});

test("commande généalogique : refus de tout indicateur d’émulation en production", () => {
  const production = { GCLOUD_PROJECT: "family-tree-c2fe2" };
  for (const [key, value] of Object.entries({
    FUNCTIONS_EMULATOR: "false",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
  })) {
    assert.throws(() => assertGenealogyEnvironment({ ...production, [key]: value }), /explicitement identifiés/);
  }
  assert.throws(() => assertGenealogyEnvironment({ ...local, ...production }), /projet fictif/);
});

test("restauration : émulateurs locaux complets requis, jamais recette ni production", () => {
  assert.equal(assertRestoreEmulators({ ...local, STORAGE_EMULATOR_HOST: "127.0.0.1:9199" }), "local");
  assert.throws(() => assertRestoreEmulators(local), /Storage doivent cibler/);
  assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "la-nostra-storia-recette" }), /désactivée hors émulateur/);
  assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "family-tree-c2fe2" }), /désactivée hors émulateur/);
  assert.throws(() => assertRestoreEmulators({
    ...local,
    GCLOUD_PROJECT: "family-tree-c2fe2",
    STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
  }), /émulateurs fictifs locaux/);
});
