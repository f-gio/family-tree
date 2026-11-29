import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "";
assert.equal(projectId, "demo-b3b-local", "M4 benchmark autorisé uniquement sur le projet fictif");
assert.match(firestoreHost, /^(127\.0\.0\.1|localhost):\d+$/, "M4 benchmark exige Firestore Emulator local");

const app = getApps()[0] || initializeApp({ projectId });
const db = getFirestore(app);
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const prefix = `b4-m4-${suffix}`;
const subjectPersonId = `${prefix}-subject`;
const rows = Array.from({ length: 200 }, (_, index) => ({
  id: `${prefix}-${String(index).padStart(3, "0")}`,
  documentId: `${prefix}-document`,
  subjectPersonIds: [subjectPersonId],
  kind: "free-text",
  literalValue: `affirmation de mesure ${index}`,
  createdAt: new Date()
}));

try {
  for (let start = 0; start < rows.length; start += 400) {
    const batch = db.batch();
    for (const row of rows.slice(start, start + 400)) batch.create(db.doc(`genealogyAssertions/${row.id}`), row);
    await batch.commit();
  }
  const results = [];
  for (const count of [1, 10, 50, 200]) {
    const started = performance.now();
    let cursor = null, read = 0;
    while (read < count) {
      const size = Math.min(100, count - read);
      let query = db.collection("genealogyAssertions")
        .where("subjectPersonIds", "array-contains", subjectPersonId)
        .limit(size);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();
      read += page.size;
      cursor = page.docs.at(-1);
      if (page.empty) break;
    }
    const durationMs = Number((performance.now() - started).toFixed(2));
    assert.equal(read, count, `index sujet retourne ${count} affirmations`);
    results.push({ affirmations: count, pages: Math.ceil(count / 100), durationMs });
  }
  console.log(JSON.stringify({ projectId, index: "subjectPersonIds array-contains", results }, null, 2));
} finally {
  for (let start = 0; start < rows.length; start += 400) {
    const batch = db.batch();
    for (const row of rows.slice(start, start + 400)) batch.delete(db.doc(`genealogyAssertions/${row.id}`));
    await batch.commit();
  }
}
