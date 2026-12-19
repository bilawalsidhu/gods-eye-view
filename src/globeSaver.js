/**
 * Saver mode: the globe starts on the keyless imagery without asking for
 * Google Photorealistic 3D Tiles, whose root tileset request is what Google
 * bills (and what Cesium ion counts against its monthly root tiles). The
 * Google 3D map source still loads them when it is chosen. The choice is
 * kept for the next start; `?globe=lite` and `?globe=3d` turn it on or off
 * while the address carries them, without storing it.
 */

export const GLOBE_SAVER_STORAGE_KEY = 'gev:globe-saver:v1';

/**
 * Whether this start is in saver mode: `?globe=lite` on, `?globe=3d` off,
 * else the stored choice. Storage that is missing or refuses reads as off.
 * @param {Pick<Storage, 'getItem'>|null} [storage]
 * @param {string} [search] The page's `location.search`; without it, the
 *   stored choice alone.
 * @returns {boolean}
 */
export function readGlobeSaver(storage, search = '') {
  const forced = new URLSearchParams(search || '').get('globe');
  if (forced === 'lite') return true;
  if (forced === '3d') return false;
  try {
    return storage?.getItem?.(GLOBE_SAVER_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

/**
 * Keep the choice for the next start: `'on'`, or nothing. Never throws.
 * @param {Pick<Storage, 'setItem' | 'removeItem'>|null} storage
 * @param {boolean} on
 * @returns {boolean} Whether storage took it.
 */
export function saveGlobeSaver(storage, on) {
  try {
    if (on) storage.setItem(GLOBE_SAVER_STORAGE_KEY, 'on');
    else storage.removeItem(GLOBE_SAVER_STORAGE_KEY);
    return true;
  } catch {
    // Private mode or no storage: nothing is kept.
    return false;
  }
}
