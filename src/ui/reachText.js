/**
 * The words for a flight-time area (src/data/reachArea.js), for its label on
 * the map, its page in Context ▸ Areas and the answer card.
 */
import { formatNumber, msg, t } from '../i18n/index.js';
import { distanceParts } from '../data/distanceFormat.js';
import {
  REACH_DEFAULT,
  REACH_SPEEDS_KMH,
  reachRadiusKm,
} from '../data/reachArea.js';
import { durationText } from './contextTime.js';
import { formatQuantity } from './unitLabels.js';

const AIRCRAFT = Object.freeze({
  jetliner: msg('Jetliner'),
  helicopter: msg('Helicopter'),
  light_aircraft: msg('Light aircraft'),
});

/** What the estimate leaves out. */
export const REACH_NOTE = msg(
  'Estimate: no wind, climb, fuel or closed airspace',
);

/** The aircraft a reach can be switched between, in order. */
export const REACH_AIRCRAFT = Object.freeze(Object.keys(AIRCRAFT));

export const reachAircraftText = (by) => t(AIRCRAFT[by]);

/** "1 h", "1 h 30 min" or "45 min", with "there and back" when it is both ways. */
export function reachTimeText({ minutes, roundTrip }) {
  const total = Math.round(minutes);
  const time =
    total >= 60 && total % 60 === 0
      ? t('{n} h', { n: formatNumber(total / 60) })
      : durationText(minutes);
  return roundTrip ? t('{time} there and back', { time }) : time;
}

/** Its name: "Arusha · 1 h · Jetliner". */
export const reachTitle = (reach) =>
  [reach.place, reachTimeText(reach), reachAircraftText(reach.by)]
    .filter(Boolean)
    .join(' · ');

/**
 * The place a flight-time area's name starts with, or '' when the name no longer
 * starts with its place and time. A name keeps the language it was made in and
 * may be cut short, so it is told by the first number of its time, the same in
 * every language. Words of the person's own may follow: isolate the place with
 * this, never show it instead of the name.
 */
export function reachPlace(name, { place, title }) {
  const number = (text) =>
    /^ · [\u2068\p{Script=Han} ]*(\d+)/u.exec(text.slice(place.length))?.[1];
  return name?.startsWith(place) && number(name) === number(title) ? place : '';
}

function reachRadiusText(reach) {
  const { value, unit, digits } = distanceParts(reachRadiusKm(reach) * 1000);
  return formatQuantity(value, unit, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** A reach as an area's page shows it. */
export const reachView = (reach) => ({
  place: reach.place,
  title: reachTitle(reach),
  by: reach.by,
  assumed: reach.assumed,
  // One picked on the switch is no longer a guess, and can still be switched.
  guessed: reach.assumed && reach.by === REACH_DEFAULT,
  time: reachTimeText(reach),
  aircraft: reachAircraftText(reach.by),
  speed: formatQuantity(REACH_SPEEDS_KMH[reach.by], 'km/h'),
  radius: reachRadiusText(reach),
});
