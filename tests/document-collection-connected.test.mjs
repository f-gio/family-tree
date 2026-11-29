/* LOT 01-G / G04 — Parcours de collecte NAVIGATEUR réellement connecté aux
   émulateurs locaux (aucun snapshot mocké pour la persistance) :
   multi-documents, informations guidées/libres, sujets identifiés et mentions
   non identifiées, échec serveur simulé, reprise idempotente, relecture après
   rechargement. Lancé par `npm run test:collection-connected`.
   Seules les NAVIGATIONS de fiche sont pilotées par hooks ; toutes les
   interactions de collecte passent par l'interface réelle. */

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { chromium } from "playwright";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from "firebase/auth";
import {
  initializeFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, getDoc, getDocs, collection, serverTimestamp
} from "firebase/firestore";
import { ROOT, startStaticServer } from "./helpers.mjs";
import { assertLocalEmulator, assertFictiveProject, EMULATOR_PROJECT_ID } from "./emulator-guard.mjs";

/* Patron du dépôt (proof-guided-creation) : la campagne navigateur exécute
   aussi ce fichier — il se saute proprement sans émulateurs locaux.
   `firebase emulators:exec` pose l'hôte Firestore, l'hôte Auth et le pont de
   l'émulateur (`FIREBASE_EMULATOR_HUB`) ; `FUNCTIONS_EMULATOR` reste accepté
   pour les environnements qui le posent explicitement. */
const hasEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST
  && (process.env.FUNCTIONS_EMULATOR || process.env.FIREBASE_EMULATOR_HUB));
const config = hasEmulator ? assertLocalEmulator(process.env) : { host: "127.0.0.1", port: 8080 };
if (hasEmulator) assertFictiveProject(EMULATOR_PROJECT_ID);
const HOST = config.host;
const PORT = config.port;
const AUTH_PORT = 9099;
const ADMIN_EMAIL = "admin-connected@test-fictif.fr";
const ADMIN_PASSWORD = "admin-connected-123";

const IMAGE_DATA_URL = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#e8e3d5"/><text x="40" y="80" font-size="26" fill="#46627a" font-family="serif">Documento fictivo</text></svg>'
);

let app;
let auth;
let db;
let adminUid;
let server;
let browser;

const DOC_MILITAIRE = "conn-doc-militaire";
const DOC_MARIAGE = "conn-doc-mariage";
const DOC_DECES = "conn-doc-deces";
const PERSON_PRINCIPALE = "conn-person-carlo";
const PERSON_DISPARUE = "conn-person-disparue";

