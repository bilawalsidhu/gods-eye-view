import { STREET_LEVEL_SET_PREFIX, PROVIDER_COLORS } from './policy.js';
import { citiesWithin, loadCities } from '../../data/wikidataCities.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { greatCircleKm } from '../../geoDistance.js';
import { waitForSignal } from '../../sources/requestDeadline.js';
import { cssColor } from '../../render/color.js';
import { cameraOf, drawOf, findCamera } from '../../render/rendererOf.js';

/** A city marker's pick id: its Wikidata id under this prefix. */
export const CITY_PICK_PREFIX = 'sl:city:';
/**
 * Markers float this high (m), above the highest terrain (about 9 km) and
 * any 3D tiles, so no mountain covers a dot; they show only from orbit, where
 * 30 km is too small to see.
 */
const CITY_MARKER_HEIGHT_M = 30_000;
/** Between marker height and this height (m), markers show only while provider lines are hidden. */
const CITY_MARKERS_MIN_HEIGHT_M = 60_000;
/** A marker click flies here (m): low enough for every provider's lines. */
const CITY_FLY_HEIGHT_M = 5_000;
/** Overview cells name the largest city this close (km) of this size. */
const CITY_RADIUS_KM = 30;
const CITY_MIN_POPULATION = 100_000;
/** Cities drawn at most, most imagery first. */
const CITY_MARKERS_MAX = 1500;
/**
 * The largest cities asked of each switched-on keyless provider,
 * at most two per country so the sample spreads across the world.
 */
const PROBE_CITIES = 40;
const PROBE_CITIES_PER_COUNTRY = 2;
const PROBE_CONCURRENCY = 3;
const MOVE_DEBOUNCE_MS = 300;
/** A coverage read that failed is asked again after this long. */
export const COVERAGE_RETRY_MS = 2 * 60_000;
/**
 * A coverage read still going after this long is given up, and retried;
 * longer than the server's own overview build (90 s).
 */
export const COVERAGE_DEADLINE_MS = 120_000;

// The server keeps partial overviews for an hour.
const COVERAGE_PARTIAL_RETRY_MS = 60 * 60_000;
const CANCELLED = new DOMException(
  'City coverage no longer needed',
  'AbortError',
);
const cityId = (city) => city.id ?? `${city.name}:${city.lat}:${city.lon}`;
let markerSets = 0;

/** A partial overview adds to the cities kept; a complete one replaces them. */
function mergeCities(kept, found) {
  if (!found?.length) return kept ?? found;
  if (!kept?.length) return found;
  const byId = new Map(kept.map((city) => [cityId(city), city]));
  for (const city of found) byId.set(cityId(city), city);
  return [...byId.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, CITY_MARKERS_MAX);
}

/**
 * Overview cells `[lon, lat, count]` as named cities: each cell counts for
 * the largest city of at least 100,000 people within 30 km, cells with
 * none are dropped, and cities are merged by Wikidata id, most imagery first.
 * Cells off the globe are dropped and a repeated cell is resolved once.
 */
export function citiesFromCells(cells, cityCells) {
  const byId = new Map();
  const resolved = new Map();
  for (const [lon, lat, count] of cells || []) {
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      Math.abs(lon) > 180 ||
      Math.abs(lat) > 90
    )
      continue;
    // No city meets the population threshold near a pole, where a search scans whole latitude rows.
    if (90 - Math.abs(lat) <= CITY_RADIUS_KM / 111.2) continue;
    const key = `${lon},${lat}`;
    let best = resolved.get(key);
    if (best === undefined) {
      best = null;
      for (const city of citiesWithin(cityCells, lat, lon, CITY_RADIUS_KM))
        if (
          city.population >= CITY_MIN_POPULATION &&
          (!best || city.population > best.population)
        )
          best = city;
      resolved.set(key, best);
    }
    if (!best) continue;
    const id =
      best.wikidata || `${best.name}@${best.latitude},${best.longitude}`;
    const known = byId.get(id);
    if (known) known.count += Number(count) || 0;
    else
      byId.set(id, {
        id,
        name: best.name,
        lat: best.latitude,
        lon: best.longitude,
        count: Number(count) || 0,
      });
  }
  return [...byId.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, CITY_MARKERS_MAX);
}

/**
 * Largest first, at most `perCountry` from one country, skipping cities
 * within the radius of a larger one.
 */
