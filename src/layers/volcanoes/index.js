import * as Cesium from 'cesium';
import { msg } from '../../i18n/index.js';
import {
  VOLCANO_OVERLAY_SOURCE_ID,
  VOLCANO_OVERLAY_COHORT_LIMIT,
  VOLCANO_OVERLAY_COLLISION_CAPACITY,
  volcanoColor,
  volcanoPixelSize,
  volcanoConcern,
  createVolcanoOverlayEntry,
  selectVolcanoOverlayCohort,
  mapAnalystRecord,
} from './model.js';
export * from './model.js';
export { createUsgsVolcanoSource } from './source.js';

/** Own one volcano display and its refresh lifecycle. */
export function createVolcanoesLayer({ source, overlayHost } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Volcanoes require a snapshot source');
  if (!overlayHost) throw new TypeError('Volcanoes require an overlay host');
  let _viewer = null;
  let _request = null;
  let _dataSource = null;
  let _rows = [];
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  const layer = {
    id: 'volcanoes',
    name: 'Volcanoes (US)',
    icon: '🌋',
    source: 'USGS',
    // Notices change a few times a day at most.
    updateInterval: 10 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Volcano layer is already initialized');
      _viewer = viewer;
      _dataSource = new Cesium.CustomDataSource('volcanoes');
      _dataSource.show = false;
      viewer.dataSources.add(_dataSource);
      _rows = [];
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(VOLCANO_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_dataSource) _dataSource.show = true;
      overlayHost.setVisible(VOLCANO_OVERLAY_SOURCE_ID, true);
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_dataSource) _dataSource.show = false;
      overlayHost.clearSource(VOLCANO_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(VOLCANO_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_dataSource) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const rows = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;

        const nextEntities = [];
        const overlayEntries = [];
        for (const row of rows) {
          const position = Cesium.Cartesian3.fromDegrees(
            row.lon,
            row.lat,
            row.elevationM ?? 0,
          );
          const color = Cesium.Color.fromCssColorString(volcanoColor(row));
          nextEntities.push(
            new Cesium.Entity({
              id: `volcano:${row.stableId}`,
              name: row.name,
              position,
              point: {
                pixelSize: volcanoPixelSize(row),
                color: color.withAlpha(0.9),
                outlineColor: Cesium.Color.BLACK.withAlpha(0.7),
                outlineWidth: 1,
                // Summits sit on terrain the globe may not have loaded yet.
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }),
          );
          if (volcanoConcern(row) > 0)
            overlayEntries.push(createVolcanoOverlayEntry({ row, position }));
        }

        _dataSource.entities.removeAll();
        for (const entity of nextEntities) _dataSource.entities.add(entity);
        overlayHost.setEntries(
          VOLCANO_OVERLAY_SOURCE_ID,
          selectVolcanoOverlayCohort(overlayEntries),
          {
            cohortLimit: VOLCANO_OVERLAY_COHORT_LIMIT,
            collisionCapacity: VOLCANO_OVERLAY_COLLISION_CAPACITY,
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
        console.warn('[Data:Volcanoes] Fetch error:', e);
        _lastError = e?.message || msg('Volcano source unavailable');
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
      overlayHost.clearSource(VOLCANO_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(VOLCANO_OVERLAY_SOURCE_ID, false);
      if (_dataSource) {
        viewer.dataSources.remove(_dataSource, true);
        _dataSource = null;
      }
      _rows = [];
      _lastUpdate = null;
      _lastError = null;
    },

    /**
     * Snapshot the layer's volcano records for the analyst query engine.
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
        elevated: _rows.filter((row) => volcanoConcern(row) > 0).length,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
