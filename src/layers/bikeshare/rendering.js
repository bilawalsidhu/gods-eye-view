import {
  DEFAULT_CAPACITY,
  POINT_SIZE_MIN,
  POINT_SIZE_MAX,
  AUTO_MAX_STATIONS,
  AUTO_POINT_SIZE_MIN,
  AUTO_POINT_SIZE_MAX,
  COLOR_NEUTRAL,
  COLOR_MUTED,
  COLOR_GREEN,
  COLOR_YELLOW,
  COLOR_RED,
  POINT_HEIGHT_OFFSET_M,
  MAX_TOTAL_POINTS,
  COLOR_OUTLINE,
  AUTO_COLOR_OUTLINE,
  AUTO_OUTLINE_WIDTH,
  POINT_SCALE_BY_DISTANCE,
  POINT_FADE_BY_DISTANCE,
  AUTO_POINT_SCALE_BY_DISTANCE,
  AUTO_POINT_FADE_BY_DISTANCE,
  POINT_DISABLE_DEPTH_TEST_M,
  COVERAGE_PIXEL_SIZE,
  COVERAGE_OUTLINE_WIDTH,
  COVERAGE_HEIGHT_M,
} from './policy.js';
import { CITY_BY_ID, GBFS_CITY_REGISTRY } from './registry.js';
import { isAutoSession } from './state.js';
import {
  normalizeGbfsBool,
  toNonNegativeInteger,
} from '../../sources/gbfsStations.js';
import { stableSampleHash } from '../../data/detectionCohort.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { toRadians } from '../../geo/vector.js';
import { drawOf } from '../../render/rendererOf.js';

/** Coarse world-anchored grid steps (degrees) so panning does not shift cell winners. */
const SUBSET_GRID_STEPS_DEG = Object.freeze([
  0.0005, 0.001, 0.002, 0.004, 0.008, 0.016, 0.032, 0.064, 0.128,
]);

function quantizeGridStep(rawStep) {
  for (const step of SUBSET_GRID_STEPS_DEG) {
    if (rawStep <= step) return step;
  }
  return SUBSET_GRID_STEPS_DEG[SUBSET_GRID_STEPS_DEG.length - 1];
}

/**
 * The draw sets the stations are drawn in start with this; each layer has
 * its own (`bikeshare:1:stations`, `bikeshare:1:selected`), so several can
 * share a renderer. Picks name them as `Hit.set`.
 */
const BIKESHARE_SET_ID = 'bikeshare';

/** A covered city's marker id: its registry id under this prefix. */
export const COVERAGE_ID_PREFIX = 'city:';
let instances = 0;

