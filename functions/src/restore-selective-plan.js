import { createHash } from "node:crypto";
import { comparableValue, sameFirestoreValue } from "./restore-core.js";
import { buildLegacyParentChildIdentityId } from "../shared/js/genealogy-identities.js";
import { familyPersonIds, getPersonTreeMembership, MAIN_TREE_ID } from "../shared/js/tree-model.js";

const digest = value => createHash("sha256").update(JSON.stringify(comparableValue(value))).digest("hex");
const validPath = value => typeof value === "string" && /^[^/]+\/[^/]+$/.test(value);
const DOCUMENT_REFERENCE_KEYS = Object.freeze(new Set([
  "documentId", "documentIds", "targetId", "targetIds", "targetDocumentId", "targetDocumentIds"
]));

function collectDocumentReferences(value, out, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  // Les blobs Firestore (notamment documentChunks) ne contiennent pas de
  // références métier à parcourir octet par octet.
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectDocumentReferences(item, out, seen);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (DOCUMENT_REFERENCE_KEYS.has(key) && typeof nested === "string" && nested) out.add(nested);
    if (DOCUMENT_REFERENCE_KEYS.has(key) && Array.isArray(nested)) {
      for (const id of nested) if (typeof id === "string" && id) out.add(id);
    }
    if (key === "resourceRef" && typeof nested === "string") {
      const chunks = "firestore-chunks:";
      const prefix = ["legacy-document:", "embedded:"].find(value => nested.startsWith(value));
      const parts = nested.startsWith(chunks)
        ? (() => { const split = nested.slice(chunks.length).split(":"); split.pop(); return split.join(":"); })()
        : prefix
          ? nested.slice(prefix.length)
          : null;
      if (parts) out.add(parts);
    }
    collectDocumentReferences(nested, out, seen);
  }
}

// Composantes fortement connexes, calculées sans récursion pour les archives
// volumineuses. Les composants sont ordonnés dépendances avant dépendants.
export function groupSelectiveCreates(operations) {
  const creates = operations.filter(item => item.action === "create");
  const paths = new Set(creates.map(item => item.path));
  const graph = new Map(creates.map(item => [item.path, item.dependencies.filter(path => paths.has(path))]));
  const reverse = new Map(creates.map(item => [item.path, []]));
  for (const [path, deps] of graph) for (const dep of deps) reverse.get(dep).push(path);
  const visited = new Set();
  const order = [];
  for (const start of paths) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack = [[start, 0]];
    while (stack.length) {
      const top = stack.at(-1);
      const edges = graph.get(top[0]);
      if (top[1] < edges.length) {
        const next = edges[top[1]++];
        if (!visited.has(next)) { visited.add(next); stack.push([next, 0]); }
      } else {
        order.push(top[0]);
        stack.pop();
      }
    }
  }
  visited.clear();
  const groups = [];
  for (const start of order.reverse()) {
    if (visited.has(start)) continue;
    const group = [];
    const stack = [start];
    visited.add(start);
    while (stack.length) {
      const path = stack.pop();
      group.push(path);
      for (const next of reverse.get(path)) if (!visited.has(next)) { visited.add(next); stack.push(next); }
    }
    groups.push(group.sort());
  }
  return groups.reverse();
}

