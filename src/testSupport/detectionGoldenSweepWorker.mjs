/**
 * A variant of the detection goldens' runs (`detectionGoldenRun.mjs`) whose
 * index of where the sources' rows can be (`detectionSweep.js`) is made as
 * by a worker: an index host of its own (`createDetectionSweepHost`)
 * reached by a round trip (`roundTripTransport`), each message copied as
 * `postMessage` copies it, its arrays moved, and the answer delivered
 * `DETECTION_GOLDEN_LAG` frames later (1 when unset; 0 delivers it at once,
 * after the paint that sent it). The index is never read for a decision
 * the page does not make itself, so every frame is the same as without it:
 * compare it with no lag.
 *
 * `DETECTION_GOLDEN_WORKER=fail@<frame>` has the worker fail at that frame
 * (an error), `stall@<frame>` stop answering from it.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const lag = Number(process.env.DETECTION_GOLDEN_LAG ?? 1);
const [trouble, at] = (process.env.DETECTION_GOLDEN_WORKER ?? '').split('@');
const troubleFrame = Number(at);

export default {
  async beforeInit(ctx) {
    const { createDetectionSweepHost } = await import(
      pathToFileURL(
        path.join(ctx.core.root, 'src/data/detectionSweepClient.js'),
      ).href
    );
    let stalled = false;
    const transport = ctx.world.transports.roundTripTransport(lag, (post) =>
      createDetectionSweepHost((message, transfer) => {
        // A stalled worker answers nothing.
        if (!stalled) post(message, transfer);
      }),
    );
    ctx.world.portLinks.push(transport);
    ctx.world.sweepTrouble = () => {
      if (ctx.frame !== troubleFrame) return;
      if (trouble === 'fail') transport.failed = true;
      if (trouble === 'stall') stalled = true;
    };
    ctx.core.detection.useDetectionSweepTransport(transport);
  },
  afterFrame(ctx) {
    ctx.world.sweepTrouble?.();
  },
};
