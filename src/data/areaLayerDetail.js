// One layer's items inside an area, for an opened row of What's inside now.
// An application's `component` is drawn by AreaInside.vue instead.

import { getLocale, t } from '../i18n/index.js';
import { prepareOutline, recordRow, recordsInside } from './entityContext.js';

/**
 * Bars a split keeps before the tail folds into "Other": a split of KEEP + 1
 * groups shows them all, a field with `order` never folds, and a kept group
 * keyed `other` takes the tail.
 */
const KEEP = 4;

/**
 * @typedef {object} AreaLayerField
 * @property {string} key
 * @property {string} title Shown in the switch, already translated.
 * @property {(record: object) => {key: string, label: string}} bucketOf
 *   The group a record falls in; its label is already translated. The key
 *   `other` is the folded tail's.
 * @property {string[]} [order] The bars in this order (any not named go
 *   after); without it the largest group comes first and a long tail folds.
 * @property {boolean} [start] The field an opened row starts on; the first
 *   field when none says so.
 */

/**
 * @typedef {object} AreaLayerRow
 * @property {string} [title] Replaces the item's own name.
 * @property {string} [detail] A short second word.
 * @property {string} [value] Its figure, at the row's end.
 * @property {'up'|'down'} [trend] An arrow after the figure.
 * @property {string} [trendLabel] What the arrow says to a screen reader.
 * @property {string} [dot] A CSS colour for a small dot before the title.
 * @property {number|string} [sort] Rows go in ascending order of it, numbers
 *   before words; by title when left out.
 */

/**
 * @typedef {object} AreaLayerAction
 *   A button at the head of the listed items, drawn while any are listed.
 * @property {string} label Already translated.
 * @property {string} [icon] A glyph before the label.
 * @property {(listed: {layerId: string, layerName: string,
 *   area: {id: string, source: string, title: string}, geometry: object,
 *   field: ?{key: string, title: string},
 *   bucket: ?{key: string, label: string, count: number},
 *   items: Array<{key: string, title: string, identity: object, record: object}>}) => void} run
 *   Called with every item of the list, shown or behind Show more, in its
 *   order; `field` and `bucket` are the split and the bar picked.
 */

/** Runs an application's callback; a throw is logged and reads as `fallback`. */
function hostCall(call, fallback) {
  try {
    return call() ?? fallback;
  } catch (error) {
    console.warn(
      "What's inside now: the application's layer detail failed",
      error,
    );
    return fallback;
  }
}

/** Numbers first (ascending), then words in the UI language's order, then rows without a key. */
function bySort(collator) {
  const rank = (value) =>
    typeof value === 'number' && Number.isFinite(value)
      ? 0
      : value == null || value === ''
        ? 2
        : 1;
  return (a, b) => {
    const ranks = rank(a.sort) - rank(b.sort);
    if (ranks) return ranks;
    if (rank(a.sort) === 0) return a.sort - b.sort;
    return collator.compare(String(a.sort ?? ''), String(b.sort ?? ''));
  };
}

/**
 * One layer's items inside an outline, split by a field the application gave.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {{type: string, coordinates: Array}|null} geometry A GeoJSON Polygon or MultiPolygon.
 * @param {{field?: ?string, bucket?: ?string}} [pick] The field and bar picked.
 * @param {{fields?: AreaLayerField[], row?: (record: object) => AreaLayerRow, action?: AreaLayerAction, component?: object}|null} [detail]
 *   What the application gives for this layer.
 * @param {Array<{record: object, at: object}>|null} [found] The layer's
 *   records inside (recordsInside), when the caller has them already.
 * @returns {{fields: Array<{key: string, title: string}>, field: ?string,
 *   buckets: Array<{key: string, label: string, count: number}>, bucket: ?string,
 *   items: Array<{key: string, title: string, titleWords: ?object, detail: string,
 *   value: string, trend: ?('up'|'down'), trendLabel: string, dot: string,
 *   identity: object, record: object, pin: number}>, records: object[]}}
 *   `items` lists the picked bar's items, or every item when there are no
 *   fields; `records` are all the records inside. `pin` is which of a
 *   record's `positions` is inside.
 */
export function layerDetailInside(
  dataManager,
  layerId,
  geometry,
  { field = null, bucket = null } = {},
  detail = null,
  found = null,
) {
  const result = {
    fields: [],
    field: null,
    buckets: [],
    bucket: null,
    items: [],
    records: [],
  };
  if (!dataManager?.layers?.get(layerId)) return result;
  const inside =
    found ?? recordsInside(dataManager, layerId, prepareOutline(geometry));
  result.records = inside.map(({ record }) => record);
  if (detail?.component) return result;

  const collator = new Intl.Collator(getLocale());
  const hostRow = typeof detail?.row === 'function' ? detail.row : null;
  const rows = (entries) =>
    entries
      .map(({ record, at }) => {
        const row = recordRow(layerId, record, at);
        if (!row) return null;
        const own = hostRow ? hostCall(() => hostRow(record), {}) : {};
        const titleWords = own.title ? null : (row.titleWords ?? null);
        const title = own.title || row.title;
        const pin = Array.isArray(record.positions)
          ? Math.max(
              0,
              record.positions.findIndex(
                (place) => place?.lat === at.lat && place?.lon === at.lon,
              ),
            )
          : 0;
        return {
          key: row.key,
          title,
          titleWords,
          // Core's own list credits a news report's publisher.
          detail: own.detail ?? (hostRow ? '' : String(record.publisher ?? '')),
          value: own.value ?? '',
          trend: own.trend === 'up' || own.trend === 'down' ? own.trend : null,
          trendLabel: own.trendLabel ?? '',
          dot: own.dot ?? '',
          identity: row.identity,
          record,
          pin,
          sort: own.sort ?? (titleWords ? t(titleWords.text) : title) ?? '',
        };
      })
      .filter(Boolean)
      .sort(bySort(collator))
      .map(({ sort, ...row }) => row);
  const fields = Array.isArray(detail?.fields) ? detail.fields : [];
  if (!fields.length) return { ...result, items: rows(inside) };

  const way =
    fields.find((entry) => entry.key === field) ??
    fields.find((entry) => entry.start === true) ??
    fields[0];
  const groups = new Map();
  for (const entry of inside) {
    const { key, label } = hostCall(() => way.bucketOf(entry.record), {});
    const groupKey = key == null ? 'other' : String(key);
    const group = groups.get(groupKey) ?? {
      key: groupKey,
      label: label ?? t('Other'),
      entries: [],
    };
    group.entries.push(entry);
    groups.set(groupKey, group);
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
        b.entries.length - a.entries.length ||
        collator.compare(a.label, b.label),
    );
    if (buckets.length > KEEP + 1) {
      const kept = buckets.slice(0, KEEP);
      const rest = buckets.slice(KEEP).flatMap((group) => group.entries);
      const other = kept.find((group) => group.key === 'other');
      if (other) other.entries = [...other.entries, ...rest];
      else kept.push({ key: 'other', label: t('Other'), entries: rest });
      buckets = kept;
    }
  }
  const picked = buckets.find((group) => group.key === bucket) ?? null;
  return {
    ...result,
    fields: fields.map(({ key, title }) => ({ key, title })),
    field: way.key,
    buckets: buckets.map(({ key, label, entries }) => ({
      key,
      label,
      count: entries.length,
    })),
    bucket: picked?.key ?? null,
    items: picked ? rows(picked.entries) : [],
  };
}
