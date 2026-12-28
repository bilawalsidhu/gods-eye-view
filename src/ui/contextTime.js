import { zonedParts } from '../data/railTimeZones.js';
import { lowPrecisionSun } from '../geo/lowPrecisionSun.js';
import { formatDate, formatNumber, msg, t } from '../i18n/index.js';

/** Fire radiative power in MW, to one decimal below 10 MW. */
export function frpNumber(frp) {
  return formatNumber(frp, { maximumFractionDigits: frp < 10 ? 1 : 0 });
}

function contextAge(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return [seconds, msg('{n} s ago'), msg('{n} s')];
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return [minutes, msg('{n} min ago'), msg('{n} min')];
  const hours = Math.round(minutes / 60);
  if (hours < 48) return [hours, msg('{n} h ago'), msg('{n} h')];
  return [Math.round(hours / 24), msg('{n} d ago'), msg('{n} d')];
}

/** Localized age of an elapsed observation. */
export function contextAgeText(ms) {
  const [n, label] = contextAge(ms);
  return t(label, { n: formatNumber(n) });
}

/** The observation's age on a count tile. */
export function contextAgeShort(ms) {
  const [n, , label] = contextAge(ms);
  return t(label, { n: formatNumber(n) });
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * A length of time as "{h} h {m} min" (or "{n} min" under an hour), rounded
 * to the minute first, so it never reads "1 h 60 min", and in the page's
 * own digits.
 * @param {number} minutes
 * @returns {string}
 */
export function durationText(minutes) {
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return t('{n} min', { n: formatNumber(total) });
  return t('{h} h {m} min', {
    h: formatNumber(Math.floor(total / 60)),
    m: formatNumber(total % 60),
  });
}

/** Seconds as "m:ss", in the page's own digits. */
function clockSpan(seconds) {
  return `${formatNumber(Math.floor(seconds / 60))}:${formatNumber(seconds % 60, { minimumIntegerDigits: 2 })}`;
}

/** Seconds as "m:ss" within the hour, else "{h} h {m} min". */
const spanText = (seconds) =>
  seconds < 3600 ? clockSpan(seconds) : durationText(seconds / 60);

/**
 * A pass's countdown at `now`: "in 2 h 14 min", "in 12:34" within the hour,
 * "Up now · 3:20 left" (or "Up now · 3 h 12 min left") from `fromMs` to
 * `toMs`, then its age ("3 h ago"). Without the lead (`lead: false`, a
 * pass's row) the time left reads "3:20 left".
 * @param {number} now
 * @param {number} fromMs
 * @param {number} toMs
 * @param {{lead?: boolean}} [options]
 */
export function countdownText(now, fromMs, toMs, { lead = true } = {}) {
  if (now < fromMs)
    return t('in {time}', { time: spanText(Math.ceil((fromMs - now) / 1000)) });
  if (now <= toMs) {
    const time = spanText(Math.ceil((toMs - now) / 1000));
    return lead
      ? t('Up now · {time} left', { time })
      : t('{time} left', { time });
  }
  return contextAgeText(now - toMs);
}

/** "HH:MM" in UTC. */
export function utcClock(now = Date.now()) {
  const at = new Date(now);
  return `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
}

/**
 * The time of day at a spot, from what its weather reading says about its
 * time zone: the zone's name when it has one, else its offset from UTC.
 * Without either it is not known (`null`), and the panel shows UTC instead.
 * @param {{timeZone?: ?string, utcOffsetSeconds?: ?number}|null} zone
 * @param {number} [now]
 * @returns {?string} "HH:MM", 24-hour.
 */
export function localClock(zone, now = Date.now()) {
  if (zone?.timeZone) {
    try {
      return formatDate(now, {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone: zone.timeZone,
      });
    } catch {
      // An unknown zone name: fall back to the offset.
    }
  }
  if (Number.isFinite(zone?.utcOffsetSeconds))
    return utcClock(now + zone.utcOffsetSeconds * 1000);
  return null;
}

/** Local and UTC time when the zone is known, otherwise UTC with a loading status while reading. */
export function clockLine(zone, now = Date.now(), loading = false) {
  const utc = utcClock(now);
  const local = localClock(zone, now);
  if (local) return t('{local} local, {utc} UTC', { local, utc });
  return loading
    ? t('{utc} UTC · local time loading…', { utc })
    : t('{utc} UTC', { utc });
}

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const SUNRISE_ALTITUDE_SINE = Math.sin(-0.833 * RAD);

/** The sun's declination, from the low-precision solar formula. */
function sunDeclination(now) {
  return lowPrecisionSun(now).declinationRad;
}

/** Solar date at a longitude, in days since 1970-01-01. */
export function solarDay(now, lon) {
  return Math.floor((now + (lon / 360) * DAY_MS) / DAY_MS);
}

/** Calendar day number at `now` for the spot's zone or longitude. */
export function daylightDay(now = Date.now(), { lon = 0, zone = null } = {}) {
  if (zone?.timeZone) {
    try {
      const { year, month, day } = zonedParts(now, zone.timeZone);
      return Date.UTC(year, month - 1, day) / DAY_MS;
    } catch {
      // The runtime does not know the zone. Use its offset or solar time.
    }
  }
  return Number.isFinite(zone?.utcOffsetSeconds)
    ? Math.floor((now + zone.utcOffsetSeconds * 1000) / DAY_MS)
    : solarDay(now, lon);
}

/**
 * Approximate daylight on a UTC day number, using one declination sample
 * for that date and the usual 0.833° sunrise/sunset threshold.
 */
export function dayLengthForDay(lat, day) {
  const dec = sunDeclination((day + 0.5) * DAY_MS);
  const cosH =
    (SUNRISE_ALTITUDE_SINE - Math.sin(lat * RAD) * Math.sin(dec)) /
    (Math.cos(lat * RAD) * Math.cos(dec));
  if (cosH >= 1) return 0;
  if (cosH <= -1) return 1440;
  return Math.round(((2 * Math.acos(cosH)) / RAD / 15) * 60);
}

/**
 * Approximate daylight on the spot's date, using one declination sample
 * for that date and the usual 0.833° sunrise/sunset threshold.
 */
export function dayLengthMinutes(
  lat,
  now = Date.now(),
  { lon = 0, zone = null } = {},
) {
  return dayLengthForDay(lat, daylightDay(now, { lon, zone }));
}
