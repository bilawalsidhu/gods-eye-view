import { t } from '../../i18n/index.js';
import { inputFor } from '../../input/dispatcher.js';
import { isUnderOtherCard } from '../../data/pickRegistry.js';
import {
  BIKESHARE_SELECTED_OVERLAY_SOURCE_ID,
  BIKESHARE_SELECTED_OVERLAY_SOURCE_OPTIONS,
  SELECTED_POINT_STYLE,
  COVERAGE_FLY_HEIGHT_M,
} from './policy.js';
import { GBFS_CITY_REGISTRY } from './registry.js';
import { COVERAGE_ID_PREFIX } from './rendering.js';
import { cameraOf } from '../../render/rendererOf.js';
import { createSelectedVehicleOverlayEntry } from '../../data/transitPolicy.js';

export function createSelection({ state: layerState, services, parts }) {
  const { setOverlayEntries, clearOverlaySource } = services.overlays;

  /**
   * Build a multi-line text label for the selected station popup.
   * Shows station name, availability counts, and any abnormal operational flags.
   * @param {Object} record - Render record from _stationRenderMap.
   * @returns {string} Newline-delimited source text for the selected host card.
   */

  function buildSelectionLabel(record) {
    const stationName = String(record?.stationName || '').trim();
    const stationLabel =
      stationName ||
      (record?.stationId
        ? t('Station {id}', { id: record.stationId })
        : t('Station'));
    const bikes = Number.isFinite(record?.bikesAvailable)
      ? record.bikesAvailable
      : '?';
    const docks = Number.isFinite(record?.docksAvailable)
      ? record.docksAvailable
      : '?';
    const capacity = Number.isFinite(record?.capacity) ? record.capacity : '?';

    const lines = [
      stationLabel,
      t('🚲 {bikes} avail · {docks} docks · {capacity} cap', {
        bikes,
        docks,
        capacity,
      }),
    ];

    // Append warnings for stations that are offline or partially non-operational
    const abnormal = [];
    if (record?.isInstalled === false) abnormal.push(t('⚠️ Not installed'));
    if (record?.isRenting === false) abnormal.push(t('⚠️ Not renting'));
    if (record?.isReturning === false) abnormal.push(t('⚠️ Not returning'));
    if (abnormal.length > 0) {
      lines.push(abnormal.join(' · '));
    }

    return lines.join('\n');
  }

  /**
   * Build the protected selected-station entry from source-owned copy.
   * @param {string} key Stable city/station composite key.
   * @param {Object} record Bikeshare render record.
   * @returns {Object|null}
   */

  function createBikeshareSelectedOverlayEntry(key, record) {
    if (!key || !record?.position) return null;
    const [title, ...details] = buildSelectionLabel(record).split('\n');
    return createSelectedVehicleOverlayEntry(
      key,
      record.position,
      { title, details },
      '#00ffff',
    );
  }

  /**
   * Clear the current station selection.
   * Shows the station's own dot again and removes the highlight.
   */

  function _clearSelection() {
    const key = layerState._selectedKey;
    layerState._selectedKey = null;
    const record = key ? layerState._stationRenderMap.get(key) : null;
    if (record?.position)
      layerState._stationSet?.upsert([parts.rendering.stationItem(record)]);
    if (layerState._selectedSet?.size()) layerState._selectedSet.clear();
    clearOverlaySource(BIKESHARE_SELECTED_OVERLAY_SOURCE_ID);
  }

  /**
   * Select a station by key: hides its own dot and draws a highlighted cyan
   * one in its place, plus a protected shared-host availability card.
   * @param {string} key - Composite "cityId:stationId" key.
   */

  function _selectStation(key) {
    _clearSelection();

    const record = layerState._stationRenderMap.get(key);
    if (!record || !record.position || !layerState._stationSet) return;

    layerState._selectedKey = key;
    // Hide the base dot so the highlight replaces it visually
    layerState._stationSet.upsert([parts.rendering.stationItem(record)]);
    layerState._selectedSet?.set([
      { id: 'selected', pos: record.position, ...SELECTED_POINT_STYLE },
    ]);
    const entry = createBikeshareSelectedOverlayEntry(key, record);
    if (entry) {
      setOverlayEntries(
        BIKESHARE_SELECTED_OVERLAY_SOURCE_ID,
        [entry],
        BIKESHARE_SELECTED_OVERLAY_SOURCE_OPTIONS,
      );
    }
  }

  /**
   * The covered city a marker id names, or null.
   * @param {unknown} id
   */
  function coverageCityOf(id) {
    if (typeof id !== 'string' || !id.startsWith(COVERAGE_ID_PREFIX))
      return null;
    const cityId = id.slice(COVERAGE_ID_PREFIX.length);
    return GBFS_CITY_REGISTRY.find((city) => city.id === cityId) ?? null;
  }

  /**
   * Straight down over a covered city, low enough for its stations, as the
   * shell's camera action when it gave one.
   * @param {{ centerLat: number, centerLon: number }} city
   */
  function flyIntoCity(city) {
    const viewer = layerState._viewer;
    if (!viewer) return;
    const fly = () =>
      cameraOf(viewer).flyTo(
        {
          lon: city.centerLon,
          lat: city.centerLat,
          height: COVERAGE_FLY_HEIGHT_M,
        },
        { orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } },
      );
    if (layerState._runNavigation) layerState._runNavigation(fly);
    else fly();
  }

  /**
   * Install a screen-space click handler for station selection/deselection.
   * Also registers a global keydown listener for Escape-to-deselect.
   * Idempotent — does nothing if a handler is already installed.
   * @param {object} viewer - The viewer the layer draws on.
   */
  function _installClickHandler(viewer) {
    if (layerState._clickSubscription) return;

    layerState._clickSubscription = inputFor(viewer).onClick((event) => {
      // Another layer's card or label painted on top takes the click: the item
      // under it does not act, and the click is not empty space either.
      if (isUnderOtherCard(event)) return;
      const hit = event.drawHit;

      if (hit) {
        // Clicking the selected highlight itself — ignore (don't deselect).
        if (hit.set === layerState._selectedSet?.id) return;

        // A covered city's marker: fly down into it.
        if (hit.set === layerState._coverageSet?.id) {
          const city = coverageCityOf(hit.id);
          if (city) {
            flyIntoCity(city);
            return;
          }
        }

        // A station dot of this layer's own set
        if (
          hit.set === layerState._stationSet?.id &&
          layerState._stationRenderMap.has(hit.id)
        ) {
          _selectStation(hit.id);
          return;
        }
      }

      // Clicked anything else — deselect.
      if (layerState._selectedKey) _clearSelection();
    });

    document.addEventListener('keydown', _onKeyDown);
  }

  /**
   * Global keydown handler — deselects the current station on Escape.
   * @param {KeyboardEvent} e - Keyboard event.
   */

  function _onKeyDown(e) {
    if (e.key === 'Escape' && layerState._selectedKey) {
      _clearSelection();
    }
  }
  /**
   * Select a station picked elsewhere (a Context row or card), as a click on
   * it would: its highlight and its card on the map.
   * @param {string} id The station's key, or its station id.
   * @returns {boolean} Whether the station is loaded and now selected.
   */
  function selectById(id) {
    if (id == null) return false;
    let key = layerState._stationRenderMap.has(id) ? id : null;
    if (!key)
      for (const [candidate, record] of layerState._stationRenderMap)
        if (record.stationId === id) {
          key = candidate;
          break;
        }
    if (!key) return false;
    if (key !== layerState._selectedKey) _selectStation(key);
    return layerState._selectedKey === key;
  }

  /** Whether the selected station matches its key or station id. */
  function isSelected(id) {
    const key = layerState._selectedKey;
    return Boolean(
      key &&
      id != null &&
      (key === id || layerState._stationRenderMap.get(key)?.stationId === id),
    );
  }

  return {
    isSelected,
    createBikeshareSelectedOverlayEntry,
    selectById,
    _clearSelection,
    _selectStation,
    _installClickHandler,
    _onKeyDown,
    coverageCityOf,
  };
}
