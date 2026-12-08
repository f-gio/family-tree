import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

const hooks = `
window.__rec29 = {
  seedAndRender() {
    const personItem = {
      id: "rec29-person",
      firstName: "Carlo",
      middleName: "Bartolomeo",
      lastName: "Giovannoni",
      birthDate: "1890",
      birthAttestations: [Object.freeze({
        id: "rec29-birth-attestation",
        date: Object.freeze({ type: "year", year: 1890 }),
        comment: "Commentaire historique initial",
        documentIds: Object.freeze(["rec29-document"])
      })],
      professions: Object.freeze([Object.freeze({
        id: "rec29-historic-profession",
        label: "Maçon",
        dateInfo: Object.freeze({ type: "year", year: 1931 }),
        attestations: Object.freeze([Object.freeze({
          id: "rec29-historic-attestation",
          comment: "Registre historique fictif",
          documentIds: Object.freeze(["rec29-document"])
        })])
      })]),
      residences: Object.freeze([]),
      lifeEvents: Object.freeze([])
    };
    people = Object.freeze([personItem]);
    families = Object.freeze([]);
    documents = Object.freeze([Object.freeze({
      id: "rec29-document",
      title: "Registre fictif",
      type: "Registre",
      personIds: Object.freeze([personItem.id])
    })]);
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [], genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: Object.freeze([Object.freeze({
        id: "rec29-assertion",
        documentId: "rec29-document",
        subjectPersonIds: Object.freeze([personItem.id]),
        revisionId: "rec29-assertion-revision",
        version: 1,
        state: "active"
      })]),
      genealogyAssertionRevisions: Object.freeze([Object.freeze({
        id: "rec29-assertion-revision",
        data: Object.freeze({
          kind: "free-text",
          infoLabel: "Mention récente",
          literalValue: "mention récente dans le registre",
          normalizedValue: null,
          subjects: Object.freeze([]),
          references: Object.freeze([]),
          comments: ""
        })
      })]),
      genealogyFacts: Object.freeze([Object.freeze({
        id: "rec29-profession-fact",
        subjectKind: "person",
        subjectId: personItem.id,
        factType: "profession",
        state: "active",
        revisionId: "rec29-profession-revision",
        version: 1
      })]),
      genealogyFactRevisions: Object.freeze([Object.freeze({
        id: "rec29-profession-revision",
        data: Object.freeze({ label: "Maçon", dateInfo: Object.freeze({ type: "year", year: 1931 }) })
      })]),
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set([
      "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
      "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions"
    ]);
    currentUserProfile = { role: "admin", status: "approved", displayName: "Test" };
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("personDetailView").hidden = false;
    let error = "";
    try { renderPersonPage(personItem, null, true); }
    catch (caught) { error = caught.message; }
    return {
      error,
      title: $("personPageTitle").textContent,
      content: $("personPageContent").innerText,
      frozenLegacy: Object.isFrozen(personItem.professions),
      frozenFacts: Object.isFrozen(genealogyRecords.genealogyFacts),
      attestationComment: personItem.birthAttestations[0].comment,
      firstName: personItem.firstName
    };
  },
  openExistingAttestation() {
    journeyOpenEditor({
      type: "attestation",
      entryKind: "birth",
      mode: "edit",
      entryId: "rec29-person",
      attId: "rec29-birth-attestation"
    });
  },
  parentAfterCancel() {
    return {
      formFirstName: document.getElementById("firstName")?.value,
      officialFirstName: people[0].firstName,
      officialComment: people[0].birthAttestations[0].comment,
      editorVisible: !document.getElementById("personPageEditHost").hidden
    };
  }
};
`;

test("REC-29 : la consultation Personne tolère les données généalogiques immuables", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const dialogs = [];
  page.on("dialog", async dialog => {
    dialogs.push(dialog.message());
    if (dialog.type() === "confirm") await dialog.accept();
    else await dialog.dismiss();
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__rec29 === "object");
    const result = await page.evaluate(() => window.__rec29.seedAndRender());
    assert.equal(result.frozenLegacy, true);
    assert.equal(result.frozenFacts, true);
    assert.equal(result.error, "");
    assert.match(result.title, /Carlo Bartolomeo Giovannoni/);
    assert.match(result.content, /Maçon/);
    assert.match(result.content, /1 justificatif/);
    assert.match(result.content, /mention récente dans le registre/);
    assert.match(result.content, /Documents associés|Recherches/);

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator("#firstName").fill("Carlo brouillon parent");
    await page.evaluate(() => window.__rec29.openExistingAttestation());
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    /* Titre actuel de l'application (le code du titre n'est pas modifié par la
       mission 001G : vérifié par diff — aucune hunk journeyAttestationTitle). */
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Modifier un justificatif de naissance",
      "le point d’entrée Modifier ouvre la modale contextuelle plutôt que l’ancien formulaire Ajouter une preuve");
    assert.match(await page.locator("#contextualJustificationTitle").locator("..").innerText(), /Carlo Bartolomeo Giovannoni[\s\S]*Naissance/i,
      "la personne et le fait Naissance de l’attestation existante sont préremplis");
    assert.equal(await page.locator('#journeyDocumentSelection [data-journey-document-remove="rec29-document"]').count(), 1,
      "le document historique de l’attestation est prérempli dans l’étape Documents");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    assert.equal(await page.locator("#journeyAssociationFact option:checked").count(), 0,
      "le fait historique est porté par le contexte, sans second sélecteur redondant");
    assert.match(await page.locator("#contextualJustificationTitle").locator("..").innerText(), /Carlo Bartolomeo Giovannoni[\s\S]*Naissance/i,
      "le contexte du fait reste visible dans l’étape Informations");
    await page.locator("#personAttestationDialog #journeyAssociationInterpretation").fill("Modification à annuler", { force: true });
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const afterCancel = await page.evaluate(() => window.__rec29.parentAfterCancel());
    assert.deepEqual(afterCancel, {
      formFirstName: "Carlo brouillon parent",
      officialFirstName: "Carlo",
      officialComment: "Commentaire historique initial",
      editorVisible: true
    }, "annuler le justificatif ne touche ni les données enregistrées ni le brouillon indépendant de la fiche");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
