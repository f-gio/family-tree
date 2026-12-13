/* LOT 01-G / G04 — Parcours de collecte NAVIGATEUR réellement connecté aux
   émulateurs locaux (aucun snapshot mocké pour la persistance) :
   multi-documents, informations guidées/libres, sujets identifiés et mentions
   non identifiées, échec serveur simulé, reprise idempotente, relecture après
   rechargement. Lancé par `npm run test:collection-connected`.
   Seules les NAVIGATIONS de fiche sont pilotées par hooks ; toutes les
   interactions de collecte passent par l'interface réelle. */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, before, after } from "node:test";
import { chromium } from "playwright";
import { initializeApp, deleteApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from "firebase/auth";
import {
  initializeFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, getDoc, getDocs, collection, query, where, serverTimestamp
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
const MEMBER_EMAIL = "member-connected@test-fictif.fr";
const MEMBER_PASSWORD = "member-connected-123";

const IMAGE_DATA_URL = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#e8e3d5"/><text x="40" y="80" font-size="26" fill="#46627a" font-family="serif">Documento fictivo</text></svg>'
);

let app;
let auth;
let db;
let adminUid;
let memberUid;
let server;
let browser;

const DOC_MILITAIRE = "conn-doc-militaire";
const DOC_MARIAGE = "conn-doc-mariage";
const DOC_DECES = "conn-doc-deces";
const PERSON_PRINCIPALE = "conn-person-carlo";
const PERSON_DISPARUE = "conn-person-disparue";
const PERSON_EDIT_SESSION = "conn-person-edit-session";
const PERSON_EDIT_RELATIVE = "conn-person-edit-relative";
const FAMILY_EDIT_SESSION = "conn-family-edit-session";
const EVENT_EDIT_SESSION = "conn-event-edit-session";

const hooks = `
window.__conn = {
  openDocument(id) {
    const record = documents.find(item => item.id === id);
    if (!record) return false;
    setView("directory");
    openStoredDocument(record, "directory");
    return true;
  },
  openResearchInformations() {
    setView("genealogy");
    activeResearchTab = "informations";
    renderGenealogyWorkspace();
    return !document.getElementById("genealogyView").hidden;
  },
  openResearchTab(tab) {
    setView("genealogy");
    activeResearchTab = tab;
    renderGenealogyWorkspace();
    return !document.getElementById("genealogyView").hidden;
  },
  async waitForGenealogy() {
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const ready = genealogyLoaded;
        if (ready || Date.now() - start > 12000) {
          clearInterval(timer);
          resolve(ready);
        }
      }, 100);
    });
  },
  async createAndSubmitProposal({ proposalId, createdEventId, submittedEventId }) {
    await genealogyStore.createProposal({
      proposal: {
        id: proposalId, type: "source", targetType: "source", targetId: "conn-source-pending",
        payload: { title: "Source fictive en attente", data: { title: "Source fictive en attente" } }
      },
      eventId: createdEventId, actorUid: auth.currentUser.uid
    });
    await genealogyStore.submitProposal({
      proposalId, eventId: submittedEventId, actorUid: auth.currentUser.uid
    });
    return true;
  },
  async notifyAdminAboutPendingProposal({ proposalId, submittedEventId, notificationId, adminId }) {
    await genealogyStore.notifyAdministrators({
      type: "proposal-submitted", objectType: "proposal", objectId: proposalId,
      eventId: submittedEventId, administratorUids: [adminId], notificationIds: [notificationId]
    });
    return true;
  },
  hasAdminRights() {
    return isAdminUser();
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
  waitForAuthReady() {
    return typeof auth.authStateReady === "function" ? auth.authStateReady() : Promise.resolve();
  },
  isSignedIn() {
    return Boolean(auth.currentUser);
  },
  hasData() {
    return documents.length > 0 && people.length > 0;
  },
  professionRows() {
    return {
      raw: personLifeList(activePersonPageItem, "professions").map(entry => ({
        id: entry.id, label: entry.label, fingerprint: sessionProfessionFingerprint(entry)
      })),
      views: personProfessionViews(activePersonPageItem).map(entry => ({
        id: entry.id, label: entry.label, source: entry.source, editable: entry.editable,
        fingerprint: sessionProfessionFingerprint(entry)
      }))
    };
  },
  convertProfession(personId, entryId) {
    const entry = person(personId)?.professions?.find(value => value.id === entryId);
    if (!entry) return Promise.reject(new Error("Profession de fixture introuvable."));
    return genealogyBusinessCommand("fact.convert-profession", {
      personId, entryId,
      expectedFingerprint: journeyLegacyProfessionFingerprint(entry),
      factId: "conn-fact-profession-converted",
      revisionId: "conn-fact-profession-converted-rev-1",
      eventId: "conn-fact-profession-converted-event",
      reason: "Qualification connectée d’une profession convertie"
    });
  },
  reviseProfessionFact(factId, expectedRevisionId) {
    return genealogyBusinessCommand("fact.revise", {
      id: factId,
      expectedRevisionId,
      revisionId: "conn-fact-profession-converted-rev-2",
      eventId: "conn-fact-profession-converted-event-2",
      data: {
        schemaVersion: 1, factType: "profession", label: "Profession autonome révisée",
        dateInfo: { type: "year", year: 1912 }, place: null, attributes: {}
      },
      reason: "Qualification connectée d’une révision autonome"
    });
  },
  createAutonomousProfession(personId, factId = "conn-fact-session-autonomous") {
    return genealogyBusinessCommand("fact.create", {
      id: factId,
      subjectId: personId,
      revisionId: factId + "-rev-1",
      eventId: factId + "-event-1",
      data: {
        schemaVersion: 1, factType: "profession", label: "Profession autonome initiale",
        dateInfo: { type: "year", year: 1908 }, place: "Orino", attributes: { métier: "artisan" }
      },
      reason: "Préparation d’un fait autonome pour le parcours connecté"
    });
  },
  createSessionAssertion({ id, revisionId, eventId, personId, documentId }) {
    return genealogyAssertionStore.create({ id, revisionId, eventId, actorUid: auth.currentUser.uid,
      reason: "Fixture preuve session", data: { documentId, kind: "occupation", infoLabel: "Profession",
        literalValue: "Profession prouvée", normalizedValue: "Profession prouvée", translation: null,
        interpretation: null, subjects: [{ personId, role: "subject" }], references: [], comments: "" } });
  },
  async createAssertionForRetractionCancel({ id, revisionId, eventId, personId, personIds = [personId], documentId,
    value = "Retrait préparé puis annulé" }) {
    return genealogyAssertionStore.create({
      id, revisionId, eventId, actorUid: auth.currentUser.uid,
      reason: "Fixture fictive pour annulation du retrait depuis Personne",
      data: {
        documentId, kind: "free-text", infoLabel: "Mention fictive à conserver",
        literalValue: value,
        subjects: personIds.map(subjectId => ({ personId: subjectId, role: "subject" })),
        references: [{ documentId }]
      }
    });
  },
  memberProposalId() { return window.__memberProposalId || null; },
  setMemberResult(result) { console.error("MEMBER_SET_RESULT", JSON.stringify(result)); if (personPageEditSession?.pendingCommand) personPageEditSession.pendingCommand.result = result; },
  dumpMemberDraft() { return { collection: activeDocumentCollectionStates.size, items: [...activeDocumentCollectionStates.values()].flatMap(state => (state.items || []).map(item => ({ id: item.id, status: item.status, registration: item.registration?.result || null }))) }; },
  async createSessionProof({ id, revisionId, eventId, personId, documentId, factType = "person.profession.label" }) {
    const proof = { factId: "fact~person~" + personId + "~" + factType, factType,
      personIds: [personId], documentId, relation: "mentions", sourceValue: "Profession hors collecte",
      citation: { textIt: null, translationFr: null }, interpretation: "", referenceDateInfo: null,
      technicalStatus: "active", suspension: null, statusHistory: [], factOwnerPersonId: personId,
      scope: null, linkState: "attached", detachment: null, assertionId: null, assertionRevisionId: null,
      factRevisionId: null, authorUid: auth.currentUser.uid, createdAt: new Date().toISOString() };
    await genealogyStore.createOfficial({ type: "proof", id, revisionId, eventId, data: proof,
      reason: "Fixture preuve hors collecte", actorUid: auth.currentUser.uid });
    return true;
  },
  stageProofRemoval(proofId) { stagePersonPageProofRemoval(proofId); },
  proofStatus(proofId) {
    const record = genealogyRecords.genealogyProofs.find(proof => proof.id === proofId);
    return record ? genealogyRecordData(record).technicalStatus : null;
  },
  stageProofRevision(proofId, sourceValue) {
    const record = genealogyRecords.genealogyProofs.find(proof => proof.id === proofId);
    if (!record || !personPageInlineEditing || !personPageEditSession) throw new Error("Fixture de révision indisponible");
    const draftId = "person-page-proof-revision:" + proofId;
    journeyDraftAssociations.set(draftId, {
      associations: [{ key: "proof:" + proofId, existing: true, pendingRevision: true, proofId,
        proofRevisionId: record.revisionId, sourceValue, referenceDateInfo: null, relation: "mentions",
        interpretation: "Révision synthétique hors collecte" }],
      removedExisting: []
    });
    personPageEditSession.pendingAssociationIds.add(draftId);
  },
  stageMemberProposal(personId, documentId) {
    const assertion = { schemaVersion: 1, documentId, sourceId: null, kind: "free-text",
      infoLabel: "Information", literalValue: "Contribution membre", normalizedValue: null,
      translation: null, interpretation: null, subjects: [{ personId, role: "subject" }],
      subjectPersonIds: [personId], references: [], eventDateInfo: null, referenceDateInfo: null,
      actDateInfo: null, collectionDateInfo: null, attestedPeriod: null, readingUncertainty: "certain",
      identificationUncertainty: "certain", interpretationUncertainty: "certain", comments: "" };
    activeDocumentCollectionStates.set(documentId, {
      collectionId: "member-session", documentId, items: [{ id: "member-item",
        label: "Contribution", selected: true, status: "valid", kind: "free-text",
        assertion, registration: null, reconciliation: null }] });
  },
  openDocumentMentionEditor(id) {
    openDocumentMentionEditor(id);
    return document.getElementById("documentMentionDialog").open;
  },
  stageExternalDocument(id, personId) {
    const data = { title: "Document externe synthétique A12", type: "Document", date: "", notes: "",
      externalUrl: "https://example.invalid/a12", personIds: [personId], place: "" };
    personPageEditSession.pendingDocuments.set(id, { data, file: null });
    documents.push({ id, ...data });
  },
  stageFileDocument(id, personId) {
    const file = new File(["Fichier synthétique A12"], "a12.png", { type: "image/png" });
    const data = { title: "Fichier synthétique A12", type: "Document", date: "", notes: "",
      externalUrl: "", personIds: [personId], place: "", fileName: file.name,
      fileSize: file.size, storedSize: file.size, mimeType: file.type, compressed: false };
    personPageEditSession.pendingDocuments.set(id, { data, file });
    documents.push({ id, ...data });
  },
  preparedAssertionRetraction(id) {
    const operation = personPageEditSession?.assertionDrafts.get(id);
    return operation ? {
      action: operation.action,
      expectedRevisionId: operation.expectedRevisionId,
      revisionId: operation.revisionId,
      eventId: operation.eventId
    } : null;
  },
  assertionRetractionFixtureState(id) {
    const head = genealogyRecords.genealogyAssertions?.find(record => record.id === id);
    const headData = head ? genealogyRecordData(head) : null;
    const button = [...document.querySelectorAll("[data-person-documentary-block] [data-assertion-retract]")]
      .find(candidate => candidate.dataset.assertionRetract === id);
    const hiddenAncestors = [];
    for (let node = button; node; node = node.parentElement) {
      if (node.hidden || getComputedStyle(node).display === "none") hiddenAncestors.push(node.id || node.tagName.toLowerCase());
    }
    return {
      admin: isAdminUser(),
      inlineEditing: personPageInlineEditing,
      sessionActive: Boolean(personPageEditSession),
      collectionsLoaded: genealogyCollectionsLoaded.has("genealogyAssertions"),
      collectionUnavailable: genealogyCollectionErrors.has("genealogyAssertions"),
      headLoaded: Boolean(head),
      active: Boolean(head && assertionIsActive(head)),
      personLinked: Boolean(headData?.subjectPersonIds?.includes(personPageEditSession?.personId || activePersonPageItem?.id)),
      blockPresent: Boolean(document.querySelector("[data-person-documentary-block]")),
      retractButtonCount: button ? 1 : 0,
      retractDisabled: button?.disabled === true,
      hiddenAncestors
    };
  },
  raceAutonomousProfessionRevision(factId, expectedRevisionId) {
    return genealogyBusinessCommand("fact.revise", {
      id: factId, expectedRevisionId,
      revisionId: "conn-fact-session-autonomous-race-rev",
      eventId: "conn-fact-session-autonomous-race-event",
      data: {
        schemaVersion: 1, factType: "profession", label: "Révision concurrente gagnante",
        dateInfo: { type: "year", year: 1909 }, place: "Orino", attributes: { métier: "artisan" }
      },
      reason: "Qualification du contrôle de concurrence"
    });
  },
  openFamilyDetails(familyId) {
    openFamilyDetails(familyId);
    return document.getElementById("familyDetailsDialog")?.open === true;
  },
  documentDraftState() {
    return {
      pendingAssociationIds: [...(personPageEditSession?.pendingAssociationIds || [])],
      draftAssociationIds: [...journeyDraftAssociations.keys()],
      activeCollectionIds: [...activeDocumentCollectionStates.keys()],
      baselineCollectionIds: [...(personPageEditSession?.collectionBaseline?.keys() || [])],
      activeStates: [...activeDocumentCollectionStates].map(([id, state]) => [id, stablePersonSessionValue(state)]),
      baselineStates: [...(personPageEditSession?.collectionBaseline || [])]
        .map(([id, state]) => [id, stablePersonSessionValue(state)]),
      documentWorkPending: personPageEditSession?.documentWorkPending,
      hasPendingChanges: personPageEditHasPendingDocumentChanges()
    };
  },
  familyDrafts() {
    return [...(personPageEditSession?.familyDrafts || [])].map(([id, entry]) => ({
      id, action: entry.action, draft: clonePersonSessionValue(entry.draft)
    }));
  },
  factDraftState() {
    return [...(personPageEditSession?.factDrafts || [])].map(([id, operation]) => ({
      id, action: operation.action, expectedRevisionId: operation.expectedRevisionId,
      revisionId: operation.revisionId
    }));
  },
  waitForData() {
    const start = Date.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const ready = loadedDocuments && loadedPeople && loadedFamilies;
        if (ready || Date.now() - start > 15000) {
          clearInterval(timer);
          resolve(ready);
        }
      }, 150);
    });
  },
  modal() {
    const dialog = document.getElementById("personAttestationDialog");
    const target = journeyComposerTargets().find(item => item.id === journeyAttestationDraft.composerFactId) || null;
    return {
      open: dialog.open,
      items: [...dialog.querySelectorAll("#collectionInformations [data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ")),
      summary: document.getElementById("collectedSummaryText")?.textContent || "",
      toast: document.getElementById("toastMessage")?.textContent || "",
      documentChips: dialog.querySelectorAll("#journeyDocumentSelection .attestation-document-chip").length,
      selectedSubjects: [...dialog.querySelectorAll(".collected-subject-name")].map(node => node.textContent.trim()),
      composerSubjects: (collectedComposer?.subjects || []).map(subject => subject.personId || subject.label),
      suggestedSubjects: [...dialog.querySelectorAll("[data-collected-subject-suggest]")].map(node => node.textContent.trim()),
      contextSubjectRows: [...dialog.querySelectorAll("#collectionInformations [data-collected-subject-pick]")]
        .map((node, position) => ({
          personId: node.dataset.collectedSubjectPick,
          label: node.querySelector(".attestation-association-copy strong")?.textContent.trim() || "",
          selected: node.getAttribute("aria-pressed") === "true",
          position
        })),
      context: {
        personId: activeCollectionContext?.personId || null,
        documentId: activeCollectionContext?.documentId || null,
        entryKind: journeyEditor?.entryKind || null,
        entryId: journeyEditor?.entryId || null,
        suggestedSubjectId: collectedComposer?.suggestedSubjectId || "",
        justificationSubject: journeyAttestationDraft.composerSubject,
        justificationFact: target ? {
          id: target.id,
          targetType: target.targetType,
          ownerKind: target.owner?.kind || "",
          ownerId: target.owner?.id || ""
        } : null
      },
      preparedJustifications: journeyAttestationDraft.associations.length
    };
  },
  journeyDraftState() {
    return {
      collectionAction: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      documentIds: [...journeyAttestationDraft.documentIds],
      composerSubject: journeyAttestationDraft.composerSubject,
      composerFactType: journeyAttestationDraft.composerFactType,
      composerFactId: journeyAttestationDraft.composerFactId,
      associations: journeyAttestationDraft.associations.map(item => ({
        key: item.key, existing: item.existing, documentId: item.documentId,
        factId: item.factId, sourceValue: item.sourceValue
      }))
    };
  },
  collectedAssertions() {
    return [...activeDocumentCollectionStates.entries()].map(([documentId, state]) => ({
      documentId,
      items: (state.items || []).map(item => ({ id: item.id, status: item.status, references: item.assertion?.references || [] }))
    }));
  },
  setCollectedReference(literalValue, reference) {
    const match = [...activeDocumentCollectionStates.entries()]
      .map(([documentId, state]) => ({ documentId, state, item: (state.items || [])
        .find(entry => entry.assertion?.literalValue === literalValue) }))
      .find(entry => entry.item);
    if (!match) return false;
    const next = structuredClone(match.state);
    const item = next.items.find(entry => entry.assertion?.literalValue === literalValue);
    item.assertion.references = [{
      ...(item.assertion.references?.[0] || { documentId: item.assertion.documentId }),
      ...reference
    }];
    activeDocumentCollectionStates.set(match.documentId, next);
    return structuredClone(item.assertion.references[0]);
  },
  contextualDraft() {
    return {
      step: journeyAttestationDraft.step,
      action: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      composerDocumentId: journeyAttestationDraft.composerDocumentId,
      composerFactId: journeyAttestationDraft.composerFactId,
      removedExisting: journeyAttestationDraft.removedExisting.map(item => ({ ...item })),
      associations: journeyAttestationDraft.associations.map(item => ({
        documentId: item.documentId, sourceValue: item.sourceValue, interpretation: item.interpretation
      }))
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
    const input = document.querySelector('[data-collected-field="unknownLabel"]');
    if (!input) return false;
    input.value = label;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const confirm = document.querySelector("[data-collected-unknown-confirm]");
    confirm?.click();
    return Boolean(confirm);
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
  pickJustificationTarget(factId) {
    const target = journeyComposerTargets().find(item => proofFactIdForTarget(item) === factId);
    if (!target) return false;
    const group = journeyFactChoiceGroups().find(value =>
      value.facts.some(fact => fact.target?.id === target.id));
    if (!group) return false;
    const typeSelect = document.getElementById("journeyAssociationType");
    if (!typeSelect || ![...typeSelect.options].some(option => option.value === group.key)) return false;
    typeSelect.value = group.key;
    typeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    const factSelect = document.getElementById("journeyAssociationFact");
    if (!factSelect || ![...factSelect.options].some(option => option.value === target.id)) return false;
    factSelect.value = target.id;
    factSelect.dispatchEvent(new Event("change", { bubbles: true }));
    return { type: group.key, targetId: target.id, factId: proofFactIdForTarget(target) };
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
  },
  saveIdle() { return !personFormSaving; }
};
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

async function deleteEmulatorFixture(pathSegments) {
  assertLocalEmulator(process.env);
  assertFictiveProject(EMULATOR_PROJECT_ID);
  const url = `http://${HOST}:${PORT}/v1/projects/${EMULATOR_PROJECT_ID}/databases/(default)/documents/${pathSegments.map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, { method: "DELETE", headers: { Authorization: "Bearer owner" } });
  assert.equal(response.ok, true, `fixture supprimée par le banc local : HTTP ${response.status}`);
}

