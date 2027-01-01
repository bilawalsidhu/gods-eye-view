import {
  epoch,
  finite,
  httpError,
  LiveSourceError,
  readResponse,
} from './contract.js';
import {
  normalizeAircraftTrack,
  openSkySnapshot,
  readsbSnapshot,
  readsbIdentities,
} from './aircraft.js';
import { createAircraftTypeLookup } from './aircraftTypes.js';
import { normalizeVesselTrack, vesselSnapshot } from './vessels.js';
import { parsePlanespottersPhoto } from '../../data/planespottersPhoto.js';
import {
  categoryMembersUrl,
  imageInfoUrl,
  imoCategoryTitle,
  parseCommonsVesselPhoto,
  readCategoryMembers,
  readImageInfo,
  readWikidataEntity,
  readWikidataSearch,
  VESSEL_PROPERTIES,
  vesselPhotoIds,
  WIKIMEDIA_HEADERS,
  wikidataEntityUrl,
  wikidataSearchUrl,
} from '../../data/commonsVesselPhoto.js';

const defaultFetch = (...args) => globalThis.fetch(...args);
const header = (response, name) => response.headers?.get?.(name);

/** Planespotters' public photo lookup, called straight from the browser (it
 *  answers with `access-control-allow-origin: *`). */
const PLANESPOTTERS_PHOTOS = 'https://api.planespotters.net/pub/photos/hex/';
/** A photo is decoration: a slow answer gives up rather than hold an
 *  enrichment slot. */
const PHOTO_TIMEOUT_MS = 8000;
// A category response may list up to 500 members.
const WIKIMEDIA_ANSWER_MAX_BYTES = 512 * 1024;

/** The tracked plane's Planespotters photo, read and host-checked. */
async function planespottersPhoto(fetchImpl, hex, signal) {
  const id = String(hex || '').toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(id))
    throw new LiveSourceError('unsupported', 'Enrichment unavailable');
  const timeout = AbortSignal.timeout(PHOTO_TIMEOUT_MS);
  const { response, payload } = await readResponse(
    fetchImpl,
    PLANESPOTTERS_PHOTOS + id,
    {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      credentials: 'omit',
    },
    'Planespotters',
  );
  if (!response.ok) throw httpError(response, 'Planespotters');
  return parsePlanespottersPhoto(payload);
}

/**
 * A vessel's photo from Wikimedia Commons, found through Wikidata, read and
 * host-checked. The lookup stops at the first photo that passes the checks:
 * 1. the image (P18) of the Wikidata item with the vessel's IMO (P458); when
 *    that gives no photo, the image of the item with its MMSI (P587), unless
 *    it is the same item. An item that names an IMO other than the vessel's
 *    is skipped, its image and its Commons category both. Each
 *    `haswbstatement` search must identify a single item;
 * 2. a photo (a JPEG file) of the Commons category `IMO <imo>`, else of its
 *    first subcategory (an IMO category holds one per name the ship has
 *    carried);
 * 3. a photo of each item's Commons category (P373), the same way.
 * Each step asks each service at most once. Both services are keyless and
 * answer cross-origin, so the browser asks them straight, without
 * credentials. A refusal (HTTP 403 or 429) ends the lookup at once with that
 * error; another failed step (an error status, an error answer, or an answer
 * that is not JSON) does not stop the others, and when no step found a photo
 * the first failure is thrown. Either way the lookup is asked again later
 * instead of being taken as a final miss.
 * @param {Function} fetchImpl fetch.
 * @param {{imo?: string, mmsi?: string}} ids The vessel's seven-digit IMO
 *   number and nine-digit MMSI; either may be missing.
 * @param {AbortSignal} [signal] Abort signal.
 * @returns {Promise<object>} A `parseCommonsVesselPhoto` result.
 */
