import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

const captureDir = process.env.MISSION_001_SCREENSHOT_DIR
  || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001-captures";
const hooks = `
window.__mission001 = {
  collectionWrites: [],
  proofWrites: [],
  registerCollection(state) {
    this.collectionWrites.push(structuredClone(state));
    const saved = structuredClone(state);
    for (const item of saved.items) if (item.selected && item.status !== "registered") item.status = "registered";
    return { state: saved, applied: saved.items.filter(item => item.selected).map(() => ({ status: "registered" })) };
  },
  reviseOfficial(payload) {
    this.proofWrites.push(structuredClone(payload));
    const current = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
    if (current && payload.data) current.data = { ...current.data, ...payload.data };
  },
  seed() {
    people = [{ id: "mission-person", firstName: "Ada", lastName: "Rossi", gender: "F",
      birthDateInfo: { type: "year", year: 1890 }, place: "Palermo", inTree: true,
      updatedByName: "Compte de test" }];
    families = [];
    documents = [
      { id: "mission-doc-a", title: "Acte de naissance synthétique", type: "Acte", fileName: "acte-a.svg", mimeType: "image/svg+xml", personIds: ["mission-person"] },
      { id: "mission-doc-b", title: "Registre synthétique", type: "Registre", fileName: "acte-b.svg", mimeType: "image/svg+xml", personIds: ["mission-person"] }
    ];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{ id: "mission-proof-a", data: {
        id: "mission-proof-a", factId: "fact~person~mission-person~birth", factType: "birth",
        personIds: ["mission-person"], documentId: "mission-doc-a", relation: "supports",
        technicalStatus: "active", sourceValue: "1890", interpretation: ""
      } }],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: [], genealogyAssertionRevisions: [], genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set([
      "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
      "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
      "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions",
      "genealogyProposals", "genealogyEvents", "genealogyNotifications"
    ]);
    currentUserProfile = { role: "admin", status: "approved", displayName: "Compte de test" };
    treeCatalogState = "ready";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    renderTree();
    setView("directory");
  },
  context() {
    return {
      personId: activeCollectionContext?.personId || "",
      documentIds: [...journeyAttestationDraft.documentIds],
      comments: structuredClone(journeyAttestationDraft.contextualComments),
      subjects: collectedComposer?.subjects?.map(subject => subject.personId) || [],
      composer: collectedComposer && { kind: collectedComposer.kind, freeLabel: collectedComposer.freeLabel, literalValue: collectedComposer.literalValue, originDocumentId: collectedComposer.originDocumentId },
      valid: collectionComposerValid(),
      dirty: collectionComposerDirty(),
      pendingAssociationIds: personPageEditSession ? [...personPageEditSession.pendingAssociationIds] : [],
      stashed: [...journeyDraftAssociations.values()].map(state => state.associations.map(item => ({
        existing: item.existing, proofId: item.proofId, pendingRevision: item.pendingRevision, interpretation: item.interpretation
      }))),
      editor: journeyEditor && { personDraftMode: journeyEditor.personDraftMode, documentMode: journeyEditor.documentMode }
    };
  },
  documentCount() { return documents.length; }
  ,showResearchHome() { setView("genealogy"); }
};
const originalRefreshSignupAvailability = refreshSignupAvailability;
refreshSignupAvailability = (...args) => { window.__authReadyForMission001 = true; return originalRefreshSignupAvailability(...args); };
`;

async function openPerson(page) {
  await page.locator('#directoryList [data-directory-person="mission-person"]').click();
  await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
}

async function openCollection(page) {
  await page.locator("#genealogyProposeProofForPersonBtn").click();
  await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
}

async function selectDocument(page, id, label) {
  await page.locator("#journeyDocumentSearch").fill(label);
  await page.locator(`[data-journey-document-pick="${id}"]`).click();
}

async function addInformation(page, id, label, value) {
  await selectDocument(page, id, label);
  await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
  await page.locator('[data-collected-action="record"]').click();
  assert.equal(await page.locator('[data-collected-subject-pick="mission-person"]').getAttribute("aria-pressed"), "true");
  await page.locator("[data-collected-kind-select]").selectOption("free-text");
  await page.locator("[data-collected-field='freeLabel']").fill(label);
  await page.locator("[data-collected-field='literalValue']").fill(value);
  const formState = await page.evaluate(() => window.__mission001.context());
  assert.equal(await page.locator("[data-collection-next]").isEnabled(), true, `composer invalide : ${JSON.stringify(formState)}`);
  await page.locator("[data-collection-next]").click();
}

