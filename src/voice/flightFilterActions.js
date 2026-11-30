/**
 * `filter_flights`: which flights the Flights layer draws, by voice. It sets
 * the same layer state as the row's category chips (so the chips show what
 * voice chose), plus the layer's airline and type filter, through the layer
 * manager like a chip click. The answer counts the contacts the layer draws
 * afterwards; hidden contacts are not drawn, picked or counted anywhere.
 *
 * @module voice/flightFilterActions
 */

import { AIRCRAFT_CATEGORIES } from '../data/aircraftClass.js';
import { MAX_FLIGHT_FILTER_CODES } from '../layers/flights/categories.js';

const LAYER_ID = 'flights';
const ACTIONS = new Set(['set', 'clear', 'status']);
/** How long a widened filter may take to draw what it lets back in. */
export const REFILL_WAIT_MS = 8_000;

const CATEGORY_WORDS = Object.freeze({
  airliners: 'airliners',
  regional: 'regional aircraft',
  bizjets: 'business jets',
  light: 'light aircraft',
  helicopters: 'helicopters',
  ground: 'ground vehicles and stations',
  other: 'other aircraft',
});

function wordList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The filter the layer holds now, from its parameters. */
function filterOf(params) {
  const shown = AIRCRAFT_CATEGORIES.filter((key) => params?.[key] !== false);
  return {
    categories: shown,
    hiddenCategories: AIRCRAFT_CATEGORIES.filter((key) => !shown.includes(key)),
    airlines: Array.isArray(params?.airlines) ? [...params.airlines] : [],
    types: Array.isArray(params?.types) ? [...params.types] : [],
  };
}

function describe(filter) {
  const parts = [];
  if (filter.hiddenCategories.length)
    parts.push(
      `only ${wordList(filter.categories.map((key) => CATEGORY_WORDS[key]))}`,
    );
  if (filter.airlines.length)
    parts.push(`airline ${wordList(filter.airlines)}`);
  if (filter.types.length) parts.push(`type ${wordList(filter.types)}`);
  return parts.length ? parts.join(', ') : 'every flight';
}

const isFiltered = (filter) =>
  filter.hiddenCategories.length > 0 ||
  filter.airlines.length > 0 ||
  filter.types.length > 0;

/**
 * The Flights layer's active filter while it is on and filtered, as a result
 * reports it beside a count of aircraft: `{filter, note}`, the note a short
 * sentence ("Flights shows only helicopters, so other flights are not
 * counted."). Null when the
 * layer is off or shows every flight.
 * @param {object} dataManager
 * @returns {{filter: object, note: string} | null}
 */
export function activeFlightFilter(dataManager) {
  if (!dataManager?.isEnabled?.(LAYER_ID)) return null;
  const filter = filterOf(dataManager.getLayerParams?.(LAYER_ID));
  if (!isFiltered(filter)) return null;
  return {
    filter,
    note: `Flights shows ${describe(filter)}, so other flights are not counted.`,
  };
}

// Upper case and each code once, before any count.
const codeList = (value) =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.map((code) =>
            String(code ?? '')
              .trim()
              .toUpperCase(),
          ),
        ),
      ]
    : null;

/**
 * Resolves once `promise` settles, `ms` pass or `signal` aborts, whichever
 * is first; never rejects.
 * @param {unknown} promise
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function waitAtMost(promise, ms, signal) {
  return new Promise((resolve) => {
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener?.('abort', done, { once: true });
    Promise.resolve(promise).then(done, done);
  });
}

/**
 * Run one `filter_flights` request. The Flights layer must be on; the
 * caller turns it on first for `set`.
 * @param {object} dataManager The layer manager.
 * @param {{action: string, categories?: string[], airlines?: string[], types?: string[]}} args
 * @param {{signal?: AbortSignal, refillWaitMs?: number, origin?: string}} [options]
 *   `origin` is the layer-intent origin the change is made with (voice by
 *   default).
 */
