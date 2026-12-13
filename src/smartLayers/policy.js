import { layerLimits } from './adaptive.js';
import {
  ACTIVITY_ENTER_HEIGHT_M,
  ACTIVITY_EXIT_HEIGHT_M,
  transitActivityArea,
} from '../data/transitActivity.js';
import { covers } from './coverage.js';

import {
  VIEW_BAND_BOUNDS_M,
  VIEW_BAND_HYSTERESIS,
  VIEW_BAND_IDS,
  bandFor,
  nextBand,
} from '../data/viewBands.js';

export { bandFor, nextBand };

/** Band boundary altitudes in metres: G0/G1, G1/G2, G2/G3, G3/G4, G4/G5, G5/G6. */
export const BOUNDS_M = VIEW_BAND_BOUNDS_M;

/** Stable analytics gradation ids matching each band index 0..6. */
export const BAND_IDS = VIEW_BAND_IDS;

export const HYSTERESIS = VIEW_BAND_HYSTERESIS;

export const SETTLE_MS = 1_300;
export const LONG_DWELL_MS = 2_600;
export const TIME_SETTLE_MS = 1_500;
export const PROBE_TIMEOUT_MS = 8_000;
export const RETRY_COOLDOWN_MS = 300_000;
/**
 * Waits before Smart Layers tries a layer again after its first and second
 * failure in a row; from the third it waits `RETRY_COOLDOWN_MS`. One request
 * that failed is most often a source that answers the next one.
 */
export const RETRY_BACKOFF_MS = Object.freeze([15_000, 60_000]);

/**
 * The wait after a layer's `failures`th failure in a row (1 for the first).
 * @param {number} failures
 * @returns {number}
 */
export function retryCooldownMs(failures) {
  return RETRY_BACKOFF_MS[failures - 1] ?? RETRY_COOLDOWN_MS;
}
export const REPLAY_LIVE_EDGE_MS = 60_000;
/**
 * How near a camera must be for Smart Layers to switch Cameras on: half the
 * width of the ground a 16:9 view shows where City begins (39.6 km).
 */
export const CCTV_PROBE_RADIUS_KM = 40;
/** Added to the radius while Smart Layers has Cameras on, so a pan at a metro's edge keeps them. */
export const CCTV_KEEP_SLACK_KM = 10;

/**
 * Layers that stay on in replay when no host says which do: Satellites are
 * computed for any time, and Data Centers do not change with time.
 */
export const CORE_REPLAY_LAYERS = new Set(['satellites', 'local-datacenters']);

export const SESSION_BUDGET_MB = Object.freeze({
  desktop: 300,
  constrained: 130,
});

export const LIGHT_FLOOR_MB = 12;

export const MAX_AUTO = Object.freeze({
  desktop: 10,
  constrained: 6,
});

/**
 * Maximum concurrent auto-owned heavy layers (`costMb > LIGHT_FLOOR_MB`) by
 * profile. On constrained/mobile devices, capping at 1 prevents stacking
 * `ais-live-vessels` (69.3 MB) alongside `local-firms` (28 MB) simultaneously
 * after budget refunds, while still giving AIS top priority and letting
 * `local-firms` run when AIS is absent.
 */
export const MAX_HEAVY_AUTO = Object.freeze({
  desktop: Infinity,
  constrained: 1,
});

/**
 * Per-layer entity/cache volume caps enforced on constrained/mobile devices
 * when Smart Layers manages the layer. Desktop leaves every layer uncapped
 * (`null`) so desktop density and tests stay unchanged.
 */
