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
 * @param {{under?: string, file?: string, interval?: number}} [options]
 *   `under` names the function whose callees count (`frame`); `file`
 *   counts what any frame of that file allocates instead.
 * @returns {Promise<{found: string[], bytes: number}>}
 */
export async function sampleAllocations(run, options = {}) {
  const under = options.under ?? 'frame';
  const file = options.file ?? null;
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
    const note = (node) => {
      found.push(
        `${node.callFrame.functionName || '(anonymous)'}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
      bytes += node.selfSize;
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
