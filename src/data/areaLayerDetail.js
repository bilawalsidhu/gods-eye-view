// One layer's items inside an area, for an opened row of What's inside now on
// an area's page. Core knows no layer's splits: an application gives them
// (createApplicationTools' `areaLayerDetail`) as `{ fields?, row? }`. With
// fields, the items split into bars by the picked field and the picked bar's
// items are listed; with none, every item inside is listed. `row` says how an
// item reads; without it an item reads as its name.

import { t } from '../i18n/index.js';
import { pointInPreparedArea, prepareArea } from './areaGeometry.js';
import { areaRecords, recordPosition, recordRow } from './entityContext.js';

/** Bars a split shows before the rest fold into "Other". */
const KEEP = 4;

/**
 * @typedef {object} AreaLayerField
 * @property {string} key
 * @property {string} title Shown in the switch, already translated.
 * @property {(record: object) => {key: string, label: string}} bucketOf
 *   The group a record falls in; its label is already translated.
 * @property {string[]} [order] The bars in this order (any not named go
 *   after); without it the largest group comes first and a long tail folds.
 */

/**
 * @typedef {object} AreaLayerRow
 * @property {string} [title] The item's name; its own name when left out.
 * @property {string} [detail] A short second word.
 * @property {string} [value] Its figure, at the row's end.
 * @property {'up'|'down'} [trend] An arrow after the figure.
 * @property {string} [trendLabel] What the arrow says to a screen reader.
 * @property {string} [dot] A CSS colour for a small dot before the title.
 * @property {number|string} [sort] Rows go in ascending order of it.
 */

/** Every place a record stands at: a news roundup is pinned at several. */
function placesOf(record) {
  return Array.isArray(record?.positions)
    ? record.positions.map(recordPosition).filter(Boolean)
    : [recordPosition(record)].filter(Boolean);
}

const bySort = (a, b) =>
  typeof a.sort === 'number' && typeof b.sort === 'number'
    ? a.sort - b.sort
    : String(a.sort).localeCompare(String(b.sort));

/**
 * One layer's items inside an outline, split by a field the application gave.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {{type: string, coordinates: Array}|null} geometry A GeoJSON Polygon or MultiPolygon.
 * @param {{field?: ?string, bucket?: ?string}} [pick] The field and bar picked.
 * @param {{fields?: AreaLayerField[], row?: (record: object) => AreaLayerRow}|null} [detail]
 *   What the application gives for this layer.
 * @returns {{fields: Array<{key: string, title: string}>, field: ?string,
 *   buckets: Array<{key: string, label: string, count: number}>, bucket: ?string,
 *   items: Array<{key: string, title: string, detail: string, value: string,
 *   trend: ?('up'|'down'), trendLabel: string, dot: string, identity: object}>,
 *   records: object[], total: number}}
 *   `items` lists the picked bar's items, or every item when there are no
 *   fields; `records` are all the records inside.
 */
export function layerDetailInside(
  dataManager,
  layerId,
  geometry,
  { field = null, bucket = null } = {},
  detail = null,
) {
  const empty = {
    fields: [],
    field: null,
    buckets: [],
    bucket: null,
    items: [],
    records: [],
    total: 0,
  };
  const coordinates =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry?.type === 'MultiPolygon'
        ? geometry.coordinates
        : null;
  if (!dataManager?.layers?.get(layerId) || !coordinates) return empty;
  const prepared = prepareArea(coordinates);
  const inside = areaRecords(dataManager, layerId).filter((record) =>
    placesOf(record).some((at) =>
      pointInPreparedArea(prepared, at.lat, at.lon),
    ),
  );
  const fields = Array.isArray(detail?.fields) ? detail.fields : [];
  const rows = (records) =>
    records
      .map((record) => {
        const row = recordRow(layerId, record);
        if (!row) return null;
        const own = detail?.row?.(record) ?? {};
        const title = own.title || row.title;
        return {
          key: row.key,
          title,
          detail: own.detail ?? '',
          value: own.value ?? '',
          trend: own.trend === 'up' || own.trend === 'down' ? own.trend : null,
          trendLabel: own.trendLabel ?? '',
          dot: own.dot ?? '',
          identity: row.identity,
          sort: own.sort ?? title ?? '',
        };
      })
      .filter(Boolean)
      .sort(bySort)
      .map(({ sort, ...row }) => row);
  const base = { ...empty, records: inside, total: inside.length };
  if (!fields.length) return { ...base, items: rows(inside) };

  const way = fields.find((entry) => entry.key === field) ?? fields[0];
  const groups = new Map();
  for (const record of inside) {
    const { key, label } = way.bucketOf(record);
    const group = groups.get(key) ?? { key, label, records: [] };
    group.records.push(record);
    groups.set(key, group);
  }
  let buckets = [...groups.values()];
  if (Array.isArray(way.order)) {
    const rank = (key) => {
      const at = way.order.indexOf(key);
      return at < 0 ? way.order.length : at;
    };
    buckets.sort((a, b) => rank(a.key) - rank(b.key));
  } else {
    buckets.sort(
      (a, b) =>
        b.records.length - a.records.length || a.label.localeCompare(b.label),
    );
    if (buckets.length > KEEP + 1) {
      // An "other" bar among the kept ones takes the tail, so it shows once.
      const kept = buckets
        .slice(0, KEEP)
        .map((group) => ({ ...group, records: [...group.records] }));
      const rest = buckets.slice(KEEP).flatMap((group) => group.records);
      const other = kept.find((group) => group.key === 'other');
      if (other) other.records.push(...rest);
      else kept.push({ key: 'other', label: t('Other'), records: rest });
      buckets = kept;
    }
  }
  const picked = buckets.find((group) => group.key === bucket) ?? null;
  return {
    ...base,
    fields: fields.map(({ key, title }) => ({ key, title })),
    field: way.key,
    buckets: buckets.map(({ key, label, records }) => ({
      key,
      label,
      count: records.length,
    })),
    bucket: picked?.key ?? null,
    items: picked ? rows(picked.records) : [],
  };
}
