import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { amateurElementSetsUrl } from '../../../src/data/spaceProviderRequests.js';
import { parseTleText, tleCatalogNumber } from '../../../src/sources/tle.js';
import { satrecFromElements } from '../../../src/sources/orbitalElements.js';
import { providerCooldownMs } from './cooldown.js';
import { admitSameSiteKeyless } from '../common/same-site.js';
import { readResponseBytesCapped, writeJsonAtomic } from '../common/http.js';
import { encodedBody, gzipBody } from '../common/compress.js';
import { providerUserAgent } from '../common/userAgent.js';
import { readZipEntry } from '../common/zip.js';

/**
 * Element sets for classified satellites (KH-11/USA, NROL, NOSS, Mentor…)
 * that the public catalogs leave out, from amateur visual observers: Mike
 * McCants' files, kept from SeeSat-L observations (https://www.mmccants.org/).
 * Credit: "Amateur Optical Tracking (SeeSat-L)".
 *
 * - `classfd.tle`: every object observed, some with element sets years old.
 * - `inttles.tle`: the objects followed now, propagated to the current day.
 *
 * This is a hobbyist server, so browsers never fetch it: this route does, at
 * most once per FRESH_MS while it answers, asking each file with its last
 * ETag so an unchanged file costs a 304. Both files are merged into one
 * three-line catalog (merge rules: mergeAmateurElementSets). The result is
 * kept in memory and on disk; when the server fails, the last good copy is
 * served marked STALE-ERROR (while it is under MAX_ELEMENT_AGE_MS old; after
 * that the route answers 502) and the route waits FAILURE_COOLDOWN_MS before
 * asking again.
 */

/** The route the satellites layer's `classified` group reads. */
export const AMATEUR_SATELLITES_ROUTE = '/api/satellites/classified';
/** The observers' files, each a zip holding one three-line TLE file. */
export const AMATEUR_SATELLITE_FILES = Object.freeze([
  Object.freeze({
    id: 'classfd',
    url: amateurElementSetsUrl('classfd').toString(),
    entry: 'classfd.tle',
  }),
  Object.freeze({
    id: 'inttles',
    url: amateurElementSetsUrl('inttles').toString(),
    entry: 'inttles.tle',
  }),
]);
/** How long a merged catalog is served before the files are asked again. */
export const FRESH_MS = 12 * 3600_000;
/** How long the route waits after a failed refresh before asking again. */
export const FAILURE_COOLDOWN_MS = 2 * 3600_000;
/** Element sets with an epoch older than this are left out: SGP4 drifts. */
export const MAX_ELEMENT_AGE_MS = 30 * 24 * 3600_000;
/** How far ahead an epoch may lie: past this it is a typo, and would always win as newest. */
export const MAX_ELEMENT_LEAD_MS = 24 * 3600_000;
/** Each zip measures ~25 KB and its TLE file ~75 KB; these bound a runaway. */
const MAX_ZIP_BYTES = 2 * 1024 * 1024;
const MAX_TLE_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const DISK_NAME = 'amateur-satellites.json';

/** A TLE epoch (line 1 columns 19–32, YYDDD.DDDDDDDD) as epoch ms, or NaN. */
export function tleEpochMs(line1) {
  const field = String(line1).slice(18, 32);
  const match = /^(\d{2})(\d{3}\.\d+)$/.exec(field.trim());
  if (!match) return Number.NaN;
  const shortYear = Number(match[1]);
  const year = shortYear >= 57 ? 1900 + shortYear : 2000 + shortYear;
  const day = Number(match[2]);
  if (!(day >= 1 && day < 367)) return Number.NaN;
  return Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
}

/**
 * Merge the observers' TLE files into one catalog: the newest element set of
 * each catalog number across every file, sets older than MAX_ELEMENT_AGE_MS,
 * more than MAX_ELEMENT_LEAD_MS ahead, or that SGP4 cannot read left out, sorted by catalog number, as three-line
 * text with names trimmed. Throws when nothing current is left: an empty
 * catalog would read as "no classified satellites" rather than a failure.
 * @param {string[]} texts
 * @param {number} nowMs
 * @returns {string}
 */
export function mergeAmateurElementSets(texts, nowMs) {
  const newest = new Map(); // catalog number -> { epoch, set }
  for (const text of texts)
    for (const set of parseTleText(text)) {
      const number = tleCatalogNumber(set.line1);
      const epoch = tleEpochMs(set.line1);
      if (number === null || !Number.isFinite(epoch)) continue;
      if (nowMs - epoch > MAX_ELEMENT_AGE_MS) continue;
      if (epoch - nowMs > MAX_ELEMENT_LEAD_MS) continue;
      let satrec;
      try {
        satrec = satrecFromElements(set);
      } catch {
        continue;
      }
      if (!satrec || satrec.error !== 0) continue;
      const held = newest.get(number);
      if (!held || epoch > held.epoch) newest.set(number, { epoch, set });
    }
  if (!newest.size) throw new Error('no current element sets');
  return (
    [...newest.entries()]
      .sort(([a], [b]) => a - b)
      .map(([number, { set }]) =>
        [set.name.trim() || String(number), set.line1, set.line2].join('\n'),
      )
      .join('\n') + '\n'
  );
}

/**
 * Vite plugin: GET /api/satellites/classified, the merged catalog as
 * text/plain, with `x-tle-cache` HIT, MISS or STALE-ERROR like the other
 * element-set routes.
 * @param {{cacheDir?: string}} [options]
 * @returns {import('vite').Plugin}
 */
