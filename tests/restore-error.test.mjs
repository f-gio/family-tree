import assert from "node:assert/strict";
import test from "node:test";
import {
  restoreErrorCategory, restoreErrorMessage, restorePreflightRecoveryPresentation
} from "../js/restore-error.js";

test("une erreur callable garde le code utile et affiche une référence UUID sans détail sensible", () => {
  const error = {
    code: "functions/failed-precondition",
    message: "documents/personne-secrete: checksum mismatch",
    details: {
      category: "integrity-invalid",
      referenceId: "84b4c366-7645-4391-bf77-21772cec120e",
      privatePath: "documents/personne-secrete"
    }
  };
  assert.equal(restoreErrorCategory(error), "integrity-invalid");
  const message = restoreErrorMessage(error);
  assert.match(message, /contrôles d’intégrité/i);
  assert.match(message, /84b4c366-7645-4391-bf77-21772cec120e/);
  assert.doesNotMatch(message, /personne-secrete|checksum mismatch/);
});

test("les erreurs inconnues sont compréhensibles, et les références non UUID ne sont jamais exposées", () => {
  assert.match(restoreErrorMessage({
    code: "functions/internal", message: "private backend detail", restoreReferenceId: "sensitive@example.test"
  }), /erreur technique/i);
  assert.doesNotMatch(restoreErrorMessage({
    code: "functions/internal", restoreReferenceId: "sensitive@example.test"
  }), /sensitive@example/);
  assert.equal(restoreErrorMessage({ code: "functions/failed-precondition", message: "détail métier privé" }),
    "Le serveur a refusé cette archive ou cette opération. Vérifiez le transfert avant de réessayer.");
});

test("la reprise n’est proposée que si l’inspection serveur confirme l’archive reçue", () => {
  const uploaded = restorePreflightRecoveryPresentation("uploaded");
  assert.equal(uploaded.primary, "Reprendre l’analyse");
  assert.match(uploaded.message, /serveur confirme que l’archive est reçue/i);
  const unavailable = restorePreflightRecoveryPresentation("unavailable");
  assert.equal(unavailable.primary, "Vérifier à nouveau");
  assert.match(unavailable.message, /état est conservé/i);
  for (const unknown of ["unknown", null, "incomplete", "invalid"]) {
    const presentation = restorePreflightRecoveryPresentation(unknown);
    assert.equal(presentation.primary, "Vérifier à nouveau");
    if (unknown !== "incomplete") assert.match(presentation.message, /Aucune reprise n’est annoncée/i);
  }
  assert.equal(restorePreflightRecoveryPresentation("incomplete").primary, "Vérifier à nouveau");
  assert.equal(restorePreflightRecoveryPresentation("temporary-unavailable").primary, "Vérifier à nouveau");
});
