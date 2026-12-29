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
export const CCTV_PROBE_RADIUS_KM = 25;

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
  cctv: Object.freeze({
    costMb: 40,
    dwell: 'long',
    constrained: false,
    roles: Object.freeze([null, null, null, null, null, 'keep', 'on']),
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
    'weather-lightning',
    'earthquakes',
    'weather-cyclones',
    'transit',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'fire-perimeters',
    'local-firms',
    'rail',
    'weather-radar',
    'transit',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'transit',
    'rail',
    'local-firms',
    'fire-perimeters',
    'cctv',
  ]),
  Object.freeze([
    'flights',
    'military',
    'ais-live-vessels',
    'traffic',
    'transit',
    'rail',
    'cctv',
    'local-firms',
    'fire-perimeters',
  ]),
]);

/** Measured cold heap cost in MB for a layer id. */
export function costMbOf(layerId) {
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
 * @param {boolean|null|undefined} [input.camerasNear] Result of `cctv.hasCamerasNear(lat, lon, 25)`.
 * @param {boolean} [input.allowCctvProbe=true] Whether a cold Cameras probe is still permitted this page load.
 * @param {boolean} [input.includeLongDwell=false] Whether the 2.6 s long dwell has elapsed.
 * @param {Iterable<string>} [input.resumeAutoIds] Layers that were auto-owned right before a renderer switch (eligible to restore even when their band role is `'keep'`).
 * @param {object|null} [input.policy] Optional host policy overrides (`layerPolicy`, `priorityFor`, `priorities`, `roleFor`, `maxAuto`, `budgetMb`, `maxHeavyAuto`, `reclaimOnRetire`, `coverageCheck`).
 * @returns {{
 *   enable: string[],
 *   retire: string[],
 *   reclaim: string[],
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
  timeCapable = (id) => id === 'satellites',
  coverageOverrides = null,
  camerasNear = undefined,
  allowCctvProbe = true,
  includeLongDwell = false,
  resumeAutoIds = [],
  policy: hostPolicy = null,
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

  const policyEntry = (id) =>
    hostPolicy?.layerPolicy && Object.hasOwn(hostPolicy.layerPolicy, id)
      ? hostPolicy.layerPolicy[id]
      : LAYER_POLICY[id];
  const costOf = (id) => {
    const entry = policyEntry(id);
    return Number.isFinite(entry?.costMb) ? entry.costMb : costMbOf(id);
  };
  const roleOf = (id, entry) => {
    if (!entry) return null;
    if (typeof hostPolicy?.roleFor === 'function') {
      const override = hostPolicy.roleFor(id, band, entry, {
        profile,
        autoActiveIds: auto,
      });
      if (override !== undefined) return override;
    }
    return entry.roles?.[band] ?? null;
  };
  const shouldReclaim = (id) =>
    typeof hostPolicy?.reclaimOnRetire === 'function'
      ? Boolean(hostPolicy.reclaimOnRetire(id, profile))
      : profile === 'constrained';

  const priority =
    (typeof hostPolicy?.priorityFor === 'function'
      ? hostPolicy.priorityFor(band, { profile, autoActiveIds: auto })
      : null) ||
    hostPolicy?.priorities?.[band] ||
    PRIORITY[band];
  if (!priority) {
    return {
      enable: [],
      retire: [],
      reclaim: [],
      deferred: [],
      probe: [],
      skipped: [],
    };
  }

  const budgetMb =
    Number.isFinite(hostPolicy?.budgetMb) && hostPolicy.budgetMb > 0
      ? hostPolicy.budgetMb
      : (SESSION_BUDGET_MB[profile] ?? SESSION_BUDGET_MB.desktop);
  const maxAuto =
    Number.isFinite(hostPolicy?.maxAuto) && hostPolicy.maxAuto >= 0
      ? hostPolicy.maxAuto
      : (MAX_AUTO[profile] ?? MAX_AUTO.desktop);
  const maxHeavyAuto =
    typeof hostPolicy?.maxHeavyAuto === 'number' &&
    !Number.isNaN(hostPolicy.maxHeavyAuto) &&
    hostPolicy.maxHeavyAuto >= 0
      ? hostPolicy.maxHeavyAuto
      : (MAX_HEAVY_AUTO[profile] ?? MAX_HEAVY_AUTO.desktop);
  let spentMb = 0;
  for (const id of hydrated) spentMb += costOf(id);

  // Reserve cap slots upfront for currently selected/followed automatic layers
  // so they cannot be retired without pushing the live count over `maxAuto`.
  const protectedAuto = new Set();
  let protectedHeavyCount = 0;
  for (const id of auto) {
    if (protectedIds.has(id)) {
      protectedAuto.add(id);
      if (costOf(id) > LIGHT_FLOOR_MB) protectedHeavyCount += 1;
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
    if (id === 'cctv') {
      if (camerasNear === false) return false;
      if (camerasNear === true) return true;
      // Catalog cold (`null` or `undefined`): probe when not yet owned; keep if already on.
      return isOn;
    }
    if (typeof hostPolicy?.coverageCheck === 'function') {
      const result = hostPolicy.coverageCheck(id, lookAt, { on: isOn });
      if (typeof result === 'boolean') return result;
    }
    return covers(id, lookAt, { on: isOn, overrides: coverageOverrides });
  };

  const eligibleCtx = Object.freeze({ band, profile });
  const canKeepOwned = (otherId) => {
    const otherPolicy = policyEntry(otherId);
    if (!roleOf(otherId, otherPolicy)) return false;
    if (registered && !registered.has(otherId)) return false;
    if (profile === 'constrained' && !otherPolicy.constrained) return false;
    if (timeMode === 'replay' && !timeCapable(otherId)) return false;
    if (eligible(otherId, eligibleCtx) === false) return false;
    if (!isCovered(otherId, true)) return false;
    return true;
  };

  // Compute hydrated non-protected auto layers that will definitely be retired
  // and reclaimed if `candidateId` is admitted (either ineligible for this
  // band or lower-priority heavy layers bumped by `maxHeavyAuto`).
  const replaceableAutoFor = (candidateId) => {
    const isConstrained = profile === 'constrained';
    const fillsHeavyCap = isConstrained && ownedHeavyCount + 1 >= maxHeavyAuto;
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
      if (!shouldReclaim(otherId)) continue;
      const otherCost = costOf(otherId);
      const bumpedHeavy = fillsHeavyCap && otherCost > LIGHT_FLOOR_MB;
      if (!canKeepOwned(otherId) || bumpedHeavy) {
        ids.push(otherId);
        mb += otherCost;
      }
    }
    return { ids, mb };
  };

  for (const id of priority) {
    const policy = policyEntry(id);
    if (!policy) continue;
    const role = roleOf(id, policy);
    if (!role) continue;

    const isOwned = auto.has(id);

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
      if (eligible(id, eligibleCtx) === false) {
        skipped.push({ id, reason: 'eligible' });
        continue;
      }
      if (!isCovered(id, true)) {
        skipped.push({ id, reason: 'coverage' });
        continue;
      }
      const isHeavy = costOf(id) > LIGHT_FLOOR_MB;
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
    if (eligible(id, eligibleCtx) === false) {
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
    const cost = costOf(id);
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
    reclaim: retire.filter((id) => shouldReclaim(id)),
    deferred,
    probe,
    skipped,
  };
}
