/**
 * Pure readers for the historic-weather archives.
 * SPC tornado tracks, NCEI storm reports, and IBTrACS best tracks.
 * No network and no Cesium. The server and the tests both use this.
 */

const WIND_KINDS = new Set([
  'Thunderstorm Wind',
  'High Wind',
  'Marine Thunderstorm Wind',
  'Marine High Wind',
]);
const WINTER_KINDS = new Set([
  'Blizzard',
  'Ice Storm',
  'Winter Storm',
  'Heavy Snow',
  'Lake-Effect Snow',
]);
const FLOOD_KINDS = new Set([
  'Flash Flood',
  'Flood',
  'Coastal Flood',
  'Lakeshore Flood',
  'Storm Surge/Tide',
]);
/** A Through date covers at most a week, so one click cannot pull a whole season. */
export const SPAN_DAYS = 7;
/** Above this, keep the strongest reports so the map stays readable. */
export const POINT_CAP = 1500;
const AGENCY_WIND = [
  'WMO_WIND',
  'USA_WIND',
  'TOKYO_WIND',
  'HKO_WIND',
  'REUNION_WIND',
  'KMA_WIND',
  'BOM_WIND',
  'NEWDELHI_WIND',
];
const AGENCY_PRES = ['WMO_PRES', 'USA_PRES', 'TOKYO_PRES', 'REUNION_PRES'];
/** Metres per second to knots. IBTrACS CMA_WIND is the only column in m/s. */
const MPS_TO_KT = 1.943844;

/** A CSV parser that accepts quotes, escaped quotes, and newlines inside quotes. */
export function createCsvParser(onRow) {
  let field = '';
  let row = [];
  let quoted = false;
  const emit = () => {
    row.push(field);
    field = '';
    if (row.length > 1 || row[0] !== '') onRow(row);
    row = [];
  };
  return {
    push(text) {
      const src = String(text);
      for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (quoted) {
          if (c === '"') {
            if (src[i + 1] === '"') {
              field += '"';
              i++;
            } else quoted = false;
          } else field += c;
          continue;
        }
        if (c === '"') quoted = true;
        else if (c === ',') {
          row.push(field);
          field = '';
        } else if (c === '\n') emit();
        else if (c === '\r') {
          if (src[i + 1] === '\n') i++;
          emit();
        } else field += c;
      }
    },
    end() {
      if (field.length || row.length) emit();
    },
  };
}

/** Parse a whole CSV document into rows. A leading BOM is ignored. */
export function parseCsv(text) {
  const rows = [];
  const parser = createCsvParser((row) => rows.push(row));
  parser.push(String(text).replace(/^\uFEFF/, ''));
  parser.end();
  return rows;
}

function objectsFromRows(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((cell) => cell.trim());
  const out = [];
  for (const cells of rows.slice(1)) {
    if (!cells.some((cell) => cell !== '')) continue;
    const obj = {};
    for (let i = 0; i < header.length; i++) obj[header[i]] = cells[i] ?? '';
    out.push(obj);
  }
  return out;
}

function num(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function hmsFromHhmm(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{3,4}$/.test(text)) return null;
  const padded = text.padStart(4, '0');
  return `${padded.slice(0, 2)}:${padded.slice(2)}:00`;
}

function ymdFromParts(yearMonth, day) {
  const ym = String(yearMonth ?? '').trim();
  const d = String(day ?? '').trim();
  if (!/^\d{6}$/.test(ym) || !/^\d{1,2}$/.test(d)) return null;
  return `${ym.slice(0, 4)}-${ym.slice(4)}-${pad2(d)}`;
}

/** Add days on the UTC calendar. */
export function addUtcDays(iso, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return '';
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days),
  );
  return date.toISOString().slice(0, 10);
}

/** Inclusive dates from `start` through `end`, capped at a week. A bad end is one day. */
export function spanDates(start, end, limit = SPAN_DAYS) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start || ''))) return [];
  const last =
    /^\d{4}-\d{2}-\d{2}$/.test(String(end || '')) && end > start ? end : start;
  const dates = [];
  let cursor = start;
  while (cursor && cursor <= last && dates.length < limit) {
    dates.push(cursor);
    cursor = addUtcDays(cursor, 1);
  }
  return dates;
}

function clip(text, max = 600) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/**
 * The segment to draw. A blank end in this file is latitude 0, longitude 0,
 * a point in the Gulf of Guinea, so that pair is not a track.
 */
