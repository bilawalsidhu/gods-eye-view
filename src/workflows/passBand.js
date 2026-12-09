/**
 * The ground a satellite's field covers beside its track during one pass, as
 * areas for the map: a swath centred on the track, or a radar's ring off to
 * the side it would look. Drawn with the pass's path, so the band shows
 * where the sensor actually looks rather than straight down.
 */
import {
  destinationPoint,
  greatCircleKm,
  initialBearingDeg,
  wrapLon,
} from '../geoDistance.js';

/** How far past the place's reach the band runs along the track (km). */
const BAND_MARGIN_KM = 300;

/**
 * The band of `field` (`{inner_km, outer_km, side}`, km across the track;
 * `side` null for a field on both sides of it) along `track` (`[{lat, lon}]`,
 * longitudes possibly past ±180°), only where the track comes within the
 * field's width, the place's `reachKm` and a margin of `centre`. One ring per
 * band, each `[{lat, lon}]` and closed; none for a band that would cross
 * ±180° (the map draws areas the short way round).
 * @returns {Array<Array<{lat: number, lon: number}>>}
 */
export function passBands(track, field, centre, reachKm = 0) {
  const inner = Number(field?.inner_km);
  const outer = Number(field?.outer_km);
  if (
    !Array.isArray(track) ||
    !centre ||
    !Number.isFinite(inner) ||
    !(outer > inner)
  )
    return [];
  const limitKm = outer + Math.max(0, reachKm) + BAND_MARGIN_KM;
  const distances = track.map((point) =>
    greatCircleKm(centre, { lat: point.lat, lon: wrapLon(point.lon) }),
  );
  // The stretch of track round its nearest point that stays within reach.
  let first = distances.indexOf(Math.min(...distances));
  if (first < 0 || distances[first] > limitKm) return [];
  let last = first;
  while (first > 0 && distances[first - 1] <= limitKm) first -= 1;
  while (last < track.length - 1 && distances[last + 1] <= limitKm) last += 1;
  const stretch = track.slice(first, last + 1);
  if (stretch.length < 2) return [];
  const headings = stretch.map((point, index) => {
    const from = stretch[Math.max(0, index - 1)];
    const to = stretch[Math.min(stretch.length - 1, index + 1)];
    return initialBearingDeg(from.lat, from.lon, to.lat, to.lon);
  });
  // Across the track, km: positive to the right of the way it moves.
  const spans =
    field.side === 'right'
      ? [[inner, outer]]
      : field.side === 'left'
        ? [[-outer, -inner]]
        : inner > 0
          ? [
              [-outer, -inner],
              [inner, outer],
            ]
          : [[-outer, outer]];
  const offset = (km) =>
    stretch.map((point, index) =>
      destinationPoint(point.lat, point.lon, headings[index] + 90, km * 1000),
    );
  const bands = [];
  for (const [near, far] of spans) {
    const ring = [...offset(near), ...offset(far).reverse()];
    ring.push({ ...ring[0] });
    const lons = ring.map((point) => wrapLon(point.lon));
    const unwrappedSpan =
      Math.max(...ring.map((point) => point.lon)) -
      Math.min(...ring.map((point) => point.lon));
    // Over ±180° the wrapped longitudes jump; the map would draw it the
    // long way round.
    if (Math.max(...lons) - Math.min(...lons) > unwrappedSpan + 1e-6) continue;
    bands.push(
      ring.map((point, index) => ({ lat: point.lat, lon: lons[index] })),
    );
  }
  return bands;
}
