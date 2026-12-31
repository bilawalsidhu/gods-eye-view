import { missionIsUpcoming, missionsByTime } from '../data/missionsByTime.js';
import { parseCandidateKey, PRODUCTS } from '../layers/recentImagery/model.js';
import { parseNearPointId } from '../layers/streetLevel/photos.js';
import { parseCoordinateQuery } from '../search/coordinateParser.js';
import { assistantLocation } from './assistantLocation.js';
import { t } from '../i18n/index.js';
import {
  cameraCardFields,
  cardFilter,
  missionCardFacts,
  satelliteCardFacts,
  STREET_PHOTO_FIELDS,
  streetPhotoFacts,
  streetPhotoFields,
} from './entityCardFacts.js';
import { fieldReadingsAt } from './fieldReading.js';
import {
  hazardFacts,
  hazardRowSearchFields,
  hazardSummary,
} from './hazardSummary.js';
import { shownLayerName } from './layerNames.js';
import {
  AIRPORT_TRAFFIC_KM,
  AIRPORT_TRAFFIC_ROWS,
  airportTrafficFigures,
  nearbyRow,
  overheadAnchorAltitudeM,
  PLACE_LAYER,
  readAirportTraffic,
  spotCoordinates,
} from './placeCard.js';
import {
  beyondOnlyHead,
  isOverheadLayer,
  overheadFold,
} from './inspectorOverhead.js';
import {
  contextNeedle,
  missionSearchFields,
  matchesNeedle,
  payloadSearchFields,
  stageSearchFields,
} from './contextSearch.js';
import { approximatePosition } from './distanceText.js';
import { cardShown } from './cardsShown.js';
import { contextRadiusKm, overheadRangeKm } from './contextRadius.js';
import { imageryInInspect, lastLoadedCounts } from './contextLists.js';
import { nearbyGroups, ownLayerFirst, remembersSeen } from './nearbyGroups.js';
import {
  frameMissing,
  layerColorScale,
  overlayStatus,
  readViewGroups,
  viewExcluded,
} from './viewGroups.js';
import {
  COUNT_TILE_LAYERS,
  countLayerRank,
  LAYER_COUNTS_REFETCH_MS,
  selectCountTiles,
  worldwideCountOf,
} from './layerCounts.js';
import {
  CONTEXT_EXEMPT,
  feedTroubled,
  flightsFeedTone,
  layerKindOf,
  inspectorHasLayers,
  MISSIONS_LAYER,
  presentLayerRow,
  rowOn,
  showsPointWeather,
  splitBar,
} from './layerRowState.js';
import { translateStatusMessage } from './statusText.js';
import {
  hazardReadNear,
  HAZARD_LAYERS,
  hazardRowCap,
  hazardSearchFields,
  weatherLook,
} from './spotConditions.js';
import { sharedPointWeather, weatherPoint } from './viewWeather.js';
import { jsonBytes } from '../voice/textProtocol.js';
import {
  aircraftOverheadView,
  composeNearbyRows,
  composeViewRows,
  emptyFeedState,
  factLabel,
  factValue,
  LIST_BEYOND_ROWS,
  LIST_ROWS,
  readsLocalScope,
  viewMeasure,
  sayWords,
} from './stores/entityCard.js';
import { layerDataAgeMs } from '../time/ageUnit.js';

/**
 * What the Context panel shows now, as data for voice and chat: the open
 * item's card, or the selected mission, with Conditions here (weather, field
 * readings, hazards, nearby lists, the layer's filter and what it leaves
 * out); with nothing open, the view's count tiles, weather and layer lists.
 * Read from the stores and layer methods the panel reads, never the page.
 * Lists are capped, text is kept as field values, and what is not known is
 * null or 'unknown'.
 */

/** Caps on rows per list, layer lists, facts per card, and characters per field and description. */
const PANEL_LIST_CAP = 5;
const PANEL_LAYER_CAP = 8;
const PANEL_FACT_CAP = 12;
const TEXT_CAP = 160;
const DESCRIPTION_CAP = 300;
const ID_CAP = 128;
/** How long a feed read (hazards, weather) may hold the answer up. */
const PANEL_READ_WAIT_MS = 1500;

const UNKNOWN = 'unknown';
const FREE_TEXT_LAYERS = new Set(['s2-ghostmaps']);
const STORE_FACT_FIELDS = new Set([
  'amenity',
  'shop',
  'tourism',
  'leisure',
  'building',
  'highway',
  'railway',
  'aeroway',
  'natural',
  'landuse',
  'power',
  'man_made',
  'height',
  'ele',
  'population',
]);

function text(value, cap = TEXT_CAP) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const shown = String(value).replace(/\s+/g, ' ').trim();
  if (!shown) return null;
  return shown.length > cap ? `${shown.slice(0, cap - 1)}…` : shown;
}

const finite = (value) => (Number.isFinite(value) ? value : null);
const round = (value, digits = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

/** A fire the layer's filter leaves out, as the export lists it. */
const outsideRow = (fire) => ({
  id: text(fire.id),
  key: text(fire.key),
  frpMw: finite(fire.frp),
  distanceKm: round(fire.distanceKm),
});

/** A read's answer, or `fallback` when it takes longer than `waitMs`. */
export async function within(promise, waitMs, fallback, timers = globalThis) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => {
        timer = timers.setTimeout(() => resolve(fallback), waitMs);
      }),
    ]);
  } finally {
    if (timer !== null) timers.clearTimeout(timer);
  }
}

function safe(read, fallback = null) {
  try {
    return read() ?? fallback;
  } catch {
    return fallback;
  }
}

/** A shared Street Level coverage id keeps its provider, its point at the shared precision, and its sequence. */
function shareableId(layerId, id) {
  if (id == null) return null;
  const value = String(id);
  // An overlong source id would crowd out what it names.
  if (value.length > ID_CAP) return null;
  const near = layerId === 'street-level' ? parseNearPointId(value) : null;
  return near
    ? [
        'near',
        near.providerId,
        `${Number(near.point.lat.toFixed(3))},${Number(near.point.lon.toFixed(3))}`,
        near.sequenceId,
      ]
        .filter(Boolean)
        .join(':')
    : value;
}

/** Whether a row's position may be shared: confirmed and not withheld. */
const positionShared = (identity) =>
  !(
    identity?.record?.positionUnconfirmed || identity?.record?.locationWithheld
  );

const CONTACTS_LAYER = 'military-awareness';
/** A Contacts entry shares its subject's position only while the subject's own layer still has it and confirms it. */
function subjectUnconfirmed(cards, layerId, id, record = null) {
  if (layerId !== CONTACTS_LAYER || id == null) return false;
  // A subject its own layer no longer has (or the entry says is lost) is not confirmed.
  if (record?.lost === true) return true;
  const raw = String(id).replace(/^military-awareness:/, '');
  const split = raw.indexOf(':');
  if (split <= 0) return false;
  const subject = safe(() =>
    cards?.describe?.({
      layerId: raw.slice(0, split),
      id: raw.slice(split + 1),
    }),
  );
  return !subject || subject.positionUnconfirmed === true;
}

/** A list row with its shareable identity, title and distance. */
function shareableRows(cards, rows, approximate) {
  return rows
    .filter(
      ({ identity }) =>
        positionShared(identity) &&
        !subjectUnconfirmed(
          cards,
          identity?.layerId,
          identity?.record?.id ?? identity?.id,
          identity?.record,
        ),
    )
    .slice(0, PANEL_LIST_CAP)
    .map((row) => listRow(row, approximate));
}

function listRow(row, approximate = false) {
  const identity = row?.identity;
  const out = {
    title: text(row?.title) ?? text(identity?.label),
    distanceKm: round(row?.distanceKm),
    ...((approximate || approximatePosition(identity?.record)) && {
      approximate: true,
    }),
    layerId: identity?.layerId ?? null,
    id: shareableId(identity?.layerId, identity?.id),
  };
  if (identity?.layerId === 'wildlife-sightings')
    rankedFrom.set(out, {
      lat: identity.record?.lat,
      lon: identity.record?.lon,
      obscured: identity.record?.obscured === true,
      source: identity.record?.source,
    });
  return out;
}

