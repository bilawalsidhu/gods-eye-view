/**
 * @module render/cesium/heights
 * @description The Cesium scene's height service: how high the rendered
 * surface or the terrain is under a point, now or after streaming. The
 * Cesium query port answers its height members through it; code that
 * is still bound to the Cesium scene asks it directly, and code off
 * Cesium asks the query port (`src/queries/heights.js`).
 *
 * `now()` answers from what is already loaded and may return `null`: tiles
 * not streamed yet, no depth support, a point off screen. Every caller treats
 * that as a miss, holding its last value or placing first and patching when
 * `batch()` resolves.
 *
 * `against` picks the surface: `'surface'` is what is drawn (3D tiles and the
 * globe), `'terrain'` the loaded terrain tiles alone. `exclude` lists what the
 * query must see through, typically the caller's own markers.
 */
import * as Cesium from 'cesium';

/** @typedef {'surface'|'terrain'} HeightSurface */
/**
 * A point in degrees, or a `Cesium.Cartographic` in radians.
 * @typedef {{lon: number, lat: number}|Cesium.Cartographic} HeightPoint
 */
/**
 * @typedef {object} HeightOptions
 * @property {HeightSurface} [against] Default `'surface'`.
 * @property {object[]} [exclude] Primitives and entities to see through.
 */

/**
 * Hand the frame state back to the view's camera after a ray pick
 * (`sampleHeight`, `clampToHeight`, `pickFromRay`). Cesium draws those from
 * a camera of its own and leaves it as the frame state's; the next frame's
 * tilesets set their distance-based detail from the frame state before it is
 * the view's again, so 3D tiles pick other tiles for that one frame: a
 * flicker after every pick under a still view.
 * @param {object} scene
 */
export function restoreFrameCamera(scene) {
  const frameState = scene.frameState;
  if (frameState && scene.camera && frameState.camera !== scene.camera)
    frameState.camera = scene.camera;
}

/** Takes a credit and drops it: the display's while a pick runs. */
const DROP_CREDIT = () => {};
/**
 * Each credit display holding its frame's credits: how many picks hold it,
 * and its own `addCreditToNextFrame` from before (none: the prototype's).
 * @type {WeakMap<object, {holds: number, own: Function|undefined}>}
 */
const heldDisplays = new WeakMap();

/**
 * Keep a synchronous pick (`pick`, `drillPick`, `pickPosition`,
 * `sampleHeight`, `clampToHeight`, `pickFromRay`) from adding to the frame's
 * credits. Cesium's models add their credits in pick passes as in the render
 * pass, so a pick from a listener during a frame (a height read under a
 * point far from the view) lists the credits of tiles the frame never drew,
 * and the credit line changes with every such frame. Picks nest; each hold
 * is released once, by `releaseFrameCredits`, whatever the pick throws.
 * @param {object} scene
 */
export function holdFrameCredits(scene) {
  const display = scene?.frameState?.creditDisplay;
  if (typeof display?.addCreditToNextFrame !== 'function') return;
  const held = heldDisplays.get(display);
  if (held) {
    held.holds += 1;
    return;
  }
  heldDisplays.set(display, {
    holds: 1,
    own: Object.hasOwn(display, 'addCreditToNextFrame')
      ? display.addCreditToNextFrame
      : undefined,
  });
  display.addCreditToNextFrame = DROP_CREDIT;
}

/**
 * Release one `holdFrameCredits` hold; at the last, the display takes the
 * frame's credits again.
 * @param {object} scene
 */
export function releaseFrameCredits(scene) {
  const display = scene?.frameState?.creditDisplay;
  const held = display && heldDisplays.get(display);
  if (!held) return;
  held.holds -= 1;
  if (held.holds > 0) return;
  heldDisplays.delete(display);
  if (held.own) display.addCreditToNextFrame = held.own;
  else delete display.addCreditToNextFrame;
}

/** @type {WeakMap<object, HeightService>} scene -> service */
const services = new WeakMap();

const scratch = new Cesium.Cartographic();

/** `supported()` answers, shared so a per-frame check allocates nothing. */
const SUPPORT = [
  [
    Object.freeze({ surface: false, clamp: false }),
    Object.freeze({ surface: false, clamp: true }),
  ],
  [
    Object.freeze({ surface: true, clamp: false }),
    Object.freeze({ surface: true, clamp: true }),
  ],
];

const NO_OPTIONS = Object.freeze({});

/** Plain finite metres, or null. */
const metres = (height) => (Number.isFinite(height) ? height : null);

