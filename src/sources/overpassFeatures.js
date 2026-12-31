import { isUnavailableCapability } from './capability.js';
export {
  FEATURE_SOURCE_METHODS,
  requireFeatureSource,
} from './featureSource.js';
import { normalizeOverpassFeatures } from './overpassFeaturesRecords.js';

/** Half the box a listed object is looked for in: a large airport or park fits. */
const OBJECT_HALF_SIZE_M = 20_000;
/** How far around a listed object its kind is asked for: a city block or two. */
const OBJECT_KIND_RADIUS_M = 300;

function validPoint(lat, lon) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    throw new TypeError('Valid feature coordinates are required');
}

/**
 * Output box for `out geom(s,w,n,e)`: `out geom` prints every member of a
 * matched relation, and one borough can run to tens of thousands of nodes.
 * Geometry is printed only inside this box; a relation cut by it no longer
 * closes and is rejected by ring stitching, so nothing partial is drawn.
 * @param {number} lat
 * @param {number} lon
 * @param {number} halfSizeM - Half the box side in metres.
 * @returns {string} `(south,west,north,east)` in degrees, 5 decimals.
 */
export function geometryOutputBox(lat, lon, halfSizeM) {
  const dLat = halfSizeM / 111320;
  const dLon =
    halfSizeM / (111320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  const f = (value) => Number(value.toFixed(5));
  return `(${f(Math.max(-90, lat - dLat))},${f(Math.max(-180, lon - dLon))},${f(Math.min(90, lat + dLat))},${f(Math.min(180, lon + dLon))})`;
}

/** Query bounded feature candidates; ranking and rendering belong to callers.
 * Array = definitive response (possibly empty), null = retryable failure,
 * {rateLimited, retryAfterMs} = admission delay; {unavailable, retryable:false} = no capability.
 */
export function createOverpassFeatureSource({
  boundarySource,
  signal: lifetime,
} = {}) {
  if (typeof boundarySource?.query !== 'function')
    throw new TypeError('A boundary query transport is required');
  let unavailable = null;
  async function query(
    text,
    timeoutMs,
    {
      signal,
      focus = false,
      near = null,
      relationsOnly = false,
      tellRefused = false,
    } = {},
  ) {
    if (unavailable) return unavailable;
    const controller = new AbortController();
    const signals = [lifetime, signal, controller.signal].filter(Boolean);
    const combined = AbortSignal.any(signals);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      combined.throwIfAborted();
      const elements = await boundarySource.query(text, { signal: combined });
      combined.throwIfAborted();
      if (isUnavailableCapability(elements)) {
        unavailable = {
          unavailable: true,
          code: elements.code || 'OVERPASS_NOT_CONFIGURED',
          retryable: false,
        };
        return unavailable;
      }
      return Array.isArray(elements)
        ? normalizeOverpassFeatures(
            relationsOnly
              ? elements.filter((element) => element.type === 'relation')
              : elements,
            { focus, near },
          )
        : elements;
    } catch (error) {
      if (isUnavailableCapability(error)) {
        unavailable = {
          unavailable: true,
          code: error.code || 'OVERPASS_NOT_CONFIGURED',
          retryable: false,
        };
        return unavailable;
      }
      return tellRefused && error?.status === 400 ? { refused: true } : null;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    getFocusFootprints({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `
    [out:json][timeout:10];
    (
      way(around:180,${lat},${lon})["building"];
      relation(around:180,${lat},${lon})["building"];
      way(around:180,${lat},${lon})["man_made"];
      relation(around:180,${lat},${lon})["man_made"];
      way(around:180,${lat},${lon})["tourism"="attraction"];
      relation(around:180,${lat},${lon})["tourism"="attraction"];
    );
    out center geom${geometryOutputBox(lat, lon, 1500)};
  `,
        6000,
        { ...options, focus: true },
      );
    },
    getAdministrativeAreas({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `[out:json][timeout:25];is_in(${lat},${lon})->.a;area.a["boundary"="administrative"]["admin_level"];out tags;`,
        14000,
        options,
      );
    },
    /** `options.near` ({lat, lon}) picks the part that holds it, of a boundary in several parts. */
    getAreaGeometry(id, options = {}) {
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new TypeError('Invalid feature geometry reference');
      return query(
        `[out:json][timeout:25];area(${id})->.x;rel(pivot.x);out geom;`,
        28000,
        { ...options, relationsOnly: true },
      );
    },
    // Polygon lookups print with `out geom`, not `out tags geom`: at `tags`
    // verbosity a relation carries no members, so it arrives with bounds and
    // no outline and is dropped. The output box bounds member geometry (6 km
    // for neighbourhoods, 3 km for street areas, 1.5 km for focus footprints).
    getNeighborhoodAreas({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `[out:json][timeout:20];(` +
          `way(around:1500,${lat},${lon})["place"~"neighbourhood|suburb|quarter|borough"]["name"];` +
          `relation(around:1500,${lat},${lon})["place"~"neighbourhood|suburb|quarter|borough"]["name"];` +
          `relation(around:1500,${lat},${lon})["boundary"="place"]["name"];` +
          `);out geom${geometryOutputBox(lat, lon, 6000)};`,
        14000,
        options,
      );
    },
    getStreetAreas({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `[out:json][timeout:20];(` +
          `way(around:450,${lat},${lon})["place"~"quarter|neighbourhood|suburb|city_block"];` +
          `relation(around:450,${lat},${lon})["place"~"quarter|neighbourhood|suburb"];` +
          `way(around:450,${lat},${lon})["landuse"~"commercial|retail"]["name"];` +
          `relation(around:450,${lat},${lon})["landuse"~"commercial|retail"]["name"]["type"="multipolygon"];` +
          `);out geom${geometryOutputBox(lat, lon, 3000)};`,
        14000,
        options,
      );
    },
    /**
     * One object a search listed, by its own id ("way/123") near where it was
     * listed; never another one. Optional: not in `FEATURE_SOURCE_METHODS`, so
     * a source without it leaves the place a point.
     *
     * Asked in two steps, as neither question works everywhere. Some servers
     * take only tag conditions around a point, no ids, so the object's kind
     * (`tags`, `[[key, value], …]`) is asked for first and the object picked
     * out by id. But `around` can measure to an outline's edge alone, which misses a
     * large site from its middle; that one is asked for by id.
     */
    async getObjectOutline({ id, tags = [], lat, lon }, options = {}) {
      const [, type, number] =
        /^(way|relation)\/([1-9]\d*)$/.exec(String(id)) || [];
      if (!type) throw new TypeError('Invalid feature geometry reference');
      validPoint(lat, lon);
      const ask = async (selector) => {
        const found = await query(
          `[out:json][timeout:20];${selector};out geom;`,
          14000,
          { ...options, tellRefused: true },
        );
        return Array.isArray(found)
          ? found.filter(
              ({ provenance }) =>
                provenance.type === type && String(provenance.id) === number,
            )
          : found;
      };
      const ofKind = tags.map(([key, value]) => {
        if (![key, value].every((word) => /^[\w:]+$/.test(word)))
          throw new TypeError('Invalid feature kind');
        return `${type}(around:${OBJECT_KIND_RADIUS_M},${lat},${lon})["${key}"="${value}"]`;
      });
      if (ofKind.length) {
        const found = await ask(
          ofKind.length > 1 ? `(${ofKind.join(';')};)` : ofKind[0],
        );
        // Found, busy, off or down: a second question would not help.
        if (!found?.refused && found?.length !== 0) return found;
      }
      const found = await ask(
        `${type}(${number})${geometryOutputBox(lat, lon, OBJECT_HALF_SIZE_M)}`,
      );
      return found?.refused ? [] : found;
    },
    getStreetLines({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `[out:json][timeout:20];way(around:320,${lat},${lon})["highway"]["name"];out geom;`,
        14000,
        options,
      );
    },
    getFootprints({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `
    [out:json][timeout:25];
    (
      way(around:320,${lat},${lon})["building"];
      relation(around:320,${lat},${lon})["building"];
      way(around:1800,${lat},${lon})["landuse"];
      relation(around:1800,${lat},${lon})["landuse"];
      way(around:1800,${lat},${lon})["leisure"];
      relation(around:1800,${lat},${lon})["leisure"];
      way(around:1800,${lat},${lon})["aeroway"="aerodrome"];
      relation(around:1800,${lat},${lon})["aeroway"="aerodrome"];
      way(around:1800,${lat},${lon})["natural"="water"]["name"];
      relation(around:1800,${lat},${lon})["natural"="water"]["name"]["type"="multipolygon"];
      way(around:1200,${lat},${lon})["shop"="mall"];
      relation(around:1200,${lat},${lon})["shop"="mall"];
      way(around:800,${lat},${lon})["amenity"];
      way(around:800,${lat},${lon})["tourism"];
    );
    out geom;
  `,
        12000,
        options,
      );
    },
    getEnclosingAreas({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `
    [out:json][timeout:25];
    (
      way(around:${600},${lat},${lon})["leisure"]["name"];
      relation(around:${600},${lat},${lon})["leisure"]["name"]["type"="multipolygon"];
      way(around:${600},${lat},${lon})["landuse"]["name"];
      relation(around:${600},${lat},${lon})["landuse"]["name"]["type"="multipolygon"];
      way(around:${600},${lat},${lon})["boundary"]["name"];
      relation(around:${600},${lat},${lon})["boundary"]["name"];
      way(around:${600},${lat},${lon})["amenity"]["name"];
      relation(around:${600},${lat},${lon})["amenity"]["name"]["type"="multipolygon"];
      way(around:${600},${lat},${lon})["natural"="water"]["name"];
      relation(around:${600},${lat},${lon})["natural"="water"]["name"]["type"="multipolygon"];
    );
    out geom;
  `,
        12000,
        options,
      );
    },
    getMonuments({ lat, lon }, options = {}) {
      validPoint(lat, lon);
      return query(
        `
        [out:json][timeout:20];
        (
          nwr(around:${2500},${lat},${lon})["historic"~"memorial|monument|statue|tomb"];
          nwr(around:${2500},${lat},${lon})["tourism"="artwork"]["name"];
          nwr(around:${2500},${lat},${lon})["memorial"]["name"];
        );
        out center tags;
      `,
        6000,
        options,
      );
    },
  };
}