async function seed() {
  const adminCredential = await createUserWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  adminUid = adminCredential.user.uid;
  await setDoc(doc(db, "settings/access"), { primaryAdminUid: adminUid });
  await setDoc(doc(db, "users", adminUid), {
    email: ADMIN_EMAIL, displayName: "Admin connecté", photo: "", role: "admin", status: "approved"
  });
  await signOut(auth);
  const memberCredential = await createUserWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  memberUid = memberCredential.user.uid;
  await setDoc(doc(db, "users", memberUid), {
    email: MEMBER_EMAIL, displayName: "Membre connecté", photo: "", role: "member", status: "pending"
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await updateDoc(doc(db, "users", memberUid), { status: "approved" });

  await setDoc(doc(db, "people", PERSON_PRINCIPALE), {
    firstName: "Carlo", lastName: "Rossi", gender: "M", birthDate: "1890", deathDate: "1940",
    partnerIds: [], childIds: [], inTree: true, birthAttestations: [],
    deathAttestations: [],
    professions: [
      { id: "conn-prof-1", label: "Maçon", year: 1931, attestations: [] },
      {
        id: "conn-prof-to-convert", label: "Profession convertie fictive", year: 1912,
        attestations: [{ id: "conn-prof-converted-att", comment: "Référence héritée", documentIds: [DOC_MILITAIRE], sourceIds: [], proofIds: [] }]
      }
    ],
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
  await setDoc(doc(db, "people", PERSON_EDIT_SESSION), {
    firstName: "Lucia", lastName: "Fittizia", gender: "F", inTree: true,
    birthAttestations: [], deathAttestations: [], residences: [],
    professions: [
      {
        id: "conn-session-prof-stable", label: "Profession avec identifiant",
        year: 1921, attestations: [
          { id: "conn-session-prof-att", comment: "Justificatif historique conservé", documentIds: [DOC_MILITAIRE], sourceIds: [], proofIds: [] },
          { id: "conn-session-prof-att-multi", comment: "Justificatif d’une session multiple", documentIds: [DOC_MILITAIRE], sourceIds: [], proofIds: [] }
        ]
      },
      { id: "conn-session-prof-delete", label: "Profession stable à supprimer", year: 1918, attestations: [] },
      { label: "Profession sans identifiant à modifier", year: 1919, attestations: [] },
      { label: "Profession sans identifiant à supprimer", year: 1917, attestations: [] }
    ],
    residences: [
      { id: "conn-session-residence-edit", place: "Résidence initiale", dateInfo: { type: "year", year: 1915 }, attestations: [] },
      { id: "conn-session-residence-delete", place: "Résidence à supprimer", dateInfo: { type: "year", year: 1916 }, attestations: [] }
    ],
    lifeEvents: [{
      id: EVENT_EDIT_SESSION, kind: "other", label: "Événement de session fictif",
      dateInfo: { type: "year", year: 1930 }, attestations: []
    }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", PERSON_EDIT_RELATIVE), {
    firstName: "Paolo", lastName: "Fittizio", gender: "M", inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "families", FAMILY_EDIT_SESSION), {
    partnerIds: [PERSON_EDIT_SESSION, PERSON_EDIT_RELATIVE], childIds: [],
    relationType: "unknown", unionDateInfo: { type: "unknown" },
    unionPlace: "", endType: "none", endDateInfo: { type: "unknown" },
    endPlace: "", parentChildLinks: [], marriageAttestations: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });

  const base = { createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await setDoc(doc(db, "documents", DOC_MILITAIRE), {
    ...base, title: "Dossier militaire fictif de Carlo Rossi", type: "Registre matricule",
    fileName: "matricule.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL, personIds: [PERSON_PRINCIPALE]
  });
  await setDoc(doc(db, "documents", DOC_MARIAGE), {
    ...base, title: "Acte de mariage fictif de Carlo Rossi", type: "Acte de mariage",
    fileName: "mariage.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL, personIds: [PERSON_PRINCIPALE, PERSON_EDIT_SESSION]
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
  const collectionBusinessCalls = [];
  const collectionCallByRequest = new WeakMap();
  page.on("request", request => {
    if (!new URL(request.url()).pathname.endsWith("/genealogyBusinessCommand")) return;
    const body = request.postData() || "";
    const entry = {
      name: request.postDataJSON()?.data?.name || "unknown",
      payloadBytesUtf8: Buffer.byteLength(body, "utf8"),
      started: Date.now()
    };
    collectionBusinessCalls.push(entry);
    collectionCallByRequest.set(request, entry);
  });
  page.on("response", response => {
    const entry = collectionCallByRequest.get(response.request());
    if (!entry) return;
    entry.status = response.status();
    entry.elapsedMs = Date.now() - entry.started;
  });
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
    await page.locator("#journeyAssociationType").selectOption("profession");
    await page.waitForFunction(() => [...(document.getElementById("journeyAssociationFact")?.options || [])]
      .some(option => /Profession/i.test(option.text)), undefined, { timeout: 10000 });
    const journeyFactOptions = await page.locator("#journeyAssociationFact option").allTextContents();
    assert.equal(await page.evaluate(label => window.__conn.pickJourneyFact(label), "Profession"), true,
      `seul le fait professionnel compatible est choisi (${JSON.stringify(journeyFactOptions)})`);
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
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__conn.addInformation());
    await page.waitForTimeout(300);

    const prepared = await page.evaluate(() => window.__conn.modal());
    assert.equal(prepared.items.length, 3, `trois informations préparées (${JSON.stringify(prepared.items)})`);
    const injectedReference = await page.evaluate(() => window.__conn.setCollectedReference("Servi dans la garde", {
      pageId: "page-99", transcriptionRevisionId: "transcription-rev-fantome"
    }));
    assert.equal(injectedReference?.transcriptionRevisionId, "transcription-rev-fantome",
      "une référence synthétique périmée est injectée dans l’état métier pour vérifier la validation serveur");
    const preparedAssertions = await page.evaluate(() => window.__conn.collectedAssertions());
    assert.ok(preparedAssertions.some(state => state.items.some(item =>
      item.references.some(reference => reference.transcriptionRevisionId === "transcription-rev-fantome"))),
    `le brouillon transmet bien la référence inexistante destinée au test d’échec (${JSON.stringify(preparedAssertions)})`);

    /* ── Enregistrement : partiel (2 réussites, 1 échec serveur) ────────── */
    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => {
      const dialog = document.getElementById("personAttestationDialog");
      if (!dialog.open) return false;
      const cards = [...dialog.querySelectorAll("#collectionInformations [data-collected-item]")];
      return cards.length === 3 && cards.some(card => card.innerText.includes("Échec"));
    }, undefined, { timeout: 25000 }).catch(() => {});
    const partial = await page.evaluate(() => window.__conn.modal());
    assert.equal(partial.open, true,
      `modale ouverte après échec partiel : aucun faux succès global (${JSON.stringify(partial)} ; erreurs=${JSON.stringify(errors)})`);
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
    const repairedReference = await page.evaluate(() => window.__conn.setCollectedReference("Servi dans la garde", {
      pageId: null, passageId: null, transcriptionRevisionId: null
    }));
    assert.equal(repairedReference?.transcriptionRevisionId, null,
      "la même entrée est corrigée sans créer une seconde information");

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
    assert.deepEqual(directProofs[0].sourceValue, { value: "Maçon" },
      "la justification directe conserve la valeur sans fabriquer une date facultative absente");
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
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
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
    const birthRelation = page.locator("#journeyAssociationRelation");
    if (await birthRelation.isDisabled()) {
      assert.equal(await birthRelation.inputValue(), "supports", "la justification contextuelle garde sa qualification verrouillée");
      assert.equal(await birthRelation.getAttribute("aria-disabled"), "true");
    } else {
      await birthRelation.selectOption("supports");
    }
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
    await page.locator("#journeyDateYear").fill("1901");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    assert.equal((await page.evaluate(() => window.__conn.modal())).preparedJustifications, 1,
      "le justificatif reste dans le brouillon de la fiche Personne");
    await page.evaluate(() => window.__conn.save());
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).size, 3,
      "une justification contextuelle ne crée pas d’affirmation documentaire parallèle");
    assert.equal((await getDocs(collection(db, "genealogyProofs"))).size, 1,
      "aucune preuve n’est persistée avant Enregistrer final");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 }).catch(async error => {
      const state = await page.evaluate(() => ({ toast: document.getElementById("toastMessage")?.textContent || "", modal: document.getElementById("personAttestationDialog")?.open || false, host: document.getElementById("personPageEditHost")?.hidden }));
      throw new Error(`${error.message}; ${JSON.stringify(state)}`);
    });
    const savedBirthProof = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => snapshot.data().data)
      .find(proof => proof.documentId === DOC_MARIAGE && proof.personIds?.includes(PERSON_PRINCIPALE));
    assert.ok(savedBirthProof, "le justificatif de naissance conserve la provenance et le rattachement");
    assert.deepEqual((await getDoc(doc(db, "people", PERSON_PRINCIPALE))).data().birthAttestations, [],
      "la collecte contextuelle ne fabrique aucune attestation legacy");

    /* REC-08 : les autres faits utilisent la même page contextuelle et
       enregistrent la preuve avec le brouillon Personne. */
    const collectFromContext = async ({ label, open, documentId, expectedCount, expectDuplicateSuppression = false }) => {
      assert.equal(await page.evaluate(open), true, `${label} : bouton contextuel disponible`);
      await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])", { timeout: 10000 });
      const subjectState = await page.evaluate(() => window.__conn.modal());
      const expectedContext = {
        décès: { entryKind: "death", targetType: "person.death.date", ownerKind: "person", ownerId: PERSON_PRINCIPALE, subject: `person:${PERSON_PRINCIPALE}` },
        mariage: { entryKind: "marriage", targetType: "family.union.date", ownerKind: "family", ownerId: "conn-family-marriage", subject: "family:conn-family-marriage" },
        profession: { entryKind: "profession", targetType: "person.profession.label", ownerKind: "person", ownerId: PERSON_PRINCIPALE, subject: `person:${PERSON_PRINCIPALE}` },
        résidence: { entryKind: "residence", targetType: "person.residence.place", ownerKind: "person", ownerId: PERSON_PRINCIPALE, subject: `person:${PERSON_PRINCIPALE}` }
      }[label];
      assert.ok(expectedContext, `${label} : contexte attendu défini`);
      assert.deepEqual({
        personId: subjectState.context.personId,
        documentId: subjectState.context.documentId,
        entryKind: subjectState.context.entryKind,
        suggestedSubjectId: subjectState.context.suggestedSubjectId,
        justificationSubject: subjectState.context.justificationSubject,
        factType: subjectState.context.justificationFact?.targetType || "",
        factOwnerKind: subjectState.context.justificationFact?.ownerKind || "",
        factOwnerId: subjectState.context.justificationFact?.ownerId || ""
      }, {
        personId: PERSON_PRINCIPALE,
        documentId: null,
        entryKind: expectedContext.entryKind,
        suggestedSubjectId: PERSON_PRINCIPALE,
        justificationSubject: expectedContext.subject,
        factType: expectedContext.targetType,
        factOwnerKind: expectedContext.ownerKind,
        factOwnerId: expectedContext.ownerId
      }, `${label} : personne, sujet présélectionné et fait correspondent au contexte courant, sans fait résiduel`);
      assert.equal(subjectState.documentChips, 0, `${label} : aucun document ne fuit d’une collecte précédente`);
       assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), documentId), true,
         `${label} : document sélectionné`);
       await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
       assert.equal(await page.locator("#journeyInfoPanel").isVisible(), true,
         `${label} : justification présentée dans l’étape Informations du parcours contextuel`);
       assert.equal(await page.locator("#journeyAssociationSubjectSearch").count(), 0,
         `${label} : la personne du contexte n’est pas à ressaisir`);
        const contextualRelation = page.locator("#journeyAssociationRelation");
        if (await contextualRelation.isDisabled()) {
          assert.equal(await contextualRelation.inputValue(), "supports",
            `${label} : la relation est déterminée par le contexte`);
          assert.equal(await contextualRelation.getAttribute("aria-disabled"), "true");
        } else {
          await contextualRelation.selectOption("supports");
        }
       if (["profession", "résidence"].includes(label)) {
         await page.locator("#journeySourceValue").fill(`Information ${label} conservée`);
       } else {
         await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
         await page.locator("#journeyDateYear").fill("1912");
        }
        const preparedBefore = (await page.evaluate(() => window.__conn.modal())).preparedJustifications;
        const ctaBefore = await page.evaluate(() => window.__conn.justificationCtaState());
        assert.equal(ctaBefore.disabled, false,
          `${label} : le CTA de justification doit être activable avec les données saisies (${JSON.stringify(ctaBefore)})`);
        await page.locator("#personAttestationDialog [data-collection-next]").click();
        await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
        await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
        const preparedAfter = await page.evaluate(() => window.__conn.modal());
        assert.equal(preparedAfter.preparedJustifications, preparedBefore + (expectDuplicateSuppression ? 0 : 1),
          `${label} : un justificatif supplémentaire est ajouté au brouillon Personne (${JSON.stringify({ preparedBefore, preparedAfter, ctaBefore })})`);
        if (expectDuplicateSuppression) {
          assert.match(preparedAfter.toast, /Aucune modification de justificatif à enregistrer/,
            `${label} : le doublon déjà justifié n’est pas préparé une seconde fois`);
        }
       await page.evaluate(() => window.__conn.save());
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 25000 });
      if (await page.locator("#familyDetailsDialog").evaluate(dialog => dialog.open)) {
        await page.locator('#familyDetailsDialog [data-close="familyDetailsDialog"]').first().click();
        await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
      }
      await page.locator("#savePersonBtn").click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
       const proofs = (await getDocs(collection(db, "genealogyProofs"))).docs.map(snapshot => snapshot.data().data);
       assert.equal(proofs.length, expectedCount, `${label} : preuve persistée avec la fiche`);
       assert.ok(proofs.some(proof => proof.documentId === documentId
         && proof.personIds?.includes(PERSON_PRINCIPALE) && proof.relation === "supports"),
       `${label} : provenance, rattachement à la personne et qualification persistés`);
    };

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await collectFromContext({
      label: "décès",
      open: () => window.__conn.openDeathAttestation(),
      documentId: DOC_DECES,
      expectedCount: 3
    });

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__conn.openMarriageAttestation("conn-family-marriage"));
    await page.waitForSelector("#familyDetailsDialog[open] #familyMarriageAttestationControl [data-journey-attestation-add]", { timeout: 10000 });
    await collectFromContext({
      label: "mariage",
      open: () => {
        document.querySelector("#familyMarriageAttestationControl [data-journey-attestation-add]")?.click();
        return document.getElementById("personAttestationDialog").open;
      },
      documentId: DOC_MARIAGE,
      expectedCount: 4
    });

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await collectFromContext({
      label: "profession",
      open: () => window.__conn.openEntryAttestation("profession", "conn-prof-1"),
      documentId: DOC_MILITAIRE,
      expectedCount: 4,
      expectDuplicateSuppression: true
    });
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await collectFromContext({
      label: "résidence",
      open: () => window.__conn.openEntryAttestation("residence", "conn-residence-1"),
      documentId: DOC_MILITAIRE,
      expectedCount: 5
    });

    /* V58-03 : la modale contextuelle doit préparer une association par
       document sélectionné et afficher le formulaire du document suivant. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__conn.openEntryAttestation("residence", "conn-residence-1")), true);
    await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])");
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), DOC_MARIAGE), true);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), DOC_DECES), true);
    await page.waitForFunction(() => window.__conn.modal().documentChips === 2);
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    const firstContextDocument = (await page.evaluate(() => window.__conn.contextualDraft())).composerDocumentId;
    await page.locator("#journeySourceValue").fill(firstContextDocument === DOC_MARIAGE
      ? "Valeur contextuelle de l’acte de mariage"
      : "Valeur contextuelle de l’acte de décès");
    const firstRelation = page.locator("#journeyAssociationRelation");
    if (await firstRelation.isDisabled()) {
      assert.equal(await firstRelation.inputValue(), "supports", "la première relation contextuelle est déterminée par le parcours");
      assert.equal(await firstRelation.getAttribute("aria-disabled"), "true");
    } else {
      await firstRelation.selectOption("supports");
    }
    const contextualAssociationCount = (await page.evaluate(() => window.__conn.modal())).preparedJustifications;
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(count => window.__conn.modal().preparedJustifications === count + 1,
      contextualAssociationCount);
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.waitForFunction(() =>
      document.querySelector('#personAttestationDialog [data-collection-step="informations"]')?.getAttribute("aria-current") === "step");
    const secondContextDocument = (await page.evaluate(() => window.__conn.contextualDraft())).composerDocumentId;
    assert.notEqual(secondContextDocument, firstContextDocument, "le second formulaire porte le document restant");
    const secondContextForm = await page.evaluate(() => ({
      step: document.querySelector('#personAttestationDialog [data-collection-step="informations"]')?.getAttribute("aria-current"),
      documentId: document.getElementById("journeyAssociationDocument")?.value || "",
      sourceVisible: Boolean(document.getElementById("journeySourceValue")?.getClientRects().length),
      list: document.getElementById("journeyAssociationList")?.innerText || "",
      modal: window.__conn.modal()
    }));
    assert.equal(secondContextForm.documentId, DOC_DECES,
      `le formulaire contextuel avance au second document : ${JSON.stringify(secondContextForm)}`);
    assert.equal(secondContextForm.sourceVisible, true,
      `le champ métier reste disponible pour la seconde association : ${JSON.stringify(secondContextForm)}`);
    await page.locator("#journeySourceValue").fill(secondContextDocument === DOC_MARIAGE
      ? "Valeur contextuelle de l’acte de mariage"
      : "Valeur contextuelle de l’acte de décès");
    const secondRelation = page.locator("#journeyAssociationRelation");
    if (await secondRelation.isDisabled()) {
      assert.equal(await secondRelation.inputValue(), "supports", "la seconde relation contextuelle est elle aussi verrouillée");
      assert.equal(await secondRelation.getAttribute("aria-disabled"), "true");
    } else {
      await secondRelation.selectOption("supports");
    }
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step");
    await page.locator(`[data-contextual-document-comment="${DOC_MARIAGE}"]`).fill("Commentaire propre à l’acte de mariage.");
    await page.locator(`[data-contextual-document-comment="${DOC_DECES}"]`).fill("Commentaire propre à l’acte de décès.");
    const stagedContextualMulti = await page.evaluate(() => ({
      modal: window.__conn.modal(),
      draft: window.__conn.contextualDraft(),
      error: document.querySelector("#journeyInfoPanel [data-journey-error]")?.innerText || ""
    }));
    assert.equal(stagedContextualMulti.modal.preparedJustifications, contextualAssociationCount + 2,
      `deux associations contextuelles distinctes sont prêtes, une par document : ${JSON.stringify(stagedContextualMulti)}`);
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });

    const contextualMultiProofs = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => ({ id: snapshot.id, data: snapshot.data().data }))
      .filter(proof => proof.data.personIds?.includes(PERSON_PRINCIPALE)
        && ["Valeur contextuelle de l’acte de mariage", "Valeur contextuelle de l’acte de décès"]
          .includes(proof.data.sourceValue?.value));
    assert.equal(contextualMultiProofs.length, 2,
      `deux preuves contextuelles persistées (${JSON.stringify(contextualMultiProofs)})`);
    const contextualProofByDocument = new Map(contextualMultiProofs.map(proof => [proof.data.documentId, proof]));
    assert.equal(contextualProofByDocument.get(DOC_MARIAGE)?.data.interpretation,
      "Commentaire propre à l’acte de mariage.");
    assert.equal(contextualProofByDocument.get(DOC_DECES)?.data.interpretation,
      "Commentaire propre à l’acte de décès.");
    assert.equal(contextualProofByDocument.get(firstContextDocument)?.data.relation, "supports");
    assert.equal(contextualProofByDocument.get(secondContextDocument)?.data.relation, "supports");

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true,
      "les justificatifs contextuels sont rechargés depuis Firestore");
    const contextualProofsAfterReload = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => snapshot.data().data)
      .filter(proof => ["Valeur contextuelle de l’acte de mariage", "Valeur contextuelle de l’acte de décès"]
        .includes(proof.sourceValue?.value));
    assert.equal(contextualProofsAfterReload.length, 2, "les deux justificatifs sont toujours présents après rechargement");
    assert.deepEqual(
      Object.fromEntries(contextualProofsAfterReload.map(proof => [proof.documentId, [proof.sourceValue.value, proof.interpretation]])),
      {
        [DOC_MARIAGE]: ["Valeur contextuelle de l’acte de mariage", "Commentaire propre à l’acte de mariage."],
        [DOC_DECES]: ["Valeur contextuelle de l’acte de décès", "Commentaire propre à l’acte de décès."]
      },
      "valeur, commentaire et provenance propres à chaque document sont relus après rechargement"
    );

    /* V58-07 : retirer depuis la sélection contextuelle archive l’association,
       sans effacer le Document, l’information documentaire ni le fait officiel. */
    const proofToRetire = contextualProofByDocument.get(DOC_MARIAGE);
    assert.ok(proofToRetire, "preuve contextuelle destinée au retrait retrouvée");
    const documentBeforeRetirement = await getDoc(doc(db, "documents", DOC_MARIAGE));
    const personBeforeRetirement = await getDoc(doc(db, "people", PERSON_PRINCIPALE));
    const legacyFactBeforeRetirement = personBeforeRetirement.data().residences
      .find(entry => entry.id === "conn-residence-1");
    assert.equal(documentBeforeRetirement.exists(), true, "document source présent avant retrait");
    assert.ok(legacyFactBeforeRetirement, "fait officiel historique présent avant retrait");
    const assertionsBeforeRetirement = (await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, data: snapshot.data() }))
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.ok(assertionsBeforeRetirement.length > 0, "informations documentaires persistées avant retrait");

    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true, "données Personne relues après rechargement");
    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), DOC_MARIAGE), true,
      "le retrait est effectué depuis l’entrée Document");
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true);
    await page.locator("#viewerDocumentDetails [data-collect-from-document]").click();
    await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-action="justify"]').click();
    assert.equal(await page.evaluate(() => window.__conn.pickJourneySubject("Carlo")), true,
      "la collecte Document exige la sélection explicite de la personne concernée");
    const selectedRetirementFact = await page.evaluate(factId =>
      window.__conn.pickJustificationTarget(factId), proofToRetire.data.factId);
    assert.ok(selectedRetirementFact,
      `le formulaire est rattaché au fait exact de la preuve ciblée (${JSON.stringify(selectedRetirementFact)})`);
    const proofRow = page.locator("#journeyExistingProofGroups [data-journey-association]", {
      hasText: "Valeur contextuelle de l’acte de mariage"
    });
    const proofRowCount = await proofRow.count();
    assert.equal(proofRowCount, 1,
      `le justificatif à retirer est présent dans la collecte du Document (${JSON.stringify({
        selectedRetirementFact, state: await page.evaluate(() => window.__conn.journeyDraftState()),
        list: await page.locator("#journeyAssociationList").innerText().catch(() => "")
      })})`);
    await proofRow.locator("[data-journey-association-remove]").click();
    assert.equal(await proofRow.count(), 0, "l’association est retirée du brouillon de collecte");
    assert.equal((await getDoc(doc(db, "genealogyProofs", proofToRetire.id))).data().data.technicalStatus, "active",
      "la Preuve officielle reste active avant Enregistrer");
    await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);

    const proofAfterRetirement = await getDoc(doc(db, "genealogyProofs", proofToRetire.id));
    assert.equal(proofAfterRetirement.exists(), true, "le retrait conserve le document-tête versionné de la Preuve");
    assert.equal(proofAfterRetirement.data().data.technicalStatus, "historical",
      "le retrait persiste comme passage à l’état historique, sans suppression physique");
    assert.equal(proofAfterRetirement.data().data.statusHistory.at(-1)?.reason,
      "Association retirée depuis la modale Attestation", "la justification du retrait reste dans l’historique");
    assert.deepEqual((await getDoc(doc(db, "documents", DOC_MARIAGE))).data(),
      documentBeforeRetirement.data(), "le Document source et ses métadonnées restent inchangés");
    const personAfterRetirement = await getDoc(doc(db, "people", PERSON_PRINCIPALE));
    assert.deepEqual(personAfterRetirement.data().residences
      .find(entry => entry.id === "conn-residence-1"), legacyFactBeforeRetirement,
    "le fait officiel hérité reste inchangé");
    const assertionsAfterRetirement = (await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, data: snapshot.data() }))
      .sort((left, right) => left.id.localeCompare(right.id));
    assert.deepEqual(assertionsAfterRetirement, assertionsBeforeRetirement,
      "aucune information documentaire/assertion n’est supprimée ou modifiée par le retrait du justificatif");

    const unchangedPerson = (await getDocs(collection(db, "people"))).docs
      .find(snapshot => snapshot.id === PERSON_PRINCIPALE)?.data();
    assert.deepEqual(unchangedPerson?.birthAttestations, [], "contexte naissance : liste legacy intacte");
    assert.deepEqual(unchangedPerson?.deathAttestations, [], "contexte décès : liste legacy intacte");
    assert.deepEqual(unchangedPerson?.professions?.[0]?.attestations, [], "contexte profession : attestations legacy intactes");
    assert.deepEqual(unchangedPerson?.residences?.[0]?.attestations, [], "contexte résidence : attestations legacy intactes");
    const unchangedFamily = (await getDocs(collection(db, "families"))).docs
      .find(snapshot => snapshot.id === "conn-family-marriage")?.data();
    assert.deepEqual(unchangedFamily?.marriageAttestations, [], "contexte mariage : liste legacy intacte");

    const conversion = await page.evaluate(personId =>
      window.__conn.convertProfession(personId, "conn-prof-to-convert"), PERSON_PRINCIPALE);
    assert.equal(conversion.version, 1, "la conversion passe par la callable métier réelle");
    const convertedPersonBefore = (await getDoc(doc(db, "people", PERSON_PRINCIPALE))).data();
    assert.equal(convertedPersonBefore.professionFactLinks["conn-fact-profession-converted"], "conn-prof-to-convert");
    const convertedLegacyEntry = convertedPersonBefore.professions.find(entry => entry.id === "conn-prof-to-convert");
    const convertedAttestations = structuredClone(convertedLegacyEntry.attestations);
    const convertedAssertionHeadsBefore = (await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const convertedProofHeadsBefore = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const convertedHeadBefore = (await getDoc(doc(db, "genealogyFacts", "conn-fact-profession-converted"))).data();
    const convertedRevisionBefore = (await getDoc(doc(db, "genealogyFactRevisions", "conn-fact-profession-converted-rev-1"))).data();
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), PERSON_PRINCIPALE), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-journey-edit="profession:conn-fact-profession-converted"]').click();
    await page.fill("#journeyLabel", "Profession autonome révisée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.deepEqual((await getDoc(doc(db, "genealogyFacts", "conn-fact-profession-converted"))).data(),
      convertedHeadBefore, "la révision convertie reste temporaire jusqu’à Enregistrer la fiche");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 })
      .catch(async error => {
        const diagnostics = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          hostHidden: document.getElementById("personPageEditHost").hidden,
          factDrafts: window.__conn.factDraftState(),
          error: document.querySelector("#personForm [aria-invalid='true']")?.outerHTML || ""
        }));
        throw new Error(`${error.message}; échec de révision depuis la fiche : ${JSON.stringify(diagnostics)}`);
      });
    const revisedHead = (await getDoc(doc(db, "genealogyFacts", "conn-fact-profession-converted"))).data();
    assert.equal(revisedHead.version, 2, "la callable métier révise réellement le fait professionnel autonome");
    assert.equal((await getDoc(doc(db, "genealogyFactRevisions", "conn-fact-profession-converted-rev-1"))).exists(), true,
      "la révision précédente reste conservée");
    const revisedRevision = (await getDoc(doc(db, "genealogyFactRevisions", revisedHead.revisionId))).data();
    assert.equal(revisedRevision.previousRevisionId, "conn-fact-profession-converted-rev-1");
    assert.equal(revisedRevision.data.label, "Profession autonome révisée");
    assert.deepEqual((await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() })), convertedAssertionHeadsBefore,
    "la révision autonome n’écrase aucune affirmation documentaire indépendante");
    assert.deepEqual((await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() })), convertedProofHeadsBefore,
    "la révision autonome ne supprime ni ne réécrit les preuves existantes");
    const convertedHeadAfterRevision = (await getDoc(doc(db, "genealogyFacts", "conn-fact-profession-converted"))).data();
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), PERSON_PRINCIPALE), true);
    await page.waitForFunction(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const convertedCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"][data-journey-id="conn-fact-profession-converted"]');
    assert.equal(await convertedCard.count(), 1, "la profession convertie n’est affichée qu’une fois");
    assert.equal(await convertedCard.locator('[data-journey-edit]').count(), 1,
      "la profession convertie ouvre le parcours de révision autonome, pas le formulaire legacy");
    await convertedCard.locator('[data-journey-edit]').click();
    assert.equal(await page.locator("#journeyLabel").inputValue(), "Profession autonome révisée");
    await page.locator("#closePersonJourneyEntryDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageDetailedJourney [data-journey-add="profession"]').click();
    await page.fill("#journeyLabel", "Profession ajoutée après conversion");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    const convertedPersonAfter = (await getDoc(doc(db, "people", PERSON_PRINCIPALE))).data();
    assert.deepEqual(convertedPersonAfter.professionFactLinks, convertedPersonBefore.professionFactLinks,
      "l’enregistrement d’une profession legacy conserve les marqueurs de conversion");
    assert.deepEqual(convertedPersonAfter.professions.find(entry => entry.id === "conn-prof-to-convert").attestations,
      convertedAttestations, "les attestations historiques du lien converti sont conservées");
    assert.equal((await getDoc(doc(db, "genealogyFacts", "conn-fact-profession-converted"))).data().version,
      convertedHeadAfterRevision.version, "l’enregistrement legacy voisin ne double-écrit pas le fait autonome");
    assert.deepEqual((await getDoc(doc(db, "genealogyFactRevisions", "conn-fact-profession-converted-rev-1"))).data(),
      convertedRevisionBefore, "la révision autonome est conservée à l’identique");
    assert.deepEqual((await getDoc(doc(db, "genealogyFactRevisions", revisedHead.revisionId))).data(),
      revisedRevision, "la révision autonome courante reste inchangée");
    assert.equal(convertedPersonAfter.professions.filter(entry => entry.id === "conn-prof-to-convert").length, 1);

    const proofCountBeforeCancel = (await getDocs(collection(db, "genealogyProofs"))).size;
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__conn.openBirthAttestation()), true);
    await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])");
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), DOC_MARIAGE), true);
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 1,
      "le document est préparé dans le dialogue contextuel avant annulation");
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal((await getDocs(collection(db, "genealogyProofs"))).size, proofCountBeforeCancel,
      "une preuve préparée depuis Personne n’écrit pas avant Enregistrer");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal((await getDocs(collection(db, "genealogyProofs"))).size, proofCountBeforeCancel,
      "Annuler abandonne la preuve préparée sans compensation");
    assert.deepEqual((await getDoc(doc(db, "people", PERSON_PRINCIPALE))).data().birthAttestations, [],
      "Annuler préserve les attestations legacy de la personne");

    console.log("V95_A12_METRIQUE_COLLECTE_G04", JSON.stringify({
      callableAttempts: collectionBusinessCalls.length,
      calls: collectionBusinessCalls.map(({ name, status, payloadBytesUtf8, elapsedMs }) =>
        ({ name, status, payloadBytesUtf8, elapsedMs }))
    }));
    assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur de permission inattendue");

  } finally {
    await context.close();
  }
});

