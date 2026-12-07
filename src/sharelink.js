import { toDegrees, toRadians } from './geo/index.js';
import { findCamera } from './render/rendererOf.js';
import { BLOOM_INTENSITY_DEFAULT, BLOOM_SCALE_VERSION } from './bloom.js';
import {
  migrateDetectionState,
  normalizeAllocationStrategy,
} from './data/detectionPolicy.js';
import {
  KEYHOLE_LABEL_FEATHER_RATIO,
  KEYHOLE_OUTSIDE_OPACITY_DEFAULT,
} from './celestialRing.js';
import {
  SCOPE_FEATHER_RATIO_DEFAULT,
  clampScopeTerminusPct,
} from './scopeMask.js';
import { getSpotlightState } from './data/spotlight.js';
import { ShareWireError } from './share/wire.js';
import { worldClock as pageWorldClock } from './time/worldClock.js';
import { clampScopeFeatherPct } from './scopeMaskPolicy.js';
import {
  LAYER_RESTORE_ORIGINS,
  decodeLayerStateParams,
  encodeLayerStateParams,
  normalizeLayerState,
} from './data/layerState.js';
import { STYLE_URL_NAMES } from './view/index.js';
import {
  SHARE_VIEW_PANELS,
  SHARE_VIEW_STYLE_PARAMS,
  decodeShareView,
  encodeShareView,
  normalizeLibraryTokens,
} from './share/viewCodec.js';
import {
  fromLegacyShareState,
  toLegacyShareState,
} from './share/legacyShareState.js';
import {
  appRootUrl,
  parseSharePath,
  shareLinkUrl,
} from './share/shareLinkPath.js';

/**
 * Share Links — URL Hash State Management
 *
 * The address bar follows the live view in the long hash form:
 * #lat=37.77&lon=-122.42&alt=800&heading=0&pitch=-35&style=nvg&bloom=1&bi=84&bv=2&sharpen=0&si=65&hud=tactical&hv=1&dm=BALANCED&dd=50&da=elastic&kf=16&ko=0&cr=0&map=photoreal
 *
 * A shared link is the short form, `<app>/share/<code>`, with the code from
 * src/share/viewCodec.js (docs/SHARE-LINK-FORMAT.md). Both forms open here.
 */

const DEBOUNCE_MS = 500;
const LEGACY_BLOOM_FALLBACK = 50;

const SHARE_UI_STATE_PARAM = 'ui';
const SHARE_STYLE_PARAMS_PARAM = 'sp';
const SHARE_CREATED_AT_PARAM = 'at';

/**
 * `history.state` marker the live writer stamps on this page's own entry.
 * The entry survives a reload, so a parse can tell the app's own address from a
 * share link that carries the same long form — including links made before the
 * `at` stamp existed, which have to keep suppressing first launch.
 */
const LIVE_VIEW_STATE_KEY = 'gevLiveView';

/** This page's history entry, marked as a view the app wrote itself. */
function liveViewEntry(state) {
  return {
    ...(state && typeof state === 'object' ? state : {}),
    [LIVE_VIEW_STATE_KEY]: true,
  };
}

/** Whether the current history entry is one this app wrote. */
function isLiveViewEntry(state = globalThis.history?.state) {
  return Boolean(
    state && typeof state === 'object' && state[LIVE_VIEW_STATE_KEY] === true,
  );
}

// The panel and visual-preset parameter tables are the share format's own
// (src/share/viewCodec.js); the long form spells their entries by token.
const SHARE_PANEL_STATE_BY_TOKEN = Object.freeze(
  new Map(SHARE_VIEW_PANELS.map((entry) => [entry.token, entry])),
);

const URL_TO_STYLE = Object.fromEntries(
  Object.entries(STYLE_URL_NAMES).map(([k, v]) => [v, k]),
);