export async function fetchCommonsVesselPhoto(fetchImpl, ids, signal) {
  const { imo, mmsi } = vesselPhotoIds(ids);
  if (!imo && !mmsi)
    throw new LiveSourceError('unsupported', 'Enrichment unavailable');
  let failure = null;
  /** One answer's payload, or null when the request failed. */
  async function read(url, source) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(PHOTO_TIMEOUT_MS);
    let response, payload;
    try {
      ({ response, payload } = await readResponse(
        fetchImpl,
        url,
        {
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          credentials: 'omit',
          headers: { ...WIKIMEDIA_HEADERS },
        },
        source,
        { maxBytes: WIKIMEDIA_ANSWER_MAX_BYTES },
      ));
    } catch (error) {
      signal?.throwIfAborted();
      failure ??= error;
      return null;
    }
    // Refused: asking anything more now would only be refused too.
    if (response.status === 403 || response.status === 429)
      throw httpError(response, source);
    if (
      !response.ok ||
      !payload ||
      typeof payload !== 'object' ||
      payload.error
    ) {
      failure ??= response.ok
        ? new LiveSourceError('unavailable', `${source} error`, { source })
        : httpError(response, source);
      return null;
    }
    return payload;
  }
  /** The first of `titles` that is a photo. */
  async function photoOf(titles) {
    if (!titles.length) return null;
    const payload = await read(imageInfoUrl(titles), 'Wikimedia Commons');
    const photo = readImageInfo(payload, titles);
    return photo.found ? photo : null;
  }
  /** A photo among a category's files, else among its first subcategory's. */
  async function categoryPhoto(category) {
    const { files, subcategories } = readCategoryMembers(
      await read(categoryMembersUrl(category), 'Wikimedia Commons'),
    );
    const photo = await photoOf(files);
    if (photo || !subcategories.length) return photo;
    const members = readCategoryMembers(
      await read(categoryMembersUrl(subcategories[0]), 'Wikimedia Commons'),
    );
    return photoOf(members.files);
  }
  /** The unique Wikidata item whose `property` statement is `value`. */
  async function itemWith(property, value) {
    return readWikidataSearch(
      await read(wikidataSearchUrl(property, value), 'Wikidata'),
    );
  }

  /** The item's image and Commons category, and the photo its image is. */
  async function itemPhoto(item, accept = () => true) {
    const {
      image,
      category,
      imos = [],
    } = readWikidataEntity(
      await read(wikidataEntityUrl(item), 'Wikidata'),
      item,
    );
    if (!accept(imos)) return {};
    return { photo: image ? await photoOf([image]) : null, category, imos };
  }

  // Each category maps to the IMO a photo of it confirms ('' for none).
  const categories = new Map(imo ? [[imoCategoryTitle(imo), imo]] : []);
  const imoItem = imo ? await itemWith(VESSEL_PROPERTIES.imo, imo) : null;
  let photo = null;
  let confirmedImo = '';
  if (imoItem) {
    // An item that also names another IMO is not this vessel's.
    const found = await itemPhoto(imoItem, (imos) =>
      imos.every((value) => value === imo),
    );
    photo = found.photo;
    if (photo) confirmedImo = imo;
    if (found.category) categories.set(found.category, imo);
  }
  if (!photo && mmsi) {
    const mmsiItem = await itemWith(VESSEL_PROPERTIES.mmsi, mmsi);
    if (mmsiItem && mmsiItem !== imoItem) {
      const found = await itemPhoto(
        mmsiItem,
        (imos) =>
          !imo ||
          (imos.length === 1 && imos[0] === imo) ||
          (!imoItem && imos.length === 0),
      );
      photo = found.photo;
      const matchedImo = found.imos?.length === 1 ? found.imos[0] : '';
      if (photo) confirmedImo = matchedImo;
      if (found.category && !categories.has(found.category))
        categories.set(found.category, matchedImo);
    }
  }
  for (const [title, categoryImo] of categories) {
    if (photo) break;
    photo = await categoryPhoto(title);
    if (photo) confirmedImo = categoryImo;
  }
  if (photo) {
    const checked = parseCommonsVesselPhoto(photo);
    return checked.found && confirmedImo
      ? { ...checked, confirmedImo }
      : checked;
  }
  if (failure) throw failure;
  return parseCommonsVesselPhoto(null);
}

