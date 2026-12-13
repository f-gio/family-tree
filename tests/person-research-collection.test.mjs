import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

const captureDir = process.env.MISSION_001_SCREENSHOT_DIR
  || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001b-captures";
const hooks = `
window.__mission001 = {
  stageStates: [],
  collectionWrites: [],
  proofWrites: [],
  assertionWrites: [],
  proofRevisionWrites: [],
  documentWrites: [],
  documentChunkWrites: [],
  failNextRegistration: false,
  deliverAssertionSnapshots: false,
  collectedSeq: 0,
  registerCollection(state) {
    /* R107 (V82) : un échec simulé ne compte jamais comme écriture — le
       brouillon reste « Préparée dans le brouillon » et la fiche reste en
       modification, sans aucune réussite présentée. */
    if (this.failNextRegistration) {
      this.failNextRegistration = false;
      throw new Error("Échec d’enregistrement simulé par le harnais V82");
    }
    this.collectionWrites.push(structuredClone(state));
    const saved = structuredClone(state);
    for (const item of saved.items) if (item.selected && item.status !== "registered") item.status = "registered";
    /* R107 (V82) : en production, l'abonnement Firestore pousse l'en-tête puis
       la révision juste après l'écriture — le rappel est planifié après la
       tâche de sauvegarde (macrotâche), jamais pendant, pour reproduire le réel
       sans rechargement de page. Les identifiants sont séquencés sur l'ensemble
       des documents de la collecte, comme le fait le moteur. */
    const payloads = saved.items
      .filter(item => item.selected && item.assertion)
      .map(item => {
        this.collectedSeq += 1;
        return { assertion: structuredClone(item.assertion), id: "mission-collected-" + this.collectedSeq };
      });
    if (this.deliverAssertionSnapshots && payloads.length) {
      setTimeout(() => {
        payloads.forEach(payload => {
          const id = payload.id;
          const assertion = payload.assertion;
          const revisionId = id + "-revision-1";
          const head = {
            id, documentId: assertion.documentId, sourceId: assertion.sourceId || null,
            subjectPersonIds: [...(assertion.subjectPersonIds || [])].sort(),
            revisionId, version: 1, state: "active"
          };
          const revision = { id: revisionId, objectId: id, data: assertion };
          genealogyRecords.genealogyAssertions = [
            ...genealogyRecords.genealogyAssertions.filter(entry => entry.id !== id), head];
          genealogyRecords.genealogyAssertionRevisions = [
            ...genealogyRecords.genealogyAssertionRevisions.filter(entry => entry.id !== revisionId), revision];
          localStorage.setItem("mission001-saved-assertion", JSON.stringify({
            head,
            heads: structuredClone(genealogyRecords.genealogyAssertions),
            revisions: structuredClone(genealogyRecords.genealogyAssertionRevisions)
          }));
          refreshPersonPageAfterGenealogySnapshot("genealogyAssertions");
          refreshPersonPageAfterGenealogySnapshot("genealogyAssertionRevisions");
          renderGenealogyWorkspace();
        });
      }, 0);
    }
    return { state: saved, applied: saved.items.filter(item => item.selected).map(() => ({ status: "registered" })) };
  },
  reviseOfficial(payload) {
    if (payload.type === "proof" && payload.reason === "Valeur documentaire modifiée depuis la modale Attestation") {
      this.proofRevisionWrites.push(structuredClone(payload));
      const proof = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
      if (proof && payload.data) {
        const previous = structuredClone(proof.data);
        const head = { ...proof, data: { ...proof.data, ...structuredClone(payload.data) }, revisionId: payload.revisionId };
        const revisions = [...genealogyRecords.genealogyProofRevisions, {
          id: payload.revisionId, objectId: payload.id, data: previous
        }];
        localStorage.setItem("mission001-saved-proof", JSON.stringify({
          head: structuredClone(head), revisions
        }));
      }
      return { ok: true };
    }
    this.proofWrites.push(structuredClone(payload));
    const current = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
    if (current && payload.data) {
      current.data = { ...current.data, ...payload.data };
      localStorage.setItem("mission001-saved-proof", JSON.stringify({
        head: structuredClone(current),
        revisions: structuredClone(genealogyRecords.genealogyProofRevisions)
      }));
    }
  },
  seed() {
    people = [{ id: "mission-person", firstName: "Ada", lastName: "Rossi", gender: "F",
      birthDate: "1890", place: "Palermo", inTree: true,
      residences: [{ id: "mission-residence", place: "Palermo", dateInfo: { type: "year", year: 1910 },
        attestations: [{ id: "mission-residence-attestation", proofIds: ["mission-proof-residence"] }] }],
      lifeEvents: [{ id: "mission-military", kind: "military", dateInfo: { type: "year", year: 1914 },
        attestations: [{ id: "mission-military-attestation", proofIds: ["mission-proof-military"] }] }],
      updatedByName: "Compte de test" }];
    families = [];
    documents = [
      { id: "mission-doc-a", title: "Acte de naissance synthétique", type: "Acte", fileName: "acte-a.svg", mimeType: "image/svg+xml", personIds: ["mission-person"] },
      { id: "mission-doc-b", title: "Registre synthétique", type: "Registre", fileName: "acte-b.svg", mimeType: "image/svg+xml", personIds: ["mission-person"] },
      { id: "mission-short-no-type", title: "Titre court", type: "", personIds: ["mission-person"] },
      { id: "mission-short-type", title: "Acte court", type: "Acte paroissial", personIds: ["mission-person"] },
      { id: "mission-long-type", title: "Titre synthétique très long pour vérifier le retour à la ligne naturel dans une tuile de document sans troncature ni débordement horizontal", type: "Registre d’état civil et transcription d’archive", personIds: ["mission-person"] },
      { id: "mission-multiline-type", title: "Titre de document synthétique volontairement encore plus long pour occuper plusieurs lignes dans la colonne Documents et vérifier intégralement la hauteur de la tuile", type: "Copie certifiée conforme d’un registre paroissial ancien", personIds: ["mission-person"] },
      ...Array.from({ length: 28 }, (_, index) => ({
        id: "mission-scroll-" + (index + 1),
        title: "Document synthétique de défilement " + (index + 1),
        type: index % 2 ? "Photographie d’archive" : "",
        personIds: ["mission-person"]
      }))
    ];
    const r63PersonIds = localStorage.getItem("mission001-r63-document-person-ids");
    if (r63PersonIds) documents[0].personIds = JSON.parse(r63PersonIds);
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    genealogyRecords = {
      sourceDocuments: [{ id: "mission-source-a", data: {
        title: "Source synthétique", documentIds: ["mission-doc-a"]
      } }], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [
        { id: "mission-proof-a", data: {
          id: "mission-proof-a", factId: "fact~person~mission-person~birth.date", factType: "person.birth.date",
          personIds: ["mission-person"], documentId: "mission-doc-a", relation: "supports",
          technicalStatus: "active", sourceValue: "1890", interpretation: ""
        } },
        { id: "mission-proof-residence", data: {
          id: "mission-proof-residence", factType: "residence", documentId: "mission-doc-b",
          technicalStatus: "active", sourceValue: { value: "Palermo" }
        } },
        { id: "mission-proof-military", data: {
          id: "mission-proof-military", factType: "military", documentId: "mission-doc-b",
          technicalStatus: "active", sourceValue: { value: "Service militaire" }
        } }
      ],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: [{ id: "mission-assertion-a", documentId: "mission-doc-a", sourceId: "mission-source-a",
        subjectPersonIds: ["mission-person"], revisionId: "mission-assertion-revision-1", version: 1, state: "active" }],
      genealogyAssertionRevisions: [{ id: "mission-assertion-revision-1", data: {
        schemaVersion: 1, documentId: "mission-doc-a", sourceId: "mission-source-a", kind: "free-text", infoLabel: "Mention synthétique",
        literalValue: "Valeur d’origine", normalizedValue: "Valeur normalisée", translation: "Traduction d’origine",
        interpretation: "Interprétation d’origine", comments: "Commentaire d’origine",
        subjects: [{ personId: "mission-person", role: "subject", identification: "identified", label: "", identificationUncertainty: "certain" }],
        subjectPersonIds: ["mission-person"],
        references: [
          { documentId: "mission-doc-a", pageId: "12", passageId: "mission-passage-a", photographId: null, zone: null,
            transcriptionRevisionId: "mission-transcription-revision-a", citation: "Cote synthétique", referenceUncertainty: "certain" },
          { documentId: "mission-doc-a", pageId: "13", passageId: null, photographId: null, zone: null,
            transcriptionRevisionId: null, citation: "Seconde référence synthétique", referenceUncertainty: "certain" }
        ],
        eventDateInfo: null, referenceDateInfo: null, actDateInfo: null, collectionDateInfo: null, attestedPeriod: null,
        readingUncertainty: "certain", identificationUncertainty: "certain", interpretationUncertainty: "certain"
      } }],
      genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: []
    };
    const savedProof = localStorage.getItem("mission001-saved-proof");
    if (savedProof) {
      const saved = JSON.parse(savedProof);
      genealogyRecords.genealogyProofs = [saved.head];
      genealogyRecords.genealogyProofRevisions = saved.revisions;
    }
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set([
      "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
      "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
      "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions",
      "genealogyProposals", "genealogyEvents", "genealogyNotifications"
    ]);
    const savedDocument = localStorage.getItem("mission001-saved-document");
    if (savedDocument) documents.push(JSON.parse(savedDocument));
    const savedAssertion = localStorage.getItem("mission001-saved-assertion");
    if (savedAssertion) {
      const saved = JSON.parse(savedAssertion);
      /* R107 (V82) : l'enregistrement conserve l'ensemble des en-têtes (les
         informations déjà enregistrées restent présentes après actualisation) ;
         l'ancien format sans heads reste lu tel quel. */
      genealogyRecords.genealogyAssertions = saved.heads || [saved.head];
      genealogyRecords.genealogyAssertionRevisions = saved.revisions;
    }
    this.researchFixture = structuredClone({
      proofs: genealogyRecords.genealogyProofs,
      proofRevisions: genealogyRecords.genealogyProofRevisions,
      assertions: genealogyRecords.genealogyAssertions,
      assertionRevisions: genealogyRecords.genealogyAssertionRevisions
    });
    this.personFixture = structuredClone(people);
    currentUserProfile = { role: "admin", status: "approved", displayName: "Compte de test" };
    treeCatalogState = "ready";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    renderTree();
    setView("directory");
  },
  seedEmptyPersonResearch() {
    people = people.map(value => value.id === "mission-person"
      ? { ...value, residences: [], lifeEvents: [] }
      : value);
    genealogyRecords.genealogyProofs = [];
    genealogyRecords.genealogyProofRevisions = [];
    genealogyRecords.genealogyAssertions = [];
    genealogyRecords.genealogyAssertionRevisions = [];
    genealogyRecords.factConclusions = [];
    genealogyRecords.conclusionRevisions = [];
  },
  configureResearchCombination({ proofs, assertions }) {
    people = structuredClone(this.personFixture);
    if (!proofs) people = people.map(value => value.id === "mission-person"
      ? { ...value, residences: [], lifeEvents: [] }
      : value);
    genealogyRecords.genealogyProofs = proofs ? structuredClone(this.researchFixture.proofs) : [];
    genealogyRecords.genealogyProofRevisions = proofs ? structuredClone(this.researchFixture.proofRevisions) : [];
    genealogyRecords.genealogyAssertions = assertions ? structuredClone(this.researchFixture.assertions) : [];
    genealogyRecords.genealogyAssertionRevisions = assertions ? structuredClone(this.researchFixture.assertionRevisions) : [];
    genealogyRecords.factConclusions = [];
    genealogyRecords.conclusionRevisions = [];
    renderPersonPage(person("mission-person"), null, true);
  },
  context() {
    return {
      personId: activeCollectionContext?.personId || "",
      documentIds: [...journeyAttestationDraft.documentIds],
      comments: structuredClone(journeyAttestationDraft.contextualComments),
      subjects: collectedComposer?.subjects?.map(subject => subject.personId) || [],
      composer: collectedComposer && { kind: collectedComposer.kind, freeLabel: collectedComposer.freeLabel, literalValue: collectedComposer.literalValue, originDocumentId: collectedComposer.originDocumentId },
      valid: collectionComposerValid(),
      dirty: collectionComposerDirty(),
      collectionAction: journeyAttestationDraft.collectionAction,
      panel: journeyAttestationDraft.panel,
      composerFactId: journeyAttestationDraft.composerFactId,
      composerDocumentId: journeyAttestationDraft.composerDocumentId,
      composerSourceText: journeyAttestationDraft.composerSourceText,
      composerSourceDateInfo: structuredClone(journeyAttestationDraft.composerSourceDateInfo),
      documentIds: [...journeyAttestationDraft.documentIds],
      associationDrafts: journeyAttestationDraft.associations.map(item => ({
        key: item.key, documentId: item.documentId, factId: item.factId,
        sourceValue: structuredClone(item.sourceValue), relation: item.relation, existing: item.existing,
        pendingRevision: item.pendingRevision, proofId: item.proofId
      })),
      targets: journeyComposerTargets().map(item => ({ id: item.id, factId: item.factId, targetType: item.targetType })),
      pendingAssociationIds: personPageEditSession ? [...personPageEditSession.pendingAssociationIds] : [],
      stashed: [...journeyDraftAssociations.values()].map(state => state.associations.map(item => ({
        existing: item.existing, proofId: item.proofId, pendingRevision: item.pendingRevision, interpretation: item.interpretation
      }))),
      editor: journeyEditor && {
        personDraftMode: journeyEditor.personDraftMode,
        documentMode: journeyEditor.documentMode,
        contextualMode: journeyEditor.contextualMode,
        contextualFactId: journeyEditor.contextualFactId
      }
      ,step: journeyAttestationDraft.step
      ,stepDocIds: [...journeyAttestationDraft.documentIds]
      ,subject: journeyAttestationDraft.composerSubject
      ,stageStates: structuredClone(this.stageStates)
    };
  },
  seedUnrelatedCollectionDraft() {
    let state = createDocumentCollection({ documentId: "mission-doc-a", now: "2026-12-08T12:00:00.000Z" });
    state = addFreeItem(state, {
      label: "Brouillon d’une autre collecte", entry: { literalValue: "Brouillon d’une autre collecte" },
      selected: true, now: "2026-12-08T12:00:00.000Z"
    });
    writeCollectionDraft(window.localStorage, state.documentId, state.collectionId,
      buildCollectionDraftRecord(state, "2026-12-08T12:00:00.000Z"), auth.currentUser?.uid || null);
  },
  collectedValues() {
    return collectedAllItems().map(item => item.literalValue || item.entry?.literalValue || "");
  },
  documentCount() { return documents.length; }
  ,hasDocument(id) { return documents.some(item => item.id === id); }
  ,prepareR63DocumentProjection() {
    documents[0].personIds = [];
    localStorage.setItem("mission001-r63-document-person-ids", JSON.stringify([]));
    renderUnifiedDocumentDetails(documents[0]);
    return this.r63DocumentProjection();
  }
  ,r63DocumentProjection() {
    const section = [...document.querySelectorAll("#viewerDocumentDetailsContent .document-unified-section")]
      .find(value => value.querySelector("h4")?.textContent === "Personnes concernées");
    const proof = genealogyRecords.genealogyProofs.find(item => item.id === "mission-proof-a");
    return {
      people: [...(section?.querySelectorAll("[data-unified-person]") || [])].map(button => button.textContent.trim()),
      personIds: [...(documents.find(item => item.id === "mission-doc-a")?.personIds || [])],
      status: proof?.data?.technicalStatus,
      documentExists: documents.some(item => item.id === "mission-doc-a")
    };
  }
  ,renderR63DocumentDetails() {
    const item = documents.find(value => value.id === "mission-doc-a");
    renderUnifiedDocumentDetails(item);
    return this.r63DocumentProjection();
  }
  ,persistDraftDocument(id, payload) {
    this.documentWrites.push({
      id, title: payload.title, personIds: [...payload.personIds],
      externalUrl: payload.externalUrl, chunkCount: payload.chunkCount || 0
    });
    localStorage.setItem("mission001-saved-document", JSON.stringify({
      id, title: payload.title, type: payload.type, personIds: [...payload.personIds],
      externalUrl: payload.externalUrl
    }));
  }
  ,persistDraftDocumentChunks(id, version, file) {
    this.documentChunkWrites.push({ id, version, name: file.name, size: file.size, type: file.type });
    return 1;
  }
  ,pendingDocumentCount() { return personPageEditSession?.pendingDocuments?.size || 0; }
  ,debugDraftItems() {
    const items = [];
    for (const [docId, state] of activeDocumentCollectionStates) {
      for (const item of state.items) items.push({
        docId, id: item.id, selected: item.selected, status: item.status,
        subjects: (item.entry?.subjects || []).map(s => s.personId),
        assertion: item.assertion?.subjectPersonIds || null, label: item.label,
        registration: item.registration?.assertionId || item.registration?.ids?.assertionId || null
      });
    }
    return { items, documentIds: [...journeyAttestationDraft.documentIds], editing: personPageInlineEditing };
  }
  ,assertionDraft(id = "mission-assertion-a") {
    const operation = personPageEditSession?.assertionDrafts.get(id);
    return operation && structuredClone(operation);
  }
  ,assertionState() {
    const head = genealogyRecords.genealogyAssertions.find(item => item.id === "mission-assertion-a");
    return {
      head: structuredClone(head),
      headCount: genealogyRecords.genealogyAssertions.filter(item => item.id === "mission-assertion-a").length,
      revisions: genealogyRecords.genealogyAssertionRevisions
        .map(item => ({ id: item.id, data: structuredClone(item.data) }))
    };
  }
  ,proofState() {
    const head = genealogyRecords.genealogyProofs.find(item => item.id === "mission-proof-a");
    const savedProof = localStorage.getItem("mission001-saved-proof");
    const saved = savedProof ? JSON.parse(savedProof) : null;
    return {
      head: structuredClone(saved?.head || head),
      headCount: genealogyRecords.genealogyProofs.filter(item => item.id === "mission-proof-a").length,
      revisions: (saved?.revisions || genealogyRecords.genealogyProofRevisions).map(item => ({
        id: item.id, data: structuredClone(item.data)
      }))
    };
  }
  ,deliverProofSnapshot() {
    const saved = JSON.parse(localStorage.getItem("mission001-saved-proof"));
    genealogyRecords.genealogyProofs = [saved.head];
    genealogyRecords.genealogyProofRevisions = saved.revisions;
    refreshPersonPageAfterGenealogySnapshot("genealogyProofs");
  }
  ,reviseAssertion(operation) {
    this.assertionWrites.push(structuredClone(operation));
    const head = genealogyRecords.genealogyAssertions.find(item => item.id === operation.id);
    const previous = genealogyRecords.genealogyAssertionRevisions.find(item => item.id === head.revisionId);
    const revision = {
      id: operation.revisionId, objectId: operation.id,
      data: structuredClone(operation.data || previous?.data || {})
    };
    genealogyRecords.genealogyAssertionRevisions.push(revision);
    head.revisionId = operation.revisionId;
    head.version += 1;
    if (operation.action !== "revise") {
      head.state = "retracted";
      if (head.data) head.data = { ...head.data, state: "retracted" };
    } else {
      head.subjectPersonIds = [...(operation.data.subjectPersonIds || [])];
    }
    localStorage.setItem("mission001-saved-assertion", JSON.stringify({
      head, revisions: genealogyRecords.genealogyAssertionRevisions
    }));
    return { head, revision, previous };
  }
  ,applyPersonSessionCommand(operations) {
    return operations.map(operation => {
      const { head } = this.reviseAssertion(operation);
      return { id: operation.id, revisionId: operation.revisionId, action: operation.action, version: head.version };
    });
  }
  ,showResearchHome() { setView("genealogy"); }
  ,showDirectory() { setView("directory"); }
  /* R105 (V82) : types synthétiques représentatifs des types réellement
     reconnus par le catalogue de modèles — deux modèles « -act », un modèle
     « document » et un type sans modèle (collecte libre). */
  ,prepareCoveredDocumentTypes() {
    const byId = id => documents.find(entry => entry.id === id);
    byId("mission-doc-a").type = "Acte de naissance";
    byId("mission-short-type").type = "Acte de mariage";
    byId("mission-doc-b").type = "Registre matricule";
    byId("mission-short-no-type").type = "Lettre";
    return true;
  }
  /* R107/R108 (V82) : état des affirmations pour les contrôles de compte, de
     doublon, d'identifiants et de provenance. */
  ,collectedAssertionRecords() {
    return {
      heads: genealogyRecords.genealogyAssertions.map(head => head.id),
      revisions: genealogyRecords.genealogyAssertionRevisions.map(revision => revision.id),
      collected: genealogyRecords.genealogyAssertions
        .filter(head => head.id.indexOf("mission-collected-") === 0)
        .map(head => {
          const revision = genealogyRecords.genealogyAssertionRevisions.find(entry => entry.id === head.revisionId);
          const data = revision && revision.data ? revision.data : {};
          return {
            id: head.id, documentId: head.documentId, subjectPersonIds: head.subjectPersonIds,
            state: head.state, infoLabel: data.infoLabel || null, kind: data.kind || null,
            referenceDocumentId: data.references && data.references[0] ? data.references[0].documentId : null,
            literalValue: data.literalValue || null
          };
        })
    };
  }
  /* R105 (V82) : remet un état de collecte dans l'état « créé avant la
     résolution du type du document » (aucun modèle attaché). */
  ,staleCollectionState(id) {
    const state = activeDocumentCollectionStates.get(id);
    if (!state) return false;
    state.templateId = null;
    state.documentType = null;
    return true;
  }
  /* R107 (V82) : comparaison états de collecte / baseline de session. */
  ,collectionChangeState() {
    if (!personPageEditSession) return { session: false };
    const ids = new Set([...personPageEditSession.collectionBaseline.keys(), ...activeDocumentCollectionStates.keys()]);
    return {
      session: true,
      stateIds: [...activeDocumentCollectionStates.keys()],
      baselineIds: [...personPageEditSession.collectionBaseline.keys()],
      changed: [...ids].filter(id =>
        stablePersonSessionValue(activeDocumentCollectionStates.get(id)) !== stablePersonSessionValue(personPageEditSession.collectionBaseline.get(id))),
      items: [...activeDocumentCollectionStates.entries()].map(([id, state]) => ({
        id, count: (state.items || []).length, statuses: (state.items || []).map(item => item.status)
      }))
    };
  }
  /* R105/R108 (V82) : consultation d'une information depuis la fiche Document
     et depuis l'espace Recherches, sans navigation de test détournée. */
  ,showDocumentDetail(id) {
    const item = documents.find(entry => entry.id === id);
    if (!item) return false;
    setView("documentDetail");
    renderUnifiedDocumentDetails(item);
    return !document.getElementById("documentDetailView").hidden;
  }
  ,templateState() {
    return {
      templateId: collectedTemplateId(),
      templateKey: collectedComposer?.templateKey || "",
      kind: collectedComposer?.kind || "",
      freeLabel: collectedComposer?.freeLabel || ""
    };
  }
  ,openGeneralCollection() { openDocumentCollectionDialog(null, { research: true }); }
  ,seedOrphanAssertion() {
    const id = "mission-r85-unassigned-assertion";
    const saved = JSON.parse(localStorage.getItem("mission001-saved-assertion") || "null");
    if (saved?.head?.id === id) {
      genealogyRecords.genealogyAssertions.push(structuredClone(saved.head));
      genealogyRecords.genealogyAssertionRevisions.push(...saved.revisions
        .filter(value => value.objectId === id).map(value => structuredClone(value)));
      Object.assign(researchInformationFilters, { person: "", document: "", kind: "", attachment: "" });
      activeResearchTab = "withdrawn-informations";
      renderGenealogyWorkspace();
      return { id, restored: true };
    }
    const revisionId = id + "-revision-1";
    genealogyRecords.genealogyAssertions.push({
      id, documentId: "mission-doc-a", revisionId, version: 1, state: "active",
      subjectPersonIds: []
    });
    genealogyRecords.genealogyAssertionRevisions.push({
      id: revisionId, objectId: id, data: {
        schemaVersion: 1, documentId: "mission-doc-a", kind: "free-text",
        infoLabel: "Relevé sans personne", literalValue: "Mention anonyme synthétique",
        normalizedValue: "", subjectPersonIds: [], subjects: [],
        references: [{ documentId: "mission-doc-a", pageId: "27", citation: "Mention sans attribution" }]
      }
    });
    Object.assign(researchInformationFilters, { person: "", document: "", kind: "", attachment: "" });
    activeResearchTab = "informations";
    renderGenealogyWorkspace();
    return {
      general: $("genealogyResults").innerText,
      person: personDocumentaryBlockMarkup(people.find(value => value.id === "mission-person")),
      proofLinked: genealogyRecords.genealogyProofs.some(proof => genealogyRecordData(proof).assertionId === id),
      id
    };
  },
  orphanState(id) {
    const head = genealogyRecords.genealogyAssertions.find(value => value.id === id);
    const revision = genealogyRecords.genealogyAssertionRevisions.find(value => value.id === head?.revisionId)
      || genealogyRecords.genealogyAssertionRevisions.filter(value => value.objectId === id).at(-1);
    return {
      head: structuredClone(head), revision: structuredClone(revision),
      documentExists: documents.some(value => value.id === "mission-doc-a"),
      assertionCount: genealogyRecords.genealogyAssertions.filter(value => value.id === id).length
    };
  },
  orphanHistoricalList() {
    researchHistoricalAssertionId = "";
    Object.assign(researchInformationFilters, { person: "", document: "", kind: "", attachment: "" });
    activeResearchTab = "withdrawn-informations";
    renderGenealogyWorkspace();
    return $("genealogyResults").innerText;
  },
  assertionDraftFor(id) {
    const operation = personPageEditSession?.assertionDrafts.get(id);
    return operation ? structuredClone(operation) : null;
  },
  assertionFor(id) {
    const head = genealogyRecords.genealogyAssertions.find(value => value.id === id);
    const revision = genealogyRecords.genealogyAssertionRevisions.find(value => value.id === head?.revisionId);
    return { head: structuredClone(head), revision: structuredClone(revision), documentExists: documents.some(value => value.id === head?.documentId) };
  },
  currentAssertion(id) {
    const current = this.assertionFor(id);
    return { head: current.head, revision: current.revision };
  },
  seedAssertionCollectionCopies() {
    let state = createDocumentCollection({ documentId: "mission-doc-a", now: "2026-12-09T12:00:00.000Z" });
    state = addFreeItem(state, {
      label: "Copie préparée liée à la personne",
      entry: { literalValue: "Valeur révisée sans doublon", subjects: [{ personId: "mission-person" }] },
      selected: true, now: "2026-12-09T12:00:00.000Z"
    });
    state = addFreeItem(state, {
      label: "Autre information préparée",
      entry: { literalValue: "Autre information préparée" },
      selected: true, now: "2026-12-09T12:00:00.000Z"
    });
    state.items[0].registration = { assertionId: "mission-assertion-a" };
    state.items[0].assertion = { id: "mission-assertion-a", subjectPersonIds: ["mission-person"] };
    activeDocumentCollectionStates.set("mission-doc-a", state);
    persistCollectionDraft("mission-doc-a");
    return this.debugDraftItems();
  },
  seedR94Scenario({ withAssertion = false } = {}) {
    const target = people.find(record => record.id === "mission-person");
    target.residences = [];
    target.lifeEvents = [];
    genealogyRecords.genealogyProofs = [];
    genealogyRecords.genealogyProofRevisions = [];
    genealogyRecords.factConclusions = [];
    genealogyRecords.conclusionRevisions = [];
    genealogyRecords.genealogyFacts = [];
    genealogyRecords.genealogyFactRevisions = [];
    genealogyRecords.genealogyAssertions = withAssertion ? [{
      id: "mission-r94-last-assertion",
      documentId: "mission-doc-a",
      subjectPersonIds: ["mission-person"],
      revisionId: "mission-r94-last-revision",
      version: 1,
      state: "active"
    }] : [];
    genealogyRecords.genealogyAssertionRevisions = withAssertion ? [{
      id: "mission-r94-last-revision",
      objectId: "mission-r94-last-assertion",
      data: {
        kind: "free-text", infoLabel: "Lieu", literalValue: "Valeur synthétique R94",
        normalizedValue: "Valeur synthétique R94", documentId: "mission-doc-a",
        subjects: [{ personId: "mission-person", role: "subject" }],
        subjectPersonIds: ["mission-person"], references: [{ documentId: "mission-doc-a" }]
      }
    }] : [];
  },
  generalAssertionText() {
    Object.assign(researchInformationFilters, { person: "", document: "", kind: "", attachment: "" });
    activeResearchTab = "informations";
    renderGenealogyWorkspace();
    return $("genealogyResults").innerText;
  }
};
const originalRefreshSignupAvailability = refreshSignupAvailability;
refreshSignupAvailability = (...args) => { window.__authReadyForMission001 = true; return originalRefreshSignupAvailability(...args); };
persistAssertionRetraction = async operation => {
  const result = await window.__mission001.reviseAssertion(operation);
  if (operation.action === "revise") syncAssertionCollectionDrafts(operation);
  return result;
};
`;

