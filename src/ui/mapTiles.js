import { countryName } from '../data/wikidataCities.js';
import {
  ESRI_IMAGERY_CARD_CREDIT,
  ESRI_IMAGERY_CREDIT,
  ESRI_IMAGERY_PLACES_CARD_CREDIT,
  ESRI_IMAGERY_PLACES_CREDIT,
  ESRI_PLACES_TILES,
  ESRI_TILES,
} from '../maps/attribution.js';
import { getLocale } from '../i18n/index.js';
import { tilePosition } from '../stories/thumbs.js';

const TILE = 256;
export const TILE_MAX_LAT = 85.05112878;
export const onTileMap = (lat) =>
  Number.isFinite(lat) && Math.abs(lat) <= TILE_MAX_LAT;

/**
 * How close the card's close-up map looks, by the kind of item (the card's
 * `kind`): an airport, a fire, a vessel, a quake or a base shows its
 * surroundings; a place or a spot, its city and region with their names; a
 * camera, the block it watches. Anything else uses `default`.
 */
export const CLOSE_UP_ZOOM = Object.freeze({
  airport: 12,
  fire: 12,
  'fire perimeter': 8,
  // Moving craft show the country round them, so the map has names to read.
  aircraft: 5,
  vessel: 5,
  // A quake reads against the towns and region round it.
  earthquake: 8,
  installation: 12,
  // An airspace zone spans kilometres, often over water: the town round it.
  airspace: 10,
  // A launch site sits on a coast or plain: the town round it.
  'launch site': 10,
  // A storm spans hundreds of kilometres: the coasts and countries round it.
  storm: 5,
  // A sampled GNSS area is a hexagon some 45 km across: the region round it.
  'GNSS area': 6,
  // A news report is pinned to a city or region: the region's names.
  'news report': 8,
  // A wreck lies off a coast: the harbour towns round it.
  shipwreck: 9,
  // A mapped report (a strike, a front line) reads by the towns round it.
  report: 9,
  // A station, a sighting or a train: the town it is in.
  'air quality station': 10,
  sighting: 11,
  train: 11,
  // A bus or tram: the district it runs through.
  vehicle: 12,
  // A road segment: its streets with their names.
  'road segment': 13,
  // A place from search or a spot (a strait, a region, a town) reads by the
  // city and region names round it, not by streets it may not have.
  place: 8,
  camera: 16,
  'plate reader': 16,
  default: 14,
});

/**
 * The zoom of the close-up map for a card.
 * @param {{kind?: string}|null} card
 * @returns {number}
 */
export const closeUpZoom = (card) =>
  CLOSE_UP_ZOOM[card?.kind] ?? CLOSE_UP_ZOOM.default;

/**
 * What a card's close-up map is captioned with, when the card names its own
 * place: an airport by its name, city and country; a place from search by the
 * name the search found. Null for anything else, which the map captions with
 * the city nearest it.
 * @param {{layerId?: string, kind?: string, title?: string, place?: object, identity?: object}|null} card
 * @returns {string|null}
 */
export function closeUpPlace(card) {
  if (card?.layerId !== 'place') return null;
  const airport = card.place?.airport;
  if (airport)
    return [
      airport.name,
      airport.city,
      countryName(airport.country, getLocale()),
    ]
      .filter(Boolean)
      .join(', ');
  return card.identity?.label || card.title || null;
}

/**
 * A city as the close-up map's caption gives it: its name and its country.
 * @param {{name?: string, country?: string}|null} city
 * @returns {string}
 */
export const cityCaption = (city) =>
  city?.name
    ? [city.name, countryName(city.country, getLocale())]
        .filter(Boolean)
        .join(', ')
    : '';

const DEFAULT_CARD_IMAGERY = Object.freeze({
  tiles: ESRI_TILES,
  credit: ESRI_IMAGERY_CARD_CREDIT,
  creditFull: ESRI_IMAGERY_CREDIT,
  labels: ESRI_PLACES_TILES,
  labelsCredit: ESRI_IMAGERY_PLACES_CARD_CREDIT,
  labelsCreditFull: ESRI_IMAGERY_PLACES_CREDIT,
  closeUpLabels: true,
});
// Every running application's card imagery, newest last: the newest is drawn.
const owners = [];
/** What a hazard's close-up and a satellite's ground view draw, or null for no imagery. */
export const cardImagery = () =>
  owners.length ? owners.at(-1).look : DEFAULT_CARD_IMAGERY;