export const MOBILE_LAYER_VOLUME_CAPS = Object.freeze({
  flights: Object.freeze({ maxModels: 24, maxTrailPoints: 400 }),
  military: Object.freeze({ maxModels: 16, maxTrailPoints: 400 }),
  'ais-live-vessels': Object.freeze({
    maxModels: 20,
    maxSurfaceVessels: 40,
    maxTrailPoints: 160,
  }),
  'local-firms': Object.freeze({ maxMarkers: 2500 }),
  satellites: Object.freeze({ maxSamplesPerFrame: 200, denseCatalog: false }),
  transit: Object.freeze({ maxVehicles: 2500 }),
  bikeshare: Object.freeze({ maxStations: 96 }),
  'air-quality': Object.freeze({ maxStations: 48 }),
  rail: Object.freeze({ maxTrains: 1000 }),
  traffic: Object.freeze({
    maxDots: 1200,
    flowLineCap: 300,
    heatLineCap: 150,
    tileCacheMaxEntries: 24,
    tileCacheMaxBytes: 6 * 1024 * 1024,
  }),
  earthquakes: Object.freeze({ maxEvents: 500 }),
  'fire-perimeters': Object.freeze({ maxFires: 250 }),
  'weather-radar': Object.freeze({ maxCachedFrames: 2 }),
  'weather-lightning': Object.freeze({ maxCachedFrames: 2 }),
});

/**
 * Return the constrained-device volume cap object for `layerId`, or `null` on
 * desktop (or for layers without a mobile cap override).
 *
 * @param {string} layerId
 * @param {'desktop'|'constrained'} [profile='desktop']
 * @returns {Readonly<Record<string, number|boolean>>|null}
 */
export function mobileVolumeCapFor(layerId, profile = 'desktop') {
  if (profile !== 'constrained') return null;
  return Object.hasOwn(MOBILE_LAYER_VOLUME_CAPS, layerId)
    ? MOBILE_LAYER_VOLUME_CAPS[layerId]
    : null;
}

export const UNKNOWN_LAYER_COST_MB = 20;

/**
 * Cold heap delta in MB from the live Hosted benchmark.
 * Includes both automatic layers and measured manual layers so heavy manual
 * activations (such as Submarine Cables, +305 MB) accurately bind the budget.
 */
export const LAYER_COST_MB = Object.freeze({
  flights: 11.9,
  'ais-live-vessels': 69.3,
  satellites: 11.5,
  earthquakes: 5,
  'weather-radar': 10.4,
  'local-firms': 28,
  'fire-perimeters': 10.1,
  transit: 3,
  rail: 8,
  'air-quality': 5,
  bikeshare: 5,
  cctv: 40,
  traffic: 10.5,
  // Measured never-automatic layers (charged if enabled by the person / link / scene).
  'telegeography-submarine-cables': 305,
  'gnss-integrity': 124,
  'rocket-launches': 53,
  'local-datacenters': 47.7,
  'military-installations': 31.8,
  'local-dams': 29.1,
  'street-level': 22.8,
  'sea-marks': 20.8,
  news: 19.5,
  'ski-pistes': 9.6,
  military: 9.4,
  'weather-cyclones': 6.6,
  wind: 6.5,
  'alpr-cameras': 5,
  'weather-satellite': 5,
  radio: 5,
  'military-awareness': 5,
  'weather-lightning': 5,
});

/**
 * Allowlist of layers Smart Layers may manage.
 * Roles per band 0..6: `'on'` (● start or keep), `'keep'` (○ keep if owned),
 * `null` (retire if owned).
 */