export class ShareLinkManager {
  constructor(
    viewer,
    {
      onRestore,
      onExplicitHeading,
      isNavigationCurrent,
      cancelOwnedNavigation,
      initialShareCode = null,
      camera = findCamera(viewer),
      worldClock = pageWorldClock,
    } = {},
  ) {
    if (!camera) throw new Error('ShareLinkManager needs a camera port');
    this.viewer = viewer;
    this._camera = camera;
    this._worldClock = worldClock;
    // A host may hand over the share code to open instead of the address.
    this._initialShareCode =
      typeof initialShareCode === 'string' ? initialShareCode : null;
    // Why the share code this page opened with was refused, if it was.
    this.rejectedShareCode = null;
    this._followSubjectProvider = null;
    this._onRestore = onRestore; // callback: ({ style, bloom, sharpen }) => void
    this._onExplicitHeading =
      typeof onExplicitHeading === 'function' ? onExplicitHeading : null;
    this._debounceTimer = null;
    this._currentStyle = 'normal';
    this._bloomEnabled = false;
    this._sharpenEnabled = false;
    this._bloomIntensity = BLOOM_INTENSITY_DEFAULT;
    this._bloomVersion = BLOOM_SCALE_VERSION;
    this._sharpenIntensity = 49;
    this._hudVariant = 'tactical';
    // Sonar on beside a layout whose code cannot say so (Minimal); `hs`.
    this._hudSonar = false;
    this._hudVisible = false;
    this._detectionMode = 'OFF';
    this._detectionDensity = 50;
    this._detectionAllocation = 'ELASTIC';
    // The link this session makes starts from what it draws.
    this._detectionFadePct = Math.round(KEYHOLE_LABEL_FEATHER_RATIO * 100);
    this._detectionOutsideOpacityPct = Math.round(
      KEYHOLE_OUTSIDE_OPACITY_DEFAULT * 100,
    );
    this._celestialRingEnabled = false;
    this._scopeEnabled = true;
    this._scopeFeatherPct = Math.round(SCOPE_FEATHER_RATIO_DEFAULT * 100);
    // How strongly the scope mask shows, 0..100; 100 (the full mask) is the
    // default and leaves `sco` out of the link.
    this._scopeOpacityPct = 100;
    // null = the altitude-adaptive terminus (the default). A number pins the
    // outside-fill opacity as a percent, 94..100. (`sce`)
    this._scopeTerminusPct = null;
    this._mapStack = 'photoreal';
    this._layerStateProvider = null;
    this._libraryParamsEncoder = null;
    this._libraryShareListener = null;
    // The opening share's Data Library tokens: null when the page opened
    // without a share, [] for a share that switches no library entry on.
    this._initialLibraryTokens = null;
    this._panelStateProvider = null;
    this._styleParamStateProvider = null;
    this._initialRestorePending = false;
    // Who holds the hash writes (holdWrites).
    this._writeHolds = new Set();
    // Each incoming share (start-up or a later hash navigation) gets a token;
    // only the newest one may release URL-write suppression.
    this._restoreToken = 0;
    // The hash this page last read or wrote. A location change back to it is
    // the app's own state, never an incoming share.
    this._knownHash = null;
    this._unwatchNavigation = null;
    this._restoreAuthority = {
      visual: 0,
      map: 0,
      panels: new Map(),
    };
    this._destroyed = false;
    this._restoreGeneration = 0;
    this._activeCameraFlight = null;
    this._isNavigationCurrent =
      typeof isNavigationCurrent === 'function'
        ? isNavigationCurrent
        : () => true;
    this._cancelOwnedNavigation =
      typeof cancelOwnedNavigation === 'function'
        ? cancelOwnedNavigation
        : null;

    // The hash follows the camera as it moves, and catches up with where
    // it comes to rest.
    const schedule = () => this._scheduleUpdate();
    this._cameraOffs = [
      camera.on('changed', schedule),
      camera.on('moveEnd', schedule),
    ];
  }

  /**
   * Parse the share this page opened with: the host's `initialShareCode`, a
   * `/share/<code>` address, or a long-form hash. Returns the parsed state, or
   * null for none. A share code that cannot be opened is recorded in
   * `rejectedShareCode` and restores nothing.
   */
  parseInitialHash() {
    const hash = window.location.hash.slice(1);
    this._knownHash = hash;
    const code =
      this._initialShareCode ??
      parseSharePath(window.location.pathname)?.code ??
      null;
    this._initialShareCode = null;
    const state =
      code === null ? this._parseShareHash(hash) : this._parseShareCode(code);
    if (!state) return null;
    // Whether this address was authored elsewhere. A share code is a link by
    // construction, and `buildLink()` stamps `at` into every long-form link it
    // hands out. This app's own live address writer deletes `at` (`_updateHash`),
    // so a reload of our own URL is not read as an authored view — which would
    // stand Smart Layers down and hide first launch.
    // Absent an author mark, the entry itself decides: a link in a fresh entry
    // is authored, and a reload keeps the entry the live writer stamped.
    state.authoredShare =
      code !== null || state.sharedAtMs !== null || !isLiveViewEntry();
    // A share decides which library entries are on, as it does for core
    // layers: one without `lib` switches none on.
    this._initialLibraryTokens = state.library ?? [];
    this._beginIncomingRestore(state);
    return state;
  }

  /**
   * The Data Library tokens of the share this page opened with, or null when
   * it opened without one. Read by the library once it knows its entries.
   * @returns {string[]|null}
   */
  get initialLibraryTokens() {
    return this._initialLibraryTokens ? [...this._initialLibraryTokens] : null;
  }

  /**
   * Install the Data Library's listener for shares opened in this tab after
   * start-up. It receives the share's tokens ([] when it switches none on).
   * @param {((tokens: string[]) => void) | null} listener
   */
  setLibraryShareListener(listener) {
    this._libraryShareListener =
      typeof listener === 'function' ? listener : null;
  }

