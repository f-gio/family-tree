// Données intégralement fictives, stables et versionnées. Aucune lecture réseau.
import { BACKUP_COLLECTION_NAMES } from "../../../js/backup-archive.js";
import { documentPersonMentionKeyId } from "../../../js/document-person-mentions.js";

export const CORPUS_VERSION = 1;
export const ORIGINAL_BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 70, 73, 67, 84, 73, 70, 10, 37, 37, 69, 79, 70]);

function createA() {
  const c = Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, []]));
  const date = { seconds: 1700000000, nanoseconds: 123000000 };
  const author = "auteur-fictif";
  c.people = [
    { id: "p1", firstName: "Ada", lastName: "Fictive", birthDate: "1912", partnerIds: ["p2"], childIds: ["p3"], professions: [{ label: "typographe" }] },
    { id: "p2", firstName: "Luc", lastName: "Fictif", birthDateInfo: { type: "year", year: 1910 } },
    { id: "p3", firstName: "Léa", lastName: "Fictive", birthDate: "1940" },
    { id: "p4", firstName: "Noé", lastName: "Fictif" }
  ];
  c.families = [{ id: "famille", partnerIds: ["p1", "p2"], childIds: ["p3"] }];
  c.trees = [{ id: "arbre", name: "Arbre synthétique" }];
  c.documents = [{ id: "doc", title: "Acte fictif", fileName: "fictif.pdf", mimeType: "application/pdf", fileSize: ORIGINAL_BYTES.length, personIds: ["p1"] }];
  c.tasks = [{ id: "tache", title: "Recherche fictive", personId: "p1" }];
  const histories = [
    ["sourceDocuments", "sourceRevisions", "source", { title: "Source fictive", documentIds: ["doc"] }],
    ["transcriptionHeads", "transcriptionRevisions", "transcription", { documentId: "doc", passages: [{ id: "passage", textIt: "Testo fittizio" }] }],
    ["genealogyFacts", "genealogyFactRevisions", "fact", { factType: "profession", label: "typographe" }],
    ["genealogyAssertions", "genealogyAssertionRevisions", "assertion", { documentId: "doc", subjectPersonIds: ["p1"] }],
    ["genealogyProofs", "genealogyProofRevisions", "proof", { factId: "fact", relation: "supports" }],
    ["factConclusions", "conclusionRevisions", "conclusion", { factId: "fact", factRevisionId: "fact-revision", examinedProofIds: ["proof"], examinedProofRevisions: [{ proofId: "proof", revisionId: "proof-revision" }], examinedAssertionRevisions: [{ assertionId: "assertion", revisionId: "assertion-revision" }] }]
  ];
  for (const [head, revision, kind, data] of histories) {
    const revisionId = `${kind}-revision`;
    const eventId = `${kind}-event`;
    c[head].push({ id: kind, revisionId, eventId, data, createdAt: date, updatedAt: date, createdBy: author, updatedBy: author });
    c[revision].push({ id: revisionId, objectId: kind, previousRevisionId: null, authorUid: author, createdAt: date, eventId, data });
    c.genealogyEvents.push({ id: eventId, eventType: `${kind}.created`, objectType: kind, objectId: kind, actorUid: author, previousVersionId: null, newVersionId: revisionId, createdAt: date });
  }
  Object.assign(c.genealogyFacts[0], { subjectKind: "person", subjectId: "p1", factType: "profession" });
  Object.assign(c.genealogyAssertions[0], { documentId: "doc", subjectPersonIds: ["p1"], factId: "fact" });
  Object.assign(c.genealogyProofs[0], { documentId: "doc", personIds: ["p1"], factId: "fact", factRevisionId: "fact-revision", assertionId: "assertion", assertionRevisionId: "assertion-revision", transcriptionRevisionId: "transcription-revision", passageId: "passage" });
  Object.assign(c.factConclusions[0], { factId: "fact" });
  c.genealogyProposals = [{ id: "proposition", authorUid: author, status: "accepted" }];
  c.genealogyNotifications = [{ id: "notification", recipientUid: "destinataire-fictif", type: "proof.review" }];
  const identity = { documentId: "doc", personId: "p1", role: "témoin", context: "acte" };
  const keyId = documentPersonMentionKeyId(identity);
  c.documentPersonMentions = [{ id: "mention", mentionId: "mention", recordType: "mention", ...identity, duplicateKeyId: keyId, status: "active", version: 1, eventId: "mention-event", createdBy: author, updatedBy: author }];
  c.documentPersonMentionKeys = [{ id: keyId, keyId, recordType: "uniqueKey", mentionId: "mention", ...identity, createdBy: author }];
  c.genealogyEvents.push({ id: "mention-event", eventType: "documentPersonMention.created", objectType: "documentPersonMention", objectId: "mention", newVersionId: "mention-event", mentionAfter: { mentionId: "mention", version: 1, status: "active" } });
  return c;
}

export const ETAT_A = createA();
export const ETAT_B = structuredClone(ETAT_A);
ETAT_B.people[0].firstName = "Ada modifiée";
ETAT_B.people = ETAT_B.people.filter(person => person.id !== "p4");
ETAT_B.people.push({ id: "ajout-b", firstName: "Ajout", lastName: "Fictif" });
ETAT_B.tasks = [{ id: "ajout-tache-b", title: "Autre recherche fictive" }];
ETAT_B.documents[0].title = "Document divergent";
export const DIFFERENCES_ATTENDUES = Object.freeze({
  ajouts: ["people/ajout-b", "tasks/ajout-tache-b"], absences: ["people/p4", "tasks/tache"],
  divergences: ["people/p1", "documents/doc"]
});

export function archiveInput(collections = ETAT_A) {
  return {
    collections: structuredClone(collections),
    assets: [{ documentId: "doc", pageId: "legacy-page-unassigned", photographId: "doc", rendition: "legacy-file", resourceRef: "embedded:doc", sizeBytes: ORIGINAL_BYTES.length, fileName: "fictif.pdf", mimeType: "application/pdf" }],
    assetBytes: new Map([["embedded:doc", ORIGINAL_BYTES]]),
    collectionScopes: Object.fromEntries(BACKUP_COLLECTION_NAMES.map(name => [name, "all"])),
    capture: { consistent: false, changeDetected: false, strategy: "corpus-synthétique" },
    createdAt: "2026-12-14T00:00:00.000Z"
  };
}
