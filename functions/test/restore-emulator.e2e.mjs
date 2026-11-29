import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const PROJECT_ID = "demo-b3b-local";
const HOST = "127.0.0.1";
const AUTH_PORT = 9099;
const FIRESTORE_PORT = 8080;
const FUNCTIONS_PORT = 5001;
const FIREBASE_JS_VERSION = "12.2.1";
/* SDK Firebase public téléchargeé depuis `www.gstatic.com` (source officielle,
   version identifiée) puis servi exclusivement depuis le disque : aucune requête
   sortante n'est émise par le navigateur pendant le banc. */
const GSTATIC_SDK_DIR = process.env.B3B_GSTATIC_SDK_DIR
  ? resolve(process.env.B3B_GSTATIC_SDK_DIR)
  : resolve(process.env.LOCALAPPDATA || ROOT, "Temp", "opencode", "LOT-01-B3-B", "gstatic-firebase-12.2.1");

function requireLocalSetup() {
  assert.equal(process.env.B3B_E2E_LOCAL, "1", "Définir B3B_E2E_LOCAL=1 pour armer le banc d’émulateurs fictifs.");
  assert.match(PROJECT_ID, /^demo-/, "le projet doit être un identifiant fictif de type demo-*");
  assert.equal(process.env.GCLOUD_PROJECT || PROJECT_ID, PROJECT_ID);
  for (const port of [AUTH_PORT, FIRESTORE_PORT, FUNCTIONS_PORT]) {
    assert.equal(new URL(`http://${HOST}:${port}`).hostname, HOST);
  }
  for (const file of ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js", "firebase-functions.js"]) {
    assert.ok(existsSync(join(GSTATIC_SDK_DIR, file)), `SDK Firebase public local absent : ${file}`);
  }
}

requireLocalSetup();
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${FIRESTORE_PORT}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${AUTH_PORT}`;
process.env.FIREBASE_CONFIG = JSON.stringify({
  projectId: PROJECT_ID,
  storageBucket: `${PROJECT_ID}.appspot.com`,
  apiKey: "local-emulator-only"
});
// Interdit toute tentative de découverte des métadonnées GCE/ADC vers une
// adresse liée en local : la sonde est renvoyée sur la boucle, où elle échoue
// instantanément. Aucune donnée ne quitte la machine.
process.env.NO_GCE_CHECK = "true";
process.env.GCE_METADATA_HOST = `${HOST}:1`;

const [{ initializeApp }, { getAuth }, firestoreAdmin, { chromium }, jszipModule] = await Promise.all([
  import("firebase-admin/app"),
  import("firebase-admin/auth"),
  import("firebase-admin/firestore"),
  import("playwright"),
  import("jszip")
]);
const JSZip = jszipModule.default || jszipModule;
const { getFirestore } = firestoreAdmin;
const app = initializeApp({ projectId: PROJECT_ID }, `b3b-e2e-${Date.now()}`);
const auth = getAuth(app);
const db = getFirestore(app);
const timestamp = new Date("1912-03-04T05:06:07.123Z");
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function requestJson(url, body, bearer) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {})
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  return { response, payload };
}

async function signInToken(email, password) {
  const { response, payload } = await requestJson(
    `http://${HOST}:${AUTH_PORT}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-emulator-only`,
    { email, password, returnSecureToken: true }
  );
  assert.equal(response.ok, true, `Authentification émulateur: ${JSON.stringify(payload)}`);
  return payload.idToken;
}

async function callRestore(payload, bearer) {
  return requestJson(
    `http://${HOST}:${FUNCTIONS_PORT}/${PROJECT_ID}/us-central1/restoreHistoricalArchive`,
    payload,
    bearer
  );
}

async function clearFirestoreFixture() {
  for (const collection of await db.listCollections()) {
    await db.recursiveDelete(collection);
  }
}