// Inventaire indicatif, non exhaustif : il ne doit pas armer une écriture.
// Seules les références documentaires historiques des révisions source peuvent
// être externes; elles restent bloquantes dans le plan sélectif.
export function inventoryKnownRestoreDependencies(records) {
  if (!Array.isArray(records)) throw new Error("Liste d'enregistrements requise.");
  const dependencies = new Map();
  const unresolvedReferences = [];
  const revisionHeads = {
    sourceRevisions: "sourceDocuments", transcriptionRevisions: "transcriptionHeads",
    genealogyProofRevisions: "genealogyProofs", conclusionRevisions: "factConclusions",
    genealogyAssertionRevisions: "genealogyAssertions", genealogyFactRevisions: "genealogyFacts"
  };
  const headRevisions = Object.fromEntries(Object.entries(revisionHeads).map(([revision, head]) => [head, revision]));
  const eventTargets = {
    source: ["sourceDocuments", "sourceRevisions"],
    transcription: ["transcriptionHeads", "transcriptionRevisions"],
    proof: ["genealogyProofs", "genealogyProofRevisions"],
    conclusion: ["factConclusions", "conclusionRevisions"],
    assertion: ["genealogyAssertions", "genealogyAssertionRevisions"],
    fact: ["genealogyFacts", "genealogyFactRevisions"]
  };
  const knownPaths = new Set(records.map(row => `${row.collection}/${row.id}`));
  const externalDependencies = new Map();
  const relationshipFamilies = new Map();
  for (const row of records.filter(item => item.collection === "families")) {
    for (const link of row.data?.parentChildLinks || []) {
      const ids = [link?.id];
      if (row.id && link?.parentId && link?.childId) {
        ids.push(buildLegacyParentChildIdentityId(row.id, link.parentId, link.childId));
      }
      for (const id of ids.filter(Boolean)) {
        if (!relationshipFamilies.has(id)) relationshipFamilies.set(id, new Set());
        relationshipFamilies.get(id).add(row.id);
      }
    }
  }
  for (const row of records) {
    const path = `${row.collection}/${row.id}`;
    if (!validPath(path) || !row.data || typeof row.data !== "object" || dependencies.has(path)) {
      throw new Error(`Enregistrement invalide ou dupliqué : ${path}.`);
    }
    const found = new Set();
    const add = (collection, id) => {
      if (id == null || id === "") return;
      const target = `${collection}/${id}`;
      if (typeof id !== "string" || !validPath(target)) throw new Error(`Référence invalide : ${path} → ${target}.`);
      found.add(target);
    };
    const data = row.data;
    if (row.collection === "people") {
      for (const id of data.partnerIds || []) add("people", id);
      for (const id of data.childIds || []) add("people", id);
      if (data.professionFactLinks != null) {
        if (typeof data.professionFactLinks !== "object" || Array.isArray(data.professionFactLinks)) {
          throw new Error(`Marqueurs de faits invalides : ${path}.`);
        }
        for (const [factId, legacyKey] of Object.entries(data.professionFactLinks)) {
          if (typeof legacyKey !== "string" || !legacyKey) throw new Error(`Marqueur de fait invalide : ${path}.`);
          add("genealogyFacts", factId);
        }
      }
      const membership = getPersonTreeMembership(data);
      if (membership.type === "unavailable") throw new Error(`Affectation d'arbre invalide : ${path}.`);
      if (membership.type === "assigned" && membership.treeId !== MAIN_TREE_ID) add("trees", membership.treeId);
    }
    if (row.collection === "families") {
      for (const id of data.partnerIds || []) add("people", id);
      for (const id of data.childIds || []) add("people", id);
      for (const link of data.parentChildLinks || []) {
        add("people", link.parentId);
        add("people", link.childId);
      }
      for (const id of familyPersonIds(data)) add("people", id);
    }
    if (row.collection === "documents") {
      for (const id of data.personIds || []) add("people", id);
      for (const page of data.pages || []) for (const photo of page.photographs || []) {
        for (const rendition of ["original", "preview"]) {
          const reference = photo?.[rendition]?.resourceRef;
          if (!reference) continue;
          let documentId;
          if (typeof reference === "string" && reference.startsWith("firestore-chunks:")) {
            const parts = reference.slice("firestore-chunks:".length).split(":");
            const version = parts.pop();
            if (version) documentId = parts.join(":");
          } else if (typeof reference === "string") {
            const prefix = ["legacy-document:", "embedded:"].find(value => reference.startsWith(value));
            if (prefix) documentId = reference.slice(prefix.length);
          }
          if (!documentId || !knownPaths.has(`documents/${documentId}`)) {
            throw new Error(`Ressource documentaire non inventoriée : ${path} → ${reference}.`);
          }
          if (documentId !== row.id) add("documents", documentId);
        }
      }
    }
    if (row.collection === "tasks") add("people", data.personId);
    if (row.collection === "documentChunks") add("documents", data.documentId);
    if (headRevisions[row.collection]) {
      add(headRevisions[row.collection], data.revisionId);
      add("genealogyEvents", data.eventId);
    }
    if (revisionHeads[row.collection]) {
      add(revisionHeads[row.collection], data.objectId);
      add(row.collection, data.previousRevisionId);
      add("genealogyEvents", data.eventId);
    }
    if (row.collection === "documentPersonMentions") {
      add("documents", data.documentId);
      add("people", data.personId);
      add("genealogyEvents", data.eventId);
      if (data.status === "active") add("documentPersonMentionKeys", data.duplicateKeyId);
    }
    if (row.collection === "documentPersonMentionKeys") {
      add("documentPersonMentions", data.mentionId);
      add("documents", data.documentId);
      add("people", data.personId);
    }
    if (row.collection === "genealogyEvents") {
      if (data.objectType === "person") {
        add("people", data.objectId);
      } else if (eventTargets[data.objectType]) {
        const [head, revision] = eventTargets[data.objectType];
        add(head, data.objectId);
        add(revision, data.newVersionId);
        add(revision, data.previousVersionId);
      } else if (data.objectType === "documentPersonMention") {
        add("documentPersonMentions", data.objectId);
      } else if (data.objectType === "proposal") {
        add("genealogyProposals", data.objectId);
      } else if (data.objectType || data.objectId) {
        unresolvedReferences.push({ path, type: data.objectType || null, id: data.objectId || null });
      }
    }
    if (row.collection === "genealogyProposals" || row.collection === "genealogyNotifications") {
      const type = row.collection === "genealogyProposals" ? data.targetType : data.objectType;
      const id = row.collection === "genealogyProposals" ? data.targetId : data.objectId;
      const targets = {
        document: ["documents"], source: ["sourceDocuments", "documents"],
        transcription: ["transcriptionHeads"], proof: ["genealogyProofs"],
        assertion: ["genealogyAssertions"], conclusion: ["factConclusions"],
        fact: ["genealogyFacts"], proposal: ["genealogyProposals"],
        person: ["people"], family: ["families"]
      };
      if (type || id) {
        const matches = (targets[type] || []).filter(collection => knownPaths.has(`${collection}/${id}`));
        if (typeof id !== "string" || !id || !matches.length) {
          unresolvedReferences.push({ path, type: type || null, id: id || null });
        } else {
          for (const collection of matches) add(collection, id);
        }
      }
      if (row.collection === "genealogyNotifications") add("genealogyEvents", data.eventId);
    }
    if (row.collection === "genealogyAssertions") {
      add("documents", data.documentId);
      add("sourceDocuments", data.sourceId);
      for (const id of data.subjectPersonIds || []) add("people", id);
      if (knownPaths.has(`genealogyFacts/${data.factId}`)) add("genealogyFacts", data.factId);
    }
    if (row.collection === "genealogyFacts" && data.subjectKind === "person") add("people", data.subjectId);
    if (row.collection === "factConclusions" && knownPaths.has(`genealogyFacts/${data.factId}`)) {
      add("genealogyFacts", data.factId);
    }
    if (row.collection === "genealogyProofs") {
      if (data.documentId) {
        const document = `documents/${data.documentId}`;
        const source = `sourceDocuments/${data.documentId}`;
        if (!knownPaths.has(document) && !knownPaths.has(source)) {
          throw new Error(`Source du justificatif non inventoriée : ${path} → ${data.documentId}.`);
        }
        if (knownPaths.has(document)) add("documents", data.documentId);
        if (knownPaths.has(source)) add("sourceDocuments", data.documentId);
      }
      add("transcriptionRevisions", data.transcriptionRevisionId);
      add("genealogyFacts", data.factRevisionId ? data.factId : null);
      add("genealogyFactRevisions", data.factRevisionId);
      add("genealogyAssertions", data.assertionRevisionId ? data.assertionId : null);
      add("genealogyAssertionRevisions", data.assertionRevisionId);
      for (const id of data.personIds || []) add("people", id);
      if (data.relationshipId) {
        const families = relationshipFamilies.get(data.relationshipId);
        if (!families?.size) throw new Error(`Relation du justificatif non inventoriée : ${path} → ${data.relationshipId}.`);
        for (const familyId of families) add("families", familyId);
      }
    }
    if (row.collection === "conclusionRevisions") {
      const payload = data.data || {};
      add("genealogyFactRevisions", payload.factRevisionId);
      if (payload.subject?.kind === "person") add("people", payload.subject.id);
      if (payload.subject?.kind === "family") add("families", payload.subject.id);
      if (knownPaths.has(`genealogyFacts/${payload.factId}`)) add("genealogyFacts", payload.factId);
      for (const item of payload.examinedProofRevisions || []) {
        add("genealogyProofs", item.proofId);
        add("genealogyProofRevisions", item.revisionId);
      }
      for (const item of payload.examinedAssertionRevisions || []) {
        add("genealogyAssertions", item.assertionId);
        add("genealogyAssertionRevisions", item.revisionId);
      }
      for (const key of ["examinedProofIds", "decisiveProofIds", "contradictoryProofIds"]) {
        for (const id of payload[key] || []) add("genealogyProofs", id);
        for (const id of data[key] || []) add("genealogyProofs", id);
      }
      for (const item of payload.excludedProofs || []) add("genealogyProofs", item.proofId);
    }
    if (row.collection === "sourceDocuments" || row.collection === "sourceRevisions") {
      for (const id of data.data?.documentIds || []) {
        add("documents", id);
        if (row.collection === "sourceRevisions" && !knownPaths.has(`documents/${id}`)) {
          if (!externalDependencies.has(path)) externalDependencies.set(path, new Set());
          externalDependencies.get(path).add(`documents/${id}`);
        }
      }
    }
    if (row.collection === "sourceDocuments") {
      const source = data.data ?? data;
      for (const id of source.personIds || []) add("people", id);
      for (const page of source.pages || []) for (const photo of page.photographs || []) {
        for (const rendition of ["original", "preview"]) {
          const reference = photo?.[rendition]?.resourceRef;
          if (!reference) continue;
          let documentId;
          if (typeof reference === "string" && reference.startsWith("firestore-chunks:")) {
            const parts = reference.slice("firestore-chunks:".length).split(":");
            parts.pop();
            documentId = parts.join(":");
          } else if (typeof reference === "string") {
            const prefix = ["legacy-document:", "embedded:"].find(value => reference.startsWith(value));
            if (prefix) documentId = reference.slice(prefix.length);
          }
          if (!documentId || !knownPaths.has(`documents/${documentId}`)) {
            throw new Error(`Ressource de source non inventoriée : ${path} → ${reference}.`);
          }
          add("documents", documentId);
        }
      }
    }
    if (row.collection === "genealogyAssertionRevisions") {
      add("documents", data.data?.documentId);
      add("sourceDocuments", data.data?.sourceId);
      for (const id of data.data?.subjectPersonIds || []) add("people", id);
      for (const subject of data.data?.subjects || []) add("people", subject.personId);
      for (const reference of data.data?.references || []) {
        add("documents", reference.documentId);
        add("transcriptionRevisions", reference.transcriptionRevisionId);
      }
      if (knownPaths.has(`genealogyFacts/${data.data?.factId}`)) add("genealogyFacts", data.data.factId);
    }
    // Réutilise le contrat historique du garde de suppression (clés
    // documentId/documentIds/targetId… et préfixe legacy-document:) pour les
    // références documentaires des autres collections, transcriptions et
    // attestations comprises. Les propositions/notifications et les
    // documents/sources ont des traitements typés dédiés ci-dessus.
    if (!["documents", "sourceDocuments", "genealogyProposals", "genealogyNotifications"].includes(row.collection)) {
      const documentRefs = new Set();
      collectDocumentReferences(data, documentRefs);
      for (const documentId of documentRefs) {
        if (documentId === row.id) continue;
        if (knownPaths.has(`documents/${documentId}`)) add("documents", documentId);
        else if (externalDependencies.get(path)?.has(`documents/${documentId}`)) {
          // Une révision historique de source peut garder une référence dont
          // le document n'est pas dans l'archive : elle restera bloquée.
        }
        else unresolvedReferences.push({ path, type: "document", id: documentId });
      }
    }
    // Les chemins externes explicitement classés sont des dépendances bloquantes,
    // pas des références résolues. Toute autre référence inconnue reste refusée.
    dependencies.set(path, [...found].sort());
  }
  return {
    dependencies,
    externalDependencies: new Map([...externalDependencies]
      .map(([path, targets]) => [path, [...targets].sort()])),
    unqualified: [...new Set(unresolvedReferences.map(item => item.path))],
    unresolvedReferences
  };
}