async function mockPersonSessionCallable(route, page) {
  const body = route.request().postDataJSON();
  const request = body?.data || body;
  const payload = request?.payload || {};
  const assertionOperationsResult = request?.name === "person.edit-session" && payload.assertionOperations?.length
    ? await page.evaluate(operations => window.__mission001.applyPersonSessionCommand(operations), payload.assertionOperations)
    : [];
  return route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ result: {
      personId: payload.personId, eventId: payload.eventId, assertionOperationsResult
    } })
  });
}

async function openPerson(page) {
  await page.locator('#directoryList [data-directory-person="mission-person"]').click();
  await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
}

async function openCollection(page) {
  await page.locator("#genealogyProposeProofForPersonBtn").click();
  await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
}

async function selectDocument(page, id, label) {
  await page.locator("#journeyDocumentSearch").fill(label);
  await page.locator(`[data-journey-document-pick="${id}"]`).click();
}

async function addInformation(page, id, label, value) {
  await selectDocument(page, id, label);
  await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
  await page.locator('[data-collected-action="record"]').click();
  const subjectState = await page.evaluate(() => window.__mission001.context());
  if (subjectState.personId) {
    assert.deepEqual(subjectState.subjects, ["mission-person"],
      "R86 : le relevé depuis une fiche présélectionne la personne comme sujet");
    assert.equal(await page.locator('[data-collected-subject-selected] [data-collected-subject-pick="mission-person"]').getAttribute("aria-pressed"), "true",
      "R86 : la présélection utilise la carte sélectionnée existante");
  } else {
    assert.equal(await page.locator('[data-collected-subject-pick="mission-person"]').count(), 0,
      "aucune suggestion n’est affichée avant interaction");
    await page.locator("[data-collected-subject-search]").focus();
    assert.equal(await page.locator('[data-collected-subject-pick="mission-person"]').count(), 1,
      "les suggestions s’ouvrent au focus");
    await page.locator('[data-collected-subject-pick="mission-person"]').click();
  }
  await page.locator("[data-collected-kind-select]").selectOption("free-text");
  await page.locator("[data-collected-field='freeLabel']").fill(label);
  await page.locator("[data-collected-field='literalValue']").fill(value);
  const formState = await page.evaluate(() => window.__mission001.context());
  assert.equal(await page.locator("[data-collection-next]").isEnabled(), true, `composer invalide : ${JSON.stringify(formState)}`);
  await page.locator("[data-collection-next]").click();
}

async function expandAssertionCard(page) {
  const card = page.locator('#personPageEditHost [data-documentary-info-row]')
    .filter({ has: page.locator('[data-assertion-edit="mission-assertion-a"]') });
  if (await card.evaluate(node => node.tagName === "DETAILS" && !node.open)) {
    await card.locator(":scope > summary").click();
  }
}

