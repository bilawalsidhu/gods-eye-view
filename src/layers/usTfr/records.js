import { msg } from '../../i18n/marker.js';
import {
  droneAirspaceAltitude,
  normalizePolygons,
} from '../droneAirspace/records.js';

/** FAA temporary flight restriction categories, as published, in words. */
export const TFR_TYPES = Object.freeze({
  SECURITY: msg('Security'),
  VIP: msg('VIP protection'),
  HAZARDS: msg('Hazard'),
  'SPACE OPERATIONS': msg('Space operations'),
  'AIR SHOWS/SPORTS': msg('Air show or sports event'),
  'UAS PUBLIC GATHERING': msg('Public gathering (drones only)'),
  SPECIAL: msg('Special'),
  OTHER: msg('Other restriction'),
});

/** Longest a snapshot stays in use while the FAA cannot be read. */
export const TFR_STALE_MAX_MS = 24 * 60 * 60 * 1000;

// A detail area and its published polygon share one outline; summed
// bounding-box error (degrees) allowed for rounding.
const OUTLINE_TOLERANCE_DEG = 0.001;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const NOTICE_ID = /^\d\/\d{4}$/;
/** What each FAA altitude code is measured from, as `droneAirspaceAltitude` names it. */
const ALTITUDE_CODES = Object.freeze({ HEI: 'SFC', ALT: 'MSL', STD: 'STD' });

const text = (value) => (typeof value === 'string' ? value.trim() : '') || null;
const tag = (xml, name) =>
  text(new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]);

/**
 * A detail time in epoch ms, null when not given. The times are UTC whatever
 * display zone the notice names. Throws on a time it cannot read.
 */
function noticeTime(xml, name) {
  const value = tag(xml, name);
  if (value === null) return null;
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)
    ? Date.parse(`${value}Z`)
    : NaN;
  if (!Number.isFinite(ms)) throw new Error('unreadable_time');
  return ms;
}

function altitudes(group) {
  const [lower, upper] = ['Lower', 'Upper'].map((end) => {
    const code = ALTITUDE_CODES[tag(group, `codeDistVer${end}`)];
    return code
      ? droneAirspaceAltitude(
          tag(group, `valDistVer${end}`),
          tag(group, `uomDistVer${end}`),
          code,
        )
      : null;
  });
  // Surface to surface is the FAA's placeholder for heights given in prose.
  return lower === 'SFC' && upper === 'SFC'
    ? { lowerAltitude: null, upperAltitude: null }
    : { lowerAltitude: lower, upperAltitude: upper };
}

function degrees(value, positive, negative) {
  const match = /^(\d{1,3}(?:\.\d+)?)([NSEW])$/.exec(value ?? '');
  if (!match || (match[2] !== positive && match[2] !== negative)) return null;
  return Number(match[1]) * (match[2] === negative ? -1 : 1);
}

function boundsOf(points) {
  if (!points.length) return null;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of points) {
    bounds[0] = Math.min(bounds[0], lon);
    bounds[1] = Math.min(bounds[1], lat);
    bounds[2] = Math.max(bounds[2], lon);
    bounds[3] = Math.max(bounds[3], lat);
  }
  return bounds;
}

/** The outline of an area: its merged ring, not its construction vertices. */
function areaBounds(group) {
  const merged =
    group.split('<abdMergedArea>')[1]?.split('</abdMergedArea>')[0] ?? '';
  const points = [];
  for (const vertex of merged.split('<Avx>').slice(1)) {
    const lat = degrees(tag(vertex, 'geoLat'), 'N', 'S');
    const lon = degrees(tag(vertex, 'geoLong'), 'E', 'W');
    if (lat !== null && lon !== null) points.push([lon, lat]);
  }
  return boundsOf(points);
}

/**
 * The UTC weekdays and hours a scheduled area is in force inside its window,
 * as offsets from midnight. Null when they cannot be read with certainty.
 */
