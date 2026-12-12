import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, ROOT, startStaticServer } from "./helpers.mjs";

const appRoot = resolve(process.env.HISTORICAL_PROJECTION_ROOT || ROOT);

const hooks = `
window.__historicalProjection = {
  show(view = "genealogy") { $("authScreen").hidden = true; $("topbar").hidden = false; setView(view); },
  seed() {
    const documentItem = { id: "hist-doc", title: "Registre ancien très long — série paroissiale et archives communales de Varese", type: "Acte", fileName: "registre.pdf", mimeType: "application/pdf", personIds: [] };
    const personItem = {
      id: "hist-person", firstName: "Ada", lastName: "Test", birthDate: "1890", deathDate: "",
      birthAttestations: [
        { id: "covered", documentIds: ["hist-doc"], proofIds: ["modern-proof"] },
        { id: "archived-link", documentIds: ["hist-doc"], proofIds: ["old-proof"] },
         { id: "first", date: { type: "year", year: 1 }, relation: "supports", documentIds: ["hist-doc", "hist-doc"], comment: "Attestation distincte A" },
        { id: "second", date: { type: "unknown" }, documentIds: ["hist-doc"], comment: "Attestation distincte B" }
      ],
      deathAttestations: [], residences: [], professions: [],
      lifeEvents: [{
        id: "hist-military", kind: "military", dateInfo: { type: "year", year: 1914 }, showInLifeTimeline: true,
        attestations: [{
          id: "military-attestation", date: { type: "exact", value: "0001-01-01" },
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
           documentId: "hist-doc", relation: "supports", technicalStatus: "active", sourceValue: "1890",
           referenceDateInfo: { type: "exact", value: "0001-01-01" }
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
  setJourneyAttestations(attestations) {
    people[0].lifeEvents[0].attestations = structuredClone(attestations);
    closeTimelineDetailPanel();
    this.renderPerson();
  },
  enableAdmin() { currentUserProfile = { role: "admin", status: "approved" }; },
  async openPersonEdit() {
    renderPersonPage(people[0], { kind: "view", view: "directory" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    $("personPageEditBtn").click();
  },
  cancelState() {
    return {
      sourceComment: people[0].birthAttestations.find(value => value.id === "first").comment,
      draftComments: (personPageEditSession?.draftPerson.birthAttestations || [])
        .filter(value => value.id === "first").map(value => value.comment),
      updates: window.__personPageUpdates?.length || 0
    };
  },
  /* D4 : qualification de l'attestation « first » dans la source, dans le
     brouillon et dans le sélecteur du formulaire ouvert. */
  qualificationState() {
    const pick = record => record && "relation" in record ? record.relation : null;
    return {
      source: pick(people[0].birthAttestations.find(value => value.id === "first")),
      draft: pick((personPageEditSession?.draftPerson.birthAttestations || [])
        .find(value => value.id === "first")),
      control: document.getElementById("journeyAttRelation")?.value ?? null
    };
  },
  /* V93 : rendu de qualification pour une valeur donnée, sans perturber le
     compte des attestations de la fixture. */
  qualifyRelation(relation) {
    const html = legacyAttestationQualification({ relation });
    const node = document.createElement("div");
    node.innerHTML = html;
    return {
      text: node.textContent.trim(),
      isProbative: Boolean(node.querySelector(".documentary-qualification")),
      isAttention: Boolean(node.querySelector(".genealogy-status-badge--attention"))
    };
  },
  relationFor(relation) { return legacyAttestationRelation({ relation }); },
  renderDocument() {
    renderUnifiedDocumentDetails(documents[0]);
    $("viewerDocumentDetails").hidden = false;
    $("documentDetailView").hidden = false;
    return $("viewerDocumentDetailsContent").innerText;
  },
  renderResearch() {
    setView("genealogy");
    activeResearchTab = "proofs";
    renderGenealogyWorkspace();
    const panel = $("genealogyResults");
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
  showProofs() { activeResearchTab = "proofs"; renderGenealogyWorkspace(); },
  legacyKey(id) {
    return genealogyLegacyAttestations(people, families).find(row => row.attestation.id === id)?.key || "";
  },
  openLegacy(key) { openPersonLegacyAttestation(key); },
  state() {
    return {
      detailVisible: !$("proofDetailView").hidden,
      detailTitle: $("proofPageTitle").textContent,
      detailText: $("proofPageContent").innerText,
      militaryAttestationDate: structuredClone(people[0].lifeEvents[0].attestations[0].date),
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

async function capture(page, name) {
  const directory = process.env.HISTORICAL_PROJECTION_CAPTURE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, name), fullPage: true });
}

test("V94 : capsules historiques intégrées au détail du Parcours pour 2, 1 ou 0 justificatif", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    const cases = [
      [
        { id: "military-attestation", date: { type: "year", year: 1914 }, documentIds: ["hist-doc"] },
        { id: "second-military-attestation", date: { type: "year", year: 1915 }, documentIds: ["hist-doc"] }
      ],
      [{ id: "military-attestation", date: { type: "year", year: 1914 }, documentIds: ["hist-doc"] }],
      []
    ];
    for (const width of [1280, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const attestations of cases) {
        await page.evaluate(values => window.__historicalProjection.setJourneyAttestations(values), attestations);
        const marker = page.locator('#personPageTimeline [data-life-event="detailed-event-hist-military"]');
        await marker.evaluate(node => node.click());
        const panel = page.locator("#personPageTimelineDetail:visible, #personPageTimeline .timeline-accordion-content:visible");
        await panel.first().waitFor({ state: "visible" });
        const links = panel.locator(".life-attestation-links > .life-proof-access");
        assert.equal(await links.count(), attestations.length,
          `${width}px : le nombre de capsules correspond aux attestations historiques`);
        assert.doesNotMatch(await panel.innerText(), /Justificatifs?/,
          `${width}px : aucun titre de rubrique intermédiaire`);
        assert.equal(await panel.locator(".life-event-attestations, .life-attestation").count(), 0,
          `${width}px : aucune branche de présentation historique distincte`);
        if (attestations.length) {
          const row = await links.first().evaluate(node => {
            const parent = node.parentElement;
            const style = getComputedStyle(parent);
            return {
              classes: parent.className, display: style.display, flexWrap: style.flexWrap,
              gap: style.gap, alignItems: style.alignItems, marginTop: style.marginTop
            };
          });
          assert.deepEqual(row, {
            classes: "life-attestation-links life-event-document-links",
            display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", marginTop: "16px"
          }, `${width}px : structure et géométrie de la rangée alignées sur le rendu moderne`);
          assert.ok(await links.first().evaluate(node => node.getBoundingClientRect().height >= 44),
            `${width}px : capsule directement intégrée conserve sa cible tactile`);
        } else {
          assert.match(await panel.innerText(), /1914/,
            `${width}px : sans justificatif, les faits de l'événement restent accessibles`);
          assert.equal(await panel.locator(".life-event-attestations, .life-attestation-links, [data-view-document]").count(), 0,
            `${width}px : aucun bloc documentaire vide`);
        }
        await marker.evaluate(node => node.click());
      }
    }
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("V92 : la carte historique Personne suit les interactions de la carte moderne", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    await page.evaluate(() => window.__historicalProjection.renderPerson());
    const historical = page.locator('#personPageResearch [data-legacy-attestation$="::first"]');
    const modern = page.locator('#personPageResearch [data-view-proof="modern-proof"]');
    const styles = [];
    for (const [card, expected] of [[historical, /Justificatif historique/], [modern, /Information attestée/]]) {
      assert.equal(await card.getAttribute("role"), "button");
      assert.equal(await card.getAttribute("tabindex"), "0");
      assert.equal(await card.locator(".person-detail-research-chevron").getAttribute("aria-hidden"), "true");
      assert.equal(await card.locator("button").count(), 0, "une seule cible interactive : la carte");
      await card.hover();
      const hover = await card.evaluate(node => getComputedStyle(node).boxShadow);
      assert.notEqual(hover, "none");
      await card.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const focus = await card.evaluate(node => {
        const style = getComputedStyle(node);
        return { visible: node.matches(":focus-visible"), outline: style.outline, cursor: style.cursor };
      });
      assert.equal(focus.visible, true);
      assert.notEqual(focus.outline, "none");
      styles.push({ hover, focus });
      for (const gesture of ["titre", "Entrée", "Espace"]) {
        if (gesture === "titre") await card.locator(".person-detail-research-information").click();
        else await card.press(gesture === "Entrée" ? "Enter" : "Space");
        await page.locator("#proofDetailView").waitFor();
        assert.match(await page.locator("#proofPageContent").innerText(), expected);
        await page.locator("#proofPageBackBtn").click();
        await card.waitFor();
        assert.equal(await card.count(), 1, "retour à la même fiche et au même justificatif");
      }
    }
    assert.deepEqual(styles[0], styles[1], "les deux cartes utilisent les mêmes styles de survol, de focus et de pointeur");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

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
    assert.match(await personCard.innerText(), /Confirme/,
      "Personne affiche le badge réellement présent");
    const personMilitary = page.locator('#personPageResearch [data-legacy-attestation$=":military-attestation"]');
    assert.match(await personMilitary.innerText(), /Service militaire\s*:\s*Date à vérifier/);
    for (const width of [1280, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.__historicalProjection.renderPerson());
      const marker = page.locator('#personPageTimeline [data-life-event="detailed-event-hist-military"]');
      if (await marker.getAttribute("aria-expanded") !== "true") await marker.press("Enter");
      const timelinePanel = page.locator("#personPageTimelineDetail:visible, #personPageTimeline .timeline-accordion-content:visible");
      const timelineLink = timelinePanel.locator('.life-proof-access[data-view-legacy-attestation$=":military-attestation"]');
      await timelineLink.waitFor();
      assert.match(await timelineLink.innerText(), /Date à vérifier/);
      assert.doesNotMatch(await timelinePanel.innerText(), /Justificatifs?/,
        "le détail du Parcours n'ajoute pas de rubrique historique");
      assert.equal(await timelinePanel.locator(".life-event-attestations").count(), 0,
        "aucun conteneur intermédiaire propre aux attestations historiques");
      assert.equal(await timelinePanel.locator(".life-attestation").count(), 0,
        "la capsule historique est directement intégrée à la rangée du détail");
      assert.equal(await timelinePanel.locator(".life-attestation-links > .life-proof-access").count(), 1,
        "la capsule utilise directement la rangée moderne commune");
      assert.equal(await timelinePanel.locator("[data-view-document]").count(), 0);
      await marker.press("Enter");
      const journeyMilitary = page.locator('#personPageDetailedJourney [data-journey-kind="event"]');
      if (await journeyMilitary.getAttribute("open") === null) await journeyMilitary.locator(":scope > summary").click();
      assert.match(await journeyMilitary.locator(".life-entry-summary").innerText(), /1914/,
        "la date officielle structurée de l’événement reste 1914");
      assert.match(await journeyMilitary.locator(".life-attestation").innerText(), /Date à vérifier/);
      /* D2 — conteneur historique supplémentaire : un rang du Parcours sans
         en-tête (la date est déjà portée par la ligne d'accès) ne doit plus
         cumuler un trait ni un padding au-dessus du `gap` de `.life-attestations`.
         La zone doit rester à la hauteur exacte de la ligne d'accès, comme pour
         un justificatif moderne. */
      const bareRow = await journeyMilitary.locator(".life-attestation").first().evaluate(node => {
        const style = getComputedStyle(node);
        const links = node.querySelector(".life-attestation-links");
        return {
          hasHead: Boolean(node.querySelector(".life-attestation-head")),
          paddingTop: style.paddingTop,
          borderTopWidth: style.borderTopWidth,
          rowHeight: Math.round(node.getBoundingClientRect().height),
          linksHeight: links ? Math.round(links.getBoundingClientRect().height) : null
        };
      });
      assert.equal(bareRow.hasHead, false, "le rang observé est bien un rang sans en-tête");
      assert.equal(bareRow.paddingTop, "0px", "aucun padding haut superflu sur le conteneur historique du Parcours");
      assert.equal(bareRow.borderTopWidth, "0px", "aucun trait supérieur superflu sur le conteneur historique du Parcours");
      assert.ok(bareRow.rowHeight <= bareRow.linksHeight + 1,
        `le conteneur n'ajoute pas de hauteur : ${bareRow.rowHeight} px pour une ligne de ${bareRow.linksHeight} px`);
      const journeyLink = journeyMilitary.locator('.life-proof-access[data-view-legacy-attestation$=":military-attestation"]');
      assert.equal(await journeyLink.count(), 1, "le Parcours réutilise le lien documentaire commun");
      assert.equal(await journeyMilitary.locator("[data-view-document]").count(), 0, "le document est accessible depuis le détail");
      assert.ok(await journeyLink.evaluate(node => node.getBoundingClientRect().height >= 44));
      if (width === 1280) {
        const restingBorder = await journeyLink.evaluate(node => getComputedStyle(node).borderTopColor);
        await journeyLink.hover();
        await page.waitForFunction(({ restingBorder }) => {
          const button = document.querySelector("#personPageDetailedJourney .life-proof-access:hover");
          return button && getComputedStyle(button).borderTopColor !== restingBorder;
        }, { restingBorder });
        await capture(page, "V91-parcours-1280.png");
      }
      await journeyLink.click();
      assert.match(await page.locator("#proofPageContent").innerText(), /0001-01-01 \(exact\)/);
      const sourceDocument = page.locator('#proofPageContent [data-view-document="hist-doc"]');
      assert.equal(await sourceDocument.count(), 1);
      await sourceDocument.click();
      await page.locator("#documentDetailView").waitFor();
      assert.match(await page.locator("#viewerTitle").textContent(), /Registre ancien très long/);
      await page.locator(width <= 760 ? "#documentMobileBackBtn" : "#documentPageBackBtn").press("Enter");
      await page.locator("#proofDetailView").waitFor();
      assert.match(await page.locator("#proofPageContent").innerText(), /0001-01-01 \(exact\)/);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__historicalProjection.renderPerson());
    const modernPersonCard = page.locator('#personPageResearch [data-view-proof="modern-proof"]');
    assert.match(await modernPersonCard.innerText(), /Date de référence\s*:\s*1 janvier 1/,
      "la date exacte du justificatif moderne n’est pas transformée par l’adaptateur legacy");
    const documentText = await page.evaluate(() => window.__historicalProjection.renderDocument());
    assert.match(documentText, /Justificatifs/);
    const documentCard = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::first"]');
    assert.ok(await documentCard.locator(".person-detail-research-information").count(),
      "Document réutilise la capsule compacte commune");
    assert.ok(await documentCard.locator(".person-detail-research-chevron").count());
    assert.equal(await documentCard.locator(".documentary-qualification").innerText(), "Confirme",
      "Document affiche la qualification réellement portée par l’attestation");
    const documentMilitary = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$=":military-attestation"]');
    assert.match(await documentMilitary.innerText(), /Service militaire\s*:\s*Date à vérifier/);
    const research = await page.evaluate(() => window.__historicalProjection.renderResearch());
    assert.equal(research.count, "5 justificatifs");
    assert.equal(await page.evaluate(() => window.__historicalProjection.syncHeader()), "5",
      "le compteur inclut les preuves actives et les attestations historiques distinctes, sans les preuves archivées");
    const researchCard = page.locator('#genealogyView [data-legacy-attestation$="::first"]');
    assert.ok(await researchCard.locator(".person-detail-research-information").count());
    assert.ok(await researchCard.locator(".person-detail-research-chevron").count());
    assert.match(await researchCard.innerText(), /: 1/);
    assert.doesNotMatch(await researchCard.innerText(), /janvier/i);
    assert.equal(await researchCard.locator(".documentary-qualification").innerText(), "Confirme");
    const unqualifiedCard = page.locator('#genealogyView [data-legacy-attestation$="::second"]');
    /* D4 — arbitrage du 12 décembre 2026 : une attestation sans qualification
       explicite reçoit la qualification initiale « Confirme ». Décision métier
       humaine, non une qualification lue dans les données ; le composant moderne
       est réutilisé et la valeur reste éditable. */
    assert.equal(await unqualifiedCard.locator(".documentary-qualification").count(), 1,
      "l'arbitrage D4 applique la qualification initiale à une attestation sans qualification explicite");
    assert.equal(await unqualifiedCard.locator(".documentary-qualification").innerText(), "Confirme");
    assert.equal((research.html.match(/data-legacy-attestation=/g) || []).length, 4,
      "une attestation liée seulement à une preuve archivée redevient consultable");
    const researchMilitary = page.locator('#genealogyView [data-legacy-attestation$=":military-attestation"]');
    assert.match(await researchMilitary.innerText(), /Service militaire\s*:\s*Date à vérifier/);
    assert.doesNotMatch(research.html, /data-research-proof="old-proof"/);
    await page.evaluate(() => window.__historicalProjection.renderDocument());
    /* D1 : la capsule Document est désormais activable comme la carte moderne
       (role=button sur l'article) ; le chevron est décoratif. Le clic vise donc
       la carte elle-même, pas un bouton chevron imbriqué. */
    await page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::first"]').click();
    const detail = await page.evaluate(() => window.__historicalProjection.state());
    assert.equal(detail.detailVisible, true);
    assert.match(detail.detailText, /Justificatif historique/);
    assert.match(detail.detailText, /Registre ancien/);
    assert.match(detail.detailText, /Attestation distincte/);
    assert.match(detail.detailText, /date attestée\s+1/i);
    assert.match(detail.detailText, /Qualification\s+Confirme/i);
    assert.doesNotMatch(detail.detailText, /janvier/i,
      "la consultation détaillée conserve le type d’année historique");
    assert.equal(detail.actionCount, 0, "aucune action de modification/suppression sur l’attestation historique");
    await page.evaluate(() => window.__historicalProjection.renderDocument());
    await page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$=":military-attestation"]').click();
    const militaryDetail = await page.evaluate(() => window.__historicalProjection.state());
    assert.match(militaryDetail.detailText, /Date attestée\s+Date à vérifier/i);
    assert.match(militaryDetail.detailText, /Valeur enregistrée\s+0001-01-01 \(exact\)/i,
      "le détail conserve la valeur et le type exacts d’origine pour la traçabilité");
    assert.deepEqual(militaryDetail.militaryAttestationDate, { type: "exact", value: "0001-01-01" },
      "l’affichage n’altère pas la date historique stockée");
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
    assert.equal(qualified.count, "5 justificatifs",
      "le filtre suit la qualification effective : la preuve moderne plus les attestations relevant de l'arbitrage D4");
    assert.equal((qualified.html.match(/data-legacy-attestation=/g) || []).length, 4);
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
      /* D1 : la cible tactile est la carte elle-même (role=button), au lieu du
         bouton chevron imbriqué. Contrôles conservés et renforcés : hauteur,
         rôle et atteignabilité clavier — la parité avec la carte moderne est
         désormais vérifiée explicitement. */
      const touch = await card.evaluate(node => ({
        height: node.getBoundingClientRect().height,
        role: node.getAttribute("role"),
        tabIndex: node.tabIndex
      }));
      assert.ok(touch.height >= 44, `cible tactile suffisante à ${width}px : ${touch.height}`);
      assert.equal(touch.role, "button", `capsule Document activable comme la carte moderne à ${width}px`);
      assert.equal(touch.tabIndex, 0, `capsule Document atteignable au clavier à ${width}px`);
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

