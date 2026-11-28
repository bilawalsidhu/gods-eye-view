import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { formatDate } from '../../i18n/index.js';
import { weatherPoint } from '../viewWeather.js';
import { isGlobeView, useEntityCardStore } from './entityCard.js';

/**
 * Shared timeline & chrome timezone preference (`place` | `utc` | `viewer`).
 *
 * - `place` (default): shows the viewed region's local time when zoomed in and
 *   a place zone is known (`viewWeather.zone`), falling back cleanly to `UTC`
 *   in Globe view or over open ocean before a zone loads.
 * - `utc`: always UTC (24-hour `HH:MM`).
 * - `viewer`: the user's browser timezone.
 *
 * Persists the user's choice in localStorage so every clock, tick label,
 * and Context readout stays in sync across panels.
 */

export const TZ_MODES = Object.freeze(['place', 'utc', 'viewer']);
const STORAGE_KEY = 'gev.timeline.tzMode';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');

function readStoredMode() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return TZ_MODES.includes(raw) ? raw : 'place';
  } catch {
    return 'place';
  }
}

function writeStoredMode(mode) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, mode);
  } catch {
    /* private browsing or non-DOM test environment */
  }
}

/** Browser's local IANA timezone, or 'UTC' when unavailable. */
export function viewerTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Format an integer UTC offset in seconds as `UTC`, `UTC+3`, or `UTC+5:30`. */
export function formatOffsetLabel(utcOffsetSeconds) {
  if (!Number.isFinite(utcOffsetSeconds) || Math.round(utcOffsetSeconds) === 0)
    return 'UTC';
  const sign = utcOffsetSeconds >= 0 ? '+' : '−';
  const totalMin = Math.round(Math.abs(utcOffsetSeconds) / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `UTC${sign}${h}:${pad(m)}` : `UTC${sign}${h}`;
}

/**
 * Short display label for `zone` (`{ timeZone?, utcOffsetSeconds? }`) at `ms`
 * (e.g. `UTC`, `JST`, `EEST`, `CDT`, `UTC+5:30`).
 */
export function shortZoneLabel(zone, ms = Date.now()) {
  if (!zone) return 'UTC';
  if (zone.timeZone === 'UTC' || zone.timeZone === 'Etc/UTC') return 'UTC';
  if (zone.timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone.timeZone,
        timeZoneName: 'short',
      }).formatToParts(ms);
      const name = parts.find((p) => p.type === 'timeZoneName')?.value?.trim();
      if (name) {
        if (name === 'GMT') return 'UTC';
        return name.replace(/^GMT/, 'UTC').toUpperCase();
      }
    } catch {
      /* unknown zone name; fall back to offset */
    }
  }
  if (Number.isFinite(zone.utcOffsetSeconds))
    return formatOffsetLabel(zone.utcOffsetSeconds);
  return 'UTC';
}

/**
 * Wall-clock date/time components of `ms` in `zone`
 * (`{ year, month, day, weekday, hour, minute, second }`).
 */
export function wallParts(ms, zone) {
  if (zone?.timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone.timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(ms);
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      const wk = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
        map.weekday,
      );
      return {
        year: Number(map.year),
        month: Number(map.month),
        day: Number(map.day),
        weekday: wk >= 0 ? wk : 0,
        hour: Number(map.hour) % 24,
        minute: Number(map.minute),
        second: Number(map.second),
      };
    } catch {
      /* fall through to offset/UTC */
    }
  }
  const offsetMs = Number.isFinite(zone?.utcOffsetSeconds)
    ? zone.utcOffsetSeconds * 1000
    : 0;
  const d = new Date(ms + offsetMs);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

/** Offset in milliseconds to add to UTC epoch ms to get wall-clock ms at `ms`. */
export function zoneOffsetMsAt(zone, ms) {
  if (!zone || zone.timeZone === 'UTC' || zone.timeZone === 'Etc/UTC') return 0;
  if (zone.timeZone) {
    const p = wallParts(ms, zone);
    const asUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    // Round to nearest minute to cancel sub-second drift.
    return Math.round((asUtc - ms) / 60_000) * 60_000;
  }
  if (Number.isFinite(zone.utcOffsetSeconds))
    return zone.utcOffsetSeconds * 1000;
  return 0;
}

