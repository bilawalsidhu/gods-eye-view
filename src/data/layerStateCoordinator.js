/**
 * Applies layer state to the running application: restores shared and stored
 * layer choices and persists changes to browser storage.
 */

import {
  LAYER_RESTORE_ORIGINS,
  LAYER_STATE_REGISTRY,
  LAYER_STATE_STORAGE_KEY,
  REGISTRY_BY_ID,
  SHARE_TRACKING_RESTORE_POLICIES,
  SMART_LAYER_ORIGIN,
  cloneLayerState,
  createDefaultLayerState,
  isExplicitLayerStateOrigin,
  layerOptionsForRestore,
  normalizeLayerState,
  optionSpecs,
  parseStoredLayerState,
  serializeStoredLayerState,
  userLayerEntries,
} from './layerState.js';
import { browserStorage } from '../browserStorage.js';

/**
 * Detect whether this browser matches the constrained device profile
 * (`mobile-shell`, touch-only pointer, or `navigator.deviceMemory <= 4`),
 * kept local so `ui-shell` package boundaries never pull Smart Layers coverage.
 */
function defaultProfileOf(env = globalThis) {
  const body = env?.body ?? env?.document?.body ?? null;
  if (body?.classList?.contains?.('mobile-shell')) return 'constrained';
  if (typeof env?.matchMedia === 'function') {
    try {
      if (env.matchMedia('(pointer: coarse) and (hover: none)')?.matches)
        return 'constrained';
      if (
        env.matchMedia('(pointer: coarse)')?.matches &&
        !env.matchMedia('(any-pointer: fine)')?.matches
      )
        return 'constrained';
    } catch {
      // Browser or test stubs may disallow matchMedia access.
    }
  }
  const deviceMemory = env?.navigator?.deviceMemory;
  if (Number.isFinite(deviceMemory) && deviceMemory <= 4) return 'constrained';
  return 'desktop';
}

/**
 * Dependent layers whose `enable()` checks whether their dependency layers are
 * already enabled to decide dependency ownership (`rocket-launches` ->
 * `satellites`, `military-awareness` -> contacts dependencies). During
 * serialized constrained restores, these MUST run after their dependencies so
 * they never claim ownership of a layer that the same share explicitly enabled.
 */
const CONSTRAINED_DEPENDENT_LAYERS = new Set([
  'rocket-launches',
  'military-awareness',
]);

/**
 * Local storage: ids of the layers the user switched off by hand and nothing
 * has handed back since. Only start layers are ever held off by it.
 */
export const CLEARED_LAYERS_STORAGE_KEY = 'gev:cleared-layers:v1';

/** Re-check cadence while a shared subject waits for its feed row to arrive. */
const PENDING_TRACKING_POLL_MS = 1_000;

const TRACKING_OPTION_KEY_BY_LAYER = Object.freeze({
  flights: 'selectedFlightsTrackingId',
  military: 'selectedMilitaryTrackingId',
  satellites: 'selectedSatTrackingId',
});

function currentLayerOutcome(dataManager, layerId) {
  const state = dataManager.getLayerLifecycleState?.(layerId);
  return {
    settledEnabled: Boolean(state?.enabled),
    lifecycleState: state?.lifecycleState || 'missing',
    lifecycleUncertain: Boolean(state?.uncertain),
  };
}

/**
 * Owns durable user layer preferences independently from transient runtime
 * choreography, and coordinates passive post-registration restoration.
 */
export class LayerStateCoordinator {
  constructor(
    dataManager,
    shareLinkManager,
    {
      storage = browserStorage(),
      restoreGate = null,
      onDurableStateChange = null,
      onTrackingRestoreStatus = null,
      // () => boolean: whether the start layers the user cleared stay off.
      keepClearedStartLayers = () => false,
      profile = () => defaultProfileOf(),
      now = () => Date.now(),
      // Injectable so the pending-window behavior is deterministically testable
      // without sleeping out a 90 s expiry.
      setTimer = (fn, ms) => setTimeout(fn, ms),
      clearTimer = (handle) => clearTimeout(handle),
    } = {},
  ) {
    if (!dataManager?.registrationsFinalized) {
      throw new Error(
        'Layer state requires finalized data-layer registrations',
      );
    }
    this.dataManager = dataManager;
    this.shareLinkManager = shareLinkManager || null;
    this.storage = storage;
    this.restoreGate = restoreGate;
    this.onDurableStateChange = onDurableStateChange;
    this.onTrackingRestoreStatus = onTrackingRestoreStatus;
    this.keepClearedStartLayers = keepClearedStartLayers;
    this.profile = profile;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this._durableState = createDefaultLayerState();
    this._source = 'defaults';
    this._destroyed = false;
    this._restoreControllers = new Map();
    // Per layer, the newest request of the user's and the choice before it.
    this._clearedRequests = new Map();
    this._shareCreatedAtMs = null;
    this._trackingRestoreController = null;
    this._trackingRestoreGeneration = 0;
    this._pendingTrackingTimer = null;
    this._pendingTrackingContext = null;
    this._unsubscribe = this.dataManager.subscribe((change) =>
      this._handleManagerChange(change),
    );
    this._unsubscribeVisibilityRequests =
      this.dataManager.subscribeVisibilityRequests((change) =>
        this._handleVisibilityRequest(change),
      );
    this.restorePromise = Promise.resolve([]);
    this.lastRestoreResults = [];
  }

