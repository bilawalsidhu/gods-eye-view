import { layerDetailInside } from '../../data/areaLayerDetail.js';
import { insertRanked } from '../../data/insertRanked.js';
import { addHeldCameraSource } from '../../data/heldCameras.js';
import { sentenceCase, upperFirst } from '../../data/sentenceCase.js';
import { defineStore } from 'pinia';
import { useSpaceMissionsStore } from './spaceMissions.js';
import { VIEW_BAND_BOUNDS_M } from '../../data/viewBands.js';
import {
  computed,
  markRaw,
  onScopeDispose,
  ref,
  shallowRef,
  triggerRef,
  watch,
} from 'vue';
import { layerFeedState } from '../../data/feedState.js';
import {
  CONTEXT_LINES,
  groundLineCrossing,
  linePointNearestFootprint,
} from '../../data/contextGeometry.js';
import { EARTH_RADIUS_KM, greatCircleKm } from '../../geoDistance.js';
import {
  hasDrawnPoint,
  isViewFrame,
  recordFrameTest,
  viewFrameReachKm,
} from '../../geo/viewFrame.js';
import { isAircraftLayer } from '../../data/aircraftLayerIds.js';
import {
  createInspectorIndexCache,
  distanceToInspectorBounds,
  expandInspectorBounds,
  inspectorFootprintSpan,
  inspectorGroundDistance,
  inspectorOutsideDistance,
  inspectorPointBounds,
  inspectorPointRecord,
  inspectorViewScale,
  inspectorViewTier,
} from '../inspectorSpatialIndex.js';
import {
  aircraftOverheadTest,
  isOverheadAircraftLayer,
  unlistedInScope,
} from '../inspectorOverhead.js';
import { STREET_LEVEL_LAYER } from '../streetLevelEvents.js';
import {
  contextRadiusKm,
  DEFAULT_CONTEXT_RADIUS_KM,
  overheadRangeKm,
} from '../contextRadius.js';
import {
  completeFullLoadStats,
  keepsFullLoad,
  LIST_PAGE_SIZE,
  WORLDWIDE_COUNT_LAYERS,
} from '../contextNearby.js';
import { openImagerySetup, showImageryHere } from '../imageryHere.js';
import { useRunsStore } from './runs.js';
import { shownLayerName, layerSourceText } from '../layerNames.js';
import {
  alertsNear,
  describeEntity,
  entityKind,
  formatFact,
  inViewTest,
  layerBreakdown,
  layerCountsInside,
  nearbyForLayer,
  layerRecordsNear,
  nearestRecordPoint,
  nearbyEntities,
  readInspectorSnapshot,
  layerMatches,
  searchEntities,
  viewSummaryForLayer,
  listTitle,
} from '../../data/entityContext.js';
import { formatDate, formatNumber, getLocale, t } from '../../i18n/index.js';
import {
  BASES_LAYER,
  describePlace,
  groundSpeedTrend,
  PLACE_LAYER,
  placeIdentity,
  placeKey,
  overheadAnchorAltitudeM,
} from '../placeCard.js';

const LOCAL_SCOPE_LAYERS = new Set([
  'earthquakes',
  'weather-cyclones',
  'local-firms',
  'fire-perimeters',
  'air-quality',
  'bikeshare',
  'transit',
  'rail',
  'traffic',
  'wildlife-sightings',
  'shipwrecks',
  'ufo-encounters',
  'bhote-koshi-2026',
  'bhote-koshi-locator',
  'osm-places',
]);
export const supportsLocalScopes = (id) => LOCAL_SCOPE_LAYERS.has(id);
/** Whether a layer's Nearby comes from Inspect's local-scope reader. */
export const readsLocalScope = (id) =>
  supportsLocalScopes(id) || isOverheadAircraftLayer(id);

/**
 * null when loaded data covers the radius; 'not-loaded' when opening the place
 * would load it; else 'unavailable'. The layer's loadedCountArea decides: a
 * circle must contain the radius, null is worldwide. Without one, Flights under
 * its regional fallback is 'not-loaded' and other layers count only if in
 * WORLDWIDE_COUNT_LAYERS.
 */
function nearbyCountCoverage(id, stats, center, radius, tone) {
  const area = stats?.loadedCountArea;
  if (area === null) return null;
  if (area) {
    if (!Number.isFinite(area.radiusKm) || radius > area.radiusKm)
      return 'unavailable';
    const distance = greatCircleKm(center, area);
    return distance + radius <= area.radiusKm ? null : 'not-loaded';
  }
  if (id === 'flights' && tone === 'fallback') return 'not-loaded';
  return WORLDWIDE_COUNT_LAYERS.has(id) ? null : 'unavailable';
}

/** How Nearby presents an empty layer when its feed is unavailable or loading. */
export function emptyFeedState(stats) {
  if (stats?.count) return null;
  const tone = layerFeedState(stats);
  if (tone === 'unavailable' || stats?.sourceUnavailable)
    return { readFailed: true };
  if (tone === 'loading') return { loading: true };
  return null;
}

