import { requestWithDeadline } from '../sources/requestDeadline.js';

const pageVisible = () => globalThis.document?.visibilityState !== 'hidden';
const SETTLE_MS = 400;
const READ_TIMEOUT_MS = 15_000;
const CARD_WEATHER_FRESH_MS = 5 * 60_000;
const WEATHER_RETRY_MS = 60_000;
const REFRESH_MS = 11 * 60_000;
// The point-weather request sends coordinates to five decimal places.
export function weatherPoint(center) {
  return Number.isFinite(center?.lat) && Number.isFinite(center?.lon)
    ? `${Number(center.lat.toFixed(5))},${Number(center.lon.toFixed(5))}`
    : '';
}

function weatherAtRequestedPoint(brief, point) {
  const coords = brief?.coordinates;
  return (
    !coords ||
    weatherPoint({ lat: coords.latitude, lon: coords.longitude }) === point
  );
}

// Hosts may share weather across a cell, but its zone belongs to the observed point.
async function readPointWeather(read, point, signal) {
  const brief = await requestWithDeadline(read, {
    signal,
    timeoutMs: READ_TIMEOUT_MS,
  }).catch(() => null);
  const reading = Number.isFinite(brief?.weather?.temperatureC)
    ? brief.weather
    : null;
  const zone =
    reading && weatherAtRequestedPoint(brief, point)
      ? {
          point,
          timeZone: reading.timeZone,
          utcOffsetSeconds: reading.utcOffsetSeconds,
        }
      : null;
  return {
    reading,
    zone,
    freshnessAt: reading ? freshnessOf(reading, brief) : null,
  };
}

const pointMemos = new WeakMap();
const MISS = Object.freeze({ reading: null, zone: null, freshnessAt: null });
/**
 * Point weather shared by a card and the assistant: one read per point in
 * flight, its reading kept CARD_WEATHER_FRESH_MS, no new read for
 * WEATHER_RETRY_MS after a miss. Each reader passes its own signal; the read
 * is cancelled only once every reader has left (a hidden card, a withheld
 * position), and readPointWeather's deadline bounds it.
 */
export function sharedPointWeather(owner, point, read, signal) {
  if (signal?.aborted) return Promise.resolve(MISS);
  let memo = pointMemos.get(owner);
  if (!memo) pointMemos.set(owner, (memo = new Map()));
  const now = Date.now();
  const known = memo.get(point);
  if (known?.inFlight) return join(known, signal);
  if (known?.result && now - known.readAt < CARD_WEATHER_FRESH_MS)
    return Promise.resolve(known.result);
  if (known?.retryAt > now) return Promise.resolve(MISS);
  const controller = new AbortController();
  const entry = { users: 0, settled: false };
  entry.leave = () => {
    if (--entry.users > 0 || entry.settled) return;
    controller.abort();
    if (memo.get(point) === entry) memo.delete(point);
  };
  entry.inFlight = readPointWeather(read, point, controller.signal).then(
    (result) => {
      entry.settled = true;
      if (!controller.signal.aborted) {
        const at = Date.now();
        memo.set(
          point,
          result.reading
            ? { result, readAt: at }
            : { retryAt: at + WEATHER_RETRY_MS },
        );
      }
      return result;
    },
  );
  memo.delete(point);
  memo.set(point, entry);
  while (memo.size > 8) memo.delete(memo.keys().next().value);
  return join(entry, signal);
}

function join(entry, signal) {
  entry.users++;
  signal?.addEventListener('abort', entry.leave, { once: true });
  return entry.inFlight;
}

function freshnessOf(reading, brief) {
  const observed = Date.parse(reading.observedAt);
  if (Number.isFinite(observed)) return observed;
  const retrieved = Date.parse(brief.retrievedAt);
  return Number.isFinite(retrieved) ? retrieved : Date.now();
}

