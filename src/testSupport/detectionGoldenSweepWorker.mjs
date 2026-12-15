/**
 * A variant of the detection goldens' runs (`detectionGoldenRun.mjs`) whose
 * sweep of the sources' rows (`detectionSweep.js`) runs as through a
 * worker: a sweep host of its own (`createDetectionSweepHost`) reached by a
 * round trip (`roundTripTransport`), each message copied as `postMessage`
 * copies it, its arrays moved, and the answer delivered
 * `DETECTION_GOLDEN_LAG` frames later (1 when unset; 0 delivers it at
 * once, after the paint that sent it). Compare it with `--lag k` for the
 * frames its results are behind.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const lag = Number(process.env.DETECTION_GOLDEN_LAG ?? 1);

export default {
  async beforeInit(ctx) {
    const { createDetectionSweepHost } = await import(
      pathToFileURL(
        path.join(ctx.core.root, 'src/data/detectionSweepClient.js'),
      ).href
    );
    const transport = ctx.world.transports.roundTripTransport(lag, (post) =>
      createDetectionSweepHost(post),
    );
    ctx.world.portLinks.push(transport);
    ctx.core.detection.useDetectionSweepTransport(transport);
  },
};
