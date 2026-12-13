/* Lot 01-F : parcours d'intégration de la collecte documentaire côté interface.
   Chromium ou WebKit headless + serveur statique, sans émulateur : l'enregistrement réel
   reste couvert par les bancs d'émulateurs (test:firestore, test:collection).
   Ce test prouve l'interface : panneau « Informations relevées », ouverture de
   la modale commune depuis la fiche Document, saisie d'une information libre,
   conservation des échecs serveur dans le brouillon (jamais de succès global),
   ergonomie mobile 320/375/390 px. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { ROOT, startStaticServer } from "./helpers.mjs";

const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width=800 height=200><rect width=800 height=200 fill="#b8c9be"/></svg>');

const hooks = `
window.__collectionUiTest = {
  addSuggestionPeople() {
    people = [...people, ...Array.from({ length: 8 }, (_, index) => ({
      id: "collect-suggestion-" + index,
      firstName: "Personne",
      lastName: "Suggérée " + index,
      partnerIds: [],
      childIds: [],
      inTree: true
    }))];
    renderCollectedSubjectResults();
  },
  addDuplicateAndSameNamePeople() {
    const carlo = people.find(record => record.id === "collect-person-fixture");
    people = [...people, { ...carlo }, { ...carlo, id: "collect-person-same-name-fixture", birthDate: "1905" }];
    renderCollectedSubjectResults();
  },
  removeDuplicateAndSameNamePeople() {
    people = people.filter(record => record.id !== "collect-person-same-name-fixture"
      && !(record.id === "collect-person-fixture" && record !== people.find(candidate => candidate.id === "collect-person-fixture")));
  },
  seed() {
    const documentItem = {
      id: "collect-doc-fixture", title: "Dossier militaire fictif de Carlo Rossi",
      type: "Registre matricule", date: "1925-03-02",
      fileName: "matricule.jpg", mimeType: "image/jpeg",
      fileData: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGcP//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAQUCf//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIDAT8kf//Z",
      personIds: ["collect-person-fixture"],
      pages: [{ id: "collect-page-1", label: "Folio 1", photographs: [{ id: "collect-photo-1", preview: { dataUrl: "${svg}" } }] }]
    };
    const longDocument = {
      ...documentItem,
      id: "collect-doc-long-fixture",
      title: "Registre municipal des habitants et des familles de la commune de San Giorgio del Bosco, arrondissement de Turin, année 1925",
      type: "Registre communal des personnes domiciliées",
      fileName: "registre-municipal-san-giorgio-del-bosco-arrondissement-de-turin-1925-folio-0001.jpg",
      personIds: ["collect-person-fixture", "collect-person-second-fixture"]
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
    people = [
      { id: "collect-person-fixture", firstName: "Carlo", lastName: "Rossi", birthDate: "1890", deathDate: "", partnerIds: [], childIds: [], inTree: true, professions: [{ id: "collect-prof-1", label: "Maçon", year: 1931, attestations: [] }] },
      { id: "collect-person-second-fixture", firstName: "Maria", lastName: "Bianchi", birthDate: "1902", deathDate: "1979", partnerIds: [], childIds: [], inTree: true, professions: [] }
    ];
    documents = [documentItem, longDocument];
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
  openDocuments() {
    this.ensureSeed();
    const baseDocument = documents[0];
    documents = [
      ...documents,
      ...Array.from({ length: 18 }, (_, index) => ({
        ...baseDocument,
        id: "collect-menu-fixture-" + (index + 1),
        title: "Document fictif de qualification " + String(index + 1).padStart(2, "0"),
        type: "Pièce de démonstration",
        fileName: "qualification-" + (index + 1) + ".jpg",
        pages: []
      }))
    ];
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    setView("documents");
  },
  removeMenuFixtures() {
    documents = documents.filter(documentItem => !documentItem.id.startsWith("collect-menu-fixture-"));
    setView("documents");
  },
  reopenDocument() {
    this.ensureSeed();
    return openStoredDocument(documents[0], "directory");
  },
  /* Le snapshot Firestore hors ligne vide les collections après le seed :
     re-seeder juste avant chaque interaction (patron document-detail-page). */
  ensureSeed() {
    if (!documents.length || !people.length || !genealogyRecords.genealogyAssertions.length) this.seed();
  },
  async showDocumentResponsivePanel() {
    this.ensureSeed();
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    setView("directory");
    await this.settle();
    await openStoredDocument(documents[0], "directory");
    await this.settle();
    if ($("documentUnifiedLayout").classList.contains("is-details-collapsed")) {
      const toggle = [$("viewerDetailsExpandBtn"), $("viewerDetailsBtn")].find(button => !button.hidden);
      toggle?.click();
    }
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
  personDocumentaryMarkup() {
    const record = personDocumentaryBlockMarkup(people[0]);
    return {
      markup: record,
      rowCount: (record.match(/data-documentary-info-row/g) || []).length,
      documentLink: record.includes('data-view-document="collect-doc-fixture"'),
      documentedOccupation: record.includes("muratore") || record.includes("maçon"),
      officialProfessionUnchanged: people[0]?.professions?.[0]?.label === "Maçon"
    };
  },
  proofPresentation(state) {
    this.seed();
    const associated = genealogyRecords.genealogyProofs[0];
    genealogyCollectionErrors.delete("genealogyProofs");
    if (state === "loading") {
      genealogyCollectionsLoaded.delete("genealogyProofs");
      genealogyRecords.genealogyProofs = [];
    } else {
      genealogyCollectionsLoaded.add("genealogyProofs");
      genealogyRecords.genealogyProofs = state === "empty" ? [] : [associated];
      if (state === "unavailable") genealogyCollectionErrors.set("genealogyProofs", new Error("Erreur de test"));
      if (state === "standalone") {
        genealogyRecords.genealogyProofs.push({
          id: "collect-proof-historic",
          data: { id: "collect-proof-historic", documentId: documents[0].id, factType: "person.profession.label", technicalStatus: "active" }
        });
      }
    }
    renderUnifiedDocumentDetails(documents[0]);
    const sections = [...document.querySelectorAll("#viewerDocumentDetailsContent .document-unified-section")];
    const collection = sections.find(section => section.querySelector("h4")?.textContent === "Informations relevées");
    return {
      subblockTitle: collection?.querySelector(".document-unified-subblock h5")?.textContent || "",
      proofText: collection?.querySelector(".document-unified-subblock")?.textContent.replace(/\s+/g, " ").trim() || "",
      statusRole: collection?.querySelector(".document-unified-subblock [role='status']")?.getAttribute("role") || "",
      linkedInformation: [...(collection?.querySelectorAll("[data-documentary-info-row]") || [])]
        .some(row => row.innerText.includes("Justificatif associé")),
      standaloneCards: collection?.querySelectorAll("[data-unified-proof-card]").length || 0
    };
  },
  resetPresentation() {
    this.seed();
    renderUnifiedDocumentDetails(documents[0]);
  },
  inducedPersonPresentation() {
    this.seed();
    documents[0] = { ...documents[0], personIds: [] };
    genealogyRecords.genealogyProofs = [{
      id: "collect-proof-induced",
      data: {
        id: "collect-proof-induced",
        factId: "fact-collect",
        factType: "occupation",
        personIds: ["collect-person-fixture"],
        documentId: documents[0].id,
        relation: "supports",
        sourceValue: "Maçon",
        technicalStatus: "active"
      }
    }, {
      id: "collect-proof-induced-second-person",
      data: {
        id: "collect-proof-induced-second-person",
        factId: "fact-collect-second-person",
        factType: "occupation",
        personIds: ["collect-person-second-fixture"],
        documentId: documents[0].id,
        relation: "supports",
        sourceValue: "Archiviste",
        technicalStatus: "active"
      }
    }];
    renderUnifiedDocumentDetails(documents[0]);
    const section = [...document.querySelectorAll("#viewerDocumentDetailsContent .document-unified-section")]
      .find(value => value.querySelector("h4")?.textContent === "Personnes concernées");
    return {
      people: [...(section?.querySelectorAll("[data-unified-person]") || [])].map(button => button.textContent.trim()),
      inducedBadges: section?.querySelectorAll(".document-unified-notice").length || 0,
      manualIds: documents[0].personIds,
      originalDocumentId: documents[0].id,
      originalDocumentExists: documents.some(item => item.id === documents[0].id),
      removalBlocker: documentPersonRemovalBlocker(
        { ...documents[0], personIds: ["collect-person-fixture"] }, []
      )
    };
  },
  removalGuardMatrix() {
    const personId = "collect-person-fixture";
    const documentId = documents[0].id;
    const check = ({ proofs = [], assertions = [], personPatch = {}, familiesOverride = null, ready = true } = {}) => {
      this.seed();
      people = people.map(person => person.id === personId ? { ...person, ...personPatch } : person);
      families = structuredClone(familiesOverride || []);
      genealogyRecords.genealogyProofs = structuredClone(proofs);
      genealogyRecords.genealogyAssertions = structuredClone(assertions);
      if (ready) {
        loadedPeople = loadedFamilies = true;
        genealogyCollectionsLoaded.add("genealogyProofs");
        genealogyCollectionsLoaded.add("genealogyAssertions");
        genealogyCollectionErrors.delete("genealogyProofs");
        genealogyCollectionErrors.delete("genealogyAssertions");
      } else {
        genealogyCollectionsLoaded.delete("genealogyAssertions");
      }
      return documentPersonRemovalBlocker(
        { ...documents[0], personIds: [personId] },
        []
      );
    };
    const recent = check({
      proofs: [{
        id: "collect-proof-recent", data: {
          id: "collect-proof-recent", documentId, personIds: [personId],
          factId: "fact-collect", factType: "occupation", technicalStatus: "active"
        }
      }]
    });
    const historical = check({
      proofs: [{
        id: "collect-proof-historical-independent",
        data: {
          id: "collect-proof-historical-independent", documentId, personIds: [personId],
          technicalStatus: "historical"
        }
      }]
    });
    const autonomous = check({
      proofs: [{
        id: "collect-proof-autonomous", data: {
          id: "collect-proof-autonomous", documentId, personIds: [personId],
          technicalStatus: "active"
        }
      }]
    });
    const information = check({
      assertions: [{
        id: "collect-assertion-dependent", state: "active",
        data: { id: "collect-assertion-dependent", documentId, subjectPersonIds: [personId] }
      }]
    });
    const legacy = check({
      personPatch: {
        birthAttestations: [{
          id: "collect-legacy-attestation", documentIds: [documentId]
        }]
      }
    });
    const family = check({
      familiesOverride: [{
        id: "collect-dependent-family", partnerIds: [personId],
        marriageAttestations: [{ id: "collect-family-attestation", documentIds: [documentId] }]
      }]
    });
    const manualIndependent = check();
    const incompleteSnapshot = check({ ready: false });
    return { recent, historical, autonomous, information, legacy, family, manualIndependent, incompleteSnapshot };
  },
  async submitBlockedRemovalAndReload() {
    this.seed();
    const personId = "collect-person-fixture";
    const documentId = documents[0].id;
    genealogyRecords.genealogyProofs = [{
      id: "collect-r68-historic-proof",
      data: {
        id: "collect-r68-historic-proof", documentId, personIds: [personId],
        technicalStatus: "historical"
      }
    }];
    const persistedSyntheticState = {
      document: structuredClone(documents[0]),
      proofs: structuredClone(genealogyRecords.genealogyProofs)
    };
    localStorage.setItem("r68-synthetic-persisted-state", JSON.stringify(persistedSyntheticState));
    openDocument(documents[0]);
    documentPeoplePicker.setSelected([]);
    let formSubmissions = 0;
    $("documentForm").addEventListener("submit", () => { formSubmissions += 1; }, { once: true });
    $("saveDocumentBtn").click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const submitted = {
      personIds: [...documents[0].personIds],
      toast: $("toastMessage").textContent,
      dialogOpen: $("documentDialog").open,
      formSubmissions,
      saveButtonEnabled: !$("saveDocumentBtn").disabled,
      persistedPersonIds: JSON.parse(localStorage.getItem("r68-synthetic-persisted-state")).document.personIds
    };
    $("documentDialog").close();
    /* Rechargement de l’état réellement enregistré par l’adapter synthétique :
       ce n’est ni une relecture Firestore, ni une réinitialisation du fixture. */
    const savedState = JSON.parse(localStorage.getItem("r68-synthetic-persisted-state"));
    this.seed();
    documents = documents.map(item => item.id === savedState.document.id ? savedState.document : item);
    genealogyRecords.genealogyProofs = savedState.proofs;
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    setView("directory");
    openStoredDocument(documents[0], "directory");
    const result = {
      submitted,
      reloadedPersonIds: [...documents[0].personIds],
      blockerAfterReload: documentPersonRemovalBlocker(documents[0], []),
      reloadedHistoricalProof: genealogyRecords.genealogyProofs.some(item =>
        item.id === "collect-r68-historic-proof" && item.data.technicalStatus === "historical")
    };
    localStorage.removeItem("r68-synthetic-persisted-state");
    return result;
  },
  openResearch() {
    this.seed();
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    setView("genealogy");
    renderGenealogyWorkspace();
  },
  openResearchWithLegacyTile() {
    this.seed();
    people[1] = {
      ...people[1],
      firstName: "Maria Teresa Lucia",
      lastName: "Bianchi della Valle di San Giorgio"
    };
    people[0].lifeEvents = [{
      id: "collect-legacy-event",
      kind: "military",
      label: "Service militaire",
      attestations: [{
        id: "collect-legacy-attestation",
        date: { type: "year", year: 1925 },
        documentIds: [documents[1].id],
        sourceIds: [],
        proofIds: []
      }]
    }];
    genealogyRecords.genealogyProofs.push({
      id: "collect-proof-multiple-fixture",
      data: {
        id: "collect-proof-multiple-fixture",
        factId: "fact-collect-multiple",
        factType: "occupation",
        personIds: ["collect-person-fixture", "collect-person-second-fixture"],
        documentId: documents[1].id,
        relation: "custom-invalid",
        scope: "partial",
        sourceValue: "Valeur avec des personnes multiples",
        technicalStatus: "active"
      }
    }, {
      id: "collect-proof-archived-fixture",
      data: {
        id: "collect-proof-archived-fixture",
        factId: "fact-collect-multiple",
        factType: "occupation",
        personIds: ["collect-person-fixture"],
        documentId: documents[1].id,
        relation: "supports",
        sourceValue: "Ancienne version archivée",
        technicalStatus: "historical"
      }
    }, {
      id: "collect-proof-unassociated-fixture",
      data: {
        id: "collect-proof-unassociated-fixture",
        factId: "fact-collect-unassociated",
        factType: "free-text",
        personIds: [],
        documentId: "",
        relation: "contradicts",
        sourceValue: "Valeur autonome",
        technicalStatus: "active"
      }
    });
    genealogyRecords.genealogyFacts.push({
      id: "fact-collect-multiple",
      data: { id: "fact-collect-multiple", factType: "profession", subjectKind: "person", subjectId: "collect-person-fixture" }
    });
    for (const key of Object.keys(researchProofFilters)) researchProofFilters[key] = "";
    activeResearchTab = "informations";
    researchHistoricalAssertionId = "";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    setView("genealogy");
    renderGenealogyWorkspace();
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
      sections: [...dialog.querySelectorAll(".collected-step-heading h4, .collected-step > h4")].map(title => title.textContent.trim()),
      activeStep: dialog.querySelector("[data-collection-step].active")?.dataset.collectionStep || "",
      visibleSteps: [...dialog.querySelectorAll("[data-collected-section]:not([hidden])")].map(section => section.dataset.collectedSection),
      hasIndependentReconciliationsSection: Boolean(dialog.querySelector("details[data-collected-section=reconciliations]")),
      recordActionVisible: Boolean(dialog.querySelector('[data-collected-action="record"]')),
      justifyActionVisible: Boolean(dialog.querySelector('[data-collected-action="justify"]')),
      recordPanelHidden: dialog.querySelector('[data-collection-action-panel="record"]')?.hidden ?? null,
      justifyPanelHidden: dialog.querySelector('[data-collection-action-panel="justify"]')?.hidden ?? null,
      suggestionsOpen: dialog.querySelector("details[data-collected-suggestions]")?.open ?? null,
      suggestions: [...dialog.querySelectorAll("[data-collected-suggest]")].map(button => button.textContent.trim()),
      kindOptions: [...(document.getElementById("collectedComposerKind")?.options || [])].map(option => option.text),
      hasFreeLabelField: Boolean(document.querySelector("[data-collected-free-label]")),
      freeLabelVisible: (() => { const field = document.querySelector("[data-collected-free-label]"); return field ? !field.classList.contains("hidden") : false; })(),
      kindHidden: document.querySelector(".collected-field--kind")?.classList.contains("hidden") || false,
      valueLabel: document.querySelector("label[for='collectedComposerValue']")?.textContent.trim() || "",
      subjectPrompt: document.querySelector(".collected-subjects legend")?.textContent.replace(/\\s+/g, " ").trim() || "",
      selectedSubjects: [...document.querySelectorAll("[data-collected-subject-pick].is-selected .attestation-association-copy strong")].map(node => node.textContent.trim()),
      contextSubjectRows: [...document.querySelectorAll("[data-collected-subject-pick]")].map(node => ({
        label: node.querySelector(".attestation-association-copy strong")?.textContent.trim() || "",
        detail: node.querySelector(".attestation-association-copy small")?.textContent.trim() || "",
        selected: node.getAttribute("aria-pressed") === "true"
      })),
      selectedDocumentCount: document.querySelectorAll("#journeyDocumentSelection [data-journey-document-remove]").length,
      selectedDocumentIds: [...document.querySelectorAll("#journeyDocumentSelection [data-journey-document-remove]")]
        .map(button => button.getAttribute("data-journey-document-remove")),
      draftAssociations: journeyAttestationDraft.associations.map(item => ({
        key: item.key, documentId: item.documentId, factType: item.factType
      })),
      suggestedSubjects: [...document.querySelectorAll("[data-collected-subject-suggest]")].map(node => node.textContent.trim()),
      composerAddLabel: dialog.querySelector("[data-collected-add]")?.textContent.trim() || "",
      itemsSummary: document.getElementById("collectedSummaryText")?.textContent || "",
      documentOptions: [...(document.getElementById("collectedComposerDocument")?.options || [])].map(option => option.text),
      emptyListMessage: document.getElementById("collectedPreparedItemsEmpty")?.textContent.trim() || "",
      items: [...dialog.querySelectorAll("#collectionInformations [data-collected-item]")].map(card => card.innerText.replace(/\\s+/g, " ").trim())
    };
  },
  pickFreeKind() {
    const select = document.getElementById("collectedComposerKind");
    select.value = "free-text";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  },
  pickKind(kind) {
    const select = document.getElementById("collectedComposerKind");
    select.value = kind;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  },
  actionState() {
    return {
      recordPressed: document.querySelector('[data-collected-action="record"]')?.getAttribute("aria-pressed"),
      justifyPressed: document.querySelector('[data-collected-action="justify"]')?.getAttribute("aria-pressed"),
      recordHidden: document.querySelector('[data-collection-action-panel="record"]')?.hidden ?? null,
      justifyHidden: document.querySelector('[data-collection-action-panel="justify"]')?.hidden ?? null,
      saveDisabled: document.querySelector("[data-journey-attestation-save]")?.disabled ?? null,
      relation: document.getElementById("journeyAssociationRelation")?.value || ""
    };
  },
  justificationContext() {
    const fact = document.getElementById("journeyAssociationFact");
    const type = document.getElementById("journeyAssociationType");
    return {
      options: [...(fact?.options || [])].filter(option => option.value).map(option => ({ value: option.value, label: option.textContent.trim() })),
      typeOptions: [...(type?.options || [])].filter(option => option.value).map(option => ({ value: option.value, label: option.textContent.trim() })),
      selectedType: type?.value || "",
      selectedFact: fact?.value || "",
      selectedSubjectKey: journeyAttestationDraft.composerSubject || "",
      selectedSubjectLabel: journeySubjectLabel(journeyAttestationDraft.composerSubject),
      subject: document.getElementById("journeyAssociationSubjectSearch")?.value || "",
      source: document.getElementById("journeySourceValue")?.value || "",
      relation: document.getElementById("journeyAssociationRelation")?.value || "",
      referenceDateVisible: !document.querySelector("[data-journey-reference-date]")?.hidden,
      relationDetailsVisible: !document.querySelector("[data-journey-relation-block]")?.hidden,
      dialogOpen: document.getElementById("personAttestationDialog")?.open || false,
      selectedDocuments: document.querySelectorAll("#journeyDocumentSelection [data-journey-document-remove]").length,
      panelHtml: document.getElementById("journeyInfoPanel")?.innerText || ""
    };
  },
  pickSuggestion(key) {
    document.querySelector('[data-collected-suggest="' + key + '"]')?.click();
  },
  startRecording() {
    document.querySelector('[data-collection-step="informations"]')?.click();
    document.querySelector('[data-collected-action="record"]')?.click();
  },
  toastInDialog() {
    toast("Notification de test", "warning");
    const element = document.getElementById("toast");
    element.style.pointerEvents = "auto";
    const rect = element.getBoundingClientRect();
    const footer = document.querySelector("#personAttestationDialogActions").getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    element.style.pointerEvents = "";
    return {
      parentIsDialog: element.parentElement === document.getElementById("personAttestationDialog"),
      type: element.dataset.type,
      hitToast: Boolean(hit && (hit === element || element.contains(hit))),
      visible: getComputedStyle(element).display !== "none" && rect.width > 0 && rect.height > 0,
      clearsFooter: rect.bottom <= footer.top,
      footerGap: Math.round(footer.top - rect.bottom)
    };
  },
  visualStyles() {
    const dialog = document.getElementById("personAttestationDialog");
    const body = dialog.querySelector(".person-attestation-modal-body");
    const block = dialog.querySelector(".collection-functional-block");
    const panel = dialog.querySelector(".collection-functional-block > .attestation-form-panel");
    const field = dialog.querySelector(".collection-functional-block .field");
    const selectedDocs = dialog.querySelector(".attestation-selected-docs");
    const selectedTile = dialog.querySelector(".attestation-selected-docs .attestation-document-chip");
    const activeStep = dialog.querySelector(".collected-step-nav .active");
    const resolveColor = name => {
      const probe = document.createElement("span");
      probe.style.color = "var(" + name + ")";
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const resolveCollectionColor = name => {
      const probe = document.createElement("span");
      probe.style.color = "var(" + name + ")";
      dialog.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const dialogStyle = getComputedStyle(dialog);
    const bodyStyle = getComputedStyle(body);
    const blockStyle = block ? getComputedStyle(block) : null;
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const fieldStyle = field ? getComputedStyle(field) : null;
    const stepStyle = activeStep ? getComputedStyle(activeStep) : null;
    const rect = dialog.getBoundingClientRect();
    return {
      dialogBackground: dialogStyle.backgroundColor,
      surfaceToken: resolveColor("--color-surface"),
      surfaceSoftToken: resolveColor("--color-surface-soft"),
      surfaceMutedToken: resolveColor("--color-surface-muted"),
      surfaceRaisedToken: resolveColor("--color-surface-raised"),
      collectionN1: resolveCollectionColor("--collection-n1"),
      collectionN2: resolveCollectionColor("--collection-n2"),
      collectionN3: resolveCollectionColor("--collection-n3"),
      dialogBorderColor: dialogStyle.borderTopColor,
      borderToken: resolveColor("--color-border-subtle"),
      standardBorderToken: resolveColor("--color-border"),
      bodyBackground: bodyStyle.backgroundColor,
      headerBackground: getComputedStyle(dialog.querySelector(".modal-head")).backgroundColor,
      footerBackground: getComputedStyle(dialog.querySelector(".modal-actions")).backgroundColor,
      functionalBlockBackground: blockStyle?.backgroundColor || "",
      functionalBlockBorder: blockStyle?.borderTopColor || "",
      innerPanelBackground: panelStyle?.backgroundColor || "",
      controlBackground: fieldStyle?.backgroundColor || "",
      selectedDocsBackground: selectedDocs ? getComputedStyle(selectedDocs).backgroundColor : "",
      documentPanelBackground: dialog.querySelector(".attestation-doc-panel") ? getComputedStyle(dialog.querySelector(".attestation-doc-panel")).backgroundColor : "",
      documentPanelBackgrounds: [...dialog.querySelectorAll(".attestation-doc-panel")].map(panel => getComputedStyle(panel).backgroundColor),
      preparedCountBackground: dialog.querySelector("#collectedPreparedItemsCount") ? getComputedStyle(dialog.querySelector("#collectedPreparedItemsCount")).backgroundColor : "",
      selectedCountBackground: dialog.querySelector("#journeySelectedCount") ? getComputedStyle(dialog.querySelector("#journeySelectedCount")).backgroundColor : "",
      selectedTileBackground: selectedTile ? getComputedStyle(selectedTile).backgroundColor : "",
      activeStepBackground: stepStyle?.backgroundColor || "",
      navBackground: getComputedStyle(dialog.querySelector(".collected-step-nav")).backgroundColor,
      navWidths: [...dialog.querySelectorAll(".collected-step-nav .person-section-tab")].map(tab => Math.round(tab.getBoundingClientRect().width)),
      navDividers: [...dialog.querySelectorAll(".collected-step-nav .person-section-tab:not(:first-child)")].map(tab => getComputedStyle(tab, "::before").backgroundColor),
      navDividerWidths: [...dialog.querySelectorAll(".collected-step-nav .person-section-tab:not(:first-child)")].map(tab => getComputedStyle(tab, "::before").width),
      navDividerHeights: [...dialog.querySelectorAll(".collected-step-nav .person-section-tab:not(:first-child)")].map(tab => getComputedStyle(tab, "::before").height),
      brandSoftToken: resolveColor("--color-brand-soft"),
      dialogWidth: Math.round(rect.width),
      dialogHeight: Math.round(rect.height)
    };
  },
  collectionFormTitleStyle() {
    const title = [...document.querySelectorAll("#personAttestationDialog .collection-form-title")]
      .find(candidate => candidate.getBoundingClientRect().width > 0);
    const close = title?.parentElement.querySelector(".attestation-panel-close");
    if (!title) return null;
    const style = getComputedStyle(title);
    const closeStyle = close ? getComputedStyle(close) : null;
    return {
      text: title.textContent.trim(),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      lineHeight: style.lineHeight,
      margin: style.margin,
      textAlign: style.textAlign,
      closeBackground: closeStyle?.backgroundColor || "",
      closeBorder: closeStyle?.borderTopColor || "",
      closeHeight: close ? Math.round(close.getBoundingClientRect().height) : 0
    };
  },
  showContextualCommentPreview(documentCount = 2) {
    const previous = {
      contextualMode: journeyEditor?.contextualMode,
      associations: journeyAttestationDraft.associations,
      contextualComments: journeyAttestationDraft.contextualComments,
      documentIds: journeyAttestationDraft.documentIds,
      step: journeyAttestationDraft.step
    };
    journeyEditor.contextualMode = true;
    journeyAttestationDraft.documentIds = documents.slice(0, documentCount).map(record => record.id);
    journeyAttestationDraft.associations = journeyAttestationDraft.documentIds.map(documentId => ({ documentId }));
    journeyAttestationDraft.contextualComments = {};
    journeyAttestationDraft.step = "summary";
    const formRoot = document.createElement("div");
    formRoot.innerHTML = journeyAttestationFormMarkup(null, null, null, { documentMode: true });
    const form = formRoot.firstElementChild;
    form?.querySelector(".life-journey-form-actions")?.remove();
    $("personAttestationDialogBody").replaceChildren(form);
    refreshCollectionNavigation();
    return previous;
  },
  restoreContextualCommentPreview(previous) {
    journeyEditor.contextualMode = previous.contextualMode;
    journeyAttestationDraft.associations = previous.associations;
    journeyAttestationDraft.contextualComments = previous.contextualComments;
    journeyAttestationDraft.documentIds = previous.documentIds;
    journeyAttestationDraft.step = previous.step;
    const formRoot = document.createElement("div");
    formRoot.innerHTML = journeyAttestationFormMarkup(null, null, null, { documentMode: true });
    const form = formRoot.firstElementChild;
    form?.querySelector(".life-journey-form-actions")?.remove();
    $("personAttestationDialogBody").replaceChildren(form);
    refreshCollectionNavigation();
  },
  contextualCommentValues() {
    return journeyAttestationDraft.documentIds.map(id => journeyAttestationDraft.contextualComments[id]);
  },
  showPersonDocumentsPreview() {
    const previous = {
      documentMode: journeyEditor.documentMode,
      draft: clonePersonSessionValue(journeyAttestationDraft),
      token: journeyAttestationDraftToken
    };
    journeyEditor.documentMode = false;
    journeyAttestationDraftToken = journeyAttestationDraftTokenFor();
    const root = document.createElement("div");
    root.innerHTML = journeyAttestationFormMarkup(person("collect-person-fixture"), null, null);
    const form = root.firstElementChild;
    form?.querySelector(".life-journey-form-actions")?.remove();
    $("personAttestationDialogBody").replaceChildren(form);
    refreshCollectionNavigation();
    return previous;
  },
  restoreDocumentModePreview(previous) {
    journeyEditor.documentMode = previous.documentMode;
    resetJourneyAttestationDraft(previous.draft);
    journeyAttestationDraftToken = previous.token;
    const root = document.createElement("div");
    root.innerHTML = journeyAttestationFormMarkup(null, null, null);
    const form = root.firstElementChild;
    form?.querySelector(".life-journey-form-actions")?.remove();
    $("personAttestationDialogBody").replaceChildren(form);
    refreshCollectionNavigation();
  },
  summaryVisualStyles() {
    const blocks = [...document.querySelectorAll("#collectionSummary .collection-summary-block")];
    const item = document.querySelector("#collectionSummary .collected-item");
    if (!blocks.length || !item) return null;
    const block = blocks[0];
    const blockStyle = getComputedStyle(block);
    const itemStyle = getComputedStyle(item);
    return {
      count: blocks.length,
      blockBackground: blockStyle.backgroundColor,
      preparedBlockBackground: getComputedStyle(blocks[1]).backgroundColor,
      commentBlockBackground: getComputedStyle(blocks[2]).backgroundColor,
      itemDisplay: itemStyle.display,
      itemBorderColor: itemStyle.borderTopColor,
      itemBackground: itemStyle.backgroundColor
    };
  },
  actionChoiceStyles() {
    const resolveColor = name => {
      const probe = document.createElement("span");
      probe.style.color = "var(" + name + ")";
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const linearChannel = value => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    const luminance = color => {
      const channels = color.match(/[0-9.]+/g).slice(0, 3).map(Number);
      return 0.2126 * linearChannel(channels[0]) + 0.7152 * linearChannel(channels[1]) + 0.0722 * linearChannel(channels[2]);
    };
    const contrast = (foreground, background) => {
      const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
      return Number(((values[0] + 0.05) / (values[1] + 0.05)).toFixed(2));
    };
    return [...document.querySelectorAll(".collected-action-choice")].map(button => {
      const style = getComputedStyle(button);
      const icon = button.querySelector("svg use");
      const rect = button.getBoundingClientRect();
      return {
        action: button.dataset.collectedAction,
        pressed: button.getAttribute("aria-pressed"),
        background: style.backgroundColor,
        color: style.color,
        border: style.borderTopColor,
        contrast: contrast(style.color, style.backgroundColor),
        focusOutlineStyle: style.outlineStyle,
        focusOutlineWidth: style.outlineWidth,
        focusOutlineColor: style.outlineColor,
        icon: icon?.getAttribute("href") || "",
        iconWidth: Math.round(button.querySelector("svg")?.getBoundingClientRect().width || 0),
        alignItems: style.alignItems,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        longVisible: Boolean(button.querySelector(".collection-action-long")?.getClientRects().length),
        shortVisible: Boolean(button.querySelector(".collection-action-short")?.getClientRects().length),
        longLabel: button.querySelector(".collection-action-long")?.textContent.trim() || "",
        shortLabel: button.querySelector(".collection-action-short")?.textContent.trim() || "",
        parentHidden: button.closest("[data-collected-section]")?.hidden ?? null,
        dialogOpen: document.getElementById("personAttestationDialog")?.open || false,
        dialogRect: (() => {
          const dialogRect = document.getElementById("personAttestationDialog").getBoundingClientRect();
          return { width: Math.round(dialogRect.width), height: Math.round(dialogRect.height) };
        })(),
        surfaceToken: resolveColor("--color-surface"),
        brandSoftToken: resolveColor("--color-brand-soft"),
        brandToken: resolveColor("--color-brand"),
        borderDefaultToken: resolveColor("--color-border"),
        focusToken: resolveColor("--color-focus")
      };
    });
  },
  focusAction(action) {
    const button = document.querySelector('[data-collected-action="' + action + '"]');
    button?.focus({ focusVisible: true });
  },
  blurFocusedControl() {
    document.activeElement?.blur();
  },
  personPickerRows() {
    return [...document.querySelectorAll(
      "#journeySubjectResults [data-journey-subject-pick], #collectionInformations .collection-person-picker [data-collected-subject-pick]"
    )]
      .map(button => ({
        label: button.querySelector(".attestation-association-copy strong")?.textContent.trim() || "",
        selected: button.getAttribute("aria-pressed") === "true",
        icon: button.querySelector(".attestation-pick-check use")?.getAttribute("href") || ""
      }));
  },
  changeSourceDocumentType(type) {
    const record = documents.find(entry => entry.id === "collect-doc-fixture");
    if (!record) return;
    record.type = type;
    renderCollectedSection({ rebuildComposer: true });
  },
  cardLayout() {
    return [...document.querySelectorAll("#collectionInformations [data-collected-item]")].map(card => {
      const rect = card.getBoundingClientRect();
      const contentNode = card.querySelector(".collected-item-content");
      const content = contentNode?.getBoundingClientRect();
      const head = contentNode?.querySelector(".collected-item-head")?.getBoundingClientRect();
      const meta = contentNode?.querySelector(".collected-item-meta")?.getBoundingClientRect();
      const detail = contentNode?.querySelector(".collected-item-detail")?.getBoundingClientRect();
      const actions = card.querySelector(".collected-item-actions")?.getBoundingClientRect();
      return {
        text: card.innerText.replace(/\\s+/g, " ").trim(),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        contentRight: Math.round(content?.right || 0),
        contentBottom: Math.round(content?.bottom || 0),
        headTop: Math.round(head?.top || 0),
        headBottom: Math.round(head?.bottom || 0),
        metaTop: Math.round(meta?.top || 0),
        metaBottom: Math.round(meta?.bottom || 0),
        detailTop: Math.round(detail?.top || 0),
        actionsLeft: Math.round(actions?.left || 0),
        actionsRight: Math.round(actions?.right || 0),
        actionsTop: Math.round(actions?.top || 0),
        overflow: Math.max(card.scrollWidth - card.clientWidth, contentNode.scrollWidth - contentNode.clientWidth),
        status: card.querySelector(".collected-status")?.textContent.trim() || ""
      };
    });
  },
  ensureCollectionOpen() {
    const dialog = document.getElementById("personAttestationDialog");
    if (dialog.open) dialog.close();
    journeyEditor = null;
    openDocumentCollectionDialog(documents[0]?.id);
    return this.modal();
  },
  officialCounts() {
    return {
      assertions: genealogyRecords.genealogyAssertions.length,
      proofs: genealogyRecords.genealogyProofs.length,
      facts: genealogyRecords.genealogyFacts.length
    };
  },
  startJustifying() {
    document.querySelector('[data-collection-step="informations"]')?.click();
    document.querySelector('[data-collected-action="justify"]')?.click();
  },
  resetCollectionAction() {
    journeyAttestationDraft.collectionAction = "";
    journeyAttestationDraft.panel = "";
    renderCollectedSection();
  },
  seedJustificationFixture() {
    journeyAttestationDraft.associations = [{
      key: "v68-mobile-justification",
      documentId: "collect-doc-fixture",
      factType: "occupation",
      sourceValue: "Maçon",
      subjectKind: "person",
      subjectId: "collect-person-fixture",
      personIds: ["collect-person-fixture"],
      relation: "supports"
    }];
    renderCollectedSection();
  },
  resetV69JustificationFixture() {
    journeyAttestationDraft.associations = [];
    renderCollectedSection();
  },
  showSummary() {
    document.querySelector('[data-collection-step="summary"]')?.click();
    return {
      active: document.querySelector("[data-collection-step].active")?.dataset.collectionStep || "",
      disabled: document.querySelector('[data-collection-step="summary"]')?.disabled ?? null,
      visibleSave: (() => { const button = document.querySelector("[data-journey-attestation-save]"); return Boolean(button && !button.hidden); })()
    };
  },
  forceSummaryForV68() {
    journeyAttestationDraft.step = "summary";
    renderCollectionSummary();
    refreshCollectionNavigation();
  },
  showEmptySummaryDocuments() {
    const previous = {
      documentIds: [...journeyAttestationDraft.documentIds],
      associations: journeyAttestationDraft.associations.map(item => ({ ...item })),
      step: journeyAttestationDraft.step
    };
    journeyAttestationDraft.documentIds = [];
    journeyAttestationDraft.associations = [];
    journeyAttestationDraft.step = "summary";
    renderCollectionSummary();
    refreshCollectionNavigation();
    return previous;
  },
  restoreSummaryDocuments(previous) {
    journeyAttestationDraft.documentIds = previous.documentIds;
    journeyAttestationDraft.associations = previous.associations;
    journeyAttestationDraft.step = previous.step;
    renderCollectionSummary();
    refreshCollectionNavigation();
  },
  showEmptyInformationPreview() {
    this.emptyInformationPreview = {
      associations: journeyAttestationDraft.associations.map(item => ({ ...item })),
      states: new Map([...activeDocumentCollectionStates].map(([id, state]) => [id, clonePersonSessionValue(state)]))
    };
    journeyAttestationDraft.associations = [];
    activeDocumentCollectionStates.clear();
    renderCollectedSection();
    return true;
  },
  restoreInformationPreview() {
    const previous = this.emptyInformationPreview;
    this.emptyInformationPreview = null;
    journeyAttestationDraft.associations = previous.associations;
    activeDocumentCollectionStates.clear();
    for (const [id, state] of previous.states) activeDocumentCollectionStates.set(id, state);
    renderCollectedSection();
  },
  collectionState() {
    return {
      step: journeyAttestationDraft.step,
      action: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      justificationDirty: journeyAttestationDraft.justificationDirty,
      composer: collectedComposer && {
        kind: collectedComposer.kind, label: collectedComposer.freeLabel,
        literalValue: collectedComposer.literalValue, editingItemId: collectedComposer.editingItemId,
        dates: collectedComposer.dates
      },
      nextDisabled: document.querySelector("[data-collection-next]")?.disabled ?? true,
      prepared: collectedPreparedCount()
    };
  },
  peopleCount() { return people.length; },
  addHistoricalFixture() {
    const documentId = journeyAttestationDraft.documentIds[0];
    const entry = {
      literalValue: "Valeur témoin initiale",
      normalizedValue: "Forme normalisée historique",
      translation: "Traduction historique",
      interpretation: "Interprétation prudente historique",
      comments: "Commentaire historique",
      subjects: [],
      dates: {
        eventDateInfo: { type: "before", year: 1880 },
        referenceDateInfo: { type: "between", from: "1870", to: "1890" },
        attestedPeriod: { type: "unknown" },
        actDateInfo: { type: "exact", value: "1890-06-12" }
      },
      reference: { pageId: "p. 7", passageId: "ligne 4", transcriptionRevisionId: "fixture-transcription-rev" },
      readingUncertainty: "illegible",
      identificationUncertainty: "uncertain",
      interpretationUncertainty: "uncertain"
    };
    const state = addFreeItem(ensureCollectionState(documentId), {
      label: "Fixture compatibilité V64", kind: "free-text", entry, selected: true,
      makeId: () => "v64-hidden-fields-fixture"
    });
    activeDocumentCollectionStates.set(documentId, state);
    renderCollectedSection();
    return { documentId, itemId: "v64-hidden-fields-fixture" };
  },
  collectionItemEntry(documentId, itemId) {
    const item = activeDocumentCollectionStates.get(documentId)?.items.find(candidate => candidate.id === itemId);
    return item ? structuredClone(item.entry) : null;
  },
  pickPerson(query) {
    const input = document.querySelector("[data-collected-subject-search]");
    if (!input) return false;
    input.focus();
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("[data-collected-subject-pick]")?.click();
    return Boolean(collectedComposer?.subjects?.some(subject => subject.personId && person(subject.personId)));
  },
  addItem({ label, value, normalized }) {
    const setField = (name, val) => {
      const input = document.querySelector(\`[data-collected-field="\${name}"]\`);
      if (!input) return;
      input.value = val;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    if (label !== undefined) setField("freeLabel", label);
    setField("literalValue", value);
    if (normalized) setField("normalizedValue", normalized);
    document.querySelector("[data-collection-next]").click();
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
  /* UX-R31 : deux documents synthétiques supplémentaires — l'un sans aucune
     miniature, l'autre avec des données d'image illisibles (échec de chargement). */
  addThumbnailFixtures() {
    documents = [...documents.filter(record => !["collect-doc-no-thumb-fixture", "collect-doc-broken-thumb-fixture"].includes(record.id)),
      { id: "collect-doc-no-thumb-fixture", title: "Acte sans miniature", type: "Acte de naissance", personIds: ["collect-person-fixture"], pages: [] },
      { id: "collect-doc-broken-thumb-fixture", title: "Acte à miniature illisible", type: "Acte de baptême", personIds: ["collect-person-fixture"],
        fileName: "illisible.jpg", mimeType: "image/jpeg", fileData: "data:image/jpeg;base64,bm90LWFuLWltYWdl", pages: [] }];
    renderJourneyDocumentSelection();
  },
  thumbnailStates(scope) {
    return [...document.querySelectorAll(scope + " .attestation-document-chip")].map(chip => {
      const thumb = chip.querySelector(".attestation-doc-thumb");
      const style = getComputedStyle(thumb);
      const rect = thumb.getBoundingClientRect();
      const image = thumb.tagName === "IMG";
      return {
        label: chip.querySelector(".attestation-association-copy strong")?.textContent.trim() || "",
        tag: thumb.tagName,
        empty: thumb.classList.contains("attestation-doc-thumb--empty"),
        icon: thumb.querySelector("use")?.getAttribute("href") || "",
        complete: image ? thumb.complete : null,
        naturalWidth: image ? thumb.naturalWidth : null,
        naturalHeight: image ? thumb.naturalHeight : null,
        background: style.backgroundColor,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        radius: style.borderTopLeftRadius,
        offsetTop: Math.round(rect.top - chip.getBoundingClientRect().top)
      };
    });
  },
  /* Jetons typographiques resolus dans la modale, pour comparer les styles
     calcules aux references du Design System sans les recopier en dur. */
  collectionTypographyTokens() {
    const dialog = document.getElementById("personAttestationDialog");
    const probe = document.createElement("span");
    probe.style.fontFamily = "var(--font-ui)";
    probe.style.fontSize = "var(--text-md)";
    probe.style.fontWeight = "var(--weight-medium)";
    probe.style.color = "var(--color-brand)";
    dialog.append(probe);
    const ui = getComputedStyle(probe);
    const tokens = { uiFamily: ui.fontFamily, textSize: ui.fontSize, textWeight: ui.fontWeight, brand: ui.color };
    probe.style.fontFamily = "var(--font-display)";
    probe.style.fontSize = "var(--text-lg)";
    probe.style.fontWeight = "var(--weight-semibold)";
    const display = getComputedStyle(probe);
    tokens.displayFamily = display.fontFamily;
    tokens.headingSize = display.fontSize;
    tokens.headingWeight = display.fontWeight;
    probe.remove();
    return tokens;
  },
  collectionTitleStyle(element) {
    if (!element) return null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      text: element.querySelector(".attestation-badge") ? element.firstChild.textContent.trim() : element.textContent.trim(),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      lineHeight: style.lineHeight,
      marginTop: style.marginTop,
      marginRight: style.marginRight,
      marginBottom: style.marginBottom,
      marginLeft: style.marginLeft,
      textAlign: style.textAlign,
      textTransform: style.textTransform,
      overflowWrap: style.overflowWrap,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right
    };
  },
  boxStyle(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      background: style.backgroundColor,
      borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      borderColors: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
      radius: style.borderTopLeftRadius,
      paddings: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right
    };
  },
  summaryLayout() {
    const dialog = document.getElementById("personAttestationDialog");
    const step = dialog.querySelector("#collectionSummary");
    return {
      tokens: this.collectionTypographyTokens(),
      heading: this.collectionTitleStyle(step.querySelector(".collected-step-heading h4")),
      blocks: [...step.querySelectorAll(".collection-summary-block")].map(block => ({
        ...this.boxStyle(block),
        title: this.collectionTitleStyle(block.querySelector(":scope > h5"))
      })),
      documentCount: (() => {
        const count = step.querySelector("#collectionSummaryDocumentCount");
        return count ? { text: count.textContent.trim(), display: getComputedStyle(count).display } : null;
      })(),
      overflow: Math.max(step.scrollWidth - step.clientWidth, dialog.scrollWidth - dialog.clientWidth)
    };
  },
  commentLayout() {
    const dialog = document.getElementById("personAttestationDialog");
    const step = dialog.querySelector("#collectionSummary");
    const host = step.querySelector(".contextual-document-comments");
    const referenceField = dialog.querySelector("#collectionInformations .field:not(textarea)");
    return {
      tokens: this.collectionTypographyTokens(),
      heading: this.collectionTitleStyle(step.querySelector(".collected-step-heading h4")),
      tab: dialog.querySelector('[data-collection-step="summary"]')?.textContent.trim() || "",
      hostGap: host ? getComputedStyle(host).rowGap : "",
      blocks: [...step.querySelectorAll(".collection-document-comment")].map(block => {
        const field = block.querySelector(".attestation-comment-field");
        const label = block.querySelector(".collection-comment-label");
        const fieldStyle = getComputedStyle(field);
        const fieldRect = field.getBoundingClientRect();
        const labelRect = label.getBoundingClientRect();
        const titleRect = block.querySelector(":scope > h5").getBoundingClientRect();
        return {
          ...this.boxStyle(block),
          title: this.collectionTitleStyle(block.querySelector(":scope > h5")),
          label: { text: label?.textContent.trim() || "", for: label?.getAttribute("for") || "", fieldId: field?.id || "" },
          field: {
            background: fieldStyle.backgroundColor,
            borderColors: [fieldStyle.borderTopColor, fieldStyle.borderRightColor, fieldStyle.borderBottomColor, fieldStyle.borderLeftColor],
            radius: fieldStyle.borderTopLeftRadius,
            minHeight: fieldStyle.minHeight,
            height: fieldRect.height
          },
          gaps: { titleToLabel: labelRect.top - titleRect.bottom, labelToField: fieldRect.top - labelRect.bottom },
          titleTop: titleRect.top,
          fieldBottom: fieldRect.bottom
        };
      }),
      referenceFieldRadius: referenceField ? getComputedStyle(referenceField).borderTopLeftRadius : "",
      overflow: Math.max(step.scrollWidth - step.clientWidth, dialog.scrollWidth - dialog.clientWidth)
    };
  },
  /* Parcours contextuel REEL : fiche Personne en modification, puis le vrai
     bouton « Ajouter un justificatif » du Parcours détaillé. */
  async openPersonContextualJourney() {
    const dialog = document.getElementById("personAttestationDialog");
    if (dialog.open) dialog.close();
    this.ensureSeed();
    journeyEditor = null;
    document.activeDocumentCollectionStates = new Map();
    collectedComposer = null;
    resetJourneyAttestationDraft();
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    $("appMain").hidden = false;
    setView("directory");
    await this.settle();
    document.querySelector('#directoryList [data-directory-person="collect-person-fixture"]')?.click();
    await this.settle();
    $("personPageEditBtn")?.click();
    await this.settle();
    return {
      personPageVisible: !$("personDetailView").hidden,
      editHostVisible: !$("personPageEditHost").hidden,
      attestationAddButtons: document.querySelectorAll("#personPageDetailedJourney [data-journey-attestation-add]").length
    };
  },
  assertionDraftAction(id) {
    return personPageEditSession?.assertionDrafts.get(id)?.action || "";
  },
  assertionDraftCount() {
    return personPageEditSession?.assertionDrafts.size || 0;
  },
  personInlineEditing() {
    return personPageInlineEditing;
  },
  assertionCurrentRevision(id) {
    return genealogyRecordData(genealogyRecords.genealogyAssertions.find(item => item.id === id))?.revisionId || "";
  },
  personResearchPresentation() {
    const section = document.getElementById("personGenealogyEvidenceSection");
    const button = document.getElementById("genealogyProposeProofForPersonBtn");
    const tiles = [...(section?.querySelectorAll("#personGenealogyEvidenceList > *") || [])];
    const rect = element => {
      const box = element?.getBoundingClientRect();
      return box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : null;
    };
    return {
      viewportWidth: window.innerWidth,
      sectionHeadings: [...document.querySelectorAll("#personPageEditHost h3, #personGenealogyEvidenceSection h4")]
        .filter(element => element.textContent.trim() === "Recherches").length,
      sectionHeadingInside: section?.querySelector("h4")?.textContent.trim() || "",
      buttonLabel: document.getElementById("proofEntryPointLabel")?.innerText.trim() || "",
      buttonLabelVariants: [...(document.getElementById("proofEntryPointLabel")?.querySelectorAll("span") || [])]
        .map(element => ({ text: element.textContent.trim(), display: getComputedStyle(element).display })),
      buttonIcon: button?.querySelector("svg use")?.getAttribute("href") || "",
      buttonAriaLabel: button?.getAttribute("aria-label") || "",
      buttonBox: rect(button),
      buttonParentBox: rect(button?.parentElement),
      buttonDisplay: button ? getComputedStyle(button).display : "",
      buttonMinHeight: button ? getComputedStyle(button).minHeight : "",
      buttonWidth: button ? getComputedStyle(button).width : "",
      gapAfterTiles: tiles.length && button ? Math.round(button.getBoundingClientRect().top - Math.max(...tiles.map(tile => tile.getBoundingClientRect().bottom))) : null,
      buttonParentClass: button?.parentElement?.className || "",
      sectionBox: rect(section),
      sectionContentWidth: section ? section.clientWidth - parseFloat(getComputedStyle(section).paddingLeft) - parseFloat(getComputedStyle(section).paddingRight) : 0,
      overflow: Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        document.body.scrollWidth - document.body.clientWidth
      )
    };
  },
  closePersonPageEdit() {
    finishPersonPageInlineEdit({ refresh: false, discardDrafts: true });
  },
  contextualJourneyState() {
    return {
      contextualMode: journeyEditor?.contextualMode === true,
      documentMode: journeyEditor?.documentMode === true,
      personDraftMode: journeyEditor?.personDraftMode === true,
      open: document.getElementById("personAttestationDialog").open,
      title: document.getElementById("personAttestationDialogTitle").textContent,
      comments: Object.values(journeyAttestationDraft.contextualComments || {})
    };
  },
  /* Les couleurs des boutons transitent en 180 ms : attendre la fin de la transition. */
  async primaryButtonStates() {
    await new Promise(resolve => setTimeout(resolve, 260));
    return [...document.querySelectorAll("#personAttestationDialog .btn.primary")].map(button => {
      const style = getComputedStyle(button);
      return {
        text: button.textContent.trim(), hidden: button.hidden, disabled: button.disabled,
        visible: button.getClientRects().length > 0,
        background: style.backgroundColor, color: style.color, opacity: style.opacity
      };
    });
  },
  /* Géométrie des séparateurs verticaux de la navigation : position déduite
     des styles calculés du pseudo-élément, confrontée aux boîtes des onglets. */
  navSeparators() {
    const nav = document.querySelector("#personAttestationDialog .collected-step-nav");
    const tabs = [...nav.querySelectorAll("[data-collection-step]")];
    const boxes = tabs.map(tab => tab.getBoundingClientRect());
    return tabs.flatMap((tab, index) => {
      const style = getComputedStyle(tab);
      const before = getComputedStyle(tab, "::before");
      if (index === 0 || !before.content || before.content === "none" || before.width === "auto") return [];
      const box = boxes[index];
      /* Les positions du pseudo-élément sont renvoyées en pixels par le
         navigateur quand la hauteur de l'onglet est connue, sinon en pourcentage. */
      const distance = (value, inner) => value.endsWith("%") ? parseFloat(value) / 100 * inner : parseFloat(value) || 0;
      const innerHeight = box.height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
      const innerWidth = box.width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      const left = box.left + parseFloat(style.borderLeftWidth) + distance(before.left, innerWidth);
      const middle = box.top + parseFloat(style.borderTopWidth) + distance(before.top, innerHeight);
      const height = parseFloat(before.height);
      const separator = { left, right: left + parseFloat(before.width), top: middle - height / 2, bottom: middle + height / 2 };
      return [{
        step: tab.dataset.collectionStep,
        color: before.backgroundColor,
        width: parseFloat(before.width),
        height,
        ...separator,
        tabBox: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height },
        navBox: (() => { const rect = nav.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, height: rect.height }; })(),
        intersectsTab: boxes.some(other => !(separator.right <= other.left || separator.left >= other.right)),
        insideOwnTab: separator.top >= box.top && separator.bottom <= box.bottom,
        clearanceFromPrevious: separator.left - boxes[index - 1].right,
        previousActive: tabs[index - 1].classList.contains("active")
      }];
    });
  },
  waitForAuthStateReady() { return auth.authStateReady(); },
  settle() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
};
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

async function captureCollectionPage(page, name) {
  const v67CaptureDir = process.env.MISSION_001D_V67_CAPTURE_DIR;
  const v66CaptureDir = process.env.MISSION_001D_V66_CAPTURE_DIR;
  const rec24CaptureDir = process.env.LOT01_REC24_CAPTURE_DIR;
  const captureDir = v67CaptureDir || v66CaptureDir || rec24CaptureDir || process.env.LOT01_R02_CAPTURE_DIR || process.env.LOT01_CAPTURE_DIR;
  const captureName = v67CaptureDir && name.startsWith("V66-") ? name.replace(/^V66-/, "V67-after-") : name;
  if (v67CaptureDir && !name.startsWith("V67-") && !name.startsWith("V66-")) return;
  if (v66CaptureDir && !name.startsWith("V66-")) return;
  if (rec24CaptureDir && !name.startsWith("REC24-")) return;
  if (!captureDir || (!rec24CaptureDir && process.env.LOT01_R02_CAPTURE_DIR && !name.startsWith("R02-"))) return;
  mkdirSync(captureDir, { recursive: true });
  await waitForCollectionVisualState(page);
  const toast = page.locator("#toast");
  const shown = await toast.evaluate(element => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return element.classList.contains("show")
      || (style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0.01
        && rect.width > 0 && rect.height > 0);
  }).catch(() => false);
  if (name.startsWith("D07-")) {
    await page.waitForFunction(() => {
      const element = document.getElementById("toast");
      return Boolean(element?.classList.contains("show") && Number(getComputedStyle(element).opacity) >= 0.99);
    }, undefined, { timeout: 3000 });
  }
  if (shown && !name.startsWith("D07-")) {
    await toast.evaluate(element => element.style.setProperty("visibility", "hidden", "important"));
  }
  await page.screenshot({ path: join(captureDir, captureName), fullPage: false });
  if (shown && !name.startsWith("D07-")) {
    await toast.evaluate(element => element.style.removeProperty("visibility"));
  }
}

async function waitForCollectionVisualState(page) {
  await page.waitForFunction(() => {
    const dialog = document.getElementById("personAttestationDialog");
    if (!dialog?.open) return true;
    const dialogRect = dialog.getBoundingClientRect();
    if (Number(getComputedStyle(dialog).opacity) < 0.99 || dialogRect.width <= 0 || dialogRect.height <= 0) return false;
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--color-brand-soft)";
    document.body.append(probe);
    const token = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const activeStep = dialog.querySelector(".collected-step-nav .active");
    const selectedAction = dialog.querySelector(".collected-action-choice[aria-pressed=true]");
    const selectedActionBackground = selectedAction ? getComputedStyle(selectedAction).backgroundColor : "";
    return (!activeStep || getComputedStyle(activeStep).backgroundColor === token)
      && (!selectedAction || selectedActionBackground === token);
  }, undefined, { timeout: 5000 });
}

async function captureHistoricAttestationReference(context) {
  if (!process.env.LOT01_R02_CAPTURE_DIR) return;
  const css = execFileSync("git", ["show", "4d32d13:css/design-system.css"], {
    cwd: ROOT,
    encoding: "utf8"
  });
  const referencePage = await context.newPage();
  await referencePage.setViewportSize({ width: 1440, height: 900 });
  await referencePage.setContent(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>${css}</style></head>
    <body><dialog open id="personAttestationDialog" class="person-dialog person-attestation-dialog">
      <header class="modal-head"><div><h3 id="personAttestationDialogTitle">Ajouter un justificatif</h3><p id="personAttestationDialogContext">Carlo Rossi · Données fictives</p></div></header>
      <div class="person-attestation-modal-body"><div class="life-journey-form attestation-form">
        <section class="attestation-form-section">
          <header class="attestation-section-head"><span class="attestation-section-number" aria-hidden="true">1</span>
            <div class="attestation-section-heading"><h4>Documents justificatifs</h4><p class="attestation-section-desc">Joignez les documents qui servent de justificatif à cette attestation.</p></div>
          </header>
          <div class="attestation-form-panel"><div class="attestation-doc-panels">
            <section class="attestation-doc-panel"><div class="attestation-panel-title-row"><h5>Documents de Carlo Rossi</h5></div>
              <div class="attestation-association-list"><button class="attestation-pick-row is-selected" type="button"><span class="attestation-pick-check">✓</span><span class="attestation-association-copy"><strong>Dossier militaire fictif de Carlo Rossi</strong><small>Registre matricule · 1925</small></span></button></div>
            </section>
            <section class="attestation-doc-panel"><div class="attestation-panel-title-row"><h5>Rechercher dans la bibliothèque</h5></div>
              <input class="field" value="Dossier militaire" aria-label="Titre, type, nom de personne…"><div class="attestation-association-list">
                <button class="attestation-pick-row" type="button"><span class="attestation-pick-check">+</span><span class="attestation-association-copy"><strong>Registre municipal de San Giorgio</strong><small>Registre communal · 1925</small></span></button></div>
            </section>
          </div></div>
        </section>
        <section class="attestation-form-section">
          <header class="attestation-section-head"><span class="attestation-section-number" aria-hidden="true">2</span>
            <div class="attestation-section-heading"><h4>Informations concernées</h4><p class="attestation-section-desc">Précisez ce que chaque document atteste. Vous pouvez sélectionner n’importe quelle personne de l’arbre.</p></div>
          </header>
          <div class="attestation-form-panel"><div class="attestation-panel">
            <div class="attestation-panel-head"><h5>Justifier une information existante</h5></div>
            <div class="attestation-field"><span class="attestation-field-index">1.</span><div class="attestation-field-body"><label class="attestation-field-label">Qui est concerné ?</label><input class="field" value="Carlo Rossi"></div></div>
            <div class="attestation-field-grid"><div class="attestation-field"><span class="attestation-field-index">2.</span><div class="attestation-field-body"><label class="attestation-field-label">Quel fait est rapproché ?</label><select class="field"><option>Profession : Maçon</option></select></div></div>
              <div class="attestation-field"><span class="attestation-field-index">3.</span><div class="attestation-field-body"><label class="attestation-field-label">Par quel document ?</label><select class="field"><option>Dossier militaire fictif de Carlo Rossi</option></select></div></div></div>
          </div></div>
        </section>
      </div></div>
      <footer class="modal-actions"><button class="btn" type="button">Annuler</button><button class="btn primary" type="button">Enregistrer</button></footer>
    </dialog></body></html>`);
  await referencePage.addStyleTag({
    content: "dialog[open] { animation: none !important; opacity: 1 !important; transform: none !important; } dialog::backdrop { animation: none !important; }"
  });
  await referencePage.screenshot({
    path: join(process.env.LOT01_R02_CAPTURE_DIR, "R02-reference-modale-historique-1440x900.png"),
    fullPage: false
  });
  await referencePage.close();
}

async function captureCollectionAt(page, width, height, name, scrollSelector = "") {
  const viewport = page.viewportSize();
  const scrollHost = page.locator("#personAttestationDialog .person-attestation-modal-body");
  const originalScrollTop = await scrollHost.evaluate(element => element.scrollTop).catch(() => null);
  await page.setViewportSize({ width, height });
  await page.evaluate(() => window.__collectionUiTest.settle());
  if (scrollSelector) {
    await page.locator(scrollSelector).scrollIntoViewIfNeeded();
    await page.evaluate(() => window.__collectionUiTest.settle());
  }
  await captureCollectionPage(page, name);
  await page.setViewportSize(viewport);
  if (originalScrollTop !== null) {
    await scrollHost.evaluate((element, top) => { element.scrollTop = top; }, originalScrollTop);
  }
  await page.evaluate(() => window.__collectionUiTest.settle());
}

test("la collecte documentaire est intégrée aux fiches existantes sans nouveau parcours parallèle", async t => {
  const browserName = process.env.LOT01_BROWSER === "webkit" ? "webkit" : "chromium";
  const browserType = browserName === "webkit" ? webkit : chromium;
  let browser;
  try { browser = await browserType.launch({ headless: true }); }
  catch (error) { t.skip(`${browserName} indisponible : ${error.message}`); return; }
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
    const captureDir = process.env.LOT01_R02_CAPTURE_DIR || process.env.LOT01_CAPTURE_DIR;
    if (captureDir) mkdirSync(captureDir, { recursive: true });
    await page.goto(server.baseURL, { waitUntil: "load" });
    await captureHistoricAttestationReference(context);
     await page.evaluate(() => window.__collectionUiTest.waitForAuthStateReady());
    await page.evaluate(() => window.__collectionUiTest.openPage());
    await page.evaluate(() => window.__collectionUiTest.settle());

    await t.test("V95-A — dissociation et suppression globale restent dans le brouillon puis sont abandonnées", async () => {
      const captureDir = process.env.V95_CAPTURE_DIR;
      if (captureDir) mkdirSync(captureDir, { recursive: true });
      await page.evaluate(() => window.__collectionUiTest.openPersonContextualJourney());
      const associationButton = page.locator('[data-assertion-retract="collect-assertion-1"][data-assertion-context="person"]');
      assert.equal(await associationButton.count(), 1, "Retirer est une action distincte");
      if (captureDir) {
        await associationButton.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(captureDir, "V95-A-person-actions.png"), animations: "disabled" });
      }
      await associationButton.click();
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionDraftAction("collect-assertion-1")), "revise",
        "Retirer prépare uniquement la dissociation");
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionCurrentRevision("collect-assertion-1")),
        "collect-assertion-1-rev", "aucune écriture n’a lieu avant Enregistrer");
      await page.locator('[data-close="personDialog"]').filter({ hasText: "Annuler" }).click();
      await page.waitForFunction(() => !window.__collectionUiTest.personInlineEditing());
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionCurrentRevision("collect-assertion-1")),
        "collect-assertion-1-rev", "Annuler abandonne la dissociation préparée");

      await page.evaluate(() => window.__collectionUiTest.openPersonContextualJourney());
      const deleteButton = page.locator('[data-assertion-delete="collect-assertion-1"][data-assertion-context="person"]');
      assert.equal(await deleteButton.count(), 1, "Supprimer est présenté séparément de Retirer");
      await deleteButton.click();
      assert.match(await page.locator("#documentaryRetractionMessage").innerText(), /tous les espaces actifs/);
      if (captureDir) await page.screenshot({ path: join(captureDir, "V95-A-confirmation-global.png"), animations: "disabled" });
      await page.locator("#documentaryRetractionDialog").getByRole("button", { name: "Annuler", exact: true }).click();
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionDraftCount()), 0,
        "fermer la confirmation n’enregistre ni ne prépare la suppression");
      await deleteButton.click();
      await page.locator("#documentaryRetractionConfirmBtn").click();
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionDraftAction("collect-assertion-1")), "retract",
        "la confirmation ne fait que préparer la suppression globale");
      if (captureDir) await page.screenshot({ path: join(captureDir, "V96-C01-suppression-preparee.png"), animations: "disabled" });
      assert.match(await page.locator("[data-person-documentary-block]").innerText(), /Suppression préparée — à enregistrer avec la fiche/,
        "la suppression globale préparée porte son libellé propre, distinct du retrait par dissociation");
      assert.doesNotMatch(await page.locator("[data-person-documentary-block]").innerText(), /Retrait préparé — à enregistrer avec la fiche/,
        "le libellé de retrait n’est pas utilisé pour la suppression globale");
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionCurrentRevision("collect-assertion-1")),
        "collect-assertion-1-rev", "la confirmation ne produit aucune écriture métier");
      await page.locator('[data-close="personDialog"]').filter({ hasText: "Annuler" }).click();
      await page.waitForFunction(() => !window.__collectionUiTest.personInlineEditing());
      assert.equal(await page.evaluate(() => window.__collectionUiTest.assertionCurrentRevision("collect-assertion-1")),
        "collect-assertion-1-rev", "Annuler la fiche abandonne la suppression globale confirmée");
    });

    await t.test("V95-B — tuiles communes historiques et modernes, modes, détails et responsive", async () => {
      await page.evaluate(() => window.__collectionUiTest.openResearchWithLegacyTile());
      await page.locator('[data-research-tab="proofs"]').click();
      const tiles = page.locator(".research-proof-tile");
      assert.equal(await tiles.count(), 4, "un jeu mixte regroupe trois preuves modernes et une historique");
      assert.equal(await page.locator('[data-genealogy-tile-id="collect-proof-archived-fixture"]').count(), 0,
        "une ancienne révision moderne archivée n’est pas réintroduite dans les justificatifs actifs");
      const tabCount = page.locator('[data-research-count="proofs"]');
      assert.equal((await tabCount.innerText()).trim(), "4", "le compteur inclut les justificatifs actifs et historiques visibles");
      await page.locator('[data-proof-filter="person"]').selectOption("collect-person-fixture");
      assert.equal(await tiles.count(), 3, "le filtre personne conserve ses résultats modernes et historiques associés");
      assert.equal((await page.locator("#genealogyStatus").innerText()).trim(), "3 justificatifs");
      assert.equal((await tabCount.innerText()).trim(), "4", "le compteur de l’onglet reste total pendant un filtre");
      await page.locator('[data-proof-filter="person"]').selectOption("");
      await page.locator('[data-proof-filter="document"]').selectOption("collect-doc-long-fixture");
      assert.equal(await tiles.count(), 2, "le filtre document inclut la preuve moderne et l’attestation historique liées");
      await page.locator('[data-proof-filter="document"]').selectOption("");
      await page.locator('[data-proof-filter="fact"]').selectOption("fact-collect-multiple");
      assert.equal(await tiles.count(), 1, "le filtre fait ne fabrique pas d’identifiant pour l’attestation historique");
      await page.locator('[data-proof-filter="fact"]').selectOption("");
      await page.locator('[data-proof-filter="qualification"]').selectOption("supports");
      assert.equal(await tiles.count(), 2, "le filtre qualification conserve les historiques suivant leur convention Confirme");
      await page.locator('[data-proof-filter="qualification"]').selectOption("");
      assert.equal(await tiles.count(), 4, "effacer les filtres restaure la vue complète");
      assert.equal(await page.locator('.research-proof-tile[data-genealogy-tile-kind="legacy-proof"]').count(), 1);
      assert.match(await page.locator('[data-genealogy-tile-id="collect-proof-multiple-fixture"]').innerText(),
        /Valeur avec des personnes multiples/);
      const multiPeople = await page.locator('[data-genealogy-tile-id="collect-proof-multiple-fixture"]').innerText();
      assert.match(multiPeople, /Carlo Rossi/);
       assert.match(multiPeople, /Maria Teresa Lucia Bianchi della Valle di San Giorgio/);
       assert.match(multiPeople, /custom-invalid/, "une qualification explicite invalide reste signalée");
       assert.doesNotMatch(multiPeople, /Portée|partial/, "la portée n’est pas répétée sur la tuile");
       assert.equal(await page.locator('[data-genealogy-tile-id="collect-proof-unassociated-fixture"] .research-proof-tile-people').innerText(),
         "", "une preuve sans personne ne reçoit pas de personne fictive ou de mention trompeuse");
      assert.match(await page.locator('[data-genealogy-tile-id="collect-proof-unassociated-fixture"]').innerText(),
        /Aucun document associé/);

      for (const mode of ["cards", "list"]) {
        await page.locator(`[data-genealogy-display-mode="${mode}"]`).click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        const layout = await page.locator("#genealogyResults").evaluate((node, mode) => ({
          mode: node.classList.contains(`research-results--${mode}`),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        }), mode);
        assert.equal(layout.mode, true);
        for (const [width, height] of [[320, 568], [375, 812], [390, 844], [568, 320], [812, 375], [844, 390], [768, 1024], [1024, 768], [1280, 900]]) {
          await page.setViewportSize({ width, height });
          await page.evaluate(() => window.__collectionUiTest.settle());
          const metrics = await page.evaluate(() => {
            const cards = [...document.querySelectorAll(".research-proof-tile")];
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              cards: cards.map(card => {
                const rect = card.getBoundingClientRect();
                const headingRect = card.querySelector(".research-proof-tile-heading").getBoundingClientRect();
                const badgeRect = card.querySelector(".research-proof-tile-footer > :first-child").getBoundingClientRect();
                const chevronRect = card.querySelector(".research-proof-tile-chevron").getBoundingClientRect();
                return {
                  left: rect.left,
                  right: rect.right,
                  height: rect.height, width: rect.width,
                  role: card.getAttribute("role"), tabIndex: card.tabIndex,
                  label: card.getAttribute("aria-label"),
                  chevronHidden: card.querySelector(".research-proof-tile-chevron").getAttribute("aria-hidden"),
                  heading: headingRect.width,
                  headingLeft: headingRect.left,
                  badge: badgeRect.width,
                  badgeLeft: badgeRect.left,
                  chevron: chevronRect.width,
                  chevronLeft: chevronRect.left
                };
              })
            };
          });
          assert.equal(metrics.overflow, 0, `${mode} @${width}px : aucun débordement horizontal`);
          assert.equal(metrics.cards.length, 4);
          for (const card of metrics.cards) {
            assert.ok(card.left >= -1 && card.right <= width + 1, `${mode} @${width}px : tuile dans la fenêtre`);
            assert.ok(card.height >= 44 && card.width >= 44 && card.heading > 0 && card.badge > 0 && card.chevron > 0,
              `${mode} @${width}px : contenu, qualification et chevron visibles`);
            assert.equal(card.role, "button");
            assert.equal(card.tabIndex, 0);
            assert.ok(card.label);
            assert.equal(card.chevronHidden, "true");
            assert.ok(card.chevronLeft > card.badgeLeft, `${mode} @${width}px : chevron à droite du badge`);
            if (mode === "list") {
              assert.ok(card.badgeLeft > card.headingLeft, `${mode} @${width}px : badge en colonne droite`);
            } else {
              assert.ok(card.badgeLeft < card.chevronLeft, `${mode} @${width}px : badge en pied gauche avant le chevron`);
            }
          }
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        const primaryTile = page.locator('.research-proof-tile[data-genealogy-tile-kind="proof"]').first();
        await page.keyboard.press("Tab");
        await primaryTile.focus();
        const focus = await primaryTile.evaluate(node => {
          const style = getComputedStyle(node);
          return { active: document.activeElement === node, outline: style.outlineStyle,
            outlineWidth: parseFloat(style.outlineWidth), shadow: style.boxShadow };
        });
        assert.ok(focus.active && (focus.outline !== "none" && focus.outlineWidth > 0 || focus.shadow !== "none"),
          `${mode} : focus visible sur la tuile`);
        await primaryTile.click({ position: { x: 8, y: 8 } });
        await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
        assert.equal(await page.locator("#proofPageTitle").isVisible(), true,
          `activation de la tuile entière en mode ${mode}`);
        await page.locator("#proofPageBackBtn").click();
        await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('[data-genealogy-display-mode="cards"]').click();
      const cardAlignment = await page.evaluate(() => {
        const tiles = [...document.querySelectorAll("#genealogyResults .research-proof-tile")];
        tiles[0]?.querySelector(".research-proof-tile-heading")?.replaceChildren(
          document.createTextNode("Justificatif ancien de filiation et de résidence communale")
        );
        tiles[1]?.querySelector(".research-proof-tile-heading")?.replaceChildren(
          document.createTextNode("Naissance")
        );
        const rect = (tile, selector) => {
          const value = tile?.querySelector(selector)?.getBoundingClientRect();
          return value ? { top: Math.round(value.top), height: Math.round(value.height) } : null;
        };
        return tiles.slice(0, 2).map(tile => ({
          tile: (() => { const value = tile.getBoundingClientRect(); return { top: Math.round(value.top), height: Math.round(value.height) }; })(),
          heading: rect(tile, ".research-proof-tile-heading"),
          document: rect(tile, ".person-detail-research-document"),
          person: rect(tile, ".research-proof-tile-people"),
          footer: rect(tile, ".research-proof-tile-footer")
        }));
      });
      assert.equal(cardAlignment.length, 2);
      assert.ok(cardAlignment[0].heading.height > cardAlignment[1].heading.height,
        `C05/C06 : scénario réel avec titres de une et deux lignes (${JSON.stringify(cardAlignment)})`);
      for (const zone of ["document", "person", "footer"]) {
        assert.equal(cardAlignment[0][zone].top, cardAlignment[1][zone].top,
          `C06 : zone ${zone} alignée entre titres de hauteurs différentes (${JSON.stringify(cardAlignment)})`);
      }
      assert.equal(cardAlignment[0].tile.height, cardAlignment[1].tile.height,
        `C05 : hauteur homogène sur une même rangée (${JSON.stringify(cardAlignment)})`);
      const captureDir = process.env.V95_CAPTURE_DIR;
      if (captureDir) {
        mkdirSync(captureDir, { recursive: true });
         await page.screenshot({ path: join(captureDir, "V96-C02-C06-justificatifs-grille-mixte.png"), animations: "disabled" });
      }
      const legacyTile = page.locator('.research-proof-tile[data-genealogy-tile-kind="legacy-proof"]');
      await legacyTile.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      assert.match(await page.locator("#proofPageContent").innerText(), /Service militaire/);
      await page.locator("#proofPageBackBtn").click();
      await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);
       const modernTile = page.locator('.research-proof-tile[data-genealogy-tile-id="collect-proof-multiple-fixture"]');
       await modernTile.focus();
       await page.keyboard.press("Space");
       await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
       assert.match(await page.locator("#proofPageContent").innerText(), /Portée du justificatif[\s\S]*Portée partielle/i,
         "la portée masquée sur la tuile reste présente au détail");
      await page.locator("#proofPageBackBtn").click();
      await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);
      if (captureDir) {
        await page.locator('[data-research-tab="proofs"]').click();
        await page.locator('[data-genealogy-display-mode="list"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
         await page.screenshot({ path: join(captureDir, "V96-C02-C06-justificatifs-liste-mixte.png"), animations: "disabled" });
        await page.locator('[data-genealogy-display-mode="cards"]').click();
        await page.setViewportSize({ width: 375, height: 812 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        await page.locator(".research-proof-tile").first().scrollIntoViewIfNeeded();
         await page.screenshot({ path: join(captureDir, "V96-C02-C06-justificatifs-mobile-375.png"), animations: "disabled" });
      }
    });
    if (process.env.V95_B_TARGETED === "1" || process.env.V95_A_TARGETED === "1") return;

    if (process.env.MISSION_001D_V69_TARGETED !== "1") await t.test("V67 — référence V66 de Recherches à la frontière responsive", async () => {
      const observations = [];
      for (const width of [320, 375, 390, 430, 759, 760, 961, 1024, 1180, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => window.__collectionUiTest.openPage());
        await page.evaluate(() => window.__collectionUiTest.openPersonContextualJourney());
        await page.locator("#personGenealogyEvidenceSection").scrollIntoViewIfNeeded();
        await page.evaluate(() => window.__collectionUiTest.settle());
        const presentation = await page.evaluate(() => window.__collectionUiTest.personResearchPresentation());
        observations.push(presentation);
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 1024].includes(width)) {
          mkdirSync(process.env.MISSION_001D_V67_CAPTURE_DIR, { recursive: true });
          await page.screenshot({
            path: join(process.env.MISSION_001D_V67_CAPTURE_DIR, `V67-R36-after-${width}x900.png`),
            fullPage: false
          });
        }
        await page.evaluate(() => window.__collectionUiTest.closePersonPageEdit());
        await page.evaluate(() => window.__collectionUiTest.settle());
      }
      assert.deepEqual(observations.map(item => item.viewportWidth), [320, 375, 390, 430, 759, 760, 961, 1024, 1180, 1440]);
      assert.ok(observations.every(item => item.overflow === 0), "aucun débordement horizontal sur les largeurs de référence");
      assert.ok(observations.slice(0, 5).every(item => item.sectionHeadings === 1), "de 320 à 759 px, la section mobile n’a qu’un titre Recherches");
      assert.ok(observations.slice(0, 5).every(item => item.buttonLabel === "Ajouter"),
        `le libellé mobile est concis (${JSON.stringify(observations.slice(0, 5).map(item => [
          item.viewportWidth, item.buttonLabel, item.buttonLabelVariants
        ]))})`);
      assert.ok(observations.slice(0, 5).every(item => item.buttonIcon === "#icon-plus"), "le CTA mobile conserve l’icône plus");
      assert.ok(observations.slice(0, 5).every(item => Number.parseFloat(item.buttonMinHeight) >= 44), "le CTA mobile garde une cible de 44 px");
      assert.ok(observations.slice(0, 5).every(item => item.buttonBox.width >= item.sectionContentWidth - 1),
        `le CTA mobile occupe toute la largeur utile du conteneur (${JSON.stringify(observations.slice(0, 5).map(item => [item.viewportWidth, item.buttonBox.width, item.sectionContentWidth]))})`);
      assert.ok(observations.slice(0, 5).every(item => item.gapAfterTiles >= 16), "le CTA suit les tuiles avec au moins 16 px d’écart");
      assert.equal(observations[5].buttonLabel, "Ajouter une collecte", "la présentation à 760 px reste identique à V66");
      assert.equal(observations[6].sectionHeadings, 2, "à 961 px, le chemin large ajouté en V66 réunit l’en-tête et le titre interne");
      assert.ok(observations[6].buttonBox.y < observations[6].sectionBox.y + observations[6].sectionBox.height,
        "à 961 px, le CTA est dans l’en-tête du conteneur large");
      assert.deepEqual(observations.slice(5).map(item => item.buttonLabel), ["Ajouter une collecte", "Ajouter", "Ajouter", "Ajouter", "Ajouter"],
        "les libellés de tablette/intermédiaire et desktop ne changent pas");
      if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
        writeFileSync(
          join(process.env.MISSION_001D_V67_CAPTURE_DIR, "V67-R36-after-metrics.json"),
          `${JSON.stringify(observations, null, 2)}\n`
        );
      }
    });

    await t.test("V69 — R39/R40 : géométrie mobile, séparateurs et contrôles tablette/desktop", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      const readSeparators = scope => page.evaluate(scope => {
        const dialog = document.getElementById("personAttestationDialog");
        const selectors = scope === "documents"
          ? [".attestation-doc-panel + .attestation-doc-panel", ".attestation-selected-docs"]
          : scope === "information"
            ? [".collected-action-panel:not([hidden])", ".collected-prepared-items:not([hidden])", ".collected-subjects"]
            : [".collection-summary-block ~ .collection-summary-block", "#collectionSummary > .collection-summary-comment",
              ".contextual-document-comments .collection-document-comment ~ .collection-document-comment"];
        return selectors.flatMap(selector => [...dialog.querySelectorAll(selector)]
          .filter(element => element.getClientRects().length)
          .map(element => {
            const style = getComputedStyle(element);
            const previous = element.previousElementSibling;
            const previousRect = previous?.getClientRects().length ? previous.getBoundingClientRect() : null;
            return {
              selector,
              top: style.marginTop,
              bottom: style.marginBottom,
              paddingTop: style.paddingTop,
              width: style.borderTopWidth,
              color: style.borderTopColor,
              rectTop: element.getBoundingClientRect().top,
              gapBefore: previousRect ? element.getBoundingClientRect().top - previousRect.bottom : null
            };
          }));
      }, scope);
      const measureTargetDividers = scope => page.evaluate(scope => {
        const dialog = document.getElementById("personAttestationDialog");
        const selectors = scope === "documents"
          ? [".attestation-doc-panel + .attestation-doc-panel", ".attestation-selected-docs"]
          : scope === "commentaire"
            ? [".contextual-document-comments .collection-document-comment ~ .collection-document-comment"]
            : [".collected-prepared-items:not([hidden])"];
        const visibleContentItems = root => {
          const selectors = "button, input, select, textarea, .attestation-pick-row, .attestation-document-chip, " +
            ".collected-item, .collected-info-row, .attestation-comment-field, .collected-action-choice, .field";
          const items = [...root.querySelectorAll(selectors)]
            .filter(element => element.getClientRects().length
              && getComputedStyle(element).visibility !== "hidden"
              && element.getAttribute("aria-hidden") !== "true");
          if (items.length) return items;
          return [...root.querySelectorAll("*")].filter(element => element.children.length === 0
            && element.getClientRects().length && element.textContent.trim()
            && getComputedStyle(element).visibility !== "hidden"
            && element.getAttribute("aria-hidden") !== "true");
        };
        const edge = (root, side) => {
          if (!root) return null;
          const candidates = visibleContentItems(root);
          if (!candidates.length) return null;
          const rects = candidates.map(element => element.getBoundingClientRect());
          return side === "bottom"
            ? Math.max(...rects.map(rect => rect.bottom))
            : Math.min(...rects.map(rect => rect.top));
        };
        return selectors.flatMap(selector => [...dialog.querySelectorAll(selector)]
          .filter(element => element.getClientRects().length)
          .map(element => {
            const previous = element.previousElementSibling;
            const border = Number.parseFloat(getComputedStyle(element).borderTopWidth);
            const rect = element.getBoundingClientRect();
            const heading = element.querySelector(":scope > .attestation-panel-title-row, :scope > h5, :scope > .attestation-panel-head, :scope > legend");
            let previousContent = previous;
            let beforeContentBottom = edge(previousContent, "bottom");
            while (beforeContentBottom === null && previousContent) {
              previousContent = previousContent.previousElementSibling;
              beforeContentBottom = edge(previousContent, "bottom");
            }
            const afterContentTop = heading?.getBoundingClientRect().top ?? edge(element, "top");
            const borderTop = rect.top + border / 2;
            return {
              selector,
              beforeContentBottom,
              previousContentClass: previousContent?.className || "",
              borderTop,
              borderBottom: borderTop + border,
              afterContentTop,
              beforeGap: beforeContentBottom === null ? null : borderTop - beforeContentBottom,
              afterGap: afterContentTop === null ? null : afterContentTop - (borderTop + border),
              border,
              color: getComputedStyle(element).borderTopColor
            };
          }));
      }, scope);
      const measureAction = () => page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        const heading = dialog.querySelector("#collectedSectionTitle");
        const actions = dialog.querySelector("#journeyPanelActions");
        const firstChoice = actions?.querySelector("[data-collected-action]");
        const panel = dialog.querySelector(".collected-action-panel:not([hidden])");
        const prepared = dialog.querySelector(".collected-prepared-items:not([hidden])");
        const headRect = heading?.getBoundingClientRect();
        const actionRect = firstChoice?.getBoundingClientRect();
        const divider = panel || prepared;
        const dividerRect = divider?.getBoundingClientRect();
        return {
          viewport: innerWidth,
          pressed: firstChoice?.getAttribute("aria-pressed") || "",
          choices: [...(actions?.querySelectorAll("[data-collected-action]") || [])].map(button => ({
            action: button.dataset.collectedAction,
            pressed: button.getAttribute("aria-pressed"),
            disabled: button.disabled
          })),
          panelType: panel?.dataset.collectionActionPanel || "",
          headingGap: headRect && actionRect ? actionRect.top - headRect.bottom : null,
          separatorGap: actionRect && dividerRect ? dividerRect.top - actionRect.bottom : null,
          fallbackMargin: actions ? getComputedStyle(actions).marginBottom : "",
          openPanel: Boolean(panel),
          prepared: Boolean(prepared)
        };
      });
      const measureCards = () => page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        return [...dialog.querySelectorAll(".collected-item[data-collected-item], .collected-item[data-journey-association]")]
          .filter(card => card.getClientRects().length)
          .map(card => {
            const badge = card.querySelector(".collected-item-mobile-status");
            const actions = card.querySelector(".collected-item-actions");
            const footer = card.querySelector(".collected-item-mobile-footer");
            const head = card.querySelector(".collected-item-head");
            const meta = card.querySelector(".collected-item-meta");
            const badgeRect = badge?.getBoundingClientRect();
            const actionRect = actions?.getBoundingClientRect();
            const footerRect = footer?.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            const cardStyle = getComputedStyle(card);
            const innerLeft = cardRect.left + Number.parseFloat(cardStyle.borderLeftWidth) + Number.parseFloat(cardStyle.paddingLeft);
            const innerRight = cardRect.right - Number.parseFloat(cardStyle.borderRightWidth) - Number.parseFloat(cardStyle.paddingRight);
            const contentNodes = [...card.querySelectorAll(
              ".collected-item-head, .collected-item-meta, .collected-item-detail, .collected-error, .collected-duplicate, .collected-reconciliation"
            )].filter(element => element.getClientRects().length);
            const contentBottom = Math.max(...contentNodes.map(element => element.getBoundingClientRect().bottom));
            const metaRows = [...(meta?.querySelectorAll(".card-meta") || [])]
              .filter(element => element.getClientRects().length)
              .map(element => {
                const rect = element.getBoundingClientRect();
                return { left: rect.left, right: rect.right, width: rect.width, text: element.textContent.trim() };
              });
            const controls = [...(actions?.querySelectorAll("button") || [])].map(button => {
              const rect = button.getBoundingClientRect();
              return { width: rect.width, height: rect.height };
            });
            return {
              kind: card.hasAttribute("data-journey-association") ? "justification" : "information",
              innerLeft,
              innerRight,
              head: head?.getBoundingClientRect().toJSON(),
              meta: meta?.getBoundingClientRect().toJSON(),
              metaRows,
              contentBottom,
              footer: footerRect?.toJSON(),
              badge: badgeRect && { left: badgeRect.left, right: badgeRect.right, top: badgeRect.top, bottom: badgeRect.bottom },
              actions: actionRect && { left: actionRect.left, right: actionRect.right, top: actionRect.top, bottom: actionRect.bottom },
              controls,
              overflow: card.scrollWidth - card.clientWidth
            };
          });
      });
      const assertMobileCards = async width => {
        const cards = await measureCards();
        for (const card of cards.filter(item => item.badge && item.actions)) {
          assert.ok(Math.abs(card.head.left - card.innerLeft) <= 1
            && Math.abs(card.head.right - card.innerRight) <= 1,
          `${width}px ${card.kind}: le titre utilise toute la largeur intérieure (${JSON.stringify(card)})`);
          assert.ok(Math.abs(card.meta.left - card.innerLeft) <= 1
            && Math.abs(card.meta.right - card.innerRight) <= 1,
          `${width}px ${card.kind}: la zone de métadonnées utilise toute la largeur intérieure (${JSON.stringify(card)})`);
          assert.ok(card.metaRows.length > 0 && card.metaRows.every(row =>
            Math.abs(row.left - card.innerLeft) <= 1 && Math.abs(row.right - card.innerRight) <= 1),
          `${width}px ${card.kind}: personne et référence s’étendent sur toute la largeur (${JSON.stringify(card.metaRows)})`);
          assert.ok(card.footer.top >= card.contentBottom - 1,
            `${width}px ${card.kind}: ligne badge/actions entièrement sous le contenu documentaire (${JSON.stringify(card)})`);
          assert.ok(card.badge.right <= card.actions.left + 1,
            `${width}px ${card.kind}: badge à gauche des actions (${JSON.stringify(card)})`);
          assert.ok(Math.abs(card.footer.left - card.innerLeft) <= 1
            && Math.abs(card.footer.right - card.innerRight) <= 1
            && Math.abs(card.actions.right - card.innerRight) <= 1,
          `${width}px ${card.kind}: rangée pleine largeur et actions alignées à droite (${JSON.stringify(card)})`);
          assert.ok(Math.abs((card.badge.top + card.badge.bottom) / 2
            - (card.actions.top + card.actions.bottom) / 2) <= 2,
          `${width}px ${card.kind}: badge et actions centrés sur la même ligne (${JSON.stringify(card)})`);
          assert.ok(card.controls.every(button => button.width >= 44 && button.height >= 44),
            `${width}px ${card.kind}: cibles tactiles ≥44×44 px (${JSON.stringify(card.controls)})`);
          assert.equal(card.overflow, 0, `${width}px ${card.kind}: aucun débordement`);
        }
        assert.ok(cards.some(card => card.kind === "information"), `${width}px : tuile information synthétique présente`);
        assert.ok(cards.some(card => card.kind === "justification"), `${width}px : tuile justificatif synthétique présente`);
      };

      const targetDividerObservations = [];
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => window.__collectionUiTest.showPersonDocumentsPreview());
        await page.locator('[data-collection-step="documents"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        await page.locator("#journeyDocumentSearch").fill("Dossier militaire");
        const documentChoice = page.locator('[data-journey-document-pick="collect-doc-fixture"]');
        if (await documentChoice.count()
          && await documentChoice.first().getAttribute("aria-pressed") !== "true") {
          await documentChoice.first().click();
        }
        await page.evaluate(() => window.__collectionUiTest.settle());
        const documentSeparators = await readSeparators("documents");
        assert.ok(documentSeparators.some(item => item.selector === ".attestation-selected-docs"),
          `${width}px : séparateur Documents rendu`);
        assert.ok(documentSeparators.filter(item => item.selector.startsWith(".attestation-"))
          .every(item => item.top === "16px" && item.bottom === "0px" && item.paddingTop === "16px"
            && item.width === "1px" && item.color === "rgb(214, 204, 187)"),
        `${width}px : séparateurs Documents harmonisés (${JSON.stringify(documentSeparators)})`);
        assert.ok(documentSeparators.filter(item => item.gapBefore !== null).every(item => item.gapBefore <= 17),
          `${width}px : aucun cumul d’espacement entre sections Documents (${JSON.stringify(documentSeparators)})`);
        const documentDividerGeometry = await measureTargetDividers("documents");
        assert.equal(documentDividerGeometry.length, 2,
          `${width}px : les séparateurs avant Recherche et Documents sélectionnés sont mesurés (${JSON.stringify(documentDividerGeometry)})`);
        for (const divider of documentDividerGeometry) {
          assert.ok(Math.abs(divider.beforeGap - 16) <= 1 && Math.abs(divider.afterGap - 16) <= 1
            && divider.border === 1 && divider.color === "rgb(214, 204, 187)",
          `${width}px : distances géométriques 16±1 px de part et d’autre (${JSON.stringify(divider)})`);
        }
        targetDividerObservations.push({ width, scope: "Documents", separators: documentDividerGeometry });
        if (width === 390 && process.env.MISSION_001D_V69_CAPTURE_DIR) {
          mkdirSync(process.env.MISSION_001D_V69_CAPTURE_DIR, { recursive: true });
          await page.evaluate(() => {
            const toast = document.getElementById("toast");
            if (toast) {
              toast.classList.remove("show");
              toast.style.visibility = "hidden";
            }
          });
          await page.locator(".attestation-selected-docs .attestation-document-chip").scrollIntoViewIfNeeded();
          await page.evaluate(() => window.__collectionUiTest.settle());
          await page.screenshot({
            path: join(process.env.MISSION_001D_V69_CAPTURE_DIR, "V69-documents-recherche-et-selection-390x900.png"),
            fullPage: false
          });
        }

        await page.locator('[data-collection-step="informations"]').click();
        await page.evaluate(() => window.__collectionUiTest.resetCollectionAction());
        await page.evaluate(() => window.__collectionUiTest.settle());
        const inactive = await measureAction();
        assert.ok(Math.abs(inactive.headingGap - 16) <= 1,
          `${width}px : 16 px géométriques entre le titre et les CTA inactifs (${JSON.stringify(inactive)})`);
        if (!inactive.openPanel && !inactive.prepared) {
          assert.equal(inactive.fallbackMargin, "16px", `${width}px : 16 px après les CTA sans séparateur suivant`);
        }
        if (width === 390 && inactive.prepared) {
          assert.ok(Math.abs(inactive.separatorGap - 16) <= 1,
            `390px : 16 px entre les CTA et le séparateur des éléments préparés (${JSON.stringify(inactive)})`);
        }

        if (width === 320) {
          await page.locator('[data-collected-action="record"]').click();
          await page.evaluate(() => window.__collectionUiTest.settle());
          const active = await measureAction();
          assert.equal(active.panelType, "record", `le formulaire Relever est actif (${JSON.stringify(active)})`);
          assert.ok(Math.abs(active.headingGap - 16) <= 1,
            `320px : 16 px géométriques entre le titre et les CTA actifs (${JSON.stringify(active)})`);
          assert.ok(Math.abs(active.separatorGap - 16) <= 1,
            `320px : 16 px entre les CTA et le séparateur du formulaire (${JSON.stringify(active)})`);
          await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
          await page.evaluate(() => window.__collectionUiTest.addItem({ label: "R38 mobile", value: "Témoin synthétique" }));
          await page.evaluate(() => window.__collectionUiTest.settle());
        } else {
          await page.locator('[data-collected-action="record"]').click();
          await page.evaluate(() => window.__collectionUiTest.settle());
          const activeWithPrepared = await measureAction();
          assert.equal(activeWithPrepared.panelType, "record", `390px : formulaire actif avec une tuile préparée (${JSON.stringify(activeWithPrepared)})`);
          assert.ok(Math.abs(activeWithPrepared.headingGap - 16) <= 1,
            `390px : 16 px géométriques entre le titre et les CTA actifs (${JSON.stringify(activeWithPrepared)})`);
          assert.ok(Math.abs(activeWithPrepared.separatorGap - 16) <= 1,
            `390px : 16 px entre les CTA et le séparateur du formulaire (${JSON.stringify(activeWithPrepared)})`);
        }
        await page.evaluate(() => window.__collectionUiTest.seedJustificationFixture());
        await page.evaluate(() => window.__collectionUiTest.startJustifying());
        await page.evaluate(() => window.__collectionUiTest.settle());
        const informationSeparators = await readSeparators("information");
        assert.ok(informationSeparators.length > 0, `${width}px : séparateurs Informations présents`);
        assert.ok(informationSeparators.every(item => (item.top === "16px"
          || (item.selector.startsWith(".collected-prepared-items") && item.top === "16px"))
          && item.bottom === "0px" && item.paddingTop === "16px"
          && item.width === "1px" && item.color === "rgb(214, 204, 187)"),
        `${width}px : séparateurs Informations harmonisés (${JSON.stringify(informationSeparators)})`);
        assert.ok(informationSeparators.filter(item => item.gapBefore !== null).every(item => item.gapBefore <= 17),
          `${width}px : aucun cumul d’espacement dans Informations (${JSON.stringify(informationSeparators)})`);
        const informationDividerGeometry = await measureTargetDividers("information");
        assert.equal(informationDividerGeometry.length, 1,
          `${width}px : le séparateur avant Informations et justificatifs ajoutés est mesuré`);
        for (const divider of informationDividerGeometry) {
          assert.ok(Math.abs(divider.beforeGap - 16) <= 1 && Math.abs(divider.afterGap - 16) <= 1
            && divider.border === 1 && divider.color === "rgb(214, 204, 187)",
          `${width}px : distances géométriques 16±1 px autour du séparateur préparé (${JSON.stringify(divider)})`);
        }
        targetDividerObservations.push({ width, scope: "Informations préparées", separators: informationDividerGeometry });
        await assertMobileCards(width);
        if (width === 390 && process.env.MISSION_001D_V69_CAPTURE_DIR) {
          await page.evaluate(() => {
            const toast = document.getElementById("toast");
            if (toast) {
              toast.classList.remove("show");
              toast.style.visibility = "hidden";
            }
            document.querySelector(".collected-item[data-journey-association]")?.scrollIntoView({ block: "center" });
          });
          await page.evaluate(() => window.__collectionUiTest.settle());
          await page.screenshot({
            path: join(process.env.MISSION_001D_V69_CAPTURE_DIR, "V69-informations-justificatif-prepare-390x900.png"),
            fullPage: false
          });
        }

        await page.evaluate(() => window.__collectionUiTest.forceSummaryForV68());
        await page.evaluate(() => window.__collectionUiTest.settle());
        const summarySeparators = await readSeparators("summary");
        assert.ok(summarySeparators.length > 0, `${width}px : séparateurs du Récapitulatif/Commentaire présents`);
        assert.ok(summarySeparators.every(item => item.top === "16px" && item.bottom === "0px" && item.paddingTop === "16px"
          && item.width === "1px" && item.color === "rgb(214, 204, 187)"),
        `${width}px : séparateurs du Récapitulatif/Commentaire harmonisés (${JSON.stringify(summarySeparators)})`);
        assert.ok(summarySeparators.filter(item => item.gapBefore !== null).every(item => item.gapBefore <= 17),
          `${width}px : aucun cumul d’espacement au Récapitulatif/Commentaire (${JSON.stringify(summarySeparators)})`);
        await page.evaluate(() => window.__collectionUiTest.showContextualCommentPreview());
        await page.evaluate(() => window.__collectionUiTest.settle());
        const contextualSeparators = (await readSeparators("summary"))
          .filter(item => item.selector.includes(".contextual-document-comments"));
        assert.ok(contextualSeparators.length > 0
          && contextualSeparators.every(item => item.top === "16px" && item.bottom === "0px"
            && item.paddingTop === "16px" && item.width === "1px"
            && item.color === "rgb(214, 204, 187)"),
        `${width}px : règle commune mutualisée dans Commentaire (${JSON.stringify(contextualSeparators)})`);
        const contextualDividerGeometry = await measureTargetDividers("commentaire");
        assert.ok(contextualDividerGeometry.length > 0
          && contextualDividerGeometry.every(divider => Math.abs(divider.beforeGap - 16) <= 1
            && Math.abs(divider.afterGap - 16) <= 1 && divider.border === 1
            && divider.color === "rgb(214, 204, 187)"),
        `${width}px : géométrie mutualisée du séparateur Commentaire (${JSON.stringify(contextualDividerGeometry)})`);
        targetDividerObservations.push({ width, scope: "Commentaire", separators: contextualDividerGeometry });
        await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      }
      if (process.env.MISSION_001D_V69_CAPTURE_DIR) {
        writeFileSync(
          join(process.env.MISSION_001D_V69_CAPTURE_DIR, "V69-R40-geometry.json"),
          `${JSON.stringify(targetDividerObservations, null, 2)}\n`
        );
      }

      for (const width of [768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        await page.locator('[data-collection-step="informations"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        const desktop = await page.evaluate(() => {
          const card = document.querySelector("#collectionInformations .collected-item");
          const actions = card?.querySelector(".collected-item-actions");
          const content = card?.querySelector(".collected-item-content");
          return {
            viewport: innerWidth,
            cardColumns: getComputedStyle(card).gridTemplateColumns,
            contentDisplay: getComputedStyle(content).display,
            footerDisplay: getComputedStyle(card.querySelector(".collected-item-mobile-footer")).display,
            actionRect: actions?.getBoundingClientRect().toJSON(),
            contentRect: content?.getBoundingClientRect().toJSON()
          };
        });
        assert.equal(desktop.cardColumns.split(" ").length, 2,
          `${width}px : deux colonnes historiques conservées (${JSON.stringify(desktop)})`);
        assert.equal(desktop.contentDisplay, "grid", `${width}px : contenu en grille historique`);
        assert.equal(desktop.footerDisplay, "contents", `${width}px : wrapper d’actions neutre hors mobile`);
        assert.ok(desktop.actionRect.left >= desktop.contentRect.right - 1,
          `${width}px : actions maintenues dans la colonne latérale historique (${JSON.stringify(desktop)})`);
      }
      /* La fixture d’association introduite pour les mesures mobiles est
         propre à V69; elle ne doit pas compter comme élément préparé dans les
         sous-tests suivants. */
      await page.evaluate(() => window.__collectionUiTest.resetV69JustificationFixture());
      await page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        if (dialog.open) dialog.close();
      });
    });

    if (process.env.MISSION_001D_V69_TARGETED === "1") return;
    await t.test("le panneau Informations relevées remplace Preuves sans perdre les preuves", async () => {
      const panel = page.evaluate(() => window.__collectionUiTest.panel());
      const result = await panel;
      assert.equal(result.collectSectionPresent, true, "section dédiée présente");
      assert.equal(result.collectButton, "Relever des informations");
      /* F-C07 : UN SEUL contrôle — pour un admin, le sélecteur affiche le
         statut (pas de pastille redondante à côté). */
      assert.equal(result.exploitationSelectValue, "not-started", "le sélecteur affiche le statut d’exploitation");
      assert.equal(result.exploitationChip, "", "aucune pastille redondante à côté du sélecteur");
      assert.equal(result.proofSubblockTitle, "", "aucun sous-bloc vide n’est affiché quand les justificatifs sont présentés avec les informations");
      /* F-C05 : le justificatif lié est accessible depuis sa rangée, sans
         répétition dans le sous-bloc. */
      assert.equal(result.proofCards, 0, "le justificatif lié n’est pas dupliqué dans le sous-bloc");
      assert.ok(result.infoRows.some(row => row.includes("occhi castani")), "l’affirmation enregistrée est listée avec sa mention originale");
      assert.ok(result.infoRows.some(row => row.includes("Justificatif associé")), "le justificatif lié est signalé");
      assert.ok(result.infoRows.some(row => row.includes("Sans rattachement")), "les informations sans justificatif sont visibles");
      assert.equal(result.historicProofsStillClickable, true, "les autres panneaux sont intacts");
      const responsive = [];
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
         await page.evaluate(() => window.__collectionUiTest.showDocumentResponsivePanel());
         await page.waitForFunction(() => {
           const view = document.getElementById("documentDetailView");
           const details = document.getElementById("viewerDocumentDetails");
           const layout = document.getElementById("documentUnifiedLayout");
           const select = document.querySelector("#viewerDocumentDetailsContent [data-exploitation-select]");
           const rect = select?.getBoundingClientRect();
           return Boolean(view && !view.hidden && view.getClientRects().length
             && details && !details.hidden && layout && !layout.classList.contains("is-details-collapsed")
             && rect && rect.width > 0 && rect.height >= 44);
         }, undefined, { timeout: 10000 }).catch(async error => {
           const state = await page.evaluate(() => {
             const select = document.querySelector("#viewerDocumentDetailsContent [data-exploitation-select]");
             const rect = select?.getBoundingClientRect();
             return {
               viewport: { width: innerWidth, height: innerHeight },
               viewHidden: document.getElementById("documentDetailView")?.hidden ?? null,
               detailsHidden: document.getElementById("viewerDocumentDetails")?.hidden ?? null,
               layoutClasses: document.getElementById("documentUnifiedLayout")?.className || "",
               selectFound: Boolean(select),
               selectRect: rect ? { width: rect.width, height: rect.height } : null,
               selectDisplay: select ? getComputedStyle(select).display : "",
               selectVisibility: select ? getComputedStyle(select).visibility : ""
             };
           });
           throw new Error(`${width}px : le panneau Document n’a pas atteint son état responsive (${JSON.stringify(state)})`, { cause: error });
         });
        responsive.push({
          width,
          ...(await page.evaluate(() => {
            const select = document.querySelector("#viewerDocumentDetailsContent [data-exploitation-select]");
            const selectRect = select?.getBoundingClientRect();
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              height: selectRect ? Math.round(selectRect.height) : 0,
              accessibleName: select?.getAttribute("aria-label") || "",
              hasRedundantVisibleLabel: Boolean(select?.closest("label")?.querySelector("span:not(.sr-only)")),
              detailsVisible: !document.querySelector("#viewerDocumentDetails").hidden,
              viewVisible: !document.querySelector("#documentDetailView").hidden,
              layoutExpanded: !document.querySelector("#documentUnifiedLayout").classList.contains("is-details-collapsed")
            };
          }))
        });
      }
      assert.deepEqual(responsive.map(item => item.overflow), [0, 0, 0, 0, 0],
        `le statut reste dans le panneau sans débordement : ${JSON.stringify(responsive)}`);
      for (const item of responsive) {
        assert.ok(item.height >= 44, `${item.width}px : cible de statut d’au moins 44 px (${JSON.stringify(item)})`);
        assert.equal(item.accessibleName, "Statut d’exploitation du document");
        assert.equal(item.hasRedundantVisibleLabel, false);
        assert.equal(item.detailsVisible, true, `${item.width}px : le panneau Informations est effectivement ouvert`);
        assert.equal(item.viewVisible, true, `${item.width}px : la fiche Document est affichée`);
        assert.equal(item.layoutExpanded, true, `${item.width}px : la mise en page Informations est dépliée`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await captureCollectionPage(page, "consultation-document-1280.png");
    });

    await t.test("REC-12 : justificatifs vides masqués, chargement et indisponibilité distingués", async () => {
      const loading = await page.evaluate(() => window.__collectionUiTest.proofPresentation("loading"));
      assert.equal(loading.subblockTitle, "Justificatifs");
      assert.match(loading.proofText, /Chargement/);
      assert.equal(loading.statusRole, "status", "le chargement conserve son état accessible");

      const unavailable = await page.evaluate(() => window.__collectionUiTest.proofPresentation("unavailable"));
      assert.equal(unavailable.subblockTitle, "Justificatifs");
      assert.notEqual(unavailable.proofText, loading.proofText, "l’indisponibilité n’est pas présentée comme un chargement");
      assert.equal(unavailable.statusRole, "", "une erreur n’est pas annoncée comme un chargement");

      const empty = await page.evaluate(() => window.__collectionUiTest.proofPresentation("empty"));
      assert.equal(empty.subblockTitle, "", "un sous-bloc vide est réellement absent");

      const historic = await page.evaluate(() => window.__collectionUiTest.proofPresentation("standalone"));
      assert.equal(historic.subblockTitle, "Justificatifs");
      assert.equal(historic.standaloneCards, 1, "un justificatif historique pertinent est réaffiché");
      assert.equal(historic.linkedInformation, true, "le justificatif relié à une information reste visible sur sa rangée, sans duplication");
      const induced = await page.evaluate(() => window.__collectionUiTest.inducedPersonPresentation());
      assert.deepEqual(new Set(induced.people), new Set(["Rossi Carlo", "Bianchi Maria"]),
        "R65 : les deux personnes concernées par leurs justificatifs sont visibles sans personIds documentaire");
      assert.equal(induced.people.length, 2, "R65 : chaque personne induite apparaît une fois");
      assert.equal(induced.inducedBadges, 2, "chaque personne induite est explicitement distinguée de l’association manuelle");
      assert.deepEqual(induced.manualIds, [], "la preuve n’est pas recopiée dans documents.personIds");
      assert.equal(induced.originalDocumentId, "collect-doc-fixture", "R65 : projection attachée au document original");
      assert.equal(induced.originalDocumentExists, true, "R65 : le document original n’est pas remplacé/supprimé");
      assert.match(induced.removalBlocker, /Retirez d’abord les informations ou justificatifs concernés/,
        "R68 : le mécanisme métier bloque le retrait tant que la preuve dépend du document");
      const removalGuards = await page.evaluate(() => window.__collectionUiTest.removalGuardMatrix());
      for (const dependency of ["recent", "historical", "autonomous", "information", "legacy", "family"]) {
        assert.match(removalGuards[dependency], /Retirez d’abord les informations ou justificatifs concernés/,
          `R68 : une dépendance ${dependency} bloque le retrait complet de la personne`);
      }
      assert.equal(removalGuards.manualIndependent, "",
        "R68 : une association manuelle indépendante peut être retirée si aucune dépendance ne subsiste");
      assert.match(removalGuards.incompleteSnapshot, /ne sont pas toutes disponibles/,
        "R68 : le retrait échoue fermé si le snapshot métier est incomplet");
      const submittedRemoval = await page.evaluate(() => window.__collectionUiTest.submitBlockedRemovalAndReload());
      assert.deepEqual(submittedRemoval.submitted.personIds, ["collect-person-fixture"],
        "R68 : la soumission refusée ne modifie pas personIds");
      assert.match(submittedRemoval.submitted.toast, /Retirez d’abord les informations ou justificatifs concernés/,
        "R68 : le message de blocage est rendu lors de la soumission du formulaire");
      assert.equal(submittedRemoval.submitted.dialogOpen, true, "la modale reste ouverte après le refus");
      assert.equal(submittedRemoval.submitted.formSubmissions, 1,
        "R68 : le refus est atteint depuis le bouton Enregistrer et l’événement submit du formulaire");
      assert.equal(submittedRemoval.submitted.saveButtonEnabled, true,
        "R68 : le blocage synchrone ne laisse pas le bouton Enregistrer verrouillé");
       assert.deepEqual(submittedRemoval.reloadedPersonIds, ["collect-person-fixture"],
         "R68 : après rechargement synthétique, l’association de personne reste persistée");
       assert.deepEqual(submittedRemoval.submitted.persistedPersonIds, ["collect-person-fixture"],
         "R68 : l’adapter enregistre l’état avant rechargement");
       assert.match(submittedRemoval.blockerAfterReload, /Retirez d’abord/,
         "R68 : la dépendance historique continue de bloquer après rechargement");
       assert.equal(submittedRemoval.reloadedHistoricalProof, true,
         "R68 : la dépendance est relue depuis l’état synthétique enregistré, pas reconstruite par seed");
      await page.evaluate(() => window.__collectionUiTest.resetPresentation());
    });

    await t.test("REC-13 / REC-21 : hiérarchie de superposition et consultation depuis Personne", async () => {
      await page.setViewportSize({ width: 1280, height: 640 });
      await page.evaluate(() => window.__collectionUiTest.openDocuments());
      await page.waitForSelector("#documentsList [data-tile-menu-toggle]", { timeout: 5000 });
      await page.locator("#documentsList [data-tile-menu-toggle]").first().scrollIntoViewIfNeeded();
      await page.locator("#accountMenuBtn").click();
      await page.waitForFunction(() => !document.getElementById("accountDropdown").hidden);
      await page.locator("#documentsList [data-tile-menu-toggle]").first().click();
      await page.waitForFunction(() => !document.getElementById("accountDropdown").hidden);
      await page.evaluate(() => {
        const dropdown = document.getElementById("accountDropdown").getBoundingClientRect();
        const menu = document.querySelector("#documentsList [data-tile-menu-toggle]")
          .closest(".tile-context-actions").querySelector(".tile-context-menu");
        /* Fixture de géométrie : on déplace le vrai menu de contenu pour créer
           une intersection mesurable; DOM et niveaux z restent ceux de l’app. */
        menu.style.left = `${Math.round(dropdown.left + 16)}px`;
        menu.style.top = `${Math.round(dropdown.bottom - 56)}px`;
      });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const realMenuOverlap = await page.evaluate(() => {
        const dropdown = document.getElementById("accountDropdown");
        const toggle = document.querySelector("#documentsList [data-tile-menu-toggle]");
        const menu = toggle.closest(".tile-context-actions").querySelector(".tile-context-menu");
        const menuRect = dropdown.getBoundingClientRect();
        const actionRect = menu.getBoundingClientRect();
        const overlapLeft = Math.max(menuRect.left, actionRect.left);
        const overlapRight = Math.min(menuRect.right, actionRect.right);
        const overlapTop = Math.max(menuRect.top, actionRect.top);
        const overlapBottom = Math.min(menuRect.bottom, actionRect.bottom);
        const x = (overlapLeft + overlapRight) / 2;
        const y = (overlapTop + overlapBottom) / 2;
        const hit = document.elementFromPoint(x, y);
        const overlapWidth = Math.max(0, overlapRight - overlapLeft);
        const overlapHeight = Math.max(0, overlapBottom - overlapTop);
        return {
          dropdownVisible: !dropdown.hidden && menuRect.width > 0 && menuRect.height > 0,
          documentActionsVisible: !menu.hidden && actionRect.width > 0 && actionRect.height > 0,
          overlapArea: Math.round(overlapWidth * overlapHeight),
          dropdownRect: { top: Math.round(menuRect.top), right: Math.round(menuRect.right), bottom: Math.round(menuRect.bottom), left: Math.round(menuRect.left) },
          actionRect: { top: Math.round(actionRect.top), right: Math.round(actionRect.right), bottom: Math.round(actionRect.bottom), left: Math.round(actionRect.left) },
          scroll: { windowY: Math.round(window.scrollY), height: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight },
          hitAccountDropdown: Boolean(hit && (hit === dropdown || dropdown.contains(hit))),
          hitText: hit?.textContent.trim() || "",
          headerLayer: getComputedStyle(document.getElementById("topbar")).zIndex,
          contentMenuLayer: getComputedStyle(menu).zIndex,
          toggleRect: (() => {
            const rect = toggle.getBoundingClientRect();
            return { top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), left: Math.round(rect.left) };
          })(),
          menuDisplay: getComputedStyle(menu).display,
          menuVisibility: getComputedStyle(menu).visibility,
          menuItemCount: menu.querySelectorAll("[role=menuitem]").length
        };
      });
      assert.ok(realMenuOverlap.dropdownVisible && realMenuOverlap.documentActionsVisible && realMenuOverlap.overlapArea > 0,
        `les deux menus réels se chevauchent dans la fixture contrôlée : ${JSON.stringify(realMenuOverlap)}`);
      assert.equal(realMenuOverlap.hitAccountDropdown, true,
        `l’élément au premier plan appartient au menu utilisateur : ${JSON.stringify(realMenuOverlap)}`);
      assert.ok(Number(realMenuOverlap.headerLayer) > Number(realMenuOverlap.contentMenuLayer),
        `la barre de compte dépasse le menu réel des actions documentaires : ${JSON.stringify(realMenuOverlap)}`);
      await captureCollectionPage(page, "R02-menu-utilisateur-devant-actions-documentaires-1280x640.png");
      await page.evaluate(() => window.__collectionUiTest.removeMenuFixtures());
      await page.locator("#dataBtn").click();
      await page.waitForFunction(() => document.getElementById("dataDialog").open);
      await page.locator('#dataDialog [data-close="dataDialog"]').click();
      await page.waitForFunction(() => !document.getElementById("dataDialog").open);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.reopenDocument());
      await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
      const personInfo = await page.evaluate(() => window.__collectionUiTest.personDocumentaryMarkup());
      assert.ok(personInfo.rowCount > 0, `les informations documentaires sont exposées dans la section Recherches : ${personInfo.markup}`);
      assert.equal(personInfo.documentLink, true, "le document d’origine reste consultable depuis la personne");
      assert.equal(personInfo.documentedOccupation, true, "la connaissance documentaire est accessible depuis le sujet sans intégration automatique");
      assert.equal(personInfo.officialProfessionUnchanged, true, "la profession officielle ne change pas");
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
    await waitForCollectionVisualState(page);
      await captureCollectionPage(page, "etape-documents-1280.png");
      const initialStyles = await page.evaluate(() => window.__collectionUiTest.visualStyles());
    assert.equal(initialStyles.dialogBackground, "rgb(241, 236, 227)",
      `N1 enveloppe la modale avec la valeur expérimentale exacte : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.collectionN1, "rgb(241, 236, 227)");
    assert.equal(initialStyles.collectionN2, "rgb(250, 247, 241)");
    assert.equal(initialStyles.collectionN3, "rgb(255, 255, 255)");
    assert.equal(initialStyles.dialogBorderColor, initialStyles.borderToken,
      `la bordure de modale reprend le token existant : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.bodyBackground, initialStyles.collectionN1,
      `le corps conserve le fond N1 : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.headerBackground, initialStyles.collectionN1);
    assert.equal(initialStyles.footerBackground, initialStyles.collectionN1);
    assert.ok(initialStyles.documentPanelBackgrounds.length >= 1
      && initialStyles.documentPanelBackgrounds.every(background => background === initialStyles.collectionN2),
    `tous les panneaux Documents utilisent N2 : ${JSON.stringify(initialStyles.documentPanelBackgrounds)}`);
    assert.ok([initialStyles.preparedCountBackground, initialStyles.selectedCountBackground]
      .filter(Boolean).every(background => background === initialStyles.collectionN1),
    "les compteurs neutres restent sur N1");
    assert.equal(initialStyles.functionalBlockBackground, initialStyles.collectionN2,
      `le groupe fonctionnel utilise N2 : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.functionalBlockBorder, initialStyles.standardBorderToken,
      `le bloc fonctionnel reprend une bordure du Design System : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.innerPanelBackground, initialStyles.collectionN2,
      `l’espace de formulaire reste en N2 : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.documentPanelBackground, initialStyles.collectionN2,
      `les blocs de Documents utilisent N2 : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.controlBackground, initialStyles.collectionN3,
      `les contrôles individuels utilisent N3 : ${JSON.stringify(initialStyles)}`);
    assert.equal(new Set([
      initialStyles.dialogBackground, initialStyles.functionalBlockBackground,
      initialStyles.innerPanelBackground, initialStyles.controlBackground
    ]).size, 3, `les trois rôles de surface calculés sont distincts : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.navBackground, initialStyles.collectionN1);
    assert.equal(new Set(initialStyles.navWidths).size, 1, "les trois onglets ont une largeur identique");
    assert.ok(initialStyles.navDividers.every(color => color === initialStyles.standardBorderToken),
      `les séparateurs reprennent la bordure discrète : ${JSON.stringify(initialStyles.navDividers)}`);
    assert.ok(initialStyles.navDividerWidths.every(width => width === "1px"));
    assert.ok(initialStyles.navDividerHeights.every(height => height === "24px"));
    const previousDocumentMode = await page.evaluate(() => window.__collectionUiTest.showPersonDocumentsPreview());
    const threeDocumentSurfaces = await page.locator(".attestation-doc-panel, .attestation-selected-docs").evaluateAll(nodes =>
      nodes.map(node => getComputedStyle(node).backgroundColor));
    assert.equal(threeDocumentSurfaces.length, 3,
      `les trois conteneurs Documents sont présents dans le parcours personne : ${JSON.stringify(threeDocumentSurfaces)}`);
    assert.ok(threeDocumentSurfaces.every(background => background === initialStyles.collectionN2));
    await captureCollectionAt(page, 1440, 900, "V66-01-documents-selectionnes-1440x900.png");
      await page.evaluate(previous => window.__collectionUiTest.restoreDocumentModePreview(previous), previousDocumentMode);
      await captureCollectionAt(page, 768, 1024, "V66-10-tablette-documents-768x1024.png");
      for (const width of [320, 375, 390, 430]) {
        await page.setViewportSize({ width, height: width < 360 ? 568 : 812 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        const mobileDocumentStyles = await page.evaluate(() => {
          const dialog = document.getElementById("personAttestationDialog");
          const details = selector => {
            const element = dialog.querySelector(selector);
            if (!element) return null;
            const style = getComputedStyle(element);
            return {
              background: style.backgroundColor,
              borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
              radius: style.borderTopLeftRadius,
              padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]
            };
          };
          const tile = dialog.querySelector("#journeyDocumentSelection .attestation-document-chip");
          const field = dialog.querySelector("#journeyDocumentSearch");
          return {
            width: window.innerWidth,
            panels: [...dialog.querySelectorAll(".attestation-doc-panel")].map(panel => {
              const style = getComputedStyle(panel);
              return { background: style.backgroundColor, border: style.borderTopWidth, padding: style.paddingTop };
            }),
            selectedGroup: details(".attestation-selected-docs"),
            tileBackground: tile ? getComputedStyle(tile).backgroundColor : "",
            fieldBackground: field ? getComputedStyle(field).backgroundColor : "",
            bodyPadding: getComputedStyle(dialog.querySelector(".person-attestation-modal-body")).paddingLeft,
            overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth)
          };
        });
        assert.ok(mobileDocumentStyles.panels.length >= 1
          && mobileDocumentStyles.panels.every(panel => panel.background === "rgba(0, 0, 0, 0)" && panel.border === "0px" && panel.padding === "0px"),
        `${width}px : cadres intermédiaires Documents aplatis sur N1 (${JSON.stringify(mobileDocumentStyles)})`);
        assert.equal(mobileDocumentStyles.selectedGroup.background, "rgba(0, 0, 0, 0)");
        assert.equal(mobileDocumentStyles.selectedGroup.borders[0], "1px", `${width}px : séparateur avant Documents sélectionnés`);
        assert.equal(mobileDocumentStyles.selectedGroup.padding[0], "16px");
        assert.equal(mobileDocumentStyles.tileBackground, "rgb(255, 255, 255)", `${width}px : tuile individuelle blanche conservée`);
        assert.equal(mobileDocumentStyles.fieldBackground, "rgb(255, 255, 255)", `${width}px : champ de recherche blanc conservé`);
        assert.equal(mobileDocumentStyles.bodyPadding, "12px", `${width}px : marge latérale unique de 12 px`);
        assert.equal(mobileDocumentStyles.overflow, 0, `${width}px : aucun débordement horizontal réel`);
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && width === 375) {
          await captureCollectionPage(page, "V67-R37-documents-sections-375x812.png");
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      assert.equal(initialStyles.activeStepBackground, initialStyles.brandSoftToken,
      `l’étape active reprend la teinte de marque douce : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.dialogWidth < 1280 && initialStyles.dialogHeight < 900, true,
      `la modale s’ajuste au contenu et au viewport desktop : ${JSON.stringify(initialStyles)}`);
    await captureCollectionAt(page, 1024, 768, "D01-documents-1024x768.png");
    await captureCollectionAt(page, 1440, 900, "D02-documents-1440x900.png");
    await captureCollectionAt(page, 320, 568, "M01-documents-320x568.png");
    await captureCollectionAt(page, 375, 812, "M02-documents-375x812.png");
    await page.locator("#journeyDocumentSearch").fill("Registre municipal");
    await page.waitForSelector('[data-journey-document-pick="collect-doc-long-fixture"]', { timeout: 5000 });
    const desktopListMetrics = await page.locator("#journeyLibraryResults").evaluate(element => ({
      maxHeight: Number.parseFloat(getComputedStyle(element).maxHeight),
      overflowY: getComputedStyle(element).overflowY
    }));
    assert.ok(desktopListMetrics.maxHeight > 240 && desktopListMetrics.overflowY === "auto",
      `UX-R07 : la liste desktop exploite plus de hauteur avant de défiler (${JSON.stringify(desktopListMetrics)})`);
    await captureCollectionAt(page, 1440, 1000, "R02-documents-titres-longs-1440x1000.png",
      '[data-journey-document-pick="collect-doc-long-fixture"]');
      const longDocumentRow = await page.locator('[data-journey-document-pick="collect-doc-long-fixture"]').evaluate(button => {
      const rect = button.getBoundingClientRect();
      const copy = button.querySelector(".attestation-association-copy");
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        overflow: Math.max(button.scrollWidth - button.clientWidth, copy?.scrollWidth - copy?.clientWidth || 0)
      };
    });
      assert.ok(longDocumentRow.width > 0 && longDocumentRow.height >= 44 && longDocumentRow.overflow <= 0,
        `le titre long et ses métadonnées restent dans la ligne documentaire : ${JSON.stringify(longDocumentRow)}`);
      for (const width of [320, 375, 390, 430]) {
        await page.setViewportSize({ width, height: width < 360 ? 568 : 812 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        const mobileLongRow = await page.locator('[data-journey-document-pick="collect-doc-long-fixture"]').evaluate(button => {
          const rect = button.getBoundingClientRect();
          const copy = button.querySelector(".attestation-association-copy");
          return {
            width: rect.width,
            height: rect.height,
            overflow: Math.max(button.scrollWidth - button.clientWidth, copy.scrollWidth - copy.clientWidth),
            wrapped: getComputedStyle(copy).whiteSpace === "normal"
          };
        });
        assert.ok(mobileLongRow.width > 0 && mobileLongRow.height >= 44 && mobileLongRow.overflow <= 0 && mobileLongRow.wrapped,
          `${width}px : le nom long revient à la ligne dans sa tuile (${JSON.stringify(mobileLongRow)})`);
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && width === 375) {
          await captureCollectionPage(page, "V67-R37-recherche-nom-long-375x812.png");
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.locator('[data-journey-document-pick="collect-doc-long-fixture"]').click();
    const selectedSurface = await page.evaluate(() => window.__collectionUiTest.visualStyles());
    assert.equal(selectedSurface.selectedDocsBackground, selectedSurface.collectionN2,
      "le bloc Documents sélectionnés utilise N2");
    assert.equal(selectedSurface.selectedTileBackground, selectedSurface.surfaceRaisedToken,
      "chaque tuile sélectionnée reste blanche");
    await captureCollectionAt(page, 1440, 1000, "V64-R06-documents-multi-selection.png");
    assert.equal(await page.locator("#journeyLibraryResults [data-journey-document-pick]").count(), 0,
      "D33 : sélectionner un résultat ferme immédiatement la liste");
    assert.equal(await page.locator("#journeyDocumentSearch").inputValue(), "Registre municipal",
      "D35 : le texte de recherche reste intact après sélection");
    await page.locator("#journeyDocumentSearch").fill("Registre");
    assert.ok(await page.locator("#journeyLibraryResults [data-journey-document-pick]").count() > 0,
      "D35 : une nouvelle recherche rouvre les résultats sans perdre le document sélectionné");
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => window.__collectionUiTest.settle());
    const mobileListMetrics = await page.locator("#journeyLibraryResults").evaluate(element => ({
      maxHeight: getComputedStyle(element).maxHeight,
      overflowY: getComputedStyle(element).overflowY
    }));
    assert.deepEqual(mobileListMetrics, { maxHeight: "none", overflowY: "visible" },
      "UX-R07 : la liste mobile ne crée pas de défilement interne imbriqué");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#journeyDocumentSelection [data-journey-document-remove='collect-doc-long-fixture']").click();

    await t.test("la modale commune s’ouvre depuis le document avec suggestions repliées et type libre", async () => {
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(result.open, true);
      assert.equal(result.title, "Relever des informations", "titre contextuel du point d’entrée document");
      assert.deepEqual(result.sections, ["Informations et justificatifs", "Récapitulatif"], "la modale conserve ses titres d'étapes et le bloc Documents");
      assert.equal(result.activeStep, "documents", "la collecte commence par le choix des documents");
      assert.deepEqual(result.visibleSteps, ["documents"], "une seule étape est visible");
      assert.equal(result.hasIndependentReconciliationsSection, false, "aucune troisième section de rapprochements");
      assert.equal(result.recordActionVisible, true, "l’action de relevé est proposée dans la section commune");
      assert.equal(result.justifyActionVisible, true, "l’action de justification directe est proposée lorsqu’il existe des faits");
      assert.equal(result.recordPanelHidden, true, "aucun champ n’est affiché avant le choix d’action");
      assert.equal(result.justifyPanelHidden, true, "le formulaire de l’autre action reste masqué");
      assert.equal(result.suggestionsOpen, false, "suggestions documentaires repliées par défaut (G02)");
      assert.ok(result.kindOptions.includes("Autre information"), "le type libre reste proposé");
      assert.equal(result.selectedDocumentCount, 1, "document ouvert prérempli comme origine");
      assert.equal(result.emptyListMessage, "", "aucun état vide de la section préparée n'est affiché");
      /* G02 : dépliage à la demande, les suggestions apparaissent. */
        await page.locator('[data-collection-step="informations"]').click();
        await captureCollectionAt(page, 1440, 900, "V66-02-informations-neutres-1440x900.png");
        await captureCollectionPage(page, "informations-neutre-1280.png");
        await captureCollectionAt(page, 1440, 900, "D03-informations-neutres-1440x900.png");
        await captureCollectionAt(page, 390, 844, "M03-informations-neutres-390x844.png");
        const previousEmptyInformation = await page.evaluate(() => window.__collectionUiTest.showEmptyInformationPreview());
        for (const width of [375, 430]) {
          await page.setViewportSize({ width, height: 812 });
          await page.evaluate(() => window.__collectionUiTest.settle());
          const emptyInformation = await page.evaluate(() => {
            const dialog = document.getElementById("personAttestationDialog");
            const block = dialog.querySelector("#collectionInformations .collection-functional-block");
            const inner = block.querySelector(":scope > .attestation-form-panel");
            const prepared = dialog.querySelector(".collected-prepared-items");
            return {
              blockBackground: getComputedStyle(block).backgroundColor,
              blockBorder: getComputedStyle(block).borderTopWidth,
              blockPadding: getComputedStyle(block).padding,
              innerBackground: getComputedStyle(inner).backgroundColor,
              innerBorder: getComputedStyle(inner).borderTopWidth,
              innerPadding: getComputedStyle(inner).padding,
              preparedHidden: prepared.hidden,
              overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth)
            };
          });
          assert.deepEqual(emptyInformation, {
            blockBackground: "rgba(0, 0, 0, 0)",
            blockBorder: "0px",
            blockPadding: "0px",
            innerBackground: "rgba(0, 0, 0, 0)",
            innerBorder: "0px",
            innerPadding: "0px",
            preparedHidden: true,
            overflow: 0
          }, `${width}px : informations neutres sur N1, liste vide masquée (${JSON.stringify(emptyInformation)})`);
          if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
            await captureCollectionPage(page, `V67-R37-informations-vides-${width}x812.png`);
          }
        }
        await page.evaluate(previous => window.__collectionUiTest.restoreInformationPreview(previous), previousEmptyInformation);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        const initialActionStyles = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
       assert.equal(initialActionStyles.length, 2);
       assert.ok(initialActionStyles.every(item => item.pressed === "false"
         && item.background === "rgb(255, 255, 255)"
         && item.color === item.brandToken
         && item.border === item.borderDefaultToken
         && item.icon === "#icon-plus"
         && item.iconWidth > 0
         && item.contrast >= 4.5),
       `les deux boutons commencent neutres, bordés avec les tokens et lisibles : ${JSON.stringify(initialActionStyles)}`);
       assert.equal(new Set(initialActionStyles.map(item => `${item.width}x${item.height}`)).size, 1,
         `les deux actions neutres partagent les mêmes dimensions : ${JSON.stringify(initialActionStyles)}`);
       assert.ok(initialActionStyles.every(item => item.alignItems === "center" && item.longVisible && !item.shortVisible));
       assert.equal(initialActionStyles.find(item => item.action === "justify")?.longLabel, "Justifier une information existante");
       assert.equal(initialActionStyles.find(item => item.action === "record")?.longLabel, "Relever une information du document");
        for (const width of [320, 375, 390, 430]) {
         await page.setViewportSize({ width, height: 812 });
         await page.evaluate(() => window.__collectionUiTest.settle());
         const neutralMobile = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
         assert.ok(neutralMobile.every(item => item.pressed === "false"
           && item.background === "rgb(255, 255, 255)"
           && item.color === item.brandToken
           && item.border === item.borderDefaultToken
           && item.width >= 44
           && item.height >= 44
           && item.contrast >= 4.5
           && item.shortVisible
           && !item.longVisible),
         `${width}px : état neutre compact lisible, bordé et utilisable (${JSON.stringify(neutralMobile)})`);
       }
       await page.setViewportSize({ width: 1280, height: 900 });
       await page.evaluate(() => window.__collectionUiTest.settle());
       await page.evaluate(() => window.__collectionUiTest.startJustifying());
       const desktopJustify = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
       const selectedJustify = desktopJustify.find(item => item.action === "justify");
       const neutralRecord = desktopJustify.find(item => item.action === "record");
       assert.equal(selectedJustify?.pressed, "true");
       assert.equal(selectedJustify?.background, selectedJustify?.brandSoftToken);
       assert.equal(selectedJustify?.color, selectedJustify?.brandToken);
       assert.equal(selectedJustify?.border, selectedJustify?.brandToken);
       assert.ok(selectedJustify?.contrast >= 4.5, `Justifier conserve un contraste accessible : ${JSON.stringify(selectedJustify)}`);
       assert.equal(neutralRecord?.pressed, "false");
       assert.equal(neutralRecord?.background, "rgb(255, 255, 255)");
       assert.equal(neutralRecord?.color, neutralRecord?.brandToken);
       assert.equal(new Set(desktopJustify.map(item => `${item.width}x${item.height}`)).size, 1);
       await page.evaluate(() => window.__collectionUiTest.focusAction("justify"));
       const focusStyle = (await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles()))
         .find(item => item.action === "justify");
       assert.equal(focusStyle?.focusOutlineStyle, "solid", `le focus clavier reste visible : ${JSON.stringify(focusStyle)}`);
       assert.equal(focusStyle?.focusOutlineWidth, "3px");
       assert.equal(focusStyle?.focusOutlineColor, focusStyle?.focusToken);
       await page.evaluate(() => window.__collectionUiTest.blurFocusedControl());
       await captureCollectionAt(page, 1440, 900, "REC24-justifier-desktop-1440x900.png");
        for (const width of [320, 375, 390, 430]) {
          await page.setViewportSize({ width, height: 812 });
          await page.evaluate(() => window.__collectionUiTest.settle());
          await page.evaluate(() => window.__collectionUiTest.startJustifying());
          const justificationStructure = await page.evaluate(() => {
            const dialog = document.getElementById("personAttestationDialog");
            const form = dialog.querySelector("#journeyInfoPanel");
            const subject = form.querySelector('[data-attestation-field="subject"]');
            const help = subject.querySelector(".attestation-section-desc");
            const input = subject.querySelector("input");
            return {
              background: getComputedStyle(form).backgroundColor,
              border: getComputedStyle(form).borderTopWidth,
              padding: getComputedStyle(form).padding,
              helpDisplay: help ? getComputedStyle(help).display : "absent",
              helpText: help?.textContent.trim().replace(/\.$/, "") || input.placeholder,
              placeholder: input.placeholder,
              fieldBackground: getComputedStyle(input).backgroundColor,
              fieldFontSize: getComputedStyle(input).fontSize,
              labelsAssociated: [...form.querySelectorAll("label[for]")].every(label => Boolean(document.getElementById(label.htmlFor))),
              overflow: Math.max(form.scrollWidth - form.clientWidth, dialog.scrollWidth - dialog.clientWidth)
            };
          });
          assert.equal(justificationStructure.background, "rgba(0, 0, 0, 0)");
          assert.equal(justificationStructure.border, "0px");
          assert.equal(justificationStructure.padding, "0px");
          assert.ok(["none", "absent"].includes(justificationStructure.helpDisplay),
            `l’aide redondante reste non rendue ou absente (${justificationStructure.helpDisplay})`);
          assert.equal(justificationStructure.helpText, justificationStructure.placeholder,
            "seule l’aide redondante est masquée; le placeholder reste");
          assert.equal(justificationStructure.fieldBackground, "rgb(255, 255, 255)");
          assert.equal(justificationStructure.fieldFontSize, "16px");
          assert.equal(justificationStructure.labelsAssociated, true);
          assert.equal(justificationStructure.overflow, 0);
          const compactJustify = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
         const selectedCompactJustify = compactJustify.find(item => item.action === "justify");
         const neutralCompactRecord = compactJustify.find(item => item.action === "record");
         assert.equal(selectedCompactJustify?.pressed, "true");
         assert.equal(selectedCompactJustify?.background, selectedCompactJustify?.brandSoftToken);
         assert.equal(selectedCompactJustify?.color, selectedCompactJustify?.brandToken);
         assert.equal(selectedCompactJustify?.border, selectedCompactJustify?.brandToken);
         assert.ok(selectedCompactJustify?.contrast >= 4.5);
         assert.equal(neutralCompactRecord?.pressed, "false");
          assert.ok(compactJustify.every(item => item.width >= 44 && item.height >= 44
            && item.shortVisible && !item.longVisible));
          if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 430].includes(width)) {
            await captureCollectionPage(page, `V67-R37-justifier-${width}x812.png`);
          }

          await page.evaluate(() => window.__collectionUiTest.startRecording());
          const recordStructure = await page.evaluate(() => {
            const dialog = document.getElementById("personAttestationDialog");
            const subjects = dialog.querySelector(".collected-subjects");
            const unknown = subjects?.querySelector(".collected-unknown-person");
            const field = unknown?.querySelector("input");
            const add = unknown?.querySelector("button");
            const rect = element => {
              const box = element?.getBoundingClientRect();
              return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height } : null;
            };
            const suggestions = dialog.querySelector("details.collected-suggestions");
            return {
              subjects: subjects && {
                legend: subjects.querySelector("legend")?.textContent.trim() || "",
                background: getComputedStyle(subjects).backgroundColor,
                borders: [getComputedStyle(subjects).borderTopWidth, getComputedStyle(subjects).borderRightWidth],
                borderRadius: getComputedStyle(subjects).borderTopLeftRadius
              },
              unknownField: rect(field),
              unknownAdd: rect(add),
              suggestions: suggestions && {
                open: suggestions.open,
                background: getComputedStyle(suggestions).backgroundColor,
                border: getComputedStyle(suggestions).borderTopWidth,
                radius: getComputedStyle(suggestions).borderTopLeftRadius
              },
              overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth)
            };
          });
          assert.ok(recordStructure.subjects?.legend.includes("De qui parle cette information"));
          assert.equal(recordStructure.subjects.background, "rgba(0, 0, 0, 0)");
          assert.deepEqual(recordStructure.subjects.borders, ["1px", "0px"], "le fieldset sémantique devient un séparateur horizontal");
          assert.equal(recordStructure.subjects.borderRadius, "0px");
          assert.equal(recordStructure.suggestions.open, false, "Suggestions pour cet acte reste repliable et initialement fermé");
          assert.equal(recordStructure.suggestions.background, "rgb(255, 253, 248)", "la surface distincte V66 des suggestions est conservée");
          assert.equal(recordStructure.overflow, 0);
          assert.ok(recordStructure.unknownField && recordStructure.unknownAdd,
            "personne hors arbre et commande Ajouter sont conservées");
          assert.ok(recordStructure.unknownField.height >= 44 && recordStructure.unknownAdd.height >= 44,
            "le champ et le bouton Ajouter conservent leurs cibles tactiles");
          if (width >= 375) assert.ok(recordStructure.unknownAdd.left >= recordStructure.unknownField.right - 1,
            `${width}px : le bouton Ajouter reste côte à côte lorsque la largeur le permet`);
          const compactRecord = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
         const selectedRecord = compactRecord.find(item => item.action === "record");
         const neutralCompactJustify = compactRecord.find(item => item.action === "justify");
         assert.equal(selectedRecord?.pressed, "true");
         assert.equal(selectedRecord?.background, selectedRecord?.brandSoftToken);
         assert.equal(selectedRecord?.color, selectedRecord?.brandToken);
         assert.equal(selectedRecord?.border, selectedRecord?.brandToken);
         assert.ok(selectedRecord?.contrast >= 4.5, `${width}px : Relever conserve un contraste accessible`);
         assert.equal(neutralCompactJustify?.pressed, "false");
         assert.equal(neutralCompactJustify?.background, "rgb(255, 255, 255)");
         assert.equal(neutralCompactJustify?.color, neutralCompactJustify?.brandToken);
         assert.equal(new Set(compactRecord.map(item => `${item.width}x${item.height}`)).size, 1,
           `${width}px : les boutons gardent une largeur et une hauteur communes`);
          assert.ok(compactRecord.every(item => item.width >= 44 && item.height >= 44
            && item.shortVisible && !item.longVisible),
          `${width}px : dimensions tactiles et libellés courts (${JSON.stringify(compactRecord)})`);
          if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 430].includes(width)) {
            await captureCollectionPage(page, `V67-R37-relever-${width}x812.png`);
          }
          if (width === 375) await captureCollectionAt(page, width, 812, "REC24-relever-mobile-375x812.png");
       }
       assert.equal((await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles()))
         .find(item => item.action === "record")?.shortLabel, "Relever");
       assert.equal((await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles()))
         .find(item => item.action === "justify")?.shortLabel, "Justifier");
       await page.setViewportSize({ width: 1280, height: 900 });
       await page.evaluate(() => window.__collectionUiTest.settle());
        await page.evaluate(() => window.__collectionUiTest.startRecording());
         await page.evaluate(() => window.__collectionUiTest.addSuggestionPeople());
         await page.locator("[data-collected-subject-search]").focus();
         assert.equal(await page.locator("[data-collected-subject-pick]").count(), 5,
          "les suggestions de personnes sont plafonnées à cinq malgré dix personnes disponibles");
        await page.locator("[data-collected-subject-search]").fill("Carlo Rossi");
        await page.evaluate(() => window.__collectionUiTest.addDuplicateAndSameNamePeople());
        await page.locator("[data-collected-subject-search]").focus();
        assert.equal(await page.locator("[data-collected-subject-search]").getAttribute("aria-expanded"), "true");
        assert.equal(await page.locator("[data-collected-subject-pick]").count(), 2);
        await captureCollectionAt(page, 1440, 900, "V66-05-suggestions-personnes-1440x900.png",
          '[data-collected-subject-pick="collect-person-fixture"]');
        const duplicateRows = await page.locator("[data-collected-subject-pick]").evaluateAll(rows =>
          rows.map(row => row.dataset.collectedSubjectPick));
        assert.deepEqual(duplicateRows, ["collect-person-fixture", "collect-person-same-name-fixture"],
          "un identifiant répété est dédupliqué tandis qu’une personne distincte au même nom reste proposée");
        const retainedSearch = page.locator("[data-collected-subject-search]");
        await page.locator("#collectedComposerValue").click();
        assert.equal(await page.locator("[data-collected-subject-pick]").count(), 0,
          "un clic extérieur ferme les suggestions");
        assert.equal(await retainedSearch.inputValue(), "Carlo Rossi",
          "la fermeture extérieure préserve la requête");
        await retainedSearch.focus();
        assert.equal(await page.locator("[data-collected-subject-pick]").count(), 2,
          "le champ rouvre les suggestions sans perdre la requête");
        await retainedSearch.press("Escape");
        assert.equal(await page.locator("[data-collected-subject-pick]").count(), 0,
          "Échap ferme les suggestions");
        assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true,
          "Échap ne ferme pas la modale");
        assert.equal(await retainedSearch.inputValue(), "Carlo Rossi",
          "Échap conserve la saisie");
        await retainedSearch.focus();
        await page.locator("#collectedComposerValue").dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
        assert.equal(await page.locator("[data-collected-subject-pick]").count(), 0,
          "un toucher extérieur ferme également les suggestions");
        assert.equal(await retainedSearch.inputValue(), "Carlo Rossi",
          "le toucher extérieur conserve la recherche");
        await retainedSearch.fill("");
        await retainedSearch.focus();
        await page.evaluate(() => window.__collectionUiTest.removeDuplicateAndSameNamePeople());
       await captureCollectionPage(page, "action-relever-1280.png");
       await captureCollectionAt(page, 320, 568, "M04-relever-320x568.png");
       await captureCollectionAt(page, 768, 1024, "T01-portrait-768x1024.png");
       await captureCollectionAt(page, 1024, 768, "T02-paysage-1024x768.png");
       await captureCollectionAt(page, 768, 1024, "R02-tablette-portrait-768x1024.png");
       await captureCollectionAt(page, 1024, 768, "R02-tablette-paysage-1024x768.png");
      await page.evaluate(() => window.__collectionUiTest.expandSuggestions());
      const expanded = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(expanded.suggestionsOpen, true, "suggestions dépliables");
      assert.ok(expanded.suggestions.includes("Taille"), "suggestions du modèle militaire dépliées");
      assert.ok(expanded.suggestions.includes("Couleur des yeux"));
      await captureCollectionAt(page, 1440, 900, "D04-suggestions-1440x900.png");
      await page.evaluate(() => window.__collectionUiTest.pickSuggestion("eye-color"));
      const contextual = await page.evaluate(() => window.__collectionUiTest.modal());
      assert.equal(contextual.kindHidden, true, "le type déjà fixé par la suggestion n’est pas redemandé");
      assert.match(contextual.valueLabel, /Couleur des yeux indiquée/);
      assert.match(contextual.subjectPrompt, /À qui correspond cette description/);
       assert.ok(contextual.contextSubjectRows.some(row => row.label === "Carlo Rossi" && !row.selected),
         `la personne de contexte est proposée dans la liste principale, sans présélection ni ajout automatique : ${JSON.stringify(contextual.contextSubjectRows)}`);
      assert.ok(contextual.contextSubjectRows.some(row => row.label === "Carlo Rossi" && /1890/.test(row.detail)),
        "la ligne principale conserve l’année de naissance historique sans fabriquer une date complète");
      assert.deepEqual(contextual.suggestedSubjects, [], "aucun bouton contextuel redondant hors sélecteur");
      const notification = await page.evaluate(() => window.__collectionUiTest.toastInDialog());
      assert.equal(notification.parentIsDialog, true, "la notification reste dans la fenêtre native");
      assert.equal(notification.type, "warning");
      assert.equal(notification.hitToast && notification.visible, true, "la notification est visible et atteignable");
      assert.ok(notification.clearsFooter && notification.footerGap >= 0,
        `la notification ne recouvre pas les actions fixes : ${JSON.stringify(notification)}`);
      await captureCollectionPage(page, "D07-notification-modale-1440x900.png");

        await page.locator("#collectedComposerValue").fill("noisette");
        await page.evaluate(() => window.__collectionUiTest.startJustifying());
        const justifyTitle = await page.evaluate(() => window.__collectionUiTest.collectionFormTitleStyle());
        assert.equal(justifyTitle.text, "Justifier une information existante");
        await captureCollectionPage(page, "V66-03-justifier-ouvert-1280x900.png");
        await captureCollectionPage(page, "action-justifier-1280.png");
      const justifying = await page.evaluate(() => window.__collectionUiTest.actionState());
      assert.equal(justifying.justifyPressed, "true");
      assert.equal(justifying.justifyHidden, false, "le formulaire de justification apparaît après le choix de l’action");
      assert.equal(justifying.recordHidden, true, "les champs du relevé sont masqués pendant la justification");
      assert.equal(justifying.relation, "mentions", "aucune confirmation n’est présélectionnée");
        await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
        await page.locator("#journeySubjectResults [data-journey-subject-pick]").first().click();
        await page.locator("#journeyAssociationSubjectSearch").focus();
        await page.waitForSelector("#journeySubjectResults [data-journey-subject-pick]", { timeout: 3000 });
        const justificationPeople = await page.evaluate(() => window.__collectionUiTest.personPickerRows());
        assert.ok(justificationPeople.some(row => row.label === "Carlo Rossi" && row.selected && row.icon === "#icon-check"),
         `le sujet retenu montre une coche verte : ${JSON.stringify(justificationPeople)}`);
         assert.ok(justificationPeople.some(row => row.label === "Maria Bianchi" && !row.selected && row.icon === "#icon-plus"),
          `une personne non retenue garde le + : ${JSON.stringify(justificationPeople)}`);
         const justificationSearch = page.locator("#journeyAssociationSubjectSearch");
         await justificationSearch.fill("Maria");
         await page.locator("#personAttestationDialogTitle").click();
         assert.equal(await page.locator("#journeySubjectResults [data-journey-subject-pick]").count(), 0,
           "un clic hors du sélecteur Justifier ferme les résultats");
         assert.equal(await justificationSearch.inputValue(), "Maria",
           "la fermeture dans Justifier préserve la requête");
         await justificationSearch.focus();
         assert.ok(await page.locator("#journeySubjectResults [data-journey-subject-pick]").count() > 0,
           "la recherche Justifier se rouvre sans sélection obligatoire");
         await justificationSearch.press("Escape");
         assert.equal(await page.locator("#journeySubjectResults [data-journey-subject-pick]").count(), 0,
           "Échap ferme les suggestions dans Justifier");
          assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true,
            "Échap laisse la modale Justifier ouverte");
          await justificationSearch.fill("Carlo");
          await captureCollectionAt(page, 1440, 1000, "R02-justifier-selecteur-personnes-1440x1000.png",
          "#journeySubjectResults [data-journey-subject-pick][aria-pressed='true']");
        await captureCollectionAt(page, 375, 812, "R02-justifier-mobile-375x812.png",
          "#journeySubjectResults [data-journey-subject-pick][aria-pressed='true']");
          await page.evaluate(() => window.__collectionUiTest.startRecording());
         const recordTitle = await page.evaluate(() => window.__collectionUiTest.collectionFormTitleStyle());
         assert.equal(recordTitle.text, "Relever une information du document");
         for (const key of ["fontFamily", "fontSize", "fontWeight", "color", "lineHeight", "margin", "textAlign"]) {
           assert.equal(recordTitle[key], justifyTitle[key], `les titres Justifier et Relever partagent ${key}`);
         }
         assert.equal(recordTitle.closeBackground, "rgba(0, 0, 0, 0)");
         assert.equal(recordTitle.closeBorder, "rgba(0, 0, 0, 0)");
         assert.ok(recordTitle.closeHeight >= 44);
         await captureCollectionPage(page, "V66-04-relever-ouvert-1280x900.png");
      const recording = await page.evaluate(() => window.__collectionUiTest.actionState());
      assert.equal(recording.recordPressed, "true");
         assert.equal(recording.justifyHidden, true, "la justification inachevée est masquée, pas détruite");
         assert.equal(recording.recordHidden, false);
         assert.equal(recording.saveDisabled, true, "l’enregistrement définitif reste réservé au récapitulatif");
          const disabledPrimary = await page.locator("#personAttestationDialogActions [data-journey-attestation-save]").evaluate(button => {
           const style = getComputedStyle(button);
           const rect = button.getBoundingClientRect();
           return { disabled: button.disabled, background: style.backgroundColor, color: style.color, opacity: style.opacity, minHeight: parseFloat(style.minHeight), width: Math.round(rect.width), height: Math.round(rect.height) };
         });
         assert.equal(disabledPrimary.disabled, true);
         assert.equal(disabledPrimary.background, "rgb(216, 223, 217)");
         assert.equal(disabledPrimary.color, "rgb(104, 116, 111)");
         assert.equal(disabledPrimary.opacity, "1");
         assert.ok(disabledPrimary.minHeight >= 44);
        assert.equal(await page.locator("#collectedComposerValue").inputValue(), "noisette",
          "la saisie du relevé survit au changement d’action");
        const hiddenJustification = await page.evaluate(() => window.__collectionUiTest.justificationContext());
        assert.equal(hiddenJustification.selectedSubjectLabel, "Carlo Rossi",
          "le sujet sélectionné reste dans le brouillon pendant que Relever est affiché");
        await page.evaluate(() => window.__collectionUiTest.startJustifying());
        assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "Carlo",
          "la recherche en cours de la justification survit au changement d’action");
        const restoredJustification = await page.evaluate(() => window.__collectionUiTest.justificationContext());
        assert.equal(restoredJustification.selectedSubjectLabel, "Carlo Rossi",
          "la personne concernée reste sélectionnée après le retour à Justifier");
        const restoredPeople = await page.evaluate(() => window.__collectionUiTest.personPickerRows());
        assert.ok(restoredPeople.some(row => row.label === "Carlo Rossi" && row.selected && row.icon === "#icon-check"),
          `la coche de sélection réapparaît après la bascule Justifier/Relever : ${JSON.stringify(restoredPeople)}`);
        await captureCollectionAt(page, 1440, 1000, "R02-justifier-selection-conservee-apres-bascule-1440x1000.png",
          "#journeySubjectResults [data-journey-subject-pick][aria-pressed='true']");
      await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
      await page.evaluate(() => window.__collectionUiTest.startRecording());
    });

    await t.test("une information libre est saisie, validée et conservée dans le brouillon", async () => {
      const reopened = await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      assert.equal(reopened.open, true, `la modale est rouverte dans l’étape ${reopened.activeStep}`);
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.settle());
      assert.equal(await page.locator('#collectedComposerKind option[value="free-text"]').evaluate(option => option.parentElement.tagName), "SELECT",
        "Autre information est une option autonome, sélectionnable");
      assert.ok(Number(await page.locator('#collectedComposerKind option[value="free-text"]').evaluate(option => getComputedStyle(option).fontWeight)) >= 700,
        "Autre information reçoit le style gras prévu");
      await page.locator("[data-collected-subject-search]").focus();
      assert.equal(await page.evaluate(() => window.__collectionUiTest.pickPerson("Carlo")), true,
        "la recherche de personnes sélectionne une personne de l’arbre");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.modal().selectedSubjects), ["Carlo Rossi"],
        "la personne sélectionnée est identifiée dans le formulaire");
      const peopleBeforeUnknownSubjects = await page.evaluate(() => window.__collectionUiTest.peopleCount());
      const unknownInput = page.locator("[data-collected-field='unknownLabel']");
      const unknownAdd = page.locator("[data-collected-unknown-confirm]");
      await unknownInput.fill("Témoin absent");
      assert.equal(await unknownAdd.isEnabled(), true, "Ajouter s’active pour une saisie non vide");
      await unknownAdd.click();
      await unknownInput.fill("Époux non identifié");
      await unknownAdd.click();
       assert.equal(await page.locator("[data-collected-unknown-remove]").count(), 2,
         "plusieurs personnes absentes peuvent être mentionnées");
       await captureCollectionAt(page, 1440, 1000, "V66-06-personnes-arbre-et-hors-arbre-1440x1000.png",
         "[data-collected-subject-unknown-selected]");
      await captureCollectionAt(page, 1440, 1200, "V64-R09-personnes-absentes.png", '[data-collected-unknown-remove="0"]');
      await page.locator("[data-collected-unknown-remove]").first().click();
      assert.equal(await page.locator("[data-collected-unknown-remove]").count(), 1,
        "chaque mention absente se retire individuellement");
       assert.equal(await page.locator("[data-collected-subject-unknown-selected]").innerText().then(text => text.includes("Époux non identifié")), true);
      assert.equal(await page.evaluate(() => window.__collectionUiTest.peopleCount()), peopleBeforeUnknownSubjects,
        "mentionner une personne absente ne crée aucune personne dans l’arbre");
      await captureCollectionPage(page, "selecteur-personne-1280.png");
      await captureCollectionAt(page, 1440, 900, "D05-selecteur-personne-1440x900.png");
      await captureCollectionAt(page, 375, 812, "M05-selecteur-personne-375x812.png",
        "[data-collected-subject-pick].is-selected");
      await page.locator("[data-collected-subject-search]").fill("a");
      const recordingPeople = await page.evaluate(() => window.__collectionUiTest.personPickerRows());
      assert.ok(recordingPeople.some(row => row.label === "Carlo Rossi" && row.selected && row.icon === "#icon-check"),
        `Relever conserve une coche pour la personne sélectionnée : ${JSON.stringify(recordingPeople)}`);
      assert.ok(recordingPeople.some(row => row.label === "Maria Bianchi" && !row.selected && row.icon === "#icon-plus"),
        `Relever propose un + pour la personne non sélectionnée : ${JSON.stringify(recordingPeople)}`);
      await captureCollectionAt(page, 1440, 1000, "R02-relever-selecteur-personnes-1440x1000.png",
        "[data-collected-subject-selected] [data-collected-subject-pick].is-selected");
      await captureCollectionAt(page, 375, 812, "R02-relever-mobile-375x812.png",
        "[data-collected-subject-selected] [data-collected-subject-pick].is-selected");
      await page.locator("[data-collected-field='freeLabel']").fill("Forme du visage");
      await page.locator("[data-collected-field='literalValue']").fill("Ovale");
      await captureCollectionPage(page, "cta-ajouter-information-1280.png");
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      assert.equal(await page.locator(".collected-prepared-items").isVisible(), true, "la section apparaît dès le premier élément préparé");
      assert.match(await page.locator("#collectedPreparedItemsTitle").innerText(), /Informations et justificatifs ajoutés/);
      await captureCollectionPage(page, "cta-continuer-1280.png");
      const result = await page.evaluate(() => window.__collectionUiTest.modal());
      const toastText = await page.evaluate(() => document.getElementById("toastMessage")?.textContent || "");
      const prepared = result.items.find(item => item.includes("Forme du visage"));
      assert.ok(prepared, `l’information apparaît dans la liste commune (toast : ${toastText} ; erreurs : ${JSON.stringify(errors)})`);
      assert.ok(prepared.includes("Ovale"));
      assert.equal(prepared.includes("Prête"), false, "le badge « Prête » redondant n’est pas affiché");
       assert.ok(prepared.includes("Dossier militaire fictif de Carlo Rossi"), "provenance documentaire individuelle");
       assert.ok(prepared.includes("Carlo Rossi"), "la personne associée est visible sur la fiche de collecte");
       const draftRemoval = await page.locator("[data-collected-remove]").first().evaluate(button => {
         const style = getComputedStyle(button);
         const rect = button.getBoundingClientRect();
         return {
           icon: button.querySelector("svg use")?.getAttribute("href") || "",
           label: button.getAttribute("aria-label") || "",
           background: style.backgroundColor,
           border: style.borderTopColor,
           color: style.color,
           width: Math.round(rect.width),
           height: Math.round(rect.height)
         };
       });
       assert.equal(draftRemoval.icon, "#icon-minus");
       assert.match(draftRemoval.label, /Retirer/);
       assert.equal(draftRemoval.background, "rgb(255, 255, 255)");
       assert.equal(draftRemoval.border, initialStyles.standardBorderToken);
       assert.equal(draftRemoval.color, "rgb(40, 75, 63)");
       assert.ok(draftRemoval.width >= 44 && draftRemoval.height >= 44);
       await page.evaluate(() => window.__collectionUiTest.pickKind("administrative-reference"));
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.locator("[data-collected-subject-search]").fill("Maria");
      await page.locator("[data-collected-subject-results] [data-collected-subject-pick]").first().click();
      await page.locator("#collectedComposerValue").fill("Référence cadastrale du registre communal, transcription conservée dans la série historique des habitants de San Giorgio del Bosco");
      assert.equal(await page.locator(".collected-precisions").count(), 0, "les précisions avancées ne sont plus affichées");
      await page.locator("[data-collection-next]").click();
      await page.evaluate(() => window.__collectionUiTest.settle());
      const cards = await page.evaluate(() => window.__collectionUiTest.modal().items);
      assert.equal(cards.length, 2, `deux cartes sont préparées : ${JSON.stringify(cards)}`);
      assert.ok(cards[1].includes("Maria Bianchi") && cards[1].includes("Référence cadastrale du registre communal"),
        `la carte longue distingue valeur, personne et provenance : ${cards[1]}`);
      assert.equal(cards.some(card => card.includes("Prête")), false,
        "aucune des cartes ne répète le badge redondant « Prête »");
      const cardLayout = await page.evaluate(() => window.__collectionUiTest.cardLayout());
      assert.equal(cardLayout.length, 2);
      assert.ok(cardLayout.every(card => card.height > 0
        && card.headBottom <= card.metaTop
        && (!card.detailTop || card.metaBottom <= card.detailTop)
        && card.actionsLeft >= card.contentRight),
        `les actions restent alignées à droite sans chevaucher le contenu : ${JSON.stringify(cardLayout)}`);
      const historicalFixture = await page.evaluate(() => window.__collectionUiTest.addHistoricalFixture());
      await page.locator('[data-collection-step="summary"]').click();
      await page.locator("#collectionSummary [data-collected-edit]").last().click();
      await page.locator("[data-collected-field='literalValue']").fill("Valeur témoin modifiée");
      await page.locator("[data-collection-next]").click();
      const preservedEntry = await page.evaluate(({ documentId, itemId }) =>
        window.__collectionUiTest.collectionItemEntry(documentId, itemId), historicalFixture);
      assert.deepEqual(preservedEntry, {
        literalValue: "Valeur témoin modifiée",
        normalizedValue: "Forme normalisée historique",
        translation: "Traduction historique",
        interpretation: "Interprétation prudente historique",
        comments: "Commentaire historique",
        subjects: [],
        dates: {
          eventDateInfo: { type: "before", year: 1880 },
          referenceDateInfo: { type: "between", from: "1870", to: "1890" },
          attestedPeriod: { type: "unknown" },
          actDateInfo: { type: "exact", value: "1890-06-12" }
        },
        reference: { pageId: "p. 7", passageId: "ligne 4", transcriptionRevisionId: "fixture-transcription-rev" },
        readingUncertainty: "illegible",
        identificationUncertainty: "uncertain",
        interpretationUncertainty: "uncertain"
      }, "l’édition par le vrai bouton préserve chaque champ historique masqué et la provenance exacte");
      await page.locator('[data-collection-step="informations"]').click();
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionAt(page, 1440, 1200, "R02-deux-cartes-informations-1440x1200.png",
        "#collectionInformations [data-collected-item]:last-of-type");
      assert.equal(await page.locator("[data-collection-discard]").count(), 0, "la commande dédiée d’abandon a été retirée");
      const draft = await page.evaluate(() => window.__collectionUiTest.draftPayload());
      assert.ok(draft, "brouillon persisté localement");
      assert.ok(draft.includes("Forme du visage"));
       await page.evaluate(() => window.__collectionUiTest.showSummary());
       await page.evaluate(() => window.__collectionUiTest.settle());
      const summaryStyles = await page.evaluate(() => window.__collectionUiTest.summaryVisualStyles());
      assert.equal(summaryStyles.count, 3,
        `le récapitulatif contient les trois blocs fonctionnels requis : ${JSON.stringify(summaryStyles)}`);
       assert.equal(summaryStyles.blockBackground, initialStyles.collectionN2,
         `le bloc Documents utilise N2 : ${JSON.stringify(summaryStyles)}`);
       assert.equal(summaryStyles.preparedBlockBackground, initialStyles.collectionN2,
         `le bloc Informations préparées utilise N2 : ${JSON.stringify(summaryStyles)}`);
       assert.equal(summaryStyles.commentBlockBackground, initialStyles.collectionN2,
         `le commentaire général appartient à son propre bloc N2 : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.itemDisplay, "grid",
        `les éléments préparés utilisent leur disposition compacte : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.itemBorderColor, initialStyles.borderToken,
        `les cartes du récapitulatif réutilisent le token de bordure : ${JSON.stringify(summaryStyles)}`);
        assert.equal(summaryStyles.itemBackground, initialStyles.collectionN3,
           `les cartes intérieures utilisent N3 : ${JSON.stringify(summaryStyles)}`);
        await page.locator('[data-collection-step="informations"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        for (const width of [375, 430]) {
          await page.setViewportSize({ width, height: 812 });
          await page.evaluate(() => window.__collectionUiTest.settle());
          const preparedInformation = await page.evaluate(() => {
            const dialog = document.getElementById("personAttestationDialog");
            const block = dialog.querySelector("#collectionInformations .collection-functional-block");
            const inner = block.querySelector(":scope > .attestation-form-panel");
            const list = dialog.querySelector(".collected-prepared-items > .collected-items-list");
            const item = dialog.querySelector(".collected-prepared-items .collected-item");
            const counter = dialog.querySelector("#collectedSummaryText");
            const title = dialog.querySelector("#collectedPreparedItemsTitle");
            return {
              blockBackground: getComputedStyle(block).backgroundColor,
              innerBackground: getComputedStyle(inner).backgroundColor,
              innerPadding: getComputedStyle(inner).padding,
              listBackground: getComputedStyle(list).backgroundColor,
              listBorder: getComputedStyle(list).borderTopWidth,
              listPadding: getComputedStyle(list).padding,
              listCount: list.children.length,
              itemBackground: item ? getComputedStyle(item).backgroundColor : "",
              counterDisplay: counter ? getComputedStyle(counter).display : "",
              title: title.textContent.trim(),
              heading: {
                fontSize: getComputedStyle(title).fontSize,
                fontWeight: getComputedStyle(title).fontWeight,
                color: getComputedStyle(title).color
              },
              overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth)
            };
          });
          assert.equal(preparedInformation.blockBackground, "rgba(0, 0, 0, 0)");
          assert.equal(preparedInformation.innerBackground, "rgba(0, 0, 0, 0)");
          assert.equal(preparedInformation.innerPadding, "0px");
          assert.equal(preparedInformation.listBackground, "rgba(0, 0, 0, 0)");
          assert.equal(preparedInformation.listBorder, "0px");
          assert.equal(preparedInformation.listPadding, "0px");
          assert.ok(preparedInformation.listCount > 0, `${width}px : éléments préparés conservés`);
          assert.equal(preparedInformation.itemBackground, "rgb(255, 255, 255)", `${width}px : tuile individuelle blanche`);
          assert.equal(preparedInformation.counterDisplay, "none", `${width}px : compteur supérieur redondant masqué`);
          assert.deepEqual(preparedInformation.heading, { fontSize: "14px", fontWeight: "600", color: "rgb(40, 75, 63)" });
          assert.equal(preparedInformation.overflow, 0);
          if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
            await captureCollectionPage(page, `V67-R37-informations-preparees-${width}x812.png`);
          }
        }
        await page.setViewportSize({ width: 1440, height: 1200 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        await page.locator('[data-collection-step="summary"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        await captureCollectionPage(page, "V66-07-informations-justificatifs-prepares-1440x1200.png");
       await captureCollectionAt(page, 1440, 1200, "R02-recapitulatif-complet-1440x1200.png");
       await captureCollectionAt(page, 375, 812, "R02-recapitulatif-mobile-375x812.png");
       await captureCollectionAt(page, 375, 812, "V66-09-mobile-recapitulatif-375x812.png");
      const navigation = [];
      for (const width of [320, 375, 390]) {
        await page.setViewportSize({ width, height: 812 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        for (const step of ["documents", "informations", "summary"]) {
          await page.locator(`[data-collection-step="${step}"]`).click();
          await page.evaluate(() => window.__collectionUiTest.settle());
          const state = await page.evaluate(() => {
            const nav = document.querySelector(".collected-step-nav");
            const tabs = [...nav.querySelectorAll("[data-collection-step]")];
            return {
              labels: tabs.map(tab => tab.textContent.trim()),
              active: nav.querySelector(".active")?.dataset.collectionStep || "",
              current: nav.querySelector('[aria-current="step"]')?.dataset.collectionStep || "",
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              rects: tabs.map(tab => {
                const rect = tab.getBoundingClientRect();
                return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), visible: rect.width > 0 };
              }),
              navRight: Math.round(nav.getBoundingClientRect().right),
              ctas: [...document.querySelectorAll("#personAttestationDialogActions .right > button:not([hidden])")].map(button => {
                const rect = button.getBoundingClientRect();
                return { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height), disabled: button.disabled };
              }),
              footerInnerWidth: (() => {
                const footer = document.querySelector("#personAttestationDialogActions");
                const style = getComputedStyle(footer);
                return Math.round(footer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
              })()
            };
          });
          navigation.push({ width, step, ...state });
          assert.deepEqual(state.labels, ["Documents", "Informations", "Récapitulatif"]);
          assert.equal(state.active, step, `${width}px : l’étape ${step} est active`);
          assert.equal(state.current, step, `${width}px : aria-current suit l’étape active`);
          assert.equal(state.overflow, 0, `${width}px : navigation sans débordement (${JSON.stringify(state)})`);
          assert.ok(state.rects.every(rect => rect.visible && rect.width >= 44 && rect.right <= state.navRight),
            `${width}px : les trois colonnes restent entièrement visibles (${JSON.stringify(state)})`);
          assert.ok(state.ctas.length === 2 || state.ctas.length === 3,
            `${width}px : le pied affiche deux ou trois commandes (${JSON.stringify(state.ctas)})`);
          if (state.ctas.length === 2) {
            assert.equal(state.ctas[0].top, state.ctas[1].top, `${width}px : deux CTA sur la même ligne`);
            assert.ok(Math.abs(state.ctas[0].width - state.ctas[1].width) <= 1,
              `${width}px : deux CTA de largeur identique`);
          } else {
            assert.equal(state.ctas[0].top, state.ctas[1].top, `${width}px : Annuler et Précédent sur la première ligne`);
            assert.ok(state.ctas[2].top > state.ctas[0].top
              && state.ctas[2].width >= state.footerInnerWidth - 2,
            `${width}px : l’action principale occupe la deuxième ligne pleine largeur (${JSON.stringify(state.ctas)})`);
          }
          assert.ok(state.ctas.every(button => button.height >= 44),
            `${width}px : toutes les cibles CTA atteignent 44 px`);
          if (step === "informations") {
            const cards = await page.evaluate(() => window.__collectionUiTest.cardLayout());
            assert.equal(cards.length, 3, `${width}px : les cartes restent rendues`);
            assert.ok(cards.every(card => card.headBottom <= card.metaTop
              && (!card.detailTop || card.metaBottom <= card.detailTop)
              && (width > 600 ? card.actionsLeft >= card.contentRight : card.actionsTop >= card.contentBottom - 1)
              && card.actionsRight <= card.right
              && card.overflow <= 0),
              `${width}px : contenu et actions restent distincts dans les cartes (${JSON.stringify(cards)})`);
          }
        }
        await page.locator('[data-collection-step="informations"]').click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        await captureCollectionAt(page, width, 812, `R02-navigation-mobile-${width}x812.png`,
          "#collectionInformations [data-collected-item]:last-child");
      }
      await page.setViewportSize({ width: 390, height: 390 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const landscapeCtas = [];
      for (const step of ["documents", "informations", "summary"]) {
        await page.locator(`[data-collection-step="${step}"]`).click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        landscapeCtas.push({
          step,
          ...(await page.evaluate(() => {
            const footer = document.querySelector("#personAttestationDialogActions");
            const style = getComputedStyle(footer);
            return {
              availableWidth: Math.round(footer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
              buttons: [...footer.querySelectorAll(".right > button:not([hidden])")].map(button => {
                const rect = button.getBoundingClientRect();
                return { top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
              })
            };
          }))
        });
      }
      assert.equal(landscapeCtas[0].buttons.length, 2, "paysage mobile : deux CTA sur l’étape Documents");
      assert.equal(landscapeCtas[0].buttons[0].top, landscapeCtas[0].buttons[1].top);
      assert.ok(Math.abs(landscapeCtas[0].buttons[0].width - landscapeCtas[0].buttons[1].width) <= 1);
      for (const state of landscapeCtas.slice(1)) {
        assert.equal(state.buttons.length, 3, `paysage mobile : trois CTA à l’étape ${state.step}`);
        assert.equal(state.buttons[0].top, state.buttons[1].top);
        assert.ok(state.buttons[2].top > state.buttons[0].top && state.buttons[2].width >= state.availableWidth - 2,
          `paysage mobile : CTA principal pleine largeur à ${state.step} (${JSON.stringify(state)})`);
        assert.ok(state.buttons.every(button => button.height >= 44), "paysage mobile : cible tactile minimale");
      }
       await page.setViewportSize({ width: 1440, height: 1200 });
       await page.evaluate(() => window.__collectionUiTest.settle());
       assert.equal((await page.evaluate(() => window.__collectionUiTest.modal().items)).length, 3,
         `les changements d’étape et de viewport conservent les trois saisies : ${JSON.stringify(navigation)}`);
       const previousContextualPreview = await page.evaluate(() => window.__collectionUiTest.showContextualCommentPreview());
       const documentComment = await page.locator("[data-contextual-document-comment]").first().evaluate(field => {
         const style = getComputedStyle(field);
         const rect = field.getBoundingClientRect();
         const container = getComputedStyle(field.closest(".collection-document-comment"));
         return {
           tab: document.querySelector('[data-collection-step="summary"]').textContent.trim(),
           label: document.querySelector(`label[for="${field.id}"]`)?.textContent.trim() || "",
           background: style.backgroundColor,
           minHeight: parseFloat(style.minHeight),
           containerBackground: container.backgroundColor,
           value: field.value
         };
       });
       assert.equal(documentComment.tab, "Commentaire");
       assert.equal(documentComment.label, "Commentaire (facultatif)");
       assert.equal(documentComment.background, "rgb(255, 255, 255)");
       assert.ok(documentComment.minHeight >= 96);
       assert.equal(documentComment.containerBackground, initialStyles.collectionN2);
       assert.equal(await page.locator("[data-contextual-document-comment]").count(), 2,
         "chaque document sélectionné possède son champ de commentaire");
       const commentFields = page.locator("[data-contextual-document-comment]");
       await commentFields.nth(0).fill("Commentaire synthétique A");
       await commentFields.nth(1).fill("Commentaire synthétique B");
       assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.contextualCommentValues()),
         ["Commentaire synthétique A", "Commentaire synthétique B"],
         "les commentaires restent indépendants par document");
       await page.locator('[data-collection-step="informations"]').click();
       await page.locator('[data-collection-step="summary"]').click();
       assert.deepEqual(await page.locator("[data-contextual-document-comment]").evaluateAll(fields => fields.map(field => field.value)),
         ["Commentaire synthétique A", "Commentaire synthétique B"],
         "les deux commentaires sont restitués après navigation entre étapes");
       await captureCollectionPage(page, "V66-08-commentaire-par-document-1440x1200.png");
       await page.evaluate(previous => window.__collectionUiTest.restoreContextualCommentPreview(previous), previousContextualPreview);
       await page.locator('[data-collection-step="informations"]').click();
      while (await page.locator("#collectionInformations [data-collected-remove], #collectionInformations [data-journey-association-remove]").count()) {
        await page.locator("#collectionInformations [data-collected-remove], #collectionInformations [data-journey-association-remove]").first().click();
       }
       const preparedAfterRemoval = await page.evaluate(() => ({
         visible: !document.querySelector("#collectionInformations .collected-prepared-items")?.hidden,
         count: document.querySelector("#collectedPreparedItemsCount")?.textContent || "",
         items: window.__collectionUiTest.modal().items,
         associations: window.__collectionUiTest.modal().draftAssociations,
         documents: window.__collectionUiTest.modal().selectedDocumentIds,
         summary: document.querySelector("#collectedSummaryText")?.textContent || ""
       }));
       assert.equal(preparedAfterRemoval.visible, false,
         `UX-R14 : la section disparaît après le retrait du dernier élément préparé (${JSON.stringify(preparedAfterRemoval)})`);
      assert.equal(await page.locator("#collectionInformations #collectedPreparedItemsTitle").isVisible(), false,
        "UX-R14 : le titre/compteur ne restent pas visibles dans un état vide");
    });

    await t.test("REC-16 : une année documentaire reste structurée, sans fabriquer une date complète", async () => {
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickKind("date"));
      await page.locator('[data-collected-date-type="event"]').selectOption("year");
      await page.locator('[data-collected-date-value="event"]').fill("1931");
      const state = await page.evaluate(() => window.__collectionUiTest.collectionState());
      assert.deepEqual(state.composer.dates.eventDateInfo, { type: "year", value: "1931" },
        "l’année et sa précision restent distinctes");
      assert.equal(state.nextDisabled, false, "le CTA Ajouter accepte la date structurée valide");
      assert.equal(state.composer.dates.eventDateInfo.value.includes("-"), false,
        "aucun mois/jour artificiel n’est produit");
      assert.equal(await page.locator("[data-collection-discard]").count(), 0,
        "aucun bouton Abandonner cette saisie n'est proposé");
      await page.locator("[data-collection-next]").click();
      assert.equal((await page.evaluate(() => window.__collectionUiTest.collectionState())).prepared, state.prepared + 1,
        "l’action principale prépare la date sans effacer les éléments précédents");
    });

    await t.test("REC-27 : le changement de fait réinitialise les données incompatibles sans perdre le sujet", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
      await page.locator("#journeySubjectResults [data-journey-subject-pick]").first().click();
      const initial = await page.evaluate(() => window.__collectionUiTest.justificationContext());
      const profession = initial.typeOptions.find(option => /profession/i.test(option.label));
      const identity = initial.typeOptions.find(option => /nom de naissance/i.test(option.label));
      assert.ok(profession && identity, `types de profession et d’identité disponibles : ${JSON.stringify(initial)}`);
      await page.locator("#journeyAssociationType").selectOption(profession.value);
      await page.locator("#journeySourceValue").fill("Muratore");
      await page.locator("#journeyAssociationRelation").selectOption("supports");
      await page.locator("#journeyAssociationType").selectOption(identity.value);
      const changed = await page.evaluate(() => window.__collectionUiTest.justificationContext());
      assert.notEqual(changed.source, "Muratore",
        "la valeur documentaire de profession ne fuit pas vers un fait d’identité");
      assert.ok(changed.source === "" || changed.source === "Rossi",
        `R81/R52 : le fait d’identité présélectionné affiche sa propre valeur officielle (ou rien), jamais celle d’un autre fait — source=${JSON.stringify(changed.source)}`);
      assert.equal(changed.relation, "mentions", "un fait d’identité revient à la qualification prudente « Mentionne »");
      assert.equal(changed.subject, "Carlo Rossi", "le sujet choisi reste conservé");
      assert.equal(changed.relationDetailsVisible, false, "le contexte relationnel précédent est masqué");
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
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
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
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      assert.equal(await page.locator("[data-journey-attestation-save]").isVisible(), false,
        "l’enregistrement définitif n’est pas accessible avant le récapitulatif");
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      await page.locator("#journeyInfoPanel [data-journey-panel-close]").click();
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      const beforeSummary = await page.evaluate(() => window.__collectionUiTest.collectionState());
      const summaryState = await page.evaluate(() => window.__collectionUiTest.showSummary());
      assert.equal(summaryState.active, "summary", `l’étape Récapitulatif est atteinte : ${JSON.stringify({ summaryState, beforeSummary })}`);
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionPage(page, "recapitulatif-1280.png");
      await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
      await page.waitForFunction(() => {
        const dialog = document.getElementById("personAttestationDialog");
        if (!dialog.open) return true;
        const item = dialog.querySelector("[data-collected-item]");
        return Boolean(item && item.innerText.includes("Échec"));
      }, undefined, { timeout: 20000 }).catch(() => {});
      const state = await page.evaluate(() => ({ modal: window.__collectionUiTest.modal(), dialogs: [] }));
      assert.equal(state.modal.open, true, "la modale reste ouverte : aucune confirmation de succès trompeuse");
       assert.ok(state.modal.items.some(item => item.includes("Échec")), `l’échec est reporté sur l’information : ${JSON.stringify(state.modal.items)}`);
      /* Le toast est un hôte DOM : il nomme l'échec, la conservation et la reprise. */
      const toastText = await page.evaluate(() => ({ message: document.getElementById("toastMessage")?.textContent || "", type: document.getElementById("toast")?.dataset.type || "" }));
      assert.match(toastText.message, /conservée[s]? dans le brouillon/, `le toast nomme l’échec et la reprise : ${JSON.stringify(toastText)}`);
      assert.equal(toastText.type, "error", "le toast d’échec partiel n’est pas présenté comme un succès");
      const rejections = await page.evaluate(() => window.__rejections || []);
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")).concat(rejections), [], "aucune erreur ni promesse rejetée non gérée (hors bruit d’authentification du harnais)");
    });

    await t.test("mobile, tablette et desktop : sections, cibles tactiles et erreur conservées sans débordement", async () => {
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      const responsive = [];
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        responsive.push({
          width,
          ...(await page.evaluate(() => {
            const add = document.querySelector("[data-collection-next]");
            const suggestion = document.querySelector("[data-collected-suggest]");
            const actionHeights = [...document.querySelectorAll(".collected-action-choice")]
              .map(button => Math.round(button.getBoundingClientRect().height));
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              addHeight: add && !add.hidden ? Math.round(add.getBoundingClientRect().height) : 0,
              suggestionHeight: suggestion ? Math.round(suggestion.getBoundingClientRect().height) : 0,
              precisionsHidden: !document.querySelector(".collected-precisions"),
              actionHeights,
              itemStillThere: Boolean(document.querySelector("[data-collected-item]")),
              failedStateVisible: [...document.querySelectorAll("[data-collected-item]")].some(card => card.innerText.includes("Échec"))
            };
          }))
        });
        const captureDir = process.env.LOT01_R02_CAPTURE_DIR || process.env.LOT01_CAPTURE_DIR;
        if (captureDir && [375, 768, 1280].includes(width) && !process.env.LOT01_R02_CAPTURE_DIR) {
          await page.screenshot({
            path: join(captureDir, `collecte-${width}px.png`),
            fullPage: false
          });
        }
      }
      assert.deepEqual(responsive.map(item => item.overflow), [0, 0, 0, 0, 0],
        `aucun débordement horizontal aux viewports ciblés : ${JSON.stringify(responsive)}`);
      for (const metrics of responsive.filter(item => item.width <= 390)) {
        assert.ok(metrics.actionHeights.length >= 1 && metrics.actionHeights.every(height => height >= 44),
          `les actions atteignent 44 px à ${metrics.width} px (${metrics.actionHeights})`);
        assert.ok(metrics.addHeight >= 44, `cible « Ajouter l’information » ≥ 44 px à ${metrics.width} px (${metrics.addHeight})`);
        assert.ok(metrics.suggestionHeight >= 44, `cible de suggestion ≥ 44 px à ${metrics.width} px (${metrics.suggestionHeight})`);
        assert.equal(metrics.precisionsHidden, true, `les précisions complémentaires sont absentes à ${metrics.width} px`);
      }
      assert.ok(responsive.every(item => item.itemStillThere && item.failedStateVisible),
        "les données et l’erreur restent visibles du mobile au desktop");
      /* Retour desktop : la saisie reste en place (aucune perte de contexte). */
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const restored = await page.evaluate(() => window.__collectionUiTest.modal());
       assert.ok(restored.items.some(item => item.includes("Forme du visage")), "l’information est conservée après le va-et-vient de viewport");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.ok(browserDialogs.includes("Abandonner les modifications en cours ?"),
        "la fermeture par Échap confirme l’abandon d’éléments préparés");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.drafts()), [],
        "l’annulation retire le brouillon local de cette collecte");
      const officialBeforeCrossCancel = await page.evaluate(() => window.__collectionUiTest.officialCounts());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.locator("[data-collected-field='freeLabel']").fill("Donnée annulée");
      await page.locator("[data-collected-field='literalValue']").fill("Valeur fictive");
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Donnée annulée", value: "Valeur fictive" }));
      const draftBeforeCrossCancel = await page.evaluate(() => window.__collectionUiTest.draftPayload());
      assert.ok(draftBeforeCrossCancel?.includes("Donnée annulée"), "le brouillon de test a bien été écrit avant annulation");
      await page.locator("#closePersonAttestationDialogBtn").click();
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.drafts()), [],
        "la croix applique le même abandon et retire le brouillon de collecte");
      assert.deepEqual(await page.evaluate(() => window.__collectionUiTest.officialCounts()), officialBeforeCrossCancel,
        "aucune affirmation, preuve ou fait officiel n’est modifié par les deux annulations");
      const reopened = await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      assert.equal(reopened.open, true);
      assert.equal(reopened.items.length, 0, "la saisie annulée ne réapparaît pas à la réouverture");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      await page.evaluate(() => window.__collectionUiTest.openResearchWithLegacyTile());
      const researchCaptureDir = process.env.LOT01_RESEARCH_CAPTURE_DIR;
      if (researchCaptureDir) mkdirSync(researchCaptureDir, { recursive: true });
      await page.locator('[data-research-tab="informations"]').click();
      assert.equal(await page.locator("[data-research-filter]").count(), 4, "Informations expose les quatre filtres transversaux");
      assert.ok(await page.locator('[data-assertion-context="research"][data-assertion-retract="collect-assertion-3"]').isVisible(),
        "le retrait porte le libellé métier depuis Recherches");
      assert.equal(await page.locator("[data-assertion-retract]").allTextContents().then(values =>
        values.every(value => value.includes("Retirer l’information"))), true);
      for (const [tab, width, height, filename] of [
        ["informations", 1440, 900, "Recherches-informations-desktop.png"],
        ["proofs", 375, 812, "Recherches-justificatifs-mobile.png"],
        ["transcriptions", 768, 1024, "Recherches-transcriptions-tablette.png"],
        ["conclusions", 1024, 768, "Recherches-conclusions-tablette-paysage.png"]
      ]) {
        await page.setViewportSize({ width, height });
        await page.locator(`[data-research-tab="${tab}"]`).click();
        await page.evaluate(() => window.__collectionUiTest.settle());
        assert.equal(await page.locator(`[data-research-tab="${tab}"]`).getAttribute("aria-pressed"), "true");
        const tabMetrics = await page.locator(`[data-research-tab="${tab}"]`).evaluate(element => ({
          height: element.getBoundingClientRect().height,
          width: element.getBoundingClientRect().width
        }));
        assert.ok(tabMetrics.height >= 44 && tabMetrics.width > 0, `onglet accessible à ${width}px : ${JSON.stringify(tabMetrics)}`);
        if (tab === "proofs") {
          assert.equal(await page.locator("[data-proof-filter]").count(), 4);
          assert.match(await page.locator(".research-proof-card .documentary-qualification").first().innerText(), /Confirme/);
          const tiles = page.locator(".research-proof-tile");
          assert.equal(await tiles.count(), 2, "la même vue présente ensemble un justificatif moderne et un historique");
          assert.equal(await page.locator('.research-proof-tile[data-genealogy-tile-kind="legacy-proof"]').count(), 1);
          for (const tile of await tiles.all()) {
            assert.equal(await tile.getAttribute("role"), "button");
            assert.equal(await tile.getAttribute("tabindex"), "0");
            assert.equal(await tile.locator(".person-detail-research-document svg").count(), 1, "icône document présente");
            assert.equal(await tile.locator(".research-proof-tile-footer .research-proof-tile-chevron[aria-hidden='true']").count(), 1);
            assert.equal(await tile.locator("button").count(), 0, "pas de bouton Consulter redondant dans la carte");
            assert.doesNotMatch(await tile.innerText(), /Portée non précisée/);
          }
          assert.match(await page.locator('.research-proof-tile[data-genealogy-tile-kind="legacy-proof"]').innerText(), /Confirme/,
            "l’attestation historique sans qualification affiche la convention Confirme");
        }
        const researchOverflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          offenders: [...document.querySelectorAll("body *")]
            .map(element => ({ selector: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${element.classList?.length ? `.${[...element.classList].join(".")}` : ""}`,
              right: Math.round(element.getBoundingClientRect().right), width: Math.round(element.getBoundingClientRect().width) }))
            .filter(item => item.right > document.documentElement.clientWidth + 1)
            .slice(0, 8)
        }));
        assert.ok(researchOverflow.scrollWidth <= researchOverflow.clientWidth,
          `aucun débordement horizontal Recherches ${tab} à ${width}px : ${JSON.stringify(researchOverflow)}`);
        if (researchCaptureDir) await page.screenshot({ path: join(researchCaptureDir, filename), fullPage: false });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.locator('[data-research-tab="proofs"]').click();
      for (const mode of ["cards", "list"]) {
        await page.locator(`[data-genealogy-display-mode="${mode}"]`).click();
        const proofTile = page.locator(".research-proof-card").first();
        const personBadgeStyle = await page.evaluate(() => {
          const node = document.createElement("span");
          node.className = "documentary-qualification documentary-qualification--supports";
          document.body.append(node);
          const style = getComputedStyle(node);
          const result = { fontSize: style.fontSize, fontWeight: style.fontWeight, borderRadius: style.borderRadius, minHeight: style.minHeight, padding: style.padding };
          node.remove();
          return result;
        });
        assert.equal(await proofTile.getAttribute("data-primary-tile"), "");
        assert.equal(await proofTile.getAttribute("tabindex"), "0");
          const layout = await proofTile.evaluate(tile => ({
            bg: getComputedStyle(tile).backgroundColor,
            borderRadius: getComputedStyle(tile).borderRadius,
            badge: tile.querySelector(".research-proof-tile-footer > :first-child")?.getBoundingClientRect().width || 0,
            chevron: tile.querySelector(".research-proof-tile-chevron")?.getBoundingClientRect().width || 0,
            badgeStyle: (() => { const badge = tile.querySelector(".research-proof-tile-footer > :first-child"); const style = getComputedStyle(badge); return { fontSize: style.fontSize, fontWeight: style.fontWeight, borderRadius: style.borderRadius, minHeight: style.minHeight, padding: style.padding }; })(),
            chevronStyle: (() => { const style = getComputedStyle(tile.querySelector(".research-proof-tile-chevron")); return { fontSize: style.fontSize, color: style.color, minWidth: style.minWidth }; })(),
            person: (() => { const node = tile.querySelector(".research-proof-tile-people"); if (!node?.textContent.trim()) return null; const style = getComputedStyle(node); return { icon: node.querySelector("svg")?.getAttribute("aria-hidden"), fontSize: style.fontSize, fontWeight: style.fontWeight, color: style.color, text: node.innerText }; })()
          }));
          assert.ok(layout.badge > 0 && layout.chevron > 0, `${mode} : qualification et chevron visibles`);
          assert.deepEqual(layout.badgeStyle, personBadgeStyle,
            `${mode} : badge de Recherches reprend le style du badge fiche Personne`);
          assert.ok(layout.person?.icon === "true" && Number(layout.person.fontWeight) > 400,
            `${mode} : personne associée possède une icône décorative et une graisse intermédiaire ou forte`);
        await proofTile.click({ position: { x: 8, y: 8 } });
        await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
        assert.equal(await page.locator("#proofPageTitle").isVisible(), true,
          `un clic sur la surface du justificatif ouvre sa fiche dédiée en mode ${mode}`);
        await page.locator("#proofPageBackBtn").click();
        await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);
      }
      const legacyTile = page.locator('.research-proof-tile[data-genealogy-tile-kind="legacy-proof"]');
      await legacyTile.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      assert.match(await page.locator("#proofPageContent").innerText(), /Service militaire/);
      await page.locator("#proofPageBackBtn").click();
      await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);

      /* C07 : le justificatif moderne est révisé depuis son détail Recherches
         par le traitement officiel existant. Ce test UI simule le store ; la
         persistance autoritative reste couverte séparément par l'émulateur. */
      const revisionSetup = await page.evaluate(() => {
        const proof = genealogyRecords.genealogyProofs.find(item => item.id === "collect-proof-fixture");
        proof.data = { ...proof.data, factId: "fact-v96-proof", factType: "birth", sourceValue: "1900", relation: "supports" };
        genealogyRecords.genealogyFacts.push({ id: "fact-v96-proof", data: { id: "fact-v96-proof", factType: "birth", subjectKind: "person", subjectId: "collect-person-fixture" } });
        window.__v96RevisionCalls = [];
        window.__v96OriginalReviseOfficial = genealogyStore.reviseOfficial;
        genealogyStore.reviseOfficial = async input => { window.__v96RevisionCalls.push(input); };
        renderGenealogyWorkspace();
        return { admin: isAdminUser(), proof: proof.data };
      });
      assert.equal(revisionSetup.admin, true, "la fixture de qualification utilise les droits administrateur existants");
      await page.locator('[data-genealogy-tile-id="collect-proof-fixture"]').click();
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      assert.equal(await page.locator("#proofPageReviseBtn").isVisible(), true,
        "le détail du justificatif moderne expose Réviser aux administrateurs");
      await page.locator("#proofPageReviseBtn").click();
      await page.waitForFunction(() => document.getElementById("genealogyContributionDialog").open);
      assert.equal(await page.locator('#genealogyOfficialProofFields input[name="proofRelation"]:checked').inputValue(), "supports",
        "la qualification actuelle est préremplie dans le formulaire commun");
      await page.locator('[data-close="genealogyContributionDialog"]').click();
      assert.equal(await page.evaluate(() => window.__v96RevisionCalls.length), 0,
        "Annuler ferme le formulaire sans appeler le traitement d'enregistrement");
      await page.locator("#proofPageReviseBtn").click();
      await page.waitForFunction(() => document.getElementById("genealogyContributionDialog").open);
      await page.locator('#genealogyOfficialProofFields input[name="proofRelation"][value="contradicts"]').check({ force: true });
      await page.locator("#genealogyContributionSubmitBtn").click();
      await page.waitForFunction(() => !document.getElementById("genealogyContributionDialog").open);
      const revisionCall = await page.evaluate(() => {
        genealogyStore.reviseOfficial = window.__v96OriginalReviseOfficial;
        return window.__v96RevisionCalls[0];
      });
      assert.equal(revisionCall?.type, "proof", "l'enregistrement passe par reviseOfficial, traitement existant");
      assert.equal(revisionCall?.id, "collect-proof-fixture", "l'identifiant officiel est conservé");
      assert.equal(revisionCall?.data?.relation, "contradicts", "la qualification choisie est enregistrée comme nouvelle révision");
       assert.equal(revisionCall?.data?.documentId, revisionSetup.proof.documentId, "le document original reste lié");
       assert.deepEqual(revisionCall?.data?.personIds, revisionSetup.proof.personIds, "les personnes et relations d'origine sont préservées");
       assert.ok(revisionCall?.revisionId && revisionCall?.eventId, "la révision et son événement sont identifiés");
       assert.equal(await page.locator("#proofPageReviseBtn").isVisible(), true,
         "la page de détail reste ouverte après l'enregistrement autonome");
       const dependencyMessage = "Ce justificatif est utilisé par une ou plusieurs conclusions. Pour préserver la cohérence de vos recherches, vous devez d'abord modifier les conclusions concernées avant de pouvoir supprimer ce justificatif.";
       await page.evaluate(message => {
         window.__v96OriginalDeleteOfficial = genealogyStore.deleteOfficial;
         genealogyStore.deleteOfficial = async () => { throw new Error(message); };
       }, dependencyMessage);
       await page.locator("#proofPageActions summary").click();
       await page.locator('#proofPageActionsMenu [data-genealogy-item-action="delete-official"]').click();
       await page.waitForFunction(() => document.getElementById("permanentDeleteDialog").open);
       await page.locator("#permanentDeleteConfirmBtn").click();
       await page.waitForFunction(() => !document.getElementById("permanentDeleteDialog").open);
       assert.equal(await page.locator("#toastMessage").innerText(), dependencyMessage,
         "le refus de dépendance affiche le message explicite sans détail de conclusion");
       await page.evaluate(() => { genealogyStore.deleteOfficial = window.__v96OriginalDeleteOfficial; });
       assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur non gérée sur l’ensemble du parcours");
    });

    await t.test("UX-R31 à UX-R35 : miniatures, récapitulatif et commentaires harmonisés, y compris depuis la fiche Personne", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.ensureSeed());
      await page.evaluate(() => window.__collectionUiTest.addThumbnailFixtures());
      await page.evaluate(() => window.__collectionUiTest.ensureCollectionOpen());
      await page.evaluate(() => window.__collectionUiTest.settle());
      const palette = await page.evaluate(() => window.__collectionUiTest.visualStyles());
      const viewports = [320, 375, 390, 430, 759, 760, 768, 1024, 1180, 1440];
      const internalTitle = (title, tokens, label) => {
        assert.equal(title.fontFamily, tokens.uiFamily, `${label} : police standard de l'application`);
        assert.equal(title.fontSize, "14px", `${label} : taille de 14 px`);
        assert.equal(tokens.textSize, "14px", "le jeton de texte utilisé vaut 14 px");
        assert.equal(title.fontWeight, "600", `${label} : graisse semi-gras 600`);
        assert.equal(tokens.textWeight, "600", "le jeton de graisse utilisé vaut 600");
        assert.equal(title.color, "rgb(40, 75, 63)", `${label} : couleur #284B3F`);
        assert.equal(tokens.brand, "rgb(40, 75, 63)", "le jeton de marque vaut #284B3F");
        assert.equal(title.textTransform, "none", `${label} : casse naturelle`);
        assert.ok(["left", "start"].includes(title.textAlign), `${label} : alignement à gauche`);
        assert.deepEqual([title.marginTop, title.marginRight, title.marginBottom, title.marginLeft],
          ["0px", "0px", "0px", "0px"], `${label} : marges nulles, l'espacement vient du regroupement`);
      };

      /* UX-R31 : l'aperçu réel reste une image, même réellement noir ; une
         miniature absente ou dont le chargement échoue laisse place à l'icône
         documentaire sur le fond N1, avec les mêmes dimensions et alignements. */
      for (const [query, id] of [["Acte sans", "collect-doc-no-thumb-fixture"], ["Acte à", "collect-doc-broken-thumb-fixture"]]) {
        await page.locator("#journeyDocumentSearch").fill(query);
        await page.locator(`[data-journey-document-pick="${id}"]`).click();
      }
      await page.evaluate(() => window.__collectionUiTest.settle());
      const documentsThumbs = await page.evaluate(() => window.__collectionUiTest.thumbnailStates("#journeyDocumentSelection"));
      assert.deepEqual(documentsThumbs.map(state => state.label), [
        "Dossier militaire fictif de Carlo Rossi", "Acte sans miniature", "Acte à miniature illisible"
      ], `les trois documents sont sélectionnés : ${JSON.stringify(documentsThumbs)}`);
      const realThumbnail = documentsThumbs[0];
      assert.equal(realThumbnail.tag, "IMG", "une miniature exploitable est affichée comme aperçu réel du document");
      assert.ok(realThumbnail.complete && realThumbnail.naturalWidth > 0 && realThumbnail.naturalHeight > 0,
        `une image réellement noire n'est pas écartée pour sa seule couleur : ${JSON.stringify(realThumbnail)}`);
      for (const fallback of documentsThumbs.slice(1)) {
        assert.equal(fallback.tag, "SPAN", `${fallback.label} : la substitution n'est pas une image brisée`);
        assert.equal(fallback.empty, true, `${fallback.label} : emplacement de substitution`);
        assert.equal(fallback.icon, "#icon-document", `${fallback.label} : icône documentaire standard`);
        assert.equal(fallback.background, palette.collectionN1, `${fallback.label} : fond N1 de l'emplacement de substitution`);
        assert.equal(fallback.width, realThumbnail.width, `${fallback.label} : largeur conservée`);
        assert.equal(fallback.height, realThumbnail.height, `${fallback.label} : hauteur conservée`);
        assert.equal(fallback.radius, realThumbnail.radius, `${fallback.label} : arrondi conservé`);
        assert.equal(fallback.offsetTop, realThumbnail.offsetTop, `${fallback.label} : alignement vertical conservé`);
      }
      const documentsStepTitle = await page.evaluate(() => window.__collectionUiTest.collectionTitleStyle(
        document.querySelector("#personAttestationDialog .attestation-selected-docs .attestation-panel-title-row h5")));
      await captureCollectionAt(page, 1440, 900, "V66-11-miniatures-et-substitutions-1440x900.png", "#journeyDocumentSelection");

      await page.evaluate(() => window.__collectionUiTest.startRecording());
      await page.evaluate(() => window.__collectionUiTest.pickFreeKind());
      await page.evaluate(() => window.__collectionUiTest.addItem({ label: "Forme du visage", value: "Ovale" }));
      await page.evaluate(() => window.__collectionUiTest.settle());
      assert.equal((await page.evaluate(() => window.__collectionUiTest.showSummary())).active, "summary",
        "le récapitulatif est atteint avec un élément préparé");
      await page.evaluate(() => window.__collectionUiTest.settle());
      const summaryThumbs = await page.evaluate(() => window.__collectionUiTest.thumbnailStates("#collectionSummary .collection-summary-documents"));
      const signature = state => [state.label, state.tag, state.empty, state.icon, state.background, state.width, state.height, state.radius];
      assert.deepEqual(summaryThumbs.map(signature), documentsThumbs.map(signature),
        "Documents et Récapitulatif montrent la même miniature ou la même substitution pour chaque document");

      const previousEmptySummary = await page.evaluate(() => window.__collectionUiTest.showEmptySummaryDocuments());
      await page.setViewportSize({ width: 375, height: 812 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const emptySummary = await page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        const title = dialog.querySelector("#collectionSummaryDocumentsTitle");
        const count = dialog.querySelector("#collectionSummaryDocumentCount");
        const message = dialog.querySelector("#collectionSummary .collection-summary-documents > p");
        const summaryBlock = title.closest(".collection-summary-block");
        const content = summaryBlock.querySelector(".collection-summary-content");
        return {
          title: title.getAttribute("aria-label"),
          count: count?.textContent.trim() || "",
          countDisplay: count ? getComputedStyle(count).display : "missing",
          message: message?.textContent.trim() || "",
          blockBackground: getComputedStyle(summaryBlock).backgroundColor,
          blockBorder: getComputedStyle(summaryBlock).borderTopWidth,
          contentBackground: getComputedStyle(content).backgroundColor,
          overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth)
        };
      });
      assert.deepEqual(emptySummary, {
        title: "Documents sélectionnés",
        count: "0 documents",
        countDisplay: "flex",
        message: "Aucun document sélectionné.",
        blockBackground: "rgba(0, 0, 0, 0)",
        blockBorder: "0px",
        contentBackground: "rgba(0, 0, 0, 0)",
        overflow: 0
      }, `R37.2 : état vide sans cadre, compteur conservé et message sur N1 (${JSON.stringify(emptySummary)})`);
      if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
        await captureCollectionPage(page, "V67-R37-documents-selectionnes-vide-375x812.png");
      }
      await page.evaluate(previous => window.__collectionUiTest.restoreSummaryDocuments(previous), previousEmptySummary);
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.evaluate(() => window.__collectionUiTest.settle());

      /* UX-R32 et UX-R33 : écart de 16 px, titres internes à 14 px semi-gras. */
      const summaryLayouts = [];
      for (const width of viewports) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 1000 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        summaryLayouts.push({ width, ...(await page.evaluate(() => window.__collectionUiTest.summaryLayout())) });
      }
      if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
        writeFileSync(join(process.env.MISSION_001D_V67_CAPTURE_DIR, "V67-R37-summary-metrics.json"),
          `${JSON.stringify(summaryLayouts, null, 2)}\n`);
      }
      for (const layout of summaryLayouts) {
        const { width, blocks, heading, tokens, overflow } = layout;
        assert.equal(blocks.length, 3, `${width} px : les trois regroupements du récapitulatif sont rendus`);
        assert.deepEqual(layout.documentCount, {
          text: "3 documents",
          display: width < 760 ? "flex" : "none"
        }, `${width} px : compteur du récapitulatif autonome visible uniquement sur mobile`);
        assert.ok(Math.abs(blocks[1].top - blocks[0].bottom - 16) <= 0.5,
          `${width} px : seize pixels entre « Documents sélectionnés » et « Informations et justificatifs préparés » (${blocks[1].top - blocks[0].bottom})`);
        for (const [index, block] of blocks.entries()) {
          if (width < 760) {
            assert.equal(block.background, "rgba(0, 0, 0, 0)", `${width} px : le cadre décoratif est retiré sur N1`);
            assert.deepEqual(block.borders, index === 0 ? ["0px", "0px", "0px", "0px"] : ["1px", "0px", "0px", "0px"],
              `${width} px : seul le séparateur horizontal ${index > 0 ? "est" : "n’est pas"} présent`);
            assert.equal(block.radius, "0px", `${width} px : aucun nouvel arrondi de groupe`);
          } else {
            assert.equal(block.background, palette.collectionN2, `${width} px : rendu V66 tablette/desktop inchangé`);
            assert.deepEqual(block.borders, ["1px", "1px", "1px", "1px"],
              `${width} px : chaque regroupement V66 reste bordé sur ses quatre côtés`);
            assert.ok(block.borderColors.every(color => color === palette.standardBorderToken),
              `${width} px : bordure standard du Design System (${JSON.stringify(block.borderColors)})`);
            assert.equal(block.radius, "16px", `${width} px : arrondi V66 conservé`);
          }
          assert.ok(block.scrollWidth <= block.clientWidth, `${width} px : aucun débordement interne`);
        }
        assert.ok(overflow <= 0, `${width} px : aucun débordement horizontal du récapitulatif`);
        assert.equal(heading.text, "Récapitulatif");
        assert.equal(heading.fontFamily, tokens.displayFamily, `${width} px : le titre de l'étape garde sa police patrimoniale`);
        assert.equal(heading.fontSize, tokens.headingSize, `${width} px : le titre de l'étape garde sa taille patrimoniale`);
        assert.equal(heading.fontWeight, tokens.headingWeight, `${width} px : le titre de l'étape garde sa graisse patrimoniale`);
        assert.notEqual(heading.fontSize, blocks[0].title.fontSize, `${width} px : le titre de l'étape reste plus grand que les titres internes`);
        blocks.map(block => block.title).forEach((title, index) => internalTitle(title, tokens, `${width} px : « ${title.text} »`));
        assert.equal(blocks[0].title.text, "Documents sélectionnés");
        assert.equal(blocks[1].title.text, "Informations et justificatifs préparés");
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 430].includes(width)) {
          await page.setViewportSize({ width, height: 812 });
          await page.evaluate(() => window.__collectionUiTest.settle());
          await captureCollectionPage(page, `V67-R37-recapitulatif-autonome-${width}x${width < 600 ? 812 : 1000}.png`);
        }
      }
      assert.equal(documentsStepTitle.text, "Documents sélectionnés");
      const summaryDocumentsTitle = summaryLayouts.at(-1).blocks[0].title;
      /* « start » et « left » désignent tous deux un alignement à gauche. */
      const alignment = value => value === "start" ? "left" : value;
      for (const key of ["fontFamily", "textTransform", "marginTop", "marginRight", "marginBottom", "marginLeft"]) {
        assert.equal(summaryDocumentsTitle[key], documentsStepTitle[key],
          `le titre « Documents sélectionnés » est harmonisé avec celui de l'étape Documents pour ${key}`);
      }
      assert.equal(alignment(summaryDocumentsTitle.textAlign), alignment(documentsStepTitle.textAlign),
        "le titre « Documents sélectionnés » est harmonisé avec celui de l'étape Documents pour l'alignement");

      /* Réserve d'examen : les séparateurs de navigation ne chevauchent aucun
         onglet, ni la bordure de l'onglet actif, quelle que soit l'étape. */
      const separators = [];
      for (const width of viewports) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 1000 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        for (const step of ["documents", "informations", "summary"]) {
          assert.equal(await page.locator(`[data-collection-step="${step}"]`).isEnabled(), true,
            `${width} px : l'étape ${step} est accessible pour mesurer la navigation`);
          await page.locator(`[data-collection-step="${step}"]`).click();
          await page.evaluate(() => window.__collectionUiTest.settle());
          separators.push({ width, step, items: await page.evaluate(() => window.__collectionUiTest.navSeparators()) });
        }
      }
      assert.ok(separators.every(state => state.items.length === 2),
        `deux séparateurs, aucun aux extrémités : ${JSON.stringify(separators.map(state => [state.width, state.step, state.items.length]))}`);
      for (const state of separators) {
        for (const separator of state.items) {
          assert.equal(separator.width, 1);
          assert.equal(separator.height, 24);
          assert.equal(separator.color, palette.standardBorderToken);
          assert.equal(separator.intersectsTab, false,
            `${state.width} px, étape ${state.step} : le séparateur ne chevauche aucun onglet, ni la bordure de l'onglet actif`);
          assert.ok(separator.clearanceFromPrevious >= 1 && separator.insideOwnTab,
            `${state.width} px, étape ${state.step} : séparateur centré dans l'espace entre deux onglets (${JSON.stringify(separator)})`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionAt(page, 768, 1024, "V66-12-recapitulatif-tablette-768x1024.png");

      /* UX-R34 et UX-R35 : titre d'étape identique à « Récapitulatif », conteneurs
         de commentaires structurés selon les références DS-05 du groupe. */
      const recapitulatifHeading = summaryLayouts.at(-1).heading;
      const previousContextualPreview = await page.evaluate(() => window.__collectionUiTest.showContextualCommentPreview());
      const commentLayouts = [];
      for (const width of viewports) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 1000 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        commentLayouts.push({ width, ...(await page.evaluate(() => window.__collectionUiTest.commentLayout())) });
      }
      for (const layout of commentLayouts) {
        const { width, heading, blocks, tokens, hostGap, overflow, referenceFieldRadius } = layout;
        assert.equal(layout.tab, "Commentaire");
        assert.equal(blocks.length, 2, `${width} px : un conteneur de commentaire par document sélectionné`);
        for (const key of ["fontFamily", "fontSize", "fontWeight", "color", "lineHeight", "marginTop", "marginRight", "marginBottom", "marginLeft", "textAlign"]) {
          assert.equal(heading[key], recapitulatifHeading[key],
            `« Commentaires par document » partage le style de « Récapitulatif » pour ${key} (${width} px)`);
        }
        assert.equal(heading.fontFamily, tokens.displayFamily, `${width} px : typographie patrimoniale du titre principal`);
        assert.equal(hostGap, width < 760 ? "0px" : "16px",
          `${width} px : gap de sections sans séparation superflue`);
        assert.ok(Math.abs(blocks[1].top - blocks[0].bottom - 16) <= 0.5,
          `${width} px : espacement et séparateur entre documents (${blocks[1].top - blocks[0].bottom})`);
        if (width < 760) {
          assert.ok(Math.abs(blocks[1].titleTop - blocks[0].fieldBottom - 33) <= 0.5,
            `${width} px : 16 px de respiration totale plus le trait séparateur (${blocks[1].titleTop - blocks[0].fieldBottom})`);
        }
        const padding = width < 760 ? "0px" : width <= 760 ? "12px" : "16px";
        for (const [index, block] of blocks.entries()) {
          if (width < 760) {
            assert.equal(block.background, "rgba(0, 0, 0, 0)", `${width} px : nom et champ sur N1, sans panneau N2`);
            assert.deepEqual(block.borders, index === 0 ? ["0px", "0px", "0px", "0px"] : ["1px", "0px", "0px", "0px"],
              `${width} px : seul le séparateur entre documents est présent`);
            assert.equal(block.radius, "0px", `${width} px : pas de nouveau cadre`);
          } else {
            assert.equal(block.background, "rgb(250, 247, 241)", `${width} px : conteneur V66 N2 inchangé`);
            assert.deepEqual(block.borders, ["1px", "1px", "1px", "1px"], `${width} px : bordure V66 de 1 px`);
            assert.ok(block.borderColors.every(color => color === "rgb(214, 204, 187)"), `${width} px : bordure #D6CCBB`);
            assert.equal(block.radius, "12px", `${width} px : arrondi V66 de 12 px`);
          }
          /* V69 unifies the separator rhythm at 16 px before and after the
             border; its explicit 16 px geometry supersedes the older 8 px
             padding expectation from the pre-V69 summary. */
          const expectedPaddings = width < 760 && index > 0 ? ["16px", "0px", "0px", "0px"] : [padding, padding, padding, padding];
          assert.deepEqual(block.paddings, expectedPaddings,
            `${width} px : marge intérieure et respiration du séparateur`);
          internalTitle(block.title, tokens, `${width} px : nom du document « ${block.title.text} »`);
          assert.equal(block.title.overflowWrap, "anywhere", `${width} px : les noms longs reviennent à la ligne naturellement`);
          assert.equal(block.label.text, "Commentaire (facultatif)");
          assert.equal(block.label.for, block.label.fieldId, `${width} px : le libellé reste associé au champ`);
          assert.equal(block.field.background, "rgb(255, 255, 255)", `${width} px : champ blanc pur`);
          assert.ok(block.field.borderColors.every(color => color === "rgb(214, 204, 187)"), `${width} px : bordure standard du champ`);
          assert.equal(block.field.radius, referenceFieldRadius, `${width} px : arrondi standard des champs`);
          assert.ok(parseFloat(block.field.minHeight) >= 96 && block.field.height >= 96, `${width} px : hauteur minimale de 96 px`);
          assert.ok(block.gaps.titleToLabel > 0
            && Math.abs(block.gaps.titleToLabel - block.gaps.labelToField) <= 0.5,
          `${width} px : espacement régulier entre le nom, le libellé et le champ (${JSON.stringify(block.gaps)})`);
          assert.ok(block.scrollWidth <= block.clientWidth, `${width} px : aucun débordement interne du conteneur`);
        }
        assert.ok(overflow <= 0, `${width} px : aucun débordement horizontal de l'étape Commentaire`);
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 430].includes(width)) {
          await page.setViewportSize({ width, height: 812 });
          await page.evaluate(() => window.__collectionUiTest.settle());
          await captureCollectionPage(page, `V67-R37-commentaires-multi-${width}x812.png`);
        }
      }
      const previousSingleComment = await page.evaluate(() => window.__collectionUiTest.showContextualCommentPreview(1));
      await page.setViewportSize({ width: 375, height: 812 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const singleComment = await page.evaluate(() => window.__collectionUiTest.commentLayout());
      assert.equal(singleComment.blocks.length, 1, "un document produit un seul commentaire");
      assert.deepEqual(singleComment.blocks[0].borders, ["0px", "0px", "0px", "0px"],
        "aucun séparateur superflu lorsqu’un seul document est sélectionné");
      assert.equal(singleComment.blocks[0].background, "rgba(0, 0, 0, 0)");
      assert.equal(singleComment.blocks[0].field.background, "rgb(255, 255, 255)");
      assert.ok(parseFloat(singleComment.blocks[0].field.minHeight) >= 96);
      if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
        await captureCollectionPage(page, "V67-R37-commentaire-unique-375x812.png");
      }
      await page.evaluate(previous => window.__collectionUiTest.restoreContextualCommentPreview(previous), previousSingleComment);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionAt(page, 768, 1024, "V66-13-commentaire-tablette-768x1024.png");
      await captureCollectionAt(page, 375, 812, "V66-14-commentaire-mobile-375x812.png");
      await page.evaluate(previous => window.__collectionUiTest.restoreContextualCommentPreview(previous), previousContextualPreview);
      await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();

      /* Réserves d'examen : boutons principaux désactivés cohérents dans Justifier
         et Relever. */
      const disabledStates = [];
      await page.evaluate(() => window.__collectionUiTest.startJustifying());
      disabledStates.push({ action: "justify", buttons: await page.evaluate(() => window.__collectionUiTest.primaryButtonStates()) });
      await page.evaluate(() => window.__collectionUiTest.startRecording());
      disabledStates.push({ action: "record", buttons: await page.evaluate(() => window.__collectionUiTest.primaryButtonStates()) });
      for (const state of disabledStates) {
        const visible = state.buttons.filter(button => button.visible);
        assert.equal(visible.length, 1, `${state.action} : un seul bouton principal visible (${JSON.stringify(state.buttons)})`);
        assert.equal(visible[0].disabled, true, `${state.action} : le bouton principal est désactivé avant toute saisie valide`);
        for (const button of state.buttons) {
          assert.equal(button.background, "rgb(216, 223, 217)", `${state.action} « ${button.text} » : fond désactivé #D8DFD9`);
          assert.equal(button.color, "rgb(104, 116, 111)", `${state.action} « ${button.text} » : texte désactivé #68746F`);
          assert.equal(button.opacity, "1", `${state.action} « ${button.text} » : pas de simple réduction d'opacité`);
        }
      }
      const disabledColors = state => state.buttons.map(button => ({
        disabled: button.disabled, hidden: button.hidden, background: button.background, color: button.color, opacity: button.opacity
      }));
      assert.deepEqual(disabledColors(disabledStates[0]), disabledColors(disabledStates[1]),
        "Justifier et Relever appliquent les mêmes couleurs calculées aux boutons principaux désactivés");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());

      /* Réserve d'examen : la nouvelle palette doit être présente dans le
         véritable parcours contextuel ouvert depuis la fiche Personne. */
      const entry = await page.evaluate(() => window.__collectionUiTest.openPersonContextualJourney());
      assert.ok(entry.personPageVisible && entry.editHostVisible && entry.attestationAddButtons > 0,
        `la fiche Personne est ouverte en modification avec ses actions d'attestation : ${JSON.stringify(entry)}`);
      await page.locator("#personPageDetailedJourney [data-journey-attestation-add]").first().click();
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const contextualJourney = await page.evaluate(() => window.__collectionUiTest.contextualJourneyState());
      assert.equal(contextualJourney.contextualMode, true, "le parcours ouvert depuis la fiche Personne est le parcours contextuel");
      assert.equal(contextualJourney.documentMode, false, "ce n'est pas la collecte autonome ouverte depuis un document");
      const contextualPalette = await page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        const surface = selector => getComputedStyle(dialog.querySelector(selector)).backgroundColor;
        return {
          ...window.__collectionUiTest.visualStyles(),
          contextualContent: surface(".attestation-contextual-content"),
          step: dialog.querySelector("[data-collected-section]:not([hidden])")?.dataset.collectedSection || ""
        };
      });
      for (const key of ["dialogBackground", "headerBackground", "bodyBackground", "footerBackground", "navBackground"]) {
        assert.equal(contextualPalette[key], palette.collectionN1, `parcours contextuel : ${key} sur N1`);
      }
      assert.equal(contextualPalette.selectedDocsBackground, palette.collectionN2, "parcours contextuel : documents sélectionnés sur N2");
      assert.ok(contextualPalette.documentPanelBackgrounds.length >= 1
        && contextualPalette.documentPanelBackgrounds.every(background => background === palette.collectionN2),
        "parcours contextuel : panneaux Documents sur N2");
      assert.equal(contextualPalette.controlBackground, palette.collectionN3, "parcours contextuel : champs sur N3");
      await captureCollectionAt(page, 1440, 900, "V66-15-parcours-contextuel-personne-1440x900.png");
      await page.locator('[data-journey-document-pick="collect-doc-fixture"]').click();
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.evaluate(() => window.__collectionUiTest.settle());
      const contextualContent = await page.evaluate(() => ({
        background: getComputedStyle(document.querySelector("#personAttestationDialog .attestation-contextual-content")).backgroundColor,
        step: document.querySelector("#personAttestationDialog [data-collected-section]:not([hidden])")?.dataset.collectedSection || "",
        panelBackground: getComputedStyle(document.querySelector("#personAttestationDialog .attestation-contextual-content .attestation-panel[data-journey-attestation-panel]")).backgroundColor,
        panelBorder: getComputedStyle(document.querySelector("#personAttestationDialog .attestation-contextual-content .attestation-panel[data-journey-attestation-panel]")).borderTopWidth,
        panelPadding: getComputedStyle(document.querySelector("#personAttestationDialog .attestation-contextual-content .attestation-panel[data-journey-attestation-panel]")).padding,
        fieldBackground: getComputedStyle(document.querySelector("#journeySourceValue")).backgroundColor
      }));
      assert.equal(contextualContent.step, "informations");
      assert.equal(contextualContent.background, palette.collectionN2, "parcours contextuel : espace de formulaire sur N2");
      for (const width of [375, 430]) {
        await page.setViewportSize({ width, height: 812 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        const mobileContextualForm = await page.evaluate(() => {
          const dialog = document.getElementById("personAttestationDialog");
          const panel = dialog.querySelector(".attestation-contextual-content .attestation-panel[data-journey-attestation-panel]");
          const field = dialog.querySelector("#journeySourceValue");
          const rect = dialog.getBoundingClientRect();
          return {
            panelBackground: getComputedStyle(panel).backgroundColor,
            panelBorder: getComputedStyle(panel).borderTopWidth,
            panelPadding: getComputedStyle(panel).padding,
            fieldBackground: getComputedStyle(field).backgroundColor,
            fieldFontSize: getComputedStyle(field).fontSize,
            overflow: Math.max(dialog.scrollWidth - dialog.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth),
            dialogWidth: rect.width
          };
        });
        assert.equal(mobileContextualForm.panelBackground, "rgba(0, 0, 0, 0)");
        assert.equal(mobileContextualForm.panelBorder, "0px");
        assert.equal(mobileContextualForm.panelPadding, "0px");
        assert.equal(mobileContextualForm.fieldBackground, "rgb(255, 255, 255)");
        assert.equal(mobileContextualForm.fieldFontSize, "16px");
        assert.equal(mobileContextualForm.overflow, 0);
        assert.ok(mobileContextualForm.dialogWidth <= width, `${width}px : le formulaire contextuel reste dans la modale`);
        if (process.env.MISSION_001D_V67_CAPTURE_DIR) {
          await captureCollectionPage(page, `V67-R37-justifier-contextuel-${width}x812.png`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      await page.locator("#journeySourceValue").fill("Muratore");
      const relation = page.locator("#journeyAssociationRelation");
      if (await relation.count() && await relation.locator('option[value="supports"]').count()) {
        if (await relation.isDisabled()) {
          assert.equal(await relation.getAttribute("aria-disabled"), "true",
            "le parcours contextuel de création conserve sa qualification verrouillée");
        } else {
          await relation.selectOption("supports");
        }
      }
      await page.locator("#personAttestationDialog [data-collection-next]").click();
      await page.waitForFunction(() => document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step",
        undefined, { timeout: 5000 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      const contextualComments = [];
      for (const width of [320, 375, 390, 430, 768, 1440]) {
        await page.setViewportSize({ width, height: width < 600 ? 812 : 1000 });
        await page.evaluate(() => window.__collectionUiTest.settle());
        contextualComments.push({ width, ...(await page.evaluate(() => window.__collectionUiTest.commentLayout())) });
        if (process.env.MISSION_001D_V67_CAPTURE_DIR && [375, 430].includes(width)) {
          await captureCollectionPage(page, `V67-R37-commentaires-contextuels-${width}x812.png`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => window.__collectionUiTest.settle());
      await captureCollectionAt(page, 1440, 900, "V66-16-commentaire-contextuel-personne-1440x900.png");
      for (const layout of contextualComments) {
        assert.ok(layout.blocks.length >= 1, `${layout.width} px : le parcours contextuel propose un commentaire par document`);
        for (const key of ["fontFamily", "fontSize", "fontWeight", "color", "lineHeight", "marginTop", "marginBottom", "textAlign"]) {
          assert.equal(layout.heading[key], recapitulatifHeading[key],
            `parcours contextuel, « Commentaires par document » partage le style de « Récapitulatif » pour ${key}`);
        }
        for (const [index, block] of layout.blocks.entries()) {
          if (layout.width < 760) {
            assert.equal(block.background, "rgba(0, 0, 0, 0)", `${layout.width}px : commentaire directement sur N1`);
            assert.deepEqual(block.borders, index === 0 ? ["0px", "0px", "0px", "0px"] : ["1px", "0px", "0px", "0px"]);
            assert.equal(block.radius, "0px");
            assert.deepEqual(block.paddings, index === 0 ? Array(4).fill("0px") : ["8px", "0px", "0px", "0px"]);
          } else {
            assert.equal(block.background, "rgb(250, 247, 241)");
            assert.deepEqual(block.borders, ["1px", "1px", "1px", "1px"]);
            assert.equal(block.radius, "12px");
            assert.deepEqual(block.paddings, Array(4).fill("16px"));
          }
          internalTitle(block.title, layout.tokens, `parcours contextuel ${layout.width} px : nom du document`);
          assert.equal(block.label.text, "Commentaire (facultatif)");
          assert.equal(block.field.background, "rgb(255, 255, 255)");
          assert.ok(parseFloat(block.field.minHeight) >= 96);
        }
      }
      const contextualFields = page.locator("[data-contextual-document-comment]");
      await contextualFields.first().fill("Lecture contextuelle vérifiée sur l'original");
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
      assert.equal(await contextualFields.first().inputValue(), "Lecture contextuelle vérifiée sur l'original",
        "le commentaire du document est restitué après un aller-retour entre les étapes du parcours contextuel");
      await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 });
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [],
        "aucune erreur non gérée pendant les retouches UX-R31 à UX-R35");
    });
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
});
