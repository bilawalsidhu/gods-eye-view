/**
 * Extract a human-readable error message from any thrown value.
 * Handles Error objects, strings, plain objects with message/error fields,
 * and failed Cesium requests.
 * @param {*} error — caught exception value
 * @returns {string} best-effort error description
 */
export function describeError(error) {
  if (!error) return 'Unknown initialization error';
  if (error instanceof Error) {
    if (error.message && error.message.trim()) return error.message.trim();
    return error.name || 'Initialization error';
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (typeof error === 'object') {
    const maybeMessage = String(error.message || error.error || '').trim();
    if (maybeMessage) return maybeMessage;
    // A failed Cesium request (`RequestErrorEvent`), or a copy of one a
    // worker posted back: no message, and a status only if a reply came.
    if ('statusCode' in error) {
      const status = error.statusCode;
      const failed =
        Number.isInteger(status) && status > 0
          ? `Request failed (HTTP ${status})`
          : 'Network request failed';
      // A reply's body often says why (a refused key, say): keep its start.
      const body =
        typeof error.response === 'string'
          ? error.response.replace(/\s+/g, ' ').trim()
          : '';
      if (!body) return failed;
      return `${failed}: ${body.length > 160 ? `${body.slice(0, 159)}…` : body}`;
    }
    try {
      const serialized = JSON.stringify(error);
      if (serialized && serialized !== '{}') return serialized;
    } catch {
      // ignore serialization error
    }
  }
  return String(error);
}
