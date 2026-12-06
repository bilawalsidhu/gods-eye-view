/** Bounded per-key and aggregate request admission. */
const RATE_LIMITER_MAX_KEYS = 2000;

export function makeRateLimiter({
  windowMs,
  max,
  globalMax,
  maxKeys = RATE_LIMITER_MAX_KEYS,
  now = () => Date.now(),
}) {
  const hits = new Map(); // key -> number[] (timestamps within window)
  let globalTimes = []; // all hits in window, for the global backstop
  return function allow(key, { charge = true } = {}) {
    const at = now();
    if (globalMax) {
      globalTimes = globalTimes.filter((t) => at - t < windowMs);
      if (globalTimes.length >= globalMax) return false;
    }
    const recent = (hits.get(key) || []).filter((t) => at - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    if (!charge) return true;
    recent.push(at);
    hits.set(key, recent);
    if (globalMax) globalTimes.push(at);
    if (hits.size > 256) {
      for (const [k, v] of hits) {
        if (!v.length || at - v[v.length - 1] >= windowMs) hits.delete(k);
      }
    }
    // Hard key cap so a key-rotating caller can't grow the map without bound.
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
    return true;
  };
}
