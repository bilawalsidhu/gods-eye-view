// src/ui/keepShown.js — a recomputed list or record that shows the same as
// the last one keeps the last one, so what reads it neither runs again nor
// renders again. A computed that returns its previous value (Vue passes it to
// the getter) does not trigger what depends on it.

const isPlain = (value) => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Whether `a` and `b` hold the same values: arrays and plain objects by their
 * entries, down `depth` levels; anything else, and anything deeper, by
 * identity. Never true for two values that could show differently.
 * @param {unknown} a
 * @param {unknown} b
 * @param {number} depth
 * @returns {boolean}
 */
export function sameValue(a, b, depth) {
  if (Object.is(a, b)) return true;
  if (depth <= 0 || !a || !b || typeof a !== 'object' || typeof b !== 'object')
    return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1)
      if (!sameValue(a[i], b[i], depth - 1)) return false;
    return true;
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys)
    if (!Object.hasOwn(b, key) || !sameValue(a[key], b[key], depth - 1))
      return false;
  return true;
}

/**
 * Whether two objects show the same through `fields`: each holds the same
 * value (sameValue, down `depth` levels). Other fields are not compared.
 * @param {object} a
 * @param {object} b
 * @param {readonly string[]} fields
 * @param {number} [depth]
 * @returns {boolean}
 */
export function sameFields(a, b, fields, depth = 0) {
  for (const field of fields)
    if (!sameValue(a[field], b[field], depth)) return false;
  return true;
}

/**
 * `next`, with each item the same (`same`) as the previous item of its id
 * kept as that item; `previous` itself when every item is kept in its place.
 * @template T
 * @param {T[]|undefined} previous
 * @param {T[]} next
 * @param {(previous: T, next: T) => boolean} same
 * @param {(item: T) => unknown} [idOf]
 * @returns {T[]}
 */
export function keepItems(previous, next, same, idOf = (item) => item.id) {
  if (!Array.isArray(previous)) return next;
  if (!previous.length) return next.length ? next : previous;
  const byId = new Map(previous.map((item) => [idOf(item), item]));
  let all = previous.length === next.length;
  const kept = next.map((item, index) => {
    const before = byId.get(idOf(item));
    const keep = before !== undefined && same(before, item);
    if (!keep || previous[index] !== before) all = false;
    return keep ? before : item;
  });
  return all ? previous : kept;
}

/**
 * `next`, with each entry the same (`same`) as the previous entry of its key
 * kept; `previous` itself when it has the same keys and every entry is kept.
 * @template T
 * @param {Record<string, T>|undefined} previous
 * @param {Record<string, T>} next
 * @param {(previous: T, next: T) => boolean} same
 * @returns {Record<string, T>}
 */
export function keepRecord(previous, next, same) {
  if (!previous || typeof previous !== 'object') return next;
  const keys = Object.keys(next);
  let all = keys.length === Object.keys(previous).length;
  const kept = {};
  for (const key of keys) {
    const before = previous[key];
    const keep = Object.hasOwn(previous, key) && same(before, next[key]);
    if (!keep) all = false;
    kept[key] = keep ? before : next[key];
  }
  return all ? previous : kept;
}

/**
 * What Inspect's count tiles show (ViewContext.vue): every field its tile
 * template and the code around it read. `at` is left out: it is shown only as
 * `age`.
 */
export const COUNT_TILE_FIELDS = Object.freeze([
  'id',
  'icon',
  'name',
  'hint',
  'count',
  'countNoun',
  'shownText',
  'age',
  'worldwide',
  'live',
  'on',
  'pending',
]);

/**
 * What Inspect's layer cards show (ViewContext.vue): every card field its
 * template, its weather rows and its folding read. A card also carries its
 * tile's feed state and list, which nothing reads from the card.
 */
export const LAYER_CARD_FIELDS = Object.freeze([
  'id',
  'name',
  'icon',
  'tone',
  'toneText',
  'headline',
  'stateWord',
  'scopeText',
  'scope',
  'count',
  'state',
  'sampleFailed',
  'bar',
  'rows',
  'beyond',
  'overhead',
  'more',
  'divider',
  'end',
  'rowsLabel',
  'beyondOnly',
  // The Radio, Missions and Cameras entries' marks, read from every entry.
  'radio',
  'missions',
  'cameras',
]);
