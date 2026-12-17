const RESTORE_CALL_LOCK_NAME = "la-nostra-storia:restoreHistoricalArchive";

let localQueue = Promise.resolve();

export async function withRestoreCallLock(callback, lockManager = globalThis.navigator?.locks) {
  if (typeof callback !== "function") throw new TypeError("Une action de restauration est requise.");
  if (lockManager && typeof lockManager.request === "function") {
    return lockManager.request(RESTORE_CALL_LOCK_NAME, { mode: "exclusive" }, callback);
  }

  let release;
  const previous = localQueue;
  localQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    return await callback();
  } finally {
    release();
  }
}
