/**
 * The detection overlay's main-thread time per frame at a regional view,
 * every glyph drawn: `count` aircraft from a detection source, a quarter of
 * them near the view, the camera panning (`portRegionBenchScene`). Reports
 * each phase (`detection:collect`, `:sweep`, `:solve`, `:labels`, `:paint`,
 * from `detectionPhases.js`) and their sum, as the mean over the frames
 * after a warm-up.
 *
 *   node scripts/bench-detection-overlay.mjs [count] [frames] [--root <dir>] [--worker]
 *
 * `--root <dir>`: run the Core checkout at `<dir>` (its `src/`, an older
 * one, say) in place of this one. `--worker`: the sweep of the sources' rows
 * in a worker thread (`detectionSweepWorker.js`), as a page's module worker
 * runs it, each frame given the time to answer: what is reported is the
 * main thread's alone.
 */
import { PerformanceObserver } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  runScene,
  portRegionBenchScene,
} from '../src/testSupport/detectionGolden.mjs';

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const numbers = args.filter(
  (a, i) => /^\d+$/.test(a) && args[i - 1] !== '--root',
);
const count = Number(numbers[0] ?? 50_000);
const frames = Number(numbers[1] ?? 120);
const root = option('--root');
const inWorker = args.includes('--worker');
const WARM = 30;

/** A transport to the sweep's worker module in a worker thread. */
function workerTransport() {
  const url = pathToFileURL(
    path.resolve(
      import.meta.dirname,
      '../src/data/detectionSweepWorker.js',
    ),
  ).href;
  const worker = new Worker(
    `const { parentPort } = require('node:worker_threads');
     globalThis.self = {
       postMessage: (m, t) => parentPort.postMessage(m, t),
       onmessage: null,
     };
     parentPort.on('message', (data) => self.onmessage({ data }));
     import(${JSON.stringify(url)});`,
    { eval: true },
  );
  let handler = null;
  const state = { answers: 0 };
  worker.on('message', (message) => {
    state.answers++;
    handler?.(message);
  });
  return {
    worker,
    state,
    failed: false,
    post: (message, transfer) => worker.postMessage(message, transfer),
    onMessage(fn) {
      handler = fn;
    },
    close() {},
  };
}

const sums = new Map();
let measuring = false;
const observer = new PerformanceObserver((list) => {
  if (!measuring) return;
  for (const entry of list.getEntries())
    if (entry.name.startsWith('detection:'))
      sums.set(entry.name, (sums.get(entry.name) ?? 0) + entry.duration);
});
observer.observe({ entryTypes: ['measure'] });

let transport = null;
await runScene('bench-region', {
  scene: portRegionBenchScene(count, frames),
  // No record of what each paint drew: a page keeps none.
  record: false,
  variant: {
    ...(root ? { root: path.resolve(root) } : {}),
    beforeInit(ctx) {
      ctx.world.placePorts = false;
      ctx.world.portWritesOnce = true;
      if (inWorker) {
        transport = workerTransport();
        ctx.core.detection.useDetectionSweepTransport(transport);
      }
    },
    async afterFrame({ frame }) {
      if (frame === WARM - 1) measuring = true;
      // A frame's gap: the worker's answer to this frame comes back in it
      // (the scene's timers are its own, so the gap is waited out on the
      // event loop).
      if (!transport) return;
      const seen = transport.state.answers;
      for (let i = 0; i < 100_000 && transport.state.answers === seen; i++)
        await new Promise((resolve) => setImmediate(resolve));
    },
  },
});
await new Promise((resolve) => setTimeout(resolve, 50));
observer.disconnect();
if (transport) await transport.worker.terminate();
const measured = frames - WARM;
const perFrame = {};
let phases = 0;
for (const [name, ms] of sums) {
  perFrame[name] = +(ms / measured).toFixed(2);
  phases += ms;
}
console.log(
  `${count} rows, regional view, ${measured} frames, ${root ? `Core at ${root}` : 'this Core'}${inWorker ? ', sweep in a worker' : ''}; main-thread ms per frame:`,
  JSON.stringify({ ...perFrame, phases: +(phases / measured).toFixed(2) }),
);
