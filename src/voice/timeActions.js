/**
 * `control_time`: the world timeline by voice. Every change goes through the
 * timeline's own store (`useWorldTimeStore`), as its Play, speed, Live and
 * slider controls do, so the reachable span, play's stop at the track's end
 * and the return to live behave the same. A seek is held to the span the
 * slider shows, as the slider holds a drag, and the answer says so.
 *
 * Results state what the clock does after the call (the time shown, live or
 * not, playing or not, the speed), never what was asked.
 *
 * @module voice/timeActions
 */

/** The play speeds, in the order the timeline offers them. */
export const TIME_SPEEDS = Object.freeze([
  'real',
  'minute',
  'hour',
  'day',
  'week',
]);

/** Spoken names of the speeds. */
const SPEED_WORDS = Object.freeze({
  real: 'real time',
  minute: 'one minute per second',
  hour: 'one hour per second',
  day: 'one day per second',
  week: 'one week per second',
});

const MINUTE_MS = 60_000;
/** The furthest a relative move may go, either way: ten years. */
export const MAX_OFFSET_MINUTES = 10 * 366 * 24 * 60;

const ACTIONS = new Set(['status', 'seek', 'play', 'pause', 'speed', 'live']);

const TIME_OF_DAY = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const LOCAL_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?$/;
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const ZONED_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|([+-])(\d{2}):?(\d{2}))$/i;
/** Years before this are refused: two-digit years read as 19xx in Date. */
const MIN_YEAR = 100;

/** Numeric date-time fields, with fractional seconds as milliseconds. */
const fields = (parts) =>
  parts.map((part, index) =>
    part === undefined
      ? undefined
      : Number(index === 6 ? part.padEnd(3, '0') : part),
  );

/** Whether the fields name a real calendar date and clock time. */
function validFields(year, month, day, hours, minutes, seconds) {
  if (year < MIN_YEAR || month < 1 || month > 12 || day < 1) return false;
  if (hours > 23 || minutes > 59 || seconds > 59) return false;
  // A day the month does not have (Feb 30) is not quietly the next month.
  return new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day;
}

const pad = (value, width = 2) =>
  String(Math.trunc(value)).padStart(width, '0');

/**
 * `ms` as an ISO 8601 local time with its UTC offset, as the person's clock
 * reads it (`2026-11-29T18:00:00-08:00`).
 * @param {number} ms
 * @returns {string}
 */
