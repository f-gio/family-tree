export const RESTORE_RECOVERY_DELAYS_MS = Object.freeze([5_000, 10_000, 20_000, 30_000, 30_000]);

const RETRYABLE_RECOVERY_CODES = new Set([
  "aborted", "deadline-exceeded", "internal", "resource-exhausted", "unavailable", "unknown"
]);

export function isRetryableRestoreRecoveryError(error) {
  const code = String(error?.code || "").replace(/^functions\//, "").toLowerCase();
  return !code || RETRYABLE_RECOVERY_CODES.has(code);
}

export async function retryRestoreRequest(
  request,
  { delays = RESTORE_RECOVERY_DELAYS_MS, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onRetry } = {}
) {
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return { result: await request(), attempts: attempt + 1 };
    } catch (error) {
      lastError = error;
      if (!isRetryableRestoreRecoveryError(error) || attempt === delays.length) {
        return { error, attempts: attempt + 1, temporary: isRetryableRestoreRecoveryError(error) };
      }
      onRetry?.(attempt + 1, delays[attempt]);
      await wait(delays[attempt]);
    }
  }
  return { error: lastError, attempts: delays.length + 1, temporary: true };
}

export function inspectRestoreTransferWithRetry(transferId, inspect, options) {
  return retryRestoreRequest(() => inspect(transferId), options);
}
