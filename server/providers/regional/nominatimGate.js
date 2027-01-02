import fs from 'node:fs';
import path from 'node:path';
import { readResponseJsonCapped } from '../common/http.js';

/**
 * One gate for every request this server sends to a Nominatim instance.
 *
 * Place search and voice outlines share it. The service is off until an operator
 * configures an endpoint. Explicit public requests coordinate fetch invocation
 * across processes sharing this installation's state file, at least 1.1 s apart.
 * Independent installations do not share an app-wide limiter; these local guards
 * do not establish compliance for an application's combined public traffic.
 */

/** The public instance. Only this host is subject to the public-use limits. */
export const PUBLIC_NOMINATIM_SEARCH =
  'https://nominatim.openstreetmap.org/search';

const PUBLIC_NOMINATIM_HOST = 'nominatim.openstreetmap.org';

/**
 * The public usage policy asks for a User-Agent or Referer that identifies the
 * application. The identity is stable: it is never rotated or varied.
 */
const NOMINATIM_HEADERS = Object.freeze({
  'User-Agent':
    'gods-eye-view/0.1 (+https://github.com/bilawalsidhu/gods-eye-view)',
  Referer: 'https://github.com/bilawalsidhu/gods-eye-view',
});

/** Absolute policy maximum is one request per second; 1.1 s absorbs jitter. */
const NOMINATIM_MIN_SPACING_MS = 1100;

/** Requests allowed to wait for their turn; past this, refuse at once. */
export const NOMINATIM_MAX_PENDING = 4;

/** A queued request older than this has no reader left; drop it unsent. */
const NOMINATIM_MAX_WAIT_MS = 10_000;

/** Default public requests per install per UTC day, outlines and search together. */
const NOMINATIM_DEFAULT_DAILY_CAP = 50;

/**
 * Pause after a refusal without Retry-After. A Retry-After from the server is
 * honoured in full, however long: no local maximum may cause an earlier retry.
 */
const DEFAULT_BACKOFF_MS = 60_000;
/** A 403 from the public instance means this identity is blocked: stop longer. */
const BLOCKED_BACKOFF_MS = 3_600_000;
/** Pause after a server error or a failed retry. */
const OUTAGE_BACKOFF_MS = 30_000;
/** How old an unfinished dispatch must be before the next lock owner reclaims it. */
const DISPATCH_RECLAIM_MS = 10 * 60_000;

/**
 * How long a store may wait for another process to release the state lock.
 * The wait is a timer between attempts, never a block inside SQLite, so the
 * process keeps serving requests while it waits. A peer can be descheduled
 * while it holds the lock, so this is far longer than a normal hold, and still
 * inside one request's 10 s patience.
 */
const LOCK_WAIT_MS = 5000;
/** Pause between lock attempts. */
const LOCK_POLL_MS = 25;

/** Another writer holds the lock: SQLITE_BUSY (5) or SQLITE_LOCKED (6). */
function isLockBusy(error) {
  if (error?.code !== 'ERR_SQLITE_ERROR') return false;
  return error.errcode === 5 || error.errcode === 6;
}

/**
 * The wait ended because the caller gave up, not because the lock or the state
 * was unusable. `dispatch()` reports this as `abandoned`, not `unavailable`.
 */
function lockWaitAbandoned() {
  return Object.assign(new Error('Nominatim state lock wait abandoned'), {
    abandoned: true,
  });
}

