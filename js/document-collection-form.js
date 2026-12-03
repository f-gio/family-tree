/* Formulaire commun de collecte documentaire (lot 01-F).

   Markup pur des éléments d'interface de la collecte : aucun accès DOM,
   Firebase ou réseau, aucune règle métier. L'état vit dans le moteur de
   collecte (`document-collection-engine.js`) ; ces fonctions le présentent
   et exposent les commandes via des attributs `data-*` traités par
   l'orchestrateur (`app.js`). Réutilise les classes et tokens existants ;
   les classes propres sont préfixées `collected-`.

   Vocabulaire utilisateur (mission LOT 01-F §4) : « information relevée »,
   « fait généalogique », « rapprochement généalogique », « justificatif »,
   « intégration ». */

import { formatGenealogyDate } from "./genealogy-date.js";
import { findCollectionTemplate } from "./document-collection-templates.js";
import { PROOF_SCOPES } from "./genealogy-proofs.js";
import { icon } from "./ui-components.js";

/** Types d'informations généalogiques communs, hors suggestions de modèle. */
export const COMMON_KIND_LABELS = Object.freeze({
  "person-name": "Nom de personne",
  date: "Date",
  place: "Lieu",
  occupation: "Profession",
  event: "Événement",
  relationship: "Lien familial",
  "administrative-reference": "Référence administrative",
  "free-text": "Autre information"
});

export const ITEM_STATUS_LABELS = Object.freeze({
  draft: "Brouillon",
  valid: "Prête",
  invalid: "À corriger",
  registered: "Enregistrée",
  failed: "Échec",
  deferred: "En attente d’autorisation"
});

export const UNCERTAINTY_LABELS = Object.freeze({
  certain: "Certaine",
  uncertain: "Incertaine",
  unknown: "Inconnue",
  partial: "Partielle",
  illegible: "Illisible"
});

export const SUBJECT_ROLE_LABELS = Object.freeze({
  subject: "Personne concernée",
  parent: "Parent",
  child: "Enfant",
  partner: "Conjoint",
  witness: "Témoin",
  informant: "Déclarant",
  official: "Officier",
  mentioned: "Mentionnée",
  other: "Autre rôle"
});

