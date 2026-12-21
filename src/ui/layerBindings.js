import { onFollowChanged } from '../data/followed.js';
import { isExplicitLayerStateOrigin } from '../data/layerState.js';
import {
  CCTV_FOCUS_REQUEST_EVENT,
  routeCctvFocusRequest,
} from '../cctvFocusRequest.js';
import {
  WORLD_FOCUS_REQUEST_EVENT,
  flyToWorldTarget,
  registerFocusRequestListener,
  routeWorldFocusRequest,
} from '../worldFocus.js';
import { registerNavigationAuthorityListener } from '../navigationPolicy.js';
import { WEATHER_PANEL_LAYER_IDS, lastLoadedCounts } from './contextLists.js';
/** Own manager subscriptions and the camera-entry events that outlive controls. */
export class LayerBindings {
  constructor({
    viewer,
    services,
    readControls,
    operations,
    feedback,
    shareRestoration,
  }) {
    Object.assign(
      this,
      {
        viewer,
        services,
        readControls,
        _feedback: feedback,
        _shareRestoration: shareRestoration,
      },
      operations,
    );
    this._disposed = false;
    this._dataManager = null;
    this._directionsShellModule = null;
    this._shellModules = [];
    this._alertsShellModule = null;
    this._cctvRequestFocusHandler = null;
    this._removeCctvRequestFocusListener = null;
    this._worldRequestFocusHandler = null;
    this._removeWorldRequestFocusListener = null;
    this._removeNavigationAuthorityListener = null;
    this._navigationOwnerChangedRemover = null;
    this._awarenessSelectedHandler = null;
    this._awarenessClearedHandler = null;
  }
  get hud() {
    return this.readControls().hud;
  }
  get _contextControls() {
    return this.readControls()._contextControls;
  }
  get _spaceMissionsControls() {
    return this.readControls()._spaceMissionsControls;
  }
  get _cctvControls() {
    return this.readControls()._cctvControls;
  }
  get _radioControls() {
    return this.readControls()._radioControls;
  }
  get _streetLevelControls() {
    return this.readControls()._streetLevelControls;
  }
  observeCamera() {
    this._cctvRequestFocusHandler = (event) =>
      routeCctvFocusRequest(
        event,
        (activate, focus) => this._runExplicitCctvFocus(activate, focus),
        (cameraId, durationSec) =>
          this.services.cctvLayer.focusCamera(cameraId, durationSec),
      );
    this._removeCctvRequestFocusListener = registerFocusRequestListener(
      window,
      CCTV_FOCUS_REQUEST_EVENT,
      this._cctvRequestFocusHandler,
    );
    this._worldRequestFocusHandler = (event) =>
      routeWorldFocusRequest(
        event,
        (detail, fly) => this._runExplicitWorldFocus(detail, fly),
        (detail) => flyToWorldTarget(this.viewer, detail),
      );
    this._removeWorldRequestFocusListener = registerFocusRequestListener(
      window,
      WORLD_FOCUS_REQUEST_EVENT,
      this._worldRequestFocusHandler,
    );
    this._navigationOwnerChangedRemover = onFollowChanged(
      this.viewer,
      (followed) => {
        if (followed && !this._disposed)
          this._stampNavigation({ cancelPendingSelection: false });
      },
    );
    // Vessel/installation focus flies without ever assigning a tracked entity,
    // so it cannot reach the listener above. It announces instead.
    this._removeNavigationAuthorityListener =
      registerNavigationAuthorityListener(window, (event) => {
        if (this._disposed) return;
        this._stampNavigation({
          cancelPendingSelection:
            event?.detail?.cancelPendingSelection !== false,
        });
      });
  }
  _connectDirectionsCamera() {
    if (!this._dataManager) {
      // Detaching: the layer outlives this shell, so it must not keep calling
      // a facade whose viewer is going away.
      this._directionsShellModule?.attachShellServices?.(null);
      this._directionsShellModule = null;
      return;
    }
    const directions = this._dataManager.layers?.get('directions')?.module;
    if (this._directionsShellModule !== directions) {
      this._directionsShellModule?.attachShellServices?.(null);
      this._directionsShellModule = null;
    }
    if (typeof directions?.attachShellServices !== 'function') return;
    this._directionsShellModule = directions;
    directions.attachShellServices({
      runNavigation: (navigate) =>
        this.runImmediateNavigation('route', navigate),
      floorFn: (lat, lon) => this.services.cachedGroundFloor(lat, lon),
      warmFn: (cells) => this.services.warmGroundFloor(cells),
    });
  }

