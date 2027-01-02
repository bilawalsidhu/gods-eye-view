import { declareDetectionFields } from '../../data/detectionFields.js';
import {
  DetectionSource,
  FLAG_SKIP_LABEL,
  FLAG_TRACKED,
  NUM_FRP,
  NUM_SALIENCE,
} from '../../data/detectionSource.js';
import { insertRanked } from '../../data/insertRanked.js';
import { greatCircleKm } from '../../geoDistance.js';
import { fireId } from './model.js';
import {
  FIRMS_OVERLAY_SOURCE_ID,
  fireDetectionKey,
  isFireDetectionKey,
  formatFrpMw,
} from '../../data/firmsLabels.js';
import {
  FIRMS_CONFIDENCE_MODES,
  FRP_SLIDER_TICKS,
  FRP_RAMP,
  frpForSliderPosition,
  normalizeFireFilter,
  rampTrackGradient,
  sliderPositionForFrp,
} from '../../data/firmsIntensity.js';
import { formatNumber, t } from '../../i18n/index.js';
import { firmsWindowLabel } from './windowLabel.js';
import { HOUR_MS, MINUTE_MS, noteShownAge } from '../../ui/ageTick.js';
import {
  FIRE_DETECTION_HORIZON_LIFT_M,
  LOD_LEVELS,
  REFRESH_INTERVAL_MS,
  isFirmsOrbitalQuiet,
} from './policy.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { worldClock } from '../../time/worldClock.js';
import { canvasOf } from '../../render/rendererOf.js';
import {
  getSpotlightMode,
  getSpotlightRevision,
  isSpotlightMatch,
  layerMatchesSpotlightTarget,
} from '../../data/spotlight.js';

/**
 * A refresh's fires listed a paint: a day's fires (some 100,000) listed in
 * one paint hold it for about 200 ms.
 */
const LISTED_A_PAINT = 6_000;
/** And those looked at a paint, to count the new ones first. */
const COUNTED_A_PAINT = 30_000;
/**
 * And those a bigger cap adds a paint: all new to the list, so each costs
 * more than a refresh's, most of which are listed already.
 */
const ADDED_A_PAINT = 3_000;
/** The furthest a playing timeline's next snapshot is past the one before. */
const NEXT_SNAPSHOT_MS = 2 * HOUR_MS;

/** Slider resolution: whole-percent positions along the log axis. */
const SLIDER_STEPS = 1000;
/**
 * Upper bound on Spotlight-matched fires admitted to the detection-callout
 * path while FIRMS is in orbital quiet (> 3,150 km). Keeps global fire
 * spotlights visibly highlighted without flooding orbital view.
 */
const ORBITAL_SPOTLIGHT_MAX_FIRES = 24;

/**
 * One pooled fire of `getDetectableObjects`, refilled each call. A class
 * rather than an object literal: literals that start with the same property
 * names share V8's shape, and other code storing a non-number in `lat`, `lon`
 * or `frp` of such a literal makes every double written to those fields a new
 * heap number. With a shape of its own, writes go in place.
 */
class FireDetectable {
  constructor() {
    this.sourceId = '';
    this.position = null;
    this.lat = 0.5;
    this.lon = 0.5;
    this.id = 'FIRE';
    this.metric = '';
    this.type = 'FIRE';
    this.tier = 'fire';
    this.frp = 0.5;
    this.salience = 0;
    this.cardSourceId = FIRMS_OVERLAY_SOURCE_ID;
    this.cardEntryId = '';
    this.skipLabel = false;
    // In the order `getDetectableObjects` first gave them (height, width).
    this.bracketHalfHeight = 0.5;
    this.bracketHalfWidth = 0.5;
    // Detection's own fields, declared as the other layers' objects declare
    // them: added as detection first wrote each, the pooled fires came to
    // differ in shape, and each number written into them was boxed.
    declareDetectionFields(this);
  }
}

/**
 * A fire as Context's lists measure it (`getSeenRecords`): its id and
 * position, and its detection key formatted when first read. A class, so a
 * shown set of tens of thousands of fires does not make a getter, a closure
 * and its scope for each.
 */
class SeenFire {
  #fire;
  #key;

  constructor(fire, id) {
    this.#fire = fire;
    this.id = id;
    this.lat = fire.lat;
    this.lon = fire.lon;
    this.name = id;
  }

