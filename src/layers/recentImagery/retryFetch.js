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
 * 500, 502, 503, 504) or the network failed, up to `maxAttempts` in all. It
 * waits as long as Retry-After asks, else 0.5 s, 1 s, … with ±25 % jitter so
 * many readers do not come back at once. Waits share `budgetMs`; a
 * Retry-After past what is left ends the retries. The last answer is returned
 * (or the last network error thrown) for the caller to report as before. An
 * abort is never retried.
 * @param {typeof fetch} fetchImpl
 * @param {{ maxAttempts?: number, budgetMs?: number, baseMs?: number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>, random?: () => number, now?: () => number }} [options]
 * @returns {typeof fetch}
 */
export function withRetry(
  fetchImpl,
  {
    maxAttempts = 3,
    budgetMs = 8000,
    baseMs = 500,
    sleep = abortableSleep,
    random = Math.random,
    now = Date.now,
  } = {},
) {
  return async (url, init) => {
    const signal = init?.signal;
    let started = null;
    for (let attempt = 1; ; attempt++) {
      let response;
      let failure;
      try {
        response = await fetchImpl(url, init);
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw error;
        failure = error;
      }
      const retryable = failure || RETRY_STATUSES.has(response.status);
      if (!retryable || attempt >= maxAttempts) {
        if (failure) throw failure;
        return response;
      }
      started ??= now();
      const left = budgetMs - (now() - started);
      const seconds = response
        ? parseRetryAfterSeconds(response.headers?.get?.('retry-after'), now())
        : null;
      const asked = seconds === null ? null : Math.max(0, seconds * 1000);
      const backoff = Math.round(
        baseMs * 2 ** (attempt - 1) * (0.75 + random() * 0.5),
      );
      const wait = asked ?? backoff;
      if (left <= 0 || wait > left) {
        if (failure) throw failure;
        return response;
      }
      await response?.body?.cancel?.().catch(() => {});
      await sleep(wait, signal);
      signal?.throwIfAborted();
    }
  };
}
