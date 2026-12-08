/**
 * The Recent Imagery area for a workflow's place (src/workflows/place.js):
 * which layer call sets it, or why it cannot. The view keeps its box,
 * refused over 1,000 km as USE VIEW refuses it; an item with an
 * outline is a site, which the layer pads with `boxForSite`; an item or a
 * drawn pin with only a point gets the layer's pin box; a drawn line or area
 * gets its box padded `SHAPE_PADDING` of its longer side on every side, so a
 * line has width too. Padding never takes a shape over a limit it fits
 * unpadded: 200 km (10 m days) or 1,000 km (any area).
 */
import { msg } from '../../i18n/marker.js';
import { boxSideKm, sizeRefusal, TEN_M_MAX_SIDE_KM } from './model.js';

const SHAPE_PADDING = 0.075;
const MAX_AREA_SIDE_KM = 1000;
const KM_PER_DEG_LAT = 111.32;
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
 * @returns {{how: 'view', box: object} | {how: 'site', outline: object} |
 *   {how: 'pin', lon: number, lat: number} | {how: 'shape', box: object} |
 *   {refused: string}}
 */
export function areaForPlace(place) {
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
    return longer <= MAX_AREA_SIDE_KM
      ? { how: 'view', box: bbox }
      : { refused: sizeRefusal('View', longer) };
  }
  if (kind === 'item')
    return boxIsFinite(bbox) ? { how: 'site', outline: bbox } : pin();
  if (kind !== 'shape') return { refused: NO_AREA };
  if (place.outline?.type === 'Point' || !boxIsFinite(bbox)) return pin();
  if (place.crossesAntimeridian) return { refused: DATELINE };
  return paddedShape(bbox);
}

function paddedShape(bbox) {
  const { width, height } = boxSideKm(bbox);
  const longer = Math.max(width, height);
  if (!(longer <= MAX_AREA_SIDE_KM))
    return { refused: sizeRefusal('Area', longer) };
  const limit =
    longer <= TEN_M_MAX_SIDE_KM ? TEN_M_MAX_SIDE_KM : MAX_AREA_SIDE_KM;
  const padKm = Math.min(SHAPE_PADDING * longer, (limit - longer) / 2);
  const padLat = padKm / KM_PER_DEG_LAT;
  const midLat = (bbox.south + bbox.north) / 2;
  const padLon = padLat / Math.cos((midLat * Math.PI) / 180);
  return {
    how: 'shape',
    box: {
      west: Math.max(-180, bbox.west - padLon),
      south: Math.max(-90, bbox.south - padLat),
      east: Math.min(180, bbox.east + padLon),
      north: Math.min(90, bbox.north + padLat),
    },
  };
}
