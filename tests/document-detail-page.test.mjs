import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { ROOT, startStaticServer } from "./helpers.mjs";

const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200"><rect width="800" height="200" fill="#b8c9be"/></svg>');
const captureDir = process.env.MISSION_001_SCREENSHOT_DIR
  || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001k-captures";

const hooks = `
/* V80 : la persistance réelle appelle Firestore, indisponible dans le harnais
   statique. Le stub reproduit les seules écritures locales de
   persistAssertionRetraction (tête + révision) pour qualifier la
   synchronisation après révision et le retour après retrait. */
persistAssertionRetraction = async operation => {
  const head = genealogyRecords.genealogyAssertions.find(record => record.id === operation.id);
  if (!head) throw new Error("fixture V80 : assertion absente");
  const headData = genealogyRecordData(head);
  const previous = genealogyRecords.genealogyAssertionRevisions.find(record => record.id === headData.revisionId);
  const previousData = previous ? genealogyRecordData(previous) : {};
  const snapshot = previousData && typeof previousData === "object" && "kind" in previousData ? previousData : (previousData.data || {});
  const data = operation.action === "revise" ? operation.data : snapshot;
  const nextHead = { ...head, revisionId: operation.revisionId, version: (head.version || 1) + 1, state: operation.action === "retract" ? "retracted" : "active" };
  genealogyRecords.genealogyAssertions = genealogyRecords.genealogyAssertions.map(record => record.id === operation.id ? nextHead : record);
  const revision = { id: operation.revisionId, objectId: operation.id, authorUid: "admin-fixture", createdAt: new Date().toISOString(), data: structuredClone(data) };
  genealogyRecords.genealogyAssertionRevisions.push(revision);
  if (operation.action === "revise") syncAssertionCollectionDrafts(operation);
  return { head: nextHead, revision };
};
window.__documentPageTest = {
  show(view = "genealogy") { $("authScreen").hidden = true; $("topbar").hidden = false; setView(view); },
  seed() {
    const documentItem = {
      id: "doc-page-fixture", title: "Registre de consultation paroissial de la commune de Palermo — année 1891",
      type: "Registre", date: "1891-05-12",
      fileName: "registre.jpg", mimeType: "image/jpeg",
      fileData: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGcP//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEQAD8kf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIDAT8kf//Z",
      personIds: ["doc-person-fixture"],
      pages: [{ id: "doc-page-1", label: "Folio 1", photographs: [{ id: "doc-photo-1", preview: { dataUrl: "${svg}" } }] }]
    };
    const sourceData = { id: "doc-source-fixture", title: "Source du registre", status: "active", documentIds: [documentItem.id], personIds: ["doc-person-fixture"] };
     const proofData = { id: "doc-proof-fixture", factId: "fact-doc", factType: "birth", personIds: ["doc-person-fixture"], documentId: documentItem.id, relation: "supports", technicalStatus: "active", sourceValue: "1891", citationIt: { textIt: "Nato nel 1891" }, citationFr: { textIt: "Nato nel 1891", translationFr: "Né en 1891" } };
     const assertionData = {
       schemaVersion: 1, documentId: documentItem.id, kind: "residence", infoLabel: "Lieu",
       literalValue: "Orino", normalizedValue: "Orino", subjects: [{ personId: "doc-person-fixture", role: "subject", label: "Ada" }],
       subjectPersonIds: ["doc-person-fixture"], references: [{ documentId: documentItem.id }],
       comments: "", eventDateInfo: null, referenceDateInfo: null, actDateInfo: null,
       collectionDateInfo: null, attestedPeriod: null, readingUncertainty: "certain",
       identificationUncertainty: "certain", interpretationUncertainty: "certain"
     };
     const autonomousAssertionData = { ...assertionData, infoLabel: "Mention", literalValue: "Mention sans attribution", normalizedValue: "", subjects: [], subjectPersonIds: [] };
    people = [{ id: "doc-person-fixture", firstName: "Ada Maria Costanza Vittoria", lastName: "Consultazione Genealogica Internazionale", birthDate: "1890", deathDate: "1960", place: "", deathPlace: "", partnerIds: [], childIds: [], inTree: true }];
    documents = [documentItem];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [{ id: sourceData.id, data: sourceData }],
      sourceRevisions: [],
      transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{ id: proofData.id, data: proofData }],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
       genealogyAssertions: [
         { id: "doc-assertion-fixture", documentId: documentItem.id, subjectPersonIds: ["doc-person-fixture"], revisionId: "doc-assertion-revision", version: 1, state: "active" },
         { id: "doc-autonomous-assertion-fixture", documentId: documentItem.id, subjectPersonIds: [], revisionId: "doc-autonomous-assertion-revision", version: 1, state: "active" }
       ],
        genealogyAssertionRevisions: [
          { id: "doc-assertion-revision-old", objectId: "doc-assertion-fixture", authorUid: "admin-fixture", createdAt: "2025-01-01T10:00:00.000Z", data: assertionData },
          { id: "doc-assertion-revision", objectId: "doc-assertion-fixture", authorUid: "admin-fixture", createdAt: "2026-01-01T10:00:00.000Z", data: assertionData },
          { id: "doc-autonomous-assertion-revision", objectId: "doc-autonomous-assertion-fixture", authorUid: "admin-fixture", createdAt: "2026-01-02T10:00:00.000Z", data: autonomousAssertionData }
       ], genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], documentPersonMentions: [], documentPersonMentionKeys: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionErrors.clear();
    genealogyCollectionsLoaded = new Set(["sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions", "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions", "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions", "genealogyProposals", "genealogyEvents", "documentPersonMentions", "documentPersonMentionKeys", "genealogyNotifications"]);
    currentUserProfile = { role: "admin" };
    renderGenealogyWorkspace();
  },
  openFromDirectory() {
    setView("directory");
    openStoredDocument(documents[0], "directory");
  },
  async openHeaderDocument(type = "Registre", title = undefined) {
    documents[0].type = type;
    if (title !== undefined) documents[0].title = title;
    await openStoredDocument(documents[0], "directory");
  },
  openHeaderSource() {
    closeDocumentPage();
    const item = genealogyWorkspaceItems().find(value => value.kind === "source" && value.record.id === "doc-source-fixture");
    if (item) renderSourcePage(item, { kind: "view", view: "documents" });
  },
  openHeaderProof() {
    closeDocumentPage();
    const item = genealogyWorkspaceItems().find(value => value.kind === "proof" && value.record.id === "doc-proof-fixture");
    if (item) renderProofPage(item, { kind: "view", view: "documents" });
  },
  async openFromPerson() {
    /* Chemin réel : fiche Personne → document mini-carte → visionneuse. */
    setView("directory");
    openPerson(people[0], "directory");
    setPersonSection("documents");
    $("firstName").value = "Ada modifiée";
    await openStoredDocument(documents[0], "person");
  },
  /* Le callback d'authentification peut vider les collections après le seed
     initial : on restaure le fixture juste avant l'ouverture, sans modifier
     les assertions de parcours. */
  ensureSeed() {
    if (!documents.length || !people.length || !genealogyRecords.sourceDocuments.length) this.seed();
  },
  debug() {
    return {
      view: activeView,
      authHidden: $("authScreen").hidden,
      syncText: $("syncText").textContent,
      documentsCount: documents.length,
      sourceCount: genealogyRecords.sourceDocuments.length,
      documentHidden: $("documentDetailView").hidden
    };
  },
  openFromArchives() {
    /* Chemin exact de l'action « Consulter » d'une fiche historique. */
    this.ensureSeed();
    const item = genealogyWorkspaceItems().find(value => value.kind === "legacy-source" && value.record.id === "doc-page-fixture");
    if (item) openGenealogyItem(item.kind, item.record.id);
    else openStoredDocument(documents[0], "archives");
  },
  openSourceFromPage() { openUnifiedSource("doc-page-fixture", "doc-source-fixture"); },
  openProofFromPage() { openUnifiedProof("doc-page-fixture", "doc-proof-fixture"); },
  openDocumentaryInfo() {
    renderDocumentaryInfoPage(documentaryInfoDetailFor("doc-assertion-fixture"), { kind: "document" });
  },
  /* R95-B : même composant de badge que sur les cartes Personne, rendu par
     la même fonction — comparaison directe sans navigation croisée. */
  personProofBadgeClass() {
    const record = genealogyRecords.genealogyProofs.find(value => value.id === "doc-proof-fixture");
    if (!record) return "";
    const holder = document.createElement("div");
    holder.innerHTML = personPageProofResearchTileMarkup(record);
    return holder.querySelector(".documentary-qualification")?.className || "";
  },
  documentaryHistoryMarkup(state) {
    genealogyCollectionsLoaded.add("genealogyAssertionRevisions");
    genealogyCollectionErrors.delete("genealogyAssertionRevisions");
    genealogyRecords.genealogyAssertionRevisions = [];
    if (state === "unavailable") genealogyCollectionErrors.set("genealogyAssertionRevisions", { description: "fixture test", code: "unavailable" });
    return documentaryInfoHistoryMarkup({ assertionId: "doc-assertion-fixture" });
  },
  transcribe() {
    const button = document.querySelector("#viewerDocumentDetails [data-transcribe-document]");
    if (button) button.click();
  },
  standalone(withPages = false) {
    documents[0].pages = withPages ? [{ id: "doc-page-direct", label: "Page 1", photographs: [{ id: "doc-photo-direct", preview: { dataUrl: "${svg}" } }] }] : [];
    genealogyRecords.sourceDocuments = [];
    genealogyRecords.genealogyProofs = [];
    genealogyCollectionErrors.delete("sourceDocuments");
    openStoredDocument(documents[0], "directory");
  },
  async openBrokenImage() {
    documents[0].mimeType = "image/jpeg";
    documents[0].externalUrl = location.origin + "/broken-image.jpg";
    documents[0].fileData = "";
    await openStoredDocument(documents[0], "directory");
  },
  state() {
    return {
      view: activeView,
      pageVisible: !$("documentDetailView").hidden,
      sourceVisible: !$("sourceDetailView").hidden,
      proofVisible: !$("proofDetailView").hidden,
      personOpen: $("personDialog").open,
      workshopVisible: !$("transcriptionWorkshopView").hidden,
      archiveVisible: !$("genealogyView").hidden,
      directoryVisible: !$("directoryView").hidden,
      title: $("viewerTitle").textContent,
      titleLabel: $("viewerTitle").getAttribute("aria-label"),
      documentPageCount: documents[0]?.pages?.length || 0,
      documentsCount: documents.length,
      sourceCount: genealogyRecords.sourceDocuments.length,
      proofCount: genealogyRecords.genealogyProofs.length,
      assertionState: genealogyRecords.genealogyAssertions.find(record => record.id === "doc-assertion-fixture")?.state,
      returnContext: documentPageReturnContext ? { ...documentPageReturnContext } : null,
      search: $("genealogySearch").value,
      filter: $("genealogyKindFilter").value,
      scrollY: window.scrollY,
      personName: $("firstName").value,
      personSection: activePersonSection,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      backHeight: $("documentMobileBackBtn").getBoundingClientRect().height,
      backLabel: $("documentMobileBackBtn").getAttribute("aria-label"),
      backVisibleLabel: (() => {
        const label = document.getElementById("documentPageBackBtn")?.querySelector(".dedicated-page-back-label");
        return label && label.getClientRects().length ? label.textContent : "";
      })(),
      mobileHeaderVisible: (() => { const header = $("documentMobileHeader"); return getComputedStyle(header).display !== "none" && header.getBoundingClientRect().height > 0; })(),
      mobileBackHeight: $("documentMobileBackBtn").getBoundingClientRect().height,
      mobileTitleCenterDelta: (() => { const box = $("documentMobileHeader").querySelector("strong").getBoundingClientRect(); return Math.round((box.left + box.right) / 2 - innerWidth / 2); })(),
      mobileMenuCenterDelta: (() => { const button = document.querySelector("#documentMobileActionsSlot .tile-context-toggle"); if (!button) return null; const box = button.getBoundingClientRect(); const back = $("documentMobileBackBtn").getBoundingClientRect(); return Math.round((back.left + back.right + box.left + box.right) / 2 - innerWidth); })(),
      contentBackDisplay: (() => {
        const row = document.querySelector("#documentDetailView .document-detail-return-row");
        return row ? getComputedStyle(row).display : "none";
      })(),
      desktopBackPresent: !!$("documentPageBackBtn"),
      backInsideHeader: !!document.querySelector("#documentMobileHeader #documentMobileBackBtn"),
      backUnderActions: true,
      backRightAligned: true,
      documentActionMenuVisible: !!document.querySelector("#documentPageActionsHost .document-actions-menu, #documentMobileActionsSlot .document-actions-menu"),
      documentActionMenuClosed: !document.querySelector("#documentPageActionsHost #documentPageActions[open], #documentMobileActionsSlot #documentPageActions[open]"),
      documentActionCount: document.querySelectorAll("#documentPageActionsHost [data-document-page-action], #documentMobileActionsSlot [data-document-page-action]").length,
      documentDownloadAvailable: !!document.querySelector('#documentPageActionsHost [data-document-page-action="download"], #documentMobileActionsSlot [data-document-page-action="download"]'),
      tileMenuOpen: $("documentPageActions")?.open || false,
      returnRowPresent: !!document.querySelector("#documentDetailView .document-detail-return-row"),
      categoryBadgeText: $("viewerCategoryBadge").textContent,
      categoryBadgeHidden: $("viewerCategoryBadge").hidden,
      viewerMessage: $("viewerMessage").textContent,
      viewerMessageVisible: !$("viewerMessage").hidden,
      imageVisible: !$("viewerImage").hidden,
      imageControlsVisible: !$("viewerImageControls").hidden,
      categoryBadgeRowHidden: $("viewerCategoryBadgeRow").hidden,
      categoryBadgeRowRect: (() => { const rect = $("viewerCategoryBadgeRow").getBoundingClientRect(); return { y: rect.y, height: rect.height }; })(),
      titleRect: (() => { const rect = $("viewerTitle").getBoundingClientRect(); return { y: rect.y, bottom: rect.bottom }; })(),
      subtitleAbsent: !document.getElementById("viewerSubtitle"),
      imageVisible: !$("viewerImage").hidden,
      pageWidth: $("documentDetailView").getBoundingClientRect().width,
      pageMaxHeight: getComputedStyle($("documentDetailView")).maxHeight,
      pageBorderRadius: getComputedStyle($("documentDetailView")).borderRadius,
      titleWhiteSpace: getComputedStyle($("viewerTitle")).whiteSpace,
      titleOverflow: getComputedStyle($("viewerTitle")).textOverflow,
      tabsAbsent: !document.querySelector(".document-detail-tabs"),
      infoToggleVisible: getComputedStyle($("viewerDetailsBtn")).display !== "none",
      infoHidden: $("viewerDocumentDetails").hidden,
      infoVisible: getComputedStyle($("viewerDocumentDetails")).display !== "none",
      headerClass: $("documentDetailView").querySelector("header").className,
      detailsOverflowY: getComputedStyle($("viewerDocumentDetails")).overflowY,
      readerOverflowY: getComputedStyle($("viewerImageViewport")).overflowY,
      workshopBackVisible: !!document.getElementById("workshopBackBtn")?.getClientRects().length,
      workshopBackLabel: document.getElementById("workshopBackBtn")?.textContent.replace(/\s+/g, " ").trim() || "",
      workshopMenuInHeader: !!document.querySelector(".transcription-workshop-header #workshopActionsMenu"),
      workshopMenuInSlot: !!document.querySelector("#transcriptionMobileActionsSlot #workshopActionsMenu"),
      workshopCtaHeight: Math.round(document.getElementById("workshopModeBtn")?.getBoundingClientRect().height || 0),
      workshopCtaHidden: document.getElementById("workshopModeBtn")?.hidden ?? true,
      workshopTitleBelowBack: (() => {
        const title = document.getElementById("workshopPageHeading");
        const back = document.getElementById("workshopBackBtn");
        if (!title || !back) return false;
        return title.getBoundingClientRect().top >= back.getBoundingClientRect().bottom - 1;
      })(),
      workshopMenuInPanel: !!document.querySelector("#workshopPanelRight #workshopActionsMenu"),
      workshopTitle: $("workshopPageHeading").textContent,
      workshopTitleWraps: getComputedStyle($("workshopPageHeading")).whiteSpace === "normal",
      workshopBreadcrumbAbsent: !document.querySelector(".transcription-workshop-breadcrumb"),
      workshopNavigationDisplay: getComputedStyle(document.querySelector(".topbar .main-nav")).display,
      workshopBrandDisplay: getComputedStyle(document.querySelector(".topbar .brand")).display,
      workshopHorizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      workshopHeaderClass: $("transcriptionWorkshopView").querySelector("header").className,
      workshopLossBannerPresent: !!$("workshopLossWarning")
    };
  },
  settle() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
};
/* Le callback d'authentification arrive après show() et réafficherait l'écran de
   connexion par-dessus la page, interceptant les clics : neutralisé ici, le test
   masquant lui-même cet écran. */
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

test("V89 ciblé : suppression d’un document lié ne retire ni ses liens ni ses justificatifs", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const dialogs = [];
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("gstatic.com")
      ? route.continue()
      : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show("directory"); window.__documentPageTest.seed(); });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    const before = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(before.documentsCount, 1);
    assert.equal(before.sourceCount, 1);
    assert.equal(before.proofCount, 1);
    await page.locator("#documentPageActionsBtn").click();
    await page.waitForFunction(() => document.getElementById("documentPageActions")?.open === true);
    const menuActions = await page.locator("#documentPageActionsMenu [data-document-page-action]").evaluateAll(nodes =>
      nodes.map(node => node.dataset.documentPageAction));
    assert.deepEqual(menuActions, ["download", "delete"],
      "supprimer le document est distinct du retrait d’un lien ou d’un justificatif");
    await page.locator('#documentPageActionsMenu [data-document-page-action="delete"]').click();
    await page.waitForFunction(() => document.getElementById("toastMessage").textContent.includes("référencé"));
    const after = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(dialogs.length, 0, "une suppression référencée est refusée avant confirmation destructive");
    assert.equal(after.documentsCount, 1, "le document original est conservé");
    assert.equal(after.sourceCount, before.sourceCount, "la référence Source n’est pas dissociée par une tentative de suppression");
    assert.equal(after.proofCount, before.proofCount, "le justificatif reste distinct et présent");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("la page Document restitue ses origines et conserve les parcours métier", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/broken-image.jpg")) {
      return route.fulfill({ status: 200, contentType: "image/jpeg", body: "not-an-image" });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const errors = [];
  const browserDialogs = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => { browserDialogs.push(dialog.message()); await dialog.dismiss(); });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    try { await page.waitForFunction(() => typeof window.__documentPageTest === "object", { timeout: 10000 }); }
    catch { throw new Error(`Hooks navigateur absents : ${errors.join(" | ")}`); }
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });

    /* Archives → Document → Archives : filtres et défilement restaurés. */
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "3000px";
      document.getElementById("genealogyView").append(spacer);
      document.getElementById("genealogySearch").value = "registre";
      document.getElementById("genealogyKindFilter").value = "legacy-documents";
      window.scrollTo({ top: 700, behavior: "instant" });
    });
    const archiveScroll = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.__documentPageTest.openFromArchives());
    try { await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden); }
    catch (error) {
      const diagnostic = await page.evaluate(() => ({
        state: window.__documentPageTest.state(),
        visibleDialogs: [...document.querySelectorAll("dialog[open]")].map(dialog => dialog.id),
        ...window.__documentPageTest.debug()
      }));
      throw new Error(`${error.message}; erreurs applicatives : ${errors.join(" | ")}; état : ${JSON.stringify(diagnostic)}`);
    }
    /* L'aperçu est chargé de façon asynchrone après l'ouverture de la page :
       on attend son montage avant de lire l'état, sans relâcher l'assertion. */
    await page.waitForFunction(() => { const img = document.getElementById("viewerImage"); return !img.hidden && img.naturalWidth > 0; });
    let state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, true, "page Document ouverte depuis Archives");
    assert.equal(state.backLabel, "Retour aux archives", "destination du Retour annoncée accessible");
    assert.match(state.backVisibleLabel, /^Retour\s+\S/, "lien Retour rétabli en haut à droite sur desktop, libellé contextuel");
    assert.equal(state.desktopBackPresent, true, "le lien Retour de la fiche Document existe sur desktop");
    assert.equal(state.returnRowPresent, true, "rangée Retour au-dessus de l’en-tête");
    assert.equal(state.categoryBadgeText, "Registre", "badge de catégorie renseigné");
    assert.equal(state.categoryBadgeHidden, false, "badge visible quand la catégorie existe");
    assert.equal(state.categoryBadgeRowRect.height > 0, true, "rangée de catégorie visible sur la ligne du titre");
    assert.ok(state.categoryBadgeRowRect.y >= state.titleRect.y && state.categoryBadgeRowRect.y < state.titleRect.bottom, "badge à droite du titre principal, centré verticalement");
    assert.equal(state.subtitleAbsent, true, "aucun sous-titre sous le titre Document (lot G)");
    assert.ok(state.headerClass.includes("dedicated-page-header"), "en-tête Document partagé");
    assert.equal(state.imageVisible, true, "aperçu du document chargé");
    assert.equal(await page.locator("#viewerBreadcrumb").count(), 0, "fil d’Ariane supprimé de la fiche Document");
    assert.equal(await page.locator("#viewerTitle").textContent(), "Registre de consultation paroissial de la commune de Palermo — année 1891", "titre personnalisé prioritaire");
     assert.equal(await page.locator("#viewerEditBtn").textContent(), "Modifier", "CTA Modifier dans l’en-tête");
      const documentResearchHeadings = await page.locator("#viewerDocumentDetailsContent .person-detail-research-group > h5").allTextContents();
      assert.deepEqual(documentResearchHeadings, ["Justificatifs", "Informations documentaires"],
        "R95 : les deux catégories non vides sont ordonnées et titrées dans la fiche Document");
      assert.equal(await page.locator("#viewerDocumentDetailsContent").getByRole("heading", { name: "Recherches", exact: true }).textContent(), "Recherches",
        "R95-A : l'en-tête unifié porte le titre Recherches");
      assert.equal(await page.locator("#viewerDocumentDetailsContent [data-collect-from-document]").innerText(), "Ajouter",
        "R95-A : le point d'entrée de collecte est nommé Ajouter");
      assert.equal(await page.locator("#documentAnalysisState").getAttribute("aria-label"), "État de l’analyse",
        "R95-A : le sélecteur conserve un nom accessible explicite");
      assert.deepEqual(await page.locator("#documentAnalysisState option").allTextContents(),
        ["À analyser", "Analyse en cours", "Analyse terminée"], "R95-A : libellés lisibles sans changer les valeurs internes");
      assert.deepEqual(await page.locator("#documentAnalysisState option").evaluateAll(options => options.map(option => option.value)),
        ["not-started", "in-progress", "exploited"], "R95-A : valeurs métier persistées inchangées");
     const documentaryCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
     assert.match(await documentaryCard.innerText(), /Lieu\s*:\s*Orino/);
     assert.match(await documentaryCard.innerText(), /Aucune association à un fait/,
       "R95 : une personne associée sans fait n’est pas assimilée à une information sans personne");
     assert.doesNotMatch(await documentaryCard.innerText(), /Confirme|Contredit/,
       "R95 : aucune qualification de justificatif artificielle sur un relevé");
     assert.equal(await documentaryCard.locator(".person-detail-research-chevron").count(), 1);
     assert.equal(await documentaryCard.locator("[data-assertion-edit], [data-assertion-retract], [data-documentary-info-reconcile]").count(), 0,
       "R95 : les actions ne surchargent pas la carte de consultation");
     const autonomousCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-autonomous-assertion-fixture"]');
     assert.match(await autonomousCard.innerText(), /Aucune personne associée/,
       "R95 : une information sans personne est indiquée explicitement");
     await mkdir(captureDir, { recursive: true });
     for (const width of [1440, 768, 320, 375, 390]) {
       await page.setViewportSize({ width, height: 900 });
       await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
       if (width <= 760 && await page.locator("#documentUnifiedLayout").evaluate(node => node.classList.contains("is-details-collapsed"))) {
         await page.locator("#viewerDetailsBtn").click();
       }
       for (const card of [documentaryCard, autonomousCard, page.locator('#viewerDocumentDetailsContent [data-unified-proof-card="doc-proof-fixture"]')]) {
         const box = await card.boundingBox();
         assert.ok(box && box.width >= 44 && box.height >= 44,
           `R95 : carte utilisable au viewport ${width}px (${JSON.stringify(box)})`);
         assert.ok(box.x >= -1 && box.x + box.width <= width + 1,
           `R95 : carte contenue dans le viewport ${width}px (${JSON.stringify(box)})`);
       }
       assert.ok(await page.locator("#viewerDocumentDetailsContent .person-detail-research-chevron").count() >= 2,
         `R95 : chevrons de consultation présents au viewport ${width}px`);
     }
     await page.setViewportSize({ width: 1280, height: 900 });
     await documentaryCard.scrollIntoViewIfNeeded();
     await page.screenshot({ path: join(captureDir, "T2-document-informations-justificatifs.png"), animations: "disabled" });
     await documentaryCard.click();
     await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
     assert.match(await page.locator("#proofPageContent").innerText(), /Orino/,
       "R95 : le chevron ouvre le détail de l’information exacte");
     await page.locator("#proofPageActions summary").click();
      assert.ok(await page.locator('#proofPageActionsMenu [data-assertion-retract="doc-assertion-fixture"]').count() >= 1,
       "R95 : retirer reste accessible depuis le détail");
      assert.ok(await page.locator('#proofPageActionsMenu [data-documentary-info-reconcile="doc-assertion-fixture"]').count() >= 1,
        "R95 : rattacher à un fait reste accessible depuis le détail");
      assert.equal(await page.locator('#proofPageActionsMenu [data-assertion-edit="doc-assertion-fixture"]').count(), 0,
        "R95-C : aucune action Modifier redondante ne subsiste dans le menu");
      const revise = page.locator("#proofPageReviseBtn");
      assert.equal(await revise.isVisible(), true, "R95-C : Réviser est une action principale du détail");
      await page.locator("#proofPageActions summary").click();
      await page.locator("#proofPageTitle").click();
      assert.equal(await page.locator("#proofPageActions").evaluate(node => node.open), false,
        "R98 : le clic extérieur ferme le menu du détail");
      await page.locator("#proofPageActions summary").click();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#proofPageActions").evaluate(node => node.open), false,
        "R98 : Échap ferme le menu du détail");
      await revise.click();
      assert.equal(await page.locator("#personAttestationDialog").isVisible(), true,
        "R95-C : Réviser ouvre le formulaire mutualisé sans étape intermédiaire");
      assert.equal(await page.locator("#collectedComposerValue").inputValue(), "Orino",
        "R95-C : le formulaire est prérempli avec la valeur documentaire réelle");
      await page.evaluate(() => { window.confirm = () => true; });
      await page.locator("#closePersonAttestationDialogBtn").click();
      await page.locator("#proofPageActions summary").click();
      await page.locator('#proofPageActionsMenu [data-assertion-retract="doc-assertion-fixture"]').click();
      assert.equal(await page.locator("#documentaryRetractionDialog").isVisible(), true,
        "R100 : Retirer l’information ouvre la confirmation de l’application");
      const retractionMessage = await page.locator("#documentaryRetractionMessage").textContent();
      assert.match(retractionMessage, /Lieu : Orino/);
      assert.match(retractionMessage, /historique seront conservés/);
      assert.match(retractionMessage, /ni une dissociation de personne.*ni le retrait.*ni une suppression définitive/);
      await page.locator("#documentaryRetractionDialog").getByRole("button", { name: "Annuler" }).click();
      assert.equal(await page.locator("#documentaryRetractionDialog").isVisible(), false,
        "R100 : Annuler ferme sans persister");
      assert.equal((await page.evaluate(() => window.__documentPageTest.state())).assertionState, "active",
        "R100 : Annuler laisse l’information active");
      const historyDates = await page.locator("#proofPageContent #proofPageHistoryTitle + ol time").evaluateAll(nodes => nodes.map(node => node.textContent));
      assert.deepEqual(historyDates, ["01/01/2025", "01/01/2026"],
        "R95-D : les révisions réelles sont affichées dans l’ordre chronologique");
      await page.locator("#proofPageBackBtn").click();
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      const proofCard = page.locator('#viewerDocumentDetailsContent [data-unified-proof-card="doc-proof-fixture"]');
     assert.match(await proofCard.innerText(), /Naissance\s*:\s*1891/,
       "R95 : la carte de justificatif montre le fait et sa valeur attestée");
     assert.match(await proofCard.innerText(), /Ada Maria/);
      assert.match(await proofCard.innerText(), /Confirme/,
        "R95-B : la carte de justificatif affiche la qualification probatoire");
     await proofCard.click();
     await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
     assert.match(await page.locator("#proofPageTitle").innerText(), /Naissance/,
       "R95 : le chevron ouvre le détail du justificatif sélectionné");
     await page.locator("#proofPageBackBtn").click();
     await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
     assert.equal(await page.locator("#viewerDetailsExpandBtn").getAttribute("aria-label"), "Masquer les informations", "action annoncée lorsque le panneau desktop est ouvert");
    assert.equal(await page.locator("#viewerDetailsExpandBtn use").getAttribute("href"), "#icon-chevron-right", "chevron vers la droite lorsque le panneau est ouvert");
    await page.click("#viewerDetailsExpandBtn");
    await page.waitForFunction(() => document.getElementById("documentUnifiedLayout").classList.contains("is-details-collapsed"));
    assert.equal(await page.locator("#viewerDetailsExpandBtn").getAttribute("aria-label"), "Afficher les informations", "action annoncée lorsque le panneau desktop est fermé");
    assert.equal(await page.locator("#viewerDetailsExpandBtn use").getAttribute("href"), "#icon-chevron-left", "chevron vers la gauche lorsque le panneau est fermé");
    await page.click("#viewerDetailsExpandBtn");
    await page.waitForFunction(() => !document.getElementById("documentUnifiedLayout").classList.contains("is-details-collapsed"));
    await page.click("#documentPageActionsBtn");
    await page.waitForFunction(() => document.getElementById("documentPageActions")?.open === true);
    await page.waitForFunction(() => document.getElementById("documentPageActionsBtn")?.getAttribute("aria-expanded") === "true");
    assert.equal(await page.locator("#documentPageActionsBtn").getAttribute("aria-expanded"), "true", "état accessible du menu synchronisé");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("documentPageActions")?.open === false);
    await page.click("#documentPageActionsBtn");
    await page.waitForFunction(() => document.getElementById("documentPageActions")?.open === true);
    await page.waitForFunction(() => document.getElementById("documentPageActionsBtn")?.getAttribute("aria-expanded") === "true");
    assert.equal(await page.locator('#documentPageActionsMenu [data-document-page-action="download"]').isVisible(), true, "téléchargement présent uniquement dans le menu ouvert");
    const documentDownloadPromise = page.waitForEvent("download");
    await page.click('#documentPageActionsMenu [data-document-page-action="download"]');
    assert.equal((await documentDownloadPromise).suggestedFilename(), "registre.jpg", "téléchargement du fichier original avec son nom");
    assert.equal(await page.locator("#documentPageActions").evaluate(menu => menu.open), false, "menu refermé après le téléchargement");
    await page.click("#documentPageActionsBtn");
    await page.waitForFunction(() => document.getElementById("documentPageActions")?.open === true);
    await page.click('#documentMobileActionsSlot [data-document-page-action="delete"], #documentPageActionsHost [data-document-page-action="delete"]');
    await page.waitForFunction(() => document.getElementById("toastMessage").textContent.includes("référencé"));
    assert.equal(browserDialogs.length, 0, "un document associé est bloqué avant la confirmation destructive");
    assert.equal((await page.evaluate(() => window.__documentPageTest.state())).documentsCount, 1, "le document lié reste présent sans écriture");
    await page.click("#viewerEditBtn");
    await page.waitForSelector("#documentDialog[open]");
    assert.equal(await page.locator("#documentDialogTitle").textContent(), "Modifier le document", "CTA Modifier ouvre la modale existante");
    await page.click('[data-close="documentDialog"]');
    await page.waitForFunction(() => !document.getElementById("documentDialog").open);
    await page.waitForFunction(() => document.getElementById("viewerImage").naturalWidth > 0);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.returnContext?.view, "genealogy", `contexte Archives restauré avant Échap : ${JSON.stringify({ view: state.view, returnContext: state.returnContext })}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("documentDetailView").hidden);
    /* Le scroll se restaure dans un rAF : on attend sa stabilisation. */
    const restored = await page.evaluate(async expected => {
      let last = window.scrollY;
      for (let attempt = 0; attempt < 90; attempt++) {
        if (Math.abs(window.scrollY - expected) <= 2) return { scrollY: window.scrollY, stable: true };
        last = window.scrollY;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return { scrollY: last, stable: false };
    }, archiveScroll);
    const restoredScroll = restored.scrollY;
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.archiveVisible, true, `retour aux Archives : ${JSON.stringify({ view: state.view, directoryVisible: state.directoryVisible, search: state.search, filter: state.filter })}`);
    assert.equal(state.search, "registre");
    assert.equal(state.filter, "legacy-documents");
    assert.ok(Math.abs(restoredScroll - archiveScroll) <= 2, `défilement restauré (${restoredScroll}/${archiveScroll})`);
    await page.evaluate(() => window.__documentPageTest.openFromArchives());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("documentDetailView").hidden);
    await page.evaluate(() => window.__documentPageTest.show("documents"));
    await page.waitForFunction(() => !document.getElementById("documentsView").hidden);

    /* Personne → Document → retour Personne : section et brouillon restaurés. */
    await page.evaluate(() => window.__documentPageTest.openFromPerson());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.returnContext.kind, "person", "contexte Personne capturé");
    assert.equal(state.backLabel, "Retour à la personne", "Retour du Document précise la fiche Personne");
    assert.equal(state.personOpen, false, "la fiche Personne est refermée pour la page");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#personDialog[open]");
    await page.waitForTimeout(80);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.personOpen, true, "fiche Personne restaurée");
    assert.equal(state.personSection, "documents", "section Documents restaurée");
    assert.equal(state.personName, "Ada modifiée", "brouillon de la fiche restauré");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDialog").open);

    /* Document → Source → retour Document ; Document → Preuve → retour Document. */
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    await page.evaluate(() => window.__documentPageTest.openSourceFromPage());
    await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);
    assert.match(await page.locator("#sourcePageBreadcrumb").innerText(), /Documents[\s\S]*Registre[\s\S]*Source du registre/);
    await page.click("#sourcePageBackBtn");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, true, "retour à la page Source appelante depuis l'origine");
    await page.evaluate(() => window.__documentPageTest.openProofFromPage());
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageBreadcrumb").innerText(), /Documents[\s\S]*Registre[\s\S]*Naissance/);
    await page.click("#proofPageBackBtn");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, true, "retour à la page Document depuis la Preuve");
    assert.ok(state.returnContext, "contexte d'origine de la page conservé à travers Source et Preuve");

    /* Document → Atelier → retour Document (contexte de page conservé). */
    await page.evaluate(() => window.__documentPageTest.transcribe());
    await page.waitForFunction(() => !document.getElementById("transcriptionWorkshopView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, false, "l'atelier remplace la page");
    assert.equal(state.workshopBackVisible, true, "lien Retour textuel visible dans l’en-tête de l’Atelier");
    assert.match(state.workshopBackLabel, /^←?\s*Retour\s+\S/, "libellé contextuel du lien Retour");
    assert.equal(state.workshopTitleBelowBack, true, "titre du document sous le lien Retour dans l’Atelier");
    assert.equal(state.workshopMenuInHeader, true, "menu « … » unique dans l’en-tête de l’Atelier");
    assert.equal(state.workshopMenuInPanel, false, "menu « … » quitté le panneau de transcription");
    assert.ok(state.workshopHeaderClass.includes("dedicated-page-header"), "en-tête partagé de l’Atelier");
    assert.equal(state.workshopLossBannerPresent, false, "aucun bandeau rouge redondant dans l’Atelier");
    await page.click("#workshopBackBtn");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, true, "retour à la page Document depuis l'atelier");
    assert.ok(state.returnContext, "retour de l'atelier conserve le contexte de la page");

    /* Échap : retour immédiat (ancien réflexe de fermeture du lecteur). */
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.pageVisible, false, "Échap ferme la page Document");
    assert.ok(state.personOpen || state.archiveVisible || state.directoryVisible, "Échap rend à l'origine capturée");

    /* Mobile : aucun débordement, cibles tactiles. */
    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    await page.waitForFunction(() => { const img = document.getElementById("viewerImage"); return !img.hidden && img.naturalWidth > 0; });
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.horizontalOverflow, false, "aucun débordement horizontal à 320px");
    assert.equal(state.pageWidth, 320, "la page Document utilise toute la largeur à 320px");
    assert.equal(state.pageMaxHeight, "none", "aucune hauteur maximale de modale à 320px");
    assert.equal(state.pageBorderRadius, "0px", "pas de coins de modale sur la page mobile");
    assert.ok(state.backHeight >= 44, `Retour ≥ 44px (${state.backHeight})`);
    assert.equal(state.backVisibleLabel, "", "retour mobile conservé sous forme de chevron, sans libellé ni doublon");
    assert.equal(state.backInsideHeader, true, "le Retour reste dans l’en-tête sur mobile");
    /* Header mobile harmonisé (modèle fiche Personne) : le chevron de la topbar
       est l'unique retour visible ; le Retour interne disparaît du contenu. */
    assert.equal(state.mobileHeaderVisible, true, "header mobile de consultation visible à 320px");
    assert.ok(state.mobileBackHeight >= 44, `chevron de retour ≥ 44px à 320px (${state.mobileBackHeight})`);
    assert.ok(Math.abs(state.mobileTitleCenterDelta) <= 1, `titre « La Nostra Storia » centré à 320px (${state.mobileTitleCenterDelta}px)`);
    assert.equal(state.contentBackDisplay, "none", "aucun Retour redondant dans le contenu à 320px");
    /* Lot G : plus d'onglets — volet Informations fermé par défaut sur mobile,
       ouvert par la bascule sous la visionneuse. */
    assert.equal(state.tabsAbsent, true, "aucun onglet Original/Informations à 320px");
    assert.equal(state.infoToggleVisible, true, "bascule Informations visible sous la visionneuse à 320px");
    assert.equal(state.infoVisible, false, "informations fermées par défaut à 320px");
    assert.equal(state.infoHidden, true, "volet replié à l'ouverture à 320px");
    assert.equal(await page.locator("#viewerImage").isVisible(), true, "le lecteur reste affiché à 320px");
    assert.equal(await page.locator("#viewerOriginalHeading").isVisible(), false, "libellé « Original » masqué sur mobile (lot corrections)");
    /* Correctif : le dépliage « Informations » amène le titre et le début du
       contenu dans la zone utile de l'écran, sans défilement manuel. La bascule
       est d'abord positionnée en bas pour reproduire un contenu ouvert sous la
       ligne de flottaison ; si le contenu est déjà visible, aucun déplacement
       n'est provoqué. */
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: "instant" });
      const toggle = document.getElementById("viewerDetailsBtn").getBoundingClientRect();
      window.scrollBy({ top: toggle.bottom - (window.innerHeight - 8), behavior: "instant" });
    });
    const preReveal = await page.evaluate(() => {
      const toggle = document.getElementById("viewerDetailsBtn").getBoundingClientRect();
      return { scrollY: window.scrollY, toggleBottom: Math.round(toggle.bottom), viewport: innerHeight };
    });
    await page.evaluate(() => document.getElementById("viewerDetailsBtn").click());
    assert.equal(await page.locator("#viewerDocumentDetails").isVisible(), true, "la bascule ouvre le volet Informations à 320px");
    await page.waitForFunction(() => {
      const panel = document.getElementById("viewerDocumentDetails");
      if (!panel || panel.hidden) return false;
      const header = document.querySelector(".topbar");
      const stickyBottom = header && getComputedStyle(header).position === "sticky" ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
      const top = panel.getBoundingClientRect().top;
      return top >= stickyBottom - 2 && top <= window.innerHeight - 64;
    }, undefined, { timeout: 4000 });
    const reveal = await page.evaluate(() => {
      const panel = document.getElementById("viewerDocumentDetails");
      const header = document.querySelector(".topbar");
      const stickyBottom = header && getComputedStyle(header).position === "sticky" ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
      return { scrollY: window.scrollY, panelTop: Math.round(panel.getBoundingClientRect().top), stickyBottom: Math.round(stickyBottom), viewport: innerHeight };
    });
    assert.ok(reveal.panelTop >= reveal.stickyBottom - 2, `titre « Informations » sous l’en-tête sticky (${reveal.panelTop} ≥ ${reveal.stickyBottom})`);
    assert.ok(reveal.panelTop <= reveal.viewport - 64, `début du contenu visible sans défilement manuel (${reveal.panelTop} ≤ ${reveal.viewport - 64})`);
    if (preReveal.toggleBottom > preReveal.viewport - 64) {
      assert.ok(reveal.scrollY > preReveal.scrollY, `défilement automatique vers le contenu sous la flottaison (${preReveal.scrollY} → ${reveal.scrollY})`);
    } else if (preReveal.toggleBottom <= preReveal.viewport - 76) {
      assert.equal(reveal.scrollY, preReveal.scrollY, "aucun déplacement lorsque le début du contenu est déjà visible");
    }
    const longPersonChip = await page.locator("#viewerDocumentDetails .document-unified-people .person-chip-consult").evaluate(button => {
      const name = button.querySelector("span");
      const style = getComputedStyle(button);
      return { buttonWidth: button.getBoundingClientRect().width, nameWidth: name.clientWidth, nameScrollWidth: name.scrollWidth, fontSize: style.fontSize, justify: style.justifyContent, align: style.alignItems, textAlign: style.textAlign, gap: style.gap, background: style.backgroundColor };
    });
    assert.ok(longPersonChip.buttonWidth > 0, "nom long affiché dans une pastille mobile");
    assert.ok(longPersonChip.nameScrollWidth <= longPersonChip.nameWidth + 1, "nom long renvoyé à la ligne sans débordement mobile");
    assert.ok(parseFloat(longPersonChip.fontSize) < 16, "typographie des personnes réduite et harmonisée sur mobile");
    assert.equal(longPersonChip.justify, "center", "groupe icône + nom centré horizontalement sur mobile");
    assert.equal(longPersonChip.align, "center", "contenu centré verticalement sur mobile");
    assert.equal(longPersonChip.textAlign, "center", "nom centré dans sa capsule mobile");
    assert.notEqual(longPersonChip.gap, "0px", "espacement constant entre icône et nom");
    assert.equal(longPersonChip.background, "rgb(243, 238, 229)", "fond grège commun des capsules de personnes");
    assert.equal(await page.locator("#viewerDocumentDetailsContent .document-file-details-mobile").count(), 1, "carte de détails fichier dédiée au mobile");
    assert.equal(await page.locator("#viewerDocumentDetailsContent .document-unified-facts--file").count(), 0, "ancienne carte fichier retirée du panneau");
    assert.deepEqual(await page.locator("#viewerFileMetadata > span").allTextContents(), ["JPEG", "registre.jpg"], "bandeau desktop limité aux métadonnées demandées");
    assert.equal(await page.locator(".document-transcription-card .document-transcription-progress-track").count(), 2, "progressions italienne et française visibles");
    /* Fermeture : aucun saut superflu — seul le recalage natif du défilement
       (si le volet occupait le bas de la page) reste admis. */
    const scrollBeforeDetailsClose = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => document.getElementById("viewerDetailsBtn").click());
    assert.equal(await page.locator("#viewerDocumentDetails").isHidden(), true, "la bascule referme le volet à 320px");
    const detailsCloseState = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
      scrollY: window.scrollY,
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    })))));
    assert.ok(Math.abs(detailsCloseState.scrollY - Math.min(scrollBeforeDetailsClose, detailsCloseState.maxScroll)) <= 1,
      `fermeture sans saut de défilement (${scrollBeforeDetailsClose} → ${detailsCloseState.scrollY}, max ${detailsCloseState.maxScroll})`);
    assert.equal(state.subtitleAbsent, true, "aucun sous-titre résiduel à 320px");
    assert.equal(state.titleWhiteSpace, "normal", "titre Document long renvoyé à la ligne à 320px");
    assert.equal(state.titleLabel, state.title, "titre complet accessible à 320px");
    await page.setViewportSize({ width: 390, height: 844 });
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.horizontalOverflow, false, "aucun débordement horizontal à 390px");
    assert.equal(state.pageWidth, 390, "la page Document utilise toute la largeur à 390px");
    assert.equal(state.pageMaxHeight, "none", "aucune hauteur maximale de modale à 390px");
    assert.equal(state.tabsAbsent, true, "aucun onglet Original/Informations à 390px");
    assert.equal(state.infoToggleVisible, true, "bascule Informations visible à 390px");
    assert.equal(state.infoHidden, true, "informations fermées par défaut à 390px");
    /* Détails du fichier dans le panneau Informations mobile. */
    await page.click("#viewerDetailsBtn");
    assert.equal(await page.locator("#viewerDocumentDetails").isVisible(), true, "la bascule ouvre le volet Informations à 390px");
    assert.equal(await page.locator("#viewerDocumentDetailsContent .document-file-details-mobile").last().isVisible(), true, "Détails du fichier en dernière carte mobile");
    assert.equal(await page.locator("#viewerFileMetadata").isVisible(), false, "aucun bandeau de métadonnées sous la visionneuse mobile");
    await page.click("#viewerDetailsBtn");
    assert.equal(await page.locator("#viewerDocumentDetails").isHidden(), true, "la bascule referme le volet à 390px");
    assert.equal(await page.locator("#viewerImage").isVisible(), true, "le lecteur reste affiché à 390px");
    assert.equal(await page.locator("#viewerOriginalHeading").isVisible(), false, "libellé « Original » masqué jusqu'à 760px");
    assert.equal(state.titleWhiteSpace, "normal", "titre long renvoyé à la ligne à 390px");
    assert.equal(state.titleLabel, state.title, "titre complet accessible à 390px");
    for (const [width, height] of [[320, 844], [390, 844], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.__documentPageTest.transcribe());
      await page.waitForFunction(() => !document.getElementById("transcriptionWorkshopView").hidden);
      state = await page.evaluate(() => window.__documentPageTest.state());
      assert.equal(state.workshopHorizontalOverflow, false, `Atelier sans débordement à ${width}px`);
      assert.equal(state.workshopBackVisible, width > 760, `lien Retour visible sur desktop, masqué sur mobile (${width}px)`);
      assert.equal(state.workshopMenuInHeader, width > 760, `menu « … » dans l’en-tête desktop, dans le header dédié sur mobile (${width}px)`);
      assert.equal(state.workshopMenuInSlot, width <= 760, `menu « … » dans l’en-tête dédié sur mobile (${width}px)`);
      assert.equal(state.workshopTitleBelowBack, true, `titre du document sous le lien Retour à ${width}px`);
      if (!state.workshopCtaHidden) assert.ok(state.workshopCtaHeight >= 44, `CTA vert ≥ 44 px à ${width}px (${state.workshopCtaHeight}px)`);
      assert.equal(state.workshopTitleWraps, true, `titre du document autorise les retours à la ligne à ${width}px`);
      assert.equal(state.workshopBreadcrumbAbsent, true, `fil d’Ariane supprimé de l’atelier à ${width}px`);
      assert.equal(state.workshopNavigationDisplay, "none", `navigation générale masquée dans l’atelier (${width}px)`);
      /* Logo et compte masqués dans l’en-tête dédié mobile (modèle fiche Document). */
      assert.equal(state.workshopBrandDisplay === "none", width <= 760, `identité de marque en en-tête desktop, masquée sur mobile (${width}px)`);
      if (width >= 981) {
        await page.click("#workshopBackBtn");
        await page.waitForFunction(() => document.getElementById("transcriptionWorkshopView").hidden && !document.getElementById("documentDetailView").hidden);
      } else {
        /* L'en-tête dédié porte le retour contextualisé sur mobile. */
        await page.click("#transcriptionMobileBackBtn");
        await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    state = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(state.tabsAbsent, true, "aucun onglet Original/Informations sur ordinateur");
    /* Image affichée : le head Original était déjà masqué sur desktop (règle
       antérieure) — le lot corrections n'a rien changé de ce côté. */
    assert.equal(await page.locator("#viewerOriginalHeading").isVisible(), false, "head « Original » masqué pour une image, desktop inchangé");
    assert.equal(state.infoVisible, true, "panneau Informations desktop reste visible");
    assert.equal(state.detailsOverflowY, "visible", "les Informations suivent le défilement naturel de la page");
    const desktopLongPerson = await page.locator("#viewerDocumentDetails .document-unified-people .person-chip-consult").evaluate(button => {
      const name = button.querySelector("span");
      const style = getComputedStyle(button);
      return { nameWidth: name.clientWidth, nameScrollWidth: name.scrollWidth, fontSize: style.fontSize, justify: style.justifyContent, align: style.alignItems, textAlign: style.textAlign, background: style.backgroundColor };
    });
    assert.ok(desktopLongPerson.nameScrollWidth <= desktopLongPerson.nameWidth + 1, "nom long renvoyé à la ligne sans débordement desktop");
    assert.ok(parseFloat(desktopLongPerson.fontSize) < 16, "typographie des personnes réduite et harmonisée sur desktop");
    assert.equal(desktopLongPerson.justify, "center", "groupe icône + nom centré horizontalement sur desktop");
    assert.equal(desktopLongPerson.align, "center", "contenu centré verticalement sur desktop");
    assert.equal(desktopLongPerson.textAlign, "center", "nom centré dans sa capsule desktop");
    assert.equal(desktopLongPerson.background, "rgb(243, 238, 229)", "fond grège commun sur desktop");

    /* Comparaison géométrique des trois en-têtes aux largeurs mobile et desktop. */
    const headerMeasure = viewId => page.evaluate(id => {
      const view = document.getElementById(id);
      const header = view.querySelector(".dedicated-page-header");
      const actions = header.querySelector(".dedicated-page-actions-row")?.getBoundingClientRect() || null;
      const backElement = header.querySelector(".dedicated-page-back");
      const back = backElement?.getBoundingClientRect() || null;
      const crumb = (id === "documentDetailView" ? header.querySelector(".document-detail-title-group") : header.querySelector(".consultation-breadcrumb")).getBoundingClientRect();
      const rect = header.getBoundingClientRect();
      const mobileHeaderId = { sourceDetailView: "sourceMobileHeader", proofDetailView: "proofMobileHeader", documentDetailView: "documentMobileHeader" }[id];
      const mobileHeader = document.getElementById(mobileHeaderId);
      const mobileBack = mobileHeader.querySelector(".detail-mobile-back").getBoundingClientRect();
      const mobileActions = mobileHeader.querySelector("#documentMobileActionsSlot .tile-context-toggle")?.getBoundingClientRect() || null;
      const titleBox = mobileHeader.querySelector("strong").getBoundingClientRect();
      const returnRow = backElement?.closest(".document-detail-return-row") || null;
      return { actionBackGap: actions && back ? back.y - actions.bottom : null, rightInset: back ? rect.right - back.right : null, leftInset: back ? back.left - rect.left : null, returnCenterDelta: back ? Math.abs((back.y + back.height / 2) - (crumb.y + crumb.height / 2)) : null, returnFontSize: backElement ? getComputedStyle(backElement).fontSize : null, height: rect.height, contentBackDisplay: backElement ? getComputedStyle(returnRow || backElement).display : "none", backAboveTitle: back && crumb ? back.bottom <= crumb.y + 1 : null, mobileBackHeight: mobileBack.height, mobileHeaderVisible: getComputedStyle(mobileHeader).display !== "none", mobileTitleCenterDelta: Math.round((titleBox.left + titleBox.right) / 2 - innerWidth / 2), mobileActionSymmetryDelta: mobileActions ? Math.round((mobileBack.left + mobileBack.right + mobileActions.left + mobileActions.right) / 2 - innerWidth) : null, documentBackPresent: id === "documentDetailView" && !!backElement };
    }, viewId);
    for (const width of [320, 375, 390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.__documentPageTest.openHeaderSource());
      await page.evaluate(() => window.__documentPageTest.settle());
      const sourceGeometry = await headerMeasure("sourceDetailView");
      assert.equal(await page.locator(".topbar .main-nav").evaluate(element => getComputedStyle(element).display), "none", `navigation masquée dans Source à ${width}px`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `aucun débordement horizontal dans Source à ${width}px`);
      await page.evaluate(() => window.__documentPageTest.openHeaderProof());
      await page.evaluate(() => window.__documentPageTest.settle());
      const proofGeometry = await headerMeasure("proofDetailView");
      assert.equal(await page.locator(".topbar .main-nav").evaluate(element => getComputedStyle(element).display), "none", `navigation masquée dans Preuve à ${width}px`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `aucun débordement horizontal dans Preuve à ${width}px`);
      await page.evaluate(() => window.__documentPageTest.openHeaderDocument("Autre"));
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      await page.evaluate(() => window.__documentPageTest.settle());
      const documentGeometry = await headerMeasure("documentDetailView");
      assert.equal(await page.locator(".topbar .main-nav").evaluate(element => getComputedStyle(element).display), "none", `navigation masquée dans Document à ${width}px`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `aucun débordement horizontal dans Document à ${width}px`);
      for (const [name, geometry] of [["Source", sourceGeometry], ["Preuve", proofGeometry], ["Document", documentGeometry]]) {
        if (width <= 760) {
          /* Header mobile harmonisé : le Retour interne disparaît, le chevron
             de la topbar prend le relais (modèle fiche Personne). */
          assert.equal(geometry.mobileHeaderVisible, true, `${width}px : header mobile de consultation visible pour ${name}`);
          assert.equal(geometry.contentBackDisplay, "none", `${width}px : aucun Retour redondant dans le contenu de ${name}`);
          assert.ok(geometry.mobileBackHeight >= 44, `${width}px : chevron de ${name} ≥ 44 px (${geometry.mobileBackHeight}px)`);
          assert.ok(Math.abs(geometry.mobileTitleCenterDelta) <= 1, `${width}px : titre centré pour ${name} (${geometry.mobileTitleCenterDelta}px)`);
          if (name === "Document") assert.ok(Math.abs(geometry.mobileActionSymmetryDelta) <= 1, `${width}px : menu ⋯ symétrique au Retour (${geometry.mobileActionSymmetryDelta}px) ${JSON.stringify(geometry.mobileActionBoxes)}`);
        } else {
          if (name === "Document") {
            assert.ok(geometry.leftInset >= -1 && geometry.leftInset <= 3, `${width}px : Retour de ${name} aligné à gauche (${geometry.leftInset}px)`);
            assert.equal(geometry.documentBackPresent, true, `${width}px : lien Retour rétabli dans la fiche Document desktop`);
            assert.equal(geometry.backAboveTitle, true, `${width}px : Retour au-dessus du titre dans la fiche Document`);
            assert.equal(geometry.returnFontSize, "14px", `${width}px : Retour Document en 14 px`);
          } else {
            assert.ok(geometry.rightInset >= -1 && geometry.rightInset <= 3, `${width}px : Retour de ${name} aligné à droite (${geometry.rightInset}px)`);
            assert.ok(geometry.returnCenterDelta <= 1, `${width}px : Retour de ${name} centré sur le fil (${geometry.returnCenterDelta}px)`);
            assert.equal(geometry.returnFontSize, "14px", `${width}px : Retour de ${name} en 14 px`);
          }
        }
      }
      const menuHost = width <= 760 ? "#documentMobileActionsSlot" : "#documentPageActionsHost";
      assert.equal(await page.locator(`${menuHost} #documentPageActions`).count(), 1, `${width}px : menu ⋯ dans son emplacement d’en-tête`);
      assert.equal(await page.locator("#viewerEditBtn").count(), 1, `${width}px : CTA Modifier unique dans l’en-tête`);
      if (width <= 760) {
        assert.equal(await page.locator("#viewerCategoryBadgeRow #viewerEditBtn").count(), 1, `${width}px : Modifier sur la ligne de la capsule de type`);
        const mobileTitleAndCategory = await page.evaluate(() => {
          const title = document.getElementById("viewerTitle").getBoundingClientRect();
          const row = document.getElementById("viewerCategoryBadgeRow").getBoundingClientRect();
          const badge = document.getElementById("viewerCategoryBadge").getBoundingClientRect();
          const edit = document.getElementById("viewerEditBtn").getBoundingClientRect();
          return { titleBottom: title.bottom, rowTop: row.top, badgeCenter: badge.top + badge.height / 2, editCenter: edit.top + edit.height / 2, editRight: edit.right, rowRight: row.right };
        });
        assert.ok(mobileTitleAndCategory.rowTop >= mobileTitleAndCategory.titleBottom - 1, `${width}px : titre sur sa ligne avant badge/actions`);
        if (!state.categoryBadgeHidden) assert.ok(Math.abs(mobileTitleAndCategory.badgeCenter - mobileTitleAndCategory.editCenter) <= 2, `${width}px : badge et Modifier sur la même ligne (${JSON.stringify(mobileTitleAndCategory)})`);
        assert.ok(mobileTitleAndCategory.editRight <= mobileTitleAndCategory.rowRight + 1, `${width}px : CTA Modifier reste dans l’en-tête`);
      }
      assert.equal(await page.locator(`${menuHost} #documentPageActions`).evaluate(menu => menu.open), false, `${width}px : menu fermé par défaut`);
      assert.equal(await page.locator(`${menuHost} [data-document-page-action="download"]`).count(), 1, `${width}px : téléchargement seulement dans le menu fermé`);
      // Menu ouvert : entièrement contenu dans le viewport, ordre imposé.
      await page.click(`${menuHost} #documentPageActionsBtn`);
      await page.waitForFunction(host => document.querySelector(`${host} #documentPageActions`)?.open === true, menuHost);
      const openMenuBox = await page.locator(`${menuHost} #documentPageActionsMenu`).boundingBox();
      assert.ok(openMenuBox.x >= -0.5 && openMenuBox.x + openMenuBox.width <= width + 0.5,
        `${width}px : menu intégralement visible sans rognage (${JSON.stringify(openMenuBox)})`);
      const menuOrder = await page.locator(`${menuHost} #documentPageActionsMenu [role="menuitem"], ${menuHost} #documentPageActionsMenu [role="separator"]`)
        .evaluateAll(nodes => nodes.map(node => node.id || node.getAttribute("role")));
      assert.deepEqual(menuOrder, ["downloadDocumentBtn", "separator", "deleteDocumentFromPageBtn"],
        `${width}px : ordre Télécharger, séparateur, Supprimer`);
      await page.click(`${menuHost} #documentPageActionsBtn`);
      await page.waitForFunction(host => document.querySelector(`${host} #documentPageActions`)?.open === false, menuHost);
      const categoryState = await page.evaluate(() => ({
        breadcrumb: document.querySelector("#documentDetailView .consultation-breadcrumb"),
        title: document.getElementById("viewerTitle").getBoundingClientRect(),
        badge: document.getElementById("viewerCategoryBadge").getBoundingClientRect(),
        header: document.querySelector("#documentDetailView .document-detail-header").getBoundingClientRect()
      }));
      assert.equal(categoryState.breadcrumb, null, `${width}px : fil d’Ariane supprimé de la fiche Document`);
      if (width <= 760) assert.ok(categoryState.badge.y >= categoryState.title.bottom, `${width}px : « Autre » sous le titre`);
      else assert.ok(categoryState.badge.y >= categoryState.title.y && categoryState.badge.y < categoryState.title.bottom, `${width}px : « Autre » à droite du titre, centré verticalement`);
      assert.ok(categoryState.badge.bottom <= categoryState.header.bottom, `${width}px : badge contenu dans l'en-tête`);
      assert.ok(documentGeometry.height <= (width <= 390 ? 175 : 220), `${width}px : en-tête Document reste compact (${documentGeometry.height}px)`);
      const returnLabels = await page.evaluate(() => {
        const button = document.getElementById("documentPageBackBtn");
        return {
          contentBackPresent: Boolean(button),
          contentBackVisible: Boolean(button && button.getClientRects().length),
          contentBackLabel: button?.querySelector(".dedicated-page-back-label")?.textContent || "",
          mobileAria: document.getElementById("documentMobileBackBtn").getAttribute("aria-label")
        };
      });
      assert.equal(returnLabels.contentBackPresent, true, `${width}px : bouton Retour présent dans la fiche`);
      assert.equal(returnLabels.contentBackVisible, width > 760, `${width}px : Retour visible sur desktop, masqué derrière le chevron mobile`);
      if (width > 760) assert.match(returnLabels.contentBackLabel, /^Retour\s+\S/, `${width}px : libellé contextuel du Retour desktop`);
      assert.notEqual(returnLabels.mobileAria, "Retour", `${width}px : nom accessible contextuel conservé sur le bouton mobile existant`);

      if (width === 320) {
        await page.evaluate(() => window.__documentPageTest.openHeaderDocument("Autre", ""));
        assert.equal(await page.locator("#viewerTitle").textContent(), "registre.jpg", "nom de fichier utilisé quand le titre personnalisé est absent");
        await page.evaluate(() => window.__documentPageTest.openHeaderDocument("Autre", "Registre de consultation paroissial de la commune de Palermo — année 1891"));
      }

      await page.evaluate(() => window.__documentPageTest.openHeaderDocument(""));
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      await page.evaluate(() => window.__documentPageTest.settle());
      state = await page.evaluate(() => window.__documentPageTest.state());
      assert.equal(state.categoryBadgeHidden, true, `${width}px : badge absent sans catégorie`);
      assert.equal(state.categoryBadgeRowHidden, width > 760, `${width}px : seule la ligne du CTA est conservée sur mobile`);
      if (width > 760) assert.equal(state.categoryBadgeRowRect.height, 0, `${width}px : aucun espace réservé sans catégorie sur desktop`);
    }
    /* Document autonome : sans Source ni Preuve, « Commencer une
       transcription » initialise automatiquement la page portée par le
       Document — plus aucune confirmation intermédiaire. L'écriture Firestore
       est bloquée par le harnais : le parcours doit échouer proprement, sans
       modale, sans atelier ouvert et avec le CTA réarmé pour un nouvel essai. */
    await page.evaluate(() => window.__documentPageTest.standalone(false));
    await page.click("#viewerDocumentDetails [data-transcribe-document]");
    assert.equal(await page.locator("#transcriptionPageInitDialog").count(), 0, "aucune modale d’initialisation dans le balisage");
    /* État de chargement visible pendant l'opération, puis réarmement du CTA
       à l'échec de l'écriture (Firestore bloqué par le harnais). */
    await page.waitForFunction(() => document.querySelector("#viewerDocumentDetails [data-transcribe-document]")?.getAttribute("aria-busy") === "true", undefined, { timeout: 5000 });
    await page.waitForFunction(() => !document.querySelector("#viewerDocumentDetails [data-transcribe-document]")?.getAttribute("aria-busy"), undefined, { timeout: 15000 });
    const initOutcome = await page.evaluate(() => ({
      workshopHidden: document.getElementById("transcriptionWorkshopView").hidden,
      ctaText: document.querySelector("#viewerDocumentDetails [data-transcribe-document]")?.textContent.trim() || "",
      ctaDisabled: document.querySelector("#viewerDocumentDetails [data-transcribe-document]")?.disabled ?? null,
      documentPageCount: window.__documentPageTest.state().documentPageCount
    }));
    assert.equal(initOutcome.workshopHidden, true, "aucun atelier ouvert sur un échec d’initialisation");
    assert.equal(initOutcome.documentPageCount, 0, "aucune page créée localement sans écriture confirmée");
    assert.equal(initOutcome.ctaDisabled, false, "CTA réarmé pour une nouvelle tentative");
    assert.match(initOutcome.ctaText, /Commencer une transcription/, "libellé du CTA restauré après l’échec");
    /* Parcours nominal : une page directe existante ouvre l'atelier sans
       passer par la moindre confirmation. */
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__documentPageTest.standalone(true));
    await page.click("#viewerDocumentDetails [data-transcribe-document]");
    await page.waitForFunction(() => !document.getElementById("transcriptionWorkshopView").hidden);
    assert.equal(await page.evaluate(() => window.__documentPageTest.state().workshopVisible), true, "page existante : ouverture directe de l’atelier");
    assert.equal(await page.locator("#transcriptionPageInitDialog").count(), 0, "aucune modale pendant l’ouverture de l’atelier");
    await page.click("#workshopBackBtn");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.__documentPageTest.standalone(true));
    await page.click("#viewerDetailsBtn");
    await page.click("#viewerDocumentDetails [data-transcribe-document]");
    await page.waitForFunction(() => !document.getElementById("transcriptionWorkshopView").hidden);
    const standaloneState = await page.evaluate(() => window.__documentPageTest.state());
    assert.deepEqual([standaloneState.sourceCount, standaloneState.proofCount], [0, 0], "l’atelier fonctionne sans Source ni Preuve");
    assert.equal(await page.locator("#transcriptionPageInitDialog").count(), 0, "toujours aucune modale d’initialisation sur mobile");
    /* Une ressource image illisible ne laisse ni écran vide ni commandes
       d’image inutilisables ; l’original reste téléchargeable. */
    await page.evaluate(() => window.__documentPageTest.openBrokenImage());
    await page.waitForFunction(() => {
      const message = document.getElementById("viewerMessage");
      return !message.hidden && message.textContent.includes("aperçu de cette image est indisponible");
    }, undefined, { timeout: 10000 });
    const brokenImageState = await page.evaluate(() => window.__documentPageTest.state());
    assert.equal(brokenImageState.imageVisible, false, "image illisible masquée");
    assert.equal(brokenImageState.imageControlsVisible, false, "commandes de zoom masquées pour l’image illisible");
    assert.ok((await page.locator("#viewerExternalBtn").getAttribute("href"))?.endsWith("/broken-image.jpg"),
      "la référence au fichier original reste disponible au téléchargement");
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("R95-D/R98 : états d’historique vides ou indisponibles et focus clavier des menus", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });

    const historyStates = await page.evaluate(() => ({
      empty: window.__documentPageTest.documentaryHistoryMarkup("empty"),
      unavailable: window.__documentPageTest.documentaryHistoryMarkup("unavailable")
    }));
    assert.match(historyStates.empty, /Aucune révision historique disponible/,
      "R95-D : une collection chargée sans révision produit un état vide explicite");
    assert.match(historyStates.unavailable, /temporairement indisponible/,
      "R95-D : une erreur de chargement est distincte de l’absence de révision");

    await page.evaluate(() => window.__documentPageTest.openDocumentaryInfo());
    const desktopSummary = page.locator("#proofPageActions summary");
    await desktopSummary.click();
    const menuPresentation = await page.locator("#proofPageActionsMenu").evaluate(menu => ({
      borderStyle: getComputedStyle(menu).borderTopStyle,
      rowHeights: [...menu.querySelectorAll("button")].map(button => button.getBoundingClientRect().height),
      rowBorders: [...menu.querySelectorAll("button")].map(button => getComputedStyle(button).borderTopWidth)
    }));
    assert.equal(menuPresentation.borderStyle, "solid", "R98 : le menu possède un conteneur extérieur bordé");
    assert.ok(menuPresentation.rowHeights.length > 0 && menuPresentation.rowHeights.every(height => height >= 44),
      `R98 : les lignes menu desktop ont une cible d’au moins 44 px (${menuPresentation.rowHeights.join(",")})`);
    assert.ok(menuPresentation.rowBorders.every(width => width === "0px"),
      "R98 : les entrées ne portent pas de bordure individuelle");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#proofPageActionsMenu").evaluate(menu => menu.contains(document.activeElement)), true,
      "R98 : la navigation clavier place le focus dans les actions du menu");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#proofPageActions").evaluate(node => node.open), false,
      "R98 : Échap ferme le menu desktop");
    assert.equal(await desktopSummary.evaluate(node => node === document.activeElement), true,
      "R98 : Échap restitue le focus au déclencheur desktop");

    await page.setViewportSize({ width: 375, height: 812 });
    const mobileMenu = page.locator("#proofMobileActions");
    const mobileSummary = mobileMenu.locator("summary");
    await mobileSummary.click();
    const mobileRows = await mobileMenu.locator("button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
    assert.ok(mobileRows.length > 0 && mobileRows.every(height => height >= 44),
      `R98 : les lignes menu mobile simulé ont une cible d’au moins 44 px (${mobileRows.join(",")})`);
    await page.keyboard.press("Tab");
    assert.equal(await mobileMenu.evaluate(menu => menu.contains(document.activeElement)), true,
      "R98 : la navigation clavier place le focus dans les actions du menu mobile");
    await page.keyboard.press("Escape");
    assert.equal(await mobileMenu.evaluate(node => node.open), false,
      "R98 : Échap ferme le menu mobile");
    assert.equal(await mobileSummary.evaluate(node => node === document.activeElement), true,
      "R98 : Échap restitue le focus au déclencheur mobile");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("T4 : le détail Document ne déborde pas aux largeurs de référence après le point d’arrêt historique", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });
    /* Attente de l’initialisation complète (callback d’authentification et
       listeners) avant la première ouverture : évite un ouverture avortée. */
    await page.waitForFunction(() => !document.getElementById("topbar").hidden
      && document.getElementById("authScreen").hidden);
    await page.evaluate(() => window.__documentPageTest.settle());

    /* Le parcours complet s’arrête au toast historique avant ces contrôles :
       on les rejoue ici sur le même fixture, sans modifier le test historique. */
    for (const width of [1440, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.__documentPageTest.openFromDirectory());
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      await page.waitForFunction(() => { const img = document.getElementById("viewerImage"); return !img.hidden && img.naturalWidth > 0; });
      await page.evaluate(() => window.__documentPageTest.settle());
      const state = await page.evaluate(() => window.__documentPageTest.state());
      assert.equal(state.horizontalOverflow, false, `aucun débordement horizontal du document à ${width}px`);
      assert.equal(state.pageWidth, width, `la page Document utilise toute la largeur à ${width}px`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `aucun débordement du document à ${width}px`);
      if (width <= 390) {
        assert.equal(state.infoToggleVisible, true, `bascule Informations visible à ${width}px`);
        assert.equal(state.tabsAbsent, true, `aucun onglet Original/Informations à ${width}px`);
        assert.equal(state.pageMaxHeight, "none", `aucune hauteur maximale de modale à ${width}px`);
        assert.equal(state.mobileHeaderVisible, true, `header mobile de consultation visible à ${width}px`);
        assert.ok(state.mobileBackHeight >= 44, `chevron de retour ≥ 44 px à ${width}px (${state.mobileBackHeight}px)`);
        assert.ok(state.backHeight >= 44, `Retour ≥ 44 px à ${width}px (${state.backHeight}px)`);
        assert.ok(Math.abs(state.mobileTitleCenterDelta) <= 1,
          `titre centré à ${width}px (${state.mobileTitleCenterDelta}px)`);
        assert.equal(state.titleWhiteSpace, "normal", `titre Document long renvoyé à la ligne à ${width}px`);
        assert.equal(state.titleLabel, state.title, `titre complet accessible à ${width}px`);
        /* R95-A : l’en-tête Recherches reste lisible une fois le volet ouvert. */
        if (await page.locator("#viewerDetailsBtn").isVisible()
          && await page.locator("#documentUnifiedLayout").evaluate(node => node.classList.contains("is-details-collapsed"))) {
          await page.locator("#viewerDetailsBtn").click();
          await page.waitForFunction(() => !document.getElementById("documentUnifiedLayout").classList.contains("is-details-collapsed"));
        }
        const researchHead = await page.locator("#viewerDocumentDetailsContent .document-unified-section-head")
          .filter({ has: page.locator("h4", { hasText: /^Recherches$/ }) }).first().evaluate(head => {
          const rect = head.getBoundingClientRect();
          const title = head.querySelector("h4")?.getBoundingClientRect();
          const action = head.querySelector("[data-collect-from-document]")?.getBoundingClientRect();
          const stateBox = head.querySelector(".document-analysis-state")?.getBoundingClientRect();
          return {
            contained: rect.left >= -1 && rect.right <= innerWidth + 1,
            titleText: head.querySelector("h4")?.textContent ?? "",
            titleContained: !!title && title.left >= -1 && title.right <= innerWidth + 1,
            actionContained: !action || (action.left >= -1 && action.right <= innerWidth + 1),
            stateContained: !stateBox || (stateBox.left >= -1 && stateBox.right <= innerWidth + 1),
            actionHeight: action ? Math.round(action.height) : 0
          };
        });
        assert.equal(researchHead.titleText, "Recherches", `titre Recherches présent à ${width}px`);
        assert.equal(researchHead.contained, true, `en-tête Recherches contenu à ${width}px`);
        assert.equal(researchHead.titleContained, true, `titre Recherches contenu à ${width}px`);
        assert.equal(researchHead.actionContained, true, `action Ajouter contenue à ${width}px`);
        assert.equal(researchHead.stateContained, true, `état de l’analyse contenu à ${width}px`);
        if (researchHead.actionHeight) assert.ok(researchHead.actionHeight >= 44,
          `action Ajouter ≥ 44 px à ${width}px (${researchHead.actionHeight}px)`);
      }
    }

    /* Vues Source et Preuve, atteintes après l’arrêt historique : R95/R98 ont
       modifié leurs actions de détail, on vérifie l’absence de débordement. */
    for (const width of [1440, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.__documentPageTest.openFromDirectory());
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      await page.evaluate(() => window.__documentPageTest.openHeaderSource());
      await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `aucun débordement dans Source à ${width}px`);
      await page.evaluate(() => window.__documentPageTest.openProofFromPage());
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `aucun débordement dans Preuve à ${width}px`);
    }
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

