/**
 * The bridge radar chart's tiles: OpenFreeMap water polygons and OpenSeaMap
 * sea-mark images around the ship, asked for on the bridge tick and held in
 * a small cache that the bridge empties when it closes.
 */
import { chartTiles } from '../cockpitChart.js';
import {
  createOpenFreeMapSource,
  decodeOpenFreeMapWater,
  registerOpenFreeMapProjection,
} from '../sources/openFreeMap.js';
import { OSM_OVERLAYS } from '../data/osmOverlays.js';
import { tileToBBox } from '../data/tomtomTiles.js';

/** The shared OpenFreeMap decode's view for the chart: water rings only. */
const WATER_PROJECTION = 'bridge-chart-water';

const tileKey = (kind, z, x, y) => `${kind}:${z}/${x}/${y}`;

/**
 * A tile cache for the chart.
 *
 * `want` asks for every tile the view needs that is neither held, nor in
 * flight, nor failed at this range; a failed tile is asked once more after
 * the range changes. A tile that lands is kept even when the view has moved
 * on, but `onChange` reports only tiles the last `want` needed. `clear`
 * cancels what is in flight and drops everything.
 * @param {{fetchWater: (z: number, x: number, y: number,
 *   signal: AbortSignal) => Promise<number[][]>,
 *   loadSeamark: (z: number, x: number, y: number,
 *   signal: AbortSignal) => Promise<object>, onChange?: () => void,
 *   maxTiles?: number}} options
 */
export function createChartTiles({
  fetchWater,
  loadSeamark,
  onChange = () => {},
  maxTiles = 64,
}) {
  /** Held tiles, oldest first. */
  const held = new Map();
  /** In-flight requests by key. */
  const flights = new Map();
  /** Tiles that failed at the current range. */
  let failed = new Set();
  /** Tiles the last `want` needed. */
  let wanted = new Set();
  let rangeNm = null;
  /** Bumped on each range change, so a failure is pinned to its range. */
  let rangeEpoch = 0;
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
    if (flights.has(key) || failed.has(key)) return;
    const controller = new AbortController();
    const ownGeneration = generation;
    const ownEpoch = rangeEpoch;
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
        held.set(key, value);
        evict();
        if (wanted.has(key)) onChange();
      },
      () => {
        if (ownGeneration !== generation) return;
        flights.delete(key);
        // Drawn as land meanwhile; asked again after a range change.
        if (ownEpoch === rangeEpoch) failed.add(key);
      },
    );
  }

  return {
    /**
     * Ask for the tiles a view needs.
     * @param {{latitude: number, longitude: number, rangeNm: number,
     *   seaMarks: boolean}} view
     * @returns {{water: Array<{z: number, x: number, y: number}>,
     *   seaMarks: Array<{z: number, x: number, y: number}>}} The tiles to
     *   draw for each.
     */
    want({ latitude, longitude, rangeNm: range, seaMarks }) {
      const tiles = chartTiles({ latitude, longitude, rangeNm: range });
      if (!tiles.length) return { water: [], seaMarks: [] };
      if (range !== rangeNm) {
        rangeNm = range;
        rangeEpoch += 1;
        failed = new Set();
      }
      wanted = new Set();
      for (const tile of tiles) request('water', fetchWater, tile);
      if (seaMarks)
        for (const tile of tiles) request('seamark', loadSeamark, tile);
      return { water: tiles, seaMarks: seaMarks ? tiles : [] };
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
      failed = new Set();
      wanted = new Set();
      rangeNm = null;
    },
  };
}

/**
 * The chart's network fetchers. Nothing is fetched until a tile is asked
 * for. Water comes through the OpenFreeMap source (its TileJSON resolved
 * once, its decoded tiles shared with traffic and installations); sea marks
 * from the Sea Marks overlay's own tile URL.
 * @param {{fetchImpl?: typeof fetch,
 *   decodeImage?: (blob: Blob) => Promise<object>}} [options]
 * @returns {{fetchWater: Function, loadSeamark: Function, clear: Function}}
 *   `clear` drops the water source's own decoded tiles.
 */
export function createChartTileSources({
  fetchImpl = (...args) => globalThis.fetch(...args),
  decodeImage = (blob) => globalThis.createImageBitmap(blob),
} = {}) {
  let water = null;
  const seaMarks = OSM_OVERLAYS.find((overlay) => overlay.id === 'sea-marks');
  return {
    async fetchWater(z, x, y, signal) {
      if (!water) {
        registerOpenFreeMapProjection(WATER_PROJECTION, decodeOpenFreeMapWater);
        water = createOpenFreeMapSource({
          projection: WATER_PROJECTION,
          fetchImpl,
        });
      }
      const { tiles } = await water.fetchBounds(tileToBBox(z, x, y), {
        zoom: z,
        tiles: [{ z, x, y }],
        signal,
      });
      return tiles[0] ?? [];
    },
    async loadSeamark(z, x, y, signal) {
      const url = seaMarks.urlTemplate
        .replace('{z}', z)
        .replace('{x}', x)
        .replace('{y}', y);
      const response = await fetchImpl(url, { signal });
      if (!response.ok)
        throw new Error(`Sea-mark tile unavailable (HTTP ${response.status})`);
      return decodeImage(await response.blob());
    },
    clear() {
      water?.clear();
    },
  };
}
