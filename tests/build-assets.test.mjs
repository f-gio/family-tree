import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectBuildAssets } from "../scripts/build-assets.mjs";

test("les builds partagent la fermeture des références et les ressources des bibliothèques", async () => {
  const root = await mkdtemp(join(tmpdir(), "build-assets-"));
  const put = async (name, value = "") => {
    const file = join(root, name);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, value);
  };
  await put("index.html", '<link href="./css/site.css"><script type="module" src="./js/app.js"></script>');
  await put("css/site.css", 'body{background:url("../icons/active.png")}');
  await put("js/app.js", 'import "./dynamic.js";');
  await put("js/dynamic.js", "");
  await put("icons/active.png", "utilisé");
  await put("icons/absent.png", "non référencé");
  for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    await put(`node_modules/pdfjs-dist/${dir}/asset`, dir);
  }
  const assets = await collectBuildAssets(root);
  assert.ok(assets.includes("icons/active.png"));
  assert.ok(assets.includes("js/dynamic.js"));
  assert.ok(assets.includes("vendor/pdfjs/cmaps/asset"));
  assert.ok(assets.includes("vendor/jszip/jszip.min.js"));
  assert.ok(assets.includes("vendor/zipjs/zip.min.js"));
  assert.ok(!assets.includes("icons/absent.png"));
});
