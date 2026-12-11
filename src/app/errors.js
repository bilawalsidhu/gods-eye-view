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
      // Bound the work before normalizing a reply on the render thread.
      const response = typeof error.response === 'string' ? error.response : '';
      const prefix = response.slice(0, 512);
      const body = prefix.replace(/\s+/g, ' ').trim();
      if (!body) return failed;
      const preview =
        body.length > 160 || response.length > prefix.length
          ? `${body.slice(0, 159)}…`
          : body;
      return `${failed}: ${preview}`;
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