async function createFixtureAccounts() {
  const operatorEmail = "b3b-admin@example.test";
  const nonOperatorEmail = "b3b-member@example.test";
  const password = "Fictional-Only-2026!";
  // Rejouable : un utilisateur d'une exécution précédente est supprimé avant
  // création, afin que le banc reste reproductible sur le même émulateur.
  for (const email of [operatorEmail, nonOperatorEmail]) {
    try {
      const existing = await auth.getUserByEmail(email);
      await auth.deleteUser(existing.uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
    }
  }
  const operator = await auth.createUser({ email: operatorEmail, password, emailVerified: true, displayName: "Opérateur fictif B3B" });
  const nonOperator = await auth.createUser({ email: nonOperatorEmail, password, emailVerified: true, displayName: "Membre fictif B3B" });
  await db.doc(`users/${operator.uid}`).set({ status: "approved", role: "admin", displayName: "Opérateur fictif B3B" });
  // Rôle administrateur volontairement simulé : l’allowlist serveur doit encore refuser ce compte.
  await db.doc(`users/${nonOperator.uid}`).set({ status: "approved", role: "admin", displayName: "Membre fictif B3B" });
  await db.doc("settings/access").set({ primaryAdminUid: operator.uid });
  return { operatorEmail, nonOperatorEmail, password, operator, nonOperator };
}

function pseudoRandomBytes(size, seed) {
  let state = seed >>> 0;
  const bytes = Buffer.allocUnsafe(size);
  for (let index = 0; index < size; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[index] = state >>> 24;
  }
  return bytes;
}

async function writeChunkedFile(documentId, version, bytes, mimeType, { compressed = false } = {}) {
  const chunkBytes = 700 * 1024;
  const count = Math.ceil(bytes.length / chunkBytes);
  const row = {
    fileName: `${documentId}.${mimeType === "application/pdf" ? "pdf" : compressed ? "webp" : "png"}`,
    mimeType,
    fileSize: bytes.length,
    storedSize: bytes.length,
    storageMode: "firestore-chunks",
    chunkVersion: version,
    chunkCount: count,
    compressed
  };
  await db.doc(`documents/${documentId}`).set(row);
  const { documentChunkId } = await import("../../js/backup-utils.js");
  for (let index = 0; index < count; index++) {
    const slice = bytes.subarray(index * chunkBytes, Math.min(bytes.length, (index + 1) * chunkBytes));
    await db.doc(`documentChunks/${documentChunkId(documentId, version, index)}`).set({
      documentId,
      version,
      index,
      data: Buffer.from(slice)
    });
  }
  return { ...row, bytes: Buffer.from(bytes) };
}

async function seedSource(operatorUid) {
  const people = Array.from({ length: 130 }, (_, index) => ({
    id: `person-${String(index).padStart(3, "0")}`,
    firstName: index === 0 ? "Ada" : `Prénom-${index}`,
    lastName: index === 0 ? "Test" : "Fictif",
    birthDate: index === 0 ? "1887" : undefined,
    treeId: "tree-fiction",
    professions: index === 0 ? [{
      label: "typographe",
      date: "vers 1912",
      attestations: [{ source: "Registre fictif", date: "1912", note: "Mention historique non identifiée" }]
    }] : undefined,
    ...(index === 0 ? { professionFactLinks: { "fact-profession-ada": "legacy-profession-without-id" } } : {})
  }));
  const families = [{
    id: "family-fiction",
    partnerIds: ["person-000", "person-001"],
    childIds: ["person-002"],
    relationType: "marriage",
    parentChildLinks: [
      { id: "relation-fiction-a", parentId: "person-000", childId: "person-002", type: "biological" },
      { id: "relation-fiction-b", parentId: "person-001", childId: "person-002", type: "adoptive" }
    ]
  }];
  await db.doc("trees/tree-fiction").set({ name: "Arbre fictif B3-B", description: "Destination isolée" });
  /* Le modèle réel ne porte aucun `id` embarqué : l'identifiant vit au niveau
     du document Firestore et du record d'archive. La fixture respecte cela. */
  for (const person of people) {
    await db.doc(`people/${person.id}`).set(
      Object.fromEntries(Object.entries(person).filter(([key, value]) => key !== "id" && value !== undefined))
    );
  }
  for (const family of families) {
    await db.doc(`families/${family.id}`).set(
      Object.fromEntries(Object.entries(family).filter(([key]) => key !== "id"))
    );
  }

  const pdfBytes = Buffer.concat([Buffer.from("%PDF-1.7\n%fixture\n"), pseudoRandomBytes(1_430_000, 17), Buffer.from("\n%%EOF")]);
  const originalBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pseudoRandomBytes(34_000, 31)]);
  const previewBytes = Buffer.concat([Buffer.from("RIFF"), pseudoRandomBytes(9_000, 71), Buffer.from("WEBP")]);
  const pdf = await writeChunkedFile("document-pdf", "pdf-v1", pdfBytes, "application/pdf");
  const original = await writeChunkedFile("document-original", "original-v1", originalBytes, "image/png");
  const preview = await writeChunkedFile("document-preview", "preview-v1", previewBytes, "image/webp", { compressed: true });
  await db.doc("documents/document-pdf").update({
    title: "Registre fictif multipage",
    pages: [],
    personIds: ["person-000"]
  });

  const sourceId = "source-fictive";
  const sourceRevisionId = "source-revision-v1";
  const sourceEventId = "source-event-v1";
  const sourceData = {
    title: "Source fictive multipage",
    documentIds: ["document-pdf", "document-original", "document-preview"],
    pages: [{
      id: "page-recto", order: 0, label: "Page recto", side: "recto",
      photographs: [{
        id: "photo-original",
        role: "page",
        original: {
          originalFileName: "scan-original.png",
          mimeType: "image/png",
          sizeBytes: originalBytes.length,
          sha256: sha256(originalBytes),
          resourceRef: "legacy-document:document-original"
        },
        preview: {
          id: "preview-distinct",
          resourceRef: "legacy-document:document-preview",
          mimeType: "image/webp",
          sizeBytes: previewBytes.length,
          sha256: sha256(previewBytes),
          width: 600,
          height: 800
        }
      }]
    }, {
      id: "page-verso", order: 1, label: "Page verso", side: "verso", photographs: []
    }]
  };
  await db.doc(`sourceDocuments/${sourceId}`).set({
    data: sourceData,
    pages: sourceData.pages,
    version: 1,
    revisionId: sourceRevisionId,
    eventId: sourceEventId,
    createdAt: timestamp,
    createdBy: "historical-author-source",
    updatedAt: timestamp,
    updatedBy: "historical-author-source"
  });
  await db.doc(`sourceRevisions/${sourceRevisionId}`).set({
    objectId: sourceId,
    previousRevisionId: null,
    authorUid: "historical-author-source",
    createdAt: timestamp,
    data: sourceData,
    eventId: sourceEventId
  });
  await db.doc(`genealogyEvents/${sourceEventId}`).set({
    eventType: "source.created", objectType: "source", objectId: sourceId,
    actorUid: "historical-author-source", previousVersionId: null, newVersionId: sourceRevisionId,
    reason: "Import fictif", createdAt: timestamp
  });

  const transcriptionId = "transcription-fiction";
  const transcriptionRevisionId = "transcription-revision-v1";
  const transcriptionEventId = "transcription-event-v1";
  const transcriptionData = {
    documentId: "document-pdf",
    pageId: "page-recto",
    passages: [{ id: "passage-italian", textIt: "Atto di nascita fittizio", textFr: "Acte fictif", translationState: "translated" }]
  };
  await db.doc(`transcriptionHeads/${transcriptionId}`).set({
    data: transcriptionData, version: 1, revisionId: transcriptionRevisionId,
    createdAt: timestamp, createdBy: "historical-author-transcription",
    updatedAt: timestamp, updatedBy: "historical-author-transcription", eventId: transcriptionEventId
  });
  await db.doc(`transcriptionRevisions/${transcriptionRevisionId}`).set({
    objectId: transcriptionId, previousRevisionId: null,
    authorUid: "historical-author-transcription", createdAt: timestamp, data: transcriptionData, eventId: transcriptionEventId
  });
  await db.doc(`genealogyEvents/${transcriptionEventId}`).set({
    eventType: "transcription.revised", objectType: "transcription",
    objectId: transcriptionId, actorUid: "historical-author-transcription",
    previousVersionId: null, newVersionId: transcriptionRevisionId, reason: "Transcription fictive", createdAt: timestamp
  });

  const factId = "fact-profession-ada";
  const factRevisionId = "fact-revision-v1";
  const factEventId = "fact-event-v1";
  const factData = { schemaVersion: 1, factType: "profession", label: "typographe", dateInfo: { type: "year", year: 1912 }, place: "Lyon", attributes: {} };
  await db.doc(`genealogyFacts/${factId}`).set({
    subjectKind: "person", subjectId: "person-000", factType: "profession",
    legacyOrigin: { kind: "people.professions", personId: "person-000", entryIndex: 0, entryFingerprint: "{\"label\":\"typographe\"}" },
    revisionId: factRevisionId, version: 1, state: "active",
    createdAt: timestamp, createdBy: "historical-author-fact", updatedAt: timestamp,
    updatedBy: "historical-author-fact", eventId: factEventId
  });
  await db.doc(`genealogyFactRevisions/${factRevisionId}`).set({
    objectId: factId, revisionNumber: 1, schemaVersion: 1,
    previousRevisionId: null, authorUid: "historical-author-fact", createdAt: timestamp,
    data: factData, eventId: factEventId
  });
  await db.doc(`genealogyEvents/${factEventId}`).set({
    eventType: "fact.created", objectType: "fact", objectId: factId,
    actorUid: "historical-author-fact", previousVersionId: null, newVersionId: factRevisionId,
    reason: "Fait professionnel fictif", createdAt: timestamp
  });
  // Affirmation officielle autonome (affirmation historique sur le même fait).
  const assertionId = "assertion-profession-ada";
  const assertionRevisionId = "assertion-revision-v1";
  const assertionEventId = "assertion-event-v1";
  const assertionData = {
    factId,
    subjectKind: "person",
    subjectId: "person-000",
    subjectPersonIds: ["person-000"],
    documentId: "document-pdf",
    role: "asserts",
    references: [{ documentId: "document-pdf", pageId: "page-recto" }]
  };
  await db.doc(`genealogyAssertions/${assertionId}`).set({
    revisionId: assertionRevisionId, eventId: assertionEventId,
    documentId: "document-pdf",
    factId, subjectKind: "person", subjectId: "person-000",
    subjectPersonIds: ["person-000"],
    createdAt: timestamp, createdBy: "historical-author-assertion",
    updatedAt: timestamp, updatedBy: "historical-author-assertion"
  });
  await db.doc(`genealogyAssertionRevisions/${assertionRevisionId}`).set({
    objectId: assertionId, previousRevisionId: null,
    authorUid: "historical-author-assertion", createdAt: timestamp,
    data: assertionData, eventId: assertionEventId
  });
  await db.doc(`genealogyEvents/${assertionEventId}`).set({
    eventType: "assertion.created", objectType: "assertion", objectId: assertionId,
    actorUid: "historical-author-assertion", previousVersionId: null,
    newVersionId: assertionRevisionId, reason: "Affirmation historique fictive", createdAt: timestamp
  });

  // Justificatif (preuve) reliant fait, transcription et affirmation.
  const proofId = "proof-profession-ada";
  const proofRevisionId = "proof-revision-v1";
  const proofEventId = "proof-event-v1";
  const proofData = { factId, relation: "supports", technicalStatus: "active" };
  await db.doc(`genealogyProofs/${proofId}`).set({
    revisionId: proofRevisionId, eventId: proofEventId,
    factId, factRevisionId,
    assertionId, assertionRevisionId,
    transcriptionRevisionId, passageId: "passage-italian",
    documentId: "document-pdf", personIds: ["person-000"],
    relation: "supports", technicalStatus: "active",
    createdAt: timestamp, createdBy: "historical-author-proof",
    updatedAt: timestamp, updatedBy: "historical-author-proof"
  });
  await db.doc(`genealogyProofRevisions/${proofRevisionId}`).set({
    objectId: proofId, previousRevisionId: null,
    authorUid: "historical-author-proof", createdAt: timestamp,
    data: proofData, eventId: proofEventId
  });
  await db.doc(`genealogyEvents/${proofEventId}`).set({
    eventType: "proof.created", objectType: "proof", objectId: proofId,
    actorUid: "historical-author-proof", previousVersionId: null,
    newVersionId: proofRevisionId, reason: "Justificatif historique fictif", createdAt: timestamp
  });

  // Conclusion porteuse d'un signal de réexamen explicite.
  const conclusionId = "conclusion-profession-ada";
  const conclusionRevisionId = "conclusion-revision-v1";
  const conclusionEventId = "conclusion-event-v1";
  const conclusionData = {
    factId,
    factRevisionId,
    status: "reexamination_required",
    examinedProofRevisions: [{ proofId, revisionId: proofRevisionId }],
    examinedAssertionRevisions: [{ assertionId, revisionId: assertionRevisionId }],
    examinedProofIds: [proofId],
    reasons: [{ kind: "proof-added", proofId }]
  };
  await db.doc(`factConclusions/${conclusionId}`).set({
    revisionId: conclusionRevisionId, eventId: conclusionEventId,
    factId, status: "reexamination_required",
    createdAt: timestamp, createdBy: "historical-author-conclusion",
    updatedAt: timestamp, updatedBy: "historical-author-conclusion"
  });
  await db.doc(`conclusionRevisions/${conclusionRevisionId}`).set({
    objectId: conclusionId, previousRevisionId: null,
    status: "reexamination_required",
    authorUid: "historical-author-conclusion", createdAt: timestamp,
    data: conclusionData, eventId: conclusionEventId
  });
  await db.doc(`genealogyEvents/${conclusionEventId}`).set({
    eventType: "conclusion.created", objectType: "conclusion", objectId: conclusionId,
    actorUid: "historical-author-conclusion", previousVersionId: null,
    newVersionId: conclusionRevisionId, reason: "Conclusion historique fictive", createdAt: timestamp
  });

  await db.doc("genealogyProposals/proposal-no-stable-source-id").set({
    authorUid: "historical-former-user", status: "accepted", createdAt: timestamp,
    sourcePayload: { note: "Entrée historique sans identifiant stable" }
  });
  await db.doc("genealogyNotifications/notification-fiction").set({
    recipientUid: operatorUid, type: "proof.review", objectType: "proof",
    objectId: "proof-partial-fiction", createdAt: timestamp
  });
  await db.doc("tasks/task-fiction").set({
    title: "Relire le registre fictif", status: "todo", personId: "person-000", createdAt: timestamp
  });
  return {
    people, families, pdfBytes, originalBytes, previewBytes, sourceData, factData,
    sourceId, sourceRevisionId, transcriptionRevisionId, factId, factRevisionId,
    assertionId, assertionRevisionId, proofId, proofRevisionId,
    conclusionId, conclusionRevisionId, person: people[0]
  };
}

