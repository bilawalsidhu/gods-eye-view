/**
 * Cameras something still shows while the Cameras layer may be off: a docked
 * camera, pinned camera cards. When the layer frees its memory after a while
 * off (its `releaseMemory`), it keeps these cameras' records, so their
 * streams, stills and details stay.
 */

const sources = new Set();

/**
 * Add what names cameras in use, read when the layer frees its memory.
 * @param {() => Iterable<string>} read
 * @returns {() => void} Removes it.
 */
export function addHeldCameraSource(read) {
  sources.add(read);
  return () => sources.delete(read);
}

/** The ids of the cameras in use now. */
export function heldCameraIds() {
  const ids = new Set();
  for (const read of sources) {
    try {
      for (const id of read() ?? []) if (id) ids.add(String(id));
    } catch {
      // A reader that fails holds nothing.
    }
  }
  return ids;
}
