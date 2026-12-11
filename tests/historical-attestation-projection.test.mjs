import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, ROOT, startStaticServer } from "./helpers.mjs";

const appRoot = resolve(process.env.HISTORICAL_PROJECTION_ROOT || ROOT);

const hooks = `
window.__historicalProjection = {
  show(view = "genealogy") { $("authScreen").hidden = true; $("topbar").hidden = false; setView(view); },
  seed() {
    const documentItem = { id: "hist-doc", title: "Registre ancien", type: "Acte", fileName: "registre.pdf", mimeType: "application/pdf", personIds: [] };
    const personItem = {
      id: "hist-person", firstName: "Ada", lastName: "Test", birthDate: "1890", deathDate: "",
      birthAttestations: [
        { id: "covered", documentIds: ["hist-doc"], proofIds: ["modern-proof"] },
        { id: "archived-link", documentIds: ["hist-doc"], proofIds: ["old-proof"] },
        { id: "first", date: { type: "year", year: 1 }, documentIds: ["hist-doc"], comment: "Attestation distincte A" },
        { id: "second", documentIds: ["hist-doc"], comment: "Attestation distincte B" }
      ],
      deathAttestations: [], residences: [], professions: [],
      lifeEvents: [{
        id: "hist-military", kind: "military", dateInfo: { type: "year", year: 1914 },
        attestations: [{
          id: "military-attestation", date: { type: "year", year: 1914 },
          documentIds: ["hist-doc"], comment: "Attestation de service militaire"
        }]
      }],
      partnerIds: [], childIds: [], inTree: true
    };
    people = [personItem];
    families = [];
    documents = [documentItem];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [
        { id: "modern-proof", data: {
          id: "modern-proof", factId: "birth-fact", factType: "birth", personIds: ["hist-person"],
          documentId: "hist-doc", relation: "supports", technicalStatus: "active", sourceValue: "1890"
        } },
        { id: "old-proof", data: {
          id: "old-proof", factId: "old-birth-fact", factType: "birth", personIds: ["hist-person"],
          documentId: "hist-doc", relation: "supports", technicalStatus: "historical", sourceValue: "1888"
        } }
      ],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: [], genealogyAssertionRevisions: [], genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: [], documentPersonMentions: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set([
      "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
      "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
      "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions",
      "genealogyEvents", "genealogyNotifications"
    ]);
    genealogyCollectionErrors = new Map();
    currentUserProfile = { role: "member", status: "approved" };
    return personItem;
  },
  renderPerson() {
    const item = people[0];
    renderPersonPage(item, { kind: "view", view: "directory" });
    return $("personPageContent").innerText;
  },
  renderDocument() {
    renderUnifiedDocumentDetails(documents[0]);
    $("viewerDocumentDetails").hidden = false;
    $("documentDetailView").hidden = false;
    return $("viewerDocumentDetailsContent").innerText;
  },
  renderResearch() {
    const panel = document.createElement("div");
    renderResearchProofs(panel, "");
    $("genealogyView").append(panel);
    return {
      text: panel.innerText, count: $("genealogyStatus").textContent, html: panel.innerHTML,
      sourceRows: genealogyLegacyAttestations(people, families).map(row => row.key),
      filters: { ...researchProofFilters }
    };
  },
  syncHeader() {
    syncResearchHeader();
    return document.querySelector('[data-research-count="proofs"]')?.textContent || "";
  },
  setFilters(filters) { Object.assign(researchProofFilters, filters); },
  legacyKey(id) {
    return genealogyLegacyAttestations(people, families).find(row => row.attestation.id === id)?.key || "";
  },
  openLegacy(key) { openPersonLegacyAttestation(key); },
  state() {
    return {
      detailVisible: !$("proofDetailView").hidden,
      detailTitle: $("proofPageTitle").textContent,
      detailText: $("proofPageContent").innerText,
      actionCount: $("proofPageActionsMenu").querySelectorAll("[data-genealogy-item-action]").length,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth
    };
  }
};`;

async function fixture(t) {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return null; }
  const server = await startStaticServer(appRoot);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const diagnostics = { pageErrors: [], failedRequests: [], failedResponses: [], consoleErrors: [] };
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (appRoot !== ROOT && new URL(url).pathname.endsWith("/js/firebase-environment.js")) {
      return route.fulfill({
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: await readFile(new URL("../js/firebase-environment.js", import.meta.url), "utf8")
      });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("pageerror", error => diagnostics.pageErrors.push(error.message));
  page.on("requestfailed", request => diagnostics.failedRequests.push(`${request.url()}: ${request.failure()?.errorText || "échec"}`));
  page.on("response", response => {
    if (response.status() >= 400) diagnostics.failedResponses.push(`${response.status()} ${response.url()}`);
  });
  page.on("console", message => {
    if (message.type() === "error") diagnostics.consoleErrors.push(message.text());
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__historicalProjection === "object");
  } catch (error) {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    throw new Error(`${error.message}\nDiagnostic navigateur: ${JSON.stringify(diagnostics)}`);
  }
  await page.evaluate(() => { window.__historicalProjection.show(); window.__historicalProjection.seed(); });
  return { page, context, browser, server };
}

