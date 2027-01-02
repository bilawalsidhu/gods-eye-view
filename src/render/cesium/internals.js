/**
 * @module render/cesium/internals
 * @description Every read or write of a private Cesium field, in one place.
 *
 * The app otherwise uses Cesium's public API. Each helper here names one private
 * field the app depends on and says why; `internals.test.mjs` fails when the
 * installed Cesium no longer declares one of them, and a source scan fails
 * when a private field is reached anywhere else.
 */

/**
 * The shader code Cesium places a polyline's corners with. Used by
 * `drawLineRuns.js`, whose lines are drawn as Cesium's own.
 * @param {object} Cesium The Cesium module.
 * @returns {string} GLSL.
 */
export function polylineShaderCommon({ _shadersPolylineCommon }) {
  return _shadersPolylineCommon;
}

/**
 * The scene's main view, whose per-pass command arrays outlive a frame.
 * Used by `sceneCommandRelease.js` to drop references to destroyed commands.
 * @param {object} scene Cesium Scene.
 * @returns {object|undefined} Cesium `View`.
 */
export function defaultView(scene) {
  return scene?._defaultView;
}

/**
 * The offscreen view `sampleHeight` and `pickFromRay` render into.
 * @param {object} scene Cesium Scene.
 * @returns {object|undefined} Cesium `View`.
 */
export function pickOffscreenView(scene) {
  return scene?._picking?._pickOffscreenView;
}

/**
 * A view's command-extent records, each holding the command it last drew.
 * @param {object} view Cesium `View`.
 * @returns {Array<{command: object}>}
 */
export function commandExtents(view) {
  return view?._commandExtents || [];
}

/**
 * Whether the widget's render loop is marked running. The render failure
 * notice keeps it marked while a frame it wraps throws, so a Retry before the
 * loop's queued frame starts no second loop.
 * @param {object} widget CesiumWidget.
 * @returns {boolean}
 */
export function renderLoopRunning(widget) {
  return widget?._renderLoopRunning === true;
}

/**
 * Mark the widget's render loop running again (see `renderLoopRunning`).
 * @param {object} widget CesiumWidget.
 */
export function markRenderLoopRunning(widget) {
  if (widget) widget._renderLoopRunning = true;
}

/**
 * Finish a raise a throwing listener cut short. Until a raise ends, Cesium's
 * `Event` only queues added and removed listeners (`_toAdd`, `_toRemove`);
 * apply that queue to `_listeners` and end the raise
 * (`_invokingListeners`). Used by the render failure notice.
 * @param {object} event Cesium Event.
 */
export function finishEventRaise(event) {
  if (!event?._invokingListeners) return;
  event._invokingListeners = false;
  for (const [listener, scopes] of event._toAdd) {
    const added = event._listeners.get(listener) ?? new Set();
    scopes.forEach((scope) => added.add(scope));
    event._listeners.set(listener, added);
  }
  event._toAdd.clear();
  for (const [listener, scopes] of event._toRemove) {
    const left = event._listeners.get(listener);
    scopes.forEach((scope) => left?.delete(scope));
    if (left?.size === 0) event._listeners.delete(listener);
  }
  event._toRemove.clear();
}

/**
 * Whether the scene has a render pending that its next tick will draw in
 * request-render mode: a request, or a depth-buffer or HDR change. With
 * `cameraMovedSinceRender` and the time check, this is the test
 * `Scene.render` makes after `preUpdate`, so the frame port can say at
 * `preUpdate` whether the tick draws.
 * @param {object} scene Cesium Scene.
 * @returns {boolean}
 */
export function renderPending(scene) {
  return Boolean(
    scene._renderRequested || scene._logDepthBufferDirty || scene._hdrDirty,
  );
}

/**
 * Whether a model's dynamic environment map has nothing left to do: no
 * stage dirty, no compute command queued and no shader change waiting to be
 * drawn. It builds over several frames after the model is ready (radiance
 * map, specular convolutions, irradiance, then spherical harmonics read
 * back), each stage changing the model's lighting, and asks for none of
 * those frames itself; a widget that rests early keeps the unlit model.
 * One that cannot update (not enabled, or the model has its own lighting)
 * never changes, so it is settled.
 * @param {object} manager Cesium DynamicEnvironmentMapManager.
 * @returns {boolean}
 */
