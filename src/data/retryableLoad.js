

export const RETRY_COOLDOWN_MS = 5_000;

export const RETRY_COOLDOWN_MAX_MS = 300_000;

/**
 * Wrap a loader so its result is memoized but its failures are rate-limited.
 *
 * @template T
 * @param {() => (Promise<T>|T)} load - Runs at most once per successful load.
 * @param {Object} [options]
 * @param {number} [options.cooldownMs] - Backoff after the first failure.
 * @param {number} [options.maxCooldownMs] - Ceiling for the doubling backoff.
 * @param {() => number} [options.now] - Clock seam for tests.
 * @returns {() => Promise<T>} Memoized loader; retries once the cooldown elapses.
 */
export function createRetryableLoader(load, {
  cooldownMs = RETRY_COOLDOWN_MS,
  maxCooldownMs = RETRY_COOLDOWN_MAX_MS,
  now = () => Date.now(),
} = {}) {
  /** @type {Promise<T>|null} */
  let inflight = null;
  /** @type {*} Last rejection, replayed to callers inside the cooldown. */
  let failure = null;

  let hasFailure = false;
  let failedAt = 0;
  let consecutiveFailures = 0;

  return function loadOnce() {
    if (inflight) return inflight;
    if (hasFailure) {
      const wait = Math.min(cooldownMs * 2 ** (consecutiveFailures - 1), maxCooldownMs);

      if (now() - failedAt < wait) return Promise.reject(failure);
    }

    const attempt = (async () => load())();
    inflight = attempt;
    attempt.then(
      () => {

        if (inflight === attempt) {
          failure = null;
          hasFailure = false;
          consecutiveFailures = 0;
        }
      },
      (error) => {

        if (inflight === attempt) {
          inflight = null;
          failure = error;
          hasFailure = true;
          failedAt = now();
          consecutiveFailures += 1;
        }
      },
    );
    return attempt;
  };
}