/** The source position each exported Wildlife row was ranked from, re-checked once the caller's read settles. */
const rankedFrom = new WeakMap();

/**
 * One layer's list as the panel's layer card holds it: the count in its
 * scope, the nearest rows, and the rows past the scope (with what the layer
 * loaded before, nearest first, when its own rows are few). The nearest rows
 * stay whatever the card shows; `folded` and `page` say what the user sees
 * on the card `cardId` names. `page` lists the rows on that card's page as
 * the card divides them: `items` in scope, `overhead` (an array, unlike the
 * top-level `overhead`), `beyond` past the divider, and `filteredOut`, the
 * rows the layer's filter leaves out.
 */
function layerList(cards, group, center, options = {}) {
  const {
    excludeKey = '',
    radiusKm = null,
    remembers = true,
    approximate = false,
    view = null,
    headline = '',
    cardId = '',
  } = options;
  const onScreen = cardId ? cardShown(cardId) : null;
  const module = cards.layerModule(group.layerId);
  const nearby = (recall) =>
    composeNearbyRows(module, group, {
      center,
      radiusKm,
      pageSize: PANEL_LIST_CAP,
      remembers: recall,
      excludeKey,
    });
  const { rows, beyond, count, fallback } = view
    ? (safe(() =>
        composeViewRows(module, group.layerId, group, {
          count: group.count,
          scope: group.scope,
          center,
          globe: view.globe,
          measure: viewMeasure(view.where, view.globe),
          remembers,
        }),
      ) ?? nearby(false))
    : (safe(() => nearby(remembers && Number.isFinite(radiusKm) && center)) ??
      nearby(false));
  const status = group.readFailed
    ? 'unavailable'
    : group.loading
      ? 'loading'
      : 'ok';
  const fold = overheadFold({
    count: fallback ? 0 : count,
    overhead: group.overhead,
    settled: status === 'ok',
    additive: group.scope !== 'total',
  });
  // Nothing in view, rows past it: Inspect's head figure counts those rows.
  const beyondOnly =
    Boolean(view) &&
    beyondOnlyHead({
      globe: view.globe,
      settled: status === 'ok',
      count,
      rows: rows.length,
      beyond: beyond.length,
      fold,
      headline,
    });
  // In scope only: the Overhead count stays apart, under `overhead`.
  const shownCount =
    status === 'ok' && (!fallback || fold.overheadOnly)
      ? finite(fold.both ? count : fold.count)
      : null;
  const bar = splitBar(group.breakdown, 1);
  return {
    layerId: group.layerId,
    layerName: text(group.layerName),
    status,
    scope: fold.overheadOnly
      ? 'overhead'
      : fallback
        ? 'none'
        : group.scope || null,
    count: shownCount,
    // Inspect counts Street Traffic in road segments.
    ...(group.layerId === 'traffic' &&
      Number.isFinite(shownCount) && { unit: text(t('Road segments')) }),
    // The breakdown bar under the card: its classes, worded as its key words them.
    ...(bar && {
      classes: {
        total: bar.total,
        parts: bar.parts.slice(0, PANEL_LIST_CAP).map((part) => ({
          label: text(t(part.label, part.context && { context: part.context })),
          count: finite(part.count),
        })),
        ...(bar.parts.length > PANEL_LIST_CAP && {
          partsOmitted: bar.parts.length - PANEL_LIST_CAP,
        }),
      },
    }),
    ...(status === 'ok' &&
      group.overhead?.count > 0 && {
        overhead: {
          count: finite(group.overhead.count),
          items: shareableRows(cards, group.overhead.items || [], approximate),
        },
      }),
    ...(beyondOnly && { beyondCount: beyond.length }),
    items: shareableRows(cards, rows, approximate),
    beyond: shareableRows(cards, beyond, approximate),
    ...(onScreen?.folded && { folded: true }),
    ...(onScreen &&
      !onScreen.folded &&
      onScreen.page > 0 && {
        page: shownPage(cards, onScreen, approximate),
      }),
  };
}

/** The rows on a layer card's later page, divided as the card divides them. */
function shownPage(cards, onScreen, approximate) {
  const overhead = shareableRows(cards, onScreen.overhead ?? [], approximate);
  const beyond = shareableRows(cards, onScreen.beyond ?? [], approximate);
  const filteredOut = (onScreen.filteredOut ?? [])
    .slice(0, PANEL_LIST_CAP)
    .map(outsideRow);
  return {
    number: onScreen.page + 1,
    of: onScreen.pages,
    items: shareableRows(cards, onScreen.rows, approximate),
    ...(overhead.length && { overhead }),
    ...(beyond.length && { beyond }),
    ...(filteredOut.length && { filteredOut }),
  };
}

/** A picked spot, known by its position (not an airport or a launch pad). */
const pickedByPosition = (card) =>
  card.layerId === PLACE_LAYER &&
  !card.place?.airport &&
  !card.place?.missionId;