  /**
   * The restore state for a share code, in the long form's parsed shape plus
   * `shareView` (what the view follows, with its offset and last-known fix)
   * and `worldTime` (null when the link was made live), or null when the
   * code is refused.
   */
  _parseShareCode(code) {
    const result = decodeShareView(code);
    if (!result.ok) {
      this.rejectedShareCode = result.reason;
      return null;
    }
    const state = toLegacyShareState(result.state);
    state.shareView = result.state.view;
    if (result.state.spotlight) {
      state.spotlight = result.state.spotlight;
      // A filter without a separate layer selection implies its own layers.
      // An explicitly encoded layer selection retains its exact meaning.
      if (!result.state.layerState)
        state.layerState = normalizeLayerState({
          ...state.layerState,
          enabledLayerIds: [
            ...(state.layerState?.enabledLayerIds || []),
            ...state.spotlight.layers,
          ],
        });
    }
    state.worldTime = result.state.worldTime;
    return state;
  }

  /** Parse one hash without side effects. Returns null unless it is a share. */
  _parseShareHash(hash) {
    if (!hash) return null;

    const params = new URLSearchParams(hash);
    const lat = parseFloat(params.get('lat'));
    const lon = parseFloat(params.get('lon'));

    // Coordinates drive Cartesian conversion, so reject non-finite URL values
    // before marking a share restoration as pending. `parseFloat('Infinity')`
    // is not NaN and would otherwise reach Cesium asynchronously at startup.
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const parseOr = (value, fallback) => {
      const num = parseFloat(value);
      return Number.isFinite(num) ? num : fallback;
    };

    const restoredDetection = migrateDetectionState(
      params.get('dm') || 'OFF',
      parseOr(params.get('dd'), 50),
      50,
    );
    const style = Object.hasOwn(URL_TO_STYLE, params.get('style'))
      ? URL_TO_STYLE[params.get('style')]
      : 'normal';
    const decodedLayerState = decodeLayerStateParams(params);
    const state = {
      lat,
      lon,
      alt: parseOr(params.get('alt'), 800),
      heading: parseOr(params.get('heading'), 0),
      pitch: parseOr(params.get('pitch'), -35),
      roll: parseOr(params.get('roll'), 0),
      style,
      styleParams: decodeStyleParamState(params, style),
      bloom: params.get('bloom') === '1',
      sharpen: params.get('sharpen') === '1',
      bloomIntensity: parseOr(params.get('bi'), LEGACY_BLOOM_FALLBACK),
      bloomVersion: parseOr(params.get('bv'), 1),
      sharpenIntensity: parseOr(params.get('si'), 49),
      hudVariant: params.get('hud') || 'tactical',
      // Absent in links made before it, which restore Sonar from `hud=cyber`
      // alone.
      hudSonar: params.get('hs') === '1',
      hudVisible: params.get('hv') === '1',
      detectionMode: restoredDetection.enabled
        ? restoredDetection.profile
        : 'OFF',
      detectionDensity: restoredDetection.densityPct,
      detectionAllocation: normalizeAllocationStrategy(params.get('da')),
      detectionFadePct: Math.max(
        0,
        Math.min(40, Math.round(parseOr(params.get('kf'), 16))),
      ),
      // Links predating `ko` were authored when 5 was the default. Later links write `ko`
      // explicitly. The first-run default lives in celestialRing.js.
      detectionOutsideOpacityPct: Math.max(
        0,
        Math.min(100, Math.round(parseOr(params.get('ko'), 5))),
      ),
      celestialRing: params.has('cr') ? params.get('cr') === '1' : false,
      scopeEnabled: params.has('sc') ? params.get('sc') === '1' : true,
      // Links predating `scf` were authored when 35 was the default. Restore that view.
      // Later links write `scf` explicitly. The first-run default lives in scopeMask.js.
      scopeFeatherPct: clampScopeFeatherPct(parseOr(params.get('scf'), 35)),
      scopeOpacityPct: Math.max(
        0,
        Math.min(100, Math.round(parseOr(params.get('sco'), 100))),
      ),
      // Absent (or non-numeric) `sce` = adaptive (null), the default behavior;
      // a value pins the terminus opacity percent, clamped into the SUPPORTED
      // 94..100 band. `sce=0` used to survive as a sub-94 terminus — a hole in
      // the mask — and then got written straight back out on the next update.
      scopeTerminusPct: params.has('sce')
        ? clampScopeTerminusPct(params.get('sce'))
        : null,
      mapStack: params.get('map') || 'photoreal',
      layerState: decodedLayerState,
      layerStateInvalid:
        params.get('v') === '2' &&
        params.has('l') &&
        decodedLayerState === null,
      panelState: decodePanelStateParams(params),
      library: normalizeLibraryTokens(params.get('lib')),
      sharedAtMs: decodeShareCreatedAtMs(params),
    };
    return state;
  }

  /** Reserve restore lanes and hold URL writes for one incoming share. */
  _beginIncomingRestore(state) {
    state.restoreAuthority = {
      visual: this._restoreAuthority.visual,
      map: this._restoreAuthority.map,
      panels: new Map(this._restoreAuthority.panels),
    };
    state.restoreToken = ++this._restoreToken;
    // Hold URL writes until the complete incoming state has been restored. A
    // debounced write of the previous view must not land over the new link.
    this._initialRestorePending = true;
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
  }

