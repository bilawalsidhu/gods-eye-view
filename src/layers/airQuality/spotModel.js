import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { requestWithDeadline } from '../../sources/requestDeadline.js';
import { parseRetryAfterMs } from '../../sources/retryAfter.js';

const MAX_ANSWER_BYTES = 16 * 1024;
/** How long a cell's answer is used, and a failed ask waits before the next. */
const READY_MS = 5 * 60_000;
const FAILED_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;
/** Cells remembered at most, the oldest dropped first. */
const MAX_CELLS = 256;
/** What the route's reading carries, as numbers or null. */
const READING_KEYS = Object.freeze(['usAqi', 'pm25', 'pm10', 'o3', 'no2']);

const cellOf = (value) => (Math.round(value * 10) / 10).toFixed(1);

/** The route's reading checked: numbers or null, the time in ms; null when empty. */
function readModelReading(body) {
  const raw = body?.reading;
  if (!raw || typeof raw !== 'object') return null;
  const reading = Object.fromEntries(
    READING_KEYS.map((key) => [
      key,
      Number.isFinite(raw[key]) && raw[key] >= 0 ? raw[key] : null,
    ]),
  );
  if (READING_KEYS.every((key) => reading[key] === null)) return null;
  const observedMs = Date.parse(raw.validAt);
  return {
    ...reading,
    observedMs: Number.isFinite(observedMs) ? observedMs : null,
  };
}

/**
 * The CAMS model's current air quality at a spot, from the local server's
 * keyless `/api/air-quality/model` (Open-Meteo), for the layer's value where
 * no station is near. One answer per 0.1° cell is kept a few minutes, and a
 * cell has at most one ask in flight. `readAt` stays synchronous: it answers
 * `{status: 'pending'}` while the cell is asked (calling `onSettle` once
 * the answer lands), then `{status: 'ready', reading}` or `{status: 'failed'}`.
 * Same-origin, bounded and cancelled at its deadline.
 * @param {{fetchImpl?: typeof fetch, base?: string, timeoutMs?: number,
 *   now?: () => number}} [options]
 */
export function createAirQualitySpotModelSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  base = '/api/air-quality/model',
  timeoutMs = 15_000,
  now = () => Date.now(),
} = {}) {
  const cells = new Map();
  const ask = (latitude, longitude) =>
    requestWithDeadline(
      async (signal) => {
        const response = await fetchImpl(
          `${base}?${new URLSearchParams({ latitude, longitude })}`,
          { signal, redirect: 'error' },
        );
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          const waitMs = parseRetryAfterMs(
            response.headers?.get('retry-after'),
            now(),
          );
          const retryMs =
            waitMs > 0
              ? Math.min(MAX_RETRY_MS, Math.max(1000, waitMs))
              : FAILED_MS;
          throw Object.assign(
            new Error(`Air-quality model HTTP ${response.status}`),
            { status: response.status, retryMs },
          );
        }
        const reading = readModelReading(
          await readResponseJsonCapped(response, MAX_ANSWER_BYTES, signal),
        );
        if (!reading) throw new Error('Air-quality model answered no values');
        return reading;
      },
      { timeoutMs },
    );
  return {
    /**
     * @param {number} lat
     * @param {number} lon
     * @param {() => void} [onSettle] Called once when a pending ask lands.
     */
    readAt(lat, lon, onSettle) {
      const latitude = cellOf(lat);
      const longitude = cellOf(lon);
      const key = `${latitude},${longitude}`;
      let cell = cells.get(key);
      const expired =
        cell &&
        cell.status !== 'pending' &&
        now() - cell.at >
          (cell.status === 'ready' ? READY_MS : (cell.retryMs ?? FAILED_MS));
      if (!cell || expired) {
        cell = { status: 'pending', reading: null, at: now(), waiters: [] };
        const asked = cell;
        cells.delete(key);
        cells.set(key, asked);
        while (cells.size > MAX_CELLS) cells.delete(cells.keys().next().value);
        ask(latitude, longitude)
          .then(
            (reading) => {
              asked.status = 'ready';
              asked.reading = reading;
            },
            (error) => {
              asked.status = 'failed';
              asked.retryMs = error?.retryMs;
            },
          )
          .finally(() => {
            asked.at = now();
            for (const settle of asked.waiters.splice(0)) settle();
          });
      }
      if (cell.status === 'pending') {
        if (typeof onSettle === 'function' && !cell.waiters.includes(onSettle))
          cell.waiters.push(onSettle);
        return { status: 'pending' };
      }
      return cell.status === 'ready'
        ? { status: 'ready', reading: cell.reading }
        : { status: 'failed' };
    },
  };
}
