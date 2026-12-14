import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { chromium } from "playwright";
import { ROOT, startStaticServer } from "../../tests/helpers.mjs";

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
assert.equal(projectId, "demo-b3b-local", "ce scénario n’accepte que le projet Firebase local");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore doit être relié à l’émulateur local");
assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, "Auth doit être relié à l’émulateur local");

const app = getApps()[0] || initializeApp({ projectId });
const authAdmin = getAuth(app);
const db = getFirestore(app);

const hooks = `
window.__c07RevisionE2E = {
  signIn(email, password) { return signInWithEmailAndPassword(auth, email, password); },
  ready(personId, documentId) {
    return currentUserProfile?.role === "admin"
      && loadedPeople && loadedDocuments
      && people.some(item => item.id === personId)
      && documents.some(item => item.id === documentId);
  },
  openLegacyProof(personId, attestationId) {
    setView("genealogy");
    activeResearchTab = "proofs";
    researchDisplayMode = "list";
    renderResearchProofs($("genealogyResults"), "");
    const tile = [...$("genealogyResults").querySelectorAll("[data-genealogy-tile-id]")]
      .find(element => element.dataset.genealogyTileId.startsWith(
        "person:" + personId + ":birthAttestations:") && element.dataset.genealogyTileId.endsWith(attestationId));
    if (!tile) throw new Error("Tuile historique introuvable depuis Recherches; état=" +
      JSON.stringify({ person: people.find(item => item.id === personId), tiles: [...$("genealogyResults").querySelectorAll("[data-genealogy-tile-id]")].map(item => item.dataset.genealogyTileId) }));
    tile.click();
  },
  state() {
    return {
      userRole: currentUserProfile?.role || "",
      personPageVisible: !$("personDetailView").hidden,
      editing: personPageInlineEditing,
      dialogOpen: $("personAttestationDialog").open,
      editorMode: journeyEditor?.mode || "",
      saveLabel: $("personAttestationDialogActions").querySelector("[data-journey-attestation-save]")?.textContent || "",
      saveDisabled: $("personAttestationDialogActions").querySelector("[data-journey-attestation-save]")?.disabled ?? true,
      toast: $("toast").textContent
    };
  }
};`;

test("C07 : Réviser depuis Recherches enregistre le formulaire legacy par person.edit-session", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }

  const suffix = randomUUID().replaceAll("-", "");
  const email = `c07-${suffix}@example.test`;
  const password = `C07-${suffix}-Aa1!`;
  let userRef;
  const personId = `c07person${suffix}`;
  const personRef = db.doc(`people/${personId}`);
  const documentId = `c07document${suffix}`;
  const documentRef = db.doc(`documents/${documentId}`);
  const attestationId = `c07attestation${suffix}`;
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  let createdUser;
  try {
    createdUser = await authAdmin.createUser({ email, password, displayName: "Qualification C07" });
    userRef = db.doc(`users/${createdUser.uid}`);
    await userRef.set({ status: "approved", role: "admin", displayName: "Qualification C07" });
    const originalAttestation = {
      id: attestationId,
      date: { type: "year", year: 1890 },
      comment: "Attestation initiale C07",
      documentIds: [documentId],
      sourceIds: [`c07source${suffix}`],
      proofIds: [`c07proof${suffix}`],
      relation: "supports"
    };
    await personRef.set({
      firstName: "Personne synthétique",
      lastName: "C07",
      gender: "F",
      inTree: true,
      birthDateInfo: { type: "year", year: 1890 },
      birthAttestations: [originalAttestation]
    });
    await documentRef.set({
      title: "Document synthétique C07",
      type: "Acte",
      fileName: "c07.txt",
      mimeType: "text/plain",
      personIds: [personId]
    });

    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      const localEmulator = ["8080", "9099", "5001"].includes(url.port)
        && ["127.0.0.1", "localhost"].includes(url.hostname);
      if (url.href.startsWith(server.baseURL) || url.href.startsWith("https://www.gstatic.com/") || localEmulator) {
        return route.continue();
      }
      return route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.route("**/js/app.js*", async route => {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    });
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__c07RevisionE2E === "object");
    await page.evaluate(({ email, password }) => window.__c07RevisionE2E.signIn(email, password), { email, password });
    await page.waitForFunction(({ personId, documentId }) =>
      window.__c07RevisionE2E.ready(personId, documentId), { personId, documentId }, { timeout: 20000 });

    const openRevision = async () => {
      await page.evaluate(({ personId, attestationId }) =>
        window.__c07RevisionE2E.openLegacyProof(personId, attestationId), { personId, attestationId });
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      await page.click("#proofPageReviseBtn");
      await page.waitForFunction(() => window.__c07RevisionE2E.state().dialogOpen);
      await page.locator("#personAttestationDialog [data-collection-step='summary']").click();
      await page.waitForFunction(() => window.__c07RevisionE2E.state().saveLabel === "Enregistrer la fiche");
    };

    /* Annulation dans le même formulaire réellement ouvert depuis la Liste :
       aucune commande ni mutation Firestore ne doit en résulter. */
    await openRevision();
    await page.locator("#journeyAttComment").fill("Brouillon à annuler");
    await page.waitForFunction(() => !window.__c07RevisionE2E.state().saveDisabled);
    const cancelDialog = page.waitForEvent("dialog").then(dialog => dialog.accept());
    await page.locator("#personAttestationDialogActions [data-journey-attestation-cancel]").click();
    await cancelDialog;
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.deepEqual((await personRef.get()).data().birthAttestations, [originalAttestation]);
    assert.equal((await db.collection("genealogyEvents").where("objectId", "==", personId).get()).size, 0,
      "Annuler ne crée aucun événement de session");

    /* Réouverture depuis Recherches et validation par le CTA du formulaire :
       celui-ci prépare le changement puis soumet la fiche au même flux atomique. */
    await openRevision();
    await page.locator("#journeyAttComment").fill("Attestation enregistrée depuis Recherches");
    await page.locator("#journeyAttRelation").selectOption("contradicts");
    await page.waitForFunction(() => !window.__c07RevisionE2E.state().saveDisabled);
    await page.click("#personAttestationDialogActions [data-journey-attestation-save]");
    await page.waitForFunction(() => window.__c07RevisionE2E.state().toast.includes("Fiche Personne enregistrée."),
      null, { timeout: 30000 });

    const savedAttestation = (await personRef.get()).data().birthAttestations[0];
    assert.deepEqual(savedAttestation, {
      ...originalAttestation,
      comment: "Attestation enregistrée depuis Recherches",
      relation: "contradicts"
    }, "le formulaire conserve les identifiants et les références historiques");
    const events = await db.collection("genealogyEvents")
      .where("objectId", "==", personId)
      .where("eventType", "==", "person.edit-session")
      .get();
    assert.equal(events.size, 1, "une seule session atomique Personne a été enregistrée");
    assert.deepEqual(pageErrors, [], `erreurs navigateur : ${pageErrors.join(" | ")}`);
  } finally {
    const events = await db.collection("genealogyEvents").where("objectId", "==", personId).get();
    await Promise.all([
      ...events.docs.map(snapshot => snapshot.ref.delete()),
      personRef.delete(),
      documentRef.delete(),
      userRef?.delete() || Promise.resolve(),
      createdUser ? authAdmin.deleteUser(createdUser.uid) : Promise.resolve()
    ]);
    await context.close();
    await server.close();
    await browser.close();
  }
});