/* ── V80 / mission 001L : tests ciblés T1 à T3 ───────────────────────────── */

test("T1 : badge probatoire des cartes Document et ordre du menu détail (R95-B, R98)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);

    const proofCard = page.locator('#viewerDocumentDetailsContent [data-unified-proof-card="doc-proof-fixture"]');
    await proofCard.scrollIntoViewIfNeeded();
    const badgeState = await proofCard.evaluate(card => {
      const rectOf = node => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, centerY: (rect.top + rect.bottom) / 2 };
      };
      const qualification = card.querySelector(".person-detail-research-qualification");
      const badge = qualification?.querySelector(".documentary-qualification");
      const documentLine = card.querySelector(".person-detail-research-document");
      return {
        badgeText: badge?.textContent || "",
        badgeClass: badge?.className || "",
        badgeInDocumentLine: Boolean(documentLine?.querySelector(".documentary-qualification")),
        information: rectOf(card.querySelector(".person-detail-research-information")),
        qualification: rectOf(qualification),
        action: rectOf(card.querySelector(".person-detail-research-action"))
      };
    });
    assert.equal(badgeState.badgeText, "Confirme",
      "R95-B : la carte de justificatif de la fiche Document affiche la qualification probatoire réelle");
    assert.equal(badgeState.badgeInDocumentLine, false,
      "R95-B : le badge n'est plus posé dans la ligne du nom, sous la valeur");
    const personBadgeClass = await page.evaluate(() => window.__documentPageTest.personProofBadgeClass());
    assert.ok(personBadgeClass.includes("documentary-qualification"),
      "harnais : la carte Personne rend bien le badge de référence");
    assert.equal(badgeState.badgeClass, personBadgeClass,
      "R95-B : composant de badge identique à celui des cartes Personne");
    assert.ok(badgeState.qualification.left >= badgeState.information.right - 1,
      `R95-B : le badge occupe la colonne de qualification après la ligne de valeur (${JSON.stringify(badgeState)})`);
    assert.ok(badgeState.qualification.right <= badgeState.action.left + 1,
      "R95-B : le badge reste avant le chevron de consultation");
    assert.ok(Math.abs(badgeState.qualification.centerY - badgeState.action.centerY) <= 2,
      "R95-B : le badge est centré verticalement avec la zone d'action");

    const infoCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
    await infoCard.scrollIntoViewIfNeeded();
    await infoCard.click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageActions summary").click();
    const menuOrder = await page.locator("#proofPageActionsMenu button").evaluateAll(buttons => buttons.map(button =>
      button.hasAttribute("data-documentary-info-reconcile") ? "rattacher"
        : button.hasAttribute("data-assertion-retract") ? "retirer" : "autre"));
    assert.deepEqual(menuOrder, ["rattacher", "retirer"],
      "R98 : le menu détail présente Rattacher à un fait avant l'action destructive Retirer l'information");
    const menuRows = await page.locator("#proofPageActionsMenu button")
      .evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
    assert.ok(menuRows.length === 2 && menuRows.every(height => height >= 44),
      `R98 : les deux lignes du menu ont une cible d'au moins 44 px (${menuRows.join(",")})`);

    const captureDirV80 = process.env.MISSION_001L_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001l-captures";
    await mkdir(captureDirV80, { recursive: true });
    await page.screenshot({ path: join(captureDirV80, "T1-badge-cartes-et-menu-detail.png"), animations: "disabled" });
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("T2 : la révision enregistrée synchronise valeur et historique sans rechargement (R95-C, R95-D)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => {
      window.__documentPageTest.show();
      window.__documentPageTest.seed();
      window.__v80Marker = "avant-revision";
    });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    const infoCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
    await infoCard.scrollIntoViewIfNeeded();
    await infoCard.click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageHistoryTitle").innerText(), /\(2\)/,
      "R95-D : l'historique de départ affiche les deux révisions réelles");

    await page.locator("#proofPageReviseBtn").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#collectedComposerValue").inputValue(), "Orino",
      "R95-C : le formulaire mutualisé est prérempli avec la valeur documentaire réelle");
    /* Ouverture sur l'étape Documents (comportement existant du formulaire
       commun) : l'information est déjà sélectionnée, on poursuit vers la
       saisie puis le récapitulatif. */
    await page.locator('#personAttestationDialog [data-collection-next]').click();
    await page.waitForFunction(() => !document.getElementById("collectionInformations").hidden);
    await page.locator("#collectedComposerValue").fill("Orino V80 — relevé");
    await page.locator("#collectedComposerNormalizedValue").fill("Orino V80");
    await page.locator('#personAttestationDialog [data-collection-next]').click();
    await page.waitForFunction(() => !document.querySelector('#personAttestationDialog [data-journey-attestation-save]').hidden);
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.waitForFunction(() => document.getElementById("proofPageContent").innerText.includes("Orino V80"));

    assert.equal(await page.evaluate(() => window.__v80Marker), "avant-revision",
      "R95-C : la nouvelle valeur est visible sans aucun rechargement de page");
    assert.match(await page.locator("#proofPageContent").innerText(), /mention originale/i,
      "R95-C : la valeur documentaire d'origine reste affichée à côté de la nouvelle valeur");
    assert.match(await page.locator("#proofPageHistoryTitle").innerText(), /\(3\)/,
      "R95-D : la nouvelle révision apparaît immédiatement avec le compteur actualisé");
    assert.equal(await page.locator("#proofPageHistoryTitle + ol time").count(), 3,
      "R95-D : les trois révisions sont listées dans l'ordre chronologique");
    assert.match(await page.locator("#toastMessage").innerText(), /Information modifiée/,
      "R95-C : l'enregistrement de la révision est confirmé");

    const captureDirV80 = process.env.MISSION_001L_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001l-captures";
    await mkdir(captureDirV80, { recursive: true });
    await page.screenshot({ path: join(captureDirV80, "T2-revision-valeur-historique.png"), animations: "disabled" });
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("T3 : le retrait réussi ferme la confirmation et retourne au document d'origine (R100)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => {
      window.__documentPageTest.show();
      window.__documentPageTest.seed();
      window.__v80Marker = "avant-retrait";
    });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    const infoCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
    await infoCard.scrollIntoViewIfNeeded();
    await infoCard.click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageActions summary").click();
    await page.locator('#proofPageActionsMenu [data-assertion-retract="doc-assertion-fixture"]').click();
    await page.waitForFunction(() => document.getElementById("documentaryRetractionDialog").open);
    const message = await page.locator("#documentaryRetractionMessage").textContent();
    assert.match(message, /Lieu : Orino/, "R100 : la confirmation nomme l'information concernée");
    assert.match(message, /ni une dissociation de personne/, "R100 : la confirmation distingue les opérations voisines");

    await page.locator("#documentaryRetractionConfirmBtn").click();
    await page.waitForFunction(() => !document.getElementById("documentaryRetractionDialog").open);
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    assert.equal(await page.evaluate(() => window.__v80Marker), "avant-retrait",
      "R100 : le retour au document se fait sans rechargement de page");
    assert.match(await page.locator("#toastMessage").innerText(), /Information retirée/,
      "R100 : le message de confirmation est conservé après la fermeture de la modale");
    assert.equal((await page.evaluate(() => window.__documentPageTest.state())).assertionState, "retracted",
      "R100 : le retrait est réellement appliqué à l'information");
    assert.equal(await page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]').count(), 0,
      "R100 : la rubrique Recherches du document est actualisée, l'information retirée n'y figure plus");
    assert.equal(await page.evaluate(() => !document.getElementById("proofDetailView").hidden), false,
      "R100 : le détail retiré ne reste pas affiché");

    const captureDirV80 = process.env.MISSION_001L_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001l-captures";
    await mkdir(captureDirV80, { recursive: true });
    await page.screenshot({ path: join(captureDirV80, "T3-retour-document-apres-retrait.png"), animations: "disabled" });
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});


