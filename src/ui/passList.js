/**
 * A passes run laid out as a list (`layout: 'passList'`): Satellite overhead
 * pass, a row per pass, or Imaging passes, a row per satellite. Which pass
 * its card shows and the facts it lists, in the page language. Each pass is
 * an evidence item with a `window` and a `pass` (coreWorkflows.js);
 * RunPassList.vue draws them.
 */
import {
  formatDate,
  formatNumber,
  formatTimeZone,
  msg,
  t,
  tn,
} from '../i18n/index.js';
import { formatRunTime, formatZonedRunTime } from '../workflows/runText.js';
import { durationText } from './contextTime.js';

/**
 * The run's passes of one section ('upcoming', soonest first, or 'recent',
 * newest first), each with its evidence index.
 * @returns {Array<{item: object, index: number}>}
 */
export function passEntries(run, section = 'upcoming') {
  const entries = [];
  (run?.evidence ?? []).forEach((item, index) => {
    if (item?.section === section && item.window && item.pass)
      entries.push({ item, index });
  });
  return entries;
}

/**
 * Whether the list has a row per satellite (Imaging passes): each pass
 * then says how many the satellite has in the window.
 */
export const perSatellite = (entries) =>
  entries.some(({ item }) => Number.isFinite(item.pass.passes));

/**
 * Whether a pass can image the place: judged by what it images, in its
 * swath or reach (not at the edge of reach, nor in the dark).
 */
export function imagesIt(item) {
  const coverage = item.pass.imaging?.coverage;
  return (
    Boolean(item.pass.imaging) &&
    (!coverage || /^(swath|reach)$/.test(coverage))
  );
}

/** A row's figure: how far the ground track passes, or how high it gets. */
export function passFigure(item) {
  return item.pass.imaging
    ? t('{n} km', { n: formatNumber(Math.round(item.pass.imaging.km)) })
    : t('{n}°', { n: formatNumber(Math.round(item.pass.maxDeg)) });
}

/** What Imaging passes can group its satellites by (an item's `groups`). */
export const GROUP_KEYS = ['constellation', 'operator', 'type'];

/**
 * A section's entries grouped by `key` of their `groups`: a group per value,
 * each led by its first pass not over at `nowMs` (else its first, `over`),
 * groups with a pass still to come first, each part in the order its leads
 * have in the section; entries without a value form the last group,
 * `name: null` (Others). Entries keep their order in a group.
 * @returns {Array<{name: string|null, entries: Array, lead: object, over: boolean}>}
 */
export function groupPasses(entries, key, nowMs) {
  const byName = new Map();
  for (const entry of entries) {
    const name = entry.item.groups?.[key] || null;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(entry);
  }
  const groups = [...byName].map(([name, list]) => {
    const next = list.find(({ item }) => Date.parse(item.window.to) >= nowMs);
    return { name, entries: list, lead: next ?? list[0], over: !next };
  });
  const at = (group) => entries.indexOf(group.lead);
  return groups.sort(
    (a, b) =>
      (a.name === null) - (b.name === null) || a.over - b.over || at(a) - at(b),
  );
}

// Sensor types as the bundled pack spells them (an item's `groups.type`), in
// words each language has; another shows as it is.
const SENSOR_TYPES = {
  multispectral: msg('Multispectral'),
  SAR: msg('SAR'),
  'multispectral / thermal': msg('Multispectral and thermal'),
  optical: msg('Optical'),
  hyperspectral: msg('Hyperspectral'),
  'multispectral / hyperspectral': msg('Multispectral and hyperspectral'),
  'thermal / low-light': msg('Thermal and low-light'),
};

/** A group's heading: its name, a sensor type in the reader's words. */
export const groupLabel = (key, name) =>
  key === 'type' && Object.hasOwn(SENSOR_TYPES, name)
    ? t(SENSOR_TYPES[name])
    : name;

/**
 * Where the moving "now" label's centre goes on the scale, in px from its
 * inline start: on the now line at `pct`% of `width`, kept `gap` px clear of
 * the two end labels by the widths measured (`start`, `end`, its own
 * `label`); centred when there is no room. Null before anything is measured.
 * @param {number} pct
 * @param {?{width: number, start: number, end: number, label: number}} size
 * @returns {?number}
 */
export function nowLabelLeft(pct, size, gap = 6) {
  if (!(size?.width > 0 && size.label > 0)) return null;
  const min = size.start + gap + size.label / 2;
  const max = size.width - size.end - gap - size.label / 2;
  if (min > max) return size.width / 2;
  return Math.min(max, Math.max(min, (pct / 100) * size.width));
}

/** The time a satellite's row shows, sorts and is grouped by. */
export const satelliteTime = (item) => item.time ?? item.window.from;

