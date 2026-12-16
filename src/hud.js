/**
 * @module hud
 * @description Intelligence HUD Overlay — 2-Line Keyhole Telemetry Aesthetic.
 *
 * Renders honest, zero-LLM reconnaissance telemetry over the map canvas:
 * - Top-Left (strictly 2 nowrap lines, <= 44 chars/line):
 *   1. Universal amber `CLEARANCE:` identity (`CLEARANCE: ALL-SOURCE OSINT`
 *      on Open Core, or host-supplied tier + `@HANDLE` identity).
 *   2. Priority-ordered live telemetry line:
 *      - Target Lock while following/tracking an entity (`▲ LOCK ...`)
 *      - Kinetic Turret while slewing/panning/diving (`▸ <CH> · SLEW ...`)
 *      - Live Multi-INT Fusion Bus when settled (`▸ FUSION: ... · Δ 01S` or
 *        `▸ BUS: 3D-TILES EO · PASSIVE COLLECT`)
 * - Top-Right: `● LIVE / REPLAY / REC` tally + UTC Zulu clock (+ replay offset
 *   badge `HIST −02:14` when in replay).
 * - Bottom-Left: MGRS + DMS coordinates under the camera.
 * - Bottom-Right: Real viewport ground scale (or ONA) + MSL altitude + sun
 *   elevation (+ active selected vessel readout).
 *
 * Color theming for the `classic` style is driven by the active shader mode
 * via CSS custom properties. Readouts update on independent fixed cadences.
 */
import { toDegrees, toRadians } from './geo/index.js';
import { findCamera, findQuery } from './render/rendererOf.js';
import { groundAtViewCentre } from './render/viewCentre.js';
import {
  followKeyItem,
  followedOf,
  followedPosition,
  onFollowChanged,
} from './data/followed.js';
import { observerSolarElevation } from './data/satellitePass.js';
import { forward as toMGRS } from 'mgrs';
import { worldClock, worldTimeFor } from './time/worldClock.js';
import {
  ellipsoidalToMslDisplayM,
  ensureGeoidReady,
  geoidHeight,
} from './data/geoid.js';
import { nearestCity } from './data/wikidataCities.js';
import {
  DEFAULT_HUD_LAYOUT,
  normalizeHudLayout,
  normalizeHudStyle,
  readSavedHudStyle,
  saveHudStyle,
} from './hudLayouts.js';
import {
  createSlewTracker,
  euclideanDistanceM,
  formatHudClearanceLine,
  formatHudFusionBusLine,
  formatHudIdentityParts,
  formatHudLockLine,
  formatHudSlewLine,
  formatHudWhereLine,
  formatViewportScale,
  HUD_WHERE_MAX_CITY_KM,
  HUD_WHERE_ORBITAL_ALT_M,
} from './hudTelemetry.js';
import { onLocaleChange, t } from './i18n/index.js';
import { isEmbeddedInline } from './app/embed.js';
import { subscribeMapStack } from './app/mapStackEvents.js';
import { subscribeSelectedVessel } from './hudReadouts.js';
import { CURSOR_LINE_BLANK, cursorReadout } from './hudCursor.js';

// The HUD stamps its readouts with the world time; its sun is the sky's.
const hudTime = worldTimeFor('hud');
const skyTime = worldTimeFor('sky');

/** Color palettes keyed by shader mode; applied as CSS custom properties. */
const HUD_COLORS = {
  surveillance: {
    main: 'rgba(51, 255, 51, 0.8)',
    glow: 'rgba(51, 255, 51, 0.5)',
    border: 'rgba(51, 255, 51, 0.2)',
  },
  thermal: {
    main: 'rgba(255, 255, 255, 0.7)',
    glow: 'rgba(255, 255, 255, 0.4)',
    border: 'rgba(255, 255, 255, 0.15)',
  },
  retro: {
    main: 'rgba(255, 170, 0, 0.8)',
    glow: 'rgba(255, 170, 0, 0.5)',
    border: 'rgba(255, 170, 0, 0.2)',
  },
  _default: {
    main: 'rgba(0, 255, 255, 0.6)',
    glow: 'rgba(0, 255, 255, 0.4)',
    border: 'rgba(0, 255, 255, 0.15)',
  },
};

/** Shader modes that automatically show the HUD overlay. */
const MILITARY_STYLES = new Set(['retro', 'surveillance', 'thermal']);

/**
 * Cell size (degrees) for the ALT readout's geoid-undulation cache. N changes
 * by well under a metre across 0.01° (~1.1 km), so one lookup per cell keeps
 * the 4 Hz telemetry tick off the EGM96 grid without a visible step.
 */
const HUD_GEOID_CELL_DEG = 0.01;

/**
 * Cell size (degrees) for the offline bundled city cache (~5.5 km) so
 * panning smoothly does not re-query the spatial index on every 4 Hz tick.
 */
const HUD_WHERE_CELL_DEG = 0.05;

/**
 * Format a replay clock delta against wall time for the top-right badge.
 * @param {number} deltaMs - `worldClock.now - Date.now()` in milliseconds.
 * @returns {string} e.g. `'HIST −02:14'`, `'HIST −3d 04h'`, `'SIM +00:30'`.
 */
