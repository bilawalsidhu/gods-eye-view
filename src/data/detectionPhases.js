/**
 * @module data/detectionPhases
 * @description The detection overlay's phases as `performance.measure`
 * entries, so a performance trace shows each: `detection:collect` (asking
 * the layers for their candidates), `detection:sweep` (reading, testing and
 * projecting every row), `detection:solve` (choosing boxes and the label
 * cohort), `detection:labels` (placing the cohort's labels) and
 * `detection:paint` (painting what was chosen).
 *
 * Off unless asked for (`setDetectionPhaseMeasures(true)`, or a page opened
 * with `?detectPhases=1`): each measure is an entry made, and a trace is
 * where they are read. Each is cleared once made, so none piles up in the
 * page's timeline; an observer (`PerformanceObserver`) still sees them.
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

let _on = false;
const _starts = new Float64Array(PHASE_NAMES.length);
// The measure's options, kept and written: one object for every measure.
const _options = { start: 0, end: 0 };

/**
 * Whether a page's query asks for the phases (`detectPhases=1`).
 * @param {string} search A `location.search` string.
 * @returns {boolean}
 */
export function detectionPhasesRequested(search) {
  try {
    return (
      new URLSearchParams(String(search ?? '')).get('detectPhases') === '1'
    );
  } catch {
    return false;
  }
}

/** Measure the phases from now on, or stop. */
export function setDetectionPhaseMeasures(on) {
  _on =
    on === true &&
    typeof globalThis.performance?.measure === 'function' &&
    typeof globalThis.performance?.now === 'function';
}

/** Whether the phases are measured. */
export function detectionPhaseMeasures() {
  return _on;
}

/** A phase starts. */
export function phaseBegin(phase) {
  if (_on) _starts[phase] = performance.now();
}

/** A phase ends: measured from its start. */
export function phaseEnd(phase) {
  if (!_on) return;
  _options.start = _starts[phase];
  _options.end = performance.now();
  const name = PHASE_NAMES[phase];
  performance.measure(name, _options);
  performance.clearMeasures(name);
}