export function environmentMapSettled(manager) {
  if (!manager.enabled || !manager.shouldUpdate) return true;
  return !(
    manager._shouldReset ||
    manager._radianceMapDirty ||
    manager._radianceCommandsDirty ||
    manager._convolutionsCommandsDirty ||
    manager._irradianceCommandDirty ||
    manager._irradianceTextureDirty ||
    manager._sphericalHarmonicCoefficientsDirty ||
    manager._shouldRegenerateShaders ||
    manager._radianceMapComputeCommands?.some(Boolean) ||
    manager._convolutionComputeCommands?.some(Boolean) ||
    manager._irradianceComputeCommand
  );
}

/**
 * Calls `cb` each time Cesium completes a request or a worker task, in any
 * scene. A scene redraws on its own after each (its `requestRenderAfterFrame`
 * listeners): a terrain picker build after the camera moves, say, which no
 * loading flag shows. `whenSettled` uses it to tell when that work has
 * stopped. Both events are marked private.
 * @param {{RequestScheduler: object, TaskProcessor: object}} cesium The
 *   Cesium namespace.
 * @param {() => void} cb
 * @returns {() => void} Removes the listeners.
 */
export function onEngineWorkCompleted({ RequestScheduler, TaskProcessor }, cb) {
  const offs = [
    RequestScheduler.requestCompletedEvent.addEventListener(() => cb()),
    onEngineTask({ TaskProcessor }, () => cb()),
  ];
  return () => offs.forEach((off) => off());
}

/**
 * Caps primitive geometry at `limit` workers. Cesium makes one
 * `createGeometry` processor for each CPU core but one (`Primitive.js`); each
 * starts its worker on its first task and keeps it for the page's life. Apply before the first geometry
 * task: a worker started earlier is never stopped. `_workerPath` names a
 * processor's worker script.
 * @param {{TaskProcessor: Function}} cesium The Cesium namespace.
 * @param {number} limit Workers to build geometry in, 1 or more.
 */
export function capGeometryWorkers({ TaskProcessor }, limit) {
  const schedule = TaskProcessor.prototype.scheduleTask;
  const kept = [];
  let turn = 0;
  function scheduleWithinLimit(parameters, transferableObjects) {
    let processor = this;
    if (this._workerPath === 'createGeometry' && !kept.includes(this)) {
      if (kept.length < limit) kept.push(this);
      else processor = kept[turn++ % kept.length];
    }
    return schedule.call(processor, parameters, transferableObjects);
  }
  TaskProcessor.prototype.scheduleTask = scheduleWithinLimit;
}

/**
 * Runs `fn` at the end of the scene's current tick, drawn or not: Cesium's
 * after-render queue, which every `Scene.render` empties after its draw (if
 * any) and before `postRender`. `fn` must return nothing; a truthy return
 * asks for another frame.
 * @param {object} scene Cesium Scene.
 * @param {() => void} fn
 */
export function atEndOfTick(scene, fn) {
  // A scene without Cesium's frame state (a stand-in) has no tick to end.
  scene._frameState?.afterRender?.push(fn);
}

/**
 * The scene time of the last drawn frame, for `maximumRenderTimeChange`.
 * @param {object} scene Cesium Scene.
 * @returns {object|undefined} Cesium JulianDate.
 */
export function lastRenderTime(scene) {
  return scene._lastRenderTime;
}

/**
 * The camera as the scene last saw it move, which `Scene.render` compares
 * the camera with to decide whether it moved.
 * @param {object} scene Cesium Scene.
 * @returns {object|undefined} Cesium Camera.
 */
export function lastSeenCamera(scene) {
  return scene._view?._cameraClone;
}

/**
 * The scene's WebGL context, for diagnostics that read the GPU directly.
 * @param {object} scene Cesium Scene.
 * @returns {WebGLRenderingContext|WebGL2RenderingContext|undefined}
 */
export function webglContext(scene) {
  return scene?.context?._gl;
}

/**
 * Whether the scene drew its globe depth into its own framebuffer this frame,
 * the depth a direct read of the pick-depth textures relies on.
 * @param {object} scene Cesium Scene.
 * @returns {boolean|undefined}
 */
export function usesGlobeDepthFramebuffer(scene) {
  return scene?._environmentState?.useGlobeDepthFramebuffer;
}

/**
 * A Cesium Framebuffer's own WebGL framebuffer.
 * @param {object} framebuffer Cesium Framebuffer.
 * @returns {WebGLFramebuffer|undefined}
 */
