/**
 * Voice area handles: `resolve_area` and the area scopes of `analyst_query`.
 *
 * One area store per action runner holds every area a turn can name — places
 * resolved by name, landmark areas drawn "around X", and annotation outlines
 * (the draw tool's areas and voice outlines). The model gets an `areaId` and a
 * summary; the geometry stays here.
 *
 * Names resolve through the same outline ladder as `annotate_map` (bundled
 * packs, the guarded Nominatim outline route, OpenFreeMap tiles, and
 * Overpass only when an operator configured it) — see data/areaResolver.js.
 *
 * Drawing uses the annotation engine with a simplified display copy. Counting
 * always reads the stored geometry, so a simplified outline never changes a
 * count.
 *
 * @module voice/areaActions
 */

import { isolate, msg, t } from '../i18n/index.js';
import { UNNAMED_DRAWN_AREA, UNNAMED_OUTLINED_AREA } from '../ui/placeNames.js';
import {
  viewportBias,
  viewportProximity,
} from '../annotations/annotationResolver.js';
import { createAreaStore, summarizeArea } from '../data/areaStore.js';
import { findCamera } from '../render/rendererOf.js';
import { createAreaResolver, foldLatinMarks } from '../data/areaResolver.js';
import {
  circleRing,
  displayParts,
  prepareBboxArea,
} from '../data/areaGeometry.js';
import { findNaturalRegion } from '../data/naturalEarthRegions.js';
import {
  circleFromExtent,
  findApproximateStrait,
} from '../data/approximateStraits.js';
import {
  adminQueryIdentity,
  findAdminCandidates as findBundledAdminCandidates,
} from '../data/adminBoundaries.js';
import {
  GEOBOUNDARIES_CREDIT,
  NATURAL_EARTH_CREDIT,
  US_CENSUS_CREDIT,
  WOF_CREDIT,
  registerDynamicCredit,
} from '../data/dataCredits.js';
import {
  REACH_DEFAULT,
  REACH_MAX_KM,
  REACH_SPEEDS_KMH,
  cleanReach,
  reachAircraftOf,
  reachPolygons,
  reachRadiusKm,
  sameReach,
} from '../data/reachArea.js';
import { REACH_NOTE, reachTitle, reachView } from '../ui/reachText.js';
import { isUnavailableCapability } from '../sources/capability.js';
import { parseCoordinateQuery } from '../search/coordinateParser.js';
import { exactPlace } from '../search/partialMatch.js';
import { unavailablePlaceSearch } from '../search/placeSearch.js';
import {
  cardMarkId,
  drawnOption,
  isShownDrawing,
} from '../workflows/placeScope.js';

/** A spoken resolve waits this long before answering "still looking". */
const RESOLVE_BUDGET_MS = 8_000;
/** The same for a workflow's place: some city boundaries take 8 s, and a run's answer waits 25 s. */
const PLACE_BUDGET_MS = 12_000;
/** An analyst region scope waits this long (the base region-scope budget). */
const REGION_BUDGET_MS = 3_000;
/** Finding the landmark itself gives up after this. */
const AROUND_BUDGET_MS = 10_000;
/** The enclosing area gets this long before the buffer is used instead. */
const AROUND_OUTLINE_MS = 6_000;
/** Buffer radius around a landmark with no enclosing polygon. */
const AROUND_DEFAULT_RADIUS_M = 250;
const AROUND_MAX_RADIUS_M = 20_000;
/** Place-search types a city answers with, as Google's geocoder names them. */
const CITY_TYPES = new Set(['locality', 'postal_town']);
/** A city's radius when the place search gives no extent, and its bounds. */
const CITY_RADIUS_KM = 10;
const CITY_RADIUS_MIN_KM = 3;
const CITY_RADIUS_MAX_KM = 40;

/**
 * A city's radius in whole km: half the diagonal of the extent the place
 * search gave, within bounds, else CITY_RADIUS_KM.
 */
function cityRadiusKm(place) {
  const box = place?.viewport;
  const corners = [
    box?.southwest?.lat ?? box?.low?.latitude,
    box?.southwest?.lng ?? box?.low?.longitude,
    box?.northeast?.lat ?? box?.high?.latitude,
    box?.northeast?.lng ?? box?.high?.longitude,
  ];
  if (!corners.every(Number.isFinite)) return CITY_RADIUS_KM;
  const [south, west, north, east] = corners;
  const kmPerDegree = 111.32;
  const dy = (north - south) * kmPerDegree;
  const dx =
    (east - west) *
    kmPerDegree *
    Math.cos((((north + south) / 2) * Math.PI) / 180);
  const half = Math.hypot(dx, dy) / 2;
  return Math.round(
    Math.max(CITY_RADIUS_MIN_KM, Math.min(CITY_RADIUS_MAX_KM, half)),
  );
}

/** What the annotation resolver should treat a named area as. */
const ENTITY_KIND = Object.freeze({
  country: 'country',
  admin1: 'state',
  admin2: 'county',
  district: 'district',
  site: 'compound',
});

/** How each area source is named on screen. The card translates the phrases (resultDisplay). */
const SOURCE_LABELS = Object.freeze({
  'natural-earth': 'Natural Earth',
  geoboundaries: 'geoBoundaries',
  'us-census': 'US Census',
  wof: "Who's On First",
  datasf: 'DataSF',
  osm: 'OpenStreetMap',
  openfreemap: 'OpenStreetMap via OpenFreeMap',
  drawn: msg('drawn by hand'),
  annotation: msg('map outline'),
  approximate: msg('approximate outline'),
  'flight-time': msg('flight-time estimate'),
});

/** A flight time and its aircraft, for the model: "1 h 30 min there and back by helicopter". */
function spokenReach({ minutes, by, roundTrip }) {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  const time = [h && `${h} h`, (m || !h) && `${m} min`]
    .filter(Boolean)
    .join(' ');
  return `${time}${roundTrip ? ' there and back' : ''} by ${by.replace('_', ' ')}`;
}

const ADMIN_IDENTITY_LEVEL = Object.freeze({
  country: 'country',
  nation: 'country',
  province: 'admin1',
  state: 'admin1',
  region: 'admin1',
  oblast: 'admin1',
  prefecture: 'admin1',
  canton: 'admin1',
  governorate: 'admin1',
  county: 'admin2',
  district: 'admin2',
  department: 'admin2',
  zone: 'retired',
});

