import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createBackupArchiveManifest, addBackupEntriesToZip, BACKUP_COLLECTION_NAMES } from "../js/backup-archive.js";
import { ETAT_A, ETAT_B, ORIGINAL_BYTES, archiveInput } from "./fixtures/r76-c1/corpus.mjs";
import { buildRestorePhases, documentChunkId, FILE_CHUNK_BYTES, validateArchiveBytes } from "../functions/src/restore-core.js";
import { isAllowedRequest, blockedServiceFor, ROOT, startStaticServer } from "./helpers.mjs";
import JSZip from "jszip";

const requireFunctions = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp: initializeAdmin, deleteApp: deleteAdmin } = requireFunctions("firebase-admin/app");
const { getAuth: getAdminAuth } = requireFunctions("firebase-admin/auth");
const { getFirestore: getAdminFirestore } = requireFunctions("firebase-admin/firestore");
const { getStorage: getAdminStorage } = requireFunctions("firebase-admin/storage");
const { writeCapture, publishEncryptedTemp } = requireFunctions("./src/streaming-archive.cjs");
const PROJECT = "demo-b3b-local";
const HOST = "127.0.0.1";
const suffix = randomUUID();
const email = "r76-c3b3-browser@example.test";
const password = "Fictif-local-2026!";
const adminApp = initializeAdmin({ projectId: PROJECT }, `r76-c3b3-ui-admin-${suffix}`);
const db = getAdminFirestore(adminApp);
const adminAuth = getAdminAuth(adminApp);
const bucket = getAdminStorage(adminApp).bucket(`${PROJECT}.appspot.com`);
let uid = "";
let transferOperationId = "";
let selectiveOperationId = "";
let fullOperationId = "";
let emptyDestinationFullOperationId = "";
let fixtureOwned = false;
let streamingSelectiveOperationId = "";
let streamingFullOperationId = "";
let streamingTransferIds = [];
let tempDirectory = "";

async function archiveBytes() {
  const archive = await createBackupArchiveManifest(archiveInput(ETAT_A));
  const zip = new JSZip();
  addBackupEntriesToZip(zip, archive);
  return zip.generateAsync({ type: "uint8array" });
}

function restValue(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") return Number.isSafeInteger(value)
    ? { integerValue: String(value) }
    : { doubleValue: Number.isFinite(value) ? value : String(value) };
  if (typeof value === "bigint") return { integerValue: String(value) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { bytesValue: Buffer.from(value).toString("base64") };
  if (value && typeof value.toDate === "function" && Number.isFinite(value.seconds)) {
    return { timestampValue: new Date(value.seconds * 1000).toISOString() };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(restValue) } };
  if (value && typeof value.latitude === "number" && value.constructor?.name === "GeoPoint") {
    return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } };
  }
  if (value && typeof value.path === "string" && value.firestore?.projectId) {
    return { referenceValue: `projects/${PROJECT}/databases/(default)/documents/${value.path}` };
  }
  if (value && typeof value === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restValue(item)])) } };
  }
  throw new Error("Valeur synthétique Streaming v2 non encodable.");
}

async function streamingArchiveBytes(state, { large = false } = {}) {
  const collections = structuredClone(state);
  if (large) {
    for (const person of collections.people) {
      person.syntheticPayload = randomBytes(230_000).toString("base64");
    }
  }
  const input = archiveInput(collections);
  input.assetBytes.set("embedded:doc", ORIGINAL_BYTES);
  const manifest = await createBackupArchiveManifest(input);
  const zip = new JSZip();
  addBackupEntriesToZip(zip, manifest);
  const validated = await validateArchiveBytes(Buffer.from(await zip.generateAsync({ type: "uint8array" })));
  const records = buildRestorePhases(validated).flatMap(phase => phase.records);
  const grouped = new Map([...BACKUP_COLLECTION_NAMES, "documentChunks"].map(name => [name, []]));
  for (const row of records) grouped.get(row.collection)?.push(row);
  for (const document of grouped.get("documents") || []) {
    if (document.data.storageMode !== "firestore-chunks") continue;
    const asset = manifest.manifest.assets.find(item =>
      item.documentId === document.id && item.state === "present" && input.assetBytes.has(item.resourceRef)
    );
    if (!asset) continue;
    const bytes = Buffer.from(input.assetBytes.get(asset.resourceRef));
    for (let index = 0; index < document.data.chunkCount; index++) {
      grouped.get("documentChunks").push({
        id: documentChunkId(document.id, document.data.chunkVersion, index),
        data: {
          documentId: document.id,
          version: document.data.chunkVersion,
          index,
          data: bytes.subarray(index * FILE_CHUNK_BYTES, Math.min(bytes.length, (index + 1) * FILE_CHUNK_BYTES))
        }
      });
    }
  }
  for (const rows of grouped.values()) rows.sort((a, b) => a.id.localeCompare(b.id));
  const root = `projects/${PROJECT}/databases/(default)/documents`;
  const api = {
    collectionIds: async parent => parent === root ? { collectionIds: [...grouped.keys()] } : { collectionIds: [] },
    documents: async (parent, collection, token, pageSize) => {
      if (parent !== root) return { documents: [] };
      const rows = grouped.get(collection) || [];
      const offset = token ? Number(token) : 0;
      return {
        documents: rows.slice(offset, offset + pageSize).map(row => ({
          name: `${root}/${collection}/${row.id}`,
          createTime: "2026-01-01T00:00:00.123456Z",
          updateTime: "2026-01-02T00:00:00.123456Z",
          fields: Object.fromEntries(Object.entries(row.data).map(([key, value]) => [key, restValue(value)]))
        })),
        ...(offset + pageSize < rows.length ? { nextPageToken: String(offset + pageSize) } : {})
      };
    }
  };
  const file = join(tempDirectory, `synthetic-${randomUUID()}.v96s`);
  const capture = await writeCapture(api, root, file, "secret-synthetique-c3b3-local-only", {
    pageSize: 25, minSystemFreeBytes: 1
  });
  publishEncryptedTemp(capture.temp, file);
  return { file, bytes: readFileSync(file) };
}