export const LAYER_POLICY = Object.freeze({
  flights: Object.freeze({
    costMb: 11.9,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'on', 'on', 'on', 'on', 'on']),
  }),
  military: Object.freeze({
    costMb: 9.4,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'on', 'on', 'on', 'on', 'on']),
  }),
  'ais-live-vessels': Object.freeze({
    costMb: 69.3,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'on', 'on', 'on', 'on', 'on']),
  }),
  satellites: Object.freeze({
    costMb: 11.5,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'keep', null, null, null, null]),
  }),
  'weather-cyclones': Object.freeze({
    costMb: 6.6,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'on', 'keep', null, null, null]),
  }),
  earthquakes: Object.freeze({
    costMb: 5,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, 'on', 'on', 'keep', null, null, null]),
  }),
  'weather-radar': Object.freeze({
    costMb: 10.4,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, 'on', 'on', 'keep', null, null]),
  }),
  'weather-lightning': Object.freeze({
    costMb: 5,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, 'on', 'on', 'keep', null, null, null]),
  }),
  'local-firms': Object.freeze({
    costMb: 28,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze(['on', 'on', 'on', 'on', 'on', 'keep', 'keep']),
  }),
  'fire-perimeters': Object.freeze({
    costMb: 10.1,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, 'on', 'on', 'on', 'on', 'on', 'on']),
  }),
  transit: Object.freeze({
    costMb: 3,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, null, 'keep', 'on', 'on', 'on']),
  }),
  rail: Object.freeze({
    costMb: 8,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, null, 'on', 'on', 'on', 'on']),
  }),
  'local-datacenters': Object.freeze({
    costMb: 47.7,
    dwell: 'short',
    constrained: false,
    roles: Object.freeze([null, null, null, 'keep', 'on', 'on', 'keep']),
  }),
  cctv: Object.freeze({
    costMb: 40,
    dwell: 'short',
    constrained: false,
    roles: Object.freeze([null, null, null, null, 'keep', 'on', 'on']),
  }),
  'air-quality': Object.freeze({
    costMb: LAYER_COST_MB['air-quality'],
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, null, 'on', 'on', 'on', 'keep']),
  }),
  bikeshare: Object.freeze({
    costMb: LAYER_COST_MB.bikeshare,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, null, null, null, 'on', 'on']),
  }),
  traffic: Object.freeze({
    costMb: 10.5,
    dwell: 'short',
    constrained: true,
    roles: Object.freeze([null, null, null, null, null, null, 'on']),
  }),
});

/** Priority order per band (highest first); cap drops from the tail. */
export const PRIORITY = Object.freeze([
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'satellites',
    'weather-cyclones',
    'local-firms',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'satellites',
    'weather-cyclones',
    'earthquakes',
    'local-firms',
    'fire-perimeters',
    'weather-lightning',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'earthquakes',
    'weather-cyclones',
    'weather-radar',
    'local-firms',
    'fire-perimeters',
    'weather-lightning',
    'satellites',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'local-firms',
    'fire-perimeters',
    'weather-radar',
    'rail',
    'local-datacenters',
    'weather-lightning',
    'earthquakes',
    'weather-cyclones',
    'transit',
    'air-quality',
  ]),
  // Metro: Rain radar stays ahead of Transit so a phone's six slots keep it
  // until its fade ends at City.
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'fire-perimeters',
    'local-firms',
    'rail',
    'weather-radar',
    'local-datacenters',
    'transit',
    'cctv',
    'air-quality',
  ]),
  // City and District: Cameras come fourth, so the notice names them first
  // among the layers that arrive there.
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'cctv',
    'transit',
    'rail',
    'local-datacenters',
    'local-firms',
    'fire-perimeters',
    'bikeshare',
    'air-quality',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'cctv',
    'traffic',
    'transit',
    'rail',
    'local-datacenters',
    'local-firms',
    'fire-perimeters',
    'bikeshare',
    'air-quality',
  ]),
]);

// Keep local motion ahead of layers that describe the whole region.
// The same order governs admission, the enable waves and the arrival notice.
const LOCAL_FIRST = Object.freeze(
  [
    null,
    null,
    ['transit'],
    ['transit', 'rail', 'air-quality', 'weather-radar'],
    ['transit', 'rail', 'air-quality', 'local-datacenters', 'weather-radar'],
    [
      'transit',
      'traffic',
      'cctv',
      'bikeshare',
      'rail',
      'air-quality',
      'local-datacenters',
    ],
    [
      'traffic',
      'transit',
      'cctv',
      'bikeshare',
      'rail',
      'local-datacenters',
      'air-quality',
    ],
  ].map(
    (first, band) =>
      first &&
      Object.freeze([
        ...PRIORITY[band].slice(0, 3),
        ...first,
        ...PRIORITY[band].slice(3).filter((id) => !first.includes(id)),
      ]),
  ),
);

export function priorityFor(band, tier) {
  return (tier && LOCAL_FIRST[band]) || PRIORITY[band];
}