  start({
    shareLayerState = null,
    allowLocalState = true,
    shareCreatedAtMs = null,
    startLayerIds = [],
    origin = null,
  } = {}) {
    if (this._destroyed)
      throw new Error('Layer-state coordinator is destroyed');
    let selected = shareLayerState ? this._normalize(shareLayerState) : null;
    if (selected) {
      this._source = 'share';
      this._shareCreatedAtMs = Number.isFinite(shareCreatedAtMs)
        ? shareCreatedAtMs
        : null;
    } else if (allowLocalState) {
      let stored = null;
      try {
        stored = parseStoredLayerState(
          this.storage?.getItem?.(LAYER_STATE_STORAGE_KEY),
        );
      } catch {
        /* best effort */
      }
      if (stored) {
        selected = this._normalize(stored);
        this._source = 'local';
      }
    }
    if (!selected && startLayerIds.length) {
      // The layers the application starts with when nothing names any:
      // restored passively, so they are never written as the user's choice.
      // With Smart Layers off, those the user cleared stay off.
      const cleared = this.keepClearedStartLayers()
        ? this._readClearedLayers()
        : new Set();
      selected = this._normalize({
        enabledLayerIds: startLayerIds.filter((id) => !cleared.has(id)),
      });
      this._source = 'start';
    } else if (!selected && !allowLocalState) {
      // A valid historical camera/style share with no v2 layer payload keeps
      // the exact legacy default-layer behavior. It must not inherit an
      // unrelated recipient's saved local layer preferences.
      this._source = 'legacy-share';
    }
    this._durableState = selected || createDefaultLayerState();
    this.shareLinkManager?.setLayerStateProvider?.(() =>
      this.getDurableState(),
    );
    this.shareLinkManager?.onLayerStateChange?.();
    this._notifyDurableState();
    if (!selected) return this.restorePromise;
    this.restorePromise = this._restoreSelectedState(
      origin ||
        (this._source === 'share'
          ? LAYER_RESTORE_ORIGINS.share
          : LAYER_RESTORE_ORIGINS.local),
    );
    return this.restorePromise;
  }

  /**
   * Replace the running layer state with a share opened later in this tab
   * (hash navigation). Every in-flight restore and pending shared Follow is
   * superseded; the new state restores through the same passive share origin
   * as start-up, so recipient-local preferences are never written. A share
   * without a layer payload restores the defaults, as a reload of it would.
   */
  applyShareLayerState({
    shareLayerState = null,
    shareCreatedAtMs = null,
    origin = LAYER_RESTORE_ORIGINS.share,
  } = {}) {
    if (this._destroyed) return Promise.resolve([]);
    for (const controller of this._restoreControllers.values())
      controller.abort('superseded-by-share-navigation');
    this._revokePendingTrackingWatch('superseded-by-share-navigation');
    const selected = shareLayerState ? this._normalize(shareLayerState) : null;
    this._source = selected ? 'share' : 'legacy-share';
    this._shareCreatedAtMs =
      selected && Number.isFinite(shareCreatedAtMs) ? shareCreatedAtMs : null;
    this._durableState = selected || createDefaultLayerState();
    this.shareLinkManager?.onLayerStateChange?.();
    this._notifyDurableState();
    this.restorePromise = this._restoreSelectedState(origin);
    return this.restorePromise;
  }

  get source() {
    return this._source;
  }

  /**
   * Canonical layer state holding only the layers this application
   * registered. An application built without a layer never restores, stores
   * or shares it, even when a link or saved state from a build that has it
   * names it. Filtering before normalizing lets normalization drop options
   * that depend on a layer that is not here (a tracked selection).
   */
  _normalize(candidate) {
    const input = candidate && typeof candidate === 'object' ? candidate : {};
    return normalizeLayerState({
      ...input,
      enabledLayerIds: Array.isArray(input.enabledLayerIds)
        ? input.enabledLayerIds.filter((id) =>
            this.dataManager.layers.has(String(id)),
          )
        : [],
    });
  }

  getDurableState() {
    return cloneLayerState(this._durableState);
  }

  _readClearedLayers() {
    try {
      const saved = JSON.parse(
        this.storage?.getItem?.(CLEARED_LAYERS_STORAGE_KEY) || '[]',
      );
      if (!Array.isArray(saved)) return new Set();
      return new Set(
        saved.filter((id) => typeof id === 'string' && REGISTRY_BY_ID.has(id)),
      );
    } catch {
      return new Set();
    }
  }

