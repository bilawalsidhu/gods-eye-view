import { msg, t, tn } from '../../i18n/index.js';
import { ACTIVATION_ENTER_ALTITUDE_M, STATUS_POLL_MS } from './policy.js';
import { GBFS_CITY_REGISTRY } from './registry.js';

export function createControls({ state: layerState, parts }) {
  const methods = {
    id: 'bikeshare',

    name: 'Bikeshare',

    icon: 'pedal_bike',

    source: 'GBFS',

    updateInterval: STATUS_POLL_MS,

    /**
     * Return a sampled array of detectable station objects for HUD overlay rendering.
     * @param {Object} [options] - Sampling options (maxCount, seed).
     * @returns {Array<{ position: {x: number, y: number, z: number}, id: string, type: string, skipLabel: boolean }>}
     */
    getDetectableObjects(options = {}) {
      return parts.queries.collectDetectableStations(options);
    },

    /** Coverage markers fly into a city. Only station dots open a station card. */
    recordIdForPick(pickId) {
      return layerState._stationRenderMap.has(pickId) ? pickId : null;
    },

    /**
     * Snapshot loaded bikeshare stations as plain JSON-safe records for the analyst
     * query engine. On demand only (once per spoken query); [] while the
     * layer is off.
     * @param {number} [maxCount=Infinity] Most records to return.
     * @returns {Array<Object>} {id, name, city, lat, lon, bikesAvailable, docksAvailable, capacity, renting, returning, installed}.
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!layerState._enabled) return [];
      const num = (v) => (Number.isFinite(v) ? v : null);
      const result = [];
      for (const [id, record] of layerState._stationRenderMap) {
        if (result.length >= maxCount) break;
        const info = layerState._stationInfoCache
          .get(record.cityId)
          ?.get(record.stationId);
        if (!Number.isFinite(info?.lat) || !Number.isFinite(info?.lon))
          continue;
        result.push({
          id,
          name:
            record.stationName || t('Station {id}', { id: record.stationId }),
          city: record.cityId || null,
          lat: info.lat,
          lon: info.lon,
          bikesAvailable: num(record.bikesAvailable),
          docksAvailable: num(record.docksAvailable),
          capacity: num(record.capacity),
          renting: record.isRenting !== false,
          returning: record.isReturning !== false,
          installed: record.isInstalled !== false,
        });
      }
      return result;
    },

    /**
     * Return current layer statistics for the UI status display.
     * @returns {{ count: number, lastUpdate: number|null, loading: boolean, loadingLabel?: string, error?: string, degraded?: boolean, stale?: boolean, status?: string, statusMessage?: string }}
     */
    getStats() {
      // A city in range without points is loading even before its fetch
      // starts: the row repaints on entry, ahead of beginLoading().
      const loading =
        layerState._loadingOps > 0 ||
        [...layerState._activeCityIds].some(
          (cityId) =>
            !layerState._cityRuntime.has(cityId) &&
            !layerState._failedCityIds.has(cityId),
        );
      const stats = {
        count: layerState._count,
        lastUpdate: layerState._lastUpdate,
        loading,
      };
      // No system in range: the camera is too high or no system is near. A
      // failed city also leaves range empty and reports its failure below.
      if (
        layerState._enabled &&
        !loading &&
        layerState._activeCityIds.size === 0 &&
        layerState._failedCityIds.size === 0
      ) {
        // English: the analyst's empty note and the row's prompt, both shown
        // through translateStatusMessage (ui/statusText.js).
        const note = layerState._altitudeGateEnabled
          ? `No bike share here yet · ${GBFS_CITY_REGISTRY.length} systems available`
          : `Fly below ${Math.round(ACTIVATION_ENTER_ALTITUDE_M / 1000).toLocaleString('en-US')} km to a covered city`;
        return { ...stats, status: 'zoom-in', statusMessage: note };
      }
      if (loading) {
        stats.loadingLabel =
          layerState._activeCityIds.size > 0
            ? tn(
                layerState._activeCityIds.size,
                'syncing {count} city feed...',
                'syncing {count} city feeds...',
              )
            : t('scanning nearby systems...');
      }
      // A failed city is only the layer's failure when it left nothing on the
      // map. While other cities still render, the partial failure reads
      // DEGRADED; when every in-range city failed and only previously drawn
      // points remain, they read STALE.
      if (layerState._failedCityIds.size > 0) {
        if (layerState._stationRenderMap.size === 0) {
          stats.error = msg('GBFS fetch error');
        } else {
          stats.degraded = true;
          const allFailed = Array.from(layerState._activeCityIds).every(
            (cityId) => layerState._failedCityIds.has(cityId),
          );
          if (allFailed) stats.stale = true;
        }
      }
      return stats;
    },
  };

  return { methods };
}
