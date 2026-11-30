import assert from "node:assert/strict";

const base = process.env.MAINTENANCE_HOSTING_EMULATOR_URL || "http://127.0.0.1:5000";
const routes = [
  "/",
  "/personnes/personne-fictive?view=person",
  "/js/app.js?v=50-rec29-stabilisation-20261129-1",
  "/js/firebase-environment.js?v=50-rec29-stabilisation-20261129-1"
];
const message = "L'environnement de recette est temporairement indisponible. Merci de réessayer ultérieurement.";

for (const route of routes) {
  const response = await fetch(new URL(route, base));
  assert.equal(response.status, 200, `route de maintenance accessible : ${route}`);
  assert.match(response.headers.get("content-type") || "", /text\/html/i);
  const html = await response.text();
  assert.ok(html.includes(message), `la route ne renvoie pas la page de maintenance : ${route}`);
  assert.equal(/<script\b/i.test(html), false, `aucun script sur la route : ${route}`);
}

const css = await fetch(new URL("/maintenance.css", base));
assert.equal(css.status, 200);
assert.match(css.headers.get("content-type") || "", /text\/css/i);
console.log("Emulator Hosting maintenance : réécritures SPA et anciennes URLs JS vérifiées; en-têtes déclarés contrôlés dans la configuration (non émis par cet émulateur).");
