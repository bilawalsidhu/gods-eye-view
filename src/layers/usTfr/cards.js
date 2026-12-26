/** Status, card and record text of one restricted area. Pure, no renderer types. */

import { formatDate, msg, t, tn } from '../../i18n/index.js';
import { airspaceAltitudeLine } from '../droneAirspace/cards.js';
import { TFR_TYPES, tfrPeriodsLeft, tfrStatus } from './records.js';

export const US_TFR_OVERLAY_SOURCE_ID = 'us-tfr';

/** How each status reads and is coloured, in legend order. */
export const TFR_STATUSES = Object.freeze({
  active: { label: msg('Active now'), color: '#ff3fd0' },
  upcoming: { label: msg('Upcoming'), color: '#a78bfa' },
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
const partTimeText = () => t('Part of this time only, see the notice');

/**
 * One area as a plain record for the Context card and tools: its period in
 * force or next, then its other periods as `details` lines.
 */
export function usTfrRecord(row, nowMs) {
  const [current, ...others] = tfrPeriodsLeft(row, nowMs);
  const details = others.slice(0, MAX_OTHER_PERIODS).map((period) => ({
    label: msg('Also'),
    value: [
      span(period),
      airspaceAltitudeLine(period),
      period.partTime && partTimeText(),
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  const more = others.length - MAX_OTHER_PERIODS;
  if (more > 0)
    details.push({
      label: msg('Also'),
      value: tn(
        more,
        '{count} more period in the notice',
        '{count} more periods in the notice',
      ),
    });
  return {
    id: row.stableId,
    name: row.place ?? row.noticeId,
    type: t(TFR_TYPES[row.typeCode]),
    status: t(TFR_STATUSES[tfrStatus(row, nowMs)].label),
    ...(current && {
      lowerAltitude: current.lowerAltitude ?? t('Not given'),
      upperAltitude: current.upperAltitude ?? t('Not given'),
      startsAt: utc(current.startMs),
      endsAt: utc(current.endMs),
      ...(current.partTime && { activeHours: partTimeText() }),
    }),
    noticeNumber: row.noticeId,
    details,
  };
}

/** Build the map label for one selected area, without its `position`. */
export function buildUsTfrCard(row, nowMs) {
  const [current, ...others] = tfrPeriodsLeft(row, nowMs);
  const status = TFR_STATUSES[tfrStatus(row, nowMs)];
  return {
    id: `us-tfr-card:${row.stableId}`,
    selected: true,
    interactive: false,
    title: `TFR ${row.noticeId} · ${row.place ?? 'US'}`, // i18n-ignore: notice number and place
    details: [
      `${t(TFR_TYPES[row.typeCode])} · ${t(status.label)}`,
      current && airspaceAltitudeLine(current),
      current && span(current),
      current?.partTime && partTimeText(),
      others.length > 0 &&
        tn(
          others.length,
          '{count} more period in the notice',
          '{count} more periods in the notice',
        ),
      t('Informational only · not for flight planning'),
    ].filter(Boolean),
    accent: status.color,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
