import { createHash } from "node:crypto";
import { HttpsError } from "firebase-functions/v2/https";

const CHUNK_BYTES = 700 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const digest = value => createHash("sha256").update(value).digest("hex");
const invalid = message => { throw new HttpsError("invalid-argument", message); };
const precondition = message => { throw new HttpsError("failed-precondition", message); };

function exact(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) invalid("Paramètres de préparation invalides.");
}

function chunkId(documentId, version, index) {
  return `${documentId}_${version}_${String(index).padStart(4, "0")}`;
}

async function checkAuthority(tx, db, uid) {
  const [user, access, lock] = await Promise.all([
    tx.get(db.doc(`users/${uid}`)), tx.get(db.doc("settings/access")), tx.get(db.doc("settings/maintenance"))
  ]);
  if (!(user.exists && user.data().status === "approved")
    && !(access.exists && access.data().primaryAdminUid === uid)) {
    throw new HttpsError("permission-denied", "Un compte approuvé est requis.");
  }
  if (lock.exists) {
    const expires = lock.data().expiresAt;
    if (typeof expires?.toMillis !== "function" || expires.toMillis() > Date.now()) {
      throw new HttpsError("unavailable", "Préparation suspendue pendant la maintenance.");
    }
  }
}

function validateOwner(snapshot, uid) {
  if (!snapshot.exists || snapshot.data().ownerUid !== uid) {
    throw new HttpsError("permission-denied", "Préparation introuvable ou inaccessible.");
  }
  return snapshot.data();
}

export async function beginPersonFilePreparation({ db, uid, payload }) {
  exact(payload, ["documentId", "personId", "version", "size", "sha256", "fileName", "mimeType"]);
  const { documentId, personId, version, size, sha256, fileName, mimeType } = payload;
  if (![documentId, personId, version].every(validId) || !Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES
    || !/^[a-f0-9]{64}$/.test(sha256 || "") || typeof fileName !== "string" || !fileName.trim() || fileName.length > 255
    || typeof mimeType !== "string" || mimeType.length > 150
    || !(mimeType === "application/pdf" || mimeType.startsWith("image/"))) invalid("Fichier préparé invalide.");
  const manifestRef = db.doc(`personFilePreparations/${documentId}`);
  const documentRef = db.doc(`documents/${documentId}`);
  const personRef = db.doc(`people/${personId}`);
  const fingerprint = digest(JSON.stringify({ documentId, personId, version, size, sha256, fileName, mimeType }));
  return db.runTransaction(async tx => {
    await checkAuthority(tx, db, uid);
    const [manifest, document, person] = await Promise.all([
      tx.get(manifestRef), tx.get(documentRef), tx.get(personRef)
    ]);
    if (!person.exists) precondition("La personne n’existe plus.");
    if (manifest.exists) {
      const current = validateOwner(manifest, uid);
      if (current.fingerprint !== fingerprint || !["preparing", "sealed"].includes(current.state)) {
        precondition("La réservation existe avec d’autres paramètres ou n’est plus utilisable.");
      }
      return { documentId, version, chunkCount: current.chunkCount, state: current.state, idempotent: true };
    }
    if (document.exists) precondition("Un document existe déjà avec cet identifiant.");
    const chunkCount = Math.ceil(size / CHUNK_BYTES);
    tx.create(manifestRef, { documentId, personId, version, size, sha256, fileName, mimeType,
      ownerUid: uid, chunkCount, fingerprint, state: "preparing", createdAt: new Date(), updatedAt: new Date() });
    return { documentId, version, chunkCount, state: "preparing" };
  });
}

