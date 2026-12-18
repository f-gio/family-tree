import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { chromium, webkit } from "playwright";
import {
  AUTH_BOOTSTRAP_PATCH, blockedServiceFor, isAllowedRequest, ROOT, startStaticServer
} from "./helpers.mjs";

const viewports = [
  [320, 640], [375, 812], [390, 844], [768, 1024],
  [1024, 768], [1280, 900], [1920, 1080], [844, 390], [320, 480]
];
const browserTypes = { chromium, webkit };
const browserName = process.env.RESTORE_WIZARD_BROWSER || "chromium";
const captures = process.env.RESTORE_WIZARD_CAPTURE_DIR
  ? resolve(process.env.RESTORE_WIZARD_CAPTURE_DIR)
  : join(ROOT, "maintenance-recette", "r76-d", "captures");

test(`R76-D — rendu réel du dialogue, plan et captures responsive (${browserName})`, async t => {
  const browserType = browserTypes[browserName];
  assert.ok(browserType, `navigateur autorisé inconnu : ${browserName}`);
  const server = await startStaticServer();
  let browser;
  try {
    browser = await browserType.launch({ headless: true });
  } catch (error) {
    await t.skip(`Chromium indisponible : ${error.message}`);
    await server.close();
    return;
  }
  const context = await browser.newContext({ locale: "fr-FR", viewport: { width: 390, height: 844 } });
  await context.route("**/*", async route => {
    const url = route.request().url();
    if (isAllowedRequest(url, server.baseURL)) {
      if (new URL(url).pathname.endsWith("/js/app.js")) {
        const response = await route.fetch();
        const source = await response.text();
        const hooks = `
          const detectRestoreArchiveForTest = restoreWizardDetect;
          window.__restoreWizardHarness = {
            detectStreaming: async () => (await detectRestoreArchiveForTest(new File(["V96STRM2"], "synthetique.strm"))).format,
            backupMessage: size => backupCompletionMessage(size, true),
            showSyntheticData: (hasTranslation = true) => {
              genealogyRecords.transcriptionHeads = [{ id: "page-1", revisionId: "r2" }, { id: "page-2", data: { currentRevisionId: "r3" } }];
              genealogyRecords.transcriptionRevisions = [
                { id: "r1", data: { passages: [{ translationFr: "ancienne traduction" }] } },
                { id: "r2", data: { passages: [{ translationFr: "   " }] } },
                  { id: "r3", data: { data: { passages: [{ translationFr: hasTranslation ? "traduction courante" : "   " }, { translationFr: " " }] } } }
              ];
              genealogyCollectionsLoaded.add("transcriptionHeads");
              genealogyCollectionsLoaded.add("transcriptionRevisions");
              genealogyCollectionErrors.delete("transcriptionHeads");
              genealogyCollectionErrors.delete("transcriptionRevisions");
              requestHistoricalRestore = async () => ({ active: false });
              openDataManagement();
            },
            showDataWithMissingRevision: () => {
              genealogyRecords.transcriptionRevisions = genealogyRecords.transcriptionRevisions.filter(revision => revision.id !== "r3");
              openDataManagement();
            },
            detectInvalid: async bytes => {
              try {
                await detectRestoreArchiveForTest(new File([new Uint8Array(bytes)], "synthetique.zip"));
                return "accepté";
              } catch (error) {
                return error.message;
              }
            },
            showActiveStatus: async status => {
              requestHistoricalRestore = async payload => {
                if (payload.action === "active-release-status") return status;
                if (payload.action === "release-status") {
                  window.__activeStatusOperation = payload.operationId;
                  return { ...status, status: status.status || "verified", reasonCodes: [] };
                }
                throw new Error("Action synthétique inattendue.");
              };
              if (!document.getElementById("dataDialog").open) document.getElementById("dataDialog").showModal();
              await refreshActiveRestoreStatus();
            },
            choose: async format => {
              restoreWizardDetect = async () => ({ format, manifest: format === "V6-ZIP" ? { version: 6 } : null });
              await restoreWizardChoose(new File(["synthetic"], "archive-familiale-synthetique-exemple-long.v96s"));
            },
            showPlan: async mode => {
              const operationId = "00000000-0000-4000-8000-000000000001";
              const plan = {
                operationId, mode, format: "V6-ZIP", planSha256: "a".repeat(64),
                selectionRevision: 0, confirmationToken: "confirmation-initiale",
                counts: { create: 1 }, groupCount: 1, objectCount: 3, assetCount: 1,
                destinationMatchedCount: 1,
                phases: [{ name: "Personnes", count: 3 }],
                collectionScopes: { genealogyProposals: "authorUid=exemple" }, warnings: []
              };
              restoreWizardState.file = new File(["synthetic"], "archive-familiale-synthetique-exemple-long.zip");
              restoreWizardState.format = "V6-ZIP";
              restoreWizardState.mode = mode;
              restoreWizardState.operation = plan;
              window.__restorePlan = plan;
              requestHistoricalRestore = async payload => {
                if (payload.action === "get-selective-plan-page") return {
                  ...payload, nextOffset: null,
                  categories: { recoverable: 1, identical: 1, preservedDivergent: 1, blocked: 1, excluded: 1, totalAnalyzed: 5 },
                    items: [
                      { itemKey: "b".repeat(64), kind: "Personne", identity: "people/person-id-synthetique", category: "recoverable", reasonCode: "recoverable", reasonText: "Création compatible.", dependencyCount: 0, selectable: true, selected: true },
                      { itemKey: "c".repeat(64), kind: "Révision de source", identity: "sourceRevisions/revision-id-synthetique", category: "blocked", reasonCode: "external-document-history", reasonText: "Document cité dans une révision historique absent de l’archive; compatibilité non démontrable, élément bloqué.", dependencyCount: 1, selectable: false, selected: false }
                    ]
                };
                if (payload.action === "update-selective-selection") {
                  window.__restoreLastUpdate = payload;
                  plan.planSha256 = "c".repeat(64);
                  plan.selectionRevision = 1;
                  plan.confirmationToken = "confirmation-renouvelee";
                  return { ...plan };
                }
                return {};
              };
              if (mode === "selective") await restoreWizardShowSelectivePlan(plan);
              else restoreWizardShowFullPlan(plan);
            },
            showResult: () => {
              const operation = {
                destinationMatchedCount: 2,
                categories: { excluded: 1 },
                warnings: [{ message: "La sauvegarde a été réalisée à différents instants." }]
              };
              restoreWizardState.operation = operation;
              const summary = restoreWizardBuildResultSummary(
                { verifiedCount: 3, createdCount: 1, executedGroups: 2 }, operation, false
              );
              restoreWizardShowResult(summary.message, "success", summary.details);
            },
            showEligibleRelease: async () => {
              restoreWizardState.operation = { operationId: "operation-synthetique" };
              requestHistoricalRestore = async payload => {
                if (payload.action === "release-status") return { eligible: true, status: "verified", reasonCodes: [] };
                if (payload.action === "release-freeze") {
                  window.__releaseRequest = payload;
                  return { status: "released" };
                }
                throw new Error("Action synthétique inattendue.");
              };
              await restoreWizardCheckRelease();
            },
            showReleaseRefusal: async message => {
              restoreWizardState.operation = { operationId: "operation-synthetique" };
              restoreWizardState.releaseStatus = { eligible: true };
              restoreWizardRender({
                step: "resultat", title: "Statut de réactivation",
                subtitle: "Cette consultation ne libère pas le gel.",
                body: '<label class="restore-wizard-check"><input type="checkbox" id="restoreWizardReleaseConfirm" checked><span>Demander la réactivation synthétique</span></label>',
                primary: "Demander la réactivation"
              });
              requestHistoricalRestore = async payload => {
                if (payload.action !== "release-freeze") throw new Error("Action synthétique inattendue.");
                throw new Error(message);
              };
              await restoreWizardRelease();
            },
            state: () => ({ ...restoreWizardState })
          };
        `;
        return route.fulfill({ response, body: `${source}\n${AUTH_BOOTSTRAP_PATCH}\n${hooks}` });
      }
      return route.continue().catch(() => {});
    }
    if (blockedServiceFor(url)) return route.abort("blockedbyclient").catch(() => {});
    return route.abort("blockedbyclient").catch(() => {});
  });
  const page = await context.newPage();
  try {
    await page.goto(server.baseURL, { waitUntil: "load" });
    const closedWizard = page.locator("#restoreWizardDialog");
    await assert.equal(await closedWizard.evaluate(dialog => dialog.open), false);
    await assert.equal(await closedWizard.isVisible(), false, "la modale fermée reste invisible au démarrage");
    await page.reload({ waitUntil: "load" });
    await assert.equal(await closedWizard.evaluate(dialog => dialog.open), false);
    await assert.equal(await closedWizard.isVisible(), false, "la modale fermée reste invisible après actualisation");
    await page.evaluate(() => {
      document.getElementById("authScreen").hidden = true;
      document.getElementById("topbar").hidden = false;
      document.getElementById("appMain").hidden = false;
      window.__ignoreAuthBootstrap = true;
    });
    assert.equal(await page.evaluate(() => window.__restoreWizardHarness.detectStreaming()), "V96STRM2",
      "la détection Streaming v2 reste disponible en environnement local");
    const boundary = 250 * 1024 * 1024;
    assert.doesNotMatch(await page.evaluate(size => window.__restoreWizardHarness.backupMessage(size), boundary), /dépasse/);
    assert.match(await page.evaluate(size => window.__restoreWizardHarness.backupMessage(size), boundary + 1), /dépasse.*250 Mio.*conservez/i);
    assert.match(await page.evaluate(() => window.__restoreWizardHarness.detectInvalid([1, 2, 3])), /format.*reconnu/i);
    assert.match(await page.evaluate(() => window.__restoreWizardHarness.detectInvalid([80, 75, 3, 4, 0, 0, 0, 0])), /endommagée ou incomplète/i);
    await page.evaluate(() => window.__restoreWizardHarness.showSyntheticData());
    assert.equal(await page.locator("#dataTranscriptionCount").innerText(), "2",
      "les révisions ne sont pas comptées comme transcriptions supplémentaires");
    assert.equal(await page.locator("#dataTranslationCount").innerText(), "1",
      "une traduction par tête courante, sans historique ni passages multiples");
    assert.doesNotMatch(await page.locator("#dataDialog").innerText(), /Sauvegardez le contenu de La Nostra Storia/);
    assert.equal(await page.locator("#dataDialog .data-stat").count(), 4);
    assert.equal(await page.locator("#dataDialog .data-actions-grid .data-action").count(), 2);
    await page.locator("#dataDialog").evaluate(async dialog => {
      await Promise.all(dialog.getAnimations().map(animation => animation.finished.catch(() => {})));
    });
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      const layout = await page.locator("#dataDialog").evaluate(dialog => {
        const rect = dialog.getBoundingClientRect();
        const actions = [...dialog.querySelectorAll(".data-actions-grid .data-action")]
          .map(element => element.getBoundingClientRect().toJSON());
        return { rect: rect.toJSON(), actions, width: innerWidth, height: innerHeight };
      });
      assert.ok(layout.rect.width <= Math.min(960, layout.width) + 1);
      assert.ok(layout.rect.height <= layout.height + 1);
      assert.ok(layout.rect.left >= -1 && layout.rect.top >= -1
        && layout.rect.right <= layout.width + 1 && layout.rect.bottom <= layout.height + 1,
        `modale Données intégralement visible à ${width}×${height}: ${JSON.stringify(layout.rect)}`);
      if (width <= 760) {
        assert.ok(Math.abs(layout.rect.bottom - layout.height) <= 2,
          `feuille Données ancrée en bas à ${width}×${height}: ${JSON.stringify(layout.rect)}`);
      } else {
        const dataCenter = (layout.rect.left + layout.rect.right) / 2;
        assert.ok(Math.abs(dataCenter - layout.width / 2) <= 2, `modale Données centrée à ${width}×${height}`);
      }
      if (width <= 760) assert.ok(layout.actions[1].top >= layout.actions[0].bottom - 1);
      else assert.ok(Math.abs(layout.actions[1].top - layout.actions[0].top) < 2);
    }
    await page.evaluate(() => document.getElementById("dataDialog").close());
    await page.evaluate(() => window.__restoreWizardHarness.showSyntheticData(false));
    assert.equal(await page.locator("#dataTranslationCount").innerText(), "0",
      "zéro est affiché lorsque les révisions courantes sont disponibles sans traduction");
    await page.evaluate(() => document.getElementById("dataDialog").close());
    await page.evaluate(() => window.__restoreWizardHarness.showDataWithMissingRevision());
    assert.equal(await page.locator("#dataTranslationCount").innerText(), "Indisponible",
      "une révision courante manquante ne produit pas de faux total");
    assert.equal(await page.locator("#dataTranscriptionCount").innerText(), "2");
    await page.evaluate(() => document.getElementById("dataDialog").close());
    await page.evaluate(() => window.__restoreWizardHarness.showActiveStatus({ active: false }));
    assert.equal(await page.locator("#reopenActionSection").isVisible(), false, "aucune réouverture en fonctionnement normal");
    await page.evaluate(() => window.__restoreWizardHarness.showActiveStatus({
      active: true, eligible: true, operationId: "operation-active-synthetique"
    }));
    assert.equal(await page.locator("#reopenActionSection").isVisible(), true);
    await page.locator("#releaseFreezeBtn").click();
    assert.equal(await page.evaluate(() => window.__activeStatusOperation), "operation-active-synthetique",
      "l'opération est relue depuis le statut serveur avant confirmation");
    assert.equal(await page.getByRole("button", { name: "Réactiver les modifications" }).isDisabled(), true);
    await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
    await page.evaluate(() => window.__restoreWizardHarness.showActiveStatus({
      active: true, eligible: false, status: "interrupted", operationId: "operation-interrompue"
    }));
    assert.match(await page.locator("#reopenActionMessage").innerText(), /reprise avant toute réactivation/);
    await page.locator("#releaseFreezeBtn").click();
    assert.equal(await page.getByRole("button", { name: "Réactiver les modifications" }).count(), 0);
    await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
    await mkdir(captures, { recursive: true });
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.__restoreWizardHarness.choose("V96STRM2"));
      await page.evaluate(() => {
        const dialog = document.getElementById("restoreWizardDialog");
        dialog.getAnimations().forEach(animation => animation.finish());
      });
      const modes = page.getByRole("radio", { name: /Sélectif|Complet/ });
      assert.equal(await modes.count(), 2, "les modes sont exposés comme radios natifs");
      assert.match(await modes.nth(0).locator("..").innerText(), /Récupérez les éléments manquants de votre choix, sans modifier les données existantes\./);
      assert.match(await modes.nth(1).locator("..").innerText(), /Récupérez l'ensemble de la sauvegarde dans une destination vide ou strictement identique\./);
      await modes.nth(0).focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await modes.nth(1).isChecked(), true, "flèche clavier sélectionne l’autre mode");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await modes.nth(0).isChecked(), true, "la sélection revient sans lancer d’action");
      const radioLabel = await page.locator(".restore-wizard-mode").first().evaluate(element => {
        const style = getComputedStyle(element);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
      });
      assert.equal(radioLabel.outlineStyle, "solid", "le focus du radio est visible sur toute la tuile");
      assert.ok(parseFloat(radioLabel.outlineWidth) >= 2);
      const metrics = await page.evaluate(() => {
        const dialog = document.getElementById("restoreWizardDialog");
        const body = document.getElementById("restoreWizardBody");
        const file = body.querySelector(".restore-wizard-file");
          const controls = [...dialog.querySelectorAll("button:not([hidden])")];
          const targets = [...dialog.querySelectorAll(".restore-wizard-mode, .restore-wizard-check, .restore-plan-item")];
        return {
          viewport: { width: document.documentElement.clientWidth, height: innerHeight },
          scrollWidth: document.documentElement.scrollWidth,
          dialog: dialog.getBoundingClientRect().toJSON(),
          body: { overflowY: getComputedStyle(body).overflowY, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight },
          file: file?.getBoundingClientRect().toJSON(),
          secret: (() => {
            const field = body.querySelector(".restore-wizard-field .field");
            if (!field) return null;
            const rect = field.getBoundingClientRect();
            return { width: rect.width, height: rect.height, fontSize: parseFloat(getComputedStyle(field).fontSize) };
          })(),
          controls: controls.map(element => {
              const rect = element.getBoundingClientRect();
              return { tag: element.tagName, id: element.id, width: rect.width, height: rect.height, visible: rect.width > 0 && rect.height > 0 };
            }),
            actions: [...dialog.querySelectorAll(".restore-wizard-actions > .btn:not([hidden])")].map(element => {
              const rect = element.getBoundingClientRect();
              return { width: rect.width, height: rect.height };
            }),
            targets: targets.map(element => {
              const rect = element.getBoundingClientRect();
              return { className: element.className, width: rect.width, height: rect.height };
            })
        };
      });
      assert.equal(metrics.scrollWidth, metrics.viewport.width, `pas de débordement horizontal à ${width}×${height}`);
      assert.ok(metrics.dialog.width <= width, `dialogue contenu à ${width} px`);
      assert.ok(metrics.dialog.x >= -1 && metrics.dialog.y >= -1
        && metrics.dialog.right <= width + 1 && metrics.dialog.bottom <= height + 1,
        `dialogue intégralement visible à ${width}×${height}: ${JSON.stringify(metrics.dialog)}`);
      if (width <= 760) {
        assert.ok(Math.abs(metrics.dialog.bottom - height) <= 2,
          `feuille mobile ancrée en bas à ${width}×${height}: ${JSON.stringify(metrics.dialog)}`);
      } else {
        const wizardCenter = (metrics.dialog.x + metrics.dialog.right) / 2;
        assert.ok(Math.abs(wizardCenter - width / 2) <= 1, `dialogue centré horizontalement à ${width}×${height}`);
      }
      assert.ok(metrics.file.width <= metrics.dialog.width, `fichier contenu à ${width} px`);
      if (metrics.secret) {
        assert.ok(metrics.secret.width <= metrics.dialog.width, `champ secret contenu à ${width} px`);
        if (width <= 760) assert.ok(metrics.secret.fontSize >= 16, `champ mobile sans zoom iOS à ${width} px`);
      }
      if (width <= 760 && metrics.actions.length === 2) {
        assert.ok(Math.abs(metrics.actions[0].width - metrics.actions[1].width) <= 1,
          `les deux actions mobiles sont équilibrées à ${width} px`);
      }
      assert.equal(metrics.body.overflowY, "auto", "seul le corps du dialogue défile");
      for (const control of metrics.controls.filter(item => item.visible)) {
        if (width <= 760) assert.ok(control.width >= 44 && control.height >= 44, `cible tactile à ${width} px: ${JSON.stringify(control)}`);
      }
      if (width <= 760) {
        for (const target of metrics.targets) {
          assert.ok(target.width >= 44 && target.height >= 44, `label tactile à ${width} px: ${JSON.stringify(target)}`);
        }
      }
      await page.screenshot({ path: join(captures, `selection-${width}x${height}.png`), fullPage: false });
      await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__restoreWizardHarness.showPlan("selective"));
    const confirm = page.locator("#restoreWizardConfirmCheck");
      assert.equal(await page.locator(".restore-plan-item strong").first().innerText(), "Personne");
      assert.match(await page.locator(".restore-plan-item").nth(1).innerText(), /Document cité dans une révision historique absent de l’archive/);
      assert.doesNotMatch(await page.locator(".restore-plan-item").nth(1).innerText(), /documents\/document-id/);
      assert.equal(await page.locator(".restore-plan-item").nth(1).locator("[data-plan-item]").count(), 0,
        "un élément bloqué n'est pas sélectionnable");
      assert.match(await page.locator(".restore-plan-item-details summary").first().innerText(), /Détails techniques/);
     assert.doesNotMatch(await page.locator(".restore-plan-item").first().innerText(), /people\/person-id/);
    assert.equal(await confirm.isChecked(), false, "confirmation sélective non présélectionnée");
    assert.equal(await page.locator("#restoreWizardPrimaryBtn").isDisabled(), true);
    await page.waitForFunction(() =>
      getComputedStyle(document.getElementById("restoreWizardPrimaryBtn")).backgroundColor === "rgb(216, 223, 217)"
    );
    const disabledStyle = await page.locator("#restoreWizardPrimaryBtn").evaluate(element => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color, opacity: style.opacity };
    });
    assert.deepEqual(disabledStyle, {
      background: "rgb(216, 223, 217)", color: "rgb(104, 116, 111)", opacity: "1"
    }, "le principal désactivé respecte les couleurs DS-02");
    await page.screenshot({ path: join(captures, "plan-selectif-1280x900.png"), fullPage: false });
    await page.locator("[data-plan-item]").click();
    await page.waitForFunction(() => window.__restoreLastUpdate?.expectedPlanSha256 === "a".repeat(64));
    assert.equal(await page.locator("#restoreWizardConfirmCheck").isChecked(), false);
    assert.equal(await page.locator("#restoreWizardPrimaryBtn").isDisabled(), true,
      "toute modification invalide la confirmation précédente");
    await page.screenshot({ path: join(captures, "plan-selectif-modifie-1280x900.png"), fullPage: false });

    for (const [width, height] of [[320, 480], [375, 812], [390, 844], [768, 1024], [1024, 768], [1920, 1080], [844, 390]]) {
      await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.__restoreWizardHarness.showPlan("selective"));
      await page.evaluate(() => {
        const dialog = document.getElementById("restoreWizardDialog");
        dialog.getAnimations().forEach(animation => animation.finish());
      });
      const layout = await page.evaluate(() => {
        const dialog = document.getElementById("restoreWizardDialog");
        const head = dialog.querySelector(".restore-wizard-head");
        const body = dialog.querySelector(".restore-wizard-body");
        const foot = dialog.querySelector(".restore-wizard-foot");
        const box = element => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        const bodyBefore = box(body), headBefore = box(head), footBefore = box(foot);
        body.scrollTop = body.scrollHeight;
        const controls = [...dialog.querySelectorAll("button:not([hidden])")].map(element => {
          const rect = element.getBoundingClientRect();
          return { id: element.id, width: rect.width, height: rect.height };
        });
        const targets = [...dialog.querySelectorAll(".restore-wizard-mode, .restore-wizard-check, .restore-plan-item")].map(element => {
          const rect = element.getBoundingClientRect();
          return { className: element.className, width: rect.width, height: rect.height };
        });
        return {
          scrollWidth: document.documentElement.scrollWidth,
          viewportWidth: document.documentElement.clientWidth,
          dialog: box(dialog), body: bodyBefore, head: headBefore, foot: footBefore,
          afterHead: box(head), afterFoot: box(foot), controls, targets
        };
      });
      assert.equal(layout.scrollWidth, layout.viewportWidth, `plan sans débordement à ${width}×${height}`);
      assert.ok(layout.dialog.width <= width, `plan contenu à ${width} px`);
      assert.ok(layout.dialog.x >= -1 && layout.dialog.y >= -1
        && layout.dialog.right <= width + 1 && layout.dialog.bottom <= height + 1,
        `plan intégralement visible à ${width}×${height}: ${JSON.stringify(layout.dialog)}`);
      if (width <= 760) {
        assert.ok(Math.abs(layout.dialog.bottom - height) <= 2,
          `feuille de plan ancrée en bas à ${width}×${height}: ${JSON.stringify(layout.dialog)}`);
      } else {
        const planCenter = (layout.dialog.x + layout.dialog.right) / 2;
        assert.ok(Math.abs(planCenter - width / 2) <= 1, `plan centré horizontalement à ${width}×${height}`);
      }
      assert.equal(layout.head.y, layout.afterHead.y, "en-tête stable pendant le défilement du corps");
      assert.equal(layout.foot.y, layout.afterFoot.y, "pied stable pendant le défilement du corps");
      if (width <= 760) {
        for (const control of layout.controls) {
          assert.ok(control.width >= 44 && control.height >= 44, `cible de plan à ${width} px: ${JSON.stringify(control)}`);
        }
        for (const target of layout.targets) {
          assert.ok(target.width >= 44 && target.height >= 44, `label de plan à ${width} px: ${JSON.stringify(target)}`);
        }
      }
      if ([[320, 480], [390, 844], [768, 1024], [1920, 1080], [844, 390]].some(([w, h]) => w === width && h === height)) {
        await page.screenshot({ path: join(captures, `plan-selectif-${width}x${height}.png`), fullPage: false });
      }
    }

    await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
    await page.evaluate(() => {
      return window.__restoreWizardHarness.showPlan("full");
    });
     assert.equal(await page.locator("#restoreWizardConfirmCheck").isChecked(), false,
       "confirmation complète non présélectionnée");
     await page.screenshot({ path: join(captures, "plan-complet-1280x900.png"), fullPage: false });
     await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
     await page.setViewportSize({ width: 1280, height: 900 });
     await page.evaluate(() => window.__restoreWizardHarness.showResult());
     assert.equal(await page.getByRole("button", { name: "Annuler" }).count(), 0,
       "le résultat ne propose pas une annulation redondante après exécution");
     assert.equal(await page.getByRole("button", { name: "Fermer" }).count(), 1);
     assert.match(await page.locator(".restore-wizard-body").innerText(), /Éléments vérifiés/);
     assert.match(await page.locator(".restore-wizard-body").innerText(), /Versions déjà présentes/);
     assert.match(await page.locator(".restore-wizard-body").innerText(), /Éléments exclus/);
     assert.match(await page.locator(".restore-wizard-body").innerText(), /différents instants/);
     const resultBox = await page.locator("#restoreWizardDialog").evaluate(element => {
       const rect = element.getBoundingClientRect();
       return { height: rect.height, maxHeight: parseFloat(getComputedStyle(element).maxHeight) };
     });
      assert.ok(resultBox.height < resultBox.maxHeight,
         `le dialogue de résultat s’adapte à son contenu au lieu de garder une hauteur vide: ${JSON.stringify(resultBox)}`);
      await page.screenshot({ path: join(captures, "resultat-1280x900.png"), fullPage: false });
      await page.evaluate(() => document.getElementById("restoreWizardDialog").close());
      await page.setViewportSize({ width: 320, height: 480 });
      await page.evaluate(() => window.__restoreWizardHarness.showReleaseRefusal(
        "Le bail de restauration est actif ; la réactivation est refusée."
      ));
      const refusal = page.getByRole("alert");
      await refusal.waitFor({ state: "visible" });
      assert.match(await refusal.innerText(), /bail de restauration est actif/i,
        "le refus transactionnel prioritaire est exposé comme alerte lisible");
      assert.equal(await page.getByRole("button", { name: "Vérifier la réactivation" }).count(), 0,
        "un refus n’affiche pas l’action de succès");
      assert.equal(await page.getByRole("button", { name: "Demander la réactivation" }).count(), 0,
        "un refus ne laisse pas l’action d’exécution disponible");
      await page.screenshot({ path: join(captures, "refus-bail-320x480.png"), fullPage: false });
      await page.evaluate(() => window.__restoreWizardHarness.showEligibleRelease());
      const release = page.getByRole("button", { name: "Réactiver les modifications" });
      assert.equal(await release.isDisabled(), true, "la confirmation explicite est requise");
      await page.locator("#restoreWizardBody summary").click();
      await page.locator("#restoreWizardReleaseReason").fill("Motif synthétique");
      await page.locator("#restoreWizardReleaseConfirm").check();
      await release.click();
      assert.deepEqual(await page.evaluate(() => window.__releaseRequest), {
        action: "release-freeze", operationId: "operation-synthetique",
        confirmed: true, reason: "Motif synthétique"
      }, "l’opération et le motif sont transmis à la réévaluation serveur");
   } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
});