  get key() {
    return (this.#key ??= fireDetectionKey(this.#fire));
  }
}

export function createQueries({
  layerState,
  services,
  components,
  config,
  feed,
}) {
  const { id, name, icon, source } = config;

  // WeakMap keyed by FRP-sorted feed array so replaced feeds remain
  // immediately GC-eligible. Invalidated on Spotlight revision or 1-second
  // clock bucket (for time-dependent `ageHours` predicates), and keeps all
  // FRP-sorted matches so the 24-fire cap is applied after horizon culling.
  const orbitalSpotlightCache = new WeakMap();

  function orbitalSpotlightMatches() {
    const sorted = layerState._firesByFrp;
    if (!Array.isArray(sorted) || !sorted.length) return [];
    const rev = getSpotlightRevision();
    const sec = Math.floor(Date.now() / 1000);
    const cached = orbitalSpotlightCache.get(sorted);
    if (cached && cached.rev === rev && cached.sec === sec) {
      return cached.matches;
    }
    const matches = [];
    for (let i = 0; i < sorted.length; i++) {
      const fire = sorted[i];
      const spotId = fire?.id ?? fireId(fire);
      if (isSpotlightMatch(id, spotId, fire)) {
        matches.push(fire);
      }
    }
    orbitalSpotlightCache.set(sorted, { rev, sec, matches });
    return matches;
  }

  /** Whole-megawatt label for a slider value or tick ("0", "20", "1 000"). */
  function frpLabel(frp) {
    return formatNumber(frp, { maximumFractionDigits: 0 });
  }

  const confidenceLabels = () => ({
    all: t('All', { context: 'fire confidence filter' }),
    nominal: t('Nominal+', { context: 'fire confidence filter' }),
    high: t('High', { context: 'fire confidence filter' }),
  });

  const confidenceTitles = () => ({
    all: t(
      'Every detection — many of the strongest fires are rated low confidence',
    ),
    nominal: t('Nominal and high confidence detections'),
    high: t('High confidence detections only'),
  });

  const numericConfidence = (fire) =>
    (fire.confidenceIsNumeric ?? fire.sensor === 'MODIS') &&
    Number.isFinite(fire.confidence)
      ? fire.confidence
      : null;

  function contextRecord(fire, withDetectionKey = true) {
    const record = components.model.mapAnalystRecord(fire);
    if (withDetectionKey) record.key = fireDetectionKey(fire);
    const confidenceWord = Number.isFinite(fire.confidence)
      ? components.model.confidenceLabel(
          components.model.confidenceBucket(fire.confidence),
        )
      : '';
    const confidence = numericConfidence(fire);
    record.confidence = confidence ?? (confidenceWord || null);
    Object.defineProperty(record, 'presentation', {
      enumerable: false,
      value: {
        numericConfidence: confidence,
        confidenceWord,
        frpAt: Number.isFinite(record.frp)
          ? sliderPositionForFrp(record.frp)
          : null,
      },
    });
    return record;
  }

  /** A light record (id, position); its detection key is formatted when read. */
  const seenRecord = (fire) => new SeenFire(fire, fireId(fire));

  // Context rereads these on every refresh: built once per shown set.
  const seenMemo = { of: null, records: [] };
  const outMemo = { of: null, out: [], key: '', value: { rows: [], total: 0 } };
  const byDistance = (a, b) => a.distanceKm - b.distanceKm;

  function excludedFires() {
    if (outMemo.of !== layerState._fires) {
      const shown = new Set(layerState._fires);
      outMemo.of = layerState._fires;
      outMemo.out = layerState._allFires.filter((fire) => !shown.has(fire));
      outMemo.key = '';
    }
    return outMemo.out;
  }

  /**
   * The row's status words for `getStats`, and the age they give when they
   * say 'LIVE · updated' (absent when they say anything else).
   * @param {number} now
   * @returns {{label: string, liveAge?: number}}
   */
  function statusLabel(now) {
    if (layerState._loading)
      return {
        label: layerState._fires.length ? t('refreshing...') : t('loading...'),
      };
    if (layerState._keyRequired) return { label: t('KEY REQUIRED') };
    // A refresh that failed says so, cached fires shown or not.
    if (layerState._error) return { label: layerState._error };
    // Cached fires: the row says how old they are (or Cached), once.
    if (layerState._stale) return { label: '' };
    const failed = layerState._sources?.filter((s) => s?.ok === false) || [];
    if (failed.length)
      return {
        label: t('PARTIAL · {sources} unavailable', {
          sources: failed.map((s) => s.source).join(', '),
        }),
      };
    if (Number.isFinite(layerState._at))
      return { label: firmsWindowLabel(layerState._at) };
    if (!layerState._lastUpdate) return { label: '' };
    const age = now - layerState._lastUpdate;
    return {
      label: t('LIVE · updated {age}', {
        age: components.model.formatAgoMinutes(age),
      }),
      liveAge: Math.max(0, age),
    };
  }

  /**
   * `getStats` words the live age outside `collectShownAges`; the panel
   * collects ages while it builds this row's controls, so note the age here.
   * The noted value is not the age: its ageTick step ends when
   * `formatAgoMinutes` (model.js) re-words it (each minute; from 90 min,
   * each half hour past the hour, where the rounded hour changes). Change
   * both together.
   */
  function noteLiveAge() {
    const age = statusLabel(Date.now()).liveAge;
    if (age === undefined) return;
    noteShownAge(
      age < 90 * MINUTE_MS
        ? MINUTE_MS + (age % MINUTE_MS)
        : HOUR_MS + ((age - 30 * MINUTE_MS) % HOUR_MS),
    );
  }

  const methods = {
    /**
     * Every fire the filter shows, so Context lists the nearest past the view
     * when few are in it. Records are built only for this read.
     */
    getSeenRecords() {
      if (!layerState._enabled) return [];
      if (seenMemo.of === layerState._firesByFrp) return seenMemo.records;
      seenMemo.of = layerState._firesByFrp;
      // Light records (id, position): the list measures every one.
      seenMemo.records = layerState._firesByFrp.map(seenRecord);
      return seenMemo.records;
    },

    /**
     * Keep one fire drawn past the filter and the band's cap (a pick from the
     * "Outside the filter" list) so its marker and card show; null lets it go.
     * @param {?string} key A fire detection key.
     */
    revealFire(key) {
      const next = key || null;
      if (next && !components.ingestion.firesWithKeys(new Set([next])).size)
        return false;
      if (next === layerState._revealedKey) return true;
      layerState._revealedKey = next;
      if (!layerState._allFires.length) return true;
      components.ingestion.applyFilter();
      if (layerState._enabled) components.rendering.renderCurrentLod(true);
      layerState._panel?.invalidate();
      return true;
    },

    /** The fire kept drawn past the filter, or null. */
    revealedFireKey() {
      return layerState._revealedKey;
    },

    getFilteredOutCount() {
      return layerState._enabled
        ? layerState._allFires.length - layerState._fires.length
        : 0;
    },

    /**
     * The fires the filter leaves out, nearest to a point first, for Context
     * to list past the shown ones. Light records with their fire power.
     */
    getFilteredOutNearest(lat, lon, limit = 5) {
      if (
        !layerState._enabled ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon)
      )
        return { rows: [], total: 0 };
      const excluded = excludedFires();
      const memoKey = `${lat},${lon},${limit}`;
      if (outMemo.key === memoKey) return outMemo.value;
      const center = { lat, lon };
      // The `limit` nearest, kept in order in one pass.
      const nearest = [];
      if (limit > 0)
        for (const fire of excluded) {
          const distanceKm = greatCircleKm(center, fire);
          insertRanked(nearest, { fire, distanceKm }, limit, byDistance);
        }
      const rows = nearest.map(({ fire, distanceKm }) => ({
        id: fireId(fire),
        frp: Number.isFinite(fire.frp) ? fire.frp : null,
        key: fireDetectionKey(fire),
        lat: fire.lat,
        lon: fire.lon,
        distanceKm,
      }));
      outMemo.key = memoKey;
      outMemo.value = { rows, total: excluded.length };
      return outMemo.value;
    },

    // Nearby needs every shown position, even when many stronger fires lie
    // elsewhere. Only its retained rows and text matches need analyst fields.
    getNearbyContextPoints() {
      return {
        points: layerState._enabled ? layerState._firesByFrp.values() : [],
        recordForPoint: contextRecord,
      };
    },

    // FIRE- indices can change between snapshots. A Context detection key
    // identifies the observed fire even when another fire shares its position.
    getContextRecord(key) {
      const sprite = key.startsWith('firms-');
      if (!sprite && !isFireDetectionKey(key)) return undefined;
      if (!layerState._enabled) return null;
      if (sprite) {
        const fire = layerState._pickIndexById.get(key);
        return fire ? contextRecord(fire) : null;
      }
      const [, lat, lon] = key.split(':', 3);
      const latitude = Number(lat);
      const longitude = Number(lon);
      for (const fire of layerState._firesByFrp) {
        if (
          Math.abs(fire.lat - latitude) > 0.0001 ||
          Math.abs(fire.lon - longitude) > 0.0001
        )
          continue;
        if (fireDetectionKey(fire) === key) return contextRecord(fire);
      }
      return null;
    },

    /** Return the selected detection as a plain record for application consumers. */
    getSelectedInfo() {
      const fire = layerState._selectedFire;
      if (!fire) return null;
      const confidence = numericConfidence(fire);
      return {
        id: fireDetectionKey(fire),
        label: components.model.detectionLabel(fire),
        latitude: fire.lat,
        longitude: fire.lon,
        frp: fire.frp,
        confidencePct: confidence === null ? null : confidence * 100,
        observedAt:
          Number.isFinite(fire.acqMs) && fire.acqMs > 0 ? fire.acqMs : null,
        source:
          fire.provider === 'conae-goes'
            ? 'CONAE GOES'
            : fire.sensor || fire.satellite || null,
      };
    },

    id,

    name,

    icon,

    source,

    // The one data-layer control a provider key gates: the proxy answers
    // 503 {error:'no_key'} without a FIRMS key. Declared as a key-registry id
    // rather than an env-var string, so the panel can name the key from the
    // one place that owns what each key is called.
    requiresKeyId: 'firms',

    // Live layer: the manager calls update() every 10 minutes while enabled,
    // which refetches through the /api/firms proxy (the proxy's 30 min TTL —
    // not this interval — is what protects the upstream FIRMS quota).
    updateInterval: REFRESH_INTERVAL_MS,

    /**
     * The intensity filter as layer options (share token `w`, owner
     * `local-firms` in layerState.js).
     * @returns {{minFrp: number, confidence: string}}
     */
    getParams() {
      return { ...layerState._filter };
    },

    /**
     * Apply a (partial) intensity filter. Invalid fields keep their current
     * value. The filter runs in one place (ingestion.applyFilter) and the LOD
     * rebuild re-derives markers, cells, cards and context registrations from
     * the shown set. The selected fire and one picked from Context's
     * outside-the-filter list stay drawn past it.
     * @param {{minFrp?: number, confidence?: string}} params
     * @returns {boolean} True — the request is always accepted.
     */
    setParams(params = {}) {
      const next = normalizeFireFilter(params, layerState._filter);
      if (
        next.minFrp === layerState._filter.minFrp &&
        next.confidence === layerState._filter.confidence
      )
        return true;
      layerState._filter = next;
      if (!layerState._allFires.length) return true;
      components.ingestion.applyFilter();
      // The selected fire stays shown past the filter (ingestion.applyFilter).
      if (layerState._enabled) components.rendering.renderCurrentLod(true);
      layerState._panel?.invalidate();
      return true;
    },

    /**
     * Filters on the Active Fires layer and item cards in Context: the minimum-FRP
     * slider whose track is painted with the intensity ramp (so it doubles as
     * the legend), the All / Nominal+ / High confidence switch, and the
     * "N of M shown" counter.
     */
    getRowControls() {
      noteLiveAge();
      const { minFrp, confidence } = layerState._filter;
      const labels = confidenceLabels();
      const titles = confidenceTitles();
      const shown = layerState._count;
      const total = layerState._totalCount;
      return {
        filtersInCard: true,
        slider: {
          id: 'min-frp',
          label: t('Fire intensity (FRP)'),
          ariaLabel: t('Minimum fire radiative power, megawatts'),
          valueText:
            minFrp > 0
              ? t('≥ {value} MW', { value: frpLabel(minFrp) })
              : t('All', { context: 'fire intensity filter' }),
          min: 0,
          max: SLIDER_STEPS,
          step: 1,
          value:
            minFrp > 0
              ? Math.max(
                  1,
                  Math.round(sliderPositionForFrp(minFrp) * SLIDER_STEPS),
                )
              : 0,
          track: rampTrackGradient(),
          // Colour band positions (0..1) for the stepped ramp.
          bands: FRP_RAMP.map((stop, i) => [
            sliderPositionForFrp(stop.minFrp),
            i + 1 < FRP_RAMP.length
              ? sliderPositionForFrp(FRP_RAMP[i + 1].minFrp)
              : 1,
          ]),
          ticks: FRP_SLIDER_TICKS.map((frp) => ({
            at: sliderPositionForFrp(frp),
            label: frpLabel(frp),
          })),
          params: (value) => ({
            minFrp: frpForSliderPosition(Number(value) / SLIDER_STEPS),
          }),
        },
        segmented: {
          id: 'confidence',
          label: t('Confidence'),
          ariaLabel: t('Detection confidence'),
          options: FIRMS_CONFIDENCE_MODES.map((mode) => ({
            id: `confidence-${mode}`,
            label: labels[mode],
            title: titles[mode],
            active: mode === confidence,
            params: { confidence: mode },
          })),
        },
        info: total
          ? t('{shown} of {total} shown', {
              shown: formatNumber(shown),
              total: formatNumber(total),
            })
          : '',
      };
    },

    /**
     * Layer stats for the data panel. Degraded feed states surface through
     * `error` (established qa-failstate pattern: a dead feed must never look
     * like a healthy empty layer) with a matching human `loadingLabel`:
     * 'LIVE · updated Xm ago' fresh, '24 h to MM-DD HH:MM UTC' for a
     * snapshot that ends at a set time (`at`), 'KEY REQUIRED' keyless. Past-
     * TTL cache the proxy served is no fault: `stale` with its age, 'Updated
     * Xh ago', and no `error`.
     */
    getStats() {
      const { label: loadingLabel } = statusLabel(Date.now());
      return {
        // Shown (filtered) detections; `total` is the loaded payload.
        count: layerState._count,
        total: layerState._totalCount,
        cells: layerState._cellCount,
        sources: layerState._sources,
        lastUpdate: layerState._lastUpdate,
        loading: layerState._loading,
        stale: layerState._stale,
        // One of the satellites' feeds did not answer: its fires are missing.
        partial:
          layerState._allFiresPayload?.sources?.some?.(
            (source) => source?.ok === false,
          ) === true,
        // The end of the 24 hours shown when the snapshot ends at a set time;
        // null for the trailing 24 hours to now.
        at: Number.isFinite(layerState._at) ? layerState._at : null,
        // The machine-readable half of the keyless state, ahead of the human
        // strings below: without it "no key configured" is indistinguishable
        // from a broken feed, and the row reads as a fault instead of a step
        // the operator can take.
        keyRequired: layerState._keyRequired,
        // Cached fires alone are no error (the row shows their age); a
        // refresh that failed is one, whatever is still shown.
        error: layerState._keyRequired
          ? t('KEY REQUIRED')
          : layerState._error || null,
        loadingLabel,
      };
    },

    /**
     * Strongest currently-loaded detection (by FRP) for voice targeting
     * ("take me to the biggest fire").
     * @returns {{latitude: number, longitude: number, frp: number, label: string}|null}
     */
    getStrongestFire() {
      const strongest = layerState._firesByFrp.length
        ? layerState._firesByFrp[0]
        : null;
      if (!strongest) return null;
      return {
        latitude: strongest.lat,
        longitude: strongest.lon,
        frp: strongest.frp,
        label: components.model.detectionLabel(strongest),
      };
    },

    /**
     * Detection-overlay seam: walks the FRP-sorted index strongest-first up to
     * `maxCount` (default 400), reusing pooled records for zero per-frame GC.
     * Coordinates `cardSourceId`/`cardEntryId` with FIRMS world-overlay cards
     * so detection brackets never double-label an active fire card.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<Object>}
     */
    /**
     * The FRP walk as a detection source: the same fires, in the same order
     * (the selected fire first, then by power up to `maxCount`), each at its
     * anchor, made again only when the fires or the selected fire change;
     * a cap changed alone cuts the walk or lists on from where it stopped,
     * as a walk made again would leave it (`recapWalk`); when only the
     * anchor heights change (`fireAnchorRevision`) just its points are
     * read again. A refresh of many fires is listed over several paints
     * (`listPart`), and so are the many a bigger cap adds (`listOn`), the
     * walk before read until they are. `query.ahead`, a bigger cap likely to be
     * asked for next, has the fires up to it listed meanwhile, past the order
     * given: asked for, they are there, and asked for no more, they are kept. The floor cells its
     * fires read are pinned (`pinFireAnchor`) while they are listed, so they
     * stay however long nothing reads them. Null (objects instead,
     * `getDetectableObjects`) at orbital heights, where the walk is kept
     * unpinned for the way back (`quietWalk`), and for `drawnOnly` asks;
     * an ask with no query reads the last walk (and lists its part of what
     * is being listed).
     */
    getDetectionSource(query) {
      if (!query) {
        if (!detect.used) return null;
        // A paint that reads the last walk again lists its part too; the
        // next ask with a query takes them.
        if (coming.fires !== null && coming.fires === layerState._firesByFrp)
          listPart(
            coming.fires,
            coming.selected,
            coming.maxCount,
            coming.revision,
          );
        else if (
          growing.maxCount !== 0 &&
          detect.fires === layerState._firesByFrp
        )
          listOn();
        return detect.source;
      }
      const wasUsed = detect.used;
      detect.used = false;
      if (!layerState._enabled || !layerState._firesByFrp.length) {
        forgetWalk();
        return null;
      }
      // Objects instead (see above): the walk and its pins are let go, so
      // none is kept while the source is not read.
      if (query.drawnOnly) {
        forgetWalk();
        return null;
      }
      const camHeightM = components.viewport?.cameraHeight?.();
      const wasQuiet = layerState._orbitalQuiet === true;
      const orbitalQuiet = isFirmsOrbitalQuiet(camHeightM, wasQuiet);
      if (orbitalQuiet !== wasQuiet) {
        layerState._orbitalQuiet = orbitalQuiet;
        components.cards?.rebuildAmbientLabels?.();
      }
      if (orbitalQuiet) {
        quietWalk();
        return null;
      }
      const maxCount = Number.isFinite(query.maxCount)
        ? Math.max(1, Math.floor(query.maxCount))
        : 400;
      const ahead = Number.isFinite(query.ahead)
        ? Math.max(maxCount, Math.floor(query.ahead))
        : maxCount;
      detect.asked = maxCount;
      const fires = layerState._firesByFrp;
      const selectedFire = layerState._selectedFire;
      const revision = services.anchors?.fireAnchorRevision?.() ?? null;
      // Listing a refresh wrote what it says of the fires both list, so the
      // walk's own fires come back before it is done are listed again.
      const isNew =
        detect.fires !== fires ||
        detect.selected !== selectedFire ||
        coming.fires !== null;
      // Another refresh before one is listed is listed at once, so that a
      // feed that never stops cannot keep the first walk.
      const inParts =
        isNew &&
        (coming.fires === null || coming.fires === fires) &&
        mayListInParts(fires, selectedFire, ahead, wasUsed);
      if (inParts && listPart(fires, selectedFire, ahead, revision)) {
        takeParts();
        // Points read before the anchors changed are read again.
        if (revision === null || coming.revision !== revision) {
          moveWalk(detect.shown);
          detect.stale = detect.shown < detect.count;
        }
      } else if (inParts) {
        readAnchors(revision);
        showAsked();
      } else if (isNew) walkInto(fires, selectedFire, maxCount);
      else if (mayListOn(ahead, revision, wasUsed)) {
        readAnchors(revision);
        listOn();
        showAsked();
      } else {
        dropParts();
        const before = detect.maxCount;
        if (before < maxCount) recapWalk(maxCount);
        else if (before > ahead) recapWalk(ahead);
        else readAnchors(revision);
        showAsked();
      }
      detect.quiet = false;
      detect.revision = revision;
      detect.used = true;
      return detect.source;
    },

    getDetectableObjects(options = {}) {
      const result = (layerState._detectResult ??= []);
      // Filled in place and cut to `count` however it ends
      // (a visitor that throws included): emptying it first (`length = 0`)
      // drops its storage, and refilling grows it again on every call.
      let count = 0;
      try {
        if (!layerState._enabled || !layerState._firesByFrp.length) {
          return result;
        }
        const maxCount = Number.isFinite(options.maxCount)
          ? Math.max(1, Math.floor(options.maxCount))
          : 400;
        const pool = (layerState._detectPool ??= []);
        const fires = layerState._firesByFrp;
        const selectedFire = layerState._selectedFire;
        // Suppress floating ambient `FIRE ... MW` text labels AND red detection
        // brackets at orbital/Globe scale (> 3,000 km with ±5% hysteresis) where
        // volumetric glow dots already carry fires cleanly without carpeting
        // Africa/Siberia. Keep ambient cards synchronized when crossing the band.
        const camHeightM = components.viewport?.cameraHeight?.();
        const wasQuiet = layerState._orbitalQuiet === true;
        const orbitalQuiet = isFirmsOrbitalQuiet(camHeightM, wasQuiet);
        if (orbitalQuiet !== wasQuiet) {
          layerState._orbitalQuiet = orbitalQuiet;
          components.cards?.rebuildAmbientLabels?.();
        }
        const pushFire = (
          fire,
          position,
          halfExtent = 0,
          allowOrbitalLabel = false,
        ) => {
          const slot = count;
          const key = (fire._detKey ??= fireDetectionKey(fire));
          const frp = Number.isFinite(fire.frp) && fire.frp > 0 ? fire.frp : 0;
          const metric =
            fire._detMetric !== undefined
              ? fire._detMetric
              : (fire._detMetric = frp > 0 ? `${formatFrpMw(frp)} MW` : '');
          const isSelected = fire === selectedFire;
          const cardEntryId = isSelected
            ? (fire._detSelCardId ??= `selected-fire:${key}`)
            : (fire._detCardId ??= `fire:${key}`);
          let entry = pool[slot];
          if (!entry) {
            entry = new FireDetectable();
            pool[slot] = entry;
          }
          entry.sourceId = key;
          entry.position = position ?? components.model.firePosition(fire);
          entry.lat = fire.lat;
          entry.lon = fire.lon;
          entry.bracketHalfWidth = entry.bracketHalfHeight = halfExtent;
          entry.id = 'FIRE';
          entry.metric = metric;
          entry.type = 'FIRE';
          entry.tier = 'fire';
          entry.frp = frp;
          entry.salience =
            frp >= 1000 ? 3 : frp >= 300 ? 2 : frp >= 100 ? 1 : 0;
          entry.cardSourceId = FIRMS_OVERLAY_SOURCE_ID;
          entry.cardEntryId = cardEntryId;
          entry.skipLabel = isSelected || (orbitalQuiet && !allowOrbitalLabel);
          result[count++] = entry;
        };
        if (orbitalQuiet) {
          let emittedSelected = false;
          if (selectedFire && fires.includes(selectedFire)) {
            pushFire(selectedFire);
            emittedSelected = true;
          }
          // Admit only bounded visible Spotlight matches in spotlight/isolate
          // mode so highlighted fires remain visibly badged from globe altitude
          // without surfacing ambient fires, flooding exclude mode, or spending
          // the cap on far-side fires that horizon-culling discards.
          if (
            layerMatchesSpotlightTarget(id) &&
            getSpotlightMode() !== 'exclude'
          ) {
            const { query } = components.rendering?.scenePorts?.() ?? {};
            const canvas = layerState._viewer
              ? canvasOf(layerState._viewer)
              : null;
            const vpW = Number(canvas?.clientWidth) || 0;
            const vpH = Number(canvas?.clientHeight) || 0;
            const project =
              typeof query?.project === 'function' && vpW > 0 && vpH > 0
                ? query.project
                : null;
            const matches = orbitalSpotlightMatches();
            let admitted = 0;
            for (
              let i = 0;
              i < matches.length &&
              admitted < ORBITAL_SPOTLIGHT_MAX_FIRES &&
              count < maxCount;
              i++
            ) {
              const fire = matches[i];
              if (emittedSelected && fire === selectedFire) continue;
              const pos = components.model.firePosition(fire);
              const cullPos = components.model.fireCullPosition?.(fire) ?? pos;
              if (query?.isOccluded?.(cullPos)) continue;
              if (project) {
                const screen = project(pos);
                if (
                  !screen ||
                  !Number.isFinite(screen.x) ||
                  !Number.isFinite(screen.y) ||
                  screen.x < 0 ||
                  screen.x > vpW ||
                  screen.y < 0 ||
                  screen.y > vpH
                ) {
                  continue;
                }
              }
              const spotId = fire?.id ?? fireId(fire);
              if (!isSpotlightMatch(id, spotId, fire)) continue;
              pushFire(fire, pos, 0, true);
              admitted += 1;
            }
          } else if (Array.isArray(fires)) {
            orbitalSpotlightCache.delete(fires);
          }
          return result;
        }
        if (options.drawnOnly) {
          components.rendering.visitDrawnGlows(pushFire);
          return result;
        }
        // Always reserve slot 0 for the selected visible fire so a low-FRP
        // selection beyond maxCount is never truncated.
        let emittedSelected = false;
        if (selectedFire && fires.includes(selectedFire)) {
          pushFire(selectedFire);
          emittedSelected = true;
        }
        for (let i = 0; i < fires.length && count < maxCount; i++) {
          const fire = fires[i];
          if (emittedSelected && fire === selectedFire) continue;
          pushFire(fire);
        }
        return result;
      } finally {
        result.length = count;
      }
    },

    /**
     * Snapshot the layer's in-memory fire records as plain JSON-safe
     * objects for the analyst query engine. Walks the FRP-sorted index so
     * truncation keeps the STRONGEST fires (200k+ detections can be live —
     * the cap is load-bearing, not cosmetic). On-demand only (called at
     * most once per spoken query) — zero per-frame cost, no listeners, no
     * caching. Returns [] while the layer is disabled or empty.
     * @param {number} [maxCount=2000] - Maximum records to return (truncation).
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000) {
      if (!layerState._enabled || !layerState._firesByFrp.length) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const fire of layerState._firesByFrp) {
        result.push(components.model.mapAnalystRecord(fire));
        if (result.length >= limit) break;
      }
      return result;
    },

    /** The end of the 24 hours the records show when it is not now, else null. */
    getAnalystRecordsAt() {
      return Number.isFinite(layerState._at) ? layerState._at : null;
    },

    /** Test seam: render one named LOD band against a near-global view. */
    _renderLodForTest(lodId) {
      components.rendering.renderBand(
        LOD_LEVELS.find((level) => level.id === lodId),
        null,
      );
    },

    /** Test seam: one frame of the hand-off fade at the current camera. */
    _applyHandoffFadeForTest() {
      components.rendering.applyHandoffFade();
    },

    /** Test seam that binds the production click path and indexes. */
    _bindInteractionForTest(viewer, fires = []) {
      layerState._viewer = viewer;
      layerState._enabled = true;
      layerState._visibility.show = true;
      layerState._allFires = fires;
      layerState._allFiresByFrp = [...fires];
      layerState._fires = fires;
      layerState._firesByFrp = [...fires];
      layerState._count = fires.length;
      layerState._totalCount = fires.length;
      layerState._pickIndexById.clear();
      layerState._labelLodDistance = 1e7;
      components.rendering.ensureDetectionCollections();
      layerState._labelCandidates = fires.map((fire) => {
        layerState._pickIndexById.set(`firms-${fire.index}`, fire);
        return { fire, position: components.model.firePosition(fire) };
      });
      components.cards.rebuildAmbientLabels();
      components.selection.installClickHandler();
    },
  };

