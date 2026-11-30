/* Lot 01-F : parcours d'intégration de la collecte documentaire côté interface.
   Chromium headless + serveur statique, sans émulateur : l'enregistrement réel
   reste couvert par les bancs d'émulateurs (test:firestore, test:collection).
   Ce test prouve l'interface : panneau « Informations relevées », ouverture de
   la modale commune depuis la fiche Document, saisie d'une information libre,
   conservation des échecs serveur dans le brouillon (jamais de succès global),
   ergonomie mobile 320/375/390 px. */

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { ROOT, startStaticServer } from "./helpers.mjs";

const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width=800 height=200><rect width=800 height=200 fill="#b8c9be"/></svg>');

const hooks = `
window.__collectionUiTest = {
  seed() {
    const documentItem = {
      id: "collect-doc-fixture", title: "Dossier militaire fictif de Carlo Rossi",
      type: "Registre matricule", date: "1925-03-02",
      fileName: "matricule.jpg", mimeType: "image/jpeg",
      fileData: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGcP//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIDAT8kf//Z",
      personIds: ["collect-person-fixture"],
      pages: [{ id: "collect-page-1", label: "Folio 1", photographs: [{ id: "collect-photo-1", preview: { dataUrl: "${svg}" } }] }]
    };
    const assertionHeadOne = { id: "collect-assertion-1", data: { documentId: documentItem.id, subjectPersonIds: ["collect-person-fixture"], revisionId: "collect-assertion-1-rev" } };
    const assertionRevisionOne = { id: "collect-assertion-1-rev", data: { data: { kind: "free-text", literalValue: "occhi castani", normalizedValue: "Marron", eventDateInfo: { type: "year", year: 1927 }, subjects: [] } } };
    const assertionHeadTwo = { id: "collect-assertion-2", data: { documentId: documentItem.id, subjectPersonIds: [], revisionId: "collect-assertion-2-rev" } };
    const assertionRevisionTwo = { id: "collect-assertion-2-rev", data: { data: { kind: "free-text", literalValue: "cicatrice sur la joue gauche", normalizedValue: null, subjects: [] } } };
    /* G01 : information de nature occupation, en tête pour le test de
       compatibilité du rapprochement direct. */
    const assertionHeadThree = { id: "collect-assertion-3", data: { documentId: documentItem.id, subjectPersonIds: ["collect-person-fixture"], revisionId: "collect-assertion-3-rev" } };
    const assertionRevisionThree = { id: "collect-assertion-3-rev", data: { data: { kind: "occupation", infoLabel: null, literalValue: "muratore", normalizedValue: "maçon", eventDateInfo: { type: "year", year: 1931 }, subjects: [] } } };
    const proofData = { id: "collect-proof-fixture", factId: "fact-collect", factType: "occupation", personIds: ["collect-person-fixture"], documentId: documentItem.id, relation: "supports", technicalStatus: "active", sourceValue: "Maçon", assertionId: "collect-assertion-1" };
    people = [{ id: "collect-person-fixture", firstName: "Carlo", lastName: "Rossi", birthDate: "1890", deathDate: "", partnerIds: [], childIds: [], inTree: true, professions: [{ id: "collect-prof-1", label: "Maçon", year: 1931, attestations: [] }] }];
    documents = [documentItem];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{ id: proofData.id, data: proofData }],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: [assertionHeadThree, assertionHeadOne, assertionHeadTwo], genealogyAssertionRevisions: [assertionRevisionThree, assertionRevisionOne, assertionRevisionTwo],
      genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set(["genealogyProofs", "genealogyProofRevisions", "genealogyAssertions", "genealogyAssertionRevisions"]);
    currentUserProfile = { role: "admin", status: "approved", uid: "collect-admin" };
  },
  openPage() {
    this.seed();
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    setView("directory");
    return openStoredDocument(documents[0], "directory");
  },
  /* Le snapshot Firestore hors ligne vide les collections après le seed :
     re-seeder juste avant chaque interaction (patron document-detail-page). */
  ensureSeed() {
    if (!documents.length || !people.length || !genealogyRecords.genealogyAssertions.length) this.seed();
  },
  async showDocumentResponsivePanel() {
    this.ensureSeed();
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    await openStoredDocument(documents[0], "directory");
    await this.settle();
    if ($("documentUnifiedLayout").classList.contains("is-details-collapsed")) {
      const toggle = [$("viewerDetailsExpandBtn"), $("viewerDetailsBtn")].find(button => !button.hidden);
      toggle?.click();
    }
  },
  panel() {
    const sections = [...document.querySelectorAll("#viewerDocumentDetailsContent .document-unified-section")];
    const collectSection = sections.find(section => section.querySelector("h4")?.textContent === "Informations relevées");
    return {
      sectionTitles: sections.map(section => section.querySelector("h4")?.textContent || ""),
      collectSectionPresent: Boolean(collectSection),
      collectButton: collectSection?.querySelector("[data-collect-from-document]")?.textContent.trim() || "",
      exploitationChip: collectSection?.querySelector("[data-exploitation-chip]")?.textContent.trim() || "",
      exploitationSelectValue: collectSection?.querySelector("[data-exploitation-select]")?.value || "",
      proofSubblockTitle: collectSection?.querySelector(".document-unified-subblock h5")?.textContent || "",
      proofCards: collectSection?.querySelectorAll("[data-unified-proof-card]").length || 0,
      infoRows: [...(collectSection?.querySelectorAll("[data-documentary-info-row]") || [])].map(row => row.innerText.replace(/\\s+/g, " ").trim()),
      reconcileButtons: [...(collectSection?.querySelectorAll("[data-collected-reconcile-open]") || [])].length,
      historicProofsStillClickable: sections.some(section => [...section.querySelectorAll("h4")].some(h => h.textContent === "Sources et provenance"))
    };
  },
  personDocumentaryMarkup() {
    const record = personDocumentaryBlockMarkup(people[0]);
    return {
      markup: record,
      rowCount: (record.match(/data-documentary-info-row/g) || []).length,
      documentLink: record.includes('data-view-document="collect-doc-fixture"'),
      documentedOccupation: record.includes("muratore") || record.includes("maçon"),
      officialProfessionUnchanged: people[0]?.professions?.[0]?.label === "Maçon"
    };
  },
  stacking() {
    const menu = document.createElement("div");
    menu.className = "tile-context-menu";
    document.body.append(menu);
    const result = {
      header: getComputedStyle(document.getElementById("topbar")).zIndex,
      contentMenu: getComputedStyle(menu).zIndex,
      dialogTopLayer: getComputedStyle(document.getElementById("personAttestationDialog")).zIndex
    };
    menu.remove();
    return result;
  },
  proofPresentation(state) {
    this.seed();
    const associated = genealogyRecords.genealogyProofs[0];
    genealogyCollectionErrors.delete("genealogyProofs");
    if (state === "loading") {
      genealogyCollectionsLoaded.delete("genealogyProofs");
      genealogyRecords.genealogyProofs = [];
    } else {
      genealogyCollectionsLoaded.add("genealogyProofs");
      genealogyRecords.genealogyProofs = state === "empty" ? [] : [associated];
      if (state === "unavailable") genealogyCollectionErrors.set("genealogyProofs", new Error("Erreur de test"));
      if (state === "standalone") {
        genealogyRecords.genealogyProofs.push({
          id: "collect-proof-historic",
          data: { id: "collect-proof-historic", documentId: documents[0].id, factType: "person.profession.label", technicalStatus: "active" }
        });
      }
    }
    renderUnifiedDocumentDetails(documents[0]);
    const sections = [...document.querySelectorAll("#viewerDocumentDetailsContent .document-unified-section")];
    const collection = sections.find(section => section.querySelector("h4")?.textContent === "Informations relevées");
    return {
      subblockTitle: collection?.querySelector(".document-unified-subblock h5")?.textContent || "",
      proofText: collection?.querySelector(".document-unified-subblock")?.textContent.replace(/\s+/g, " ").trim() || "",
      statusRole: collection?.querySelector(".document-unified-subblock [role='status']")?.getAttribute("role") || "",
      linkedInformation: [...(collection?.querySelectorAll("[data-documentary-info-row]") || [])]
        .some(row => row.innerText.includes("Justificatif associé")),
      standaloneCards: collection?.querySelectorAll("[data-unified-proof-card]").length || 0
    };
  },
  resetPresentation() {
    this.seed();
    renderUnifiedDocumentDetails(documents[0]);
  },
  closeReconcile() {
    document.querySelector("[data-collected-reconcile-cancel]")?.click();
  },
  openReconcile() {
    document.querySelector("[data-collected-reconcile-open]")?.click();
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        if (document.querySelector("[data-collected-reconcile-panel]") || Date.now() - start > 3000) { clearInterval(timer); resolve(); }
      }, 80);
    });
  },
  reconcileState() {
    return {
      open: documentReconcileOpen,
      error: documentReconcileError,
      buttons: document.querySelectorAll("[data-collected-reconcile-open]").length,
      recordFound: Boolean(documents.find(entry => entry.id === activeViewerDocumentId)),
      activeId: activeViewerDocumentId,
      rows: document.querySelectorAll("[data-documentary-info-row]").length,
      panelAnywhere: Boolean(document.querySelector("[data-collected-reconcile-panel]"))
    };
  },
  reconcileFactOptions() {
    return [...(document.querySelectorAll("[data-collected-reconcile-panel] [data-collected-reconcile-fact] option") || [])].map(option => option.textContent.trim());
  },
  expandSuggestions() {
    const summary = document.querySelector("[data-collected-suggestions-summary]");
    if (summary && !summary.closest("details").open) summary.click();
  },
  modal() {
    const dialog = document.getElementById("personAttestationDialog");
    return {
      open: dialog.open,
      title: document.getElementById("personAttestationDialogTitle").textContent,
      sections: [...dialog.querySelectorAll(".collected-step-heading h4")].map(title => title.textContent.trim()),
      activeStep: dialog.querySelector("[data-collection-step].active")?.dataset.collectionStep || "",
      visibleSteps: [...dialog.querySelectorAll("[data-collected-section]:not([hidden])")].map(section => section.dataset.collectedSection),
      hasIndependentReconciliationsSection: Boolean(dialog.querySelector("details[data-collected-section=reconciliations]")),
      recordActionVisible: Boolean(dialog.querySelector('[data-collected-action="record"]')),
      justifyActionVisible: Boolean(dialog.querySelector('[data-collected-action="justify"]')),
      recordPanelHidden: dialog.querySelector('[data-collection-action-panel="record"]')?.hidden ?? null,
      justifyPanelHidden: dialog.querySelector('[data-collection-action-panel="justify"]')?.hidden ?? null,
      suggestionsOpen: dialog.querySelector("details[data-collected-suggestions]")?.open ?? null,
      suggestions: [...dialog.querySelectorAll("[data-collected-suggest]")].map(button => button.textContent.trim()),
      kindOptions: [...(document.getElementById("collectedComposerKind")?.options || [])].map(option => option.text),
      hasFreeLabelField: Boolean(document.querySelector("[data-collected-free-label]")),
      freeLabelVisible: (() => { const field = document.querySelector("[data-collected-free-label]"); return field ? !field.classList.contains("hidden") : false; })(),
      kindHidden: document.querySelector(".collected-field--kind")?.classList.contains("hidden") || false,
      valueLabel: document.querySelector("label[for='collectedComposerValue']")?.textContent.trim() || "",
      subjectPrompt: document.querySelector(".collected-subjects legend")?.textContent.replace(/\\s+/g, " ").trim() || "",
      selectedSubjects: [...document.querySelectorAll("[data-collected-subject-pick].is-selected .attestation-association-copy strong")].map(node => node.textContent.trim()),
      contextSubjectRows: [...document.querySelectorAll("[data-collected-subject-pick]")].map(node => ({
        label: node.querySelector(".attestation-association-copy strong")?.textContent.trim() || "",
        selected: node.getAttribute("aria-pressed") === "true"
      })),
      selectedDocumentCount: document.querySelectorAll("#journeyDocumentSelection [data-journey-document-remove]").length,
      suggestedSubjects: [...document.querySelectorAll("[data-collected-subject-suggest]")].map(node => node.textContent.trim()),
      composerAddLabel: dialog.querySelector("[data-collected-add]")?.textContent.trim() || "",
      itemsSummary: document.getElementById("collectedSummaryText")?.textContent || "",
      documentOptions: [...(document.getElementById("collectedComposerDocument")?.options || [])].map(option => option.text),
      emptyListMessage: document.getElementById("collectedPreparedItemsEmpty")?.textContent.trim() || "",
      items: [...dialog.querySelectorAll("[data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ").trim())
    };
  },
  pickFreeKind() {
    const select = document.getElementById("collectedComposerKind");
    select.value = "free-text";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  },
  pickKind(kind) {
    const select = document.getElementById("collectedComposerKind");
    select.value = kind;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  },
  actionState() {
    return {
      recordPressed: document.querySelector('[data-collected-action="record"]')?.getAttribute("aria-pressed"),
      justifyPressed: document.querySelector('[data-collected-action="justify"]')?.getAttribute("aria-pressed"),
      recordHidden: document.querySelector('[data-collection-action-panel="record"]')?.hidden ?? null,
      justifyHidden: document.querySelector('[data-collection-action-panel="justify"]')?.hidden ?? null,
      saveDisabled: document.querySelector("[data-journey-attestation-save]")?.disabled ?? null,
      relation: document.getElementById("journeyAssociationRelation")?.value || ""
    };
  },
  justificationContext() {
    const fact = document.getElementById("journeyAssociationFact");
    return {
      options: [...(fact?.options || [])].filter(option => option.value).map(option => ({ value: option.value, label: option.textContent.trim() })),
      selectedFact: fact?.value || "",
      subject: document.getElementById("journeyAssociationSubjectSearch")?.value || "",
      source: document.getElementById("journeySourceValue")?.value || "",
      relation: document.getElementById("journeyAssociationRelation")?.value || "",
      referenceDateVisible: !document.querySelector("[data-journey-reference-date]")?.hidden,
      relationDetailsVisible: !document.querySelector("[data-journey-relation-block]")?.hidden,
      dialogOpen: document.getElementById("personAttestationDialog")?.open || false,
      selectedDocuments: document.querySelectorAll("#journeyDocumentSelection [data-journey-document-remove]").length,
      panelHtml: document.getElementById("journeyInfoPanel")?.innerText || ""
    };
  },
  pickSuggestion(key) {
    document.querySelector('[data-collected-suggest="' + key + '"]')?.click();
  },
  startRecording() {
    document.querySelector('[data-collection-step="informations"]')?.click();
    document.querySelector('[data-collected-action="record"]')?.click();
  },
  toastInDialog() {
    toast("Notification de test", "warning");
    const element = document.getElementById("toast");
    element.style.pointerEvents = "auto";
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    element.style.pointerEvents = "";
    return {
      parentIsDialog: element.parentElement === document.getElementById("personAttestationDialog"),
      type: element.dataset.type,
      hitToast: Boolean(hit && (hit === element || element.contains(hit))),
      visible: getComputedStyle(element).display !== "none" && rect.width > 0 && rect.height > 0
    };
  },
  ensureCollectionOpen() {
    const dialog = document.getElementById("personAttestationDialog");
    if (dialog.open) dialog.close();
    journeyEditor = null;
    openDocumentCollectionDialog(documents[0]?.id);
    return this.modal();
  },
  officialCounts() {
    return {
      assertions: genealogyRecords.genealogyAssertions.length,
      proofs: genealogyRecords.genealogyProofs.length,
      facts: genealogyRecords.genealogyFacts.length
    };
  },
  startJustifying() {
    document.querySelector('[data-collection-step="informations"]')?.click();
    document.querySelector('[data-collected-action="justify"]')?.click();
  },
  showSummary() {
    document.querySelector('[data-collection-step="summary"]')?.click();
    return {
      active: document.querySelector("[data-collection-step].active")?.dataset.collectionStep || "",
      disabled: document.querySelector('[data-collection-step="summary"]')?.disabled ?? null,
      visibleSave: (() => { const button = document.querySelector("[data-journey-attestation-save]"); return Boolean(button && !button.hidden); })()
    };
  },
  collectionState() {
    return {
      step: journeyAttestationDraft.step,
      action: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      justificationDirty: journeyAttestationDraft.justificationDirty,
      composer: collectedComposer && {
        kind: collectedComposer.kind, label: collectedComposer.freeLabel,
        literalValue: collectedComposer.literalValue, editingItemId: collectedComposer.editingItemId,
        dates: collectedComposer.dates
      },
      nextDisabled: document.querySelector("[data-collection-next]")?.disabled ?? true,
      prepared: collectedPreparedCount()
    };
  },
  pickPerson(query) {
    const input = document.querySelector("[data-collected-subject-search]");
    if (!input) return false;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("[data-collected-subject-pick]")?.click();
    return Boolean(document.querySelector("[data-collected-subject-pick].is-selected"));
  },
  addItem({ label, value, normalized }) {
    const setField = (name, val) => {
      const input = document.querySelector(\`[data-collected-field="\${name}"]\`);
      input.value = val;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    if (label !== undefined) setField("freeLabel", label);
    setField("literalValue", value);
    if (normalized) setField("normalizedValue", normalized);
    document.querySelector("[data-collection-next]").click();
  },
  drafts() {
    return Object.keys(window.localStorage).filter(key => key.startsWith("familyTreeDocumentCollectionDraft:"));
  },
  draftPayload() {
    const keys = this.drafts();
    return keys.length ? window.localStorage.getItem(keys[keys.length - 1]) : null;
  },
  clearDrafts() {
    for (const key of this.drafts()) window.localStorage.removeItem(key);
  },
  settle() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
};
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

async function captureCollectionPage(page, name) {
  if (!process.env.LOT01_CAPTURE_DIR) return;
  mkdirSync(process.env.LOT01_CAPTURE_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.LOT01_CAPTURE_DIR, name), fullPage: true });
}

test("la collecte documentaire est intégrée aux fiches existantes sans nouveau parcours parallèle", async t => {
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
  const page = await context.newPage();
  const errors = [];
  const browserDialogs = [];
  page.on("pageerror", error => errors.push(error.message));  page.on("dialog", async dialog => {
    browserDialogs.push(dialog.message());
    /* La confirmation anti-perte (« Abandonner les modifications ? ») est
       acceptée : le test valide la reprise par le brouillon local. */
    if (dialog.type() === "confirm") await dialog.accept();
    else await dialog.dismiss();
  });
  await page.addInitScript(() => {
    window.__rejections = [];
    window.addEventListener("unhandledrejection", event => window.__rejections.push(String(event.reason?.message || event.reason)));
  });
  try {
    if (process.env.LOT01_CAPTURE_DIR) mkdirSync(process.env.LOT01_CAPTURE_DIR, { recursive: true });
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.evaluate(() => window.__collectionUiTest.openPage());
    await page.evaluate(() => window.__collectionUiTest.settle());

    await t.test("le panneau Informations relevées remplace Preuves sans perdre les preuves", async () => {
      const panel = page.evaluate(() => window.__collectionUiTest.panel());
      const result = await panel;
      assert.equal(result.collectSectionPresent, true, "section dédiée présente");
      assert.equal(result.collectButton, "Relever des informations");
      /* F-C07 : UN SEUL contrôle — pour un admin, le sélecteur affiche le
         statut (pas de pastille redondante à côté). */
      assert.equal(result.exploitationSelectValue, "not-started", "le sélecteur affiche le statut d’exploitation");
      assert.equal(result.exploitationChip, "", "aucune pastille redondante à côté du sélecteur");
      assert.equal(result.proofSubblockTitle, "", "aucun sous-bloc vide n’est affiché quand les justificatifs sont présentés avec les informations");
      /* F-C05 : le justificatif lié est accessible depuis sa rangée, sans
         répétition dans le sous-bloc. */
      assert.equal(result.proofCards, 0, "le justificatif lié n’est pas dupliqué dans le sous-bloc");
      assert.ok(result.infoRows.some(row => row.includes("occhi castani")), "l’affirmation enregistrée est listée avec sa mention originale");
      assert.ok(result.infoRows.some(row => row.includes("Justificatif associé")), "le justificatif lié est signalé");
      assert.ok(result.infoRows.some(row => row.includes("Sans rattachement")), "les informations sans justificatif sont visibles");
      assert.equal(result.historicProofsStillClickable, true, "les autres panneaux sont intacts");
      const responsive = [];
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
        await page.evaluate(() => window.__collectionUiTest.showDocumentResponsivePanel());
        responsive.push({
          width,
          ...(await page.evaluate(() => {
            const select = document.querySelector("#viewerDocumentDetailsContent [data-exploitation-select]");
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              height: select ? Math.round(select.getBoundingClientRect().height) : 0,
              accessibleName: select?.getAttribute("aria-label") || "",
              hasRedundantVisibleLabel: Boolean(select?.closest("label")?.querySelector("span:not(.sr-only)")),
              detailsVisible: !document.querySelector("#viewerDocumentDetails").hidden
            };
          }))
        });
      }
      assert.deepEqual(responsive.map(item => item.overflow), [0, 0, 0, 0, 0],
        `le statut reste dans le panneau sans débordement : ${JSON.stringify(responsive)}`);
      for (const item of responsive) {
        assert.ok(item.height >= 44, `${item.width}px : cible de statut d’au moins 44 px (${JSON.stringify(item)})`);
        assert.equal(item.accessibleName, "Statut d’exploitation du document");
        assert.equal(item.hasRedundantVisibleLabel, false);
        assert.equal(item.detailsVisible, true, `${item.width}px : le panneau Informations est effectivement ouvert`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await captureCollectionPage(page, "consultation-document-1280.png");
    });

    await t.test("REC-12 : justificatifs vides masqués, chargement et indisponibilité distingués", async () => {
      const loading = await page.evaluate(() => window.__collectionUiTest.proofPresentation("loading"));
      assert.equal(loading.subblockTitle, "Justificatifs");
      assert.match(loading.proofText, /Chargement/);
      assert.equal(loading.statusRole, "status", "le chargement conserve son état accessible");

      const unavailable = await page.evaluate(() => window.__collectionUiTest.proofPresentation("unavailable"));
      assert.equal(unavailable.subblockTitle, "Justificatifs");
      assert.notEqual(unavailable.proofText, loading.proofText, "l’indisponibilité n’est pas présentée comme un chargement");
      assert.equal(unavailable.statusRole, "", "une erreur n’est pas annoncée comme un chargement");

      const empty = await page.evaluate(() => window.__collectionUiTest.proofPresentation("empty"));
      assert.equal(empty.subblockTitle, "", "un sous-bloc vide est réellement absent");

      const historic = await page.evaluate(() => window.__collectionUiTest.proofPresentation("standalone"));
      assert.equal(historic.subblockTitle, "Justificatifs");
      assert.equal(historic.standaloneCards, 1, "un justificatif historique pertinent est réaffiché");
      assert.equal(historic.linkedInformation, true, "le justificatif relié à une information reste visible sur sa rangée, sans duplication");
      await page.evaluate(() => window.__collectionUiTest.resetPresentation());
    });

    await t.test("REC-13 / REC-21 : hiérarchie de superposition et consultation depuis Personne", async () => {
      const stacking = await page.evaluate(() => window.__collectionUiTest.stacking());
      assert.ok(Number(stacking.header) > Number(stacking.contentMenu),
        `l'en-tête utilisateur passe devant les menus de contenu : ${JSON.stringify(stacking)}`);
      const personInfo = await page.evaluate(() => window.__collectionUiTest.personDocumentaryMarkup());
      assert.ok(personInfo.rowCount > 0, `les informations documentaires sont exposées dans la section Recherches : ${personInfo.markup}`);
      assert.equal(personInfo.documentLink, true, "le document d’origine reste consultable depuis la personne");
      assert.equal(personInfo.documentedOccupation, true, "la connaissance documentaire est accessible depuis le sujet sans intégration automatique");
      assert.equal(personInfo.officialProfessionUnchanged, true, "la profession officielle ne change pas");
    });

    await page.evaluate(() => window.__collectionUiTest.clearDrafts());
    await page.evaluate(() => window.__collectionUiTest.ensureSeed());
    /* Clic via la délégation réelle du panneau (les comportements de clic
       natifs de la fiche sont couverts par document-detail-page). */
    await page.evaluate(() => document.querySelector("#viewerDocumentDetails [data-collect-from-document]").click());
    try {
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    } catch (error) {
      const debug = await page.evaluate(() => ({
        open: document.getElementById("personAttestationDialog").open,
        title: document.getElementById("personAttestationDialogTitle").textContent,
        bodyEmpty: document.getElementById("personAttestationDialogBody").childElementCount
      })).catch(() => ({}));
      throw new Error(`modale non ouverte après clic : ${JSON.stringify(debug)} ; erreurs page : ${JSON.stringify(errors)}`);
    }
    await page.evaluate(() => window.__collectionUiTest.settle());
    await captureCollectionPage(page, "etape-documents-1280.png");

    await t.test("la modale commune s’ouvre depuis le document avec suggestions repliées et type libre", async () => {
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(result.open, true);
      assert.equal(result.title, "Relever des informations", "titre contextuel du point d’entrée document");
      assert.deepEqual(result.sections, ["Documents justificatifs", "Informations et justificatifs", "Récapitulatif"], "la modale suit les trois étapes prévues");
      assert.equal(result.activeStep, "documents", "la collecte commence par le choix des documents");
      assert.deepEqual(result.visibleSteps, ["documents"], "une seule étape est visible");
      assert.equal(result.hasIndependentReconciliationsSection, false, "aucune troisième section de rapprochements");
      assert.equal(result.recordActionVisible, true, "l’action de relevé est proposée dans la section commune");
      assert.equal(result.justifyActionVisible, true, "l’action de justification directe est proposée lorsqu’il existe des faits");
      assert.equal(result.recordPanelHidden, true, "aucun champ n’est affiché avant le choix d’action");
      assert.equal(result.justifyPanelHidden, true, "le formulaire de l’autre action reste masqué");
      assert.equal(result.suggestionsOpen, false, "suggestions documentaires repliées par défaut (G02)");
      assert.ok(result.kindOptions.includes("Autre information"), "le type libre reste proposé");
      assert.equal(result.selectedDocumentCount, 1, "document ouvert prérempli comme origine");
      assert.ok(result.emptyListMessage.includes("Aucun élément préparé"));
      /* G02 : dépliage à la demande, les suggestions apparaissent. */
      await page.locator('[data-collection-step="informations"]').click();
      await captureCollectionPage(page, "informations-neutre-1280.png");
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await captureCollectionPage(page, "action-relever-1280.png");
      await page.evaluate(() => window.__collectionUiTest.expandSuggestions());
      const expanded = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(expanded.suggestionsOpen, true, "suggestions dépliables");
      assert.ok(expanded.suggestions.includes("Taille"), "suggestions du modèle militaire dépliées");
      assert.ok(expanded.suggestions.includes("Couleur des yeux"));
      await page.evaluate(() => window.__collectionUiTest.pickSuggestion("eye-color"));
      const contextual = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(contextual.kindHidden, true, "le type déjà fixé par la suggestion n’est pas redemandé");
      assert.match(contextual.valueLabel, /Couleur des yeux indiquée/);
      assert.match(contextual.subjectPrompt, /À qui correspond cette description/);
      assert.ok(contextual.contextSubjectRows.some(row => row.label === "Carlo Rossi" && !row.selected),
        "la personne de contexte est proposée dans la liste principale, sans présélection ni ajout automatique");
      assert.deepEqual(contextual.suggestedSubjects, [], "aucun bouton contextuel redondant hors sélecteur");
      const notification = await page.evaluate(() => window.__collectionUiTest.toastInDialog());
      assert.deepEqual(notification, { parentIsDialog: true, type: "warning", hitToast: true, visible: true },
        "une notification reste visible et atteignable au-dessus de la modale native");

      await page.locator("#collectedComposerValue").fill("noisette");
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await captureCollectionPage(page, "action-justifier-1280.png");
      const justifying = await page.evaluate(() => window.__collectionUiTest.actionState());
      assert.equal(justifying.justifyPressed, "true");
      assert.equal(justifying.justifyHidden, false, "le formulaire de justification apparaît après le choix de l’action");
      assert.equal(justifying.recordHidden, true, "les champs du relevé sont masqués pendant la justification");
      assert.equal(justifying.relation, "mentions", "aucune confirmation n’est présélectionnée");
      await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      const recording = await page.evaluate(() => window.__collectionUiTest.actionState());
      assert.equal(recording.recordPressed, "true");
      assert.equal(recording.justifyHidden, true, "la justification inachevée est masquée, pas détruite");
      assert.equal(recording.recordHidden, false);
      assert.equal(recording.saveDisabled, true, "l’enregistrement définitif reste réservé au récapitulatif");
      assert.equal(await page.locator("#collectedComposerValue").inputValue(), "noisette",
        "la saisie du relevé survit au changement d’action");
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Carlo",
        "la saisie de la justification survit également au changement d’action");
      await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
      await page.evaluate(() => window.__collectionUiTest.startRecording());
    });

    await t.test("une information libre est saisie, validée et conservée dans le brouillon", async () => {
      const reopened = await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      assert.equal(reopened.open, true, `la modale est rouverte dans l’étape ${reopened.activeStep}`);
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.settle());
      assert.equal(await page.evaluate(() => window.__collectionUiTest.pickPerson("Carlo")), true,
        "la recherche de personnes sélectionne une personne de l’arbre");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.modal().selectedSubjects), ["Carlo Rossi"],
        "la personne sélectionnée est identifiée dans le formulaire");
      await captureCollectionPage(page, "selecteur-personne-1280.png");
      await page.locator("[data-collected-field='freeLabel']").fill("Forme du visage");
      await page.locator("[data-collected-field='literalValue']").fill("Ovale");
      await captureCollectionPage(page, "cta-ajouter-information-1280.png");
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionPage(page, "cta-continuer-1280.png");
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      const toastText = await page.evaluate(() => document.getElementById("toastMessage")?.textContent || "");
      const prepared = result.items.find(item => item.includes("Forme du visage"));
      assert.ok(prepared, `l’information apparaît dans la liste commune (toast : ${toastText} ; erreurs : ${JSON.stringify(errors)})`);
      assert.ok(prepared.includes("Ovale"));
      assert.ok(prepared.includes("Prête"), "validation immédiate affichée");
      assert.ok(prepared.includes("Dossier militaire fictif de Carlo Rossi"), "provenance documentaire individuelle");
      assert.ok(prepared.includes("Carlo Rossi"), "la personne associée est visible sur la fiche de collecte");
      const draft = await page.evaluate(() => window.__collectionUiTest.draftPayload());
      assert.ok(draft, "brouillon persisté localement");
      assert.ok(draft.includes("Forme du visage"));
    });

    await t.test("REC-16 : une année documentaire reste structurée, sans fabriquer une date complète", async () => {
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickKind("date"));
      await page.locator('[data-collected-date-type="event"]').selectOption("year");
      await page.locator('[data-collected-date-value="event"]').fill("1931");
      const state = await page.evaluate(() => window.__collectionUiTest.collectionState());
      assert.deepEqual(state.composer.dates.eventDateInfo, { type: "year", value: "1931" },
        "l’année et sa précision restent distinctes");
      assert.equal(state.nextDisabled, false, "le CTA Ajouter accepte la date structurée valide");
      assert.equal(state.composer.dates.eventDateInfo.value.includes("-"), false,
        "aucun mois/jour artificiel n’est produit");
      await page.locator("[data-collection-discard]").click();
      assert.equal(await page.evaluate(() => window.__collectionUiTest.collectionState().composer.kind), "",
        "abandonner cette saisie conserve les éléments déjà préparés et réinitialise le brouillon non ajouté");
    });

    await t.test("REC-27 : le changement de fait réinitialise les données incompatibles sans perdre le sujet", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
      await page.locator("#journeySubjectResults [data-journey-subject-pick]").first().click();
      const initial = await page.evaluate(() => window.__collectionUiTest.justificationContext());
      const profession = initial.options.find(option => /profession/i.test(option.label));
      const identity = initial.options.find(option => /nom|prénom/i.test(option.label));
      assert.ok(profession && identity, `faits fictifs de profession et d’identité disponibles : ${JSON.stringify(initial)}`);
      await page.locator("#journeyAssociationFact").selectOption(profession.value);
      await page.locator("#journeySourceValue").fill("Muratore");
      await page.locator("#journeyAssociationRelation").selectOption("supports");
      await page.locator("#journeyAssociationFact").selectOption(identity.value);
      const changed = await page.evaluate(() => window.__collectionUiTest.justificationContext());
      assert.equal(changed.source, "", "la valeur documentaire de profession ne fuit pas vers un fait d’identité");
      assert.equal(changed.relation, "mentions", "un fait d’identité revient à la qualification prudente « Mentionne »");
      assert.equal(changed.subject, "Carlo Rossi", "le sujet choisi reste conservé");
      assert.equal(changed.relationDetailsVisible, false, "le contexte relationnel précédent est masqué");
    });

    await t.test("G01/G03 : le rapprochement direct n’offre que des faits compatibles", async () => {
      const buttons = await page.evaluate(() => window.__collectionUiTest.panel().reconcileButtons);
      assert.equal(buttons, 3, "chaque information enregistrée propose « Rattacher à un fait » (admin)");
      /* Les données privées peuvent être arrêtées en arrière-plan : rouvrir la
         fiche Document proprement avant l’interaction (patron de harnais). */
      await page.evaluate(() => window.__collectionUiTest.openPage());
      await page.waitForSelector("#viewerDocumentDetails [data-collected-reconcile-open]", { timeout: 10000 });
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.openReconcile());
      const options = await page.evaluate(() => window.__collectionUiTest.reconcileFactOptions());
      const panelText = await page.evaluate(() => document.querySelector("[data-collected-reconcile-panel]")?.innerText.replace(/\s+/g, " ") || "aucun panneau");
      const reconcileState = await page.evaluate(() => window.__collectionUiTest.reconcileState());
      assert.ok(options.length > 0, `des faits compatibles sont proposés (panneau : ${panelText} ; état : ${JSON.stringify(reconcileState)} ; erreurs : ${JSON.stringify(errors)})`);
      assert.equal(options.some(label => /Sexe/.test(label)), false,
        "une information d’occupation n’est jamais rattachée à un Sexe/genre (G01)");
      assert.ok(options.some(label => /Profession/.test(label)), "les faits de profession restent proposés");
      await page.evaluate(() => window.__collectionUiTest.closeReconcile());
    });

    await t.test("l’enregistrement sans serveur n’affiche aucun succès global et conserve les saisies", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      /* La modale peut avoir été refermée par une course d’instantané hors
         ligne : la rouvrir par le même parcours avant d’enregistrer. */
      await page.evaluate(async () => {
        if (!document.getElementById("personAttestationDialog").open) {
          document.querySelector("#viewerDocumentDetails [data-collect-from-document]")?.click();
          await new Promise(resolve => { const start = Date.now(); const timer = setInterval(() => {
            if (document.getElementById("personAttestationDialog").open || Date.now() - start > 5000) { clearInterval(timer); resolve(); }
          }, 100); });
        }
      });
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      assert.equal(await page.locator("[data-journey-attestation-save]").isVisible(), false,
        "l’enregistrement définitif n’est pas accessible avant le récapitulatif");
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      const beforeSummary = await page.evaluate(() => window.__collectionUiTest.collectionState());
      const summaryState = await page.evaluate(() => window.__collectionUiTest.showSummary());
      assert.equal(summaryState.active, "summary", `l’étape Récapitulatif est atteinte : ${JSON.stringify({ summaryState, beforeSummary })}`);
      await captureCollectionPage(page, "recapitulatif-1280.png");
      await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
      await page.waitForFunction(() => {
        const dialog = document.getElementById("personAttestationDialog");
        if (!dialog.open) return true;
        const item = dialog.querySelector("[data-collected-item]");
        return Boolean(item && item.innerText.includes("Échec"));
      }, undefined, { timeout: 20000 }).catch(() => {});
      const state = await page.evaluate(() => ({ modal: window.__collectionUiTest.modal(), dialogs: [] }));
      assert.equal(state.modal.open, true, "la modale reste ouverte : aucune confirmation de succès trompeuse");
       assert.ok(state.modal.items.some(item => item.includes("Échec")), `l’échec est reporté sur l’information : ${JSON.stringify(state.modal.items)}`);
      /* Le toast est un hôte DOM : il nomme l'échec, la conservation et la reprise. */
      const toastText = await page.evaluate(() => ({ message: document.getElementById("toastMessage")?.textContent || "", type: document.getElementById("toast")?.dataset.type || "" }));
      assert.match(toastText.message, /conservée[s]? dans le brouillon/, `le toast nomme l’échec et la reprise : ${JSON.stringify(toastText)}`);
      assert.equal(toastText.type, "error", "le toast d’échec partiel n’est pas présenté comme un succès");
      const rejections = await page.evaluate(() => window.__rejections || []);
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")).concat(rejections), [], "aucune erreur ni promesse rejetée non gérée (hors bruit d’authentification du harnais)");
    });

    await t.test("mobile, tablette et desktop : sections, cibles tactiles et erreur conservées sans débordement", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      const responsive = [];
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        responsive.push({
          width,
          ...(await page.evaluate(() => {
      const add = document.querySelector("[data-collection-next]");
            const suggestion = document.querySelector("[data-collected-suggest]");
            const precisions = document.querySelector(".collected-precisions summary");
            const actionHeights = [...document.querySelectorAll(".collected-action-choice")]
              .map(button => Math.round(button.getBoundingClientRect().height));
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      addHeight: add && !add.hidden ? Math.round(add.getBoundingClientRect().height) : 0,
              suggestionHeight: suggestion ? Math.round(suggestion.getBoundingClientRect().height) : 0,
              precisionsHeight: precisions ? Math.round(precisions.getBoundingClientRect().height) : 0,
              actionHeights,
              itemStillThere: Boolean(document.querySelector("[data-collected-item]")),
              failedStateVisible: [...document.querySelectorAll("[data-collected-item]")].some(card => card.innerText.includes("Échec"))
            };
          }))
        });
        if (process.env.LOT01_CAPTURE_DIR && [375, 768, 1280].includes(width)) {
          await page.screenshot({
            path: join(process.env.LOT01_CAPTURE_DIR, `collecte-${width}px.png`),
            fullPage: true
          });
        }
      }
      assert.deepEqual(responsive.map(item => item.overflow), [0, 0, 0, 0, 0],
        `aucun débordement horizontal aux viewports ciblés : ${JSON.stringify(responsive)}`);
      for (const metrics of responsive.filter(item => item.width <= 390)) {
        assert.ok(metrics.actionHeights.length >= 1 && metrics.actionHeights.every(height => height >= 44),
          `les actions atteignent 44 px à ${metrics.width} px (${metrics.actionHeights})`);
        assert.ok(metrics.addHeight >= 44, `cible « Ajouter l’information » ≥ 44 px à ${metrics.width} px (${metrics.addHeight})`);
        assert.ok(metrics.suggestionHeight >= 44, `cible de suggestion ≥ 44 px à ${metrics.width} px (${metrics.suggestionHeight})`);
        assert.ok(metrics.precisionsHeight >= 44, `en-tête « Précisions complémentaires » ≥ 44 px à ${metrics.width} px (${metrics.precisionsHeight})`);
      }
      assert.ok(responsive.every(item => item.itemStillThere && item.failedStateVisible),
        "les données et l’erreur restent visibles du mobile au desktop");
      /* Retour desktop : la saisie reste en place (aucune perte de contexte). */
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const restored = await page.evaluate(() => window.__collectionUiTest.modal());
       assert.ok(restored.items.some(item => item.includes("Forme du visage")), "l’information est conservée après le va-et-vient de viewport");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.ok(browserDialogs.includes("Abandonner les modifications en cours ?"),
        "la fermeture par Échap confirme l’abandon d’éléments préparés");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.drafts()), [],
        "l’annulation retire le brouillon local de cette collecte");
      const officialBeforeCrossCancel = await page.evaluate(() => window.__collectionUiTest.officialCounts());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.locator("[data-collected-field='freeLabel']").fill("Donnée annulée");
      await page.locator("[data-collected-field='literalValue']").fill("Valeur fictive");
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Donnée annulée", value: "Valeur fictive" }));
      const draftBeforeCrossCancel = await page.evaluate(() => window.__collectionUiTest.draftPayload());
      assert.ok(draftBeforeCrossCancel?.includes("Donnée annulée"), "le brouillon de test a bien été écrit avant annulation");
      await page.locator("#closePersonAttestationDialogBtn").click();
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.drafts()), [],
        "la croix applique le même abandon et retire le brouillon de collecte");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.officialCounts()), officialBeforeCrossCancel,
        "aucune affirmation, preuve ou fait officiel n’est modifié par les deux annulations");
      const reopened = await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      assert.equal(reopened.open, true);
      assert.equal(reopened.items.length, 0, "la saisie annulée ne réapparaît pas à la réouverture");
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur non gérée sur l’ensemble du parcours");
    });
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
});
