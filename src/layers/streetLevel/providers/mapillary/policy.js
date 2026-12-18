import { COLORS as SHARED_COLORS, PROVIDER_COLORS } from '../../policy.js';

// Reached by source.js (no browser globals, see check:boundaries), so no
// i18n import: the messages stay English data, translated where shown.
const msg = (text) => text;

/** Identity and tuning for the Mapillary street-level provider. */
export const MAPILLARY_PROVIDER_ID = 'mapillary';
export const MAPILLARY_NAME = 'Mapillary';
export const MAPILLARY_LABEL = 'MAPILLARY';
export const MAPILLARY_KEY_ID = 'mapillary';
export const MAPILLARY_GRAPH_HOST = 'https://graph.mapillary.com';

/** What the provider needs from its source (source.js or a stand-in). */
export const MAPILLARY_SOURCE_METHODS = Object.freeze([
  'getStatus',
  'getTile',
  'getSequenceImages',
  'nearestImages',
]);

/** Stable id prefixes for picked primitives; every one starts with `mly:`. */
export const PICK_PREFIX = Object.freeze({
  root: 'mly:',
  sequence: 'mly:seq:',
  image: 'mly:img:',
  /** A street-zoom photo dot: `mly:photo:<imageId>:<sequenceId>`. */
  photo: 'mly:photo:',
});

/** A photo dot's pick id; its sequence rides along so a click can select it. */
export function photoPickId(image) {
  return `${PICK_PREFIX.photo}${image.id}:${image.sequenceId ?? ''}`;
}

/** The image and sequence ids a photo dot's pick id carries, or null. */
export function photoFromPick(pickId) {
  if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX.photo))
    return null;
  const [imageId, sequenceId = ''] = pickId
    .slice(PICK_PREFIX.photo.length)
    .split(':');
  return imageId ? { imageId, sequenceId: sequenceId || null } : null;
}

/** Mapillary green for lines and cones; GEV cyan for the selection. */
export const COLORS = Object.freeze({
  coverage: PROVIDER_COLORS.mapillary,
  selected: SHARED_COLORS.selected,
});

/** Shown when Mapillary refuses the server's token (401/403). */
export const KEY_REJECTED_MESSAGE = msg(
  'Mapillary rejected MAPILLARY_CLIENT_TOKEN — replace it in Provider Settings',
);
/** Shown while Mapillary rate-limits tile requests (429). */
export const RATE_LIMITED_MESSAGE = msg(
  'Coverage requests are being rate-limited — they resume on their own',
);

/** Sequence-tile zoom by camera height above ground (m), see zoomForHeight; Mapillary stops at z14. */
export const COVERAGE_ZOOMS = Object.freeze([
  [1_800, 14],
  [5_000, 13],
  [12_000, 12],
  [60_000, 11],
]);

/** Coverage tuning (see LineCoverageTuning in lineCoverage.js). */
export const COVERAGE_TUNING = Object.freeze({
  maxTiles: 9,
  maxSequences: 6000,
  lineWidthPx: 2.5,
  /** Photo dots at z14: a dense city tile, thinned on the server, holds ~12k. */
  maxPhotos: 108_000,
  moveDebounceMs: 320,
  /**
   * Street-zoom coverage reaches this far from the camera: camera height
   * times the factor, never below the floor, even when a tilted view sees
   * further.
   */
  viewRangeMinM: 2_500,
  viewRangePerHeight: 10,
});

/** A street-zoom photo dot's size, CSS pixels. */
export const PHOTO_PIXEL_SIZE = 4;

/** Per-sequence image cones after a sequence is selected. */
export const SEQUENCE_IMAGES_LIMIT = 2000;

/** Mapillary's credit, in Data attribution: its imagery is CC BY-SA 4.0 and needs attribution. */
export const MAPILLARY_CREDIT_HTML =
  'Street Level: imagery © <a href="https://www.mapillary.com" target="_blank" rel="noopener">Mapillary</a> contributors, CC BY-SA 4.0';

/** Deep link to an image on mapillary.com, as the web app shares them. */
export function mapillaryImageUrl(imageId) {
  const id = String(imageId || '').trim();
  if (!id) return 'https://www.mapillary.com/app/';
  return `https://www.mapillary.com/app/?pKey=${encodeURIComponent(id)}&focus=photo`;
}

/** Fields requested for a sequence's images. */
export const SEQUENCE_IMAGE_FIELDS =
  'id,captured_at,compass_angle,geometry,is_pano';

/**
 * Images asked for in a nearest-image search: the API cuts at the limit
 * before any order, so this is its most; the distance sort and the imagery
 * filter choose among the photos this one request returns.
 */
export const NEAREST_LIMIT = 100;
/**
 * Maximum time to receive and read a nearest-image response.
 */
export const NEAREST_TIMEOUT_MS = 12_000;
/**
 * Fields a nearest-image search needs: where each is, the filter's, and its
 * sequence (a line click prefers that line's images).
 */
export const NEAREST_IMAGE_FIELDS =
  'id,captured_at,geometry,computed_geometry,is_pano,sequence';

/** The overview answer read at most (bytes): 20,000 cells with their points are under 1 MB. */
export const OVERVIEW_MAX_BYTES = 4 * 1024 * 1024;
/** Cells an overview may carry: the server's own cap (server/providers/mapillary/overview.js OVERVIEW_MAX_CELLS). */
export const OVERVIEW_MAX_CELLS = 20_000;
