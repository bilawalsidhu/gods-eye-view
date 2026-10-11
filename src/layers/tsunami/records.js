/** Tsunami bulletin levels, least severe first. */
export const TSUNAMI_LEVELS = Object.freeze([
  'INFORMATION',
  'WATCH',
  'ADVISORY',
  'THREAT',
  'WARNING',
]);
/** The two US tsunami warning centres and the feed each publishes. */
export const TSUNAMI_CENTERS = Object.freeze({
  NTWC: 'PAAQ',
  PTWC: 'PHEB',
});

const text = (value) => {
  const trimmed =
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return trimmed || null;
};
const tag = (xml, name) =>
  text(new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]);
const field = (xml, label) =>
  text(
    new RegExp(`<strong>${label}:\\s*</strong>\\s*([^<]*)`, 'i').exec(xml)?.[1],
  );

function bulletinUrl(entry) {
  const href = /<link rel="alternate"[^>]*href="\s*([^"\s]+)\s*"/.exec(
    entry,
  )?.[1];
  try {
    const url = new URL(href ?? '');
    return url.protocol === 'https:' &&
      url.hostname === 'www.tsunami.gov' &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/**
 * Read the bulletins in one tsunami warning centre Atom feed.
 *
 * Only named scalar fields are read; no markup is passed on. Each entry is a
 * bulletin about one earthquake, positioned at its epicentre, not at the
 * coasts the bulletin covers. Returns null when the document is not a feed.
 * An entry without identity, position or time is skipped. A category the
 * layer does not know is kept with a null level: unclassified, not harmless.
 * @param {unknown} xml
 * @param {'NTWC'|'PTWC'} center
 * @returns {Array<object>|null}
 */
export function parseTsunamiFeed(xml, center) {
  if (
    typeof xml !== 'string' ||
    !xml.includes('<feed') ||
    !(center in TSUNAMI_CENTERS)
  )
    return null;
  const [head, ...entries] = xml.split('<entry>');
  const headline = tag(head, 'title');
  const rows = [];
  const ids = new Set();
  for (const entry of entries) {
    const id = /^urn:uuid:([0-9a-f-]{36})$/i.exec(tag(entry, 'id') ?? '')?.[1];
    const lat = Number(tag(entry, 'geo:lat') ?? NaN);
    const lon = Number(tag(entry, 'geo:long') ?? NaN);
    const issuedAtMs = Date.parse(tag(entry, 'updated') ?? '');
    if (
      !id ||
      ids.has(id) ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180 ||
      !Number.isFinite(issuedAtMs)
    )
      continue;
    ids.add(id);
    const category = field(entry, 'Category');
    const level = category?.toUpperCase() ?? null;
    const magnitude = /^(\d+(?:\.\d+)?)/.exec(
      field(entry, 'Preliminary Magnitude') ?? '',
    )?.[1];
    rows.push({
      stableId: `${center}:${id.toLowerCase()}`,
      center,
      level: TSUNAMI_LEVELS.includes(level) ? level : null,
      category,
      region: tag(entry, 'title') ?? field(entry, 'Affected Region'),
      headline,
      magnitude: magnitude ? Number(magnitude) : null,
      lat,
      lon,
      issuedAtMs,
      url: bulletinUrl(entry),
    });
  }
  return rows;
}

/** 0 for information or unclassified; 1-4 for watch, advisory, threat, warning. */
export function tsunamiSeverity(row) {
  return Math.max(0, TSUNAMI_LEVELS.indexOf(row?.level));
}

const nullable = (value, ok) => value === null || ok(value);

/**
 * Validate a snapshot from the same-origin tsunami route. Returns null when
 * the payload or any row is malformed, so the last good snapshot is kept.
 * @param {unknown} payload `{ rows }` as served by `/api/tsunami`.
 */
export function normalizeTsunamiSnapshot(payload) {
  if (!Array.isArray(payload?.rows)) return null;
  const rows = [];
  const ids = new Set();
  for (const row of payload.rows) {
    if (
      typeof row?.stableId !== 'string' ||
      !/^(NTWC|PTWC):[0-9a-f-]{36}$/.test(row.stableId) ||
      ids.has(row.stableId) ||
      row.center !== row.stableId.split(':')[0] ||
      !nullable(row.level, (level) => TSUNAMI_LEVELS.includes(level)) ||
      !Number.isFinite(row.lat) ||
      Math.abs(row.lat) > 90 ||
      !Number.isFinite(row.lon) ||
      Math.abs(row.lon) > 180 ||
      !Number.isFinite(row.issuedAtMs) ||
      !nullable(row.magnitude, Number.isFinite)
    )
      return null;
    ids.add(row.stableId);
    let url = null;
    try {
      const parsed = new URL(row.url ?? '');
      if (parsed.protocol === 'https:' && parsed.hostname === 'www.tsunami.gov')
        url = parsed.href;
    } catch {
      url = null;
    }
    rows.push({
      stableId: row.stableId,
      center: row.center,
      level: row.level,
      category: text(row.category),
      region: text(row.region),
      headline: text(row.headline),
      magnitude: row.magnitude,
      lat: row.lat,
      lon: row.lon,
      issuedAtMs: row.issuedAtMs,
      url,
    });
  }
  return rows;
}