  // The walk's source (`getDetectionSource`): what it was made from, and
  // the fires it lists by detection key (a feed refresh makes new objects
  // for the same fires, which keep their slots), each pinned by its
  // anchor's point.
  const detect = {
    source: new DetectionSource(),
    fires: null,
    selected: undefined,
    maxCount: 0,
    revision: null,
    used: false,
    listed: new Map(),
    next: new Map(),
    // The listed fires' slots in order, `count` of them, and for each the
    // fires walked when it was listed and its index in `fires` (-1 for the
    // selected fire, walked first): a cap changed alone cuts the walk where
    // that cap would have ended it, or goes on from where it stopped.
    slots: [],
    count: 0,
    walkedAt: [],
    firesAt: [],
    // Whether the selected fire was walked first, and where the walk
    // stopped: the next index in `fires`, and the fires walked by then.
    emittedSelected: false,
    at: 0,
    walked: 0,
    // Kept through orbital quiet (`quietWalk`): listed, its pins let go.
    quiet: false,
    // Each slot's fire, for the spotlight's tests (`describe`).
    bySlot: [],
    // The feed's fires, the filter and the map clock's jumps it was made
    // from (`mayListInParts`).
    allFires: null,
    filter: null,
    jumps: 0,
    // The time its fires were for (`_at`), null live.
    snapshotAt: null,
    // The cap detection asked for, and how many of the listed its order has
    // for it: the walk may be listed past them (`query.ahead`). `stale`: the
    // points of those past them are from before the anchors changed.
    asked: 0,
    shown: 0,
    stale: false,
  };
  // A refresh's walk while it is listed in parts (`listPart`), its fires by
  // key in `detect.next`: `counted` fires looked at, `fresh` of them new, and
  // as `detect`'s the rest. No fires: none is.
  const coming = {
    fires: null,
    // The selected fire, walked first, or null: the walk's own, come again.
    selected: null,
    maxCount: 0,
    revision: null,
    counted: 0,
    fresh: 0,
    at: 0,
    walked: 0,
    count: 0,
    slots: [],
    walkedAt: [],
    firesAt: [],
  };
  // The cap the walk is listed on to in parts (`listOn`), 0 for none: until
  // then it is the walk at the cap it has reached (`detect.maxCount`).
  const growing = { maxCount: 0 };
  detect.source.describe = (slot) => detect.bySlot[slot] ?? null;
  // A day's fires are worldwide, and near the ground nearly all are past the
  // horizon: detection leaves those out once a collection, not every paint.
  detect.source.setHorizonCulls(true, FIRE_DETECTION_HORIZON_LIFT_M, true);