  _writeClearedLayers({ off = [], on = [] }) {
    try {
      const cleared = this._readClearedLayers();
      const before = JSON.stringify([...cleared].sort());
      for (const id of off) {
        if (typeof id === 'string' && REGISTRY_BY_ID.has(id)) cleared.add(id);
      }
      for (const id of on) {
        if (typeof id === 'string') cleared.delete(id);
      }
      const after = JSON.stringify([...cleared].sort());
      if (after === before) return;
      this.storage?.setItem?.(CLEARED_LAYERS_STORAGE_KEY, after);
    } catch {
      /* storage can be unavailable or quota-limited */
    }
  }

  /**
   * Whether this change hands a cleared layer back without a request of the
   * user's (`_handleVisibilityRequest` records those): they took over a layer
   * already on, or a switched-on Smart Layers turned it on. A link, a scene, a
   * mode or a tour only borrows the layer.
   */
  _endsCleared({ origin, adopted }) {
    if (isExplicitLayerStateOrigin(origin)) return adopted === true;
    return origin === SMART_LAYER_ORIGIN && !this.keepClearedStartLayers();
  }

  _notifyDurableState() {
    try {
      this.onDurableStateChange?.(this.getDurableState());
    } catch {
      /* UI sync is best effort */
    }
  }

  _handleVisibilityRequest(change) {
    if (!isExplicitLayerStateOrigin(change?.origin)) return;
    // Recorded as asked, not as settled: a feed that is down, or a reload
    // before the layer settles, does not undo what the user chose.
    this._clearedRequests.set(change.layerId, {
      intentEpoch: change.intentEpoch,
      wasCleared: this._readClearedLayers().has(change.layerId),
    });
    this._writeClearedLayers({
      [change.enabled ? 'on' : 'off']: [change.layerId],
    });
    this._restoreControllers
      .get(change.layerId)
      ?.abort('superseded-by-explicit-visibility');
    if (SHARE_TRACKING_RESTORE_POLICIES[change.layerId]) {
      this._revokePendingTrackingWatch('superseded-by-explicit-visibility');
    }
  }

  /** Revoke every passive restore before explicit navigation can be reclaimed. */
  cancelPendingRestores(reason = 'superseded-by-explicit-navigation') {
    for (const controller of this._restoreControllers.values())
      controller.abort(reason);
    this._revokePendingTrackingWatch(reason);
  }

  /**
   * Revoke a pending shared Follow. Physical navigation may also clear only
   * the exact passive selection, without writing recipient preferences.
   */
  cancelPendingShareTracking(
    reason = 'superseded-by-explicit-navigation',
    { clearSelection = false } = {},
  ) {
    this._revokePendingTrackingWatch(reason);
    if (!clearSelection) return false;
    const selected = this._selectedShareTrackingTarget();
    return selected ? this._passivelyClearTrackingSelection(selected) : false;
  }

