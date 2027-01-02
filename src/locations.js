import { rangeForBoundingSphere } from './data/cameraFraming.js';
import { hypot2, hypot3, wrapLongitude } from './geo/vector.js';
import { isUnavailableCapability } from './sources/capability.js';
import { createOverpassFeatureSource } from './sources/overpassFeatures.js';
import { applicationServices } from './services/application.js';
import { greatCircleKm, greatCircleMeters } from './geoDistance.js';
import { pointInPolygon } from './sources/featureGeometry.js';
import {
  viewportBias,
  recoveryCenter,
  placesNearViewRecovery,
} from './annotations/annotationResolver.js';
import { unavailablePlaceSearch } from './search/placeSearch.js';
import { cancelCameraArrival } from './data/cameraArrival.js';
import { guardCameraAboveGround } from './cameraGroundGuard.js';
import { lookAtPose, startGlobeJump } from './globeJump.js';
import { CITY_POIS } from './cityPois.js';
import { fromDegrees, toRadians } from './geo/index.js';
import { heightsOf } from './queries/heights.js';
import { cameraOf } from './render/rendererOf.js';

/** Newest landmark arrival; an older post-arrival ground guard yields to it. */
let arrivalGeneration = 0;

/**
 * Absolute full-earth camera preset for the zoom_to_globe voice tool. The height
 * must stay inside the app's 'global' view-scale band (>12,000 km — classifyViewScale
 * in gevActions.js) so downstream context/screenshot policy treats it as a globe view,
 * and under the fly_to_location rangeM ceiling (20,000 km).
 */
export const GLOBE_VIEW = Object.freeze({
  heightM: 18000000,
  pitchDeg: -90,
  durationS: 2.8,
});

/**
 * Fly straight out to the full-earth globe view, keeping the current sub-camera
 * point centered so the user's continent stays in front of them. With `view`
 * (`{ lon, lat, height, heading?, pitch? }`, angles in degrees, as the start
 * view is given), fly to that view instead.
 * @param {object} viewer
 * @param {{duration?: number, onComplete?: Function, onCancel?: Function,
 *   view?: {lon: number, lat: number, height: number, heading?: number,
 *   pitch?: number}}} options
 * @returns {{latitude: number, longitude: number, heightM: number}}
 */
export function flyToGlobeView(viewer, options = {}) {
  const camera = cameraOf(viewer);
  const here = camera.pose();
  const view = options.view ?? {
    lon: here.lon,
    lat: here.lat,
    height: GLOBE_VIEW.heightM,
  };
  const { lon: longitude, lat: latitude, height: heightM } = view;
  camera.cancelFlight();
  camera.flyTo(
    { lon: longitude, lat: latitude, height: heightM },
    {
      orientation: {
        heading: toRadians(view.heading ?? 0),
        pitch: toRadians(view.pitch ?? GLOBE_VIEW.pitchDeg),
        roll: 0,
      },
      durationS: finitePositive(options.duration) || GLOBE_VIEW.durationS,
      endFrame: 'world',
      onComplete: options.onComplete,
      onCancel: options.onCancel,
    },
  );
  return { latitude, longitude, heightM };
}

/**
 * Fly the camera to a landmark and centre it on arrival (lookAt, then release). A landmark
 * `GLOBE_JUMP.minKm` or more away is reached by a jump over the globe
 * (src/globeJump.js), a nearer one by the renderer's flight.
 *
 * @param {object} viewer
 * @param {number} lat - Latitude in degrees
 * @param {number} lon - Longitude in degrees
 * @param {object} options
 * @param {number} options.range - Distance from target in meters (default 500)
 * @param {number} options.pitch - Camera tilt in degrees, negative = down (default -30)
 * @param {number} options.heading - Camera heading in degrees (default 0)
 * @param {number} options.buildingHeight - Estimated landmark center height above ground (default 30)
 * @param {number} options.groundElevation - Fallback ground elevation when terrain isn't loaded (default 0)
 * @param {number} options.duration - The renderer's flight time in seconds (default 3.0); a jump takes its own
 * @param {{cachedGroundFloor?: Function, warmGroundFloor?: Function}} [options.ground] -
 *   Optional ground-floor service; its cached elevation outranks `groundElevation`
 * @returns {{ targetPosition: {x: number, y: number, z: number}, boundingRadius: number, range: number, buildingBounds: object|null, durationMs: number }}
 *   The computed target for orbit use, the framing range, and how long the flight or jump takes
 */