  /** A listed fire's anchor point is pinned while it is listed. */
  function pinListed(fire) {
    const point = fire._anchorPoint;
    if (point && services.anchors?.pinFireAnchor?.(point))
      fire._pinnedPoint = point;
  }

  function unpinListed(fire) {
    if (fire._pinnedPoint) {
      services.anchors?.unpinFireAnchor?.(fire._pinnedPoint);
      fire._pinnedPoint = undefined;
    }
  }

  /**
   * List one walked fire (the `walked`-th, at `at` in the fires) into
   * `next`, in the next place of the walk `into`.
   */
  function listFire(fire, at, walked, selectedFire, next, into = detect) {
    const src = detect.source;
    const key = (fire._detKey ??= fireDetectionKey(fire));
    // Two records of one detection (the same rounded place, time and
    // satellite) share a key: the first walked is listed, pinned and
    // ordered, as detection keeps the first of an id's objects.
    if (next.has(key)) return;
    const slot = src.slotFor(key);
    const frp = Number.isFinite(fire.frp) && fire.frp > 0 ? fire.frp : 0;
    const metric =
      fire._detMetric !== undefined
        ? fire._detMetric
        : (fire._detMetric = frp > 0 ? `${formatFrpMw(frp)} MW` : '');
    const isSelected = fire === selectedFire;
    const cardEntryId = isSelected
      ? (fire._detSelCardId ??= `selected-fire:${key}`)
      : (fire._detCardId ??= `fire:${key}`);
    // Its anchor, read here (and its point made) before it is pinned. A
    // fire listed before under this key as another object (a refresh) is
    // unpinned for it.
    const position = components.model.firePosition(fire);
    const before = detect.listed.get(key);
    if (before !== undefined && before !== fire) {
      // The same detection at the same anchor point: the pin is passed on.
      if (before._pinnedPoint && before._pinnedPoint === fire._anchorPoint) {
        if (fire._pinnedPoint) unpinListed(before);
        else fire._pinnedPoint = before._pinnedPoint;
        before._pinnedPoint = undefined;
      } else unpinListed(before);
    }
    if (fire._pinnedPoint !== fire._anchorPoint) {
      unpinListed(fire);
      pinListed(fire);
    } else if (before !== fire && !fire._pinnedPoint) pinListed(fire);
    src.setPoint(slot, position);
    // Listed before and neither selected then nor now: all but its point is
    // written as it would be.
    if (
      before === undefined ||
      isSelected ||
      src.flags[slot] !== 0 ||
      before.frp !== fire.frp
    )
      writeFire(slot, metric, cardEntryId, frp, isSelected);
    detect.bySlot[slot] = fire;
    const j = into.count++;
    into.slots[j] = slot;
    into.walkedAt[j] = walked;
    into.firesAt[j] = at;
    next.set(key, fire);
    // Listed in parts, the walk read until then holds the fire its slot does.
    if (into !== detect && before !== undefined) detect.listed.set(key, fire);
  }

