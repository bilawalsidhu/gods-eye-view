/** Camera work runs on moveEnd/data arrival only. Its phases are measured
 * only once switched on (`useWildlifeTimeline(performance)`, for a
 * performance trace), and off again with `useWildlifeTimeline(null)`; off, a
 * phase costs one check and allocates nothing. On, measures remain observable
 * through PerformanceObserver (and a trace) while clearing entries prevents a
 * long session accumulating one timing record for every pan and streamed
 * tile. */
const measureSpans = new Map();

/** The timeline measured into, or null (off, the default). */
let _clock = null;
/** When measuring stops, on `_clock.now()`; Infinity: not by itself. */
let _until = Infinity;
/** Counts switches, so a span whose timeline was switched under it is not
 * measured. */
let _generation = 0;

/**
 * Measure into `next` (a page's `performance`; tests: a stand-in), or nothing
 * (null, the default), until `until` on `next.now()` (then off by itself);
 * returns the one used before. Our marks and measures in the one used before
 * are cleared. The same timeline again only moves its end.
 * @param {Performance|null} next
 * @param {number} [until]
 */
export function useWildlifeTimeline(next, until = Infinity) {
  const before = _clock;
  const valid =
    typeof next?.mark === 'function' && typeof next?.measure === 'function';
  if (valid && next === _clock) {
    _until = until;
    return before;
  }
  if (_clock) {
    for (const span of measureSpans.values()) {
      for (const frame of span.frames) _clock.clearMarks?.(frame.start);
      _clock.clearMeasures?.(span.name);
    }
  }
  _clock = valid ? next : null;
  _until = valid ? until : Infinity;
  _generation++;
  return before;
}

/** Whether measuring is past its end (switched off as it is). */
function pastUntil(clock) {
  if (_until === Infinity || typeof clock.now !== 'function') return false;
  if (clock.now() < _until) return false;
  useWildlifeTimeline(null);
  return true;
}

function measureSpan(stage) {
  let span = measureSpans.get(stage);
  if (!span) {
    span = { name: `wildlife-sightings:${stage}`, depth: 0, frames: [] };
    measureSpans.set(stage, span);
  }
  const depth = span.depth++;
  if (!span.frames[depth]) {
    const start = `${span.name}:start:${depth}`;
    span.frames[depth] = { start, options: { start } };
  }
  return span;
}

/**
 * Measure a render phase without accumulating performance entries: returns
 * `work(arg)`. Off, it is the call alone; callers hand a function made once
 * (and its argument) so nothing is made per call either.
 */
export function wildlifeMeasure(stage, work, arg) {
  const clock = _clock;
  if (clock === null || pastUntil(clock)) return work(arg);
  // Reuse names/options; nesting depth distinguishes simultaneous spans.
  const generation = _generation;
  const span = measureSpan(stage);
  const frame = span.frames[span.depth - 1];
  try {
    clock.mark(frame.start);
    return work(arg);
  } finally {
    span.depth--;
    // Switched during the work: its start mark is gone with that timeline.
    // Past its end as the work ends: switched off (and cleared) here.
    if (generation === _generation && !pastUntil(clock)) {
      try {
        clock.measure(span.name, frame.options);
      } catch {
        // A timeline that refuses a measure only loses that one.
      }
      clock.clearMarks?.(frame.start);
      clock.clearMeasures?.(span.name);
    }
  }
}

// A unit is at most 128 cells/billboards. The one-millisecond target leaves
// room for the last unit, draw-set writes and the overlay host within 4ms.
export const WILDLIFE_WORK_UNIT = 128;
const WILDLIFE_WORK_SLICE_MS = 1;
export const WILDLIFE_SYNC_CELL_LIMIT = 256;

function wildlifeWorkStep(work, stage = 'bucket') {
  // The closure lives in its own function: a function whose closure captures
  // `work` makes that capture's context on every call, measured or not.
  return _clock === null ? work.next() : measuredWorkStep(work, stage);
}

function measuredWorkStep(work, stage) {
  return wildlifeMeasure(stage, nextStep, work);
}

const nextStep = (work) => work.next();

/** Run bounded work synchronously for a small population. */
export function drainWildlifeWork(work) {
  let stage = 'bucket';
  for (;;) {
    const step = wildlifeWorkStep(work, stage);
    if (step.done) return step.value;
    stage = step.value || stage;
  }
}

/** A cancellable idle queue, never a frame listener. Superseding a camera view
 * drops unrun work. No network or requestAnimationFrame enters this queue. */
export function createWildlifeWorkQueue({
  requestIdle = globalThis.requestIdleCallback?.bind(globalThis),
  cancelIdle = globalThis.cancelIdleCallback?.bind(globalThis),
  now = () => performance.now(),
  onSlice = () => {},
} = {}) {
  let active = null;
  function cancel() {
    if (!active) return;
    const old = active;
    active = null;
    if (requestIdle) cancelIdle?.(old.handle);
    else clearTimeout(old.handle);
    old.work.return?.();
  }
  function start(work, complete) {
    cancel();
    const job = { work, handle: null, stage: 'bucket', done: false, units: 0 };
    active = job;
    function schedule() {
      job.handle = requestIdle
        ? requestIdle(run, { timeout: 32 })
        : setTimeout(run, 0);
    }
    function slice() {
      const began = now();
      let units = 0;
      let result;
      do {
        result = wildlifeWorkStep(work, job.stage);
        units++;
        if (result.done) {
          active = null;
          complete(result.value);
          break;
        }
        job.stage = result.value || job.stage;
      } while (units < 8 && now() - began < WILDLIFE_WORK_SLICE_MS);
      job.done = result.done;
      job.units = units;
      return began;
    }
    function run() {
      if (active !== job) return;
      const began = wildlifeMeasure('moveEnd:slice', slice);
      onSlice({
        startTimeMs: began,
        durationMs: now() - began,
        units: job.units,
      });
      if (!job.done && active === job) schedule();
    }
    schedule();
  }
  return {
    start,
    cancel,
    get pending() {
      return active !== null;
    },
  };
}