/* ── V81 / mission 001M : tests ciblés T1 (Document) et T3 ─────────────────── */

test("V81-T1 : alignements des capsules Document et survols homogènes (R95-B, R101)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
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
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);

    const proofCard = page.locator('#viewerDocumentDetailsContent [data-unified-proof-card="doc-proof-fixture"]');
    const infoCard = page.locator('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
    await proofCard.scrollIntoViewIfNeeded();

    /* R95-B : mesures DOM réelles (pas des noms de classes). */
    const measureCards = async () => page.evaluate(() => {
      const cardOf = selector => document.querySelector(selector);
      const rect = node => node ? node.getBoundingClientRect() : null;
      const proof = cardOf('#viewerDocumentDetailsContent [data-unified-proof-card="doc-proof-fixture"]');
      const info = cardOf('#viewerDocumentDetailsContent [data-view-documentary-info="doc-assertion-fixture"]');
      const state = card => {
        const chevron = card.querySelector(".person-detail-research-chevron");
        const badge = card.querySelector(".person-detail-research-qualification .documentary-qualification");
        const action = card.querySelector(".person-detail-research-action");
        const qualification = card.querySelector(".person-detail-research-qualification");
        const cardRect = rect(card);
        const chevronRect = rect(chevron);
        return {
          card: cardRect, chevron: chevronRect, action: rect(action),
          badge: badge ? rect(badge) : null,
          qualification: qualification ? rect(qualification) : null,
          badgeInDocumentLine: Boolean(card.querySelector(".person-detail-research-document .documentary-qualification"))
        };
      };
      return { proof: state(proof), info: state(info) };
    });

    const desktop = await measureCards();
    const proofGap = desktop.proof.card.right - desktop.proof.chevron.right;
    assert.ok(proofGap >= 4 && proofGap <= 24,
      `R95-B : le chevron du justificatif est au plus près du bord droit, marge intérieure respectée (${proofGap.toFixed(1)} px)`);
    assert.equal(desktop.proof.badgeInDocumentLine, false,
      "R95-B : le badge n'est pas dans la ligne du nom");
    assert.ok(desktop.proof.badge, "R95-B : le justificatif porte son badge de qualification");
    const badgeToChevron = desktop.proof.chevron.left - desktop.proof.badge.right;
    assert.ok(badgeToChevron >= -1 && badgeToChevron <= 16,
      `R95-B : le badge est immédiatement avant le chevron (${badgeToChevron.toFixed(1)} px)`);
    const chevronAxis = Math.abs(desktop.proof.chevron.left + desktop.proof.chevron.width / 2
      - (desktop.info.chevron.left + desktop.info.chevron.width / 2));
    assert.ok(chevronAxis <= 2,
      `R95-B : axe vertical des chevrons identique avec et sans badge (${chevronAxis.toFixed(1)} px)`);
    const infoGap = desktop.info.card.right - desktop.info.chevron.right;
    assert.ok(infoGap >= 4 && infoGap <= 24,
      `R95-B : le chevron de l'information occupe la même position de droite (${infoGap.toFixed(1)} px)`);
    assert.equal(desktop.info.badge, null,
      "R95-B : aucun espace réservé à un badge inexistant sur l'information documentaire");
    assert.ok(Math.abs((desktop.proof.chevron.top + desktop.proof.chevron.height / 2)
      - (desktop.proof.card.top + desktop.proof.card.height / 2)) <= 8,
      "R95-B : le chevron est centré verticalement dans la capsule");

    /* Tablette : mêmes alignements. */
    await page.setViewportSize({ width: 768, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await proofCard.scrollIntoViewIfNeeded();
    const tablet = await measureCards();
    const tabletAxis = Math.abs(tablet.proof.chevron.left + tablet.proof.chevron.width / 2
      - (tablet.info.chevron.left + tablet.info.chevron.width / 2));
    assert.ok(tabletAxis <= 2,
      `R95-B : axe des chevrons identique en tablette (${tabletAxis.toFixed(1)} px)`);
    assert.ok(tablet.proof.card.right - tablet.proof.chevron.right <= 24,
      `R95-B : chevron proche du bord en tablette (${(tablet.proof.card.right - tablet.proof.chevron.right).toFixed(1)} px)`);

    /* Mobile : badge en bas à gauche, chevron à droite centré verticalement. */
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (await page.locator("#documentUnifiedLayout").evaluate(node => node.classList.contains("is-details-collapsed"))) {
      await page.locator("#viewerDetailsBtn").click();
      await page.waitForFunction(() => !document.getElementById("documentUnifiedLayout").classList.contains("is-details-collapsed"));
    }
    await proofCard.scrollIntoViewIfNeeded();
    const mobile = await measureCards();
    assert.ok(mobile.proof.badge && mobile.proof.badge.left < mobile.proof.card.right - 40
      && mobile.proof.badge.top > mobile.proof.chevron.top,
      `R95-B mobile : le badge reste en bas à gauche (${JSON.stringify(mobile.proof.badge)})`);
    assert.ok(Math.abs((mobile.proof.chevron.top + mobile.proof.chevron.height / 2)
      - (mobile.proof.card.top + mobile.proof.card.height / 2)) <= 8,
      "R95-B mobile : le chevron est centré verticalement dans la capsule");
    const mobileAxis = Math.abs(mobile.proof.chevron.left + mobile.proof.chevron.width / 2
      - (mobile.info.chevron.left + mobile.info.chevron.width / 2));
    assert.ok(mobileAxis <= 2,
      `R95-B mobile : axe des chevrons identique (${mobileAxis.toFixed(1)} px)`);

    /* R101 : survol homogène au token de référence sur les capsules Document. */
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const hoverState = async locator => {
      await locator.scrollIntoViewIfNeeded();
      await locator.hover();
      await page.waitForTimeout(250);
      return locator.evaluate(card => {
        const style = getComputedStyle(card);
        return {
          backgroundColor: style.backgroundColor,
          borderColor: style.borderTopColor,
          boxShadow: style.boxShadow,
          transitionProperty: style.transitionProperty,
          transitionDuration: style.transitionDuration,
          transform: style.transform,
          cursor: style.cursor
        };
      });
    };
    const rootTokens = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return {
        strong: root.getPropertyValue("--color-border-strong").trim(),
        surface: root.getPropertyValue("--color-surface").trim(),
        medium: root.getPropertyValue("--shadow-medium").trim()
      };
    });
    const toRgb = hex => {
      const value = hex.replace("#", "");
      const full = value.length === 3 ? value.split("").map(c => c + c).join("") : value;
      const num = parseInt(full, 16);
      return `rgb(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255})`;
    };
    /* R101 (V82) : référence V80 — bordure renforcée + ombre portée
       `--shadow-medium`, sans changement de couleur de fond. La valeur d'ombre
       est normalisée par le navigateur : elle est mesurée sur une sonde
       alimentée par le token lui-même. */
    const expectedShadow = await page.evaluate(token => {
      const probe = document.createElement("div");
      probe.style.boxShadow = token;
      document.body.append(probe);
      const value = getComputedStyle(probe).boxShadow;
      probe.remove();
      return value;
    }, rootTokens.medium);
    const expected = { background: toRgb(rootTokens.surface), border: toRgb(rootTokens.strong), shadow: expectedShadow };
    for (const [name, locator] of [["justificatif", proofCard], ["information", infoCard]]) {
      const rest = await locator.evaluate(card => getComputedStyle(card).backgroundColor);
      assert.equal(rest, expected.background,
        `R101 Document : couleur au repos inchangée sur le ${name} (${rest})`);
      const hover = await hoverState(locator);
      assert.equal(hover.backgroundColor, expected.background,
        `R101 Document : aucun changement de fond au survol, comme la référence V82 sur le ${name} (${hover.backgroundColor})`);
      assert.equal(hover.borderColor, expected.border,
        `R101 Document : bordure de survol homogène à la référence sur le ${name} (${hover.borderColor})`);
      assert.equal(hover.boxShadow, expected.shadow,
        `R101 Document : ombre de survol identique à la référence V80 (--shadow-medium) sur le ${name} (${hover.boxShadow})`);
      assert.equal(hover.transform, "none",
        `R101 Document : aucun déplacement au survol sur le ${name} (${hover.transform})`);
      assert.equal(hover.transitionDuration.split(",")[0].trim(), "0s",
        `R101 Document : aucune animation de survol sur le ${name}, comme la référence (${hover.transitionDuration})`);
      assert.equal(hover.cursor, "pointer",
        `R101 Document : curseur de navigation conservé sur le ${name} (${hover.cursor})`);
    }

    await proofCard.scrollIntoViewIfNeeded();
    const captureDirV81 = process.env.MISSION_001M_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001m-captures";
    await mkdir(captureDirV81, { recursive: true });
    await page.screenshot({ path: join(captureDirV81, "T1-capsules-document-desktop.png"), animations: "disabled" });

    /* Contrôles responsive ciblés des zones modifiées : dimensions,
       alignements et absence de débordement aux largeurs de référence, plus
       un contrôle représentatif en paysage mobile. */
    for (const [width, height] of [[1440, 900], [768, 900], [390, 844], [375, 812], [320, 740], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (width <= 760 && await page.locator("#documentUnifiedLayout").evaluate(node => node.classList.contains("is-details-collapsed"))) {
        await page.locator("#viewerDetailsBtn").click();
        await page.waitForFunction(() => !document.getElementById("documentUnifiedLayout").classList.contains("is-details-collapsed"));
      }
      await proofCard.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      const responsive = await measureCards();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `R95-B : aucun débordement horizontal à ${width}px (${overflow}px)`);
      const axis = Math.abs(responsive.proof.chevron.left + responsive.proof.chevron.width / 2
        - (responsive.info.chevron.left + responsive.info.chevron.width / 2));
      assert.ok(axis <= 2,
        `R95-B : axe des chevrons identique avec et sans badge à ${width}px (${axis.toFixed(1)} px)`);
      if (width >= 761) {
        assert.ok(responsive.proof.card.right - responsive.proof.chevron.right <= 24,
          `R95-B : chevron proche du bord à ${width}px (${(responsive.proof.card.right - responsive.proof.chevron.right).toFixed(1)} px)`);
      } else {
        assert.ok(Math.abs((responsive.proof.chevron.top + responsive.proof.chevron.height / 2)
          - (responsive.proof.card.top + responsive.proof.card.height / 2)) <= 8,
          `R95-B : chevron centré verticalement à ${width}px`);
        assert.ok(responsive.proof.badge && responsive.proof.badge.top > responsive.proof.chevron.top,
          `R95-B : badge en bas à gauche à ${width}px`);
      }
    }

    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("V81-T3 : en-tête Recherches mobile de la fiche Document (R104)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 375, height: 812 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__documentPageTest === "object");
    await page.evaluate(() => { window.__documentPageTest.show(); window.__documentPageTest.seed(); });
    await page.evaluate(() => window.__documentPageTest.openFromDirectory());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    if (await page.locator("#documentUnifiedLayout").evaluate(node => node.classList.contains("is-details-collapsed"))) {
      await page.locator("#viewerDetailsBtn").click();
    }

    const head = page.locator("#viewerDocumentDetailsContent .document-unified-section-head:has(#documentAnalysisState)");
    await head.scrollIntoViewIfNeeded();
    const layout = await head.evaluate(node => {
      const style = getComputedStyle(node);
      const title = node.querySelector(".document-unified-section-title");
      const state = node.querySelector(".document-analysis-state");
      const label = state?.querySelector("label, strong");
      const select = node.querySelector("#documentAnalysisState");
      const action = node.querySelector(".document-unified-section-actions .btn");
      const rect = value => value ? value.getBoundingClientRect() : null;
      const titleStyle = title ? getComputedStyle(title) : null;
      const stateStyle = state ? getComputedStyle(state) : null;
      const selectStyle = select ? getComputedStyle(select) : null;
      const actionStyle = action ? getComputedStyle(action) : null;
      return {
        flexDirection: style.flexDirection,
        gap: style.gap,
        borderBottomWidth: style.borderBottomWidth,
        title: rect(title), label: rect(label), select: rect(select), action: rect(action),
        selectWidth: selectStyle?.width, selectMinHeight: selectStyle?.minHeight, selectFontSize: selectStyle?.fontSize,
        actionWidth: actionStyle?.width, actionMinHeight: actionStyle?.minHeight,
        labelGap: stateStyle?.gap, stateWidth: stateStyle?.width,
        titleDirection: titleStyle?.flexDirection,
        options: select ? [...select.options].map(option => option.textContent.trim()) : []
      };
    });
    assert.equal(layout.flexDirection, "column", "R104 : le groupe de contrôles s'empile verticalement sur mobile");
    assert.ok(layout.title && layout.label && layout.select && layout.action, "R104 : les quatre éléments de l'en-tête sont présents");
    assert.ok(layout.label.top < layout.select.top, "R104 : le libellé État de l'analyse est au-dessus du sélecteur");
    assert.ok(layout.select.top < layout.action.top, "R104 : le sélecteur précède le bouton Ajouter");
    assert.ok(layout.select.bottom <= layout.action.top + 1, "R104 : le sélecteur est avant le bouton sans chevauchement");
    const headWidth = (await head.evaluate(node => node.getBoundingClientRect().width));
    assert.ok(Math.abs(parseFloat(layout.selectWidth) - headWidth) <= 2,
      `R104 : le sélecteur occupe la pleine largeur (${layout.selectWidth} / ${headWidth})`);
    assert.ok(parseFloat(layout.selectMinHeight) >= 44,
      `R104 : hauteur minimale du sélecteur de 44 px (${layout.selectMinHeight})`);
    assert.ok(parseFloat(layout.selectFontSize) >= 16,
      `R104 : texte du champ mobile d'au moins 16 px (${layout.selectFontSize})`);
    assert.ok(Math.abs(parseFloat(layout.actionWidth) - headWidth) <= 2,
      `R104 : le bouton Ajouter occupe la pleine largeur (${layout.actionWidth} / ${headWidth})`);
    assert.ok(parseFloat(layout.actionMinHeight) >= 44,
      `R104 : hauteur minimale du bouton Ajouter de 44 px (${layout.actionMinHeight})`);
    assert.ok(Math.abs(parseFloat(layout.labelGap) - 6) <= 0.5,
      `R104 : espacement libellé / champ de 6 px (${layout.labelGap})`);
    const groupGap = parseFloat(layout.gap);
    assert.ok(Math.abs(groupGap - 16) <= 0.5,
      `R104 : espacement de 16 px entre les groupes (${layout.gap})`);
    assert.ok(parseFloat(layout.borderBottomWidth) > 0,
      `R104 : un séparateur discret délimite les contrôles des rubriques (${layout.borderBottomWidth})`);
    assert.deepEqual(layout.options, ["À analyser", "Analyse en cours", "Analyse terminée"],
      "R104 : les trois valeurs d'analyse restent strictement inchangées");
    const headings = await page.locator("#viewerDocumentDetailsContent .person-detail-research-group > h5").allTextContents();
    assert.deepEqual(headings, ["Justificatifs", "Informations documentaires"],
      "R104 : les rubriques Justificatifs puis Informations documentaires suivent le séparateur");
    const rubricTop = await page.locator("#viewerDocumentDetailsContent .person-detail-research-group").first().evaluate(node => node.getBoundingClientRect().top);
    assert.ok(rubricTop >= layout.action.bottom, "R104 : les rubriques apparaissent après le groupe de contrôles");
    const captureDirV81 = process.env.MISSION_001M_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001m-captures";
    await mkdir(captureDirV81, { recursive: true });
    await page.screenshot({ path: join(captureDirV81, "T3-en-tete-recherches-mobile.png"), animations: "disabled" });

    /* Contrôles responsive ciblés sur les autres largeurs mobiles. */
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const recheck = await head.evaluate(node => {
        const select = node.querySelector("#documentAnalysisState");
        const action = node.querySelector(".document-unified-section-actions .btn");
        const headWidth = node.getBoundingClientRect().width;
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          selectWidth: select ? select.getBoundingClientRect().width : 0,
          actionWidth: action ? action.getBoundingClientRect().width : 0,
          selectMinHeight: select ? parseFloat(getComputedStyle(select).minHeight) : 0,
          actionMinHeight: action ? parseFloat(getComputedStyle(action).minHeight) : 0,
          headWidth
        };
      });
      assert.ok(recheck.overflow <= 1, `R104 : aucun débordement horizontal à ${width}px (${recheck.overflow}px)`);
      assert.ok(Math.abs(recheck.selectWidth - recheck.headWidth) <= 2,
        `R104 : sélecteur pleine largeur à ${width}px (${recheck.selectWidth} / ${recheck.headWidth})`);
      assert.ok(Math.abs(recheck.actionWidth - recheck.headWidth) <= 2,
        `R104 : bouton Ajouter pleine largeur à ${width}px (${recheck.actionWidth} / ${recheck.headWidth})`);
      assert.ok(recheck.selectMinHeight >= 44 && recheck.actionMinHeight >= 44,
        `R104 : hauteurs minimales de44 px conservées à ${width}px`);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    await page.locator("[data-collect-from-document]").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialog").evaluate(node => node.open), true,
      "R104 : le bouton Ajouter ouvre normalement la collecte");
    await page.locator("#closePersonAttestationDialogBtn").click();

    /* Desktop : présentation inchangée (groupe en ligne, sélecteur borné). */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const desktopLayout = await head.evaluate(node => {
      const style = getComputedStyle(node);
      const select = node.querySelector("#documentAnalysisState");
      const action = node.querySelector(".document-unified-section-actions .btn");
      return {
        flexDirection: style.flexDirection,
        selectWidth: select ? parseFloat(getComputedStyle(select).width) : 0,
        actionWidth: action ? parseFloat(getComputedStyle(action).width) : 0,
        headWidth: node.getBoundingClientRect().width
      };
    });
    assert.equal(desktopLayout.flexDirection, "row",
      "R104 : la disposition desktop en ligne est conservée");
    assert.ok(desktopLayout.selectWidth < desktopLayout.headWidth * 0.6,
      `R104 : le sélecteur desktop reste borné (${desktopLayout.selectWidth} px sur ${desktopLayout.headWidth})`);
    assert.ok(desktopLayout.actionWidth < desktopLayout.headWidth * 0.6,
      `R104 : le bouton desktop reste à sa taille naturelle (${desktopLayout.actionWidth} px)`);

    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