export function flyToLandmark(viewer, lat, lon, options = {}) {
  cancelCameraArrival(viewer);
  const {
    range = 500,
    pitch = -30,
    heading = 0,
    buildingHeight = 30,
    groundElevation = 0,
    duration = 3.0,
    onStart = null,
    onComplete = null,
    onCancel = null,
    buildingBounds = null,
    ground = null,
  } = options;

  // Sample terrain height (sync — uses loaded tiles; 0 if globe/terrain not ready)
  const sampledHeight = viewer
    ? heightsOf(viewer).now({ lon, lat }, { against: 'terrain' })
    : null;

  // Use sampled height if available, otherwise the cached ground-floor
  // elevation (same ellipsoidal datum), then the pre-baked city elevation.
  // Google 3D Tiles don't populate globe terrain, and the preset defaults to sea
  // level, so without the ground-floor read an uncurated destination was framed
  // as if it stood on the ocean and the eye landed underground.
  const realGround = ground?.cachedGroundFloor?.(lat, lon);
  const terrainHeight =
    sampledHeight != null && sampledHeight > 0
      ? sampledHeight
      : Number.isFinite(realGround)
        ? realGround
        : groundElevation;
  // Warm the cell so the next nearby arrival is already correct.
  try {
    ground?.warmGroundFloor?.([{ lat, lon }]);
  } catch {
    /* best-effort prefetch */
  }
  const generation = ++arrivalGeneration;

  const bounds = normalizeBuildingBounds(buildingBounds);
  const targetHeight = bounds
    ? terrainHeight + bounds.height / 2
    : terrainHeight + buildingHeight;
  const targetPosition = fromDegrees(lon, lat, targetHeight);
  const boundingRadius = bounds ? buildingBoundingRadius(bounds) : 0;
  const framingRange = bounds
    ? Math.max(
        rangeForBoundingSphere(viewer, boundingRadius),
        boundingRadius * 1.35,
      )
    : range;

  const hpr = {
    heading: toRadians(heading),
    pitch: toRadians(pitch),
    range: framingRange,
  };

  callSafely(onStart);

  // Fly to target, then lock with lookAt for guaranteed centering
  const camera = cameraOf(viewer);
  const arrive = () => {
    camera.lookAt(targetPosition, hpr);
    camera.release();
    // Framing used a predicted ground height. Once tiles stream in, measure
    // the rendered surface and lift the eye if it is buried or pressed
    // against it; a newer arrival or a manual gesture ends the check.
    try {
      guardCameraAboveGround(
        viewer,
        { lat, lon },
        { isStale: () => generation !== arrivalGeneration },
      );
    } catch {
      /* best-effort */
    }
    callSafely(onComplete);
  };
  const cancelled = () => callSafely(onCancel);
  // No jump for a near place, reduced motion or a landing under the
  // ellipsoid: the renderer flies.
  const landing = lookAtPose(targetPosition, hpr);
  const jump = startGlobeJump(
    viewer,
    { ...landing, place: { lat, lon } },
    {
      onComplete: arrive,
      onCancel: cancelled,
    },
  );
  if (!jump)
    camera.flyToBounds(
      { center: targetPosition, radius: boundingRadius },
      {
        offset: hpr,
        durationS: duration,
        onComplete: arrive,
        onCancel: cancelled,
      },
    );

  return {
    targetPosition,
    boundingRadius,
    range: framingRange,
    buildingBounds: bounds,
    durationMs: jump ? jump.ms : duration * 1000,
  };
}

/** Run an optional caller callback, never letting it throw into a flight. */
function callSafely(callback) {
  if (typeof callback !== 'function') return;
  try {
    callback();
  } catch {
    /* no-op */
  }
}

/**
 * Fly to a preset location by ID (uses the first POI as default).
 * Returns target position for orbit controller.
 */
export function flyToPresetLocation(viewer, locationId, options = {}) {
  const city = CITY_POIS[locationId];
  if (!city) return null;
  if (
    options.viewMode === 'overview' &&
    !finitePositive(options.range) &&
    city.viewBounds
  ) {
    return flyToViewportBounds(viewer, city.viewBounds, {
      duration: options.duration,
      onStart: options.onStart,
      onComplete: options.onComplete,
      onCancel: options.onCancel,
      navigationMode: 'city-overview',
    });
  }
  const poi = city.pois[0];
  return flyToLandmark(viewer, poi.lat, poi.lon, {
    range: poi.alt,
    pitch: poi.pitch,
    heading: poi.heading || 0,
    buildingHeight: poi.buildingHeight || 30,
    buildingBounds: poi.buildingBounds || null,
    groundElevation: city.groundElevation || 0,
    ...options,
  });
}

/**
 * Fly to a specific POI within a city.
 * Returns target position for orbit controller.
 */
export function flyToPOI(viewer, cityId, poiIndex, options = {}) {
  const city = CITY_POIS[cityId];
  if (!city || !city.pois[poiIndex]) return null;
  const poi = city.pois[poiIndex];
  return flyToLandmark(viewer, poi.lat, poi.lon, {
    range: poi.alt,
    pitch: poi.pitch,
    heading: poi.heading || 0,
    buildingHeight: poi.buildingHeight || 30,
    buildingBounds: poi.buildingBounds || null,
    groundElevation: city.groundElevation || 0,
    ...options,
  });
}

const POI_STOPWORDS = new Set(['the', 'a', 'an', 'at', 'of', 'in', 'on', 'to']);
/** Significant lowercased word set of a name (punctuation stripped, stopwords dropped). */
function poiNameTokens(s) {
  return new Set(
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !POI_STOPWORDS.has(w)),
  );
}

/**
 * Find a curated preset POI whose name the query fully names, so a voice "fly to the Texas State
 * Capitol" reuses its hand-tuned camera pose (same framing as the LOCATIONS-panel button) instead
 * of generic geocode framing. Match is order-free word-set CONTAINMENT (the POI name's words must
 * all appear in the query — so "Frost Bank Tower" matches "frost tower bank", and extra words like
 * a trailing city are fine), and the POI name must be ≥2 words so a single shared token ("Texas",
 * "Tower") can't grab the wrong landmark. Returns { cityId, index } or null.
 * @param {string} query
 * @returns {{cityId: string, index: number} | null}
 */
export function findPoiByName(query) {
  const q = poiNameTokens(query);
  if (q.size === 0) return null;
  let best = null;
  for (const [cityId, city] of Object.entries(CITY_POIS)) {
    city.pois.forEach((poi, index) => {
      const name = poiNameTokens(poi.name);
      if (name.size < 2) return; // single-word POI names are too ambiguous to match loosely
      const fullyNamed = [...name].every((w) => q.has(w));
      if (fullyNamed && (!best || name.size > best.size))
        best = { cityId, index, size: name.size };
    });
  }
  return best ? { cityId: best.cityId, index: best.index } : null;
}

