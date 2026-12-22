/**
 * @module userTiming
 * @description The switch for the User Timing measures the globe takes of its own
 * work: the detection overlay's phases (`detection:*`,
 * data/detectionPhases.js) and the wildlife layer's camera work
 * (`wildlife-sightings:*`, layers/wildlifeSightings/performance.js). They are
 * off by default, costing a boolean check each; an app turns them on for a
 * performance trace with `useUserTimingTimeline(performance, until)` and off again
 * with `useUserTimingTimeline(null)`, which clears what they left in the
 * timeline. A thread's switch is its own: a worker turns on its own.
 */
import { useDetectionPhaseTimeline } from './data/detectionPhases.js';
import { useWildlifeTimeline } from './layers/wildlifeSightings/performance.js';

export { useDetectionPhaseTimeline, useWildlifeTimeline };

/**
 * Take these measures into `next` (a page's or worker's `performance`), or
 * none (null, the default), until `until` on `next.now()`: past it they stop
 * and are cleared by themselves. The same timeline again only moves the end.
 * @param {Performance|null} next
 * @param {number} [until]
 */
export function useUserTimingTimeline(next, until = Infinity) {
  useDetectionPhaseTimeline(next, until);
  useWildlifeTimeline(next, until);
}
