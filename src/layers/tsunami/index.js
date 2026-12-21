import { msg } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { cssColor, withAlpha } from '../../render/color.js';
import {
  TSUNAMI_OVERLAY_SOURCE_ID,
  TSUNAMI_OVERLAY_COHORT_LIMIT,
  TSUNAMI_OVERLAY_COLLISION_CAPACITY,
  tsunamiColor,
  tsunamiPixelSize,
  tsunamiIsCurrent,
  createTsunamiOverlayEntry,
  mapAnalystRecord,
} from './model.js';
export * from './model.js';
export { createTsunamiSource } from './source.js';

/** Each layer's draw set has its own id, so several can share a renderer. */
let instances = 0;

/** Own one tsunami bulletin display and its refresh lifecycle. */
export function createTsunamiLayer({
  source,
  overlayHost,
  now = () => Date.now(),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Tsunami bulletins require a snapshot source');
  if (!overlayHost)
    throw new TypeError('Tsunami bulletins require an overlay host');
  let _viewer = null;
  let _request = null;
  let _points = null;
  let _rows = [];
  let _drawn = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  const layer = {
    id: 'tsunami',
    name: 'Tsunami Bulletins',
    icon: '🌊',
    source: 'NOAA',
    updateInterval: 2 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Tsunami layer is already initialized');
      _viewer = viewer;
      _points = drawOf(viewer).points({
        id: `tsunami:${++instances}`,
        horizonCull: true,
        show: false,
      });
      _rows = [];
      _drawn = 0;
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(TSUNAMI_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_points) _points.show = true;
      overlayHost.setVisible(TSUNAMI_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_points) _points.show = false;
      overlayHost.clearSource(TSUNAMI_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(TSUNAMI_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_points) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const rows = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;

        const nextItems = [];
        const overlayEntries = [];
        const nowMs = now();
        for (const row of rows) {
          // Kept for queries, but an old bulletin is not drawn as news.
          if (!tsunamiIsCurrent(row, nowMs)) continue;
          const position = fromDegrees(row.lon, row.lat);
          const color = cssColor(tsunamiColor(row));
          nextItems.push({
            id: `tsunami:${row.stableId}`,
            pos: position,
            pixelSize: tsunamiPixelSize(row),
            color: withAlpha(color, 0.9),
            outlineColor: [0, 0, 0, 0.7],
            outlineWidth: 1,
            // Marks sit on terrain the globe may not have loaded yet.
            disableDepthTest: Infinity,
          });
          overlayEntries.push(createTsunamiOverlayEntry({ row, position }));
        }

        _points.set(nextItems);
        overlayHost.setEntries(
          TSUNAMI_OVERLAY_SOURCE_ID,
          overlayEntries.slice(0, TSUNAMI_OVERLAY_COHORT_LIMIT),
          {
            cohortLimit: TSUNAMI_OVERLAY_COHORT_LIMIT,
            collisionCapacity: TSUNAMI_OVERLAY_COLLISION_CAPACITY,
            moving: false,
          },
        );

        _rows = rows;
        _drawn = nextItems.length;
        _lastUpdate = Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:Tsunami] Fetch error:', e);
        _lastError = e?.message || msg('Tsunami source unavailable');
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      _request?.abort();
      _request = null;
      _viewer = null;
      _enabled = false;
      overlayHost.clearSource(TSUNAMI_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(TSUNAMI_OVERLAY_SOURCE_ID, false);
      _points?.dispose();
      _points = null;
      _rows = [];
      _drawn = 0;
      _lastUpdate = null;
      _lastError = null;
    },

    /**
     * Snapshot the layer's bulletin records for the analyst query engine.
     * Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000]
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      const nowMs = now();
      return _rows
        .slice(0, limit)
        .map((row, index) => mapAnalystRecord(row, index, nowMs));
    },

    getStats() {
      return {
        count: _rows.length,
        drawn: _drawn,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