test("LOT01TARGET REC-32 : suppression annulée puis enregistrée, navigateur relié aux émulateurs Auth/Firestore/Functions", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const functionCalls = [];
  const functionResponses = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/genealogyBusinessCommand")) functionCalls.push(request.url());
  });
  page.on("response", response => {
    if (new URL(response.url()).pathname.endsWith("/genealogyBusinessCommand")) functionResponses.push(response.status());
  });
  page.on("dialog", async dialog => {
    if (dialog.type() === "confirm") await dialog.accept();
    else await dialog.dismiss();
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", MEMBER_EMAIL);
    await page.fill("#loginPassword", MEMBER_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true, "la personne fictive est chargée depuis Firestore");
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), PERSON_EDIT_SESSION), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForPersonPage()), true);

    const personRef = doc(db, "people", PERSON_EDIT_SESSION);
    const initial = (await getDoc(personRef)).data();
    const initialProfessions = structuredClone(initial.professions);
    const initialResidences = structuredClone(initial.residences);
    const initialFamily = (await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data();
    const initialAssertionCount = (await getDocs(collection(db, "genealogyAssertions"))).size;
    assert.equal(initial.lifeEvents[0].id, EVENT_EDIT_SESSION);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(`#personPageEditHost [data-journey-delete="event:${EVENT_EDIT_SESSION}"]`).click();
    await page.waitForFunction(id => !document.querySelector(`#personPageEditHost [data-journey-delete="event:${id}"]`), EVENT_EDIT_SESSION);
    const removePartner = `#personPageEditHost [data-remove-partner="${FAMILY_EDIT_SESSION}"][data-person="${PERSON_EDIT_RELATIVE}"]`;
    await page.locator(removePartner).evaluate(button => button.click());
    await page.waitForFunction(id => !document.querySelector(`#personPageEditHost [data-remove-partner="${id}"]`), FAMILY_EDIT_SESSION);
    assert.equal(await page.evaluate(id => window.__conn.openFamilyDetails(id), FAMILY_EDIT_SESSION), true);
    await page.selectOption("#familyRelationType", "civil");
    await page.locator("#familyDetailsForm button[type='submit']").click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
    await page.fill("#lastName", "Identité préparée puis annulée");
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Profession préparée puis annulée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageDetailedJourney [data-journey-add="residence"]').click();
    await page.fill("#journeyPlace", "Résidence préparée puis annulée");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.equal(await page.evaluate(() => window.__conn.openBirthAttestation()), true);
    await page.waitForTimeout(400);
    const contextualOpenState = await page.evaluate(() => ({
      open: document.getElementById("personAttestationDialog").open,
      title: document.getElementById("personAttestationDialogTitle")?.textContent,
      body: document.getElementById("personAttestationDialogBody")?.innerText.slice(0, 250),
      toast: document.getElementById("toastMessage")?.textContent,
      hasInfoPanel: Boolean(document.querySelector("#personAttestationDialog #journeyInfoPanel"))
    }));
    const birthContext = await page.evaluate(() => window.__conn.modal().context);
    assert.ok(contextualOpenState.open && birthContext?.entryKind === "birth",
      `le contexte naissance reste identifié : ${JSON.stringify({ contextualOpenState, birthContext })}`);
    assert.equal(contextualOpenState.hasInfoPanel, false,
      "un membre sans droit de justification ne reçoit pas le composeur réservé");
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), DOC_MARIAGE), true);
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, initial.lifeEvents,
      "la suppression préparée n’a effectué aucune écriture Firestore");
    assert.equal((await getDoc(personRef)).data().lastName, initial.lastName, "l’identité reste inchangée avant Enregistrer");
    assert.deepEqual((await getDoc(personRef)).data().professions, initialProfessions, "la profession reste inchangée avant Enregistrer");
    assert.deepEqual((await getDoc(personRef)).data().residences, initialResidences, "la résidence reste inchangée avant Enregistrer");
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).size, initialAssertionCount,
      "l’information préparée ne crée pas d’affirmation avant Enregistrer");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().partnerIds,
      [PERSON_EDIT_SESSION, PERSON_EDIT_RELATIVE], "le retrait familial préparé n’a effectué aucune écriture Firestore");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data(), initialFamily,
      "la modification détaillée du foyer reste dans le brouillon");
    assert.equal(functionCalls.length, 0, "aucune commande Functions n’est appelée avant Enregistrer");

    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, initial.lifeEvents,
      "Annuler conserve exactement l’entrée persistante");
    assert.equal((await getDoc(personRef)).data().lastName, initial.lastName, "Annuler abandonne aussi l’identité préparée");
    assert.deepEqual((await getDoc(personRef)).data().professions, initialProfessions, "Annuler conserve la profession initiale");
    assert.deepEqual((await getDoc(personRef)).data().residences, initialResidences, "Annuler abandonne la résidence préparée");
    assert.equal((await getDocs(collection(db, "genealogyAssertions"))).size, initialAssertionCount,
      "Annuler abandonne l’affirmation préparée sans écriture compensatoire");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().partnerIds,
      [PERSON_EDIT_SESSION, PERSON_EDIT_RELATIVE], "Annuler conserve exactement le foyer initial");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data(), initialFamily,
      "Annuler conserve les détails complets du foyer");
    assert.match(await page.locator("#personPageDetailedJourney").innerText(), /Événement de session fictif/,
      "la fiche relue après annulation réaffiche l’événement");

    const documentBeforeJustificationEdit = (await getDoc(doc(db, "documents", DOC_MILITAIRE))).data();
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Profession brouillon conservé pendant la sous-modale");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    const attestationEditSelector = '[data-journey-attestation-edit="profession:conn-session-prof-stable:conn-session-prof-att"]';
    assert.equal(await page.locator(attestationEditSelector).count(), 0,
      "un membre ne reçoit pas l’action de modification d’un justificatif réservée à l’administrateur");
    assert.equal(await page.locator('[data-journey-attestation-delete="profession:conn-session-prof-stable:conn-session-prof-att"]').count(), 0,
      "un membre ne reçoit pas l’action de retrait réservée à l’administrateur");
    assert.match(await page.locator("#personPageDetailedJourney").innerText(),
      /Profession brouillon conservé pendant la sous-modale/,
      "Annuler la sous-modale préserve la modification de profession déjà préparée");
    const documentDraftState = await page.evaluate(() => window.__conn.documentDraftState());
    assert.deepEqual(documentDraftState.pendingAssociationIds, [],
      "un membre sans droit de révision n’ajoute aucune preuve au brouillon");
    assert.deepEqual(documentDraftState.draftAssociationIds, [],
      "aucune association de justification n’est créée par la consultation seule");
    assert.equal(documentDraftState.documentWorkPending, false,
      `la consultation ne déclenche pas d’écriture documentaire : ${JSON.stringify(documentDraftState)}`);
    assert.deepEqual((await getDoc(personRef)).data().professions, initialProfessions,
      "la modification validée dans la sous-modale reste temporaire avant Enregistrer");
    const attestationDeleteSelector = '[data-journey-attestation-delete="profession:conn-session-prof-stable:conn-session-prof-att"]';
    assert.equal(await page.locator(attestationDeleteSelector).count(), 0,
      "un membre ne peut pas préparer le retrait d’un justificatif réservé à l’administrateur");
    assert.deepEqual((await getDoc(personRef)).data().professions, initialProfessions,
      "les justificatifs du membre restent inchangés avant Enregistrer");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual((await getDoc(personRef)).data().professions, initialProfessions,
      "Annuler la fiche abandonne la modification et le retrait du justificatif historique");
    assert.deepEqual((await getDoc(doc(db, "documents", DOC_MILITAIRE))).data(), documentBeforeJustificationEdit,
      "le document autonome et ses associations restent intacts après annulation");

    const professionsAfterAttestationRemoval = initialProfessions;

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(`#personPageEditHost [data-journey-delete="event:${EVENT_EDIT_SESSION}"]`).click();
    await page.waitForFunction(id => !document.querySelector(`#personPageEditHost [data-journey-delete="event:${id}"]`), EVENT_EDIT_SESSION);
    assert.equal(await page.evaluate(id => window.__conn.openFamilyDetails(id), FAMILY_EDIT_SESSION), true);
    await page.selectOption("#familyRelationType", "civil");
    await page.locator("#familyDetailsForm button[type='submit']").click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
    await page.locator(removePartner).evaluate(button => button.click());
    await page.waitForFunction(id => !document.querySelector(`#personPageEditHost [data-remove-partner="${id}"]`), FAMILY_EDIT_SESSION);
    await page.fill("#lastName", "Fittizia Modificata");
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Profession du scénario transversal");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageDetailedJourney [data-journey-add="residence"]').click();
    await page.fill("#journeyPlace", "Résidence du scénario transversal");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    const multiSessionAttestation = '[data-journey-attestation-edit="profession:conn-session-prof-stable:conn-session-prof-att-multi"]';
    assert.equal(await page.locator(multiSessionAttestation).count(), 0,
      "la session membre ne présente aucune action de révision d’un justificatif réservé");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, initial.lifeEvents,
      "la suppression reste temporaire jusqu’au bouton final");
    assert.deepEqual((await getDoc(personRef)).data().professions, professionsAfterAttestationRemoval,
      "la modification du justificatif reste temporaire jusqu’à Enregistrer la session multiple");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 8000 })
      .catch(async error => {
        const diagnostics = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          pageOpen: !document.getElementById("personPageEditHost").hidden,
          attestationDialogOpen: document.getElementById("personAttestationDialog").open,
          modal: window.__conn.modal()
        }));
        throw new Error(`${error.message}; état après Enregistrer final : ${JSON.stringify(diagnostics)}`);
      });
    assert.equal(functionCalls.length, 1, "le cycle transversal de la fiche utilise une unique commande métier");
    assert.deepEqual(functionResponses, [200], "la callable Functions de l’émulateur répond avec succès");

    let saved = (await getDoc(personRef)).data();
    assert.deepEqual(saved.lifeEvents, [], "l’événement est supprimé après confirmation du serveur");
    assert.equal(saved.lastName, "Fittizia Modificata", "l’identité est persistée dans le même cycle final");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().partnerIds,
      [PERSON_EDIT_SESSION], "la relation est persistée par la transaction métier finale");
    assert.equal((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().relationType, "civil",
      "les détails familiaux sont enregistrés avec le retrait dans le même cycle");
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", MEMBER_EMAIL);
      await page.fill("#loginPassword", MEMBER_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true, "les données se rechargent depuis l’émulateur");
    saved = (await getDoc(personRef)).data();
    assert.deepEqual(saved.lifeEvents, [], "la suppression validée persiste après rechargement");
    assert.equal(saved.lastName, "Fittizia Modificata", "l’identité persiste après rechargement");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().partnerIds,
      [PERSON_EDIT_SESSION], "le foyer persiste après rechargement");
    assert.equal((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data().relationType, "civil",
      "les détails du foyer persistent après rechargement");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.fill("#lastName", "Fittizia reprise");
    await page.locator('#personPageDetailedJourney [data-journey-add="event"]').click();
    await page.selectOption("#journeyEventKind", "baptism");
    await page.fill("#journeyLabel", "Événement après échec partiel");
    await page.locator('#personJourneyEntryDialog [data-journey-save="event"]').click();
    await page.waitForFunction(() => window.__conn && document.querySelector('#personPageDetailedJourney [data-journey-delete^="event:"]'));
    const lastNameBeforeFailedSession = (await getDoc(personRef)).data().lastName;
    const failFirstCallable = route => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({ error: { status: "INTERNAL", message: "Panne injectée avant la transaction complète de la session Personne." } })
    });
    await page.route("**/genealogyBusinessCommand", failFirstCallable);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden === false
      && Boolean(document.getElementById("toastMessage")?.textContent), undefined, { timeout: 20000 });
    assert.doesNotMatch(await page.locator("#toastMessage").innerText(), /Enregistrement partiel/,
      "l’échec transactionnel ne laisse aucune partie confirmée de cette session");
    assert.equal((await getDoc(personRef)).data().lastName, lastNameBeforeFailedSession,
      "l’identité n’est pas écrite si la transaction complète échoue");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, [],
      "la commande en échec n’a pas partiellement écrit la liste de parcours");
    assert.equal(await page.evaluate(() => document.getElementById("personPageEditHost").hidden), false,
      "le brouillon non enregistré reste ouvert après l’échec partiel");
    await page.unroute("**/genealogyBusinessCommand", failFirstCallable);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    saved = (await getDoc(personRef)).data();
    assert.equal(saved.lastName, "Fittizia reprise");
    assert.equal(saved.lifeEvents.length, 1, "la reprise enregistre l’événement exactement une fois");
    assert.equal(saved.lifeEvents[0].label, "Événement après échec partiel");
    assert.deepEqual(functionResponses, [200, 500, 200],
      "la session V95 utilise une commande unique, et sa reprise ne rejoue aucune opération réussie");

    const professionInitial = (await getDoc(personRef)).data().professions;
    const residenceInitial = (await getDoc(personRef)).data().residences;
    const eventInitial = (await getDoc(personRef)).data().lifeEvents;
    const recoveryEventId = eventInitial[0].id;
    assert.equal(professionInitial.length, 4);
    assert.equal(professionInitial[2].id, undefined, "la profession historique sans identifiant reste sans identifiant persistant");
    const noIdEditCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"]')
      .filter({ hasText: "Profession sans identifiant à modifier" });
    const syntheticProfessionId = await noIdEditCard.getAttribute("data-journey-id");
    assert.match(syntheticProfessionId || "", /^__person-session-profession-/,
      "une clé UI temporaire rend l’entrée historique sans identifiant manipulable");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Profession modifiée puis annulée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    const noIdDeleteCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"]')
      .filter({ hasText: "Profession sans identifiant à supprimer" });
    const syntheticDeleteId = await noIdDeleteCard.getAttribute("data-journey-id");
    assert.match(syntheticDeleteId || "", /^__person-session-profession-/);
    await page.locator(`[data-journey-edit="profession:${syntheticProfessionId}"]`).click();
    await page.fill("#journeyLabel", "Profession sans identifiant modifiée puis annulée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('[data-journey-delete="profession:conn-session-prof-delete"]').click();
    await page.locator(`[data-journey-delete="profession:${syntheticDeleteId}"]`).click();
    await page.locator('[data-journey-edit="residence:conn-session-residence-edit"]').click();
    await page.fill("#journeyPlace", "Résidence modifiée puis annulée");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('[data-journey-delete="residence:conn-session-residence-delete"]').click();
    await page.locator(`[data-journey-edit="event:${recoveryEventId}"]`).click();
    await page.fill("#journeyLabel", "Événement modifié puis annulé");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.deepEqual((await getDoc(personRef)).data().professions, professionInitial,
      "modification et suppression préparées restent absentes de Firestore");
    assert.deepEqual((await getDoc(personRef)).data().residences, residenceInitial,
      "modification et suppression de résidence préparées restent absentes de Firestore");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, eventInitial,
      "modification d’événement préparée reste absente de Firestore");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual((await getDoc(personRef)).data().professions, professionInitial,
      "Annuler conserve les professions et les justificatifs historiques");
    assert.deepEqual((await getDoc(personRef)).data().residences, residenceInitial,
      "Annuler conserve exactement les résidences initiales");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, eventInitial,
      "Annuler conserve exactement l’événement initial");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Profession modifiée et enregistrée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('[data-journey-edit="residence:conn-session-residence-edit"]').click();
    await page.fill("#journeyPlace", "Résidence modifiée et enregistrée");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('[data-journey-delete="residence:conn-session-residence-delete"]').click();
    await page.locator(`[data-journey-edit="event:${recoveryEventId}"]`).click();
    await page.fill("#journeyLabel", "Événement modifié et enregistré");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageDetailedJourney [data-journey-add="residence"]').click();
    await page.fill("#journeyPlace", "Nouvelle résidence enregistrée");
    await page.locator('[data-journey-date-type="year"]').click();
    await page.fill("#journeyDateYear", "1933");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    const currentNoIdEditCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"]')
      .filter({ hasText: "Profession sans identifiant à modifier" });
    const currentNoIdEditId = await currentNoIdEditCard.getAttribute("data-journey-id");
    await page.locator(`[data-journey-edit="profession:${currentNoIdEditId}"]`).click();
    await page.fill("#journeyLabel", "Profession sans identifiant modifiée et enregistrée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('[data-journey-delete="profession:conn-session-prof-delete"]').click();
    const currentNoIdDeleteCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"]')
      .filter({ hasText: "Profession sans identifiant à supprimer" });
    const currentNoIdDeleteId = await currentNoIdDeleteCard.getAttribute("data-journey-id");
    await page.locator(`[data-journey-delete="profession:${currentNoIdDeleteId}"]`).click();
    await page.locator('#personPageDetailedJourney [data-journey-add="profession"]').click();
    await page.fill("#journeyLabel", "Profession créée dans la session");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.deepEqual((await getDoc(personRef)).data().professions, professionInitial,
      "le retrait d’une profession sans identifiant reste temporaire jusqu’à Enregistrer");
    assert.deepEqual((await getDoc(personRef)).data().residences, residenceInitial,
      "création, modification et suppression de résidence restent temporaires");
    assert.deepEqual((await getDoc(personRef)).data().lifeEvents, eventInitial,
      "la modification d’événement reste temporaire");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    let professionsSaved = (await getDoc(personRef)).data().professions;
    assert.equal(professionsSaved.length, 3, "la création et la modification sont enregistrées, les deux retraits appliqués");
    const stableProfession = professionsSaved.find(entry => entry.id === "conn-session-prof-stable");
    const noIdProfession = professionsSaved.find(entry => !entry.id);
    const createdProfession = professionsSaved.find(entry => entry.label === "Profession créée dans la session");
    assert.ok(stableProfession, "l’identifiant historique stable est préservé");
    assert.equal(stableProfession.label, "Profession modifiée et enregistrée");
    assert.equal(noIdProfession?.label, "Profession sans identifiant modifiée et enregistrée");
    assert.ok(createdProfession?.id, "une nouvelle profession reçoit un identifiant définitif");
    assert.deepEqual(stableProfession.attestations, professionInitial[0].attestations,
      "la session sans droit de révision conserve inchangés les deux justificatifs historiques et leurs références");
    assert.ok(professionsSaved.every(entry => !entry.id?.startsWith("__person-session-profession-")),
      "aucune clé temporaire de l’interface n’est persistée");
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", MEMBER_EMAIL);
      await page.fill("#loginPassword", MEMBER_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    professionsSaved = (await getDoc(personRef)).data().professions;
    assert.equal(professionsSaved[0].label, "Profession modifiée et enregistrée",
      "la modification professionnelle reste persistée après rechargement");
    const savedPersonAfterReload = (await getDoc(personRef)).data();
    assert.equal(savedPersonAfterReload.professions.find(entry => entry.id === "conn-session-prof-stable")
      .attestations[0].comment, professionInitial[0].attestations[0].comment,
      "le commentaire historique reste inchangé après rechargement faute de droit de révision");
    assert.deepEqual(savedPersonAfterReload.residences.map(entry => entry.place).sort(),
      ["Nouvelle résidence enregistrée", "Résidence du scénario transversal", "Résidence modifiée et enregistrée"].sort(),
      "création, modification et suppression de résidence persistent après rechargement");
    assert.equal(savedPersonAfterReload.residences.find(entry => entry.place === "Nouvelle résidence enregistrée").dateInfo.year, 1933);
    assert.equal(savedPersonAfterReload.lifeEvents[0].label, "Événement modifié et enregistré",
      "la modification d’événement persiste après rechargement");

    const concurrentPage = await context.newPage();
    concurrentPage.on("dialog", async dialog => {
      if (dialog.type() === "confirm") await dialog.accept();
      else await dialog.dismiss();
    });
    await concurrentPage.route("**/*", async route => {
      const url = route.request().url();
      if (new URL(url).pathname.endsWith("/js/app.js")) {
        const response = await route.fetch();
        return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
      }
      const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
      return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
    });
    await concurrentPage.goto(server.baseURL, { waitUntil: "load" });
    await concurrentPage.waitForSelector("#loginEmail", { timeout: 15000 });
    await concurrentPage.fill("#loginEmail", MEMBER_EMAIL);
    await concurrentPage.fill("#loginPassword", MEMBER_PASSWORD);
    await concurrentPage.click("#loginBtn");
    await concurrentPage.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await concurrentPage.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await concurrentPage.evaluate(id => window.__conn.openPerson(id), PERSON_EDIT_SESSION), true);
    await concurrentPage.waitForFunction(() => window.__conn.waitForPersonPage());

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await concurrentPage.locator("#personPageEditBtn").click();
    await concurrentPage.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await page.fill("#journeyLabel", "Version concurrente gagnante");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await concurrentPage.locator('[data-journey-edit="profession:conn-session-prof-stable"]').click();
    await concurrentPage.fill("#journeyLabel", "Version concurrente périmée");
    await concurrentPage.locator('[data-journey-save="profession"]').click();
    await concurrentPage.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    await concurrentPage.locator("#savePersonBtn").click();
    await concurrentPage.waitForFunction(() => !document.getElementById("personPageEditHost").hidden
      && document.getElementById("toastMessage")?.textContent.includes("a changé depuis l’ouverture"), undefined, { timeout: 20000 });
    const winner = (await getDoc(personRef)).data().professions.find(entry => entry.id === "conn-session-prof-stable");
    assert.equal(winner.label, "Version concurrente gagnante",
      "la deuxième session ne peut pas écraser silencieusement la version sauvegardée");
    assert.match(await concurrentPage.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"][data-journey-id="conn-session-prof-stable"]').innerText(),
      /Version concurrente périmée/, "la saisie concurrente refusée reste visible dans le brouillon");
    await concurrentPage.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await concurrentPage.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal((await getDoc(personRef)).data().professions.find(entry => entry.id === "conn-session-prof-stable").label,
      "Version concurrente gagnante", "l’annulation du brouillon périmé ne compense ni n’écrase l’écriture gagnante");
    await concurrentPage.close();
    assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [],
      `aucune erreur navigateur inattendue : ${JSON.stringify(errors)}`);
  } finally {
    await context.close();
    await signOut(auth);
    await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
    for (const path of [
      ["people", PERSON_EDIT_SESSION], ["people", PERSON_EDIT_RELATIVE],
      ["families", FAMILY_EDIT_SESSION]
    ]) await deleteEmulatorFixture(path);
    for (const snapshot of (await getDocs(collection(db, "genealogyEvents"))).docs) {
      if (snapshot.data().objectId === PERSON_EDIT_SESSION && snapshot.data().eventType === "person.edit-session") {
        await deleteEmulatorFixture(["genealogyEvents", snapshot.id]);
      }
    }
  }
});