/**
 * The point as a Cartographic in radians at height 0. Degrees go through a
 * shared scratch unless `result` is given; a Cartographic is used as it is.
 * @param {HeightPoint} point
 * @param {Cesium.Cartographic} [result]
 * @returns {Cesium.Cartographic|null}
 */
function cartographicOf(point, result = scratch) {
  if (Number.isFinite(point?.longitude) && Number.isFinite(point?.latitude))
    return point;
  const lon = Number(point?.lon);
  const lat = Number(point?.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return Cesium.Cartographic.fromDegrees(lon, lat, 0, result);
}

/**
 * @typedef {object} HeightService
 * @property {(point: HeightPoint, options?: HeightOptions) => number|null} now
 *   Height in metres above the ellipsoid from what is loaded, or null.
 * @property {(position: Cesium.Cartesian3, options?: {exclude?: object[]}) => Cesium.Cartesian3|null} clampNow
 *   `position` moved onto the drawn surface along the ellipsoid normal, or null.
 * @property {(points: HeightPoint[], options?: HeightOptions) => Promise<Array<number|null>>} batch
 *   Heights once the most detailed tiles have streamed; null per miss. A
 *   failed query (a tile request error, a destroyed scene) rejects, so the
 *   caller can tell it from points that are merely uncovered.
 * @property {(positions: Cesium.Cartesian3[], options?: {exclude?: object[]}) => Promise<Array<Cesium.Cartesian3|null>>} clampBatch
 *   Clamped copies of `positions`; null per miss, rejecting as `batch` does.
 * @property {() => {surface: boolean, clamp: boolean}} supported
 *   Whether the drawn surface can be queried at all (Cesium needs depth
 *   textures); terrain queries are always attempted.
 */

/**
 * The scene's height service, made on first use.
 * @param {object} scene A Cesium scene (or a test double).
 * @returns {HeightService}
 */
export function heightsFor(scene) {
  let service = services.get(scene);
  if (!service) {
    service = createHeights(scene);
    services.set(scene, service);
  }
  return service;
}

function createHeights(scene) {
  const terrainProvider = () =>
    scene.terrainProvider ?? scene.globe?.terrainProvider;

  return {
    now(point, { against = 'surface', exclude } = NO_OPTIONS) {
      const carto = cartographicOf(point);
      if (!carto) return null;
      if (against === 'terrain') {
        try {
          return metres(scene.globe?.getHeight?.(carto));
        } catch {
          return null;
        }
      }
      holdFrameCredits(scene);
      try {
        // Cesium throws without depth-texture support: that is a miss.
        return metres(scene.sampleHeight?.(carto, exclude));
      } catch {
        return null;
      } finally {
        releaseFrameCredits(scene);
        restoreFrameCamera(scene);
      }
    },

    clampNow(position, { exclude } = NO_OPTIONS) {
      if (!position) return null;
      holdFrameCredits(scene);
      try {
        return scene.clampToHeight?.(position, exclude) ?? null;
      } catch {
        return null;
      } finally {
        releaseFrameCredits(scene);
        restoreFrameCamera(scene);
      }
    },

    async batch(points, { against = 'surface', exclude } = NO_OPTIONS) {
      const cartos = points.map((point) => {
        const carto = cartographicOf(point, new Cesium.Cartographic());
        return (
          carto && new Cesium.Cartographic(carto.longitude, carto.latitude)
        );
      });
      const valid = cartos.filter(Boolean);
      if (!valid.length) return cartos.map(() => null);
      if (against === 'terrain') {
        const provider = terrainProvider();
        if (!provider) return cartos.map(() => null);
        // An ellipsoid has no tiles to sample (Cesium throws for want of
        // their availability): its terrain is the ellipsoid, height 0.
        if (provider instanceof Cesium.EllipsoidTerrainProvider)
          return cartos.map((carto) => (carto ? 0 : null));
        await Cesium.sampleTerrainMostDetailed(provider, valid);
      } else {
        if (typeof scene.sampleHeightMostDetailed !== 'function')
          return cartos.map(() => null);
        await scene.sampleHeightMostDetailed(valid, exclude);
      }
      return cartos.map((carto) => (carto ? metres(carto.height) : null));
    },

    async clampBatch(positions, { exclude } = NO_OPTIONS) {
      if (typeof scene.clampToHeightMostDetailed !== 'function')
        return positions.map(() => null);
      const clones = positions.map((p) => Cesium.Cartesian3.clone(p));
      const clamped = await scene.clampToHeightMostDetailed(clones, exclude);
      return clamped.map((p) => p ?? null);
    },

    supported() {
      return SUPPORT[+(scene.sampleHeightSupported === true)][
        +(scene.clampToHeightSupported === true)
      ];
    },
  };
}