// Low on desktop has six slots. Keep a running rail feed alongside transit
// and roads before reserving the last slot for a cold camera probe. A direct
// arrival and the order of new layers in the notice stay unchanged.
const KEEP_RAIL = LOCAL_FIRST.map((order, band) => {
  if (band < 5) return null;
  const ids = order.filter((id) => id !== 'rail');
  ids.splice(ids.indexOf('cctv'), 0, 'rail');
  return Object.freeze(ids);
});

// The cold charge covers an empty layer. In a retained fleet, records,
// tracks, prepared paths and indexes grow across successive polls. Reserve
// 22 kB per contact plus the host's motion buffers, and 200 bytes per
// terrain entry pair. These are planning estimates, not a process limit.
const TRANSIT_FLEETS = [5000, 2500, 1250, 600, 300, 150, 75];

/**
 * Provision before the first poll, including when an already active
 * summary can cross into detail before the next settled plan. Only charge
 * for detail while it is in use. A crowded session can keep the summary.
 */
export function fitTransitBudget(activity, profile, tier, charged) {
  const bytes = activity?.placementBytesPerVehicle;
  if (!Number.isFinite(bytes) || bytes < 0) return activity;
  let available = SESSION_BUDGET_MB[profile] ?? SESSION_BUDGET_MB.desktop;
  for (const id of charged) if (id !== 'transit') available -= costMbOf(id);
  const compact = profile === 'constrained' || tier === 'low';
  // Keep a light fleet alongside the single heavy slot on small devices.
  if (compact) available = Math.min(available, LIGHT_FLOOR_MB);
  const maximum = compact
    ? 300
    : tier === 'balanced'
      ? 1250
      : tier === 'ultra'
        ? 5000
        : 2500;
  for (const maxVehicles of TRANSIT_FLEETS) {
    if (maxVehicles > maximum) continue;
    const maxTerrainEntries = Math.min(20_000, maxVehicles * 10);
    const detailMb =
      Math.ceil((maxVehicles * (22_000 + bytes)) / 1_000_000) +
      Math.ceil((maxTerrainEntries * 200) / 1_000_000);
    if (detailMb + LAYER_COST_MB.transit <= available)
      return {
        ...activity,
        detailMb,
        autoCap: { maxVehicles, maxTerrainEntries, compact },
      };
  }
  return {
    ...activity,
    detailMb: 0,
    autoCap: { summaryOnly: true, compact, maxTerrainEntries: 20 },
  };
}

function usesTransitOverview(area, isOn = false) {
  return (
    area.autoCap?.summaryOnly ||
    area.heightM >=
      ((area.overview ?? isOn)
        ? ACTIVITY_EXIT_HEIGHT_M
        : ACTIVITY_ENTER_HEIGHT_M)
  );
}

/** Cold heap cost plus a live fleet and the host's placement buffers.
 * Summaries and recorded counts never allocate live motion samples. */
export function costMbOf(layerId, transitActivity) {
  const extra = transitActivity?.detailMb ?? transitActivity?.placementMb;
  if (
    layerId === 'transit' &&
    transitActivity?.mode === 'live' &&
    Number.isFinite(extra) &&
    extra > 0 &&
    (transitActivity.detailFeedIds?.size ||
      !usesTransitOverview(transitActivity))
  )
    return LAYER_COST_MB.transit + extra;
  return Object.hasOwn(LAYER_COST_MB, layerId)
    ? LAYER_COST_MB[layerId]
    : UNKNOWN_LAYER_COST_MB;
}

/**
 * `'replay'` when the clock is not live and trails wall time by more than 60 s;
 * `'live'` otherwise.
 *
 * @param {{ isLive?: () => boolean, now?: () => number, wallNow?: () => number }|null|undefined} clock
 * @returns {'live'|'replay'}
 */
export function timeModeOf(clock) {
  if (!clock || typeof clock.isLive !== 'function') return 'live';
  if (clock.isLive()) return 'live';
  const wall =
    typeof clock.wallNow === 'function' ? clock.wallNow() : Date.now();
  const sim = typeof clock.now === 'function' ? clock.now() : wall;
  return wall - sim > REPLAY_LIVE_EDGE_MS ? 'replay' : 'live';
}

