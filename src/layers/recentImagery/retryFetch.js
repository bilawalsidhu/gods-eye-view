import { parseRetryAfterSeconds } from '../../sources/retryAfter.js';

/** Answers a busy or overloaded host gives; worth one more try after a wait. */
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

/** Waits `ms`, ending early with the signal's AbortError. */
function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * `fetchImpl` that tries a request again when the host says it is busy (429,
 * 500, 502, 503, 504), up to `maxAttempts` in all, and once more after a
 * thrown error (a dropped connection may heal; a blocker or CORS refusal,
 * which throw the same TypeError, do not). It waits as long as a readable
 * Retry-After asks. Browsers hide that header on cross-origin answers unless
 * the host exposes it, and the imagery hosts do not, so a 429 otherwise waits
 * 2 s, then 4 s, and a 5xx 0.5 s, then 1 s, each ±25 % so many readers do not
 * come back at once. Retries stop once `budgetMs` has passed since the first
 * attempt; a wait past what is left ends them, and so does a wait that ran
 * over it (a tab the browser suspended). The last answer is returned (or the
 * error thrown) for the caller to report as before. A thrown error gets one
 * retry, whenever it comes. An abort is never
 * retried. `now` is the wall clock (Retry-After may be an HTTP date).
 * @param {typeof fetch} fetchImpl
 * @param {{ maxAttempts?: number, budgetMs?: number, baseMs?: number, throttleBaseMs?: number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>, random?: () => number, now?: () => number }} [options]
 * @returns {typeof fetch}
 */
export function withRetry(
  fetchImpl,
  {
    maxAttempts = 3,
    budgetMs = 8000,
    baseMs = 500,
    throttleBaseMs = 2000,
    sleep = abortableSleep,
    random = Math.random,
    now = Date.now,
  } = {},
) {
  return async (url, init) => {
    const signal = init?.signal;
    const started = now();
    let reconnected = false;
    for (let attempt = 1; ; attempt++) {
      let response;
      let failure;
      try {
        response = await fetchImpl(url, init);
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw error;
        failure = error;
      }
      const retryable = failure
        ? !reconnected
        : RETRY_STATUSES.has(response.status);
      if (!retryable || attempt >= maxAttempts) {
        if (failure) throw failure;
        return response;
      }
      const left = budgetMs - (now() - started);
      const seconds = response
        ? parseRetryAfterSeconds(response.headers?.get?.('retry-after'), now())
        : null;
      const asked = seconds === null ? null : Math.max(0, seconds * 1000);
      const base = response?.status === 429 ? throttleBaseMs : baseMs;
      const backoff = Math.round(
        base * 2 ** (attempt - 1) * (0.75 + random() * 0.5),
      );
      const wait = asked ?? backoff;
      if (left <= 0 || wait > left) {
        if (failure) throw failure;
        return response;
      }
      await sleep(wait, signal);
      signal?.throwIfAborted();
      if (now() - started > budgetMs) {
        if (failure) throw failure;
        return response;
      }
      if (failure) reconnected = true;
      // Not awaited: nothing may stand between the checks above and the next
      // attempt.
      response?.body?.cancel?.().catch(() => {});
    }
  };
}