function openSkyError(response) {
  const error = httpError(response, 'Flights');
  const mode = String(
    header(response, 'x-opensky-auth-mode-used') ||
      header(response, 'x-opensky-auth') ||
      '',
  ).toLowerCase();
  const reason = String(
    header(response, 'x-opensky-auth-reason') || '',
  ).toLowerCase();
  if (response.status === 429 && (!mode || mode === 'anon'))
    error.message = 'OpenSky rate limited (anonymous)';
  if (response.status === 401 || response.status === 403) {
    const reasons = {
      oauth_invalid_or_missing: 'OpenSky OAuth client missing/invalid',
      oauth_invalid_credentials: 'OpenSky OAuth rejected credentials',
      missing_oauth_creds: 'OpenSky auth missing',
      auth_required: 'OpenSky auth required',
      forced_anonymous: 'OpenSky auth required',
    };
    error.message =
      reasons[reason] ||
      (/^(oauth_|basic_)/.test(reason)
        ? 'OpenSky auth invalid'
        : mode === 'anon'
          ? 'OpenSky auth required'
          : 'OpenSky auth failed');
  }
  return error;
}

/**
 * The provider a feed response names in `X-Feed-Source`, so a server that
 * answers a feed route from another provider is reported as that provider.
 */
function feedSource(response, fallback) {
  const named = header(response, 'x-feed-source');
  return typeof named === 'string' && named.trim()
    ? named.trim().slice(0, 80)
    : fallback;
}

/** The flights feed (/api/flights); no request starts during construction. */
export function createFlightSource({
  fetchImpl = defaultFetch,
  now = () => Date.now(),
} = {}) {
  const types = createAircraftTypeLookup({ fetchImpl, now });
  return {
    // i18n-ignore: feed source name, replaced by the provider from each snapshot and reported to AI tools
    label: 'Flights',
    async getSnapshot(query = {}, { signal } = {}) {
      const params = new URLSearchParams();
      if (Number.isFinite(query.latitude) && Number.isFinite(query.longitude)) {
        params.set('lat', query.latitude.toFixed(4));
        params.set('lon', query.longitude.toFixed(4));
      }
      const { response, payload } = await readResponse(
        fetchImpl,
        `/api/flights${params.size ? '?' + params : ''}`,
        { signal },
        'Flights',
      );
      if (!response.ok) throw openSkyError(response);
      const snapshot = openSkySnapshot(payload, {
        // A fallback provider names itself in X-Flight-Source.
        source:
          header(response, 'x-flight-source') ||
          feedSource(response, 'Flights'),
        coverage:
          header(response, 'x-flight-coverage') ||
          'worldwide upstream snapshot',
        now: now(),
      });
      await types.fill(snapshot.records, { signal });
      return { ...snapshot, status: response.status };
    },
    async getTrack(reference, { signal } = {}) {
      const { response, payload } = await readResponse(
        fetchImpl,
        '/api/flights/track?icao24=' + encodeURIComponent(reference),
        { signal },
        'Flights',
      );
      if (!response.ok) throw httpError(response, 'Flights');
      return {
        records: normalizeAircraftTrack(payload?.path),
        complete: false,
      };
    },
    async getEnrichment(query, { signal } = {}) {
      if (query.kind === 'photo')
        return planespottersPhoto(fetchImpl, query.id, signal);
      if (!['type', 'route'].includes(query.kind))
        throw new LiveSourceError('unsupported', 'Enrichment unavailable');
      // The aircraft type database answers types without adsbdb's rate
      // bound; adsbdb covers routes and the aircraft the database lacks.
      if (query.kind === 'type') {
        const local = await types.lookup(query.id, { signal });
        if (local) return { found: true, ...local };
      }
      const { response, payload } = await readResponse(
        fetchImpl,
        `/api/adsbdb/${query.kind}/${encodeURIComponent(query.id)}`,
        { signal },
        'adsbdb',
      );
      if (!response.ok) throw httpError(response, 'adsbdb');
      return payload;
    },
  };
}

export function createMilitarySource({
  fetchImpl = defaultFetch,
  now = () => Date.now(),
} = {}) {
  return {
    // i18n-ignore: feed source name, replaced by the provider from each snapshot and reported to AI tools
    label: 'Military aircraft',
    async getIdentities(_query = {}, { signal } = {}) {
      const { response, payload } = await readResponse(
        fetchImpl,
        '/api/military',
        { signal },
        'Military aircraft',
      );
      if (!response.ok) throw httpError(response, 'Military aircraft');
      return readsbIdentities(payload);
    },
    async getSnapshot(_query = {}, { signal } = {}) {
      const { response, payload } = await readResponse(
        fetchImpl,
        '/api/military',
        { signal },
        'Military aircraft',
      );
      if (!response.ok) throw httpError(response, 'Military aircraft');
      const age = finite(header(response, 'x-feed-age-ms'));
      return {
        ...readsbSnapshot(payload, {
          source: feedSource(response, 'Military aircraft'),
          observedAtMs: now() - (age != null && age > 0 ? age : 0),
          now: now(),
          stale: header(response, 'x-feed-cache') === 'STALE',
        }),
        status: response.status,
      };
    },
    // ADSB.lol does not expose a supported live-history endpoint. Omitting
    // optional getTrack keeps the tracking layer on its accumulated trail.
  };
}

