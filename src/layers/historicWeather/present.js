/**
 * Colors, labels, and click-card lines for historic weather.
 * Wind stays in knots, matching live cyclone advisories. Path length and
 * width are shown in metres. Archives stay in knots, miles, and yards.
 */
import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import { formatDistanceText } from '../../data/distanceFormat.js';
import { formatQuantity } from '../../ui/unitLabels.js';

export const TORNADO_COLORS = Object.freeze({
  unknown: '#9aa4b2',
  0: '#a8d4ff',
  1: '#7dffb3',
  2: '#ffe14a',
  3: '#ff9a3c',
  4: '#ff4d4d',
  5: '#d946ef',
});

export const CYCLONE_STOPS = Object.freeze([
  { max: 34, color: '#5eb0ff', label: msg('Tropical depression') },
  { max: 64, color: '#3dd68c', label: msg('Tropical storm') },
  { max: 83, color: '#ffe14a', label: msg('Category 1') },
  { max: 96, color: '#ffb020', label: msg('Category 2') },
  { max: 113, color: '#ff7a45', label: msg('Category 3') },
  { max: 137, color: '#ff4d6a', label: msg('Category 4') },
  { max: Infinity, color: '#c084fc', label: msg('Category 5') },
]);

export const WINTER_COLORS = Object.freeze({
  Blizzard: '#e8f4ff',
  'Ice Storm': '#7ecbff',
  'Winter Storm': '#9db4ff',
  'Heavy Snow': '#d7e6ff',
  'Lake-Effect Snow': '#6ee7ff',
});

export const DERECHO_COLOR = '#ff5ad8';

/** Hail size in inches. Breaks are quarter, golf ball, baseball, and softball. */
export const HAIL_STOPS = Object.freeze([
  { max: 1, color: '#7ec8ff', label: msg('<1 in') },
  { max: 1.75, color: '#7dffb3', label: msg('1 in') },
  { max: 2.75, color: '#ffe14a', label: msg('1.75 in') },
  { max: 4, color: '#ff9a3c', label: msg('2.75 in') },
  { max: Infinity, color: '#d946ef', label: msg('4+ in') },
]);

export const FLOOD_COLORS = Object.freeze({
  'Flash Flood': '#4ea3ff',
  Flood: '#7ec8ff',
  'Coastal Flood': '#3dd6c6',
  'Lakeshore Flood': '#6ee7ff',
  'Storm Surge/Tide': '#c084fc',
});

const MONTHS = [
  msg('January'),
  msg('February'),
  msg('March'),
  msg('April'),
  msg('May'),
  msg('June'),
  msg('July'),
  msg('August'),
  msg('September'),
  msg('October'),
  msg('November'),
  msg('December'),
];

const BASINS = {
  NA: msg('North Atlantic'),
  EP: msg('Eastern Pacific'),
  WP: msg('Western Pacific'),
  NI: msg('North Indian'),
  SI: msg('South Indian'),
  SP: msg('South Pacific'),
  SA: msg('South Atlantic'),
};

/** NCEI event names, stored in English and translated when a card or list draws. */
const STORM_TYPES = {
  'Thunderstorm Wind': msg('Thunderstorm Wind'),
  'High Wind': msg('High Wind'),
  'Marine Thunderstorm Wind': msg('Marine Thunderstorm Wind'),
  'Marine High Wind': msg('Marine High Wind'),
  Blizzard: msg('Blizzard'),
  'Ice Storm': msg('Ice Storm'),
  'Winter Storm': msg('Winter Storm'),
  'Heavy Snow': msg('Heavy Snow'),
  'Lake-Effect Snow': msg('Lake-Effect Snow'),
  'Flash Flood': msg('Flash Flood'),
  Flood: msg('Flood'),
  'Coastal Flood': msg('Coastal Flood'),
  'Lakeshore Flood': msg('Lakeshore Flood'),
  'Storm Surge/Tide': msg('Storm Surge/Tide'),
  Hail: msg('Hail'),
};