/** "3 passes", in the page language. */
export const passCountText = (n) =>
  tn(n, '{count} pass', '{count} passes', { count: formatNumber(n) });

/**
 * A satellite's row under its name: when, how far (or how high) and, with
 * more than one, how many passes it has in the window.
 */
export function satelliteLine(item) {
  const parts = [passClock(satelliteTime(item)), passFigure(item)];
  const { passes } = item.pass;
  if (passes > 1) parts.push(passCountText(passes));
  return parts.join(' · ');
}

/**
 * A point of a window's bar from the run's time `nowMs`: that time ("7:32
 * PM", not "now": a run opened again later ran then), "-24 h" or "+24 h".
 */
export function scaleMark(ms, nowMs) {
  if (Math.abs(ms - nowMs) < 60_000)
    return passClock(new Date(ms).toISOString());
  const n = formatNumber(Math.round(Math.abs(ms - nowMs) / 360_000) / 10);
  return ms < nowMs ? t('-{n} h', { n }) : t('+{n} h', { n });
}

/**
 * The evidence index of the pass the card shows at `now`: the picked one
 * (a row's click), else the first not yet over, else null (all are over).
 */
export function cardPassIndex(entries, now, picked) {
  if (picked != null && entries.some((entry) => entry.index === picked))
    return picked;
  const next = entries.find(({ item }) => Date.parse(item.window.to) >= now);
  return next ? next.index : null;
}

/**
 * The stretch of time the window's bar shows, in ms: the searched window, or
 * up to the last listed pass's set when the list is capped, so an empty
 * stretch never suggests there are no more passes.
 * @returns {{fromMs: number, toMs: number}}
 */
export function windowSpan(run, entries) {
  const window = run?.data?.window;
  const sets = entries.map(({ item }) => Date.parse(item.window.to));
  const fromMs = window
    ? Date.parse(window.from)
    : Math.min(...entries.map(({ item }) => Date.parse(item.window.from)));
  const toMs =
    run?.data?.capped || !window ? Math.max(...sets) : Date.parse(window.to);
  return { fromMs, toMs };
}

const clampPercent = (value) => Math.min(100, Math.max(0, value));

/**
 * Where each pass sits on the window's bar: `start` and `width` in percent of
 * `span`, a pass from before the window starting at its edge.
 * @returns {Array<{index: number, start: number, width: number}>}
 */
export function barTicks(entries, span) {
  const length = span.toMs - span.fromMs;
  const at = (iso) =>
    clampPercent(((Date.parse(iso) - span.fromMs) / length) * 100);
  return entries.map(({ item, index }) => {
    const start = at(item.window.from);
    return { index, start, width: at(item.window.to) - start };
  });
}

/**
 * The passes by the day they rise on (or of the time `when` gives), in the
 * page's time zone (or `timeZone`), each day with its label, which names that
 * zone for the clock times under it ("Wed, Dec 9, UTC").
 * @returns {Array<{key: string, label: string, entries: Array<{item: object, index: number}>}>}
 */
export function passDays(
  entries,
  { timeZone, when = (item) => item.window.from } = {},
) {
  const days = [];
  for (const entry of entries) {
    const ms = Date.parse(when(entry.item));
    const key = formatDate(ms, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone,
    });
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      day = {
        key,
        label: formatDate(ms, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          timeZone,
          timeZoneName: 'short',
        }),
        entries: [],
      };
      days.push(day);
    }
    day.entries.push(entry);
  }
  return days;
}

/** An ISO time as the hour and minute alone, in the page's language. */
export function passClock(iso) {
  return formatDate(Date.parse(iso), { hour: '2-digit', minute: '2-digit' });
}

function lastsText(item, cut) {
  const minutes =
    (Date.parse(item.window.to) - Date.parse(item.window.from)) / 60_000;
  if (!cut) return durationText(minutes);
  return minutes >= 60
    ? t('over {n} h', { n: formatNumber(Math.floor(minutes / 60)) })
    : t('over {time}', { time: durationText(minutes) });
}

// A visible stretch that stays below this reads "low".
const LOW_DEG = 30;
// A stretch within this of rise and set is the whole pass.
const WHOLE_MS = 10_000;

/**
 * Whether and when a pass can be seen, on one line: Yes for the whole pass,
 * "From 12:58 AM · NE" when it leaves Earth's shadow late, "Until …" when it
 * goes into it early, two times for a middle stretch, each ", low" while it
 * stays under 30°. No says why: daylight all pass, or Earth's shadow.
 */
