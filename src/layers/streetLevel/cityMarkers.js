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

const mostImageryFirst = (byId) =>
  [...byId.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, CITY_MARKERS_MAX);

/** A partial overview adds to the cities kept; a complete one replaces them. */
function mergeCities(kept, found) {
  if (!found?.length) return kept ?? found;
  if (!kept?.length) return found;
  const byId = new Map(kept.map((city) => [cityId(city), city]));
  for (const city of found) byId.set(cityId(city), city);
  return mostImageryFirst(byId);
}

/** Count one overview cell `[lon, lat, count, pointLon?, pointLat?]` for the largest city near it. */
function addCell(byId, cityCells, [lon, lat, count, pointLon, pointLat]) {
  let best = null;
  for (const city of citiesWithin(cityCells, lat, lon, CITY_RADIUS_KM))
    if (
      city.population >= CITY_MIN_POPULATION &&
      (!best || city.population > best.population)
    )
      best = city;
  if (!best) return;
  const id = best.wikidata || `${best.name}@${best.latitude},${best.longitude}`;
  const n = Number(count) || 0;
  const at =
    Number.isFinite(pointLon) && Number.isFinite(pointLat)
      ? { lat: pointLat, lon: pointLon }
      : { lat, lon };
  const known = byId.get(id);
  if (!known) {
    byId.set(id, {
      id,
      name: best.name,
      lat: best.latitude,
      lon: best.longitude,
      count: n,
      target: { ...at, count: n },
    });
    return;
  }
  known.count += n;
  // A click flies to a real point of the city's densest cell, not its
  // catalog centre or a cell mean.
  if (n > known.target.count) known.target = { ...at, count: n };
}

// As vectorTiles.js nextTask, without pulling the tile sources into this package.
const nextTask = () =>
  globalThis.scheduler?.yield
    ? globalThis.scheduler.yield()
    : new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Overview cells `[lon, lat, count, pointLon, pointLat]` (mean point, count,
 * one real point of the cell) as named cities (`addCell`): each cell counts
 * for the largest city of at least 100,000 people within 30 km, cells with
 * none are dropped, and cities are merged by Wikidata id, most imagery first;
 * the point, when given, is where the city's flight goes. Yields to the page
 * between slices of cells.
 */
export async function citiesFromCellsInSlices(
  cells,
  cityCells,
  signal,
  slice = 2000,
) {
  const byId = new Map();
  const list = cells || [];
  for (let at = 0; at < list.length; at++) {
    if (at && at % slice === 0) {
      await nextTask();
      signal?.throwIfAborted();
    }
    addCell(byId, cityCells, list[at]);
  }
  return mostImageryFirst(byId);
}

/**
 * Largest first, at most PROBE_CITIES_PER_COUNTRY from one country, skipping
 * cities within the radius of a larger one.
 */
export function largestCities(rows, limit = PROBE_CITIES) {
  const cities = [];
  const perCountryCount = new Map();
  for (const [name, lat, lon, , country, id] of rows || []) {
    if (cities.length >= limit) break;
    const taken = country ? (perCountryCount.get(country) ?? 0) : 0;
    if (taken >= PROBE_CITIES_PER_COUNTRY) continue;
    const city = { id: id || name, name, lat, lon, count: 0 };
    if (cities.some((larger) => greatCircleKm(larger, city) <= CITY_RADIUS_KM))
      continue;
    cities.push(city);
    if (country) perCountryCount.set(country, taken + 1);
  }
  return cities;
}

/**
 * Probe the provider's cities concurrently, reporting each answer; partial
 * when some failed and are left for retry.
 */
