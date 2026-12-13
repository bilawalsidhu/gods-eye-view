/**
 * The Directions card at the top of Context ▸ Inspect: what it shows for the
 * Directions layer's snapshot (`getSnapshot()`), worked out here so the card
 * itself only draws. The TOOLS row is a plain switch; the travel mode, A and
 * B, the route and its turns are all here.
 */
import { msg, t } from '../i18n/index.js';
import {
  DIRECTIONS_MODES,
  directionsRowControls,
  directionsStats,
  directionsStepList,
} from '../layers/directions/index.js';
import { formatCoordinateLabel } from '../search/coordinateParser.js';
import { translateFeedError } from './statusText.js';

/** The travel modes' glyphs, in DIRECTIONS_MODES order. */
const MODE_ICONS = Object.freeze({
  car: 'directions_car',
  foot: 'directions_walk',
  bike: 'pedal_bike',
});

const ENDS = Object.freeze([
  {
    id: 'a',
    letter: 'A',
    name: msg('Start'),
    set: msg('SET A'),
    armedTitle: msg(
      'Click a spot on the globe to place A (click again to cancel)',
    ),
    setTitle: msg('Then click the globe to place the start'),
    hint: msg('Click the globe to place the start · OSM routing'),
  },
  {
    id: 'b',
    letter: 'B',
    name: msg('Destination'),
    set: msg('SET B'),
    armedTitle: msg(
      'Click a spot on the globe to place B (click again to cancel)',
    ),
    setTitle: msg('Then click the globe to place the destination'),
    hint: msg('Click the globe to place the destination · OSM routing'),
  },
]);

/** One endpoint's row: its name (coordinates once placed) and its button. */
function endRow(end, state) {
  const point = state[end.id];
  const armed = state.armed === end.id;
  let label = t(end.set);
  if (armed) label = t('CLICK THE GLOBE');
  else if (point) label = t('MOVE');
  return {
    id: end.id,
    letter: end.letter,
    placed: Boolean(point),
    name: point ? formatCoordinateLabel(point.lat, point.lon) : t(end.name),
    action: {
      label,
      pressed: armed,
      title: t(armed ? end.armedTitle : end.setTitle),
      params: { arm: armed ? null : end.id },
    },
  };
}

/** A row chip as a card button. */
function button(chip) {
  return {
    label: chip.label,
    title: chip.title,
    disabled: Boolean(chip.disabled),
    busy: Boolean(chip.busy),
    params: chip.params,
  };
}

/**
 * What the card shows, or null while Directions is off. Pure.
 * @param {?object} state The layer's snapshot.
 * @returns {?object}
 */
export function directionsCardView(state) {
  if (!state?.enabled) return null;
  const chips = new Map(
    directionsRowControls(state).chips.map((chip) => [chip.id, chip]),
  );
  const modes = Object.entries(DIRECTIONS_MODES).map(([id, spec]) => ({
    id,
    icon: MODE_ICONS[id],
    label: t(spec.word),
    pressed: state.mode === id,
    title: chips.get(`mode-${id}`).title,
    params: { mode: id },
  }));
  const routing = state.status === 'routing';
  const failed = state.status === 'error';
  let status = null;
  if (routing) status = t('Routing…');
  else if (failed) {
    const error = directionsStats(state).error;
    status = translateFeedError(error) || t(error);
  }
  const armedEnd = ENDS.find((end) => end.id === state.armed);
  const quiet = !state.route && !routing && !failed;
  return {
    modes,
    swap: button(chips.get('swap')),
    ends: ENDS.map((end) => endRow(end, state)),
    // Armed: where the click goes. Otherwise the row's own guidance
    // ("SET B, then click the globe").
    hint: quiet
      ? armedEnd
        ? t(armedEnd.hint)
        : directionsStats(state).coverage
      : null,
    status,
    error: failed,
    summary: state.route && !routing ? directionsStats(state).coverage : null,
    steps: directionsStepList({
      route: state.route,
      selectedStep: state.selectedStep ?? null,
      flightStep: state.flightStep ?? null,
    }),
    fly: button(chips.get('fly')),
    clear: button(chips.get('clear')),
  };
}
