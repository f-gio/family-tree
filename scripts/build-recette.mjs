import assert from "node:assert/strict";
import { createServer } from "node:http";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecetteOnlyEnvironment } from "./build-recette-environment.mjs";
import { checkFunctionsSharedModules } from "./check-functions-shared.mjs";
import { collectBuildAssets, assertAllowedAsset } from "./build-assets.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = resolve(ROOT, "dist-recette");
const PDFJS_PACKAGE = resolve(ROOT, "node_modules/pdfjs-dist");
const PDFJS_OUTPUT_PREFIX = "vendor/pdfjs/";
const JSZIP_PACKAGE = resolve(ROOT, "node_modules/jszip");
const JSZIP_OUTPUT_PREFIX = "vendor/jszip/";
const ZIPJS_PACKAGE = resolve(ROOT, "node_modules/@zip.js/zip.js");
const ZIPJS_OUTPUT_PREFIX = "vendor/zipjs/";
await checkFunctionsSharedModules();

function assertInside(base, candidate, label) {
  const resolved = resolve(candidate);
  assert.ok(resolved === base || resolved.startsWith(base + sep), `${label} sort de la racine autorisée : ${resolved}`);
  return resolved;
}

async function listFiles(directory, base = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Lien symbolique inattendu dans l’artefact : ${absolute}`);
    if (entry.isDirectory()) files.push(...await listFiles(absolute, base));
    else if (entry.isFile()) files.push(relative(base, absolute).split(sep).join("/"));
    else throw new Error(`Entrée spéciale inattendue dans l’artefact : ${absolute}`);
  }
  return files;
}

async function verifyServedFiles(outputRoot, files) {
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png"
  };
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      const relativePath = pathname === "/" ? "index.html" : pathname.slice(1);
      const target = assertInside(outputRoot, join(outputRoot, normalize(relativePath)), "Requête HTTP locale");
      const bytes = await readFile(target);
      response.writeHead(200, { "content-type": contentTypes[extname(target).toLowerCase()] || "application/octet-stream" });
      response.end(bytes);
    } catch {
      response.writeHead(404);
      response.end("404");
    }
  });
  const fetchUnsafePorts = new Set([6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);
  let address;
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((resolveListen, reject) => {
      const onError = error => { server.off("listening", onListening); reject(error); };
      const onListening = () => { server.off("error", onError); resolveListen(); };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(0, "127.0.0.1", onListening);
    });
    address = server.address();
    if (!fetchUnsafePorts.has(address.port)) break;
    await new Promise((resolveClose, rejectClose) => server.close(error => error ? rejectClose(error) : resolveClose()));
    if (attempt === 19) throw new Error("Impossible d’allouer un port local accepté par fetch");
  }
  try {
    const baseUrl = `http://127.0.0.1:${address.port}/`;
    for (const file of files) {
      const response = await fetch(new URL(file.split("/").map(encodeURIComponent).join("/"), baseUrl));
      assert.equal(response.status, 200, `Ressource non servie depuis dist-recette : ${file}`);
      await response.body?.cancel();
    }
    return baseUrl;
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
  }
}

const files = await collectBuildAssets(ROOT);
assert.ok(files.includes("index.html"), "index.html doit être l’entrée de l’artefact");
assert.ok(files.includes("css/design-system.css"), "la feuille de style commune doit être incluse");
assert.ok(files.includes("js/firebase-environment.js"), "le résolveur d’environnement doit être inclus");

const previousOutput = await (async () => {
  try {
    const info = await (await import("node:fs/promises")).lstat(OUTPUT);
    assert.ok(info.isDirectory() && !info.isSymbolicLink(), "dist-recette existant doit être un dossier généré ordinaire");
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
})();
if (previousOutput) await rm(OUTPUT, { recursive: true, force: true });
await mkdir(OUTPUT, { recursive: true });
for (const file of files) {
  let source;
  if (file.startsWith(PDFJS_OUTPUT_PREFIX)) {
    const pdfJsRelativePath = file.slice(PDFJS_OUTPUT_PREFIX.length);
    const packageRelativePath = ["pdf.mjs", "pdf.worker.mjs"].includes(pdfJsRelativePath)
      ? join("build", pdfJsRelativePath)
      : pdfJsRelativePath;
    source = assertInside(PDFJS_PACKAGE, join(PDFJS_PACKAGE, packageRelativePath), "Ressource PDF.js");
  } else if (file.startsWith(JSZIP_OUTPUT_PREFIX)) {
    const packageRelativePath = file.slice(JSZIP_OUTPUT_PREFIX.length);
    const packagePath = packageRelativePath === "jszip.min.js" ? join("dist", packageRelativePath) : "LICENSE.markdown";
    source = assertInside(JSZIP_PACKAGE, join(JSZIP_PACKAGE, packagePath), "Ressource JSZip");
  } else if (file.startsWith(ZIPJS_OUTPUT_PREFIX)) {
    const packageRelativePath = file.slice(ZIPJS_OUTPUT_PREFIX.length);
    const packagePath = packageRelativePath === "zip.min.js" ? join("dist", packageRelativePath) : "LICENSE";
    source = assertInside(ZIPJS_PACKAGE, join(ZIPJS_PACKAGE, packagePath), "Ressource zip.js");
  } else source = assertInside(ROOT, join(ROOT, file), "Source frontend");
  const target = assertInside(OUTPUT, join(OUTPUT, file), "Destination frontend");
  await mkdir(dirname(target), { recursive: true });
  if (file === "js/firebase-environment.js") {
    const environmentSource = await readFile(source, "utf8");
    await writeFile(target, buildRecetteOnlyEnvironment(environmentSource), "utf8");
  } else {
    await copyFile(source, target);
  }
}

const outputFiles = (await listFiles(OUTPUT)).sort();
assert.deepEqual(outputFiles, files, "dist-recette doit être exactement la fermeture des dépendances de la liste blanche");
for (const file of outputFiles) assertAllowedAsset(file);
const servedFrom = await verifyServedFiles(OUTPUT, outputFiles);
const totalBytes = (await Promise.all(outputFiles.map(async file => (await stat(join(OUTPUT, file))).size))).reduce((sum, size) => sum + size, 0);
const rootEntries = (await readdir(OUTPUT)).sort();

console.log("Artefact recette généré et servi localement sans contacter Firebase.");
console.log(`Racine dist-recette/: ${rootEntries.join(", ")}`);
console.log(`Fichiers inclus (${outputFiles.length}):\n${outputFiles.map(file => `  ${file}`).join("\n")}`);
console.log("Exclusions contrôlées : .git, .firebase, node_modules, tests, scripts, logs, Markdown, firestore.rules, AGENTS.md, package.json, package-lock.json.");
console.log(`Taille totale : ${totalBytes} octets (${(totalBytes / 1024).toFixed(1)} Kio).`);
console.log(`Vérification HTTP locale : ${outputFiles.length}/${outputFiles.length} ressources servies (origine ${servedFrom}).`);