// Entrée destinée à un futur raccordement : le rapport de couverture est
// recalculé ici, jamais fourni par le client. Les simulateurs synthétiques
// ci-dessous ne constituent pas une autorisation d'écriture métier.
export function prepareQualifiedSelectiveRestorePlan({ records, ...input }) {
  const inventory = inventoryKnownRestoreDependencies(records);
  if (inventory.unresolvedReferences.length) {
    throw new Error(`Restauration refusée : ${inventory.unresolvedReferences.length} référence(s) non résolue(s).`);
  }
  if (inventory.unqualified.length) {
    throw new Error(`Restauration refusée : ${inventory.unqualified.length} enregistrement(s) sans couverture de dépendances qualifiée.`);
  }
  return prepareSelectiveRestorePlan({ ...input, records, dependencies: inventory.dependencies });
}

// Une restauration complète n'a pas le droit de laisser une dépendance
// historique externe en attente, même si le plan sélectif sait la bloquer.
export function assertCompleteRestoreDependencies(records) {
  const inventory = inventoryKnownRestoreDependencies(records);
  if (inventory.unresolvedReferences.length || inventory.externalDependencies.size) {
    throw new Error("Restauration complète refusée : une dépendance nécessaire est absente ou non résolue.");
  }
  return true;
}

export async function revalidateSelectivePlan(plan, { archiveSha256, destinationId, readRows }) {
  if (!plan || typeof readRows !== "function" || archiveSha256 !== plan.archiveSha256 || destinationId !== plan.destinationId) {
    throw new Error("Archive ou destination du plan différente.");
  }
  const { planSha256, ...body } = plan;
  if (digest(body) !== planSha256 || !Array.isArray(plan.preconditions)) throw new Error("Empreinte du plan invalide.");
  for (const { path, digest: expected } of plan.preconditions) {
    if (!validPath(path)) throw new Error(`Précondition invalide : ${path}.`);
    const value = await readRows(path);
    if (value === undefined || digest(value) !== expected) throw new Error(`Précondition modifiée : ${path}.`);
  }
  return true;
}

