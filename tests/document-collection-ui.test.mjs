/* Lot 01-F : parcours d'intégration de la collecte documentaire côté interface.
   Chromium ou WebKit headless + serveur statique, sans émulateur : l'enregistrement réel
   reste couvert par les bancs d'émulateurs (test:firestore, test:collection).
   Ce test prouve l'interface : panneau « Informations relevées », ouverture de
   la modale commune depuis la fiche Document, saisie d'une information libre,
   conservation des échecs serveur dans le brouillon (jamais de succès global),
   ergonomie mobile 320/375/390 px. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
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
  openResearch() {
    this.seed();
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
    return {
      options: [...(fact?.options || [])].filter(option => option.value).map(option => ({ value: option.value, label: option.textContent.trim() })),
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
      dialogBorderColor: dialogStyle.borderTopColor,
      borderToken: resolveColor("--color-border-subtle"),
      bodyBackground: bodyStyle.backgroundColor,
      functionalBlockBackground: blockStyle?.backgroundColor || "",
      functionalBlockBorder: blockStyle?.borderTopColor || "",
      innerPanelBackground: panelStyle?.backgroundColor || "",
      controlBackground: fieldStyle?.backgroundColor || "",
      selectedDocsBackground: selectedDocs ? getComputedStyle(selectedDocs).backgroundColor : "",
      selectedTileBackground: selectedTile ? getComputedStyle(selectedTile).backgroundColor : "",
      activeStepBackground: stepStyle?.backgroundColor || "",
      brandSoftToken: resolveColor("--color-brand-soft"),
      dialogWidth: Math.round(rect.width),
      dialogHeight: Math.round(rect.height)
    };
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
  showSummary() {
    document.querySelector('[data-collection-step="summary"]')?.click();
    return {
      active: document.querySelector("[data-collection-step].active")?.dataset.collectionStep || "",
      disabled: document.querySelector('[data-collection-step="summary"]')?.disabled ?? null,
      visibleSave: (() => { const button = document.querySelector("[data-journey-attestation-save]"); return Boolean(button && !button.hidden); })()
    };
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
  waitForAuthStateReady() { return auth.authStateReady(); },
  settle() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
};
const __realShowAuthPanel = showAuthPanel;
showAuthPanel = panel => { if (panel === "app") __realShowAuthPanel(panel); };
`;

async function captureCollectionPage(page, name) {
  const rec24CaptureDir = process.env.LOT01_REC24_CAPTURE_DIR;
  const captureDir = rec24CaptureDir || process.env.LOT01_R02_CAPTURE_DIR || process.env.LOT01_CAPTURE_DIR;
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
  await page.screenshot({ path: join(captureDir, name), fullPage: false });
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
    assert.equal(initialStyles.dialogBackground, initialStyles.surfaceSoftToken,
      `le fond général ivoire reprend la surface douce du Design System : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.dialogBorderColor, initialStyles.borderToken,
      `la bordure de modale reprend le token existant : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.bodyBackground, initialStyles.surfaceSoftToken,
      `le corps conserve le fond général ivoire : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.functionalBlockBackground, initialStyles.surfaceMutedToken,
      `le titre est inclus dans un véritable bloc beige englobant : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.functionalBlockBorder, initialStyles.borderToken,
      `le bloc fonctionnel reprend une bordure du Design System : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.innerPanelBackground, initialStyles.surfaceToken,
      `la surface intérieure est distincte et plus claire que le bloc : ${JSON.stringify(initialStyles)}`);
    assert.equal(initialStyles.controlBackground, initialStyles.surfaceRaisedToken,
      `les contrôles forment le quatrième niveau de surface : ${JSON.stringify(initialStyles)}`);
    assert.equal(new Set([
      initialStyles.dialogBackground, initialStyles.functionalBlockBackground,
      initialStyles.innerPanelBackground, initialStyles.controlBackground
    ]).size, 4, `les quatre niveaux calculés sont réellement distincts : ${JSON.stringify(initialStyles)}`);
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
    await page.locator('[data-journey-document-pick="collect-doc-long-fixture"]').click();
    const selectedSurface = await page.evaluate(() => window.__collectionUiTest.visualStyles());
    assert.equal(selectedSurface.selectedDocsBackground, selectedSurface.surfaceToken,
      "le bloc Documents sélectionnés utilise la surface intermédiaire");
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
       await captureCollectionPage(page, "informations-neutre-1280.png");
       await captureCollectionAt(page, 1440, 900, "D03-informations-neutres-1440x900.png");
       await captureCollectionAt(page, 390, 844, "M03-informations-neutres-390x844.png");
       const initialActionStyles = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
       assert.equal(initialActionStyles.length, 2);
       assert.ok(initialActionStyles.every(item => item.pressed === "false"
         && item.background === item.surfaceToken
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
       for (const width of [320, 375, 390]) {
         await page.setViewportSize({ width, height: 812 });
         await page.evaluate(() => window.__collectionUiTest.settle());
         const neutralMobile = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
         assert.ok(neutralMobile.every(item => item.pressed === "false"
           && item.background === item.surfaceToken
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
       assert.equal(neutralRecord?.background, neutralRecord?.surfaceToken);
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
       for (const width of [320, 375, 390]) {
         await page.setViewportSize({ width, height: 812 });
         await page.evaluate(() => window.__collectionUiTest.settle());
         await page.evaluate(() => window.__collectionUiTest.startJustifying());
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

         await page.evaluate(() => window.__collectionUiTest.startRecording());
         const compactRecord = await page.evaluate(() => window.__collectionUiTest.actionChoiceStyles());
         const selectedRecord = compactRecord.find(item => item.action === "record");
         const neutralCompactJustify = compactRecord.find(item => item.action === "justify");
         assert.equal(selectedRecord?.pressed, "true");
         assert.equal(selectedRecord?.background, selectedRecord?.brandSoftToken);
         assert.equal(selectedRecord?.color, selectedRecord?.brandToken);
         assert.equal(selectedRecord?.border, selectedRecord?.brandToken);
         assert.ok(selectedRecord?.contrast >= 4.5, `${width}px : Relever conserve un contraste accessible`);
         assert.equal(neutralCompactJustify?.pressed, "false");
         assert.equal(neutralCompactJustify?.background, neutralCompactJustify?.surfaceToken);
         assert.equal(neutralCompactJustify?.color, neutralCompactJustify?.brandToken);
         assert.equal(new Set(compactRecord.map(item => `${item.width}x${item.height}`)).size, 1,
           `${width}px : les boutons gardent une largeur et une hauteur communes`);
         assert.ok(compactRecord.every(item => item.width >= 44 && item.height >= 44
           && item.shortVisible && !item.longVisible),
         `${width}px : dimensions tactiles et libellés courts (${JSON.stringify(compactRecord)})`);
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
        "la personne de contexte est proposée dans la liste principale, sans présélection ni ajout automatique");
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
        await captureCollectionAt(page, 1440, 1000, "R02-justifier-selecteur-personnes-1440x1000.png",
          "#journeySubjectResults [data-journey-subject-pick][aria-pressed='true']");
        await captureCollectionAt(page, 375, 812, "R02-justifier-mobile-375x812.png",
          "#journeySubjectResults [data-journey-subject-pick][aria-pressed='true']");
        await page.locator("#journeyAssociationSubjectSearch").fill("Carlo");
        await page.evaluate(() => window.__collectionUiTest.startRecording());
      const recording = await page.evaluate(() => window.__collectionUiTest.actionState());
      assert.equal(recording.recordPressed, "true");
        assert.equal(recording.justifyHidden, true, "la justification inachevée est masquée, pas détruite");
        assert.equal(recording.recordHidden, false);
        assert.equal(recording.saveDisabled, true, "l’enregistrement définitif reste réservé au récapitulatif");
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
      await captureCollectionAt(page, 1440, 1200, "V64-R09-personnes-absentes.png", '[data-collected-unknown-remove="0"]');
      await page.locator("[data-collected-unknown-remove]").first().click();
      assert.equal(await page.locator("[data-collected-unknown-remove]").count(), 1,
        "chaque mention absente se retire individuellement");
      assert.equal(await page.locator("[data-collected-subject-selected]").innerText().then(text => text.includes("Époux non identifié")), true);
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
      assert.equal(summaryStyles.blockBackground, initialStyles.surfaceRaisedToken,
        `le bloc Documents a un fond blanc : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.preparedBlockBackground, initialStyles.surfaceRaisedToken,
        `le bloc Informations préparées a un fond blanc : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.commentBlockBackground, initialStyles.surfaceRaisedToken,
        `le commentaire général appartient à son propre bloc blanc : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.itemDisplay, "grid",
        `les éléments préparés utilisent leur disposition compacte : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.itemBorderColor, initialStyles.borderToken,
        `les cartes du récapitulatif réutilisent le token de bordure : ${JSON.stringify(summaryStyles)}`);
      assert.equal(summaryStyles.itemBackground, initialStyles.surfaceToken,
        `les cartes intérieures sont plus claires que les blocs : ${JSON.stringify(summaryStyles)}`);
      await captureCollectionAt(page, 1440, 1200, "R02-recapitulatif-complet-1440x1200.png");
      await captureCollectionAt(page, 375, 812, "R02-recapitulatif-mobile-375x812.png");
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
      await page.locator('[data-collection-step="informations"]').click();
      while (await page.locator("#collectionInformations [data-collected-remove], #collectionInformations [data-journey-association-remove]").count()) {
        await page.locator("#collectionInformations [data-collected-remove], #collectionInformations [data-journey-association-remove]").first().click();
      }
      assert.equal(await page.locator("#collectionInformations .collected-prepared-items").isVisible(), false,
        "UX-R14 : la section disparaît après le retrait du dernier élément préparé");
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
      const profession = initial.options.find(option => /profession/i.test(option.label));
      const identity = initial.options.find(option => /nom|prénom/i.test(option.label));
      assert.ok(profession && identity, `faits fictifs de profession et d’identité disponibles : ${JSON.stringify(initial)}`);
      await page.locator("#journeyAssociationFact").selectOption(profession.value);
      await page.locator("#journeySourceValue").fill("Muratore");
      await page.locator("#journeyAssociationRelation").selectOption("supports");
      await page.locator("#journeyAssociationFact").selectOption(identity.value);
      const changed = await page.evaluate(() => window.__collectionUiTest.justificationContext());
      assert.equal(changed.source, "", "la valeur documentaire de profession ne fuit pas vers un fait d’identité");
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
      await page.evaluate(() => window.__collectionUiTest.openResearch());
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
          assert.match(await page.locator(".research-proof-card .card-meta").first().innerText(), /Confirme/);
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
        assert.equal(await proofTile.getAttribute("data-primary-tile"), "");
        assert.equal(await proofTile.getAttribute("tabindex"), "0");
        await proofTile.click({ position: { x: 8, y: 8 } });
        await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
        assert.equal(await page.locator("#proofPageTitle").isVisible(), true,
          `un clic sur la surface du justificatif ouvre sa fiche dédiée en mode ${mode}`);
        await page.locator("#proofPageBackBtn").click();
        await page.waitForFunction(() => document.getElementById("proofDetailView").hidden && !document.getElementById("genealogyView").hidden);
      }
      assert.deepEqual(errors.filter(message => !message.includes("_stopProactiveRefresh")), [], "aucune erreur non gérée sur l’ensemble du parcours");
    });
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
});