export async function probeCities(cities, provider, { signal, onAnswer } = {}) {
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
        const has = await provider.hasImageryNear(cities[at], { signal });
        signal?.throwIfAborted();
        answered++;
        onAnswer?.(cities[at], has || false);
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
  return { partial: failed > 0 };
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
  /** Which source each shown city came from, for its dot's colour. */
  let sourceOf = new Map();
  let listRevision = 0;
  let citiesKey = null;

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
    const names = [];
    for (const { on, def, instance } of state.providers.values()) {
      if (!on) continue;
      if (def.id === 'mapillary') names.unshift(def.id);
      else if (typeof instance.hasImageryNear === 'function')
        names.push(def.id);
    }
    return names;
  }

  /** A keyless provider whose cities are probed one by one. */
  const isProbed = (name) => name !== 'own' && name !== 'mapillary';

  /** The dot colour of the provider a source name reads. */
  function colorOf(name) {
    const def = state.providers.get(name)?.def;
    return (
      cssColor(def?.colors?.coverage ?? PROVIDER_COLORS.mapillary) || [
        0, 0.8, 0.4, 1,
      ]
    );
  }

  // A flight aims at the picture that confirmed the city when the probe
  // answered its position; the city's own record keeps the catalog position.
  const confirmedCities = (source) =>
    source.probeList
      .filter((city) => source.probed.get(cityId(city)))
      .map((city) => {
        const hit = source.probed.get(cityId(city));
        return Number.isFinite(hit?.lat) && Number.isFinite(hit?.lon)
          ? { ...city, target: { lat: hit.lat, lon: hit.lon, count: 0 } }
          : city;
      });

  function readerFor(name) {
    if (name === 'own') return own.load;
    const provider = state.providers.get(name)?.instance;
    if (isProbed(name))
      return async (pack, signal) => {
        const source = sourceFor(name);
        source.probeList ??= largestCities(pack.rows);
        const todo = source.probeList.filter(
          (city) => !source.probed.has(cityId(city)),
        );
        const { partial } = await probeCities(todo, provider, {
          signal,
          onAnswer: (city, has) => source.probed.set(cityId(city), has),
        });
        return { cities: confirmedCities(source), partial };
      };
    // The overview counts all imagery: its z3 points carry no date or camera type for the filter.
    return async (pack, signal) => {
      const answer = await provider?.overview?.({ signal });
      if (!answer?.configured) return { cities: null, partial: true };
      return {
        cities: answer.cells?.length
          ? await citiesFromCellsInSlices(answer.cells, pack.cells, signal)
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
            answer.partial && !source.probeList
              ? mergeCities(source.value, cities)
              : cities;
          source.revision++;
          if (answer.partial)
            source.retryAt =
              Date.now() +
              Math.max(
                name === 'mapillary'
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
            name === 'mapillary' &&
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
    // Below the dots' own height nothing shows: no ground sample needed.
    if (height <= CITY_MARKER_HEIGHT_M) return false;
    if (height - (groundHeight() ?? 0) > CITY_MARKERS_MIN_HEIGHT_M) return true;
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
        if (isProbed(name)) cancelRead(source);
    }
    const key = names
      .map((name) => `${name}@${sources.get(name)?.revision ?? 0}`)
      .join('|');
    if (key !== citiesKey) {
      citiesKey = key;
      for (const [name, source] of sources)
        if (!names.includes(name)) cancelRead(source);
      byId = new Map();
      sourceOf = new Map();
      for (const name of names)
        for (const city of sources.get(name)?.value ?? [])
          if (!byId.has(cityId(city))) {
            byId.set(cityId(city), city);
            sourceOf.set(cityId(city), name);
          }
      cities = [...byId.values()];
      listRevision++;
    }
    const points = shown && cities.length ? draw() : set;
    if (!points) return;
    if (shown && drawn !== cities) {
      drawn = cities;
      const colors = own?.icon
        ? null
        : new Map(names.map((name) => [name, colorOf(name)]));
      points.set(
        cities.map((city) => {
          const base = {
            id: `${prefix}${cityId(city)}`,
            pos: fromDegrees(city.lon, city.lat, CITY_MARKER_HEIGHT_M),
          };
          return own?.icon
            ? {
                ...base,
                height: 'absolute',
                image: own.icon,
                size: [own.iconSize, own.iconSize],
                disableDepthTest: Number.POSITIVE_INFINITY,
              }
            : {
                ...base,
                pixelSize: 6,
                color: colors.get(sourceOf.get(cityId(city))),
                outlineColor: [1, 1, 1, 0.9],
                outlineWidth: 1,
              };
        }),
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

  /** Fly into the picked city; whether it flew. */
  function handlePick(id) {
    const city = cityOf(id);
    if (!city || !state.viewer) return false;
    const to = city.target ?? city;
    const fly = () =>
      cameraOf(state.viewer).flyTo(
        { lon: to.lon, lat: to.lat, height: flyHeight },
        { orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } },
      );
    if (!flyTo) {
      fly();
      return true;
    }
    return flyTo(fly) !== false;
  }

  /** Whether a draw hit is one of these city dots. */
  function ownsHit(hit) {
    return Boolean(hit && set && hit.set === set.id);
  }

  /** The imagery filter changed: the keyless providers' cities are asked again under it. */
  function resetProbes() {
    for (const [name, source] of sources)
      if (isProbed(name)) {
        cancelRead(source);
        sources.delete(name);
      }
    // No real key equals null: the next update rebuilds the list.
    citiesKey = null;
  }

  /** Cities with imagery while their markers show, else null. */
  function shownCount() {
    return set?.show ? cities.length : null;
  }

  /** The marked cities as Context rows, or null while hidden. */
  function cityRecords() {
    if (!set?.show) return null;
    return cities.map((city) => ({
      id: `${prefix}${cityId(city)}`,
      name: city.name,
      lat: city.lat,
      lon: city.lon,
      ...(own?.countField && { [own.countField]: city.count || null }),
    }));
  }

  /** A marked city as a Context record, or undefined. */
  function contextRecord(id) {
    const city = cityOf(id);
    return city
      ? { id, name: city.name, lat: city.lat, lon: city.lon }
      : undefined;
  }

  /** A layer's city methods for Context and the card, while `enabled()`. */
  function layerMethods(enabled) {
    return {
      /** The marked cities while their dots show. */
      getCities: () => (enabled() ? cityRecords() : null),
      isCity: (id) => enabled() && cityOf(id) !== null,
      /** Fly into a marked city by its row id; whether it flew. */
      flyToCity: (id) => (enabled() ? handlePick(id) : false),
    };
  }

  return {
    attach,
    detach,
    destroy,
    update,
    handlePick,
    cityOf,
    ownsHit,
    resetProbes,
    layerMethods,
    shownCount,
    cities: cityRecords,
    contextRecord,
    revision: () => listRevision,
  };
}
