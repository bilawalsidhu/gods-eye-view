/** Class, card and record text of one drone zone. Pure, no renderer types. */

import { formatDate, formatNumber, msg, t, tn } from '../../i18n/index.js';
import { airspaceAltitudeLine } from '../droneAirspace/cards.js';
import { ZONE_REASONS, zoneStatus } from './records.js';

export const DRONE_ZONES_OVERLAY_SOURCE_ID = 'drone-zones';

/** How each class reads and is coloured, in legend order. */
export const ZONE_CLASSES = Object.freeze({
  prohibited: { label: msg('No drones'), color: '#ff2d55' },
  permission: { label: msg('Permission needed'), color: '#ffd60a' },
  conditions: { label: msg('Conditions apply'), color: '#4cc9f0' },
  unknown: { label: msg('See the official map'), color: '#b8c4cc' },
});

const STATUSES = Object.freeze({
  active: msg('In force'),
  upcoming: msg('Not active now'),
  ended: msg('Not active now'),
});

/** Other periods a record lists before it points to the official map. */
const MAX_PERIODS = 5;

const UTC_TIME = Object.freeze({
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const utc = (ms) =>
  ms === null
    ? t('Not given')
    : t('{time} UTC', { time: formatDate(ms, UTC_TIME) });

/** The class of a zone; `unknown` for one its source does not tell. */
export const zoneClassOf = (row) =>
  Object.hasOwn(ZONE_CLASSES, row.zoneClass ?? '') ? row.zoneClass : 'unknown';

/** The drones or heights a rule leaves out, as one short line; else null. */
function limitLine({ overGrams, aboveMetres }) {
  if (!overGrams)
    return aboveMetres ? t('Above {metres} m', { metres: aboveMetres }) : null;
  return aboveMetres
    ? t('Drones over {grams} g, above {metres} m', {
        grams: overGrams,
        metres: aboveMetres,
      })
    : t('Drones over {grams} g', { grams: overGrams });
}

/** Periods not over, first the one in force or next; the last one if all are. */
function periodsLeft({ periods = [] }, nowMs) {
  const byStart = [...periods].sort(
    (a, b) => (a[0] ?? -Infinity) - (b[0] ?? -Infinity),
  );
  const left = byStart.filter(([, end]) => end === null || end > nowMs);
  return left.length ? left : byStart.slice(-1);
}

/**
 * One zone as a plain record for the Context card and tools. `others` is how
 * many more zones are where it was clicked.
 */
export function droneZoneRecord(row, nowMs, others = 0) {
  const [current, ...later] = periodsLeft(row, nowMs);
  const limit = limitLine(row);
  const details = later.slice(0, MAX_PERIODS).map(([start, end]) => ({
    label: msg('Also'),
    value: `${utc(start)} – ${utc(end)}`, // i18n-ignore: two times
  }));
  if (row.timesUnclear || later.length > MAX_PERIODS)
    details.push({ label: msg('Times'), value: t('See the official map') });
  if (limit) details.unshift({ label: msg('Applies to'), value: limit });
  if (others)
    details.unshift({
      label: msg('Other zones here'),
      value: formatNumber(others),
    });
  return {
    id: row.stableId,
    name: row.name ?? t('Unnamed zone'),
    type: t(ZONE_CLASSES[zoneClassOf(row)].label),
    status: t(STATUSES[zoneStatus(row, nowMs)]),
    lowerAltitude: row.lowerAltitude ?? t('Not given'),
    upperAltitude: row.upperAltitude ?? t('Not given'),
    ...(current && { startsAt: utc(current[0]), endsAt: utc(current[1]) }),
    ...(row.hours && { activeHours: row.hours }),
    ...(row.reason && { reason: t(ZONE_REASONS[row.reason]) }),
    ...(row.authority && { authority: row.authority }),
    // The country's own words.
    ...(row.rule && { description: row.rule }),
    details,
  };
}

/**
 * Build the map label for one selected zone, without its `position`. The label
 * cuts a line at about 36 characters, so the country's own text is only on the
 * Context card.
 */
export function buildDroneZoneCard(row, nowMs, others = 0) {
  const { label, color } = ZONE_CLASSES[zoneClassOf(row)];
  const status = zoneStatus(row, nowMs);
  const [period] = periodsLeft(row, nowMs);
  return {
    id: `drone-zones-card:${row.stableId}`,
    selected: true,
    interactive: false,
    title: row.name ?? t('Unnamed zone'),
    details: [
      t(label),
      limitLine(row),
      status === 'active' && !period ? null : t(STATUSES[status]),
      airspaceAltitudeLine(row),
      ...(period
        ? [
            `${t('Starts')} ${utc(period[0])}`, // i18n-ignore: a label and its value
            `${t('Ends')} ${utc(period[1])}`, // i18n-ignore: a label and its value
          ]
        : []),
      row.hours,
      others > 0 &&
        tn(others, '{count} other zone here', '{count} other zones here'),
      t('Not for flight planning'),
    ].filter(Boolean),
    accent: color,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
