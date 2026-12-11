import { t } from '../i18n/index.js';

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
    if (
      'statusCode' in error &&
      'response' in error &&
      'responseHeaders' in error
    ) {
      const status = error.statusCode;
      const failed =
        Number.isInteger(status) && status > 0
          ? t('{source} HTTP {status}', { source: 'Cesium', status })
          : t('{source} network error', { source: 'Cesium' });
      // Bound the work before normalizing a reply on the render thread.
      const response = typeof error.response === 'string' ? error.response : '';
      const prefix = response.slice(0, 512);
      const body = prefix
        .replace(/[\uD800-\uDBFF]$/, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!body) return failed;
      const characters = Array.from(body);
      const preview =
        characters.length > 160 || response.length > prefix.length
          ? `${characters.slice(0, 159).join('')}…`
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

/** Keep stacks for exceptions without logging raw worker request objects. */
export function describeErrorForLog(error) {
  if (error instanceof Error) return error;
  if (
    typeof error?.name === 'string' &&
    typeof error?.message === 'string' &&
    typeof error?.stack === 'string'
  )
    return error.stack.slice(0, 4096);
  return describeError(error);
}