  /**
   * Restore a share link opened in this tab after start-up: a pasted address,
   * a followed link, or Back/Forward. The app's own replaceState writes never
   * fire these events, and a hash equal to the last one read or written is
   * ignored anyway, so only a genuinely different incoming share restores.
   */
  watchNavigation(onNavigate) {
    this._unwatchNavigation?.();
    if (this._destroyed || typeof onNavigate !== 'function') return;
    const target = globalThis.window;
    if (typeof target?.addEventListener !== 'function') return;
    const handler = () => this._handleLocationChange(onNavigate);
    this._onNavigate = onNavigate;
    target.addEventListener('hashchange', handler);
    target.addEventListener('popstate', handler);
    this._unwatchNavigation = () => {
      target.removeEventListener('hashchange', handler);
      target.removeEventListener('popstate', handler);
      this._unwatchNavigation = null;
      this._onNavigate = null;
    };
  }

  /**
   * Restore a share hash now, even when it is the one the address already
   * shows: an owner that changed the view under it (Stories, after a GEV
   * scene, or tab view history) hands the person's view back this way.
   * Navigation must be watched.
   * @param {string} hash Without the leading `#`.
   * @param {{ layerOrigin?: string, dormantShare?: boolean }} [options] Optional
   *   layer-restore origin override (e.g. `'local-restore'` for tab view
   *   history so start layers keep Smart Layers ownership across reloads) and
   *   whether Smart Layers should enter dormant mode on settle.
   * @returns {boolean} Whether a restore began: false when the hash is not a
   *   share state, which a later hashchange may then try again.
   */
  restore(hash, { layerOrigin, dormantShare } = {}) {
    if (this._destroyed || !this._onNavigate || typeof hash !== 'string')
      return false;
    const url = new URL(window.location.href);
    url.hash = hash;
    history.replaceState(history.state, '', url.href);
    this._knownHash = null;
    if (
      this._handleLocationChange(this._onNavigate, {
        layerOrigin,
        dormantShare,
      })
    )
      return true;
    this._knownHash = null;
    return false;
  }

  /** @returns {boolean} Whether a restore began. */
  _handleLocationChange(onNavigate, { layerOrigin, dormantShare } = {}) {
    if (this._destroyed) return false;
    const hash = window.location.hash.slice(1);
    // Back/Forward fires both popstate and hashchange for one entry.
    if (hash === this._knownHash) return false;
    this._knownHash = hash;
    const state = this._parseShareHash(hash);
    if (!state) return false;
    // Reaching here means the address changed to one this app did not write
    // (`_knownHash` filters our own writes), so it is authored even when the
    // link carries no `at` stamp — except a tab-history replay, which restores
    // this tab's own view and is classified by its layer origin.
    state.authoredShare = layerOrigin !== LAYER_RESTORE_ORIGINS.local;
    if (layerOrigin) state.layerOrigin = layerOrigin;
    if (typeof dormantShare === 'boolean') state.dormantShare = dormantShare;
    this._beginIncomingRestore(state);
    onNavigate(state);
    try {
      this._libraryShareListener?.(state.library ?? []);
    } catch (error) {
      console.warn('[ShareLink] library restore failed:', error);
    }
    return true;
  }

