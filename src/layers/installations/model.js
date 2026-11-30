import { toRadians } from '../../geo/vector.js';
import { EARTH_RADIUS_M } from '../../geoDistance.js';
import { hexColor } from '../../render/color.js';
import { COLOR_BY_CLASS, GOOGLE_MILITARY_PLACE_TYPES } from './policy.js';

/**
 * Allocation-free spherical distance used only as a conservative rejection
 * pass before the exact ellipsoidal geodesic calculation.
 */
export function approximateSurfaceDistanceM(
  latitudeARad,
  longitudeARad,
  latitudeBDeg,
  longitudeBDeg,
) {
  const latitudeBRad = toRadians(latitudeBDeg);
  const longitudeBRad = toRadians(longitudeBDeg);
  const latitudeDelta = latitudeBRad - latitudeARad;
  const longitudeDelta = Math.atan2(
    Math.sin(longitudeBRad - longitudeARad),
    Math.cos(longitudeBRad - longitudeARad),
  );
  const sinLatitude = Math.sin(latitudeDelta / 2);
  const sinLongitude = Math.sin(longitudeDelta / 2);
  const haversine =
    sinLatitude * sinLatitude +
    Math.cos(latitudeARad) *
      Math.cos(latitudeBRad) *
      sinLongitude *
      sinLongitude;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

/** The record's class colour, as a renderer colour (`[r, g, b, a]`). */
export function colorFor(record) {
  return hexColor(COLOR_BY_CLASS[record.class] || '#9ca6b0');
}

/**
 * Classify a Places text-search result without turning a name match into a
 * mapped military-land claim. Google currently has no documented military
 * Places type, so ordinary results remain visually distinct candidates; the
 * explicit branch is retained for any source response that does carry one.
 * @param {object} place Google Places result.
 * @returns {string|null} Installation class, or null when not authoritative.
 */
export function classifyGoogleMilitaryPlace(place) {
  const types = new Set(
    [place?.primaryType, ...(Array.isArray(place?.types) ? place.types : [])]
      .map((value) =>
        String(value || '')
          .trim()
          .toLowerCase(),
      )
      .filter(Boolean),
  );
  return [...types].some((type) => GOOGLE_MILITARY_PLACE_TYPES.has(type))
    ? 'military_land'
    : 'places_candidate';
}

/** @param {object} record @returns {string} Human-readable source attribution. */
export function installationSourceLabel(record) {
  const names = [
    ...new Set(
      (Array.isArray(record?.sources) ? record.sources : [])
        .map((source) => String(source?.name || '').trim())
        .filter(Boolean),
    ),
  ];
  return names.join(' + ') || 'Unknown mapped source';
}

/**
 * Whether a record belongs to the REQUESTED box (the proxy snaps it outward,
 * ~5.5 km cells). Nodes: centre inside. Footprints: bbox overlap (Overpass
 * returns intersecting features). Ways/relations without a footprint: kept,
 * extent unknown.
 *
 * @param {{latitude:number, longitude:number, footprint:?Array, osmType:?string}} record
 * @param {{south:number, west:number, north:number, east:number}} box Requested viewport.
 * @returns {boolean}
 */
export function installationWithinViewport(record, box) {
  if (!record || !box) return false;
  const { latitude, longitude, footprint } = record;
  const centreInside =
    latitude >= box.south &&
    latitude <= box.north &&
    longitude >= box.west &&
    longitude <= box.east;
  if (centreInside) return true;
  const footprints =
    record.footprints?.map((rings) => rings[0]) ||
    (footprint?.length ? [footprint] : []);
  if (footprints.length)
    return footprints.some((footprint) => {
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const [lon, lat] of footprint) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      return (
        maxLat >= box.south &&
        minLat <= box.north &&
        maxLon >= box.west &&
        minLon <= box.east
      );
    });
  // Unknown extent: inclusive. Only a point feature may be excluded on centre.
  return record.osmType !== 'node';
}
