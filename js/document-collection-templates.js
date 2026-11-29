/* Registre déclaratif des modèles de collecte guidée (lot 01-E).

   Un modèle décrit SEULEMENT les types d'informations susceptibles d'être
   présents dans un document. Il ne contient ni formulaire, ni logique
   d'enregistrement, ni règle d'autorisation : ces responsabilités vivent dans
   le moteur de collecte, le modèle d'affirmation et la callable métier.

   Le registre est ouvert : `createCollectionTemplateRegistry` accepte des
   modèles supplémentaires validés par les mêmes contraintes, sans modifier le
   module. Les valeurs de type document proviennent de la source unique
   `document-types.js` : un modèle qui citerait une valeur inconnue est refusé
   à la construction, jamais toléré au runtime. */

import { ASSERTION_KINDS } from "./genealogy-assertions.js";
import { DOCUMENT_TYPE_VALUES, isDocumentTypeValue } from "./document-types.js";
import { KNOWN_TARGET_TYPES } from "./justification-targets.js";

/** Modes de saisie coexistant dans une même collecte. */
export const COLLECTION_MODES = Object.freeze(["guided", "free"]);

/** Emplacements temporels d'une affirmation documentaire (contrat § temporalité). */
export const COLLECTION_DATE_FIELDS = Object.freeze([
  "eventDateInfo", "referenceDateInfo", "actDateInfo", "collectionDateInfo", "attestedPeriod"
]);

export const COLLECTION_TEMPLATE_LIMITS = Object.freeze({ templateItems: 40, hintLength: 400 });

const KIND_SET = new Set(ASSERTION_KINDS);

function assertText(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(`${field} doit être une chaîne non vide de ${max} caractères maximum`);
  }
  return value.trim();
}

/** Texte facultatif : accepte la chaîne vide (valeur par défaut d’un modèle
    déjà validé et réutilisé par un registre étendu). */
function optionalText(value, field, max) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) {
    throw new TypeError(`${field} doit être une chaîne de ${max} caractères maximum`);
  }
  return value;
}

