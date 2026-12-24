/**
 * What a Directions run shows in Context ▸ Runs (DirectionsRunPanel.vue),
 * worked out here from the Directions layer's snapshot (`getSnapshot()`) so
 * the panel itself only draws: the routing status or its failure, the
 * route's summary, its numbered turns and FLY. From, To and Travel are the
 * run's Setup (src/app/directionsWorkflow.js).
 */
import {
  directionsRowControls,
  directionsStats,
  directionsStepList,
} from '../layers/directions/index.js';
import { t } from '../i18n/index.js';
import { translateFeedError } from './statusText.js';

/**
 * What the run panel shows, or null while Directions is off. Pure.
 * @param {?object} state The layer's snapshot.
 * @returns {?{status: ?string, error: boolean, summary: ?string,
 *   steps: ?object, fly: object}}
 */
export function directionsRunView(state) {
  if (!state?.enabled) return null;
  const fly = directionsRowControls(state).chips.find(
    (chip) => chip.id === 'fly',
  );
  const routing = state.status === 'routing';
  const failed = state.status === 'error';
  let status = null;
  if (routing) status = t('Routing…');
  else if (failed) {
    const error = directionsStats(state).error;
    status = translateFeedError(error) || t(error);
  }
  return {
    status,
    error: failed,
    summary: state.route && !routing ? directionsStats(state).coverage : null,
    steps: directionsStepList({
      route: state.route,
      selectedStep: state.selectedStep ?? null,
      flightStep: state.flightStep ?? null,
    }),
    fly: {
      label: fly.label,
      title: fly.title,
      disabled: Boolean(fly.disabled),
      busy: Boolean(fly.busy),
      params: fly.params,
    },
  };
}