/** Distinguishes an authority veto from a genuine not-found result. */
export const CANCELLED_SEARCH = Object.freeze({ cancelled: true });

/**
 * Geocode a place name through the supplied service, then fly there at a scale
 * appropriate to the request. Countries and cities use their viewport by
 * default; precise landmarks/buildings use close landmark framing.
 * With resolveOnly, return {label, latitude, longitude} without flying.
 */
export async function searchAndFlyTo(viewer, query, options = {}) {
  const { placeSearch = unavailablePlaceSearch, signal } = options;
  signal?.throwIfAborted();
  const beforeFly =
    typeof options.beforeFly === 'function' ? options.beforeFly : null;
  const mayFly = () =>
    !signal?.aborted && (beforeFly === null || beforeFly() !== false);
  const center = options.beforeRecover ? recoveryCenter(viewer) : undefined;
  // An explicit bias (a named city the place belongs to) replaces the view's.
  const geocoded = await placeSearch.geocode(query, {
    bias: options.bias || viewportBias(viewer),
    signal,
  });
  // A caller may screen the answer (a voice fly-to refuses a partial match
  // that names another place); recovery still asks the service itself.
  const outcome =
    typeof options.screenGeocode === 'function'
      ? options.screenGeocode(geocoded) || geocoded
      : geocoded;
  signal?.throwIfAborted();
  if (options.beforeRecover?.() === false) return CANCELLED_SEARCH;
  const result = outcome.place;
  let lat = result?.lat;
  let lng = result?.lng;
  let label = result?.label || query;
  let types = result?.types || [];
  let viewport = result?.viewport || null;

  // Nearby landmark recovery retains precedence over a fallback geocoder hit,
  // but never over an exact answer. Recovery exists to rescue a name that a
  // geocoder read too broadly; a typed coordinate or a bundled name has no
  // ambiguity to rescue, and letting a nearby Places hit win would send an
  // operator who typed "43.1731, -79.0384" to whatever is closest instead.
  const resolvedNavigationMode = geocodeNavigationMode(result?.types || []);
  // A valid country/state/county answer is already authoritative. Nearby
  // recovery is for ambiguous landmarks and misses, and must not replace a
  // distant administrative region with something near the current camera.
  // A search biased to a named city is also not about the current view.
  const recovered =
    result?.exact || options.bias || resolvedNavigationMode === 'region-overview'
      ? null
      : await (options.recoverNearView || placesNearViewRecovery)(
          viewer,
          query,
          result && !outcome.fallbackUsed ? { lat, lon: lng } : null,
          signal,
          placeSearch,
          center,
        );
  signal?.throwIfAborted();
  if (recovered) {
    lat = recovered.lat;
    lng = recovered.lon;
    label = recovered.label || label;
    types = recovered.types || [];
    viewport = placesViewportToBounds(recovered.viewport) || viewport;
  } else if (!result) return null;
  if (options.resolveOnly) return { label, latitude: lat, longitude: lng };

  const requestedRange = finitePositive(options.range);
  const duration = finitePositive(options.duration) || 3.0;
  const navigationMode = geocodeNavigationMode(types);

  const explicitOverview = options.viewMode === 'overview';

  // Frame the geocode viewport for area-like modes — and for an EXPLICIT overview ask
  // ("give me an overview of X"), which previously fell through to building range.
  if (
    !requestedRange &&
    !options.forceClose &&
    (shouldFrameGeocodeViewport(navigationMode) || explicitOverview)
  ) {
    // Natural regions geocode as area-overview with enormous viewports. Fitting the whole
    // box flies the camera to space, so frame a capped oblique swath over the center.
    // Countries and states keep whole-place framing.
    const swath =
      navigationMode === 'area-overview' ? regionFramingPlan(viewport) : null;
    if (swath?.mode === 'swath') {
      if (!mayFly()) return CANCELLED_SEARCH;
      flyToLandmark(viewer, swath.centerLat, swath.centerLng, {
        range: swath.rangeM,
        pitch: swath.pitchDeg,
        heading: swath.headingDeg,
        buildingHeight: 0,
        ground: options.ground || null,
        duration,
        onStart: options.onStart,
        onComplete: options.onComplete,
        onCancel: options.onCancel,
      });
      return {
        label,
        latitude: lat,
        longitude: lng,
        navigationMode: 'natural-region-swath',
        rangeM: swath.rangeM,
      };
    }
    // An administrative geocode can carry a viewport far larger than the place
    // anyone means — "Tokyo" is the PREFECTURE, which owns islands ~1,000 km out,
    // and framing that whole box landed the camera in the open Pacific at 2,885 km.
    // A box that is both bigger than any city and not centred on its own geocoded
    // location falls back to a metro box on that location. Everything else — every
    // city, every state, every country, parks and streets — frames untouched.
    //
    // EXCEPT when the caller asked for an overview outright ("show me an overview
    // of Hawaii", voice `viewMode: 'overview'` — gevActions.js). That is an explicit
    // request for the whole administrative area, so the sanity gate stands down:
    // it exists to guess what an ambiguous place name meant, and there is nothing
    // left to guess once the user has said.
    const gateFraming =
      !explicitOverview &&
      (navigationMode === 'city-overview' ||
        navigationMode === 'region-overview');
    const framedViewport = gateFraming
      ? placeFramingViewport(viewport, lat, lng, types)
      : viewport;
    const flight = flyToViewportBounds(viewer, framedViewport, {
      duration,
      navigationMode,
      beforeFly: mayFly,
      onStart: options.onStart,
      onComplete: options.onComplete,
      onCancel: options.onCancel,
    });
    if (flight === CANCELLED_SEARCH) return CANCELLED_SEARCH;
    if (flight) {
      return {
        label,
        latitude: lat,
        longitude: lng,
        navigationMode,
        rangeM: null,
      };
    }
  }

  const shouldResolveBuilding = navigationMode === 'precise-place';
  const buildingBounds = shouldResolveBuilding
    ? await resolveBuildingBounds(
        lat,
        lng,
        query,
        options.features ??
          (options.boundaries
            ? createOverpassFeatureSource({
                boundarySource: options.boundaries,
              })
            : undefined),
        options.signal,
      )
    : null;
  const range =
    requestedRange ||
    defaultRangeForNavigationMode(navigationMode, options.forceClose);
  // Resolve the real ground height before framing, for the same reason as the
  // coordinate branch: with no detailed outline, a searched place on elevated
  // ground would otherwise be framed against sea level. Resolved before the
  // mayFly() gate so a cancellation still wins the race.
  const flyLat = buildingBounds?.lat ?? lat;
  const flyLon = buildingBounds?.lon ?? lng;
  const ground = options.ground || null;
  await ground?.resolveGroundFloorCellsBounded?.([
    { lat: flyLat, lon: flyLon },
  ]);
  const searchGroundElevation = ground?.cachedGroundFloor?.(flyLat, flyLon);
  if (!mayFly()) return CANCELLED_SEARCH;
  const flight = flyToLandmark(viewer, flyLat, flyLon, {
    range,
    pitch: buildingPitch(buildingBounds),
    heading: 30,
    buildingHeight: 30,
    buildingBounds: isUnavailableCapability(buildingBounds)
      ? null
      : buildingBounds,
    ...(Number.isFinite(searchGroundElevation)
      ? { groundElevation: searchGroundElevation }
      : {}),
    ground,
    duration,
    onStart: options.onStart,
    onComplete: options.onComplete,
    onCancel: options.onCancel,
  });
  return {
    label,
    latitude: lat,
    longitude: lng,
    navigationMode: requestedRange
      ? 'explicit-range'
      : options.forceClose
        ? navigationMode.replace('-overview', '-close')
        : navigationMode,
    rangeM: Math.round(flight.range),
    ...(isUnavailableCapability(buildingBounds)
      ? { outlineUnavailable: true, message: 'Detailed outline unavailable' }
      : {}),
  };
}

