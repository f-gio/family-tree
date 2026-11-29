import assert from "node:assert/strict";
import test from "node:test";

import {
  COLLECTION_DATE_FIELDS,
  COLLECTION_MODES,
  DOCUMENT_COLLECTION_TEMPLATES,
  createCollectionTemplateRegistry,
  coveredDocumentTypes,
  describeCollectionTemplate,
  findCollectionTemplate,
  listCollectionTemplates,
  matchCollectionTemplate,
  uncoveredDocumentTypes,
  validateCollectionTemplate
} from "../js/document-collection-templates.js";
import { ASSERTION_KINDS } from "../js/genealogy-assertions.js";
import { DOCUMENT_TYPE_VALUES, isDocumentTypeValue } from "../js/document-types.js";
import { createDocumentCollection } from "../js/document-collection-engine.js";

test("les six premiers modèles sont déclaratifs, uniques et couvrent leurs types de document", () => {
  const templates = listCollectionTemplates();
  assert.deepEqual(templates.map(template => template.id), [
    "birth-act", "marriage-act", "death-act", "baptism-act", "military-document", "census-register"
  ], "registre de référence : les six modèles demandés");
  const covered = coveredDocumentTypes();
  for (const type of ["Acte de naissance", "Acte de mariage", "Acte de décès", "Baptême", "Registre matricule", "Registre de population"]) {
    assert.ok(covered.includes(type), `type couvert : ${type}`);
    assert.equal(isDocumentTypeValue(type), true, "la valeur existe dans la source unique des types");
  }
  assert.ok(uncoveredDocumentTypes().every(type => DOCUMENT_TYPE_VALUES.includes(type)));
  assert.deepEqual([...new Set(templates.flatMap(template => template.documentTypes))].sort(), [...covered].sort());
});

test("chaque modèle propose des types d'informations pertinents et valides", () => {
  for (const template of listCollectionTemplates()) {
    assert.ok(template.items.length >= 5, `${template.id} propose un jeu d’informations exploitable`);
    assert.ok(template.description, `${template.id} décrit son objet`);
    for (const item of template.items) {
      assert.ok(ASSERTION_KINDS.includes(item.kind), `${template.id}.${item.key} utilise un type existant`);
      assert.ok(item.label.trim(), `${template.id}.${item.key} a un libellé`);
      assert.ok(["guided", "free"].includes(item.mode), `${template.id}.${item.key} a un mode`);
      if (item.dateField) assert.ok(COLLECTION_DATE_FIELDS.includes(item.dateField));
      assert.ok(!item.subjectRoles.length || item.kind !== "free-text" || item.key === "other",
        `${template.id}.${item.key} : un rôle de sujet n’est proposé que sur une relation`);
    }
  }
});

test("l’acte de décès couvre les types d’information demandés", () => {
  const death = findCollectionTemplate("death-act");
  const labels = death.items.map(item => item.label);
  for (const expected of [
    "Identité du défunt", "Date du décès", "Lieu du décès", "Âge", "Profession",
    "Résidence", "Parents", "Conjoint", "Déclarants", "Témoins", "Autres informations"
  ]) {
    assert.ok(labels.includes(expected), `information présente : ${expected}`);
  }
  const groups = new Set(death.items.map(item => item.group));
  assert.ok(groups.has("Date et lieu du décès"), "regroupement « Date et lieu du décès » préservé");
  assert.equal(death.items.find(item => item.key === "deceased-identity").kind, "person-name");
  assert.equal(death.items.find(item => item.key === "profession").kind, "occupation");
  assert.equal(death.items.find(item => item.key === "declarants").subjectRoles[0], "informant");
  assert.equal(death.items.find(item => item.key === "witnesses").subjectRoles[0], "witness");
});

test("le modèle est déduit du type de document et refusé hors couverture", () => {
  assert.equal(matchCollectionTemplate("Acte de décès").id, "death-act");
  assert.equal(matchCollectionTemplate("Sépulture").id, "death-act", "type paroissial apparenté");
  assert.equal(matchCollectionTemplate("Lettre"), null, "sans modèle : collecte libre possible");
  assert.equal(findCollectionTemplate("modele-inconnu"), null);

  const inferred = createDocumentCollection({ documentId: "doc-1", documentType: "Acte de décès", makeId: () => "col-1" });
  assert.equal(inferred.templateId, "death-act", "modèle déduit du type de document");
  assert.equal(inferred.mode, "guided");
  const free = createDocumentCollection({ documentId: "doc-2", makeId: () => "col-2" });
  assert.equal(free.templateId, null, "sans type : aucune collecte imposée");
  assert.equal(free.mode, "free", "seule la collecte libre reste disponible");
  assert.throws(
    () => createDocumentCollection({ documentId: "doc-3", documentType: "Lettre", templateId: "death-act" }),
    /ne couvre pas le type de document/,
    "un modèle hors couverture est refusé, jamais toléré"
  );
  assert.throws(
    () => createDocumentCollection({ documentId: "doc-4", templateId: "modele-inconnu" }),
    /Modèle de collecte inconnu/
  );
});

