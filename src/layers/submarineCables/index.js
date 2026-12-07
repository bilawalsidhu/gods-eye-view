import { createState } from './state.js';
import { createLifecycle } from './lifecycle.js';
import { defaultSweepClock } from './policy.js';
import { createRendering } from './rendering.js';
import { createIngestion } from './ingestion.js';
import { createInteraction } from './interaction.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
export function createSubmarineCableLayer({
  source,
  overlayHost,
  picking = null,
  inputFor = defaultInputFor,
  subscribeMapStack = null,
  sweepClock = defaultSweepClock,
}) {
  if (!source?.fetch || !source.label)
    throw new TypeError(
      'A cable source with a label and fetch(signal) is required',
    );
  const state = createState({ overlayHost, sweepClock });
  const parts = {};
  const context = {
    state,
    parts,
    source,
    inputFor,
    picking,
    subscribeMapStack,
  };
  parts.rendering = createRendering(context);
  parts.ingestion = createIngestion(context);
  parts.interaction = createInteraction(context);
  return createLifecycle(context);
}
export {
  selectCableReferenceLabelWinners,
  cableReferencePriority,
  cleanCableLabel,
  createCableOverlayEntry,
  createCableOverlayPublisher,
  createCableReferenceSweepGate,
  isCoordinateFallbackLabel,
  stemElevationFactor,
  updateCableReferenceStem,
} from './overlay.js';
export {
  featureGeometryQuality,
  smoothCablePath,
  unwrapLongitudes,
} from './geometry.js';
export { lineAlphaForHeightM } from './rendering.js';
export {
  cableClassificationTypeForStack,
  cableClassificationTypeForScene,
} from './surface.js';
export {
  CABLE_REFERENCE_LABEL_MAX_DISTANCE_M,
  CABLE_REFERENCE_LABEL_WINNER_CAP,
  CABLE_OVERLAY_SOURCE_ID,
  CABLE_OVERLAY_COLLISION_CAPACITY,
  CABLE_STEM_FULL_DISTANCE_M,
  CABLE_STEM_MAX_COUNT,
  CABLE_STEM_MAX_DISTANCE_M,
  CABLE_STEM_TIP_EPSILON_M,
  CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
  CABLE_SWEEP_MOTION_EPSILON_M,
} from './policy.js';