export function createRendering({ state: layerState, services, parts }) {
  const { governorRequestRender } = services.render;
  // The ground under the stations: one batched terrain request per city
  // (`resolveEllipsoidalGround`, cached), absent where none is supplied.
  const terrain = services.terrain ?? null;

  /**
   * Make the layer's draw sets on `viewer`'s renderer (`drawOf`): the
   * station dots, hidden until the layer is enabled, and the selected
   * station's highlight. Sets made before are let go first.
   * @param {object} viewer
   */
  function attachSets(viewer) {
    const draw = drawOf(viewer);
    detachSets();
    const prefix = `${BIKESHARE_SET_ID}:${++instances}`;
    layerState._stationSet = draw.points({
      id: `${prefix}:stations`,
      blend: 'translucent',
      show: false,
      drawOrder: services.sprites?.spriteDrawOrder?.('bikeshare') ?? 0,
    });
    layerState._selectedSet = draw.points({ id: `${prefix}:selected` });
    // One marker per covered city, drawn while the camera is too high for
    // stations: the globe shows where bike share is.
    layerState._coverageSet = draw.points({
      id: `${prefix}:coverage`,
      show: false,
      drawOrder: services.sprites?.spriteDrawOrder?.('bikeshare') ?? 0,
    });
    layerState._coverageSet.set(
      GBFS_CITY_REGISTRY.map((city) => ({
        id: `${COVERAGE_ID_PREFIX}${city.id}`,
        pos: fromDegrees(city.centerLon, city.centerLat, COVERAGE_HEIGHT_M),
        pixelSize: COVERAGE_PIXEL_SIZE,
        color: COLOR_GREEN,
        outlineColor: [1, 1, 1, 0.9],
        outlineWidth: COVERAGE_OUTLINE_WIDTH,
      })),
    );
    // Drawn from the start, empty, so both take their place in the scene
    // now, as the layer's collections did; the stations' place among the
    // other sprite layers is their draw order (`spriteDrawOrder`).
    layerState._stationSet.set([]);
    layerState._selectedSet.set([]);
  }

  /** Let the layer's draw sets go. */
  function detachSets() {
    layerState._stationSet?.dispose();
    layerState._selectedSet?.dispose();
    layerState._coverageSet?.dispose();
    layerState._stationSet = null;
    layerState._selectedSet = null;
    layerState._coverageSet = null;
  }

  /**
   * Effective cap on total drawn/retained stations across active cities.
   * Automatic mode caps desktop at AUTO_MAX_STATIONS; a constrained-device
   * volume cap override tightens it further.
   * @returns {number}
   */
  function effectiveStationCap() {
    const baseCap = isAutoSession(layerState)
      ? AUTO_MAX_STATIONS
      : MAX_TOTAL_POINTS;
    const override = Math.floor(Number(layerState._volumeCap?.maxStations));
    if (Number.isFinite(override) && override > 0) {
      return Math.min(baseCap, override);
    }
    return baseCap;
  }

  /**
   * A station's dot, from its render record; the selected station's own dot
   * is hidden while its highlight replaces it.
   * @param {Object} record - Render record from _stationRenderMap.
   * @returns {import('../../render/contract/draw').PointItem}
   */
  function stationItem(record) {
    const auto = isAutoSession(layerState);
    return {
      id: record.key,
      pos: record.position,
      pixelSize: record.pixelSize,
      color: record.color,
      outlineColor: auto ? AUTO_COLOR_OUTLINE : COLOR_OUTLINE,
      outlineWidth: auto ? AUTO_OUTLINE_WIDTH : 1,
      scaleByDistance: auto
        ? AUTO_POINT_SCALE_BY_DISTANCE
        : POINT_SCALE_BY_DISTANCE,
      fadeByDistance: auto
        ? AUTO_POINT_FADE_BY_DISTANCE
        : POINT_FADE_BY_DISTANCE,
      disableDepthTest: POINT_DISABLE_DEPTH_TEST_M,
      show: record.key !== layerState._selectedKey,
    };
  }

  /**
   * Resolve the effective dock capacity for a station.
   * Prefers the explicit capacity from station_information; falls back to
   * bikes+docks from status data; uses DEFAULT_CAPACITY as last resort.
   * @param {number|null} capacityFromInfo - Capacity from station_information, or null.
   * @param {Object|null} status - Station status object with bikesAvailable/docksAvailable.
   * @returns {number} Resolved capacity (always > 0).
   */

  function resolveCapacity(capacityFromInfo, status) {
    const fromInfo = toNonNegativeInteger(capacityFromInfo);
    if (fromInfo && fromInfo > 0) return fromInfo;

    // Derive capacity from current bikes + available docks
    const bikes = toNonNegativeInteger(status?.bikesAvailable, 0);
    const docks = toNonNegativeInteger(status?.docksAvailable, 0);
    const derived = bikes + docks;
    if (derived > 0) return derived;

    return DEFAULT_CAPACITY;
  }

  /**
   * Map station capacity to a point pixel size using a sqrt scale.
   * Larger-capacity stations render as bigger dots; automatic mode uses a
   * tighter, more compact range to preserve map legibility.
   * @param {number} capacity - Station dock capacity.
   * @param {boolean} [autoManaged]
   * @returns {number} Point size in pixels.
   */

  function capacityToPixelSize(
    capacity,
    autoManaged = isAutoSession(layerState),
  ) {
    const minSize = autoManaged ? AUTO_POINT_SIZE_MIN : POINT_SIZE_MIN;
    const maxSize = autoManaged ? AUTO_POINT_SIZE_MAX : POINT_SIZE_MAX;
    const c = Math.max(1, Math.min(80, Number(capacity) || DEFAULT_CAPACITY));
    // sqrt scale so large stations don't dominate visually
    const normalized = Math.sqrt(c) / Math.sqrt(80);
    const size = minSize + normalized * (maxSize - minSize);
    return Math.max(minSize, Math.min(maxSize, size));
  }

  /**
   * Determine the display color for a station based on its availability ratio.
   * - No status data: neutral gray.
   * - Offline (not installed/renting/returning): muted gray.
   * - >60% bikes available: green.
   * - 30-60% bikes available: yellow.
   * - <30% bikes available: red.
   * @param {Object|null} status - Station status object.
   * @param {number} capacity - Resolved station capacity.
   * @returns {readonly number[]} Renderer colour `[r, g, b, a]` for the station point.
   */

  function statusToColor(status, capacity) {
    if (!status) return COLOR_NEUTRAL;
    if (!status.isInstalled || !status.isRenting || !status.isReturning)
      return COLOR_MUTED;

    const bikes = toNonNegativeInteger(status.bikesAvailable);
    if (!Number.isFinite(bikes)) return COLOR_NEUTRAL;

    const cap = Math.max(1, Number(capacity) || DEFAULT_CAPACITY);
    const ratio = bikes / cap;
    if (ratio > 0.6) return COLOR_GREEN;
    if (ratio >= 0.3) return COLOR_YELLOW;
    return COLOR_RED;
  }

  /**
   * The ECEF position for a station: `POINT_HEIGHT_OFFSET_M` above its ground.
   * The ground is the terrain's height there when it is already known
   * (`cachedRealEllipsoidalGround`), else the ellipsoid until `groundCity`
   * has it. Nothing here asks the renderer for the drawn surface's height:
   * in Cesium that renders a pick pass for each station, tens of
   * milliseconds each, which froze the page for seconds with a city's
   * hundreds of stations, and missed 3D tiles not loaded yet.
   * @param {Object} station - Station info object with lat/lon.
   * @returns {{x: number, y: number, z: number}|null} ECEF metres, or null if coordinates are invalid.
   */

  function createStationPosition(station) {
    const lon = Number(station?.lon);
    const lat = Number(station?.lat);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const ground = terrain?.cachedRealEllipsoidalGround?.(lat, lon) ?? 0;
    return fromDegrees(lon, lat, ground + POINT_HEIGHT_OFFSET_M);
  }

  /**
   * Lift a city's stations onto the terrain: one batched request for their
   * ground heights, then each dot (and the selected station's highlight and
   * card) moves where it belongs, in place. A station stays asked about
   * until the terrain's own heights answer (`source: 'reearth'`): the
   * service's sea-level stand-in while it fails moves the dot but leaves it
   * to be asked again, which the service holds off while it cools down. A
   * city removed, or a station gone, before the answer is left alone.
   * @param {string} cityId
   * @param {Array<Object>} records Render records not yet on the terrain.
   * @returns {Promise<void>}
   */

  async function groundCity(cityId, records) {
    if (!terrain?.resolveEllipsoidalGround) return;
    const asking = records.filter(
      (record) => record && !record.groundAsked && record.ground !== 'reearth',
    );
    if (!asking.length) return;
    for (const record of asking) record.groundAsked = true;
    let grounds;
    try {
      grounds = await terrain.resolveEllipsoidalGround(
        asking.map((record) => ({ lat: record.lat, lon: record.lon })),
      );
    } catch {
      grounds = null;
    } finally {
      for (const record of asking) record.groundAsked = false;
    }
    if (
      !grounds ||
      !layerState._cityRuntime.has(cityId) ||
      layerState._unpromotedRelease
    )
      return;
    const moved = [];
    let selectedMoved = false;
    asking.forEach((record, i) => {
      const ellipsoid = grounds[i]?.ellipsoid;
      if (!Number.isFinite(ellipsoid)) return;
      if (layerState._stationRenderMap.get(record.key) !== record) return;
      record.ground = grounds[i].source;
      record.position = fromDegrees(
        record.lon,
        record.lat,
        ellipsoid + POINT_HEIGHT_OFFSET_M,
      );
      moved.push(stationItem(record));
      if (record.key === layerState._selectedKey) selectedMoved = true;
    });
    if (!moved.length) return;
    layerState._stationSet?.upsert(moved);
    if (selectedMoved) parts.selection?._selectStation(layerState._selectedKey);
    governorRequestRender('bikeshare-ground');
  }

  /**
   * Get or create the runtime tracking object for a city.
   * @param {string} cityId - City identifier.
   * @returns {{ stationKeys: Set<string>, autoManaged: boolean }} City runtime object.
   */

  function ensureCityRuntime(cityId) {
    if (layerState._cityRuntime.has(cityId))
      return layerState._cityRuntime.get(cityId);
    const runtime = {
      stationKeys: new Set(),
      autoManaged: isAutoSession(layerState),
    };
    layerState._cityRuntime.set(cityId, runtime);
    return runtime;
  }

  /**
   * Compute a local focus rectangle and center for panning-aware station
   * subset selection from the current camera view (padded slightly so small
   * pans stay smooth).
   * @param {{ center?: { lat: number, lon: number }|null, altitude?: number, viewRect?: object|null }|null} viewContext
   * @param {object|undefined} city
   */
  function focusBoundsFor(viewContext, city) {
    const fallbackCenter = city
      ? { lat: city.centerLat, lon: city.centerLon }
      : { lat: 0, lon: 0 };
    const center = viewContext?.center ?? fallbackCenter;
    const rect = viewContext?.viewRect;
    if (
      rect &&
      Number.isFinite(rect.west) &&
      Number.isFinite(rect.south) &&
      Number.isFinite(rect.east) &&
      Number.isFinite(rect.north) &&
      rect.east >= rect.west
    ) {
      const latSpan = rect.north - rect.south;
      const lonSpan = rect.east - rect.west;
      if (latSpan > 0 && latSpan <= 2 && lonSpan > 0 && lonSpan <= 3) {
        const latPad = latSpan * 0.2;
        const lonPad = lonSpan * 0.2;
        return {
          center,
          bounds: {
            south: rect.south - latPad,
            north: rect.north + latPad,
            west: rect.west - lonPad,
            east: rect.east + lonPad,
          },
        };
      }
    }

    const altM = viewContext?.altitude;
    const radiusKm = Number.isFinite(altM)
      ? Math.max(2, Math.min(45, (altM / 1000) * 0.65))
      : 15;
    const latDelta = radiusKm / 111.32;
    const cosLat = Math.max(0.2, Math.cos(toRadians(center.lat)));
    const lonDelta = latDelta / cosLat;
    return {
      center,
      bounds: {
        south: center.lat - latDelta,
        north: center.lat + latDelta,
        west: center.lon - lonDelta,
        east: center.lon + lonDelta,
      },
    };
  }

  /**
   * Select a spatially well-dispersed subset of `targetCount` stations from
   * `candidates` using a world-anchored 2D geographic grid. Within each cell,
   * larger-capacity stations surface first with deterministic hash tie-breaks,
   * and occupied cells are visited closest-to-center first in round-robin passes.
   */
  function disperseByGrid(
    candidates,
    targetCount,
    cityId,
    center,
    cityCenterLat,
  ) {
    if (targetCount <= 0 || candidates.length === 0) return [];
    if (candidates.length <= targetCount) return candidates;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const station of candidates) {
      const lat = Number(station.lat);
      const lon = Number(station.lon);
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }

    const cosLat = Math.max(0.2, Math.cos(toRadians(cityCenterLat)));
    const widthDeg = Math.max((maxLon - minLon) * cosLat, 1e-4);
    const heightDeg = Math.max(maxLat - minLat, 1e-4);
    const rawStep = Math.sqrt(
      (widthDeg * heightDeg) / Math.max(1, targetCount),
    );
    const latStep = quantizeGridStep(rawStep);
    const lonStep = latStep / cosLat;

    const cells = new Map();
    for (const station of candidates) {
      const lat = Number(station.lat);
      const lon = Number(station.lon);
      const row = Math.floor(lat / latStep);
      const col = Math.floor(lon / lonStep);
      const cellKey = `${row}:${col}`;
      let cell = cells.get(cellKey);
      if (!cell) {
        const cellLat = (row + 0.5) * latStep;
        const cellLon = (col + 0.5) * lonStep;
        const dLat = cellLat - center.lat;
        const dLon = (cellLon - center.lon) * cosLat;
        cell = { row, col, distSq: dLat * dLat + dLon * dLon, items: [] };
        cells.set(cellKey, cell);
      }
      cell.items.push({
        station,
        capacity: toNonNegativeInteger(station.capacity, 0),
        hash: stableSampleHash(
          'bikeshare-auto',
          `${cityId}:${station.stationId}`,
        ),
      });
    }

    const orderedCells = Array.from(cells.values());
    for (const cell of orderedCells) {
      if (cell.items.length > 1) {
        cell.items.sort((a, b) => b.capacity - a.capacity || a.hash - b.hash);
      }
    }
    orderedCells.sort(
      (a, b) => a.distSq - b.distSq || a.row - b.row || a.col - b.col,
    );

    const picked = [];
    let layer = 0;
    while (picked.length < targetCount) {
      let progressed = false;
      for (const cell of orderedCells) {
        if (layer < cell.items.length) {
          picked.push(cell.items[layer].station);
          progressed = true;
          if (picked.length >= targetCount) break;
        }
      }
      if (!progressed) break;
      layer += 1;
    }
    return picked;
  }

  /**
   * Choose up to `cap` stations for `cityId`. Sparse cities keep every station;
   * dense cities choose a well-dispersed, panning-aware subset that always
   * preserves any currently selected station belonging to the city.
   */
  function selectStationSubset(cityId, stationMap, cap, viewContext) {
    if (cap <= 0 || !stationMap || stationMap.size === 0) return [];

    const valid = [];
    for (const station of stationMap.values()) {
      const lat = Number(station?.lat);
      const lon = Number(station?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      valid.push(station);
    }
    if (valid.length <= cap) return valid;

    const selected = [];
    const selectedPrefix = `${cityId}:`;
    const selectedStationId =
      layerState._selectedKey &&
      layerState._selectedKey.startsWith(selectedPrefix)
        ? layerState._selectedKey.slice(selectedPrefix.length)
        : null;

    const city = CITY_BY_ID.get(cityId);
    const { center, bounds } = focusBoundsFor(viewContext, city);
    const cityCenterLat = Number.isFinite(city?.centerLat)
      ? city.centerLat
      : center.lat;

    const inView = [];
    const outside = [];
    for (const station of valid) {
      if (
        selectedStationId !== null &&
        String(station.stationId) === selectedStationId
      ) {
        selected.push(station);
        continue;
      }
      const lat = Number(station.lat);
      const lon = Number(station.lon);
      if (
        lat >= bounds.south &&
        lat <= bounds.north &&
        lon >= bounds.west &&
        lon <= bounds.east
      ) {
        inView.push(station);
      } else {
        outside.push(station);
      }
    }

    const remaining = cap - selected.length;
    if (remaining <= 0) return selected;

    if (inView.length >= remaining) {
      return selected.concat(
        disperseByGrid(inView, remaining, cityId, center, cityCenterLat),
      );
    }

    const outsideCount = remaining - inView.length;
    return selected.concat(
      inView,
      disperseByGrid(outside, outsideCount, cityId, center, cityCenterLat),
    );
  }

  /** Apply parsed status fields and visual attributes to one render record. */
  function applyRecordStatus(record, status) {
    // Resolve from the published capacity, not last poll's derived value.
    const capacity = resolveCapacity(record.publishedCapacity, status);
    record.capacity = capacity;
    record.bikesAvailable = toNonNegativeInteger(status?.bikesAvailable);
    record.docksAvailable = toNonNegativeInteger(status?.docksAvailable);
    record.isInstalled = normalizeGbfsBool(status?.isInstalled, true);
    record.isRenting = normalizeGbfsBool(status?.isRenting, true);
    record.isReturning = normalizeGbfsBool(status?.isReturning, true);
    record.pixelSize = capacityToPixelSize(capacity);
    record.color = statusToColor(status, capacity);
  }

  /**
   * Reconcile rendered and retained station points for a single city against
   * the current station cap, camera focus window, and auto/manual presentation.
   * @param {string} cityId
   * @param {Map<string, Object>|null} [stationMapOverride=null]
   * @param {number|null} [budgetOverride=null]
   */
  function reconcileCityPoints(
    cityId,
    stationMapOverride = null,
    budgetOverride = null,
  ) {
    const stationMap =
      stationMapOverride ?? layerState._stationInfoCache?.get(cityId);
    if (!stationMap) return;

    const runtime = ensureCityRuntime(cityId);
    const totalCap = effectiveStationCap();
    const otherCount =
      layerState._stationRenderMap.size - runtime.stationKeys.size;
    const maxForCity = Math.max(0, totalCap - otherCount);
    const budget =
      budgetOverride != null
        ? Math.max(0, Math.min(budgetOverride, maxForCity))
        : maxForCity;

    const autoMode = isAutoSession(layerState);
    if (
      !autoMode &&
      !layerState._volumeCap &&
      totalCap === MAX_TOTAL_POINTS &&
      stationMap.size > budget &&
      !layerState._limitWarned
    ) {
      layerState._limitWarned = true;
      console.warn(`[Data:Bikeshare] Point cap reached (${MAX_TOTAL_POINTS}).`);
    }

    const viewContext = parts.viewport?.getCameraViewContext?.() ?? null;
    const desiredStations = selectStationSubset(
      cityId,
      stationMap,
      budget,
      viewContext,
    );
    const desiredKeys = new Set();
    for (const station of desiredStations) {
      desiredKeys.add(`${cityId}:${station.stationId}`);
    }

    const modeChanged = runtime.autoManaged !== autoMode;
    let sameKeys = desiredKeys.size === runtime.stationKeys.size;
    if (sameKeys) {
      for (const key of desiredKeys) {
        if (!runtime.stationKeys.has(key)) {
          sameKeys = false;
          break;
        }
      }
    }
    if (sameKeys && !modeChanged && stationMapOverride === null) return;

    // Evict stations no longer in the desired subset.
    const removed = [];
    for (const key of Array.from(runtime.stationKeys)) {
      if (desiredKeys.has(key)) continue;
      if (layerState._selectedKey === key) parts.selection?._clearSelection?.();
      runtime.stationKeys.delete(key);
      if (layerState._stationRenderMap.delete(key)) removed.push(key);
    }
    if (removed.length) layerState._stationSet?.remove(removed);

    const cachedStatus =
      layerState._statusCache?.get(cityId)?.statusMap ?? null;
    const upserted = [];
    const ungrounded = [];
    for (const station of desiredStations) {
      const key = `${cityId}:${station.stationId}`;
      const existing = layerState._stationRenderMap.get(key);
      if (existing) {
        runtime.stationKeys.add(key);
        if (modeChanged) {
          existing.pixelSize = capacityToPixelSize(
            existing.capacity ?? existing.publishedCapacity,
          );
          upserted.push(stationItem(existing));
        }
        if (existing.ground !== 'reearth') ungrounded.push(existing);
        continue;
      }

      const position = createStationPosition(station);
      if (!position) continue;

      const record = {
        key,
        cityId,
        stationId: station.stationId,
        stationName: station.name,
        lon: Number(station.lon),
        lat: Number(station.lat),
        position,
        pixelSize: capacityToPixelSize(station.capacity),
        color: COLOR_NEUTRAL,
        capacity: toNonNegativeInteger(station.capacity),
        publishedCapacity: toNonNegativeInteger(station.capacity),
        bikesAvailable: null,
        docksAvailable: null,
        isInstalled: station.isInstalled,
        isRenting: station.isRenting,
        isReturning: station.isReturning,
      };
      if (cachedStatus) {
        applyRecordStatus(record, cachedStatus.get(station.stationId) || null);
      }
      layerState._stationRenderMap.set(key, record);
      runtime.stationKeys.add(key);
      upserted.push(stationItem(record));
      ungrounded.push(record);
    }

    runtime.autoManaged = autoMode;
    if (upserted.length) layerState._stationSet?.upsert(upserted);
    layerState._count = layerState._stationRenderMap.size;
    if (removed.length || upserted.length || stationMapOverride !== null) {
      governorRequestRender('bikeshare-points');
    }
    if (ungrounded.length) void groundCity(cityId, ungrounded);
  }

  /**
   * Reconcile every active city against the current effective station cap and
   * presentation mode (shrink first when tightening so total points never
   * overshoot the cap).
   */
  function reconcileActiveCities() {
    const cityIds = Array.from(layerState._cityRuntime.keys());
    if (cityIds.length === 0) return;
    const totalCap = effectiveStationCap();
    if (cityIds.length === 1) {
      reconcileCityPoints(cityIds[0], null, totalCap);
      return;
    }

    const base = Math.floor(totalCap / cityIds.length);
    const extra = totalCap % cityIds.length;
    const shares = cityIds.map((cityId, index) => ({
      cityId,
      share: base + (index < extra ? 1 : 0),
    }));

    // Tighten over-budget cities first so freeing slots precedes any expansion.
    for (const { cityId, share } of shares) {
      const runtime = layerState._cityRuntime.get(cityId);
      if (runtime && runtime.stationKeys.size > share) {
        reconcileCityPoints(cityId, null, share);
      }
    }
    for (const { cityId } of shares) {
      reconcileCityPoints(cityId);
    }
  }

  /**
   * Ensure dots exist for stations in a city, respecting the active station
   * cap and presentation mode.
   * @param {string} cityId - City identifier.
   * @param {Map<string, Object>} stationMap - Parsed station info map for the city.
   */

  function ensureCityPoints(cityId, stationMap) {
    reconcileCityPoints(cityId, stationMap);
  }

  /**
   * Remove all rendered dots for a city and clean up runtime state.
   * Also clears any active selection if it belongs to this city.
   * @param {string} cityId - City identifier to remove.
   */

  function removeCityPoints(cityId) {
    const runtime = layerState._cityRuntime.get(cityId);
    if (!runtime) return;

    // Clear selection if it belongs to the city being removed
    if (
      layerState._selectedKey &&
      runtime.stationKeys.has(layerState._selectedKey)
    ) {
      parts.selection._clearSelection();
    }

    const removed = [];
    for (const key of runtime.stationKeys) {
      if (!layerState._stationRenderMap.has(key)) continue;
      removed.push(key);
      layerState._stationRenderMap.delete(key);
    }
    if (removed.length) layerState._stationSet?.remove(removed);

    layerState._cityRuntime.delete(cityId);
    layerState._count = layerState._stationRenderMap.size;
  }

  /**
   * Apply real-time status data to rendered station points for a city.
   * Updates each point's color (availability ratio) and pixel size (capacity),
   * and refreshes the render record's cached availability fields.
   * @param {string} cityId - City identifier.
   * @param {Map<string, Object>} statusMap - Parsed station status map.
   */

  function applyStatusToPoints(cityId, statusMap) {
    governorRequestRender('bikeshare-status');
    const runtime = layerState._cityRuntime.get(cityId);
    if (!runtime) return;

    const updated = [];
    // Each refresh asks again for stations not on the terrain yet, so a
    // terrain service that failed when the city came in still lifts them.
    const ungrounded = [];
    for (const key of runtime.stationKeys) {
      const record = layerState._stationRenderMap.get(key);
      if (!record) continue;
      if (record.ground !== 'reearth') ungrounded.push(record);

      const status = statusMap.get(record.stationId) || null;
      applyRecordStatus(record, status);
      updated.push(stationItem(record));
    }
    if (updated.length) layerState._stationSet?.upsert(updated);
    if (ungrounded.length) void groundCity(cityId, ungrounded);
  }
  return {
    attachSets,
    detachSets,
    effectiveStationCap,
    stationItem,
    resolveCapacity,
    statusToColor,
    ensureCityPoints,
    reconcileCityPoints,
    reconcileActiveCities,
    removeCityPoints,
    applyStatusToPoints,
  };
}