  /** What a listed fire's slot says of it, but its point. */
  function writeFire(slot, metric, cardEntryId, frp, isSelected) {
    const src = detect.source;
    src.setType(slot, 'FIRE');
    src.setTier(slot, 'fire');
    src.setLabel(slot, 'FIRE');
    src.setMetric(slot, metric);
    src.setCard(slot, FIRMS_OVERLAY_SOURCE_ID, cardEntryId);
    src.setNumber(slot, NUM_FRP, frp);
    src.setNumber(
      slot,
      NUM_SALIENCE,
      frp >= 1000 ? 3 : frp >= 300 ? 2 : frp >= 100 ? 1 : 0,
    );
    // The selected fire is protected (no label, and not `tracked:
    // false`), as its object is.
    src.setFlags(slot, isSelected ? FLAG_SKIP_LABEL | FLAG_TRACKED : 0);
    src.setNoSize(slot);
  }

  /**
   * The walk on from `fires[at]`, `walked` fires walked, until `maxCount`
   * are walked: the fires by power, past the selected fire if it was walked
   * first.
   */
  function walkOn(fires, selectedFire, at, walked, maxCount, next) {
    const skip = detect.emittedSelected ? selectedFire : undefined;
    let i = at;
    for (; i < fires.length && walked < maxCount; i++) {
      const fire = fires[i];
      if (fire === skip) continue;
      listFire(fire, i, ++walked, selectedFire, next);
    }
    detect.at = i;
    detect.walked = walked;
  }