// Banc local uniquement, volontairement non raccordé à la callable.
// Il ne traite qu'un groupe sans dépendance de création extérieure : les
// reprises multi-groupes et l'inventaire métier restent non qualifiés.
export async function executeSyntheticSelectiveGroup({ db, root, plan, records, groupIndex }) {
  if (process.env.GCLOUD_PROJECT !== "demo-b3b-local"
    || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188"
    || db.projectId !== "demo-b3b-local"
    || root?.firestore !== db || !/^r76SelectiveSandbox\/[a-zA-Z0-9-]+$/.test(root.path)
    || plan?.destinationId !== root.path) {
    throw new Error("Exécution synthétique interdite hors espace d'émulateur isolé.");
  }
  const group = plan.atomicGroups?.[groupIndex];
  if (!Array.isArray(group) || !group.length || group.length > 100 || !Array.isArray(records)) {
    throw new Error("Groupe atomique invalide.");
  }
  const rows = new Map(records.map(row => [`${row.collection}/${row.id}`, row.data]));
  const operations = new Map(plan.operations.map(item => [item.path, item]));
  for (const path of group) {
    const operation = operations.get(path);
    if (!validPath(path) || operation?.action !== "create" || !rows.has(path)
      || digest(rows.get(path)) !== operation.dataSha256) {
      throw new Error(`Contenu ou action du groupe invalide : ${path}.`);
    }
    if (operation.dependencies.some(dep => operations.get(dep)?.action === "create" && !group.includes(dep))) {
      throw new Error(`Dépendance de création hors groupe non qualifiée : ${path}.`);
    }
  }
  return db.runTransaction(async transaction => {
    await revalidateSelectivePlan(plan, {
      archiveSha256: plan.archiveSha256,
      destinationId: root.path,
      readRows: async path => {
        const snapshot = await transaction.get(root.collection(path.split("/")[0]).doc(path.split("/")[1]));
        return snapshot.exists ? snapshot.data() : null;
      }
    });
    for (const path of group) {
      const [collection, id] = path.split("/");
      transaction.create(root.collection(collection).doc(id), rows.get(path));
    }
    return group.length;
  });
}