function administrativeIdentity(value) {
  const normalized = String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  // Forms the administrative matcher reads as one unit's name: "State of
  // Texas" is Texas at admin level 1, "USA" is United States of America.
  const named = adminQueryIdentity(value);
  if (named?.level === 'admin1')
    return {
      name: foldLatinMarks(normalized.replace(/^(?:the )?.+? of /, '')),
      level: 'admin1',
    };
  if (named?.level === 'country')
    return { name: foldLatinMarks(named.name), level: 'country' };
  const match = normalized.match(
    /\b(country|nation|province|state|region|zone|oblast|prefecture|canton|governorate|county|district|department)$/,
  );
  return {
    // Compared, never shown: "Quebec" as spoken names "Québec".
    name: foldLatinMarks(
      match ? normalized.slice(0, -match[0].length).trim() : normalized,
    ),
    level: match ? ADMIN_IDENTITY_LEVEL[match[1]] || null : null,
  };
}

/** The circle a workflow or a count gets when only coordinates name the place. */
const POINT_RADIUS_KM = 10;

/** Typed coordinates as an approximate circle, or null: a spot at sea has no outline. */
function circleAroundPoint(query) {
  const point = parseCoordinateQuery(query);
  return point
    ? {
        name: point.label,
        center: { lat: point.lat, lon: point.lon },
        radiusKm: POINT_RADIUS_KM,
        basis: 'buffer sized to the place',
      }
    : null;
}

/** Outline ladder source → area source and rung. */
function outlineOrigin(outlineSource) {
  switch (outlineSource) {
    case 'natural-earth':
    case 'geoboundaries':
    case 'us-census':
    case 'wof':
    case 'datasf':
      return { source: outlineSource, rung: 'bundled' };
    case 'openfreemap':
      return { source: 'openfreemap', rung: 'openfreemap' };
    case 'nominatim':
      return { source: 'osm', rung: 'nominatim' };
    default:
      // The base ladder's own OSM rungs run only on an operator Overpass.
      return { source: 'osm', rung: 'overpass' };
  }
}

/** Round an area for speech: "about 20,300 km²". */
export function spokenArea(km2) {
  if (!Number.isFinite(km2) || km2 <= 0) return null;
  if (km2 < 1) return `about ${Math.round(km2 * 100) / 100} km²`;
  const digits = Math.max(0, Math.floor(Math.log10(km2)) - 1);
  const rounded = Math.round(km2 / 10 ** digits) * 10 ** digits;
  return `about ${rounded.toLocaleString('en-US')} km²`;
}

const cancelledResult = () => ({
  ok: false,
  code: 'CANCELLED',
  cancelled: true,
  error: 'Superseded.',
});

/**
 * Build the runner's area services.
 * @param {object} options
 * @param {object} options.viewer
 * @param {object|null} options.annotations Annotation engine.
 * @param {object} [options.placeSearch]
 * @param {object} [options.annotationResolver] The annotation outline ladder.
 * @param {?() => ?object} [options.openCard] Context's open card: a drawn
 *   shape's own card selects that shape.
 * @param {?() => ?{lat: number, lon: number, label: string, aircraftClass: ?string}} [options.selectedAircraft]
 *   The aircraft selected on the map, for a flight-time area.
 * @param {(markId: string) => void} [options.openAreaPage] Shows a drawn
 *   area's page in Context.
 */
