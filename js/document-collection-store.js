/* Couche de persistance du moteur de collecte documentaire (lot 01-E).

   Ce module ne contient AUCUNE règle métier propre : il branche les opérations
   du moteur sur les mécanismes validés en B4 — la callable métier fermée
   `genealogyBusinessCommand` pour les affirmations, le store d'affirmations
   pour la relecture, le circuit de propositions pour un contributeur non
   administrateur, et les justificatifs existants pour un rapprochement.

   Toutes les dépendances sont injectées : ni import Firebase, ni DOM, ni
   réseau. Une opération refusée par le serveur n'est jamais contournée : elle
   est reportée telle quelle sur l'information concernée, avec son code et son
   message, et l'utilisateur dispose du circuit de contribution existant. */

import {
  applyCollectionRegistrationResults,
  prepareCollectionRegistration
} from "./document-collection-engine.js";
import { createGenealogyProof, PROOF_RELATIONS } from "./genealogy-proofs.js";
import { createProposalDraft } from "./genealogy-collaboration.js";
import { assertionKindCompatibleWithFact } from "./justification-targets.js";
import { factTargetsForTemplateItem } from "./document-collection-templates.js";

/** Une cible de Foyer se reconnaît à l'identité dérivée de son fait : la
    personne propriétaire n'est alors pas portée par `factOwnerPersonId` mais
    le Foyer lui-même (rattachement à la famille, pas à une autre personne). */
function isFamilyOwnedFact(factId, factType) {
  const id = typeof factId === "string" ? factId : "";
  if (id.startsWith("legacy-parent-child~") || id.startsWith("fact~family")) return true;
  return false;
}

/** Contrôles structurels d'un rapprochement information ↔ fait (G01/GF01).
    Aucune sémantique approximative : compatibilité de nature par table
    déclarative, restriction éventuelle par les métadonnées de la suggestion,
    sujet couvrant le fait, confirmation réservée à un sujet identifié. Les
    contradictions et mentions ambiguës restent possibles. La compatibilité
    porte sur la nature et le sujet, jamais sur l'égalité des valeurs. */
function validateAssertionReconciliation({ assertionKind, subjectPersonIds, factId = null, factType, factOwnerPersonId, relation, factTargets = null }) {
  if (factType && !assertionKindCompatibleWithFact(assertionKind, factType, { factTargets })) {
    throw new TypeError("Ce fait n’est pas compatible avec la nature de cette information : le rapprochement est refusé.");
  }
  const subjects = Array.isArray(subjectPersonIds) ? subjectPersonIds.filter(Boolean) : [];
  if (isFamilyOwnedFact(factId, factType)) {
    /* Fait de Foyer : le rapprochement exige un sujet identifié appartenant à
       la famille. L'appartenance est vérifiée sur les données persistées à la
       persistance (règles Firestore) ; le sélecteur n'offre que des familles
       contenant un sujet. */
    if (!subjects.length) {
      throw new TypeError("Un rapprochement vers un fait de famille exige au moins un sujet identifié sur l’information.");
    }
  } else if (factOwnerPersonId && !subjects.includes(factOwnerPersonId)) {
    throw new TypeError("Le fait sélectionné concerne une personne absente des sujets de l’information.");
  }
  if (relation === "supports" && !subjects.length) {
    throw new TypeError("Une confirmation exige un sujet identifié : utilisez « Mentionne » ou « Ambiguë ».");
  }
}

/** Justificatif citant une affirmation et sa révision exacte : construit
    identiquement depuis un état de collecte ou une affirmation déjà
    enregistrée (G03), sans jamais modifier l'affirmation ni le fait. */
function buildAssertionReconciliationProof({ assertionId, assertionRevisionId, assertion, factId, factType, factRevisionId = null, factOwnerPersonId = null, relation, scope, makeId }) {
  const reference = assertion?.references?.[0] || {};
  return createGenealogyProof({
    id: makeId(),
    factId,
    factType: factType || "profession",
    factOwnerPersonId,
    personIds: assertion?.subjectPersonIds ?? [],
    documentId: assertion?.documentId ?? null,
    pageId: reference.pageId ?? null,
    passageId: reference.passageId ?? null,
    transcriptionRevisionId: reference.transcriptionRevisionId ?? null,
    citationIt: assertion?.literalValue ?? null,
    citationFr: assertion?.normalizedValue ?? null,
    sourceValue: assertion?.normalizedValue ?? assertion?.literalValue ?? null,
    relation,
    referenceDateInfo: assertion?.eventDateInfo ?? assertion?.referenceDateInfo ?? null,
    assertionId,
    assertionRevisionId,
    factRevisionId: factRevisionId ?? null,
    scope: scope ?? null
  });
}