export function rawFramebuffer(framebuffer) {
  return framebuffer?._framebuffer;
}

/**
 * A Cesium Texture's own WebGL texture.
 * @param {object} texture Cesium Texture.
 * @returns {WebGLTexture|undefined}
 */
export function rawTexture(texture) {
  return texture?._texture;
}

/**
 * The WebGL binding point a Cesium Buffer was made for: `ARRAY_BUFFER` for a
 * vertex buffer, `ELEMENT_ARRAY_BUFFER` for an index buffer,
 * `PIXEL_PACK_BUFFER` for one `readPixels` writes. `bufferReadCopies.js`
 * keeps copies of the first two only.
 * @param {object} buffer Cesium Buffer.
 * @returns {number|undefined} A WebGL enum.
 */
export function bufferTarget(buffer) {
  return buffer._bufferTarget;
}

/**
 * The WebGL context a Cesium Buffer's methods call.
 * @param {object} buffer Cesium Buffer.
 * @returns {WebGL2RenderingContext|WebGLRenderingContext|object|undefined}
 */
export function bufferGl(buffer) {
  return buffer._gl;
}

/**
 * Give a Cesium Buffer's methods another context to call, or its own back.
 * `bufferReadCopies.js` answers `getBufferData`'s `getBufferSubData` from a
 * copy this way, for the length of that call only.
 * @param {object} buffer Cesium Buffer.
 * @param {object} gl A WebGL context, or an object with the methods used.
 */
export function setBufferGl(buffer, gl) {
  buffer._gl = gl;
}

/**
 * The entity Cesium's EntityView tracks: set once tracking has started and
 * framed its entity, which can be frames after `trackedEntity` is set.
 * @param {object} widget Viewer or CesiumWidget.
 * @returns {object|null} Entity.
 */
export function trackedEntityViewEntity(widget) {
  return (widget?._cesiumWidget ?? widget)?._entityView?.entity ?? null;
}

/**
 * Whether a camera flight is under way. Cesium clears it before calling a
 * flight's `complete`, so it reads false inside that callback.
 * @param {object} camera Cesium Camera.
 * @returns {boolean}
 */
export function cameraFlightActive(camera) {
  return camera?._currentFlight != null;
}

/**
 * Run the camera's `changed` check, as a scene does once a frame. For a
 * camera driven without a scene (the reference camera traces).
 * @param {object} camera Cesium Camera.
 */
export function updateCameraChanged(camera) {
  camera._updateCameraChanged();
}

/**
 * The error a billboard's image failed to load with, if it did: Cesium
 * keeps `ready` false then, so `whenSettled` reports the failure instead of
 * waiting out its timeout.
 * @param {object} billboard Cesium Billboard.
 * @returns {Error|undefined}
 */
export function billboardLoadError(billboard) {
  return billboard.loadError;
}

/**
 * Frees the globe tiles the frame just drawn did not use. Cesium trims its
 * tile cache only while tiles are loading, so a settled view never would;
 * the renderer's `releaseUnused` trims it after a drawn frame, while the
 * queue still marks what that frame drew.
 * @param {object} globe Cesium Globe.
 */
export function trimGlobeTiles(globe) {
  globe?._surface?._tileReplacementQueue?.trimTiles(0);
}

/**
 * The globe tiles the last frame drew, for timed imagery to tell when a
 * frame's own imagery is what they draw (`imageryFrames.js`); Cesium says
 * only whether every tile has loaded, prefetched layers included.
 * @param {object} globe Cesium Globe.
 * @returns {object[]} Cesium QuadtreeTiles.
 */
export function globeTilesDrawn(globe) {
  return globe?._surface?._tilesToRender ?? [];
}

/**
 * The globe's surface shader set, whose base fragment source Cesium rebuilds
 * when the globe's material or terrain changes. `dayNight.js` edits that
 * source (Cesium's `GlobeFS`) as it is set.
 * @param {object} globe Cesium Globe.
 * @returns {object|undefined} Cesium `GlobeSurfaceShaderSet`.
 */
export function globeSurfaceShaderSet(globe) {
  return globe?._surfaceShaderSet;
}

/**
 * Drops the shader programs a surface shader set has built, so the next
 * frame builds them from its current base source.
 * @param {object} set Cesium `GlobeSurfaceShaderSet`.
 */
export function dropGlobeSurfaceShaders(set) {
  if (set) set._shadersByTexturesFlags = [];
}

