/**
 * A variant of the detection goldens' runs (`detectionGoldenRun.mjs`) whose
 * port layers hand objects (`getDetectableObjects`) and no detection
 * source: the same contacts, placed and sized as a source has detection
 * place and size them, read as objects.
 */
export default {
  beforeInit(ctx) {
    ctx.world.handObjects = true;
  },
};
