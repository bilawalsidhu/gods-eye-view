import { eraOf } from './eras.js';

export const UFO115_FEED_URL =
  'https://ufo115.com/evidence-timeline/incidents-index.json';
export const UFO115_ARCHIVE_URL = 'https://ufo115.com/evidence-timeline';

const ALLOWED_PROTOCOLS = new Set(['https:']);

function safeHttpsUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/\s*\[\d+\]/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseYear(item) {
  if (Number.isInteger(item?.year)) return item.year;
  const match = /^(\d{4})/.exec(String(item?.date || ''));
  return match ? Number(match[1]) : null;
}

/**
 * Normalize one incident entry from the UFO115 Evidence Timeline JSON feed.
 * Returns null if the entry lacks valid coordinates or a title.
 */
export function normalizeUfoRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lat = Number(raw.location?.lat ?? raw.lat);
  const lng = Number(raw.location?.lng ?? raw.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  const name = cleanText(raw.name || raw.historical_name);
  if (!name) return null;
  const url = safeHttpsUrl(raw.url) || UFO115_ARCHIVE_URL;
  const slug =
    typeof raw.slug === 'string' && raw.slug.trim()
      ? raw.slug.trim()
      : url.split('/').filter(Boolean).pop() || String(raw.id || name);
  const id = String(raw.id || slug);
  const year = parseYear(raw);
  const image = safeHttpsUrl(raw.image || raw.heroUrl);
  const bullets = Array.isArray(raw.bullets)
    ? raw.bullets.map(cleanText).filter(Boolean).slice(0, 4)
    : [];
  const categories = Array.isArray(raw.categories)
    ? raw.categories.map((c) => cleanText(c).replace(/_/g, ' ')).filter(Boolean)
    : [];
  const record = {
    id,
    slug,
    name,
    editorialTitle: cleanText(raw.editorialTitle),
    date: typeof raw.date === 'string' ? raw.date.slice(0, 10) : '',
    year,
    place: cleanText(raw.location?.place),
    region: cleanText(raw.location?.region),
    country: cleanText(raw.location?.country),
    lat,
    lng,
    lon: lng,
    categories,
    classification: cleanText(raw.classification || 'documented'),
    summary: cleanText(raw.summary),
    bullets,
    image,
    imageAlt: cleanText(raw.imageAlt) || name,
    url,
    lastReviewed:
      typeof raw.lastReviewed === 'string' ? raw.lastReviewed.slice(0, 10) : '',
  };
  return { ...record, era: eraOf(record) };
}

/**
 * Normalize a full UFO115 incidents-index.json payload into valid records.
 * Returns null if the payload does not contain an incidents array.
 */
export function normalizeUfoSnapshot(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.incidents)
      ? payload.incidents
      : null;
  if (!list) return null;
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const rec = normalizeUfoRecord(item);
    if (!rec || seen.has(rec.id)) continue;
    seen.add(rec.id);
    out.push(rec);
  }
  return out;
}