test("restitution historique Personne, Document, Recherches et accès au détail", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    const personText = await page.evaluate(() => window.__historicalProjection.renderPerson());
    assert.match(personText, /Justificatifs/);
    const personCard = page.locator('#personPageResearch [data-legacy-attestation$="::first"]');
    assert.ok(await personCard.locator(".person-detail-research-information").count(),
      "Personne réutilise la capsule compacte commune");
    assert.ok(await personCard.locator(".person-detail-research-chevron").count(),
      "l’accès au détail conserve le chevron commun");
    assert.match(await personCard.innerText(), /: 1/);
    assert.doesNotMatch(await personCard.innerText(), /janvier/i,
      "une année historique structurée reste une année, sans jour fabriqué");
    const documentText = await page.evaluate(() => window.__historicalProjection.renderDocument());
    assert.match(documentText, /Justificatifs/);
    const documentCard = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::first"]');
    assert.ok(await documentCard.locator(".person-detail-research-information").count(),
      "Document réutilise la capsule compacte commune");
    assert.ok(await documentCard.locator(".person-detail-research-chevron").count());
    const research = await page.evaluate(() => window.__historicalProjection.renderResearch());
    assert.equal(research.count, "5 justificatifs");
    assert.equal(await page.evaluate(() => window.__historicalProjection.syncHeader()), "5",
      "le compteur inclut les preuves actives et les attestations historiques distinctes, sans les preuves archivées");
    const researchCard = page.locator('#genealogyView [data-legacy-attestation$="::first"]');
    assert.ok(await researchCard.locator(".person-detail-research-information").count());
    assert.ok(await researchCard.locator(".person-detail-research-chevron").count());
    assert.match(await researchCard.innerText(), /: 1/);
    assert.doesNotMatch(await researchCard.innerText(), /janvier/i);
    assert.equal((research.html.match(/data-legacy-attestation=/g) || []).length, 4,
      "une attestation liée seulement à une preuve archivée redevient consultable");
    const researchMilitary = page.locator('#genealogyView [data-legacy-attestation$=":military-attestation"]');
    assert.match(await researchMilitary.innerText(), /Service militaire\s*:\s*1914/);
    assert.doesNotMatch(research.html, /data-research-proof="old-proof"/);
    await page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::first"] [data-view-legacy-attestation]').click();
    const detail = await page.evaluate(() => window.__historicalProjection.state());
    assert.equal(detail.detailVisible, true);
    assert.match(detail.detailText, /Justificatif historique/);
    assert.match(detail.detailText, /Registre ancien/);
    assert.match(detail.detailText, /Attestation distincte/);
    assert.match(detail.detailText, /date attestée\s+1/i);
    assert.doesNotMatch(detail.detailText, /janvier/i,
      "la consultation détaillée conserve le type d’année historique");
    assert.equal(detail.actionCount, 0, "aucune action de modification/suppression sur l’attestation historique");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("coexistence moderne et historique sans fusion par document ou type de fait", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    const result = await page.evaluate(() => window.__historicalProjection.renderResearch());
    assert.equal(result.count, "5 justificatifs", "une preuve active + quatre attestations historiques distinctes");
    assert.equal((result.html.match(/data-legacy-attestation=/g) || []).length, 4);
    assert.equal((result.html.match(/data-research-proof="modern-proof"/g) || []).length, 1);
    assert.doesNotMatch(result.html, /data-legacy-attestation="person:hist-person:birthAttestations::covered"/);
    await page.evaluate(() => window.__historicalProjection.setFilters({ qualification: "supports" }));
    const qualified = await page.evaluate(() => window.__historicalProjection.renderResearch());
    assert.equal(qualified.count, "1 justificatif",
      "le filtre de qualification ne prête pas une qualification aux attestations historiques");
    assert.equal((qualified.html.match(/data-legacy-attestation=/g) || []).length, 0);
    await page.evaluate(() => window.__historicalProjection.setFilters({ qualification: "" }));
    await page.locator('#genealogyView [data-view-legacy-attestation]').first().click();
    const detail = await page.evaluate(() => window.__historicalProjection.state());
    assert.equal(detail.detailVisible, true, "un justificatif depuis Recherches ouvre la fiche de consultation");
    assert.equal(detail.actionCount, 0, "la consultation ne propose ni modification ni suppression");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("parcours document et recherche restent lisibles sur desktop et mobile", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.__historicalProjection.renderDocument());
      const card = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation]').first();
      assert.ok(await card.isVisible());
      assert.ok(await card.locator(".person-detail-research-information").count());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const touchHeight = await card.locator("button").evaluate(node => node.getBoundingClientRect().height);
      assert.ok(touchHeight >= 44, `cible tactile suffisante à ${width}px : ${touchHeight}`);
      const research = await page.evaluate(() => window.__historicalProjection.renderResearch());
      assert.equal(research.count, "5 justificatifs");
      assert.equal((research.html.match(/data-legacy-attestation=/g) || []).length, 4);
      const researchButton = page.locator('#genealogyView [data-view-legacy-attestation]').last();
      assert.ok(await researchButton.isVisible());
      assert.ok(await researchButton.evaluate(node => node.getBoundingClientRect().height >= 44));
    }
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