/** Pause between lock attempts, ending early when `signal` aborts. */
function lockPause(ms, signal) {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Take the write lock, waiting out a busy peer. Each attempt fails at once
 * inside SQLite (timeout 0) and the pause between attempts is a timer, so no
 * request, timer or socket in this process is held up. The wait stops as soon
 * as the caller aborts or its deadline passes, so a search nobody waits for
 * does not hold the queue. A lock still busy at `waitMs` throws, and the caller
 * answers `unavailable`.
 */
async function acquireLock(
  database,
  waitMs,
  { signal = null, clock = Date.now, latestStartAt = Infinity } = {},
) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (signal?.aborted || clock() > latestStartAt) throw lockWaitAbandoned();
    try {
      database.exec('BEGIN IMMEDIATE');
      return;
    } catch (error) {
      if (!isLockBusy(error) || Date.now() >= deadline) throw error;
      const pauseMs = Math.min(
        LOCK_POLL_MS,
        Math.max(1, deadline - Date.now()),
      );
      await lockPause(pauseMs, signal);
    }
  }
}

const DISABLED_VALUES = new Set(['', 'off', 'none', 'disabled', '0']);

/**
 * node:sqlite, loaded on first public-instance use. Node 24 still flags it
 * experimental and prints that once per process; only that one warning is
 * dropped, and only while the module loads.
 */
let sqlite = null;
function sqliteModule() {
  if (sqlite) return sqlite;
  const emitWarning = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    if (type === 'ExperimentalWarning' && /SQLite/.test(String(warning)))
      return;
    return emitWarning.call(this, warning, ...rest);
  };
  try {
    sqlite = process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
  return sqlite;
}

/**
 * Read the search endpoint setting.
 *
 * Unset, empty or `off` disables every Nominatim request. An explicit endpoint
 * must be an http(s) URL
 * without credentials, query or fragment; a bare host gets `/search`. A value
 * that is not usable disables the service rather than falling back to the
 * public instance.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {{endpoint: string|null, isPublic: boolean, dailyCap: number, invalid?: boolean}}
 */
export function resolveNominatimSettings(env = process.env) {
  const dailyCap = parseDailyCap(env.NOMINATIM_DAILY_CAP);
  const raw = env.NOMINATIM_URL;
  if (raw === undefined) return { endpoint: null, isPublic: false, dailyCap };
  const value = String(raw).trim();
  if (DISABLED_VALUES.has(value.toLowerCase()))
    return { endpoint: null, isPublic: false, dailyCap };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { endpoint: null, isPublic: false, dailyCap, invalid: true };
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return { endpoint: null, isPublic: false, dailyCap, invalid: true };
  const publicHost =
    url.hostname.toLowerCase().replace(/\.$/, '') === PUBLIC_NOMINATIM_HOST;
  if (publicHost && url.protocol !== 'https:')
    return { endpoint: null, isPublic: false, dailyCap, invalid: true };
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/search';
  return {
    endpoint: url.href.replace(/\/$/, ''),
    // A trailing DNS dot names the same host.
    isPublic: publicHost,
    dailyCap,
  };
}

function parseDailyCap(raw) {
  if (raw === undefined || String(raw).trim() === '')
    return NOMINATIM_DEFAULT_DAILY_CAP;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : NOMINATIM_DEFAULT_DAILY_CAP;
}

function gateError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

const HTTP_MONTHS = Object.freeze([
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]);
const HTTP_WEEKDAYS = Object.freeze([
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
]);
const HTTP_WEEKDAYS_LONG = Object.freeze([
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]);