/** États fonctionnels d'exploitation d'un document (§12). Distincts du statut
    de transcription, de l'identification des personnes, du rattachement des
    affirmations et de la validation des faits officiels. */
export const DOCUMENT_EXPLOITATION_STATES = Object.freeze(["not-started", "in-progress", "exploited"]);
export const DOCUMENT_EXPLOITATION_LABELS = Object.freeze({
  "not-started": "Non exploité",
  "in-progress": "En cours d’exploitation",
  "exploited": "Exploité"
});

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label} doit être une chaîne non vide`);
  return value;
}

function isoNow(now) {
  if (now === undefined || now === null) return new Date().toISOString();
  if (now instanceof Date) return now.toISOString();
  if (typeof now === "string" && !Number.isNaN(Date.parse(now))) return new Date(now).toISOString();
  throw new TypeError("now doit être une date ou un horodatage ISO");
}

function storeNow(now) {
  return isoNow(typeof now === "function" ? now() : now);
}

function defaultMakeId() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function errorCode(error) {
  const raw = error?.code ?? error?.status ?? "unknown";
  return String(raw).split("/").pop();
}

/* ── GF09 : messages d'erreur compréhensibles ──────────────────────────────
   L'utilisateur reçoit une phrase utile ; le détail technique part au
   journal (console). Les messages de la callable métier sont déjà en
   français et précis : ils sont conservés tels quels. */
const FAILURE_MESSAGES = Object.freeze({
  "permission-denied": "Autorisation insuffisante pour cette opération. Vos saisies sont conservées : reprenez avec un compte autorisé.",
  "unauthenticated": "Connexion requise : reconnectez-vous pour enregistrer. Vos saisies sont conservées.",
  "failed-precondition": "Les données ont changé depuis votre lecture : vérifiez puis réessayez. Vos saisies sont conservées.",
  "not-found": "Une référence nécessaire n’est plus disponible : vérifiez le document ou le fait visé. Vos saisies sont conservées.",
  "unavailable": "Service temporairement indisponible : vos données sont conservées, vous pouvez réessayer.",
  "deadline-exceeded": "Le serveur n’a pas répondu à temps : vos données sont conservées, vous pouvez réessayer.",
  "resource-exhausted": "Le service est momentanément saturé : vos données sont conservées, réessayez dans un instant.",
  "internal": "Échec technique non identifié : vos données sont conservées, vous pouvez réessayer."
});

/* Messages du SDK Firestore reconnaissables comme techniques (anglais, sans
   cause métier) : ils sont remplacés par une phrase utile. Tout autre message
   non vide — notamment celui de la callable métier, en français et précis —
   est conservé tel quel (GF09 : ne jamais masquer une cause réelle). */
const TECHNICAL_ERROR_MESSAGE = /^(Missing or insufficient|Failed to|The (operation|query|document)|Client is offline|Could not reach|No document|Document not found|Document already exists|Too many|internal|Not Found|Unavailable|Deadline|Permission denied)/i;

/**
 * Phrase destinée à l'utilisateur pour un échec (GF09).
 * - erreur locale sans code : message métier déjà en français, conservé ;
 * - message serveur non technique : conservé (cause réelle) ;
 * - message technique ou absent : traduit par code, détail au journal.
 */
export function describeCollectionFailure(error, fallback = "L’opération n’a pas pu être effectuée. Vos saisies sont conservées.") {
  const rawCode = String(error?.code ?? error?.status ?? "");
  const own = String(error?.message || "").trim();
  if (!rawCode) return own || fallback;
  const key = errorCode(error);
  if (key === "invalid-argument" || key === "data-loss") {
    /* La callable décrit précisément le champ fautif : on le garde. */
    return own || fallback;
  }
  if (own && !TECHNICAL_ERROR_MESSAGE.test(own)) return own;
  return FAILURE_MESSAGES[key] || fallback;
}

/** Journalisation du détail technique (jamais présenté à l'utilisateur). */
function logCollectionFailure(scope, error) {
  try {
    console.error(`[${scope}]`, errorCode(error), error?.message || error);
  } catch {
    /* Le journal est best effort : il ne doit jamais faire échouer l'opération. */
  }
}

/* ── Exploitation progressive d'un document ───────────────────────────── */

/** Normalise l'état porté par un document ; un document historique sans champ
    reste « non exploité » : aucune migration, aucun réécriture automatique. */
export function readExploitationState(document) {
  const value = document?.exploitationState;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { value: "not-started", updatedAt: null, updatedBy: null };
  }
  return {
    value: DOCUMENT_EXPLOITATION_STATES.includes(value.value) ? value.value : "not-started",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    updatedBy: typeof value.updatedBy === "string" ? value.updatedBy : null
  };
}

/** Construit l'état d'exploitation issu d'une DÉCISION explicite de
    l'utilisateur. Toute transition est permise, y compris la reprise d'un
    document déjà considéré comme exploité. */
export function createExploitationState({ value, uid = null, now } = {}) {
  if (!DOCUMENT_EXPLOITATION_STATES.includes(value)) {
    throw new TypeError(`État d’exploitation inconnu : ${value}`);
  }
  return { value, updatedAt: isoNow(now), updatedBy: uid === null ? null : requireNonEmptyString(uid, "uid") };
}

/** Écriture partielle à appliquer au document (clé `exploitationState`). */
export function buildExploitationUpdate(value, { uid = null, now } = {}) {
  return { exploitationState: createExploitationState({ value, uid, now }) };
}

/* ── Construction du store ────────────────────────────────────────────── */

/**
 * @param {object} deps dépendances injectées :
 *   - `businessCommand(name, payload)` : callable métier (obligatoire pour enregistrer) ;
 *   - `assertionStore` : lecteur d'affirmations (`listByDocument`, `getCurrent`) ;
 *   - `collaborationStore` : circuit de propositions existant ;
 *   - `proofWriter(proof)` : écriture d'un justificatif (admin uniquement) ;
 *   - `documentWriter(documentId, patch)` : écriture des métadonnées de document ;
 *   - `makeId()`, `now()` : injectés pour les tests déterministes.
 */
export function createDocumentCollectionStore({
  businessCommand = null,
  assertionStore = null,
  collaborationStore = null,
  proofWriter = null,
  documentWriter = null,
  makeId = defaultMakeId,
  now = () => new Date().toISOString()
} = {}) {
  const requireBusinessCommand = () => {
    if (typeof businessCommand !== "function") {
      throw new TypeError("La callable métier est obligatoire pour enregistrer une collecte");
    }
    return businessCommand;
  };

  /**
   * Enregistre la sélection valide de la collecte, information par information.
   * Les identifiants ont déjà été figés par le moteur : un nouvel essai rejoue
   * exactement les mêmes commandes, que le serveur traite en idempotence.
   * Un refus serveur (dont `permission-denied`) ne bloque jamais les autres
   * informations et n'efface aucune saisie.
   */
  async function registerSelection(state, { reason } = {}) {
    const command = requireBusinessCommand();
    const prepared = prepareCollectionRegistration(state, { now: storeNow(now), makeId, reason });
    const results = [];
    for (const request of prepared.payloads) {
      try {
        const result = await command(request.name, request.payload);
        results.push({ itemId: request.itemId, ok: true, result: result ?? {} });
      } catch (error) {
        /* GF09 : message utile pour l'utilisateur, détail technique au journal. */
        logCollectionFailure("collecte", error);
        results.push({
          itemId: request.itemId, ok: false,
          error: { code: errorCode(error), message: describeCollectionFailure(error) }
        });
      }
    }
    const applied = applyCollectionRegistrationResults(prepared.state, results, { now: storeNow(now) });
    return { ...applied, payloads: prepared.payloads, skipped: prepared.skipped };
  }

  /** Relecture des affirmations déjà enregistrées pour ce document, avec leur
      révision courante (provenance exacte, CA06). */
  async function readDocumentAssertions(documentId, { pageSize = 50 } = {}) {
    if (!assertionStore) throw new TypeError("Le lecteur d’affirmations est requis pour la relecture");
    requireNonEmptyString(documentId, "documentId");
    const page = await assertionStore.listByDocument(documentId, { pageSize });
    const items = [];
    for (const head of page.items || []) {
      const current = await assertionStore.getCurrent(head.id);
      items.push({
        id: head.id,
        documentId: head.documentId,
        sourceId: head.sourceId ?? null,
        revisionId: head.revisionId,
        version: head.version,
        subjectPersonIds: [...(head.subjectPersonIds || [])],
        data: current?.revision?.data ?? null
      });
    }
    return { items, nextCursor: page.nextCursor ?? null };
  }

  /**
   * Voie de contribution pour un utilisateur qui n'est PAS administrateur :
   * le circuit de propositions existant (type `assertion`, déjà prévu par les
   * règles) — aucun privilège supplémentaire, aucune écriture officielle.
   */
  function buildAssertionProposal(state, { actorUid, itemIds = [], targetId = null, payload = null } = {}) {
    if (!collaborationStore) throw new TypeError("Le circuit de propositions est requis");
    requireNonEmptyString(actorUid, "actorUid");
    const selection = (itemIds.length ? itemIds : state.items.filter(item => item.selected).map(item => item.id))
      .map(itemId => {
        const item = state.items.find(entry => entry.id === itemId);
        if (!item) throw new TypeError(`Information inconnue : ${itemId}`);
        return item;
      });
    if (!selection.length) throw new TypeError("Aucune information sélectionnée pour la proposition");
    const proposal = createProposalDraft({
      id: makeId(),
      type: "assertion",
      authorUid: actorUid,
      targetType: "document",
      targetId: targetId ?? state.documentId,
      payload: payload ?? {
        collectionId: state.collectionId,
        documentId: state.documentId,
        items: selection.map(item => ({
          itemId: item.id,
          label: item.label,
          kind: item.kind,
          assertion: item.assertion
        }))
      }
    });
    return { proposal, selection: selection.map(item => item.id) };
  }

  /** Crée puis soumet la proposition : la soumission n'est ouverte qu'au rôle
      `member` auteur, conformément au circuit existant. */
  async function submitContributionProposal(state, { actorUid, actorRole, itemIds = [] } = {}) {
    const { proposal, selection } = buildAssertionProposal(state, { actorUid, itemIds });
    const creationEventId = makeId();
    await collaborationStore.createProposal({ proposal, eventId: creationEventId, actorUid });
    let submissionEventId = null;
    if (actorRole === "member") {
      submissionEventId = makeId();
      await collaborationStore.submitProposal({ proposalId: proposal.id, eventId: submissionEventId, actorUid });
    }
    return {
      proposalId: proposal.id,
      status: actorRole === "member" ? "pending" : "draft",
      items: selection,
      events: { creationEventId, submissionEventId }
    };
  }

  /**
   * Applique UN rapprochement préparé : action distincte, explicite et
   * autorisée. Exige une affirmation déjà enregistrée afin de citer sa révision
   * exacte ; l'écriture du justificatif est réservée à l'administrateur et
   * délégée à `proofWriter`. L'affirmation elle-même n'est jamais modifiée.
   */
  async function applyItemReconciliation(state, itemId, { actorRole } = {}) {
    const item = state.items.find(entry => entry.id === itemId);
    if (!item) throw new TypeError(`Information inconnue : ${itemId}`);
    if (!item.reconciliation) throw new TypeError("Aucun rapprochement préparé pour cette information");
    if (item.status !== "registered" || !item.registration?.assertionId) {
      throw new TypeError("Le rapprochement exige une affirmation déjà enregistrée");
    }
    if (["fact-attachment", "partial-justification"].includes(item.reconciliation.kind) && !item.reconciliation.factId) {
      throw new TypeError("Le rapprochement exige un fait existant");
    }
    if (actorRole !== "admin") {
      const error = new Error("Le rattachement à un fait officiel est réservé aux administrateurs.");
      error.code = "permission-denied";
      throw error;
    }
    if (typeof proofWriter !== "function") throw new TypeError("L'écriture des justificatifs est indisponible");
    /* G01/GF01 : contrôles structurels avant toute écriture — compatibilité de
       nature information/fait, restriction aux cibles admises par les
       métadonnées de la suggestion, sujet couvrant le fait, et confirmation
       réservée à un sujet identifié (aucune classification sémantique : la
       table est déclarative dans le registre des cibles). */
    validateAssertionReconciliation({
      assertionKind: item.kind,
      subjectPersonIds: item.assertion?.subjectPersonIds || [],
      factId: item.reconciliation.factId || null,
      factType: item.reconciliation.factType || null,
      factOwnerPersonId: item.reconciliation.factOwnerPersonId || null,
      relation: item.reconciliation.relation || "mentions",
      factTargets: factTargetsForTemplateItem(state.templateId, item.templateKey)
    });
    const proof = buildAssertionReconciliationProof({
      assertionId: item.registration.assertionId,
      assertionRevisionId: item.registration.revisionId,
      assertion: item.assertion,
      factId: item.reconciliation.factId,
      factType: item.reconciliation.factType,
      factRevisionId: item.reconciliation.factRevisionId || null,
      factOwnerPersonId: item.reconciliation.factOwnerPersonId || null,
      relation: PROOF_RELATIONS.includes(item.reconciliation.relation) ? item.reconciliation.relation : "mentions",
      scope: item.reconciliation.scope ?? null,
      makeId
    });
    const written = await proofWriter(proof);
    return { proof: written ?? proof, kind: item.reconciliation.kind };
  }

  /** G03 : rattacher une affirmation DÉJÀ enregistrée à un fait, directement
      depuis la fiche Document, sans recréer l'affirmation ni passer par la
      fiche Personne. Conserve l'identifiant, la révision, la provenance, les
      sujets, les passages et les incertitudes de l'affirmation ; les autres
      rapprochements existants ne sont pas modifiés (chaque rapprochement est
      une preuve distincte). Le fait officiel n'est jamais modifié. */
  async function reconcileRegisteredAssertion({ assertion, assertionRevisionId, factId, factType, factRevisionId = null, factOwnerPersonId = null, relation = "mentions", scope = null, reason = "" } = {}) {
    if (!assertion || typeof assertion !== "object") throw new TypeError("L’affirmation à rattacher est requise");
    if (typeof assertion.id !== "string" || !assertion.id) throw new TypeError("L’affirmation doit porter un identifiant");
    if (!assertionRevisionId) throw new TypeError("La révision exacte de l’affirmation est requise");
    if (!factId || !factType) throw new TypeError("Un fait existant est requis pour le rapprochement");
    if (!PROOF_RELATIONS.includes(relation)) throw new TypeError("Qualification documentaire non reconnue");
    if (!scope && relation !== "ambiguous") throw new TypeError("Une portée de justificatif est requise");
    if (typeof proofWriter !== "function") throw new TypeError("L'écriture des justificatifs est indisponible");
    validateAssertionReconciliation({
      assertionKind: assertion.kind,
      subjectPersonIds: assertion.subjectPersonIds || [],
      factId,
      factType,
      factOwnerPersonId,
      relation,
      /* Une affirmation déjà enregistrée ne porte plus les métadonnées de sa
         suggestion : seule la nature de l'information décide (GF01). */
      factTargets: null
    });
    const proof = buildAssertionReconciliationProof({
      assertionId: assertion.id,
      assertionRevisionId,
      assertion,
      factId,
      factType,
      factRevisionId,
      factOwnerPersonId,
      relation,
      scope,
      reason,
      makeId
    });
    const written = await proofWriter(proof);
    return { proof: written ?? proof, assertionId: assertion.id };
  }

  /** Écriture (ou retour du payload) de l'état d'exploitation du document. */
  async function setDocumentExploitationState(documentId, { value, uid = null } = {}) {
    requireNonEmptyString(documentId, "documentId");
    const patch = buildExploitationUpdate(value, { uid, now: storeNow(now) });
    if (typeof documentWriter === "function") {
      await documentWriter(documentId, patch);
      return { documentId, exploitationState: patch.exploitationState };
    }
    return { documentId, patch };
  }

  return Object.freeze({
    registerSelection,
    readDocumentAssertions,
    buildAssertionProposal,
    submitContributionProposal,
    applyItemReconciliation,
    reconcileRegisteredAssertion,
    setDocumentExploitationState
  });
}