/**
 * The compute command a Sun builds its sprite texture with, present only on
 * the update that (re)builds it; `dayNight.js` swaps its fragment shader.
 * @param {object} sun Cesium Sun.
 * @returns {object|undefined} Cesium `ComputeCommand`.
 */
export function sunTextureCommand(sun) {
  return sun?._commands?.computeCommand;
}

/**
 * The material of the Moon's ellipsoid, whose `color` uniform scales its
 * texture; `dayNight.js` brightens it.
 * @param {object} moon Cesium Moon.
 * @returns {object|undefined} Cesium `Material`.
 */
export function moonMaterial(moon) {
  return moon?._ellipsoidPrimitive?.material;
}

const NO_CREDITS = Object.freeze([]);

/**
 * What a credit display shows, for the credits port to report: its static
 * credits, the credit elements of the frame under way or last drawn (each
 * `{credit, count}`, a static one counted `Number.MAX_VALUE`) and the logo
 * credit it shows first. Cesium's public API only adds and removes static
 * credits; the per-frame ones (imagery, terrain and tile credits) are seen
 * nowhere else.
 * @param {object} display Cesium CreditDisplay.
 * @returns {{statics: object[], screen: object[], lightbox: object[],
 *   logo: object|undefined}}
 */
export function creditDisplayContents(display) {
  const frame = display?._currentFrameCredits;
  return {
    statics: display?._staticCredits ?? NO_CREDITS,
    screen: frame?.screenCredits?.values ?? NO_CREDITS,
    lightbox: frame?.lightboxCredits?.values ?? NO_CREDITS,
    logo: display?._currentCesiumCredit,
  };
}

/**
 * The texture a material holds for an image uniform. A material takes a
 * texture handed to a uniform (and destroys it when it takes the next one,
 * or is destroyed) only when it next updates; `draw.js` destroys one handed
 * over but never taken, so it does not leak.
 * @param {object} material Cesium Material.
 * @param {string} uniform The uniform's name.
 * @returns {object|undefined} Cesium Texture.
 */
export function materialTexture(material, uniform) {
  return material?._textures?.[uniform];
}

/**
 * The texture a custom shader holds for a texture uniform, once it has made
 * it. A custom shader takes a new texture uniform only as a texture it makes
 * (and the old one it destroys) on its next update; `drawModels.js` writes a
 * posed model's part matrices into this texture in place instead, each frame
 * a part spins.
 * @param {object} shader Cesium CustomShader.
 * @param {string} uniform The uniform's name.
 * @returns {object|undefined} Cesium Texture.
 */
export function customShaderTexture(shader, uniform) {
  return shader?._textureManager?.getTexture?.(uniform);
}

/**
 * Answer Cesium's "the ground height under the camera is stale" flag.
 * `Scene.render` sets it when the camera has moved; `Scene.initializeFrame`
 * reads the ground when it is set, then clears it. `eyeGroundHeight.js` keeps
 * one read for several frames this way. Not enumerable: `destroyObject` reads
 * every enumerable field of a scene it has already half taken apart.
 * @param {object} scene Cesium Scene.
 * @param {{get: (stale: boolean, settle: () => void) => boolean,
 *   cleared: () => void}} answer What Cesium is told of its own flag (`get`
 *   may `settle` it, clearing it as a read would, without `cleared`), and a
 *   call after each ground read.
 * @returns {() => void} Give the flag back, set. Nothing is done to a scene
 *   without the flag.
 */
export function answerGroundHeightStale(scene, { get, cleared }) {
  const own = Object.getOwnPropertyDescriptor(scene, '_globeHeightDirty');
  if (!own?.configurable || !('value' in own)) return () => {};
  let stale = own.value;
  const settle = () => {
    stale = false;
  };
  Object.defineProperty(scene, '_globeHeightDirty', {
    configurable: true,
    enumerable: false,
    get: () => get(stale, settle),
    set(value) {
      stale = value;
      if (!value) cleared();
    },
  });
  return () => {
    Object.defineProperty(scene, '_globeHeightDirty', { ...own, value: true });
  };
}

/**
 * The ground height Cesium last read under its camera (`Scene#globeHeight`,
 * which its documentation leaves out).
 * @param {object} scene Cesium Scene.
 * @returns {number|undefined} Metres above the ellipsoid.
 */
export function groundHeightUnderCamera(scene) {
  return scene._globeHeight;
}

