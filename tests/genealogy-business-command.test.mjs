import test from "node:test";
import assert from "node:assert/strict";
import { createGenealogyBusinessCommand } from "../js/genealogy-business-command.js";

test("person.edit-session est autorisée par le client et transmet la requête", async () => {
  const calls = [];
  const command = createGenealogyBusinessCommand(async payload => {
    calls.push(payload);
    return { data: { ok: true } };
  }, () => "request-person-edit");

  assert.deepEqual(await command("person.edit-session", {
    personId: "personne-fictive",
    eventId: "evenement-fictif"
  }), { ok: true });
  assert.deepEqual(calls, [{
    name: "person.edit-session",
    requestId: "request-person-edit",
    payload: { personId: "personne-fictive", eventId: "evenement-fictif" }
  }]);
});

test("le client refuse toujours une commande inconnue", async () => {
  const command = createGenealogyBusinessCommand(async () => {
    throw new Error("L’appel ne doit pas être effectué.");
  }, () => "request-fictif");

  await assert.rejects(
    command("person.edit-session-inconnue", {}),
    /Commande métier non autorisée côté client/
  );
});