async function clearCorpus(states) {
  for (const state of states) {
    for (const collection of BACKUP_COLLECTION_NAMES) {
      for (const row of state[collection] || []) await db.doc(`${collection}/${row.id}`).delete().catch(() => {});
    }
  }
  const chunks = await db.collection("documentChunks").where("documentId", "==", "doc").get().catch(() => null);
  await Promise.all((chunks?.docs || []).map(item => item.ref.delete()));
}

test("C3b.3 — parcours réel navigateur V6/Streaming v2, sélectif/complet, sur les émulateurs locaux", async t => {
  assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", new RegExp(`^${HOST}:8080$`));
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, `${HOST}:9099`);
  assert.ok(process.env.FUNCTIONS_EMULATOR === "true" || process.env.FUNCTIONS_EMULATOR === undefined,
    "la callable est exercée uniquement via l’émulateur Functions");

  for (const state of [ETAT_A, ETAT_B]) {
    const recordsByCollection = archiveInput(state).collections;
    for (const [collection, records] of Object.entries(recordsByCollection)) {
      for (const record of records) {
        assert.equal((await db.doc(`${collection}/${record.id}`).get()).exists, false,
          `fixture synthétique déjà présente : ${collection}/${record.id}`);
      }
    }
  }
  assert.equal((await db.doc("settings/maintenance").get()).exists, false, "aucun gel préexistant");
  assert.equal((await db.doc("settings/access").get()).exists, false, "aucun accès préexistant");
  assert.equal((await db.collection("documentChunks").where("documentId", "==", "doc").get()).empty, true,
    "aucun fragment synthétique préexistant");
  fixtureOwned = true;

  const user = await adminAuth.createUser({ email, password, emailVerified: true });
  uid = user.uid;
  await db.doc(`users/${uid}`).create({ status: "approved", role: "admin", displayName: "Opératrice synthétique" });
  await db.doc("settings/access").create({ primaryAdminUid: uid });
  const fileBytes = await archiveBytes();
  const validated = await validateArchiveBytes(fileBytes);
  const phases = buildRestorePhases(validated);
  const expectedPaths = phases.flatMap(phase => phase.records.map(row => `${row.collection}/${row.id}`));
  const tempRoot = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "Temp", "opencode")
    : join(tmpdir(), "opencode");
  await mkdir(tempRoot, { recursive: true });
  tempDirectory = await mkdtemp(join(tempRoot, "r76-c3b3-browser-"));

  const server = await startStaticServer();
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    await server.close();
    await t.skip(`Chromium indisponible : ${error.message}`);
    return;
  }
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  let holdNextAppend = false;
  let failNextSelectivePreflight = true;
  let failNextUploadInspection = false;
  let loseNextSuccessfulSelectivePreflightResponse = false;
  let appendStartedResolve;
  let releaseAppendResolve;
  const appendStarted = new Promise(resolve => { appendStartedResolve = resolve; });
  const appendGate = new Promise(resolve => { releaseAppendResolve = resolve; });
  await context.route("**/*", async route => {
    const url = route.request().url();
    const rawBody = route.request().postData() || "";
    let body;
    try { body = route.request().postDataJSON(); } catch {}
    const action = body?.data?.action || body?.data?.data?.action || body?.action
      || rawBody.match(/"action"\s*:\s*"([^"]+)"/)?.[1];
    if (url.includes(":5001/") && route.request().method() === "POST") {
      process.stdout.write(`[émulateur callable POST] ${action || "action absente"}\n`);
    }
    if (failNextSelectivePreflight && action === "preflight-selective-upload") {
      try {
        body.data.expectedArchiveSha256 = "0".repeat(64);
        failNextSelectivePreflight = false;
        process.stdout.write("[banc] empreinte volontairement divergente sur la première analyse sélective\n");
        return route.continue({ postData: JSON.stringify(body) }).catch(() => {});
      } catch (error) {
        throw new Error(`Impossible de simuler le refus d’empreinte : ${error.message}`);
      }
    }
    if (failNextUploadInspection && action === "inspect-upload") {
      failNextUploadInspection = false;
      process.stdout.write("[banc] inspection temporairement indisponible (HTTP 429)\n");
      return route.fulfill({
        status: 429, contentType: "application/json",
        body: JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "temporary emulator contention" } })
      });
    }
    if (loseNextSuccessfulSelectivePreflightResponse && action === "preflight-selective-upload") {
      loseNextSuccessfulSelectivePreflightResponse = false;
      const response = await route.fetch();
      assert.equal(response.status(), 200, "le préflight synthétique doit préparer son plan avant la perte de réponse");
      process.stdout.write("[banc] réponse réussie perdue après 61 s d’attente simulée\n");
      await new Promise(resolve => setTimeout(resolve, 61_000));
      await response.dispose();
      return route.abort("failed").catch(() => {});
    }
    if (holdNextAppend && (action === "append-local-upload-chunk"
      || rawBody.includes('"append-local-upload-chunk"'))) {
      process.stdout.write("[banc] premier bloc Streaming intercepté\n");
      holdNextAppend = false;
      appendStartedResolve();
      return appendGate.then(() => route.continue()).catch(() => {});
    }
    if (isAllowedRequest(url, server.baseURL) && new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      const source = await response.text();
      return route.fulfill({
        response,
        body: `${source}
          window.__setRestoreWizardPageSize = size => { restoreWizardState.pageSize = size; };
          window.__restoreWizardCallForTest = payload => requestHistoricalRestore(payload);
          window.__getRestoreWizardState = () => ({
            phase: restoreWizardState.phase, view: restoreWizardState.view,
            pauseRequested: restoreWizardState.pauseRequested,
            cancelRequested: restoreWizardState.cancelRequested,
            transferId: restoreWizardState.transferId,
            fileSize: restoreWizardState.file?.size,
            offset: restoreWizardState.offset,
            operationId: restoreWizardState.operation?.operationId,
            operationMode: restoreWizardState.operation?.mode,
            operationFormat: restoreWizardState.operation?.format,
            analyzing: restoreWizardState.analyzing, mode: restoreWizardState.mode,
            format: restoreWizardState.format, hasFile: Boolean(restoreWizardState.file),
            passphraseLength: restoreWizardState.passphrase?.length || 0,
            preflightRecoveryState: restoreWizardState.preflightRecoveryState || null
          });
        `
      });
    }
    if (isAllowedRequest(url, server.baseURL)) return route.continue().catch(() => {});
    try {
      const parsed = new URL(url);
      if (["127.0.0.1", "localhost"].includes(parsed.hostname)
        && ["8080", "9099", "5001", "9199"].includes(parsed.port)) {
        return route.continue().catch(() => {});
      }
    } catch {}
    if (blockedServiceFor(url)) return route.abort("blockedbyclient").catch(() => {});
    return route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const browserErrors = [];
  const networkDiagnostics = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  const actionForRequest = request => {
    try {
      const body = request.postDataJSON();
      return body?.data?.action || body?.data?.data?.action || body?.action
        || request.postData()?.match(/"action"\s*:\s*"([^"]+)"/)?.[1] || "action absente";
    } catch { return "action absente"; }
  };
  page.on("requestfailed", request => networkDiagnostics.push(
    `requestfailed ${request.method()} ${request.url()} action=${actionForRequest(request)} :: ${request.failure()?.errorText || "unknown"}`
  ));
  page.on("response", response => {
    if (response.status() >= 400) networkDiagnostics.push(
      `HTTP ${response.status()} ${response.request().method()} ${response.url()} action=${actionForRequest(response.request())}`
    );
  });
  try {
    await mkdir(join(ROOT, "maintenance-recette", "r76-d", "captures"), { recursive: true });
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.locator("#loginEmail").fill(email);
    await page.locator("#loginPassword").fill(password);
    await page.locator("#loginBtn").click();
    try {
      await page.waitForFunction(() => document.getElementById("authScreen").hidden, null, { timeout: 30000 });
    } catch (error) {
      throw new Error(`Connexion navigateur non établie; authError=${await page.locator("#authError").innerText().catch(() => "")}; erreurs=${browserErrors.join(" | ")}; ${error.message}`);
    }
    if (process.env.R76_STREAMING_ONLY === "true") {
      const stream = await streamingArchiveBytes(ETAT_A, { large: true });
      await page.locator("#accountMenuBtn").click();
      await page.locator("#dataBtn").click();
      await page.locator("#importFile").setInputFiles({
        name: "corpus-a-synthetique-streaming.zip",
        mimeType: "application/octet-stream", buffer: stream.bytes
      });
      await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
      await page.evaluate(() => document.getElementById("restoreWizardDialog")
        .getAnimations().forEach(animation => animation.finish()));
      await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
      await page.locator('#restoreWizardBody input[name="restoreWizardMode"][value="selective"]').check();
      holdNextAppend = true;
      await page.locator("#restoreWizardPrimaryBtn").click();
      try {
        await Promise.race([
          appendStarted,
          new Promise((_, reject) => setTimeout(() => reject(new Error("aucun append capturé sous 30 s")), 30000))
        ]);
      } catch (error) {
        const state = await page.evaluate(() => window.__getRestoreWizardState?.()).catch(() => null);
        throw new Error(`${error.message}; state=${JSON.stringify(state)}; navigateur=${JSON.stringify({
          title: await page.locator("#restoreWizardTitle").innerText().catch(() => ""),
          body: await page.locator("#restoreWizardBody").innerText().catch(() => "")
        })}; pageErrors=${browserErrors.join(" | ")}; réseau=${networkDiagnostics.join(" | ")}`);
      } finally {
        releaseAppendResolve();
      }
      process.stdout.write("[banc] premier append Streaming v2 atteint en parcours isolé\n");
      return;
    }
    const interruptedUpload = await page.evaluate(async () => {
      const operation = await window.__restoreWizardCallForTest({ action: "start-upload" });
      const inspected = await window.__restoreWizardCallForTest({
        action: "inspect-upload", operationId: operation.operationId
      });
      return { operationId: operation.operationId, ...inspected };
    });
    assert.equal(interruptedUpload.state, "incomplete",
      "un transfert commencé sans objet complet n’est pas annoncé comme réutilisable");
    const unknownInspection = await page.evaluate(async () => {
      try {
        await window.__restoreWizardCallForTest({
          action: "inspect-upload", operationId: "00000000-0000-4000-8000-000000000001"
        });
        return null;
      } catch (error) {
        return { code: error.code, referenceId: error.restoreReferenceId };
      }
    });
    assert.equal(unknownInspection.code, "functions/not-found",
      "une opération inconnue reste un refus serveur, pas une reprise");
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").setInputFiles({
      name: "archive-invalide.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("contenu synthétique invalide")
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
    assert.equal(await page.locator("#restoreWizardTitle").innerText(), "Impossible de lire cette archive");
    assert.match(await page.locator("#restoreWizardFootnote").innerText(), /Échec avant préparation/);
    for (const path of expectedPaths) assert.equal((await db.doc(path).get()).exists, false,
      `un format invalide ne doit produire aucune écriture : ${path}`);
    await page.locator("#restoreWizardCancelBtn").click();
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").setInputFiles({
      name: "corpus-a-synthetique.bin",
      mimeType: "application/zip",
      buffer: Buffer.from(fileBytes)
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open, null, { timeout: 15000 });
    await page.evaluate(() => {
      document.getElementById("restoreWizardDialog").getAnimations().forEach(animation => animation.finish());
    });
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-selection-1280x900.png")
    });
    assert.match(await page.locator("#restoreWizardBody").innerText(), /V6 · archive ZIP/);
    assert.equal(await page.locator("#restoreWizardBody #restoreWizardReplaceBtn").count(), 1,
      "une seule archive est affichée et peut être remplacée");
    assert.equal(await page.locator("#restoreWizardPassphrase").count(), 0, "V6 ne demande aucun mot de passe");
    // Le corpus synthétique est plus petit que la page de production; réduire
    // le lot pour exercer les deux appels réels de pagination sans simuler le serveur.
    await page.evaluate(() => window.__setRestoreWizardPageSize(5));
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle")?.textContent === "Analyse interrompue",
      null, { timeout: 60000 }
    );
    const failedPreflightText = await page.locator("#restoreWizardBody").innerText();
    assert.match(failedPreflightText, /contrôles d’intégrité/i,
      "l’échec callable de préflight expose une catégorie compréhensible");
    assert.match(failedPreflightText, /Référence : [0-9a-f-]{36}/i,
      "la référence callable est affichée sans donnée métier");
    assert.match(failedPreflightText, /serveur confirme que l’archive est reçue/i,
      "l’état Storage réel autorise explicitement la reprise de l’analyse");
    for (const path of expectedPaths) assert.equal((await db.doc(path).get()).exists, false,
      `un préflight V6 refusé ne doit produire aucune écriture métier : ${path}`);
    for (const collectionName of [...BACKUP_COLLECTION_NAMES, "documentChunks"]) {
      assert.equal((await db.collection(collectionName).limit(1).get()).empty, true,
        `un préflight V6 refusé ne doit écrire aucune collection métier : ${collectionName}`);
    }
    assert.equal((await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).limit(1).get()).empty, true,
    "un échec avant préparation ne crée pas de journal sélectif");
    failNextUploadInspection = true;
    loseNextSuccessfulSelectivePreflightResponse = true;
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent.includes("éléments à récupérer"),
      null, { timeout: 100000 }
    );
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-plan-1280x900.png")
    });
    const v6PlanText = await page.locator("#restoreWizardBody").innerText();
    assert.match(v6PlanText, /Archive transmise/);
    assert.match(v6PlanText, /Contenu après décompression/);
    assert.match(v6PlanText, /Limite du parcours/);
    await page.locator("#restoreWizardNextPageBtn").click();
    await page.waitForFunction(
      () => document.querySelector(".restore-wizard-actions .profile-help")?.textContent.includes("6 à"),
      null, { timeout: 15000 }
    );
    await page.locator("#restoreWizardPreviousPageBtn").click();
    await page.waitForFunction(
      () => document.querySelector(".restore-wizard-actions .profile-help")?.textContent.includes("1 à"),
      null, { timeout: 15000 }
    );
    assert.equal(await page.locator("#restoreWizardConfirmCheck").isChecked(), false,
      "la confirmation métier reste décochée");
    assert.equal(await page.locator("#restoreWizardPrimaryBtn").isDisabled(), true);
    const preparedJournals = await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).limit(1).get();
    assert.equal(preparedJournals.empty, false,
      "le préflight réussi persiste le journal de préparation avant la confirmation");
    selectiveOperationId = preparedJournals.docs[0].id;
    assert.equal(preparedJournals.docs[0].data().status, "prepared");
    assert.equal((await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).get()).size, 1,
    "la réponse perdue après 61 s récupère le journal existant sans en dupliquer la préparation");
    assert.equal((await db.collection("backupRestoreOperations")
      .where("operatorUid", "==", uid).get()).size, 2,
    "la reprise du plan n’a créé aucun nouveau transfert");
    for (const path of expectedPaths) assert.equal((await db.doc(path).get()).exists, false,
      `aucune écriture avant confirmation : ${path}`);
    for (const collectionName of [...BACKUP_COLLECTION_NAMES, "documentChunks"]) {
      assert.equal((await db.collection(collectionName).limit(1).get()).empty, true,
        `aucune écriture métier après préflight et avant confirmation : ${collectionName}`);
    }
    if (process.env.R76_RECOVERY_ONLY === "true") {
      process.stdout.write("[banc] qualification REC-19/20 terminée avant toute confirmation de restauration\n");
      return;
    }

    const reversiblePlanChoice = page.locator("[data-plan-item]").nth(4);
    await reversiblePlanChoice.click();
    await page.waitForFunction(() => document.getElementById("restoreWizardConfirmCheck")?.checked === false);
    await page.waitForFunction(() => {
      const input = document.querySelectorAll("[data-plan-item]")[4];
      return input?.checked === false && !input.disabled;
    });
    await page.locator("[data-plan-item]").nth(4).click();
    await page.waitForFunction(() => {
      const input = document.querySelectorAll("[data-plan-item]")[4];
      return input?.checked === true && !input.disabled;
    });
    assert.equal(await page.locator("#restoreWizardPrimaryBtn").isDisabled(), true,
      "la décision serveur réversible invalide la confirmation après recalcul");

    await page.locator("#restoreWizardConfirmCheck").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Résultat vérifié",
      null, { timeout: 60000 }
    );
    selectiveOperationId = (await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).limit(1).get()).docs[0]?.id || "";
    assert.ok(selectiveOperationId, "journal sélectif émis par l’API réelle");
    const journal = (await db.doc(`selectiveRestoreJournals/${selectiveOperationId}`).get()).data();
    transferOperationId = journal.storageSourceOperationId;
    assert.equal(journal.status, "verified", "le succès n’apparaît qu’après la vérification serveur");
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-resultat-verifie-1280x900.png")
    });

    await page.locator("#restoreWizardReleaseCheckBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation",
      null, { timeout: 15000 }
    );
    assert.equal(await page.locator("#restoreWizardReleaseConfirm").isChecked(), false,
      "la réactivation exige une décision distincte");
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-reactivation-manuelle-1280x900.png")
    });
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée",
      null, { timeout: 30000 }
    );
    assert.equal((await db.doc("settings/maintenance").get()).exists, false,
      "le gel n’est levé qu’après la demande explicite");

    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => !document.getElementById("restoreWizardDialog").open);
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").evaluate(element => { element.value = ""; });
    await page.locator("#importFile").setInputFiles({
      name: "corpus-a-synthetique-complet.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(fileBytes)
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
    await page.evaluate(() => document.getElementById("restoreWizardDialog").getAnimations().forEach(animation => animation.finish()));
    await page.locator(".restore-wizard-mode").filter({ hasText: "Complet" }).click();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent.includes("restauration complète"),
      null, { timeout: 60000 }
    );
    assert.match(await page.locator("#restoreWizardBody").innerText(), /comparaison de destination/);
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-complet-plan-1280x900.png")
    });
    assert.equal(await page.locator("#restoreWizardConfirmCheck").isChecked(), false);
    await page.locator("#restoreWizardConfirmCheck").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Résultat vérifié",
      null, { timeout: 60000 }
    );
    const fullOperations = await db.collection("backupRestoreOperations")
      .where("operatorUid", "==", uid).get();
    const fullOperation = fullOperations.docs.find(item => item.data().status === "succeeded");
    fullOperationId = fullOperation?.id || "";
    assert.ok(fullOperationId, "opération complète V6 vérifiée");
    assert.equal(Number(fullOperation.data().createdCount) || 0, 0,
      "la restauration complète d’une destination déjà identique n’écrit aucun doublon");
    assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada",
      "la comparaison complète ne remplace pas la destination existante");
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-v6-complet-verifie-1280x900.png")
    });
    await page.locator("#restoreWizardReleaseCheckBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation"
    );
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée"
    );
    assert.equal((await db.doc("settings/maintenance").get()).exists, false);

    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => !document.getElementById("restoreWizardDialog").open);
    await clearCorpus([ETAT_A, ETAT_B]);
    for (const path of expectedPaths) {
      assert.equal((await db.doc(path).get()).exists, false,
        `la destination synthétique est vide avant reconstruction : ${path}`);
    }
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").evaluate(element => { element.value = ""; });
    await page.locator("#importFile").setInputFiles({
      name: "corpus-a-reconstruction-v6-synthetique.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(fileBytes)
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
    await page.locator(".restore-wizard-mode").filter({ hasText: "Complet" }).click();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent.includes("restauration complète"),
      null, { timeout: 60000 }
    );
    assert.match(await page.locator("#restoreWizardBody").innerText(), /aucun élément existant ne sera écrasé/);
    assert.equal(await page.locator("#restoreWizardConfirmCheck").isChecked(), false);
    await page.locator("#restoreWizardConfirmCheck").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Résultat vérifié",
      null, { timeout: 60000 }
    );
    const emptyDestinationOperations = await db.collection("backupRestoreOperations")
      .where("operatorUid", "==", uid).get();
    const emptyDestinationFull = emptyDestinationOperations.docs.find(item =>
      item.data().status === "succeeded" && Number(item.data().createdCount) >= expectedPaths.length
    );
    emptyDestinationFullOperationId = emptyDestinationFull?.id || "";
    assert.ok(emptyDestinationFullOperationId,
      "restauration complète V6 crée le corpus dans une destination qui était vide");
    for (const path of expectedPaths) assert.equal((await db.doc(path).get()).exists, true,
      `reconstruction présente après écriture réelle : ${path}`);
    assert.equal((await db.doc("people/p1").get()).data().firstName, "Ada",
      "relecture indépendante de la personne synthétique reconstruite");
    assert.match(await page.locator("#restoreWizardBody").innerText(), /ont été relus indépendamment après écriture/);
    await page.waitForFunction(() => !document.getElementById("toast")?.classList.contains("show"));
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "v6-complet-destination-vide-1280x900.png")
    });
    await page.locator("#restoreWizardReleaseCheckBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation");
    assert.equal(await page.locator("#restoreWizardReleaseConfirm").isChecked(), false);
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée");
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => !document.getElementById("restoreWizardDialog").open);
    await clearCorpus([ETAT_A, ETAT_B]);
    assert.equal(
      await page.evaluate(() => window.__getRestoreWizardState?.().pauseRequested),
      false,
      "la fermeture d’un dialogue V6 ne doit pas laisser de pause Streaming en attente"
    );

    // Streaming v2 sélectif : transfert multi-blocs réellement interrompu puis repris.
    const streamA = await streamingArchiveBytes(ETAT_A, { large: true });
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").setInputFiles({
      name: "corpus-a-synthetique.zip", mimeType: "application/octet-stream", buffer: streamA.bytes
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
    await page.evaluate(() => document.getElementById("restoreWizardDialog").getAnimations().forEach(animation => animation.finish()));
    assert.match(await page.locator("#restoreWizardBody").innerText(), /Streaming v2/);
    assert.equal(
      await page.evaluate(() => window.__getRestoreWizardState?.().preflightRecoveryState),
      null,
      "un état de récupération V6 précédent ne bloque pas une nouvelle archive Streaming"
    );
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-streaming-selection-1280x900.png")
    });
    await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
    await page.locator('#restoreWizardBody input[name="restoreWizardMode"][value="selective"]').check();
    holdNextAppend = true;
    const stateBeforeStreamingPrimary = await page.evaluate(() => window.__getRestoreWizardState?.());
    await page.locator("#restoreWizardPrimaryBtn").click();
    let appendTimeout;
    try {
      await Promise.race([
        appendStarted,
        new Promise((_, reject) => {
          appendTimeout = setTimeout(() => reject(new Error(
            `Aucun appel append-local-upload-chunk intercepté sous 30 s; erreurs=${browserErrors.join(" | ")}; réseau=${networkDiagnostics.join(" | ")}`
          )), 30000);
        })
      ]);
    } catch (error) {
      const state = await page.evaluate(() => ({
        title: document.getElementById("restoreWizardTitle")?.textContent,
        body: document.getElementById("restoreWizardBody")?.innerText,
        state: window.__getRestoreWizardState?.()
      })).catch(() => ({}));
      throw new Error(`${error.message}; avantClic=${JSON.stringify(stateBeforeStreamingPrimary)}; navigateur=${JSON.stringify(state)}; pageErrors=${browserErrors.join(" | ")}; réseau=${networkDiagnostics.join(" | ")}`);
    } finally {
      clearTimeout(appendTimeout);
    }
    await page.locator("#restoreWizardPauseTransferBtn").click();
    releaseAppendResolve();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Transfert mis en pause",
      null, { timeout: 30000 }
    );
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-streaming-pause-1280x900.png")
    });
    assert.equal(await page.locator("#restoreWizardPassphrase").inputValue(), "",
      "la phrase est effacée à l’interruption");
    const savedTransfer = JSON.parse(await page.evaluate(() => sessionStorage.getItem("restoreLocalTransfer")));
    assert.ok(savedTransfer?.transferId, "point de reprise du transfert temporaire conservé");
    streamingTransferIds.push(savedTransfer.transferId);
    assert.ok((await db.doc(`restoreLocalTransfers/${savedTransfer.transferId}`).get()).data().receivedBytes > 0,
      "au moins un bloc confirmé par l’émulateur");
    await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
    await page.locator("#restoreWizardPrimaryBtn").click();
    try {
      await page.waitForFunction(
        () => document.getElementById("restoreWizardTitle").textContent.includes("éléments à récupérer"),
        null, { timeout: 60000 }
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        title: document.getElementById("restoreWizardTitle")?.textContent,
        body: document.getElementById("restoreWizardBody")?.innerText,
        state: window.__getRestoreWizardState?.(),
        savedTransfer: sessionStorage.getItem("restoreLocalTransfer")
      })).catch(() => ({}));
      throw new Error(`Le plan sélectif Streaming n’est pas affiché après reprise; navigateur=${JSON.stringify(state)}; erreurs=${browserErrors.join(" | ")}; ${error.message}`);
    }
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-streaming-plan-1280x900.png")
    });
    const streamingPlanText = await page.locator("#restoreWizardBody").innerText();
    assert.match(streamingPlanText, /Archive transmise/);
    assert.match(streamingPlanText, /Contenu après décompression/);
    assert.match(streamingPlanText, /Limite du parcours/);
    assert.equal(await page.locator("#restoreWizardPassphrase").inputValue(), "",
      "la phrase n’est pas conservée après prévalidation");
    assert.equal(await page.evaluate(() => JSON.stringify(sessionStorage).includes("secret-synthetique")), false,
      "la phrase n’est pas persistée en session");
    const streamingPlanState = await page.evaluate(() => window.__getRestoreWizardState?.());
    assert.ok(streamingPlanState?.operationId, `le plan Streaming n’est pas lié à son opération : ${JSON.stringify(streamingPlanState)}`);
    assert.equal(streamingPlanState.operationMode, "selective");
    assert.equal(streamingPlanState.operationFormat, "V96STRM2");
    await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
    await page.locator("#restoreWizardConfirmCheck").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    try {
      await page.waitForFunction(
        () => document.getElementById("restoreWizardTitle").textContent === "Résultat vérifié",
        null, { timeout: 60000 }
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        title: document.getElementById("restoreWizardTitle")?.textContent,
        body: document.getElementById("restoreWizardBody")?.innerText,
        primaryDisabled: document.getElementById("restoreWizardPrimaryBtn")?.disabled,
        checked: document.getElementById("restoreWizardConfirmCheck")?.checked,
        state: window.__getRestoreWizardState?.()
      })).catch(() => ({}));
      throw new Error(`L’exécution sélective Streaming ne se vérifie pas; navigateur=${JSON.stringify(state)}; erreurs=${browserErrors.join(" | ")}; ${error.message}`);
    }
    await page.screenshot({
      path: join(ROOT, "maintenance-recette", "r76-d", "captures", "parcours-streaming-complet-resultat-1280x900.png")
    });
    const selectiveJournals = await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).get();
    streamingSelectiveOperationId = selectiveJournals.docs.find(item =>
      item.data().status === "verified" && item.data().archiveFormat === "V96STRM2")?.id || "";
    assert.ok(streamingSelectiveOperationId, "Streaming v2 sélectif vérifié après exécution réelle");
    await page.locator("#restoreWizardReleaseCheckBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation");
    assert.equal(await page.locator("#restoreWizardReleaseConfirm").isChecked(), false);
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée");
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => !document.getElementById("restoreWizardDialog").open);
    await clearCorpus([ETAT_A, ETAT_B]);

    // Streaming v2 complet sur le corpus B.
    const streamB = await streamingArchiveBytes(ETAT_B);
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#importFile").setInputFiles({
      name: "corpus-b-synthetique.zip", mimeType: "application/octet-stream", buffer: streamB.bytes
    });
    await page.waitForFunction(() => document.getElementById("restoreWizardDialog").open);
    await page.evaluate(() => document.getElementById("restoreWizardDialog").getAnimations().forEach(animation => animation.finish()));
    await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
    await page.locator(".restore-wizard-mode").filter({ hasText: "Complet" }).click();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent.includes("restauration complète"),
      null, { timeout: 60000 }
    );
    await page.locator("#restoreWizardPassphrase").fill("secret-synthetique-c3b3-local-only");
    await page.locator("#restoreWizardConfirmCheck").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(
      () => document.getElementById("restoreWizardTitle").textContent === "Résultat vérifié",
      null, { timeout: 60000 }
    );
    const operations = await db.collection("backupRestoreOperations").where("operatorUid", "==", uid).get();
    streamingFullOperationId = operations.docs.find(item =>
      item.data().status === "succeeded" && item.data().archiveFormat === "V96STRM2")?.id || "";
    assert.ok(streamingFullOperationId, "Streaming v2 complet vérifié sur le corpus B");
    await page.locator("#restoreWizardReleaseCheckBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation");
    assert.equal(await page.locator("#restoreWizardReleaseConfirm").isChecked(), false);
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test.after(async () => {
  if (fixtureOwned) {
    await clearCorpus([ETAT_A, ETAT_B]);
    if (selectiveOperationId) {
      await db.doc(`selectiveRestoreJournals/${selectiveOperationId}`).delete().catch(() => {});
    }
    for (const operationId of [
      transferOperationId, fullOperationId, emptyDestinationFullOperationId, streamingSelectiveOperationId, streamingFullOperationId
    ].filter(Boolean)) {
      await db.doc(`backupRestoreOperations/${operationId}`).delete().catch(() => {});
      await bucket.file(`backupRestore/${uid}/${operationId}/archive.zip`)
        .delete({ ignoreNotFound: true }).catch(() => {});
    }
    const ownedJournals = await db.collection("selectiveRestoreJournals")
      .where("operatorUid", "==", uid).get().catch(() => null);
    await Promise.all((ownedJournals?.docs || []).map(item => item.ref.delete()));
    const ownedOperations = await db.collection("backupRestoreOperations")
      .where("operatorUid", "==", uid).get().catch(() => null);
    for (const item of ownedOperations?.docs || []) {
      await item.ref.delete().catch(() => {});
      await bucket.file(`backupRestore/${uid}/${item.id}/archive.zip`)
        .delete({ ignoreNotFound: true }).catch(() => {});
    }
    const access = await db.doc("settings/access").get().catch(() => null);
    if (access?.exists && access.data().primaryAdminUid === uid) await access.ref.delete().catch(() => {});
    await db.doc("settings/maintenance").delete().catch(() => {});
    const { removeLocalUpload } = await import("../functions/src/restore-local-upload.js");
    const transfers = await db.collection("restoreLocalTransfers")
      .where("operatorUid", "==", uid).get().catch(() => null);
    for (const transfer of transfers?.docs || []) {
      await removeLocalUpload(db, {
        transferId: transfer.id, operator: { uid, email }, allowBound: true
      }).catch(() => {});
    }
  }
  if (uid) {
    await db.doc(`users/${uid}`).delete().catch(() => {});
    await adminAuth.deleteUser(uid).catch(() => {});
  }
  await deleteAdmin(adminApp).catch(() => {});
  if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true }).catch(() => {});
});
