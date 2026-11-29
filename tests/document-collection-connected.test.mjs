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
  initializeFirestore, connectFirestoreEmulator, doc, setDoc, getDocs, collection, serverTimestamp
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
      items: [...dialog.querySelectorAll("[data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ")),
      summary: document.getElementById("collectedSummaryText")?.textContent || "",
      toast: document.getElementById("toastMessage")?.textContent || "",
      documentChips: dialog.querySelectorAll("#journeyDocumentSelection .attestation-document-chip").length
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
  addSubject(query) {
    const input = document.querySelector("[data-collected-subject-search]");
    if (!input) return false;
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const pick = document.querySelector("[data-collected-subject-pick]");
        if (pick || Date.now() - start > 3000) { clearInterval(timer); if (pick) pick.click(); resolve(Boolean(pick)); }
      }, 100);
    });
  },
  addUnknownSubject() {
    document.querySelector("[data-collected-subject-add-unknown]")?.click();
  },
  fillField(name, value) {
    const input = document.querySelector(\`[data-collected-field="\${name}"]\`);
    if (!input) return false;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  },
  pickKind(value) {
    const select = document.getElementById("collectedComposerKind");
    if (!select) return false;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  addInformation() {
    document.querySelector("[data-collected-add]")?.click();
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
    firstName: "Carlo", lastName: "Rossi", gender: "M", birthDate: "1890", deathDate: "",
    partnerIds: [], childIds: [], inTree: true, professions: [{ id: "conn-prof-1", label: "Maçon", year: 1931, attestations: [] }],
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
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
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
    await page.evaluate(() => document.querySelector("#viewerDocumentDetails [data-collect-from-document]").click());
    await page.waitForSelector("#personAttestationDialog [data-collected-add]", { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.__conn.modal().open), true, "modale de collecte ouverte");

    /* Deux documents supplémentaires depuis la bibliothèque (réelle). */
    assert.equal(await page.evaluate(id => window.__conn.pickDocument(id), DOC_MARIAGE), true, "acte de mariage sélectionné");
    await page.evaluate(() => window.__conn.settle?.() || new Promise(r => setTimeout(r, 250)));
    assert.equal(await page.evaluate(id => window.__conn.pickDocument(id), DOC_DECES), true, "acte de décès sélectionné");
    await page.waitForTimeout(300);
    const withDocuments = await page.evaluate(() => window.__conn.modal());
    assert.equal(withDocuments.documentChips, 3, "trois documents sélectionnés dans la modale");

    /* ── Informations : guidée avec sujet, libre, et sujet disparu (échec) ── */
    assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Forme du visage"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "Ovale"));
    await page.evaluate(() => window.__conn.addUnknownSubject());
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(250);

    assert.equal(await page.evaluate(() => window.__conn.pickKind("occupation")), true);
    await page.evaluate(() => window.__conn.fillField("freeLabel", "Profession relevée"));
    await page.evaluate(() => window.__conn.fillField("literalValue", "muratore"));
    assert.equal(await page.evaluate(() => window.__conn.addSubject("Carlo Rossi")), true, "sujet identifié ajouté");
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(250);

    /* La seconde information porte une référence de révision inexistante :
       seule l'écriture serveur peut le détecter (validation de référence). */
    assert.equal(await page.evaluate(() => window.__conn.pickKind("free-text")), true);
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
      const cards = [...dialog.querySelectorAll("[data-collected-item]")];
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

    /* ── Reprise : corriger la référence fautive puis réenregistrer ──────── */
    const removed = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("#personAttestationDialog [data-collected-item]")];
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
    const values = headsAfterRetry.map(head => head.data().documentId);
    assert.ok(values.every(id => [DOC_MILITAIRE, DOC_MARIAGE, DOC_DECES].includes(id)), "chaque assertion porte un document réel de la sélection");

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
    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), DOC_MILITAIRE), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true, "fiche document réaffichée après rechargement");

    const afterReload = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("#viewerDocumentDetailsContent [data-documentary-info-row]")];
      return rows.map(row => row.innerText.replace(/\s+/g, " ").trim());
    });
    assert.ok(afterReload.length >= 3, `les informations relues depuis la fiche document (${JSON.stringify(afterReload)})`);
    assert.ok(afterReload.some(row => row.includes("Forme du visage")), `l’information libre relue avec son intitulé (${JSON.stringify(afterReload)})`);
    assert.ok(afterReload.some(row => row.includes("muratore")), "la mention originale relue");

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

    assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur non gérée");
  } finally {
    await context.close();
  }
});
