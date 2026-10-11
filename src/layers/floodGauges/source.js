import { FLOOD_CATEGORIES, normalizeFloodGaugeSnapshot } from './records.js';
const QUERY_URL =
  'https://mapservices.weather.noaa.gov/eventdriven/rest/services/water/riv_gauges/MapServer/0/query';
const FIELDS = [
  'gaugelid',
  'status',
  'location',
  'waterbody',
  'state',
  'wfo',
  'obstime',
  'url',
  'units',
  'observed',
  'secvalue',
  'secunit',
  'action',
  'flood',
  'moderate',
  'major',
  'latitude',
  'longitude',
];
/** The fixed nationwide query for gauges at or above action stage. */
export const FLOOD_GAUGE_URL = `${QUERY_URL}?${new URLSearchParams({
  where: `status IN (${FLOOD_CATEGORIES.map((c) => `'${c}'`).join(',')})`,
  outFields: FIELDS.join(','),
  returnGeometry: 'false',
  f: 'json',
})}`;

/** Request and validate NOAA river gauges currently at or above action stage. */
export function createNoaaFloodGaugeSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      const response = await fetchImpl(FLOOD_GAUGE_URL, { signal });
      if (!response.ok) throw new Error(`NOAA HTTP ${response.status}`);
      const payload = await response.json();
      signal?.throwIfAborted();
      const rows = normalizeFloodGaugeSnapshot(payload);
      if (!rows) throw new Error('Malformed NOAA response');
      return rows;
    },
  };
}