/** Places {low,high} viewport → the geocode {southwest,northeast} bounds shape
 *  flyToViewportBounds consumes (used when the Places recovery replaces a geocode). */
function placesViewportToBounds(vp) {
  const low = vp?.low;
  const high = vp?.high;
  if (
    ![low?.latitude, low?.longitude, high?.latitude, high?.longitude].every(
      Number.isFinite,
    )
  )
    return null;
  return {
    southwest: { lat: low.latitude, lng: low.longitude },
    northeast: { lat: high.latitude, lng: high.longitude },
  };
}

/**
 * Map a geocode result's `types` to a camera-framing mode. Exported for tests.
 * Parks/campuses/lakes and streets are NOT precise POIs: flying to "Zilker Park" at
 * building range lands on a random rooftop, and a `route` result framed at 250 m looks
 * like the camera picked one arbitrary building on the street (field test 8 / rootcause
 * doc §3) — both frame their geocode viewport instead.
 */
export function geocodeNavigationMode(types) {
  const values = new Set(types);
  if (
    values.has('country') ||
    values.has('continent') ||
    values.has('macro_region') ||
    values.has('maritime_basin') ||
    values.has('administrative_area_level_1') ||
    values.has('administrative_area_level_2')
  ) {
    return 'region-overview';
  }
  if (values.has('locality') || values.has('postal_town'))
    return 'city-overview';
  if (
    values.has('sublocality') ||
    values.has('sublocality_level_1') ||
    values.has('neighborhood') ||
    values.has('postal_code')
  ) {
    return 'neighborhood-close';
  }
  if (values.has('route') || values.has('intersection'))
    return 'street-corridor';
  if (
    values.has('park') ||
    values.has('natural_feature') ||
    values.has('campus') ||
    values.has('university') ||
    values.has('airport') ||
    values.has('stadium') ||
    values.has('amusement_park') ||
    values.has('zoo') ||
    values.has('cemetery') ||
    values.has('shopping_mall')
  ) {
    return 'area-overview';
  }
  return 'precise-place';
}

/**
 * Region-scale span (bbox diagonal, km) above which a geocode viewport is a natural
 * REGION (mountain range, desert, sea) rather than a place: framing the whole box
 * would fly the camera to space, so we frame a representative swath instead.
 * Sized so real parks/lakes (Tahoe ~50 km) keep full framing while ranges
 * (Rockies ~2,700 km, Alps ~880 km) go swath.
 */
export const REGION_SWATH_SPAN_KM = 400;

/** Capped camera range for the representative swath (regional scale, not space). */
const REGION_SWATH_RANGE_M = 280000;

/** Oblique cinematic tilt for the swath — matches the annotation-assist angle. */
const REGION_SWATH_PITCH_DEG = -35;

