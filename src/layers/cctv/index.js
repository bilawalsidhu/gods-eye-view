import { createCalibration } from './calibration.js';
import { createTesting } from './testing.js';
import { createProjection } from './projection.js';
import { createCards } from './cards.js';
import { createModel } from './model.js';
import { createGround } from './ground.js';
import { createGeometry } from './geometry.js';
import { createCatalog } from './catalog.js';
import { createFrames } from './frames.js';
import { createRendering } from './rendering.js';
import { createGeometryQueue } from './geometryQueue.js';
import { createSelection } from './selection.js';
import { createHover } from './hover.js';
import { createNavigation } from './navigation.js';
import { createPresentation } from './presentation.js';
import { createLifecycle } from './lifecycle.js';
import { createHealth } from './health.js';
import { createControls } from './controls.js';
import { createIngestion } from './ingestion.js';
import { createState } from './state.js';
import { createDrawSets } from './drawSets.js';
import { CCTV_SOURCE_METHODS } from './sourcePolicy.js';

/** Each part's own factory, by the name `parts` replaces it under. */
const CCTV_PART_FACTORIES = Object.freeze({
  state: createState,
  drawSets: createDrawSets,
  calibration: createCalibration,
  testing: createTesting,
  projection: createProjection,
  cards: createCards,
  model: createModel,
  ground: createGround,
  geometry: createGeometry,
  catalog: createCatalog,
  frames: createFrames,
  rendering: createRendering,
  geometryQueue: createGeometryQueue,
  selection: createSelection,
  hover: createHover,
  navigation: createNavigation,
  presentation: createPresentation,
  lifecycle: createLifecycle,
  health: createHealth,
  controls: createControls,
  ingestion: createIngestion,
});

/**
 * Construct one layer with its own scene state and supplied application services.
 *
 * The camera source supplies `getCatalog`, `getHealth`, `getFrameUrl` and
 * `getMediaUrl`. A source may also set `framesCarryTime: true` when each
 * response from its frame URLs carries the frame's capture time, in
 * milliseconds since the epoch, in the `X-CCTV-Frame-Time` header: the
 * camera's card in Context, its bigger view and the docked view then fetch
 * or show the frame with that time. Frames from another origin need the
 * header listed in `Access-Control-Expose-Headers`. A frame without the
 * header shows no time.
 *
 * `parts` replaces parts by name (`catalog`, `lifecycle`, `rendering`…): each
 * replacement is called with the layer's context in place of the part's own
 * factory, which it may call and extend; `state` is called with `{ services }`,
 * as its own factory is. A replacement returns its part, an object.
 */
