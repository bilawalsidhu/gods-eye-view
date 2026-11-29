/**
 * The bridge radar chart's tiles: water polygons and sea-mark images around
 * the ship, asked for on the bridge tick and held in a small cache that the
 * bridge empties when it closes. The fetchers are the application's
 * (cockpitChartSources.js), so the Cockpit imports no tile source.
 */
import { chartTiles } from '../cockpitChart.js';

const tileKey = (kind, z, x, y) => `${kind}:${z}/${x}/${y}`;

/** A failed tile is asked again after this long, doubling each time. */
export const CHART_RETRY_MS = 15_000;
/** The longest wait before a failed tile is asked again. */
export const CHART_RETRY_MAX_MS = 240_000;

/**
 * A tile cache for the chart.
 *
 * `want` asks for every tile the view needs that is neither held, nor in
 * flight, nor waiting to be retried. A failed tile is asked again after
 * CHART_RETRY_MS, then twice as long after each further failure up to
 * CHART_RETRY_MAX_MS, or at once when the range changes. A tile that lands
 * is kept even when the view has moved on, but `onChange` reports only
 * tiles the last `want` needed. A water failure whose error says
 * `sourceDown` (the water source itself, not one tile, is unavailable)
 * marks the water as down until a water tile lands; `onChange` reports
 * both. `clear` cancels what is in flight and drops everything.
 * @param {{fetchWater: (z: number, x: number, y: number,
 *   signal: AbortSignal) => Promise<number[][]>,
 *   loadSeamark: (z: number, x: number, y: number,
 *   signal: AbortSignal) => Promise<object>, onChange?: () => void,
 *   maxTiles?: number, now?: () => number}} options `maxTiles` is at least
 *   twice MAX_CHART_TILES (src/cockpitChart.js), so the tiles of both kinds
 *   that a view wants always fit.
 */
export function createChartTiles({
  fetchWater,
  loadSeamark,
  onChange = () => {},
  maxTiles = 64,
  now = () => Date.now(),
}) {
  /** Held tiles, oldest first. */
  const held = new Map();
  /** In-flight requests by key. */
  const flights = new Map();
  /** Failed tiles by key: when to ask again, and the wait after that. */
  let failed = new Map();
  /** Tiles the last `want` needed. */
  let wanted = new Set();
  let rangeNm = null;
  /** Whether the water source itself failed, until a water tile lands. */
  let waterDown = false;
  /** Bumped by `clear`, so nothing in flight lands afterwards. */
  let generation = 0;

  const release = (value) => {
    if (typeof value?.close === 'function') value.close();
  };

  function evict() {
    for (const [key, value] of held) {
      if (held.size <= maxTiles) return;
      if (wanted.has(key)) continue;
      held.delete(key);
      release(value);
    }
  }

  function request(kind, load, { z, x, y }) {
    const key = tileKey(kind, z, x, y);
    wanted.add(key);
    if (held.has(key)) {
      // Refreshed as the newest.
      const value = held.get(key);
      held.delete(key);
      held.set(key, value);
      return;
    }
    if (flights.has(key)) return;
    const failure = failed.get(key);
    if (failure && now() < failure.retryAt) return;
    const controller = new AbortController();
    const ownGeneration = generation;
    flights.set(key, controller);
    let loading;
    try {
      loading = Promise.resolve(load(z, x, y, controller.signal));
    } catch (error) {
      loading = Promise.reject(error);
    }
    loading.then(
      (value) => {
        if (ownGeneration !== generation) {
          release(value);
          return;
        }
        flights.delete(key);
        failed.delete(key);
        held.set(key, value);
        evict();
        const recovered = kind === 'water' && waterDown;
        if (recovered) waterDown = false;
        if (recovered || wanted.has(key)) onChange();
      },
      (error) => {
        if (ownGeneration !== generation) return;
        flights.delete(key);
        // Not drawn meanwhile (neither land nor water); asked again later.
        const waitMs = failure
          ? Math.min(CHART_RETRY_MAX_MS, failure.waitMs * 2)
          : CHART_RETRY_MS;
        failed.set(key, { retryAt: now() + waitMs, waitMs });
        if (kind === 'water' && error?.sourceDown === true && !waterDown) {
          waterDown = true;
          onChange();
        }
      },
    );
  }

  return {
    /**
     * Ask for the tiles a view needs.
     * @param {{latitude: number, longitude: number, rangeNm: number,
     *   seaMarks: boolean}} view
     * @returns {{water: Array<{z: number, x: number, y: number}>,
     *   seaMarks: Array<{z: number, x: number, y: number}>,
     *   waterDown: boolean}} The tiles to draw for each, and whether the
     *   water source is down (then nothing is drawn as land or water).
     */
    want({ latitude, longitude, rangeNm: range, seaMarks }) {
      const tiles = chartTiles({ latitude, longitude, rangeNm: range });
      if (!tiles.length) return { water: [], seaMarks: [], waterDown };
      if (range !== rangeNm) {
        rangeNm = range;
        // A new range asks again at once; the waits keep their length.
        for (const failure of failed.values()) failure.retryAt = 0;
      }
      wanted = new Set();
      for (const tile of tiles) request('water', fetchWater, tile);
      if (seaMarks)
        for (const tile of tiles) request('seamark', loadSeamark, tile);
      return { water: tiles, seaMarks: seaMarks ? tiles : [], waterDown };
    },
    /** A held tile's water rings (flat tile fractions), or null. */
    water: (z, x, y) => held.get(tileKey('water', z, x, y)) ?? null,
    /** A held tile's sea-mark image, or null. */
    seamark: (z, x, y) => held.get(tileKey('seamark', z, x, y)) ?? null,
    /** Cancel what is in flight and drop every tile. */
    clear() {
      generation += 1;
      for (const controller of flights.values()) controller.abort();
      flights.clear();
      for (const value of held.values()) release(value);
      held.clear();
      failed = new Map();
      wanted = new Set();
      rangeNm = null;
      waterDown = false;
    },
  };
}
