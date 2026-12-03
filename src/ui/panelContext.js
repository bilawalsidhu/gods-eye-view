import { missionsByTime } from '../data/missionsByTime.js';
import { greatCircleKm } from '../geoDistance.js';
import { parseNearPointId } from '../layers/streetLevel/photos.js';
import { parseCoordinateQuery } from '../search/coordinateParser.js';
import { assistantLocation } from './assistantLocation.js';
import { t } from '../i18n/index.js';
import {
  cameraCardFields,
  cardFilter,
  missionCardFacts,
  satelliteCardFacts,
} from './entityCardFacts.js';
import { fieldReading } from './fieldReading.js';
import { shownLayerName } from './layerNames.js';
import {
  overheadAnchorAltitudeM,
  PLACE_LAYER,
  spotCoordinates,
} from './placeCard.js';
import {
  cardScopeRank,
  isOverheadAircraftLayer,
  isOverheadLayer,
  overheadFold,
} from './inspectorOverhead.js';
import {
  contextNeedle,
  matchesMissionSearch,
  matchesNeedle,
} from './contextSearch.js';
import { approximatePosition } from './distanceText.js';
import { contextRadiusKm, overheadRangeKm } from './contextRadius.js';
import { lastLoadedCounts } from './contextLists.js';
import {
  countLayerRank,
  selectCountTiles,
  usesLoadedCount,
} from './layerCounts.js';
import {
  CONTEXT_EXEMPT,
  layerKindOf,
  inspectorFeedLabel,
  inspectorHasLayers,
  MISSIONS_LAYER,
  presentLayerRow,
  showsPointWeather,
} from './layerRowState.js';
import {
  hazardReadNear,
  HAZARD_LAYERS,
  SATELLITE_NEARBY_LAYERS,
  weatherLook,
} from './spotConditions.js';
import {
  CARD_WEATHER_FRESH_MS,
  readPointWeather,
  weatherPoint,
} from './viewWeather.js';
import {
  aircraftOverheadView,
  composeNearbyRows,
  composeViewRows,
  emptyFeedState,
  factLabel,
  factValue,
  inspectorScope,
  viewMeasure,
  sayWords,
  supportsLocalScopes,
} from './stores/entityCard.js';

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
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const shown = String(value).replace(/\s+/g, ' ').trim();
  if (!shown) return null;
  return shown.length > cap ? `${shown.slice(0, cap - 1)}…` : shown;
}

const finite = (value) => (Number.isFinite(value) ? value : null);
const round = (value, digits = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

/** A read's answer, or `fallback` when it takes longer than `waitMs`. */
async function within(promise, waitMs, fallback) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => fallback),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), waitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function safe(read, fallback = null) {
  try {
    return read() ?? fallback;
  } catch {
    return fallback;
  }
}

/** A shared Street Level coverage id keeps its provider and sequence. */
function shareableId(layerId, id) {
  if (id == null) return null;
  const value = String(id);
  const near = layerId === 'street-level' ? parseNearPointId(value) : null;
  return near
    ? ['near', near.providerId, near.sequenceId].filter(Boolean).join(':')
    : value;
}

/** A list row with its shareable identity, title and distance. */
function shareableRows(rows, approximate, toRow) {
  return rows
    .filter(({ identity }) => {
      const record = identity?.record;
      return !(record?.positionUnconfirmed || record?.locationWithheld);
    })
    .slice(0, PANEL_LIST_CAP)
    .map((row) => toRow(row, approximate));
}

function listRow(row, approximate = false) {
  const identity = row?.identity;
  return {
    title: text(row?.title) ?? text(identity?.label),
    distanceKm: round(row?.distanceKm),
    ...((approximate || approximatePosition(identity?.record)) && {
      approximate: true,
    }),
    layerId: identity?.layerId ?? null,
    id: shareableId(identity?.layerId, identity?.id),
  };
}

/**
 * One layer's list as the panel's layer card holds it: the count in its
 * scope, the nearest rows, and the rows past the scope (with what the layer
 * loaded before, nearest first, when its own rows are few).
 */
