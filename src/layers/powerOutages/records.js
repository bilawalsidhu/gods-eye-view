/** Customers-out thresholds for severity 1, 2 and 3. */
export const OUTAGE_SEVERITY_THRESHOLDS = Object.freeze([100, 1000, 10_000]);
const MAX_UTILITIES = 5;

const text = (value) => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};
// "BLUE RIDGE ELEC MEMBER CORP - (NC),1889": the trailing number is the
// utility's EIA id, not part of its name.
const utilityName = (value) => text(text(value)?.replace(/,\s*\d+$/, '') ?? '');
const time = (value) => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Sum ODIN's per-utility, per-county outage reports into one row per county.
 *
 * ODIN carries reports only from utilities that take part, so a county with
 * no row is unreported, not powered. Returns null when the payload is not a
 * list of records. A record without a county code, position or a positive
 * customer count is skipped.
 * @param {unknown} payload Parsed JSON export of the ODIN county dataset.
 * @returns {Array<object>|null}
 */
export function normalizeOutageSnapshot(payload) {
  if (!Array.isArray(payload)) return null;
  const counties = new Map();
  for (const record of payload) {
    if (!record || typeof record !== 'object') return null;
    const fips = text(record.communitydescriptor);
    const customers = record.metersaffected;
    const lat = record.centroid?.lat;
    const lon = record.centroid?.lon;
    if (
      !fips ||
      !/^\d{5}$/.test(fips) ||
      !Number.isInteger(customers) ||
      customers <= 0 ||
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lon) ||
      Math.abs(lon) > 180
    )
      continue;
    let row = counties.get(fips);
    if (!row) {
      row = {
        stableId: fips,
        fips,
        county: text(record.county),
        state: text(record.state),
        lat,
        lon,
        customersOut: 0,
        utilities: [],
        reportCount: 0,
        startedAtMs: null,
        cause: null,
      };
      counties.set(fips, row);
    }
    row.customersOut += customers;
    row.reportCount += 1;
    const name = utilityName(record.name);
    if (
      name &&
      row.utilities.length < MAX_UTILITIES &&
      !row.utilities.includes(name)
    )
      row.utilities.push(name);
    const started = time(record.reportedstarttime);
    if (
      started !== null &&
      (row.startedAtMs === null || started < row.startedAtMs)
    )
      row.startedAtMs = started;
    row.cause ??= text(record.cause);
  }
  return [...counties.values()].sort(
    (a, b) => b.customersOut - a.customersOut || a.fips.localeCompare(b.fips),
  );
}

/** 0-3 by customers out: under 100, 100+, 1,000+, 10,000+. */
export function outageSeverity(row) {
  const customers = row?.customersOut;
  if (!Number.isFinite(customers)) return 0;
  return OUTAGE_SEVERITY_THRESHOLDS.filter((limit) => customers >= limit)
    .length;
}