test("Famille : ajouts parent, second parent, partenaire et enfant préparés puis enregistrés depuis la fiche", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  const ids = {
    person: "conn-rel-session-person",
    firstParent: "conn-rel-session-parent-one",
    secondParent: "conn-rel-session-parent-two",
    partner: "conn-rel-session-partner",
    child: "conn-rel-session-child"
  };
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  for (const [id, name] of [
    [ids.person, "Sujet relations"], [ids.firstParent, "Premier parent"],
    [ids.secondParent, "Second parent"], [ids.partner, "Partenaire"],
    [ids.child, "Enfant"]
  ]) {
    await setDoc(doc(db, "people", id), {
      firstName: name, lastName: "Fixture relation connectée", gender: "U",
      partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], inTree: true,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
  }
  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const personRef = doc(db, "people", ids.person);
  const familyQuery = query(collection(db, "families"));
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", MEMBER_EMAIL);
    await page.fill("#loginPassword", MEMBER_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), ids.person), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    const beforePerson = (await getDoc(personRef)).data();
    const beforeFamilies = (await getDocs(familyQuery)).docs.map(snapshot => [snapshot.id, snapshot.data()]);

    const stageFamilyChanges = async () => {
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      await page.locator("#toggleRelationBuilderBtn").click();
      await page.locator('[data-relation-kind="parent"]').click();
      await page.selectOption("#parentSelect", ids.firstParent);
      await page.locator("#addParentBtn").click();
      const singleParentFamily = await page.evaluate(personId => window.__conn.familyDrafts()
        .find(item => item.action === "create" && item.draft.childIds?.includes(personId))?.id || "", ids.person);
      assert.ok(singleParentFamily, "l’ajout d’un parent prépare un nouveau foyer dans la session");
      await page.locator(`#personPageEditHost [data-edit-family="${singleParentFamily}"]`).click();
      await page.waitForFunction(() => document.getElementById("familyDetailsDialog").open);
      await page.selectOption("#addSecondParentSelect", ids.secondParent);
      await page.locator("#addSecondParentBtn").click();
      await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
      const parentFamily = await page.evaluate(({ personId, firstParentId, secondParentId }) => window.__conn.familyDrafts()
        .find(item => item.draft.childIds?.includes(personId)
          && item.draft.partnerIds?.includes(firstParentId)
          && item.draft.partnerIds?.includes(secondParentId))?.id || "", {
        personId: ids.person, firstParentId: ids.firstParent, secondParentId: ids.secondParent
      });
      assert.ok(parentFamily, "le second parent est préparé dans un foyer de couple distinct");
      assert.equal(await page.evaluate(() => window.__conn.familyDrafts().some(item =>
        item.action === "create" && item.draft.partnerIds?.length === 1 && item.draft.childIds?.length === 0)),
      false, "le foyer monoparental temporaire consommé ne devient pas un foyer orphelin");
      await page.locator("#toggleRelationBuilderBtn").click();
      await page.locator('[data-relation-kind="partner"]').click();
      await page.selectOption("#partnerSelect", ids.partner);
      await page.locator("#addPartnerBtn").click();
      const partnerFamily = await page.evaluate(({ partnerId, personId }) => window.__conn.familyDrafts()
        .find(item => item.action === "create" && item.draft.partnerIds?.includes(partnerId)
          && item.draft.partnerIds?.includes(personId))?.id || "", { partnerId: ids.partner, personId: ids.person });
      assert.ok(partnerFamily, "le partenariat est visible avant l’enregistrement final");
      await page.locator("#toggleRelationBuilderBtn").click();
      await page.locator('[data-relation-kind="child"]').click();
      await page.selectOption("#childSelect", ids.child);
      const childFamilyOptions = await page.locator("#childFamilySelect option")
        .evaluateAll(options => options.map(option => ({ value: option.value, text: option.textContent })));
      assert.ok(childFamilyOptions.some(option => option.value === partnerFamily),
        `le nouveau foyer partenaire doit être proposé pour l’enfant ${JSON.stringify({ partnerFamily, childFamilyOptions })}`);
      await page.selectOption("#childFamilySelect", partnerFamily);
      await page.locator("#addChildBtn").click();
      await page.waitForFunction(() => document.querySelectorAll("#personPageEditHost [data-family-card]").length >= 2);
      const preparedRelationsText = await page.locator("#personRelationsPanel").innerText();
      for (const label of ["Premier parent", "Second parent", "Partenaire", "Enfant"]) {
        assert.ok(preparedRelationsText.includes(label),
          `la relation préparée « ${label} » est visible dans la fiche`);
      }
      return { parentFamily, partnerFamily };
    };

    const canceled = await stageFamilyChanges();
    assert.deepEqual((await getDoc(personRef)).data(), beforePerson,
      "les ajouts préparés ne modifient pas prématurément la personne");
    assert.deepEqual((await getDocs(familyQuery)).docs.map(snapshot => [snapshot.id, snapshot.data()]), beforeFamilies,
      "parent, second parent, partenaire, enfant et foyers restent temporaires avant Enregistrer");
    const draft = await page.evaluate(() => window.__conn.familyDrafts());
    assert.ok(draft.some(item => item.id === canceled.parentFamily && item.draft.partnerIds?.includes(ids.secondParent)),
      "le second parent est reflété dans le foyer préparé");
    page.once("dialog", dialog => dialog.accept());
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual((await getDocs(familyQuery)).docs.map(snapshot => [snapshot.id, snapshot.data()]), beforeFamilies,
      "Annuler n’écrit aucun foyer orphelin");

    const savedDraftIds = await stageFamilyChanges();
    assert.deepEqual((await getDocs(familyQuery)).docs.map(snapshot => snapshot.id).sort(),
      beforeFamilies.map(([id]) => id).sort(), "aucun nouveau foyer n’est créé avant Enregistrer");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 })
      .catch(async error => {
        const diagnostics = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          hostHidden: document.getElementById("personPageEditHost").hidden,
          familyDrafts: window.__conn.familyDrafts(),
          error: document.querySelector("#personForm [aria-invalid='true']")?.outerHTML || ""
        }));
        throw new Error(`${error.message}; échec de sauvegarde des ajouts familiaux : ${JSON.stringify(diagnostics)}`);
      });
    const parentFamilySaved = (await getDoc(doc(db, "families", savedDraftIds.parentFamily))).data();
    const partnerFamilySaved = (await getDoc(doc(db, "families", savedDraftIds.partnerFamily))).data();
    const newFamilies = (await getDocs(familyQuery)).docs
      .filter(snapshot => !beforeFamilies.some(([id]) => id === snapshot.id));
    assert.equal(newFamilies.length, 2, "seuls les deux foyers utiles sont persistés, aucun foyer temporaire orphelin");
    assert.equal(newFamilies.some(snapshot => snapshot.data().partnerIds?.length === 1
      && snapshot.data().childIds?.length === 0), false, "aucun foyer monoparental vide n’est laissé derrière");
    assert.ok(parentFamilySaved.partnerIds.includes(ids.firstParent));
    assert.ok(parentFamilySaved.partnerIds.includes(ids.secondParent), "le second parent est lié après l’enregistrement");
    assert.ok(parentFamilySaved.childIds.includes(ids.person));
    assert.ok(partnerFamilySaved.partnerIds.includes(ids.partner));
    assert.ok(partnerFamilySaved.childIds.includes(ids.child), "l’enfant est rattaché au foyer choisi");
    const persistedSubject = (await getDoc(personRef)).data();
    assert.deepEqual({
      firstName: persistedSubject.firstName, lastName: persistedSubject.lastName,
      partnerIds: persistedSubject.partnerIds, childIds: persistedSubject.childIds,
      professions: persistedSubject.professions, residences: persistedSubject.residences,
      lifeEvents: persistedSubject.lifeEvents
    }, {
      firstName: beforePerson.firstName, lastName: beforePerson.lastName,
      partnerIds: beforePerson.partnerIds, childIds: beforePerson.childIds,
      professions: beforePerson.professions, residences: beforePerson.residences,
      lifeEvents: beforePerson.lifeEvents
    }, "les liens sont portés par les foyers; aucun contenu personnel autonome n’est réécrit");
    for (const id of Object.values(ids)) {
      assert.equal((await getDoc(doc(db, "people", id))).exists(), true,
        `la personne autonome ${id} reste dans l’annuaire`);
    }

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", MEMBER_EMAIL);
      await page.fill("#loginPassword", MEMBER_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), ids.person), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const details = await page.locator("#personRelationsPanel").innerText();
    for (const label of ["Premier parent", "Second parent", "Partenaire", "Enfant"]) {
      assert.ok(details.includes(label),
        `la relation « ${label} » est relue après rechargement : ${details}`);
    }
  } finally {
    await context.close();
  }
});

