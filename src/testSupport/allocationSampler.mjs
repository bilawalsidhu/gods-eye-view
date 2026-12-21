/**
 * What a run allocates, as V8's sampling heap profiler sees it, objects
 * collected since included: for allocation tests, which run in a
 * predictable V8 of their own (`predictableV8.mjs`).
 */
import { Session } from 'node:inspector/promises';

/**
 * The bytes sampled while `run` runs, under each function named `frame`
 * (by default), else in a file whose path ends with `file`: one
 * `name:line size` entry for each allocating frame, and their sum.
 * @param {() => unknown} run Run once, awaited when it returns a promise.
 * @param {{under?: string, file?: string, interval?: number,
 *   leaveOutSize?: number}} [options]
 *   `under` names the function whose callees count (`frame`); `file`
 *   counts what any frame of that file allocates instead. With
 *   `leaveOutSize` the sum is of the samples themselves, each sample of
 *   that size left out (`heapNumberSampleSize`: numbers boxed, which only
 *   objects as small as a number share with them).
 * @returns {Promise<{found: string[], bytes: number}>}
 */
export async function sampleAllocations(run, options = {}) {
  const under = options.under ?? 'frame';
  const file = options.file ?? null;
  const leaveOutSize = options.leaveOutSize ?? null;
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: options.interval ?? 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    await run();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    const found = [];
    let bytes = 0;
    // Without `leaveOutSize`, each node's own (scaled) size; with it, the
    // sizes of the node's samples not of that size.
    const kept = new Map();
    if (leaveOutSize !== null)
      for (const sample of profile.samples)
        if (sample.size !== leaveOutSize)
          kept.set(sample.nodeId, (kept.get(sample.nodeId) ?? 0) + sample.size);
    const note = (node) => {
      const size = leaveOutSize === null ? node.selfSize : kept.get(node.id);
      if (!size) return;
      found.push(
        `${node.callFrame.functionName || '(anonymous)'}:${node.callFrame.lineNumber + 1} ${size} B`,
      );
      bytes += size;
    };
    const all = (node) => {
      if (node.selfSize > 0) note(node);
      for (const child of node.children ?? []) all(child);
    };
    const visit = (node) => {
      if (file !== null) {
        if (
          node.selfSize > 0 &&
          node.callFrame.url.split('?')[0].endsWith(file)
        )
          note(node);
        for (const child of node.children ?? []) visit(child);
      } else if (node.callFrame.functionName === under) all(node);
      else for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    return { found, bytes };
  } finally {
    session.disconnect();
  }
}

/** Where the calibration boxes its numbers: an array of any values. */
const boxes = [0.5, ''];
const halves = Float64Array.from({ length: 1024 }, (_, i) => i + 0.25);

/** Box 1,024 numbers, and nothing else. */
function boxNumbers() {
  for (let i = 0; i < halves.length; i++) boxes[0] = halves[i] * 1.5;
}

/**
 * The size V8's sampling heap profiler gives each sample of a boxed number
 * (a new heap number) in this process: for `leaveOutSize`. Measured, so
 * the flags the process runs with decide it, not a guess.
 * @returns {Promise<number>}
 */
export async function heapNumberSampleSize() {
  for (let i = 0; i < 300; i++) boxNumbers();
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    boxNumbers();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    const ids = new Set();
    const visit = (node) => {
      if (node.callFrame.functionName === 'boxNumbers') ids.add(node.id);
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    const sizes = new Set();
    for (const sample of profile.samples)
      if (ids.has(sample.nodeId)) sizes.add(sample.size);
    if (sizes.size !== 1)
      throw new Error(`boxed numbers sampled as ${[...sizes].join(', ')} B`);
    return [...sizes][0];
  } finally {
    session.disconnect();
  }
}
