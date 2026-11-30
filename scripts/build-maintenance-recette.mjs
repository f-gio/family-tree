import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = resolve(ROOT, "maintenance-recette", "src");
const OUTPUT = resolve(ROOT, "dist-maintenance-recette");
const MANIFEST = resolve(ROOT, "maintenance-recette", "MAINTENANCE-MANIFEST.json");
const RELEASE = "maintenance-recette-20261130-1";
const EXPECTED = ["index.html", "maintenance.css"];

function inside(base, candidate) {
  const path = resolve(candidate);
  assert.ok(path === base || path.startsWith(base + sep), `Chemin hors périmètre : ${path}`);
  return path;
}

async function hash(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function collectFiles(directory, base = directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), `Lien symbolique inattendu : ${file}`);
    if (entry.isDirectory()) result.push(...await collectFiles(file, base));
    else {
      assert.ok(entry.isFile(), `Entrée spéciale inattendue : ${file}`);
      result.push(relative(base, file).split(sep).join("/"));
    }
  }
  return result.sort();
}

const sourceFiles = await collectFiles(SOURCE);
assert.deepEqual(sourceFiles, EXPECTED, "La source doit rester autonome et ne contenir que HTML/CSS.");
const html = await readFile(join(SOURCE, "index.html"), "utf8");
assert.ok(html.includes("Maintenance temporaire"), "Titre de maintenance absent.");
assert.ok(html.includes("L'environnement de recette est temporairement indisponible. Merci de réessayer ultérieurement."),
  "Message de maintenance attendu absent.");
assert.equal(/<script\b|\b(?:src|href)\s*=\s*["']https?:/i.test(html), false,
  "L’artefact ne doit pas charger de script ni de ressource distante.");
assert.equal(/\b(?:firebase|firestore|genealogy|app\.js)\b/i.test(html), false,
  "L’artefact ne doit pas référencer l’application métier ni Firebase.");

await mkdir(OUTPUT, { recursive: true });
for (const file of EXPECTED) {
  const source = inside(SOURCE, join(SOURCE, file));
  const output = inside(OUTPUT, join(OUTPUT, file));
  await writeFile(output, await readFile(source));
}

const outputFiles = await collectFiles(OUTPUT);
assert.deepEqual(outputFiles, EXPECTED, "La sortie Hosting doit contenir exactement les deux ressources autonomes.");
const files = [];
for (const file of outputFiles) {
  const fullPath = join(OUTPUT, file);
  files.push({
    path: file,
    bytes: (await readFile(fullPath)).length,
    sha256: await hash(fullPath)
  });
  assert.ok([".html", ".css"].includes(extname(file)), `Extension interdite : ${file}`);
}
await writeFile(MANIFEST, `${JSON.stringify({ release: RELEASE, files }, null, 2)}\n`, "utf8");
console.log(`Artefact maintenance recette : ${OUTPUT}`);
console.log(`Manifeste local : ${MANIFEST}`);
console.log(`Ressources : ${files.length}; total : ${files.reduce((sum, file) => sum + file.bytes, 0)} octets.`);
for (const file of files) console.log(`${file.sha256}  ${file.path}`);