/**
 * Detect whether the device should use the constrained budget and cap.
 *
 * @param {{ body?: Element|null, matchMedia?: (q: string) => { matches: boolean }, navigator?: { deviceMemory?: number } }} [env]
 * @returns {'desktop'|'constrained'}
 */
export function profileOf(env = globalThis) {
  const body = env?.body ?? env?.document?.body ?? null;
  if (body?.classList?.contains?.('mobile-shell')) return 'constrained';
  if (typeof env?.matchMedia === 'function') {
    try {
      const hasFinePointer = Boolean(
        env.matchMedia('(any-pointer: fine)')?.matches,
      );
      if (
        !hasFinePointer &&
        (env.matchMedia('(pointer: coarse) and (hover: none)')?.matches ||
          env.matchMedia('(pointer: coarse)')?.matches)
      ) {
        return 'constrained';
      }
    } catch {
      // Browser or test stubs may disallow matchMedia access.
    }
  }
  const deviceMemory = env?.navigator?.deviceMemory;
  if (Number.isFinite(deviceMemory) && deviceMemory <= 4) return 'constrained';
  return 'desktop';
}

function toSet(value) {
  if (value instanceof Set) return value;
  if (!value) return new Set();
  if (typeof value === 'string') return new Set([value]);
  return new Set(value);
}

/**
 * Pure planner for one Smart Layers evaluation.
 *
 * @param {object} input
 * @param {number} input.band Band index 0..6.
 * @param {'live'|'replay'} [input.timeMode='live']
 * @param {'desktop'|'constrained'} [input.profile='desktop']
 * @param {{ lat: number, lon: number }|null} [input.lookAt=null]
 * @param {Iterable<string>} [input.autoActiveIds] Layers currently owned by Smart Layers.
 * @param {Iterable<string>} [input.enabledIds] All currently enabled or enabling layer ids.
 * @param {Iterable<string>} [input.sessionLockedOn] Layers the person turned/pinned on.
 * @param {Iterable<string>} [input.sessionLockedOff] Layers the person turned off.
 * @param {Iterable<string>} [input.hydratedIds] Every layer enabled at least once this page load.
 * @param {Iterable<string>} [input.registeredIds] Layers registered & offerable (`layerOfferable`).
 * @param {Iterable<string>} [input.coolingDownIds] Layers on retry cooldown after a failed enable.
 * @param {string|Iterable<string>|null} [input.selectionLayerId] Layer(s) owning current selection/follow.
 * @param {(id: string) => boolean} [input.eligible] Host eligibility check (`false` blocks).
 * @param {(id: string) => boolean} [input.timeCapable] Replay capability check.
 * @param {Record<string, object[]>|null} [input.coverageOverrides] Host coverage extent overrides.
 * @param {boolean} [input.autoBikes] The module offers a single-system availability view.
 * @param {boolean} [input.measuredAir] A keyless, viewport-driven station source is available.
 * @param {boolean} [input.cityFlow] The road source can supply coarse live flow for this view.
 * @param {{heightM: number, bounds?: object, mode?: string, overview?: boolean, detailFeedIds?: Set<string>, placementMb?: number, placementBytesPerVehicle?: number}} [input.transitActivity] Present only for a source serving compact transit viewports.
 * @param {boolean|null|undefined} [input.camerasNear] Result of `cctv.hasCamerasNear` within `CCTV_PROBE_RADIUS_KM` (plus `CCTV_KEEP_SLACK_KM` while Smart Layers has Cameras on).
 * @param {boolean} [input.allowCctvProbe=true] Whether a cold Cameras probe is still permitted this page load.
 * @param {boolean} [input.includeLongDwell=false] Whether the 2.6 s long dwell has elapsed (no layer has a long dwell today).
 * @param {Iterable<string>} [input.resumeAutoIds] Layers that were auto-owned right before a renderer switch (eligible to restore even when their band role is `'keep'`).
 * @returns {{
 *   enable: string[],
 *   retire: string[],
 *   deferred: string[],
 *   probe: string[],
 *   skipped: Array<{ id: string, reason: string }>,
 * }}
 */