const FACT_DATE = Object.freeze({
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * Words from entityContext (a fact's, an insight's or a warning's `words`) in
 * the active language, or `fallback` (its English as given) when it has none.
 * @param {?{text?: string, values?: object, context?: string, fixed?: number, date?: number}} words
 * @param {string} [fallback]
 * @returns {string}
 */
export function sayWords(words, fallback = '') {
  if (!words) return fallback;
  if (words.date !== undefined) return formatDate(words.date, FACT_DATE);
  const digits =
    words.fixed === undefined
      ? { maximumFractionDigits: 2 }
      : {
          minimumFractionDigits: words.fixed,
          maximumFractionDigits: words.fixed,
        };
  const values = {};
  for (const [name, value] of Object.entries(words.values || {}))
    values[name] =
      typeof value === 'number'
        ? formatNumber(value, digits)
        : value && typeof value === 'object'
          ? sayWords(value)
          : value;
  if (words.context) values.context = words.context;
  const said = t(words.text, values);
  const cased = words.upperFirst && said ? upperFirst(said) : said;
  return words.sentence ? sentenceCase(cased) : cased;
}

/** A fact's or insight's value in the active language. */
export const factValue = (fact) => sayWords(fact?.words, fact?.value ?? '');

/** A card's fact by field, as factValue shows it; '' when it has none. */
export const cardFactText = (card, field) =>
  factValue(card?.facts?.find((item) => item.field === field));

/**
 * A fact's label in the active language. Labels whose plain English means
 * something else elsewhere in the catalog take a context here.
 */
export function factLabel(fact) {
  if (fact?.label === 'Country') return t('Country', { context: 'place' });
  // A drawn shape's size: plain "Area" and "Length" name other things too.
  if (fact?.measure === true && fact.label === 'Area')
    return t('Area', { context: 'measure' });
  if (fact?.measure === true && fact.label === 'Length')
    return t('Length', { context: 'measure' });
  return t(fact?.label || '', fact?.labelValues);
}

/**
 * A figure split for a tile, so its number can lead: `{number, unit}` in the
 * active language. A value that does not start with its number shows whole.
 */
export function factFigure(fact) {
  const words = fact?.words;
  if (words?.text?.startsWith('{n}') && typeof words.values?.n === 'number')
    return {
      number: sayWords({ ...words, text: '{n}' }),
      unit: sayWords({ ...words, values: { ...words.values, n: '' } }).trim(),
    };
  return { number: factValue(fact), unit: '' };
}

/** Minimum wait before refreshing cached moving rows in the in-view answer. */
export const MOVING_REFRESH_MS = 10_000;
/** How often a visible Inspector refreshes. */
export const INSPECTOR_PULSE_MS = 4_000;
// Allow time for the next Inspector pulse to observe an expired Nearby read.
const NEARBY_MOVING_MAX_MS = MOVING_REFRESH_MS - INSPECTOR_PULSE_MS;
/** The longest a moving layer's in-view rows wait to be read again. */
export const MOVING_REFRESH_MAX_MS = 60_000;
/**
 * The most of the main thread reading a moving layer again may take: the
 * wait between its reads is at least its last read's cost divided by this.
 */
const MOVING_REFRESH_COST_SHARE = 0.01;
/**
 * A layer whose last read took longer than this (a frame) is not read again
 * for each step of a camera that is still moving; see readLayers.
 */
const COSTLY_READ_MS = 16;

/** Camera height at which the Inspector switches to its globe layout. */
// The Globe band of the shared zoom ladder (data/viewBands.js).
const GLOBE_HEIGHT_M = VIEW_BAND_BOUNDS_M[0];
/** Whether a view is the globe view, where "in view" is what the camera's height can see. */
export const isGlobeView = (where) =>
  Boolean(where?.center) && (where.heightM ?? 0) >= GLOBE_HEIGHT_M;
/**
 * How the Inspector reads a view: `noGround` for a view with only sky in it,
 * `hemisphere` when what the camera's height can see stands in for the view.
 */
export function inspectorScope(where) {
  const rect = where.rect;
  // Whole-world bounds stand in when too few viewport corners hit Earth.
  const wholeGround =
    rect?.west === -180 &&
    rect.east === 180 &&
    rect.south === -90 &&
    rect.north === 90;
  return {
    noGround: where.groundFootprint === false,
    hemisphere: isGlobeView(where) || wholeGround,
  };
}

/** Ground membership and edge distance for ranking a view's remembered records. */
export function viewMeasure(where, globe = false) {
  if (globe || !where?.rect || !where.center) return null;
  const { hemisphere, noGround } = inspectorScope(where);
  if (noGround) return null;
  const { center, rect, corners, heightM, eye } = where;
  const frame = isViewFrame(where.frustum) ? where.frustum : null;
  const member = inViewTest(rect, center, {
    frame,
    hemisphere: !frame && hemisphere,
    clipViewport: true,
    heightM,
    eye,
    corners,
  });
  const { edgeKm, rowKm } = inspectorOutsideDistance(where, hemisphere);
  let reachKm;
  if (hemisphere) {
    const eyeKm =
      Number.isFinite(eye?.lat) && Number.isFinite(eye?.lon)
        ? greatCircleKm(center, eye)
        : 0;
    // The edge uses a hemisphere when the camera height is unknown.
    reachKm =
      eyeKm +
      (heightM > 0 ? horizonKm(heightM) : (Math.PI * EARTH_RADIUS_KM) / 2);
  } else {
    const points = (corners ?? []).filter(
      (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon),
    );
    for (const lat of [rect.south, rect.north])
      for (const lon of [rect.west, rect.east]) points.push({ lat, lon });
    reachKm = Math.max(...points.map((p) => greatCircleKm(center, p)));
    // Wide or off-centre bounds can have an edge farther away than any corner.
    const span =
      rect.east >= rect.west
        ? rect.east - rect.west
        : rect.east - rect.west + 360;
    if (span > 90 || (center.lon - rect.west + 360) % 360 > span)
      reachKm = Infinity;
  }
  return {
    member,
    frame,
    edgeKm,
    rowKm,
    reachKm,
    rect,
    visible: (at) => member({ ...at, lineAnchor: true }),
    crossing: groundLineCrossing(
      corners,
      Number.isFinite(eye?.lat) && Number.isFinite(eye?.lon) ? eye : center,
      heightM,
    ),
  };
}

/** Aircraft overhead need a ground footprint smaller than a hemisphere. */
export const aircraftOverheadView = (where) =>
  Boolean(where) &&
  where.groundFootprint !== false &&
  !inspectorScope(where).hemisphere;

/**
 * How high an aircraft can fly, metres: in a sky-only view the candidates
 * are those within the camera's horizon plus the horizon from this height.
 */
const AIRCRAFT_CEILING_M = 20_000;
/** How far, km, the horizon lies from a height in metres. */
const horizonKm = (heightM) =>
  EARTH_RADIUS_KM *
  Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + Math.max(0, heightM) / 1000));

/** Whether a card is a drawn Street Level line's point, not a photo. */
export const isCoverageLineCard = (card) =>
  card?.layerId === STREET_LEVEL_LAYER &&
  String(card.identity?.id ?? '').startsWith('near:');

/** How often an open card re-reads its item, so moving things stay current. */
const REFRESH_MS = 2000;
/**
 * A layer card's list: up to this many rows in range, then up to
 * LIST_BEYOND_ROWS past it, nearest first. The card pages through them five
 * at a time, so a city's stations can all be reached.
 */
export const LIST_ROWS = 100;
export const LIST_BEYOND_ROWS = 100;

/** A layer's marked cities as list rows. */
function cityRows(module, limit, center, layerId) {
  const cities = module?.getCities?.() ?? [];
  // Nearest the view's centre first, as the globe's other lists are.
  return cities
    .map((city) => ({
      city,
      km: center ? greatCircleKm(center, city) : null,
    }))
    .sort((a, b) => (a.km ?? 0) - (b.km ?? 0))
    .slice(0, limit)
    .map(({ city, km }) => ({
      key: `${layerId}:${city.id}`,
      title: city.name,
      titleWords: null,
      distanceKm: km,
      identity: {
        layerId,
        id: city.id,
        label: city.name,
        lat: city.lat,
        lon: city.lon,
        record: city,
      },
    }));
}
const byKm = (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
const byRank = (a, b) => a.rank - b.rank || a.km - b.km;
// View-edge distances one fill may spend refining lines (a few ms); past it a line keeps its sampled anchor.
const LINE_REFINE_BUDGET = 5_000;

/**
 * Fill a short list with records the layer has seen, measured and anchored at
 * their nearest point to the centre. Exclude listed rows and the selected item.
 * Layers with listsSeen opt in to using their loaded analyst records here.
 */
export function rememberedRows(
  module,
  id,
  center,
  rows,
  limit,
  skipId = '',
  measure = null,
) {
  if (!center) return [];
  const seen =
    typeof module?.getSeenRecords === 'function'
      ? module.getSeenRecords()
      : module?.listsSeen === true &&
          typeof module.getAnalystRecords === 'function'
        ? module.getAnalystRecords(Number.MAX_SAFE_INTEGER)
        : null;
  if (!seen) return [];
  const listed = new Set(rows.map((row) => row.key));
  // The selected item, by any of its ids (FIRMS names a fire by its key).
  const skip = String(skipId || '');
  const isSkipped = (record) =>
    Boolean(skip) &&
    [record.id, record.key]
      .filter((value) => value !== undefined && value !== null)
      .some((value) => String(value) === skip || `${id}:${value}` === skip);
  const keep = Math.max(0, limit - rows.length);
  if (!keep) return [];
  const best = [];
  /** Rank first: a record's key (a FIRMS getter) is read only for a contender. */
  const admit = (record, at, km, rank, inView) => {
    const worst = best.length === keep ? best[keep - 1] : null;
    if (worst && (rank > worst.rank || (rank === worst.rank && km >= worst.km)))
      return;
    const key = `${id}:${record.key ?? record.id}`;
    if (listed.has(key) || isSkipped(record)) return;
    insertRanked(best, { record, key, km, at, rank, inView }, keep, byRank);
  };
  // The ids listed or selected, without this layer's prefix: a record among
  // them is passed over before it is measured.
  const prefix = `${id}:`;
  const byId = new Set(
    [...listed, ...(skip ? [skip] : [])]
      .filter((key) => typeof key === 'string' && key.startsWith(prefix))
      .map((key) => key.slice(prefix.length)),
  );
  if (skip) byId.add(skip);
  // Lines outside the view are refined to the view edge last, nearest first.
  const lineRecords = [];
  const inFrame = measure?.frame && recordFrameTest(measure.frame, Date.now());
  const drawn = inFrame && hasDrawnPoint(id);
  for (const record of seen) {
    if (record?.id === undefined || record.id === null) continue;
    // Listed or selected by its id: nothing to measure. (Its key, a FIRMS
    // getter, is read in admit, for contenders only.)
    if (byId.size && byId.has(String(record.id))) continue;
    const worst = best.length === keep ? best[keep - 1] : null;
    const cutoff =
      worst && !drawn ? worst.rank + (measure?.reachKm ?? 0) : Infinity;
    let { at, km } = nearestRecordPoint(center, record, { withinKm: cutoff });
    if (!at || !Number.isFinite(km)) continue;
    // A cable's line can pass nearer than its samples: bound it by its paths.
    const lines = measure ? record[CONTEXT_LINES] : null;
    let nearKm = km;
    if (lines)
      for (const { bounds } of lines)
        nearKm = Math.min(nearKm, distanceToInspectorBounds(center, bounds));
    if (nearKm > cutoff) continue;
    let inView =
      inFrame && inspectorPointRecord(record)
        ? inFrame(id, record, null, at)
        : measure?.member(at.lineAnchor ? { lat: at.lat, lon: at.lon } : at);
    // The part nearest the centre can be outside while another part crosses the view.
    if (
      measure?.rect &&
      !inView &&
      nearKm <= measure.reachKm &&
      !inspectorPointRecord(record)
    ) {
      const inside = nearestRecordPoint(center, record, {
        rect: measure.rect,
        visible: measure.visible,
        crossing: measure.crossing,
      });
      if (inside.at && measure.visible(inside.at)) {
        ({ at, km } = inside);
        inView = true;
      }
    }
    const rank = measure && !inView ? measure.rowKm(at) : measure ? 0 : km;
    if (lines && !inView)
      lineRecords.push({
        record,
        at,
        km,
        rank,
        floor: nearKm - measure.reachKm,
      });
    else admit(record, at, km, rank, inView);
  }
  lineRecords.sort((a, b) => a.floor - b.floor);
  const budget = { left: LINE_REFINE_BUDGET };
  for (const { record, at, km, rank, floor } of lineRecords) {
    const worst = best.length === keep ? best[keep - 1] : null;
    if (worst && floor > worst.rank) break;
    const nearest = linePointNearestFootprint(
      record[CONTEXT_LINES],
      measure.edgeKm,
      worst ? Math.min(rank, worst.rank) : rank,
      (bounds) => distanceToInspectorBounds(center, bounds) - measure.reachKm,
      budget,
    );
    if (nearest.at)
      admit(
        record,
        nearest.at,
        greatCircleKm(center, nearest.at),
        measure.rowKm(nearest.at),
        false,
      );
    else admit(record, at, km, rank, false);
  }
  return best.map(({ record, key, km, at, rank, inView }) => {
    const named = listTitle(id, record, '');
    // FIRMS keeps light positions here. Resolve the full detection by its
    // stable key when the row opens, even if a refresh renumbered it.
    const detectionKey = id === 'local-firms' ? record.key : null;
    return {
      key,
      ...named,
      ...(measure && { inView, edgeKm: rank }),
      distanceKm: km,
      identity: {
        layerId: id,
        id: detectionKey ?? record.id,
        label: record.name || named.title,
        lat: at.lat,
        lon: at.lon,
        ...(at.lineAnchor ? { lineAnchor: true } : {}),
        ...(!detectionKey && { record }),
      },
    };
  });
}
/** Split remembered rows at the footprint, measuring outside rows from its edge. */
export function viewRememberedRows(
  module,
  id,
  center,
  rows,
  limit,
  measure,
  skipId = '',
) {
  const inside = [];
  const outside = [];
  for (const { inView, edgeKm, ...row } of rememberedRows(
    module,
    id,
    center,
    rows,
    limit,
    skipId,
    measure,
  )) {
    if (inView) inside.push(row);
    else {
      if (measure) row.distanceKm = edgeKm;
      outside.push(row);
    }
  }
  return { inside, outside };
}

/** Merge remembered records into the nearby and beyond parts of a card's page. */
function fillFromRemembered({ rows, beyond, count }, seen, radiusKm, pageSize) {
  const near = seen.filter((row) => row.distanceKm <= radiusKm);
  const far = seen.filter((row) => !(row.distanceKm <= radiusKm));
  if (near.length) {
    rows = [...rows, ...near].sort(byKm);
    count = (count ?? 0) + near.length;
  }
  return {
    rows,
    beyond: [...beyond, ...far]
      .sort(byKm)
      .slice(0, Math.max(0, pageSize - rows.length)),
    count,
  };
}

/** Build the rows and counts for a layer card in the Inspector. */
export function composeViewRows(
  module,
  id,
  list,
  { count, scope, center, globe, measure, remembers },
) {
  const fallback = list?.scope === 'closest';
  let rows = fallback ? [] : (list?.items ?? []);
  if (fallback) count = 0;
  const listed = unlistedInScope({
    inScope: list?.scope === 'view' || scope === 'overhead',
    count,
    shown: rows.length,
    overhead: list?.overhead,
  });
  let beyond =
    globe || listed ? [] : fallback ? list.items : (list?.beyond ?? []);
  const cities =
    Boolean(module?.getCities?.()?.length) ||
    rows.some((row) => module?.isCity?.(row.identity?.id));
  if (!remembers || !center)
    return { rows, beyond, count, fallback, listed, cities, recalled: false };
  let recalled = false;
  if (cities && !globe) {
    const keys = new Set(rows.map((row) => row.key));
    beyond = cityRows(module, Infinity, center, id)
      .filter((row) => !keys.has(row.key))
      .map((row) =>
        measure ? { ...row, distanceKm: measure.rowKm(row.identity) } : row,
      )
      .sort(byKm)
      .slice(0, Math.max(0, LIST_ROWS - rows.length));
  } else if (globe && id === 'weather-cyclones') {
    // At globe scale, list loaded advisories whether or not the storm is in view.
    const additional = rememberedRows(module, id, center, rows, LIST_ROWS);
    recalled = additional.length > 0;
    if (recalled) rows = [...rows, ...additional].sort(byKm);
  } else if (
    !cities &&
    (!globe || (!rows.length && id === 'local-firms')) &&
    rows.length + beyond.length < LIST_ROWS
  ) {
    const { inside, outside } = viewRememberedRows(
      module,
      id,
      center,
      [...rows, ...beyond],
      LIST_ROWS,
      measure,
    );
    recalled = Boolean(inside.length || outside.length);
    if (inside.length) {
      rows = [...rows, ...inside].sort(byKm);
      if (scope !== 'total' && scope !== 'overhead')
        count = (Number.isFinite(count) ? count : 0) + inside.length;
    }
    if (outside.length) beyond = [...beyond, ...outside].sort(byKm);
  }
  return { rows, beyond, count, fallback, listed, cities, recalled };
}

export function composeNearbyRows(
  module,
  list,
  { center, radiusKm, pageSize, remembers, excludeKey, seen },
) {
  const fallback = list.scope === 'closest';
  const rows = fallback ? [] : (list.items ?? []);
  const beyond = fallback ? (list.items ?? []) : (list.beyond ?? []);
  const count = fallback ? 0 : list.count;
  if (fallback || !remembers || rows.length + beyond.length >= pageSize)
    return { rows, beyond, count, fallback };
  const records =
    seen ??
    rememberedRows(
      module,
      list.layerId,
      center,
      [...rows, ...beyond],
      pageSize + beyond.length,
      excludeKey,
    );
  return {
    ...fillFromRemembered({ rows, beyond, count }, records, radiusKm, pageSize),
    fallback,
  };
}

/** Layers whose map shows the card's item selected, with its own label. */
const MAP_SELECTS = new Set([
  'bikeshare',
  'alpr-cameras',
  'drone-airspace',
  'us-tfr',
  'military-installations',
]);
/** How many cards Back can step through. */
const HISTORY_MAX = 5;

/** The card key of a Space Missions mission. */
export const missionCardKey = (id) => `rocket-launches:${id}`;

/**
 * The thing the Context panel is about: whatever was last clicked on the
 * globe, chosen in the omnibar, or picked from the card's nearby list.
 *
 * The shell connects `{dataManager(), flyTo(card), follow(card), openPanel()}`;
 * until then nothing can be selected.
 */
export const useEntityCardStore = defineStore('gev-entity-card', () => {
  const shell = shallowRef(null);
  /** The card model from `describeEntity`, or null. */
  const card = shallowRef(null);
  // A camera card open while Cameras is off (from search, a pin) stays in
  // use: the layer keeps its record when it frees its memory.
  onScopeDispose(
    addHeldCameraSource(() =>
      card.value?.layerId === 'cctv' && card.value.identity?.id
        ? [card.value.identity.id]
        : [],
    ),
  );
  /** True once a moving item has dropped out of its feed. */
  const lost = ref(false);
  // Saved receiver coordinates may drive external reads only while the source is enabled.
  function privatePositionWithheld(layerId) {
    if (layerId !== 'local-adsb') return false;
    void managerVersion.value;
    void layerRevision.value;
    const manager = dataManager();
    return (
      !manager?.layers?.has(layerId) || manager.isEnabled?.(layerId) !== true
    );
  }

  /**
   * Withhold a sighting's position if the feed lost it or its layer is off,
   * a private receiver's position while its source is off, and any position
   * the feed no longer confirms.
   */
  const locationWithheld = computed(
    () =>
      Boolean(card.value) &&
      ((card.value.layerId === 'wildlife-sightings' &&
        (lost.value || layerOff('wildlife-sightings'))) ||
        privatePositionWithheld(card.value.layerId) ||
        card.value.positionUnconfirmed === true),
  );

  /** Whether the card was opened from the Pinned tab (it outlives its layer). */
  const fromPin = ref(false);
  /** Bumped on each refresh, so ages shown on the card tick. */
  const tick = ref(0);
  /**
   * Where the open card wants the view's weather (above its More details),
   * set by the card while it shows; null when no card offers a place.
   */
  const inlineWeather = shallowRef(null);
  /**
   * True while the item is not to be seen: out of its feed, off screen or
   * behind the globe. The card then offers to find it.
   */
  const away = ref(false);
  /**
   * Finding the item again (see locate): `'idle'`, `'finding'` while its
   * layer looks it up, or `'none'` when it has no reading at the time.
   */
  const finding = ref('idle');
  /**
   * Where an item out of its feed was found (see locate):
   * `{lat, lon, altitudeM, observedAtMs, atMs}`, or null.
   */
  const located = shallowRef(null);
  /** The track reference of the card's item, kept for when it leaves its feed. */
  let reference = null;
  let locating = null;
  /** An aircraft found again is followed once it is back in its feed. */
  let followWhenBack = false;
  /**
   * What the camera shows, for the panel to describe when nothing is picked:
   * `{center: {lat, lon}, rect: {west, south, east, north}, heightM,
   * eye: {lat, lon}, corners: [{lat, lon, edge?: true}] | null, groundM, groundFootprint, pose}`.
   * The pose also records camera orientation.
   */
  const view = shallowRef(null);
  /** Explicit view changes that do not begin as a globe gesture. */
  const viewCommandRevision = ref(0);
  function noteViewCommand() {
    viewCommandRevision.value++;
  }
  /** Whether the last view came from a camera still moving (see setView). */
  const viewMoving = ref(false);
  const scopeTier = shallowRef(null);
  const indexedRevision = ref(0);
  const selectedScopeOwner = shallowRef(null);
  function setSelectedScopeOwner(owner) {
    selectedScopeOwner.value = owner;
    return () => {
      if (selectedScopeOwner.value !== owner) return;
      selectedScopeOwner.value = null;
      if (!readViewContextShown()) scopeIndex.suspend();
    };
  }
  function scopeIsShown() {
    return readViewContextShown() || selectedScopeOwner.value?.() === true;
  }
  const scopeIndex = createInspectorIndexCache({
    shown: () =>
      scopeIsShown() && globalThis.document?.visibilityState !== 'hidden',
    changed: () => indexedRevision.value++,
  });
  const scopedAnswers = new Map();
  const inspector = shallowRef({ shown: false, mountId: null });
  let readInspectorVisibility;
  const inspectorRows = shallowRef([]);
  const inspectorPulse = ref(0);
  const viewWeather = shallowRef(null);
  const inspectorLists = shallowRef({});
  function setInspectorList(id, list) {
    inspectorLists.value = { ...inspectorLists.value, [id]: list };
  }
  /** The view and tier of the last stop (the first ones known until then). */
  const settledView = shallowRef(null);
  const settledTier = shallowRef(null);
  /**
   * A clear Recent Imagery day for the view while that layer is off
   * (ui/viewImagery.js): `{day, resolutionM}`, or null.
   */
  const viewImagery = shallowRef(null);
  /**
   * The cards opened one from another, oldest first, for Back: each entry is
   * the card that was left, `{key, identity, title, titleWords, fromNear,
   * viaKey, fromPin, following, view, card, revealedFire, leftAtMs}`, where
   * `key` is the card opened from it; a mission's entry also holds `under`,
   * the card it covered with its view and reveal. A fresh pick (map, search,
   * voice) starts again.
   */
  const history = shallowRef([]);
  /** The card Back returns to, or null. */
  const backTo = computed(() => history.value.at(-1) ?? null);
  /** A moving item Back found gone from its feed: `{key, atMs}`. */
  const lastSeen = shallowRef(null);
  /** How a card was left (More details, scroll), handed back by Back. */
  const restoreView = shallowRef(null);
  let saveView = null;
  let timer = null;

  const panelSurface = ref(null);
  const leadLayer = ref('');

  function setViewContextShown(shown, mountId, readVisibility) {
    readInspectorVisibility = mountId === null ? undefined : readVisibility;
    if (inspector.value.shown === shown && inspector.value.mountId === mountId)
      return;
    inspector.value = { shown, mountId };
    if (!scopeIsShown()) scopeIndex.suspend();
  }

  function readViewContextShown() {
    return inspector.value.shown && (readInspectorVisibility?.() ?? true);
  }

  function publishInspectorRows(rows) {
    if (inspectorRows.value === rows) triggerRef(inspectorRows);
    else inspectorRows.value = rows;
  }

  function pulseInspector() {
    inspectorPulse.value++;
  }

  function publishViewWeather(weather) {
    viewWeather.value = weather;
  }

  function publishViewImagery(offer) {
    viewImagery.value = offer;
  }

  /**
   * Recent Imagery's Setup on This view (Context ▸ Runs shows it). Without the
   * workflow, the view becomes the box from the manager's viewer, which works
   * before the layer's first init, and the layer turns on as its switch does.
   */
  async function openViewImagery() {
    if (!viewImagery.value) return;
    if (openImagerySetup(useRunsStore(), 'view') !== null) return 'setup';
    const dm = dataManager();
    const layer = dm?.layers?.get('recent-imagery')?.module;
    if (!viewImagery.value || !layer?.useCurrentView(dm.viewer)) return;
    if (dm.isEnabled?.('recent-imagery')) return;
    try {
      await dm.setEnabled('recent-imagery', true, { origin: 'user' });
    } catch {
      // The layer's own row says why it did not turn on.
    }
  }

  /** Manager identity changes invalidate row readers without a feed update. */
  const managerVersion = ref(0);
  /** Notifications from the current manager. */
  const layerRevision = ref(0);
  const baseCatalogRevision = ref(0);
  let subscription = { manager: null };
  let releaseContextRecord;

  function replaceContextRecordRelease(release) {
    releaseContextRecord?.();
    releaseContextRecord = release;
  }

  /**
   * The last layer a person turned on directly (Data Layers, voice, search),
   * `{layerId, at}`: a list layer's tab shows only for that, never for a
   * restore or a link.
   */
  const lastDirectOn = shallowRef(null);

  const recentParamsChangeAt = new Map();
  const pendingPanelRefreshes = new Set();
  const PARAMS_REFILL_WINDOW_MS = 10_000;

  function invalidateLayerCaches(layerId, { preserveScopedKey = false } = {}) {
    if (!layerId) return;
    inViewLayers.delete(layerId);
    viewportLayers.delete(layerId);
    inspectorLayers.delete(layerId);
    scopeIndex.invalidate(layerId);
    const previous = scopedAnswers.get(layerId);
    if (preserveScopedKey && previous) {
      previous.key = null;
    } else {
      scopedAnswers.delete(layerId);
    }
    inViewSearchLayers.delete(layerId);
    for (const scope of nearbyScopes) scope.cache.delete(layerId);
  }

  /** Force an immediate breakdown/context recompute for a layer (e.g. after filter refill). */
  function refreshLayer(layerId) {
    if (!layerId) return;
    recentParamsChangeAt.delete(layerId);
    pendingPanelRefreshes.delete(layerId);
    invalidateLayerCaches(layerId);
    layerRevision.value++;
    pulseInspector();
  }

  function onLayerChange(change) {
    const isMoving = Boolean(
      change?.layerId && entityKind(change.layerId).moving,
    );
    const isParamsRefillRefresh =
      change?.type === 'refresh' &&
      isMoving &&
      recentParamsChangeAt.has(change.layerId) &&
      Date.now() - recentParamsChangeAt.get(change.layerId) <
        PARAMS_REFILL_WINDOW_MS;
    if (change?.type === 'params' && isMoving) {
      recentParamsChangeAt.set(change.layerId, Date.now());
    }
    if (
      change?.type === 'params' ||
      change?.type === 'registrations' ||
      (change?.type === 'refresh' && (!isMoving || isParamsRefillRefresh)) ||
      (change?.type === 'visibility' && change.enabled === false)
    ) {
      if (isParamsRefillRefresh) recentParamsChangeAt.delete(change.layerId);
      invalidateLayerCaches(change.layerId, {
        preserveScopedKey: change?.type === 'refresh',
      });
    }
    if (!change?.layerId || change.layerId === BASES_LAYER)
      baseCatalogRevision.value++;
    layerRevision.value++;
    if (isParamsRefillRefresh) pulseInspector();
    if (
      change?.type === 'visibility' &&
      change.enabled &&
      (change.origin === 'user' || change.origin === 'voice')
    )
      lastDirectOn.value = { layerId: change.layerId, at: Date.now() };
    else if (
      change?.type === 'visibility' &&
      lastDirectOn.value?.layerId === change.layerId
    )
      lastDirectOn.value = null;
  }

  /** Each layer's last seen `stats.nearbyRevision`. */
  const nearbyRevisions = new Map();

  /** Whether a layer's off-thread Nearby records moved since last seen. */
  function nearbyAnswerArrived(manager, layerId) {
    const module = manager?.layers?.get?.(layerId)?.module;
    if (typeof module?.getNearbyRecords !== 'function') return false;
    let revision;
    try {
      revision = module.getStats?.()?.nearbyRevision;
    } catch {
      return false;
    }
    if (revision === undefined || nearbyRevisions.get(layerId) === revision)
      return false;
    nearbyRevisions.set(layerId, revision);
    return true;
  }

  function listen(manager) {
    if (subscription.manager === manager) return;
    const previous = subscription;
    const next = { manager };
    subscription = next;
    previous.off?.();
    previous.offActivity?.();
    lastDirectOn.value = null;
    const selected = card.value;
    replaceContextRecordRelease(
      selected &&
        manager?.layers
          ?.get(selected.layerId)
          ?.module?.retainContextRecord?.(selected.identity.id),
    );
    inViewLayers.clear();
    viewportLayers.clear();
    inspectorLayers.clear();
    scopeIndex.retain(new Set());
    scopedAnswers.clear();
    inViewSearchLayers.clear();
    for (const scope of nearbyScopes) {
      scope.cache.clear();
      scope.last = null;
    }
    inViewMemo.clear();
    recentParamsChangeAt.clear();
    pendingPanelRefreshes.clear();
    nearbyRevisions.clear();
    let lastSatelliteLoad;
    try {
      next.off = manager?.subscribe?.((change) => {
        if (subscription === next) onLayerChange(change);
      });
      next.offActivity = manager?.subscribeActivity?.(({ type, layerId }) => {
        if (subscription !== next) return;
        // A layer's Nearby records computed off the main thread arrived
        // (getNearbyRecords): the panels read that layer again.
        const nearbyChanged =
          type === 'panel' && nearbyAnswerArrived(manager, layerId);
        const tracksSatelliteLoad = type === 'panel' && keepsFullLoad(layerId);
        if (nearbyChanged && !tracksSatelliteLoad) layerRevision.value++;
        // Remember a complete load even when the refill already redraws Context.
        let satelliteLoadChanged = false;
        if (tracksSatelliteLoad) {
          try {
            const stats = manager.layers.get(layerId)?.module?.getStats?.();
            const load = completeFullLoadStats(stats);
            if (!load) {
              lastSatelliteLoad = null;
            } else if (
              load.count !== lastSatelliteLoad?.count ||
              load.completedAt !== lastSatelliteLoad?.completedAt
            ) {
              lastSatelliteLoad = {
                count: load.count,
                completedAt: load.completedAt,
              };
              satelliteLoadChanged = true;
            }
          } catch {
            // A failed stats read cannot certify a load.
            lastSatelliteLoad = null;
          }
        }
        // When a moving layer (e.g. Flights) widens/clears a filter and finishes
        // its out-of-band refill, `panel.invalidate()` publishes `type: 'panel'`.
        // Schedule a coalesced cache invalidation + Context recompute so the
        // Flights breakdown bar updates immediately without waiting for the next
        // periodic telemetry refresh (and never re-entering synchronous renders).
        if (
          type === 'panel' &&
          layerId &&
          entityKind(layerId).moving &&
          recentParamsChangeAt.has(layerId)
        ) {
          if (
            Date.now() - recentParamsChangeAt.get(layerId) <
            PARAMS_REFILL_WINDOW_MS
          ) {
            if (!pendingPanelRefreshes.has(layerId)) {
              pendingPanelRefreshes.add(layerId);
              queueMicrotask(() => {
                pendingPanelRefreshes.delete(layerId);
                if (subscription !== next) return;
                invalidateLayerCaches(layerId);
                layerRevision.value++;
                pulseInspector();
              });
            }
            return;
          }
          recentParamsChangeAt.delete(layerId);
        }
        if (tracksSatelliteLoad && (nearbyChanged || satelliteLoadChanged))
          layerRevision.value++;
        // Vessel cap counts can change on camera refills or selection,
        // without a manager refresh. Only republish the displayed metadata.
        if (
          type === 'panel' &&
          layerId === 'ais-live-vessels' &&
          readViewContextShown()
        )
          layerRevision.value++;
        if (type !== 'registrations' || manager.layers.has(layerId)) return;
        // Removal retires all answers for this registration, even while
        // Inspector is closed and before the id can be added again.
        onLayerChange({ type, layerId });
      });
    } catch {
      // Read the manager even if it cannot send notifications.
    }
    // The manager can first appear during a computed read.
    queueMicrotask(() => {
      if (subscription === next) {
        managerVersion.value++;
        baseCatalogRevision.value++;
      }
    });
  }

  function connect(next) {
    listen(null);
    shell.value = next ? markRaw(next) : null;
    if (!next) clear();
    dataManager();
  }

  /** A layer's options from a card (its filters), as the Data Layers row sets them. */
  function setLayerParams(layerId, params) {
    const manager = dataManager();
    if (manager?.setLayerParams)
      return manager.setLayerParams(layerId, params, { origin: 'user' });
    return layerOf(layerId)?.setParams?.(params);
  }

  function dataManager() {
    const manager = shell.value?.dataManager?.() || null;
    listen(manager);
    return manager;
  }

  function syncDataManager() {
    dataManager();
  }

  /**
   * An item's card model: a place's from the place card (it is no layer's
   * record), anything else's from its layer.
   */
  const describeAny = (identity, options) =>
    identity?.layerId === PLACE_LAYER
      ? describePlace(identity)
      : describeEntity(dataManager(), identity, options);

  /** A fresh description of an item, without making it the card (the dock). */
  function describe(identity) {
    try {
      return describeAny(identity) || null;
    } catch {
      return null;
    }
  }

  /**
   * Read the card on show again from a changed identity (a drawn shape
   * renamed), in place: not a new pick, so Context stays on its tab.
   * @returns {boolean} Whether it was the card on show.
   */
  function reread(identity) {
    if (!identity || card.value?.identity?.id !== identity.id) return false;
    return read(identity);
  }

  function read(identity, options) {
    const next = describeAny(identity, options);
    if (!next) return false;
    card.value = markRaw(next);
    lost.value = false;
    tick.value++;
    return true;
  }

  /**
   * Where a card's data comes from, for its footer: the item's own source,
   * else its layer's live feed (the name the layer list shows).
   */
  function sourceOf(current) {
    if (!current) return '';
    if (current.source) {
      if (current.layerId === 'traffic') {
        const words = formatFact('source', current.source)?.words;
        if (typeof words?.text === 'string') return sayWords(words);
      }
      return current.source;
    }
    const dm = shell.value?.dataManager?.();
    const layer = dm?.getAll?.().find((row) => row.id === current.layerId);
    return layerSourceText(layer) || '';
  }
  const canCockpit = () => Boolean(shell.value?.canCockpit?.(card.value));
  function cockpit() {
    if (card.value) shell.value?.cockpit?.(card.value);
  }

  /**
   * @param {?object} next The view, or null.
   * @param {{settled?: boolean}} [options] `settled: false` for a camera
   *   still moving; a costly layer then keeps its last rows a while (see
   *   readLayers) rather than being read again for each step.
   */
  function setView(next, { settled = true } = {}) {
    viewMoving.value = Boolean(next) && !settled;
    if (!next?.center) scopeTier.value = null;
    else {
      const tier = inspectorViewTier(next, scopeTier.value);
      if (
        scopeTier.value?.band !== tier.band ||
        scopeTier.value?.globe !== tier.globe ||
        scopeTier.value?.city !== tier.city
      )
        scopeTier.value = tier;
    }
    view.value = next ? markRaw(next) : null;
    const moving = viewMoving.value;
    if (!moving || !settledView.value) settledView.value = view.value;
    if (!moving || !settledTier.value) settledTier.value = scopeTier.value;
  }
  /** Ask a flight's layer for its route, type and photo, so the card can show
   * them. The first asked goes out at once from an idle queue, and the last
   * asked goes next from a busy one: the route is both.
   */
  function requestLookups(identity) {
    if (!identity?.id || !['flights'].includes(identity.layerId)) return;
    const layer = shell.value?.dataManager?.()?.layers?.get?.(identity.layerId);
    for (const request of [
      'requestRoute',
      'requestPhoto',
      'requestType',
      'requestRoute',
    ])
      try {
        layer?.module?.[request]?.(identity.id);
      } catch {
        // Not looked up then; the card shows without it.
      }
  }

  /** A layer's items in an area that pass a test (see layerMatches). */
  function matchesIn(layerId, area) {
    const dm = shell.value?.dataManager?.();
    if (!dm || !dm.isEnabled?.(layerId)) return null;
    return layerMatches(dm, layerId, area);
  }

  const exactNumber = (n) => (Number.isFinite(n) ? n : 'x');
  function viewKey(where, corners) {
    const rect = where.rect
      ? [where.rect.west, where.rect.south, where.rect.east, where.rect.north]
          .map(exactNumber)
          .join(',')
      : '';
    const eye = where.eye
      ? `${exactNumber(where.eye.lat)},${exactNumber(where.eye.lon)}`
      : '';
    const footprint =
      corners
        ?.map(
          ({ lat, lon, edge }) =>
            `${exactNumber(lat)},${exactNumber(lon)}${edge ? 'e' : ''}`,
        )
        .join('|') ?? '';
    const frame = where.frustum ? JSON.stringify(where.frustum) : '';
    return `${exactNumber(where.center.lat)},${exactNumber(where.center.lon)},${exactNumber(where.heightM)}|${rect}|${eye}|${footprint}|${frame}`;
  }
  /** How long a moving layer's rows are kept, from what its last read cost. */
  const movingWait = (costMs) =>
    Math.min(
      MOVING_REFRESH_MAX_MS,
      Math.max(MOVING_REFRESH_MS, costMs / MOVING_REFRESH_COST_SHARE),
    );

  /**
   * Reads each layer that is on on its own, keeping each one's answer in
   * `cache` (per layer: `{place, options, revision, value, at, costMs}`)
   * while its key holds: the exact place, the options
   * and the layer's update time, count and optional records revision. A refresh
   * from another layer never rereads it. Moving items (satellites, aircraft)
   * are also read again once their answer expires, since satellites stamp a
   * revision only when new orbits arrive. Wildlife also ages out without a
   * feed revision. Nearby limits the adaptive wait for both cases.
   * While the camera is still moving, a costly layer (its last read over
   * COSTLY_READ_MS) whose revision and options are unchanged keeps its
   * answer for movingWait(costMs) too; a settled view reads it at once.
   * @returns {boolean} Whether any layer's answer changed or went.
   */
  function readLayers(
    cache,
    rows,
    place,
    options,
    readOne,
    maxMovingWait = Infinity,
  ) {
    const now = Date.now();
    const moving = viewMoving.value;
    let changed = false;
    for (const id of cache.keys())
      if (!rows.some((row) => row.id === id)) {
        cache.delete(id);
        changed = true;
      }
    for (const row of rows) {
      const revision = `${row.stats?.lastUpdate ?? ''}:${row.stats?.count ?? ''}:${row.stats?.recordsRevision ?? ''}:${row.stats?.nearbyRevision ?? ''}`;
      const kept = cache.get(row.id);
      const refreshByAge =
        entityKind(row.id).moving || row.id === 'wildlife-sightings';
      const fresh =
        kept &&
        now - kept.at <
          Math.min(
            movingWait(kept.costMs),
            refreshByAge ? maxMovingWait : Infinity,
          );
      const same =
        kept && kept.options === options && kept.revision === revision;
      const samePlace = kept?.place === place;
      if (same && (kept.failed || kept.usedFallback)) {
        if (samePlace && now - kept.at < INSPECTOR_PULSE_MS) continue;
      } else if (same) {
        if (samePlace && (fresh || !refreshByAge)) continue;
        if (fresh && moving && kept.costMs > COSTLY_READ_MS) continue;
      }
      const started = globalThis.performance?.now?.() ?? now;
      let value = null;
      let failed = false;
      let usedFallback = false;
      try {
        value = readOne(row, () => {
          usedFallback = true;
        });
      } catch {
        // A host layer can recover without publishing a new data revision.
        // Retry its failed read on a later Inspector pulse.
        failed = true;
      }
      const costMs = (globalThis.performance?.now?.() ?? now) - started;
      cache.set(row.id, {
        place,
        options,
        revision,
        value,
        at: now,
        costMs,
        failed,
        usedFallback,
      });
      changed = true;
    }
    return changed;
  }

  const IN_VIEW_PER_LAYER = 3;
  /** Per layer, as readLayers keeps it. */
  const inViewLayers = new Map();
  const viewportLayers = new Map();
  const inspectorLayers = new Map();
  const inViewSearchLayers = new Map();
  const inViewMemo = new Map();
  // These sources fetch a view-sized window, so points outside the view
  // cannot be interpreted as the nearest available results farther away.
  const viewLoaded = new Set([
    STREET_LEVEL_LAYER,
    'ais-live-vessels',
    'transit',
    'rail',
    'bikeshare',
    'military-installations',
    'osm-places',
    'air-quality',
    'gnss-integrity',
    'traffic',
  ]);
  const worldBounds = { west: -180, east: 180, south: -90, north: 90 };

  function inspectorGroup(
    id,
    radius = DEFAULT_CONTEXT_RADIUS_KM,
    options = {},
  ) {
    void indexedRevision.value;
    void layerRevision.value;
    const version = managerVersion.value;
    if (
      !(options.anchor
        ? selectedScopeOwner.value?.()
        : readViewContextShown()) ||
      globalThis.document?.visibilityState === 'hidden'
    )
      return null;
    const where = options.where ?? view.value;
    const tier = options.tier ?? scopeTier.value;
    const row = options.row ?? liveLayer(id);
    if (!where?.center || !tier || !row) return null;
    const module = layerOf(id);
    const selected = options.anchor != null;
    const globe = !selected && tier.globe;
    const overhead =
      !globe &&
      isOverheadAircraftLayer(id) &&
      Number.isFinite(options.overheadRadius) &&
      (selected || aircraftOverheadView(where));
    const local =
      !globe &&
      (supportsLocalScopes(id) || overhead) &&
      !options.query &&
      !options.page;
    const dual = local && selected;
    const empty = local ? emptyFeedState(row.stats) : null;
    if (empty) return { layerId: id, ...empty, count: null, items: [] };
    const anchor = options.anchor ?? where.center;
    const sky = !globe && where.groundFootprint === false;
    const frame =
      !globe && !selected && isViewFrame(where.frustum) ? where.frustum : null;
    const center = sky ? (where.eye ?? where.center) : where.center;
    const scale = inspectorViewScale(where);
    const rect = where.rect ?? worldBounds;
    const aircraft = isAircraftLayer(id);
    // Closest to: aircraft at any distance; other layers within 250 km or
    // three times the card radius (a selected item) or the view scale,
    // whichever is greater.
    const closestLimit = aircraft
      ? 20_000
      : Math.min(
          20_000,
          Math.max(DEFAULT_CONTEXT_RADIUS_KM, 3 * (selected ? radius : scale)),
        );
    const closest =
      !globe &&
      (!sky || selected) &&
      !viewLoaded.has(id) &&
      typeof module?.getViewRecords !== 'function' &&
      where.rect != null &&
      inspectorFootprintSpan(rect) > 0;
    const nearestOnly =
      !sky && !globe && tier.city && inspectorFootprintSpan(rect) > 4 * scale;
    const revision = JSON.stringify([
      version,
      row.stats?.recordsRevision,
      row.stats?.lastUpdate,
      row.stats?.count,
      options.revision,
    ]);
    const settings = [
      selected ? radius : null,
      globe,
      sky,
      nearestOnly,
      options.excludeKey,
      options.limit,
      options.query,
      options.page,
      options.beyond,
      overhead ? options.overheadRadius : null,
      getLocale(),
    ];
    const optionsKey = JSON.stringify([...settings, options.anchor]);
    // The observer and Overhead range keep the exit margin across movement
    // and changes of card radius, page or language.
    const overheadKey = JSON.stringify([
      globe,
      sky,
      overhead ? options.overheadRadius : null,
      selected ? (card.value?.key ?? null) : null,
    ]);
    const scopeKey = `${optionsKey}:${viewKey(where, where.corners)}`;
    const key = `${revision}:${scopeKey}`;
    // `cache: false` reads without taking the shown card's answer slot.
    const cached = options.cache !== false;
    const previous = scopedAnswers.get(id);
    const drawn = Boolean(frame && hasDrawnPoint(id));
    const now = Date.now();
    if (
      cached &&
      previous?.key === key &&
      (!drawn || now - previous.at < movingWait(previous.costMs))
    )
      return previous.value;
    if (
      cached &&
      viewMoving.value &&
      previous?.key &&
      previous.revision === revision &&
      previous.optionsKey === optionsKey &&
      now - previous.at <
        (previous.costMs > COSTLY_READ_MS ? movingWait(previous.costMs) : 1000)
    )
      return previous.value;
    const started = globalThis.performance?.now?.() ?? now;

    let value;
    const summarizePopulation =
      typeof module?.getContextPopulation === 'function';
    const read =
      options.read ||
      (() =>
        summarizePopulation && !module.getInspectorContextPoints
          ? { points: module.getContextPopulation() }
          : readInspectorSnapshot(dataManager(), id));
    const hasAreaReader =
      typeof module?.getViewRecords === 'function' &&
      typeof module?.getNearbyContextPoints !== 'function' &&
      !options.read &&
      !(globe && id === STREET_LEVEL_LAYER);
    const source = hasAreaReader
      ? null
      : scopeIndex.indexFor(id, revision, read);
    if (source?.failed) {
      if (cached) scopedAnswers.delete(id);
      return { layerId: id, readFailed: true, count: null, items: [] };
    }
    if (source && !source.ready) {
      // A replacement index builds in slices. Preserve the last settled view
      // until it can publish rows for the same camera, range and query.
      if (
        cached &&
        previous?.scopeKey === scopeKey &&
        previous.value &&
        !previous.value.readFailed
      )
        return previous.value;
      return { layerId: id, loading: true, count: null, items: [] };
    }

    try {
      // Without a frame retain the footprint and sky-only fallbacks.
      const skyAircraft =
        !frame && sky && !selected && aircraft ? where.frustum : null;
      const eye = where.eye ?? where.center;
      const frameRect = frame
        ? inspectorPointBounds(
            eye,
            viewFrameReachKm(frame, source?.index.ceilingM),
          )
        : null;
      const bounds = frameRect ? [frameRect] : sky || dual ? [] : [rect];
      if (dual) bounds.push(inspectorPointBounds(anchor, radius));
      if (overhead) {
        bounds.push(
          selected
            ? inspectorPointBounds(anchor, options.overheadRadius)
            : expandInspectorBounds(rect, options.overheadRadius),
        );
      }
      if (skyAircraft)
        bounds.push(
          inspectorPointBounds(
            eye,
            horizonKm(where.heightM) + horizonKm(AIRCRAFT_CEILING_M),
          ),
        );
      // An airborne aircraft on screen can lie over the ground between the
      // eye and the footprint.
      if (
        !frame &&
        aircraft &&
        !sky &&
        !globe &&
        !dual &&
        where.corners?.length === 4 &&
        where.corners.every(
          (corner) =>
            Number.isFinite(corner?.lat) && Number.isFinite(corner?.lon),
        ) &&
        Number.isFinite(eye?.lat) &&
        Number.isFinite(eye?.lon)
      )
        bounds.push(
          inspectorPointBounds(
            eye,
            Math.max(
              ...where.corners.map((corner) => greatCircleKm(eye, corner)),
            ),
          ),
        );
      const fromAnchor = (at) => greatCircleKm(anchor, at);
      const { edgeKm: closestKm, rowKm } = !closest
        ? {}
        : selected
          ? { edgeKm: fromAnchor, rowKm: fromAnchor }
          : inspectorOutsideDistance(where, inspectorScope(where).hemisphere);
      const scope = {
        radius,
        bounds,
        page: options.page,
        index: source?.index,
        localScopes: dual ? { anchor, excludeKey: options.excludeKey } : null,
        beyond: options.beyond ?? 0,
        overhead: overhead
          ? {
              radius: options.overheadRadius,
              distance: selected
                ? (at) => greatCircleKm(anchor, at)
                : inspectorGroundDistance(where, rect, false),
              ...(!selected && {
                rowDistance: (at) => greatCircleKm(anchor, at),
              }),
              aircraft:
                aircraft && (selected || tier.city)
                  ? aircraftOverheadTest({
                      ...anchor,
                      altitudeM:
                        anchor.altitudeM ?? (selected ? 0 : where.groundM),
                    })
                  : null,
              previous:
                previous?.overheadKey === overheadKey
                  ? (previous.value?.overhead?.keys ?? new Set())
                  : new Set(),
            }
          : null,
        collectPopulation: summarizePopulation && !globe,
        nearestOnly,
        isPoint: inspectorPointRecord,
        closestLimit,
        closest: rowKm,
        closestCells:
          closestKm && source
            ? source.index.cellsByDistance(
                // The centre can lie outside the bounds.
                [
                  inspectorPointBounds(anchor, closestLimit),
                  ...(selected
                    ? []
                    : [expandInspectorBounds(rect, closestLimit)]),
                ],
                closestKm,
              )
            : null,
        ...(source && {
          snapshot: {
            source: source.source,
            // A moving icon can enter the frame from outside any report bounds.
            points: source.index.points(bounds, drawn),
          },
        }),
        ...(!source &&
          !frame &&
          sky &&
          !selected && { snapshot: { source: null, points: [] } }),
      };
      const perLayer = options.limit ?? 3;
      const summarize = (optionsForScope) =>
        viewSummaryForLayer(dataManager(), row, frameRect ?? rect, center, {
          perLayer,
          query: options.query,
          shownLayerName,
          breakdown: !globe,
          includeEmpty: true,
          includeDrawnCoverage: true,
          frame,
          hemisphere: !frame && (globe || inspectorScope(where).hemisphere),
          clipViewport: !globe,
          heightM: where.heightM,
          eye: where.eye,
          corners: where.corners,
          skyFrustum: skyAircraft,
          throwOnReadError: true,
          inspector: optionsForScope,
        });
      if (globe && source && !options.query && source.index.pointOnly) {
        for (const span of [10, 30, 100, 350, 1200]) {
          value = summarize({
            ...scope,
            page: null,
            sampleRadiusKm: span,
            snapshot: {
              source: source.source,
              points: source.index.points([inspectorPointBounds(center, span)]),
            },
          });
          if (
            value.items.length >= perLayer ||
            value.items.length === source.index.count
          )
            break;
        }
        if (value.items.length < Math.min(perLayer, source.index.count))
          value = summarize({ ...scope, page: null });
      } else {
        value = summarize(scope);
      }
      if (globe && value) {
        value = {
          ...value,
          // From orbit a layer counting the cities it marks (countNoun),
          // which its item index does not hold, lists them.
          ...(row.stats?.countNoun && row.stats?.count
            ? {
                count: row.stats.count,
                items: cityRows(module, LIST_ROWS, where.center, id),
              }
            : {
                count: source?.index.count ?? row.stats?.count ?? value.count,
              }),
          scope: 'loaded',
          breakdown:
            previous?.revision === revision && previous.globe
              ? previous.value?.breakdown
              : layerBreakdown(dataManager(), id, {
                  readRecords: source
                    ? () =>
                        Array.from(
                          source.index.points([worldBounds]),
                          (point) =>
                            source.source?.recordForPoint?.(point, false) ??
                            point,
                        )
                    : undefined,
                }),
        };
      }
      if (summarizePopulation && value) {
        const withSummary = (result) => {
          const { population, ...group } = result;
          return {
            ...group,
            summary: module.getContextSummary?.({
              population: globe ? module.getContextPopulation() : population,
            }),
          };
        };
        value = withSummary(value);
      }
    } catch {
      value = { layerId: id, readFailed: true, count: null, items: [] };
    }
    if (cached)
      scopedAnswers.set(id, {
        key,
        scopeKey,
        optionsKey,
        overheadKey,
        value,
        at: now,
        revision,
        globe,
        costMs: (globalThis.performance?.now?.() ?? now) - started,
      });
    return value;
  }

  /**
   * @param {string[]} ids
   * @param {{list?: boolean, overheadRadius?: number}} [options] `list`: a
   *   layer card's sorted list (rows in range, then rows past it), not the
   *   three nearest. `overheadRadius`: km within which aircraft count as
   *   Overhead.
   */
  function inspectorGroups(ids, { list = false, overheadRadius } = {}) {
    const enabled = new Map(liveLayers().map((row) => [row.id, row]));
    scopeIndex.retain(enabled);
    for (const id of scopedAnswers.keys())
      if (!enabled.has(id)) scopedAnswers.delete(id);
    const sized = list ? { limit: LIST_ROWS, beyond: LIST_BEYOND_ROWS } : {};
    return ids.flatMap((id) => {
      const row = enabled.get(id);
      const group =
        row && inspectorGroup(id, undefined, { row, ...sized, overheadRadius });
      return group ? [group] : [];
    });
  }

  /**
   * What the loaded layers have in the current view, by layer, nearest the
   * centre first (`viewSummaryForLayer`). At globe height Context uses the visible
   * hemisphere while the omnibar keeps the viewport bounds.
   *
   * Callers asking for fewer rows get a slice of the shared answer. Search
   * keeps its own per-layer cache keyed by query and limit. Globe search
   * includes unavailable layer reads so Context can report partial results.
   * @param {{perLayer?: number, query?: string, viewport?: boolean}} [options]
   */
  function inView(options = {}) {
    void managerVersion.value;
    const dm = dataManager();
    const where = view.value;
    if (!dm || !where?.center) return [];
    const inspectorViewport = options.viewport && options.breakdown;
    const scope = inspectorViewport ? inspectorScope(where) : null;
    const globe = isGlobeView(where);
    const frame =
      options.viewport && !globe && isViewFrame(where.frustum)
        ? where.frustum
        : null;
    const rows = liveLayers(dm).filter(
      (row) => !options.excludeLayers?.has(row.id),
    );
    if (scope?.noGround && !frame) {
      if (options.query) return [];
      return rows.map(({ id }) => ({
        layerId: id,
        count: null,
        items: [],
        readFailed: true,
      }));
    }
    const hemisphere = inspectorViewport
      ? !frame && scope.hemisphere
      : globe && !options.viewport;
    const rect = frame
      ? inspectorPointBounds(where.eye ?? where.center, viewFrameReachKm(frame))
      : where.rect;
    const query = options.query || '';
    const limit = query
      ? (options.perLayer ?? IN_VIEW_PER_LAYER)
      : IN_VIEW_PER_LAYER;
    const visibleLayers =
      globe && options.viewport ? viewportLayers : inViewLayers;
    const cache = query
      ? inViewSearchLayers
      : options.breakdown
        ? inspectorLayers
        : visibleLayers;
    const layers = rows.map((row) => row.id).join('|');
    const corners = inspectorViewport ? where.corners : null;
    const changed = readLayers(
      cache,
      rows,
      viewKey(where, corners),
      JSON.stringify([
        hemisphere,
        query,
        limit,
        !!options.breakdown,
        !!options.includeEmpty,
        !!options.includeDrawnCoverage,
        getLocale(),
      ]),
      (row, onSnapshotFallback) =>
        viewSummaryForLayer(dm, row, rect, where.center, {
          perLayer: limit,
          breakdown: options.breakdown,
          includeEmpty: options.includeEmpty,
          includeDrawnCoverage: options.includeDrawnCoverage,
          query,
          shownLayerName,
          frame,
          hemisphere,
          clipViewport: !!options.viewport,
          heightM: where.heightM,
          eye: where.eye,
          corners,
          throwOnReadError: true,
          onSnapshotFallback,
        }),
    );
    // Layers with the most in view first; ties keep the layer order.
    const sorted = () =>
      rows
        .map(({ id }) => {
          const cached = cache.get(id);
          return (options.includeEmpty || (query && hemisphere)) &&
            cached?.failed
            ? { layerId: id, count: null, items: [], readFailed: true }
            : cached?.value;
        })
        .filter(Boolean)
        .sort((a, b) => (b.count ?? -1) - (a.count ?? -1));
    if (query) return sorted();
    let memo = inViewMemo.get(cache);
    if (changed || memo?.layers !== layers) {
      memo = {
        layers,
        full: sorted(),
        sliced: new Map(),
      };
      inViewMemo.set(cache, memo);
    }
    const perLayer = Number.isFinite(options.perLayer)
      ? Math.min(options.perLayer, IN_VIEW_PER_LAYER)
      : IN_VIEW_PER_LAYER;
    if (perLayer >= IN_VIEW_PER_LAYER) return memo.full;
    if (!memo.sliced.has(perLayer))
      memo.sliced.set(
        perLayer,
        memo.full.map((group) => ({
          ...group,
          items: group.items.slice(0, perLayer),
        })),
      );
    return memo.sliced.get(perLayer);
  }
  /** Ask GEV about the view, with what is in it. */
  function askAboutView(summary) {
    const where = view.value;
    if (!where) return;
    const counts = summary
      .map((group) => `${group.count} ${group.layerName}`)
      .join(', ');
    shell.value?.askText?.(
      `What am I looking at? The view is centred on ${where.center.lat.toFixed(4)}, ${where.center.lon.toFixed(4)} from about ${Math.round(where.heightM)} m up${counts ? `, showing ${counts}` : ''}. What is here and what stands out?`,
    );
  }

  /** The layers that are on, as the data manager lists them. */
  function liveLayers(dm) {
    return allLayers(dm).filter((row) => row.enabled);
  }

  /** Every layer row, on or off (Context's suggested layers). */
  function allLayers(dm) {
    try {
      return (dm ?? dataManager())?.getAll?.() || [];
    } catch {
      return [];
    }
  }

  /**
   * The row `allLayers(dm).find((row) => row.id === id)` finds, made alone
   * (`getLayerRow`) rather than with every other layer's.
   */
  function layerRowOf(id, dm) {
    try {
      const manager = dm ?? dataManager();
      if (
        typeof manager?.getAll === 'function' &&
        typeof manager.getLayerRow === 'function'
      )
        return manager.getLayerRow(id) ?? undefined;
      return (manager?.getAll?.() || []).find((row) => row.id === id);
    } catch {
      return undefined;
    }
  }

  /** The row `liveLayers(dm).find((row) => row.id === id)` finds. */
  function liveLayer(id, dm) {
    const row = layerRowOf(id, dm);
    return row?.enabled ? row : undefined;
  }

  /** What a layer's items are made of (see layerBreakdown). */
  function breakdown(layerId, options) {
    return layerBreakdown(shell.value?.dataManager?.(), layerId, options);
  }

  /** Loaded records near a point that broadcast a warning. */
  function alertsAt(lat, lon, options) {
    return alertsNear(shell.value?.dataManager?.(), { lat, lon }, options);
  }

  /**
   * A field layer's value at a point (wind, GNSS integrity, imagery, air
   * quality): `{value, detail?, at?}`, `{value: null, readFailed: true}` if
   * the read throws, null where it has none, or undefined for a non-field.
   * @param {string} layerId
   * @param {number} lat
   * @param {number} lon
   */
  function valueAt(layerId, lat, lon) {
    const module = layerModule(layerId);
    if (typeof module?.getValueAt !== 'function') return undefined;
    try {
      return module.getValueAt(lat, lon) ?? null;
    } catch {
      return { value: null, readFailed: true };
    }
  }

  /** Whether a layer was registered local-only: nothing of it is kept in this browser. */
  function isLocalOnly(layerId) {
    try {
      return dataManager()?.isLocalOnly?.(layerId) === true;
    } catch {
      return false;
    }
  }

  /** A layer's module, for a panel that works with that layer directly. */
  function layerModule(layerId) {
    try {
      return dataManager()?.layers?.get?.(layerId)?.module ?? null;
    } catch {
      return null;
    }
  }

  function readLayerItem(layerId, method, id) {
    try {
      return layerModule(layerId)?.[method]?.(id) ?? null;
    } catch {
      return null;
    }
  }

  const cameraFrame = (id) => readLayerItem('cctv', 'frameUrlForCamera', id);
  const cameraDetails = (id) => readLayerItem('cctv', 'cameraDetails', id);
  const satellite = (id) =>
    readLayerItem('satellites', 'describeSatellite', id);

  /** A layer's items within a radius of a point (see layerRecordsNear). */
  function recordsNear(layerId, lat, lon, radiusKm, options) {
    return layerRecordsNear(
      dataManager(),
      layerId,
      { lat, lon },
      radiusKm,
      options,
    );
  }

  // The Inspector reads satellites while an inline camera reads all nearby layers.
  // Each keeps one latest projection per layer, independent of the other reader.
  const nearbyCard = { cache: new Map(), last: null };
  const nearbyFiltered = { cache: new Map(), last: null };
  // countNear's reads, so a count and the satellite card keep their own.
  const nearbyCounted = { cache: new Map(), last: null };
  const nearbyScopes = [nearbyCard, nearbyFiltered, nearbyCounted];
  /**
   * What each layer that is on has within a radius (see nearbyForLayer),
   * remembered per layer as the in-view answer is (readLayers): the centre,
   * the radius and what was asked are the key, with each layer's data
   * revision. A failed radius read has no count and no selectable items.
   * @param {number} lat
   * @param {number} lon
   * @param {{radiusKm?: number, limit?: number, query?: string, excludeKey?: string, excludeLayers?: string[], onlyLayers?: string[], breakdown?: boolean, overheadRange?: boolean, closestFlights?: boolean, beyondLayers?: string[]|null, footprint?: object|null, cache?: boolean}} [options]
   *   `closestFlights` lists Flights' closest three when its radius is empty;
   *   `cache: false` reads without replacing the remembered answer; `scope`
   *   (internal) is the remembered answer to read and replace instead of
   *   the card's or the filtered one.
   * @param {string[]|null} [options.beyondLayers] Layers allowed to return rows outside the radius.
   * @param {object|null} [options.footprint] The view (`corners`, `rect`,
   *   `heightM`) whose ground distance the radius is measured from, instead
   *   of the point.
   */
  function nearbyLayers(lat, lon, options = {}) {
    void managerVersion.value;
    const dm = dataManager();
    if (!dm || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const {
      onlyLayers = null,
      excludeLayers = [],
      beyondLayers = null,
      footprint = null,
      cache = true,
      scope: ownScope = null,
      ...asked
    } = options;
    // A hemisphere or whole-globe stand-in has no ground footprint: measure
    // from the view centre instead, as for a sky-only view.
    const groundDistance =
      footprint?.rect && !inspectorScope(footprint).hemisphere
        ? inspectorGroundDistance(footprint, footprint.rect, false)
        : null;
    // An uncached read (the assistant's export) leaves the card's answer in place.
    const scope =
      cache === false
        ? { cache: new Map(), last: null }
        : ownScope || (onlyLayers ? nearbyFiltered : nearbyCard);
    const rows = liveLayers(dm).filter(
      (row) =>
        (!onlyLayers || onlyLayers.includes(row.id)) &&
        !excludeLayers.includes(row.id),
    );
    const layers = rows.map((row) => row.id).join('|');
    const place = footprint
      ? viewKey(footprint, footprint.corners)
      : `${lat},${lon}`;
    const changed = readLayers(
      scope.cache,
      rows,
      place,
      JSON.stringify([
        asked.radiusKm,
        asked.limit,
        asked.query || '',
        asked.excludeKey || '',
        asked.breakdown === true,
        asked.overheadRange === true,
        asked.closestFlights === true,
        asked.beyond ?? 0,
        beyondLayers,
        getLocale(),
      ]),
      (row, onSnapshotFallback) =>
        nearbyForLayer(
          dm,
          row,
          { lat, lon },
          {
            ...asked,
            beyond:
              beyondLayers && !beyondLayers.includes(row.id) ? 0 : asked.beyond,
            groundDistance: groundDistance
              ? (at) => (at ? groundDistance(at) : Infinity)
              : null,
            closestFallback:
              asked.closestFlights === true && row.id === 'flights',
            shownLayerName,
            throwOnReadError: true,
            onSnapshotFallback,
            // The panels read again when off-thread records arrive; an
            // uncached read (the assistant's export) reads them here.
            deferred: cache !== false,
          },
        ),
      NEARBY_MOVING_MAX_MS,
    );
    if (changed || scope.last?.layers !== layers)
      scope.last = {
        layers,
        lists: rows
          .map(({ id }) => {
            const cached = scope.cache.get(id);
            return cached?.failed
              ? { layerId: id, count: null, items: [], readFailed: true }
              : cached?.value;
          })
          .filter(Boolean),
      };
    return scope.last.lists;
  }

  /**
   * Whether a layer's feed has a count to give, from its stats: `state` is
   * 'unavailable', 'loading', or null when it counts; `tone` its feed state.
   */
  function feedCountState(stats) {
    // A feed refreshing over loaded data still counts what it has.
    const loaded =
      Number(stats?.count) > 0 || Number.isFinite(stats?.lastUpdate);
    const tone = layerFeedState(loaded ? { ...stats, loading: false } : stats);
    if (
      ['unavailable', 'degraded', 'stale'].includes(tone) ||
      stats?.keyRequired ||
      stats?.sourceUnavailable ||
      (tone === 'fallback' &&
        (stats?.stale || stats?.degraded || stats?.error)) ||
      Number(stats?.status) >= 400
    )
      return { tone, state: 'unavailable' };
    if (tone === 'loading' || !loaded) return { tone, state: 'loading' };
    return { tone, state: null };
  }

  /**
   * What each layer that is on has inside an outline now (layerCountsInside),
   * read again as the layers change. For an area's page in Areas. `waiting`
   * lists the layers with items that have no count yet, as countNear reads
   * their feeds: `{layerId, name, state: 'loading'|'unavailable'}`.
   * A layer whose own `getAreaRecordsState()` says its area records are only
   * some of those inside ('loading' while the rest come, 'partial' when they
   * cannot) has a `partial` row, or waits when none of them is inside.
   * `inside` holds each counted layer's records inside, for detailInside.
   */
  function countInside(geometry) {
    void managerVersion.value;
    void layerRevision.value;
    void inspectorPulse.value;
    const dm = dataManager();
    const counted = layerCountsInside(dm, geometry, {
      shownLayerName,
      withRecords: true,
    });
    const partOf = (layerId) => {
      try {
        return layerModule(layerId)?.getAreaRecordsState?.() ?? null;
      } catch {
        return null;
      }
    };
    for (const row of counted.rows) if (partOf(row.layerId)) row.partial = true;
    const listed = new Set(counted.rows.map((row) => row.layerId));
    const waiting = [];
    for (const row of liveLayers(dm)) {
      const module = layerModule(row.id);
      const counts =
        typeof module?.getAreaRecords === 'function' ||
        (typeof module?.getAnalystRecords === 'function' &&
          module.supportsAnalystRecords !== false);
      if (listed.has(row.id) || !counts) continue;
      const part = partOf(row.id);
      const state =
        feedCountState(row.stats).state ??
        (part && (part === 'loading' ? 'loading' : 'unavailable'));
      if (!state) continue;
      const name = row.name || module.name || row.id;
      waiting.push({
        layerId: row.id,
        name: shownLayerName ? shownLayerName(name, row.id) : name,
        state,
      });
    }
    return { ...counted, waiting };
  }

  /**
   * One layer's items inside an outline (layerDetailInside), split as the
   * application's `detail` says and picked by a bar, read again as the layers
   * change. For an opened row of What's inside now; `found` is that layer's
   * `inside` from countInside, so the outline is not tested twice.
   */
  function detailInside(layerId, geometry, pick, detail = null, found = null) {
    void managerVersion.value;
    void layerRevision.value;
    void inspectorPulse.value;
    return layerDetailInside(
      dataManager(),
      layerId,
      geometry,
      pick,
      detail,
      found,
    );
  }

  /**
   * Opens an item listed inside an area. A layer with its own
   * `openAreaRecord(record, pin)` opens it as its own list does (News: the
   * report selected on the map, its card as a click gives); any other opens
   * as a Nearby row does. `pin` is which of the record's `positions` is
   * inside. Returns whether a card opened.
   */
  function openInside(identity, record, pin = 0) {
    const own = layerModule(identity?.layerId)?.openAreaRecord;
    if (typeof own === 'function') {
      try {
        return own(record, pin) !== false;
      } catch {
        return false;
      }
    }
    return Boolean(open(identity));
  }

  /**
   * Count a layer's loaded items within Context's Nearby radius of the
   * selected card, as Context's Nearby reads them. Returns {state:
   * 'unavailable'|'loading'|'not-loaded'}, or {state: 'count', value,
   * radius, label} ({…, items} for a strict FIRMS count). Never selects or
   * moves the camera.
   */
  function countNear(layerId, { minFrpExclusive } = {}) {
    void managerVersion.value;
    void layerRevision.value;
    void inspectorPulse.value;
    const row = layerRowOf(layerId);
    const module = layerModule(layerId);
    const unavailable = { state: 'unavailable' };
    const loading = { state: 'loading' };
    if (
      !row?.enabled ||
      typeof module?.getAnalystRecords !== 'function' ||
      module.supportsAnalystRecords === false
    )
      return unavailable;
    const stats = row.stats;
    const { tone, state: feed } = feedCountState(stats);
    if (feed === 'unavailable') return unavailable;
    if (feed === 'loading') return loading;
    // A partial feed's count is no count of the radius.
    if (stats?.partial === true) return unavailable;

    const subject = card.value;
    if (!subject || locationWithheld.value) return unavailable;
    const center = {
      lat: subject.lat ?? subject.latitude,
      lon: subject.lon ?? subject.longitude,
      altitudeM: overheadAnchorAltitudeM(subject),
    };
    if (!Number.isFinite(center.lat) || !Number.isFinite(center.lon))
      return unavailable;
    const radius = contextRadiusKm.value;
    const coverage = nearbyCountCoverage(layerId, stats, center, radius, tone);
    if (coverage) return { state: coverage };

    const excludeKey = subject.key || '';
    if (minFrpExclusive !== undefined) {
      const filter = module.getParams?.();
      if (filter?.confidence !== 'high' || filter?.minFrp !== minFrpExclusive)
        return unavailable;
      try {
        const group = nearbyForLayer(dataManager(), row, center, {
          radiusKm: radius,
          limit: LIST_PAGE_SIZE,
          minFrpExclusive,
          excludeKey,
          throwOnReadError: true,
        });
        if (!Number.isFinite(group?.count)) return unavailable;
        return {
          state: 'count',
          value: group.count,
          radius,
          items: group.items,
        };
      } catch {
        return unavailable;
      }
    }
    const group =
      view.value?.center &&
      selectedScopeOwner.value?.() &&
      readsLocalScope(layerId)
        ? inspectorGroup(layerId, radius, {
            row,
            anchor: center,
            excludeKey,
            limit: LIST_ROWS,
            beyond: LIST_BEYOND_ROWS,
            overheadRadius: overheadRangeKm.value,
            cache: false,
          })
        : nearbyLayers(center.lat, center.lon, {
            onlyLayers: [layerId],
            radiusKm: radius,
            excludeKey,
            limit: LIST_ROWS,
            beyond: LIST_BEYOND_ROWS,
            closestFlights: true,
            scope: nearbyCounted,
          })[0];
    if (group?.loading) return loading;
    if (!group || group.readFailed || !Number.isFinite(group.count))
      return unavailable;
    const { count } = composeNearbyRows(module, group, {
      center,
      radiusKm: radius,
      pageSize: LIST_PAGE_SIZE,
      remembers: true,
      excludeKey,
    });
    return {
      state: 'count',
      value: count + (group.overhead?.nearbyCount ?? 0),
      radius,
      label: subject.title || subject.name || '',
    };
  }

  function nearbySelected() {
    return nearbyEntities(dataManager(), card.value);
  }

  /** Whether a card's layer is known to the layer manager and switched off. */
  function layerOff(layerId) {
    // Read in views: depend on the layers changing, not only on the pick.
    void managerVersion.value;
    void layerRevision.value;
    const dm = dataManager();
    const id = layerId;
    if (!dm?.isEnabled || !dm.layers?.has?.(id)) return false;
    return dm.isEnabled(id) === false;
  }

  let openedWhileOff = false;

  function refresh({ forAction = false } = {}) {
    const current = card.value;
    if (!current) return;
    // Ordinary selections end when their layer is switched off. A pin or
    // an explicitly reopened saved location keeps its last reading.
    if (layerOff(current.layerId)) {
      if (!openedWhileOff && !fromPin.value) return clear();
      if (following.value === current.key) {
        shell.value?.letGo?.(current);
        following.value = null;
        asked = null;
      }
      tick.value++;
      return;
    }
    openedWhileOff = false;
    // Places and selected coverage points keep their selected coordinates.
    // A drawn street line is not a photo-history entry to poll for loss.
    if (current.layerId === PLACE_LAYER || isCoverageLineCard(current)) {
      tick.value++;
      return;
    }
    // Stop polling a closed panel. Omnibar actions still need its current position.
    if (!forAction && shell.value?.isOpen && !shell.value.isOpen()) return;
    const next = describeEntity(dataManager(), current.identity);
    // Keep showing the last reading when the item drops out of its feed.
    if (!next || next.key !== current.key || next.basis !== 'record') {
      lost.value = current.basis === 'record';
      away.value = lost.value || !shown(current);
      tick.value++;
      return;
    }
    const wasLost = lost.value;
    card.value = markRaw(next);
    lost.value = false;
    lastSeen.value = null;
    // The camera follows it where it is drawn, which can be ahead of its last
    // reading; one being followed is always in view.
    away.value = !isFollowing() && !shown(next);
    tick.value++;
    if (wasLost) backInFeed(next);
  }

  /** Whether the camera shows the item; true when the shell cannot tell. */
  function shown(current) {
    const test = shell.value?.onScreen;
    return typeof test === 'function' ? test(current) !== false : true;
  }

  /**
   * The item is back in its feed: its layer selects it again, as the click
   * that picked it did, and an aircraft just found is followed.
   */
  function backInFeed(current) {
    const follows = followWhenBack;
    // A lookup still running is no longer needed: the feed has it.
    stopLocating();
    reference =
      layerOf(current.layerId)?.referenceOf?.(current.identity?.id) ??
      reference;
    shell.value?.reselect?.(current, { follow: follows });
  }

  const layerOf = (layerId) =>
    shell.value?.dataManager?.()?.layers?.get?.(layerId)?.module ?? null;

  /**
   * Take the camera back to the item. One the camera can see or one still in
   * its feed is flown to (an aircraft followed); one out of its feed is
   * looked up at the layer's time (the world clock's while it follows the
   * clock) on its own track, shown there and flown to, and its layer picks
   * it up again once its feed has it.
   * @returns {Promise<void>}
   */
  async function locate() {
    const current = card.value;
    if (!current) return;
    if (!lost.value) {
      if (canFollow()) follow();
      else flyTo();
      return;
    }
    const layer = layerOf(current.layerId);
    if (typeof layer?.locate !== 'function') {
      flyTo();
      return;
    }
    // A Find it request supersedes a place pick still resolving.
    generation.value++;
    locating?.abort();
    const controller = new AbortController();
    locating = controller;
    finding.value = 'finding';
    let result;
    try {
      result = await layer.locate(current.identity?.id, {
        reference,
        signal: controller.signal,
      });
    } catch {
      result = { status: 'none' };
    }
    if (locating !== controller) return;
    locating = null;
    const now = card.value;
    if (!now || now.key !== current.key) return;
    if (result?.status !== 'found') {
      finding.value = 'none';
      return;
    }
    finding.value = 'idle';
    located.value = markRaw({ ...result });
    card.value = markRaw({
      ...now,
      lat: result.lat,
      lon: result.lon,
      altitudeM: Number.isFinite(result.altitudeM)
        ? result.altitudeM
        : now.altitudeM,
    });
    followWhenBack = canFollow();
    // A person's Locate, as Fly to: older pending navigation is retired.
    shell.value?.flyTo?.(card.value, { explicit: true });
  }

  function stopLocating() {
    locating?.abort();
    locating = null;
    finding.value = 'idle';
    located.value = null;
    followWhenBack = false;
  }

  function cancelMapPick(left) {
    if (!left || !MAP_SELECTS.has(left.layerId)) return;
    try {
      layerOf(left.layerId)?.cancelPendingSelect?.(left.identity?.id);
    } catch {
      // A layer going away has nothing pending.
    }
  }

  /**
   * Show an item on the card.
   * @param {object} identity `{layerId, id, label, lat, lon, record?}`
   * @param {object} [options]
   * @param {boolean} [options.fly] Also fly the camera to it.
   * @returns {boolean} Whether a card could be made.
   */
  /**
   * Counts card selections and clears, so a selection that was asked for
   * before a newer one can tell it came too late.
   */
  const AUTO_FOLLOW = new Set(['flights', 'military', 'satellites']);
  const generation = ref(0);
  let missionBackGeneration = null;
  const selectionGeneration = () => generation.value;
  // Mission picks are counted apart, so the card generation keeps its
  // meaning for Back and set-aside views; an assistant action asked before
  // a mission was opened still comes too late.
  const spaceMissions = useSpaceMissionsStore();
  let missionPicks = 0;
  watch(
    () => shownMission()?.id ?? null,
    (id) => {
      missionPicks += 1;
      if (id === null) return;
      // An opened mission takes precedence over a photo or place still loading.
      claimDeferredPick();
      if (locating) stopLocating();
      cancelMapPick(card.value);
    },
    { flush: 'sync' },
  );
  const actionGeneration = () => generation.value + missionPicks;
  /** Advances on a camera command or a manual globe gesture. */
  const cameraRevision = () => shell.value?.cameraRevision?.() ?? 0;

  // Starting a lookup takes priority without replacing the displayed card.
  let deferredPick = 0;
  function claimDeferredPick() {
    const mine = ++deferredPick;
    return () => mine === deferredPick;
  }

  /**
   * The key of the item the camera follows, if any. The shell sets it from
   * the camera's own follow, so it is never claimed before the camera does.
   */
  const following = ref(null);
  let asked = null;

  /**
   * Picking an item never follows it, whatever it is: the card's Follow
   * does (src/data/clickSelect.js).
   * @param {object} identity
   * @param {{fly?: boolean, follow?: boolean, explicit?: boolean, reveal?: boolean, fromPin?: boolean}} [options]
   *   `follow: false` keeps the camera where it is even for an aircraft.
   *   `explicit`: a person's click, so the flight retires older navigation
   *   (a late search cannot take the camera back), as Fly to does.
   *   `reveal: false` leaves Context as it is (open or collapsed).
   *   `fromPin`: opened from the Pinned tab, so the card stays even while
   *   its layer is off.
   */
  function select(
    identity,
    {
      fly = false,
      follow: autoFollow = false,
      explicit = false,
      reveal = true,
      openPanel = true,
      fromPin: pinned = false,
      keepHistory = false,
      keepMissionView = false,
      keepFollow = false,
      requireLive = false,
    } = {},
  ) {
    if (requireLive && identity?.layerId === 'local-firms') {
      const fireLayer = layerOf('local-firms');
      if (
        !fireLayer ||
        typeof fireLayer.getContextRecord !== 'function' ||
        !fireLayer.getContextRecord(String(identity.id ?? ''))
      ) {
        return false;
      }
    }
    // A city row flies in (as its dot does) instead of opening a card;
    // there, the layer's own list takes over.
    const cityLayer = layerOf(identity?.layerId);
    if (cityLayer?.flyToCity && cityLayer.isCity?.(identity.id))
      return Boolean(cityLayer.flyToCity(identity.id));
    // A mission row opens the mission's own card, as its marker does.
    if (identity?.layerId === 'rocket-launches') {
      const missions = spaceMissions;
      // A mission opened from a card's Nearby keeps that card's follow,
      // which Back resumes.
      const options = keepMissionView
        ? { keepView: true }
        : keepFollow
          ? { keepFollow: true }
          : undefined;
      if (missions.selectMissionById(identity.id, options)) {
        // A pending marker pick from the covered card would close the
        // mission; it completes later, so cancelling after the select holds.
        cancelMapPick(card.value);
        return true;
      }
    }
    const previous = card.value;
    if (!read(identity, { throwOnReadError: requireLive })) return false;
    if (previous?.key !== card.value?.key) cancelMapPick(previous);
    // A cue left for an earlier card does not play on this one.
    cuePlayed = controlsCue.value;
    openedWhileOff = layerOff(identity.layerId);
    dismissedKey = null;
    generation.value++;
    revealedKey =
      layerOf(identity.layerId)?.revealedFireKey?.() === String(identity.id)
        ? card.value.key
        : null;
    // A fresh pick starts a new history; a card opened from a card keeps it.
    if (!keepHistory) history.value = [];
    lastSeen.value = null;
    fromPin.value = Boolean(pinned);
    stopLocating();
    away.value = false;
    reference =
      layerOf(identity.layerId)?.referenceOf?.(card.value?.identity?.id) ??
      null;
    clearInterval(timer);
    timer = setInterval(refresh, REFRESH_MS);
    replaceContextRecordRelease(
      layerOf(identity.layerId)?.retainContextRecord?.(card.value.identity.id),
    );
    if (openPanel) shell.value?.openPanel?.({ reveal });
    // A station, camera or zone picked in Context shows on the map as a click on it would:
    // highlighted, with its card.
    // A map click selected it already (its layer's own handler); a second
    // select there would read as a click on the selected item, letting go.
    if (MAP_SELECTS.has(identity.layerId) && (fly || explicit))
      try {
        layerOf(identity.layerId)?.selectById?.(identity.id);
      } catch {
        // A layer going away meanwhile has nothing to select.
      }
    if (identity.layerId === STREET_LEVEL_LAYER && (fly || explicit)) {
      const street = layerOf(STREET_LEVEL_LAYER);
      if (street?.settledPhotoId?.() === identity.id)
        void street.openPhoto(identity.id);
    }
    const current = card.value;
    // With its layer off (a pin), nothing moves to follow: fly to where the
    // item was last seen instead.
    const picked = fly && shell.value?.pick?.(current);
    const followNow =
      !picked &&
      autoFollow &&
      AUTO_FOLLOW.has(current?.layerId) &&
      !layerOff(current.layerId) &&
      shell.value?.canFollow?.(current, { auto: true });
    if (followNow) {
      // Tracking can announce the craft again; following what is already
      // followed would loop, so it only starts once per item.
      if (following.value !== current.key && asked !== current.key) {
        asked = current.key;
        shell.value?.follow?.(current);
      }
    } else {
      asked = null;
      // Flying to something that is not followed (an airport opened from a
      // flight's card, say) lets go of what the camera followed first;
      // kept, the follow would pull the camera back on to the old craft, or
      // the one nearest where the flight lands.
      if (fly && following.value && following.value !== current?.key) {
        shell.value?.letGo?.(previous);
        following.value = null;
      }
      if (fly && !picked)
        shell.value?.flyTo?.(current, { explicit, fromSelection: true });
    }
    requestLookups(current?.identity);
    return true;
  }

  /**
   * Move a card on to the next item of the same layer (a street-level
   * photo's next image) without counting a new pick: the selection
   * generation, the refresh timer and Context stay as they are.
   * @param {object} identity
   * @returns {boolean} Whether the card moved.
   */
  function advance(identity) {
    const previous = card.value;
    if (!previous || previous.layerId !== identity?.layerId) return false;
    if (!read(identity)) return false;
    requestLookups(identity);
    const entry = backTo.value;
    if (entry?.key === previous.key && card.value?.key !== previous.key)
      history.value = [
        ...history.value.slice(0, -1),
        markRaw({ ...entry, key: card.value.key }),
      ];
    away.value = false;
    reference =
      layerOf(identity.layerId)?.referenceOf?.(card.value?.identity?.id) ??
      null;
    return true;
  }

  /**
   * Open an item from a list (nearby, pinned): its card, followed where it
   * can be, flown to otherwise. A camera is also made the active one, so its
   * feed shows on the card.
   * @param {object} identity
   * @param {{fromPin?: boolean, follow?: boolean}} [options] `fromPin`:
   *   opened from the Pinned tab, so the card stays even while its layer is
   *   off. `follow: false` keeps the camera where it is even for an aircraft.
   */
  function open(
    identity,
    {
      fromPin: pinned = false,
      follow = true,
      fromCard = false,
      fromNear = false,
      viaKey = null,
    } = {},
  ) {
    const left = fromCard ? leaving({ fromNear, viaKey }) : null;
    const before = card.value;
    const opened = openCard(identity, {
      fromPin: pinned,
      follow,
      keepHistory: fromCard,
      keepFollow: fromCard,
    });
    if (opened && left) {
      const missionKey =
        identity?.layerId === 'rocket-launches' && card.value === before
          ? missionCardKey(identity.id)
          : null;
      // A mission over the current card can reveal it directly, keeping the
      // selection and the Nearby row that opened the mission.
      if (!missionKey || left.mission) remember(left, missionKey);
      else if (left.view)
        coveredView = markRaw({
          key: left.fromKey,
          generation: generation.value,
          view: left.view,
        });
    }
    return opened;
  }

  // How the card under a mission opened from its Nearby was left: More
  // details and scroll come back when the mission closes.
  let coveredView = null;
  // The card that opened with its item drawn past its layer's filter
  // ("Outside the filter"), by key: Back draws it so again.
  let revealedKey = null;
  /** The item a card drew past its layer's filter when it opened, else null. */
  const revealedOf = (from) =>
    from && revealedKey === from.key ? from.identity.id : null;
  /** The mission over the card closed: show that card as it was left. */
  function missionClosed() {
    const covered = coveredView;
    coveredView = null;
    if (
      covered &&
      covered.generation === generation.value &&
      card.value?.key === covered.key
    )
      restoreView.value = markRaw({ key: covered.key, ...covered.view });
  }
  // Dismissing a mission drops the Back entries that led from it; closing
  // it shows the card under it as it was left. After the open settles: the
  // open that changed the mission records its Back entry first.
  watch(
    () => shownMission()?.id ?? null,
    (id, previous) => {
      if (previous !== null && id !== previous) dropMissionHistory();
      if (previous !== null && id === null) missionClosed();
    },
  );

  /** The mission Space Missions shows, or null. */
  function shownMission() {
    return spaceMissions.enabled ? spaceMissions.mission : null;
  }

  function shownKey() {
    const mission = shownMission();
    return mission ? missionCardKey(mission.id) : card.value?.key;
  }

  /** The card shown now, as Back will need it once another opens from it. */
  function leaving({ fromNear = false, viaKey = null } = {}) {
    const from = card.value;
    const mission = shownMission();
    if (!from && !mission) return null;
    let view = null;
    try {
      view = saveView?.() ?? null;
    } catch {
      view = null;
    }
    // A mission may cover another card. Back returns to the visible mission.
    if (mission)
      return {
        identity: {
          layerId: 'rocket-launches',
          id: String(mission.id),
          label: mission.title || '',
          lat: mission.lat,
          lon: mission.lon,
        },
        title: mission.title || '',
        titleWords: null,
        fromKey: missionCardKey(mission.id),
        fromNear,
        viaKey,
        fromPin: false,
        following: false,
        view,
        mission: true,
        under: from
          ? markRaw({
              identity: from.identity,
              key: from.key,
              fromPin: fromPin.value,
              following: following.value === from.key,
              card: from,
              view: coveredView?.key === from.key ? coveredView.view : null,
              revealedFire: revealedOf(from),
              leftAtMs: Date.now(),
            })
          : null,
        card: null,
        leftAtMs: Date.now(),
      };
    return {
      identity: from.identity,
      title: from.title || '',
      titleWords: from.titleWords || null,
      fromKey: from.key,
      fromNear,
      viaKey,
      fromPin: fromPin.value,
      following: following.value === from.key,
      view,
      card: from,
      // A fire drawn past the FIRMS filter (opened from "Outside the
      // filter") is drawn again when Back returns to it.
      revealedFire: revealedOf(from),
      leftAtMs: Date.now(),
    };
  }

  /** Keep the card left for Back, unless the same card was opened again. */
  function remember(left, missionKey = null) {
    const key = missionKey ?? card.value?.key;
    if (!key || key === left.fromKey) return;
    history.value = [...history.value, markRaw({ ...left, key })].slice(
      -HISTORY_MAX,
    );
  }

  function openCard(
    identity,
    {
      fromPin: pinned = false,
      follow = true,
      keepHistory = false,
      keepMissionView = false,
      keepFollow = false,
      requireLive = false,
    } = {},
  ) {
    if (requireLive && identity?.layerId === 'local-firms') {
      const fireLayer = layerOf('local-firms');
      if (
        !fireLayer ||
        typeof fireLayer.getContextRecord !== 'function' ||
        !fireLayer.getContextRecord(String(identity.id ?? ''))
      ) {
        return false;
      }
    }
    if (
      identity?.layerId === STREET_LEVEL_LAYER &&
      !layerOf(STREET_LEVEL_LAYER)?.isCity?.(identity.id)
    ) {
      const replacement = shell.value?.replaceDockedPhoto?.(identity, {
        fromPin: pinned,
      });
      // A dock can handle the request or decline it. Only an inapplicable
      // dock leaves the pick to the ordinary card route.
      if (replacement !== undefined) return replacement;
    }
    if (identity?.layerId === 'cctv' && identity.id) {
      // The card first, so the layer's notice of the pick finds it already
      // showing. The bridge then only brings Context forward. A
      // camera whose layer is off is not made active: that would wake the
      // layer's projection while it is off.
      const previous = card.value;
      if (!select(identity, { fromPin: pinned, keepHistory })) return false;
      const live = !layerOff('cctv');
      if (live && previous?.key && following.value === previous.key) {
        shell.value?.letGo?.(previous);
        following.value = null;
      }
      if (live)
        try {
          dataManager()
            ?.layers?.get?.('cctv')
            ?.module?.selectCamera?.(identity.id);
        } catch {
          // The card still opens; the feed shows once the camera is picked.
        }
      // An off-layer pin keeps its saved framing and never wakes the camera.
      if (live || pinned) shell.value?.flyTo?.(card.value, { explicit: true });
      return true;
    }
    return select(identity, {
      fly: true,
      follow,
      explicit: true,
      fromPin: pinned,
      keepHistory,
      keepMissionView,
      keepFollow,
    });
  }

  /**
   * Open an airport's card (the bundled pack's airport), as a search for its
   * code does, flying there. The card it was opened from is kept for Back.
   * @param {object} airport
   * @returns {boolean} Whether the card opened.
   */
  function openAirport(airport, { fromNear = false, viaKey = null } = {}) {
    if (!airport) return false;
    const identity = placeIdentity({ airport });
    if (!open(identity, { fromCard: true, fromNear, viaKey })) return false;
    // Its data is OurAirports': credited wherever its card opens from.
    shell.value?.creditAirports?.();
    return true;
  }

  // A moving item gone from its feed keeps its last reading. A disabled
  // layer gives no evidence that the item left the feed.
  function goneFromFeed(entry) {
    const card = entry.card;
    if (
      card?.basis !== 'record' ||
      !(card.moving || AUTO_FOLLOW.has(card.layerId)) ||
      layerOff(card.layerId)
    )
      return false;
    return describe(entry.identity)?.basis !== 'record';
  }

  /** Drop Back entries for missions that have been dismissed or replaced. */
  function dropMissionHistory() {
    const shown = shownKey();
    let rest = history.value;
    while (
      rest.at(-1)?.key?.startsWith('rocket-launches:') &&
      rest.at(-1).key !== shown
    ) {
      rest = rest.slice(0, -1);
    }
    if (rest !== history.value) history.value = rest;
  }

  function clearKeepingHistory() {
    const rest = history.value;
    clear();
    history.value = rest;
  }

  /** A pinned view opens over Inspect: the card goes; a mission it sets aside keeps its Back. */
  function clearForView() {
    if (shownMission()) clearKeepingHistory();
    else clear();
  }

  /**
   * Escape on the shown mission: Back to the mission it was opened from;
   * when there is none, or it cannot open now, the mission closes.
   */
  function escapeMission() {
    const missions = spaceMissions;
    const id = missions.mission?.id;
    if (id != null && backTo.value?.key === missionCardKey(id) && back())
      return;
    missions.layer?.deselectMission?.();
  }

  /**
   * Step back to the card the shown one was opened from, as it was left:
   * followed if it was, More details and scroll as they were. A moving item
   * no longer in its feed shows where it was last seen.
   * @returns {boolean} Whether a card was shown.
   */
  function back() {
    const to = history.value.at(-1);
    if (!to) return false;
    if (card.value?.key !== to.key && shownKey() !== to.key) {
      history.value = [];
      return false;
    }
    history.value = history.value.slice(0, -1);
    // A mission that cannot open now (Space Missions off, gone from the
    // roster) is no step back: the card shown stays.
    if (
      to.mission &&
      !(spaceMissions.enabled && spaceMissions.canSelectMission(to.identity.id))
    )
      return false;
    let resumeUnder = false;
    if (to.mission) {
      if (!to.under && card.value) {
        clearKeepingHistory();
      } else if (to.under && card.value?.key !== to.under.key) {
        const under = to.under;
        // A fire drawn past its filter is drawn again before its card reads it.
        const drawn =
          !under.revealedFire ||
          layerOf(under.identity.layerId)?.revealFire?.(under.revealedFire) ===
            true;
        const gone = !drawn || goneFromFeed(under);
        const restored = gone
          ? showLastKnown(under)
          : select(under.identity, {
              keepHistory: true,
              fromPin: under.fromPin,
            }) || showLastKnown(under);
        if (restored) missionBackGeneration = generation.value;
        // Closing the mission again shows that card as it was left.
        if (restored && under.view)
          coveredView = markRaw({
            key: under.key,
            generation: generation.value,
            view: under.view,
          });
        if (!restored && card.value) {
          clearKeepingHistory();
        }
        resumeUnder =
          restored && !gone && under.following && card.value?.key === under.key;
      }
    }
    // A fire drawn past the FIRMS filter is drawn again before its card reads
    // it; gone from the feed, its last reading shows.
    const fireBack =
      !to.revealedFire ||
      layerOf(to.identity.layerId)?.revealFire?.(to.revealedFire) === true;
    const gone = !fireBack || goneFromFeed(to);
    const shownAgain = gone
      ? showLastKnown(to)
      : openCard(to.identity, {
          fromPin: to.fromPin,
          follow: to.following,
          keepHistory: true,
          keepMissionView: resumeUnder,
        });
    if (!shownAgain) return showLastKnown(to);
    // Back resumes the follow the covered card had.
    if (
      resumeUnder &&
      !layerOff(card.value.layerId) &&
      canFollow() &&
      !isFollowing()
    )
      follow();
    // The layer's own pick flies to it without following; Back follows it
    // again when it was left followed, as a pick does only with its layer on.
    if (
      !gone &&
      to.following &&
      !layerOff(card.value.layerId) &&
      canFollow() &&
      !isFollowing()
    )
      follow();
    restoreView.value = to.view
      ? markRaw({ key: to.fromKey, ...to.view })
      : null;
    return true;
  }

  /** Show a card left earlier as it was last read, its item out of the feed. */
  function showLastKnown(to) {
    if (!to.card) return false;
    const previous = card.value;
    if (previous?.key !== to.card.key) cancelMapPick(previous);
    generation.value++;
    stopLocating();
    dismissedKey = null;
    // The card left keeps no hold on the feed's record it no longer shows.
    replaceContextRecordRelease();
    card.value = markRaw({ ...to.card });
    fromPin.value = Boolean(to.fromPin);
    lost.value = true;
    away.value = true;
    // Its reading was already this old when its card was left.
    const age = Number.isFinite(to.card.observedAgeMs)
      ? to.card.observedAgeMs
      : 0;
    lastSeen.value = markRaw({ key: to.card.key, atMs: to.leftAtMs - age });
    followWhenBack = Boolean(to.following);
    reference = null;
    tick.value++;
    clearInterval(timer);
    timer = setInterval(refresh, REFRESH_MS);
    shell.value?.openPanel?.({ reveal: true });
    if (following.value) {
      shell.value?.letGo?.(previous);
      following.value = null;
    }
    shell.value?.flyTo?.(card.value, { explicit: true, fromSelection: true });
    return true;
  }

  /** The key of the card last closed with its × button, until a pick. */
  let dismissedKey = null;
  /** Whether `key` was the card last closed with its × button. */
  const wasDismissed = (key) => Boolean(key) && key === dismissedKey;

  /**
   * @param {{dismiss?: boolean}} [options] `dismiss`: the card's × button
   *   was activated.
   */
  function clear({ dismiss = false } = {}) {
    cancelMapPick(card.value);
    dismissedKey = dismiss ? (card.value?.key ?? null) : null;
    replaceContextRecordRelease();
    generation.value++;
    history.value = [];
    lastSeen.value = null;
    fromPin.value = false;
    if (card.value) shell.value?.letGo?.(card.value);
    following.value = null;
    // A closed card plays no cue left for it.
    cuePlayed = controlsCue.value;
    asked = null;
    clearInterval(timer);
    timer = null;
    card.value = null;
    lost.value = false;
    away.value = false;
    reference = null;
    stopLocating();
  }

  function currentActionCard() {
    // A mount edit can land between the card's regular refreshes.
    if (card.value?.layerId === 'cctv') refresh({ forAction: true });
    return card.value;
  }
  function flyTo() {
    const current = card.value;
    const target =
      current?.layerId === 'cctv' && layerOff(current.layerId)
        ? current
        : currentActionCard();
    if (!target || !shell.value?.flyTo) return;
    noteViewCommand();
    return shell.value.flyTo(target, { explicit: true });
  }
  /** Fly back to a pinned view: the camera as it was (see setView's pose). */
  function flyToPose(pose) {
    if (!shell.value?.flyToPose) return;
    noteViewCommand();
    return shell.value.flyToPose(pose);
  }
  /** `owned`: whether an open Context view keeps the ring on the item. */
  const setRadiusRing = (centre, radiusKm, options) =>
    shell.value?.setRadiusRing?.(centre, radiusKm, options);
  /** Whether an imaging sensor has a drawable ground swath at this altitude. */
  const hasDrawableSwath = (sensor, altitudeM) =>
    shell.value?.hasDrawableSwath
      ? shell.value.hasDrawableSwath(sensor, altitudeM)
      : true;
  /** Hide the range ring while a body mode covers the Context rail. */
  const coverRadiusRing = (covered) => shell.value?.coverRadiusRing?.(covered);
  const follow = () => {
    if (!card.value) return;
    shell.value?.follow?.(card.value);
  };
  const isFollowing = () =>
    Boolean(card.value && following.value === card.value.key);
  function toggleFollow() {
    if (isFollowing()) shell.value?.unfollow?.(card.value);
    else follow();
  }
  /**
   * Bumped to cue the card's controls: a click on the tracked box over the
   * map asks for them. The card scrolls them into view and highlights them
   * once; a card that mounts after the cue (Context was closed) plays it then.
   */
  const controlsCue = ref(0);
  let cuePlayed = 0;
  const cueControls = () => controlsCue.value++;
  /** Whether a cue is still to play; taking it marks it played. */
  function takeControlsCue() {
    if (cuePlayed === controlsCue.value) return false;
    cuePlayed = controlsCue.value;
    return true;
  }
  const ask = (title) =>
    currentActionCard() &&
    shell.value?.ask?.(card.value, title || card.value.title);
  /** The regional brief (weather, local news) for a spot, from the shell. */
  const readBrief = (lat, lon, options) =>
    shell.value?.regionalBrief
      ? shell.value.regionalBrief(lat, lon, options)
      : Promise.resolve(null);
  /**
   * A spot's weather alone, `{weather}`, without the brief's place lookup
   * and news search; the brief stands in where the shell has no weather.
   */
  const readWeather = (lat, lon, options) =>
    shell.value?.spotWeather
      ? shell.value.spotWeather(lat, lon, options)
      : readBrief(lat, lon, options);
  const canFollow = () => Boolean(shell.value?.canFollow?.(card.value));
  /**
   * Recent Imagery over the card's site (src/ui/imageryHere.js): a run on
   * the selected site's Setup where the workflow is installed.
   */
  const imageryHere = async () =>
    openImagerySetup(useRunsStore(), 'selected') ??
    showImageryHere(card.value, dataManager());
  /** The renderer's card previews (`CardPreviews`), or null without them. */
  const previews = () => shell.value?.previews?.() ?? null;
  /**
   * The model an item brings of its own, by its key (`modelSubject.model`),
   * as its layer draws it (`getContactModelSpec`); null for none, or a key
   * its layer does not know.
   */
  const contactModel = (layerId, key) => {
    if (!layerId || !key) return null;
    try {
      return (
        dataManager()
          ?.layers?.get?.(layerId)
          ?.module?.getContactModelSpec?.(key) ?? null
      );
    } catch {
      return null;
    }
  };
  /** Loaded items whose name or id matches typed text, for the omnibar. */
  const search = (query, options) =>
    shell.value
      ? searchEntities(dataManager(), query, {
          near: shell.value.here?.() || null,
          ...options,
        })
      : [];

  // Ground speeds of the flights near an airport card, kept from read to read
  // (see `groundSpeedTrend`): the card notes them, the assistant export reads
  // which are slowing.
  const airportSpeeds = markRaw(groundSpeedTrend());

  return {
    card,
    airportSpeeds,
    inlineWeather,
    lost,
    locationWithheld,
    privatePositionWithheld,
    tick,
    away,
    finding,
    located,
    locate,
    cancelPendingLocate() {
      if (locating) stopLocating();
    },
    connect,
    syncDataManager,
    select,
    reread,
    advance,
    wasDismissed,
    selectionGeneration,
    actionGeneration,
    cameraRevision,
    claimDeferredPick,
    open,
    openAirport,
    backTo,
    missionKeptOver: () => missionBackGeneration === generation.value,
    back,
    escapeMission,
    lastSeen,
    restoreView,
    /** The card's view registers how to read how it was left. */
    setViewSaver(save) {
      saveView = typeof save === 'function' ? save : null;
    },
    dropViewSaver(save) {
      if (saveView === save) saveView = null;
    },
    clear,
    clearForView,
    refresh,
    flyTo,
    setRadiusRing,
    hasDrawableSwath,
    shownKey,
    selectionCover: () => shell.value?.selectionCover?.() ?? null,
    coverRadiusRing,
    follow,
    toggleFollow,
    controlsCue,
    cueControls,
    takeControlsCue,
    ask,
    imageryHere,
    readBrief,
    readWeather,
    previews,
    contactModel,
    canFollow,
    isFollowing,
    following,
    search,
    nearbyLayers,
    recordsNear,
    satellite,
    cameraFrame,
    cameraDetails,
    layerModule,
    isLocalOnly,
    setLayerParams,
    nearbySelected,
    countNear,
    countInside,
    detailInside,
    openInside,
    alertsAt,
    liveLayers,
    liveLayer,
    allLayers,
    managerVersion,
    layerRevision,
    baseCatalogRevision,
    lastDirectOn,
    valueAt,
    breakdown,
    view,
    viewMoving,
    scopeTier,
    inspectorGroup,
    inspectorGroups,
    /** Whether a layer's feed loads only the view's window (so it can list only what is in it). */
    isViewLoaded: (id) => viewLoaded.has(id),
    viewCommandRevision,
    noteViewCommand,
    setView,
    inspector,
    inspectorRows,
    inspectorPulse,
    viewWeather,
    viewImagery,
    inspectorLists,
    setInspectorList,
    settledView,
    settledTier,
    panelSurface,
    leadLayer,
    setViewContextShown,
    readViewContextShown,
    setSelectedScopeOwner,
    pulseInspector,
    refreshLayer,
    publishInspectorRows,
    publishViewWeather,
    refreshViewWeather: () => shell.value?.refreshViewWeather?.(),
    publishViewImagery,
    openViewImagery,
    flyToPose,
    matchesIn,
    sourceOf,
    describe,
    layerOff,
    fromPin,
    canCockpit,
    cockpit,
    inView,
    askAboutView,
  };
});

/**
 * Opens what a voice or chat action selected in the Context panel, as a click
 * on it does (`src/ui/entityContextBridge.js` selects the same way): its card
 * opens, and the panel with it. The app hands it to voice, which reads
 * `generation()` when a selection is asked and passes it back as `since`.
 * The action has already selected or followed the item in its own layer;
 * opening the card does not move the camera. A card picked or cleared since
 * the action was asked stays, and nothing opens in Cockpit, where Context is
 * hidden.
 * @param {import('pinia').Pinia} pinia
 * @returns {{generation: () => number, show: (identity: {layerId: string, id: string|number, label?: string, lat?: number, lon?: number}, options?: {since?: number|null, cockpitActive?: boolean}) => boolean}}
 */
export function createContextCardOpener(pinia) {
  const store = () => useEntityCardStore(pinia);
  return {
    generation: () => store().actionGeneration(),
    show(identity, { since = null, cockpitActive = false } = {}) {
      if (!identity?.layerId || identity.id == null || identity.id === '')
        return false;
      if (cockpitActive) return false;
      if (since !== null && store().actionGeneration() !== since) return false;
      return store().select({ ...identity, id: String(identity.id) });
    },
  };
}
