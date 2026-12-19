import { bearingBetweenCoordinates } from '../cockpitMath.js';
import { compassName } from '../data/compass.js';
import { codeWord } from '../data/entityContext.js';
import { adaptFirmsRecords } from '../data/firmsAdapt.js';
import { fireDetectionKey } from '../data/firmsLabels.js';
import { greatCircleKm } from '../geoDistance.js';
import { formatNumber, msg, t, tn } from '../i18n/index.js';
import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { acresText } from '../layers/perimeters/cards.js';
import { knownAt } from '../layers/perimeters/records.js';
import { createFirmsSource } from '../layers/firms/source.js';
import { firmsWindowLabel } from '../layers/firms/windowLabel.js';
import { hazardSourcesNow } from './hazardSources.js';
import { usesImperial } from '../units.js';
import {
  formatDistance,
  formatPrecipitation,
  formatRoadSpeed,
} from './unitLabels.js';

export { useHazardSources } from './hazardSources.js';

export const HAZARD_LAYERS = Object.freeze({
  quake: 'earthquakes',
  storm: 'weather-cyclones',
  wildfire: 'fire-perimeters',
  hotspots: 'local-firms',
});

/** Hazard rows a card lists, and while a search narrows it. */
export const HAZARD_ROWS = 5;
export const HAZARD_SEARCH_ROWS = 12;
/** How many hazard rows a card lists, searching or not. */
export const hazardRowCap = (searching) =>
  searching ? HAZARD_SEARCH_ROWS : HAZARD_ROWS;
/** What a hazard row is searched by: its title, detail and layer name. */
export const hazardSearchFields = (hazard, layerName) => [
  hazard.title,
  hazard.detail,
  layerName,
];

// Weather is kept per spot. Hazard feeds are global snapshots shared by
// all spots for a few minutes.

const BRIEF_TTL_MS = 10 * 60_000;
const FEED_TTL_MS = 5 * 60_000;

const briefs = new Map();
/**
 * Read weather for a spot. A failed read is forgotten so the next call retries.
 * @param {number} lat
 * @param {number} lon
 * @param {(lat: number, lon: number, options: {signal: AbortSignal}) => Promise<object>} load
 * @param {{force?: boolean}} [options] `force` reads again whatever is kept.
 */
export function regionalBrief(lat, lon, load, { force = false } = {}) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const kept = briefs.get(key);
  if (!force && kept && Date.now() - kept.at < BRIEF_TTL_MS)
    return kept.promise;
  const forget = () => {
    if (briefs.get(key)?.promise === promise) briefs.delete(key);
    return null;
  };
  // The kept read is shared by every card at this spot, so no card aborts it.
  const promise = Promise.resolve()
    .then(() => load(lat, lon, { signal: new AbortController().signal }))
    .then((brief) => brief ?? forget(), forget);
  briefs.set(key, { at: Date.now(), promise });
  if (briefs.size > 40) briefs.delete(briefs.keys().next().value);
  return promise;
}

const feeds = new Map();
let feedsVersion = 0;
function snapshot(name, load, force) {
  // Snapshots read through other sources are dropped.
  const { version } = hazardSourcesNow();
  if (version !== feedsVersion) {
    feeds.clear();
    feedsVersion = version;
  }
  const kept = feeds.get(name);
  if (!force && kept && Date.now() - kept.at < FEED_TTL_MS) return kept.promise;
  // A source that is not there throws at once: unavailable, as a failed read.
  const promise = Promise.resolve()
    .then(load)
    .catch(() => null);
  feeds.set(name, { at: Date.now(), promise });
  return promise;
}

// Read hazard `name` through the application's source, else `byDefault()`,
// as the layers read theirs. The kept snapshot is shared by every card, so
// no card aborts it.
const feed = (name, byDefault, force) =>
  snapshot(
    name,
    () => {
      const { sources } = hazardSourcesNow();
      const source = sources ? sources[name] : byDefault();
      if (!source) throw new Error(`No ${name} source`);
      return source.getSnapshot({ signal: new AbortController().signal });
    },
    force,
  );

/** The compass point from one spot to another, like "NE". */
function compassPoint(from, to) {
  return compassName(
    bearingBetweenCoordinates(from.lat, from.lon, to.lat, to.lon) ?? 0,
  );
}

/** A storm as "Hurricane Melissa": its class in words when the code has them. */
function stormTitle(storm) {
  const word = codeWord('classification', storm.classification);
  if (!word)
    return [storm.classification, storm.name].filter(Boolean).join(' ');
  return storm.name
    ? t('{kind} {name}', { kind: t(word), name: storm.name })
    : t(word);
}