/**
 * Set the ground height Cesium keeps under its camera (`Scene#globeHeight`),
 * the one `Scene.initializeFrame` tells the camera underground by.
 * @param {object} scene Cesium Scene.
 * @param {number|undefined} height Metres above the ellipsoid.
 */
export function setGroundHeightUnderCamera(scene, height) {
  scene._globeHeight = height;
}

/**
 * Stop the 3D tilesets refreshing the ground height under the camera as
 * their tiles load. After each read under the camera `Scene.initializeFrame`
 * follows the ground under the eye (`Scene#updateHeight` at the camera's own
 * `positionCartographic`); each tileset keeps that follow in its
 * `_addHeightCallbacks` and, after a frame that selects a new tile under the
 * eye, reads the height again (`Scene#getHeight`, which copies tile geometry
 * back from the GPU). Here the tilesets' entries for the camera lose their
 * callback, as Cesium's own removal does; the globe's follow (which reads no
 * GPU memory) and every other follow (clamped billboards and models) are
 * left as they are. The next read under the camera removes these entries
 * and follows afresh. Allocates nothing.
 * @param {object} scene Cesium Scene.
 * @returns {number} How many it muted.
 */
export function muteTilesetGroundFollow(scene) {
  const eye = scene?.camera?.positionCartographic;
  const primitives = scene?.primitives;
  if (!eye || !primitives) return 0;
  let muted = 0;
  // Cesium follows on the scene's own primitives, not nested ones.
  for (let i = 0; i < primitives.length; i++) {
    const primitive = primitives.get(i);
    if (primitive?.isCesium3DTileset !== true) continue;
    const follows = primitive._addHeightCallbacks;
    if (!Array.isArray(follows)) continue;
    for (let j = 0; j < follows.length; j++) {
      const follow = follows[j];
      if (follow.positionCartographic !== eye || !follow.callback) continue;
      follow.callback = undefined;
      muted++;
    }
  }
  return muted;
}

/**
 * The tiles a 3D tileset selected in its last update, those it draws and
 * that `Cesium3DTileset#pick` (its height reads) intersects.
 * @param {object} tileset Cesium3DTileset.
 * @returns {object[]|undefined} Cesium3DTile, not to be changed.
 */
export function selectedTiles(tileset) {
  return tileset?._selectedTiles;
}

/**
 * The volume a 3D tile and all its descendants lie in: an oriented box (a
 * region's too) or a sphere, both with `distanceSquaredTo`.
 * @param {object} tile Cesium3DTile.
 * @returns {object|undefined}
 */
export function tileVolume(tile) {
  return tile?._boundingVolume?.boundingVolume;
}

/**
 * The loaded surface's height at a point: 3D tiles and terrain, as Cesium's
 * own collision and clamping find it (`Scene#getHeight`, marked private).
 * `anchoredZoom.js` keeps an anchored zoom's eye above it.
 * @param {object} scene Cesium Scene.
 * @param {object} cartographic Cesium Cartographic.
 * @param {number} [heightReference] Cesium HeightReference.
 * @returns {number|undefined} Metres above the ellipsoid.
 */
export function surfaceHeight(scene, cartographic, heightReference) {
  return typeof scene?.getHeight === 'function'
    ? scene.getHeight(cartographic, heightReference)
    : undefined;
}

/** The camera controller's coasts, one movement state per kind. */
const CONTROLLER_COASTS = [
  '_lastInertiaZoomMovement',
  '_lastInertiaSpinMovement',
  '_lastInertiaTranslateMovement',
  '_lastInertiaTiltMovement',
];

/**
 * Stop every coast the camera controller is running (its inertia states'
 * `inertiaEnabled`, as Cesium itself turns one off when another kind of
 * movement starts). The next movement of the user's turns its own back on.
 * `anchoredZoom.js` stops them as an anchored zoom takes the camera.
 * @param {object} controller ScreenSpaceCameraController.
 */
export function stopCameraCoasts(controller) {
  for (const name of CONTROLLER_COASTS) {
    const state = controller?.[name];
    if (state) state.inertiaEnabled = false;
  }
}

/**
 * Forget the wheel movements the controller's event aggregator holds, for
 * every modifier: one not yet taken (`CameraEventAggregator`'s `_update`,
 * false while a movement waits for the next frame) and the last one, which
 * zoom inertia replays (`_lastMovement`). So wheel events its zoom did not
 * take are never zoomed or coasted on once it takes the wheel again. The
 * next wheel event is taken and remembered as usual. `anchoredZoom.js` calls
 * it as it gives Cesium the wheel back.
 * @param {object} controller ScreenSpaceCameraController.
 * @param {number} wheelType Cesium `CameraEventType.WHEEL`.
 */
