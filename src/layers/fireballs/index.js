import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { microDotSvg } from '../../data/geojsonPins.js';
import {
  FIREBALL_OVERLAY_SOURCE_ID,
  FIREBALL_OVERLAY_COHORT_LIMIT,
  FIREBALL_OVERLAY_COLLISION_CAPACITY,
  FIREBALL_MAX_AGE_MS,
  energyColor,
  energyCss,
  createFireballOverlayEntry,
  selectFireballOverlayCohort,
  mapAnalystRecord,
} from './model.js';
export * from './model.js';
export { createFireballSource } from './source.js';

// A portable package (no i18n): the error stays English data and the layer
// panel shows it translated.
const msg = (text) => text;

// Bolides span orders of magnitude in energy; a fixed minimum keeps a
// sub-kiloton event visible at globe scale while log-scaling still lets a
// Chelyabinsk-class event read as dramatically larger.
function markerRadiusMeters(impactKt) {
  const kt = Math.max(Number(impactKt) || 0, 0.001);
  return Math.min(Math.max(18000 * Math.log10(kt * 1000 + 10), 12000), 260000);
}

let instances = 0;

/** Own one fireball display and its refresh lifecycle. */
export function createFireballsLayer({ source, overlayHost } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Fireballs require a snapshot source');
  if (!overlayHost) throw new TypeError('Fireballs require an overlay host');
  let _viewer = null;
  let _request = null;
  let _discs = null;
  let _markers = null;
  let _rows = [];
  let _count = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _enabled = false;

  const layer = {
    id: 'fireballs',
    name: 'Fireballs (Recent)',
    icon: '☄️',
    source: 'NASA/JPL',
    updateInterval: 300000,

    init(viewer) {
      if (_viewer) throw new Error('Fireballs layer is already initialized');
      _viewer = viewer;
      const draw = drawOf(viewer);
      const idNum = ++instances;
      _discs = draw.shapes({ id: `fireballs:${idNum}`, show: false });
      _markers =
        draw.icons?.({
          id: `fireballs:${idNum}:markers`,
          show: false,
          horizonCull: true,
        }) ?? null;
      _rows = [];
      _count = 0;
      _lastUpdate = null;
      _lastError = null;
      _enabled = false;
      overlayHost.setVisible(FIREBALL_OVERLAY_SOURCE_ID, false);
      console.log('[Data:Fireballs] Initialized');
    },

    enable(viewer) {
      _enabled = true;
      // Static geometry, same as earthquakes — no per-frame animator to hold
      // the render loop open for.
      if (_discs) _discs.show = true;
      if (_markers) _markers.show = true;
      overlayHost.setVisible(FIREBALL_OVERLAY_SOURCE_ID, true);
    },

    disable(viewer) {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_discs) _discs.show = false;
      if (_markers) _markers.show = false;
      overlayHost.clearSource(FIREBALL_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(FIREBALL_OVERLAY_SOURCE_ID, false);
    },

    async update(viewer) {
      if (!_enabled || !_discs) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const rows = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;

        const cutoffMs = Date.now() - FIREBALL_MAX_AGE_MS;
        const discItems = [];
        const markerItems = [];
        const kept = [];
        const overlayEntries = [];

        for (const row of rows) {
          const { stableId, lat, lon, timeMs, impactEnergyKt } = row;
          if (timeMs != null && timeMs < cutoffMs) continue;
          kept.push(row);
          const radius = markerRadiusMeters(impactEnergyKt);
          const color = energyColor(impactEnergyKt);
          const accent = energyCss(impactEnergyKt);
          const isSignificant = (impactEnergyKt || 0) >= 1;
          const id = `fireball:${stableId}`;
          const position = fromDegrees(lon, lat, 0);
          discItems.push({
            id,
            geometry: {
              kind: 'ellipse',
              center: { lon, lat },
              semiMajor: radius,
              semiMinor: radius,
            },
            // Static axes, as the earthquake discs: geometry that never
            // moves is not re-tessellated. Clamped to the ground, so no
            // outline is drawn.
            fill: [color[0], color[1], color[2], isSignificant ? 0.4 : 0.3],
            height: 'clampGround',
            clampTo: 'both',
          });
          markerItems.push({
            id,
            pos: position,
            image: microDotSvg({ fill: accent }),
            size: isSignificant ? [16, 16] : [12, 12],
            scale: 1,
            color: [1, 1, 1, 1],
            anchor: 'center',
            disableDepthTest: Number.POSITIVE_INFINITY,
          });
          overlayEntries.push(
            createFireballOverlayEntry({
              id: String(stableId),
              position,
              impactKt: impactEnergyKt,
              accent,
            }),
          );
        }

        _discs.set(discItems);
        _markers?.set(markerItems);
        _rows = kept;
        const count = kept.length;
        if (_enabled) {
          overlayHost.setEntries(
            FIREBALL_OVERLAY_SOURCE_ID,
            selectFireballOverlayCohort(overlayEntries),
            {
              cohortLimit: FIREBALL_OVERLAY_COHORT_LIMIT,
              collisionCapacity: FIREBALL_OVERLAY_COLLISION_CAPACITY,
              moving: false,
            },
          );
        }

        _count = count;
        _lastUpdate = Date.now();
        _lastError = null;
        console.log(`[Data:Fireballs] Updated: ${_count} events`);
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:Fireballs] Fetch error:', e);
        _lastError = e?.message || msg('Fireball source unavailable');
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
      overlayHost.clearSource(FIREBALL_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(FIREBALL_OVERLAY_SOURCE_ID, false);
      _discs?.dispose();
      _discs = null;
      _markers?.dispose();
      _markers = null;
      _rows = [];
      _count = 0;
      _lastUpdate = null;
      _lastError = null;
    },

    /**
     * Snapshot the layer's in-memory fireball records as plain JSON-safe
     * objects for the analyst query engine. On-demand only, zero per-frame
     * cost. Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000]
     */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled || !_rows.length) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      const result = [];
      for (const row of _rows) {
        if (result.length >= limit) break;
        result.push(
          mapAnalystRecord(
            {
              id: `fireball:${row.stableId}`,
              impactKt: row.impactEnergyKt,
              energyE10J: row.energyE10J,
              altKm: row.altitudeKm,
              velKmS: row.velocityKmS,
              timeMs: row.timeMs,
              lat: row.lat,
              lon: row.lon,
            },
            result.length,
          ),
        );
      }
      return result;
    },

    getStats() {
      return {
        count: _count,
        lastUpdate: _lastUpdate,
        error: _lastError,
      };
    },
  };
  return layer;
}
