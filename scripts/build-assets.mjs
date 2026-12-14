import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

const PDFJS_PREFIX = "vendor/pdfjs/";
const JSZIP_PREFIX = "vendor/jszip/";
const ZIPJS_PREFIX = "vendor/zipjs/";
const BLOCKED_SEGMENTS = new Set([
  ".git", ".firebase", "node_modules", "tests", "scripts", "dist-recette",
  "AGENTS.md", "firestore.rules", "package.json", "package-lock.json"
]);
const BLOCKED_EXTENSIONS = new Set([".md", ".log", ".rules"]);

function inside(base, candidate) {
  const resolved = resolve(candidate);
  assert.ok(resolved === base || resolved.startsWith(base + sep), `Ressource hors racine : ${resolved}`);
  return resolved;
}

export function assertAllowedAsset(relativePath) {
  const normalized = relativePath.split(sep).join("/");
  const segments = normalized.split("/");
  assert.ok(!segments.some(segment => BLOCKED_SEGMENTS.has(segment)), `Élément interdit dans l’artefact : ${normalized}`);
  assert.ok(!BLOCKED_EXTENSIONS.has(extname(normalized).toLowerCase()), `Type interdit dans l’artefact : ${normalized}`);
  assert.ok(!/^package(?:-lock)?\.json$/i.test(segments.at(-1)), `Manifest npm interdit dans l’artefact : ${normalized}`);
  return normalized;
}

function references(source, extension) {
  const result = [];
  const css = text => {
    for (const match of text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) result.push(match[2]);
    for (const match of text.matchAll(/@import\s+(?:url\()?\s*(["'])(.*?)\1\s*\)?/gi)) result.push(match[2]);
  };
  if (extension === ".html") {
    for (const match of source.matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)) result.push(match[2]);
    for (const match of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css(match[1]);
  } else if (extension === ".css") css(source);
  else if (extension === ".js" || extension === ".mjs") {
    for (const match of source.matchAll(/\bfrom\s*(["'])(.*?)\1/g)) result.push(match[2]);
    for (const match of source.matchAll(/\bimport\s*(["'])(.*?)\1/g)) result.push(match[2]);
    for (const match of source.matchAll(/\bimport\s*\(\s*(["'])(.*?)\1\s*\)/g)) result.push(match[2]);
  }
  return result;
}

async function listFiles(directory, base = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Lien symbolique inattendu : ${absolute}`);
    if (entry.isDirectory()) files.push(...await listFiles(absolute, base));
    else if (entry.isFile()) files.push(relative(base, absolute).split(sep).join("/"));
    else throw new Error(`Entrée spéciale inattendue : ${absolute}`);
  }
  return files;
}

export async function collectBuildAssets(sourceRoot) {
  const root = resolve(sourceRoot);
  const pending = ["index.html"];
  const collected = new Set();
  while (pending.length) {
    const sourcePath = inside(root, join(root, pending.pop()));
    const rel = assertAllowedAsset(relative(root, sourcePath));
    if (collected.has(rel)) continue;
    const source = await readFile(sourcePath, "utf8");
    collected.add(rel);
    for (const raw of references(source, extname(rel).toLowerCase())) {
      const value = raw.trim();
      if (!value || /^(?:#|data:|blob:|https?:|mailto:|javascript:|\/\/)/i.test(value)) continue;
      if (!value.startsWith("./") && !value.startsWith("../")) continue;
      const ref = decodeURIComponent(value.split(/[?#]/, 1)[0]);
      const child = inside(root, resolve(dirname(sourcePath), ref));
      const childRel = relative(root, child).split(sep).join("/");
      if ([PDFJS_PREFIX, JSZIP_PREFIX, ZIPJS_PREFIX].some(prefix => childRel.startsWith(prefix))) {
        collected.add(assertAllowedAsset(childRel));
      } else pending.push(relative(root, child));
    }
  }
  const pdfRoot = resolve(root, "node_modules/pdfjs-dist");
  const pdfFiles = ["pdf.mjs", "pdf.worker.mjs", "LICENSE"];
  for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    const files = await listFiles(inside(pdfRoot, join(pdfRoot, directory)));
    pdfFiles.push(...files.map(file => `${directory}/${file}`));
  }
  for (const file of pdfFiles) collected.add(`${PDFJS_PREFIX}${file}`);
  for (const file of ["jszip.min.js", "LICENSE"]) collected.add(`${JSZIP_PREFIX}${file}`);
  for (const file of ["zip.min.js", "LICENSE"]) collected.add(`${ZIPJS_PREFIX}${file}`);
  return [...collected].sort();
}