  _handleManagerChange(change) {
    if (!change || this._destroyed) return;
    // Parameter and visibility ownership are independent. A newer explicit
    // option request may replace passive share options, but it must not abort
    // the same layer's visibility lifecycle.
    if (change.type === 'params-requested') {
      if (
        isExplicitLayerStateOrigin(change.origin) &&
        SHARE_TRACKING_RESTORE_POLICIES[change.layerId]
      ) {
        this._revokePendingTrackingWatch('superseded-by-explicit-params');
      }
      return;
    }
    // A layer that goes away takes its latch with it, at ANY origin — a
    // programmatic disable or teardown never reaches the explicit-intent path
    // below, so revoke here before that early return.
    if (
      change.type === 'visibility' &&
      change.enabled === false &&
      SHARE_TRACKING_RESTORE_POLICIES[change.layerId]
    ) {
      this._revokePendingTrackingWatch('owner-layer-disabled');
    }
    if (
      change.type === 'visibility' &&
      change.enabled &&
      this._endsCleared(change)
    ) {
      this._clearedRequests.delete(change.layerId);
      this._writeClearedLayers({ on: [change.layerId] });
    }
    if (!isExplicitLayerStateOrigin(change.origin)) return;
    if (change.type === 'selection-clear-requested') {
      // Clear All supersedes every queued passive enable and any earlier
      // in-flight explicit toggle before the first awaited disable settles.
      // Passive disables stay intact so aborting them cannot resurrect layers.
      this._clearedRequests.clear();
      const toClear = new Set([
        ...this._durableState.enabledLayerIds,
        ...(Array.isArray(change.targetIds) ? change.targetIds : []),
      ]);
      if (toClear.size > 0) this._writeClearedLayers({ off: [...toClear] });
      for (const id of this._durableState.enabledLayerIds) {
        this._restoreControllers
          .get(id)
          ?.abort('superseded-by-explicit-visibility');
      }
      this._revokePendingTrackingWatch('superseded-by-explicit-visibility');
      return;
    }
    if (
      change.type === 'visibility-cancelled' &&
      change.cancellationReason === 'caller-abort'
    ) {
      // Whoever asked took the request back, so the choice before it stands.
      const asked = this._clearedRequests.get(change.layerId);
      if (asked?.intentEpoch === change.intentEpoch) {
        this._clearedRequests.delete(change.layerId);
        this._writeClearedLayers({
          [asked.wasCleared ? 'off' : 'on']: [change.layerId],
        });
      }
      return;
    }
    if (change.type === 'selection-cleared') {
      // Only layers a newer request turned back on survive Clear All. Any
      // other saved layer would reappear from the share link or a reload.
      // Cleared-layer storage and stale request rollback entries were already
      // updated synchronously on selection-clear-requested, so do not overwrite
      // newer explicit requests made while Clear All was disabling layers.
      const stillEnabled = new Set(change.enabledLayerIds || []);
      const dropped = this._durableState.enabledLayerIds.filter(
        (id) => !stillEnabled.has(id),
      );
      if (dropped.length === 0) return;
      for (const layerId of dropped) {
        this._restoreControllers
          .get(layerId)
          ?.abort('superseded-by-explicit-visibility');
      }
      if (dropped.some((id) => SHARE_TRACKING_RESTORE_POLICIES[id])) {
        this._revokePendingTrackingWatch('superseded-by-explicit-visibility');
      }
      this._commitExplicit({
        ...this._durableState,
        enabledLayerIds: this._durableState.enabledLayerIds.filter((id) =>
          stillEnabled.has(id),
        ),
      });
      return;
    }
    if (change.type === 'visibility') {
      this._restoreControllers
        .get(change.layerId)
        ?.abort('superseded-by-explicit-visibility');
      if (SHARE_TRACKING_RESTORE_POLICIES[change.layerId]) {
        this._revokePendingTrackingWatch('superseded-by-explicit-visibility');
      }
      const enabled = new Set(this._durableState.enabledLayerIds);
      if (change.enabled) enabled.add(change.layerId);
      else enabled.delete(change.layerId);
      this._commitExplicit({
        ...this._durableState,
        enabledLayerIds: [...enabled],
      });
      return;
    }
    if (change.type !== 'params') return;
    const entry = REGISTRY_BY_ID.get(change.layerId);
    if (!entry?.optionOwner) return;
    const ownerId = entry.optionOwner;
    const nextOwnerOptions = { ...this._durableState.options[ownerId] };
    const requestedParams = change.requestedParams || {};
    const trackingOptionKey =
      TRACKING_OPTION_KEY_BY_LAYER[change.layerId] || null;
    let changed = false;
    for (const spec of optionSpecs(ownerId)) {
      // Only persist keys present in this explicit request. getLayerParams()
      // can return a wider live snapshot containing transient or passively
      // changed values that this user action did not own. Tracking is the one
      // exception: an unrelated explicit option cancels a pending restoration
      // in that family, so its wider live value (active ID or null) must replace
      // the formerly durable pending ID instead of allowing reload resurrection.
      const explicitlyRequested = Object.hasOwn(requestedParams, spec.key);
      const implicitTrackingSync =
        !explicitlyRequested && spec.key === trackingOptionKey;
      // Packed options can persist only the subkeys owned by this request.
      const requestedValue =
        explicitlyRequested || implicitTrackingSync
          ? change.params[spec.key]
          : spec.patchRequested?.(
              nextOwnerOptions[spec.key],
              change.params[spec.key],
              requestedParams,
            );
      if (
        !explicitlyRequested &&
        !implicitTrackingSync &&
        requestedValue === undefined
      )
        continue;
      const value = spec.normalize(requestedValue);
      if (value === null) {
        if (implicitTrackingSync) {
          nextOwnerOptions[spec.key] = null;
          changed = true;
          continue;
        }
        if (spec.defaultValue !== null || change.params[spec.key] !== null)
          continue;
      }
      nextOwnerOptions[spec.key] = value;
      changed = true;
    }
    if (!changed) return;
    this._commitExplicit({
      ...this._durableState,
      options: { ...this._durableState.options, [ownerId]: nextOwnerOptions },
    });
  }

  _commitExplicit(candidate) {
    this._durableState = this._normalize(candidate);
    const serialized = serializeStoredLayerState(this._durableState);
    try {
      if (this.storage?.getItem?.(LAYER_STATE_STORAGE_KEY) !== serialized) {
        this.storage?.setItem?.(LAYER_STATE_STORAGE_KEY, serialized);
      }
    } catch {
      /* storage can be unavailable or quota-limited */
    }
    this.shareLinkManager?.onLayerStateChange?.();
    this._notifyDurableState();
  }