  /**
   * Room for the slots the walk on from `fires[at]` (as `walkOn`) may take
   * (`fresh` more already counted), made before it, all columns grown once:
   * a fire whose key is listed keeps its slot, a new key takes a freed slot
   * before a new one. And room in its string table for theirs.
   */
  function reserveWalk(fires, selectedFire, at, walked, maxCount, fresh) {
    const src = detect.source;
    const freed = src.free.length;
    // Room already for every fire it could walk: none counted.
    const most = fresh + Math.min(fires.length - at, maxCount - walked);
    if (src.high + most - freed <= src.capacity) return;
    const listed = detect.listed;
    // Few listed: at most those few more than it takes, not counted.
    if (listed.size * 8 <= most) {
      if (most > freed) src.reserve(src.high + most - freed);
      src.reserveStrings(2 * most);
      return;
    }
    const skip = detect.emittedSelected ? selectedFire : undefined;
    for (let i = at; i < fires.length && walked < maxCount; i++) {
      const fire = fires[i];
      if (fire === skip) continue;
      walked++;
      if (!listed.has((fire._detKey ??= fireDetectionKey(fire)))) fresh++;
    }
    if (fresh > freed) src.reserve(src.high + fresh - freed);
    // And its strings: each new fire's card, and its metric at most.
    src.reserveStrings(2 * fresh);
  }

  /** The walk at `maxCount` is listed, every point read: its order. */
  function orderWalk(maxCount) {
    const count = detect.count;
    detect.slots.length = count;
    detect.walkedAt.length = count;
    detect.firesAt.length = count;
    detect.maxCount = maxCount;
    detect.stale = false;
    detect.shown = askedCount();
    detect.source.setOrder(detect.slots, detect.shown);
  }

  /**
   * Whether a refresh's fires may be listed over several paints, the walk
   * before read until they are: only where nothing but the feed's fires
   * changed, so a filter, a cap or a pick shows at once, and so does a jump in
   * time, where labels of the fires before would hold the places of others.
   */
  function mayListInParts(fires, selectedFire, maxCount, wasUsed) {
    return (
      wasUsed &&
      !detect.quiet &&
      growing.maxCount === 0 &&
      detect.count > 0 &&
      fires.length > LISTED_A_PAINT &&
      isSameSelection(fires, selectedFire) &&
      detect.maxCount === maxCount &&
      detect.filter === layerState._filter &&
      detect.allFires !== layerState._allFires &&
      detect.jumps === worldClock.getState().jumps &&
      isNextSnapshot()
    );
  }