/** Valide un modèle de collecte et le fige. Lève `TypeError` en cas d'écart. */
export function validateCollectionTemplate(template) {
  if (!template || typeof template !== "object" || Array.isArray(template)) {
    throw new TypeError("Un modèle de collecte doit être un objet");
  }
  const id = assertText(template.id, "modèle.id", 64);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new TypeError(`Identifiant de modèle invalide : ${id}`);
  const label = assertText(template.label, `modèle ${id}.label`, 120);
  if (!Array.isArray(template.documentTypes) || !template.documentTypes.length) {
    throw new TypeError(`Le modèle ${id} doit citer au moins un type de document`);
  }
  const documentTypes = template.documentTypes.map((value, index) => {
    const type = assertText(value, `modèle ${id}.documentTypes[${index}]`, 120);
    if (!isDocumentTypeValue(type)) {
      throw new TypeError(`Le modèle ${id} cite un type de document inconnu : ${type}`);
    }
    return type;
  });
  if (new Set(documentTypes).size !== documentTypes.length) {
    throw new TypeError(`Le modèle ${id} cite deux fois le même type de document`);
  }
  if (!Array.isArray(template.items) || !template.items.length) {
    throw new TypeError(`Le modèle ${id} doit proposer au moins un type d’information`);
  }
  if (template.items.length > COLLECTION_TEMPLATE_LIMITS.templateItems) {
    throw new TypeError(`Le modèle ${id} dépasse ${COLLECTION_TEMPLATE_LIMITS.templateItems} types d'information`);
  }
  const items = template.items.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`${id}.items[${index}] doit être un objet`);
    }
    const key = assertText(item.key, `${id}.items[${index}].key`, 64);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(key)) throw new TypeError(`Clé d'information invalide : ${key}`);
    if (!KIND_SET.has(item.kind)) throw new TypeError(`Type d’information inconnu pour ${id}.${key} : ${item.kind}`);
    const entry = {
      key,
      label: assertText(item.label, `${id}.${key}.label`, 120),
      kind: item.kind,
      group: optionalText(item.group, `${id}.${key}.group`, 120),
      hint: optionalText(item.hint, `${id}.${key}.hint`, COLLECTION_TEMPLATE_LIMITS.hintLength),
      subjectRoles: item.subjectRoles === undefined ? [] : [...item.subjectRoles],
      dateField: item.dateField === undefined ? null : item.dateField
    };
    if (entry.dateField !== null && !COLLECTION_DATE_FIELDS.includes(entry.dateField)) {
      throw new TypeError(`Emplacement temporel invalide pour ${id}.${key} : ${entry.dateField}`);
    }
    /* GF01 : cibles admises par les métadonnées de la suggestion. Une date de
       mariage n'est alors jamais compatible avec une date de naissance « parce
       que ce sont deux dates ». Sans restriction, seule la nature du type
       décide. */
    let factTargets = null;
    if (item.factTargets !== undefined && item.factTargets !== null) {
      if (!Array.isArray(item.factTargets)) {
        throw new TypeError(`factTargets doit être un tableau pour ${id}.${key}`);
      }
      factTargets = item.factTargets.map((value, targetIndex) => {
        const targetType = assertText(value, `${id}.${key}.factTargets[${targetIndex}]`, 120);
        if (!KNOWN_TARGET_TYPES.includes(targetType)) {
          throw new TypeError(`Cible inconnue pour ${id}.${key} : ${targetType}`);
        }
        return targetType;
      });
      if (new Set(factTargets).size !== factTargets.length) {
        throw new TypeError(`factTargets cite deux fois la même cible pour ${id}.${key}`);
      }
      factTargets = Object.freeze([...factTargets]);
    }
    entry.factTargets = factTargets;
    for (const role of entry.subjectRoles) {
      if (typeof role !== "string" || !role.trim()) throw new TypeError(`Rôle de sujet invalide pour ${id}.${key}`);
    }
    if (!["guided", "free"].includes(item.mode === undefined ? "guided" : item.mode)) {
      throw new TypeError(`Mode d'information invalide pour ${id}.${key}`);
    }
    entry.mode = item.mode === undefined ? "guided" : item.mode;
    return Object.freeze(entry);
  });
  const keys = items.map(item => item.key);
  if (new Set(keys).size !== keys.length) throw new TypeError(`Le modèle ${id} propose deux fois la même clé d'information`);
  return Object.freeze({
    id, label, documentTypes: Object.freeze(documentTypes),
    description: optionalText(template.description, `${id}.description`, 400),
    items: Object.freeze(items)
  });
}

/** Construit un registre extensible de modèles déjà validés. */
export function createCollectionTemplateRegistry(templates) {
  if (!Array.isArray(templates) || !templates.length) {
    throw new TypeError("Un registre de modèles doit contenir au moins un modèle");
  }
  const validated = Object.freeze(templates.map(validateCollectionTemplate));
  const byId = new Map(validated.map(template => [template.id, template]));
  const byType = new Map();
  for (const template of validated) {
    for (const type of template.documentTypes) {
      const owner = byType.get(type);
      if (owner && owner.id !== template.id) {
        throw new TypeError(`Le type de document « ${type} » est couvert par deux modèles : ${owner.id} et ${template.id}`);
      }
      byType.set(type, template);
    }
  }
  return Object.freeze({
    templates: validated,
    list: () => validated,
    byId: id => (typeof id === "string" ? byId.get(id) || null : null),
    /** Premier modèle prévus pour ce type de document, sinon null (collecte libre possible). */
    matchDocumentType: type => (typeof type === "string" ? byType.get(type) || null : null)
  });
}