/** The open card's own facts and its layer's summary. */
function itemFacts(cards, card, { shared, withheld, now, query }) {
  const lost = cards.lost === true;
  const seen = cards.lastSeen?.key === card.key ? cards.lastSeen?.atMs : null;
  const observedAt = finite(card.observedAtMs) ?? (lost ? finite(seen) : null);
  const storeOnly = card.basis === 'store';
  const omitText = storeOnly || FREE_TEXT_LAYERS.has(card.layerId);
  const id = card.identity?.id;
  const satellite =
    card.layerId === 'satellites' ? safe(() => cards.satellite(id)) : null;
  const camera =
    card.layerId === 'cctv' ? safe(() => cards.cameraDetails(id)) : null;
  const { tiles, facts: cameraFacts } = cameraCardFields(camera);
  // A Street Level photo lists the facts its card shows, in place of the record fields they read.
  const photoFacts =
    card.layerId === 'street-level' && id != null
      ? streetPhotoFacts(
          streetPhotoFields(
            safe(() => cards.layerModule('street-level')?.photo?.(id)),
          ),
        )
      : [];
  // Under a search Inspect hides the hazard summary and lists its matching
  // rows among the facts, in place of the card facts they stand for.
  const hazardRows = query
    ? (safe(() => hazardSummary(cards, card))?.rows ?? [])
    : [];
  const hazardFields = new Set(hazardRows.flatMap((row) => row.fields ?? []));
  const allFacts = [
    ...(Array.isArray(card.facts) ? card.facts : []).filter(
      (fact) => !hazardFields.has(fact?.field),
    ),
    ...photoFacts,
    ...satelliteCardFacts(satellite),
    ...cameraFacts,
    ...tiles.map(({ label, number }) => ({ label, value: number })),
    ...hazardRows.map((row) => ({
      label: row.label,
      value: row.value,
      search: hazardRowSearchFields(row, card),
      ...(row.link?.href && { link: row.link.href }),
    })),
  ];
  const publicFacts =
    card.layerId === 'street-level'
      ? allFacts.filter(
          (fact) =>
            ![
              'still',
              'externalUrl',
              ...(photoFacts.length ? STREET_PHOTO_FIELDS : []),
            ].includes(fact.field),
        )
      : allFacts;
  const kept = omitText
    ? publicFacts.filter((fact) =>
        storeOnly
          ? STORE_FACT_FIELDS.has(fact?.field)
          : !String(fact?.field ?? '').startsWith('details:'),
      )
    : publicFacts;
  const byPosition = pickedByPosition(card);
  const placeId =
    byPosition && Number.isFinite(shared?.lat) && Number.isFinite(shared?.lon)
      ? `${shared.lat},${shared.lon}`
      : null;
  const facts = kept
    .filter((fact) =>
      matchesNeedle(
        query,
        factLabel(fact),
        factValue(fact),
        fact?.value,
        fact?.label,
        ...(fact?.search ?? []),
      ),
    )
    .map((fact) => ({
      label: text(factLabel(fact)),
      value: text(factValue(fact)),
      ...(text(fact?.link, 300) && { link: text(fact.link, 300) }),
    }))
    .filter((fact) => fact.label && fact.value)
    .slice(0, PANEL_FACT_CAP);
  const rawId = id === undefined ? null : String(id);
  const exportedId = shareableId(card.layerId, rawId);
  // A withheld sighting's time stays out with its place: its observer may have made it private.
  const timeWithheld = withheld && card.layerId === 'wildlife-sightings';
  const item = {
    key: byPosition
      ? placeId && `${PLACE_LAYER}:${placeId}`
      : rawId !== null && exportedId === null
        ? null
        : exportedId !== rawId
          ? `${card.layerId}:${exportedId}`
          : text(card.key),
    layerId: card.layerId ?? null,
    id: byPosition ? placeId : exportedId,
    layerName: text(card.layerName),
    kind: text(card.kind),
    title:
      byPosition && parseCoordinateQuery(card.title)
        ? placeId
          ? spotCoordinates(shared.lat, shared.lon, String)
          : t('Picked spot')
        : text(card.title),
    lat: shared?.lat ?? null,
    lon: shared?.lon ?? null,
    ...(shared?.roundedToDegrees && {
      roundedToDegrees: shared.roundedToDegrees,
    }),
    ...(shared?.approximateCellCenter && {
      approximateCellCenter: shared.approximateCellCenter,
    }),
    ...(withheld && { locationWithheld: true }),
    ...(approximatePosition(card) && { approximate: true }),
    source: text(safe(() => cards.sourceOf(card))),
    observedAgeMs: timeWithheld
      ? null
      : observedAt !== null
        ? Math.max(0, now - observedAt)
        : lost
          ? null
          : finite(card.observedAgeMs),
    ...(lost && { lost: true }),
    facts,
    warnings: (card.warnings || []).map((value) => text(value)).filter(Boolean),
    ...(card.usageNote && { usageNote: text(card.usageNote) }),
    description:
      omitText || !matchesNeedle(query, card.description)
        ? null
        : text(card.description, DESCRIPTION_CAP),
    ...(omitText &&
      (card.description || allFacts.length !== kept.length) && {
        reportTextOmitted: true,
      }),
    photo: card.photo
      ? {
          photographer: text(card.photo.photographer),
          licence: text(card.photo.licence),
          link: text(card.photo.link, 300),
        }
      : null,
  };
  // Inspect hides the hazard summary while a search narrows the card.
  const hazard = query
    ? null
    : safe(() => hazardFacts(cards.layerModule(card.layerId), card));
  if (hazard?.kind === 'quake')
    item.quake = {
      magnitude: hazard.magnitude,
      severity: text(hazard.presentation.severity),
      depthKm: hazard.depthKm,
      depthBand: text(hazard.presentation.depthBand),
      timeMs: hazard.timeMs,
      link: text(hazard.presentation.link, 300),
      source: 'USGS',
    };
  if (hazard?.kind === 'fire')
    item.fire = {
      frpMw: hazard.frpMw,
      confidence: hazard.confidence,
      confidenceWord: text(hazard.confidenceWord),
      satellite: text(hazard.satellite),
      sensor: text(hazard.sensor),
      detectedAtMs: hazard.detectedAtMs,
    };
  // An airport's arrivals and departures, as its card counts them.
  if (!query && card.place?.airport) {
    const row =
      cards.allLayers().find((layer) => layer.id === 'flights') || null;
    if (!row?.enabled) {
      item.airportTraffic = { radiusKm: AIRPORT_TRAFFIC_KM, status: 'off' };
    } else {
      // Flights whose position may not be shared are neither counted nor
      // listed; the export does not keep ground speeds for the card's next read.
      const { traffic, readFailed } = readAirportTraffic(
        cards,
        card,
        cards.airportSpeeds,
        { note: false, shareable: true },
      );
      const { tone, arriving, departing } = airportTrafficFigures(
        traffic,
        row,
        readFailed,
      );
      // The first flights of each group, as the card lists them.
      const flights = (entries, via = null) =>
        entries.slice(0, AIRPORT_TRAFFIC_ROWS).map((entry) => ({
          ...listRow(nearbyRow('flights', entry)),
          ...(via &&
            text(entry.record?.[via]) && { via: text(entry.record[via]) }),
          ...(entry.guessed && { estimated: true }),
        }));
      item.airportTraffic = {
        radiusKm: AIRPORT_TRAFFIC_KM,
        status: tone === 'nominal' ? 'ok' : tone,
        arriving: {
          ...arriving,
          flights: flights(traffic.arriving, 'routeOrigin'),
        },
        departing: {
          ...departing,
          flights: flights(traffic.departing, 'routeDestination'),
        },
        other: traffic.other.length,
        otherFlights: flights(traffic.other),
      };
    }
  }
  return item;
}

/** Export keys of mission card fields whose id names something else. */
const MISSION_FACT_KEYS = { distance: 'altitude' };

/** The selected mission's card facts. */
function missionFacts(mission, query) {
  const facts = Object.fromEntries(
    missionCardFacts(mission).map(({ field, label, value }) => [
      MISSION_FACT_KEYS[field] ?? field,
      matchesNeedle(query, label, value) ? text(value) : null,
    ]),
  );
  return {
    id: mission.id === undefined ? null : String(mission.id),
    title: text(mission.title),
    provider: text(mission.provider),
    status: text(mission.status),
    ...facts,
    lat: finite(mission.lat),
    lon: finite(mission.lon),
    stages: (mission.stages || [])
      .filter((s) => matchesNeedle(query, ...stageSearchFields(s)))
      .slice(0, PANEL_LIST_CAP)
      .map((stage) => ({
        name: text(stage?.name),
        detail: text(stage?.detail),
        position: text(stage?.position),
        status: text(stage?.status),
        destination: text(stage?.destination),
      })),
    payloadsMore: matchesNeedle(query, mission.payloadsMore)
      ? text(mission.payloadsMore)
      : null,
    payloads: (mission.payloads || [])
      .filter((p) => matchesNeedle(query, ...payloadSearchFields(p)))
      .slice(0, PANEL_LIST_CAP)
      .map((payload) => ({
        name: text(payload?.name),
        detail: text(payload?.detail),
        type: text(payload?.type),
        destination: text(payload?.destination),
      })),
  };
}

// Forecasts and model estimates are valid at the layer's timestamp.
const FORECAST_FIELDS = new Set(['wind']);

/** The days Recent Imagery draws now, by slot (the field value is the newest pass at the point). */
function imageryShown(cards) {
  const shot = safe(() => cards.layerModule('recent-imagery')?.getSnapshot?.());
  if (!shot?.shown) return null;
  const slot = (id) => {
    const day = parseCandidateKey(shot.shown[id]);
    return day
      ? {
          day: day.day,
          source: text(t(PRODUCTS[day.product].name)),
          preview: shot.preview?.slot === id,
        }
      : null;
  };
  const compared = shot.mode === 'ab' || shot.mode === 'basemap';
  return {
    mode: text(shot.mode),
    a: slot('a'),
    // How opaque the drawn days are (0 is not seen).
    opacity: finite(shot.alpha),
    ...(shot.mode === 'ab' && { b: slot('b') }),
    ...(compared && {
      comparison: {
        active: shot.comparison?.active === true,
        suspended: shot.comparison?.suspended === true,
      },
      // Slot A draws on the left unless the sides were swapped; against the
      // basemap the other side is the basemap.
      ...(shot.comparison?.active && {
        left: shot.swapped ? (shot.mode === 'ab' ? 'b' : 'basemap') : 'a',
      }),
    }),
  };
}

/**
 * Field layers read at a point (wind, GNSS, imagery, air quality): each
 * value with where it comes from and whether it is a model estimate. The
 * card leaves out a point outside a layer's coverage; the view says why it
 * has no reading there, as Inspect's tiles do.
 */