function scheduledHours(dayCodes, schedule) {
  const days =
    dayCodes.join() === 'Daily'
      ? WEEKDAYS.map((_, day) => day)
      : dayCodes.map((name) => WEEKDAYS.indexOf(name));
  const [from, to] = ['startTime', 'endTime'].map((name) =>
    noticeTime(schedule, name),
  );
  if (!days.length || days.includes(-1) || from === null || to === null)
    return null;
  if (tag(schedule, 'isTimeSeparate') !== 'TRUE') return null;
  const fromMs = from % DAY_MS;
  let toMs = to % DAY_MS;
  // Hours past midnight are certain only when every day has them.
  if (toMs < fromMs && days.length === 7) toMs += DAY_MS;
  return toMs > fromMs ? { days, fromMs, toMs } : null;
}

/** An area's own time windows; the notice's when the area gives none. */
function areaWindows(head, group) {
  const [area, ...schedules] = group.split('<ScheduleGroup>');
  const dayCodes = [...area.matchAll(/<dayCode>([^<]*)</g)].map(([, name]) =>
    name.trim(),
  );
  const scheduled = tag(area, 'isScheduledTfrArea') === 'TRUE';
  return (schedules.length ? schedules : [head]).map((part) => {
    const schedule = part.split('</ScheduleGroup>')[0];
    // In force for only some hours of the window.
    const partTime =
      scheduled ||
      dayCodes.length > 0 ||
      tag(schedule, 'isTimeSeparate') === 'TRUE';
    return {
      startMs: noticeTime(schedule, 'dateEffective'),
      endMs: noticeTime(schedule, 'dateExpire'),
      partTime,
      hours: partTime ? scheduledHours(dayCodes, schedule) : null,
    };
  });
}

/**
 * Read each area's heights, time windows and outline from one FAA TFR detail
 * document (XNOTAM XML). Only the few scalar fields the layer needs are read,
 * by tag name. Null when the document names no area or a time is unreadable.
 * @param {unknown} xml
 * @returns {Array<{bounds: number[]|null, periods: object[]}>|null}
 */
export function parseTfrDetail(xml) {
  if (typeof xml !== 'string') return null;
  const [head, ...groups] = xml.split('<TFRAreaGroup>');
  if (!groups.length) return null;
  try {
    return groups.map((group) => ({
      bounds: areaBounds(group),
      periods: areaWindows(head, group).map((window) => ({
        ...window,
        ...altitudes(group),
      })),
    }));
  } catch {
    return null;
  }
}

/**
 * The areas with this outline: the FAA publishes one polygon for areas that
 * share it. Empty when no area does, so a polygon never takes another area's
 * times or heights.
 */
function areasOf(polygons, areas) {
  if (areas.length === 1) return areas;
  const bounds = boundsOf(polygons.flatMap(([outer]) => outer));
  return areas.filter(
    (area) =>
      area.bounds &&
      area.bounds.reduce(
        (sum, value, index) => sum + Math.abs(value - bounds[index]),
        0,
      ) <= OUTLINE_TOLERANCE_DEG,
  );
}

const noticeIdOf = (properties) => {
  const id = text(properties?.NOTAM_KEY)?.split('-')[0];
  return NOTICE_ID.test(id ?? '') ? id : null;
};

/** The notices of a polygon collection, each once. Null when malformed. */
export function tfrNoticeIds(collection) {
  if (!Array.isArray(collection?.features)) return null;
  return [
    ...new Set(
      collection.features
        .map((feature) => noticeIdOf(feature?.properties))
        .filter(Boolean),
    ),
  ];
}

/**
 * Join the FAA's list of notices, its polygons and each notice's detail.
 * `notFullyShown` counts the listed notices with nothing to draw, or with an
 * area that is not drawn. A polygon whose detail is missing keeps null periods:
 * unknown, not unrestricted.
 * @param {unknown} list The FAA's full list of notices.
 * @param {unknown} collection GeoJSON FeatureCollection of polygons.
 * @param {Map<string, object[]|null>} [details] parseTfrDetail by notice.
 * @returns {{rows: object[], notFullyShown: number}|null} Null when the list
 *   or the collection is malformed or empty.
 */
