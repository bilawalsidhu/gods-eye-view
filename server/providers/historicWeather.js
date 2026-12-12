import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { admitSameSiteKeyless } from './common/same-site.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import {
  createCsvParser,
  finishIbtracs,
  indexTornadoes,
  ingestIbtracsRow,
  parseStormEventsCsv,
  parseTornadoCsv,
  selectHistoric,
  spanDates,
} from '../../src/layers/historicWeather/parse.js';

const UA = 'GodsEyeView/0.4 historic-weather (local)';
const SPC_URLS = [
  'https://www.spc.noaa.gov/wcm/data/1950-2025_actual_tornadoes.csv',
  'https://www.spc.noaa.gov/wcm/data/1950-2024_actual_tornadoes.csv',
];
const STORM_INDEX =
  'https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/';
const IBTRACS_URL =
  'https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv/ibtracs.since1980.list.v04r01.csv';
const IBTRACS_NA_URL =
  'https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv/ibtracs.NA.list.v04r01.csv';
const FILE_RE = /StormEvents_details-ftp_v1\.0_d(\d{4})_c(\d{8})\.csv\.gz/g;

function cacheRoot() {
  return path.join(process.cwd(), '.gev-cache', 'historic-weather');
}

async function saveJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value));
  await rename(tmp, file);
}

async function loadJson(file, version = 1) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    return parsed?.v === version ? parsed : null;
  } catch {
    return null;
  }
}

function assertNoaa(response) {
  let host = '';
  try {
    host = new URL(response.url).hostname;
  } catch {
    host = '';
  }
  if (!host.endsWith('noaa.gov')) throw new Error('unexpected host');
}

async function bufferText(response) {
  const chunks = [];
  for await (const chunk of Readable.fromWeb(response.body)) chunks.push(chunk);
  let body = Buffer.concat(chunks);
  // A .gz file is gzip bytes. Node already unwraps Content-Encoding, so only
  // inflate when the magic number is still there.
  if (body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b)
    body = gunzipSync(body);
  return body.toString('utf8');
}

/**
 * Disk-cached NOAA archives for one historic-weather day.
 * Tornado tracks and a year's storm reports answer while the cyclone
 * archive is still downloading.
 */