function fieldValues(
  cards,
  lat,
  lon,
  { ownLayer = '', query = '', omitOutsideCoverage = true, rows } = {},
) {
  return fieldReadingsAt(cards, lat, lon, {
    rows,
    ownLayer,
    omitOutsideCoverage,
  }).flatMap(({ row, layer: { tone }, found, reading }) => {
    if (
      query &&
      !matchesNeedle(
        query,
        shownLayerName(row.name, row.id),
        reading.value,
        reading.detail,
      )
    )
      return [];
    const modelled = FORECAST_FIELDS.has(row.id) || found?.model === true;
    const status = reading.pending
      ? 'pending'
      : reading.failed
        ? 'unavailable'
        : reading.empty
          ? 'none'
          : 'ok';
    const scale = found?.offLegend
      ? null
      : safe(() => layerColorScale(row.id, cards.layerModule(row.id)));
    return [
      {
        layerId: row.id,
        layerName: text(row.name),
        status,
        value: status === 'ok' ? text(found.value) : null,
        detail: text(found?.reason || found?.detail),
        level: text(found?.level),
        observedAtMs: modelled ? null : finite(found?.at),
        validAtMs: modelled ? finite(found?.at) : null,
        stale: found?.stale === true || tone === 'stale',
        // A value held through a failed refresh keeps Inspect's feed mark.
        ...(status === 'ok' &&
          !['nominal', 'loading'].includes(tone) && { feedStatus: tone }),
        modelEstimate: modelled,
        source: text(found?.credit) || text(row.source) || null,
        ...(scale && {
          scale: { label: text(scale.label), range: text(scale.range) },
        }),
      },
    ];
  });
}

/** A layer's own Inspect summary: its headline, counts by band, coverage note and first rows. */
const layerSummary = (summary) => ({
  headline: text(summary.headline),
  bands: (summary.bands || []).map((band) => ({
    label: text(band.label),
    count: finite(band.count),
  })),
  note: text(summary.note),
  items: (summary.items || []).slice(0, 3).map((row) => ({
    lead: text(row.lead),
    text: text(row.text),
    id: text(row.key),
  })),
});

/** A weather reading's values, with its source and age. */
function weatherValues(read) {
  const now = read?.reading;
  if (!now) return { status: UNKNOWN };
  const observed = Date.parse(now.observedAt);
  return {
    status: 'ok',
    temperatureC: round(now.temperatureC),
    apparentTemperatureC: round(now.apparentTemperatureC),
    conditions: text(weatherLook(now.weatherCode).label),
    windKph: round(now.windKph),
    windDirectionDeg: finite(now.windDirectionDeg),
    cloudCoverPct: finite(now.cloudCoverPct),
    visibilityM: finite(now.visibilityM),
    precipitationMm: round(now.precipitationMm),
    observedAtMs: finite(observed),
    retrievedAtMs: Number.isFinite(observed) ? null : finite(read.freshnessAt),
    source: text(now.source),
    modelEstimate: now.source === 'open-meteo',
  };
}

/** The filters a layer's card shows, and what they leave out near a point. */
function layerFilters(cards, rows, at, ownLayer = '') {
  return rows.flatMap((row) => {
    const module = cards.layerModule(row.id);
    const controls = safe(() => module?.getRowControls?.());
    if (
      !controls ||
      (!controls.filtersInCard &&
        !(ownLayer === 'street-level' && row.id === ownLayer))
    )
      return [];
    const { slider, active, thresholdActive } = cardFilter(controls);
    const params = safe(() => module.getParams?.(), {});
    const filtering = thresholdActive || Boolean(active);
    const outside =
      filtering && at && typeof module.getFilteredOutNearest === 'function'
        ? safe(() =>
            module.getFilteredOutNearest(at.lat, at.lon, PANEL_LIST_CAP),
          )
        : null;
    return [
      {
        layerId: row.id,
        ...(row.id !== 'street-level' && {
          params: Object.fromEntries(
            Object.entries(params || {}).filter(([, value]) =>
              ['string', 'number', 'boolean'].includes(typeof value),
            ),
          ),
        }),
        threshold: slider ? text(slider.valueText) : null,
        option: active ? text(active.label) : null,
        shownOfTotal: text(controls.info),
        outside: outside
          ? {
              total: finite(outside.total),
              nearest: (outside.rows || [])
                .slice(0, PANEL_LIST_CAP)
                .map(outsideRow),
            }
          : null,
      },
    ];
  });
}

/**
 * Conditions here: what the card's foot shows around a point. Local-scope
 * and overhead-aircraft layers are read through the card's scoped reader,
 * with its Overhead group.
 */