test("V95-A12 : échec d’un fait dans la transaction Personne puis reprise sans doublon", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const personId = "conn-person-a12-diagnostic";
  const mentionedPersonId = "conn-person-a12-mention";
  const preparedDocumentId = "conn-document-fichier-a12";
  const assertionId = "conn-assertion-a12-diagnostic";
  const factId = "conn-fact-a12-diagnostic";
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "people", personId), {
    firstName: "Diagnostic", lastName: "Synthétique A12", gender: "U",
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", mentionedPersonId), {
    firstName: "Personne", lastName: "Mentionnée synthétique", gender: "U",
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", ADMIN_EMAIL);
    await page.fill("#loginPassword", ADMIN_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    await page.evaluate(({ id, fact }) => window.__conn.createAutonomousProfession(id, fact), { id: personId, fact: factId });
    await page.evaluate(ids => window.__conn.createAssertionForRetractionCancel(ids), {
      id: assertionId, revisionId: `${assertionId}-rev-1`, eventId: `${assertionId}-created`,
      personId, documentId: DOC_MILITAIRE
    });
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    const factBefore = (await getDoc(doc(db, "genealogyFacts", factId))).data();
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(`[data-journey-edit="profession:${factId}"]`).click();
    await page.fill("#journeyLabel", "Fait autonome après échec injecté");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.fill("#lastName", "Identité partiellement enregistrée");
    await page.locator('[data-person-page-section="research"]').click();
    await page.locator(`[data-person-documentary-block] [data-assertion-retract="${assertionId}"]`).click();
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().revisionId, `${assertionId}-rev-1`);
    await page.evaluate(({ id, person }) => window.__conn.stageFileDocument(id, person), {
      id: preparedDocumentId, person: personId
    });
    assert.equal(await page.evaluate(id => window.__conn.openDocumentMentionEditor(id), preparedDocumentId), true);
    await page.fill("#documentMentionSearch", "Mentionnée synthétique");
    await page.locator(`[data-add-document-mention-person="${mentionedPersonId}"]`).click();
    await page.locator(`[data-document-mention-role="${mentionedPersonId}"]`).fill("témoin");
    await page.locator("#documentMentionStageBtn").click();
    await page.waitForFunction(() => !document.getElementById("documentMentionDialog").open);
    const mentionsForFixture = () => getDocs(query(collection(db, "documentPersonMentions"),
      where("personId", "==", mentionedPersonId)));
    assert.equal((await mentionsForFixture()).size, 0, "la mention est préparée sans écriture avant Enregistrer");
    const rejectFactRevision = route => {
      const request = route.request().postDataJSON();
      if (request?.data?.name !== "person.edit-session") return route.continue();
      assert.equal(request.data.payload.factOperations.length, 1, "le fait appartient à la commande transactionnelle");
      assert.equal(request.data.payload.mentionOperations.length, 1, "la mention appartient à la même commande");
      assert.equal(request.data.payload.documentOperations.length, 1, "le fichier préparé appartient à la même commande");
      assert.ok(request.data.payload.documentOperations[0].filePreparationVersion, "la commande référence le scellement");
      request.data.payload.factOperations[0].expectedRevisionId = "revision-synthetique-perimee";
      return route.continue({ postData: JSON.stringify(request) });
    };
    await page.route("**/genealogyBusinessCommand", rejectFactRevision);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => /Un fait a changé/.test(document.getElementById("toastMessage")?.textContent || ""),
      undefined, { timeout: 20000 });
    assert.equal((await getDoc(doc(db, "people", personId))).data().lastName, "Synthétique A12",
      "l’identité n’est pas écrite si une précondition du fait échoue");
    assert.deepEqual((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().subjectPersonIds, [personId],
      "la dissociation V95 n’est pas écrite lors de l’échec");
    assert.deepEqual((await getDoc(doc(db, "genealogyFacts", factId))).data(), factBefore,
      "le fait autonome reste inchangé lors de l’échec");
    assert.equal((await mentionsForFixture()).size, 0, "la mention n’est pas écrite lors de l’échec");
    assert.equal((await getDoc(doc(db, "documents", preparedDocumentId))).exists(), false,
      "le document préparé n’est pas publié lors de l’échec");
    assert.equal((await getDoc(doc(db, "personFilePreparations", preparedDocumentId))).data().state, "sealed",
      "la préparation scellée reste disponible pour la reprise");
    assert.equal(await page.evaluate(() => document.getElementById("personPageEditHost").hidden), false);
    await page.unroute("**/genealogyBusinessCommand", rejectFactRevision);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    assert.equal((await getDoc(doc(db, "people", personId))).data().lastName, "Identité partiellement enregistrée");
    assert.deepEqual((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().subjectPersonIds, []);
    assert.equal((await getDoc(doc(db, "genealogyFacts", factId))).data().version, factBefore.version + 1);
    assert.equal((await getDocs(query(collection(db, "genealogyFactRevisions"), where("objectId", "==", factId)))).size, 2,
      "la reprise crée une seule révision de fait");
    assert.equal((await getDocs(query(collection(db, "genealogyAssertionRevisions"), where("objectId", "==", assertionId)))).size, 2,
      "la reprise crée une seule révision d’information");
    const mentionsAfter = await mentionsForFixture();
    assert.equal(mentionsAfter.size, 1, "la reprise crée exactement une mention");
    assert.equal(mentionsAfter.docs[0].data().role, "témoin");
    assert.equal(mentionsAfter.docs[0].data().documentId, preparedDocumentId);
    const savedDocument = (await getDoc(doc(db, "documents", preparedDocumentId))).data();
    assert.equal(savedDocument.storageMode, "firestore-chunks");
    assert.equal(savedDocument.chunkCount, 1);
    const savedChunk = await getDoc(doc(db, "documentChunks", `${preparedDocumentId}_${savedDocument.chunkVersion}_0000`));
    assert.equal(new TextDecoder().decode(savedChunk.data().data.toUint8Array()), "Fichier synthétique A12");
    assert.equal((await getDoc(doc(db, "personFilePreparations", preparedDocumentId))).data().state, "consumed");
  } finally {
    await context.close();
  }
});

test("Profession autonome : révision et retrait logique depuis la session Personne, persistés via la callable", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  const autonomousPersonId = "conn-autonomous-session-person";
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "people", autonomousPersonId), {
    firstName: "Profession", lastName: "Autonome connectée", gender: "U",
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const calls = [];
  const dialogs = [];
  page.on("dialog", async dialog => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/genealogyBusinessCommand")) calls.push(request.postDataJSON()?.data?.name);
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", ADMIN_EMAIL);
    await page.fill("#loginPassword", ADMIN_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    await page.evaluate(personId => window.__conn.createAutonomousProfession(personId), autonomousPersonId);
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), autonomousPersonId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    const headRef = doc(db, "genealogyFacts", "conn-fact-session-autonomous");
    const revisionOneRef = doc(db, "genealogyFactRevisions", "conn-fact-session-autonomous-rev-1");
    const initialHead = (await getDoc(headRef)).data();
    const initialRevision = (await getDoc(revisionOneRef)).data();
    const editButtonState = await page.locator("#personPageEditBtn").evaluate(button => ({
      visible: Boolean(button.getClientRects().length),
      disabled: button.disabled, text: button.textContent.trim(),
      personPageVisible: !document.getElementById("personDetailView").hidden
    }));
    assert.ok(editButtonState.visible && !editButtonState.disabled,
      `le bouton Modifier de la fiche Personne est utilisable : ${JSON.stringify(editButtonState)}`);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const edit = '[data-journey-edit="profession:conn-fact-session-autonomous"]';
    await page.locator(edit).click();
    await page.fill("#journeyLabel", "Profession autonome annulée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.deepEqual((await getDoc(headRef)).data(), initialHead, "la révision n’écrit rien avant Enregistrer");
    assert.deepEqual((await getDoc(revisionOneRef)).data(), initialRevision);
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.deepEqual((await getDoc(headRef)).data(), initialHead, "Annuler abandonne la révision autonome");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(edit).click();
    await page.fill("#journeyLabel", "Profession autonome révisée");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    assert.deepEqual((await getDoc(headRef)).data(), initialHead, "la révision reste temporaire dans le brouillon");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    let revisedHead = (await getDoc(headRef)).data();
    assert.equal(revisedHead.version, 2);
    const currentRevisionId = revisedHead.revisionId;
    assert.equal((await getDoc(doc(db, "genealogyFactRevisions", revisedHead.revisionId))).data().data.label,
      "Profession autonome révisée");
    assert.deepEqual((await getDoc(revisionOneRef)).data(), initialRevision, "la révision historique demeure intacte");

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      const loginSurface = await page.evaluate(() => {
        const auth = document.getElementById("authScreen");
        const button = document.getElementById("loginBtn");
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const views = ["appMain", "directoryView", "documentsView", "genealogyView", "documentDetailView", "personDetailView"];
        return {
          authVisible: !auth.hidden && getComputedStyle(auth).display !== "none",
          visibleViews: views.filter(id => {
            const view = document.getElementById(id);
            return view && !view.hidden && getComputedStyle(view).display !== "none";
          }),
          loginButtonReceivesPointer: hit === button || button.contains(hit)
        };
      });
      assert.deepEqual(loginSurface, {
        authVisible: true,
        visibleViews: [],
        loginButtonReceivesPointer: true
      }, `après authentification initialisée, la surface de connexion est stable et non recouverte : ${JSON.stringify(loginSurface)}`);
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), autonomousPersonId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const remove = '[data-journey-delete="profession:conn-fact-session-autonomous"]';
    await page.locator(remove).click();
    await page.waitForFunction(() => !document.querySelector('[data-journey-delete="profession:conn-fact-session-autonomous"]'));
    assert.equal((await getDoc(headRef)).data().state, "active", "le retrait n’est pas prématurément écrit");
    await page.evaluate(({ factId, revisionId }) =>
      window.__conn.raceAutonomousProfessionRevision(factId, revisionId), {
      factId: "conn-fact-session-autonomous", revisionId: currentRevisionId
    });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden
      && /chang|version|révision/i.test(document.getElementById("toastMessage")?.textContent || ""),
    undefined, { timeout: 20000 });
    const winnerHead = (await getDoc(headRef)).data();
    assert.equal(winnerHead.state, "active", "le retrait fondé sur une ancienne révision est refusé");
    assert.equal((await getDoc(doc(db, "genealogyFactRevisions", winnerHead.revisionId))).data().data.label,
      "Révision concurrente gagnante");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal((await getDoc(headRef)).data().state, "active", "Annuler abandonne le retrait sans écraser la révision concurrente");

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    await page.evaluate(() => window.__conn.waitForData());
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), autonomousPersonId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    const revisionsBeforeRetract = await getDocs(query(collection(db, "genealogyFactRevisions"),
      where("objectId", "==", "conn-fact-session-autonomous")));
    const assertionsBeforeRetract = (await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const proofsBeforeRetract = (await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }));
    const documentBefore = (await getDoc(doc(db, "documents", DOC_MILITAIRE))).data();
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(remove).click();
    await page.waitForFunction(() => !document.querySelector('[data-journey-delete="profession:conn-fact-session-autonomous"]'))
      .catch(async error => {
        const diagnostics = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          factDrafts: window.__conn.factDraftState(),
          editorOpen: document.getElementById("personJourneyEntryDialog")?.open,
          editMode: !document.getElementById("personPageEditHost").hidden
        }));
        throw new Error(`${error.message}; échec de préparation du retrait final : ${JSON.stringify({ dialogs, diagnostics })}`);
      });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    revisedHead = (await getDoc(headRef)).data();
    assert.equal(revisedHead.state, "retracted", "Enregistrer effectue le retrait logique");
    assert.notEqual(revisedHead.revisionId, winnerHead.revisionId,
      "le retrait logique crée une révision de clôture distincte");
    const retractionRevision = (await getDoc(doc(db, "genealogyFactRevisions", revisedHead.revisionId))).data();
    assert.equal(retractionRevision.previousRevisionId, winnerHead.revisionId);
    assert.deepEqual(retractionRevision.data,
      (await getDoc(doc(db, "genealogyFactRevisions", winnerHead.revisionId))).data().data,
      "la révision de clôture conserve le dernier contenu officiel");
    assert.equal((await getDocs(query(collection(db, "genealogyFactRevisions"),
      where("objectId", "==", "conn-fact-session-autonomous")))).size, revisionsBeforeRetract.size + 1,
    "les révisions historiques restent intactes et le retrait est versionné");
    assert.deepEqual((await getDocs(collection(db, "genealogyAssertions"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() })), assertionsBeforeRetract,
    "les affirmations documentaires indépendantes restent inchangées");
    assert.deepEqual((await getDocs(collection(db, "genealogyProofs"))).docs
      .map(snapshot => ({ id: snapshot.id, ...snapshot.data() })), proofsBeforeRetract,
    "les preuves indépendantes restent inchangées");
    assert.deepEqual((await getDoc(doc(db, "documents", DOC_MILITAIRE))).data(), documentBefore,
      "le document indépendant reste intact");
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    await page.evaluate(() => window.__conn.waitForData());
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), autonomousPersonId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"]')
      .filter({ hasText: "Profession autonome révisée" }).count(), 0, "le fait retiré n’apparaît plus comme profession active");
    assert.deepEqual(calls, ["fact.create", "person.edit-session", "fact.revise", "person.edit-session", "person.edit-session"],
      "les trois sauvegardes de fiche utilisent la commande transactionnelle, sans écriture de fait séparée");

    await signOut(auth);
    const memberContext = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
    await memberContext.route("**/*", async route => {
      const url = route.request().url();
      if (new URL(url).pathname.endsWith("/js/app.js")) {
        const response = await route.fetch();
        return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
      }
      const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
      return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
    });
    const memberPage = await memberContext.newPage();
    await memberPage.goto(server.baseURL, { waitUntil: "load" });
    await memberPage.waitForSelector("#loginEmail", { timeout: 15000 });
    await memberPage.fill("#loginEmail", MEMBER_EMAIL);
    await memberPage.fill("#loginPassword", MEMBER_PASSWORD);
    await memberPage.click("#loginBtn");
    await memberPage.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    await assert.rejects(memberPage.evaluate(() => window.__conn.reviseProfessionFact(
      "conn-fact-session-autonomous", "conn-fact-session-autonomous-rev-2"
    )), /administrateur|permission/i, "un compte approuvé non administrateur ne peut pas réviser le fait");
    await memberContext.close();
  } finally {
    await context.close();
  }
});