export function forgetWheelMovements(controller, wheelType) {
  const aggregator = controller?._aggregator;
  if (!aggregator) return;
  const key = String(wheelType);
  const isWheel = (name) => name === key || name.startsWith(`${key}+`);
  for (const [name, movement] of Object.entries(aggregator._lastMovement ?? {}))
    if (isWheel(name) && movement) movement.valid = false;
  const update = aggregator._update;
  if (update)
    for (const name of Object.keys(update))
      if (isWheel(name)) update[name] = true;
}

/** Cesium's `Cesium3DTileContentState`, which it does not export. */
export const TILE_CONTENT_STATE = Object.freeze({
  UNLOADED: 0,
  LOADING: 1,
  PROCESSING: 2,
  READY: 3,
  EXPIRED: 4,
  FAILED: 5,
});
const TILE_UNLOADED = TILE_CONTENT_STATE.UNLOADED;
const TILE_FAILED = TILE_CONTENT_STATE.FAILED;

/**
 * A 3D tile's content state (`TILE_CONTENT_STATE`).
 * @param {object} tile Cesium3DTile.
 * @returns {number}
 */
export function tileContentState(tile) {
  return tile._contentState;
}

/**
 * The frame number a tileset traversal last reached a 3D tile in. Every
 * traversal, the pick and preload passes' too, marks each tile it asks for,
 * keeps loaded or selects with it in the frame that does so.
 * @param {object} tile Cesium3DTile.
 * @returns {number}
 */
export function tileTouchedFrame(tile) {
  return tile._touchedFrame;
}

/**
 * The tileset's lists of tiles that last between frames: the requests in
 * flight, the tiles being processed, and those the last traversal asked for,
 * selected, styled or passed through. `photorealTilePruning.js` never
 * prunes a tile any of them holds.
 * @param {object} tileset Cesium3DTileset.
 * @returns {object[][]} Arrays of Cesium3DTiles.
 */
export function tilesetTileLists(tileset) {
  return [
    tileset._requestedTilesInFlight,
    tileset._processingQueue,
    tileset._requestedTiles,
    tileset._selectedTiles,
    tileset._selectedTilesToStyle,
    tileset._emptyTiles,
  ].filter(Array.isArray);
}

/**
 * Put a tile whose content is an external tileset back as it was before
 * that tileset loaded: no content, no children, unloaded, and taken for a
 * tile with content of its own, as Cesium takes every tile with a content
 * address until it loads. Cesium then asks for the tileset again when a
 * traversal needs the tile (`hasUnloadedRenderableContent`), and puts what
 * loads under it. Cesium itself never unloads one (`unloadContent` returns
 * early for a tile without renderable content). The caller destroys the
 * tiles it held.
 * @param {object} tile Cesium3DTile.
 */
export function unloadExternalTileset(tile) {
  tile._content = tile._content && tile._content.destroy();
  tile._contentState = TILE_UNLOADED;
  tile.hasTilesetContent = false;
  tile.hasRenderableContent = true;
  tile.children = [];
}

/**
 * Unload a cached 3D tile's content as Cesium does when its cache is over
 * budget (`Cesium3DTileset.js` `unloadTile`, through `Cesium3DTilesetCache`
 * `unloadTile`): off the cache list, `tileUnload` raised, the load counts
 * taken down, the content freed. A tile not in the cache is left as it is.
 * `photorealTilePruning.js` calls it for tiles nothing has reached for a
 * while, before it prunes the nested tileset holding them.
 * @param {object} tileset Cesium3DTileset.
 * @param {object} tile Cesium3DTile.
 * @returns {boolean} Whether the tile was in the cache.
 */
export function unloadCachedTile(tileset, tile) {
  if (tile.cacheNode === undefined) return false;
  tileset._cache.unloadTile(tileset, tile, unloadTileContent);
  return true;
}

function unloadTileContent(tileset, tile) {
  tileset.tileUnload.raiseEvent(tile);
  tileset._statistics.decrementLoadCounts(tile.content);
  --tileset._statistics.numberOfTilesWithContentReady;
  tile.unloadContent();
}

