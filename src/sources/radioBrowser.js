import { normalizeRadioCountryInput } from '../data/radioCountry.js';
import { publicHttpsUrl } from './httpUrl.js';

export {
  isNonGlobalIpv4,
  publicHttpsUrl as publicRadioHttpsUrl,
} from './httpUrl.js';

export const RADIO_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function cleanRadioText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Normalize a station/filter tag and cap its final, case-folded representation. */
export function normalizeRadioTag(value) {
  return cleanRadioText(
    String(value ?? '')
      .toLowerCase()
      .replace(/[_-]+/g, ' '),
    80,
  );
}

/**
 * Normalize one Radio Browser station and omit favicons and unsafe streams.
 * @param {object} raw Directory record.
 * @param {object} [options]
 * @param {(value: unknown) => string|null} [options.normalizeUrl] URL admission
 *   policy, applied to both stream and homepage; returns a safe URL or null.
 */
export function normalizeRadioBrowserStation(
  raw,
  { normalizeUrl = publicHttpsUrl } = {},
) {
  const id = cleanRadioText(raw?.stationuuid, 40).toLowerCase();
  const lat =
    raw?.geo_lat === null || raw?.geo_lat === '' ? null : Number(raw?.geo_lat);
  const lon =
    raw?.geo_long === null || raw?.geo_long === ''
      ? null
      : Number(raw?.geo_long);
  const codec = cleanRadioText(raw?.codec, 16).toUpperCase();
  const streamUrl = normalizeUrl(raw?.url_resolved || raw?.url);
  if (
    !RADIO_UUID_RE.test(id) ||
    Number(raw?.lastcheckok) !== 1 ||
    Number(raw?.hls) === 1 ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lon) ||
    lon < -180 ||
    lon > 180 ||
    !/^(?:MP3|AAC(?:\+|-LC|-HE)?|HE-AAC)$/i.test(codec) ||
    !streamUrl
  )
    return null;

  const name = cleanRadioText(raw?.name, 140);
  if (!name) return null;
  const tags = String(raw?.tags ?? '')
    .split(',')
    .map(normalizeRadioTag)
    .filter(Boolean)
    .filter((tag, index, all) => all.indexOf(tag) === index)
    .slice(0, 24);
  const languages = String(raw?.language ?? '')
    .split(',')
    .map((language) => cleanRadioText(language, 40))
    .filter(Boolean)
    .slice(0, 8);
  const rawCountryCode = cleanRadioText(raw?.countrycode, 2).toUpperCase();
  const normalizedCode = normalizeRadioCountryInput(rawCountryCode);
  const normalizedCountry =
    normalizedCode.valid && !normalizedCode.empty
      ? normalizedCode
      : normalizeRadioCountryInput(cleanRadioText(raw?.country, 80));
  const bitrate = Number(raw?.bitrate);
  return {
    id,
    name,
    lat,
    lon,
    streamUrl,
    homepage: normalizeUrl(raw?.homepage),
    tags,
    languages,
    state: cleanRadioText(raw?.state, 80),
    country:
      normalizedCountry.valid && !normalizedCountry.empty
        ? normalizedCountry.name
        : cleanRadioText(raw?.country, 80),
    countryCode: normalizedCountry.valid ? normalizedCountry.code : '',
    metadataTrust: 'untrusted-community',
    codec,
    bitrate:
      Number.isInteger(bitrate) && bitrate >= 8 && bitrate <= 1024
        ? bitrate
        : null,
    clickCount: Math.max(0, Math.min(10_000_000, Number(raw?.clickcount) || 0)),
  };
}

export function publicRadioStation(station) {
  return {
    id: station.id,
    name: station.name,
    lat: station.lat,
    lon: station.lon,
    streamUrl: station.streamUrl,
    homepage: station.homepage,
    tags: station.tags,
    languages: station.languages,
    state: station.state,
    country: station.country,
    countryCode: station.countryCode,
    metadataTrust: station.metadataTrust,
    codec: station.codec,
    bitrate: station.bitrate,
  };
}