const KIND_LABELS = { ...COMMON_KIND_LABELS };
const SCOPE_OPTIONS = [...PROOF_SCOPES];

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function optionList(values, selected, labels = {}) {
  return values.map(value => {
    const label = labels[value] || value;
    return `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
  }).join("");
}

/** Libellé court d'une information : intitulé libre, sinon libellé du type. */
export function collectedItemTitle(item) {
  if (!item) return "Information relevée";
  return item.label || COMMON_KIND_LABELS[item.kind] || "Information relevée";
}

/** Valeur affichable d'une information : mention originale, sinon valeur
    normalisée, sinon traduction, sinon résumé des sujets, sinon la date. */
export function collectedItemValue(item) {
  const entry = item?.entry || {};
  const text = [entry.literalValue, entry.normalizedValue, entry.translation]
    .find(value => typeof value === "string" && value.trim());
  if (text) return text.trim();
  const dates = entry.dates || {};
  for (const key of ["eventDateInfo", "referenceDateInfo", "actDateInfo"]) {
    if (dates[key]) {
      const formatted = formatGenealogyDate(dates[key]);
      if (formatted) return formatted;
    }
  }
  const subjects = entry.subjects || [];
  const unresolved = subjects.filter(subject => !subject.personId).map(subject => subject.label || "Personne absente de l’arbre");
  if (unresolved.length) return unresolved.join(", ");
  return "";
}

/** Résumé temporel compact : date d'événement, sinon date de référence,
    sinon période attestée (une dateInfo, ex. « entre 1900 et 1910 »). */
export function collectedItemDateLabel(item) {
  const dates = item?.entry?.dates || {};
  const dateInfo = dates.eventDateInfo || dates.referenceDateInfo || dates.attestedPeriod || null;
  return dateInfo ? (formatGenealogyDate(dateInfo) || "") : "";
}

export function collectedStatusChip(status) {
  const known = Object.hasOwn(ITEM_STATUS_LABELS, status);
  const label = ITEM_STATUS_LABELS[status] || status;
  return `<span class="collected-status collected-status--${known ? escapeHtml(status) : "draft"}">${escapeHtml(label)}</span>`;
}

/** Ligne de synthèse d'une collecte (sections repliées, en-tête de panneau). */
export function collectedSummaryLine(summary = {}) {
  const parts = [];
  if (summary.items) parts.push(`${summary.items} information${summary.items > 1 ? "s" : ""} relevée${summary.items > 1 ? "s" : ""}`);
  if (summary.registered) parts.push(`${summary.registered} enregistrée${summary.registered > 1 ? "s" : ""}`);
  if (summary.pending) parts.push(`${summary.pending} à enregistrer`);
  if (summary.invalid) parts.push(`${summary.invalid} à corriger`);
  if (summary.reconciliations) {
    const registered = summary.reconciliationsRegistered || 0;
    const failed = summary.reconciliationsFailed || 0;
    const deferred = summary.reconciliationsDeferred || 0;
    const prepared = summary.reconciliations - registered - failed - deferred;
    const statuses = [prepared > 0 ? `${prepared} préparé${prepared > 1 ? "s" : ""}` : "",
      registered > 0 ? `${registered} enregistré${registered > 1 ? "s" : ""}` : "",
      deferred > 0 ? `${deferred} en attente` : "",
      failed > 0 ? `${failed} en erreur` : ""].filter(Boolean).join(", ");
    parts.push(`${summary.reconciliations} rapprochement${summary.reconciliations > 1 ? "s" : ""}${statuses ? ` (${statuses})` : ""}`);
  }
  return parts.length ? parts.join(" · ") : "Aucune information relevée pour l’instant";
}

/** Suggestions : informations habituelles du modèle du document, jamais
    restrictives (l’option « autre information » reste toujours disponible). */
export function collectedSuggestionChips(templateId, selectedKey = "") {
  const template = templateId ? findCollectionTemplate(templateId) : null;
  const items = template?.items || [];
  return items.map(descriptor => `<button class="btn small collected-suggestion" type="button" data-collected-suggest="${escapeHtml(descriptor.key)}" aria-pressed="${descriptor.key === selectedKey}" title="${escapeHtml(descriptor.hint || "")}">${escapeHtml(descriptor.label)}</button>`).join("");
}

function dateInfoEditorMarkup(prefix, dateInfo) {
  const types = ["exact", "year", "about", "before", "after", "between", "unknown"];
  const typeLabels = {
    exact: "Date précise", year: "Année", about: "Vers", before: "Avant",
    after: "Après", between: "Entre", unknown: "Inconnue"
  };
  const type = dateInfo?.type && types.includes(dateInfo.type) ? dateInfo.type : "";
  const dateValue = type === "year" || type === "about" ? dateInfo?.year
    : type === "between" ? `${dateInfo?.from || ""}/${dateInfo?.to || ""}`
      : type === "before" || type === "after" ? (dateInfo?.value || dateInfo?.year || "")
      : dateInfo?.value || "";
  return `<div class="collected-date-editor" data-collected-date-editor="${prefix}">
    <label class="sr-only" for="collected-date-type-${prefix}">Type de date</label>
    <select class="field" id="collected-date-type-${prefix}" data-collected-date-type="${prefix}">
      <option value="">Aucune date</option>${types.map(value => `<option value="${value}"${value === type ? " selected" : ""}>${typeLabels[value]}</option>`).join("")}
    </select>
    <label class="sr-only" for="collected-date-value-${prefix}">Date</label>
    <input class="field" id="collected-date-value-${prefix}" type="text" data-collected-date-value="${prefix}"${!type || type === "unknown" ? " disabled" : ""}
      placeholder="${type === "year" || type === "about" ? "Année (ex. 1931)" : type === "between" ? "De/à (ex. 1900/1910)" : "Date telle qu’indiquée"}" value="${escapeHtml(dateValue)}">
  </div>`;
}

/** Formulaire générique d'ajout (ou d'édition) d'une information relevée.
    Les champs secondaires vivent dans « Précisions complémentaires » sans
    jamais dissimuler une erreur : les erreurs de validation restent portées
    par la carte de l'information. */
export function collectedComposerMarkup({ composer, documentOptions = [], templateId = null, editing = false, dateEditor = dateInfoEditorMarkup } = {}) {
  const suggestions = collectedSuggestionChips(templateId, composer.templateKey);
  const template = templateId ? findCollectionTemplate(templateId) : null;
  const descriptor = template?.items.find(item => item.key === composer.templateKey) || null;
  /* GF06 : aucun type présélectionné à l'ouverture — l'utilisateur choisit
     explicitement, soit une suggestion documentaire, soit un type structuré. */
  const kindOptionGroups = [
    ["Identité", ["person-name"]],
    ["Événements et dates", ["date", "place"]],
    ["Famille et unions", ["relationship"]],
    ["Parcours", ["occupation", "event"]],
    ["Autres", ["administrative-reference", "free-text"]]
  ];
  const kindOptions = `<option value=""${composer.kind || composer.templateKey ? "" : " selected"}>Choisir un type d’information</option>`
    + kindOptionGroups.map(([group, kinds]) => `<optgroup label="${escapeHtml(group)}">${kinds.map(kind =>
      `<option value="${escapeHtml(kind)}"${!composer.templateKey && kind === composer.kind ? " selected" : ""}>${escapeHtml(COMMON_KIND_LABELS[kind])}</option>`
    ).join("")}</optgroup>`).join("")
    + (template?.items?.length
      ? `<optgroup label="Types précis de ce document">${template.items.map(item =>
        `<option value="template:${escapeHtml(item.key)}"${composer.templateKey === item.key ? " selected" : ""}>${escapeHtml(item.label)}</option>`
      ).join("")}</optgroup>`
      : "");
  const isFree = composer.kind === "free-text";
  const customLabel = isFree && (!descriptor || descriptor.mode === "free");
  const fixedSuggestion = Boolean(descriptor && descriptor.mode !== "free");
  const kindLabel = descriptor?.label || "Type d’information";
  const valueLabel = composer.kind === "date" ? "Mention littérale de la date (facultatif)"
    : descriptor?.key === "eye-color" ? `${descriptor.label} indiquée`
    : descriptor?.key === "taille" ? "Taille indiquée"
    : descriptor?.key === "residence" ? "Lieu de résidence indiqué"
    : ({ occupation: "Profession indiquée dans le document", place: "Lieu indiqué dans le document", "person-name": "Nom indiqué dans le document", event: "Événement indiqué dans le document", relationship: "Lien indiqué dans le document", "administrative-reference": "Référence indiquée dans le document" })[composer.kind] || "Valeur relevée";
  const valuePlaceholder = descriptor?.hint || (descriptor
    ? `Saisir ${descriptor.label.toLowerCase()} tel que lu dans le document`
    : ({ date: "Transcrire la date telle qu’elle est écrite", occupation: "Ex. Cultivateur", place: "Commune ou lieu lu dans le document", "person-name": "Nom tel qu’il figure dans le document" })[composer.kind] || "Mention telle qu’elle figure dans le document");
  const subjectPrompt = ({
    "union-date": "Quels sont les époux concernés ?",
    spouses: "Quels sont les époux concernés ?",
    profession: "De qui est la profession ?",
    professions: "De qui est la profession ?",
    "eye-color": "À qui correspond cette description ?",
    taille: "De qui est la taille ?",
    identity: "De qui parle cette information ?",
    "deceased-identity": "De qui parle cette information ?"
  })[descriptor?.key] || "De qui parle cette information ?";
  const primaryDateKey = ({ referenceDateInfo: "reference", actDateInfo: "act", collectionDateInfo: "collection", attestedPeriod: "period" })[descriptor?.dateField] || "event";
  const dateMap = composer.dates || Object.fromEntries(Object.entries({ event: "eventDateInfo", reference: "referenceDateInfo", act: "actDateInfo", collection: "collectionDateInfo", period: "attestedPeriod" }).map(([key, field]) => [field, composer.dateInputs?.[key] ? { type: composer.dateInputs[key].type, value: composer.dateInputs[key].value } : null]));
  const dateField = (key, label) => `<div class="collected-field"><span class="field-label">${label}</span>${dateEditor(key, dateMap[({ event: "eventDateInfo", reference: "referenceDateInfo", act: "actDateInfo", collection: "collectionDateInfo", period: "attestedPeriod" })[key]] || null)}</div>`;
  const documentSelect = documentOptions.length > 1
    ? `<div class="collected-field collected-field--document">
         <label class="field-label" for="collectedComposerDocument">Document d’origine</label>
         <select class="field" id="collectedComposerDocument" data-collected-field="originDocumentId">${optionList(documentOptions.map(entry => entry.id), composer.originDocumentId || documentOptions[0]?.id, Object.fromEntries(documentOptions.map(entry => [entry.id, entry.label])))}</select>
       </div>`
     : "";
  return `<div class="collected-composer" data-collected-composer>
     ${suggestions ? `<details class="collected-suggestions" data-collected-suggestions${composer.suggestionsOpen ? " open" : ""}>
       <summary data-collected-suggestions-summary>${template?.id.endsWith("-act") ? "Suggestions pour cet acte" : "Suggestions pour ce document"}</summary>
       <div class="collected-suggestion-list">${suggestions}</div>
     </details>` : ""}
    <div class="collected-composer-grid">
       <div class="collected-field collected-field--kind${fixedSuggestion ? " hidden" : ""}">
         ${fixedSuggestion
           ? `<span class="field-label">Type d’information</span><strong>${escapeHtml(descriptor.label)}</strong>`
           : `<label class="field-label" for="collectedComposerKind">${escapeHtml(kindLabel)}</label><select class="field" id="collectedComposerKind" data-collected-kind-select aria-describedby="collectedComposerKindHint">${kindOptions}</select>`}
        <p class="field-error" id="collectedComposerKindHint"${composer.kindError ? "" : " hidden"} role="alert">Choisissez un type d’information avant d’ajouter.</p>
      </div>
      <div class="collected-field collected-field--label${customLabel ? "" : " hidden"}" data-collected-free-label>
        <label class="field-label" for="collectedComposerFreeLabel">Intitulé de l’information</label>
        <input class="field" id="collectedComposerFreeLabel" type="text" data-collected-field="freeLabel" placeholder="Ex. Forme du visage, Signes particuliers…" value="${escapeHtml(composer.freeLabel || "")}" maxlength="120">
      </div>
      <div class="collected-field collected-field--value">
        <label class="field-label" for="collectedComposerValue">${escapeHtml(valueLabel)}</label>
        <input class="field" id="collectedComposerValue" type="text" data-collected-field="literalValue" placeholder="${escapeHtml(valuePlaceholder)}" value="${escapeHtml(composer.literalValue || "")}" maxlength="5000">
      </div>
       ${composer.kind === "date" ? dateField(primaryDateKey, descriptor ? `Date indiquée — ${descriptor.label.toLowerCase()}` : "Date indiquée dans le document") : ""}
      ${documentSelect}
    </div>
      <fieldset class="collected-subjects collection-person-picker">
       <legend>${escapeHtml(subjectPrompt)} <span class="card-meta">(facultatif)</span></legend>
       <div class="collected-subject-actions">
        <label class="sr-only" for="collectedSubjectSearch">Rechercher une personne</label>
        <input class="field" id="collectedSubjectSearch" type="search" role="combobox" aria-autocomplete="list" aria-controls="collectedSubjectResults" aria-expanded="${composer.subjectSearchOpen === true}" data-collected-subject-search placeholder="Recherchez une personne dans l'arbre" autocomplete="off" value="${escapeHtml(composer.subjectQuery || "")}">
          <div class="attestation-association-list" data-collected-subject-selected aria-label="Personnes sélectionnées"></div>
          <div class="attestation-association-list" id="collectedSubjectResults" role="listbox" data-collected-subject-results></div>
        <button class="btn small tertiary" type="button" data-collected-subject-add-unknown>Mentionner une personne absente de l’arbre</button>
        ${composer.unknownOpen ? `<label>Nom ou description figurant dans le document<input class="field" data-collected-field="unknownLabel" value="${escapeHtml(composer.unknownLabel || "")}" maxlength="500"></label><button class="btn small" type="button" data-collected-unknown-confirm>Conserver cette mention</button>` : ""}
      </div>
    </fieldset>
    <details class="collected-precisions"${composer.precisionsOpen ? " open" : ""}>
      <summary>Précisions complémentaires</summary>
      <div class="collected-precisions-grid">
        <div class="collected-field">
          <label class="field-label" for="collectedComposerNormalized">Valeur normalisée</label>
          <input class="field" id="collectedComposerNormalized" type="text" data-collected-field="normalizedValue" placeholder="Ex. Marron" value="${escapeHtml(composer.normalizedValue || "")}" maxlength="1000">
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerTranslation">Traduction</label>
          <input class="field" id="collectedComposerTranslation" type="text" data-collected-field="translation" placeholder="Traduction en français, si utile" value="${escapeHtml(composer.translation || "")}" maxlength="5000">
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerInterpretation">Interprétation</label>
          <input class="field" id="collectedComposerInterpretation" type="text" data-collected-field="interpretation" placeholder="Lecture retenue, réserve d’interprétation…" value="${escapeHtml(composer.interpretation || "")}" maxlength="5000">
        </div>
        ${[["event", "Date de l’événement"], ["reference", "Date de référence"], ["period", "Période effectivement attestée"], ["act", "Date du document"]].filter(([key]) => composer.kind !== "date" || key !== primaryDateKey).map(([key, label]) => dateField(key, label)).join("")}
        <div class="collected-field">
          <label class="field-label" for="collectedComposerPage">Page ou passage</label>
          <input class="field" id="collectedComposerPage" type="text" data-collected-field="pageId" placeholder="Page" value="${escapeHtml(composer.pageId || "")}">
          <input class="field" type="text" data-collected-field="passageId" placeholder="Passage" value="${escapeHtml(composer.passageId || "")}" aria-label="Passage">
          <input class="field" type="text" data-collected-field="transcriptionRevisionId" placeholder="Révision de transcription (ex. transcription-rev-1)" value="${escapeHtml(composer.transcriptionRevisionId || "")}" aria-label="Révision de transcription">
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerComments">Commentaire</label>
          <input class="field" id="collectedComposerComments" type="text" data-collected-field="comments" placeholder="Précision utile à la lecture" value="${escapeHtml(composer.comments || "")}" maxlength="4000">
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerReadingUncertainty">Incertitude de lecture</label>
          <select class="field" id="collectedComposerReadingUncertainty" data-collected-field="readingUncertainty">${optionList(Object.keys(UNCERTAINTY_LABELS), composer.readingUncertainty || "certain", UNCERTAINTY_LABELS)}</select>
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerIdentificationUncertainty">Incertitude d’identification</label>
          <select class="field" id="collectedComposerIdentificationUncertainty" data-collected-field="identificationUncertainty">${optionList(Object.keys(UNCERTAINTY_LABELS), composer.identificationUncertainty || "certain", UNCERTAINTY_LABELS)}</select>
        </div>
        <div class="collected-field">
          <label class="field-label" for="collectedComposerInterpretationUncertainty">Incertitude d’interprétation</label>
          <select class="field" id="collectedComposerInterpretationUncertainty" data-collected-field="interpretationUncertainty">${optionList(Object.keys(UNCERTAINTY_LABELS), composer.interpretationUncertainty || "certain", UNCERTAINTY_LABELS)}</select>
        </div>
      </div>
    </details>
    <button class="btn small tertiary" type="button" data-collection-discard>Abandonner cette saisie</button>
  </div>`;
}

/** Carte compacte d'une information relevée : valeur, statut, document,
    erreurs par information, doublons potentiels, rapprochement facultatif. */
export function collectedItemCardMarkup(item, { factOptions = [], relationLabels = {}, canReconcile = false, documentLabels = {}, personLabels = {}, canEdit = true } = {}) {
  const title = collectedItemTitle(item);
  const value = collectedItemValue(item);
  const dateLabel = collectedItemDateLabel(item);
  const documentLabel = documentLabels[item.documentId] || item.documentId;
  const errors = (item.errors || []).map(error => `<p class="field-error collected-error" role="alert">${escapeHtml(error.message)}</p>`).join("");
  const duplicates = (item.duplicates || []).map(match => `<span class="collected-duplicate">Doublon possible : ${escapeHtml(collectedDuplicateLabel(match.kind))}</span>`).join("");
  const registered = item.status === "registered";
  const showStatus = item.status !== "valid";
  const subjects = (item.entry?.subjects || []).map(subject => subject.personId
    ? personLabels[subject.personId] || subject.personLabel || subject.personId
    : `${subject.label} (Hors arbre)`);
  const actions = canEdit && !registered
    ? `<div class="collected-item-actions">
        <button class="btn icon-btn" type="button" data-collected-edit="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}" aria-label="Modifier ${escapeHtml(title)}" title="Modifier">${icon("edit")}</button>
        <button class="btn icon-btn life-delete-icon" type="button" data-collected-remove="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}" aria-label="Supprimer ${escapeHtml(title)}" title="Supprimer">${icon("trash")}</button>
      </div>`
    : "";
  const reconciliation = canReconcile ? collectedReconciliationMarkup(item, { factOptions, relationLabels }) : "";
  return `<article class="collected-item collected-item--${escapeHtml(item.status)}" data-collected-item="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}">
    <div class="collected-item-content">
      <div class="collected-item-head">
        <strong>${escapeHtml(title)}</strong>${value ? `<span class="collected-sep" aria-hidden="true"> :</span><span class="collected-item-value">${escapeHtml(value)}</span>` : ""}
        ${showStatus ? collectedStatusChip(item.status) : ""}
      </div>
      <div class="collected-item-meta">
        <span class="card-meta collected-item-subject">${subjects.length ? `Personne concernée : ${escapeHtml(subjects.join(" · "))}` : "Personne concernée non précisée"}</span>
        ${dateLabel && dateLabel !== value ? `<span class="card-meta">${escapeHtml(dateLabel)}</span>` : ""}
        <span class="card-meta collected-item-document">${icon("document")} ${escapeHtml(documentLabel)}</span>
        ${(item.registration?.idempotent || registered) ? `<span class="card-meta">Justificatif documentaire enregistré</span>` : ""}
      </div>
      ${item.entry?.comments ? `<p class="card-meta collected-item-detail">Commentaire : ${escapeHtml(item.entry.comments)}</p>` : ""}
      ${[item.entry?.interpretation, item.entry?.reference?.pageId && `Page : ${item.entry.reference.pageId}`, item.entry?.reference?.passageId && `Passage : ${item.entry.reference.passageId}`].filter(Boolean).map(text => `<p class="card-meta collected-item-detail">${escapeHtml(text)}</p>`).join("")}
      ${errors}${duplicates}
      ${reconciliation}
    </div>
    ${actions}
  </article>`;
}

function collectedDuplicateLabel(kind) {
  const labels = {
    "same-passage-identical": "même information au même passage",
    "identical-other-passage": "même information dans un autre passage",
    "similar-other-document": "même information dans un autre document",
    "different-date": "même information à une date différente",
    "different-interpretation": "interprétation différente",
    contradiction: "contradiction apparente"
  };
  return labels[kind] || "à vérifier";
}

function collectedReconciliationMarkup(item, { factOptions, relationLabels }) {
  const current = item.reconciliation && item.reconciliation.kind !== "unlinked" ? item.reconciliation : null;
  /* Les faits proposés dépendent de la nature de CHAQUE information (G01) :
     le sélecteur peut être fourni sous forme de fonction. */
  const resolvedOptions = typeof factOptions === "function" ? factOptions(item) : factOptions;
  const options = resolvedOptions.map(option => `<option value="${escapeHtml(option.factId)}"${current?.factId === option.factId ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("");
  const scope = current?.scope || "";
  const relation = current?.relation || "mentions";
  if (!factOptions.length) {
    return current ? `<p class="collected-reconciliation card-meta">Rapprochement préparé : ${escapeHtml(current.factLabel || current.factId)}</p>` : "";
  }
  return `<div class="collected-reconciliation">
    <label class="field-label" for="collected-reconcile-${escapeHtml(item.id)}">Rapprochement généalogique <span class="card-meta">(facultatif)</span></label>
    <select class="field" id="collected-reconcile-${escapeHtml(item.id)}" data-collected-reconcile="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}">
      <option value="">Conserver sans rattachement</option>${options}
    </select>
    ${current ? `<div class="collected-reconciliation-detail">
      <label class="sr-only" for="collected-relation-${escapeHtml(item.id)}">Qualification documentaire</label>
      <select class="field" id="collected-relation-${escapeHtml(item.id)}" data-collected-relation="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}">${optionList(Object.keys(relationLabels), relation, relationLabels)}</select>
      <label class="sr-only" for="collected-scope-${escapeHtml(item.id)}">Portée du justificatif</label>
      <select class="field" id="collected-scope-${escapeHtml(item.id)}" data-collected-scope="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}">
        <option value="">Portée : toute l’information</option>${optionList(SCOPE_OPTIONS, scope)}
      </select>
      <button class="btn small" type="button" data-collected-unlink="${escapeHtml(item.documentId)}:${escapeHtml(item.id)}">Retirer le rattachement</button>
    </div>` : ""}
  </div>`;
}

/** Liste des informations relevées d'une session de collecte. */
export function collectedItemsListMarkup({ items = [], factOptions = [], relationLabels = {}, documentLabels = {}, personLabels = {}, canReconcile = false, canEdit = true } = {}) {
  if (!items.length) return `<p class="document-unified-notice" data-collected-empty>Aucune information relevée pour l’instant. Utilisez les suggestions ou « Ajouter une information » ci-dessus.</p>`;
  return items.map(item => collectedItemCardMarkup(item, { factOptions, relationLabels, documentLabels, personLabels, canReconcile, canEdit })).join("");
}

/** Section complète « Informations relevées » de la modale commune. */
export function collectedSectionMarkup({ summaryHtml, composerHtml, itemsHtml } = {}) {
  return `<section class="attestation-form-section collected-section" aria-labelledby="collectedSectionTitle" data-collected-section>
    <header class="attestation-section-head">
      <span class="attestation-section-number" aria-hidden="true">2</span>
      <div class="attestation-section-heading">
        <h4 id="collectedSectionTitle">Informations relevées</h4>
        <p class="attestation-section-desc">Relevez librement ce que le document porte : informations suggérées, généalogiques ou entièrement libres. ${summaryHtml}</p>
      </div>
    </header>
    <div class="attestation-form-panel">
      <div data-collected-composer-host>${composerHtml}</div>
      <div class="collected-items-list" data-collected-items-list>${itemsHtml}</div>
    </div>
  </section>`;
}

/* ── Fiche Document : panneau « Informations relevées » ─────────────────── */

/** Rangée d'une connaissance documentaire avec hiérarchie lisible :
    « Intitulé : valeur », précisions, provenance, rattachement. Les codes
    techniques (kind, statuts) sont traduits par l'appelant. */
export function documentaryInfoRowMarkup({ kindLabel, value, originalValue = "", dateLabel = "", subjectLabels = [], documentLabel = "", documentAction = null, comment = "", proofLabel = "", proofAction = null, iconHtml = "", footer = "" } = {}) {
  const normalizedShown = typeof value === "string" && value.trim() && value.trim() !== String(originalValue || "").trim();
  const headValue = value ? `<span class="collected-item-value">${escapeHtml(value)}</span>` : "";
  const originalLine = !normalizedShown || !value
    ? ""
    : `<span class="card-meta collected-original">Mention originale : ${escapeHtml(originalValue)}</span>`;
  const proofMarkup = proofAction
    ? `<button class="btn small collected-proof-link" type="button" data-collected-proof-open="${escapeHtml(proofAction.proofId)}" data-collected-proof-document="${escapeHtml(proofAction.documentId || "")}">${escapeHtml(proofLabel || "Voir le justificatif")}</button>`
    : proofLabel
      ? `<span class="card-meta">${escapeHtml(proofLabel)}</span>`
      : "";
  const documentMarkup = documentAction
    ? `<button class="btn small" type="button" data-view-document="${escapeHtml(documentAction)}">Consulter le document</button>`
    : "";
  return `<div class="collected-info-row" data-documentary-info-row>
    <div class="collected-info-head">
      <strong>${escapeHtml(kindLabel)}</strong>${value ? `<span class="collected-sep" aria-hidden="true"> : </span>${headValue}` : ""}
    </div>
    ${originalLine}
    <div class="collected-item-meta">
      ${dateLabel ? `<span class="card-meta">${escapeHtml(dateLabel)}</span>` : ""}
      ${documentLabel ? `<span class="card-meta">${escapeHtml(documentLabel)}</span>` : ""}
      ${subjectLabels.length ? `<span class="card-meta">${escapeHtml(subjectLabels.join(" · "))}</span>` : ""}
      ${iconHtml}
    </div>
    ${comment ? `<p class="card-meta collected-info-comment">Commentaire : ${escapeHtml(comment)}</p>` : ""}
    ${proofMarkup ? `<div class="collected-item-meta">${proofMarkup}</div>` : ""}
    ${footer || documentMarkup ? `<div class="collected-item-footer">${footer}${documentMarkup}</div>` : ""}
  </div>`;
}

/** Pastille du statut d'exploitation documentaire (indépendant de la transcription). */
export function exploitationChipMarkup({ label, updatedAt = null } = {}) {
  const stamp = updatedAt ? `<span class="card-meta">· ${escapeHtml(updatedAt)}</span>` : "";
  return `<span class="collected-exploitation" data-exploitation-chip>${escapeHtml(label)} ${stamp}</span>`;
}

/** Contrôle explicite du statut d'exploitation : aucune transition
    automatique, chaque changement est une décision de l'utilisateur. */
export function exploitationControlMarkup({ value, states, labels, uid = null } = {}) {
  return `<label class="collected-exploitation-control" data-exploitation-control>
    <span class="sr-only">Statut d’exploitation du document</span>
    <select class="field" aria-label="Statut d’exploitation du document" data-exploitation-select${uid ? ` data-exploitation-uid="${escapeHtml(uid)}"` : ""}>
      ${states.map(state => `<option value="${escapeHtml(state)}"${state === value ? " selected" : ""}>${escapeHtml(labels[state] || state)}</option>`).join("")}
    </select>
  </label>`;
}

/* ── G03 : rapprochement direct depuis la fiche Document ────────────────── */

/** Panneau de rattachement d'une affirmation déjà enregistrée à un fait
    compatible : personne, fait, qualification, portée — validation
    explicite, sans recréer l'affirmation. */
export function documentaryReconcilePanelMarkup({ assertionId, factOptions = [], relationLabels = {}, scopeOptions = [], value = null, error = "" } = {}) {
  const current = value || {};
  const facts = factOptions.map(option => `<option value="${escapeHtml(option.factId)}"${current.factId === option.factId ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("");
  return `<div class="collected-reconcile-panel" data-collected-reconcile-panel="${escapeHtml(assertionId)}">
    <p class="collected-composer-title">Rattacher à un fait</p>
    ${factOptions.length ? `
      <div class="collected-reconcile-grid">
        <div class="collected-field">
          <label class="field-label" for="reconcile-fact-${escapeHtml(assertionId)}">Fait compatible</label>
          <select class="field" id="reconcile-fact-${escapeHtml(assertionId)}" data-collected-reconcile-fact>
            <option value="">Choisir un fait…</option>${facts}
          </select>
        </div>
        <div class="collected-field">
          <label class="field-label" for="reconcile-relation-${escapeHtml(assertionId)}">Qualification</label>
          <select class="field" id="reconcile-relation-${escapeHtml(assertionId)}" data-collected-reconcile-relation>${optionList(Object.keys(relationLabels), current.relation || "mentions", relationLabels)}</select>
        </div>
        <div class="collected-field">
          <label class="field-label" for="reconcile-scope-${escapeHtml(assertionId)}">Portée du justificatif</label>
          <select class="field" id="reconcile-scope-${escapeHtml(assertionId)}" data-collected-reconcile-scope>
            <option value="">Portée : toute l’information</option>${optionList(scopeOptions, current.scope || "")}
          </select>
        </div>
      </div>
      ${error ? `<p class="field-error" role="alert">${escapeHtml(error)}</p>` : ""}
      <div class="collected-composer-actions">
        <button class="btn small" type="button" data-collected-reconcile-cancel>Annuler</button>
        <button class="btn small primary" type="button" data-collected-reconcile-validate="${escapeHtml(assertionId)}">Valider le rapprochement</button>
      </div>`
      : `<p class="card-meta">Aucun fait compatible avec la nature de cette information sur ses sujets.</p>
         <div class="collected-composer-actions">
           <button class="btn small" type="button" data-collected-reconcile-cancel>Fermer</button>
         </div>`}
  </div>`;
}
