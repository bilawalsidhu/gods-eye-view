/**
 * Recent Imagery lists Sentinel-2 L2A at 10 m from Earth Search, HLS at
 * 30 m and VIIRS at 250 m. The DETAIL switch selects the coarsest source.
 * A COG worker drapes Sentinel-2 days. Box changes trigger catalog searches.
 *
 * The mode is explicit. IMAGE shows one pinned day (slot `a`); VS BASEMAP
 * swipes that day (left) against the basemap (right); A / B swipes day `a`
 * (left) against day `b` (right). While the mode's slot is empty the focused
 * day previews in it. Two draped layers at most. IMAGE drapes on whatever map
 * is on, Google 3D included. The swipes borrow the Esri surface on Google 3D,
 * and keep it: a manual switch back to Google 3D while a swipe is shown is
 * answered with a new lease; the map controller's own fallback to Google 3D
 * is not, so a failing Esri map is never retried in a loop.
 */
import {
  ARCHIVE_SATELLITES,
  ARCHIVE_SATELLITE_IDS,
} from '../../data/archiveSatellites.js';
import { CMR_PAGE_SIZE, searchHls } from './catalog.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';
import {
  CATALOG_DAYS,
  PRODUCTS,
  boxCentre,
  boxForSite,
  boxFromPin,
  boxFromDegrees,
  boxesOverlap,
  pointBoxMatches,
  boxKey,
  boxSideKm,
  candidateAtPoint,
  dayTime,
  dequantizeBox,
  boxViewFrame,
  fitCentreLat,
  fitViewHeightM,
  formatCandidateReadout,
  mergeCandidates,
  hlsDaysOver,
  parseCandidateKey,
  timeOf,
  quantizeBox,
  rankLatest,
  utcDay,
  validateBox,
  sizeRefusal,
  tenMetreAllowed,
  SLOT_IDS,
  clampUnit,
  MAX_CLOUD_STEPS,
  maxCloudPercent,
  withinMaxCloud,
  LOOKBACK_DAYS,
  lookbackWindow,
  olderClearDays,
  olderDaysToMeasure,
  siteCloudPct,
  siteKeyOf,
  daysBetween,
  isBuiltInProduct,
  productKeys,
} from './model.js';
import { msg, t } from '../../i18n/index.js';
import { imageryExtensions } from '../../data/imageryExtensions.js';
import { defaultDisplay, displayFor, displaysFor } from './displays.js';
import { exportGeometry } from './cogTiles.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import {
  READOUT_WORDS,
  daysShown,
  displayDay,
  displayMetres,
} from './display.js';
import { canvasOf, findCamera, findGlobe } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { heightsOf } from '../../queries/heights.js';

/**
 * Quiet time after the last arrow key before the focused day previews, so a
 * burst of key presses drapes only the day it lands on.
 */
export const FOCUS_DEBOUNCE_MS = 250;
const DAY_MS = 86_400_000;
/** Context's clear-day read takes one Earth Search page (stac.js PAGE_SIZE). */
const CLEAR_DAY_S2_ITEMS = 100;

/** Quiet time after the last divider move before the split is published. */
export const SPLIT_PUBLISH_MS = 400;

/** The three modes, in share-link order (`m` = index). */
export const MODES = Object.freeze(['image', 'basemap', 'ab']);

/** Visibility origins that bring the layer back as it was: leaving Contacts. */
const RESUME_ORIGINS = new Set(['context-restore', 'context-intent-replay']);

// Kept English in the snapshot (AI tools read it); the card translates them.
const COMPARISON_IN_USE = msg('Comparison in use by another scene');
/** The lease policy of the swipes (`wantedPolicy`). */
const ESRI_POLICY = 'esri-if-photoreal';
const COMPARISON_UNAVAILABLE = msg('Esri map unavailable · no swipe');
const COMPARISON_NEEDS_GLOBE = msg('Swipe needs a globe map');
const ESRI_KEPT = msg('Imagery stays on Esri · CLEAR to use Google 3D');
const SITE_CENTRED = msg(
  'Site is larger than one box covers · showing its centre',
);
const NO_OUTLINE = msg('That outline cannot anchor a box');
/** ZOOM IN's flight time, in seconds. */
const ZOOM_FIT_SECONDS = 1.2;
const DEFAULT_SPLIT = 0.5;
const BOX_EDGES = ['west', 'south', 'east', 'north'];
const OTHER_SLOT = { a: 'b', b: 'a' };
/** What each imagery kind keeps of its own while another kind is on screen. */
/** Play's pace on the time strip of an hour of frames. */
const PLAY_STEP_MS = 1000;
/** Ticks play waits on an hour still being probed before passing it over. */
const PLAY_WAIT_TICKS = 3;

const KIND_VIEW_KEYS = Object.freeze([
  'a',
  'b',
  'mode',
  'split',
  'satellite',
  'show',
]);
const KIND_VIEW_DEFAULTS = Object.freeze({
  a: null,
  b: null,
  mode: 0,
  split: 50,
  satellite: 'any',
  show: '',
});
/** Optical, then the kinds an app registered. */
const kindIds = () => ['optical', ...imageryExtensions().kinds];

/**
 * The satellite filter from a param: 'any', one ARCHIVE_SATELLITES id, ids
 * joined by commas, or a list of ids. Returns the ids in display order ([]
 * for Any), or null when any id is unknown: the filter then stays as it is.
 * @param {unknown} value
 * @returns {string[] | null}
 */
function satellitePicks(value) {
  if (value === 'any') return [];
  const ids = Array.isArray(value)
    ? value
    : typeof value === 'string' && value
      ? value.split(',')
      : null;
  if (!ids || !ids.every((id) => Object.hasOwn(ARCHIVE_SATELLITES, id)))
    return null;
  return ARCHIVE_SATELLITE_IDS.filter((id) => ids.includes(id));
}

/** The filter as a param: 'any', or the ids joined by commas. */
const satelliteParam = (ids) => (ids.length ? ids.join(',') : 'any');

/** Whether a day was taken by one of `ids`; any day when there are none. */
const takenBy = (candidate, ids) =>
  !ids.length || ids.some((id) => Boolean(candidate?.satellites?.includes(id)));

const TIER_SOURCES = Object.freeze({
  '10m': Object.freeze({ hls: false, viirs: false }),
  '30m': Object.freeze({ hls: true, viirs: false }),
  '250m': Object.freeze({ hls: true, viirs: true }),
});

const DETAIL_TIERS = Object.freeze(Object.keys(TIER_SOURCES));
const SOURCE_IDS = Object.freeze(['s2', 'hls', 'viirs']);
const SOURCE_SETS = Object.freeze([
  'hls',
  'viirs',
  's2+viirs',
  'hls+viirs',
  'none',
]);

const boxSignature = (box) =>
  box ? BOX_EDGES.map((edge) => Number(box[edge]).toFixed(6)).join(',') : '';
const sourceOf = (product) => PRODUCTS[product]?.source || null;

/**
 * The day before which a capped catalog answer may miss days: the newest of
 * its capped collections' oldest listed days, or null when it names none.
 * @param {{ candidates?: Array<object>, truncatedProducts?: string[] } | null} result
 * @returns {string | null}
 */
function cappedFrom(result) {
  let from = null;
  for (const product of result?.truncatedProducts ?? []) {
    let oldest = null;
    for (const c of result.candidates ?? [])
      if (c.product === product && (!oldest || c.day < oldest)) oldest = c.day;
    if (oldest && (!from || oldest > from)) from = oldest;
  }
  return from;
}

const modeFrom = (value) =>
  MODES.includes(value)
    ? value
    : Number.isInteger(Number(value)) && value !== '' && value !== null
      ? MODES[Number(value)] || null
      : null;

/** How long a flight waits for the terrain under a site not loaded yet. */
const GROUND_WAIT_MS = 2000;
/** The clear-day rule's bar, as rankLatest's default. */
const CLEAR_CLOUD = 20;
/** How long START HERE waits for the newest 10 m days' cloud over the box. */
const SITE_WAIT_MS = 3000;
const SITE_UNKNOWN = Object.freeze({
  status: 'unknown',
  cloudPct: null,
  snowPct: null,
});
/** Stands in when no site cloud loader is supplied: nothing is measured. */
const NO_SITE_CLOUD = Object.freeze({
  get: () => SITE_UNKNOWN,
  request() {},
  retain() {},
  reset() {},
  subscribe: () => () => {},
  destroy() {},
});
/** Added when the ground stays unknown: above any town (El Alto, ~4,100 m). */
const UNKNOWN_GROUND_M = 4500;

/**
 * The terrain height under `point`: sampled at its finest (at most
 * `GROUND_WAIT_MS`), else from the tiles already loaded; null when neither
 * answers. Terrain only: the drawn surface answers from the screen, and a
 * site far from the view is not on it.
 * @param {object} viewer
 * @param {{ lon: number, lat: number }} point
 * @returns {Promise<number | null>}
 */
async function groundUnder(viewer, point) {
  try {
    const heights = heightsOf(viewer);
    let timer = 0;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve([null]), GROUND_WAIT_MS);
    });
    const [sampled] = await Promise.race([
      heights.batch([point], { against: 'terrain' }).catch(() => [null]),
      late,
    ]).finally(() => clearTimeout(timer));
    const ground = Number.isFinite(sampled)
      ? sampled
      : heights.now(point, { against: 'terrain' });
    return Number.isFinite(ground) ? ground : null;
  } catch {
    return null;
  }
}

/**
 * Create the layer. tenMetre indicates that the catalog can draw 10 m days
 * through a COG client and defaults to whether the catalog has search.
 * @param {{ catalog?: { search?: Function, searchHls?: Function }, tenMetre?: boolean, renderer: object, thumbnails: object, host?: Function, globeOf?: Function, groundOf?: Function, now?: () => Date, setTimeoutImpl?: Function, clearTimeoutImpl?: Function }} options
 */
