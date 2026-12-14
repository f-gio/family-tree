import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { ROOT, startStaticServer } from "./helpers.mjs";

const hooks = `
window.__proofPageTest = {
  show(view = "genealogy") { $("authScreen").hidden = true; $("topbar").hidden = false; setView(view); },
  setSourceValue(value, referenceDateInfo = null) {
    genealogyRecords.genealogyProofs[0].data.sourceValue = value;
    genealogyRecords.genealogyProofs[0].data.referenceDateInfo = referenceDateInfo;
    refreshOpenProofPage();
  },
  seed() {
    const firestoreTimestamp = { toDate() { return new Date("2024-01-01T00:00:00Z"); } };
    const documentItem = {
      id: "proof-document-fixture", title: "Registre justificatif", type: "Acte", fileName: "registre.txt",
      mimeType: "text/plain", fileData: "data:text/plain;base64,SGVsbG8=", personIds: ["proof-person-fixture"]
    };
    const sourceData = { id: "proof-source-fixture", title: "Source de référence", status: "active", documentIds: [documentItem.id], personIds: ["proof-person-fixture"] };
    const source = { id: sourceData.id, data: sourceData };
    const proofData = {
      id: "proof-detail-fixture", factId: "birth-fixture", factType: "birth", personIds: ["proof-person-fixture"],
      documentId: documentItem.id, pageId: "folio-4", passageId: "passage-4", passageLineLabel: "Ligne 4",
      sourceValue: "1890", relation: "supports", technicalStatus: "active",
      citationIt: { textIt: "nata il quindici marzo", translationFr: "née le quinze mars" },
      citationFr: { textIt: "nata il quindici marzo", translationFr: "née le quinze mars" },
      interpretation: "La date est confirmée par l’acte."
    };
    const proof = { id: proofData.id, data: proofData, authorUid: "fixture-author" };
    const relatedProofData = { ...proofData, id: "proof-related-fixture", factId: "birth-related", relation: "contradicts", personIds: [] };
    const personRecord = {
      id: "proof-person-fixture", firstName: "Ada", middleName: "Maria", lastName: "Test", gender: "F",
      birthDate: "1890", deathDate: "1960", place: "Palermo", deathPlace: "Rome", partnerIds: [], childIds: [], inTree: true
    };
    people = [personRecord];
    documents = [documentItem];
    loadedPeople = loadedDocuments = true;
    genealogyRecords = {
      sourceDocuments: [source],
      sourceRevisions: [],
      transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [proof, { id: relatedProofData.id, data: relatedProofData }],
      genealogyProofRevisions: [{ id: "proof-revision-fixture", objectId: proof.id, eventType: "proof.created", createdAt: firestoreTimestamp, authorUid: "fixture-author" }],
      factConclusions: [], conclusionRevisions: [], genealogyAssertions: [], genealogyAssertionRevisions: [],
      genealogyFacts: [], genealogyFactRevisions: [], genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set(["sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions", "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions", "genealogyEvents", "genealogyNotifications"]);
    currentUserProfile = { role: "admin" };
    adminUsersCache = [{ id: "fixture-author", displayName: "Auteur de démonstration" }];
    renderGenealogyWorkspace();
  },
  openProof() { openGenealogyItem("proof", "proof-detail-fixture"); },
  openSource() { openGenealogyItem("source", "proof-source-fixture"); },
  async openDocumentThenProof() {
    setView("documents");
    await openStoredDocument(documents[0], "documents");
    openUnifiedProof(documents[0].id, "proof-detail-fixture");
  },
  openPerson() {
    setView("directory");
    if (!document.getElementById("proof-person-spacer")) {
      const spacer = document.createElement("div");
      spacer.id = "proof-person-spacer";
      spacer.style.height = "2600px";
      $("directoryView").append(spacer);
    }
    window.scrollTo({ top: 450, behavior: "instant" });
    openPerson(people[0], "directory");
    setPersonSection("documents");
    $("firstName").value = "Ada modifiée localement";
    const panel = document.querySelector('[data-person-panel="documents"]');
    if (panel) panel.scrollTop = 25;
  },
  setRole(role) { currentUserProfile = { role }; refreshOpenProofPage(); },
  setProofStatus(status) {
    genealogyRecords.genealogyProofs.find(item => item.id === "proof-detail-fixture").data.technicalStatus = status;
    refreshOpenProofPage();
  },
  setUnassociatedProof() {
    const proof = genealogyRecords.genealogyProofs.find(item => item.id === "proof-detail-fixture");
    proof.data.personIds = [];
    proof.data.documentId = null;
    refreshOpenProofPage();
  },
  openLegacyProof(mode = "list", kind = "birth") {
    const isProfession = kind === "profession";
    if (isProfession && !people[0].professions) {
      people[0].professions = [{
        id: "legacy-profession-entry",
        label: "Archiviste",
        dateInfo: { type: "year", year: 1932 },
        attestations: [{
          id: "legacy-profession-proof-fixture",
          date: { type: "year", year: 1932 },
          comment: "Profession projetée",
          documentIds: ["proof-document-fixture"],
          sourceIds: [],
          proofIds: [],
          relation: "supports"
        }]
      }];
    } else if (!isProfession && !people[0].birthAttestations) {
      people[0].birthAttestations = [{
        id: "legacy-proof-fixture",
        date: { type: "year", year: 1890 },
        comment: "Attestation historique à corriger",
        documentIds: ["proof-document-fixture"],
        sourceIds: [],
        proofIds: [],
        relation: "contradicts"
      }];
    }
    activeProofPageItem = null;
    proofPageReturnContext = null;
    setView("genealogy");
    activeResearchTab = "proofs";
    researchDisplayMode = mode;
    renderResearchProofs($("genealogyResults"), "");
    const rowPrefix = isProfession
      ? "person:proof-person-fixture:professions:legacy-profession-entry:"
      : "person:proof-person-fixture:birthAttestations:";
    $("genealogyResults").querySelector('[data-genealogy-tile-id^="' + rowPrefix + '"]')?.click();
  },
  legacyEditState() {
    const attestation = genealogyLegacyAttestations(people, families)
      .find(value => value.key === activeProofPageItem?.record?.id)?.attestation;
    return {
      personPageVisible: !$("personDetailView").hidden,
      personInlineEditing: personPageInlineEditing,
      attestationDialogOpen: $("personAttestationDialog").open,
      comment: $("journeyAttComment")?.value || "",
      relation: $("journeyAttRelation")?.value || "",
      selectedDocumentIds: [...(journeyAttestationDraft.documentIds || [])],
      attestation: structuredClone(attestation || {}),
      professionLabel: people[0].professions?.[0]?.label || "",
      reviseHidden: $("proofPageReviseBtn").hidden
    };
  },
  state() {
    return {
      view: activeView,
      proofVisible: !$('proofDetailView').hidden,
      sourceVisible: !$('sourceDetailView').hidden,
      archiveVisible: !$('genealogyView').hidden,
      documentsVisible: !$('documentsView').hidden,
      personDialogOpen: $('personDialog').open,
      viewerOpen: !$('documentDetailView').hidden,
      title: $('proofPageTitle').textContent,
      returnContext: proofPageReturnContext ? { ...proofPageReturnContext } : null,
      search: $('genealogySearch').value,
      filter: $('genealogyKindFilter').value,
      archiveScroll: window.scrollY,
      personName: $('firstName').value,
      personSection: activePersonSection,
      personScroll: document.querySelector('[data-person-panel="documents"]')?.scrollTop || 0,
      primaryReviseHidden: $('proofPageReviseBtn').hidden,
      actionLabels: [...$('proofPageActionsMenu').querySelectorAll('[data-genealogy-item-action]')].map(button => button.dataset.genealogyItemAction),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      backHeight: (() => { const pageBack = document.querySelector('#proofPageBackBtn'); const box = pageBack.getBoundingClientRect(); return box.height > 0 && getComputedStyle(pageBack).display !== "none" ? box.height : document.querySelector('#proofMobileBackBtn').getBoundingClientRect().height; })(),
      reviseHeight: $('proofPageReviseBtn').getBoundingClientRect().height,
      menuHeight: (() => { const pageMenu = document.querySelector('#proofPageActions > summary'); const box = pageMenu.getBoundingClientRect(); return box.height > 0 && getComputedStyle(pageMenu).display !== "none" ? box.height : document.querySelector('#proofMobileActions > summary').getBoundingClientRect().height; })(),
      reviseY: $('proofPageReviseBtn').getBoundingClientRect().y,
      menuY: (() => { const pageMenu = document.querySelector('#proofPageActions > summary'); const box = pageMenu.getBoundingClientRect(); return box.height > 0 && getComputedStyle(pageMenu).display !== "none" ? box.y : document.querySelector('#proofMobileActions > summary').getBoundingClientRect().y; })(),
      mobileHeaderVisible: (() => { const header = document.querySelector('#proofMobileHeader'); return getComputedStyle(header).display !== "none" && header.getBoundingClientRect().height > 0; })(),
      mobileBackHeight: document.querySelector('#proofMobileBackBtn').getBoundingClientRect().height,
      mobileTitleCenterDelta: (() => { const box = document.querySelector('#proofMobileHeader > strong').getBoundingClientRect(); return Math.round((box.left + box.right) / 2 - innerWidth / 2); })(),
      contentBackDisplay: getComputedStyle(document.querySelector('#proofPageBackBtn')).display,
      pageMenuDisplay: getComputedStyle(document.querySelector('#proofPageActions')).display,
      documentLinkHeight: document.querySelector('#proofPageContent [data-source-document-open]')?.getBoundingClientRect().height || 0,
      personLinkHeight: document.querySelector('#proofPageContent [data-genealogy-person]')?.getBoundingClientRect().height || 0,
      sourceLinkHeight: document.querySelector('#proofPageContent [data-proof-source-open]')?.getBoundingClientRect().height || 0,
      relatedProofHeight: document.querySelector('#proofPageContent [data-open-genealogy="proof"]')?.getBoundingClientRect().height || 0,
      technicalSummaryHeight: document.querySelector('#proofPageContent .genealogy-proof-technical > summary')?.getBoundingClientRect().height || 0,
      factColumnCount: document.querySelector('#proofPageContent .document-unified-facts') ? getComputedStyle(document.querySelector('#proofPageContent .document-unified-facts')).gridTemplateColumns.split(' ').length : 0
    };
  }
};`;

