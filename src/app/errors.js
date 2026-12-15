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
    const requestDetail = requestErrorDescription(error);
    if (requestDetail) return requestDetail();
    try {
      const serialized = JSON.stringify(error);
      if (serialized && serialized !== '{}') return serialized;
    } catch {
      // ignore serialization error
    }
  }
  return String(error);
}

/**
 * A failed Cesium request (`RequestErrorEvent` or its classless worker copy,
 * both `{statusCode, response, responseHeaders}`) as a function giving its
 * detail in the current language. Returns null for anything else. Keeps
 * only the status and a bounded preview.
 */
export function requestErrorDescription(error) {
  if (
    !error ||
    typeof error !== 'object' ||
    !(
      'statusCode' in error &&
      'response' in error &&
      'responseHeaders' in error
    )
  )
    return null;
  const status = error.statusCode;
  // Bound the work before normalizing a reply on the render thread.
  const response = typeof error.response === 'string' ? error.response : '';
  const prefix = response.slice(0, 512);
  const body = prefix
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(body);
  const preview =
    body && (characters.length > 160 || response.length > prefix.length)
      ? `${characters.slice(0, 159).join('')}…`
      : body;
  return () => {
    const failed =
      Number.isInteger(status) && status > 0
        ? t('{source} HTTP {status}', { source: 'Cesium', status })
        : t('{source} network error', { source: 'Cesium' });
    return preview ? `${failed}: ${preview}` : failed;
  };
}

/** What to log for `error`: a failed request's bounded detail, anything else
 * unchanged. */
export function describeErrorForLog(error) {
  const detail = requestErrorDescription(error);
  return detail ? detail() : error;
}