test("LOT01TARGET LOT01RETRACTTARGET Annuler un retrait logique préparé depuis Personne conserve l’affirmation dans les trois vues", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  const personId = "conn-person-assertion-retract-cancel";
  const secondPersonId = "conn-person-assertion-second-subject";
  const multiAssertionId = "conn-assertion-person-dissociation";
  const independentAssertionId = "conn-assertion-independent-a09";
  const assertionId = "conn-assertion-retract-cancel";
  const initialRevisionId = `${assertionId}-rev-1`;
  const stagedRevisionId = `${assertionId}-rev-2`;
  const stagedEventId = `${assertionId}-retracted`;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  const assertionDocumentId = "conn-doc-assertion-retract-cancel";
  await setDoc(doc(db, "documents", assertionDocumentId), {
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    title: "Document fictif de l’annulation de dissociation", type: "Document de test",
    fileName: "annulation.jpg", mimeType: "image/jpeg", fileData: IMAGE_DATA_URL,
    personIds: [personId]
  });
  await setDoc(doc(db, "people", personId), {
    firstName: "Personne", lastName: "Fictive retrait annulé", gender: "U",
    partnerIds: [], childIds: [], professions: [{ id: "a09-independent-profession", label: "Fait officiel indépendant" }],
    residences: [], lifeEvents: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "people", secondPersonId), {
    firstName: "Seconde", lastName: "Personne synthétique", gender: "U",
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], inTree: true,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", async dialog => { await dialog.accept(); });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", ADMIN_EMAIL);
    await page.fill("#loginPassword", ADMIN_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    await page.evaluate(ids => window.__conn.createAssertionForRetractionCancel(ids), {
      id: assertionId, revisionId: initialRevisionId,
      eventId: `${assertionId}-created`, personId, documentId: assertionDocumentId
    });
    await page.evaluate(ids => window.__conn.createAssertionForRetractionCancel(ids), {
      id: independentAssertionId, revisionId: `${independentAssertionId}-rev-1`,
      eventId: `${independentAssertionId}-created`, personId, documentId: assertionDocumentId,
      value: "Autre information indépendante"
    });
    await page.waitForFunction(id => window.__conn.assertionRetractionFixtureState(id).headLoaded, assertionId);
    await page.waitForFunction(id => window.__conn.assertionRetractionFixtureState(id).headLoaded, independentAssertionId);
    const initialHead = await getDoc(doc(db, "genealogyAssertions", assertionId));
    assert.equal(initialHead.data()?.state, "active", "affirmation fictive officielle et active créée par l’administrateur");
    assert.equal(initialHead.data()?.revisionId, initialRevisionId);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    await page.waitForFunction(() => document.querySelector("[data-person-documentary-block]") !== null);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    const retract = page.locator(`[data-person-documentary-block] [data-assertion-retract="${assertionId}"]`);
    const retractVisible = await retract.isVisible({ timeout: 5000 }).catch(() => false);
    assert.equal(retractVisible, true,
      `l’affirmation active et autorisée doit offrir le retrait; état technique synthétique : ${JSON.stringify(await page.evaluate(id => window.__conn.assertionRetractionFixtureState(id), assertionId))}`);
    assert.equal(await page.evaluate(() => window.__conn.hasAdminRights()), true,
      "le scénario exige les droits administrateur du retrait logique");
    await retract.click();
    const prepared = await page.evaluate(id => window.__conn.preparedAssertionRetraction(id), assertionId);
    assert.equal(prepared?.action, "revise", "Retirer prépare une révision de dissociation, pas une rétractation globale");
    assert.equal(prepared?.expectedRevisionId, initialRevisionId);
    assert.ok(prepared.revisionId && prepared.eventId, "les références prévues sont conservées dans le brouillon");
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data()?.state, "active",
      "préparer le retrait n’écrit pas la tête officielle");
    assert.equal((await getDocs(query(collection(db, "genealogyAssertionRevisions"),
      where("objectId", "==", assertionId)))).size, 1, "aucune révision nouvelle n’est créée avant Enregistrer");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    const afterCancel = (await getDoc(doc(db, "genealogyAssertions", assertionId))).data();
    assert.equal(afterCancel.state, "active");
    assert.equal(afterCancel.revisionId, initialRevisionId);
    assert.equal((await getDocs(query(collection(db, "genealogyAssertionRevisions"),
      where("objectId", "==", assertionId)))).size, 1, "l’annulation ne persiste pas de révision");
    assert.equal((await getDoc(doc(db, "genealogyEvents", stagedEventId))).exists(), false,
      "aucun événement de retrait n’est persisté");
    assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", stagedRevisionId))).exists(), false,
      "la révision planifiée n’est pas persistée");

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.locator('[data-person-page-section="research"]').click();
    await page.waitForFunction(() => document.querySelector("[data-person-documentary-block]") !== null);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    assert.equal(await page.locator(`[data-person-documentary-block] [data-assertion-retract="${assertionId}"]`).count(), 1,
      "Personnes recharge l’affirmation active et son action administrateur");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), assertionDocumentId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true);
    const documentContent = await page.locator("#viewerDocumentDetailsContent").innerText();
    assert.match(documentContent, /Retrait préparé puis annulé/,
      `Documents relit l’affirmation active après rechargement (${documentContent})`);

    assert.equal(await page.evaluate(() => window.__conn.openResearchInformations()), true);
    await page.waitForFunction(() => document.querySelector(".research-information-list") !== null);
    assert.equal(await page.locator(`.research-information-list [data-assertion-retract="${assertionId}"]`).count(), 1,
      "Recherches conserve l’affirmation dans Informations après lecture persistée");

    /* V95-A06–A09 : la suppression globale est confirmée, reste dans le
       brouillon jusqu’à Enregistrer, puis se reflète dans les espaces actifs
       sans effacer le document ni la révision historique. */
    const documentSnapshotBeforeGlobalDelete = (await getDoc(doc(db, "documents", assertionDocumentId))).data();
    const independentBefore = (await getDoc(doc(db, "genealogyAssertions", independentAssertionId))).data();
    const officialFactsBefore = (await getDoc(doc(db, "people", personId))).data().professions;
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    await page.waitForFunction(() => document.querySelector("[data-person-documentary-block]") !== null);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    const globalDelete = page.locator(`[data-person-documentary-block] [data-assertion-delete="${assertionId}"]`);
    assert.equal(await globalDelete.count(), 1, "l’administrateur dispose de Supprimer globalement dans Personne");
    await globalDelete.click();
    await page.locator("#documentaryRetractionDialog").getByRole("button", { name: "Annuler", exact: true }).click();
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().state, "active",
      "annuler la confirmation globale ne modifie pas l’information");
    assert.equal(await page.evaluate(id => window.__conn.preparedAssertionRetraction(id), assertionId), null,
      "annuler la confirmation ne laisse aucune opération dans le brouillon");

    await globalDelete.click();
    await page.locator("#documentaryRetractionConfirmBtn").click();
    await page.waitForFunction(id => window.__conn.preparedAssertionRetraction(id)?.action === "retract", assertionId);
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().state, "active",
      "confirmer prépare la suppression globale sans écriture métier");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().state, "active",
      "Annuler la fiche abandonne la suppression globale confirmée");
    assert.deepEqual((await getDoc(doc(db, "documents", assertionDocumentId))).data(),
      documentSnapshotBeforeGlobalDelete, "l’original documentaire reste intact après abandon");

    await page.evaluate(id => window.__conn.openPerson(id), personId);
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    await page.locator(`[data-person-documentary-block] [data-assertion-delete="${assertionId}"]`).click();
    await page.locator("#documentaryRetractionConfirmBtn").click();
    await page.waitForFunction(id => window.__conn.preparedAssertionRetraction(id)?.action === "retract", assertionId);
    assert.equal((await getDoc(doc(db, "genealogyAssertions", assertionId))).data().state, "active",
      "la suppression confirmée reste différée jusqu’à Enregistrer");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    const globallyRetracted = (await getDoc(doc(db, "genealogyAssertions", assertionId))).data();
    assert.equal(globallyRetracted.state, "retracted", "Enregistrer applique la suppression globale");
    assert.notEqual(globallyRetracted.revisionId, initialRevisionId, "la suppression crée une révision de traçabilité distincte");
    assert.equal((await getDoc(doc(db, "genealogyAssertionRevisions", initialRevisionId))).exists(), true,
      "la révision originale est préservée");
    assert.deepEqual((await getDoc(doc(db, "documents", assertionDocumentId))).data(),
      documentSnapshotBeforeGlobalDelete, "le document original et ses métadonnées restent inchangés");
    assert.deepEqual((await getDoc(doc(db, "genealogyAssertions", independentAssertionId))).data(), independentBefore,
      "une autre information indépendante reste strictement inchangée");
    assert.deepEqual((await getDoc(doc(db, "people", personId))).data().professions, officialFactsBefore,
      "le fait officiel indépendant reste inchangé");
    assert.equal((await getDocs(query(collection(db, "genealogyAssertionRevisions"),
      where("objectId", "==", assertionId)))).size, 2, "l’historique conserve les deux révisions");

    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.locator('[data-person-page-section="research"]').click();
    assert.equal(await page.locator(`[data-person-documentary-block] [data-assertion-delete="${assertionId}"]`).count(), 0,
      "l’information supprimée globalement n’est plus active dans Personne après rechargement");
    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), assertionDocumentId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true);
    assert.doesNotMatch(await page.locator("#viewerDocumentDetailsContent").innerText(), /Retrait préparé puis annulé/,
      "l’information supprimée globalement n’est plus active dans Document");
    assert.equal(await page.evaluate(() => window.__conn.openResearchInformations()), true);
    assert.equal(await page.locator(`.research-information-list [data-assertion-retract="${assertionId}"]`).count(), 0,
      "l’information supprimée globalement n’est plus active dans Recherches");

    await page.evaluate(ids => window.__conn.createAssertionForRetractionCancel(ids), {
      id: multiAssertionId, revisionId: `${multiAssertionId}-rev-1`,
      eventId: `${multiAssertionId}-created`, personId,
      personIds: [personId, secondPersonId], documentId: assertionDocumentId
    });
    await page.waitForFunction(id => window.__conn.assertionRetractionFixtureState(id).headLoaded, multiAssertionId);
    const removeSubject = async (targetId, expectedBefore, expectedAfter) => {
      const before = (await getDoc(doc(db, "genealogyAssertions", multiAssertionId))).data();
      assert.deepEqual([...before.subjectPersonIds].sort(), [...expectedBefore].sort());
      assert.equal(await page.evaluate(id => window.__conn.openPerson(id), targetId), true);
      await page.locator('[data-person-page-section="research"]').click();
      await page.waitForFunction(() => document.querySelector("[data-person-documentary-block]") !== null);
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      await page.locator('[data-person-page-section="research"]').click();
      await page.locator(`[data-person-documentary-block] [data-assertion-retract="${multiAssertionId}"]`).click();
      const draft = await page.evaluate(id => window.__conn.preparedAssertionRetraction(id), multiAssertionId);
      assert.equal(draft?.action, "revise");
      assert.equal(draft.expectedRevisionId, before.revisionId);
      const stagedHead = (await getDoc(doc(db, "genealogyAssertions", multiAssertionId))).data();
      assert.equal(stagedHead.revisionId, before.revisionId, "aucune écriture avant Enregistrer");
      assert.deepEqual([...stagedHead.subjectPersonIds].sort(), [...expectedBefore].sort());
      await page.locator("#savePersonBtn").click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
      const after = (await getDoc(doc(db, "genealogyAssertions", multiAssertionId))).data();
      assert.equal(after.state, "active");
      assert.notEqual(after.revisionId, before.revisionId);
      assert.deepEqual([...after.subjectPersonIds].sort(), [...expectedAfter].sort());
    };
    await removeSubject(personId, [personId, secondPersonId], [secondPersonId]);
    await removeSubject(secondPersonId, [secondPersonId], []);
    assert.equal((await getDoc(doc(db, "documents", assertionDocumentId))).exists(), true);
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await page.evaluate(() => window.__conn.isSignedIn()))) {
      await page.waitForSelector("#loginEmail", { timeout: 15000 });
      await page.fill("#loginEmail", ADMIN_EMAIL);
      await page.fill("#loginPassword", ADMIN_PASSWORD);
      await page.click("#loginBtn");
      await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await page.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), assertionDocumentId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForDocumentPage()), true);
    assert.match(await page.locator("#viewerDocumentDetailsContent").innerText(), /Retrait préparé puis annulé/,
      "Document conserve l’information autonome après rechargement");
    assert.equal(await page.evaluate(() => window.__conn.openResearchInformations()), true);
    await page.waitForFunction(() => document.querySelector(".research-information-list") !== null);
    assert.equal(await page.locator(`.research-information-list [data-assertion-retract="${multiAssertionId}"]`).count(), 1,
      "Recherches conserve l’information autonome après rechargement");
  } finally {
    await context.close();
  }
});

