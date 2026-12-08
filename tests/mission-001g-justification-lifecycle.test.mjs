import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { AUTH_BOOTSTRAP_PATCH, isAllowedRequest, ROOT, startStaticServer } from "./helpers.mjs";

/* Mission 001G — unification du référentiel des faits (R81) et du cycle de vie
   des justificatifs (R72). Données SEMTIELLEMENT synthétiques (préfixe « g- »),
   aucune donnée réelle, aucune écriture Firestore. Le harnais intercepte les
   points d’écriture officiels et les rejoue dans localStorage synthétique. */

const hooks = `
window.__mission001g = {
  createOfficialCalls: [],
  reviseOfficialCalls: [],
  listWrites: [],
  identityWrites: 0,
  persistError: "",
  registerCollection(state) {
    const saved = structuredClone(state);
    for (const item of saved.items) if (item.selected && item.status !== "registered") item.status = "registered";
    return { state: saved, applied: saved.items.filter(item => item.selected).map(() => ({ status: "registered" })) };
  },
  createOfficial(payload) {
    this.createOfficialCalls.push(structuredClone(payload));
    if (payload && payload.type === "proof" && payload.data) {
      const record = { id: payload.id, data: Object.assign({}, payload.data, {
        technicalStatus: payload.data.technicalStatus || "active"
      }) };
      const index = genealogyRecords.genealogyProofs.findIndex(item => item.id === payload.id);
      if (index >= 0) genealogyRecords.genealogyProofs[index] = record;
      else genealogyRecords.genealogyProofs.push(record);
      this.persistProofs();
    }
    return { ok: true };
  },
  reviseOfficial(payload) {
    this.reviseOfficialCalls.push(structuredClone(payload));
    if (payload && payload.type === "proof" && payload.data) {
      const current = genealogyRecords.genealogyProofs.find(item => item.id === payload.id);
      if (current) current.data = Object.assign({}, current.data, payload.data);
      this.persistProofs();
    }
    return { ok: true };
  },
  persistProofs() {
    try {
      /* Toutes les preuves du harnais sont synthétiques (le seed n'injecte que
         du préfixe « g- » et les identifiants produits par l'application sont
         aléatoires) : persister la liste entière évite de perdre les preuves
         créées pendant la session au rechargement. */
      localStorage.setItem("mission001g-proofs", JSON.stringify(genealogyRecords.genealogyProofs));
    } catch (error) {
      this.persistError = String((error && error.message) || error);
    }
  },
  persistIdentity(id, data) {
    this.identityWrites += 1;
    this.identitySnapshot = structuredClone(data);
    return undefined;
  },
  applyLists(id, changes, familyChanges) {
    const current = person(id) || (personPageEditSession && personPageEditSession.draftPerson) || {};
    const updated = Object.assign({}, current, clonePersonSessionValue(changes));
    people = people.map(record => record.id === id ? updated : record);
    if (personPageEditSession) {
      for (const [familyId, entry] of personPageEditSession.familyDrafts) {
        if (entry.action === "create") {
          if (!families.some(family => family.id === familyId)) families = families.concat(clonePersonSessionValue(entry.draft));
          continue;
        }
        families = families.map(family => family.id === familyId ? clonePersonSessionValue(entry.draft) : family);
      }
      personPageEditSession.basePerson = clonePersonSessionValue(updated);
      personPageEditSession.draftPerson = clonePersonSessionValue(updated);
      personPageEditSession.familyDrafts.clear();
      personPageEditSession.persistedPartially = true;
    }
    activePersonPageItem = personPageEditSession ? personPageEditSession.draftPerson : updated;
    this.listWrites.push({ id: id, changes: structuredClone(changes), familyChanges: structuredClone(familyChanges) });
    this.persistPeople();
    return undefined;
  },
  persistPeople() {
    try {
      const item = people.find(value => value.id === "g-person");
      if (!item) return;
      localStorage.setItem("mission001g-people", JSON.stringify({
        id: item.id,
        residences: item.residences || [],
        professions: item.professions || [],
        lifeEvents: item.lifeEvents || [],
        birthAttestations: item.birthAttestations || [],
        deathAttestations: item.deathAttestations || [],
        birthDateInfo: item.birthDateInfo === undefined ? null : item.birthDateInfo,
        deathDateInfo: item.deathDateInfo === undefined ? null : item.deathDateInfo,
        birthDate: item.birthDate === undefined ? null : item.birthDate,
        deathDate: item.deathDate === undefined ? null : item.deathDate,
        place: item.place === undefined ? null : item.place,
        deathPlace: item.deathPlace === undefined ? null : item.deathPlace
      }));
    } catch (error) {
      this.persistError = String((error && error.message) || error);
    }
  },
  readStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  },
  seed() {
    const savedProofs = this.readStorage("mission001g-proofs", []);
    const savedPerson = this.readStorage("mission001g-people", null);
    people = [
      { id: "g-person", firstName: "Ada", lastName: "Rossi", gender: "F",
        birthDate: "1890", place: "Palermo",
        deathDateInfo: { type: "exact", value: "1919-06-27" }, deathPlace: "Metz",
        inTree: true, updatedByName: "Compte de test",
        residences: [
          { id: "g-res-1", place: "Palermo", dateInfo: { type: "year", year: 1910 }, attestations: [] },
          { id: "g-res-2", place: "Metz", dateInfo: { type: "year", year: 1925 }, attestations: [] }
        ],
        professions: [{ id: "g-prof-1", label: "Cultivateur", attestations: [] }],
        lifeEvents: [{ id: "g-event-military", kind: "military", dateInfo: { type: "year", year: 1914 }, attestations: [] }]
      },
      { id: "g-partner", firstName: "Marco", lastName: "Bianchi", gender: "M", birthDate: "1886", inTree: true },
      { id: "g-child", firstName: "Elsa", lastName: "Rossi", gender: "F", birthDate: "1912", inTree: true }
    ];
    if (savedPerson && savedPerson.id === "g-person") {
      const target = people.find(value => value.id === "g-person");
      for (const field of ["residences", "professions", "lifeEvents", "birthAttestations", "deathAttestations"]) {
        if (Array.isArray(savedPerson[field])) target[field] = structuredClone(savedPerson[field]);
      }
      for (const field of ["birthDateInfo", "deathDateInfo", "birthDate", "deathDate", "place", "deathPlace"]) {
        if (savedPerson[field] === null) delete target[field];
        else if (savedPerson[field] !== undefined) target[field] = structuredClone(savedPerson[field]);
      }
    }
    families = [{
      id: "g-family", partnerIds: ["g-person", "g-partner"], childIds: ["g-child"],
      relationType: "marriage", unionDateInfo: { type: "year", year: 1910 },
      unionPlace: "Palermo", endType: "none", parentChildLinks: []
    }];
    documents = [
      { id: "g-doc-1", title: "Acte de baptême synthétique", type: "Acte", fileName: "g-doc-1.svg",
        mimeType: "image/svg+xml", personIds: ["g-person"] },
      { id: "g-doc-2", title: "Acte de décès synthétique — premier exemplaire", type: "Acte", fileName: "g-doc-2.svg",
        mimeType: "image/svg+xml", personIds: ["g-person"] },
      { id: "g-doc-3", title: "Acte de décès synthétique — second exemplaire", type: "Acte", fileName: "g-doc-3.svg",
        mimeType: "image/svg+xml", personIds: ["g-person"] },
      { id: "g-doc-unlinked", title: "Relevé administratif synthétique", type: "Registre", fileName: "g-doc-unlinked.svg",
        mimeType: "image/svg+xml", personIds: [] }
    ];
    loadedPeople = loadedFamilies = loadedDocuments = loadedTasks = true;
    let deathFactId = "fact~person~g-person~death.date";
    try {
      const deathTarget = enumerateJustificationTargets({ people: [people[0]], families: families }).targets
        .find(value => value.targetType === "person.death.date");
      if (deathTarget) deathFactId = proofFactIdForTarget(deathTarget);
    } catch (error) {
      deathFactId = "erreur:" + String((error && error.message) || error);
    }
    genealogyRecords = {
      sourceDocuments: [], sourceRevisions: [], transcriptionHeads: [], transcriptionRevisions: [],
      genealogyProofs: [
        { id: "g-autonomous-proof", data: {
          id: "g-autonomous-proof", factId: "g-autonomous-fact", factType: "administrative-reference",
          personIds: ["g-person"], documentId: "g-doc-unlinked", relation: "mentions",
          technicalStatus: "active", sourceValue: null
        } },
        { id: "g-death-proof-1", data: {
          id: "g-death-proof-1", factId: deathFactId, factType: "person.death.date",
          personIds: ["g-person"], documentId: "g-doc-1", relation: "supports",
          technicalStatus: "active", sourceValue: { dateInfo: { type: "exact", value: "1919-06-27" } }
        } }
      ],
      genealogyProofRevisions: [], factConclusions: [], conclusionRevisions: [],
      genealogyAssertions: [], genealogyAssertionRevisions: [],
      genealogyFacts: [], genealogyFactRevisions: [],
      genealogyProposals: [], genealogyEvents: [], genealogyNotifications: [],
      documentPersonMentions: []
    };
    for (const record of savedProofs) {
      const index = genealogyRecords.genealogyProofs.findIndex(item => item.id === record.id);
      if (index >= 0) genealogyRecords.genealogyProofs[index] = record;
      else genealogyRecords.genealogyProofs.push(record);
    }
    genealogyLoaded = true;
    genealogyCollectionsLoaded = new Set([
      "sourceDocuments", "sourceRevisions", "transcriptionHeads", "transcriptionRevisions",
      "genealogyProofs", "genealogyProofRevisions", "factConclusions", "conclusionRevisions",
      "genealogyAssertions", "genealogyAssertionRevisions", "genealogyFacts", "genealogyFactRevisions",
      "genealogyProposals", "genealogyEvents", "genealogyNotifications", "documentPersonMentions"
    ]);
    currentUserProfile = { role: "admin", status: "approved", displayName: "Compte de test" };
    treeCatalogState = "ready";
    $("authScreen").hidden = true;
    $("topbar").hidden = false;
    renderTree();
    setView("directory");
    return deathFactId;
  },
  researchSurface() {
    const host = document.getElementById("personPageEditHost");
    return !host || host.hidden ? "consultation" : "edition";
  },
  state() {
    const readCards = selector => Array.from(document.querySelectorAll(selector)).map(card => ({
      pending: card.classList.contains("person-detail-research-card--pending"),
      title: (card.querySelector("strong") || {}).textContent || "",
      document: (card.querySelector(".person-detail-research-document") || { textContent: "" }).textContent.replace(/\\s+/g, " ").trim(),
      meta: (card.querySelector(".person-detail-research-meta") || { textContent: "" }).textContent.trim(),
      extra: (card.querySelector(".card-meta") || { textContent: "" }).textContent.trim(),
      text: card.textContent.replace(/\\s+/g, " ").trim()
    }));
    const item = personPageEditSession && personPageEditSession.personId === "g-person"
      ? personPageEditSession.draftPerson
      : (activePersonPageItem || person("g-person") || people.find(value => value.id === "g-person"));
    let canonicalDeathFactId = "";
    let baptismEventId = "";
    let baptismFactId = "";
    let residenceFactIds = [];
    try {
      const targets = enumerateJustificationTargets({ people: [item || people[0]], families: families }).targets;
      const deathTarget = targets.find(value => value.targetType === "person.death.date");
      canonicalDeathFactId = deathTarget ? proofFactIdForTarget(deathTarget) : "";
      const baptism = (item && item.lifeEvents || []).find(value => value.kind === "baptism");
      baptismEventId = baptism ? baptism.id : "";
      if (baptism) {
        /* Identité partagée : le point d'entrée contextuel de la fiche
           Personne cible person.lifeEvent.label (R72/R81) — Justifier doit
           produire exactement le même rattachement. */
        const target = targets.find(value => value.targetType === "person.lifeEvent.label"
          && (value.path && value.path.fields || [])[1] === baptism.id)
          || targets.find(value => (value.path && value.path.fields || [])[1] === baptism.id);
        baptismFactId = target ? proofFactIdForTarget(target) : "";
      }
      residenceFactIds = targets.filter(value => value.targetType === "person.residence.place").map(proofFactIdForTarget);
    } catch (error) {
      canonicalDeathFactId = "erreur:" + String((error && error.message) || error);
    }
    const deathProofs = genealogyRecords.genealogyProofs
      .filter(record => {
        const data = genealogyRecordData(record);
        return data && (data.factId === canonicalDeathFactId
          || data.factType === "person.death.date"
          || String(data.factId || "").indexOf("death") >= 0);
      })
      .map(record => {
        const data = genealogyRecordData(record);
        return { id: record.id, factId: data.factId, factType: data.factType, documentId: data.documentId,
          relation: data.relation, technicalStatus: data.technicalStatus,
          sourceValue: data.sourceValue === undefined ? null : data.sourceValue };
      });
    const typeSelect = document.getElementById("journeyAssociationType");
    const factSelect = document.getElementById("journeyAssociationFact");
    const optionsOf = select => select ? Array.from(select.options).map(option => ({
      value: option.value, label: option.textContent.trim(),
      group: option.parentElement && option.parentElement.tagName === "OPTGROUP" ? option.parentElement.label : ""
    })) : null;
    const countText = selector => Array.from(document.querySelectorAll(selector)).map(node => node.textContent.replace(/\\s+/g, " ").trim());
    const official = person("g-person") || {};
    let factGroups = [];
    try {
      factGroups = journeyFactChoiceGroups().map(group => ({
        key: group.key, label: group.label,
        facts: group.facts.map(fact => ({ label: fact.label, id: fact.target && fact.target.id }))
      }));
    } catch (error) {
      factGroups = [{ error: String((error && error.message) || error) }];
    }
    return {
      display: this.researchSurface(),
      canonicalDeathFactId: canonicalDeathFactId,
      deathProofs: deathProofs,
      deathCounterPage: countText("#personPageTimeline .timeline-jalon.death .timeline-desktop-attestation-indicator,"
        + " #personPageTimeline .timeline-jalon.death .timeline-attestation-indicator"),
      deathCounterLife: countText("#personLifeTimeline .timeline-jalon.death .timeline-desktop-attestation-indicator,"
        + " #personLifeTimeline .timeline-jalon.death .timeline-attestation-indicator"),
      deathControlText: (document.getElementById("deathAttestationControl") || { textContent: "" }).textContent.replace(/\\s+/g, " ").trim(),
      deathListText: (document.getElementById("deathAttestationList") || { textContent: "" }).textContent.replace(/\\s+/g, " ").trim(),
      lifeEntryCounts: countText("#personPageDetailedJourney .life-entry-attestation-count"),
      research: {
        consultation: readCards("#personPageResearch .person-detail-research-card"),
        edition: readCards("#personPageEditHost .person-detail-research-card")
      },
      officialDeathDateInfo: official.deathDateInfo === undefined ? null : official.deathDateInfo,
      officialDeathPlace: official.deathPlace === undefined ? null : official.deathPlace,
      officialBirthDate: official.birthDate === undefined ? null : official.birthDate,
      composerFactId: journeyAttestationDraft.composerFactId,
      composerFactType: journeyAttestationDraft.composerFactType,
      composerSubject: journeyAttestationDraft.composerSubject,
      associationCount: journeyAttestationDraft.associations.length,
      draftAssociationKeys: Array.from(journeyDraftAssociations.keys()),
      pendingAssociationIds: personPageEditSession ? Array.from(personPageEditSession.pendingAssociationIds) : [],
      associationListCount: document.querySelectorAll("#journeyAssociationList [data-journey-association]").length,
      factGroups: factGroups,
      typeSelect: typeSelect ? {
        present: true, value: typeSelect.value, options: optionsOf(typeSelect),
        groups: Array.from(typeSelect.querySelectorAll("optgroup")).map(group => group.label)
      } : { present: false, options: null, groups: [] },
      factSelect: factSelect ? {
        present: true, value: factSelect.value, options: optionsOf(factSelect),
        disabled: factSelect.disabled
      } : { present: false, value: "", options: null, disabled: false },
      addButtons: {
        explicit: document.querySelectorAll("[data-journey-association-add]").length,
        nextDisabled: Boolean(document.querySelector("#personAttestationDialog [data-collection-next]")?.disabled),
        nextText: (document.querySelector("#personAttestationDialog [data-collection-next]") || { textContent: "" }).textContent.trim()
      },
      journeyErrors: Array.from(document.querySelectorAll("[id^='journeyError-']"))
        .filter(node => !node.hidden && node.textContent.trim())
        .map(node => node.id + ": " + node.textContent.trim()),
      missingFactStatus: Array.from(document.querySelectorAll("[data-journey-fact-missing]"))
        .map(node => node.textContent.replace(/\\s+/g, " ").trim()),
      toast: (document.getElementById("toastMessage") || { textContent: "" }).textContent.trim(),
      createOfficialCount: this.createOfficialCalls.length,
      reviseOfficialCount: this.reviseOfficialCalls.length,
      listWriteCount: this.listWrites.length,
      identityWrites: this.identityWrites,
      persistError: this.persistError,
      baptismEventId: baptismEventId,
      baptismFactId: baptismFactId,
      residenceFactIds: residenceFactIds,
      lifeEvents: (item && item.lifeEvents || []).map(value => ({ id: value.id, kind: value.kind, place: value.place, dateInfo: value.dateInfo }))
    };
  },
  evidenceListCards() {
    return Array.from(document.querySelectorAll("#personGenealogyEvidenceList .person-detail-research-card")).map(card => ({
      pending: card.classList.contains("person-detail-research-card--pending"),
      text: card.textContent.replace(/\\s+/g, " ").trim()
    }));
  }
};
try {
  const originalRefreshSignupAvailability = refreshSignupAvailability;
  refreshSignupAvailability = (...args) => {
    window.__authReadyForMission001 = true;
    return originalRefreshSignupAvailability(...args);
  };
} catch (error) {
  window.__authReadyForMission001 = true;
}
`;

