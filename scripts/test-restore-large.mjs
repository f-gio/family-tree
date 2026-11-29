import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const firebaseCli = resolve(root, "node_modules/firebase-tools/lib/bin/firebase.js");
const command = [
  "emulators:exec",
  "--only", "firestore,auth,functions,storage",
  "--project", "demo-b3b-local",
  "node --test functions/test/restore-storage.e2e.mjs"
];
const child = spawn(process.execPath, [firebaseCli, ...command], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    RESTORE_OPERATOR_EMAILS: "b3b-restore-storage@example.test",
    RESTORE_EMULATOR_INTERRUPT_AFTER_BATCH: "1",
    RESTORE_EMULATOR_PAUSE_AFTER_BATCH_MS: "10000"
  }
});

child.once("error", error => {
  console.error("Impossible de lancer l’émulateur de restauration local :", error);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) {
    console.error(`Émulateur de restauration interrompu par ${signal}.`);
    process.exitCode = 1;
  } else process.exitCode = code ?? 1;
});