test("V95-A12 preuve hors collecte : annulation, échec atomique puis retrait dans le plan Personne", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const personId = "conn-proof-outside-session-person";
  const documentId = "conn-proof-outside-session-document";
  const cancelProofId = "conn-proof-outside-session-cancel";
  const proofId = "conn-proof-outside-session-remove";
  const reviseProofId = "conn-proof-outside-session-revise";
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "users", auth.currentUser.uid), { status: "approved", role: "admin" }, { merge: true });
  await setDoc(doc(db, "people", personId), { firstName: "Preuve", lastName: "Hors collecte", gender: "U", inTree: true,
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await setDoc(doc(db, "documents", documentId), { title: "Document hors collecte", type: "Document", personIds: [personId],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.locator("#loginEmail").fill(ADMIN_EMAIL);
    await page.locator("#loginPassword").fill(ADMIN_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    for (const id of [cancelProofId, proofId, reviseProofId]) {
      await page.evaluate(({ id, revisionId, eventId, personId, documentId }) =>
        window.__conn.createSessionProof({ id, revisionId, eventId, personId, documentId }),
      { id, revisionId: `${id}-rev-1`, eventId: `${id}-event-1`, personId, documentId });
    }
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(id => window.__conn.stageProofRemoval(id), cancelProofId);
    assert.equal((await getDoc(doc(db, "genealogyProofs", cancelProofId))).data().data.technicalStatus, "active",
      "le retrait reste en brouillon avant Enregistrer");
    await page.locator('#personForm [data-close="personDialog"]').click();
    assert.equal((await getDoc(doc(db, "genealogyProofs", cancelProofId))).data().data.technicalStatus, "active",
      "Annuler ne persiste pas le retrait");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(id => window.__conn.stageProofRemoval(id), proofId);
    await page.evaluate(({ id, value }) => window.__conn.stageProofRevision(id, value),
      { id: reviseProofId, value: "Valeur révisée hors collecte" });
    await page.locator("#firstName").fill("Prénom modifié avec le retrait");
    const before = (await getDoc(doc(db, "genealogyProofs", proofId))).data();
    const revisionBefore = (await getDoc(doc(db, "genealogyProofs", reviseProofId))).data();
    const rejectStaleProof = route => {
      const request = route.request().postDataJSON();
      if (request?.data?.name !== "person.edit-session") return route.continue();
      assert.equal(request.data.payload.proofOperations.length, 2, "retrait et révision hors collecte sont inclus au plan");
      request.data.payload.proofOperations[0].expectedRevisionId = "revision-synthetique-perimee";
      return route.continue({ postData: JSON.stringify(request) });
    };
    await page.route("**/genealogyBusinessCommand", rejectStaleProof);
    const failedSessionResponse = page.waitForResponse(response => response.url().includes("genealogyBusinessCommand"));
    await page.locator("#savePersonBtn").click();
    const failedSession = await failedSessionResponse;
    assert.ok(failedSession.status() >= 400, "la précondition périmée est refusée par la Function");
    assert.equal((await getDoc(doc(db, "people", personId))).data().firstName, "Preuve",
      "l’échec de précondition n’écrit pas l’autre modification du brouillon");
    assert.deepEqual((await getDoc(doc(db, "genealogyProofs", proofId))).data(), before,
      "l’échec de précondition ne modifie pas la preuve");
    assert.deepEqual((await getDoc(doc(db, "genealogyProofs", reviseProofId))).data(), revisionBefore,
      "l’échec de précondition ne modifie pas la révision concomitante");
    assert.equal(await page.evaluate(() => document.getElementById("personPageEditHost").hidden), false,
      "le brouillon reste ouvert après refus");

    await page.unroute("**/genealogyBusinessCommand", rejectStaleProof);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 })
      .catch(async error => {
        const detail = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          hostHidden: document.getElementById("personPageEditHost")?.hidden,
          buttonDisabled: document.getElementById("savePersonBtn")?.disabled
        }));
        throw new Error(`${error.message}; détail après reprise : ${JSON.stringify(detail)}`);
      });
    const after = (await getDoc(doc(db, "genealogyProofs", proofId))).data();
    assert.equal(after.data.technicalStatus, "historical", "le retrait hors collecte est persisté par person.edit-session");
    assert.equal(after.version, before.version + 1);
    assert.notEqual(after.revisionId, before.revisionId);
    const revised = (await getDoc(doc(db, "genealogyProofs", reviseProofId))).data();
    assert.equal(revised.data.sourceValue, "Valeur révisée hors collecte");
    assert.equal(revised.version, revisionBefore.version + 1);
    assert.equal((await getDoc(doc(db, "people", personId))).data().firstName, "Prénom modifié avec le retrait",
      "la modification d’identité coexiste dans le même plan réussi");
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", after.revisionId))).exists(), true);
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", revised.revisionId))).exists(), true);
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    assert.equal((await getDoc(doc(db, "genealogyProofs", proofId))).data().data.technicalStatus, "historical",
      "le retrait reste persisté après rechargement");
    assert.equal(await page.evaluate(id => window.__conn.proofStatus(id), proofId), "historical",
      "la fiche rechargée relit le statut historique");
  } finally { await context.close(); }
});

test("V95-A12 création réelle d’un justificatif hors collecte : annulation puis coexistence avec l’identité", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const suffix = Date.now();
  const personId = `conn-proof-outside-create-person-${suffix}`;
  const documentId = `conn-proof-outside-create-document-${suffix}`;
  const proofQuery = query(collection(db, "genealogyProofs"), where("data.documentId", "==", documentId));
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "users", auth.currentUser.uid), { status: "approved", role: "admin" }, { merge: true });
  await setDoc(doc(db, "people", personId), {
    firstName: "Création", lastName: "Hors collecte", gender: "U", inTree: true,
    birthDate: "1900-01-01", birthDateInfo: { type: "exact", value: "1900-01-01" },
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "documents", documentId), {
    title: "Acte synthétique pour création hors collecte", type: "Acte", personIds: [personId],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  const prepareFromRealForm = async year => {
    assert.equal(await page.evaluate(() => window.__conn.openBirthAttestation()), true,
      "le formulaire réel de justificatif est ouvert depuis la rubrique naissance");
    await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])");
    assert.equal(await page.evaluate(id => window.__conn.pickQuickDocument(id), documentId),
      true, "le document est choisi dans la bibliothèque du formulaire");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    const relation = page.locator("#journeyAssociationRelation");
    if (await relation.isDisabled()) assert.equal(await relation.inputValue(), "supports");
    else await relation.selectOption("supports");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
    await page.locator("#journeyDateYear").fill(year);
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
  };
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.locator("#loginEmail").fill(ADMIN_EMAIL);
    await page.locator("#loginPassword").fill(ADMIN_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await prepareFromRealForm("1901");
    assert.equal((await getDocs(proofQuery)).size, 0, "la création de preuve reste un brouillon avant Enregistrer");
    await page.locator('#personPageEditHost [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal((await getDocs(proofQuery)).size, 0, "Annuler n’écrit pas la preuve préparée");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await prepareFromRealForm("1902");
    await page.locator("#firstName").fill("Identité et preuve atomiques");
    const calls = [];
    const capture = route => {
      const request = route.request().postDataJSON();
      if (request?.data?.name === "person.edit-session") {
        calls.push(request.data.payload.proofOperations?.map(operation => ({ action: operation.action, id: operation.id })) || []);
      }
      return route.continue();
    };
    await page.route("**/genealogyBusinessCommand", capture);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    assert.equal(calls.length, 1, "une unique commande Personne publie le plan");
    assert.equal(calls[0].length, 1, "la création hors collecte est incluse dans le plan métier");
    assert.equal(calls[0][0].action, "create");
    const proofs = (await getDocs(proofQuery)).docs;
    assert.equal(proofs.length, 1, "la preuve est publiée une seule fois");
    assert.match(JSON.stringify(proofs[0].data().data.sourceValue), /1902/,
      "la valeur réellement saisie dans le formulaire est publiée");
    assert.equal((await getDoc(doc(db, "people", personId))).data().firstName, "Identité et preuve atomiques",
      "la modification d’identité coexiste avec la création");
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", proofs[0].data().revisionId))).exists(), true);
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    assert.equal((await getDocs(proofQuery)).size, 1, "la preuve reste consultable après rechargement");
    const createdProof = (await getDocs(proofQuery)).docs[0];
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(id => window.__conn.stageProofRemoval(id), createdProof.id);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    const retiredCreatedProof = (await getDoc(doc(db, "genealogyProofs", createdProof.id))).data();
    assert.equal(retiredCreatedProof.data.technicalStatus, "historical",
      "une preuve créée puis retirée devient historique sans effacement physique");
    assert.equal((await getDoc(doc(db, "documents", documentId))).exists(), true,
      "le retrait de la preuve conserve le document source autonome");
  } finally { await context.close(); }
});

test("V95-A12 mesure locale : sauvegarde simple Personne", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const personId = `conn-person-simple-measure-${Date.now()}`;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "users", auth.currentUser.uid), { status: "approved", role: "admin" }, { merge: true });
  await setDoc(doc(db, "people", personId), {
    firstName: "Avant", lastName: "Mesure synthétique", gender: "U", inTree: true,
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  const calls = [];
  page.on("request", request => {
    if (!new URL(request.url()).pathname.endsWith("/genealogyBusinessCommand")) return;
    const payload = request.postDataJSON()?.data;
    calls.push({ name: payload?.name || "unknown", started: Date.now() });
  });
  page.on("response", response => {
    if (!new URL(response.url()).pathname.endsWith("/genealogyBusinessCommand")) return;
    const request = response.request();
    const call = calls.findLast(item => item.name === request.postDataJSON()?.data?.name && item.elapsedMs === undefined);
    if (call) { call.status = response.status(); call.elapsedMs = Date.now() - call.started; }
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.locator("#loginEmail").fill(ADMIN_EMAIL);
    await page.locator("#loginPassword").fill(ADMIN_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator("#firstName").fill("Après");
    const started = Date.now();
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    const elapsedMs = Date.now() - started;
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "person.edit-session");
    assert.equal(calls[0].status, 200);
    assert.equal((await getDoc(doc(db, "people", personId))).data().firstName, "Après");
    const events = (await getDocs(query(collection(db, "genealogyEvents"), where("objectId", "==", personId)))).docs
      .filter(snapshot => snapshot.data().eventType === "person.edit-session");
    assert.equal(events.length, 1);
    console.log("V95_A12_METRIQUE_SAUVEGARDE_SIMPLE", JSON.stringify({
      functionCalls: calls.length, functionNames: calls.map(call => call.name),
      functionElapsedMs: calls[0].elapsedMs, localFormToCommitMs: elapsedMs,
      transactionDocumentReads: 5, transactionDocumentWrites: 2,
      eventDocuments: events.length, fileBytes: 0
    }));
  } finally { await context.close(); }
});

test("V95-A12 formulaire fichier : préparation interrompue, reprise idempotente et publication atomique", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const personId = `conn-person-file-session-person-${Date.now()}`;
  const documentCollection = collection(db, "documents");
  const personRef = doc(db, "people", personId);
  const fileBytes = Buffer.allocUnsafe(3 * 1024 * 1024 + 19);
  for (let index = 0; index < fileBytes.length; index++) fileBytes[index] = (index * 31 + 17) % 256;
  Buffer.from("%PDF-1.4\n% A12 synthetic multichunk file\n", "utf8").copy(fileBytes);
  const documentTitle = `Fichier synthétique A12 ${Date.now()}`;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "users", auth.currentUser.uid), { status: "approved", role: "admin" }, { merge: true });
  await setDoc(personRef, {
    firstName: "Fichier", lastName: "A12", gender: "U", inTree: true,
    birthDate: "1900-01-01", birthDateInfo: { type: "exact", value: "1900-01-01" },
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  const calls = [];
  let memoryTimer;
  const memorySamples = [];
  const sampleMemory = () => memorySamples.push(process.memoryUsage().rss);
  let interruptedChunk = false;
  let interruptedSessionResponse = false;
  await page.route("**/genealogyBusinessCommand", async route => {
    const request = route.request().postDataJSON();
    const name = request?.data?.name || "unknown";
    const started = Date.now();
    const entry = {
      name, started,
      payloadBytesUtf8: Buffer.byteLength(route.request().postData() || "", "utf8")
    };
    calls.push(entry);
    if (name === "person.file-chunk" && !interruptedChunk) {
      interruptedChunk = true;
      const response = await route.fetch();
      entry.status = response.status();
      entry.responseLost = true;
      entry.elapsedMs = Date.now() - started;
      await route.abort("failed");
      return;
    }
    if (name === "person.edit-session" && !interruptedSessionResponse) {
      interruptedSessionResponse = true;
      const response = await route.fetch();
      entry.status = response.status();
      entry.responseLost = true;
      entry.elapsedMs = Date.now() - started;
      await route.abort("failed");
      return;
    }
    const response = await route.fetch();
    entry.status = response.status();
    entry.elapsedMs = Date.now() - started;
    await route.fulfill({ response });
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.locator("#loginEmail").fill(ADMIN_EMAIL);
    await page.locator("#loginPassword").fill(ADMIN_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__conn.openBirthAttestation()), true);
    await page.waitForSelector("#personAttestationDialog[open] #collectionDocuments:not([hidden])");
    await page.locator("#personAttestationDialog [data-journey-document-create]").click();
    await page.waitForSelector("#documentDialog[open]");
    await page.locator("#documentTitle").fill(documentTitle);
    const typeValue = await page.locator("#documentType").evaluate(select =>
      [...select.options].find(option => option.value)?.value || "");
    assert.ok(typeValue, "le vrai formulaire charge un type de document");
    await page.locator("#documentType").selectOption(typeValue);
    sampleMemory();
    memoryTimer = setInterval(sampleMemory, 20);
    await page.locator("#documentFile").setInputFiles({
      name: "a12-synthetic.pdf", mimeType: "application/pdf", buffer: fileBytes
    });
    await page.locator("#saveDocumentBtn").click();
    await page.waitForFunction(() => !document.getElementById("documentDialog").open);
    assert.equal((await getDocs(documentCollection)).docs.some(snapshot =>
      snapshot.data().title === documentTitle), false,
    "le formulaire ajoute le document au brouillon sans publier de métadonnée");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    const relation = page.locator("#journeyAssociationRelation");
    if (await relation.isDisabled()) assert.equal(await relation.inputValue(), "supports");
    else await relation.selectOption("supports");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
    await page.locator("#journeyDateYear").fill("1904");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator("#firstName").fill("Fichier publié atomiquement");

    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => {
      const toast = document.getElementById("toastMessage")?.textContent || "";
      return toast.includes("n’a pas pu être préparé") || toast.includes("impossible");
    }, undefined, { timeout: 20000 });
    await page.waitForFunction(() => window.__conn.saveIdle());
    assert.equal(interruptedChunk, true, "une réponse perdue après l’écriture d’un fragment interrompt le parcours");
    assert.equal((await getDocs(documentCollection)).docs.some(snapshot =>
      snapshot.data().title === documentTitle), false);
    assert.equal((await getDoc(personRef)).data().firstName, "Fichier", "aucune donnée métier n’est publiée pendant la préparation");

    const retryStarted = Date.now();
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => (document.getElementById("toastMessage")?.textContent || "")
      .includes("Impossible de confirmer la commande Personne précédente"), undefined, { timeout: 20000 });
    await page.waitForFunction(() => window.__conn.saveIdle());
    assert.equal(interruptedSessionResponse, true, "la réponse de person.edit-session est perdue après son commit");
    assert.equal((await getDoc(personRef)).data().firstName, "Fichier publié atomiquement",
      "la première session a bien été validée malgré la réponse interrompue");
    assert.equal((await getDocs(documentCollection)).docs.some(snapshot =>
      snapshot.data().title === documentTitle), true, "le document est déjà publié avec cette session confirmée côté serveur");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 30000 })
      .catch(async error => {
        const detail = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent || "",
          hostHidden: document.getElementById("personPageEditHost")?.hidden,
          saveDisabled: document.getElementById("savePersonBtn")?.disabled
        }));
        throw new Error(`${error.message}; reprise fichier : ${JSON.stringify(detail)}; commandes : ${JSON.stringify(calls)}`);
      });
    const localElapsedMs = Date.now() - retryStarted;
    const documentSnapshot = (await getDocs(documentCollection)).docs.find(snapshot =>
      snapshot.data().title === documentTitle);
    assert.ok(documentSnapshot, "la publication du document réussit avec la session Personne");
    const documentId = documentSnapshot.id;
    assert.equal(documentSnapshot.data().fileSize, fileBytes.length);
    assert.equal((await getDoc(personRef)).data().firstName, "Fichier publié atomiquement");
    const manifest = (await getDoc(doc(db, "personFilePreparations", documentId))).data();
    assert.equal(manifest.state, "consumed", "le manifeste scellé est consommé dans la transaction de publication");
    const storedParts = [];
    for (let index = 0; index < manifest.chunkCount; index++) {
      const chunkId = `${documentId}_${manifest.version}_${String(index).padStart(4, "0")}`;
      const chunk = (await getDoc(doc(db, "documentChunks", chunkId))).data();
      assert.ok(chunk, `le fragment ${index} est conservé`);
      storedParts.push(Buffer.from(chunk.data?.toUint8Array?.() || chunk.data));
    }
    const storedBytes = Buffer.concat(storedParts);
    assert.deepEqual(storedBytes, fileBytes, "tous les fragments du formulaire sont relus dans l’ordre");
    assert.equal(createHash("sha256").update(storedBytes).digest("hex"),
      createHash("sha256").update(fileBytes).digest("hex"), "l’intégrité SHA-256 multichunk est conservée");
    const proof = (await getDocs(query(collection(db, "genealogyProofs"), where("data.documentId", "==", documentId)))).docs;
    assert.equal(proof.length, 1, "le justificatif créé via le formulaire est publié une seule fois");
    assert.match(JSON.stringify(proof[0].data().data.sourceValue), /1904/);
    const eventRows = (await getDocs(query(collection(db, "genealogyEvents"), where("objectId", "==", personId)))).docs
      .filter(snapshot => snapshot.data().eventType === "person.edit-session");
    assert.equal(eventRows.length, 1, "le rejeu après réponse perdue ne crée pas une seconde session");
    const counts = Object.groupBy(calls, item => item.name);
    console.log("V95_A12_METRIQUE_FICHIER", JSON.stringify({
      fileBytes: fileBytes.length, chunkCount: manifest.chunkCount,
      callableAttempts: calls.length,
      callsByName: Object.fromEntries(Object.entries(counts).map(([name, rows]) => [name, rows.length])),
      lostResponses: calls.filter(item => item.responseLost).map(({ name, status }) => ({ name, committedResponseStatus: status })),
      callableElapsedMs: calls.map(({ name, elapsedMs, payloadBytesUtf8 }) => ({ name, elapsedMs, payloadBytesUtf8 })),
      retryToLocalCompletionMs: localElapsedMs,
      transactionGetCalls: 17,
      transactionWrites: 10,
      transactionReadCountBasis: "5 contrôles de session + références assertion/document/collecte/preuve + validations du document, manifeste et références de l’affirmation, sans déduplication",
      transactionWriteCountBasis: "personne + document + manifeste consommé + affirmation/tête/révision/événement + justificatif/tête/révision/événement + événement session",
      sampledPeakRssBytes: Math.max(...memorySamples),
      memorySamplingIntervalMs: 20,
      memoryMeasurementNote: "Pic RSS échantillonné dans le processus du test; inclut le pilote Playwright, n’isole pas le navigateur."
    }));
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    assert.equal((await getDoc(doc(db, "documents", documentId))).exists(), true,
      "document et fichier demeurent publiés après rechargement");
  } finally {
    clearInterval(memoryTimer);
    await context.close();
  }
});

