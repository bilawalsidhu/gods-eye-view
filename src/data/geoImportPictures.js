/**
 * Pictures given to Import by an application that can place them (its
 * `importPictures`, src/app/tools.js). A picture says nothing about where it
 * was taken here: only its header is read, for its format and size.
 */
import { msg } from '../i18n/marker.js';
import { createImportImageBudget } from './geoImportImages.js';
import {
  GeoImportError,
  MAX_IMPORT_BYTES,
  boundedImport,
} from './geoImportShared.js';

// Pictures a page can hold but the import refuses, so the refusal names the
// kinds it does take instead of the geodata formats.
const PICTURE_NAME = /\.(png|jpe?g|jfif|webp|hei[cf]|avif|gif|bmp|tiff?)$/i;

/**
 * Whether a file is a picture by its type or name. A GeoTIFF is one too.
 * @param {{name?: string, type?: string}} file
 */
export const isPictureFile = (file) =>
  /^image\//i.test(String(file?.type ?? '')) ||
  PICTURE_NAME.test(String(file?.name ?? ''));

/** The format of an encoded picture from its first bytes, or null. */
function pictureFormat(head) {
  const ascii = (at, n) => String.fromCharCode(...head.subarray(at, at + n));
  if (head[0] === 0x89 && ascii(1, 3) === 'PNG') return 'png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp';
  return null;
}

/**
 * Check a picture against the import's limits before anything decodes it.
 * @param {File} file
 * @param {AbortSignal} [signal]
 */
export async function checkPictureFile(file, signal) {
  if (!file || !Number.isFinite(file.size))
    throw new GeoImportError(msg('Nothing to import.'));
  if (file.size > MAX_IMPORT_BYTES)
    throw new GeoImportError(
      `That file is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MiB.`,
      msg('That file is larger than {size} MiB.'),
      { size: MAX_IMPORT_BYTES / 1024 / 1024 },
    );
  const bytes = new Uint8Array(await boundedImport(file.arrayBuffer(), signal));
  if (!pictureFormat(bytes))
    throw new GeoImportError(
      msg('Only PNG, JPEG and WebP pictures can be added.'),
    );
  try {
    createImportImageBudget()('picture', bytes);
  } catch {
    throw new GeoImportError(
      msg(
        'That picture is too large: up to 16 megapixels and 8,192 pixels a side.',
      ),
    );
  }
}