  async _waitForRestoreGate() {
    if (!this.restoreGate) return;
    await (typeof this.restoreGate === 'function'
      ? this.restoreGate()
      : this.restoreGate);
  }

  _isConstrainedProfile() {
    const resolved =
      typeof this.profile === 'function' ? this.profile() : this.profile;
    return resolved === 'constrained';
  }

  async _restoreSelectedState(origin) {
    // With Smart Layers on, a clear lasts until the layer is next on.
    if (!this.keepClearedStartLayers()) {
      for (const id of this._durableState.enabledLayerIds)
        this._clearedRequests.delete(id);
      this._writeClearedLayers({ on: this._durableState.enabledLayerIds });
    }
    // One controller set per run: a superseded run must not clear the newer
    // run's controllers when it settles. User layers carry enabled state in
    // `ul` and are registered with the manager like any built-in, so they
    // restore through the same loop. They own no options, so
    // layerOptionsForRestore returns null for them.
    const restoreEntries = [...LAYER_STATE_REGISTRY, ...userLayerEntries()];
    const controllers = new Map();
    for (const entry of restoreEntries) {
      controllers.set(entry.id, new AbortController());
    }
    this._restoreControllers = controllers;
    try {
      await this._waitForRestoreGate();
      const enabled = new Set(this._durableState.enabledLayerIds);
      // Enabled Space Missions acquires Satellites, for its orbit data, after
      // Satellites' saved options apply.
      const missionsHoldSatellites = enabled.has('rocket-launches');
      const missions = this.dataManager.layers.get('rocket-launches')?.module;
      const results = new Array(restoreEntries.length);
      const pending = [];

      const cancelledOutcome = (entry, targetEnabled, appliedOptions = {}) => ({
        layerId: entry.id,
        targetEnabled,
        origin,
        phase: 'reserved',
        ...currentLayerOutcome(this.dataManager, entry.id),
        appliedOptions,
        cancellationReason: this._destroyed ? 'destroyed' : 'superseded',
        errorClass: 'cancelled',
        persistenceWrite: false,
        succeeded: false,
      });

      const failedOutcome = (entry, targetEnabled, error) => ({
        layerId: entry.id,
        targetEnabled,
        origin,
        phase: 'coordinator',
        ...currentLayerOutcome(this.dataManager, entry.id),
        appliedOptions: {},
        cancellationReason: null,
        errorClass: error?.name || 'Error',
        error: String(error?.message || error),
        persistenceWrite: false,
        succeeded: false,
      });

      // Phase 1: synchronously reserve passive option state and mission/satellite
      // ownership handoffs across the registry before any async enable settles,
      // so later explicit params win on their own lane and Satellites options
      // apply before Space Missions borrows them — even when enables serialize.
      for (let index = 0; index < restoreEntries.length; index += 1) {
        const entry = restoreEntries[index];
        const controller = controllers.get(entry.id);
        const targetEnabled = enabled.has(entry.id);
        try {
          const options = layerOptionsForRestore(this._durableState, entry.id);
          if (this._source === 'share' && options) {
            for (const trackingKey of Object.values(
              TRACKING_OPTION_KEY_BY_LAYER,
            )) {
              delete options[trackingKey];
            }
          }
          if (this._destroyed || controller.signal.aborted) {
            results[index] = cancelledOutcome(entry, targetEnabled);
            continue;
          }
          const paramsSucceeded =
            !options ||
            Object.keys(options).length === 0 ||
            this.dataManager.setLayerParams(entry.id, options, { origin });
          const appliedOptions = paramsSucceeded && options ? options : {};
          const sharedSatellites =
            entry.id === 'satellites' &&
            (this._source === 'share' || this._source === 'legacy-share');
          if (
            !targetEnabled &&
            entry.id === 'satellites' &&
            missionsHoldSatellites
          ) {
            const missionsOn = this.dataManager.isEnabled('rocket-launches');
            if (sharedSatellites && missionsOn)
              missions?.borrowRestoredSatellites?.();
            // Release a previous independent enable before Missions borrows it.
            // Mission entry already waits for Satellites to settle, so both
            // visibility intents can be reserved before a later user action.
            if (
              !sharedSatellites ||
              missionsOn ||
              !this.dataManager.isEffectivelyEnabled('satellites')
            ) {
              results[index] = {
                layerId: entry.id,
                targetEnabled,
                origin,
                phase: 'settled',
                ...currentLayerOutcome(this.dataManager, entry.id),
                appliedOptions,
                errorClass: paramsSucceeded ? null : 'ParamsRejected',
                persistenceWrite: false,
                succeeded: paramsSucceeded,
              };
              continue;
            }
          } else if (sharedSatellites) {
            // The share now owns Satellites, whether it turns them on or off.
            missions?.keepRestoredSatellites?.();
          }
          pending.push({
            index,
            entry,
            controller,
            targetEnabled,
            appliedOptions,
            paramsSucceeded,
          });
        } catch (error) {
          results[index] = failedOutcome(entry, targetEnabled, error);
        }
      }

      const runVisibilityRestore = async (item) => {
        const {
          entry,
          controller,
          targetEnabled,
          appliedOptions,
          paramsSucceeded,
        } = item;
        if (this._destroyed || controller.signal.aborted) {
          return cancelledOutcome(entry, targetEnabled, appliedOptions);
        }
        try {
          const result = await this.dataManager.restoreLayerState(
            entry.id,
            {
              enabled: targetEnabled,
              params: null,
            },
            { origin, signal: controller.signal },
          );
          return {
            ...result,
            appliedOptions,
            errorClass: paramsSucceeded ? result.errorClass : 'ParamsRejected',
            succeeded: paramsSucceeded && result.succeeded,
          };
        } catch (error) {
          return failedOutcome(entry, targetEnabled, error);
        }
      };

      // Phase 2: on constrained devices, release disables first and serialize
      // layer enables (concurrency 1) so heavy cold-start or share-link restores
      // do not spike memory/CPU concurrently. Desktop preserves full fan-out.
      if (this._isConstrainedProfile()) {
        const disables = pending.filter((item) => !item.targetEnabled);
        // Stable-partition enables so dependency layers finish restoring before
        // dependent layers (Missions, Contacts) check whether they are on.
        const baseEnables = [];
        const dependentEnables = [];
        for (const item of pending) {
          if (!item.targetEnabled) continue;
          if (CONSTRAINED_DEPENDENT_LAYERS.has(item.entry.id)) {
            dependentEnables.push(item);
          } else {
            baseEnables.push(item);
          }
        }
        const enables = [...baseEnables, ...dependentEnables];
        await Promise.all(
          disables.map(async (item) => {
            results[item.index] = await runVisibilityRestore(item);
          }),
        );
        for (const item of enables) {
          results[item.index] = await runVisibilityRestore(item);
        }
      } else {
        await Promise.all(
          pending.map(async (item) => {
            results[item.index] = await runVisibilityRestore(item);
          }),
        );
      }

      // A run superseded by a newer share keeps the newer run's results.
      if (this._restoreControllers === controllers)
        this.lastRestoreResults = results;
      return results.map((result) => ({ ...result }));
    } finally {
      if (this._restoreControllers === controllers)
        this._restoreControllers.clear();
      this._notifyDurableState();
    }
  }