// Prototype de reprise borné au bac à sable ; aucun accès métier/callable.
export async function executeSyntheticSelectiveRun({ db, root, plan, records, leaseToken, interruptAfter }) {
  if (process.env.GCLOUD_PROJECT !== "demo-b3b-local"
    || process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8188"
    || db.projectId !== "demo-b3b-local" || root?.firestore !== db
    || !/^r76SelectiveSandbox\/[a-zA-Z0-9-]+$/.test(root.path)
    || plan?.destinationId !== root.path || typeof leaseToken !== "string" || leaseToken.length < 16
    || !Array.isArray(records) || !Array.isArray(plan?.preconditions) || plan.preconditions.length > 100) {
    throw new Error("Exécution synthétique ou préconditions interdites.");
  }
  const { planSha256, ...body } = plan;
  if (digest(body) !== planSha256 || !Array.isArray(plan.atomicGroups)) throw new Error("Empreinte du plan invalide.");
  const rows = new Map(records.map(row => [`${row.collection}/${row.id}`, row.data]));
  const operations = new Map(plan.operations.map(item => [item.path, item]));
  const groups = plan.atomicGroups;
  const flattened = groups.flat();
  const creates = plan.operations.filter(item => item.action === "create").map(item => item.path);
  if (new Set(flattened).size !== flattened.length || flattened.length !== creates.length
    || creates.some(path => !flattened.includes(path))
    || groups.some(group => !Array.isArray(group) || !group.length || group.length > 100)) {
    throw new Error("Groupes du plan incohérents.");
  }
  for (const path of creates) {
    const operation = operations.get(path);
    if (!validPath(path) || !rows.has(path) || digest(rows.get(path)) !== operation.dataSha256) {
      throw new Error(`Contenu du plan invalide : ${path}.`);
    }
  }
  const position = new Map(groups.flatMap((group, index) => group.map(path => [path, index])));
  for (const path of creates) for (const dep of operations.get(path).dependencies) {
    if (position.has(dep) && position.get(dep) > position.get(path)) throw new Error(`Dépendance hors ordre : ${path}.`);
  }
  const control = root.collection("_controle").doc("operation");
  const ref = path => {
    if (!validPath(path) || path.startsWith("_controle/")) throw new Error(`Chemin interdit : ${path}.`);
    const [collection, id] = path.split("/");
    return root.collection(collection).doc(id);
  };
  let processed = 0;
  while (true) {
    const result = await db.runTransaction(async tx => {
      const journalSnapshot = await tx.get(control);
      const journal = journalSnapshot.exists ? journalSnapshot.data() : null;
      if (journal && (journal.planSha256 !== planSha256 || journal.leaseToken !== leaseToken
        || journal.status !== "running" || journal.leaseExpiresAt.toMillis() <= Date.now())) {
        throw new Error("Bail ou journal synthétique invalide.");
      }
      const next = journal?.nextGroup ?? 0;
      if (next >= groups.length) {
        if (journal) tx.update(control, { status: "verified" });
        else tx.create(control, { planSha256, leaseToken, status: "verified", nextGroup: 0, leaseExpiresAt: new Date(Date.now() + 240_000) });
        return { done: true };
      }
      const prior = new Set(groups.slice(0, next).flat());
      for (const precondition of plan.preconditions) {
        const snapshot = await tx.get(ref(precondition.path));
        const current = snapshot.exists ? snapshot.data() : null;
        const expected = prior.has(precondition.path) ? operations.get(precondition.path).dataSha256 : precondition.digest;
        if (digest(current) !== expected) throw new Error(`Précondition modifiée : ${precondition.path}.`);
      }
      for (const path of groups[next]) tx.create(ref(path), rows.get(path));
      const update = { planSha256, leaseToken, status: "running", nextGroup: next + 1, leaseExpiresAt: new Date(Date.now() + 240_000) };
      if (journal) tx.update(control, update);
      else tx.create(control, update);
      return { done: false };
    });
    if (result.done) return { status: "verified", groups: groups.length };
    processed++;
    if (interruptAfter === processed) throw new Error("Interruption synthétique après groupe confirmé.");
  }
}

