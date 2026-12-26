import {
  createNominatimClient,
  normalizeNominatimResult,
  normalizeNominatimReverse,
} from '../sources/nominatim.js';
import { isBusinessKey, namesPlaceWithin } from './districtName.js';
import { normalizeGooglePlace } from './google.js';
export {
  createNominatimClient,
  normalizeNominatimResult,
  normalizeNominatimReverse,
};

/**
 * The first answer, unless it is a business that borrows a district's name
 * ("Soho London", a hairdresser in Melbourne): Nominatim then gives the
 * business alone, so the district is asked for by itself.
 */
async function firstRow(client, query, options) {
  const [row] = await client.search(query, options);
  if (
    !row ||
    !isBusinessKey(row.category || row.class) ||
    !/\S\s+\S/.test(query)
  )
    return row;
  const [district] = await client
    .search(query, { ...options, settlement: true })
    .catch(() => {
      options.signal?.throwIfAborted();
      return [];
    });
  const where = String(district?.display_name || '')
    .split(',')
    .slice(1)
    .join(' ');
  return district && namesPlaceWithin(query, district.name, where)
    ? district
    : row;
}

/** Forward and reverse operations only; feature queries and routing are separate. */
export function createNominatimProvider(options = {}) {
  const client = createNominatimClient(options);
  return {
    attribution: {
      geocode: 'OpenStreetMap / Nominatim',
      reverseGeocode: 'OpenStreetMap / Nominatim',
    },
    ...(client.search
      ? {
          async geocode(query, options = {}) {
            try {
              const row = await firstRow(client, query, options);
              return {
                place: row
                  ? normalizeGooglePlace({
                      ...normalizeNominatimResult(row),
                      osm: { type: row.osm_type, id: row.osm_id },
                    })
                  : null,
                answered: true,
              };
            } catch {
              options.signal?.throwIfAborted();
              return { place: null, answered: false };
            }
          },
        }
      : {}),
    ...(client.reverse
      ? {
          async reverseGeocode(latitude, longitude, options) {
            const row = await client.reverse(latitude, longitude, options);
            return row ? normalizeNominatimReverse(row) : null;
          },
        }
      : {}),
  };
}