async function conditionsAt(
  cards,
  {
    lat,
    lon,
    excludeKey = '',
    ownLayer = '',
    shownAt,
    swathKm,
    approximate = false,
    locationHidden,
    pointWeather = true,
    weatherOnly = false,
    anchorAltitudeM = 0,
    cardRead = false,
  },
  { radiusKm, hazards, waitMs, query },
) {
  const here = shownAt ?? { lat, lon };
  const satellite = ownLayer === 'satellites';
  const listRadiusKm = swathKm > 0 ? swathKm / 2 : radiusKm;
  const firesOn = cards.liveLayers().some((row) => row.id === 'local-firms');
  const asking = new AbortController();
  const point = weatherPoint({ lat, lon });
  const weatherRead = pointWeather
    ? within(
        sharedPointWeather(
          cards,
          point,
          (signal) => cards.readWeather(lat, lon, { exactPoint: true, signal }),
          asking.signal,
        ),
        waitMs,
        null,
      )
    : null;
  if (weatherOnly) {
    const weather = await weatherRead;
    asking.abort();
    return locationHidden?.() || !pointWeather
      ? null
      : { weather: weatherValues(weather) };
  }
  const hazardRead = within(
    hazards(here.lat, here.lon, radiusKm, { fires: firesOn, excludeKey }),
    waitMs,
    null,
  );
  const [weather, found] = await Promise.all([weatherRead, hazardRead]);
  // A weather read still running past the wait is not needed here any more.
  asking.abort();
  if (locationHidden?.()) return null;
  // Lists, filters, fields and alerts all read the state after the wait.
  const liveRows = cards.liveLayers();
  const { scoped, scopedIds, lists } = safe(
    () =>
      nearbyGroups(cards, {
        lat: here.lat,
        lon: here.lon,
        live: liveRows,
        radiusKm: listRadiusKm,
        ownLayer,
        excludeKey,
        query,
        satellite,
        // Mirrors the card, which reads local scopes only with a view.
        scopedRead: Boolean(cards.view?.center),
        anchorAltitudeM,
        limit: PANEL_LIST_CAP,
        beyond: PANEL_LIST_CAP,
        page: PANEL_LIST_CAP,
        // The export's lists leave the card's remembered answer in place.
        cache: false,
        // A public card position reads its local scopes as the card does,
        // sharing its kept answer while a layer's index rebuilds.
        scope: cardRead
          ? {
              at: { lat, lon },
              limit: LIST_ROWS,
              beyond: LIST_BEYOND_ROWS,
              cache: true,
            }
          : undefined,
        listUnread: true,
      }),
    { scoped: [], scopedIds: [], lists: [] },
  );
  const ordered = ownLayerFirst([...scoped, ...lists], ownLayer);
  const stillOn = new Set(liveRows.map((row) => row.id));
  const firesStillOn = stillOn.has(HAZARD_LAYERS.hotspots);
  const allLayers = query ? cards.allLayers() : [];
  const hazardName = (kind) => {
    const row = allLayers.find((layer) => layer.id === HAZARD_LAYERS[kind]);
    return row ? shownLayerName(row.name, row.id) : null;
  };
  const participating = [
    'quake',
    'storm',
    'wildfire',
    // A source counts only if it was asked and is still shown.
    ...(firesOn && firesStillOn ? ['hotspots'] : []),
  ];
  const unavailable = (found?.failed || []).filter((kind) =>
    participating.includes(kind),
  );
  const fieldRows = fieldValues(cards, here.lat, here.lon, { ownLayer, query });
  const matching = (found?.rows || [])
    .filter((row) => row.kind !== 'hotspots' || firesStillOn)
    .filter((row) =>
      matchesNeedle(query, ...hazardSearchFields(row, hazardName(row.kind))),
    );
  const nearby = ordered
    .filter((group) => stillOn.has(group.layerId))
    .map((group) => {
      // The card's scoped reader names an empty layer by its feed state.
      const feed =
        !(query || satellite) &&
        !scopedIds.includes(group.layerId) &&
        !group.items?.length &&
        readsLocalScope(group.layerId)
          ? emptyFeedState(
              liveRows.find((row) => row.id === group.layerId)?.stats,
            )
          : null;
      return layerList(cards, feed ? { ...group, ...feed } : group, here, {
        excludeKey,
        radiusKm: listRadiusKm,
        approximate,
        remembers: remembersSeen(group.layerId, { query, satellite }),
        cardId: `near:${group.layerId}`,
      });
    })
    .filter(
      (list) =>
        list.items.length ||
        list.beyond.length ||
        list.overhead?.count ||
        list.page ||
        list.folded ||
        (!(query || satellite) &&
          (list.layerId === 'flights' ||
            (list.status !== 'ok' && readsLocalScope(list.layerId)))),
    );
  return {
    at: shownAt ?? { lat: round(lat, 5), lon: round(lon, 5) },
    radiusKm: listRadiusKm,
    ...(swathKm > 0 && { swathKm }),
    hazardRadiusKm: radiusKm,
    ...(approximate && { approximate: true }),
    weather: pointWeather ? weatherValues(weather) : null,
    fields: fieldRows.slice(0, PANEL_LAYER_CAP),
    ...(fieldRows.length > PANEL_LAYER_CAP && {
      fieldsOmitted: fieldRows.length - PANEL_LAYER_CAP,
    }),
    hazards: found
      ? {
          status:
            unavailable.length === participating.length ? 'unavailable' : 'ok',
          count: matching.length,
          rows: matching.slice(0, hazardRowCap(Boolean(query))).map((row) => ({
            kind: row.kind,
            title: text(row.title),
            detail: text(row.detail),
            distanceKm: round(row.distanceKm),
            ...(approximate && { approximate: true }),
            direction: text(row.direction),
            timeMs: finite(row.time),
            layerId: row.item?.layerId ?? null,
            id: row.item?.id ?? null,
          })),
          unavailable,
        }
      : { status: UNKNOWN, count: null, rows: [], unavailable: [] },
    nearby: nearby.slice(0, PANEL_LAYER_CAP),
    ...(nearby.length > PANEL_LAYER_CAP && {
      nearbyOmitted: nearby.length - PANEL_LAYER_CAP,
    }),
    filters: layerFilters(cards, liveRows, query ? null : here, ownLayer),
    alerts: safe(
      () =>
        cards.alertsAt(here.lat, here.lon, {
          radiusKm: listRadiusKm,
          limit: query ? 40 : 4,
          excludeKey,
        }),
      [],
    )
      .filter((alert) =>
        matchesNeedle(
          query,
          alert.title,
          sayWords(alert.words, alert.text),
          alert.text,
        ),
      )
      .filter((alert) => positionShared(alert.identity))
      .slice(0, PANEL_LIST_CAP)
      .map((alert) =>
        Object.assign(listRow(alert, approximate), {
          title: text(sayWords(alert.titleWords, alert.title)),
          text: text(sayWords(alert.words, alert.text)),
        }),
      ),
  };
}

/** The count tiles that selectCountTiles picks (provider, loaded, or kept), with their scope and age. */
function countTiles(cards, counts, lastLoaded, smart, now) {
  if (cards.card) return [];
  return selectCountTiles(cards.inspectorRows || [], {
    autoRank: smart?.autoRank,
    worldwide: counts?.state?.counts || {},
    recent: (id, at) => lastLoaded?.recent?.(id, at),
    now,
    toneOf: (row) => presentLayerRow(row).tone,
    kindOf: (id) => layerKindOf(cards.layerModule(id)),
    settled: counts?.state?.settled || {},
  }).map(({ id, row, count, at, worldwide, on, pending, shown }) => {
    const metadata = COUNT_TILE_LAYERS.find((layer) => layer.id === id);
    return {
      layerId: id,
      layerName: text(row.name),
      count,
      ...(shown != null && { shown }),
      scope: worldwide ? 'worldwide' : 'loaded',
      // A worldwide count over a time window (fire detections: last 24 h).
      ...(worldwide &&
        metadata?.windowHours && { windowHours: metadata.windowHours }),
      layerOn: on,
      ageMs: Number.isFinite(at) ? Math.max(0, now - at) : null,
      ...(pending && { pending: true }),
      ...(typeof row.stats?.countNoun === 'string' &&
        row.stats.countNoun && { unit: text(row.stats.countNoun) }),
    };
  });
}

/** A layer's own Inspect summary of the view (GNSS areas, Air Quality stations): the shown group's, else Inspect's read; null without one. */
function areaSummary(cards, id, group = null) {
  if (typeof cards.layerModule(id)?.getContextPopulation !== 'function')
    return null;
  const summary = group
    ? group.summary
    : safe(() => cards.inspectorGroup?.(id))?.summary;
  return summary && typeof summary === 'object' ? layerSummary(summary) : null;
}

/**
 * Layers on with nothing to list and no reading here (fields on the globe,
 * overlays): their feed state and age, what an overlay says of itself, a
 * weather layer's colour scale and a field layer's own summary, as
 * Inspect's rows show them; and how many the cap left out.
 */
function layerStates(cards, onRows, fields, missionsOn, now) {
  const read = new Set(fields.map((field) => field.layerId));
  const heightM = cards.view?.heightM;
  const states = onRows
    .filter(
      ({ id }) =>
        !CONTEXT_EXEMPT.includes(id) &&
        id !== 'cctv' &&
        !read.has(id) &&
        !(missionsOn && id === MISSIONS_LAYER) &&
        layerKindOf(cards.layerModule(id)) !== 'items',
    )
    .map((row) => {
      const module = cards.layerModule(row.id);
      const { tone, updatedAt } = presentLayerRow(row);
      // Inspect says No imagery for an observed overlay with no frame now.
      const noFrame =
        tone === 'nominal' &&
        updatedAt === null &&
        frameMissing(row.id, module);
      // An overlay's own word for its state, as Inspect's tile shows it.
      const detail =
        layerKindOf(module) === 'overlay'
          ? safe(() => overlayStatus(module, heightM), '') ||
            (noFrame ? t('No imagery') : '')
          : '';
      const scale = safe(() => layerColorScale(row.id, module));
      // The same read Inspect makes: its cached answer, null while hidden.
      const summary = areaSummary(cards, row.id);
      return {
        layerId: row.id,
        layerName: text(row.name),
        // No frame at the chosen time asks for attention, as Inspect's dot
        // does; it is no data that stopped updating.
        status: noFrame ? 'attention' : tone === 'nominal' ? 'ok' : tone,
        ...(text(detail) && { detail: text(detail) }),
        // How old the data is by the rule every surface ages it by: at a
        // past time it counts from that time, as Inspect's tile does.
        updatedAgeMs:
          updatedAt === null ? null : layerDataAgeMs(row.stats, now),
        ...(scale && {
          scale: { label: text(scale.label), range: text(scale.range) },
        }),
        ...(summary && { summary }),
      };
    });
  return {
    states: states.slice(0, PANEL_LAYER_CAP),
    omitted: Math.max(0, states.length - PANEL_LAYER_CAP),
  };
}

/** Tones for which Inspect shows the feed's word in place of a count of 0. */
const COUNT_HIDDEN_TONES = ['loading', 'unavailable', 'degraded', 'stale'];

