/**
 * A variant of the detection goldens' runs (`detectionGoldenRun.mjs`) whose
 * port layers' sources cross to detection through a loopback transport
 * (`detectionTransport.mjs`): copied as `postMessage` copies them, their
 * buffers moved, and delivered `DETECTION_GOLDEN_LAG` frames later (1 when
 * unset; 0 delivers at once, through the copy).
 */
const lag = Number(process.env.DETECTION_GOLDEN_LAG ?? 1);

export default {
  beforeInit(ctx) {
    ctx.world.portTransport = { kind: 'loopback', lag };
  },
};