  /**
   * Apply a parsed state to the viewer + style manager.
   */
  async applyState(state, { applyCamera = true, navigationToken = null } = {}) {
    if (this._destroyed || !state)
      return { succeeded: false, reason: 'unavailable' };
    const view = {
      destination: { lon: state.lon, lat: state.lat, height: state.alt },
      orientation: {
        heading: toRadians(state.heading),
        pitch: toRadians(state.pitch),
        roll: toRadians(state.roll),
      },
    };
    let cameraPromise = Promise.resolve({
      status: applyCamera ? 'superseded' : 'skipped',
    });
    if (applyCamera && this._isNavigationCurrent(navigationToken)) {
      this._onExplicitHeading?.(state.heading);
      const restoreGeneration = ++this._restoreGeneration;
      let settleCamera;
      cameraPromise = new Promise((resolve) => {
        settleCamera = resolve;
      });
      const releaseOwnedFlight = (status = 'cancelled') => {
        if (this._activeCameraFlight?.restoreGeneration === restoreGeneration) {
          this._activeCameraFlight = null;
        }
        settleCamera({ status });
      };
      this._activeCameraFlight = {
        restoreGeneration,
        navigationToken,
        settle: releaseOwnedFlight,
      };
      // Re-apply the final pose only while this share restoration still owns
      // navigation. A later user or voice command wins over delayed restore.
      this._camera.flyTo(view.destination, {
        orientation: view.orientation,
        durationS: 3.0,
        easing: 'cubicInOut',
        onComplete: () => {
          if (
            this._destroyed ||
            restoreGeneration !== this._restoreGeneration ||
            !this._isNavigationCurrent(navigationToken)
          ) {
            releaseOwnedFlight('superseded');
            return;
          }
          this._camera.setView(view);
          releaseOwnedFlight('applied');
        },
        onCancel: () => releaseOwnedFlight('cancelled'),
      });
    }

    // Notify the style manager via callback
    const reserved = state.restoreAuthority || null;
    const visualCurrent =
      !reserved || reserved.visual === this._restoreAuthority.visual;
    const mapCurrent = !reserved || reserved.map === this._restoreAuthority.map;
    let panelState = state.panelState;
    if (reserved && panelState?.specs) {
      panelState = {
        specs: panelState.specs.filter(
          (spec) =>
            (reserved.panels?.get(spec.id) || 0) ===
            (this._restoreAuthority.panels.get(spec.id) || 0),
        ),
      };
      if (panelState.specs.length === 0) panelState = null;
    }
    let restoreStatus = 'skipped';
    if (this._onRestore) {
      await this._onRestore({
        style: visualCurrent ? state.style : undefined,
        bloom: visualCurrent ? state.bloom : undefined,
        sharpen: visualCurrent ? state.sharpen : undefined,
        bloomIntensity: visualCurrent ? state.bloomIntensity : undefined,
        bloomVersion: visualCurrent ? state.bloomVersion : undefined,
        sharpenIntensity: visualCurrent ? state.sharpenIntensity : undefined,
        hudVariant: visualCurrent ? state.hudVariant : undefined,
        hudSonar: visualCurrent ? state.hudSonar : undefined,
        hudVisible: visualCurrent ? state.hudVisible : undefined,
        detectionMode: visualCurrent ? state.detectionMode : undefined,
        detectionDensity: visualCurrent ? state.detectionDensity : undefined,
        detectionAllocation: visualCurrent
          ? state.detectionAllocation
          : undefined,
        detectionFadePct: visualCurrent ? state.detectionFadePct : undefined,
        detectionOutsideOpacityPct: visualCurrent
          ? state.detectionOutsideOpacityPct
          : undefined,
        celestialRing: visualCurrent ? state.celestialRing : undefined,
        scopeEnabled: visualCurrent ? state.scopeEnabled : undefined,
        scopeFeatherPct: visualCurrent ? state.scopeFeatherPct : undefined,
        scopeOpacityPct: visualCurrent ? state.scopeOpacityPct : undefined,
        scopeTerminusPct: visualCurrent ? state.scopeTerminusPct : undefined,
        mapStack: mapCurrent ? state.mapStack : undefined,
        panelState,
        styleParams: visualCurrent ? state.styleParams : undefined,
      });
      restoreStatus = 'applied';
    }
    const camera = await cameraPromise;
    return {
      succeeded: !this._destroyed,
      camera: camera.status,
      visual: visualCurrent ? restoreStatus : 'superseded',
      map: mapCurrent ? restoreStatus : 'superseded',
      panels: panelState
        ? restoreStatus
        : state.panelState
          ? 'superseded'
          : 'skipped',
    };
  }

  /**
   * Release hash suppression only after every restore owner settles. A token
   * from a superseded share restore leaves the newer one holding the URL.
   */
  completeInitialRestore(restoreToken = this._restoreToken) {
    if (!this._initialRestorePending) return;
    if (restoreToken !== this._restoreToken) return;
    this._initialRestorePending = false;
    this._scheduleUpdate();
  }

  /** Mark a newer explicit action as owner of one delayed restore lane. */
  claimRestoreLane(lane, panelId = null) {
    if (!this._initialRestorePending) return;
    if (lane === 'panel' && panelId) {
      this._restoreAuthority.panels.set(
        panelId,
        (this._restoreAuthority.panels.get(panelId) || 0) + 1,
      );
    } else if (lane === 'visual' || lane === 'map') {
      this._restoreAuthority[lane] += 1;
    }
  }

  /** Install the finalized durable layer-state source used by URL generation. */
  setLayerStateProvider(provider) {
    this._layerStateProvider = typeof provider === 'function' ? provider : null;
  }

  /**
   * Install the Data Library's `lib=` writer. Library selections travel in
   * their own field and never touch the core layer-token ledger.
   * @param {((params: URLSearchParams) => void) | null} encoder
   */
  setLibraryParamsEncoder(encoder) {
    this._libraryParamsEncoder = typeof encoder === 'function' ? encoder : null;
  }

  /** Called when the Data Library selection changes. */
  onLibraryStateChange() {
    this._scheduleUpdate();
  }

  /**
   * Install the source of the entity the camera follows, used for share links:
   * `({ nowMs }) => ({ kind, id, offset, lastKnown, followed? }) | null`, in the share
   * format's terms (src/share/follow.js), with the fix as of `nowMs`.
   */
  setFollowSubjectProvider(provider) {
    this._followSubjectProvider =
      typeof provider === 'function' ? provider : null;
  }

  /** Install the finalized panel-state source used by URL generation. */
  setPanelStateProvider(provider) {
    this._panelStateProvider = typeof provider === 'function' ? provider : null;
  }

  /** Install the active visual preset parameter source used by URL generation. */
  setStyleParamStateProvider(provider) {
    this._styleParamStateProvider =
      typeof provider === 'function' ? provider : null;
  }

  /** Called only when the durable layer preference model changes. */
  onLayerStateChange() {
    this._scheduleUpdate();
  }

  /** Called when the panel-state provider changes. */
  onPanelStateChange(panelId = null) {
    if (panelId) this.claimRestoreLane('panel', panelId);
    this._scheduleUpdate();
  }