export async function filterFlights(dataManager, args = {}, options = {}) {
  const action = String(args?.action || '').toLowerCase();
  const base = { action: 'filter_flights', filterAction: action };
  if (!ACTIONS.has(action))
    return {
      ...base,
      ok: false,
      code: 'BAD_VALUE',
      error: `Unknown filter action: ${action || 'missing'}.`,
    };
  const module = dataManager?.layers?.get?.(LAYER_ID)?.module;
  if (!module || !dataManager.isEnabled?.(LAYER_ID)) {
    const say = 'The Flights layer is off, so there are no flights to filter.';
    return { ...base, ok: false, code: 'LAYER_OFF', error: say, say };
  }
  const read = () => filterOf(dataManager.getLayerParams?.(LAYER_ID));
  const shownCount = () => {
    const count = module.getStats?.()?.count;
    return Number.isFinite(count) ? count : null;
  };
  const report = (filter, applied, prefix = '') => {
    const shown = shownCount();
    const counted =
      shown === null
        ? ''
        : ` ${shown} ${shown === 1 ? 'flight is' : 'flights are'} shown.`;
    return {
      ...base,
      ok: true,
      applied,
      filter,
      filtered: isFiltered(filter),
      shown,
      say: `${prefix}Flights show ${describe(filter)}.${counted}`,
    };
  };

  if (action === 'status') return report(read(), false);

  const params = {};
  if (action === 'clear') {
    for (const key of AIRCRAFT_CATEGORIES) params[key] = true;
    params.airlines = [];
    params.types = [];
  } else {
    // set names the whole filter: a part it leaves out is cleared (every
    // category shown, no airline, no type).
    for (const key of AIRCRAFT_CATEGORIES) params[key] = true;
    params.airlines = [];
    params.types = [];
    if (args.categories !== undefined) {
      const wanted = Array.isArray(args.categories) ? args.categories : null;
      if (
        !wanted?.length ||
        wanted.some((key) => !AIRCRAFT_CATEGORIES.includes(key))
      )
        return {
          ...base,
          ok: false,
          code: 'BAD_VALUE',
          error: `categories must name one or more of: ${AIRCRAFT_CATEGORIES.join(', ')}.`,
        };
      for (const key of AIRCRAFT_CATEGORIES) params[key] = wanted.includes(key);
    }
    for (const [key, pattern, words] of [
      ['airlines', /^[A-Z]{3}$/, 'three-letter ICAO airline designators (DAL)'],
      ['types', /^[A-Z0-9]{2,4}$/, 'ICAO aircraft type designators (A320)'],
    ]) {
      if (args[key] === undefined) continue;
      const codes = codeList(args[key]);
      if (
        !codes ||
        codes.some((code) => !pattern.test(code)) ||
        codes.length > MAX_FLIGHT_FILTER_CODES
      )
        return {
          ...base,
          ok: false,
          code: 'BAD_VALUE',
          error: `${key} must be at most ${MAX_FLIGHT_FILTER_CODES} ${words}.`,
        };
      params[key] = codes;
    }
    if (
      args.categories === undefined &&
      args.airlines === undefined &&
      args.types === undefined
    )
      return {
        ...base,
        ok: false,
        code: 'BAD_VALUE',
        error: 'Say which categories, airlines or types to show.',
      };
  }

  const before = read();
  const accepted = dataManager.setLayerParams(LAYER_ID, params, {
    origin: options.origin ?? 'voice',
  });
  if (!accepted) {
    const say = 'The Flights filter could not be changed.';
    return { ...base, ok: false, code: 'REJECTED', error: say, say };
  }
  const after = read();
  const applied = JSON.stringify(before) !== JSON.stringify(after);
  // What a widened filter lets back in arrives with the poll it brings
  // forward; count after it, or say the count is still filling.
  let prefix = '';
  if (applied && typeof module.flightFilterRefilled === 'function') {
    // undefined: still waiting when the wait ran out.
    let drew;
    await waitAtMost(
      module.flightFilterRefilled().then(
        (result) => {
          drew = result === true;
        },
        () => {
          drew = false;
        },
      ),
      options.refillWaitMs ?? REFILL_WAIT_MS,
      options.signal,
    );
    if (drew === undefined)
      prefix = 'More flights are still arriving, so the count may rise. ';
    else if (!drew)
      prefix =
        'The flights this lets back in have not loaded yet, so the count may rise. ';
  }
  if (!applied) prefix = 'That filter was already set. ';
  return report(after, applied, prefix);
}