/**
 * Draw `next` on hazard close-ups and satellite ground views (fields in
 * docs/CODE-BOUNDARIES.md); null for no imagery, undefined for Esri's.
 * Returns a function that stops drawing it.
 */
export function setCardImagery(next) {
  // A registration of its own, so two owners of the same value stay apart.
  const owner = { look: cardImageryLook(next) };
  owners.push(owner);
  return () => {
    const at = owners.indexOf(owner);
    if (at >= 0) owners.splice(at, 1);
  };
}

/** `next` as setCardImagery draws it; throws a TypeError for a config it refuses. */
export function cardImageryLook(next) {
  let look = next === undefined ? DEFAULT_CARD_IMAGERY : null;
  if (next) {
    if (typeof next.tiles !== 'string')
      throw new TypeError('Card imagery needs a tile address');
    if (typeof next.credit !== 'string' || !next.credit.trim())
      throw new TypeError('Card imagery needs a credit');
    if (next.labels != null && typeof next.labels !== 'string')
      throw new TypeError('Card imagery labels need a tile address');
    if (next.closeUpLabels != null && typeof next.closeUpLabels !== 'boolean')
      throw new TypeError('Card imagery closeUpLabels must be true or false');
    const { credit } = next;
    look = {
      tiles: next.tiles,
      credit,
      creditFull: next.creditFull ?? credit,
      labels: next.labels ?? null,
      labelsCredit: next.labelsCredit ?? credit,
      labelsCreditFull:
        next.labelsCreditFull ?? next.labelsCredit ?? next.creditFull ?? credit,
      closeUpLabels: next.closeUpLabels === true,
    };
  }
  return look;
}

/** The look a hazard close-up draws: its place names only when the map sources allow them there. */
export const closeUpLook = (look) =>
  look?.labels && !look.closeUpLabels ? { ...look, labels: null } : look;

/**
 * A 3 by 3 block of tiles round a spot, each placed (in whole pixels, from
 * the spot) so the spot sits at the centre of the block and neighbouring
 * tiles meet without a seam. Rows past the poles are left out; columns wrap
 * round the antimeridian.
 * @param {number} lat
 * @param {number} lon
 * @param {number} zoom
 * @param {string} [template] The tile address. Every `{z}`, `{y}` and `{x}` is filled.
 *   Esri World Imagery unless given.
 * @returns {Array<{key: string, src: string, left: number, top: number}>}
 */
export function tileBlock(lat, lon, zoom, template = ESRI_TILES) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
  const n = 2 ** zoom;
  const { x, y } = tilePosition(lon, lat, zoom);
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  // The centre tile's corner, rounded once, so every tile is a whole
  // 256 px from the next.
  const originLeft = Math.round((cx - x) * TILE);
  const originTop = Math.round((cy - y) * TILE);
  const list = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const row = cy + dy;
      if (row < 0 || row >= n) continue;
      const column = (((cx + dx) % n) + n) % n;
      list.push({
        key: `${zoom}/${column}/${row}`,
        src: template
          .replaceAll('{z}', zoom)
          .replaceAll('{y}', row)
          .replaceAll('{x}', column),
        left: originLeft + dx * TILE,
        top: originTop + dy * TILE,
      });
    }
  return list;
}

/** Card imagery round a spot: its tiles, its place-name tiles when the look has them. */
export function imageryBlock(look, lat, lon, zoom) {
  if (!look || !onTileMap(lat)) return { tiles: [], labels: [] };
  return {
    tiles: tileBlock(lat, lon, zoom, look.tiles),
    labels: look.labels ? tileBlock(lat, lon, zoom, look.labels) : [],
  };
}

/** The credit for what imageryBlock draws. */
export const imageryCredit = (look) =>
  look?.labels
    ? { short: look.labelsCredit, full: look.labelsCreditFull }
    : { short: look?.credit, full: look?.creditFull };

/** The map position captured when an item is pinned. */
export function pinMap(lat, lon, zoom = 13) {
  return onTileMap(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lon) <= 180 &&
    Number.isInteger(zoom) &&
    zoom >= 0 &&
    zoom <= 22
    ? { lat, lon, zoom }
    : null;
}

/** Read the coordinate string kept by older pins. */
export function legacyPinMap(still) {
  const match =
    /^card-map:(\d{1,2})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(still);
  return match
    ? pinMap(Number(match[2]), Number(match[3]), Number(match[1]))
    : null;
}