export async function writePersonFileChunk({ db, uid, payload }) {
  exact(payload, ["documentId", "version", "index", "base64"]);
  const { documentId, version, index, base64 } = payload;
  if (!validId(documentId) || !validId(version) || !Number.isInteger(index) || index < 0
    || typeof base64 !== "string" || base64.length > Math.ceil(CHUNK_BYTES / 3) * 4) invalid("Fragment invalide.");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.toString("base64") !== base64) invalid("Encodage de fragment invalide.");
  const manifestRef = db.doc(`personFilePreparations/${documentId}`);
  const chunkRef = db.doc(`documentChunks/${chunkId(documentId, version, index)}`);
  return db.runTransaction(async tx => {
    await checkAuthority(tx, db, uid);
    const [manifestSnap, chunkSnap] = await Promise.all([tx.get(manifestRef), tx.get(chunkRef)]);
    const manifest = validateOwner(manifestSnap, uid);
    if (manifest.version !== version || !["preparing", "sealed"].includes(manifest.state)
      || index >= manifest.chunkCount) precondition("La préparation ou le fragment ne correspond pas.");
    const expectedSize = Math.min(CHUNK_BYTES, manifest.size - index * CHUNK_BYTES);
    if (bytes.length !== expectedSize) invalid("Taille de fragment inattendue.");
    if (chunkSnap.exists) {
      const current = chunkSnap.data();
      const existing = current.data?.toUint8Array?.() || current.data;
      if (current.documentId !== documentId || current.version !== version || current.index !== index
        || !existing || !Buffer.from(existing).equals(bytes)) precondition("Un fragment différent existe déjà.");
      return { documentId, index, idempotent: true };
    }
    if (manifest.state !== "preparing") precondition("La préparation scellée ne peut plus être modifiée.");
    tx.create(chunkRef, { documentId, version, index, data: bytes, encoding: "bytes" });
    return { documentId, index };
  });
}

export async function sealPersonFilePreparation({ db, uid, payload }) {
  exact(payload, ["documentId", "version"]);
  const { documentId, version } = payload;
  if (!validId(documentId) || !validId(version)) invalid("Préparation invalide.");
  const manifestRef = db.doc(`personFilePreparations/${documentId}`);
  return db.runTransaction(async tx => {
    await checkAuthority(tx, db, uid);
    const manifestSnap = await tx.get(manifestRef);
    const manifest = validateOwner(manifestSnap, uid);
    if (manifest.version !== version || !["preparing", "sealed"].includes(manifest.state)) {
      precondition("La préparation ne peut pas être scellée.");
    }
    if (manifest.state === "sealed") return { documentId, version, state: "sealed", idempotent: true };
    const refs = Array.from({ length: manifest.chunkCount }, (_, index) =>
      db.doc(`documentChunks/${chunkId(documentId, version, index)}`));
    const snapshots = await Promise.all(refs.map(chunkRef => tx.get(chunkRef)));
    const hash = createHash("sha256");
    let size = 0;
    for (let index = 0; index < snapshots.length; index++) {
      if (!snapshots[index].exists) precondition("La préparation contient un fragment manquant.");
      const chunk = snapshots[index].data();
      const value = chunk.data?.toUint8Array?.() || chunk.data;
      if (chunk.documentId !== documentId || chunk.version !== version || chunk.index !== index || !value) {
        precondition("Un fragment ne correspond pas à la préparation.");
      }
      const bytes = Buffer.from(value);
      if (bytes.length !== Math.min(CHUNK_BYTES, manifest.size - index * CHUNK_BYTES)) {
        precondition("La taille d’un fragment est incorrecte.");
      }
      hash.update(bytes);
      size += bytes.length;
    }
    if (size !== manifest.size || hash.digest("hex") !== manifest.sha256) {
      precondition("L’intégrité du fichier préparé ne correspond pas à son empreinte.");
    }
    tx.update(manifestRef, { state: "sealed", sealedAt: new Date(), updatedAt: new Date() });
    return { documentId, version, state: "sealed" };
  });
}

export async function abandonPersonFilePreparation({ db, uid, payload }) {
  exact(payload, ["documentId", "version"]);
  const { documentId, version } = payload;
  if (!validId(documentId) || !validId(version)) invalid("Préparation invalide.");
  const manifestRef = db.doc(`personFilePreparations/${documentId}`);
  return db.runTransaction(async tx => {
    await checkAuthority(tx, db, uid);
    const snapshot = await tx.get(manifestRef);
    const manifest = validateOwner(snapshot, uid);
    if (manifest.version !== version) precondition("La version de préparation ne correspond pas.");
    if (manifest.state === "abandoned") return { documentId, state: "abandoned", idempotent: true };
    if (!["preparing", "sealed"].includes(manifest.state)) precondition("Cette préparation ne peut pas être abandonnée.");
    tx.update(manifestRef, { state: "abandoned", abandonedAt: new Date(), updatedAt: new Date() });
    return { documentId, state: "abandoned" };
  });
}