/** Mean km per degree of latitude (WGS84), the basis for every span estimate here. */
const KM_PER_DEGREE = 111.32;

/**
 * Measure a geocode {southwest,northeast} box. Pure; shared by the region-swath
 * and locality-sanity heuristics so both read the antimeridian the same way.
 * @param {{southwest:{lat:number,lng:number}, northeast:{lat:number,lng:number}}|null} viewport
 * @returns {null | {latSpanDeg:number, lonSpanDeg:number, latSpanKm:number,
 *   lonSpanKm:number, spanKm:number, centerLat:number, centerLng:number}}
 */
function viewportMetrics(viewport) {
  const southwest = viewport?.southwest;
  const northeast = viewport?.northeast;
  if (
    !Number.isFinite(southwest?.lat) ||
    !Number.isFinite(southwest?.lng) ||
    !Number.isFinite(northeast?.lat) ||
    !Number.isFinite(northeast?.lng)
  ) {
    return null;
  }

  const latSpanDeg = northeast.lat - southwest.lat;
  const rawLonDiff = northeast.lng - southwest.lng;
  // Longitude span measured the short way round so an antimeridian-crossing box
  // (Pacific features) doesn't read as ~340° wide, while preserving full 360°
  // polar/global bands ([-180, 180]) instead of collapsing them modulo 360 to 0°.
  const lonSpanDeg =
    rawLonDiff >= 360 - 1e-6 ? 360 : ((rawLonDiff % 360) + 360) % 360;
  const centerLat = (southwest.lat + northeast.lat) / 2;
  let centerLng = lonSpanDeg >= 360 - 1e-6 ? 0 : southwest.lng + lonSpanDeg / 2;
  if (centerLng > 180) centerLng -= 360;

  const latSpanKm = Math.abs(latSpanDeg) * KM_PER_DEGREE;
  const lonSpanKm = lonSpanDeg * KM_PER_DEGREE * Math.cos(toRadians(centerLat));
  return {
    latSpanDeg,
    lonSpanDeg,
    latSpanKm,
    lonSpanKm,
    spanKm: hypot2(latSpanKm, lonSpanKm),
    centerLat,
    centerLng,
  };
}

/**
 * Diagonal span (km) above which a geocode viewport is bigger than any city, so
 * the off-centre test below is worth applying. Every locality Google returns is
 * far under this (the widest measured is Anchorage at ~135 km), so a city can
 * never be gated on span alone.
 */
export const PLACE_VIEWPORT_MAX_SPAN_KM = 300;

/**
 * Fraction of a viewport's diagonal that its own geocoded location may sit away
 * from the box centre before the box is judged NOT to be centred on the place.
 *
 * A prefecture-level geocode can have a box that is mostly ocean. Tokyo Metropolis
 * includes the Izu and Ogasawara chains ~1,000 km out, putting the centroid far from the
 * city.
 *
 * Neither span nor offset alone separates that from a legitimately huge region;
 * the ratio does. Measured against the live Geocoding API:
 *
 *   gated    Tokyo      2,462 km box, anchor  977 km off  → ratio 0.397
 *            Hawaii     2,642 km box, anchor 1,204 km off → ratio 0.456
 *   not      Nunavut    4,394 km box, anchor   426 km off → ratio 0.097
 *            Alaska     3,820 km box, anchor   337 km off → ratio 0.088
 *            Japan      4,047 km box, anchor   357 km off → ratio 0.088
 *            Newfoundl. 1,834 km box, anchor   132 km off → ratio 0.072
 *            Texas      1,725 km box, anchor    90 km off → ratio 0.052
 *            California 1,398 km box, anchor    56 km off → ratio 0.040
 *
 * 0.15 sits in the 2.2x gap between the two groups. States and provinces keep
 * whole-place framing — "California" must still frame California.
 */
export const PLACE_ANCHOR_OFFSET_RATIO = 0.15;

/**
 * Half-extent of the box synthesized when the gate trips — a 40 x 40 km square,
 * matching the hand-tuned city pills (Tokyo's own pill is 42 x 34 km). Framing a
 * box rather than picking a range keeps the flight on the same tested code path
 * the pills use, so a gated search and its pill land at the same scale.
 */
const PLACE_FALLBACK_HALF_SPAN_KM = 20;

/**
 * Sanity-gate a geocode viewport before framing it. Pure — exported for unit tests.
 *
 * Returns the viewport unchanged unless the box is BOTH bigger than any city AND
 * not actually centred on its own geocoded location; in that case it returns a
 * metro box around `geometry.location` (Tokyo proper) instead of the box centroid
 * (a point in the open Pacific).
 *
 * `country` results are deliberately EXEMPT. Several countries have the identical
 * pathology from overseas territories — France 12,262 km / ratio 0.387, Portugal
 * 0.378, Ecuador 0.303, Chile 0.256, Spain 0.216 — but country framing is shipped,
 * demoed behavior that no one has reviewed a change to, and reframing a country to
 * a 40 km box is a much bigger call than fixing a prefecture. Left as-is on purpose;
 * flagged for the owner rather than changed silently.
 *
 * @param {{southwest:{lat:number,lng:number}, northeast:{lat:number,lng:number}}|null} viewport
 * @param {number} anchorLat Geocode result latitude (`geometry.location`).
 * @param {number} anchorLng Geocode result longitude.
 * @param {string[]} [types] Raw geocode result types, used only for the country exemption.
 * @returns {{southwest:{lat:number,lng:number}, northeast:{lat:number,lng:number}}|null}
 */