export function tornadoTrack(record) {
  const slat = Number(record?.slat);
  const slon = Number(record?.slon);
  const elat = Number(record?.elat);
  const elon = Number(record?.elon);
  if (!Number.isFinite(slat) || !Number.isFinite(slon)) return null;
  if (!Number.isFinite(elat) || !Number.isFinite(elon)) return null;
  if (elat === 0 && elon === 0) return null;
  if (Math.abs(elat - slat) <= 0.0001 && Math.abs(elon - slon) <= 0.0001)
    return null;
  return { slat, slon, elat, elon };
}

function tornadoEnds(slat, slon, elat, elon) {
  if (elat === 0 && elon === 0) return { elat: slat, elon: slon };
  return { elat: elat ?? slat, elon: elon ?? slon };
}

/** SPC actual-tornadoes CSV: one surveyed segment, start point to end point. */
export function parseTornadoCsv(text) {
  const byKey = new Map();
  for (const row of objectsFromRows(parseCsv(text))) {
    const date = String(row.date || '').trim();
    const slat = num(row.slat);
    const slon = num(row.slon);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || slat == null || slon == null)
      continue;
    const om = String(row.om || '').trim();
    const record = {
      id: `spc:${om}:${date}`,
      om,
      date,
      time: String(row.time || '').trim() || null,
      tz: num(row.tz),
      state: String(row.st || '').trim(),
      mag: num(row.mag),
      inj: num(row.inj) ?? 0,
      fat: num(row.fat) ?? 0,
      loss: num(row.loss),
      closs: num(row.closs),
      year: num(row.yr),
      slat,
      slon,
      ...tornadoEnds(slat, slon, num(row.elat), num(row.elon)),
      lenMi: num(row.len) ?? 0,
      widYd: num(row.wid) ?? 0,
    };
    const previous = byKey.get(record.id);
    if (!previous || record.lenMi >= previous.lenMi)
      byKey.set(record.id, record);
  }
  return [...byKey.values()];
}

/** Date to tornado rows. The server holds this after the first download. */
export function indexTornadoes(records) {
  const byDate = new Map();
  for (const record of records) {
    const list = byDate.get(record.date);
    if (list) list.push(record);
    else byDate.set(record.date, [record]);
  }
  return byDate;
}

function stormRecord(row) {
  const type = String(row.EVENT_TYPE || '').trim();
  const date = ymdFromParts(row.BEGIN_YEARMONTH, row.BEGIN_DAY);
  const lat = num(row.BEGIN_LAT);
  const lon = num(row.BEGIN_LON);
  if (!date) return null;
  const narrative = clip(row.EVENT_NARRATIVE);
  const episode = clip(row.EPISODE_NARRATIVE);
  let magnitude = num(row.MAGNITUDE);
  // A few hail rows are hundredths of an inch (175 = 1.75). Stones are not 12 inches.
  if (type === 'Hail' && magnitude != null && magnitude > 12)
    magnitude = magnitude / 100;
  const deaths =
    (num(row.DEATHS_DIRECT) ?? 0) + (num(row.DEATHS_INDIRECT) ?? 0);
  const injuries =
    (num(row.INJURIES_DIRECT) ?? 0) + (num(row.INJURIES_INDIRECT) ?? 0);
  return {
    id: `se:${String(row.EVENT_ID || '').trim() || `${type}:${date}:${lat}`}`,
    type,
    date,
    beginHms: hmsFromHhmm(row.BEGIN_TIME),
    endHms: hmsFromHhmm(row.END_TIME),
    zone: String(row.CZ_TIMEZONE || '').trim() || null,
    state: String(row.STATE || '').trim(),
    county: String(row.CZ_NAME || '').trim() || null,
    lat,
    lon,
    mag: magnitude,
    magType: String(row.MAGNITUDE_TYPE || '').trim() || null,
    deaths,
    injuries,
    damageProperty: String(row.DAMAGE_PROPERTY || '').trim() || null,
    damageCrops: String(row.DAMAGE_CROPS || '').trim() || null,
    narrative,
    episode,
    beginPlace: String(row.BEGIN_LOCATION || '').trim() || null,
    endPlace: String(row.END_LOCATION || '').trim() || null,
    derecho: /derecho/i.test(`${narrative || ''} ${episode || ''}`),
    episodeId: String(row.EPISODE_ID || '').trim() || null,
  };
}