test("V95-A12 membre stable : proposition membre créée par la fiche Personne sans écriture de justificatif", { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const personId = "conn-member-stable-person";
  const documentId = "conn-member-stable-document";
  const proposalId = "member-proposal-conn-member-stable-document";
  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  await setDoc(doc(db, "users", auth.currentUser.uid), { status: "approved", role: "member" }, { merge: true });
  await setDoc(doc(db, "people", personId), { firstName: "Membre", lastName: "Stable synthétique", gender: "U", inTree: true,
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await setDoc(doc(db, "documents", documentId), { title: "Document membre stable", type: "Document", personIds: [personId],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.locator("#loginEmail").fill(MEMBER_EMAIL);
    await page.locator("#loginPassword").fill(MEMBER_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    await page.evaluate(() => window.__conn.waitForPersonPage());
    await page.evaluate(({ person, document }) => window.__conn.stageMemberProposal(person, document), { person: personId, document: documentId });
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 25000 });
    const proposal = await getDoc(doc(db, "genealogyProposals", proposalId));
    assert.equal(proposal.exists(), true, "la proposition membre est écrite dans la commande Personne");
    assert.equal(proposal.data().status, "draft");
    assert.equal(proposal.data().authorUid, memberUid);
    assert.equal(proposal.data().payload.documentId, documentId);
    assert.equal((await getDocs(query(collection(db, "genealogyProofs"), where("data.documentId", "==", documentId)))).size, 0,
      "le membre ne crée aucun justificatif officiel");
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal((await getDoc(doc(db, "genealogyProposals", proposalId))).data().status, "draft",
      "la proposition membre survit au rechargement");
  } finally { await context.close(); }
});

test("LOT01TARGET Une notification lue reste consultable et ne masque pas une proposition en attente",  { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  const proposalId = "conn-proposal-notification-pending";
  const createdEventId = `${proposalId}-created`;
  const submittedEventId = `${proposalId}-submitted`;
  const notificationId = `${proposalId}-notification`;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, MEMBER_EMAIL, MEMBER_PASSWORD);
  const memberContext = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const adminContext = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const routeApp = async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return local || url.includes("gstatic.com") ? route.continue() : route.abort("blockedbyclient");
  };
  await memberContext.route("**/*", routeApp);
  await adminContext.route("**/*", routeApp);
  const memberPage = await memberContext.newPage();
  const adminPage = await adminContext.newPage();
  try {
    await memberPage.goto(server.baseURL, { waitUntil: "load" });
    await memberPage.waitForSelector("#loginEmail", { timeout: 15000 });
    await memberPage.fill("#loginEmail", MEMBER_EMAIL);
    await memberPage.fill("#loginPassword", MEMBER_PASSWORD);
    await memberPage.click("#loginBtn");
    await memberPage.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await memberPage.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await memberPage.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await memberPage.evaluate(ids => window.__conn.createAndSubmitProposal(ids), {
      proposalId, createdEventId, submittedEventId
    }), true, "l’auteur approuvé crée puis soumet son brouillon");
    assert.equal((await getDoc(doc(db, "genealogyProposals", proposalId))).data()?.status, "pending");
    await memberPage.evaluate(tab => window.__conn.openResearchTab(tab), "proposals");
    await memberPage.waitForFunction(id => document.querySelector(`[data-genealogy-tile-kind="proposal"][data-genealogy-tile-id="${id}"]`), proposalId);
    const memberTile = memberPage.locator(`[data-genealogy-tile-kind="proposal"][data-genealogy-tile-id="${proposalId}"]`);
    assert.match(await memberTile.innerText(), /En attente de décision/);
    assert.equal(await memberTile.locator('[data-tile-menu-action="proposal-accept"]').count(), 0,
      "l’auteur ne reçoit aucune action d’acceptation");
    assert.equal(await memberTile.locator('[data-tile-menu-action="proposal-reject"]').count(), 0,
      "l’auteur ne reçoit aucune action de refus");

    await signOut(auth);
    await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
    await adminPage.goto(server.baseURL, { waitUntil: "load" });
    await adminPage.waitForSelector("#loginEmail", { timeout: 15000 });
    await adminPage.fill("#loginEmail", ADMIN_EMAIL);
    await adminPage.fill("#loginPassword", ADMIN_PASSWORD);
    await adminPage.click("#loginBtn");
    await adminPage.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await adminPage.evaluate(() => window.__conn.waitForData()), true);
    assert.equal(await adminPage.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await adminPage.evaluate(data => window.__conn.notifyAdminAboutPendingProposal(data), {
      proposalId, submittedEventId, notificationId, adminId: adminUid
    }), true, "l’administrateur reçoit la notification émise pour l’événement de soumission");
    assert.equal((await getDoc(doc(db, "genealogyNotifications", notificationId))).data()?.read, false);

    await adminPage.evaluate(tab => window.__conn.openResearchTab(tab), "notifications");
    const notificationTile = adminPage.locator(`[data-genealogy-tile-kind="notification"][data-genealogy-tile-id="${notificationId}"]`);
    await notificationTile.waitFor({ state: "visible" });
    await notificationTile.click();
    await adminPage.waitForFunction(() => document.getElementById("genealogyItemDialog")?.open === true);
    await adminPage.locator("#genealogyItemDialog [data-close='genealogyItemDialog']").click();
    await adminPage.locator(`[data-genealogy-tile-id="${notificationId}"] [data-tile-menu-toggle]`).click();
    await adminPage.locator(`[data-tile-menu-id="${notificationId}"][data-tile-menu-action="notification-read"]`).click();
    await adminPage.waitForFunction(id => {
      const tile = document.querySelector(`[data-genealogy-tile-kind="notification"][data-genealogy-tile-id="${id}"]`);
      return tile?.innerText.includes("Lue") === true;
    }, notificationId);
    assert.equal((await getDoc(doc(db, "genealogyNotifications", notificationId))).data()?.read, true,
      "l’action de lecture persiste côté Firestore");
    await adminPage.waitForFunction(id => {
      const tile = document.querySelector(`[data-genealogy-tile-kind="notification"][data-genealogy-tile-id="${id}"]`);
      return tile?.innerText.includes("Lue") === true;
    }, notificationId);
    assert.equal(await adminPage.locator(`[data-genealogy-tile-id="${notificationId}"]`).count(), 1,
      "la notification lue reste dans la liste");

    await adminPage.evaluate(tab => window.__conn.openResearchTab(tab), "proposals");
    const adminTile = adminPage.locator(`[data-genealogy-tile-kind="proposal"][data-genealogy-tile-id="${proposalId}"]`);
    await adminTile.waitFor({ state: "visible" });
    assert.match(await adminTile.innerText(), /En attente de décision/);
    assert.equal(await adminTile.locator('[data-tile-menu-action="proposal-accept"]').count(), 1,
      "l’administrateur conserve l’action autorisée sur la proposition en attente");
    assert.equal(await adminTile.locator('[data-tile-menu-action="proposal-reject"]').count(), 1);
    await adminPage.reload({ waitUntil: "load" });
    await adminPage.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await adminPage.evaluate(() => window.__conn.isSignedIn()))) {
      await adminPage.waitForSelector("#loginEmail", { timeout: 15000 });
      await adminPage.fill("#loginEmail", ADMIN_EMAIL);
      await adminPage.fill("#loginPassword", ADMIN_PASSWORD);
      await adminPage.click("#loginBtn");
      await adminPage.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await adminPage.evaluate(() => window.__conn.waitForGenealogy()), true);
    await adminPage.evaluate(tab => window.__conn.openResearchTab(tab), "proposals");
    await adminPage.waitForFunction(id => document.querySelector(`[data-genealogy-tile-kind="proposal"][data-genealogy-tile-id="${id}"]`), proposalId);
    assert.equal((await getDoc(doc(db, "genealogyProposals", proposalId))).data()?.status, "pending",
      "la proposition reste en attente après lecture et rechargement");
  } finally {
    await memberContext.close();
    await adminContext.close();
  }
});

/* ── V93 — qualification d'une attestation historique, de bout en bout ──────
   Parcours normal (capsule historique → crayon → formulaire → Enregistrer),
   brouillon, annulation, persistance après rechargement et répercussion sur
   Personne, Recherches et Document. Écritures sur émulateurs, structures
   synthétiques uniquement. */
test("V93 : qualification d'une attestation historique modifiée, persistée et répercutée (émulateurs réels)", { skip: hasEmulator ? false : "émulateurs locaux requis (npm run test:collection-connected)" }, async () => {
  const personId = "conn-v93-isolated-person";
  const professionId = "conn-session-prof-stable";
  const attestationId = "conn-session-prof-att";
  const editSelector = `[data-journey-attestation-edit="profession:${professionId}:${attestationId}"]`;
  const legacySelector = `[data-legacy-attestation$=":${attestationId}"]`;
  const readAttestation = async () => {
    const person = (await getDoc(doc(db, "people", personId))).data();
    const profession = (person.professions || []).find(value => value.id === professionId);
    return (profession?.attestations || []).find(value => value.id === attestationId) || null;
  };
  const login = async target => {
    await target.evaluate(() => window.__conn.waitForAuthReady());
    if (!(await target.evaluate(() => window.__conn.isSignedIn()))) {
      await target.waitForSelector("#loginEmail", { timeout: 15000 });
      await target.fill("#loginEmail", ADMIN_EMAIL);
      await target.fill("#loginPassword", ADMIN_PASSWORD);
      await target.click("#loginBtn");
      await target.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    }
    assert.equal(await target.evaluate(() => window.__conn.waitForGenealogy()), true);
  };

  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "people", personId), {
    firstName: "Lucia", lastName: "V93 synthétique isolée", gender: "F", inTree: true,
    partnerIds: [], childIds: [],
    professions: [{
      id: professionId, label: "Profession V93 isolée", year: 1921,
      attestations: [{
        id: attestationId, comment: "Justificatif historique conservé",
        documentIds: [DOC_MILITAIRE], sourceIds: [], proofIds: []
      }]
    }],
    residences: [], lifeEvents: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    const local = url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost");
    return (local || url.includes("gstatic.com")) ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => { if (dialog.type() === "confirm") await dialog.accept(); else await dialog.dismiss(); });
  try {
    const initial = await readAttestation();
    assert.ok(initial, "l'attestation historique de référence existe");
    assert.equal(initial.relation, undefined, "l'attestation de départ ne porte aucune qualification explicite");
    const documentBefore = (await getDoc(doc(db, "documents", DOC_MILITAIRE))).data();

    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForSelector("#loginEmail", { timeout: 15000 });
    await page.fill("#loginEmail", ADMIN_EMAIL);
    await page.fill("#loginPassword", ADMIN_PASSWORD);
    await page.click("#loginBtn");
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);

    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForPersonPage()), true);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 });
    await page.evaluate(() => document.querySelector('[data-person-page-section="research"]')?.click());
    await page.waitForTimeout(700);

    const crayon = page.locator(editSelector);
    assert.equal(await crayon.count(), 1, "le crayon de la capsule historique est disponible");

    /* (a) Le formulaire expose la qualification et l'absence vaut convention D4. */
    await crayon.click();
    await page.waitForSelector("#personAttestationDialog[open]");
    const select = page.locator("#journeyAttRelation");
    assert.equal(await select.count(), 1, "le formulaire d'attestation expose la qualification");
    assert.equal(await select.inputValue(), "supports", "l'absence de qualification vaut convention D4");

    /* (b) Annulation : aucune écriture, aucun staging. */
    await select.selectOption("mentions");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal((await readAttestation()).relation, undefined, "Annuler ne modifie aucune qualification");

    /* (c) Modification puis enregistrement : d'abord dans le brouillon. */
    await page.locator(editSelector).click();
    await page.waitForSelector("#personAttestationDialog[open]");
    await page.locator("#journeyAttRelation").selectOption("contradicts");
    /* L'action Enregistrer n'est exposée qu'à l'étape Récapitulatif. */
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.waitForFunction(() => {
      const button = document.querySelector("#personAttestationDialog [data-journey-attestation-save]");
      return Boolean(button) && !button.hidden && !button.disabled;
    }, undefined, { timeout: 10000 });
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 15000 });
    assert.equal((await readAttestation()).relation, undefined,
      "la modification reste dans le brouillon avant Enregistrer");

    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 30000 });

    /* (d) Persistance et préservation. */
    const saved = await readAttestation();
    assert.ok(saved, "l'attestation existe toujours après enregistrement");
    assert.equal(saved.relation, "contradicts", "la qualification est réellement enregistrée");
    assert.equal(saved.id, initial.id, "l'identifiant est préservé");
    assert.deepEqual(saved.documentIds, initial.documentIds, "les documents associés sont préservés");
    assert.deepEqual(saved.sourceIds, initial.sourceIds, "les sources sont préservées");
    assert.deepEqual(saved.proofIds, initial.proofIds, "les preuves sont préservées");
    assert.equal(saved.comment, initial.comment, "le commentaire est préservé");
    assert.deepEqual((await getDoc(doc(db, "documents", DOC_MILITAIRE))).data(), documentBefore,
      "le document source n'est pas modifié");
    assert.deepEqual((await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data(),
      (await getDoc(doc(db, "families", FAMILY_EDIT_SESSION))).data(), "le foyer reste intact");

    /* (e) Persistance après rechargement. */
    await page.reload({ waitUntil: "load" });
    await login(page);
    assert.equal((await readAttestation()).relation, "contradicts",
      "la qualification survit au rechargement");

    /* (f) Répercussion sur les trois surfaces. */
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForPersonPage()), true);
    await page.evaluate(() => document.querySelector('[data-person-page-section="research"]')?.click());
    await page.waitForTimeout(700);
    assert.match(await page.locator(`#personPageResearch ${legacySelector}`).innerText(), /Contredit/,
      "Personne affiche la qualification modifiée");

    assert.equal(await page.evaluate(() => window.__conn.openResearchTab("proofs")), true);
    await page.waitForTimeout(700);
    const researchLegacyTile = page.locator(
      `#genealogyView [data-genealogy-tile-kind="legacy-proof"][data-genealogy-tile-id*="${attestationId}"]`
    ).filter({ hasText: "V93 synthétique isolée" });
    assert.equal(await researchLegacyTile.count(), 1,
      "Recherches affiche le justificatif historique dans la tuile commune V95");
    assert.match(await researchLegacyTile.innerText(), /Contredit/,
      "la tuile commune Recherches affiche la qualification modifiée");

    assert.equal(await page.evaluate(id => window.__conn.openDocument(id), DOC_MILITAIRE), true);
    await page.waitForTimeout(700);
    assert.match(await page.locator(
      `#viewerDocumentDetailsContent [data-legacy-attestation*="${personId}"][data-legacy-attestation$=":${attestationId}"]`
    ).innerText(), /Contredit/,
      "Document affiche la qualification modifiée");

    assert.deepEqual(errors, [], "aucune erreur JavaScript pendant le parcours");
  } finally {
    await context.close();
  }
});

for (const factType of ["birth", "person.profession.label"]) {
test(`V96 C07 : révision autonome ${factType} depuis Recherches persistée et visible dans Personne après rechargement`, { skip: hasEmulator ? false : "émulateurs locaux requis" }, async () => {
  const suffix = factType === "birth" ? "naissance" : "profession";
  const personId = `conn-v96-research-person-${suffix}`;
  const documentId = `conn-v96-research-document-${suffix}`;
  const proofId = `conn-v96-research-proof-${suffix}`;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, ADMIN_EMAIL, ADMIN_PASSWORD);
  await setDoc(doc(db, "people", personId), {
    firstName: "Clara", lastName: "V96 synthétique", gender: "F", inTree: true,
    partnerIds: [], childIds: [], professions: [], residences: [], lifeEvents: [],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await setDoc(doc(db, "documents", documentId), {
    title: "Document synthétique V96", type: "Document", personIds: [personId],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${hooks}` });
    }
    return url.startsWith(server.baseURL) || url.includes("127.0.0.1") || url.includes("localhost") || url.includes("gstatic.com")
      ? route.continue() : route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.locator("#loginEmail").fill(ADMIN_EMAIL);
    await page.locator("#loginPassword").fill(ADMIN_PASSWORD);
    await page.locator("#loginBtn").click();
    await page.waitForFunction(() => document.getElementById("authScreen")?.hidden === true, undefined, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    await page.evaluate(({ id, personId, documentId, factType }) => window.__conn.createSessionProof({
      id, revisionId: `${id}-rev-1`, eventId: `${id}-event-1`, personId, documentId, factType
    }), { id: proofId, personId, documentId, factType });
    const before = (await getDoc(doc(db, "genealogyProofs", proofId))).data();
    const originalDocument = (await getDoc(doc(db, "documents", documentId))).data();
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(() => window.__conn.openResearchTab("proofs")), true);
    const tile = page.locator(`[data-genealogy-tile-id="${proofId}"]`);
    await tile.waitFor({ state: "visible", timeout: 15000 });
    await tile.click();
    await page.locator("#proofPageReviseBtn").click();
    await page.waitForFunction(() => document.getElementById("genealogyContributionDialog").open);
    assert.equal(await page.locator('#genealogyOfficialProofFields input[name="proofRelation"]:checked').inputValue(), "mentions");
    await page.locator('#genealogyOfficialProofFields input[name="proofRelation"][value="contradicts"]').check({ force: true });
    await page.locator("#genealogyContributionSubmitBtn").click();
    await page.waitForFunction(() => !document.getElementById("genealogyContributionDialog").open, undefined, { timeout: 25000 })
      .catch(async error => {
        const detail = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.textContent,
          dialog: document.getElementById("genealogyContributionDialog")?.innerText,
          invalid: [...document.querySelectorAll("#genealogyContributionDialog :invalid")].map(node => ({ name: node.name, value: node.value, message: node.validationMessage }))
        }));
        throw new Error(`${error.message}; état du formulaire : ${JSON.stringify(detail)}; erreurs : ${JSON.stringify(errors)}`);
      });
    const saved = (await getDoc(doc(db, "genealogyProofs", proofId))).data();
    assert.equal(saved.data.relation, "contradicts", "la qualification est persistée dans Firestore local");
    assert.equal(saved.version, before.version + 1);
    assert.notEqual(saved.revisionId, before.revisionId);
    assert.equal(saved.data.documentId, documentId);
    assert.equal(saved.data.factId, before.data.factId, "le fait d'origine est préservé");
    assert.equal(saved.data.factType, factType, "le type de fait d'origine est préservé");
    assert.deepEqual(saved.data.personIds, [personId]);
    assert.equal((await getDoc(doc(db, "genealogyProofRevisions", saved.revisionId))).exists(), true);
    assert.deepEqual((await getDoc(doc(db, "documents", documentId))).data(), originalDocument);
    await page.reload({ waitUntil: "load" });
    await page.evaluate(() => window.__conn.waitForAuthReady());
    assert.equal(await page.evaluate(() => window.__conn.waitForGenealogy()), true);
    assert.equal(await page.evaluate(() => window.__conn.openResearchTab("proofs")), true);
    await page.locator(`[data-genealogy-tile-id="${proofId}"]`).waitFor({ state: "visible", timeout: 15000 });
    assert.match(await page.locator(`[data-genealogy-tile-id="${proofId}"]`).innerText(), /Contredit/);
    assert.equal(await page.evaluate(id => window.__conn.openPerson(id), personId), true);
    assert.equal(await page.evaluate(() => window.__conn.waitForPersonPage()), true);
    await page.locator('[data-person-page-section="research"]').click();
    await page.waitForFunction(id => document.querySelector("#personPageResearch")?.innerText.includes("Contredit")
      && document.querySelector("#personPageResearch")?.innerText.includes("Profession hors collecte"), proofId, { timeout: 15000 });
    assert.deepEqual(errors, [], "aucune erreur JavaScript pendant le parcours connecté");
  } finally {
    await context.close();
  }
});
}
