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
  terrain = null,
  inputFor = defaultInputFor,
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
    terrain,
    inputFor,
    picking,
  };
  parts.rendering = createRendering(context);
  parts.ingestion = createIngestion(context);
  parts.interaction = createInteraction(context);
  return createLifecycle(context);
}
export {
  selectCableReferenceLabelWinners,
  cableReferencePriority,
  createCableOverlayEntry,
  createCableOverlayPublisher,
  createCableReferenceSweepGate,
  updateCableReferenceStem,
} from './overlay.js';
export {
  CABLE_GROUND_MAX_ALTITUDE_M,
  CABLE_GROUND_MAX_BATCH,
  CABLE_NODE_COLOR,
  CABLE_NODE_DISPLAY_RANGE,
  CABLE_NODE_FADE_BY_DISTANCE,
  CABLE_NODE_SCALE_BY_DISTANCE,
  CABLE_NODE_SIZE_PX,
  CABLE_REFERENCE_LABEL_WINNER_CAP,
  CABLE_OVERLAY_SOURCE_ID,
  CABLE_OVERLAY_COLLISION_CAPACITY,
  CABLE_STEM_TIP_EPSILON_M,
  CABLE_SWEEP_MOTION_PROBE_INTERVAL_MS,
  CABLE_SWEEP_MOTION_EPSILON_M,
} from './policy.js';
