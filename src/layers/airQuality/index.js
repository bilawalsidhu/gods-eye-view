import * as Cesium from 'cesium';
import {
  AIR_QUALITY_LABEL_BAND,
  AIR_QUALITY_OVERLAY_COHORT_LIMIT,
  AIR_QUALITY_OVERLAY_COLLISION_CAPACITY,
  AIR_QUALITY_OVERLAY_SOURCE_ID,
  AQI_BANDS,
  airQualityColor,
  airQualityGrid,
  createAirQualityOverlayEntry,
  mapAnalystRecord,
} from './model.js';
export * from './model.js';
export { createOpenMeteoAirQualitySource } from './source.js';

/** Views spanning more than this are sampled on the worldwide lattice. */
const MAX_VIEW_SPAN_DEG = 150;
const MOVE_SETTLE_MS = 900;

/**
 * Own one modelled air quality display: a lattice of samples across whatever
 * part of the globe is in view, refreshed when the view settles.
 */
export function createAirQualityLayer({ source, overlayHost } = {}) {
  if (typeof source?.getPoints !== 'function')
    throw new TypeError('Air quality requires a point source');
  if (!overlayHost) throw new TypeError('Air quality requires an overlay host');
  let _viewer = null;
  let _request = null;
  let _dataSource = null;
  let _rows = [];
  let _stepDeg = null;
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;
  let _removeMoveListener = null;
  let _settleTimer = null;

  function viewRectangle() {
    const view = _viewer?.camera?.computeViewRectangle?.();
    if (!view) return null;
    const degrees = ['west', 'south', 'east', 'north'].map((side) =>
      Cesium.Math.toDegrees(view[side]),
    );
    // A view across the antimeridian, or most of a hemisphere, is too wide
    // for a regional lattice.
    return degrees[0] < degrees[2] &&
      degrees[2] - degrees[0] <= MAX_VIEW_SPAN_DEG
      ? degrees
      : null;
  }

  const layer = {
    id: 'air-quality',
    name: 'Air Quality',
    icon: '🌫️',
    source: 'Open-Meteo (CAMS model)',
    updateInterval: 10 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Air quality layer is already initialized');
      _viewer = viewer;
      _dataSource = new Cesium.CustomDataSource('air-quality');
      _dataSource.show = false;
      viewer.dataSources.add(_dataSource);
      _rows = [];
      _stepDeg = null;
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(AIR_QUALITY_OVERLAY_SOURCE_ID, false);
    },

    enable() {
      _enabled = true;
      if (_dataSource) _dataSource.show = true;
      overlayHost.setVisible(AIR_QUALITY_OVERLAY_SOURCE_ID, true);
      // Resample once the camera has stopped, not on every frame of a flight.
      _removeMoveListener ??=
        _viewer?.camera?.moveEnd?.addEventListener(() => {
          clearTimeout(_settleTimer);
          _settleTimer = setTimeout(() => layer.update(), MOVE_SETTLE_MS);
        }) ?? null;
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      clearTimeout(_settleTimer);
      _settleTimer = null;
      _removeMoveListener?.();
      _removeMoveListener = null;
      if (_dataSource) _dataSource.show = false;
      overlayHost.clearSource(AIR_QUALITY_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(AIR_QUALITY_OVERLAY_SOURCE_ID, false);
    },

    async update() {
      if (!_enabled || !_dataSource) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const { stepDeg, points } = airQualityGrid(viewRectangle());
        const rows = points.length
          ? await source.getPoints({ points, signal: request.signal })
          : [];
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;

        const nextEntities = [];
        const overlayEntries = [];
        for (const row of rows) {
          // Nothing modelled here; an empty marker would read as clean air.
          if (row.band < 0) continue;
          const position = Cesium.Cartesian3.fromDegrees(row.lon, row.lat);
          const color = Cesium.Color.fromCssColorString(airQualityColor(row));
          nextEntities.push(
            new Cesium.Entity({
              id: `air-quality:${row.stableId}`,
              name: `AQI ${Math.round(row.usAqi)}`,
              position,
              point: {
                pixelSize: 14 + row.band * 3,
                color: color.withAlpha(0.55),
                outlineColor: color.withAlpha(0.95),
                outlineWidth: 1,
                disableDepthTestDistance: Number.POSITIVE_INFINITY,
              },
            }),
          );
          if (row.band >= AIR_QUALITY_LABEL_BAND)
            overlayEntries.push(
              createAirQualityOverlayEntry({ row, position }),
            );
        }

        _dataSource.entities.removeAll();
        for (const entity of nextEntities) _dataSource.entities.add(entity);
        overlayHost.setEntries(
          AIR_QUALITY_OVERLAY_SOURCE_ID,
          overlayEntries
            .sort((a, b) => b.priority - a.priority)
            .slice(0, AIR_QUALITY_OVERLAY_COHORT_LIMIT),
          {
            cohortLimit: AIR_QUALITY_OVERLAY_COHORT_LIMIT,
            collisionCapacity: AIR_QUALITY_OVERLAY_COLLISION_CAPACITY,
            moving: false,
          },
        );

        _rows = rows;
        _stepDeg = stepDeg;
        _lastUpdate = Date.now();
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:AirQuality] Fetch error:', e);
        _lastError = e?.message || 'Air quality source unavailable';
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy(viewer = _viewer) {
      layer.disable();
      _viewer = null;
      if (_dataSource) {
        viewer.dataSources.remove(_dataSource, true);
        _dataSource = null;
      }
      _rows = [];
      _stepDeg = null;
      _lastUpdate = null;
      _lastError = null;
    },

    getRowControls() {
      return {
        legend: AQI_BANDS.map((band, index) => ({
          label: band.label,
          color: band.color,
          count: _rows.filter((row) => row.band === index).length,
        })),
        info: 'Modelled US AQI (CAMS via Open-Meteo), sampled on a grid across the view. Not sensor readings.',
      };
    },

    /**
     * Snapshot the layer's samples for the analyst query engine.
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
      const known = _rows.filter((row) => row.band >= 0);
      return {
        count: known.length,
        gridStepDeg: _stepDeg,
        worst: known.reduce((max, row) => Math.max(max, row.usAqi), 0),
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