  _connectAlerts() {
    const alerts = this._dataManager?.layers?.get('alerts')?.module ?? null;
    if (this._alertsShellModule !== alerts)
      this._alertsShellModule?.attachShellServices?.(null);
    this._alertsShellModule = null;
    if (typeof alerts?.attachShellServices !== 'function') return;
    this._alertsShellModule = alerts;
    alerts.attachShellServices({
      showToast: (message) => this._showToast(message),
    });
  }

  _connectWeatherCamera() {
    for (const layer of this._shellModules) layer.attachShellServices?.(null);
    this._shellModules = [];
    // Air Quality attaches last, as it did before the shared id list, so the
    // imagery host sees the same redraw order when layers are already on.
    for (const id of [
      ...WEATHER_PANEL_LAYER_IDS.filter((id) => id !== 'air-quality'),
      'air-quality',
    ]) {
      const layer = this._dataManager?.layers?.get(id)?.module;
      if (typeof layer?.attachShellServices !== 'function') continue;
      let noun = 'weather';
      if (id === 'weather-cyclones') noun = 'cyclone';
      if (id === 'air-quality') noun = 'air quality';
      layer.attachShellServices({
        runNavigation: (navigate) =>
          this.runImmediateNavigation(noun, navigate),
        imageryHost: this.services.imageryHost,
      });
      this._shellModules.push(layer);
    }
    // Active Fires drapes its far-zoom heatmap on the same imagery host.
    const fires = this._dataManager?.layers?.get('local-firms')?.module;
    if (typeof fires?.attachShellServices === 'function') {
      fires.attachShellServices({ imageryHost: this.services.imageryHost });
      this._shellModules.push(fires);
    }
    // News, bike share, rail, transit and mapped ALPR fly to a chosen item
    // through the same release.
    for (const [id, noun] of [
      ['news', 'news'],
      ['bikeshare', 'bike share'],
      ['rail', 'rail'],
      ['transit', 'transit'],
      ['alpr-cameras', 'camera'],
    ]) {
      const layer = this._dataManager?.layers?.get(id)?.module;
      if (typeof layer?.attachShellServices !== 'function') continue;
      layer.attachShellServices({
        runNavigation: (navigate) =>
          this.runImmediateNavigation(noun, navigate),
      });
      this._shellModules.push(layer);
    }
  }

  _persistAwarenessSelection(event, cleared = false) {
    if (!this._dataManager) return;
    const origin = String(event?.detail?.origin || 'programmatic');
    if (!isExplicitLayerStateOrigin(origin)) return;
    const layerId = String(event?.detail?.layerId || '');
    const config = {
      flights: {
        key: 'selectedFlightsTrackingId',
        normalize: (value) =>
          String(value ?? '')
            .trim()
            .toLowerCase() || null,
      },
      military: {
        key: 'selectedMilitaryTrackingId',
        normalize: (value) =>
          String(value ?? '')
            .trim()
            .toLowerCase() || null,
      },
      satellites: {
        key: 'selectedSatTrackingId',
        normalize: (value) => {
          const candidate = Number(value);
          return Number.isFinite(candidate) && candidate > 0
            ? Math.trunc(candidate)
            : null;
        },
      },
    }[layerId];
    if (!config) return;
    const selectedValue = cleared ? null : config.normalize(event?.detail?.id);
    if (cleared || selectedValue === null) {
      this._dataManager.adoptLayerParams?.(
        layerId,
        {
          [config.key]: selectedValue,
        },
        { origin },
      );
      return;
    }
    // A direct selection promotes a Context-owned tracker dependency into
    // durable visibility before its selected ID is normalized. Context exit
    // also keeps this adopted layer instead of tearing down the user's track.
    const visibilityAdopted = this._dataManager.adoptLayerVisibility?.(
      layerId,
      true,
      { origin, adoptedFromSelection: true },
    );
    if (visibilityAdopted === false) return;
    // Clear the prior family before publishing the replacement. Otherwise the
    // coordinator briefly sees two IDs and correctly treats them as an
    // ambiguous incoming state, which would discard the new durable target.
    for (const [otherLayerId, otherKey] of [
      ['flights', 'selectedFlightsTrackingId'],
      ['military', 'selectedMilitaryTrackingId'],
      ['satellites', 'selectedSatTrackingId'],
    ]) {
      if (otherLayerId === layerId) continue;
      this._dataManager.setLayerParams(
        otherLayerId,
        { [otherKey]: null },
        { origin },
      );
    }
    this._dataManager.adoptLayerParams?.(
      layerId,
      {
        [config.key]: selectedValue,
      },
      { origin },
    );
  }

