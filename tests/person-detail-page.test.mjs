async function expandCollectedSections(page) {
  const documentsStep = page.locator('#personAttestationDialog [data-collection-step="documents"]');
  if (!await documentsStep.isVisible()) return;
  if (await documentsStep.getAttribute("aria-current") !== "step") await documentsStep.click();
  await page.waitForFunction(() => !document.querySelector("#collectionDocuments")?.hidden);
}
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#557a65"/></svg>');
const attestationCaptureDir = process.env.ATTESTATION_UX_SCREENSHOT_DIR || "";
async function capturePersonAttestation(page, name) {
  if (!attestationCaptureDir) return;
  const captureStyle = await page.addStyleTag({ content: "#toast { visibility: hidden !important; }" });
  try {
    await page.screenshot({ path: join(attestationCaptureDir, name), animations: "disabled" });
  } finally {
    await captureStyle.evaluate(node => node.remove());
  }
}
async function captureAttestedFieldGaps(page, name) {
  const metrics = await page.evaluate(() => {
    const gap = (fieldSelector, labelSelector = "") => {
      const input = document.querySelector(fieldSelector);
      if (!input) return null;
      /* Sur mobile, l’input date natif est transparent et inset dans le
         cadre visible. Mesurer son rect décale artificiellement le bord de
         1 px à cause de la bordure du wrapper. */
      const field = fieldSelector === "#journeyDateValue"
        ? input.closest(".person-native-date-control") || input
        : input;
      const label = labelSelector ? document.querySelector(labelSelector)
        : input.closest("label")?.querySelector(".attestation-date-field-label");
      if (!label || !field.getBoundingClientRect().height) return null;
      return {
        label: label.textContent.trim(),
        gap: Math.round((field.getBoundingClientRect().top - label.getBoundingClientRect().bottom) * 10) / 10
      };
    };
    return {
      viewportWidth: window.innerWidth,
      date: gap("#journeyDateValue"),
      place: gap(
        document.querySelector("#journeySourceValue[data-journey-source-place]") ? "#journeySourceValue" : "#journeyAttestedPlace",
        document.querySelector("#journeySourceValue[data-journey-source-place]")
          ? 'label[for="journeySourceValue"]' : 'label[for="journeyAttestedPlace"]'
      ),
      relation: gap("#journeyAssociationRelation", 'label[for="journeyAssociationRelation"]'),
      comment: gap("#journeyAssociationInterpretation", 'label[for="journeyAssociationInterpretation"]')
    };
  });
  if (attestationCaptureDir) {
    await mkdir(attestationCaptureDir, { recursive: true });
    await page.locator("#journeyInfoPanel").screenshot({ path: join(attestationCaptureDir, name), animations: "disabled" });
    console.log(`R56 mesures ${name}: ${JSON.stringify(metrics)}`);
  }
  return metrics;
}
const hooks = `
window.__personPageTest = {
  proofCreates: [],
  mentionWrites: [],
  contextualDraft() {
    return {
      step: journeyAttestationDraft.step,
      documents: [...journeyAttestationDraft.documentIds],
      documentId: journeyAttestationDraft.composerDocumentId,
      composerFactId: journeyAttestationDraft.composerFactId,
      contextualFactId: journeyEditor?.contextualFactId || "",
      entryKind: journeyEditor?.entryKind || "",
      factId: journeyAttestationDraft.composerFactId,
      associations: journeyAttestationDraft.associations.map(item => ({ documentId: item.documentId, sourceValue: item.sourceValue, relation: item.relation, key: item.key, interpretation: item.interpretation })),
      toast: document.getElementById("toastMessage")?.textContent || ""
    };
  },
  collectionContext() {
    return {
      personId: activeCollectionContext?.personId || "",
      documentId: activeCollectionContext?.documentId || "",
      selectedSubjects: collectedComposer?.subjects?.map(subject => subject.personId) || [],
      documentMode: activeCollectionContext?.documentMode || false
    };
  },
  createOfficial(payload) {
    window.__personPageTest.proofCreates.push(structuredClone(payload));
    if (payload?.type === "proof" && payload.data) {
      genealogyRecords.genealogyProofs.push({
        id: payload.id,
        data: { ...payload.data, technicalStatus: payload.data.technicalStatus || "active" }
      });
    }
  },
  reviseOfficial(payload) {
    if (payload?.type === "proof" && payload.data) {
      const current = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
      if (current) current.data = { ...current.data, ...payload.data };
    }
  },
  seed() {
    people = [
      { id: "person-page-a", firstName: "Ada", middleName: "Maria", lastName: "Rossi", marriedName: "Bianchi", gender: "F", branch: "Ramo Conti", birthDateInfo: { type: "year", year: 1890 }, place: "Palermo", deathDateInfo: { type: "year", year: 1931 }, deathPlace: "Metz", notes: "Note de consultation", photoUrl: "${svg}", updatedAt: { toDate: () => new Date("2026-10-24T03:30:00Z") }, updatedByName: "Archiviste", inTree: true },
      { id: "person-page-b", firstName: "Carlo", lastName: "Rossi", gender: "M", birthDateInfo: { type: "year", year: 1860 }, place: "Palermo" },
      { id: "person-page-c", firstName: "Lina", lastName: "Rossi", gender: "F",
        birthAttestations: [
          { id: "lina-birth-attestation", comment: "Acte de naissance de Lina", documentIds: ["person-page-document"] },
          { id: "lina-birth-attestation-2", comment: "Second acte de naissance de Lina", documentIds: ["person-page-pdf"] },
        ],
        residences: [{ id: "lina-residence", place: "Palermo", attestations: [{ id: "lina-residence-proof", documentIds: ["person-page-document"] }] }],
        lifeEvents: [{ id: "lina-event", kind: "military", attestations: [{ id: "lina-event-proof", documentIds: ["person-page-pdf"] }] }]
      },
      { id: "person-page-d", firstName: "Rosa", middleName: "Margherita", lastName: "Conti", gender: "F", birthDateInfo: { type: "exact", value: "1904-08-25" }, place: "Esch-sur-Alzette", deathDateInfo: { type: "exact", value: "1931-07-28" }, deathPlace: "Metz", inTree: true },
      { id: "person-page-e", firstName: "Émile", lastName: "Conti", gender: "M", birthDateInfo: { type: "exact", value: "1902-02-02" }, inTree: true }
    ];
    families = [
      { id: "person-page-family", partnerIds: ["person-page-a", "person-page-b"], childIds: ["person-page-c"], relationType: "marriage", unionDateInfo: { type: "year", year: 1888 }, unionPlace: "Palermo", endType: "none", endDateInfo: { type: "unknown" }, parentChildLinks: [] },
      { id: "person-page-family-d", partnerIds: ["person-page-d", "person-page-e"], childIds: [], relationType: "marriage", unionDateInfo: { type: "exact", value: "1930-12-06" }, unionPlace: "Esch-sur-Alzette", endType: "none", endDateInfo: { type: "unknown" }, parentChildLinks: [] }
    ];
    documents = [
      { id: "person-page-document", title: "Acte de naissance d’Ada", type: "Acte", date: "1890-03-04", fileName: "acte.svg", mimeType: "image/svg+xml", externalUrl: "https://example.invalid/acte.svg", personIds: ["person-page-a"] },
      { id: "person-page-pdf", title: "Registre PDF historique de la commune d'Orino contenant les actes de plusieurs générations de la famille", type: "Registre", fileName: "registre.pdf", mimeType: "application/pdf", personIds: ["person-page-a"] },
      { id: "person-page-image", title: "Photographie", type: "Photo", fileName: "portrait.jpg", mimeType: "application/octet-stream", personIds: ["person-page-a"] },
      { id: "person-page-unknown", title: "Fichier inconnu", type: "Archive", fileName: "fichier.bin", mimeType: "application/octet-stream", personIds: ["person-page-a"] },
      { id: "person-page-unlinked", title: "Document sans lien", type: "Archive", fileName: "sans-lien.bin", mimeType: "application/octet-stream", personIds: [] }
    ];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [{ id: "person-page-source", data: { id: "person-page-source", title: "Cadastre d’Orino", status: "active", personIds: ["person-page-a"], documentIds: [] } }], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [{ id: "person-page-proof", data: { id: "person-page-proof", factId: "fact~person~person-page-a~birth", factType: "birth", personIds: ["person-page-a"], documentId: "person-page-document", relation: "supports", technicalStatus: "active", sourceValue: "1890" } }],
      genealogyProofRevisions: [],
      factConclusions: [{ id: "person-page-conclusion", data: { id: "person-page-conclusion", factId: "fact~person~person-page-a~birth", factType: "birth", revision: { status: "established", retainedValue: "1890" } } }],
      conclusionRevisions: [], genealogyAssertions: [], genealogyAssertionRevisions: [], genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set(["sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions", "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions", "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions", "genealogyProposals", "genealogyEvents", "genealogyNotifications"]);
    currentUserProfile = { role: "admin", displayName: "Archiviste" };
    syncProofEntryPoints();
    treeCatalogState = "ready";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    renderTree();
    setView("directory");
  },
  /* GF08 : deux affirmations — l'une entièrement représentée par un
     justificatif qui la cite (lien explicite assertionId), l'autre sans lien.
     Aucune déduplication textuelle : seules les relations explicites comptent. */
  seedGrouping() {
    const subject = { personId: "person-page-a", role: "subject", identification: "identified", label: "", identificationUncertainty: "certain" };
    const reference = { documentId: "person-page-document", pageId: null, passageId: null, photographId: null, zone: null, transcriptionRevisionId: null, citation: "", referenceUncertainty: "certain" };
    const data = (literalValue, normalizedValue) => ({
      schemaVersion: 1, documentId: "person-page-document", sourceId: null, kind: "occupation", infoLabel: null,
      literalValue, normalizedValue, translation: null, interpretation: null,
      subjects: [subject], subjectPersonIds: ["person-page-a"], references: [reference],
      eventDateInfo: null, referenceDateInfo: null, actDateInfo: null, collectionDateInfo: null, attestedPeriod: null,
      readingUncertainty: "certain", identificationUncertainty: "certain", interpretationUncertainty: "certain", comments: ""
    });
    genealogyRecords.genealogyAssertions = [
      { id: "gf08-assertion-covered", documentId: "person-page-document", sourceId: null, subjectPersonIds: ["person-page-a"], revisionId: "gf08-rev-covered", version: 1, schemaVersion: 1, state: "active" },
      { id: "gf08-assertion-lonely", documentId: "person-page-document", sourceId: null, subjectPersonIds: ["person-page-a"], revisionId: "gf08-rev-lonely", version: 1, schemaVersion: 1, state: "active" }
    ];
    genealogyRecords.genealogyAssertionRevisions = [
      { id: "gf08-rev-covered", objectId: "gf08-assertion-covered", revisionNumber: 1, previousRevisionId: null, data: data("muratore", "maçon") },
      { id: "gf08-rev-lonely", objectId: "gf08-assertion-lonely", revisionNumber: 1, previousRevisionId: null, data: data("cultivateur", "cultivateur") }
    ];
    const proof = (id, extra) => ({
      id, factId: "fact~person~person-page-a~profession", factType: "person.profession.label",
      personIds: ["person-page-a"], documentId: "person-page-document", relation: "supports",
      technicalStatus: "active", sourceValue: "maçon", ...extra
    });
    genealogyRecords.genealogyProofs = [
      proof("gf08-proof-covering", { assertionId: "gf08-assertion-covered" }),
      proof("gf08-proof-lonely", { assertionId: null, sourceValue: "cultivateur" })
    ];
    const target = people.find(item => item.id === "person-page-a");
    try { openPerson(target, "directory"); } catch (error) { /* rendu explicite ci-dessous */ }
    renderPersonPage(target, null, true);
    return {
      proofs: genealogyRecords.genealogyProofs.length,
      assertions: genealogyRecords.genealogyAssertions.length,
      research: document.getElementById("personPageContent")?.innerText.includes("maçon") || false
    };
  },
  /* Diagnostic GF08 : raisons pour lesquelles la règle de couverture
     s'applique (ou non) à chaque couple preuve/affirmation. */
  debugGrouping() {
    const linked = (genealogyRecords.genealogyProofs || [])
      .filter(proof => (genealogyRecordData(proof).personIds || []).includes("person-page-a"));
    const revisionIndex = new Map((genealogyRecords.genealogyAssertionRevisions || [])
      .map(revision => [revision.id, genealogyRecordData(revision)]));
    return (genealogyRecords.genealogyAssertions || []).map(head => {
      const headData = genealogyRecordData(head);
      const data = (revisionIndex.get(headData.revisionId) || {}).data || {};
      return {
        id: head.id,
        revisionId: headData.revisionId,
        revisionFound: revisionIndex.has(headData.revisionId),
        references: (data.references || []).length,
        documentId: data.documentId,
        referenceDocumentId: (data.references || [{}])[0]?.documentId ?? null,
        subjectPersonIds: data.subjectPersonIds,
        normalizedValue: data.normalizedValue,
        covers: linked.map(proof => ({
          id: proof.id,
          assertionId: genealogyRecordData(proof).assertionId || null,
          documentId: genealogyRecordData(proof).documentId,
          personIds: genealogyRecordData(proof).personIds,
          sourceValue: genealogyRecordData(proof).sourceValue,
          result: proofCoversAssertion(genealogyRecordData(proof), data)
        }))
      };
    });
  },
  update(id, data) {
    window.__personPageUpdates = [...(window.__personPageUpdates || []), { id, firstName: data.firstName, place: data.place, birthDate: data.birthDate, birthDateInfo: data.birthDateInfo, deathDate: data.deathDate, deathDateInfo: data.deathDateInfo }];
    const current = people.find(item => item.id === id) || (activePersonPageItem?.id === id ? activePersonPageItem : { id });
    const updated = { ...current, ...data, updatedAt: { toDate: () => new Date("2026-11-04T12:00:00Z") }, updatedByName: "Archiviste" };
    people = people.some(item => item.id === id)
      ? people.map(item => item.id === id ? updated : item)
      : [...people, updated];
    if (activePersonPageItem?.id === id) activePersonPageItem = updated;
  },
  updateFamilyDetails(id, data) {
    families = families.map(item => item.id === id ? { ...item, ...data } : item);
  },
  async createMention(payload) {
    window.__personPageTest.mentionWrites.push({ action: "create", ...structuredClone(payload) });
    return { id: payload.id, recordType: "mention", mentionId: payload.id, ...structuredClone(payload.data), status: "active", version: 1 };
  },
  async reviseMention(payload) {
    window.__personPageTest.mentionWrites.push({ action: "revise", ...structuredClone(payload) });
    return { id: payload.id, recordType: "mention", mentionId: payload.id, ...structuredClone(payload.data), status: "active", version: 2 };
  },
  async retractMention(payload) {
    window.__personPageTest.mentionWrites.push({ action: "retract", ...structuredClone(payload) });
    return { id: payload.id, recordType: "mention", mentionId: payload.id, status: "retracted", version: 2 };
  },
  mentionDraftCount() { return personPageEditSession?.mentionDrafts.size || 0; },
  mentionSyncState() {
    return {
      records: (genealogyRecords.documentPersonMentions || []).map(record => ({ ...record })),
      personId: activePersonPageItem?.id || null,
      pageVisible: !$("personDetailView").hidden,
      inlineEditing: personPageInlineEditing,
      research: $("personPageResearch")?.innerText || ""
    };
  },
  renderResearch() { activeResearchTab = "main"; renderGenealogyWorkspace(); },
  openPersonPage(id) {
    const item = people.find(personItem => personItem.id === id);
    if (item) renderPersonPage(item, { kind: "view", view: "directory" });
  },
  renderDocumentDetails(id) {
    const item = documents.find(documentItem => documentItem.id === id);
    if (item) renderUnifiedDocumentDetails(item);
  },
  seedR71DeathProofs(includeFactAttachment = true) {
    const item = people.find(value => value.id === "person-page-a");
    const target = enumerateJustificationTargets({ people: [item], families }).targets
      .find(value => value.targetType === "person.death.date");
    if (!target) throw new Error("Fait Décès synthétique absent.");
    const factId = proofFactIdForTarget(target);
    const ids = ["r71-context-death-proof", "r71-research-death-proof", "r71-autonomous-proof"];
    genealogyRecords.genealogyProofs = genealogyRecords.genealogyProofs.filter(value => !ids.includes(value.id));
    const makeProof = (id, proofFactId, documentId) => ({
      id,
      data: {
        id, factId: proofFactId, factType: "death",
        ...(id !== "r71-research-death-proof" ? { personIds: ["person-page-a"] } : {}),
        documentId, relation: "supports", sourceValue: { value: "Valeur synthétique " + id },
        technicalStatus: "active"
      }
    });
    genealogyRecords.genealogyProofs.push(
      makeProof(ids[0], factId, "person-page-document"),
      ...(includeFactAttachment ? [makeProof(ids[1], factId, "person-page-pdf")] : []),
      makeProof(ids[2], null, "person-page-unlinked")
    );
    return { factId, ids };
  },
  r71DeathState() {
    const item = people.find(value => value.id === "person-page-a");
    const event = { type: "death", id: item.id };
    const factIds = personPageEventFactIds(item, event);
    const proofs = personPageEventProofs(item, event);
    return {
      count: personPageEventActiveJustificationCount(item, event),
      accessibleProofIds: journeyEntryFactProofs(item, "death", item.id).map(value => value.id).sort(),
      proofIds: proofs.map(value => value.id).sort(),
      legacyCount: genealogyLegacyAttestationsForPerson(item, families)
        .filter(row => row.field === "deathAttestations" && row.ownerId === item.id).length,
      pendingCount: personPagePendingAssociationsForFacts(item, factIds).length,
      inlineEditing: personPageInlineEditing
    };
  },
  r71SaveSnapshot() {
    localStorage.setItem("mission-001f-r71-synthetic", JSON.stringify({
      proofs: genealogyRecords.genealogyProofs.filter(value => String(value.id).startsWith("r71-"))
    }));
  },
  r71ReloadSnapshot() {
    const snapshot = JSON.parse(localStorage.getItem("mission-001f-r71-synthetic") || "null");
    if (!snapshot) throw new Error("Snapshot synthétique R71 absent.");
    genealogyRecords.genealogyProofs = genealogyRecords.genealogyProofs
      .filter(value => !String(value.id).startsWith("r71-"))
      .concat(snapshot.proofs);
    return window.__personPageTest.r71DeathState();
  },
  r71ClearSynthetic() {
    genealogyRecords.genealogyProofs = genealogyRecords.genealogyProofs
      .filter(value => !String(value.id).startsWith("r71-"));
    localStorage.removeItem("mission-001f-r71-synthetic");
  },
  r71ResearchState() {
    return {
      items: genealogyWorkspaceItems()
        .filter(value => value.kind === "proof" && value.record.id === "r71-autonomous-proof")
        .map(value => value.record.id),
      renderedTileIds: [...($("genealogyResults")?.querySelectorAll("[data-genealogy-tile-id]") || [])]
        .map(tile => tile.dataset.genealogyTileId)
    };
  },
  r72DebugState() {
    return {
      editor: journeyEditor ? { ...journeyEditor } : null,
      inlineEditing: personPageInlineEditing,
      dialogOpen: $("personAttestationDialog")?.open || false,
      editActionCount: document.querySelectorAll('#personPageEditHost [data-journey-attestation-edit="marriage:person-page-r67-family:r67-valid"]').length,
      marriageTarget: majorEventAttestationTarget("marriage", journeyEditor?.entryId),
      marriageForm: Boolean($("familyMarriageAttestationList")?.querySelector(".life-journey-form[data-journey-form]")),
      marriageList: $("familyMarriageAttestationList")?.innerHTML || "",
      journeySurfaceHidden: $("personPageDetailedJourney")?.hidden
    };
  },
  r72MarriageDraft() {
    const family = personPageEditFamilies().find(value => value.id === "person-page-r67-family");
    const attestation = family?.marriageAttestations?.find(value => value.id === "r67-valid");
    return attestation ? structuredClone(attestation) : null;
  },
  seedR65IndependentRelation() {
    const proofId = "synthetic-r65-independent-lina";
    genealogyRecords.genealogyProofs = [
      ...genealogyRecords.genealogyProofs.filter(item => item.id !== proofId),
      { id: proofId, data: {
        id: proofId, factId: null, factType: "autonomous", personIds: ["person-page-c"],
        documentId: "person-page-unlinked", relation: "supports",
        sourceValue: { value: "Lien autonome indépendant de Lina" },
        technicalStatus: "active"
      } }
    ];
    return proofId;
  },
  r65CreatedProofId() {
    return window.__personPageTest.proofCreates
      .find(value => value.data?.documentId === "person-page-unlinked")?.id || "";
  },
  r65ProofStatus(id) {
    const record = genealogyRecords.genealogyProofs.find(value => value.id === id);
    return record ? genealogyRecordData(record).technicalStatus : "";
  },
  r65SaveSnapshot() {
    const snapshot = {
      people, families, documents,
      genealogyProofs: genealogyRecords.genealogyProofs
    };
    localStorage.setItem("mission-v73-r65-cycle-a", JSON.stringify(snapshot));
    return snapshot;
  },
  r65ReloadSnapshot(personId = "person-page-a") {
    const snapshot = JSON.parse(localStorage.getItem("mission-v73-r65-cycle-a") || "null");
    if (!snapshot) throw new Error("État synthétique R65 absent du stockage de test.");
    people = snapshot.people;
    families = snapshot.families;
    documents = snapshot.documents;
    genealogyRecords.genealogyProofs = snapshot.genealogyProofs;
    const item = people.find(value => value.id === personId);
    if (!item) throw new Error("Personne synthétique absente après réhydratation : " + personId);
    renderPersonPage(item, { kind: "view", view: "directory" });
    return {
      proofStatuses: genealogyRecords.genealogyProofs
        .filter(value => value.data?.documentId === "person-page-unlinked")
        .map(value => ({ id: value.id, status: value.data.technicalStatus, personIds: value.data.personIds })),
      documentExists: documents.some(value => value.id === "person-page-unlinked")
    };
  },
  updatePersonIdentity(id, data) {
    this.update(id, data);
  },
  seedDetailedLifeEvent() {
    const item = people.find(personItem => personItem.id === "person-page-a");
    item.lifeEvents = [{
      id: "person-page-detailed-event",
      kind: "baptism",
      label: "Baptême d’Ada",
      dateInfo: { type: "year", year: 1910 },
      place: "Orino",
      showInLifeTimeline: false,
      attestations: [
        { id: "detailed-attestation-1", comment: "Acte de baptême", documentIds: ["person-page-document"], sourceIds: [], proofIds: [] },
        { id: "detailed-attestation-2", comment: "Mention marginale", documentIds: ["person-page-pdf"], sourceIds: [], proofIds: [] }
      ]
    }];
    people = people.map(personItem => personItem.id === item.id ? item : personItem);
    window.__personPageWebkitFixture = { ...item };
    $("authScreen").hidden = true;
    renderPersonPage(item, { kind: "view", view: "directory" });
    $("authScreen").hidden = true;
  },
  openTree() { renderTree(); setView("tree"); },
  openDirectory() { setView("directory"); },
  seedHistoricalResearchRows() {
    people = people.map(item => item.id === "person-page-c" ? {
      ...item,
      birthAttestations: [
        ...(item.birthAttestations || []),
        { id: "lina-birth-attestation-3", date: { type: "year", year: 1882 }, documentIds: ["person-page-document"] },
        { id: "lina-birth-attestation-4", documentIds: ["person-page-document"] }
      ],
      deathAttestations: [
        ...(item.deathAttestations || []),
        { id: "lina-death-attestation", comment: "Acte de décès historique", documentIds: ["person-page-document"] }
      ],
      professions: [
        ...(item.professions || []),
        { id: "lina-profession", label: "Cartographe", year: 1920,
          attestations: [{ id: "lina-profession-attestation", documentIds: ["person-page-pdf"] }] }
      ],
      lifeEvents: [
        ...(item.lifeEvents || []),
        { id: "lina-custom-event", kind: "other", label: "Exil vers Orino",
          dateInfo: { type: "year", year: 1925 }, place: "Orino",
          attestations: [{ id: "lina-custom-event-attestation", documentIds: ["person-page-document"] }] }
      ]
    } : item);
  },
  restoreHistoricalResearchRows() {
    people = people.map(item => item.id === "person-page-c" ? {
      ...item,
      birthAttestations: [
        { id: "lina-birth-attestation", comment: "Acte de naissance de Lina", documentIds: ["person-page-document"] },
        { id: "lina-birth-attestation-2", comment: "Second acte de naissance de Lina", documentIds: ["person-page-pdf"] }
      ]
    } : item);
    refreshOpenPersonPage();
  },
  seedR64Remaining() {
    people = people.map(item => item.id === "person-page-c" ? {
      ...item,
      deathAttestations: [{
        id: "r64-death-attestation", comment: "Décès legacy synthétique",
        documentIds: ["person-page-document"], sourceIds: [], proofIds: []
      }],
      residences: [{
        id: "r64-residence-entry", place: "Orino",
        attestations: [{ id: "r64-residence-attestation", comment: "Résidence legacy synthétique",
          documentIds: ["person-page-document"], sourceIds: [], proofIds: [] }]
      }],
      professions: [{
        id: "r64-profession-entry", label: "Cartographe",
        attestations: [{ id: "r64-profession-attestation", comment: "Profession legacy synthétique",
          documentIds: ["person-page-document"], sourceIds: [], proofIds: [] }]
      }],
      lifeEvents: [{
        id: "r64-event-entry", kind: "other", label: "Exil vers Orino",
        attestations: [{ id: "r64-event-attestation", comment: "Événement legacy synthétique",
          documentIds: ["person-page-document"], sourceIds: [], proofIds: [] }]
      }]
    } : item);
    families = families.map(item => item.id === "person-page-family" ? {
      ...item,
      marriageAttestations: [{
        id: "r64-marriage-attestation", comment: "Mariage legacy synthétique",
        documentIds: ["person-page-document"], sourceIds: [], proofIds: []
      }]
    } : item);
    refreshOpenPersonPage();
  },
  seedR67MarriageRows() {
    genealogyRecords.sourceDocuments = [
      ...(genealogyRecords.sourceDocuments || []),
      { id: "legacy-source-only", data: { title: "Source legacy synthétique" } }
    ];
    genealogyRecords.genealogyProofs = [
      ...(genealogyRecords.genealogyProofs || []),
      { id: "legacy-proof-only", data: { documentId: "person-page-document", personIds: [], technicalStatus: "active" } },
      { id: "legacy-proof-removable", data: {
        id: "legacy-proof-removable",
        factId: "fact~person~person-page-c~birth",
        factType: "birth",
        documentId: "person-page-document",
        personIds: ["person-page-c"],
        relation: "supports",
        sourceValue: "1890",
        technicalStatus: "active"
      } }
    ];
    families = [...families, {
      id: "person-page-r67-family",
      partnerIds: ["person-page-c", "person-page-d"],
      marriageAttestations: [
        { id: "r67-empty", documentIds: [], sourceIds: [], proofIds: [], comment: "" },
        { id: "r67-valid", documentIds: ["person-page-document"], sourceIds: [], proofIds: [], comment: "" },
        { id: "r67-comment", documentIds: [], sourceIds: [], proofIds: [], comment: "Note legacy conservée." },
        { id: "r67-date", documentIds: [], sourceIds: [], proofIds: [], comment: "", date: { type: "year", year: 1900 } },
        { id: "r67-source", documentIds: [], sourceIds: ["legacy-source-only"], proofIds: [], comment: "" },
        { id: "r67-proof", documentIds: [], sourceIds: [], proofIds: ["legacy-proof-only"], comment: "" }
      ]
    }, {
      id: "person-page-r57-family",
      partnerIds: ["person-page-c", "person-page-d"],
      marriageAttestations: [
        { id: "r57-proof", documentIds: [], sourceIds: [], proofIds: ["legacy-proof-removable"],
          comment: "Référence de preuve legacy synthétique." }
      ]
    }];
    refreshOpenPersonPage();
  },
  seedR67OwnerVariants() {
    window.__personPageR67OriginalPerson = structuredClone(people.find(item => item.id === "person-page-c"));
    genealogyRecords.sourceDocuments = [
      ...(genealogyRecords.sourceDocuments || []),
      { id: "r67-owner-source", data: { id: "r67-owner-source", title: "Source autonome R67" } }
    ];
    const makeRows = prefix => [
      { id: prefix + "-comment", documentIds: [], sourceIds: [], proofIds: [], comment: "Note autonome à retirer." },
      { id: prefix + "-date", documentIds: [], sourceIds: [], proofIds: [], date: { type: "year", year: 1901 } },
      { id: prefix + "-document", documentIds: ["person-page-document"], sourceIds: [], proofIds: [], comment: "" },
      { id: prefix + "-source", documentIds: [], sourceIds: ["r67-owner-source"], proofIds: [], comment: "" },
      { id: prefix + "-valid", documentIds: ["person-page-pdf"], sourceIds: [], proofIds: [], comment: "Attestation indépendante conservée." }
    ];
    people = people.map(item => item.id === "person-page-c" ? {
      ...item,
      birthAttestations: makeRows("r67-birth"),
      deathAttestations: makeRows("r67-death"),
      residences: [{ id: "r67-residence-entry", place: "Orino", attestations: makeRows("r67-residence") }],
      professions: [{ id: "r67-profession-entry", label: "Cartographe", attestations: makeRows("r67-profession") }],
      lifeEvents: [{ id: "r67-event-entry", kind: "other", label: "Exil vers Orino", attestations: makeRows("r67-event") }]
    } : item);
    families = [...families, {
      id: "person-page-r67-owner-family",
      partnerIds: ["person-page-c", "person-page-d"],
      marriageAttestations: makeRows("r67-marriage")
    }];
    refreshOpenPersonPage();
    return ["birth", "death", "residence", "profession", "event", "marriage"];
  },
  restoreR67OwnerVariants() {
    const original = window.__personPageR67OriginalPerson;
    if (original) people = people.map(item => item.id === original.id ? original : item);
    window.__personPageR67OriginalPerson = null;
    families = families.filter(item => item.id !== "person-page-r67-owner-family");
    genealogyRecords.sourceDocuments = (genealogyRecords.sourceDocuments || [])
      .filter(item => item.id !== "r67-owner-source");
    refreshOpenPersonPage();
  },
  restoreR67MarriageRows() {
    families = families.filter(item => !["person-page-r67-family", "person-page-r57-family"].includes(item.id));
    genealogyRecords.sourceDocuments = (genealogyRecords.sourceDocuments || [])
      .filter(item => item.id !== "legacy-source-only");
    genealogyRecords.genealogyProofs = (genealogyRecords.genealogyProofs || [])
      .filter(item => !["legacy-proof-only", "legacy-proof-removable"].includes(item.id));
    refreshOpenPersonPage();
  },
  r57SourceAndProofState() {
    const proof = genealogyRecords.genealogyProofs.find(item => item.id === "legacy-proof-removable");
    return {
      sourcePresent: (genealogyRecords.sourceDocuments || []).some(item => item.id === "legacy-source-only"),
      proofPresent: Boolean(proof),
      proofStatus: proof ? genealogyRecordData(proof).technicalStatus : ""
    };
  },
  saveDebugState() {
    return {
      inlineEditing: personPageInlineEditing,
      saving: personFormSaving,
      hostHidden: $("personPageEditHost").hidden,
      formValid: $("personForm").checkValidity(),
      toast: $("toastMessage").textContent,
      familyDrafts: [...(personPageEditSession?.familyDrafts || [])].map(([id, value]) => ({
        id, action: value.action, marriageAttestations: value.draft?.marriageAttestations || []
      })),
      pendingAssociationIds: [...(personPageEditSession?.pendingAssociationIds || [])],
      associationDrafts: [...journeyDraftAssociations].map(([id, value]) => ({
        id, removedExisting: value.removedExisting || [], associations: value.associations || []
      })),
      r57Families: families.filter(item => ["person-page-r57-family", "person-page-r67-family"].includes(item.id))
        .map(item => ({ id: item.id, marriageAttestations: item.marriageAttestations || [] })),
      removableProof: genealogyRecords.genealogyProofs.find(item => item.id === "legacy-proof-removable") || null,
      persistedPartially: Boolean(personPageEditSession?.persistedPartially)
    };
  },
  openEvidenceModal(section = "documents") {
    openPerson(people.find(item => item.id === "person-page-a"), "directory");
    setPersonSection(section);
  },
  openCreatePerson() { openPerson(null, "directory"); },
  journeyState() {
    const person = personPageEditSession?.personId === "person-page-a"
      ? personPageEditSession.draftPerson
      : people.find(item => item.id === "person-page-a");
    return {
      residences: person?.residences || [],
      professions: person?.professions || [],
      lifeEvents: person?.lifeEvents || [],
      birthAttestations: person?.birthAttestations || [],
      deathAttestations: person?.deathAttestations || [],
      families: families.map(family => ({ id: family.id, marriageAttestations: family.marriageAttestations || [] }))
    };
  },
  renderSyntheticJourneyEntry(kind, entry, withProof = false) {
    const owner = people.find(value => value.id === "person-page-a");
    const collection = ({ residence: "residences", profession: "professions", event: "lifeEvents" })[kind];
    if (!owner || !collection) return "";
    const item = { ...owner, [collection]: [...(owner[collection] || []), entry] };
    const proofId = "mission-r89-" + kind;
    const originalProofs = genealogyRecords.genealogyProofs;
    if (withProof) {
      const target = enumerateJustificationTargets({ people: [item], families }).targets.find(value =>
        value.owner?.id === item.id && value.path?.fields?.[0] === collection
          && value.path.fields[1] === entry.id);
      if (!target) throw new Error("Cible de fait synthétique introuvable : " + kind);
      genealogyRecords.genealogyProofs = [...originalProofs, {
        id: proofId,
        data: {
          factId: proofFactIdForTarget(target),
          factType: proofFactTypeForTarget(target),
          personIds: [item.id],
          documentId: "person-page-document",
          relation: "supports",
          technicalStatus: "active"
        }
      }];
    }
    try {
      return journeyEntryMarkup(kind, entry, item, { editable: false });
    } finally {
      genealogyRecords.genealogyProofs = originalProofs;
    }
  },
  renderSyntheticProofAccesses() {
    const originalProofs = genealogyRecords.genealogyProofs;
    const ids = ["mission-r88-proof-a", "mission-r88-proof-b"];
    genealogyRecords.genealogyProofs = [...originalProofs, ...ids.map((id, index) => ({
      id,
      data: {
        factId: "fact~person~person-page-a~profession",
        factType: "person.profession.label",
        personIds: ["person-page-a"],
        documentId: "person-page-document",
        relation: "supports",
        pageId: index ? "13" : "12",
        sourceValue: { value: "Notaire" },
        technicalStatus: "active"
      }
    }))];
    try {
      return journeySourceLinks(people.find(value => value.id === "person-page-a"), ids, "proof");
    } finally {
      genealogyRecords.genealogyProofs = originalProofs;
    }
  },
  pendingAssociations() {
    return [...journeyDraftAssociations.values()].flatMap(value => value.associations || []);
  },
  pendingResearchState() {
    return {
      facts: personPageFactIds(activePersonPageItem),
      editing: personPageInlineEditing,
      currentId: activePersonPageItem?.id || "",
      associations: [...journeyDraftAssociations.values()].flatMap(value => value.associations || [])
        .map(({ factId, personIds, familyId, existing }) => ({ factId, personIds, familyId, existing }))
    };
  },
  attestationTitleFor(entryKind, mode, targetType = "") {
    const previousEditor = journeyEditor;
    const previousFact = journeyAttestationDraft.composerFactId;
    const target = targetType ? journeyComposerTargets().find(value => value.targetType === targetType) : null;
    journeyEditor = { ...journeyEditor, entryKind, mode, contextualFactId: target ? proofFactIdForTarget(target) : "" };
    if (target) journeyAttestationDraft.composerFactId = proofFactIdForTarget(target);
    const title = journeyAttestationTitle();
    journeyEditor = previousEditor;
    journeyAttestationDraft.composerFactId = previousFact;
    return title;
  },
  commentStepState() {
    return {
      step: journeyAttestationDraft.step,
      contextual: journeyEditor?.contextualMode,
      associations: journeyAttestationDraft.associations.length,
      saveHidden: document.querySelector("#personAttestationDialog [data-journey-attestation-save]")?.hidden,
      summaryHidden: document.querySelector("#personAttestationDialog #collectionSummary")?.hidden
    };
  },
  createdProofs() {
    return window.__personPageTest.proofCreates.map(value => structuredClone(value.data || {}));
  },
  editSessionState() {
    return {
      inline: personPageInlineEditing,
      session: Boolean(personPageEditSession),
      pendingAssociationIds: personPageEditSession ? [...personPageEditSession.pendingAssociationIds] : [],
      editor: journeyEditor ? { type: journeyEditor.type, entryKind: journeyEditor.entryKind, contextualMode: journeyEditor.contextualMode } : null,
      proofCreates: window.__personPageTest.proofCreates
    };
  },
  integritySnapshot() {
    const item = people.find(personItem => personItem.id === "person-page-a");
    const collections = ["genealogyAssertions", "genealogyAssertionRevisions", "genealogyProofs", "genealogyProofRevisions", "genealogyFacts", "genealogyFactRevisions"];
    return {
      person: item ? {
        firstName: item.firstName,
        birthAttestations: item.birthAttestations || [],
        deathAttestations: item.deathAttestations || [],
        residences: item.residences || [],
        professions: item.professions || [],
        lifeEvents: item.lifeEvents || []
      } : null,
      families: families.map(family => ({ id: family.id, marriageAttestations: family.marriageAttestations || [] })),
      genealogy: Object.fromEntries(collections.map(name => [name, genealogyRecords[name] || []])),
      personWrites: (window.__personPageUpdates || []).length,
      officialWrites: window.__businessCommandWrites || 0,
      localCollectionDraftKeys: Object.keys(window.localStorage)
        .filter(key => key.startsWith(DOCUMENT_COLLECTION_DRAFT_PREFIX))
    };
  },
  updateLifeEventAttestations(kind, attestations) {
    window.__personPageLifeEventWrites = [...(window.__personPageLifeEventWrites || []), { kind, attestations: attestations.map(value => ({ ...value })) }];
  },
  seedLegacyResidenceAttestations() {
    const item = personPageEditSession?.personId === "person-page-a"
      ? personPageEditSession.draftPerson
      : people.find(personItem => personItem.id === "person-page-a");
    const attestations = [
      { id: "legacy-residence-attestation-1", date: null, comment: "Justificatif historique un", documentIds: ["person-page-document"], sourceIds: [], proofIds: [] },
      { id: "legacy-residence-attestation-2", date: null, comment: "Justificatif historique deux", documentIds: ["person-page-pdf"], sourceIds: [], proofIds: [] }
    ];
    item.residences ||= [];
    if (item.residences[0]) item.residences[0].attestations = attestations;
    if (personPageEditSession?.personId === item.id) activePersonPageItem = personPageEditSession.draftPerson;
    else people = people.map(personItem => personItem.id === item.id ? item : personItem);
    renderJourneySection({ preserveForm: false });
  },
  seedR62ResidenceProof() {
    const item = personPageEditSession?.personId === "person-page-a"
      ? personPageEditSession.draftPerson : people.find(value => value.id === "person-page-a");
    const entry = item?.residences?.[0];
    if (!entry?.attestations?.[0]) throw new Error("Résidence synthétique absente pour le scénario R62.");
    const proofId = "synthetic-r62-residence-proof";
    const factId = journeyEntryProofFactIds(item, "residence", entry.id)[0];
    entry.attestations[0] = { ...entry.attestations[0], proofIds: [proofId] };
    genealogyRecords.genealogyProofs.push({
      id: proofId,
      data: {
        id: proofId, factId, factType: "person.residence.place", personIds: [item.id],
        documentId: "person-page-document", relation: "supports", sourceValue: "Orino",
        technicalStatus: "active"
      }
    });
    activePersonPageItem = item;
    renderJourneySection({ preserveForm: false });
    renderPersonDocuments(item.id);
  },
  r62ProofStatus() {
    return genealogyRecords.genealogyProofs.find(value => value.id === "synthetic-r62-residence-proof")
      ?.data?.technicalStatus || "";
  },
  seedR62IndependentAssertion() {
    const proofId = "synthetic-r62-autonomous-proof";
    const assertionId = "synthetic-r62-independent-assertion";
    const revisionId = "synthetic-r62-independent-revision";
    genealogyRecords.genealogyProofs.push({
      id: proofId,
      data: {
        id: proofId, factId: null, factType: "autonomous", personIds: ["person-page-a"],
        documentId: "person-page-document", relation: "supports", technicalStatus: "active",
        sourceValue: { value: "Justificatif autonome" }
      }
    });
    genealogyRecords.genealogyAssertions.push({
      id: assertionId, documentId: "person-page-document", sourceId: null,
      subjectPersonIds: ["person-page-a"], revisionId, version: 1, schemaVersion: 1, state: "active"
    });
    genealogyRecords.genealogyAssertionRevisions.push({
      id: revisionId, objectId: assertionId, revisionNumber: 1, previousRevisionId: null,
      data: {
        schemaVersion: 1, documentId: "person-page-document", sourceId: null,
        kind: "occupation", infoLabel: "Information relevée", literalValue: "Maçon",
        normalizedValue: "Maçon indépendant", translation: null, interpretation: null,
        subjects: [{ personId: "person-page-a", role: "subject", identification: "identified", label: "", identificationUncertainty: "certain" }],
        subjectPersonIds: ["person-page-a"], references: [{ documentId: "person-page-document" }],
        eventDateInfo: null, referenceDateInfo: null, actDateInfo: null, collectionDateInfo: null,
        attestedPeriod: null, readingUncertainty: "certain", identificationUncertainty: "certain",
        interpretationUncertainty: "certain", comments: "Information autonome relevée dans le document."
      }
    });
    const markup = personDocumentaryBlockMarkup(activePersonPageItem);
    const block = document.querySelector("[data-person-documentary-block]");
    if (block) block.outerHTML = markup;
    else document.querySelector("#personGenealogyEvidenceSection")?.insertAdjacentHTML("beforeend", markup);
    renderPersonDocuments(activePersonPageItem.id);
  },
  r62IndependentAssertionVisible() {
    return [...document.querySelectorAll("[data-person-documentary-block] [data-documentary-info-row]")]
      .some(row => row.innerText.includes("Maçon indépendant"));
  },
  r62AssertionDiagnostic() {
    const block = document.querySelector("[data-person-documentary-block]");
    return {
      collectionLoaded: genealogyCollectionsLoaded.has("genealogyAssertions"),
      assertions: genealogyRecords.genealogyAssertions.map(head => ({ id: head.id, state: genealogyRecordData(head).state, subjects: genealogyRecordData(head).subjectPersonIds })),
      blockFound: Boolean(block),
      blockText: block?.innerText || "",
      rowCount: block?.querySelectorAll("[data-documentary-info-row]").length || 0
    };
  },
  r62AssertionSnapshot() {
    return structuredClone(genealogyRecords.genealogyAssertions);
  },
  removeR62IndependentAssertion() {
    genealogyRecords.genealogyAssertions = genealogyRecords.genealogyAssertions
      .filter(value => value.id !== "synthetic-r62-independent-assertion");
    genealogyRecords.genealogyAssertionRevisions = genealogyRecords.genealogyAssertionRevisions
      .filter(value => value.id !== "synthetic-r62-independent-revision");
    genealogyRecords.genealogyProofs = genealogyRecords.genealogyProofs
      .filter(value => value.id !== "synthetic-r62-autonomous-proof");
    const block = document.querySelector("[data-person-documentary-block]");
    if (block) block.outerHTML = personDocumentaryBlockMarkup(activePersonPageItem);
    renderPersonDocuments(activePersonPageItem.id);
  },
  removeR62SyntheticProof() {
    genealogyRecords.genealogyProofs = genealogyRecords.genealogyProofs
      .filter(value => value.id !== "synthetic-r62-residence-proof");
    if (!personPageInlineEditing && activePersonPageItem?.id === "person-page-a") refreshOpenPersonPage();
  },
  seedLegacyMarriageAttestation() {
    const family = families.find(familyItem => familyItem.id === "person-page-family");
    family.marriageAttestations = [{
      id: "legacy-marriage-attestation",
      date: null,
      comment: "Acte de mariage partagé",
      documentIds: ["person-page-document"],
      sourceIds: [],
      proofIds: []
    }];
    families = families.map(familyItem => familyItem.id === family.id ? family : familyItem);
    renderPersonPage(activePersonPageItem, null, true);
  },
  documentExists(id) { return documents.some(documentItem => documentItem.id === id); },
  rerenderJourney() { renderJourneySection(); },
  setEvidenceRole(role) {
    currentUserProfile = { role, displayName: "Testeur" };
    syncProofEntryPoints();
    renderPersonDocuments("person-page-a");
  },
  setConclusionStatus(status) {
    const conclusion = genealogyRecords.factConclusions.find(item => item.id === "person-page-conclusion");
    conclusion.data.revision.status = status;
    renderPersonDocuments("person-page-a");
  },
  tryDirectRevision() {
    openGenealogyContribution({ official: true, reviseItem: { kind: "proof", record: { id: "person-page-proof" }, data: {} } });
    return document.getElementById("genealogyContributionDialog").open;
  },
  addJourneyLayoutFixtures() {
    const item = people.find(value => value.id === "person-page-a");
    const residences = item.residences || [];
    item.residences = [...residences, { id: "long-title-residence", place: "Metz-sur-l'Esch-sur-Alzette-la-Grande", region: "", country: "", dateInfo: { type: "between", from: 1925, to: 1931 }, attestations: [{ id: "long-title-att-1", comment: "Premier justificatif", documentIds: ["person-page-document"] }, { id: "long-title-att-2", comment: "Second justificatif", documentIds: ["person-page-document"] }] }];
    const lifeEvents = item.lifeEvents || [];
    item.lifeEvents = [...lifeEvents, { id: "static-detail-event", kind: "studies", label: "Études" }];
    people = people.map(value => value.id === item.id ? item : value);
    renderJourneySection();
  },
  menuDiag() {
    return {
      treeCatalogState,
      role: currentUserProfile?.role || null,
      isAdminUser: isAdminUser(),
      membership: getPersonTreeMembership(activePersonPageItem || {}),
      sources: ["printPersonBtn", "viewBranchBtn", "changePersonTreeBtn", "removePersonFromTreeBtn", "deleteBtn"].map(id => ({ id, hidden: $(id)?.hidden })),
      menuActions: [...$("personPageActionsMenu").querySelectorAll("[data-person-page-action]")].map(node => node.dataset.personPageAction)
    };
  },
  state() {
    return {
      pageVisible: !$('personDetailView').hidden,
      directoryVisible: !$('directoryView').hidden,
      treeVisible: !$('appMain').hidden,
      documentVisible: !$('documentDetailView').hidden,
      title: $('personPageTitle').textContent,
      section: personPageActiveSection,
      returnKind: documentPageReturnContext?.kind || "",
      returnSection: documentPageReturnContext?.section || "",
      updateCount: (window.__personPageUpdates || []).length,
      noTechnicalJson: !$('personPageContent').querySelector("pre, code.json")
    };
  }
};
window.__personPageUpdates = [];
/* Le callback d'authentification sans utilisateur (app.js) remet le profil à
   null : le scénario attend cet état stable avant de grainer son profil. */
window.__authNullAt = 0;
const originalRefreshSignupAvailability = refreshSignupAvailability;
refreshSignupAvailability = (...args) => {
  window.__authNullAt = Date.now();
  return originalRefreshSignupAvailability(...args);
};
`;

/* Le callback d'authentification sans utilisateur de l'application remet le
   profil courant à null. Le harnais graine un profil administrateur : attendre
   que cet état initial soit stable avant le seed évite que le profil du
   scénario soit écrasé avant le premier rendu de la fiche Personne. */
async function seedAfterAuthSettles(page) {
  await page.waitForFunction(() => window.__authNullAt > 0, undefined, { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => window.__personPageTest.seed());
}

/* GF12 : une géométrie n'est mesurée qu'une fois le redimensionnement
   réellement appliqué — mesurer juste après `setViewportSize` comparait parfois
   deux viewports différents et produisait un écart d'un pixel. */
async function resizeSettled(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  const settled = await page.waitForFunction(
    ([w, h]) => Math.abs(window.innerWidth - w) <= 1 && Math.abs(window.innerHeight - h) <= 1,
    [width, height], { timeout: 3000 }
  ).then(() => true).catch(() => false);
  if (!settled) throw new Error(`viewport non stabilisé à ${width}×${height}`);
}

async function readAttestationFieldPaint(page) {
  return page.evaluate(() => {
    const paint = selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return {
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        borderStyle: style.borderTopStyle,
        borderWidth: style.borderTopWidth,
        radius: style.borderTopLeftRadius
      };
    };
    return {
      comment: paint("#personAttestationDialog #journeyAttComment"),
      birthYear: paint("#birthYear"),
      deathPlace: paint("#deathPlace")
    };
  });
}

/* Les deux accès documentaires restent visibles pendant tout le parcours. */
async function openAttestationDocumentPicker(page) {
  await expandCollectedSections(page);
  assert.equal(await page.locator("#personAttestationDialog .attestation-doc-panels").count(), 1,
    "raccourci et bibliothèque restent visibles simultanément");
}
const persistentSnapshot = ({ localCollectionDraftKeys, ...snapshot }) => snapshot;

test("PREPROD-02 : une réponse perdue ne confirme pas le brouillon Personne modifié", async () => {
  const browser = await chromium.launch({ headless: true });
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const calls = [];
  const committed = new Map();
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization, x-firebase-appcheck"
  };
  await context.route("**/*", async route => {
    const request = route.request();
    const url = request.url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const { payload } = request.postDataJSON().data;
      calls.push(payload);
      if (calls.length === 1) {
        committed.set(payload.eventId, payload.changes.lifeEvents);
        return route.fulfill({ status: 503, headers, json: {
          error: { status: "UNAVAILABLE", message: "Réponse perdue (simulation)" }
        } });
      }
      if (payload.confirmOnly) return route.fulfill({ headers, json: { result: { idempotent: true } } });
      committed.set(payload.eventId, payload.changes.lifeEvents);
      return route.fulfill({ headers, json: { result: { eventId: payload.eventId } } });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: `${await response.text()}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {}) : route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const editor = page.locator("#personPageEditHost");
  const save = page.locator("#savePersonBtn");
  const addEvent = async label => {
    await page.locator('#personPageDetailedJourney [data-journey-add="event"]').click();
    await page.selectOption("#journeyEventKind", "census");
    await page.fill("#journeyLabel", label);
    await page.locator('[data-journey-save="event"]').click();
    await page.locator("#personJourneyEntryDialog").waitFor({ state: "hidden" });
  };
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__personPageTest === "object");
    await seedAfterAuthSettles(page);
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.locator("#personPageEditBtn").click();
    await addEvent("Première saisie");
    await save.click();
    await page.getByText("Impossible de confirmer la commande Personne précédente.", { exact: false }).waitFor();
    await save.waitFor({ state: "visible" });
    await addEvent("Dernière saisie");
    await save.click();
    await page.getByText("Le premier envoi est confirmé.", { exact: false }).waitFor();
    assert.equal(await editor.isVisible(), true);
    assert.match(await editor.innerText(), /Dernière saisie/);
    assert.equal(await page.getByText("Fiche Personne enregistrée.", { exact: true }).count(), 0);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { ...calls[0], confirmOnly: true });
    assert.equal(committed.size, 1, "la vérification seule ne crée aucune seconde commande");

    await save.click();
    await page.getByText("Fiche Personne enregistrée.", { exact: true }).waitFor();
    assert.equal(await editor.isVisible(), false);
    assert.equal(calls.length, 3);
    assert.notEqual(calls[2].eventId, calls[0].eventId);
    assert.deepEqual(calls[2].expected.lifeEvents.value, committed.get(calls[0].eventId));
    assert.deepEqual(committed.get(calls[2].eventId).map(event => event.label), ["Première saisie", "Dernière saisie"]);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("la page Personne consulte les données, réutilise la modale et restaure le parcours Document", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: { ok: true } }) });
    }
    if (url.startsWith("https://family-tree-geonames.giovannoni-f.workers.dev/")) {
      const query = new URL(url).searchParams.get("q")?.toLocaleLowerCase("fr-FR") || "";
      const geoname = query.startsWith("var")
        ? { name: "Varese", adminName2: "Province de Varese", adminName1: "Lombardie", countryName: "Italie", countryCode: "IT", geonameId: 3164699 }
        : { name: "Orino", adminName2: "Varese", adminName1: "Lombardia", countryName: "Italie", countryCode: "IT", geonameId: 3171874 };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ geonames: [geoname] })
      });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      source = source.replace('payload => callGenealogyBusiness(payload)', 'payload => { window.__businessCommandWrites = (window.__businessCommandWrites || 0) + 1; return callGenealogyBusiness(payload); }');
      const update = 'await updateDoc(doc(db, "people", id), data);';
      assert.ok(source.includes(update), "les points de sauvegarde people passent par le hook du harnais");
      source = source.split(update).join("await window.__personPageTest.update(id, data);");
      const identitySave = "await persistPersonPageIdentity(id, data, session.basePerson);";
      assert.ok(source.includes(identitySave), "la sauvegarde transactionnelle de l’identité passe par le hook du harnais");
      source = source.replace(identitySave, "await window.__personPageTest.updatePersonIdentity(id, data);");
      const proofCreate = "await genealogyStore.createOfficial({";
      assert.ok(source.includes(proofCreate), "la création des preuves préparées passe par le hook du harnais");
      source = source.split(proofCreate).join("await window.__personPageTest.createOfficial({");
      const proofActor = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(proofActor), "l’identité d’auteur des preuves préparées est contrôlée par le harnais");
      source = source.split(proofActor).join('const actorUid = "person-page-test-admin";');
      const proofRevision = "await genealogyStore.reviseOfficial({";
      assert.ok(source.includes(proofRevision), "la révision des preuves préparées passe par le hook du harnais");
      source = source.split(proofRevision).join("await window.__personPageTest.reviseOfficial({");
      for (const [needle, replacement] of [
        ["await documentPersonMentionStore.create({", "await window.__personPageTest.createMention({"],
        ["await documentPersonMentionStore.revise({", "await window.__personPageTest.reviseMention({"],
        ["await documentPersonMentionStore.retract({", "await window.__personPageTest.retractMention({"]
      ]) {
        assert.ok(source.includes(needle), `le parcours R04 passe par le store de test : ${needle}`);
        source = source.split(needle).join(replacement);
      }
      const familyUpdate = 'await withButtonPending(submitButton, () => updateDoc(doc(db, "families", familyId), data));';
      assert.ok(source.includes(familyUpdate), "la sauvegarde des détails de relation reste testable via le harnais");
      source = source.split(familyUpdate).join('await withButtonPending(submitButton, () => window.__personPageTest.updateFamilyDetails(familyId, data));');
      const lifeEventUpdates = [
        ['await updateDoc(doc(db, "people", target.id), { [field]: next });', 'await window.__personPageTest.updateLifeEventAttestations(target.kind, next);'],
        ['await updateDoc(doc(db, "families", target.id), { marriageAttestations: next, updatedAt: serverTimestamp() });', 'await window.__personPageTest.updateLifeEventAttestations("marriage", next);']
      ];
      for (const [hookSource, hookTarget] of lifeEventUpdates) {
        assert.ok(source.includes(hookSource), `point d’écriture lot 2C-4 présent : ${hookSource}`);
        source = source.split(hookSource).join(hookTarget);
      }
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const errors = [];
  const consoleErrors = [];
  const dialogMessages = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("dialog", async dialog => {
    dialogMessages.push(await dialog.message());
    await dialog.accept();
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__personPageTest === "object");
    await seedAfterAuthSettles(page);
    const r89ProfessionMarkup = await page.evaluate(() => window.__personPageTest.renderSyntheticJourneyEntry(
      "profession", { id: "mission-r89-profession", label: "Notaire" }, true
    ));
    assert.match(r89ProfessionMarkup, /<details\b/,
      "R89 : une profession sans détail officiel se déplie si un justificatif est accessible");
    assert.match(r89ProfessionMarkup, /data-view-proof="mission-r89-profession"/,
      "R89 : le dépliage donne accès au justificatif exact");
    const r89EventMarkup = await page.evaluate(() => window.__personPageTest.renderSyntheticJourneyEntry(
      "event", { id: "mission-r89-event", kind: "baptism" }, true
    ));
    assert.match(r89EventMarkup, /<details\b/,
      "R89 : un événement sans lieu se déplie si un justificatif est accessible");
    const r90ProfessionMarkup = await page.evaluate(() => window.__personPageTest.renderSyntheticJourneyEntry(
      "profession", {
        id: "mission-r90-profession", label: "Cartographe", place: "Orino",
        region: "Province de Varese, Lombardie", country: "Italie", countryCode: "IT"
      }
    ));
    assert.match(r90ProfessionMarkup, /Orino, Lombardie \(ITA\)/,
      "R90 : la profession reprend le format géographique compact");
    assert.doesNotMatch(r90ProfessionMarkup, /Région et pays/,
      "R90 : la rubrique géographique séparée ne réapparaît pas");
    const r88ProofAccess = await page.evaluate(() => window.__personPageTest.renderSyntheticProofAccesses());
    assert.equal((r88ProofAccess.match(/data-view-proof=/g) || []).length, 2,
      "R88 : deux justificatifs proches restent deux accès distincts");
    assert.match(r88ProofAccess, /Acte/);
    assert.match(r88ProofAccess, /Profession \/ activité : Notaire/);
    assert.match(r88ProofAccess, /Page 12/);
    assert.match(r88ProofAccess, /Page 13/);
    await page.waitForFunction(() => {
      const entry = document.querySelector('#directoryList [data-directory-person="person-page-a"]');
      return Boolean(entry) && entry.getBoundingClientRect().height > 0;
    });
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    await page.evaluate(() => window.__personPageTest.seedR71DeathProofs());
    const r71Linked = await page.evaluate(() => window.__personPageTest.r71DeathState());
    assert.equal(r71Linked.count, 2, `R71 : deux justificatifs distincts rattachés au même décès donnent deux attestations (${JSON.stringify(r71Linked)})`);
    assert.deepEqual(r71Linked.accessibleProofIds, ["r71-context-death-proof", "r71-research-death-proof"],
      "R71 : les deux justificatifs exacts restent accessibles depuis le fait Décès");
    await page.evaluate(() => window.__personPageTest.r71SaveSnapshot());
    const r71AutonomousOnly = await page.evaluate(() => {
      window.__personPageTest.seedR71DeathProofs(false);
      return window.__personPageTest.r71DeathState();
    });
    assert.equal(r71AutonomousOnly.count, 1, "R71 : le justificatif autonome reste hors du compteur du décès");
    assert.deepEqual(r71AutonomousOnly.accessibleProofIds, ["r71-context-death-proof"],
      "R71 : le justificatif autonome n’est pas résolu comme justificatif du fait");
    await page.evaluate(() => window.__personPageTest.renderResearch());
    assert.equal(await page.locator('#genealogyResults [data-genealogy-tile-id="r71-autonomous-proof"]').count(), 1,
      `R71 : le justificatif autonome reste accessible dans Recherches, hors du fait Décès (${JSON.stringify(await page.evaluate(() => window.__personPageTest.r71ResearchState()))})`);
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-a"));
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const r71Reloaded = await page.evaluate(() => window.__personPageTest.r71ReloadSnapshot());
    assert.equal(r71Reloaded.count, 2, "R71 : la résolution reste identique après relecture du snapshot synthétique");
    assert.deepEqual(r71Reloaded.accessibleProofIds, ["r71-context-death-proof", "r71-research-death-proof"],
      "R71 : aucune preuve n’est perdue ni comptée deux fois après relecture");
    await page.evaluate(() => window.__personPageTest.r71ClearSynthetic());
    assert.equal((await page.locator("#personPageTitle").textContent()).trim(), "Ada Maria Rossi");
    assert.match(await page.locator("#personPageContent").innerText(), /Nom d’usage[\s\S]*Bianchi/i);
    assert.match(await page.locator("#personPageContent").innerText(), /Parents|Partenaires et unions|Enfants/);
    assert.match(await page.locator("#personPageContent").innerText(), /Acte de naissance d’Ada/);
    assert.match(await page.locator("#personPageContent").innerText(), /Établie/);
    assert.equal(await page.locator("#personPageContent pre").count(), 0, "aucun JSON technique dans la page Personne");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator('#personDocumentsList .person-document-mention-manage-button').count(), 0,
      "R74 : l’action redondante sous les cartes Document n’est plus rendue");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__personPageTest.renderDocumentDetails("person-page-document"));
    assert.match(await page.locator("#viewerDocumentDetailsContent").innerText(), /Autres personnes mentionnées/,
      "R04/R74 : la fiche Document conserve sa section de mentions indépendantes");
    assert.equal(await page.locator("#personPageResearch [data-person-research-collect]").count(), 0,
      "T01 — aucune action d’ajout en consultation");
    assert.ok(await page.locator("#personPageResearch [data-view-proof]").count() > 0,
      "T02 — les justificatifs existants restent consultables");
    await page.locator("#personPageResearch [data-view-proof]").first().click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.setViewportSize({ width: 1280, height: 900 });
    const earlyFamilyCounters = await page.evaluate(() => {
      const groups = [...document.querySelectorAll("#personPageFamily .relation-group")];
      const textOf = title => groups.find(group => group.querySelector("h4")?.textContent === title)?.innerText || "";
      return { parents: textOf("Parents"), partners: textOf("Partenaires et unions"), children: textOf("Enfants") };
    });
    assert.match(earlyFamilyCounters.children, /2 justificatifs/, "compteur de naissance de l’enfant dans Famille");
    assert.match(earlyFamilyCounters.partners, /0 justificatif/, "compteur zéro visible avant l’attestation de mariage");
    assert.doesNotMatch(earlyFamilyCounters.parents, /attestation/, "aucun compteur d’attestation dans Parents");
    const desktopJourneyPresentation = await page.evaluate(() => {
      const journey = document.getElementById("personPageDetailedJourney");
      const family = document.getElementById("personPageFamily");
      const identityLabel = document.querySelector("#personPageIdentity .person-detail-identity-grid .source-detail-fact strong");
      const journeyLabel = journey.querySelector(".life-journey-column-head .source-detail-fact strong");
      const box = getComputedStyle(journey);
      const icon = journey.querySelector(".life-journey-category-icon");
      const columnLefts = [...journey.querySelectorAll(".life-journey-column")].map(column => Math.round(column.getBoundingClientRect().left));
      const columns = [...journey.querySelectorAll(".life-journey-column")];
      return {
        columnLefts,
        columnCount: columns.length,
        borders: columns.map(column => getComputedStyle(column).borderLeftWidth),
        flexDirection: getComputedStyle(journey.querySelector(".life-journey-column-head")).flexDirection,
        headingTransform: getComputedStyle(journeyLabel).textTransform,
        headingSize: getComputedStyle(journeyLabel).fontSize,
        identityHeadingSize: getComputedStyle(identityLabel).fontSize,
        headingColor: getComputedStyle(journeyLabel).color,
        identityHeadingColor: getComputedStyle(identityLabel).color,
        iconSize: Math.round(icon.getBoundingClientRect().width),
        iconColor: getComputedStyle(icon).color,
        panel: { border: box.borderTopWidth, background: box.backgroundColor, radius: box.borderTopLeftRadius, padding: box.paddingTop },
        familyPanel: (() => { const style = getComputedStyle(family); return { border: style.borderTopWidth, background: style.backgroundColor, radius: style.borderTopLeftRadius, padding: style.paddingTop }; })(),
        iconNames: [...journey.querySelectorAll(".life-journey-category-icon use")].map(use => use.getAttribute("href"))
      };
    });
    assert.equal(desktopJourneyPresentation.columnCount, 3, "trois colonnes sur desktop");
    assert.ok(desktopJourneyPresentation.columnLefts[2] > desktopJourneyPresentation.columnLefts[1] && desktopJourneyPresentation.columnLefts[1] > desktopJourneyPresentation.columnLefts[0], "colonnes horizontales distinctes sur desktop");
    assert.deepEqual(desktopJourneyPresentation.borders, ["0px", "1px", "1px"], "séparateurs verticaux fins entre les colonnes");
    assert.equal(desktopJourneyPresentation.flexDirection, "row", "titres et CTA alignés sur la même ligne en desktop large");
    assert.equal(desktopJourneyPresentation.headingTransform, "uppercase", "libellés des catégories en capitales comme Identité");
    assert.equal(desktopJourneyPresentation.headingSize, desktopJourneyPresentation.identityHeadingSize, "taille des libellés harmonisée avec Identité");
    assert.equal(desktopJourneyPresentation.headingColor, desktopJourneyPresentation.identityHeadingColor, "couleur des libellés harmonisée avec Identité");
    assert.equal(desktopJourneyPresentation.iconSize, 18, "pictogrammes discrets de 18 px");
    assert.equal(desktopJourneyPresentation.iconColor, desktopJourneyPresentation.headingColor, "pictogrammes alignés sur la couleur des libellés");
    assert.deepEqual(desktopJourneyPresentation.panel, desktopJourneyPresentation.familyPanel, "conteneur identique à Famille en consultation desktop");
    assert.deepEqual(desktopJourneyPresentation.iconNames, ["#icon-home", "#icon-procedures", "#icon-calendar"]);

    await page.locator('[data-person-page-section="family"]').click();
    await page.locator('[data-open-person-page="person-page-b"]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Carlo"));
    assert.equal(await page.locator("#personPageBackBtn").getAttribute("aria-label"), "Retour à la personne");
    assert.equal(await page.locator("#personPageEssentials .person-detail-status").count(), 0, "aucun badge Décédé sans date ni lieu de décès");
    await page.setViewportSize({ width: 390, height: 844 });
    const missingDeath = await page.locator("#personPageEssentials .person-detail-dates-copy").allTextContents();
    assert.equal(missingDeath[1].trim(), "Non renseigné", "date et lieu absents sans séparateur orphelin");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Ada"));
    assert.equal((await page.evaluate(() => window.__personPageTest.state())).section, "family", "retour au membre précédent et à Famille");
    const adaStatus = await page.evaluate(() => {
      const badge = document.querySelector("#personPageEssentials .person-detail-status");
      const branch = document.querySelector("#personPageEssentials .person-detail-branch");
      const wrapper = document.querySelector("#personPageEssentials .person-detail-badges");
      const wrapperBox = wrapper.getBoundingClientRect();
      const styles = element => {
        const style = getComputedStyle(element);
        return { size: style.fontSize, weight: style.fontWeight, family: style.fontFamily, height: Math.round(element.getBoundingClientRect().height), padding: style.paddingLeft };
      };
      return {
        text: badge?.textContent.trim(),
        display: badge ? getComputedStyle(badge).display : "absent",
        sameLine: !!branch && Math.abs(branch.getBoundingClientRect().top - badge.getBoundingClientRect().top) <= 2,
        wrapperDisplay: wrapper ? getComputedStyle(wrapper).display : "absent",
        wrapperWidth: wrapperBox.width,
        branchStyle: styles(branch),
        statusStyle: styles(badge)
      };
    });
    assert.equal(adaStatus.text, "Décédé", "badge Décédé affiché lorsque le décès est établi");
    assert.ok(["flex", "inline-flex"].includes(adaStatus.display), `badge Décédé visible sur desktop (${adaStatus.display})`);
    assert.equal(adaStatus.sameLine, true, "Décédé aligné sur la même ligne que le badge de l'arbre");
    assert.equal(adaStatus.wrapperDisplay, "flex", "les badges sont regroupés sur une ligne dédiée en desktop");
    assert.equal(adaStatus.branchStyle.size, "13px", "badge de l'arbre à 13px");
    assert.equal(adaStatus.statusStyle.size, "13px", "badge Décédé à la même taille que le badge de l'arbre");
    assert.equal(adaStatus.statusStyle.weight, "600", "badge Décédé en graisse 600");
    assert.equal(adaStatus.statusStyle.weight, adaStatus.branchStyle.weight, "mêmes graisses pour les deux badges");
    assert.equal(adaStatus.statusStyle.family, adaStatus.branchStyle.family, "même famille typographique");
    assert.ok(Math.abs(adaStatus.statusStyle.height - adaStatus.branchStyle.height) <= 1, `mêmes hauteurs (${adaStatus.branchStyle.height}px / ${adaStatus.statusStyle.height}px)`);
    assert.equal(adaStatus.statusStyle.padding, adaStatus.branchStyle.padding, "mêmes padding latéraux");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personDialog").evaluate(dialog => dialog.open), false, "l’édition reste sur la page, sans ouvrir la modale");
    const inlineDesktop = await page.evaluate(() => {
      const panel = document.getElementById("personIdentityPanel");
      const timeline = document.getElementById("personLifeTimeline");
      const editor = document.getElementById("personPageEditHost");
      const documentCards = [...document.querySelectorAll("#personDocumentsPanel > .person-page-inline-card")];
      const relationAction = document.getElementById("toggleRelationBuilderBtn");
      const relationActionStyle = getComputedStyle(relationAction);
      const rect = element => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.bottom, height: box.height }; };
      return {
        panelDisplay: getComputedStyle(panel).display,
        panelWidth: panel.getBoundingClientRect().width,
        editorWidth: editor.getBoundingClientRect().width,
        nameVariantAddDisplay: getComputedStyle(document.querySelector("#personNameVariantsSection .person-name-variants-add")).display,
        nativeDateVisualWrappers: document.querySelectorAll("#personForm [data-person-date-control]").length,
        timelineHidden: timeline.hidden,
        documentCards: documentCards.length,
        documentCardTitles: documentCards.map(card => card.querySelector("h3")?.textContent.trim()),
        documentCardStyles: documentCards.map(card => ({ background: getComputedStyle(card).backgroundColor, border: getComputedStyle(card).borderTopWidth, radius: getComputedStyle(card).borderTopLeftRadius })),
        documentCardRects: documentCards.map(rect),
        documentActions: [document.getElementById("linkDocumentBtn").innerText.trim(), document.getElementById("proofEntryPointLabel").innerText.trim()],
        documentActionAria: [document.getElementById("linkDocumentBtn").getAttribute("aria-label"), document.getElementById("genealogyProposeProofForPersonBtn").getAttribute("aria-label")],
        documentActionHeaders: [document.getElementById("linkDocumentBtn"), document.getElementById("genealogyProposeProofForPersonBtn")].map(button => button.parentElement.classList.contains("person-page-inline-section-header")),
        relationHeaderAction: relationAction.parentElement.classList.contains("person-page-inline-section-header"),
        relationActionPrimary: relationAction.classList.contains("primary"),
        relationActionStyle: (() => { const s = getComputedStyle(relationAction); return { border: s.borderTopColor, background: s.backgroundColor, color: s.color, height: Math.round(relationAction.getBoundingClientRect().height), width: Math.round(relationAction.getBoundingClientRect().width) }; })(),
        membership: (() => {
          const label = document.getElementById("personTreeMembershipLabel");
          const title = label.querySelector(".person-tree-membership-title");
          const value = label.querySelector(".person-tree-membership-copy strong");
          const icon = label.querySelector(":scope > .ui-icon");
          const valueStyle = getComputedStyle(value);
          return {
            hidden: label.hidden,
            gridColumn: getComputedStyle(label).gridColumnStart,
            display: getComputedStyle(label).display,
            iconDisplay: icon ? getComputedStyle(icon).display : "absent",
            labelAboveValue: title.getBoundingClientRect().bottom <= value.getBoundingClientRect().top + 1,
            labelText: title.textContent.trim(),
            valueText: value.textContent.trim(),
            valueBorder: valueStyle.borderTopWidth,
            valueRadius: valueStyle.borderTopLeftRadius,
            valueHeight: Math.round(value.getBoundingClientRect().height),
            valueSize: valueStyle.fontSize,
            labelSize: getComputedStyle(title).fontSize,
            labelWeight: getComputedStyle(title).fontWeight
          };
        })(),
        editCards: (() => {
          const pdf = document.querySelector("#personDocumentsList .person-doc-card--pdf");
          const noThumb = document.querySelector("#personDocumentsList .person-doc-card.is-no-thumbnail");
          const edit = pdf?.querySelector(".person-doc-edit");
          const editStyle = edit ? getComputedStyle(edit) : null;
          return {
            count: document.querySelectorAll("#personDocumentsList .person-doc-card").length,
            pdfHeight: pdf ? Math.round(pdf.getBoundingClientRect().height) : null,
            thumbHeight: noThumb ? Math.round(noThumb.querySelector(".person-doc-thumb").getBoundingClientRect().height) : null,
            formatDisplay: pdf ? getComputedStyle(pdf.querySelector(".person-detail-document-format-visual")).display : "absent",
            editAria: edit ? edit.getAttribute("aria-label") : null,
            editTitle: edit ? edit.title : null,
            editPosition: editStyle ? editStyle.position : null,
            editInsideCard: edit ? pdf.contains(edit) : false
          };
        })(),
        footer: (() => {
          const footer = document.querySelector("#personPageEditHost .person-actions");
          const boxes = [...footer.querySelectorAll(".right .btn:not([hidden])")].map(button => ({ button: button.textContent.trim(), box: button.getBoundingClientRect() }));
        const footerBox = footer.getBoundingClientRect();
        const heroBox = document.querySelector(".person-detail-hero").getBoundingClientRect();
        return {
            buttons: boxes.map(entry => entry.button),
            gap: boxes.length > 1 ? Math.round(boxes[1].box.left - boxes[0].box.right) : null,
            aligned: boxes.length > 1 ? Math.abs(boxes[0].box.top - boxes[1].box.top) <= 1 && Math.abs(boxes[0].box.bottom - boxes[1].box.bottom) <= 1 : false,
            heights: boxes.map(entry => Math.round(entry.box.height)),
            rightInset: Math.round(footerBox.right - Math.max(...boxes.map(entry => entry.box.right))),
            left: Math.round(footerBox.left), right: Math.round(footerBox.right),
            heroLeft: Math.round(heroBox.left), heroRight: Math.round(heroBox.right)
          };
        })(),
        badges: (() => {
          const branch = document.querySelector("#personPageEssentials .person-detail-branch");
          const status = document.querySelector("#personPageEssentials .person-detail-status");
          const style = getComputedStyle(status);
          return { branchSize: getComputedStyle(branch).fontSize, statusSize: style.fontSize, statusWeight: style.fontWeight };
        })(),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        stickyActions: getComputedStyle(document.querySelector("#personPageEditHost .person-actions")).position
      };
    });
    assert.equal(inlineDesktop.panelDisplay, "block", "édition inline desktop : carte Identité pleine largeur");
    assert.ok(inlineDesktop.panelWidth >= inlineDesktop.editorWidth - 64, "carte Identité occupe toute la largeur utile");
    assert.equal(inlineDesktop.nameVariantAddDisplay, "flex", "disposition desktop des variantes inchangée");
    assert.equal(inlineDesktop.nativeDateVisualWrappers, 0, "aucun calque Date ajouté sur desktop");
    assert.equal(inlineDesktop.timelineHidden, true, "timeline masquée pendant la modification");
    assert.equal(inlineDesktop.documentCards, 2, "Documents associés et Recherches forment deux cartes distinctes");
    assert.deepEqual(inlineDesktop.documentCardTitles, ["Documents associés", "Recherches"]);
    assert.equal(inlineDesktop.documentCardStyles[0].background, inlineDesktop.documentCardStyles[1].background, "cartes Documents/Recherches sur fond identique");
    assert.equal(inlineDesktop.documentCardStyles[0].border, inlineDesktop.documentCardStyles[1].border, "cartes Documents/Recherches avec bordures identiques");
    assert.equal(inlineDesktop.documentCardStyles[0].radius, inlineDesktop.documentCardStyles[1].radius, "cartes Documents/Recherches avec arrondis identiques");
    assert.ok(inlineDesktop.documentCardRects[1].top - inlineDesktop.documentCardRects[0].bottom >= 12, "espace vertical entre les cartes Documents et Recherches");
    assert.deepEqual(inlineDesktop.documentActions, ["Ajouter", "Ajouter"], "CTA desktop concis et contextualisés par leur section");
    assert.deepEqual(inlineDesktop.documentActionAria, ["Ajouter un document", "Ajouter une collecte documentaire"], "noms accessibles explicites conservés pour les CTA desktop");
    assert.deepEqual(inlineDesktop.documentActionHeaders, [true, true], "actions d'ajout en haut de chaque carte");
    assert.equal(inlineDesktop.relationHeaderAction, true, "Ajouter un lien familial aligné sur le titre Famille");
    assert.equal(inlineDesktop.relationActionPrimary, false, "Ajouter un lien familial reste une action secondaire");
    assert.equal(inlineDesktop.relationActionStyle.background, "rgb(255, 253, 248)", "Ajouter un lien familial garde le fond secondaire desktop");
    assert.equal(inlineDesktop.relationActionStyle.border, "rgb(214, 204, 187)", "Ajouter un lien familial garde la bordure secondaire desktop");
    assert.equal(inlineDesktop.relationActionStyle.color, "rgb(40, 75, 63)", "Ajouter un lien familial garde le texte vert foncé desktop");
    assert.equal(inlineDesktop.relationActionStyle.background, "rgb(255, 253, 248)", "Ajouter un lien familial conserve le fond secondaire desktop");
    assert.equal(inlineDesktop.relationActionStyle.border, "rgb(214, 204, 187)", "Ajouter un lien familial conserve le contour secondaire desktop");
    assert.ok(inlineDesktop.overflow <= 1, `édition inline desktop sans débordement (${inlineDesktop.overflow}px)`);
    assert.equal(inlineDesktop.stickyActions, "sticky", "barre d’actions d’édition conservée");
    assert.equal(inlineDesktop.footer.left, inlineDesktop.footer.heroLeft, "footer desktop aligné sur le bord gauche du Hero");
    assert.equal(inlineDesktop.footer.right, inlineDesktop.footer.heroRight, "footer desktop aligné sur le bord droit du Hero");
    assert.equal(inlineDesktop.membership.hidden, false, "arbre d'appartenance affiché en modification");
    assert.equal(inlineDesktop.membership.gridColumn, "2", "arbre d'appartenance en colonne de droite, sous Branche familiale");
    assert.equal(inlineDesktop.membership.display, "grid", "arbre d'appartenance traité comme un champ de la grille");
    assert.equal(inlineDesktop.membership.iconDisplay, "none", "icône décorative de l'arbre masquée");
    assert.equal(inlineDesktop.membership.labelAboveValue, true, "libellé au-dessus de la valeur");
    assert.equal(inlineDesktop.membership.labelText, "Arbre d’appartenance");
    assert.match(inlineDesktop.membership.valueText, /^Arbre/, `valeur dynamique (${inlineDesktop.membership.valueText})`);
    assert.equal(inlineDesktop.membership.valueBorder, "1px", "valeur avec la bordure d'un champ");
    assert.notEqual(inlineDesktop.membership.valueRadius, "0px", "valeur avec les arrondis d'un champ");
    assert.ok(inlineDesktop.membership.valueHeight >= 40, `valeur à la hauteur d'un champ (${inlineDesktop.membership.valueHeight}px)`);
    assert.equal(inlineDesktop.membership.labelSize, "13px", "libellé à la typographie des autres champs");
    assert.equal(inlineDesktop.membership.labelWeight, "700", "libellé à la graisse des autres champs");
    assert.equal(inlineDesktop.badges.statusSize, inlineDesktop.badges.branchSize, "badges homogènes en modification");
    assert.equal(inlineDesktop.badges.statusSize, "13px", "badges à 13px en modification");
    assert.equal(inlineDesktop.badges.statusWeight, "600", "badge Décédé en graisse 600 en modification");
    assert.ok(inlineDesktop.editCards.count >= 4, `documents éditables présents (${inlineDesktop.editCards.count})`);
    assert.equal(inlineDesktop.editCards.formatDisplay, "grid", "pictogramme de format conservé en modification");
    assert.equal(inlineDesktop.editCards.editAria, "Modifier le document", "nom accessible du crayon");
    assert.equal(inlineDesktop.editCards.editTitle, "Modifier le document", "infobulle du crayon");
    assert.equal(inlineDesktop.editCards.editPosition, "absolute", "crayon hors du flux pour préserver la hauteur");
    assert.equal(inlineDesktop.editCards.editInsideCard, true, "crayon dans la carte");
    assert.deepEqual(inlineDesktop.footer.buttons, ["Annuler", "Enregistrer"], "footer dans l'ordre Annuler puis Enregistrer");
    assert.ok(inlineDesktop.footer.gap >= 8 && inlineDesktop.footer.gap <= 12, `espacement des boutons du footer (${inlineDesktop.footer.gap}px)`);
    assert.equal(inlineDesktop.footer.aligned, true, "boutons du footer alignés verticalement");
    assert.equal(inlineDesktop.footer.heights[0], inlineDesktop.footer.heights[1], "boutons du footer de même hauteur");
    assert.ok(inlineDesktop.footer.rightInset >= 16, `marge droite du footer (${inlineDesktop.footer.rightInset}px)`);
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.waitForTimeout(250);
    const footerClearance = await page.evaluate(() => {
      const footer = document.querySelector("#personPageEditHost .person-actions");
      const notes = document.getElementById("notes");
      return {
        footerTop: Math.round(footer.getBoundingClientRect().top),
        notesBottom: Math.round(notes.getBoundingClientRect().bottom),
        clear: notes.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 1
      };
    });
    assert.ok(footerClearance.clear, `le dernier champ reste lisible au-dessus du footer (notes:${footerClearance.notesBottom}, footer:${footerClearance.footerTop})`);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.locator("#personPageActions > summary").click();
    const menuCount = await page.locator("#personPageActionsMenu [data-person-page-action]").count();
    const menuDiag = menuCount === 5 ? null : await page.evaluate(() => window.__personPageTest.menuDiag());
    assert.equal(menuCount, 5, `menu ⋯ complet toujours disponible en modification${menuDiag ? ` — ${JSON.stringify(menuDiag)}` : ""}`);
    await page.locator('#personPageActionsMenu [data-person-page-action="print"]').focus();
    await page.keyboard.press("ArrowDown");
    const menuKeyboard = await page.evaluate(() => ({
      action: document.activeElement?.dataset.personPageAction,
      focusVisible: document.activeElement?.matches(":focus-visible"),
      outline: getComputedStyle(document.activeElement).outline
    }));
    assert.equal(menuKeyboard.action, "branch", "flèches clavier parcourent les actions du menu en modification");
    assert.equal(menuKeyboard.focusVisible, true, "la ligne active utilise le focus clavier visible");
    assert.match(menuKeyboard.outline, /solid 2px/, "contour de focus du menu visible");
    await page.keyboard.press("Escape");
    await page.locator("#personPageActions > summary").click();
    await page.evaluate(() => {
      window.__relationBuilderScrollCalls = 0;
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) {
        window.__relationBuilderScrollCalls++;
        window.__relationBuilderScrollBehavior = args[0]?.behavior || "auto";
        return original.apply(this, args);
      };
    });
    await page.locator("#toggleRelationBuilderBtn").click();
    await page.waitForFunction(() => !document.getElementById("relationBuilder").hidden);
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => window.__relationBuilderScrollCalls), 0, "aucun scroll automatique du lien familial sur desktop");
    await page.locator("#closeRelationBuilderBtn").click();
    await page.waitForFunction(() => document.getElementById("relationBuilder").hidden);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#toggleRelationBuilderBtn").scrollIntoViewIfNeeded();
    await page.locator("#toggleRelationBuilderBtn").click();
    await page.waitForFunction(() => !document.getElementById("relationBuilder").hidden);
    await page.waitForFunction(() => {
      const builder = document.getElementById("relationBuilder");
      const headerBottom = document.querySelector(".topbar").getBoundingClientRect().bottom;
      const top = builder.getBoundingClientRect().top;
      return top >= headerBottom + 4 && top <= headerBottom + 150;
    }, undefined, { timeout: 3000 });
    const mobileRelationScroll = await page.evaluate(() => {
      const builder = document.getElementById("relationBuilder");
      const box = builder.getBoundingClientRect();
      const header = document.querySelector(".topbar").getBoundingClientRect();
      const footer = document.querySelector("#personPageEditHost .person-actions").getBoundingClientRect();
      const select = builder.querySelector("[data-relation-add-panel=parent] select").getBoundingClientRect();
      return {
        calls: window.__relationBuilderScrollCalls,
        scrollY: window.scrollY,
        top: box.top,
        headerBottom: header.bottom,
        footerTop: footer.top,
        selectBottom: select.bottom,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.ok(mobileRelationScroll.calls > 0, "ouverture mobile défile vers le formulaire familial");
    assert.ok(mobileRelationScroll.top >= mobileRelationScroll.headerBottom + 4 && mobileRelationScroll.top <= mobileRelationScroll.headerBottom + 150, `formulaire positionné sous l’en-tête fixe avec une marge confortable : ${JSON.stringify(mobileRelationScroll)}`);
    assert.ok(mobileRelationScroll.selectBottom < mobileRelationScroll.footerTop, "premier champ visible au-dessus du footer fixe");
    assert.ok(mobileRelationScroll.pageOverflow <= 1, "ouverture du formulaire sans débordement horizontal");
    await page.locator("#closeRelationBuilderBtn").click();
    await page.waitForFunction(() => document.getElementById("relationBuilder").hidden);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => { window.__relationBuilderScrollBehavior = ""; });
    await page.locator("#toggleRelationBuilderBtn").click();
    await page.waitForFunction(() => !document.getElementById("relationBuilder").hidden);
    await page.waitForFunction(() => window.__relationBuilderScrollBehavior === "instant");
    assert.equal(await page.evaluate(() => window.__relationBuilderScrollBehavior), "instant", "défilement immédiat si Réduire les animations est activé");
    await page.locator("#closeRelationBuilderBtn").click();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator("#firstName").fill("Adélaïde");
    await page.locator("#birthYear").fill("1891");
    await page.locator("#place").fill("Palermo modifiée");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Adélaïde"));
    assert.equal(await page.evaluate(() => window.__personPageTest.state().updateCount), 1, "la sauvegarde réutilise le point d’écriture existant");
    const savedInlineData = await page.evaluate(() => window.__personPageUpdates[0]);
    assert.equal(savedInlineData.place, "Palermo modifiée", "le lieu est enregistré depuis l’édition inline");
    assert.equal(savedInlineData.birthDateInfo.year, 1891, "la date est enregistrée depuis l’édition inline");
    assert.equal(await page.locator("#personDialog").evaluate(dialog => dialog.open), false, "la modale reste fermée après l’enregistrement en ligne");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator("#firstName").fill("Brouillon abandonné");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.match(await page.locator("#personPageTitle").textContent(), /Adélaïde/, "Annuler abandonne les valeurs locales");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator("#firstName").fill("Brouillon non enregistré");
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personDetailView").hidden);

    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    assert.match(await page.locator("#personPageTitle").textContent(), /Adélaïde/, "la sortie protégée n’enregistre pas le brouillon");
    await page.locator('[data-person-page-section="documents"]').click();
    await page.locator('#personPageDocuments [data-view-document="person-page-document"]').click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, { timeout: 10000 });
    const documentState = await page.evaluate(() => window.__personPageTest.state());
    assert.equal(documentState.returnKind, "personPage");
    assert.equal(documentState.returnSection, "documents");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    assert.equal((await page.evaluate(() => window.__personPageTest.state())).section, "documents", "section d’origine restaurée après le Document");

    await page.locator('[data-person-page-section="research"]').click();
    await page.locator('#personPageContent [data-view-proof="person-page-proof"]').click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden, { timeout: 10000 });
    assert.equal(await page.locator("#proofPageBackBtn").getAttribute("aria-label"), "Retour à la personne");
    await page.locator("#proofPageContent [data-genealogy-person]").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden, { timeout: 10000 });
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    assert.equal((await page.evaluate(() => window.__personPageTest.state())).section, "research", "section Recherches restaurée après la Preuve");

    const researchConclusion = page.locator('#personPageContent [data-view-conclusion="person-page-conclusion"]');
    assert.equal(await researchConclusion.getAttribute("role"), "button", "carte conclusion de Recherches interactive");
    await researchConclusion.click();
    await page.waitForFunction(() => document.getElementById("genealogyItemDialog").open, { timeout: 10000 });
    assert.match(await page.locator("#genealogyItemSubtitle").innerText(), /Conclusion/, "clic sur la conclusion ouvre la conclusion");
    await page.locator('#genealogyItemDialog [data-close="genealogyItemDialog"]').click();
    await page.waitForFunction(() => !document.getElementById("genealogyItemDialog").open);
    await researchConclusion.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("genealogyItemDialog").open, { timeout: 10000 });
    await page.locator('#genealogyItemDialog [data-close="genealogyItemDialog"]').click();
    await page.waitForFunction(() => !document.getElementById("genealogyItemDialog").open);

    await page.evaluate(() => window.__personPageTest.openEvidenceModal());
    await page.waitForFunction(() => document.getElementById("personDialog").open);
    const evidenceText = await page.locator("#personGenealogyEvidenceList").innerText();
    assert.match(evidenceText, /Conclusion · Établie/, "la modale Personne affiche le statut réel de la conclusion");
    assert.doesNotMatch(evidenceText, /à examiner/, "plus de statut par défaut « à examiner » pour les conclusions");
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-view-proof]').count(), 1, "la preuve conserve data-view-proof");
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-view-conclusion]').count(), 1, "la conclusion porte data-view-conclusion");
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-edit-genealogy-proof]').count(), 1, "administrateur : Réviser visible sur la preuve");
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-edit-genealogy-conclusion]').count(), 1, "administrateur : Réviser visible sur la conclusion");
    for (const [status, label] of [
      ["undetermined", "Indéterminée"], ["provisional", "Provisoire"], ["established", "Établie"],
      ["disputed", "Contestée"], ["reexamination_required", "À réexaminer"]
    ]) {
      await page.evaluate(statusValue => window.__personPageTest.setConclusionStatus(statusValue), status);
      assert.match(await page.locator("#personGenealogyEvidenceList").innerText(), new RegExp(`Conclusion · ${label}`), `statut ${status} restitué`);
    }
    await page.evaluate(() => window.__personPageTest.setConclusionStatus("established"));
    await page.locator('#personGenealogyEvidenceList [data-view-conclusion="person-page-conclusion"]').click();
    await page.waitForFunction(() => document.getElementById("genealogyItemDialog").open, { timeout: 10000 });
    await page.locator('#genealogyItemDialog [data-close="genealogyItemDialog"]').click();
    await page.waitForFunction(() => !document.getElementById("genealogyItemDialog").open);
    await page.evaluate(() => window.__personPageTest.setEvidenceRole("member"));
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-edit-genealogy-proof]').count(), 0, "membre : Réviser masqué sur la preuve");
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-edit-genealogy-conclusion]').count(), 0, "membre : Réviser masqué sur la conclusion");
    const directRevisionBlocked = await page.evaluate(() => window.__personPageTest.tryDirectRevision());
    assert.equal(directRevisionBlocked, false, "la garde officielle refuse toujours un appel direct de révision en membre");
    await page.evaluate(() => window.__personPageTest.setEvidenceRole("admin"));
    assert.equal(await page.locator('#personGenealogyEvidenceList [data-edit-genealogy-proof]').count(), 1, "retour au rôle administrateur");
    await page.locator('#personDialog [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("personDialog").open);
    assert.equal((await page.evaluate(() => window.__personPageTest.state())).section, "research", "la fiche Personne reste en place après la modale");

    /* 2C-2 : variantes orthographiques. */
    assert.doesNotMatch(await page.locator("#personPageContent").innerText(), /Variantes orthographiques/, "aucun bloc de variantes sans donnée");

    /* Création : section disponible, annulation sans enregistrement. */
    await page.evaluate(() => window.__personPageTest.openCreatePerson());
    await page.waitForFunction(() => document.getElementById("personDialog").open);
    await page.waitForTimeout(60);
    assert.ok(await page.locator("#personNameVariantsSection").isVisible(), "section variantes présente en création");
    assert.equal(await page.locator("#personNameVariantsList li").count(), 0, "liste vide en création");
    assert.equal(await page.locator("#nameVariantKind").inputValue(), "", "aucun type présélectionné en création");
    assert.equal(await page.locator("#nameVariantValue").isDisabled(), true, "Variante désactivée tant qu'aucun type n'est choisi");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), true, "Ajouter désactivé tant qu'aucun type n'est choisi");
    await page.selectOption("#nameVariantKind", "given");
    assert.equal(await page.locator("#nameVariantValue").isDisabled(), false, "Variante activée après choix du type");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), true, "Ajouter reste désactivé tant que Variante est vide");
    await page.fill("#nameVariantValue", "VarianteAnnulee");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), false, "Ajouter activé dès que les données sont renseignées");
    await page.click("#addNameVariantBtn");
    assert.equal(await page.locator("#personNameVariantsList li").count(), 1, "ajout immédiat en mémoire");
    assert.equal(await page.locator("#nameVariantKind").inputValue(), "", "type réinitialisé après ajout");
    assert.equal(await page.locator("#nameVariantValue").inputValue(), "", "variante vidée après ajout");
    assert.equal(await page.locator("#nameVariantValue").isDisabled(), true, "Variante désactivée après ajout");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), true, "Ajouter désactivé après ajout");
    await page.locator('#personDialog [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("personDialog").open);

    /* Édition : validations du formulaire. */
    await page.evaluate(() => window.__personPageTest.openEvidenceModal("identity"));
    await page.waitForFunction(() => document.getElementById("personDialog").open);
    await page.waitForTimeout(60);
    assert.equal(await page.locator("#personNameVariantsList li").count(), 0, "aucune variante préexistante");

    const currentFirstName = await page.inputValue("#firstName");
    assert.equal(await page.locator("#nameVariantKind").inputValue(), "", "aucun type présélectionné à l'ouverture");
    assert.equal(await page.locator("#nameVariantValue").isDisabled(), true, "Variante désactivée à l'ouverture");
    await page.selectOption("#nameVariantKind", "given");
    await page.fill("#nameVariantValue", currentFirstName);
    await page.click("#addNameVariantBtn");
    assert.match(await page.locator("#nameVariantError").innerText(), /identique au prénom principal/, "variante identique au prénom refusée");
    assert.equal(await page.locator("#personNameVariantsList li").count(), 0);

    await page.fill("#nameVariantValue", "   ");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), true, "Ajouter désactivé pour une variante constituée d'espaces");
    await page.press("#nameVariantValue", "Enter");
    assert.match(await page.locator("#nameVariantError").innerText(), /Saisissez une variante/, "valeur vide refusée");

    await page.selectOption("#nameVariantKind", "family");
    await page.fill("#nameVariantValue", "Pinaezza");
    await page.click("#addNameVariantBtn");
    assert.equal(await page.locator("#personNameVariantsList li").count(), 1, "variante de nom ajoutée");
    await page.selectOption("#nameVariantKind", "family");
    await page.fill("#nameVariantValue", "pinaezza");
    await page.click("#addNameVariantBtn");
    assert.match(await page.locator("#nameVariantError").innerText(), /existe déjà pour ce type/, "doublon du même type refusé");
    assert.equal(await page.locator("#personNameVariantsList li").count(), 1, "liste inchangée après doublon");

    /* Enregistrement : le bloc apparaît sur la fiche, six faits inchangés. */
    await page.click("#savePersonBtn");
    await page.waitForFunction(() => !document.getElementById("personDialog").open, undefined, { timeout: 10000 });
    await page.waitForFunction(() => document.getElementById("personPageIdentity")?.textContent.includes("Variantes orthographiques"), undefined, { timeout: 8000 });
    const identityWithVariant = await page.locator("#personPageIdentity").innerText();
    assert.match(identityWithVariant, /Pinaezza/, "variante affichée sur la fiche");
    assert.match(identityWithVariant, /prénom[\s\S]*nom de naissance[\s\S]*nom d.usage[\s\S]*branche familiale[\s\S]*variantes orthographiques/i, "les six faits précèdent le bloc de variantes");

    /* Réouverture : préchargement, puis annulation sans enregistrement. */
    await page.evaluate(() => window.__personPageTest.openEvidenceModal("identity"));
    await page.waitForFunction(() => document.getElementById("personDialog").open);
    await page.waitForTimeout(60);
    assert.equal(await page.locator("#personNameVariantsList li").count(), 1, "variante préchargée à l'édition");
    assert.match(await page.locator("#personNameVariantsList li").first().innerText(), /Pinaezza/);
    assert.equal(await page.locator("#nameVariantKind").inputValue(), "", "type réinitialisé à vide à chaque ouverture, malgré le choix Précédent");
    assert.equal(await page.locator("#nameVariantValue").isDisabled(), true, "Variante désactivée à chaque ouverture");
    assert.equal(await page.locator("#addNameVariantBtn").isDisabled(), true, "Ajouter désactivé à chaque ouverture");
    await page.selectOption("#nameVariantKind", "given");
    await page.fill("#nameVariantValue", "NonEnregistree");
    await page.click("#addNameVariantBtn");
    await page.waitForFunction(() => document.querySelectorAll("#personNameVariantsList li").length === 2, undefined, { timeout: 5000 });
    assert.equal(await page.locator("#personNameVariantsList li").count(), 2, "ajout local avant annulation");
    await page.locator('#personDialog [data-close="personDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("personDialog").open);
    await page.evaluate(() => window.__personPageTest.openEvidenceModal("identity"));
    await page.waitForFunction(() => document.getElementById("personDialog").open);
    assert.equal(await page.locator("#personNameVariantsList li").count(), 1, "annulation : seule la variante enregistrée subsiste");

    /* Suppression de la dernière variante : le bloc disparaît après enregistrement. */
    await page.locator('#personNameVariantsList [data-remove-name-variant]').click();
    assert.equal(await page.locator("#personNameVariantsList li").count(), 0, "retrait immédiat dans le formulaire");
    await page.click("#savePersonBtn");
    await page.waitForFunction(() => !document.getElementById("personDialog").open, undefined, { timeout: 10000 });
    await page.waitForFunction(() => !document.getElementById("personPageIdentity")?.textContent.includes("Variantes orthographiques"), undefined, { timeout: 8000 });
    assert.doesNotMatch(await page.locator("#personPageIdentity").innerText(), /Variantes orthographiques/, "bloc disparu après suppression enregistrée");

    /* 2C-3 : Parcours détaillé — états vides sur une personne sans données. */
    assert.ok(await page.locator("#personPageDetailedJourney").isVisible(), "section Parcours détaillé visible par défaut");
    const emptyJourney = await page.locator("#personPageDetailedJourney").innerText();
    assert.match(emptyJourney, /Aucune résidence renseignée/, "état vide résidences");
    assert.match(emptyJourney, /Aucune activité renseignée/, "état vide professions");
    assert.match(emptyJourney, /Aucun événement renseigné/, "état vide événements");
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-add], #personPageDetailedJourney [data-journey-edit], #personPageDetailedJourney [data-journey-delete], #personPageDetailedJourney [data-journey-attestation-add], #personPageDetailedJourney [data-journey-attestation-edit], #personPageDetailedJourney [data-journey-attestation-delete]').count(), 0, "aucune action Parcours détaillé en consultation");
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileJourneyStyle = await page.locator("#personPageDetailedJourney .life-journey-column-head h4").first().evaluate(element => {
      const section = element.closest("#personPageDetailedJourney");
      return {
        fontSize: getComputedStyle(element.querySelector(".source-detail-fact strong")).fontSize,
        rowGap: getComputedStyle(element.closest(".life-journey-column")).rowGap,
        inlineHeight: section.style.height,
        overflowY: getComputedStyle(section).overflowY,
        flexDirection: getComputedStyle(element.closest(".life-journey-column-head")).flexDirection,
        borderLefts: [...section.querySelectorAll(".life-journey-column")].map(column => getComputedStyle(column).borderLeftWidth)
      };
    });
    assert.equal(await page.locator("#personPageDetailedJourney .life-journey-column-head h4").count(), 3, "trois catégories toujours visibles sur mobile");
    assert.equal(mobileJourneyStyle.fontSize, "11px", "libellés harmonisés avec Identité sur mobile");
    assert.equal(mobileJourneyStyle.inlineHeight, "", "aucune hauteur fixe définie sur la section");
    assert.equal(mobileJourneyStyle.overflowY, "visible", "pas de défilement interne au parcours");
    assert.equal(mobileJourneyStyle.flexDirection, "column", "titres et CTA empilés verticalement sur mobile");
    assert.deepEqual(mobileJourneyStyle.borderLefts, ["0px", "0px", "0px"], "aucun séparateur vertical sur mobile");
    assert.equal(await page.locator("#personPageDetailedJourney").evaluate(section => {
      const lefts = [...section.querySelectorAll(".life-journey-column")].map(column => Math.round(column.getBoundingClientRect().left));
      return new Set(lefts).size;
    }), 1, "une colonne sur mobile");
    await page.setViewportSize({ width: 850, height: 900 });
    assert.equal(await page.locator("#personPageDetailedJourney").evaluate(section => {
      const lefts = [...section.querySelectorAll(".life-journey-column")].map(column => Math.round(column.getBoundingClientRect().left));
      return new Set(lefts).size;
    }), 1, "le conteneur étroit passe en colonne unique au breakpoint intermédiaire");
    await page.setViewportSize({ width: 1280, height: 900 });

    /* Le parcours reste au même emplacement et devient éditable inline avec la fiche. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personPageDetailedJourney").evaluate(section => section.parentElement.id), "personForm", "Parcours détaillé intégré à la fiche en modification");
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-add]').count(), 3, "ajout des trois catégories disponible en modification");
    const desktopJourneyButtons = await page.locator("#personPageDetailedJourney .life-journey-column-head > .btn").evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        label: button.innerText.trim(),
        icon: button.querySelector(".ui-icon use")?.getAttribute("href"),
        height: Math.round(box.height),
        color: style.color,
        background: style.backgroundColor,
        border: style.borderTopColor,
        radius: style.borderTopLeftRadius,
        fontSize: style.fontSize,
        padding: style.paddingLeft
      };
    }));
    assert.deepEqual(desktopJourneyButtons.map(button => button.label), ["Ajouter", "Ajouter", "Ajouter"], "libellés CTA harmonisés sur les trois catégories");
    assert.ok(desktopJourneyButtons.every(button => button.icon === "#icon-plus" && button.height >= 44), "CTA standards, icône + distincte du texte et cibles ≥ 44 px");
    assert.ok(desktopJourneyButtons.every(button => button.color === "rgb(40, 75, 63)"), "texte et icône vert foncé sur tous les CTA");
    assert.equal(await page.locator("#personPageDetailedJourney").evaluate(section => [...section.querySelectorAll(".life-journey-column")].every(column => {
      const head = column.querySelector(".life-journey-column-head");
      const title = head.querySelector("h4").getBoundingClientRect();
      const button = head.querySelector(":scope > .btn").getBoundingClientRect();
      return title.right <= button.left + 1 || title.bottom <= button.top + 1;
    })), true, "aucune collision entre titre et CTA en desktop");
    const referenceJourneyCta = await page.locator("#linkDocumentBtn").evaluate(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return { height: Math.round(box.height), color: style.color, background: style.backgroundColor, border: style.borderTopColor, radius: style.borderTopLeftRadius, fontSize: style.fontSize, padding: style.paddingLeft };
    });
    for (const button of desktopJourneyButtons) {
      assert.equal(button.height, referenceJourneyCta.height, "hauteur identique à « Ajouter un document »");
      assert.equal(button.background, referenceJourneyCta.background, "fond identique au CTA de référence");
      assert.equal(button.border, referenceJourneyCta.border, "bordure identique au CTA de référence");
      assert.equal(button.radius, referenceJourneyCta.radius, "rayon identique au CTA de référence");
      assert.equal(button.fontSize, referenceJourneyCta.fontSize, "police identique au CTA de référence");
      assert.equal(button.padding, referenceJourneyCta.padding, "padding identique au CTA de référence");
    }
    assert.equal(desktopJourneyButtons[0].color, referenceJourneyCta.color, "texte vert foncé identique au CTA de référence");
    assert.deepEqual(await page.locator("#personPageDetailedJourney").evaluate(section => {
      const style = getComputedStyle(section);
      return { border: style.borderTopWidth, background: style.backgroundColor, radius: style.borderTopLeftRadius, padding: style.paddingTop };
    }), desktopJourneyPresentation.panel, "conteneur inchangé en mode modification desktop");
    const editOrder = await page.locator("#personForm").evaluate(form => [...form.children].map(element => element.id));
    assert.ok(editOrder.indexOf("personIdentityPanel") < editOrder.indexOf("personPageDetailedJourney") && editOrder.indexOf("personPageDetailedJourney") < editOrder.indexOf("personRelationsPanel"), "Parcours détaillé reste entre Identité et Famille en modification");
    await page.locator('#personPageDetailedJourney [data-journey-add="profession"]').click();
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    assert.equal(await page.locator("#personJourneyEntryTitle").innerText(), "Ajouter une profession", "titre de la modale de profession");
    assert.match(await page.locator("#personJourneyEntryDialog .person-journey-entry-note").innerText(), /la profession ou l.activité enregistrée/, "message contextuel de la profession");
    await page.locator("#personJourneyEntryDialog [data-journey-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageDetailedJourney [data-journey-add="event"]').click();
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    assert.equal(await page.locator("#personJourneyEntryDialog [data-journey-form]").count(), 1, "un seul formulaire du parcours ouvert à la fois");
    assert.equal(await page.locator("#personJourneyEntryTitle").innerText(), "Ajouter un événement de vie", "le formulaire actif correspond à la dernière catégorie choisie");
    assert.match(await page.locator("#personJourneyEntryDialog .person-journey-entry-note").innerText(), /une fois l.événement enregistré/, "message contextuel de l’événement");
    assert.equal(await page.locator("#personPageDetailedJourney [data-journey-form]").count(), 0, "aucun formulaire déployé dans les colonnes");
    await page.locator("#personJourneyEntryDialog [data-journey-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);

    /* Ajout d'une résidence : autocomplétion clavier, erreur inline sans perte, puis enregistrement. */
    await page.locator('#personPageDetailedJourney [data-journey-add="residence"]').click();
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    assert.equal(await page.locator("#personJourneyEntryTitle").innerText(), "Ajouter une résidence", "titre de la modale de résidence");
    assert.match(await page.locator("#personJourneyEntryContext").innerText(), /^Parcours détaillé · .+/, "sous-titre portant le nom de la personne");
    assert.match(await page.locator("#personJourneyEntryDialog .person-journey-entry-note").innerText(), /une fois la résidence enregistrée/, "message contextuel de la résidence");
    assert.equal(await page.locator("#personJourneyEntryDialog [data-journey-cancel]").count(), 1, "pied de modale Annuler");
    assert.equal(await page.locator("#personJourneyEntryDialog [data-journey-save]").count(), 1, "pied de modale Enregistrer");
    /* Harmonisation Lot 1 : le formulaire du Parcours détaillé reprend
       exactement le traitement visuel des sections Naissance/Décès. */
    const journeyHarmony = await page.evaluate(() => {
      const read = selector => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`, radius: style.borderTopLeftRadius };
      };
      return {
        panel: read("#personJourneyEntryDialog .life-journey-form"),
        referencePanel: read("#personForm .event-information-group"),
        field: read("#personJourneyEntryDialog #journeyPlace"),
        referenceField: read("#personForm #place"),
        dateBlock: read("#personJourneyEntryDialog .life-journey-form .life-fields"),
        referenceDateBlock: read("#personForm .identity-life-section")
      };
    });
    assert.equal(journeyHarmony.panel?.background, "rgba(0, 0, 0, 0)", "le formulaire s'insère sans carte dans le corps de la modale");
    assert.equal(journeyHarmony.panel?.border?.startsWith("0px"), true, "le formulaire du parcours n'arbore plus de cadre en modale");
    assert.deepEqual(journeyHarmony.field, journeyHarmony.referenceField, "champ du formulaire de parcours identique au champ Naissance/Décès");
    assert.deepEqual(journeyHarmony.dateBlock, journeyHarmony.referenceDateBlock, "bloc date du parcours traité comme les sections Naissance/Décès");
    assert.match(journeyHarmony.field?.border || "", /1px solid rgb\(214, 204, 187\)/, "bordure de champ beige clair, plus de contour foncé");
    await page.locator('[data-journey-save="residence"]').click();
    assert.match(await page.locator("#journeyError-place").innerText(), /commune ou le lieu/, "erreur de validation inline");
    assert.ok(await page.locator("#personJourneyEntryDialog [data-journey-form]").isVisible(), "formulaire conservé après erreur");
    await page.fill("#journeyPlace", "Ori");
    await page.waitForSelector(".location-suggestion:visible");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#journeyRegion"), "Varese, Lombardia", "région GeoNames renseignée après sélection clavier");
    assert.equal(await page.inputValue("#journeyCountry"), "Italie", "pays GeoNames renseigné après sélection clavier");
    await page.locator('[data-journey-date-type="year"]').click();
    await page.fill("#journeyDateYear", "1892");
    await page.evaluate(() => window.__personPageTest.rerenderJourney());
    assert.equal(await page.inputValue("#journeyRegion"), "Varese, Lombardia", "région préservée après re-render");
    assert.equal(await page.inputValue("#journeyCountry"), "Italie", "pays préservé après re-render");
    assert.equal(await page.inputValue("#journeyDateYear"), "1892", "date préservée après re-render");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    let journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences.length, 1, "résidence enregistrée dans le document people");
    assert.equal(journey.residences[0].place, "Orino");
    assert.equal(journey.residences[0].region, "Varese, Lombardia");
    assert.equal(journey.residences[0].country, "Italie");
    assert.deepEqual(journey.residences[0].dateInfo, { type: "year", year: 1892 }, "année seule conservée sans conversion");
    assert.equal(journey.residences[0].attestations.length, 0, "résidence valide sans attestation");
    assert.match(await page.locator("#personPageDetailedJourney").innerText(), /Orino/);
    const zeroResidenceSummary = page.locator('#personPageDetailedJourney [data-journey-kind="residence"] > summary');
    assert.match(await zeroResidenceSummary.innerText(), /0 justificatif/, "compteur discret visible en modification");
    assert.doesNotMatch(await zeroResidenceSummary.innerText(), /résidence|profession|naissance/i, "compteur sans précision du type d’attestation");
    assert.equal(await zeroResidenceSummary.locator(".life-entry-attestation-count .ui-icon use").getAttribute("href"), "#icon-document", "icône document devant le compteur détaillé");
    await page.evaluate(() => window.__personPageTest.seedLegacyResidenceAttestations());
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].attestations.length, 2,
      "deux justificatifs legacy préexistants sont injectés comme fixture de compatibilité");

    /* Espace titre/séparateur : ajouté uniquement sur les cartes fermées. */
    const residenceFooter = page.locator("#personPageDetailedJourney .life-entry-card").first().locator(":scope > .life-entry-actions");
    assert.equal(await residenceFooter.evaluate(footer => getComputedStyle(footer).marginTop), "0px", "carte dépliée : espacement du séparateur inchangé");
    await page.locator('#personPageDetailedJourney [data-journey-kind="residence"] > summary').click();
    assert.equal(await residenceFooter.evaluate(footer => getComputedStyle(footer).marginTop), "12px", "carte fermée : espace titre/séparateur porté à 12 px");
    const desktopFooterLayout = await residenceFooter.evaluate(footer => {
      const box = footer.getBoundingClientRect();
      const add = footer.querySelector(".life-attestation-add").getBoundingClientRect();
      const trash = footer.querySelector(".life-delete-icon").getBoundingClientRect();
      return { height: Math.round(box.height), addRightGap: Math.round(box.right - add.right), trashWidth: Math.round(trash.width), footerLast: footer === footer.parentElement.lastElementChild };
    });
    assert.ok(desktopFooterLayout.height <= 60, "desktop : Modifier, poubelle et Ajouter un justificatif sur une seule ligne");
    assert.ok(desktopFooterLayout.addRightGap <= 2, "desktop : Ajouter un justificatif aligné à droite dans la carte");
    assert.ok(desktopFooterLayout.trashWidth >= 42, "desktop : poubelle sans compression");
    assert.equal(desktopFooterLayout.footerLast, true, "pied d’actions en dernier, à l’intérieur de la bordure");
    await page.locator('#personPageDetailedJourney [data-journey-kind="residence"] > summary').click();
    assert.equal(await residenceFooter.evaluate(footer => getComputedStyle(footer).marginTop), "0px", "carte rouverte : espacement d’origine restauré");


    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 5000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({
          hidden: document.getElementById("personPageEditHost").hidden,
          toast: document.getElementById("toastMessage")?.textContent || "",
          valid: document.getElementById("personForm")?.checkValidity(),
          invalid: [...document.querySelectorAll("#personForm :invalid")].map(field => field.id)
        }));
        throw new Error(`${error.message}; state=${JSON.stringify(state)}; pageerrors=${JSON.stringify(errors)}`);
      });
    const emptyResidenceAttestations = page.locator('#personPageDetailedJourney [data-journey-kind="residence"]');
    assert.match(await emptyResidenceAttestations.innerText(), /2 justificatifs/, "compteur des deux attestations historiques visible en consultation");
    assert.equal(await emptyResidenceAttestations.locator(".life-entry-attestation-count .ui-icon use").getAttribute("href"), "#icon-document", "icône document devant le compteur en consultation");
    assert.equal(await emptyResidenceAttestations.locator(".life-attestation").count(), 2, "les deux attestations historiques restent affichées en consultation");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    /* Attestations : date obligatoire, justificatif source, nombre affiché. */
    const addAttestation = page.locator('#personPageDetailedJourney [data-journey-attestation-add]');
    assert.equal(await addAttestation.innerText(), "Ajouter un justificatif", "le CTA conserve le terme justificatif");
    assert.ok(await addAttestation.evaluate(button => button.classList.contains("tertiary") && button.classList.contains("small")), "CTA d’attestation compact et secondaire");
    assert.equal(await addAttestation.locator(".ui-icon use").getAttribute("href"), "#icon-plus", "icône + présente sur le CTA d’attestation");
    assert.equal(await addAttestation.evaluate(button => getComputedStyle(button).color), "rgb(40, 75, 63)", "icône et libellé d’attestation verts");
    const mobileAttestationButtonStyle = await addAttestation.evaluate(button => {
      const style = getComputedStyle(button);
      return { borderStyle: style.borderTopStyle, borderColor: style.borderTopColor, background: style.backgroundColor, width: Math.round(button.getBoundingClientRect().width), parentWidth: Math.round(button.parentElement.getBoundingClientRect().width) };
    });
    assert.equal(mobileAttestationButtonStyle.borderStyle, "solid", "bordure visible sur le bouton d’attestation mobile");
    assert.notEqual(mobileAttestationButtonStyle.borderColor, "rgba(0, 0, 0, 0)", "bordure non transparente sur mobile");
    assert.notEqual(mobileAttestationButtonStyle.background, "rgba(0, 0, 0, 0)", "fond clair visible sur mobile");
    assert.ok(mobileAttestationButtonStyle.width < mobileAttestationButtonStyle.parentWidth, "CTA d’attestation compact, non pleine largeur sur mobile");
    await addAttestation.scrollIntoViewIfNeeded();
    await page.locator("#firstName").fill("Ada brouillon indépendant");
    const independentParentDraft = await page.inputValue("#firstName");
    assert.equal(independentParentDraft, "Ada brouillon indépendant", "la saisie parentale existe avant l’ouverture de la modale imbriquée");
    const scrollBeforeAttestation = await page.evaluate(() => window.scrollY);
    await addAttestation.click();
    assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true, "ajout d’attestation ouvert dans une modale");
    /* F-C02 : un document étant présélectionné, la section Documents naît
       repliée ; le test la déplie comme le ferait l'utilisateur pour mesurer
       le sélecteur et la sélection. */
    await page.evaluate(() => {
      const summary = document.querySelector('[data-collected-section-summary="documents"]');
      if (summary && !summary.closest("details").open) summary.click();
    });
    await page.waitForTimeout(120);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Ajouter un justificatif de résidence",
      "le titre contextualise l’ajout de justificatif de résidence");
    const attestationDialogScroll = await page.evaluate(() => ({
      y: window.scrollY,
      scrollingTop: document.scrollingElement?.scrollTop,
      documentHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
      dialogTop: Math.round(document.getElementById("personAttestationDialog").getBoundingClientRect().top),
      activeElement: document.activeElement?.outerHTML?.slice(0, 100)
    }));
    assert.equal(attestationDialogScroll.y, scrollBeforeAttestation,
      `l’ouverture de la modale conserve le défilement après la mise au point du champ de fiche; état=${JSON.stringify(attestationDialogScroll)}`);
    assert.equal(await page.locator("#personJourneyEntryDialog [data-journey-form]").count(), 0, "le formulaire n’est pas déployé dans la page sous-jacente");
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Ajouter un justificatif de résidence",
      "le titre reste stable après navigation dans le formulaire");
    assert.deepEqual(await page.locator("#personAttestationDialog [data-collection-step]").allTextContents(), ["Documents", "Informations", "Commentaire"], "la modale contextuelle expose exactement ses trois étapes");
    assert.equal(await page.locator("#personAttestationDialog .collected-prepared-items").count(), 0, "aucune rubrique Éléments préparés dans le contexte");
    assert.doesNotMatch(await page.locator("#personAttestationDialog").innerText(), /Éléments préparés|élément préparé|Ajouter ce justificatif/i,
      "aucun libellé de préparation ni CTA redondant dans le parcours contextuel");
    assert.equal(await page.locator("#journeyQuickDocsTitle").innerText(), "Documents de Adélaïde Rossi", "titre du raccourci basé sur le prénom et le nom structurés, sans deuxième prénom");
    assert.equal(await page.locator("#personAttestationDialog .attestation-doc-panel .attestation-section-desc").count(), 0, "descriptions redondantes des panneaux supprimées");
    assert.equal(await page.locator("#personAttestationDialog .attestation-form-panel").count(), 2, "les sélecteurs documentaires et justificatifs réutilisent leurs panneaux");
    assert.equal(await page.locator('[data-contextual-document-comment]').count(), 0, "les commentaires apparaissent seulement à l’étape Commentaire");
    /* Sélection documentaire : les deux accès sont visibles d'emblée — le
       raccourci de la personne, puis la recherche sur toute la bibliothèque. */
    assert.equal(await page.locator("#journeyQuickDocumentList [data-journey-document-pick]").count(), 4, "documents rattachés à la personne proposés");
    assert.equal(await page.locator("#journeyLibraryResults [data-journey-document-pick]").count(), 0, "bibliothèque non affichée avant la saisie");
    assert.equal((await page.locator("#journeyLibraryResults").innerText()).trim(), "", "aucun texte redondant sous le champ");
    await page.fill("#journeyDocumentSearch", "Acte de naissance");
    assert.equal(await page.locator('#journeyLibraryResults [data-journey-document-pick="person-page-document"]').count(), 0, "le document lié n’est pas répété dans les deux parcours");
    assert.match(await page.locator("#journeyLibraryResults").innerText(), /déjà disponible/, "le résultat indique qu’il figure dans l’accès rapide");
    await page.fill("#journeyDocumentSearch", "sans lien");
    assert.equal(await page.locator('#journeyLibraryResults [data-journey-document-pick="person-page-unlinked"]').count(), 1, "recherche secondaire dans toute la bibliothèque");
    await page.fill("#journeyDocumentSearch", "");
    assert.equal(await page.locator("#journeyQuickDocumentList [data-journey-document-pick]").count(), 4, "raccourci de la personne intact après la recherche");
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 1, "le document sélectionné devient une tuile compacte");
    const selectedChip = page.locator("#journeyDocumentSelection .attestation-document-chip").first();
    assert.ok(await selectedChip.locator(".attestation-document-open").isVisible(), "tuile entière consultable");
    assert.equal(await selectedChip.locator("[data-journey-document-sheet]").count(), 0, "aucun lien indépendant sur le titre");
    assert.ok(await selectedChip.locator("[data-journey-document-remove]").isVisible(), "action de retrait présente");
    assert.equal(await selectedChip.locator("[data-journey-document-view]").getAttribute("type"), "button");
    assert.equal(await selectedChip.locator("[data-journey-document-view]").getAttribute("aria-label"), "Consulter le document : Acte de naissance d’Ada");
    assert.equal(await selectedChip.locator("[data-journey-document-remove]").getAttribute("type"), "button");
    await selectedChip.locator("[data-journey-document-view]").click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, undefined, { timeout: 10000 });
    await page.locator("#documentMobileBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open, undefined, { timeout: 10000 });
    await openAttestationDocumentPicker(page);
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 1, "retour de visionneuse sans perte de document sélectionné");
    /* Clic via la délégation réelle : la stabilité géométrique du chip ne
       fait pas partie du comportement testé ici (retour de visionneuse). */
    await page.evaluate(() => document.querySelector("#journeyDocumentSelection .attestation-document-open")?.click());
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, undefined, { timeout: 10000 });
    await page.locator("#documentMobileBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open, undefined, { timeout: 10000 });
    await openAttestationDocumentPicker(page);
    assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true, "retour depuis la tuile sans fermeture durable de la modale");
    assert.equal(await page.locator('#personAttestationDialog [data-collection-step="documents"]').isVisible(), true, "la navigation par étapes reste accessible dans le contexte");
    assert.equal(await page.locator("#collectionDocuments").isVisible(), true, "le retour de visionneuse restaure l’étape Documents");
    await page.evaluate(() => document.querySelector("[data-journey-document-remove]")?.click());
    assert.equal(await page.locator("#journeyDocumentSelection .attestation-document-chip").count(), 0, "retrait de la sélection sans suppression physique");
    assert.equal(await page.locator("#collectionDocuments").isVisible(), true, "l’étape Documents reste active après le retrait");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true, "le document original reste présent");
    const mobileAttestationLayout = await page.locator("#personAttestationDialog").evaluate(dialog => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      sections: dialog.querySelectorAll(".collected-step").length,
      panelOverflow: [...dialog.querySelectorAll(".attestation-form-panel")].filter(panel => panel.scrollWidth > panel.clientWidth + 1).length
    }));
    assert.equal(mobileAttestationLayout.sections, 3, "trois étapes affichées sur mobile");
    assert.ok(mobileAttestationLayout.overflow <= 1, "formulaire d’attestation sans débordement horizontal");
    assert.equal(mobileAttestationLayout.panelOverflow, 0, "aucun conteneur de rubrique ne déborde");
    const mobileAttestationTouch = await page.locator("#personAttestationDialog [data-journey-document-create], #personAttestationDialog [data-collection-next], #personAttestationDialog [data-journey-attestation-save]").evaluateAll(nodes => nodes.filter(node => !node.hidden).map(node => Math.round(node.getBoundingClientRect().height)));
    const contextualVisibility = await page.locator("#personAttestationDialog").evaluate(dialog => ({
      context: dialog.querySelector("#contextualJustificationTitle")?.closest("section")?.hidden,
      documents: dialog.querySelector("#collectionDocuments")?.hidden,
      information: dialog.querySelector("#collectionInformations")?.hidden,
      panel: dialog.querySelector('[data-collection-action-panel="justify"]')?.hidden,
      form: dialog.querySelector("#journeyInfoPanel")?.hidden,
      add: dialog.querySelector("[data-collection-next]")?.getBoundingClientRect().height
    }));
    assert.ok(mobileAttestationTouch.length >= 2 && mobileAttestationTouch.every(height => height >= 44), `cibles tactiles ≥ 44 px (${JSON.stringify({ mobileAttestationTouch, contextualVisibility })})`);
    const mobileAttestationControls = await page.locator("#personAttestationDialog").evaluate(dialog => {
      const panels = [...dialog.querySelectorAll(".attestation-doc-panel")];
      const create = dialog.querySelector("[data-journey-document-create]");
       const infoStep = dialog.querySelector("#collectionInformations");
      return {
        panelCount: panels.length,
        quickList: Boolean(dialog.querySelector("#journeyQuickDocumentList")),
        library: Boolean(dialog.querySelector("#journeyLibraryResults")),
        createHeight: create ? Math.round(create.getBoundingClientRect().height) : 0,
         addHeight: Math.round(dialog.querySelector("[data-collection-next]").getBoundingClientRect().height),
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.equal(mobileAttestationControls.panelCount, 2, "deux accès documentaires disponibles");
    assert.equal(mobileAttestationControls.quickList, true, "raccourci de la personne présent");
    assert.equal(mobileAttestationControls.library, true, "bibliothèque présente");
    assert.ok(mobileAttestationControls.createHeight >= 44 && mobileAttestationControls.addHeight >= 44, "CTA de création et de progression ≥ 44 px sur mobile");
    assert.ok(mobileAttestationControls.pageOverflow <= 1, "sélecteur de documents sans débordement horizontal de page");
    const documentCopyWraps = await page.locator("#journeyQuickDocumentList .attestation-pick-row").first().evaluate(option => {
      const copy = option.querySelector(".attestation-association-copy");
      const box = copy.getBoundingClientRect();
      return { height: Math.round(box.height), lineHeight: Number.parseFloat(getComputedStyle(copy).lineHeight), width: Math.round(box.width), scrollWidth: copy.scrollWidth };
    });
    assert.ok(documentCopyWraps.scrollWidth <= documentCopyWraps.width + 1, "l’intitulé de document ne déborde pas horizontalement");
    assert.ok(documentCopyWraps.height >= documentCopyWraps.lineHeight, "l’intitulé de document reste lisible sur sa ligne");
    await resizeSettled(page, 390, 844);
    const mobileAttestationDialog = await page.locator("#personAttestationDialog").evaluate(dialog => {
      const box = dialog.getBoundingClientRect();
      const head = dialog.querySelector(":scope > .modal-head").getBoundingClientRect();
      const body = dialog.querySelector(":scope > .person-attestation-modal-body").getBoundingClientRect();
      const actions = dialog.querySelector(":scope > .modal-actions").getBoundingClientRect();
      return { box: box.toJSON(), head: head.toJSON(), body: body.toJSON(), actions: actions.toJSON(), viewportWidth: innerWidth, viewportHeight: innerHeight, documentWidth: document.documentElement.scrollWidth };
    });
    assert.ok(mobileAttestationDialog.box.width >= mobileAttestationDialog.viewportWidth - 3 && mobileAttestationDialog.box.left <= 1, `modale attestation quasi pleine largeur sur mobile (${JSON.stringify(mobileAttestationDialog)})`);
    assert.ok(mobileAttestationDialog.head.height > 0 && mobileAttestationDialog.body.height > 0 && mobileAttestationDialog.actions.height > 0, "en-tête, corps défilant et pied de page fixes visibles sur mobile");
    assert.ok(Math.abs(mobileAttestationDialog.box.bottom - mobileAttestationDialog.viewportHeight) < 2, "modale mobile ancrée au bas de la surface disponible");
    assert.ok(mobileAttestationDialog.documentWidth <= 391, "modale mobile sans débordement horizontal");
    await resizeSettled(page, 850, 850);
    const narrowDesktopAttestation = await page.locator("#personAttestationDialog").evaluate(dialog => ({
      sectionTitles: [...dialog.querySelectorAll(".collected-step-heading h4")]
        .filter(title => !title.closest("[hidden]")).map(title => title.textContent.trim()),
      buttons: [...dialog.querySelectorAll(".collected-step:not([hidden]) .attestation-form-panel button")].filter(button => !button.closest("[hidden]")).map(button => ({ label: button.textContent.trim() || button.getAttribute("aria-label") || button.title, width: Math.round(button.getBoundingClientRect().width) })),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    }));
    assert.deepEqual(narrowDesktopAttestation.sectionTitles, [], "UX03 : le titre redondant Documents justificatifs a disparu");
    assert.ok(narrowDesktopAttestation.buttons.every(button => button.width > 0 && button.label.length > 0), "tous les contrôles restent affichés et libellés");
    assert.ok(narrowDesktopAttestation.pageOverflow <= 1, "formulaire desktop étroit sans débordement horizontal");
    const desktopAttestationDialog = await page.locator("#personAttestationDialog").evaluate(dialog => ({
      box: (() => { const box = dialog.getBoundingClientRect(); return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }; })(),
      width: Math.round(dialog.getBoundingClientRect().width),
      personWidth: Math.min(1400, Math.floor(innerWidth * 0.9)),
      personDialogStyle: document.getElementById("personDialog").className,
      bodyHeight: dialog.querySelector(":scope > .person-attestation-modal-body").getBoundingClientRect().height,
      actionsHeight: dialog.querySelector(":scope > .modal-actions").getBoundingClientRect().height,
      bodyOverflow: getComputedStyle(dialog.querySelector(":scope > .person-attestation-modal-body")).overflowY
    }));
    assert.equal(desktopAttestationDialog.width, desktopAttestationDialog.personWidth, "largeur desktop identique à la modale Nouvelle personne");
    assert.match(desktopAttestationDialog.personDialogStyle, /person-dialog modal-xl/, "même variante de modale que Nouvelle personne");
    assert.ok(desktopAttestationDialog.bodyHeight > 0 && desktopAttestationDialog.actionsHeight > 0, "corps et pied de page présents sur desktop");
    assert.equal(desktopAttestationDialog.bodyOverflow, "auto", "défilement interne disponible si le contenu dépasse sur desktop");
    assert.equal(await page.locator('[data-contextual-document-comment]').isVisible(), false, "desktop : le commentaire reste masqué hors de son étape");
    await resizeSettled(page, 390, 844);
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    /* Parcours contextuel : une association par document, navigation par
       étapes, commentaires indépendants et aucune écriture officielle. */
    if (attestationCaptureDir) {
      await resizeSettled(page, 1280, 900);
      await page.locator('#personPageDetailedJourney [data-journey-attestation-add]').first().click();
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
      await page.waitForTimeout(350);
      await capturePersonAttestation(page, "attestation-1280-person-documents.png");
      await page.locator('[data-journey-document-pick="person-page-pdf"]').click();
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.locator("#journeySourceValue").fill("Orino");
      assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : Confirme est la valeur contextuelle par défaut");
      assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : le statut contextuel reste visible et inactif");
      await page.waitForTimeout(350);
      await capturePersonAttestation(page, "attestation-1280-person-informations.png");
      await page.locator("#personAttestationDialog [data-collection-next]").click();
      await page.waitForFunction(() => document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step");
      assert.equal(await page.locator('#personAttestationDialog [data-collection-step="summary"]').evaluate(button => button.classList.contains("active")),
        true, "la navigation contextuelle marque Commentaire comme étape active");
      assert.deepEqual(await page.locator("#personAttestationDialog [data-collection-step].active").evaluateAll(buttons => buttons.map(button => button.dataset.collectionStep)),
        ["summary"], "un seul onglet contextuel est visuellement actif à la fois");
      await page.waitForTimeout(350);
      await capturePersonAttestation(page, "attestation-1280-person-commentaire.png");
      await page.locator('#personAttestationDialog [data-journey-attestation-cancel]').click();
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
      await resizeSettled(page, 390, 844);
    }
    await page.locator('#personPageDetailedJourney [data-journey-attestation-add]').first().click();
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").count(), 0, "le sujet est déterminé par la fiche Personne");
    assert.equal(await page.locator("#journeyAssociationFact").count(), 0, "le fait est déterminé par le contexte du Parcours");
    await capturePersonAttestation(page, "attestation-390-person-documents.png");
    await page.locator('[data-journey-document-pick="person-page-pdf"]').click();
    await page.locator("#journeyDocumentSearch").fill("sans-lien");
    await page.locator('#journeyLibraryResults [data-journey-document-pick="person-page-unlinked"]').click();
    assert.deepEqual(await page.locator("#journeyDocumentSelection [data-journey-document-view]").evaluateAll(nodes => nodes.map(node => node.dataset.journeyDocumentView).sort()),
      ["person-page-pdf", "person-page-unlinked"],
      "R58/R65 : le cycle ajoute depuis la bibliothèque un document dont personIds est vide");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    assert.equal(await page.locator("#collectionInformations").isVisible(), true, "l’étape Informations est affichée avant capture mobile");
    assert.doesNotMatch(await page.locator("#collectionInformations").innerText(), /Éléments préparés|élément préparé|Ajouter ce justificatif/i,
      "l’étape Informations ne présente aucune rubrique ni action redondante");
    const contextualPaint = await page.evaluate(() => {
      const read = selector => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          background: style.backgroundColor,
          marginTop: style.marginTop,
          paddingTop: style.paddingTop,
          height: Math.round(rect.height),
          borderRadius: style.borderTopLeftRadius
        };
      };
      return {
        title: read("#collectedSectionTitle"),
        prompt: document.querySelector("#contextualJustificationPrompt") ? read("#contextualJustificationPrompt") : null,
        panel: read(".attestation-contextual-content"),
        field: read("#journeySourceValue"),
        dateSwitch: read(".date-type-switch button")
      };
    });
    assert.match(await page.locator("#collectedSectionTitle").innerText(), /Information à justifier/);
    assert.equal(contextualPaint.prompt, null, "R41 : le texte explicatif redondant est absent");
    /* V70 R45 : sur mobile, V69 garde le formulaire sans cadre intermédiaire. */
    assert.equal(contextualPaint.panel.background, "rgba(0, 0, 0, 0)",
      `R45 : le formulaire mobile garde la présentation V69 sans cadre superflu (${JSON.stringify(contextualPaint)})`);
    assert.equal(contextualPaint.field.background, "rgb(255, 255, 255)",
      `UX-R16 : champs sur fond blanc (${JSON.stringify(contextualPaint)})`);
    assert.ok(contextualPaint.dateSwitch.height >= 44,
      `UX-R16 : sélecteur de mode date conserve ses cibles tactiles (${JSON.stringify(contextualPaint)})`);
    await page.waitForTimeout(350);
    await capturePersonAttestation(page, "attestation-390-person-informations.png");
    await page.locator("#journeySourceValue").fill("Orino");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : Confirme est la valeur contextuelle par défaut");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : la relation reste visible et verrouillée");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    assert.equal(await page.locator("#journeyAssociationDocument").inputValue(), "person-page-unlinked",
      "le document suivant est déterminé par la sélection, sans second sélecteur");
    await page.locator("#journeySourceValue").fill("Varese");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : chaque document contextuel conserve Confirme");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : la relation de la seconde provenance n’est pas modifiable");
    await page.locator("#journeyAssociationInterpretation").fill("Lecture incertaine, à vérifier sur l’original.");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() => document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step");
    await page.waitForTimeout(350);
    await capturePersonAttestation(page, "attestation-390-person-commentaire.png");
    const stagedContext = await page.evaluate(() => window.__personPageTest.contextualDraft());
    assert.equal(stagedContext.associations.length, 2,
      `deux justificatifs distincts sont préparés, un par document (${JSON.stringify(stagedContext)})`);
    assert.deepEqual(stagedContext.associations.map(item => item.sourceValue?.value), ["Orino", "Varese"],
      "les valeurs documentaires propres à chaque document sont conservées");
    assert.equal(await page.locator("#journeyAssociationList [data-journey-association]").count(), 0,
      "aucune rubrique Éléments préparés redondante n’est affichée");
    assert.equal(await page.locator("#collectionSummary").isVisible(), true, "la troisième étape est Commentaire, sans récapitulatif complexe");
    assert.equal(await page.locator("#collectionSummary h4").innerText(), "Commentaires par document",
      "UX-R15 : titre explicite et pluriel");
    const commentPaint = await page.locator(".contextual-document-comments").evaluate(container => ({
      cards: [...container.querySelectorAll(".collection-summary-block")].map(card => {
        const title = card.querySelector("h5");
        const field = card.querySelector("textarea");
        const titleStyle = getComputedStyle(title);
        const fieldStyle = getComputedStyle(field);
        return {
          background: getComputedStyle(card).backgroundColor,
          titleFontSize: titleStyle.fontSize,
          titleFontWeight: Number(titleStyle.fontWeight),
          fieldBackground: fieldStyle.backgroundColor,
          fieldHeight: Math.round(field.getBoundingClientRect().height),
          optionalLabel: container.querySelector(`label[for="${field.id}"]`)?.textContent || ""
        };
      }),
      title: getComputedStyle(container.querySelector(".collection-summary-block h5")).fontFamily
    }));
    assert.equal(commentPaint.cards.length, 2, "UX-R15 : une carte par document sélectionné");
    /* V70 R45 : les cartes documentaires gardent le rendu mobile V69 non encadré. */
    assert.ok(commentPaint.cards.every(card => card.background === "rgba(0, 0, 0, 0)"
      && card.titleFontWeight >= 600
      && Number.parseFloat(card.titleFontSize) >= 12
      && Number.parseFloat(card.titleFontSize) <= 14
      && card.fieldBackground === "rgb(255, 255, 255)"
      && card.fieldHeight >= 88
      && /facultatif/i.test(card.optionalLabel)),
    `UX-R15 : cartes/commentaires compacts, distincts et confortables (${JSON.stringify(commentPaint)})`);
    assert.deepEqual(await page.locator("[data-contextual-document-comment]").evaluateAll(nodes => nodes.map(node => node.dataset.contextualDocumentComment).sort()),
      ["person-page-pdf", "person-page-unlinked"], "un commentaire est proposé par document sélectionné");
    await page.locator('[data-contextual-document-comment="person-page-pdf"]').fill("Registre consulté pour la naissance.");
    await page.locator('[data-contextual-document-comment="person-page-unlinked"]').fill("Lecture incertaine à contrôler.");
    const beforeContextSave = await page.evaluate(() => window.__personPageTest.integritySnapshot());
    await page.locator('[data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const afterContextSave = await page.evaluate(() => window.__personPageTest.integritySnapshot());
    assert.deepEqual(afterContextSave.genealogy.genealogyProofs, beforeContextSave.genealogy.genealogyProofs,
      "les justificatifs restent en brouillon jusqu’à l’enregistrement de la Personne");
    assert.equal(afterContextSave.officialWrites, beforeContextSave.officialWrites, "aucune écriture officielle anticipée");
    const pendingContext = await page.evaluate(() => window.__personPageTest.pendingAssociations());
    assert.deepEqual(pendingContext.map(item => item.documentId).sort(), ["person-page-pdf", "person-page-unlinked"],
      "la provenance documentaire individuelle rejoint le brouillon Personne");
    const pendingResearchState = await page.evaluate(() => ({
      cards: document.querySelectorAll("#personGenealogyEvidenceSection .person-detail-research-card--pending").length,
      ...window.__personPageTest.pendingResearchState()
    }));
    assert.equal(pendingResearchState.cards, 2,
      `R58 : les associations préparées depuis Recherches apparaissent immédiatement avant Enregistrer (${JSON.stringify(pendingResearchState)})`);
    assert.equal(await page.locator("#personGenealogyEvidenceSection .person-detail-research-card--pending").count(), 2,
      "R58 : les deux cartes préparées sont rendues dans la section Recherches de la fiche en modification");
    const proofCardsAfterContext = await page.locator("#personGenealogyEvidenceSection .person-detail-research-card--proof").evaluateAll(nodes =>
      nodes.map(node => ({ legacy: node.dataset.legacyAttestation || "", pending: node.classList.contains("person-detail-research-card--pending"), proof: node.dataset.viewProof || "" })));
    assert.equal(proofCardsAfterContext.length, 5,
      `R58 : une preuve persistée, deux attestations legacy indépendantes et deux cartes en brouillon coexistent (${JSON.stringify(proofCardsAfterContext)})`);
    assert.equal(proofCardsAfterContext.filter(card => card.pending).length, 2,
      "R58 : les deux cartes en brouillon restent distinctes des données persistées");
    assert.equal(proofCardsAfterContext.filter(card => card.legacy).length, 2,
      "R89 : les deux attestations legacy conservées restent visibles en coexistence");
    assert.equal(await page.evaluate(() => window.__personPageTest.proofCreates.length), 0,
      "R58 : le rendu immédiat du brouillon n’écrit aucune preuve officielle");
    assert.ok(pendingContext.every(item => item.relation === "supports"),
      "R55 : les associations contextuelles préparées conservent Confirme");
    assert.ok(pendingContext.some(item => item.interpretation?.includes("Registre consulté")),
      "le commentaire propre au registre est conservé dans le brouillon");
    assert.ok(pendingContext.some(item => item.interpretation?.includes("Lecture incertaine")),
      "le commentaire propre à l’image est conservé dans le brouillon");
    assert.equal(await page.inputValue("#firstName"), independentParentDraft, "le brouillon d’identité Personne est préservé");
    await page.fill("#firstName", "Adélaïde");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 });
    const persistedResidenceProofs = await page.evaluate(() =>
      window.__personPageTest.createdProofs().filter(proof => ["person-page-pdf", "person-page-unlinked"].includes(proof.documentId)));
    assert.deepEqual(persistedResidenceProofs.map(proof => proof.documentId).sort(),
      ["person-page-pdf", "person-page-unlinked"], "les deux provenances individuelles sont écrites après Enregistrer Personne");
    assert.ok(persistedResidenceProofs.every(proof => proof.relation === "supports"),
      "R55 : Confirme est effectivement persisté pour chaque justificatif contextuel");
    assert.ok(persistedResidenceProofs.some(proof => proof.interpretation?.includes("Registre consulté")),
      "le commentaire propre au registre est conservé après écriture");
    assert.ok(persistedResidenceProofs.some(proof => proof.interpretation?.includes("Lecture incertaine à contrôler")),
      "le commentaire propre au document bibliothèque non associé est conservé après écriture");
    const restoredResearch = await page.locator("#personPageResearch").innerText();
    assert.match(restoredResearch, /Résidence\s*:\s*Orino[\s\S]*Registre PDF historique/,
      "la valeur et la provenance du registre sont relues dans la fiche Personne après sauvegarde (R88-B : libellé du fait)");
    assert.match(restoredResearch, /Résidence\s*:\s*Varese[\s\S]*Document sans lien/,
      "la valeur et la provenance du document initialement non associé sont relues dans la fiche Personne après sauvegarde");
    const r65PersonProofId = await page.evaluate(() => window.__personPageTest.r65CreatedProofId());
    assert.ok(r65PersonProofId, "R65 : preuve issue du document bibliothèque retrouvée par identité");
    assert.equal(await page.locator(`#personPageResearch [data-view-proof="${r65PersonProofId}"]`).count(), 1,
      "R65 : après Enregistrer, la première personne voit la nouvelle preuve dans Recherches");
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-kind="residence"] .life-entry-attestation-count').innerText(),
      "4 justificatifs",
      "R71/R58 : le compteur reflète les deux attestations historiques ET les deux provenances enregistrées — la liste accessible présente les quatre mêmes justificatifs");
    await page.evaluate(() => window.__personPageTest.seedR65IndependentRelation());
    await page.evaluate(() => window.__personPageTest.renderDocumentDetails("person-page-unlinked"));
    assert.deepEqual(await page.locator(".document-unified-people [data-unified-person]").evaluateAll(nodes => nodes.map(node => node.dataset.unifiedPerson).sort()),
      ["person-page-a", "person-page-c"],
      "R65 : la fiche du document initialement non associé montre les deux personnes, une fois chacune");
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
    assert.equal(await page.locator(`#personPageResearch [data-view-proof="synthetic-r65-independent-lina"]`).count(), 1,
      "R62/R65 : l’autre personne voit son lien indépendant dans sa fiche");
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-a"));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const r65RemoveAction = page.locator(`#personGenealogyEvidenceSection [data-remove-person-proof="${r65PersonProofId}"]`);
    assert.equal(await r65RemoveAction.count(), 1, "R58/R62 : le lien ajouté est gérable dans le brouillon Personne");
    await r65RemoveAction.click();
    assert.equal(await page.locator(`#personGenealogyEvidenceSection [data-edit-genealogy-proof="${r65PersonProofId}"]`).count(), 0,
      "R58 : le retrait synchronise immédiatement le fait et Recherches");
    assert.equal(await page.evaluate(id => window.__personPageTest.r65ProofStatus(id), r65PersonProofId), "active",
      "R62 : l’Annuler préparé ne modifie pas le statut avant sauvegarde");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator(`#personPageResearch [data-view-proof="${r65PersonProofId}"]`).count(), 1,
      "R58/R62 : Annuler restaure le lien de la première personne");
    assert.equal(await page.locator(`#personPageResearch [data-view-proof="synthetic-r65-independent-lina"]`).count(), 0,
      "R62 : le lien indépendant de l’autre personne n’est pas fusionné dans la fiche Ada");
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
    assert.equal(await page.locator('#personPageResearch [data-view-proof="synthetic-r65-independent-lina"]').count(), 1,
      "R62 : le lien indépendant de Lina demeure visible après Annuler");
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-a"));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator(`#personGenealogyEvidenceSection [data-remove-person-proof="${r65PersonProofId}"]`).click();
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    const r65Snapshot = await page.evaluate(() => window.__personPageTest.r65SaveSnapshot());
    assert.equal(r65Snapshot.documents.find(item => item.id === "person-page-unlinked")?.personIds.length, 0,
      "R65 : aucune copie de l’association induite dans documents.personIds");
    const r65Reloaded = await page.evaluate(() => window.__personPageTest.r65ReloadSnapshot("person-page-a"));
    assert.equal(r65Reloaded.documentExists, true, "R65 : le document original survit à la réhydratation synthétique");
    assert.ok(r65Reloaded.proofStatuses.some(item => item.id === r65PersonProofId && item.status === "historical"),
      "R62 : Enregistrer puis recharger archive seulement la preuve retirée");
    assert.ok(r65Reloaded.proofStatuses.some(item => item.id === "synthetic-r65-independent-lina" && item.status === "active"
      && item.personIds.includes("person-page-c")),
    "R62/R65 : le lien indépendant et l’autre personne sont conservés dans l’état réhydraté");
    assert.equal(await page.locator(`#personPageResearch [data-view-proof="${r65PersonProofId}"]`).count(), 0,
      "R58/R62 : la preuve retirée n’est plus dans Recherches de la première personne");
    await page.evaluate(() => window.__personPageTest.renderDocumentDetails("person-page-unlinked"));
    assert.deepEqual(await page.locator(".document-unified-people [data-unified-person]").evaluateAll(nodes => nodes.map(node => node.dataset.unifiedPerson)),
      ["person-page-c"], "R65 : après réhydratation, la fiche Document conserve seulement la personne liée indépendamment");
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-a"));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    await page.locator('[data-journey-edit^="residence:"]').click();
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    assert.equal(await page.locator("#personJourneyEntryTitle").innerText(), "Modifier une résidence", "titre de la modale en édition");
    assert.equal(await page.locator("#personJourneyEntryDialog .person-journey-entry-note").count(), 0, "aucun message contextuel en modification");
    assert.equal(await page.inputValue("#journeyPlace"), "Orino", "champs préremplis depuis l’enregistrement existant");
    await page.fill("#journeyAddress", "Brouillon à abandonner");
    const journeyExitIndex = dialogMessages.length;
    await page.locator('#personJourneyEntryDialog [data-journey-cancel]').click();
    for (let i = 0; i < 60 && dialogMessages.length === journeyExitIndex; i++) await page.waitForTimeout(50);
    assert.match(dialogMessages[journeyExitIndex] || "", /Abandonner les modifications/, "la fermeture confirme l’abandon du formulaire détaillé");
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.evaluate(() => window.__personPageTest.seedR62ResidenceProof());
    const r62CancelMentions = await page.evaluate(() => window.__personPageTest.mentionSyncState().records);
    const r62CancelWrites = await page.evaluate(() => window.__businessCommandWrites || 0);
    await page.locator('#personPageDetailedJourney [data-journey-attestation-delete]').first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost")?.hidden === false);
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].attestations.length, 1, "R62 : retrait préparé visible sous le fait");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="synthetic-r62-residence-proof"]').count(), 0,
      "R62 : la preuve retirée disparaît immédiatement de Recherches");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62ProofStatus()), "active",
      "R62 : le retrait annulable ne modifie pas le statut officiel");
    assert.equal(await page.evaluate(() => window.__businessCommandWrites || 0), r62CancelWrites,
      "R62 : aucun écrit officiel avant Enregistrer");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].attestations.length, 2, "R62 : Annuler restaure le justificatif historique retiré");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62ProofStatus()), "active",
      "R62 : Annuler restaure la preuve active et son lien");
    assert.ok(await page.locator('#personPageResearch [data-view-proof="synthetic-r62-residence-proof"]').count() > 0,
      "R62 : le justificatif restauré redevient consultable dans Recherches");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R62 : Annuler ne modifie pas le document original");
    assert.deepEqual(await page.evaluate(() => window.__personPageTest.mentionSyncState().records), r62CancelMentions,
      "R62/R04 : les mentions documentaires restent indépendantes du brouillon de retrait");
    await page.evaluate(() => window.__personPageTest.removeR62SyntheticProof());
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].address || "", "", "la saisie détaillée non enregistrée n’est pas sauvegardée implicitement");
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-add], #personPageDetailedJourney [data-journey-edit], #personPageDetailedJourney [data-journey-delete], #personPageDetailedJourney [data-journey-attestation-add], #personPageDetailedJourney [data-journey-attestation-edit], #personPageDetailedJourney [data-journey-attestation-delete]').count(), 0, "actions et attestations en lecture seule masquées");
    assert.equal(await page.locator('#personPageDetailedJourney [data-journey-open-source]').count(), 0, "les attestations du nouveau formulaire ne portent plus de référence de source");
    assert.equal(await page.locator('#personPageDetailedJourney [data-view-proof]').count(), 1,
      "R58/R62 : le Parcours ne conserve que la preuve contextuelle encore active après retrait et réhydratation");
    assert.equal(await page.locator('#personPageResearch [data-view-proof]').count(), 2,
      "R58/R62 : la preuve historique préexistante et la provenance contextuelle encore active restent visibles");
    const titleColors = await page.evaluate(() => {
      const title = document.querySelector("#personPageDetailedJourney .life-entry-title");
      const reference = document.querySelector("#personPageFamily .person-detail-relative-link");
      return {
        titleCount: document.querySelectorAll("#personPageDetailedJourney .life-entry-title").length,
        titleColor: title ? getComputedStyle(title).color : "absent",
        referenceColor: reference ? getComputedStyle(reference).color : "absent"
      };
    });
    assert.ok(titleColors.titleCount > 0, "cartes Événements de vie présentes en consultation");
    assert.equal(titleColors.titleColor, "rgb(40, 75, 63)", "titre des cartes en couleur de marque");
    assert.equal(titleColors.titleColor, titleColors.referenceColor, "titre aligné sur la couleur des noms Parents");
    const consultedAttestations = page.locator('#personPageDetailedJourney [data-journey-kind="residence"]');
    assert.equal(await consultedAttestations.locator(".life-attestation").count(), 2, "les deux attestations legacy demeurent intactes après les annulations");
    assert.match(await consultedAttestations.innerText(), /3 justificatifs/, "R71 : l’annulation conserve les deux attestations historiques et le justificatif actif restant, sans résidu");

    /* Consultation du document depuis Personne, puis retour. */
    await page.locator('#personPageDocuments [data-view-document="person-page-document"]').first().click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, undefined, { timeout: 10000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, undefined, { timeout: 10000 });

    /* Profession et événement ponctuel indépendants. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForFunction(() => document.querySelectorAll("#personForm [data-person-date-control]").length === 2);
      for (const kind of ["birth", "death"]) {
        for (const dateType of ["exact", "year", "about", "between", "unknown"]) {
          await page.locator(`#personForm [data-date-prefix="${kind}"][data-date-type="${dateType}"]`).evaluate(button => button.click());
          const layout = await page.locator(`#personForm [data-date-control="${kind}"]`).evaluate(control => {
            const group = control.parentElement;
            const groupBox = group.getBoundingClientRect();
            const style = getComputedStyle(group);
            const insetLeft = Number.parseFloat(style.paddingLeft) || 0;
            const insetRight = Number.parseFloat(style.paddingRight) || 0;
            const elements = [
              ...group.querySelectorAll(".date-type-switch, .date-value-panel:not([hidden]), .life-place, .major-event-attestation-control")
            ].filter(element => element.getBoundingClientRect().height > 0);
            const fields = [...group.querySelectorAll(".date-value-panel:not([hidden]) .field, .life-place .field")]
              .filter(field => field.getBoundingClientRect().height > 0);
            const placeBox = group.querySelector(".life-place .field").getBoundingClientRect();
            const placeStyle = getComputedStyle(group.querySelector(".life-place .field"));
            const fieldMetrics = field => {
              const visualControl = field.closest("[data-person-date-control]");
              const frame = visualControl || field;
              const visual = visualControl?.querySelector("[data-person-date-visual]") || field;
              const box = frame.getBoundingClientRect();
              const frameStyle = getComputedStyle(frame);
              const fieldStyle = getComputedStyle(visual);
              return {
                left: box.left, right: box.right, width: box.width, height: box.height,
                type: field.getAttribute("type"), textAlign: fieldStyle.textAlign,
                lineHeight: fieldStyle.lineHeight, paddingLeft: fieldStyle.paddingLeft,
                paddingRight: fieldStyle.paddingRight, paddingTop: fieldStyle.paddingTop,
                paddingBottom: fieldStyle.paddingBottom, borderRadius: frameStyle.borderTopLeftRadius,
                borderWidth: frameStyle.borderTopWidth,
                valueText: visualControl ? visual.textContent : field.value
              };
            };
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              groupLeft: groupBox.left + insetLeft,
              groupRight: groupBox.right - insetRight,
              elements: elements.map(element => { const box = element.getBoundingClientRect(); return { left: box.left, right: box.right }; }),
              fields: fields.map(fieldMetrics),
              place: { ...fieldMetrics(group.querySelector(".life-place .field")), left: placeBox.left, right: placeBox.right, textAlign: placeStyle.textAlign }
            };
          });
          assert.ok(layout.overflow <= 1, `${width}px : ${kind}/${dateType} sans débordement horizontal`);
          assert.ok(layout.elements.every(element => element.left >= layout.groupLeft - 1 && element.right <= layout.groupRight + 1), `${width}px : ${kind}/${dateType} contenus dans la carte`);
          assert.ok(layout.fields.every(field => field.width > 0 && field.left >= layout.groupLeft - 1 && field.right <= layout.groupRight + 1), `${width}px : champs ${kind}/${dateType} entièrement accessibles`);
          const dateFields = layout.fields.filter(field => field.type);
          assert.ok(dateFields.every(field => Math.abs(field.left - layout.place.left) <= 1 && Math.abs(field.right - layout.place.right) <= 1), `${width}px : ${kind}/${dateType} partage les limites horizontales du champ Lieu`);
          assert.ok(dateFields.every(field => Math.abs(field.height - layout.place.height) <= 1), `${width}px : ${kind}/${dateType} à la hauteur du champ Lieu`);
          assert.ok(dateFields.every(field => field.paddingLeft === layout.place.paddingLeft && field.paddingRight === layout.place.paddingRight && field.paddingTop === layout.place.paddingTop && field.paddingBottom === layout.place.paddingBottom), `${width}px : ${kind}/${dateType} reprend le retrait du champ Lieu`);
          assert.ok(dateFields.every(field => field.lineHeight === layout.place.lineHeight && field.borderRadius === layout.place.borderRadius && field.borderWidth === layout.place.borderWidth), `${width}px : ${kind}/${dateType} garde le centrage vertical et le style du champ Lieu`);
          assert.ok(dateFields.every(field => ["left", "start"].includes(field.textAlign)), `${width}px : ${kind}/${dateType} aligné à gauche`);
        }
      }
      await page.locator('#personForm [data-date-prefix="birth"][data-date-type="year"]').evaluate(button => button.click());
      await page.locator('#personForm [data-date-prefix="death"][data-date-type="year"]').evaluate(button => button.click());
      const variants = await page.evaluate(() => {
        const container = document.querySelector("#personNameVariantsSection .person-name-variants-add");
        const kind = document.getElementById("nameVariantKind").getBoundingClientRect();
        const value = document.getElementById("nameVariantValue").getBoundingClientRect();
        const button = document.getElementById("addNameVariantBtn").getBoundingClientRect();
        const box = container.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          kind, value, button, box,
          stacked: value.top >= kind.bottom - 1,
          buttonCentered: Math.abs((button.left + button.right) / 2 - (box.left + box.right) / 2) <= 2,
          buttonBelow: button.top >= Math.max(kind.bottom, value.bottom) - 1
        };
      });
      assert.ok(variants.overflow <= 1, `${width}px : variantes sans débordement horizontal`);
      assert.ok(variants.kind.width > 0 && variants.value.width > 0, `${width}px : les deux champs restent accessibles`);
      assert.equal(variants.stacked, true, `${width}px : variantes empilées verticalement`);
      assert.ok(variants.buttonCentered && variants.buttonBelow, `${width}px : bouton Ajouter centré sous les champs`);
      const majorCtas = await page.evaluate(() => ["birth", "death"].map(kind => {
        const group = document.getElementById(`${kind}AttestationControl`).parentElement.getBoundingClientRect();
        const control = document.getElementById(`${kind}AttestationControl`).getBoundingClientRect();
        const button = document.querySelector(`#${kind}AttestationControl .life-attestation-add`).getBoundingClientRect();
        return { centerDiff: Math.abs((control.left + control.right) / 2 - (group.left + group.right) / 2), buttonVisible: button.width > 0 && button.height > 0 };
      }));
      assert.ok(majorCtas.every(item => item.buttonVisible && item.centerDiff <= 2), `${width}px : CTA d’attestation Naissance/Décès centrés`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.waitForFunction(() => document.querySelectorAll("#personForm [data-person-date-control]").length === 0);
    assert.equal(await page.locator("#personNameVariantsSection .person-name-variants-add").evaluate(element => getComputedStyle(element).display), "flex", "retour à la disposition desktop d’origine");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#personPageDetailedJourney [data-journey-add="profession"]').click();
    await page.fill("#journeyLabel", "Agriculteur");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    const mobileJourneyButtons = await page.locator("#personPageDetailedJourney .life-journey-column-head > .btn").evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const title = button.closest(".life-journey-column-head").querySelector("h4").getBoundingClientRect();
      return {
        label: button.innerText.trim(),
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        right: Math.round(box.right),
        titleTop: Math.round(title.top),
        titleBottom: Math.round(title.bottom),
        headRightGap: Math.round(button.closest(".life-journey-column-head").getBoundingClientRect().right - box.right),
        height: Math.round(box.height),
        color: style.color,
        background: style.backgroundColor,
        border: style.borderTopColor,
        radius: style.borderTopLeftRadius,
        fontSize: style.fontSize,
        padding: style.paddingLeft
      };
    }));
    assert.deepEqual(mobileJourneyButtons.map(button => button.label), ["Ajouter", "Ajouter", "Ajouter"], "libellés mobiles harmonisés");
    assert.ok(mobileJourneyButtons.every(button => button.top < button.titleBottom && button.bottom > button.titleTop && button.right <= 390), "CTA alignés sur la ligne du titre, sans débordement horizontal");
    assert.ok(mobileJourneyButtons.every(button => button.headRightGap <= 2), "les trois CTA principaux sont à droite du titre sur mobile");
    assert.ok(mobileJourneyButtons.every(button => button.color === "rgb(40, 75, 63)"), "texte vert foncé sur les CTA mobiles");
    const referenceMobileCta = await page.locator("#linkDocumentBtn").evaluate(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return { height: Math.round(box.height), background: style.backgroundColor, border: style.borderTopColor, radius: style.borderTopLeftRadius, fontSize: style.fontSize, padding: style.paddingLeft };
    });
    for (const button of mobileJourneyButtons) {
      assert.equal(button.height, referenceMobileCta.height, "hauteur mobile identique à « Ajouter un document »");
      assert.equal(button.background, referenceMobileCta.background, "fond mobile identique au CTA de référence");
      assert.equal(button.border, referenceMobileCta.border, "bordure mobile identique au CTA de référence");
      assert.equal(button.radius, referenceMobileCta.radius, "rayon mobile identique au CTA de référence");
      assert.equal(button.fontSize, referenceMobileCta.fontSize, "police mobile identique au CTA de référence");
      assert.equal(button.padding, referenceMobileCta.padding, "padding mobile identique au CTA de référence");
    }
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, "édition mobile sans débordement horizontal");

    /* Largeurs mobiles représentatives : CTA dans l'en-tête et aucun débordement. */
    for (const narrowWidth of [375, 320]) {
      await page.setViewportSize({ width: narrowWidth, height: 844 });
      await page.waitForTimeout(120);
      const narrow = await page.evaluate(() => {
        const footer = document.querySelector("#personPageDetailedJourney .life-entry-card .life-entry-actions");
        const box = footer.getBoundingClientRect();
        const add = footer.querySelector(".life-attestation-add");
        const addBox = add.getBoundingClientRect();
        const trashBox = footer.querySelector(".life-delete-icon").getBoundingClientRect();
        const head = document.querySelector("#personPageDetailedJourney .life-journey-column-head");
        const headBox = head.getBoundingClientRect();
        const headBtn = head.querySelector(":scope > .btn").getBoundingClientRect();
        const headTitle = head.querySelector("h4").getBoundingClientRect();
        const headers = [...document.querySelectorAll("#personPageDetailedJourney .life-journey-column-head")].map(item => {
          const title = item.querySelector("h4").getBoundingClientRect();
          const button = item.querySelector(":scope > .btn").getBoundingClientRect();
          const bounds = item.getBoundingClientRect();
          return { sameLine: button.top < title.bottom && button.bottom > title.top, rightGap: Math.round(bounds.right - button.right) };
        });
        return {
          footerHeight: Math.round(box.height),
          addRightGap: Math.round(box.right - addBox.right),
          addUnclipped: add.scrollWidth <= add.clientWidth + 1 && add.scrollHeight <= add.clientHeight + 1,
          trashWidth: Math.round(trashBox.width),
          headRightGap: Math.round(headBox.right - headBtn.right),
          headSameLine: headBtn.top < headTitle.bottom && headBtn.bottom > headTitle.top,
          headers,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        };
      });
      assert.ok(narrow.footerHeight <= 60, `${narrowWidth} px : les trois actions tiennent sur une seule ligne`);
      assert.ok(narrow.addRightGap <= 2, `${narrowWidth} px : Ajouter un justificatif aligné à droite`);
      assert.equal(narrow.addUnclipped, true, `${narrowWidth} px : libellé entier, sans troncature ni rognage`);
      assert.ok(narrow.trashWidth >= 44, `${narrowWidth} px : poubelle conservée à 44 px`);
      assert.ok(narrow.headSameLine && narrow.headRightGap <= 2, `${narrowWidth} px : CTA de catégorie sur la ligne du sous-titre, à droite`);
      assert.ok(narrow.headers.length === 3 && narrow.headers.every(header => header.sameLine && header.rightGap <= 2), `${narrowWidth} px : les trois catégories gardent leur CTA lisible sur la même ligne`);
      assert.ok(narrow.pageOverflow <= 1, `${narrowWidth} px : aucun débordement horizontal`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    await page.fill("#journeyPlace", "Mon");
    await page.waitForSelector(".location-suggestion:visible");
    await page.locator(".location-suggestion:visible").first().evaluate(option => {
      option.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch", pointerId: 1 }));
      option.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.equal(await page.inputValue("#journeyCountry"), "Italie", "pays GeoNames renseigné par sélection tactile");
    await page.locator('[data-journey-date-type="about"]').click();
    await page.fill("#journeyDateAbout", "1895");
    await page.locator('[data-journey-save="profession"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    await page.locator('#personPageDetailedJourney [data-journey-add="event"]').click();
    await page.selectOption("#journeyEventKind", "census");
    assert.equal(await page.locator("#journeyLabel").evaluate(input => input.closest("label").innerText.trim()), "Intitulé", "intitulé facultatif sans astérisque");
    await page.fill("#journeyLabel", "Recensement de Biella");
    await page.fill("#journeyPlace", "Lieu historique sans suggestion");
    await page.locator('[data-journey-date-type="year"]').click();
    await page.fill("#journeyDateYear", "1901");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.professions.length, 1, "profession enregistrée");
    assert.equal(journey.professions[0].label, "Agriculteur");
    assert.equal(journey.professions[0].region, "Varese, Lombardia", "région associée à la profession");
    assert.equal(journey.professions[0].country, "Italie", "pays associé à la profession");
    assert.equal(journey.lifeEvents.length, 1, "événement enregistré");
    assert.equal(journey.lifeEvents[0].kind, "census");
    assert.equal(journey.lifeEvents[0].place, "Lieu historique sans suggestion", "saisie libre conservée sans suggestion géographique");
    assert.match(await page.locator("#personPageDetailedJourney").innerText(), /Agriculteur/);
    assert.match(await page.locator("#personPageDetailedJourney").innerText(), /Recensement de Biella/);
    const eventCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="event"]');
    const eventRow = page.locator('#personPageDetailedJourney [data-journey-kind="event"]');
    assert.match(await eventRow.locator(".life-entry-summary").innerText(), /Recensement · Recensement de Biella · 1901/, "intitulé distinct restitué après le type");
    assert.doesNotMatch(await eventRow.locator(".life-entry-summary").innerText(), /Lieu historique sans suggestion/, "lieu absent du résumé fermé de l’événement");
    assert.equal(await eventRow.locator(".life-entry-chevron").count(), 1, "lieu seul suffisant pour afficher un chevron de dépliage");
    assert.match(await eventRow.locator(".life-entry-body").innerText(), /Lieu\s+Lieu historique sans suggestion/i, "lieu visible dans le panneau événement ouvert");
    await eventRow.locator("summary").click();
    assert.equal(await eventRow.evaluate(details => details.open), false, "panneau événement replié au clic");
    assert.equal(await eventCard.locator('[data-journey-attestation-add]').count(), 1, "pied d’actions disponible événement replié");
    await eventCard.locator('[data-journey-edit^="event:"]').click();
    await page.fill("#journeyPlace", "Var");
    await page.waitForSelector(".location-suggestion:visible");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.equal(await page.inputValue("#journeyRegion"), "Province de Varese, Lombardie", "régions GeoNames disponibles dans le formulaire événement");
    assert.equal(await page.inputValue("#journeyCountry"), "Italie", "pays GeoNames conservé dans les données événement");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.lifeEvents[0].place, "Varese");
    assert.equal(journey.lifeEvents[0].countryCode, "ITA", "code ISO alpha-3 stocké à la suite d'une sélection GeoNames fiable");
    assert.equal(journey.lifeEvents[0].region, "Province de Varese, Lombardie", "région source conservée sans modification");
    assert.match(await eventRow.locator(".life-entry-body").innerText(), /Lieu\s+Varese, Lombardie \(ITA\)/i, "lieu compact visible dans les détails ouverts");
    assert.doesNotMatch(await eventRow.locator(".life-entry-summary").innerText(), /Varese/, "lieu masqué dans l’en-tête même lorsque les détails sont ouverts");
    const mobileCardFooters = await page.locator("#personPageDetailedJourney .life-entry-card").evaluateAll(cards => cards.map(card => {
      const footer = card.querySelector(":scope > .life-entry-actions");
      const expandable = card.querySelector(":scope > details.life-entry");
      const add = footer?.querySelector(".life-attestation-add");
      const footerBox = footer?.getBoundingClientRect();
      const addBox = add?.getBoundingClientRect();
      return {
        footerInside: Boolean(footer && footer.parentElement === card),
        footerLast: Boolean(footer && card.lastElementChild === footer),
        actionOrder: footer ? [...footer.children].map(button => button.hasAttribute("data-journey-attestation-add") ? "attestation" : button.hasAttribute("data-journey-delete") ? "delete" : button.hasAttribute("data-journey-edit") ? "edit" : "other") : [],
        footerHeight: footerBox ? Math.round(footerBox.height) : 0,
        addRightGap: footerBox && addBox ? Math.round(footerBox.right - addBox.right) : 999,
        expandable: Boolean(expandable)
      };
    }));
    assert.ok(mobileCardFooters.length >= 3 && mobileCardFooters.every(card => card.footerInside && card.footerLast), "les trois catégories ont un pied d’actions en dernier dans la bordure de carte");
    assert.ok(mobileCardFooters.every(card => !card.footer || card.actionOrder.join(",") === "edit,delete,attestation"), "ordre commun des actions dans les trois catégories");
    assert.ok(mobileCardFooters.length >= 3 && mobileCardFooters.every(card => card.footerHeight <= 60 && card.addRightGap <= 2), "Résidences, Professions et Événements : une seule ligne, Ajouter un justificatif à droite");
    await eventRow.locator("summary").click();
    assert.equal(await eventRow.evaluate(details => details.open), false, "panneau événement replié sans retirer son pied d’actions");
    assert.equal(await eventCard.locator("[data-journey-attestation-add]").count(), 1, "ajout d’attestation reste accessible carte fermée");
    await eventCard.locator('[data-journey-attestation-add]').click();
    assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true, "Événement de vie : l’ajout ouvre la modale");
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    const beforeEventCollectionCancel = await page.evaluate(() => window.__personPageTest.integritySnapshot());
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const afterEventCollectionCancel = await page.evaluate(() => window.__personPageTest.integritySnapshot());
    assert.deepEqual(persistentSnapshot(afterEventCollectionCancel), persistentSnapshot(beforeEventCollectionCancel),
      "annuler une collecte depuis un événement ne crée pas d’écriture persistante");
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.lifeEvents[0].attestations.length, 0, "la collecte annulée ne crée pas d’attestation legacy");
    assert.equal(await eventRow.locator(".life-attestation").count(), 0, "aucun détail documentaire résiduel sur la carte");
    await page.setViewportSize({ width: 1280, height: 900 });
    const editJourneyWithData = await page.locator("#personPageDetailedJourney").evaluate(section => {
      const columns = [...section.querySelectorAll(".life-journey-column")];
      const lefts = columns.map(column => Math.round(column.getBoundingClientRect().left));
      const collisions = columns.filter(column => {
        const head = column.querySelector(".life-journey-column-head");
        return head.querySelector("h4").getBoundingClientRect().right > head.querySelector(":scope > .btn").getBoundingClientRect().left + 1;
      }).length;
      return { distinctColumns: new Set(lefts).size, texts: columns.map(column => column.innerText), collisions };
    });
    assert.equal(editJourneyWithData.distinctColumns, 3, "trois colonnes desktop en modification avec données");
    assert.match(editJourneyWithData.texts[0], /Orino/, "résidence dans la colonne desktop dédiée");
    assert.match(editJourneyWithData.texts[1], /Agriculteur/, "profession dans la colonne desktop dédiée");
    assert.match(editJourneyWithData.texts[2], /Recensement de Biella/, "événement dans la colonne desktop dédiée");
    assert.equal(editJourneyWithData.collisions, 0, "aucun chevauchement CTA/titre en desktop avec données");
    await page.setViewportSize({ width: 390, height: 844 });
    await eventCard.locator('[data-journey-edit^="event:"]').click();
    await page.fill("#journeyLabel", "  RECENSEMENT  ");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.lifeEvents[0].label, "  RECENSEMENT  ", "valeur historique conservée sans normalisation en écriture");
    assert.match(await eventRow.locator(".life-entry-summary").innerText(), /^Recensement · 1901/, "intitulé identique au type omis du rendu");
    await eventCard.locator('[data-journey-edit^="event:"]').click();
    await page.fill("#journeyLabel", "");
    await page.fill("#journeyPlace", "");
    await page.fill("#journeyRegion", "");
    await page.fill("#journeyCountry", "");
    await page.locator('[data-journey-save="event"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.lifeEvents[0].label, "", "intitulé vide enregistré sans valeur automatique");
    assert.match(await eventRow.locator(".life-entry-summary").innerText(), /^Recensement · 1901/, "titre de l’événement sans intitulé");
    assert.equal(await eventRow.locator(".life-entry-place").count(), 0, "aucune ligne de lieu vide");
    assert.equal(await eventRow.locator(".life-entry-chevron").count(), 0, "aucun chevron sur l’événement sans détail");
    assert.equal(await eventRow.locator(".life-entry-body").count(), 0, "aucune zone vide sur l’événement sans détail");
    assert.equal(await eventCard.locator("[data-journey-edit], [data-journey-delete], [data-journey-attestation-add]").count(), 3, "actions disponibles dans le pied de carte même sans détails");
    const mobileJourneyDataLayout = await page.locator("#personPageDetailedJourney").evaluate(section => {
      const columns = [...section.querySelectorAll(".life-journey-column")];
      const lefts = columns.map(column => Math.round(column.getBoundingClientRect().left));
      return { singleColumn: lefts.every(left => left === lefts[0]), texts: columns.map(column => column.innerText) };
    });
    assert.equal(mobileJourneyDataLayout.singleColumn, true, "une colonne sur mobile avec données");
    assert.match(mobileJourneyDataLayout.texts[0], /Orino/, "résidence dans sa colonne");
    assert.match(mobileJourneyDataLayout.texts[1], /Agriculteur/, "profession dans sa colonne");
    assert.match(mobileJourneyDataLayout.texts[2], /Recensement · 1901/, "événement sans intitulé restitué par type et date dans sa colonne");

    /* Annulation d'une modification non enregistrée : confirmation, aucune écriture. */
    await page.locator('[data-journey-edit^="residence:"]').click();
    await page.fill("#journeyAddress", "12, rue des Forges");
    const cancelIndex = dialogMessages.length;
    await page.locator("[data-journey-cancel]").click();
    for (let i = 0; i < 60 && dialogMessages.length === cancelIndex; i++) await page.waitForTimeout(50);
    assert.match(dialogMessages[cancelIndex] || "", /Abandonner les modifications/, "confirmation avant abandon");
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].address || "", "", "annulation : aucune modification enregistrée");
    assert.ok(!(await page.locator("#personJourneyEntryDialog [data-journey-form]").isVisible()), "formulaire fermé après annulation");

    /* Édition effective d'une entrée. */
    await page.locator('[data-journey-edit^="residence:"]').click();
    await page.fill("#journeyRegion", "Varese (VA)");
    await page.locator('[data-journey-save="residence"]').click();
    await page.waitForFunction(() => !document.querySelector("#personJourneyEntryDialog [data-journey-form]"), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].region, "Varese (VA)", "modification enregistrée");

    /* Suppression individuelle d'une attestation. */
    await page.evaluate(() => window.__personPageTest.seedR62ResidenceProof());
    await page.evaluate(() => window.__personPageTest.seedR62IndependentAssertion());
    const r62IndependentBefore = await page.evaluate(() => window.__personPageTest.r62IndependentAssertionVisible());
    assert.equal(r62IndependentBefore, true,
      `R62 : l’information autonome relevée dans le document est visible avant le retrait (${JSON.stringify(await page.evaluate(() => window.__personPageTest.r62AssertionDiagnostic()))})`);
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="person-page-proof"]').count(), 1,
      "R62 : un autre justificatif actif du même document reste associé au fait de naissance");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="synthetic-r62-autonomous-proof"]').count(), 1,
      "R62 : le justificatif autonome sans factId est visible avant le retrait");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="synthetic-r62-residence-proof"]').count(), 1,
      "R62 : la preuve active liée au justificatif de résidence est visible avant retrait");
    const r62MentionBaseline = await page.evaluate(() => window.__personPageTest.mentionSyncState().records);
    const r62AssertionBaseline = await page.evaluate(() => window.__personPageTest.r62AssertionSnapshot());
    const r62WriteBaseline = await page.evaluate(() => window.__businessCommandWrites || 0);
    const attestationIndex = dialogMessages.length;
    await page.locator('#personPageDetailedJourney [data-journey-attestation-delete]').first().click();
    for (let i = 0; i < 60 && dialogMessages.length === attestationIndex; i++) await page.waitForTimeout(50);
    assert.match(dialogMessages[attestationIndex] || "", /Supprimer cette attestation.*document original restera disponible/,
      "la confirmation précise l’attestation retirée et préserve explicitement le document original");
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences[0].attestations.length, 1, "attestation retirée seule");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="synthetic-r62-residence-proof"]').count(), 0,
      "R62 : le justificatif rattaché disparaît immédiatement de Recherches dans le brouillon");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62ProofStatus()), "active",
      "R62 : aucune modification officielle de la preuve n’a lieu avant Enregistrer");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62IndependentAssertionVisible()), true,
      "R62 : retirer la preuve du fait ne masque pas l’information autonome relevée");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="person-page-proof"]').count(), 1,
      "R62 : le justificatif du fait indépendant reste visible dans le brouillon");
    assert.equal(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="synthetic-r62-autonomous-proof"]').count(), 1,
      "R62 : le justificatif autonome du même document reste visible pendant le retrait");
    assert.equal(await page.evaluate(() => window.__businessCommandWrites || 0), r62WriteBaseline,
      "R62 : le retrait en brouillon ne déclenche aucune écriture documentaire");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R62 : le document original n’est pas supprimé");
    assert.deepEqual(await page.evaluate(() => window.__personPageTest.mentionSyncState().records), r62MentionBaseline,
      "R62/R04 : les mentions documentaires indépendantes restent inchangées");

    /* Une résidence avec attestation n'est pas supprimée : expliquer et conserver l'historique. */
    const residenceIndex = dialogMessages.length;
    await page.locator('[data-journey-delete^="residence:"]').click();
    await page.waitForFunction(() => document.getElementById("toastMessage")?.textContent.includes("Suppression bloquée"));
    assert.equal(dialogMessages.length, residenceIndex, "aucune confirmation ne propose de supprimer les attestations avec la résidence");
    assert.match(await page.locator("#toastMessage").innerText(), /contient des attestations qui ne peuvent pas encore être conservées séparément/);
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.residences.length, 1, "la résidence est conservée après le refus");
    assert.equal(journey.residences[0].attestations.length, 1, "l'attestation restante est conservée après le refus");

    /* Suppression indépendante de l'événement. */
    const eventIndex = dialogMessages.length;
    await page.locator('[data-journey-delete^="event:"]').click();
    for (let i = 0; i < 60 && dialogMessages.length === eventIndex; i++) await page.waitForTimeout(50);
    assert.match(dialogMessages[eventIndex] || "", /Supprimer cet événement/, "confirmation de suppression d'événement");
    await page.waitForFunction(() => !document.querySelector('#personPageDetailedJourney [data-journey-delete^="event:"]'), undefined, { timeout: 5000 });
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.lifeEvents.length, 0, "événement supprimé seul");
    assert.equal(journey.professions.length, 1, "profession intacte après suppressions");
    assert.match(await page.locator("#personPageDetailedJourney").innerText(), /Varese \(VA\)/, "la résidence est toujours visible après le refus");
    await page.fill("#notes", "Note après parcours");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    journey = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(journey.professions.length, 1, "la sauvegarde générale de la fiche conserve les professions");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62ProofStatus()), "historical",
      "R62 : Enregistrer retire définitivement l’association comme preuve active en préservant son historique");
    assert.equal(await page.evaluate(() => window.__personPageTest.r62IndependentAssertionVisible()), true,
      "R62 : l’information relevée reste visible après Enregistrer");
    assert.deepEqual(await page.evaluate(() => window.__personPageTest.r62AssertionSnapshot()), r62AssertionBaseline,
      "R62 : les assertions documentaires restent intactes après le retrait");
    assert.ok(await page.locator('#personGenealogyEvidenceSection [data-edit-genealogy-proof="person-page-proof"]').count() >= 1,
      "R62 : le justificatif indépendant du document est conservé après Enregistrer");
    assert.ok(await page.locator('#personPageResearch [data-view-proof="synthetic-r62-autonomous-proof"]').count() >= 1,
      "R62 : le justificatif autonome reste visible dans Recherches après Enregistrer");
    await page.evaluate(() => window.__personPageTest.removeR62IndependentAssertion());
    const mobileConsultJourneyWithData = await page.locator("#personPageDetailedJourney").evaluate(section => {
      const columns = [...section.querySelectorAll(".life-journey-column")];
      const lefts = columns.map(column => Math.round(column.getBoundingClientRect().left));
      return { distinctColumns: new Set(lefts).size, texts: columns.map(column => column.innerText), actions: section.querySelectorAll("[data-journey-add], [data-journey-edit], [data-journey-delete]").length };
    });
    assert.equal(mobileConsultJourneyWithData.distinctColumns, 1, "une colonne mobile en consultation avec données");
    assert.match(mobileConsultJourneyWithData.texts[1], /Agriculteur/, "profession visible dans la colonne mobile");
    assert.equal(mobileConsultJourneyWithData.actions, 0, "actions masquées en consultation mobile avec données");
    await page.setViewportSize({ width: 1280, height: 900 });
    const consultationJourneyData = await page.locator("#personPageDetailedJourney").evaluate(section => {
      const columns = [...section.querySelectorAll(".life-journey-column")];
      const lefts = columns.map(column => Math.round(column.getBoundingClientRect().left));
      return {
        distinctColumns: new Set(lefts).size,
        borders: columns.map(column => getComputedStyle(column).borderLeftWidth),
        texts: columns.map(column => column.innerText),
        actionCount: section.querySelectorAll("[data-journey-add], [data-journey-edit], [data-journey-delete], [data-journey-attestation-add], [data-journey-attestation-edit], [data-journey-attestation-delete]").length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.equal(consultationJourneyData.distinctColumns, 3, "trois colonnes desktop avec données");
    assert.deepEqual(consultationJourneyData.borders, ["0px", "1px", "1px"], "séparateurs desktop avec données");
    assert.match(consultationJourneyData.texts[0], /Varese \(VA\)/, "colonne résidences conserve l'entrée avec attestation");
    assert.match(consultationJourneyData.texts[1], /Agriculteur/, "colonne professions avec donnée");
    assert.match(consultationJourneyData.texts[2], /Aucun événement renseigné/, "colonne événements avec état vide");
    assert.equal(consultationJourneyData.actionCount, 0, "aucune action en consultation malgré les données");
    assert.ok(consultationJourneyData.overflow <= 1, "consultation desktop large sans débordement");

    for (const width of [320, 375, 390, 430, 760, 768, 900, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      const layout = await page.evaluate(() => {
        const isVisible = element => !!element && getComputedStyle(element).display !== "none" && element.getBoundingClientRect().height > 0;
        const rect = id => {
          const box = document.getElementById(id).getBoundingClientRect();
          return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
        };
        const desktopBack = document.getElementById("personPageBackBtn");
        const mobileBack = document.getElementById("personPageMobileBackBtn");
        const back = isVisible(desktopBack) ? desktopBack : mobileBack;
        const overview = document.getElementById("personPageOverview");
        const identity = document.getElementById("personPageIdentity");
        const timeline = document.getElementById("personPageTimeline");
        const timelineList = document.querySelector("#personPageTimeline ol");
        const timelineItems = [...timelineList.querySelectorAll(".timeline-jalon")];
        const familyCards = [...document.querySelectorAll("#personPageFamily .relation-person-row")];
        const pdfCard = document.querySelector("#personPageDocuments .person-doc-card--pdf");
        const imageCard = document.querySelector("#personPageDocuments .person-doc-card--image");
        const extensionImageCard = document.querySelector("#personPageDocuments [data-view-document='person-page-image']");
        const unknownCard = document.querySelector("#personPageDocuments .person-doc-card[data-view-document='person-page-unknown']");
        const research = document.querySelector("#personPageResearch .person-detail-research-card[role='button']");
        const header = document.getElementById("topbar");
        const account = document.getElementById("accountMenu");
        const brand = header.querySelector(".brand");
        const activeTab = document.querySelector("#personPageSectionNav [aria-current='location']");
        const personMenu = document.getElementById("personPageActionsMenu");
        const navSeparator = getComputedStyle(document.querySelector("#personPageSectionNav [data-person-page-section]:not(:last-child)"), "::after");
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          viewport: document.documentElement.clientWidth,
          columns: getComputedStyle(document.getElementById("personPageContent")).gridTemplateColumns.split(" ").length,
          backCount: [desktopBack, mobileBack].filter(isVisible).length,
          backHeight: back.getBoundingClientRect().height,
          editHeight: document.getElementById("personPageEditBtn").getBoundingClientRect().height,
          mobileHeader: isVisible(document.getElementById("personPageMobileHeader")),
          overviewDisplay: getComputedStyle(overview).display,
          overviewColumns: getComputedStyle(overview).gridTemplateColumns.split(" ").length,
          overviewOrder: [...overview.children].map(section => section.id),
          identity: rect("personPageIdentity"),
          timeline: rect("personPageTimeline"),
          titleSize: getComputedStyle(document.getElementById("personPageTitle")).fontSize,
          sectionTitleSize: getComputedStyle(identity.querySelector("h3")).fontSize,
          navBackground: getComputedStyle(document.getElementById("personPageSectionNav")).backgroundColor,
          navFlexWrap: getComputedStyle(document.getElementById("personPageSectionNav")).flexWrap,
          navPosition: getComputedStyle(document.getElementById("personPageSectionNav")).position,
          navOverflowX: getComputedStyle(document.getElementById("personPageSectionNav")).overflowX,
          navScrollWidth: document.getElementById("personPageSectionNav").scrollWidth,
          navClientWidth: document.getElementById("personPageSectionNav").clientWidth,
          navBorderTop: getComputedStyle(document.getElementById("personPageSectionNav")).borderTopWidth,
          navBorderBottom: getComputedStyle(document.getElementById("personPageSectionNav")).borderBottomWidth,
          navTop: document.getElementById("personPageSectionNav").getBoundingClientRect().top,
          navBottom: document.getElementById("personPageSectionNav").getBoundingClientRect().bottom,
          navHeight: document.getElementById("personPageSectionNav").getBoundingClientRect().height,
          firstSectionTop: document.querySelector("#personPageContent .person-detail-overview > section").getBoundingClientRect().top,
          portrait: rect("personPagePortrait"),
          headingBox: (() => {
            const boxes = [document.getElementById("personPageTitle"), ...document.querySelectorAll("#personPageEssentials .person-detail-dates")].map(element => element.getBoundingClientRect());
            return { top: Math.min(...boxes.map(box => box.top)), bottom: Math.max(...boxes.map(box => box.bottom)), left: Math.min(...boxes.map(box => box.left)), right: Math.max(...boxes.map(box => box.right)) };
          })(),
          mobileMenuSequence: [...document.querySelectorAll("#personPageMobileActionsMenu > *")].map(node => node.tagName === "HR" ? "SEP" : node.textContent.trim()),
          mobileMenuBorders: [...document.querySelectorAll("#personPageMobileActionsMenu .btn")].map(button => getComputedStyle(button).borderTopWidth),
          familyVisualGap: (() => {
            const copy = document.querySelector("#personPageFamily .relation-person-copy");
            const link = copy.querySelector(".person-detail-relative-link");
            const meta = copy.querySelector(".relation-person-meta");
            const textRect = element => { const range = document.createRange(); range.selectNodeContents(element); const box = range.getBoundingClientRect(); return box; };
            const linkText = textRect(link), metaText = textRect(meta);
            return Math.round((metaText.top - linkText.bottom) * 10) / 10;
          })(),
          navSeparator: { content: navSeparator.content, width: Number.parseFloat(navSeparator.width), height: Number.parseFloat(navSeparator.height) },
          activeTabBackground: getComputedStyle(activeTab).backgroundColor,
          navTabStyle: { size: getComputedStyle(activeTab).fontSize, weight: getComputedStyle(activeTab).fontWeight },
          backTop: rect("personPageBackBtn").top,
          backBottom: rect("personPageBackBtn").bottom,
          heroTop: document.querySelector(".person-detail-hero").getBoundingClientRect().top,
          heroBottom: document.querySelector(".person-detail-hero").getBoundingClientRect().bottom,
          mobileModification: (() => {
            const element = document.getElementById("personPageMobileModification");
            const box = element.getBoundingClientRect();
            return { visible: isVisible(element), text: element.textContent, left: box.left, right: box.right, top: box.top, bottom: box.bottom, align: getComputedStyle(element).textAlign };
          })(),
          identityFacts: (() => {
            const grid = document.querySelector("#personPageIdentity .person-detail-identity-grid");
            return {
              columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
              cells: [...grid.children].map(cell => { const box = cell.getBoundingClientRect(); return { label: cell.querySelector("strong")?.textContent.trim(), top: box.top, left: box.left, width: box.width, column: getComputedStyle(cell).gridColumn }; }),
              modificationCount: grid.querySelectorAll(".person-detail-modification, .person-detail-last-modified-mobile").length
            };
          })(),
          heroDateRows: [...document.querySelectorAll("#personPageEssentials .person-detail-dates")].map(row => {
            const copy = row.querySelector(".person-detail-dates-copy");
            const icon = row.querySelector(".person-detail-event-icon");
            const box = row.getBoundingClientRect();
            return { top: box.top, height: box.height, iconDisplay: getComputedStyle(icon).display, iconLabel: icon.getAttribute("aria-label"), iconHref: icon.querySelector("use")?.getAttribute("href"), labelDisplay: getComputedStyle(row.querySelector("strong")).display, copyWhiteSpace: getComputedStyle(copy).whiteSpace, copyOverflow: getComputedStyle(copy).textOverflow, copyScrollWidth: copy.scrollWidth, copyClientWidth: copy.clientWidth };
          }),
          globalHeaderBottom: header.getBoundingClientRect().bottom,
          actions: ["personPageEditBtn", "personPageViewTreeBtn", "personPageActions"].map(rect),
          summaryGap: Math.round(document.querySelector("#personPageActions summary").getBoundingClientRect().left - document.getElementById("personPageViewTreeBtn").getBoundingClientRect().right),
          editToSummaryGap: Math.round(document.querySelector("#personPageActions summary").getBoundingClientRect().left - document.getElementById("personPageEditBtn").getBoundingClientRect().right),
          actionDateVisible: isVisible(document.querySelector(".person-detail-modification--actions")),
          actionDateText: document.querySelector(".person-detail-modification--actions").textContent,
          actionDateDisplay: getComputedStyle(document.querySelector(".person-detail-modification--actions")).display,
          actionDateHeight: document.querySelector(".person-detail-modification--actions").getBoundingClientRect().height,
          actionDateRight: document.querySelector(".person-detail-modification--actions").getBoundingClientRect().right,
          actionDateBottom: document.querySelector(".person-detail-modification--actions").getBoundingClientRect().bottom,
          essentialsDateVisible: isVisible(document.querySelector(".person-detail-modification--essentials")),
          genderBadgeVisible: isVisible(document.querySelector(".person-detail-gender")),
          familyWidths: familyCards.map(card => card.getBoundingClientRect().width),
          familyNameRelationGap: (() => {
            const copy = document.querySelector("#personPageFamily .relation-person-copy");
            const link = copy.querySelector(".person-detail-relative-link");
            const meta = copy.querySelector(".relation-person-meta");
            return { pixels: Number.parseFloat(getComputedStyle(link).paddingBottom) + Number.parseFloat(getComputedStyle(copy).rowGap) + Number.parseFloat(getComputedStyle(meta).marginTop), rowGap: getComputedStyle(copy).rowGap, alignContent: getComputedStyle(copy).alignContent, justifyContent: getComputedStyle(copy).justifyContent, linkMinHeight: getComputedStyle(link).minHeight, linkPadding: getComputedStyle(link).padding, metaMargin: getComputedStyle(meta).marginTop };
          })(),
          docTitleStyle: (() => {
            const style = getComputedStyle(document.querySelector("#personPageDocuments .person-doc-title"));
            return { size: Number.parseFloat(style.fontSize), weight: style.fontWeight, lineHeight: Number.parseFloat(style.lineHeight) };
          })(),
          documentGrid: (() => {
            const gallery = document.querySelector("#personPageDocuments .person-doc-gallery");
            const card = gallery.querySelector(".person-doc-card");
            return { columns: getComputedStyle(gallery).gridTemplateColumns.split(" ").length, cardWidth: card.getBoundingClientRect().width };
          })(),
          timelineListStyle: getComputedStyle(timelineList).listStyleType,
          timelineLineDisplay: timelineItems.length ? getComputedStyle(timelineItems[0], "::after").display : "none",
          timelineDotDisplay: getComputedStyle(timelineList.querySelector(".timeline-dot")).display,
          timelineItemRects: timelineItems.map(item => {
            const itemRect = item.getBoundingClientRect();
            const dotRect = item.querySelector(".timeline-dot").getBoundingClientRect();
            const lineStyle = getComputedStyle(item, "::after");
             const contentRect = item.querySelector(".timeline-desktop-content").getBoundingClientRect();
             const icon = item.querySelector(".timeline-desktop-icon");
             const titleRect = item.querySelector(".timeline-title--desktop").getBoundingClientRect();
            return {
              left: itemRect.left, top: itemRect.top,
              dotCenter: dotRect.left + dotRect.width / 2, dotTop: dotRect.top, dotHeight: dotRect.height,
              lineTop: Number.parseFloat(lineStyle.top), lineHeight: Number.parseFloat(lineStyle.height),
              contentCenter: contentRect.left + contentRect.width / 2,
              iconDisplay: getComputedStyle(icon).display,
              iconLeft: icon.getBoundingClientRect().left,
              iconWidth: icon.getBoundingClientRect().width,
              titleLeft: titleRect.left
            };
          }),
          statusBadge: (() => {
            const badge = document.querySelector("#personPageEssentials .person-detail-status");
            const wrapper = document.querySelector("#personPageEssentials .person-detail-badges");
            const gender = document.querySelector("#personPageEssentials .person-detail-gender");
            const branch = document.querySelector("#personPageEssentials .person-detail-branch");
            return badge ? { text: badge.textContent.trim(), top: badge.getBoundingClientRect().top, branchTop: branch?.getBoundingClientRect().top, statusWidth: badge.getBoundingClientRect().width, branchWidth: branch?.getBoundingClientRect().width, wrapperWidth: wrapper.getBoundingClientRect().width, display: getComputedStyle(badge).display, wrapperDisplay: getComputedStyle(wrapper).display, badgeInWrapper: badge.parentElement === wrapper, genderInWrapper: gender?.parentElement === wrapper, genderDisplay: gender ? getComputedStyle(gender).display : "absent" } : null;
          })(),
          statusWrapperDisplay: document.querySelector("#personPageEssentials .person-detail-badges") ? getComputedStyle(document.querySelector("#personPageEssentials .person-detail-badges")).display : "absent",
          timelineLayout: (() => {
            const card = timeline.getBoundingClientRect();
            const list = timelineList.getBoundingClientRect();
            const heading = timeline.querySelector("h3").getBoundingClientRect();
            const firstItem = timelineItems[0];
            const dot = firstItem.querySelector(".timeline-dot").getBoundingClientRect();
             const title = firstItem.querySelector(".timeline-desktop-heading").getBoundingClientRect();
             const date = firstItem.querySelector(".timeline-desktop-date-age").getBoundingClientRect();
            return {
              ratio: Number((list.width / card.width).toFixed(3)),
              centeredGap: Math.abs((list.left - card.left) - (card.right - list.right)),
              headingToLine: dot.top - heading.bottom,
               lineToContent: date.top - (dot.top + dot.height / 2),
              dateBelowTitle: date.top >= title.bottom - 1,
               titleTransform: getComputedStyle(firstItem.querySelector(".timeline-title--desktop")).textTransform,
               ageCount: timelineList.querySelectorAll(".timeline-age--desktop").length
            };
          })(),
          pdfFormatDisplay: pdfCard && getComputedStyle(pdfCard.querySelector(".person-detail-document-format")).display,
          imageFormatDisplay: imageCard && getComputedStyle(imageCard.querySelector(".person-detail-document-format")).display,
          extensionImageFormatDisplay: getComputedStyle(extensionImageCard.querySelector(".person-detail-document-format")).display,
          pdfVisualDisplay: getComputedStyle(pdfCard.querySelector(".person-detail-document-format-visual")).display,
          imageVisualDisplay: getComputedStyle(extensionImageCard.querySelector(".person-detail-document-format-visual")).display,
          pdfVisualText: pdfCard.querySelector(".person-detail-document-format-visual").textContent.trim(),
          imageVisualText: extensionImageCard.querySelector(".person-detail-document-format-visual").textContent.trim(),
          unknownVisualHref: unknownCard.querySelector(".person-detail-document-format-visual use")?.getAttribute("href"),
          pdfMetadata: pdfCard.querySelector(".person-detail-document-format").textContent.trim(),
          imageMetadata: extensionImageCard.querySelector(".person-detail-document-format").textContent.trim(),
          pdfMetadataIcons: pdfCard.querySelectorAll(".person-detail-document-format .ui-icon").length,
          imageMetadataIcons: extensionImageCard.querySelectorAll(".person-detail-document-format .ui-icon").length,
          unknownFormat: unknownCard.querySelector(".person-detail-document-format"),
          researchChevron: research ? getComputedStyle(research, "::after").content : "none",
          researchChevronSpans: research ? research.querySelectorAll(".person-detail-research-chevron").length : 0,
          accountRight: account.getBoundingClientRect().right,
          brandLeft: brand.getBoundingClientRect().left,
          accountColumn: getComputedStyle(account).gridColumnStart,
          brandColumn: getComputedStyle(brand).gridColumnStart,
          menuActions: [...personMenu.querySelectorAll("[data-person-page-action]")].map(button => ({ action: button.dataset.personPageAction, icon: button.querySelector("use")?.getAttribute("href"), border: getComputedStyle(button).borderTopWidth })),
          mobileMenuTransferIcon: document.querySelector("#personPageMobileActionsMenu [data-person-page-action='change-tree'] use")?.getAttribute("href"),
          menuBorder: getComputedStyle(personMenu).borderTopWidth,
          menuShadow: getComputedStyle(personMenu).boxShadow
        };
      });
      assert.ok(layout.overflow <= 1, `${width}px : aucun débordement horizontal (${layout.overflow}px)`);
      assert.equal(layout.backCount, 1, `${width}px : un seul bouton Retour visible (desktop/mobile)`);
      assert.ok(layout.backHeight >= 44 && layout.editHeight >= 44, `${width}px : cibles tactiles suffisantes`);
      assert.equal(layout.columns, 1, `${width}px : contenu de lecture en une colonne maîtrisée`);
      if (width <= 900) {
        assert.equal(layout.mobileHeader, width <= 760, `${width}px : en-tête adapté au breakpoint existant`);
        assert.ok(layout.mobileModification.visible, `${width}px : dernière modification affichée sous le Hero`);
        assert.match(layout.mobileModification.text, /Dernière modification : \d{2}\/\d{2}\/2026 à \d{2}:\d{2}/, `${width}px : date courte sans auteur`);
        assert.equal(layout.mobileModification.align, "left", `${width}px : date alignée à gauche`);
        assert.ok(layout.mobileModification.top >= layout.heroBottom - 1, `${width}px : date placée après le Hero`);
        assert.equal(layout.essentialsDateVisible, false, `${width}px : aucune date dupliquée dans le Hero desktop actions`);
        assert.equal(layout.identityFacts.modificationCount, 0, `${width}px : aucune mention de modification dans Identité`);
        assert.equal(layout.identityFacts.columns, 2, `${width}px : Identité en deux colonnes`);
        assert.deepEqual(layout.identityFacts.cells.map(cell => cell.label), ["Prénom", "Second prénom", "Nom de naissance", "Nom d’usage", "Sexe", "Branche familiale"], `${width}px : six cellules dans l’ordre en trois lignes`);
        assert.equal(new Set(layout.identityFacts.cells.map(cell => Math.round(cell.top))).size, 3, `${width}px : six informations sur trois lignes`);
        for (let index = 0; index < 6; index += 2) {
          assert.ok(Math.abs(layout.identityFacts.cells[index].width - layout.identityFacts.cells[index + 1].width) <= 1, `${width}px : colonnes de largeur égale, ligne ${index / 2 + 1}`);
          assert.ok(Math.abs(layout.identityFacts.cells[index].top - layout.identityFacts.cells[index + 1].top) <= 1, `${width}px : cellules alignées, ligne ${index / 2 + 1}`);
        }
        assert.deepEqual(layout.overviewOrder, ["personPageIdentity", "personPageTimeline"], `${width}px : Identité avant Parcours de vie`);
        assert.ok(layout.identity.top < layout.timeline.top, `${width}px : Identité placée avant la timeline`);
        assert.equal(layout.navFlexWrap, "nowrap", `${width}px : navigation sections sur une ligne`);
        assert.equal(layout.navPosition, "sticky", `${width}px : navigation sticky conservée`);
        assert.equal(layout.navOverflowX, "auto", `${width}px : slider sections défilant horizontalement`);
        assert.equal(layout.navTabStyle.size, "13px", `${width}px : onglets sections 13px sur petit écran`);
        assert.equal(layout.navTabStyle.weight, "600", `${width}px : onglets sections en graisse 600`);
        assert.equal(layout.familyNameRelationGap.pixels, 4, `${width}px : écart effectif nom/relation Famille de 4px (${JSON.stringify(layout.familyNameRelationGap)})`);
        assert.equal(layout.familyNameRelationGap.linkMinHeight, "0px", `${width}px : bouton nom sans hauteur minimale qui écarte la relation`);
        assert.equal(layout.familyNameRelationGap.metaMargin, "0px", `${width}px : aucune marge cumulée sur la relation`);
        if (width <= 390) assert.ok(layout.navScrollWidth > layout.navClientWidth, `${width}px : slider laisse voir le débordement vers l'onglet suivant`);
        assert.equal(layout.navBackground, "rgb(247, 243, 234)", `${width}px : fond beige de page conservé derrière le slider`);
        assert.equal(layout.navBorderTop, "1px", `${width}px : ligne supérieure encadrant le slider`);
        assert.equal(layout.navBorderBottom, "1px", `${width}px : ligne inférieure encadrant le slider`);
        assert.ok(layout.mobileModification.bottom <= layout.navTop + 1, `${width}px : date située avant la ligne supérieure du slider`);
        assert.equal(Math.round(layout.firstSectionTop - layout.navBottom), 16, `${width}px : 16px entre la bordure basse du slider et le contenu`);
        const portraitCenter = (layout.portrait.top + layout.portrait.bottom) / 2;
        const headingCenter = (layout.headingBox.top + layout.headingBox.bottom) / 2;
        assert.ok(Math.abs(portraitCenter - headingCenter) <= 2.5, `${width}px : photo centrée verticalement par rapport au bloc d’informations (${Math.round((portraitCenter - headingCenter) * 10) / 10}px)`);
        assert.deepEqual(layout.mobileMenuSequence, ["Imprimer / PDF", "SEP", "Voir sa branche", "Changer d’arbre", "Retirer de l’arbre", "SEP", "Supprimer la personne"], `${width}px : menu ⋯ en sections Imprimer / branche-arbre / Supprimer`);
        assert.ok(layout.mobileMenuBorders.every(border => border === "0px"), `${width}px : actions du menu ⋯ sans encadrement individuel`);
        assert.ok(layout.familyVisualGap >= 3 && layout.familyVisualGap <= 5.5, `${width}px : écart visuel nom/relation Famille d’environ 4px (${layout.familyVisualGap}px)`);
        assert.equal(layout.heroDateRows.length, 2, `${width}px : lignes Naissance et Décès présentes`);
        assert.deepEqual(layout.heroDateRows.map(row => row.iconLabel), ["Naissance", "Décès"], `${width}px : icônes avec libellés accessibles`);
        assert.deepEqual(layout.heroDateRows.map(row => row.iconHref), ["#icon-sparkles", "#icon-cross"], `${width}px : icônes existantes de Parcours de vie réutilisées`);
        assert.ok(layout.heroDateRows.every(row => row.iconDisplay !== "none" && row.labelDisplay === "none" && row.copyWhiteSpace === "nowrap" && row.copyOverflow === "ellipsis"), `${width}px : icônes alignées et textes sur une ligne avec troncature`);
        assert.ok(Math.abs(layout.heroDateRows[0].top - layout.heroDateRows[1].top) > 0, `${width}px : naissance et décès occupent deux lignes distinctes`);
        assert.match(layout.pdfFormatDisplay, /flex/, `${width}px : format PDF visible dans les métadonnées mobile/tablette`);
        assert.match(layout.imageFormatDisplay, /flex/, `${width}px : format Image visible dans les métadonnées mobile/tablette`);
        assert.equal(layout.pdfVisualDisplay, "grid", `${width}px : pictogramme PDF dans la partie supérieure mobile/tablette`);
        assert.equal(layout.imageVisualDisplay, "grid", `${width}px : pictogramme image dans la partie supérieure mobile/tablette`);
        assert.equal(layout.researchChevron, "none", `${width}px : aucun chevron ajouté aux recherches sur tablette/mobile`);
        assert.equal(layout.navSeparator.content, '""', `${width}px : séparateur discret du slider`);
        assert.equal(layout.mobileMenuTransferIcon, "#icon-transfer", `${width}px : menu mobile reprend l’icône desktop Changer d’arbre`);
        assert.ok(layout.statusBadge && ["flex", "inline-flex"].includes(layout.statusBadge.display), `${width}px : badge Décédé visible dans la zone de badges`);
        assert.equal(layout.statusWrapperDisplay, "flex", `${width}px : badges regroupés dans une même zone`);
        assert.equal(layout.statusBadge.badgeInWrapper, true, `${width}px : badge Décédé dans la zone commune`);
        if (layout.statusBadge.branchWidth + layout.statusBadge.statusWidth + 8 <= layout.statusBadge.wrapperWidth) assert.ok(Math.abs(layout.statusBadge.top - layout.statusBadge.branchTop) <= 2, `${width}px : badges Arbre et Décédé sur la même ligne lorsque l’espace le permet (${JSON.stringify(layout.statusBadge)})`);
        assert.equal(layout.statusBadge.genderInWrapper, true, `${width}px : sexe dans la zone commune`);
        assert.equal(layout.statusBadge.genderDisplay, "none", `${width}px : badge sexe masqué dans le Hero`);
        assert.equal(layout.genderBadgeVisible, false, `${width}px : donnée Sexe conservée dans Identité sans badge Hero`);
        assert.match(await page.locator("#personPageIdentity").innerText(), /SEXE\s+Femme/i, `${width}px : sexe toujours visible dans Identité`);
        assert.equal(layout.timelineLayout.ageCount, 0, `${width}px : aucun âge affiché pour des dates incomplètes`);
        assert.equal(layout.docTitleStyle.size, 13, `${width}px : titres de documents à 13px sur mobile/tablette`);
        assert.equal(layout.docTitleStyle.weight, "600", `${width}px : titres de documents en graisse 600 sur mobile/tablette`);
        assert.ok(layout.actions[1].left < layout.actions[0].left, `${width}px : « Voir dans l’arbre » à gauche de « Modifier la fiche »`);
        if (width <= 430) {
          await page.locator('[data-person-page-section="research"]').click();
          await page.waitForTimeout(250);
          const activeTabBounds = await page.locator('[data-person-page-section="research"]').evaluate(button => {
            const nav = document.getElementById("personPageSectionNav").getBoundingClientRect();
            const tab = button.getBoundingClientRect();
            return { navLeft: nav.left, navRight: nav.right, tabLeft: tab.left, tabRight: tab.right };
          });
          assert.ok(activeTabBounds.tabLeft >= activeTabBounds.navLeft - 1 && activeTabBounds.tabRight <= activeTabBounds.navRight + 1, `${width}px : onglet actif ramené dans le slider`);
        }
      } else {
        assert.equal(layout.mobileModification.visible, false, `${width}px : mention mobile masquée sur desktop`);
        assert.ok(layout.actionDateVisible && layout.actionDateText.startsWith("Dernière modification :"), `${width}px : dernière modification conservée sous les CTA`);
        assert.ok(layout.heroDateRows.every(row => row.iconDisplay === "none" && row.labelDisplay !== "none"), `${width}px : libellés Naissance/Décès conservés, icônes mobiles masquées`);
        assert.equal(layout.navBackground, "rgb(247, 243, 234)", `${width}px : fond desktop de navigation inchangé`);
        assert.equal(layout.mobileHeader, false, `${width}px : en-tête mobile masqué sur desktop`);
        assert.deepEqual(layout.overviewOrder, ["personPageIdentity", "personPageTimeline"], `${width}px : ordre de lecture desktop aligné sur la présentation`);
        assert.equal(layout.overviewDisplay, "grid", `${width}px : grille Identité/Parcours de vie`);
        assert.equal(layout.overviewColumns, 2, `${width}px : deux colonnes Identité/Parcours`);
        assert.ok(Math.abs(layout.identity.height - layout.timeline.height) <= 1, `${width}px : cartes Identité et Parcours de vie de même hauteur`);
        assert.ok(layout.identity.left < layout.timeline.left, `${width}px : Identité à gauche, Parcours à droite`);
        assert.equal(layout.backTop < layout.heroTop, true, `${width}px : retour au-dessus de la carte`);
        assert.ok(layout.backTop >= layout.globalHeaderBottom - 1, `${width}px : retour sous l'en-tête global`);
        assert.ok(layout.heroTop - layout.backBottom >= 8, `${width}px : espace suffisant entre le retour et la carte (${Math.round(layout.heroTop - layout.backBottom)}px)`);
        assert.ok(Number.parseFloat(layout.titleSize) >= 30, `${width}px : nom de personne ≥30px (${layout.titleSize})`);
        assert.equal(layout.sectionTitleSize, "20px", `${width}px : titre principal commun de 20px`);
        assert.equal(layout.navBackground, "rgb(247, 243, 234)", `${width}px : barre de sections sur fond ivoire`);
        assert.equal(layout.navBorderTop, "1px", `${width}px : bordure supérieure de la barre visible`);
        assert.equal(layout.navBorderBottom, "1px", `${width}px : séparateur unique sous la navigation`);
        assert.equal(layout.navSeparator.content, '""', `${width}px : séparateurs verticaux discrets visibles`);
        assert.ok(layout.navSeparator.width <= 1 && layout.navSeparator.height < layout.navHeight, `${width}px : séparateurs courts sans toucher aux bordures`);
        assert.equal(layout.activeTabBackground, "rgb(232, 239, 233)", `${width}px : onglet actif vert clair`);
        assert.equal(layout.navTabStyle.size, "13px", `${width}px : navigation à 13px`);
        assert.equal(layout.navTabStyle.weight, "600", `${width}px : navigation en graisse 600`);
        const actionsTop = Math.min(...layout.actions.map(action => action.top));
        const actionsBottom = Math.max(...layout.actions.map(action => action.bottom));
        const actionsCenter = (actionsTop + actionsBottom) / 2;
        const heroCenter = (layout.heroTop + layout.heroBottom) / 2;
        assert.ok(Math.abs(actionsCenter - heroCenter) <= 12, `${width}px : actions centrées verticalement dans la carte (écart ${Math.round(Math.abs(actionsCenter - heroCenter))}px)`);
        assert.ok(layout.actionDateBottom <= layout.heroBottom && layout.actionDateBottom >= layout.heroBottom - 44, `${width}px : dernière modification près du bas de la carte`);
        assert.ok(Math.abs(layout.actionDateRight - layout.actions[2].right) <= 2, `${width}px : dernière modification alignée à droite des actions`);
        assert.ok(layout.actions[1].left < layout.actions[0].left && layout.actions[0].left < layout.actions[2].left, `${width}px : ordre CTA « Voir dans l’arbre », « Modifier la fiche », menu ⋯`);
        assert.equal(Math.round(layout.actions[0].left - layout.actions[1].right), 8, `${width}px : 8px conservés entre « Voir dans l’arbre » et « Modifier la fiche »`);
        assert.equal(Math.round(layout.actions[2].left - layout.actions[0].right), 12, `${width}px : 12px entre « Modifier la fiche » et le menu ⋯`);
        assert.equal(layout.editToSummaryGap, 12, `${width}px : écart visuel réel de 12px jusqu’au bouton ⋯ (${layout.editToSummaryGap}px)`);
        assert.ok(layout.actionDateVisible && !layout.essentialsDateVisible, `${width}px : date de modification sous les CTA uniquement (${layout.actionDateDisplay}, h=${layout.actionDateHeight}, essentials=${layout.essentialsDateVisible})`);
        assert.match(layout.actionDateText, /\d{2}\/\d{2}\/2026 à \d{2}:\d{2}/, `${width}px : date au format JJ/MM/AAAA à HH:mm`);
        assert.doesNotMatch(layout.actionDateText, /Archiviste/, `${width}px : auteur absent de la date de modification`);
        assert.ok(layout.actionDateRight <= layout.actions[2].right + 1, `${width}px : date alignée dans la colonne des CTA`);
        assert.equal(layout.genderBadgeVisible, false, `${width}px : badge Homme/Femme absent de l’en-tête`);
        assert.ok(layout.familyWidths.every(cardWidth => cardWidth <= 500), `${width}px : cartes Famille limitées à 500px`);
        assert.ok(layout.documentGrid.cardWidth >= 288 && layout.documentGrid.cardWidth <= 352, `${width}px : cartes Documents bornées à 288–352px (${layout.documentGrid.cardWidth}px)`);
        assert.equal(layout.timelineListStyle, "none", `${width}px : aucun numéro parasite dans la timeline`);
        assert.equal(layout.timelineLineDisplay, "block", `${width}px : liaison horizontale entre événements`);
        assert.notEqual(layout.timelineDotDisplay, "none", `${width}px : pastilles visibles`);
        assert.equal(layout.timelineItemRects.length, 3, `${width}px : naissance, mariage et décès seulement`);
        assert.ok(layout.timelineItemRects[0].left < layout.timelineItemRects[1].left && layout.timelineItemRects[1].left < layout.timelineItemRects[2].left, `${width}px : événements ordonnés horizontalement`);
        assert.ok(layout.timelineItemRects.every(item => Math.abs(item.top - layout.timelineItemRects[0].top) < 1), `${width}px : pastilles sur une même rangée`);
        assert.ok(layout.timelineItemRects.every(item => Math.abs(item.dotTop + item.dotHeight / 2 - item.top - item.lineTop - item.lineHeight / 2) <= 1), `${width}px : trait horizontal centré sur les pastilles`);
        assert.ok(layout.timelineLayout.ratio >= 0.88 && layout.timelineLayout.ratio <= 1, `${width}px : timeline desktop utilise la largeur disponible pour les événements (${layout.timelineLayout.ratio})`);
        assert.ok(layout.timelineLayout.centeredGap <= 4, `${width}px : timeline centrée horizontalement (écart ${layout.timelineLayout.centeredGap}px)`);
        layout.timelineItemRects.forEach((item, index) => {
          assert.ok(Math.abs(item.dotCenter - item.contentCenter) <= 2, `${width}px : pastille ${index + 1} alignée sur le centre de son bloc (${Math.round(item.dotCenter)} / ${Math.round(item.contentCenter)})`);
          assert.notEqual(item.iconDisplay, "none", `${width}px : icône de l'événement ${index + 1} visible`);
          assert.ok(item.iconLeft <= item.titleLeft, `${width}px : icône de l'événement ${index + 1} à gauche du libellé`);
          assert.ok(item.iconWidth <= 18, `${width}px : icône de l'événement ${index + 1} lisible à 18 px (${item.iconWidth}px)`);
        });
        assert.ok(layout.timelineLayout.headingToLine >= 34 && layout.timelineLayout.headingToLine <= 42, `${width}px : respiration titre principal → axe (${Math.round(layout.timelineLayout.headingToLine)}px)`);
        assert.ok(layout.timelineLayout.lineToContent >= 20 && layout.timelineLayout.lineToContent <= 28, `${width}px : respiration axe → informations (${Math.round(layout.timelineLayout.lineToContent)}px)`);
        assert.equal(layout.timelineLayout.dateBelowTitle, true, `${width}px : date sur son propre niveau sous le libellé du jalon`);
        assert.equal(layout.timelineLayout.titleTransform, "uppercase", `${width}px : libellés d'événements en capitales`);
        assert.equal(layout.timelineLayout.ageCount, 0, `${width}px : aucun âge avec des dates de naissance/mariage partielles`);
        const timelineDateColor = await page.locator("#personPageTimeline .timeline-desktop-date-age").first().evaluate(node => getComputedStyle(node).color);
        assert.equal(timelineDateColor, "rgb(40, 75, 63)", `${width}px : dates desktop en vert foncé du Design System`);
        assert.equal(layout.statusBadge && ["flex", "inline-flex"].includes(layout.statusBadge.display), true, `${width}px : badge Décédé visible sur desktop (${layout.statusBadge && layout.statusBadge.display})`);
        assert.equal(layout.docTitleStyle.size, 13, `${width}px : titre documentaire à 13px`);
        assert.equal(layout.docTitleStyle.weight, "600", `${width}px : titre documentaire en graisse 600`);
        assert.ok(Math.abs(layout.docTitleStyle.lineHeight - 18.2) <= 0.5, `${width}px : interligne documentaire ≈ 1,4 (${layout.docTitleStyle.lineHeight}px)`);
        assert.match(layout.pdfFormatDisplay, /flex/, `${width}px : fichier PDF identifié par son format réel`);
        assert.match(layout.imageFormatDisplay, /flex/, `${width}px : image identifiée par son format réel`);
        assert.match(layout.extensionImageFormatDisplay, /flex/, `${width}px : extension image utilisée si le MIME est générique`);
        assert.equal(layout.pdfVisualDisplay, "grid", `${width}px : pictogramme PDF dans la partie supérieure`);
        assert.equal(layout.imageVisualDisplay, "grid", `${width}px : pictogramme Image dans la partie supérieure`);
        assert.equal(layout.pdfVisualText, "", `${width}px : aucun libellé PDF sous le pictogramme supérieur`);
        assert.equal(layout.imageVisualText, "", `${width}px : aucun libellé Image sous le pictogramme supérieur`);
        assert.equal(layout.pdfMetadata, "PDF", `${width}px : format PDF conservé en texte dans les métadonnées`);
        assert.equal(layout.imageMetadata, "Image", `${width}px : format Image conservé en texte dans les métadonnées`);
        assert.equal(layout.pdfMetadataIcons, 0, `${width}px : aucun pictogramme répété dans les métadonnées PDF`);
        assert.equal(layout.imageMetadataIcons, 0, `${width}px : aucun pictogramme répété dans les métadonnées Image`);
        assert.equal(layout.unknownVisualHref, "#icon-document", `${width}px : pictogramme générique pour format inconnu`);
        assert.equal(layout.unknownFormat, null, `${width}px : repli générique pour type inconnu`);
        assert.equal(layout.researchChevron, "none", `${width}px : aucun chevron pseudo-élément sur la tuile Preuve (double chevron corrigé)`);
        assert.equal(layout.researchChevronSpans, 1, `${width}px : exactement un chevron mutualisé sur la tuile ouvrable`);
        assert.ok(layout.accountRight >= layout.viewport - 64 && layout.accountColumn === "3" && layout.brandColumn === "1", `${width}px : compte à droite et marque à gauche (${layout.brandLeft}/${layout.accountRight})`);
        assert.deepEqual(layout.menuActions.map(item => item.action), ["print", "branch", "change-tree", "remove-tree", "delete"], `${width}px : cinq actions dans le menu ⋯`);
        assert.deepEqual(layout.menuActions.slice(1, 4).map(item => item.icon), ["#icon-tree", "#icon-transfer", "#icon-unlink"], `${width}px : icônes distinctes pour les actions arbre`);
        assert.equal(layout.mobileMenuTransferIcon, "#icon-transfer", `${width}px : icône Changer d’arbre alignée sur le desktop`);
        assert.ok(layout.menuActions.every(item => item.border === "0px"), `${width}px : lignes de menu sans contours individuels`);
        assert.equal(layout.menuBorder, "1px", `${width}px : bordure unique du menu`);
        assert.notEqual(layout.menuShadow, "none", `${width}px : ombre légère du menu`);
      }
    }

    // Espace « Voir dans l'arbre » → « ⋯ » : 12 px en consultation et en modification desktop.
    for (const width of [1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      const readCtaGap = () => page.evaluate(() => {
        const tree = document.getElementById("personPageViewTreeBtn");
        const menu = document.getElementById("personPageActions");
        const edit = document.getElementById("personPageEditBtn");
        const treeBox = tree.getBoundingClientRect();
        const menuBox = menu.getBoundingClientRect();
        const editBox = edit.getBoundingClientRect();
        const summaryBox = menu.querySelector("summary").getBoundingClientRect();
        return {
          gap: Math.round(menuBox.left - treeBox.right),
          summaryGap: Math.round(summaryBox.left - treeBox.right),
          editGap: Math.round(menuBox.left - editBox.right),
          treeToEdit: Math.round(editBox.left - treeBox.right),
          editToSummary: Math.round(summaryBox.left - editBox.right),
          treeHidden: tree.hidden, editHidden: edit.hidden,
          menuMarginLeft: getComputedStyle(menu).marginLeft
        };
      });
      const consultationGap = await readCtaGap();
      assert.equal(consultationGap.treeToEdit, 8, `${width}px : consultation — 8px entre Voir dans l'arbre et Modifier (${JSON.stringify(consultationGap)})`);
      assert.equal(consultationGap.editToSummary, 12, `${width}px : consultation — 12px entre Modifier et le bouton ⋯ (${JSON.stringify(consultationGap)})`);
      const consultState = await page.evaluate(() => {
        const date = document.querySelector(".person-detail-modification--actions").getBoundingClientRect();
        const nav = document.getElementById("personPageSectionNav");
        const first = document.querySelector("#personPageContent .person-detail-overview > section");
        return { date: { l: Math.round(date.left), t: Math.round(date.top), b: Math.round(date.bottom), h: Math.round(date.height) }, navGap: Math.round(first.getBoundingClientRect().top - nav.getBoundingClientRect().bottom) };
      });
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      await page.waitForTimeout(400);
      const editionGap = await readCtaGap();
      assert.equal(editionGap.gap, 12, `${width}px : modification — 12px entre Voir dans l'arbre et ⋯ (${JSON.stringify(editionGap)})`);
      assert.equal(editionGap.summaryGap, 12, `${width}px : modification — bouton ⋯ visible à 12px (${JSON.stringify(editionGap)})`);
      const editionState = await page.evaluate(() => {
        const date = document.querySelector(".person-detail-modification--actions");
        const box = date.getBoundingClientRect();
        const hero = document.querySelector(".person-detail-hero").getBoundingClientRect();
        const footer = document.querySelector("#personPageEditHost .person-actions").getBoundingClientRect();
        const nav = document.getElementById("personPageSectionNav");
        const panel = document.getElementById("personIdentityPanel");
        const documentLabel = document.getElementById("linkDocumentBtn").innerText.trim();
        const proofLabel = document.getElementById("proofEntryPointLabel").innerText.trim();
        const documentAria = document.getElementById("linkDocumentBtn").getAttribute("aria-label");
        const proofAria = document.getElementById("genealogyProposeProofForPersonBtn").getAttribute("aria-label");
        const copy = document.querySelector("#personRelationsPanel .relation-person-copy");
        const link = copy.querySelector(".person-detail-relative-link") || copy.querySelector("strong");
        const meta = copy.querySelector(".relation-person-meta");
        const textRect = element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect(); };
        const linkText = textRect(link), metaText = textRect(meta);
        return {
          date: { l: Math.round(box.left), t: Math.round(box.top), b: Math.round(box.bottom), h: Math.round(box.height) },
          documentLabel,
          proofLabel,
          documentAria,
          proofAria,
          footer: { left: Math.round(footer.left), right: Math.round(footer.right), heroLeft: Math.round(hero.left), heroRight: Math.round(hero.right) },
          horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          navGap: Math.round(panel.getBoundingClientRect().top - nav.getBoundingClientRect().bottom),
          familyVisualGap: Math.round((metaText.top - linkText.bottom) * 10) / 10
        };
      });
      assert.ok(editionState.date.h <= 22, `${width}px : « Dernière modification » sur une seule ligne en modification (${editionState.date.h}px)`);
      assert.equal(JSON.stringify(editionState.date), JSON.stringify(consultState.date), `${width}px : position de la mention identique en consultation et modification (${JSON.stringify(consultState.date)} / ${JSON.stringify(editionState.date)})`);
      assert.equal(editionState.footer.left, editionState.footer.heroLeft, `${width}px : footer desktop aligné à gauche du Hero`);
      assert.equal(editionState.footer.right, editionState.footer.heroRight, `${width}px : footer desktop aligné à droite du Hero`);
      assert.equal(editionState.navGap, consultState.navGap, `${width}px : espacement sous la navigation identique entre consultation (${consultState.navGap}px) et modification (${editionState.navGap}px)`);
      assert.equal(editionState.documentLabel, "Ajouter", `${width}px : libellé desktop Documents concis`);
      assert.equal(editionState.proofLabel, "Ajouter", `${width}px : libellé desktop Preuves concis`);
      assert.equal(editionState.documentAria, "Ajouter un document", `${width}px : nom accessible Documents conservé`);
      assert.equal(editionState.proofAria, "Ajouter une collecte documentaire", `${width}px : nom accessible Recherches explicite`);
      assert.ok(editionState.horizontalOverflow <= 1, `${width}px : libellé desktop sans débordement (${editionState.horizontalOverflow}px)`);
      assert.ok(editionState.familyVisualGap >= 3 && editionState.familyVisualGap <= 5.5, `${width}px : espacement Famille Modification aligné sur la Consultation (${editionState.familyVisualGap}px)`);
      await page.locator('#personPageEditHost [data-close="personDialog"]').click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    }

    for (const width of [320, 375, 390, 430, 768, 900]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      const consultCard = await page.evaluate(() => {
        const box = document.getElementById("personPageIdentity").getBoundingClientRect();
        return { l: Math.round(box.left), r: Math.round(box.right) };
      });
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      await page.waitForTimeout(400);
      const inlineResponsive = await page.evaluate(() => {
        const hero = document.querySelector(".person-detail-hero").getBoundingClientRect();
        const actions = document.querySelector(".person-detail-header-actions").getBoundingClientRect();
        const tree = document.getElementById("personPageViewTreeBtn").getBoundingClientRect();
        const nav = document.getElementById("personPageSectionNav");
        const panels = [...document.querySelectorAll("#personPageEditHost .person-section-panel")].map(panel => { const box = panel.getBoundingClientRect(); return { id: panel.id, l: Math.round(box.left), r: Math.round(box.right) }; });
        const docsPanel = document.getElementById("personDocumentsPanel").getBoundingClientRect();
        const docsCard = document.getElementById("personDocumentsSection");
        const docsCardBox = docsCard.getBoundingClientRect();
        const docsCardStyle = getComputedStyle(docsCard);
        const addDoc = document.getElementById("linkDocumentBtn").getBoundingClientRect();
        const evidence = document.getElementById("personGenealogyEvidenceSection");
        const evidenceBox = evidence.getBoundingClientRect();
        const evidenceStyle = getComputedStyle(evidence);
        const evidenceList = document.getElementById("personGenealogyEvidenceList").getBoundingClientRect();
        const addProof = document.getElementById("genealogyProposeProofForPersonBtn").getBoundingClientRect();
        const relationButton = document.getElementById("toggleRelationBuilderBtn");
        const relationButtonStyle = getComputedStyle(relationButton);
        const addDocumentButton = document.getElementById("linkDocumentBtn");
        const footer = document.querySelector("#personPageEditHost .person-actions");
        const footerStyle = getComputedStyle(footer);
        const footerButtons = [...footer.querySelectorAll(".right .btn:not([hidden])")].map(button => { const box = button.getBoundingClientRect(); return { label: button.innerText.trim(), top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height) }; });
        const copy = document.querySelector("#personRelationsPanel .relation-person-copy");
        const link = copy.querySelector(".person-detail-relative-link") || copy.querySelector("strong");
        const meta = copy.querySelector(".relation-person-meta");
        const textRect = element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect(); };
        const linkText = textRect(link), metaText = textRect(meta);
        return {
          timelineInHost: document.getElementById("personLifeTimeline").parentElement === document.getElementById("personPageEditHost"),
          timelineHidden: getComputedStyle(document.getElementById("personLifeTimeline")).display === "none",
          panelDisplay: getComputedStyle(document.getElementById("personIdentityPanel")).display,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          actions: getComputedStyle(document.querySelector("#personPageEditHost .person-actions")).position,
          navGap: Math.round(panels.length ? document.getElementById("personIdentityPanel").getBoundingClientRect().top - nav.getBoundingClientRect().bottom : -1),
          panels,
          actionsCenterDelta: Math.round((actions.left + actions.right) / 2 - (hero.left + hero.right) / 2),
          treeCenterDelta: Math.round((tree.left + tree.right) / 2 - (hero.left + hero.right) / 2),
          addDocToCardBottom: Math.round(docsCardBox.bottom - addDoc.bottom),
          evidenceContentInset: Math.round(evidenceList.top - evidenceBox.top),
          docsCardsGap: Math.round(evidenceBox.top - docsCardBox.bottom),
          docsAndEvidenceSiblings: docsCard.parentElement === evidence.parentElement,
          docsCardStyle: { background: docsCardStyle.backgroundColor, border: docsCardStyle.borderTopWidth, radius: docsCardStyle.borderTopLeftRadius },
          evidenceCardStyle: { background: evidenceStyle.backgroundColor, border: evidenceStyle.borderTopWidth, radius: evidenceStyle.borderTopLeftRadius },
          addDocumentLabel: addDocumentButton.innerText.trim(),
          addProofLabel: document.getElementById("proofEntryPointLabel").innerText.trim(),
          addProofAccessibleName: document.getElementById("genealogyProposeProofForPersonBtn").getAttribute("aria-label") || document.getElementById("genealogyProposeProofForPersonBtn").innerText.trim(),
          listToProof: Math.round(addProof.top - evidenceList.bottom),
          proofToCardBottom: Math.round(docsPanel.bottom - addProof.bottom),
          familyVisualGap: Math.round((metaText.top - linkText.bottom) * 10) / 10,
          relationButtonStyle: { border: relationButtonStyle.borderTopColor, background: relationButtonStyle.backgroundColor, color: relationButtonStyle.color, height: Math.round(relationButton.getBoundingClientRect().height), width: Math.round(relationButton.getBoundingClientRect().width) },
          footer: { height: Math.round(footer.getBoundingClientRect().height), minHeight: footerStyle.minHeight, paddingTop: footerStyle.paddingTop, paddingBottom: footerStyle.paddingBottom, bottom: footerStyle.bottom, buttons: footerButtons }
        };
      });
      assert.equal(inlineResponsive.timelineInHost, true, `${width}px : placement historique de la timeline inline conservé`);
      assert.notEqual(inlineResponsive.panelDisplay, "grid", `${width}px : nouvelle grille desktop non appliquée au mode tablette/mobile`);
      assert.ok(inlineResponsive.overflow <= 1, `${width}px : édition sans débordement (${inlineResponsive.overflow}px)`);
      assert.equal(inlineResponsive.actions, "sticky", `${width}px : barre Enregistrer/Annuler conservée`);
      assert.equal(inlineResponsive.timelineHidden, true, `${width}px : Parcours de vie masqué en modification mobile`);
      assert.equal(inlineResponsive.navGap, 16, `${width}px : 16px entre le slider et le premier bloc éditable (${inlineResponsive.navGap}px)`);
      assert.ok(inlineResponsive.panels.every(panel => panel.l === consultCard.l && panel.r === consultCard.r), `${width}px : blocs d’édition sur la même largeur utile que la consultation (${JSON.stringify(inlineResponsive.panels)} vs ${JSON.stringify(consultCard)})`);
      assert.ok(Math.abs(inlineResponsive.actionsCenterDelta) <= 2, `${width}px : groupe d’actions centré dans le Hero en modification (${inlineResponsive.actionsCenterDelta}px)`);
      if (width <= 760) assert.ok(Math.abs(inlineResponsive.treeCenterDelta) <= 2, `${width}px : « Voir dans l’arbre » centré en modification (${inlineResponsive.treeCenterDelta}px)`);
      assert.equal(inlineResponsive.docsAndEvidenceSiblings, true, `${width}px : Documents et Recherches restent deux cartes indépendantes`);
      assert.equal(inlineResponsive.docsCardsGap, 16, `${width}px : cartes Documents et Recherches séparées de 16px (${inlineResponsive.docsCardsGap}px)`);
      assert.ok(inlineResponsive.addDocToCardBottom >= 12, `${width}px : bouton document respirant sous le contenu de sa carte (${inlineResponsive.addDocToCardBottom}px)`);
      assert.ok(inlineResponsive.evidenceContentInset >= 12, `${width}px : contenu Recherches inset dans sa carte (${inlineResponsive.evidenceContentInset}px)`);
      assert.ok(inlineResponsive.docsCardStyle.border === "1px" && inlineResponsive.evidenceCardStyle.border === "1px", `${width}px : Documents et Recherches ont chacune leur bordure`);
      assert.equal(inlineResponsive.docsCardStyle.background, inlineResponsive.evidenceCardStyle.background, `${width}px : cartes Documents et Recherches avec le même fond`);
      assert.equal(inlineResponsive.docsCardStyle.radius, inlineResponsive.evidenceCardStyle.radius, `${width}px : arrondis cohérents entre les cartes`);
      assert.notEqual(inlineResponsive.docsCardStyle.radius, "0px", `${width}px : cartes indépendantes avec coins arrondis`);
      assert.equal(inlineResponsive.addDocumentLabel, "Ajouter un document", `${width}px : libellé mobile raccourci sans bouton dupliqué`);
       assert.equal(inlineResponsive.addProofLabel, width < 760 ? "Ajouter" : "Ajouter une collecte",
         `${width}px : libellé responsive concis de la collecte`);
      assert.equal(inlineResponsive.addProofAccessibleName, "Ajouter une collecte documentaire", `${width}px : nom accessible explicite de la collecte`);
      assert.ok(inlineResponsive.listToProof >= 16, `${width}px : au moins 16px entre les preuves et le bouton Ajouter`);
      assert.ok(inlineResponsive.proofToCardBottom >= 16, `${width}px : au moins 16px sous le bouton Ajouter avant la fin de la carte`);
      assert.ok(inlineResponsive.familyVisualGap >= 3 && inlineResponsive.familyVisualGap <= 5.5, `${width}px : écart visuel nom/relation aligné sur la Consultation (${inlineResponsive.familyVisualGap}px)`);
      assert.equal(inlineResponsive.relationButtonStyle.background, "rgb(255, 253, 248)", `${width}px : ajout lien familial en bouton secondaire`);
      assert.equal(inlineResponsive.relationButtonStyle.border, "rgb(214, 204, 187)", `${width}px : bordure secondaire conservée`);
      assert.equal(inlineResponsive.relationButtonStyle.color, "rgb(40, 75, 63)", `${width}px : texte vert foncé`);
      assert.equal(inlineResponsive.footer.minHeight, "0px", `${width}px : footer sans hauteur minimale superflue`);
      assert.equal(inlineResponsive.footer.paddingTop, "12px", `${width}px : padding haut du footer de 12px`);
      assert.equal(inlineResponsive.footer.paddingBottom, "12px", `${width}px : padding bas unique du footer de 12px`);
      assert.ok(inlineResponsive.footer.height <= 74, `${width}px : footer compact (${inlineResponsive.footer.height}px)`);
      assert.ok(inlineResponsive.footer.buttons.length >= 2, `${width}px : boutons du footer présents`);
      assert.ok(inlineResponsive.footer.buttons.every(button => button.height >= (width <= 760 ? 44 : 40)), `${width}px : hauteur des boutons du footer conservée`);
      assert.deepEqual(inlineResponsive.footer.buttons.map(button => button.label), ["Annuler", "Enregistrer"], `${width}px : libellés du footer inchangés`);
      assert.equal(new Set(inlineResponsive.footer.buttons.map(button => button.top)).size, 1, `${width}px : boutons Annuler/Enregistrer restent sur une seule ligne`);
      if (width === 390) {
        await page.locator("#genealogyProposeProofForPersonBtn").scrollIntoViewIfNeeded();
        const lastControl = await page.evaluate(() => {
          const last = document.getElementById("genealogyProposeProofForPersonBtn").getBoundingClientRect();
          const footer = document.querySelector("#personPageEditHost .person-actions").getBoundingClientRect();
          return { lastBottom: Math.round(last.bottom), footerTop: Math.round(footer.top) };
        });
        assert.ok(lastControl.lastBottom <= lastControl.footerTop + 1, `390px : dernière action visible au-dessus du footer (${JSON.stringify(lastControl)})`);
      }
      await page.locator('#personPageEditHost [data-close="personDialog"]').click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    }

    // Timeline : âges calculés uniquement lorsque les dates sont exactes.
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-d"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const exactAges = await page.evaluate(() => ({
      titles: [...document.querySelectorAll("#personPageTimeline .timeline-title")].map(node => node.textContent.trim()),
      ages: [...document.querySelectorAll("#personPageTimeline .timeline-age")].map(node => node.textContent.trim()),
      ageDisplay: getComputedStyle(document.querySelector("#personPageTimeline .timeline-age")).display
    }));
    assert.deepEqual(exactAges.titles, ["Naissance", "Mariage", "Décès"], "parcours complet : naissance, mariage, décès");
    assert.deepEqual(exactAges.ages, ["· 26 ans", "· 26 ans"], "âges au mariage et au décès, aucun à la naissance");
    assert.ok(["inline", "block"].includes(exactAges.ageDisplay), `âge visible sur desktop (${exactAges.ageDisplay})`);
    const desktopTimeline = await page.evaluate(() => ({
      titles: [...document.querySelectorAll("#personPageTimeline .timeline-title--desktop")].map(node => getComputedStyle(node).textTransform === "uppercase" ? node.textContent.toLocaleUpperCase("fr-FR") : node.textContent),
      dates: [...document.querySelectorAll("#personPageTimeline .timeline-date--desktop")].map(node => node.textContent),
      ages: [...document.querySelectorAll("#personPageTimeline .timeline-age--desktop")].map(node => node.textContent),
      detail: document.querySelector('#personPageTimeline [data-life-event="union-person-page-family-d"] .timeline-detail--desktop')?.textContent
    }));
    assert.deepEqual(desktopTimeline.titles, ["NAISSANCE", "MARIAGE", "DÉCÈS"], "intitulés desktop centrés au-dessus de l’axe");
    assert.deepEqual(desktopTimeline.dates, ["25/08/1904", "06/12/1930", "28/07/1931"], "dates exactes desktop au format JJ/MM/AAAA");
    assert.deepEqual(desktopTimeline.ages, ["26 ans", "26 ans"], "âge desktop sur la ligne de date sans séparateur quand absent");
    assert.match(desktopTimeline.detail, /avec Émile Conti/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-d"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const mobileExact = await page.evaluate(() => {
      const title = document.getElementById("personPageTitle").getBoundingClientRect();
      const dates = [...document.querySelectorAll("#personPageEssentials .person-detail-dates")].map(row => row.getBoundingClientRect());
      const portrait = document.getElementById("personPagePortrait").getBoundingClientRect();
      const coreTop = Math.min(title.top, ...dates.map(rect => rect.top));
      const coreBottom = Math.max(title.bottom, ...dates.map(rect => rect.bottom));
      return {
        age: getComputedStyle(document.querySelector("#personPageTimeline .timeline-age")).display,
        desktopOnly: getComputedStyle(document.querySelector("#personPageTimeline .timeline-desktop-content")).display,
        status: getComputedStyle(document.querySelector("#personPageEssentials .person-detail-status")).display,
        photoCenterDelta: Math.round(((portrait.top + portrait.bottom) / 2 - (coreTop + coreBottom) / 2) * 10) / 10,
        titleLines: Math.round(title.height / Number.parseFloat(getComputedStyle(document.getElementById("personPageTitle")).lineHeight)),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.match(mobileExact.age, /inline|block|flex/, `âge exact visible sur mobile (${mobileExact.age})`);
    assert.equal(mobileExact.desktopOnly, "none", "la structure desktop est masquée et n’altère pas le rendu mobile");
    assert.ok(["flex", "inline-flex"].includes(mobileExact.status), `badge Décédé visible sur mobile (${mobileExact.status})`);
    assert.ok(Math.abs(mobileExact.photoCenterDelta) <= 2.5, `portrait centré sur le nom et les dates malgré les badges (${mobileExact.photoCenterDelta}px)`);
    assert.ok(mobileExact.titleLines >= 1, `nom long conservé sur une ou plusieurs lignes (${mobileExact.titleLines})`);
    assert.ok(mobileExact.overflow <= 1, `mobile sans débordement (${mobileExact.overflow}px)`);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const emptyEditCards = await page.evaluate(() => ({
      documents: document.getElementById("personDocumentsList").innerText,
      proofs: document.getElementById("personGenealogyEvidenceList").innerText,
      docsCardParent: document.getElementById("personDocumentsSection").parentElement.id,
      proofCardParent: document.getElementById("personGenealogyEvidenceSection").parentElement.id
    }));
    assert.match(emptyEditCards.documents, /Aucun document associé/, "état vide des Documents conservé en modification mobile");
    assert.match(emptyEditCards.proofs, /Aucune preuve associée/, "état vide des Preuves conservé en modification mobile");
    assert.equal(emptyEditCards.docsCardParent, "personDocumentsPanel", "carte Documents reste dans le formulaire unique");
    assert.equal(emptyEditCards.proofCardParent, "personDocumentsPanel", "carte Preuves reste dans le formulaire unique");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => window.__personPageTest.update("person-page-d", {
      firstName: "Rosa Margherita Teresa", middleName: "Elisabetta", lastName: "Giovannoni Conti"
    }));
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-d"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const longNameMobile = await page.evaluate(() => {
      const title = document.getElementById("personPageTitle");
      const titleBox = title.getBoundingClientRect();
      const dates = [...document.querySelectorAll("#personPageEssentials .person-detail-dates")].map(row => row.getBoundingClientRect());
      const portrait = document.getElementById("personPagePortrait").getBoundingClientRect();
      const coreTop = Math.min(titleBox.top, ...dates.map(box => box.top));
      const coreBottom = Math.max(titleBox.bottom, ...dates.map(box => box.bottom));
      return {
        titleLines: Math.round(titleBox.height / Number.parseFloat(getComputedStyle(title).lineHeight)),
        photoDelta: Math.round(((portrait.top + portrait.bottom) / 2 - (coreTop + coreBottom) / 2) * 10) / 10,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.ok(longNameMobile.titleLines >= 2, `nom long sur plusieurs lignes à 320px (${longNameMobile.titleLines})`);
    assert.ok(Math.abs(longNameMobile.photoDelta) <= 2.5, `photo centrée face au nom long (${longNameMobile.photoDelta}px)`);
    assert.ok(longNameMobile.overflow <= 1, `nom long sans débordement horizontal (${longNameMobile.overflow}px)`);

    // Navigation par ancres : haut de section sous la barre sticky de navigation.
    const measureAnchor = () => page.evaluate(() => {
      const nav = document.getElementById("personPageSectionNav").getBoundingClientRect();
      const active = document.querySelector("#personPageSectionNav [aria-current='location']");
      const target = {
        identity: document.getElementById("personPageOverview"),
        family: document.getElementById("personPageFamily"),
        documents: document.getElementById("personPageDocuments"),
        research: document.getElementById("personPageResearch")
      }[active.dataset.personPageSection];
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const stickyTop = Number.parseFloat(getComputedStyle(document.getElementById("personPageSectionNav")).top);
      const targetTop = target.getBoundingClientRect().top;
      return {
        gap: targetTop - (stickyTop + nav.height),
        gapNow: targetTop - nav.bottom,
        saturated: window.scrollY >= maxScroll - 1,
        scrollY: Math.round(window.scrollY),
        offsetVar: document.documentElement.style.getPropertyValue("--person-page-anchor-offset"),
        scrollMargin: getComputedStyle(target).scrollMarginTop
      };
    });
    const clickSection = async section => {
      await page.locator(`[data-person-page-section="${section}"]`).click();
      await page.waitForTimeout(800);
      return measureAnchor();
    };
    for (const width of [1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      await page.waitForTimeout(400);
      for (const [from, to] of [["identity", "documents"], ["documents", "identity"], ["research", "identity"], ["family", "research"], ["research", "family"]]) {
        for (const [label, section] of [[from, from], [`${from} → ${to}`, to]]) {
          const result = await clickSection(section);
          assert.ok(result.gapNow >= 0, `${width}px : ${label} — titre non masqué par la barre (${Math.round(result.gapNow)}px)`);
          if (!result.saturated) assert.ok(result.gap >= 14 && result.gap <= 24, `${width}px : ${label} — section sous la barre sticky (${Math.round(result.gap)}px)`);
        }
      }
      // Retour vers une section déjà active après défilement manuel.
      await clickSection("documents");
      await page.evaluate(() => window.scrollBy({ top: 300, behavior: "instant" }));
      const afterManual = await clickSection("documents");
      assert.ok(afterManual.gapNow >= 0, `${width}px : réactivation après défilement manuel — titre non masqué (${Math.round(afterManual.gapNow)}px)`);
      if (!afterManual.saturated) assert.ok(afterManual.gap >= 14 && afterManual.gap <= 24, `${width}px : réactivation après défilement manuel (${Math.round(afterManual.gap)}px)`);
    }

    for (const width of [390, 768, 900]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      await page.locator('[data-person-page-section="family"]').click();
      await page.waitForTimeout(800);
      const mobileAnchor = await page.evaluate(() => {
        const nav = document.getElementById("personPageSectionNav");
        const navBox = nav.getBoundingClientRect();
        const section = document.getElementById("personPageFamily");
        return { position: getComputedStyle(nav).position, gap: section.getBoundingClientRect().top - navBox.bottom, scrollMargin: getComputedStyle(section).scrollMarginTop };
      });
      assert.equal(mobileAnchor.position, "sticky", `${width}px : navigation reste sticky`);
      assert.ok(mobileAnchor.gap >= 14, `${width}px : ancre Famille visible sous le slider (${mobileAnchor.gap}px)`);
    }

    // Lien Retour : position identique en consultation et en modification (1280 px).
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const backConsultation = await page.evaluate(() => document.getElementById("personPageBackBtn").getBoundingClientRect().top);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const backEdition = await page.evaluate(() => document.getElementById("personPageBackBtn").getBoundingClientRect().top);
    assert.ok(Math.abs(backConsultation - backEdition) <= 1, `retour à position identique en consultation et modification (${backConsultation}px / ${backEdition}px)`);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    // Documents : rendu identique entre consultation et modification, crayon indépendant.
    const readDocumentCards = inEdit => page.evaluate(inEdition => {
      const card = inEdition
        ? document.querySelector("#personDocumentsList .person-doc-card--pdf")
        : document.querySelector("#personPageDocuments .person-doc-card--pdf");
      const thumb = card.querySelector(".person-doc-thumb");
      const meta = card.querySelector(".person-doc-meta");
      const title = card.querySelector(".person-doc-title");
      const subrow = card.querySelector(".person-doc-subrow");
      return {
        height: Math.round(card.getBoundingClientRect().height),
        width: Math.round(card.getBoundingClientRect().width),
        thumb: Math.round(thumb.getBoundingClientRect().height),
        meta: Math.round(meta.getBoundingClientRect().height),
        title: Math.round(title.getBoundingClientRect().height),
        subrow: Math.round(subrow.getBoundingClientRect().height),
        format: getComputedStyle(card.querySelector(".person-detail-document-format-visual")).display,
        editCount: card.querySelectorAll(".person-doc-edit").length
      };
    }, inEdit);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    const consultCards = await readDocumentCards(false);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const editCards = await readDocumentCards(true);
    assert.equal(consultCards.format, "grid", "pictogramme de format affiché en consultation");
    assert.equal(editCards.format, consultCards.format, "pictogramme de format identique en modification");
    assert.equal(consultCards.editCount, 0, "aucun crayon en consultation");
    assert.equal(editCards.editCount, 1, "un crayon en modification");
    assert.ok(Math.abs(editCards.height - consultCards.height) <= 1, `hauteurs identiques (${consultCards.height}px / ${editCards.height}px)`);
    assert.ok(Math.abs(editCards.width - consultCards.width) <= 1, `largeurs identiques (${consultCards.width}px / ${editCards.width}px)`);
    assert.ok(Math.abs(editCards.thumb - consultCards.thumb) <= 1, `zones vignette identiques (${consultCards.thumb}px / ${editCards.thumb}px)`);
    assert.ok(Math.abs(editCards.meta - consultCards.meta) <= 1, `zones d'information identiques (${consultCards.meta}px / ${editCards.meta}px)`);
    assert.equal(editCards.title, consultCards.title, "titres de la même hauteur");
    assert.equal(editCards.subrow, consultCards.subrow, "métadonnées de la même hauteur");
    await page.locator("#personDocumentsList .person-doc-card--pdf .person-doc-edit").click();
    await page.waitForTimeout(500);
    const afterPencil = await page.evaluate(() => ({
      documentDialog: document.getElementById("documentDialog").open,
      documentPage: !document.getElementById("documentDetailView").hidden,
      personDialog: document.getElementById("personDialog").open,
      personPage: !document.getElementById("personDetailView").hidden,
      editHost: !document.getElementById("personPageEditHost").hidden
    }));
    assert.equal(afterPencil.documentDialog, true, "le crayon ouvre le formulaire de modification du document");
    assert.equal(afterPencil.documentPage, false, "le crayon n'ouvre pas la page de consultation du document");
    assert.equal(afterPencil.personDialog, false, "la modale historique personne ne s'ouvre pas par-dessus l'édition");
    assert.equal(afterPencil.personPage, true, "la page Personne reste affichée");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("documentDialog").open);
    await page.waitForTimeout(300);
    const afterDocumentClose = await page.evaluate(() => {
      const dialog = document.getElementById("personDialog");
      return {
        personDialogExists: !!dialog,
        personDialogTag: dialog ? dialog.tagName : "absent",
        personDialogOpen: dialog ? dialog.open : null,
        personPage: !document.getElementById("personDetailView").hidden,
        editHost: !document.getElementById("personPageEditHost").hidden
      };
    });
    assert.equal(afterDocumentClose.personDialogOpen, false, `la fermeture du formulaire ne rouvre pas la modale personne (${JSON.stringify(afterDocumentClose)} | erreurs: ${errors.join(" | ")})`);
    assert.equal(afterDocumentClose.personPage, true, "la page Personne reste affichée après le crayon");

    await page.evaluate(() => window.__personPageTest.openTree());
    await page.waitForSelector("#treeScene .person");
    await page.locator('#treeScene .person[data-person-id="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    assert.equal((await page.locator("#personPageTitle").textContent()).trim(), "Adélaïde Maria Rossi", "ouverture de la page depuis l’arbre");

    /* CTA sticky : consultation uniquement, seuil haut, sorties de fiche et responsive. */
    const stickyBar = page.locator("#personPageStickyActions");
    assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false, "à l’ouverture, les CTA restent uniquement en haut");
    assert.deepEqual(await stickyBar.locator(":scope > .btn").allTextContents(), ["Voir l’arbre", "Modifier"], "libellés complets des CTA sticky");
    for (const width of [320, 375, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForTimeout(120);
      assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false, `${width}px : barre cachée avec les CTA d’origine visibles`);
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      await page.waitForFunction(() => document.getElementById("personPageStickyActions").classList.contains("is-visible"), undefined, { timeout: 5000 });
      const stickyLayout = await page.evaluate(() => {
        const bar = document.getElementById("personPageStickyActions");
        const box = bar.getBoundingClientRect();
        const tree = document.getElementById("personPageStickyViewTreeBtn").getBoundingClientRect();
        const edit = document.getElementById("personPageStickyEditBtn").getBoundingClientRect();
        const originalTree = document.getElementById("personPageViewTreeBtn").getBoundingClientRect();
        const originalEdit = document.getElementById("personPageEditBtn").getBoundingClientRect();
        const lastSection = document.getElementById("personPageResearch").getBoundingClientRect();
        return {
          barPosition: getComputedStyle(bar).position,
          barWidth: Math.round(box.width),
          barHeight: Math.round(box.height),
          buttonsSameRow: Math.abs(tree.top - edit.top) <= 1 && Math.abs(tree.bottom - edit.bottom) <= 1,
          originalsOffscreen: originalTree.bottom <= 0 || originalTree.top >= innerHeight
            ? (originalEdit.bottom <= 0 || originalEdit.top >= innerHeight)
            : false,
          lastContentAboveBar: lastSection.bottom <= box.top,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        };
      });
      assert.equal(stickyLayout.barPosition, "fixed", `${width}px : barre fixe`);
      assert.ok(stickyLayout.buttonsSameRow, `${width}px : CTA côte à côte`);
      assert.ok(stickyLayout.originalsOffscreen, `${width}px : CTA d’origine et sticky jamais visibles simultanément`);
      assert.ok(stickyLayout.lastContentAboveBar, `${width}px : dernier contenu accessible au-dessus de la barre`);
      assert.ok(stickyLayout.pageOverflow <= 1, `${width}px : aucun débordement horizontal`);
      if (width <= 390) assert.ok(stickyLayout.barWidth <= width, `${width}px : barre contenue dans le viewport mobile`);
      else assert.ok(stickyLayout.barWidth <= 512, "desktop : barre de largeur contenue");
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForFunction(() => !document.getElementById("personPageStickyActions").classList.contains("is-visible"), undefined, { timeout: 5000 });
    }

    for (const width of [1440, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      await page.waitForFunction(() => document.getElementById("personPageStickyActions").classList.contains("is-visible"), undefined, { timeout: 5000 });
      await stickyBar.locator("#personPageStickyEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false,
        `${width}px : passage en modification masque immédiatement la barre sticky`);
      assert.equal(await page.locator("#personPageEditBtn").isHidden(), true,
        `${width}px : CTA d’origine masqué en modification comme auparavant`);
      const editResearchPosition = await page.evaluate(() => {
        const section = document.querySelector("#personPageEditHost #personGenealogyEvidenceSection");
        const box = section?.getBoundingClientRect();
        return { exists: Boolean(section), top: box?.top ?? null, bottom: box?.bottom ?? null, viewportHeight: innerHeight };
      });
      assert.ok(editResearchPosition.exists && editResearchPosition.top < editResearchPosition.viewportHeight && editResearchPosition.bottom > 0,
        `R59 ${width}px : le passage depuis le bas conserve Recherches visible (${JSON.stringify(editResearchPosition)})`);
      await page.locator('#personPageEditHost [data-close="personDialog"]').click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
      const returnedResearchPosition = await page.locator("#personPageResearch").evaluate(section => {
        const box = section.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, height: box.height, viewportHeight: innerHeight };
      });
      assert.ok(returnedResearchPosition.top < returnedResearchPosition.viewportHeight && returnedResearchPosition.bottom > 0,
        `R59 ${width}px : Annuler revient à Recherches (${JSON.stringify(returnedResearchPosition)})`);
    }
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.waitForFunction(() => document.getElementById("personPageStickyActions").classList.contains("is-visible"), undefined, { timeout: 5000 });
    await stickyBar.locator("#personPageStickyViewTreeBtn").click();
    await page.waitForFunction(() => document.getElementById("personDetailView").hidden && !document.getElementById("appMain").hidden);
    assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false, "ouverture de l’arbre : barre sticky retirée");
    await page.evaluate(() => window.__personPageTest.openDirectory());
    assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false, "Annuaire : aucune barre sticky Personne");
    await page.locator('#directoryList [data-directory-person="person-page-b"]').click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Carlo"));
    assert.equal(await stickyBar.evaluate(bar => bar.classList.contains("is-visible")), false, "autre fiche ouverte : barre initialement masquée");

    /* Parcours de vie desktop : jalons fondamentaux interactifs et panneau intégré. */
    const lifeTriggers = page.locator('#personPageTimeline [data-life-event]');
    assert.equal(await lifeTriggers.count(), 2, "Carlo : naissance et mariage interactifs");
    assert.equal(await page.locator('#personPageTimeline .timeline-title').count(), 2, "Carlo : naissance et mariage affichés");
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden && document.querySelectorAll('#personPageTimeline .timeline-title').length === 3, undefined, { timeout: 10000 });
    await page.setViewportSize({ width: 1280, height: 850 });
    assert.equal(await lifeTriggers.count(), 3, "Ada : naissance, mariage et décès interactifs");
    assert.deepEqual(await page.locator('#personPageTimeline .timeline-title').allTextContents(), ["Naissance", "Mariage", "Décès"], "ordre des jalons fondamentaux");
    assert.equal(await page.locator('#personPageTimeline .timeline-attestation-indicator').count(), 1,
      "une justification active du fait reste comptée même sans ligne legacy");
    assert.match(await page.locator('#personPageTimeline .timeline-attestation-indicator').innerText(), /1 justificatif/,
      "compteur de justification documentaire actif exact");
    assert.equal(await page.locator("#personPageTimeline .person-page-event-documents, #personPageTimeline ol [data-view-document]").count(), 0,
      "R60 : aucun bouton de document isolé sous les événements de la frise");
    const desktopChevron = await page.locator('#personPageTimeline .timeline-event-trigger .timeline-event-chevron').first().evaluate(element => getComputedStyle(element).display);
    assert.equal(desktopChevron, "none", "chevron masqué sur la frise desktop");
    const birthTrigger = page.locator('#personPageTimeline [data-life-event="birth"]');
    await birthTrigger.hover();
    await page.waitForTimeout(250);
    const hoverBackground = await birthTrigger.evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(hoverBackground, "rgba(0, 0, 0, 0)", "survol de toute la zone interactive");
    await birthTrigger.click();
    const desktopPanel = page.locator("#personPageTimelineDetail .person-page-timeline-detail-panel");
    await page.waitForFunction(() => !document.getElementById("personPageTimelineDetail").hidden);
    assert.equal(await desktopPanel.count(), 1, "panneau intégré ouvert sous la frise");
    assert.equal(await desktopPanel.getAttribute("aria-labelledby"), await birthTrigger.getAttribute("id"), "panneau associé au déclencheur");
    assert.equal(await desktopPanel.locator(":scope > h4").innerText(), "Naissance", "type de l’événement affiché");
    assert.equal(await desktopPanel.locator(".life-event-attestations").count(), 0, "aucune section attestations vide");
    assert.equal(await desktopPanel.locator("[data-view-document]").count(), 0,
      "R82 : plus de bouton documentaire isolé — le document du justificatif affiché se consulte depuis son détail");
    assert.equal(await desktopPanel.locator('[data-view-proof="person-page-proof"]').count(), 1,
      "R60/R82 : le justificatif reste accessible dans le panneau de détail de l’événement");
    assert.equal(await desktopPanel.locator("[data-view-proof]").count(), 1,
      "R82 : aucune double présentation du même document source dans le même bloc");
    const birthFacts = await desktopPanel.evaluate(panel => {
      const box = panel.querySelector(".life-event-primary-facts");
      const facts = [...panel.querySelectorAll(".life-event-primary-facts .source-detail-fact")];
      return {
        display: box ? getComputedStyle(box).display : "absent",
        labels: facts.map(fact => fact.querySelector("strong")?.textContent),
        sameRow: facts.length >= 2 ? Math.abs(facts[0].getBoundingClientRect().top - facts[1].getBoundingClientRect().top) <= 2 : null
      };
    });
    assert.equal(birthFacts.display, "flex", "date et lieu regroupés sur une ligne souple");
    assert.deepEqual(birthFacts.labels, ["Date", "Lieu"], "libellés des informations conservés");
    assert.equal(birthFacts.sameRow, true, "date et lieu sur la même ligne quand la largeur le permet");
    assert.equal(await desktopPanel.locator("[data-life-event-manage], [data-life-event-att-add], [data-life-event-att-edit], [data-journey-attestation-add]").count(), 0, "panneau strictement en lecture seule");
    assert.equal(await page.locator('#lifeEventDialog').count(), 0, "aucun volet latéral");
    assert.equal(await page.locator('#personPageEditHost').isHidden(), true, "aucune activation de Modification");
    const borderTop = await desktopPanel.evaluate(element => getComputedStyle(element).borderTopColor);
    assert.equal(borderTop, "rgb(40, 75, 63)", "bordure supérieure verte pour la Naissance");
    assert.equal(await desktopPanel.locator(".timeline-detail-marker").count(), 1, "triangle de repérage présent");
    const selectedBackground = await birthTrigger.evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(selectedBackground, hoverBackground, "état sélectionné distinct du survol");
    const selectedLine = await birthTrigger.evaluate(button => {
      const jalon = button.closest(".timeline-jalon");
      const line = getComputedStyle(jalon, "::after");
      return {
        selected: button.getAttribute("aria-expanded") === "true",
        zIndex: line.zIndex,
        pointerEvents: line.pointerEvents,
        width: parseFloat(line.width),
        height: parseFloat(line.height),
        position: getComputedStyle(button).position
      };
    });
    assert.ok(selectedLine.selected && selectedLine.width > 0 && selectedLine.height === 2
      && selectedLine.zIndex === "1" && selectedLine.pointerEvents === "none"
      && selectedLine.position === "relative",
    `R61 : le trait horizontal rendu reste au premier plan dans l’état sélectionné (${JSON.stringify(selectedLine)})`);
    assert.equal(await birthTrigger.getAttribute("aria-expanded"), "true", "état ouvert annoncé");
    await birthTrigger.click();
    assert.equal(await page.locator("#personPageTimelineDetail").isHidden(), true, "clic sur l’actif referme le panneau");
    assert.equal(await birthTrigger.getAttribute("aria-expanded"), "false", "état fermé annoncé");
    await page.locator('#personPageTimeline [data-life-event="union-person-page-family"]').click();
    assert.equal(await desktopPanel.locator(":scope > h4").innerText(), "Mariage", "changement d’événement actif");
    assert.equal(await desktopPanel.evaluate(element => getComputedStyle(element).borderTopColor), "rgb(183, 119, 69)", "bordure orange pour l’union");
    assert.equal(await page.locator('#personPageTimeline [data-life-event="birth"]').getAttribute("aria-expanded"), "false", "ancien événement désactivé");
    await page.locator('#personPageTimeline [data-life-event="death"]').click();
    assert.equal(await desktopPanel.locator(":scope > h4").innerText(), "Décès", "remplacement par le décès");
    assert.equal(await desktopPanel.evaluate(element => getComputedStyle(element).borderTopColor), "rgb(166, 66, 56)", "bordure rouge pour le décès");
    await page.locator('#personPageTimeline [data-life-event="death"]').click();

// Naissance : le CTA est dans les champs du fait majeur, en Modification.
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 });
    assert.equal(await page.locator("#personLifeTimeline").isHidden(), true, "frise toujours masquée en Modification");
    const birthAdd = page.locator("#birthAttestationControl [data-journey-attestation-add]");
    assert.equal(await birthAdd.innerText(), "Ajouter un justificatif");
    const desktopBirthLayout = await page.evaluate(() => {
      const place = document.querySelector("#place").getBoundingClientRect();
      const button = document.querySelector("#birthAttestationControl .life-attestation-add").getBoundingClientRect();
      return { buttonLeft: button.left, placeRight: place.right };
    });
    assert.ok(desktopBirthLayout.buttonLeft >= desktopBirthLayout.placeRight - 2, "desktop : CTA aligné à droite des champs Naissance");
    await birthAdd.click();
    assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true, "Naissance : le formulaire s’ouvre dans la modale");
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Ajouter un justificatif de naissance",
      "UX01 : le titre reflète le fait en ajout");
    assert.match(await page.locator("#personAttestationDialogContext").innerText(), /Adélaïde(?: Maria)? Rossi.*1891.*Palermo modifiée/,
      "UX02 : le sous-titre nomme la personne et le contexte disponible");
    const dynamicTitles = await page.evaluate(() => [
      ["birth", "Ajouter un justificatif de naissance"],
      ["death", "Modifier un justificatif de décès"],
      ["marriage", "Ajouter un justificatif de mariage"],
      ["residence", "Ajouter un justificatif de résidence"],
      ["profession", "Modifier un justificatif de profession"],
      ["event", "Ajouter un justificatif d’événement de vie"],
      ["unknown", "Ajouter un justificatif"],
      ["document", "Modifier un justificatif de décès", "person.death.date"]
    ].map(([kind, expected, targetType = ""]) => ({
      actual: window.__personPageTest.attestationTitleFor(kind, kind === "death" || kind === "profession" || targetType ? "edit" : "add", targetType),
      expected
    })));
    assert.ok(dynamicTitles.every(item => item.actual === item.expected), `UX01 : titres dynamiques testés ensemble (${JSON.stringify(dynamicTitles)})`);
    if (attestationCaptureDir) await capturePersonAttestation(page, "attestation-1280-naissance-documents.png");
    assert.equal(await page.locator("#birthAttestationList [data-journey-form]").count(), 0, "Naissance : formulaire absent de la fiche sous-jacente");
    /* La date n'est plus exigée : le formulaire s'enregistre sans elle. */
    assert.deepEqual(await page.locator("#personAttestationDialog [data-collection-step]").allTextContents(), ["Documents", "Informations", "Commentaire"], "les trois étapes sont présentes depuis le contexte Naissance");
    await openAttestationDocumentPicker(page);
    assert.equal(await page.locator("#personAttestationDialog [data-collection-next]").isDisabled(), true,
      "Continuer est validé tant qu’aucun document n’est sélectionné");
    assert.equal(await page.locator("[data-journey-document-pick]").count(), 4, "documents rattachés proposés dans la rubrique");
    assert.equal(await page.locator('[data-journey-document-pick="person-page-unlinked"]').count(), 0, "document non associé exclu par défaut");
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    assert.equal(await page.locator("#collectionDocuments .collection-functional-block").count(), 0,
      "UX03/UX04 : le cadre et le titre Documents justificatifs redondants sont absents");
    assert.equal(await page.locator("#collectionDocuments h4").count(), 0,
      "UX03 : aucun titre introductif redondant dans Documents");
    const tileOrder = await page.locator("#personAttestationDialog #journeyQuickDocumentList .attestation-pick-row").first().evaluate(row => {
      const control = row.querySelector(".attestation-pick-check").getBoundingClientRect();
      const title = row.querySelector(".attestation-document-title").getBoundingClientRect();
      return control.left < title.left;
    });
    assert.equal(tileOrder, true, "UX05 : la commande +/sélection reste à gauche de la tuile documentaire");
    const surfaceColors = await page.evaluate(() => {
      const style = selector => getComputedStyle(document.querySelector(selector)).backgroundColor;
      const documentPanel = document.querySelector("#collectionDocuments .attestation-doc-panel");
      const formPanel = document.querySelector("#collectionInformations .attestation-form-panel");
      return {
        personDocuments: getComputedStyle(documentPanel).backgroundColor,
        library: getComputedStyle(document.querySelector("#collectionDocuments .attestation-doc-panel:nth-child(2)")).backgroundColor,
        infoFrame: getComputedStyle(formPanel).backgroundColor,
        selectedTile: style("#journeyQuickDocumentList .attestation-pick-row:not(.is-selected)"),
        search: style("#collectionDocuments .attestation-doc-panel .field"),
        addDocument: style("#collectionDocuments [data-journey-document-create]"),
        selectedZone: style("#collectionDocuments .attestation-selected-docs")
      };
    });
    assert.equal(surfaceColors.personDocuments, surfaceColors.infoFrame, `UX-R01 : volet Documents et cadre Informations identiques (${JSON.stringify(surfaceColors)})`);
    assert.equal(surfaceColors.library, surfaceColors.infoFrame, "UX-R01 : recherche bibliothèque même fond intermédiaire");
    assert.equal(surfaceColors.selectedTile, "rgb(255, 255, 255)", "UX-R01 : tuile blanche");
    assert.equal(surfaceColors.search, "rgb(255, 255, 255)", "UX-R01 : recherche blanche");
    assert.equal(surfaceColors.addDocument, "rgb(255, 255, 255)", "UX-R01 : ajout document blanc");
    assert.equal(surfaceColors.selectedZone, surfaceColors.infoFrame, "UX-R06 V64 : bloc Documents sélectionnés sur la surface intermédiaire");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    assert.equal(await page.locator("#collectedSectionTitle").innerText(), "Information à justifier",
      "UX06 : intitulé contextualisé simplifié");
    const contextualClose = page.locator("#collectionInformations .collected-step-heading [data-journey-panel-close]");
    assert.equal(await contextualClose.count(), 1, "UX06 : l’action d’annulation de la justification reste disponible dans l’en-tête");
    assert.equal(await contextualClose.locator("svg use").count(), 1, "UX06 : l’icône d’annulation conserve son rendu");
    assert.equal(await page.locator("#contextualJustificationPrompt").count(), 0,
      "R41 : aucune phrase explicative redondante ne subsiste sous Information à justifier");
    assert.equal(await page.locator("#journeyInfoPanel").getByText("Justifier une information existante").count(), 0,
      "UX06 : le titre d'action redondant est supprimé");
    assert.equal(await page.locator("#journeyInfoPanel .attestation-panel-head").count(), 0,
      "UX06 : aucun en-tête vide n’est conservé dans le panneau");
    assert.equal(await page.locator("#contextualDocumentLabel").count(), 0,
      "UX06 : le libellé isolé Document concerné est supprimé");
    if (attestationCaptureDir) await capturePersonAttestation(page, "attestation-1280-naissance-informations.png");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : Confirme est sélectionné en ajout contextuel");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : la qualification contextuelle n’est pas modifiable");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    for (const width of [1280, 768, 390, 375, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const actualSpacing = await page.evaluate(() => {
        const title = document.querySelector("#collectionInformations .collected-step-heading h4");
        const container = document.querySelector("#collectionInformations .attestation-form-panel.attestation-contextual-content");
        const label = document.querySelector("#journeyDateYear")?.closest("label");
        const field = document.querySelector("#journeyDateYear")?.closest(".attestation-clearable-field");
        const firstGroup = container?.querySelector("#journeyInfoPanel .attestation-source-value-fields");
        const groups = [...(firstGroup?.querySelectorAll(":scope > .attestation-source-date") || [])]
          .filter(element => element.getClientRects().length && !element.closest("[hidden]"));
        const close = document.querySelector("#collectionInformations .collected-step-heading [data-journey-panel-close]");
        const labelText = label?.querySelector(".attestation-date-field-label");
        const textRect = labelText?.getBoundingClientRect();
        const titleRect = title?.getBoundingClientRect();
        const containerRect = container?.getBoundingClientRect();
        const labelRect = label?.getBoundingClientRect();
        const fieldRect = field?.getBoundingClientRect();
        const closeRect = close?.getBoundingClientRect();
        return {
          titleToContainer: containerRect && titleRect ? containerRect.top - titleRect.bottom : null,
          containerToLabel: firstGroup && containerRect ? firstGroup.getBoundingClientRect().top - containerRect.top : null,
          labelToField: fieldRect && textRect ? fieldRect.top - textRect.bottom : null,
          groupGap: groups.length > 1
            ? groups[1].getBoundingClientRect().top - groups[0].getBoundingClientRect().bottom : null,
          closeCenterDelta: closeRect && titleRect
            ? Math.abs((closeRect.top + closeRect.height / 2) - (titleRect.top + titleRect.height / 2)) : null
        };
      });
      if (width >= 761) {
        assert.equal(actualSpacing.titleToContainer, 16, `R51 : titre/conteneur (${width}px)`);
        assert.ok(Math.abs(actualSpacing.containerToLabel - 16) <= 1,
          `R51 : haut du conteneur/premier groupe de champs à 16 px (${width}px) ${JSON.stringify(actualSpacing)}`);
        assert.equal(actualSpacing.closeCenterDelta, 0, `R51 : fermeture alignée sur le titre (${width}px)`);
      }
      assert.ok(Math.abs(actualSpacing.labelToField - 6) <= 1,
        `R56 : libellé/champ rendu à 6 px (tolérance de mesure subpixel) à ${width}px (${actualSpacing.labelToField}px)`);
      assert.equal(actualSpacing.groupGap, 16, `R56 : écart rendu entre champs (${width}px)`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator("#journeyDateYear").fill("1890");
    await page.locator("#journeyAssociationInterpretation").fill("Mention d’état civil vérifiée dans l’acte.");
    await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
    assert.equal(await page.locator('#journeyDocumentSelection [data-journey-document-remove="person-page-document"]').count(), 1,
      "Précédent conserve le document choisi");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    assert.equal(await page.locator("#journeyDateYear").inputValue(), "1890", "Précédent conserve la valeur structurée saisie");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "Précédent conserve la qualification");
    assert.equal(await page.locator("#journeyAssociationInterpretation").inputValue(), "Mention d’état civil vérifiée dans l’acte.",
      "Précédent conserve la précision documentaire");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    const stableGeometry = [];
    for (const step of ["documents", "informations", "summary"]) {
      if (step === "summary") await page.locator("#personAttestationDialog [data-collection-next]").click();
      else await page.locator(`#personAttestationDialog [data-collection-step="${step}"]`).click();
      stableGeometry.push(await page.locator("#personAttestationDialog").evaluate(dialog => {
        const rect = element => {
          const value = element.getBoundingClientRect();
          return [value.x, value.y, value.width, value.height].map(number => Math.round(number));
        };
        return {
          dialog: rect(dialog),
          header: rect(dialog.querySelector(".modal-head")),
          tabs: rect(dialog.querySelector(".collected-step-nav")),
          footer: rect(dialog.querySelector("#personAttestationDialogActions")),
          body: rect(dialog.querySelector(".person-attestation-modal-body"))
        };
      }));
    }
    assert.ok(stableGeometry.every(value => JSON.stringify(value) === JSON.stringify(stableGeometry[0])),
      `UX09/UX10 : dimensions et positions restent identiques entre les étapes (${JSON.stringify(stableGeometry)})`);
    for (const [width, height] of [[320, 844], [375, 812], [390, 844], [844, 390], [740, 360]]) {
      await page.setViewportSize({ width, height });
      const responsiveGeometry = [];
      for (const step of ["documents", "informations", "summary"]) {
        if (step === "summary") await page.locator("#personAttestationDialog [data-collection-next]").click();
        else await page.locator(`#personAttestationDialog [data-collection-step="${step}"]`).click();
        const responsive = await page.evaluate(() => {
          const dialog = document.querySelector("#personAttestationDialog");
          const bounds = dialog.getBoundingClientRect();
          const actions = dialog.querySelector("#personAttestationDialogActions");
          const cancel = actions.querySelector("[data-journey-attestation-cancel]").getBoundingClientRect();
          const previousButton = actions.querySelector("[data-collection-previous]");
          const previous = previousButton.getBoundingClientRect();
          const primaryButton = actions.querySelector("[data-collection-next]:not([hidden])") || actions.querySelector("[data-journey-attestation-save]:not([hidden])");
          const primary = primaryButton.getBoundingClientRect();
          const footerStyles = [];
          for (let node = primaryButton; node && node !== dialog.parentElement; node = node.parentElement) {
            const style = getComputedStyle(node);
            const box = node.getBoundingClientRect();
            footerStyles.push({
              node: node.id || node.className || node.tagName,
              display: style.display,
              columns: style.gridTemplateColumns,
              column: style.gridColumn,
              flex: style.flex,
              width: style.width,
              maxWidth: style.maxWidth,
              rect: [box.x, box.width]
            });
            if (node === actions) break;
          }
          const context = document.querySelector("#personAttestationDialogContext");
          const rect = element => {
            const value = element.getBoundingClientRect();
            return [value.x, value.y, value.width, value.height].map(number => Math.round(number));
          };
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            dialogRight: bounds.right,
            viewportWidth: document.documentElement.clientWidth,
            buttonsVisible: [...dialog.querySelectorAll("#personAttestationDialogActions button:not([hidden])")]
              .every(button => button.getBoundingClientRect().height >= 44 && button.getBoundingClientRect().bottom <= innerHeight + 1),
            contextVisible: getComputedStyle(context).display !== "none" && context.getBoundingClientRect().height > 0,
            footer: { cancel, previous, primary, footerStyles },
            geometry: [
              rect(dialog), rect(dialog.querySelector(".modal-head")), rect(dialog.querySelector(".collected-step-nav")),
              rect(dialog.querySelector("#personAttestationDialogActions")), rect(dialog.querySelector(".person-attestation-modal-body"))
            ]
          };
        });
        responsiveGeometry.push(responsive.geometry);
        assert.ok(responsive.overflow <= 1 && responsive.dialogRight <= responsive.viewportWidth + 1,
          `UX14 : aucun débordement à ${width}×${height} / ${step} (${JSON.stringify(responsive)})`);
        assert.ok(responsive.buttonsVisible, `UX14 : boutons de navigation accessibles à ${width}×${height} / ${step}`);
        if (width <= 390) {
          assert.ok(responsive.contextVisible, `UX-R02 : contexte visible sur mobile ${width}px`);
          if (responsive.footer.previous.width === 0) {
            assert.equal(responsive.footer.primary.top, responsive.footer.cancel.top,
              `UX-R17 : deux CTA sur une ligne à ${width}px (${JSON.stringify(responsive.footer)})`);
            assert.ok(Math.abs(responsive.footer.primary.width - responsive.footer.cancel.width) <= 1,
              `UX-R17 : deux colonnes de largeur égale à ${width}px`);
          } else {
            assert.ok(responsive.footer.primary.width >= width - 52,
              `UX-R17 : action principale pleine largeur à ${width}px (${JSON.stringify(responsive.footer)})`);
            assert.ok(responsive.footer.primary.top >= responsive.footer.cancel.top + 44,
              `UX-R17 : action principale en deuxième ligne à ${width}px`);
            assert.ok(responsive.footer.cancel.top < responsive.footer.primary.top,
              `UX-R17 : Annuler en première ligne à ${width}px`);
            assert.ok(responsive.footer.previous.top === responsive.footer.cancel.top
              && responsive.footer.previous.left > responsive.footer.cancel.left,
            `UX-R17 : Précédent à droite d’Annuler à ${width}px`);
          }
        }
        if (width === 390 && height === 844 && attestationCaptureDir) {
          await capturePersonAttestation(page, `mission-001d-ux-390-person-${step === "summary" ? "commentaire" : step}.png`);
        }
      }
      assert.ok(responsiveGeometry.every(value => JSON.stringify(value) === JSON.stringify(responsiveGeometry[0])),
        `UX09/UX10 : gabarit stable à ${width}×${height} (${JSON.stringify(responsiveGeometry)})`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await page.locator("[data-contextual-document-comment]").inputValue(), "",
      "le commentaire documentaire reste facultatif à l’étape Commentaire");
    if (attestationCaptureDir) await capturePersonAttestation(page, "attestation-1280-naissance-commentaire-sans-commentaire.png");
    const commentStepState = await page.evaluate(() => window.__personPageTest.commentStepState());
    assert.equal(await page.locator('#personAttestationDialog [data-journey-attestation-save]').isHidden(), false,
      `l’enregistrement final est disponible à l’étape Commentaire (${JSON.stringify(commentStepState)})`);
    await page.locator('[data-journey-attestation-save]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open, undefined, { timeout: 5000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({
          open: document.getElementById("personAttestationDialog")?.open,
          toast: document.getElementById("toastMessage")?.textContent,
          saveDisabled: document.querySelector("[data-journey-attestation-save]")?.disabled,
          draft: window.__personPageTest.contextualDraft(),
          session: window.__personPageTest.editSessionState()
        }));
        throw new Error(`${error.message}; V58 save state=${JSON.stringify(state)}`);
      });
    let lifeState = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(lifeState.birthAttestations.length, 0, "le justificatif contextualisé ne recrée pas l’ancien modèle d’attestation");
    const pendingBirthProofs = await page.evaluate(() => window.__personPageTest.pendingAssociations());
    const stagedBirthProofs = pendingBirthProofs.filter(association =>
      association.factId === "fact~person~person-page-a~birth.date" && !association.existing);
    assert.equal(stagedBirthProofs.length, 1,
      `le justificatif est préparé sans dupliquer le fait historique distinct (${JSON.stringify(pendingBirthProofs)})`);
    assert.equal(stagedBirthProofs[0].documentId, "person-page-document");
    assert.equal(stagedBirthProofs[0].factType, "person.birth.date", "le fait Date de naissance est automatiquement ciblé");
    assert.ok(stagedBirthProofs.every(association => !association.interpretation?.includes("Commentaire fictif porté au brouillon")),
      "aucun commentaire facultatif n’est requis pour enregistrer le justificatif");
    assert.equal(await page.locator("#birthAttestationList .life-attestation").count(), 0, "aucun justificatif legacy artificiel n’est affiché");

    // Les fenêtres mobiles gardent le CTA dans son groupe sans débordement.
    for (const narrowWidth of [320, 375, 390]) {
      await page.setViewportSize({ width: narrowWidth, height: 844 });
      const narrow = await page.evaluate(() => {
        const group = document.querySelector("#birthAttestationControl").parentElement.getBoundingClientRect();
        const control = document.querySelector("#birthAttestationControl").getBoundingClientRect();
        return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, groupRight: group.right, controlRight: control.right };
      });
      assert.ok(narrow.overflow <= 1, `${narrowWidth}px : aucun débordement horizontal`);
      assert.ok(narrow.controlRight <= narrow.groupRight + 1, `${narrowWidth}px : CTA contenu dans le groupe Naissance`);
      await page.locator("#birthAttestationControl [data-journey-attestation-add]").click();
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
       await expandCollectedSections(page);
      await page.waitForTimeout(180);
      const modal = await page.locator("#personAttestationDialog").evaluate(dialog => {
        const box = dialog.getBoundingClientRect();
        const body = dialog.querySelector(":scope > .person-attestation-modal-body");
        const footer = dialog.querySelector(":scope > .modal-actions");
        return { width: box.width, left: box.left, bottom: box.bottom, viewport: innerWidth, viewportHeight: innerHeight, bodyHeight: body.getBoundingClientRect().height, bodyOverflow: getComputedStyle(body).overflowY, bodyScrollable: body.scrollHeight >= body.clientHeight, footerHeight: footer.getBoundingClientRect().height, pageWidth: document.documentElement.scrollWidth };
      });
      assert.ok(modal.width >= narrowWidth - 3 && modal.left <= 2, `${narrowWidth}px : modale d’attestation quasi pleine largeur (${JSON.stringify(modal)})`);
      assert.ok(Math.abs(modal.bottom - modal.viewportHeight) < 2, `${narrowWidth}px : modale ancrée à la surface visible`);
      assert.ok(modal.bodyHeight > 0 && modal.bodyOverflow === "auto" && modal.bodyScrollable, `${narrowWidth}px : corps défilant disponible`);
      assert.ok(modal.footerHeight > 0 && modal.pageWidth <= narrowWidth + 1, `${narrowWidth}px : pied d’actions visible sans débordement`);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    }
    await page.setViewportSize({ width: 1280, height: 850 });

    // L’enregistrement de la fiche ne transforme pas une collecte en donnée legacy.
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 })
      .catch(async () => {
        const diagnostics = await page.evaluate(() => ({
          toast: document.getElementById("toastMessage")?.innerText || "",
          button: document.getElementById("savePersonBtn")?.innerText || "",
          buttonDisabled: document.getElementById("savePersonBtn")?.disabled,
          buttonType: document.getElementById("savePersonBtn")?.type,
          dialogOpen: document.getElementById("personAttestationDialog")?.open,
          formValid: document.getElementById("personForm")?.checkValidity(),
          invalidFields: [...(document.getElementById("personForm")?.querySelectorAll(":invalid") || [])]
            .map(field => ({ id: field.id, value: field.value, message: field.validationMessage })),
          session: window.__personPageTest.editSessionState()
        }));
        throw new Error(`la fiche Personne n’a pas terminé son enregistrement : ${JSON.stringify(diagnostics)} ; erreurs=${errors.join(" | ")} ; console=${consoleErrors.join(" | ")}`);
      });
    lifeState = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(lifeState.birthAttestations.length, 0, "la sauvegarde de la fiche conserve l’absence d’attestation legacy");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true, "la collecte conserve le document original");

    // Décès : même intégration, avec stockage indépendant sur la fiche personne.
    await page.locator("#deathAttestationControl [data-journey-attestation-add]").click();
    assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), true, "Décès : le formulaire s’ouvre dans la même modale");
    const deathContext = await page.evaluate(() => window.__personPageTest.contextualDraft());
    assert.equal(deathContext.entryKind, "death", `le contexte ouvert est Décès (${JSON.stringify(deathContext)})`);
    assert.match(deathContext.composerFactId, /death/, `le fait prérempli doit être celui du décès (${JSON.stringify(deathContext)})`);
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('#journeyInfoPanel [data-journey-date-type="exact"]').click();
    const deathGapsDesktop = await captureAttestedFieldGaps(page, "v73-r56-deces-1280.png");
    await page.setViewportSize({ width: 390, height: 844 });
    const deathGapsMobile = await captureAttestedFieldGaps(page, "v73-r56-deces-390.png");
    for (const [viewport, gaps] of [["desktop", deathGapsDesktop], ["mobile", deathGapsMobile]]) {
      for (const [field, measure] of Object.entries(gaps)) {
        if (field === "viewportWidth") continue;
        assert.ok(measure && measure.gap === 6,
          `R56 décès ${viewport} ${gaps.viewportWidth}px : écart libellé→bordure visible de ${field} exactement 6 px (${JSON.stringify(gaps)})`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").fill("1931");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : décès contextuel proposé comme Confirme");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : qualification du décès non modifiable");
    await page.locator("#journeyAssociationInterpretation").fill("Mention de décès portée sur l’acte.");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Mention de décès portée sur l’acte.");
    await page.locator('[data-journey-attestation-save]').click();
    assert.equal((await page.evaluate(() => window.__personPageTest.journeyState())).deathAttestations.length, 0,
      "le justificatif du décès ne crée pas l’ancien modèle d’attestation");
    const pendingDeathProofs = await page.evaluate(() => window.__personPageTest.pendingAssociations());
    assert.equal(pendingDeathProofs.filter(association => association.factType === "person.death.date").length, 1,
      `le justificatif du décès rejoint le brouillon Personne (${JSON.stringify(pendingDeathProofs)})`);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 });
    lifeState = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(lifeState.deathAttestations.length, 0, "la sauvegarde de la fiche conserve l’absence d’attestation legacy");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    // Profession : mesure rendue des libellés de profession et d’année attestées.
    await page.locator('#personPageDetailedJourney [data-journey-entry-kind="profession"] [data-journey-attestation-add]').click();
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    const readProfessionGaps = () => page.evaluate(() => {
      const gap = (fieldSelector, labelSelector = "") => {
        const field = document.querySelector(fieldSelector);
        const label = labelSelector ? document.querySelector(labelSelector)
          : field?.closest("label")?.querySelector(".attestation-date-field-label");
        return field && label ? {
          label: label.textContent.trim(),
          gap: Math.round((field.getBoundingClientRect().top - label.getBoundingClientRect().bottom) * 10) / 10
        } : null;
      };
      return {
        profession: gap("#journeySourceValue", 'label[for="journeySourceValue"]'),
        year: gap("#journeyDateYear")
      };
    });
    const professionGaps = await readProfessionGaps();
    if (attestationCaptureDir) {
      await mkdir(attestationCaptureDir, { recursive: true });
      await page.locator("#journeyInfoPanel").screenshot({
        path: join(attestationCaptureDir, "v73-r56-profession-1280.png"), animations: "disabled"
      });
      console.log(`R56 mesures profession: ${JSON.stringify(professionGaps)}`);
    }
    for (const [field, measure] of Object.entries(professionGaps)) {
      assert.ok(measure && measure.gap === 6,
        `R56 profession : écart libellé→champ de ${field} exactement 6 px (${JSON.stringify(professionGaps)})`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const professionGapsMobile = await readProfessionGaps();
    if (attestationCaptureDir) {
      await page.locator("#journeyInfoPanel").screenshot({
        path: join(attestationCaptureDir, "v73-r56-profession-390.png"), animations: "disabled"
      });
      console.log(`R56 mesures profession mobile: ${JSON.stringify(professionGapsMobile)}`);
    }
    for (const [field, measure] of Object.entries(professionGapsMobile)) {
      assert.ok(measure && measure.gap === 6,
        `R56 profession mobile : écart libellé→champ de ${field} exactement 6 px (${JSON.stringify(professionGapsMobile)})`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);

    // Union : attestation partagée portée par families et conservée par la sauvegarde des détails.
    const partnerCard = page.locator('#personPageEditHost [data-family-card="partner:person-page-family"]');
    assert.equal(await partnerCard.locator("[data-family-card-toggle]").getAttribute("aria-expanded"), "true", "panneau partenaire ouvert dès l’entrée en Modification");
    assert.equal(await partnerCard.locator(".family-card-panel").isHidden(), false, "panneau partenaire visible sans interaction");
    const familyEdit = partnerCard.locator('[data-edit-family="person-page-family"]');
    await familyEdit.click();
    await page.waitForFunction(() => document.getElementById("familyDetailsDialog").open, undefined, { timeout: 5000 });
    const marriageAdd = page.locator("#familyMarriageAttestationControl [data-journey-attestation-add]");
    assert.equal(await marriageAdd.innerText(), "Ajouter un justificatif");
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const unionCta = await page.evaluate(() => {
        const section = document.querySelector(".family-union-attestation-section");
        const layout = section.querySelector(".family-union-attestation-layout").getBoundingClientRect();
        const control = section.querySelector("#familyMarriageAttestationControl").getBoundingClientRect();
        const button = section.querySelector("#familyMarriageAttestationControl .life-attestation-add").getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          centerDiff: Math.abs((control.left + control.right) / 2 - (layout.left + layout.right) / 2),
          buttonVisible: button.width > 0 && button.height > 0,
          sectionRight: section.getBoundingClientRect().right,
          buttonRight: button.right
        };
      });
      assert.ok(unionCta.overflow <= 1, `${width}px : détails de l’union sans débordement`);
      assert.ok(unionCta.buttonVisible && unionCta.centerDiff <= 2, `${width}px : CTA d’attestation d’union centré`);
      assert.ok(unionCta.buttonRight <= unionCta.sectionRight + 1, `${width}px : CTA d’union entièrement visible`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    for (const width of [320, 375, 390, 1280]) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 850 });
      const layout = await page.evaluate(() => {
        const section = document.querySelector(".family-union-attestation-section").getBoundingClientRect();
        const button = document.querySelector("#familyMarriageAttestationControl .life-attestation-add").getBoundingClientRect();
        return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, sectionRight: section.right, buttonRight: button.right };
      });
      assert.ok(layout.overflow <= 1, `${width}px : pas de débordement dans les détails de l’union`);
      assert.ok(layout.buttonRight <= layout.sectionRight + 1, `${width}px : CTA contenu dans la section Union`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await marriageAdd.click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await openAttestationDocumentPicker(page);
    await page.locator('[data-journey-document-pick="person-page-document"]').click();
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').first().click();
    await page.locator("#journeyDateYear").fill("1888");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", "R55 : union contextuelle proposée comme Confirme");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, "R55 : qualification de l’union non modifiable");
    await page.locator("#journeyAssociationInterpretation").fill("Date de l’union lue sur l’acte.");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Date de l’union lue sur l’acte.");
    await page.locator('[data-journey-attestation-save]').click();
    assert.equal((await page.evaluate(() => window.__personPageTest.journeyState())).families.find(f => f.id === "person-page-family").marriageAttestations.length, 0,
      "la collecte ne crée pas d’attestation legacy portée par la famille");
    await page.evaluate(() => window.__personPageTest.seedLegacyMarriageAttestation());
    await page.locator("#unionPlace").fill("Palermo modifié");
    await page.locator('#familyDetailsForm button[type="submit"]').click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open, undefined, { timeout: 5000 });
    lifeState = await page.evaluate(() => window.__personPageTest.journeyState());
    assert.equal(lifeState.families.find(f => f.id === "person-page-family").marriageAttestations.length, 1, "la sauvegarde des détails conserve l’attestation legacy préexistante de l’union");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    const partnerCounterText = await page.evaluate(() => {
      const groups = [...document.querySelectorAll("#personPageFamily .relation-group")];
      return groups.find(group => group.querySelector("h4")?.textContent === "Partenaires et unions")?.innerText || "";
    });
    assert.match(partnerCounterText, /1 justificatif/, "compteur de mariage issu de l’union concernée");
    const desktopIndicatorAxis = await page.evaluate(() => {
      const indicator = document.querySelector("#personPageTimeline .timeline-attestation-indicator");
      if (!indicator) return null;
      return { marginLeft: Number.parseFloat(getComputedStyle(indicator).marginLeft) };
    });
    assert.ok(desktopIndicatorAxis, "indicateur d’attestation présent dans la frise desktop");
    assert.equal(desktopIndicatorAxis.marginLeft, 0, "desktop : décalage du compteur inchangé (règle mobile non appliquée)");
    assert.equal(await page.locator('#personPageFamily [data-family-card="partner:person-page-family"] .relation-person-attestation-count').innerText(), "1 justificatif", "compteur sans précision du type d’attestation");
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-b"]').click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Carlo"));
    await page.locator('#personPageTimeline [data-life-event="union-person-page-family"]').click();
    const unionPanel = page.locator("#personPageTimelineDetail .person-page-timeline-detail-panel");
    assert.equal(await unionPanel.locator(":scope > h4").innerText(), "Mariage", "panneau d’union ouvert");
    assert.equal(await unionPanel.locator(".life-attestation").count(), 1, "attestation de mariage visible");
    assert.match(await unionPanel.locator(".life-attestation").innerText(), /Acte de mariage partagé/, "attestation partagée consultable");
    assert.equal(await unionPanel.locator(".life-event-attestations h4").innerText(), "Justificatif", "titre au singulier pour une seule attestation");
    assert.equal(await page.locator('#lifeEventDialog').count(), 0, "union sans volet latéral");
    assert.equal(await page.locator('#personPageEditHost').isHidden(), true, "union sans activation de Modification");
    await page.locator('#personPageTimeline [data-life-event="union-person-page-family"]').click();

    /* Harmonisation Famille : icônes, cartes dépliables, liens d'attestations et actions explicites. */
    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());

    // Icônes du Parcours de vie : rendu réel à 18 px, filaire et sans fond.
    const familyIcons = await page.evaluate(() => {
      const results = {};
      const host = document.createElement("div");
      host.className = "person-page-timeline";
      const jalon = document.createElement("div");
      jalon.className = "timeline-jalon journey-event";
      host.appendChild(jalon);
      document.getElementById("personPageFamily").appendChild(host);
      for (const id of ["icon-shield-military", "icon-church"]) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "ui-icon timeline-icon");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        use.setAttribute("href", "#" + id);
        svg.appendChild(use);
        jalon.appendChild(svg);
        const box = svg.getBoundingClientRect();
        const style = getComputedStyle(svg);
        const symbol = document.getElementById(id);
        const paths = [...symbol.querySelectorAll("path")];
        let length = 0;
        for (const path of paths) {
          try { length += path.getTotalLength ? path.getTotalLength() : 0; } catch { /* géométrie indisponible */ }
        }
        results[id] = { width: Math.round(box.width), color: style.color, bg: style.backgroundColor, paths: paths.length, length: Math.round(length) };
        svg.remove();
      }
      host.remove();
      return results;
    });
    assert.ok(familyIcons["icon-shield-military"].width >= 16 && familyIcons["icon-shield-military"].width <= 18, `Service militaire à 18 px (${familyIcons["icon-shield-military"].width}px)`);
    assert.equal(familyIcons["icon-shield-military"].color, "rgb(70, 98, 122)", "Service militaire en bleu source");
    assert.equal(familyIcons["icon-shield-military"].bg, "rgba(0, 0, 0, 0)", "Service militaire sans fond plein");
    assert.ok(familyIcons["icon-shield-military"].paths >= 2, "bouclier filaire avec emblème distinct");
    assert.ok(familyIcons["icon-shield-military"].length > 50, "tracé du bouclier lisible");
    assert.ok(familyIcons["icon-church"].width >= 16 && familyIcons["icon-church"].width <= 18, `Baptême à 18 px (${familyIcons["icon-church"].width}px)`);
    assert.ok(familyIcons["icon-church"].paths >= 6, "église avec clocher, croix et bâtiment");
    assert.ok(familyIcons["icon-church"].length > 60, "tracé de l’église suffisamment détaillé");
    assert.equal(familyIcons["icon-church"].color, "rgb(70, 98, 122)", "Baptême en bleu source");

    // Consultation : aucun menu ⋯ ni action de gestion.
    assert.equal(await page.locator("#personPageFamily .relation-actions-menu").count(), 0, "aucun menu à trois points en consultation");
    assert.equal(await page.locator("#personPageFamily [data-edit-family], #personPageFamily [data-remove-partner], #personPageFamily [data-remove-child]").count(), 0, "aucune action de gestion en consultation");
    assert.equal(await page.locator("#personPageFamily .life-attestation-add").count(), 0, "aucun ajout d’attestation en consultation");

    // Partenaire : compteur unique = lien direct vers la visionneuse existante.
    const consultPartnerCard = page.locator('#personPageFamily [data-family-card="partner:person-page-family"]');
    assert.equal(await consultPartnerCard.locator(".family-card-panel").isHidden(), true, "panneau partenaire replié par défaut");
    const consultPartnerToggle = consultPartnerCard.locator("[data-family-card-toggle]");
    assert.equal(await consultPartnerToggle.getAttribute("aria-expanded"), "false", "chevron partenaire fermé annoncé");
    const consultChevron = await consultPartnerToggle.locator("svg").evaluate(svg => getComputedStyle(svg).transform);
    assert.ok(!consultChevron.includes("-1"), "chevron consultation orienté vers le bas");
    const consultPartnerCounter = consultPartnerCard.locator(".relation-person-copy .relation-person-attestation-count");
    assert.equal(await consultPartnerCounter.innerText(), "1 justificatif", "compteur de mariage au format commun");
    assert.equal(await consultPartnerCounter.evaluate(element => element.tagName), "SPAN", "compteur strictement informatif");
    const counterStyle = await consultPartnerCounter.evaluate(element => {
      const style = getComputedStyle(element);
      return { decoration: style.textDecorationLine, color: style.color, icon: element.querySelector(".ui-icon use")?.getAttribute("href") };
    });
    assert.equal(counterStyle.decoration, "none", "compteur sans soulignement ni apparence de lien");
    assert.equal(counterStyle.icon, "#icon-document", "compteur précédé de la petite icône document");
    await consultPartnerCounter.click();
    assert.equal(await page.locator("#documentDetailView").isHidden(), true, "clic sur le compteur sans navigation");
    assert.equal(await consultPartnerCard.locator(".family-card-panel").isHidden(), true, "clic sur le compteur sans déplier la carte");

    // Panneau déplié : compléments et documents, sans répétition ni action.
    await consultPartnerToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === false);
    await page.waitForFunction(() => {
      const svg = document.querySelector('[data-family-card="partner:person-page-family"] [data-family-card-toggle] svg');
      return svg && getComputedStyle(svg).transform.includes("-1");
    });
    const consultPartnerPanel = await consultPartnerCard.locator(".family-card-panel").evaluate(panel => ({
      docs: panel.querySelectorAll("[data-view-document]").length,
      text: panel.innerText,
      borderTop: getComputedStyle(panel).borderTopWidth,
      actions: panel.querySelectorAll("[data-edit-family], [data-remove-partner]").length
    }));
    assert.ok(consultPartnerPanel.docs >= 1, "documents individuellement accessibles dans le panneau");
    assert.doesNotMatch(consultPartnerPanel.text, /Palermo/, "lieu de l’union absent du panneau Famille");
    assert.equal(await consultPartnerCard.locator(".family-card-panel .source-detail-fact").count(), 0, "aucun bloc LIEU dans le panneau Famille");
    assert.doesNotMatch(consultPartnerPanel.text, /Adélaïde|Carlo/, "nom non répété dans le panneau");
    assert.notEqual(consultPartnerPanel.borderTop, "0px", "séparateur discret");
    assert.equal(consultPartnerPanel.actions, 0, "aucune action de modification en consultation");
    await consultPartnerToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === true);

    // Le lien individuel du panneau conserve l'ouverture de la visionneuse.
    await consultPartnerToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === false);
    await consultPartnerCard.locator('.family-card-panel [data-view-document="person-page-document"]').click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, undefined, { timeout: 10000 });
    assert.match(await page.locator("#viewerTitle").innerText(), /Acte de naissance/, "visionneuse existante ouverte");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, undefined, { timeout: 10000 });
    assert.match(await page.locator("#personPageTitle").textContent(), /Carlo/, "retour à la fiche d’origine");
    assert.equal((await page.evaluate(() => window.__personPageTest.state())).section, "family", "section Famille restaurée");
    /* L'état choisi par l'utilisateur est conservé entre les re-rendus :
       on repasse le panneau partenaire à l'état de référence (fermé). */
    await page.evaluate(() => {
      const toggle = document.querySelector('#personPageFamily [data-family-card="partner:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") === "true") toggle.click();
    });
    await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === true);

    // Le lien du nom reste indépendant du compteur.
    await consultPartnerCard.locator(".person-detail-relative-link").click();
    await page.waitForFunction(() => !document.getElementById("personPageTitle").textContent.includes("Carlo"));
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Carlo"));
    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());

    // Enfant : compteur informatif sous la relation, les documents restent dans le panneau.
    const consultChildCard = page.locator('#personPageFamily [data-family-card="child:person-page-family"]');
    const consultChildToggle = consultChildCard.locator("[data-family-card-toggle]");
    const consultChildCounter = consultChildCard.locator(".relation-person-copy .relation-person-attestation-count");
    assert.equal(await consultChildCounter.innerText(), "2 justificatifs", "compteur de naissance sans précision du type");
    assert.equal(await consultChildCounter.evaluate(element => element.tagName), "SPAN", "compteur enfant non cliquable");
    assert.equal(await consultChildCounter.locator(".ui-icon use").getAttribute("href"), "#icon-document", "icône document devant le compteur enfant");
    assert.equal(await consultChildCard.locator(".family-card-panel").isHidden(), true, "panneau enfant replié par défaut");
    await consultChildCounter.click();
    assert.equal(await consultChildCard.locator(".family-card-panel").isHidden(), true, "clic sur le compteur sans déplier l’accordéon");
    assert.equal(await page.locator("#documentDetailView").isHidden(), true, "clic sur le compteur sans navigation");
    await consultChildToggle.click();
    await page.waitForFunction(() => document.querySelector('[data-family-card="child:person-page-family"] .family-card-panel')?.hidden === false);
    assert.equal(await consultChildCard.locator('.family-card-panel [data-view-document="person-page-document"]').count(), 1, "document de naissance accessible individuellement");
    assert.equal(await consultChildCard.locator('.family-card-panel [data-view-document="person-page-pdf"]').count(), 1, "second document accessible individuellement");
    await consultChildCard.locator('.family-card-panel [data-view-document="person-page-pdf"]').click();
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden, undefined, { timeout: 10000 });
    assert.match(await page.locator("#viewerTitle").innerText(), /Registre PDF/, "document choisi ouvert dans la visionneuse");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, undefined, { timeout: 10000 });
    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());
    await page.evaluate(() => {
      const toggle = document.querySelector('#personPageFamily [data-family-card="child:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    });
    await page.waitForFunction(() => document.querySelector('[data-family-card="child:person-page-family"] .family-card-panel')?.hidden === false);
    assert.match(await page.locator("#personPageTitle").textContent(), /Carlo/, "le chevron n’ouvre pas la fiche Personne");
    await page.evaluate(() => {
      const toggle = document.querySelector('#personPageFamily [data-family-card="child:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") === "true") toggle.click();
    });
    await page.waitForFunction(() => document.querySelector('[data-family-card="child:person-page-family"] .family-card-panel')?.hidden === true);

    // Mobile : cartes sans débordement, chevrons tactiles et orientés.
    const consultationFamilySpacing = new Map();
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());
      const mobileCard = await page.evaluate(() => {
        const card = document.querySelector('#personPageFamily [data-family-card="partner:person-page-family"]');
        const toggle = card.querySelector("[data-family-card-toggle]");
        const panel = card.querySelector(".family-card-panel");
        const counter = card.querySelector(".relation-person-attestation-count");
        const meta = card.querySelector(".relation-person-meta");
        const copy = card.querySelector(".relation-person-copy");
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          expanded: toggle.getAttribute("aria-expanded"),
          panelHidden: panel.hidden,
          counterLeft: counter ? Math.round(counter.getBoundingClientRect().left) : null,
          metaLeft: meta ? Math.round(meta.getBoundingClientRect().left) : null,
          counterTop: counter ? Math.round(counter.getBoundingClientRect().top) : null,
          metaBottom: meta ? Math.round(meta.getBoundingClientRect().bottom) : null,
          copyGap: copy ? getComputedStyle(copy).rowGap : "",
          metaMargin: meta ? getComputedStyle(meta).marginTop : "",
          chevronSize: Math.round(toggle.getBoundingClientRect().width)
        };
      });
      assert.ok(mobileCard.overflow <= 1, `${width}px : aucune carte Famille en débordement`);
      assert.equal(mobileCard.expanded, "false", `${width}px : carte repliée par défaut`);
      assert.equal(mobileCard.panelHidden, true, `${width}px : panneau masqué par défaut`);
      assert.ok(mobileCard.chevronSize >= 44, `${width}px : chevron tactile ≥ 44 px (${mobileCard.chevronSize}px)`);
      assert.equal(mobileCard.counterLeft, mobileCard.metaLeft, `${width}px : compteur aligné sous la relation`);
      assert.ok(mobileCard.counterTop >= mobileCard.metaBottom, `${width}px : compteur en troisième ligne`);
      const consultationCounterGap = mobileCard.counterTop - mobileCard.metaBottom;
      assert.equal(mobileCard.copyGap, "4px", `${width}px : espacement interne Consultation référent`);
      assert.equal(mobileCard.metaMargin, "0px", `${width}px : marge de relation Consultation référente`);
      assert.equal(consultationCounterGap, 4, `${width}px : espace relation/compteur Consultation référent`);
      consultationFamilySpacing.set(width, { copyGap: mobileCard.copyGap, metaMargin: mobileCard.metaMargin, counterGap: consultationCounterGap });
      await page.locator('#personPageFamily [data-family-card="partner:person-page-family"] [data-family-card-toggle]').click();
      await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === false);
      await page.waitForFunction(() => {
        const svg = document.querySelector('[data-family-card="partner:person-page-family"] [data-family-card-toggle] svg');
        return svg && getComputedStyle(svg).transform.includes("-1");
      });
      const mobileOpen = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(mobileOpen <= 1, `${width}px : panneau déplié sans débordement`);
      await page.locator('#personPageFamily [data-family-card="partner:person-page-family"] [data-family-card-toggle]').click();
      await page.waitForFunction(() => document.querySelector('[data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === true);
    }
    await page.setViewportSize({ width: 1280, height: 850 });

    // Parents : aucune attestation ni chevron en consultation.
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.evaluate(() => window.__personPageTest.seedHistoricalResearchRows());
    await page.locator('#directoryList [data-directory-person="person-page-c"]').click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Lina"));
    assert.ok(await page.evaluate(() => window.scrollY < 8), "R59 : ouvrir une autre personne ne conserve pas le défilement de la fiche précédente");
    const legacyResearch = page.locator("#personPageResearch .person-detail-research-card--legacy");
    assert.equal(await legacyResearch.count(), 9,
      "naissance, décès, résidence, profession, événement standard et événement personnalisé restent visibles séparément dans Recherches");
    for (const [field, expected] of [
      ["birthAttestations", 4], ["deathAttestations", 1], ["residences", 1], ["professions", 1], ["lifeEvents", 2]
    ]) {
      assert.equal(await page.locator(`#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:${field}"]`).count(),
        expected, `R53 : ${field} consulté sans fusion des attestations`);
    }
    assert.equal(await page.locator('#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').count(), 4,
      "les justificatifs de naissance restent distincts, y compris avec le même document");
    const legacyEventCard = page.locator('#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:lifeEvents"]').filter({ hasText: "Service militaire" });
    assert.match(await legacyEventCard.innerText(), /Service militaire/,
      "R66 : le justificatif historique reprend le type réel de l’événement");
    assert.doesNotMatch(await legacyEventCard.innerText(), /Événement de vie/,
      "R66 : le libellé générique est écarté lorsqu’un type d’événement est connu");
    const legacyCustomEventCard = page.locator('#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation*="lina-custom-event-attestation"]');
    assert.equal(await legacyCustomEventCard.count(), 1, "l’événement personnalisé historique est visible");
    assert.match(await legacyCustomEventCard.innerText(), /Exil vers Orino/,
      "R66 : le libellé personnalisé explicite est repris du fait, pas du document");
    const datedBirthLegacy = page.locator('#personPageResearch [data-legacy-attestation="person:person-page-c:birthAttestations::lina-birth-attestation-3"]');
    assert.match(await datedBirthLegacy.innerText(), /1882/,
      "R66 : une ancienne date attestée à l’année reste lisible en consultation");
    const customEventConsultation = page.locator('#personPageDetailedJourney [data-journey-kind="event"]')
      .filter({ hasText: "Exil vers Orino" });
    assert.match(await customEventConsultation.innerText(), /1925/,
      "R66 : le fait personnalisé conserve sa date attestée à la consultation");
    assert.match(await customEventConsultation.innerText(), /Orino/,
      "R66 : le fait personnalisé conserve son lieu attesté à la consultation");
    await customEventConsultation.locator(":scope > summary").click();
    assert.match(await customEventConsultation.locator(".life-entry-body").innerText(), /Lieu\s+Orino/i,
      "R66 : le lieu est relu dans son champ de détail, indépendamment du libellé personnalisé");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageDetailedJourney [data-journey-edit^="event:lina-custom-event"]').click();
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    assert.equal(await page.inputValue("#journeyDateYear"), "1925",
      "R66 : la date historique de l’événement personnalisé est préremplie à la réouverture en édition");
    assert.equal(await page.inputValue("#journeyPlace"), "Orino",
      "R66 : le lieu historique de l’événement personnalisé est prérempli à la réouverture en édition");
    assert.equal(await page.inputValue("#journeyLabel"), "Exil vers Orino",
      "R66 : le libellé personnalisé est conservé dans son formulaire d’édition");
    await page.locator("#personJourneyEntryDialog [data-journey-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personPageResearch .person-detail-research-card--legacy [data-view-document]").count(), 0,
      "les références documentaires passent par le détail, comme pour les justificatifs modernes");
    await page.evaluate(() => window.__personPageTest.seedR67MarriageRows());
    await page.waitForFunction(() => document.querySelectorAll('#personPageResearch [data-legacy-attestation^="family:person-page-r67-family:"]').length === 4);
    assert.equal(await page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::r67-empty"]').count(), 0,
      "R67 : aucun résidu Mariage / Justificatif sans date ni référence indépendante");
    const r72Marriage = page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::r67-valid"]');
    assert.equal(await r72Marriage.count(), 1,
      "R67 : une attestation historique sans date reste gérable dès qu’elle conserve le document original");
    await r72Marriage.locator("[data-view-legacy-attestation]").click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageTitle").innerText(), /Mariage/,
      "R72 : l’action principale ouvre le détail de l’attestation historique, pas le document directement");
    assert.match(await page.locator("#proofPageContent").innerText(), /Justificatif historique[\s\S]*Mariage/,
      "R72 : le détail est composé à partir de la représentation historique existante");
    assert.equal(await page.locator('#proofPageContent [data-view-document="person-page-document"]').count(), 1,
      "R72 : le détail donne un accès explicite au document source");
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    for (const [id, label] of [
      ["r67-comment", /Note legacy conservée/],
      ["r67-date", /1900/],
      ["r67-source", /Source legacy synthétique/]
    ]) {
      const card = page.locator(`#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::${id}"]`);
      assert.equal(await card.count(), 1, `R67 : la variante ${id} reste une carte distincte`);
      await card.locator("[data-view-legacy-attestation]").click();
      await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
      assert.match(await page.locator("#proofPageContent").innerText(), label, `R67 : la variante ${id} conserve son information dans le détail`);
      await page.locator("#proofPageBackBtn").click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    }
    await page.locator('#personPageResearch [data-legacy-attestation$="::r67-source"] [data-view-legacy-attestation]').click();
    assert.equal(await page.locator('#proofPageContent [data-proof-source-open="legacy-source-only"]').count(), 1,
      "R57 : la référence source seule résout vers une Source capturée et consultable");
    await page.locator('#proofPageContent [data-proof-source-open="legacy-source-only"]').click();
    await page.waitForFunction(() => !document.getElementById("sourceDetailView").hidden);
    assert.match(await page.locator("#sourcePageTitle").innerText(), /Source legacy synthétique/,
      "R57 : l’action d’une référence source seule ouvre sa source exacte");
    await page.locator("#sourcePageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const r75Trash = page.locator('#personGenealogyEvidenceSection [data-journey-attestation-delete="marriage:person-page-r67-family:r67-valid"]');
    assert.equal(await r75Trash.count(), 1, "R75 : la corbeille du mariage historique reste disponible");
    const r75RecherchesTrashes = page.locator(".person-page-inline-research-card .person-detail-research-delete");
    const r75ActionKinds = await r75RecherchesTrashes.evaluateAll(buttons => buttons.map(button => ({
      proof: button.hasAttribute("data-remove-person-proof"),
      legacy: button.hasAttribute("data-journey-attestation-delete")
    })));
    assert.ok(r75ActionKinds.some(action => action.proof), "R75 : la corbeille d’une preuve persistée est incluse dans Recherches");
    assert.ok(r75ActionKinds.some(action => action.legacy), "R75 : la corbeille d’une attestation historique est incluse dans Recherches");
    const r75Paint = await r75Trash.evaluate(button => {
      button.focus();
      const style = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      return {
        borderWidth: style.borderTopWidth,
        color: style.color,
        focusOutline: getComputedStyle(button).outlineWidth,
        width: rect.width,
        height: rect.height
      };
    });
    assert.equal(r75Paint.borderWidth, "0px", "R75 : pas de contour carré dans Recherches");
    assert.equal(r75Paint.color, "rgb(166, 66, 56)", "R75 : l’icône conserve le token danger du Design System");
    assert.ok(Number.parseFloat(r75Paint.focusOutline) >= 2, "R75 : le focus clavier reste visible et suffisamment marqué");
    assert.ok(r75Paint.width >= 44 && r75Paint.height >= 44, "R75 : la cible tactile reste ≥ 44 px");
    if (attestationCaptureDir) await capturePersonAttestation(page, "mission-001f-r75-recherches-mariage-1280.png");
    for (const width of [320, 375, 390, 768, 1440]) {
      await resizeSettled(page, width, 900);
      const responsivePaint = await r75Trash.evaluate(button => {
        button.focus();
        const style = getComputedStyle(button);
        const rect = button.getBoundingClientRect();
        const editor = document.getElementById("personPageEditHost");
        return {
          borderWidth: style.borderTopWidth, width: rect.width, height: rect.height,
          outlineWidth: style.outlineWidth,
          editorClientWidth: editor.clientWidth, editorScrollWidth: editor.scrollWidth
        };
      });
      assert.equal(responsivePaint.borderWidth, "0px", `R75 : aucun contour carré à ${width}px`);
      assert.ok(responsivePaint.width >= 44 && responsivePaint.height >= 44,
        `R75 : cible tactile ≥44 px à ${width}px (${JSON.stringify(responsivePaint)})`);
      assert.ok(Number.parseFloat(responsivePaint.outlineWidth) >= 2, `R75 : focus visible à ${width}px`);
      assert.ok(responsivePaint.editorScrollWidth <= responsivePaint.editorClientWidth + 1,
        `R75 : aucun débordement horizontal du formulaire à ${width}px (${JSON.stringify(responsivePaint)})`);
      const allTrashBorders = await r75RecherchesTrashes.evaluateAll(buttons =>
        buttons.map(button => getComputedStyle(button).borderTopWidth));
      assert.ok(allTrashBorders.length > 0 && allTrashBorders.every(value => value === "0px"),
        `R75 : toutes les corbeilles de Recherches sont sans cadre à ${width}px (${allTrashBorders.join(",")})`);
      if (width === 390 && attestationCaptureDir) {
        await capturePersonAttestation(page, "mission-001f-r75-recherches-mariage-390.png");
      }
    }
    await resizeSettled(page, 1280, 900);
    const r72MarriageCard = page.locator('#personPageEditHost [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::r67-valid"]');
    await r72MarriageCard.locator("[data-journey-attestation-edit]").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open,
      undefined, { timeout: 5000 }).catch(async () => {
      assert.fail(`R72 : l’édition de l’attestation familiale ne s’ouvre pas (${JSON.stringify(await page.evaluate(() => window.__personPageTest.r72DebugState()))})`);
    });
    assert.match(await page.locator("#personAttestationDialogTitle").innerText(), /mariage/i,
      "R72 : Modifier ouvre directement le justificatif historique exact");
    assert.equal(await page.locator('#journeyDocumentSelection [data-journey-document-view="person-page-document"]').count(), 1,
      "R72 : le document original est prérempli dans l’édition");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await r72MarriageCard.count(), 1,
      "R72 : Annuler conserve le justificatif historique initial");
    await r72MarriageCard.locator("[data-journey-attestation-edit]").click();
    await page.waitForSelector("#personAttestationDialog[open]");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#journeyAttComment").fill("R72 — modification historique synthétique");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const r72Draft = await page.evaluate(() => window.__personPageTest.r72MarriageDraft());
    assert.equal(r72Draft.comment, "R72 — modification historique synthétique",
      "R72 : la valeur modifiée est préparée dans le brouillon familial de la fiche Personne");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
    const r72SavedMarriage = page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::r67-valid"]');
    await r72SavedMarriage.locator("[data-view-legacy-attestation]").click();
    assert.match(await page.locator("#proofPageContent").innerText(), /R72 — modification historique synthétique/,
      "R72 : la modification enregistrée est retrouvée après réouverture");
    assert.equal(await page.locator('#proofPageContent [data-view-document="person-page-document"]').count(), 1,
      "R72 : l’enregistrement conserve le document source historique");
    await page.locator("#proofPageBackBtn").click();
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const r72Delete = r72MarriageCard.locator("[data-journey-attestation-delete]");
    assert.equal(await r72Delete.count(), 1, "R72 : le retrait vise le justificatif historique exact");
    await r72Delete.click();
    assert.equal(await page.evaluate(() => window.__personPageTest.r72MarriageDraft()), null,
      "R72 : le retrait exact est préparé dans le brouillon familial");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R72 : le retrait du justificatif ne supprime pas le document original");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
    assert.equal(await page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::r67-valid"]').count(), 0,
      "R72 : le retrait exact reste effectif après réouverture");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R72 : le document original reste accessible après retrait");
    assert.equal(await page.locator('#personPageResearch [data-legacy-attestation$="::r67-proof"]').count(), 0,
      "R67 : une preuve identifiée n’est pas dupliquée en carte legacy quand elle est déjà rendue comme Preuve");
    assert.equal(await page.locator('#personPageResearch [data-view-proof="legacy-proof-only"]').count(), 1,
      "R57 : la preuve seule reste résolue et consultable dans sa carte Preuve gérable");
    assert.equal(await page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r57-family:marriageAttestations::r57-proof"]').count(), 1,
      "R57 : une attestation legacy distincte expose son lien de preuve gérable sans dupliquer la preuve");
    /* R57 : retirer isolément la référence Source legacy, puis le lien actif
       de la Preuve déjà dédupliquée dans sa carte dédiée; enregistrer et rouvrir. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    for (const [id, expected] of [
      ["r67-source", { sourcePresent: true, proofPresent: true }],
      ["r57-proof", { sourcePresent: true, proofPresent: true }]
    ]) {
      const actionId = id === "r67-source"
        ? `marriage:person-page-r67-family:${id}`
        : "marriage:person-page-r57-family:r57-proof";
      const actionSelector = `#personGenealogyEvidenceSection [data-journey-attestation-delete="${actionId}"]`;
      const remove = page.locator(actionSelector);
      assert.equal(await remove.count(), 1, `R57 : le lien ${id} reste gérable isolément`);
      await page.waitForTimeout(100);
      await remove.click();
      await page.waitForFunction(selector => !document.querySelector(selector), actionSelector);
      await page.locator("#savePersonBtn").click();
      try {
        await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, null, { timeout: 5000 });
      } catch {
        const debug = await page.evaluate(() => window.__personPageTest.saveDebugState());
        assert.fail(`R57 : Enregistrer ne termine pas le brouillon ${id}; état=${JSON.stringify({ debug, consoleErrors, errors })}`);
      }
      await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
      const state = await page.evaluate(() => window.__personPageTest.r57SourceAndProofState());
      assert.deepEqual({ sourcePresent: state.sourcePresent, proofPresent: state.proofPresent }, expected,
        `R57 : suppression de la seule référence ${id} ne supprime pas l’objet référencé`);
      if (id === "r57-proof") assert.equal(state.proofStatus, "historical",
        "R57 : retirer la référence de preuve conserve l’objet dans son statut historique");
      if (id === "r67-source") {
        assert.equal(await page.locator(`#personPageResearch [data-legacy-attestation="family:person-page-r67-family:marriageAttestations::${id}"]`).count(), 0,
          "R57 : la référence Source reste retirée après réouverture");
      } else {
        assert.equal(await page.locator('#personPageResearch [data-legacy-attestation="family:person-page-r57-family:marriageAttestations::r57-proof"]').count(), 0,
          "R57 : le retrait de la référence de preuve reste effectif après réouverture");
        assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
          "R57 : l’original reste disponible après retrait de la référence de preuve");
      }
      if (id === "r67-source") {
        await page.locator("#personPageEditBtn").click();
        await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      }
    }
    await page.evaluate(() => window.__personPageTest.restoreR67MarriageRows());
    await page.evaluate(() => window.__personPageTest.seedR67OwnerVariants());
    const r67OwnerCases = [
      { kind: "birth", prefix: "r67-birth", keyPrefix: "person:person-page-c:birthAttestations::", action: id => `birth:person-page-c:${id}` },
      { kind: "death", prefix: "r67-death", keyPrefix: "person:person-page-c:deathAttestations::", action: id => `death:person-page-c:${id}` },
      { kind: "residence", prefix: "r67-residence", keyPrefix: "person:person-page-c:residences:r67-residence-entry:", action: id => `residence:r67-residence-entry:${id}` },
      { kind: "profession", prefix: "r67-profession", keyPrefix: "person:person-page-c:professions:r67-profession-entry:", action: id => `profession:r67-profession-entry:${id}` },
      { kind: "event", prefix: "r67-event", keyPrefix: "person:person-page-c:lifeEvents:r67-event-entry:", action: id => `event:r67-event-entry:${id}` },
      { kind: "marriage", prefix: "r67-marriage", keyPrefix: "family:person-page-r67-owner-family:marriageAttestations::", action: id => `marriage:person-page-r67-owner-family:${id}` }
    ];
    for (const owner of r67OwnerCases) {
      await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      for (const variant of ["comment", "date", "document", "source"]) {
        const id = `${owner.prefix}-${variant}`;
        const key = `${owner.keyPrefix}${id}`;
        const action = owner.action(id);
        const remove = page.locator(`#personGenealogyEvidenceSection [data-journey-attestation-delete="${action}"]`);
        assert.equal(await remove.count(), 1, `R67 : ${owner.kind}/${variant}, action Supprimer disponible`);
        await remove.click();
        await page.waitForFunction(selector => !document.querySelector(selector),
          `#personGenealogyEvidenceSection [data-legacy-attestation="${key}"]`);
        assert.equal(await page.locator(`#personGenealogyEvidenceSection [data-legacy-attestation="${owner.keyPrefix}${owner.prefix}-valid"]`).count(), 1,
          `R67 : ${owner.kind}/${variant}, l’attestation indépendante reste visible dans le brouillon`);
      }
      await page.locator("#savePersonBtn").click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
      await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
      for (const variant of ["comment", "date", "document", "source"]) {
        const id = `${owner.prefix}-${variant}`;
        const key = `${owner.keyPrefix}${id}`;
        assert.equal(await page.locator(`#personPageResearch [data-legacy-attestation="${key}"]`).count(), 0,
          `R67 : ${owner.kind}/${variant}, carte injustifiée absente après Enregistrer et réouverture`);
      }
      const validKey = `${owner.keyPrefix}${owner.prefix}-valid`;
      assert.equal(await page.locator(`#personPageResearch [data-legacy-attestation="${validKey}"]`).count(), 1,
        `R67 : ${owner.kind}, attestation indépendante encore valide conservée`);
      assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-pdf")), true,
        `R67 : ${owner.kind}, document indépendant original conservé`);
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      assert.equal(await page.locator(`#personGenealogyEvidenceSection [data-journey-attestation-delete="${owner.action(`${owner.prefix}-valid`)}"]`).count(), 1,
        `R67 : ${owner.kind}, attestation indépendante conservée reste gérable en édition`);
      await page.locator('#personPageEditHost [data-close="personDialog"]').click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    }
    await page.evaluate(() => window.__personPageTest.restoreR67OwnerVariants());
    const writesBeforeLegacyRemoval = await page.evaluate(() => window.__personPageTest.integritySnapshot().officialWrites);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const legacyBirthCards = page.locator('#personGenealogyEvidenceSection .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]');
    assert.equal(await legacyBirthCards.count(), 4, "R64 : les quatre attestations legacy restent distinctes en édition");
    assert.equal(await legacyBirthCards.locator("[data-journey-attestation-edit]").count(), 4,
      "R64 : chaque justificatif legacy gérable offre Modifier");
    assert.equal(await legacyBirthCards.locator("[data-journey-attestation-delete]").count(), 4,
      "R64 : chaque justificatif legacy gérable offre Supprimer");
    const legacyTrashStyle = await legacyBirthCards.first().locator("[data-journey-attestation-delete]").evaluate(button => ({
      width: button.getBoundingClientRect().width,
      height: button.getBoundingClientRect().height,
      borderColor: getComputedStyle(button).borderTopColor,
      background: getComputedStyle(button).backgroundColor
    }));
    assert.ok(legacyTrashStyle.width >= 44 && legacyTrashStyle.height >= 44,
      `R64 : cible corbeille ≥ 44×44 px (${JSON.stringify(legacyTrashStyle)})`);
    const deleteLegacyIndex = dialogMessages.length;
    await legacyBirthCards.first().locator("[data-journey-attestation-delete]").click();
    for (let attempt = 0; attempt < 60 && dialogMessages.length === deleteLegacyIndex; attempt++) await page.waitForTimeout(50);
    assert.match(dialogMessages[deleteLegacyIndex] || "", /Supprimer cette attestation.*document original restera disponible/,
      "R64 : confirmation nomme l’attestation retirée et préserve le document original");
    await page.waitForFunction(() => document.querySelectorAll('#personGenealogyEvidenceSection .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').length === 3);
    assert.equal(await page.evaluate(() => window.__personPageTest.integritySnapshot().officialWrites), writesBeforeLegacyRemoval,
      "R64 : le retrait depuis Recherches reste dans le brouillon Personne");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R64 : le document original reste dans la bibliothèque");
    await legacyBirthCards.first().locator("[data-journey-attestation-edit]").click();
    await page.waitForSelector("#personAttestationDialog[open]");
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Modifier un justificatif de naissance",
      "R64 : Modifier ouvre directement l’édition contextualisée du justificatif");
    await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator('#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').count(), 4,
      "R64 : Annuler restaure les quatre attestations legacy dans Recherches");
    assert.equal(await page.evaluate(() => window.__personPageTest.integritySnapshot().officialWrites), writesBeforeLegacyRemoval,
      "R64 : l’annulation du brouillon ne déclenche aucune écriture officielle");
    await page.evaluate(() => window.__personPageTest.restoreHistoricalResearchRows());
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const savedLegacyCard = page.locator('#personGenealogyEvidenceSection .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').first();
    await savedLegacyCard.locator("[data-journey-attestation-delete]").click();
    await page.waitForFunction(() => document.querySelectorAll('#personGenealogyEvidenceSection .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').length === 1);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));
    assert.equal(await page.locator('#personPageResearch .person-detail-research-card--legacy[data-legacy-attestation^="person:person-page-c:birthAttestations"]').count(), 1,
      "R64 : une suppression legacy directe est enregistrée puis relue dans la fiche synthétique");
    assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
      "R64 : l’enregistrement du retrait legacy conserve le document original");
    await page.evaluate(() => window.__personPageTest.restoreHistoricalResearchRows());

    /* R64 : chaque propriétaire legacy restant suit son propre cycle de
       suppression, sauvegarde puis réouverture; le document demeure intact. */
    await page.evaluate(() => window.__personPageTest.seedR64Remaining());
    const r64Cases = [
      ["person-page-c", "death:person-page-c:r64-death-attestation"],
      ["person-page-c", "residence:r64-residence-entry:r64-residence-attestation"],
      ["person-page-c", "profession:r64-profession-entry:r64-profession-attestation"],
      ["person-page-c", "event:r64-event-entry:r64-event-attestation"],
      ["person-page-a", "marriage:person-page-family:r64-marriage-attestation"]
    ];
    for (const [personId, actionId] of r64Cases) {
      await page.evaluate(id => window.__personPageTest.openPersonPage(id), personId);
      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      const card = page.locator(`#personGenealogyEvidenceSection [data-journey-attestation-delete="${actionId}"]`);
      assert.equal(await card.count(), 1, `R64 : le propriétaire ${actionId} expose son action de retrait`);
      await card.click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator(`#personGenealogyEvidenceSection [data-journey-attestation-delete="${actionId}"]`).count(), 0,
        `R64 : ${actionId} disparaît immédiatement du brouillon; confirmations=${JSON.stringify(dialogMessages.slice(-2))}`);
      assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
        `R64 : supprimer ${actionId} ne supprime pas le document original`);
      await page.locator("#savePersonBtn").click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
      await page.evaluate(id => window.__personPageTest.openPersonPage(id), personId);
      assert.equal(await page.locator(`#personPageResearch [data-journey-attestation-delete="${actionId}"]`).count(), 0,
        `R64 : ${actionId} reste supprimé après réouverture`);
      assert.equal(await page.evaluate(() => window.__personPageTest.documentExists("person-page-document")), true,
        `R64 : le document original reste consultable après réouverture de ${actionId}`);
    }
    await page.evaluate(() => window.__personPageTest.openPersonPage("person-page-c"));

    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());
    const parentsGroup = page.locator("#personPageFamily .relation-group", { hasText: "Parents" });
    assert.equal(await parentsGroup.locator(".relation-person-row").count(), 2, "deux cartes Parents");
    assert.equal(await parentsGroup.locator("[data-family-card-toggle]").count(), 0, "aucun chevron Parents en consultation");
    assert.doesNotMatch(await parentsGroup.innerText(), /attestation/, "aucun compteur d’attestation dans Parents");
    assert.equal(await parentsGroup.locator("[data-edit-family]").count(), 0, "aucune action Modifier en consultation");
    assert.equal(await parentsGroup.locator(".person-detail-relative-link").count(), 2, "en Consultation le lien nom reste indépendant");
    const parentPortraitAndName = await parentsGroup.locator(".relation-person-row").first().evaluate(row => ({
      portrait: row.querySelector(".relation-person-avatar img")?.getAttribute("src") || row.querySelector(".relation-person-avatar")?.textContent.trim(),
      linkId: row.querySelector(".person-detail-relative-link")?.dataset.openPersonPage || ""
    }));
    assert.ok(parentPortraitAndName.portrait, "portrait ou initiales du parent conservés");
    assert.ok(parentPortraitAndName.linkId, "lien existant de fiche parent conservé");
    await parentsGroup.locator(".person-detail-relative-link").first().click();
    await page.waitForFunction(() => !document.getElementById("personPageTitle").textContent.includes("Lina"));
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Lina"));
    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const parentMobile = await page.evaluate(() => {
        const group = document.querySelector("#personPageFamily .relation-group");
        const rows = [...group.querySelectorAll(":scope .relation-person-row")].map(row => {
          const link = row.querySelector(".person-detail-relative-link");
          const meta = row.querySelector(".relation-person-meta");
          return {
            box: row.getBoundingClientRect(),
            relationGap: meta && link ? Math.round(meta.getBoundingClientRect().top - link.getBoundingClientRect().bottom) : null
          };
        });
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          rows: rows.map(row => ({ left: Math.round(row.box.left), right: Math.round(row.box.right), height: Math.round(row.box.height), relationGap: row.relationGap }))
        };
      });
      assert.ok(parentMobile.overflow <= 1, `${width}px : parents sans débordement`);
      assert.equal(parentMobile.rows.length, 2, `${width}px : deux lignes de parents`);
      assert.equal(parentMobile.rows[0].left, parentMobile.rows[1].left, `${width}px : lignes parents alignées`);
      assert.ok(parentMobile.rows.every(row => row.relationGap === 4), `${width}px : espacement nom/relation Parents conforme à Consultation`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });

    // Modification des Parents : un bloc commun avec un seul Modifier et la dissociation de groupe.
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const modParentGroup = page.locator("#relationsList .family-parent-group");
    assert.equal(await modParentGroup.count(), 1, "un bloc commun pour le groupe Parents");
    assert.equal(await modParentGroup.locator(".family-parent-line").count(), 2, "deux lignes compactes dans le bloc Parents");
    assert.equal(await modParentGroup.locator(".family-parent-view-link").count(), 0, "aucun lien Voir la fiche individuel");
    assert.equal(await modParentGroup.locator(".family-parent-line .person-detail-relative-link").count(), 2, "nom cliquable de chaque parent conservé");
    assert.equal(await modParentGroup.locator(".family-parent-line .relation-person-avatar img").count(), 1, "portrait réel conservé lorsqu’il existe");
    assert.equal(await modParentGroup.locator(".family-parent-actions [data-edit-family]").count(), 1, "un seul bouton Modifier dans le groupe");
    const modParentActions = modParentGroup.locator(".family-parent-actions");
    assert.equal(await modParentActions.locator('[data-edit-family="person-page-family"]').innerText(), "Modifier", "bouton Modifier explicite");
    assert.equal(await modParentActions.locator("[data-remove-child]").innerText(), "Dissocier", "libellé visible unique");
    assert.equal(await modParentActions.locator("[data-remove-child]").getAttribute("aria-label"), "Dissocier de ce groupe de parents", "nom accessible du groupe conservé");
    assert.equal(await page.locator('#relationsList [data-remove-child="person-page-family"][data-person="person-page-c"]').count(), 1, "dissociation du groupe de parents conservée");
    assert.equal(await page.locator("#relationsList .relation-actions-menu").count(), 0, "aucun menu à trois points en modification");
    assert.equal(await modParentGroup.locator(".family-parent-line [data-remove-child]").count(), 0, "aucune dissociation individuelle du parent");
    const parentBlockDesktop = await modParentGroup.evaluate(group => {
      const rows = [...group.querySelectorAll(".family-parent-line")];
      const modifierButton = group.querySelector(".family-parent-actions [data-edit-family]");
      const modifier = modifierButton.getBoundingClientRect();
      const unlink = group.querySelector(".family-parent-actions [data-remove-child]").getBoundingClientRect();
      const style = getComputedStyle(group);
      const modifierStyle = getComputedStyle(modifierButton);
      return {
        border: style.borderTopWidth,
        radius: style.borderTopLeftRadius,
        rowSeparator: getComputedStyle(rows[1]).borderTopWidth,
        paddingLeft: Number.parseFloat(style.paddingLeft),
        groupLeft: group.getBoundingClientRect().left,
        groupRight: group.getBoundingClientRect().right,
        modifierLeft: modifier.left,
        modifierRight: modifier.right,
        unlinkLeft: unlink.left,
        unlinkRight: unlink.right,
        modifierStyle: {
          height: Math.round(modifier.height),
          paddingInline: modifierStyle.paddingInlineStart,
          fontSize: modifierStyle.fontSize,
          fontWeight: modifierStyle.fontWeight,
          borderWidth: modifierStyle.borderTopWidth
        }
      };
    });
    const parentDesktopModifierStyle = parentBlockDesktop.modifierStyle;
    assert.notEqual(parentBlockDesktop.border, "0px", "contour unique autour du groupe Parents");
    assert.notEqual(parentBlockDesktop.radius, "0px", "rayon des cartes Famille conservé");
    assert.notEqual(parentBlockDesktop.rowSeparator, "0px", "séparateur entre les deux parents");
    assert.ok(parentBlockDesktop.modifierLeft < parentBlockDesktop.unlinkLeft, "Modifier avant Dissocier");
    assert.ok(parentBlockDesktop.unlinkRight <= parentBlockDesktop.groupRight + 1, "action de groupe contenue dans la carte");
    assert.ok(Math.abs(parentBlockDesktop.modifierLeft - (parentBlockDesktop.groupLeft + parentBlockDesktop.paddingLeft)) <= 2, "Modifier aligné au bord gauche du bloc Parents");
    assert.ok(parentBlockDesktop.unlinkLeft - parentBlockDesktop.modifierRight <= 12, "espacement compact entre Modifier et Dissocier");
    let parentMobileCta = null;
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const mobileParentActions = await modParentGroup.evaluate(group => {
        const style = getComputedStyle(group);
        const relationGaps = [...group.querySelectorAll(".family-parent-line")].map(line => {
          const name = line.querySelector(".person-detail-relative-link");
          const relation = line.querySelector(".relation-person-meta");
          return relation && name ? Math.round(relation.getBoundingClientRect().top - name.getBoundingClientRect().bottom) : null;
        });
        const modifier = group.querySelector(".family-parent-actions [data-edit-family]");
        const unlink = group.querySelector(".family-parent-actions [data-remove-child]");
        const mBox = modifier.getBoundingClientRect();
        const uBox = unlink.getBoundingClientRect();
        const mStyle = getComputedStyle(modifier);
        const uStyle = getComputedStyle(unlink);
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          group: group.getBoundingClientRect(),
          paddingLeft: Number.parseFloat(style.paddingLeft),
          buttons: [mBox, uBox].map(box => ({ left: Math.round(box.left), right: Math.round(box.right) })),
          relationGaps,
          modifier: { left: Math.round(mBox.left), width: Math.round(mBox.width), height: Math.round(mBox.height), fontSize: mStyle.fontSize, fontWeight: mStyle.fontWeight, borderWidth: mStyle.borderTopWidth },
          gap: Math.round(uBox.left - mBox.right),
          unlinkBorderColor: uStyle.borderTopColor
        };
      });
      assert.ok(mobileParentActions.overflow <= 1, `${width}px : bloc Parents sans débordement`);
      assert.ok(mobileParentActions.buttons.every(button => button.left >= mobileParentActions.group.left && button.right <= mobileParentActions.group.right + 1), `${width}px : actions Parents contenues`);
      assert.ok(mobileParentActions.relationGaps.every(gap => gap === 4), `${width}px : espacement nom/relation Parents identique à Consultation`);
      assert.ok(Math.abs(mobileParentActions.modifier.left - (mobileParentActions.group.left + mobileParentActions.paddingLeft)) <= 2, `${width}px : actions Parents alignées à gauche`);
      assert.ok(mobileParentActions.modifier.width < mobileParentActions.group.width / 2, `${width}px : Modifier ajusté au texte sans étirement (${mobileParentActions.modifier.width}px)`);
      assert.equal(mobileParentActions.unlinkBorderColor, "rgba(0, 0, 0, 0)", `${width}px : Dissocier Parents sans encadrement`);
      assert.ok(mobileParentActions.gap >= 4 && mobileParentActions.gap <= 12, `${width}px : espacement CTA Parents harmonisé (${mobileParentActions.gap}px)`);
      parentMobileCta = mobileParentActions;
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await modParentActions.locator('[data-edit-family="person-page-family"]').click();
    await page.waitForFunction(() => document.getElementById("familyDetailsDialog").open, undefined, { timeout: 5000 });
    assert.match(await page.locator("#familyDetailsTitle").innerText(), /Parents de Lina/, "formulaire de relation parent-enfant existant");
    await page.locator('#familyDetailsDialog [data-close="familyDetailsDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
    await modParentGroup.locator(".family-parent-line .person-detail-relative-link").first().click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.waitForFunction(() => !document.getElementById("personPageTitle").textContent.includes("Lina"));
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Lina"));

    // Modification des partenaires et enfants : panneau déplié, actions explicites, confirmations.
    await page.evaluate(() => window.__personPageTest.openDirectory());
    await page.locator('#directoryList [data-directory-person="person-page-b"]').click();
    await page.waitForFunction(() => document.getElementById("personPageTitle").textContent.includes("Carlo"));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#relationsList .relation-actions-menu").count(), 0, "aucun menu ⋯ en modification");
    assert.equal(await page.locator("#relationsList .life-attestation-add").count(), 0, "aucune commande d’attestation inutile en modification");
    const modChildCard = page.locator('#relationsList [data-family-card="child:person-page-family"]');
    const modChildToggle = modChildCard.locator("[data-family-card-toggle]");
    assert.equal(await modChildToggle.getAttribute("aria-expanded"), "true", "panneau enfant ouvert par défaut en Modification");
    assert.equal(await modChildCard.locator(".family-card-panel").isHidden(), false, "panneau enfant visible sans interaction");
    await page.waitForFunction(() => {
      const svg = document.querySelector('#relationsList [data-family-card="child:person-page-family"] [data-family-card-toggle] svg');
      return svg && getComputedStyle(svg).transform.includes("-1");
    });
    assert.equal(await modChildCard.locator(".family-card-aside .relation-person-attestation-count").innerText(), "2 justificatifs", "compteur dans l’en-tête en modification");
    const modChildPanel = modChildCard.locator(".family-card-panel");
    assert.equal(await modChildPanel.locator('[data-edit-family="person-page-family"]').innerText(), "Modifier", "Modifier enfant dans le panneau");
    const childDesktopModifierStyle = await modChildPanel.locator('[data-edit-family="person-page-family"]').evaluate(button => {
      const style = getComputedStyle(button);
      return { height: Math.round(button.getBoundingClientRect().height), paddingInline: style.paddingInlineStart, fontSize: style.fontSize, fontWeight: style.fontWeight, borderWidth: style.borderTopWidth };
    });
    assert.deepEqual(childDesktopModifierStyle, parentDesktopModifierStyle, "Modifier enfant identique à celui des Parents (desktop)");
    assert.equal(await modChildPanel.locator("[data-remove-child]").innerText(), "Dissocier", "libellé visible unique enfant");
    assert.equal(await modChildPanel.locator("[data-remove-child]").getAttribute("aria-label"), "Dissocier cet enfant", "nom accessible enfant conservé");
    assert.ok(await modChildPanel.locator("[data-view-document]").count() >= 1, "documents de naissance dans le panneau");
    await modChildPanel.locator('[data-edit-family="person-page-family"]').click();
    await page.waitForFunction(() => document.getElementById("familyDetailsDialog").open, undefined, { timeout: 5000 });
    await page.locator('#familyDetailsDialog [data-close="familyDetailsDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
    await page.evaluate(() => {
      const toggle = document.querySelector('#relationsList [data-family-card="child:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    });
    await page.waitForFunction(() => document.querySelector('#relationsList [data-family-card="child:person-page-family"] .family-card-panel')?.hidden === false);

    await page.evaluate(() => {
      window.__familyConfirmCalls = [];
      window.__familyOriginalConfirm = window.confirm;
      window.confirm = message => { window.__familyConfirmCalls.push(message); return false; };
    });
    await page.evaluate(() => {
      const toggle = document.querySelector('#relationsList [data-family-card="child:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      document.querySelector('#relationsList [data-family-card="child:person-page-family"] [data-remove-child]').click();
    });
    const childConfirm = await page.evaluate(() => window.__familyConfirmCalls);
    assert.match(childConfirm[0] || "", /Dissocier ce lien parent-enfant/, "confirmation de dissociation enfant conservée");

    const modPartnerCard = page.locator('#relationsList [data-family-card="partner:person-page-family"]');
    assert.equal(await modPartnerCard.locator("[data-family-card-toggle]").getAttribute("aria-expanded"), "true", "panneau partenaire ouvert par défaut en Modification");
    assert.equal(await modPartnerCard.locator(".family-card-panel").isHidden(), false, "panneau partenaire visible sans interaction");
    const modPartnerPanel = modPartnerCard.locator(".family-card-panel");
    assert.equal(await modPartnerPanel.locator("[data-remove-partner]").innerText(), "Dissocier", "libellé visible unique partenaire");
    assert.equal(await modPartnerPanel.locator("[data-remove-partner]").getAttribute("aria-label"), "Dissocier ce partenaire", "nom accessible partenaire conservé");
    assert.equal(await modPartnerPanel.locator('[data-edit-family="person-page-family"]').innerText(), "Modifier", "Modifier partenaire dans le panneau");
    const partnerDesktopModifierStyle = await modPartnerPanel.locator('[data-edit-family="person-page-family"]').evaluate(button => {
      const style = getComputedStyle(button);
      return { height: Math.round(button.getBoundingClientRect().height), paddingInline: style.paddingInlineStart, fontSize: style.fontSize, fontWeight: style.fontWeight, borderWidth: style.borderTopWidth };
    });
    assert.deepEqual(partnerDesktopModifierStyle, parentDesktopModifierStyle, "Modifier partenaire identique à celui des Parents (desktop)");
    assert.doesNotMatch(await modPartnerPanel.innerText(), /Palermo/, "lieu absent du panneau Partenaires en Modification");
    await modPartnerPanel.locator('[data-edit-family="person-page-family"]').click();
    await page.waitForFunction(() => document.getElementById("familyDetailsDialog").open, undefined, { timeout: 5000 });
    assert.match(await page.locator("#familyDetailsTitle").innerText(), /Union avec/, "formulaire d’union existant");
    await page.locator('#familyDetailsDialog [data-close="familyDetailsDialog"]').first().click();
    await page.waitForFunction(() => !document.getElementById("familyDetailsDialog").open);
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const mobileCtas = await page.evaluate(() => {
        const measure = (cardSelector, removeSelector) => {
          const card = document.querySelector(cardSelector);
          const cardStyle = getComputedStyle(card);
          const cardBox = card.getBoundingClientRect();
          const modifier = card.querySelector(".family-card-actions [data-edit-family]");
          const unlink = card.querySelector(`.family-card-actions ${removeSelector}`);
          const copy = card.querySelector(".relation-person-copy");
          const meta = copy.querySelector(".relation-person-meta");
          const counter = card.querySelector(".relation-person-attestation-count");
          const chevron = card.querySelector(".family-card-chevron");
          const mBox = modifier.getBoundingClientRect();
          const uBox = unlink.getBoundingClientRect();
          const mStyle = getComputedStyle(modifier);
          const uStyle = getComputedStyle(unlink);
          const copyBox = copy.getBoundingClientRect();
          const counterBox = counter.getBoundingClientRect();
          const chevronBox = chevron.getBoundingClientRect();
          return {
            cardLeft: Math.round(cardBox.left),
            cardWidth: Math.round(cardBox.width),
            paddingLeft: Number.parseFloat(cardStyle.paddingLeft),
            modifier: { left: Math.round(mBox.left), width: Math.round(mBox.width), height: Math.round(mBox.height), fontSize: mStyle.fontSize, fontWeight: mStyle.fontWeight, borderWidth: mStyle.borderTopWidth },
            unlink: { borderColor: uStyle.borderTopColor },
            gap: Math.round(uBox.left - mBox.right),
            copy: { left: Math.round(copyBox.left), right: Math.round(copyBox.right), bottom: Math.round(copyBox.bottom), gap: getComputedStyle(copy).rowGap },
            meta: { bottom: meta ? Math.round(meta.getBoundingClientRect().bottom) : null, marginTop: meta ? getComputedStyle(meta).marginTop : "" },
            counter: { left: Math.round(counterBox.left), top: Math.round(counterBox.top), tag: counter.tagName, decoration: getComputedStyle(counter).textDecorationLine },
            relationCounterGap: meta ? Math.round(counterBox.top - meta.getBoundingClientRect().bottom) : null,
            chevron: { left: Math.round(chevronBox.left), width: Math.round(chevronBox.width) },
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
          };
        };
        const footer = document.querySelector("#personPageEditHost .person-actions");
        return {
          child: measure('#relationsList [data-family-card="child:person-page-family"]', "[data-remove-child]"),
          partner: measure('#relationsList [data-family-card="partner:person-page-family"]', "[data-remove-partner]"),
          footerPresent: Boolean(footer) && footer.getBoundingClientRect().height > 0
        };
      });
      for (const [label, card] of [["enfant", mobileCtas.child], ["partenaire", mobileCtas.partner]]) {
        assert.ok(card.overflow <= 1, `${width}px : carte ${label} sans débordement`);
        assert.ok(Math.abs(card.modifier.left - (card.cardLeft + card.paddingLeft)) <= 2, `${width}px : CTA ${label} alignés à gauche`);
        assert.ok(card.modifier.width < card.cardWidth / 2, `${width}px : Modifier ${label} ajusté au texte (${card.modifier.width}px)`);
        assert.equal(card.modifier.height, parentMobileCta.modifier.height, `${width}px : hauteur Modifier ${label} identique au modèle Parents`);
        assert.equal(card.modifier.fontSize, parentMobileCta.modifier.fontSize, `${width}px : typographie Modifier ${label} identique`);
        assert.equal(card.unlink.borderColor, "rgba(0, 0, 0, 0)", `${width}px : Dissocier ${label} sans encadrement`);
        assert.ok(card.gap >= 4 && card.gap <= 12, `${width}px : espacement CTA ${label} harmonisé (${card.gap}px)`);
        assert.ok(Math.abs(card.counter.left - card.copy.left) <= 1, `${width}px : compteur ${label} aligné à gauche sous la relation`);
        assert.ok(card.counter.top >= card.copy.bottom - 1, `${width}px : compteur ${label} en troisième ligne`);
        const consultationSpacing = consultationFamilySpacing.get(width);
        assert.ok(consultationSpacing, `${width}px : espacement Consultation de référence disponible`);
        assert.equal(card.copy.gap, consultationSpacing.copyGap, `${width}px : espace nom/relation ${label} identique à Consultation`);
        assert.equal(card.meta.marginTop, consultationSpacing.metaMargin, `${width}px : marge de relation ${label} identique à Consultation`);
        assert.equal(card.relationCounterGap, consultationSpacing.counterGap, `${width}px : espace relation/compteur ${label} identique à Consultation`);
        assert.equal(card.counter.tag, "SPAN", `${width}px : compteur ${label} non cliquable`);
        assert.equal(card.counter.decoration, "none", `${width}px : compteur ${label} sans soulignement`);
        assert.ok(card.chevron.left > card.copy.right, `${width}px : chevron ${label} à droite du bloc texte`);
        assert.equal(card.chevron.width, 44, `${width}px : chevron ${label} tactile 44 px`);
      }
      assert.equal(mobileCtas.child.gap, mobileCtas.partner.gap, `${width}px : même espacement pour l’enfant et le partenaire`);
      assert.equal(mobileCtas.footerPresent, true, `${width}px : footer fixe Enregistrer/Annuler conservé`);
      /* Remise à zéro du scroller réel puis centrage : le contrôle du footer
         ne dépend pas de l'état de scroll précédent. */
      await page.evaluate(() => {
        const view = document.getElementById("personDetailView");
        let node = view?.parentElement || null;
        while (node && node !== document.documentElement) {
          const style = getComputedStyle(node);
          if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight) { node.scrollTop = 0; break; }
          node = node.parentElement;
        }
        const scroller = document.scrollingElement || document.documentElement;
        if (scroller.scrollTop > 0) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      });
      /* Centrage actif : la condition est re-vérifiée jusqu'à stabilisation
         pour ne pas dépendre du timing du scroll après un changement de taille. */
      await page.waitForFunction(() => {
        const button = document.querySelector('#relationsList [data-family-card="partner:person-page-family"] .family-card-actions [data-edit-family]');
        const footer = document.querySelector("#personPageEditHost .person-actions");
        if (!button || !footer) return false;
        button.scrollIntoView({ block: "center", behavior: "instant" });
        return button.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 1;
      }, undefined, { timeout: 5000 });
      const footerClearance = await page.evaluate(() => {
        const button = document.querySelector('#relationsList [data-family-card="partner:person-page-family"] .family-card-actions [data-edit-family]');
        const footer = document.querySelector("#personPageEditHost .person-actions");
        return { buttonBottom: Math.round(button.getBoundingClientRect().bottom), footerTop: Math.round(footer.getBoundingClientRect().top) };
      });
      assert.ok(footerClearance.buttonBottom <= footerClearance.footerTop + 1, `${width}px : CTA partenaire au-dessus du footer fixe (${footerClearance.buttonBottom}px / ${footerClearance.footerTop}px)`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => {
      const toggle = document.querySelector('#relationsList [data-family-card="partner:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    });
    await page.waitForFunction(() => document.querySelector('#relationsList [data-family-card="partner:person-page-family"] .family-card-panel')?.hidden === false);
    await page.evaluate(() => {
      const toggle = document.querySelector('#relationsList [data-family-card="partner:person-page-family"] [data-family-card-toggle]');
      if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
      document.querySelector('#relationsList [data-family-card="partner:person-page-family"] [data-remove-partner]').click();
    });
    const partnerConfirm = await page.evaluate(() => window.__familyConfirmCalls);
    assert.match(partnerConfirm.at(-1) || "", /Dissocier ce partenaire/, "confirmation de dissociation partenaire conservée");
    await page.evaluate(() => { window.confirm = window.__familyOriginalConfirm; delete window.__familyOriginalConfirm; delete window.__familyConfirmCalls; });
    assert.equal(await page.locator('#relationsList [data-family-card="partner:person-page-family"]').count(), 1, "lien partenaire intact après confirmation refusée");
    assert.equal(await page.locator('#relationsList [data-family-card="child:person-page-family"]').count(), 1, "lien enfant intact après confirmation refusée");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    // Continuité des sections sémantiques lors du passage Consultation ↔ Modification.
    const readPersonPageScroll = () => page.evaluate(() => {
      const view = document.getElementById("personDetailView");
      let node = view?.parentElement || null;
      let container = 0;
      let containerNode = null;
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if ((style.overflowY === "auto" || style.overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
          container = node.scrollTop;
          containerNode = node;
          break;
        }
        node = node.parentElement;
      }
      const scroller = document.scrollingElement || document.documentElement;
      return {
        container: Math.round(container),
        maxContainer: Math.round(containerNode ? containerNode.scrollHeight - containerNode.clientHeight : 0),
        window: Math.round(window.scrollY || scroller.scrollTop || 0),
        maxWindow: Math.round(scroller.scrollHeight - scroller.clientHeight)
      };
    });
    for (const [width, height] of [[1440, 850], [768, 850], [390, 844], [375, 844], [320, 844]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.__personPageTest.openDirectory());
      await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
      await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
      for (const [label, block, mustScroll] of [["début", "start", false], ["milieu", "center", true], ["bas", "end", true]]) {
        await page.evaluate(target => {
          const section = target === "start" ? document.getElementById("personPageIdentity")
            : target === "center" ? document.getElementById("personPageDocuments")
              : document.getElementById("personPageResearch");
          section?.scrollIntoView({ block: target, behavior: "instant" });
        }, block);
        const beforeScroll = await readPersonPageScroll();
        if (mustScroll) assert.ok(beforeScroll.container + beforeScroll.window > 0, `${width}px : fiche déjà défilée avant Modifier (${label})`);
        const beforeAnchor = await page.evaluate(({ label, width }) => {
          const selector = label === "début" ? "#personPageIdentity"
            : label === "milieu" ? "#personPageDocuments" : "#personPageResearch";
          const anchorSelector = label === "début" && width < 961 ? selector : `${selector} h3`;
          const anchor = document.querySelector(anchorSelector)?.getBoundingClientRect();
          const section = document.querySelector(selector)?.getBoundingClientRect();
          return anchor && section
            ? { top: anchor.top, bottom: anchor.bottom, height: anchor.height, sectionTop: section.top, sectionBottom: section.bottom }
            : null;
        }, { label, width });
        await page.locator("#personPageEditBtn").evaluate(button => button.click());
        await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const afterScroll = await readPersonPageScroll();
        assert.equal(afterScroll.container, 0, `${width}px : conteneur interne remonté en haut (${label})`);
        const afterAnchor = await page.evaluate(({ label, width }) => {
          const selectors = label === "début"
            ? width >= 961 ? ["#personIdentityPanel > [data-person-inline-heading]", "#personIdentityPanel"] : ["#personIdentityPanel"]
            : label === "milieu"
              ? width >= 961
                ? [".person-page-inline-documents-card > .person-page-inline-section-header > [data-person-inline-heading]"]
                : ["#personDocumentsSection > h4"]
              : width >= 961
                ? [".person-page-inline-research-card > .person-page-inline-section-header > [data-person-inline-heading]"]
                : ["#personGenealogyEvidenceSection > h4"];
          const element = selectors.map(selector => document.querySelector(selector))
            .find(candidate => candidate?.getClientRects().length && !candidate.closest("[hidden]"));
          const rect = element?.getBoundingClientRect();
          const sectionSelector = label === "début" ? "#personIdentityPanel"
            : label === "milieu" ? "#personDocumentsSection" : "#personGenealogyEvidenceSection";
          const sectionRect = document.querySelector(sectionSelector)?.getBoundingClientRect();
          return rect && sectionRect
            ? { top: rect.top, bottom: rect.bottom, height: rect.height, sectionTop: sectionRect.top, sectionBottom: sectionRect.bottom }
            : null;
        }, { label, width });
        const bothAtScrollLimit = (beforeScroll.maxContainer > 0
          && beforeScroll.container >= beforeScroll.maxContainer - 2
          && afterScroll.maxContainer > 0 && afterScroll.container >= afterScroll.maxContainer - 2)
          || (beforeScroll.maxWindow > 0 && beforeScroll.window >= beforeScroll.maxWindow - 2
            && afterScroll.maxWindow > 0 && afterScroll.window >= afterScroll.maxWindow - 2);
        const preservedRelativePosition = beforeAnchor && afterAnchor
          && (Math.abs(afterAnchor.top - beforeAnchor.top) <= 2.5
            || (bothAtScrollLimit && afterAnchor.bottom >= height - 60))
          && afterAnchor.sectionBottom > 0 && afterAnchor.sectionTop < height;
        assert.ok(preservedRelativePosition,
          `${width}px : R59 conserve la section et sa position relative après Modifier (${label}, ${JSON.stringify({ beforeAnchor, afterAnchor, beforeScroll, afterScroll })})`);
        await page.locator('#personPageEditHost [data-close="personDialog"]').click();
        await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const returnedAnchor = await page.evaluate(({ label, width }) => {
          const selector = label === "début" && width < 961 ? "#personPageIdentity"
            : label === "début" ? "#personPageIdentityTitle"
            : label === "milieu" ? "#personPageDocumentsTitle" : "#personPageResearchTitle";
          const rect = document.querySelector(selector)?.getBoundingClientRect();
          return rect ? { top: rect.top, bottom: rect.bottom } : null;
        }, { label, width });
        assert.ok(returnedAnchor && Math.abs(returnedAnchor.top - beforeAnchor.top) <= 2.5,
          `${width}px : R59 revient sur la section après Annuler (${label}, ${JSON.stringify({ beforeAnchor, returnedAnchor })})`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 850 });

    /* Parcours détaillé : structure stable titre/compteur/chevron sur mobile. */
    await page.evaluate(() => window.__personPageTest.addJourneyLayoutFixtures());
    const desktopJourneyDisplay = await page.evaluate(() => {
      const summary = document.querySelector("#personPageDetailedJourney .life-entry > summary");
      return summary ? getComputedStyle(summary).display : null;
    });
    assert.equal(desktopJourneyDisplay, "flex", "desktop : disposition des cartes du Parcours détaillé inchangée");
    const measureJourneyCard = cardId => page.evaluate(id => {
      const card = document.querySelector(`[data-journey-id="${id}"]`);
      if (!card) return null;
      const summary = card.querySelector(".life-entry-summary");
      const title = card.querySelector(".life-entry-title");
      const counter = card.querySelector(".life-entry-attestation-count");
      const chevron = card.querySelector(".life-entry-chevron");
      const style = getComputedStyle(summary);
      const titleBox = title.getBoundingClientRect();
      const counterBox = counter.getBoundingClientRect();
      const chevronBox = chevron ? chevron.getBoundingClientRect() : null;
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        display: style.display,
        columns: style.gridTemplateColumns.split(" ").map(value => Number.parseFloat(value)),
        titleText: title.textContent.trim(),
        titleHeight: Math.round(titleBox.height),
        titleLeft: Math.round(titleBox.left),
        titleRight: Math.round(titleBox.right),
        titleBottom: Math.round(titleBox.bottom),
        counterLeft: Math.round(counterBox.left),
        counterTop: Math.round(counterBox.top),
        counterText: counter.textContent.trim(),
        counterTag: counter.tagName,
        counterDecoration: getComputedStyle(counter).textDecorationLine,
        titleWhiteSpace: getComputedStyle(title).whiteSpace,
        chevron: chevronBox ? { width: Math.round(chevronBox.width), left: Math.round(chevronBox.left) } : null,
        open: Boolean(card.querySelector("details")?.open)
      };
    }, cardId);
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const longCard = await measureJourneyCard("long-title-residence");
      assert.ok(longCard, `${width}px : carte à titre long présente`);
      assert.ok(longCard.overflow <= 1, `${width}px : carte titre long sans débordement`);
      assert.match(longCard.titleText, /Metz-sur-l'Esch-sur-Alzette-la-Grande · entre 1925 et 1931/, `${width}px : titre complet non tronqué`);
      assert.ok(longCard.titleHeight >= 30, `${width}px : titre long sur plusieurs lignes (${longCard.titleHeight}px)`);
      assert.notEqual(longCard.titleWhiteSpace, "nowrap", `${width}px : retour à la ligne du titre autorisé`);
      assert.ok(longCard.columns[1] >= 43 && longCard.columns[1] <= 45, `${width}px : colonne chevron réservée à 44 px (${longCard.columns[1]}px)`);
      assert.ok(Math.abs(longCard.titleLeft - longCard.counterLeft) <= 1, `${width}px : compteur sur l’axe du titre`);
      assert.ok(longCard.counterTop >= longCard.titleBottom, `${width}px : compteur sous le titre`);
      assert.equal(longCard.counterText, "2 justificatifs", `${width}px : format du compteur conservé`);
      assert.equal(longCard.counterTag, "SPAN", `${width}px : compteur non cliquable`);
      assert.equal(longCard.counterDecoration, "none", `${width}px : compteur sans soulignement`);
      assert.ok(longCard.chevron && longCard.chevron.width === 44, `${width}px : chevron tactile 44 px`);
      assert.ok(longCard.chevron.left >= longCard.titleRight, `${width}px : chevron jamais sous le titre (${longCard.chevron.left}px / ${longCard.titleRight}px)`);
      assert.equal(longCard.open, false, `${width}px : panneau titre long fermé par défaut`);

      await page.locator('[data-journey-id="long-title-residence"] > summary').click();
      await page.waitForFunction(() => document.querySelector('[data-journey-id="long-title-residence"] details')?.open === true);
      const openJourney = await page.evaluate(() => {
        const body = document.querySelector('[data-journey-id="long-title-residence"] .life-entry-body');
        return {
          bodyVisible: Boolean(body && body.getClientRects().length),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        };
      });
      assert.equal(openJourney.bodyVisible, true, `${width}px : panneau ouvert avec contenu`);
      assert.ok(openJourney.overflow <= 1, `${width}px : panneau ouvert sans débordement`);
      await page.locator('[data-journey-id="long-title-residence"] > summary').click();
      await page.waitForFunction(() => document.querySelector('[data-journey-id="long-title-residence"] details')?.open === false);

      const staticCard = await measureJourneyCard("static-detail-event");
      assert.ok(staticCard, `${width}px : carte sans chevron présente`);
      assert.ok(staticCard.overflow <= 1, `${width}px : carte sans chevron sans débordement`);
      assert.ok(staticCard.titleHeight <= 50, `${width}px : titre court sans troncature abusive (${staticCard.titleHeight}px)`);
      assert.ok(staticCard.titleText.length < longCard.titleText.length, `${width}px : titre court plus court que le titre long`);
      assert.equal(staticCard.chevron, null, `${width}px : aucun chevron sans contenu dépliable`);
      assert.ok(staticCard.columns[1] <= 1, `${width}px : aucune colonne réservée au chevron absent (${staticCard.columns[1]}px)`);
      assert.equal(staticCard.counterText, "0 justificatif", `${width}px : compteur zéro conservé`);
      assert.ok(Math.abs(staticCard.titleLeft - staticCard.counterLeft) <= 1, `${width}px : compteur zéro sur l’axe du titre`);
    }
    await page.setViewportSize({ width: 1280, height: 850 });

    assert.deepEqual(errors, [], `aucune erreur JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

test("WebKit mobile : contrôles Date contenus et variantes en pile dans la fiche Personne", async t => {
  let browser;
  try { browser = await webkit.launch({ headless: true }); }
  catch (error) { t.skip(`WebKit indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({
    locale: "fr-FR",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true
  });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: { ok: true } }) });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      source = source.replace('payload => callGenealogyBusiness(payload)', 'payload => { window.__businessCommandWrites = (window.__businessCommandWrites || 0) + 1; return callGenealogyBusiness(payload); }');
      const identitySave = "await persistPersonPageIdentity(id, data, session.basePerson);";
      assert.ok(source.includes(identitySave), "sauvegarde identité interceptable sans Firestore distant");
      source = source.replace(identitySave, "await window.__personPageTest.updatePersonIdentity(id, data);");
      return route.fulfill({
        response,
        body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}\nwindow.__personPageWebkitHarness = { openEdit() { const item = people.find(value => value.id === "person-page-a"); item.birthDateInfo = { type: "exact", value: "1904-08-25" }; item.deathDateInfo = { type: "exact", value: "1931-07-28" }; people = people.map(value => value.id === item.id ? item : value); window.__personPageWebkitFixture = { ...item }; $("authScreen").hidden = true; renderPersonPage(item, { kind: "view", view: "directory" }); $("authScreen").hidden = true; $("personPageEditBtn").click(); }, savedDates() { const data = window.__personPageUpdates.at(-1) || {}; return { birth: data.birthDateInfo || null, death: data.deathDateInfo || null }; }, reopenSaved() { const data = window.__personPageUpdates.at(-1) || {}; const item = { ...window.__personPageWebkitFixture, ...data }; window.__personPageWebkitFixture = item; renderPersonPage(item, { kind: "view", view: "directory" }); $("authScreen").hidden = true; $("personPageEditBtn").click(); }, journeyLists() { const item = activePersonPageItem || {}; return { residences: item.residences || [], professions: item.professions || [], lifeEvents: item.lifeEvents || [] }; }, writeCount() { return (window.__personPageUpdates || []).length + (window.__businessCommandWrites || 0); }, addLegacyEvent() { const item = activePersonPageItem; const event = { id: "webkit-legacy-event", kind: "studies", label: "Études historiques", dateInfo: { type: "before", value: "1912-05-01" }, attestations: [] }; item.lifeEvents = [...(item.lifeEvents || []), event]; people = people.map(value => value.id === item.id ? item : value); renderJourneySection({ preserveForm: false }); }, attachLegacyEventAttestations() { const item = activePersonPageItem; item.lifeEvents[0].attestations = [{ id: "legacy-att-1", date: null, comment: "Attestation historique un", documentIds: ["person-page-document"], sourceIds: [], proofIds: [] }, { id: "legacy-att-2", date: null, comment: "Attestation historique deux", documentIds: ["person-page-document"], sourceIds: [], proofIds: [] }]; renderJourneySection({ preserveForm: false }); } };`
      });
    }
    if (new URL(url).pathname.endsWith("/js/firebase-environment.js")) {
      const response = await route.fetch();
      return route.fulfill({ response, body: (await response.text()).replaceAll("192.168.1.14", "127.0.0.1") });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const webkitDialogs = [];
  const webkitErrors = [];
  page.on("dialog", async dialog => { webkitDialogs.push(dialog.message()); await dialog.accept(); });
  page.on("pageerror", error => webkitErrors.push(error.stack || error.message));
  const stageSavedAttestation = async (kind, comment, documentId = "person-page-document") => {
    await page.locator(`#personPageDetailedJourney [data-journey-entry-kind="${kind}"] [data-journey-attestation-add]`).first().click();
    await page.waitForSelector("#personAttestationDialog[open]");
    await page.locator(`#personAttestationDialog [data-journey-document-pick="${documentId}"]`).evaluate(button => button.click());
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    const sourceFieldCount = await page.locator("#journeyInfoPanel #journeySourceValue").count();
    if (!sourceFieldCount) {
      const state = await page.evaluate(() => ({
        heading: document.getElementById("contextualJustificationTitle")?.innerText,
        documentId: document.getElementById("journeyAssociationDocument")?.value,
        panel: document.getElementById("journeyInfoPanel")?.innerText
      }));
      throw new Error(`champ de valeur documentaire absent pour ${kind}: ${JSON.stringify(state)}`);
    }
    await page.locator("#journeySourceValue").fill(kind === "residence" ? "Orino" : kind === "profession" ? "Agricultrice" : "Baptême");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports", `R55 : ${kind} contextuel proposé comme Confirme`);
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true, `R55 : qualification ${kind} contextuelle non modifiable`);
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator(`[data-contextual-document-comment="${documentId}"]`).fill(comment);
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").evaluate(button => button.click());
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
  };
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__personPageWebkitHarness === "object");
    await seedAfterAuthSettles(page);
    await page.evaluate(() => window.__personPageWebkitHarness.openEdit());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => { document.getElementById("authScreen").hidden = true; });
    const initialVisualDates = await page.evaluate(() => ["birth", "death"].map(kind => ({
      kind,
      value: document.getElementById(`${kind}Date`).value,
      visual: document.querySelector(`[data-person-date-visual="${kind}"]`).textContent,
      visualAriaHidden: document.querySelector(`[data-person-date-visual="${kind}"]`).getAttribute("aria-hidden"),
      inputAriaHidden: document.getElementById(`${kind}Date`).getAttribute("aria-hidden"),
      labelled: Boolean(document.getElementById(`${kind}Date`).labels?.length)
    })));
    assert.deepEqual(initialVisualDates, [
      { kind: "birth", value: "1904-08-25", visual: "25 août 1904", visualAriaHidden: "true", inputAriaHidden: null, labelled: true },
      { kind: "death", value: "1931-07-28", visual: "28 juillet 1931", visualAriaHidden: "true", inputAriaHidden: null, labelled: true }
    ], "valeurs françaises initiales affichées une seule fois, le contrôle natif reste accessible");
    const nativeFocus = await page.locator("#birthDate").evaluate(input => {
      input.focus({ preventScroll: true });
      const wrapper = input.closest("[data-person-date-control]");
      return {
        focused: document.activeElement === input,
        outlineWidth: getComputedStyle(wrapper).outlineWidth,
        boxShadow: getComputedStyle(wrapper).boxShadow,
        pointerEvents: getComputedStyle(input).pointerEvents
      };
    });
    assert.equal(nativeFocus.focused, true, "le contrôle natif reste focalisable");
    assert.equal(nativeFocus.outlineWidth, "3px", "focus visible reporté sur le champ visuel");
    assert.notEqual(nativeFocus.boxShadow, "none", "indicateur de focus du champ visuel présent");
    assert.notEqual(nativeFocus.pointerEvents, "none", "le contrôle natif conserve la zone tactile");
    await page.locator("#birthDate").evaluate(input => input.blur());
    const nativeDateControlSupported = await page.locator("#birthDate").evaluate(input => input.type === "date");
    if (!nativeDateControlSupported) t.diagnostic("Ce WebKit Playwright expose input[type=date] comme text : il vérifie le layout mais ne simule pas le contrôle natif iOS.");

    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const kind of ["birth", "death"]) {
        for (const dateType of ["exact", "year", "about"]) {
          await page.locator(`#personForm [data-date-prefix="${kind}"][data-date-type="${dateType}"]`).evaluate(button => button.click());
          const measure = await page.locator(`#personForm [data-date-control="${kind}"]`).evaluate(control => {
            const group = control.parentElement;
            const date = group.querySelector(".date-value-panel:not([hidden]) .field");
            const place = group.querySelector(".life-place .field");
            const measureField = (element, frame = element, visible = element) => {
              const box = frame.getBoundingClientRect();
              const style = getComputedStyle(visible);
              const frameStyle = getComputedStyle(frame);
              return {
                left: box.left, right: box.right, width: box.width, height: box.height,
                paddingLeft: style.paddingLeft, paddingRight: style.paddingRight,
                paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
                lineHeight: style.lineHeight, textAlign: style.textAlign,
                borderRadius: frameStyle.borderTopLeftRadius, borderWidth: frameStyle.borderTopWidth,
                valueText: visible.textContent ?? element.value
              };
            };
            const visualControl = date?.closest("[data-person-date-control]");
            const visual = visualControl?.querySelector("[data-person-date-visual]") || date;
            return {
              dateId: date?.id,
              dateType: date?.type,
              dateTypeAttribute: date?.getAttribute("type"),
              date: date ? measureField(date, visualControl || date, visual) : null,
              place: measureField(place),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              dateInputAppearance: date ? getComputedStyle(date).webkitAppearance : null,
              dateInputMinWidth: date ? getComputedStyle(date).minWidth : null,
              dateInputBoxSizing: date ? getComputedStyle(date).boxSizing : null,
              dateInputOpacity: date ? getComputedStyle(date).opacity : null,
              dateInputPointerEvents: date ? getComputedStyle(date).pointerEvents : null,
              dateInputAriaHidden: date?.getAttribute("aria-hidden") ?? null,
              dateVisualAriaHidden: visualControl?.querySelector("[data-person-date-visual]")?.getAttribute("aria-hidden") ?? null,
              dateInputTabIndex: date?.tabIndex ?? null
            };
          });
          assert.equal(measure.overflow, 0, `${width}px : ${kind}/${dateType} sans débordement horizontal`);
          assert.ok(measure.date && measure.date.width > 0, `${width}px : contrôle Date ${kind}/${dateType} visible`);
          assert.equal(Math.round(measure.date.left), Math.round(measure.place.left), `${width}px : Date ${kind}/${dateType} alignée à gauche sur Lieu`);
          assert.equal(Math.round(measure.date.right), Math.round(measure.place.right), `${width}px : Date ${kind}/${dateType} alignée à droite sur Lieu`);
          assert.ok(Math.abs(measure.date.height - measure.place.height) <= 1, `${width}px : Date ${kind}/${dateType} de même hauteur que Lieu`);
          assert.deepEqual(
            [measure.date.paddingLeft, measure.date.paddingRight, measure.date.paddingTop, measure.date.paddingBottom, measure.date.lineHeight],
            [measure.place.paddingLeft, measure.place.paddingRight, measure.place.paddingTop, measure.place.paddingBottom, measure.place.lineHeight],
            `${width}px : retrait et centrage vertical Date ${kind}/${dateType} identiques à Lieu`
          );
          assert.ok(["left", "start"].includes(measure.date.textAlign), `${width}px : contenu Date ${kind}/${dateType} aligné à gauche`);
          assert.equal(measure.date.borderRadius, measure.place.borderRadius, `${width}px : arrondi Date ${kind}/${dateType} conservé`);
          assert.equal(measure.date.borderWidth, measure.place.borderWidth, `${width}px : bordure Date ${kind}/${dateType} conservée`);
          if (dateType === "exact") {
            assert.equal(measure.dateInputAppearance, "none", `${width}px : contrôle natif préservé sous le calque visuel`);
            assert.equal(measure.dateInputOpacity, "0", `${width}px : input natif transparent mais présent`);
            assert.notEqual(measure.dateInputPointerEvents, "none", `${width}px : input natif continue de recevoir les touchers`);
            assert.equal(measure.dateInputAriaHidden, null, `${width}px : input natif reste accessible`);
            assert.equal(measure.dateVisualAriaHidden, "true", `${width}px : valeur visuelle exclue de l'annonce en double`);
            assert.ok(measure.dateInputTabIndex >= 0, `${width}px : input natif reste focalisable`);
          }
          assert.equal(measure.dateInputMinWidth, "0px", `${width}px : min-width natif maîtrisé`);
          assert.equal(measure.dateInputBoxSizing, "border-box", `${width}px : largeur calculée bordure comprise`);
          if (dateType === "exact") assert.equal(measure.dateTypeAttribute, "date", `${width}px : ${kind} garde son contrôle date natif (${measure.dateId}/${measure.dateType})`);
          else assert.equal(measure.dateType, "number", `${dateType} reste une saisie d’année`);
        }
      }

      const variants = await page.evaluate(() => {
        const add = document.querySelector("#personNameVariantsSection .person-name-variants-add");
        const type = document.getElementById("nameVariantKind").getBoundingClientRect();
        const value = document.getElementById("nameVariantValue").getBoundingClientRect();
        const button = document.getElementById("addNameVariantBtn").getBoundingClientRect();
        const box = add.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          stacked: value.top >= type.bottom - 1,
          fullWidth: Math.abs(type.left - value.left) <= 1 && Math.abs(type.right - value.right) <= 1,
          buttonCentered: Math.abs((button.left + button.right) / 2 - (box.left + box.right) / 2) <= 2,
          buttonNaturalWidth: button.width > 0 && button.width < box.width
        };
      });
      assert.equal(variants.overflow, 0, `${width}px : variantes sans débordement`);
      assert.ok(variants.stacked && variants.fullWidth, `${width}px : Type et Variante empilés sur toute la largeur`);
      assert.ok(variants.buttonCentered && variants.buttonNaturalWidth, `${width}px : Ajouter centré avec sa largeur naturelle`);
    }

    await page.evaluate(() => {
      const kind = document.getElementById("nameVariantKind");
      kind.value = "given";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
      const input = document.getElementById("nameVariantValue");
      input.value = "Arianna de Safari";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("addNameVariantBtn").click();
    });
    assert.equal(await page.locator("#personNameVariantsList .person-name-variants-item").count(), 1, "ajout de variante toujours fonctionnel");
    assert.match(await page.locator("#personNameVariantsList").innerText(), /Arianna de Safari/);
    for (const kind of ["birth", "death"]) {
      await page.locator(`#personForm [data-date-prefix="${kind}"][data-date-type="exact"]`).evaluate(button => button.click());
    }

    await page.locator("#birthDate").evaluate(input => {
      input.value = "1905-01-02";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    assert.equal(await page.locator('[data-person-date-visual="birth"]').innerText(), "2 janvier 1905", "calque synchronisé sur input");
    await page.locator("#birthDate").evaluate(input => {
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    assert.equal(await page.locator('[data-person-date-control="birth"]').getAttribute("class").then(value => value.includes("is-empty")), true, "effacement synchronisé au changement");
    await page.locator("#birthDate").evaluate(input => {
      input.value = "1905-01-02";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.locator("#deathDate").evaluate(input => {
      input.value = "1932-04-03";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator("#savePersonBtn").evaluate(button => button.click());
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 10000 });
    const savedDates = await page.evaluate(() => window.__personPageWebkitHarness.savedDates());
    assert.deepEqual(savedDates, {
      birth: { type: "exact", value: "1905-01-02" },
      death: { type: "exact", value: "1932-04-03" }
    }, `dates structurées conservées à l'enregistrement : ${JSON.stringify(savedDates)}`);
    await page.evaluate(() => window.__personPageWebkitHarness.reopenSaved());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.inputValue("#birthDate"), "1905-01-02", "date enregistrée rechargée à la réouverture");
    assert.equal(await page.locator('[data-person-date-visual="birth"]').innerText(), "2 janvier 1905", "valeur enregistrée rechargée dans le calque visuel");
    assert.equal(await page.inputValue("#deathDate"), "1932-04-03", "date de décès enregistrée rechargée à la réouverture");
    assert.equal(await page.locator('[data-person-date-visual="death"]').innerText(), "3 avril 1932", "date de décès visuelle rechargée");

    await page.locator('#personPageEditHost [data-close="personDialog"]').evaluate(button => button.click());
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await seedAfterAuthSettles(page);
    await page.evaluate(() => window.__personPageWebkitHarness.openEdit());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => { document.getElementById("authScreen").hidden = true; });

    const tap = async selector => page.locator(selector).evaluate(element => element.click());
    const entryWrites = await page.evaluate(() => window.__personPageWebkitHarness.writeCount());
    await tap('#personPageDetailedJourney [data-journey-add="residence"]');
    await page.fill("#journeyPlace", "Orino");
    await tap('#personJourneyEntryDialog [data-journey-save="residence"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().residences.length === 1);
    let journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.residences[0].attestations.length, 0, "résidence enregistrée avant toute attestation");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), entryWrites, "la résidence reste dans le brouillon de la fiche");
    await stageSavedAttestation("residence", "Acte de résidence");
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.residences[0].attestations.length, 0, "le justificatif documentaire reste séparé du tableau legacy de résidence");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), entryWrites, "le justificatif reste dans le brouillon Personne");

    const beforeCancelledProfession = await page.evaluate(() => window.__personPageWebkitHarness.writeCount());
    await tap('#personPageDetailedJourney [data-journey-add="profession"]');
    await page.fill("#journeyLabel", "Brouillon d’activité");
    await tap("#personJourneyEntryDialog [data-journey-cancel]");
    await page.waitForFunction(() => !document.getElementById("personJourneyEntryDialog").open);
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.professions.length, 0, "annulation avant l'enregistrement ne crée pas la profession");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeCancelledProfession, "aucune écriture lors de l'annulation");
    assert.ok(webkitDialogs.some(message => /Abandonner/.test(message)), "l'abandon du brouillon est confirmé");

    const beforeProfession = await page.evaluate(() => window.__personPageWebkitHarness.writeCount());
    await tap('#personPageDetailedJourney [data-journey-add="profession"]');
    await page.fill("#journeyLabel", "Agricultrice");
    await tap('#personJourneyEntryDialog [data-journey-save="profession"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().professions.length === 1);
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.professions[0].attestations.length, 0, "profession enregistrée avant toute attestation");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeProfession, "profession ajoutée uniquement au brouillon");
    await stageSavedAttestation("profession", "Registre professionnel");
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.professions[0].attestations.length, 0, "la collecte ne modifie pas le tableau legacy de profession");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeProfession, "le justificatif de profession reste dans le brouillon");

    const beforeEvent = await page.evaluate(() => window.__personPageWebkitHarness.writeCount());
    await tap('#personPageDetailedJourney [data-journey-add="event"]');
    const eventKinds = await page.locator("#journeyEventKind optgroup").evaluateAll(groups => groups.map(group => group.label));
    assert.deepEqual(eventKinds, ["Religieux", "Administratif", "Migration", "Militaire", "Familial et juridique", "Autre"], "six catégories présentées comme groupes non sélectionnables");
    for (const kind of ["baptism", "census", "naturalization", "emigration", "immigration", "return", "military", "mobilization", "demobilization", "adoption", "recognition", "divorce", "separation", "other"]) {
      await page.selectOption("#journeyEventKind", kind);
      assert.equal(await page.locator("#journeyEventKind").inputValue(), kind, `${kind} sélectionnable directement`);
    }
    assert.equal(await page.locator("#journeyLabel").getAttribute("required"), "", "intitulé obligatoire pour Autre événement à la création");
    await tap('#personJourneyEntryDialog [data-journey-save="event"]');
    assert.ok(await page.locator("#journeyError-label").isVisible(), "Autre événement refusé sans intitulé");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeEvent, "validation sans écriture");
    await page.selectOption("#journeyEventKind", "baptism");
    assert.equal(await page.locator("#journeyLabel").getAttribute("required"), null, "intitulé facultatif pour les types prédéfinis");
    await page.fill("#journeyLabel", "Baptême d’Ada");
    await page.fill("#journeyPlace", "Orino");
    await page.locator('#personJourneyEntryDialog [data-journey-date-type="year"]').evaluate(button => button.click());
    await page.fill("#journeyDateYear", "1910");
    assert.equal(await page.locator("#journeyEventShowInLifeTimeline").inputValue(), "false", "visibilité du Parcours de vie désactivée par défaut");
    assert.equal(await page.locator(".life-journey-switch").getAttribute("aria-checked"), "false", "interrupteur désactivé par défaut");
    await tap('#personJourneyEntryDialog [data-journey-save="event"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().lifeEvents.length === 1);
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.lifeEvents[0].showInLifeTimeline, false, "baptême conservé dans le Parcours détaillé sans affichage de frise");
    assert.equal(journeyLists.lifeEvents[0].attestations.length, 0, "événement enregistré avant ses attestations");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeEvent, "événement préparé sans écriture immédiate");
    await page.evaluate(() => window.__personPageWebkitHarness.attachLegacyEventAttestations());
    const legacyEventAttestationsBeforeCollection = await page.evaluate(() =>
      window.__personPageWebkitHarness.journeyLists().lifeEvents[0].attestations);
    await stageSavedAttestation("event", "Acte de baptême");
    await stageSavedAttestation("event", "Mention marginale", "person-page-pdf");
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.deepEqual(journeyLists.lifeEvents[0].attestations, legacyEventAttestationsBeforeCollection,
      "les collectes documentaires ne réécrivent pas les attestations legacy existantes");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), beforeEvent, "l’événement et ses justificatifs restent dans le brouillon");

    await tap('#personPageEditHost [data-close="personDialog"]');
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 5000 })
      .catch(async error => {
        const state = await page.evaluate(() => ({
          hidden: document.getElementById("personPageEditHost").hidden,
          closeButton: document.querySelector('#personPageEditHost [data-close="personDialog"]')?.outerHTML || null
        }));
        throw new Error(`${error.message}; state=${JSON.stringify(state)}; dialogs=${JSON.stringify(webkitDialogs)}; pageerrors=${JSON.stringify(webkitErrors)}`);
      });
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.deepEqual(journeyLists, { residences: [], professions: [], lifeEvents: [] },
      "Annuler abandonne les créations de parcours préparées sans écriture");
    let timelineIds = await page.locator("#personPageTimeline [data-life-event]").evaluateAll(buttons => buttons.map(button => button.dataset.lifeEvent));
    let timelineTitles = await page.locator("#personPageTimeline .timeline-title").allTextContents();
    assert.equal(timelineIds.filter(id => id.startsWith("detailed-event-")).length, 0, "un événement désactivé reste absent de la frise");
    assert.deepEqual(timelineTitles, ["Naissance", "Mariage", "Décès"], "jalons fondamentaux présents une seule fois");

    await page.evaluate(() => window.__personPageTest.seedDetailedLifeEvent());
    await page.locator("#personPageEditBtn").evaluate(button => button.click());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost [data-journey-edit^="event:"]').evaluate(button => button.click());
    await page.locator(".life-journey-switch").evaluate(button => button.click());
    assert.equal(await page.locator("#journeyEventShowInLifeTimeline").inputValue(), "true", "interrupteur activé");
    assert.equal(await page.locator(".life-journey-switch").getAttribute("aria-checked"), "true", "état activé annoncé");
    const toggleTypography = await page.evaluate(() => {
      const span = document.querySelector(".life-journey-visibility-toggle > span");
      const label = document.getElementById("journeyEventKind")?.closest("label");
      const style = element => {
        const computed = getComputedStyle(element);
        return { size: computed.fontSize, weight: computed.fontWeight, color: computed.color };
      };
      return { text: span?.textContent.trim(), span: span ? style(span) : null, label: label ? style(label) : null };
    });
    assert.equal(toggleTypography.text, "Afficher dans le parcours de vie", "libellé du switch inchangé");
    assert.ok(toggleTypography.span && toggleTypography.label, "libellé du switch et libellé de champ présents");
    assert.deepEqual(toggleTypography.span, toggleTypography.label, "typographie du switch alignée sur les libellés de champ");
    await page.fill("#journeyDateYear", "1908");
    await page.fill("#journeyPlace", "Palermo");
    await tap('#personJourneyEntryDialog [data-journey-save="event"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().lifeEvents[0]?.showInLifeTimeline === true);
    await tap("#savePersonBtn");
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    timelineIds = await page.locator("#personPageTimeline [data-life-event]").evaluateAll(buttons => buttons.map(button => button.dataset.lifeEvent));
    timelineTitles = await page.locator("#personPageTimeline .timeline-title").allTextContents();
    const detailedTimelineId = timelineIds.find(id => id.startsWith("detailed-event-"));
    assert.ok(detailedTimelineId, "le baptême opt-in apparaît dans le Parcours de vie");
    assert.deepEqual(timelineTitles, ["Naissance", "Mariage", "Baptême d’Ada", "Décès"], "événement inséré selon sa date entre les jalons connus");
    assert.equal(await page.locator(`#personPageTimeline [data-life-event="${detailedTimelineId}"] .timeline-date`).innerText(), "1908", "la frise reflète la date modifiée");
      assert.equal(await page.locator("#personPageTimeline .timeline-attestation-indicator").count(), 2,
        "les justificatifs actifs de naissance et de l’événement restent indiqués après les collectes");
      assert.deepEqual(await page.locator("#personPageTimeline .timeline-attestation-indicator").allInnerTexts(),
        ["1 justificatif", "2 justificatifs"],
        "les justificatifs actifs de naissance et les deux attestations historiques de l’événement sont comptés individuellement");
    const detailedTrigger = page.locator(`#personPageTimeline [data-life-event="${detailedTimelineId}"]`);
    const detailedButtonId = await detailedTrigger.getAttribute("id");
    const detailedEntryId = detailedTimelineId.replace("detailed-event-", "");

    const mobileTitleColors = await page.evaluate(() => {
      const title = document.querySelector("#personPageDetailedJourney .life-entry-title");
      const reference = document.querySelector("#personPageFamily .person-detail-relative-link");
      return {
        titleColor: title ? getComputedStyle(title).color : "absent",
        referenceColor: reference ? getComputedStyle(reference).color : "absent"
      };
    });
    assert.equal(mobileTitleColors.titleColor, "rgb(40, 75, 63)", "titre mobile en couleur de marque");
    assert.equal(mobileTitleColors.titleColor, mobileTitleColors.referenceColor, "titre mobile aligné sur les noms Parents");
    assert.equal(await detailedTrigger.locator(".timeline-icon use").getAttribute("href"), "#icon-church", "icône sémantique Baptême vers église");
    const detailedCard = page.locator(`#personPageDetailedJourney [data-journey-id="${detailedEntryId}"]`);

    // Mobile : accordéons intégrés, un seul ouvert, sans navigation parasite.
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await detailedTrigger.evaluate(button => button.click());
      await page.waitForFunction(() => {
        const open = document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open");
        return open.length === 1 && open[0].querySelector(".timeline-accordion-content");
      });
      const mobileDetailed = await page.evaluate(() => {
        const open = document.querySelector("#personPageTimeline .timeline-jalon.is-open");
        const content = open?.querySelector(".timeline-accordion-content");
        const button = open?.querySelector("[data-life-event]");
        const chevron = button?.querySelector(".timeline-event-chevron");
        const list = document.querySelector("#personPageTimeline .life-timeline-list");
        const triggerText = open?.querySelector(".timeline-content");
        const contentBox = content?.getBoundingClientRect();
        const facts = content ? [...content.querySelectorAll(".life-event-primary-facts .source-detail-fact")] : [];
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          editHidden: document.getElementById("personPageEditHost").hidden,
          dialogCount: document.querySelectorAll("#lifeEventDialog").length,
          targetCount: document.querySelectorAll(".life-entry-card.is-journey-event-target").length,
          expanded: button?.getAttribute("aria-expanded"),
          contentId: content?.id,
          labelledBy: content?.getAttribute("aria-labelledby"),
          attestations: content?.querySelectorAll(".life-attestation").length || 0,
           attestationKeys: [...(content?.querySelectorAll(".life-proof-access[data-view-legacy-attestation]") || [])]
             .map(link => link.dataset.viewLegacyAttestation.split(":").at(-1)),
           directDocumentLinks: content?.querySelectorAll("[data-view-document]").length || 0,
          chevronTransform: chevron ? getComputedStyle(chevron).transform : "",
          iconBg: (() => { const svg = button?.querySelector(".timeline-icon"); return svg ? getComputedStyle(svg).backgroundColor : "absent"; })(),
          iconColor: (() => { const svg = button?.querySelector(".timeline-icon"); return svg ? getComputedStyle(svg).color : "absent"; })(),
          iconWidth: (() => { const svg = button?.querySelector(".timeline-icon"); return svg ? Math.round(svg.getBoundingClientRect().width) : 0; })(),
          attestationHeading: content?.querySelector(".life-event-attestations h4")?.textContent || "",
          factLabels: facts.map(fact => fact.querySelector("strong")?.textContent || ""),
          factRows: new Set(facts.map(fact => Math.round(fact.getBoundingClientRect().top))).size,
          contentLeft: contentBox ? contentBox.left : null,
          contentPadding: content ? getComputedStyle(content).paddingTop : "",
          axisLeft: list ? list.getBoundingClientRect().left + 7 : null,
          textLeft: triggerText ? triggerText.getBoundingClientRect().left : null
        };
      });
      assert.equal(mobileDetailed.overflow, 0, `${width}px : aucun débordement horizontal`);
      assert.equal(mobileDetailed.editHidden, true, `${width}px : Modification non activée`);
      assert.equal(mobileDetailed.dialogCount, 0, `${width}px : aucun volet latéral`);
      assert.equal(mobileDetailed.targetCount, 0, `${width}px : aucune navigation vers le Parcours détaillé`);
      assert.equal(mobileDetailed.expanded, "true", `${width}px : accordéon ouvert annoncé`);
      assert.ok(mobileDetailed.contentId && mobileDetailed.labelledBy === detailedButtonId, `${width}px : contenu associé au déclencheur`);
       assert.equal(mobileDetailed.attestations, 2, `${width}px : les deux attestations historiques restent affichées après collecte`);
       assert.equal(mobileDetailed.attestationHeading, "Justificatifs", `${width}px : titre au pluriel pour les attestations historiques`);
        assert.equal(mobileDetailed.directDocumentLinks, 0, `${width}px : pas de bouton répété vers le document`);
        assert.deepEqual(mobileDetailed.attestationKeys, ["detailed-attestation-1", "detailed-attestation-2"],
          `${width}px : les deux justificatifs historiques restent consultables séparément`);
      assert.ok(mobileDetailed.chevronTransform.startsWith("matrix(-1"), `${width}px : chevron bas vers haut à l’ouverture`);
      assert.equal(mobileDetailed.iconBg, "rgba(0, 0, 0, 0)", `${width}px : icône sans carré plein`);
      assert.equal(mobileDetailed.iconColor, "rgb(70, 98, 122)", `${width}px : icône en bleu source`);
      assert.ok(mobileDetailed.iconWidth >= 16 && mobileDetailed.iconWidth <= 18, `${width}px : taille d’icône visible à 18 px (${mobileDetailed.iconWidth}px)`);
      assert.ok(!mobileDetailed.factLabels.includes("Date") && !mobileDetailed.factLabels.includes("Lieu"), `${width}px : date et lieu non répétés dans le panneau`);
      assert.ok(mobileDetailed.factRows <= 2, `${width}px : informations regroupées sans empilement ligne à ligne`);
      assert.ok(mobileDetailed.contentLeft > mobileDetailed.axisLeft, `${width}px : axe de la frise visible à gauche du contenu`);
      assert.ok(mobileDetailed.contentLeft < mobileDetailed.textLeft, `${width}px : contenu élargi sous le titre`);
       assert.equal(mobileDetailed.contentPadding, "12px", `${width}px : panneau historique avec son padding de contenu`);
      await detailedTrigger.evaluate(button => button.click());
      await page.waitForFunction(() => document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open").length === 0);
      const closedChevron = await detailedTrigger.evaluate(button => getComputedStyle(button.querySelector(".timeline-event-chevron")).transform);
      assert.ok(closedChevron.startsWith("matrix(1"), `${width}px : chevron fermé pointant vers le bas`);

      await page.locator('#personPageTimeline [data-life-event="birth"]').evaluate(button => button.click());
      await page.waitForFunction(() => document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open").length === 1);
      const mobileFundamental = await page.evaluate(() => ({
        openIsBirth: document.querySelector("#personPageTimeline .timeline-jalon.is-open [data-life-event]")?.dataset.lifeEvent === "birth",
        detailedOpen: document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open [data-journey-event-id]").length > 0,
        proofCount: document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open .timeline-accordion-content [data-view-proof]").length,
        text: document.querySelector("#personPageTimeline .timeline-jalon.is-open .timeline-accordion-content")?.innerText || "",
        nonProofText: (() => {
          const content = document.querySelector("#personPageTimeline .timeline-jalon.is-open .timeline-accordion-content")?.cloneNode(true);
          content?.querySelectorAll("[data-view-proof]").forEach(node => node.remove());
          return content?.innerText || "";
        })()
      }));
      assert.equal(mobileFundamental.openIsBirth, true, `${width}px : Naissance ouverte`);
      assert.equal(mobileFundamental.detailedOpen, false, `${width}px : seul un événement ouvert`);
      assert.doesNotMatch(mobileFundamental.nonProofText, /Naissance/, `${width}px : titre non répété dans le texte descriptif du panneau`);
      assert.ok(mobileFundamental.proofCount >= 1, `${width}px : justificatif exact consultable depuis l’événement (${mobileFundamental.text})`);
      assert.match(mobileFundamental.text, /Acte[\s\S]*1890/, `${width}px : accès au justificatif de Naissance — type du document puis valeur attestée, sans préfixe (R88-A)`);
      await page.locator('#personPageTimeline [data-life-event="birth"]').evaluate(button => button.click());
      await page.waitForFunction(() => document.querySelectorAll("#personPageTimeline .timeline-jalon.is-open").length === 0);
    }

    // Desktop : tous les événements ouvrent le panneau intégré, sans navigation.
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await detailedTrigger.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("personPageTimelineDetail").hidden, undefined, { timeout: 5000 });
    const desktopMetrics = await page.evaluate(id => {
      const panel = document.querySelector("#personPageTimelineDetail .person-page-timeline-detail-panel");
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        editHidden: document.getElementById("personPageEditHost").hidden,
        dialogCount: document.querySelectorAll("#lifeEventDialog").length,
        detailPanelHidden: document.getElementById("personPageTimelineDetail")?.hidden,
        targetCount: document.querySelectorAll(".life-entry-card.is-journey-event-target").length,
        panelTitle: panel?.querySelector(":scope > h4")?.textContent || "",
        panelBorder: panel ? getComputedStyle(panel).borderTopColor : "absent",
        attestations: document.querySelectorAll("#personPageTimelineDetail .life-attestation").length,
         attestationKeys: [...document.querySelectorAll("#personPageTimelineDetail .life-proof-access[data-view-legacy-attestation]")]
           .map(link => link.dataset.viewLegacyAttestation.split(":").at(-1)),
         directDocumentLinks: document.querySelectorAll("#personPageTimelineDetail [data-view-document]").length,
        primaryFactsDisplay: panel?.querySelector(".life-event-primary-facts") ? getComputedStyle(panel.querySelector(".life-event-primary-facts")).display : "absent",
        attestationHeading: panel?.querySelector(".life-event-attestations h4")?.textContent || "",
        expanded: document.querySelector(`#personPageTimeline [data-life-event="detailed-event-${id}"]`)?.getAttribute("aria-expanded"),
        icon: (() => {
          const svg = document.querySelector(`#personPageTimeline [data-life-event="detailed-event-${id}"] .timeline-desktop-icon`);
          if (!svg) return null;
          const style = getComputedStyle(svg);
          return { bg: style.backgroundColor, color: style.color, href: svg.querySelector("use")?.getAttribute("href"), width: Math.round(svg.getBoundingClientRect().width) };
        })()
      };
    }, detailedEntryId);
    assert.equal(desktopMetrics.overflow, 0, "1280px : aucun débordement horizontal");
    assert.equal(desktopMetrics.editHidden, true, "1280px : Modification non activée");
    assert.equal(desktopMetrics.dialogCount, 0, "1280px : aucun volet latéral");
    assert.equal(desktopMetrics.detailPanelHidden, false, "1280px : panneau intégré ouvert pour l’événement de vie");
    assert.equal(desktopMetrics.targetCount, 0, "1280px : aucune cible du Parcours détaillé");
    assert.equal(desktopMetrics.expanded, "true", "1280px : déclencheur annonçant le panneau");
    assert.equal(desktopMetrics.panelTitle, "Baptême d’Ada", "titre de l’événement dans le panneau");
    assert.equal(desktopMetrics.panelBorder, "rgb(70, 98, 122)", "bordure bleue #46627a pour un événement de vie");
     assert.equal(desktopMetrics.attestations, 2, "les attestations historiques restent affichées après collecte");
      assert.equal(desktopMetrics.directDocumentLinks, 0, "pas de bouton répété vers le document dans la frise");
      assert.deepEqual(desktopMetrics.attestationKeys, ["detailed-attestation-1", "detailed-attestation-2"],
        "les deux justificatifs historiques ont chacun leur accès depuis la frise");
    assert.equal(desktopMetrics.primaryFactsDisplay, "flex", "date et lieu sur une ligne souple");
     assert.equal(desktopMetrics.attestationHeading, "Justificatifs", "titre au pluriel pour les attestations historiques");
    assert.ok(desktopMetrics.icon, "1280px : icône de l’événement de vie présente");
    assert.equal(desktopMetrics.icon.bg, "rgba(0, 0, 0, 0)", "1280px : icône sans carré plein");
    assert.equal(desktopMetrics.icon.color, "rgb(70, 98, 122)", "1280px : icône en bleu source");
    assert.equal(desktopMetrics.icon.href, "#icon-church", "1280px : pictogramme église");
    assert.ok(desktopMetrics.icon.width >= 14 && desktopMetrics.icon.width <= 18, `1280px : taille d’icône visible (${desktopMetrics.icon.width}px)`);
    for (const [attestationId, documentId] of [["detailed-attestation-1", "person-page-document"], ["detailed-attestation-2", "person-page-pdf"]]) {
      await page.locator(`#personPageTimelineDetail [data-view-legacy-attestation$=":${attestationId}"]`).click();
      await page.locator("#proofDetailView").waitFor();
      assert.equal(await page.locator(`#proofPageContent [data-view-document="${documentId}"]`).count(), 1,
        "le détail conserve le document associé au justificatif exact");
      await page.locator("#proofPageBackBtn").click();
      await detailedTrigger.evaluate(button => button.click());
      await page.waitForFunction(() => !document.getElementById("personPageTimelineDetail").hidden);
    }
     assert.equal(await detailedCard.locator(".life-attestation").count(), 2, "les deux attestations historiques sont consultables dans la carte");
    const desktopTitleColors = await page.evaluate(id => {
      const title = document.querySelector(`#personPageDetailedJourney [data-journey-id="${id}"] .life-entry-title`);
      const reference = document.querySelector("#personPageFamily .person-detail-relative-link");
      return {
        titleColor: title ? getComputedStyle(title).color : "absent",
        referenceColor: reference ? getComputedStyle(reference).color : "absent"
      };
    }, detailedEntryId);
    assert.equal(desktopTitleColors.titleColor, "rgb(40, 75, 63)", "titre du panneau : couleur de marque");
    assert.equal(desktopTitleColors.titleColor, desktopTitleColors.referenceColor, "titre du panneau aligné sur les noms Parents");
    await page.setViewportSize({ width: 390, height: 844 });

    await page.locator("#personPageEditBtn").evaluate(button => button.click());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost [data-journey-edit^="event:"]').evaluate(button => {
      button.closest(".life-entry-card").scrollIntoView({ block: "start", behavior: "instant" });
    });
    /* Le défilement « instant » peut être appliqué après la mesure sur WebKit :
       on attend la position visée avant de mesurer (l'assertion reste inchangée). */
    await page.waitForFunction(() => {
      const card = document.querySelector('#personPageEditHost [data-journey-edit^="event:"]')?.closest(".life-entry-card");
      if (!card) return false;
      const offset = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--person-page-anchor-offset")) || 0;
      return card.getBoundingClientRect().top < offset;
    }, undefined, { timeout: 3000 }).catch(() => {});
    const beforeFormOpen = await page.evaluate(() => {
      const card = document.querySelector('#personPageEditHost [data-journey-edit^="event:"]').closest(".life-entry-card");
      const offset = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--person-page-anchor-offset")) || 0;
      return { cardTop: Math.round(card.getBoundingClientRect().top), offset: Math.round(offset) };
    });
    assert.ok(beforeFormOpen.cardTop < beforeFormOpen.offset, `début du formulaire sous l’en-tête fixe avant ouverture (${beforeFormOpen.cardTop}px / ${beforeFormOpen.offset}px)`);
    await page.locator('#personPageEditHost [data-journey-edit^="event:"]').evaluate(button => button.click());
    await page.waitForSelector("#personJourneyEntryDialog[open]");
    const formOpenState = await page.evaluate(() => {
      const dialog = document.getElementById("personJourneyEntryDialog");
      const rect = dialog.getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        viewportHeight: window.innerHeight,
        titleVisible: Boolean(document.getElementById("personJourneyEntryTitle")?.getClientRects().length),
        activeTag: document.activeElement?.tagName || ""
      };
    });
    assert.equal(formOpenState.titleVisible, true, "titre du formulaire visible sans défilement manuel");
    assert.ok(formOpenState.top >= 0 && formOpenState.bottom <= formOpenState.viewportHeight + 2, `modale entièrement visible sans défilement manuel (${formOpenState.top}px → ${formOpenState.bottom}px / ${formOpenState.viewportHeight}px)`);
    assert.ok(!["INPUT", "TEXTAREA", "SELECT"].includes(formOpenState.activeTag), "aucun clavier ouvert automatiquement");
    await page.locator(".life-journey-switch").evaluate(button => button.click());
    assert.equal(await page.locator("#journeyEventShowInLifeTimeline").inputValue(), "false", "retour à désactivé");
    assert.equal(await page.locator(".life-journey-switch").getAttribute("aria-checked"), "false", "état désactivé annoncé");
    await tap('#personJourneyEntryDialog [data-journey-save="event"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().lifeEvents[0]?.showInLifeTimeline === false);
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.lifeEvents.length, 1, "masquer de la frise ne supprime pas l'élément détaillé");
    assert.equal(journeyLists.lifeEvents[0].attestations.length, 2, "masquer de la frise conserve ses attestations");

    /* Arbitrage validé : une entrée de parcours portant des attestations n'est pas
       supprimée au prix d'une perte documentaire — protection identique aux
       scénarios résidence et profession de ce fichier. */
    const blockedDeleteIndex = webkitDialogs.length;
    const writesBeforeBlockedDelete = await page.evaluate(() => window.__personPageWebkitHarness.writeCount());
    await page.locator('#personPageEditHost [data-journey-delete^="event:"]').evaluate(button => button.click());
    await page.waitForFunction(() => document.getElementById("toastMessage")?.textContent.includes("Suppression bloquée"));
    assert.equal(webkitDialogs.length, blockedDeleteIndex, "aucune confirmation destructive ne s'ouvre pour une entrée porteuse d'attestations");
    assert.match(await page.locator("#toastMessage").innerText(), /contient des attestations qui ne peuvent pas encore être conservées séparément/, "le refus est expliqué à l'utilisateur");
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.lifeEvents.length, 1, "l'événement à attestations est conservé après le refus");
    assert.equal(journeyLists.lifeEvents[0].attestations.length, 2, "les deux attestations de l'événement sont conservées après le refus");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), writesBeforeBlockedDelete, "le refus n'émet aucune écriture");
    assert.equal(await page.locator('#personPageEditHost [data-journey-delete^="event:"]').count(), 1, "le bouton de suppression reste proposé après le refus");

    /* Opérations légitimes toujours disponibles : retrait individuel des
       attestations (avec sa propre confirmation), puis suppression de l'entrée
       une fois vidée de ses attestations. */
    for (let remaining = 2; remaining >= 1; remaining--) {
      const attestationDeleteIndex = webkitDialogs.length;
      await page.locator(`#personGenealogyEvidenceSection [data-journey-attestation-delete^="event:${detailedEntryId}:"]`).first().click();
      for (let attempt = 0; attempt < 60 && webkitDialogs.length === attestationDeleteIndex; attempt++) await page.waitForTimeout(50);
      assert.match(webkitDialogs[attestationDeleteIndex] || "", /Supprimer cette attestation.*document original restera disponible/,
        `confirmation explicite du retrait de l'attestation restante (${remaining})`);
      await page.waitForFunction(expected => window.__personPageWebkitHarness.journeyLists().lifeEvents[0]?.attestations.length === expected, remaining - 1);
    }
    journeyLists = await page.evaluate(() => window.__personPageWebkitHarness.journeyLists());
    assert.equal(journeyLists.lifeEvents[0].attestations.length, 0, "les attestations de l'événement restent retirables une à une");
    assert.equal(await page.evaluate(() => window.__personPageWebkitHarness.writeCount()), writesBeforeBlockedDelete, "les retraits d'attestations restent temporaires dans la session");

    const deleteEventIndex = webkitDialogs.length;
    await page.locator('#personPageEditHost [data-journey-delete^="event:"]').evaluate(button => button.click());
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().lifeEvents.length === 0);
    assert.match(webkitDialogs[deleteEventIndex] || "", /Supprimer cet événement/);
    await tap('#personPageEditHost [data-close="personDialog"]');
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator(`#personPageTimeline [data-life-event="detailed-event-${detailedEntryId}"]`).count(), 1,
      "Annuler rétablit l’événement initial dans la frise");
    assert.equal(await page.locator(`#personPageDetailedJourney [data-journey-id="${detailedEntryId}"] .life-attestation`).count(), 2,
      "Annuler rétablit les deux justificatifs initiaux");
    const webkitFamilyCounters = await page.evaluate(() => {
      const groups = [...document.querySelectorAll("#personPageFamily .relation-group")];
      const textOf = title => groups.find(group => group.querySelector("h4")?.textContent === title)?.innerText || "";
      return { partners: textOf("Partenaires et unions"), children: textOf("Enfants") };
    });
    assert.match(webkitFamilyCounters.children, /2 justificatifs/, "compteur de naissance de l’enfant visible en mobile");

    await page.evaluate(() => document.querySelector('[data-person-page-section="family"]').click());
    const webkitChildCard = page.locator('#personPageFamily [data-family-card="child:person-page-family"]');
    const webkitChildToggle = webkitChildCard.locator("[data-family-card-toggle]");
    assert.equal(await webkitChildToggle.getAttribute("aria-expanded"), "false", "carte enfant repliée par défaut en mobile");
    await webkitChildToggle.click();
    assert.equal(await webkitChildCard.locator(".family-card-panel").isVisible(), true, "panneau enfant déplié en mobile");
    await page.waitForFunction(() => {
      const svg = document.querySelector('#personPageFamily [data-family-card="child:person-page-family"] [data-family-card-toggle] svg');
      return svg && getComputedStyle(svg).transform.includes("-1");
    });
    const webkitFamilyOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(webkitFamilyOverflow <= 1, "aucun débordement familial en mobile");
    await webkitChildToggle.click();
    assert.equal(await webkitChildCard.locator(".family-card-panel").isHidden(), true, "panneau enfant refermé en mobile");
    const webkitMilitaryIcon = await page.evaluate(() => {
      const host = document.createElement("div");
      host.className = "person-page-timeline";
      const jalon = document.createElement("div");
      jalon.className = "timeline-jalon journey-event";
      host.appendChild(jalon);
      document.getElementById("personPageFamily").appendChild(host);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "ui-icon timeline-icon");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#icon-shield-military");
      svg.appendChild(use);
      jalon.appendChild(svg);
      const box = svg.getBoundingClientRect();
      const style = getComputedStyle(svg);
      const color = style.color;
      const bg = style.backgroundColor;
      svg.remove();
      host.remove();
      return { width: Math.round(box.width), color, bg };
    });
    assert.ok(webkitMilitaryIcon.width >= 16 && webkitMilitaryIcon.width <= 18, `bouclier à 18 px en mobile (${webkitMilitaryIcon.width}px)`);
    assert.equal(webkitMilitaryIcon.color, "rgb(70, 98, 122)", "bouclier bleu source en mobile");
    assert.equal(webkitMilitaryIcon.bg, "rgba(0, 0, 0, 0)", "bouclier sans fond en mobile");
    assert.equal(await page.locator('#personPageFamily [data-family-card="partner:person-page-family"] .relation-person-attestation-count').innerText(), "0 justificatif", "compteur zéro affiché sans document en mobile");

    await page.locator("#personPageEditBtn").evaluate(button => button.click());
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__personPageWebkitHarness.addLegacyEvent());
    await page.locator('#personPageDetailedJourney [data-journey-edit="event:webkit-legacy-event"]').evaluate(button => button.click());
    assert.equal(await page.locator("#journeyEventKind").inputValue(), "studies", "ancien type conservé à la réouverture");
    assert.equal(await page.locator('#journeyEventKind optgroup[label="Type historique"] option[value="studies"]').evaluate(option => option.selected), true, "ancien type proposé comme option historique sélectionnée");
    assert.equal(await page.locator('#personJourneyEntryDialog [data-journey-date-type="before"]').count(), 1, "critère historique Avant affiché pour cet enregistrement");
    assert.equal(await page.locator('#personJourneyEntryDialog [data-journey-date-type="before"]').evaluate(button => button.classList.contains("active")), true, "critère historique restauré");
    await tap('#personJourneyEntryDialog [data-journey-save="event"]');
    await page.waitForFunction(() => window.__personPageWebkitHarness.journeyLists().lifeEvents.some(event => event.id === "webkit-legacy-event" && event.kind === "studies" && event.dateInfo?.type === "before" && event.dateInfo?.value === "1912-05-01"));

  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});

/* ── GF08 : regroupement affirmation + justificatif sur liens explicites ─── */
test("GF08 : le regroupement s’appuie sur assertionId et ne perd aucune connaissance", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: { ok: true } }) });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      const source = await response.text();
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.__personPageTest === "object");
    await seedAfterAuthSettles(page);
    await page.waitForFunction(() => {
      const entry = document.querySelector('#directoryList [data-directory-person="person-page-a"]');
      return Boolean(entry) && entry.getBoundingClientRect().height > 0;
    });
    await page.locator('#directoryList [data-directory-person="person-page-a"]').click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden, { timeout: 10000 });
    const seeding = await page.evaluate(() => window.__personPageTest.seedGrouping());
    const debug = await page.evaluate(() => window.__personPageTest.debugGrouping());
    assert.deepEqual(seeding, { proofs: 2, assertions: 2, research: true },
      `état injecté avant la relecture (${JSON.stringify(seeding)}) — ${JSON.stringify(debug)}`);
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
    await page.waitForTimeout(300);
    const html = await page.locator("#personPageContent").evaluate(element => element.innerHTML);
    const text = await page.locator("#personPageContent").innerText();

    /* Le justificatif lié reste consultable : aucune connaissance perdue. */
    const research = text.split("Recherches")[1] || "section absente";
    assert.ok(text.includes("maçon"),
      `le justificatif couvrant reste listé dans Recherches — section : ${research.replace(/\s+/g, " ").slice(0, 500)}`);
    /* L'affirmation entièrement représentée par ce justificatif n'est pas
       présentée une seconde fois — seule la relation explicite a servi. */
    const muratoreAt = text.indexOf("muratore");
    assert.equal(muratoreAt, -1,
      `l’affirmation couverte n’est pas dupliquée — contexte : ${text.slice(Math.max(0, muratoreAt - 300), muratoreAt + 150).replace(/\s+/g, " ")}`);
    /* L'affirmation sans lien explicite reste affichée. */
    assert.ok(text.includes("cultivateur"), "l’affirmation sans justificatif couvrant reste visible");
    assert.ok(html.includes("gf08-proof-covering") || text.includes("Profession"),
      "les objets métier restent exposés par leurs relations");
    assert.deepEqual(errors, [], `erreurs de page : ${errors.join(" | ")}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
