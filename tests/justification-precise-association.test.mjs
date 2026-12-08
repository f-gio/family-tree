async function openCollectionStep(page, step) {
  const contextual = await page.locator("#personAttestationDialog .collected-step-nav").isHidden();
  if (contextual) return; // Parcours Personne : Documents et Informations sur une page, sans Récapitulatif.
  const button = page.locator(`#personAttestationDialog [data-collection-step="${step}"]`);
  if (await button.getAttribute("aria-current") !== "step") {
    assert.equal(await button.isDisabled(), false, `étape ${step} accessible dans l’état courant`);
    await button.click();
  }
}
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

const attestationCaptureDir = process.env.ATTESTATION_UX_SCREENSHOT_DIR || "";
async function captureR69(page, name) {
  if (!attestationCaptureDir) return;
  await mkdir(attestationCaptureDir, { recursive: true });
  const style = await page.addStyleTag({ content: "#toast { visibility: hidden !important; }" });
  try {
    await page.locator("#personAttestationDialog").screenshot({
      path: join(attestationCaptureDir, name), animations: "disabled"
    });
  } finally {
    await style.evaluate(node => node.remove());
  }
}

/* Reproduction de la maquette interactive du formulaire d'attestation :
   deux accès documentaires (raccourci de la personne + bibliothèque),
   récapitulatif des documents, tableau des associations, panneau unique
   « Nouveau rapprochement » avec ordre de champs imposé, relation familiale
   précisée à deux personnes, état de vie avec date de référence, et cycle de
   vie des Preuves rattaché à l'événement parent. */

const hooks = `
window.__preciseProofTest = {
  createCalls: [],
  deleteCalls: [],
  reviseCalls: [],
  writes: [],
  collectionWrites: [],
  createOfficial(payload) {
    window.__preciseProofTest.createCalls.push(JSON.parse(JSON.stringify(payload)));
    /* Les Preuves créées deviennent réellement consultables : la réouverture de
       l'attestation doit les recharger sans les dupliquer. */
    if (payload?.type === "proof" && payload.data && typeof payload.data === "object") {
      genealogyRecords.genealogyProofs.push({
        id: payload.id || "proof-created-" + window.__preciseProofTest.createCalls.length,
        data: { ...payload.data, technicalStatus: payload.data.technicalStatus || "active" }
      });
    }
  },
  deleteOfficial(payload) {
    window.__preciseProofTest.deleteCalls.push(JSON.parse(JSON.stringify(payload)));
  },
  reviseOfficial(payload) {
    window.__preciseProofTest.reviseCalls.push(JSON.parse(JSON.stringify(payload)));
    if (payload?.type === "proof" && payload.data && typeof payload.data === "object") {
      const record = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
      if (record) record.data = { ...record.data, ...payload.data };
    }
  },
  writeAttestations(kind, attestations) {
    window.__preciseProofTest.writes.push({ kind, attestations: attestations.map(item => ({ ...item })) });
  },
  setDraft(associations) {
    resetJourneyAttestationDraft({ documentIds: ["precise-doc-2"], associations });
  },
  stash(attestationId) {
    return journeyStashDraftAssociations(attestationId);
  },
  flush(attestationIds) {
    return journeyFlushDraftAssociations(attestationIds);
  },
  pending() {
    return journeyDraftAssociations.size;
  },
  professions(personId) {
    return person(personId)?.professions;
  },
  birthAttestations(personId) {
    return person(personId)?.birthAttestations || [];
  },
  personData(personId) {
    return structuredClone(person(personId) || {});
  },
  stagedPersonDraft() {
    return personPageEditSession ? structuredClone(personPageEditSession.draftPerson) : null;
  },
  subjectState() {
    return { selected: journeyAttestationDraft.composerSubject, query: journeyAttestationDraft.subjectQuery };
  },
  pendingAttestationIds() {
    return personPageEditSession ? [...personPageEditSession.pendingAssociationIds] : [];
  },
  residences(personId) {
    return person(personId)?.residences;
  },
  associations() {
    return journeyAttestationDraft.associations.map(item => ({
      key: item.key, existing: item.existing, pendingRevision: item.pendingRevision,
      sourceValue: item.sourceValue, proofId: item.proofId, factType: item.factType,
      associationId: item.associationId, documentId: item.documentId, factId: item.factId, relation: item.relation
    }));
  },
  placeValue() {
    return journeySourcePlaceControl?.getValue() || null;
  },
  targetId(targetType, ownerId = "precise-a", collection = "", entryId = "") {
    return journeyComposerTargets().find(item => item.targetType === targetType && item.owner?.id === ownerId
      && (!collection || (item.path?.fields?.[0] === collection && item.path.fields[1] === entryId)))?.id || "";
  },
  targetDebug(targetType) {
    return journeyComposerTargets().filter(item => item.targetType === targetType)
      .map(item => ({ id: item.id, targetType: item.targetType, owner: item.owner, path: item.path, label: item.label }));
  },
  addDuplicateResidence() {
    const target = people.find(item => item.id === "precise-a");
    const original = target?.residences?.find(item => item.id === "precise-res");
    if (!target || !original) return false;
    const updated = {
      ...target,
      residences: [...(target.residences || []), { ...structuredClone(original), id: "precise-res-duplicate", attestations: [] }]
    };
    people = people.map(item => item.id === target.id ? updated : item);
    if (activePersonPageItem?.id === target.id) activePersonPageItem = updated;
    return true;
  },
  /* R81 : interception de l'enregistrement d'une collecte « Relever » —
     les informations relevées sont persistées sans écriture Firestore. */
  registerCollection(state) {
    const saved = structuredClone(state);
    for (const item of saved.items) if (item.selected && item.status !== "registered") item.status = "registered";
    window.__preciseProofTest.collectionWrites.push(saved);
    return { state: saved, applied: saved.items.filter(item => item.selected).map(() => ({ status: "registered" })) };
  },
  collectedItems() {
    return collectedAllItems().map(item => ({
      documentId: item.documentId, id: item.id, label: item.label, kind: item.kind,
      status: item.status, literalValue: item.entry && item.entry.literalValue ? item.entry.literalValue : null,
      hasPlaceInfo: Boolean(item.entry && item.entry.placeInfo)
    }));
  },
  /* R81 : la tentative explicite d'ajout d'une justification sans fait —
     exactement le chemin emprunté par l'action d'ajout du panneau. */
  attemptJustify() {
    return addJourneyAssociation();
  },
  /* R81 : donnée historique pré-R81 (association autonome persistée) qui doit
     rester relisible et éditable — compatibilité des données existantes. */
  seedLegacyAutonomousProof() {
    const proofId = "precise-proof-autonomous-residence";
    if (genealogyRecords.genealogyProofs.some(record => record.id === proofId)) return false;
    genealogyRecords.genealogyProofs.push({ id: proofId, data: {
      id: proofId, factId: "fact~person~precise-b~person.residence.place",
      factType: "person.residence.place", personIds: ["precise-b"], documentId: "precise-doc-3",
      relation: "mentions", technicalStatus: "active",
      sourceValue: { value: "Village historique libre" },
      referenceDateInfo: null, citation: { textIt: null, translationFr: null },
      interpretation: "", suspension: null, statusHistory: []
    } });
    return true;
  },
  reset() {
    window.__preciseProofTest.createCalls = [];
    window.__preciseProofTest.deleteCalls = [];
    window.__preciseProofTest.reviseCalls = [];
    window.__preciseProofTest.writes = [];
    window.__preciseProofTest.collectionWrites = [];
  },
  openGlobalCollection() { openDocumentCollectionDialog(null, { research: true }); },
  documentTitle(id) { return documents.find(item => item.id === id)?.title || ""; },
  seed() {
    people = [
      {
        id: "precise-a", firstName: "Ada", lastName: "Rossi", gender: "F", inTree: true,
        birthDateInfo: { type: "year", year: 1890 }, branch: "Ramo Rossi",
        birthAttestations: [{ id: "attestation-shared-proof", documentIds: ["precise-doc-1"], proofIds: ["precise-proof-seed"] }],
        residences: [{ id: "precise-res", place: "Palermo", region: "Sicilia", country: "Italia", countryCode: "IT",
          dateInfo: { type: "year", year: 1910 }, attestations: [] }],
        professions: [{ id: "precise-job", label: "Cartographe", dateInfo: { type: "year", year: 1912 }, attestations: [] }],
        lifeEvents: [{ id: "precise-event", kind: "census", label: "Recensement", dateInfo: { type: "year", year: 1911 }, attestations: [] }]
      },
      { id: "precise-b", firstName: "Bruno", lastName: "Bianchi", gender: "M", inTree: true },
      { id: "precise-c", firstName: "Carlo", lastName: "Benati", gender: "M", inTree: true },
      { id: "precise-d", firstName: "Zaira", lastName: "Zorini", gender: "F", inTree: true, branch: "Ramo Zorini" },
      { id: "precise-e", firstName: "Elena", lastName: "Rossi", gender: "F", inTree: true },
      { id: "precise-f", firstName: "Fabio", lastName: "Rossi", gender: "M", inTree: true },
      { id: "precise-g", firstName: "Giulia", lastName: "Bianchi", gender: "F", inTree: true },
      { id: "precise-h", firstName: "Luca", lastName: "Benati", gender: "M", inTree: true },
      { id: "precise-i", firstName: "Marta", lastName: "Zorini", gender: "F", inTree: true },
      { id: "precise-j", firstName: "Nino", lastName: "Rossi", gender: "M", inTree: true },
      { id: "precise-k", firstName: "Paolo", lastName: "Rossi", gender: "M", inTree: true },
      { id: "precise-l", firstName: "Rosa", lastName: "Rossi", gender: "F", inTree: true },
      { id: "precise-m", firstName: "Sara", lastName: "Rossi", gender: "F", inTree: true },
      { id: "precise-n", firstName: "Tito", lastName: "Rossi", gender: "M", inTree: true }
    ];
    families = [{
      id: "precise-family",
      partnerIds: ["precise-a", "precise-b"],
      childIds: ["precise-c"],
      relationType: "marriage",
      unionDateInfo: { type: "year", year: 1912 },
      endType: "none",
      endDateInfo: { type: "unknown" },
      parentChildLinks: [
        { parentId: "precise-a", childId: "precise-c", type: "biological" },
        { parentId: "precise-b", childId: "precise-c", type: "biological" }
      ]
    }];
    documents = [
      { id: "precise-doc-1", title: "Acte de naissance", type: "Acte", fileName: "acte.pdf", mimeType: "application/pdf", personIds: ["precise-a"] },
      { id: "precise-doc-2", title: "Registre communal", type: "Registre", fileName: "registre.pdf", mimeType: "application/pdf", personIds: ["precise-a"] },
      { id: "precise-doc-3", title: "Photographie de famille", type: "Photo", fileName: "photo.jpg", mimeType: "image/jpeg", personIds: ["precise-a"] },
      { id: "precise-doc-lib", title: "Bibliothèque sans lien", type: "Archive", fileName: "libre.bin", mimeType: "application/octet-stream", personIds: [] }
    ];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{
        id: "precise-proof-seed",
        data: {
          id: "precise-proof-seed",
          factId: "fact~person~precise-a~birth.date",
          factType: "person.birth.date",
          personIds: ["precise-a"],
          documentId: "precise-doc-1",
          relation: "supports",
          technicalStatus: "active",
          sourceValue: null,
          referenceDateInfo: null,
          citation: { textIt: null, translationFr: null },
          interpretation: "",
          suspension: null,
          statusHistory: []
        }
      }],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set(["sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions", "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions", "genealogyProposals", "genealogyEvents", "genealogyNotifications"]);
    currentUserProfile = { role: "admin", displayName: "Archiviste" };
    treeCatalogState = "ready";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    renderTree();
    setView("directory");
  }
};
`;