const hooks = `
window.__conn = {
  openDocument(id) {
    const record = documents.find(item => item.id === id);
    if (!record) return false;
    setView("directory");
    openStoredDocument(record, "directory");
    return true;
  },
  openPerson(id) {
    const record = people.find(item => item.id === id);
    if (!record) return false;
    setView("directory");
    renderPersonPage(record, { kind: "view", view: "directory" });
    return true;
  },
  openBirthAttestation() {
    const button = document.querySelector("#birthAttestationControl [data-journey-attestation-add]");
    if (!button) return false;
    button.click();
    return true;
  },
  openDeathAttestation() {
    const button = document.querySelector("#deathAttestationControl [data-journey-attestation-add]");
    if (!button) return false;
    button.click();
    return true;
  },
  openEntryAttestation(kind, id) {
    const button = document.querySelector('#personPageDetailedJourney [data-journey-entry-kind="' + kind + '"][data-journey-id="' + id + '"] [data-journey-attestation-add]');
    if (!button) return false;
    button.click();
    return true;
  },
  openMarriageAttestation(familyId) {
    const card = document.querySelector('#personPageEditHost [data-family-card="partner:' + familyId + '"]');
    const edit = card?.querySelector('[data-edit-family="' + familyId + '"]');
    if (!edit) return false;
    edit.click();
    return true;
  },
  waitForDocumentPage() {
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const ready = !document.getElementById("documentDetailView").hidden
          && document.querySelector("#viewerDocumentDetails [data-collect-from-document]");
        if (ready || Date.now() - start > 12000) { clearInterval(timer); resolve(Boolean(ready)); }
      }, 120);
    });
  },
  waitForPersonPage() {
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const ready = !document.getElementById("personDetailView").hidden;
        if (ready || Date.now() - start > 12000) { clearInterval(timer); resolve(Boolean(ready)); }
      }, 120);
    });
  },
  hasData() {
    return documents.length > 0 && people.length > 0;
  },
  waitForData() {
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        if ((documents.length > 0 && people.length > 0) || Date.now() - start > 15000) {
          clearInterval(timer);
          resolve(documents.length > 0 && people.length > 0);
        }
      }, 150);
    });
  },
  modal() {
    const dialog = document.getElementById("personAttestationDialog");
    return {
      open: dialog.open,
      items: [...dialog.querySelectorAll("#collectionInformations [data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ")),
      summary: document.getElementById("collectedSummaryText")?.textContent || "",
      toast: document.getElementById("toastMessage")?.textContent || "",
      documentChips: dialog.querySelectorAll("#journeyDocumentSelection .attestation-document-chip").length,
      selectedSubjects: [...dialog.querySelectorAll(".collected-subject-name")].map(node => node.textContent.trim()),
      composerSubjects: (collectedComposer?.subjects || []).map(subject => subject.personId || subject.label),
      suggestedSubjects: [...dialog.querySelectorAll("[data-collected-subject-suggest]")].map(node => node.textContent.trim()),
      preparedJustifications: dialog.querySelectorAll("#journeyAssociationList [data-journey-association]").length
    };
  },
  section(name) {
    const details = document.querySelector(\`details[data-collected-section="\${name}"]\`);
    if (details && !details.open) details.querySelector("summary").click();
    return details?.open ?? null;
  },
  pickDocument(id) {
    const input = document.getElementById("journeyDocumentSearch");
    const label = documents.find(item => item.id === id)?.title || id;
    input.value = label.slice(0, 12);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const pick = document.querySelector(\`#journeyLibraryResults [data-journey-document-pick="\${id}"]\`);
        if (pick || Date.now() - start > 4000) { clearInterval(timer); if (pick) pick.click(); resolve(Boolean(pick)); }
      }, 100);
    });
  },
  pickQuickDocument(id) {
    const button = [...document.querySelectorAll("#journeyQuickDocumentList [data-journey-document-pick]")]
      .find(candidate => candidate.dataset.journeyDocumentPick === id);
    button?.click();
    return Boolean(button);
  },
  addSubject(query) {
    const input = document.querySelector("[data-collected-subject-search]");
    if (!input) return false;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const pick = [...document.querySelectorAll("[data-collected-subject-pick]")]
          .find(button => button.innerText.includes(query));
        if (pick || Date.now() - start > 3000) { clearInterval(timer); if (pick) pick.click(); resolve(Boolean(pick)); }
      }, 100);
    });
  },
  addUnknownSubject(label = "Témoin illisible") {
    document.querySelector("[data-collected-subject-add-unknown]")?.click();
    const input = document.querySelector('[data-collected-field="unknownLabel"]');
    if (!input) return false;
    input.value = label;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const confirm = document.querySelector("[data-collected-unknown-confirm]");
    confirm?.click();
    return Boolean(confirm);
  },
  addSuggestedSubject() {
    const button = document.querySelector("[data-collected-subject-suggest]");
    button?.click();
    return Boolean(button);
  },
  fillField(name, value) {
    const input = document.querySelector(\`[data-collected-field="\${name}"]\`);
    if (!input) return false;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  },
  pickKind(value) {
    this.startRecording();
    const select = document.getElementById("collectedComposerKind");
    if (!select) return false;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  startRecording() {
    if (!document.getElementById("collectionInformations") || document.getElementById("collectionInformations").hidden) {
      document.querySelector('#personAttestationDialog [data-collection-step="informations"]')?.click();
    }
    document.querySelector('[data-collected-action="record"]')?.click();
  },
  startJustifying() {
    if (!document.getElementById("collectionInformations") || document.getElementById("collectionInformations").hidden) {
      document.querySelector('#personAttestationDialog [data-collection-step="informations"]')?.click();
    }
    document.querySelector('[data-collected-action="justify"]')?.click();
  },
  pickJourneySubject(query) {
    const input = document.getElementById("journeyAssociationSubjectSearch");
    if (!input) return false;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const choice = [...document.querySelectorAll("[data-journey-subject-pick]")]
      .find(button => button.innerText.includes(query));
    choice?.click();
    return Boolean(choice);
  },
  pickJourneyFact(fragment) {
    const select = document.getElementById("journeyAssociationFact");
    if (!select) return false;
    const option = [...select.options].find(item => item.text.includes(fragment));
    if (!option) return false;
    select.value = option.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  pickJourneyDocument(id) {
    const select = document.getElementById("journeyAssociationDocument");
    if (!select || ![...select.options].some(option => option.value === id)) return false;
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  fillJourneySource(value) {
    const input = document.getElementById("journeySourceValue");
    if (!input) return false;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  },
  pickJourneyRelation(value) {
    const select = document.getElementById("journeyAssociationRelation");
    if (!select || ![...select.options].some(option => option.value === value)) return false;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  addJourneyJustification() {
    const button = document.querySelector("#personAttestationDialog [data-collection-next]");
    if (button?.disabled) return false;
    button?.click();
    return Boolean(button);
  },
  justificationCtaState() {
    const button = document.querySelector("#personAttestationDialog [data-collection-next]");
    return {
      text: button?.textContent?.trim() || "",
      disabled: button?.disabled ?? true,
      action: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      subject: journeyAttestationDraft.composerSubject,
      factId: journeyAttestationDraft.composerFactId,
      documentId: journeyAttestationDraft.composerDocumentId,
      selectedDocumentIds: journeyAttestationDraft.documentIds,
      source: journeyAttestationDraft.composerSourceText,
      valid: collectionComposerValid()
    };
  },
  addInformation() {
    document.querySelector("#personAttestationDialog [data-collection-next]")?.click();
  },
  removeSubject(index) {
    document.querySelector(\`[data-collected-subject-remove="\${index}"]\`)?.click();
  },
  save() {
    document.querySelector("#personAttestationDialog [data-journey-attestation-save]")?.click();
  }
};
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

async function seed() {
  const adminCredential = await createUserWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminUid = adminCredential.user.uid;
  await setDoc(doc(db, "settings/access"), { primaryAdminUid: adminUid });
  await setDoc(doc(db, "users", adminUid), {
    email: ADMIN_EMAIL, displayName: "Admin connecté", photo: "", role: "admin", status: "approved"
  });

  await setDoc(doc(db, "people", PERSON_PRINCIPALE), {
    firstName: "Carlo", lastName: "Rossi", gender: "M", birthDate: "1890", deathDate: "1940",
    partnerIds: [], childIds: [], inTree: true, birthAttestations: [],
    deathAttestations: [],
    professions: [{ id: "conn-prof-1", label: "Maçon", year: 1931, attestations: [] }],
    residences: [{ id: "conn-residence-1", place: "Orino", dateInfo: { type: "year", year: 1920 }, attestations: [] }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", "conn-person-giulia"), {
    firstName: "Giulia", lastName: "Bianchi", gender: "F", birthDate: "1892",
    partnerIds: [PERSON_PRINCIPALE], childIds: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "families", "conn-family-marriage"), {
    partnerIds: [PERSON_PRINCIPALE, "conn-person-giulia"], childIds: [],
    relationType: "marriage", unionDateInfo: { type: "year", year: 1915 },
    unionPlace: "Orino", endType: "none", endDateInfo: { type: "unknown" },
    parentChildLinks: [], marriageAttestations: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", PERSON_DISPARUE), {
    firstName: "Luigi", lastName: "Fantôme", gender: "M", birthDate: "1892", deathDate: "",
    partnerIds: [], childIds: [], inTree: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });

  const base = { createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await setDoc(doc(db, "documents", DOC_MILITAIRE), {
    ...base, title: "Dossier militaire fictif de Carlo Rossi", type: "Registre matricule",
    fileName: "matricule.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL, personIds: [PERSON_PRINCIPALE]
  });
  await setDoc(doc(db, "documents", DOC_MARIAGE), {
    ...base, title: "Acte de mariage fictif de Carlo Rossi", type: "Acte de mariage",
    fileName: "mariage.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL, personIds: [PERSON_PRINCIPALE]
  });
  await setDoc(doc(db, "documents", DOC_DECES), {
    ...base, title: "Acte de décès fictif de Carlo Rossi", type: "Acte de décès",
    fileName: "deces.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL, personIds: [PERSON_PRINCIPALE]
  });
}

before(async () => {
  if (!hasEmulator) return;
  app = initializeApp({ apiKey: "test-only-fake-api-key", projectId: EMULATOR_PROJECT_ID }, `connected-${Date.now()}`);
  auth = getAuth(app);
  connectAuthEmulator(auth, `http://${HOST}:${AUTH_PORT}`, { disableWarnings: true });
  db = initializeFirestore(app, { experimentalForceLongPolling: true });
  connectFirestoreEmulator(db, HOST, PORT);
  await seed();
  await signOut(auth);
  server = await startStaticServer(ROOT);
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (!hasEmulator) return;
  await browser?.close();
  server?.close();
  await deleteApp(app).catch(() => {});
});