test("Mission 001 — Recherches Personne : brouillon, annulations, accès et responsive", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const browserDialogs = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => {
    browserDialogs.push(dialog.message());
    await dialog.accept();
  });
  await mkdir(captureDir, { recursive: true });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return mockPersonSessionCallable(route, page);
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      const collectionSave = 'await documentCollectionStore.registerSelection(state, { reason: "Relevé documentaire d’une fiche" });';
      assert.ok(source.includes(collectionSave), "le point d’écriture documentaire est interceptable");
      source = source.replace(collectionSave, "await window.__mission001.registerCollection(state);");
      const proofRevision = "await genealogyStore.reviseOfficial({";
      assert.ok(source.includes(proofRevision), "le point d’écriture des relations est interceptable");
      source = source.split(proofRevision).join("await window.__mission001.reviseOfficial({");
      const proofActor = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(proofActor), "l’identité d’auteur des preuves préparées est contrôlée par le harnais");
      source = source.split(proofActor).join('const actorUid = "mission-001-admin";');
      const draftDocumentSave = 'await setDoc(doc(db, "documents", id), payload);';
      assert.ok(source.includes(draftDocumentSave), "le point d’écriture des documents différés est interceptable");
      source = source.replace(draftDocumentSave, "await window.__mission001.persistDraftDocument(id, payload);");
      const draftChunkSave = "chunkCount = await writeFileChunks(id, chunkVersion, pending.file);";
      assert.ok(source.includes(draftChunkSave), "le point de stockage des fichiers de document différés est interceptable");
      source = source.replace(draftChunkSave,
        "chunkCount = await window.__mission001.persistDraftDocumentChunks(id, chunkVersion, pending.file);");
      /* Le point d’appel est identifié par sa structure JS, pas par le nombre
         d’espaces d’indentation (la forme a changé sans changer le contrat). */
      const openProofDialog = /openDocumentCollectionDialog\(data\.documentId,\s*\{\s*personId,\s*purpose:\s*"proof",\s*personDraft:\s*true,\s*resumeDraft:\s*true\s*\}\);/;
      assert.match(source, openProofDialog, "l’ouverture du dialogue de révision reste interceptable quelle que soit l’indentation");
      source = source.replace(openProofDialog, match => `${match}\n  window.__mission001.stageStates.push({ phase: "dialog-open", documentIds: [...journeyAttestationDraft.documentIds] });`);
      const editProofAssociation = "editJourneyAssociation(match.key);";
      assert.ok(source.includes(editProofAssociation), "le préremplissage de l’association est observable dans le harnais");
      source = source.replace(editProofAssociation, `${editProofAssociation}\n  window.__mission001.stageStates.push({ phase: "association-edit", documentIds: [...journeyAttestationDraft.documentIds], composerFactId: journeyAttestationDraft.composerFactId });`);
      const selectedDocAssignment = "journeyAttestationDraft.documentIds = record ? [documentId] : [];";
      assert.ok(source.includes(selectedDocAssignment), "l’affectation des documents sélectionnés est observable");
      source = source.replace(selectedDocAssignment, `${selectedDocAssignment}\n  window.__mission001.stageStates.push({ phase: "document-assigned", documentId, recordFound: Boolean(record), documentIds: [...journeyAttestationDraft.documentIds] });`);
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.seed());
    await openPerson(page);
    await page.locator("#personPageResearch").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, "T01-consultation-desktop.png"), animations: "disabled" });

    assert.equal(await page.locator("#personPageResearch .person-detail-research-group > h4").first().innerText(), "Justificatifs",
      "R87 : la rubrique Justificatifs précède les cartes");
    assert.equal(await page.locator("#personPageResearch [data-person-documentary-block] > h4").innerText(), "Informations documentaires",
      "R87 : la rubrique Informations documentaires est conservée");
    /* R87/V80 : les deux titres de rubrique doivent rendre exactement les
       mêmes valeurs calculées en consultation. */
    const consultTitleStyles = await page.evaluate(() => {
      const pick = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const style = getComputedStyle(node);
        return {
          classes: node.className,
          fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
          lineHeight: style.lineHeight, color: style.color, textAlign: style.textAlign,
          marginBottom: style.marginBottom
        };
      };
      return {
        proofs: pick("#personPageResearch .person-detail-research-group > h4"),
        info: pick("#personPageResearch [data-person-documentary-block] > h4")
      };
    });
    assert.ok(consultTitleStyles.proofs && consultTitleStyles.info,
      "R87 : les deux titres de rubrique sont présents en consultation");
    const { classes: consultProofClasses, ...consultProofStyle } = consultTitleStyles.proofs;
    const { classes: consultInfoClasses, ...consultInfoStyle } = consultTitleStyles.info;
    assert.ok(consultProofClasses.includes("person-detail-research-group-title")
      && consultInfoClasses.includes("person-detail-research-group-title"),
    "R87 : les deux titres partagent la classe commune en consultation");
    assert.deepEqual(consultProofStyle, consultInfoStyle,
      "R87 : styles calculés identiques en consultation (famille, taille, graisse, couleur, ligne, marge, alignement)");
    const consultChevronAlignment = await page.evaluate(() => {
      const proof = document.querySelector("#personPageResearch [data-view-proof] .person-detail-research-chevron");
      const info = document.querySelector("#personPageResearch [data-documentary-info-row] .person-detail-research-chevron");
      if (!proof || !info) return null;
      const proofBox = proof.getBoundingClientRect();
      const infoBox = info.getBoundingClientRect();
      return { proof: (proofBox.left + proofBox.right) / 2, info: (infoBox.left + infoBox.right) / 2 };
    });
    assert.ok(consultChevronAlignment && Math.abs(consultChevronAlignment.proof - consultChevronAlignment.info) <= 1,
      `R87 : chevrons de consultation alignés (${JSON.stringify(consultChevronAlignment)})`);
    assert.equal(await page.locator("#personPageResearch [data-person-research-collect]").count(), 0, "T01 : pas d’ajout en consultation");
    assert.equal(await page.locator("#personPageResearch [data-view-proof]").count(), 3,
      "R53 : preuve récente et justificatifs historiques de résidence et service militaire consultables sans duplication");
    assert.equal(await page.locator('#personPageResearch [data-view-proof="mission-proof-residence"]').count(), 1,
      "R53 : le justificatif historique de résidence référencé dans son attestation est visible");
    assert.equal(await page.locator('#personPageResearch [data-view-proof="mission-proof-military"]').count(), 1,
      "R53 : le justificatif historique de service militaire référencé dans son attestation est visible");
    assert.equal(await page.locator("#personPageResearch button[data-edit-genealogy-proof]").count(), 0,
      "D20 : aucune action de modification ambiguë en mode Consultation");
    await page.locator('#personPageResearch [data-view-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.evaluate(() => window.__mission001.seedUnrelatedCollectionDraft());
    await openCollection(page);
    await selectDocument(page, "mission-doc-a", "Acte de naissance synthétique");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-action="record"]').click();
    assert.deepEqual((await page.evaluate(() => window.__mission001.context())).subjects, ["mission-person"],
      "R86 : un nouveau Relever depuis Personne présélectionne son sujet");
    const contextualSubject = page.locator('[data-collected-subject-selected] [data-collected-subject-pick="mission-person"]');
    assert.equal(await contextualSubject.getAttribute("aria-pressed"), "true",
      "R86 : le sujet est rendu sélectionné avec la carte existante");
    await contextualSubject.click();
    assert.deepEqual((await page.evaluate(() => window.__mission001.context())).subjects, [],
      "R86 : l’utilisateur peut désélectionner la personne présélectionnée");
    await page.locator("[data-collected-subject-search]").focus();
    await page.locator('[data-collected-subject-results] [data-collected-subject-pick="mission-person"]').click();
    assert.deepEqual((await page.evaluate(() => window.__mission001.context())).subjects, ["mission-person"],
      "R86 : la personne peut ensuite être sélectionnée explicitement");
    assert.deepEqual(await page.evaluate(() => window.__mission001.collectedValues()), [],
      "R85 : une nouvelle collecte ne réinjecte pas un relevé préparé dans un brouillon local d’une autre collecte");
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#birthAttestationControl [data-journey-attestation-add]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Ajouter un justificatif de naissance",
      "B03/UX01 : le parcours de référence affiche le fait concerné dans le titre");
    const contextualCaseA = await page.evaluate(() => window.__mission001.context());
    assert.equal(contextualCaseA.editor.contextualMode, true, "D08 : le parcours est bien le cas A contextuel");
    assert.equal(contextualCaseA.subject, "person:mission-person", "D08 : la personne du fait reste présélectionnée");
    assert.equal(contextualCaseA.editor.contextualFactId, "fact~person~mission-person~birth.date",
      "D08 : le fait de naissance reste précisément ciblé");
    assert.equal(await page.locator("#journeyAssociationRelation").inputValue(), "supports",
      "R55 : l’ajout contextuel sélectionne Confirme");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), true,
      "R55 : Confirme reste visible mais non modifiable dans le parcours contextuel");
    assert.equal(await page.locator("#journeyDateYear").inputValue(), "1890",
      "R52 : la date officielle est copiée en conservant sa précision Année");
    assert.equal(await page.locator("#journeyAttestedPlace").inputValue(), "Palermo",
      "R52 : le lieu officiel disponible est prérempli comme valeur attestée modifiable");
    await page.locator('#journeyQuickDocumentList [data-journey-document-pick="mission-doc-a"]').click();
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() => !document.querySelector("#personAttestationDialog #collectionInformations").hidden);
    await page.setViewportSize({ width: 1440, height: 900 });
    const spacingDesktop = await page.evaluate(() => {
      const dialog = document.querySelector("#personAttestationDialog");
      const heading = dialog?.querySelector("#collectedSectionTitle")?.closest(".collected-step-heading");
      const panel = dialog?.querySelector("#collectionInformations .attestation-contextual-content");
      const firstLabel = dialog?.querySelector("#journeyDateYear")?.closest("label");
      const innerPanel = panel?.querySelector("#journeyInfoPanel");
      if (!heading || !panel || !firstLabel || !innerPanel) return null;
      const headingBox = heading.getBoundingClientRect();
      const panelBox = panel.getBoundingClientRect();
      const labelBox = firstLabel.getBoundingClientRect();
      const innerPanelBox = innerPanel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      return {
        headingToPanel: panelBox.top - headingBox.bottom,
        panelToContent: innerPanelBox.top - panelBox.top - parseFloat(style.borderTopWidth),
        labelAfterDateControls: labelBox.top - innerPanelBox.top,
        innerPanelMarginTop: getComputedStyle(innerPanel).marginTop,
        paddingTop: style.paddingTop,
      };
    });
    assert.equal(spacingDesktop.headingToPanel, 16, `R51 : écart réellement rendu titre-conteneur (${JSON.stringify(spacingDesktop)})`);
    assert.equal(spacingDesktop.panelToContent, 16, `R51 : contenu du formulaire à 16 px du conteneur (${JSON.stringify(spacingDesktop)})`);
    assert.equal(spacingDesktop.innerPanelMarginTop, "0px", "R51 : aucune marge historique ne s’ajoute à l’intérieur du formulaire");
    assert.equal(spacingDesktop.paddingTop, "16px", "R51 : marge intérieure desktop de 16 px");
    await page.setViewportSize({ width: 768, height: 1024 });
    const spacingTablet = await page.evaluate(() => {
      const dialog = document.querySelector("#personAttestationDialog");
      const heading = dialog?.querySelector("#collectedSectionTitle")?.closest(".collected-step-heading");
      const panel = dialog?.querySelector("#collectionInformations .attestation-contextual-content");
      const innerPanel = panel?.querySelector("#journeyInfoPanel");
      const label = dialog?.querySelector("#journeyDateYear")?.closest("label");
      return { heading: heading?.getBoundingClientRect(), panel: panel?.getBoundingClientRect(),
        innerPanel: innerPanel?.getBoundingClientRect(),
        label: label?.getBoundingClientRect(), padding: panel && getComputedStyle(panel).paddingTop,
        borderTop: panel && parseFloat(getComputedStyle(panel).borderTopWidth) };
    });
    assert.equal(spacingTablet.panel.top - spacingTablet.heading.bottom, 16, "R51 : écart tablette réellement rendu de 16 px");
    assert.equal(spacingTablet.innerPanel.top - spacingTablet.panel.top - spacingTablet.borderTop, 16, "R51 : contenu du formulaire à 16 px du conteneur tablette");
    assert.equal(spacingTablet.padding, "16px", "R51 : marge intérieure tablette de 16 px");
    await page.setViewportSize({ width: 375, height: 812 });
    const spacingMobile = await page.locator("#personAttestationDialog #collectionInformations .attestation-contextual-content")
      .evaluate(panel => ({ padding: getComputedStyle(panel).paddingTop, border: getComputedStyle(panel).borderTopWidth }));
    assert.equal(spacingMobile.padding, "0px", "R51 : la présentation mobile V69 ne réintroduit pas de padding de conteneur");
    assert.equal(spacingMobile.border, "0px", "R51 : la présentation mobile V69 ne réintroduit pas de conteneur intermédiaire");
    await page.setViewportSize({ width: 1280, height: 900 });
    const clearLabels = await page.locator("#journeyInfoPanel .attestation-field-clear:visible")
      .evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label")));
    assert.ok(clearLabels.includes("Effacer l’année attestée") && clearLabels.includes("Effacer le lieu attesté"),
      `R52 : les croix ont un nom accessible explicite (${JSON.stringify(clearLabels)})`);
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 812 });
      const responsiveClear = await page.locator("#journeyInfoPanel .attestation-field-clear:visible")
        .evaluateAll(buttons => buttons.map(button => {
          const rect = button.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        }));
      const horizontalOverflow = await page.locator("#personAttestationDialog .person-attestation-modal-body")
        .evaluate(body => body.scrollWidth - body.clientWidth);
      assert.equal(responsiveClear.length, 2, `R52 : date et lieu ont une croix visible à ${width}px`);
      assert.ok(responsiveClear.every(rect => rect.width >= 44 && rect.height >= 44),
        `R52 : cibles tactiles ≥44 px à ${width}px (${JSON.stringify(responsiveClear)})`);
      assert.equal(horizontalOverflow, 0, `R52 : aucun débordement horizontal du formulaire à ${width}px`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const dateClear = page.locator('#journeyInfoPanel [data-clear-attested-value="date"]:visible');
    await dateClear.focus();
    await page.keyboard.press("Enter");
    await page.locator('#journeyInfoPanel [data-clear-attested-value="place"]').click();
    await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    assert.equal(await page.locator("#journeyDateYear").inputValue(), "",
      "R52 : une date effacée n’est pas réinjectée après le rendu du panneau");
    assert.equal(await page.locator("#journeyAttestedPlace").inputValue(), "",
      "R52 : un lieu effacé n’est pas réinjecté après le rendu du panneau");
    await page.locator('#journeyInfoPanel [data-journey-date-type="year"]').click();
    await page.locator("#journeyInfoPanel #journeyDateYear").fill("1890");
    await page.locator("#journeyInfoPanel #journeyAttestedPlace").fill("Palermo");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    const stagedContextualProofs = await page.evaluate(() => window.__mission001.context().associationDrafts);
    assert.ok(stagedContextualProofs.some(proof => proof.factId === "fact~person~mission-person~birth.date"
      && proof.relation === "supports"),
    "R55 : Confirme est conservé comme relation supports dans le justificatif préparé malgré le contrôle désactivé");
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length), 0,
      "R54/R55 : l’ajout contextuel reste dans le brouillon Personne, sans écriture prématurée");
    await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
    await page.addStyleTag({ content: `
      #personAttestationDialog .attestation-pick-row {
        height: var(--control-touch) !important;
        max-height: var(--control-touch) !important;
        overflow: hidden !important;
      }
    ` });
    const simulatedRegression = await page.locator('#journeyQuickDocumentList [data-journey-document-pick="mission-long-type"]')
      .evaluate(row => {
        const rowBox = row.getBoundingClientRect();
        const subtitleBox = row.querySelector(".attestation-document-type").getBoundingClientRect();
        return { rowBottom: rowBox.bottom, subtitleBottom: subtitleBox.bottom };
      });
    assert.ok(simulatedRegression.subtitleBottom > simulatedRegression.rowBottom,
      `B21 : le défaut de hauteur fixe est reproduit avant correction ${JSON.stringify(simulatedRegression)}`);
    await page.screenshot({ path: join(captureDir, "B21-ajouter-justificatif-avant-defaut-simule.png"), animations: "disabled" });
    await page.evaluate(() => document.querySelectorAll("style").forEach(style => {
      if (style.textContent.includes("height: var(--control-touch) !important")) style.remove();
    }));
    await page.screenshot({ path: join(captureDir, "B21-ajouter-justificatif-apres-correction.png"), animations: "disabled" });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B21-ajouter-justificatif-mobile.png"), animations: "disabled" });
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B21-ajouter-justificatif-tablette.png"), animations: "disabled" });
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.setViewportSize({ width: 1280, height: 900 });
    const proofEditButton = page.locator('#personPageEditHost button[data-edit-genealogy-proof="mission-proof-a"]');
    assert.equal(await proofEditButton.count(), 1, "R03 : le crayon est un véritable bouton distinct de la tuile");
    await proofEditButton.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, "D-R03-justificatif-crayon-avant-clic.png"), animations: "disabled" });
    await proofEditButton.click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Modifier un justificatif de naissance",
      "R03/UX01 : le véritable crayon Recherches ouvre directement la modale contextualisée de modification");
    assert.equal(await page.locator("#genealogyContributionDialog").evaluate(dialog => dialog.open), false,
      "R03 : le formulaire officiel historique n’est pas ouvert depuis le crayon Personne");
    assert.equal((await page.evaluate(() => window.__mission001.context())).subject, "person:mission-person",
      "R03 : la personne existante est présélectionnée");
    assert.match(await page.locator("#personAttestationDialogContext").innerText(), /Ada.*Acte de naissance synthétique/,
      "R03/UX02 : la personne et le document existant sont annoncés dans le sous-titre");
    assert.equal(await page.locator("#contextualJustificationPrompt").count(), 0,
      "R41 : le texte explicatif redondant est absent de la modification directe");
    const proofEditStateBefore = await page.evaluate(() => window.__mission001.context());
    assert.deepEqual(proofEditStateBefore.documentIds, ["mission-doc-a"], "F01 : le document existant reste sélectionné dans le brouillon");
    assert.deepEqual(proofEditStateBefore.composerSourceDateInfo, { type: "year", year: 1890 },
      "F01 : une date legacy en année reste préremplie avec sa précision, sans fabriquer de jour");
    assert.equal(proofEditStateBefore.valid, true, `F01 : le formulaire prérempli est valide : ${JSON.stringify(proofEditStateBefore)}`);
    await page.screenshot({ path: join(captureDir, "D-R03-veritable-crayon-desktop.png"), animations: "disabled" });
    await page.locator("#journeyDateYear").fill("0");
    const invalidProofEdit = await page.evaluate(() => window.__mission001.context());
    assert.equal(invalidProofEdit.valid, false, "F02/F03 : une année invalide n'est pas acceptée par contournement de validation");
    assert.equal(await page.locator("#personAttestationDialog [data-collection-next]").isEnabled(), false,
      "F02/F03 : Mettre à jour reste désactivé tant que la valeur est invalide");
    await page.locator("#journeyDateYear").fill("1891");
    const proofEditStateChanged = await page.evaluate(() => window.__mission001.context());
    assert.deepEqual(proofEditStateChanged.composerSourceDateInfo, { type: "year", year: 1891 },
      "F02 : la saisie DOM est synchronisée dans l’état du composeur");
    assert.equal(proofEditStateChanged.valid, true, `F02 : la nouvelle valeur reste valide : ${JSON.stringify(proofEditStateChanged)}`);
    assert.equal(await page.locator("#personAttestationDialog [data-collection-next]").innerText(), "Mettre à jour",
      "F03 : l’action correspond à la modification existante");
    assert.equal(await page.locator("#personAttestationDialog [data-collection-next]").isEnabled(), true,
      "F03 : Mettre à jour est activé pour une valeur valide");
    await page.screenshot({ path: join(captureDir, "F02-valeur-modifiee-bouton-actif.png"), animations: "disabled" });
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personGenealogyEvidenceList .person-detail-research-card--proof").getByText("1891", { exact: false }).waitFor({ state: "visible" });
    assert.match(await page.locator("#personGenealogyEvidenceList").innerText(), /1891/,
      "V62-S1 : la tuile Recherches montre la valeur mise à jour immédiatement");
    const proofDraftAfterUpdate = await page.evaluate(() => window.__mission001.context());
    assert.equal(proofDraftAfterUpdate.associationDrafts.length, 1, "F04 : la modification met à jour l’association existante, sans doublon");
    assert.deepEqual(proofDraftAfterUpdate.associationDrafts[0].sourceValue, {
      value: "1891", dateInfo: { type: "year", year: 1891 }
    },
      "F04 : la valeur modifiée est préparée dans le brouillon Personne");
    assert.equal(proofDraftAfterUpdate.associationDrafts[0].pendingRevision, true,
      "F04 : une révision est en attente dans le brouillon, pas encore écrite");
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 0,
      "F04 : Mettre à jour ne crée pas immédiatement de révision officielle");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const proofDraftAfterCancel = await page.evaluate(() => window.__mission001.context());
    assert.equal(proofDraftAfterCancel.associationDrafts.some(item => item.pendingRevision), false,
      "F05 : annuler la modale retire toute révision en attente");
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 0,
      "F05 : annuler la modale ne produit aucune écriture définitive");
    assert.match(await page.locator("#personGenealogyEvidenceList").innerText(), /1890/,
      "V62-S4 : annuler conserve la valeur officielle précédente à l’écran");

    await page.locator('#personPageEditHost button[data-edit-genealogy-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#journeyExistingProofGroups [data-journey-association-edit]").count(), 0,
      "R73 : la ligne du justificatif déjà ouvert n’expose pas un crayon redondant ou sans effet");
    await page.locator("#journeyDateYear").fill("1892");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    assert.equal(await page.locator("#personAttestationDialog [data-journey-attestation-save]").isEnabled(), true,
      `F06 : la révision préparée doit pouvoir être transférée au brouillon Personne : ${JSON.stringify(await page.evaluate(() => window.__mission001.context()))}`);
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 0,
      "F06 : annuler la fiche Personne abandonne la révision de justificatif préparée");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost button[data-edit-genealogy-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await page.locator("#journeyDateYear").fill("1893");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 0,
      "F07 : aucune écriture officielle avant l’enregistrement de la fiche Personne");
    const personPageUrlBeforeSave = page.url();
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.proofRevisionWrites.length === 1);
    await page.evaluate(() => window.__mission001.deliverProofSnapshot());
    await page.locator("#personPageResearch").getByText("1893", { exact: false }).waitFor({ state: "visible" });
    assert.match(await page.locator("#personPageResearch").innerText(), /1893/,
      "V62-S2 : Enregistrer actualise la fiche après la synchronisation, sans rechargement manuel");
    assert.equal(page.url(), personPageUrlBeforeSave, "V62-S2 : l’adresse reste stable, la page n’a pas été rechargée");
    const savedProofState = await page.evaluate(() => window.__mission001.proofState());
    assert.equal(savedProofState.head.id, "mission-proof-a", "F08 : l’identifiant du justificatif existant est conservé");
    assert.equal(savedProofState.headCount, 1, "F08 : aucun doublon de justificatif n’est créé");
    assert.equal(savedProofState.head.data.sourceValue.dateInfo.year, 1893, "F07 : la nouvelle année structurée est enregistrée");
    assert.equal(savedProofState.revisions.length, 1, "F08 : une révision historique est conservée");
    assert.equal(savedProofState.revisions[0].data.sourceValue, "1890", "F08 : la valeur antérieure reste dans l’historique");
    await page.goto(server.baseURL, { waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.seed());
    assert.equal((await page.evaluate(() => window.__mission001.proofState())).head.data.sourceValue.dateInfo.year, 1893,
      "F07 : le rechargement relit la nouvelle année persistée dans le stockage synthétique");
    await page.waitForSelector('#directoryList [data-directory-person="mission-person"]');
    await openPerson(page);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost button[data-edit-genealogy-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.deepEqual((await page.evaluate(() => window.__mission001.context())).composerSourceDateInfo,
      { type: "year", year: 1893 }, "F07 : après rechargement, la nouvelle année est relue depuis le justificatif");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.evaluate(() => { window.__mission001.proofRevisionWrites.length = 0; });

    await page.locator("#genealogyProposeProofForPersonBtn").click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await selectDocument(page, "mission-doc-a", "Acte de naissance synthétique");
    assert.deepEqual(await page.evaluate(() => window.__mission001.collectedValues()), [],
      "R85 : Recherches général n’hérite pas du brouillon local préparé dans une autre collecte");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-action="justify"]').click();
    assert.equal(await page.locator("#journeyAssociationSubjectSearch").inputValue(), "",
      "D01 : Justifier depuis Recherches ouvre un champ personne vide");
    assert.equal((await page.evaluate(() => window.__mission001.context())).subject, "",
      "D02 : aucune personne n’est présélectionnée dans le modèle");
    await page.locator("#journeyAssociationSubjectSearch").click();
    const firstSuggestion = page.locator("#journeySubjectResults [data-journey-subject-pick]").first();
    await page.screenshot({ path: join(captureDir, "D-R01-suggestions-desktop.png"), animations: "disabled" });
    assert.match(await firstSuggestion.innerText(), /Ada Rossi/, "D04 : la personne actuelle est proposée en premier");
    assert.equal(await firstSuggestion.getAttribute("aria-selected"), "false",
      "D02/D03 : la suggestion est visible mais non sélectionnée");
    await firstSuggestion.click();
    await page.locator("#journeyAssociationType").selectOption("birth");
    await page.locator("#journeyAssociationFact").selectOption("fact~person~mission-person~birth.date");
    assert.equal(await page.locator("#journeyAssociationRelation").isDisabled(), false,
      "R55 : la qualification reste active depuis Recherches");
    assert.equal(await page.locator("#journeyDateYear").inputValue(), "1890",
      "R52 : le fait sélectionné depuis Recherches préremplit sa date officielle");
    assert.equal(await page.locator("#journeyAttestedPlace").inputValue(), "Palermo",
      "R52 : le fait sélectionné depuis Recherches préremplit son lieu disponible");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const assertionEdit = page.locator('#personPageEditHost [data-assertion-edit="mission-assertion-a"]');
    assert.equal(await page.locator('#personPageEditHost button[data-assertion-edit="mission-assertion-a"]').count(), 1,
      "D11 : l’édition de l’information est déclenchée par son véritable bouton crayon");
    await expandAssertionCard(page);
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('#personPageEditHost [data-documentary-info-row] .person-detail-research-chevron').count(), 0,
        `R87 : aucune flèche sur l’information enregistrée en modification à ${width}px`);
      const r91Trash = await page.locator('#personPageEditHost [data-assertion-retract="mission-assertion-a"]').evaluate(button => {
        const style = getComputedStyle(button);
        const box = button.getBoundingClientRect();
        return { border: style.borderTopStyle, width: box.width, height: box.height };
      });
      assert.equal(r91Trash.border, "none", `R91 : la corbeille enregistrée n’a pas de contour à ${width}px`);
      assert.ok(r91Trash.width >= 44 && r91Trash.height >= 44,
        `R91 : la cible tactile reste ≥ 44×44 px à ${width}px (${JSON.stringify(r91Trash)})`);
      const alignedActions = await page.evaluate(() => {
        const proof = document.querySelector('#personPageEditHost [data-remove-person-proof]');
        const info = document.querySelector('#personPageEditHost [data-assertion-delete="mission-assertion-a"]');
        if (!proof || !info) return null;
        const proofBox = proof.getBoundingClientRect();
        const infoBox = info.getBoundingClientRect();
        const proofCard = proof.closest(".person-detail-research-card").getBoundingClientRect();
        const infoCard = info.closest(".person-detail-research-card").getBoundingClientRect();
        return { proof: proofCard.right - proofBox.right, info: infoCard.right - infoBox.right };
      });
      assert.ok(alignedActions && Math.abs(alignedActions.proof - alignedActions.info) <= 2,
        `R87 : colonnes des corbeilles de justificatif et d’information alignées à ${width}px (${JSON.stringify(alignedActions)})`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await assertionEdit.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, "D-R03-information-crayon-avant-clic.png"), animations: "disabled" });
    await assertionEdit.click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Modifier l’information",
      "B09 : le crayon ouvre la modale commune, pas l’ancien éditeur");
    assert.equal(await page.locator("dialog.assertion-editor").count(), 0, "B09 : l’ancienne modale n’est pas ouverte");
    await page.screenshot({ path: join(captureDir, "D-R03-information-modale-apres-clic.png"), animations: "disabled" });
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 1,
      "B10/B11 : le document existant est sélectionné dans la modale commune");
    assert.equal(await page.locator('[data-collected-field="literalValue"]').inputValue(), "Valeur d’origine",
      "B10 : mention préremplie");
    assert.equal(await page.locator('[data-collected-field="normalizedValue"]').inputValue(), "Valeur normalisée",
      "B10 : valeur normalisée préremplie");
    assert.equal(await page.locator('[data-collected-field="comments"]').inputValue(), "Commentaire d’origine",
      "B10 : commentaire prérempli");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.screenshot({ path: join(captureDir, "B10-modification-information-prefill-desktop.png"), animations: "disabled" });
    await page.locator('[data-collected-field="literalValue"]').fill("Valeur révisée sans doublon");
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.assertionDraft()), undefined,
      "B23 : annuler la modale préserve la version précédente sans préparer de révision");

    await expandAssertionCard(page);
    await page.locator('#personPageEditHost [data-assertion-edit="mission-assertion-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-field="literalValue"]').fill("Valeur révisée sans doublon");
    await page.locator('[data-collected-field="comments"]').fill("Commentaire révisé");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const revisionDraft = await page.evaluate(() => window.__mission001.assertionDraft());
    assert.equal(revisionDraft.id, "mission-assertion-a", "B14 : la modification cible l’identifiant existant");
    assert.equal(revisionDraft.expectedRevisionId, "mission-assertion-revision-1", "B13 : contrôle optimiste sur la révision courante");
    assert.equal(revisionDraft.data.literalValue, "Valeur révisée sans doublon", "B12 : mention modifiée dans le brouillon");
    assert.equal(revisionDraft.data.comments, "Commentaire révisé", "B12 : commentaire modifié dans le brouillon");
    assert.equal(revisionDraft.data.references[0].citation, "Cote synthétique", "B13 : provenance préservée");
    assert.equal(revisionDraft.data.references[0].pageId, "12", "B13 : référence de page préservée");
    assert.equal(revisionDraft.data.references[0].passageId, "mission-passage-a", "D15 : référence de passage conservée");
    assert.equal(revisionDraft.data.references[0].transcriptionRevisionId, "mission-transcription-revision-a",
      "D15 : révision de transcription liée au passage conservée");
    assert.equal(revisionDraft.data.references[1].citation, "Seconde référence synthétique", "B13 : références secondaires préservées");
    assert.equal(revisionDraft.data.sourceId, "mission-source-a", "B13 : source officielle préservée");
    assert.equal(revisionDraft.data.translation, "Traduction d’origine", "B13 : champ non édité préservé");
    assert.deepEqual(revisionDraft.data.subjectPersonIds, ["mission-person"], "B10 : relation avec la personne conservée");
    assert.equal(revisionDraft.data.interpretation, "Interprétation d’origine", "B13 : interprétation existante conservée");
    assert.equal(await page.evaluate(() => window.__mission001.assertionWrites.length), 0,
      "B25 : aucune révision officielle avant l’enregistrement de la fiche");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.assertionWrites.length), 0,
      "B25 : annuler la fiche abandonne la révision préparée");
    assert.equal((await page.evaluate(() => window.__mission001.assertionState())).head.version, 1,
      "B25 : la version officielle reste inchangée après annulation");

    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await expandAssertionCard(page);
    await page.locator('#personPageEditHost [data-assertion-edit="mission-assertion-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator('[data-collected-field="literalValue"]').inputValue(), "Valeur d’origine",
      "B23 : le brouillon annulé n’a pas contaminé la révision existante");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-field="literalValue"]').fill("Valeur révisée sans doublon");
    await page.locator('[data-collected-field="comments"]').fill("Commentaire révisé");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.assertionWrites.length === 1);
    const revised = await page.evaluate(() => window.__mission001.assertionState());
    assert.equal(revised.head.version, 2, "B27 : l’enregistrement crée une seule nouvelle révision");
    assert.equal(revised.head.id, "mission-assertion-a", "B14 : l’identifiant de tête est conservé");
    assert.equal(revised.headCount, 1, "B14 : aucune affirmation en doublon");
    assert.ok(revised.revisions.some(item => item.id === "mission-assertion-revision-1"),
      "B13 : la révision antérieure reste dans l’historique");
    assert.equal(revised.revisions.at(-1).data.references[0].citation, "Cote synthétique",
      "B13 : provenance conservée dans la nouvelle version");
    assert.equal(revised.revisions.at(-1).data.literalValue, "Valeur révisée sans doublon",
      "B27 : la nouvelle valeur est persistée");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#genealogyProposeProofForPersonBtn").getAttribute("aria-label"), "Ajouter une collecte documentaire",
      "T03 : action de collecte nommée et accessible en modification");
    await page.locator('[data-person-page-section="research"]').click();
    await page.locator("#personGenealogyEvidenceSection").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, "T02-modification-desktop.png"), animations: "disabled" });
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T02-modification-tablette.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await openCollection(page);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Relever des informations", "T03 : la nouvelle modale s’ouvre");
    assert.deepEqual(await page.locator("#personAttestationDialog [data-collection-step]").allTextContents(),
      ["Documents", "Informations", "Commentaire"], "T04 : les trois modes sont présents");
    assert.equal((await page.evaluate(() => window.__mission001.context())).personId, "mission-person", "T05 : personne présélectionnée");
    assert.equal(await page.locator("[data-journey-document-create]").isVisible(), true,
      "B06 : la création de document est accessible depuis le brouillon Personne");
    assert.equal(await page.locator("#journeyQuickDocumentList [data-journey-document-pick]").count(), 34,
      "B03/B04 : le volet commun affiche les documents déjà liés à la personne");
    assert.equal(await page.locator(".attestation-doc-panels").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length), 2,
      "B03 : le volet Personne reprend les deux colonnes du composant commun sur desktop");
    const tileGeometry = await page.locator("#journeyQuickDocumentList .attestation-pick-row").evaluateAll(rows =>
      rows.map(row => {
        const title = row.querySelector(".attestation-document-title");
        const subtitle = row.querySelector(".attestation-document-type");
        const check = row.querySelector(".attestation-pick-check");
        const box = row.getBoundingClientRect();
        const titleBox = title.getBoundingClientRect();
        const subtitleBox = subtitle?.getBoundingClientRect();
        const checkBox = check.getBoundingClientRect();
        const rowStyle = getComputedStyle(row);
        const copyStyle = getComputedStyle(row.querySelector(".attestation-association-copy"));
        return {
          title: title.textContent,
          boxTop: box.top,
          boxBottom: box.bottom,
          boxHeight: box.height,
          titleTop: titleBox.top,
          titleHeight: titleBox.height,
          titleBottom: titleBox.bottom,
          subtitleBottom: subtitleBox?.bottom ?? null,
          checkCenter: checkBox.top + checkBox.height / 2,
          tileCenter: box.top + box.height / 2,
          scrollWidth: row.scrollWidth,
          clientWidth: row.clientWidth,
          gridRows: rowStyle.gridTemplateRows,
          cssHeight: rowStyle.height,
          minHeight: rowStyle.minHeight,
          maxHeight: rowStyle.maxHeight,
          flexBasis: rowStyle.flexBasis,
          padding: rowStyle.padding,
          display: rowStyle.display,
          copyHeight: row.querySelector(".attestation-association-copy").getBoundingClientRect().height,
          copyOverflow: copyStyle.overflow,
          hasSubtitle: Boolean(subtitle)
        };
      })
    );
    for (const tile of tileGeometry) {
      assert.ok(tile.titleBottom <= tile.boxBottom - 1, `B15/B17/B18 : titre contenu dans sa tuile (${tile.title})`);
      if (tile.hasSubtitle) assert.ok(tile.subtitleBottom <= tile.boxBottom - 1, `B16/B17 : sous-titre contenu (${tile.title})`);
      assert.ok(Math.abs(tile.checkCenter - tile.tileCenter) <= 2, `B19 : bouton + centré (${tile.title})`);
      assert.ok(tile.scrollWidth <= tile.clientWidth + 1, `B18 : aucun débordement horizontal (${tile.title})`);
    }
    const scrollGeometry = await page.locator("#journeyQuickDocumentList").evaluate(node => ({
      scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      overflowY: getComputedStyle(node).overflowY
    }));
    assert.ok(scrollGeometry.scrollHeight > scrollGeometry.clientHeight && ["auto", "scroll"].includes(scrollGeometry.overflowY),
      `B20 : la liste conserve son défilement ${JSON.stringify(scrollGeometry)}`);
    for (const id of ["mission-doc-a", "mission-short-type", "mission-long-type"]) {
      await page.locator(`[data-journey-document-pick="${id}"]`).click();
    }
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 3,
      "B07 : trois documents peuvent être sélectionnés ensemble");
    await page.screenshot({ path: join(captureDir, "B07-selection-desktop.png"), animations: "disabled" });
    await page.locator('#journeyDocumentSelection [data-journey-document-remove="mission-short-type"]').click();
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 2,
      "B08 : retrait actualise uniquement la sélection");
    assert.equal(await page.evaluate(() => window.__mission001.hasDocument("mission-short-type")), true,
      "B08 : le retrait de sélection ne supprime pas le document original");
    for (const id of ["mission-doc-a", "mission-long-type"]) {
      await page.locator(`[data-journey-document-pick="${id}"]`).click();
    }
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 0,
      "la qualification remet la sélection à l’état initial");
    await page.locator("#journeyQuickDocumentList").evaluate(node => { node.scrollTop = 0; });
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-desktop.png"), animations: "disabled" });
    await page.locator("#journeyQuickDocumentList").evaluate(node => { node.scrollTop = 170; });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-mobile-375.png"), animations: "disabled" });
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-mobile-320.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-mobile-390.png"), animations: "disabled" });
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-tablette-portrait.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "B15-B20-documents-tablette-paysage.png"), animations: "disabled" });
    for (const [width, height] of [[320, 740], [375, 812], [390, 844], [768, 1024], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const responsiveGeometry = await page.evaluate(() => {
        const dialog = document.getElementById("personAttestationDialog");
        const create = dialog.querySelector("[data-journey-document-create]");
        const cancel = dialog.querySelector("[data-journey-attestation-cancel]");
        const row = dialog.querySelector('#journeyQuickDocumentList [data-journey-document-pick="mission-long-type"]');
        const rowBox = row.getBoundingClientRect();
        const titleBox = row.querySelector(".attestation-document-title").getBoundingClientRect();
        const subtitleBox = row.querySelector(".attestation-document-type").getBoundingClientRect();
        return {
          viewportOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
          createHeight: create.getBoundingClientRect().height,
          cancelHeight: cancel.getBoundingClientRect().height,
          tileBottom: rowBox.bottom,
          titleBottom: titleBox.bottom,
          subtitleBottom: subtitleBox.bottom
        };
      });
      assert.ok(responsiveGeometry.viewportOverflow <= 1 && responsiveGeometry.dialogOverflow <= 1,
        `responsive ${width}px : absence de débordement horizontal ${JSON.stringify(responsiveGeometry)}`);
      assert.ok(responsiveGeometry.createHeight >= 44 && responsiveGeometry.cancelHeight >= 44,
        `responsive ${width}px : cibles tactiles ≥44px ${JSON.stringify(responsiveGeometry)}`);
      assert.ok(responsiveGeometry.titleBottom <= responsiveGeometry.tileBottom - 1
        && responsiveGeometry.subtitleBottom <= responsiveGeometry.tileBottom - 1,
      `responsive ${width}px : titre et sous-titre contenus dans la tuile ${JSON.stringify(responsiveGeometry)}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("[data-journey-document-create]").click();
    await page.waitForFunction(() => document.getElementById("documentDialog").open);
    await page.locator("#documentTitle").fill("Nouveau document synthétique");
    await page.locator("#documentType").selectOption({ index: 1 });
    await page.locator("#documentUrl").fill("https://example.test/mission-document");
    await page.locator("#saveDocumentBtn").click();
    await page.waitForFunction(() => !document.getElementById("documentDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.pendingDocumentCount()), 1,
      "B06 : le nouveau document est préparé sans écriture Firestore immédiate");
    assert.equal(await page.locator("#personAttestationDialog").evaluate(node => node.open), true,
      "B06 : après création, la collecte commune reste ouverte");
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 1,
      "B07 : le nouveau document rejoint la sélection");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0,
      "B06 : la collecte et son nouveau document restent différés jusqu’à l’enregistrement Personne");
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.pendingDocumentCount()), 0,
      "B22 : annuler la modale abandonne aussi le nouveau document préparé");
    await openCollection(page);
    await page.screenshot({ path: join(captureDir, "T03-collecte-desktop.png"), animations: "disabled" });

    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Naissance relevée — donnée synthétique");
    assert.equal(await page.locator("#collectionInformations [data-collected-information-items] [data-collected-item]").count(), 1,
      "T06 : l’information est ajoutée au brouillon documentaire");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Commentaire synthétique de recette");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T04-commentaire-mobile.png"), animations: "disabled" });
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T06/T07/T08 : aucune écriture définitive dans la modale");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const documentaryBlock = page.locator("#personPageEditHost [data-person-documentary-block]");
    const documentaryText = await documentaryBlock.innerText();
    assert.match(documentaryText, /Informations documentaires/,
      "R87/T06 : le titre du groupe reste visible avant l’enregistrement");
    assert.doesNotMatch(documentaryText, /Connaissances relevées|Informations ajoutées au brouillon|Ces éléments seront enregistrés/,
      "R87 : les trois textes redondants sont absents");
    assert.doesNotMatch(documentaryText, /Sans rattachement/,
      "R87 : aucun badge « Sans rattachement » ambigu n’est présenté");
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T06 : affichage unique de l’information préparée");
    assert.equal(await page.locator("#personGenealogyEvidenceList .empty-state").count(), 0,
      "R94 : aucune carte vide lorsque seule une information documentaire est préparée");
    const pendingCard = page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]");
    assert.equal(await pendingCard.evaluate(node => node.tagName), "ARTICLE",
      "R87 : la carte préparée est compacte, sans dépliage vertical");
    assert.equal(await pendingCard.locator(".person-detail-research-information").count(), 1,
      "R87 : l’information occupe la première ligne, sans répétition du titre");
    assert.equal(await pendingCard.locator(".person-detail-research-info-actions [data-collected-edit]").count(), 1,
      "R87 : le crayon de modification est présent sur la carte préparée");
    assert.equal(await pendingCard.locator(".person-detail-research-info-actions .person-detail-research-chevron").count(), 0,
      "R87 : aucune flèche de consultation sur une information en brouillon");
    await page.setViewportSize({ width: 390, height: 844 });
    await pendingCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDir, "T01-brouillon-mobile-cartes.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1280, height: 900 });
    /* R87/V80 : même comparaison en modification — le panneau Documents
       legacy (Georgia 16 px) ne doit plus diverger du bloc documentaire. */
    const editTitleStyles = await page.evaluate(() => {
      const pick = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const style = getComputedStyle(node);
        return {
          classes: node.className,
          fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
          lineHeight: style.lineHeight, color: style.color, textAlign: style.textAlign,
          marginBottom: style.marginBottom
        };
      };
      return {
        proofs: pick("#personPageEditHost #personGenealogyEvidenceSection h4.person-detail-research-group-title"),
        info: pick("#personPageEditHost [data-person-documentary-block] > h4")
      };
    });
    assert.ok(editTitleStyles.proofs && editTitleStyles.info,
      "R87 : les deux titres de rubrique sont présents en modification");
    const { classes: editProofClasses, ...editProofStyle } = editTitleStyles.proofs;
    const { classes: editInfoClasses, ...editInfoStyle } = editTitleStyles.info;
    assert.ok(editProofClasses.includes("person-detail-research-group-title")
      && editInfoClasses.includes("person-detail-research-group-title"),
    "R87 : les deux titres partagent la classe commune en modification");
    assert.deepEqual(editProofStyle, editInfoStyle,
      "R87 : styles calculés identiques en modification (famille, taille, graisse, couleur, ligne, marge, alignement)");
    const staged = await page.evaluate(() => window.__mission001.context());
    assert.equal(staged.pendingAssociationIds.length, 1, "T07/T08 : relation documentaire elle aussi préparée");

    await openCollection(page);
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T09 : annuler une nouvelle modale conserve le brouillon précédent");

    await openCollection(page);
    await addInformation(page, "mission-doc-b", "Registre synthétique", "Mention du registre — donnée synthétique");
    await page.locator('[data-journey-attestation-cancel]').click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "T09 : une collecte annulée abandonne uniquement ses nouveaux éléments");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T09 : aucune écriture lors de l’annulation");

    const docsBeforePersonCancel = await page.evaluate(() => window.__mission001.documentCount());
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T10 : annulation Personne sans écriture de collecte");
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length), 0, "T10 : aucune relation créée sans parent persisté");
    assert.equal(await page.evaluate(() => window.__mission001.documentCount()), docsBeforePersonCancel, "T10 : aucun document orphelin créé");

    /* Une seconde session validée prouve le report jusqu’au bouton Enregistrer de la fiche. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Information finale synthétique");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("[data-contextual-document-comment]").fill("Commentaire final synthétique");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const stagedForSave = await page.evaluate(() => window.__mission001.context());
    assert.ok(stagedForSave.pendingAssociationIds.length, `T08/T11 : association en attente ${JSON.stringify(stagedForSave)}`);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0, "T11 : toujours aucune écriture avant Enregistrer la fiche");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: join(captureDir, "T05-brouillon-mobile.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.collectionWrites.length > 0);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1, "T11 : collecte persistée une seule fois");
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length + window.__mission001.proofRevisionWrites.length), 1,
      `T11 : relation mise à jour après validation de la fiche, état=${JSON.stringify(await page.evaluate(() => window.__mission001.context()))}`);
    assert.equal(await page.evaluate(() => [...window.__mission001.proofWrites, ...window.__mission001.proofRevisionWrites]
      .some(operation => operation.data.interpretation.includes("Commentaire final synthétique"))), true,
      "T11 : commentaire et relation sont persistés ensemble");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites[0].documentId), "mission-doc-a",
      "T07 : le document d’origine est relié à la collecte enregistrée");
    await page.screenshot({ path: join(captureDir, "T05-enregistre-desktop.png"), animations: "disabled" });
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    /* Contrôles de mise en page simulés, sans prétendre à un appareil physique. */
    for (const [width, height] of [[320, 740], [375, 812], [390, 844], [768, 1024], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const geometry = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        addHeight: Math.round(document.getElementById("genealogyProposeProofForPersonBtn").getBoundingClientRect().height),
        label: document.getElementById("genealogyProposeProofForPersonBtn").getAttribute("aria-label")
      }));
      assert.ok(geometry.overflow <= 1, `${width}px : pas de débordement horizontal`);
      assert.ok(geometry.addHeight >= 44, `${width}px : cible Ajouter ≥ 44 px, géométrie=${JSON.stringify(geometry)}`);
      assert.equal(geometry.label, "Ajouter une collecte documentaire", `${width}px : nom accessible du CTA`);
    }

    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1, "T12 : aucun doublon dans la session après enregistrement");
    assert.doesNotMatch(await page.locator("#personPageContent").innerText(), /Ajouter une collecte documentaire/,
      "T14 : la consultation ne reçoit pas de permission supplémentaire");
    await openCollection(page);
    await page.locator("[data-journey-document-create]").click();
    await page.waitForFunction(() => document.getElementById("documentDialog").open);
    await page.locator("#documentTitle").fill("Document différé enregistré avec la personne");
    await page.locator("#documentType").selectOption({ index: 1 });
    await page.locator("#documentFile").setInputFiles({
      name: "preuve-synthetique.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\\ncontenu synthétique\\n")
    });
    await page.locator("#saveDocumentBtn").click();
    await page.waitForFunction(() => !document.getElementById("documentDialog").open);
    assert.match(await page.locator("#personDocumentsList").innerText(), /Document différé enregistré avec la personne/,
      "R84 : le document créé apparaît immédiatement dans la galerie de la fiche en modification");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.documentWrites.length), 0,
      "B06 : le document reste différé après validation de la modale");
    await openCollection(page);
    const newDocumentOption = page.locator('#journeyQuickDocumentList [data-journey-document-pick]')
      .filter({ hasText: "Document différé enregistré avec la personne" });
    assert.equal(await newDocumentOption.count(), 1,
      "R84 : le document préparé est proposé dès la collecte suivante");
    await newDocumentOption.click();
    assert.equal(await page.locator("#journeyDocumentSelection [data-journey-document-remove]").count(), 1,
      "R84 : le document préparé est sélectionnable sans enregistrer la fiche");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.pendingDocumentCount()), 1,
      "R84 : annuler une collecte suivante conserve le document du brouillon Personne");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.documentWrites.length === 1);
    const savedDocument = await page.evaluate(() => window.__mission001.documentWrites[0]);
    assert.equal(savedDocument.title, "Document différé enregistré avec la personne",
      "B26 : le document est persisté lors de la validation de la fiche");
    assert.deepEqual(savedDocument.personIds, ["mission-person"], "B26 : le nouveau document est associé à la personne");
    assert.equal(await page.evaluate(() => window.__mission001.documentChunkWrites[0]?.name), "preuve-synthetique.pdf",
      "B26 : le fichier synthétique est transmis au chemin de chunks uniquement lors de l’enregistrement Personne");
    assert.equal(await page.evaluate(() => window.__mission001.pendingDocumentCount()), 0,
      "B28 : le document enregistré n’est plus un brouillon local");
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.evaluate(() => window.__mission001.seed());
    await openPerson(page);
    assert.match(await page.locator("#personPageContent").innerText(), /Document différé enregistré avec la personne/,
      "B28 : le document est restitué après rechargement du parcours synthétique");
    const revisedAssertionRow = page.locator('#personPageResearch [data-documentary-info-row]')
      .filter({ hasText: "Mention synthétique" });
    assert.equal(await revisedAssertionRow.count(), 1,
      "R87 : la carte d’information est présente après rechargement, sans dépliage requis");
    assert.equal(await revisedAssertionRow.locator(".person-detail-research-chevron").count(), 1,
      "R87 : la flèche de consultation reste visible sur la carte enregistrée");
    await revisedAssertionRow.click();
    await page.waitForFunction(() => !document.getElementById("proofDetailView").hidden);
    assert.match(await page.locator("#proofPageContent").innerText(), /Valeur révisée sans doublon/,
      "B28/R87 : la dernière version de l’information est relue dans son détail de consultation");
    await page.locator("#proofPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);

    /* R96/T3 : la corbeille depuis Personne réutilise la révision des sujets
       (R92), jamais la rétractation globale de l’information. */
    const r96InitialCopies = await page.evaluate(() => window.__mission001.seedAssertionCollectionCopies());
    assert.equal(r96InitialCopies.items.length, 2, "R96 : les copies de collecte synthétiques sont présentes avant le retrait");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    const r96Trash = page.locator('#personPageEditHost [data-assertion-retract="mission-assertion-a"]');
    await r96Trash.waitFor({ state: "visible" });
    await r96Trash.click();
    assert.match(browserDialogs.at(-1) || "", /Dissocier cette information de cette personne/);
    const r96Draft = await page.evaluate(() => window.__mission001.assertionDraftFor("mission-assertion-a"));
    assert.equal(r96Draft.action, "revise", "R96 : la corbeille prépare une dissociation par révision, pas une rétractation");
    assert.deepEqual(r96Draft.data.subjectPersonIds, [], "R96 : seule la personne courante est retirée des sujets");
    assert.equal(await page.locator('#personPageEditHost [data-assertion-retract="mission-assertion-a"]').count(), 0,
      "R96 : la carte disparaît immédiatement du brouillon Personne");
    await openCollection(page);
    await selectDocument(page, "mission-doc-a", "Acte de naissance synthétique");
    assert.doesNotMatch(await page.locator("#collectionInformations").innerText(), /Valeur révisée sans doublon/,
      "R96 : une nouvelle collecte ne repropose pas le relevé dissocié comme information préparée pour cette personne");
    assert.match(await page.locator("#collectionInformations").innerText(), /Autre information préparée/,
      "R96 : les autres informations préparées restent intactes");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.assertionWrites.length), 0,
      "R96 : ni la confirmation ni l’annulation de la fiche n’écrivent une révision officielle");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    assert.equal(await page.locator('#personPageEditHost [data-assertion-retract="mission-assertion-a"]').count(), 1,
      "R96 : Annuler rétablit l’association et sa carte");
    await page.locator('#personPageEditHost [data-assertion-retract="mission-assertion-a"]').click();
    assert.deepEqual((await page.evaluate(() => window.__mission001.assertionDraftFor("mission-assertion-a"))).data.subjectPersonIds, [],
      "R96 : le second retrait est également préparé comme dissociation");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() => window.__mission001.assertionWrites.length === 1);
    let r96Saved = await page.evaluate(() => window.__mission001.assertionFor("mission-assertion-a"));
    assert.equal(r96Saved.head.state, "active", "R96 : l’information autonome reste active");
    assert.deepEqual(r96Saved.head.subjectPersonIds, [], "R96 : la révision ne conserve plus la personne dissociée");
    assert.equal(r96Saved.revision.data.literalValue, "Valeur révisée sans doublon",
      "R96 : la valeur et l’identité de l’information sont préservées");
    assert.equal(r96Saved.documentExists, true, "R96 : le document source est conservé");
    const r96CopiesAfterSave = await page.evaluate(() => window.__mission001.debugDraftItems());
    const r96UnlinkedCopy = r96CopiesAfterSave.items.find(item => item.registration === "mission-assertion-a");
    assert.deepEqual(r96UnlinkedCopy.assertion, [], "R96 : la copie locale est synchronisée avec la dissociation");
    assert.ok(r96CopiesAfterSave.items.some(item => item.label === "Autre information préparée"),
      "R96 : la synchronisation ne supprime pas les autres brouillons");
    assert.match(await page.evaluate(() => window.__mission001.generalAssertionText()), /Valeur révisée sans doublon/,
      "R96 : l’information reste visible dans Recherches général");
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.evaluate(() => window.__mission001.seed());
    await openPerson(page);
    assert.equal(await page.locator('#personPageResearch [data-documentary-info-row]').filter({ hasText: "Mention synthétique" }).count(), 0,
      "R96 : après rechargement, l’information n’est plus associée à la personne");
    assert.match(await page.evaluate(() => window.__mission001.generalAssertionText()), /Valeur révisée sans doublon/,
      "R96 : après rechargement, le relevé autonome reste dans Recherches général");

    /* R63 : retirer depuis Recherches le dernier fondement actif du lien
       personne-document. L’ID manuel est absent; la preuve passe à l’historique
       au Save, puis la projection est relue après un vrai reload du harnais. */
    const r63Before = await page.evaluate(() => window.__mission001.prepareR63DocumentProjection());
    assert.deepEqual(r63Before.people, ["Rossi Ada"],
      "R63 : avant retrait, la preuve active est l’unique fondement et induit Ada sur le document");
    assert.deepEqual(r63Before.personIds, [], "R63 : aucun personId manuel n’est présent");
    const r63WritesBefore = await page.evaluate(() => window.__mission001.proofWrites.length);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost [data-edit-genealogy-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialog [data-collection-next]").innerText(), "Mettre à jour",
      "R63 : Recherches ouvre l’édition de l’information avec l’action Mettre à jour");
    const r63Removal = page.locator("#journeyExistingProofGroups [data-journey-association-remove]");
    assert.equal(await r63Removal.count(), 1, "R63 : l’information liée est retirable depuis la modale ouverte par Recherches");
    await r63Removal.click();
    assert.match(browserDialogs.at(-1) || "", /Retirer l’information/,
      "R63 : la confirmation nomme le retrait de l’information");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.proofWrites.length), r63WritesBefore,
      "R63 : le retrait reste dans le brouillon jusqu’à Enregistrer la fiche");
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(previousCount => window.__mission001.proofWrites.some(operation =>
      operation.id === "mission-proof-a" && operation.data.technicalStatus === "historical")
      && window.__mission001.proofWrites.length > previousCount, r63WritesBefore);
    assert.deepEqual((await page.evaluate(() => window.__mission001.r63DocumentProjection())).personIds, [],
      "R63 : aucune suppression/réécriture d’un ID manuel ambigu");
    assert.equal(await page.evaluate(() => window.__mission001.hasDocument("mission-doc-a")), true,
      "R63 : le document original est conservé");
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.evaluate(() => window.__mission001.seed());
    const r63After = await page.evaluate(() => window.__mission001.renderR63DocumentDetails());
    assert.deepEqual(r63After.people, [], "R63 : après rechargement, le lien exclusivement induit a disparu");
    assert.deepEqual(r63After.personIds, [], "R63 : la réhydratation conserve l’absence d’ID manuel");
    assert.equal(r63After.status, "historical", "R63 : la preuve retirée reste conservée historiquement");
    assert.equal(r63After.documentExists, true, "R63 : le document original reste intact après rechargement");
    await page.evaluate(() => localStorage.removeItem("mission001-r63-document-person-ids"));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__mission001.showResearchHome());
    const orphanVisibility = await page.evaluate(() => window.__mission001.seedOrphanAssertion());
    assert.match(orphanVisibility.general, /Mention anonyme synthétique/,
      "R85/T1 : le relevé sans personne reste visible dans Recherches général");
    assert.doesNotMatch(orphanVisibility.person, /Mention anonyme synthétique/,
      "R85/T1 : le relevé sans personne n’apparaît pas sur la fiche Personne");
    assert.equal(orphanVisibility.proofLinked, false,
      "R85/T1 : une assertion autonome n’est jamais transformée en justificatif d’un fait");
    const orphanId = orphanVisibility.id;
    await page.locator(`.research-information-list [data-assertion-edit="${orphanId}"]`).click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialogTitle").innerText(), "Modifier l’information",
      "R85/T1 : le relevé autonome s’ouvre dans le formulaire commun Relever");
    assert.equal(await page.locator('[data-collected-field="literalValue"]').inputValue(), "Mention anonyme synthétique",
      "R85/T1 : la modification reprend la valeur persistée");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator("[data-collected-subject-search]").fill("Ada Rossi");
    await page.locator('[data-collected-subject-results] [data-collected-subject-pick="mission-person"]').click();
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    let orphanState = await page.evaluate(id => window.__mission001.orphanState(id), orphanId);
    assert.deepEqual(orphanState.revision.data.subjectPersonIds, ["mission-person"],
      "R85/T1 : l’association révise le relevé existant sans créer un doublon");
    assert.equal(orphanState.revision.data.literalValue, "Mention anonyme synthétique",
      "R85/T1 : l’association préserve la valeur et l’identité du relevé");

    await page.locator(`.research-information-list [data-assertion-edit="${orphanId}"]`).click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-subject-selected] [data-collected-subject-pick="mission-person"]').click();
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    orphanState = await page.evaluate(id => window.__mission001.orphanState(id), orphanId);
    assert.deepEqual(orphanState.revision.data.subjectPersonIds, [],
      "R85/T1 : la dissociation est indépendante et ne supprime pas le relevé");
    assert.equal(orphanState.revision.data.literalValue, "Mention anonyme synthétique",
      "R85/T1 : la dissociation préserve la valeur et l’identité du relevé");
    assert.equal(orphanState.assertionCount, 1, "R85/T1 : association et dissociation conservent l’identifiant unique");

    await page.locator(`.research-information-list [data-assertion-retract="${orphanId}"]`).click();
    await page.waitForFunction(() => document.getElementById("documentaryRetractionDialog").open);
    assert.match(await page.locator("#documentaryRetractionMessage").innerText(), /Mention anonyme synthétique|Information documentaire/);
    await page.locator("#documentaryRetractionConfirmBtn").click();
    await page.waitForFunction(id => window.__mission001.orphanState(id).head.state === "retracted", orphanId);
    assert.equal(await page.locator(`.research-information-list [data-assertion-edit="${orphanId}"]`).count(), 0,
      "R85/T1 : le relevé retiré disparaît de la liste active");
    orphanState = await page.evaluate(id => window.__mission001.orphanState(id), orphanId);
    assert.equal(orphanState.documentExists, true, "R85/T1 : le document source est conservé après retrait");
    assert.equal(orphanState.revision.data.literalValue, "Mention anonyme synthétique",
      "R85/T1 : le retrait conserve le relevé historique");
    assert.match(await page.evaluate(() => window.__mission001.orphanHistoricalList()), /Mention anonyme synthétique/,
      "R85/T1 : le relevé retiré reste accessible dans l’historique");
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.evaluate(() => window.__mission001.seed());
    await page.evaluate(() => window.__mission001.seedOrphanAssertion());
    await page.evaluate(() => window.__mission001.showResearchHome());
    const withdrawnAfterReload = await page.evaluate(id => window.__mission001.orphanState(id), orphanId);
    assert.equal(withdrawnAfterReload.head.state, "retracted",
      "R85/T1 : l’état historique reste après rechargement du harnais synthétique");
    assert.equal(withdrawnAfterReload.documentExists, true,
      "R85/T1 : le document source reste après rechargement du harnais synthétique");
    await page.evaluate(() => window.__mission001.openGeneralCollection());
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await selectDocument(page, "mission-doc-a", "Acte de naissance synthétique");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-action="record"]').click();
    assert.deepEqual((await page.evaluate(() => window.__mission001.context())).subjects, [],
      "R86 : Recherches général sans contexte n’ajoute aucune personne présélectionnée");
    await page.locator("[data-journey-attestation-cancel]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator("#genealogyMoreActions > summary").click();
    await page.locator("#genealogyProposeBtn").click();
    await page.waitForFunction(() => document.getElementById("genealogyContributionDialog").open);
    assert.equal(await page.locator("#genealogyContributionTitle").innerText(), "Proposer une contribution",
      "T13 : l’ancienne modale reste fonctionnelle depuis son parcours autonome");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("genealogyContributionDialog").open);

    /* R94 : le grand état vide revient après le retrait du seul relevé associé,
       puis reste présent quand la section entière est vraiment vide. */
    await page.evaluate(() => window.__mission001.seedR94Scenario({ withAssertion: true }));
    await page.locator('[data-view="directory"]').click();
    await page.waitForFunction(() => !document.getElementById("directoryView").hidden);
    await openPerson(page);
    assert.equal(await page.locator("#personPageResearch .empty-state").count(), 0,
      "R94 : le relevé seul empêche l’état vide avant retrait");
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('[data-person-page-section="research"]').click();
    await page.locator('#personPageEditHost [data-assertion-retract="mission-r94-last-assertion"]').click();
    assert.match(browserDialogs.at(-1) || "", /Dissocier cette information de cette personne/);
    assert.equal(await page.locator("#personGenealogyEvidenceList .empty-state").count(), 1,
      "R94 : l’état vide revient après le retrait du dernier élément associé");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    await page.locator("#personPageBackBtn").click();
    await page.waitForFunction(() => !document.getElementById("directoryView").hidden);

    await page.evaluate(() => window.__mission001.seedR94Scenario());
    await openPerson(page);
    assert.equal(await page.locator("#personPageResearch .empty-state").count(), 1,
      "R94 : un état vide pertinent est visible lorsque toute la section Recherches est vide");
    assert.deepEqual(errors, [], "aucune erreur JavaScript dans le parcours");
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});


/* ── V81 / mission 001M : tests ciblés T1 (Personne) et T2 ─────────────────── */

async function v81SetupPage(browser, server, viewport) {
  const context = await browser.newContext({ locale: "fr-FR", viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  /* Les confirmations du parcours (changements de fait, retraits) sont
     acceptées, comme dans le test principal du fichier. */
  page.on("dialog", dialog => dialog.accept().catch(() => {}));
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return mockPersonSessionCallable(route, page);
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      /* R107 (V82) : mêmes interceptions que le test principal — l'écriture
         documentaire et la révision des justificatifs passent par le harnais
         (livraison de snapshot comprise). */
      const collectionSave = 'await documentCollectionStore.registerSelection(state, { reason: "Relevé documentaire d’une fiche" });';
      assert.ok(source.includes(collectionSave), "le point d’écriture documentaire est interceptable");
      source = source.replace(collectionSave, "await window.__mission001.registerCollection(state);");
      const proofRevision = "await genealogyStore.reviseOfficial({";
      assert.ok(source.includes(proofRevision), "le point de révision des preuves est interceptable");
      source = source.split(proofRevision).join("await window.__mission001.reviseOfficial({");
      const proofActor = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(proofActor), "l’identité d’auteur des preuves préparées est contrôlée par le harnais");
      source = source.split(proofActor).join('const actorUid = "mission-001-admin";');
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });
  await page.goto(server.baseURL, { waitUntil: "load" });
  await page.waitForFunction(() => window.__authReadyForMission001);
  await page.evaluate(() => window.__mission001.seed());
  return { context, page, errors };
}

async function v81HoverState(page, locator) {
  /* Centrage explicite : le bandeau CTA collant peut recouvrir le centre de
     la capsule si elle est simplement amenée au bord du viewport, et le
     défilement doit être instantané (scroll-behavior: smooth). */
  await locator.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await page.waitForTimeout(120);
  await locator.hover();
  await page.waitForTimeout(250);
  return locator.evaluate(card => {
    const style = getComputedStyle(card);
    return {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderTopColor,
      boxShadow: style.boxShadow,
      transitionProperty: style.transitionProperty,
      transitionDuration: style.transitionDuration,
      transform: style.transform,
      cursor: style.cursor
    };
  });
}

test("V81-T1 : survols homogènes des capsules Personne, consultation, modification et brouillon (R101)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 1280, height: 900 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    await page.locator("#personPageResearch").scrollIntoViewIfNeeded();

    /* Référence : survol des capsules en consultation. */
    const reference = await v81HoverState(page, page.locator("#personPageResearch [data-view-proof]").first());
    const referenceInfo = await v81HoverState(page, page.locator("#personPageResearch [data-documentary-info-row]").first());
    for (const property of ["backgroundColor", "borderColor", "boxShadow", "transform"]) {
      assert.equal(referenceInfo[property], reference[property],
        `R101 : la référence consultation est homogène entre justificatif et information (${property} : ${referenceInfo[property]})`);
    }
    assert.equal(reference.cursor, "pointer",
      `R101 : la capsule de consultation navigable conserve son curseur (${reference.cursor})`);

    /* Modification : mêmes traitements de survol, curseurs préservés. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const editProof = await v81HoverState(page,
      page.locator('#personPageEditHost [data-remove-person-proof]').first().locator('xpath=ancestor::article[contains(@class, "person-detail-research-card")][1]'));
    const editInfo = await v81HoverState(page,
      page.locator('#personPageEditHost [data-assertion-edit="mission-assertion-a"]').first().locator('xpath=ancestor::article[contains(@class, "person-detail-research-card")][1]'));
    for (const [name, state] of [["justificatif", editProof], ["information", editInfo]]) {
      assert.equal(state.backgroundColor, reference.backgroundColor,
        `R101 : fond de survol homogène à la référence sur le ${name} en modification (${state.backgroundColor} vs ${reference.backgroundColor})`);
      assert.equal(state.borderColor, reference.borderColor,
        `R101 : bordure de survol homogène à la référence sur le ${name} en modification (${state.borderColor} vs ${reference.borderColor})`);
      assert.equal(state.boxShadow, reference.boxShadow,
        `R101 : ombre de survol homogène à la référence sur le ${name} en modification (${state.boxShadow} vs ${reference.boxShadow})`);
      assert.equal(state.transform, reference.transform,
        `R101 : aucun déplacement au survol sur le ${name} en modification (${state.transform})`);
      assert.equal(state.transitionDuration, reference.transitionDuration,
        `R101 : durée de survol homogène à la référence sur le ${name} en modification (${state.transitionDuration} vs ${reference.transitionDuration})`);
      assert.equal(state.cursor, reference.cursor,
        `R101 : curseur préservé sur le ${name} en modification (${state.cursor} vs ${reference.cursor})`);
    }

    /* Brouillon : capsule préparée, même traitement que la référence. Le
       récapitulatif de la modale termine la collecte vers le brouillon. */
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Valeur brouillon V81");
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    const draftComment = page.locator("#personAttestationDialog [data-contextual-document-comment]");
    if (await draftComment.count()) await draftComment.fill("Commentaire V81");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const draftCard = page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").first();
    assert.equal(await draftCard.count(), 1, "R101 : une capsule préparée est présente dans le brouillon");
    const draft = await v81HoverState(page, draftCard);
    for (const property of ["backgroundColor", "borderColor", "boxShadow", "transform", "transitionDuration", "cursor"]) {
      assert.equal(draft[property], reference[property],
        `R101 : survol de la capsule en brouillon homogène à la référence (${property} : ${draft[property]})`);
    }

    const captureDirV81 = process.env.MISSION_001M_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001m-captures";
    await mkdir(captureDirV81, { recursive: true });
    await draftCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(captureDirV81, "T1-survols-personne.png"), animations: "disabled" });
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V81-T2 : collecte mobile et retour au brouillon (R102, R103)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 375, height: 812 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);

    /* R102 : capsule d'information ajoutée — actions en bas à droite. */
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Valeur brouillon V81");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    const infoItem = page.locator("#collectionInformations .collected-item:not(.collected-item--justification)").first();
    await infoItem.scrollIntoViewIfNeeded();
    const infoLayout = await infoItem.evaluate(card => {
      const rect = node => node ? node.getBoundingClientRect() : null;
      const cardRect = rect(card);
      const actions = card.querySelector(".collected-item-actions");
      const buttons = actions ? [...actions.querySelectorAll("button")].map(rect) : [];
      const content = card.querySelector(".collected-item-content");
      return {
        card: cardRect,
        actions: rect(actions),
        buttons,
        content: rect(content),
        actionsDisplay: actions ? getComputedStyle(actions).display : null
      };
    });
    assert.ok(infoLayout.actions, "R102 : les actions de la capsule d'information sont présentes");
    const cardPadRight = infoLayout.card.right - infoLayout.actions.right;
    const cardPadBottom = infoLayout.card.bottom - infoLayout.actions.bottom;
    assert.ok(cardPadRight >= -1 && cardPadRight <= 24,
      `R102 : les actions sont en bas à droite (${cardPadRight.toFixed(1)} px du bord droit)`);
    assert.ok(cardPadBottom >= -1 && cardPadBottom <= 24,
      `R102 : les actions sont en bas de la capsule (${cardPadBottom.toFixed(1)} px du bord bas)`);
    assert.ok(infoLayout.buttons.length === 2,
      `R102 : crayon et moins sont présents (${infoLayout.buttons.length})`);
    assert.ok(infoLayout.buttons[0].right <= infoLayout.buttons[1].left + 1,
      "R102 : le crayon reste à gauche du moins");
    for (const [index, button] of infoLayout.buttons.entries()) {
      assert.ok(button.width >= 44 && button.height >= 44,
        `R102 : cible tactile d'au moins 44 px pour l'action ${index} (${button.width}x${button.height})`);
    }
    assert.ok(infoLayout.content.bottom <= infoLayout.actions.top + 1,
      "R102 : les textes occupent la largeur au-dessus des actions");

    /* Capsule de justificatif du composant commun : même disposition. Le
       document reste sélectionné dans la session ouverte. */
    await page.locator('[data-collected-action="justify"]').click();
    await page.locator("#journeyAssociationSubjectSearch").click();
    await page.locator('#journeySubjectResults [data-journey-subject-pick]').first().click();
    await page.locator("#journeyAssociationType").selectOption("birth");
    await page.locator("#journeyAssociationFact").selectOption("fact~person~mission-person~birth.date");
    const yearButton = page.locator('[data-journey-date-type="year"]:visible').first();
    await yearButton.click();
    await page.locator("#journeyDateYear:visible").first().fill("1910");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelectorAll("#collectionInformations .collected-item--justification").length >= 1);
    const proofItem = page.locator("#collectionInformations .collected-item--justification").first();
    await proofItem.scrollIntoViewIfNeeded();
    const proofLayout = await proofItem.evaluate(card => {
      const rect = node => node ? node.getBoundingClientRect() : null;
      const cardRect = rect(card);
      const actions = card.querySelector(".collected-item-actions");
      const buttons = actions ? [...actions.querySelectorAll("button")].map(rect) : [];
      return { card: cardRect, actions: rect(actions), buttons };
    });
    assert.ok(proofLayout.actions, "R102 : les actions de la capsule justificatif sont présentes");
    assert.ok(proofLayout.card.right - proofLayout.actions.right <= 24,
      `R102 : les actions du justificatif sont en bas à droite (${(proofLayout.card.right - proofLayout.actions.right).toFixed(1)} px)`);
    assert.ok(proofLayout.buttons.length >= 1 && proofLayout.buttons[0].width >= 44,
      "R102 : cible tactile du justificatif conservée");

    /* R103 : terminer la collecte (récapitulatif de la modale) puis revenir
       dans la fiche sans enregistrer la fiche — conteneur et CTA. */
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    const finishComment = page.locator("#personAttestationDialog [data-contextual-document-comment]");
    if (await finishComment.count()) await finishComment.fill("Commentaire V81");
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    /* La fermeture restaure le défilement de façon différée (rAF +160 ms) :
       laisser la stabilisation avant tout mesurage. */
    await page.waitForTimeout(450);
    const structure = await page.evaluate(() => {
      const evidence = document.getElementById("personGenealogyEvidenceSection");
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const draftCard = block?.querySelector("[data-collected-item]");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      const proofList = evidence?.querySelector(".person-detail-research-list");
      const inOrder = node => Boolean(node && evidence && (evidence.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
      return {
        hasEvidence: Boolean(evidence),
        hasBlock: Boolean(block),
        blockInEvidence: Boolean(block && block.closest("#personGenealogyEvidenceSection")),
        proofListInEvidence: Boolean(proofList),
        draftCardInBlock: Boolean(draftCard),
        actionsAfterEvidence: inOrder(actions),
        blockBeforeActions: Boolean(block && actions && !(actions.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING)),
        evidenceHidden: evidence ? evidence.hidden || !evidence.getClientRects().length : true,
        actionsRect: actions ? actions.getBoundingClientRect().toJSON() : null
      };
    });
    assert.equal(structure.hasBlock, true, "R103 : le bloc de brouillon est rendu dans la fiche");
    assert.equal(structure.blockInEvidence, true,
      "R103 : les informations documentaires, enregistrées ou préparées, appartiennent au conteneur Recherches");
    assert.equal(structure.proofListInEvidence, true,
      "R103 : les justificatifs restent dans le même conteneur Recherches");
    assert.equal(structure.blockBeforeActions, true,
      "R103 : aucun contenu de Recherches n'est structurellement après le bandeau Annuler / Enregistrer");
    assert.equal(structure.actionsAfterEvidence, true,
      "R103 : le bandeau des CTA flottants reste après le conteneur Recherches");

    /* Défilement : la dernière capsule reste entièrement accessible. */
    await page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      block?.scrollIntoView({ block: "center", behavior: "instant" });
    });
    await page.waitForTimeout(300);
    const access = await page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      const rect = block.getBoundingClientRect();
      const band = actions.getBoundingClientRect();
      return { bottom: rect.bottom, bandTop: band.top, viewport: window.innerHeight };
    });
    assert.ok(access.bottom <= access.bandTop + 1,
      `R103 : la dernière capsule est entièrement visible au-dessus du bandeau (${access.bottom.toFixed(1)} vs ${access.bandTop.toFixed(1)})`);

    /* Capture représentative : fiche en modification, information en
       brouillon et bandeau Annuler / Enregistrer. */
    const captureDirV81 = process.env.MISSION_001M_SCREENSHOT_DIR
      || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001m-captures";
    await mkdir(captureDirV81, { recursive: true });
    await page.screenshot({ path: join(captureDirV81, "T2-brouillon-cta-flottants.png"), animations: "disabled" });

    /* Contrôle responsive ciblé : largeur compacte sans débordement. */
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow320 <= 1, `R103 : aucun débordement horizontal à 320px (${overflow320}px)`);
    assert.equal(
      await page.locator("#personPageEditHost [data-person-documentary-block]").evaluate(block =>
        Boolean(block.closest("#personGenealogyEvidenceSection"))), true,
      "R103 : le conteneur reste correct à 320 px");
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    /* Dispositions après modification et retrait d'un élément du brouillon. */
    const editButton = page.locator('#personPageEditHost [data-person-documentary-block] [data-collected-edit]').first();
    await editButton.click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const blockStill = await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count();
    assert.ok(blockStill >= 1, "R103 : la modification d'un élément du brouillon conserve le conteneur");
    const removeButton = page.locator('#personPageEditHost [data-person-documentary-block] [data-collected-remove]').first();
    const countBeforeRemove = await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count();
    await removeButton.click();
    await page.waitForFunction(previous =>
      document.querySelectorAll("#personPageEditHost [data-person-documentary-block] [data-collected-item]").length < previous,
      countBeforeRemove);
    const afterRemove = await page.evaluate(() => ({
      blockInEvidence: Boolean(document.querySelector("#personPageEditHost [data-person-documentary-block]")?.closest("#personGenealogyEvidenceSection")),
      actionsAfter: Boolean(document.querySelector("#personPageEditHost .person-actions") && document.getElementById("personGenealogyEvidenceSection")
        && (document.getElementById("personGenealogyEvidenceSection").compareDocumentPosition(document.querySelector("#personPageEditHost .person-actions")) & Node.DOCUMENT_POSITION_FOLLOWING))
    }));
    assert.equal(afterRemove.blockInEvidence, true,
      "R103 : après retrait, le bloc reste dans le conteneur Recherches");
    assert.equal(afterRemove.actionsAfter, true,
      "R103 : après retrait, le bandeau reste après le conteneur Recherches");

    /* Enregistrer et Annuler : comportements existants préservés. */
    assert.equal(await page.locator("#savePersonBtn").isEnabled(), true,
      "R103 : le bouton Enregistrer de la fiche reste actif avec un brouillon");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0,
      "R103 : l'annulation de la fiche ne déclenche aucune écriture");
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

/* ── V82 / mission 001N : tests ciblés T1, T2 et T3 ──────────────────────── */

const v82CaptureDir = process.env.MISSION_001N_SCREENSHOT_DIR
  || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001n-captures";
const v83CaptureDir = process.env.MISSION_001O_SCREENSHOT_DIR
  || "C:\\Users\\François\\AppData\\Local\\Temp\\opencode\\mission-001o-captures";

/* Types synthétiques représentatifs des types réellement reconnus par le
   catalogue de modèles (R105) : deux modèles guidés « -act », un modèle
   « document » et un type sans modèle (collecte libre). */
async function v82PrepareCoveredDocuments(page) {
  await page.evaluate(() => window.__mission001.prepareCoveredDocumentTypes());
}

async function v82PickDocument(page, id, label) {
  await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
  await selectDocument(page, id, label);
  await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
  await page.locator('[data-collected-action="record"]').click();
}

async function v82OpenRecord(page) {
  await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
  await page.locator('[data-collected-action="record"]').click();
}

async function v82OpenSuggestions(page) {
  const details = page.locator("#personAttestationDialog details[data-collected-suggestions]");
  if (await details.count() && await details.getAttribute("open") === null) {
    await page.locator("#personAttestationDialog [data-collected-suggestions-summary]").click();
  }
  return details;
}

async function v82FinishCollection(page) {
  await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
  await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
  await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
  /* La fermeture restaure le défilement de façon différée (rAF + 160 ms) :
     laisser la stabilisation avant tout mesurage. */
  await page.waitForTimeout(450);
}

async function v82DraftLabels(page) {
  return page.locator("#personPageEditHost [data-person-documentary-block] .person-detail-documentary-drafts .documentary-fact-label").allInnerTexts();
}

async function v82ConsultLabels(page) {
  return page.locator("#personPageResearch [data-documentary-info-row] .documentary-fact-label").allInnerTexts();
}

/* Marqueur unique visible dans l'image : chaque capture s'identifie elle-même
   (l'outil de lecture avait desservi des images permutées en V81). */
async function v82Stamp(page, label) {
  await page.evaluate(marker => {
    document.querySelectorAll(".v82-marker").forEach(node => node.remove());
    const div = document.createElement("div");
    div.className = "v82-marker";
    div.textContent = marker;
    div.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:2147483647;"
      + "background:#C62828;color:#FFFFFF;padding:6px 10px;font:700 13px sans-serif;"
      + "border-radius:4px;letter-spacing:0.5px;";
    document.body.append(div);
  }, label);
}

/* Référence de survol V80 (R101) : valeur normalisée du token --shadow-medium
   — le navigateur normalise lui-même la déclaration du token. */
async function v82HoverReference(page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const toRgb = hex => {
      const value = hex.replace("#", "").trim();
      const full = value.length === 3 ? value.split("").map(character => character + character).join("") : value;
      const num = parseInt(full, 16);
      return `rgb(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255})`;
    };
    const probe = document.createElement("div");
    probe.style.boxShadow = root.getPropertyValue("--shadow-medium");
    document.body.append(probe);
    const shadow = getComputedStyle(probe).boxShadow;
    probe.remove();
    return {
      shadow,
      surface: toRgb(root.getPropertyValue("--color-surface")),
      strong: toRgb(root.getPropertyValue("--color-border-strong"))
    };
  });
}

async function v82AssertHover(page, locator, reference, name) {
  const rest = await locator.evaluate(node => getComputedStyle(node).backgroundColor);
  const state = await v81HoverState(page, locator);
  assert.equal(rest, reference.surface, `R101 : couleur au repos = surface sur ${name}`);
  assert.equal(state.backgroundColor, reference.surface,
    `R101 : aucun changement de fond au survol, comme la référence V82, sur ${name} (${state.backgroundColor})`);
  assert.equal(state.borderColor, reference.strong,
    `R101 : bordure renforcée au survol sur ${name} (${state.borderColor})`);
  assert.equal(state.boxShadow, reference.shadow,
    `R101 : ombre --shadow-medium de la référence V80 sur ${name} (${state.boxShadow})`);
  assert.equal(state.transform, "none", `R101 : aucun déplacement au survol sur ${name}`);
  assert.equal(state.cursor, "pointer", `R101 : curseur de navigation conservé sur ${name}`);
}

test("V82-T1 : alignements, survol de référence et espacements des capsules Personne (R95-B, R101, R106)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 1440, height: 900 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    await page.locator("#personPageResearch").scrollIntoViewIfNeeded();
    await mkdir(v82CaptureDir, { recursive: true });
    await v82Stamp(page, "V82-T1 CONSULTATION R95-B");
    await page.screenshot({ path: join(v82CaptureDir, "T1-capsules-personne-consultation.png"), animations: "disabled" });

    /* R95-B : mesures DOM réelles en consultation desktop (1440 px). */
    const measureConsult = () => page.evaluate(() => {
      const rect = node => node ? node.getBoundingClientRect() : null;
      const state = card => {
        if (!card) return null;
        const chevron = card.querySelector(".person-detail-research-chevron");
        const badge = card.querySelector(".person-detail-research-qualification .documentary-qualification");
        const qualification = card.querySelector(".person-detail-research-qualification");
        const information = card.querySelector(".person-detail-research-information");
        return {
          card: rect(card), chevron: rect(chevron), badge: badge ? rect(badge) : null,
          qualification: rect(qualification), information: rect(information),
          columns: (getComputedStyle(card).gridTemplateColumns.match(/-?[\d.]+px/g) || []).map(parseFloat)
        };
      };
      return {
        proof: state(document.querySelector("#personPageResearch [data-view-proof]")),
        info: state(document.querySelector("#personPageResearch [data-documentary-info-row]"))
      };
    });
    const desktop = await measureConsult();
    assert.ok(desktop.proof && desktop.info,
      "R95-B : capsules de justificatif et d'information présentes en consultation");
    assert.equal(desktop.proof.columns.length, 3,
      `R95-B : grille de consultation à trois colonnes (${desktop.proof.columns})`);
    const proofGap = desktop.proof.card.right - desktop.proof.chevron.right;
    assert.ok(Math.abs(proofGap - 16) <= 4,
      `R95-B : chevron du justificatif à 16 px du bord droit (${proofGap.toFixed(1)} px)`);
    const infoGap = desktop.info.card.right - desktop.info.chevron.right;
    assert.ok(Math.abs(infoGap - 16) <= 4,
      `R95-B : chevron de l'information sur le même axe de droite (${infoGap.toFixed(1)} px)`);
    assert.ok(desktop.proof.badge, "R95-B : le justificatif de consultation porte son badge");
    const badgeToChevron = desktop.proof.chevron.left - desktop.proof.badge.right;
    assert.ok(badgeToChevron >= 6 && badgeToChevron <= 16,
      `R95-B : badge immédiatement avant le chevron, écart de la fiche Document (${badgeToChevron.toFixed(1)} px)`);
    const axis = Math.abs((desktop.proof.chevron.left + desktop.proof.chevron.width / 2)
      - (desktop.info.chevron.left + desktop.info.chevron.width / 2));
    assert.ok(axis <= 2,
      `R95-B : axe vertical des chevrons identique avec et sans badge (${axis.toFixed(1)} px)`);
    assert.ok(desktop.info.qualification && desktop.info.qualification.width <= 4,
      `R95-B : aucun espace réservé au badge absent (${desktop.info.qualification?.width} px)`);
    assert.ok(Math.abs((desktop.proof.chevron.top + desktop.proof.chevron.height / 2)
      - (desktop.proof.card.top + desktop.proof.card.height / 2)) <= 8,
      "R95-B : chevron centré verticalement dans la capsule");
    assert.ok(desktop.proof.information.width > desktop.proof.card.width * 0.5,
      `R95-B : la colonne de texte est maximisée (${desktop.proof.information.width.toFixed(0)} px sur ${desktop.proof.card.width.toFixed(0)} px)`);

    /* R101 : survol de référence V80 en consultation. */
    const hoverReference = await v82HoverReference(page);
    await v82AssertHover(page, page.locator("#personPageResearch [data-view-proof]").first(),
      hoverReference, "consultation justificatif");
    await v82AssertHover(page, page.locator("#personPageResearch [data-documentary-info-row]").first(),
      hoverReference, "consultation information");

    /* Tablette : mêmes alignements. */
    await page.setViewportSize({ width: 768, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator("#personPageResearch").scrollIntoViewIfNeeded();
    const tablet = await measureConsult();
    const tabletAxis = Math.abs((tablet.proof.chevron.left + tablet.proof.chevron.width / 2)
      - (tablet.info.chevron.left + tablet.info.chevron.width / 2));
    assert.ok(tabletAxis <= 2, `R95-B : axe des chevrons identique en tablette (${tabletAxis.toFixed(1)} px)`);
    assert.ok(tablet.proof.card.right - tablet.proof.chevron.right <= 24,
      `R95-B : chevron proche du bord en tablette (${(tablet.proof.card.right - tablet.proof.chevron.right).toFixed(1)} px)`);

    /* R95-B : le mode tablette de consultation commence exactement à 760 px;
       sous ce seuil, la grille mobile reste inchangée. */
    const columnsAt = async width => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const state = await measureConsult();
      return state.proof.columns.length;
    };
    assert.equal(await columnsAt(761), 3, "R95-B : grille de consultation active dès 761 px");
    assert.equal(await columnsAt(760), 3, "R95-B : disposition tablette activée dès 760 px");
    assert.equal(await columnsAt(759), 2, "R95-B : disposition mobile conservée à 759 px");

    /* Mobile : badge en bas à gauche, chevron à droite centré, sans débordement. */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mobile = await measureConsult();
    assert.equal(mobile.proof.columns.length, 2, "R95-B : la grille mobile à deux colonnes est conservée");
    assert.ok(mobile.proof.badge && mobile.proof.badge.top > mobile.proof.chevron.top,
      "R95-B : le badge reste en bas à gauche sur mobile");
    assert.ok(Math.abs((mobile.proof.chevron.top + mobile.proof.chevron.height / 2)
      - (mobile.proof.card.top + mobile.proof.card.height / 2)) <= 8,
      "R95-B : le chevron reste centré verticalement sur mobile");
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow320 <= 1, `R95-B : aucun débordement horizontal à 320 px (${overflow320}px)`);

    /* Mode modification : R95-B ne s'applique pas — grilles historiques. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const editState = await page.evaluate(() => {
      const parse = card => (getComputedStyle(card).gridTemplateColumns.match(/-?[\d.]+px/g) || []).map(parseFloat);
      const proof = document.querySelector("#personPageEditHost .person-detail-research-card--editing");
      const infoButton = document.querySelector('#personPageEditHost [data-assertion-edit="mission-assertion-a"]');
      const info = infoButton ? infoButton.closest("article") : null;
      const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        proofColumns: proof ? parse(proof) : null,
        infoColumns: info ? parse(info) : null,
        badgeColumn: rootFont * 4.5, actionColumn: rootFont * 6
      };
    });
    assert.ok(editState.proofColumns && editState.proofColumns.length === 3,
      "R95-B : la grille de modification reste à trois colonnes");
    assert.ok(Math.abs(editState.proofColumns[1] - editState.badgeColumn) <= 1,
      `R95-B : colonne badge du mode modification inchangée à 4,5 rem (${editState.proofColumns[1]} px)`);
    assert.ok(Math.abs(editState.proofColumns[2] - editState.actionColumn) <= 1,
      `R95-B : colonne action du mode modification inchangée à 6 rem (${editState.proofColumns[2]} px)`);
    assert.ok(editState.infoColumns && Math.abs(editState.infoColumns[1] - editState.badgeColumn) <= 1
      && Math.abs(editState.infoColumns[2] - editState.actionColumn) <= 1,
      `R95-B : la capsule d'information en modification conserve ses colonnes (${editState.infoColumns})`);

    /* R101 en modification : mêmes valeurs de référence que la consultation. */
    const editProof = page.locator('#personPageEditHost [data-remove-person-proof]').first()
      .locator('xpath=ancestor::article[contains(@class, "person-detail-research-card")][1]');
    const editInfo = page.locator('#personPageEditHost [data-assertion-edit="mission-assertion-a"]').first()
      .locator('xpath=ancestor::article[contains(@class, "person-detail-research-card")][1]');
    await v82AssertHover(page, editProof, hoverReference, "modification justificatif");
    await v82AssertHover(page, editInfo, hoverReference, "modification information");

    /* R106 : deux informations préparées dans le brouillon. */
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Première mention V82");
    await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Seconde mention V82");
    await v82FinishCollection(page);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 2,
      "R106 : deux capsules préparées sont présentes dans le brouillon");

    /* R106 : espacements réels — enregistré/brouillon, brouillon/brouillon et
       liste de justificatifs. */
    const measureGaps = () => page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const registered = [...block.querySelectorAll(".collected-info-list [data-documentary-info-row]")];
      const drafts = [...block.querySelectorAll(".person-detail-documentary-drafts [data-collected-item]")];
      const between = (first, second) => second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
      const proofList = document.querySelector("#personGenealogyEvidenceList .person-detail-research-list");
      return {
        registeredCount: registered.length, draftCount: drafts.length,
        registeredToDraft: registered.length && drafts.length
          ? between(registered[registered.length - 1], drafts[0]) : null,
        draftToDraft: drafts.length >= 2 ? between(drafts[0], drafts[1]) : null,
        proofGap: proofList ? getComputedStyle(proofList).gap : null
      };
    });
    const desktopGaps = await measureGaps();
    assert.equal(desktopGaps.registeredCount, 1, "R106 : une information est déjà enregistrée");
    assert.ok(Math.abs(desktopGaps.registeredToDraft - 8) <= 1,
      `R106 : 8 px entre l'information enregistrée et celle du brouillon (${desktopGaps.registeredToDraft.toFixed(1)} px)`);
    assert.ok(Math.abs(desktopGaps.draftToDraft - 8) <= 1,
      `R106 : 8 px entre deux capsules du brouillon (${desktopGaps.draftToDraft.toFixed(1)} px)`);
    assert.equal(desktopGaps.proofGap, "8px", "R106 : la liste de justificatifs garde l'écartement de 8 px");

    /* R101 en brouillon : mêmes valeurs de référence. */
    const draftCard = page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").first();
    await v82AssertHover(page, draftCard, hoverReference, "brouillon");

    /* Capture du survol de référence (le pointeur reste sur la capsule). */
    await v82Stamp(page, "V82-T1 SURVOL R101");
    await page.screenshot({ path: join(v82CaptureDir, "T1-survol-reference-v82.png"), animations: "disabled" });

    /* R106 en mobile : mêmes espacements réels (commun desktop/tablette/mobile). */
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mobileGaps = await measureGaps();
    assert.ok(Math.abs(mobileGaps.registeredToDraft - 8) <= 1,
      `R106 mobile : 8 px entre enregistré et brouillon (${mobileGaps.registeredToDraft.toFixed(1)} px)`);
    assert.ok(Math.abs(mobileGaps.draftToDraft - 8) <= 1,
      `R106 mobile : 8 px entre deux capsules du brouillon (${mobileGaps.draftToDraft.toFixed(1)} px)`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    /* Capture : dispositions de modification conservées + espacement 8 px. */
    await page.locator("#personPageEditHost [data-person-documentary-block]").scrollIntoViewIfNeeded();
    await v82Stamp(page, "V82-T1 MODIFICATION R106");
    await page.screenshot({ path: join(v82CaptureDir, "T1-capsules-personne-modification.png"), animations: "disabled" });

    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V82-T2 : suggestions guidées et conservation du type d'information (R105, R108)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 1280, height: 900 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    await v82PrepareCoveredDocuments(page);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await mkdir(v82CaptureDir, { recursive: true });
    await openCollection(page);
    await v82PickDocument(page, "mission-doc-a", "Acte de naissance synthétique");

    /* R105 : menu disponible dès qu'un modèle guidé s'applique. */
    const suggestions = await v82OpenSuggestions(page);
    assert.equal(await suggestions.count(), 1,
      "R105 : le menu de suggestions est rendu pour un type couvert");
    assert.equal(await page.locator("#personAttestationDialog [data-collected-suggestions-summary]").innerText(),
      "Suggestions pour cet acte", "R105 : titre « Suggestions pour cet acte » pour un modèle « -act »");
    assert.equal(await page.locator("[data-collected-suggest]").count(), 10,
      "R105 : les 10 suggestions de l'acte de naissance sont proposées");
    assert.equal(await page.locator('[data-collected-suggest="witnesses"]').count(), 1,
      "R105 : la suggestion « Témoins » du modèle de naissance est proposée");

    /* V83 R105 : même moteur, sélecteur mobile pleine largeur et choix guidé. */
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileSuggestion = page.locator("#personAttestationDialog [data-collected-suggestion-select]");
    assert.equal(await mobileSuggestion.isVisible(), true, "R105 mobile : le sélecteur guidé est visible");
    const mobileSuggestionSize = await mobileSuggestion.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element.parentElement);
      return {
        width: rect.width,
        height: rect.height,
        parentContentWidth: element.parentElement.clientWidth
          - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      };
    });
    assert.ok(mobileSuggestionSize.height >= 44, "R105 mobile : hauteur tactile minimale de 44 px");
    assert.ok(Math.abs(mobileSuggestionSize.width - mobileSuggestionSize.parentContentWidth) <= 1,
      "R105 mobile : sélecteur sur toute la largeur disponible");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1,
      "R105 mobile : aucun débordement horizontal");
    await mkdir(v83CaptureDir, { recursive: true });
    await page.screenshot({ path: join(v83CaptureDir, "T1-suggestions-mobile.png"), animations: "disabled" });
    await mobileSuggestion.selectOption("witnesses");
    await page.setViewportSize({ width: 1280, height: 900 });

    /* R108 : sélection de « Témoins » — type technique et libellé précis. */
    let templateState = await page.evaluate(() => window.__mission001.templateState());
    assert.deepEqual(
      { templateId: templateState.templateId, templateKey: templateState.templateKey, kind: templateState.kind },
      { templateId: "birth-act", templateKey: "witnesses", kind: "relationship" },
      "R108 : la suggestion est résolue depuis le modèle du document cible");
    assert.equal(await page.locator("[data-collected-kind-select]").count(), 0,
      "R108 : le type est fixé par la suggestion, sans sélecteur concurrent");
    assert.equal(await page.locator(".collected-field--kind strong").innerText(), "Témoins",
      "R108 : le libellé précis est présenté au relevé");
    await v82Stamp(page, "V82-T2 SUGGESTIONS TEMOIN R105-R108");
    await page.screenshot({ path: join(v82CaptureDir, "T2-suggestions-temoin.png"), animations: "disabled" });

    /* R105 : changement de document — suggestions actualisées, sans résidu. */
    await v82PickDocument(page, "mission-short-type", "Acte court");
    templateState = await page.evaluate(() => window.__mission001.templateState());
    assert.equal(templateState.templateId, "marriage-act", "R105 : le modèle suit le document cible (mariage)");
    assert.equal(templateState.templateKey, "witnesses",
      "R105 : la suggestion commune aux deux actes reste valide après le changement");
    assert.equal(await page.locator("[data-collected-suggest]").count(), 8,
      "R105 : les suggestions du modèle de mariage remplacent celles du document précédent");
    assert.equal(await page.locator("#personAttestationDialog [data-collected-suggestions-summary]").innerText(),
      "Suggestions pour cet acte", "R105 : le titre reste celui du modèle « -act »");

    await v82PickDocument(page, "mission-doc-b", "Registre synthétique");
    templateState = await page.evaluate(() => window.__mission001.templateState());
    assert.equal(templateState.templateId, "military-document", "R105 : le modèle militaire est résolu");
    assert.equal(templateState.templateKey, "",
      "R105 : la suggestion du document précédent n'est pas conservée");
    assert.equal(templateState.kind, "",
      "R105 : le type technique lié à la suggestion précédente n'est pas conservé non plus");
    assert.equal(await page.locator('[data-collected-suggest="witnesses"]').count(), 0,
      "R105 : aucune suggestion résiduelle du document précédent");
    assert.equal(await page.locator("[data-collected-suggest]").count(), 14,
      "R105 : les 14 suggestions du document militaire sont proposées");
    assert.equal(await page.locator("#personAttestationDialog [data-collected-suggestions-summary]").innerText(),
      "Suggestions pour ce document", "R105 : titre « Suggestions pour ce document » pour un modèle « document »");
    assert.equal(await page.locator("[data-collected-kind-select]").count(), 1,
      "R105 : le choix de type reste disponible (collecte libre possible)");
    assert.equal(await page.locator('[data-collected-kind-select] option[value="free-text"]').count(), 1,
      "R105 : « Autre information » reste proposée");

    /* R105 : document sans modèle — absence légitime, collecte libre sans erreur. */
    await v82PickDocument(page, "mission-short-no-type", "Titre court");
    assert.equal(await page.locator("#personAttestationDialog details[data-collected-suggestions]").count(), 0,
      "R105 : pas de menu de suggestions pour un type sans modèle (absence légitime)");
    await page.locator("[data-collected-kind-select]").selectOption("free-text");
    await page.locator("[data-collected-field='freeLabel']").fill("Mention libre V82");
    await page.locator("[data-collected-field='literalValue']").fill("Valeur libre V82");
    assert.equal(await page.locator("[data-collection-next]").isEnabled(), true,
      "R105 : la collecte libre reste disponible sans modèle guidé");
    await page.locator("[data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelectorAll("#personPageEditHost [data-person-documentary-block] [data-collected-item]").length >= 1);
    assert.ok((await v82DraftLabels(page)).includes("Mention libre V82"),
      "R105 : l'information libre est préparée sans modèle, sans erreur");

    /* R105 : retour au document couvert d'origine — les suggestions reviennent,
       même si l'état de collecte du document avait été créé avant la résolution
       de son type (le type réel reste la source et l'ajout guidé s'aligne). */
    assert.equal(await page.evaluate(() => window.__mission001.staleCollectionState("mission-doc-a")), true,
      "R105 : état de collecte mis en situation, sans modèle attaché");
    await v82OpenRecord(page);
    await page.locator("[data-collected-field='originDocumentId']").selectOption("mission-doc-a");
    assert.equal(await page.locator("#personAttestationDialog [data-collected-suggestions-summary]").innerText(),
      "Suggestions pour cet acte", "R105 : les suggestions reviennent avec le document cible d'origine");
    assert.equal(await page.locator("[data-collected-suggest]").count(), 10,
      "R105 : le menu reste disponible même avec un état créé avant la résolution du type");
    await v82OpenSuggestions(page);
    assert.equal(await page.locator('[data-collected-suggest="witnesses"]').count(), 1,
      "R105 : la suggestion « Témoins » est de nouveau proposée");

    /* R108 : ajout de « Témoins » — le libellé précis traverse le brouillon. */
    await page.locator('[data-collected-suggest="witnesses"]').click();
    await page.locator("[data-collected-field='literalValue']").fill("Luigi Verdi");
    assert.equal(await page.locator("[data-collection-next]").isEnabled(), true,
      "R108 : la suggestion est ajoutable");
    await page.locator("[data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelectorAll("#personPageEditHost [data-person-documentary-block] [data-collected-item]").length >= 2);
    assert.ok((await v82DraftLabels(page)).includes("Témoins"),
      "R108 : le brouillon présente « Témoins », pas le type générique");

    /* R108 : deuxième suggestion de type relationship — « Déclarants ». Le
       document d'origine est repris explicitement après le précédent ajout
       (le composer re-défaut sur le dernier document sélectionné). */
    await v82OpenRecord(page);
    await page.locator("[data-collected-field='originDocumentId']").selectOption("mission-doc-a");
    await v82OpenSuggestions(page);
    await page.locator('[data-collected-suggest="declarants"]').click();
    assert.equal(await page.locator(".collected-field--kind strong").innerText(), "Déclarants",
      "R108 : deuxième suggestion de type relationship — « Déclarants » préservé");
    await page.locator("[data-collected-field='literalValue']").fill("Carlo Bianchi");
    await page.locator("[data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelectorAll("#personPageEditHost [data-person-documentary-block] [data-collected-item]").length >= 3);

    /* R108 : suggestion de type date — type, valeur et date conservés. */
    await v82OpenRecord(page);
    await page.locator("[data-collected-field='originDocumentId']").selectOption("mission-doc-a");
    await v82OpenSuggestions(page);
    await page.locator('[data-collected-suggest="birth-date-place"]').click();
    await page.locator('[data-collected-date-type="event"]').selectOption("year");
    await page.locator('[data-collected-date-value="event"]').fill("1890");
    assert.equal(await page.locator("[data-collection-next]").isEnabled(), true,
      "R108 : la suggestion de date est ajoutable avec sa date saisie");
    await page.locator("[data-collection-next]").click();
    await page.waitForFunction(() =>
      document.querySelectorAll("#personPageEditHost [data-person-documentary-block] [data-collected-item]").length >= 4);

    const draftLabels = (await v82DraftLabels(page)).sort();
    assert.deepEqual(draftLabels, ["Date de naissance", "Déclarants", "Mention libre V82", "Témoins"].sort(),
      "R108 : le brouillon présente exactement les libellés relevés");

    await v82FinishCollection(page);

    /* R107 : enregistrement réel — affichage immédiat, sans rechargement. */
    await page.evaluate(() => { window.__v82NoReload = "avant-enregistrement"; });
    await page.evaluate(() => { window.__mission001.deliverAssertionSnapshots = true; });
    const preSaveState = await page.evaluate(() => window.__mission001.collectionChangeState());
    await page.locator("#savePersonBtn").click();
    try {
      await page.waitForFunction(() => {
        const labels = [...document.querySelectorAll("#personPageResearch [data-documentary-info-row] .documentary-fact-label")];
        return labels.some(node => node.textContent === "Témoins");
      }, null, { timeout: 20000 });
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        writes: window.__mission001.collectionWrites.length,
        editing: window.__mission001.debugDraftItems().editing,
        step: window.__mission001.context().step,
        toast: document.getElementById("toastMessage")?.textContent || "",
        hostHidden: document.getElementById("personPageEditHost").hidden,
        labels: [...document.querySelectorAll("#personPageResearch [data-documentary-info-row] .documentary-fact-label")].map(node => node.textContent),
        records: window.__mission001.collectedAssertionRecords()
      }));
      throw new Error(`diagnostic R107 pre=${JSON.stringify(preSaveState)} post=${JSON.stringify(diagnostic)} — ${error.message}`);
    }
    assert.equal(await page.evaluate(() => window.__v82NoReload), "avant-enregistrement",
      "R107 : la page n'a pas été rechargée — l'information est affichée par le rafraîchissement du rendu");
    const consultLabels = await v82ConsultLabels(page);
    assert.ok(consultLabels.includes("Témoins") && consultLabels.includes("Déclarants"),
      `R108 : la consultation présente les libellés relevés (${consultLabels.join(" | ")})`);
    assert.ok(consultLabels.includes("Date de naissance"),
      `R108 : la date conserve son intitulé précis en consultation (${consultLabels.join(" | ")})`);
    assert.equal(consultLabels.includes("Lien familial"), false,
      "R108 : aucune requalification d'un témoin en lien familial");
    assert.equal(await page.locator("#personPageResearch").getByText("Préparée dans le brouillon").count(), 0,
      "R107 : plus aucune mention « Préparée dans le brouillon » en consultation");
    assert.equal(await page.locator("#personPageResearch [data-documentary-info-row]")
      .filter({ hasText: "Luigi Verdi" }).count(), 1,
      "R107 : aucune information en double après enregistrement");
    const records = await page.evaluate(() => window.__mission001.collectedAssertionRecords());
    assert.equal(records.heads.length, 5,
      `R107 : un en-tête par information, sans doublon (${records.heads.length})`);
    assert.equal(records.revisions.length, 5,
      `R107 : une révision par information, sans révision supplémentaire (${records.revisions.length})`);
    const temoin = records.collected.find(entry => entry.infoLabel === "Témoins");
    assert.ok(temoin, "R108 : l'information enregistrée porte l'intitulé « Témoins »");
    assert.equal(temoin.kind, "relationship", "R108 : le type technique relationship est conservé");
    assert.equal(temoin.documentId, "mission-doc-a", "R107/R108 : le document d'origine est conservé");
    assert.deepEqual(temoin.subjectPersonIds, ["mission-person"],
      "R108 : les associations de sujets sont conservées");
    assert.equal(temoin.referenceDocumentId, "mission-doc-a", "R108 : la référence de provenance est conservée");
    assert.equal(temoin.state, "active", "R107 : l'information est active");
    assert.equal(temoin.literalValue, "Luigi Verdi", "R108 : la valeur relevée est conservée");

    await v82Stamp(page, "V82-T2 APRES ENREGISTREMENT R107-R108");
    await page.evaluate(() => document.getElementById("personPageResearch")
      ?.scrollIntoView({ block: "start", behavior: "instant" }));
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(v82CaptureDir, "T2-personne-apres-enregistrement.png"), animations: "disabled" });
    await page.screenshot({ path: join(v83CaptureDir, "T1-intitule-date-apres-enregistrement.png"), animations: "disabled" });

    /* Cohérence : fiche Document puis espace Recherches. */
    assert.equal(await page.evaluate(() => window.__mission001.showDocumentDetail("mission-doc-a")), true,
      "R108 : la fiche Document s'ouvre pour la vérification croisée");
    await page.waitForFunction(() => !document.getElementById("documentDetailView").hidden);
    const documentLabels = await page
      .locator("#viewerDocumentDetailsContent [data-documentary-info-row] .documentary-fact-label").allInnerTexts();
    assert.ok(documentLabels.includes("Témoins") && documentLabels.includes("Déclarants"),
      `R108 : la fiche Document présente les mêmes libellés (${documentLabels.join(" | ")})`);
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.waitForFunction(() => !document.getElementById("genealogyView").hidden);
    assert.equal(await page.locator('[data-research-count="informations"]').innerText(), "5",
      "R107 : le compteur de l'espace Recherches reflète les 5 informations actives");
    const workspaceLabels = await page.locator(".research-information-list [data-documentary-info-row] strong").allInnerTexts();
    assert.ok(workspaceLabels.includes("Témoins"),
      `R108 : l'espace Recherches présente « Témoins » (${workspaceLabels.join(" | ")})`);

    /* Réouverture en modification : libellé et intitulé conservés. */
    await page.evaluate(() => window.__mission001.showDirectory());
    await openPerson(page);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const editTemoin = page.locator('#personPageEditHost [data-documentary-info-row]')
      .filter({ hasText: "Témoins" });
    assert.equal(await editTemoin.count(), 1, "R108 : l'information est présente en modification");
    assert.equal(await editTemoin.locator(".documentary-fact-label").innerText(), "Témoins",
      "R108 : la modification présente le libellé relevé");
    await editTemoin.locator('[data-assertion-edit]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    assert.equal(await page.locator("#personAttestationDialog .card-meta")
      .filter({ hasText: "Intitulé conservé : Témoins" }).count(), 1,
      "R108 : le formulaire de révision affiche l'intitulé précis conservé");
    await page.locator("#closePersonAttestationDialogBtn").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    /* Vérification après actualisation : même résultat. */
    const beforeReload = await v82ConsultLabels(page);
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window.__authReadyForMission001);
    await page.evaluate(() => window.__mission001.seed());
    await openPerson(page);
    const afterReload = await v82ConsultLabels(page);
    assert.deepEqual(afterReload, beforeReload,
      "R108 : la consultation après actualisation est strictement identique");

    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V82-T3 : enregistrement du brouillon, actualisation immédiate et espacements (R106, R107, R103)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 1280, height: 900 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    await mkdir(v82CaptureDir, { recursive: true });

    /* Annuler : une information uniquement préparée est abandonnée. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Mention à abandonner");
    await v82FinishCollection(page);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 1,
      "R107 (Annuler) : la mention préparée apparaît dans le brouillon");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personPageResearch").getByText("Mention à abandonner").count(), 0,
      "R107 (Annuler) : aucune information non enregistrée n'apparaît comme enregistrée");
    assert.match(await page.locator("#personPageResearch").innerText(), /Mention synthétique/,
      "R107 (Annuler) : l'information préexistante est conservée");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0,
      "R107 (Annuler) : aucune écriture lors de l'abandon du brouillon");

    /* R106 + justificatif du mécanisme commun : une révision de justificatif
       préparée puis deux informations dans le brouillon. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await page.locator('#personPageEditHost button[data-edit-genealogy-proof="mission-proof-a"]').click();
    await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
    await page.locator("#journeyDateYear").fill("1900");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.locator('#personAttestationDialog [data-collection-step="summary"]').click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 0,
      "R107 : la révision du justificatif reste préparée, sans écriture avant Enregistrer");
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Première information V82");
    await page.locator('#personAttestationDialog [data-collection-step="documents"]').click();
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Seconde information V82");
    await v82FinishCollection(page);

    /* R103 : regroupement Recherches conservé (non-régression V81) — en
       desktop, le bloc rejoint la carte inline Recherches qui contient le
       conteneur ; l'invariant structural est l'absence de contenu après le
       bandeau Annuler / Enregistrer (la preuve mobile complète reste portée
       par le test V81-T2). */
    const structure = await page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      const evidence = document.getElementById("personGenealogyEvidenceSection");
      return {
        blockInResearchSurface: Boolean(block
          && (block.closest("#personGenealogyEvidenceSection") || block.closest(".person-page-inline-research-card"))),
        evidenceInResearchSurface: Boolean(evidence
          && (evidence.closest(".person-page-inline-research-card") || evidence.closest("#personPageEditHost"))),
        blockBeforeActions: Boolean(block && actions
          && !(actions.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING))
      };
    });
    assert.equal(structure.blockInResearchSurface, true,
      "R103 : les informations, enregistrées ou préparées, restent dans la surface Recherches");
    assert.equal(structure.evidenceInResearchSurface, true,
      "R103 : le conteneur de justificatifs reste dans la surface Recherches");
    assert.equal(structure.blockBeforeActions, true,
      "R103 : aucun contenu de Recherches n'est après le bandeau Annuler / Enregistrer");

    /* R106 : espacements réels en modification (desktop). */
    const measureGaps = () => page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const registered = [...block.querySelectorAll(".collected-info-list [data-documentary-info-row]")];
      const drafts = [...block.querySelectorAll(".person-detail-documentary-drafts [data-collected-item]")];
      const between = (first, second) => second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
      const proofList = document.querySelector("#personGenealogyEvidenceList .person-detail-research-list");
      return {
        registeredCount: registered.length, draftCount: drafts.length,
        registeredToDraft: registered.length && drafts.length
          ? between(registered[registered.length - 1], drafts[0]) : null,
        draftToDraft: drafts.length >= 2 ? between(drafts[0], drafts[1]) : null,
        proofGap: proofList ? getComputedStyle(proofList).gap : null
      };
    });
    const desktopGaps = await measureGaps();
    assert.equal(desktopGaps.registeredCount, 1, "R106 : une information est déjà enregistrée");
    assert.equal(desktopGaps.draftCount, 2, "R106 : deux capsules préparées dans le brouillon");
    assert.ok(Math.abs(desktopGaps.registeredToDraft - 8) <= 1,
      `R106 : 8 px entre l'information enregistrée et celle du brouillon (${desktopGaps.registeredToDraft.toFixed(1)} px)`);
    assert.ok(Math.abs(desktopGaps.draftToDraft - 8) <= 1,
      `R106 : 8 px entre deux capsules du brouillon (${desktopGaps.draftToDraft.toFixed(1)} px)`);
    assert.equal(desktopGaps.proofGap, "8px", "R106 : la liste de justificatifs garde l'écartement de 8 px");
    await page.locator("#personPageEditHost [data-person-documentary-block]").scrollIntoViewIfNeeded();
    await v82Stamp(page, "V82-T3 ESPACEMENT R106");
    await page.screenshot({ path: join(v82CaptureDir, "T3-espacement-enregistre-brouillon.png"), animations: "disabled" });

    /* R106 en mobile + CTA (R103) : mêmes espacements, dernière capsule
       entièrement accessible au-dessus du bandeau. */
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mobileGaps = await measureGaps();
    assert.ok(Math.abs(mobileGaps.registeredToDraft - 8) <= 1,
      `R106 mobile : 8 px entre enregistré et brouillon (${mobileGaps.registeredToDraft.toFixed(1)} px)`);
    assert.ok(Math.abs(mobileGaps.draftToDraft - 8) <= 1,
      `R106 mobile : 8 px entre deux capsules du brouillon (${mobileGaps.draftToDraft.toFixed(1)} px)`);
    await page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      block?.scrollIntoView({ block: "center", behavior: "instant" });
    });
    await page.waitForTimeout(300);
    const mobileAccess = await page.evaluate(() => {
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      return {
        bottom: block.getBoundingClientRect().bottom,
        bandTop: actions.getBoundingClientRect().top
      };
    });
    assert.ok(mobileAccess.bottom <= mobileAccess.bandTop + 1,
      `R103 mobile : la dernière capsule reste au-dessus du bandeau (${mobileAccess.bottom.toFixed(0)} vs ${mobileAccess.bandTop.toFixed(0)})`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    /* R107 : enregistrement réel — affichage immédiat, sans rechargement. */
    await page.evaluate(() => { window.__v82NoReload = "avant-enregistrement"; });
    await page.evaluate(() => { window.__mission001.deliverAssertionSnapshots = true; });
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0,
      "R107 : aucune écriture avant la validation de la fiche");
    const urlBeforeSave = page.url();
    await page.locator("#savePersonBtn").click();
    try {
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll("#personPageResearch [data-documentary-info-row]")];
        return rows.some(row => row.textContent.includes("Première information V82"));
      }, null, { timeout: 20000 });
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        writes: window.__mission001.collectionWrites.length,
        proofRevisionWrites: window.__mission001.proofRevisionWrites.length,
        editing: window.__mission001.debugDraftItems().editing,
        toast: document.getElementById("toastMessage")?.textContent || "",
        hostHidden: document.getElementById("personPageEditHost").hidden,
        labels: [...document.querySelectorAll("#personPageResearch [data-documentary-info-row]")].map(node => node.textContent),
        records: window.__mission001.collectedAssertionRecords()
      }));
      throw new Error(`diagnostic R107 T3 ${JSON.stringify(diagnostic)} — ${error.message}`);
    }
    assert.equal(await page.evaluate(() => window.__v82NoReload), "avant-enregistrement",
      "R107 : la page n'a pas été rechargée — l'information est affichée par le rafraîchissement du rendu");
    assert.equal(page.url(), urlBeforeSave, "R107 : l'adresse reste stable, la page n'a pas été rechargée");
    const consultRows = await page.locator("#personPageResearch [data-documentary-info-row]").allInnerTexts();
    assert.ok(consultRows.some(text => text.includes("Première information V82"))
      && consultRows.some(text => text.includes("Seconde information V82")),
      `R107 : les deux informations enregistrées sont visibles immédiatement (${consultRows.join(" | ")})`);
    assert.equal(await page.locator("#personPageResearch").getByText("Préparée dans le brouillon").count(), 0,
      "R107 : plus aucune mention « Préparée dans le brouillon » en consultation");
    assert.equal(await page.locator("#personPageResearch [data-documentary-info-row]")
      .filter({ hasText: "Première information V82" }).count(), 1,
      "R107 : aucun doublon pour la première information");
    assert.equal(await page.locator("#personPageResearch [data-documentary-info-row]")
      .filter({ hasText: "Seconde information V82" }).count(), 1,
      "R107 : aucun doublon pour la seconde information");
    assert.match(await page.locator("#personPageResearch").innerText(), /Mention synthétique/,
      "R107 : l'information préexistante est conservée");
    /* Mécanisme commun du justificatif : la révision préparée est persistée et
       affichée dans la même séquence d'enregistrement, sans rechargement. */
    assert.equal(await page.evaluate(() => window.__mission001.proofRevisionWrites.length), 1,
      "R107 : la révision du justificatif est enregistrée avec la fiche");
    await page.evaluate(() => window.__mission001.deliverProofSnapshot());
    await page.locator("#personPageResearch").getByText("1900", { exact: false })
      .waitFor({ state: "visible", timeout: 15000 });
    assert.match(await page.locator("#personPageResearch").innerText(), /1900/,
      "R107 : le justificatif révisé est visible immédiatement, comme les informations");
    const records = await page.evaluate(() => window.__mission001.collectedAssertionRecords());
    assert.equal(records.heads.length, 3,
      `R107 : l'information préexistante et les deux nouvelles sont présentes, sans doublon (${records.heads.length})`);
    assert.equal(records.revisions.length, 3,
      `R107 : aucune révision supplémentaire injustifiée (${records.revisions.length})`);
    for (const entry of records.collected) {
      assert.equal(entry.documentId, "mission-doc-a", `R107 : document d'origine conservé pour ${entry.id}`);
      assert.deepEqual(entry.subjectPersonIds, ["mission-person"],
        `R107 : associations de sujets conservées pour ${entry.id}`);
    }
    await v82Stamp(page, "V82-T3 APRES SANS RECHARGEMENT R107");
    await page.evaluate(() => document.getElementById("personPageResearch")
      ?.scrollIntoView({ block: "start", behavior: "instant" }));
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(v82CaptureDir, "T3-apres-enregistrement-sans-rechargement.png"), animations: "disabled" });

    /* Compteur de l'espace Recherches. */
    await page.evaluate(() => window.__mission001.showResearchHome());
    await page.waitForFunction(() => !document.getElementById("genealogyView").hidden);
    assert.equal(await page.locator('[data-research-count="informations"]').innerText(), "3",
      "R107 : le compteur de l'espace Recherches reflète les 3 informations actives");

    /* Réouverture en modification : espacement entre deux enregistrées, plus
       aucun état « Préparée dans le brouillon ». */
    await page.evaluate(() => window.__mission001.showDirectory());
    await openPerson(page);
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    const registeredGaps = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("#personPageEditHost .collected-info-list [data-documentary-info-row]")];
      const between = (first, second) => second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
      return { count: rows.length, gaps: rows.slice(1).map((row, index) => between(rows[index], row)) };
    });
    assert.equal(registeredGaps.count, 3,
      `R106 : les trois informations enregistrées sont présentées en modification (${registeredGaps.count})`);
    for (const gap of registeredGaps.gaps) {
      assert.ok(Math.abs(gap - 8) <= 1, `R106 : 8 px entre deux informations enregistrées (${gap.toFixed(1)} px)`);
    }
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block] [data-collected-item]").count(), 0,
      "R107 : plus aucun état « Préparée dans le brouillon » après enregistrement");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);

    /* Échec d'enregistrement simulé : comportement d'erreur existant conservé. */
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Mention en échec");
    await v82FinishCollection(page);
    const writesBeforeFailure = await page.evaluate(() => window.__mission001.collectionWrites.length);
    assert.equal(writesBeforeFailure, 1, "R107 : une seule écriture de collecte avant l'échec simulé");
    await page.evaluate(() => { window.__mission001.failNextRegistration = true; });
    await page.locator("#savePersonBtn").click();
    await page.waitForFunction(() =>
      (document.getElementById("toastMessage")?.textContent || "").includes("Enregistrement partiel"),
    null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1,
      "R107 (échec) : l'échec simulé ne compte aucune écriture réussie");
    assert.equal(await page.locator("#personPageEditHost").isVisible(), true,
      "R107 (échec) : la fiche reste en modification après l'échec");
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block]")
      .getByText("Préparée dans le brouillon").count(), 1,
      "R107 (échec) : le brouillon n'est jamais présenté comme enregistré");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personPageResearch").getByText("Mention en échec").count(), 0,
      "R107 (échec) : aucune information en échec n'apparaît en consultation");
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 1,
      "R107 (échec) : aucune écriture supplémentaire après l'abandon");
    const finalRecords = await page.evaluate(() => {
      const records = window.__mission001.collectedAssertionRecords();
      return { heads: records.heads.length, revisions: records.revisions.length };
    });
    assert.deepEqual(finalRecords, { heads: 3, revisions: 3 },
      "R107 (échec) : les informations enregistrées sont conservées, sans révision ajoutée");

    /* Contrôles responsive légers en consultation. */
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${width}px : aucun débordement horizontal (${overflow}px)`);
    }

    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V83-T2 : premier brouillon dans Recherches initialement vide (R103)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 375, height: 812 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    for (const [label, configuration] of [
      ["vide", { proofs: false, assertions: false }],
      ["justificatifs seulement", { proofs: true, assertions: false }],
      ["informations seulement", { proofs: false, assertions: true }],
      ["les deux catégories", { proofs: true, assertions: true }]
    ]) {
      await page.evaluate(configuration => window.__mission001.configureResearchCombination(configuration), configuration);
      const state = await page.evaluate(() => ({
        researchContainers: document.querySelectorAll("#personPageResearch").length,
        proofHeading: [...document.querySelectorAll("#personPageResearch h4")].some(node => node.textContent === "Justificatifs"),
        documentaryBlock: Boolean(document.querySelector("#personPageResearch [data-person-documentary-block]"))
      }));
      assert.equal(state.researchContainers, 1, `R103 (${label}) : conteneur Recherches unique`);
      assert.equal(state.proofHeading, configuration.proofs, `R103 (${label}) : rubrique Justificatifs selon contenu`);
      assert.equal(state.documentaryBlock, configuration.assertions, `R103 (${label}) : rubrique Informations selon contenu`);
    }
    await page.evaluate(() => window.__mission001.configureResearchCombination({ proofs: false, assertions: false }));
    await page.locator("#personPageEditBtn").click();
    await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.locator("#personPageEditHost [data-person-documentary-block]").count(), 0,
      "R103 : une rubrique vide ne crée pas de bloc documentaire superflu");

    await openCollection(page);
    await addInformation(page, "mission-doc-a", "Acte de naissance synthétique", "Premier brouillon mobile V83");
    await page.locator("#personAttestationDialog [data-collection-step='summary']").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const placement = await page.evaluate(() => {
      const evidence = document.getElementById("personGenealogyEvidenceSection");
      const block = document.querySelector("#personPageEditHost [data-person-documentary-block]");
      const add = document.getElementById("genealogyProposeProofForPersonBtn");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      const title = evidence?.querySelector(":scope > h4");
      const infoHeading = block?.querySelector(":scope > h4");
      const firstCapsule = block?.querySelector(".person-detail-research-card--info");
      const bounds = node => {
        const rect = node?.getBoundingClientRect();
        return rect ? { top: rect.top, bottom: rect.bottom } : null;
      };
      const titleBounds = bounds(title);
      const infoBounds = bounds(infoHeading);
      const capsuleBounds = bounds(firstCapsule);
      return {
        inEvidence: Boolean(block?.closest("#personGenealogyEvidenceSection")),
        beforeAdd: Boolean(block && add && (block.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING)),
        beforeActions: Boolean(block && actions && (block.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)),
        noDuplicate: document.querySelectorAll("#personPageEditHost [data-person-documentary-block]").length === 1,
        afterCta: Boolean(evidence && actions && (evidence.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)),
        titleToInfo: titleBounds && infoBounds ? infoBounds.top - titleBounds.bottom : null,
        infoToCapsule: infoBounds && capsuleBounds ? capsuleBounds.top - infoBounds.bottom : null,
        proofHeading: Boolean(evidence?.querySelector(".mini-docs > .person-detail-research-group-title"))
      };
    });
    assert.deepEqual(placement, {
      inEvidence: true, beforeAdd: true, beforeActions: true, noDuplicate: true, afterCta: true,
      titleToInfo: 16, infoToCapsule: 8, proofHeading: false
    }, "R103 : le premier brouillon reste dans l’unique conteneur Recherches avant Ajouter et les CTA");
    await page.evaluate(() => document.getElementById("personPageEditHost [data-person-documentary-block]")
      ?.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: join(v83CaptureDir, "T2-premier-brouillon-mobile.png"), animations: "disabled" });

    await page.locator('#personPageEditHost [data-person-documentary-block] [data-collected-remove]').click();
    await page.waitForFunction(() => !document.querySelector("#personPageEditHost [data-person-documentary-block]"));
    const emptyResearchText = await page.locator("#personGenealogyEvidenceList").innerText();
    assert.match(emptyResearchText, /Aucune preuve/,
      `R103 : retirer le dernier brouillon rétablit l’état vide (${emptyResearchText})`);

    /* Premier justificatif préparé après retour à la rubrique vide. */
    await openCollection(page);
    await selectDocument(page, "mission-doc-a", "Acte de naissance synthétique");
    await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
    await page.locator('[data-collected-action="justify"]').click();
    await page.locator("#journeyAssociationSubjectSearch").click();
    await page.locator('#journeySubjectResults [data-journey-subject-pick]').first().click();
    await page.locator("#journeyAssociationType").selectOption("birth");
    await page.locator("#journeyAssociationFact").selectOption("fact~person~mission-person~birth.date");
    await page.locator('[data-journey-date-type="year"]:visible').first().click();
    await page.locator("#journeyDateYear:visible").first().fill("1910");
    await page.locator("#personAttestationDialog [data-collection-next]").click();
    await page.waitForFunction(() => document.querySelectorAll("#collectionInformations .collected-item--justification").length >= 1);
    await page.locator("#personAttestationDialog [data-collection-step='summary']").click();
    await page.locator("#personAttestationDialog [data-journey-attestation-save]").click();
    await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
    const firstProofPlacement = await page.evaluate(() => {
      const evidence = document.getElementById("personGenealogyEvidenceSection");
      const card = evidence?.querySelector(".person-detail-research-card--proof");
      const add = document.getElementById("genealogyProposeProofForPersonBtn");
      const actions = document.querySelector("#personPageEditHost .person-actions");
      return {
        cardInResearch: Boolean(card),
        beforeAdd: Boolean(card && add && (card.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING)),
        beforeActions: Boolean(card && actions && (card.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING)),
        noDocumentaryBlock: !document.querySelector("#personPageEditHost [data-person-documentary-block]")
      };
    });
    assert.deepEqual(firstProofPlacement, {
      cardInResearch: true, beforeAdd: true, beforeActions: true, noDocumentaryBlock: true
    }, "R103 : le premier justificatif préparé rejoint le conteneur Recherches vide");
    await page.locator('#personPageEditHost [data-close="personDialog"]').click();
    await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    assert.equal(await page.evaluate(() => window.__mission001.collectionWrites.length), 0,
      "R103 : l’annulation après retrait ne persiste aucune information");
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V84-T1 : espacements visibles des rubriques Recherches (R110)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const r110CaptureDir = v83CaptureDir.replace("mission-001o", "mission-001q");
    await mkdir(r110CaptureDir, { recursive: true });
    const setup = await v81SetupPage(browser, server, { width: 375, height: 812 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    const combinations = [
      ["justificatifs-seuls", { proofs: true, assertions: false }],
      ["informations-seules", { proofs: false, assertions: true }],
      ["deux-rubriques", { proofs: true, assertions: true }],
      ["aucune-rubrique", { proofs: false, assertions: false }]
    ];
    const baselineStyleText = `
      .person-detail-documentary-block { margin-top: 16px !important; }
      #personPageResearchTitle { margin-bottom: 12px !important; }
      .person-page-edit-host #personGenealogyEvidenceSection > h4 { margin: 0 0 9px !important; }
      .person-page-edit-host #personGenealogyEvidenceSection > .mini-docs:empty { display: grid !important; }
      @media (min-width: 961px) {
        .person-page-edit-host .person-page-inline-research-card > #personGenealogyEvidenceSection:has(> .mini-docs:empty) { display: block !important; }
        .person-page-edit-host .person-page-inline-research-card > #personGenealogyEvidenceSection {
          margin-top: 4px !important; padding: 15px 0 0 !important;
          border: 0 !important; border-top: 1px solid #eee6d9 !important;
        }
        .person-page-edit-host .person-page-inline-research-card > .person-page-inline-section-header { align-items: center !important; }
      }
    `;
    const spacingComparisons = [];
    const measure = mode => page.evaluate(mode => {
      const visible = node => Boolean(node && node.getClientRects().length);
      const box = node => {
        if (!visible(node)) return null;
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      };
      const edit = mode === "edit";
      const title = edit
        ? (document.querySelector(".person-page-inline-research-card .person-page-inline-section-header > h3[data-person-inline-heading]")
          || document.querySelector("#personGenealogyEvidenceSection > h4"))
        : document.querySelector("#personPageResearchTitle");
      const proofHeading = edit
        ? document.querySelector("#personGenealogyEvidenceSection .mini-docs > .person-detail-research-group-title")
        : document.querySelector("#personPageResearch .person-detail-research-group > .person-detail-research-group-title");
      const infoHeading = edit
        ? document.querySelector("#personPageEditHost [data-person-documentary-block] > h4")
        : document.querySelector("#personPageResearch [data-person-documentary-block] > h4");
      const proofCards = [...document.querySelectorAll(edit
        ? "#personGenealogyEvidenceSection .mini-docs > .person-detail-research-list .person-detail-research-card--proof:not(.person-detail-research-card--info)"
        : "#personPageResearch > .person-detail-research-group .person-detail-research-list .person-detail-research-card--proof:not(.person-detail-research-card--info)")].filter(visible);
      const infoCards = [...document.querySelectorAll(edit
        ? "#personPageEditHost [data-documentary-info-row]"
        : "#personPageResearch [data-documentary-info-row]")].filter(visible);
      const firstHeading = visible(proofHeading) ? proofHeading : infoHeading;
      const firstCard = visible(proofHeading) ? proofCards[0] : infoCards[0];
      const cardGaps = cards => cards.slice(1).map((card, index) =>
        box(card).top - box(cards[index]).bottom);
      const researchRoot = edit
        ? document.querySelector(".person-page-inline-research-card") || document.querySelector("#personGenealogyEvidenceSection")
        : document.querySelector("#personPageResearch");
      const cardsBeforeInfo = [...(researchRoot?.querySelectorAll(".person-detail-research-card:not(.person-detail-research-card--info)") || [])]
        .filter(card => visible(card) && infoHeading
          && (infoHeading.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING));
      const allListGaps = [...(researchRoot?.querySelectorAll(".person-detail-research-list") || [])].flatMap(list => {
        const cards = [...list.children].filter(card => card.matches(".person-detail-research-card") && visible(card));
        return cardGaps(cards);
      });
      const gap = (lower, upper) => box(lower) && box(upper) ? box(upper).top - box(lower).bottom : null;
      const titleBox = box(title);
      const headingBox = box(firstHeading);
      const capsuleBox = box(firstCard);
      return {
        mode,
        headings: { title: title?.textContent?.trim() || "", proof: visible(proofHeading), info: visible(infoHeading) },
        titleToFirstHeading: titleBox && headingBox ? headingBox.top - titleBox.bottom : null,
        firstHeadingToCapsule: headingBox && capsuleBox ? capsuleBox.top - headingBox.bottom : null,
        proofToInfo: visible(proofHeading) && visible(infoHeading)
          ? gap(cardsBeforeInfo.at(-1), infoHeading) : null,
        proofCardGaps: cardGaps(proofCards),
        infoCardGaps: cardGaps(infoCards),
        allListGaps,
        emptyState: edit
          ? Boolean(document.querySelector("#personGenealogyEvidenceSection .empty-state"))
          : Boolean(document.querySelector("#personPageResearch .empty-state")),
        documentBlockCount: document.querySelectorAll(edit
          ? "#personPageEditHost [data-person-documentary-block]"
          : "#personPageResearch [data-person-documentary-block]").length,
        horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
      };
    }, mode);
    const assertSpacing = (result, label) => {
      assert.equal(result.horizontalOverflow, false, `R110 ${label} : aucun débordement horizontal`);
      assert.equal(result.titleToFirstHeading, 16, `R110 ${label} : titre → première rubrique = 16 px (${JSON.stringify(result)})`);
      assert.equal(result.firstHeadingToCapsule, 8, `R110 ${label} : sous-titre → première capsule = 8 px (${JSON.stringify(result)})`);
      for (const gap of [...result.proofCardGaps, ...result.infoCardGaps, ...result.allListGaps]) {
        assert.equal(gap, 8, `R110 ${label} : écart entre capsules = 8 px (${JSON.stringify(result)})`);
      }
      if (result.headings.proof && result.headings.info) {
        assert.equal(result.proofToInfo, 24, `R110 ${label} : justificatifs → informations = 24 px (${JSON.stringify(result)})`);
      }
    };

    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [label, configuration] of combinations) {
        await page.evaluate(configuration => window.__mission001.configureResearchCombination(configuration), configuration);
        const consultation = await measure("consult");
        if (configuration.proofs || configuration.assertions) assertSpacing(consultation, `${width}px consultation ${label}`);
        else {
          assert.equal(consultation.headings.proof || consultation.headings.info, false,
            `R110 ${width}px consultation vide : aucune rubrique fantôme`);
          assert.equal(consultation.emptyState, true, `R110 ${width}px consultation vide : état vide conservé`);
        }

        await page.locator("#personPageEditBtn").click();
        await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
        const baselineStyle = await page.addStyleTag({ content: baselineStyleText });
        const before = await measure("edit");
        await baselineStyle.evaluate(node => node.remove());
        const editing = await measure("edit");
        if (configuration.proofs || configuration.assertions) {
          spacingComparisons.push({
            width, label,
            before: { titleToFirstHeading: before.titleToFirstHeading, proofToInfo: before.proofToInfo },
            after: { titleToFirstHeading: editing.titleToFirstHeading, proofToInfo: editing.proofToInfo }
          });
        }
        if (configuration.proofs || configuration.assertions) assertSpacing(editing, `${width}px modification ${label}`);
        else {
          assert.equal(editing.headings.proof || editing.headings.info, false,
            `R110 ${width}px modification vide : aucune rubrique fantôme`);
        }
        assert.equal(editing.documentBlockCount, Number(configuration.assertions),
          `R110 ${width}px modification ${label} : nombre de blocs documentaires exact`);

        if (width === 375 && ["informations-seules", "deux-rubriques"].includes(label)) {
          await page.locator("#personGenealogyEvidenceSection").scrollIntoViewIfNeeded();
          await page.screenshot({
            path: join(r110CaptureDir, `R110-${label}-375.png`),
            animations: "disabled"
          });
        }
        await page.locator('#personPageEditHost [data-close="personDialog"]').click();
        await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
      }
    }

    await page.setViewportSize({ width: 320, height: 812 });
    await page.evaluate(configuration => window.__mission001.configureResearchCombination(configuration),
      { proofs: false, assertions: true });
    const compact = await measure("consult");
    assert.equal(compact.horizontalOverflow, false, `R110 320px : pas de débordement (${JSON.stringify(compact)})`);
    assert.equal(compact.titleToFirstHeading, 16, `R110 320px : titre → information = 16 px (${JSON.stringify(compact)})`);
    for (const comparison of spacingComparisons.filter(value =>
      value.label === "informations-seules" || value.label === "deux-rubriques")) {
      if (comparison.label === "informations-seules") {
        assert.ok(comparison.before.titleToFirstHeading > 16,
          `R110 : la référence V83 reproduit le surplus en informations seules (${JSON.stringify(comparison)})`);
      } else {
        assert.ok(comparison.before.proofToInfo > 16,
          `R110 : la référence V83 reproduit le cumul entre rubriques (${JSON.stringify(comparison)})`);
      }
    }
    console.log(`R110 mesures avant/après : ${JSON.stringify(spacingComparisons)}`);
    assert.deepEqual(setup.errors, [], `erreurs JavaScript : ${setup.errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});