export function planSmartLayers({
  band,
  timeMode = 'live',
  profile = 'desktop',
  lookAt = null,
  autoActiveIds = [],
  enabledIds = [],
  sessionLockedOn = [],
  sessionLockedOff = [],
  hydratedIds = [],
  registeredIds = null,
  coolingDownIds = [],
  selectionLayerId = null,
  eligible = () => true,
  timeCapable = (id) => CORE_REPLAY_LAYERS.has(id),
  coverageOverrides = null,
  transitFeeds,
  transitActivity,
  cityFlow = false,
  autoBikes = false,
  measuredAir = false,
  tier,
  camerasNear = undefined,
  allowCctvProbe = true,
  includeLongDwell = false,
  resumeAutoIds = [],
}) {
  const auto = toSet(autoActiveIds);
  const enabled = toSet(enabledIds);
  const lockedOn = toSet(sessionLockedOn);
  const lockedOff = toSet(sessionLockedOff);
  const hydrated = toSet(hydratedIds);
  const registered = registeredIds ? toSet(registeredIds) : null;
  const coolingDown = toSet(coolingDownIds);
  const protectedIds = toSet(selectionLayerId);
  const resumeAuto = toSet(resumeAutoIds);

  const priority =
    (tier === 'low' &&
      profile === 'desktop' &&
      auto.has('rail') &&
      KEEP_RAIL[band]) ||
    priorityFor(band, tier);
  if (!priority) {
    return { enable: [], retire: [], deferred: [], probe: [], skipped: [] };
  }

  const budgetMb = SESSION_BUDGET_MB[profile] ?? SESSION_BUDGET_MB.desktop;
  transitActivity = fitTransitBudget(transitActivity, profile, tier, hydrated);
  const { maxAuto } = layerLimits(profile, tier);
  const maxHeavyAuto = MAX_HEAVY_AUTO[profile] ?? MAX_HEAVY_AUTO.desktop;
  let spentMb = 0;
  for (const id of hydrated) spentMb += costMbOf(id, transitActivity);

  // Reserve cap slots upfront for currently selected/followed automatic layers
  // so they cannot be retired without pushing the live count over `maxAuto`.
  const protectedAuto = new Set();
  let protectedHeavyCount = 0;
  for (const id of auto) {
    if (protectedIds.has(id)) {
      protectedAuto.add(id);
      if (costMbOf(id, transitActivity) > LIGHT_FLOOR_MB)
        protectedHeavyCount += 1;
    }
  }

  const enable = [];
  const deferred = [];
  const probe = [];
  const skipped = [];
  const kept = new Set();
  const creditedDisplaced = new Set();
  let ownedCount = protectedAuto.size;
  let ownedHeavyCount = protectedHeavyCount;
  let projectedSpentMb = spentMb;

  const isCovered = (id, isOn) => {
    if (id === 'transit' && transitActivity) {
      // The global clock has a minute of live-edge slack. This source
      // requires an actual recording even for a seek inside that minute.
      const mode = transitActivity.mode ?? timeMode;
      if (mode === 'unavailable' || (mode === 'replay' && !timeCapable(id)))
        return false;
      const overview = usesTransitOverview(transitActivity, isOn);
      if ((mode === 'replay' || overview) && !coverageOverrides?.transit) {
        return Boolean(
          transitActivityArea(lookAt, transitActivity.heightM, {
            bounds: transitActivity.bounds,
            feeds: transitFeeds,
            recorded: mode === 'replay',
          }),
        );
      }
    }
    if (id === 'cctv') {
      if (camerasNear === false) return false;
      if (camerasNear === true) return true;
      // Catalog cold (`null` or `undefined`): probe when not yet owned; keep if already on.
      return isOn;
    }
    return covers(id, lookAt, {
      on: isOn,
      overrides: coverageOverrides,
      transitFeeds,
      detailFeedIds: transitActivity?.detailFeedIds,
    });
  };

  // A full vehicle source cannot draw an entire country. A compact
  // viewport can, including on a device whose render budget has fallen.
  const roleOf = (id) => {
    if (id === 'bikeshare' && !(tier && autoBikes)) return null;
    if (id === 'air-quality' && !(tier && measuredAir)) return null;
    if (
      tier &&
      id === 'transit' &&
      ((band === 3 && (tier !== 'low' || transitActivity)) ||
        (band === 2 && transitActivity))
    )
      return 'on';
    if (tier && cityFlow && band === 5 && id === 'traffic') return 'on';
    // Static sites can remain as landmarks in a recording. Do not
    // spend slots just released by live activity on a new static layer.
    if (tier && id === 'local-datacenters') {
      if (timeMode === 'replay' && LAYER_POLICY[id].roles[band]) return 'keep';
      if (tier !== 'low' && band === 6) return 'on';
    }
    return LAYER_POLICY[id]?.roles?.[band];
  };

  const canKeepOwned = (otherId) => {
    const otherPolicy = LAYER_POLICY[otherId];
    if (!roleOf(otherId)) return false;
    if (registered && !registered.has(otherId)) return false;
    if (profile === 'constrained' && !otherPolicy.constrained) return false;
    if (timeMode === 'replay' && !timeCapable(otherId)) return false;
    if (eligible(otherId) === false) return false;
    if (!isCovered(otherId, true)) return false;
    return true;
  };

  // On constrained profiles, compute hydrated non-protected auto layers that
  // will definitely be retired and reclaimed if `candidateId` is admitted
  // (either ineligible for this band or lower-priority heavy layers bumped by
  // `maxHeavyAuto`), so higher-priority heavy layers like AIS can plan a clean
  // replacement instead of starving behind a lower-priority heavy layer.
  const replaceableAutoFor = (candidateId) => {
    if (profile !== 'constrained') return { ids: [], mb: 0 };
    const fillsHeavyCap = ownedHeavyCount + 1 >= maxHeavyAuto;
    const ids = [];
    let mb = 0;
    for (const otherId of auto) {
      if (otherId === candidateId) continue;
      if (
        kept.has(otherId) ||
        protectedAuto.has(otherId) ||
        creditedDisplaced.has(otherId) ||
        !hydrated.has(otherId)
      ) {
        continue;
      }
      const otherCost = costMbOf(otherId, transitActivity);
      const bumpedHeavy = fillsHeavyCap && otherCost > LIGHT_FLOOR_MB;
      if (!canKeepOwned(otherId) || bumpedHeavy) {
        ids.push(otherId);
        mb += otherCost;
      }
    }
    return { ids, mb };
  };

  for (const id of priority) {
    const policy = LAYER_POLICY[id];
    if (!policy) continue;
    const role = roleOf(id);
    if (!role) continue;

    const isOwned = auto.has(id);
    // A hydrated summary has never paid for a fleet. Recheck a warm
    // transition as well as a cold enable before retaining live detail.
    if (
      id === 'transit' &&
      (isOwned || hydrated.has(id)) &&
      !protectedAuto.has(id)
    ) {
      const cost = costMbOf(id, transitActivity);
      if (
        cost > LAYER_COST_MB.transit &&
        projectedSpentMb + (hydrated.has(id) ? 0 : cost) > budgetMb
      ) {
        skipped.push({ id, reason: 'budget' });
        continue;
      }
    }

    if (isOwned) {
      const isProtected = protectedAuto.has(id);
      if (registered && !registered.has(id)) {
        skipped.push({ id, reason: 'unavailable' });
        continue;
      }
      if (profile === 'constrained' && !policy.constrained) {
        skipped.push({ id, reason: 'profile' });
        continue;
      }
      if (timeMode === 'replay' && !timeCapable(id)) {
        skipped.push({ id, reason: 'time' });
        continue;
      }
      if (eligible(id) === false) {
        skipped.push({ id, reason: 'eligible' });
        continue;
      }
      if (!isCovered(id, true)) {
        skipped.push({ id, reason: 'coverage' });
        continue;
      }
      const isHeavy = costMbOf(id, transitActivity) > LIGHT_FLOOR_MB;
      if (!isProtected && ownedCount >= maxAuto) {
        skipped.push({ id, reason: 'cap' });
        continue;
      }
      if (!isProtected && isHeavy && ownedHeavyCount >= maxHeavyAuto) {
        skipped.push({ id, reason: 'cap' });
        continue;
      }
      kept.add(id);
      if (!isProtected) {
        ownedCount += 1;
        if (isHeavy) ownedHeavyCount += 1;
      }
      continue;
    }

    const isResuming = resumeAuto.has(id);
    // Not currently owned by Smart Layers: `on` (●) roles may start, and `keep`
    // (○) roles may also restore silently when carried across a renderer switch.
    if (role !== 'on' && !(role === 'keep' && isResuming)) continue;
    if (lockedOff.has(id)) {
      skipped.push({ id, reason: 'locked-off' });
      continue;
    }
    if (lockedOn.has(id) || enabled.has(id)) {
      skipped.push({ id, reason: 'already-on' });
      continue;
    }
    if (registered && !registered.has(id)) {
      skipped.push({ id, reason: 'unavailable' });
      continue;
    }
    if (eligible(id) === false) {
      skipped.push({ id, reason: 'eligible' });
      continue;
    }
    if (timeMode === 'replay' && !timeCapable(id)) {
      skipped.push({ id, reason: 'time' });
      continue;
    }
    if (profile === 'constrained' && !policy.constrained) {
      skipped.push({ id, reason: 'profile' });
      continue;
    }
    if (coolingDown.has(id)) {
      skipped.push({ id, reason: 'cooldown' });
      continue;
    }

    const needsCctvProbe =
      id === 'cctv' && camerasNear === null && (allowCctvProbe || isResuming);
    const treatAsOnForCoverage =
      isResuming && !(id === 'cctv' && camerasNear === null);
    if (!needsCctvProbe && !isCovered(id, treatAsOnForCoverage)) {
      skipped.push({ id, reason: 'coverage' });
      continue;
    }

    if (ownedCount >= maxAuto) {
      skipped.push({ id, reason: 'cap' });
      continue;
    }

    const warm = hydrated.has(id);
    const cost = costMbOf(id, transitActivity);
    const isHeavy = cost > LIGHT_FLOOR_MB;
    if (isHeavy && ownedHeavyCount >= maxHeavyAuto) {
      skipped.push({ id, reason: 'cap' });
      continue;
    }
    if (!warm && isHeavy && projectedSpentMb + cost > budgetMb) {
      const replaceable = replaceableAutoFor(id);
      if (projectedSpentMb - replaceable.mb + cost > budgetMb) {
        skipped.push({ id, reason: 'budget' });
        continue;
      }
      projectedSpentMb -= replaceable.mb;
      for (const displacedId of replaceable.ids) {
        creditedDisplaced.add(displacedId);
      }
    }

    if (policy.dwell === 'long' && !includeLongDwell && !isResuming) {
      deferred.push(id);
      ownedCount += 1;
      if (isHeavy) ownedHeavyCount += 1;
      if (!warm) projectedSpentMb += cost;
      continue;
    }

    if (needsCctvProbe) {
      probe.push(id);
      ownedCount += 1;
      if (isHeavy) ownedHeavyCount += 1;
      if (!warm) projectedSpentMb += cost;
      continue;
    }

    enable.push(id);
    ownedCount += 1;
    if (isHeavy) ownedHeavyCount += 1;
    if (!warm) projectedSpentMb += cost;
  }

  const retire = [];
  for (const id of auto) {
    if (kept.has(id)) continue;
    if (protectedIds.has(id)) {
      skipped.push({ id, reason: 'selected' });
      continue;
    }
    retire.push(id);
  }

  return {
    enable,
    retire,
    reclaim: profile === 'constrained' ? [...retire] : [],
    deferred,
    probe,
    skipped,
  };
}