export function localIso(ms) {
  const date = new Date(ms);
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return (
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(abs / 60)}:${pad(abs % 60)}`
  );
}

/** A short spoken form of a time on the person's clock. */
function spokenTime(ms) {
  try {
    return new Date(ms).toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

function localTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * The epoch ms `at` names. An ISO date-time with `Z` or an offset is that
 * instant; one without is on the person's clock, as is a bare date
 * (midnight). A time of day (`18:00`) is on the day `dayOffset` days from
 * today on the person's clock (0 today, -1 yesterday). Null when `at` names
 * no time.
 * @param {string} at
 * @param {number} [dayOffset]
 * @param {number} nowMs
 * @returns {number|null}
 */
export function parseVoiceTime(at, dayOffset = 0, nowMs = Date.now()) {
  const text = String(at ?? '').trim();
  if (!text) return null;
  const days = Number.isInteger(dayOffset) ? dayOffset : 0;
  const clock = TIME_OF_DAY.exec(text);
  if (clock) {
    const [hours, minutes, seconds = 0] = clock
      .slice(1)
      .map((part) => (part === undefined ? undefined : Number(part)));
    if (hours > 23 || minutes > 59 || seconds > 59) return null;
    const today = new Date(nowMs);
    const ms = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() + days,
      hours,
      minutes,
      seconds,
    ).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (ZONED.test(text)) {
    const zoned = ZONED_DATE_TIME.exec(text);
    if (!zoned) return null;
    const [year, month, day, hours, minutes, seconds = 0, millis = 0] = fields(
      zoned.slice(1, 8),
    );
    if (!validFields(year, month, day, hours, minutes, seconds)) return null;
    const [sign, offsetHours, offsetMinutes] = zoned.slice(9, 12);
    const offset = sign
      ? (sign === '-' ? -1 : 1) *
        (Number(offsetHours) * 60 + Number(offsetMinutes))
      : 0;
    if (Math.abs(offset) > 18 * 60) return null;
    return (
      Date.UTC(year, month - 1, day, hours, minutes, seconds, millis) -
      offset * MINUTE_MS
    );
  }
  const local = LOCAL_DATE_TIME.exec(text);
  if (!local) return null;
  const [year, month, day, hours = 0, minutes = 0, seconds = 0, millis = 0] =
    fields(local.slice(1));
  if (!validFields(year, month, day, hours, minutes, seconds)) return null;
  return new Date(
    year,
    month - 1,
    day,
    hours,
    minutes,
    seconds,
    millis,
  ).getTime();
}

/**
 * What the timeline shows now, as a result reports it.
 * @param {object} store The world time store.
 * @param {number} nowMs
 */
function readout(store, nowMs) {
  const time = store.time;
  const timeMs = time.live ? nowMs : time.timeMs;
  const span = time.span;
  return {
    supported: Boolean(time.supported),
    live: Boolean(time.live),
    playing: Boolean(time.playing),
    speed: store.speed,
    timeIso: new Date(timeMs).toISOString(),
    timeLocal: localIso(timeMs),
    nowLocal: localIso(nowMs),
    nowWeekday: new Date(nowMs).toLocaleDateString('en-US', {
      weekday: 'long',
    }),
    timeZone: localTimeZone(),
    ...(span && {
      earliestIso: new Date(span.start).toISOString(),
      latestIso: new Date(span.end).toISOString(),
      earliestLocal: localIso(span.start),
      latestLocal: localIso(span.end),
    }),
  };
}

/** One sentence for the state the clock is in. */
function stateSentence(state, timeMs) {
  if (state.live) return 'The timeline is live.';
  const at = spokenTime(timeMs);
  return state.playing
    ? `The timeline is playing at ${SPEED_WORDS[state.speed] || state.speed}, now at ${at}.`
    : `The timeline is paused at ${at}.`;
}

function finish(store, nowMs, fields = {}, sayPrefix = '') {
  const state = readout(store, nowMs);
  const timeMs = Date.parse(state.timeIso);
  return {
    ok: true,
    action: 'control_time',
    ...fields,
    ...state,
    say: `${sayPrefix}${stateSentence(state, timeMs)}`.trim(),
  };
}

function refuse(action, code, say, extra = {}) {
  return {
    ok: false,
    action: 'control_time',
    timeAction: action,
    applied: false,
    code,
    error: say,
    say,
    ...extra,
  };
}

/**
 * Run one `control_time` request against the timeline's store.
 * @param {object} args `{action, at?, dayOffset?, offsetMinutes?, relativeTo?, speed?}`
 * @param {{store: object, scenePlaying?: () => boolean, now?: () => number}} context
 *   `store` is the world time store; `scenePlaying` says a scene is
 *   playing (it sets the clock itself until it ends).
 */
export function controlTime(args = {}, { store, scenePlaying, now } = {}) {
  const nowOf = typeof now === 'function' ? now : () => Date.now();
  const action = String(args?.action || '').toLowerCase();
  if (!ACTIONS.has(action))
    return refuse(
      action,
      'BAD_VALUE',
      `Unknown time action: ${action || 'missing'}.`,
    );
  if (!store)
    return refuse(action, 'UNAVAILABLE', 'The timeline is not available here.');

  if (action === 'status') {
    const fields = { timeAction: action, applied: false };
    return finish(
      store,
      nowOf(),
      fields,
      store.time.supported
        ? ''
        : 'No layer that is on has time to show, so there is no timeline to move. ',
    );
  }

  if (scenePlaying?.())
    return refuse(
      action,
      'SCENE_PLAYING',
      'A scene is playing and sets the time itself. Stop it first to move the timeline.',
    );

  if (action === 'live') {
    const wasLive = store.time.live;
    if (!wasLive) store.goLive();
    return finish(
      store,
      nowOf(),
      { timeAction: action, applied: !wasLive },
      wasLive ? 'Already live. ' : '',
    );
  }

  if (!store.time.supported)
    return refuse(
      action,
      'NO_TIMELINE',
      'No layer that is on has time to show, so there is no timeline to move.',
      { supported: false },
    );

  if (action === 'speed') {
    if (!TIME_SPEEDS.includes(args.speed))
      return refuse(
        action,
        'BAD_VALUE',
        `Choose one of the timeline's speeds: ${TIME_SPEEDS.join(', ')}.`,
        { speeds: [...TIME_SPEEDS] },
      );
    const before = store.speed;
    store.setSpeed(args.speed);
    return finish(
      store,
      nowOf(),
      { timeAction: action, applied: before !== store.speed },
      `Speed set to ${SPEED_WORDS[store.speed]}. `,
    );
  }

  if (action === 'play') {
    let prefix = '';
    if (args.speed !== undefined) {
      if (!TIME_SPEEDS.includes(args.speed))
        return refuse(
          action,
          'BAD_VALUE',
          `Choose one of the timeline's speeds: ${TIME_SPEEDS.join(', ')}.`,
          { speeds: [...TIME_SPEEDS] },
        );
      store.setSpeed(args.speed);
      prefix = `Speed set to ${SPEED_WORDS[store.speed]}. `;
    }
    if (store.time.live)
      return finish(
        store,
        nowOf(),
        { timeAction: action, applied: Boolean(prefix), code: 'LIVE' },
        `${prefix}Live time already runs with the world; go back to an earlier time first, then play. `,
      );
    if (store.time.playing)
      return finish(
        store,
        nowOf(),
        { timeAction: action, applied: Boolean(prefix) },
        prefix,
      );
    const fromMs = store.time.timeMs;
    store.togglePlay();
    const restarted =
      !store.time.live && store.time.timeMs < fromMs - 1000
        ? 'It was at the end of the track, so it plays again from the start. '
        : '';
    return finish(
      store,
      nowOf(),
      { timeAction: action, applied: store.time.playing },
      `${prefix}${restarted}`,
    );
  }

  if (action === 'pause') {
    if (store.time.live)
      return finish(
        store,
        nowOf(),
        { timeAction: action, applied: false, code: 'LIVE' },
        'Live time cannot be paused; pick a time to hold first. ',
      );
    if (!store.time.playing)
      return finish(
        store,
        nowOf(),
        { timeAction: action, applied: false },
        'Already paused. ',
      );
    store.togglePlay();
    return finish(store, nowOf(), {
      timeAction: action,
      applied: !store.time.playing,
    });
  }

  // seek
  const nowMs = nowOf();
  const hasAt = args.at !== undefined && args.at !== null && args.at !== '';
  // A day offset on its own ("yesterday") is a move by whole days.
  if (
    !hasAt &&
    (args.offsetMinutes === undefined || args.offsetMinutes === null) &&
    Number.isInteger(args.dayOffset) &&
    args.dayOffset !== 0
  )
    args = { ...args, offsetMinutes: args.dayOffset * 24 * 60 };
  const hasOffset =
    args.offsetMinutes !== undefined && args.offsetMinutes !== null;
  if (hasAt === hasOffset)
    return refuse(
      action,
      'BAD_VALUE',
      'Give either a time (at) or a move (offsetMinutes), not both or neither.',
    );
  let targetMs;
  if (hasAt) {
    targetMs = parseVoiceTime(args.at, args.dayOffset ?? 0, nowMs);
    if (targetMs === null)
      return refuse(
        action,
        'BAD_VALUE',
        `"${String(args.at).slice(0, 40)}" is not a time I can read. at takes an ISO date and time ("2026-11-29T18:00"), or a time of day ("18:00") with dayOffset for the day: yesterday at 6 pm is at "18:00" with dayOffset -1.`,
      );
  } else {
    const minutes = Number(args.offsetMinutes);
    if (!Number.isFinite(minutes) || Math.abs(minutes) > MAX_OFFSET_MINUTES)
      return refuse(action, 'BAD_VALUE', 'That move is out of range.');
    const base =
      args.relativeTo === 'now' || store.time.live ? nowMs : store.time.timeMs;
    targetMs = base + minutes * MINUTE_MS;
  }
  const span = store.time.span;
  if (!span)
    return refuse(
      action,
      'NO_TIMELINE',
      'No layer that is on has time to show, so there is no timeline to move.',
      { supported: false },
    );
  // Held to the span, as the slider holds a drag.
  const clampedMs = Math.min(span.end, Math.max(span.start, targetMs));
  const clamped = clampedMs !== targetMs;
  // An exact time: only the readout's own few seconds count as now.
  store.scrub(clampedMs, 0);
  let prefix = '';
  if (clamped) {
    const edge = clampedMs === span.start ? 'earliest' : 'latest';
    prefix = `${spokenTime(targetMs)} is outside the timeline, so it went to the ${edge} time it can show. `;
  }
  return finish(
    store,
    nowOf(),
    {
      timeAction: action,
      applied: true,
      requestedIso: new Date(targetMs).toISOString(),
      clamped,
      ...(clamped && {
        clampedTo: clampedMs === span.start ? 'earliest' : 'latest',
      }),
    },
    prefix,
  );
}