/** The name shown for a storm-report type. `fallback` is a msg() string. */
export function typeLabel(type, fallback) {
  return t(STORM_TYPES[type] || fallback);
}

const LOSS_BINS = [
  null,
  msg('under $50'),
  msg('$50 to $500'),
  msg('$500 to $5,000'),
  msg('$5,000 to $50,000'),
  msg('$50,000 to $500,000'),
  msg('$500,000 to $5 million'),
  msg('$5 million to $50 million'),
  msg('$50 million to $500 million'),
  msg('$500 million or more'),
];

export function ratingScale(date) {
  return String(date || '') >= '2007-02-01' ? 'EF' : 'F';
}

export function ratingLabel(mag, date) {
  if (!Number.isFinite(mag) || mag < 0) return t('Unknown rating');
  return `${ratingScale(date)}${mag}`;
}

export function tornadoColor(mag) {
  if (!Number.isFinite(mag) || mag < 0) return TORNADO_COLORS.unknown;
  return TORNADO_COLORS[mag] || TORNADO_COLORS.unknown;
}

export function tornadoWidthPx(yards) {
  const width = Number.isFinite(yards) ? yards : 0;
  return Math.min(18, Math.max(3, 3 + width / 150));
}

/** SPC times were converted to CST, except unknown and 9 (GMT). */
export function tornadoZone(tz) {
  if (tz === 3) return 'CST';
  if (tz === 9) return 'GMT';
  return null;
}

export function clockLabel(hms, zone) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(hms || ''));
  if (!match) return null;
  let hour = Number(match[1]);
  const ap = hour >= 12 ? 'PM' : 'AM';
  hour = hour % 12 || 12;
  return `${hour}:${match[2]} ${ap}${zone ? ` ${zone}` : ''}`;
}

const ZONE_HOURS = {
  EST: -5,
  EDT: -4,
  CST: -6,
  CDT: -5,
  MST: -7,
  MDT: -6,
  PST: -8,
  PDT: -7,
  AKST: -9,
  AKDT: -8,
  HST: -10,
  GMT: 0,
  UTC: 0,
};

function zoneHours(zone) {
  const text = String(zone || '')
    .trim()
    .toUpperCase();
  if (!text) return null;
  const numbered = /^[A-Z]*([+-]\d{1,2})$/.exec(text);
  if (numbered) return Number(numbered[1]);
  const name = /^[A-Z]+/.exec(text)?.[0] || '';
  return Object.prototype.hasOwnProperty.call(ZONE_HOURS, name)
    ? ZONE_HOURS[name]
    : null;
}

function dayMinutes(hms) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(hms || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** End clock only when it is later than touchdown. The same minute in another zone is not an end. */
export function laterEndLabel(startHms, startZone, endHms, endZone) {
  const label = clockLabel(endHms, endZone);
  if (!label) return null;
  const start = dayMinutes(startHms);
  const end = dayMinutes(endHms);
  const startOff = zoneHours(startZone);
  const endOff = zoneHours(endZone);
  if (start == null || end == null || startOff == null || endOff == null)
    return label;
  if (end - endOff * 60 <= start - startOff * 60) return null;
  return label;
}

export function utcStamp(ms) {
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const day = date.toISOString().slice(0, 10);
  return `${spokenDate(day)} ${clockLabel(date.toISOString().slice(11, 16), 'UTC')}`;
}

export function spokenDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return String(iso || '');
  const month = MONTHS[Number(match[2]) - 1];
  return `${Number(match[3])} ${t(month)} ${match[1]}`;
}

export function cycloneClass(knots) {
  if (!Number.isFinite(knots))
    return { color: '#9aa4b2', label: t('Wind not reported') };
  const stop =
    CYCLONE_STOPS.find((entry) => knots < entry.max) || CYCLONE_STOPS.at(-1);
  return { color: stop.color, label: t(stop.label) };
}

