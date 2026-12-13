import {
  LAYER_RESTORE_ORIGINS,
  SMART_LAYER_ORIGIN,
  isExplicitLayerStateOrigin,
} from '../data/layerState.js';
import { layerOfferable } from '../data/layerOfferable.js';
import { groundAtViewCentre } from '../render/viewCentre.js';
import { findDraw } from '../render/rendererOf.js';
import {
  ACTIVITY_ENTER_HEIGHT_M,
  convergesOnActivity,
} from '../data/transitActivity.js';
import { greatCircleKm } from '../geoDistance.js';
import { covers, lookAtPoint } from './coverage.js';
import { createLayerQuality, layerLimits } from './adaptive.js';
import {
  BAND_IDS,
  CCTV_KEEP_SLACK_KM,
  CORE_REPLAY_LAYERS,
  CCTV_PROBE_RADIUS_KM,
  LAYER_POLICY,
  LIGHT_FLOOR_MB,
  LONG_DWELL_MS,
  MAX_HEAVY_AUTO,
  priorityFor,
  PROBE_TIMEOUT_MS,
  RETRY_BACKOFF_MS,
  retryCooldownMs,
  SESSION_BUDGET_MB,
  SETTLE_MS,
  TIME_SETTLE_MS,
  bandFor,
  costMbOf,
  fitTransitBudget,
  mobileVolumeCapFor,
  nextBand,
  planSmartLayers,
  profileOf,
  timeModeOf,
} from './policy.js';
import {
  readSmartLayersEnabled,
  writeSmartLayersEnabled,
} from './preference.js';

/** Matches `MOVE_END_WAIT_MS` in `render/camera/events.js`: `moveEnd` fires 500 ms after motion stops. */
const MOVE_END_WAIT_MS = 500;

/** Duration of the smooth `0 -> 1` opacity arrival dissolve when Smart Layers enables a layer. */
export const ENABLE_DISSOLVE_MS = 380;

/** Duration of the smooth `1 -> 0` opacity retirement dissolve before Smart Layers disables a layer. */
export const RETIRE_DISSOLVE_MS = 240;

/**
 * Stagger delay (ms) between consecutive concurrent light/warm layer enables
 * in the same settle batch so multi-layer zoom-down transitions spread across
 * frames instead of piling onto one frame while 3D Tiles stream. Wave 0 runs
 * immediately (0 ms).
 */
export const ENABLE_WAVE_STAGGER_MS = 90;

/** Draw-port set & `rasterShell` field id prefixes owned by each Smart Layer. */
const LAYER_DRAW_PREFIXES = Object.freeze({
  'local-firms': ['firms:'],
  'weather-radar': ['weather-shell:radar:'],
  'weather-lightning': ['weather-shell:lightning:'],
  'weather-cyclones': ['weather-cyclones:'],
  earthquakes: ['earthquakes:'],
  'fire-perimeters': ['fire-perimeters:'],
  flights: ['flights-icons:'],
  military: ['military-icons:'],
  'ais-live-vessels': ['ais-vessels:'],
  transit: ['transit:'],
  rail: ['rail:'],
  cctv: ['cctv:'],
  bikeshare: ['bikeshare:'],
  traffic: ['traffic:'],
  satellites: ['satellites:'],
  'air-quality': ['air-quality:', 'air-quality-shell:'],
  'local-datacenters': ['local-datacenters:'],
});