  /**
   * Whether the selected fire is the walk's own come again (or neither has
   * one): a refresh's fires are new objects, so its key says so. Any other
   * pick shows at once, as does one gone from the fires.
   */
  function isSameSelection(fires, selectedFire) {
    if (coming.fires === fires)
      return coming.selected === (selectedFire ?? null);
    const before = detect.selected;
    if (!selectedFire || !before) return !selectedFire && !before;
    return (
      detect.emittedSelected &&
      (selectedFire._detKey ??= fireDetectionKey(selectedFire)) ===
        before._detKey &&
      fires.includes(selectedFire)
    );
  }

  /**
   * Whether the fires held are for the time of the walk's or a little on. A
   * read under way at a jump may land after it, for the time before: the
   * clock's jumps alone would take the jump's own fires for the next.
   */
  function isNextSnapshot() {
    const before = detect.snapshotAt;
    const now = layerState._at ?? null;
    if (before === null || now === null) return before === now;
    return now >= before && now - before <= NEXT_SNAPSHOT_MS;
  }

  /**
   * One paint's part of listing a refresh's fires: the selected one first, in
   * the slot it has, then (the new ones counted, so the columns grow once) the
   * rest. Each is written to its slot, which detection does not read until all
   * are listed and the order is theirs (`takeParts`).
   * @returns {boolean} Whether all are listed.
   */
  function listPart(fires, selectedFire, maxCount, revision) {
    const src = detect.source;
    const most = Math.min(fires.length, maxCount);
    if (coming.fires !== fires) {
      coming.fires = fires;
      coming.selected = selectedFire ?? null;
      coming.maxCount = maxCount;
      coming.revision = revision;
      coming.at = 0;
      coming.walked = 0;
      coming.count = 0;
      detect.next.clear();
      coming.counted = 0;
      coming.fresh = 0;
      src.listing = true;
      if (coming.selected)
        listFire(
          selectedFire,
          -1,
          ++coming.walked,
          selectedFire,
          detect.next,
          coming,
        );
    }
    if (coming.counted < most) {
      const last = Math.min(most, coming.counted + COUNTED_A_PAINT);
      for (let i = coming.counted; i < last; i++) {
        const fire = fires[i];
        if (!detect.listed.has((fire._detKey ??= fireDetectionKey(fire))))
          coming.fresh++;
      }
      coming.counted = last;
      if (last === most) {
        const grown = coming.fresh - src.free.length;
        if (grown > 0) src.reserve(src.high + grown);
        src.reserveStrings(2 * coming.fresh);
      }
      return false;
    }
    const end = Math.min(fires.length, coming.at + LISTED_A_PAINT);
    let i = coming.at;
    for (; i < end && coming.walked < maxCount; i++) {
      const fire = fires[i];
      if (fire === coming.selected) continue;
      listFire(fire, i, ++coming.walked, coming.selected, detect.next, coming);
    }
    coming.at = i;
    return i === fires.length || coming.walked >= maxCount;
  }

  /** The fires listed in parts are all listed: they are the walk now. */
  function takeParts() {
    letGoUnlisted(detect.next);
    const { slots, walkedAt, firesAt } = detect;
    detect.slots = coming.slots;
    detect.walkedAt = coming.walkedAt;
    detect.firesAt = coming.firesAt;
    detect.count = coming.count;
    detect.at = coming.at;
    detect.walked = coming.walked;
    detect.emittedSelected = coming.selected !== null;
    detect.fires = coming.fires;
    detect.selected = layerState._selectedFire;
    coming.slots = slots;
    coming.walkedAt = walkedAt;
    coming.firesAt = firesAt;
    coming.fires = null;
    coming.selected = null;
    detect.source.listing = false;
    noteWalkedFrom();
    orderWalk(coming.maxCount);
  }

  /**
   * Whether the walk is listed on to `cap` over several paints, the walk
   * before read until the cap asked for is reached; begun here. Coming below
   * some 2,400 km detection asks for every fire drawn: an application drawing
   * in place of the markers (`setMarkerStandIn`) may ask here for every fire
   * instead, and a day's listed in one paint hold it for some hundred ms. Only
   * for a walk being read, of the same fires and selection, whose anchors say
   * when they change.
   */
  function mayListOn(cap, revision, wasUsed) {
    if (!wasUsed || detect.quiet || revision === null) return false;
    if (growing.maxCount === cap) return true;
    const most = Math.min(detect.fires.length, cap);
    if (detect.count === 0 || cap <= detect.maxCount) return false;
    // Few asked for now are listed at once.
    if (
      most - detect.walked <= ADDED_A_PAINT &&
      growing.maxCount === 0 &&
      cap === detect.asked
    )
      return false;
    growing.maxCount = cap;
    reserveWalk(
      detect.fires,
      detect.selected,
      detect.at,
      detect.walked,
      cap,
      0,
    );
    return true;
  }

  /**
   * One paint's part of listing on: the walk goes on from where it stopped,
   * in order, and nothing listed is read again. At the last of them it is the
   * walk at the cap, which the next ask with a query shows (`showAsked`).
   */
  function listOn() {
    const { fires, selected } = detect;
    const cap = Math.min(growing.maxCount, detect.walked + ADDED_A_PAINT);
    walkOn(fires, selected, detect.at, detect.walked, cap, detect.listed);
    detect.maxCount = detect.at === fires.length ? growing.maxCount : cap;
    if (detect.maxCount === growing.maxCount) growing.maxCount = 0;
  }