export function knotLabel(knots) {
  if (!Number.isFinite(knots) || knots <= 0) return null;
  return formatQuantity(Math.round(knots), 'kt');
}

/** Gust color from knots. The breaks are 50, 64, and 87 kt. Zero is not a gust. */
export function windColor(knots) {
  if (!Number.isFinite(knots) || knots <= 0) return '#9aa4b2';
  if (knots < 50) return '#7ec8ff';
  if (knots < 64) return '#ffe14a';
  if (knots < 87) return '#ff9a3c';
  return '#ff4d4d';
}

export function winterColor(type) {
  return WINTER_COLORS[type] || '#d7e6ff';
}

export function hailColor(inches) {
  if (!Number.isFinite(inches)) return '#9aa4b2';
  const stop =
    HAIL_STOPS.find((entry) => inches < entry.max) || HAIL_STOPS.at(-1);
  return stop.color;
}

export function floodColor(type) {
  return FLOOD_COLORS[type] || '#7ec8ff';
}

/**
 * The Strongest chip. Tornadoes: F4/EF4 and higher, or any death.
 * Hail: 2 inches or more. Wind: the report says derecho, the gust is
 * hurricane force (64 kt), or someone was killed. Flood: a death or injury.
 * Winter: blizzard and ice storm. Cyclones: hurricane strength on this date.
 */
export function isStrong(kind, record) {
  if (kind === 'tornado')
    return (record?.mag ?? -1) >= 4 || (record?.fat || 0) > 0;
  if (kind === 'hail') return (record?.mag || 0) >= 2;
  if (kind === 'wind')
    return (
      Boolean(record?.derecho) ||
      (record?.mag || 0) >= 64 ||
      (record?.deaths || 0) > 0
    );
  if (kind === 'flood')
    return (record?.deaths || 0) > 0 || (record?.injuries || 0) > 0;
  if (kind === 'winter')
    return record?.type === 'Blizzard' || record?.type === 'Ice Storm';
  if (kind === 'cyclone') {
    const knots = Number.isFinite(record?.dayKt)
      ? record.dayKt
      : record?.peakKt;
    return (knots || 0) >= 64;
  }
  return false;
}

function dayOffset(start, day) {
  const from = Date.parse(`${start}T00:00:00Z`);
  const to = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86400000);
}

/** Minutes from midnight at the start of `start`, using the clock in the file. */
export function eventMinute(record, start) {
  const match = /^(\d{1,2}):(\d{2})/.exec(
    String(record?.time || record?.beginHms || ''),
  );
  if (!match || !/^\d{4}-\d{2}-\d{2}$/.test(record?.date || '')) return null;
  const day = dayOffset(start, record.date);
  if (day == null || day < 0 || day > 6) return null;
  return day * 1440 + Number(match[1]) * 60 + Number(match[2]);
}

/** A null clock shows the whole span. Cyclone tracks stay whole. Missing times stay. */
export function passesAsOf(kind, record, start, asOf) {
  if (asOf == null || kind === 'cyclone') return true;
  const minute = eventMinute(record, start);
  if (minute == null) return true;
  return minute <= asOf;
}

/**
 * One colour key for the kinds that are on. Tornado and cyclone tracks get
 * their ramps. Wind and winter stay on the chips unless they are the only
 * marks, so a day with everything on does not grow a third row of dots.
 */
