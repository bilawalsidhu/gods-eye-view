/** Status, card and record text of one restricted area. Pure, no renderer types. */

import { formatDate, msg, t, tn } from '../../i18n/index.js';
import { airspaceAltitudeLine } from '../droneAirspace/cards.js';
import { TFR_TYPES, tfrPeriodsLeft, tfrStatus } from './records.js';

export const US_TFR_OVERLAY_SOURCE_ID = 'us-tfr';

/** How each status reads and is coloured, in legend order. */
export const TFR_STATUSES = Object.freeze({
  active: { label: msg('Active now'), color: '#ff3fd0' },
  upcoming: { label: msg('Upcoming'), color: '#a78bfa' },
  setHours: {
    label: msg('Active at set hours, see the notice'),
    color: '#ffa3e6',
  },
  unknown: { label: msg('Times unknown'), color: '#b8c4cc' },
});

/** Other periods a record lists before it points to the notice. */
const MAX_OTHER_PERIODS = 5;

const UTC_TIME = Object.freeze({
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const stamp = (ms) => (ms === null ? t('Not given') : formatDate(ms, UTC_TIME));
const utc = (ms) =>
  ms === null ? stamp(ms) : t('{time} UTC', { time: stamp(ms) });
/** A period in one line, or null for a standing one with no times at all. */
const span = ({ startMs, endMs }) =>
  startMs === null && endMs === null
    ? null
    : t('{from} – {to} UTC', { from: stamp(startMs), to: stamp(endMs) });
const CLOCK = Object.freeze({
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const WEEKDAY = Object.freeze({ weekday: 'short', timeZone: 'UTC' });
/** Midnight UTC of a Sunday, to name weekdays and hours from. */
const SUNDAY = Date.UTC(2026, 0, 4);
const DAY_MS = 86_400_000;

/** A part-time period's days, then its hours; none for a full-time one. */
function hoursLines({ partTime, hours }) {
  if (!partTime) return [];
  if (!hours) return [t(TFR_STATUSES.setHours.label)];
  return [
    hours.days.length === 7
      ? t('Every day')
      : hours.days
          .map((day) => formatDate(SUNDAY + day * DAY_MS, WEEKDAY))
          .join(', '),
    t('{from} – {to} UTC', {
      from: formatDate(SUNDAY + hours.fromMs, CLOCK),
      to: formatDate(SUNDAY + hours.toMs, CLOCK),
    }),
  ];
}
const morePeriods = (count) =>
  tn(
    count,
    '{count} more period in the notice',
    '{count} more periods in the notice',
  );

/**
 * One area as a plain record for the Context card and tools: its period in
 * force or next, then its other periods as `details` lines.
 */
export function usTfrRecord(row, nowMs) {
  const [current, ...others] = tfrPeriodsLeft(row, nowMs);
  const status = t(TFR_STATUSES[tfrStatus(row, nowMs)].label);
  const alsoInForce = others.filter((period) => period.inForce);
  const listed = others.slice(
    0,
    Math.max(MAX_OTHER_PERIODS, alsoInForce.length),
  );
  const details = listed.map((period) => ({
    label: period.inForce ? msg('Also in force') : msg('Also'),
    value: [span(period), ...hoursLines(period), airspaceAltitudeLine(period)]
      .filter(Boolean)
      .join(' · '),
  }));
  const more = others.length - listed.length;
  if (more > 0) details.push({ label: msg('Also'), value: morePeriods(more) });
  const heights = new Set(
    [current, ...alsoInForce]
      .filter(Boolean)
      .map((period) => airspaceAltitudeLine(period) ?? t('Not given')),
  );
  const activeHours = current && hoursLines(current).join(' · ');
  return {
    id: row.stableId,
    name: row.place ?? row.noticeId,
    type: t(TFR_TYPES[row.typeCode]),
    status,
    ...(current && {
      ...(heights.size > 1
        ? { heightsInForce: [...heights].join(' · ') }
        : {
            lowerAltitude: current.lowerAltitude ?? t('Not given'),
            upperAltitude: current.upperAltitude ?? t('Not given'),
          }),
      ...(activeHours && activeHours !== status && { activeHours }),
      startsAt: utc(current.startMs),
      endsAt: utc(current.endMs),
    }),
    noticeNumber: row.noticeId,
    details,
  };
}

/**
 * Build the map label for one selected area, without its `position`. The
 * label cuts a line at about 36 characters, so each fact has its own.
 */
export function buildUsTfrCard(row, nowMs) {
  const left = tfrPeriodsLeft(row, nowMs);
  const inForce = left.filter((period) => period.inForce);
  const shown = inForce.length ? inForce : left.slice(0, 1);
  const status = TFR_STATUSES[tfrStatus(row, nowMs)];
  const periodLines = shown.flatMap((period) => [
    airspaceAltitudeLine(period),
    ...(span(period)
      ? [
          `${t('Starts')} ${utc(period.startMs)}`, // i18n-ignore: a label and its value
          `${t('Ends')} ${utc(period.endMs)}`, // i18n-ignore: a label and its value
        ]
      : []),
    ...hoursLines(period).filter((line) => line !== t(status.label)),
  ]);
  const more = left.length - shown.length;
  return {
    id: `us-tfr-card:${row.stableId}`,
    selected: true,
    interactive: false,
    title: `TFR ${row.noticeId} · ${row.place ?? 'US'}`, // i18n-ignore: notice number and place
    details: [
      t(TFR_TYPES[row.typeCode]),
      t(status.label),
      ...periodLines,
      more > 0 && morePeriods(more),
      t('Not for flight planning'),
    ].filter(Boolean),
    accent: status.color,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
