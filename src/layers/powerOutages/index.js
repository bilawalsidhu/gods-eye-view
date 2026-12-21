import { msg } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { cssColor, withAlpha } from '../../render/color.js';
import {
  OUTAGE_OVERLAY_SOURCE_ID,
  OUTAGE_OVERLAY_COHORT_LIMIT,
  OUTAGE_OVERLAY_COLLISION_CAPACITY,
  OUTAGE_LABEL_SEVERITY,
  outageColor,
  outagePixelSize,
  outageSeverity,
  createOutageOverlayEntry,
  selectOutageOverlayCohort,
  mapAnalystRecord,
} from './model.js';
export * from './model.js';
export { createOdinOutageSource } from './source.js';

/** Each layer's draw set has its own id, so several can share a renderer. */
let instances = 0;

/** Own one power outage display and its refresh lifecycle. */
export function createPowerOutagesLayer({ source, overlayHost } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Power outages require a snapshot source');
  if (!overlayHost)
    throw new TypeError('Power outages require an overlay host');
  let _viewer = null;
  let _request = null;
  let _points = null;
  let _rows = [];
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  const layer = {
    id: 'power-outages',
    name: 'Power Outages (US)',
    icon: '⚡',
    source: 'ORNL ODIN',
    // ODIN republishes roughly every 15 minutes.
    updateInterval: 5 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Power outage layer is already initialized');
      _viewer = viewer;
      _points = drawOf(viewer).points({
        id: `power-outages:${++instances}`,
        horizonCull: true,
        show: false,
      });
      _rows = [];
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(OUTAGE_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_points) _points.show = true;
      overlayHost.setVisible(OUTAGE_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_points) _points.show = false;
      overlayHost.clearSource(OUTAGE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(OUTAGE_OVERLAY_SOURCE_ID, false);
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
        for (const row of rows) {
          const position = fromDegrees(row.lon, row.lat);
          const color = cssColor(outageColor(row));
          nextItems.push({
            id: `power-outage:${row.stableId}`,
            pos: position,
            pixelSize: outagePixelSize(row),
            color: withAlpha(color, 0.9),
            outlineColor: [0, 0, 0, 0.7],
            outlineWidth: 1,
            // County centroids sit on terrain the globe may not have loaded yet.
            disableDepthTest: Infinity,
          });
          if (outageSeverity(row) >= OUTAGE_LABEL_SEVERITY)
            overlayEntries.push(createOutageOverlayEntry({ row, position }));
        }

        _points.set(nextItems);
        overlayHost.setEntries(
          OUTAGE_OVERLAY_SOURCE_ID,
          selectOutageOverlayCohort(overlayEntries),
          {
            cohortLimit: OUTAGE_OVERLAY_COHORT_LIMIT,
            collisionCapacity: OUTAGE_OVERLAY_COLLISION_CAPACITY,
            moving: false,
          },
        );

        _rows = rows;
        _lastUpdate = Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:PowerOutages] Fetch error:', e);
        _lastError = e?.message || msg('Power outage source unavailable');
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
      overlayHost.clearSource(OUTAGE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(OUTAGE_OVERLAY_SOURCE_ID, false);
      _points?.dispose();
      _points = null;
      _rows = [];
      _lastUpdate = null;
      _lastError = null;
    },

    /**
     * Snapshot the layer's county outage records for the analyst query engine.
     * Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000]
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      return _rows.slice(0, limit).map(mapAnalystRecord);
    },

    getStats() {
      return {
        count: _rows.length,
        customersOut: _rows.reduce((sum, row) => sum + row.customersOut, 0),
        large: _rows.filter(
          (row) => outageSeverity(row) >= OUTAGE_LABEL_SEVERITY,
        ).length,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
