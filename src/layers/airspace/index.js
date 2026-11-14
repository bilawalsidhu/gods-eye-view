import * as Cesium from 'cesium';
import { msg } from '../../i18n/index.js';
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

/** Own one temporary-flight-restriction display and its refresh lifecycle. */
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
  let _dataSource = null;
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
      _dataSource = new Cesium.CustomDataSource('airspace');
      _dataSource.show = false;
      viewer.dataSources.add(_dataSource);
      _rows = [];
      _drawn = 0;
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_dataSource) _dataSource.show = true;
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_dataSource) _dataSource.show = false;
      overlayHost.clearSource(AIRSPACE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_dataSource) return false;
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

        const nextEntities = [];
        const overlayEntries = [];
        for (const [index, { row, status }] of shown.entries()) {
          const { floorM, ceilingM } = airspaceVolumeM(row, grounds[index]);
          const color = Cesium.Color.fromCssColorString(airspaceColor(row));
          const active = status === 'active';
          nextEntities.push(
            new Cesium.Entity({
              id: `airspace:${row.stableId}`,
              name: row.title,
              polygon: {
                hierarchy: new Cesium.PolygonHierarchy(
                  Cesium.Cartesian3.fromDegreesArray(row.ring.flat()),
                ),
                height: floorM,
                extrudedHeight: ceilingM,
                material: color.withAlpha(active ? 0.16 : 0.06),
                outline: true,
                outlineColor: color.withAlpha(active ? 0.85 : 0.4),
              },
            }),
          );
          overlayEntries.push(
            createAirspaceOverlayEntry({
              row,
              status,
              position: Cesium.Cartesian3.fromDegrees(
                row.lon,
                row.lat,
                ceilingM,
              ),
            }),
          );
        }

        _dataSource.entities.removeAll();
        for (const entity of nextEntities) _dataSource.entities.add(entity);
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
        _drawn = nextEntities.length;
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

    destroy(viewer = _viewer) {
      _request?.abort();
      _request = null;
      _viewer = null;
      _enabled = false;
      overlayHost.clearSource(AIRSPACE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(AIRSPACE_OVERLAY_SOURCE_ID, false);
      if (_dataSource) {
        viewer.dataSources.remove(_dataSource, true);
        _dataSource = null;
      }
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