async function openAttestation(page) {
  await page.evaluate(() => window.__preciseProofTest.openGlobalCollection());
  await page.waitForFunction(() => document.getElementById("personAttestationDialog").open, undefined, { timeout: 10000 });
}
async function selectAssociationFact(page, type, value) {
  await page.locator("#journeyAssociationType").selectOption(type);
  await page.locator("#journeyAssociationFact").selectOption(value);
}

async function pickDocument(page, id) {
  const title = await page.evaluate(documentId => window.__preciseProofTest.documentTitle(documentId), id);
  await page.fill("#journeyDocumentSearch", title);
  await page.locator(`#personAttestationDialog [data-journey-document-pick="${id}"]`).click();
}

/* R81 : une création « Justifier » sans fait correspondant est refusée —
   l'orientation « Relever » remplace le sélecteur, l'action d'ajout est
   bloquée, et la tentative explicite déclenche le message de refus sans
   ajouter de ligne à la liste des justificatifs. Referme ensuite le panneau
   pour laisser place au parcours « Relever ». */
async function refuseFactlessJustification(page, { rows }) {
  const missing = page.locator("[data-journey-fact-missing]");
  assert.equal(await missing.count(), 1,
    "R81 : l’orientation « Relever » remplace le sélecteur de fait quand aucun fait n’existe");
  assert.equal(await page.locator("[data-journey-fact-link-field]").count(), 0,
    "R81 : aucun champ de rattachement n’existe sans fait correspondant");
  assert.match(await missing.locator('[role="status"]').innerText(),
    /utilisez « Relever » pour conserver cette information sans rattachement/,
    "R81 : le message d’orientation invite à utiliser « Relever »");
  assert.equal(await page.locator("[data-collection-next]").isEnabled(), false,
    "R81 : l’action d’ajout est désactivée tant qu’aucun fait n’est rattaché");
  assert.equal(await page.locator("#journeyAssociationList [data-journey-association]").count(), rows,
    "R81 : la liste des justificatifs est inchangée avant la tentative");
  assert.equal(await page.evaluate(() => window.__preciseProofTest.attemptJustify()), false,
    "R81 : la création d’une justification sans fait est refusée");
  assert.equal(await page.locator("#journeyError-association").isVisible(), true,
    "R81 : le refus s’exprime par un message d’erreur visible");
  assert.match(await page.locator("#journeyError-association").innerText(),
    /Aucun fait correspondant n’est enregistré : utilisez « Relever » pour enregistrer cette information sans rattachement\./,
    "R81 : message de refus exact invitant à utiliser « Relever »");
  assert.equal(await page.locator("#journeyAssociationList [data-journey-association]").count(), rows,
    "R81 : la tentative refusée n’ajoute aucune ligne à la liste des justificatifs");
  await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
}

/* R81 : l’information refusée par Justifier est ensuite conservée par le
   parcours « Relever » (`[data-collected-action="record"]`). */
async function recordViaRelever(page, { freeLabel, value, subjectId, subjectQuery }) {
  await page.locator('[data-collected-action="record"]').click();
  await page.locator("[data-collected-subject-search]").fill(subjectQuery);
  await page.locator(`[data-collected-subject-pick="${subjectId}"]`).click();
  await page.locator("[data-collected-kind-select]").selectOption("free-text");
  await page.locator("[data-collected-field='freeLabel']").fill(freeLabel);
  await page.locator("[data-collected-field='literalValue']").fill(value);
  await page.locator("[data-collection-next]").click();
}