/** A layer's own status sentence, as Inspect's count shows it for none ("Zoom in to load mapped cameras"). */
function statusSentence(row) {
  const stats = row?.stats || {};
  if (typeof stats.status !== 'string' || stats.status === 'ok') return null;
  const coverage =
    typeof stats.coverage === 'string' ? stats.coverage.trim() : '';
  return text(
    translateStatusMessage(
      stats.statusMessage || stats.loadingLabel || coverage,
    ),
  );
}

/**
 * The view's layer lists, as Inspect's layer cards hold them, and how many
 * lists the layer cap left out.
 */
function viewLists(cards, onRows, missionsOn, query, counts, smart, now) {
  const where = cards.view ?? null;
  const center = where?.center;
  if (!center) return { lists: [], omitted: 0 };
  const globe = cards.scopeTier?.globe ?? false;
  // Satellites stay in: they are read apart only for the shown view's lists.
  const excluded = viewExcluded(cards, onRows, { query, globe, missionsOn });
  excluded.delete('satellites');
  let groups;
  if (query || cards.readViewContextShown()) {
    const showRange =
      !query &&
      !globe &&
      cards.scopeTier?.band >= 3 &&
      onRows.some(
        ({ id }) =>
          isOverheadLayer(id) &&
          (id === 'satellites' || aircraftOverheadView(where)),
      );
    groups = safe(
      () =>
        readViewGroups(cards, {
          query,
          globe,
          missionsOn,
          live: onRows,
          where,
          overheadRadius: showRange ? overheadRangeKm.value : undefined,
        }),
      [],
    );
  } else {
    groups = safe(() => cards.inView({ excludeLayers: excluded }), []);
  }
  const rank = (id) => countLayerRank(id, onRows);
  const autoRank = (id) => smart?.autoRank(id) ?? 0;
  // On their first load, layers have a card in Inspect but no records to read.
  const loading = onRows
    .filter(({ id, enabled }) => !enabled && !excluded.has(id))
    .map((row) => ({
      layerId: row.id,
      layerName: row.name,
      count: null,
      items: [],
      loading: true,
    }));
  const lists = [...groups, ...loading]
    .map((group) => {
      const listed = layerList(cards, group, center, {
        remembers: !query,
        view: { where, globe },
        headline: query ? '' : group.summary?.headline,
        cardId: `layer:${group.layerId}`,
      });
      // Inspect shows a layer's own summary on its card, in place of the breakdown bar.
      const summary = query ? null : areaSummary(cards, group.layerId, group);
      const { classes, ...plain } = listed;
      const list = summary ? { ...plain, summary } : listed;
      const row = onRows.find(({ id }) => id === group.layerId);
      const presentation = row ? presentLayerRow(row) : null;
      const tone = presentation?.tone ?? null;
      if (query && list.status !== 'unavailable' && tone === 'unavailable')
        return { ...list, status: 'unavailable' };
      if (globe && !query) {
        const known = worldwideCountOf(
          counts,
          group.layerId,
          tone,
          row?.enabled ? row.stats : null,
        );
        if (Number.isFinite(known?.count)) {
          const ageMs = Number.isFinite(known.at)
            ? Math.max(0, now - known.at)
            : null;
          return {
            ...list,
            count: known.count,
            scope: 'worldwide',
            status: 'ok',
            ageMs,
            ...(ageMs !== null &&
              ageMs >= LAYER_COUNTS_REFETCH_MS && { lastKnown: true }),
            // The worldwide count stands; the loaded sample under it may not.
            ...((list.status !== 'ok' || feedTroubled(tone)) && {
              sampleStatus: list.status !== 'ok' ? list.status : tone,
            }),
          };
        }
      }
      // Flights reads Loading until its first update, as Inspect's count does.
      const flightsTone =
        group.layerId === 'flights' &&
        presentation &&
        list.status === 'ok' &&
        !list.count &&
        !list.overhead?.count
          ? flightsFeedTone({ tone, updatedAt: presentation.updatedAt })
          : '';
      if (flightsTone) return { ...list, status: flightsTone, count: null };
      // Nothing in, with the feed loading or in trouble: Inspect shows its state, not 0.
      if (
        list.status === 'ok' &&
        list.count === 0 &&
        COUNT_HIDDEN_TONES.includes(tone)
      )
        return { ...list, status: tone, count: null };
      const noun = row?.stats?.countNoun;
      const unit =
        list.scope === 'loaded' && typeof noun === 'string' && noun
          ? { unit: text(noun) }
          : null;
      // With none, the layer's own sentence says why (coverage, zoom in).
      const sentence = list.count ? null : statusSentence(row);
      // Rows held through a feed in trouble keep its word, as Inspect's problem line does.
      return {
        ...list,
        ...unit,
        ...(list.status === 'ok' && feedTroubled(tone) && { status: tone }),
        ...(sentence && { detail: sentence }),
      };
    })
    .sort(
      (a, b) =>
        autoRank(a.layerId) - autoRank(b.layerId) ||
        rank(a.layerId) - rank(b.layerId),
    );
  if (cards.leadLayer) {
    const lead = lists.findIndex((list) => list.layerId === cards.leadLayer);
    if (lead > 0) lists.unshift(...lists.splice(lead, 1));
  }
  if (!query)
    return {
      lists: lists.slice(0, PANEL_LAYER_CAP),
      omitted: Math.max(0, lists.length - PANEL_LAYER_CAP),
    };
  // Failed reads follow matches so they never take a match's slot.
  const hasRows = (list) =>
    list.items.length || list.beyond.length || list.overhead?.items.length;
  const matches = lists.filter(hasRows);
  const listed = new Set(lists.map((list) => list.layerId));
  const all = [
    ...matches,
    ...lists.filter((list) => !hasRows(list) && list.status === 'unavailable'),
    // A search the lists did not read (sky only) still names an
    // unavailable source, as Inspect does.
    ...onRows
      .filter(
        (row) =>
          !excluded.has(row.id) &&
          !listed.has(row.id) &&
          presentLayerRow(row).tone === 'unavailable',
      )
      .map((row) => ({
        layerId: row.id,
        layerName: text(row.name),
        status: 'unavailable',
        scope: null,
        count: null,
        items: [],
        beyond: [],
      })),
  ];
  return {
    lists: all.slice(0, PANEL_LAYER_CAP),
    omitted: Math.max(0, all.length - PANEL_LAYER_CAP),
  };
}

/** Capped rows from the dedicated lists, with radio names kept in the browser. */
function inspectorListMatches(cards, query) {
  const matches = {};
  for (const [list, layerId] of [
    ['cameras', 'cctv'],
    ['radio', 'radio'],
  ]) {
    const current = cards.inspectorLists?.[list];
    if (!current) continue;
    if (current.state === 'loading' || current.state === 'failed') {
      matches[list] = {
        status: current.state === 'loading' ? 'pending' : 'unavailable',
        count: null,
        items: [],
      };
      continue;
    }
    if (query && !current.count) continue;
    matches[list] = {
      count: current.count,
      ...(list === 'cameras' && {
        scope: current.scope,
        loadedCount: current.loadedCount,
        ...(current.near && {
          near: {
            name: text(current.near.name),
            lat: round(current.near.lat, 4),
            lon: round(current.near.lon, 4),
            radiusKm: round(current.near.radiusKm),
          },
        }),
      }),
      items: current.items.slice(0, PANEL_LIST_CAP).map((row) => ({
        layerId,
        id: text(row.id),
        ...(list === 'cameras' && {
          title: text(row.title) ?? text(row.id),
          distanceKm: round(row.distanceKm),
          inView: row.inView,
        }),
      })),
    };
  }
  return matches;
}

/** One mission as the roster export lists it. */
const rosterRow = (entry, upcoming) => ({
  upcoming,
  id: entry.id === undefined ? null : String(entry.id),
  title: text(entry.label),
  date: text(entry.date),
});

/**
 * The missions roster as the panel lists it, capped, with its feed state,
 * and whether the list is folded or on a later page, as `layerList` says for
 * a layer card.
 */
