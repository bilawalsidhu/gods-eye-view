const DEFAULT_GROUPS = Object.freeze([
  'stations',
  'visual',
  'gps-ops',
  'glo-ops',
  'galileo',
  'geo',
  'starlink',
  // Imaging coverage beyond the UCS May 2023 snapshot, and science probes.
  'resource',
  'weather',
  'planet',
  'sar',
  'science',
  // The last 30 days' launches: new objects before any mission group has them.
  'last-30-days',
  // Classified satellites from amateur observers: their own route, no SATCAT.
  'classified',
]);

const DEFAULT_GROUP_SET = new Set(DEFAULT_GROUPS);
const VALID_GROUP_PATH = /^[A-Za-z0-9-]+$/;

/** Normalize optional extra group entries (`'beidou'` or `{ path, tag?, satcat? }`). */
function normalizeExtraGroups(extraGroups) {
  if (!Array.isArray(extraGroups) || !extraGroups.length) return [];
  const seen = new Set(DEFAULT_GROUP_SET);
  const normalized = [];
  for (const item of extraGroups) {
    const path =
      typeof item === 'string'
        ? item.trim()
        : typeof item?.path === 'string'
          ? item.path.trim()
          : '';
    if (!path || !VALID_GROUP_PATH.test(path) || seen.has(path)) continue;
    seen.add(path);
    const tag =
      typeof item === 'object' &&
      typeof item?.tag === 'string' &&
      item.tag.trim()
        ? item.tag.trim()
        : path;
    const satcat = typeof item === 'object' ? item?.satcat === true : false;
    normalized.push(Object.freeze({ tag, path, satcat }));
  }
  return Object.freeze(normalized);
}

/** Where each group's element sets are read from. */
function groupUrl(group) {
  return group === 'classified'
    ? '/api/satellites/classified'
    : `/api/celestrak/${group}`;
}

/** The UCS pack, loaded on first use (see src/data/ucsSatellites.js). */
async function loadBundledUcs() {
  const { loadUcsSatellites } = await import('../../data/ucsSatellites.js');
  return loadUcsSatellites();
}

/** The imaging-sensor pack, loaded on first use (see src/data/imagingSensors.js). */
async function loadBundledSensors() {
  const { loadImagingSensors } = await import('../../data/imagingSensors.js');
  return loadImagingSensors();
}

/** Read catalog text from the existing group endpoint using a supplied transport. */
export function createSatelliteSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  loadUcs = loadBundledUcs,
  loadSensors = loadBundledSensors,
  extraGroups = [],
} = {}) {
  const normalizedExtras = normalizeExtraGroups(extraGroups);
  const groups = new Set(DEFAULT_GROUPS);
  const satcatGroups = new Set(
    DEFAULT_GROUPS.filter((group) => group !== 'classified'),
  );
  for (const extra of normalizedExtras) {
    groups.add(extra.path);
    if (extra.satcat) satcatGroups.add(extra.path);
  }
  return {
    ...(normalizedExtras.length ? { extraGroups: normalizedExtras } : {}),
    async readGroup(group, { signal } = {}) {
      if (!groups.has(group)) throw new TypeError('Unknown satellite group');
      signal?.throwIfAborted();
      const response = await fetchImpl(groupUrl(group), { signal });
      const text = response.ok ? await response.text() : '';
      signal?.throwIfAborted();
      // The proxy serves its last copy, marked STALE-ERROR, when its upstream
      // is down.
      const stale = response.headers?.get?.('x-tle-cache') === 'STALE-ERROR';
      return { ok: response.ok, status: response.status, text, stale };
    },

    /**
     * CelesTrak SATCAT records (CSV) for one group: object type, operational
     * status and owner, through the proxy's day-long cache.
     */
    async readSatcat(group, { signal } = {}) {
      if (!satcatGroups.has(group))
        throw new TypeError('Unknown satellite group');
      signal?.throwIfAborted();
      const response = await fetchImpl(`/api/celestrak-satcat/${group}`, {
        signal,
      });
      const text = response.ok ? await response.text() : '';
      signal?.throwIfAborted();
      // The proxy serves its last copy, marked STALE-ERROR, when CelesTrak
      // is down.
      const stale = response.headers?.get?.('x-satcat-cache') === 'STALE-ERROR';
      return { ok: response.ok, status: response.status, text, stale };
    },

    /** The UCS Satellite Database pack, keyed by NORAD number. */
    readUcs() {
      return loadUcs();
    },

    /** The imaging-sensor pack, indexed by NORAD number and name pattern. */
    readSensors() {
      return loadSensors();
    },
  };
}
