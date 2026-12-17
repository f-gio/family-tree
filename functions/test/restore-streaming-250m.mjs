import { createRequire } from "node:module";
import { mkdtempSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
const { writeCapture, publishEncryptedTemp, verifyFile, recoverRecords } =
  require("../src/streaming-archive.cjs");
const root = "projects/demo-b3b-local/databases/(default)/documents";
const password = "secret-de-qualification-streaming-synthetique";
const documentCount = 320;
const bytesPerDocument = 640 * 1024;
const directory = mkdtempSync(join("C:/Users/François/AppData/Local/Temp/opencode", "r76-stream-250m-"));
const file = join(directory, "synthetic-250m.v96s");
const started = performance.now();
let peakSampledRss = process.memoryUsage().rss;
let recovered = 0;
const sample = () => { peakSampledRss = Math.max(peakSampledRss, process.memoryUsage().rss); };

try {
  const api = {
    collectionIds: async parent => parent === root ? { collectionIds: ["people"] } : { collectionIds: [] },
    documents: async (parent, id, token) => {
      sample();
      if (parent !== root || id !== "people") return { documents: [] };
      const index = token ? Number(token) : 0;
      if (index >= documentCount) return { documents: [] };
      const payload = Buffer.alloc(bytesPerDocument, index % 251).toString("base64");
      const document = {
        name: `${root}/people/synthetic-${String(index).padStart(4, "0")}`,
        createTime: "2026-01-01T00:00:00.123456Z",
        updateTime: "2026-01-01T00:00:00.123456Z",
        fields: {
          syntheticMarker: { stringValue: "R76-C2-streaming-capacity-only" },
          payload: { bytesValue: payload }
        }
      };
      return {
        documents: [document],
        ...(index + 1 < documentCount ? { nextPageToken: String(index + 1) } : {})
      };
    }
  };
  const capture = await writeCapture(api, root, file, password, { pageSize: 1 });
  publishEncryptedTemp(capture.temp, file);
  sample();
  const verified = verifyFile(file, password, { expectedProject: "demo-b3b-local", expectedRoot: root });
  for await (const record of recoverRecords(file, password, {
    expectedProject: "demo-b3b-local", expectedRoot: root
  })) {
    if (record.kind === "document") recovered++;
    sample();
  }
  const fileStat = await (await import("node:fs/promises")).stat(file);
  const disk = statfsSync(directory);
  const result = {
    kind: "synthetic-only",
    format: "V96STRM2",
    archiveBytes: fileStat.size,
    archiveMiB: Number((fileStat.size / 1024 / 1024).toFixed(2)),
    rawBytesPerRecord: bytesPerDocument,
    recordsExpected: documentCount,
    recordsRecovered: recovered,
    verifiedDocuments: verified.inventory.documentCount,
    sha256Present: /^[a-f0-9]{64}$/.test(capture.sha256),
    sampledPeakRssBytes: peakSampledRss,
    elapsedMs: Math.round(performance.now() - started),
    tempDiskUsedBytes: fileStat.size,
    tempDiskFreeBytesAfterWrite: disk.bavail * disk.bsize,
    cleanup: "pending"
  };
  if (fileStat.size < 250 * 1024 * 1024 || recovered !== documentCount
    || verified.inventory.documentCount !== documentCount) {
    throw new Error("Qualification Streaming v2 < 250 Mio ou vérification/récupération incomplète.");
  }
  rmSync(directory, { recursive: true, force: true });
  result.cleanup = "directory-removed";
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  rmSync(directory, { recursive: true, force: true });
  process.stderr.write(`Échec qualification synthétique Streaming v2: ${error.message}\n`);
  process.exitCode = 1;
}
