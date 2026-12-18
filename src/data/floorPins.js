/**
 * Pins that stand on the application's ground floor (`groundFloor`:
 * `cachedGroundFloor`, `resolveGroundFloorCells`) instead of clamping to the
 * drawn scene. A pin clamped to the ground is kept there by the renderer
 * reading the scene under it each time a tile loads there; one at a fixed
 * height reads nothing. The floor is read from the cache only. A pin whose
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
     * A pin's height (metres above the ellipsoid) and the draw item's
     * `height`: on its floor, `absolute`; without a ground floor, 0 and
     * `clampGround`; null while its floor is not cached (it is then asked
     * for at the next `warm`).
     * @param {number} lat
     * @param {number} lon
     * @returns {{height: number, clamp: string}|null}
     */
    place(lat, lon) {
      if (!groundFloor) return { height: 0, clamp: 'clampGround' };
      const floor = floorOf(lat, lon);
      if (floor === null) {
        cold.push({ lat, lon });
        return null;
      }
      return { height: floor, clamp: 'absolute' };
    },

    /**
     * `place`'s answer without asking for a floor not cached: for a caller
     * that draws again on every frame (a pulse), whose frames must not ask
     * again for a floor a read failed to bring.
     * @param {number} lat
     * @param {number} lon
     * @returns {{height: number, clamp: string}|null}
     */
    peek(lat, lon) {
      if (!groundFloor) return { height: 0, clamp: 'clampGround' };
      const floor = floorOf(lat, lon);
      return floor === null ? null : { height: floor, clamp: 'absolute' };
    },

    /** The ground floor's revision (`floorRevision`): it moves when a floor lands. */
    revision() {
      return groundFloor?.floorRevision?.() ?? 0;
    },

    warm,
  };
}
