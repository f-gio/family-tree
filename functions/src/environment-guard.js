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
  if (env.FUNCTIONS_EMULATOR !== "true") {
    throw new Error("Garde locale : la restauration privilégiée est désactivée hors émulateur Functions.");
  }
  if (projectId(env) !== LOCAL_PROJECT_ID
    || !LOCAL_HOST.test(env.FIRESTORE_EMULATOR_HOST || "")
    || !LOCAL_HOST.test(env.FIREBASE_AUTH_EMULATOR_HOST || "")
    || !LOCAL_HOST.test(env.STORAGE_EMULATOR_HOST || "")) {
    throw new Error("Garde locale : restauration refusée, projet/Auth/Firestore/Storage doivent cibler les émulateurs fictifs locaux.");
  }
  return "local";
}
