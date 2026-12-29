/**
 * One kind of thing near, or far from, another (OpenStreetMap places, or a
 * live layer's records): where to search for the other kind and how far the
 * nearest one is. Straight lines between points (a centre, for an outline).
 *
 * @module data/osmRelation
 */
import { approxDistanceKm } from './approxDistance.js';
import { isSameOsmSite } from '../layers/osmPlaces/model.js';

const KM_PER_DEG = 111.32;
/** Slack over the flat-earth sum, so rounding never drops an edge place. */
const MARGIN = 1.01;

const wrapLon = (lon) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
/** Degrees going east from one longitude to another. */
const eastward = (from, to) => (((to - from) % 360) + 360) % 360;

/**
 * A [west, south, east, north] box grown by a distance on every side, across
 * the antimeridian where it reaches it (west > east).
 * @param {number[]} box
 * @param {number} km
 * @returns {number[]}
 */
export function growBox([west, south, east, north], km) {
  const dLat = (km / KM_PER_DEG) * MARGIN;
  const s = Math.max(-90, south - dLat);
  const n = Math.min(90, north + dLat);
  const cos = Math.cos((Math.max(Math.abs(s), Math.abs(n)) * Math.PI) / 180);
  const dLon = dLat / Math.max(cos, 1e-9);
  const width = west <= east ? east - west : eastward(west, east);
  return width + 2 * dLon >= 360
    ? [-180, s, 180, n]
    : [wrapLon(west - dLon), s, wrapLon(east + dLon), n];
}

/**
 * The parts of a box inside `within`, as [west, south, east, north] with
 * longitudes counted in degrees east of the west side of `within`.
 */
function partsInside([west, south, east, north], within) {
  const [w0, s0, e0, n0] = within;
  const s = Math.max(south, s0);
  const n = Math.min(north, n0);
  if (s >= n) return [];
  const span = w0 <= e0 ? e0 - w0 : eastward(w0, e0);
  const width = west <= east ? east - west : eastward(west, east);
  const start = eastward(w0, west);
  // A box that starts before the west side reaches it from a turn earlier.
  return [start, start - 360]
    .map((from) => [Math.max(0, from), s, Math.min(span, from + width), n])
    .filter(([w, , e]) => w < e);
}

/**
 * Few boxes of at most `maxDeg2` square degrees that together hold every
 * wanted box, as far as it lies in `within`. Empty ground between them is
 * left out.
 * @param {number[][]} wanted
 * @param {object} options
 * @param {number[]} options.within
 * @param {number[][]} [options.touching] Keep only the wanted boxes that
 *   touch one of these (the parts of an outline).
 * @param {number} options.maxDeg2
 * @param {number} options.maxBoxes
 * @returns {number[][]|null} Null when it would take more than `maxBoxes`.
 */
export function coverBoxes(
  wanted,
  { within, touching = null, maxDeg2, maxBoxes },
) {
  const inside = (boxes) => boxes.flatMap((box) => partsInside(box, within));
  const parts = touching && inside(touching);
  const pieces = inside(wanted).filter(
    ([w, s, e, n]) =>
      !parts || parts.some((p) => p[0] < e && p[2] > w && p[1] < n && p[3] > s),
  );
  // Rounding must not carry a box over the limit.
  const most = maxDeg2 * 0.999;
  const found = [];
  const cover = (some) => {
    if (!some.length) return true;
    const box = some.reduce(
      ([w, s, e, n], p) => [
        Math.min(w, p[0]),
        Math.min(s, p[1]),
        Math.max(e, p[2]),
        Math.max(n, p[3]),
      ],
      [Infinity, Infinity, -Infinity, -Infinity],
    );
    const size = [box[2] - box[0], box[3] - box[1]];
    const count = Math.ceil((size[0] * size[1]) / most);
    if (count <= 1) {
      found.push(box);
      return found.length <= maxBoxes;
    }
    const axis = size[0] >= size[1] ? 0 : 1;
    const cut = box[axis] + (size[axis] * Math.floor(count / 2)) / count;
    const upTo = (p) =>
      p.map((v, i) => (i === axis + 2 ? Math.min(v, cut) : v));
    const from = (p) => p.map((v, i) => (i === axis ? Math.max(v, cut) : v));
    return (
      cover(some.filter((p) => p[axis] < cut).map(upTo)) &&
      cover(some.filter((p) => p[axis + 2] > cut).map(from))
    );
  };
  if (!cover(pieces)) return null;
  return found.map(([w, s, e, n]) => [
    wrapLon(within[0] + w),
    s,
    wrapLon(within[0] + e),
    n,
  ]);
}

/**
 * Finds the nearest of `others` to a place, or null when there is none. The
 * place itself never counts; with `sameKind`, neither does its second mapping
 * (a node and an outline of one site).
 * @param {object[]} others Records with `id`, `lat` and `lon`.
 * @returns {(place: object, options?: {sameKind?: boolean}) => {km: number, place: object}|null}
 */
export function nearestAmong(others) {
  // Sorted by latitude, the search stops where latitude alone is too far.
  const sorted = others.slice().sort((a, b) => a.lat - b.lat);
  return (place, { sameKind = false } = {}) => {
    let best = null;
    /** False once nothing further this way can be nearer. */
    const look = (other) => {
      if (best && Math.abs(other.lat - place.lat) * KM_PER_DEG > best.km)
        return false;
      if (other.id === place.id) return true;
      const km = approxDistanceKm(place.lat, place.lon, other.lat, other.lon);
      if (best && km >= best.km) return true;
      if (sameKind && isSameOsmSite(place, other)) return true;
      best = { km, place: other };
      return true;
    };
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].lat < place.lat) lo = mid + 1;
      else hi = mid;
    }
    let down = lo - 1;
    let up = lo;
    let south = down >= 0;
    let north = up < sorted.length;
    while (south || north) {
      if (south) south = look(sorted[down--]) && down >= 0;
      if (north) north = look(sorted[up++]) && up < sorted.length;
    }
    return best;
  };
}

/**
 * How far around a place a box was searched, in km: nothing nearer than this
 * was missed.
 * @param {{lat: number, lon: number}} place
 * @param {number[]} box Searched box.
 */
export function searchedKm(place, [west, south, east, north]) {
  const toSide =
    Math.min(eastward(west, place.lon), eastward(place.lon, east)) *
    Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);
  const toPole = Math.min(place.lat - south, north - place.lat);
  return Math.min(toSide, toPole) * KM_PER_DEG;
}
