const LOCAL_PROJECT_ID = "demo-b3b-local";
const RECETTE_PROJECT_ID = "la-nostra-storia-recette";
const PRODUCTION_PROJECT_ID = "family-tree-c2fe2";
const LOCAL_HOST = /^(?:https?:\/\/)?(127\.0\.0\.1|localhost):\d+$/;
const EMULATOR_ENV_KEYS = [
  "FIRESTORE_EMULATOR_HOST",
  "FIREBASE_AUTH_EMULATOR_HOST",
  "FUNCTIONS_EMULATOR",
  "STORAGE_EMULATOR_HOST"
];

function projectId(env) {
  return env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || "";
}

export function assertGenealogyEnvironment(env = process.env) {
  if (env.FUNCTIONS_EMULATOR === "true") {
    if (projectId(env) !== LOCAL_PROJECT_ID
      || !LOCAL_HOST.test(env.FIRESTORE_EMULATOR_HOST || "")
      || !LOCAL_HOST.test(env.FIREBASE_AUTH_EMULATOR_HOST || "")) {
      throw new Error("Commande généalogique refusée : projet fictif et émulateurs Auth/Firestore locaux requis.");
    }
    return "local";
  }

  const hasEmulatorOverride = EMULATOR_ENV_KEYS.some(key => env[key]);
  if (projectId(env) === RECETTE_PROJECT_ID && !hasEmulatorOverride) return "recette";
  if (projectId(env) === PRODUCTION_PROJECT_ID && !hasEmulatorOverride) return "production";

  throw new Error("Commande généalogique refusée : seuls les émulateurs fictifs locaux ou les projets recette et production explicitement identifiés sont autorisés.");
}

export function assertRestoreEmulators(env = process.env) {
  const activeProject = projectId(env);
  if (env.FUNCTIONS_EMULATOR === "true") {
    if (activeProject !== LOCAL_PROJECT_ID
      || !LOCAL_HOST.test(env.FIRESTORE_EMULATOR_HOST || "")
      || !LOCAL_HOST.test(env.FIREBASE_AUTH_EMULATOR_HOST || "")
      || !LOCAL_HOST.test(env.STORAGE_EMULATOR_HOST || "")) {
      throw new Error("Garde restauration : projet fictif et émulateurs Auth/Firestore/Storage locaux requis.");
    }
    return "local";
  }

  const hasEmulatorOverride = EMULATOR_ENV_KEYS.some(key => env[key]);
  if (activeProject === RECETTE_PROJECT_ID && !hasEmulatorOverride) return "recette";
  if (activeProject === PRODUCTION_PROJECT_ID) {
    throw new Error("Garde restauration : refus impératif en production.");
  }
  throw new Error("Garde restauration : projet inconnu, environnement incohérent ou émulateur substitué.");
}

export function assertRestoreActionAllowed(environment, action, env = process.env) {
  if (environment === "recette" && env.RESTORE_V6_RECETTE_ENABLED !== "true") {
    throw new Error("Restauration V6 recette désactivée : préconditions opérationnelles non confirmées.");
  }
  if (environment === "recette"
    && (String(action || "").includes("streaming") || String(action || "").includes("local-upload"))) {
    throw new Error("Streaming v2 et son transport local sont interdits hors émulateurs.");
  }
  if (!["local", "recette"].includes(environment)) {
    throw new Error("Garde restauration : environnement non autorisé.");
  }
  return true;
}