export function largestCities(
  rows,
  limit = PROBE_CITIES,
  perCountry = PROBE_CITIES_PER_COUNTRY,
) {
  const cities = [];
  const perCountryCount = new Map();
  for (const [name, lat, lon, , country, id] of rows || []) {
    if (cities.length >= limit) break;
    const taken = country ? (perCountryCount.get(country) ?? 0) : 0;
    if (taken >= perCountry) continue;
    const city = { id: id || name, name, lat, lon, count: 0 };
    if (cities.some((larger) => greatCircleKm(larger, city) <= CITY_RADIUS_KM))
      continue;
    cities.push(city);
    if (country) perCountryCount.set(country, taken + 1);
  }
  return cities;
}

/** Probe the provider's cities concurrently, leaving failed cities for retry. */
export async function probeCities(cities, provider, { signal, onAnswer } = {}) {
  const answers = new Array(cities.length);
  let next = 0;
  let answered = 0;
  let failed = 0;
  let retryAt = 0;
  function observeRefusal(error) {
    const seconds = Number(error?.retryAfterSec);
    if (error?.status === 429 || seconds > 0)
      retryAt = Math.max(
        retryAt,
        Date.now() + (seconds > 0 ? seconds : 60) * 1000,
      );
  }
  async function worker() {
    while (!retryAt && next < cities.length) {
      const at = next++;
      signal?.throwIfAborted();
      try {
        const has = await provider.hasImageryNear(cities[at], {
          signal,
          onSearchError: observeRefusal,
        });
        signal?.throwIfAborted();
        answered++;
        answers[at] = Boolean(has);
        onAnswer?.(cities[at], answers[at]);
      } catch (error) {
        signal?.throwIfAborted();
        observeRefusal(error);
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, () => worker()));
  if (retryAt)
    throw Object.assign(new Error('Coverage probes rate-limited'), {
      status: 429,
      retryAfterSec: Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)),
    });
  if (failed && !answered) throw new Error('Every coverage probe failed');
  return {
    cities: cities.filter((_, at) => answers[at] === true),
    unresolved: cities.filter((_, at) => answers[at] === undefined),
  };
}

/**
 * Globe markers for the cities with street-level imagery: from Mapillary's
 * overview when its server token is set, and from enabled keyless providers.
 * Shown while the layer is on and the camera is above every provider's
 * lines; a click flies down into the city.
 * Another layer can supply `own.load(pack, signal)` for its city coverage
 * and `own.shown()` for visibility. It supplies its pick and draw-set prefixes,
 * fly-to height, count field, and optional icon and size.
 */