export function createVesselSource({
  fetchImpl = defaultFetch,
  apiUrl = '/api/vessels',
  origin = () => globalThis.location?.origin || 'http://localhost',
  now = () => Date.now(),
} = {}) {
  return {
    // i18n-ignore: feed source name, replaced by the provider from each snapshot and reported to AI tools
    label: 'Vessels',
    async getSnapshot({ maxRows = 12000, area } = {}, { signal } = {}) {
      const url = new URL(apiUrl, origin());
      url.searchParams.set('maxRows', String(maxRows));
      // An area asks for the vessels around a point; servers that hold every
      // vessel may ignore it, since callers still keep only what they need.
      if (
        Number.isFinite(area?.lat) &&
        Number.isFinite(area?.lon) &&
        Number.isFinite(area?.radiusKm)
      ) {
        url.searchParams.set('lat', area.lat.toFixed(5));
        url.searchParams.set('lon', area.lon.toFixed(5));
        url.searchParams.set('radius_km', area.radiusKm.toFixed(1));
      }
      const { response, payload } = await readResponse(
        fetchImpl,
        url.toString(),
        { signal, cache: 'no-store' },
        'Vessels',
      );
      if (!response.ok) {
        const error = httpError(response, 'Vessels');
        const reasons = {
          'missing-key': 'AISSTREAM_API_KEY not set',
          'auth-failed': 'API key rejected — check AISSTREAM_API_KEY',
          unsupported: 'live feed unsupported',
          error: 'feed down',
          closed: 'feed disconnected',
        };
        error.message = reasons[payload?.status] || error.message;
        // No key is not an outage: the feed waits for one.
        if (payload?.status === 'missing-key') error.code = 'key-required';
        throw error;
      }
      const capped =
        typeof payload?.truncated === 'boolean'
          ? payload.truncated
          : payload?.countScope === 'truncated';
      const totalCount =
        capped &&
        Number.isSafeInteger(payload.totalCount) &&
        payload.totalCount > 0
          ? payload.totalCount
          : null;
      const clockOffsetMs = Number.isFinite(payload?.now)
        ? now() - payload.now
        : 0;
      const rawTotalCountAt =
        totalCount && typeof payload.totalCountAt === 'string'
          ? epoch(Date.parse(payload.totalCountAt))
          : null;
      return {
        ...vesselSnapshot(payload, { source: feedSource(response, 'Vessels') }),
        // Require the endpoint to confirm worldwide coverage before Context
        // uses it to certify a count.
        loadedCountArea:
          !capped && payload?.countScope === 'worldwide' ? null : undefined,
        capped,
        totalCount,
        totalCountAt:
          rawTotalCountAt === null ? null : rawTotalCountAt + clockOffsetMs,
        // Only a response's own total is compared with its rows. A cut that
        // omits it never borrows the separately configured summary.
        totalCountWorldwide:
          totalCount !== null &&
          ['truncated', 'worldwide'].includes(payload.countScope),
        status: response.status,
      };
    },
    async getEnrichment(query, { signal } = {}) {
      if (query.kind !== 'photo')
        throw new LiveSourceError('unsupported', 'Enrichment unavailable');
      return fetchCommonsVesselPhoto(
        fetchImpl,
        { imo: query.imo, mmsi: query.mmsi ?? query.id },
        signal,
      );
    },
    async getTrack(reference, { signal } = {}) {
      const { response, payload } = await readResponse(
        fetchImpl,
        '/api/vessels/track?mmsi=' + encodeURIComponent(reference),
        { signal },
        'Vessels',
      );
      if (!response.ok) throw httpError(response, 'Vessels');
      return {
        records: normalizeVesselTrack(payload?.samples),
        complete: false,
      };
    },
  };
}
