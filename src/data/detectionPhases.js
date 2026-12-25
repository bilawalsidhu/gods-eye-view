/**
 * @module data/detectionPhases
 * @description The detection overlay's phases as `performance.measure`
 * entries, so a performance trace shows each by name: `detection:collect`
 * (asking the layers for their candidates), `detection:sweep` (reading,
 * testing and projecting every row), `detection:solve` (choosing boxes and
 * the label cohort), `detection:labels` (placing the cohort's labels) and
 * `detection:paint` (painting what was chosen).
 *
 * Off until asked for: `useDetectionPhaseTimeline(performance, until)` turns
 * them on (for a performance trace, until `until` if given) and
 * `useDetectionPhaseTimeline(null)` off again.
 * Off, a phase costs one boolean check. On, it costs two `performance.now()`
 * and one `performance.measure`, and allocates nothing of ours (the names,
 * each phase's measure options and where it started are made once, here);
 * the timeline makes an entry for each measure, so phases are taken a few
 * times a paint, one each at most, never per row or per contact. Our
 * measures are cleared by name every `PHASE_CLEAR_MS`, and as the timeline
 * is switched off or replaced, so the timeline buffer stays small; a trace
 * records each measure as it is taken, cleared or not. A timeline without
 * `measure` (a test's) measures nothing.
 */

/** @constant {number} Asking the layers for their candidates. */
export const PHASE_COLLECT = 0;
/** @constant {number} Reading, testing and projecting every row. */
export const PHASE_SWEEP = 1;
/** @constant {number} Choosing boxes and the label cohort. */
export const PHASE_SOLVE = 2;
/** @constant {number} Placing the cohort's labels. */
export const PHASE_LABELS = 3;
/** @constant {number} Painting what was chosen. */
export const PHASE_PAINT = 4;

/** The measures' names, by phase. */
export const PHASE_NAMES = Object.freeze([
  'detection:collect',
  'detection:sweep',
  'detection:solve',
  'detection:labels',
  'detection:paint',
]);

/** How long our measures stay in the timeline buffer before they are cleared. */
export const PHASE_CLEAR_MS = 10_000;

/** Each phase's measure options, reused: numbers from the start. */
class MeasureOptions {
  constructor() {
    this.start = 0.5;
    this.end = 0.5;
  }
}

const _options = PHASE_NAMES.map(() => new MeasureOptions());
const _starts = new Float64Array(PHASE_NAMES.length);
const _used = new Uint8Array(PHASE_NAMES.length);
/** Which phases began on this timeline and have not ended. */
const _begun = new Uint8Array(PHASE_NAMES.length);
/** When our measures were last cleared, unboxed. */
const _clearedAt = new Float64Array(1);
let _timeline = null;
let _on = false;
/** When measuring stops, on `_timeline.now()`, unboxed; Infinity: never. */
const _until = new Float64Array([Infinity]);

/**
 * Measure into `next` (a page's or worker's `performance`; tests: a
 * stand-in), or nothing (null, the default), until `until` on `next.now()`:
 * the first phase to end past it switches measuring off. Returns the one used
 * before. Our measures in the one used before are cleared; the same timeline
 * again only moves its end.
 * @param {Performance|null} next
 * @param {number} [until]
 */
export function useDetectionPhaseTimeline(next, until = Infinity) {
  const before = _timeline;
  if (_on && next === _timeline) {
    _until[0] = until;
    return before;
  }
  if (_on) clearPhases();
  _timeline = next;
  _on =
    typeof next?.measure === 'function' &&
    typeof next?.now === 'function' &&
    typeof next?.clearMeasures === 'function';
  _clearedAt[0] = _on ? next.now() : 0;
  _until[0] = _on ? until : Infinity;
  _used.fill(0);
  _begun.fill(0);
  return before;
}

/** A phase starts. */
export function phaseBegin(phase) {
  if (!_on) return;
  _starts[phase] = _timeline.now();
  _begun[phase] = 1;
}

/** A phase ends: measured from its start. */
export function phaseEnd(phase) {
  if (!_on) return;
  const options = _options[phase];
  options.end = _timeline.now();
  if (options.end >= _until[0]) {
    // Past its end: off, as if switched off then, matched or not.
    useDetectionPhaseTimeline(null);
    return;
  }
  // A phase begun before the timeline was switched on is not measured.
  if (_begun[phase] === 0) return;
  _begun[phase] = 0;
  options.start = _starts[phase];
  if (options.end - _clearedAt[0] >= PHASE_CLEAR_MS) clearPhases();
  _used[phase] = 1;
  try {
    _timeline.measure(PHASE_NAMES[phase], options);
  } catch {
    // A timeline that refuses a measure (a start before its origin) only
    // loses that one.
  }
}

/** Clear the measures of every phase taken since the last clear. */
function clearPhases() {
  _clearedAt[0] = _timeline.now();
  for (let i = 0; i < PHASE_NAMES.length; i++) {
    if (_used[i] === 0) continue;
    _used[i] = 0;
    _timeline.clearMeasures(PHASE_NAMES[i]);
  }
}
