/* Lot 01-F : parcours d'intégration de la collecte documentaire côté interface.
   Chromium headless + serveur statique, sans émulateur : l'enregistrement réel
   reste couvert par les bancs d'émulateurs (test:firestore, test:collection).
   Ce test prouve l'interface : panneau « Informations relevées », ouverture de
   la modale commune depuis la fiche Document, saisie d'une information libre,
   conservation des échecs serveur dans le brouillon (jamais de succès global),
   ergonomie mobile 320/375/390 px. */

import assert from "node:assert/strict";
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
      sections: [...dialog.querySelectorAll(".attestation-section-head h4")].map(title => title.textContent.trim()),
      documentsSectionOpen: dialog.querySelector("details[data-collected-section=documents]")?.open ?? null,
      informationsSectionOpen: dialog.querySelector("details[data-collected-section=informations]")?.open ?? null,
      reconciliationsSectionOpen: dialog.querySelector("details[data-collected-section=reconciliations]")?.open ?? null,
      suggestionsOpen: dialog.querySelector("details[data-collected-suggestions]")?.open ?? null,
      suggestions: [...dialog.querySelectorAll("[data-collected-suggest]")].map(button => button.textContent.trim()),
      kindOptions: [...(document.getElementById("collectedComposerKind")?.options || [])].map(option => option.text),
      hasFreeLabelField: Boolean(document.querySelector("[data-collected-free-label]")),
      freeLabelVisible: (() => { const field = document.querySelector("[data-collected-free-label]"); return field ? !field.classList.contains("hidden") : false; })(),
      composerAddLabel: dialog.querySelector("[data-collected-add]")?.textContent.trim() || "",
      itemsSummary: document.getElementById("collectedSummaryText")?.textContent || "",
      documentOptions: [...(document.getElementById("collectedComposerDocument")?.options || [])].map(option => option.text),
      emptyListMessage: document.querySelector("[data-collected-empty]")?.textContent.trim() || "",
      items: [...dialog.querySelectorAll("[data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ").trim())
    };
  },
  pickFreeKind() {
    const select = document.getElementById("collectedComposerKind");
    select.value = "free-text";
    select.dispatchEvent(new Event("change", { bubbles: true }));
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
    document.querySelector("[data-collected-add]").click();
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
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.evaluate(() => window.__collectionUiTest.openPage());
    await page.evaluate(() => window.__collectionUiTest.settle());

    await t.test("le panneau Informations relevées remplace Preuves sans perdre les preuves", () => {
      const panel = page.evaluate(() => window.__collectionUiTest.panel());
      return panel.then(result => {
        assert.equal(result.collectSectionPresent, true, "section dédiée présente");
        assert.equal(result.collectButton, "Relever des informations");
        /* F-C07 : UN SEUL contrôle — pour un admin, le sélecteur affiche le
           statut (pas de pastille redondante à côté). */
        assert.equal(result.exploitationSelectValue, "not-started", "le sélecteur affiche le statut d’exploitation");
        assert.equal(result.exploitationChip, "", "aucune pastille redondante à côté du sélecteur");
        assert.equal(result.proofSubblockTitle, "Justificatifs", "les preuves restent consultables dans un sous-bloc");
        /* F-C05 : le justificatif lié à une information est accessible depuis
           sa rangée (lien explicite assertionId) ; le sous-bloc ne le répète pas. */
        assert.equal(result.proofCards, 0, "le justificatif lié n’est pas dupliqué dans le sous-bloc");
        assert.ok(result.infoRows.some(row => row.includes("occhi castani")), "l’affirmation enregistrée est listée avec sa mention originale");
        assert.ok(result.infoRows.some(row => row.includes("Justificatif associé")), "le justificatif lié est signalé");
        assert.ok(result.infoRows.some(row => row.includes("Sans rattachement")), "les informations sans justificatif sont visibles");
        assert.equal(result.historicProofsStillClickable, true, "les autres panneaux sont intacts");
      });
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

    await t.test("la modale commune s’ouvre depuis le document avec suggestions repliées et type libre", async () => {
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(result.open, true);
      assert.equal(result.title, "Relever des informations", "titre contextuel du point d’entrée document");
      assert.deepEqual(result.sections, ["Documents", "Informations relevées", "Rapprochements généalogiques", "Commentaire (facultatif)"], "quatre sections dépliables, sans assistant séquentiel");
      assert.equal(result.documentsSectionOpen, false, "section Documents repliée : le document courant est présélectionné");
      assert.equal(result.informationsSectionOpen, true, "section Informations relevées ouverte : accès immédiat à la saisie");
      assert.equal(result.reconciliationsSectionOpen, false, "section Rapprochements repliée par défaut");
      assert.equal(result.suggestionsOpen, false, "suggestions documentaires repliées par défaut (G02)");
      assert.ok(result.kindOptions.includes("Autre information"), "le type libre reste proposé");
      assert.equal(result.documentOptions.length, 1, "document ouvert prérempli comme origine");
      assert.ok(result.emptyListMessage.includes("Aucune information relevée"));
      /* G02 : dépliage à la demande, les suggestions apparaissent. */
      await page.evaluate(() => window.__collectionUiTest.expandSuggestions());
      const expanded = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(expanded.suggestionsOpen, true, "suggestions dépliables");
      assert.ok(expanded.suggestions.includes("Taille"), "suggestions du modèle militaire dépliées");
      assert.ok(expanded.suggestions.includes("Couleur des yeux"));
    });

    await t.test("une information libre est saisie, validée et conservée dans le brouillon", async () => {
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      const toastText = await page.evaluate(() => document.getElementById("toastMessage")?.textContent || "");
      assert.equal(result.items.length, 1, `l’information apparaît dans la liste commune (toast : ${toastText} ; erreurs : ${JSON.stringify(errors)})`);
      assert.ok(result.items[0].includes("Forme du visage"));
      assert.ok(result.items[0].includes("Ovale"));
      assert.ok(result.items[0].includes("Prête"), "validation immédiate affichée");
      assert.ok(result.items[0].includes("Dossier militaire fictif de Carlo Rossi"), "provenance documentaire individuelle");
      const draft = await page.evaluate(() => window.__collectionUiTest.draftPayload());
      assert.ok(draft, "brouillon persisté localement");
      assert.ok(draft.includes("Forme du visage"));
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
      await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
      await page.waitForFunction(() => {
        const dialog = document.getElementById("personAttestationDialog");
        if (!dialog.open) return true;
        const item = dialog.querySelector("[data-collected-item]");
        return Boolean(item && item.innerText.includes("Échec"));
      }, undefined, { timeout: 20000 }).catch(() => {});
      const state = await page.evaluate(() => ({ modal: window.__collectionUiTest.modal(), dialogs: [] }));
      assert.equal(state.modal.open, true, "la modale reste ouverte : aucune confirmation de succès trompeuse");
      assert.equal(state.modal.items.length, 1, "l’information n’est pas effacée");
      assert.ok(state.modal.items[0].includes("Échec"), `l’échec est reporté sur l’information : ${JSON.stringify(state.modal.items)}`);
      /* Le toast est un hôte DOM : il nomme l'échec, la conservation et la reprise. */
      const toastText = await page.evaluate(() => ({ message: document.getElementById("toastMessage")?.textContent || "", type: document.getElementById("toast")?.dataset.type || "" }));
      assert.match(toastText.message, /conservée[s]? dans le brouillon/, `le toast nomme l’échec et la reprise : ${JSON.stringify(toastText)}`);
      assert.equal(toastText.type, "error", "le toast d’échec partiel n’est pas présenté comme un succès");
      const rejections = await page.evaluate(() => window.__rejections || []);
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")).concat(rejections), [], "aucune erreur ni promesse rejetée non gérée (hors bruit d’authentification du harnais)");
    });

    await t.test("mobile 375 px : sections dépliables, cibles tactiles, aucun débordement", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.setViewportSize({ width: 375, height: 812 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const metrics = await page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        const add = document.querySelector(".collected-composer-actions [data-collected-add]");
        const suggestion = document.querySelector("[data-collected-suggest]");
        const precisions = document.querySelector(".collected-precisions summary");
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          addHeight: add ? Math.round(add.getBoundingClientRect().height) : 0,
          suggestionHeight: suggestion ? Math.round(suggestion.getBoundingClientRect().height) : 0,
          precisionsHeight: precisions ? Math.round(precisions.getBoundingClientRect().height) : 0,
          itemStillThere: Boolean(document.querySelector("[data-collected-item]"))
        };
      });
      assert.equal(metrics.overflow, 0, "aucun débordement horizontal à 375 px");
      assert.ok(metrics.addHeight >= 44, `cible « Ajouter l’information » ≥ 44 px (${metrics.addHeight})`);
      assert.ok(metrics.suggestionHeight >= 44, `cible de suggestion ≥ 44 px (${metrics.suggestionHeight})`);
      assert.ok(metrics.precisionsHeight >= 44, `en-tête « Précisions complémentaires » ≥ 44 px (${metrics.precisionsHeight})`);
      assert.equal(metrics.itemStillThere, true, "les données survivent au changement de viewport");
      /* Retour desktop : la saisie reste en place (aucune perte de contexte). */
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const restored = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(restored.items.length, 1, "l’information est conservée après le va-et-vient de viewport");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur non gérée sur l’ensemble du parcours");
    });
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
});
