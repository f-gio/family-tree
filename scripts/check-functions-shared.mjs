import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHARED_MODULES = [
  "backup-archive.js",
  "backup-utils.js",
  "document-person-mentions.js",
  "family-relations.js",
  "genealogy-collaboration.js",
  "genealogy-date.js",
  "genealogy-identities.js",
  "justification-compatibility.js",
  "tree-model.js"
];

export async function checkFunctionsSharedModules() {
  for (const name of SHARED_MODULES) {
    const [source, packaged] = await Promise.all([
      readFile(resolve(ROOT, "js", name)),
      readFile(resolve(ROOT, "functions", "shared", "js", name))
    ]);
    assert.deepEqual(packaged, source, `functions/shared/js/${name} diverge de js/${name}`);
  }
  return SHARED_MODULES.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const count = await checkFunctionsSharedModules();
  console.log(`Modules partagés Functions : ${count}/${count} copies conformes aux sources.`);
}
