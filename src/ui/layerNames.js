/**
 * Layer and source names as the page shows them.
 *
 * Layer ids, English module names (`layer.name`) and declared source names
 * stay English in layer state, share links and AI tool output; these helpers
 * translate them only at a presentation boundary. The layer panel, the HUD
 * and the voice card name a layer the same way through them.
 *
 * Pure: imports only i18n, no DOM.
 * @module ui/layerNames
 */
import { msg, t, translateKnown } from '../i18n/index.js';

/** English module names (`layer.name`) by layer id. */
export const LAYER_NAME_KEYS = Object.freeze({
  flights: msg('Live Flights'),
  military: msg('Military Flights'),
  earthquakes: msg('Earthquakes (24h)'),
  satellites: msg('Satellites'),
  'rocket-launches': msg('Space Missions (30d)'),
  traffic: msg('Street Traffic'),
  cctv: msg('CCTV'),
  radio: msg('Radio'),
  bikeshare: msg('Bikeshare'),
  'ais-live-vessels': msg('Live AIS Vessels'),
  'military-installations': msg('Mapped Installations'),
  'military-awareness': msg('Global Context'),
  'local-datacenters': msg('Datacenters'),
  'local-dams': msg('Dams'),
  'telegeography-submarine-cables': msg('Submarine Cables'),
  'local-firms': msg('FIRMS Active Fires'),
  'local-adsb': msg('Local ADS-B'),
  'osm-places': msg('OSM Places'),
  transit: msg('Transit'),
  rail: msg('Rail'),
  'recent-imagery': msg('Recent Imagery'),
  'fire-perimeters': msg('Fire Perimeters'),
  'gnss-integrity': msg('GNSS Integrity'),
  'drone-airspace': msg('Prohibited & Restricted Airspace'),
  'wildlife-sightings': msg('Wildlife Sightings'),
  volcanoes: msg('Volcanoes (US)'),
  tsunami: msg('Tsunami Bulletins'),
  airspace: msg('Airspace TFRs (US)'),
  'flood-gauges': msg('Flood Gauges (US)'),
  'power-outages': msg('Power Outages (US)'),
  'night-lights': msg('Night Lights'),
  alerts: msg('Cross-Layer Alerts'),
  's2-ghostmaps': msg('S2 GhostMaps'),
  news: msg('News'),
  shipwrecks: msg('Shipwrecks'),
  wind: msg('Wind'),
  'weather-radar': msg('Rain radar'),
  'weather-satellite': msg('Satellite clouds'),
  'weather-lightning': msg('Lightning density'),
  'weather-cyclones': msg('Cyclone advisories'),
  'air-quality': msg('Air quality'),
  directions: msg('Directions'),
  'alpr-cameras': msg('ALPR Cameras'),
  'sea-marks': msg('Sea Marks'),
  'ski-pistes': msg('Ski Pistes'),
});

/** The layer panel's own English names, where they differ from the module's. */
export const PANEL_LABEL_KEYS = Object.freeze({
  'ais-live-vessels': msg('Live Vessels'),
  bikeshare: msg('Bike Share'),
  cctv: msg('Cameras'),
  'street-level': msg('Street Level'),
  'alpr-cameras': msg('Mapped ALPR Cameras'),
  'local-datacenters': msg('Data Centers'),
  'local-firms': msg('Active Fires'),
});

/** What the loading status names for a load that is not a layer's. */
export const LOADING_NAME_KEYS = Object.freeze({
  'place-names': msg('Place names'),
});

// Looked up by the English text, so a surface that holds `layer.name` keeps
// its English data and only the shown text translates.
const MODULE_NAME_KEYS = new Map(
  [
    ...Object.values(LAYER_NAME_KEYS),
    ...Object.values(PANEL_LABEL_KEYS),
    ...Object.values(LOADING_NAME_KEYS),
  ].map((key) => [key, key]),
);

/**
 * Translate a layer's English module name for display; any other text
 * (a provider name, an unknown layer) is returned unchanged.
 * @param {string} name English `layer.name`.
 * @returns {string}
 */
export function localizeLayerName(name) {
  const key = MODULE_NAME_KEYS.get(String(name ?? '').trim());
  return key ? t(key) : name;
}