export function placeFramingViewport(
  viewport,
  anchorLat,
  anchorLng,
  types = [],
) {
  if (
    Array.isArray(types) &&
    (types.includes('country') ||
      types.includes('continent') ||
      types.includes('macro_region') ||
      types.includes('maritime_basin'))
  )
    return viewport;
  const metrics = viewportMetrics(viewport);
  if (!metrics || metrics.spanKm <= PLACE_VIEWPORT_MAX_SPAN_KM) return viewport;
  if (!Number.isFinite(anchorLat) || !Number.isFinite(anchorLng))
    return viewport;

  const offsetKm = greatCircleKm(
    { lat: anchorLat, lon: anchorLng },
    { lat: metrics.centerLat, lon: metrics.centerLng },
  );
  if (offsetKm <= metrics.spanKm * PLACE_ANCHOR_OFFSET_RATIO) return viewport;

  const latHalfDeg = PLACE_FALLBACK_HALF_SPAN_KM / KM_PER_DEGREE;
  // Guard the cosine so a near-polar anchor cannot blow the longitude half-extent up.
  const cosLat = Math.max(0.05, Math.cos(toRadians(anchorLat)));
  const lngHalfDeg = PLACE_FALLBACK_HALF_SPAN_KM / (KM_PER_DEGREE * cosLat);
  return {
    southwest: {
      lat: Math.max(-89.9, anchorLat - latHalfDeg),
      lng: wrapLongitude(anchorLng - lngHalfDeg),
    },
    northeast: {
      lat: Math.min(89.9, anchorLat + latHalfDeg),
      lng: wrapLongitude(anchorLng + lngHalfDeg),
    },
  };
}

/**
 * Natural-region framing heuristic. Pure — exported for unit tests. Given
 * geocode {southwest,northeast} bounds, decide whether to frame the full
 * viewport or a capped oblique swath over the feature's center, looking along
 * the feature's long axis.
 *
 * @param {{southwest:{lat:number,lng:number}, northeast:{lat:number,lng:number}}|null} viewport
 * @returns {null
 *   | {mode:'full', spanKm:number}
 *   | {mode:'swath', spanKm:number, centerLat:number, centerLng:number,
 *      rangeM:number, pitchDeg:number, headingDeg:number}}
 */
export function regionFramingPlan(viewport) {
  const metrics = viewportMetrics(viewport);
  if (!metrics) return null;
  const { latSpanKm, lonSpanKm, spanKm, centerLat, centerLng } = metrics;

  if (spanKm <= REGION_SWATH_SPAN_KM) return { mode: 'full', spanKm };

  return {
    mode: 'swath',
    spanKm,
    centerLat,
    centerLng,
    rangeM: REGION_SWATH_RANGE_M,
    pitchDeg: REGION_SWATH_PITCH_DEG,
    // Look along the feature's long axis so the swath reads as the range receding
    // toward the horizon (N-S ranges → face north, E-W ranges → face east).
    headingDeg: latSpanKm >= lonSpanKm ? 0 : 90,
  };
}

function defaultRangeForNavigationMode(mode, forceClose) {
  // Fallback ranges when the geocode has no usable viewport to frame.
  if (mode === 'area-overview') return 1400;
  if (mode === 'street-corridor') return 900;
  if (!forceClose && (mode === 'city-overview' || mode === 'region-overview'))
    return PICKED_PLACE_RANGE_M[mode];
  return 250;
}

/**
 * Ranges for a place picked from the search box's suggestions that has no
 * extent to frame, or is better seen close than whole (an airport's extent,
 * padded as a city's is, would be seen from over 10 km up). A picked house or
 * shop keeps the 250 m a typed coordinate gets. A searched city or region
 * without bounds takes its range from here too.
 */
const PICKED_PLACE_RANGE_M = Object.freeze({
  'region-overview': 400000,
  'city-overview': 12000,
  'neighborhood-close': 1400,
  'street-corridor': 900,
  'area-overview': 1400,
  'precise-place': 250,
});
/** An airport is seen whole, runways and terminals, from about 1.7 km up. */
const PICKED_AIRPORT_RANGE_M = 3000;

/** The most longitude an extent spans and still has two distinct edges. */
const FULL_TURN_LON_DEG = 359.99;
/** Latitude an extent's edges are held inside, so padding never inverts it. */
const EXTENT_POLE_LAT_DEG = 89.85;

/**
 * A Photon extent (`[west, north, east, south]`) as the `{southwest,
 * northeast}` bounds viewportMetrics reads, or null when there is no area
 * to frame. West east of east runs across the date line, as viewportMetrics
 * reads it; a span of a whole turn is held just under one, since a full
 * 360° reads as none; the edges are held off the poles, so padding a polar
 * box never turns it inside out; and a single point is no extent.
 * @param {?number[]} extent
 * @returns {?{southwest: {lat: number, lng: number}, northeast: {lat: number, lng: number}}}
 */
function pickedExtentBounds(extent) {
  if (!Array.isArray(extent) || extent.length !== 4) return null;
  const [west, north, east, south] = extent;
  if (![west, north, east, south].every(Number.isFinite)) return null;
  if ([north, south].some((lat) => Math.abs(lat) > 90)) return null;
  if ([west, east].some((lon) => Math.abs(lon) > 180)) return null;
  const hold = (lat) =>
    Math.max(-EXTENT_POLE_LAT_DEG, Math.min(EXTENT_POLE_LAT_DEG, lat));
  const low = hold(Math.min(north, south));
  const high = hold(Math.max(north, south));
  const lonSpan = west > east ? east + 360 - west : east - west;
  if (high - low <= 0 && lonSpan <= 0) return null;
  return {
    southwest: { lat: low, lng: west },
    northeast: {
      lat: high,
      lng:
        lonSpan >= FULL_TURN_LON_DEG
          ? wrapLongitude(west + FULL_TURN_LON_DEG)
          : east,
    },
  };
}

