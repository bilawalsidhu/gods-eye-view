import {
  createPhotoViewer,
  loadImage as loadAnyImage,
} from '../../photoViewer.js';
import {
  FLAT_FULL_SIZE,
  FLAT_VIEW_SIZE,
  IMAGE_TIMEOUT_MS,
  KARTAVIEW_NAME,
  KARTAVIEW_PROVIDER_ID,
  PANO_PREVIEW_SIZE,
  cameraBearing,
  kartaViewPhotoUrl,
  resizedImageUrl,
} from './policy.js';

import { msg } from '../../../../i18n/index.js';

/** English data: the Street Level panel translates it (translateKnown). */
const LOAD_FAILED = msg('The KartaView photo could not be loaded');

/** Load a KartaView photo (see photoViewer.js `loadImage`). */
export function loadImage(url, options = {}) {
  return loadAnyImage(url, {
    timeoutMs: IMAGE_TIMEOUT_MS,
    failure: LOAD_FAILED,
    ...options,
  });
}

/**
 * Where KartaView photos come from: always KartaView's image proxy. The
 * photo storage hosts (storageN.openstreetcam.org) resolve to a private
 * address, so a browser waits out its timeout on them; the proxy reaches
 * them, and it also shrinks a 13,000 px panorama.
 * @type {import('../../photoViewer.js').PhotoSources}
 */
const KARTAVIEW_SOURCES = Object.freeze({
  hasPano: (photo) => Boolean(photo.isPano && photo.urls.pano),
  panoFirst: (photo) => ({
    url: resizedImageUrl(photo.urls.pano, PANO_PREVIEW_SIZE),
    width: 0,
    resize: PANO_PREVIEW_SIZE,
  }),
  panoSharp: (photo, size) => ({
    url: resizedImageUrl(photo.urls.pano, size),
  }),
  // The full photo at 1,280 px, else KartaView's "large thumbnail": some
  // photos have only one of the two. A 360° photo shown flat (no WebGL) is
  // its thumbnail, the front view, else the whole panorama unrolled. Each
  // address is asked once.
  flatFirst: (photo) => [
    ...new Set(
      (photo.isPano
        ? [photo.urls.view, photo.urls.full]
        : [photo.urls.full, photo.urls.view]
      ).map((url) => resizedImageUrl(url, FLAT_VIEW_SIZE)),
    ),
  ],
  // A docked viewer shows the 1,280 px version in full: the 2,560 px one
  // (~0.6 MB a photo) waits until the viewer is bigger than that.
  flatSharp: (photo, pixels) =>
    pixels > FLAT_VIEW_SIZE[0]
      ? resizedImageUrl(photo.urls.full, FLAT_FULL_SIZE)
      : null,
  // The camera's direction, which the drive's track may refine.
  bearingOf: (photo) => cameraBearing(photo),
  describe: (photo, drawn) => ({
    // KartaView's only place name is the sequence's, where the drive began.
    title: null,
    creator: null,
    externalUrl: kartaViewPhotoUrl(photo),
    still:
      drawn?.mode === 'flat'
        ? drawn.url
        : resizedImageUrl(photo.urls.view, FLAT_VIEW_SIZE),
  }),
});

/**
 * Viewer adapter for KartaView photos: a flat photo in an <img>, a 360°
 * photo on a WebGL panorama, and ‹ › along the sequence (photoViewer.js).
 *
 * @param {object} options
 * @param {(photoId: string) => Promise<object>} options.getPhoto   A normalized photo (policy.js normalizePhoto).
 * @param {(photo: object, delta: -1|1) => Promise<string|null>} options.step
 * @param {(imageId: string) => void} options.onStep
 * @param {(photo: object) => void} [options.onShown]
 * @param {object} [options.render]
 * @param {(url: string, options?: object) => Promise<HTMLImageElement>} [options.load]
 * @param {(canvas: HTMLCanvasElement) => object} [options.createRenderer]
 * @returns {import('../../registry.js').ViewerAdapter}
 */
export function createKartaViewViewer({ load = loadImage, ...options }) {
  return createPhotoViewer({
    providerId: KARTAVIEW_PROVIDER_ID,
    name: KARTAVIEW_NAME,
    sources: KARTAVIEW_SOURCES,
    load,
    ...options,
  });
}