  _selectedShareTrackingTarget() {
    if (this._source !== 'share') return null;
    for (const [layerId, policy] of Object.entries(
      SHARE_TRACKING_RESTORE_POLICIES,
    )) {
      const targetId =
        this._durableState.options?.[policy.optionOwner]?.[policy.optionKey];
      if (targetId !== null && targetId !== undefined && targetId !== '') {
        return { layerId, targetId, ...policy };
      }
    }
    return null;
  }

  _passivelyClearTrackingSelection(selected) {
    const current =
      this._durableState.options?.[selected.optionOwner]?.[selected.optionKey];
    if (String(current) !== String(selected.targetId)) return false;
    const ownerOptions = {
      ...this._durableState.options[selected.optionOwner],
      [selected.optionKey]: null,
    };
    this._durableState = this._normalize({
      ...this._durableState,
      options: {
        ...this._durableState.options,
        [selected.optionOwner]: ownerOptions,
      },
    });
    this.dataManager.setLayerParams?.(
      selected.layerId,
      { [selected.optionKey]: null },
      { origin: LAYER_RESTORE_ORIGINS.share },
    );
    this.shareLinkManager?.onLayerStateChange?.();
    this._notifyDurableState();
    return true;
  }

  /**
   * `atMs` is the moment the subject was first found ABSENT, not the moment the
   * verdict is delivered. Waiting out the pending window must not by itself
   * push a fresh link into the "expired" wording — that word describes the
   * SHARE's age, not how long this client watched for the subject.
   */
  _classifyMissingTrackingTarget(selected, atMs = this.now()) {
    const copiedAt = this._shareCreatedAtMs;
    if (!Number.isFinite(copiedAt)) return 'unavailable';
    const ageMs = atMs - copiedAt;
    return ageMs > selected.expiryWindowMs ? 'expired' : 'unavailable';
  }

  /** Whether the owning layer currently follows the shared subject. */
  _trackingTargetLatched(selected) {
    const params = this.dataManager.getLayerParams?.(selected.layerId);
    const active = params?.[selected.optionKey];
    return (
      active !== null &&
      active !== undefined &&
      String(active) === String(selected.targetId)
    );
  }