// Pure simulation only: null means absent; every examined destination path must
// be present in the supplied snapshot, including dependencies outside the archive.
export function prepareSelectiveRestorePlan({ archiveSha256, destinationId, records, destination, dependencies }) {
  if (!/^[a-f0-9]{64}$/.test(archiveSha256 || "") || typeof destinationId !== "string" || !destinationId.trim()
    || !Array.isArray(records) || !(destination instanceof Map) || !(dependencies instanceof Map)) {
    throw new Error("Paramètres du plan sélectif incomplets.");
  }
  const incoming = new Map();
  for (const row of records) {
    const path = `${row.collection}/${row.id}`;
    if (!validPath(path) || row.data == null || typeof row.data !== "object" || incoming.has(path)) {
      throw new Error(`Enregistrement de plan invalide ou dupliqué : ${path}.`);
    }
    if (!destination.has(path) || !dependencies.has(path) || !Array.isArray(dependencies.get(path))) {
      throw new Error(`Préconditions ou dépendances non inventoriées : ${path}.`);
    }
    incoming.set(path, row.data);
  }
  const examined = new Set(incoming.keys());
  for (const [path, deps] of dependencies) {
    if (!incoming.has(path)) throw new Error(`Dépendances sans enregistrement : ${path}.`);
    for (const dependency of deps) {
      if (!validPath(dependency) || !destination.has(dependency)) {
        throw new Error(`Dépendance non inventoriée : ${dependency}.`);
      }
      examined.add(dependency);
    }
  }
  const operations = [...incoming].map(([path, data]) => {
    const current = destination.get(path);
    if (current === undefined) throw new Error(`État de destination inconnu : ${path}.`);
    const baseAction = current === null ? "create"
      : sameFirestoreValue(data, current) ? "skip-identical" : "preserve-divergent";
    return {
      path,
      dataSha256: digest(data),
      action: baseAction,
      baseAction,
      selected: baseAction === "create",
      selectionKey: digest(`selection\u0000${archiveSha256}\u0000${path}\u0000${digest(data)}`),
      blockReason: null,
      dependencies: [...new Set(dependencies.get(path))].sort(),
      blockedBy: []
    };
  });
  const byPath = new Map(operations.map(operation => [operation.path, operation]));
  let changed;
  do {
    changed = false;
    for (const operation of operations) {
      if (!["create", "skip-identical"].includes(operation.action) || operation.blockedBy.length) continue;
      const blocked = operation.dependencies.filter(path => {
        const planned = byPath.get(path);
        if (planned) return planned.action === "preserve-divergent" || planned.action === "blocked" || planned.blockedBy.length > 0;
        // Une dépendance hors archive n'a aucune valeur de référence : son
        // existence seule ne prouve pas sa compatibilité.
        return true;
      });
      if (blocked.length) {
        if (operation.action === "create") operation.action = "blocked";
        operation.blockedBy = blocked;
        operation.blockReason = blocked.some(path => !byPath.has(path))
          ? "external-document-history" : "dependency";
        changed = true;
      }
    }
  } while (changed);
  for (const group of groupSelectiveCreates(operations)) {
    if (group.length > 100) {
      for (const path of group) {
        const operation = byPath.get(path);
         operation.action = "blocked";
         operation.blockedBy = ["cycle-trop-grand-pour-un-lot-atomique"];
         operation.blockReason = "atomic-group-too-large";
      }
    }
  }
  do {
    changed = false;
    for (const operation of operations) {
      if (!["create", "skip-identical"].includes(operation.action) || operation.blockedBy.length) continue;
      const blocked = operation.dependencies.filter(path => {
        const dependency = byPath.get(path);
        return dependency?.action === "blocked" || dependency?.blockedBy.length > 0;
      });
      if (blocked.length) {
        if (operation.action === "create") operation.action = "blocked";
        operation.blockedBy = blocked;
        operation.blockReason = "dependency";
        changed = true;
      }
    }
  } while (changed);
  const atomicGroups = mergeChunkGroups(groupSelectiveCreates(operations), byPath);
  const preconditions = [...examined].sort().map(path => {
    const value = destination.get(path);
    if (value === undefined) throw new Error(`État de destination inconnu : ${path}.`);
    return { path, digest: digest(value) };
  });
  const plan = { version: 1, archiveSha256, destinationId, selectionRevision: 0,
    preconditions, operations, atomicGroups };
  return { ...plan, planSha256: digest(plan) };
}