async function boot(page, server, resetSyntheticStorage = false) {
  await page.goto(server.baseURL, { waitUntil: "load" });
  await page.waitForFunction(() => window.__authReadyForMission001 === true && typeof window.__mission001g === "object");
  if (resetSyntheticStorage) {
    await page.evaluate(() => {
      localStorage.removeItem("mission001g-proofs");
      localStorage.removeItem("mission001g-people");
    });
  }
  await page.evaluate(() => window.__mission001g.seed());
}

async function openPerson(page) {
  await page.locator('#directoryList [data-directory-person="g-person"]').click();
  await page.waitForFunction(() => !document.getElementById("personDetailView").hidden);
}

async function enterEdit(page) {
  await page.locator("#personPageEditBtn").click();
  await page.waitForFunction(() => !document.getElementById("personPageEditHost").hidden);
}

async function openCollection(page) {
  await page.locator("#genealogyProposeProofForPersonBtn").click();
  await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
}

async function selectDocument(page, id, label) {
  await page.locator("#journeyDocumentSearch").fill(label);
  await page.locator(`[data-journey-document-pick="${id}"]`).click();
}

async function pickSubject(page, key) {
  await page.locator("#journeyAssociationSubjectSearch").click();
  await page.waitForFunction(value => {
    return Boolean(document.querySelector('[data-journey-subject-pick="' + value + '"]'));
  }, key);
  await page.locator(`[data-journey-subject-pick="${key}"]`).click();
}