  /** Stop watching a pending shared subject without deciding its fate. */
  _cancelPendingTrackingWatch() {
    if (this._pendingTrackingTimer !== null)
      this.clearTimer(this._pendingTrackingTimer);
    this._pendingTrackingTimer = null;
    const pending = this._pendingTrackingContext;
    if (pending?.signal && pending.abortHandler) {
      pending.signal.removeEventListener('abort', pending.abortHandler);
      pending.abortHandler = null;
    }
  }

  /** Publish a share-follow lifecycle update without allowing UI errors to own state. */
  _publishTrackingRestoreStatus(status) {
    try {
      this.onTrackingRestoreStatus?.(status);
    } catch {
      /* status UI is best effort */
    }
  }

  /**
   * Revoke a pending shared Follow wholesale.
   *
   * The watch and the LAYER's own deferred-restore latch are two halves of one
   * mechanism, so they must die together. Aborting only the restore controller
   * left the timer alive: the controller has already settled by the time the
   * watch exists, so the abort was a no-op and the orphaned timer went on to
   * announce "Shared … unavailable" for a subject whose latch had been
   * cancelled — a notice about work no longer being attempted.
   */
  _revokePendingTrackingWatch(reason) {
    this._trackingRestoreController?.abort(reason);
    this._trackingRestoreGeneration += 1;
    this._cancelPendingTrackingWatch();
    const pending = this._pendingTrackingContext;
    this._pendingTrackingContext = null;
    if (pending) {
      this.dataManager.cancelPendingLayerRestore?.(pending.selected.layerId, {
        origin: LAYER_RESTORE_ORIGINS.share,
        reason: String(reason || 'cancelled'),
      });
      this._publishTrackingRestoreStatus({
        ...pending.probe,
        ...pending.selected,
        status: 'cancelled',
        classification: 'cancelled',
        reason: String(reason || 'cancelled'),
        cleared: false,
      });
    }
  }

  /**
   * Hold a not-yet-arrived shared subject PENDING instead of declaring it gone.
   *
   * A recipient's first authoritative refresh routinely lands without a given
   * contact — the feed is polled, coverage is partial, and rendering trails the
   * snapshot by a poll. Reload-from-local already survives this: its restore
   * arms the layer's own deferred-restore latch, which re-attempts on every
   * later poll. The shared path used to decide on that single refresh, clear
   * the subject from durable state AND from the URL, then post a failure notice
   * seconds into startup — so the same link healed on reload but never on the
   * share.
   *
   * Arm the SAME latch, then watch it in the background: the caller is never
   * blocked (startup must not wait out a 90 s window before it may write the
   * URL again), and the terminal verdict is deferred until the source-specific
   * window has genuinely expired. The existing wordings are unchanged.
   */
  async _beginPendingTrackingRestore(selected, probe, signal = null) {
    const generation = this._trackingRestoreGeneration;
    const absentAtMs = this.now();
    // Arm the layer's deferred-restore latch under the passive share origin, so
    // it re-attempts each poll and never rewrites recipient preferences.
    let armed = false;
    let armError = null;
    try {
      armed =
        (await this.dataManager.setLayerParams?.(
          selected.layerId,
          { [selected.optionKey]: selected.targetId },
          { origin: LAYER_RESTORE_ORIGINS.share },
        )) === true;
    } catch (error) {
      armError = error;
    }
    if (
      this._destroyed ||
      generation !== this._trackingRestoreGeneration ||
      signal?.aborted
    ) {
      if (armed) {
        this.dataManager.cancelPendingLayerRestore?.(selected.layerId, {
          origin: LAYER_RESTORE_ORIGINS.share,
          reason: String(signal?.reason || 'superseded'),
        });
      }
      return {
        ...probe,
        ...selected,
        status: 'cancelled',
        classification: 'cancelled',
        reason: String(signal?.reason || 'superseded'),
        cleared: false,
      };
    }
    if (!armed) {
      const terminal = {
        ...probe,
        ...selected,
        status: 'source-unavailable',
        classification: 'source-unavailable',
        reason: String(
          armError?.message || armError || 'tracking restore latch rejected',
        ),
        cleared: this._passivelyClearTrackingSelection(selected),
      };
      this._publishTrackingRestoreStatus(terminal);
      return terminal;
    }
    const deadline = this.now() + selected.expiryWindowMs;
    const settle = (terminal) => {
      if (this._pendingTrackingContext?.generation !== generation) return;
      this._cancelPendingTrackingWatch();
      this._pendingTrackingContext = null;
      this._publishTrackingRestoreStatus(terminal);
    };
    const poll = () => {
      this._pendingTrackingTimer = null;
      if (this._destroyed || generation !== this._trackingRestoreGeneration)
        return;
      // The layer that owns the latch may have gone away since the last tick
      // (disable, teardown, replacement). There is nothing left attempting this
      // restore, so abandon it silently rather than announcing a verdict.
      if (this.dataManager.isEffectivelyEnabled?.(selected.layerId) === false) {
        this._revokePendingTrackingWatch('owner-layer-disabled');
        return;
      }
      if (this._trackingTargetLatched(selected)) {
        settle({
          ...probe,
          ...selected,
          status: 'found',
          classification: 'followed',
          cleared: false,
        });
        return;
      }
      if (this.now() >= deadline) {
        // The window really has elapsed — only now does the verdict apply.
        const classification =
          probe.status === 'missing'
            ? this._classifyMissingTrackingTarget(selected, absentAtMs)
            : 'source-unavailable';
        const cleared = this._passivelyClearTrackingSelection(selected);
        settle({ ...probe, ...selected, classification, cleared });
        return;
      }
      this._pendingTrackingTimer = this.setTimer(
        poll,
        PENDING_TRACKING_POLL_MS,
      );
      this._pendingTrackingTimer?.unref?.();
    };
    this._cancelPendingTrackingWatch();
    const pending = {
      ...probe,
      ...selected,
      status: 'pending',
      classification: 'pending',
      cleared: false,
    };
    const pendingContext = {
      generation,
      selected,
      probe,
      signal,
      abortHandler: null,
    };
    if (signal) {
      pendingContext.abortHandler = () => {
        if (this._pendingTrackingContext?.generation !== generation) return;
        this._revokePendingTrackingWatch(signal.reason || 'aborted');
      };
      signal.addEventListener('abort', pendingContext.abortHandler, {
        once: true,
      });
    }
    this._pendingTrackingContext = pendingContext;
    this._publishTrackingRestoreStatus(pending);
    this._pendingTrackingTimer = this.setTimer(poll, PENDING_TRACKING_POLL_MS);
    this._pendingTrackingTimer?.unref?.();
    return pending;
  }