function missionRoster(missions, now, query = '', tone = null) {
  const onScreen = cardShown('space-missions');
  const entries = missions?.roster?.entries;
  if (!missions?.enabled || !Array.isArray(entries)) return null;
  const shown = query
    ? entries.filter((entry) =>
        matchesNeedle(query, ...missionSearchFields(entry)),
      )
    : entries;
  // A catalog in trouble says so; with nothing in, its count is not known.
  const troubled = feedTroubled(tone);
  return {
    status: troubled ? tone : 'ok',
    count: troubled && !entries.length ? null : shown.length,
    entries: missionsByTime(shown, now, PANEL_LIST_CAP).map(
      ({ entry, upcoming }) => rosterRow(entry, upcoming),
    ),
    ...(onScreen?.folded && { folded: true }),
    ...(onScreen &&
      !onScreen.folded &&
      onScreen.page > 0 &&
      onScreen.rows?.length && {
        page: {
          number: onScreen.page + 1,
          of: onScreen.pages,
          items: onScreen.rows
            .slice(0, PANEL_LIST_CAP)
            .map((entry) => rosterRow(entry, missionIsUpcoming(entry, now))),
        },
      }),
  };
}

export const PANEL_MAX_BYTES = 6000;

/** Leave room for the selected entity and scene in the typed-chat result. */
export function fitPanel(panel, maxBytes = PANEL_MAX_BYTES) {
  const fits = () => jsonBytes(panel) <= maxBytes;
  if (fits()) return panel;
  panel.truncated = true;
  const details = panel.conditions ?? panel.view;
  const groups = details?.nearby ?? details?.layers ?? [];
  for (const group of [...groups].reverse()) {
    if (!group.beyond?.length) continue;
    group.beyond = [];
    if (fits()) return panel;
  }
  if (details?.hazards)
    details.hazards.rows = details.hazards.rows.slice(0, PANEL_LIST_CAP);
  for (const filter of details?.filters ?? []) {
    if (filter.outside) filter.outside.nearest = [];
  }
  if (fits()) return panel;
  for (const limit of [2, 1]) {
    for (const group of [...groups].reverse()) {
      if (!group.items) continue;
      group.items = group.items.slice(0, limit);
      if (group.overhead)
        group.overhead.items = group.overhead.items.slice(0, limit);
      if (fits()) return panel;
    }
  }
  // The rows on a card's page go last: the user sees them. An emptied page
  // says how many it held.
  for (const group of [...groups].reverse()) {
    const { page } = group;
    const held = page
      ? page.items.length +
        (page.overhead?.length ?? 0) +
        (page.beyond?.length ?? 0) +
        (page.filteredOut?.length ?? 0)
      : 0;
    if (!held) continue;
    group.page = {
      number: page.number,
      of: page.of,
      items: [],
      itemsOmitted: held,
    };
    if (fits()) return panel;
  }
  if (panel.item?.facts) {
    panel.item.facts = panel.item.facts.slice(0, 6);
    panel.item.description = null;
  }
  for (const state of [
    ...(details?.layerStates ?? []),
    ...(details?.fields ?? []),
    ...groups,
  ])
    if (state.summary) state.summary.items = [];
  for (const side of ['arriving', 'departing']) {
    const figure = panel.item?.airportTraffic?.[side];
    if (figure?.flights) figure.flights = figure.flights.slice(0, 1);
  }
  if (panel.item?.airportTraffic?.otherFlights)
    panel.item.airportTraffic.otherFlights =
      panel.item.airportTraffic.otherFlights.slice(0, 1);
  if (panel.mission?.stages) {
    panel.mission.stages = panel.mission.stages.slice(0, 2);
    panel.mission.payloads = panel.mission.payloads.slice(0, 2);
  }
  if (fits()) return panel;
  for (let i = groups.length - 1; i >= 0; i--) {
    const { items, beyond, overhead, classes, ...rest } = groups[i];
    groups[i] = {
      ...rest,
      ...(overhead?.count > 0 && { overhead: { count: overhead.count } }),
    };
    if (fits()) return panel;
  }
  // Long filter parameters, warnings or multibyte field values can fill the
  // budget on their own. Keep the panel subject even in that case.
  for (const key of [
    'alerts',
    'filters',
    'layerStates',
    'fields',
    'imagery',
    'countTiles',
    'hazards',
    'cameras',
    'radio',
    'missions',
  ]) {
    if (details && key in details) delete details[key];
    delete details?.[`${key}Omitted`];
    if (key === 'fields') delete details?.fieldsAt;
    if (fits()) return panel;
  }
  const subject = panel.item ?? panel.mission;
  const summary = {
    shows: panel.shows,
    searchActive: panel.searchActive === true,
    truncated: true,
  };
  if (subject)
    summary[panel.shows] = { id: text(subject.id), title: text(subject.title) };
  else if (panel.view) summary.view = { center: panel.view.center };
  return summary;
}

/** Whether the open card's position is withheld: by the store, or because a Contacts subject is not confirmed. */
const positionWithheld = (cards) =>
  cards?.locationWithheld === true ||
  subjectUnconfirmed(cards, cards?.card?.layerId, cards?.card?.identity?.id);

/** The open card's position as the panel may share it: null while withheld. */
export function sharedLocation(cards) {
  return positionWithheld(cards) ? null : assistantLocation(cards?.card);
}

/** Public positions may move during a read; limited positions must stay in the same cell. */
export function sameShared(a, b) {
  if (!a || !b) return a === b;
  if (Boolean(a.approximateCellCenter) !== Boolean(b.approximateCellCenter))
    return false;
  const first = a.approximateCellCenter ?? a;
  const last = b.approximateCellCenter ?? b;
  if (first.roundedToDegrees !== last.roundedToDegrees) return false;
  return (
    (!a.approximateCellCenter && !first.roundedToDegrees) ||
    (first.lat === last.lat && first.lon === last.lon)
  );
}

/**
 * Read what the Context panel shows now.
 * @param {object} cards The entity card store.
 * @param {{missions?: object|null, counts?: object|null,
 *   smart?: {autoRank: (id: string) => number}|null, lastLoaded?: object,
 *   radiusKm?: number, hazards?: Function, waitMs?: number, now?: number, ready?: Promise<unknown>}} [options]
 */
export async function readPanelContext(cards, options = {}) {
  const panel = await buildPanelContext(cards, options);
  if (panel.shows === 'changed' || panel.shows === 'hidden') return panel;
  const rows = sightingRows(panel);
  if (!rows.length) return panel;
  // Each exported sighting must still stand where its row was ranked from
  // once the caller's scene read settles.
  if (options.ready) await options.ready;
  const live = new Map(
    safe(
      () => cards.layerModule('wildlife-sightings').getAnalystRecords(),
      [],
    ).map((record) => [String(record.id), record]),
  );
  const moved = rows.some((row) => {
    const from = rankedFrom.get(row);
    const now = live.get(String(row.id));
    return (
      !from ||
      !now ||
      now.positionUnconfirmed ||
      now.locationWithheld ||
      !Number.isFinite(now.lat) ||
      !Number.isFinite(now.lon) ||
      from.lat !== now.lat ||
      from.lon !== now.lon ||
      from.obscured !== (now.obscured === true) ||
      from.source !== now.source
    );
  });
  return moved
    ? { shows: 'changed', searchActive: panel.searchActive === true }
    : panel;
}

/** The Wildlife rows a panel exports. */
function sightingRows(panel) {
  const details = panel.conditions ?? panel.view;
  return [
    ...(details?.alerts ?? []),
    ...(details?.nearby ?? details?.layers ?? []).flatMap((group) => [
      ...(group.items ?? []),
      ...(group.beyond ?? []),
      ...(group.overhead?.items ?? []),
      ...(group.page?.items ?? []),
      ...(group.page?.overhead ?? []),
      ...(group.page?.beyond ?? []),
    ]),
  ].filter((row) => row.layerId === 'wildlife-sightings');
}

