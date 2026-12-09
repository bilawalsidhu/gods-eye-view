/**
 * A passes run laid out as a list (`layout: 'passList'`, Next satellite
 * pass): which pass its card shows and the facts it lists, in the page
 * language. Each pass is an evidence item with a `window` and a `pass`
 * (coreWorkflows.js); RunPassList.vue draws them.
 */
import { formatDate, formatNumber, t } from '../i18n/index.js';
import { formatRunTime } from '../workflows/runText.js';
import { durationText } from './contextTime.js';

/**
 * The run's passes, soonest first, each with its evidence index.
 * @returns {Array<{item: object, index: number}>}
 */
export function passEntries(run) {
  const entries = [];
  (run?.evidence ?? []).forEach((item, index) => {
    if (item?.section === 'upcoming' && item.window && item.pass)
      entries.push({ item, index });
  });
  return entries;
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

function visibleText(pass) {
  if (pass.visible) return t('Yes');
  if (!pass.observerDark) return t('No, daylight');
  return t("No, in Earth's shadow");
}

/**
 * The card's facts for one pass: Rises, Highest, Sets, Lasts, Visible, each
 * `{key, label, value}`. A pass up since before the searched `window`
 * (`{from, to}`, ISO) rises "before" its start; one still up at its end sets
 * "after" it, and lasts "over" what the window holds.
 */
export function passFacts(item, window) {
  const { pass } = item;
  const cut = pass.before || pass.after;
  return [
    {
      key: 'rises',
      label: t('Rises'),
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
    { key: 'visible', label: t('Visible'), value: visibleText(pass) },
  ];
}