/* Bascule le contrôle de date sur « Année » puis saisit l’année attestée. */
async function fillAttestedYear(page, year) {
  const yearButton = page.locator('[data-journey-date-type="year"]:visible').first();
  await yearButton.click();
  await page.locator("#journeyDateYear:visible").first().fill(String(year));
}

async function closeAttestationModal(page) {
  await page.locator("#personAttestationDialog [data-journey-attestation-cancel]").click();
  await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
}

/* Récapitulatif puis validation de la modale de justificatif. */
async function finishAttestationModal(page) {
  const summaryTab = page.locator('#personAttestationDialog [data-collection-step="summary"]');
  if (await summaryTab.isVisible()) {
    await summaryTab.click();
    await page.waitForFunction(() =>
      document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step");
  }
  const save = page.locator("#personAttestationDialog [data-journey-attestation-save]");
  assert.equal(await save.isEnabled(), true,
    "R72 : l’action d’enregistrement de la modale est active à l’étape Récapitulatif");
  await save.click();
  await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
}

/* Parcours contextuel (ajout depuis un fait) : Documents → Informations →
   (saisie éventuelle de la valeur attestée) → ajout de l’association →
   Récapitulatif → validation. */
async function completeContextualModal(page, beforeAdd = null) {
  await page.locator("#personAttestationDialog [data-collection-next]").click();
  await page.waitForFunction(() => !document.querySelector("#personAttestationDialog #collectionInformations")?.hidden);
  if (beforeAdd) await beforeAdd();
  await page.locator("#personAttestationDialog [data-collection-next]").click();
  await page.waitForFunction(() =>
    document.querySelector('#personAttestationDialog [data-collection-step="summary"]')?.getAttribute("aria-current") === "step",
  undefined, { timeout: 8000 });
  await finishAttestationModal(page);
}

function researchCards(state, surface) {
  return surface === "edition" ? state.research.edition : state.research.consultation;
}

test("Mission 001G — référentiel des faits (R81) et cycle de vie des justificatifs (R72)", async t => {
  let browser;
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { t.skip(`Chromium indisponible : ${error.message}`); return; }
  const server = await startStaticServer(ROOT);
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const browserDialogs = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("dialog", async dialog => {
    browserDialogs.push(dialog.message());
    await dialog.accept();
  });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (new URL(url).pathname.endsWith("/genealogyBusinessCommand")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: { ok: true } }) });
    }
    if (new URL(url).pathname.endsWith("/js/app.js")) {
      const response = await route.fetch();
      let source = await response.text();
      const collectionSave = 'await documentCollectionStore.registerSelection(state, { reason: "Relevé documentaire d’une fiche" });';
      assert.ok(source.includes(collectionSave), "le point d’écriture documentaire est interceptable");
      source = source.replace(collectionSave, "await window.__mission001g.registerCollection(state);");
      const proofCreate = "await genealogyStore.createOfficial({";
      assert.ok(source.includes(proofCreate), "le point de création des preuves est interceptable");
      source = source.split(proofCreate).join("await window.__mission001g.createOfficial({");
      const proofRevision = "await genealogyStore.reviseOfficial({";
      assert.ok(source.includes(proofRevision), "le point de révision des preuves est interceptable");
      source = source.split(proofRevision).join("await window.__mission001g.reviseOfficial({");
      const proofActor = "const actorUid = auth.currentUser?.uid || null;";
      assert.ok(source.includes(proofActor), "l’identité d’auteur des preuves est contrôlée par le harnais");
      source = source.split(proofActor).join('const actorUid = "mission-001g-admin";');
      const listCommit = "applyCommittedPersonPageSessionLists(id, changes, familyChanges);";
      assert.ok(source.includes(listCommit), "le point de commit des listes Personne est interceptable");
      source = source.split(listCommit).join("window.__mission001g.applyLists(id, changes, familyChanges);");
      const identityCommit = "await persistPersonPageIdentity(id, data, session.basePerson);";
      assert.ok(source.includes(identityCommit), "le point d’écriture d’identité est interceptable");
      source = source.split(identityCommit).join("await window.__mission001g.persistIdentity(id, data);");
      return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
    }
    return isAllowedRequest(url, server.baseURL) || url.includes("gstatic.com")
      ? route.continue().catch(() => {})
      : route.abort("blockedbyclient").catch(() => {});
  });

  const state = () => page.evaluate(() => window.__mission001g.state());
  const logState = async label => {
    const snapshot = await state();
    console.log(`001G ${label} : ${JSON.stringify(snapshot)}`);
    return snapshot;
  };
  const runScenario = async (name, fn) => {
    try {
      await t.test(name, fn);
    } catch (error) {
      console.log(`001G — scénario ${name} interrompu : ${error.message}`);
    }
  };

  try {
    /* ───────────────────────── T1 — Deux justificatifs du même décès ───────────────────────── */
    await runScenario("T1 — deux justificatifs du même décès (R81, R72, R71, R79, R80)", async () => {
      await boot(page, server, true);
      await openPerson(page);
      await enterEdit(page);

      /* 1-2 : premier justificatif ajouté depuis le fait Décès. */
      const deathAddButton = page.locator("#deathAttestationControl [data-journey-attestation-add]");
      await deathAddButton.scrollIntoViewIfNeeded();
      const scrollBeforeFirst = await page.evaluate(() => window.scrollY);
      await deathAddButton.click();
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
      await page.locator('#journeyQuickDocumentList [data-journey-document-pick="g-doc-2"]').click();
      await completeContextualModal(page, () => fillAttestedYear(page, 1918));
      const scrollAfterFirst = await page.evaluate(() => window.scrollY);
      assert.ok(Math.abs(scrollAfterFirst - scrollBeforeFirst) <= 60,
        `R77 : la position de navigation est conservée après validation de la modale (avant=${scrollBeforeFirst}, après=${scrollAfterFirst})`);
      const afterFirst = await logState("T1 après le premier justificatif");
      const firstCards = researchCards(afterFirst, afterFirst.display);
      assert.equal(firstCards.filter(card => card.pending && /premier exemplaire/.test(card.text)).length, 1,
        `R71 : la carte « Dans le brouillon » du premier justificatif du décès est visible dans la surface Recherches affichée (${afterFirst.display}) — ${JSON.stringify(firstCards)}`);

      /* 3 : second justificatif depuis Recherches, avec les contrôles R81. */
      await openCollection(page);
      await selectDocument(page, "g-doc-3", "second exemplaire");
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.locator('[data-collected-action="justify"]').click();
      await pickSubject(page, "person:g-person");
      const typeSelect = page.locator("#journeyAssociationType");
      await typeSelect.waitFor({ state: "attached" });
      const deathOption = await typeSelect.evaluate(select => Array.from(select.options)
        .map(option => ({ value: option.value, label: option.textContent.trim() }))
        .find(option => option.value === "death") || null);
      assert.ok(deathOption, `R81 : le type « Décès » (valeur « death ») est proposé — ${JSON.stringify(await typeSelect.evaluate(s => Array.from(s.options).map(o => [o.value, o.textContent.trim()])))}`);
      assert.equal(deathOption.label, "Décès",
        "R81 : le type Décès porte l’intitulé général « Décès », jamais un intitulé d’attribut (date, lieu)");
      await typeSelect.selectOption("death");
      const factState = await state();
      console.log(`001G T1 sélecteur de fait après « death » : ${JSON.stringify(factState.factSelect)}`);
      assert.equal(factState.factSelect.present, true,
        `R81 : le sélecteur de fait existe après le choix du type Décès — ${JSON.stringify(factState.factSelect)}`);
      assert.equal(factState.factSelect.options.some(option => option.label === "Aucun rattachement"), false,
        `R81 : aucune option « Aucun rattachement » n’est proposée en création — ${JSON.stringify(factState.factSelect.options)}`);
      const selectedFact = factState.factSelect.options.find(option => option.value === factState.factSelect.value) || null;
      assert.ok(selectedFact && selectedFact.value,
        `R81 : un fait précis est présélectionné (valeur non vide) — ${JSON.stringify(factState.factSelect)}`);
      assert.equal(selectedFact.value, factState.canonicalDeathFactId,
        `R81 : le fait présélectionné est l’identifiant canonique du décès (${factState.canonicalDeathFactId}) — ${JSON.stringify(selectedFact)}`);
      const nestedAttributeOptions = factState.typeSelect.options
        .filter(option => /^(Date de|Lieu de)/.test(option.label));
      assert.deepEqual(nestedAttributeOptions, [],
        `R81 : aucune catégorie d’attribut (« Date de … », « Lieu de … ») n’est proposée dans le sélecteur de type — ${JSON.stringify(nestedAttributeOptions)}`);

      /* 4 : valeur attestée distincte, puis validation de l’ajout. */
      await fillAttestedYear(page, 1918);
      await page.locator("#personAttestationDialog [data-collection-next]").click();
      const afterAddClick = await state();
      console.log(`001G T1 après validation de l’ajout : ${JSON.stringify({ associationCount: afterAddClick.associationCount, errors: afterAddClick.journeyErrors, factId: afterAddClick.composerFactId })}`);
      assert.equal(afterAddClick.associationCount, 1,
        `R72 : l’association du second document est ajoutée au brouillon — erreurs=${JSON.stringify(afterAddClick.journeyErrors)}`);
      await finishAttestationModal(page);

      /* 5 : deux cartes dans Recherches, chacune avec document et valeur attestée. */
      const beforeSave = await logState("T1 avant enregistrement");
      const cards = researchCards(beforeSave, beforeSave.display);
      const pendingCards = cards.filter(card => card.pending);
      assert.equal(pendingCards.filter(card => /premier exemplaire/.test(card.text)).length, 1,
        `R71 : le premier justificatif du décès reste affiché avant enregistrement — ${JSON.stringify(cards)}`);
      assert.equal(pendingCards.filter(card => /second exemplaire/.test(card.text)).length, 1,
        `R79/R71 : le second justificatif du décès reste affiché avant enregistrement — ${JSON.stringify(cards)}`);
      for (const card of pendingCards) {
        assert.ok(card.document,
          `R80 : la carte en brouillon indique son document — ${JSON.stringify(card)}`);
        assert.ok(/\d{4}/.test(card.extra) || /\d{4}/.test(card.text),
          `R71/R80 : la carte en brouillon indique sa valeur attestée — ${JSON.stringify(card)}`);
      }

      /* 5-bis : R80 — mêmes actions que les justificatifs enregistrés. */
      const pendingActions = await page.evaluate(() => [...document.querySelectorAll(
        "#personGenealogyEvidenceList .person-detail-research-card--pending, #personPageContent .person-detail-research-card--pending")]
        .map(card => ({
          edit: card.querySelectorAll("[data-pending-proof-edit]").length,
          remove: card.querySelectorAll("[data-pending-proof-remove]").length,
          qualification: card.querySelector(".documentary-qualification")?.textContent.trim() || "",
          hasValue: Boolean(card.querySelector(".documentary-fact-value"))
        })));
      assert.equal(pendingActions.length, 2,
        `R80 : deux cartes de justificatifs préparés sont rendues — ${JSON.stringify(pendingActions)}`);
      for (const actions of pendingActions) {
        assert.equal(actions.edit, 1, `R80 : action Modifier présente sur la carte préparée — ${JSON.stringify(actions)}`);
        assert.equal(actions.remove, 1, `R80 : action Retirer présente sur la carte préparée — ${JSON.stringify(actions)}`);
        assert.ok(actions.qualification, `R80 : relation documentaire affichée sur la carte préparée — ${JSON.stringify(actions)}`);
        assert.equal(actions.hasValue, true, `R80 : valeur attestée affichée sur la carte préparée — ${JSON.stringify(actions)}`);
      }
      const pendingEdit = page.locator("#personGenealogyEvidenceList [data-pending-proof-edit]").first();
      if (await pendingEdit.count()) {
        await pendingEdit.click();
        await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
        const reopenedValue = await page.locator("#journeyInfoPanel #journeyDateYear").inputValue().catch(() => "");
        assert.equal(reopenedValue, "1918",
          `R80 : la modification rouvre directement le formulaire prérempli du bon justificatif (année attestée 1918) — valeur=${reopenedValue}`);
        await page.locator("[data-journey-attestation-cancel]").click();
        await page.waitForFunction(() => !document.getElementById("personAttestationDialog").open);
      } else {
        assert.fail("R80 : l’action Modifier d’un justificatif préparé est présente");
      }

      /* 6 : enregistrement de la fiche. */
      await page.locator("#savePersonBtn").click();
      const exitedEdit = await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden,
      undefined, { timeout: 20000 }).then(() => true).catch(() => false);
      const afterSave = await logState("T1 après enregistrement");
      if (!exitedEdit) {
        console.log("001G T1 — info : la fiche n’est pas sortie du mode modification après Enregistrer.");
      }
      const createdDeathProofs = afterSave.deathProofs.filter(proof => ["g-doc-2", "g-doc-3"].includes(proof.documentId));
      assert.equal(createdDeathProofs.length, 2,
        `R79 : les deux justificatifs ajoutés existent après enregistrement — preuves décès=${JSON.stringify(afterSave.deathProofs)} createOfficial=${afterSave.createOfficialCount}`);
      for (const proof of createdDeathProofs) {
        assert.equal(proof.factId, afterSave.canonicalDeathFactId,
          `R79/R81 : le justificatif (document ${proof.documentId}) reste rattaché au fait canonique du décès — ${JSON.stringify(proof)}`);
      }
      assert.ok(afterSave.deathProofs.length >= 2,
        `R71 : au moins deux justificatifs sont rattachés au décès — ${JSON.stringify(afterSave.deathProofs)}`);
      const deathCounter = afterSave.deathCounterPage[0] || afterSave.deathCounterLife[0] || "";
      assert.equal(deathCounter.trim(), `${afterSave.deathProofs.length} attestation${afterSave.deathProofs.length > 1 ? "s" : ""}`,
        `R71/R80 : le compteur du décès affiche autant de justificatifs que de preuves actives (${afterSave.deathProofs.length}) — compteur="${deathCounter}" surface=${JSON.stringify({ page: afterSave.deathCounterPage, life: afterSave.deathCounterLife, control: afterSave.deathControlText })}`);
      assert.deepEqual(afterSave.officialDeathDateInfo, { type: "exact", value: "1919-06-27" },
        `R79 : la date officielle de décès du seed est intacte — ${JSON.stringify(afterSave.officialDeathDateInfo)}`);
      assert.equal(afterSave.officialDeathPlace, "Metz",
        `R79 : le lieu officiel de décès est intact — ${JSON.stringify(afterSave.officialDeathPlace)}`);

      /* 7 : rechargement complet, puis relecture. */
      await boot(page, server);
      await openPerson(page);
      const afterReload = await logState("T1 après rechargement");
      const reloadedCards = researchCards(afterReload, afterReload.display);
      assert.equal(reloadedCards.filter(card => /premier exemplaire/.test(card.text)).length, 1,
        `R79 : le premier justificatif du décès est toujours présent après rechargement — ${JSON.stringify(reloadedCards)}`);
      assert.equal(reloadedCards.filter(card => /second exemplaire/.test(card.text)).length, 1,
        `R79 : le second justificatif du décès est toujours présent après rechargement — ${JSON.stringify(reloadedCards)}`);
      const reloadedCounter = afterReload.deathCounterPage[0] || afterReload.deathCounterLife[0] || "";
      assert.equal(reloadedCounter.trim(), `${afterReload.deathProofs.length} attestation${afterReload.deathProofs.length > 1 ? "s" : ""}`,
        `R71/R80 : le compteur du décès reflète les justificatifs conservés après rechargement — compteur="${reloadedCounter}" preuves=${JSON.stringify(afterReload.deathProofs)}`);
      assert.deepEqual(afterReload.officialDeathDateInfo, { type: "exact", value: "1919-06-27" },
        "R79 : la date officielle de décès reste intacte après rechargement");
      console.log(`001G T1 persistError="${afterReload.persistError}" listWrites=${afterReload.listWriteCount} identityWrites=${afterReload.identityWrites}`);
    });

    /* ───────────────────────── T2 — Événement + justificatif dans le même brouillon ───────────────────────── */
    await runScenario("T2 — baptême créé et justifié dans le même brouillon (R78, R71)", async () => {
      await boot(page, server);
      await openPerson(page);
      await enterEdit(page);

      /* 1 : création du baptême. */
      await page.locator('#personPageDetailedJourney [data-journey-add="event"]').click();
      await page.waitForFunction(() => {
        const field = document.getElementById("journeyEventKind");
        return Boolean(field) && field.getBoundingClientRect().height > 0;
      });
      await page.locator("#journeyEventKind").selectOption("baptism");
      await page.locator("#journeyPlace").fill("Orino");
      await fillAttestedYear(page, 1900);
      await page.locator('[data-journey-save="event"]:visible').first().click();
      const eventCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="event"]').filter({ hasText: "Baptême" });
      await eventCard.waitFor({ state: "visible", timeout: 8000 });

      /* 2 : justificatif ajouté depuis la carte de l’événement. */
      await eventCard.locator("[data-journey-attestation-add]").click();
      await page.waitForFunction(() => document.getElementById("personAttestationDialog").open);
      await page.locator('#journeyQuickDocumentList [data-journey-document-pick="g-doc-1"]').click();
      await completeContextualModal(page);

      /* 3 : compteur de l’événement et carte dans Recherches. */
      const midState = await logState("T2 après ajout du justificatif");
      const eventCountText = await eventCard.locator(".life-entry-attestation-count").innerText().catch(() => "(compteur absent)");
      assert.equal(eventCountText.trim(), "1 justificatif",
        `R78 : le compteur de la carte de l’événement affiche « 1 justificatif » dès le brouillon — observé "${eventCountText.trim()}" (compteurs=${JSON.stringify(midState.lifeEntryCounts)})`);
      const t2Cards = researchCards(midState, midState.display);
      assert.ok(t2Cards.some(card => card.pending && /baptême/i.test(card.text)),
        `R71 : le justificatif du baptême (document g-doc-1) est présenté dans la surface Recherches affichée (${midState.display}) — ${JSON.stringify(t2Cards)}`);

      /* 4 : le baptême est proposé dans Justifier depuis Recherches. */
      await openCollection(page);
      await selectDocument(page, "g-doc-1", "baptême");
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.locator('[data-collected-action="justify"]').click();
      await pickSubject(page, "person:g-person");
      const typeOptions = await page.locator("#journeyAssociationType").evaluate(select => Array.from(select.options)
        .map(option => ({ value: option.value, label: option.textContent.trim() })));
      const baptismType = typeOptions.find(option => option.label === "Baptême") || null;
      assert.ok(baptismType,
        `R81 : le type réel « Baptême » est proposé depuis Recherches — ${JSON.stringify(typeOptions)}`);
      await page.locator("#journeyAssociationType").selectOption(baptismType.value);
      const baptismSelection = await state();
      console.log(`001G T2 fait présélectionné : ${JSON.stringify({ factSelect: baptismSelection.factSelect, status: baptismSelection.missingFactStatus, groups: baptismSelection.typeSelect.groups, baptismFactId: baptismSelection.baptismFactId, baptismEventId: baptismSelection.baptismEventId, factGroups: baptismSelection.factGroups })}`);
      /* Le contrôle R81 du brouillon ne doit pas empêcher la suite du scénario
         (enregistrement + relecture) : l’échec est conservé et re-lancé en fin
         de scénario pour que chaque critère soit qualifié individuellement. */
      let referentialError = null;
      try {
        assert.equal(baptismSelection.factSelect.present, true,
          `R81 : le sélecteur de fait existe pour le type « Baptême » — statut=${JSON.stringify(baptismSelection.missingFactStatus)} fait du brouillon=${baptismSelection.baptismFactId} — groupes=${JSON.stringify(baptismSelection.factGroups)} — ${JSON.stringify(baptismSelection.factSelect)}`);
        const realBaptismOptions = (baptismSelection.factSelect.options || []).filter(option => option.value);
        assert.equal(realBaptismOptions.length, 1,
          `R81 : un seul fait correspond au baptême — ${JSON.stringify(baptismSelection.factSelect)}`);
        assert.equal(baptismSelection.factSelect.value, realBaptismOptions[0].value,
          `R81 : le fait précis du baptême est présélectionné — ${JSON.stringify(baptismSelection.factSelect)}`);
        assert.equal(baptismSelection.factSelect.value, baptismSelection.baptismFactId,
          `R81 : le fait présélectionné porte l’identifiant stable du baptême (${baptismSelection.baptismFactId}) — ${JSON.stringify(baptismSelection.factSelect)}`);
      } catch (error) {
        referentialError = error;
        console.log(`001G T2 — contrôle R81 du brouillon en échec, poursuite du scénario : ${error.message}`);
      }
      await closeAttestationModal(page);

      /* 5 : enregistrement, rechargement, relecture. */
      await page.locator("#savePersonBtn").click();
      await page.waitForFunction(() => document.getElementById("personPageEditHost").hidden, undefined, { timeout: 20000 });
      const savedT2 = await logState("T2 après enregistrement");
      assert.ok(savedT2.lifeEvents.some(event => event.kind === "baptism"),
        `R78 : le baptême est enregistré dans la session Personne — ${JSON.stringify(savedT2.lifeEvents)}`);
      await boot(page, server);
      await openPerson(page);
      const reloadedT2 = await logState("T2 après rechargement");
      assert.ok(reloadedT2.lifeEvents.some(event => event.kind === "baptism"),
        `R78 : le baptême est toujours présent après rechargement — ${JSON.stringify(reloadedT2.lifeEvents)}`);
      const reloadedEventCard = page.locator('#personPageDetailedJourney [data-journey-entry-kind="event"]').filter({ hasText: "Baptême" });
      await reloadedEventCard.waitFor({ state: "visible", timeout: 8000 });
      const reloadedEventCount = await reloadedEventCard.locator(".life-entry-attestation-count").innerText().catch(() => "(compteur absent)");
      assert.equal(reloadedEventCount.trim(), "1 justificatif",
        `R78/R71 : le compteur du baptême affiche « 1 justificatif » après rechargement — observé "${reloadedEventCount.trim()}"`);
      const reloadedT2Cards = researchCards(reloadedT2, reloadedT2.display);
      assert.ok(reloadedT2Cards.some(card => /baptême/i.test(card.text)),
        `R71 : le justificatif du baptême est présent dans Recherches après rechargement — ${JSON.stringify(reloadedT2Cards)}`);
      if (referentialError) throw referentialError;
    });

    /* ───────────────────────── T3 — Référentiel exhaustif ───────────────────────── */
    await runScenario("T3 — référentiel exhaustif et faits multiples (R81)", async () => {
      await boot(page, server);
      await openPerson(page);
      await enterEdit(page);

      /* Contrôle de justifiabilité d’un mariage depuis la fiche Personne. */
      const marriageReachable = await page.evaluate(() => {
        const card = document.querySelector('#personPageFamily [data-family-card], #personRelationsPanel [data-family-card]');
        return Boolean(card) || /Mariage|Union/.test(document.getElementById("personPageFamily")?.textContent
          || document.getElementById("personRelationsContent")?.textContent || "");
      });

      await openCollection(page);
      await selectDocument(page, "g-doc-2", "premier exemplaire");
      await page.locator('#personAttestationDialog [data-collection-step="informations"]').click();
      await page.locator('[data-collected-action="justify"]').click();
      await pickSubject(page, "person:g-person");

      const referenceState = await logState("T3 référentiel");
      const options = referenceState.typeSelect.options || [];
      const groups = referenceState.typeSelect.groups || [];
      const labels = options.map(option => option.label);
      assert.ok(groups.includes("Naissance"),
        `R81 : la catégorie « Naissance » existe — groupes=${JSON.stringify(groups)}`);
      assert.ok(groups.includes("Décès et état de vie"),
        `R81 : la catégorie « Décès et état de vie » existe — groupes=${JSON.stringify(groups)}`);
      for (const expected of ["Décès", "Résidence", "Profession / activité", "Baptême", "Service militaire"]) {
        assert.ok(labels.includes(expected),
          `R81 : le type « ${expected} » est proposé — options=${JSON.stringify(options)}`);
      }
      const forbidden = [...labels, ...groups].filter(label => /Aucun rattachement/.test(label));
      assert.deepEqual(forbidden, [],
        `R81 : aucune option ni groupe ne mentionne « Aucun rattachement » — ${JSON.stringify(forbidden)}`);
      const nestedAttributes = options.filter(option => /^(Date de|Lieu de)/.test(option.label));
      assert.deepEqual(nestedAttributes, [],
        `R81 : aucune catégorie d’attribut « Date de … » / « Lieu de … » — ${JSON.stringify(nestedAttributes)}`);
      if (labels.includes("Mariage")) {
        console.log(`001G T3 — info : l’option « Mariage » est proposée (groupes=${JSON.stringify(groups)}).`);
      } else if (marriageReachable) {
        assert.fail(`R81 : la fiche Personne expose une union justifiable mais l’option « Mariage » manque — options=${JSON.stringify(options)}`);
      } else {
        console.log(`001G T3 — preuve à rapporter : le mariage n’est pas justifiable depuis la fiche Personne avec ce seed (union atteignable=${marriageReachable}) ; l’option « Mariage » n’est donc pas exigée. options=${JSON.stringify(options)}`);
      }

      /* 3 : deux résidences, distinguées, sans « Aucun rattachement ». */
      await page.locator("#journeyAssociationType").selectOption("residence");
      const residenceState = await state();
      const residenceOptions = residenceState.factSelect.options || [];
      const realResidences = residenceOptions.filter(option => option.value);
      console.log(`001G T3 résidences : ${JSON.stringify(residenceState.factSelect)}`);
      assert.equal(realResidences.length, 2,
        `R81 : le sélecteur de fait propose les 2 résidences — ${JSON.stringify(residenceState.factSelect)}`);
      assert.equal(residenceState.factSelect.options.some(option => option.label === "Aucun rattachement"), false,
        `R81 : aucune option « Aucun rattachement » pour les résidences — ${JSON.stringify(residenceOptions)}`);
      assert.ok(realResidences.every(option => option.label),
        `R81 : aucune résidence n’a de libellé vide — ${JSON.stringify(realResidences)}`);
      assert.notEqual(realResidences[0].label, realResidences[1].label,
        `R81 : les 2 résidences sont distinguées par leurs informations (lieu/date) — ${JSON.stringify(realResidences)}`);
      const residencePlaceholder = residenceOptions.find(option => !option.value);
      if (residenceState.factSelect.value === "") {
        assert.ok(residencePlaceholder && /Choisissez/.test(residencePlaceholder.label),
          `R81 : une valeur vide n’est admise qu’avec un libellé explicite « Choisissez… » — ${JSON.stringify(residenceOptions)}`);
      } else {
        assert.ok(residenceState.factSelect.options.some(option => option.value === residenceState.factSelect.value),
          `R81 : la valeur sélectionnée correspond à une option existante — ${JSON.stringify(residenceState.factSelect)}`);
      }

      /* 4 : type sans fait enregistré → orientation vers « Relever », ajout bloqué. */
      const divorceType = options.find(option => option.value === "event:divorce" || option.label === "Divorce");
      assert.ok(divorceType,
        `R81 : un type d’événement sans occurrence (Divorce) est proposé pour vérifier l’orientation « Relever » — ${JSON.stringify(options)}`);
      await page.locator("#journeyAssociationType").selectOption(divorceType.value);
      const missingState = await state();
      console.log(`001G T3 fait sans occurrence : ${JSON.stringify({ factSelect: missingState.factSelect, status: missingState.missingFactStatus, errors: missingState.journeyErrors, add: missingState.addButtons })}`);
      assert.ok(missingState.missingFactStatus.some(text => /Relever/.test(text)),
        `R81 : un message de statut oriente vers « Relever » quand aucun fait n’existe — ${JSON.stringify(missingState.missingFactStatus)}`);
      const beforeBlockedAdd = missingState.associationCount;
      const addButton = page.locator("[data-journey-association-add]");
      const nextButton = page.locator("#personAttestationDialog [data-collection-next]");
      let nextWasEnabled = false;
      if (await addButton.count() && await addButton.first().isEnabled()) {
        await addButton.first().click();
      } else {
        nextWasEnabled = await nextButton.isEnabled();
        if (nextWasEnabled) await nextButton.click();
        else console.log("001G T3 — info : l’action Continuer/ajout est désactivée, l’ajout est donc bloqué à l’interface.");
      }
      await page.waitForTimeout(400);
      const afterBlockedAdd = await state();
      console.log(`001G T3 après tentative d’ajout sans fait : ${JSON.stringify({ associationCount: afterBlockedAdd.associationCount, errors: afterBlockedAdd.journeyErrors, add: afterBlockedAdd.addButtons, nextWasEnabled })}`);
      assert.equal(afterBlockedAdd.associationCount, beforeBlockedAdd,
        `R81 : aucun rattachement n’est créé quand aucun fait n’existe (orientation « Relever ») — erreurs=${JSON.stringify(afterBlockedAdd.journeyErrors)}`);
      assert.ok(afterBlockedAdd.journeyErrors.length > 0 || !nextWasEnabled,
        `R81 : l’ajout sans fait est bloqué par une erreur explicite ou une action désactivée — ${JSON.stringify(afterBlockedAdd.journeyErrors)}`);

      /* 5 : fermeture propre. */
      await closeAttestationModal(page);
      assert.equal(await page.locator("#personAttestationDialog").evaluate(dialog => dialog.open), false,
        "R72 : la modale se ferme proprement après le référentiel");
    });

    assert.deepEqual(pageErrors, [], `aucune erreur JavaScript dans le parcours — ${JSON.stringify(pageErrors)}`);
    console.log(`001G — confirmations système observées : ${JSON.stringify(browserDialogs)}`);
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