/** Own the Inspector observation and its scheduler for one Context bridge. */
export function createViewWeather({
  read,
  publish,
  readCurrentInput,
  setTimeout: scheduleTimeout = (...args) => globalThis.setTimeout(...args),
  clearTimeout: cancelTimeout = (...args) => globalThis.clearTimeout(...args),
}) {
  let point = '';
  let mountId = null;
  let deadline = null;

  let shown = false;
  let active = null;
  let stopped = false;
  let state = {
    reading: null,
    failed: false,
    retryAt: null,
    zone: null,
    freshnessAt: null,
    pending: false,
  };

  function setState(changes) {
    if (
      stopped ||
      Object.keys(changes).every((key) => changes[key] === state[key])
    )
      return;
    state = { ...state, ...changes };
    publish(state);
  }

  function retire() {
    if (!active) return;
    const request = active;
    active = null;
    if (request.timer !== null) cancelTimeout(request.timer);
    request.controller.abort();
    request.resolve?.(false);
  }

  function matches(input, target) {
    return (
      input.shown &&
      pageVisible() &&
      !input.moving &&
      input.mountId === target.mountId &&
      weatherPoint(input.center) === target.point
    );
  }

  function currentInputFor(request) {
    if (stopped || active !== request) return null;
    // Live inputs can change before the bridge's batched update.
    const input = readCurrentInput();
    if (matches(input, request)) return input;
    retire();
    setState({ pending: false });
    return null;
  }

  async function settle(request) {
    request.timer = null;
    const input = currentInputFor(request);
    if (!input) return;

    const { center } = input;
    const { signal } = request.controller;
    setState({ pending: true });
    if (active !== request) return;
    const { reading, zone, freshnessAt } = await readPointWeather(
      async (bounded) => {
        try {
          return await read(center.lat, center.lon, {
            signal: bounded,
            exactPoint: true,
          });
        } finally {
          // Sample the live camera before a queued update can move it back.
          currentInputFor(request);
        }
      },
      request.point,
      signal,
    );
    if (!currentInputFor(request)) return;
    active = null;
    deadline = Date.now() + (reading ? REFRESH_MS : WEATHER_RETRY_MS);
    setState({
      reading,
      failed: reading === null,
      retryAt: reading ? null : deadline,
      zone,
      freshnessAt,
      pending: false,
    });
    request.resolve?.(reading !== null);
  }

  function schedule(input) {
    if (
      stopped ||
      active ||
      !point ||
      mountId === null ||
      !shown ||
      !matches(input, { point, mountId }) ||
      deadline !== null
    )
      return;
    const request = {
      point,
      mountId,
      controller: new AbortController(),
      timer: null,
    };
    active = request;
    request.timer = scheduleTimeout(() => void settle(request), SETTLE_MS);
  }

  function update(input) {
    if (stopped) return;
    shown = input.shown;
    mountId = input.mountId;
    const nextPoint = weatherPoint(input.center);
    if (active && !matches(input, active)) retire();
    if (point !== nextPoint) {
      point = nextPoint;
      deadline = null;
      setState({
        reading: null,
        failed: false,
        retryAt: null,
        zone: null,
        freshnessAt: null,
        pending: false,
      });
    } else {
      setState({ pending: !!active && state.pending });
    }
    schedule(input);
  }

  function pulse() {
    if (stopped) return;
    const input = readCurrentInput();
    if (!input.shown || !pageVisible()) return;
    // Only a visible pulse makes a completed reading eligible for renewal.
    // Once due, work stays eligible if a move or hide cancels the request.
    if (deadline !== null && Date.now() >= deadline) deadline = null;
    schedule(input);
  }

  // Pulse an eligible retry and return false when none runs, or a promise
  // resolving once the active retry settles (bounded by readPointWeather's
  // deadline).
  function retry() {
    pulse();
    if (!active) return false;
    const request = active;
    request.completion ??= new Promise((resolve) => {
      request.resolve = resolve;
    });
    return request.completion;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    retire();
  }

  return { update, pulse, retry, stop };
}