test("parité des capsules historiques et modernes : hover, grille/liste et édition responsive", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  const assertReviewCard = async (card, surface, width) => {
    assert.match(await card.innerText(), /Date à vérifier/,
      `${surface} conserve l’incertitude visible à ${width}px`);
    const metrics = await card.evaluate(node => {
      const info = node.querySelector(".person-detail-research-information");
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left, right: rect.right,
        width: node.clientWidth, scrollWidth: node.scrollWidth,
        infoWidth: info.clientWidth, infoScrollWidth: info.scrollWidth
      };
    });
    assert.ok(metrics.left >= -1 && metrics.right <= width + 1,
      `${surface} reste dans le viewport à ${width}px (${JSON.stringify(metrics)})`);
    assert.ok(metrics.infoWidth > 0 && metrics.infoScrollWidth <= metrics.infoWidth + 1,
      `${surface} n’écrase pas le libellé à ${width}px (${JSON.stringify(metrics)})`);
    assert.ok(metrics.scrollWidth <= metrics.width + 1,
      `${surface} ne déborde pas horizontalement à ${width}px (${JSON.stringify(metrics)})`);
  };
  try {
    for (const width of [320, 375, 390, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.__historicalProjection.renderPerson());
      await assertReviewCard(
        page.locator('#personPageResearch [data-legacy-attestation$=":military-attestation"]'),
        "Personne", width
      );
      const historicalPerson = page.locator('#personPageResearch [data-legacy-attestation$="::first"]');
      const unqualifiedPerson = page.locator('#personPageResearch [data-legacy-attestation$="::second"]');
      const modernPerson = page.locator('#personPageResearch [data-view-proof="modern-proof"]');
      const chevronAxis = card => card.locator(".person-detail-research-chevron").evaluate(node => {
        const { left, width } = node.getBoundingClientRect();
        return left + width / 2;
      });
      /* D4 : le composant moderne est présent sur les deux capsules, y compris
         celle sans qualification explicite. */
      assert.equal(await unqualifiedPerson.locator(".documentary-qualification").count(), 1);
      const axes = await Promise.all([historicalPerson, unqualifiedPerson, modernPerson].map(chevronAxis));
      assert.ok(Math.max(...axes) - Math.min(...axes) <= 1, `chevrons alignés dans Personne à ${width}px : ${axes.join(", ")}`);
      for (const card of [historicalPerson, unqualifiedPerson, modernPerson]) {
        assert.equal(await card.locator(".person-detail-research-info-footer, [data-view-document]").count(), 0);
      }
      if (width > 760) {
        /* D4 : la qualification est désormais toujours explicite sur ces
           capsules — la colonne n'est plus jamais vide. L'ancien contrôle
           (colonne à 0 px sans badge) décrivait un état que l'arbitrage supprime. */
        const columns = await unqualifiedPerson.evaluate(card => getComputedStyle(card).gridTemplateColumns);
        assert.doesNotMatch(columns, / 0px \S+$/,
          "la colonne de qualification n'est plus jamais vide depuis l'arbitrage D4");
      }
      await historicalPerson.hover();
      const historicalPersonStyle = await historicalPerson.evaluate(node => {
        const style = getComputedStyle(node);
        const info = node.querySelector(".person-detail-research-information").getBoundingClientRect();
        const action = node.querySelector(".person-detail-research-action").getBoundingClientRect();
        return {
          borderColor: style.borderTopColor, boxShadow: style.boxShadow,
          width: node.getBoundingClientRect().width, infoWidth: info.width,
          actionLeft: action.left, infoRight: info.right,
          infoOverflow: node.querySelector(".person-detail-research-information").scrollWidth
            > node.querySelector(".person-detail-research-information").clientWidth + 1
        };
      });
      assert.notEqual(historicalPersonStyle.boxShadow, "none", `hover historique actif à ${width}px`);
      assert.equal(historicalPersonStyle.infoOverflow, false, `pas de texte écrasé dans Personne à ${width}px`);
      assert.ok(historicalPersonStyle.infoWidth > 0);
      assert.ok(historicalPersonStyle.infoRight <= historicalPersonStyle.actionLeft + 1,
        `texte et action ne se chevauchent pas dans Personne à ${width}px`);
      if (await modernPerson.count()) {
        await modernPerson.hover();
        const modernShadow = await modernPerson.evaluate(node => getComputedStyle(node).boxShadow);
        assert.equal(historicalPersonStyle.boxShadow, modernShadow,
          `le hover legacy reprend la même ombre que le justificatif moderne à ${width}px`);
      }

      await page.evaluate(() => window.__historicalProjection.renderDocument());
      await assertReviewCard(
        page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$=":military-attestation"]'),
        "Document", width
      );
      const historicalDocument = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::first"]');
      const unqualifiedDocument = page.locator('#viewerDocumentDetailsContent [data-legacy-attestation$="::second"]');
      const documentAxes = await Promise.all([historicalDocument, unqualifiedDocument].map(chevronAxis));
      assert.ok(Math.abs(documentAxes[0] - documentAxes[1]) <= 1,
        `chevrons alignés dans Document à ${width}px : ${documentAxes.join(", ")}`);
      await historicalDocument.hover();
      const documentStyle = await historicalDocument.evaluate(node => {
        const style = getComputedStyle(node);
        const info = node.querySelector(".person-detail-research-information").getBoundingClientRect();
        const action = node.querySelector(".person-detail-research-action").getBoundingClientRect();
        return {
          boxShadow: style.boxShadow, infoWidth: info.width, infoRight: info.right, actionLeft: action.left,
          overflow: node.querySelector(".person-detail-research-information").scrollWidth
            > node.querySelector(".person-detail-research-information").clientWidth + 1
        };
      });
      assert.notEqual(documentStyle.boxShadow, "none", `hover actif dans Document à ${width}px`);
      assert.equal(documentStyle.overflow, false, `pas de mots coupés dans Document à ${width}px`);
      assert.ok(documentStyle.infoWidth > 0);
      assert.ok(documentStyle.infoRight <= documentStyle.actionLeft + 1,
        `texte et action ne se chevauchent pas dans Document à ${width}px`);
      const modernDocument = page.locator('#viewerDocumentDetailsContent [data-unified-proof-card="modern-proof"]');
      if (await modernDocument.count()) {
        await modernDocument.hover();
        const modernDocumentShadow = await modernDocument.evaluate(node => getComputedStyle(node).boxShadow);
        assert.equal(documentStyle.boxShadow, modernDocumentShadow,
          `le hover legacy de Document reprend R101 à ${width}px`);
      }

      await page.evaluate(() => window.__historicalProjection.renderResearch());
      await assertReviewCard(
        page.locator('#genealogyResults [data-legacy-attestation$=":military-attestation"]'),
        "Recherches", width
      );
      const researchCard = page.locator('#genealogyResults [data-legacy-attestation$="::first"]');
      const qualification = researchCard.locator(".person-detail-research-qualification");
      assert.equal(await qualification.innerText(), "Confirme", `badge conservé en Recherches à ${width}px`);
      await researchCard.hover();
      const gridMetrics = await researchCard.evaluate(node => {
        const style = getComputedStyle(node);
        const card = node.getBoundingClientRect();
        const information = node.querySelector(".person-detail-research-information").getBoundingClientRect();
        const action = node.querySelector(".person-detail-research-action").getBoundingClientRect();
        const badge = node.querySelector(".person-detail-research-qualification").getBoundingClientRect();
        const overlaps = (a, b) => a.left < b.right - 1 && a.right > b.left + 1
          && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        return {
          boxShadow: style.boxShadow, cardWidth: card.width, informationWidth: information.width,
          overlap: overlaps(information, badge) || overlaps(information, action) || overlaps(badge, action),
          overflow: node.scrollWidth > node.clientWidth + 1
        };
      });
      assert.notEqual(gridMetrics.boxShadow, "none", `hover actif dans Recherches à ${width}px`);
      assert.equal(gridMetrics.overlap, false, `badge, texte et action distincts en grille à ${width}px`);
      assert.equal(gridMetrics.overflow, false, `pas de débordement horizontal en grille à ${width}px`);
      assert.ok(gridMetrics.informationWidth > 0);
      if (width === 1280) {
        await capture(page, "V91-recherches-grille-1280.png");
        await page.evaluate(() => window.__historicalProjection.showProofs());
        await page.locator('[data-genealogy-display-mode="list"]').click();
        assert.ok(await page.locator("#genealogyResults").evaluate(node => node.classList.contains("research-results--list")),
          "le vrai contrôle bascule vers la liste");
        const listCard = page.locator('#genealogyResults [data-legacy-attestation$="::first"]');
        const listMetrics = await listCard.evaluate(node => {
          const info = node.querySelector(".person-detail-research-information").getBoundingClientRect();
          const action = node.querySelector(".person-detail-research-action").getBoundingClientRect();
          return {
            overflow: node.scrollWidth > node.clientWidth + 1,
            overlap: info.right > action.left + 1,
            width: node.getBoundingClientRect().width
          };
        });
        assert.equal(listMetrics.overflow, false, "pas de débordement horizontal en liste");
        assert.equal(listMetrics.overlap, false, "texte et action ne se chevauchent pas en liste");
        await capture(page, "V91-recherches-liste-1280.png");
      }
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => {
      window.__historicalProjection.enableAdmin();
      return window.__historicalProjection.openPersonEdit();
    });
    const evidence = page.locator("#personPageEditHost #personGenealogyEvidenceSection");
    const editable = page.locator('#personPageEditHost [data-legacy-attestation$="::first"]');
    assert.equal(await editable.count(), 1, "une seule carte sur l’ensemble du panneau d’édition");
    const legacyKeys = await page.locator("#personPageEditHost [data-legacy-attestation]")
      .evaluateAll(cards => cards.map(card => card.dataset.legacyAttestation));
    assert.equal(legacyKeys.length, new Set(legacyKeys).size, "aucune attestation historique répétée");
    assert.equal(await evidence.locator('[data-legacy-attestation$="::first"]').count(), 1);
    const editButton = editable.locator("[data-legacy-attestation-edit]");
    const trashButton = editable.locator("[data-journey-attestation-delete]");
    assert.equal(await editButton.getAttribute("aria-label"), "Modifier le justificatif de Naissance");
    assert.equal(await editButton.locator("svg use").getAttribute("href"), "#icon-edit");
    assert.equal(await trashButton.locator("svg use").getAttribute("href"), "#icon-trash");
    const host = page.locator("#personPageEditHost");
    const directActions = await host.locator('#personGenealogyEvidenceSection [data-view-document], #birthAttestationList [data-view-document], #personPageDetailedJourney [data-view-document]')
      .evaluateAll(buttons => buttons.map(button => ({
        section: button.closest("#personGenealogyEvidenceSection, #birthAttestationList, #personPageDetailedJourney")?.id,
        attestation: button.closest(".life-attestation")?.querySelector("[data-journey-attestation-edit]")?.dataset.journeyAttestationEdit
      })));
    assert.deepEqual(directActions, [],
      "les trois sections n’ajoutent aucun bouton vers le document de l’attestation");
    assert.equal(await host.locator('#personDocumentsSection [data-view-document="hist-doc"]').count(), 1,
      "la galerie garde son accès documentaire direct");
    for (const suffix of ["birth:hist-person:first", "event:hist-military:military-attestation"]) {
      assert.equal(await host.locator(`[data-journey-attestation-edit="${suffix}"]`).count(), 1);
      assert.equal(await host.locator(`[data-journey-attestation-delete="${suffix}"]`).count(), 1);
    }
    const military = host.locator('#personPageDetailedJourney [data-journey-kind="event"]');
    if (await military.getAttribute("open") === null) await military.locator(":scope > summary").click();
    const editJourneyLink = military.locator(".life-proof-access[data-view-legacy-attestation]");
    await editJourneyLink.waitFor();
    assert.match(await editJourneyLink.innerText(), /Date à vérifier/);
    assert.ok(await editJourneyLink.evaluate(node => node.getBoundingClientRect().height >= 44));
    const actionStyles = await Promise.all([editButton, trashButton].map(button => button.evaluate(node => {
      const style = getComputedStyle(node);
      return { border: style.borderTopWidth, background: style.backgroundColor, color: style.color };
    })));
    assert.equal(actionStyles[0].border, "0px", "crayon sans contour");
    assert.equal(actionStyles[1].border, "0px", "poubelle sans contour");
    assert.notEqual(actionStyles[0].color, actionStyles[1].color, "actions modifier et supprimer restent sémantiquement colorées");
    await editable.scrollIntoViewIfNeeded();
    await capture(page, "V91-personne-modification-1280.png");
    await editButton.click();
    await page.waitForSelector("#personAttestationDialog[open]");
    /* D4 : le sélecteur de qualification est exposé par le formulaire et
       prérempli avec la qualification explicite déjà portée par l'attestation —
       jamais remplacée — puis reste modifiable. */
    const relationSelect = page.locator("#journeyAttRelation");
    assert.ok(await relationSelect.count(), "le formulaire d'attestation expose la qualification D4");
    assert.equal(await relationSelect.inputValue(), "supports",
      "le sélecteur reprend la qualification explicite existante");
    await relationSelect.selectOption("contradicts");
    assert.equal(await relationSelect.inputValue(), "contradicts", "la qualification est modifiable");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const afterCancel = await page.evaluate(() => window.__historicalProjection.cancelState());
    assert.equal(afterCancel.sourceComment, "Attestation distincte A", "Annuler préserve l’attestation historique");
    assert.equal(afterCancel.updates, 0, "Annuler n’enregistre aucune modification");
    const afterRelationCancel = await page.evaluate(() => window.__historicalProjection.qualificationState());
    assert.equal(afterRelationCancel.source, "supports",
      "Annuler ne réécrit pas la qualification enregistrée");
    assert.notEqual(afterRelationCancel.draft, "contradicts",
      "Annuler n’intègre pas la qualification choisie au brouillon");
    await editButton.click();
    await page.waitForSelector("#personAttestationDialog[open]");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#journeyAttComment").fill("Attestation modifiée dans le brouillon");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await editable.count(), 1, "la mise à jour du brouillon ne crée pas une seconde carte");
    assert.deepEqual((await page.evaluate(() => window.__historicalProjection.cancelState())).draftComments,
      ["Attestation modifiée dans le brouillon"]);
    page.once("dialog", dialog => dialog.dismiss());
    await editJourneyLink.click();
    assert.ok(await host.isVisible(), "refuser de quitter conserve la fiche en édition");
    assert.deepEqual((await page.evaluate(() => window.__historicalProjection.cancelState())).draftComments,
      ["Attestation modifiée dans le brouillon"]);
    page.once("dialog", dialog => dialog.accept());
    await page.locator('#personPageEditHost [data-close="personDialog"]:visible').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual(await page.evaluate(() => window.__historicalProjection.cancelState()),
      { sourceComment: "Attestation distincte A", draftComments: [], updates: 0 });
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("V93 : l'absence et la valeur explicite hors modèle sont traitées distinctement", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  try {
    const cases = await page.evaluate(() => {
      const q = window.__historicalProjection.qualifyRelation;
      return {
        absent: q(undefined),
        vide: q(""),
        supports: q("supports"),
        contradicts: q("contradicts"),
        mentions: q("mentions"),
        ambiguous: q("ambiguous"),
        invalide: q("valeur-hors-modele"),
        invalideLongue: q("z".repeat(80))
      };
    });

    /* Absence de qualification → arbitrage D4 : composant moderne « Confirme ». */
    assert.equal(cases.absent.text, "Confirme", "une attestation sans qualification reçoit la convention D4");
    assert.ok(cases.absent.isProbative, "l'absence reçoit le composant moderne");
    assert.equal(cases.absent.isAttention, false, "l'absence n'est pas présentée comme une anomalie");
    assert.equal(cases.vide.text, "Confirme", "une chaîne vide vaut absence");

    /* Qualifications explicites valides → rendues telles quelles. */
    assert.equal(cases.supports.text, "Confirme");
    assert.equal(cases.contradicts.text, "Contredit");
    assert.equal(cases.mentions.text, "Mentionne");
    assert.equal(cases.ambiguous.text, "Ambiguë");
    assert.ok(cases.contradicts.isProbative && cases.mentions.isProbative);

    /* Valeur explicite hors modèle → JAMAIS assimilée à « Confirme ». */
    assert.notEqual(cases.invalide.text, "Confirme",
      "une qualification explicite invalide n'est jamais assimilée à Confirme");
    assert.equal(cases.invalide.isProbative, false,
      "aucun badge probatoire sur une valeur hors modèle");
    assert.ok(cases.invalide.isAttention, "la valeur hors modèle est signalée");
    assert.match(cases.invalide.text, /valeur-hors-modele/, "la valeur stockée reste lisible");
    assert.ok(cases.invalideLongue.text.length <= 33, "la valeur affichée est bornée");
    assert.ok(cases.invalideLongue.text.endsWith("…"));

    /* Filtrage : hors modèle = aucune qualification connue ; absence = convention. */
    const filtres = await page.evaluate(() => ({
      invalide: window.__historicalProjection.relationFor("valeur-hors-modele"),
      absent: window.__historicalProjection.relationFor(undefined),
      valide: window.__historicalProjection.relationFor("mentions")
    }));
    assert.equal(filtres.invalide, "", "une valeur hors modèle ne rejoint aucune qualification filtrable");
    assert.equal(filtres.absent, "supports", "l'absence relève de la convention D4 aussi pour le filtrage");
    assert.equal(filtres.valide, "mentions", "une valeur valide est filtrée sur sa propre valeur");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

/* V93 — contrôles responsive ciblés sur les composants modifiés : badges,
   chevrons, actions, sélecteur de qualification, alignements, débordements et
   cibles tactiles. Les largeurs reprennent la campagne existante ; la
   qualification desktop reste couverte par le test de parité. */
test("V93 : composants modifiés conformes de 320 à 768 px (mobile et tablette)", async t => {
  const run = await fixture(t);
  if (!run) return;
  const { page, context, browser, server } = run;
  /* Fermer la fiche en modification peut demander confirmation d'abandon :
     le scénario est ici terminé, la confirmation est donc acceptée. */
  page.on("dialog", async dialog => {
    if (dialog.type() === "confirm") await dialog.accept();
    else await dialog.dismiss();
  });
  try {
    /* ── A. Sélecteur de qualification : modale ouverte, puis largeurs ──────── */
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => {
      window.__historicalProjection.enableAdmin();
      return window.__historicalProjection.openPersonEdit();
    });
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-legacy-attestation$="::first"] [data-legacy-attestation-edit]:visible').first().click();
    await page.waitForSelector("#personAttestationDialog[open]");
    /* Le design system applique à la classe .field le jeton --control-touch
       (44 px) jusqu'à 760 px et --control-md (42 px) au-delà : le sélecteur D4
       suit la règle commune de tous les champs. Exiger 44 px à la tablette
       demanderait de changer .field pour l'ensemble des champs modernes —
       comportement validé, hors périmètre. Les jetons sont mesurés, jamais
       supposés. */
    const dsTokens = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const toPx = value => value.trim().endsWith("rem")
        ? parseFloat(value) * parseFloat(root.fontSize)
        : parseFloat(value);
      return {
        touch: toPx(root.getPropertyValue("--control-touch")),
        md: toPx(root.getPropertyValue("--control-md"))
      };
    });
    assert.equal(dsTokens.touch, 44, "le jeton de cible tactile du design system vaut bien 44 px");
    for (const width of [320, 375, 390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const selectMetrics = await page.evaluate(() => {
        const select = document.getElementById("journeyAttRelation");
        const dialog = document.getElementById("personAttestationDialog");
        if (!select || !dialog) return null;
        const rect = select.getBoundingClientRect();
        const dialogRect = dialog.getBoundingClientRect();
        return {
          value: select.value,
          options: select.options.length,
          height: Math.round(rect.height),
          contained: rect.left >= dialogRect.left - 1 && rect.right <= dialogRect.right + 1
            && rect.top >= dialogRect.top - 1 && rect.bottom <= dialogRect.bottom + 1,
          pageOverflow: document.documentElement.scrollWidth > innerWidth
        };
      });
      assert.ok(selectMetrics, `selecteur de qualification present a ${width}px`);
      assert.equal(selectMetrics.value, "supports", `convention D4 appliquee a ${width}px`);
      assert.equal(selectMetrics.options, 4, `les quatre qualifications sont proposees a ${width}px`);
      const requiredTouch = width <= 760 ? dsTokens.touch : dsTokens.md;
      assert.ok(selectMetrics.height >= requiredTouch,
        `cible tactile selecteur >= ${requiredTouch}px a ${width}px : ${selectMetrics.height}`);
      assert.equal(selectMetrics.contained, true, `selecteur contenu dans la modale a ${width}px`);
      assert.equal(selectMetrics.pageOverflow, false, `pas de debordement horizontal (modale) a ${width}px`);
    }
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]:visible').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    /* ── B. Capsules en consultation : largeurs successives ─────────────────── */
    for (const width of [320, 375, 390, 768]) {
      await page.setViewportSize({ width, height: 900 });

      /* (1) Capsule historique Document : cible, chevron, alignement, débordement. */
      await page.evaluate(() => window.__historicalProjection.renderDocument());
      const documentMetrics = await page.evaluate(() => {
        const card = document.querySelector("#viewerDocumentDetailsContent [data-legacy-attestation]");
        if (!card) return null;
        const chevron = card.querySelector(".person-detail-research-chevron");
        const info = card.querySelector(".person-detail-research-information");
        const action = card.querySelector(".person-detail-research-action");
        const rect = card.getBoundingClientRect();
        const infoRect = info?.getBoundingClientRect();
        const actionRect = action?.getBoundingClientRect();
        return {
          role: card.getAttribute("role"),
          tabIndex: card.tabIndex,
          height: Math.round(rect.height),
          chevronTag: chevron?.tagName || null,
          chevronBorder: chevron ? getComputedStyle(chevron).borderTopWidth : null,
          overlap: Boolean(infoRect && actionRect && infoRect.right > actionRect.left + 1),
          pageOverflow: document.documentElement.scrollWidth > innerWidth
        };
      });
      assert.ok(documentMetrics, `capsule Document presente a ${width}px`);
      assert.equal(documentMetrics.role, "button", `capsule Document activable a ${width}px`);
      assert.equal(documentMetrics.tabIndex, 0, `capsule Document atteignable au clavier a ${width}px`);
      assert.ok(documentMetrics.height >= 44, `cible tactile Document >= 44 px a ${width}px : ${documentMetrics.height}`);
      assert.equal(documentMetrics.chevronTag, "SPAN", `chevron decoratif a ${width}px`);
      assert.equal(documentMetrics.chevronBorder, "0px", `chevron sans bordure a ${width}px`);
      assert.equal(documentMetrics.overlap, false, `texte et action alignes sans chevauchement dans Document a ${width}px`);
      assert.equal(documentMetrics.pageOverflow, false, `pas de debordement horizontal (Document) a ${width}px`);

      /* (2) Capsule historique Recherches : badge présent, cible, débordement. */
      await page.evaluate(() => window.__historicalProjection.renderResearch());
      const researchMetrics = await page.evaluate(() => {
        const card = document.querySelector('#genealogyView [data-legacy-attestation$="::second"]');
        if (!card) return null;
        const badge = card.querySelector(".documentary-qualification");
        const rect = card.getBoundingClientRect();
        return {
          badgeText: badge ? badge.textContent.trim() : "",
          height: Math.round(rect.height),
          cardOverflow: card.scrollWidth > card.clientWidth + 1,
          pageOverflow: document.documentElement.scrollWidth > innerWidth
        };
      });
      assert.ok(researchMetrics, `capsule Recherches presente a ${width}px`);
      assert.equal(researchMetrics.badgeText, "Confirme", `badge D4 present a ${width}px`);
      assert.ok(researchMetrics.height >= 44, `cible tactile Recherches >= 44 px a ${width}px : ${researchMetrics.height}`);
      assert.equal(researchMetrics.cardOverflow, false, `pas de debordement interne (Recherches) a ${width}px`);
      assert.equal(researchMetrics.pageOverflow, false, `pas de debordement horizontal (Recherches) a ${width}px`);

      /* (3) Capsule historique Personne : badge présent et aligné. La fiche est
             en modification : les capsules sont alors rendues dans l'hôte
             d'édition, et non dans #personPageContent. */
      await page.evaluate(() => window.__historicalProjection.renderPerson());
      const personMetrics = await page.evaluate(() => {
        const all = [...document.querySelectorAll('[data-legacy-attestation$="::second"]')];
        const card = all.find(node => node.getClientRects().length > 0) || all[0] || null;
        if (!card) return null;
        const badge = card.querySelector(".documentary-qualification");
        const info = card.querySelector(".person-detail-research-information");
        const action = card.querySelector(".person-detail-research-action");
        const infoRect = info?.getBoundingClientRect();
        const actionRect = action?.getBoundingClientRect();
        return {
          badgeText: badge ? badge.textContent.trim() : "",
          overlap: Boolean(infoRect && actionRect && infoRect.right > actionRect.left + 1),
          height: Math.round(card.getBoundingClientRect().height),
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
          debug: {
            found: all.length,
            visible: all.filter(node => node.getClientRects().length > 0).length,
            contentHidden: document.getElementById("personPageContent")?.hidden ?? null,
            hostHidden: document.getElementById("personPageEditHost")?.hidden ?? null
          }
        };
      });
      assert.ok(personMetrics, `capsule Personne presente a ${width}px`);
      assert.equal(personMetrics.badgeText, "Confirme", `badge D4 present dans Personne a ${width}px`);
      assert.ok(personMetrics.height >= 44,
        `cible tactile Personne >= 44 px a ${width}px : ${personMetrics.height} — ${JSON.stringify(personMetrics.debug)}`);
      assert.equal(personMetrics.overlap, false, `alignement Personne sans chevauchement a ${width}px`);
      assert.equal(personMetrics.pageOverflow, false, `pas de debordement horizontal (Personne) a ${width}px`);
    }
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