/**
 * A layer id's module name in the active language, or null for an id this
 * module does not know.
 * @param {string} id Layer id, e.g. `earthquakes`.
 * @returns {string|null}
 */
export function layerNameForId(id) {
  const key = Object.hasOwn(LAYER_NAME_KEYS, id)
    ? LAYER_NAME_KEYS[id]
    : Object.hasOwn(PANEL_LABEL_KEYS, id)
      ? PANEL_LABEL_KEYS[id]
      : null;
  return key ? t(key) : null;
}

/**
 * A layer's panel label in the active language: `PANEL_LABEL_KEYS` wins over
 * `LAYER_NAME_KEYS`, falling back to `fallbackName` or `id`. Matches how
 * `LayerPanel` labels each row.
 * @param {string} id Layer id.
 * @param {string} [fallbackName]
 * @returns {string}
 */
export function panelLayerName(id, fallbackName = '') {
  if (Object.hasOwn(PANEL_LABEL_KEYS, id)) return t(PANEL_LABEL_KEYS[id]);
  if (Object.hasOwn(LAYER_NAME_KEYS, id)) return t(LAYER_NAME_KEYS[id]);
  return fallbackName || String(id ?? '');
}

/**
 * A layer as shown: its English module name or its id, whichever is known,
 * in the active language; otherwise the text as given.
 * @param {string} [name] English `layer.name`, or an id when the layer had none.
 * @param {string} [id] Layer id.
 * @returns {string}
 */
export function shownLayerName(name, id) {
  // One name per layer on every surface: the Data Layers panel's, where it
  // has its own (Active Fires, Bike Share, Cameras…).
  if (id && Object.hasOwn(PANEL_LABEL_KEYS, id)) return t(PANEL_LABEL_KEYS[id]);
  const text = String(name ?? '').trim();
  if (text && MODULE_NAME_KEYS.has(text)) return t(MODULE_NAME_KEYS.get(text));
  return layerNameForId(id || text) || text || String(id ?? '');
}

// Layer-declared source names. Provider names (USGS, CelesTrak, GTFS-RT…)
// are not listed and pass through unchanged unless the catalog knows them.
const SOURCE_LABEL_KEYS = new Map(
  [
    msg('Flights'),
    msg('Military aircraft'),
    msg('Vessels'),
    msg('Browser SDR · WebUSB'),
    msg('CCTV + Street View fallback'),
    msg('OpenStreetMap + optional Google Maps Places'),
    msg('GFS / ECMWF IFS · FORECAST'),
    msg('NOAA nowCOAST · OBSERVED'),
    msg('OSM routing'),
    msg('Mapped camera locations'),
    msg('OpenStreetMap · community mapped'),
  ].map((key) => [key, key]),
);

/**
 * A layer's declared source name as shown.
 * @param {string} source English source name, e.g. `Flights` or `OpenSky`.
 * @returns {string}
 */
export function sourceLabel(source) {
  if (typeof source !== 'string') return source;
  if (source === 'Local') return t('Local', { context: 'data source' });
  const key = SOURCE_LABEL_KEYS.get(source);
  if (key) return t(key);
  // A layer with several providers joins their names ("Mapillary · Google
  // Street View"); a name with a translation shows it.
  return source.includes(' · ')
    ? source.split(' · ').map(translateKnown).join(' · ')
    : translateKnown(source);
}

/**
 * A provider name with the feed state it answered in, so a fallback or a
 * snapshot that stopped updating does not read as the live primary feed:
 * "adsb.lol · FALLBACK", "OpenSky · 3 min ago".
 * @param {string} source English source name.
 * @param {'fallback'|'stale'|null} status Feed state from `layerFeedState`.
 * @param {string} [ageText] How old a stale snapshot is, as shown ("3 min
 *   ago"); without it the snapshot reads Cached.
 * @returns {string}
 */
export function sourceStatusLabel(source, status, ageText = '') {
  const name = sourceLabel(source);
  if (status === 'fallback') return `${name} · ${t('FALLBACK')}`;
  if (status === 'stale') return `${name} · ${ageText || t('Cached')}`;
  return name;
}

export function layerSourceText(row) {
  const stats = row?.stats || {};
  return stats.sourceVerbatim === true && stats.source
    ? stats.source
    : sourceLabel(stats.source || row?.source);
}