export function createCityMarkers({
  state,
  flyTo,
  linesHidden = () => false,
  groundHeight = () => null,
  loadCityPack = loadCities,
  own = null,
}) {
  const prefix = own?.prefix ?? CITY_PICK_PREFIX;
  const flyHeight = own?.flyHeight ?? CITY_FLY_HEIGHT_M;
  // Each coverage is read once: Mapillary's overview (with its server key),
  // the keyless providers' probes, or another layer's own cities. Which
  // shows follows the lit sources, so switching needs no new reads. A read
  // that fails is asked again after a wait, alone; a rejected key is not.
  let pack = null;
  const sources = new Map();
  let set = null;
  let removeListener = null;
  let timer = null;
  let retryTimer = null;
  let cities = [];
  /** The cities shown now, indexed by Wikidata id. */
  let byId = new Map();
  let listRevision = 0;
  let citiesKey = '';

  const requestRender = () =>
    state.services.render?.governorRequestRender?.(
      own ? `${prefix}cities` : 'street-level-cities',
    );

  function sourceFor(name) {
    if (!sources.has(name))
      sources.set(name, {
        value: null,
        probed: new Map(),
        probeList: null,
        done: false,
        stop: false,
        retryAt: 0,
        controller: null,
        revision: 0,
      });
    return sources.get(name);
  }

  function wantedNames() {
    if (own) return ['own'];
    const entries = [...state.providers.values()];
    const names = new Set();
    const mapillary = entries.some(
      (entry) => entry.on && entry.def.id === 'mapillary',
    );
    if (mapillary) names.add('keyed');
    for (const { on, def, instance } of entries)
      if (on && typeof instance.hasImageryNear === 'function')
        names.add(`keyless:${def.id}`);
    return [...names];
  }

  const confirmedCities = (source) =>
    source.probeList.filter((city) => source.probed.get(cityId(city)) === true);

  function readerFor(name) {
    if (name === 'own') return own.load;
    const id = name === 'keyed' ? 'mapillary' : name.slice('keyless:'.length);
    const provider = [...state.providers.values()].find(
      (entry) => entry.def.id === id,
    )?.instance;
    if (name !== 'keyed')
      return async (pack, signal) => {
        const source = sourceFor(name);
        source.probeList ??= largestCities(pack.rows);
        const todo = source.probeList.filter(
          (city) => !source.probed.has(cityId(city)),
        );
        const { unresolved } = await probeCities(todo, provider, {
          signal,
          onAnswer: (city, has) => source.probed.set(cityId(city), has),
        });
        return {
          cities: confirmedCities(source),
          partial: unresolved.length > 0,
        };
      };
    return async (pack, signal) => {
      const answer = await provider?.overview?.({ signal });
      if (!answer?.configured) return { cities: null, partial: true };
      return {
        cities: answer.cells?.length
          ? citiesFromCells(answer.cells, pack.cells)
          : null,
        partial: answer.partial === true,
      };
    };
  }

  function loadPack() {
    if (pack) return pack;
    const entry = { settled: false, promise: null };
    pack = entry;
    entry.promise = (async () => {
      try {
        return await loadCityPack();
      } catch (error) {
        if (pack === entry) pack = null;
        throw error;
      } finally {
        entry.settled = true;
      }
    })();
    return entry;
  }

  function ensureLoaded(names) {
    let nextRetry = Infinity;
    for (const name of names) {
      const source = sourceFor(name);
      if (source.done || source.stop || source.controller) continue;
      if (Date.now() < source.retryAt) {
        nextRetry = Math.min(nextRetry, source.retryAt);
        continue;
      }
      const controller = new AbortController();
      source.controller = controller;
      const deadline = setTimeout(
        () => controller.abort(),
        COVERAGE_DEADLINE_MS,
      );
      const entry = loadPack();
      const signal = controller.signal;
      const reader = readerFor(name);
      waitForSignal(entry.promise, signal)
        .then((loaded) => {
          signal.throwIfAborted();
          return waitForSignal(reader(loaded, signal), signal);
        })
        .then((answer) => {
          if (source.controller !== controller) return;
          const { cities = null } = answer;
          source.value =
            answer?.partial && !source.probeList
              ? mergeCities(source.value, cities)
              : cities;
          source.revision++;
          if (answer?.partial)
            source.retryAt =
              Date.now() +
              Math.max(
                name === 'keyed'
                  ? COVERAGE_PARTIAL_RETRY_MS
                  : COVERAGE_RETRY_MS,
                (answer.retryAfterSec ?? 0) * 1000,
              );
          else source.done = true;
        })
        .catch((error) => {
          if (signal.reason === CANCELLED) return;
          if (!entry.settled) {
            if (pack === entry) pack = null;
            return;
          }
          if (source.probeList) {
            const confirmed = confirmedCities(source);
            if (confirmed.length !== (source.value?.length ?? 0)) {
              source.value = confirmed;
              source.revision++;
            }
          }
          // A rejected key is not asked again this session.
          if (
            name === 'keyed' &&
            (error?.status === 401 || error?.status === 403)
          )
            source.stop = true;
          else {
            // The server's own wait, when it gave one, if longer.
            const serverWaitS = Number(
              error?.retryAfterSec ?? error?.payload?.retryAfter,
            );
            source.retryAt =
              Date.now() +
              Math.max(
                COVERAGE_RETRY_MS,
                Number.isFinite(serverWaitS) ? serverWaitS * 1000 : 0,
              );
          }
        })
        .finally(() => {
          clearTimeout(deadline);
          if (source.controller !== controller) return;
          source.controller = null;
          state.notify?.();
          update();
        });
    }
    return nextRetry;
  }

  function cameraHigh() {
    if (own) return Boolean(own.shown());
    const height = findCamera(state.viewer)?.pose().height;
    if (!Number.isFinite(height)) return false;
    if (height - (groundHeight() ?? 0) > CITY_MARKERS_MIN_HEIGHT_M) return true;
    if (height <= CITY_MARKER_HEIGHT_M) return false;
    try {
      return Boolean(linesHidden());
    } catch {
      return false;
    }
  }

  function draw() {
    if (set || !state.viewer) return set;
    set = drawOf(state.viewer)[own?.icon ? 'icons' : 'points']({
      id: `${own?.setPrefix ?? STREET_LEVEL_SET_PREFIX}cities:${++markerSets}`,
      show: false,
      // Lifted above terrain, they would otherwise show through the globe
      // from its far side.
      horizonCull: true,
    });
    return set;
  }

  let drawn = null;
  function update() {
    const shown = Boolean(state.enabled && state.viewer && cameraHigh());
    const names = wantedNames();
    clearTimeout(retryTimer);
    retryTimer = null;
    if (shown) {
      // Retry even when the camera stays still.
      const due = ensureLoaded(names);
      if (Number.isFinite(due))
        retryTimer = setTimeout(
          update,
          Math.min(due - Date.now(), 2_147_483_647),
        );
    }
    if (!shown) {
      for (const [name, source] of sources)
        if (name.startsWith('keyless:')) cancelRead(source);
    }
    const key = names
      .map((name) => `${name}@${sources.get(name)?.revision ?? 0}`)
      .join('|');
    if (key !== citiesKey) {
      citiesKey = key;
      for (const [name, source] of sources)
        if (!names.includes(name)) cancelRead(source);
      byId = new Map();
      for (const name of names)
        for (const city of sources.get(name)?.value ?? [])
          if (!byId.has(cityId(city))) byId.set(cityId(city), city);
      cities = [...byId.values()];
      listRevision++;
    }
    const points = shown && cities.length ? draw() : set;
    if (!points) return;
    if (shown && drawn !== cities) {
      drawn = cities;
      const color = cssColor(PROVIDER_COLORS.mapillary) || [0, 0.8, 0.4, 1];
      points.set(
        cities.map((city) =>
          own?.icon
            ? {
                id: `${prefix}${cityId(city)}`,
                pos: fromDegrees(city.lon, city.lat, CITY_MARKER_HEIGHT_M),
                height: 'absolute',
                image: own.icon,
                size: [own.iconSize, own.iconSize],
                disableDepthTest: Number.POSITIVE_INFINITY,
              }
            : {
                id: `${prefix}${cityId(city)}`,
                pos: fromDegrees(city.lon, city.lat, CITY_MARKER_HEIGHT_M),
                pixelSize: 6,
                color,
                outlineColor: [1, 1, 1, 0.9],
                outlineWidth: 1,
              },
        ),
      );
    }
    const visible = shown && Boolean(cities.length);
    if (points.show !== visible) {
      points.show = visible;
      requestRender();
    }
  }

  function attach(viewer) {
    stopListening();
    const camera = findCamera(viewer);
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(update, MOVE_DEBOUNCE_MS);
    };
    const off = camera?.on('changed', later);
    const offEnd = camera?.on('moveEnd', later);
    removeListener = () => {
      off?.();
      offEnd?.();
    };
    update();
  }

  function stopListening() {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    retryTimer = null;
    removeListener?.();
    removeListener = null;
  }

  function cancelRead(source) {
    const controller = source.controller;
    source.controller = null;
    controller?.abort(CANCELLED);
  }

  function detach() {
    stopListening();
    for (const source of sources.values()) cancelRead(source);
    if (set && set.show) {
      set.show = false;
      requestRender();
    }
  }

  function destroy() {
    detach();
    set?.dispose();
    set = null;
    drawn = null;
  }

  /** The city a pick id names, or null. */
  function cityOf(id) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) return null;
    return byId.get(id.slice(prefix.length)) ?? null;
  }

  /** Fly into the picked city; whether the id was a city marker's. */
  function handlePick(id) {
    const city = cityOf(id);
    if (!city || !state.viewer) return false;
    const fly = () =>
      cameraOf(state.viewer).flyTo(
        { lon: city.lon, lat: city.lat, height: flyHeight },
        { orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } },
      );
    if (flyTo) flyTo(fly);
    else fly();
    return true;
  }

  /** Cities with imagery while their markers show, else null. */
  function shownCount() {
    return set?.show && cities ? cities.length : null;
  }

  /** The marked cities as Context rows, or null while hidden. */
  function cityRecords() {
    if (!set?.show) return null;
    return cities.map((city) => ({
      id: `${prefix}${cityId(city)}`,
      name: city.name,
      lat: city.lat,
      lon: city.lon,
      [own?.countField ?? 'images']: city.count || null,
    }));
  }

  /** A marked city as a Context record, or undefined. */
  function contextRecord(id) {
    const city = cityOf(id);
    return city
      ? { id, name: city.name, lat: city.lat, lon: city.lon }
      : undefined;
  }

  return {
    attach,
    detach,
    destroy,
    update,
    handlePick,
    cityOf,
    shownCount,
    cities: cityRecords,
    contextRecord,
    revision: () => listRevision,
  };
}
