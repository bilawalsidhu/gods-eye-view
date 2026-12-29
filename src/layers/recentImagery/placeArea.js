/**
 * The Recent Imagery area for a workflow's place (src/workflows/place.js):
 * which layer call sets it, or why it cannot. The view keeps its box,
 * refused over 1,000 km as USE VIEW refuses it; an item with an
 * outline is a site, which the layer pads with `boxForSite`; an item or a
 * drawn pin with only a point gets the layer's pin box; a drawn line or area
 * gets its box padded `SITE_PADDING` of its longer side on every side, so a
 * line has width too. Padding stops short of any limit the shape fits
 * unpadded: 200 km (10 m days), 1,000 km (any area) and the ±85.05° latitude
 * the imagery reaches.
 */
import { msg } from '../../i18n/marker.js';
import {
  boxSideKm,
  KM_PER_DEG_LAT,
  MAX_BOX_SIDE_KM,
  MERCATOR_LAT_LIMIT,
  SITE_PADDING,
  sizeRefusal,
  TEN_M_MAX_SIDE_KM,
} from './model.js';

// 5 m under a size limit: a share link rounds edges to 1e-5° (about 1 m),
// which can put the limit itself over it (as model.js boxForSite does).
const LIMIT_MARGIN_KM = 0.005;
const DATELINE = msg('Select one side of the dateline');
const NO_AREA = msg('That outline cannot anchor a box');

const finite = (value) => Number.isFinite(value);
const boxIsFinite = (box) =>
  Boolean(box) &&
  finite(box.west) &&
  finite(box.south) &&
  finite(box.east) &&
  finite(box.north);

/**
 * @param {import('../../workflows/place.js').Place | null} place
 * @param {{padded?: boolean}} [options] `padded: false` for a shape a run's
 *   buffer already grew (src/workflows/buffer.js): its own box, unpadded.
 * @returns {{how: 'view', box: object} | {how: 'site', outline: object} |
 *   {how: 'pin', lon: number, lat: number} | {how: 'shape', box: object} |
 *   {refused: string}}
 */
export function areaForPlace(place, { padded = true } = {}) {
  const { kind, bbox, point } = place ?? {};
  const pin = () =>
    point && finite(point.lon) && finite(point.lat)
      ? { how: 'pin', lon: point.lon, lat: point.lat }
      : { refused: NO_AREA };
  if (kind === 'view') {
    if (!boxIsFinite(bbox)) return { refused: NO_AREA };
    // Refused here, so the reason names the view as USE VIEW's does.
    const { width, height } = boxSideKm(bbox);
    const longer = Math.max(width, height);
    return longer <= MAX_BOX_SIDE_KM
      ? { how: 'view', box: bbox }
      : { refused: sizeRefusal('View', longer) };
  }
  if (kind === 'item')
    return boxIsFinite(bbox) ? { how: 'site', outline: bbox } : pin();
  if (kind !== 'shape') return { refused: NO_AREA };
  if (place.outline?.type === 'Point' || !boxIsFinite(bbox)) return pin();
  if (place.crossesAntimeridian) return { refused: DATELINE };
  return padded ? paddedShape(bbox) : ownBox(bbox);
}

/** A shape's own box, for an area a run's buffer has already grown. */
function ownBox(bbox) {
  const { width, height } = boxSideKm(bbox);
  const longer = Math.max(width, height);
  return longer <= MAX_BOX_SIDE_KM
    ? { how: 'shape', box: bbox }
    : { refused: sizeRefusal('Area', longer) };
}

function paddedShape(bbox) {
  const { width, height } = boxSideKm(bbox);
  const longer = Math.max(width, height);
  if (!(longer <= MAX_BOX_SIDE_KM))
    return { refused: sizeRefusal('Area', longer) };
  const limit =
    (longer <= TEN_M_MAX_SIDE_KM ? TEN_M_MAX_SIDE_KM : MAX_BOX_SIDE_KM) -
    LIMIT_MARGIN_KM;
  const padKm = Math.max(
    0,
    Math.min(SITE_PADDING * longer, (limit - longer) / 2),
  );
  const padLat = padKm / KM_PER_DEG_LAT;
  const midLat = (bbox.south + bbox.north) / 2;
  const padLon = padLat / Math.cos((midLat * Math.PI) / 180);
  // A shape inside the latitude the imagery reaches is padded up to it, not
  // past it; one already past it is refused by the layer as it is.
  const inside =
    Math.abs(bbox.south) <= MERCATOR_LAT_LIMIT &&
    Math.abs(bbox.north) <= MERCATOR_LAT_LIMIT;
  const latLimit = inside ? MERCATOR_LAT_LIMIT : 90;
  return {
    how: 'shape',
    box: {
      west: Math.max(-180, bbox.west - padLon),
      south: Math.max(-latLimit, bbox.south - padLat),
      east: Math.min(180, bbox.east + padLon),
      north: Math.min(latLimit, bbox.north + padLat),
    },
  };
}