export function createVoiceAreas({
  viewer,
  annotations = null,
  openCard = null,
  placeSearch = unavailablePlaceSearch,
  annotationResolver = null,
  findRegion = findNaturalRegion,
  findAdminCandidates = findBundledAdminCandidates,
  findApproximateRegion = async (query) =>
    findApproximateStrait(query) ?? circleAroundPoint(query),
  resolveNamedScope = null,
  aroundOutlineMs = AROUND_OUTLINE_MS,
  selectedAircraft = () => null,
  openAreaPage = () => {},
} = {}) {
  // An area an outline on the map still refers to is never evicted: its
  // counting geometry must outlive the display copy drawn from it.
  const areaStore = createAreaStore({
    isPinned: (areaId) =>
      typeof annotations?.list === 'function' &&
      annotations.list().some((anno) => anno?.areaId === areaId),
  });

  // A flight-time area is what its mark says: its aircraft can be switched on
  // its page, and a mark kept from before a reload can be worked out again.
  const store = {
    ...areaStore,
    get size() {
      return areaStore.size;
    },
    get(areaId) {
      const stored = areaStore.get(areaId);
      const reach = annotations
        ?.list?.()
        .find((anno) => anno?.reach && anno.areaId === areaId)?.reach;
      return reach && !sameReach(stored?.meta.reach, reach)
        ? putReach(reach, areaId)
        : stored;
    },
  };

  function putReach(reach, areaId) {
    const radiusKm = reachRadiusKm(reach);
    return areaStore.put({
      geometry: reachPolygons(reach),
      name: `${spokenReach(reach)} from ${reach.place}`,
      source: 'flight-time',
      sourceId: areaId,
      approximate: true,
      meta: {
        reach,
        rung: 'flight-time',
        center: { lat: reach.lat, lon: reach.lon },
        radiusKm,
        basis: `${Math.round(radiusKm)} km at ${REACH_SPEEDS_KMH[reach.by]} km/h; no wind, climb, fuel or closed airspace`,
      },
    });
  }

  /** The ground at the centre of the view, else the camera's position. */
  function viewCenter() {
    const picked = annotationResolver?.pickWorldFromScreen?.(viewer, 0.5, 0.5);
    if (Number.isFinite(picked?.lat) && Number.isFinite(picked?.lon))
      return picked;
    const pose = findCamera(viewer)?.pose();
    return Number.isFinite(pose?.lat) && Number.isFinite(pose?.lon)
      ? { lat: pose.lat, lon: pose.lon }
      : null;
  }

  /**
   * The view a lookup starts from: its centre, its reach and the box names are
   * searched near. The camera can fly away before the lookup ends.
   */
  function lookupView() {
    const center = viewCenter();
    return (
      center && {
        ...center,
        radiusKm: viewportProximity(viewer)?.radiusKm ?? null,
        bias: viewportBias(viewer),
      }
    );
  }

  /**
   * The outline ladder for one resolved anchor, awaited with a budget.
   * Resolves the resolver's tri-state outline, or `{timeout: true}`.
   */
  async function awaitOutline(resolved, budgetMs, signal = null) {
    if (resolved?.ring && !resolved.resolveOutline) return resolved;
    if (typeof resolved?.resolveOutline !== 'function') return null;
    if (signal?.aborted) return undefined;
    let timer;
    let onAbort;
    try {
      const racers = [resolved.resolveOutline().catch(() => undefined)];
      if (Number.isFinite(budgetMs)) {
        racers.push(
          new Promise((resolveTimeout) => {
            timer = setTimeout(
              () => resolveTimeout({ timeout: true }),
              budgetMs,
            );
            timer.unref?.();
          }),
        );
      }
      if (signal) {
        racers.push(
          new Promise((resolveAbort) => {
            onAbort = () => resolveAbort(undefined);
            signal.addEventListener('abort', onAbort, { once: true });
          }),
        );
      }
      return await Promise.race(racers);
    } finally {
      clearTimeout(timer);
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * A named place through the annotation outline ladder: bundled packs near
   * the view or confirmed by the geocoder, then the guarded Nominatim
   * outline, then an operator Overpass when configured.
   */
  async function resolveNamedOutline(
    query,
    { level, levelHint, view, signal },
  ) {
    if (typeof annotationResolver?.resolveAnnotationTarget !== 'function')
      return {
        ok: false,
        code: 'AREA_UNAVAILABLE',
        retryable: false,
        error: 'Boundary lookup is unavailable here.',
      };
    let resolved;
    try {
      resolved = await annotationResolver.resolveAnnotationTarget({
        placeSearch,
        viewer,
        target: query,
        footprint: true,
        deferFootprint: true,
        entityKind: ENTITY_KIND[level || levelHint] || null,
        allowDistant: true,
        view,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      // A lookup that threw failed for now: it says nothing about the place.
      return {
        ok: false,
        code: 'AREA_UNAVAILABLE',
        retryable: true,
        error: `The boundary for "${query}" is not available right now — try again shortly.`,
      };
    }
    if (!resolved)
      return {
        ok: false,
        code: 'AREA_NOT_FOUND',
        error: `Could not find "${query}".`,
      };
    const directBundledOutline = Boolean(
      resolved?.ring &&
      !resolved.resolveOutline &&
      resolved.source === 'bundled',
    );
    const outline = await awaitOutline(resolved, Infinity, signal);
    signal?.throwIfAborted?.();
    if (!outline?.ring || outline.ring.length < 3) {
      // A lookup that failed for now is asked again; a circle kept in its
      // place would answer every later ask, too.
      const permanent = isUnavailableCapability(outline);
      const circle =
        (outline === null || permanent) &&
        naturalFeatureCircle(resolved, query, level || levelHint);
      if (circle) return circle;
      if (outline === null)
        return {
          ok: false,
          code: 'AREA_NOT_FOUND',
          error: `No boundary found for "${query}".`,
        };
      return {
        ok: false,
        code: 'AREA_UNAVAILABLE',
        retryable: !permanent,
        error: permanent
          ? `No outline source can trace "${query}" here — it stays a point.`
          : `The boundary for "${query}" is not available right now — try again shortly.`,
      };
    }
    const { source, rung } = outlineOrigin(outline.outlineSource);
    const primaryLabel =
      String(resolved.label || query)
        .split(',')[0]
        .trim() || query;
    const requestedLabel = String(query).split(',')[0].trim();
    const requestedLevel = level || levelHint || null;
    const administrativeRequest = ['country', 'admin1', 'admin2'].includes(
      requestedLevel,
    );
    const administrativeLabel =
      /\b(country|nation|province|state|region|zone|oblast|prefecture|canton|governorate|county|district|department)$/i.test(
        primaryLabel,
      );
    const sourceIdentity = String(
      outline.adminArea || (directBundledOutline ? resolved.label : ''),
    )
      .split(',')[0]
      .trim();
    const sourceLevel = String(outline.adminLevel || '').trim();
    const sourceAdmin = administrativeIdentity(sourceIdentity);
    const primaryAdmin = administrativeIdentity(primaryLabel);
    const requestedAdmin = administrativeIdentity(requestedLabel);
    // The server leaves a Zone without a level only where zones were retired
    // (Nepal). A verified level means a current zone, so "Zone" claims no level.
    if (sourceLevel && sourceAdmin.level === 'retired') {
      for (const admin of [sourceAdmin, primaryAdmin, requestedAdmin])
        if (admin.level === 'retired') admin.level = null;
    }
    const sourceClaimsAdministrative = Boolean(
      administrativeRequest ||
      administrativeLabel ||
      outline.adminArea ||
      sourceAdmin.level,
    );
    // A natural ask names the place as it is, whatever level of unit that is:
    // San Francisco is a city, Berlin a state. Only its name can ask for one.
    const expectedAdministrativeLevel =
      (requestedLevel !== 'natural' && requestedLevel) ||
      primaryAdmin.level ||
      requestedAdmin.level ||
      '';
    const verifiedSourceLevel =
      sourceLevel ||
      (directBundledOutline &&
      sourceAdmin.level &&
      sourceAdmin.level !== 'retired'
        ? sourceAdmin.level
        : '');
    if (sourceAdmin.level === 'retired') {
      return {
        ok: false,
        code: 'AREA_IDENTITY_MISMATCH',
        error: `The boundary source returned ${sourceIdentity}, a retired administrative identity.`,
      };
    }
    if (outline.synthesized && sourceClaimsAdministrative) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_UNVERIFIED',
        error: `The available outline for "${query}" is only an approximation, not a verified administrative boundary.`,
      };
    }
    if (sourceClaimsAdministrative && !sourceIdentity) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_UNVERIFIED',
        error: `The boundary source did not verify which administrative area "${query}" names.`,
      };
    }
    if (sourceIdentity && sourceAdmin.name !== primaryAdmin.name) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_MISMATCH',
        error: `The boundary source returned ${sourceIdentity}, not ${primaryLabel}.`,
      };
    }
    if (
      administrativeRequest &&
      sourceIdentity &&
      sourceAdmin.name !== requestedAdmin.name
    ) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_MISMATCH',
        error: `The boundary source returned ${sourceIdentity}, not ${requestedLabel}.`,
      };
    }
    if (
      sourceClaimsAdministrative &&
      sourceAdmin.level &&
      expectedAdministrativeLevel &&
      sourceAdmin.level !== expectedAdministrativeLevel
    ) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_MISMATCH',
        error: `The boundary source returned ${sourceIdentity}, not ${expectedAdministrativeLevel}.`,
      };
    }
    if (sourceClaimsAdministrative && !verifiedSourceLevel) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_UNVERIFIED',
        error: `The boundary source did not verify the administrative level for "${query}".`,
      };
    }
    if (
      sourceClaimsAdministrative &&
      expectedAdministrativeLevel &&
      verifiedSourceLevel !== expectedAdministrativeLevel
    ) {
      return {
        ok: false,
        code: 'AREA_IDENTITY_MISMATCH',
        error: `The boundary source returned ${sourceLevel}, not ${expectedAdministrativeLevel}.`,
      };
    }
    const polygons =
      Array.isArray(outline.polygons) && outline.polygons.length
        ? outline.polygons
        : [[outline.ring]];
    return {
      ok: true,
      name: sourceIdentity || primaryLabel,
      ...(sourceIdentity ? { adminName: sourceIdentity } : {}),
      ...(verifiedSourceLevel ? { adminLevel: verifiedSourceLevel } : {}),
      polygons,
      source,
      rung,
      ...(outline.bundledUnit ? { bundledUnit: outline.bundledUnit } : {}),
      approximate: Boolean(outline.synthesized),
      ...(outline.synthesized ? { basis: 'buffer sized to the place' } : {}),
    };
  }

  /**
   * A named natural feature the geocoder placed but no source can outline (a
   * lake, a strait, a mountain): an approximate circle that holds the
   * geocoder's extent. Never for an administrative ask, and nothing without
   * an extent to size it from.
   */
  function naturalFeatureCircle(resolved, query, requestedLevel) {
    if (!resolved?.naturalFeature) return null;
    if (requestedLevel && requestedLevel !== 'natural') return null;
    const circle = circleFromExtent(resolved.viewport);
    if (!circle) return null;
    const name =
      String(resolved.label || query)
        .split(',')[0]
        .trim() || query;
    return {
      ok: true,
      name,
      polygons: [
        [
          circleRing(
            circle.center.lat,
            circle.center.lon,
            circle.radiusKm * 1000,
          ),
        ],
      ],
      source: 'approximate',
      rung: 'extent',
      approximate: true,
      basis: 'buffer sized to the place',
    };
  }

  const resolver = createAreaResolver({
    store,
    findNaturalRegion: findRegion,
    findAdminCandidates,
    findApproximateRegion,
    resolveNamedOutline,
    viewCenter: lookupView,
    onCredit: (source) => {
      const credit = {
        'natural-earth': NATURAL_EARTH_CREDIT,
        geoboundaries: GEOBOUNDARIES_CREDIT,
        'us-census': US_CENSUS_CREDIT,
        wof: WOF_CREDIT,
      }[source];
      if (credit) registerDynamicCredit(viewer, credit);
    },
  });

  const boardGeneration = () =>
    typeof annotations?.generation === 'function'
      ? annotations.generation()
      : 0;

  /** Draw a stored area through the annotation engine. */
  async function drawArea(
    record,
    {
      flyTo = true,
      color = 'cyan',
      transient = false,
      signal = null,
      isCurrent = () => true,
    } = {},
  ) {
    if (signal?.aborted || !isCurrent())
      return { drawn: false, cancelled: true };
    if (typeof annotations?.annotate !== 'function')
      return { drawn: false, reason: 'Annotation engine unavailable' };
    const shown = displayParts(record.geometry, {
      // Draped outlines are tessellated against the terrain and tiles; a few
      // hundred vertices per area keeps drawing fast. Counting is unaffected.
      maxVertices: 1200,
      maxParts: 24,
    });
    if (!shown.parts.length) return { drawn: false, reason: 'Nothing to draw' };
    const polygons = shown.parts.map((part) => [part.outer, ...part.holes]);
    const result = await annotations.annotate(
      [
        {
          type: 'area',
          manual: true,
          origin: 'area',
          areaId: record.areaId,
          ring: polygons[0][0],
          polygons,
          ...(record.meta.reach ? { reach: record.meta.reach } : {}),
          label: record.meta.reach
            ? reachTitle(record.meta.reach)
            : record.name,
          color,
          approximate: record.approximate,
          ...(transient ? { transient: true } : {}),
        },
      ],
      {
        persist: true,
        flyTo,
        clearPrevious: false,
        signal,
        isCurrent,
      },
    );
    if (signal?.aborted || !isCurrent() || result?.aborted)
      return { drawn: false, cancelled: true };
    const item = (result?.results || [])[0];
    const drawn = Boolean(item?.ok);
    const reason = drawn
      ? null
      : result?.capped
        ? 'annotation limit reached'
        : item?.error || result?.error || 'the outline could not be added';
    return {
      drawn,
      annotationId: item?.id || null,
      ...(reason ? { reason } : {}),
      ...(shown.drawnParts < shown.totalParts
        ? { drawnParts: shown.drawnParts, totalParts: shown.totalParts }
        : {}),
    };
  }

  const hasArea = (anno) => Array.isArray(anno?.ring) && anno.ring.length >= 3;

  /** Area-like annotations, newest first. */
  function areaAnnotations(predicate = () => true) {
    const list =
      typeof annotations?.list === 'function' ? annotations.list() : [];
    return list
      .filter((anno) => hasArea(anno) && predicate(anno))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  /**
   * The shape "the drawn area" means, by the rule workflows use
   * (drawnOption): the selected one, else the newest with an area. A pin or a
   * line has none, so it is the answer only when it is selected. Null when
   * nothing fits.
   */
  function drawnMark() {
    const selectedId =
      annotations?.getSelectedId?.() ?? cardMarkId(openCard?.());
    const options = (annotations?.list?.() ?? [])
      .filter((anno) => isShownDrawing(anno) && anno.origin !== 'area')
      .reverse()
      .map((anno) => ({
        key: 'drawn',
        markId: anno.id,
        selected: anno.id === selectedId,
        anno,
      }))
      .filter((option) => option.selected || hasArea(option.anno));
    return drawnOption(options)?.anno ?? null;
  }

  /**
   * The area an outline on the map stands for. An outline drawn from an area
   * handle counts over that handle's full geometry, never over its simplified
   * drawing; when the handle is gone (the page reloaded, so the store is
   * new while the persisted outline remains) the answer is AREA_EXPIRED,
   * not a count over the drawing. A hand-drawn outline IS its geometry. A
   * voice annotation outline counts over every part it drew and is marked
   * approximate when it was a buffer.
   * @returns {object} A stored record, or a refusal with `code`.
   */
  function areaForAnnotation(anno) {
    if (anno.areaId) {
      const stored = store.get(anno.areaId);
      if (stored) return stored;
      return {
        code: 'AREA_EXPIRED',
        error: `The outline of ${anno.label || 'that area'} was drawn before this page loaded — resolve it again to count inside it.`,
      };
    }
    const drawn = anno.origin === 'drawn';
    const geometry =
      Array.isArray(anno.polygons) && anno.polygons.length
        ? anno.polygons
        : [[anno.ring]];
    return (
      store.put({
        geometry,
        // A drawn area's label carries its size; its name is the person's own.
        name: drawn
          ? anno.name || UNNAMED_DRAWN_AREA
          : anno.label || UNNAMED_OUTLINED_AREA,
        source: drawn ? 'drawn' : 'annotation',
        level: drawn ? 'drawn' : null,
        sourceId: `anno:${anno.id}`,
        approximate: Boolean(anno.synthesized),
      }) || {
        code: 'AREA_UNKNOWN',
        error: 'That outline is not a usable area.',
      }
    );
  }

  /**
   * Provider for analyst_query's `area`, `drawn` and `annotation` scopes.
   * @param {{kind: string, areaId?: string, id?: string}} scope
   */
  async function resolveAreaScope(scope) {
    const found = (record) =>
      record?.code
        ? { ok: false, code: record.code, error: record.error }
        : record
          ? {
              ok: true,
              area: {
                areaId: record.areaId,
                name: record.name,
                level: record.level,
                prepared: record.prepared,
                geometry: record.geometry,
                bbox: record.bbox,
                ...(record.meta?.center &&
                Number.isFinite(record.meta?.radiusKm)
                  ? {
                      center: record.meta.center,
                      radiusKm: record.meta.radiusKm,
                    }
                  : {}),
                source: record.source,
                sourceLabel: SOURCE_LABELS[record.source] || record.source,
                approximate: record.approximate,
                ...(record.meta.bboxOnly ? { bboxOnly: true } : {}),
                // Found by its name: not a drawing, nor the area around a
                // landmark or within a flight time.
                ...(record.source === 'drawn' ||
                record.source === 'annotation' ||
                record.meta.around ||
                record.meta.reach
                  ? {}
                  : { namedPlace: true }),
              },
            }
          : null;
    if (scope.kind === 'area') {
      return (
        found(store.get(scope.areaId)) || {
          ok: false,
          code: 'AREA_UNKNOWN',
          error: `No area "${scope.areaId}" on this page — call resolve_area again.`,
        }
      );
    }
    if (scope.kind === 'drawn') {
      const anno = drawnMark();
      if (hasArea(anno)) return found(areaForAnnotation(anno));
      return {
        ok: false,
        code: 'NO_DRAWN_AREA',
        error: anno
          ? 'The selected shape has no area to count in. Select or draw an area.'
          : 'Draw or select a shape first.',
      };
    }
    const anno = scope.id
      ? areaAnnotations((a) => a.id === scope.id)[0]
      : areaAnnotations()[0];
    return (
      found(anno && areaForAnnotation(anno)) || {
        ok: false,
        code: 'NO_AREA_ANNOTATION',
        error: scope.id
          ? `Annotation ${scope.id} is not an outlined area.`
          : 'No outlined area is on the map.',
      }
    );
  }

  /**
   * Provider for analyst_query's `region` scope: the same ladder, the base
   * 3 s budget, answers in the engine's region shape. When no exact natural or
   * administrative polygon matches, falls back to an optional source-aware
   * silent scope resolver (`resolveNamedScope`) without drawing annotations.
   * A lookup that timed out or failed for now answers `region-timeout`; a
   * city with no boundary found is a radius around its geocoded point.
   */
  async function resolveRegion(
    name,
    { signal, budgetMs = REGION_BUDGET_MS } = {},
  ) {
    const bias = viewportBias(viewer);
    const result = await resolver.resolve(
      { query: name },
      { signal, budgetMs },
    );
    const outranked = await hostOutranks(result, name, signal);
    if (signal?.aborted) return null;
    if (outranked) return outranked;
    if (result.ok)
      return {
        name: result.record.name,
        level: result.record.level,
        prepared: result.record.prepared,
        geometry: result.record.geometry,
        bbox: result.record.bbox,
        // A circle keeps its centre and radius, as a named-scope circle does.
        ...(result.record.meta?.center &&
        Number.isFinite(result.record.meta?.radiusKm)
          ? {
              center: result.record.meta.center,
              radiusKm: result.record.meta.radiusKm,
            }
          : {}),
        source: result.record.source,
        sourceLabel:
          SOURCE_LABELS[result.record.source] || result.record.source,
        areaId: result.record.areaId,
        approximate: result.record.approximate,
      };
    if (result.needsClarification) return result;
    // A lookup that ran out of time or failed for now is asked again, not
    // reported as a place with no boundary.
    const askAgain = { name, ring: null, error: 'region-timeout' };
    if (result.code === 'AREA_TIMEOUT') return askAgain;
    const hosted = await namedScopeRegion(name, signal);
    if (signal?.aborted) return null;
    if (hosted) return hosted;
    if (result.code === 'AREA_UNAVAILABLE' && result.retryable !== false)
      return askAgain;
    // A city with no boundary to be found: a radius around its point.
    if (result.code === 'AREA_NOT_FOUND' || result.code === 'AREA_UNAVAILABLE')
      return regionFromFallback(
        name,
        await cityRadiusScope(name, { bias, signal }),
      );
    return null;
  }

  /**
   * A host gazetteer beats Core's own approximate circles (the built-in
   * strait table and the geocoder-extent circle): when the ladder answered
   * with one, the host is asked and its shape, when it has one, wins. Natural
   * Earth and admin polygons are never replaced. resolve_area and the
   * analyst's region scope share this order, so one name is one area.
   */
  async function hostOutranks(result, name, signal) {
    if (typeof resolveNamedScope !== 'function' || !result?.ok) return null;
    if (!['curated', 'extent'].includes(result.record.meta?.rung)) return null;
    return namedScopeRegion(name, signal);
  }

  /**
   * A host answer that is only an extent, stored as its rectangle so
   * resolve_area hands out the same box the analyst's region scope counts
   * over. A box across 180° (or half the globe wide) has no honest planar
   * ring, so it stays unstored and the ladder's answer stands.
   */
  function hostBoxRecord(hosted) {
    const [west, south, east, north] = hosted?.prepared?.bboxOnly
      ? hosted.bbox
      : [];
    if (!(west < east && east - west < 180 && south < north)) return null;
    return store.put({
      geometry: [
        [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      ],
      name: hosted.name,
      source: hosted.source,
      level: 'natural',
      approximate: hosted.approximate !== false,
      meta: {
        bboxOnly: true,
        ...(hosted.basis ? { basis: hosted.basis } : {}),
      },
    });
  }

  /**
   * The host's silent scope resolver (`resolveNamedScope`), in the engine's
   * region shape, or null when there is none or it has nothing.
   */
  async function namedScopeRegion(name, signal) {
    if (typeof resolveNamedScope !== 'function') return null;
    let fallback = null;
    try {
      fallback = await resolveNamedScope(name, { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      fallback = null;
    }
    if (signal?.aborted) return null;
    return regionFromFallback(name, fallback);
  }

  /**
   * Where a named place is while its boundary still loads, as `region` or as
   * the place search's `place`; null when nothing knows it. The host's answer
   * comes first and the built-in straits second, as in `resolveRegion`.
   */
  async function placeWithoutBoundary(name, { signal } = {}) {
    const bias = viewportBias(viewer);
    const region =
      (await namedScopeRegion(name, signal)) ?? findApproximateStrait(name);
    if (signal?.aborted) return null;
    if (region) return { region };
    const query = String(name).trim();
    try {
      const outcome = await placeSearch.geocode(query, { bias, signal });
      const { place } = exactPlace(outcome, query);
      return place ? { place } : null;
    } catch {
      return null;
    }
  }

  /**
   * A city the place search knows, as a centre and a radius sized to the
   * place (`CITY_RADIUS_KM` when it gives no extent), or null for anything
   * that is not a city, a partial match, or no answer. `bias` is the box it is
   * searched near, as its boundary was.
   */
  async function cityRadiusScope(name, { bias, signal }) {
    let outcome = null;
    try {
      outcome = await placeSearch.geocode(String(name), { bias, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
    const place = outcome?.place;
    if (
      signal?.aborted ||
      !place ||
      place.partial_match === true ||
      !Number.isFinite(place.lat) ||
      !Number.isFinite(place.lng) ||
      !(place.types || []).some((type) => CITY_TYPES.has(type))
    )
      return null;
    const radiusKm = cityRadiusKm(place);
    return {
      name: String(place.name || name).trim() || String(name),
      center: { lat: place.lat, lon: place.lng },
      radiusKm,
      source: 'approximate',
      approximate: true,
      basis: `${radiusKm} km around the place`,
    };
  }

  /**
   * An analyst region from a fallback scope (`resolveNamedScope`, or a city
   * radius): its geometry, outline, centre and radius, or bounding box;
   * null when it has none of these.
   */
  function regionFromFallback(name, fallback) {
    if (fallback && typeof fallback === 'object') {
      const hasCenterRadius =
        fallback.center &&
        Number.isFinite(Number(fallback.center.lat)) &&
        Number.isFinite(Number(fallback.center.lon)) &&
        Number.isFinite(Number(fallback.radiusKm)) &&
        Number(fallback.radiusKm) > 0;
      const center = hasCenterRadius
        ? {
            lat: Number(fallback.center.lat),
            lon: Number(fallback.center.lon),
          }
        : null;
      const radiusKm = hasCenterRadius ? Number(fallback.radiusKm) : null;
      const geometry =
        fallback.geometry ||
        (Array.isArray(fallback.polygons) && fallback.polygons.length
          ? fallback.polygons
          : Array.isArray(fallback.ring) && fallback.ring.length >= 3
            ? [[fallback.ring]]
            : center && radiusKm
              ? [[circleRing(center.lat, center.lon, radiusKm * 1000)]]
              : null);
      if (geometry) {
        const approximate =
          fallback.approximate !== undefined
            ? Boolean(fallback.approximate)
            : Boolean(
                center &&
                radiusKm &&
                !fallback.geometry &&
                !fallback.polygons &&
                !fallback.ring,
              );
        const record = store.put({
          geometry,
          name: String(fallback.name || name).trim() || String(name),
          source:
            fallback.source || (approximate ? 'approximate' : 'natural-earth'),
          sourceId: fallback.sourceId || undefined,
          level: fallback.level || 'natural',
          approximate,
          meta: {
            ...(center && radiusKm ? { center, radiusKm } : {}),
            ...(fallback.basis ? { basis: fallback.basis } : {}),
          },
        });
        if (record) {
          return {
            name: record.name,
            level: record.level,
            prepared: record.prepared,
            geometry: record.geometry,
            bbox:
              Array.isArray(fallback.bbox) && fallback.bbox.length === 4
                ? fallback.bbox
                : record.bbox,
            ...(center && radiusKm ? { center, radiusKm } : {}),
            source: record.source,
            sourceLabel:
              fallback.sourceLabel ||
              SOURCE_LABELS[record.source] ||
              record.source,
            areaId: record.areaId,
            approximate: record.approximate,
          };
        }
      } else if (Array.isArray(fallback.bbox) && fallback.bbox.length === 4) {
        const prepared = prepareBboxArea(fallback.bbox);
        if (prepared) {
          const source = fallback.source || 'approximate';
          return {
            name: String(fallback.name || name).trim() || String(name),
            prepared,
            bbox: prepared.bbox,
            source,
            sourceLabel:
              fallback.sourceLabel || SOURCE_LABELS[source] || source,
            approximate:
              fallback.approximate !== undefined
                ? Boolean(fallback.approximate)
                : true,
            ...(fallback.basis ? { basis: fallback.basis } : {}),
          };
        }
      }
    }
    return null;
  }

  /** "An area around <landmark>": its enclosing area, else a buffer. */
  async function resolveAround(args, { signal }) {
    const target = String(args.query || '').trim();
    if (
      !target ||
      typeof annotationResolver?.resolveAnnotationTarget !== 'function'
    )
      return { ok: false, code: 'BAD_AREA', error: 'Name a landmark.' };
    const budget = AbortSignal.timeout(AROUND_BUDGET_MS);
    const combined = signal ? AbortSignal.any([signal, budget]) : budget;
    // A radius the user gave always draws a buffer, so the enclosing outline
    // (and its Nominatim request) is never looked up for it.
    const explicitRadius =
      args.radiusM !== undefined &&
      args.radiusM !== null &&
      Number.isFinite(Number(args.radiusM));
    let resolved;
    let outline = null;
    try {
      // The anchor first; the enclosing outline (Nominatim grounds, then the
      // OpenFreeMap area holding it) is a bounded extra.
      resolved = await annotationResolver.resolveAnnotationTarget({
        placeSearch,
        viewer,
        target,
        footprint: true,
        deferFootprint: true,
        entityKind: 'compound',
        allowDistant: true,
        signal: combined,
      });
      outline =
        resolved && !explicitRadius
          ? await awaitOutline(resolved, aroundOutlineMs)
          : null;
    } catch {
      resolved = null;
    }
    if (signal?.aborted) return cancelledResult();
    if (!resolved) {
      return budget.aborted
        ? {
            ok: false,
            code: 'AREA_TIMEOUT',
            error: `Finding ${target} is taking a while — ask again in a moment.`,
          }
        : {
            ok: false,
            code: 'AREA_NOT_FOUND',
            error: `Could not find ${target}.`,
          };
    }
    const radiusM = Math.max(
      50,
      Math.min(
        AROUND_MAX_RADIUS_M,
        Number(args.radiusM) || AROUND_DEFAULT_RADIUS_M,
      ),
    );
    // A real enclosing outline counts with every part it came with; anything
    // else (no outline, a sized buffer, a slow lookup) is a labelled buffer.
    const exact =
      !explicitRadius &&
      Array.isArray(outline?.ring) &&
      outline.ring.length >= 3 &&
      !outline.synthesized;
    const origin = exact ? outlineOrigin(outline.outlineSource) : null;
    const geometry = exact
      ? Array.isArray(outline.polygons) && outline.polygons.length
        ? outline.polygons
        : [[outline.ring]]
      : [[circleRing(resolved.lat, resolved.lon, radiusM)]];
    // The landmark as the user named it ("Ferry Building"), not the geocoder's
    // street address.
    const name = String(target.split(',')[0].trim() || target).slice(0, 120);
    const record = store.put({
      geometry,
      name,
      source: exact ? origin.source : 'approximate',
      level: 'site',
      approximate: !exact,
      meta: {
        around: target,
        rung: exact ? origin.rung : 'buffer',
        ...(exact ? {} : { radiusM }),
        basis: exact
          ? 'enclosing mapped area'
          : `${radiusM} m around the landmark`,
      },
    });
    if (!record)
      return {
        ok: false,
        code: 'AREA_NOT_FOUND',
        error: `Could not outline ${target}.`,
      };
    return {
      ok: true,
      record,
      confidence: exact ? 0.8 : 0.5,
      rung: exact ? origin.rung : 'buffer',
    };
  }

  /**
   * "Within an hour's flight of <place>": a circle at a cruising speed. The
   * aircraft is the one named, else the one selected on the map, else a
   * jetliner, marked assumed. With no place it starts at the selected aircraft.
   */
  async function resolveReach(args, { signal }) {
    const asked = args.reach || {};
    const bad = (error) => ({ ok: false, code: 'BAD_AREA', error });
    const minutes = Number(asked.minutes);
    if (!(minutes > 0)) return bad('Say how long the flight is.');
    if (asked.by != null && !Object.hasOwn(REACH_SPEEDS_KMH, asked.by))
      return bad(
        `Flight times are for ${Object.keys(REACH_SPEEDS_KMH).join(', ')}.`,
      );
    const selected = selectedAircraft() || null;
    const query = String(args.query || '').trim();
    let origin = null;
    if (query) {
      const budget = AbortSignal.timeout(AROUND_BUDGET_MS);
      try {
        const { place } =
          exactPlace(
            await placeSearch.geocode(query, {
              signal: signal ? AbortSignal.any([signal, budget]) : budget,
            }),
            query,
          ) || {};
        if (place)
          origin = {
            lat: place.lat,
            lon: place.lng,
            // "Arusha, Tanzania" is Arusha; "-85, 20" is not "-85".
            place: parseCoordinateQuery(query)
              ? query
              : query.split(',')[0].trim() || query,
          };
      } catch {
        // Not found, too slow or superseded: told apart below.
      }
      if (signal?.aborted) return cancelledResult();
      if (!origin)
        return budget.aborted
          ? {
              ok: false,
              code: 'AREA_TIMEOUT',
              error: `Finding ${query} is taking a while — ask again in a moment.`,
            }
          : {
              ok: false,
              code: 'AREA_NOT_FOUND',
              error: `Could not find ${query}.`,
            };
    } else if (selected)
      origin = { lat: selected.lat, lon: selected.lon, place: selected.label };
    else return bad('Name the place to fly from, or select an aircraft.');
    const by =
      asked.by ?? reachAircraftOf(selected?.aircraftClass) ?? REACH_DEFAULT;
    const wanted = {
      ...origin,
      minutes,
      by,
      roundTrip: asked.roundTrip === true,
      assumed: !asked.by && !reachAircraftOf(selected?.aircraftClass),
    };
    const reach = cleanReach(wanted);
    if (!reach)
      return reachRadiusKm(wanted) > REACH_MAX_KM
        ? {
            ok: false,
            code: 'AREA_TOO_LARGE',
            error: `${spokenReach(wanted)} is ${Math.round(reachRadiusKm(wanted))} km, more than the ${REACH_MAX_KM} km I can draw. Ask for a shorter flight.`,
          }
        : bad(`I have no usable position for ${origin.place}.`);
    // The same circle already on the map keeps its handle.
    const drawn = annotations
      ?.list?.()
      .find((anno) => !anno.hidden && sameReach(anno.reach, reach));
    const id =
      drawn?.areaId || `reach-${Math.random().toString(36).slice(2, 10)}`;
    return {
      ok: true,
      record: putReach(reach, id),
      confidence: 0.5,
      rung: 'flight-time',
    };
  }

  /**
   * The `resolve_area` action.
   * @param {object} args Tool arguments.
   * @param {{signal?: AbortSignal, isCurrent?: () => boolean, progress?: Function}} [runOptions]
   *   `progress(step, label)` reports `resolve` then `draw` for narration.
   */
  async function resolveAreaAction(args = {}, runOptions = {}) {
    const current = () =>
      !runOptions.signal?.aborted &&
      (typeof runOptions.isCurrent !== 'function' || runOptions.isCurrent());
    const progress = (step, label) => {
      if (current()) runOptions.progress?.(step, label);
    };
    progress('resolve', String(args.query || ''));
    const started = Date.now();
    // The board as it was when the user asked: a clear while the lookup runs
    // means the outline (and its camera move) is no longer wanted.
    const boardAtStart = boardGeneration();
    let result = args.reach
      ? await resolveReach(args, { signal: runOptions.signal })
      : args.around
        ? await resolveAround(args, { signal: runOptions.signal })
        : await resolver.resolve(
            {
              query: args.query,
              level: args.level,
              within: args.within,
              candidateId: args.candidateId,
            },
            { signal: runOptions.signal, budgetMs: RESOLVE_BUDGET_MS },
          );
    // The same host-first order the analyst's region scope uses.
    const hosted =
      args.around || args.reach
        ? null
        : await hostOutranks(
            result,
            String(args.query || ''),
            runOptions.signal,
          );
    const hostRecord = hosted?.areaId
      ? store.get(hosted.areaId)
      : hostBoxRecord(hosted);
    if (hostRecord)
      result = {
        ok: true,
        record: hostRecord,
        confidence: hostRecord.approximate ? 0.5 : 0.8,
        rung: 'host',
        sourceLabel: hosted.sourceLabel,
      };
    if (!current())
      return {
        ok: false,
        action: 'resolve_area',
        code: 'CANCELLED',
        cancelled: true,
        error: 'This request was superseded.',
      };
    if (!result.ok) {
      return {
        ok: false,
        action: 'resolve_area',
        code: result.code || 'AREA_NOT_FOUND',
        error: result.error,
        ...(result.needsClarification
          ? {
              needsClarification: true,
              query: String(args.query || ''),
              candidates: result.candidates,
            }
          : {}),
      };
    }
    const { record } = result;
    const draw =
      args.draw !== undefined
        ? args.draw === true
        : Boolean(args.around || args.reach);
    const boardCleared = draw && boardGeneration() !== boardAtStart;
    if (draw && !boardCleared) progress('draw', record.name);
    const drawing =
      draw && !boardCleared
        ? await drawArea(record, {
            flyTo: args.flyTo !== false,
            transient: args.transient === true,
            signal: runOptions.signal,
            isCurrent: current,
          })
        : null;
    if (!current() || drawing?.cancelled)
      return {
        ok: false,
        action: 'resolve_area',
        code: 'CANCELLED',
        cancelled: true,
        error: 'This request was superseded.',
      };
    // Its time, aircraft and what the estimate leaves out are on its page.
    if (drawing?.drawn && record.meta.reach) openAreaPage(drawing.annotationId);
    const size = spokenArea(record.areaKm2);
    const basis = record.meta.basis;
    const reach = record.meta.reach;
    const baseSay = reach
      ? `About ${Math.round(record.meta.radiusKm)} km around ${reach.place}: ${spokenReach(reach)}${reach.assumed ? ', the aircraft assumed' : ''}`
      : record.approximate
        ? `Rough area around ${record.name}${size ? ` — ${size}` : ''}`
        : `${record.name}${record.meta.country ? `, ${record.meta.country}` : ''}${size ? ` — ${size}` : ''}`;
    const notDrawn = boardCleared
      ? 'the map was cleared while looking it up'
      : drawing && !drawing.drawn
        ? drawing.reason
        : null;
    const drawFailed = Boolean(notDrawn);
    return {
      ok: true,
      action: 'resolve_area',
      ...summarizeArea(record),
      ...(reach
        ? {
            reach: {
              minutes: reach.minutes,
              by: reach.by,
              roundTrip: reach.roundTrip,
              assumed: reach.assumed,
              radiusKm: Math.round(record.meta.radiusKm),
            },
          }
        : {}),
      ...(record.meta.adminName
        ? { sourceIdentity: record.meta.adminName }
        : {}),
      confidence: result.confidence,
      cached: Boolean(result.cached),
      ms: Date.now() - started,
      resolveMs: result.ms ?? null,
      ...(drawing ? { drawn: drawing.drawn } : {}),
      ...(drawing?.annotationId ? { annotationId: drawing.annotationId } : {}),
      ...(drawFailed
        ? {
            partial: true,
            notDrawn,
          }
        : {}),
      ...(boardCleared ? { drawn: false } : {}),
      say: drawFailed
        ? `${baseSay}. I resolved the area, but couldn't draw the outline: ${notDrawn}.`
        : baseSay,
      display: {
        source:
          result.sourceLabel || SOURCE_LABELS[record.source] || record.source,
        ...(reach
          ? {
              title: reachTitle({ ...reach, place: isolate(reach.place) }),
              basis: `${reachView(reach).radius} · ${reachView(reach).speed}`,
              caveat: t(REACH_NOTE),
            }
          : basis
            ? { basis }
            : {}),
        ...(record.parts > 1 && !reach
          ? { parts: `${record.parts} parts` }
          : {}),
        ...(drawing?.totalParts
          ? {
              drawnParts: `${drawing.drawnParts} of ${drawing.totalParts} parts drawn`,
            }
          : {}),
      },
    };
  }

  /** The stored boundary of a place by its name, or null; a rough circle is one too (`approximate`). */
  async function findArea(ask, { signal } = {}) {
    const result = await resolver.resolve(ask, {
      signal,
      budgetMs: PLACE_BUDGET_MS,
    });
    return result.ok ? result.record : null;
  }

  return {
    store,
    resolver,
    findArea,
    resolveAreaAction,
    resolveAreaScope,
    resolveRegion,
    placeWithoutBoundary,
    viewCenter,
    drawArea,
    dispose: () => resolver.dispose(),
  };
}
