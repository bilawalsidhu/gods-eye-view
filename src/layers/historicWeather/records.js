/** Accept the proxy JSON, and the panel test's empty list, without throwing. */
const EMPTY = Object.freeze({
  date: null,
  end: '',
  name: '',
  tornadoes: [],
  wind: [],
  hail: [],
  flood: [],
  winter: [],
  cyclones: [],
  trimmed: {},
  pending: [],
  reports: 'ready',
  nameYears: [],
  fetchedAt: null,
});

function list(value) {
  return Array.isArray(value) ? value : [];
}

function trimmedCounts(value) {
  if (!value || typeof value !== 'object') return {};
  const out = {};
  for (const [key, count] of Object.entries(value))
    if (Number.isFinite(count) && count > 0) out[key] = count;
  return out;
}

export function normalizeHistoricSnapshot(payload) {
  if (Array.isArray(payload) || !payload || typeof payload !== 'object')
    return {
      ...EMPTY,
      tornadoes: [],
      wind: [],
      hail: [],
      flood: [],
      winter: [],
      cyclones: [],
      trimmed: {},
      pending: [],
      nameYears: [],
    };
  const reports = ['ready', 'loading', 'missing', 'error'].includes(
    payload.reports,
  )
    ? payload.reports
    : 'ready';
  return {
    date: typeof payload.date === 'string' ? payload.date : null,
    end: typeof payload.end === 'string' ? payload.end : '',
    name: typeof payload.name === 'string' ? payload.name : '',
    tornadoes: list(payload.tornadoes),
    wind: list(payload.wind),
    hail: list(payload.hail),
    flood: list(payload.flood),
    winter: list(payload.winter),
    cyclones: list(payload.cyclones),
    trimmed: trimmedCounts(payload.trimmed),
    pending: list(payload.pending).filter((item) => typeof item === 'string'),
    reports,
    nameYears: list(payload.nameYears).filter((year) => Number.isFinite(year)),
    fetchedAt: Number.isFinite(payload.fetchedAt) ? payload.fetchedAt : null,
  };
}
