import { foldPlaceText } from '../data/placeNames.js';

/** OSM keys of businesses and single buildings, which borrow places' names. */
const BUSINESS_OSM_KEYS = Object.freeze(
  new Set([
    'amenity',
    'building',
    'club',
    'craft',
    'healthcare',
    'office',
    'shop',
  ]),
);

/** Whether an OSM key is a business's or a building's. */
export const isBusinessKey = (key) => BUSINESS_OSM_KEYS.has(key);

/**
 * Whether `query`, typed without a comma, names a place and then where it is:
 * it starts with `name`, and every word after that is in `where`, the address.
 * "Soho London" is Soho in London, as "Soho, London" is.
 */
export function namesPlaceWithin(query, name, where) {
  if (String(query ?? '').includes(',')) return false;
  const whole = foldPlaceText(query);
  const head = foldPlaceText(name);
  if (!head || !whole.startsWith(`${head} `)) return false;
  const address = ` ${foldPlaceText(where)} `;
  return whole
    .slice(head.length + 1)
    .split(' ')
    .every((word) => address.includes(` ${word} `));
}