/** Keep tornado, wind, hail, flood, and winter rows from one storm-events file. */
export function parseStormEventsCsv(text) {
  const byDate = new Map();
  const add = (bucket, record) => {
    let day = byDate.get(record.date);
    if (!day) {
      day = { tornado: [], wind: [], hail: [], flood: [], winter: [] };
      byDate.set(record.date, day);
    }
    day[bucket].push(record);
  };
  for (const row of objectsFromRows(parseCsv(text))) {
    const record = stormRecord(row);
    if (!record) continue;
    if (record.type === 'Tornado') add('tornado', record);
    else if (record.type === 'Hail') add('hail', record);
    else if (WIND_KINDS.has(record.type)) add('wind', record);
    else if (FLOOD_KINDS.has(record.type)) add('flood', record);
    else if (WINTER_KINDS.has(record.type)) add('winter', record);
  }
  return byDate;
}

function agencyNumber(row, keys) {
  for (const key of keys) {
    const value = num(row[key]);
    if (value != null) return value;
  }
  return null;
}

function ibtracsInstant(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const iso = text.includes('T') ? text : text.replace(' ', 'T');
  const ms = Date.parse(iso.endsWith('Z') ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** One IBTrACS data row. The units row has no numeric latitude, so it drops out. */
export function ingestIbtracsRow(storms, row) {
  const lat = num(row.LAT);
  const lon = num(row.LON);
  const sid = String(row.SID || '').trim();
  const time = ibtracsInstant(row.ISO_TIME);
  if (!sid || lat == null || lon == null || time == null) return;
  let wind = agencyNumber(row, AGENCY_WIND);
  if (wind == null) {
    const cma = num(row.CMA_WIND);
    if (cma != null) wind = cma * MPS_TO_KT;
  }
  const pres = agencyNumber(row, AGENCY_PRES);
  let storm = storms.get(sid);
  if (!storm) {
    storm = {
      sid,
      name: String(row.NAME || '').trim(),
      season: num(row.SEASON),
      basin: String(row.BASIN || '').trim(),
      nature: String(row.NATURE || '').trim(),
      points: [],
    };
    storms.set(sid, storm);
  }
  if (!storm.name && row.NAME) storm.name = String(row.NAME).trim();
  storm.points.push([time, lat, lon, wind, pres]);
}

export function finishIbtracs(storms) {
  for (const storm of storms.values()) storm.points.sort((a, b) => a[0] - b[0]);
  return [...storms.values()];
}

/**
 * IBTrACS list CSV. Line 2 is a units row, not a storm.
 * Wind is knots except CMA_WIND, which is metres per second and used last.
 */
export function parseIbtracsCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((cell) => cell.trim());
  const storms = new Map();
  for (const cells of rows.slice(1)) {
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = cells[i] ?? '';
    ingestIbtracsRow(storms, row);
  }
  return finishIbtracs(storms);
}

const POSTAL = {
  ALABAMA: 'AL',
  ALASKA: 'AK',
  ARIZONA: 'AZ',
  ARKANSAS: 'AR',
  CALIFORNIA: 'CA',
  COLORADO: 'CO',
  CONNECTICUT: 'CT',
  DELAWARE: 'DE',
  'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL',
  GEORGIA: 'GA',
  HAWAII: 'HI',
  IDAHO: 'ID',
  ILLINOIS: 'IL',
  INDIANA: 'IN',
  IOWA: 'IA',
  KANSAS: 'KS',
  KENTUCKY: 'KY',
  LOUISIANA: 'LA',
  MAINE: 'ME',
  MARYLAND: 'MD',
  MASSACHUSETTS: 'MA',
  MICHIGAN: 'MI',
  MINNESOTA: 'MN',
  MISSISSIPPI: 'MS',
  MISSOURI: 'MO',
  MONTANA: 'MT',
  NEBRASKA: 'NE',
  NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH',
  'NEW JERSEY': 'NJ',
  'NEW MEXICO': 'NM',
  'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND',
  OHIO: 'OH',
  OKLAHOMA: 'OK',
  OREGON: 'OR',
  PENNSYLVANIA: 'PA',
  'PUERTO RICO': 'PR',
  'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD',
  TENNESSEE: 'TN',
  TEXAS: 'TX',
  UTAH: 'UT',
  VERMONT: 'VT',
  VIRGINIA: 'VA',
  WASHINGTON: 'WA',
  'WEST VIRGINIA': 'WV',
  WISCONSIN: 'WI',
  WYOMING: 'WY',
};

/** SPC uses postal codes. NCEI storm reports use the full state name. */
function stateKey(value) {
  const text = String(value || '')
    .trim()
    .toUpperCase();
  return POSTAL[text] || text;
}

function near(lat, lon, record) {
  if (lat == null || lon == null) return false;
  const start = Math.hypot(lat - record.slat, lon - record.slon);
  const end = Math.hypot(lat - record.elat, lon - record.elon);
  return Math.min(start, end) <= 0.35;
}

function titlePlace(value) {
  const text = String(value || '')
    .trim()
    .toLowerCase();
  if (!text) return '';
  return text.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** NCEI splits one surveyed tornado into a row per county, tagged "Tornado A9". */
function tornadoCode(row) {
  const match = /Tornado\s+([A-Z]\d+)/i.exec(
    `${row?.narrative || ''} ${row?.episode || ''}`,
  );
  return match ? match[1].toUpperCase() : null;
}

function placeNames(rows) {
  const names = [];
  const seen = new Set();
  const add = (value) => {
    const text = titlePlace(value);
    if (!text) return;
    const key = text.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    names.push(text);
  };
  for (const row of rows) {
    add(row.beginPlace);
    add(row.endPlace);
    if (names.length >= 8) return names;
  }
  if (!names.length) {
    for (const row of rows) {
      add(row.county);
      if (names.length >= 8) break;
    }
  }
  return names;
}

function attachReports(tornadoes, reports) {
  const pool = reports?.tornado || [];
  const used = new Set();
  // The long track claims its county segments before a short neighbor can.
  const order = [...tornadoes].sort((a, b) => (b.lenMi || 0) - (a.lenMi || 0));
  for (const tornado of order) {
    tornado.reportLoaded = true;
    const sameState = (row) => stateKey(row.state) === stateKey(tornado.state);
    let best = null;
    let bestD = 0.3;
    pool.forEach((row, index) => {
      if (
        used.has(index) ||
        row.lat == null ||
        row.lon == null ||
        !sameState(row)
      )
        return;
      const distance = Math.hypot(
        row.lat - tornado.slat,
        row.lon - tornado.slon,
      );
      if (distance < bestD) {
        bestD = distance;
        best = index;
      }
    });
    const matched = [];
    const take = (index) => {
      used.add(index);
      matched.push(pool[index]);
    };
    if (best != null) take(best);
    const code = tornadoCode(matched[0]);
    if (code) {
      pool.forEach((row, index) => {
        if (used.has(index) || !sameState(row)) return;
        if (tornadoCode(row) === code) take(index);
      });
    } else {
      pool.forEach((row, index) => {
        if (used.has(index) || !sameState(row) || tornadoCode(row)) return;
        if (near(row.lat, row.lon, tornado)) take(index);
      });
    }
    matched.sort((a, b) => {
      const da = Math.hypot(
        (a.lat ?? tornado.slat) - tornado.slat,
        (a.lon ?? tornado.slon) - tornado.slon,
      );
      const db = Math.hypot(
        (b.lat ?? tornado.slat) - tornado.slat,
        (b.lon ?? tornado.slon) - tornado.slon,
      );
      return da - db;
    });
    const primary = matched[0] || null;
    const ends = matched
      .map((row) => row.endHms)
      .filter(Boolean)
      .sort();
    tornado.endTime = ends.at(-1) || null;
    tornado.endZone = primary?.zone || null;
    tornado.towns = placeNames(matched);
    tornado.counties = [
      ...new Set(matched.map((row) => titlePlace(row.county)).filter(Boolean)),
    ].slice(0, 6);
    tornado.narrative = primary?.narrative || primary?.episode || null;
    // One county's damage is not the whole track. The SPC total covers the rest.
    tornado.damageProperty =
      matched.length > 1 ? null : primary?.damageProperty || null;
    tornado.damageCrops =
      matched.length > 1 ? null : primary?.damageCrops || null;
  }
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function stormName(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function clientCyclone(storm, dates) {
  const wanted = dates instanceof Set ? dates : new Set([dates]);
  let peakKt = null;
  let minPres = null;
  let dayKt = null;
  const points = storm.points.map(([time, lat, lon, kt, pres]) => {
    if (kt != null && (peakKt == null || kt > peakKt)) peakKt = kt;
    if (pres != null && pres > 0 && (minPres == null || pres < minPres))
      minPres = pres;
    if (wanted.has(utcDay(time)) && kt != null && (dayKt == null || kt > dayKt))
      dayKt = kt;
    return { t: time, lat, lon, kt, pres };
  });
  return {
    id: `ib:${storm.sid}`,
    name: storm.name,
    season: storm.season,
    basin: storm.basin,
    nature: storm.nature,
    points,
    peakKt,
    minPres,
    dayKt,
  };
}

function takeRows(rows, limit, score) {
  if (rows.length <= limit) return { rows, trimmed: 0 };
  const kept = [...rows].sort((a, b) => score(b) - score(a)).slice(0, limit);
  return { rows: kept, trimmed: rows.length - limit };
}

/**
 * One day, or a span of up to a week, of US reports, plus tropical cyclones
 * alive on those UTC days. A name draws the full track for that name in the
 * first date's year.
 */
export function selectHistoric({
  date,
  end = '',
  kinds,
  name = '',
  tornadoIndex = null,
  reports = null,
  reportsReady = false,
  cyclones = null,
}) {
  const want = {
    tornado: kinds?.tornado !== false,
    wind: kinds?.wind !== false,
    hail: kinds?.hail !== false,
    flood: kinds?.flood !== false,
    winter: kinds?.winter !== false,
    cyclone: kinds?.cyclone !== false,
  };
  const dates = spanDates(date, end);
  const wantedDays = new Set(dates);
  const tornadoes = [];
  const wind = [];
  const hail = [];
  const flood = [];
  const winter = [];
  for (const day of dates) {
    const bucket = reports?.get(day) || null;
    if (want.tornado) {
      const rows = (tornadoIndex?.get(day) || []).map((row) => ({
        ...row,
        reportLoaded: reportsReady,
      }));
      if (reportsReady) attachReports(rows, bucket);
      tornadoes.push(...rows);
    }
    if (want.wind)
      wind.push(...(bucket?.wind || []).map((row) => ({ ...row })));
    if (want.hail)
      hail.push(...(bucket?.hail || []).map((row) => ({ ...row })));
    if (want.flood)
      flood.push(...(bucket?.flood || []).map((row) => ({ ...row })));
    if (want.winter)
      winter.push(...(bucket?.winter || []).map((row) => ({ ...row })));
  }
  const limited = {
    tornado: takeRows(
      tornadoes,
      POINT_CAP,
      (row) => (row.mag ?? -1) * 1000 + (row.fat || 0) * 100 + (row.lenMi || 0),
    ),
    wind: takeRows(
      wind,
      POINT_CAP,
      (row) =>
        (row.derecho ? 10000 : 0) + (row.mag || 0) + (row.deaths || 0) * 100,
    ),
    hail: takeRows(hail, POINT_CAP, (row) => row.mag || 0),
    flood: takeRows(
      flood,
      POINT_CAP,
      (row) => (row.deaths || 0) * 1000 + (row.injuries || 0),
    ),
    winter: takeRows(
      winter,
      POINT_CAP,
      (row) =>
        (row.type === 'Blizzard' ? 3 : row.type === 'Ice Storm' ? 2 : 1) +
        (row.deaths || 0),
    ),
  };
  const trimmed = {};
  for (const [key, value] of Object.entries(limited))
    if (value.trimmed) trimmed[key] = value.trimmed;
  const query = stormName(name);
  const season = Number(String(date).slice(0, 4));
  const nameYears = [];
  let chosen = [];
  if (want.cyclone && cyclones) {
    if (query) {
      const years = new Set();
      for (const storm of cyclones) {
        if (stormName(storm.name) !== query) continue;
        years.add(storm.season);
        if (storm.season === season) chosen.push(storm);
      }
      for (const year of [...years].sort((a, b) => a - b))
        if (year !== season) nameYears.push(year);
    } else {
      chosen = cyclones.filter((storm) =>
        storm.points.some(([time]) => wantedDays.has(utcDay(time))),
      );
    }
  }
  return {
    tornadoes: limited.tornado.rows,
    wind: limited.wind.rows,
    hail: limited.hail.rows,
    flood: limited.flood.rows,
    winter: limited.winter.rows,
    trimmed,
    cyclones: chosen
      .slice(0, 24)
      .map((storm) => clientCyclone(storm, query ? date : wantedDays)),
    nameYears: nameYears.slice(0, 8),
  };
}