/**
 * Hazard rows within a radius, nearest first within each kind, and the kinds
 * whose requested feeds were unavailable. Every kind uses the same
 * radius, the one Context's radius control sets. Satellite fire hits need a
 * FIRMS key the browser cannot see, so they are read only with `fires`: while
 * the FIRMS layer is on, which has found the key works.
 */
export async function hazardReadNear(
  lat,
  lon,
  radiusKm = 250,
  { fires: withFires = false, force = false, excludeKey = '' } = {},
) {
  const here = { lat, lon };
  const [quakeRows, stormSnap, perimeterSnap, fireSnap] = await Promise.all([
    feed('earthquakes', createUsgsEarthquakeSource, force),
    feed('cyclones', createCycloneSource, force),
    feed('perimeters', createWfigsPerimeterSource, force),
    withFires ? feed('fires', createFirmsSource, force) : null,
  ]);
  const found = [];
  const add = (row) => {
    row.distanceKm = greatCircleKm(here, row.at);
    row.direction = compassPoint(here, row.at);
    found.push(row);
  };

  for (const quake of Array.isArray(quakeRows) ? quakeRows : []) {
    if (excludeKey === `earthquakes:${quake.stableId}`) continue;
    const at = { lat: quake.lat, lon: quake.lon };
    if (!(greatCircleKm(here, at) <= radiusKm)) continue;
    add({
      kind: 'quake',
      // The item to open on its layer when the row is picked.
      item:
        (quake.stableId ?? quake.id)
          ? {
              layerId: HAZARD_LAYERS.quake,
              id: String(quake.stableId ?? quake.id),
            }
          : null,
      icon: 'earthquake',
      title: Number.isFinite(Number.parseFloat(quake.mag))
        ? t('M{mag} earthquake', { mag: Number(quake.mag).toFixed(1) })
        : t('Earthquake'),
      detail: quake.place || '',
      time: quake.time,
      at,
    });
  }
  for (const storm of stormSnap?.storms || []) {
    if (excludeKey === `weather-cyclones:cyclone:${storm.id}`) continue;
    const at = {
      lat: storm.position?.latitude,
      lon: storm.position?.longitude,
    };
    if (!(greatCircleKm(here, at) <= radiusKm)) continue;
    add({
      kind: 'storm',
      item: storm.id
        ? { layerId: HAZARD_LAYERS.storm, id: `cyclone:${storm.id}` }
        : null,
      icon: 'cyclone',
      title: stormTitle(storm),
      detail: storm.windKt ? t('{n} kt winds', { n: storm.windKt }) : '',
      time: Date.parse(storm.positionAt) || null,
      at,
    });
  }
  for (const fire of perimeterSnap?.fires || []) {
    if (excludeKey === `fire-perimeters:${fire.stableId}`) continue;
    // The point the fire's card stands on, close enough for "how far".
    const at = fire.anchor;
    if (!at || !(greatCircleKm(here, at) <= radiusKm)) continue;
    const acres = Number(fire.acres);
    add({
      kind: 'wildfire',
      item:
        (fire.stableId ?? fire.id)
          ? {
              layerId: HAZARD_LAYERS.wildfire,
              id: String(fire.stableId ?? fire.id),
            }
          : null,
      icon: 'local_fire_department',
      title: fire.name || t('Wildfire'),
      detail: [
        Number.isFinite(acres) ? acresText(acres) : '',
        Number.isFinite(fire.containedPct)
          ? t('{n}% contained', { n: fire.containedPct })
          : '',
        fire.category === 'RX' ? t('prescribed burn') : '',
      ]
        .filter(Boolean)
        .join(' · '),
      time:
        knownAt(fire.updatedTime, perimeterSnap?.at) ||
        knownAt(fire.discoveredTime, perimeterSnap?.at) ||
        null,
      at,
    });
  }
  // Satellite fire hits are many small points: count the close ones.
  const fireRows = Array.isArray(fireSnap?.fires) ? fireSnap.fires : [];
  const selectedDetection = excludeKey.startsWith('local-firms:');
  const hits = (selectedDetection ? adaptFirmsRecords(fireRows) : fireRows)
    .filter(
      (fire) =>
        !selectedDetection ||
        `local-firms:${fireDetectionKey(fire)}` !== excludeKey,
    )
    .map((fire) => ({
      lat: Number(fire.lat ?? fire.latitude),
      lon: Number(fire.lon ?? fire.longitude),
    }))
    .filter((at) => greatCircleKm(here, at) <= radiusKm);
  if (hits.length) {
    const nearest = hits.reduce((a, b) =>
      greatCircleKm(here, a) <= greatCircleKm(here, b) ? a : b,
    );
    add({
      kind: 'hotspots',
      icon: 'local_fire_department',
      title: tn(
        hits.length,
        '{count} satellite fire hit',
        '{count} satellite fire hits',
      ),
      detail: firmsWindowLabel(fireSnap?.at) ?? t('last day'),
      time: null,
      at: nearest,
    });
  }
  const order = { storm: 0, wildfire: 1, hotspots: 2, quake: 3 };
  found.sort(
    (a, b) => order[a.kind] - order[b.kind] || a.distanceKm - b.distanceKm,
  );
  const failed = [];
  if (quakeRows === null) failed.push('quake');
  if (stormSnap === null || stormSnap.unavailable) failed.push('storm');
  if (perimeterSnap === null) failed.push('wildfire');
  if (withFires && (fireSnap === null || fireSnap.keyRequired))
    failed.push('hotspots');
  return { rows: found, failed };
}