test("collecte globale en trois onglets : associations documentaires et relations précisées", { timeout: 180000 }, async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const errors = [];
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (url.startsWith("https://family-tree-geonames.giovannoni-f.workers.dev/")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ geonames: [{ name: "Metz", adminName2: "Moselle", adminName1: "Grand Est", countryName: "France", countryCode: "FR", geonameId: 2994160 }] }) });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      const createHook = "genealogyStore.createOfficial(";
      const deleteHook = "genealogyStore.deleteOfficial(";
      const reviseHook = "await genealogyStore.reviseOfficial(";
      assert.ok(source.includes(createHook), "création officielle appelable depuis le harnais");
      assert.ok(source.includes(deleteHook), "suppression officielle appelable depuis le harnais");
      assert.ok(source.includes(reviseHook), "révision officielle appelable depuis le harnais");
      source = source.split(createHook).join("window.__preciseProofTest.createOfficial(");
      source = source.split(deleteHook).join("window.__preciseProofTest.deleteOfficial(");
      source = source.split(reviseHook).join("await window.__preciseProofTest.reviseOfficial(");
      const attestationHook = 'await updateDoc(doc(db, "people", target.id), { [field]: next });';
      assert.ok(source.includes(attestationHook), "écriture d’attestation appelable depuis le harnais");
      source = source.split(attestationHook).join('await window.__preciseProofTest.writeAttestations(target.kind, next);');
      const actorHook = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(actorHook), "identifiant d’auteur appelable depuis le harnais");
      source = source.split(actorHook).join('const actorUid = "precise-test-admin";');
      const collectionSave = 'await documentCollectionStore.registerSelection(state, { reason: "Relevé documentaire d’une fiche" });';
      assert.ok(source.includes(collectionSave), "écriture de la collecte « Relever » appelable depuis le harnais");
      source = source.split(collectionSave).join('await window.__preciseProofTest.registerCollection(state);');
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });

  const page = await context.newPage();
  const preparedAssociationRows = () => page.locator("#journeyAssociationList [data-journey-association]");
  const persistedAssociationRows = () => page.locator("#journeyExistingProofGroups [data-journey-association]");
  const allAssociationRows = () => page.locator("#journeyAssociationList [data-journey-association], #journeyExistingProofGroups [data-journey-association]");
  const allAssociationText = async () => (await page.locator("#journeyAssociationList, #journeyExistingProofGroups").allTextContents()).join("\n");
  page.on("pageerror", error => errors.push(error.message));
  const nativeDialogs = [];
  page.on("dialog", dialog => { nativeDialogs.push(dialog.message()); dialog.accept().catch(() => {}); });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__preciseProofTest === "object");
    await page.evaluate(() => window.__preciseProofTest.seed());
    await page.waitForFunction(() => Boolean(document.querySelector('#directoryList [data-directory-person="precise-a"]')));
    await page.locator('#directoryList [data-directory-person="precise-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, undefined, { timeout: 10000 });

    await openAttestation(page);

    /* Depuis Recherches, la collecte garde ses trois onglets complets. */
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Relever des informations");
    assert.match(await page.locator("#personAttestationDialogContext").innerText(), /Recherches/, "point d’entrée Recherches conservé");
    assert.equal(await page.locator("#personAttestationDialog .modal-actions [data-journey-attestation-cancel]").count(), 1, "Annuler dans le pied");
    assert.equal(await page.locator("#personAttestationDialog .modal-actions [data-journey-attestation-save]").count(), 1, "Enregistrer dans le pied");

    /* Le parcours global reste séquencé en trois onglets. */
    assert.deepEqual(
      await page.locator("#personAttestationDialog [data-collection-step]").allTextContents(),
      ["Documents", "Informations", "Récapitulatif"],
      "trois étapes de collecte dans l’ordre attendu"
    );
    assert.deepEqual(
      await page.locator("#personAttestationDialog [data-collected-section]").evaluateAll(nodes => nodes.map(node => node.id)),
      ["collectionDocuments", "collectionInformations", "collectionSummary"],
      "chaque étape possède un panneau dédié"
    );
    assert.equal(await page.locator("#collectionDocuments").isVisible(), true, "la sélection documentaire reste visible");
    assert.equal(await page.locator("#collectionInformations").isVisible(), false, "les informations restent dans l’étape suivante");
    assert.equal(await page.locator("#collectionSummary").isVisible(), false, "le récapitulatif est dans la dernière étape");
    assert.equal((await page.locator("#collectionSummaryCommentTitle").textContent()).trim(), "Commentaire général",
      "le commentaire général reste dans le récapitulatif");
    assert.equal(await page.locator("#personAttestationDialog [data-journey-date]").count(), 0,
      "aucune date d’attestation legacy n’est exigée");
    assert.equal(await page.locator("#personAttestationDialog [data-journey-source-check]").count(), 0, "sélection de Sources supprimée");
    assert.equal(await page.locator("#personAttestationDialog [data-journey-attestation-panel-open=\"person\"]").count(), 0,
      "aucun second CTA « Ajouter une autre personne »");

    /* Deux accès documentaires côte à côte, sans case à cocher. */
    const docPanels = await page.locator("#personAttestationDialog .attestation-doc-panels").evaluate(node => ({
      columns: getComputedStyle(node).gridTemplateColumns.split(" ").length,
      titles: [...node.querySelectorAll(".attestation-panel-title-row h5")].map(node2 => node2.textContent.trim())
    }));
    assert.deepEqual(docPanels.titles, ["Rechercher dans la bibliothèque"], "la collecte globale part de la bibliothèque documentaire");
    assert.equal(docPanels.columns, 1, "un seul panneau documentaire global");
    assert.equal(await page.locator("#personAttestationDialog input[type=checkbox][data-journey-document-pick]").count(), 0,
      "aucune case à cocher pour choisir un document");
    assert.equal(await page.locator("#journeyQuickDocumentList [data-journey-document-pick]").count(), 0,
      "aucune personne contextuelle n’impose un accès documentaire");
    assert.doesNotMatch(await page.locator("#personAttestationDialog .attestation-doc-panel").first().innerText(), /Accès rapide/, "pastille d’accès rapide supprimée");
    assert.doesNotMatch(await page.locator("#personAttestationDialog .attestation-doc-panel").first().innerText(), /Documents déjà liés à sa fiche généalogique/,
      "description redondante du raccourci absente");
    assert.doesNotMatch(await page.locator("#personAttestationDialog .attestation-doc-panel").last().innerText(), /Retrouvez un document/,
      "description redondante de la bibliothèque absente");

    /* Bibliothèque : rien avant la saisie. */
    assert.equal(await page.locator("#journeyLibraryResults [data-journey-document-pick]").count(), 0, "aucune bibliothèque affichée par défaut");
    assert.equal((await page.locator("#journeyLibraryResults").innerText()).trim(), "", "aucun texte redondant sous le champ");
    await page.fill("#journeyDocumentSearch", "sans lien");
    assert.equal(await page.locator('#journeyLibraryResults [data-journey-document-pick="precise-doc-lib"]').count(), 1,
      "recherche sur toute la bibliothèque, même non lié");
    assert.ok(await page.locator('#journeyLibraryResults [data-journey-document-pick="precise-doc-lib"] .attestation-pick-check use[href="#icon-plus"]').count(), "pictogramme + conservé dans les résultats de bibliothèque");
    await page.fill("#journeyDocumentSearch", "zzzz");
    assert.match(await page.locator("#journeyLibraryResults").innerText(), /Aucun document ne correspond/, "résultat absent géré");
    await page.fill("#journeyDocumentSearch", "");

    /* Sélection, identité unique sur les deux parcours, récapitulatif. */
    await page.fill("#journeyDocumentSearch", "Acte");
    assert.ok(await page.locator('#journeyLibraryResults [data-journey-document-pick="precise-doc-1"]').isVisible(),
      "document trouvé dans la bibliothèque globale");
    await page.fill("#journeyDocumentSearch", "");
    await pickDocument(page, "precise-doc-1");
    assert.equal(await page.locator("#journeySelectedCount").innerText(), "1 document", "compteur du récapitulatif");
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 1, "récapitulatif distinct");
    assert.ok(await page.locator("#journeyDocumentSelection .attestation-document-open").isVisible(), "tuile entière consultable");
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-view] use[href='#icon-eye']").count(), 0, "aucune icône de consultation redondante");
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-sheet]").count(), 0, "aucun lien indépendant sur le titre");
    await pickDocument(page, "precise-doc-2");
    assert.equal(await page.locator("#journeySelectedCount").innerText(), "2 documents");
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 2,
      "chaque document globalement sélectionné n’apparaît qu’une fois");
    await pickDocument(page, "precise-doc-1");
    assert.equal(await page.locator("#journeySelectedCount").innerText(), "1 document", "désélection possible");
    assert.equal(nativeDialogs.length, 0, "le retrait du document de la sélection ne déclenche pas de confirmation native");
    await pickDocument(page, "precise-doc-1");

    assert.ok(await page.locator("[data-journey-document-create]").isVisible(), "CTA « Ajouter un nouveau document » visible dans l’étape Documents");
    assert.match(await page.locator(".attestation-or").innerText(), /OU/, "séparateur discret dans l’étape Documents");
    await openCollectionStep(page, "informations");
    /* CTA d'ajout : désactivé sans document, actif avec un document. */
    assert.match(await page.locator("#journeyPanelActions").innerText(), /Justifier une information existante/,
      "action de justification présente");
    assert.equal(await page.locator('[data-collected-action="justify"]').isDisabled(), false, "ajout possible");

    /* Liste et panneau unique. */
    assert.equal(await preparedAssociationRows().count(), 0,
      "les associations persistées ne sont pas mélangées aux éléments préparés");
    assert.equal(await persistedAssociationRows().count(), 1,
      "association existante chargée sous son groupe documentaire");
    await page.locator('[data-collected-action="justify"]').click();
    assert.equal(await page.locator("#journeyInfoPanel").count(), 1, "panneau intégré ouvert");
    assert.equal(await page.locator("#journeyPersonPanel").count(), 0, "aucune modale ni panneau secondaire pour ajouter une personne");
    const labels = await page.locator("#journeyInfoPanel .attestation-field-label").allTextContents();
    assert.deepEqual(labels.slice(0, 3), [
      "Qui est concerné ?",
      "Quelle information souhaitez-vous justifier ?",
      "Par quel document ?"
    ], "la personne, l’information puis le document restent dans l’ordre métier");
    assert.ok(labels.includes("Comment le document se rapporte-t-il au fait ?"), "qualification du rapprochement conservée");
    assert.equal(await page.locator("#journeyInfoPanel").locator(".attestation-section-desc").count(), 0,
      "R41 : l’aide répétant exactement le placeholder n’est pas affichée");
    assert.equal(await page.locator("#journeyInfoPanel [data-journey-panel-close]").count(), 1, "une seule croix annule la saisie interne");

    /* Champ 1 : personne présélectionnée, suggestions réelles, recherche globale. */
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "", "aucune personne contextuelle n’est imposée");
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").getAttribute("placeholder"),
      "Recherchez une personne dans l'arbre", "R01.1 : l’aide de saisie est visible dès l’ouverture");
    assert.deepEqual(await page.evaluate(() => window.__preciseProofTest.subjectState()),
      { selected: "", query: "" }, "D01/D02 : ni sélection interne ni recherche préremplie à l’ouverture");
    await page.locator("#journeyAssociationSubjectSearch").click();
    assert.equal(await page.locator("#journeySubjectResults [data-journey-subject-pick]").first()
      .getAttribute("data-journey-subject-pick"), "person:precise-a",
    "R01.1 : la personne actuellement affichée dans la fiche est proposée en premier");
    const initiallyVisible = await page.locator("#journeySubjectResults [data-journey-subject-pick]").evaluateAll(rows => {
      const list = document.getElementById("journeySubjectResults").getBoundingClientRect();
      return rows.filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.top >= list.top && rect.bottom <= list.bottom;
      }).length;
    });
    assert.ok(await page.locator("#journeySubjectResults [data-journey-subject-pick]").count() >= 5,
      "D06 : le jeu synthétique fournit au moins cinq personnes à mesurer");
    assert.ok(initiallyVisible >= 5,
      `D03/D06 : suggestions visibles au clic, lignes entières dans la liste (${initiallyVisible})`);
    for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [375, 812], [320, 740]]) {
      await page.setViewportSize({ width, height });
      const suggestionListStyle = await page.locator("#journeySubjectResults").evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const body = node.closest(".person-attestation-modal-body").getBoundingClientRect();
        const footer = document.querySelector("#personAttestationDialog .modal-actions").getBoundingClientRect();
        const bodyNode = node.closest(".person-attestation-modal-body");
        const anchor = document.querySelector("#journeyAssociationSubjectSearch").getBoundingClientRect();
        const visibleTop = Math.max(bounds.top, body.top, 0);
        const visibleBottom = Math.min(bounds.bottom, body.bottom, footer.top, window.innerHeight);
        const rows = [...node.querySelectorAll("[data-journey-subject-pick]")];
        return {
          maxHeight: getComputedStyle(node).maxHeight,
          overflowY: getComputedStyle(node).overflowY,
          height: bounds.height,
          scrollHeight: node.scrollHeight,
          visibleRowsInList: rows.filter(row => {
            const rect = row.getBoundingClientRect();
            return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
          }).length,
          visibleRowsOnScreen: rows.filter(row => {
            const rect = row.getBoundingClientRect();
            return rect.top >= visibleTop && rect.bottom <= visibleBottom;
          }).length,
          visibleHeight: visibleBottom - visibleTop,
          bodyTop: body.top, bodyBottom: body.bottom, bodyHeight: body.height,
          bodyScrollHeight: bodyNode.scrollHeight, bodyClientHeight: bodyNode.clientHeight, bodyScrollTop: bodyNode.scrollTop,
          anchorTop: anchor.top, anchorBottom: anchor.bottom, listTop: bounds.top, listBottom: bounds.bottom,
          viewportOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        };
      });
      assert.equal(suggestionListStyle.overflowY, "auto", `D07 ${width}px : défilement interne conservé`);
      assert.ok(suggestionListStyle.height > 0, `D06 ${width}px : hauteur réelle mesurée ${JSON.stringify(suggestionListStyle)}`);
      assert.ok(suggestionListStyle.visibleRowsOnScreen > 0, `D06 ${width}px : au moins une tuile entière non masquée par le pied de modale ${JSON.stringify(suggestionListStyle)}`);
      if (width === 1440) {
        assert.ok(suggestionListStyle.visibleRowsOnScreen >= 5,
          `D06 desktop : cinq tuiles entières visibles sans chevaucher le pied de modale ${JSON.stringify(suggestionListStyle)}`);
      }
      assert.ok(suggestionListStyle.viewportOverflow <= 1, `R01.2 ${width}px : aucun débordement horizontal`);
      if (width === 1440 || width === 768 || width === 390) {
        await page.waitForFunction(() => !document.getElementById("toast")?.classList.contains("show"), undefined, { timeout: 5000 });
        await page.screenshot({
          path: `${process.env.MISSION_001_SCREENSHOT_DIR || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001d-captures"}\\D-R01-suggestions-${width}px.png`,
          animations: "disabled"
        });
      }
      if (width === 1440) {
        await page.fill("#journeyAssociationSubjectSearch", "Rossi");
        const searchList = page.locator("#journeySubjectResults");
        const searchMetrics = await searchList.evaluate(node => ({ height: node.clientHeight, scrollHeight: node.scrollHeight, rows: node.querySelectorAll("[data-journey-subject-pick]").length }));
        assert.ok(searchMetrics.rows >= 6 && searchMetrics.scrollHeight > searchMetrics.height,
          `D07 : la recherche synthétique expose plus de cinq résultats et un vrai défilement ${JSON.stringify(searchMetrics)}`);
        const list = searchList;
        const box = await list.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 180);
        await page.waitForFunction(() => document.getElementById("journeySubjectResults").scrollTop > 0);
        assert.ok(await list.evaluate(node => node.scrollTop > 0), "D07 : le geste de défilement fait défiler les suggestions recherchées");
        await list.evaluate(node => { node.scrollTop = 0; });
        await page.fill("#journeyAssociationSubjectSearch", "");
        const initialList = await page.locator("#journeySubjectResults").evaluate(node => ({
          scrollHeight: node.scrollHeight,
          height: node.getBoundingClientRect().height
        }));
        assert.ok(initialList.height > 0, "la liste de suggestions revient à son affichage initial après le test de recherche");
      }
    }
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    const closedSubjectResults = await page.locator("#journeySubjectResults").evaluate(node => ({ display: getComputedStyle(node).display, height: node.getBoundingClientRect().height, border: getComputedStyle(node).borderTopWidth, padding: getComputedStyle(node).paddingTop, background: getComputedStyle(node).backgroundColor }));
    assert.deepEqual(closedSubjectResults, { display: "none", height: 0, border: "0px", padding: "0px", background: "rgba(0, 0, 0, 0)" }, "aucun conteneur visuellement résiduel quand l’autocomplétion est fermée");
    await page.locator("#journeyAssociationSubjectSearch").focus();
    assert.match(await page.locator("#journeySubjectResults").innerText(), /Conjoint/, "conjoint réellement connu suggéré");
    assert.match(await page.locator("#journeySubjectResults").innerText(), /Ramo Rossi/, "branche familiale affichée dans les résultats");
    assert.ok(await page.locator("#journeySubjectResults .attestation-pick-check use[href='#icon-plus']").count() > 0, "la ligne de sélection présente son action visuelle");
    await page.fill("#journeyAssociationSubjectSearch", "Zai");
    await page.locator('[data-journey-subject-pick="person:precise-d"]').click();
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Zaira Zorini", "recherche globale et sélection d’une personne sans lien familial");
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "carlo");
    await page.locator('[data-journey-subject-pick="person:precise-c"]').click();
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Carlo Benati", "recherche globale et sélection unique");
    await page.fill("#journeyAssociationSubjectSearch", "");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();

    /* Champ 2 : catégories, sans identifiant technique. */
    const groups = await page.locator("#journeyAssociationType optgroup").evaluateAll(nodes => nodes.map(node => node.getAttribute("label")));
    assert.ok(groups.includes("Identité"), "catégorie Identité");
    assert.ok(groups.includes("Naissance"), "catégorie Naissance");
    assert.ok(groups.includes("Décès et état de vie"), "catégorie Décès et état de vie");
    assert.ok(groups.includes("Famille et filiation"), "catégorie Famille et filiation");
    assert.ok(groups.includes("Résidence"), "catégorie Résidence");
    assert.ok(groups.includes("Profession"), "catégorie Profession");
    assert.ok(groups.includes("Parcours"), "catégorie Parcours");
    const typeLabels = await page.locator("#journeyAssociationType option").allTextContents();
    assert.ok(typeLabels.some(label => label.includes("Recensement")), "le type réel de l’événement existant est proposé");
    assert.ok(typeLabels.some(label => label.includes("Baptême")),
      "R70 : Baptême est un type documentaire sélectionnable, indépendamment d’une occurrence officielle");
    await page.locator("#journeyAssociationType").selectOption("event:baptism");
    assert.equal(await page.locator("#journeyAssociationFact").count(), 0,
      "R69 : aucun sélecteur d’occurrence n’existe quand Ada n’a aucun fait Baptême");
    assert.equal(await page.locator("[data-journey-fact-link-field]").count(), 0,
      "R81 : aucun champ de rattachement n’est proposé sans fait Baptême");
    assert.equal(await page.locator("[data-journey-fact-missing]").count(), 1,
      "R81 : l’orientation « Relever » remplace le sélecteur de fait quand aucun fait Baptême n’existe");
    assert.match(await page.locator("[data-journey-fact-missing]").innerText(),
      /utilisez « Relever » pour conserver cette information sans rattachement/,
      "R81 : le message d’orientation vers « Relever » est affiché pour le Baptême");
    assert.equal(await page.evaluate(() => window.__preciseProofTest.personData("precise-a").lifeEvents.length), 1,
      "sélectionner le type Baptême ne crée aucune occurrence officielle");
    await page.locator("#journeyAssociationType").selectOption("relation:family.parentChild.parent");
    const factLabels = await page.locator("#journeyAssociationFact option").allTextContents();
    assert.ok(factLabels.some(label => label.includes("Est la mère de Carlo Benati")), "relation présentée en langage naturel et contextualisée");
    assert.ok(factLabels.every(label => !label.includes("~")), "aucun identifiant technique affiché");
    await page.locator("#journeyAssociationType").selectOption("residence");
    assert.equal(await page.locator("[data-journey-fact-link-field]").isVisible(), true,
      "R69 : le rattachement est affiché quand des faits de résidence existent");
    assert.equal(await page.locator("[data-journey-fact-link-field] label").innerText(), "Rattacher à un fait existant",
      "R69 : libellé exact, sans caractère facultatif");
    /* R52 : un fait répété fournit au formulaire la copie initiale structurée
       du lieu et de la date, sans toucher à la valeur officielle. */
    const preciseResidence = await page.evaluate(() => window.__preciseProofTest.targetId(
      "person.residence.place", "precise-a", "residences", "precise-res"
    ));
    assert.ok(preciseResidence, "résidence précise d’Ada disponible dans Recherches");
    const r69Control = await page.locator("#journeyAssociationFact").evaluate(select => ({
      background: getComputedStyle(select).backgroundColor,
      disabled: select.disabled,
      options: [...select.options].map(option => ({
        value: option.value,
        label: option.textContent.trim()
      }))
    }));
    assert.equal(r69Control.background, "rgb(243, 238, 229)",
      "R69 : contrôle interactif sur la surface neutre grisée");
    assert.equal(r69Control.disabled, false, "R69 : le contrôle demeure interactif");
    assert.ok(r69Control.options.every(option => !option.label.includes("Aucun rattachement")),
      `R81/R69 : aucune option « Aucun rattachement » n’est proposée en création (${JSON.stringify(r69Control.options)})`);
    assert.ok(r69Control.options.every(option => option.value !== ""),
      `R81/R69 : aucune option ne vaut « » — l’unique fait de résidence est renseigné, sans placeholder (${JSON.stringify(r69Control.options)})`);
    assert.equal(r69Control.options.length, 1,
      "R81/R69 : une seule option — une résidence réelle correspond à UN fait, sans double occurrence technique");
    const r69Fact = r69Control.options[0];
    assert.equal(r69Fact.value, preciseResidence,
      "R81 : le fait unique de résidence d’Ada est présélectionné (identifiant réel de la résidence)");
    assert.match(r69Fact.label, /Résidence à Palermo, Sicilia, Italia · 1910/,
      `R69 : option limitée au fait existant précis (${JSON.stringify(r69Fact)})`);
    assert.equal(new Set(r69Control.options.map(option => option.value)).size, 1,
      "R81 : une seule option pour l’unique résidence réelle — aucune seconde occurrence technique n’est proposée");
    const r69Gap = await page.evaluate(() => {
      const label = document.querySelector('[data-journey-fact-link-field] label').getBoundingClientRect();
      const field = document.getElementById("journeyAssociationFact").getBoundingClientRect();
      return Math.round((field.top - label.bottom) * 10) / 10;
    });
    assert.equal(r69Gap, 6, `R69/R56 : écart rendu libellé→sélecteur exactement 6 px`);
    console.log(`R56 mesures R69 champ-fait: ${r69Gap}px`);
    await captureR69(page, "v73-r69-avec-fait.png");
    const r69ResponsiveMeasurements = [];
    for (const [width, height] of [[768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const measurement = await page.evaluate(() => {
        const label = document.querySelector("[data-journey-fact-link-field] label")?.getBoundingClientRect();
        const field = document.getElementById("journeyAssociationFact")?.getBoundingClientRect();
        return {
          viewport: window.innerWidth,
          gap: label && field ? Math.round((field.top - label.bottom) * 10) / 10 : null,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          visible: Boolean(field?.height)
        };
      });
      assert.equal(measurement.viewport, width);
      assert.equal(measurement.visible, true, `R69 ${width}px : le sélecteur de fait est rendu`);
      assert.equal(measurement.gap, 6, `R69 ${width}px : écart libellé/sélecteur exact`);
      assert.ok(measurement.overflow <= 1, `R69 ${width}px : aucun débordement horizontal`);
      r69ResponsiveMeasurements.push(measurement);
    }
    assert.deepEqual(r69ResponsiveMeasurements.map(item => item.viewport), [768, 1440]);
    await page.setViewportSize({ width: 1280, height: 900 });

    /* R52 : le fait unique (identifiant calculé plus haut) est sélectionné
       pour charger la copie structurée du lieu et de la date. */
    await selectAssociationFact(page, "residence", preciseResidence);
    assert.equal(await page.locator("#journeyInfoPanel #journeySourceValue").inputValue(), "Palermo — Sicilia, Italia",
      "R52 : le lieu structuré de la résidence est prérempli sans perte de région ni de pays");
    assert.deepEqual(await page.evaluate(() => window.__preciseProofTest.placeValue()),
      { text: "Palermo", placeInfo: { name: "Palermo", region: "Sicilia", country: "Italia", countryCode: "IT", geonamesId: null } },
      "R52 : les métadonnées géographiques existantes sont conservées dans le contrôle");
    assert.equal(await page.locator("#journeyInfoPanel #journeyDateYear").inputValue(), "1910",
      "R52 : la date structurée de la résidence conserve sa précision annuelle");
    assert.deepEqual((await page.evaluate(() => window.__preciseProofTest.residences("precise-a")))[0],
      { id: "precise-res", place: "Palermo", region: "Sicilia", country: "Italia", countryCode: "IT",
        dateInfo: { type: "year", year: 1910 }, attestations: [] },
      "R52 : le préremplissage n’altère pas la résidence officielle");
    const birthTargetId = await page.evaluate(() => window.__preciseProofTest.targetId("person.birth.date"));
    await page.locator("#journeyInfoPanel #journeySourceValue").fill("Palermo modifié");
    await page.locator("#journeyAssociationType").selectOption("birth");
    assert.ok(nativeDialogs.some(message => /Changer de fait ou de type remplacera les valeurs attestées/i.test(message)),
      "R52 : le changement de cible avertit avant de remplacer une saisie déjà engagée");
    await selectAssociationFact(page, "birth", birthTargetId);
    await selectAssociationFact(page, "residence", preciseResidence);
    assert.equal(await page.locator("#journeyInfoPanel #journeySourceValue").inputValue(), "Palermo — Sicilia, Italia",
      "R52 : après confirmation, le nouveau fait recharge uniquement ses propres valeurs");

    /* Champ 3 : uniquement les documents sélectionnés, sans préremplissage
       quand plusieurs sont retenus. */
    assert.equal(await page.locator("#journeyAssociationDocument option").count(), 2, "deux documents retenus, l’un prérempli");
    await openCollectionStep(page, "documents");
    await pickDocument(page, "precise-doc-3");
    await openCollectionStep(page, "informations");
    assert.equal(await page.locator("#journeyAssociationDocument option").count(), 3, "troisième document ajouté");
    await page.selectOption("#journeyAssociationDocument", "precise-doc-1");

    /* Relation familiale : deuxième personne et phrase de confirmation. */
    await selectAssociationFact(page, "relation:family.parentChild.parent", { label: "Est la mère de Carlo Benati" });
    assert.equal(await page.locator("[data-journey-relation-block]").evaluate(node => node.hidden), false, "bloc relation affiché");
    const closedSecondResults = await page.locator("#journeySecondResults").evaluate(node => ({
      display: getComputedStyle(node).display, height: node.getBoundingClientRect().height
    }));
    assert.deepEqual(closedSecondResults, { display: "none", height: 0 }, "aucun résidu visuel avant ouverture des suggestions");
    assert.match(await page.locator("[data-journey-relation-block]").innerText(), /De quelle personne\s*\?/, "recherche compacte de la deuxième personne");
    assert.doesNotMatch(await page.locator("[data-journey-relation-block]").innerText(), /Première personne/, "la première personne n’est pas redemandée");
    assert.match(await page.locator("#journeyRelationPhrase").innerText(), /Ada Rossi est la mère de Carlo Benati\./, "phrase construite avec les vraies personnes");
    /* La personne concernée est exclue des choix de seconde personne. */
    await page.fill("#journeySecondSearch", "Ada");
    assert.equal(await page.locator('[data-journey-second-pick="precise-a"]').count(), 0, "la première personne est exclue des résultats globaux");
    /* Relation absente de l’arbre : aucun identifiant n’est fabriqué. */
    await page.fill("#journeySecondSearch", "Bruno");
    await page.locator('[data-journey-second-pick="precise-b"]').click();
    assert.match(await page.locator("#journeyRelationPhrase").innerText(), /Ada Rossi est la mère de Bruno Bianchi/, "phrase affichée pour la combinaison choisie");
    await page.locator("[data-collection-next]").click();
    assert.match(await page.locator("#journeyError-association").innerText(), /pas enregistré dans l’arbre/, "relation non enregistrée bloquée");
    assert.equal(await preparedAssociationRows().count(), 0, "aucune nouvelle ligne fabriquée");
    assert.equal(await persistedAssociationRows().count(), 1,
      "le justificatif existant du document sélectionné reste distinct du fait en cours");
    await page.fill("#journeySecondSearch", "Carlo");
    await page.locator('[data-journey-second-pick="precise-c"]').click();
    await page.locator("[data-collection-next]").click();
    assert.equal(await page.locator("#journeyInfoPanel").count(), 0, "panneau refermé après validation");
    assert.equal(await preparedAssociationRows().count(), 1, "nouveau justificatif ajouté au brouillon");
    assert.equal(await persistedAssociationRows().count(), 1,
      "le justificatif déjà enregistré reste affiché dans son groupe documentaire");
    assert.match(await allAssociationText(), /Ada Rossi est la mère de Carlo Benati\./, "l’association relationnelle restitue ses deux personnes");

    /* État de vie à une date avec date de référence. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-1");
    await page.locator("#journeyAssociationSubjectSearch").focus();
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await selectAssociationFact(page, "person.death.aliveAt", { label: "Vivant à cette date" });
    assert.equal(await page.locator("[data-journey-relation-block]").evaluate(node => node.hidden), true, "bloc relation masqué");
    assert.equal(await page.locator("[data-journey-reference-date]").evaluate(node => node.hidden), false, "date de référence affichée");
    for (const [type, panel] of [
      ["exact", "exact"], ["year", "year"], ["about", "about"], ["between", "between"], ["unknown", ""]
    ]) {
      const control = page.locator(`#journeyInfoPanel [data-journey-date-type="${type}"]`);
      await control.click();
      assert.equal(await control.getAttribute("aria-pressed"), "true", `R70 : mode de date ${type} activé`);
      if (panel) {
        assert.equal(await page.locator(`#journeyInfoPanel [data-journey-panel="${panel}"]`).isVisible(), true,
          `R70 : panneau du mode ${type} affiché`);
      } else {
        assert.equal(await page.locator("#journeyInfoPanel [data-journey-panel]:not([hidden]) input").count(), 0,
          "R70 : mode date inconnue sans champ de date résiduel");
      }
    }
    await page.locator('#journeyInfoPanel [data-journey-date-type="exact"]').click();
    await page.locator("[data-collection-next]").click();
    assert.ok(await page.locator("#journeyError-referenceDate").isVisible(), "date de référence obligatoire");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
    await page.fill("#journeyDateYear", "1884");
    await page.locator("[data-collection-next]").click();
    assert.equal(await page.locator("#journeyInfoPanel").count(), 0, "panneau refermé");

    /* Qualification indépendante : une seule ligne porte « Contredit ». */
    await page.locator('[data-collected-action="justify"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-2");
    await page.locator("#journeyAssociationSubjectSearch").focus();
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await page.locator("#journeyAssociationType").selectOption("birth");
    const factOptions = await page.locator("#journeyAssociationFact option").evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent })));
    const birthFact = factOptions.find(option => /^Naissance/.test(option.label));
    assert.ok(birthFact, `fait Naissance disponible avec intitulé général R81 — ${JSON.stringify(factOptions)}`);
    assert.equal(birthFact.value, "fact~person~precise-a~birth.date",
      "R81 : identifiant canonique du fait naissance proposé au rattachement");
    await selectAssociationFact(page, "birth", birthFact.value);
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").first().fill("1890");
    await page.selectOption("#journeyAssociationRelation", "contradicts");
    await page.locator("[data-collection-next]").click();
    assert.equal(await preparedAssociationRows().count(), 3, "troisième association ajoutée au brouillon");
    assert.equal(await persistedAssociationRows().count(), 1, "le justificatif existant reste hors des éléments préparés");
    const qualifications = await allAssociationText();
    assert.match(qualifications, /Contredit/, "qualification propre à la nouvelle ligne");
    assert.match(qualifications, /Confirme/, "qualifications des autres lignes inchangées");

    /* R81 : une personne sans entrée professionnelle ne peut plus créer de
       justification autonome depuis Justifier — le champ de fait n'existe pas,
       l'orientation « Relever » s'affiche, la création est refusée, puis la
       même information est conservée par « Relever » sans compteur de fait. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-1");
    await page.fill("#journeyAssociationSubjectSearch", "Bruno");
    await page.locator('[data-journey-subject-pick="person:precise-b"]').click();
    await page.locator("#journeyAssociationType").selectOption("profession");
    await captureR69(page, "v73-r69-sans-fait.png");
    await refuseFactlessJustification(page, { rows: 3 });
    await recordViaRelever(page, {
      freeLabel: "Profession / activité", value: "Menuisier en 1925",
      subjectId: "precise-b", subjectQuery: "Bruno"
    });
    assert.match(await page.locator("[data-collected-information-items]").innerText(),
      /Profession \/ activité\s*:[\s\S]*Menuisier en 1925/,
      "R81 : la valeur documentaire et sa période restent formulées naturellement dans les informations relevées");
    assert.equal(await page.evaluate(() => window.__preciseProofTest.professions("precise-b")), undefined,
      "aucun événement professionnel généalogique fabriqué — aucun compteur de fait incrémenté");
    /* R81 : l'enregistrement autonome ne fabrique aucun fait — Justifier
       continue d'orienter vers « Relever » pour ce type. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Bruno");
    await page.locator('[data-journey-subject-pick="person:precise-b"]').click();
    await page.locator("#journeyAssociationType").selectOption("profession");
    assert.equal(await page.locator("#journeyAssociationFact").count(), 0,
      "R81 : aucun compteur de fait n’a été incrémenté — la profession relevée ne devient pas un fait justifiable");
    assert.equal(await page.locator("[data-journey-fact-missing]").count(), 1,
      "R81 : l’orientation « Relever » demeure après l’enregistrement autonome");
    await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
    /* R81 : résidence sans fait correspondant pour Bruno — orientation
       « Relever », création refusée, puis la même information conservée par
       « Relever » ; le composant de lieu partagé reste réservé à un fait réel. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-2");
    await page.fill("#journeyAssociationSubjectSearch", "Bruno");
    await page.locator('[data-journey-subject-pick="person:precise-b"]').click();
    await page.locator("#journeyAssociationType").selectOption("residence");
    assert.equal(await page.locator("#journeyInfoPanel [data-journey-source-place]").count(), 0,
      "R81 : sans fait correspondant, aucun champ de lieu n’est ouvert dans Justifier — le composant d’autocomplétion partagé reste réservé à un fait réel");
    await refuseFactlessJustification(page, { rows: 3 });
    await recordViaRelever(page, {
      freeLabel: "Résidence", value: "Metz",
      subjectId: "precise-b", subjectQuery: "Bruno"
    });
    assert.match(await page.locator("[data-collected-information-items]").innerText(), /Metz/,
      "R81 : le lieu refusé par Justifier est conservé comme information relevée");
    assert.equal(await page.evaluate(() => window.__preciseProofTest.residences("precise-b")), undefined,
      "aucune résidence généalogique fictive n'est créée — aucun compteur de fait incrémenté");

    /* R69/R81 : le champ de lieu documentaire utilise le composant
       d’autocomplétion partagé et conserve ses métadonnées géographiques
       dès qu’un fait de résidence réel est sélectionné. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await selectAssociationFact(page, "residence", preciseResidence);
    assert.equal(await page.locator("#journeyInfoPanel [data-journey-source-place]").count(), 1,
      "R69/R81 : le champ de lieu documentaire utilise le composant d’autocomplétion partagé dès qu’un fait de résidence réel est sélectionné");
    await page.selectOption("#journeyAssociationDocument", "precise-doc-3");
    await page.fill("#journeySourceValue", "Metz");
    await page.locator("#journeySourceValue-suggestions .location-suggestion").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#journeySourceValue-suggestions .location-suggestion").click();
    await page.locator("[data-collection-next]").click();
    assert.equal(await page.locator("#journeyInfoPanel").count(), 0, "panneau refermé après l’ajout du fait réel");
    assert.match(await page.locator("#journeyAssociationList").innerText(), /Metz \(FRA\)/, "le lieu choisi garde son code pays dans sourceValue");

    /* R81 : saisie libre d'un lieu non référencé pour une personne sans
       résidence — refusée par Justifier, puis conservée par « Relever ». */
    await page.locator('[data-collected-action="justify"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-3");
    await page.fill("#journeyAssociationSubjectSearch", "Bruno");
    await page.locator('[data-journey-subject-pick="person:precise-b"]').click();
    await page.locator("#journeyAssociationType").selectOption("residence");
    await refuseFactlessJustification(page, { rows: 4 });
    await recordViaRelever(page, {
      freeLabel: "Résidence", value: "Village historique libre",
      subjectId: "precise-b", subjectQuery: "Bruno"
    });
    assert.match(await page.locator("[data-collected-information-items]").innerText(), /Village historique libre/,
      "R81 : la saisie libre est enregistrée comme information relevée, sans suggestion géographique imposée");
    assert.equal(await page.evaluate(() => window.__preciseProofTest.residences("precise-b")), undefined,
      "aucune résidence généalogique créée pour la saisie libre — aucun compteur de fait incrémenté");
    const freeDraftItem = await page.evaluate(() => window.__preciseProofTest.collectedItems()
      .find(item => item.literalValue === "Village historique libre") || null);
    assert.ok(freeDraftItem && freeDraftItem.status !== "registered",
      `R81 : saisie libre conservée dans le brouillon de collecte, sans rattachement forcé (${JSON.stringify(freeDraftItem)})`);
    assert.equal(await page.locator("#journeyAssociationList [data-journey-association]").evaluateAll(
      nodes => nodes.filter(node => node.textContent.includes("Village historique libre")).length), 0,
      "R81 : aucune association sans fait n’est fabriquée pour la saisie libre");

    /* Remplacement d'un lieu référencé par une saisie libre : les métadonnées
       géographiques de l'ancienne suggestion ne survivent pas à la frappe. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await selectAssociationFact(page, "residence", preciseResidence);
    await page.selectOption("#journeyAssociationDocument", "precise-doc-1");
    await page.fill("#journeySourceValue", "Metz");
    await page.locator("#journeySourceValue-suggestions .location-suggestion").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#journeySourceValue-suggestions .location-suggestion").click();
    await page.fill("#journeySourceValue", "Hameau sans référentiel");
    await page.locator("[data-collection-next]").click();
    const replacedSource = await page.evaluate(() => window.__preciseProofTest.associations().find(item => item.sourceValue?.value === "Hameau sans référentiel")?.sourceValue ?? null);
    assert.ok(replacedSource && !replacedSource.placeInfo, "remplacement d'un lieu référencé : métadonnées géographiques obsolètes supprimées");
    const referencedDraftSource = await page.evaluate(() => window.__preciseProofTest.associations().find(item => item.sourceValue?.value === "Metz")?.sourceValue ?? null);
    assert.ok(referencedDraftSource?.placeInfo, "lieu référencé conservé avec ses métadonnées géographiques");

    /* Deux affirmations distinctes d’un même document et d’un même fait. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await page.selectOption("#journeyAssociationDocument", "precise-doc-2");
    await page.locator("#journeyAssociationType").selectOption("birth");
    const stillBirth = (await page.locator("#journeyAssociationFact option").evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent })))).find(option => /^Naissance/.test(option.label));
    assert.ok(stillBirth, "fait Naissance toujours proposé avec son intitulé général R81");
    await selectAssociationFact(page, "birth", stillBirth.value);
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").first().fill("1891");
    await page.selectOption("#journeyAssociationRelation", "supports");
    await page.locator("[data-collection-next]").click();
    assert.equal(await page.locator("#journeyError-association").isVisible(), false, "une affirmation distincte du même fait et document est acceptée");
    assert.equal(await preparedAssociationRows().count(), 6, "sixième affirmation préparée séparément");
    assert.equal(await persistedAssociationRows().count(), 1, "le justificatif existant reste dans son groupe documentaire");
    const sameFactDocument = await page.evaluate(() => window.__preciseProofTest.associations()
      .filter(item => item.factId === "fact~person~precise-a~birth.date" && item.documentId === "precise-doc-2" && !item.existing));
    assert.equal(sameFactDocument.length, 2, "les deux affirmations du couple fait/document sont conservées");
    assert.equal(new Set(sameFactDocument.map(item => item.associationId)).size, 2, "les affirmations gardent deux identifiants distincts");
    /* Une preuve existante se corrige dans le même panneau et devient une
       révision; son historique n'est pas supprimé. */
    const seedProofRow = page.locator("#journeyExistingProofGroups [data-journey-association]", { hasText: "Date de naissance" });
    await seedProofRow.locator("[data-journey-association-edit]").click();
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Ada Rossi", "édition préremplie avec la personne concernée");
    assert.equal(await page.locator("#journeyInfoPanel #journeyDateValue").inputValue(), "",
      "R52 : l’édition d’un justificatif historiquement vide ne reprend pas la date officielle actuelle");
    assert.equal(await page.locator("#journeyInfoPanel #journeyAttestedPlace").inputValue(), "",
      "R52 : l’édition conserve le lieu attesté volontairement vide");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").first().fill("1892");
    await page.locator("[data-journey-panel-close]").first().click();
    assert.doesNotMatch(await seedProofRow.innerText(), /1892/, "annuler l’édition interne restaure l’association initiale");
    await seedProofRow.locator("[data-journey-association-edit]").click();
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").first().fill("1891");
    await page.locator('[data-collection-next]').click();
    assert.match(await allAssociationText(), /Date de naissance\s*:[\s\S]*1891/, "valeur documentaire modifiée immédiatement dans le brouillon");
    assert.ok(nativeDialogs.some(message => /réutilisée par une autre attestation/i.test(message)), "la modification partagée demande une décision explicite");
    assert.ok((await page.evaluate(() => window.__preciseProofTest.associations())).some(item => item.pendingRevision && item.proofId === "precise-proof-seed"), "édition persistée conservée comme révision en brouillon");

    /* Enregistrement : une Preuve par association explicite. */
    await page.evaluate(() => window.__preciseProofTest.reset());
    await openCollectionStep(page, "summary");
    assert.equal(await page.locator("#collectionSummary").isVisible(), true, "le récapitulatif s’ouvre après préparation des associations");
    await page.fill("#journeyAttComment", "Registre communal consulté");
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__preciseProofTest.createCalls.length), 6,
      "la collecte globale persiste directement les associations préparées");
    const createCalls = await page.evaluate(() => window.__preciseProofTest.createCalls);
    assert.equal(createCalls.length, 6, "six associations explicites, pas un produit cartésien");
    const collectedAtSave = await page.evaluate(() => window.__preciseProofTest.collectionWrites
      .flatMap(write => write.items)
      .map(item => ({
        literalValue: item.entry ? item.entry.literalValue ?? null : null,
        hasPlaceInfo: Boolean(item.entry && item.entry.placeInfo),
        status: item.status
      })));
    assert.ok(collectedAtSave.some(item => item.literalValue === "Menuisier en 1925" && item.status === "registered"),
      `R81 : la profession documentaire et sa période sont conservées par l’enregistrement de la collecte « Relever » (${JSON.stringify(collectedAtSave)})`);
    assert.ok(createCalls.some(call => call.data.sourceValue?.value === "Metz" && call.data.sourceValue?.placeInfo), "lieu référencé persisté avec ses métadonnées géographiques");
    assert.ok(collectedAtSave.some(item => item.literalValue === "Village historique libre" && !item.hasPlaceInfo),
      `R81 : saisie libre persistée comme information relevée, sans métadonnée géographique (${JSON.stringify(collectedAtSave)})`);
    assert.ok(createCalls.some(call => call.data.sourceValue?.value === "Hameau sans référentiel" && !call.data.sourceValue?.placeInfo), "lieu libre issu d'un remplacement persisté sans métadonnée obsolète");
    assert.ok(createCalls.every(call => call.type === "proof"));
    const revisionCalls = await page.evaluate(() => window.__preciseProofTest.reviseCalls);
    assert.equal(revisionCalls.length, 1, "la preuve existante est révisée sans suppression");
    assert.equal(revisionCalls[0].data.sourceValue.dateInfo.year, 1891, "la nouvelle révision porte la date documentaire structurée corrigée");
    assert.ok(createCalls.some(call => call.data.referenceDateInfo && call.data.referenceDateInfo.year === 1884),
      "date de référence persistée");

    /* Modification : documents et associations rechargés sans duplication.
       R81 : une association autonome persistée avant le nouveau contrat
       (donnée historique) est injectée ici pour vérifier qu'elle reste
       relisible et éditable — compatibilité des données existantes. */
    assert.equal(await page.evaluate(() => window.__preciseProofTest.seedLegacyAutonomousProof()), true,
      "R81 : donnée historique autonome (résidence sans fait) préparée pour la réouverture");
    await openAttestation(page);
    await pickDocument(page, "precise-doc-1");
    await pickDocument(page, "precise-doc-2");
    await pickDocument(page, "precise-doc-3");
    await openCollectionStep(page, "informations");
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 3, "documents restaurés");
    assert.equal(await allAssociationRows().count(), 8,
      "les huit associations réellement persistées sont rechargées, jamais dupliquées");
    assert.equal(await page.locator("#journeyAttComment").inputValue(), "",
      "une nouvelle collecte globale n’hérite pas du commentaire d’une session précédente");

    /* Lieu attesté : réouverture sans métadonnée obsolète, puis modification
       du texte libre enregistrée comme révision. */
    const freeRow = page.locator("#journeyExistingProofGroups [data-journey-association]", { hasText: "Village historique libre" });
    assert.equal(await freeRow.count(), 1, "saisie libre rechargée à la réouverture");
    const persistedFreeAssociation = await page.evaluate(() => window.__preciseProofTest.associations()
      .find(item => item.sourceValue?.value === "Village historique libre"));
    assert.equal(persistedFreeAssociation?.existing, true,
      `la preuve créée est reconnue comme existante à la réouverture (${JSON.stringify(persistedFreeAssociation)})`);
    const reopenedFreeSource = await page.evaluate(() => window.__preciseProofTest.associations().find(item => item.sourceValue?.value === "Village historique libre")?.sourceValue ?? null);
    assert.ok(reopenedFreeSource && !reopenedFreeSource.placeInfo, "lieu libre rechargé sans métadonnée géographique");
    await freeRow.locator("[data-journey-association-edit]").click();
    assert.equal(await page.locator("#journeySourceValue").inputValue(), "Village historique libre", "panneau d’édition prérempli avec le lieu libre");
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Bruno Bianchi",
      "la personne concernée est préremplie à l’édition");
    assert.equal(await page.locator("#journeyAssociationType").inputValue(), "residence",
      "le type de fait autonome est restitué à l’édition");
    assert.equal(await page.locator("[data-journey-fact-link-field]").count(), 0,
      "aucun champ de fait officiel n’est injecté lors de la réouverture d’une association autonome");
    assert.equal(await page.locator("#journeyAssociationDocument").inputValue(), "precise-doc-3",
      "le document concerné est prérempli à l’édition");
    const editorPlace = await page.evaluate(() => window.__preciseProofTest.placeValue());
    assert.ok(editorPlace, "champ de lieu édité avec le composant d’autocomplétion partagé");
    assert.equal(editorPlace.placeInfo ?? null, null, "aucune métadonnée géographique ressuscitée à la réouverture du panneau");
    await page.fill("#journeySourceValue", "Hameau de la Fontaine");
    await page.locator("[data-collection-next]").click();
    assert.match(await allAssociationText(), /Hameau de la Fontaine/, "lieu libre modifié dans le brouillon");
    assert.doesNotMatch(await allAssociationText(), /Village historique libre/, "l’ancien texte libre n’est pas conservé côte à côte");
    const modifiedFreeSource = await page.evaluate(() => window.__preciseProofTest.associations().find(item => item.sourceValue?.value === "Hameau de la Fontaine")?.sourceValue ?? null);
    const stagedFreeAssociation = await page.evaluate(() => window.__preciseProofTest.associations()
      .find(item => item.sourceValue?.value === "Hameau de la Fontaine"));
    assert.ok(modifiedFreeSource && !modifiedFreeSource.placeInfo,
      `modification conservée sans métadonnée géographique (${JSON.stringify(stagedFreeAssociation)})`);
    assert.equal(await page.locator('[data-collection-step="summary"]').isDisabled(), false,
      "une révision d’association existante rend le récapitulatif et Enregistrer accessibles");
    await openCollectionStep(page, "summary");
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    const savedOperations = await page.evaluate(() => [
      ...window.__preciseProofTest.createCalls,
      ...window.__preciseProofTest.reviseCalls
    ]);
    const savedFreePlace = savedOperations.find(call => call.data.sourceValue?.value === "Hameau de la Fontaine"
      || call.data.sourceValue === "Hameau de la Fontaine");
    assert.ok(savedFreePlace, "la modification de l’information préparée est persistée");
    assert.ok(!savedFreePlace.data.sourceValue?.placeInfo, "la valeur libre persiste sans métadonnée géographique");
    await openAttestation(page);
    await pickDocument(page, "precise-doc-1");
    await pickDocument(page, "precise-doc-2");
    await pickDocument(page, "precise-doc-3");
    await openCollectionStep(page, "informations");
    assert.equal(await allAssociationRows().count(), 8, "associations rechargées après révision sans duplication");
    assert.match(await allAssociationText(), /Hameau de la Fontaine/, "lieu libre modifié rechargé à la réouverture");

    /* Retrait contrôlé d’une association persistée. */
    await page.evaluate(() => window.__preciseProofTest.reset());
    await allAssociationRows().locator("[data-journey-association-remove]").first().click();
    await openCollectionStep(page, "summary");
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    const deleteCalls = await page.evaluate(() => window.__preciseProofTest.deleteCalls);
    const removalRevisions = await page.evaluate(() => window.__preciseProofTest.reviseCalls);
    assert.equal(deleteCalls.length, 0, "le retrait ne supprime jamais définitivement la Preuve");
    assert.equal(removalRevisions.length, 0, "une Preuve partagée n’est pas archivée par le retrait d’une seule association");
    assert.equal(await page.evaluate(() => window.__preciseProofTest.pending()), 0,
      "le retrait reste non destructif et ne crée aucun brouillon de Personne");

    /* Cycle de vie §14.3 : rien tant que le parent n’est pas enregistré. */
    await page.evaluate(() => {
      window.__preciseProofTest.reset();
      window.__preciseProofTest.setDraft([{
        documentId: "precise-doc-2",
        factId: "fact~person~precise-b~person.death.aliveAt",
        factType: "person.death.aliveAt",
        subjectKind: "person",
        subjectId: "precise-b",
        personIds: ["precise-b"],
        familyId: null,
        relationshipId: null,
        relation: "supports",
        referenceDateInfo: { type: "year", year: 1884 },
        factLabel: "Vivant à cette date"
      }]);
      window.__preciseProofTest.stash("att-parente");
    });
    assert.equal(await page.evaluate(() => window.__preciseProofTest.pending()), 1, "association mise en attente");
    assert.equal((await page.evaluate(() => window.__preciseProofTest.createCalls)).length, 0, "aucune Preuve pendant la préparation");
    const cancelled = await page.evaluate(() => window.__preciseProofTest.flush(["autre-attestation"]));
    assert.equal(cancelled, null, "parent annulé : aucun brouillon correspondant");
    assert.equal((await page.evaluate(() => window.__preciseProofTest.createCalls)).length, 0, "aucune preuve orpheline");
    const flushed = await page.evaluate(() => window.__preciseProofTest.flush(["att-parente"]));
    assert.equal(flushed.created, 1, "promotion à l’enregistrement du parent");
    assert.equal((await page.evaluate(() => window.__preciseProofTest.createCalls)).length, 1, "une seule Preuve");

    /* R54 : deux faits distincts, mêmes libellé/date/lieu, sont associés dans
       un même cycle de sauvegarde puis relus depuis les preuves créées. */
    const duplicateResidenceAdded = await page.evaluate(() => {
      window.__preciseProofTest.reset();
      return window.__preciseProofTest.addDuplicateResidence();
    });
    assert.equal(duplicateResidenceAdded, true, "R54 : deuxième fait résidence synthétique préparé");
    await openAttestation(page);
    await pickDocument(page, "precise-doc-2");
    await openCollectionStep(page, "informations");
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    const repeatedResidenceTargets = await page.evaluate(() => [
      window.__preciseProofTest.targetId("person.residence.place", "precise-a", "residences", "precise-res"),
      window.__preciseProofTest.targetId("person.residence.place", "precise-a", "residences", "precise-res-duplicate")
    ]);
    const repeatedResidenceDebug = await page.evaluate(() =>
      window.__preciseProofTest.targetDebug("person.residence.place"));
    assert.ok(repeatedResidenceTargets.every(Boolean),
      `R54 : les deux identités exactes existent malgré leur libellé identique; cibles=${JSON.stringify({ repeatedResidenceTargets, repeatedResidenceDebug })}`);
    assert.equal(new Set(repeatedResidenceTargets).size, 2, "R54 : IDs de cible distincts");
    /* R81 : deux résidences réelles = deux options distinctes, avec un unique
       placeholder de choix quand plusieurs faits correspondent. */
    await page.locator("#journeyAssociationType").selectOption("residence");
    const repeatedResidenceOptions = await page.locator("#journeyAssociationFact option")
      .evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent.trim() })));
    const repeatedPlaceholderOptions = repeatedResidenceOptions.filter(option => !option.value);
    const repeatedRealOptions = repeatedResidenceOptions.filter(option => option.value);
    assert.equal(repeatedPlaceholderOptions.length, 1,
      `R81/R54 : un seul placeholder porte la valeur vide quand plusieurs faits correspondent (${JSON.stringify(repeatedResidenceOptions)})`);
    assert.match(repeatedPlaceholderOptions[0].label, /Choisissez le fait précis à justifier/,
      "R81 : le placeholder exige un choix explicite entre plusieurs faits");
    assert.equal(repeatedRealOptions.length, 2,
      `R81/R54 : une option par résidence réelle — les deux résidences d’Ada sont proposées (${JSON.stringify(repeatedRealOptions)})`);
    assert.equal(new Set(repeatedRealOptions.map(option => option.value)).size, 2,
      "R81/R54 : deux résidences réelles = deux options aux identifiants distincts");
    assert.deepEqual(new Set(repeatedRealOptions.map(option => option.value)), new Set(repeatedResidenceTargets),
      "R81/R54 : les options correspondent exactement aux deux identités de cible");
    assert.ok(repeatedResidenceOptions.every(option => !option.label.includes("Aucun rattachement")),
      "R81 : aucune option « Aucun rattachement » même avec plusieurs faits correspondants");
    for (const [index, factId] of repeatedResidenceTargets.entries()) {
      if (index > 0) {
        await page.locator('[data-collected-action="justify"]').click();
        await page.fill("#journeyAssociationSubjectSearch", "Ada");
        await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
      }
      await selectAssociationFact(page, "residence", factId);
      await page.selectOption("#journeyAssociationDocument", "precise-doc-2");
      await page.locator("[data-collection-next]").click();
    }
    const repeatedDraft = await page.evaluate(() => window.__preciseProofTest.associations()
      .filter(item => item.documentId === "precise-doc-2" && item.factType === "person.residence.place" && !item.existing));
    assert.equal(repeatedDraft.length, 2, "R54 : deux associations préparées pour le même document");
    assert.deepEqual(new Set(repeatedDraft.map(item => item.factId)), new Set(repeatedResidenceTargets),
      "R54 : chaque preuve vise son fait résidence exact");
    await openCollectionStep(page, "summary");
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__preciseProofTest.createCalls.filter(call =>
      call.data.factType === "person.residence.place").length), 2,
    "R54 : les deux liens sont enregistrés séparément");
    await openAttestation(page);
    await pickDocument(page, "precise-doc-2");
    await openCollectionStep(page, "informations");
    const repeatedAfterReopen = await page.evaluate(() => window.__preciseProofTest.associations()
      .filter(item => item.documentId === "precise-doc-2" && item.factType === "person.residence.place"
        && item.existing && item.factId.includes("precise-a"))
      .map(item => item.factId));
    assert.deepEqual(new Set(repeatedAfterReopen), new Set(repeatedResidenceTargets),
      "R54 : relecture depuis les preuves synthétiques enregistrées, sans reseed du fixture");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);

    /* R70/R81 : le type documentaire Baptême autonome ne crée plus de
       justification depuis Justifier — le fait manquant oriente vers
       « Relever », la création est refusée, puis l'information est conservée
       par « Relever » sans occurrence ni compteur de fait. */
    await page.evaluate(() => window.__preciseProofTest.reset());
    await openAttestation(page);
    await pickDocument(page, "precise-doc-2");
    await openCollectionStep(page, "informations");
    await page.locator('[data-collected-action="justify"]').click();
    await page.fill("#journeyAssociationSubjectSearch", "Ada");
    await page.locator('[data-journey-subject-pick="person:precise-a"]').click();
    await page.locator("#journeyAssociationType").selectOption("event:baptism");
    assert.equal(await page.locator("#journeyAssociationFact").count(), 0,
      "R70 : Baptême autonome ne propose pas de fait officiel inexistant");
    assert.equal(await page.locator("#journeySourceValue").count(), 0,
      "R81 : sans fait correspondant, Justifier n’offre aucun champ de valeur à saisir");
    await refuseFactlessJustification(page, { rows: 0 });
    await recordViaRelever(page, {
      freeLabel: "Baptême", value: "Baptême d’Ada, mention autonome",
      subjectId: "precise-a", subjectQuery: "Ada"
    });
    assert.match(await page.locator("[data-collected-information-items]").innerText(),
      /Baptême d’Ada, mention autonome/,
      "R81 : l’information autonome reste conservable via « Relever »");
    const savedBaptismItemId = (await page.locator("[data-collected-information-items] [data-collected-item]")
      .filter({ hasText: "Baptême d’Ada, mention autonome" }).getAttribute("data-collected-item")).split(":").pop();
    assert.equal(await page.evaluate(() => window.__preciseProofTest.personData("precise-a").lifeEvents
      .some(item => item.kind === "baptism")), false,
      "R70/R81 : l’enregistrement autonome ne crée aucune occurrence — aucun compteur de fait incrémenté");
    await openCollectionStep(page, "summary");
    await page.locator('#personAttestationDialog [data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
    const savedBaptismWrite = await page.evaluate(() => window.__preciseProofTest.collectionWrites
      .flatMap(write => write.items)
      .find(item => item.entry && item.entry.literalValue === "Baptême d’Ada, mention autonome") || null);
    assert.ok(savedBaptismWrite,
      "R70/R81 : l’information relevée Baptême est persistée par l’enregistrement de la collecte, sans preuve fabriquée");
    assert.equal((await page.evaluate(() => window.__preciseProofTest.createCalls)).length, 0,
      "R81 : aucun justificatif n’est créé pour un type sans fait — la création depuis Justifier reste refusée");
    await openAttestation(page);
    await pickDocument(page, "precise-doc-2");
    await openCollectionStep(page, "informations");
    const reopenedBaptismItem = await page.evaluate(() => window.__preciseProofTest.collectedItems()
      .find(item => item.literalValue === "Baptême d’Ada, mention autonome") || null);
    assert.ok(reopenedBaptismItem,
      "R70/R81 : l’information relevée Baptême est relue depuis les données synthétiques enregistrées");
    assert.equal(reopenedBaptismItem.id, savedBaptismItemId,
      "R70/R81 : la relecture conserve l’identité stable de l’information sans occurrence officielle");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);

    /* Accessibilité : navigation clavier sur une ligne de sélection. */
    await openAttestation(page);
    await openCollectionStep(page, "documents");
    await page.fill("#journeyDocumentSearch", "Acte");
    await page.locator('#journeyLibraryResults [data-journey-document-pick="precise-doc-1"]').focus();
    assert.equal(await page.locator('#journeyLibraryResults [data-journey-document-pick="precise-doc-1"]').evaluate(el => document.activeElement === el), true,
      "ligne de la bibliothèque globale focalisable au clavier");

    /* Responsive : panneau unique de la collecte globale, sans débordement aux
       largeurs desktop, tablette et mobile. */
    for (const width of [1440, 1024, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      const responsive = await page.locator("#personAttestationDialog .attestation-doc-panels").evaluate(node => ({
        columns: getComputedStyle(node).gridTemplateColumns.split(" ").length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        panelOrder: [...node.querySelectorAll(".attestation-doc-panel h5")].map(title => title.textContent.trim())
      }));
      assert.equal(responsive.columns, 1, `${width}px : panneau unique de la bibliothèque globale`);
      assert.ok(responsive.overflow <= 1, `${width}px : aucun débordement horizontal`);
      assert.deepEqual(responsive.panelOrder, ["Rechercher dans la bibliothèque"], `${width}px : bibliothèque documentaire disponible`);
    }

    assert.deepEqual(errors, [], `aucune erreur JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
});
