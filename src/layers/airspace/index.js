import { msg } from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { cssColor, withAlpha } from '../../render/color.js';
import {
  AIRSPACE_OVERLAY_SOURCE_ID,
  AIRSPACE_OVERLAY_COHORT_LIMIT,
  AIRSPACE_OVERLAY_COLLISION_CAPACITY,
  airspaceColor,
  airspaceDisplayStatus,
  airspaceVolumeM,
  createAirspaceOverlayEntry,
  selectAirspaceOverlayCohort,
  mapAnalystRecord,
  tfrStatus,
} from './model.js';
export * from './model.js';
export { createFaaAirspaceSource } from './source.js';

/** Each layer's draw set has its own id, so several can share a renderer. */
let instances = 0;

/**
 * Own one temporary-flight-restriction display and its refresh lifecycle.
 * Each restriction is an extruded polygon in one renderer draw set
 * (`drawOf(viewer)`), made at `init`.
 */
export function createAirspaceLayer({
  source,
  overlayHost,
  terrain,
  now = () => Date.now(),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Airspace requires a snapshot source');
  if (!overlayHost) throw new TypeError('Airspace requires an overlay host');
  let _viewer = null;
  let _request = null;
  let _shapes = null;
  let _rows = [];
  let _drawn = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  // Ground height under each restriction; sea level when terrain is unknown.
  async function groundHeights(rows, signal) {
    if (typeof terrain?.resolveEllipsoidalGround !== 'function' || !rows.length)
      return rows.map(() => 0);
    try {
      const results = await terrain.resolveEllipsoidalGround(
        rows.map(({ lat, lon }) => ({ lat, lon })),
        { signal },
      );
      return rows.map((_, index) =>
        Number.isFinite(results?.[index]?.ellipsoid)
          ? results[index].ellipsoid
          : 0,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      return rows.map(() => 0);
    }
  }

  const layer = {
    id: 'airspace',
    name: 'Airspace TFRs (US)',
    icon: '🚫',
    source: 'FAA',
    updateInterval: 5 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Airspace layer is already initialized');
      _viewer = viewer;
      _shapes = drawOf(viewer).shapes({
        id: `airspace:${++instances}`,
        show: false,
      });
      _rows = [];
      _drawn = 0;
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_shapes) _shapes.show = true;
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_shapes) _shapes.show = false;
      overlayHost.clearSource(AIRSPACE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_shapes) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const superseded = () =>
        request.signal.aborted || _request !== request || !_enabled;
      try {
        const rows = await source.getSnapshot({ signal: request.signal });
        if (superseded()) return false;
        const nowMs = now();
        const shown = rows
          .map((row) => ({ row, status: airspaceDisplayStatus(row, nowMs) }))
          .filter(({ status }) => status);
        const grounds = await groundHeights(
          shown.map(({ row }) => row),
          request.signal,
        );
        if (superseded()) return false;

        const nextItems = [];
        const overlayEntries = [];
        for (const [index, { row, status }] of shown.entries()) {
          const { floorM, ceilingM } = airspaceVolumeM(row, grounds[index]);
          const color = cssColor(airspaceColor(row));
          const active = status === 'active';
          // The ring at the floor, extruded to the ceiling (the renderer
          // reads a polygon's base height from its first position).
          nextItems.push({
            id: `airspace:${row.stableId}`,
            geometry: {
              kind: 'polygon',
              rings: [
                row.ring.map(([lon, lat]) => ({ lon, lat, height: floorM })),
              ],
            },
            height: 'absolute',
            extrudeHeight: ceilingM,
            fill: withAlpha(color, active ? 0.16 : 0.06),
            outline: withAlpha(color, active ? 0.85 : 0.4),
            outlineWidth: 1,
            meta: { layer: 'airspace', id: row.stableId },
          });
          overlayEntries.push(
            createAirspaceOverlayEntry({
              row,
              status,
              position: fromDegrees(row.lon, row.lat, ceilingM),
            }),
          );
        }

        _shapes.set(nextItems);
        overlayHost.setEntries(
          AIRSPACE_OVERLAY_SOURCE_ID,
          selectAirspaceOverlayCohort(overlayEntries),
          {
            cohortLimit: AIRSPACE_OVERLAY_COHORT_LIMIT,
            collisionCapacity: AIRSPACE_OVERLAY_COLLISION_CAPACITY,
            moving: false,
          },
        );

        _rows = rows;
        _drawn = nextItems.length;
        _lastUpdate = Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (superseded()) return false;
        console.warn('[Data:Airspace] Fetch error:', e);
        _lastError = e?.message || msg('Airspace source unavailable');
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
      overlayHost.clearSource(AIRSPACE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
      _shapes?.dispose();
      _shapes = null;
      _rows = [];
      _drawn = 0;
      _lastUpdate = null;
      _lastError = null;
    },

    /**
     * Restrictions in effect at this moment, with their outlines and limits,
     * for other layers to test positions against. [] while disabled.
     * @returns {Array<object>} Rows as returned by the airspace source.
     */
    getActiveRestrictions() {
      if (!_enabled) return [];
      const nowMs = now();
      return _rows.filter((row) => tfrStatus(row, nowMs) === 'active');
    },

    /**
     * Snapshot the layer's restriction records for the analyst query engine.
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