/**
 * How a place picked from the search box's suggestions is framed, at its own
 * scale and never by what the basemap draws. Pure; exported for tests.
 *
 * A city or region frames its extent, gated as a searched one is
 * (placeFramingViewport); a natural feature (a strait, a lake, a range)
 * frames its extent, or a swath when it is region-sized (regionFramingPlan).
 * Everything else, and a place with no extent, is flown to at its kind's
 * range.
 * @param {{lat: number, lon: number, types?: string[], extent?: ?number[]}} place
 *   `types` as geocodeNavigationMode reads them; `extent` as Photon gives it,
 *   `[west, north, east, south]`.
 * @returns {{navigationMode: string} & (
 *   {mode: 'viewport', viewport: object}
 *   | {mode: 'swath', centerLat: number, centerLng: number, rangeM: number,
 *      pitchDeg: number, headingDeg: number}
 *   | {mode: 'range', rangeM: number})}
 */
export function pickedPlaceFraming({ lat, lon, types = [], extent = null }) {
  const kinds = Array.isArray(types) ? types : [];
  const navigationMode = geocodeNavigationMode(kinds);
  const viewport = pickedExtentBounds(extent);
  if (
    viewport &&
    (navigationMode === 'city-overview' || navigationMode === 'region-overview')
  )
    return {
      mode: 'viewport',
      navigationMode,
      viewport: placeFramingViewport(viewport, lat, lon, kinds),
    };
  if (viewport && kinds.includes('natural_feature')) {
    const plan = regionFramingPlan(viewport);
    if (plan?.mode === 'swath')
      return { ...plan, mode: 'swath', navigationMode };
    return { mode: 'viewport', navigationMode, viewport };
  }
  return {
    mode: 'range',
    navigationMode,
    rangeM: kinds.includes('airport')
      ? PICKED_AIRPORT_RANGE_M
      : PICKED_PLACE_RANGE_M[navigationMode],
  };
}

/**
 * Fly to a place picked from the search box's suggestions, framed as
 * pickedPlaceFraming plans. Returns what flyToViewportBounds or
 * flyToLandmark returned, with the plan's `navigationMode`.
 * @param {object} viewer
 * @param {{lat: number, lon: number, types?: string[], extent?: ?number[]}} place
 * @param {{duration?: number, onStart?: Function, onComplete?: Function,
 *   onCancel?: Function}} [options]
 */
export function flyToPickedPlace(viewer, place, options = {}) {
  const plan = pickedPlaceFraming(place);
  const hooks = {
    duration: finitePositive(options.duration) || 3.0,
    onStart: options.onStart ?? null,
    onComplete: options.onComplete ?? null,
    onCancel: options.onCancel ?? null,
  };
  if (plan.mode === 'viewport') {
    const flight = flyToViewportBounds(viewer, plan.viewport, {
      ...hooks,
      navigationMode: plan.navigationMode,
    });
    return flight && { ...flight, navigationMode: plan.navigationMode };
  }
  const swath = plan.mode === 'swath';
  const flight = flyToLandmark(
    viewer,
    swath ? plan.centerLat : place.lat,
    swath ? plan.centerLng : place.lon,
    {
      range: plan.rangeM,
      pitch: swath ? plan.pitchDeg : -35,
      heading: swath ? plan.headingDeg : 0,
      buildingHeight: 0,
      ...hooks,
    },
  );
  return {
    ...flight,
    navigationMode: swath ? 'natural-region-swath' : plan.navigationMode,
  };
}

function shouldFrameGeocodeViewport(mode) {
  return (
    mode === 'region-overview' ||
    mode === 'city-overview' ||
    mode === 'area-overview' ||
    mode === 'street-corridor'
  );
}