  attachDataManager(dataManager) {
    if (this._disposed) return;
    this._dataManager = dataManager || null;
    this._syncContextDataManager?.();
    this.hud.attachDataManager(this._dataManager);
    this._updateTrafficSyncChip();
    if (this._dataManagerUnsubscribe) {
      this._dataManagerUnsubscribe();
      this._dataManagerUnsubscribe = null;
    }
    if (this._dataManagerActivityUnsubscribe) {
      this._dataManagerActivityUnsubscribe();
      this._dataManagerActivityUnsubscribe = null;
    }
    this._contextControls.connect(this._dataManager);
    this._spaceMissionsControls?.connect(this._dataManager);
    this.services?.registerDetectionLayers?.(
      this._dataManager?.layers ?? new Map(),
    );
    if (typeof this._dataManager?.subscribe === 'function') {
      this._dataManagerUnsubscribe = this._dataManager.subscribe((change) => {
        if (
          this._dataManager?.layers &&
          (change?.type === 'registered' || change?.type === 'unregistered')
        ) {
          this.services?.registerDetectionLayers?.(this._dataManager.layers);
        }
        this.services?.markDetectionSourcesChanged?.(
          change?.layerId || 'layer-change',
        );
        this._feedback._loadingFeedbackEvent = change;
        this._updateGlobalLoadingFeedback(performance.now());
      });
    }
    if (typeof this._dataManager?.subscribeActivity === 'function') {
      this._dataManagerActivityUnsubscribe =
        this._dataManager.subscribeActivity((event) => {
          if (event?.type !== 'registrations') return;
          if (this._dataManager?.layers) {
            this.services?.registerDetectionLayers?.(this._dataManager.layers);
          }
          this.services?.markDetectionSourcesChanged?.(
            event?.layerId || 'registrations',
          );
          // A layer no longer registered (a removed library entry) loses its
          // count; one added again may keep one.
          const id = event?.layerId;
          if (id && !this._dataManager?.layers?.has(id))
            lastLoadedCounts.drop(id);
          else if (id && this._dataManager?.isLibraryLayer?.(id))
            lastLoadedCounts.undrop(id);
        });
    }
    this._updateGlobalLoadingFeedback(performance.now());
    this._syncContextModeButtons();
    this._cctvControls.connect();
    this._radioControls.connect();
    // Its switch-on requests come from the manager, which arrives after it.
    this._streetLevelControls?.connect();
    this._connectDirectionsCamera();
    this._connectWeatherCamera();
    this._connectAlerts();
    if (!this._awarenessSelectedHandler) {
      this._awarenessSelectedHandler = (event) =>
        this._persistAwarenessSelection(event, false);
      this._awarenessClearedHandler = (event) =>
        this._persistAwarenessSelection(event, true);
      window.addEventListener(
        'gev:awareness-subject-selected',
        this._awarenessSelectedHandler,
      );
      window.addEventListener(
        'gev:awareness-subject-cleared',
        this._awarenessClearedHandler,
      );
    }
    this._shareRestoration.connect(this._dataManager);
  }
  stop() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._awarenessSelectedHandler) {
      window.removeEventListener(
        'gev:awareness-subject-selected',
        this._awarenessSelectedHandler,
      );
      this._awarenessSelectedHandler = null;
    }
    if (this._awarenessClearedHandler) {
      window.removeEventListener(
        'gev:awareness-subject-cleared',
        this._awarenessClearedHandler,
      );
      this._awarenessClearedHandler = null;
    }

    this._removeCctvRequestFocusListener?.();
    this._removeCctvRequestFocusListener = null;
    this._cctvRequestFocusHandler = null;
    this._removeWorldRequestFocusListener?.();
    this._removeWorldRequestFocusListener = null;
    this._worldRequestFocusHandler = null;
    this._navigationOwnerChangedRemover?.();
    this._navigationOwnerChangedRemover = null;
    this._removeNavigationAuthorityListener?.();
    this._removeNavigationAuthorityListener = null;
  }
  disconnect() {
    this._dataManagerUnsubscribe?.();
    this._dataManagerUnsubscribe = null;
    this._dataManagerActivityUnsubscribe?.();
    this._dataManagerActivityUnsubscribe = null;
    this.services?.registerDetectionLayers?.(new Map());
    this._directionsShellModule?.attachShellServices?.(null);
    this._directionsShellModule = null;
    this._dataManager = null;
    this._spaceMissionsControls?.connect(null);
    this._connectWeatherCamera();
    this._connectAlerts();
  }
}
