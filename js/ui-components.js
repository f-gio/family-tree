const ICON_NAMES = new Set([
  "tree", "people", "document", "tasks", "link", "plus", "minus", "search", "filter",
  "list", "grid", "chevron-down", "close", "eye", "edit", "trash", "unlink",
  "arrow-right", "download", "upload", "user", "database", "shield", "logout",
  "check", "info", "error", "empty", "zoom-in", "zoom-out", "fit", "center", "file-pdf", "image", "transfer",
  "home", "procedures", "calendar"
]);

export function icon(name, className = "") {
  const safeName = ICON_NAMES.has(name) ? name : "info";
  const classes = ["ui-icon", className].filter(Boolean).join(" ");
  return `<svg class="${classes}" aria-hidden="true" focusable="false"><use href="#icon-${safeName}"></use></svg>`;
}

export function emptyState({ iconName = "empty", title, description = "", action = "" }) {
  return `<div class="empty-state" role="status">
    <span class="empty-state-icon" aria-hidden="true">${icon(iconName, "ui-icon-lg")}</span>
    <h3>${title}</h3>
    ${description ? `<p>${description}</p>` : ""}
    ${action ? `<div class="empty-state-action">${action}</div>` : ""}
  </div>`;
}

export function setButtonPending(button, pending, pendingLabel = "Enregistrement…") {
  if (!button) return;
  if (pending) {
    if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent.trim();
    if (typeof button.innerHTML === "string" && !button.dataset.idleContent) button.dataset.idleContent = button.innerHTML;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = pendingLabel;
    return;
  }
  button.disabled = false;
  button.removeAttribute("aria-busy");
  if (button.dataset.idleContent && typeof button.innerHTML === "string") button.innerHTML = button.dataset.idleContent;
  else if (button.dataset.idleLabel) button.textContent = button.dataset.idleLabel;
  delete button.dataset.idleLabel;
  delete button.dataset.idleContent;
}

export async function withButtonPending(button, action, pendingLabel = "Enregistrement…") {
  setButtonPending(button, true, pendingLabel);
  try { return await action(); }
  finally { setButtonPending(button, false); }
}

/* Helpers de présentation partagés (extraits de app.js en lot 7) :
   échappement HTML, initiales d'avatar et libellés de relation. */

export function esc(value = "") {
  const node = document.createElement("div");
  node.textContent = value;
  return node.innerHTML;
}

export function personInitials(item) {
  return `${item?.firstName?.[0] || ""}${item?.lastName?.[0] || ""}`.toUpperCase() || "?";
}

export function relationRole(item, kind) {
  if (kind === "parent") return item?.gender === "F" ? "Mère" : item?.gender === "M" ? "Père" : "Parent";
  if (kind === "child") return item?.gender === "F" ? "Fille" : item?.gender === "M" ? "Fils" : "Enfant";
  return "Partenaire";
}
