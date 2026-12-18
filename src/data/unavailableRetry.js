/**
 * Backoff for the unavailable-state retry: doubles from RETRY_MIN_MS to
 * RETRY_CEIL_MS.
 */
export function unavailableRetryDelayMs(prevDelayMs) {
  const RETRY_MIN_MS = 30000;
  const RETRY_CEIL_MS = 240000;
  if (!Number.isFinite(prevDelayMs) || prevDelayMs <= 0) return RETRY_MIN_MS;
  return Math.min(prevDelayMs * 2, RETRY_CEIL_MS);
}

/**
 * Fetches normally run on enable and moveEnd. While the layer is enabled and
 * unavailable, retry with that backoff. Success, a user-driven load, zoom-out
 * or disable cancels it.
 *
 * Reads and writes `state.enabled`, `state.loading`, `state.retryTimer`,
 * `state.retryDelayMs` and `state.retryAt`.
 * @param {object} state Layer state.
 * @param {() => void} load Starts the layer's load.
 */
export function createUnavailableRetry(state, load) {
  return {
    /**
     * @param {number} [retryAfterMs] Server-requested floor for the delay.
     * @param {{grow?: boolean}} [options] false: wait exactly retryAfterMs, keeping the backoff.
     */
    schedule(retryAfterMs = 0, { grow = true } = {}) {
      if (!state.enabled) return;
      clearTimeout(state.retryTimer);
      let delayMs = Math.max(0, retryAfterMs);
      if (grow) {
        state.retryDelayMs = Math.max(
          retryAfterMs,
          unavailableRetryDelayMs(state.retryDelayMs),
        );
        delayMs = state.retryDelayMs;
      }
      state.retryAt = Date.now() + delayMs;
      state.retryTimer = setTimeout(() => {
        state.retryTimer = null;
        state.retryAt = 0;
        if (state.enabled && !state.loading) load();
      }, delayMs);
    },
    clear({ resetBackoff = true } = {}) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
      state.retryAt = 0;
      if (resetBackoff) state.retryDelayMs = 0;
    },
  };
}