/** 24-hour `HH:MM` or `HH:MM:SS` formatted in `zone`. */
export function formatWall24(ms, zone, { seconds = false } = {}) {
  const p = wallParts(ms, zone);
  return seconds
    ? `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
    : `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Short uppercase date (`NOV 14` or `NOV 14 2024` when another year). */
export function formatWallDate(ms, zone, nowMs = Date.now()) {
  const p = wallParts(ms, zone);
  const nowP = wallParts(nowMs, zone);
  const base = `${MONTHS[p.month - 1]} ${p.day}`;
  return p.year === nowP.year ? base : `${base} ${p.year}`;
}

/** Uppercase weekday + short date (`SAT NOV 14`). */
export function formatWallDayDate(ms, zone, nowMs = Date.now()) {
  const p = wallParts(ms, zone);
  return `${DAYS[p.weekday]} ${formatWallDate(ms, zone, nowMs)}`;
}

/** Whether two timestamps fall on the same calendar date in `zone`. */
export function sameWallDay(aMs, bMs, zone) {
  const a = wallParts(aMs, zone);
  const b = wallParts(bMs, zone);
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/** Compact stamp (`14:32` if same wall day as `nowMs`, else `NOV 14, 14:32`). */
export function formatWallStamp(ms, zone, nowMs = Date.now()) {
  const time = formatWall24(ms, zone);
  return sameWallDay(ms, nowMs, zone)
    ? time
    : `${formatWallDate(ms, zone, nowMs)}, ${time}`;
}

/** `YYYY-MM-DDTHH:MM` wall string for `<input type="datetime-local">` in `zone`. */
export function formatWallInput(ms, zone) {
  const p = wallParts(ms, zone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * Parse a `YYYY-MM-DD[T ]HH:MM[:SS]` wall string interpreted in `zone` into
 * UTC epoch ms. Uses a two-step fixed-point adjustment so DST transitions
 * resolve accurately.
 */
export function parseWallInput(value, zone) {
  if (typeof value !== 'string') return Number.NaN;
  const match =
    /^\s*(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(
      value,
    );
  if (!match) return Number.NaN;
  const [, y, m, d, h, min, sec = '0'] = match;
  const naiveUtc = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(h),
    Number(min),
    Number(sec),
  );
  const off1 = zoneOffsetMsAt(zone, naiveUtc);
  const guess = naiveUtc - off1;
  const off2 = zoneOffsetMsAt(zone, guess);
  return naiveUtc - off2;
}

/** Midnight UTC epoch ms for the wall calendar date of `ms` in `zone`. */
export function wallMidnightMs(ms, zone) {
  const p = wallParts(ms, zone);
  return parseWallInput(
    `${p.year}-${pad(p.month)}-${pad(p.day)}T00:00`,
    zone,
  );
}

/**
 * Pinia store sharing the active timezone display across WorldTimeline,
 * ViewContext, Omnibar temporal parsing, and hover readouts.
 */
export const useTimeZoneStore = defineStore('gev-time-zone', () => {
  const mode = ref(readStoredMode());
  const cards = useEntityCardStore();
  const viewer = viewerTimeZone();

  const globeView = computed(() => isGlobeView(cards.view));
  const placeZone = computed(() => {
    if (globeView.value) return null;
    const point = weatherPoint(cards.view?.center);
    const zone = cards.viewWeather?.zone;
    if (!point || zone?.point !== point) return null;
    if (!zone.timeZone && !Number.isFinite(zone.utcOffsetSeconds)) return null;
    return {
      timeZone: zone.timeZone ?? null,
      utcOffsetSeconds: zone.utcOffsetSeconds ?? null,
    };
  });

  /** The zone currently governing clock/ruler/jump formatting. */
  const activeZone = computed(() => {
    if (mode.value === 'utc')
      return { mode: 'utc', effectiveMode: 'utc', timeZone: 'UTC', utcOffsetSeconds: 0 };
    if (mode.value === 'viewer')
      return { mode: 'viewer', effectiveMode: 'viewer', timeZone: viewer, utcOffsetSeconds: null };
    if (placeZone.value)
      return { mode: 'place', effectiveMode: 'place', ...placeZone.value };
    return { mode: 'place', effectiveMode: 'utc', timeZone: 'UTC', utcOffsetSeconds: 0 };
  });

  function setMode(next) {
    if (!TZ_MODES.includes(next)) return;
    mode.value = next;
    writeStoredMode(next);
  }

  /**
   * Cycle through available display zones so every click visibly changes the
   * readout: when `place` is active (zoomed into a place), `place → utc → viewer → place`;
   * in Globe view (where `place` resolves to `UTC`), `utc (place) → viewer → utc`.
   */
  function cycleMode() {
    if (mode.value === 'place') {
      if (placeZone.value) setMode('utc');
      else setMode('viewer');
    } else if (mode.value === 'utc') {
      setMode('viewer');
    } else {
      setMode(placeZone.value ? 'place' : 'utc');
    }
  }

  function labelAt(ms = Date.now()) {
    return shortZoneLabel(activeZone.value, ms);
  }

  function secondaryLabel(ms = Date.now()) {
    // Always show UTC companion when viewing in a non-UTC zone; show viewer
    // local companion when in UTC (if viewer is not UTC).
    if (activeZone.value.effectiveMode !== 'utc') {
      return `${formatWall24(ms, { timeZone: 'UTC' })} UTC`;
    }
    if (viewer !== 'UTC' && viewer !== 'Etc/UTC') {
      return `${formatWall24(ms, { timeZone: viewer })} ${shortZoneLabel({ timeZone: viewer }, ms)}`;
    }
    return '';
  }

  function formattedDay(ms) {
    const z = activeZone.value;
    if (z.timeZone) {
      try {
        return formatDate(ms, {
          day: 'numeric',
          month: 'short',
          timeZone: z.timeZone,
          timeZoneName: 'short',
        });
      } catch {
        /* fallback below */
      }
    }
    return `${formatWallDate(ms, z)} ${shortZoneLabel(z, ms)}`;
  }

  return {
    mode,
    viewer,
    globeView,
    placeZone,
    activeZone,
    setMode,
    cycleMode,
    labelAt,
    secondaryLabel,
    formattedDay,
    formatTime: (ms, opts) => formatWall24(ms, activeZone.value, opts),
    formatDate: (ms, nowMs) => formatWallDate(ms, activeZone.value, nowMs),
    formatDayDate: (ms, nowMs) => formatWallDayDate(ms, activeZone.value, nowMs),
    formatStamp: (ms, nowMs) => formatWallStamp(ms, activeZone.value, nowMs),
    formatInput: (ms) => formatWallInput(ms, activeZone.value),
    parseInput: (str) => parseWallInput(str, activeZone.value),
    offsetMsAt: (ms) => zoneOffsetMsAt(activeZone.value, ms),
    midnightMs: (ms) => wallMidnightMs(ms, activeZone.value),
  };
});