export function formatReplayOffset(deltaMs) {
  const future = Number.isFinite(deltaMs) && deltaMs > 0;
  const prefix = future ? 'SIM' : 'HIST';
  const sign = future ? '+' : '−';
  const absSec = Math.max(0, Math.round(Math.abs(deltaMs || 0) / 1000));
  if (absSec < 60) return `${prefix} ${sign}${absSec}s`;
  if (absSec < 86400) {
    const hours = Math.floor(absSec / 3600);
    const minutes = Math.floor((absSec % 3600) / 60);
    return `${prefix} ${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }
  const days = Math.floor(absSec / 86400);
  const hours = Math.floor((absSec % 86400) / 3600);
  return `${prefix} ${sign}${days}d ${String(hours).padStart(2, '0')}h`;
}

/**
 * Normalize an optional host-provided HUD identity override.
 * Amber accent defaults ON across Open Core and every Hosted tier.
 * @param {{classification?: string|null, system?: string|null, accent?: boolean}|null|undefined} identity
 */
function normalizeHudIdentity(identity) {
  if (!identity || typeof identity !== 'object') {
    return { classification: null, system: null, accent: true };
  }
  const classification =
    typeof identity.classification === 'string' &&
    identity.classification.trim()
      ? identity.classification.trim()
      : null;
  const system =
    typeof identity.system === 'string' && identity.system.trim()
      ? identity.system.trim()
      : null;
  return {
    classification,
    system,
    accent: identity.accent !== false,
  };
}

/** Monotonic clock (ms) for angular slew rate math. */
function defaultMonotonicNow() {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** The summary caret's blink: shown, then hidden, in a 1.1 s cycle. */
const CARET_SHOWN_MS = 605;
const CARET_HIDDEN_MS = 495;

/**
 * The view's attributes on #intel-hud itself: shown or not, layout variant,
 * visual style, live/replay/recording state, identity accent, and style colors.
 * Stylesheets and layout elsewhere on the page read them.
 */
const HUD_FRAME_KEYS = Object.freeze([
  'active',
  'variant',
  'style',
  'timeState',
  'recording',
  'identityAccent',
  'colors',
]);

/** @param {object} view @returns {object} Its {@link HUD_FRAME_KEYS}. */
function pickFrame(view) {
  return Object.fromEntries(HUD_FRAME_KEYS.map((key) => [key, view[key]]));
}

/** Full-screen HUD overlay over the map canvas; see the module header. */
export class IntelHUD {
  /**
   * @param {object} viewer - The scene the HUD sits over.
   * @param {object} [options]
   * @param {import('./render/contract/camera').CameraPort} [options.camera]
   *   Camera telemetry; default the viewer's renderer's camera.
   * @param {string} [options.hudStyle] - Initial HUD visual style.
   * @param {{classification?: string|null, system?: string|null, accent?: boolean}} [options.identity]
   *   Optional host-supplied clearance identity override.
   * @param {{getActiveId?: () => string}|null} [options.mapStackController]
   *   Optional active basemap stack source.
   * @param {() => number} [options.monotonicNow]
   *   Optional monotonic clock (ms) for deterministic slew-rate tests.
   * @param {(lat: number, lon: number, opts?: object) => Promise<object|null>} [options.cityLookup]
   *   Optional offline bundled city lookup override (defaults to `nearestCity`).
   */
  constructor(
    viewer,
    {
      placeSearch,
      summaryPolicy = {},
      basemapContext = {},
      summaryService = applicationServices.summary,
      wikipediaService = applicationServices.wikipedia,
      publish = () => {},
      camera = findCamera(viewer),
      hudStyle,
      identity,
      mapStackController = null,
      monotonicNow = defaultMonotonicNow,
      cityLookup = nearestCity,
    } = {},
  ) {
    if (!camera) throw new Error('IntelHUD needs a camera port');
    this._camera = camera;
    this._publish = publish;
    this.summaryService = summaryService;
    this.wikipediaService = wikipediaService;
    this.summaryPolicy = summaryPolicy;
    this.basemapContext = basemapContext;
    this.placeSearch = placeSearch;
    this._monotonicNow = monotonicNow;
    this._cityLookup = cityLookup;
    this.viewer = viewer;
    this._visible = false;
    // Whether the HUD's view is on screen (setDisplayed). While it is not,
    // no timer runs and no readout is worked out or published; what was
    // skipped is caught up when it is back.
    this._displayed = true;
    this._unseen = { settle: false, show: false };
    this._destroyed = false;
    this._autoMode = true; // auto show/hide based on style
    this._currentStyle = 'normal';
    this._mapStackId = mapStackController?.getActiveId?.() || 'photoreal';
    this._moving = false;
    this._slewTracker = createSlewTracker();
    /** The presented HUD; see {@link IntelHUD#_initView}. */
    this._view = null;
    this._viewSignature = '';
    this._variant = DEFAULT_HUD_LAYOUT;
    this._hudStyle =
      hudStyle != null ? normalizeHudStyle(hudStyle) : readSavedHudStyle();
    this._identity = normalizeHudIdentity(identity);
    this._recording = false;
    this._recBlinkState = true;
    this._updateInterval = null;
    this._recBlinkInterval = null;
    this._caretTimeout = null;
    this._timestampInterval = null;
    this._latestMetrics = null;
    this._dataManager = null;
    this._dataManagerUnsubscribe = null;
    this._clockUnsubscribe = null;
    this._followUnsubscribe = null;
    this._mapStackUnsubscribe = null;
    // ALT readout datum: the camera height the renderer reports is ELLIPSOIDAL, the
    // number a viewer reads is MSL. N comes from the same lazy ~2.7 MB EGM96
    // chunk the flight layers use — requested on the first telemetry tick of a
    // VISIBLE HUD, never at construction, so a hidden HUD costs nothing — and
    // cached per coarse cell. Until it resolves, or if it never does,
    // `ellipsoidalToMslDisplayM` passes the raw height straight through.
    this._geoidRequested = false;
    this._geoidReady = false;
    this._geoidCellKey = null;
    this._geoidN = null;
    // Offline bundled city cache for Body Line 1 ($0, zero external calls).
    this._whereCellKey = null;
    this._whereCity = null;
    this._whereSeq = 0;

    this._onCameraMoveStart = () => {
      this._moving = true;
      if (!this._displayed) return;
      const pose = this._safePose();
      if (pose) this._slewTracker.sample(pose, this._monotonicNow());
      if (this._visible) {
        this._present({ summary: this._composeStatusLine(pose) });
      }
    };
    this._onCameraMoveEnd = () => {
      this._moving = false;
      this._slewTracker.reset();
      if (this._displayed) this._settle();
      else this._unseen.settle = true;
    };

    this._initView();
    this._clockUnsubscribe = worldClock.subscribe(() => this._syncTimeState());
    this._vesselUnsubscribe = subscribeSelectedVessel((readout) =>
      this._present({
        vessel: readout
          ? { active: true, text: readout.text }
          : { active: false, text: t('AIS: --') },
      }),
    );
    this._followUnsubscribe = onFollowChanged(viewer, () => {
      if (this._destroyed || !this._displayed || !this._visible) return;
      this._present({ summary: this._composeStatusLine() });
    });
    this._mapStackUnsubscribe = subscribeMapStack((event) => {
      const nextId = event?.detail?.activeId;
      if (typeof nextId === 'string' && nextId.trim()) {
        this.setMapStack(nextId);
      }
    });
    this._offCamera = [
      camera.on('moveStart', this._onCameraMoveStart),
      camera.on('moveEnd', this._onCameraMoveEnd),
    ];
    this._offLocale = onLocaleChange(() => this._relocalize());
    this._startTimers();
  }

  /** Safely read the current camera pose when displayed. */
  _safePose() {
    try {
      const pose = this._camera.pose();
      return pose && [pose.lon, pose.lat, pose.height].every(Number.isFinite)
        ? pose
        : null;
    } catch {
      return null;
    }
  }

  /**
   * The camera has settled: refresh camera readouts and switch Line 2
   * immediately to the Live Multi-INT Fusion Bus (or Target Lock if following).
   */
  _settle() {
    if (this._visible) {
      this._updateCameraData();
      this._present({ summary: this._composeStatusLine() });
    }
  }

  /** Show the HUD's localized chrome words in the new locale. */
  _relocalize() {
    this._present({
      ...this._timeViewPatch(),
      ...(this._view.vessel.active
        ? {}
        : { vessel: { active: false, text: t('AIS: --') } }),
    });
    if (this._visible && this._displayed && this._latestMetrics) {
      this._updateCameraData();
    }
  }

  /**
   * Build the live/replay/recording view fields from the world clock and
   * recording state.
   */
  _timeViewPatch() {
    const clockState = worldClock.getState();
    const isLive = clockState?.live !== false;
    const isRecording = Boolean(this._recording);
    const timeState = isLive ? 'live' : 'replay';
    let rec;
    if (isRecording && !isLive) {
      rec = `${t('REPLAY')} · ${t('REC')}`;
    } else if (isRecording) {
      rec = t('REC');
    } else if (isLive) {
      rec = t('LIVE');
    } else {
      rec = t('REPLAY');
    }
    const orbital = isLive
      ? ''
      : formatReplayOffset((clockState?.now ?? hudTime()) - Date.now());
    return {
      timeState,
      recording: isRecording,
      rec,
      orbital,
      ...(isRecording ? {} : { recShown: null }),
    };
  }

  /** Sync live/replay clock & recording status into the presented HUD view. */
  _syncTimeState() {
    if (this._destroyed || !this._view) return;
    const patch = this._timeViewPatch();
    if (!worldClock.getState()?.live) {
      patch.timestamp = this._formatUTC();
    }
    this._present(patch);
  }

  /**
   * Present the HUD's first view: corner brackets, clearance banner,
   * telemetry line, status tally, and coordinate/altitude readouts.
   */
  _initView() {
    const idParts = formatHudIdentityParts(this._identity);
    // i18n-ignore: technical telemetry codes; LIVE/REPLAY/REC/AIS use t()
    this._view = {
      active: false,
      variant: this._variant,
      style: this._hudStyle,
      colors: null,
      classification: idParts.tier,
      system: idParts.handle,
      identityAccent: this._identity.accent,
      wherePrimary: '',
      whereSecondary: '',
      summary: this._composeStatusLine(),
      recShown: null,
      timestamp: '2026-01-01 00:00:00Z',
      ...this._timeViewPatch(),
      mgrs: 'MGRS: ---',
      latlon: `--°--'--"N ---°--'--"W`,
      cursor: CURSOR_LINE_BLANK,
      cursorOn: false,
      gsd: 'VIEW: ---',
      alt: 'ALT: --m   SUN: --° EL',
      vessel: { active: false, text: t('AIS: --') },
      coll: '',
      ona: '',
      sensor: [],
      bottom: 'LAT: --  LON: --  MGRS: ---',
    };
    this._present({});
  }

  /**
   * Merge `patch` into the view and publish it when anything changed.
   * @param {object} patch
   */
  _present(patch) {
    Object.assign(this._view, patch);
    // Not displayed: only the view's own attributes are published, which the
    // page's stylesheets and layout read from #intel-hud while it is hidden
    // too; the readouts wait until it is displayed again.
    const view = this._displayed
      ? this._view
      : { ...this._shown, ...pickFrame(this._view) };
    const signature = JSON.stringify(view);
    if (signature === this._viewSignature) return;
    this._viewSignature = signature;
    this._shown = Object.freeze({ ...view });
    this._publish(this._shown);
  }

  /**
   * Start all periodic update timers (timestamp + 1 Hz Fusion Bus tick,
   * REC blink, caret blink, 4 Hz camera telemetry). Cleaned up in {@link destroy}.
   */
  _startTimers() {
    this._stopTimers();
    // Timestamp + 1 Hz Fusion Bus delta-age tick — every second
    this._timestampInterval = setInterval(() => {
      const clockState = worldClock.getState();
      const patch = { timestamp: this._formatUTC() };
      if (clockState?.live === false) {
        patch.orbital = formatReplayOffset(
          (clockState.now ?? hudTime()) - Date.now(),
        );
      }
      if (this._visible && !this._moving) {
        patch.summary = this._composeStatusLine();
      }
      this._present(patch);
    }, 1000);

    // REC blink — every 800ms while actively recording; live/replay stays steady.
    this._recBlinkInterval = setInterval(() => {
      if (!this._recording) return;
      this._recBlinkState = !this._recBlinkState;
      this._present({ recShown: this._recBlinkState });
    }, 800);

    // Summary caret blink — a 1.1 s cycle, shown for its first 55%. A timer,
    // not a CSS animation: an infinite animation keeps the page drawing every
    // frame, which slows the scene on a software renderer.
    const blinkCaret = (shown) => {
      this._present({ caret: shown ? 'on' : 'off' });
      this._caretTimeout = setTimeout(
        () => blinkCaret(!shown),
        shown ? CARET_SHOWN_MS : CARET_HIDDEN_MS,
      );
    };
    blinkCaret(true);

    // Camera-derived data — 4 updates/second (250ms). Skipped in a hidden
    // page, except an inline panel, whose host may report it hidden while it
    // is on screen (see keepPanelRendering in app/panelRendering.js).
    this._updateInterval = setInterval(() => {
      if (!this._visible || (document.hidden && !isEmbeddedInline())) {
        if (document.hidden && !isEmbeddedInline()) this._slewTracker.reset();
        return;
      }
      this._updateCameraData();
    }, 250);
  }

  /** Stop the periodic timers {@link _startTimers} started. */
  _stopTimers() {
    clearInterval(this._timestampInterval);
    clearInterval(this._recBlinkInterval);
    clearTimeout(this._caretTimeout);
    clearInterval(this._updateInterval);
    this._timestampInterval = null;
    this._recBlinkInterval = null;
    this._caretTimeout = null;
    this._updateInterval = null;
  }

  /**
   * Format the HUD's world time as a UTC Zulu string.
   * @returns {string} Timestamp in `YYYY-MM-DD HH:MM:SSZ` format.
   */
  _formatUTC() {
    const now = new Date(hudTime());
    const y = now.getUTCFullYear();
    const mo = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const h = String(now.getUTCHours()).padStart(2, '0');
    const mi = String(now.getUTCMinutes()).padStart(2, '0');
    const s = String(now.getUTCSeconds()).padStart(2, '0');
    return `${y}-${mo}-${d} ${h}:${mi}:${s}Z`;
  }

  /**
   * Geoid undulation N at the camera subpoint, memoized per coarse cell.
   * @param {number} latDeg - Camera latitude in decimal degrees.
   * @param {number} lonDeg - Camera longitude in decimal degrees.
   * @returns {number|null} N in metres, or null while the grid is unavailable.
   */
  _geoidUndulationM(latDeg, lonDeg) {
    if (!this._geoidReady) {
      if (!this._geoidRequested) {
        this._geoidRequested = true;
        ensureGeoidReady()
          .then(() => {
            this._geoidReady = true;
          })
          .catch(() => {
            /* readout falls back to the uncorrected height */
          });
      }
      return null;
    }
    const key = `${Math.round(latDeg / HUD_GEOID_CELL_DEG)}:${Math.round(lonDeg / HUD_GEOID_CELL_DEG)}`;
    if (key !== this._geoidCellKey) {
      try {
        this._geoidN = geoidHeight(latDeg, lonDeg);
      } catch {
        this._geoidN = null;
      }
      this._geoidCellKey = key;
    }
    return Number.isFinite(this._geoidN) ? this._geoidN : null;
  }

  /**
   * Compose Line 2 according to strict priority:
   * 1. Target Lock (actively following an entity)
   * 2. Kinetic Turret (camera moving/panning/diving)
   * 3. Live Multi-INT Fusion Bus (settled/static)
   * @param {object|null} [pose]
   * @returns {string}
   */
  _composeStatusLine(pose = null) {
    const followed = followedOf(this.viewer);
    if (followed) {
      const p = pose ?? this._safePose();
      const targetName =
        followed.labelModel?.title ||
        followed.name ||
        followKeyItem(followed.key)?.id ||
        followed.key ||
        'TARGET';
      const targetPos =
        followedPosition(this.viewer, followed) ??
        groundAtViewCentre(this.viewer)?.position ??
        null;
      const rangeM = euclideanDistanceM(p?.position, targetPos);
      return formatHudLockLine({
        targetName,
        headingRad: p?.heading,
        rangeM,
      });
    }

    if (this._moving) {
      const p = pose ?? this._safePose();
      const hasQuery =
        typeof findQuery(this.viewer)?.pickEllipsoid === 'function';
      const ground = groundAtViewCentre(this.viewer);
      const rangeM = ground
        ? euclideanDistanceM(p?.position, ground.position)
        : null;
      const limb =
        !ground &&
        ((hasQuery && p != null) ||
          (Number.isFinite(p?.pitch) && p.pitch > -0.05));
      return formatHudSlewLine({
        styleName: this._currentStyle,
        mapStackId: this._mapStackId,
        slewDegPerSec: this._slewTracker.rate(),
        headingRad: p?.heading,
        rangeM,
        limb,
      });
    }

    return formatHudFusionBusLine(this._dataManager?.getAll?.() || [], {
      styleName: this._currentStyle,
      mapStackId: this._mapStackId,
      now: Date.now(),
    });
  }

  /**
   * Derive all camera-based telemetry and push values to the view.
   * Reads the camera's pose and computes MGRS, lat/lon DMS, real viewport
   * ground scale, MSL altitude, sun elevation, slew rate, and Line 2.
   */
  _updateCameraData() {
    const pose = this._camera.pose();
    // No position yet: the readouts keep their last values.
    if (![pose.lon, pose.lat, pose.height].every(Number.isFinite)) return;
    const lonDeg = pose.lon;
    const latDeg = pose.lat;
    const altM = pose.height;
    const latDMS = this._toDMS(latDeg, 'lat');
    const lonDMS = this._toDMS(lonDeg, 'lon');
    let mgrsLabel = '---';

    // MGRS
    try {
      const mgrsStr = toMGRS([lonDeg, latDeg], 4); // 4 = 10m precision
      // Format: 18SUJ23370716 → 18S UJ 2337 0716
      mgrsLabel = this._formatMGRS(mgrsStr);
    } catch {
      /* the readout keeps its dashes */
    }
    // i18n-ignore: sensor codes
    const readouts = { mgrs: `MGRS: ${mgrsLabel}` };

    // Lat/Lon DMS
    readouts.latlon = `${latDMS} ${lonDMS}`;
    // i18n-ignore: sensor codes
    readouts.bottom = `MGRS: ${mgrsLabel}  LAT: ${latDMS}  LON: ${lonDMS}`;

    // Off-nadir angle (ONA): camera pitch of -90 deg is nadir (straight down),
    // so ONA = 90 + pitch gives 0 at nadir and increases toward the horizon.
    const pitchDeg = toDegrees(pose.pitch);
    const ona = Math.max(0, 90 + pitchDeg);

    // Honest viewport ground scale (from live camera rectangle, or ONA at horizon).
    const viewWindow = this._viewWindowKm(latDeg);
    readouts.gsd = formatViewportScale(viewWindow, ona);

    // Altitude — reported as height above MEAN SEA LEVEL. `altM` is the raw
    // ellipsoidal camera height, which reads far below zero wherever the geoid
    // sits under the ellipsoid: a cockpit parked on the SFO deck (N ≈ -32 m)
    // showed "ALT: -15m", and JFK "ALT: -18m". Subtracting N restores the
    // number a viewer expects without touching the camera or any render path.
    const geoidN = this._geoidUndulationM(latDeg, lonDeg);
    const altMslM = ellipsoidalToMslDisplayM(altM, geoidN);
    const sunEl = this._estimateSunElevation(latDeg, lonDeg);
    const sunTag = (Number(sunEl.toFixed(1)) + 0).toFixed(1);
    // i18n-ignore: sensor codes
    readouts.alt = `ALT: ${Math.round(altMslM)}m   SUN: ${sunTag}° EL`;

    if (this._moving) {
      this._slewTracker.sample(pose, this._monotonicNow());
    }
    const where = this._resolveWhere(latDeg, lonDeg, altM);
    readouts.wherePrimary = where.primary;
    readouts.whereSecondary = where.secondary;
    readouts.summary = this._composeStatusLine(pose);

    this._present(readouts);

    this._latestMetrics = {
      latDeg,
      lonDeg,
      altM,
      altMslM,
      sunEl,
      ona,
    };
  }

  /**
   * Resolve the cheap $0 "Where in the world" line for the view center (or
   * camera footprint fallback). Returns an immediate synchronous result from
   * cached bundled city or coarse region, and schedules a non-blocking offline
   * `wikidataCities` lookup whenever the view enters a new ~5.5 km cell below
   * orbital altitude.
   * @param {number} camLatDeg
   * @param {number} camLonDeg
   * @param {number} altM
   * @returns {{ primary: string, secondary: string }}
   */
  _resolveWhere(camLatDeg, camLonDeg, altM) {
    const ground = groundAtViewCentre(this.viewer);
    const lat = Number.isFinite(ground?.lat) ? ground.lat : camLatDeg;
    const lon = Number.isFinite(ground?.lon) ? ground.lon : camLonDeg;

    if (Number.isFinite(altM) && altM >= HUD_WHERE_ORBITAL_ALT_M) {
      return formatHudWhereLine({ lat, lon, altitudeM: altM });
    }

    const cellKey = `${Math.round(lat / HUD_WHERE_CELL_DEG)}:${Math.round(lon / HUD_WHERE_CELL_DEG)}`;
    if (cellKey !== this._whereCellKey) {
      if (
        this._whereCity &&
        (Math.abs(lat - (this._whereCity.lat ?? lat)) > 0.5 ||
          Math.abs(lon - (this._whereCity.lon ?? lon)) > 0.5)
      ) {
        this._whereCity = null;
      }
      this._whereCellKey = cellKey;
      const seq = ++this._whereSeq;
      if (typeof this._cityLookup === 'function') {
        Promise.resolve()
          .then(() =>
            this._cityLookup(lat, lon, {
              radiusKm: HUD_WHERE_MAX_CITY_KM,
              nearKm: 25,
            }),
          )
          .then((city) => {
            if (this._destroyed || seq !== this._whereSeq) return;
            this._whereCity = city ?? null;
            if (!this._visible || !this._displayed) return;
            const liveAlt = this._latestMetrics?.altM ?? altM;
            const formatted = formatHudWhereLine({
              city: this._whereCity?.name ?? null,
              countryCode: this._whereCity?.country ?? null,
              distanceKm: this._whereCity?.distanceKm ?? null,
              lat,
              lon,
              altitudeM: liveAlt,
            });
            this._present({
              wherePrimary: formatted.primary,
              whereSecondary: formatted.secondary,
            });
          })
          .catch(() => {
            /* keep synchronous regional fallback */
          });
      }
    }

    return formatHudWhereLine({
      city: this._whereCity?.name ?? null,
      countryCode: this._whereCity?.country ?? null,
      distanceKm: this._whereCity?.distanceKm ?? null,
      lat,
      lon,
      altitudeM: altM,
    });
  }

  /**
   * The ground point under the mouse, or null when the mouse is off the
   * ground: the cursor line over the camera's own lines. Without a point
   * the line keeps its place, hidden.
   * @param {?{lat: number, lon: number}} point
   */
  setCursor(point) {
    if (this._destroyed) return;
    const line = cursorReadout(point)?.line;
    this._present({
      cursor: line ?? CURSOR_LINE_BLANK,
      cursorOn: Boolean(line),
    });
  }

  /**
   * Insert spaces into a raw MGRS string for human-readable display.
   * @param {string} mgrs - Raw MGRS string, e.g. `"18SUJ23370716"`.
   * @returns {string} Formatted string, e.g. `"18S UJ 2337 0716"`.
   */
  _formatMGRS(mgrs) {
    // Regex captures: grid zone designator (1-2 digits + band letter),
    // 100km square ID (2 letters), numeric easting+northing (split in half).
    const match = mgrs.match(/^(\d{1,2}[A-Z])\s*([A-Z]{2})\s*(\d+)$/);
    if (!match) return mgrs;
    const [, zone, square, coords] = match;
    const half = coords.length / 2;
    const easting = coords.slice(0, half);
    const northing = coords.slice(half);
    return `${zone} ${square} ${easting} ${northing}`;
  }

  /**
   * Convert a decimal-degree value to a degrees-minutes-seconds string.
   * @param {number} decimal - Coordinate in decimal degrees.
   * @param {'lat'|'lon'} type - Axis selector; controls hemisphere letter
   *   and zero-padding width (2 digits for lat, 3 for lon).
   * @returns {string} Formatted DMS string, e.g. `"38°53'23.10"N"`.
   */
  _toDMS(decimal, type) {
    // Round once, in hundredths of a second, so a value that rounds up to
    // 60.00" carries into the minutes and degrees instead of printing 60.
    const hundredths = Math.round(Math.abs(decimal) * 360000);
    const deg = Math.floor(hundredths / 360000);
    const min = Math.floor(hundredths / 6000) % 60;
    const sec = ((hundredths % 6000) / 100).toFixed(2);

    let dir;
    if (type === 'lat') dir = decimal >= 0 ? 'N' : 'S';
    else dir = decimal >= 0 ? 'E' : 'W';

    const degStr =
      type === 'lon'
        ? String(deg).padStart(3, '0')
        : String(deg).padStart(2, '0');
    return `${degStr}°${String(min).padStart(2, '0')}'${String(sec).padStart(5, '0')}"${dir}`;
  }

  /**
   * Sun elevation above the observer's horizon in degrees (negative below),
   * at sky time.
   * @param {number} lat - Observer latitude in decimal degrees.
   * @param {number} lon - Observer longitude in decimal degrees.
   * @returns {number} Estimated sun elevation in degrees (negative = below
   *   horizon).
   */
  _estimateSunElevation(lat, lon) {
    return observerSolarElevation(lat, lon, skyTime());
  }

  /**
   * Compute the approximate width and height (in km) of the camera's
   * current view rectangle on the ground.
   * @param {number} latDeg - Center latitude in decimal degrees (for
   *   longitude-to-km cosine correction).
   * @returns {{ widthKm: number, heightKm: number }|null} View window
   *   dimensions, or null if the view rectangle cannot be computed.
   */
  _viewWindowKm(latDeg) {
    const rect = this._camera.viewRectangle();
    if (!rect) return null;
    const { north, south, east, west } = rect;
    let lonSpan = Math.abs(east - west);
    // Handle antimeridian wrap: if span exceeds 180 deg, take the shorter arc
    if (lonSpan > 180) lonSpan = 360 - lonSpan;
    const latSpan = Math.abs(north - south);
    // 111 km/deg is the approximate surface distance per degree of latitude;
    // longitude distance is scaled by cos(lat) to account for meridian convergence.
    const widthKm = Math.max(0, lonSpan * 111 * Math.cos(toRadians(latDeg)));
    const heightKm = Math.max(0, latSpan * 111);
    return { widthKm, heightKm };
  }

  /**
   * Compute the great-circle distance between two geographic points
   * using the Haversine formula.
   * @param {number} lat1 - Start latitude (decimal degrees).
   * @param {number} lon1 - Start longitude (decimal degrees).
   * @param {number} lat2 - End latitude (decimal degrees).
   * @param {number} lon2 - End longitude (decimal degrees).
   * @returns {number} Distance in kilometers.
   */
  _haversineKm(lat1, lon1, lat2, lon2) {
    return greatCircleKm({ lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 });
  }

  /**
   * Find the closest known POI to the given coordinates.
   * @param {number} latDeg - Latitude in decimal degrees.
   * @param {number} lonDeg - Longitude in decimal degrees.
   * @returns {{ city: string, poi: string, lat: number, lon: number, distKm: number }|null}
   *   Nearest point with distance, or null if no POIs are loaded.
   */
  _nearestKnownPoint(latDeg, lonDeg) {
    let best = null;
    for (const point of NEARBY_POINTS) {
      const distKm = this._haversineKm(latDeg, lonDeg, point.lat, point.lon);
      if (!best || distKm < best.distKm) {
        best = { ...point, distKm };
      }
    }
    return best;
  }

  /**
   * Build the one-line semantic summary string from the latest camera metrics.
   * Includes mode, observation band, nearest POI or lat/lon sector, region,
   * altitude, view window dimensions, sun elevation, ONA, and local timezone.
   * @returns {string} Formatted summary line for the HUD summary readout.
   */
  _composeSummary() {
    const m = this._latestMetrics;
    if (!m) return t('Awaiting telemetry...');

    const modeLabel = this._view.mode || t(MODE_LABELS.normal);
    const region = this._regionLabel(m.latDeg, m.lonDeg);
    const nearest = this._nearestKnownPoint(m.latDeg, m.lonDeg);
    const band = this._viewBand(m.altM);
    const window = this._viewWindowKm(m.latDeg);
    // Rough local timezone from longitude (15 deg per hour)
    const utcOffset = Math.round(m.lonDeg / 15);
    const localTag = `UTC${utcOffset >= 0 ? '+' : ''}${utcOffset}`;
    // Same MSL datum as the corner ALT readout — the two are on screen
    // together, so they must never disagree. The view band above deliberately
    // keeps the ellipsoidal height: its thresholds were tuned against it.
    const altDisplayM = Number.isFinite(m.altMslM) ? m.altMslM : m.altM;
    // Display only: the AI summary request carries its own context, so this
    // line is built in the active language.
    const altTag = hudAltitude(altDisplayM);
    const winTag = window
      ? `${hudQuantity(Math.max(1, Math.round(window.widthKm)), '')}x${hudQuantity(Math.max(1, Math.round(window.heightKm)), 'km')}`
      : t('N/A');
    // NEAR the nearest catalogued POI at metro range; otherwise the lat/lon sector.
    const localityTag = composeLocalityTag(
      nearest,
      m.latDeg,
      m.lonDeg,
      LOCALIZED_LOCALITY,
    );

    const provenance = hudTelemetryProvenance(
      this._dataManager?.getAll?.() || [],
    );
    // ALT, SUN and ONA are sensor codes, as in the corner readouts.
    const line = t(
      '{mode} {band} {locality} | {region} | ALT {alt} | WINDOW {window} | SUN {sun}° | ONA {ona}° | {zone}',
      {
        mode: modeLabel,
        band: viewBandLabel(band),
        locality: localityTag,
        region: REGION_LABELS[region] ? t(REGION_LABELS[region]) : region,
        alt: altTag,
        window: winTag,
        sun: formatNumber(Math.round(m.sunEl) + 0), // + 0: never "-0"
        ona: formatNumber(Math.round(m.ona)),
        zone: localTag,
      },
    );
    return withProvenance(line, provenance);
  }

  /** Stop a summary still typing out, leaving what it has typed so far. */
  _stopSummaryTyping() {
    clearInterval(this._summaryTypingInterval);
    this._summaryTypingInterval = null;
    this._summaryTypingText = null;
  }

  /**
   * Animate the summary text into the DOM using a typewriter effect
   * (2 characters every 24ms).
   * @param {string} text - Full summary string to type out.
   */
  _typeSummary(text) {
    clearInterval(this._summaryTypingInterval);
    this._summaryTypingText = text;
    let index = 0;
    this._present({ summary: '' });
    this._summaryTypingInterval = setInterval(() => {
      index += 2;
      if (index >= text.length) {
        this._present({ summary: text });
        clearInterval(this._summaryTypingInterval);
        this._summaryTypingInterval = null;
        this._summaryTypingText = null;
        return;
      }
      this._present({ summary: text.slice(0, index) });
    }, 24);
  }

  /**
   * Refresh the summary readout. Optionally animates the text via typewriter.
   * @param {boolean} [animate=false] - If true, types the summary character
   *   by character; otherwise sets it instantly.
   */
  async _updateSummary(animate = false, force = false) {
    this._summaryRuns += 1;
    try {
      await this._runSummaryUpdate(animate, force);
    } finally {
      this._summaryRuns -= 1;
    }
  }

  /** {@link _updateSummary}'s work. */
  async _runSummaryUpdate(animate, force) {
    const fallbackText = this._composeSummary();
    if (!this._latestMetrics) {
      this._setSummaryText(fallbackText, animate);
      return;
    }
    if (!force && !this._summaryDirty) return;
    if (this.summaryPolicy.canRequest?.() === false) return;

    const revision = this._summaryRevision;
    // The place lookups below are paid Google requests made only to feed the
    // AI summary, so a server without one must not be asked to make them.
    if (!(await this._summaryAvailable())) {
      if (revision !== this._summaryRevision) return;
      this._summaryDirty = false;
      this._setSummaryText(fallbackText, animate);
      return;
    }
    if (revision !== this._summaryRevision) return;
    // Every caller invokes this as `void this._updateSummary(...)`, so nothing
    // owns the returned promise — a rejection escaping from here lands as an
    // unhandled rejection in the console. Building the context walks the live
    // scene (the view-target pick, the layer roster), so it belongs INSIDE a
    // guard rather than in front of one. A summary we cannot build is a
    // fallback line, not a crash.
    let context;
    try {
      context = await this._summaryContext();
    } catch (error) {
      console.warn('[HUD] summary context unavailable:', error);
      // Left dirty on purpose: the next periodic tick retries instead of
      // sticking on the fallback line for the rest of the session. The
      // fallback was composed for this view; a moved camera keeps its own.
      if (revision === this._summaryRevision)
        this._setSummaryText(fallbackText, animate);
      return;
    }
    if (revision !== this._summaryRevision) return;
    // Without a place label the model invents a place: show the plain line.
    const described = [
      context.placeLabels,
      context.streetLabels,
      context.nearbyPlaceLabels,
    ].some((list) => list?.length);
    if (!described) {
      this._summaryDirty = false;
      this._setSummaryText(fallbackText, false);
      return;
    }
    const signature = JSON.stringify(context);
    if (!force && signature === this._lastSummarySignature) {
      this._summaryDirty = false;
      // A settle painted the fallback line over the reply this context
      // already has; reused place labels make that common, so restore it.
      // The warning is the current one: layer states are not in a
      // non-English signature.
      if (this._lastSummaryReply)
        this._setSummaryText(
          aiSummaryLine(this._lastSummaryReply, context.warning),
        );
      return;
    }
    if (this._summaryRequest) return;

    if (force) this._setSummaryText(fallbackText, false);
    this._summaryDirty = false;
    this._lastSummarySignature = signature;
    this._lastSummaryReply = null;
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 5000);
    this._summaryRequest = controller;
    try {
      this.summaryPolicy.onRequest?.();
      const response = await this.summaryService.summarize(context, {
        signal: controller.signal,
      });
      const data = response.data;
      if (revision !== this._summaryRevision) return;
      if (isHudSummaryUnconfigured(response.status, data)) {
        this._summaryUnconfigured = true;
        this._setSummaryText(fallbackText, animate);
        return;
      }
      if (!response.ok || !data?.summary) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      if (
        hudSummaryMatchesProvenance(data, context.feedProvenance) &&
        !hudSummaryHasEnglish(
          data.summary,
          context.locale,
          summaryForbiddenWords(context),
        )
      ) {
        this._lastSummaryReply = data.summary;
      }
      // The warning is the HUD's own translated state, not the model's words.
      this._setSummaryText(
        this._lastSummaryReply
          ? aiSummaryLine(this._lastSummaryReply, context.warning)
          : fallbackText,
        animate,
      );
    } catch (error) {
      // The 5 s timeout is a failure like any other; a move's abort (or
      // destroy's) is not.
      const moved = revision !== this._summaryRevision;
      if (error?.name !== 'AbortError' || timedOut) {
        console.warn('[HUD] AI summary unavailable:', error);
        // Invalidate the committed signature so the next periodic tick
        // retries instead of sticking on the fallback line forever.
        this._lastSummarySignature = null;
        this._summaryDirty = true;
      }
      if (!moved) this._setSummaryText(fallbackText, animate);
    } finally {
      window.clearTimeout(timeout);
      if (this._summaryRequest === controller) this._summaryRequest = null;
      // A request whose answer was dropped (aborted by a move, or a reply
      // that came back after one) committed a signature it never painted;
      // forget it, or the next tick over the same place would skip asking.
      if (revision !== this._summaryRevision) this._lastSummarySignature = null;
    }
  }

  _setSummaryText(text, animate) {
    // Nothing types out off screen: the text is there when the view is back.
    if (animate && this._displayed) {
      this._typeSummary(text);
      return;
    }
    // A plain paint replaces any reply still typing.
    this._stopSummaryTyping();
    this._present({ summary: text });
  }

  /**
   * False once the summary service reports no AI summary: by its capability
   * probe, when it has one, or by a deliberate unconfigured reply. Unknown
   * stays available, as before.
   */
  async _summaryAvailable() {
    if (this._summaryUnconfigured) return false;
    try {
      if ((await this.summaryService?.configured?.()) === false)
        this._summaryUnconfigured = true;
    } catch {
      /* an unanswered probe leaves the summary as it was */
    }
    return !this._summaryUnconfigured;
  }

  async _summaryContext() {
    const revision = this._summaryRevision;
    const labels = await getBasemapLabelContext(this.viewer, this.placeSearch, {
      ...this.basemapContext,
      previous: this._placeLabels,
      camera: this._camera,
    });
    // A slower build for a view the camera has left must not replace the
    // newer view's lookup.
    if (revision === this._summaryRevision) this._placeLabels = labels;
    const locale = getLocale();
    const layerContext = hudSummaryLayerContext(
      this._dataManager?.getAll?.() || [],
    );
    let wikipediaArticles = [];
    if (
      !this._summaryUnconfigured &&
      this._latestMetrics &&
      this.wikipediaService?.fetchNearby
    ) {
      let timeoutSignal;
      let timeoutId;
      if (typeof AbortSignal?.timeout === 'function') {
        timeoutSignal = AbortSignal.timeout(3000);
      } else {
        const timeoutController = new AbortController();
        timeoutId = setTimeout(() => timeoutController.abort(), 3000);
        timeoutSignal = timeoutController.signal;
      }
      try {
        const hits = await this.wikipediaService.fetchNearby({
          latitude: this._latestMetrics.latDeg,
          longitude: this._latestMetrics.lonDeg,
          radius: 10000,
          limit: 3,
          signal: timeoutSignal,
        });
        if (Array.isArray(hits)) {
          wikipediaArticles = hits.map((entry) => entry.title).filter(Boolean);
        }
      } catch {
        // Non-fatal fallback (timeout, network, or geosearch unavailable)
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    }
    // Outside English a layer's state id is left out: the model echoes it,
    // and `overall` already carries the state.
    const named = ({ feedState, ...layer }) => ({
      ...layer,
      name: localizeLayerName(layer.name),
      ...(locale === 'en' && { feedState }),
    });
    const { feedProvenance } = layerContext;
    const context = {
      locale,
      placeLabels: labels.placeLabels,
      streetLabels: labels.streetLabels,
      nearbyPlaceLabels: labels.nearbyPlaceLabels,
      wikipediaArticles,
      // The model sees only the layer names the user sees. The English note
      // goes too: a small model copies its words. `overall` stays the id.
      enabledLayerLabels:
        layerContext.enabledLayerLabels.map(localizeLayerName),
      enabledLayers: layerContext.enabledLayers.map(named),
      feedProvenance: {
        ...feedProvenance,
        layers: feedProvenance.layers.map(named),
        note: locale === 'en' ? feedProvenance.note : undefined,
      },
    };
    // Not sent and not part of the signature: the line's own warning, taken
    // before the layer states are left out, and the English names and ids of
    // translated layers, which a reply in another language must not echo.
    Object.defineProperties(context, {
      warning: { value: provenanceTag(feedProvenance) },
      englishLayerWords: {
        value: layerContext.enabledLayers
          .filter(({ name }) => localizeLayerName(name) !== name)
          .flatMap(({ name, id }) => [name, id].filter(Boolean)),
      },
    });
    return context;
  }

  _markSummaryDirty() {
    this._summaryDirty = true;
    this._summaryRevision++;
  }

  // ── Public API ──────────────────────────

  /**
   * React to a shader-style change. Updates the HUD color scheme (via CSS
   * custom properties), refreshes the optical channel readout, and auto-shows
   * or hides the overlay when in auto mode.
   * @param {string} styleName - Active style key (e.g. `'surveillance'`,
   *   `'thermal'`, `'retro'`, `'normal'`, `'noir'`, `'anime'`).
   */
  onStyleChange(styleName) {
    this._currentStyle = styleName;

    const colors = HUD_COLORS[styleName] || HUD_COLORS._default;
    const patch = {
      colors: {
        '--hud-color': colors.main,
        '--hud-glow': colors.glow,
        '--hud-border': colors.border,
      },
    };
    if (this._displayed) {
      patch.summary = this._composeStatusLine();
    }
    this._present(patch);

    // Auto show/hide
    if (this._autoMode) {
      if (MILITARY_STYLES.has(styleName)) {
        this.show();
      } else {
        this.hide();
      }
    }
  }

  /**
   * Update the active basemap stack identifier (`'photoreal'`, `'esri-imagery'`,
   * `'osm'`, etc.) and refresh Line 2 when visible.
   * @param {string} stackId
   */
  setMapStack(stackId) {
    const next = String(stackId || '').trim() || 'photoreal';
    if (next === this._mapStackId) return;
    this._mapStackId = next;
    if (this._destroyed || !this._displayed) return;
    this._present({ summary: this._composeStatusLine() });
  }

  /** Make the HUD visible and immediately refresh all readouts. */
  show() {
    this._visible = true;
    this._present({ active: true });
    if (this._displayed) this._refreshShown();
    else this._unseen.show = true;
  }

  /** Readouts for a HUD just shown. */
  _refreshShown() {
    this._updateCameraData(); // immediate update
  }

  /**
   * Whether the HUD's view is on screen. A stylesheet can give the view
   * `display: none`, or the view can be unmounted; until it is displayed
   * again no timer runs and only the view's own attributes
   * ({@link HUD_FRAME_KEYS}) are published. Then the timers start again and
   * current readouts show at once.
   * @param {boolean} displayed
   */
  setDisplayed(displayed) {
    displayed = Boolean(displayed);
    if (this._destroyed || displayed === this._displayed) return;
    this._displayed = displayed;
    if (!displayed) {
      this._stopTimers();
      this._slewTracker.reset();
      return;
    }
    const { settle, show } = this._unseen;
    this._unseen = { settle: false, show: false };
    this._startTimers();
    // Publishes the whole view: what changed while it was not displayed.
    this._present({
      timestamp: this._formatUTC(),
      summary: this._composeStatusLine(),
    });
    if (settle) this._settle();
    if (show && this._visible) this._refreshShown();
    else if (!settle && this._visible) this._updateCameraData();
  }

  /** Hide the HUD overlay. */
  hide() {
    this._visible = false;
    this._present({ active: false });
  }

  /** Toggle HUD visibility and disable auto-mode (user override). */
  toggle() {
    if (this._visible) {
      this._autoMode = false; // user override
      this.hide();
    } else {
      this._autoMode = false;
      this.show();
    }
  }

  /**
   * Explicit HUD mode control for scene/recording playback.
   * @param {'auto'|'on'|'off'} mode - `'auto'` re-enables style-driven
   *   show/hide; `'on'`/`'off'` force visibility and disable auto-mode.
   */
  setMode(mode) {
    if (mode === 'auto') {
      this._autoMode = true;
      this.onStyleChange(this._currentStyle);
      return;
    }

    this._autoMode = false;
    if (mode === 'on') this.show();
    else this.hide();
  }

  /**
   * Switch the HUD layout variant. Falls back to `'tactical'` if the
   * name is unrecognized.
   * @param {string} variantName - One of `'tactical'`, `'minimal'`.
   */
  setVariant(variantName) {
    this._variant = normalizeHudLayout(variantName);
    this._present({ variant: this._variant });
  }

  /**
   * @returns {string} The current HUD layout variant name.
   */
  getVariant() {
    return this._variant;
  }

  /**
   * Switch the HUD visual style theme and persist the selection.
   * @param {string} styleName - One of `'dual-reg'`, `'vault'`, `'dual-bezel'`, `'classic'`.
   * @returns {string} The normalized HUD style.
   */
  setHudStyle(styleName) {
    this._hudStyle = saveHudStyle(styleName);
    this._present({ style: this._hudStyle });
    return this._hudStyle;
  }

  /**
   * @returns {string} The current HUD visual style name.
   */
  getHudStyle() {
    return this._hudStyle;
  }

  /**
   * Set or clear optional host-supplied two-tone identity (`tier // @HANDLE`)
   * without DOM/CSS workarounds. Passing null restores Core's default
   * `ALL-SOURCE // OSINT` header with universal amber accent ON.
   * @param {{classification?: string|null, system?: string|null, accent?: boolean}|null} [identity]
   */
  setIdentity(identity = null) {
    this._identity = normalizeHudIdentity(identity);
    const idParts = formatHudIdentityParts(this._identity);
    this._present({
      classification: idParts.tier,
      system: idParts.handle,
      identityAccent: this._identity.accent,
    });
  }

  /**
   * @returns {{classification: string, system: string|null, accent: boolean}}
   */
  getIdentity() {
    const idParts = formatHudIdentityParts(this._identity);
    return {
      classification: formatHudClearanceLine(this._identity),
      system: idParts.handle,
      accent: this._identity.accent,
    };
  }

  /**
   * Toggle recording tally state on the HUD (`REC` blinking dot vs live/replay).
   * @param {boolean} active
   */
  setRecording(active) {
    const next = Boolean(active);
    if (next === this._recording) return;
    this._recording = next;
    this._recBlinkState = true;
    this._syncTimeState();
  }

  /**
   * @returns {'auto'|'on'|'off'} Current HUD mode — `'auto'` when style-driven
   *   show/hide is active, otherwise the explicit visibility override.
   */
  getMode() {
    if (this._autoMode) return 'auto';
    return this._visible ? 'on' : 'off';
  }

  /** @returns {boolean} Whether the HUD is currently visible. */
  get visible() {
    return this._visible;
  }

  attachDataManager(dataManager) {
    if (this._dataManagerUnsubscribe) {
      this._dataManagerUnsubscribe();
      this._dataManagerUnsubscribe = null;
    }
    this._dataManager = dataManager || null;
    if (typeof this._dataManager?.subscribe === 'function') {
      this._dataManagerUnsubscribe = this._dataManager.subscribe((change) => {
        if (
          [
            'visibility',
            'visibility-transition',
            'refresh',
            'refresh-transition',
            'refresh-failed',
            'refresh-cancelled',
          ].includes(change?.type) &&
          this._displayed
        ) {
          this._present({ summary: this._composeStatusLine() });
        }
      });
    }
    if (this._displayed && !this._destroyed && this._view) {
      this._present({ summary: this._composeStatusLine() });
    }
  }

  /** Tear down all running intervals and listeners. Call when discarding the HUD instance. */
  destroy() {
    this._destroyed = true;
    this._stopTimers();
    for (const off of this._offCamera.splice(0)) off();
    this._dataManagerUnsubscribe?.();
    this._clockUnsubscribe?.();
    this._vesselUnsubscribe?.();
    this._followUnsubscribe?.();
    this._mapStackUnsubscribe?.();
    this._offLocale();
  }
}