test("V85-T1 : séparateur R110 conditionnel à la présence des justificatifs", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  let context;
  try {
    const setup = await v81SetupPage(browser, server, { width: 375, height: 812 });
    context = setup.context;
    const { page, errors } = setup;
    await openPerson(page);
    const measure = mode => page.evaluate(mode => {
      const visible = node => Boolean(node && node.getClientRects().length);
      const bounds = node => {
        if (!visible(node)) return null;
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      };
      const edit = mode === "edit";
      const heading = edit
        ? document.querySelector("#personPageEditHost [data-person-documentary-block] > h4")
        : document.querySelector("#personPageResearch [data-person-documentary-block] > h4");
      const proofOrInfoHeading = edit
        ? document.querySelector("#personGenealogyEvidenceSection .mini-docs > .person-detail-research-group-title")
        : document.querySelector("#personPageResearch .person-detail-research-group > .person-detail-research-group-title");
      const researchTitle = edit
        ? (document.querySelector(".person-page-inline-research-card .person-page-inline-section-header > h3[data-person-inline-heading]")
          || document.querySelector("#personGenealogyEvidenceSection > h4"))
        : document.querySelector("#personPageResearchTitle");
      const titleBounds = bounds(researchTitle);
      const headingBounds = bounds(heading);
      const researchRoot = edit
        ? document.querySelector(".person-page-inline-research-card") || document.querySelector("#personGenealogyEvidenceSection")
        : document.querySelector("#personPageResearch");
      const cardsBeforeInfo = [...(researchRoot?.querySelectorAll(".person-detail-research-card:not(.person-detail-research-card--info)") || [])]
        .filter(card => visible(card) && heading
          && (heading.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING));
      const proofBounds = bounds(cardsBeforeInfo.at(-1));
      const proofGap = proofBounds && headingBounds ? headingBounds.top - proofBounds.bottom : null;
      const firstHeadingBounds = bounds(visible(proofOrInfoHeading) ? proofOrInfoHeading : heading);
      const lists = [...document.querySelectorAll(edit
        ? "#personGenealogyEvidenceSection .person-detail-research-list"
        : "#personPageResearch .person-detail-research-list")];
      const capsuleGaps = lists.flatMap(list => {
        const cards = [...list.children].filter(card => card.matches(".person-detail-research-card") && visible(card));
        return cards.slice(1).map((card, index) =>
          card.getBoundingClientRect().top - cards[index].getBoundingClientRect().bottom);
      });
      return {
        proofGap,
        titleToInfo: titleBounds && firstHeadingBounds ? firstHeadingBounds.top - titleBounds.bottom : null,
        infoOnlyHeadingVisible: visible(heading),
        capsuleGaps
      };
    }, mode);
    const cases = [
      { width: 375, label: "mobile", configuration: { proofs: true, assertions: true }, expectedGap: 24 },
      { width: 375, label: "mobile-informations-seules", configuration: { proofs: false, assertions: true }, expectedGap: null },
      { width: 768, label: "tablette", configuration: { proofs: true, assertions: true }, expectedGap: 24 },
      { width: 1440, label: "desktop", configuration: { proofs: true, assertions: true }, expectedGap: 24 }
    ];
    const measurements = [];
    for (const scenario of cases) {
      await page.setViewportSize({ width: scenario.width, height: 900 });
      await page.evaluate(configuration => window.__mission001.configureResearchCombination(configuration), scenario.configuration);
      const consultation = await measure("consult");
      assert.equal(consultation.proofGap, scenario.expectedGap,
        `V85 R110 ${scenario.label} consultation : séparation attendue (${JSON.stringify(consultation)})`);
      if (scenario.expectedGap === 24) {
        const baseline = await page.addStyleTag({ content: `
          #personPageResearch > .person-detail-documentary-block { margin-top: var(--space-4) !important; }
          .person-page-edit-host #personGenealogyEvidenceSection [data-person-documentary-block],
          .person-page-edit-host .person-page-inline-research-card > [data-person-documentary-block] { margin-top: 0 !important; }
        ` });
        const previous = await measure("consult");
        await baseline.evaluate(node => node.remove());
        assert.equal(previous.proofGap, 16, `V85 R110 ${scenario.label} consultation : référence V84 = 16 px`);
        assert.equal(consultation.proofGap, 24, `V85 R110 ${scenario.label} consultation : 16 → 24 px`);
        measurements.push({ width: scenario.width, mode: "consultation", before: previous.proofGap, after: consultation.proofGap });
      }
      if (scenario.expectedGap === null) {
        const baseline = await page.addStyleTag({ content: `
          #personPageResearch:has(> .person-detail-research-group) > .person-detail-documentary-block { margin-top: var(--space-4) !important; }
          .person-page-edit-host #personGenealogyEvidenceSection [data-person-documentary-block] { margin-top: 0 !important; }
        ` });
        const previous = await measure("consult");
        await baseline.evaluate(node => node.remove());
        assert.equal(consultation.titleToInfo, previous.titleToInfo, "V85 : Informations seules inchangées en consultation");
        measurements.push({ width: scenario.width, mode: "consultation-informations-seules", before: previous.titleToInfo, after: consultation.titleToInfo });
      }
      for (const gap of consultation.capsuleGaps) assert.equal(gap, 8, `V85 ${scenario.label} consultation : capsules espacées de 8 px`);

      await page.locator("#personPageEditBtn").click();
      await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
      const editing = await measure("edit");
      assert.equal(editing.proofGap, scenario.expectedGap,
        `V85 R110 ${scenario.label} modification : séparation attendue (${JSON.stringify(editing)})`);
      if (scenario.expectedGap === 24) {
        const baseline = await page.addStyleTag({ content: `
          #personPageResearch > .person-detail-documentary-block { margin-top: var(--space-4) !important; }
          .person-page-edit-host #personGenealogyEvidenceSection [data-person-documentary-block],
          .person-page-edit-host .person-page-inline-research-card > [data-person-documentary-block] { margin-top: 0 !important; }
        ` });
        const previous = await measure("edit");
        await baseline.evaluate(node => node.remove());
        assert.equal(previous.proofGap, 16, `V85 R110 ${scenario.label} modification : référence V84 = 16 px`);
        assert.equal(editing.proofGap, 24, `V85 R110 ${scenario.label} modification : 16 → 24 px`);
        measurements.push({ width: scenario.width, mode: "modification", before: previous.proofGap, after: editing.proofGap });
      }
      if (scenario.expectedGap === null) {
        const baseline = await page.addStyleTag({ content: `
          #personPageResearch:has(> .person-detail-research-group) > .person-detail-documentary-block { margin-top: var(--space-4) !important; }
          .person-page-edit-host #personGenealogyEvidenceSection [data-person-documentary-block] { margin-top: 0 !important; }
        ` });
        const previous = await measure("edit");
        await baseline.evaluate(node => node.remove());
        assert.equal(editing.titleToInfo, previous.titleToInfo, "V85 : Informations seules inchangées en modification");
        measurements.push({ width: scenario.width, mode: "modification-informations-seules", before: previous.titleToInfo, after: editing.titleToInfo });
      }
      for (const gap of editing.capsuleGaps) assert.equal(gap, 8, `V85 ${scenario.label} modification : capsules espacées de 8 px`);
      await page.locator('#personPageEditHost [data-close="personDialog"]').click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden);
    }
    console.log(`V85 R110 mesures avant/après : ${JSON.stringify(measurements)}`);
    assert.deepEqual(errors, [], `erreurs JavaScript : ${errors.join(" | ")}`);
  } finally {
    await context?.close();
    await browser.close();
    await server.close();
  }
});
