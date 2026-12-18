import { fromDegreesInto } from '../geo/ellipsoid.js';

/**
 * A position (ECEF, `{x, y, z}`) for what is drawn at a pin, a label or a
 * card, that follows the pin as its set draws it: at the height the set
 * says it is drawn at now (`flooredHeight`, between its floor and the drawn
 * ground while it switches), else at `height`. Read each frame by the
 * overlay, it allocates nothing: the same object is answered each time,
 * written again only once the pin has moved.
 * @param {() => object|null} setOf The pin's draw set, or null.
 * @param {string} id The pin's item id.
 * @param {number} lon
 * @param {number} lat
 * @param {number} height Where it stands without its set's answer.
 * @returns {() => {x: number, y: number, z: number}}
 */
export function pinAnchor(setOf, id, lon, lat, height) {
  const out = { x: 0, y: 0, z: 0 };
  // The height `out` was written at (NaN before any), in a typed array: a
  // number in a closure's variable is boxed anew each time it changes.
  const writtenAt = new Float64Array([NaN]);
  return () => {
    const at = setOf()?.flooredHeight?.(id) ?? height;
    // Written again only once the pin has moved.
    if (at !== writtenAt[0]) {
      writtenAt[0] = at;
      fromDegreesInto(lon, lat, at, out);
    }
    return out;
  };
}

/**
 * The height a pin is drawn at now (`flooredHeight` of its set), else
 * `height`: for a host placing its own card at the pin.
 * @param {() => object|null} setOf
 * @param {string} id
 * @param {number} height
 * @returns {() => number}
 */
export function pinHeight(setOf, id, height) {
  return () => setOf()?.flooredHeight?.(id) ?? height;
}

/**
 * Pins that stand on the application's ground floor (`groundFloor`:
 * `cachedGroundFloor`, `resolveGroundFloorCells`) while the eye is far, and
 * clamp to the drawn scene up close. A pin clamped to the ground is kept
 * there by the renderer reading the scene under it each time a tile loads
 * there; one at a fixed height reads nothing. Each pin is drawn clamped with
 * its floor given (the draw item's `floor`): the renderer draws it at that
 * floor while the eye is far from the ground, where the floor is within a
 * few pixels of the drawn surface, and clamps it near, where it can be off
 * by tens of metres (`src/render/cesium/flooredItems.js`). The floor is
 * read from the cache only. A pin whose
 * floor is not cached yet is left out until it is, never drawn at sea
 * level: its floor is asked for after the render (`warm`), and the pins are
 * drawn again when the read brought one of them a floor. A read that brought
 * none (the terrain service down) asks again only for a render made
 * meanwhile, so it is not asked in a loop: a caller that draws on every
 * frame asks (`place`) only when what it draws changes, and reads the cache
 * alone (`peek`) on the frames between. Without a ground floor every pin
 * clamps to the ground as the scene draws it.
 *
 * @param {object} options
 * @param {object|null} options.groundFloor The application's ground floor, or null.
 * @param {() => void} options.redraw Draws the pins again.
 * @param {() => boolean} options.live Whether the pins are still drawn.
 */
export function createFloorPins({ groundFloor, redraw, live }) {
  let cold = [];
  let warming = false;

  const floorOf = (lat, lon) => {
    const floor = groundFloor?.cachedGroundFloor?.(lat, lon);
    return Number.isFinite(floor) ? floor : null;
  };

  /** Ask for the floors of the pins the last render left out, one read at a time. */
  function warm() {
    const resolve = groundFloor?.resolveGroundFloorCells;
    if (!cold.length || warming || typeof resolve !== 'function') return;
    const points = cold;
    cold = [];
    warming = true;
    Promise.resolve()
      .then(() => resolve(points))
      .catch(() => {})
      .then(() => {
        warming = false;
        if (!live()) return;
        if (points.some(({ lat, lon }) => floorOf(lat, lon) !== null)) {
          // The floors asked for by renders made meanwhile: a redraw that
          // places again asks for them itself; one that only reads the
          // cache (`peek`) leaves them to be asked here.
          redraw();
          // Of those, the ones still not cached (a redraw that placed again
          // has asked for its own already).
          if (!warming)
            cold = cold.filter(({ lat, lon }) => floorOf(lat, lon) === null);
        }
        warm();
      });
  }

  return {
    /** Whether pins stand on a ground floor (else they clamp). */
    get grounded() {
      return Boolean(groundFloor);
    },

    /** A render begins: the pins it leaves out are its own. */
    begin() {
      cold = [];
    },

    /**
     * A pin's height (metres above the ellipsoid), the draw item's `height`
     * and its `floor`: on its floor, `clampGround` with that floor; without
     * a ground floor, 0 and `clampGround` with no floor (clamped at any
     * distance); null while its floor is not cached (it is then asked for at
     * the next `warm`).
     * @param {number} lat
     * @param {number} lon
     * @returns {{height: number, clamp: string, floor?: number}|null}
     */
    place(lat, lon) {
      if (!groundFloor) return { height: 0, clamp: 'clampGround' };
      const floor = floorOf(lat, lon);
      if (floor === null) {
        cold.push({ lat, lon });
        return null;
      }
      return { height: floor, clamp: 'clampGround', floor };
    },

    /**
     * `place`'s answer without asking for a floor not cached: for a caller
     * that draws again on every frame (a pulse), whose frames must not ask
     * again for a floor a read failed to bring.
     * @param {number} lat
     * @param {number} lon
     * @returns {{height: number, clamp: string, floor?: number}|null}
     */
    peek(lat, lon) {
      if (!groundFloor) return { height: 0, clamp: 'clampGround' };
      const floor = floorOf(lat, lon);
      return floor === null
        ? null
        : { height: floor, clamp: 'clampGround', floor };
    },

    /**
     * Whether `peek` places a pin at a point (its floor cached, or no
     * ground floor at all), without making its answer: for a caller asking
     * on every frame.
     * @param {number} lat
     * @param {number} lon
     * @returns {boolean}
     */
    placed(lat, lon) {
      return !groundFloor || floorOf(lat, lon) !== null;
    },

    /** The ground floor's revision (`floorRevision`): it moves when a floor lands. */
    revision() {
      return groundFloor?.floorRevision?.() ?? 0;
    },

    warm,
  };
}