export function legendItems(date, kinds = {}) {
  const items = [];
  const tornado = kinds.tornado === true;
  const cyclone = kinds.cyclone === true;
  const wind = kinds.wind === true;
  const hail = kinds.hail === true;
  const flood = kinds.flood === true;
  const winter = kinds.winter === true;
  if (tornado) {
    const scale = ratingScale(date);
    for (let step = 0; step <= 5; step++)
      items.push({ label: `${scale}${step}`, color: tornadoColor(step) });
  }
  if (cyclone) {
    for (const stop of CYCLONE_STOPS) {
      const label =
        stop.label === 'Tropical depression'
          ? 'TD'
          : stop.label === 'Tropical storm'
            ? 'TS'
            : stop.label.replace('Category ', 'C');
      items.push({ label, color: stop.color });
    }
  }
  if (hail && !tornado && !cyclone) {
    for (const stop of HAIL_STOPS)
      items.push({ label: t(stop.label), color: stop.color });
  }
  if (flood && !tornado && !cyclone && !hail) {
    items.push(
      { label: t('Flash'), color: FLOOD_COLORS['Flash Flood'] },
      { label: t('Flood'), color: FLOOD_COLORS.Flood },
      { label: t('Coast'), color: FLOOD_COLORS['Coastal Flood'] },
      { label: t('Surge'), color: FLOOD_COLORS['Storm Surge/Tide'] },
    );
  }
  if (wind && !tornado && !cyclone && !hail && !flood) {
    items.push(
      { label: t('<50 kt'), color: '#7ec8ff' },
      { label: '50', color: '#ffe14a' },
      { label: '64', color: '#ff9a3c' },
      { label: '87+', color: '#ff4d4d' },
      { label: t('Derecho'), color: DERECHO_COLOR },
    );
  }
  if (winter && !tornado && !cyclone && !wind && !hail && !flood) {
    items.push(
      { label: t('Blizzard'), color: WINTER_COLORS.Blizzard },
      { label: t('Ice'), color: WINTER_COLORS['Ice Storm'] },
      { label: t('Snow'), color: WINTER_COLORS['Winter Storm'] },
      { label: t('Heavy'), color: WINTER_COLORS['Heavy Snow'] },
      { label: t('Lake'), color: WINTER_COLORS['Lake-Effect Snow'] },
    );
  }
  return items;
}