  _encodePanelStateParam(params, panelState) {
    if (
      !panelState ||
      !Array.isArray(panelState.specs) ||
      panelState.specs.length === 0
    ) {
      params.delete(SHARE_UI_STATE_PARAM);
      return;
    }
    const assignments = [];
    for (const spec of SHARE_VIEW_PANELS) {
      const state = panelState.specs.find((entry) => entry.id === spec.id);
      if (!state || typeof state.collapsed !== 'boolean') continue;
      assignments.push(`${spec.token}.c.${state.collapsed ? '1' : '0'}`);
      if (spec.pinnable && typeof state.pinned === 'boolean') {
        assignments.push(`${spec.token}.p.${state.pinned ? '1' : '0'}`);
      }
    }
    if (assignments.length)
      params.set(SHARE_UI_STATE_PARAM, assignments.join('_'));
    else params.delete(SHARE_UI_STATE_PARAM);
  }

  /** Called by StyleManager when style/toggles change */
  onStyleChange(styleName) {
    this._currentStyle = styleName;
    this._scheduleUpdate();
  }

  onToggleChange(bloom, sharpen, extras = {}) {
    this._bloomEnabled = bloom;
    this._sharpenEnabled = sharpen;
    if (typeof extras.bloomIntensity === 'number')
      this._bloomIntensity = extras.bloomIntensity;
    if (typeof extras.bloomVersion === 'number')
      this._bloomVersion = extras.bloomVersion;
    if (typeof extras.sharpenIntensity === 'number')
      this._sharpenIntensity = extras.sharpenIntensity;
    if (typeof extras.hudVariant === 'string')
      this._hudVariant = extras.hudVariant;
    if (typeof extras.hudSonar === 'boolean') this._hudSonar = extras.hudSonar;
    if (typeof extras.hudVisible === 'boolean')
      this._hudVisible = extras.hudVisible;
    if (typeof extras.detectionMode === 'string')
      this._detectionMode = extras.detectionMode.toUpperCase();
    if (typeof extras.detectionDensity === 'number')
      this._detectionDensity = extras.detectionDensity;
    if (typeof extras.detectionAllocation === 'string') {
      this._detectionAllocation = normalizeAllocationStrategy(
        extras.detectionAllocation,
      );
    }
    if (typeof extras.detectionFadePct === 'number') {
      this._detectionFadePct = Math.max(
        0,
        Math.min(40, Math.round(extras.detectionFadePct)),
      );
    }
    if (typeof extras.detectionOutsideOpacityPct === 'number') {
      this._detectionOutsideOpacityPct = Math.max(
        0,
        Math.min(100, Math.round(extras.detectionOutsideOpacityPct)),
      );
    }
    if (typeof extras.celestialRingEnabled === 'boolean')
      this._celestialRingEnabled = extras.celestialRingEnabled;
    if (typeof extras.scopeEnabled === 'boolean')
      this._scopeEnabled = extras.scopeEnabled;
    if (typeof extras.scopeFeatherPct === 'number') {
      this._scopeFeatherPct = clampScopeFeatherPct(extras.scopeFeatherPct);
    }
    if (typeof extras.scopeOpacityPct === 'number') {
      this._scopeOpacityPct = Math.max(
        0,
        Math.min(100, Math.round(extras.scopeOpacityPct)),
      );
    }
    if (extras.scopeTerminusPct === null) this._scopeTerminusPct = null;
    else if (typeof extras.scopeTerminusPct === 'number') {
      this._scopeTerminusPct = clampScopeTerminusPct(extras.scopeTerminusPct);
    }
    if (typeof extras.mapStack === 'string') this._mapStack = extras.mapStack;
    this._scheduleUpdate();
  }

  /**
   * The share link for the current state, `<app>/share/<code>`, stamped with
   * its creation time, or null before the camera has a position. While the
   * camera follows an entity, the link follows it too.
   */
  buildLink({ nowMs = Date.now(), localSnapshot = false } = {}) {
    const params = this._buildHashParams();
    if (!params) return null;
    // The long form is the one description of the live state; the code is
    // that state in the share format.
    const state = fromLegacyShareState(this._parseShareHash(params.toString()));
    state.sharedAtMs = Math.floor(nowMs / 1000) * 1000;
    // Away from live, the link opens at the same world time.
    state.worldTime = this._worldClock.isLive()
      ? null
      : Math.floor(this._worldClock.now() / 1000) * 1000;
    let subject = null;
    try {
      subject = this._followSubjectProvider?.({ nowMs }) ?? null;
    } catch {
      subject = null;
    }
    if (subject) {
      state.view = {
        kind: 'thing',
        entity: { kind: subject.kind, id: subject.id },
        offset: subject.offset ?? null,
        lastKnown: subject.lastKnown ?? null,
        followed: subject.followed === true,
      };
    }
    const spotlight = getSpotlightState();
    // Local navigation carries the filter in page memory or history. Its
    // camera and Follow still travel when the filter cannot fit in a URL.
    if (spotlight.active && !localSnapshot) {
      if (!spotlight.spec || spotlight.spec.idScopedOnly) return null;
      state.spotlight = {
        ...spotlight.spec,
        mode: spotlight.mode,
        layers: spotlight.layers,
        ...(spotlight.label ? { label: spotlight.label } : {}),
      };
    }
    try {
      return shareLinkUrl(encodeShareView(state), window.location.href);
    } catch (error) {
      if (
        error instanceof ShareWireError &&
        error.reason === 'invalid-spotlight'
      )
        return null;
      throw error;
    }
  }