export function createCctvLayer({
  services,
  source,
  presentation = null,
  parts: given = null,
}) {
  const replacements = given ?? {};
  if (!CCTV_SOURCE_METHODS.every((key) => typeof source?.[key] === 'function'))
    throw new TypeError('A camera source is required');
  for (const [name, factory] of Object.entries(replacements)) {
    if (!Object.hasOwn(CCTV_PART_FACTORIES, name))
      throw new TypeError(`Unknown camera layer part: ${name}`);
    if (typeof factory !== 'function')
      throw new TypeError(`Camera layer part ${name} must be a function`);
  }
  // A part the caller replaces is built by its factory, on the same context
  // and in the same order; it may call Core's factory and change what it returns.
  const factoryOf = (name) =>
    Object.hasOwn(replacements, name)
      ? replacements[name]
      : CCTV_PART_FACTORIES[name];
  // A replacement's part is checked; the layer's own factories return theirs.
  const make = (name, args) => {
    const replaced = Object.hasOwn(replacements, name);
    const part = factoryOf(name)(args);
    if (replaced && (part === null || typeof part !== 'object'))
      throw new TypeError(`Camera layer part ${name} returned no part`);
    return part;
  };
  const build = (name) => make(name, context);
  const state = make('state', { services });
  const parts = {};
  const context = { state, services, parts, source, presentation };
  parts.drawSets = build('drawSets');
  parts.calibration = build('calibration');
  parts.testing = build('testing');
  parts.projection = build('projection');
  parts.cards = build('cards');
  parts.model = build('model');
  parts.ground = build('ground');
  parts.geometry = build('geometry');
  parts.catalog = build('catalog');
  parts.frames = build('frames');
  parts.rendering = build('rendering');
  parts.geometryQueue = build('geometryQueue');
  parts.selection = build('selection');
  parts.hover = build('hover');
  parts.navigation = build('navigation');
  parts.presentation = build('presentation');
  parts.lifecycle = build('lifecycle');
  parts.health = build('health');
  parts.controls = build('controls');
  parts.ingestion = build('ingestion');
  return Object.assign(
    {},
    parts.controls.methods,
    parts.lifecycle.methods,
    parts.ingestion.methods,
    {
      calibrationPatchMovesAnchor:
        parts.calibration.calibrationPatchMovesAnchor,
      migrateRangeScaleForFloor: parts.calibration.migrateRangeScaleForFloor,
      _pushAmbientCardEntriesForTest:
        parts.testing._pushAmbientCardEntriesForTest,
      _setCctvOverlayHostForTest: parts.testing._setCctvOverlayHostForTest,
      createCctvProjectionOverlayEntry:
        parts.projection.createCctvProjectionOverlayEntry,
      setVideoConsumer: parts.projection.setVideoConsumer,
      getActiveVideoElement: parts.projection.getActiveVideoElement,
      setCctvCardPresentationOptions:
        parts.cards.setCctvCardPresentationOptions,
      surfaceRegimeKey: parts.ground.surfaceRegimeKey,
      normalizeCoverageMode: parts.model.normalizeCoverageMode,
      readCalibrationStoreV2: parts.calibration.readCalibrationStoreV2,
      writeCalibrationStoreV2: parts.calibration.writeCalibrationStoreV2,
      deriveCalBadge: parts.calibration.deriveCalBadge,
      computeFrustumGeometry: parts.geometry.computeFrustumGeometry,
      activationProbeClampRange: parts.geometry.activationProbeClampRange,
      flatGroundAxisDistance: parts.geometry.flatGroundAxisDistance,
      frameSignatureFromPixels: parts.frames.frameSignatureFromPixels,
      _createCctvProjectionPlaneForTest:
        parts.testing._createCctvProjectionPlaneForTest,
      _updateCctvProjectionPlaneForTest:
        parts.testing._updateCctvProjectionPlaneForTest,
      applyCctvFocusDeemphasis: parts.rendering.applyCctvFocusDeemphasis,
      createGeometryProgressNotifier:
        parts.geometryQueue.createGeometryProgressNotifier,
      processCctvGeometryQueueBatch:
        parts.geometryQueue.processCctvGeometryQueueBatch,
      cctvGeometryDrainPacing: parts.geometryQueue.cctvGeometryDrainPacing,
      processCctvGeometryDrainBatch:
        parts.geometryQueue.processCctvGeometryDrainBatch,
      prioritizeActiveCctvGeometryRecord:
        parts.geometryQueue.prioritizeActiveCctvGeometryRecord,
      processGeometryBatch: parts.geometryQueue.processGeometryBatch,
      hideCctvRecordVisuals: parts.rendering.hideCctvRecordVisuals,
      refreshCoverageStyles: parts.rendering.refreshCoverageStyles,
      refreshHorizonCulling: parts.rendering.refreshHorizonCulling,
      _viewRecordIdsForTest: () =>
        state._viewRecords.map((record) => record.camera.id),
      clearProbeClampOnDeactivation:
        parts.geometry.clearProbeClampOnDeactivation,
      cctvRecordNeedsActivation: parts.model.cctvRecordNeedsActivation,
      bindCctvWorldClickGesture: parts.selection.bindCctvWorldClickGesture,
      setActiveCamera: parts.selection.setActiveCamera,
      deactivateActiveCamera: parts.selection.deactivateActiveCamera,
      cctvEmptyClickDeselects: parts.selection.cctvEmptyClickDeselects,
      materializeCctvCoverageEntities:
        parts.geometry.materializeCctvCoverageEntities,
      materializeCctvActiveCoverageEntities:
        parts.geometry.materializeCctvActiveCoverageEntities,
      materializeCctvVisibleCoverageEntities:
        parts.geometry.materializeCctvVisibleCoverageEntities,
      _extractPickedCameraIdForTest:
        parts.testing._extractPickedCameraIdForTest,
      _setCctvCoverageStateForTest: parts.testing._setCctvCoverageStateForTest,
      _cctvIconsForTest: parts.testing._cctvIconsForTest,
      _cctvDrawnForTest: parts.testing._cctvDrawnForTest,
      focusCctvRecord: parts.navigation.focusCctvRecord,
      maybeAutoHop: parts.navigation.maybeAutoHop,
      setPreviewedCamera: parts.navigation.setPreviewedCamera,
      openingCameraId: parts.navigation.openingCameraId,
      reopenNearestCamera: parts.navigation.reopenNearestCamera,
      cctvCycleIndex: parts.navigation.cctvCycleIndex,
      hasCamerasNear: parts.lifecycle.hasCamerasNear,
    },
  );
}
export {
  CCTV_CALIBRATION_STORAGE_KEY_V2,
  FRUSTUM_GROUND_CLEARANCE_M,
  CCTV_FOCUS_RESULT,
  CCTV_PROJECTION_OVERLAY_SOURCE_ID,
  CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
} from './policy.js';

export { createCctvSource } from './source.js';

export { CCTV_AMBIENT_CARD_MAX } from '../../data/cctvLod.js';
export {
  CCTV_OVERLAY_SOURCE_ID,
  createCctvThumbnailOverlayEntry,
  createFrameSlot,
} from '../../data/cctvCards.js';
