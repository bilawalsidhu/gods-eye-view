/**
 * The words for the area within a time of a place (Directions' Area within),
 * for its label on the map, its Setup and its run in Context ▸ Runs.
 */
import { msg } from '../i18n/index.js';
import { reachTimeText } from './reachText.js';

/** What the estimate leaves out. */
export const WITHIN_NOTE = msg('Estimate: no live traffic or closures');

/** The times to pick from, as a control's options; the longest is the router's. */
export const WITHIN_TIMES = Object.freeze([
  { value: '5', label: msg('5 min') },
  { value: '10', label: msg('10 min') },
  { value: '15', label: msg('15 min') },
  { value: '30', label: msg('30 min') },
  { value: '45', label: msg('45 min') },
  { value: '60', label: msg('1 h') },
]);
export const WITHIN_DEFAULT = '15';

/** The ways to travel, as a control's options. */
export const TRAVEL_MODES = Object.freeze([
  { value: 'car', label: msg('Drive') },
  { value: 'foot', label: msg('Walk') },
  { value: 'bike', label: msg('Bike') },
]);

/** A place's own name without its region; coordinates stay whole. */
const shortPlace = (label = '') =>
  label.includes('°') ? label : label.split(',')[0].trim();

/** Its name: "Reno · 15 min · Walk". `travel` is already translated. */
export const withinTitle = ({ place, minutes, travel }) =>
  [shortPlace(place), reachTimeText({ minutes: Number(minutes) }), travel]
    .filter(Boolean)
    .join(' · ');
