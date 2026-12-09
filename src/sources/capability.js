import { parseRetryAfterMs } from './retryAfter.js';

/** A permanent session capability miss; clients must not schedule background retries. */
export function isUnavailableCapability(value) {
  return (
    value?.code === 'OVERPASS_NOT_CONFIGURED' ||
    value?.unavailable === true ||
    value?.retryable === false
  );
}

/** Preserve the server's explicit capability and cooldown fields without upstream text. */
export function sourceResponseError(body, response, message) {
  const headerMs = parseRetryAfterMs(response?.headers?.get?.('retry-after'));
  const bodyMs = Number(body?.retryAfterMs);
  return Object.assign(new Error(message), {
    ...(Number.isFinite(response?.status) ? { status: response.status } : {}),
    code: body?.code,
    retryable: body?.retryable !== false,
    retryAfterMs: Math.max(
      Number.isFinite(bodyMs) && bodyMs > 0 ? bodyMs : 0,
      headerMs,
    ),
  });
}
