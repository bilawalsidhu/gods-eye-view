/**
 * The detection sweep's module worker (`detectionSweepClient.js` starts
 * it): it keeps a mirror of each source the page sends and answers each
 * input with its result (`createDetectionSweepHost`), every array moved.
 */
import { createDetectionSweepHost } from './detectionSweepClient.js';

const host = createDetectionSweepHost((message, transfer) =>
  self.postMessage(message, transfer),
);
self.onmessage = (event) => host.receive(event.data);