/** Title-case copy for a WMO weather code, and the icon that goes with it. */
export function weatherLook(code) {
  const value = code == null || code === '' ? NaN : Number(code);
  if (!Number.isFinite(value))
    return { label: msg('Conditions unknown'), icon: 'partly_cloudy_day' };
  if (value === 0) return { label: msg('Clear'), icon: 'sunny' };
  if (value <= 2)
    return { label: msg('Partly cloudy'), icon: 'partly_cloudy_day' };
  if (value === 3) return { label: msg('Overcast'), icon: 'cloud' };
  if (value === 45 || value === 48) return { label: msg('Fog'), icon: 'foggy' };
  if (value >= 51 && value <= 57)
    return { label: msg('Drizzle'), icon: 'rainy' };
  if (value >= 61 && value <= 67) return { label: msg('Rain'), icon: 'rainy' };
  if (value >= 71 && value <= 77)
    return { label: msg('Snow'), icon: 'weather_snowy' };
  if (value >= 80 && value <= 82)
    return { label: msg('Rain showers'), icon: 'rainy' };
  if (value >= 85 && value <= 86)
    return { label: msg('Snow showers'), icon: 'weather_snowy' };
  if (value >= 95) return { label: msg('Thunderstorm'), icon: 'thunderstorm' };
  return { label: msg('Mixed conditions'), icon: 'partly_cloudy_day' };
}

export function weatherFacts(now) {
  if (!now) return [];
  const facts = [];
  // Metric text stays as it was; the imperial system converts (src/units.js).
  const imperial = usesImperial();
  if (Number.isFinite(now.windKph)) {
    const speed = imperial
      ? formatRoadSpeed(now.windKph)
      : t('{n} km/h', { n: formatNumber(Math.round(now.windKph)) });
    facts.push({
      field: 'wind',
      label: t('Wind'),
      value: Number.isFinite(now.windDirectionDeg)
        ? t('{speed} {direction}', {
            speed,
            direction: t(compassName(now.windDirectionDeg)),
          })
        : speed,
    });
  }
  if (Number.isFinite(now.cloudCoverPct))
    facts.push({
      label: t('Cloud'),
      value: t('{n}%', { n: formatNumber(Math.round(now.cloudCoverPct)) }),
    });
  if (Number.isFinite(now.visibilityM))
    facts.push({
      label: t('Visibility'),
      value: imperial
        ? formatDistance(now.visibilityM, {
            largeOnly: true,
            system: 'imperial',
          })
        : t('{n} km', {
            n: formatNumber(
              now.visibilityM >= 10_000
                ? Math.round(now.visibilityM / 1000)
                : Number((now.visibilityM / 1000).toFixed(1)),
            ),
          }),
    });
  if (Number.isFinite(now.precipitationMm))
    facts.push({
      label: t('Precipitation'),
      value: imperial
        ? formatPrecipitation(now.precipitationMm)
        : t('{n} mm', {
            n: formatNumber(now.precipitationMm, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }),
          }),
    });
  return facts;
}

export const SATELLITE_NEARBY_LAYERS = Object.freeze([
  'satellites',
  'flights',
  'bikeshare',
  'rail',
  'transit',
  'air-quality',
  'earthquakes',
  'weather-cyclones',
  'fire-perimeters',
  'local-firms',
  'rocket-launches',
]);