function dollars(amount) {
  if (!Number.isFinite(amount)) return null;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * SPC loss. Before 1996 it is a category. From 1996 it is millions of dollars.
 * A zero is not a report of $0.
 */
export function spcLossLabel(year, loss) {
  if (loss == null) return null;
  if (!(year >= 1996)) {
    if (!loss) return t('Damage not reported');
    const bin = LOSS_BINS[loss];
    return bin
      ? t('{amount} (NWS category)', { amount: t(bin) })
      : t('Damage not reported');
  }
  if (!loss) return t('Damage not reported (zero is not $0 in this file)');
  const text = dollars(loss * 1_000_000);
  return text ? t('{amount} (NWS estimate)', { amount: text }) : null;
}

export function reportedMoney(raw) {
  const match = /^([0-9]*\.?[0-9]+)\s*([KMB])?$/i.exec(
    String(raw || '').trim(),
  );
  if (!match) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[match[2]?.toUpperCase()] || 1;
  const amount = Number(match[1]) * mult;
  if (!(amount > 0)) return null;
  const text = dollars(amount);
  return text ? t('{amount} (NWS estimate)', { amount: text }) : null;
}

/** A zero in the damage field is an empty amount, not a measurement of $0. */
export function damageLine(raw) {
  if (reportedMoney(raw)) return reportedMoney(raw);
  const text = String(raw ?? '').trim();
  if (text && /^[0.]+(?:\s*[KMB])?$/i.test(text))
    return t('Damage not reported');
  return null;
}

function peopleLine(killed, injured) {
  const deaths = Number.isFinite(killed) ? killed : 0;
  const hurts = Number.isFinite(injured) ? injured : 0;
  if (!deaths && !hurts) return t('No deaths or injuries reported');
  return t('{killed} killed · {injured} injured', {
    killed: formatNumber(deaths),
    injured: formatNumber(hurts),
  });
}

function push(lines, text) {
  if (text) lines.push(text);
}

export function tornadoCard(record) {
  const rating = ratingLabel(record.mag, record.date);
  const lines = [];
  push(lines, [rating, record.state].filter(Boolean).join(' · '));
  const start = clockLabel(record.time, tornadoZone(record.tz));
  push(
    lines,
    start
      ? t('Touchdown {time}', { time: start })
      : t('Touchdown time not reported'),
  );
  const end = laterEndLabel(
    record.time,
    tornadoZone(record.tz),
    record.endTime,
    record.endZone,
  );
  if (end) push(lines, t('Ended {time}', { time: end }));
  else if (!record.reportLoaded)
    push(lines, t('End time loads with that year’s storm reports'));
  else push(lines, t('The track file has a start time, not an end time'));
  const length = formatDistanceText((record.lenMi || 0) * 1609.344);
  const width = formatDistanceText((record.widYd || 0) * 0.9144);
  if (length && width)
    push(lines, t('{length} long · {width} wide', { length, width }));
  push(lines, peopleLine(record.fat, record.inj));
  push(
    lines,
    reportedMoney(record.damageProperty) ||
      spcLossLabel(record.year, record.loss),
  );
  if (record.towns?.length) {
    const head = record.towns.slice(0, 4);
    const tail = record.towns.slice(4);
    push(lines, t('Towns: {towns}', { towns: head.join(', ') }));
    if (tail.length) push(lines, tail.join(', '));
  } else if (!record.reportLoaded)
    push(lines, t('Towns load with that year’s storm reports'));
  else push(lines, t('The storm report did not name a town for this track'));
  push(lines, record.narrative);
  return {
    title: t('{rating} tornado', { rating }),
    details: lines.slice(0, 12),
    accent: tornadoColor(record.mag),
  };
}

function displayName(name) {
  const text = String(name || '').trim();
  if (!text || /^(UNNAMED|NOT_NAMED|NO_NAME)$/i.test(text)) return t('Unnamed');
  return text
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function cycloneCard(record) {
  const peak = cycloneClass(record.peakKt);
  const lines = [];
  const basin = BASINS[record.basin] ? t(BASINS[record.basin]) : record.basin;
  push(
    lines,
    [displayName(record.name), record.season, basin]
      .filter(Boolean)
      .join(' · '),
  );
  const wind = knotLabel(record.peakKt);
  const pressure = Number.isFinite(record.minPres)
    ? `${formatNumber(Math.round(record.minPres))} hPa`
    : null;
  push(
    lines,
    [wind ? t('Peak {wind}', { wind }) : peak.label, pressure]
      .filter(Boolean)
      .join(' · '),
  );
  const times = record.points || [];
  if (times.length) {
    const first = utcStamp(times[0].t);
    const last = utcStamp(times.at(-1).t);
    if (first && last) push(lines, t('{first} to {last}', { first, last }));
  }
  const today = knotLabel(record.dayKt);
  if (today) push(lines, t('This date {wind}', { wind: today }));
  push(
    lines,
    t(
      'Best track from IBTrACS, not a damage survey. Deaths, damage, and towns are not in this file.',
    ),
  );
  return {
    title: displayName(record.name),
    details: lines.slice(0, 12),
    accent: peak.color,
  };
}

function reportSpan(record) {
  const start = clockLabel(record.beginHms, record.zone);
  const end = clockLabel(record.endHms, record.zone);
  if (start && end && start !== end) return `${start} – ${end}`;
  return start || end;
}

export function windCard(record) {
  const lines = [];
  const gust = knotLabel(record.mag);
  push(
    lines,
    record.derecho
      ? t('Named derecho in the report')
      : typeLabel(record.type, msg('Severe wind')),
  );
  push(lines, gust ? t('{wind} gust', { wind: gust }) : t('Gust not reported'));
  push(lines, reportSpan(record));
  push(lines, [record.county, record.state].filter(Boolean).join(', '));
  push(lines, peopleLine(record.deaths, record.injuries));
  push(lines, damageLine(record.damageProperty));
  push(lines, record.narrative);
  return {
    title: record.derecho
      ? t('Derecho')
      : typeLabel(record.type, msg('Severe wind')),
    details: lines.filter(Boolean).slice(0, 12),
    accent: record.derecho ? DERECHO_COLOR : windColor(record.mag),
  };
}

export function winterCard(record) {
  const lines = [];
  push(lines, typeLabel(record.type, msg('Winter storm')));
  if (Number.isFinite(record.mag)) {
    const unit =
      /inch/i.test(record.magType || '') || record.magType === 'IN'
        ? 'in'
        : record.magType || '';
    push(
      lines,
      t('Reported {amount}', {
        amount: `${record.mag}${unit ? ` ${unit}` : ''}`,
      }),
    );
  }
  push(lines, reportSpan(record));
  push(lines, [record.county, record.state].filter(Boolean).join(', '));
  push(lines, peopleLine(record.deaths, record.injuries));
  push(lines, damageLine(record.damageProperty));
  push(lines, record.narrative);
  return {
    title: typeLabel(record.type, msg('Winter storm')),
    details: lines.filter(Boolean).slice(0, 12),
    accent: winterColor(record.type),
  };
}

export function hailCard(record) {
  const lines = [];
  const size = Number.isFinite(record.mag)
    ? t('{size} in', {
        size: formatNumber(record.mag, { maximumFractionDigits: 2 }),
      })
    : t('Size not reported');
  const measured =
    record.magType === 'MG'
      ? t('measured')
      : record.magType === 'EG'
        ? t('estimated')
        : '';
  push(lines, measured ? `${size} · ${measured}` : size);
  push(lines, reportSpan(record));
  push(lines, [record.county, record.state].filter(Boolean).join(', '));
  push(lines, peopleLine(record.deaths, record.injuries));
  push(lines, damageLine(record.damageProperty));
  push(lines, record.narrative);
  return {
    title: t('Hail'),
    details: lines.filter(Boolean).slice(0, 12),
    accent: hailColor(record.mag),
  };
}

export function floodCard(record) {
  const lines = [];
  push(lines, typeLabel(record.type, msg('Flood')));
  push(lines, t('A storm report, not a map of how far the water went.'));
  push(lines, reportSpan(record));
  push(lines, [record.county, record.state].filter(Boolean).join(', '));
  push(lines, peopleLine(record.deaths, record.injuries));
  push(lines, damageLine(record.damageProperty));
  push(lines, record.narrative);
  return {
    title: typeLabel(record.type, msg('Flood')),
    details: lines.filter(Boolean).slice(0, 12),
    accent: floodColor(record.type),
  };
}

export function featureCard(kind, record) {
  if (kind === 'tornado') return tornadoCard(record);
  if (kind === 'cyclone') return cycloneCard(record);
  if (kind === 'hail') return hailCard(record);
  if (kind === 'flood') return floodCard(record);
  if (kind === 'winter') return winterCard(record);
  return windCard(record);
}

export function segmentColors(points) {
  const colors = [];
  for (let i = 1; i < points.length; i++) {
    const knots = points[i].kt ?? points[i - 1].kt;
    colors.push(cycloneClass(knots).color);
  }
  return colors;
}

export function statusCopy({
  date,
  end = '',
  tornadoes = 0,
  wind = 0,
  hail = 0,
  flood = 0,
  winter = 0,
  cyclones = 0,
  derechos = 0,
  trimmed = {},
  pending = [],
  name = '',
  nameYears = [],
  reports = 'ready',
  kinds = {},
  strongest = false,
  clock = '',
}) {
  const parts = [];
  if (tornadoes)
    parts.push(
      tn(tornadoes, '{count} tornado', '{count} tornadoes', {
        count: formatNumber(tornadoes),
      }),
    );
  if (cyclones)
    parts.push(
      tn(cyclones, '{count} tropical cyclone', '{count} tropical cyclones', {
        count: formatNumber(cyclones),
      }),
    );
  if (hail)
    parts.push(
      tn(hail, '{count} hail report', '{count} hail reports', {
        count: formatNumber(hail),
      }),
    );
  if (flood)
    parts.push(
      tn(flood, '{count} flood report', '{count} flood reports', {
        count: formatNumber(flood),
      }),
    );
  if (wind)
    parts.push(
      tn(wind, '{count} wind report', '{count} wind reports', {
        count: formatNumber(wind),
      }),
    );
  if (derechos)
    parts.push(
      tn(derechos, '{count} says derecho', '{count} say derecho', {
        count: formatNumber(derechos),
      }),
    );
  if (winter)
    parts.push(
      tn(winter, '{count} winter report', '{count} winter reports', {
        count: formatNumber(winter),
      }),
    );
  if (pending.includes('tornadoes'))
    parts.push(t('Tornado tracks are loading'));
  if (pending.includes('storm-reports'))
    parts.push(t('Storm reports for this year are loading'));
  if (pending.includes('cyclones'))
    parts.push(
      t(
        'Worldwide tracks are loading. The first download is large, then it stays on this computer.',
      ),
    );
  if (pending.includes('early-cyclones'))
    parts.push(t('North Atlantic tracks from before 1980 are loading.'));
  const trimmedNotes = [];
  for (const [key, count] of Object.entries(trimmed || {})) {
    if (!count) continue;
    trimmedNotes.push(
      t('{count} more {kind} reports stayed in the file', {
        count: formatNumber(count),
        kind: key,
      }),
    );
  }
  if (trimmedNotes.length) parts.push(trimmedNotes.join(', '));
  if (strongest)
    parts.push(t('Showing the violent, large, and deadly reports'));
  if (clock) parts.push(clock);
  if (reports === 'missing')
    parts.push(t('No storm-report file for this year'));
  if (reports === 'error') parts.push(t('Storm reports did not load'));
  const year = Number(String(date).slice(0, 4));
  if (
    kinds.cyclone &&
    year < 1980 &&
    !pending.includes('cyclones') &&
    !pending.includes('early-cyclones')
  )
    parts.push(
      t(
        'Before 1980, tropical cyclone tracks here are North Atlantic. Other basins start in 1980.',
      ),
    );
  if (kinds.winter && year < 1996)
    parts.push(t('Winter reports here start in 1996'));
  if (kinds.flood && year < 1996)
    parts.push(t('Flood reports here start in 1996'));
  if (kinds.wind && year < 1955)
    parts.push(t('Severe wind reports here start in 1955'));
  if (kinds.hail && year < 1955)
    parts.push(t('Hail reports here start in 1955'));
  if (end && end !== date)
    parts.push(t('Through {date}', { date: spokenDate(end) }));
  if (name && !cyclones && nameYears.length)
    parts.push(
      t('No {name} in {year}. That name is in {years}.', {
        name,
        year,
        years: nameYears.join(', '),
      }),
    );
  if (!parts.length)
    parts.push(
      t('Nothing in these NOAA files for {date}.', { date: spokenDate(date) }),
    );
  return parts.join(' · ');
}

export function honestTitle() {
  return t(
    'Tornado lines run from the surveyed start to the surveyed end and are colored by F or EF rating. Track times are Central Time, except rows marked GMT. Length and width on the card are the surveyed size in metres. Deaths and injuries are the record, not how many people live nearby. Towns, the end time, and the write-up come from NCEI storm reports when that year is loaded. Tropical cyclones are IBTrACS best tracks, worldwide since 1980, and North Atlantic before that, colored by wind in knots. That file has no deaths, damage, or towns. Hail is colored by size in inches, the unit of the report. Flood marks are report points, not how far the water spread. A wind report is marked derecho only when its text says derecho. Through covers up to seven days. Strongest keeps F4 and EF4 tornadoes and any tornado with a death, hail of 2 inches or more, derecho and hurricane-force wind, floods with a death or injury, blizzards and ice storms, and hurricane-strength cyclones. The clock steps US reports by the time in the file. Damage figures are NWS estimates.',
  );
}