export function historicWeatherProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  directory = cacheRoot(),
} = {}) {
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 600 });
  let tornadoes = null;
  let tornadoState = 'idle';
  let tornadoJob = null;
  let cyclones = null;
  let cycloneState = 'idle';
  let cycloneJob = null;
  let earlyCyclones = null;
  let earlyState = 'idle';
  let earlyJob = null;
  const years = new Map();
  let indexJob = null;
  let indexFiles = null;

  async function fetchResponse(url, timeout) {
    const response = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: '*/*' },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    assertNoaa(response);
    return response;
  }

  async function downloadTornadoes() {
    const file = path.join(directory, 'tornadoes.json');
    let text = '';
    let source = '';
    for (const url of SPC_URLS) {
      try {
        const response = await fetchResponse(url, 120_000);
        text = (await bufferText(response)).replace(/^\uFEFF/, '').trimStart();
        if (text.startsWith('om,')) {
          source = url;
          break;
        }
        text = '';
      } catch {
        text = '';
      }
    }
    if (!text) {
      tornadoState = 'error';
      throw new Error('tornado archive unavailable');
    }
    const records = parseTornadoCsv(text);
    await saveJson(file, { v: 1, source, records });
    tornadoes = indexTornadoes(records);
    tornadoState = 'ready';
  }

  async function hydrateTornadoes() {
    if (
      tornadoState === 'ready' ||
      tornadoState === 'error' ||
      tornadoState === 'loading'
    )
      return;
    tornadoState = 'loading';
    const cached = await loadJson(path.join(directory, 'tornadoes.json'));
    if (cached?.records) {
      tornadoes = indexTornadoes(cached.records);
      tornadoState = 'ready';
      return;
    }
    tornadoState = 'loading';
    tornadoJob ??= downloadTornadoes().catch((error) => {
      tornadoState = 'error';
      console.warn(
        '[historic-weather] tornado archive:',
        error?.message || error,
      );
    });
  }

  async function loadIndex() {
    const response = await fetchResponse(STORM_INDEX, 60_000);
    const html = await bufferText(response);
    const found = new Map();
    for (const match of html.matchAll(FILE_RE)) {
      const year = Number(match[1]);
      const stamp = match[2];
      const previous = found.get(year);
      if (!previous || stamp > previous.stamp)
        found.set(year, { stamp, name: match[0] });
    }
    indexFiles = found;
  }

  function ensureIndex() {
    if (indexFiles || indexJob) return indexJob;
    indexJob = loadIndex().catch((error) => {
      indexJob = null;
      console.warn('[historic-weather] storm index:', error?.message || error);
      throw error;
    });
    return indexJob;
  }

  async function downloadYear(year, slot) {
    try {
      await ensureIndex();
    } catch {
      slot.state = 'error';
      return;
    }
    const entry = indexFiles?.get(year);
    if (!entry) {
      slot.state = 'missing';
      return;
    }
    const response = await fetchResponse(
      `${STORM_INDEX}${entry.name}`,
      180_000,
    );
    const text = await bufferText(response);
    const byDate = parseStormEventsCsv(text);
    const days = Object.fromEntries(byDate);
    await saveJson(path.join(directory, `storms-${year}.json`), {
      v: 2,
      file: entry.name,
      days,
    });
    slot.byDate = byDate;
    slot.state = 'ready';
  }

  async function hydrateYear(year) {
    const slot = years.get(year);
    if (
      slot?.state === 'ready' ||
      slot?.state === 'missing' ||
      slot?.state === 'error' ||
      slot?.state === 'loading'
    )
      return;
    const next = { state: 'loading', byDate: null };
    years.set(year, next);
    const cached = await loadJson(
      path.join(directory, `storms-${year}.json`),
      2,
    );
    if (cached?.days) {
      next.byDate = new Map(Object.entries(cached.days));
      next.state = 'ready';
      return;
    }
    downloadYear(year, next).catch((error) => {
      next.state = 'error';
      console.warn(
        `[historic-weather] storm reports ${year}:`,
        error?.message || error,
      );
    });
  }

  async function downloadCyclones() {
    const response = await fetchResponse(IBTRACS_URL, 300_000);
    const storms = new Map();
    let header = null;
    const parser = createCsvParser((row) => {
      if (!header) {
        header = row.map((cell) => cell.trim());
        return;
      }
      const record = {};
      for (let i = 0; i < header.length; i++) record[header[i]] = row[i] ?? '';
      ingestIbtracsRow(storms, record);
    });
    const decoder = new TextDecoder();
    for await (const chunk of Readable.fromWeb(response.body))
      parser.push(decoder.decode(chunk, { stream: true }));
    parser.push(decoder.decode());
    parser.end();
    const finished = finishIbtracs(storms);
    await saveJson(path.join(directory, 'ibtracs-since1980.json'), {
      v: 1,
      source: IBTRACS_URL,
      storms: finished,
    });
    cyclones = finished;
    cycloneState = 'ready';
  }

  async function downloadEarlyCyclones() {
    const response = await fetchResponse(IBTRACS_NA_URL, 300_000);
    const storms = new Map();
    let header = null;
    const parser = createCsvParser((row) => {
      if (!header) {
        header = row.map((cell) => cell.trim());
        return;
      }
      const record = {};
      for (let i = 0; i < header.length; i++) record[header[i]] = row[i] ?? '';
      ingestIbtracsRow(storms, record);
    });
    const decoder = new TextDecoder();
    for await (const chunk of Readable.fromWeb(response.body))
      parser.push(decoder.decode(chunk, { stream: true }));
    parser.push(decoder.decode());
    parser.end();
    const finished = finishIbtracs(storms).filter(
      (storm) => storm.season != null && storm.season < 1980,
    );
    await saveJson(path.join(directory, 'ibtracs-na-before1980.json'), {
      v: 1,
      source: IBTRACS_NA_URL,
      storms: finished,
    });
    earlyCyclones = finished;
    earlyState = 'ready';
  }

  async function hydrateEarlyCyclones() {
    if (
      earlyState === 'ready' ||
      earlyState === 'error' ||
      earlyState === 'loading'
    )
      return;
    earlyState = 'loading';
    const cached = await loadJson(
      path.join(directory, 'ibtracs-na-before1980.json'),
    );
    if (cached?.storms) {
      earlyCyclones = cached.storms;
      earlyState = 'ready';
      return;
    }
    earlyState = 'loading';
    earlyJob ??= downloadEarlyCyclones().catch((error) => {
      earlyState = 'error';
      console.warn(
        '[historic-weather] IBTrACS North Atlantic:',
        error?.message || error,
      );
    });
  }

  async function hydrateCyclones() {
    if (
      cycloneState === 'ready' ||
      cycloneState === 'error' ||
      cycloneState === 'loading'
    )
      return;
    cycloneState = 'loading';
    const cached = await loadJson(
      path.join(directory, 'ibtracs-since1980.json'),
    );
    if (cached?.storms) {
      cyclones = cached.storms;
      cycloneState = 'ready';
      return;
    }
    cycloneState = 'loading';
    cycloneJob ??= downloadCyclones().catch((error) => {
      cycloneState = 'error';
      console.warn('[historic-weather] IBTrACS:', error?.message || error);
    });
  }

  function reportState(year) {
    const slot = years.get(year);
    if (!slot || slot.state === 'loading' || slot.state === 'idle')
      return 'loading';
    return slot.state === 'ready' ? 'ready' : slot.state;
  }

  function mergedReports(yearList) {
    const merged = new Map();
    for (const year of yearList) {
      const byDate = years.get(year)?.byDate;
      if (!byDate) continue;
      for (const [day, value] of byDate) merged.set(day, value);
    }
    return merged;
  }

  async function answer(url) {
    const date = url.searchParams.get('date') || '';
    const name = (url.searchParams.get('name') || '').trim().slice(0, 40);
    const requested = new Set(
      (
        url.searchParams.get('kinds') ||
        'tornado,cyclone,wind,hail,flood,winter'
      )
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    );
    const none = requested.has('none');
    const kinds = {
      tornado: !none && requested.has('tornado'),
      cyclone: !none && requested.has('cyclone'),
      wind: !none && requested.has('wind'),
      hail: !none && requested.has('hail'),
      flood: !none && requested.has('flood'),
      winter: !none && requested.has('winter'),
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return { status: 400, body: { error: 'date must be YYYY-MM-DD' } };
    }
    const requestedEnd = url.searchParams.get('end') || '';
    const end =
      /^\d{4}-\d{2}-\d{2}$/.test(requestedEnd) && requestedEnd > date
        ? requestedEnd
        : date;
    const dates = spanDates(date, end);
    const yearList = [...new Set(dates.map((day) => Number(day.slice(0, 4))))];
    const year = yearList[0];
    const pending = [];
    const us =
      kinds.tornado || kinds.wind || kinds.hail || kinds.flood || kinds.winter;
    if (kinds.tornado) {
      await hydrateTornadoes();
      if (tornadoState !== 'ready') pending.push('tornadoes');
    }
    if (us) {
      for (const item of yearList) await hydrateYear(item);
    }
    if (kinds.cyclone) {
      await hydrateCyclones();
      if (cycloneState !== 'ready') pending.push('cyclones');
      if (year < 1980) {
        await hydrateEarlyCyclones();
        if (earlyState !== 'ready') pending.push('early-cyclones');
      }
    }
    let reports = 'ready';
    if (us) {
      const states = yearList.map((item) => reportState(item));
      if (states.includes('loading')) reports = 'loading';
      else if (states.includes('error')) reports = 'error';
      else if (states.every((item) => item === 'missing')) reports = 'missing';
    }
    if (reports === 'loading' && us) pending.push('storm-reports');
    const pool = [];
    if (kinds.cyclone && year < 1980 && earlyState === 'ready' && earlyCyclones)
      pool.push(...earlyCyclones);
    if (kinds.cyclone && cycloneState === 'ready' && cyclones)
      pool.push(...cyclones);
    const selected = selectHistoric({
      date,
      end: dates.at(-1) || date,
      name,
      kinds,
      tornadoIndex: tornadoState === 'ready' ? tornadoes : new Map(),
      reports:
        reports === 'ready' || reports === 'missing'
          ? mergedReports(yearList)
          : null,
      reportsReady: reports === 'ready',
      cyclones: pool.length ? pool : null,
    });
    return {
      status: 200,
      body: {
        date,
        end: dates.at(-1) || date,
        name,
        ...selected,
        pending,
        reports,
        fetchedAt: now(),
      },
    };
  }

  function send(res, status, body) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  }

  async function handler(req, res) {
    if (req.method !== 'GET') {
      send(res, 405, { error: 'method_not_allowed' });
      return;
    }
    if (admitSameSiteKeyless(req, res)) return;
    if (!allow(clientKey(req))) {
      send(res, 429, { error: 'busy' });
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      send(res, 400, { error: 'bad url' });
      return;
    }
    if (url.pathname === '/status' || url.pathname.endsWith('/status')) {
      send(res, 200, {
        tornadoes: tornadoState,
        cyclones: cycloneState,
        earlyCyclones: earlyState,
        years: Object.fromEntries(
          [...years].map(([year, slot]) => [year, slot.state]),
        ),
      });
      return;
    }
    try {
      const result = await answer(url);
      send(res, result.status, result.body);
    } catch (error) {
      send(res, 500, { error: 'historic_weather_failed' });
      console.warn('[historic-weather]', error?.message || error);
    }
  }

  return {
    name: 'historic-weather',
    configureServer(server) {
      server.middlewares.use('/api/historic-weather', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/historic-weather', handler);
    },
  };
}
