import {
  ENRICH_DISPATCH_GAP_MS,
  ENRICH_MAX_INFLIGHT,
  ENRICH_RETRY_COOLDOWN_MS,
} from './policy.js';

/**
 * Whether a source failure is permanent: an unsupported lookup, or an HTTP
 * 4xx other than 401/403 (an authorization refusal that may clear), 408
 * (timeout) and 429 (rate limited). Anything else, including an error without a
 * status, is temporary.
 * @param {*} error The rejection, as `LiveSourceError` / `httpError` carry it.
 * @returns {boolean}
 */
function enrichFailureIsFinal(error) {
  if (error?.code === 'unsupported') return true;
  const status = Number(error?.status);
  return (
    Number.isInteger(status) &&
    status >= 400 &&
    status < 500 &&
    status !== 401 &&
    status !== 403 &&
    status !== 408 &&
    status !== 429
  );
}

/**
 * How long a temporarily failed lookup stays unasked. A rate-limit refusal
 * says itself when to ask again (`retryAfterMs`), so that wins; any other
 * temporary failure waits ENRICH_RETRY_COOLDOWN_MS.
 * @param {*} error The rejection, as `LiveSourceError` carries it.
 * @returns {number} Milliseconds.
 */
function enrichCooldownMs(error) {
  const hinted = Number(error?.retryAfterMs);
  return error?.code === 'limited' && Number.isFinite(hinted) && hinted > 0
    ? hinted
    : ENRICH_RETRY_COOLDOWN_MS;
}

/**
 * Each key is asked once per session; a temporary failure may be retried
 * after ENRICH_RETRY_COOLDOWN_MS, or after a rate-limit refusal's own
 * `retryAfterMs` (see enrichCooldownMs). Answers (found or not) and permanent
 * refusals are final. Fan-out is bounded by ENRICH_MAX_INFLIGHT and
 * ENRICH_DISPATCH_GAP_MS (policy.js); priority jobs go to the front, and a job
 * already waiting goes there when it is asked again with priority. A job's
 * `onData` gets a found answer; its optional `onMiss` is called instead when
 * the answer found nothing, or with the error when the lookup failed (finally
 * or for now).
 */
export function createEnrichmentQueue({
  source,
  signal,
  now = () => Date.now(),
}) {
  const seen = new Set();
  const retryAfter = new Map();
  const queue = [];
  let active = 0;
  let lastDispatchAt = -Infinity;
  let dripTimer = null;

  function held(key) {
    if (seen.has(key)) return true;
    const until = retryAfter.get(key);
    if (until === undefined) return false;
    if (now() < until) return true;
    retryAfter.delete(key);
    return false;
  }

  function enqueue(
    key,
    query,
    onData,
    priority = false,
    read = null,
    onMiss = null,
  ) {
    if (signal().aborted) return false;
    if (held(key)) {
      const waiting = priority ? queue.findIndex((job) => job.key === key) : -1;
      if (waiting > 0) queue.unshift(...queue.splice(waiting, 1));
      return false;
    }
    seen.add(key);
    const job = { key, query, onData, read, onMiss };
    if (priority) queue.unshift(job);
    else queue.push(job);
    drain();
    return true;
  }

  function drain() {
    if (signal().aborted) return;
    while (active < ENRICH_MAX_INFLIGHT && queue.length) {
      const wait = ENRICH_DISPATCH_GAP_MS - (now() - lastDispatchAt);
      if (wait > 0) {
        if (!dripTimer) {
          dripTimer = setTimeout(() => {
            dripTimer = null;
            drain();
          }, wait);
        }
        return;
      }
      lastDispatchAt = now();
      const job = queue.shift();
      active += 1;
      const jobSignal = signal();
      Promise.resolve()
        .then(() => {
          jobSignal.throwIfAborted();
          return source()?.getEnrichment?.(job.query, { signal: jobSignal });
        })
        .then(
          (answer) => {
            const data = job.read ? job.read(answer) : answer;
            if (jobSignal.aborted) return;
            if (data?.found) job.onData(data);
            else job.onMiss?.();
          },
          (error) => {
            if (jobSignal.aborted) return;
            if (!enrichFailureIsFinal(error)) {
              seen.delete(job.key);
              retryAfter.set(job.key, now() + enrichCooldownMs(error));
            }
            job.onMiss?.(error);
          },
        )
        .catch(() => {
          /* enrichment never surfaces errors */
        })
        .finally(() => {
          if (jobSignal.aborted) return;
          active -= 1;
          drain();
        });
    }
  }

  function reset() {
    queue.length = 0;
    seen.clear();
    retryAfter.clear();
    active = 0;
    lastDispatchAt = -Infinity;
    clearTimeout(dripTimer);
    dripTimer = null;
  }

  /** Let `key` be asked again, as if it never had been. */
  function forget(key) {
    seen.delete(key);
  }

  return { enqueue, held, forget, reset };
}