export function amateurSatellitesProxy({
  cacheDir = path.join(process.cwd(), '.gev-cache'),
} = {}) {
  const diskPath = path.join(cacheDir, DISK_NAME);
  /** @type {{at: number, body: string, files: Record<string, {etag: string|null, text: string}>}|null} */
  let mem = null;
  let inflight = null;
  let cooldownUntil = 0;
  const gzipped = new WeakMap();
  const gzipEntry = (entry) => {
    if (!gzipped.has(entry))
      gzipped.set(
        entry,
        gzipBody(entry.body).catch(() => null),
      );
    return gzipped.get(entry);
  };

  async function restoreFromDisk() {
    let saved = null;
    try {
      const parsed = JSON.parse(await fsp.readFile(diskPath, 'utf8'));
      if (
        typeof parsed?.body === 'string' &&
        Number.isFinite(parsed?.at) &&
        parsed.files &&
        typeof parsed.files === 'object'
      )
        saved = parsed;
    } catch {
      /* no disk cache yet */
    }
    // A refresh can finish while this disk read is pending.
    if (mem) return mem;
    if (saved) mem = saved;
    return saved;
  }

  async function writeDisk(entry) {
    try {
      await fsp.mkdir(cacheDir, { recursive: true });
      await writeJsonAtomic(diskPath, entry);
    } catch {
      console.warn('[amateur-satellites] cache write failed');
    }
  }

  /** One file's TLE text: the held text on a 304, else the unzipped body. */
  async function fetchFile(file, held, signal) {
    const res = await fetch(file.url, {
      signal,
      headers: {
        'User-Agent': providerUserAgent('amateur-satellites'),
        ...(held?.etag && held.text ? { 'If-None-Match': held.etag } : {}),
      },
    });
    if (res.status === 304 && held?.text) {
      void res.body?.cancel().catch(() => {});
      return held;
    }
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryMs = providerCooldownMs(res);
      void res.body?.cancel().catch(() => {});
      throw error;
    }
    const zip = await readResponseBytesCapped(res, MAX_ZIP_BYTES, signal);
    const text = new TextDecoder().decode(
      await readZipEntry(zip, { maxBytes: MAX_TLE_BYTES, name: file.entry }),
    );
    // Each file must hold element sets, whatever their age: a broken file must
    // not shrink the catalog to the other file's satellites.
    if (!parseTleText(text).length)
      throw new Error(`${file.entry} holds no element sets`);
    return { etag: res.headers.get('etag'), text };
  }

  async function fetchUpstream(previous) {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const files = {};
    // One after the other: two requests at once is more than this server needs.
    for (const file of AMATEUR_SATELLITE_FILES)
      files[file.id] = await fetchFile(
        file,
        previous?.files?.[file.id],
        signal,
      );
    const at = Date.now();
    const body = mergeAmateurElementSets(
      AMATEUR_SATELLITE_FILES.map((file) => files[file.id].text),
      at,
    );
    return { at, body, files };
  }

  /** Refresh from the observers' server, single-flight; null on failure. */
  function refresh(previous) {
    inflight ??= fetchUpstream(previous)
      .then(async (fresh) => {
        mem = fresh;
        await writeDisk(fresh);
        return fresh;
      })
      .catch((error) => {
        cooldownUntil =
          Date.now() + Math.max(FAILURE_COOLDOWN_MS, error?.retryMs || 0);
        console.warn(
          '[amateur-satellites] refresh failed — serving cache if any',
        );
        return null;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  const handler = async (req, res) => {
    // Keyless and needed to render the satellites layer: refuse cross-site
    // browsers but keep the documented reverse-proxy deployment working.
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    const rest = String(req.url || '').split('?')[0];
    if (rest !== '' && rest !== '/') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    const send = async (status, body, cacheStatus, entry) => {
      if (res.headersSent) return;
      const encoded =
        entry && body === entry.body
          ? encodedBody(req, body, await gzipEntry(entry))
          : { body, headers: {} };
      if (res.headersSent) return;
      res.writeHead(status, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...encoded.headers,
        'x-tle-cache': cacheStatus,
        'Cache-Control': 'no-store',
        ...(entry
          ? { 'X-TLE-Cached-At': new Date(entry.at).toISOString() }
          : {}),
        ...(Date.now() < cooldownUntil
          ? {
              'Retry-After': String(
                Math.ceil((cooldownUntil - Date.now()) / 1000),
              ),
            }
          : {}),
      });
      res.end(encoded.body);
    };
    try {
      const entry = mem ?? (await restoreFromDisk());
      if (entry && Date.now() - entry.at < FRESH_MS) {
        await send(200, entry.body, 'HIT', entry);
        return;
      }
      // A copy older than its oldest element sets may be is not served on
      // failure: every set in it would be out of date.
      const stale =
        entry && Date.now() - entry.at <= MAX_ELEMENT_AGE_MS ? entry : null;
      if (Date.now() < cooldownUntil) {
        await send(
          stale ? 200 : 502,
          stale?.body || 'classified satellites cooling down',
          stale ? 'STALE-ERROR' : 'NONE',
          stale,
        );
        return;
      }
      // The old copy's ETags still save a download when nothing changed.
      const fresh = await refresh(entry);
      if (fresh) await send(200, fresh.body, 'MISS', fresh);
      else if (stale) await send(200, stale.body, 'STALE-ERROR', stale);
      else
        await send(
          502,
          'classified satellites fetch failed and no cache available',
          'NONE',
        );
    } catch {
      console.error('[amateur-satellites] request failed');
      await send(500, 'classified satellites proxy error', 'ERROR');
    }
  };

  const installMiddleware = (server) => {
    server.middlewares.use(AMATEUR_SATELLITES_ROUTE, handler);
  };
  return {
    name: 'amateur-satellites-proxy',
    configureServer: installMiddleware,
    configurePreviewServer: installMiddleware,
  };
}