async function snapshotArchiveCollections() {
  const { BACKUP_COLLECTION_NAMES } = await import("../../js/backup-archive.js");
  const result = {};
  for (const name of BACKUP_COLLECTION_NAMES) {
    const snapshot = await db.collection(name).get();
    result[name] = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  }
  return result;
}

async function run() {
  const accounts = await createFixtureAccounts();
  const source = await seedSource(accounts.operator.uid);
  const operatorToken = await signInToken(accounts.operatorEmail, accounts.password);
  const nonOperatorToken = await signInToken(accounts.nonOperatorEmail, accounts.password);

  const anonymous = await callRestore({ data: { action: "status", operationId: "00000000-0000-4000-8000-000000000000" } });
  assert.equal(anonymous.response.ok, false, "appel anonyme refusé");
  assert.equal(anonymous.payload.error?.status, "UNAUTHENTICATED",
    `SEC-01 : jeton d'identité absent → ${JSON.stringify(anonymous.payload)}`);
  const deniedAccount = await callRestore({ data: { action: "preflight", archiveBase64: "AAAA" } }, nonOperatorToken);
  assert.equal(deniedAccount.response.ok, false, "compte administrateur hors allowlist refusé");
  assert.equal(deniedAccount.payload.error?.status, "PERMISSION_DENIED",
    `SEC-02 : autorisation spécifique absente → ${JSON.stringify(deniedAccount.payload)}`);
  const forgedScope = await callRestore({
    data: { action: "preflight", archiveBase64: "AAAA", collection: "users", uid: accounts.operator.uid }
  }, operatorToken);
  assert.equal(forgedScope.response.ok, false, "champs UID/collection choisis par client refusés");
  assert.match(String(forgedScope.payload.error?.message || ""), /non autoris/,
    `SEC-02 : périmètre imposé par le client → ${JSON.stringify(forgedScope.payload)}`);

  const staticServer = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://localhost").pathname;
      const relative = decodeURIComponent(path === "/" ? "index.html" : path.slice(1));
      const absolute = resolve(ROOT, "dist-recette", relative);
      assert.ok(absolute.startsWith(resolve(ROOT, "dist-recette") + sep));
      const body = await readFile(absolute);
      const extension = extname(absolute).toLowerCase();
      const type = extension === ".html" ? "text/html; charset=utf-8"
        : extension === ".css" ? "text/css; charset=utf-8"
          : [".js", ".mjs"].includes(extension) ? "text/javascript; charset=utf-8"
            : extension === ".svg" ? "image/svg+xml"
              : "application/octet-stream";
      response.writeHead(200, { "content-type": type });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise((resolveListen, reject) => {
    staticServer.once("error", reject);
    staticServer.listen(0, HOST, resolveListen);
  });
  const origin = `http://${HOST}:${staticServer.address().port}/`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  const blockedNetwork = [];
  const servedLocally = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    const local = ["127.0.0.1", "localhost"].includes(url.hostname);
    // SDK Firebase public : jamais de requête sortante, toujours le fichier
    // téléchargé depuis la source officielle et versionné.
    if (url.hostname === "www.gstatic.com" && url.pathname.startsWith(`/firebasejs/${FIREBASE_JS_VERSION}/`)) {
      const file = join(GSTATIC_SDK_DIR, url.pathname.split("/").pop());
      if (existsSync(file)) {
        servedLocally.push(url.pathname);
        return route.fulfill({
          status: 200,
          contentType: "text/javascript; charset=utf-8",
          body: await readFile(file, "utf8"),
          headers: { "access-control-allow-origin": "*" }
        });
      }
    }
    // L'artefact Recette exclut volontairement le résolveur local ; le banc le
    // remplace par celui du dépôt pour piloter les émulateurs fictifs.
    if (local && url.pathname === "/js/firebase-environment.js") {
      servedLocally.push(url.pathname);
      return route.fulfill({
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: await readFile(join(ROOT, "js", "firebase-environment.js"), "utf8")
      });
    }
    if (local) return route.continue();
    blockedNetwork.push(`${url.origin}${url.pathname}`);
    return route.abort();
  });
  const browserErrors = [];
  const consoleLogs = [];
  const openDataDialog = async () => {
    if (await page.locator("#dataDialog").evaluate(dialog => dialog.open)) return;
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#dataDialog").waitFor({ state: "visible" });
  };
  page.on("console", message => consoleLogs.push(`${message.type()}: ${message.text()}`));
  page.on("pageerror", error => browserErrors.push(error.message));
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.locator("#loginEmail").fill(accounts.operatorEmail);
    await page.locator("#loginPassword").fill(accounts.password);
    await page.locator("#loginForm button[type=submit]").click();
    await page.waitForFunction(() => document.querySelector("#authScreen")?.hidden === true, null, { timeout: 60000 });
    // Le compteur affiché par la modale est relevé à l'instant du clic :
    // la synchronisation Firestore doit être terminée avant de l'ouvrir.
    try {
      await page.waitForFunction(
        () => document.querySelector("#syncText")?.textContent === "Synchronisé",
        null,
        { timeout: 60000 }
      );
    } catch {
      const state = await page.evaluate(() => ({
        authScreenHidden: document.querySelector("#authScreen")?.hidden,
        topbarHidden: document.querySelector("#topbar")?.hidden,
        sync: document.querySelector("#syncText")?.textContent,
        directoryCount: document.querySelector("#directoryResultCount")?.textContent
      }));
      throw new Error(
        `Synchronisation non atteinte : ${JSON.stringify(state)}. `
        + `erreurs=${JSON.stringify(browserErrors)} `
        + `console=${JSON.stringify(consoleLogs.slice(-25))}`
      );
    }
    await page.locator("#accountMenuBtn").click();
    await page.locator("#dataBtn").click();
    await page.locator("#dataDialog").waitFor({ state: "visible" });
    assert.equal(await page.locator("#dataPeopleCount").textContent(), "130");

    // Les commandes d'export et d'import vivent dans la modale « Données ».
    await openDataDialog();
    const downloadPromise = page.waitForEvent("download", { timeout: 120000 });
    downloadPromise.catch(() => {}); // un rejet tardif ne doit pas masquer l'erreur d'origine
    await page.locator("#exportBtn").click();
    const download = await downloadPromise;
    const archivePath = join(process.env.TEMP || process.env.TMP || ROOT, `b3b-v6-${Date.now()}.zip`);
    await download.saveAs(archivePath);
    const bytes = await readFile(archivePath);
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const manifest = JSON.parse(await zip.file("family-tree.json").async("string"));
    assert.equal(manifest.version, 6);
    assert.equal(manifest.collections.people.length, 130);
    assert.equal(manifest.collections.genealogyFactRevisions[0].authorUid, "historical-author-fact");
    assert.equal(manifest.completeness.status, "partial", "la capture client multi-collection reste non atomique");
    assert.equal(manifest.capture.changeDetected, false);
    const archiveHash = sha256(bytes);
    const originalAsset = manifest.assets.find(asset => asset.resourceRef === "legacy-document:document-original");
    const previewAsset = manifest.assets.find(asset => asset.resourceRef === "legacy-document:document-preview");
    assert.ok(originalAsset && previewAsset, "original et aperçu distincts inclus dans l’export réel");
    assert.notEqual(originalAsset.sha256, previewAsset.sha256);

    const beforeCounts = Object.fromEntries(Object.entries(await snapshotArchiveCollections()).map(([name, records]) => [name, records.length]));
    const sourceCollections = await snapshotArchiveCollections();
    await clearFirestoreFixture();
    await db.doc(`users/${accounts.operator.uid}`).set({ status: "approved", role: "admin", displayName: "Opérateur fictif B3B" });
    await db.doc("settings/access").set({ primaryAdminUid: accounts.operator.uid });
    assert.equal((await db.collection("people").get()).size, 0, "D : destination réellement vide");

    // E — prévalidation serveur sur destination vide.
    const preflight = await callRestore({ data: { action: "preflight", archiveBase64: bytes.toString("base64") } }, operatorToken);
    assert.equal(preflight.response.ok, true, `E — prévalidation refusée : ${JSON.stringify(preflight.payload)}`);
    const preparedOperation = preflight.payload.result;

    // SEC — archive altérée après prévalidation : exécution refusée et destination intacte.
    const modifiedZip = await JSZip.loadAsync(bytes);
    const modifiedManifest = JSON.parse(await modifiedZip.file("family-tree.json").async("string"));
    modifiedManifest.people[0].lastName = "Contenu altéré après prévalidation";
    modifiedZip.file("family-tree.json", JSON.stringify(modifiedManifest));
    const modifiedBytes = await modifiedZip.generateAsync({ type: "nodebuffer" });
    const altered = await callRestore({
      data: {
        action: "execute",
        operationId: preparedOperation.operationId,
        confirmationToken: preparedOperation.confirmationToken,
        archiveBase64: modifiedBytes.toString("base64"),
        confirmed: true
      }
    }, operatorToken);
    assert.equal(altered.response.ok, false, "l’archive modifiée après prévalidation est refusée");
    assert.equal((await db.collection("people").get()).size, 0, "SEC : aucune écriture après une prévalidation falsifiée");

    // L — collision incompatible : refus avant toute écriture.
    const collisionId = "person-000";
    await db.doc(`people/${collisionId}`).set({ lastName: "Collision incompatible" });
    const collision = await callRestore({ data: { action: "preflight", archiveBase64: bytes.toString("base64") } }, operatorToken);
    assert.equal(collision.response.ok, false, "L : collision incompatible bloquée avant toute écriture");
    assert.equal((await db.doc(`people/${collisionId}`).get()).data().lastName, "Collision incompatible",
      "L : la donnée préexistante n’est pas modifiée par le refus");
    await db.doc(`people/${collisionId}`).delete();
    assert.equal((await db.collection("people").get()).size, 0, "F : destination redevenue vide");

    await page.locator("#importFile").setInputFiles(archivePath);
    await page.locator("#restorePreviewDialog").waitFor({ state: "visible" });
    assert.match(await page.locator("#restorePreviewContent").textContent(), /Prévalidation serveur/);
    await page.locator("#restoreConfirmCheck").check();
    await page.locator("#executeHistoricalRestoreBtn").click();
    await page.locator("#restorePreviewDialog").waitFor({ state: "hidden", timeout: 120000 });
    // K — interruption réelle : message d'interface + état serveur.
    const interruptedState = await page.locator("#historicalRestoreProgress").textContent();
    assert.match(interruptedState, /interrompue/i, `K : message d'interruption affiché → ${interruptedState}`);
    assert.match(interruptedState, /reprendre/i, `K : la reprise est annoncée → ${interruptedState}`);
    const interruptedSnapshot = (await db.collection("backupRestoreOperations").get()).docs
      .find(item => item.data().status === "interrupted");
    const interrupted = interruptedSnapshot?.data();
    assert.ok(interrupted, "K : opération serveur réellement marquée interrompue");
    assert.equal(interrupted.completedBatches, 1, "K : exactement un lot confirmé avant interruption");
    assert.equal(interrupted.emulatorInterruptionInjected, true, "K : interruption émulateur tracée");
    assert.equal((await db.doc("trees/tree-fiction").get()).exists, true, "le premier lot confirmé avant interruption est conservé");
    assert.equal((await db.doc("people/person-000").get()).exists, false, "aucun lot personne suivant n’a été écrit avant interruption");

    // K2 — une écriture ordinaire intercalée à la frontière d’interruption ne
    // peut être écrasée par la reprise : collision bloquée, valeur préservée.
    const ordinaryWriteRef = db.doc("people/person-ordinary-during-restore");
    await ordinaryWriteRef.set({ firstName: "Écriture ordinaire", lastName: "À préserver", treeId: null });
    const blockedResume = await callRestore({
      data: {
        action: "resume", operationId: interruptedSnapshot.id,
        archiveBase64: bytes.toString("base64")
      }
    }, operatorToken);
    assert.equal(blockedResume.response.ok, false, "K2 : la reprise refuse une destination modifiée par une écriture ordinaire");
    assert.match(JSON.stringify(blockedResume.payload), /Destination non vide/i, "K2 : refus explicite de collision");
    assert.deepEqual((await ordinaryWriteRef.get()).data(), {
      firstName: "Écriture ordinaire", lastName: "À préserver", treeId: null
    }, "K2 : aucune donnée écrite concurremment n’est remplacée");
    await ordinaryWriteRef.delete();

    await page.locator("#importFile").setInputFiles(archivePath);
    await page.locator("#restorePreviewDialog").waitFor({ state: "visible" });
    assert.match(await page.locator("#restorePreviewContent").textContent(), /Reprise|Prévalidation serveur/);
    await page.locator("#restoreConfirmCheck").check();
    await page.locator("#executeHistoricalRestoreBtn").click();
    await page.waitForFunction(() => /Restauration vérifiée/.test(document.querySelector("#historicalRestoreProgress")?.textContent || ""), null, { timeout: 180000 });

    // I — fonctionnalités de consultation après restauration. La modale est
    // réouverte après la synchronisation pour relever un compteur réellement frais.
    await page.locator("#restorePreviewDialog").evaluate(dialog => dialog.close());
    await page.locator("#dataDialog").evaluate(dialog => dialog.close());
    await page.waitForFunction(() => document.querySelector("#syncText")?.textContent === "Synchronisé", null, { timeout: 60000 });
    await openDataDialog();
    assert.equal(await page.locator("#dataPeopleCount").textContent(), "130", "I : consultation des personnes restaurées");
    assert.equal(await page.locator("#dataDocumentCount").textContent(), "3", "I : consultation des documents restaurés");
    assert.equal(await page.locator("#dataTaskCount").textContent(), "1", "I : consultation des tâches restaurées");
    await page.locator("#dataDialog").evaluate(dialog => dialog.close());

    const restored = await snapshotArchiveCollections();
    assert.equal(restored.people.length, source.people.length);
    assert.equal(restored.families.length, source.families.length);
    assert.equal(restored.genealogyFacts[0].id, source.factId);
    assert.equal(restored.genealogyFactRevisions[0].authorUid, "historical-author-fact");
    assert.equal(restored.genealogyFactRevisions[0].createdAt.toMillis(), timestamp.getTime());
    assert.equal(restored.genealogyEvents.find(event => event.id === "fact-event-v1").actorUid, "historical-author-fact");
    assert.deepEqual(restored.sourceDocuments[0].pages, source.sourceData.pages);

    // Conservation nominative de l'historique (identifiants, auteurs, dates,
    // attestations, liens legacy et signaux de réexamen).
    const restoredPerson = restored.people.find(item => item.id === "person-000");
    assert.deepEqual(restoredPerson.professionFactLinks,
      { "fact-profession-ada": "legacy-profession-without-id" }, "professionFactLinks conservé");
    assert.deepEqual(restoredPerson.professions[0].attestations,
      source.person.professions[0].attestations, "attestations historiques conservées");
    const restoredFact = restored.genealogyFacts.find(item => item.id === source.factId);
    assert.deepEqual(restoredFact.legacyOrigin, {
      kind: "people.professions",
      personId: "person-000",
      entryIndex: 0,
      entryFingerprint: "{\"label\":\"typographe\"}"
    }, "legacyOrigin conservé");
    assert.equal(restored.genealogyAssertions.find(item => item.id === source.assertionId)?.revisionId,
      source.assertionRevisionId, "révision d’affirmation conservée");
    assert.equal(restored.genealogyAssertionRevisions.find(item => item.id === source.assertionRevisionId)?.authorUid,
      "historical-author-assertion", "auteur de l’affirmation historique conservé");
    assert.equal(restored.genealogyProofs.find(item => item.id === source.proofId)?.factRevisionId,
      source.factRevisionId, "référence historique du justificatif conservée");
    assert.equal(restored.genealogyProofRevisions.find(item => item.id === source.proofRevisionId)?.authorUid,
      "historical-author-proof", "auteur du justificatif historique conservé");
    const restoredConclusionRevision = restored.conclusionRevisions
      .find(item => item.id === source.conclusionRevisionId);
    assert.equal(restoredConclusionRevision.status, "reexamination_required",
      "signal de réexamen de la conclusion conservé");
    assert.equal(restoredConclusionRevision.data.examinedProofRevisions[0].revisionId, source.proofRevisionId,
      "révision de justificatif citée par la conclusion conservée");
    assert.equal(
      restored.genealogyEvents.find(item => item.id === "conclusion-event-v1")?.actorUid,
      "historical-author-conclusion", "auteur de l’événement de conclusion conservé"
    );

    // H — comparaison intégrale, document par document et champ par champ.
    const { sameFirestoreValue } = await import("../../functions/src/restore-core.js");
    const mismatches = [];
    for (const [name, sourceRows] of Object.entries(sourceCollections)) {
      for (const row of sourceRows) {
        const snapshot = await db.doc(`${name}/${row.id}`).get();
        if (!snapshot.exists) { mismatches.push(`${name}/${row.id} absent de la destination`); continue; }
        const { id: _ignored, ...expected } = row;
        if (!sameFirestoreValue(snapshot.data(), expected)) mismatches.push(`${name}/${row.id} divergent`);
      }
      const size = (await db.collection(name).get()).size;
      if (size !== sourceRows.length) mismatches.push(`${name}: ${sourceRows.length} en source vs ${size} en destination`);
    }
    assert.deepEqual(mismatches, [], `H — comparaison intégrale : ${mismatches.join(" · ")}`);

    const { documentChunkId } = await import("../../js/backup-utils.js");
    for (const [documentId, version, expectedBytes] of [
      ["document-pdf", "pdf-v1", source.pdfBytes],
      ["document-original", "original-v1", source.originalBytes],
      ["document-preview", "preview-v1", source.previewBytes]
    ]) {
      const doc = (await db.doc(`documents/${documentId}`).get()).data();
      const parts = [];
      for (let index = 0; index < doc.chunkCount; index++) {
        const chunk = (await db.doc(`documentChunks/${documentChunkId(documentId, version, index)}`).get()).data();
        assert.equal(chunk.index, index);
        parts.push(Buffer.from(chunk.data));
      }
      const rebuilt = Buffer.concat(parts);
      assert.equal(rebuilt.length, expectedBytes.length);
      assert.equal(sha256(rebuilt), sha256(expectedBytes));
      assert.equal(doc.chunkVersion, version);
    }
    const operation = await db.collection("backupRestoreOperations").get();
    assert.ok(operation.docs.some(snapshot => snapshot.data().status === "succeeded"));
    assert.ok(servedLocally.includes(`/firebasejs/${FIREBASE_JS_VERSION}/firebase-app.js`),
      "le SDK Firebase doit être servi localement depuis la source officielle téléchargée");
    assert.deepEqual(blockedNetwork, [], `réseau hors émulateurs bloqué: ${blockedNetwork.join(", ")}`);
    assert.deepEqual(browserErrors, [], `erreurs navigateur: ${browserErrors.join(" | ")}`);
    console.log(JSON.stringify({
      result: "PASS",
      project: PROJECT_ID,
      archiveBytes: bytes.length,
      archiveBase64Bytes: Buffer.byteLength(bytes.toString("base64")),
      archiveSha256: archiveHash,
      manifestCounts: Object.fromEntries(Object.entries(manifest.collections).map(([name, rows]) => [name, rows.length])),
      destinationCountsBeforeClear: beforeCounts,
      restoredPeople: restored.people.length,
      restoredDocuments: restored.documents.length,
      restoredChunks: (await db.collection("documentChunks").get()).size,
      originalBytes: source.originalBytes.length,
      previewBytes: source.previewBytes.length,
      pdfBytes: source.pdfBytes.length,
      originalSha256: sha256(source.originalBytes),
      previewSha256: sha256(source.previewBytes),
      pdfSha256: sha256(source.pdfBytes),
      interruptionResume: "verified through UI and callable",
      archivePath
    }, null, 2));
  } finally {
    await browser.close();
    await new Promise(resolveClose => staticServer.close(resolveClose));
  }
}

try {
  await run();
} finally {
  await app.delete();
}
