import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { chromium } from "playwright";
import { isAllowedRequest, startStaticServer } from "./helpers.mjs";

// firebase-admin est une dépendance déclarée du paquet Functions, pas de la racine.
const requireFunctions = createRequire(new URL("../functions/package.json", import.meta.url));
const { initializeApp, deleteApp } = requireFunctions("firebase-admin/app");
const { getAuth } = requireFunctions("firebase-admin/auth");
const { getFirestore } = requireFunctions("firebase-admin/firestore");

const projectId = "demo-b3b-local";
const email = "r76-rec-connected@example.test";
const password = "Fictif-local-2026!";

test("réactivation connectée : verrou réel, refus après interruption et confirmation explicite", async () => {
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const admin = initializeApp({ projectId }, `r76-rec-connected-${randomUUID()}`);
  const db = getFirestore(admin);
  const auth = getAuth(admin);
  const operationId = randomUUID();
  const lockRef = db.doc("settings/maintenance");
  const accessRef = db.doc("settings/access");
  const browserErrors = [];
  const callableTrace = [];
  let user;
  let browser;
  let context;
  let server;
  try {
    assert.equal((await lockRef.get()).exists, false);
    assert.equal((await accessRef.get()).exists, false);
    user = await auth.createUser({ email, password, emailVerified: true });
    await db.doc(`users/${user.uid}`).create({ status: "approved", role: "admin", displayName: "Opératrice synthétique" });
    await accessRef.create({ primaryAdminUid: user.uid });
    server = await startStaticServer();
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
    await context.route("**/*", route => {
      const url = route.request().url();
      if (isAllowedRequest(url, server.baseURL)) return route.continue();
      const parsed = new URL(url);
      if (["127.0.0.1", "localhost"].includes(parsed.hostname)
        && ["8080", "9099", "5001", "9199"].includes(parsed.port)) return route.continue();
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    page.on("pageerror", error => browserErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error" || message.type() === "warning") browserErrors.push(message.text());
    });
    page.on("response", async response => {
      if (!response.url().includes(":5001/")) return;
      let body = "";
      try { body = (await response.text()).slice(0, 500); } catch {}
      callableTrace.push(`callable ${response.status()} ${body}`);
    });
    const waitForVisible = async locator => {
      try {
        await locator.waitFor({ state: "visible", timeout: 15000 });
      } catch (error) {
        throw new Error(`panneau non visible; diagnostics=${browserErrors.join(" | ") || "aucun"}; ${error.message}`);
      }
    };
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.locator("#loginEmail").fill(email);
    await page.locator("#loginPassword").fill(password);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen").hidden, null, { timeout: 30000 });
    const openData = async () => {
      await page.locator("#accountMenuBtn").click();
      await page.locator("#dataBtn").click();
    };
    await openData();
    assert.equal(await page.locator("#reopenActionSection").isVisible(), false);
    await page.locator('[data-close="dataDialog"]').click();

    const operationRef = db.collection("backupRestoreOperations").doc(operationId);
    await operationRef.create({
      operatorUid: user.uid, operatorEmail: email, status: "interrupted",
      restoredCount: 1, anomalies: []
    });
    await lockRef.create({
      kind: "backup-restore", operationId, state: "interrupted",
      expiresAt: null, leaseExpiresAt: null
    });
    await openData();
    await waitForVisible(page.locator("#reopenActionSection"));
    assert.match(await page.locator("#reopenActionMessage").innerText(), /reprise avant toute réactivation/);
    await page.locator("#releaseFreezeBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation");
    assert.equal(await page.locator("#restoreWizardReleaseConfirm").count(), 0);
    assert.equal((await lockRef.get()).exists, true, "une interruption avec écriture conserve le gel");
    await page.locator("#restoreWizardPrimaryBtn").click();

    // État synthétique de journal vérifié, sans prétendre avoir exécuté une restauration.
    await operationRef.update({ status: "succeeded" });
    await lockRef.update({ state: "verified" });
    await openData();
    await waitForVisible(page.locator("#reopenActionSection"));
    await page.locator("#releaseFreezeBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Statut de réactivation");
    assert.equal(await page.locator("#restoreWizardPrimaryBtn").isDisabled(), true);
    assert.equal((await lockRef.get()).exists, true);
    await page.locator("#restoreWizardBody summary").click();
    await page.locator("#restoreWizardReleaseReason").fill("Motif synthétique");
    await page.locator("#restoreWizardReleaseConfirm").check();
    await page.locator("#restoreWizardPrimaryBtn").click();
    await page.waitForFunction(() => document.getElementById("restoreWizardTitle").textContent === "Réactivation effectuée", null, { timeout: 30000 });
    assert.equal((await lockRef.get()).exists, false);
    assert.equal((await operationRef.get()).data().maintenanceRelease.reason, "Motif synthétique");
  } finally {
    await context?.close();
    await browser?.close();
    await server?.close();
    const lock = await lockRef.get().catch(() => null);
    if (lock?.exists && lock.data().operationId === operationId) await lockRef.delete();
    await db.collection("backupRestoreOperations").doc(operationId).delete().catch(() => {});
    if (user) {
      const access = await accessRef.get().catch(() => null);
      if (access?.exists && access.data().primaryAdminUid === user.uid) await accessRef.delete();
      await db.doc(`users/${user.uid}`).delete().catch(() => {});
      await auth.deleteUser(user.uid).catch(() => {});
    }
    await deleteApp(admin);
  }
  assert.deepEqual(browserErrors, [], "aucune erreur navigateur : " + browserErrors.join(" | "));
  assert.ok(callableTrace.some(entry => entry.includes('"status":"interrupted"') && entry.includes('"eligible":false')),
    "l'interruption avec écritures est refusée par le serveur réel");
  assert.ok(callableTrace.some(entry => entry.includes('"status":"released"')), "la réactivation réelle aboutit");
});