  /** How many of the listed fires a walk at the cap asked for would list. */
  function askedCount() {
    const { walkedAt, count, asked, maxCount } = detect;
    if (asked >= maxCount) return count;
    let low = 0;
    let high = count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (walkedAt[mid] <= asked) low = mid + 1;
      else high = mid;
    }
    // The first walked is always listed.
    return Math.max(low, Math.min(count, 1));
  }

  /**
   * The order detection reads: the fires the cap asked for lists, once the
   * walk has reached it; until then the order before, the source `listing`.
   */
  function showAsked() {
    if (coming.fires === null) {
      const reached = growing.maxCount === 0 || detect.maxCount >= detect.asked;
      detect.source.listing = !reached;
      if (!reached) return;
    }
    const count = askedCount();
    if (count === detect.shown) return;
    if (count > detect.shown && detect.stale) {
      moveWalk(detect.count);
      detect.stale = false;
    }
    detect.shown = count;
    detect.source.setOrder(detect.slots, count);
  }

  /**
   * The points read again if the anchors changed since (or may have: no
   * revision, or back from orbital quiet, the pins let go): those in the
   * order, the rest when they are shown.
   */
  function readAnchors(revision) {
    if (!detect.quiet && revision !== null && detect.revision === revision)
      return;
    moveWalk(detect.shown);
    if (detect.shown < detect.count) detect.stale = true;
  }

  /**
   * Let go of what is listed in part: of a refresh, the fires only it lists;
   * of a walk listed on, nothing, the walk left at the cap it has reached.
   */
  function dropParts() {
    growing.maxCount = 0;
    detect.source.listing = false;
    if (coming.fires === null) return;
    const src = detect.source;
    for (const [key, fire] of detect.next) {
      if (detect.listed.has(key)) continue;
      unpinListed(fire);
      detect.bySlot[src.slotOf(key)] = undefined;
      src.release(key);
    }
    detect.next.clear();
    coming.fires = null;
    coming.selected = null;
    coming.slots.length = 0;
    coming.walkedAt.length = 0;
    coming.firesAt.length = 0;
    src.listing = false;
  }

  /** The feed's fires, the filter and the clock's jumps it was made from. */
  function noteWalkedFrom() {
    detect.allFires = layerState._allFires;
    detect.filter = layerState._filter;
    detect.jumps = worldClock.getState().jumps;
    detect.snapshotAt = layerState._at ?? null;
  }

  /** `next` is the walk: those it does not list are let go and unpinned. */
  function letGoUnlisted(next) {
    const src = detect.source;
    for (const [key, fire] of detect.listed) {
      if (next.has(key)) continue;
      unpinListed(fire);
      detect.bySlot[src.slotOf(key)] = undefined;
      src.release(key);
    }
    // Reuse the old map, but don't keep departed fires until another walk.
    detect.next = detect.listed;
    detect.listed = next;
    detect.next.clear();
  }

  /** Make the walk's source again: `getDetectableObjects`'s FRP walk. */
  function walkInto(fires, selectedFire, maxCount) {
    dropParts();
    const next = detect.next;
    next.clear();
    detect.count = 0;
    // Always reserve slot 0 for the selected visible fire so a low-FRP
    // selection beyond maxCount is never truncated.
    const emittedSelected = !!selectedFire && fires.includes(selectedFire);
    detect.emittedSelected = emittedSelected;
    let fresh = 0;
    if (
      emittedSelected &&
      !detect.listed.has(
        (selectedFire._detKey ??= fireDetectionKey(selectedFire)),
      )
    )
      fresh++;
    const walked = emittedSelected ? 1 : 0;
    reserveWalk(fires, selectedFire, 0, walked, maxCount, fresh);
    if (emittedSelected) listFire(selectedFire, -1, 1, selectedFire, next);
    walkOn(fires, selectedFire, 0, walked, maxCount, next);
    letGoUnlisted(next);
    detect.fires = fires;
    detect.selected = selectedFire;
    noteWalkedFrom();
    orderWalk(maxCount);
  }

  /**
   * The walk at another cap, the fires and the selection the same: what a
   * walk made again at `maxCount` would leave. Its listed fires are read
   * again (as `walkInto` reads them), then a bigger cap lists on from where
   * the walk stopped (many over several paints instead, `listOn`); a smaller one ends it where that cap would have, the
   * fires past it let go (unpinned, their slots freed) in the order
   * `walkInto` lets them go.
   */
  function recapWalk(maxCount) {
    const fires = detect.fires;
    const selectedFire = detect.selected;
    if (maxCount > detect.maxCount) {
      moveWalk(detect.count);
      reserveWalk(fires, selectedFire, detect.at, detect.walked, maxCount, 0);
      walkOn(
        fires,
        selectedFire,
        detect.at,
        detect.walked,
        maxCount,
        detect.listed,
      );
    } else {
      const src = detect.source;
      const walkedAt = detect.walkedAt;
      const count = detect.count;
      // The first walked is always listed, and `maxCount` is at least one.
      let kept = count;
      while (kept > 1 && walkedAt[kept - 1] > maxCount) kept--;
      moveWalk(kept);
      // The listed map keeps the walk's order: the first `kept` stay, made
      // into a new map when fewer than those let go (a map emptied one at a
      // time is slower than one filled).
      const listed = detect.listed;
      const remake = kept < count - kept;
      const next = detect.next;
      if (remake) {
        next.clear();
        for (let j = 0; j < kept; j++) {
          const key = src.ids[detect.slots[j]];
          next.set(key, listed.get(key));
        }
      }
      for (let j = kept; j < count; j++) {
        const slot = detect.slots[j];
        const key = src.ids[slot];
        unpinListed(detect.bySlot[slot]);
        detect.bySlot[slot] = undefined;
        if (!remake) listed.delete(key);
        src.release(key);
      }
      if (remake) {
        listed.clear();
        detect.next = listed;
        detect.listed = next;
      }
      detect.count = kept;
      // Stopped after the last listed (any walked past it were records of
      // listed detections, walked again if the cap grows).
      if (detect.walked > maxCount) {
        detect.at = detect.firesAt[kept - 1] + 1;
        detect.walked = walkedAt[kept - 1];
      }
    }
    orderWalk(maxCount);
  }

  /**
   * The first `count` listed fires' points read again (when only the
   * anchors changed, the same fires, selection and cap: all of them): the
   * same fires stay listed in the same slots and order, so only their
   * points are read again (a point that did not move changes nothing in
   * the source).
   */
  function moveWalk(count) {
    const src = detect.source;
    for (let i = 0; i < count; i++) {
      const slot = detect.slots[i];
      const fire = detect.bySlot[slot];
      const position = components.model.firePosition(fire);
      if (fire._pinnedPoint !== fire._anchorPoint) {
        unpinListed(fire);
        pinListed(fire);
      }
      src.setPoint(slot, position);
    }
  }

  /**
   * At orbital heights the walk is kept, not let go, so that coming back
   * reads it again (`moveWalk`, or a walk on from it when the fires, the
   * selected fire or the cap changed) rather than listing every fire anew:
   * its fires' points are unpinned, as when it is let go, and detection's
   * records of its slots dropped. Its listing, slots and columns stay.
   */
  function quietWalk() {
    dropParts();
    if (!detect.quiet) {
      const src = detect.source;
      for (let i = 0; i < detect.count; i++) {
        const slot = detect.slots[i];
        unpinListed(detect.bySlot[slot]);
        src.records[slot] = undefined;
      }
      detect.quiet = true;
    }
    detect.used = false;
  }

  /** Let go of the walk: its fires, their pins and its source's slots. */
  function forgetWalk() {
    dropParts();
    for (const [key, fire] of detect.listed) {
      unpinListed(fire);
      detect.source.release(key);
    }
    detect.listed.clear();
    detect.next.clear();
    detect.bySlot.length = 0;
    detect.slots.length = 0;
    detect.walkedAt.length = 0;
    detect.firesAt.length = 0;
    detect.count = 0;
    detect.shown = 0;
    detect.stale = false;
    detect.quiet = false;
    detect.source.setOrder(detect.slots, 0);
    detect.fires = null;
    detect.selected = undefined;
    detect.allFires = null;
    detect.filter = null;
    detect.revision = null;
    detect.used = false;
  }

  function resetCaches() {
    forgetWalk();
    // The last objects handed detection (`getDetectableObjects`) and the
    // pool they are made from (each holds its fire's position).
    if (layerState._detectResult) layerState._detectResult.length = 0;
    layerState._detectPool = undefined;
    seenMemo.of = null;
    seenMemo.records = [];
    outMemo.of = null;
    outMemo.out = [];
    outMemo.key = '';
    outMemo.value = { rows: [], total: 0 };
  }

  return { methods, resetCaches };
}
