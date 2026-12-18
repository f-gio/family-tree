import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyPreflightError, PREFLIGHT_MESSAGES, preflightCodeForFailure
} from "../src/restore-preflight-diagnostics.js";

test("les erreurs de préflight sont classées sans journaliser leur contenu", () => {
  assert.equal(classifyPreflightError({ code: "unavailable", message: "no instance" }), "temporary-unavailable");
  assert.equal(classifyPreflightError({ code: 404 }, "storage-object"), "transfer-incomplete");
  assert.equal(classifyPreflightError(new Error("Empreinte SHA-256 divergente pour documents/personne-secrete")), "integrity-invalid");
  assert.equal(classifyPreflightError(new Error("L’archive transférée diffère du fichier sélectionné.")), "integrity-invalid");
  assert.equal(classifyPreflightError(new Error("Manifeste V7 incompatible")), "archive-incompatible");
  assert.equal(classifyPreflightError({ code: "restore-plan-document-assets-conflict" }, "selective-plan"), "archive-incompatible");
  assert.equal(classifyPreflightError(new Error("Archive supérieure à la limite autorisée")), "limit-exceeded");
  assert.equal(classifyPreflightError(new Error("opaque backend error")), "unexpected");
  assert.doesNotMatch(Object.values(PREFLIGHT_MESSAGES).join(" "), /personne-secrete|documents\//);
});

test("les codes utiles sont conservés et les erreurs ordinaires restent distinguées", () => {
  assert.equal(preflightCodeForFailure("unexpected"), "internal");
  assert.equal(preflightCodeForFailure("temporary-unavailable"), "unavailable");
  assert.equal(preflightCodeForFailure("integrity-invalid"), "failed-precondition");
  assert.equal(preflightCodeForFailure("unexpected", "permission-denied"), "permission-denied");
  assert.equal(preflightCodeForFailure("integrity-invalid", "failed-precondition"), "failed-precondition");
});