  /**
   * Refresh and restore the one shareable tracked target after destination
   * camera and ordinary layer restoration have settled.
   */
  async restoreShareTrackingSelection({ signal = null } = {}) {
    const selected = this._selectedShareTrackingTarget();
    if (!selected || this._destroyed)
      return { status: 'skipped', reason: 'no-shared-target' };
    this._revokePendingTrackingWatch('superseded-by-newer-restore');
    const controller = new AbortController();
    const combinedSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    this._trackingRestoreController = controller;
    const generation = ++this._trackingRestoreGeneration;
    let result;
    try {
      result = await this.dataManager.resolveLayerTrackingTarget(
        selected.layerId,
        selected.targetId,
        { signal: combinedSignal, origin: LAYER_RESTORE_ORIGINS.share },
      );
    } catch (error) {
      result = combinedSignal.aborted
        ? {
            status: 'cancelled',
            reason: String(combinedSignal.reason || 'aborted'),
          }
        : {
            status: 'source-unavailable',
            reason: String(error?.message || error),
          };
    }
    if (
      generation !== this._trackingRestoreGeneration ||
      this._destroyed ||
      combinedSignal.aborted
    ) {
      if (this._trackingRestoreController === controller)
        this._trackingRestoreController = null;
      return {
        ...result,
        status: 'cancelled',
        reason: String(combinedSignal.reason || 'superseded'),
      };
    }
    if (this._trackingRestoreController === controller)
      this._trackingRestoreController = null;

    if (result.status === 'found') {
      const terminal = {
        ...result,
        ...selected,
        classification: 'followed',
        cleared: false,
      };
      this._publishTrackingRestoreStatus(terminal);
      return terminal;
    }
    if (['cancelled', 'superseded', 'destroyed'].includes(result.status))
      return result;

    // A subject that is simply not here YET is not a subject that is gone. Hold
    // it on the layer's own deferred-restore latch for its source-specific
    // window before any verdict is reached or shown. `unsupported` layers have
    // no latch to arm, so they still decide immediately.
    if (result.status === 'missing' || result.status === 'source-unavailable') {
      return this._beginPendingTrackingRestore(
        selected,
        result,
        combinedSignal,
      );
    }

    const classification =
      result.status === 'missing'
        ? this._classifyMissingTrackingTarget(selected)
        : 'source-unavailable';
    const cleared = this._passivelyClearTrackingSelection(selected);
    const terminal = { ...result, ...selected, classification, cleared };
    this._publishTrackingRestoreStatus(terminal);
    return terminal;
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const controller of this._restoreControllers.values())
      controller.abort('coordinator-destroyed');
    this._restoreControllers.clear();
    this._revokePendingTrackingWatch('coordinator-destroyed');
    this._trackingRestoreController = null;
    this._unsubscribe?.();
    this._unsubscribe = null;
    this._unsubscribeVisibilityRequests?.();
    this._unsubscribeVisibilityRequests = null;
    this.shareLinkManager?.setLayerStateProvider?.(null);
    this.onDurableStateChange = null;
    this.onTrackingRestoreStatus = null;
  }
}