function visibleText(item) {
  const { pass } = item;
  if (!pass.visible)
    return (pass.everDark ?? pass.observerDark)
      ? t("No, in Earth's shadow")
      : t('No, daylight');
  const from = Date.parse(pass.visibleFrom);
  const to = Date.parse(pass.visibleTo);
  // A run kept from before the stretch was known.
  if (!Number.isFinite(from) || !Number.isFinite(to)) return t('Yes');
  const low =
    Number.isFinite(pass.visibleMaxDeg) && pass.visibleMaxDeg < LOW_DEG;
  const fromRise = from - Date.parse(item.window.from) <= WHOLE_MS;
  const toSet = Date.parse(pass.set) - to <= WHOLE_MS;
  if (fromRise && toSet) return low ? t('Yes, low') : t('Yes');
  if (toSet) {
    const at = {
      time: passClock(pass.visibleFrom),
      direction: t(pass.visibleFromDir),
    };
    return low
      ? t('From {time} · {direction}, low', at)
      : t('From {time} · {direction}', at);
  }
  if (fromRise) {
    const at = {
      time: passClock(pass.visibleTo),
      direction: t(pass.visibleToDir),
    };
    return low
      ? t('Until {time} · {direction}, low', at)
      : t('Until {time} · {direction}', at);
  }
  const span = {
    from: passClock(pass.visibleFrom),
    to: passClock(pass.visibleTo),
  };
  return low ? t('{from}–{to}, low', span) : t('{from}–{to}', span);
}

/**
 * The facts of a pass judged by what it can image (`pass.imaging`): when
 * it images the place, how far its ground track passes and what its sensor
 * reaches (a swath, a radar's look out to one side, a pointing angle), the
 * sun, its highest point and its sensor.
 */
function imagingFacts(item) {
  const { imaging } = item.pass;
  const field = imaging.field ?? {};
  const whole = (value) => formatNumber(Math.round(value));
  const km = whole(imaging.km);
  const sun = { deg: whole(imaging.sun) };
  // A pass at the edge of reach or in the dark only comes closest.
  const label = !imagesIt(item)
    ? t('Closest')
    : item.section === 'recent'
      ? t('Imaged it')
      : t('Images it');
  return [
    {
      key: 'images',
      label,
      value: formatZonedRunTime(imaging.closest),
    },
    {
      key: 'track',
      label: t('Ground track'),
      // A radar looks out to one side, even where that ring is its swath.
      value:
        field.inner_km > 0
          ? t('{km} km away · looks {inner}–{outer} km out', {
              km,
              inner: whole(field.inner_km),
              outer: whole(field.outer_km),
            })
          : field.kind === 'swath'
            ? t('{km} km away · swath reaches {reach} km', {
                km,
                reach: whole(field.outer_km),
              })
            : t('{km} km away · {deg}° off nadir', {
                km,
                deg: whole(imaging.offNadir),
              }),
    },
    {
      key: 'sun',
      label: t('Sun'),
      value: imaging.daylight
        ? t('{deg}° · daylight', sun)
        : t('{deg}° · dark', sun),
    },
    {
      key: 'highest',
      label: t('Highest'),
      value: t('{n}°', { n: whole(item.pass.maxDeg) }),
    },
    { key: 'sensor', label: t('Sensor'), value: imaging.sensor },
  ];
}

/**
 * The card's facts for one pass: Rises, Highest, Sets, Lasts, Visible, each
 * `{key, label, value}` (a pass judged by what it can image has its own). A
 * pass up since before the searched `window` (`{from, to}`, ISO) rises
 * "before" its start; one still up at its end sets "after" it, and lasts
 * "over" what the window holds. Rises has the `zone` of them all, for its label:
 * beside its time and direction it does not fit on a line.
 */
export function passFacts(item, window) {
  if (item.pass.imaging) return imagingFacts(item);
  const { pass } = item;
  const cut = pass.before || pass.after;
  return [
    {
      key: 'rises',
      label: t('Rises'),
      zone: formatTimeZone(
        Date.parse(pass.before ? window.from : item.window.from),
      ),
      value: pass.before
        ? t('before {time}', { time: formatRunTime(window.from) })
        : t('{time} · {direction}', {
            time: formatRunTime(item.window.from),
            direction: t(pass.riseDir),
          }),
    },
    {
      key: 'highest',
      label: t('Highest'),
      value: t('{deg}° · {time}', {
        deg: formatNumber(Math.round(pass.maxDeg)),
        time: passClock(pass.peak),
      }),
    },
    {
      key: 'sets',
      label: t('Sets'),
      value: pass.after
        ? t('after {time}', { time: formatRunTime(window.to) })
        : t('{time} · {direction}', {
            time: passClock(item.window.to),
            direction: t(pass.setDir),
          }),
    },
    { key: 'lasts', label: t('Lasts'), value: lastsText(item, cut) },
    // Imaging passes does not say whether a pass can be seen.
    ...(pass.visible == null
      ? []
      : [{ key: 'visible', label: t('Visible'), value: visibleText(item) }]),
  ];
}