/* La sélection est une projection réversible des décisions du plan original.
   Les préconditions et classifications de base restent immuables; seules les
   créations admises peuvent être cochées. Dépendances et groupes sont recalculés
   ici, dans le planificateur qui porte déjà ces règles. */
export function recalculateSelectiveSelection(plan, selectedPaths, selectionRevision) {
  if (!plan || plan.version !== 1 || !Array.isArray(plan.operations)
    || !Array.isArray(plan.preconditions) || !(selectedPaths instanceof Set)
    || !Number.isSafeInteger(selectionRevision) || selectionRevision < 0) {
    throw new Error("Sélection du plan sélectif invalide.");
  }
  const operations = plan.operations.map(source => {
    const baseAction = source.baseAction;
    if (!["create", "skip-identical", "preserve-divergent"].includes(baseAction)
      || typeof source.path !== "string" || !Array.isArray(source.dependencies)
      || typeof source.selectionKey !== "string") {
      throw new Error("Plan sélectif antérieur non compatible avec la sélection réversible.");
    }
    if (selectedPaths.has(source.path) && baseAction !== "create") {
      throw new Error(`Élément non sélectionnable : ${source.path}.`);
    }
    const selected = baseAction === "create" && selectedPaths.has(source.path);
    return {
      ...source,
      action: baseAction === "create" ? (selected ? "create" : "excluded-user") : baseAction,
      selected,
      blockReason: null,
      blockedBy: []
    };
  });
  const knownCreatePaths = new Set(operations.filter(item => item.baseAction === "create").map(item => item.path));
  if ([...selectedPaths].some(path => !knownCreatePaths.has(path))) {
    throw new Error("Sélection d’un élément absent ou non sélectionnable.");
  }
  const byPath = new Map(operations.map(item => [item.path, item]));
  const propagate = () => {
    let changed;
    do {
      changed = false;
      for (const operation of operations) {
        if (!["create", "skip-identical"].includes(operation.action) || operation.blockedBy.length) continue;
        const blocked = operation.dependencies.filter(path => {
          const dependency = byPath.get(path);
          return !dependency || dependency.action === "preserve-divergent"
            || dependency.action === "excluded-user" || dependency.action === "blocked"
            || dependency.blockedBy.length > 0;
        });
        if (blocked.length) {
          operation.action = "blocked";
          operation.blockedBy = blocked;
          operation.blockReason = blocked.some(path => !byPath.has(path))
            ? "external-document-history" : "dependency";
          changed = true;
        }
      }
    } while (changed);
  };
  propagate();
  for (const group of groupSelectiveCreates(operations)) {
    if (group.length > 100) {
      for (const path of group) {
        const operation = byPath.get(path);
        operation.action = "blocked";
        operation.blockedBy = ["cycle-trop-grand-pour-un-lot-atomique"];
        operation.blockReason = "atomic-group-too-large";
      }
    }
  }
  propagate();
  const next = {
    version: plan.version,
    archiveSha256: plan.archiveSha256,
    destinationId: plan.destinationId,
    selectionRevision,
    preconditions: plan.preconditions,
    operations,
    atomicGroups: mergeChunkGroups(groupSelectiveCreates(operations), byPath)
  };
  return { ...next, planSha256: digest(next) };
}

