import test from "node:test";
import assert from "node:assert/strict";
import {
  assertGenealogyEnvironment,
  assertRestoreActionAllowed,
  assertRestoreEmulators
} from "../src/environment-guard.js";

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

test("restauration : émulateurs locaux complets requis; recette exacte permise sans override", () => {
  assert.equal(assertRestoreEmulators({ ...local, STORAGE_EMULATOR_HOST: "127.0.0.1:9199" }), "local");
  assert.throws(() => assertRestoreEmulators(local), /Auth\/Firestore\/Storage locaux requis/);
  assert.equal(assertRestoreEmulators({ GCLOUD_PROJECT: "la-nostra-storia-recette" }), "recette");
  assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "family-tree-c2fe2" }), /refus impératif en production/);
  assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "autre-projet" }), /projet inconnu/);
  assert.throws(() => assertRestoreEmulators({
    GCLOUD_PROJECT: "la-nostra-storia-recette", FUNCTIONS_EMULATOR: "true"
  }), /projet fictif et émulateurs Auth\/Firestore\/Storage locaux requis/);
  for (const [key, value] of Object.entries({
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
  })) {
    assert.throws(() => assertRestoreEmulators({ GCLOUD_PROJECT: "la-nostra-storia-recette", [key]: value }),
      /projet inconnu, environnement incohérent ou émulateur substitué/);
  }
  assert.throws(() => assertRestoreEmulators({
    ...local,
    GCLOUD_PROJECT: "family-tree-c2fe2",
    STORAGE_EMULATOR_HOST: "127.0.0.1:9199"
  }), /Garde restauration : projet fictif et émulateurs Auth\/Firestore\/Storage locaux requis/);
});

test("restauration : V6 permise en recette mais Streaming v2 et transport local refusés", () => {
  const enabledRecette = { RESTORE_V6_RECETTE_ENABLED: "true" };
  assert.throws(() => assertRestoreActionAllowed("recette", "preflight-selective-upload", {}),
    /désactivée.*préconditions opérationnelles/);
  assert.equal(assertRestoreActionAllowed("recette", "preflight-selective-upload", enabledRecette), true);
  assert.equal(assertRestoreActionAllowed("local", "preflight-local-streaming-full"), true);
  for (const action of [
    "preflight-streaming-full",
    "execute-streaming-selective",
    "begin-local-upload",
    "append-local-upload-chunk"
  ]) {
    assert.throws(() => assertRestoreActionAllowed("recette", action, enabledRecette), /interdits hors émulateurs/);
  }
  assert.throws(() => assertRestoreActionAllowed("production", "preflight"), /environnement non autorisé/);
});