function layerList(cards, group, center, options = {}) {
  const {
    excludeKey = '',
    radiusKm = null,
    remembers = true,
    approximate = false,
    satellite = false,
    view = null,
    toRow,
  } = options;
  const module = safe(() => cards.layerModule(group.layerId));
  const base = satellite
    ? {
        ...group,
        beyond: (group.beyond ?? []).slice(
          0,
          Math.max(0, PANEL_LIST_CAP - (group.count ?? 0)),
        ),
      }
    : group;
  const nearby = (recall) =>
    composeNearbyRows(module, base, {
      center,
      radiusKm,
      pageSize: PANEL_LIST_CAP,
      remembers: recall,
      excludeKey,
    });
  const { rows, beyond, count, fallback } = view
    ? (safe(
        () =>
          composeViewRows(module, group.layerId, group, {
            count: group.count,
            scope: group.scope,
            center,
            globe: view.globe,
            measure: viewMeasure(view.where, view.globe),
            remembers,
          }),
        null,
      ) ?? nearby(false))
    : (safe(
        () => nearby(remembers && Number.isFinite(radiusKm) && center),
        null,
      ) ?? nearby(false));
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
  return {
    layerId: group.layerId,
    layerName: text(group.layerName),
    status,
    scope: fold.overheadOnly
      ? 'overhead'
      : fallback
        ? 'none'
        : group.scope || null,
    count:
      status === 'ok' && (!fallback || fold.overheadOnly)
        ? finite(fold.count)
        : null,
    ...(status === 'ok' &&
      group.overhead?.count > 0 && {
        overhead: {
          count: finite(group.overhead.count),
          items: shareableRows(group.overhead.items || [], approximate, toRow),
        },
      }),
    items: shareableRows(rows, approximate, toRow),
    beyond: shareableRows(beyond, approximate, toRow),
  };
}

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
  const allFacts = [
    ...(Array.isArray(card.facts) ? card.facts : []),
    ...satelliteCardFacts(satellite),
    ...cameraFacts,
    ...tiles.map(({ label, number }) => ({ label, value: number })),
  ];
  const publicFacts =
    card.layerId === 'street-level'
      ? allFacts.filter(
          (fact) => !['still', 'externalUrl'].includes(fact.field),
        )
      : allFacts;
  const kept = omitText
    ? publicFacts.filter((fact) =>
        storeOnly
          ? STORE_FACT_FIELDS.has(fact?.field)
          : !String(fact?.field ?? '').startsWith('details:'),
      )
    : publicFacts;
  const byPosition =
    card.layerId === PLACE_LAYER &&
    !card.place?.airport &&
    !card.place?.missionId;
  const placeId =
    byPosition && Number.isFinite(shared?.lat) && Number.isFinite(shared?.lon)
      ? `${shared.lat},${shared.lon}`
      : null;
  const facts = kept
    .filter(
      (fact) =>
        !query ||
        matchesNeedle(
          query,
          factLabel(fact),
          factValue(fact),
          fact?.value,
          fact?.label,
        ),
    )
    .map((fact) => ({
      label: text(factLabel(fact)),
      value: text(factValue(fact)),
    }))
    .filter((fact) => fact.label && fact.value)
    .slice(0, PANEL_FACT_CAP);
  const rawId =
    card.identity?.id === undefined ? null : String(card.identity.id);
  const exportedId = shareableId(card.layerId, rawId);
  const item = {
    key: byPosition
      ? placeId && `${PLACE_LAYER}:${placeId}`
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
    observedAgeMs:
      observedAt !== null
        ? Math.max(0, now - observedAt)
        : lost
          ? null
          : finite(card.observedAgeMs),
    ...(lost && { lost: true }),
    facts,
    warnings: (card.warnings || []).map((value) => text(value)).filter(Boolean),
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
  if (!query && card.layerId === 'earthquakes') {
    const record = safe(() =>
      cards.layerModule('earthquakes')?.getContextRecord?.(id),
    );
    if (record) {
      const shown = record.presentation ?? {};
      item.quake = {
        magnitude: finite(record.magnitude),
        severity: text(shown.severity),
        depthKm: finite(record.depthKm),
        depthBand: text(shown.depthBand),
        timeMs: finite(record.timeMs),
        link: text(shown.link, 300),
        source: 'USGS',
      };
    }
  }
  if (!query && card.layerId === 'local-firms') {
    const record = safe(() =>
      cards.layerModule('local-firms')?.getContextRecord?.(id),
    );
    if (record) {
      const shown = record.presentation ?? {};
      item.fire = {
        frpMw: finite(record.frp),
        confidence: finite(
          shown.numericConfidence === undefined && record.sensor === 'MODIS'
            ? record.confidence
            : shown.numericConfidence,
        ),
        confidenceWord: text(shown.confidenceWord),
        satellite: text(record.satellite),
        sensor: text(record.sensor),
        detectedAtMs: finite(record.acqTime),
      };
    }
  }
  return item;
}