test("G04 : collecte multi-documents persistée, échec partiel et reprise sans doublon (émulateurs réels)", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async t => {
  /* Le SDK de test lit avec ses propres sessions : il se connecte aussi
     (la page possède sa propre instance d'authentification). */
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    const allowed = local || url.includes("gstatic.com");
    return allowed ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => { if (dialog.type() === "confirm") await dialog.accept(); else await dialog.dismiss(); });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });

    /* ── Connexion réelle via l'UI (émulateur Auth) ─────────────────────── */
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", ADMIN_EMAIL);
    await page.fill("#loginPassword", ADMIN_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({
          auth: document.getElementById("authScreen")?.innerText,
          message: document.getElementById("authMessage")?.textContent || "",
          user: currentUserProfile?.uid || ""
        })).catch(() => ({}));
        throw new Error(`${error.message}; état après connexion : ${JSON.stringify(state)} ; erreurs navigateur : ${JSON.stringify(errors)}`);
      });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true, "données réelles chargées depuis l’émulateur");

    /* ── Scénario : ouvrir le dossier militaire puis sélectionner 3 documents ── */
    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), DOC_MILITAIRE), true);
    const docState = await page.evaluate(() => ({
      viewHidden: document.getElementById("documentDetailView")?.hidden,
      btn: Boolean(document.querySelector("#viewerDocumentDetails [data-collect-from-document]")),
      authHidden: document.getElementById("authScreen")?.hidden,
      topbarHidden: document.getElementById("topbar")?.hidden
    }));
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true, `fiche document affichée (${JSON.stringify(docState)} ; erreurs : ${JSON.stringify(errors)})`);
    assert.equal(await page.locator("#viewerDocumentDetailsContent [data-exploitation-select]").inputValue(), "not-started",
      "un document historique sans statut reste non exploité, sans migration");
    for (const value of ["in-progress", "exploited", "not-started"]) {
      await page.locator("#viewerDocumentDetailsContent [data-exploitation-select]").selectOption(value);
      let persisted = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const snapshot = await getDoc(doc(db, "documents", DOC_MILITAIRE));
        if (snapshot.data()?.exploitationState?.value === value) {
          persisted = true;
          break;
        }
        await page.waitForTimeout(100);
      }
      assert.equal(persisted, true, `le statut ${value} est persisté par le contrôle réel`);
    }
    await page.evaluate(() => document.querySelector("#viewerDocumentDetails [data-collect-from-document]").click());
    await page.waitForSelector("#personAttestationDialog #collectionDocuments:not([hidden])", { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__conn.modal().open), true, "modale de collecte ouverte");

    /* Deux documents supplémentaires depuis la bibliothèque (réelle). */
    assert.equal(await page.evaluate(id => window.__conn.pickDocument(id), DOC_MARIAGE), true, "acte de mariage sélectionné");
    await page.evaluate(() => window.__conn.settle?.() || new Promise(r => setTimeout(r, 250)));
    assert.equal(await page.evaluate(id => window.__conn.pickDocument(id), DOC_DECES), true, "acte de décès sélectionné");
    await page.waitForTimeout(300);
    const withDocuments = await page.evaluate(() => window.__conn.modal());
    assert.equal(withDocuments.documentChips, 3, "trois documents sélectionnés dans la modale");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.waitForSelector("#personAttestationDialog #collectionInformations:not([hidden])", { timeout: 10000 });

    /* REC-03/07, CA-04/05 : une justification directe d’un fait existant et
       de nouvelles informations partagent la même collecte, sans fabriquer
       d’affirmation pour la justification. */
    await page.evaluate(() => window.__conn.startJustifying());
    assert.equal(await page.evaluate(query => window.__conn.pickJourneySubject(query), "Carlo"), true,
      "sujet de la justification choisi explicitement");
    assert.equal(await page.evaluate(label => window.__conn.pickJourneyFact(label), "Profession/activité"), true,
      "seul le fait professionnel compatible est choisi");
    assert.equal(await page.evaluate(id => window.__conn.pickJourneyDocument(id), DOC_MILITAIRE), true,
      "document d’origine choisi pour la justification");
    assert.equal(await page.evaluate(value => window.__conn.fillJourneySource(value), "Maçon"), true,
      "valeur documentaire saisie");
    assert.equal(await page.evaluate(value => window.__conn.pickJourneyRelation(value), "supports"), true,
      "qualification de confirmation choisie explicitement");
    const justificationCta = await page.evaluate(() => window.__conn.justificationCtaState());
    assert.equal(await page.evaluate(() => window.__conn.addJourneyJustification()), true,
      `justification directe ajoutée à la liste commune (${JSON.stringify(justificationCta)})`);
    assert.equal((await page.evaluate(() => window.__conn.modal())).preparedJustifications, 1,
      "la justification est visible dans les éléments préparés");
    assert.equal(await page.evaluate(() => window.__conn.modal().items.length), 0,
      "la justification directe ne crée pas d’affirmation documentaire");
    await page.evaluate(() => window.__conn.startRecording());

    /* ── Informations : guidée avec sujet, libre, et sujet disparu (échec) ── */
    assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
    await page.locator("#collectedComposerDocument").selectOption(DOC_MILITAIRE);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Forme du visage"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "Ovale"));
    assert.equal(await page.evaluate(query => window.__conn.addSubject(query), "Carlo"), true,
      "premier sujet identifié sélectionné explicitement");
    assert.deepEqual((await page.evaluate(() => window.__conn.modal())).composerSubjects, [PERSON_PRINCIPALE],
      "le premier sujet est bien conservé dans le brouillon courant");
    assert.equal(await page.evaluate(query => window.__conn.addSubject(query), "Giulia"), true,
      "seconde personne associée à la même information");
    assert.deepEqual((await page.evaluate(() => window.__conn.modal())).composerSubjects, [PERSON_PRINCIPALE, "conn-person-giulia"],
      "les deux sujets sont conservés avant l’ajout de l’information");
    assert.equal(await page.evaluate(() => window.__conn.addUnknownSubject("Témoin illisible")), true,
      "la mention absente de l’arbre est conservée explicitement");
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(250);

    assert.equal(await page.evaluate(() => window.__conn.pickKind("occupation")), true);
    await page.locator("#collectedComposerDocument").selectOption(DOC_MARIAGE);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Profession relevée"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "muratore"));
    assert.equal(await page.evaluate(() => window.__conn.addSubject("Carlo Rossi")), true, "sujet identifié ajouté");
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(250);

    /* La seconde information porte une référence de révision inexistante :
       seule l'écriture serveur peut le détecter (validation de référence). */
    assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
    await page.locator("#collectedComposerDocument").selectOption(DOC_DECES);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Témoignage de service"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "Servi dans la garde"));
    assert.equal(await page.evaluate(() => window.__conn.addSubject("Luigi")), true, "sujet du témoignage ajouté");
    await page.evaluate(() => window.__conn.fillField("pageId", "page-99"));
    await page.evaluate(() => window.__conn.fillField("transcriptionRevisionId", "transcription-rev-fantome"));
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(300);

    const prepared = await page.evaluate(() => window.__conn.modal());
    assert.equal(prepared.items.length, 3, `trois informations préparées (${JSON.stringify(prepared.items)})`);

    /* ── Enregistrement : partiel (2 réussites, 1 échec serveur) ────────── */
    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => {
      const dialog = document.getElementById("personAttestationDialog");
      if (!dialog.open) return false;
      const cards = [...dialog.querySelectorAll("#collectionInformations [data-collected-item]")];
      return cards.length === 3 && cards.some(card => card.innerText.includes("Échec"));
    }, undefined, { timeout: 25000 }).catch(() => {});
    const partial = await page.evaluate(() => window.__conn.modal());
    assert.equal(partial.open, true, "modale ouverte après échec partiel : aucun faux succès global");
    assert.equal(partial.items.length, 3, "aucune information effacée");
    assert.ok(partial.items.some(item => item.includes("Échec")), `l’échec est signalé sur l’information : ${JSON.stringify(partial.items)}`);
    assert.ok(partial.items.filter(item => item.includes("Enregistrée")).length >= 2, "les informations valides sont enregistrées");
    assert.match(partial.toast, /échec|conservée/i, `le toast décrit l’échec : ${partial.toast}`);

    const headsAfterFailure = (await getDocs(collection(db, "genealogyAssertions"))).docs;
    assert.equal(headsAfterFailure.length, 2, "exactement deux assertions persistées malgré trois tentatives");
    const firstInformationRevision = (await getDocs(collection(db, "genealogyAssertionRevisions"))).docs
      .find(snapshot => snapshot.data().data.literalValue === "Ovale");
    assert.ok(firstInformationRevision, "la première information libre est réellement persistée");
    const savedSubjects = firstInformationRevision.data().data.subjects;
    assert.deepEqual(savedSubjects.filter(subject => subject.personId).map(subject => subject.personId).sort(),
      [PERSON_PRINCIPALE, "conn-person-giulia"].sort(), "les deux sujets identifiés sont enregistrés");
    assert.ok(savedSubjects.some(subject => subject.identification === "unidentified"
      && subject.label === "Témoin illisible" && subject.identificationUncertainty === "uncertain"),
    "la personne absente de l’arbre et son incertitude persistent avec les sujets nommés");

    /* ── Reprise : corriger la référence fautive puis réenregistrer ──────── */
    const removed = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("#personAttestationDialog #collectionInformations [data-collected-item]")];
      const failedIndex = cards.findIndex(card => card.innerText.includes("Échec"));
      if (failedIndex < 0) return -1;
      const editButton = cards[failedIndex].querySelector("[data-collected-edit]");
      editButton?.click();
      return failedIndex;
    });
    assert.notEqual(removed, -1, "l’information en échec est ouverte pour correction");
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__conn.fillField("transcriptionRevisionId", ""));
    await page.evaluate(() => window.__conn.fillField("pageId", ""));
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(300);

    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(800);

    /* ── Relecture après rechargement : persistance réelle ───────────────── */
    const headsAfterRetry = (await getDocs(collection(db, "genealogyAssertions"))).docs;
    assert.equal(headsAfterRetry.length, 3, "trois assertions au total — la reprise n’a créé aucun doublon");
    const allProofs = (await getDocs(collection(db, "genealogyProofs"))).docs.map(snapshot => snapshot.data().data);
    const directProofs = allProofs.filter(proof => proof.personIds?.includes(PERSON_PRINCIPALE)
      && proof.documentId === DOC_MILITAIRE);
    assert.equal(directProofs.length, 1, `le fait existant est justifié une seule fois : ${JSON.stringify(allProofs)}`);
    assert.deepEqual(directProofs[0].sourceValue, { value: "Maçon", dateInfo: null },
      "la justification directe conserve la valeur et la date facultative");
    assert.equal(directProofs[0].relation, "supports", "la qualification explicitement choisie est persistée");
    const values = headsAfterRetry.map(head => head.data().documentId);
    assert.ok(values.every(id => [DOC_MILITAIRE, DOC_MARIAGE, DOC_DECES].includes(id)), "chaque assertion porte un document réel de la sélection");
    const persistedByValue = new Map(headsAfterRetry.map(head => [head.id, head.data().documentId]));
    for (const [literalValue, expectedDocumentId] of [
      ["Ovale", DOC_MILITAIRE],
      ["muratore", DOC_MARIAGE],
      ["Servi dans la garde", DOC_DECES]
    ]) {
      const revision = (await getDocs(collection(db, "genealogyAssertionRevisions"))).docs
        .find(snapshot => snapshot.data().data.literalValue === literalValue);
      assert.ok(revision, `révision trouvée pour ${literalValue}`);
      assert.equal(persistedByValue.get(revision.data().objectId), expectedDocumentId,
        `${literalValue} conserve sa provenance documentaire individuelle`);
    }

    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 }).catch(() => {});
    const stillLogged = await page.evaluate(() => document.getElementById("authScreen")?.hidden === true);
    if (!stillLogged) {
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true, "données réellement relues depuis l’émulateur après rechargement");
    const proofsAfterReload = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => snapshot.data().data)
      .filter(proof => proof.personIds?.includes(PERSON_PRINCIPALE)
        && proof.documentId === DOC_MILITAIRE
        && proof.relation === "supports");
    assert.equal(proofsAfterReload.length, 1, "la justification directe persiste après rechargement");
    const assertReloadedDocumentInfo = async (documentId, expectedText) => {
      assert.equal(await page.evaluate(id => window.__conn.openDocument(id), documentId), true);
      assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true,
        `fiche ${documentId} réaffichée après rechargement`);
      const rows = await page.evaluate(() => [...document.querySelectorAll("#viewerDocumentDetailsContent [data-documentary-info-row]")]
        .map(row => row.innerText.replace(/\s+/g, " ").trim()));
      assert.ok(rows.some(row => row.includes(expectedText)),
        `${expectedText} relu depuis ${documentId} (${JSON.stringify(rows)})`);
      return rows;
    };
    const afterReload = await assertReloadedDocumentInfo(DOC_MILITAIRE, "Forme du visage");
    assert.equal(afterReload.length, 1, "seule l’information attribuée au dossier militaire y apparaît");
    assert.equal(await page.locator("#viewerDocumentDetailsContent [data-exploitation-select]").inputValue(), "not-started",
      "le statut manuel final survit au rechargement");
    await assertReloadedDocumentInfo(DOC_MARIAGE, "muratore");
    await assertReloadedDocumentInfo(DOC_DECES, "Servi dans la garde");
    assert.equal((await getDoc(doc(db, "documents", DOC_MILITAIRE))).data()?.exploitationState?.value, "not-started",
      "le nombre d’informations relevées ne modifie jamais automatiquement le statut d’exploitation");

    /* Depuis la fiche Personne : mêmes connaissances, pas de copie. */
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), PERSON_PRINCIPALE), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForPersonPage()), true, "fiche personne affichée");
    await page.evaluate(() => document.querySelector('[data-person-page-section="research"]')?.click());
    await page.waitForTimeout(900);
    const personInfo = await page.evaluate(() => {
      const block = document.querySelector("[data-person-documentary-block]");
      return block ? block.innerText.replace(/\s+/g, " ") : "";
    });
    assert.ok(personInfo.includes("Profession relevée"), `consultation depuis la personne : ${personInfo}`);
    assert.ok(personInfo.includes("muratore"), "la mention originale est visible depuis la personne");

    /* Régression REC-08 : depuis le justificatif d’une naissance, la
       collecte documentaire ne doit plus tenter l’update legacy de
       people.birthAttestations, refusé par les Rules. L’affirmation autonome
       passe par genealogyBusinessCommand. */
    await assert.rejects(
      updateDoc(doc(db, "people", PERSON_PRINCIPALE), { birthAttestations: [{ id: "legacy-write-forbidden" }] }),
      error => error.code === "permission-denied",
      "les Rules refusent explicitement l’ancien write legacy"
    );
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost")?.hidden, undefined, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__conn.openBirthAttestation()), true, "modale ouverte depuis le justificatif de naissance");
    await page.waitForSelector("#personAttestationDialog #collectionDocuments:not([hidden])", { timeout: 10000 });
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), DOC_MARIAGE), true, "document choisi dans le justificatif");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.waitForSelector("#personAttestationDialog #collectionInformations:not([hidden])", { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Mention complémentaire fictive"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "Information conservée"));
    await page.evaluate(() => window.__conn.fillField("pageId", "page-99"));
    await page.evaluate(() => window.__conn.fillField("transcriptionRevisionId", "transcription-rev-fantome"));
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(200);
    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => {
      const dialog = document.getElementById("personAttestationDialog");
      return dialog.open && [...dialog.querySelectorAll("[data-collected-item]")].some(card => card.innerText.includes("Échec"));
    }, undefined, { timeout: 25000 });
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).docs.length, 3,
      "l’échec de référence ne produit aucune assertion partielle");
    assert.equal((await getDocs(collection(db, "people"))).docs.find(snapshot => snapshot.id === PERSON_PRINCIPALE)?.data().birthAttestations.length, 0,
      "l’échec ne modifie pas la liste legacy");
    const failedCard = page.locator("#personAttestationDialog #collectionInformations [data-collected-item]").filter({ hasText: "Échec" });
    await failedCard.locator("[data-collected-edit]").click();
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.fillField("pageId", ""));
    await page.evaluate(() => window.__conn.fillField("transcriptionRevisionId", ""));
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 25000 });
    const finalHeads = (await getDocs(collection(db, "genealogyAssertions"))).docs;
    assert.equal(finalHeads.length, 4, "la nouvelle assertion est persistée sans écriture legacy refusée");
    const currentRevision = await getDocs(collection(db, "genealogyAssertionRevisions"));
    const newRevision = currentRevision.docs.find(snapshot => snapshot.data().data.literalValue === "Information conservée");
    assert.ok(newRevision, "le contenu saisi est persisté dans sa révision");
    const finalAssertion = finalHeads.map(snapshot => ({ id: snapshot.id, ...snapshot.data() }))
      .find(head => head.id === newRevision.data().objectId);
    assert.equal(finalAssertion?.documentId, DOC_MARIAGE, "l’assertion porte le document réellement sélectionné");
    const savedPerson = (await getDocs(collection(db, "people"))).docs.find(snapshot => snapshot.id === PERSON_PRINCIPALE)?.data();
    assert.deepEqual(savedPerson?.birthAttestations, [], "la liste legacy reste inchangée après l’enregistrement callable");

    /* REC-08 : le même contournement du write legacy doit fonctionner depuis
       les autres contextes de la fiche Personne. Chaque parcours passe par
       son bouton réel, enregistre une affirmation via la callable, puis
       vérifie que les tableaux legacy restent intacts. */
    const collectFromContext = async ({ label, open, documentId, expectedCount }) => {
      assert.equal(await page.evaluate(open), true, `${label} : bouton contextuel disponible`);
      await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])", { timeout: 10000 });
      const subjectState = await page.evaluate(() => window.__conn.modal());
      assert.deepEqual(subjectState.selectedSubjects, [],
        `${label} : le contexte ne devient pas automatiquement sujet de l’information`);
      assert.ok(subjectState.suggestedSubjects.some(label => label.includes("Carlo Rossi")),
        `${label} : la personne de la fiche est proposée sans être attribuée`);
      assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), documentId), true,
        `${label} : document sélectionné`);
      await page.locator('#personAttestationDialog[open] [data-collection-step="informations"]').click();
      await page.evaluate(() => window.__conn.startRecording());
      await page.waitForSelector("#personAttestationDialog #collectionInformations:not([hidden])", { timeout: 10000 });
      assert.equal(await page.evaluate(() => window.__conn.addSuggestedSubject()), true,
        `${label} : le sujet est choisi explicitement`);
      assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
      await page.evaluate(name => window.__conn.fillField("freeLabel", `Mention ${name}`), label);
      await page.evaluate(name => window.__conn.fillField("literalValue", `Information ${name} conservée`), label);
      await page.evaluate(() => window.__conn.addInformation());
      await page.waitForTimeout(180);
      await page.evaluate(() => window.__conn.save());
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 25000 });
      const heads = await getDocs(collection(db, "genealogyAssertions"));
      assert.equal(heads.docs.length, expectedCount, `${label} : affirmation créée sans write legacy préalable`);
      const revisions = await getDocs(collection(db, "genealogyAssertionRevisions"));
      const revision = revisions.docs.find(snapshot => snapshot.data().data?.literalValue === `Information ${label} conservée`);
      assert.ok(revision, `${label} : valeur documentaire persistée`);
      const head = heads.docs.find(snapshot => snapshot.id === revision.data().objectId);
      assert.equal(head?.data().documentId, documentId, `${label} : document d’origine porté par l’affirmation`);
    };

    await collectFromContext({
      label: "décès",
      open: () => window.__conn.openDeathAttestation(),
      documentId: DOC_DECES,
      expectedCount: 5
    });

    await page.evaluate(() => window.__conn.openMarriageAttestation("conn-family-marriage"));
    await page.waitForSelector("#familyDetailsDialog[open] #familyMarriageAttestationControl [data-journey-attestation-add]", { timeout: 10000 });
    await collectFromContext({
      label: "mariage",
      open: () => {
        document.querySelector("#familyMarriageAttestationControl [data-journey-attestation-add]")?.click();
        return document.getElementById("personAttestationDialog").open;
      },
      documentId: DOC_MARIAGE,
      expectedCount: 6
    });
    await page.locator('#familyDetailsDialog [data-close="familyDetailsDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);

    await collectFromContext({
      label: "profession",
      open: () => window.__conn.openEntryAttestation("profession", "conn-prof-1"),
      documentId: DOC_MILITAIRE,
      expectedCount: 7
    });
    await collectFromContext({
      label: "résidence",
      open: () => window.__conn.openEntryAttestation("residence", "conn-residence-1"),
      documentId: DOC_MILITAIRE,
      expectedCount: 8
    });

    const unchangedPerson = (await getDocs(collection(db, "people"))).docs
      .find(snapshot => snapshot.id === PERSON_PRINCIPALE)?.data();
    assert.deepEqual(unchangedPerson?.birthAttestations, [], "contexte naissance : liste legacy intacte");
    assert.deepEqual(unchangedPerson?.deathAttestations, [], "contexte décès : liste legacy intacte");
    assert.deepEqual(unchangedPerson?.professions?.[0]?.attestations, [], "contexte profession : attestations legacy intactes");
    assert.deepEqual(unchangedPerson?.residences?.[0]?.attestations, [], "contexte résidence : attestations legacy intactes");
    const unchangedFamily = (await getDocs(collection(db, "families"))).docs
      .find(snapshot => snapshot.id === "conn-family-marriage")?.data();
    assert.deepEqual(unchangedFamily?.marriageAttestations, [], "contexte mariage : liste legacy intacte");
    assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur de permission inattendue");

  } finally {
    await context.close();
  }
});