function smoothstep01(t) {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

function defaultTimers() {
  return {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    now: () => Date.now(),
  };
}

function normalizeProtectedIds(value) {
  if (!value) return new Set();
  if (typeof value === 'string') return new Set([value]);
  return new Set(value);
}

function orderByPriority(layerIds, bandIndex, tier) {
  const order = priorityFor(bandIndex, tier);
  if (!order || layerIds.length <= 1) return [...layerIds];
  return [...layerIds].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia === -1 && ib === -1) return 0;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/**
 * Pure (DOM-free, Vue-free, i18n-free) Smart Layers controller.
 *
 * Reads the settled camera height, look-at point and world clock, and turns a
 * bounded set of layers on/off with origin `'smart'`. Never alters a layer the
 * person explicitly turned on or off, never writes durable layer state, and
 * starts no new loads while paused. During motion only coverage metadata
 * and a compact, cancellable transit summary can precede normal admission.
 *
 * @param {object} ports
 * @param {object} ports.manager LayerLifecycle-compatible manager.
 * @param {object|null} ports.camera Camera port (`pose`, `viewRectangle`, `on`, `flying`).
 * @param {object|null} [ports.clock] WorldClock port (`isLive`, `now`, `wallNow`, `subscribe`).
 * @param {object} [ports.timers] `{ setTimeout, clearTimeout, now }`.
 * @param {Pick<Storage, 'getItem'|'setItem'>|null} [ports.storage]
 * @param {() => boolean} [ports.paused]
 * @param {() => (string|Iterable<string>|null)} [ports.selectionLayerId]
 * @param {() => ('desktop'|'constrained')} [ports.profile]
 * @param {{preset: string, resolved: string}} [ports.displayQuality]
 * @param {EventTarget} [ports.qualityEvents]
 * @param {object} [ports.frameSignals]
 * @param {() => number} [ports.frameRate]
 * @param {Iterable<string>} [ports.startLayerIds]
 * @param {() => boolean} [ports.hasShareState]
 * @param {object} [ports.host] Host policy hooks (`eligible`, `available`, `timeCapable`, `coverage`, `paused`, `onEvent`, `session`, `setLayerOpacity`, `releaseLayerMemory`).
 * @param {(layerId: string, alpha: number) => (boolean|void)} [ports.setLayerOpacity] Optional opacity hook overriding the default module/draw-port resolver.
 * @param {(layerId: string) => (boolean|void|Promise<boolean|void>)} [ports.releaseLayerMemory] Optional memory-reclaim hook invoked when Smart Layers retires a layer on a constrained device.
 * @param {(cb: (ts: number) => void) => number} [ports.requestAnimationFrame]
 * @param {(handle: number) => void} [ports.cancelAnimationFrame]
 * @param {boolean|(() => boolean)} [ports.reducedMotion]
 */
export function createSmartLayersController({
  manager,
  camera = null,
  clock = null,
  timers = defaultTimers(),
  storage = undefined,
  paused = () => false,
  selectionLayerId = () => null,
  profile = () => profileOf(),
  displayQuality,
  qualityEvents,
  frameSignals,
  frameRate,
  startLayerIds = [],
  hasShareState = () => false,
  host = {},
  setLayerOpacity = null,
  releaseLayerMemory = null,
  requestAnimationFrame = null,
  cancelAnimationFrame = null,
  reducedMotion = null,
} = {}) {
  const configuredStartLayers = new Set(startLayerIds || []);
  const startLayerSet = new Set(startLayerIds || []);
  const subscribers = new Set();

  let smartEnabled = readSmartLayersEnabled(storage);
  let autoActiveIds = new Set();
  let rememberedAutoIds = new Set();
  let pausedAutoIds = new Set();
  let pendingResumeAutoIds = new Set();
  const startupOwnedIds = new Set();
  const sessionLockedOn = new Set();
  const sessionLockedOff = new Set();
  // Confirmed hydrations (settled enabled) vs epoch-keyed in-flight reservations.
  const hydratedIds = new Set();
  const hydrationEpochs = new Map();
  let hydrationEpochSeq = 0;
  const markHydrated = (id) => {
    hydratedIds.add(id);
    hydrationEpochSeq += 1;
    hydrationEpochs.set(id, hydrationEpochSeq);
  };
  const pendingHydrationEpochs = new Map();
  let localHydrationSeq = 0;
  const nextLocalHydrationToken = () => `local:${++localHydrationSeq}`;
  // Queued or loading Smart Layers enables, per-disable records
  // (including Undo and probe retirements), and recently aborted enables.
  const inFlightSmartEnables = new Map();
  const latestEnableById = new Map();
  const pendingWaveCancels = new Set();
  const inFlightDisables = new Set();
  const pendingClearRetryIds = new Set();
  const abortedEnableIds = new Set();
  const cooldown = new Map();
  // Active arrival/retirement opacity dissolves (`id -> { handle, mode, finish }`)
  // and layers currently dimmed below 1 so cancellation/teardown always restores 1.
  const activeDissolves = new Map();
  const dimmedLayerIds = new Set();
  const currentDissolveAlpha = new Map();

  const isReducedMotion = () => {
    if (typeof reducedMotion === 'function') return Boolean(reducedMotion());
    if (typeof reducedMotion === 'boolean') return reducedMotion;
    return Boolean(
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
    );
  };
  const rAF =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : typeof globalThis.requestAnimationFrame === 'function'
        ? (cb) => globalThis.requestAnimationFrame(cb)
        : null;
  const cAF =
    typeof cancelAnimationFrame === 'function'
      ? cancelAnimationFrame
      : typeof globalThis.cancelAnimationFrame === 'function'
        ? (handle) => globalThis.cancelAnimationFrame(handle)
        : () => {};
  const canDissolve = () => typeof rAF === 'function' && !isReducedMotion();
  const dissolveNow = () =>
    typeof requestAnimationFrame === 'function'
      ? timers.now()
      : typeof globalThis.performance?.now === 'function'
        ? globalThis.performance.now()
        : timers.now();
  const readDissolveFrameNow = (frameTs, startTs) =>
    typeof requestAnimationFrame === 'function'
      ? Number.isFinite(frameTs) && frameTs >= startTs
        ? frameTs
        : timers.now()
      : Number.isFinite(frameTs)
        ? frameTs
        : dissolveNow();

  const applyLayerOpacity = (id, alpha, { forEnable = false } = {}) => {
    const clamped = Math.max(
      0,
      Math.min(1, Number.isFinite(alpha) ? alpha : 1),
    );
    let handled = false;
    if (typeof setLayerOpacity === 'function') {
      try {
        handled = setLayerOpacity(id, clamped) !== false;
      } catch {
        handled = false;
      }
    } else if (typeof host?.setLayerOpacity === 'function') {
      try {
        handled = host.setLayerOpacity(id, clamped) !== false;
      } catch {
        handled = false;
      }
    } else if (typeof manager?.setLayerOpacity === 'function') {
      try {
        handled = manager.setLayerOpacity(id, clamped) !== false;
      } catch {
        handled = false;
      }
    } else {
      const mod = manager?.layers?.get?.(id)?.module ?? null;
      if (typeof mod?.setLayerOpacity === 'function') {
        try {
          mod.setLayerOpacity(clamped);
          handled = true;
        } catch {
          // Isolate layer opacity errors so Smart Layers never stalls.
        }
      }
      const prefixes = LAYER_DRAW_PREFIXES[id];
      if (prefixes && (!handled || id === 'local-firms' || id === 'transit')) {
        const draw = findDraw(manager?.viewer);
        if (typeof draw?.setPrefixAlpha === 'function') {
          try {
            const matchedLive = draw.setPrefixAlpha(prefixes, clamped);
            if (matchedLive || forEnable) handled = true;
          } catch {
            // Isolate draw-port opacity errors.
          }
        }
      }
    }
    if (handled) {
      if (clamped < 1) {
        dimmedLayerIds.add(id);
        currentDissolveAlpha.set(id, clamped);
      } else {
        dimmedLayerIds.delete(id);
        currentDissolveAlpha.delete(id);
      }
    } else if (clamped >= 1) {
      dimmedLayerIds.delete(id);
      currentDissolveAlpha.delete(id);
    }
    return handled;
  };

  const cancelDissolve = (id, { restoreFull = true } = {}) => {
    const entry = activeDissolves.get(id);
    if (entry) entry.finish(false);
    if (restoreFull && dimmedLayerIds.has(id)) {
      applyLayerOpacity(id, 1);
    }
  };

  const cancelAllDissolves = ({ restoreFull = true } = {}) => {
    for (const id of [...activeDissolves.keys()]) {
      cancelDissolve(id, { restoreFull });
    }
    if (restoreFull) {
      for (const id of [...dimmedLayerIds]) {
        applyLayerOpacity(id, 1);
      }
    }
  };

  const runDissolve = (
    id,
    from,
    to,
    durationMs,
    { mode = 'in', signal = null, skipInitialApply = false } = {},
  ) => {
    cancelDissolve(id, { restoreFull: false });
    if (
      destroyed ||
      signal?.aborted ||
      !(durationMs > 0) ||
      typeof rAF !== 'function'
    ) {
      applyLayerOpacity(id, to);
      return Promise.resolve(!destroyed && !signal?.aborted);
    }
    const startTs = dissolveNow();
    if (!skipInitialApply && currentDissolveAlpha.get(id) !== from) {
      applyLayerOpacity(id, from);
    }
    return new Promise((resolve) => {
      const entry = {
        mode,
        handle: null,
        done: false,
        finish(completed) {
          if (entry.done) return;
          entry.done = true;
          if (entry.handle != null) {
            try {
              cAF(entry.handle);
            } catch {
              // ignore
            }
            entry.handle = null;
          }
          signal?.removeEventListener?.('abort', onAbort);
          if (activeDissolves.get(id) === entry) activeDissolves.delete(id);
          resolve(completed);
        },
      };
      const onAbort = () => {
        entry.finish(false);
        const alpha = currentDissolveAlpha.get(id);
        // A reversal during the fade should retrace the remaining distance
        // instead of flashing the outgoing layer back to full brightness.
        if (
          mode === 'out' &&
          cameraMoving &&
          quality.tier() &&
          readProfile() === 'desktop' &&
          smartEnabled &&
          !destroyed &&
          !isPaused() &&
          canDissolve() &&
          alpha > 0 &&
          alpha < 1
        ) {
          void runDissolve(id, alpha, 1, RETIRE_DISSOLVE_MS * (1 - alpha), {
            mode: 'restore',
            skipInitialApply: true,
          });
        } else if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      activeDissolves.set(id, entry);

      const step = (frameTs) => {
        if (entry.done) return;
        entry.handle = null;
        if (destroyed || signal?.aborted) {
          entry.finish(false);
          if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
          return;
        }
        const nowTs = readDissolveFrameNow(frameTs, startTs);
        const progress = Math.max(
          0,
          Math.min(1, (nowTs - startTs) / durationMs),
        );
        const alpha = from + (to - from) * smoothstep01(progress);
        applyLayerOpacity(id, alpha);
        if (progress >= 1) {
          entry.finish(true);
          return;
        }
        entry.handle = rAF(step);
      };

      entry.handle = rAF(step);
    });
  };

  let band = null;
  // With a recorded timeline even a brief pause just behind now must
  // release live-only layers. Other hosts retain the live-edge allowance.
  const readTimeMode = () =>
    host?.exactReplay && clock?.isLive?.() === false
      ? 'replay'
      : timeModeOf(clock);
  let timeMode = readTimeMode();
  let observedTimeMode = timeMode;
  const timeCapable = (id) =>
    typeof host?.timeCapable === 'function'
      ? Boolean(host.timeCapable(id))
      : CORE_REPLAY_LAYERS.has(id);
  let phase = 'starting';
  let lastTransition = null;
  let transitionSeq = 0;
  let generation = 0;
  let destroyed = false;
  let undoRequestingContext = null;
  let undoRequestingLayerId = null;
  let undoEpoch = 0;
  const activeUndos = new Set();
  const hasAnyUndoAborted = (id) => {
    for (const ctx of activeUndos) {
      if (ctx.aborted.has(id)) return true;
    }
    return false;
  };
  const deleteUndoAborted = (id) => {
    for (const ctx of activeUndos) ctx.aborted.delete(id);
  };
  const clearAllUndoAborted = () => {
    for (const ctx of activeUndos) ctx.aborted.clear();
  };
  const markUndoSuperseded = (id, { excludeContext = null } = {}) => {
    for (const ctx of activeUndos) {
      if (ctx === excludeContext) continue;
      ctx.superseded.add(id);
    }
  };
  const markAllUndosSuperseded = () => {
    for (const ctx of activeUndos) {
      ctx.supersededAll = true;
      ctx.aborted.clear();
    }
  };
  let suppressNextResumeEval = false;
  let suppressCurrentMotionEnd = false;
  let clearMotionPose = null;
  const readPoseSnapshot = () => {
    const p = typeof camera?.pose === 'function' ? camera.pose() : null;
    if (!p || typeof p !== 'object') return null;
    return {
      lat: p.lat,
      lon: p.lon,
      height: p.height,
      heading: p.heading,
      pitch: p.pitch,
      roll: p.roll,
    };
  };
  const poseChangedSince = (snap) => {
    if (!snap) return false;
    const p = readPoseSnapshot();
    if (!p) return false;
    const diff = (a, b) =>
      Number.isFinite(a) && Number.isFinite(b) ? a !== b : false;
    return (
      diff(p.height, snap.height) ||
      diff(p.lat, snap.lat) ||
      diff(p.lon, snap.lon) ||
      diff(p.heading, snap.heading) ||
      diff(p.pitch, snap.pitch) ||
      diff(p.roll, snap.roll)
    );
  };
  const pendingPinIds = new Set();

  let settleTimer = null;
  let longDwellTimer = null;
  let timeSettleTimer = null;
  let pendingTimeMode = null;
  let pendingSettledTimeMode = null;
  let probe = null;
  let cctvColdProbeAttempted = false;
  let probedCctvPendingReconcile = false;
  let probedCctvRetryUsed = false;
  let activeAbort = null;

  let cameraMoving = false;
  let sawMoveStart = false;
  let lastActivityAt = 0;
  let pendingTrigger = null;
  let dormantBaselineReady = false;
  let pendingSessionResume = false;
  let initialSessionRestorePending = false;
  let wasPaused = false;
  // Set when the presenter reports that the current transition toast is visible
  // or queued behind another toast, so stage 2 (long dwell) or a Cameras probe
  // merges into the same Undo transition.
  let activeToastTransitionId = null;
  let visibleToastId = null;
  const dismissMotionToast = () => {
    if (activeToastTransitionId == null) return;
    activeToastTransitionId = null;
    notify({ type: 'hide-toast' });
  };

  let lastClockJumps =
    typeof clock?.getState === 'function'
      ? (clock.getState()?.jumps ?? null)
      : null;
  let lastClockTimeMs = typeof clock?.now === 'function' ? clock.now() : null;

  const isPaused = () => Boolean(paused?.()) || Boolean(host?.paused?.());

  const readProfile = () => {
    const value = typeof profile === 'function' ? profile() : profile;
    return value === 'constrained' ? 'constrained' : 'desktop';
  };

  const quality = createLayerQuality();
  quality.configure(displayQuality);
  const settleDelay = () => layerLimits(readProfile(), quality.tier()).settleMs;
  let stopSampling;
  const sampleMotion = () => {
    stopSampling?.();
    stopSampling = undefined;
    if (cameraMoving && smartEnabled && quality.adaptive() && !isPaused()) {
      stopSampling = frameSignals?.on?.('frame', (cost) =>
        quality.sample(cost, frameRate?.()),
      );
    }
  };

  const readRows = () =>
    typeof manager?.getAll === 'function' ? manager.getAll() || [] : [];

  const isRowSettledEnabled = (row) => Boolean(row && row.enabled === true);

  const isRowActive = (row) => {
    if (!row) return false;
    // Ignore an 'enabling' state that belongs solely to our own cancelled
    // request still unwinding in LayerLifecycle.
    if (row.lifecycleState === 'enabling' && abortedEnableIds.has(row.id)) {
      return false;
    }
    if (typeof manager?.isEffectivelyEnabled === 'function') {
      return manager.isEffectivelyEnabled(row.id);
    }
    if (row.lifecycleState === 'disabling') return false;
    if (row.enabled === true) return true;
    if (row.lifecycleState === 'enabling') return true;
    return false;
  };

  const isLayerEnabledOrEnabling = (id) => {
    const row = readRows().find((entry) => entry.id === id);
    if (row) return isRowActive(row);
    return Boolean(manager?.isEnabled?.(id));
  };

  /**
   * Release stale `sessionLockedOn` entries for layers that are settled OFF
   * (e.g. disabled by a share restore), preserving locks only for layers that
   * are currently enabled/enabling or have a pending user enable.
   */
  const pruneInactiveLockedOn = () => {
    let changed = false;
    for (const id of [...sessionLockedOn]) {
      if (!isLayerEnabledOrEnabling(id) && !pendingHydrationEpochs.has(id)) {
        sessionLockedOn.delete(id);
        changed = true;
      }
    }
    return changed;
  };

  const cctvModule = () => manager?.layers?.get?.('cctv')?.module ?? null;

  const isClearAllActive = () => {
    const layers = manager?.layers;
    if (!layers || typeof layers.values !== 'function') return false;
    for (const entry of layers.values()) {
      if (entry?.clearVisibilityReservation) return true;
    }
    return false;
  };

  const hasInFlightDisable = (id) => {
    for (const rec of inFlightDisables) {
      if (rec.id === id) return true;
    }
    return false;
  };

  const startDisable = (id) => {
    const rec = {
      id,
      superseded: false,
      clearPending: false,
      hydrationEpoch: hydrationEpochs.get(id) ?? null,
    };
    inFlightDisables.add(rec);
    return rec;
  };

  const finishDisable = (rec) => {
    inFlightDisables.delete(rec);
  };

  const markDisablesSuperseded = (id, { releaseAuto = false } = {}) => {
    pendingClearRetryIds.delete(id);
    let supersededAny = false;
    for (const rec of inFlightDisables) {
      if (rec.id === id) {
        rec.superseded = true;
        rec.clearPending = false;
        supersededAny = true;
      }
    }
    if (releaseAuto && supersededAny) {
      let changed = false;
      if (autoActiveIds.delete(id)) changed = true;
      pausedAutoIds.delete(id);
      rememberedAutoIds.delete(id);
      pendingResumeAutoIds.delete(id);
      startupOwnedIds.delete(id);
      startLayerSet.delete(id);
      if (changed) emitChange();
    }
  };

  const markDisablesCleared = ({
    excludeId = null,
    stillEnabled = null,
  } = {}) => {
    for (const rec of inFlightDisables) {
      if (rec.id === excludeId) continue;
      if (rec.superseded) continue;
      if (stillEnabled?.has(rec.id)) continue;
      if (sessionLockedOn.has(rec.id)) continue;
      if (isLayerEnabledOrEnabling(rec.id)) continue;
      rec.clearPending = true;
    }
  };

  const handleClearDisableFailure = (rec, ok) => {
    if (ok || rec.superseded || !rec.clearPending) return false;
    if (
      destroyed ||
      sessionLockedOn.has(rec.id) ||
      !isLayerEnabledOrEnabling(rec.id)
    ) {
      return true;
    }
    if (isPaused()) {
      pendingClearRetryIds.add(rec.id);
      return true;
    }
    void Promise.resolve(
      manager?.setEnabled?.(rec.id, false, { origin: 'user' }),
    ).catch(() => {});
    return true;
  };

  const flushPendingClearRetries = () => {
    if (destroyed || isPaused() || pendingClearRetryIds.size === 0) return;
    for (const id of [...pendingClearRetryIds]) {
      pendingClearRetryIds.delete(id);
      if (!sessionLockedOn.has(id) && isLayerEnabledOrEnabling(id)) {
        void Promise.resolve(
          manager?.setEnabled?.(id, false, { origin: 'user' }),
        ).catch(() => {});
      }
    }
  };

  // `on` widens the radius by the keep slack: Cameras that Smart Layers has
  // on stay on while the view pans along a metro's edge.
  const queryCamerasNear = (lookAt, { on = false } = {}) => {
    const mod = cctvModule();
    if (!mod || typeof mod.hasCamerasNear !== 'function') return undefined;
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    return mod.hasCamerasNear(
      lookAt.lat,
      lookAt.lon,
      CCTV_PROBE_RADIUS_KM + (on ? CCTV_KEEP_SLACK_KM : 0),
    );
  };

  const emitHostEvent = (event) => {
    if (typeof host?.onEvent !== 'function') return;
    try {
      host.onEvent(event);
    } catch {
      // Telemetry failures never affect layer control.
    }
  };

  const notify = (event) => {
    for (const listener of [...subscribers]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures.
      }
    }
  };

  const getState = () => ({
    enabled: smartEnabled,
    phase,
    band,
    timeMode: host?.exactReplay ? readTimeMode() : timeMode,
    profile: readProfile(),
    ...(quality.tier() && { tier: quality.tier() }),
    autoActiveIds: [...autoActiveIds],
    sessionLockedOn: [...sessionLockedOn],
    sessionLockedOff: [...sessionLockedOff],
    paused: isPaused(),
  });

  // A module is told it is automatic every time, not only when that changes
  // here: a module built after its layer was adopted (a renderer switch hands
  // the ownership over in `host.session`) has not heard it yet.
  const autoManagedNotified = new Set();
  const transitBudget = (mod) =>
    fitTransitBudget(
      mod?.activityCoverage?.(),
      readProfile(),
      quality.tier(),
      new Set([...hydratedIds, ...pendingHydrationEpochs.keys()]),
    );
  let syncedTier;
  let syncedProfile;
  const syncAutoManagedModules = ({ clearAll = false } = {}) => {
    if (!manager?.layers?.get) return;
    const activeProfile = readProfile();
    syncedTier = quality.tier();
    syncedProfile = activeProfile;
    // A layer Smart Layers is switching on, or probing, is told before its
    // enable runs: what it draws on arrival must already be the automatic
    // presentation, not the one a person's own toggle gets.
    const arriving = new Set(inFlightSmartEnables.keys());
    if (probe || probedCctvPendingReconcile) arriving.add('cctv');
    const toCheck = new Set([
      ...autoManagedNotified,
      ...autoActiveIds,
      ...arriving,
    ]);
    for (const id of toCheck) {
      const next =
        !clearAll &&
        (autoActiveIds.has(id) ||
          (arriving.has(id) && !sessionLockedOn.has(id)));
      if (!next && !autoManagedNotified.has(id)) continue;
      const mod = manager.layers.get(id)?.module ?? null;
      if (typeof mod?.setAutoManaged === 'function') {
        try {
          if (next) {
            mod.setActivityTier?.(quality.tier());
            mod.setAutoManaged(true);
          } else if (!clearAll && sessionLockedOn.has(id)) {
            mod.setAutoManaged(false, { promote: true });
          } else {
            mod.setAutoManaged(false);
          }
        } catch {
          // Isolate module hooks so Smart Layers never stalls.
        }
      }
      if (typeof mod?.setVolumeCap === 'function') {
        try {
          const lowLocal =
            (id === 'air-quality' || id === 'bikeshare' || id === 'transit') &&
            syncedTier === 'low';
          const fleet =
            id === 'transit' && next ? transitBudget(mod)?.autoCap : null;
          mod.setVolumeCap(
            next
              ? (fleet ??
                  mobileVolumeCapFor(
                    id,
                    lowLocal ? 'constrained' : activeProfile,
                  ))
              : null,
          );
        } catch {
          // Isolate volume-cap hooks so Smart Layers never stalls.
        }
      }
      if (next) autoManagedNotified.add(id);
      else autoManagedNotified.delete(id);
    }
  };

  /**
   * On constrained/mobile devices, release cached GPU/JS memory for a layer
   * that Smart Layers just retired and refund its budget slot in `hydratedIds`
   * so zooming across bands recycles memory instead of ratcheting monotonically.
   *
   * Requires a confirmed release from at least one release hook (or a module
   * declaring `releasesMemoryOnDisable: true`), and binds the refund to the
   * hydration epoch present when retirement began so a delayed earlier release
   * cannot wipe a newer hydration's budget charge.
   */
  const reclaimRetiredLayer = async (id, options = {}) => {
    if (destroyed || readProfile() !== 'constrained') return false;
    if (
      isLayerEnabledOrEnabling(id) ||
      inFlightSmartEnables.has(id) ||
      sessionLockedOn.has(id)
    ) {
      return false;
    }
    const targetHydrationEpoch =
      options.hydrationEpoch !== undefined
        ? options.hydrationEpoch
        : (hydrationEpochs.get(id) ?? null);
    const pendingTokenAtStart = pendingHydrationEpochs.get(id);
    const canStillReclaim = () =>
      !destroyed &&
      readProfile() === 'constrained' &&
      !isLayerEnabledOrEnabling(id) &&
      !inFlightSmartEnables.has(id) &&
      !sessionLockedOn.has(id) &&
      (hydrationEpochs.get(id) ?? null) === targetHydrationEpoch;

    if (!canStillReclaim()) return false;

    let hadHook = false;
    let released = true;
    if (typeof releaseLayerMemory === 'function') {
      hadHook = true;
      try {
        if ((await releaseLayerMemory(id)) === false) released = false;
      } catch {
        released = false;
      }
    } else {
      if (typeof manager?.releaseLayerMemory === 'function') {
        hadHook = true;
        try {
          if ((await manager.releaseLayerMemory(id)) === false)
            released = false;
        } catch {
          released = false;
        }
      } else {
        const mod = manager?.layers?.get?.(id)?.module ?? null;
        if (typeof mod?.releaseMemory === 'function') {
          hadHook = true;
          try {
            if ((await mod.releaseMemory(manager?.viewer)) === false) {
              released = false;
            }
          } catch {
            released = false;
          }
        } else if (mod?.releasesMemoryOnDisable === true) {
          hadHook = true;
        }
      }
      if (typeof host?.releaseLayerMemory === 'function') {
        if (!canStillReclaim()) return false;
        hadHook = true;
        try {
          if ((await host.releaseLayerMemory(id)) === false) released = false;
        } catch {
          released = false;
        }
      }
    }
    if (hadHook && released && canStillReclaim()) {
      hydratedIds.delete(id);
      if (
        pendingTokenAtStart !== undefined &&
        pendingHydrationEpochs.get(id) === pendingTokenAtStart
      ) {
        pendingHydrationEpochs.delete(id);
      }
      return true;
    }
    return false;
  };

  const emitChange = () => {
    syncAutoManagedModules();
    notify({ type: 'change', state: getState() });
  };

  const ensureAbortSignal = () => {
    if (!activeAbort || activeAbort.signal.aborted) {
      activeAbort = new AbortController();
    }
    return activeAbort.signal;
  };

  const clearWaveTimers = () => {
    if (pendingWaveCancels.size === 0) return;
    for (const cancel of [...pendingWaveCancels]) {
      cancel();
    }
  };

  const cancelEnable = (id) => {
    const enable = inFlightSmartEnables.get(id);
    if (!enable) return;
    enable.cancelWave?.();
    inFlightSmartEnables.delete(id);
    if (pendingHydrationEpochs.get(id) === enable.hydrationToken) {
      pendingHydrationEpochs.delete(id);
    }
    if (dimmedLayerIds.has(id)) cancelDissolve(id, { restoreFull: true });
    enable.controller.abort('smart-layers-cancelled');
  };

  const cancelUnwantedEnables = (retiring) => {
    if (inFlightSmartEnables.size === 0) return;
    const rowsById = new Map(readRows().map((row) => [row.id, row]));
    let ownershipChanged = false;
    for (const id of inFlightSmartEnables.keys()) {
      if (retiring && autoActiveIds.has(id) && !retiring.includes(id)) continue;
      if (!isRowSettledEnabled(rowsById.get(id))) {
        abortedEnableIds.add(id);
        if (autoActiveIds.delete(id)) ownershipChanged = true;
      }
      cancelEnable(id);
    }
    if (ownershipChanged) emitChange();
  };

  const abortRun = () => {
    clearWaveTimers();
    if (activeAbort) {
      try {
        activeAbort.abort('smart-layers-cancelled');
      } catch {
        // ignore
      }
      activeAbort = null;
    }
  };

  const abortActiveApply = () => {
    abortRun();
    cancelUnwantedEnables();
  };

  const clearLongDwellTimer = () => {
    if (longDwellTimer != null) {
      timers.clearTimeout(longDwellTimer);
      longDwellTimer = null;
    }
  };

  const clearSettleTimers = () => {
    if (settleTimer != null) {
      timers.clearTimeout(settleTimer);
      settleTimer = null;
    }
    clearLongDwellTimer();
  };

  const clearTimeTimer = () => {
    if (timeSettleTimer != null) {
      timers.clearTimeout(timeSettleTimer);
      timeSettleTimer = null;
    }
    pendingTimeMode = null;
    pendingSettledTimeMode = null;
  };

  /**
   * Invalidate any in-flight Cameras probe without calling `setEnabled(false)`
   * during camera motion or pause (disabling cancels pending camera arrivals
   * and violates pause silence). Any already-enabled probe layer is marked for
   * silent reconciliation on the next settled unpaused evaluation.
   */
  const invalidateProbe = () => {
    if (!probe) return;
    const current = probe;
    probe = null;
    if (current.timer != null) timers.clearTimeout(current.timer);
    // A probe stopped by a camera move or a pause before the catalog loaded
    // has answered nothing: the next settled view may probe again. One that
    // ran out its time (`PROBE_TIMEOUT_MS`) does not come through here.
    if (queryCamerasNear(current.lookAt) === null) {
      cctvColdProbeAttempted = false;
    }
    if (current.abortController) {
      try {
        current.abortController.abort('smart-layers-probe-cancelled');
      } catch {
        // ignore
      }
    }
    cancelDissolve('cctv', { restoreFull: true });
    if (
      !sessionLockedOn.has('cctv') &&
      !sessionLockedOff.has('cctv') &&
      isLayerEnabledOrEnabling('cctv')
    ) {
      probedCctvPendingReconcile = true;
    }
  };

  const clearAllTimers = () => {
    cancelCoverage();
    clearSettleTimers();
    clearTimeTimer();
    invalidateProbe();
    abortActiveApply();
    pendingTrigger = null;
  };

  const enforceDisjoint = () => {
    for (const id of sessionLockedOn) {
      autoActiveIds.delete(id);
      rememberedAutoIds.delete(id);
      pausedAutoIds.delete(id);
      pendingResumeAutoIds.delete(id);
      startupOwnedIds.delete(id);
      sessionLockedOff.delete(id);
      if (id === 'cctv') probedCctvPendingReconcile = false;
    }
    for (const id of sessionLockedOff) {
      autoActiveIds.delete(id);
      rememberedAutoIds.delete(id);
      pausedAutoIds.delete(id);
      pendingResumeAutoIds.delete(id);
      startupOwnedIds.delete(id);
      if (id === 'cctv') probedCctvPendingReconcile = false;
    }
  };

  const reconcile = () => {
    const rows = readRows();
    const activeSet = new Set();
    for (const row of rows) {
      if (row.enabled === true) {
        if (!hydratedIds.has(row.id)) markHydrated(row.id);
        pendingHydrationEpochs.delete(row.id);
        abortedEnableIds.delete(row.id);
      }
      if (isRowActive(row)) activeSet.add(row.id);
    }
    let changed = false;
    for (const id of [...autoActiveIds]) {
      if (!activeSet.has(id) && !inFlightSmartEnables.has(id)) {
        autoActiveIds.delete(id);
        changed = true;
      }
    }
    enforceDisjoint();
    if (changed) syncAutoManagedModules();
    return changed;
  };

  const adoptLayers = (candidateIds, { markStartup = false } = {}) => {
    let changed = false;
    for (const id of candidateIds) {
      if (sessionLockedOn.has(id) || sessionLockedOff.has(id)) continue;
      if (!isLayerEnabledOrEnabling(id)) continue;
      if (markStartup) startupOwnedIds.add(id);
      if (autoActiveIds.has(id)) continue;
      autoActiveIds.add(id);
      const row = readRows().find((entry) => entry.id === id);
      if (row ? row.enabled === true : manager?.isEnabled?.(id) === true) {
        markHydrated(id);
        pendingHydrationEpochs.delete(id);
      } else if (!pendingHydrationEpochs.has(id)) {
        pendingHydrationEpochs.set(id, nextLocalHydrationToken());
      }
      changed = true;
    }
    if (changed) syncAutoManagedModules();
    return changed;
  };

  // A layer that failed is tried again after a wait that grows with its
  // failures in a row (`retryCooldownMs`). After the short waits the view is
  // planned again by itself, so a layer whose source missed one request
  // arrives without the camera having to move; after the long one it waits
  // for the next settled view, as every other change does.
  const cooldownFailures = new Map();
  let transitCooldownMode = null;
  // The layers a short wait will plan the view again for. Clear All and
  // switching Smart Layers off empty it: what the person cleared stays
  // cleared until the camera next settles somewhere.
  const idleRetryIds = new Set();
  let retryTimer = null;
  const clearRetryTimer = () => {
    if (retryTimer == null) return;
    timers.clearTimeout(retryTimer);
    retryTimer = null;
  };
  const scheduleRetry = () => {
    clearRetryTimer();
    if (destroyed) return;
    let next = Infinity;
    for (const id of [...idleRetryIds]) {
      const until = cooldown.get(id);
      if (until == null) idleRetryIds.delete(id);
      else next = Math.min(next, until);
    }
    if (next === Infinity) return;
    retryTimer = timers.setTimeout(
      () => {
        retryTimer = null;
        const active = activeCooldownIds();
        for (const id of [...idleRetryIds]) {
          if (!active.has(id)) idleRetryIds.delete(id);
        }
        scheduleRetry();
        // A paused, moving or settling view plans itself when it comes to rest.
        if (
          destroyed ||
          !smartEnabled ||
          phase !== 'active' ||
          isPaused() ||
          isClearAllActive() ||
          cameraMoving ||
          camera?.flying === true ||
          settleTimer != null
        )
          return;
        void evaluate('camera');
      },
      Math.max(0, next - timers.now()),
    );
  };
  const startCooldown = (id, activityRetry) => {
    // The lifecycle and the enable both report one failure: it counts once.
    const switched =
      id === 'transit' &&
      transitCooldownMode &&
      activityRetry &&
      activityRetry.mode !== transitCooldownMode;
    if (!switched && (cooldown.get(id) ?? 0) > timers.now()) return;
    if (switched) cooldownFailures.delete(id);
    const failures = (cooldownFailures.get(id) ?? 0) + 1;
    cooldownFailures.set(id, failures);
    let delay = retryCooldownMs(failures);
    if (id === 'transit') {
      // The layer is about to be disabled. Carry its actual service deadline
      // across admission, including the distinction between a route outage
      // and an account throttle that also covers recorded reads.
      transitCooldownMode = activityRetry?.mode ?? null;
      if (activityRetry?.waitMs > 0)
        delay = activityRetry.limited
          ? activityRetry.waitMs
          : Math.max(delay, activityRetry.waitMs);
    }
    cooldown.set(id, timers.now() + delay);
    if (failures <= RETRY_BACKOFF_MS.length) idleRetryIds.add(id);
    else idleRetryIds.delete(id);
    scheduleRetry();
  };
  const cancelIdleRetries = () => {
    idleRetryIds.clear();
    clearRetryTimer();
  };
  const clearCooldowns = () => {
    cooldown.clear();
    cooldownFailures.clear();
    transitCooldownMode = null;
    cancelIdleRetries();
  };

  const activeCooldownIds = () => {
    const now = timers.now();
    const active = new Set();
    for (const [id, until] of cooldown) {
      if (until <= now) cooldown.delete(id);
      else if (
        id !== 'transit' ||
        !transitCooldownMode ||
        activityMode() === transitCooldownMode
      )
        active.add(id);
    }
    return active;
  };

  const offerableLayerIds = (rows) => {
    const ids = new Set();
    for (const row of rows) {
      const override = host?.available?.(row.id);
      if (override === false) continue;
      if (layerOfferable(row, { vouched: override === true })) ids.add(row.id);
    }
    return ids;
  };

  // An oblique camera's footprint may stretch far past the city under
  // the crosshair. Use the renderer's centre ray when it hits the ground.
  const currentFocus = () =>
    (manager?.viewer && groundAtViewCentre(manager.viewer)) ||
    lookAtPoint(camera);

  const readHeightM = () => {
    const pose = typeof camera?.pose === 'function' ? camera.pose() : null;
    return typeof pose?.height === 'number' && !Number.isNaN(pose.height)
      ? pose.height
      : null;
  };

  const emitTransition = ({
    evalGen,
    trigger,
    nextBandValue,
    nextTimeMode,
    enabled,
    retired,
    allowToast,
    mergeWithId = null,
    isSilentCoverageRetire = false,
  }) => {
    if (enabled.length === 0 && retired.length === 0) return null;

    const orderedEnabled = orderByPriority(
      enabled,
      nextBandValue,
      quality.tier(),
    );
    const lead =
      trigger === 'time'
        ? { kind: 'time', timeMode: nextTimeMode }
        : { kind: 'band', band: nextBandValue };

    const canMerge =
      allowToast &&
      !isSilentCoverageRetire &&
      mergeWithId != null &&
      lastTransition != null &&
      lastTransition.id === mergeWithId &&
      activeToastTransitionId === mergeWithId;
    // A zoom that only turns layers off says nothing: something leaving the
    // screen needs no notice, and the AUTO chips keep the record. A live /
    // replay switch still names what it turned off.
    allowToast =
      allowToast &&
      (canMerge ||
        orderedEnabled.length > 0 ||
        trigger === 'time' ||
        trigger === 'switch_on');

    let transition;
    if (canMerge) {
      const mergedEnabled = orderByPriority(
        [...new Set([...lastTransition.enabled, ...orderedEnabled])],
        nextBandValue,
        quality.tier(),
      );
      const mergedRetired = [
        ...new Set([...lastTransition.retired, ...retired]),
      ].filter((id) => !mergedEnabled.includes(id));
      lastTransition = {
        ...lastTransition,
        evalGen,
        enabled: mergedEnabled,
        retired: mergedRetired,
      };
      transition = { ...lastTransition, merged: true };
    } else {
      const id = ++transitionSeq;
      transition = {
        id,
        evalGen,
        at: timers.now(),
        lead,
        band: nextBandValue,
        enabled: [...orderedEnabled],
        retired: [...retired],
        merged: false,
      };
      // Silent transitions (e.g. pan coverage retirement, start, resume) must
      // never wipe an already-visible toast's Undo target.
      if (allowToast && !isSilentCoverageRetire) {
        lastTransition = {
          id,
          evalGen,
          at: transition.at,
          lead,
          band: nextBandValue,
          enabled: [...orderedEnabled],
          retired: [...retired],
        };
      }
    }

    if (allowToast && !isSilentCoverageRetire) {
      const gradation = BAND_IDS[nextBandValue] ?? BAND_IDS[0];
      const payload = {
        name: 'smart_layers.applied',
        gradation,
        trigger,
        timeMode: nextTimeMode,
        profile: readProfile(),
      };
      if (orderedEnabled.length) payload.layersOn = [...orderedEnabled];
      if (retired.length) payload.layersOff = [...retired];
      emitHostEvent(payload);
      notify({ type: 'transition', transition });
    }

    return transition.id;
  };

  const retractFailedFromTransition = (transitionId, layerId) => {
    if (
      transitionId == null ||
      !lastTransition ||
      lastTransition.id !== transitionId
    ) {
      return;
    }
    if (!lastTransition.enabled.includes(layerId)) return;
    const remainingEnabled = lastTransition.enabled.filter(
      (id) => id !== layerId,
    );
    if (remainingEnabled.length === 0 && lastTransition.retired.length === 0) {
      lastTransition = null;
      if (activeToastTransitionId === transitionId) {
        activeToastTransitionId = null;
      }
      notify({ type: 'hide-toast' });
      return;
    }
    lastTransition = { ...lastTransition, enabled: remainingEnabled };
    if (activeToastTransitionId === transitionId) {
      notify({
        type: 'transition',
        transition: { ...lastTransition, merged: true },
      });
    }
  };

  const isCctvDrawnAndReady = () => {
    const rows = readRows();
    const row = rows.find((entry) => entry.id === 'cctv');
    if (row) {
      return row.enabled === true && row.stats?.lastUpdate != null;
    }
    return manager?.isEnabled?.('cctv') === true;
  };

  const retireCctvSilentlyIfSettled = () => {
    if (
      destroyed ||
      isPaused() ||
      isClearAllActive() ||
      cameraMoving ||
      camera?.flying === true
    ) {
      if (
        !sessionLockedOn.has('cctv') &&
        !sessionLockedOff.has('cctv') &&
        isLayerEnabledOrEnabling('cctv')
      ) {
        probedCctvPendingReconcile = true;
      }
      return;
    }
    if (sessionLockedOn.has('cctv') || sessionLockedOff.has('cctv')) {
      probedCctvPendingReconcile = false;
      return;
    }
    probedCctvPendingReconcile = false;
    const disableRec = startDisable('cctv');
    const keepForReconcile = () => {
      if (
        destroyed ||
        sessionLockedOn.has('cctv') ||
        sessionLockedOff.has('cctv') ||
        !isLayerEnabledOrEnabling('cctv')
      ) {
        return;
      }
      // The layer stays on: a probe that primed its dissolve at 0 and then
      // timed out must not leave it enabled but invisible.
      if (dimmedLayerIds.has('cctv')) applyLayerOpacity('cctv', 1);
      probedCctvPendingReconcile = true;
      if (smartEnabled && !autoActiveIds.has('cctv')) {
        autoActiveIds.add('cctv');
        emitChange();
      }
      if (
        smartEnabled &&
        !probedCctvRetryUsed &&
        !isPaused() &&
        !isClearAllActive() &&
        !cameraMoving &&
        camera?.flying !== true &&
        settleTimer == null &&
        longDwellTimer == null &&
        phase === 'active'
      ) {
        probedCctvRetryUsed = true;
        scheduleSettle('resume', { delayMs: SETTLE_MS });
      }
    };
    // Never pass an abort signal to a Smart Layers disable: LayerLifecycle
    // compensates a cancelled disable by re-enabling the layer.
    void Promise.resolve(
      manager?.setEnabled?.('cctv', false, {
        origin: SMART_LAYER_ORIGIN,
      }),
    )
      .then((result) => {
        finishDisable(disableRec);
        if (destroyed) return;
        const ok = result !== false;
        if (ok) {
          if (
            !inFlightSmartEnables.has('cctv') &&
            !isLayerEnabledOrEnabling('cctv')
          ) {
            const removed = autoActiveIds.delete('cctv');
            void reclaimRetiredLayer('cctv', {
              hydrationEpoch: disableRec.hydrationEpoch,
            });
            if (removed) emitChange();
          }
          return;
        }
        if (handleClearDisableFailure(disableRec, false)) return;
        if (disableRec.superseded) return;
        keepForReconcile();
      })
      .catch(() => {
        finishDisable(disableRec);
        if (handleClearDisableFailure(disableRec, false)) return;
        if (disableRec.superseded) return;
        keepForReconcile();
      });
  };

  /**
   * True when an enabled layer finished its initial fetch with an error and has
   * never loaded a snapshot (`lastUpdate == null`). Layers with prior data that
   * hit a transient refresh error or enter fallback keep their last good state.
   */
  const isInitialFetchUnavailable = (row) => {
    if (!row || row.enabled !== true) return false;
    if (
      row.lifecycleState === 'enabling' ||
      row.lifecycleState === 'disabling'
    ) {
      return false;
    }
    const stats = row.stats;
    if (!stats || typeof stats !== 'object') return false;
    if (stats.loading === true || stats.refreshing === true) return false;
    if (stats.lastUpdate != null) return false;
    return Boolean(
      (typeof stats.error === 'string' && stats.error.trim().length > 0) ||
      (typeof stats.managerRefreshError === 'string' &&
        stats.managerRefreshError.trim().length > 0),
    );
  };

  /**
   * Silently retire any AUTO-owned layer whose initial fetch failed with zero
   * data so Smart Layers never leaves an `AUTO UNAVAILABLE` badge on the panel.
   * User-pinned layers (`sessionLockedOn`) and non-AUTO layers are untouched.
   */
  const retireAutoUnavailableLayers = (targetLayerId = null) => {
    if (destroyed || !smartEnabled || isPaused() || isClearAllActive()) return;
    const rows = readRows();
    if (!rows.length) return;
    let changed = false;
    for (const row of rows) {
      const id = row?.id;
      if (!id) continue;
      if (targetLayerId && id !== targetLayerId) continue;
      if (!autoActiveIds.has(id)) continue;
      // Data arrived: its next failure is a first one again.
      if (row.enabled === true && row.stats?.lastUpdate != null)
        cooldownFailures.delete(id);
      if (sessionLockedOn.has(id) || sessionLockedOff.has(id)) continue;
      if (inFlightSmartEnables.has(id) || hasInFlightDisable(id)) continue;
      if (id === 'cctv' && probe) continue;
      if (!isInitialFetchUnavailable(row)) continue;

      startCooldown(id, row.stats?.activityRetry);
      autoActiveIds.delete(id);
      startupOwnedIds.delete(id);
      changed = true;
      if (lastTransition && lastTransition.enabled.includes(id)) {
        retractFailedFromTransition(lastTransition.id, id);
      }
      const disableRec = startDisable(id);
      void Promise.resolve(
        manager?.setEnabled?.(id, false, { origin: SMART_LAYER_ORIGIN }),
      )
        .then((result) => {
          finishDisable(disableRec);
          if (destroyed) return;
          const ok = result !== false;
          if (ok) {
            void reclaimRetiredLayer(id, {
              hydrationEpoch: disableRec.hydrationEpoch,
            });
            return;
          }
          if (!ok) {
            if (handleClearDisableFailure(disableRec, false)) return;
            if (disableRec.superseded) return;
            if (
              smartEnabled &&
              !sessionLockedOn.has(id) &&
              !sessionLockedOff.has(id) &&
              isLayerEnabledOrEnabling(id)
            ) {
              autoActiveIds.add(id);
              emitChange();
            }
          }
        })
        .catch(() => {
          finishDisable(disableRec);
          if (handleClearDisableFailure(disableRec, false)) return;
          if (disableRec.superseded) return;
          if (
            smartEnabled &&
            !sessionLockedOn.has(id) &&
            !sessionLockedOff.has(id) &&
            isLayerEnabledOrEnabling(id)
          ) {
            autoActiveIds.add(id);
            emitChange();
          }
        });
    }
    if (changed) emitChange();
  };

  const finalizeProbe = (currentProbe) => {
    if (!probe || probe.token !== currentProbe.token) return;
    if (
      destroyed ||
      !smartEnabled ||
      isPaused() ||
      isClearAllActive() ||
      cameraMoving
    ) {
      invalidateProbe();
      return;
    }
    // Never announce before enable() has succeeded and the first update drew.
    if (!currentProbe.enableSucceeded || !isCctvDrawnAndReady()) return;

    const lookAt = currentFocus() || currentProbe.lookAt;
    const near = queryCamerasNear(lookAt);
    if (near === null) return; // Still loading catalog.

    const finished = probe;
    probe = null;
    if (finished.timer != null) timers.clearTimeout(finished.timer);

    const activeProfile = readProfile();
    const { maxAuto } = layerLimits(activeProfile, quality.tier());
    const maxHeavyAuto =
      MAX_HEAVY_AUTO[activeProfile] ?? MAX_HEAVY_AUTO.desktop;
    const costs = activityCosts();
    const activeHeavyIds = new Set();
    for (const activeId of autoActiveIds) {
      if (activeId !== 'cctv' && costMbOf(activeId, costs) > LIGHT_FLOOR_MB) {
        activeHeavyIds.add(activeId);
      }
    }
    for (const rec of inFlightDisables) {
      if (rec.id !== 'cctv' && costMbOf(rec.id, costs) > LIGHT_FLOOR_MB) {
        activeHeavyIds.add(rec.id);
      }
    }
    const cctvIsHeavy = costMbOf('cctv') > LIGHT_FLOOR_MB;
    if (
      near === true &&
      !sessionLockedOn.has('cctv') &&
      !sessionLockedOff.has('cctv') &&
      (autoActiveIds.has('cctv') ||
        (autoActiveIds.size < maxAuto &&
          (!cctvIsHeavy || activeHeavyIds.size < maxHeavyAuto)))
    ) {
      probedCctvPendingReconcile = false;
      autoActiveIds.add('cctv');
      markHydrated('cctv');
      pendingHydrationEpochs.delete('cctv');
      const mergeId = finished.stageRun?.transitionId ?? null;
      const emittedId = emitTransition({
        evalGen: finished.evalGen,
        trigger: finished.trigger,
        nextBandValue: band ?? finished.band,
        nextTimeMode: timeMode,
        enabled: ['cctv'],
        retired: [],
        allowToast: finished.allowToast,
        mergeWithId: mergeId,
      });
      if (emittedId != null && finished.allowToast && finished.stageRun) {
        finished.stageRun.transitionId = emittedId;
      }
      if (finished.primedDissolve && canDissolve()) {
        void runDissolve('cctv', 0, 1, ENABLE_DISSOLVE_MS, { mode: 'in' });
      } else if (dimmedLayerIds.has('cctv')) {
        applyLayerOpacity('cctv', 1);
      }
      emitChange();
      return;
    }

    // No cameras near (or explicitly claimed): retire silently if not user-owned.
    if (!sessionLockedOn.has('cctv') && !sessionLockedOff.has('cctv')) {
      retireCctvSilentlyIfSettled();
    }
    if (dimmedLayerIds.has('cctv')) applyLayerOpacity('cctv', 1);
  };

  const startCctvProbe = async ({
    evalGen,
    lookAt,
    nextBandValue,
    trigger,
    allowToast,
    stageRun,
  }) => {
    invalidateProbe();
    cctvColdProbeAttempted = true;
    probedCctvRetryUsed = false;
    const token = ++transitionSeq;
    const abortController = new AbortController();
    const currentProbe = {
      token,
      evalGen,
      startedAt: timers.now(),
      lookAt,
      band: nextBandValue,
      trigger,
      allowToast,
      stageRun,
      abortController,
      enableSucceeded: false,
      timer: null,
    };
    probe = currentProbe;
    syncAutoManagedModules();
    const probeHydrationToken = nextLocalHydrationToken();
    pendingHydrationEpochs.set('cctv', probeHydrationToken);

    currentProbe.timer = timers.setTimeout(() => {
      if (!probe || probe.token !== token) return;
      probe = null;
      try {
        abortController.abort('smart-layers-probe-timeout');
      } catch {
        // ignore
      }
      if (pendingHydrationEpochs.get('cctv') === probeHydrationToken) {
        pendingHydrationEpochs.delete('cctv');
      }
      if (!sessionLockedOn.has('cctv') && !sessionLockedOff.has('cctv')) {
        retireCctvSilentlyIfSettled();
      }
    }, PROBE_TIMEOUT_MS);

    const primedDissolve = canDissolve()
      ? applyLayerOpacity('cctv', 0, { forEnable: true })
      : false;
    if (!primedDissolve && isReducedMotion()) {
      applyLayerOpacity('cctv', 1, { forEnable: true });
    }
    currentProbe.primedDissolve = primedDissolve;

    let ok = false;
    try {
      ok =
        (await manager?.setEnabled?.('cctv', true, {
          origin: SMART_LAYER_ORIGIN,
          signal: abortController.signal,
        })) !== false;
    } catch {
      ok = false;
    }

    if (
      destroyed ||
      evalGen !== generation ||
      !probe ||
      probe.token !== token ||
      abortController.signal.aborted
    ) {
      if (primedDissolve && dimmedLayerIds.has('cctv')) {
        applyLayerOpacity('cctv', 1);
      }
      if (pendingHydrationEpochs.get('cctv') === probeHydrationToken) {
        pendingHydrationEpochs.delete('cctv');
      }
      if (
        ok &&
        !sessionLockedOn.has('cctv') &&
        !sessionLockedOff.has('cctv') &&
        isLayerEnabledOrEnabling('cctv')
      ) {
        probedCctvPendingReconcile = true;
      }
      // A probe a camera move cut short can still be loading when the view
      // next settles, and that settle then passes Cameras over as already
      // coming on. Once the load has ended, look at the resting view again.
      // A probe that ran out its time gets that look only if the catalog has
      // loaded since: the view is then answered without another probe.
      const timedOut =
        abortController.signal.reason === 'smart-layers-probe-timeout';
      if (
        !destroyed &&
        smartEnabled &&
        phase === 'active' &&
        (!timedOut || queryCamerasNear(currentFocus() || lookAt) != null) &&
        !probe &&
        !autoActiveIds.has('cctv') &&
        !sessionLockedOn.has('cctv') &&
        !sessionLockedOff.has('cctv') &&
        !isPaused() &&
        !isClearAllActive() &&
        !cameraMoving &&
        camera?.flying !== true &&
        settleTimer == null &&
        longDwellTimer == null
      ) {
        scheduleSettle('pan', { delayMs: SETTLE_MS });
      }
      return;
    }

    if (!ok) {
      if (primedDissolve && dimmedLayerIds.has('cctv')) {
        applyLayerOpacity('cctv', 1);
      }
      probe = null;
      if (currentProbe.timer != null) timers.clearTimeout(currentProbe.timer);
      if (pendingHydrationEpochs.get('cctv') === probeHydrationToken) {
        pendingHydrationEpochs.delete('cctv');
      }
      startCooldown('cctv');
      emitChange();
      return;
    }

    currentProbe.enableSucceeded = true;
    markHydrated('cctv');
    pendingHydrationEpochs.delete('cctv');
    finalizeProbe(currentProbe);
  };

  const loadLayer = async (id, enable) => {
    latestEnableById.set(id, enable);
    cancelDissolve(id, { restoreFull: false });
    const visibleSummary =
      id === 'transit' && transitModule()?.presentingActivity?.();
    const primedDissolve =
      !visibleSummary &&
      canDissolve() &&
      applyLayerOpacity(id, 0, { forEnable: true });
    if (!primedDissolve && isReducedMotion()) {
      applyLayerOpacity(id, 1, { forEnable: true });
    } else if (!primedDissolve && dimmedLayerIds.has(id)) {
      applyLayerOpacity(id, 1);
    }
    let ok = false;
    try {
      ok =
        (await manager?.setEnabled?.(id, true, {
          origin: SMART_LAYER_ORIGIN,
          signal: enable.controller.signal,
        })) !== false;
    } catch {
      ok = false;
    }
    const stillLatestEnable = latestEnableById.get(id) === enable;
    if (id === 'transit' && stillLatestEnable && approach) cancelActivity();
    if (destroyed || !smartEnabled || enable.controller.signal.aborted) {
      if (inFlightSmartEnables.get(id) === enable) {
        inFlightSmartEnables.delete(id);
      }
      if (pendingHydrationEpochs.get(id) === enable.hydrationToken) {
        pendingHydrationEpochs.delete(id);
      }
      if (!destroyed && stillLatestEnable && dimmedLayerIds.has(id)) {
        applyLayerOpacity(id, 1);
      }
      // After a replay seek or on a constrained device, only clean up a
      // cancelled arrival if no newer enable has taken ownership.
      // - If a slow/stub layer ignored the abort signal and finished enabling
      //   anyway (`ok`), disable and reclaim it.
      // - If production LayerLifecycle honoured the abort signal, ran its
      //   cancellation disable, and returned `false` (`!ok` and layer is now
      //   disabled), still invoke reclaim so partial allocations are freed.
      if (
        !destroyed &&
        stillLatestEnable &&
        enable.controller.signal.aborted &&
        (enable.retireAfterCancel || readProfile() === 'constrained') &&
        !sessionLockedOn.has(id) &&
        !sessionLockedOff.has(id) &&
        !inFlightSmartEnables.has(id)
      ) {
        if (ok && isLayerEnabledOrEnabling(id)) {
          abortedEnableIds.delete(id);
          autoActiveIds.delete(id);
          emitChange();
          const disableRec = startDisable(id);
          void Promise.resolve(
            manager?.setEnabled?.(id, false, { origin: SMART_LAYER_ORIGIN }),
          )
            .then((res) => res !== false)
            .catch(() => false)
            .then((disabled) => {
              finishDisable(disableRec);
              if (destroyed || latestEnableById.get(id) !== enable) return;
              if (disabled) {
                void reclaimRetiredLayer(id, {
                  hydrationEpoch: disableRec.hydrationEpoch,
                });
              } else if (
                !handleClearDisableFailure(disableRec, false) &&
                !disableRec.superseded &&
                smartEnabled &&
                !sessionLockedOn.has(id) &&
                !sessionLockedOff.has(id) &&
                isLayerEnabledOrEnabling(id)
              ) {
                if (isPaused()) {
                  pausedAutoIds.add(id);
                } else {
                  autoActiveIds.add(id);
                }
                emitChange();
              }
            });
        } else if (!ok && !isLayerEnabledOrEnabling(id)) {
          void reclaimRetiredLayer(id);
        }
      }
      return false;
    }
    if (ok && stillLatestEnable && autoActiveIds.has(id)) {
      markHydrated(id);
      pendingHydrationEpochs.delete(id);
      abortedEnableIds.delete(id);
      if (
        primedDissolve &&
        canDissolve() &&
        !cameraMoving &&
        !hasInFlightDisable(id)
      ) {
        void runDissolve(id, 0, 1, ENABLE_DISSOLVE_MS, { mode: 'in' });
      } else if (dimmedLayerIds.has(id)) {
        applyLayerOpacity(id, 1);
      }
      emitChange();
      return true;
    }
    if (inFlightSmartEnables.get(id) === enable) {
      inFlightSmartEnables.delete(id);
    }
    if (stillLatestEnable && dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
    if (stillLatestEnable && !isLayerEnabledOrEnabling(id)) {
      autoActiveIds.delete(id);
    }
    if (pendingHydrationEpochs.get(id) === enable.hydrationToken) {
      pendingHydrationEpochs.delete(id);
    }
    if (!ok && stillLatestEnable && !sessionLockedOn.has(id)) {
      startCooldown(id);
    }
    emitChange();
    return false;
  };

  const applyPlan = async ({
    plan,
    run,
    lookAt = null,
    includeLongDwell = false,
    resumeAutoIds = [],
  }) => {
    const { evalGen, trigger, nextBandValue, nextTimeMode, allowToast } = run;
    if (
      destroyed ||
      evalGen !== generation ||
      !smartEnabled ||
      isPaused() ||
      isClearAllActive() ||
      cameraMoving ||
      camera?.flying === true
    ) {
      return;
    }

    const signal = ensureAbortSignal();
    cancelUnwantedEnables(plan.retire);
    const retired = [];
    if (!includeLongDwell) run.stage1Retiring = true;

    try {
      // 1. Retire first: dissolve retiring layers concurrently (1 × 240 ms
      // instead of N × 240 ms sequentially), then re-read selection/follow
      // right before EACH disable and commit ownership removal on success.
      const dissolveCompleted = new Map();
      const retiredDissolveIds = new Set();
      try {
        if (plan.retire.length > 0 && canDissolve()) {
          const dissolveJobs = [];
          for (const id of plan.retire) {
            if (
              destroyed ||
              evalGen !== generation ||
              !smartEnabled ||
              isPaused() ||
              isClearAllActive() ||
              cameraMoving ||
              camera?.flying === true ||
              signal.aborted
            ) {
              break;
            }
            if (!autoActiveIds.has(id)) continue;
            if (normalizeProtectedIds(selectionLayerId?.()).has(id)) continue;
            const startAlpha = currentDissolveAlpha.get(id) ?? 1;
            if (applyLayerOpacity(id, startAlpha)) {
              retiredDissolveIds.add(id);
              dissolveJobs.push(
                runDissolve(id, startAlpha, 0, RETIRE_DISSOLVE_MS, {
                  mode: 'out',
                  signal,
                  skipInitialApply: true,
                }).then((completed) => {
                  dissolveCompleted.set(id, completed);
                }),
              );
            }
          }
          if (dissolveJobs.length > 0) await Promise.all(dissolveJobs);
        }
        for (const id of plan.retire) {
          if (
            destroyed ||
            evalGen !== generation ||
            !smartEnabled ||
            isPaused() ||
            isClearAllActive() ||
            cameraMoving ||
            camera?.flying === true ||
            signal.aborted
          ) {
            break;
          }
          if (!autoActiveIds.has(id)) {
            if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
            continue;
          }
          if (normalizeProtectedIds(selectionLayerId?.()).has(id)) {
            if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
            continue;
          }
          if (dissolveCompleted.has(id) && !dissolveCompleted.get(id)) {
            if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
            continue;
          }

          let ok = false;
          const disableRec = startDisable(id);
          try {
            // Never pass `signal` to a Smart Layers retirement: LayerLifecycle
            // compensates a cancelled disable by calling module.enable() again,
            // which would turn the layer back ON during Clear All or pause.
            ok =
              (await manager?.setEnabled?.(id, false, {
                origin: SMART_LAYER_ORIGIN,
              })) !== false;
          } catch {
            ok = false;
          } finally {
            finishDisable(disableRec);
            if (dimmedLayerIds.has(id)) applyLayerOpacity(id, 1);
          }
          if (
            destroyed ||
            evalGen !== generation ||
            !smartEnabled ||
            signal.aborted
          ) {
            if (ok) {
              if (
                !inFlightSmartEnables.has(id) &&
                !isLayerEnabledOrEnabling(id)
              ) {
                autoActiveIds.delete(id);
              }
              await reclaimRetiredLayer(id, {
                hydrationEpoch: disableRec.hydrationEpoch,
              });
              if (!destroyed) emitChange();
            } else if (
              !handleClearDisableFailure(disableRec, false) &&
              !disableRec.superseded
            ) {
              if (
                !destroyed &&
                smartEnabled &&
                !isPaused() &&
                !sessionLockedOn.has(id) &&
                !sessionLockedOff.has(id) &&
                isLayerEnabledOrEnabling(id)
              ) {
                autoActiveIds.add(id);
                emitChange();
              }
            }
            return;
          }
          if (ok) {
            if (
              !inFlightSmartEnables.has(id) &&
              !isLayerEnabledOrEnabling(id)
            ) {
              autoActiveIds.delete(id);
            }
            await reclaimRetiredLayer(id, {
              hydrationEpoch: disableRec.hydrationEpoch,
            });
            retired.push(id);
            emitChange();
          } else if (
            !handleClearDisableFailure(disableRec, false) &&
            !disableRec.superseded
          ) {
            if (
              smartEnabled &&
              !isPaused() &&
              !sessionLockedOn.has(id) &&
              !sessionLockedOff.has(id) &&
              isLayerEnabledOrEnabling(id)
            ) {
              autoActiveIds.add(id);
              emitChange();
            }
          }
          // If refused (`!ok`), keep ownership as long as the layer is still active
          // and no explicit intent claimed it.
        }
      } finally {
        for (const dimmedId of retiredDissolveIds) {
          if (dimmedLayerIds.has(dimmedId) && !activeDissolves.has(dimmedId))
            applyLayerOpacity(dimmedId, 1);
        }
      }

      if (
        destroyed ||
        evalGen !== generation ||
        !smartEnabled ||
        isPaused() ||
        isClearAllActive() ||
        cameraMoving ||
        camera?.flying === true ||
        signal.aborted
      ) {
        return;
      }

      // 2. Re-plan enables/probe against fresh post-retirement heap, cap, locks
      // and share/user state whenever any retirement was awaited.
      const freshPlan =
        plan.retire.length > 0
          ? computePlan({
              nextBandValue,
              nextTimeMode,
              lookAt,
              includeLongDwell,
              resumeAutoIds,
            })
          : plan;

      if (freshPlan !== plan) cancelUnwantedEnables(freshPlan.retire);
      const activeProfile = readProfile();
      const { maxAuto } = layerLimits(activeProfile, quality.tier());
      const maxHeavyAuto =
        MAX_HEAVY_AUTO[activeProfile] ?? MAX_HEAVY_AUTO.desktop;
      const budgetMb =
        SESSION_BUDGET_MB[activeProfile] ?? SESSION_BUDGET_MB.desktop;
      let availableSlots = Math.max(0, maxAuto - autoActiveIds.size);
      const costs = activityCosts();
      const activeHeavyIds = new Set();
      for (const activeId of autoActiveIds) {
        if (costMbOf(activeId, costs) > LIGHT_FLOOR_MB)
          activeHeavyIds.add(activeId);
      }
      for (const rec of inFlightDisables) {
        if (costMbOf(rec.id, costs) > LIGHT_FLOOR_MB)
          activeHeavyIds.add(rec.id);
      }
      let availableHeavySlots =
        maxHeavyAuto === Infinity
          ? Infinity
          : Math.max(0, maxHeavyAuto - activeHeavyIds.size);
      const measuredSpentMb = () => {
        const charged = new Set([
          ...hydratedIds,
          ...pendingHydrationEpochs.keys(),
        ]);
        let sum = 0;
        for (const chargedId of charged) sum += costMbOf(chargedId, costs);
        return sum;
      };

      const readyEnableIds = new Set();
      const enablePromises = [];
      let initialFlushDone = false;
      let flushTimer = null;
      const clearFlushTimer = () => {
        if (flushTimer != null) {
          timers.clearTimeout(flushTimer);
          flushTimer = null;
        }
        pendingWaveCancels.delete(clearFlushTimer);
      };

      const announceChanges = (enabledIds, retiredIds, late = false) => {
        if (
          destroyed ||
          evalGen !== generation ||
          !smartEnabled ||
          isPaused() ||
          isClearAllActive() ||
          cameraMoving ||
          camera?.flying === true ||
          signal.aborted
        ) {
          return;
        }
        const announcedEnabled = [];
        for (const id of enabledIds) {
          if (inFlightSmartEnables.get(id)?.run !== run) continue;
          inFlightSmartEnables.delete(id);
          retireAutoUnavailableLayers(id);
          if (autoActiveIds.has(id)) announcedEnabled.push(id);
        }
        // A slow completion can create the first notice or update a live one.
        // Once its notice is dismissed it has no remaining Undo target.
        if (
          late &&
          run.transitionId != null &&
          activeToastTransitionId !== run.transitionId
        )
          return;
        if (announcedEnabled.length === 0 && retiredIds.length === 0) return;

        const isSilentCoverageRetire =
          trigger === 'pan' &&
          announcedEnabled.length === 0 &&
          retiredIds.length > 0 &&
          run.transitionId == null;
        const toastAllowed =
          allowToast &&
          !isSilentCoverageRetire &&
          (trigger === 'zoom' ||
            trigger === 'time' ||
            trigger === 'switch_on' ||
            (trigger === 'pan' &&
              (announcedEnabled.length > 0 || run.transitionId != null)));
        const emittedId = emitTransition({
          evalGen,
          trigger,
          nextBandValue,
          nextTimeMode,
          enabled: announcedEnabled,
          retired: retiredIds,
          allowToast: toastAllowed,
          mergeWithId: run.transitionId,
          isSilentCoverageRetire,
        });
        if (emittedId != null && toastAllowed) {
          run.transitionId = emittedId;
        }
        emitChange();
      };

      const flushAnnouncement = () => {
        if (initialFlushDone) return;
        initialFlushDone = true;
        clearFlushTimer();
        announceChanges(readyEnableIds, retired);
      };

      // Reattach kept enables first so the new heavy queue waits for any
      // surviving cold load. Stage 2 shares Stage 1's queue and observers.
      const enables = [];
      for (const [id, enable] of inFlightSmartEnables) {
        if (enable.run !== run) enables.push([id, enable]);
      }
      for (const id of freshPlan.enable) {
        if (
          destroyed ||
          evalGen !== generation ||
          !smartEnabled ||
          isPaused() ||
          isClearAllActive() ||
          cameraMoving ||
          camera?.flying === true ||
          signal.aborted
        ) {
          break;
        }
        if (availableSlots <= 0) break;
        if (sessionLockedOff.has(id) || sessionLockedOn.has(id)) continue;
        if (autoActiveIds.has(id) || isLayerEnabledOrEnabling(id)) continue;
        const cost = costMbOf(id, costs);
        const isHeavy = cost > LIGHT_FLOOR_MB;
        const warm = hydratedIds.has(id);
        if (isHeavy && availableHeavySlots <= 0) continue;
        if (
          activeProfile === 'constrained' &&
          !warm &&
          isHeavy &&
          measuredSpentMb() + cost > budgetMb
        ) {
          continue;
        }
        availableSlots -= 1;
        if (isHeavy && availableHeavySlots !== Infinity) {
          availableHeavySlots -= 1;
        }
        const enable = {
          controller: new AbortController(),
          hydrationToken: nextLocalHydrationToken(),
          heavyCold: !warm && isHeavy,
          run: null,
          promise: null,
          cancelWave: null,
        };
        autoActiveIds.add(id);
        abortedEnableIds.delete(id);
        inFlightSmartEnables.set(id, enable);
        latestEnableById.set(id, enable);
        pendingHydrationEpochs.set(id, enable.hydrationToken);
        enables.push([id, enable]);
        emitChange();
      }

      let lightWaveIndex = 0;
      let maxLightWaveDelayMs = 0;

      for (const [id, enable] of enables) {
        enable.run = run;
        const isCurrent = () =>
          !signal.aborted &&
          !enable.controller.signal.aborted &&
          enable.run === run &&
          evalGen === generation &&
          !cameraMoving &&
          camera?.flying !== true;
        const runEnable = async () => {
          // Motion invalidates this queue. The settled plan takes ownership
          // of retained records, including work that has not yet started.
          if (!isCurrent()) return;

          if (!enable.promise) {
            if (
              destroyed ||
              !smartEnabled ||
              isPaused() ||
              isClearAllActive() ||
              !autoActiveIds.has(id) ||
              sessionLockedOff.has(id) ||
              sessionLockedOn.has(id) ||
              pendingHydrationEpochs.get(id) !== enable.hydrationToken
            ) {
              cancelEnable(id);
              if (!isLayerEnabledOrEnabling(id)) autoActiveIds.delete(id);
              emitChange();
              return;
            }
            enable.promise = loadLayer(id, enable);
          }
          const ok = await enable.promise;
          if (!ok || !isCurrent()) return;
          if (!initialFlushDone) {
            readyEnableIds.add(id);
          } else {
            announceChanges([id], [], true);
          }
        };

        if (enable.heavyCold) {
          const chained = run.heavyColdChain.then(runEnable);
          run.heavyColdChain = chained.catch(() => {});
          enablePromises.push(chained);
        } else if (enable.promise) {
          // Already started in a prior run; attach immediately without consuming a wave slot.
          enablePromises.push(runEnable());
        } else {
          const waveIndex = lightWaveIndex++;
          const delayMs = waveIndex * ENABLE_WAVE_STAGGER_MS;
          if (delayMs <= 0) {
            enablePromises.push(runEnable());
          } else {
            maxLightWaveDelayMs = Math.max(maxLightWaveDelayMs, delayMs);
            enablePromises.push(
              new Promise((resolve) => {
                let settled = false;
                let timerId = null;
                const cleanup = () => {
                  if (timerId != null) {
                    timers.clearTimeout(timerId);
                    timerId = null;
                  }
                  pendingWaveCancels.delete(cancel);
                  if (enable.cancelWave === cancel) {
                    enable.cancelWave = null;
                  }
                };
                const cancel = () => {
                  if (settled) return;
                  settled = true;
                  cleanup();
                  resolve();
                };
                enable.cancelWave?.();
                enable.cancelWave = cancel;
                pendingWaveCancels.add(cancel);
                timerId = timers.setTimeout(() => {
                  if (settled) return;
                  settled = true;
                  timerId = null;
                  cleanup();
                  Promise.resolve(runEnable()).then(resolve, resolve);
                }, delayMs);
              }),
            );
          }
        }
      }

      if (enablePromises.length > 0 || retired.length > 0) {
        pendingWaveCancels.add(clearFlushTimer);
        flushTimer = timers.setTimeout(flushAnnouncement, maxLightWaveDelayMs);
      }

      // Stage 1 retirements and enable registrations are complete; release any
      // long-dwell stage that arrived while retirements were pending.
      if (!includeLongDwell) {
        run.stage1Retiring = false;
        if (run.longDwellReady) {
          run.longDwellReady = false;
          clearLongDwellTimer();
          longDwellTimer = timers.setTimeout(() => {
            longDwellTimer = null;
            if (
              destroyed ||
              evalGen !== generation ||
              !smartEnabled ||
              isPaused() ||
              isClearAllActive() ||
              cameraMoving ||
              camera?.flying === true
            ) {
              return;
            }
            void evaluate(trigger, {
              includeLongDwell: true,
              stageRun: run,
            });
          }, 0);
        }
      }

      // 4. Cameras coverage probe (only on long-dwell or resuming stage, within cap).
      const cctvCost = costMbOf('cctv');
      const cctvHeavy = cctvCost > LIGHT_FLOOR_MB;
      if (
        availableSlots > 0 &&
        (!cctvHeavy || availableHeavySlots > 0) &&
        !(
          activeProfile === 'constrained' &&
          cctvHeavy &&
          !hydratedIds.has('cctv') &&
          measuredSpentMb() + cctvCost > budgetMb
        ) &&
        freshPlan.probe.includes('cctv') &&
        !destroyed &&
        evalGen === generation &&
        smartEnabled &&
        !isPaused() &&
        !isClearAllActive() &&
        !cameraMoving &&
        camera?.flying !== true &&
        !signal.aborted
      ) {
        const probeAllowToast =
          allowToast &&
          (trigger === 'zoom' ||
            trigger === 'pan' ||
            trigger === 'time' ||
            trigger === 'switch_on');
        const launchProbe = () => {
          if (
            destroyed ||
            evalGen !== generation ||
            !smartEnabled ||
            isPaused() ||
            isClearAllActive() ||
            cameraMoving ||
            camera?.flying === true ||
            signal.aborted ||
            sessionLockedOff.has('cctv') ||
            sessionLockedOn.has('cctv') ||
            autoActiveIds.has('cctv') ||
            isLayerEnabledOrEnabling('cctv')
          ) {
            return;
          }
          return startCctvProbe({
            evalGen,
            lookAt,
            nextBandValue,
            trigger,
            allowToast: probeAllowToast,
            stageRun: run,
          });
        };
        if (!hydratedIds.has('cctv') && costMbOf('cctv') > LIGHT_FLOOR_MB) {
          const chainedProbe = run.heavyColdChain.then(launchProbe);
          run.heavyColdChain = chainedProbe.catch(() => {});
        } else {
          void launchProbe();
        }
      }

      if (enablePromises.length > 0) {
        await Promise.allSettled(enablePromises);
      }

      if (
        destroyed ||
        evalGen !== generation ||
        !smartEnabled ||
        signal.aborted
      ) {
        clearFlushTimer();
        return;
      }

      flushAnnouncement();
    } finally {
      if (!includeLongDwell) run.stage1Retiring = false;
    }
  };

  // The catalog is shared between locations. An optional compact view
  // follows only a stable destination. Neither path enables a layer.
  let transitFeeds;
  let coverageRequest;
  let applying;
  let retryCoverageAt = 0;
  let previousHeight;
  let previousAt;
  let activityTimer;
  let activityController;
  let approach;
  let nextApproachAt = 0;
  const transitModule = () => manager?.layers?.get?.('transit')?.module;
  const activityMode = () => transitModule()?.activityMode?.();
  let plannedActivityMode = activityMode();
  const activityCosts = () =>
    typeof transitModule()?.prepareActivity === 'function'
      ? {
          heightM: readHeightM(),
          mode: activityMode(),
          ...transitBudget(transitModule()),
        }
      : undefined;
  const activityView = () => {
    const view = activityCosts();
    if (view) view.bounds = camera?.viewRectangle?.();
    return view;
  };

  function cancelActivity() {
    timers.clearTimeout(activityTimer);
    activityTimer = null;
    activityController?.abort();
    activityController = null;
    approach = null;
  }

  function canWarmTransit() {
    return (
      !destroyed &&
      smartEnabled &&
      (phase === 'active' || phase === 'starting') &&
      !isPaused() &&
      !isClearAllActive() &&
      !globalThis.document?.hidden &&
      readTimeMode() === 'live' &&
      (activityMode() ?? 'live') === 'live' &&
      !sessionLockedOn.has('transit') &&
      !sessionLockedOff.has('transit') &&
      !isLayerEnabledOrEnabling('transit') &&
      !autoActiveIds.has('transit') &&
      !host?.coverage?.transit &&
      host?.eligible?.('transit') !== false &&
      offerableLayerIds(readRows()).has('transit') &&
      !activeCooldownIds().has('transit')
    );
  }

  // A temporary summary must qualify for the same view, priority and
  // budget as the layer which will take it over when motion stops.
  function plansTransit(point, heightM) {
    return (
      point &&
      computePlan({
        nextBandValue: nextBand(band, heightM),
        nextTimeMode: 'live',
        lookAt: point,
        includeLongDwell: false,
      }).enable.includes('transit')
    );
  }

  function sameApproach(target, point, heightM) {
    return (
      point &&
      heightM > 0 &&
      heightM <= target.low * 1.12 &&
      (greatCircleKm(target.point, point) <=
        Math.min(22, Math.max(0.7, heightM / 3000)) ||
        (heightM < target.startHeight * 0.9 &&
          convergesOnActivity(target.area, target.point, point)))
    );
  }

  async function warmDestination(seed) {
    activityTimer = null;
    const mod = transitModule();
    if (typeof mod?.prepareActivity !== 'function' || !canWarmTransit()) return;
    const preview = typeof mod.presentActivity === 'function' && manager.viewer;
    const view = activityView();
    const point = currentFocus();
    // Do not chase a flyover or a pan. A continuous inward zoom over the
    // same city can complete one read without restarting on each frame.
    if (
      seed &&
      (!sameApproach(seed, point, view.heightM) ||
        (!seed.replacement &&
          view.heightM > seed.low * 0.98 &&
          (camera?.flying || timers.now() - lastActivityAt < 100)))
    )
      return;
    if (camera?.flying && !seed) return;
    if (preview && !plansTransit(point, view.heightM)) return;
    const controller = new AbortController();
    activityController = controller;
    if (preview) {
      approach = {
        point,
        startHeight: view.heightM,
        low: view.heightM,
        checkedAt: timers.now(),
        replacement: seed?.replacement,
      };
      nextApproachAt = timers.now() + 1000;
    }
    let showing = false;
    try {
      // More than fivefold zoom per second reaches the local bands in
      // about two seconds. A wide response could already be obsolete.
      const elapsed = lastActivityAt - seed?.time;
      const rapid =
        elapsed >= 60 &&
        elapsed <= 500 &&
        view.heightM < seed.low * Math.exp((-1.6 * elapsed) / 1000);
      const target = approach;
      const answer = await mod.prepareActivity({
        ...view,
        rapid,
        replacement: seed?.replacement,
        onArea(area) {
          if (target) target.area = area;
        },
        point,
        feeds: transitFeeds,
        signal: controller.signal,
      });
      if (!preview || !answer || controller.signal.aborted || !canWarmTransit())
        return;
      const here = currentFocus(),
        heightM = readHeightM();
      if (
        !sameApproach(approach, here, heightM) ||
        !plansTransit(here, heightM)
      )
        return;
      showing = mod.presentActivity(answer, {
        point,
        viewer: manager.viewer,
        signal: controller.signal,
        tier: readProfile() === 'constrained' ? 'low' : quality.tier(),
      });
      if (showing && approach) approach.shown = true;
    } catch {
      // A failed prediction never blocks the normal admission path.
    } finally {
      if (activityController === controller && !showing) cancelActivity();
    }
  }

  function prepareSummary(height, moving) {
    const mod = transitModule();
    const preview = typeof mod.presentActivity === 'function' && manager.viewer;
    const now = timers.now();
    if (approach?.shown && mod.presentingActivity?.() === false)
      cancelActivity();
    if (approach) {
      approach.low = Math.min(height, approach.low);
      // Sample the centre ray at most every 120 ms during a dive.
      if (
        height > 0 &&
        height <= approach.low * 1.12 &&
        moving &&
        now - approach.checkedAt < 120
      )
        return;
      const point = currentFocus();
      if (sameApproach(approach, point, height)) {
        approach.checkedAt = now;
        if (moving && !autoActiveIds.has('transit')) {
          const target = approach;
          mod.refineActivity?.(height, currentFocus, (point) => {
            // The geographic tolerance follows the most recent measured
            // circle. A failed read cannot move it along with a pan.
            if (approach === target) {
              target.point = point;
              target.area = point;
            }
          });
        }
        return;
      }
      // A modest shift can leave the small circle after the entry band.
      // Allow one replacement per proven approach once the new focus holds.
      // Never follow an extended pan, climb or a flight to another city.
      const replace =
        approach.shown &&
        !approach.replacement &&
        point &&
        height > 0 &&
        height < ACTIVITY_ENTER_HEIGHT_M &&
        height <= approach.low * 1.12 &&
        greatCircleKm(approach.point, point) <= 22 &&
        canWarmTransit();
      cancelActivity();
      if (replace) {
        const seed = {
          point,
          low: height,
          time: now,
          checkedAt: now,
          replacement: true,
        };
        approach = seed;
        activityTimer = timers.setTimeout(() => {
          if (approach !== seed) return;
          approach = null;
          void warmDestination(seed);
        }, 120);
        return;
      }
    }
    if (moving && !preview) cancelActivity();
    if (
      height < ACTIVITY_ENTER_HEIGHT_M ||
      height > 2_700_000 ||
      autoActiveIds.has('transit')
    ) {
      if (activityTimer != null) cancelActivity();
      return;
    }
    if (activityController || activityTimer != null) return;
    if (!moving) {
      void warmDestination();
      return;
    }
    if (preview && now < nextApproachAt) return;
    const seed = preview
      ? { point: currentFocus(), low: height, time: now }
      : null;
    if (seed && !seed.point) return;
    activityTimer = timers.setTimeout(() => void warmDestination(seed), 120);
  }

  function cancelCoverage() {
    cancelActivity();
    if (!coverageRequest) return;
    const request = coverageRequest;
    coverageRequest = null;
    timers.clearTimeout(request.timer);
    request.controller.abort();
  }

  function prepareTransit(height, moving) {
    const tier = quality.tier();
    if (!tier || !Number.isFinite(height)) return;
    const overview = typeof transitModule()?.prepareActivity === 'function';
    if (overview) prepareSummary(height, moving);
    if (transitFeeds) return;
    const now = timers.now();
    const descending = previousHeight > height && now > previousAt;
    // Lead a rapid descent by one band. A level pan has no lead.
    const projected =
      descending && moving
        ? height *
          Math.pow(
            height / previousHeight,
            Math.min(6, 650 / (now - previousAt)),
          )
        : height;
    previousHeight = height;
    previousAt = now;
    const entry = overview ? 2 : tier === 'low' ? 4 : 3;
    const mode = activityMode() ?? readTimeMode();
    const mayDiscover =
      mode === 'live' ||
      (mode === 'replay' && overview && host?.timeCapable?.('transit'));
    if (bandFor(height) < entry - 1 || !mayDiscover) {
      cancelCoverage();
      return;
    }
    if (
      coverageRequest ||
      now < retryCoverageAt ||
      (moving &&
        !overview &&
        (readProfile() === 'constrained' || camera?.flying)) ||
      bandFor(projected) < entry ||
      (phase !== 'active' && !(overview && phase === 'starting')) ||
      isClearAllActive() ||
      isPaused() ||
      sessionLockedOn.has('transit') ||
      sessionLockedOff.has('transit') ||
      host?.coverage?.transit ||
      host?.eligible?.('transit') === false ||
      !offerableLayerIds(readRows()).has('transit')
    )
      return;
    const mod = manager?.layers?.get?.('transit')?.module;
    if (typeof mod?.prepareCoverage !== 'function') return;
    const request = { controller: new AbortController() };
    coverageRequest = request;
    request.timer = timers.setTimeout(() => {
      retryCoverageAt = timers.now() + 30_000;
      cancelCoverage();
    }, 4000);
    void (async () => {
      try {
        const feeds = await mod.prepareCoverage({
          signal: request.controller.signal,
        });
        if (coverageRequest !== request) return;
        if (!Array.isArray(feeds)) {
          retryCoverageAt = timers.now() + 30_000;
          return;
        }
        timers.clearTimeout(request.timer);
        transitFeeds = feeds;
        // A network response can arrive after the first plan has run.
        // Let that plan finish its retirements before filling any slots.
        const at = generation;
        if (applying) await applying;
        if (at !== generation || coverageRequest !== request) return;
        if (
          destroyed ||
          !smartEnabled ||
          cameraMoving ||
          camera?.flying ||
          phase !== 'active' ||
          settleTimer != null ||
          isPaused() ||
          band < entry ||
          (activityMode() ?? readTimeMode()) !== mode ||
          autoActiveIds.has('transit')
        )
          return;
        const point = currentFocus();
        if (
          overview ||
          (!covers('transit', point) &&
            covers('transit', point, { transitFeeds }))
        ) {
          // Quiet time was already credited before the first plan.
          scheduleSettle('pan', { delayMs: 0 });
        }
      } catch {
        // A missing catalog leaves the built-in coverage in force.
        if (coverageRequest === request)
          retryCoverageAt = timers.now() + 30_000;
      } finally {
        timers.clearTimeout(request.timer);
        if (coverageRequest === request) coverageRequest = null;
      }
    })();
  }

  const computePlan = ({
    nextBandValue,
    nextTimeMode,
    lookAt,
    includeLongDwell,
    resumeAutoIds = [],
  }) => {
    const rows = readRows();
    const enabledIds = new Set();
    for (const row of rows) {
      if (row.enabled === true) {
        if (!hydratedIds.has(row.id)) markHydrated(row.id);
        pendingHydrationEpochs.delete(row.id);
        abortedEnableIds.delete(row.id);
      }
      if (isRowActive(row)) enabledIds.add(row.id);
    }
    const effectiveHydrated = new Set([
      ...hydratedIds,
      ...pendingHydrationEpochs.keys(),
    ]);
    return planSmartLayers({
      band: nextBandValue,
      // A camera settle can arrive before the seek debounce. Plan
      // against the actual cursor on hosts that retire live work at once.
      timeMode: host?.exactReplay ? readTimeMode() : nextTimeMode,
      profile: readProfile(),
      tier: quality.tier(),
      transitFeeds,
      transitActivity: activityView(),
      autoBikes:
        typeof manager?.layers?.get?.('bikeshare')?.module?.setAutoManaged ===
        'function',
      measuredAir:
        manager?.layers?.get?.('air-quality')?.module?.canAutoManage === true,
      cityFlow:
        nextBandValue === 5 &&
        manager?.layers?.get?.('traffic')?.module?.canShowCityFlow?.() === true,
      lookAt,
      autoActiveIds,
      enabledIds,
      sessionLockedOn,
      sessionLockedOff,
      hydratedIds: effectiveHydrated,
      registeredIds: offerableLayerIds(rows),
      coolingDownIds: activeCooldownIds(),
      selectionLayerId: selectionLayerId?.(),
      eligible: (id) => host?.eligible?.(id) !== false,
      timeCapable,
      coverageOverrides: host?.coverage ?? null,
      camerasNear: queryCamerasNear(lookAt, {
        on: autoActiveIds.has('cctv'),
      }),
      allowCctvProbe: !cctvColdProbeAttempted,
      includeLongDwell,
      resumeAutoIds,
    });
  };

  const evaluate = async (
    requestedTrigger,
    { includeLongDwell = false, stageRun = null } = {},
  ) => {
    if (destroyed || !smartEnabled) return;
    if (isPaused() || isClearAllActive()) return;
    if (cameraMoving) return;
    if (camera?.flying === true) {
      scheduleSettle(requestedTrigger);
      return;
    }

    const evalGen = stageRun ? stageRun.evalGen : generation;
    const heightM = readHeightM();
    if (heightM == null) return;

    const prevBand = band;
    const nextBandValue =
      prevBand == null ? bandFor(heightM) : nextBand(prevBand, heightM);
    if (nextBandValue == null) return;

    const liveClockMode = readTimeMode();
    const isInitialBaseline =
      phase === 'starting' || (phase === 'dormant' && !dormantBaselineReady);
    let promotedTimeTrigger = false;
    let currentTimeMode;
    if (requestedTrigger === 'time') {
      currentTimeMode = pendingTimeMode || liveClockMode;
    } else if (
      pendingSettledTimeMode != null &&
      liveClockMode === pendingSettledTimeMode
    ) {
      currentTimeMode = pendingSettledTimeMode;
      pendingSettledTimeMode = null;
      if (requestedTrigger === 'camera' && nextBandValue === prevBand) {
        promotedTimeTrigger = true;
      }
    } else if (isInitialBaseline) {
      currentTimeMode = liveClockMode;
    } else if (timeSettleTimer != null) {
      // A clock scrub is still waiting for TIME_SETTLE_MS; do not short-circuit
      // it on a concurrent camera settle or long-dwell stage.
      currentTimeMode = timeMode;
    } else {
      currentTimeMode = liveClockMode;
    }
    const timeChanged = currentTimeMode !== timeMode;

    // Dormant (fresh share link): first settle records baseline only; wake on
    // first band change or time-mode flip after that.
    if (phase === 'dormant') {
      if (!dormantBaselineReady) {
        band = nextBandValue;
        timeMode = currentTimeMode;
        dormantBaselineReady = true;
        emitChange();
        return;
      }
      if (nextBandValue === prevBand && !timeChanged) return;
      phase = 'active';
    }

    // Reconcile an interrupted cold Cameras probe once settled & unpaused.
    if (probedCctvPendingReconcile) {
      probedCctvPendingReconcile = false;
      if (
        !sessionLockedOn.has('cctv') &&
        !sessionLockedOff.has('cctv') &&
        isLayerEnabledOrEnabling('cctv')
      ) {
        const near = queryCamerasNear(currentFocus());
        if (near === true) {
          autoActiveIds.add('cctv');
        } else {
          retireCctvSilentlyIfSettled();
        }
      }
    }

    let trigger = requestedTrigger;
    const isSessionResume =
      pendingSessionResume && phase !== 'starting' && !includeLongDwell;
    if (phase === 'starting') {
      adoptLayers(startLayerSet, { markStartup: true });
      phase = 'active';
      trigger = 'start';
    } else if (isSessionResume) {
      if (pausedAutoIds.size > 0) adoptLayers(pausedAutoIds);
      // Adopt exported ownership AND any startup-owned defaults restored by
      // handedView's share-restore (so e.g. retired Satellites retires again).
      if (pendingResumeAutoIds.size > 0) {
        adoptLayers(pendingResumeAutoIds);
        for (const id of autoActiveIds) pendingResumeAutoIds.delete(id);
      }
      if (startupOwnedIds.size > 0) {
        adoptLayers(startupOwnedIds);
      }
      reconcile();
      trigger = 'resume';
    } else if (trigger === 'camera') {
      trigger = promotedTimeTrigger
        ? 'time'
        : prevBand != null && nextBandValue !== prevBand
          ? 'zoom'
          : 'pan';
    }

    if (pausedAutoIds.size > 0) {
      adoptLayers(pausedAutoIds);
      pausedAutoIds.clear();
    }

    band = nextBandValue;
    timeMode = currentTimeMode;
    plannedActivityMode = activityMode();
    reconcile();
    // A quality change need not change ownership. Refresh existing limits
    // on the settled view even when no layer joins or leaves.
    if (syncedTier !== quality.tier() || syncedProfile !== readProfile())
      syncAutoManagedModules();

    prepareTransit(heightM, false);
    const lookAt = currentFocus();
    const useResumeAutoIds =
      isSessionResume ||
      (trigger === 'switch_on' && pendingResumeAutoIds.size > 0);
    const resumeAutoIds = useResumeAutoIds ? [...pendingResumeAutoIds] : [];
    const plan = computePlan({
      nextBandValue,
      nextTimeMode: currentTimeMode,
      lookAt,
      includeLongDwell,
      resumeAutoIds,
    });

    if (
      approach &&
      !plan.enable.includes('transit') &&
      !autoActiveIds.has('transit')
    )
      cancelActivity();
    // Returning to live at the same place restores live-only sources.
    // No second city arrival or Undo is needed for that restoration.
    const restoringLive =
      host?.exactReplay &&
      trigger === 'time' &&
      currentTimeMode === 'live' &&
      nextBandValue === prevBand &&
      !plan.retire.length &&
      !plan.probe.length &&
      plan.enable.every((id) => !timeCapable(id));
    const allowToast =
      trigger !== 'start' && trigger !== 'resume' && !restoringLive;
    const run = stageRun ?? {
      evalGen,
      trigger,
      nextBandValue,
      nextTimeMode: currentTimeMode,
      allowToast,
      transitionId: null,
      stage1Retiring: false,
      longDwellReady: false,
      heavyColdChain: Promise.resolve(),
    };

    // Schedule the 2.6 s long-dwell stage from last camera activity independently
    // of first-stage layer hydration so one slow layer never delays stage 2,
    // while deferring if stage 1 is still awaiting a slow retirement.
    if (!includeLongDwell && plan.deferred.length > 0) {
      const elapsed = lastActivityAt
        ? Math.max(0, timers.now() - lastActivityAt)
        : SETTLE_MS;
      const waitMs = Math.max(0, LONG_DWELL_MS - elapsed);
      clearLongDwellTimer();
      longDwellTimer = timers.setTimeout(() => {
        longDwellTimer = null;
        if (
          destroyed ||
          evalGen !== generation ||
          !smartEnabled ||
          isPaused() ||
          isClearAllActive() ||
          cameraMoving ||
          camera?.flying === true
        ) {
          return;
        }
        if (run.stage1Retiring) {
          run.longDwellReady = true;
          return;
        }
        void evaluate(trigger, {
          includeLongDwell: true,
          stageRun: run,
        });
      }, waitMs);
    }

    const work = applyPlan({
      plan,
      run,
      lookAt,
      includeLongDwell,
      resumeAutoIds,
    });

    applying = work;
    try {
      await work;
    } finally {
      if (applying === work) applying = null;
    }
    if (
      (isSessionResume || useResumeAutoIds) &&
      !destroyed &&
      evalGen === generation &&
      smartEnabled &&
      !isPaused()
    ) {
      pendingSessionResume = false;
      initialSessionRestorePending = false;
      pendingResumeAutoIds.clear();
    }
  };

  const scheduleSettle = (
    trigger = 'camera',
    { delayMs = SETTLE_MS, activityAt = timers.now() } = {},
  ) => {
    if (destroyed || !smartEnabled) return;
    clearSettleTimers();
    invalidateProbe();
    // Save sticky triggers ('start' / 'resume' / 'switch_on') BEFORE returning
    // on pause or motion so the subsequent moveEnd/unpause keeps the right mode.
    if (
      trigger === 'start' ||
      trigger === 'resume' ||
      trigger === 'switch_on'
    ) {
      pendingTrigger = trigger;
    } else if (
      pendingTrigger !== 'start' &&
      pendingTrigger !== 'resume' &&
      pendingTrigger !== 'switch_on'
    ) {
      pendingTrigger = trigger;
    }
    if (isPaused() || cameraMoving || isClearAllActive()) return;
    lastActivityAt = activityAt;
    settleTimer = timers.setTimeout(
      () => {
        settleTimer = null;
        const firedTrigger = pendingTrigger || trigger;
        pendingTrigger = null;
        void evaluate(firedTrigger);
      },
      Math.max(0, delayMs),
    );
  };

  // During motion or a switch away from live, silently release only our
  // own layers. The manager can notify synchronously, so check ownership
  // and selection separately for every retirement.
  function retireImmediately(id, cancelPending) {
    if (
      destroyed ||
      !smartEnabled ||
      (phase !== 'active' && phase !== 'starting') ||
      isPaused() ||
      isClearAllActive() ||
      !autoActiveIds.has(id) ||
      sessionLockedOn.has(id) ||
      sessionLockedOff.has(id)
    )
      return;
    if (
      normalizeProtectedIds(selectionLayerId?.()).has(id) ||
      hasInFlightDisable(id)
    ) {
      return;
    }
    if (activeToastTransitionId != null && lastTransition?.enabled.includes(id))
      dismissMotionToast();
    if (inFlightSmartEnables.has(id)) {
      if (!cancelPending) return;
      inFlightSmartEnables.get(id).retireAfterCancel = true;
      cancelEnable(id);
      const row = readRows().find((entry) => entry.id === id);
      if (!isRowSettledEnabled(row)) {
        abortedEnableIds.add(id);
        if (autoActiveIds.delete(id)) emitChange();
        return;
      }
    }
    const disableRec = startDisable(id);
    void Promise.resolve(
      manager?.setEnabled?.(id, false, {
        origin: SMART_LAYER_ORIGIN,
      }),
    )
      .then((res) => res !== false)
      .catch(() => false)
      .then((ok) => {
        finishDisable(disableRec);
        if (destroyed) return;
        if (ok) {
          if (!inFlightSmartEnables.has(id) && !isLayerEnabledOrEnabling(id)) {
            autoActiveIds.delete(id);
            void reclaimRetiredLayer(id, {
              hydrationEpoch: disableRec.hydrationEpoch,
            });
            emitChange();
          }
        } else if (
          !handleClearDisableFailure(disableRec, false) &&
          !disableRec.superseded &&
          !destroyed &&
          smartEnabled &&
          !isPaused() &&
          !sessionLockedOn.has(id) &&
          !sessionLockedOff.has(id) &&
          isLayerEnabledOrEnabling(id)
        ) {
          autoActiveIds.add(id);
          emitChange();
        }
      });
  }

  const handleCameraActivity = (kind) => {
    if (destroyed) return;
    // Always track physical camera motion even while Smart Layers is switched
    // off so toggling back on never acts mid-motion or stalls after moveEnd.
    const hadStart = sawMoveStart;
    if (kind === 'moveStart') {
      // Keep a visible Undo reachable through the gesture, until its
      // original timeout or the next stop. Never surface a queued notice
      // after leaving the view, or carry an action into the next plan.
      if (activeToastTransitionId !== visibleToastId) dismissMotionToast();
      cameraMoving = true;
      sampleMotion();
      sawMoveStart = true;
      suppressNextResumeEval = false;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
    } else if (kind === 'changed') {
      suppressNextResumeEval = false;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
    } else if (kind === 'moveEnd') {
      if (hadStart) dismissMotionToast();
      cameraMoving = false;
      sampleMotion();
      sawMoveStart = false;
      if (suppressCurrentMotionEnd) {
        const movedAfterClear = poseChangedSince(clearMotionPose);
        suppressCurrentMotionEnd = false;
        clearMotionPose = null;
        if (!movedAfterClear) return;
      }
      suppressNextResumeEval = false;
    } else if (kind === 'flightEnd') {
      if (suppressCurrentMotionEnd && !cameraMoving) {
        const movedAfterClear = poseChangedSince(clearMotionPose);
        suppressCurrentMotionEnd = false;
        clearMotionPose = null;
        if (!movedAfterClear) return;
      }
      suppressNextResumeEval = false;
    }
    if (!smartEnabled) return;
    syncPause();
    if (kind === 'moveStart') {
      if (!approach) cancelActivity();
      generation += 1;
      clearSettleTimers();
      invalidateProbe();
      if (readProfile() === 'constrained') {
        // On constrained/mobile devices, abort stale in-flight or queued
        // admissions immediately on motion so pre-motion hydrations cannot
        // allocate VRAM/ImageBitmaps for a view the camera already left.
        abortActiveApply();
      } else {
        abortRun();
      }
      return;
    }
    if (kind === 'moveEnd') {
      if (isPaused()) {
        clearSettleTimers();
        abortActiveApply();
        return;
      }
      generation += 1;
      abortRun();
      prepareTransit(readHeightM(), false);
      const quietAlreadyMs = hadStart ? MOVE_END_WAIT_MS : 0;
      const now = timers.now();
      scheduleSettle('camera', {
        delayMs: Math.max(0, settleDelay() - quietAlreadyMs),
        activityAt: now - quietAlreadyMs,
      });
      return;
    }
    if (kind === 'flightEnd') {
      if (isPaused()) {
        clearSettleTimers();
        abortActiveApply();
        return;
      }
      // Core's camera events keep `moveStart` active until 500 ms after motion
      // actually stops (`moveEnd`). If motion is still active after the flight,
      // wait for `moveEnd` rather than settling mid-motion.
      if (cameraMoving) {
        clearSettleTimers();
        invalidateProbe();
        return;
      }
      generation += 1;
      abortRun();
      scheduleSettle('camera', {
        delayMs: settleDelay(),
        activityAt: timers.now(),
      });
      return;
    }
    // `changed`
    if (isPaused()) {
      clearSettleTimers();
      abortActiveApply();
      return;
    }
    generation += 1;
    abortRun();
    lastActivityAt = timers.now();
    if (cameraMoving) {
      prepareTransit(readHeightM(), true);
      // Motion is still active; wait for `moveEnd` before enabling anything new,
      // but silently retire AUTO-owned local layers once the camera has climbed
      // at least three full bands above their highest-altitude active band
      // (e.g. Street Traffic past Regional, Cameras past Country, Transit/Rail at Globe)
      // so street-scale chrome never rides up into orbital views.
      clearSettleTimers();
      invalidateProbe();
      if (phase === 'active' && !isClearAllActive() && autoActiveIds.size > 0) {
        const heightM = readHeightM();
        const curBand = heightM == null ? null : bandFor(heightM);
        if (curBand != null) {
          for (const id of [...autoActiveIds]) {
            // Re-read live ownership, selection, pause, Clear All, and destroy
            // on every iteration: manager.setEnabled() can notify visibility
            // listeners synchronously before the next layer is considered.
            if (
              destroyed ||
              !smartEnabled ||
              phase !== 'active' ||
              isPaused() ||
              isClearAllActive()
            ) {
              break;
            }
            if (!autoActiveIds.has(id)) continue;
            const policy = LAYER_POLICY[id];
            if (!policy?.roles) continue;
            const firstActiveBand = policy.roles.findIndex(
              (role) => role !== null,
            );
            // Both the coarse and detailed traffic views retire as soon as the
            // camera climbs into Metro (curBand <= 4, >= 45 km on
            // viewBands.js), and Cameras (kept through Metro) as soon as it
            // climbs into Regional (curBand <= 3, >= 120 km), so regional
            // count swarms never bloom mid-ascent; Transit, Rail and Data
            // Centers retire at Globe (curBand <= 0).
            const retireAtOrBelow =
              firstActiveBand >= 5
                ? 4
                : firstActiveBand === 4
                  ? 3
                  : firstActiveBand - 3;
            // Reclaim a phone's retired local feeds one band sooner.
            const exitBand =
              quality.tier() && readProfile() === 'constrained'
                ? Math.max(retireAtOrBelow, firstActiveBand - 2)
                : retireAtOrBelow;
            if (firstActiveBand < 3 || curBand > exitBand) continue;
            retireImmediately(id, readProfile() === 'constrained');
          }
        }
      }
      return;
    }
    prepareTransit(readHeightM(), true);
    scheduleSettle('camera', {
      delayMs: settleDelay(),
      activityAt: lastActivityAt,
    });
  };

  const handleClockChange = (state) => {
    if (destroyed || !smartEnabled) return;
    suppressNextResumeEval = false;
    syncPause();
    const next = readTimeMode();
    const nextActivity = activityMode();
    const switched = observedTimeMode !== next;
    observedTimeMode = next;
    const strictSwitch =
      switched &&
      host?.exactReplay &&
      (phase === 'active' || phase === 'starting') &&
      !isPaused() &&
      !isClearAllActive();
    if (strictSwitch && next === 'replay') {
      // Stop queued admissions and revoke live-only automatic layers on
      // the clock edge. Waiting for a stationary camera can take seconds.
      generation++;
      clearLongDwellTimer();
      abortRun();
      for (const id of [...autoActiveIds]) {
        if (readTimeMode() !== next) return;
        if (!timeCapable(id)) retireImmediately(id, true);
      }
      if (readTimeMode() !== next) return;
    }
    if ((nextActivity ?? next) !== 'live') cancelActivity();
    if (nextActivity === 'unavailable' || (next === 'replay' && !nextActivity))
      cancelCoverage();

    let deliberateSeek = false;
    const jumps =
      typeof state?.jumps === 'number'
        ? state.jumps
        : typeof clock?.getState === 'function'
          ? clock.getState()?.jumps
          : undefined;
    if (typeof jumps === 'number') {
      if (lastClockJumps !== null && jumps !== lastClockJumps) {
        deliberateSeek = true;
      }
      lastClockJumps = jumps;
    } else {
      const playing =
        state?.playing === true ||
        (typeof clock?.isPlaying === 'function' && clock.isPlaying());
      const nowMs =
        typeof state?.timeMs === 'number'
          ? state.timeMs
          : typeof clock?.now === 'function'
            ? clock.now()
            : null;
      if (!playing && nowMs != null && nowMs !== lastClockTimeMs) {
        deliberateSeek = true;
      }
      lastClockTimeMs = nowMs;
    }

    if (strictSwitch && next === 'live') {
      // An explicit return to live needs no scrub debounce. Credit time
      // already spent over this place, but never admit during a gesture.
      clearTimeTimer();
      if (cameraMoving || settleTimer != null) pendingSettledTimeMode = next;
      else
        scheduleSettle('time', {
          delayMs: Math.max(0, settleDelay() - (timers.now() - lastActivityAt)),
        });
      return;
    }
    if (next === timeMode && nextActivity === plannedActivityMode) {
      clearTimeTimer();
      return;
    }
    if (!deliberateSeek && pendingTimeMode === next && timeSettleTimer != null)
      return;
    if (
      !deliberateSeek &&
      pendingSettledTimeMode === next &&
      settleTimer != null
    )
      return;
    clearTimeTimer();
    if (isPaused()) return;
    pendingTimeMode = next;
    timeSettleTimer = timers.setTimeout(() => {
      timeSettleTimer = null;
      const target = pendingTimeMode;
      pendingTimeMode = null;
      if (destroyed || !smartEnabled || isPaused() || isClearAllActive())
        return;
      if (readTimeMode() !== target) return;
      // If the camera is moving or still settling, defer until settle fires so
      // layers never change mid-zoom.
      if (cameraMoving || settleTimer != null) {
        pendingSettledTimeMode = target;
        return;
      }
      generation += 1;
      clearLongDwellTimer();
      invalidateProbe();
      abortRun();
      pendingTimeMode = target;
      lastActivityAt = timers.now();
      void evaluate('time');
      pendingTimeMode = null;
    }, TIME_SETTLE_MS);
  };

  const syncPause = ({
    pausingOffLayerId = null,
    pausingOnLayerId = null,
  } = {}) => {
    if (destroyed) return;
    const nowPaused = isPaused();
    if (nowPaused === wasPaused) return;
    wasPaused = nowPaused;
    sampleMotion();
    if (nowPaused) {
      suppressNextResumeEval = false;
      // Adopt any layer already restored from a prior pause (excluding a layer
      // whose ON request just triggered this new pause) before replacing the
      // snapshot with currently active AUTO layers.
      if (pausedAutoIds.size > 0) {
        const toAdopt = [...pausedAutoIds].filter(
          (id) => id !== pausingOnLayerId,
        );
        if (toAdopt.length > 0) adoptLayers(toAdopt);
      }
      pausedAutoIds.clear();
      for (const id of autoActiveIds) {
        if (
          !hasInFlightDisable(id) &&
          (id === pausingOffLayerId || isLayerEnabledOrEnabling(id))
        ) {
          pausedAutoIds.add(id);
        }
      }
      generation += 1;
      undoEpoch += 1;
      clearAllUndoAborted();
      clearAllTimers();
      lastTransition = null;
      activeToastTransitionId = null;
      notify({ type: 'hide-toast' });
      emitChange();
      return;
    }
    // Resumed from pause. Re-adopt any previously owned layer already restored
    // by a hold (e.g. Stories) and flush any failed Clear All retirement that
    // deferred while paused. Remaining entries stay until the resume settle
    // (for async sequential restores) or are replaced on the next pause.
    if (pausedAutoIds.size > 0) adoptLayers(pausedAutoIds);
    flushPendingClearRetries();
    emitChange();
    if (suppressNextResumeEval) {
      suppressNextResumeEval = false;
      reconcile();
      emitChange();
      return;
    }
    if (!smartEnabled) return;
    const nextTrigger =
      phase === 'starting'
        ? 'start'
        : phase === 'dormant'
          ? 'camera'
          : 'resume';
    scheduleSettle(nextTrigger);
  };

  // ── Restore session (renderer switch) or initial adoption ────────────────
  const hasSession = Boolean(host?.session && typeof host.session === 'object');
  if (hasSession) {
    initialSessionRestorePending = true;
    for (const id of host.session.sessionLockedOn || [])
      sessionLockedOn.add(id);
    for (const id of host.session.sessionLockedOff || [])
      sessionLockedOff.add(id);
    for (const id of host.session.hydratedIds || []) markHydrated(id);
    for (const id of host.session.startupOwnedIds || [])
      startupOwnedIds.add(id);
    if (typeof host.session.band === 'number') band = host.session.band;
    if (host.session.cctvColdProbeAttempted === true) {
      cctvColdProbeAttempted = true;
    }
    enforceDisjoint();
  }

  if (!smartEnabled) {
    if (hasSession) {
      for (const id of host.session.autoActiveIds || []) {
        if (!sessionLockedOn.has(id) && !sessionLockedOff.has(id)) {
          rememberedAutoIds.add(id);
          pendingResumeAutoIds.add(id);
        }
      }
    } else if (!hasShareState?.()) {
      for (const id of startLayerSet) {
        if (isLayerEnabledOrEnabling(id)) startupOwnedIds.add(id);
      }
    }
    phase = 'off';
  } else if (hasSession) {
    if (host.session.dormant === true) {
      phase = 'dormant';
      dormantBaselineReady = host.session.dormantBaselineReady === true;
    } else {
      const sessionAuto = host.session.autoActiveIds || [];
      adoptLayers(sessionAuto);
      for (const id of sessionAuto) {
        if (
          !sessionLockedOn.has(id) &&
          !sessionLockedOff.has(id) &&
          !autoActiveIds.has(id)
        ) {
          pendingResumeAutoIds.add(id);
        }
      }
      phase = 'active';
      pendingSessionResume = true;
    }
  } else if (hasShareState?.()) {
    phase = 'dormant';
  } else {
    phase = 'starting';
    adoptLayers(startLayerSet, { markStartup: true });
  }
  reconcile();
  wasPaused = isPaused();
  if (wasPaused) {
    for (const id of autoActiveIds) {
      if (!hasInFlightDisable(id)) pausedAutoIds.add(id);
    }
  }

  // ── Subscriptions ────────────────────────────────────────────────────────
  const cleanups = [];
  let activeTourSession = null;

  const applyExplicitVisibility = (
    layerId,
    enabled,
    origin,
    {
      intentEpoch = null,
      recordPendingHydration = true,
      supersedeUndo = true,
    } = {},
  ) => {
    const isOwnUndoRequest =
      undoRequestingContext != null && undoRequestingLayerId === layerId;
    if (activeTourSession && !isOwnUndoRequest) {
      activeTourSession.userTouchedLayers.add(layerId);
      activeTourSession.tourOwnedEnables.delete(layerId);
      activeTourSession.cancelTourEnable?.(layerId);
    }
    cancelDissolve(layerId, { restoreFull: true });
    if (supersedeUndo) {
      markUndoSuperseded(layerId, {
        excludeContext: isOwnUndoRequest ? undoRequestingContext : null,
      });
    }
    if (layerId === 'transit') cancelCoverage();
    const wasOwned = autoActiveIds.has(layerId);
    // Auto can leave an enabled layer in its compact presentation. A later
    // explicit ON can be accepted without another enable(). Only promote
    // after acceptance, so a superseded request never starts manual work.
    if (enabled && !recordPendingHydration) {
      try {
        const mod = manager?.layers?.get?.(layerId)?.module;
        if (mod?.hasRetainedAutoPresentation?.())
          autoManagedNotified.add(layerId);
      } catch {
        // A failed presentation hook must not prevent a manual lock.
      }
    }
    const hadAnyTrackedState =
      wasOwned ||
      autoManagedNotified.has(layerId) ||
      rememberedAutoIds.has(layerId) ||
      pausedAutoIds.has(layerId) ||
      pendingResumeAutoIds.has(layerId) ||
      startupOwnedIds.has(layerId) ||
      abortedEnableIds.has(layerId) ||
      inFlightSmartEnables.has(layerId) ||
      hasAnyUndoAborted(layerId);
    autoActiveIds.delete(layerId);
    rememberedAutoIds.delete(layerId);
    pausedAutoIds.delete(layerId);
    pendingResumeAutoIds.delete(layerId);
    startupOwnedIds.delete(layerId);
    abortedEnableIds.delete(layerId);
    cancelEnable(layerId);
    deleteUndoAborted(layerId);

    let lockChanged = false;
    if (enabled) {
      markDisablesSuperseded(layerId);
      if (sessionLockedOff.delete(layerId)) lockChanged = true;
      if (!sessionLockedOn.has(layerId)) {
        sessionLockedOn.add(layerId);
        lockChanged = true;
      }
      if (recordPendingHydration) {
        pendingHydrationEpochs.set(
          layerId,
          intentEpoch ?? nextLocalHydrationToken(),
        );
      }
    } else {
      if (isClearAllActive()) {
        generation += 1;
        undoEpoch += 1;
        markAllUndosSuperseded();
        clearSettleTimers();
        if (timeSettleTimer != null || pendingSettledTimeMode != null) {
          clearTimeTimer();
          timeMode = readTimeMode();
        }
        if (cameraMoving || camera?.flying === true) {
          suppressCurrentMotionEnd = true;
          clearMotionPose = readPoseSnapshot();
        }
        markDisablesCleared({ excludeId: layerId });
        invalidateProbe();
        abortActiveApply();
        lastTransition = null;
        activeToastTransitionId = null;
        notify({ type: 'hide-toast' });
      }
      if (sessionLockedOn.delete(layerId)) lockChanged = true;
      if (!sessionLockedOff.has(layerId)) {
        sessionLockedOff.add(layerId);
        lockChanged = true;
      }
      pendingHydrationEpochs.delete(layerId);
    }
    if (layerId === 'cctv') {
      probedCctvPendingReconcile = false;
      if (probe) invalidateProbe();
    }
    if (wasOwned && !isOwnUndoRequest) {
      const surface =
        origin === 'voice'
          ? 'voice'
          : origin === 'tool'
            ? 'tool'
            : pendingPinIds.has(layerId) && enabled
              ? 'chip'
              : 'row';
      emitHostEvent({
        name: 'smart_layers.layer_locked',
        layerId,
        enabled: Boolean(enabled),
        surface,
      });
    }
    if (hadAnyTrackedState || lockChanged) emitChange();
  };

  if (typeof manager?.subscribeVisibilityRequests === 'function') {
    cleanups.push(
      manager.subscribeVisibilityRequests((change) => {
        if (destroyed || !change?.layerId) return;
        const { layerId, enabled, origin, intentEpoch } = change;
        if (origin === SMART_LAYER_ORIGIN) {
          if (enabled) {
            markDisablesSuperseded(layerId);
            if (intentEpoch != null) {
              pendingHydrationEpochs.set(layerId, intentEpoch);
            }
          }
          return;
        }

        if (isExplicitLayerStateOrigin(origin)) {
          applyExplicitVisibility(layerId, enabled, origin, { intentEpoch });
          return;
        }

        // Non-explicit origin other than 'smart'.
        cancelDissolve(layerId, { restoreFull: true });
        if (enabled === false) {
          syncPause({ pausingOffLayerId: layerId });
          cancelEnable(layerId);
          pendingHydrationEpochs.delete(layerId);
          deleteUndoAborted(layerId);
          if (
            wasPaused &&
            origin !== LAYER_RESTORE_ORIGINS.share &&
            autoActiveIds.has(layerId) &&
            !hasInFlightDisable(layerId)
          ) {
            pausedAutoIds.add(layerId);
          }
          if (
            origin === LAYER_RESTORE_ORIGINS.share &&
            !initialSessionRestorePending
          ) {
            undoEpoch += 1;
            clearAllUndoAborted();
            markUndoSuperseded(layerId);
            if (isClearAllActive()) {
              generation += 1;
              markAllUndosSuperseded();
              clearSettleTimers();
              if (timeSettleTimer != null || pendingSettledTimeMode != null) {
                clearTimeTimer();
                timeMode = readTimeMode();
              }
              invalidateProbe();
              abortActiveApply();
            }
          }
          if (probe && layerId === 'cctv') invalidateProbe();
          if (autoActiveIds.delete(layerId)) emitChange();
        } else if (enabled === true) {
          syncPause({ pausingOnLayerId: layerId });
          // Any newer ON request (scene, programmatic, share, etc.) supersedes
          // a pre-Clear-All pending disable and releases AUTO ownership if it
          // took over a layer Smart Layers was actively retiring.
          markDisablesSuperseded(layerId, { releaseAuto: true });
          abortedEnableIds.delete(layerId);
          pendingHydrationEpochs.set(
            layerId,
            intentEpoch ?? nextLocalHydrationToken(),
          );
          if (layerId === 'cctv') {
            // A non-smart enable (e.g. share-restore) owns Cameras now; do not
            // let an older interrupted probe turn it off on resume.
            probedCctvPendingReconcile = false;
          }
          if (origin === 'scene') {
            // A scene shot turning on a layer owns that layer (Spec §2.7);
            // hold restores use origin 'programmatic' so AUTO ownership is kept.
            const removed = autoActiveIds.delete(layerId);
            pausedAutoIds.delete(layerId);
            startLayerSet.delete(layerId);
            startupOwnedIds.delete(layerId);
            rememberedAutoIds.delete(layerId);
            pendingResumeAutoIds.delete(layerId);
            if (removed) emitChange();
          }
          if (origin === LAYER_RESTORE_ORIGINS.share) {
            // A layer restored by a share link belongs to the link unless we
            // are still inside the initial renderer-switch handedView restore.
            if (!initialSessionRestorePending) {
              undoEpoch += 1;
              clearAllUndoAborted();
              markUndoSuperseded(layerId);
              startLayerSet.delete(layerId);
              startupOwnedIds.delete(layerId);
              rememberedAutoIds.delete(layerId);
              pausedAutoIds.delete(layerId);
              pendingResumeAutoIds.delete(layerId);
              if (autoActiveIds.delete(layerId)) emitChange();
            }
          } else if (
            origin === LAYER_RESTORE_ORIGINS.local &&
            configuredStartLayers.has(layerId) &&
            !sessionLockedOn.has(layerId) &&
            !sessionLockedOff.has(layerId)
          ) {
            startupOwnedIds.add(layerId);
            if (smartEnabled) {
              if (wasPaused) pausedAutoIds.add(layerId);
              if (!autoActiveIds.has(layerId)) {
                autoActiveIds.add(layerId);
                emitChange();
              }
            }
          }
        }
      }),
    );
  }

  if (typeof manager?.subscribe === 'function') {
    cleanups.push(
      manager.subscribe((change) => {
        if (destroyed || !change) return;

        if (change.type === 'selection-cleared') {
          cancelAllDissolves({ restoreFull: true });
          const explicitClear = isExplicitLayerStateOrigin(change.origin);
          if (
            explicitClear ||
            (change.origin === LAYER_RESTORE_ORIGINS.share &&
              !initialSessionRestorePending)
          ) {
            undoEpoch += 1;
            markAllUndosSuperseded();
          }
          const stillEnabled = new Set(change.enabledLayerIds || []);
          let changed = false;
          if (explicitClear) {
            cancelCoverage();
            generation += 1;
            cancelIdleRetries();
            clearSettleTimers();
            clearTimeTimer();
            timeMode = readTimeMode();
            invalidateProbe();
            abortActiveApply();
            if (isPaused()) suppressNextResumeEval = true;
            if (cameraMoving || camera?.flying === true) {
              suppressCurrentMotionEnd = true;
              clearMotionPose = readPoseSnapshot();
            }
            lastTransition = null;
            activeToastTransitionId = null;
            notify({ type: 'hide-toast' });
            markDisablesCleared({ stillEnabled });
            const candidates = new Set([
              ...autoActiveIds,
              ...sessionLockedOn,
              ...rememberedAutoIds,
              ...pausedAutoIds,
              ...pendingResumeAutoIds,
              ...startupOwnedIds,
            ]);
            for (const rec of inFlightDisables) {
              if (!rec.superseded) candidates.add(rec.id);
            }
            for (const id of candidates) {
              if (!stillEnabled.has(id)) {
                autoActiveIds.delete(id);
                rememberedAutoIds.delete(id);
                pausedAutoIds.delete(id);
                pendingResumeAutoIds.delete(id);
                startupOwnedIds.delete(id);
                sessionLockedOn.delete(id);
                sessionLockedOff.add(id);
                changed = true;
              }
            }
          } else {
            for (const id of [...autoActiveIds]) {
              if (!stillEnabled.has(id)) {
                autoActiveIds.delete(id);
                changed = true;
              }
            }
            if (change.origin === LAYER_RESTORE_ORIGINS.share) {
              for (const id of [...sessionLockedOn]) {
                if (!stillEnabled.has(id) && !pendingHydrationEpochs.has(id)) {
                  sessionLockedOn.delete(id);
                  changed = true;
                }
              }
            }
          }
          if (!stillEnabled.has('cctv')) {
            probedCctvPendingReconcile = false;
            if (probe) invalidateProbe();
          }
          if (changed) emitChange();
          return;
        }

        if (change.type === 'visibility') {
          if (isExplicitLayerStateOrigin(change.origin)) {
            if (change.enabled === true) {
              latestEnableById.delete(change.layerId);
              markHydrated(change.layerId);
              pendingHydrationEpochs.delete(change.layerId);
            }
            applyExplicitVisibility(
              change.layerId,
              Boolean(change.enabled),
              change.origin,
              {
                intentEpoch: change.intentEpoch ?? null,
                recordPendingHydration: false,
                supersedeUndo: change.adopted === true,
              },
            );
            // Direct selection (`adoptLayerVisibility`) adopts an already-ON
            // layer without enqueueing a lifecycle intent; if any retirement or
            // Undo disable is in flight for it, supersede that disable now so
            // the user's adopted layer stays ON and never gets locked off.
            if (change.adopted === true && change.enabled === true) {
              markUndoSuperseded(change.layerId);
              const row = readRows().find(
                (entry) => entry.id === change.layerId,
              );
              const disableInFlight =
                hasInFlightDisable(change.layerId) ||
                row?.lifecycleState === 'disabling';
              if (disableInFlight) {
                void Promise.resolve(
                  manager?.setEnabled?.(change.layerId, true, {
                    origin: change.origin,
                  }),
                ).catch(() => {});
              }
            }
            if (probe && change.layerId === 'cctv') finalizeProbe(probe);
            syncPause();
            return;
          }
          if (change.enabled === true) {
            markDisablesSuperseded(change.layerId, {
              releaseAuto: change.origin !== SMART_LAYER_ORIGIN,
            });
            if (change.origin === 'scene') {
              const removed = autoActiveIds.delete(change.layerId);
              pausedAutoIds.delete(change.layerId);
              startLayerSet.delete(change.layerId);
              startupOwnedIds.delete(change.layerId);
              rememberedAutoIds.delete(change.layerId);
              pendingResumeAutoIds.delete(change.layerId);
              if (removed) emitChange();
            }
            if (change.origin !== SMART_LAYER_ORIGIN) {
              latestEnableById.delete(change.layerId);
            }
            const wasAbortedSmart =
              change.origin === SMART_LAYER_ORIGIN &&
              abortedEnableIds.has(change.layerId);
            markHydrated(change.layerId);
            pendingHydrationEpochs.delete(change.layerId);
            abortedEnableIds.delete(change.layerId);
            if (
              wasAbortedSmart &&
              smartEnabled &&
              !sessionLockedOn.has(change.layerId) &&
              !sessionLockedOff.has(change.layerId)
            ) {
              autoActiveIds.add(change.layerId);
              emitChange();
              if (
                !isPaused() &&
                !isClearAllActive() &&
                !cameraMoving &&
                camera?.flying !== true &&
                settleTimer == null &&
                phase === 'active'
              ) {
                scheduleSettle('resume', { delayMs: 0 });
              }
            }
            if (
              change.layerId === 'cctv' &&
              change.origin !== SMART_LAYER_ORIGIN
            ) {
              probedCctvPendingReconcile = false;
            }
            if (
              change.origin === LAYER_RESTORE_ORIGINS.share &&
              !initialSessionRestorePending
            ) {
              undoEpoch += 1;
              clearAllUndoAborted();
              markUndoSuperseded(change.layerId);
              startLayerSet.delete(change.layerId);
              startupOwnedIds.delete(change.layerId);
              rememberedAutoIds.delete(change.layerId);
              pausedAutoIds.delete(change.layerId);
              pendingResumeAutoIds.delete(change.layerId);
              if (autoActiveIds.delete(change.layerId)) emitChange();
            } else if (
              change.origin === LAYER_RESTORE_ORIGINS.local &&
              configuredStartLayers.has(change.layerId) &&
              !sessionLockedOn.has(change.layerId) &&
              !sessionLockedOff.has(change.layerId)
            ) {
              startupOwnedIds.add(change.layerId);
              if (smartEnabled) {
                if (wasPaused) pausedAutoIds.add(change.layerId);
                if (!autoActiveIds.has(change.layerId)) {
                  autoActiveIds.add(change.layerId);
                  emitChange();
                }
              }
            }
          } else if (
            change.enabled === false &&
            change.origin !== SMART_LAYER_ORIGIN
          ) {
            pendingHydrationEpochs.delete(change.layerId);
            const removedAuto = autoActiveIds.delete(change.layerId);
            const removedLockOn =
              change.origin === LAYER_RESTORE_ORIGINS.share &&
              !isLayerEnabledOrEnabling(change.layerId) &&
              sessionLockedOn.delete(change.layerId);
            if (removedAuto || removedLockOn) emitChange();
          }
          if (probe && change.layerId === 'cctv') finalizeProbe(probe);
          syncPause();
          return;
        }

        if (
          change.type === 'visibility-failed' ||
          change.type === 'visibility-blocked' ||
          change.type === 'visibility-cancelled'
        ) {
          const id = change.layerId;
          // Only release the heap reservation if this failure/cancellation
          // matches the latest request epoch (never let an older superseded
          // request release a newer request's reservation).
          if (change.intentEpoch != null) {
            if (pendingHydrationEpochs.get(id) === change.intentEpoch) {
              pendingHydrationEpochs.delete(id);
            }
          } else if (!manager?.isEffectivelyEnabled?.(id)) {
            pendingHydrationEpochs.delete(id);
          }

          if (change.origin === SMART_LAYER_ORIGIN && change.enabled === true) {
            const row = readRows().find((entry) => entry.id === id);
            if (isRowSettledEnabled(row)) {
              // Abort/error cleanup failed, leaving the layer ON: keep or
              // re-adopt AUTO ownership and schedule one silent reconcile if
              // no settle is already pending so replay/Globe can retire it.
              abortedEnableIds.delete(id);
              const adopted =
                smartEnabled &&
                !sessionLockedOn.has(id) &&
                !sessionLockedOff.has(id);
              if (adopted) {
                autoActiveIds.add(id);
              }
              if (change.type !== 'visibility-cancelled') {
                startCooldown(id);
              }
              emitChange();
              if (
                adopted &&
                !isPaused() &&
                !cameraMoving &&
                camera?.flying !== true &&
                settleTimer == null &&
                longDwellTimer == null &&
                phase === 'active'
              ) {
                scheduleSettle('resume', { delayMs: SETTLE_MS });
              }
            } else {
              const supersededByNewerSmart =
                inFlightSmartEnables.has(id) ||
                manager?.isEffectivelyEnabled?.(id) === true;
              if (!supersededByNewerSmart) {
                autoActiveIds.delete(id);
                abortedEnableIds.delete(id);
                if (change.type !== 'visibility-cancelled') {
                  startCooldown(id);
                }
                if (probe && id === 'cctv') invalidateProbe();
                emitChange();
              }
            }
          } else if (autoActiveIds.has(id)) {
            if (reconcile()) emitChange();
          }
          return;
        }

        if (change.type === 'data-updated' || change.type === 'status') {
          if (probe && (!change.layerId || change.layerId === 'cctv')) {
            finalizeProbe(probe);
          }
          retireAutoUnavailableLayers(change.layerId ?? null);
        }
      }),
    );
  }

  if (typeof manager?.subscribeActivity === 'function') {
    cleanups.push(
      manager.subscribeActivity((change) => {
        if (destroyed || !change) return;
        if (
          change.type === 'data-updated' ||
          change.type === 'status' ||
          change.type === 'panel'
        ) {
          if (probe && (!change.layerId || change.layerId === 'cctv')) {
            finalizeProbe(probe);
          }
          retireAutoUnavailableLayers(change.layerId ?? null);
        }
      }),
    );
  }

  if (qualityEvents?.addEventListener) {
    const changed = (event) => {
      if (!quality.configure(event.detail)) return;
      sampleMotion();
      if (destroyed || !smartEnabled || phase !== 'active' || isPaused())
        return;
      generation++;
      abortActiveApply();
      scheduleSettle('pan', { delayMs: settleDelay() });
    };
    qualityEvents.addEventListener('gev:quality-change', changed);
    cleanups.push(() =>
      qualityEvents.removeEventListener('gev:quality-change', changed),
    );
  }
  cleanups.push(() => stopSampling?.());

  if (typeof camera?.on === 'function') {
    const offMoveStart = camera.on('moveStart', () =>
      handleCameraActivity('moveStart'),
    );
    const offChanged = camera.on(
      'changed',
      () => handleCameraActivity('changed'),
      { threshold: 0.02 },
    );
    const offMoveEnd = camera.on('moveEnd', () =>
      handleCameraActivity('moveEnd'),
    );
    const offFlightEnd = camera.on('flightEnd', () =>
      handleCameraActivity('flightEnd'),
    );
    for (const off of [offMoveStart, offChanged, offMoveEnd, offFlightEnd]) {
      if (typeof off === 'function') cleanups.push(off);
    }
  }

  if (typeof clock?.subscribe === 'function') {
    const offClock = clock.subscribe((state) => handleClockChange(state));
    if (typeof offClock === 'function') cleanups.push(offClock);
  }

  // Retire any adopted start layer that already reported an initial fetch error
  // before the controller attached, and schedule the initial start settle.
  if (smartEnabled && !isPaused()) {
    retireAutoUnavailableLayers();
    scheduleSettle(
      phase === 'starting'
        ? 'start'
        : pendingSessionResume
          ? 'resume'
          : 'camera',
    );
  }

  return {
    getState,
    isAuto: (layerId) => smartEnabled && autoActiveIds.has(layerId),
    getLastTransition: () => lastTransition,
    setEnabled(next) {
      if (destroyed) return;
      const value = Boolean(next);
      if (activeTourSession) activeTourSession.userToggledSmartSwitch = true;
      if (value === smartEnabled) return;
      smartEnabled = value;
      sampleMotion();
      writeSmartLayersEnabled(smartEnabled, storage);
      emitHostEvent({
        name: 'smart_layers.toggled',
        enabled: smartEnabled,
        surface: 'layer-panel',
      });
      generation += 1;
      suppressNextResumeEval = false;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
      clearAllTimers();
      if (!smartEnabled) {
        cancelIdleRetries();
        cancelAllDissolves({ restoreFull: true });
        undoEpoch += 1;
        clearAllUndoAborted();
        pendingClearRetryIds.clear();
        for (const rec of inFlightDisables) rec.clearPending = false;
        rememberedAutoIds = new Set([
          ...autoActiveIds,
          ...(wasPaused
            ? pausedAutoIds
            : [...pausedAutoIds].filter((id) => isLayerEnabledOrEnabling(id))),
          ...pendingResumeAutoIds,
        ]);
        autoActiveIds.clear();
        pausedAutoIds.clear();
        pendingResumeAutoIds.clear();
        pendingSessionResume = false;
        lastTransition = null;
        activeToastTransitionId = null;
        phase = 'off';
        notify({ type: 'hide-toast' });
        emitChange();
        return;
      }
      phase = 'active';
      // Turning Smart Layers back ON is an explicit user request to hand layer
      // management back to Smart Layers for the current view: release prior
      // session-off locks, failure cooldowns, and stale band hysteresis so
      // cleared or manually disabled layers re-populate cleanly, while keeping
      // explicit user-ON (`sessionLockedOn`) and share-restored layers intact.
      sessionLockedOff.clear();
      pruneInactiveLockedOn();
      clearCooldowns();
      band = null;
      // Only re-adopt layers that actually originated from startup defaults or
      // were previously auto-owned; never claim share-restored layers.
      adoptLayers(startupOwnedIds);
      adoptLayers(rememberedAutoIds);
      for (const id of rememberedAutoIds) {
        if (
          !sessionLockedOn.has(id) &&
          !sessionLockedOff.has(id) &&
          !autoActiveIds.has(id) &&
          !isLayerEnabledOrEnabling(id)
        ) {
          pendingResumeAutoIds.add(id);
        }
      }
      for (const id of autoActiveIds) pendingResumeAutoIds.delete(id);
      rememberedAutoIds.clear();
      reconcile();
      emitChange();
      if (!isPaused() && !cameraMoving && camera?.flying !== true) {
        lastActivityAt = timers.now();
        void evaluate('switch_on');
      } else if (!isPaused()) {
        // Wait for active camera motion or flight to end, keeping 'switch_on'.
        scheduleSettle('switch_on');
      }
    },
    async pin(layerId) {
      if (destroyed || !smartEnabled || !autoActiveIds.has(layerId))
        return false;
      pendingPinIds.add(layerId);
      let result = false;
      try {
        result =
          (await manager?.setEnabled?.(layerId, true, { origin: 'user' })) !==
          false;
      } finally {
        pendingPinIds.delete(layerId);
      }
      // Fallback if a minimal manager stub did not fire subscribeVisibilityRequests.
      if (autoActiveIds.has(layerId)) {
        cancelEnable(layerId);
        autoActiveIds.delete(layerId);
        startupOwnedIds.delete(layerId);
        sessionLockedOff.delete(layerId);
        sessionLockedOn.add(layerId);
        emitHostEvent({
          name: 'smart_layers.layer_locked',
          layerId,
          enabled: true,
          surface: 'chip',
        });
        emitChange();
      }
      return result;
    },
    async undo() {
      if (destroyed || !lastTransition) return false;
      const target = lastTransition;
      // Read the shared cancellation epoch without incrementing it: pause,
      // Clear All, Smart Layers OFF, and share navigation bump `undoEpoch` to
      // halt in-flight Undos, while a second Undo on a later toast runs
      // independently and supersedes only any overlapping layers via live locks
      // and `markUndoSuperseded`.
      const myUndoEpoch = undoEpoch;
      const abortedForUndo = new Set();
      const supersededForUndo = new Set();
      if (target.evalGen === generation) {
        const rowsById = new Map(readRows().map((row) => [row.id, row]));
        for (const id of inFlightSmartEnables.keys()) {
          if (autoActiveIds.has(id) && !isRowSettledEnabled(rowsById.get(id))) {
            abortedForUndo.add(id);
          }
        }
      }
      const undoContext = {
        epoch: myUndoEpoch,
        aborted: abortedForUndo,
        superseded: supersededForUndo,
        supersededAll: false,
      };
      activeUndos.add(undoContext);
      lastTransition = null;
      activeToastTransitionId = null;
      // Cancel follow-up work ONLY if the undone transition belongs to the
      // currently active run; never abort a newer view's settle/hydrations!
      if (target.evalGen === generation) {
        generation += 1;
        clearLongDwellTimer();
        invalidateProbe();
        abortActiveApply();
      }
      notify({ type: 'hide-toast' });

      const layersTurnedBackOff = [];
      const layersBroughtBack = [];
      const durationMs = Math.max(0, timers.now() - target.at);

      try {
        for (const id of target.enabled) {
          if (
            destroyed ||
            !smartEnabled ||
            myUndoEpoch !== undoEpoch ||
            isPaused() ||
            isClearAllActive()
          ) {
            break;
          }
          // Re-check live ownership and locks on every iteration so a user pin,
          // explicit toggle, or share navigation during an awaited disable is
          // never overwritten.
          if (
            (!autoActiveIds.has(id) && !abortedForUndo.has(id)) ||
            sessionLockedOn.has(id) ||
            sessionLockedOff.has(id)
          ) {
            continue;
          }
          const wasStartupOwned = startupOwnedIds.has(id);
          abortedForUndo.delete(id);
          const disableRec = startDisable(id);
          let ok = false;
          try {
            undoRequestingContext = undoContext;
            undoRequestingLayerId = id;
            let pending;
            try {
              pending = manager?.setEnabled?.(id, false, { origin: 'user' });
            } finally {
              if (undoRequestingContext === undoContext) {
                undoRequestingContext = null;
                undoRequestingLayerId = null;
              }
            }
            ok = (await pending) !== false;
          } catch {
            ok = false;
          } finally {
            finishDisable(disableRec);
            if (undoRequestingContext === undoContext) {
              undoRequestingContext = null;
              undoRequestingLayerId = null;
            }
          }
          handleClearDisableFailure(disableRec, ok);
          const superseded =
            undoContext.supersededAll || undoContext.superseded.has(id);
          if (ok && !superseded && !sessionLockedOn.has(id)) {
            layersTurnedBackOff.push(id);
            // Lock off even if the manager stub lacks subscribeVisibilityRequests.
            autoActiveIds.delete(id);
            startupOwnedIds.delete(id);
            abortedEnableIds.delete(id);
            sessionLockedOn.delete(id);
            sessionLockedOff.add(id);
          } else if (!superseded && !sessionLockedOn.has(id)) {
            // Refused/failed disable: undo the optimistic explicit lock so a
            // still-visible layer stays AUTO-managed rather than stranded.
            sessionLockedOff.delete(id);
            if (smartEnabled && !isPaused() && isLayerEnabledOrEnabling(id)) {
              autoActiveIds.add(id);
              if (wasStartupOwned) startupOwnedIds.add(id);
            }
          }
        }
        for (const id of target.retired) {
          if (
            destroyed ||
            !smartEnabled ||
            myUndoEpoch !== undoEpoch ||
            isPaused() ||
            isClearAllActive()
          ) {
            break;
          }
          if (
            sessionLockedOff.has(id) ||
            sessionLockedOn.has(id) ||
            isLayerEnabledOrEnabling(id)
          ) {
            continue;
          }
          let ok = false;
          try {
            undoRequestingContext = undoContext;
            undoRequestingLayerId = id;
            let pending;
            try {
              pending = manager?.setEnabled?.(id, true, { origin: 'user' });
            } finally {
              if (undoRequestingContext === undoContext) {
                undoRequestingContext = null;
                undoRequestingLayerId = null;
              }
            }
            ok = (await pending) !== false;
          } catch {
            ok = false;
          } finally {
            if (undoRequestingContext === undoContext) {
              undoRequestingContext = null;
              undoRequestingLayerId = null;
            }
          }
          const superseded =
            undoContext.supersededAll || undoContext.superseded.has(id);
          if (ok && !superseded && !sessionLockedOff.has(id)) {
            layersBroughtBack.push(id);
            autoActiveIds.delete(id);
            startupOwnedIds.delete(id);
            sessionLockedOff.delete(id);
            sessionLockedOn.add(id);
            markHydrated(id);
          } else if (
            !superseded &&
            !sessionLockedOff.has(id) &&
            !isLayerEnabledOrEnabling(id)
          ) {
            sessionLockedOn.delete(id);
          }
        }
      } finally {
        if (undoRequestingContext === undoContext) {
          undoRequestingContext = null;
          undoRequestingLayerId = null;
        }
        activeUndos.delete(undoContext);
      }

      if (layersTurnedBackOff.length === 0 && layersBroughtBack.length === 0) {
        emitChange();
        return false;
      }

      const event = {
        name: 'smart_layers.undone',
        gradation: BAND_IDS[target.band ?? band ?? 0] ?? BAND_IDS[0],
        durationMs,
      };
      if (layersTurnedBackOff.length) event.layersOn = layersTurnedBackOff;
      if (layersBroughtBack.length) event.layersOff = layersBroughtBack;
      emitHostEvent(event);
      emitChange();
      return true;
    },
    notifyNavigationRestoreSettled({ isShare = false } = {}) {
      if (destroyed) return;
      wasPaused = isPaused();
      generation += 1;
      undoEpoch += 1;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
      pendingClearRetryIds.clear();
      for (const rec of inFlightDisables) rec.clearPending = false;
      markAllUndosSuperseded();
      clearAllTimers();
      lastTransition = null;
      activeToastTransitionId = null;
      pausedAutoIds.clear();
      rememberedAutoIds.clear();
      pendingResumeAutoIds.clear();
      pendingSessionResume = false;
      initialSessionRestorePending = false;
      probedCctvPendingReconcile = false;
      if (isShare) {
        autoActiveIds.clear();
        startupOwnedIds.clear();
        if (smartEnabled) {
          phase = 'dormant';
          band = null;
          dormantBaselineReady = false;
        }
        reconcile();
        emitChange();
        if (smartEnabled && !isPaused()) {
          scheduleSettle('camera');
        }
        return;
      }
      if (smartEnabled && (phase === 'dormant' || phase === 'starting')) {
        phase = 'active';
        dormantBaselineReady = true;
      }
      reconcile();
      emitChange();
      if (smartEnabled && !isPaused()) {
        scheduleSettle('resume');
      }
    },
    notifyGlobeReset() {
      if (destroyed) return;
      const hadState =
        sessionLockedOff.size > 0 ||
        cooldown.size > 0 ||
        (smartEnabled && phase === 'dormant');
      const prunedLockOn = pruneInactiveLockedOn();
      sessionLockedOff.clear();
      clearCooldowns();
      band = null;
      generation += 1;
      clearAllTimers();
      suppressNextResumeEval = false;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
      if (smartEnabled && phase === 'dormant') {
        phase = 'active';
        dormantBaselineReady = true;
      }
      if (hadState || prunedLockOn) emitChange();
      if (smartEnabled && !isPaused() && !isClearAllActive()) {
        if (!cameraMoving && camera?.flying !== true) {
          lastActivityAt = timers.now();
          void evaluate('camera');
        } else {
          scheduleSettle('camera');
        }
      }
    },
    notifyInitialShareRestoreSettled() {
      if (destroyed) return;
      initialSessionRestorePending = false;
      syncPause();
      if (smartEnabled && !isPaused() && settleTimer == null) {
        scheduleSettle(
          phase === 'starting'
            ? 'start'
            : pendingSessionResume
              ? 'resume'
              : 'camera',
        );
      }
    },
    notifyToastQueued(transitionId) {
      visibleToastId = null;
      activeToastTransitionId = transitionId ?? null;
    },
    notifyToastShown(transitionId) {
      visibleToastId = transitionId ?? null;
      activeToastTransitionId = transitionId ?? null;
    },
    notifyToastDismissed(transitionId) {
      if (transitionId == null || transitionId === visibleToastId)
        visibleToastId = null;
      if (transitionId == null || activeToastTransitionId === transitionId) {
        activeToastTransitionId = null;
      }
      if (
        lastTransition &&
        (transitionId == null || lastTransition.id === transitionId)
      ) {
        lastTransition = null;
      }
    },
    syncPause() {
      syncPause();
    },
    exportSession() {
      const exportedAuto = smartEnabled
        ? new Set([
            ...autoActiveIds,
            ...(wasPaused
              ? pausedAutoIds
              : [...pausedAutoIds].filter((id) =>
                  isLayerEnabledOrEnabling(id),
                )),
            ...pendingResumeAutoIds,
          ])
        : new Set(rememberedAutoIds);
      for (const id of sessionLockedOn) exportedAuto.delete(id);
      for (const id of sessionLockedOff) exportedAuto.delete(id);
      return {
        autoActiveIds: [...exportedAuto],
        startupOwnedIds: [...startupOwnedIds],
        sessionLockedOn: [...sessionLockedOn],
        sessionLockedOff: [...sessionLockedOff],
        hydratedIds: [...hydratedIds],
        band,
        dormant: phase === 'dormant',
        dormantBaselineReady,
        cctvColdProbeAttempted,
      };
    },
    beginTourSession() {
      if (destroyed) return null;
      if (activeTourSession) {
        activeTourSession.end({ restoreVisibility: true });
      }
      const savedVisibleBefore = new Map();
      for (const row of readRows()) {
        if (row?.id)
          savedVisibleBefore.set(row.id, isLayerEnabledOrEnabling(row.id));
      }
      const tourInFlightEnables = new Map();
      const cancelTourEnable = (id) => {
        const enable = tourInFlightEnables.get(id);
        if (!enable) return;
        tourInFlightEnables.delete(id);
        if (pendingHydrationEpochs.get(id) === enable.hydrationToken) {
          pendingHydrationEpochs.delete(id);
        }
        try {
          enable.controller.abort('smart-layers-tour-cancelled');
        } catch {
          // ignore
        }
      };
      const session = {
        ended: false,
        savedSmartEnabled: smartEnabled,
        savedPhase: phase,
        savedAutoActiveIds: new Set(autoActiveIds),
        savedStartupOwnedIds: new Set(startupOwnedIds),
        savedRememberedAutoIds: new Set(rememberedAutoIds),
        savedSessionLockedOn: new Set(sessionLockedOn),
        savedSessionLockedOff: new Set(sessionLockedOff),
        savedVisibleBefore,
        tourOwnedEnables: new Set(),
        userTouchedLayers: new Set(),
        userToggledSmartSwitch: false,
        cancelTourEnable,
        ensureAutoLayers(layerIds = []) {
          if (destroyed || session.ended || activeTourSession !== session)
            return;
          const rowsById = new Map(readRows().map((row) => [row.id, row]));
          let changed = false;
          for (const id of layerIds) {
            if (!id) continue;
            if (sessionLockedOn.has(id) || session.userTouchedLayers.has(id)) {
              continue;
            }
            const row = rowsById.get(id);
            if (row && (row.disabled || row.locked)) continue;
            if (tourInFlightEnables.has(id)) continue;
            if (isLayerEnabledOrEnabling(id)) {
              if (
                !autoActiveIds.has(id) &&
                (session.savedAutoActiveIds.has(id) ||
                  session.savedStartupOwnedIds.has(id) ||
                  startLayerSet.has(id) ||
                  session.tourOwnedEnables.has(id))
              ) {
                autoActiveIds.add(id);
                changed = true;
              }
              continue;
            }
            cancelDissolve(id, { restoreFull: true });
            const enable = {
              controller: new AbortController(),
              hydrationToken: nextLocalHydrationToken(),
              promise: null,
            };
            autoActiveIds.add(id);
            session.tourOwnedEnables.add(id);
            abortedEnableIds.delete(id);
            tourInFlightEnables.set(id, enable);
            latestEnableById.set(id, enable);
            pendingHydrationEpochs.set(id, enable.hydrationToken);
            changed = true;
            const pending = Promise.resolve(
              manager?.setEnabled?.(id, true, {
                origin: SMART_LAYER_ORIGIN,
                signal: enable.controller.signal,
              }),
            )
              .then((res) => res !== false)
              .catch(() => false)
              .then((ok) => {
                if (tourInFlightEnables.get(id) === enable) {
                  tourInFlightEnables.delete(id);
                }
                if (destroyed || enable.controller.signal.aborted) return;
                if (ok && autoActiveIds.has(id)) {
                  markHydrated(id);
                  if (
                    pendingHydrationEpochs.get(id) === enable.hydrationToken
                  ) {
                    pendingHydrationEpochs.delete(id);
                  }
                  emitChange();
                } else if (!ok && !isLayerEnabledOrEnabling(id)) {
                  autoActiveIds.delete(id);
                  session.tourOwnedEnables.delete(id);
                  if (
                    pendingHydrationEpochs.get(id) === enable.hydrationToken
                  ) {
                    pendingHydrationEpochs.delete(id);
                  }
                  emitChange();
                }
              });
            enable.promise = pending;
          }
          if (changed) emitChange();
        },
        releaseAutoLayers(layerIds = []) {
          if (destroyed || session.ended || activeTourSession !== session)
            return;
          let changed = false;
          for (const id of layerIds) {
            if (!id) continue;
            if (sessionLockedOn.has(id) || session.userTouchedLayers.has(id)) {
              continue;
            }
            const ownedBySmartOrTour =
              autoActiveIds.has(id) ||
              session.tourOwnedEnables.has(id) ||
              inFlightSmartEnables.has(id) ||
              tourInFlightEnables.has(id);
            if (!ownedBySmartOrTour) continue;
            cancelEnable(id);
            cancelTourEnable(id);
            if (autoActiveIds.delete(id)) changed = true;
            session.tourOwnedEnables.delete(id);
            if (isLayerEnabledOrEnabling(id)) {
              const disableRec = startDisable(id);
              void Promise.resolve(
                manager?.setEnabled?.(id, false, {
                  origin: SMART_LAYER_ORIGIN,
                }),
              )
                .then((res) => res !== false)
                .catch(() => false)
                .then((ok) => {
                  finishDisable(disableRec);
                  if (ok && !destroyed) {
                    void reclaimRetiredLayer(id, {
                      hydrationEpoch: disableRec.hydrationEpoch,
                    });
                  }
                });
            }
          }
          if (changed) emitChange();
        },
        evaluateNow() {
          if (destroyed || session.ended || activeTourSession !== session)
            return;
          generation += 1;
          clearAllTimers();
          band = null;
          if (smartEnabled && !isPaused() && !isClearAllActive()) {
            if (!cameraMoving && camera?.flying !== true) {
              lastActivityAt = timers.now();
              void evaluate('camera');
            } else {
              scheduleSettle('camera');
            }
          }
        },
        end({ restoreVisibility = true } = {}) {
          if (session.ended) return;
          session.ended = true;
          if (activeTourSession === session) activeTourSession = null;
          for (const id of [...tourInFlightEnables.keys()]) {
            cancelTourEnable(id);
          }
          if (destroyed) return;
          generation += 1;
          clearAllTimers();
          invalidateProbe();
          abortActiveApply();
          cancelAllDissolves({ restoreFull: true });

          const touchedOn = new Set(
            [...session.userTouchedLayers].filter((id) =>
              sessionLockedOn.has(id),
            ),
          );
          const touchedOff = new Set(
            [...session.userTouchedLayers].filter((id) =>
              sessionLockedOff.has(id),
            ),
          );

          sessionLockedOn.clear();
          for (const id of session.savedSessionLockedOn) {
            if (!touchedOff.has(id)) sessionLockedOn.add(id);
          }
          for (const id of touchedOn) sessionLockedOn.add(id);

          sessionLockedOff.clear();
          for (const id of session.savedSessionLockedOff) {
            if (!touchedOn.has(id)) sessionLockedOff.add(id);
          }
          for (const id of touchedOff) sessionLockedOff.add(id);

          const nextSmartEnabled = session.userToggledSmartSwitch
            ? smartEnabled
            : session.savedSmartEnabled;
          smartEnabled = nextSmartEnabled;

          const disableQuietly = (id) => {
            cancelEnable(id);
            autoActiveIds.delete(id);
            if (!isLayerEnabledOrEnabling(id)) return;
            const disableRec = startDisable(id);
            void Promise.resolve(
              manager?.setEnabled?.(id, false, {
                origin: SMART_LAYER_ORIGIN,
              }),
            )
              .then((res) => res !== false)
              .catch(() => false)
              .then((ok) => {
                finishDisable(disableRec);
                if (ok && !destroyed) {
                  void reclaimRetiredLayer(id, {
                    hydrationEpoch: disableRec.hydrationEpoch,
                  });
                }
              });
          };

          const mustRestoreAll =
            Boolean(restoreVisibility) || !nextSmartEnabled;
          if (mustRestoreAll) {
            const candidateIds = new Set([
              ...session.savedVisibleBefore.keys(),
              ...session.tourOwnedEnables,
              ...autoActiveIds,
            ]);
            for (const id of candidateIds) {
              if (
                session.userTouchedLayers.has(id) ||
                sessionLockedOn.has(id)
              ) {
                continue;
              }
              const wasVisible = Boolean(session.savedVisibleBefore.get(id));
              if (sessionLockedOff.has(id)) {
                disableQuietly(id);
                continue;
              }
              const nowVisible = isLayerEnabledOrEnabling(id);
              if (nowVisible === wasVisible) continue;
              if (!wasVisible) {
                disableQuietly(id);
              } else {
                void Promise.resolve(
                  manager?.setEnabled?.(id, true, {
                    origin: SMART_LAYER_ORIGIN,
                  }),
                ).catch(() => false);
              }
            }
          } else {
            // Natural completion on the full globe: retire tour-only district
            // layers and any layer the visitor had session-locked OFF.
            for (const id of new Set([
              ...session.tourOwnedEnables,
              ...autoActiveIds,
            ])) {
              if (
                session.userTouchedLayers.has(id) ||
                sessionLockedOn.has(id)
              ) {
                continue;
              }
              if (
                sessionLockedOff.has(id) ||
                (!startLayerSet.has(id) && !session.savedVisibleBefore.get(id))
              ) {
                disableQuietly(id);
              }
            }
          }

          if (!smartEnabled) {
            autoActiveIds.clear();
            rememberedAutoIds = new Set(session.savedRememberedAutoIds);
            phase = 'off';
            band = null;
            notify({ type: 'hide-toast' });
          } else {
            startupOwnedIds.clear();
            for (const id of session.savedStartupOwnedIds) {
              if (!session.userTouchedLayers.has(id)) startupOwnedIds.add(id);
            }
            for (const id of [...autoActiveIds]) {
              if (
                sessionLockedOn.has(id) ||
                sessionLockedOff.has(id) ||
                !isLayerEnabledOrEnabling(id)
              ) {
                autoActiveIds.delete(id);
              }
            }
            phase =
              session.savedPhase === 'off' ? 'active' : session.savedPhase;
            band = null;
          }
          emitChange();
        },
      };

      activeTourSession = session;
      generation += 1;
      clearAllTimers();
      smartEnabled = true;
      phase = 'active';
      band = null;
      sessionLockedOff.clear();
      clearCooldowns();
      emitChange();

      return {
        ensureAutoLayers: session.ensureAutoLayers,
        releaseAutoLayers: session.releaseAutoLayers,
        evaluateNow: session.evaluateNow,
        end: session.end,
      };
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      activeTourSession = null;
      destroyed = true;
      generation += 1;
      suppressNextResumeEval = false;
      suppressCurrentMotionEnd = false;
      clearMotionPose = null;
      pendingClearRetryIds.clear();
      inFlightDisables.clear();
      clearAllTimers();
      cancelIdleRetries();
      cancelAllDissolves({ restoreFull: true });
      syncAutoManagedModules({ clearAll: true });
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // ignore
        }
      }
      subscribers.clear();
    },
  };
}