test("Mission 001 — Recherches Personne : brouillon, annulations, accès et responsive", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
  await mkdir(captureDir, { recursive: true });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: { ok: true } }) });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      const collectionSave = 'await documentCollectionStore.registerSelection(state, { reason: "Relevé documentaire d’une fiche" });';
      assert.ok(source.includes(collectionSave), "le point d’écriture documentaire est interceptable");
      source = source.replace(collectionSave, "await window.__mission001.registerCollection(state);");
      const proofRevision = "await genealogyStore.reviseOfficial({";
      assert.ok(source.includes(proofRevision), "le point d’écriture des relations est interceptable");
      source = source.split(proofRevision).join("await window.__mission001.reviseOfficial({");
      const proofActor = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(proofActor), "l’identité d’auteur des preuves préparées est contrôlée par le harnais");
      source = source.split(proofActor).join('const actorUid = "mission-001-admin";');
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.seed());
    await openPerson(page);
    await page.screenshot({ path: join(captureDir, "T01-consultation-desktop.png"), animations: "disabled" });

    assert.equal(await page.locator("#personPageResearch [data-person-research-collect]").count(), 0, "T01 : pas d’ajout en consultation");
    assert.equal(await page.locator("#personPageResearch [data-view-proof]").count(), 1, "T02 : justificatif existant consultable");
    await page.locator("#personPageResearch [data-view-proof]").click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#genealogyProposeProofForPersonBtn").getAttribute("aria-label"), "Ajouter une collecte documentaire",
      "T03 : action de collecte nommée et accessible en modification");
    await page.screenshot({ path: join(captureDir, "T02-modification-desktop.png"), animations: "disabled" });
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T02-modification-tablette.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openCollection(page);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Relever des informations", "T03 : la nouvelle modale s’ouvre");
    assert.deepEqual(await page.locator("#personAttestationDialog [data-collection-step]").allTextContents(),
      ["Documents", "Informations", "Commentaire"], "T04 : les trois modes sont présents");
    assert.equal((await page.evaluate(() => window.__mission001.context())).personId, "mission-person", "T05 : personne présélectionnée");
    assert.equal(await page.locator("[data-journey-document-create]").isVisible(), false,
      "la création immédiate d’un document n’est pas offerte dans le brouillon Personne");
    await page.screenshot({ path: join(captureDir, "T03-collecte-desktop.png"), animations: "disabled" });

    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Naissance relevée — donnée synthétique");
    assert.equal(await page.locator("#collectionInformations [data-collected-information-items] [data-collected-item]").count(), 1,
      "T06 : l’information est ajoutée au brouillon documentaire");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Commentaire synthétique de recette");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T04-commentaire-mobile.png"), animations: "disabled" });
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T06/T07/T08 : aucune écriture définitive dans la modale");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.match(await page.locator("#personPageEditHost").innerText(), /Informations ajoutées au brouillon/,
      "T06 : le résultat apparaît dans Recherches avant l’enregistrement");
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T06 : affichage unique de l’information préparée");
    const staged = await page.evaluate(() => window.__mission001.context());
    assert.equal(staged.pendingAssociationIds.length, 1, "T07/T08 : relation documentaire elle aussi préparée");

    await openCollection(page);
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T09 : annuler une nouvelle modale conserve le brouillon précédent");

    await openCollection(page);
    await addInformation(page, "mission-doc-b", "Registre synthétique", "Mention du registre — donnée synthétique");
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T09 : une collecte annulée abandonne uniquement ses nouveaux éléments");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T09 : aucune écriture lors de l’annulation");

    const docsBeforePersonCancel = await page.evaluate(() => window.__mission001.documentCount());
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T10 : annulation Personne sans écriture de collecte");
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length), 0, "T10 : aucune relation créée sans parent persisté");
    assert.equal(await page.evaluate(() => window.__mission001.documentCount()), docsBeforePersonCancel, "T10 : aucun document orphelin créé");

    /* Une seconde session validée prouve le report jusqu’au bouton Enregistrer de la fiche. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Information finale synthétique");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Commentaire final synthétique");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const stagedForSave = await page.evaluate(() => window.__mission001.context());
    assert.ok(stagedForSave.pendingAssociationIds.length, `T08/T11 : association en attente ${JSON.stringify(stagedForSave)}`);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T11 : toujours aucune écriture avant Enregistrer la fiche");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T05-brouillon-mobile.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.collectionWrites.length > 0);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1, "T11 : collecte persistée une seule fois");
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length), 1,
      `T11 : relation mise à jour après validation de la fiche, état=${JSON.stringify(await page.evaluate(() => window.__mission001.context()))}`);
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites[0].data.interpretation.includes("Commentaire final synthétique")), true,
      "T11 : commentaire et relation sont persistés ensemble");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites[0].documentId), "mission-doc-a",
      "T07 : le document d’origine est relié à la collecte enregistrée");
    await page.screenshot({ path: join(captureDir, "T05-enregistre-desktop.png"), animations: "disabled" });
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    /* Contrôles de mise en page simulés, sans prétendre à un appareil physique. */
    for (const [width, height] of [[320, 740], [375, 812], [390, 844], [768, 1024], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const geometry = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        addHeight: Math.round(document.getElementById("genealogyProposeProofForPersonBtn").getBoundingClientRect().height),
        label: document.getElementById("genealogyProposeProofForPersonBtn").getAttribute("aria-label")
      }));
      assert.ok(geometry.overflow <= 1, `${width}px : pas de débordement horizontal`);
      assert.ok(geometry.addHeight >= 44, `${width}px : cible Ajouter ≥ 44 px, géométrie=${JSON.stringify(geometry)}`);
      assert.equal(geometry.label, "Ajouter une collecte documentaire", `${width}px : nom accessible du CTA`);
    }

    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1, "T12 : aucun doublon dans la session après enregistrement");
    assert.doesNotMatch(await page.locator("#personPageContent").innerText(), /Ajouter une collecte documentaire/,
      "T14 : la consultation ne reçoit pas de permission supplémentaire");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.locator("#genealogyMoreActions > summary").click();
    await page.locator("#genealogyProposeBtn").click();
    await page.waitForFunction(() => document.getElementById("genealogyContributionDialog").open);
    assert.equal(await page.locator("#genealogyContributionTitle").innerText(), "Proposer une contribution",
      "T13 : l’ancienne modale reste fonctionnelle depuis son parcours autonome");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("genealogyContributionDialog").open);
    assert.deepEqual(errors, [], "aucune erreur JavaScript dans le parcours");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