export function buildTfrSnapshot(list, collection, details = new Map()) {
  if (!Array.isArray(list) || !list.length) return null;
  if (!Array.isArray(collection?.features)) return null;
  const listed = new Set(
    list.map((notice) => text(notice?.notam_id)).filter(Boolean),
  );
  if (!listed.size) return null;
  const rows = [];
  const drawn = new Set();
  const partly = new Set();
  const drawnAreas = new Set();
  const ids = new Set();
  for (const [index, feature] of collection.features.entries()) {
    const properties = feature?.properties;
    const noticeId = noticeIdOf(properties);
    const polygons = normalizePolygons(feature?.geometry);
    if (!noticeId) continue;
    if (!polygons?.length) {
      partly.add(noticeId);
      continue;
    }
    const gid = Number.isSafeInteger(properties.GID) ? properties.GID : index;
    const stableId = `${noticeId}#${gid}`;
    if (ids.has(stableId)) continue;
    ids.add(stableId);
    drawn.add(noticeId);
    const areas = areasOf(polygons, details.get(noticeId) ?? []);
    for (const area of areas) drawnAreas.add(area);
    const typeCode = text(properties.LEGAL)?.toUpperCase();
    rows.push({
      stableId,
      noticeId,
      typeCode: Object.hasOwn(TFR_TYPES, typeCode ?? '') ? typeCode : 'OTHER',
      // "Cincinnati, OH, Sunday, December 27, 2026 through …": the place only.
      place:
        text(
          text(properties.TITLE)?.replace(
            /,?\s*(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,.*$/s,
            '',
          ),
        ) ?? text(properties.STATE),
      periods: areas.length ? areas.flatMap((area) => area.periods) : null,
      polygons,
    });
  }
  if (!rows.length) return null;
  const shown = (id) =>
    drawn.has(id) &&
    !partly.has(id) &&
    (details.get(id) ?? []).every((area) => drawnAreas.has(area));
  return {
    rows,
    notFullyShown: [...listed].filter((id) => !shown(id)).length,
  };
}

/** The FAA's own page for a notice. */
export const tfrNoticeUrl = (noticeId) =>
  `https://tfr.faa.gov/tfr3/?page=detail_${noticeId.replace('/', '_')}`;

/** When a period is, or is next, in force; null once it is over. */
function forceSpan({ startMs, endMs, hours }, nowMs) {
  if (endMs !== null && endMs <= nowMs) return null;
  if (!hours) return { startMs, endMs };
  const from = Math.max(nowMs, startMs ?? nowMs);
  const today = Math.floor(from / DAY_MS);
  // From yesterday, whose hours can run past midnight, to this day next week.
  for (let day = today - 1; day <= today + 7; day += 1) {
    const midnight = day * DAY_MS;
    if (!hours.days.includes(new Date(midnight).getUTCDay())) continue;
    const start = Math.max(midnight + hours.fromMs, startMs ?? -Infinity);
    const end = Math.min(midnight + hours.toMs, endMs ?? Infinity);
    if (end > from && start < end) return { startMs: start, endMs: end };
  }
  return null;
}

/**
 * An area's periods that are not over, those in force first, then the next to
 * start; `changesAt` is when each next starts or stops being in force. A
 * period with no start is in force; one with no end is open-ended, as the FAA
 * lists standing restrictions.
 */
export const tfrPeriodsLeft = (row, nowMs) =>
  (row.periods ?? [])
    .map((period) => ({ period, span: forceSpan(period, nowMs) }))
    .filter(({ span }) => span)
    .sort(
      (a, b) =>
        (a.span.startMs ?? -Infinity) - (b.span.startMs ?? -Infinity) || 0,
    )
    .map(({ period, span }) => {
      const inForce = span.startMs === null || span.startMs <= nowMs;
      return {
        ...period,
        inForce,
        changesAt: inForce ? span.endMs : span.startMs,
      };
    });

/**
 * `setHours` is an area inside its window whose hours could not be read.
 * @returns {'active'|'setHours'|'upcoming'|'ended'|'unknown'}
 */
export function tfrStatus(row, nowMs) {
  if (!row.periods) return 'unknown';
  const left = tfrPeriodsLeft(row, nowMs);
  if (!left.length) return 'ended';
  const inForce = left.filter((period) => period.inForce);
  if (!inForce.length) return 'upcoming';
  return inForce.every(({ partTime, hours }) => partTime && !hours)
    ? 'setHours'
    : 'active';
}

/** When any of these areas next starts or stops being in force; null if never. */
export function tfrNextChange(rows, nowMs) {
  const next = Math.min(
    ...rows
      .flatMap((row) => tfrPeriodsLeft(row, nowMs))
      .map(({ changesAt }) => changesAt ?? Infinity),
  );
  return Number.isFinite(next) ? next : null;
}
