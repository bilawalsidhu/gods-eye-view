import { formatWall24, formatWallDate, parseWallInput, wallParts } from './stores/timeZone.js';

/**
 * Deterministic temporal clause parser for Omnibar queries.
 *
 * Extracts time points ("Nov 14", "yesterday 5pm", "2 hours ago",
 * "2026-10-15 14:00 UTC"), ranges ("Aug 1 to Sep 27", "last 7 days",
 * "replay last 48h"), and live resets ("back to live") — either standalone
 * or trailing/leading a place/layer/entity query ("Ukraine fires Aug 1 to Sep 27",
 * "UAL428 yesterday", "Shibuya CCTV yesterday 5pm").
 *
 * Pure: no DOM, no stores, no network. Guards place names containing months
 * ("July 4th Park", "May River", "Augusta", "Juneau").
 */

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

const MONTHS = Object.freeze({
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
});

const MONTH_RE =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** Words after a month+day that indicate a street/place name, not a date. */
const PLACE_AFTER_DATE =
  /^\s*(?:park|st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|plaza|sq|square|bridge|river|creek|lake|island|isle|hill|hills|valley|county|city|town|village|station|airport|base|field|memorial|monument|center|centre|mall|school|hospital)\b/i;

const TIME_OF_DAY_PART =
  '(?:(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?(?:\\s*(utc|z))?)';

const pad2 = (n) => String(n).padStart(2, '0');

function parseTimeOfDay(hourStr, minStr, meridiem, tzWord) {
  if (!hourStr) return null;
  let hour = Number(hourStr);
  const minute = minStr ? Number(minStr) : 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59)
    return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase() === 'pm';
    hour = (hour % 12) + (pm ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return {
    hour,
    minute,
    forceUtc: Boolean(tzWord),
  };
}

function resolveCalendarDate(monthName, dayStr, yearStr, timePart, nowMs, zone) {
  const month = MONTHS[monthName.toLowerCase()];
  const day = Number(dayStr);
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) return null;
  const effectiveZone = timePart?.forceUtc ? { timeZone: 'UTC', utcOffsetSeconds: 0 } : zone;
  const nowParts = wallParts(nowMs, effectiveZone);
  let year = yearStr ? Number(yearStr) : nowParts.year;
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return null;
  const hour = timePart ? timePart.hour : 12;
  const minute = timePart ? timePart.minute : 0;
  let ms = parseWallInput(
    `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`,
    effectiveZone,
  );
  if (!Number.isFinite(ms)) return null;
  // Without an explicit year, a date > 7 days ahead of now refers to last year.
  if (!yearStr && ms > nowMs + 7 * DAY_MS) {
    year -= 1;
    ms = parseWallInput(
      `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}`,
      effectiveZone,
    );
  }
  return { ms, zone: effectiveZone, hasTime: Boolean(timePart) };
}