export function createRecentImageryLayer({
  catalog = { searchHls },
  tenMetre = typeof catalog?.search === 'function',
  renderer,
  thumbnails,
  siteCloud = NO_SITE_CLOUD,
  host = resolveImageryHost,
  globeOf = findGlobe,
  groundOf = groundUnder,
  now = () => new Date(),
  setTimeoutImpl = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutImpl = (id) => globalThis.clearTimeout(id),
} = {}) {
  let _viewer = null;
  let _tileset = null;
  let _mapStackController = null;
  let _dataManager = null;
  let _enabled = false;
  let _destroyed = false;
  let _applyingParams = false;
  // True while a share restore moves the box: nothing is published as the
  // recipient's own choice.
  let _passiveFollow = false;

  let _box = null;
  /** Who set the box since the last disable: `user`, or a `setParams` origin; null for an older box. */
  let _boxOrigin = null;
  /** The refusal notice; persists until the next successful box. */
  let _boxError = null;
  /** Where ZOOM IN flies for an oversized box or view (degrees), or null. */
  let _refusalTarget = null;
  let _candidates = [];
  /** The Max cloud limit in percent, or null for Any. */
  let _maxCloud = null;
  /** The ticked satellites, ARCHIVE_SATELLITES ids in display order; none is Any. */
  let _satellites = [];
  /** The imagery kind on screen: optical, or one an app registered. */
  let _kind = 'optical';
  /** The display preset on screen; '' is the kind's own default view. */
  let _show = '';
  /** Each other kind's pins and settings, kept while it is off screen. */
  let _byKind = {};
  let _truncated = false;
  /**
   * The catalog is read newest first, so a capped read may leave out days
   * before this one: the newest of the capped collections' oldest days.
   */
  let _truncatedFrom = null;
  /** The final answer's Sentinel-2 cutoff: days on or before it may be missing. */
  let _s2Cutoff = null;
  /** The catalog window's final answer for this box has landed. */
  let _answered = false;
  let _catalogErrors = [];
  /**
   * The search before the catalog window, for a box with no clear day in it:
   * 'none' | 'searching' | 'done' | 'failed' | 'incomplete' (the 30-day
   * answer failed, was capped or cut off) | 'skipped' (no optical source).
   */
  let _lookbackState = 'none';
  let _lookbackAbort = null;
  /** The last look-back answer, so a Max cloud change filters it again. */
  let _lookbackAnswer = null;
  /** Searches for pinned days from before the catalog window, by key. */
  const _pinSearches = new Map();
  let _catalogError = null;
  let _searching = false;
  let _searchAbort = null;
  /** Whether the latest search asked for Sentinel-2. */
  let _searchS2 = false;
  let _s2Found = false;
  /** Whether the latest search asked the NASA catalogs. */
  let _searchNasa = false;
  /** Whether the listed days include the NASA catalogs' answer. */
  let _nasaListed = false;
  let _lastUpdate = null;

  const s2Supported =
    Boolean(tenMetre) && typeof catalog?.search === 'function';
  const tenMetreBox = () =>
    s2Supported && Boolean(_box) && tenMetreAllowed(_box);
  const optical = () => _kind === 'optical';
  const s2Eligible = () => optical() && _sources.s2 && tenMetreBox();
  /** Optical products an app registered (searched next to Core's own). */
  const registeredOptical = () =>
    productKeys('optical').filter((key) => !isBuiltInProduct(key));
  /**
   * Whether the NASA catalogs are asked: always for a registered kind, and
   * for optical when an app registered optical products of its own.
   */
  const nasaWanted = () =>
    !optical() ||
    _sources.hls ||
    _sources.viirs ||
    registeredOptical().length > 0;
  /**
   * The products a search asks for: a registered kind's own; for optical,
   * Core's as the sources say plus any registered optical ones; undefined
   * leaves Core's optical defaults to the catalog.
   */
  const searchProducts = () => {
    if (!optical()) return productKeys(_kind);
    const extra = registeredOptical();
    if (!extra.length) return undefined;
    return [
      'S2',
      ...(_sources.hls ? ['S30', 'L30'] : []),
      ...(_sources.viirs ? ['VIIRS'] : []),
      ...extra,
    ];
  };
  const kindList = () => {
    const ids = kindIds();
    if (ids.length < 2) return [];
    const labels = imageryExtensions().kindLabels;
    return ids.map((id) => ({
      id,
      label: id === 'optical' ? msg('Optical') : (labels[id] ?? id),
    }));
  };
  /**
   * A preset id as kept: '' for the kind's default (links stay short), the
   * id for another of the kind's presets, undefined for anything else.
   */
  const showFor = (kind, id) => {
    if (id === '' || id === defaultDisplay(kind)?.id) return '';
    return displaysFor(kind).some((display) => display.id === id)
      ? id
      : undefined;
  };
  /** The kind on screen's own pins and settings, in link form. */
  const kindView = () => ({
    a: _assigned.a,
    b: _assigned.b,
    mode: MODES.indexOf(_mode),
    split: Math.round(_split * 100),
    satellite: satelliteParam(_satellites),
    show: _show,
  });
  const tiers = DETAIL_TIERS.filter((tier) => tier !== '10m' || s2Supported);
  const search =
    typeof catalog?.search === 'function'
      ? (q) => catalog.search(q)
      : (q) => catalog.searchHls(q);
  const tierSources = (tier) => ({ s2: s2Supported, ...TIER_SOURCES[tier] });
  // Detail tiers switch Core's optical sources; a registered product's
  // source (another kind's, say) is always on.
  const _sources = {
    ...Object.fromEntries(
      productKeys()
        .filter((key) => !isBuiltInProduct(key))
        .map((key) => [PRODUCTS[key].source, true]),
    ),
    ...tierSources('30m'),
  };
  const tierOf = () =>
    tiers.find((tier) =>
      Object.entries(tierSources(tier)).every(
        ([key, on]) => _sources[key] === on,
      ),
    ) ?? null;
  const sourceSet = () =>
    SOURCE_IDS.filter((id) => _sources[id]).join('+') || 'none';
  const applyTier = (tier) => applySources(tierSources(tier));
  let _detailManual = false;
  const preferTenMetre = () => !_detailManual && tenMetreBox();
  let _showUnavailable = false;
  let _focusKey = null;
  /** Focus the strip set while START HERE waited; the first pick may move it. */
  let _waitFocusKey = null;
  let _visible = { first: 0, last: 5 };

  let _mode = 'image';
  const _assigned = { a: null, b: null };
  /** The focused day shown while the mode's slot is empty. */
  let _previewKey = null;
  /** A preview armed by the arrow-key debounce: `{ key }`, key may be null. */
  let _pending = null;
  let _pendingTimer = null;
  /** A focused day still being probed: it previews once present. */
  let _followKey = null;
  /** The automatic day was empty and a user pick has first claim on its slot. */
  let _handoverDeferred = false;
  let _auto = null;
  /** A dismissed or clicked preview stays put when more results arrive. */
  let _autoHeld = false;
  let _notice = null;
  let _split = DEFAULT_SPLIT;
  /** Where `flyToBox` put the box's centre across the canvas (0..1). */
  let _framed = null;
  let _splitFromLink = false;
  let _splitTimer = null;
  /** Each hour's open step by its key: minutes into it, 0 when unset. */
  const _frameMinutes = new Map();
  /** A strip or play pick waiting on its hour's probe: `{ key, minute }`. */
  let _frameWait = null;
  /** Play's position, apart from what is drawn: `{ key, minute }` or null. */
  let _playAt = null;
  /** Ticks play has waited on `_frameWait`; past PLAY_WAIT_TICKS it moves on. */
  let _playWaits = 0;
  /** Play's armed timer; null when the time strip is not playing. */
  let _playTimer = null;
  let _swipeKind = 'none';
  /**
   * SWAP: the two sides of the divider traded (A right and B left, or the
   * image right of the basemap). Session-only: the share link never carries
   * it, and every new comparison starts unswapped.
   */
  let _swapped = false;
  let _alpha = 1;
  /** Sentinel-2's cloud map hatched over the shown days (Show clouds). */
  let _showClouds = false;

  let _lease = null;
  /** The switch policy the lease was taken under (`wantedPolicy()`). */
  let _leasePolicy = null;
  let _leaseFromPhotoreal = false;
  /** The stack the lease switched to, once ready. */
  let _leaseStackId = null;
  /** The controller's switch generation right after the lease was taken. */
  let _leaseGeneration = null;
  /** The last switch generation answered with a new lease. */
  let _keptGeneration = null;
  /**
   * The lease was let go because the map controller fell back to Google 3D
   * on its own; the next manual switch to Google 3D may take Esri again.
   */
  let _droppedByFallback = false;
  let _releasing = null;
  let _comparisonReady = false;
  let _comparisonError = null;
  let _hostInfo = { collection: null, kind: 'none' };

  let _toolActive = false;
  let _toolHandler = null;
  /** @type {{ invalidate: () => void } | null} the panels' handle, from init */
  let _panel = null;
  // What changed since the readout last looked (`takePanelChanges`).
  const _panelChanges = new Set();
  let _unsubscribeThumbnails = null;
  let _unsubscribeMap = null;
  let _unsubscribeSiteCloud = null;
  let _siteWaitTimer = null;
  /** The wait for START HERE's measurements has ended for this answer. */
  let _siteWaitOver = false;
  /** Whether the window held a clear day when the look-back was last decided. */
  let _windowClear = null;
  const _listeners = new Set();

  const candidateFor = (key) =>
    (key && _candidates.find((candidate) => candidate.key === key)) || null;
  /**
   * Auto detail is Sentinel-2 at 10 m and Landsat at 30 m: an HLS S30 day
   * (Sentinel-2 at 30 m) stays out while the 10 m day of the same date is
   * listed, unless pinned. A chosen Detail keeps both, and a date the 10 m
   * search has not listed (loading, failed, over its size limit) keeps S30.
   */
  let _tenMetreDays = { from: null, days: new Set() };
  const tenMetreDays = () => {
    if (_tenMetreDays.from !== _candidates)
      _tenMetreDays = {
        from: _candidates,
        days: new Set(
          _candidates.filter((c) => c.product === 'S2').map((c) => c.day),
        ),
      };
    return _tenMetreDays.days;
  };
  const tenMetreCopy = (candidate) =>
    candidate.product === 'S30' &&
    !_detailManual &&
    _sources.s2 &&
    tenMetreDays().has(candidate.day) &&
    candidate.key !== _assigned.a &&
    candidate.key !== _assigned.b;
  const sourceOn = (candidate) =>
    Boolean(candidate && _sources[sourceOf(candidate.product)]) &&
    !tenMetreCopy(candidate);

  // A retry can change the scenes even on a day hidden by the previous probe.
  const thumbnailFor = (candidate) => thumbnails.get(candidate.key, candidate);

  /** The thumbnail's Data-Present answer is the only proof a day has pixels. */
  const availability = (candidate) => {
    const status = thumbnailFor(candidate)?.status;
    return status === 'empty' || status === 'present'
      ? status
      : candidate.availability;
  };
  /** A 10 m day's measurement for the current box. */
  const siteOf = (candidate) =>
    PRODUCTS[candidate?.product]?.cog
      ? siteCloud.get(candidate.key)
      : SITE_UNKNOWN;
  /** A day whose mask could not be read, or has none. */
  const siteFailed = (candidate) => {
    const { status } = siteOf(candidate);
    return status === 'error' || status === 'none';
  };
  /**
   * The day with its cloud over the box, once measured; an HLS S30 day takes
   * its Sentinel-2 overpass's figure.
   */
  const withSite = (candidate) => {
    const key = siteKeyOf(candidate);
    const state = key ? siteCloud.get(key) : SITE_UNKNOWN;
    return state.status === 'measured'
      ? {
          ...candidate,
          siteCloud: { cloudPct: state.cloudPct, snowPct: state.snowPct },
        }
      : candidate;
  };
  /**
   * The listed 10 m day whose cloud map a day shows: itself, or an HLS S30
   * day's Sentinel-2 overpass. Null for a day with no cloud map.
   */
  const cloudMapDay = (candidate) => {
    if (siteCloud === NO_SITE_CLOUD) return null;
    const day = candidateFor(siteKeyOf(candidate));
    return PRODUCTS[day?.product]?.cog ? day : null;
  };
  /** The mask hatched over a shown day while clouds are shown, else null. */
  const cloudsOver = (candidate) => {
    const day = _showClouds ? cloudMapDay(candidate) : null;
    return day ? (siteCloud.get(day.key).mask ?? null) : null;
  };
  /** While clouds are shown, a shown day's cloud map is measured first. */
  const measureShownClouds = (candidate) => {
    const day = _showClouds && _box ? cloudMapDay(candidate) : null;
    const status = day ? siteCloud.get(day.key).status : null;
    if (status === 'unknown' || status === 'loading')
      siteCloud.request(day, _box, 0);
  };
  const withAvailability = (candidate) => ({
    ...withSite(candidate),
    availability: availability(candidate),
  });
  const drapable = (candidate) =>
    sourceOn(candidate) && availability(candidate) === 'present';
  /**
   * A Sentinel-2 day whose preview failed: START HERE passes it over, as a
   * worker that cannot draw the preview may not draw its tiles either. It
   * stays listed and can still be picked.
   */
  const previewFailed = (candidate) =>
    (Boolean(PRODUCTS[candidate?.product]?.cog) ||
      Number.isInteger(candidate?.hour)) &&
    thumbnailFor(candidate)?.status === 'error';

  /** Any satellite, or a day one of the ticked ones took. */
  const satelliteOn = (candidate) => takenBy(candidate, _satellites);
  /**
   * Under the Max cloud limit (cloud over the box where measured) and taken
   * by the satellite filter, or pinned: a filter never takes a pick away.
   */
  const filterListed = (candidate) =>
    (withinMaxCloud(withSite(candidate), _maxCloud) &&
      satelliteOn(candidate)) ||
    candidate.key === _assigned.a ||
    candidate.key === _assigned.b;
  const sourcedCandidates = () =>
    _candidates.filter((c) => sourceOn(c) && filterListed(c));
  /** Minus confirmed-empty days unless asked for. */
  const withoutEmpty = (list) =>
    _showUnavailable ? list : list.filter((c) => availability(c) !== 'empty');
  /** Source-on candidates under the cloud limit, minus confirmed-empty days. */
  const stripList = () => withoutEmpty(sourcedCandidates());
  const focusIndexIn = (list) =>
    _focusKey ? list.findIndex((candidate) => candidate.key === _focusKey) : -1;

  /** The slot a pinned day occupies in the current mode, if any. */
  const activeSlotOf = (key) =>
    !key
      ? null
      : key === _assigned.a
        ? 'a'
        : _mode === 'ab' && key === _assigned.b
          ? 'b'
          : null;
  /** The slot a preview fills: the mode's first empty slot. */
  function previewSlot() {
    if (_mode !== 'ab') return _assigned.a ? null : 'a';
    if (!_assigned.a) return 'a';
    return _assigned.b ? null : 'b';
  }

  /** What the map shows: one key per renderer slot, and the swipe kind. */
  function plan() {
    const out = { a: null, b: null, preview: null, swipe: 'none' };
    if (!_enabled || !_box) return out;
    const live = (key) => (drapable(candidateFor(key)) ? key : null);
    out.a = live(_assigned.a);
    if (_mode === 'ab') out.b = live(_assigned.b);
    const slot = previewSlot();
    const preview =
      slot &&
      !activeSlotOf(_previewKey) &&
      filterListed(candidateFor(_previewKey) ?? {})
        ? live(_previewKey)
        : null;
    if (preview) {
      out[slot] = preview;
      out.preview = slot;
    }
    if (_mode === 'basemap' && out.a) out.swipe = 'basemap';
    else if (_mode === 'ab' && out.a && out.b) out.swipe = 'ab';
    return out;
  }

  /**
   * Keep focus on the same day across probe results, source toggles and the
   * availability filter; when its card leaves the strip, move to the nearest
   * card still shown (ties go to the older day).
   */
  function reconcileFocus() {
    const list = stripList();
    if (!list.length) {
      _focusKey = null;
      return;
    }
    if (focusIndexIn(list) >= 0) return;
    // A pin restored before its day is listed keeps focus while the search
    // (or its own day's search) runs.
    if (
      (_searching || _pinSearches.has(_focusKey)) &&
      activeSlotOf(_focusKey) &&
      !candidateFor(_focusKey)
    )
      return;
    const previous = _candidates.findIndex((c) => c.key === _focusKey);
    let best = list[0];
    if (previous >= 0) {
      let bestDistance = Infinity;
      for (const candidate of list) {
        const index = _candidates.indexOf(candidate);
        const distance = Math.abs(index - previous);
        if (
          distance < bestDistance ||
          (distance === bestDistance && index > previous)
        ) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
    _focusKey = best.key;
    if (siteWaiting()) _waitFocusKey = best.key;
  }

  /**
   * START HERE's ranking rules, shared with Context's clear-day row: 10 m
   * first in automatic detail over a box within the 10 m limit, and a
   * stricter Max cloud raises the bar for a clear day with it.
   * @param {boolean} tenMetreArea
   */
  const rankRules = (tenMetreArea) => ({
    tenMetre: !_detailManual && tenMetreArea ? 'prefer' : 'near',
    ...(_maxCloud !== null && { maxCloud: Math.min(20, _maxCloud) }),
  });
  const rank = (list) =>
    rankLatest(
      list
        .filter(
          (candidate) =>
            !previewFailed(candidate) &&
            withinMaxCloud(withSite(candidate), _maxCloud) &&
            satelliteOn(candidate),
        )
        .map(withAvailability),
      { truncated: _truncated, ...rankRules(tenMetreBox()) },
    );

  /**
   * Focus the START HERE day and preview it when the mode's slot is empty.
   * @param {string | null} [emptyKey] The empty automatic day handed over;
   *   focus still on it moves too, since a followed day previews only while
   *   it is focused.
   */
  function autoPreview(emptyKey = null) {
    if (siteWaiting()) {
      armSiteWait();
      return;
    }
    const ranked = rank(sourcedCandidates());
    if (!ranked.candidate) return;
    const key = ranked.candidate.key;
    if (!_focusKey || _focusKey === emptyKey || _focusKey === _waitFocusKey)
      _focusKey = key;
    _waitFocusKey = null;
    if (!previewSlot() || activeSlotOf(key)) return;
    _auto = { key, reason: ranked.reason, certain: ranked.certain };
    if (drapable(candidateFor(key))) _previewKey = key;
    else _followKey = key;
  }

  /** A debounced or followed pick can still take the slot until its probe settles. */
  function pickWaiting() {
    if (_pending) return true;
    const followed = candidateFor(_followKey);
    if (!followed) return false;
    const status = thumbnailFor(followed)?.status;
    return status !== 'empty' && status !== 'error';
  }

  /** A pick dropped for an empty day hands a deferred slot over now. */
  function resumeHandover() {
    if (!_handoverDeferred || pickWaiting()) return false;
    syncRender();
    return true;
  }

  /**
   * A day whose probe came back empty leaves the map: JPEG products have no
   * alpha and would drape black "no data" tiles. A pinned day is unpinned and
   * an empty automatic preview is re-ranked, as is an automatic Sentinel-2
   * preview whose preview image failed (previewFailed).
   */
  function pruneEmpty() {
    let changed = false;
    for (const slotId of SLOT_IDS) {
      const pinned = candidateFor(_assigned[slotId]);
      if (pinned && availability(pinned) === 'empty') {
        _assigned[slotId] = null;
        changed = true;
      }
    }
    const preview = candidateFor(_previewKey);
    const wasAutoPreview = Boolean(preview) && _auto?.key === preview.key;
    if (
      preview &&
      (availability(preview) === 'empty' ||
        (wasAutoPreview && previewFailed(preview)))
    ) {
      _previewKey = null;
      _auto = null;
      changed = true;
      // A day the user picked meanwhile, still being probed or debounced,
      // takes the slot instead of the next ranked day.
      if (wasAutoPreview) {
        if (pickWaiting()) _handoverDeferred = true;
        else autoPreview(preview.key);
      }
    }
    // A followed day that turns out empty is dropped; an automatic one hands
    // over to the next ranked day, as it does when its preview failed.
    const followed = candidateFor(_followKey);
    if (
      followed &&
      (availability(followed) === 'empty' ||
        (_auto?.key === followed.key && previewFailed(followed)))
    ) {
      const wasAuto = _auto?.key === followed.key;
      _followKey = null;
      if (wasAuto) {
        _auto = null;
        autoPreview(followed.key);
      }
      changed = true;
    }
    if (_handoverDeferred && !pickWaiting()) {
      const failedKey = _followKey || followed?.key || null;
      _handoverDeferred = false;
      _followKey = null;
      autoPreview(failedKey);
      changed = true;
    }
    return changed;
  }

  function notify(reason = 'state') {
    if (_destroyed) return;
    reconcileFocus();
    const snapshot = _listeners.size ? layer.getSnapshot() : null;
    for (const listener of [..._listeners]) {
      try {
        listener(snapshot, reason);
      } catch (error) {
        console.warn('[Data:RecentImagery] listener failed:', error);
      }
    }
    // The row and the readout look again on the panels' next frame.
    _panelChanges.add(reason);
    _panel?.invalidate();
  }

  /**
   * Publish what a direct interaction changed, so the durable state and the
   * share link follow it. Never while applying params (a restore): a nested
   * intent would supersede the one being applied. Automatic changes pass a
   * passive origin, so they never overwrite the saved layer state.
   */
  function publish(keys, origin = 'user') {
    if (
      _applyingParams ||
      _passiveFollow ||
      _destroyed ||
      !_dataManager?.adoptLayerParams
    )
      return;
    const params = layer.getParams();
    const picked = {};
    for (const key of keys) picked[key] = params[key];
    try {
      _dataManager.adoptLayerParams(layer.id, picked, { origin });
    } catch (error) {
      console.warn('[Data:RecentImagery] publish failed:', error);
    }
  }

  /**
   * An hour's open step: its picked minute on its product's cadence, and no
   * later than its last published step.
   */
  function minuteOf(candidate) {
    const step = candidate.stepMinutes;
    const picked = _frameMinutes.get(candidate.key) ?? 0;
    return Math.min(picked - (picked % step), candidate.lastMinute);
  }

  /** The candidate a slot draws: an hour of frames carries its open step. */
  function withFrame(candidate) {
    return candidate && Number.isInteger(candidate.hour)
      ? { ...candidate, minute: minuteOf(candidate) }
      : candidate;
  }

  /** Every published step of the hours listed, oldest first: `{ key, minute }`. */
  function frameSteps() {
    const hours = stripList()
      .filter((candidate) => Number.isInteger(candidate.hour))
      .sort((a, b) => (a.key < b.key ? -1 : 1));
    return hours.flatMap((candidate) => {
      const steps = [];
      for (let m = 0; m <= candidate.lastMinute; m += candidate.stepMinutes)
        steps.push({ key: candidate.key, minute: m });
      return steps;
    });
  }

  /** The time strip's step: a waiting pick, else A's hour (pinned or previewed). */
  function frameSelection() {
    if (_frameWait) return { ..._frameWait };
    const candidate = candidateFor(_assigned.a ?? plan().a);
    return Number.isInteger(candidate?.hour)
      ? { key: candidate.key, minute: minuteOf(candidate) }
      : null;
  }

  function stopPlay() {
    if (_playTimer !== null) clearTimeoutImpl(_playTimer);
    _playTimer = null;
    _playAt = null;
    _playWaits = 0;
  }

  /** Forget every hour's step and any waiting pick (a new box, kind or clear). */
  function resetFrames() {
    stopPlay();
    _frameMinutes.clear();
    _frameWait = null;
  }

  /**
   * Opens an hour at a step: pins the hour as A and draws its minute. An
   * hour not probed yet waits for its probe, the drawn frame staying until
   * then; an empty hour is refused and changes nothing.
   */
  function openFrame(key, minute) {
    const candidate = candidateFor(key);
    if (
      !Number.isInteger(candidate?.hour) ||
      availability(candidate) === 'empty'
    )
      return false;
    const at = Math.min(minute, candidate.lastMinute);
    if (
      _enabled &&
      _assigned.a !== key &&
      sourceOn(candidate) &&
      !drapable(candidate) &&
      thumbnailFor(candidate)?.status !== 'error'
    ) {
      const changed = _frameWait?.key !== key || _frameWait.minute !== at;
      _frameWait = { key, minute: at };
      if (changed) {
        requestThumbnails();
        notify();
      }
      return changed;
    }
    _frameWait = null;
    const before = _frameMinutes.get(key);
    const changed = at !== minuteOf(candidate);
    _frameMinutes.set(key, at);
    if (_assigned.a !== key) {
      if (layer.setAssignment('a', key)) return true;
      if (before === undefined) _frameMinutes.delete(key);
      else _frameMinutes.set(key, before);
      return false;
    }
    if (changed && _enabled) syncRender();
    if (changed) notify();
    return changed;
  }

  /** A waiting pick whose hour was probed: drawn if present, else dropped. */
  function settleFrameWait() {
    if (!_frameWait) return false;
    const candidate = candidateFor(_frameWait.key);
    const status = thumbnailFor(candidate)?.status;
    if (
      !candidate ||
      availability(candidate) === 'empty' ||
      status === 'error'
    ) {
      _frameWait = null;
      return true;
    }
    if (!drapable(candidate)) return false;
    const { key, minute } = _frameWait;
    _frameWait = null;
    openFrame(key, minute);
    return true;
  }

  /**
   * One step of play, from play's own position: B's hour and hours whose
   * probe failed or came back empty are passed over, an hour still being
   * probed is waited on for PLAY_WAIT_TICKS ticks, and play stops when no
   * step is left. The next tick is armed first, so the step's listeners see
   * play running.
   */
  function playStep() {
    _playTimer = setTimeoutImpl(playStep, PLAY_STEP_MS);
    if (_frameWait && _playWaits < PLAY_WAIT_TICKS) {
      _playWaits += 1;
      return;
    }
    _playWaits = 0;
    const skip = new Set(
      [_frameWait?.key, _mode === 'ab' ? _assigned.b : null].filter(Boolean),
    );
    _frameWait = null;
    const playable = (step) => {
      const status = thumbnailFor(candidateFor(step.key))?.status;
      return !skip.has(step.key) && status !== 'error' && status !== 'empty';
    };
    const steps = frameSteps();
    const from = _playAt ?? frameSelection();
    let at = from
      ? steps.findIndex((s) => s.key === from.key && s.minute === from.minute)
      : -1;
    for (let n = 0; n < steps.length; n += 1) {
      at = (at + 1) % steps.length;
      if (!playable(steps[at])) continue;
      _playAt = steps[at];
      openFrame(steps[at].key, steps[at].minute);
      return;
    }
    stopPlay();
    notify();
  }

  function clearSplitTimer() {
    if (_splitTimer !== null) clearTimeoutImpl(_splitTimer);
    _splitTimer = null;
  }

  function syncHost() {
    const next = host({ viewer: _viewer, tileset: _tileset }) || {
      collection: null,
      kind: 'none',
    };
    const changed =
      next.collection !== _hostInfo.collection || next.kind !== _hostInfo.kind;
    _hostInfo = next;
    // The layers drape through the viewer's globe port, on the tileset too
    // when that is the host.
    renderer.rebind({
      ...next,
      globe: next.kind === 'none' ? null : globeOf(_viewer),
      tileset: next.kind === 'tileset' ? _tileset : null,
    });
    return changed;
  }

  /**
   * Hand the lease back. The release restores the map asynchronously; no new
   * lease is taken until it settles, and then the state is reconciled, so a
   * new image inside that window re-acquires.
   */
  function releaseComparison() {
    const lease = _lease;
    forgetLease();
    if (_notice === ESRI_KEPT) _notice = null;
    if (!lease) return;
    const releasing = Promise.resolve()
      .then(() => lease.release())
      .catch((error) => {
        console.warn('[Data:RecentImagery] comparison release failed:', error);
      })
      .then(() => {
        if (_releasing === releasing) _releasing = null;
        if (_destroyed) return;
        if (_enabled) syncRender();
        notify();
      });
    _releasing = releasing;
  }

  function forgetLease() {
    _droppedByFallback = false;
    _lease = null;
    _leasePolicy = null;
    _leaseFromPhotoreal = false;
    _leaseStackId = null;
    _leaseGeneration = null;
    _comparisonReady = false;
    _comparisonError = null;
  }

  /**
   * IMAGE drapes the day on whatever map is on, Google 3D included. The
   * swipes need the flat Esri surface: Cesium cannot split imagery draped on
   * 3D tiles, so VS BASEMAP and A / B borrow Esri on Google 3D, and going
   * back to IMAGE returns it.
   */
  function wantedPolicy() {
    return _mode === 'image' ? 'preserve' : ESRI_POLICY;
  }

  function acquireComparison() {
    if (_lease || _releasing || _comparisonError || _comparisonReady) return;
    if (!_mapStackController?.acquireImageryComparison) {
      _comparisonReady = true;
      return;
    }
    const policy = wantedPolicy();
    const fromPhotoreal =
      policy === ESRI_POLICY &&
      _mapStackController.getActiveId() === 'photoreal';
    let lease;
    try {
      lease = _mapStackController.acquireImageryComparison({
        owner: 'recent-imagery',
        switchPolicy: policy,
      });
    } catch {
      _comparisonError = COMPARISON_IN_USE;
      return;
    }
    _lease = lease;
    _leasePolicy = policy;
    _leaseFromPhotoreal = fromPhotoreal;
    // Read after the lease issued its switch, so that switch is known as ours.
    _leaseGeneration = _mapStackController.getSwitchGeneration() ?? null;
    Promise.resolve(lease.ready)
      .catch(() => null)
      .then((result) => {
        if (_destroyed || _lease !== lease) return;
        if (result?.status === 'ready') {
          _comparisonReady = true;
          _leaseStackId = result.activeId ?? null;
        } else _comparisonError = COMPARISON_UNAVAILABLE;
        if (_enabled) syncRender({ comparison: false });
        notify();
      });
  }

  /**
   * While a day is shown the imagery keeps the Esri surface. A manual switch
   * (the operator's, not the lease's own) that lands on Google 3D is
   * answered at once with a new lease under the same policy; the old lease
   * no longer owns the map, so it lets go without a switch of its own, and
   * the new one remembers Google 3D for CLEAR. An automatic one (the
   * controller's fallback or recovery after Esri failed) is not retried: the
   * lease lets go, restoring nothing, and the days show without a swipe
   * until the operator switches to Google 3D by hand. Once per switch
   * generation, never while releasing (CLEAR and disable return to Google
   * 3D), and never without a lease to renew or one a fallback let go, so a
   * lease another owner holds stays refused.
   * @returns {boolean} Whether the lease was renewed, refused or let go.
   */
  function keepEsri() {
    const controller = _mapStackController;
    if (!_enabled || _destroyed || _releasing) return false;
    // IMAGE keeps the map the operator picks, Google 3D included.
    if (wantedPolicy() !== ESRI_POLICY) return false;
    if (_lease && _leasePolicy !== ESRI_POLICY) return false;
    if (!_lease && !_droppedByFallback) return false;
    if (controller?.getActiveId() !== 'photoreal') return false;
    const shown = plan();
    if (!shown.a && !shown.b) return false;
    const generation = controller.getSwitchGeneration() ?? null;
    if (generation === _leaseGeneration || generation === _keptGeneration)
      return false;
    _keptGeneration = generation;
    const automatic = controller.getSwitchOrigin() === 'automatic';
    const previous = _lease;
    forgetLease();
    try {
      void previous?.release();
    } catch (error) {
      console.warn('[Data:RecentImagery] comparison release failed:', error);
    }
    if (automatic) {
      _droppedByFallback = true;
      _comparisonError = COMPARISON_UNAVAILABLE;
      if (_notice === ESRI_KEPT) _notice = null;
      return true;
    }
    acquireComparison();
    if (_lease) _notice = ESRI_KEPT;
    else if (_notice === ESRI_KEPT) _notice = null;
    return true;
  }

  /**
   * A settled stack switch (or, without a subscription, the stats poll):
   * rebind to the new host and keep the Esri surface.
   */
  function followMap() {
    if (_destroyed || !_enabled) return;
    const moved = syncHost();
    if (!keepEsri() && !moved) return;
    syncRender();
    notify();
  }

  const swipeGranted = () => _comparisonReady && !_comparisonError;
  /** Whether the divider is live for this plan: granted, on the globe. */
  const swipeLive = (shown) =>
    shown.swipe !== 'none' && swipeGranted() && _hostInfo.kind === 'globe';

  /**
   * Every new comparison starts unswapped with the divider over the box's
   * centre as last framed (the canvas's middle otherwise), except once for a
   * split restored from a share link (the author's framing). Scrubbing the
   * second image inside a comparison keeps both as they are.
   */
  function trackSwipeStart(kind) {
    if (kind !== 'none' && kind !== _swipeKind) {
      _swapped = false;
      const start = _framed?.box === _box ? _framed.x : DEFAULT_SPLIT;
      if (_splitFromLink) _splitFromLink = false;
      else if (_split !== start) {
        _split = start;
        clearSplitTimer();
        publish(['split']);
        notify('split');
      }
    }
    _swipeKind = kind;
  }

  function syncRender({ comparison = true } = {}) {
    if (_destroyed) return;
    syncHost();
    pruneEmpty();
    const shown = plan();
    trackSwipeStart(shown.swipe);
    const live = swipeLive(shown);
    for (const slotId of SLOT_IDS) {
      const candidate = withFrame(candidateFor(shown[slotId]));
      if (candidate && _hostInfo.collection) {
        const { availableBoxes, emptyBoxes } = thumbnailFor(candidate) ?? {};
        measureShownClouds(candidate);
        renderer.showSlot(slotId, candidate, _box, {
          alpha: _alpha,
          clouds: cloudsOver(candidate),
          splitDirection: !live
            ? 'none'
            : (slotId === 'a') !== _swapped
              ? 'left'
              : 'right',
          availableBoxes,
          emptyBoxes,
          // One preset for both sides; a day that cannot make it draws its
          // own tile (rendering.js).
          display: displayFor(_show) ?? defaultDisplay(_kind),
        });
      } else {
        renderer.hideSlot(slotId);
      }
    }
    if (!comparison) return;
    // A mode change that needs the other policy hands the lease back first;
    // the release's own syncRender takes the new one once it settles.
    if ((shown.a || shown.b) && _lease && _leasePolicy !== wantedPolicy())
      releaseComparison();
    else if (shown.a || shown.b) acquireComparison();
    // Keep the current basemap while the user's pick has first claim on the slot.
    else if (
      !_handoverDeferred &&
      (_lease || _comparisonReady || _comparisonError)
    )
      releaseComparison();
  }

  /**
   * Probe the visible strip window, then the pinned and previewed days
   * wherever they sit: a pin restored or assigned off-screen never drapes
   * until its probe says present, so it goes at the focused card's priority.
   */
  function requestThumbnails() {
    if (!_enabled || !_box) return;
    const list = stripList();
    if (!list.length) {
      // A Max cloud limit can hide every day until its measurement lands.
      requestSiteClouds([]);
      return;
    }
    reconcileFocus();
    const wanted = new Set(
      thumbnails.requestOrdered(list, _box, {
        focusIndex: Math.max(0, focusIndexIn(list)),
        firstVisible: _visible.first,
        lastVisible: _visible.last,
        extra: 2,
      }),
    );
    for (const key of new Set([
      _assigned.a,
      _assigned.b,
      _previewKey,
      _followKey,
      _frameWait?.key,
    ])) {
      const candidate = candidateFor(key);
      if (!sourceOn(candidate)) continue;
      thumbnails.request(candidate, _box, 0);
      wanted.add(candidate.key);
    }
    thumbnails.retain(wanted);
    requestSiteClouds([...wanted]);
  }

  /** The clear-day bar: a stricter Max cloud limit raises it. */
  const clearBar = () =>
    _maxCloud === null ? CLEAR_CLOUD : Math.min(CLEAR_CLOUD, _maxCloud);

  /** The window's listed-or-hidden 10 m days with imagery, newest first. */
  const windowTenMetre = () =>
    _candidates.filter(
      (c) =>
        !c.older &&
        sourceOn(c) &&
        PRODUCTS[c.product]?.cog &&
        availability(c) !== 'empty',
    );

  /**
   * START HERE's measurements: the window's 10 m days covering the box,
   * newest first, up to one not measured yet or the first clear at the
   * site. A failed or empty measurement passes to the next day.
   */
  function pickChain() {
    const chain = [];
    for (const candidate of windowTenMetre()) {
      if (previewFailed(candidate)) continue;
      if (!candidate.granules?.length || candidate.coverage === 'partial')
        continue;
      chain.push(candidate);
      const state = siteOf(candidate);
      if (state.status === 'unknown' || state.status === 'loading') break;
      if (state.status === 'measured' && state.cloudPct <= clearBar()) break;
    }
    return chain;
  }

  /** The look-back answer still stands for this box and these sources. */
  const lookbackCurrent = () =>
    (_lookbackState === 'done' || _lookbackState === 'failed') &&
    _lookbackAnswer?.signature === lookbackSignature();

  /** The look-back's older 10 m days to measure before they may join. */
  function lookbackToMeasure() {
    if (!lookbackCurrent()) return [];
    const pool = _lookbackAnswer.candidates.filter(
      (c) => !PRODUCTS[c.product]?.overview && sourceOn(c),
    );
    const keys = new Set(
      olderDaysToMeasure(pool.map(withSite), {
        maxCloud: clearBar(),
        siteFailed,
      }),
    );
    return pool.filter((c) => keys.has(c.key));
  }

  /** An older day the look-back may list is still being measured. */
  const lookbackMeasuring = () =>
    lookbackToMeasure().some((candidate) => {
      const { status } = siteOf(candidate);
      return status === 'unknown' || status === 'loading';
    });

  /**
   * Measure cloud over the box: START HERE's days first, then every 10 m
   * day under a Max cloud limit and the look-back's, then the strip's
   * cards in view. Days asked for nothing else leave the queue.
   */
  function requestSiteClouds(stripKeys) {
    if (siteCloud === NO_SITE_CLOUD || !_enabled || !_box) return;
    const keep = new Set();
    const ask = (candidate, priority) => {
      if (!PRODUCTS[candidate?.product]?.cog) return;
      siteCloud.request(candidate, _box, priority);
      keep.add(candidate.key);
    };
    for (const candidate of pickChain()) ask(candidate, 0);
    if (_maxCloud !== null)
      for (const candidate of windowTenMetre()) ask(candidate, 1);
    for (const candidate of lookbackToMeasure()) ask(candidate, 1);
    for (const key of stripKeys) ask(candidateFor(key), 2);
    if (_showClouds) {
      const shown = plan();
      for (const slotId of SLOT_IDS)
        ask(cloudMapDay(candidateFor(shown[slotId])), 0);
    }
    siteCloud.retain(keep);
  }

  /**
   * START HERE still waits: the window's answer is in, the wait has not
   * ended, and a day it needs is not measured yet.
   */
  function siteWaiting() {
    if (siteCloud === NO_SITE_CLOUD || !_answered || _siteWaitOver)
      return false;
    return pickChain().some((candidate) => {
      const { status } = siteOf(candidate);
      return status === 'unknown' || status === 'loading';
    });
  }

  function clearSiteWait() {
    if (_siteWaitTimer !== null) clearTimeoutImpl(_siteWaitTimer);
    _siteWaitTimer = null;
  }

  /** At most SITE_WAIT_MS from the first pick it held; then pick on what is known. */
  function armSiteWait() {
    if (_siteWaitTimer !== null || _siteWaitOver) return;
    _siteWaitTimer = setTimeoutImpl(() => {
      _siteWaitTimer = null;
      _siteWaitOver = true;
      if (!_enabled || !_box) return;
      if (_answered && !_searching) reconsiderLookback();
      if (!_autoHeld) updateAutoPreview();
      syncRender();
      requestThumbnails();
      notify();
    }, SITE_WAIT_MS);
  }

  /** The window holds a clear day by the figures known now. */
  const windowClear = () =>
    rank(sourcedCandidates().filter((c) => !c.older)).reason === 'clear';

  /**
   * A day's cloud over the box landed: older days may join or leave, the
   * look-back may start or stop, and START HERE may move unless held.
   */
  function onSiteCloud() {
    if (!_enabled || !_box) return;
    if (_answered && !siteWaiting()) {
      clearSiteWait();
      _siteWaitOver = true;
    }
    if (lookbackCurrent())
      setOlderDays(clearOlderDays(_lookbackAnswer.candidates));
    if (_answered && !_searching && windowClear() !== _windowClear)
      reconsiderLookback();
    dropHiddenPreview();
    if (!_autoHeld) updateAutoPreview();
    syncRender();
    requestThumbnails();
    notify();
  }

  function resetCatalog() {
    _answered = false;
    _waitFocusKey = null;
    clearSiteWait();
    _siteWaitOver = false;
    _s2Cutoff = null;
    _lookbackState = 'none';
    _lookbackAnswer = null;
    _autoHeld = false;
    _s2Found = false;
    _nasaListed = false;
    _candidates = [];
    _truncated = false;
    _truncatedFrom = null;
    _catalogErrors = [];
    _catalogError = null;
    _auto = null;
    _handoverDeferred = false;
    resetFrames();
  }

  /**
   * A source came on that the listed days left out. Search again, keeping
   * the listed days until it lands.
   */
  function searchForMissing() {
    if (!_enabled || !_box) return;
    const needS2 = s2Eligible() && !_s2Found && !(_searching && _searchS2);
    const needNasa =
      nasaWanted() && !_nasaListed && !(_searching && _searchNasa);
    if (needS2 || needNasa) void runSearch();
  }

  function cancelLookback() {
    _lookbackAbort?.abort();
    _lookbackAbort = null;
    if (_lookbackState === 'searching') _lookbackState = 'none';
  }

  /**
   * Calendar days the cloud limit hides whole: the window's days with no
   * listed product, and the look-back's clear days that only the tighter
   * limit keeps off the list (from its answer in hand, no new search).
   */
  function cloudHiddenDays(list) {
    if (_maxCloud === null) return 0;
    const listed = new Set(list.map((candidate) => candidate.day));
    const hidden = _candidates.filter(
      (c) => sourceOn(c) && satelliteOn(c) && !filterListed(c),
    );
    const older = lookbackCurrent()
      ? clearOlderDays(_lookbackAnswer.candidates, CLEAR_CLOUD).filter(
          satelliteOn,
        )
      : [];
    return new Set(
      withoutEmpty([...hidden, ...older])
        .map((candidate) => candidate.day)
        .filter((day) => !listed.has(day)),
    ).size;
  }

  /** The clear days of a look-back answer that may join the list. */
  function clearOlderDays(candidates, maxCloud = clearBar()) {
    return olderClearDays(
      candidates
        .filter(
          (candidate) =>
            !PRODUCTS[candidate.product]?.overview && sourceOn(candidate),
        )
        .map(withSite),
      {
        maxCloud,
        // Older 10 m days join only once measured clear at the site, or by
        // the tile figure when the mask cannot be read.
        siteRequired: siteCloud !== NO_SITE_CLOUD,
        siteFailed,
      },
    );
  }

  /**
   * Replace the listed older days with `older`. Pinned older days stay: a
   * rule never takes a pick away. A pending, focused, followed or previewed
   * day that is still listed keeps its place; the automatic pick is decided
   * again only when the older days changed.
   */
  function setOlderDays(older) {
    const keysBefore = olderKeys();
    const pinned = new Set([_assigned.a, _assigned.b].filter(Boolean));
    _candidates = mergeCandidates([
      _candidates.filter((c) => !c.older || pinned.has(c.key)),
      older,
    ]);
    if (olderKeys() === keysBefore) return;
    if (!candidateFor(_pending?.key)) clearPending();
    if (!candidateFor(_focusKey)) _focusKey = null;
    if (!candidateFor(_followKey)) _followKey = null;
    if (_previewKey && !candidateFor(_previewKey)) {
      _previewKey = null;
      _autoHeld = false;
    }
    if (!_autoHeld) updateAutoPreview();
  }

  const olderKeys = () =>
    _candidates
      .filter((c) => c.older)
      .map((c) => c.key)
      .join();

  const lookbackSignature = () =>
    `${boxSignature(_box)}|${s2Eligible()}|${_sources.hls}`;

  /**
   * With no clear day in the catalog window, look before it for up to
   * LOOKBACK_KEEP clear ones; only on the window's final answer while the
   * layer is on, and never after a failed, capped or cut-off answer, which
   * says nothing of older days.
   */
  function reconsiderLookback() {
    cancelLookback();
    let older = [];
    if (_enabled && _answered && !_searching && _box) {
      const askS2 = s2Eligible();
      const askHls = optical() && _sources.hls;
      const inWindow = sourcedCandidates().filter((c) => !c.older);
      _windowClear = rank(inWindow).reason === 'clear';
      if (siteWaiting()) {
        // Decided when the window's measurements land or the wait ends.
        _windowClear = null;
        _lookbackState = 'none';
      } else if (_windowClear) _lookbackState = 'none';
      else if (
        _catalogError ||
        _catalogErrors.length ||
        _truncated ||
        _s2Cutoff
      )
        _lookbackState = 'incomplete';
      else if (!askS2 && !askHls) _lookbackState = 'skipped';
      else if (
        _lookbackAnswer?.signature === lookbackSignature() &&
        !_lookbackAnswer.retry
      ) {
        older = clearOlderDays(_lookbackAnswer.candidates);
        _lookbackState = _lookbackAnswer.failed ? 'failed' : 'done';
      } else void runLookback(askS2, askHls);
    }
    setOlderDays(older);
  }

  async function runLookback(askS2, askHls) {
    const abort = new AbortController();
    const signature = lookbackSignature();
    _lookbackAbort = abort;
    _lookbackState = 'searching';
    let result = null;
    try {
      result = await search({
        box: _box,
        ...lookbackWindow(now()),
        signal: abort.signal,
        s2: askS2,
        nasa: askHls,
      });
    } catch {
      // Reported as a failed look-back below, unless it was cancelled.
    }
    if (abort.signal.aborted) return;
    _lookbackAbort = null;
    const failed =
      !result ||
      Boolean(result.errors?.length || result.truncated || result.s2Cutoff);
    _lookbackAnswer = {
      signature,
      candidates: result?.candidates || [],
      failed,
      // No answer at all is asked for again at the next change; a partial
      // one would only come back the same.
      retry: !result,
    };
    _lookbackState = failed ? 'failed' : 'done';
    setOlderDays(clearOlderDays(_lookbackAnswer.candidates));
    if (_enabled) {
      syncRender();
      requestThumbnails();
    }
    notify();
  }

  /** The first UTC day of the catalog window. */
  const windowStart = () =>
    utcDay(new Date(now().getTime() - (CATALOG_DAYS - 1) * DAY_MS));

  /**
   * A pinned day from before the catalog window (a shared link's), or one a
   * capped catalog read left out, is searched on its own day: found, it
   * joins the list as an older day;
   * answered without it, the pin goes; a failed search keeps the pin.
   */
  async function searchPinnedDay(key) {
    if (_pinSearches.has(key)) return;
    const { product, day, hour } = parseCandidateKey(key);
    const latency = PRODUCTS[product]?.frames?.latencyMinutes;
    const wms = PRODUCTS[product]?.wms;
    // An hour is searched as of its end plus its latency: its own hour is
    // then the newest, every step published. A WMS day with a time of day is
    // searched as of that instant plus the server's delay, when it is listed.
    const asOf =
      Number.isInteger(hour) && Number.isFinite(latency)
        ? new Date(
            Date.parse(`${day}T${String(hour).padStart(2, '0')}:59:59Z`) +
              latency * 60_000,
          )
        : wms?.time
          ? new Date(
              Date.parse(`${day}T${wms.time}:00Z`) +
                wms.latencyMinutes * 60_000,
            )
          : new Date(`${day}T23:59:59Z`);
    const abort = new AbortController();
    _pinSearches.set(key, abort);
    let result = null;
    try {
      result = await search({
        box: _box,
        now: asOf,
        days: 1,
        signal: abort.signal,
        s2: product === 'S2',
        nasa: product !== 'S2',
        // Its own catalog only: another's answer cannot rule the day out.
        products: [product],
      });
    } catch {
      // A failed search keeps the pin, as an unanswered catalog does.
    }
    if (abort.signal.aborted) return;
    _pinSearches.delete(key);
    if (!result) return;
    const found = result.candidates?.find((c) => c.key === key);
    if (found) {
      _candidates = mergeCandidates([_candidates, [{ ...found, older: true }]]);
      if (!_focusKey) _focusKey = key;
    } else if (!(result.errors || []).some((e) => e.product === product)) {
      let dropped = false;
      for (const slot of SLOT_IDS)
        if (_assigned[slot] === key) {
          _assigned[slot] = null;
          dropped = true;
        }
      if (dropped) publish(['a', 'b'], 'programmatic');
    } else return;
    if (_enabled) {
      syncRender();
      requestThumbnails();
    }
    notify();
  }

  function cancelSearch() {
    cancelLookback();
    for (const abort of _pinSearches.values()) abort.abort();
    _pinSearches.clear();
    _searchAbort?.abort();
    _searchAbort = null;
    _searching = false;
  }

  /**
   * A clicked or followed day the filters now hide leaves the map, and
   * a click's hold goes with it, so the automatic preview can take its slot.
   * Focus on the hidden day moves to that new pick.
   */
  function dropHiddenPreview() {
    const hidden = (key) => key && !filterListed(candidateFor(key) ?? {});
    if (hidden(_pending?.key)) clearPending();
    if (hidden(_followKey)) _followKey = null;
    if (hidden(_previewKey)) {
      if (_focusKey === _previewKey) _focusKey = null;
      _autoHeld = false;
      _previewKey = null;
      _auto = null;
    }
  }

  function updateAutoPreview() {
    if (
      !_candidates.length ||
      _pending ||
      (_previewKey && _auto?.key !== _previewKey) ||
      (_followKey && _auto?.key !== _followKey)
    )
      return;
    // The day on the map stays until the pick goes ahead.
    if (siteWaiting()) {
      armSiteWait();
      return;
    }
    const old = _auto?.key ?? null;
    _previewKey = null;
    if (_followKey === old) _followKey = null;
    _auto = null;
    autoPreview(old);
  }

  function adopt(result, { final, askedS2, askedNasa }) {
    _nasaListed = askedNasa;
    const refresh = _candidates.length > 0;
    const cutoff = final ? (result?.s2Cutoff ?? null) : null;
    const answered = (product) =>
      !(result?.errors || []).some((e) => e.product === product);
    // Early, failed or NASA-only results may omit days the previous answer listed.
    const keptS2 =
      refresh && (!askedS2 || !final || !answered('S2'))
        ? _candidates.filter((c) => c.product === 'S2')
        : [];
    const pinnedOlder = _candidates.filter(
      (c) => c.older && (c.key === _assigned.a || c.key === _assigned.b),
    );
    _candidates = mergeCandidates([
      result?.candidates || [],
      keptS2,
      pinnedOlder,
    ]);
    _truncated = Boolean(result?.truncated);
    _truncatedFrom = cappedFrom(result);
    if (final) {
      _s2Cutoff = cutoff;
      _answered = true;
    }
    _catalogErrors = result?.errors || [];
    _lastUpdate = Date.now();
    if (final && askedS2 && answered('S2')) _s2Found = true;
    let dropped = false;
    for (const slot of SLOT_IDS) {
      const key = _assigned[slot];
      if (!key || candidateFor(key)) continue;
      const { product, day, hour } = parseCandidateKey(key);
      // An hour leaves the rolling hours within hours: look it up on its own.
      if (Number.isInteger(hour)) {
        if (final) void searchPinnedDay(key);
        continue;
      }
      // An early answer cannot rule out a day from before the window.
      if (day < windowStart() && (product !== 'S2' || tenMetreAllowed(_box))) {
        if (final) void searchPinnedDay(key);
        continue;
      }
      // A capped read holds only the newest days: look the pin up on its own.
      if (product !== 'S2' && result?.truncatedProducts?.includes(product)) {
        if (final) void searchPinnedDay(key);
        continue;
      }
      if (
        product === 'S2'
          ? final &&
            (!tenMetreAllowed(_box) ||
              (askedS2 && answered(product) && !(cutoff && day <= cutoff)))
          : askedNasa && answered(product)
      ) {
        _assigned[slot] = null;
        dropped = true;
      }
    }
    if (dropped) publish(['a', 'b'], 'programmatic');
    if (refresh) {
      if (!candidateFor(_focusKey)) _focusKey = null;
      if (!candidateFor(_followKey)) _followKey = null;
      if (!candidateFor(_previewKey)) _previewKey = null;
      if (!_autoHeld) updateAutoPreview();
    } else {
      _previewKey = null;
      _auto = null;
      _focusKey =
        [_assigned.a, _assigned.b].find((key) => activeSlotOf(key)) || null;
      if (!_focusKey) autoPreview();
    }
    if (siteWaiting()) armSiteWait();
  }

  async function runSearch() {
    cancelSearch();
    const askedS2 = s2Eligible();
    const askedNasa = nasaWanted();
    // Every source off, or 10 m only over a box too large for it.
    if (!askedS2 && !askedNasa) {
      notify();
      return;
    }
    const abort = new AbortController();
    _searchAbort = abort;
    _searching = true;
    _catalogError = null;
    _searchS2 = askedS2;
    _searchNasa = askedNasa;
    notify();
    try {
      const result = await search({
        box: _box,
        days: CATALOG_DAYS,
        now: now(),
        signal: abort.signal,
        s2: askedS2,
        nasa: askedNasa,
        // Another kind searches only its own products.
        ...(searchProducts() && { products: searchProducts() }),
        onEarly(early) {
          if (abort.signal.aborted) return;
          adopt(early, { final: false, askedS2, askedNasa });
          syncRender();
          requestThumbnails();
          notify();
        },
      });
      if (abort.signal.aborted) return;
      adopt(result, { final: true, askedS2, askedNasa });
    } catch (error) {
      if (abort.signal.aborted) return;
      resetCatalog();
      _catalogError = error?.message || msg('Imagery catalog unavailable');
    } finally {
      if (_searchAbort === abort) {
        _searchAbort = null;
        _searching = false;
      }
    }
    if (_searchAbort === null) reconsiderLookback();
    syncRender();
    requestThumbnails();
    notify();
  }

  function clearPending() {
    if (_pendingTimer !== null) clearTimeoutImpl(_pendingTimer);
    _pendingTimer = null;
    _pending = null;
  }

  /** Make `key` (or nothing) the preview now. */
  function applyPreview(key) {
    clearPending();
    _followKey = null;
    const changed = key !== _previewKey || _handoverDeferred;
    _handoverDeferred = false;
    if (!changed) return false;
    if (_auto?.key !== key) _auto = null;
    _previewKey = key;
    if (_enabled) syncRender();
    return true;
  }

  /** Arm the debounce for the focused day, or follow it until it is probed. */
  function schedulePreviewFromFocus() {
    clearPending();
    _followKey = null;
    const candidate = candidateFor(_focusKey);
    if (!candidate || !_enabled || !previewSlot()) return;
    // A pinned day is already on the map; focusing it takes the preview off.
    const key = activeSlotOf(candidate.key) ? null : candidate.key;
    if (key === _previewKey) return;
    if (key && !drapable(candidate)) {
      if (availability(candidate) !== 'empty') _followKey = key;
      return;
    }
    _pending = { key };
    _pendingTimer = setTimeoutImpl(() => {
      _pendingTimer = null;
      const pending = _pending;
      _pending = null;
      if (_destroyed || !pending) return;
      if (pending.key && !drapable(candidateFor(pending.key))) {
        if (_handoverDeferred) {
          // Its empty card may already be hidden. Let focus follow the hand-over.
          _focusKey = pending.key;
          _followKey = pending.key;
          syncRender();
          requestThumbnails();
          notify();
        }
        return;
      }
      if (applyPreview(pending.key)) notify();
    }, FOCUS_DEBOUNCE_MS);
  }

  /**
   * @param {string} message
   * @param {{ lon: number, lat: number } | null} [target] Where ZOOM IN flies.
   */
  function refuseBox(message, target = null) {
    _boxError = message;
    _refusalTarget = target;
    notify();
    return false;
  }

  /** ZOOM IN applies to a box over the cap only: fly to its centre. */
  const oversizedCentre = (box) =>
    validateBox(box).reason === 'too-large' ? boxCentre(box) : null;

  function applyBox(box) {
    const result = validateBox(box);
    if (!result.ok) return refuseBox(result.message, oversizedCentre(box));
    _boxError = null;
    _refusalTarget = null;
    _notice = null;
    if (
      boxSignature(result.box) === boxSignature(_box) &&
      (_searching || _candidates.length)
    ) {
      searchForMissing();
      notify();
      return true;
    }
    clearPending();
    _followKey = null;
    _previewKey = null;
    _box = result.box;
    thumbnails.clear();
    siteCloud.reset();
    resetCatalog();
    _focusKey = null;
    if (_enabled) {
      // The old box's drapes come down now, not when the new search lands.
      syncRender();
      void runSearch();
    } else notify();
    return true;
  }

  /** A user-chosen box, published once accepted. */
  function chooseBox(box) {
    const accepted = applyBox(box);
    if (accepted) {
      _boxOrigin = 'user';
      publish(BOX_EDGES);
    }
    return accepted;
  }

  /**
   * Whether the box was chosen for an enable with this visibility origin:
   * set since the last disable by a person, an action or a caller. A share
   * link's box counts only for the enable that same restore performs; one
   * from local storage never does.
   */
  function boxChosenFor(visibilityOrigin) {
    if (_boxOrigin === 'share-restore')
      return visibilityOrigin === 'share-restore';
    return _boxOrigin !== null && _boxOrigin !== 'local-restore';
  }

  /**
   * At enable, a box that does not overlap the view gives way to it unless it
   * was chosen for this enable (`boxChosenFor`): the pins drop and USE VIEW
   * runs. A view refused for its size or latitude leaves no box, published as
   * cleared. Without ground in view the box stays. Runs before the layer counts
   * as enabled, so the new box searches once. A share restore moves the box
   * without publishing it.
   * @param {string | null} visibilityOrigin
   */
  function followViewIfAway(visibilityOrigin) {
    if (!_box || boxChosenFor(visibilityOrigin)) return;
    const rectangle = findCamera(_viewer)?.viewRectangle();
    const view = rectangle ? boxFromDegrees(rectangle) : null;
    if (!view || boxesOverlap(_box, view)) return;
    _focusKey = null;
    _assigned.a = null;
    _assigned.b = null;
    _box = null;
    _passiveFollow = visibilityOrigin === 'share-restore';
    try {
      layer.useCurrentView();
      // An accepted view has already published its edges.
      publish(_box ? ['a', 'b'] : [...BOX_EDGES, 'a', 'b']);
    } finally {
      _passiveFollow = false;
    }
  }

  function guidance() {
    if (_enabled && _hostInfo.kind === 'none') return NO_IMAGERY_HOST;
    if (_comparisonError) return _comparisonError;
    if (
      _enabled &&
      plan().swipe !== 'none' &&
      swipeGranted() &&
      _hostInfo.kind === 'tileset'
    )
      return COMPARISON_NEEDS_GLOBE;
    return _catalogError;
  }

  /**
   * Whether every catalog the kind on screen queried failed without leaving
   * a day. VIIRS needs no catalog search.
   */
  function catalogsFailed(errors) {
    const failed = (product) =>
      errors.some((e) => e.product === product) &&
      !_candidates.some((c) => c.product === product);
    const groups = [];
    if (s2Eligible()) groups.push(failed('S2'));
    if (optical() && _sources.hls) groups.push(failed('S30') && failed('L30'));
    const registered = optical() ? registeredOptical() : productKeys(_kind);
    for (const key of registered)
      if (PRODUCTS[key]?.cmrCollection) groups.push(failed(key));
    return groups.length > 0 && groups.every(Boolean);
  }

  function catalogNote(error) {
    return t('{label} catalog unavailable · {detail}', {
      label: PRODUCTS[error.product]?.label || error.product,
      detail: error.message,
    });
  }

  function notes() {
    const out = [];
    if (_truncated)
      out.push(
        _truncatedFrom
          ? t('Catalog truncated · days before {date} may be missing', {
              date: displayDay(_truncatedFrom),
            })
          : t('Catalog truncated · older days may be missing'),
      );
    for (const error of _catalogErrors) out.push(catalogNote(error));
    const today = utcDay(now());
    const viirsToday = candidateFor(`VIIRS:${today}`);
    if (viirsToday?.availability === 'unknown' && _sources.viirs)
      out.push(t('Daily overview for today may still be empty until the pass'));
    return out;
  }

  /** An image's date, and for an hour of frames the time of its open step. */
  function imageWhen(candidate) {
    if (!Number.isInteger(candidate.hour)) return displayDay(candidate.day);
    const minute = candidate.stepMinutes ? minuteOf(candidate) : 0;
    const clock = [candidate.hour, minute]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    return `${displayDay(candidate.day)} ${t('{time} UTC', { time: clock })}`;
  }

  function imageSnapshot(key) {
    const parsed = parseCandidateKey(key);
    const sourceOff = Boolean(parsed) && !_sources[sourceOf(parsed.product)];
    const candidate = withFrame(candidateFor(key));
    return {
      key: key || null,
      candidate,
      label: parsed
        ? `${imageWhen(candidate ?? parsed)} · ${t(PRODUCTS[parsed.product].name)} · ${displayMetres(PRODUCTS[parsed.product].resolutionM)}`
        : null,
      sourceOff,
      drapable: drapable(candidateFor(key)),
    };
  }

  function applySources(next) {
    let changed = false;
    for (const id of ['s2', 'hls', 'viirs']) {
      if (next?.[id] == null || Boolean(next[id]) === _sources[id]) continue;
      _sources[id] = Boolean(next[id]);
      changed = true;
      const pending = candidateFor(_pending?.key);
      if (!_sources[id] && pending && sourceOf(pending.product) === id)
        clearPending();
      // A followed pick goes too. An automatic day keeps its follow.
      const followed = candidateFor(_followKey);
      if (
        !_sources[id] &&
        followed &&
        sourceOf(followed.product) === id &&
        _auto?.key !== followed.key
      )
        _followKey = null;
      // A clicked preview whose source went off no longer holds the map.
      // A hold from Escape (no preview) stays.
      const held = _autoHeld ? candidateFor(_previewKey) : null;
      if (!_sources[id] && held && sourceOf(held.product) === id) {
        _autoHeld = false;
        _previewKey = null;
      }
    }
    return changed;
  }

  const layer = {
    id: 'recent-imagery',
    name: 'Recent Imagery',
    icon: '🛰',
    get source() {
      const names = [];
      if (_sources.s2) names.push('Earth Search · Sentinel-2 L2A');
      const nasa = [_sources.hls && 'HLS', _sources.viirs && 'VIIRS'].filter(
        Boolean,
      );
      if (nasa.length) names.push('NASA GIBS · ' + nasa.join(' + '));
      return (
        names.join(' · ') ||
        'NASA GIBS · HLS + VIIRS · Earth Search · Sentinel-2 L2A'
      );
    },
    updateInterval: 0,

    init(viewer, { panel = null } = {}) {
      _viewer = viewer || null;
      _panel = panel;
      return true;
    },

    /**
     * @param {object} [viewer]
     * @param {{ visibilityOrigin?: string, compensation?: boolean }} [options]
     *   From the lifecycle: the request's origin, and whether this enable
     *   undoes a cancelled switch-off.
     */
    enable(viewer, { visibilityOrigin = null, compensation = false } = {}) {
      if (_destroyed) return false;
      if (viewer) _viewer = viewer;
      // Leaving Contacts or a cancelled switch-off brings the layer back as it was.
      if (!compensation && !RESUME_ORIGINS.has(visibilityOrigin))
        followViewIfAway(visibilityOrigin);
      _enabled = true;
      _comparisonError = null;
      _unsubscribeSiteCloud?.();
      _unsubscribeSiteCloud = siteCloud.subscribe(onSiteCloud);
      _unsubscribeThumbnails?.();
      _unsubscribeThumbnails = thumbnails.subscribe(() => {
        // A probe can take a pinned day off the map or let a followed focus
        // preview; both change more than the cards, so a full notification
        // follows the thumbnail one.
        const previousFollow = _followKey;
        const previousPreview = _previewKey;
        const waited = settleFrameWait();
        const pruned = pruneEmpty();
        if (
          pruned &&
          (_followKey !== previousFollow || _previewKey !== previousPreview)
        ) {
          // The new automatic day's probe may have been cancelled off-screen.
          requestThumbnails();
        }
        const followed =
          Boolean(_followKey) &&
          _followKey === _focusKey &&
          drapable(candidateFor(_followKey)) &&
          applyPreview(_followKey);
        const shown = plan();
        const owned = renderer.getOwned();
        const drapesChanged = SLOT_IDS.some(
          (slotId) => (owned[slotId]?.key || null) !== shown[slotId],
        );
        // One render per probe: the key can stay the same while its halves change.
        // A host found moved changes the divider, so the panel renders in full.
        const moved = !followed && syncHost();
        if (!followed) syncRender();
        notify('thumbnail');
        if (waited || pruned || followed || drapesChanged || moved) notify();
      });
      syncHost();
      if (_box && !_candidates.length) void runSearch();
      else {
        syncRender();
        requestThumbnails();
      }
      notify();
      return true;
    },

    disable() {
      stopPlay();
      cancelSearch();
      clearPending();
      _followKey = null;
      thumbnails.clear();
      siteCloud.reset();
      _unsubscribeThumbnails?.();
      _unsubscribeThumbnails = null;
      _unsubscribeSiteCloud?.();
      _unsubscribeSiteCloud = null;
      _toolHandler?.();
      _toolActive = false;
      _enabled = false;
      _boxOrigin = null;
      resetCatalog();
      _previewKey = null;
      _swipeKind = 'none';
      for (const slotId of SLOT_IDS) renderer.hideSlot(slotId);
      releaseComparison();
      notify();
      return true;
    },

    /** No polling: candidates change with the box, not with the clock. */
    async update() {},

    destroy() {
      if (_destroyed) return;
      stopPlay();
      if (_enabled) this.disable();
      clearPending();
      clearSplitTimer();
      _unsubscribeMap?.();
      _unsubscribeMap = null;
      renderer.destroy();
      thumbnails.destroy();
      siteCloud.destroy();
      _listeners.clear();
      _panel = null;
      _panelChanges.clear();
      _toolHandler = null;
      _viewer = null;
      _tileset = null;
      _mapStackController = null;
      _dataManager = null;
      _destroyed = true;
    },

    /**
     * Keep the map controller for the Esri lease and hear every settled
     * stack switch, so the drapes move to the new host the moment it
     * changes, and a manual switch to Google 3D while a day is shown takes
     * Esri back, while an automatic fallback lets it go (`keepEsri`).
     * @param {object | null} controller
     */
    attachMapStackController(controller) {
      _unsubscribeMap?.();
      _unsubscribeMap = null;
      _mapStackController = controller || null;
      const off = controller?.subscribe?.(followMap);
      _unsubscribeMap = typeof off === 'function' ? off : null;
    },

    /** The layer manager, to publish direct interactions as params. */
    attachDataManager(manager) {
      _dataManager = manager || null;
    },

    /** The photoreal tileset, for draping while the globe is hidden. */
    attachTileset(tileset) {
      _tileset = tileset || null;
      if (_enabled && syncHost()) {
        syncRender();
        notify();
      }
    },

    /** The UI registers how the box tool is cancelled (CLEAR, disable). */
    setToolHandler(handler) {
      _toolHandler = typeof handler === 'function' ? handler : null;
    },

    /** The UI reports whether the box tool is live. */
    setToolActive(active) {
      if (Boolean(active) === _toolActive) return;
      _toolActive = Boolean(active);
      notify();
    },

    /**
     * Select a box; a refusal stays on the panel until a box succeeds.
     * @param {object} box Degrees box.
     * @returns {boolean}
     */
    setBox(box) {
      return chooseBox(box);
    },

    /**
     * The box tool refused a drag: keep its reason on the panel. With the
     * dragged box, an oversized drag offers ZOOM IN.
     * @param {string} message
     * @param {object} [box] Degrees box.
     */
    reportBoxRefusal(message, box = null) {
      const text = typeof message === 'string' ? message.trim() : '';
      if (!text) return false;
      refuseBox(text, box ? oversizedCentre(box) : null);
      return true;
    },

    /** Read the camera's ground rectangle without changing the box. */
    viewBox(viewer = _viewer) {
      const rectangle = findCamera(viewer)?.viewRectangle();
      return rectangle ? boxFromDegrees(rectangle) : null;
    },

    /**
     * Use the camera's view rectangle as the box. A view wider than the cap
     * is refused with its size, never silently shrunk.
     * @param {object} [viewer]
     * @returns {boolean}
     */
    useCurrentView(viewer = _viewer) {
      const box = layer.viewBox(viewer);
      if (!box)
        return refuseBox('Point the camera at the ground to use the view');
      if (validateBox(box).reason === 'too-large') {
        const { width, height } = boxSideKm(box);
        return refuseBox(
          sizeRefusal('View', Math.max(width, height)),
          groundAtViewCentre(viewer) || boxCentre(box),
        );
      }
      return chooseBox(box);
    },

    /**
     * ZOOM IN: fly top-down to the refused box's or view's centre, at the
     * height whose view is about 400 km wide for this canvas and FOV. Near a
     * pole the target moves towards the equator so the view stays within ±85.05°.
     * @returns {number | null} The target height in metres, or null when
     * there is nothing to fit.
     */
    zoomToFit() {
      const target = _boxError ? _refusalTarget : null;
      // No camera port: a viewer of the caller's own whose renderer did not
      // bring the camera factory (GEV's own imagery renderer does).
      const port = findCamera(_viewer);
      if (!target || !port) return null;
      const canvas = canvasOf(_viewer);
      const fovy = port.pose().fovy;
      const height = fitViewHeightM({
        width: canvas?.clientWidth,
        height: canvas?.clientHeight,
        fovy,
      });
      port.flyTo(
        fromDegrees(target.lon, fitCentreLat(target.lat, height, fovy), height),
        {
          orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
          durationS: ZOOM_FIT_SECONDS,
        },
      );
      return height;
    },

    /**
     * Fly top-down over the chosen box, high enough above the ground under
     * its centre to see all of it (as ZOOM IN does for a refused one). The
     * flight waits for that ground when it is not loaded yet, and is dropped
     * if the box changes meanwhile. With `insetsFor`, the box is framed in
     * the part of the canvas the panels leave clear.
     * @param {{ insetsFor?: (rect: DOMRect) => { left?: number, right?: number,
     *   top?: number, bottom?: number } }} [options] `insetsFor` gets the
     *   canvas's client rect and returns the CSS pixels covered on each side.
     * @returns {Promise<number | null>} The camera height in metres above
     *   the ellipsoid; null without a box or a camera, or when dropped.
     */
    async flyToBox({ insetsFor } = {}) {
      const port = findCamera(_viewer);
      const box = _box;
      const centre = box && boxCentre(box);
      if (!centre || !port) return null;
      const canvas = canvasOf(_viewer);
      const fovy = port.pose().fovy;
      let insets = null;
      try {
        const rect = canvas?.getBoundingClientRect?.();
        if (rect && typeof insetsFor === 'function') insets = insetsFor(rect);
      } catch (error) {
        console.warn('[RecentImagery] measuring the panels failed:', error);
      }
      const frame = boxViewFrame(box, {
        width: canvas?.clientWidth,
        height: canvas?.clientHeight,
        fovy,
        insets,
      });
      // Known before the ground: a comparison started meanwhile lines up.
      const framed = { box, x: frame.x };
      _framed = framed;
      // A site on a plateau: framed from sea level the camera would land
      // inside the ground.
      const ground = await groundOf(_viewer, centre);
      // A newer framing of the same box flies instead.
      if (_box !== box || _framed !== framed || _destroyed) return null;
      const height = frame.viewM + (ground ?? UNKNOWN_GROUND_M);
      port.flyTo(
        fromDegrees(
          frame.lon,
          fitCentreLat(frame.lat, frame.viewM, fovy),
          height,
        ),
        {
          orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
          durationS: ZOOM_FIT_SECONDS,
        },
      );
      return height;
    },

    /**
     * The catalog read behind `clearDayIn`, over `box` in the layer's window,
     * without choosing the box or changing what the layer shows: one Earth
     * Search page while Sentinel-2 is on (the search skips boxes past the
     * 10 m limit), and one CMR page per HLS collection while HLS is on. No
     * connection is opened to the Sentinel-2 files, which only a tap reads.
     * @param {object} box Degrees box.
     * @param {{ signal?: AbortSignal }} [options]
     * @returns {Promise<object | null>} The catalog answer, or null when the
     *   box is refused. Rejects on abort.
     */
    async readClearDays(box, { signal } = {}) {
      const result = validateBox(box);
      if (!result.ok) return null;
      const found = await search({
        box: result.box,
        days: CATALOG_DAYS,
        now: now(),
        signal,
        s2: s2Supported && _sources.s2,
        nasa: _sources.hls,
        maxRecords: CMR_PAGE_SIZE,
        s2MaxItems: CLEAR_DAY_S2_ITEMS,
        preconnect: false,
      });
      signal?.throwIfAborted();
      return found;
    },

    /**
     * The clear day over `view` in a `readClearDays` answer for a box that
     * holds it, picked by START HERE's rules (`rankRules`, Max cloud
     * included): 10 m days count only over a view within the 10 m limit.
     * @param {object | null} answer
     * @param {object} view Degrees box.
     * @returns {{ day: string, resolutionM: number } | null} Null when no day
     *   is clear, none among the days a capped read holds whole, or a 30 m day
     *   would win while the capped Earth Search page may have left out the
     *   10 m day START HERE opens on. When a NASA collection failed, the day
     *   comes from the one that answered.
     * @throws {Error} When a collection failed and no day is clear, or Earth
     *   Search failed and a 30 m day would win: nothing is known then.
     */
    clearDayIn(answer, view) {
      if (!answer) return null;
      const tenMetreView = tenMetreAllowed(view);
      // Optical's own satellite filter, kept aside while another kind shows.
      const kept = optical()
        ? _satellites
        : (satellitePicks(_byKind.optical?.satellite) ?? []);
      const days = hlsDaysOver(answer, view).filter(
        (c) =>
          withinMaxCloud(c, _maxCloud) &&
          takenBy(c, kept) &&
          (!PRODUCTS[c.product].cog || tenMetreView),
      );
      const rules = rankRules(tenMetreView);
      const { candidate, reason } = rankLatest(days, rules);
      const failed = () => new Error('Imagery catalog unavailable');
      if (reason !== 'clear') {
        if (answer.errors?.length) throw failed();
        return null;
      }
      const resolutionM = PRODUCTS[candidate.product].resolutionM;
      // A 10 m day START HERE would take over this one may lie on or before
      // the Earth Search cut: in automatic detail any clear one, else one
      // within a day of this day. None can while only Landsat or VIIRS
      // satellites are ticked.
      const cut = answer.s2Cutoff;
      const tenMetreUnread =
        tenMetreView &&
        (!kept.length || kept.some((id) => id.startsWith('S2'))) &&
        resolutionM > 10 &&
        cut &&
        (rules.tenMetre === 'prefer' ||
          dayTime(candidate.day) - DAY_MS <= dayTime(cut));
      if (tenMetreUnread) {
        if (answer.errors?.some((e) => e.product === 'S2')) throw failed();
        return null;
      }
      return { day: candidate.day, resolutionM };
    },

    /**
     * The clear-day window: the UTC day it ends on and the sources it reads,
     * as one key ("2026-12-03 s2+hls"), or null while neither the 10 m nor
     * the 30 m source is on: no clear day can be offered then.
     * @returns {string | null}
     */
    clearDayWindow() {
      const read = [
        s2Supported && _sources.s2 && 's2',
        _sources.hls && 'hls',
      ].filter(Boolean);
      return read.length ? `${utcDay(now())} ${read.join('+')}` : null;
    },

    /** A 15 km box centred on a point. */
    boxFromPinAt(lon, lat) {
      const box = boxFromPin(lon, lat);
      return box ? chooseBox(box) : refuseBox('That point cannot anchor a box');
    },

    /**
     * A site's box from its outline's degrees box (`boxForSite`), chosen as
     * the person's. A site over the size cap shows its centre and says so.
     * @param {object} outline Degrees box; west > east across the dateline.
     * @returns {boolean}
     */
    boxFromOutline(outline) {
      const site = boxForSite(outline);
      if (!site) return refuseBox(NO_OUTLINE);
      const accepted = chooseBox(site.box);
      if (accepted && site.centred) {
        _notice = SITE_CENTRED;
        notify();
      }
      return accepted;
    },

    /**
     * Move focus in the strip (index into the shown cards). While the mode's
     * slot is empty the focused day previews after `FOCUS_DEBOUNCE_MS`, once
     * it is probed present.
     * @param {number} index
     */
    focus(index) {
      const list = stripList();
      if (!list.length) return;
      const next = Math.max(
        0,
        Math.min(list.length - 1, Math.trunc(Number(index)) || 0),
      );
      if (list[next].key === _focusKey) return;
      _focusKey = list[next].key;
      schedulePreviewFromFocus();
      resumeHandover();
      requestThumbnails();
      notify();
    },

    /** The strip reports which cards are on screen. */
    setVisibleRange(first, last) {
      const lo = Math.max(0, Math.trunc(Number(first)) || 0);
      const hi = Math.max(lo, Math.trunc(Number(last)) || lo);
      if (lo === _visible.first && hi === _visible.last) return;
      _visible = { first: lo, last: hi };
      requestThumbnails();
    },

    /**
     * Focus a day and preview it now (a card click). A day still being
     * probed is followed; an empty day never drapes and the previous preview
     * stays. With the mode's slots full the click only moves focus.
     * @param {string} key
     * @returns {boolean} Whether that day is now the preview.
     */
    preview(key) {
      const candidate = candidateFor(key);
      if (!sourceOn(candidate)) return false;
      if (stripList().includes(candidate)) _focusKey = candidate.key;
      if (!previewSlot() || !_enabled) {
        clearPending();
        _followKey = null;
        notify();
        return false;
      }
      if (activeSlotOf(candidate.key)) {
        applyPreview(null);
        notify();
        return false;
      }
      if (!drapable(candidate)) {
        clearPending();
        _followKey = availability(candidate) === 'empty' ? null : candidate.key;
        if (resumeHandover()) requestThumbnails();
        notify();
        return false;
      }
      _autoHeld = true;
      applyPreview(candidate.key);
      notify();
      return true;
    },

    /**
     * Take the preview off the map (Escape). Pinned days stay.
     * @returns {boolean} Whether a preview was showing or on its way.
     */
    clearPreview() {
      const had = Boolean(
        _pending || _followKey || _handoverDeferred || plan().preview,
      );
      applyPreview(null);
      if (had) {
        _autoHeld = true;
        notify();
      }
      return had;
    },

    /**
     * Pin a day in slot `a` or `b`, or unpin the slot with `null`. A day is
     * in one slot at most: pinning it in the other slot moves it. Empty days
     * cannot be pinned.
     * @param {'a'|'b'} slot
     * @param {string | null} key
     * @returns {boolean} Whether the pins changed.
     */
    setAssignment(slot, key) {
      if (!SLOT_IDS.includes(slot)) return false;
      const focusBefore = _focusKey;
      let next = null;
      if (key != null) {
        const candidate = candidateFor(key);
        if (!sourceOn(candidate) || availability(candidate) === 'empty')
          return false;
        next = candidate.key;
        if (stripList().includes(candidate)) _focusKey = next;
      }
      if (_assigned[slot] === next) {
        if (_focusKey !== focusBefore) notify();
        return false;
      }
      if (next && _assigned[OTHER_SLOT[slot]] === next)
        _assigned[OTHER_SLOT[slot]] = null;
      _assigned[slot] = next;
      // The preview belonged to the old pins; the next focus move brings it back.
      clearPending();
      _followKey = null;
      _handoverDeferred = false;
      _previewKey = null;
      _auto = null;
      // Unpinned on purpose: no automatic day takes the slot back.
      if (!next) _autoHeld = true;
      if (_enabled) {
        syncRender();
        requestThumbnails();
      }
      publish(['a', 'b']);
      notify();
      return true;
    },

    /** Export a Sentinel-2 candidate in the current box as PNG bytes, or null for no image. */
    async exportImage(candidate, { signal } = {}) {
      if (!_box || !PRODUCTS[candidate?.product]?.cog) return null;
      const geometry = exportGeometry(_box);
      const scale = geometry
        ? t('{metres} per pixel', {
            metres: displayMetres(
              Math.round(geometry.metresPerPixel * 10) / 10,
            ),
          })
        : '';
      const result = await renderer.exportImage(candidate, _box, {
        scale,
        signal,
        display: displayFor(_show) ?? defaultDisplay(_kind),
      });
      return result?.drawn && result.bytes ? result.bytes : null;
    },

    /**
     * Pin `key` in `slot`, or unpin it when it is already there.
     * @param {'a'|'b'} slot
     * @param {string} key
     * @returns {boolean} Whether the pins changed.
     */
    toggleAssignment(slot, key) {
      return layer.setAssignment(slot, _assigned[slot] === key ? null : key);
    },

    /**
     * Put another imagery kind on screen (the run's kind switch): its own
     * days, pins and settings come back, and the saved state follows.
     * @param {string} kind `'optical'` or a registered kind.
     * @returns {boolean} Whether the kind changed.
     */
    /**
     * Open an hour of frames at one of its steps (the time strip): the hour
     * becomes A and the map draws the picture `minute` minutes into it.
     * @param {string} key An hour's key, `PRODUCT:YYYY-MM-DDTHH`.
     * @param {number} minute Minutes into the hour, 0-59; rounded down to
     *   the product's step and held at the hour's last published one.
     * @returns {boolean} Whether anything changed; false for a refused hour.
     */
    setFrame(key, minute) {
      const step = candidateFor(key)?.stepMinutes;
      if (!step || !Number.isInteger(minute) || minute < 0 || minute > 59)
        return false;
      _playAt = null;
      return openFrame(key, minute - (minute % step));
    },

    /**
     * Play the time strip: one step a second through the hours listed,
     * oldest to newest and round again; false stops it.
     * @param {boolean} on
     * @returns {boolean} Whether it is playing now.
     */
    setPlaying(on) {
      if (!on || !frameSteps().length) {
        const was = _playTimer !== null;
        stopPlay();
        if (was) notify();
        return false;
      }
      if (_playTimer === null) {
        _playTimer = setTimeoutImpl(playStep, PLAY_STEP_MS);
        notify();
      }
      return true;
    },

    setKind(kind) {
      if (kind === _kind || !kindIds().includes(kind)) return false;
      layer.setParams({ kind });
      publish(['kind', ...KIND_VIEW_KEYS]);
      return true;
    },

    /**
     * Pick the SHOW preset for the kind on screen (both sides of A / B).
     * @param {string} id A preset id; '' or the default id is the default.
     * @returns {boolean} Whether it changed.
     */
    setShow(id) {
      const show = showFor(_kind, id);
      if (show === undefined || show === _show) return false;
      _show = show;
      if (_enabled) syncRender();
      publish(['show']);
      notify();
      return true;
    },

    /**
     * Tick satellites from the dropdown and keep them in the link.
     * @param {string[]} ids Satellite ids; none is Any.
     * @returns {boolean} Whether the ticks changed.
     */
    setSatellites(ids) {
      const before = layer.getParams().satellite;
      layer.setParams({ satellite: ids });
      if (layer.getParams().satellite === before) return false;
      publish(['satellite']);
      return true;
    },

    /**
     * Switch the mode: `image`, `basemap` (the pinned day against the
     * basemap) or `ab` (two pinned days). Pins survive a mode switch; the
     * B pin only drapes in `ab`.
     * @param {'image'|'basemap'|'ab'} mode
     * @returns {boolean} Whether the mode changed.
     */
    setMode(mode) {
      const next = modeFrom(mode);
      if (!next || next === _mode) return false;
      _mode = next;
      clearPending();
      _followKey = null;
      if (_enabled) syncRender();
      publish(['mode']);
      notify();
      return true;
    },

    /**
     * Turn the source groups on or off. Off takes their cards and drapes
     * away and labels their pins "Source off"; on restores them.
     * @param {{ s2?: boolean, hls?: boolean, viirs?: boolean }} next
     * @returns {boolean} Whether anything changed.
     */
    setSources(next) {
      const manualChanged = !_detailManual;
      _detailManual = true;
      if (
        !applySources(s2Supported ? next : { ...next, s2: false }) &&
        !manualChanged
      ) {
        searchForMissing();
        return false;
      }
      updateAutoPreview();
      searchForMissing();
      reconsiderLookback();
      publish(['detail', 'viirs']);
      if (_enabled) {
        syncRender();
        requestThumbnails();
      }
      notify();
      return true;
    },

    /** Show or hide confirmed-empty days in the strip. */
    setShowUnavailable(value) {
      if (Boolean(value) === _showUnavailable) return;
      _showUnavailable = Boolean(value);
      if (_enabled) requestThumbnails();
      notify();
    },

    /** Split position 0–1; the split control owns the scene write. */
    setSplit(value) {
      const next = clampUnit(value, _split);
      if (next === _split) return;
      _split = next;
      clearSplitTimer();
      _splitTimer = setTimeoutImpl(() => {
        _splitTimer = null;
        publish(['split']);
      }, SPLIT_PUBLISH_MS);
      notify('split');
    },

    /**
     * SWAP: trade the two sides of a live divider (A moves right and B left;
     * in VS BASEMAP the image moves right of the basemap). Again restores.
     * The divider position stays; nothing is published.
     * @returns {boolean} Whether a live swipe was swapped.
     */
    swapSides() {
      if (!_enabled || _destroyed || !swipeLive(plan())) return false;
      _swapped = !_swapped;
      syncRender({ comparison: false });
      notify();
      return true;
    },

    /**
     * Hatch Sentinel-2's cloud map over the shown days (or stop). A day
     * with no cloud map shows none; see `cloudsAvailable`.
     * @param {boolean} on
     */
    setShowClouds(on) {
      const next = Boolean(on);
      if (next === _showClouds) return;
      _showClouds = next;
      syncRender({ comparison: false });
      notify('showClouds');
    },

    /** One opacity for both drapes. */
    setAlpha(value) {
      const next = clampUnit(value, _alpha);
      if (next === _alpha) return;
      _alpha = next;
      for (const slotId of SLOT_IDS) renderer.setAlpha(slotId, next);
      notify('alpha');
    },

    /** Stop catalog/preview work owned by a cancelled voice action. */
    cancelPendingSearch() {
      // Without a note the emptied strip would read as "no imagery".
      if (_searching) _notice = msg('Search cancelled');
      cancelSearch();
      clearPending();
      syncRender();
      notify();
    },

    /**
     * Forget the box, the candidates, both pins, the preview and any pending
     * pick; reset opacity and split and cancel the box tool. Mode and
     * sources survive.
     */
    clear() {
      stopPlay();
      cancelSearch();
      clearPending();
      clearSplitTimer();
      _followKey = null;
      _toolHandler?.();
      thumbnails.clear();
      siteCloud.reset();
      _box = null;
      if (!_detailManual) applyTier('30m');
      _boxError = null;
      _refusalTarget = null;
      resetCatalog();
      _focusKey = null;
      _assigned.a = null;
      _assigned.b = null;
      _previewKey = null;
      _split = DEFAULT_SPLIT;
      // The kinds off screen lose their pins too: their days were this box's.
      for (const view of Object.values(_byKind)) {
        view.a = null;
        view.b = null;
        view.split = Math.round(DEFAULT_SPLIT * 100);
      }
      _swapped = false;
      if (_alpha !== 1) {
        _alpha = 1;
        for (const slotId of SLOT_IDS) renderer.setAlpha(slotId, 1);
      }
      _notice = msg('Box and images cleared');
      syncRender();
      publish([...BOX_EDGES, 'a', 'b', 'split']);
      notify();
    },

    /** Everything the panel renders. */
    getSnapshot() {
      reconcileFocus();
      const list = stripList();
      const focusIndex = Math.max(0, focusIndexIn(list));
      const ranked = rank(list);
      const waiting = siteWaiting();
      const shown = plan();
      const previewKey = shown.preview ? shown[shown.preview] : null;
      const pendingKey = _pending?.key || _followKey || null;
      // The focused day is its card's entry, so the readout sees the same
      // map and probe state the strip does.
      const candidates = list.map((candidate, index) => ({
        ...withSite(candidate),
        index,
        pinned:
          candidate.key === _assigned.a
            ? 'a'
            : candidate.key === _assigned.b
              ? 'b'
              : null,
        preview: candidate.key === previewKey,
        pending: candidate.key === pendingKey,
        drapable: drapable(candidate),
        thumbnail: thumbnailFor(candidate),
      }));
      const focus = candidates[focusIndex] || null;
      const comparing = swipeLive(shown);
      const satelliteMetres = {};
      for (const id of ARCHIVE_SATELLITE_IDS)
        for (const c of _candidates) {
          const metres = PRODUCTS[c.product]?.resolutionM;
          if (
            sourceOn(c) &&
            availability(c) !== 'empty' &&
            c.satellites?.includes(id) &&
            !(satelliteMetres[id] <= metres)
          )
            satelliteMetres[id] = metres;
        }
      return {
        enabled: _enabled,
        box: _box,
        boxSizeKm: _box ? boxSideKm(_box) : null,
        boxError: _boxError,
        /** An oversized box or view: the panel offers ZOOM IN. */
        zoomToFit: Boolean(_boxError && _refusalTarget),
        searching: _searching,
        /** The kinds to switch between; empty unless an app registered one. */
        kinds: kindList(),
        kind: _kind,
        show: _show,
        sources: { ..._sources },
        detail: {
          tier: tierOf(),
          auto: !_detailManual,
          prefer10m: preferTenMetre(),
        },
        /** Whether the 10 m product serves the box; follows the box itself. */
        tenMetreAllowed: !_box || tenMetreAllowed(_box),
        maxCloud: _maxCloud,
        /** Days with imagery that only the cloud limit keeps off the list. */
        cloudHiddenCount:
          _maxCloud === null
            ? 0
            : withoutEmpty(
                _candidates.filter((c) => sourceOn(c) && satelliteOn(c)),
              ).filter((candidate) => !filterListed(candidate)).length,
        /** Calendar days the cloud limit hides whole (cloudHiddenCount counts products). */
        cloudHiddenDays: cloudHiddenDays(list),
        /** The ticked satellites in display order; none is Any. */
        satellitePicks: [..._satellites],
        /** The satellites the source-on days came from, in display order. */
        satellites: Object.keys(satelliteMetres),
        /** Each of those satellites' finest resolution over its days, in metres. */
        satelliteMetres,
        /** Days with imagery that only the satellite filter keeps off the list. */
        satelliteHiddenCount: !_satellites.length
          ? 0
          : withoutEmpty(_candidates.filter(sourceOn)).filter(
              (candidate) => !satelliteOn(candidate),
            ).length,
        showUnavailable: _showUnavailable,
        hiddenCount: _showUnavailable
          ? 0
          : sourcedCandidates().length - list.length,
        candidates,
        focusIndex,
        focus,
        readout: focus
          ? formatCandidateReadout(focus, now(), READOUT_WORDS)
          : '',
        /** START HERE waits for the newest 10 m days' cloud over the box. */
        siteWaiting: waiting,
        recommended:
          ranked.candidate && !waiting
            ? {
                key: ranked.candidate.key,
                reason: ranked.reason,
                day: ranked.candidate.day,
                ageDays: daysBetween(ranked.candidate.day, now()),
                cloud:
                  siteCloudPct(ranked.candidate) ??
                  ranked.candidate.cloud?.max ??
                  null,
                // The figure is the cloud over the box, not the scene's.
                ...(siteCloudPct(ranked.candidate) !== null && { site: true }),
                ...(ranked.finer && { finer: true }),
              }
            : null,
        lookback: {
          state:
            _lookbackState === 'done' && lookbackMeasuring()
              ? 'searching'
              : _lookbackState,
          days: _lookbackState === 'done' ? LOOKBACK_DAYS : CATALOG_DAYS,
        },
        mode: _mode,
        pins: { a: imageSnapshot(_assigned.a), b: imageSnapshot(_assigned.b) },
        preview: {
          ...imageSnapshot(previewKey),
          slot: shown.preview,
          pending: pendingKey,
        },
        shown: { a: shown.a, b: shown.b, swipe: shown.swipe },
        /** The time strip's step (`frameSelection`) and every published step. */
        frame: frameSelection(),
        frameMinute: frameSelection()?.minute ?? 0,
        frameSteps: frameSteps(),
        playing: _playTimer !== null,
        today: utcDay(now()),
        alpha: _alpha,
        showClouds: _showClouds,
        // A shown day has a cloud map to hatch (Sentinel-2, or HLS S30
        // through its Sentinel-2 overpass).
        cloudsAvailable: SLOT_IDS.some((slotId) =>
          Boolean(cloudMapDay(candidateFor(shown[slotId]))),
        ),
        split: _split,
        swapped: _swapped,
        comparison: {
          active: comparing,
          suspended:
            shown.swipe !== 'none' &&
            swipeGranted() &&
            _hostInfo.kind === 'tileset',
        },
        // Only while the borrowed map is still the one showing: an operator
        // who switched back by hand is not told the imagery is on Esri.
        borrowedEsri:
          Boolean(_lease) &&
          _comparisonReady &&
          _leaseFromPhotoreal &&
          _leaseStackId !== null &&
          _mapStackController?.getActiveId() === _leaseStackId,
        notes: notes(),
        auto: _auto,
        toolActive: _toolActive,
        error:
          guidance() ||
          (!_searching &&
          !(optical() && _sources.viirs) &&
          catalogsFailed(_catalogErrors)
            ? msg('Imagery catalog unavailable')
            : null),
        notice: _notice,
      };
    },

    /**
     * @param {(snapshot: object, reason: string) => void} listener
     * @returns {() => void}
     */
    subscribe(listener) {
      _listeners.add(listener);
      return () => _listeners.delete(listener);
    },

    /**
     * The DETAIL switch (the coarsest resolution to list) and the Max cloud
     * slider, with how many days the limit leaves listed.
     */
    getRowControls() {
      const titles = {
        '10m': t('Only 10 m days: Sentinel-2 L2A, every 2–5 days'),
        '30m': t('Down to 30 m: adds Sentinel-2 and Landsat via HLS'),
        '250m': t('Down to 250 m: adds the VIIRS daily overview'),
      };
      return {
        segmented: {
          id: 'detail',
          label: t('Detail'),
          ariaLabel: t('Coarsest image detail to list'),
          options: tiers.map((tier) => ({
            id: 'detail-' + tier,
            label: displayMetres(parseInt(tier, 10)),
            title: titles[tier],
            active: tierOf() === tier,
            params: { detail: tier, viirs: false },
          })),
        },
        slider: {
          id: 'max-cloud',
          label: t('Max cloud'),
          ariaLabel: t('Highest cloud cover to list'),
          valueText:
            _maxCloud === null
              ? t('Any', { context: 'cloud filter' })
              : t('≤ {value}%', { value: _maxCloud }),
          min: 0,
          max: MAX_CLOUD_STEPS.length - 1,
          step: 1,
          value: MAX_CLOUD_STEPS.indexOf(
            _maxCloud === null ? 'any' : String(_maxCloud),
          ),
          ticks: MAX_CLOUD_STEPS.map((step, index) => ({
            at: index / (MAX_CLOUD_STEPS.length - 1),
            label:
              step === 'any' ? t('Any', { context: 'cloud filter' }) : step,
          })),
          params: (value) => ({ maxCloud: MAX_CLOUD_STEPS[Number(value)] }),
        },
        ...(_maxCloud !== null && {
          info: daysShown(
            stripList().length,
            withoutEmpty(_candidates.filter(sourceOn)).length,
          ),
        }),
      };
    },

    /**
     * What changed since the readout last asked, by reason (`state`,
     * `split`, `alpha`, `thumbnail`); asking clears it.
     * @returns {Set<string>}
     */
    takePanelChanges() {
      const changes = new Set(_panelChanges);
      _panelChanges.clear();
      return changes;
    },

    /**
     * Share-link and row options: box edges as integers at degrees ×
     * 100000, the `a` and `b` pins, `mode` (0 image, 1 basemap, 2 A / B),
     * `split` percent, `detail` tier (or source set matching no tier) and the
     * legacy `viirs` flag. A box set while the layer is off is kept at enable
     * even off screen, unless its origin is `local-restore`, or
     * `share-restore` and the restore leaves the layer off.
     * @param {object} params
     * @param {{ origin?: string }} [options]
     * @returns {boolean}
     */
    setParams(params, { origin = 'programmatic' } = {}) {
      if (!params || typeof params !== 'object') return false;
      _applyingParams = true;
      try {
        let changed = false;
        // Another kind: keep this one's pins and settings, take that one's
        // back (the call's own values win), and search its products only.
        const kindSwitch =
          typeof params.kind === 'string' &&
          params.kind !== _kind &&
          kindIds().includes(params.kind);
        if (kindSwitch) {
          _byKind[_kind] = kindView();
          const kept = _byKind[params.kind] ?? KIND_VIEW_DEFAULTS;
          delete _byKind[params.kind];
          _kind = params.kind;
          _show = '';
          params = { ...kept, ...params };
          cancelSearch();
          clearPending();
          _followKey = null;
          _previewKey = null;
          thumbnails.clear();
          siteCloud.reset();
          resetCatalog();
          _focusKey = null;
          changed = true;
        }
        const show =
          typeof params.show === 'string'
            ? showFor(_kind, params.show)
            : undefined;
        if (show !== undefined && show !== _show) {
          _show = show;
          changed = true;
        }
        const wasManual = _detailManual;
        const incomingBox = BOX_EDGES.every((edge) => params[edge] != null)
          ? dequantizeBox(params)
          : null;
        if (tiers.includes(params.detail)) {
          _detailManual = true;
          changed = applyTier(params.detail);
        } else if (SOURCE_SETS.includes(params.detail)) {
          const on = new Set(params.detail.split('+'));
          _detailManual = true;
          changed = applySources({
            s2: s2Supported && on.has('s2'),
            hls: on.has('hls'),
            viirs: on.has('viirs'),
          });
        } else if (params.viirs === true) {
          _detailManual = true;
          changed = applyTier('250m');
        } else if (params.detail === 'auto') {
          _detailManual = false;
          changed = applyTier('30m');
        }
        changed ||= wasManual !== _detailManual;
        if (MAX_CLOUD_STEPS.includes(params.maxCloud)) {
          const limit = maxCloudPercent(params.maxCloud);
          if (limit !== _maxCloud) {
            _maxCloud = limit;
            dropHiddenPreview();
            changed = true;
          }
        }
        const picks = satellitePicks(params.satellite);
        if (picks && picks.join() !== _satellites.join()) {
          _satellites = picks;
          dropHiddenPreview();
          changed = true;
        }
        if (incomingBox && applyBox(incomingBox)) _boxOrigin = origin;
        if (changed) updateAutoPreview();
        searchForMissing();
        if (changed) reconsiderLookback();
        // Read before the pins so a link's framing is in place when its
        // comparison first renders. Local storage never keeps the split, so
        // only a non-default value can have come from a link.
        if (params.split != null && Number.isFinite(Number(params.split))) {
          _split = clampUnit(Number(params.split) / 100, _split);
          _splitFromLink = _split !== DEFAULT_SPLIT;
        }
        const mode = params.mode == null ? null : modeFrom(params.mode);
        if (mode && mode !== _mode) {
          _mode = mode;
          changed = true;
        }
        if ('a' in params || 'b' in params) {
          clearPending();
          _followKey = null;
          _handoverDeferred = false;
          for (const slotId of SLOT_IDS) {
            if (slotId in params)
              _assigned[slotId] = parseCandidateKey(params[slotId])
                ? params[slotId]
                : null;
          }
          if (_assigned.a && _assigned.a === _assigned.b) _assigned.b = null;
          _previewKey = null;
          _auto = null;
          const pinned = _assigned.a || _assigned.b;
          if (pinned && candidateFor(pinned)) _focusKey = pinned;
          // No search is coming to pick a day for an area already listed.
          if (!pinned && _candidates.length && !_searching) autoPreview();
          changed = true;
        }
        if (changed && _enabled) {
          syncRender();
          requestThumbnails();
        }
        notify();
        return true;
      } finally {
        _applyingParams = false;
      }
    },

    getParams() {
      const quantized = quantizeBox(_box);
      return {
        west: quantized?.west ?? null,
        south: quantized?.south ?? null,
        east: quantized?.east ?? null,
        north: quantized?.north ?? null,
        a: _assigned.a,
        b: _assigned.b,
        mode: MODES.indexOf(_mode),
        split: Math.round(_split * 100),
        viirs: false,
        detail: _detailManual ? (tierOf() ?? sourceSet()) : 'auto',
        maxCloud: _maxCloud === null ? 'any' : String(_maxCloud),
        satellite: satelliteParam(_satellites),
        kind: _kind,
        show: _show,
      };
    },

    /**
     * The days found, the ones the satellite and Max cloud filters keep off
     * the list included, with their cloud over the box: what a run keeps.
     * @returns {Array<object>}
     */
    unfilteredCandidates() {
      return withoutEmpty(_candidates.filter(sourceOn)).map(withSite);
    },

    /**
     * The other kinds' pins and settings (link form), for a run to keep.
     * @returns {Record<string, object>}
     */
    getKindStashes() {
      return Object.fromEntries(
        Object.entries(_byKind).map(([kind, view]) => [kind, { ...view }]),
      );
    },

    /**
     * Puts back what a run kept of the kinds not on screen; call after the
     * kind on screen is set. Unknown kinds and keys are dropped.
     * @param {Record<string, object> | null | undefined} stashes
     */
    restoreKindStashes(stashes) {
      if (!stashes || typeof stashes !== 'object') return;
      const known = kindIds();
      _byKind = Object.fromEntries(
        Object.entries(stashes)
          .filter(
            ([kind, view]) =>
              kind !== _kind &&
              known.includes(kind) &&
              view &&
              typeof view === 'object',
          )
          .map(([kind, view]) => [
            kind,
            Object.fromEntries(
              KIND_VIEW_KEYS.map((key) => [
                key,
                view[key] ?? KIND_VIEW_DEFAULTS[key],
              ]),
            ),
          ]),
      );
    },

    /**
     * The latest Sentinel-2 or Landsat day whose footprints cover the point,
     * using the loaded catalog. A daily overview is an area result: its
     * thumbnail can show pixels without verifying coverage at the point.
     * Before an area is chosen or outside it, {value: null, reason} explains
     * the missing reading. Returns null while off or with no day at the point.
     */
    getValueAt(lat, lon) {
      if (!_enabled) return null;
      // Imagery is searched inside the chosen area only: outside it there is
      // nothing to read, which is not the same as no pass.
      if (!_box) return { value: null, reason: t('No area chosen') };
      const points = pointBoxMatches(_box, lon, lat);
      if (!points.length)
        return { value: null, reason: t('Outside the chosen area') };
      const crossesDateline = _box.west > _box.east;
      const hasPointBox = (boxes, key) =>
        boxes?.some((box) => boxKey(box) === key);
      const usable = (candidate) =>
        sourceOn(candidate) &&
        filterListed(candidate) &&
        PRODUCTS[candidate.product] &&
        availability(candidate) !== 'empty';
      const newest = (list) =>
        list.reduce(
          (best, candidate) =>
            !best || timeOf(candidate) > timeOf(best) ? candidate : best,
          null,
        );
      const hls = newest(
        _candidates
          .filter(
            (candidate) =>
              usable(candidate) && !PRODUCTS[candidate.product].overview,
          )
          .map((candidate) => {
            const empty = thumbnailFor(candidate)?.emptyBoxes;
            for (const point of points) {
              if (hasPointBox(empty, point.key)) continue;
              const match = candidateAtPoint(candidate, point.lon, lat);
              if (match) return match;
            }
            return null;
          })
          .filter(Boolean),
      );
      const found =
        hls ||
        newest(
          _candidates.filter((candidate) => {
            if (
              !sourceOn(candidate) ||
              !PRODUCTS[candidate.product]?.overview ||
              availability(candidate) !== 'present'
            )
              return false;
            if (!crossesDateline) return true;
            const present = thumbnailFor(candidate)?.availableBoxes;
            return points.some((point) => hasPointBox(present, point.key));
          }),
        );
      if (!found) return null;
      const product = PRODUCTS[found.product];
      const hourly = Number.isInteger(found.hour);
      const end = hourly
        ? Date.parse(timeOf(found, minuteOf(found)))
        : Date.parse(found.timeRange?.end);
      const at = Number.isFinite(end) ? end : dayTime(found.day);
      return {
        value: hourly ? imageWhen(found) : READOUT_WORDS.date(found.day),
        detail: [
          // A 10 m day is told from HLS Sentinel-2 by its sensor line.
          t(product.cog ? product.sensor : product.name),
          displayMetres(product.resolutionM),
          product.overview
            ? t('Area imagery · point coverage unknown')
            : product.cloud === false
              ? ''
              : READOUT_WORDS.cloud(found.cloud),
        ]
          .filter(Boolean)
          .join(' · '),
        ...(Number.isFinite(at) ? { at } : {}),
      };
    },

    getStats() {
      // Without a controller subscription the stats poll is the only steady
      // heartbeat, so it doubles as the map-stack watch.
      if (!_unsubscribeMap) followMap();
      const failures = _searching ? [] : _catalogErrors.filter(sourceOn);
      const unavailable =
        catalogsFailed(failures) && !_candidates.some(drapable);
      return {
        count: _candidates.length,
        loading: _searching,
        lastUpdate: _lastUpdate,
        error: guidance() || failures.map(catalogNote).join(' · ') || null,
        ...(unavailable ? { status: 'unavailable' } : {}),
      };
    },

    /** Renderer, host and lease state for tests and the live gate. */
    diagnostics() {
      const shown = plan();
      return {
        host: _hostInfo.kind,
        ownedCount: renderer.ownedCount(),
        lease: Boolean(_lease),
        releasing: Boolean(_releasing),
        mode: _mode,
        pins: { ..._assigned },
        preview: _previewKey,
        shown,
        pending: _pending ? _pending.key : undefined,
        following: _followKey,
        splitFromLink: _splitFromLink,
      };
    },
  };
  return layer;
}
