import { stableSampleHash } from '../../data/detectionCohort.js';
import { BIKESHARE_SELECTED_OVERLAY_SOURCE_ID } from './policy.js';

export function createQueries({ state: layerState }) {
  const detectResult = [];
  const detectPool = [];
  const detectRecords = [];
  /**
   * Build a compact HUD detection ID string for a station.
   * Truncates long names to 24 chars for readability.
   * @param {Object} record - Render record from _stationRenderMap.
   * @returns {string} Formatted label like "Station Name [5/20]".
   */

  function buildDetectionId(record) {
    // Render record stores the station name under `stationName` (see the render-map
    // shape), so `record.name` was always undefined → every label read "Dock N".
    const label = record.stationName || `Dock ${record.stationId}`;
    // Truncate long station names to keep HUD compact and readable
    return label.length > 18 ? label.slice(0, 17) + '…' : label;
  }

  function buildDetectionMetric(record) {
    const bikes = Number.isFinite(record.bikesAvailable)
      ? record.bikesAvailable
      : '?';
    const capacity = Number.isFinite(record.capacity) ? record.capacity : '?';
    return `${bikes}/${capacity}`;
  }

  /**
   * Collect a sampled subset of visible stations for HUD detection overlay rendering.
   * Uses a deterministic stride pattern controlled by options.seed and options.maxCount
   * to avoid overcrowding the HUD while still providing broad coverage.
   * @param {Object} [options]
   * @param {number} [options.maxCount] - Maximum number of detectable objects to return.
   * @param {number} [options.seed] - Seed for deterministic stride offset selection.
   * @returns {Array<{ position: {x: number, y: number, z: number}, id: string, type: string, skipLabel: boolean }>}
   */

  function collectDetectableStations(options = {}) {
    detectResult.length = 0;
    if (
      !layerState._enabled ||
      !layerState._stationSet ||
      !layerState._stationSet.show ||
      layerState._stationRenderMap.size === 0
    )
      return detectResult;

    // Gather all station records (the selected one too, though its own dot
    // is hidden under the highlight)
    detectRecords.length = 0;
    for (const record of layerState._stationRenderMap.values()) {
      if (!record.position) continue;
      detectRecords.push(record);
    }
    if (detectRecords.length === 0) return detectResult;

    // Stable hash-threshold sampling: a change in N only flips ids near the
    // threshold, avoiding index-shift churn. Selected stations are always kept.
    const total = detectRecords.length;
    const maxCount = Number.isFinite(options.maxCount)
      ? Math.max(1, Math.floor(options.maxCount))
      : total;
    const threshold =
      maxCount >= total
        ? 0x100000000
        : Math.floor((0x100000000 * maxCount) / total);

    const pushStation = (record, isSelected) => {
      const slot = detectResult.length;
      let entry = detectPool[slot];
      if (!entry) {
        entry = {
          position: null,
          sourceId: '',
          id: '',
          metric: '',
          type: 'BIKE',
          tier: 'fixture',
          skipLabel: false,
          cardSourceId: BIKESHARE_SELECTED_OVERLAY_SOURCE_ID,
          cardEntryId: '',
        };
        detectPool[slot] = entry;
      }
      entry.position = record.position;
      entry.sourceId = record.key;
      entry.id = buildDetectionId(record);
      entry.metric = buildDetectionMetric(record);
      entry.type = 'BIKE';
      entry.tier = 'fixture';
      entry.skipLabel = isSelected;
      entry.cardSourceId = BIKESHARE_SELECTED_OVERLAY_SOURCE_ID;
      entry.cardEntryId = String(record.key);
      detectResult.push(entry);
    };

    const selectedKey = layerState._selectedKey;
    if (selectedKey) {
      const selected = layerState._stationRenderMap.get(selectedKey);
      if (selected && selected.position) {
        pushStation(selected, true);
      }
    }
    for (let i = 0; i < total && detectResult.length < maxCount; i++) {
      const record = detectRecords[i];
      if (record.key === selectedKey) continue;
      if (
        threshold < 0x100000000 &&
        stableSampleHash('bikeshare', record.key) >= threshold
      )
        continue;
      pushStation(record, false);
    }

    return detectResult;
  }
  /**
   * Let go of what is kept for detection (the last list handed it, the
   * pooled objects it is made from and the stations gathered for it): off,
   * the layer is never asked.
   */
  function forgetDetection() {
    detectResult.length = 0;
    detectPool.length = 0;
    detectRecords.length = 0;
  }

  return { buildDetectionId, collectDetectableStations, forgetDetection };
}
