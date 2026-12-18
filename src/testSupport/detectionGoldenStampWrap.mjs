/**
 * A variant of the detection goldens' runs (`detectionGoldenRun.mjs`) whose
 * solves' layer stamp (`detection.js`, `_layerSweepStamp`) starts two short
 * of where a Uint32 wraps, so a scene's first solves cross it: the frames
 * must be the scene's golden.
 */
export default {
  beforeInit(ctx) {
    ctx.core.detection._setLayerSweepStampForTest(2 ** 32 - 2);
  },
};