/**
 * Put a tileset's failed tiles back to unloaded, so Cesium asks for the ones
 * in view again: it requests only unloaded tiles, and leaves a failed one
 * failed for good. `google3d.js` calls it some time after tiles fail. Walks
 * every tile the tileset knows of, as a failure's event names no tile. A tile
 * that failed while its content was processed stays failed: it still holds
 * that content, which Cesium may have counted and cached already.
 * @param {object} tileset Cesium3DTileset.
 * @returns {number} How many were put back.
 */
export function unloadFailedTiles(tileset) {
  let count = 0;
  const stack = [tileset.root];
  while (stack.length > 0) {
    const tile = stack.pop();
    if (tile._contentState === TILE_FAILED && !tile.content) {
      tile._contentState = TILE_UNLOADED;
      count += 1;
    }
    for (const child of tile.children) stack.push(child);
  }
  return count;
}

const setAsideBuilds = new WeakSet();

function findBuildPart(primitive, matches) {
  let part = primitive;
  for (let depth = 0; part && depth < 3; depth += 1) {
    if (matches(part)) return part;
    part = part._primitive;
  }
  return null;
}

/**
 * The Cesium `Primitive` in `primitive` whose asynchronous build failed and
 * still holds the worker's error, or null. A failed build leaves the
 * Primitive FAILED with that error (`_state`, `_error`), and
 * `Primitive.update` throws it on every frame after. A ground or
 * classification primitive builds in an inner `_primitive`, which is
 * followed here.
 * @param {object} primitive A Cesium primitive.
 * @param {{Primitive: Function, PrimitiveState: object}} Cesium The Cesium namespace.
 * @returns {object|null} The failed Cesium `Primitive`.
 */
export function failedBuildIn(primitive, { Primitive, PrimitiveState }) {
  return findBuildPart(
    primitive,
    (part) =>
      part instanceof Primitive &&
      part._state === PrimitiveState.FAILED &&
      part._error !== undefined,
  );
}

/** Whether `dropFailedBuildError` set aside this primitive's build (or an inner one). */
export function buildWasSetAside(primitive) {
  return findBuildPart(primitive, (part) => setAsideBuilds.has(part)) !== null;
}

/**
 * Clear `_error` so the FAILED Primitive draws nothing instead of throwing.
 * Return the error. Its batch table exists, so `getGeometryInstanceAttributes`
 * still works. Empty bounds arrays (unset after an early worker failure)
 * make entity bounding-sphere lookups return none.
 * @param {object} primitive A Cesium `Primitive` (`failedBuildIn`).
 * @param {object} owner A ground, classification or regular primitive.
 * @returns {unknown}
 */
export function dropFailedBuildError(primitive, owner = primitive) {
  const error = primitive._error;
  primitive._instanceBoundingSpheres ??= [];
  primitive._instanceBoundingSpheresCV ??= [];
  // GroundPrimitive also caches entity bounds on the outer primitive.
  if (owner !== primitive && Array.isArray(owner._boundingSpheresKeys)) {
    owner._boundingSpheresKeys.length = 0;
    owner._boundingSpheres.length = 0;
  }
  if (primitive.releaseGeometryInstances)
    primitive.geometryInstances = undefined;
  setAsideBuilds.add(primitive);
  primitive._error = undefined;
  return error;
}

/**
 * Write geometry made for a loaded `Primitive` over its vertex arrays, as if
 * it had been built with it: a line that only moved draws without a new
 * primitive. `combined` is `PrimitivePipeline.combineGeometry`'s answer for
 * the new geometry, asked with the primitive's own options. Its attributes
 * are written over the primitive's buffers, and its bounds set as
 * `createVertexArray` and `Primitive._updateBoundingVolumes` set them (its
 * model matrix is unchanged, so Cesium keeps them as they are). Not loaded,
 * or anything that does not fit its buffers as they are (more vertices, or
 * geometry split differently), changes nothing and answers false.
 * Reads `_va` and `_attributeLocations`; writes `_instanceBoundingSpheres`,
 * `_instanceBoundingSpheresCV`, `_boundingSpheres`, `_boundingSphereWC`,
 * `_boundingSphereCV`, `_boundingSphere2D` and `_boundingSphereMorph`.
 * @param {object} primitive A loaded Cesium `Primitive`.
 * @param {object} combined `PrimitivePipeline.combineGeometry`'s answer.
 * @param {boolean} scene3DOnly The scene's `scene3DOnly`.
 * @param {{BoundingSphere: object}} Cesium The Cesium namespace.
 * @returns {boolean} Whether it was written.
 */
