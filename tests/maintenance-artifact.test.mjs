import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PUBLIC = resolve(ROOT, "dist-maintenance-recette");
const MESSAGE = "L'environnement de recette est temporairement indisponible. Merci de réessayer ultérieurement.";
const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};
const SECURITY_HEADERS = {
  "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

async function publicFile(pathname) {
  const decoded = decodeURIComponent(pathname);
  const candidate = resolve(PUBLIC, `.${decoded}`);
  if (!(candidate === PUBLIC || candidate.startsWith(PUBLIC + sep))) return null;
  try {
    if (!(await stat(candidate)).isFile()) return null;
    return candidate;
  } catch {
    return null;
  }
}

test("la page de maintenance est autonome, responsive et reprend les routes applicatives", async t => {
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const file = await publicFile(pathname);
    const target = file || join(PUBLIC, "index.html");
    try {
      response.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": CONTENT_TYPES[extname(target)] || CONTENT_TYPES[".html"]
      });
      response.end(await readFile(target));
    } catch {
      response.writeHead(500);
      response.end();
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise(resolveClose => server.close(resolveClose));
  });
  browser = await chromium.launch({ headless: true });

  for (const viewport of [
    { name: "bureau", width: 1440, height: 900 },
    { name: "tablette", width: 768, height: 1024 },
    { name: "mobile", width: 390, height: 844 }
  ]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const requests = [];
    page.on("request", request => requests.push(new URL(request.url()).pathname));
    await page.goto(`${base}/personnes/personne-fictive?view=person`, { waitUntil: "networkidle" });
    assert.equal(await page.title(), "Maintenance temporaire — La Nostra Storia", viewport.name);
    const pageText = (await page.locator("body").innerText()).replace(/\bLS\b/, "");
    assert.match(pageText, /La Nostra Storia\s+—\s+Maintenance temporaire/);
    assert.ok(pageText.includes(MESSAGE));
    assert.equal(await page.locator("script").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width,
      `pas de débordement horizontal sur ${viewport.name}`);
    assert.deepEqual(requests, ["/personnes/personne-fictive", "/maintenance.css"],
      `aucun module ou appel métier chargé sur ${viewport.name}`);

    assert.equal(requests.some(path => /(?:firebase|genealogy|business-command|app\.js)/i.test(path)), false);
    await context.close();
  }

  const staleModule = await fetch(`${base}/js/app.js?v=50-rec29-stabilisation-20261129-1`);
  assert.equal(staleModule.status, 200);
  assert.match(staleModule.headers.get("content-type"), /text\/html/);
  assert.ok((await staleModule.text()).includes(MESSAGE),
    "un ancien module demandé est remplacé par la page de maintenance, pas servi");

  const html = await readFile(join(PUBLIC, "index.html"), "utf8");
  assert.equal(/<script\b|https?:\/\//i.test(html), false, "aucun script ou hôte externe");
  const config = JSON.parse(await readFile(join(ROOT, "firebase.maintenance-recette.json"), "utf8"));
  assert.equal(config.hosting.site, "la-nostra-storia-recette");
  assert.equal(config.hosting.public, "dist-maintenance-recette");
  assert.deepEqual(Object.keys(config), ["hosting"], "configuration limitée à Hosting");
  assert.ok(config.hosting.rewrites.some(rule => rule.source === "**" && rule.destination === "/index.html"));
  const headers = config.hosting.headers.flatMap(rule => rule.headers);
  assert.ok(headers.some(header => header.key === "Cache-Control" && /no-store/.test(header.value)));
  assert.ok(headers.some(header => header.key === "X-Content-Type-Options" && header.value === "nosniff"));
  assert.ok(headers.some(header => header.key === "Content-Security-Policy" && /default-src 'none'/.test(header.value)));
});