export function selectivePlanCategoryCounts(plan, forcedExclusions = []) {
  const counts = {
    recoverable: 0, identical: 0, preservedDivergent: 0, blocked: 0, excluded: 0
  };
  for (const operation of plan.operations || []) {
    if (operation.action === "create") counts.recoverable++;
    else if (operation.action === "skip-identical") counts.identical++;
    else if (operation.action === "preserve-divergent") counts.preservedDivergent++;
    else if (operation.action === "blocked") counts.blocked++;
    else if (operation.action === "excluded-user") counts.excluded++;
    else throw new Error(`Catégorie de plan inconnue : ${operation.action}.`);
  }
  counts.excluded += forcedExclusions.length;
  counts.totalAnalyzed = counts.recoverable + counts.identical
    + counts.preservedDivergent + counts.blocked + counts.excluded;
  return counts;
}

// Les fragments documentaires dépendent chacun de leur document : exécutés
// séparément, chaque transaction relirait toutes les préconditions. Les
// regrouper avec leur document (sans dépasser la taille d'un lot atomique)
// préserve l'ordre et l'atomicité tout en bornant le nombre de transactions.
function mergeChunkGroups(groups, byPath) {
  const docGroupIndex = new Map();
  groups.forEach((group, index) => group.forEach(path => {
    if (!path.startsWith("documentChunks/")) docGroupIndex.set(path, index);
  }));
  const merged = groups.map(group => [...group]);
  const dropped = new Set();
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    if (!group.length || !group.every(path => path.startsWith("documentChunks/"))) continue;
    const docPath = byPath.get(group[0])?.dependencies.find(path => docGroupIndex.has(path) && docGroupIndex.get(path) !== index
      && group.every(item => byPath.get(item)?.dependencies.includes(path)));
    if (!docPath) continue;
    const target = docGroupIndex.get(docPath);
    if (merged[target].length + group.length > 100) continue;
    merged[target].push(...group);
    dropped.add(index);
  }
  return merged.filter((_, index) => !dropped.has(index));
}
