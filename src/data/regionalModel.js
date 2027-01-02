import { greatCircleMeters } from '../geoDistance.js';

const MAX_ARTICLES = 5;

/** Station readings expire by their own observation clock, including on cached briefs. */
export function isRecentDmhObservation(observation, nowMs = Date.now()) {
  const stamp = Date.parse(observation?.observedAt);
  const age = nowMs - stamp;
  return (
    Number.isFinite(stamp) &&
    Number.isFinite(nowMs) &&
    age >= -5 * 60_000 &&
    age <= 90 * 60_000
  );
}

function cleanText(value, maxLength = 180) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function safeHttpUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

/** Normalize a Nominatim reverse-geocode response into cockpit-sized place context. */
export function normalizeRegionalPlace(payload) {
  const address = payload?.address || {};
  const locality = cleanText(
    address.city ||
      address.town ||
      address.village ||
      address.municipality ||
      address.hamlet ||
      address.county,
    90,
  );
  const region = cleanText(
    address.state || address.region || address.county,
    90,
  );
  const country = cleanText(address.country, 90);
  const label =
    [locality, region]
      .filter(
        (value, index, values) => value && values.indexOf(value) === index,
      )
      .join(', ') ||
    country ||
    cleanText(payload?.display_name, 120);
  if (!label) return null;
  return {
    label,
    locality: locality || null,
    region: region || null,
    country: country || null,
    countryCode: cleanText(address.country_code, 4).toUpperCase() || null,
  };
}

export {
  REGIONAL_NEWS_WINDOW_HOURS,
  googleNewsWindowOperator,
  recentRegionalArticles,
  regionalNewsWindowHours,
} from './regionalNewsWindow.js';

/** Normalize and deduplicate GDELT ArticleList output without trusting article HTML. */
export function normalizeRegionalArticles(payload, limit = MAX_ARTICLES) {
  const rows = Array.isArray(payload?.articles) ? payload.articles : [];
  const seen = new Set();
  const articles = [];
  for (const row of rows) {
    const url = safeHttpUrl(row?.url || row?.url_mobile);
    const title = cleanText(row?.title, 180);
    if (!url || !title) continue;
    const signature = `${title.toLowerCase()}|${new URL(url).hostname}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const rawDate = cleanText(row?.seendate, 32);
    const compactDate = /^(\d{8})T(\d{6})Z$/.exec(rawDate);
    const candidateDate = compactDate
      ? `${compactDate[1].slice(0, 4)}-${compactDate[1].slice(4, 6)}-${compactDate[1].slice(6, 8)}T${compactDate[2].slice(0, 2)}:${compactDate[2].slice(2, 4)}:${compactDate[2].slice(4, 6)}Z`
      : rawDate;
    const parsedMs = Date.parse(candidateDate);
    const validDate =
      Number.isFinite(parsedMs) &&
      (!compactDate ||
        new Date(parsedMs).toISOString().slice(0, 19) ===
          candidateDate.slice(0, 19));
    const publishedAt = validDate
      ? compactDate
        ? candidateDate
        : new Date(parsedMs).toISOString()
      : null;
    articles.push({
      title,
      url,
      domain: cleanText(
        row?.domain || new URL(url).hostname.replace(/^www\./, ''),
        80,
      ),
      publishedAt,
      sourceCountry: cleanText(row?.sourcecountry, 60) || null,
    });
    if (articles.length >= Math.max(1, Math.min(MAX_ARTICLES, limit))) break;
  }
  return articles;
}

/** A reported number, or null when the observation is missing or not numeric. */
function observedNumber(value) {
  if (
    value == null ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && !value.trim())
  )
    return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

/** Normalize Open-Meteo current conditions into a small source-stamped record. */
export function normalizeRegionalWeather(payload) {
  const current = payload?.current;
  if (!current || observedNumber(current.temperature_2m) == null) return null;
  const numberOrNull = observedNumber;
  // Open-Meteo reports zone-naive timestamps ("2026-08-17T00:15") in the
  // spot's own time zone, `utc_offset_seconds` from UTC (0 when asked for
  // UTC), but JS parses zoneless date-times as LOCAL: read them as UTC, then
  // take the offset off.
  const offsetSeconds = numberOrNull(payload.utc_offset_seconds);
  const zoneless =
    typeof current.time === 'string' &&
    !/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(current.time);
  const observedMs = Date.parse(zoneless ? `${current.time}Z` : current.time);
  const timeZone =
    typeof payload.timezone === 'string' && payload.timezone.trim()
      ? payload.timezone.trim()
      : null;
  return {
    observedAt: Number.isNaN(observedMs)
      ? null
      : new Date(
          observedMs - (zoneless ? (offsetSeconds ?? 0) * 1000 : 0),
        ).toISOString(),
    // The spot's time zone (IANA name) and its offset from UTC now, so the
    // panel can show local time there.
    timeZone,
    utcOffsetSeconds: offsetSeconds,
    temperatureC: numberOrNull(current.temperature_2m),
    apparentTemperatureC: numberOrNull(current.apparent_temperature),
    precipitationMm: numberOrNull(current.precipitation),
    cloudCoverPct: numberOrNull(current.cloud_cover),
    windKph: numberOrNull(current.wind_speed_10m),
    windDirectionDeg: numberOrNull(current.wind_direction_10m),
    visibilityM: numberOrNull(current.visibility),
    weatherCode: numberOrNull(current.weather_code),
  };
}

/** Translate the WMO weather code used by Open-Meteo into concise cockpit copy. */
export function weatherCodeLabel(code) {
  const value = observedNumber(code);
  if (value == null) return 'CONDITIONS UNKNOWN';
  if (value === 0) return 'CLEAR';
  if ([1, 2].includes(value)) return 'PARTLY CLOUDY';
  if (value === 3) return 'OVERCAST';
  if ([45, 48].includes(value)) return 'FOG';
  if (value >= 51 && value <= 57) return 'DRIZZLE';
  if (value >= 61 && value <= 67) return 'RAIN';
  if (value >= 71 && value <= 77) return 'SNOW';
  if (value >= 80 && value <= 82) return 'RAIN SHOWERS';
  if (value >= 85 && value <= 86) return 'SNOW SHOWERS';
  if (value >= 95) return 'THUNDERSTORM';
  return 'MIXED CONDITIONS';
}

/** Great-circle distance used to avoid refetching a regional brief every animation frame. */
export function regionalDistanceM(from, to) {
  return greatCircleMeters(
    { lat: from?.latitude, lon: from?.longitude },
    { lat: to?.latitude, lon: to?.longitude },
  );
}