  /** Copy a current-state snapshot with a copy-time timestamp. Returns true on success. */
  async copyLink({ nowMs = Date.now() } = {}) {
    try {
      const href = this.buildLink({ nowMs });
      if (!href) return false;
      await navigator.clipboard.writeText(href);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Hold the address's hash writes, for an owner that covers the view and
   * keeps the person's camera and layers out of the address while it does
   * (Stories, the opening's flight). Each `owner` holds and releases its own
   * hold; once none holds, the current view is written again.
   * @param {boolean} held
   * @param {string} [owner]
   */
  holdWrites(held, owner = 'stories') {
    if (held && !this._writesHeld && this._debounceTimer) {
      // A view change still waiting for its debounce is written first, so
      // the address the owner saves is the live view.
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
      this._updateHash();
    }
    if (held) this._writeHolds.add(owner);
    else this._writeHolds.delete(owner);
    if (!this._writesHeld) this._scheduleUpdate();
    else clearTimeout(this._debounceTimer);
  }

  get _writesHeld() {
    return this._writeHolds.size > 0;
  }

  _scheduleUpdate() {
    if (this._destroyed || this._initialRestorePending || this._writesHeld)
      return;
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => this._updateHash(), DEBOUNCE_MS);
  }

  _updateHash() {
    if (this._destroyed || this._initialRestorePending) return;
    const params = this._buildHashParams();
    if (!params) return;
    // The hash belongs to this page's address, not the document base the
    // app may load under. A `/share/<code>` address gives way to the app's
    // own address, so a reload follows the live view; replacing it adds no
    // history entry.
    const url = parseSharePath(new URL(window.location.href).pathname)
      ? appRootUrl(window.location.href)
      : new URL(window.location.href);
    url.hash = params.toString();
    this._knownHash = url.hash.slice(1);
    // Keep the entry's state: another owner (Stories) may have stored its
    // place there, and a hash update is not a new place. Marking it as ours is
    // what keeps a reload from reading this address as an authored share.
    history.replaceState(liveViewEntry(history.state), '', url.href);
  }

  /** Capture the live share hash without changing the current history entry. */
  snapshotHash() {
    return this._buildHashParams()?.toString() ?? null;
  }

  /** Build a deterministic snapshot without mutating history. */
  _buildHashParams() {
    if (this._destroyed) return null;
    const pose = this._camera.pose();
    if (!Number.isFinite(pose.lat) || !Number.isFinite(pose.lon)) return null;

    const params = new URLSearchParams();
    params.set('v', '2');
    params.set('lat', pose.lat.toFixed(4));
    params.set('lon', pose.lon.toFixed(4));
    params.set('alt', Math.round(pose.height).toString());
    params.set('heading', Math.round(toDegrees(pose.heading)).toString());
    params.set('pitch', Math.round(toDegrees(pose.pitch)).toString());
    params.set('roll', Math.round(toDegrees(pose.roll)).toString());
    params.set('style', STYLE_URL_NAMES[this._currentStyle] || 'normal');
    params.set('bloom', this._bloomEnabled ? '1' : '0');
    params.set('sharpen', this._sharpenEnabled ? '1' : '0');
    params.set('bi', Math.round(this._bloomIntensity).toString());
    params.set('bv', Math.round(this._bloomVersion).toString());
    params.set('si', Math.round(this._sharpenIntensity).toString());
    params.set('hud', this._hudVariant);
    // Only written when on, so a link without Sonar keeps its old form.
    if (this._hudSonar) params.set('hs', '1');
    params.set('hv', this._hudVisible ? '1' : '0');
    params.set('dm', this._detectionMode);
    params.set('dd', Math.round(this._detectionDensity).toString());
    params.set('da', this._detectionAllocation.toLowerCase());
    params.set('kf', Math.round(this._detectionFadePct).toString());
    params.set('ko', Math.round(this._detectionOutsideOpacityPct).toString());
    params.set('cr', this._celestialRingEnabled ? '1' : '0');
    params.set('sc', this._scopeEnabled ? '1' : '0');
    params.set('scf', Math.round(this._scopeFeatherPct).toString());
    if (this._scopeOpacityPct !== 100)
      params.set('sco', String(this._scopeOpacityPct));
    // Only written when pinned — an absent `sce` IS the adaptive default, so a
    // shared link never freezes the ramp for the recipient by accident. The
    // same 94..100 clamp applies on the way OUT, so a link can never carry an
    // unsupported terminus even if the field was set from somewhere else.
    const terminusPct = clampScopeTerminusPct(this._scopeTerminusPct);
    if (terminusPct != null) params.set('sce', String(terminusPct));
    params.set('map', this._mapStack);
    const layerState = this._layerStateProvider?.();
    if (layerState) encodeLayerStateParams(params, layerState);
    this._libraryParamsEncoder?.(params);
    this._encodePanelStateParam(params, this._panelStateProvider?.());
    encodeStyleParamState(
      params,
      this._currentStyle,
      this._styleParamStateProvider?.(this._currentStyle),
    );

    // Creation-time metadata is intentionally absent here. `buildLink()`
    // stamps its own link without aging the live address.
    params.delete(SHARE_CREATED_AT_PARAM);
    return params;
  }

  /** Cancel owned work and release listeners without disturbing newer navigation. */
  destroy() {
    if (this._destroyed) return;
    const activeFlight = this._activeCameraFlight;
    if (
      activeFlight &&
      this._isNavigationCurrent(activeFlight.navigationToken)
    ) {
      this._cancelOwnedNavigation?.();
    }
    activeFlight?.settle?.('destroyed');
    this._restoreGeneration += 1;
    this._activeCameraFlight = null;
    this._destroyed = true;
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
    for (const off of this._cameraOffs.splice(0)) off();
    this._unwatchNavigation?.();
    this._layerStateProvider = null;
    this._libraryParamsEncoder = null;
    this._libraryShareListener = null;
    this._panelStateProvider = null;
    this._styleParamStateProvider = null;
    this._followSubjectProvider = null;
    this._onRestore = null;
  }
}

/** Decode a strict positive epoch-seconds copy timestamp for age classification. */
export function decodeShareCreatedAtMs(params, { nowMs = Date.now() } = {}) {
  const raw = params?.get?.(SHARE_CREATED_AT_PARAM);
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  const seconds = Number(raw);
  if (!Number.isSafeInteger(seconds)) return null;
  const timestampMs = seconds * 1000;
  if (!Number.isSafeInteger(timestampMs) || timestampMs > nowMs) return null;
  return timestampMs;
}

/** Encode allowlisted parameters for the active visual preset. */
export function encodeStyleParamState(params, styleName, values) {
  const registry = SHARE_VIEW_STYLE_PARAMS[styleName];
  if (!registry || !values || typeof values !== 'object') {
    params.delete(SHARE_STYLE_PARAMS_PARAM);
    return;
  }
  const assignments = [];
  for (const spec of registry) {
    const numeric = Number(values[spec.key]);
    if (!Number.isFinite(numeric)) continue;
    const clamped = Math.max(spec.min, Math.min(spec.max, numeric));
    assignments.push(`${spec.token}.${Math.round(clamped * 100)}`);
  }
  if (assignments.length)
    params.set(SHARE_STYLE_PARAMS_PARAM, assignments.join('_'));
  else params.delete(SHARE_STYLE_PARAMS_PARAM);
}

/** Decode allowlisted parameters for the selected visual preset. */
export function decodeStyleParamState(params, styleName) {
  if (params.get('v') !== '2' || !params.has(SHARE_STYLE_PARAMS_PARAM))
    return null;
  const registry = SHARE_VIEW_STYLE_PARAMS[styleName];
  if (!registry) return null;
  const byToken = new Map(registry.map((spec) => [spec.token, spec]));
  const decoded = {};
  for (const assignment of String(
    params.get(SHARE_STYLE_PARAMS_PARAM) || '',
  ).split('_')) {
    const [token, scaledRaw, ...extra] = assignment.split('.');
    if (extra.length || !/^-?\d+$/.test(scaledRaw || '')) continue;
    const spec = byToken.get(token);
    if (!spec) continue;
    const numeric = Number(scaledRaw) / 100;
    decoded[spec.key] = Math.max(spec.min, Math.min(spec.max, numeric));
  }
  return Object.keys(decoded).length ? decoded : null;
}

/** Decode the shareable collapsed and pinned state for known panels. */
export function decodePanelStateParams(params) {
  if (params.get('v') !== '2' || !params.has(SHARE_UI_STATE_PARAM)) return null;
  const raw = String(params.get(SHARE_UI_STATE_PARAM) || '').trim();
  if (!raw) return null;
  const stateById = new Map();
  for (const assignment of raw.split('_')) {
    if (!assignment) continue;
    const [token, field, value, ...extra] = assignment.split('.');
    if (extra.length) continue;
    const spec = SHARE_PANEL_STATE_BY_TOKEN.get(token);
    if (!spec || (field !== 'c' && field !== 'p')) continue;
    if (value !== '0' && value !== '1') continue;
    const bool = value === '1';
    const current = stateById.get(spec.id) || {
      id: spec.id,
      collapsed: null,
      pinned: null,
    };
    if (field === 'c') current.collapsed = bool;
    else if (field === 'p' && spec.pinnable) current.pinned = bool;
    stateById.set(spec.id, current);
  }
  const specs = Array.from(stateById.values()).filter(
    (entry) => typeof entry.collapsed === 'boolean',
  );
  return specs.length ? { specs } : null;
}