export function rewriteLoadedGeometry(
  primitive,
  combined,
  scene3DOnly,
  { BoundingSphere },
) {
  const arrays = primitive._va;
  const locations = primitive._attributeLocations;
  const geometries = combined.geometries;
  if (!arrays?.length || !locations || geometries?.length !== arrays.length)
    return false;
  // Every write found first: one that cannot be made changes nothing.
  const writes = [];
  for (let g = 0; g < geometries.length; g++) {
    const va = arrays[g];
    const attributes = geometries[g].attributes;
    let found = 0;
    for (const name in attributes) {
      const values = attributes[name]?.values;
      if (!values) continue;
      const at = combined.attributeLocations[name];
      if (at !== locations[name]) return false;
      let buffer = null;
      for (let k = 0; k < va.numberOfAttributes; k++)
        if (va.getAttribute(k).index === at)
          buffer = va.getAttribute(k).vertexBuffer;
      if (!buffer || buffer.sizeInBytes !== values.byteLength) return false;
      writes.push(buffer, values);
      found++;
    }
    let kept = 0;
    for (let k = 0; k < va.numberOfAttributes; k++)
      if (va.getAttribute(k).vertexBuffer) kept++;
    if (found !== kept) return false;
    const indices = geometries[g].indices;
    const indexBuffer = va.indexBuffer;
    if (Boolean(indices) !== Boolean(indexBuffer)) return false;
    if (indices) {
      if (indexBuffer.sizeInBytes !== indices.byteLength) return false;
      writes.push(indexBuffer, indices);
    }
  }
  for (let w = 0; w < writes.length; w += 2)
    writes[w].copyFromArrayView(writes[w + 1], 0);
  primitive._instanceBoundingSpheres = combined.boundingSpheres;
  primitive._instanceBoundingSpheresCV = combined.boundingSpheresCV;
  for (let g = 0; g < geometries.length; g++) {
    const sphere = BoundingSphere.clone(
      geometries[g].boundingSphere,
      primitive._boundingSpheres[g],
    );
    primitive._boundingSpheres[g] = sphere;
    primitive._boundingSphereWC[g] = BoundingSphere.transform(
      sphere,
      primitive.modelMatrix,
      primitive._boundingSphereWC[g],
    );
    if (scene3DOnly) continue;
    const cv = geometries[g].boundingSphereCV;
    const { x, y, z } = cv.center;
    cv.center.x = z;
    cv.center.y = x;
    cv.center.z = y;
    primitive._boundingSphereCV[g] = BoundingSphere.clone(
      cv,
      primitive._boundingSphereCV[g],
    );
    primitive._boundingSphere2D[g] = BoundingSphere.clone(
      primitive._boundingSphereCV[g],
      primitive._boundingSphere2D[g],
    );
    primitive._boundingSphereMorph[g] = BoundingSphere.union(
      primitive._boundingSphereWC[g],
      primitive._boundingSphereCV[g],
      primitive._boundingSphereMorph[g],
    );
  }
  return true;
}

/**
 * The collections inside an `OrderedGroundPrimitiveCollection`, one for each
 * z-index, where entities keep their ground shapes; empty for anything else.
 * @param {object} collection
 * @returns {object[]}
 */
export function orderedGroundLayers(collection) {
  const layers = collection?._collectionsArray;
  return Array.isArray(layers) ? layers : [];
}

/**
 * Calls `cb(error)` each time a Cesium worker task completes, in any scene.
 * `TaskProcessor.taskCompletedEvent` (marked private) carries the error of a
 * failed task and nothing on success.
 * @param {{TaskProcessor: object}} cesium The Cesium namespace.
 * @param {(error: unknown) => void} cb
 * @returns {() => void} Removes the listener.
 */
export function onEngineTask({ TaskProcessor }, cb) {
  return TaskProcessor.taskCompletedEvent.addEventListener(cb);
}

/**
 * Whether a material has read the image its uniform `id` names into a texture,
 * and will not read it again. An update of the material queues a new image
 * (`_loadedImages`, with the image as its `_texturePaths`), the next uploads it.
 * @param {object} material Cesium Material.
 * @param {string} id The uniform's name.
 * @returns {boolean}
 */
export function materialReadImage(material, id) {
  return (
    material._texturePaths?.[id] === material.uniforms[id] &&
    material._loadedImages?.length === 0
  );
}