/** Strict RFC 9110 HTTP-date, including the two obsolete recipient formats. */
function parseHttpDate(raw, now) {
  let match = raw.match(
    /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/,
  );
  let weekday, day, month, year, hour, minute, second;
  if (match) {
    [, weekday, day, month, year, hour, minute, second] = match;
    weekday = HTTP_WEEKDAYS.indexOf(weekday);
  } else {
    match = raw.match(
      /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/,
    );
    if (match) {
      [, weekday, day, month, year, hour, minute, second] = match;
      weekday = HTTP_WEEKDAYS_LONG.indexOf(weekday);
      const currentYear = new Date(now).getUTCFullYear();
      if (!Number.isFinite(currentYear)) return null;
      year = Math.floor(currentYear / 100) * 100 + Number(year);
      if (year > currentYear + 50) year -= 100;
    } else {
      match = raw.match(
        /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([ \d]\d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/,
      );
      if (!match) return null;
      [, weekday, month, day, hour, minute, second, year] = match;
      weekday = HTTP_WEEKDAYS.indexOf(weekday);
    }
  }
  day = Number(day);
  month = HTTP_MONTHS.indexOf(month);
  year = Number(year);
  hour = Number(hour);
  minute = Number(minute);
  second = Number(second);
  if (
    weekday < 0 ||
    month < 0 ||
    year < 1601 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return null;
  const at = Date.UTC(year, month, day, hour, minute, second);
  const date = new Date(at);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second &&
    date.getUTCDay() === weekday
    ? at
    : null;
}

/** Seconds or an HTTP date → milliseconds from now, or null. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    const milliseconds = seconds * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : null;
  }
  // Numeric-looking but invalid delay-seconds must not be reinterpreted as a date.
  if (/^[+-]?(?:\d|\.\d)/.test(raw)) return null;
  const at = parseHttpDate(raw, now);
  return at === null ? null : Math.max(0, at - now);
}

/** UTC calendar day, the unit of the daily cap. */
function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Public-service state shared by every process using the same file: today's
 * request count, the next reserved start, and any pause the server asked for.
 *
 * Every change is a read-modify-write under an OS-owned SQLite transaction,
 * and the JSON file is replaced atomically, so two dev servers sharing a
 * checkout add to one count instead of overwriting each other. A lock another
 * process holds is waited out with timers, so `dispatch`, `increment` and
 * `pauseUntil` are async and never hold the event loop. A process exit
 * releases only that process's transaction; there is no stale path to delete
 * and therefore no stale reclaimer that can remove a successor's live lock.
 * Memory keeps the highest values this process has seen, so a failed or
 * unreadable file never lowers the count or shortens a pause; a persistence
 * failure is reported once and in `status()`.
 */
export function createGateStateStore({
  file = null,
  lockWaitMs = LOCK_WAIT_MS,
  onError = (error) =>
    console.warn(
      `[Nominatim] could not persist usage state: ${error?.message || error}`,
    ),
} = {}) {
  let memory = { day: '', count: 0, pausedUntil: 0, nextStartAt: 0 };
  let lastError = null;

  const report = (error) => {
    if (!lastError) onError(error);
    lastError = error;
  };

  const pauseMarkerPrefix = file ? `${path.basename(file)}.pause.` : null;
  const dispatchMarkerPrefix = file ? `${path.basename(file)}.dispatch.` : null;

  // A crash or persistence failure during dispatch must never reopen admission
  // using an older timestamp. A dispatch removes its own marker after
  // persisting the post-invocation deadline. A marker is only ever seen under
  // the lock after its owner left the lock, so one that names a start older
  // than DISPATCH_RECLAIM_MS (far beyond any request's timeout) is reclaimed
  // by the next lock owner, which restarts spacing from its own clock.
  function pendingDispatches({ strict = false } = {}) {
    if (!file) return [];
    try {
      return fs
        .readdirSync(path.dirname(file))
        .filter((name) => name.startsWith(dispatchMarkerPrefix));
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      report(error);
      if (strict) throw error;
      return [];
    }
  }

  /**
   * Under the lock: remove dispatch markers whose start is older than
   * DISPATCH_RECLAIM_MS and report whether any were. Any other marker (newer,
   * or naming no start) still refuses admission.
   */
  function reclaimDispatches(at) {
    const names = pendingDispatches({ strict: true });
    for (const name of names) {
      const since = /^since-(\d+)$/.exec(
        name.slice(dispatchMarkerPrefix.length).split('.', 1)[0],
      );
      const started = since ? Number(since[1]) : NaN;
      if (!Number.isSafeInteger(started) || at - started < DISPATCH_RECLAIM_MS)
        throw new Error('unfinished durable Nominatim dispatch');
    }
    for (const name of names)
      fs.unlinkSync(path.join(path.dirname(file), name));
    return names.length > 0;
  }

  /**
   * A refusal must remain visible even while another process owns the SQLite
   * transaction. Immutable marker names make that write atomic and monotonic:
   * concurrent writers cannot shorten one another's pause, and the next lock
   * owner folds every marker into the normal JSON state.
   */
  function pendingPauses({ strict = false } = {}) {
    if (!file) return [];
    let names;
    try {
      names = fs.readdirSync(path.dirname(file));
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      report(error);
      if (strict) throw error;
      return [];
    }
    const pauses = [];
    for (const name of names) {
      if (!name.startsWith(pauseMarkerPrefix)) continue;
      const encoded = name.slice(pauseMarkerPrefix.length).split('.', 1)[0];
      if (!/^\d+$/.test(encoded)) continue;
      const pausedUntil = Number(encoded);
      if (!Number.isSafeInteger(pausedUntil)) {
        const error = new Error('invalid durable Nominatim pause marker');
        report(error);
        if (strict) throw error;
        continue;
      }
      pauses.push({
        path: path.join(path.dirname(file), name),
        pausedUntil,
      });
    }
    return pauses;
  }

  function markPause(at) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const pausedUntil = Math.ceil(at);
    const marker = `${file}.pause.${pausedUntil}.${process.pid}.${process.hrtime.bigint()}`;
    fs.writeFileSync(marker, '', { flag: 'wx' });
    return pausedUntil;
  }

  function clearPersistedPauses(pausedUntil) {
    for (const marker of pendingPauses()) {
      if (marker.pausedUntil > pausedUntil) continue;
      try {
        fs.unlinkSync(marker.path);
      } catch (error) {
        if (error?.code !== 'ENOENT') report(error);
      }
    }
  }

  const merge = (a, b) => ({
    day: a.day >= b.day ? a.day : b.day,
    count:
      a.day === b.day
        ? Math.max(a.count, b.count)
        : a.day > b.day
          ? a.count
          : b.count,
    pausedUntil: Math.max(a.pausedUntil || 0, b.pausedUntil || 0),
    nextStartAt: Math.max(a.nextStartAt || 0, b.nextStartAt || 0),
  });

  const parseState = (parsed) => {
    const validDay =
      parsed?.day === '' ||
      (typeof parsed?.day === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.day) &&
        new Date(`${parsed.day}T00:00:00.000Z`)
          .toISOString()
          .startsWith(parsed.day));
    const validCount =
      Number.isInteger(parsed?.count) &&
      parsed.count >= 0 &&
      (parsed.day !== '' || parsed.count === 0);
    const validPausedUntil =
      Number.isFinite(parsed?.pausedUntil) && parsed.pausedUntil >= 0;
    // nextStartAt was added after the original state format. Its absence is
    // the one supported migration; a present value must still be trustworthy.
    const validNextStartAt =
      parsed?.nextStartAt === undefined ||
      (Number.isFinite(parsed.nextStartAt) && parsed.nextStartAt >= 0);
    if (
      !parsed ||
      Array.isArray(parsed) ||
      typeof parsed !== 'object' ||
      !validDay ||
      !validCount ||
      !validPausedUntil ||
      !validNextStartAt
    )
      throw new Error('invalid durable Nominatim usage state');
    return {
      day: parsed.day,
      count: parsed.count,
      pausedUntil: parsed.pausedUntil,
      nextStartAt: parsed.nextStartAt ?? 0,
    };
  };

  function readDisk({ strict = false } = {}) {
    if (!file) {
      if (strict)
        throw new Error('no durable Nominatim usage state is configured');
      return null;
    }
    try {
      return parseState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      report(error);
      if (strict) throw error;
      return null;
    }
  }

  function current() {
    const disk = readDisk();
    if (disk) memory = merge(memory, disk);
    const pending = pendingPauses();
    if (pending.length)
      memory = merge(memory, {
        ...memory,
        pausedUntil: Math.max(...pending.map((item) => item.pausedUntil)),
      });
    return memory;
  }

  async function withLock(work, options = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const waitMs = Number.isFinite(lockWaitMs)
      ? Math.max(0, Math.floor(lockWaitMs))
      : LOCK_WAIT_MS;
    // SQLite gets no busy timeout of its own: that wait would hold this thread.
    // The lock is polled with timers instead, so the process stays responsive.
    const database = new (sqliteModule().DatabaseSync)(`${file}.lock.sqlite`, {
      timeout: 0,
    });
    let transactionOpen = false;
    try {
      await acquireLock(database, waitMs, options);
      transactionOpen = true;
      const result = work();
      database.exec('COMMIT');
      transactionOpen = false;
      return result;
    } catch (error) {
      if (transactionOpen) {
        try {
          database.exec('ROLLBACK');
        } catch {
          // Closing the connection below still releases this owner's lock.
        }
      }
      throw error;
    } finally {
      try {
        database.close();
      } catch {
        // The transaction has already been committed or rolled back. Closing
        // is best effort during exceptional teardown and never removes a lock.
      }
    }
  }

  function writeDisk(next) {
    const temp = `${file}.${process.pid}.${process.hrtime.bigint()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(next));
      fs.renameSync(temp, file);
    } finally {
      try {
        fs.unlinkSync(temp);
      } catch (error) {
        if (error?.code !== 'ENOENT') report(error);
      }
    }
  }

  /** Apply `change` to the freshest state and persist it atomically. */
  async function update(change) {
    if (!file) {
      memory = merge(memory, change(memory));
      return memory;
    }
    try {
      await withLock(() => {
        const next = merge(memory, change(current()));
        writeDisk(next);
        memory = next;
        clearPersistedPauses(next.pausedUntil);
        lastError = null;
      });
    } catch (error) {
      report(error);
      memory = merge(memory, change(memory));
    }
    return memory;
  }

  return {
    count(day) {
      const state = current();
      return state.day === day ? state.count : 0;
    },
    async increment(day) {
      const next = await update((state) => ({
        day,
        count: state.day === day ? state.count + 1 : 1,
        pausedUntil: state.pausedUntil,
        nextStartAt: state.nextStartAt,
      }));
      return next.count;
    },
    async dispatch(
      day,
      {
        clock,
        dailyCap,
        minSpacingMs,
        latestStartAt = Infinity,
        signal = null,
      },
      start,
    ) {
      if (!file) {
        const error = new Error(
          'no durable Nominatim usage state is configured',
        );
        report(error);
        return { status: 'unavailable', error };
      }
      let value;
      try {
        let result;
        // The wait must end when this caller is gone or out of time, so it
        // polls the same signal and deadline the dispatch re-checks.
        const lockOptions = { signal, clock, latestStartAt };
        await withLock(() => {
          const reclaimed = reclaimDispatches(clock());
          const disk = readDisk({ strict: true });
          if (disk) memory = merge(memory, disk);
          const pauses = pendingPauses({ strict: true });
          const state = merge(memory, {
            ...memory,
            pausedUntil: Math.max(
              memory.pausedUntil,
              ...pauses.map((p) => p.pausedUntil),
            ),
          });
          const at = clock();
          if (reclaimed) {
            state.nextStartAt = Math.max(state.nextStartAt, at + minSpacingMs);
            writeDisk(state);
            memory = state;
          }
          // The wait for the lock can outlast the caller's patience, so check
          // the abort and the deadline again now that nothing else can start
          // this request. No await follows before `start()`, so an abort cannot
          // slip in after this check.
          if (signal?.aborted || at > latestStartAt) {
            result = { status: 'abandoned' };
            return;
          }
          if (state.pausedUntil > at) {
            result = { status: 'paused', retryAfterMs: state.pausedUntil - at };
            return;
          }
          const count = state.day === day ? state.count : 0;
          if (count >= dailyCap) {
            result = { status: 'cap' };
            return;
          }
          if (state.nextStartAt > at) {
            result =
              state.nextStartAt > latestStartAt
                ? { status: 'abandoned' }
                : { status: 'wait', waitMs: state.nextStartAt - at };
            return;
          }
          const marker = `${file}.dispatch.since-${at}.${process.pid}.${process.hrtime.bigint()}`;
          fs.writeFileSync(marker, '', { flag: 'wx' });
          const next = {
            day,
            count: count + 1,
            pausedUntil: state.pausedUntil,
            nextStartAt: at + minSpacingMs,
          };
          writeDisk(next);
          memory = next;
          const latePause = Math.max(
            next.pausedUntil,
            ...pendingPauses({ strict: true }).map((p) => p.pausedUntil),
          );
          if (clock() > latestStartAt) result = { status: 'abandoned' };
          else if (latePause > clock())
            result = { status: 'paused', retryAfterMs: latePause - clock() };
          else {
            // Invoke, but never await, the transport while still owning the lock.
            try {
              value = start();
            } catch (error) {
              value = Promise.reject(error);
            }
            result = { status: 'started', value };
          }
          const after = {
            ...next,
            pausedUntil: latePause,
            nextStartAt: Math.max(next.nextStartAt, clock() + minSpacingMs),
          };
          writeDisk(after);
          memory = after;
          fs.unlinkSync(marker);
          clearPersistedPauses(after.pausedUntil);
          lastError = null;
        }, lockOptions);
        return result;
      } catch (error) {
        // The caller aborts its transport on admission failure. Observe a started
        // promise even when persistence failed, without masking the store error.
        if (value?.then) Promise.resolve(value).catch(() => {});
        // A wait the caller gave up on is not a state failure, so it is not
        // reported as one. The caller hears `abandoned`.
        if (error?.abandoned) return { status: 'abandoned' };
        report(error);
        return { status: 'unavailable', error };
      }
    },
    pausedUntil() {
      return current().pausedUntil || 0;
    },
    async pauseUntil(at) {
      if (file) {
        try {
          at = markPause(at);
        } catch (error) {
          report(error);
        }
      }
      await update((state) => ({ ...state, pausedUntil: at }));
    },
    status: () => {
      const dispatchPending = pendingDispatches().length > 0;
      return {
        file,
        durable: Boolean(file),
        persisted: Boolean(file) && !lastError && !dispatchPending,
        dispatchPending,
        error: lastError
          ? String(lastError.message || lastError)
          : dispatchPending
            ? 'unfinished durable Nominatim dispatch'
            : null,
      };
    },
  };
}

/**
 * Construct a gate. `settings` may be a function so the environment is read
 * after the dev server loads `.env`.
 *
 * @param {object} [options]
 * @param {(() => object)|object} [options.settings]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {ReturnType<typeof createGateStateStore>} [options.usage]
 */
export function createNominatimGate({
  settings = () => resolveNominatimSettings(),
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  usage = createGateStateStore(),
  minSpacingMs = NOMINATIM_MIN_SPACING_MS,
  maxPending = NOMINATIM_MAX_PENDING,
  maxWaitMs = NOMINATIM_MAX_WAIT_MS,
  timeoutMs = 9000,
} = {}) {
  let queue = Promise.resolve();
  let pending = 0;
  const pausedUntilByEndpoint = new Map();
  let upstreamRequests = 0;
  let usageStore = usage;

  const current = () =>
    typeof settings === 'function' ? settings() : settings;

  /**
   * Pause until `ms` from now. The public service's pause is also written to
   * the shared state so a restart or a second process honours it.
   */
  function pause(ms, config) {
    const until = now() + Math.max(0, ms);
    const key = String(config?.endpoint || '');
    if (until > (pausedUntilByEndpoint.get(key) || 0))
      pausedUntilByEndpoint.set(key, until);
    // `markPause` already wrote the pause marker synchronously, so the caller
    // need not wait for the durable consolidation. The store reports its own
    // errors through `onError`, so this promise cannot reject.
    if (config?.isPublic) void usageStore.pauseUntil(until);
  }

  function pauseEnd(config) {
    const endpointPause =
      pausedUntilByEndpoint.get(String(config?.endpoint || '')) || 0;
    return config?.isPublic
      ? Math.max(endpointPause, usageStore.pausedUntil())
      : endpointPause;
  }

  function pausedError(config) {
    return gateError('NOMINATIM_PAUSED', 'Place service is pausing', {
      retryAfterMs: Math.max(0, pauseEnd(config) - now()),
    });
  }

  function admissionError(config) {
    if (!config.endpoint)
      return gateError('NOMINATIM_DISABLED', 'Place service is not configured');
    if (now() < pauseEnd(config)) return pausedError(config);
    return null;
  }

  /** One upstream request; classifies refusals and pauses the gate. */
  async function send(url, config, maxBytes, signal, queuedAt) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    // One deadline covers the headers AND the body: a server that answers its
    // headers and then stalls must not hold the shared queue.
    let timer;
    const start = () => {
      upstreamRequests += 1;
      timer = setTimeout(() => controller.abort(), timeoutMs);
      return fetchImpl(url, {
        headers: NOMINATIM_HEADERS,
        redirect: 'error',
        signal: controller.signal,
      });
    };
    try {
      return await exchange(
        config,
        maxBytes,
        signal,
        controller.signal,
        queuedAt,
        start,
      );
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async function exchange(
    config,
    maxBytes,
    signal,
    requestSignal,
    queuedAt,
    start,
  ) {
    const turn = await takeTurn(config, queuedAt, signal, start);
    let response;
    try {
      response = await turn.value;
    } catch (cause) {
      if (signal?.aborted) throw gateError('NOMINATIM_ABANDONED', 'Abandoned');
      throw gateError('NOMINATIM_TRANSPORT', 'Place service unreachable', {
        cause,
        transport: true,
      });
    }
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {});
      const status = response.status;
      const retryAfter = parseRetryAfter(
        response.headers?.get?.('retry-after'),
        now(),
      );
      if (status === 429 || status === 503) {
        pause(retryAfter ?? DEFAULT_BACKOFF_MS, config);
        throw gateError('NOMINATIM_REFUSED', 'Place service asked to wait', {
          status,
          retryAfterMs: Math.max(0, pauseEnd(config) - now()),
        });
      }
      if (status === 403 || status === 418) {
        pause(retryAfter ?? BLOCKED_BACKOFF_MS, config);
        throw gateError('NOMINATIM_REFUSED', 'Place service refused', {
          status,
          retryAfterMs: Math.max(0, pauseEnd(config) - now()),
        });
      }
      if (status >= 500) pause(retryAfter ?? OUTAGE_BACKOFF_MS, config);
      throw gateError('NOMINATIM_UPSTREAM', `Upstream returned ${status}`, {
        status,
      });
    }
    try {
      return await readResponseJsonCapped(response, maxBytes, requestSignal);
    } catch (cause) {
      if (cause?.code === 'RESPONSE_TOO_LARGE')
        throw gateError('NOMINATIM_TOO_LARGE', 'Place answer too large');
      if (signal?.aborted) throw gateError('NOMINATIM_ABANDONED', 'Abandoned');
      throw gateError('NOMINATIM_TRANSPORT', 'Place answer unreadable', {
        cause,
        transport: true,
      });
    }
  }

  /** Revalidate public dispatch under shared ownership after every wake. */
  async function takeTurn(config, queuedAt, signal, start) {
    while (true) {
      if (signal?.aborted || now() - queuedAt > maxWaitMs)
        throw gateError('NOMINATIM_ABANDONED', 'Place search was abandoned');
      const refused = admissionError(config);
      if (refused) throw refused;
      // An operator-selected endpoint is not governed by the public instance's
      // shared budget, pacing, or durable-state requirement.
      if (!config.isPublic) {
        try {
          return { value: start() };
        } catch (error) {
          return { value: Promise.reject(error) };
        }
      }
      const reserved = await usageStore.dispatch(
        utcDay(now()),
        {
          clock: now,
          dailyCap: config.dailyCap,
          minSpacingMs,
          latestStartAt: queuedAt + maxWaitMs,
          signal,
        },
        start,
      );
      if (reserved.status === 'unavailable')
        throw gateError(
          'NOMINATIM_STATE_UNAVAILABLE',
          'Public place service usage state is unavailable',
          { cause: reserved.error },
        );
      if (reserved.status === 'cap')
        throw gateError(
          'NOMINATIM_DAILY_CAP',
          'Daily place lookup allowance is used',
        );
      if (reserved.status === 'paused')
        throw gateError('NOMINATIM_PAUSED', 'Place service is pausing', {
          retryAfterMs: reserved.retryAfterMs,
        });
      if (reserved.status === 'abandoned')
        throw gateError('NOMINATIM_ABANDONED', 'Place search was abandoned');
      if (reserved.status === 'started') return reserved;
      if (reserved.status === 'wait') await sleep(reserved.waitMs);
    }
  }

  /**
   * Queue one JSON request for `buildUrl(endpoint)`. At most one retry, and
   * only after a transport failure; a failed retry pauses the gate.
   *
   * @param {(endpoint: string) => string} buildUrl
   * @param {{signal?: AbortSignal, maxBytes?: number}} [options]
   */
  function requestJson(buildUrl, { signal, maxBytes = 2 * 1024 * 1024 } = {}) {
    const config = current();
    const refused = admissionError(config);
    if (refused) return Promise.reject(refused);
    if (signal?.aborted)
      return Promise.reject(
        gateError('NOMINATIM_ABANDONED', 'Place search was abandoned'),
      );
    if (pending >= maxPending)
      return Promise.reject(
        gateError('NOMINATIM_QUEUE_FULL', 'Place search queue is full'),
      );
    pending += 1;
    const queuedAt = now();
    const url = buildUrl(config.endpoint);
    const task = queue.then(async () => {
      try {
        try {
          return await send(url, config, maxBytes, signal, queuedAt);
        } catch (error) {
          if (!error?.transport) throw error;
          try {
            return await send(url, config, maxBytes, signal, now());
          } catch (retryError) {
            if (retryError?.transport) pause(OUTAGE_BACKOFF_MS, config);
            throw retryError;
          }
        }
      } finally {
        pending -= 1;
      }
    });
    queue = task.catch(() => null);
    return task;
  }

  return {
    requestJson,
    settings: current,
    /** Share public admission, daily count and pauses through one install's file. */
    persistUsage(file) {
      usageStore = createGateStateStore({ file });
    },
    stats: () => ({
      upstreamRequests,
      pending,
      pausedForMs: Math.max(0, pauseEnd(current()) - now()),
      usedToday: usageStore.count(utcDay(now())),
      persistence: usageStore.status?.() || null,
    }),
  };
}

let sharedGate = createNominatimGate();

/** The process-wide gate: search and outlines share one budget and pacer. */
export function sharedNominatimGate() {
  return sharedGate;
}

/** Replace the process-wide gate (tests, embedders with their own transport). */
export function setSharedNominatimGate(gate) {
  sharedGate = gate || createNominatimGate();
  return sharedGate;
}

/** Codes that mean "not now" rather than "no such place". */
export function isNominatimBusy(error) {
  return [
    'NOMINATIM_QUEUE_FULL',
    'NOMINATIM_ABANDONED',
    'NOMINATIM_PAUSED',
    'NOMINATIM_REFUSED',
    'NOMINATIM_DAILY_CAP',
  ].includes(error?.code);
}