test("le registre est extensible sans modifier le module", () => {
  const custom = createCollectionTemplateRegistry([
    ...DOCUMENT_COLLECTION_TEMPLATES.list(),
    validateCollectionTemplate({
      id: "notarial-deed",
      label: "Acte notarié",
      documentTypes: ["Procuration"],
      description: "Modèle ajouté par un autre dépôt ou une évolution ultérieure.",
      items: [
        { key: "parties", label: "Parties", kind: "person-name", subjectRoles: ["subject", "other"] },
        { key: "seal-date", label: "Date de l’acte", kind: "date", dateField: "eventDateInfo" },
        { key: "clause", label: "Clause", kind: "free-text", mode: "free" }
      ]
    })
  ]);
  assert.equal(custom.list().length, 7);
  assert.equal(custom.matchDocumentType("Procuration").id, "notarial-deed");
  assert.equal(custom.matchDocumentType("Acte de décès").id, "death-act", "les modèles existants restent utilisables");
  assert.equal(DOCUMENT_COLLECTION_TEMPLATES.matchDocumentType("Procuration"), null,
    "le registre de référence n’est pas modifié par l’extension");
});

test("un modèle invalide est refusé à la construction", () => {
  assert.throws(() => validateCollectionTemplate({ id: "X", label: "x", documentTypes: ["Acte de décès"], items: [{ key: "a", label: "A", kind: "date" }] }),
    /Identifiant de modèle invalide/);
  assert.throws(() => validateCollectionTemplate({
    id: "bad-type", label: "Bad", documentTypes: ["Type inventé"], items: [{ key: "a", label: "A", kind: "date" }]
  }), /type de document inconnu/);
  assert.throws(() => validateCollectionTemplate({
    id: "no-items", label: "Empty", documentTypes: ["Autre"], items: []
  }), /au moins un type d’information/);
  assert.throws(() => validateCollectionTemplate({
    id: "bad-kind", label: "Bad", documentTypes: ["Autre"], items: [{ key: "a", label: "A", kind: "nombre-magique" }]
  }), /Type d’information inconnu/);
  assert.throws(() => validateCollectionTemplate({
    id: "bad-date", label: "Bad", documentTypes: ["Autre"],
    items: [{ key: "a", label: "A", kind: "date", dateField: "dateAuHasard" }]
  }), /Emplacement temporel invalide/);
  assert.throws(() => createCollectionTemplateRegistry([]), /au moins un modèle/);
  assert.throws(() => createCollectionTemplateRegistry([
    validateCollectionTemplate({
      id: "twin-a", label: "A", documentTypes: ["Autre"],
      items: [{ key: "a", label: "A", kind: "date" }]
    }),
    validateCollectionTemplate({
      id: "twin-b", label: "B", documentTypes: ["Autre"],
      items: [{ key: "b", label: "B", kind: "date" }]
    })
  ]), /couvert par deux modèles/);
});

test("le contrat d’interface décrit un modèle sans référence interne", () => {
  const described = describeCollectionTemplate(findCollectionTemplate("census-register"));
  assert.equal(described.id, "census-register");
  assert.ok(described.documentTypes.includes("État des familles"));
  assert.deepEqual(Object.keys(described).sort(), ["description", "documentTypes", "id", "items", "label"]);
  for (const item of described.items) {
    assert.deepEqual(Object.keys(item).sort(),
      ["dateField", "group", "hint", "key", "kind", "label", "mode", "subjectRoles"],
      "forme plane du contrat d’interface");
    assert.ok(Array.isArray(item.subjectRoles));
  }
  assert.equal(describeCollectionTemplate(null), null);
  assert.equal(describeCollectionTemplate(findCollectionTemplate("inconnu")), null);
});

test("les modes de collecte sont exactement guidé et libre", () => {
  assert.deepEqual([...COLLECTION_MODES], ["guided", "free"]);
});
