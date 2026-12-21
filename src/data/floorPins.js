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
 * by tens of metres (`src/render/cesium/flooredItems.js`). The floor is read
 * from the cache only. A pin whose floor is not cached is left out until its
 * first read lands (`warm`, after the render), never at sea level. If that
 * read brings no floor, the pin clamps at any distance until a later read
 * brings one. A read that brings nothing new draws nothing again, so a
 * failed read does not loop. A caller that draws every frame uses `place`
 * only when what it draws changes, and `peek` otherwise. Without a ground
 * floor every pin clamps to the ground as the scene draws it.
 *
 * @param {object} options
 * @param {object|null} options.groundFloor The application's ground floor, or null.
 * @param {() => void} options.redraw Draws the pins again.
 * @param {() => boolean} options.live Whether the pins are still drawn.
 */
export function createFloorPins({ groundFloor, redraw, live }) {
  let cold = [];
  let warming = false;
  // The places a read brought no floor for, of those the last render drew.
  const floorless = new Set();
  // The places the last render drew with no floor cached.
  let drawnCold = new Set();
  const placeKey = (lat, lon) => `${lat},${lon}`;

  const floorOf = (lat, lon) => {
    const floor = groundFloor?.cachedGroundFloor?.(lat, lon);
    return Number.isFinite(floor) ? floor : null;
  };

  /** A pin with no floor: clamped at any distance, or left out. */
  const unfloored = (lat, lon) =>
    !groundFloor || floorless.has(placeKey(lat, lon))
      ? { height: 0, clamp: 'clampGround' }
      : null;

  /** Ask for the floors of the pins the last render left out, one read at a time. */
  function warm() {
    for (const key of floorless) if (!drawnCold.has(key)) floorless.delete(key);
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
        // A floor read, or the first read to bring a place none: its pin
        // is drawn, on the floor or clamped.
        let changed = false;
        for (const { lat, lon } of points) {
          const key = placeKey(lat, lon);
          if (floorOf(lat, lon) !== null) {
            floorless.delete(key);
            changed = true;
          } else if (!floorless.has(key)) {
            floorless.add(key);
            changed = true;
          }
        }
        if (changed) {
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
      drawnCold = new Set();
    },

    /**
     * A pin's height (metres above the ellipsoid), the draw item's `height`
     * and its `floor`: on its floor, `clampGround` with that floor; without
     * a ground floor, or where a read brought no floor, 0 and `clampGround`
     * with no floor (clamped at any distance); null while its floor is not
     * cached and its first read has not landed. A floor not cached is asked
     * for at the next `warm`.
     * @param {number} lat
     * @param {number} lon
     * @returns {{height: number, clamp: string, floor?: number}|null}
     */
    place(lat, lon) {
      const floor = floorOf(lat, lon);
      if (floor !== null) return { height: floor, clamp: 'clampGround', floor };
      const at = unfloored(lat, lon);
      if (groundFloor) {
        cold.push({ lat, lon });
        drawnCold.add(placeKey(lat, lon));
      }
      return at;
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
      const floor = floorOf(lat, lon);
      return floor === null
        ? unfloored(lat, lon)
        : { height: floor, clamp: 'clampGround', floor };
    },

    /** Forget the places a read brought no floor for: they wait for a read again. */
    reset() {
      floorless.clear();
    },

    /**
     * Whether `peek` places a pin at a point (its floor cached, a read
     * brought it none, or no ground floor at all), without making its
     * answer: for a caller asking on every frame.
     * @param {number} lat
     * @param {number} lon
     * @returns {boolean}
     */
    placed(lat, lon) {
      return floorOf(lat, lon) !== null || unfloored(lat, lon) !== null;
    },

    /** The ground floor's revision (`floorRevision`): it moves when a floor lands. */
    revision() {
      return groundFloor?.floorRevision?.() ?? 0;
    },

    warm,
  };
}