async function buildPanelContext(cards, options) {
  if (!cards) return { shows: 'nothing' };
  if (!cards.panelSurface || cards.panelSurface === 'hidden')
    return { shows: 'hidden' };
  const {
    missions = null,
    counts = null,
    smart = null,
    lastLoaded = lastLoadedCounts,
    radiusKm = contextRadiusKm.value,
    query = contextNeedle.value,
    hazards = hazardReadNear,
    waitMs = PANEL_READ_WAIT_MS,
    now = Date.now(),
  } = options;
  // A search changed during the read invalidates what it narrowed; a
  // caller-supplied query is never compared.
  const ownQuery = options.query === undefined;
  const searchMoved = () => ownQuery && contextNeedle.value !== query;
  const reads = { radiusKm, hazards, waitMs, query };
  const searchActive = Boolean(query);
  const surface = cards.panelSurface;
  const mission = surface === 'mission' ? missions?.mission : null;
  const itemShown = surface === 'item';
  let refreshFailed = false;
  if (itemShown && cards.card) {
    try {
      cards.refresh?.({ forAction: true });
    } catch {
      refreshFailed = true;
    }
  }
  const card = itemShown ? cards.card : null;
  if (mission) {
    const facts = missionFacts(mission, query);
    const positioned = Number.isFinite(facts.lat) && Number.isFinite(facts.lon);
    const conditions = positioned
      ? await conditionsAt(
          cards,
          {
            lat: facts.lat,
            lon: facts.lon,
            excludeKey: `${MISSIONS_LAYER}:${facts.id}`,
            ownLayer: MISSIONS_LAYER,
            pointWeather: false,
            // The mission card's Nearby reads the pad with the card's cache and limits.
            cardRead: true,
          },
          reads,
        )
      : null;
    if (!cards.panelSurface || cards.panelSurface === 'hidden')
      return { shows: 'hidden' };
    // A mission change invalidates its conditions.
    if (
      searchMoved() ||
      cards.panelSurface !== surface ||
      !missions?.enabled ||
      missions.mission?.id !== mission.id
    )
      return { shows: 'changed', searchActive };
    return fitPanel({
      shows: 'mission',
      searchActive,
      ...(conditions?.nearbyOmitted > 0 && { truncated: true }),
      mission: facts,
      conditions,
    });
  }
  if (card) {
    const withheldAtStart = positionWithheld(cards);
    const changed = () =>
      cards.card?.key !== card.key || cards.panelSurface !== 'item';
    const shared = refreshFailed ? null : sharedLocation(cards);
    const locationHidden = () =>
      cards.locationWithheld === true ||
      changed() ||
      !sameShared(
        shared,
        safe(() => assistantLocation(cards.card)),
      );
    const shownAt =
      shared?.approximateCellCenter ??
      (shared && { lat: shared.lat, lon: shared.lon });
    const ownLayer = card.place?.layer || card.layerId || '';
    const swathKm =
      ownLayer === 'satellites' && card.kind === 'satellite'
        ? finite(
            safe(() => cards.satellite(card.identity?.id))?.sensor?.swathKm,
          )
        : null;
    const conditions = shared
      ? await conditionsAt(
          cards,
          {
            lat: card.lat,
            lon: card.lon,
            shownAt,
            locationHidden,
            weatherOnly:
              card.layerId === PLACE_LAYER &&
              cards.fromPin === true &&
              !card.place?.layer,
            pointWeather:
              !query && (card.layerId === PLACE_LAYER || !card.moving),
            ownLayer,
            swathKm,
            excludeKey: card.key || '',
            approximate: approximatePosition(card),
            anchorAltitudeM: overheadAnchorAltitudeM(card),
            // A picked spot is read at the point it shares; it shares the
            // card's kept answer only when that is the same point.
            cardRead:
              !approximatePosition(card) &&
              (!pickedByPosition(card) ||
                (shownAt?.lat === card.lat && shownAt?.lon === card.lon)),
          },
          reads,
        )
      : null;
    if (changed() || searchMoved()) return { shows: 'changed', searchActive };
    const withheld = withheldAtStart || positionWithheld(cards);
    const sharedNow = withheld || refreshFailed ? null : sharedLocation(cards);
    const sameLocation = sameShared(shared, sharedNow);
    const shownConditions = withheld || !sameLocation ? null : conditions;
    return fitPanel({
      shows: 'item',
      searchActive,
      ...(shownConditions?.nearbyOmitted > 0 && { truncated: true }),
      item: itemFacts(cards, cards.card, {
        shared: sameLocation ? shared : sharedNow,
        withheld,
        now,
        query,
      }),
      conditions: shownConditions,
    });
  }
  const center = cards.view?.center;
  const published = cards.viewWeather;
  const anyOn = inspectorHasLayers(
    cards.inspectorRows ?? cards.allLayers(),
    missions?.enabled,
  );
  // As in Inspect: what is read at the view's centre shows only while the
  // last stop's tier has it too.
  const tiers = [cards.scopeTier, cards.settledTier ?? cards.scopeTier];
  const atGlobe = tiers.some((tier) => tier?.globe);
  const hideWeather =
    query ||
    published?.failed ||
    !cards.scopeTier ||
    atGlobe ||
    (anyOn && !tiers.every((tier) => showsPointWeather(tier)));
  // Every layer Inspect shows, on its first load too.
  const onRows = cards.allLayers().filter(rowOn);
  const fieldCenter = (cards.settledView ?? cards.view)?.center;
  // Fields are read at the settled centre, as Inspect reads them; a point
  // outside a layer's coverage says why, as Inspect's tile does.
  const allFields =
    fieldCenter && !query && !atGlobe
      ? fieldValues(cards, fieldCenter.lat, fieldCenter.lon, {
          rows: onRows,
          omitOutsideCoverage: false,
        })
      : [];
  const fields = allFields.slice(0, PANEL_LAYER_CAP).map((field) => {
    const summary = areaSummary(cards, field.layerId);
    return summary ? { ...field, summary } : field;
  });
  const fieldsOmitted = allFields.length - fields.length;
  const { states, omitted: statesOmitted } = query
    ? { states: [], omitted: 0 }
    : layerStates(cards, onRows, allFields, Boolean(missions?.enabled), now);
  const { lists: layers, omitted } = viewLists(
    cards,
    onRows,
    Boolean(missions?.enabled),
    query,
    counts,
    smart,
    now,
  );
  const missionsRow = (cards.inspectorRows || []).find(
    (row) => row.id === MISSIONS_LAYER && row.enabled,
  );
  return fitPanel({
    shows: 'view',
    searchActive,
    ...((omitted > 0 || fieldsOmitted > 0 || statesOmitted > 0) && {
      truncated: true,
    }),
    view: {
      center: center
        ? { lat: round(center.lat, 5), lon: round(center.lon, 5) }
        : null,
      countTiles: searchActive
        ? []
        : countTiles(cards, counts, lastLoaded, smart, now),
      // A refresh keeps the reading Inspect still shows.
      weather: hideWeather
        ? { status: 'hidden' }
        : published?.reading
          ? {
              ...weatherValues(published),
              ...(published.pending && { refreshing: true }),
            }
          : published?.pending
            ? { status: 'pending' }
            : weatherValues(published),
      fields,
      ...(fieldsOmitted > 0 && { fieldsOmitted }),
      // The days Recent Imagery draws, whenever Inspect shows its section.
      ...(imageryInInspect.value && { imagery: imageryShown(cards) }),
      ...(fields.length && {
        fieldsAt: {
          lat: round(fieldCenter.lat, 5),
          lon: round(fieldCenter.lon, 5),
        },
      }),
      layerStates: states,
      ...(statesOmitted > 0 && { layerStatesOmitted: statesOmitted }),
      layers,
      ...(omitted > 0 && { layersOmitted: omitted }),
      ...inspectorListMatches(cards, query),
      filters: layerFilters(cards, onRows, query ? null : center),
      missions: missionRoster(
        missions,
        now,
        query,
        missionsRow ? presentLayerRow(missionsRow).tone : null,
      ),
    },
  });
}
