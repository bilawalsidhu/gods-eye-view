/**
 * @module render/cesium/globePreload
 * @description Loads the globe's surface without drawing it, for the globe
 * port (`globe.js`) to show the globe in place of a photoreal tileset with
 * no blank frame between them.
 *
 * Cesium loads no terrain or imagery for a hidden globe, so a globe shown
 * the moment the 3D tiles are hidden draws nothing, then its bare base
 * colour, then imagery: a blank globe for as long as the first tiles take.
 * Here the shown globe is drawn fully transparent (its translucency at zero
 * alpha): Cesium loads and refines its surface for the camera as it would
 * any shown globe, and none of it reaches the screen, so whatever the
 * caller keeps drawn under it stays the picture. `ready` resolves once the
 * surface has loaded what the view needs, and `end()` gives the globe its
 * own translucency back.
 */

/** The longest the surface is waited for, ms: then the globe is drawn as it is. */
export const GLOBE_PRELOAD_TIMEOUT_MS = 4000;

/**
 * Frames in a row the surface must report loaded, after a frame that had
 * tiles to load: one loaded frame alone can fall between two refinements.
 */
export const GLOBE_PRELOAD_SETTLED_FRAMES = 2;

/**
 * Frames in a row reporting loaded with no load ever seen: the surface had
 * all it needs (every tile still in memory from an earlier visit).
 */
export const GLOBE_PRELOAD_IDLE_FRAMES = 12;

const TRANSLUCENCY_FIELDS = [
  'enabled',
  'frontFaceAlpha',
  'backFaceAlpha',
  'frontFaceAlphaByDistance',
  'backFaceAlphaByDistance',
];

/**
 * Draw the scene's globe transparent until its surface has loaded.
 * @param {object} scene A Cesium scene.
 * @param {{timeoutMs?: number, busy?: () => boolean}} [options] `busy`:
 *   whether something the surface waits on is still on its way (a terrain
 *   provider being made, imagery the port fetches itself); the surface is
 *   not loaded while it says so.
 * @returns {{ready: Promise<void>, end: () => void} | null} `ready` resolves
 *   when the surface has loaded, the wait timed out or `end()` was called;
 *   it never rejects. `end()` restores the globe's translucency and is safe
 *   to call twice. Null when the scene has no globe to draw transparent or
 *   tells no frames.
 */
export function preloadGlobeSurface(
  scene,
  { timeoutMs = GLOBE_PRELOAD_TIMEOUT_MS, busy = () => false } = {},
) {
  const globe = scene?.globe;
  const translucency = globe?.translucency;
  if (!translucency || typeof scene.postRender?.addEventListener !== 'function')
    return null;

  const own = {};
  for (const field of TRANSLUCENCY_FIELDS) own[field] = translucency[field];
  translucency.frontFaceAlphaByDistance = undefined;
  translucency.backFaceAlphaByDistance = undefined;
  translucency.frontFaceAlpha = 0;
  translucency.backFaceAlpha = 0;
  translucency.enabled = true;

  let ended = false;
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  let sawLoading = false;
  let loadedFrames = 0;
  const removeListener = scene.postRender.addEventListener(() => {
    if (ended) return;
    if (globe.tilesLoaded === false || busy()) {
      sawLoading = true;
      loadedFrames = 0;
    } else {
      loadedFrames += 1;
    }
    const needed = sawLoading
      ? GLOBE_PRELOAD_SETTLED_FRAMES
      : GLOBE_PRELOAD_IDLE_FRAMES;
    if (loadedFrames >= needed) resolveReady();
    // Tiles load as frames are drawn: keep them coming in request-render mode.
    else scene.requestRender?.();
  });
  const timer = setTimeout(resolveReady, timeoutMs);

  return {
    ready,
    end() {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      removeListener?.();
      // A scene destroyed meanwhile has no globe to give anything back to.
      if (!scene.isDestroyed?.())
        for (const field of TRANSLUCENCY_FIELDS)
          translucency[field] = own[field];
      resolveReady();
    },
  };
}