/** The selected mission's card facts. */
function missionFacts(mission, query) {
  const match = (label, ...values) =>
    !query || matchesNeedle(query, t(label), ...values);
  const facts = Object.fromEntries(
    missionCardFacts(mission).map(({ field, label, value }) => [
      field,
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
      .filter((s) =>
        match(
          'STAGE',
          s?.name,
          s?.status,
          s?.detail,
          s?.destination,
          s?.position,
        ),
      )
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
      .filter((p) =>
        match('PAYLOAD', p?.name, p?.type, p?.detail, p?.destination),
      )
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

/**
 * Field layers read at a point (wind, GNSS, imagery, air quality): each
 * value with where it comes from and whether it is a model estimate.
 */
function fieldValues(cards, lat, lon, ownLayer = '', query = '') {
  return safe(() => cards.liveLayers(), [])
    .filter((row) => !CONTEXT_EXEMPT.includes(row.id) && row.id !== ownLayer)
    .flatMap((row) => {
      let found;
      try {
        found = cards.valueAt(row.id, lat, lon);
      } catch {
        found = { readFailed: true };
      }
      if (found === undefined) return [];
      if (found?.outsideCoverage === true) return [];
      const { tone } = presentLayerRow(row);
      if (query) {
        const reading = fieldReading(
          found,
          { id: row.id, tone, toneText: inspectorFeedLabel(tone) },
          { emptyValue: t('No reading here'), omitOutsideCoverage: true },
        );
        if (
          !reading ||
          !matchesNeedle(
            query,
            shownLayerName(row.name, row.id),
            reading.value,
            reading.detail,
          )
        )
          return [];
      }
      const modelled = FORECAST_FIELDS.has(row.id) || found?.model === true;
      const status =
        found?.pending === true || (found === null && tone === 'loading')
          ? 'pending'
          : found?.readFailed ||
              (found === null && ['unavailable', 'degraded'].includes(tone))
            ? 'unavailable'
            : found?.value
              ? 'ok'
              : 'none';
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
          stale: found?.stale === true,
          modelEstimate: modelled,
          source: text(found?.credit) || text(row.source) || null,
        },
      ];
    })
    .slice(0, PANEL_LAYER_CAP);
}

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
function layerFilters(cards, at, ownLayer = '') {
  return safe(() => cards.liveLayers(), []).flatMap((row) => {
    const module = safe(() => cards.layerModule(row.id));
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
        ? safe(
            () => module.getFilteredOutNearest(at.lat, at.lon, PANEL_LIST_CAP),
            null,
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
                .map((fire) => ({
                  id: text(fire.id),
                  key: text(fire.key),
                  frpMw: finite(fire.frp),
                  distanceKm: round(fire.distanceKm),
                })),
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
    readAt,
    swathKm,
    approximate = false,
    locationHidden,
    pointWeather = true,
    weatherOnly = false,
    anchorAltitudeM = 0,
  },
  { radiusKm, hazards, waitMs, query, toRow },
) {
  const here = readAt ?? { lat, lon };
  const satellite = ownLayer === 'satellites';
  const listRadiusKm = swathKm > 0 ? swathKm / 2 : radiusKm;
  const firesOn = safe(() => cards.liveLayers(), []).some(
    (row) => row.id === 'local-firms',
  );
  const asking = new AbortController();
  const point = weatherPoint({ lat, lon });
  const known = cards.cardWeather?.point === point ? cards.cardWeather : null;
  const fresh =
    known?.reading && Date.now() - known.readAt < CARD_WEATHER_FRESH_MS;
  const weatherRead = !pointWeather
    ? null
    : fresh
      ? known
      : known?.inFlight
        ? within(known.inFlight, waitMs, null)
        : known?.retryAt > Date.now()
          ? null
          : within(
              readPointWeather(
                (signal) =>
                  cards.readWeather(lat, lon, { exactPoint: true, signal }),
                point,
                asking.signal,
              ),
              waitMs,
              null,
            );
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
  const scoped =
    query || satellite
      ? []
      : safe(() => cards.liveLayers(), [])
          .filter(
            (row) =>
              supportsLocalScopes(row.id) || isOverheadAircraftLayer(row.id),
          )
          .map((row) => {
            const group = safe(
              () =>
                cards.inspectorGroup?.(row.id, listRadiusKm, {
                  row,
                  anchor: {
                    lat: here.lat,
                    lon: here.lon,
                    altitudeM: anchorAltitudeM,
                  },
                  excludeKey: row.id === ownLayer ? excludeKey : '',
                  limit: PANEL_LIST_CAP,
                  beyond: PANEL_LIST_CAP,
                  overheadRadius: overheadRangeKm.value,
                  cache: false,
                }),
              null,
            );
            return group && { ...group, layerId: row.id, layerName: row.name };
          })
          .filter(Boolean);
  const scopedIds = scoped.map((group) => group.layerId);
  const lists = [
    ...scoped,
    ...safe(
      () =>
        cards.nearbyLayers(here.lat, here.lon, {
          radiusKm: listRadiusKm,
          query,
          limit: query ? 12 : PANEL_LIST_CAP,
          beyond: query ? 0 : PANEL_LIST_CAP,
          beyondLayers: satellite ? SATELLITE_NEARBY_LAYERS : null,
          excludeKey,
          excludeLayers: ['radio', ...scopedIds],
          closestFlights: !(query || satellite),
        }),
      [],
    ),
  ];
  const ordered = [
    ...lists.filter((list) => list.layerId === ownLayer),
    ...lists.filter((list) => list.layerId !== ownLayer),
  ];
  const [weather, found] = await Promise.all([weatherRead, hazardRead]);
  // A weather read still running past the wait is not needed any more.
  asking.abort();
  if (locationHidden?.()) return null;
  const liveRows = safe(() => cards.liveLayers(), []);
  const stillOn = new Set(liveRows.map((row) => row.id));
  const firesStillOn = stillOn.has(HAZARD_LAYERS.hotspots);
  const allLayers = query ? safe(() => cards.allLayers(), []) : [];
  const hazardName = (kind) => {
    const row = allLayers.find((layer) => layer.id === HAZARD_LAYERS[kind]);
    return row ? shownLayerName(row.name, row.id) : null;
  };
  const participating = [
    'quake',
    'storm',
    'wildfire',
    ...(firesStillOn ? ['hotspots'] : []),
  ];
  const unavailable = (found?.failed || []).filter((kind) =>
    participating.includes(kind),
  );
  return {
    at: shownAt ?? { lat: round(lat, 5), lon: round(lon, 5) },
    radiusKm: listRadiusKm,
    ...(swathKm > 0 && { swathKm }),
    hazardRadiusKm: radiusKm,
    ...(approximate && { approximate: true }),
    weather: pointWeather ? weatherValues(weather) : null,
    fields: fieldValues(cards, here.lat, here.lon, ownLayer, query),
    hazards: found
      ? {
          status:
            unavailable.length === participating.length ? 'unavailable' : 'ok',
          rows: (found.rows || [])
            .filter((row) => row.kind !== 'hotspots' || firesStillOn)
            .filter((row) =>
              matchesNeedle(query, row.title, row.detail, hazardName(row.kind)),
            )
            .slice(0, PANEL_LIST_CAP * 2)
            .map((row) => ({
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
      : { status: UNKNOWN, rows: [], unavailable: [] },
    nearby: ordered
      .filter((group) => stillOn.has(group.layerId))
      .map((group) => {
        // The card's scoped reader names an empty layer by its feed state.
        const feed =
          !(query || satellite) &&
          !scopedIds.includes(group.layerId) &&
          !group.items?.length &&
          (supportsLocalScopes(group.layerId) ||
            isOverheadAircraftLayer(group.layerId))
            ? emptyFeedState(
                liveRows.find((row) => row.id === group.layerId)?.stats,
              )
            : null;
        return layerList(cards, feed ? { ...group, ...feed } : group, here, {
          toRow,
          excludeKey,
          radiusKm: listRadiusKm,
          satellite,
          approximate,
          remembers:
            !query &&
            (!satellite || SATELLITE_NEARBY_LAYERS.includes(group.layerId)),
        });
      })
      .filter(
        (list) =>
          list.items.length ||
          list.beyond.length ||
          list.overhead?.count ||
          (!(query || satellite) &&
            (list.layerId === 'flights' ||
              (list.status !== 'ok' &&
                (supportsLocalScopes(list.layerId) ||
                  isOverheadAircraftLayer(list.layerId))))),
      )
      .slice(0, PANEL_LAYER_CAP),
    filters: layerFilters(cards, query ? null : here, ownLayer),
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
      .slice(0, PANEL_LIST_CAP)
      .map((alert) => ({
        ...toRow(alert, approximate),
        title: text(sayWords(alert.titleWords, alert.title)),
        text: text(sayWords(alert.words, alert.text)),
      })),
  };
}

/**
 * The count tiles: a worldwide count from the provider when there is one,
 * else what the layer has loaded, else the last loaded count kept for a
 * layer that is off, each with its scope and age.
 */
function countTiles(cards, counts, lastLoaded, now) {
  if (cards.card) return [];
  return selectCountTiles(cards.inspectorRows || [], {
    worldwide: counts?.state?.counts || {},
    recent: (id, at) => lastLoaded?.recent?.(id, at),
    now,
    toneOf: (row) => presentLayerRow(row).tone,
    kindOf: (id) => layerKindOf(safe(() => cards.layerModule(id))),
  }).map(({ id, row, count, at, worldwide, on, pending }) => ({
    layerId: id,
    layerName: text(row.name),
    count,
    scope: worldwide ? 'worldwide' : 'loaded',
    layerOn: on,
    ageMs: Number.isFinite(at) ? Math.max(0, now - at) : null,
    ...(pending && { pending: true }),
    ...(typeof row.stats?.countNoun === 'string' &&
      row.stats.countNoun && { unit: text(row.stats.countNoun) }),
  }));
}

/** The view's layer lists, as Inspect's layer cards hold them. */
function viewLists(cards, missionsOn, query, counts, toRow) {
  const where = cards.view ?? null;
  const center = where?.center;
  if (!center) return [];
  const globe = cards.scopeTier?.globe ?? false;
  const live = safe(() => cards.liveLayers(), []);
  const excluded = new Set([...CONTEXT_EXEMPT, 'cctv']);
  for (const { id } of live) {
    if (layerKindOf(safe(() => cards.layerModule(id))) !== 'items')
      excluded.add(id);
  }
  if (missionsOn) excluded.add(MISSIONS_LAYER);
  let groups;
  if (query) {
    groups = safe(
      () =>
        cards.inView({
          perLayer: 12,
          query,
          breakdown: true,
          includeEmpty: true,
          includeDrawnCoverage: true,
          viewport: true,
          excludeLayers: excluded,
        }),
      [],
    );
  } else if (safe(() => cards.readViewContextShown?.())) {
    const ids = live.map((row) => row.id).filter((id) => !excluded.has(id));
    const satellitesApart = !globe && ids.includes('satellites');
    const showRange =
      !globe &&
      cards.scopeTier?.band >= 3 &&
      live.some(
        ({ id }) =>
          isOverheadLayer(id) &&
          (id === 'satellites' || aircraftOverheadView(where)),
      );
    groups = safe(
      () =>
        cards.inspectorGroups(
          satellitesApart ? ids.filter((id) => id !== 'satellites') : ids,
          {
            list: true,
            overheadRadius: showRange ? overheadRangeKm.value : undefined,
          },
        ),
      [],
    );
    if (satellitesApart)
      groups = [
        ...groups,
        ...safe(
          () =>
            cards.nearbyLayers(center.lat, center.lon, {
              onlyLayers: ['satellites'],
              overheadRange: true,
              footprint: where.groundFootprint === false ? null : where,
              radiusKm: overheadRangeKm.value,
              breakdown: true,
              limit: PANEL_LIST_CAP,
              beyond: PANEL_LIST_CAP,
            }),
          [],
        ),
      ];
  } else {
    groups = safe(() => cards.inView({ excludeLayers: excluded }), []);
  }
  const rank = (id) => countLayerRank(id, live);
  const lists = groups
    .map((group) => {
      const list = layerList(cards, group, center, {
        toRow,
        remembers: !query,
        view: { where, globe },
      });
      const row = live.find(({ id }) => id === group.layerId);
      const tone = row ? safe(() => presentLayerRow(row).tone) : null;
      if (query && list.status !== 'unavailable') {
        if (tone === 'unavailable') return { ...list, status: 'unavailable' };
      }
      if (globe && !query) {
        const known = usesLoadedCount(group.layerId, tone)
          ? null
          : counts?.state?.counts?.[group.layerId];
        if (Number.isFinite(known?.count))
          return {
            ...list,
            count: known.count,
            scope: 'worldwide',
            status: 'ok',
            // The worldwide count stands; the loaded sample under it may not.
            ...(list.status !== 'ok' && { sampleStatus: list.status }),
          };
      }
      // Still loading with nothing in: Inspect shows … rather than 0.
      if (list.status === 'ok' && list.count === 0) {
        if (tone === 'loading')
          return { ...list, status: 'loading', count: null };
      }
      return list;
    })
    .sort(
      (a, b) =>
        cardScopeRank(a.scope, a.beyond.length) -
          cardScopeRank(b.scope, b.beyond.length) ||
        rank(a.layerId) - rank(b.layerId),
    );
  if (cards.leadLayer) {
    const lead = lists.findIndex((list) => list.layerId === cards.leadLayer);
    if (lead > 0) lists.unshift(...lists.splice(lead, 1));
  }
  if (!query) return lists.slice(0, PANEL_LAYER_CAP);
  // Failed reads follow matches so they never take a match's slot.
  const hasRows = (list) =>
    list.items.length || list.beyond.length || list.overhead?.items.length;
  return [
    ...lists.filter(hasRows),
    ...lists.filter((list) => !hasRows(list) && list.status === 'unavailable'),
  ].slice(0, PANEL_LAYER_CAP);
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

/** The missions roster as the panel lists it, capped. */
function missionRoster(missions, now, query = '') {
  const entries = missions?.roster?.entries;
  if (!missions?.enabled || !Array.isArray(entries)) return null;
  const shown = query
    ? entries.filter((entry) => matchesMissionSearch(entry, query))
    : entries;
  return {
    count: shown.length,
    entries: missionsByTime(shown, now, PANEL_LIST_CAP).map(
      ({ entry, upcoming }) => ({
        upcoming,
        id: entry.id === undefined ? null : String(entry.id),
        title: text(entry.label),
        date: text(entry.date),
      }),
    ),
  };
}

const PANEL_MAX_BYTES = 6000;
const encoder = new TextEncoder();

/** Leave room for the selected entity and scene in the typed-chat result. */
export function fitPanel(panel, maxBytes = PANEL_MAX_BYTES) {
  const fits = () => encoder.encode(JSON.stringify(panel)).length <= maxBytes;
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
  if (panel.item?.facts) {
    panel.item.facts = panel.item.facts.slice(0, 6);
    panel.item.description = null;
  }
  if (panel.mission?.stages) {
    panel.mission.stages = panel.mission.stages.slice(0, 2);
    panel.mission.payloads = panel.mission.payloads.slice(0, 2);
  }
  if (fits()) return panel;
  for (let i = groups.length - 1; i >= 0; i--) {
    const { layerId, layerName, status, scope, count, sampleStatus } =
      groups[i];
    groups[i] = {
      layerId,
      layerName,
      status,
      scope,
      count,
      ...(sampleStatus && { sampleStatus }),
    };
    if (fits()) return panel;
  }
  // Long filter parameters, warnings or multibyte field values can fill the
  // budget on their own. Keep the panel subject even in that case.
  for (const key of [
    'alerts',
    'filters',
    'fields',
    'countTiles',
    'hazards',
    'cameras',
    'radio',
    'missions',
  ]) {
    if (details && key in details) delete details[key];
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
 * @param {{missions?: object|null, counts?: object|null, lastLoaded?: object,
 *   radiusKm?: number, hazards?: Function, waitMs?: number, now?: number, ready?: Promise<unknown>}} [options]
 */
export async function readPanelContext(cards, options = {}) {
  // Lists can outlive a feed update while conditions or the caller’s scene read settles.
  const sightings = [];
  function toRow(row, approximate) {
    const identity = row.identity;
    if (identity?.layerId === 'wildlife-sightings') {
      const record = identity.record;
      sightings.push({
        id: identity.id,
        lat: identity.lat ?? record?.lat,
        lon: identity.lon ?? record?.lon,
        obscured: record?.obscured === true,
        source: record?.source,
      });
    }
    return listRow(row, approximate);
  }
  const panel = await buildPanelContext(cards, options, toRow);
  if (
    !sightings.length ||
    panel.shows === 'changed' ||
    panel.shows === 'hidden'
  )
    return panel;
  if (options.ready) await options.ready;
  const current = safe(
    () => cards.layerModule('wildlife-sightings').getAnalystRecords(),
    [],
  );
  const records = new Map(current.map((record) => [record.id, record]));
  for (const sighting of sightings) {
    const record = records.get(sighting.id);
    if (
      !record ||
      record.positionUnconfirmed ||
      record.locationWithheld ||
      !Number.isFinite(sighting.lat) ||
      !Number.isFinite(sighting.lon) ||
      record.lat !== sighting.lat ||
      record.lon !== sighting.lon ||
      (record.obscured === true) !== sighting.obscured ||
      record.source !== sighting.source
    )
      return { shows: 'changed', searchActive: panel.searchActive === true };
  }
  return panel;
}

async function buildPanelContext(cards, options, toRow) {
  if (!cards) return { shows: 'nothing' };
  if (!cards.panelSurface || cards.panelSurface === 'hidden')
    return { shows: 'hidden' };
  const {
    missions = null,
    counts = null,
    lastLoaded = lastLoadedCounts,
    radiusKm = contextRadiusKm.value,
    query = contextNeedle.value,
    hazards = hazardReadNear,
    waitMs = PANEL_READ_WAIT_MS,
    now = Date.now(),
  } = options;
  const reads = { radiusKm, hazards, waitMs, query, toRow };
  const searchActive = Boolean(query);
  const surface = cards.panelSurface;
  const mission = surface === 'mission' ? missions?.mission : null;
  const itemShown = !mission && surface === 'item';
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
          },
          reads,
        )
      : null;
    if (!cards.panelSurface || cards.panelSurface === 'hidden')
      return { shows: 'hidden' };
    // A mission change invalidates its conditions.
    if (
      cards.panelSurface !== surface ||
      !missions?.enabled ||
      missions.mission?.id !== mission.id
    )
      return { shows: 'changed', searchActive };
    return fitPanel({
      shows: 'mission',
      searchActive,
      mission: facts,
      conditions,
    });
  }
  if (card) {
    const withheldAtStart = cards.locationWithheld === true;
    const changed = () =>
      cards.card?.key !== card.key || cards.panelSurface !== 'item';
    const shared =
      withheldAtStart || refreshFailed ? null : assistantLocation(card);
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
            readAt: shownAt,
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
          },
          reads,
        )
      : null;
    if (changed()) return { shows: 'changed', searchActive };
    const withheld = withheldAtStart || cards.locationWithheld === true;
    const sharedNow =
      withheld || refreshFailed ? null : assistantLocation(cards.card);
    const sameLocation = sameShared(shared, sharedNow);
    return fitPanel({
      shows: 'item',
      searchActive,
      item: itemFacts(cards, cards.card, {
        shared: sameLocation ? shared : sharedNow,
        withheld,
        now,
        query,
      }),
      conditions: withheld || !sameLocation ? null : conditions,
    });
  }
  const center = cards.view?.center;
  const published = cards.viewWeather;
  const anyOn = inspectorHasLayers(
    cards.inspectorRows ?? safe(() => cards.allLayers(), []),
    missions?.enabled,
  );
  const hideWeather =
    query ||
    !cards.scopeTier ||
    cards.scopeTier.globe ||
    (anyOn && !showsPointWeather(cards.scopeTier));
  const fieldCenter = (cards.settledView ?? cards.view)?.center;
  return fitPanel({
    shows: 'view',
    searchActive,
    view: {
      center: center
        ? { lat: round(center.lat, 5), lon: round(center.lon, 5) }
        : null,
      countTiles: searchActive
        ? []
        : countTiles(cards, counts, lastLoaded, now),
      weather: hideWeather
        ? { status: 'hidden' }
        : published?.pending
          ? { status: 'pending' }
          : weatherValues(published),
      fields:
        fieldCenter && !query && !cards.scopeTier?.globe
          ? fieldValues(cards, fieldCenter.lat, fieldCenter.lon)
          : [],
      layers: viewLists(
        cards,
        Boolean(missions?.enabled),
        query,
        counts,
        toRow,
      ),
      ...inspectorListMatches(cards, query),
      filters: layerFilters(cards, query ? null : center),
      missions: missionRoster(missions, now, query),
    },
  });
}