test("la page Preuve restitue chaque origine et conserve les parcours métier", async t => {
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
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__proofPageTest === "object");
    await page.evaluate(() => { window.__proofPageTest.show(); window.__proofPageTest.seed(); });

    /* Archives → Preuve → Archives : filtres et défilement préservés. */
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "3000px";
      document.getElementById("genealogyView").append(spacer);
      document.getElementById("genealogySearch").value = "Naissance";
      document.getElementById("genealogyKindFilter").value = "proofs";
      window.scrollTo({ top: 900, behavior: "instant" });
    });
    const archiveScroll = await page.evaluate(() => window.scrollY);
    await page.evaluate(() => window.__proofPageTest.openProof());
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    let state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.title, "Naissance");
    assert.ok(state.archiveScroll <= 40, `fiche Preuve ouverte depuis son haut malgré Archives défilée (scrollY=${state.archiveScroll}, départ ${archiveScroll})`);
    assert.equal(await page.locator("#proofPageBackBtn").getAttribute("aria-label"), "Retour aux archives");
    assert.equal(await page.locator("#proofPageBackBtn").evaluate(element => getComputedStyle(element).fontSize), "14px", "Retour commun en 14 px");
    assert.equal(await page.locator(".topbar .main-nav").evaluate(element => getComputedStyle(element).display), "none", "navigation masquée dans la fiche Preuve");
    assert.match(await page.locator("#proofDetailView .consultation-breadcrumb").innerText(), /Documents[\s\S]*Registre justificatif[\s\S]*Naissance/);
    assert.equal(await page.locator("#proofPageBreadcrumb [aria-current='page']").count(), 1, "le dernier niveau reste non cliquable");
    await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-intermediate[data-consultation-breadcrumb-action='document']").click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    assert.equal(await page.locator("#viewerTitle").textContent(), "Registre justificatif", "Document parent du fil ouvre sa fiche");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.equal(await page.locator("#proofPageTitle").getAttribute("aria-label"), state.title, "titre complet accessible");
    assert.ok(await page.locator("#proofDetailView header.dedicated-page-header").count(), "en-tête partagé de page dédiée");
    const revisionHistory = await page.locator("#proofPageContent .source-detail-history").innerText();
    assert.doesNotMatch(revisionHistory, /Invalid Date|fixture-author|proof-revision-fixture/);
    assert.match(revisionHistory, /Auteur de démonstration/);
    assert.equal(state.factColumnCount, 2, "faits structurés en deux colonnes sur ordinateur");
    assert.match(await page.locator("#proofPageContent").innerText(), /VALEUR DOCUMENTAIRE[\s\S]*Naissance\s*:\s*1890/i);
    assert.doesNotMatch(await page.locator("#proofPageContent").innerText(), /\[object Object\]/);
    await page.evaluate(() => window.__proofPageTest.setSourceValue({ value: "Metz", placeInfo: { name: "Metz", countryCode: "FRA" }, dateInfo: { type: "between", from: 1930, to: 1940 } }, null));
    assert.match(await page.locator("#proofPageContent").innerText(), /Metz \(FRA\)[\s\S]*de 1930 à 1940/i, "lieu et période structurés sans JSON brut");
    await page.evaluate(() => window.__proofPageTest.setSourceValue({ value: "Femme au foyer", dateInfo: { type: "between", from: 1930, to: 1940 } }, { type: "year", year: 1945 }));
    assert.match(await page.locator("#proofPageContent").innerText(), /Femme au foyer[\s\S]*de 1930 à 1940[\s\S]*Date de référence[\s\S]*1945/i, "valeur, période et référence restent distinctes");
    await page.evaluate(() => window.__proofPageTest.setSourceValue("1890", null));
    assert.match(await page.locator("#proofPageContent").innerText(), /née le quinze mars/);
    assert.match(await page.locator("#proofPageContent").innerText(), /La date est confirmée/);
    assert.ok(await page.locator("#proofPageContent [data-genealogy-person]").count(), "personne associée consultable");
    assert.ok(await page.locator("#proofPageContent [data-source-document-open]").count(), "document justificatif consultable");
    assert.ok(await page.locator("#proofPageContent [data-proof-source-open]").count(), "Source d'origine consultable");
    assert.ok(await page.locator("#proofPageContent .source-detail-history li").count(), "historique de révisions présenté");
    assert.equal(state.primaryReviseHidden, false, "Réviser visible pour l'administrateur");
    assert.ok(state.actionLabels.includes("proof-archive"), "archivage conservé dans les actions secondaires");
    assert.ok(state.actionLabels.includes("delete-official"), "suppression protégée par l'action existante");
    await page.evaluate(() => window.__proofPageTest.setProofStatus("historical"));
    assert.ok(!(await page.evaluate(() => window.__proofPageTest.state())).actionLabels.includes("proof-archive"), "archivage indisponible pour une Preuve déjà historique");
    await page.evaluate(() => window.__proofPageTest.setProofStatus("active"));
    await page.evaluate(() => window.__proofPageTest.setProofStatus("historical"));
    assert.ok(!(await page.evaluate(() => window.__proofPageTest.state())).actionLabels.includes("proof-archive"), "archivage absent quand déjà historique");
    assert.equal((await page.evaluate(() => window.__proofPageTest.state())).primaryReviseHidden, false, "une preuve officielle historique reste révisable pour l’administrateur");
    await page.evaluate(() => window.__proofPageTest.setProofStatus("active"));
    assert.ok(await page.locator("#proofPageContent [data-open-genealogy=proof]").count(), "autre preuve liée consultable");
    assert.deepEqual(state.actionLabels.sort(), ["delete-official", "proof-archive"].sort(), "actions secondaires selon rôle admin");
    assert.equal(state.primaryReviseHidden, false, "révision affichée comme action principale admin");
    await page.click("#proofPageBackBtn");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(80);
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.archiveVisible, true);
    assert.equal(state.search, "Naissance");
    assert.equal(state.filter, "proofs");
    assert.ok(Math.abs(state.archiveScroll - archiveScroll) <= 2, "défilement des Archives restauré");

    /* Source → Preuve → Source ; puis Preuve → Source → Preuve → Source. */
    await page.evaluate(() => window.__proofPageTest.show("genealogy"));
    await page.evaluate(() => window.__proofPageTest.openSource());
    await page.locator('#sourcePageContent [data-open-genealogy="proof"]').first().click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageBreadcrumb").innerText(), /Documents[\s\S]*Registre justificatif[\s\S]*Naissance/);
    assert.equal((await page.evaluate(() => window.__proofPageTest.state())).returnContext.kind, "source");
    await page.click("#proofPageBackBtn");
    await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);
    await page.locator('#sourcePageContent [data-open-genealogy="proof"]').first().click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageContent [data-proof-source-open]").click();
    await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);
    assert.match(await page.locator("#sourcePageBreadcrumb").innerText(), /Documents[\s\S]*Registre justificatif[\s\S]*Source de référence/);
    await page.click("#sourcePageBackBtn");
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.click("#proofPageBackBtn");
    await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);

    /* Document → Preuve → Document : la page Preuve rend le document appelant
       au Retour, puis Preuve → Document → Preuve. */
    await page.evaluate(() => window.__proofPageTest.openDocumentThenProof());
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.returnContext.kind, "document");
    assert.equal(await page.locator("#proofPageBackBtn").getAttribute("aria-label"), "Retour au document");
    await page.click("#proofPageBackBtn");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("documentDetailView").hidden);
    await page.evaluate(() => window.__proofPageTest.openProof());
    await page.locator("#proofPageContent [data-source-document-open]").click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.proofVisible, false, "la page Document remplace la page Preuve");
    assert.equal(state.viewerOpen, true, "lecteur de document affiché");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.equal((await page.evaluate(() => window.__proofPageTest.state())).proofVisible, true, "retour à la page Preuve");

    /* Personne → Preuve → retour Personne : section, brouillon et défilement restaurés. */
    await page.evaluate(() => window.__proofPageTest.openPerson());
    const personOrigin = await page.evaluate(() => window.__proofPageTest.state());
    await page.locator('#personGenealogyEvidenceList [data-view-proof="proof-detail-fixture"]').click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.personDialogOpen, false);
    assert.equal(state.returnContext.kind, "person");
    await page.click("#proofPageBackBtn");
    await page.waitForSelector("#personDialog[open]");
    await page.waitForTimeout(100);
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.personSection, "documents");
    assert.equal(state.personName, "Ada modifiée localement");
    assert.ok(Math.abs(state.archiveScroll - personOrigin.archiveScroll) <= 2, `défilement de la vue Personne restauré (${state.archiveScroll} contre ${personOrigin.archiveScroll})`);

    /* Révision : modal existante au-dessus de la page ; permissions du menu. */
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDialog").open);
    await page.evaluate(() => window.__proofPageTest.openProof());
    await page.evaluate(() => window.__proofPageTest.setSourceValue({ value: "Femme au foyer", dateInfo: { type: "between", from: 1930, to: 1940 } }, { type: "year", year: 1945 }));
    await page.click("#proofPageReviseBtn");
    await page.waitForSelector("#genealogyContributionDialog[open]");
    assert.equal((await page.evaluate(() => window.__proofPageTest.state())).proofVisible, true);
    assert.equal(await page.locator("#proofSourceValue").inputValue(), "Femme au foyer", "révision préremplie avec la valeur documentaire");
    const sourceDateUI = await page.locator("#proofSourceTemporalFields").evaluate(node => ({ hidden: node.hidden, html: node.innerHTML, value: document.querySelector("#journeyDateFrom")?.value }));
    assert.ok(sourceDateUI.html.includes("journeyDateFrom"), `dates documentaires structurées préremplies (${JSON.stringify(sourceDateUI)})`);
    assert.equal(await page.locator("#proofSourceTemporalFields #journeyDateFrom").inputValue(), "1930", "révision préremplie avec la première borne structurée");
    assert.equal(await page.locator("#proofSourceTemporalFields #journeyDateTo").inputValue(), "1940", "révision préremplie avec la seconde borne structurée");
    assert.equal(await page.locator("#proofReferenceDateFields #journeyDateYear").inputValue(), "1945", "date de référence distincte préremplie");
    await page.locator('#genealogyContributionDialog [data-close="genealogyContributionDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("genealogyContributionDialog").open);
    await page.evaluate(() => window.__proofPageTest.setRole("member"));
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.primaryReviseHidden, true, "révision masquée aux non-admins");
    assert.deepEqual(state.actionLabels, [], "actions administrateur absentes pour membre");
    await page.evaluate(() => window.__proofPageTest.setRole("admin"));

    /* Mobile étroit et courant : aucune barre horizontale, actions tactiles. */
    for (const width of [320, 375, 390, 760]) {
      await page.setViewportSize({ width, height: 844 });
      state = await page.evaluate(() => window.__proofPageTest.state());
      assert.equal(state.horizontalOverflow, false, `aucun débordement à ${width}px`);
      assert.equal(await page.locator("#proofPageTitle").evaluate(element => getComputedStyle(element).whiteSpace), "nowrap", `titre Preuve sans coupe au milieu d’un mot à ${width}px`);
      if (width <= 480) {
        assert.equal(await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-intermediate").isVisible(), false, `titre intermédiaire compact à ${width}px`);
        assert.equal(await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-overflow summary").isVisible(), true, `niveau intermédiaire accessible via … à ${width}px`);
        await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-overflow summary").click();
        await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-overflow-menu [data-consultation-breadcrumb-action='document']").click();
        await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
        await page.click("#documentMobileBackBtn");
        await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      }
      /* Header mobile harmonisé (modèle fiche Personne) : le chevron remplace
         le Retour interne, le menu « … » monte dans la topbar. */
      assert.equal(state.mobileHeaderVisible, true, `header mobile de consultation visible à ${width}px`);
      assert.ok(state.mobileBackHeight >= 44, `chevron de retour ≥ 44 px à ${width}px (${state.mobileBackHeight}px)`);
      assert.ok(Math.abs(state.mobileTitleCenterDelta) <= 1, `titre centré horizontalement à ${width}px (${state.mobileTitleCenterDelta}px)`);
      assert.equal(state.contentBackDisplay, "none", `aucun Retour redondant dans le contenu à ${width}px`);
      assert.equal(state.pageMenuDisplay, "none", `menu en page masqué au profit du header à ${width}px`);
      assert.ok(state.backHeight >= 44, `Retour ≥ 44 px à ${width}px`);
      assert.ok(state.reviseHeight >= 44, `Réviser ≥ 44 px à ${width}px`);
      assert.ok(state.menuHeight >= 44, `menu ≥ 44 px à ${width}px`);
      assert.ok(state.documentLinkHeight >= 44, `Document ≥ 44 px à ${width}px`);
      assert.ok(state.personLinkHeight >= 44, `Personne ≥ 44 px à ${width}px`);
      assert.ok(state.sourceLinkHeight >= 44, `Source ≥ 44 px à ${width}px`);
      assert.ok(state.relatedProofHeight >= 44, `Preuve liée ≥ 44 px à ${width}px`);
      assert.ok(state.technicalSummaryHeight >= 44, `Détails techniques ≥ 44 px à ${width}px`);
    }
    await page.evaluate(() => window.__proofPageTest.setUnassociatedProof());
    /* Libellé racine : la mention « Archives » n'existe plus nulle part dans
       l'application (vérifié par recherche dépôt) — la racine courante est
       l'espace Recherches. Couverture conservée : racine rendue, aucun
       intermédiaire Document fabriqué (ligne suivante). */
    assert.equal(await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-root").textContent(), "Recherches", "racine adaptée à une Preuve sans Document parent");
    assert.equal(await page.locator("#proofPageBreadcrumb .consultation-breadcrumb-intermediate").count(), 0, "aucun Document non associé proposé");
    assert.match(await page.locator("#proofPageContent").innerText(), /Aucune personne n’est associée à cette preuve/);
    assert.match(await page.locator("#proofPageContent").innerText(), /Aucun document associé à cette preuve/);
    assert.match(await page.locator("#proofPageContent").innerText(), /Aucun document ou source d’origine n’est indiqué/);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__proofPageTest.openLegacyProof("list"));
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden
      && document.getElementById("proofPageBadges").innerText.includes("Attestation historique"));
    state = await page.evaluate(() => window.__proofPageTest.state());
    assert.equal(state.primaryReviseHidden, false, "une attestation historique doit proposer Réviser à l’administrateur");
    assert.match(await page.locator("#proofPageContent").innerText(), /Attestation historique à corriger/);
    await page.click("#proofPageBackBtn");
    await page.waitForFunction(() => document.getElementById("proofDetailView").hidden);
    await page.evaluate(() => window.__proofPageTest.openLegacyProof("cards", "profession"));
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageContent").innerText(), /Profession projetée/, "profession projetée accessible depuis la grille Recherches");
    await page.evaluate(() => window.__proofPageTest.setRole("member"));
    assert.equal((await page.evaluate(() => window.__proofPageTest.state())).primaryReviseHidden, true, "Réviser masqué au membre");
    await page.evaluate(() => window.__proofPageTest.setRole("admin"));
    await page.click("#proofPageReviseBtn");
    await page.waitForFunction(() => window.__proofPageTest.legacyEditState().attestationDialogOpen, null, { timeout: 5000 })
      .catch(async error => { throw new Error(`${error.message}; état=${JSON.stringify(await page.evaluate(() => window.__proofPageTest.legacyEditState()))}`); });
    let legacyState = await page.evaluate(() => window.__proofPageTest.legacyEditState());
    assert.equal(legacyState.personPageVisible, true, "la révision utilise la fiche Personne existante");
    assert.equal(legacyState.personInlineEditing, true, "la modification reste dans la session atomique Personne");
    assert.equal(legacyState.comment, "Profession projetée", "commentaire de profession prérempli");
    assert.equal(legacyState.relation, "supports", "qualification historique préservée");
    assert.deepEqual(legacyState.selectedDocumentIds, ["proof-document-fixture"], "document historique prérempli dans le formulaire commun");
    assert.equal(legacyState.professionLabel, "Archiviste", "profession projetée inchangée par la révision du justificatif");
    await page.click("#personAttestationDialogActions [data-journey-attestation-cancel]");
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    legacyState = await page.evaluate(() => window.__proofPageTest.legacyEditState());
    assert.equal(legacyState.attestation.id, "legacy-profession-proof-fixture", "identifiant historique conservé après annulation");
    assert.equal(legacyState.attestation.comment, "Profession projetée", "annulation sans mutation de l’attestation source");
    assert.deepEqual(legacyState.attestation.documentIds, ["proof-document-fixture"], "référence documentaire conservée après annulation");
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
