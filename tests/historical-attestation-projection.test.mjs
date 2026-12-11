import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { ROOT, startStaticServer } from "./helpers.mjs";

const hooks = `
window.__historicalProjection = {
  show(view = "genealogy") { $("authScreen").hidden = true; $("topbar").hidden = false; setView(view); },
  seed() {
    const documentItem = { id: "hist-doc", title: "Registre ancien", type: "Acte", fileName: "registre.pdf", mimeType: "application/pdf", personIds: [] };
    const personItem = {
      id: "hist-person", firstName: "Ada", lastName: "Test", birthDate: "1890", deathDate: "",
      birthAttestations: [
        { id: "covered", documentIds: ["hist-doc"], proofIds: ["modern-proof"] },
        { id: "first", documentIds: ["hist-doc"], comment: "Attestation distincte A" },
        { id: "second", documentIds: ["hist-doc"], comment: "Attestation distincte B" }
      ],
      deathAttestations: [], residences: [], professions: [], lifeEvents: [], partnerIds: [], childIds: [], inTree: true
    };
    people = [personItem];
    families = [];
    documents = [documentItem];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{ id: "modern-proof", data: {
        id: "modern-proof", factId: "birth-fact", factType: "birth", personIds: ["hist-person"],
        documentId: "hist-doc", relation: "supports", technicalStatus: "active", sourceValue: "1890"
      } }],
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
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  await page.goto(server.baseURL, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.__historicalProjection === "object");
  await page.evaluate(() => { window.__historicalProjection.show(); window.__historicalProjection.seed(); });
  return { page, context, browser, server };
}

test("restitution historique Personne, Document, Recherches et accès au détail", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    const personText = await page.evaluate(() => window.__historicalProjection.renderPerson());
    assert.match(personText, /Attestation distincte A/);
    const documentText = await page.evaluate(() => window.__historicalProjection.renderDocument());
    assert.match(documentText, /Justificatifs/);
    assert.match(documentText, /Attestation distincte A/);
    const research = await page.evaluate(() => window.__historicalProjection.renderResearch());
    assert.match(research.text, /Attestation distincte A/, JSON.stringify({ sourceRows: research.sourceRows, filters: research.filters }));
    assert.equal(research.count, "3 justificatifs");
    await page.locator('#viewerDocumentDetailsContent [data-view-legacy-attestation]').first().click();
    const detail = await page.evaluate(() => window.__historicalProjection.state());
    assert.equal(detail.detailVisible, true);
    assert.match(detail.detailText, /Justificatif historique/);
    assert.match(detail.detailText, /Registre ancien/);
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
    assert.equal(result.count, "3 justificatifs", "une preuve moderne + deux attestations historiques distinctes");
    assert.equal((result.html.match(/data-legacy-attestation=/g) || []).length, 2);
    assert.equal((result.html.match(/data-research-proof="modern-proof"/g) || []).length, 1);
    assert.doesNotMatch(result.html, /data-legacy-attestation="person:hist-person:birthAttestations::covered"/);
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
      const documentText = await page.evaluate(() => window.__historicalProjection.renderDocument());
      assert.match(documentText, /Attestation distincte A/);
      const card = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation]').first();
      assert.ok(await card.isVisible());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const touchHeight = await card.locator("button").evaluate(node => node.getBoundingClientRect().height);
      assert.ok(touchHeight >= 44, `cible tactile suffisante à ${width}px : ${touchHeight}`);
      const research = await page.evaluate(() => window.__historicalProjection.renderResearch());
      assert.equal(research.count, "3 justificatifs");
      assert.match(research.text, /Attestation distincte B/);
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