const TEMPLATES = Object.freeze([
  /* ── Acte de naissance ─────────────────────────────────────────────── */
  {
    id: "birth-act",
    label: "Acte de naissance",
    documentTypes: ["Acte de naissance"],
    description: "Relevé d’un acte de naissance de l’état civil.",
    items: [
      { key: "identity", label: "Identité de l’enfant", kind: "person-name", group: "Identité", subjectRoles: ["subject"], hint: "Nom, prénom(s) et sexe déclarés." },
      { key: "birth-date-place", label: "Date de naissance", kind: "date", group: "Date et lieu de naissance", dateField: "eventDateInfo", factTargets: ["person.birth.date"] },
      { key: "birth-place", label: "Lieu de naissance", kind: "place", group: "Date et lieu de naissance", factTargets: ["person.birth.place"] },
      { key: "age", label: "Âge déclaré", kind: "free-text", group: "État civil", hint: "Âge porté sur l’acte, s’il diffère de la date de naissance." },
      { key: "profession", label: "Profession", kind: "occupation", group: "État civil" },
      { key: "residence", label: "Résidence", kind: "place", group: "État civil", factTargets: ["person.residence.place", "person.residence.address"] },
      { key: "parents", label: "Parents", kind: "relationship", group: "Filiation", subjectRoles: ["parent"], factTargets: ["family.parentChild.parent", "family.parentChild.child", "family.parentChild.relationship"] },
      { key: "declarants", label: "Déclarants", kind: "relationship", group: "Déclaration", subjectRoles: ["informant"], factTargets: [] },
      { key: "witnesses", label: "Témoins", kind: "relationship", group: "Déclaration", subjectRoles: ["witness"], factTargets: [] },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  },
  /* ── Acte de mariage ───────────────────────────────────────────────── */
  {
    id: "marriage-act",
    label: "Acte de mariage",
    documentTypes: ["Acte de mariage", "Mariage religieux"],
    description: "Relevé d’un acte de mariage religieux ou civil.",
    items: [
      { key: "spouses", label: "Identité des époux", kind: "person-name", group: "Identité", subjectRoles: ["subject", "partner"] },
      { key: "union-date", label: "Date du mariage", kind: "date", group: "Date et lieu du mariage", dateField: "eventDateInfo", factTargets: ["family.union.date"] },
      { key: "union-place", label: "Lieu du mariage", kind: "place", group: "Date et lieu du mariage", factTargets: ["family.union.place"] },
      { key: "previous-status", label: "Situation antérieure", kind: "free-text", group: "État civil", hint: "Célibataire, veuf(ve), divorceur(rice)…" },
      { key: "parents", label: "Parents", kind: "relationship", group: "Filiation", subjectRoles: ["parent"], factTargets: ["family.parentChild.parent", "family.parentChild.child", "family.parentChild.relationship"] },
      { key: "witnesses", label: "Témoins", kind: "relationship", group: "Déclaration", subjectRoles: ["witness"], factTargets: [] },
      { key: "residence", label: "Résidence", kind: "place", group: "État civil", factTargets: ["person.residence.place", "person.residence.address"] },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  },
  /* ── Acte de décès ────────────────────────────────────────────────── */
  {
    id: "death-act",
    label: "Acte de décès",
    documentTypes: ["Acte de décès", "Sépulture"],
    description: "Relevé d’un acte de décès de l’état civil ou de registre paroissial.",
    items: [
      { key: "deceased-identity", label: "Identité du défunt", kind: "person-name", group: "Identité", subjectRoles: ["subject"], hint: "Nom, prénom(s), qualité et domicile du défunt." },
      { key: "death-date", label: "Date du décès", kind: "date", group: "Date et lieu du décès", dateField: "eventDateInfo", factTargets: ["person.death.date"] },
      { key: "death-place", label: "Lieu du décès", kind: "place", group: "Date et lieu du décès", factTargets: ["person.death.place"] },
      { key: "age", label: "Âge", kind: "free-text", group: "État civil", hint: "Âge en années, mois et jours porté sur l’acte." },
      { key: "profession", label: "Profession", kind: "occupation", group: "État civil" },
      { key: "residence", label: "Résidence", kind: "place", group: "État civil", factTargets: ["person.residence.place", "person.residence.address"] },
      { key: "parents", label: "Parents", kind: "relationship", group: "Filiation", subjectRoles: ["parent"], factTargets: ["family.parentChild.parent", "family.parentChild.child", "family.parentChild.relationship"] },
      { key: "spouse", label: "Conjoint", kind: "relationship", group: "Famille", subjectRoles: ["partner"], factTargets: ["family.union.spouse", "family.union.partners"] },
      { key: "declarants", label: "Déclarants", kind: "relationship", group: "Déclaration", subjectRoles: ["informant"], hint: "Personnes ayant déclaré le décès.", factTargets: [] },
      { key: "witnesses", label: "Témoins", kind: "relationship", group: "Déclaration", subjectRoles: ["witness"], factTargets: [] },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  },
  /* ── Acte de baptême ───────────────────────────────────────────────── */
  {
    id: "baptism-act",
    label: "Acte de baptême",
    documentTypes: ["Baptême"],
    description: "Relevé d’un acte de baptême du registre paroissial.",
    items: [
      { key: "identity", label: "Identité du baptisé", kind: "person-name", group: "Identité", subjectRoles: ["subject"] },
      { key: "baptism-date", label: "Date du baptême", kind: "date", group: "Date et lieu du baptême", dateField: "eventDateInfo", factTargets: ["person.lifeEvent.date"] },
      { key: "baptism-place", label: "Lieu du baptême", kind: "place", group: "Date et lieu du baptême", factTargets: ["person.lifeEvent.place"] },
      { key: "birth-date", label: "Date de naissance déclarée", kind: "date", group: "Naissance déclarée", dateField: "referenceDateInfo", factTargets: ["person.birth.date"] },
      { key: "parents", label: "Parents", kind: "relationship", group: "Filiation", subjectRoles: ["parent"], factTargets: ["family.parentChild.parent", "family.parentChild.child", "family.parentChild.relationship"] },
      { key: "godparents", label: "Parrains et marraines", kind: "relationship", group: "Famille", subjectRoles: ["witness"], factTargets: [] },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  },
  /* ── Document militaire ────────────────────────────────────────────── */
  {
    id: "military-document",
    label: "Document militaire",
    documentTypes: ["Registre matricule", "Livret militaire", "Mobilisation"],
    description: "Relevé d’une matricule, d’un livret ou d’un document de mobilisation.",
    items: [
      { key: "identity", label: "Identité du militaire", kind: "person-name", group: "Identité", subjectRoles: ["subject"] },
      { key: "birth", label: "Naissance", kind: "date", group: "État civil", dateField: "referenceDateInfo", factTargets: ["person.birth.date"] },
      { key: "service-dates", label: "Dates de service", kind: "date", group: "Service", dateField: "eventDateInfo", factTargets: ["person.profession.date"] },
      { key: "matricule", label: "Matricule", kind: "administrative-reference", group: "Identité" },
      { key: "taille", label: "Taille", kind: "free-text", group: "Description physique", hint: "Hauteur relevée sur la fiche (ex. 1,72 m)." },
      { key: "eye-color", label: "Couleur des yeux", kind: "free-text", group: "Description physique", hint: "Mention originale conservée (ex. occhi castani)." },
      { key: "instruction-level", label: "Niveau d’instruction", kind: "free-text", group: "Description physique", hint: "Ex. sait lire et écrire." },
      { key: "unit", label: "Unité ou corps", kind: "administrative-reference", group: "Service" },
      { key: "rank", label: "Grade", kind: "occupation", group: "Service" },
      { key: "campaigns", label: "Campagnes et opérations", kind: "event", group: "Service" },
      { key: "wounds", label: "Blessures et hospitalisations", kind: "event", group: "Service", dateField: "eventDateInfo" },
      { key: "distinguishing-marks", label: "Signes particuliers", kind: "free-text", group: "Description physique" },
      { key: "residence", label: "Résidence déclarée", kind: "place", group: "État civil", factTargets: ["person.residence.place", "person.residence.address"] },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  },
  /* ── Recensement et registre de population ─────────────────────────── */
  {
    id: "census-register",
    label: "Recensement et registre de population",
    documentTypes: ["Registre de population", "État des familles"],
    description: "Relevé d’une ligne de recensement ou d’un état des familles.",
    items: [
      { key: "household-head", label: "Chef de ménage", kind: "person-name", group: "Ménage", subjectRoles: ["subject"] },
      { key: "members", label: "Personnes recensées", kind: "person-name", group: "Ménage", subjectRoles: ["mentioned"] },
      { key: "census-date", label: "Date du recensement", kind: "date", group: "Cadre", dateField: "actDateInfo", factTargets: ["person.residence.date"] },
      { key: "address", label: "Adresse", kind: "place", group: "Cadre", factTargets: ["person.residence.place", "person.residence.address"] },
      { key: "relationships", label: "Lien avec le chef de ménage", kind: "relationship", group: "Ménage", subjectRoles: ["parent", "child", "partner", "other"], factTargets: ["family.parentChild.parent", "family.parentChild.child", "family.parentChild.relationship", "family.sibling", "family.union.spouse"] },
      { key: "professions", label: "Professions", kind: "occupation", group: "Ménage" },
      { key: "other", label: "Autres informations", kind: "free-text", group: "Autres informations", mode: "free" }
    ]
  }
]);

/** Registre de référence du dépôt : les six premiers modèles déclaratifs. */
export const DOCUMENT_COLLECTION_TEMPLATES = createCollectionTemplateRegistry(TEMPLATES);

/** Modèle prévu pour un type de document, sinon null. */
export function matchCollectionTemplate(documentType, registry = DOCUMENT_COLLECTION_TEMPLATES) {
  return registry.matchDocumentType(documentType);
}

export function findCollectionTemplate(templateId, registry = DOCUMENT_COLLECTION_TEMPLATES) {
  return registry.byId(templateId);
}

/** Cibles admises par une suggestion précise (GF01), ou `null` quand la
    suggestion ne porte aucune restriction au-delà de sa nature. */
export function factTargetsForTemplateItem(templateId, templateKey, registry = DOCUMENT_COLLECTION_TEMPLATES) {
  if (typeof templateId !== "string" || typeof templateKey !== "string") return null;
  const template = registry.byId(templateId);
  const item = template?.items.find(entry => entry.key === templateKey);
  return item?.factTargets ? [...item.factTargets] : null;
}

export function listCollectionTemplates(registry = DOCUMENT_COLLECTION_TEMPLATES) {
  return registry.list();
}

/** Contrat d’interface : description plane d’un modèle, sans référence interne. */
export function describeCollectionTemplate(template) {
  if (!template) return null;
  return {
    id: template.id,
    label: template.label,
    description: template.description,
    documentTypes: [...template.documentTypes],
    items: template.items.map(item => ({
      key: item.key,
      label: item.label,
      group: item.group,
      kind: item.kind,
      mode: item.mode,
      hint: item.hint,
      dateField: item.dateField,
      subjectRoles: [...item.subjectRoles]
    }))
  };
}

/** Tous les types de documents réellement couverts par le registre. */
export function coveredDocumentTypes(registry = DOCUMENT_COLLECTION_TEMPLATES) {
  return [...new Set(registry.list().flatMap(template => template.documentTypes))];
}

/** Types de la source unique encore non couverts : utile pour le registre extensible. */
export function uncoveredDocumentTypes(registry = DOCUMENT_COLLECTION_TEMPLATES) {
  const covered = new Set(coveredDocumentTypes(registry));
  return DOCUMENT_TYPE_VALUES.filter(type => !covered.has(type));
}
