/**
 * Milliseconds a Retry-After header asks to wait (see parseRetryAfterSeconds);
 * 0 when absent, malformed or past.
 * @param {string|number|undefined|null} raw
 * @param {number} [nowMs] Wall-clock reference for the HTTP-date form.
 * @returns {number}
 */
export function parseRetryAfterMs(raw, nowMs = Date.now()) {
  const seconds = parseRetryAfterSeconds(raw == null ? '' : String(raw), nowMs);
  return seconds === null ? 0 : Math.max(0, seconds * 1000);
}

/**
 * Seconds a Retry-After header asks to wait — delay seconds, or an HTTP date
 * against `nowMs` (negative once past) — rounded up; null when absent or
 * malformed. A numeric-looking text is never read as a date.
 */
export function parseRetryAfterSeconds(value, nowMs) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    return Number.isFinite(seconds) ? Math.ceil(seconds) : null;
  }
  // HTTP dates include a named weekday or month.
  if (!/[a-z]/i.test(text)) return null;
  const deadline = Date.parse(text);
  return Number.isFinite(deadline) && Number.isFinite(nowMs)
    ? Math.ceil((deadline - nowMs) / 1000)
    : null;
}