function cleanRest(raw) {
  return raw
    .replace(/(?:^|\s+)(?:on|at|from|for|over|during|since|around|in)\s*$/i, '')
    .replace(/^\s*(?:replay|show|view)\s+$/i, '')
    .replace(/\s*[,;·-]+\s*$/, '')
    .replace(/^\s*[,;·-]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function unitToMs(unit) {
  const u = unit.toLowerCase();
  if (u.startsWith('mo')) return 30 * DAY_MS;
  if (u.startsWith('m')) return MIN_MS;
  if (u.startsWith('h')) return HOUR_MS;
  if (u.startsWith('d')) return DAY_MS;
  if (u.startsWith('w')) return WEEK_MS;
  return null;
}

/**
 * Extract a deterministic temporal clause from `text`, or return `null`.
 *
 * @param {string} text
 * @param {{nowMs?: number, zone?: {timeZone?: ?string, utcOffsetSeconds?: ?number}}} [options]
 * @returns {{
 *   time: {kind: 'time', action: 'live'|'seek'|'range', atMs?: number, fromMs?: number, toMs?: number, play?: boolean, label: string},
 *   rest: string,
 *   rawClause: string,
 * } | null}
 */
export function extractTimeClause(
  text,
  { nowMs = Date.now(), zone = { timeZone: 'UTC', utcOffsetSeconds: 0 } } = {},
) {
  const input = String(text || '').trim();
  if (!input || input.startsWith('>') || input.includes('?')) return null;

  // 1. Live reset: "back to live", "go live", "return to live", "live now".
  if (/^(?:(?:go|back|return)\s+(?:to\s+)?)?live(?:\s+now)?$/i.test(input) && !/^live$/i.test(input)) {
    return {
      time: { kind: 'time', action: 'live', label: 'Back to live' },
      rest: '',
      rawClause: input,
    };
  }

  // 2. Calendar date range: "Aug 1 to Sep 27", "Aug 1 – Sep 27", "2026-08-01 to 2026-09-27".
  const isoRangeRe =
    /(?:^|\s)(?:from\s+)?(\d{4}-\d{2}-\d{2})\s*(?:to|through|thru|–|—|-)\s*(\d{4}-\d{2}-\d{2})\s*$/i;
  const isoRange = isoRangeRe.exec(input);
  if (isoRange) {
    const fromMs = parseWallInput(`${isoRange[1]}T00:00`, zone);
    const toMs = parseWallInput(`${isoRange[2]}T23:59`, zone);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs) {
      const rest = cleanRest(input.slice(0, isoRange.index));
      return {
        time: {
          kind: 'time',
          action: 'range',
          fromMs,
          toMs,
          play: true,
          label: `${formatWallDate(fromMs, zone, nowMs)} – ${formatWallDate(toMs, zone, nowMs)}`,
        },
        rest,
        rawClause: isoRange[0].trim(),
      };
    }
  }

  const calRangeRe = new RegExp(
    `(?:^|\\s)(?:from\\s+)?(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\s*(?:to|through|thru|–|—|-)\\s*(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?\\s*$`,
    'i',
  );
  const calRange = calRangeRe.exec(input);
  if (calRange) {
    const start = resolveCalendarDate(
      calRange[1],
      calRange[2],
      calRange[3] || calRange[6],
      { hour: 0, minute: 0, forceUtc: false },
      nowMs,
      zone,
    );
    const end = resolveCalendarDate(
      calRange[4],
      calRange[5],
      calRange[6] || calRange[3],
      { hour: 23, minute: 59, forceUtc: false },
      nowMs,
      zone,
    );
    if (start && end && end.ms > start.ms) {
      const rest = cleanRest(input.slice(0, calRange.index));
      return {
        time: {
          kind: 'time',
          action: 'range',
          fromMs: start.ms,
          toMs: end.ms,
          play: true,
          label: `${formatWallDate(start.ms, zone, nowMs)} – ${formatWallDate(end.ms, zone, nowMs)}`,
        },
        rest,
        rawClause: calRange[0].trim(),
      };
    }
  }

  // 3. Relative range: "last 48h", "over the last 7 days", "replay last 24 hours", "past week".
  const relRangeRe =
    /(?:^|\s)(?:(replay)\s+)?(?:(?:over|for|in)\s+)?(?:the\s+)?(?:last|past)\s+(?:(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mo)|(hour|day|week|month|night))\s*$/i;
  const relRange = relRangeRe.exec(input);
  if (relRange) {
    let spanMs = null;
    let label = '';
    if (relRange[2] && relRange[3]) {
      const n = Number(relRange[2]);
      const unitMs = unitToMs(relRange[3]);
      if (n > 0 && unitMs) {
        spanMs = n * unitMs;
        const unitShort = relRange[3].toLowerCase().startsWith('mo')
          ? 'mo'
          : relRange[3][0].toLowerCase();
        label = `Last ${n}${unitShort}`;
      }
    } else if (relRange[4]) {
      const w = relRange[4].toLowerCase();
      spanMs =
        w === 'hour'
          ? HOUR_MS
          : w === 'night'
            ? 12 * HOUR_MS
            : w === 'day'
              ? DAY_MS
              : w === 'week'
                ? WEEK_MS
                : 30 * DAY_MS;
      label = w === 'night' ? 'Last night' : `Last ${w}`;
    }
    if (spanMs && spanMs <= 3660 * DAY_MS) {
      let rest = cleanRest(input.slice(0, relRange.index));
      const wantsReplay = Boolean(relRange[1]) || /^replay\b/i.test(rest);
      if (/^replay\s+/i.test(rest)) rest = rest.replace(/^replay\s+/i, '').trim();
      return {
        time: {
          kind: 'time',
          action: 'range',
          fromMs: nowMs - spanMs,
          toMs: nowMs,
          play: wantsReplay,
          label: wantsReplay ? `Replay ${label.toLowerCase()}` : label,
        },
        rest,
        rawClause: relRange[0].trim(),
      };
    }
  }

  // 4. Relative ago: "2 hours ago", "15 minutes ago", "3 days ago", "a week ago".
  const agoRe =
    /(?:^|\s)(\d+|an?|one)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)\s+ago\s*$/i;
  const ago = agoRe.exec(input);
  if (ago) {
    const n = /^\d+$/.test(ago[1]) ? Number(ago[1]) : 1;
    const unitMs = unitToMs(ago[2]);
    if (n > 0 && unitMs) {
      const atMs = nowMs - n * unitMs;
      const rest = cleanRest(input.slice(0, ago.index));
      return {
        time: {
          kind: 'time',
          action: 'seek',
          atMs,
          label: `${ago[1]} ${ago[2]} ago`,
        },
        rest,
        rawClause: ago[0].trim(),
      };
    }
  }

  // 5. Yesterday / Today (+ optional time of day: "yesterday 5pm", "yesterday at 17:00 UTC").
  const relDayRe = new RegExp(
    `(?:^|\\s)(?:on\\s+)?(yesterday|today)(?:\\s+${TIME_OF_DAY_PART})?\\s*$`,
    'i',
  );
  const relDay = relDayRe.exec(input);
  if (relDay) {
    const isYesterday = relDay[1].toLowerCase() === 'yesterday';
    // Guard bare "today" unless paired with an explicit time of day ("today 8am").
    const timePart = relDay[2]
      ? parseTimeOfDay(relDay[2], relDay[3], relDay[4], relDay[5])
      : null;
    if (isYesterday || timePart) {
      const effectiveZone = timePart?.forceUtc
        ? { timeZone: 'UTC', utcOffsetSeconds: 0 }
        : zone;
      const baseMs = isYesterday ? nowMs - DAY_MS : nowMs;
      const p = wallParts(baseMs, effectiveZone);
      const atMs = timePart
        ? parseWallInput(
            `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(timePart.hour)}:${pad2(timePart.minute)}`,
            effectiveZone,
          )
        : baseMs;
      if (Number.isFinite(atMs)) {
        const rest = cleanRest(input.slice(0, relDay.index));
        const dayWord = isYesterday ? 'Yesterday' : 'Today';
        const label = timePart
          ? `${dayWord} ${formatWall24(atMs, effectiveZone)}${timePart.forceUtc ? ' UTC' : ''}`
          : dayWord;
        return {
          time: { kind: 'time', action: 'seek', atMs, label },
          rest,
          rawClause: relDay[0].trim(),
        };
      }
    }
  }

  // 6. ISO date/datetime: "2026-11-14", "2026-11-14 18:00 UTC".
  const isoRe =
    /(?:^|\s)(?:on\s+)?(\d{4}-\d{2}-\d{2})(?:[T\s](\d{1,2}):(\d{2})(?:\s*(utc|z))?)?\s*$/i;
  const iso = isoRe.exec(input);
  if (iso) {
    const forceUtc = Boolean(iso[4]);
    const effectiveZone = forceUtc ? { timeZone: 'UTC', utcOffsetSeconds: 0 } : zone;
    const hh = iso[2] ? pad2(Number(iso[2])) : '12';
    const mm = iso[3] ? pad2(Number(iso[3])) : '00';
    const atMs = parseWallInput(`${iso[1]}T${hh}:${mm}`, effectiveZone);
    if (Number.isFinite(atMs)) {
      const rest = cleanRest(input.slice(0, iso.index));
      const label = iso[2]
        ? `${formatWallDate(atMs, effectiveZone, nowMs)} ${hh}:${mm}${forceUtc ? ' UTC' : ''}`
        : formatWallDate(atMs, effectiveZone, nowMs);
      return {
        time: { kind: 'time', action: 'seek', atMs, label },
        rest,
        rawClause: iso[0].trim(),
      };
    }
  }

  // 7. Month + day (+ optional year + optional time of day): "Nov 14", "Oct 15 2025", "Nov 14 at 5pm".
  const calRe = new RegExp(
    `(?:^|\\s)(?:on\\s+)?(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?(?:\\s+${TIME_OF_DAY_PART})?(\\s+\\S.*)?$`,
    'i',
  );
  const cal = calRe.exec(input);
  if (cal) {
    const trailing = cal[8] || '';
    // Guard place names like "July 4th Park" or "May 1st Street".
    if (trailing && PLACE_AFTER_DATE.test(trailing)) return null;
    if (!trailing) {
      const timePart = cal[4]
        ? parseTimeOfDay(cal[4], cal[5], cal[6], cal[7])
        : null;
      if (!cal[4] || timePart) {
        const resolved = resolveCalendarDate(
          cal[1],
          cal[2],
          cal[3],
          timePart,
          nowMs,
          zone,
        );
        if (resolved) {
          const rest = cleanRest(input.slice(0, cal.index));
          const label = resolved.hasTime
            ? `${formatWallDate(resolved.ms, resolved.zone, nowMs)} ${formatWall24(resolved.ms, resolved.zone)}${timePart.forceUtc ? ' UTC' : ''}`
            : formatWallDate(resolved.ms, resolved.zone, nowMs);
          return {
            time: { kind: 'time', action: 'seek', atMs: resolved.ms, label },
            rest,
            rawClause: cal[0].trim(),
          };
        }
      }
    }
  }

  return null;
}
