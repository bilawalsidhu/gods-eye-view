/**
 * The Visual panel's Start without Google 3D row, under Map Source: saver
 * mode (`globeSaver.js`) as the user keeps it for the next start. Changing
 * it leaves the map drawn now as it is. Shown only where Google 3D has
 * credentials (without them a start loads none to save) and the page has
 * storage to keep the choice in.
 */
import { browserStorage } from './browserStorage.js';
import { readGlobeSaver, saveGlobeSaver } from './globeSaver.js';

/**
 * @param {object} options
 * @param {{publishGlobeSaver: Function, connect: Function, detach: Function}} options.store
 *   The Display store: the row and its control.
 * @param {boolean} options.available Whether a start would load Google 3D
 *   (the scene's `globeSaver.available`).
 * @param {Storage|null} [options.storage]
 * @returns {{destroy: () => void}}
 */
export function createViewGlobeSaver({
  store,
  available,
  storage = browserStorage(),
}) {
  if (!available || !storage) {
    store.publishGlobeSaver(null);
    return { destroy() {} };
  }

  // The stored choice, not a `?globe=` the address carries: that one is
  // never stored.
  function publish() {
    store.publishGlobeSaver({ on: readGlobeSaver(storage) });
  }

  const token = store.connect({
    setGlobeSaver(on) {
      // Storage that refuses it keeps the row as it was.
      saveGlobeSaver(storage, on === true);
      publish();
    },
  });

  publish();

  return {
    destroy() {
      if (token) store.detach(token);
      store.publishGlobeSaver(null);
    },
  };
}