function flyToViewportBounds(viewer, viewport, options = {}) {
  const {
    duration = 3.0,
    beforeFly = null,
    onStart = null,
    onComplete = null,
    onCancel = null,
    navigationMode = 'overview',
  } = options;
  const southwest = viewport?.southwest;
  const northeast = viewport?.northeast;
  if (
    !Number.isFinite(southwest?.lat) ||
    !Number.isFinite(southwest?.lng) ||
    !Number.isFinite(northeast?.lat) ||
    !Number.isFinite(northeast?.lng)
  ) {
    return false;
  }

  // Pad from the SHORT-way-round longitude span. Raw subtraction breaks any box
  // that crosses the antimeridian: Alaska (sw 172.3E, ne -130.0) subtracts to
  // -302, and a 0.4-degree metro box straddling the dateline subtracts to -359.6,
  // whose 12% padding alone is 43 degrees — that box framed 86.7 degrees of ocean
  // instead of a city. Cesium's Rectangle does NOT normalize past +/-180, so the
  // padded edges are wrapped here into a proper east<west crossing rectangle.
  const metrics = viewportMetrics(viewport);
  const latitudePadding = Math.max(0.05, Math.abs(metrics.latSpanDeg) * 0.12);
  const longitudePadding = Math.max(0.05, metrics.lonSpanDeg * 0.12);
  const paddedLonSpan = metrics.lonSpanDeg + longitudePadding * 2;
  const south = Math.max(-89.9, southwest.lat - latitudePadding);
  const north = Math.min(89.9, northeast.lat + latitudePadding);
  const rect =
    paddedLonSpan >= 360
      ? { west: -180, south, east: 180, north }
      : {
          west: wrapLongitude(southwest.lng - longitudePadding),
          south,
          east: wrapLongitude(
            southwest.lng + metrics.lonSpanDeg + longitudePadding,
          ),
          north,
        };
  if (typeof beforeFly === 'function' && beforeFly() === false)
    return CANCELLED_SEARCH;
  // A newer arrival retires the last one's ground check, as flyToLandmark's does.
  cancelCameraArrival(viewer);
  callSafely(onStart);
  const completed = () => callSafely(onComplete);
  const cancelled = () => callSafely(onCancel);
  const jump = startGlobeJump(
    viewer,
    {
      view: { destination: { rect } },
      place: { lat: metrics.centerLat, lon: metrics.centerLng },
    },
    { onComplete: completed, onCancel: cancelled },
  );
  if (!jump)
    cameraOf(viewer).flyTo(
      { rect },
      {
        durationS: duration,
        endFrame: 'world',
        onComplete: completed,
        onCancel: cancelled,
      },
    );
  // Same short-way-round rule for the reported centre: averaging raw longitudes
  // puts a dateline-crossing box's centre on the opposite side of the planet.
  return {
    targetPosition: fromDegrees(metrics.centerLng, metrics.centerLat, 0),
    boundingRadius: 0,
    range: null,
    viewBounds: viewport,
    navigationMode,
    durationMs: jump ? jump.ms : duration * 1000,
  };
}

function normalizeBuildingBounds(bounds) {
  if (!bounds) return null;
  const height = finitePositive(bounds.height);
  const width = finitePositive(bounds.width);
  const depth = finitePositive(bounds.depth);
  if (!height || !width || !depth) return null;
  return { ...bounds, height, width, depth };
}

function buildingBoundingRadius(bounds) {
  const halfHeight = bounds.height / 2;
  const halfWidth = bounds.width / 2;
  const halfDepth = bounds.depth / 2;
  return hypot3(halfHeight, halfWidth, halfDepth) * 1.18;
}

function buildingPitch(bounds) {
  if (!bounds) return -25;
  const footprint = Math.max(bounds.width, bounds.depth);
  const ratio = bounds.height / Math.max(footprint, 1);
  if (ratio >= 2.5) return -12;
  if (ratio >= 1.2) return -22;
  if (ratio <= 0.35) return -45;
  return -32;
}

async function resolveBuildingBounds(
  lat,
  lon,
  query,
  features = applicationServices.features,
  signal,
) {
  try {
    const candidates = await features.getFocusFootprints(
      { lat, lon },
      { signal },
    );
    if (isUnavailableCapability(candidates)) return candidates;
    return selectBuildingBounds(
      Array.isArray(candidates) ? candidates : [],
      lat,
      lon,
      query,
    );
  } catch {
    return null;
  }
}

function selectBuildingBounds(elements, targetLat, targetLon, query) {
  const queryWords = normalizedWords(query);
  const candidates = [];
  for (const element of elements) {
    const coordinates = element.coordinates;
    if (coordinates.length < 3) continue;
    const bounds = coordinateBounds(coordinates, targetLat);
    if (!bounds || bounds.width < 2 || bounds.depth < 2) continue;
    const names = element.names;
    const center = element.center || averageCoordinate(coordinates);
    const distanceM = greatCircleMeters(
      { lat: targetLat, lon: targetLon },
      center,
    );
    const nameWords = normalizedWords(
      [names.primary, names.english, names.official, names.alternate]
        .filter(Boolean)
        .join(' '),
    );
    const nameScore = wordOverlap(queryWords, nameWords);
    const containsTarget = pointInPolygon(targetLon, targetLat, coordinates);
    const height =
      element.heightM ??
      Math.max(12, Math.min(80, Math.max(bounds.width, bounds.depth) * 0.8));
    candidates.push({
      lat: center.lat,
      lon: center.lon,
      height,
      width: bounds.width,
      depth: bounds.depth,
      osmName: names.primary || names.english || null,
      osmType: element.provenance?.type,
      osmId: element.provenance?.id,
      score: nameScore * 1000 + (containsTarget ? 500 : 0) - distanceM,
    });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const { score, ...best } = candidates[0];
  return best;
}

function coordinateBounds(coordinates, latitude) {
  const latitudes = coordinates.map((point) => point.lat);
  const longitudes = coordinates.map((point) => point.lon);
  const south = Math.min(...latitudes);
  const north = Math.max(...latitudes);
  const west = Math.min(...longitudes);
  const east = Math.max(...longitudes);
  return {
    width: greatCircleMeters(
      { lat: latitude, lon: west },
      { lat: latitude, lon: east },
    ),
    depth: greatCircleMeters(
      { lat: south, lon: west },
      { lat: north, lon: west },
    ),
  };
}

function averageCoordinate(coordinates) {
  const total = coordinates.reduce(
    (sum, point) => ({
      lat: sum.lat + point.lat,
      lon: sum.lon + point.lon,
    }),
    { lat: 0, lon: 0 },
  );
  return {
    lat: total.lat / coordinates.length,
    lon: total.lon / coordinates.length,
  };
}

function normalizedWords(value) {
  return new Set(
    String(value || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((word) => word.length > 2),
  );
}

function wordOverlap(left, right) {
  let matches = 0;
  for (const word of left) {
    if (right.has(word)) matches++;
  }
  return matches;
}

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
