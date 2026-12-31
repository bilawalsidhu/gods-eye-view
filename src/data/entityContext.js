import {
  EARTH_RADIUS_KM,
  greatCircleKm as distanceKm,
} from '../geoDistance.js';
import { isAircraftLayer } from './aircraftLayerIds.js';
import { aircraftCountryCode } from './aircraftCountry.js';
import { getContextStore } from './contextStore.js';
import {
  CONTEXT_AREA,
  CONTEXT_FEATURE,
  CONTEXT_LINES,
  footprintTest,
  groundLineCrossing,
  linePointInCap,
  linePointInRect,
  linePointWithinRadius,
} from './contextGeometry.js';
import { pointInPreparedArea, prepareArea } from './areaGeometry.js';
import { msg } from '../i18n/marker.js';
import { GNSS_BAND_WORDS, NEWS_SEVERITY_WORDS } from './layerCodeWords.js';
import { formatNumber, getLocale, t } from '../i18n/index.js';
import { installationDisplayName } from '../layers/installations/classLabel.js';
import { AIRCRAFT_CLASS_LABELS } from './aircraftClass.js';
import { heightsArePressure } from './flightLevelRule.js';

export { setFlightLevelRule } from './flightLevelRule.js';
import { aircraftEmergency } from './aircraftEmergency.js';
import {
  VESSEL_CATEGORY_CONTEXT,
  VESSEL_CATEGORY_LABELS,
} from './vesselCategoryLabels.js';
import { vesselCategory } from './vesselTypes.js';
import { resolveRecordFlagIso } from './spotlight.js';
import { vesselFacts, vesselSizeFact, vesselTypeFact } from './vesselFacts.js';
import { firePassesFilter } from './firmsIntensity.js';
import { fireDetectionKey } from './firmsLabels.js';
import {
  UNNAMED_PLACE_NAMES,
  installationShownName,
} from './installationNames.js';
import { fromDegrees, fromRadians } from '../geo/ellipsoid.js';
import { unitVector } from '../geo/vector.js';
import { horizonFrom } from '../geo/horizon.js';
import {
  boxReach,
  recordFrameTest,
  viewFrameBoxTest,
  viewFrameTest,
} from '../geo/viewFrame.js';
import { KNOT_MPS } from './units.js';
import { compassName } from './compass.js';

/**
 * One way to read any thing on the map, whichever layer holds it.
 *
 * Layers already list their loaded items through `getAnalystRecords()` (the
 * records voice and the analyst answer from) and identify a clicked item
 * through `resolvePickedContext()`. This module joins the two: it finds the
 * record behind an identity, turns it into a card (title, kind, facts), lists
 * the nearest items of the same kind and of other layers, and searches every
 * enabled layer by name for the omnibar.
 *
 * It reads only; nothing here moves the camera or changes a layer.
 */

/**
 * How a layer's items are named and drawn, by layer id. `headline` names the
 * fields that lead a card as its big figures, in order; `name` is what an
 * item without a name of its own goes by. `kind` is also the English the card
 * shows, through t(), for what the item is.
 */
const AIRCRAFT = {
  kind: msg('aircraft'),
  icon: 'flight',
  moving: true,
  headline: ['altitudeM', 'speedMps', 'heading'],
};
const KINDS = Object.freeze({
  flights: AIRCRAFT,
  military: { ...AIRCRAFT, icon: 'fighter_jet' },
  'local-adsb': AIRCRAFT,
  'ais-live-vessels': {
    kind: msg('vessel'),
    icon: 'directions_boat',
    moving: true,
    headline: ['vesselType', 'speedKts', 'courseDeg'],
  },
  satellites: {
    kind: msg('satellite'),
    icon: 'satellite_alt',
    moving: true,
    headline: ['altitudeM', 'speedMps'],
  },
  'rocket-launches': { kind: msg('launch'), icon: 'rocket_launch' },
  'local-firms': {
    kind: msg('fire'),
    icon: 'local_fire_department',
    headline: ['frp', 'confidence'],
    name: msg('Fire detection'),
  },
  'fire-perimeters': {
    kind: msg('fire perimeter'),
    icon: 'mode_heat',
    headline: ['acres', 'containedPct'],
  },
  earthquakes: {
    kind: msg('earthquake'),
    icon: 'earthquake',
    headline: ['magnitude', 'depthKm'],
  },
  'weather-cyclones': {
    kind: msg('storm'),
    icon: 'cyclone',
    headline: ['windKt', 'pressureHpa'],
  },
  'air-quality': {
    kind: msg('air quality station'),
    icon: 'aq',
    headline: ['value', 'band'],
  },
  'military-installations': {
    kind: msg('installation'),
    icon: 'fort',
    headline: ['installationType'],
  },
  'local-dams': { kind: msg('dam'), icon: 'water', headline: ['capacity'] },
  'local-datacenters': {
    kind: msg('data centre'),
    icon: 'dns',
    headline: ['capacity'],
  },
  'osm-places': { kind: msg('place'), icon: 'location_on' },
  transit: {
    kind: msg('vehicle'),
    icon: 'airport_shuttle',
    moving: true,
    headline: ['speedMps', 'courseDeg'],
  },
  bikeshare: {
    kind: msg('bike station'),
    icon: 'pedal_bike',
    headline: ['bikesAvailable', 'docksAvailable', 'capacity'],
  },
  'alpr-cameras': {
    kind: msg('plate reader'),
    icon: 'photo_camera',
    // Who runs it or, unmapped, who made it, as the map label names it.
    headline: ['operator', 'manufacturer', 'directionDeg', 'cameraType'],
  },
  cctv: { kind: msg('camera'), icon: 'videocam' },
  // A photo opened in Street Level.
  'street-level': {
    kind: msg('street photo'),
    icon: 'streetview',
    name: msg('Street-level photo'),
  },
  'drone-airspace': {
    kind: msg('airspace'),
    icon: 'block',
    // Floor, ceiling and when it is active; its type and agency read under
    // the title.
    headline: ['lowerAltitude', 'upperAltitude', 'timesOfUse'],
  },
  'us-tfr': {
    kind: msg('airspace'),
    icon: 'pentagon',
    // Its type and status read under the title.
    headline: [
      'heightsInForce',
      'lowerAltitude',
      'upperAltitude',
      'activeHours',
      'startsAt',
      'endsAt',
    ],
  },
  'wildlife-sightings': { kind: msg('sighting'), icon: 'pets' },
  rail: {
    kind: msg('train'),
    icon: 'train',
    moving: true,
    headline: ['speedMps', 'courseDeg'],
  },
  traffic: {
    kind: msg('road segment'),
    icon: 'traffic',
    headline: ['flow', 'flowPct'],
  },
  'telegeography-submarine-cables': {
    kind: msg('submarine cable'),
    icon: 'cable',
  },
  'bhote-koshi-2026': { kind: msg('evidence'), icon: 'photo_camera' },
  'bhote-koshi-locator': { kind: msg('place'), icon: 'location_on' },
  'military-awareness': { kind: msg('contact'), icon: 'radar' },
  news: { kind: msg('news report'), icon: 'newspaper' },
  shipwrecks: {
    kind: msg('shipwreck'),
    icon: 'scuba_diving',
    // Deaths lead, as on its map card.
    headline: ['casualties', 'depthM'],
  },
  // A placemark of an S2 GhostMaps map; its map and category read as facts.
  's2-ghostmaps': { kind: msg('report'), icon: 'flag' },
  // A sampled cell of the GNSS Integrity layer: its low-accuracy score and
  // band lead, as its legend names them.
  'gnss-integrity': {
    kind: msg('GNSS area'),
    icon: 'my_location',
    headline: ['lowAccuracyPct', 'scoreBand'],
    name: msg('Sampled GNSS area'),
  },
});

/** Fields a record may name itself by, best first. */
const TITLE_FIELDS = [
  'callsign',
  'name',
  'title',
  'label',
  'place',
  'registration',
];
/** Fields that identify an item, for matching a click or a search. */
// `key` is a layer's own key where it differs from the record's id (a
// transit vehicle is keyed by feed and vehicle, and named by its fleet number).
const KEY_FIELDS = ['icao24', 'mmsi', 'noradId', 'usgsId', 'id', 'key'];
/**
 * How many records to ask a layer for when all are wanted. Layers read a
 * missing or unbounded count as their own small default, so this is a number
 * large enough for most layers. FIRMS Nearby reads its filtered points directly.
 */
const ALL_RECORDS = 100_000;
/** The analyst records' option that keeps simulated items. */
const INCLUDE_SIMULATED = Object.freeze({ includeSimulated: true });
/** Layers whose analyst records take `INCLUDE_SIMULATED`. */
const SIMULATED_LAYERS = new Set(['flights']);
/** Fields searched by the omnibar, besides the key fields. */
const SEARCH_FIELDS = [
  'callsign',
  'name',
  'registration',
  'place',
  'operator',
  'icao24',
  'mmsi',
];

/** Fields that the card uses separately or does not show. */
const HIDDEN_FACTS = new Set([
  // A bike station's service flags show as its warning when one is off.
  'installed',
  'renting',
  'returning',
  // Used for a wildlife sighting's viewing guidance.
  'cetacean',
  // Locator pin placement guides the camera.
  'pinHeightM',
  // The camera uses the aircraft's render height.
  'renderAltitudeM',
  // What a vessel's category is read from; the card shows its type.
  'typeBroad',
  'virtual',
  // Shown as the card's route line instead.
  'routeOrigin',
  'routeDestination',
  'routeFrom',
  'routeTo',
  'routeScheduled',
  // Shown as the card's warning instead.
  'emergency',
  'emergencyKind',
  'emergencySource',
  'emergencyBroadcast',
  'tsunami',
  'warning',
  'alert',
  'advisory',
  'id',
  'lat',
  'lon',
  'latitude',
  'longitude',
  'name',
  'title',
  'label',
  'properties',
  'tags',
  'emergency',
  'emergencySource',
  'emergencyKind',
  'military',
  // Shown as the card's paragraph instead.
  'description',
  // Repeats of what another fact already says, and feed bookkeeping.
  'parts',
  // Controls whether a sighting's or an aircraft's position can be shared.
  'positionUnconfirmed',
  // Picks the card's turning model (`modelSubject`).
  'ownModel',
  'roads',
  'link',
  'vesselId',
  'typeCode',
  'group',
  'provider',
  'zone',
  'scale',
  'routeId',
  'building',
  'key',
  // Read with the depth it qualifies.
  'depthQuality',
  // A mapped site's names by language: its title is the UI language's.
  'localNames',
]);

/** Facts that lead the list when a record has them, in this order. */
const FACT_ORDER = [
  // A simulated contact's card says so before anything else.
  'trackSource',
  // A site's name as mapped, when the title is another language's.
  'originalName',
  'callsign',
  'registration',
  'operator',
  'typeName',
  'aircraftClass',
  'routeOrigin',
  'routeDestination',
  'altitudeM',
  'speedMps',
  'speedKts',
  'heading',
  'courseDeg',
  'squawk',
  'emergencyBroadcast',
  'shipType',
  'destination',
  'magnitude',
  'depthKm',
  'place',
  'frp',
  'confidence',
  'acres',
  'containedPct',
  'windKt',
  'pressureHpa',
  'classification',
  'value',
  'band',
  'risk',
  'bikesAvailable',
  'docksAvailable',
  'lowerAltitude',
  'upperAltitude',
  'satellite',
  'sensor',
  'noradId',
  'satelliteClass',
  'mmsi',
  'icao24',
  'capacity',
  'output',
  'river',
  'class',
  'kind',
  'originCountry',
];

/** Plain labels for record fields. Unlisted fields are spelled out. */
const FACT_LABELS = Object.freeze({
  trackSource: msg('Track'),
  originalName: msg('Original name'),
  flightsCount: msg('Flights'),
  militaryAircraftCount: msg('Military aircraft'),
  vesselsCount: msg('AIS vessels'),
  installationsCount: msg('Mapped installations'),
  installationsCoverage: msg('Installations searched'),
  callsign: msg('Callsign'),
  registration: msg('Registration'),
  operator: msg('Operator'),
  typeName: msg('Aircraft type'),
  aircraftClass: msg('Aircraft class'),
  routeOrigin: msg('From'),
  routeDestination: msg('To'),
  altitudeM: msg('Altitude'),
  speedMps: msg('Speed'),
  speedKts: msg('Speed'),
  heading: msg('Heading'),
  directionDeg: msg('Direction'),
  cameraType: msg('Camera type'),
  installationType: msg('Type'),
  manufacturer: msg('Manufacturer'),
  ref: msg('Ref'),
  courseDeg: msg('Course'),
  verticalRateMps: msg('Vertical rate'),
  squawk: msg('Squawk'),
  emergencyBroadcast: msg('Emergency'),
  onGround: msg('On the ground'),
  originCountry: msg('Country'),
  lastContactAtMs: msg('Last contact'),
  shipType: msg('Ship type'),
  destination: msg('Destination'),
  navStatus: msg('Status'),
  magnitude: msg('Magnitude'),
  depthKm: msg('Depth'),
  timeMs: msg('Time'),
  place: msg('Place'),
  frp: msg('Fire power'),
  confidence: msg('Confidence'),
  satellite: msg('Satellite'),
  sensor: msg('Sensor'),
  acqTime: msg('Detected'),
  acres: msg('Area'),
  containedPct: msg('Contained'),
  discoveredTime: msg('Discovered'),
  lastGrowthTime: msg('Last growth time'),
  updatedTime: msg('Updated'),
  cause: msg('Cause'),
  behavior: msg('Behavior'),
  personnel: msg('Personnel'),
  county: msg('County'),
  costToDate: msg('Cost to date'),
  complexity: msg('Incident type'),
  complexName: msg('Complex'),
  category: msg('Type'),
  windKt: msg('Wind'),
  pressureHpa: msg('Pressure'),
  classification: msg('Class'),
  basin: msg('Basin'),
  value: msg('Index'),
  band: msg('Level'),
  risk: msg('Health risk'),
  bikesAvailable: msg('Bikes'),
  docksAvailable: msg('Docks'),
  lowerAltitude: msg('Floor'),
  upperAltitude: msg('Ceiling'),
  timesOfUse: msg('Active'),
  agency: msg('Controlling agency'),
  heightsInForce: msg('Heights in force'),
  startsAt: msg('Starts'),
  endsAt: msg('Ends'),
  activeHours: msg('Active hours'),
  noticeNumber: msg('Notice number'),
  mode: msg('Mode'),
  noradId: msg('NORAD ID'),
  satelliteClass: msg('Class'),
  mmsi: msg('MMSI'),
  imo: msg('IMO'),
  icao24: msg('ICAO24'),
  capacity: msg('Capacity'),
  output: msg('Output'),
  river: msg('River'),
  class: msg('Class'),
  kind: msg('Type'),
  'addr:city': msg('City'),
  'addr:state': msg('State'),
  'addr:country': msg('Country'),
  'addr:street': msg('Street'),
  start_date: msg('Opened'),
  height: msg('Height'),
  'plant:source': msg('Source'),
  'plant:output:electricity': msg('Output'),
  'generator:source': msg('Source'),
  'capacity:it_load': msg('IT load'),
  waterway: msg('Waterway'),
  military: msg('Military'),
  landuse: msg('Land use'),
  power: msg('Power'),
  telecom: msg('Telecom'),
  flow: msg('Traffic'),
  flowPct: msg('Speed vs free flow'),
  roadType: msg('Road type'),
  simulated: msg('Simulated'),
  source: msg('Source'),
  sources: msg('Source'),
  scientificName: msg('Scientific name'),
  taxonGroup: msg('Group'),
  observedAtMs: msg('Observed'),
  phase: msg('Phase'),
  elevationM: msg('Elevation'),
  depthM: msg('Depth'),
  year: msg('Year'),
  casualties: msg('Fatalities'),
  survivors: msg('Survivors'),
  newsSeverity: msg('Severity'),
  folder: msg('Category'),
  lowAccuracyPct: msg('Low-accuracy score'),
  scoreBand: msg('Band'),
  sampledAircraft: msg('Aircraft sampled'),
  lowAccuracyAircraft: msg('Reporting low accuracy'),
  h3Cell: msg('H3 cell'),
  sampleWindowMin: msg('Sample window'),
});

/** OSM bookkeeping tags that say nothing about the place itself. */
const NOISE_TAG =
  /^(name:|alt_name|old_name|official_name|short_name|osm_|source|note|fixme|check_date|ref:|wikimedia|wikipedia|wikidata|website|url|image|layer$|area$|type$|id$|@)|:wikidata$|:wikipedia$/;

// Enough for a wildfire incident's full record (cause, crews, county, cost).
const MAX_FACTS = 14;

const text = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return '';
  const shown = String(value).trim();
  return shown === 'undefined' || shown === 'null' ? '' : shown;
};

const finite = (value) =>
  value === null || value === undefined || value === ''
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null;

/** Record fields a layer keeps for its tools that its card does not list. */
const CARD_SKIPPED_FIELDS = Object.freeze({
  // The field that tells its kinds of item apart: the card names the kind.
  'telegeography-submarine-cables': ['feature'],
  // A raw product id; the card names the map instead.
  's2-ghostmaps': ['product'],
  // What an area's record carries for an application's list of reports.
  news: [
    'categoryLabel',
    'severityLabel',
    'color',
    'age',
    'reportId',
    'positions',
  ],
});

/** Items a layer lists beside its main kind, told apart by a record field. */
const RECORD_KINDS = Object.freeze({
  'telegeography-submarine-cables': (record) =>
    record?.feature === 'landing point'
      ? { kind: msg('cable landing point'), icon: 'location_on' }
      : null,
});

/**
 * What a layer's items are, and the glyph that stands for them. A record,
 * when given, can name a kind of its own (a cable's landing points).
 * @param {string} layerId
 * @param {object} [record]
 */
export function entityKind(layerId, record) {
  const own = record ? RECORD_KINDS[layerId]?.(record) : null;
  return own || KINDS[layerId] || { kind: msg('feature'), icon: 'location_on' };
}

/** Numbers that are an item's own identity, shown as its name when it has no other. */
const IDENTITY_NUMBER_FIELDS = ['mmsi', 'icao24', 'noradId'];

/** An unnamed item or bare numeric ID uses its translated kind. A numeric fleet label is a name. */
function kindTitle(layerId, record, own) {
  // A site with names by language is titled in the UI language; it keeps its
  // English placeholder only when that is the name it is shown under.
  const unnamed = record?.localNames
    ? text(installationShownName(record, getLocale()))
    : own;
  if (
    layerId === 'military-installations' &&
    UNNAMED_PLACE_NAMES.includes(unnamed)
  )
    return { title: unnamed, titleWords: words(unnamed) };
  const kind = KINDS[layerId]?.kind;
  if (
    !kind ||
    (own &&
      (!/^\d+$/.test(own) ||
        TITLE_FIELDS.some((field) => text(record?.[field])) ||
        IDENTITY_NUMBER_FIELDS.some((field) => text(record?.[field]) === own)))
  )
    return null;
  return {
    title: kind.charAt(0).toUpperCase() + kind.slice(1),
    titleWords: { ...words(kind), upperFirst: true },
  };
}

/**
 * The title an item goes by in its card, with `titleWords`
 * for the UI to translate when that is the kind's own name: an item with
 * only a database number goes by what it is (a "Street-level photo").
 * `fallback` names it when it has no title at all and its kind has no name.
 * @param {string} layerId
 * @param {object} record
 * @param {string} [fallback]
 * @returns {{title: string, titleWords: ?{text: string}}}
 */
function itemTitle(layerId, record, fallback = '') {
  const kind = entityKind(layerId, record);
  const own = recordTitle(record);
  if (kind.name && (!own || own === text(record?.id)))
    return { title: kind.name, titleWords: words(kind.name) };
  return (
    kindTitle(layerId, record, own) || {
      title: own || fallback,
      titleWords: null,
    }
  );
}

export function listTitle(layerId, record, fallback) {
  if (layerId === 'street-level') return itemTitle(layerId, record, fallback);
  const title = recordTitle(record);
  return (
    kindTitle(layerId, record, title) || {
      title: title || fallback,
      titleWords: null,
    }
  );
}

// Generated titles stay searchable alongside IDs, in English and translated.
function generatedSearchTitles(layerId, record) {
  const { title, titleWords } = listTitle(layerId, record);
  return titleWords ? [title, t(titleWords.text)] : [];
}

/** Latitude and longitude of a record, whichever names it uses. */
export function recordPosition(record) {
  const lat = finite(record?.lat ?? record?.latitude);
  const lon = finite(record?.lon ?? record?.longitude);
  return lat === null || lon === null ? null : { lat, lon };
}

/**
 * The name a person would use for a record. A record that carries its names
 * by language (a mapped site's `localNames`) goes by the UI language's.
 */
export function recordTitle(record) {
  for (const field of TITLE_FIELDS) {
    const value = text(
      field === 'name' && record?.localNames
        ? installationDisplayName(record)
        : record?.[field],
    );
    if (value) return value;
  }
  // An unnamed site goes by its operator before a bare database number.
  const id = text(record?.id);
  const operator = text(record?.operator);
  if (operator && (!id || /^\d+$/.test(id))) return operator;
  return id;
}

/**
 * A mapped site's other names, for search: the title it is shown under, its
 * name as mapped and its names by language. None for other records.
 * @param {object} record
 * @returns {string[]}
 */
export function siteNames(record) {
  if (!record?.localNames) return [];
  return [
    recordTitle(record),
    record.originalName,
    ...Object.values(record.localNames),
  ]
    .map(text)
    .filter(Boolean);
}

const isGeoJsonKey = (value) =>
  typeof value === 'string' && value.startsWith('geojson:');

const vesselIdOf = (layerId, value) =>
  layerId === 'ais-live-vessels' ? text(value?.vesselId) : '';

/** A key that stays the same for one item across feed refreshes. */
export function recordKey(layerId, record) {
  const vesselId = vesselIdOf(layerId, record);
  if (vesselId) return `${layerId}:${vesselId}`;
  if ((layerId === 'transit' && record?.key) || isGeoJsonKey(record?.key))
    return `${layerId}:${record.key}`;
  if (layerId === 'local-firms') {
    if (record?.key) return `${layerId}:${record.key}`;
    if (Number.isFinite(record?.lat) && Number.isFinite(record?.lon)) {
      return `${layerId}:${fireDetectionKey({ ...record, acqMs: record.acqTime })}`;
    }
  }
  for (const field of KEY_FIELDS) {
    const value = text(record?.[field]);
    if (value) return `${layerId}:${value}`;
  }
  const at = recordPosition(record);
  return at ? `${layerId}:${at.lat.toFixed(4)},${at.lon.toFixed(4)}` : '';
}

const CONTACT_KEY_PREFIX = 'military-awareness:';

// Contacts uses the underlying subject's full Context key as its record ID.
function nearbySubjectKey(key) {
  return key.startsWith(CONTACT_KEY_PREFIX)
    ? key.slice(CONTACT_KEY_PREFIX.length)
    : key;
}

/** Whether `excludeKey` can name a record of this layer at all. */
function mayExcludeFrom(layerId, excludeKey) {
  return (
    Boolean(excludeKey) &&
    (CONTACT_KEY_PREFIX === `${layerId}:` ||
      nearbySubjectKey(excludeKey).startsWith(`${layerId}:`))
  );
}

function isExcludedNearRecord(layerId, record, excludeKey) {
  return (
    Boolean(excludeKey) &&
    nearbySubjectKey(recordKey(layerId, record)) ===
      nearbySubjectKey(excludeKey)
  );
}

/** Spell out a field name: `originCountry` → `Origin country`. */
function spellOut(field) {
  const words = String(field)
    .replace(/[_:]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}

const isEpochMs = (value) =>
  Number.isFinite(value) && value > 1e11 && value < 1e13;

/**
 * A fact's value as shown, or '' to leave it out. Units follow the field
 * name's suffix, the convention the layers' records already use.
 * @param {string} field
 * @param {*} value
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @returns {{value: string, words?: object, age?: number}|null} `value` is
 *   the English; `words` (see words()) is what the UI shows through t().
 */
/** Codes the feeds use, in words. */
const CODE_WORDS = Object.freeze({
  cause: {
    Human: 'Human',
    Natural: 'Natural',
    Undetermined: 'Undetermined',
    Unknown: 'Unknown',
  },
  behavior: {
    Minimal: 'Minimal',
    Moderate: 'Moderate',
    Active: 'Active',
    Extreme: 'Extreme',
  },
  motion: {
    moving: msg('Moving'),
    stopped: msg('Stopped'),
    waiting: msg('Waiting for update'),
    'no-fix': msg('No recent fix'),
  },
  // GTFS-RT vehicle states, as the operator last reported them.
  status: {
    IN_TRANSIT_TO: msg('Heading to next stop'),
    INCOMING_AT: msg('Arriving at a stop'),
    STOPPED_AT: msg('Stopped at a stop'),
  },
  occupancy: {
    EMPTY: msg('Empty'),
    MANY_SEATS_AVAILABLE: msg('Many seats free'),
    FEW_SEATS_AVAILABLE: msg('Few seats free'),
    STANDING_ROOM_ONLY: msg('Standing room only'),
    CRUSHED_STANDING_ROOM_ONLY: msg('Crowded'),
    FULL: msg('Full'),
    NOT_ACCEPTING_PASSENGERS: msg('Not taking passengers'),
  },
  classification: {
    TD: msg('Tropical depression'),
    TS: msg('Tropical storm'),
    HU: msg('Hurricane'),
    MH: msg('Major hurricane'),
    TY: msg('Typhoon'),
    STY: msg('Super typhoon'),
    TC: msg('Tropical cyclone'),
    SD: msg('Subtropical depression'),
    SS: msg('Subtropical storm'),
    PTC: msg('Post-tropical cyclone'),
  },
  category: { WF: msg('Wildfire'), RX: msg('Prescribed burn') },
  // Traffic flow buckets (data/trafficFlowStyle.js flowBucket).
  flow: {
    free: msg('Flowing freely'),
    slow: msg('Slow traffic'),
    jam: msg('Traffic jam'),
    closed: msg('Road closed'),
  },
  // Where a traffic segment's flow comes from (traffic/records.js).
  source: {
    'tomtom-cached': msg('TomTom flow from saved tiles'),
    'tomtom-live': msg('TomTom live flow'),
    'simulated-flow-error': msg('TomTom flow unavailable'),
    'simulated-unmatched': msg('Simulated (no live flow on this road)'),
    'simulated-unavailable': msg('SIMULATED — traffic service unreachable'),
    'simulated-keyless': msg('Simulated (no TomTom key)'),
  },
  basin: {
    AL: msg('Atlantic'),
    EP: msg('Eastern Pacific'),
    CP: msg('Central Pacific'),
    WP: msg('Western Pacific'),
    IO: msg('Indian Ocean'),
    SH: msg('Southern Hemisphere'),
  },
  // Transit modes, as plainWord would spell the feed's codes.
  mode: {
    bus: msg('Bus'),
    trolleybus: msg('Trolleybus'),
    tram: msg('Tram'),
    cable_tram: msg('Cable tram'),
    subway: msg('Subway'),
    monorail: msg('Monorail'),
    rail: msg('Rail'),
    funicular: msg('Funicular'),
    aerial_lift: msg('Aerial lift'),
    ferry: msg('Ferry'),
    unknown: msg('Unknown'),
  },
  aircraftClass: AIRCRAFT_CLASS_LABELS,
  // A news report's severity, 0-3, as its map card words it.
  newsSeverity: { ...NEWS_SEVERITY_WORDS },
  // A GNSS area's low-accuracy band, as its legend names it.
  scoreBand: GNSS_BAND_WORDS,
});
/**
 * A feed code in English words (`classification` `HU` → `Hurricane`), for the
 * UI to show through t(); '' when the code has none.
 */
export function codeWord(field, code) {
  return CODE_WORDS[field]?.[text(code)] || '';
}
/** The catalog context a station category translates in, by its scale (as the Weather card does). */
const BAND_CONTEXTS = Object.freeze({
  'US AQI': 'US AQI category',
  'PM2.5': 'EEA hourly quality',
  PM10: 'EEA hourly quality',
  O3: 'EEA hourly quality',
  NO2: 'EEA hourly quality',
  SO2: 'EEA hourly quality',
  CO: 'EEA hourly quality',
});
/** Code words whose English means something else elsewhere in the catalog. */
const CODE_CONTEXTS = Object.freeze({
  cause: 'fire cause',
  behavior: 'fire behavior',
  'motion:stopped': 'vehicle motion',
  // The card word of an unlisted type, never another screen's plural label.
  'aircraftClass:unknown': 'aircraft class',
});

/**
 * Words for the UI to show through t(): `{text, values?, context?, fixed?}`
 * is English with `{placeholders}` (numbers in `values` are formatted for the
 * language, with `fixed` decimals when given); `{date}` is a moment shown as
 * a date. Each fact, insight and warning that has them keeps its English in
 * `value` too, for search, matching and tests.
 */
function words(text, values, { context, fixed } = {}) {
  const out = { text };
  if (values) out.values = values;
  if (context) out.context = context;
  if (fixed !== undefined) out.fixed = fixed;
  return out;
}
const said = (value, text, values, options) => ({
  value,
  words: words(text, values, options),
});
/** A number rounded to at most `digits` decimals, as `round` shows it. */
const roundTo = (n, digits = 0) => Number(n.toFixed(digits));

/** A feed's bare lowercase word as people write it: `data_center` → `Data center`. */
function plainWord(shown) {
  if (!/^[a-z][a-z_]*$/.test(shown)) return shown;
  const words = shown.replace(/_/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

/** An AIS ship type number as the kind of vessel it stands for. */
function shipTypeName(code) {
  const n = Number(code);
  if (!Number.isInteger(n) || n < 1 || n > 99) return '';
  if (n === 30) return msg('Fishing');
  if (n === 31 || n === 32 || n === 52) return msg('Tug');
  if (n === 35) return msg('Military');
  if (n === 36) return msg('Sailing');
  if (n === 37) return msg('Pleasure craft');
  if (n === 50) return msg('Pilot vessel');
  if (n === 51) return msg('Search and rescue');
  if (n === 55) return msg('Law enforcement');
  if (n >= 40 && n <= 49) return msg('High-speed craft');
  if (n >= 60 && n <= 69) return msg('Passenger');
  if (n >= 70 && n <= 79) return msg('Cargo');
  if (n >= 80 && n <= 89) return msg('Tanker');
  return msg('Other');
}

export function formatFact(
  field,
  value,
  { nowMs = Date.now(), kind = '', quality = '' } = {},
) {
  if (field === 'shipType' && shipTypeName(value)) {
    const name = shipTypeName(value);
    return said(name, name);
  }
  // A simulated contact: "Track: Simulated".
  if (field === 'trackSource' && value === 'simulated')
    return said('Simulated', msg('Simulated'));
  if (value === true) return said('Yes', msg('Yes'));
  if (value === false || value === null || value === undefined) return null;
  const number = typeof value === 'number' ? value : null;
  if (number !== null && !Number.isFinite(number)) return null;
  // A wildfire's estimated cost, in US dollars, short ("$15K").
  if (field === 'costToDate' && number !== null)
    return {
      value: formatNumber(number, {
        style: 'currency',
        currency: 'USD',
        notation: 'compact',
        maximumFractionDigits: 1,
      }),
    };
  const round = (n, digits = 0) =>
    n.toLocaleString('en-US', { maximumFractionDigits: digits });
  // A figure with its unit: English for the value, words for the UI.
  const figure = (n, digits, text, english) =>
    said(english.replace('{n}', round(n, digits)), text, {
      n: roundTo(n, digits),
    });
  if (number !== null) {
    // A level the feed gives as a number, in words.
    const level = CODE_WORDS[field]?.[number];
    if (level) return said(level, level);
    if (
      /AtMs$|^timeMs$|^acqTime$|^observedMs$|^updatedTime$/.test(field) &&
      isEpochMs(number)
    )
      return { value: '', age: Math.max(0, nowMs - number) };
    // Any other moment reads as a date.
    if (/(Time|Ms|At)$/.test(field) && isEpochMs(number))
      return {
        value: new Date(number).toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        }),
        words: { date: number },
      };
    // Aviation altitudes read in feet; orbits in kilometres.
    if (field === 'altitudeM')
      return number >= 100_000
        ? figure(number / 1000, 0, msg('{n} km'), '{n} km')
        : figure(number * 3.28084, 0, msg('{n} ft'), '{n} ft');
    // Orbital speeds read in km/s, road and rail in km/h, the rest in knots.
    if (field === 'speedMps' && number >= 2000)
      return figure(number / 1000, 2, msg('{n} km/s'), '{n} km/s');
    if (field === 'speedMps' && (kind === 'vehicle' || kind === 'train'))
      return figure(number * 3.6, 0, msg('{n} km/h'), '{n} km/h');
    if (field === 'speedMps')
      return figure(number * 1.94384, 0, msg('{n} kt'), '{n} kt');
    if (field === 'speedKts') return figure(number, 1, msg('{n} kt'), '{n} kt');
    if (field === 'verticalRateMps')
      return figure(number * 196.85, 0, msg('{n} ft/min'), '{n} ft/min');
    if (/^(heading|courseDeg)$/.test(field))
      return figure(number, 0, msg('{n}°'), '{n}°');
    // A mapped camera's facing, with its compass point: "182° S".
    if (field === 'directionDeg') {
      const deg = Math.round(number) % 360;
      const dir = compassName(number);
      return said(`${deg}° ${dir}`, msg('{n}° {dir}'), {
        n: deg,
        dir: words(dir),
      });
    }
    // A year reads as written, with no thousands separator.
    if (field === 'year' && Number.isInteger(number))
      return { value: String(number) };
    if (field === 'depthKm') return figure(number, 1, msg('{n} km'), '{n} km');
    if (field === 'magnitude') return figure(number, 1, msg('M {n}'), 'M {n}');
    if (field === 'frp') return figure(number, 1, msg('{n} MW'), '{n} MW');
    // A GNSS area's score to the tenth its layer keeps (a hundredth beside a band edge); its window in minutes.
    if (field === 'lowAccuracyPct')
      return figure(
        number,
        roundTo(number, 1) === number ? 1 : 2,
        msg('{n}%'),
        '{n}%',
      );
    if (field === 'sampleWindowMin')
      return figure(number, 0, msg('{n} min'), '{n} min');
    if (field === 'confidence' && number <= 1)
      return figure(number * 100, 0, msg('{n}%'), '{n}%');
    if (/Pct$/.test(field)) return figure(number, 0, msg('{n}%'), '{n}%');
    if (/Kt$/.test(field)) return figure(number, 0, msg('{n} kt'), '{n} kt');
    if (/Hpa$/.test(field)) return figure(number, 0, msg('{n} hPa'), '{n} hPa');
    if (field === 'acres') return figure(number, 0, msg('{n} ac'), '{n} ac');
    if (/Km$/.test(field)) return figure(number, 1, msg('{n} km'), '{n} km');
    if (field === 'depthM') {
      const digits = number < 10 ? 1 : 0;
      // What the depth measures, as the wreck's map card says it.
      const measured = text(quality);
      return measured
        ? said(
            `${round(number, digits)} m (${measured})`,
            msg('{n} m ({quality})'),
            { n: roundTo(number, digits), quality: measured },
          )
        : figure(number, digits, msg('{n} m'), '{n} m');
    }
    if (/M$/.test(field)) return figure(number, 0, msg('{n} m'), '{n} m');
    // A bare number: only its digits follow the language.
    return figure(number, 2, '{n}', '{n}');
  }
  const raw = text(value);
  if (!raw) return null;
  const incident =
    field === 'complexity' && /^Type ([1-5]) Incident$/.exec(raw);
  if (incident)
    return said(raw, msg('Type {level} Incident'), { level: incident[1] });
  const coded = CODE_WORDS[field]?.[raw];
  if (coded)
    return said(coded, coded, null, {
      context: CODE_CONTEXTS[field] ?? CODE_CONTEXTS[`${field}:${raw}`],
    });
  // Identifiers and names stay exactly as the feed gives them.
  const verbatim =
    KEY_FIELDS.includes(field) ||
    TITLE_FIELDS.includes(field) ||
    field === 'originalName';
  const shown = verbatim ? raw : plainWord(raw);
  if (shown.length <= 80) return { value: shown };
  // A name as mapped keeps its whole text for the title check and tooltip.
  return {
    value: `${shown.slice(0, 77)}…`,
    ...(field === 'originalName' && { full: shown }),
  };
}

/** Record fields vesselCardFacts shows. The generic fact list leaves these out. */
const VESSEL_FACT_FIELDS = [
  'shipType',
  'speedKts',
  'courseDeg',
  'destination',
  'mmsi',
  'imo',
  'length',
  'beam',
  'positionEpochSec',
];

/** Type, Speed and Course always show. Destination, MMSI, IMO, Size (or Beam)
 * and Position time show when known. Type and size carry words for translation.
 */
function vesselCardFacts(record) {
  const facts = vesselFacts(record);
  const unknown = { value: '—' };
  const entries = [
    ['vesselType', msg('Type'), vesselTypeFact(facts) ?? unknown],
    [
      'speedKts',
      msg('Speed'),
      facts.speedKn === null ? unknown : formatFact('speedKts', facts.speedKn),
    ],
    [
      'courseDeg',
      msg('Course'),
      facts.courseDeg === null
        ? unknown
        : formatFact('courseDeg', facts.courseDeg),
    ],
    ['destination', msg('Destination'), { value: facts.destination }],
    ['mmsi', msg('MMSI'), { value: facts.mmsi }],
    ['imo', msg('IMO'), { value: facts.imo }],
    facts.lengthM === null && facts.beamM !== null
      ? ['beam', msg('Beam'), formatFact('beamM', facts.beamM)]
      : ['size', msg('Size'), vesselSizeFact(facts) ?? { value: '' }],
    [
      'positionTime',
      msg('Position time'),
      { value: facts.positionTime && `${facts.positionTime}Z` },
    ],
  ];
  return entries
    .filter(([, , shown]) => shown.value)
    .map(([field, label, shown]) => ({ field, label, ...shown }));
}

/**
 * When a vessel's position was fixed, epoch ms (its record gives seconds, as
 * `vesselFacts` reads them), or null when it does not say.
 */
function vesselFixAtMs(record) {
  const seconds = finite(record?.lastPositionEpoch ?? record?.positionEpochSec);
  const atMs = seconds === null ? null : seconds * 1000;
  return isEpochMs(atMs) ? atMs : null;
}

/**
 * The facts a card lists for a record: known fields first, in a fixed order,
 * then whatever else the record carries, up to a handful.
 */
export function recordFacts(
  record,
  { nowMs = Date.now(), skip = [], kind = '' } = {},
) {
  const facts = [];
  let observedAgeMs = null;
  let observedAtMs = null;
  const seen = new Set(skip);
  const fields = [
    ...FACT_ORDER.filter((field) => field in (record || {})),
    ...Object.keys(record || {}).filter((field) => !FACT_ORDER.includes(field)),
  ];
  for (const field of fields) {
    if (
      field.startsWith('__gev') ||
      HIDDEN_FACTS.has(field) ||
      seen.has(field) ||
      linksAs(field, record[field])
    )
      continue;
    seen.add(field);
    // A US AQI reads as the Weather card shows it: above 500 it is "500+"
    // (the record keeps the computed number).
    const scale = text(record.scale);
    const formatted =
      field === 'value' && scale === 'US AQI' && Number(record.value) > 500
        ? { value: '500+' }
        : field === 'band' && BAND_CONTEXTS[scale] && text(record.band)
          ? said(text(record.band), text(record.band), null, {
              context: BAND_CONTEXTS[scale],
            })
          : formatFact(field, record[field], {
              nowMs,
              kind,
              quality: field === 'depthM' ? record.depthQuality : '',
            });
    if (!formatted) continue;
    if (formatted.age !== undefined) {
      observedAgeMs ??= formatted.age;
      observedAtMs ??= record[field];
      continue;
    }
    if (facts.length < MAX_FACTS)
      facts.push({
        field,
        // An index goes by the scale it is on (US AQI).
        label:
          (field === 'value' && text(record.scale)) ||
          FACT_LABELS[field] ||
          spellOut(field),
        value: formatted.value,
        ...(formatted.full ? { full: formatted.full } : {}),
        ...(formatted.words ? { words: formatted.words } : {}),
      });
  }
  return { facts, observedAgeMs, observedAtMs };
}

/**
 * The label and value lines a record's own map card lists (`details`), as
 * facts after the record's fields; an unlabelled line goes by "Details".
 */
function detailFacts(record) {
  if (!Array.isArray(record?.details)) return [];
  return record.details
    .filter((line) => text(line?.value))
    .map((line, index) => ({
      field: `details:${index}`,
      label: text(line.label) || msg('Details'),
      value: text(line.value),
    }));
}

/** Facts from a context-store record's properties (GeoJSON / OSM tags). */
function propertyFacts(properties) {
  const flat = {
    ...(properties || {}),
    ...(properties?.tags && typeof properties.tags === 'object'
      ? properties.tags
      : {}),
  };
  const keep = {};
  for (const [field, value] of Object.entries(flat)) {
    if (NOISE_TAG.test(field)) continue;
    if (text(value)) keep[field] = value;
  }
  return recordFacts(keep);
}

/** Longest description a card shows, in characters. */
const MAX_DESCRIPTION = 1000;

/**
 * A record's description (or, for a context-store record, its feature's), as
 * the card's paragraph, or null.
 */
function recordDescription(record, properties) {
  const said = (
    text(record?.description) || text(properties?.description)
  ).replace(/\s+/g, ' ');
  if (!said) return null;
  const letters = Array.from(said);
  return letters.length > MAX_DESCRIPTION
    ? `${letters
        .slice(0, MAX_DESCRIPTION - 1)
        .join('')
        .trimEnd()}…`
    : said;
}

/** A Wikipedia reference's language and title ("en:MAREA", or a title). */
function wikipediaParts(value) {
  const wikipedia = text(value);
  const [lang, ...title] = wikipedia.includes(':')
    ? wikipedia.split(':')
    : ['en', wikipedia];
  // The language part becomes the link's host, so only a language code is
  // let through.
  return wikipedia && /^[a-z]{2,3}(-[a-z0-9]+)*$/.test(lang)
    ? { lang, title: title.join(':') }
    : null;
}

/**
 * Whether a field is one of the card's links (recordLinks) rather than a fact:
 * a Wikipedia article, a Wikidata item or a web address.
 */
function linksAs(field, value) {
  if (field === 'wikipedia') return Boolean(wikipediaParts(value));
  if (field === 'wikidata') return /^Q\d+$/.test(text(value));
  if (field === 'website') return /^https?:\/\//.test(text(value));
  return false;
}

/** Reference links a record carries. */
function recordLinks(record, properties) {
  const flat = {
    ...(properties || {}),
    ...(properties?.tags && typeof properties.tags === 'object'
      ? properties.tags
      : {}),
    ...(record || {}),
  };
  const links = [];
  const wikipedia = wikipediaParts(flat.wikipedia);
  if (wikipedia)
    links.push({
      kind: 'wikipedia',
      label: msg('Wikipedia'),
      href: `https://${wikipedia.lang}.wikipedia.org/wiki/${encodeURIComponent(wikipedia.title.replace(/ /g, '_'))}`,
    });
  const wikidata = text(flat.wikidata);
  if (linksAs('wikidata', wikidata))
    links.push({
      kind: 'wikidata',
      label: msg('Wikidata'),
      href: `https://www.wikidata.org/wiki/${wikidata}`,
    });
  const website = text(flat.website);
  if (linksAs('website', website))
    links.push({ kind: 'website', label: msg('Website'), href: website });
  const geolocationLabel = text(record?.geolocation?.label);
  const geolocationHref = text(record?.geolocation?.href);
  if (geolocationLabel && /^https?:\/\//.test(geolocationHref))
    links.push({
      kind: 'geolocation',
      label: geolocationLabel,
      href: geolocationHref,
    });
  const source = text(record?.sourceLink);
  if (/^https?:\/\/\S+$/i.test(source))
    links.push({
      kind: 'source',
      label: text(record.sourceLinkLabel) || msg('Source'),
      href: source,
    });
  return links;
}

/** Enabled layers, as the data manager lists them. */
function enabledLayers(dataManager) {
  try {
    return (dataManager?.getAll?.() || []).filter((layer) => layer.enabled);
  } catch {
    return [];
  }
}

/**
 * Loaded items, empty while the layer is off or keeps no list.
 * By default each item must have a usable main position.
 * `includeSimulated` keeps the simulated items a layer leaves out of its
 * analyst records by default (the flights layer's `isSimulated`); only for
 * a layer in `SIMULATED_LAYERS`.
 */
export function layerRecords(
  dataManager,
  layerId,
  maxCount = ALL_RECORDS,
  {
    requirePosition = true,
    throwOnReadError = false,
    includeSimulated = false,
  } = {},
) {
  if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return [];
  let records = [];
  try {
    records =
      dataManager?.layers
        ?.get?.(layerId)
        ?.module?.getAnalystRecords?.(
          maxCount,
          includeSimulated ? INCLUDE_SIMULATED : undefined,
        ) || [];
  } catch (error) {
    if (throwOnReadError) throw error;
  }
  return requirePosition
    ? records.filter((record) => recordPosition(record))
    : records;
}

/** Read and summarize a point snapshot, retrying from ordinary records if allowed. */
function readLayerPoints(dataManager, layerId, module, options, summarize) {
  try {
    try {
      const source = module?.getNearbyContextPoints?.();
      const points = source?.points;
      // A lazy snapshot can fail during iteration or retained-row conversion.
      if (points != null) return summarize({ source, points });
      if (options.viewRecords && typeof module?.getViewRecords === 'function') {
        return summarize({
          points: module.getViewRecords(ALL_RECORDS, options.viewArea) || [],
        });
      }
      // A layer that computes its records off the main thread hands its
      // latest answer as a lazy snapshot (light points with a position, and
      // the source that builds a point's record), or says it has none yet;
      // null reads them here.
      const later = options.deferred
        ? module?.getNearbyRecords?.(ALL_RECORDS)
        : null;
      if (later?.pending)
        return { layerId, loading: true, count: null, items: [] };
      if (later?.points)
        return summarize({ source: later.source, points: later.points });
    } catch (error) {
      if (!options.onSnapshotFallback) throw error;
      options.onSnapshotFallback();
    }
    return summarize({
      points: layerRecords(dataManager, layerId, ALL_RECORDS, options),
    });
  } catch (error) {
    if (options.throwOnReadError) throw error;
    return null;
  }
}

/** A loaded snapshot for the Inspector's versioned point index. */
export function readInspectorSnapshot(dataManager, layerId) {
  const module = dataManager?.layers?.get?.(layerId)?.module;
  let source;
  try {
    source =
      module?.getInspectorContextPoints?.() ??
      module?.getNearbyContextPoints?.();
  } catch {
    // A host's optional point reader can fall back to ordinary records.
  }
  return source?.points == null
    ? {
        points: layerRecords(dataManager, layerId, ALL_RECORDS, {
          requirePosition: false,
          throwOnReadError: true,
        }),
      }
    : { points: source.points, source };
}

/**
 * The items a layer offers for an area around a point, not yet filtered by
 * distance or sorted: those it hands out for the area when it keeps more
 * than its analyst records (`getRecordsNear`, Street Level's photos and
 * drawn lines), else its loaded items.
 */
function layerRecordsAround(dataManager, layerId, here, radiusKm) {
  if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return [];
  const module = dataManager?.layers?.get?.(layerId)?.module;
  return (
    moduleRecordsNear(module, here, radiusKm) ??
    layerRecords(dataManager, layerId)
  );
}

/**
 * The items a layer hands out for an area through `getRecordsNear`, those
 * with a position; null when it has no such reader.
 */
function moduleRecordsNear(module, here, radiusKm) {
  if (typeof module?.getRecordsNear !== 'function') return null;
  try {
    const records = module.getRecordsNear(here, radiusKm) || [];
    return records.filter((record) => recordPosition(record));
  } catch {
    return [];
  }
}

function layerName(dataManager, layerId) {
  const layer = dataManager?.layers?.get?.(layerId);
  return text(layer?.name) || text(layer?.module?.name) || layerId;
}

function layerNameMatches(layer, name, needle, shownLayerName) {
  return (
    Boolean(needle) &&
    (text(layer.name).toLowerCase().includes(needle) ||
      text(shownLayerName?.(name, layer.id)).toLowerCase().includes(needle))
  );
}

const sameText = (a, b) =>
  Boolean(a) && Boolean(b) && a.toLowerCase() === b.toLowerCase();

/**
 * The layer record behind an identity from a click, a search or the store:
 * matched by key, then by name, then as the nearest item to its position.
 * @param {object} dataManager
 * @param {{layerId: string, id?: string, label?: string, lat?: number|null, lon?: number|null, usesGeoJsonKey?: boolean}} identity
 * @returns {object|null}
 */
export function findRecord(
  dataManager,
  identity,
  { throwOnReadError = false } = {},
) {
  const { layerId } = identity || {};
  if (!layerId) return null;
  const id = text(identity.id);
  // Calibration moves the mount while the same camera card is open.
  if (layerId === 'cctv' && id) {
    if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return null;
    const camera = dataManager?.layers
      ?.get?.(layerId)
      ?.module?.findByQuery?.(id);
    return camera ? { id, ...camera } : null;
  }
  const prefix = `${layerId}:`;
  const bare = id.startsWith(prefix) ? id.slice(prefix.length) : id;
  const rawId = typeof identity.id === 'string' ? identity.id : id;
  const rawBare = rawId.startsWith(prefix) ? rawId.slice(prefix.length) : rawId;
  const vesselId = vesselIdOf(layerId, identity);
  const wildlife = layerId === 'wildlife-sightings';
  const module = dataManager?.layers?.get?.(layerId)?.module;
  if (module?.getContextRecord) {
    if (dataManager.isEnabled && !dataManager.isEnabled(layerId)) return null;
    const exact = module.getContextRecord(vesselId || bare, {
      exact: wildlife || Boolean(vesselId),
      fromDrawnPart: id !== bare,
      drawnPartId: rawId === rawBare ? undefined : rawBare,
    });
    // null denotes a known identity that has left its feed.
    if (exact !== undefined) return exact;
  }
  // A simulated contact has a card of its own, though no count or answer
  // includes it.
  const records = layerRecords(dataManager, layerId, ALL_RECORDS, {
    throwOnReadError,
    includeSimulated: SIMULATED_LAYERS.has(layerId),
  });
  if (!records.length) return null;
  // Each wildlife observation has its own identity and location policy.
  if (wildlife)
    return records.find((record) => text(record.id) === bare) ?? null;
  if (layerId === 'ais-live-vessels' && (vesselId || bare)) {
    const vessel = records.find(
      (record) => vesselIdOf(layerId, record) === (vesselId || bare),
    );
    if (vessel || vesselId) return vessel ?? null;
  }
  const exactKey = isGeoJsonKey(rawBare) ? rawBare : bare;
  if (layerId === 'transit' && bare.includes(':')) {
    return records.find((record) => record.key === exactKey) ?? null;
  }
  if (isGeoJsonKey(exactKey)) {
    // A direct lookup can try either kind of exact ID. An open card knows
    // which one it used and must stay with that kind.
    const { usesGeoJsonKey } = identity;
    if (usesGeoJsonKey !== false) {
      const keyed = records.find((record) => record.key === exactKey);
      if (keyed || usesGeoJsonKey === true) return keyed ?? null;
    }
    const contextKey = prefix + exactKey;
    return (
      records.find(
        (record) =>
          !isGeoJsonKey(record.key) &&
          recordKey(layerId, record) === contextKey,
      ) ?? null
    );
  }
  const at =
    finite(identity.lat) !== null && finite(identity.lon) !== null
      ? { lat: Number(identity.lat), lon: Number(identity.lon) }
      : null;
  const nearest = (pool) => {
    let best = null;
    let bestKm = Infinity;
    for (const record of pool) {
      const { km } = nearestPart(at, record);
      if (km < bestKm) {
        best = record;
        bestKm = km;
      }
    }
    return { best, bestKm };
  };
  const featureKey = `geojson:id:${rawBare}`;
  const byKey = records.filter(
    (record) =>
      record.key === featureKey ||
      KEY_FIELDS.some((field) => {
        const value = text(record[field]);
        return value && (sameText(value, id) || sameText(value, bare));
      }),
  );
  // Sites can share a key (many are keyed by a name such as an operator's):
  // of several, the one where the identity says it is.
  if (byKey.length === 1) return byKey[0];
  if (byKey.length) {
    return (
      byKey.find((record) => record.key === featureKey) ||
      (at ? nearest(byKey).best : byKey[0])
    );
  }
  const label = text(identity.label);
  const byName = records.filter((record) =>
    SEARCH_FIELDS.some((field) => sameText(text(record[field]), label)),
  );
  if (byName.length === 1 || (byName.length && !at)) return byName[0];
  if (!at) return null;
  // A moving item is matched by its key or name above; guessing the nearest
  // could name another craft.
  if (!byName.length && entityKind(layerId).moving) return null;
  const { best, bestKm } = nearest(byName.length ? byName : records);
  // A static item a click names sits where it was drawn.
  return bestKm <= 1 ? best : null;
}

/** The context-store record for an identity, when the layer keeps one. */
function storeRecord(identity, { exact = false } = {}) {
  try {
    const store = getContextStore();
    const direct = store.entities.get(String(identity.id));
    if (direct?.layerId === identity.layerId) return direct;
    if (exact) return null;
    // Of several stored sites with the same name, the one at the identity's
    // position; a name alone picks the first.
    const at = recordPosition(identity);
    let best = null;
    let bestKm = Infinity;
    for (const record of store.entities.values()) {
      if (record?.layerId !== identity.layerId) continue;
      if (sameText(text(record.properties?.mmsi), text(identity.id)))
        return record;
      if (!sameText(text(record.label), text(identity.label))) continue;
      const where = recordPosition(record);
      const km = at && where ? distanceKm(at, where) : best ? Infinity : 0;
      if (km < bestKm) {
        best = record;
        bestKm = km;
      }
    }
    if (best) return best;
  } catch {
    // No window in unit tests without a DOM.
  }
  return null;
}

/** What a transponder code means when it is one of the emergency codes. */
const EMERGENCY_SQUAWKS = Object.freeze({
  7500: msg('Hijack (squawk 7500)'),
  7600: msg('Radio failure (squawk 7600)'),
  7700: msg('Emergency (squawk 7700)'),
});

/**
 * A record's warnings as `{value, words}`: the English and, for the ones this
 * module words, what the UI shows through t(). A layer's own alert text has
 * no words; it shows as the feed gives it.
 */
function warningEntries(record) {
  if (!record) return [];
  const found = [];
  const kind = text(record.emergencyKind);
  if (record.emergency === true || (kind && kind.toLowerCase() !== 'none')) {
    // A known ADS-B emergency goes by its name; another word as given.
    const named = kind ? aircraftEmergency({ emergency: kind })?.label : '';
    found.push(
      kind
        ? said(`Emergency: ${named || kind}`, msg('Emergency: {kind}'), {
            kind: named ? words(named) : kind,
          })
        : said('Emergency declared', msg('Emergency declared')),
    );
  }
  const squawk = EMERGENCY_SQUAWKS[Number(record.squawk)];
  if (squawk && !found.length) found.push(said(squawk, squawk));
  if (record.tsunami === true || Number(record.tsunami) === 1)
    found.push(said('Tsunami warning issued', msg('Tsunami warning issued')));
  // A bike station out of service, as its map label says.
  if (record.installed === false)
    found.push(said('Not installed', msg('Not installed')));
  if (record.renting === false)
    found.push(said('Not renting', msg('Not renting')));
  if (record.returning === false)
    found.push(said('Not returning', msg('Not returning')));
  // `alert` is left out: feeds use it for a level (an earthquake's PAGER
  // colour), not a warning to read out.
  for (const field of ['warning', 'advisory']) {
    const value = text(record[field]);
    if (value && !found.some((entry) => entry.value === value))
      found.push({ value, words: null });
  }
  return found;
}

/** What a routine transponder code says, for the codes with a meaning. */
const SQUAWK_MEANINGS = Object.freeze({
  1200: msg('VFR, no flight plan'),
  7000: msg('VFR conspicuity'),
  2000: msg('IFR, no code yet'),
  7500: msg('Hijack'),
  7600: msg('Radio failure'),
  7700: msg('Emergency'),
});

/** Speed of sound (m/s) at a height, from the standard atmosphere. */
function speedOfSound(heightM) {
  const kelvin = heightM < 11_000 ? 288.15 - 0.0065 * heightM : 216.65;
  return 20.05 * Math.sqrt(kelvin);
}

/** Hundreds of feet, rounded to the nearest thousand for the card's flight level. */
export function cardFlightLevelDigits(altitudeM) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 900) return '';
  if (!heightsArePressure()) return '';
  return String(Math.round((altitudeM * 3.28084) / 1000) * 10).padStart(3, '0');
}

/**
 * What can be worked out about a flight beyond its raw fields: its phase of
 * flight, flight level, Mach number, what its squawk means and how fresh its
 * signal is. For the callouts on the aircraft card, which show these rather
 * than repeat the facts listed below them.
 * @param {?object} record
 * @param {{nowMs?: number}} [options]
 * @returns {Array<{label: string, labelValues?: object, value: string, words?: object}>}
 *   `label` is English for t(), with `labelValues` filling its placeholders;
 *   `value` is the English and `words` what the UI shows (see words()).
 */
export function aircraftInsights(record, { nowMs = Date.now() } = {}) {
  if (!record) return [];
  const out = [];
  const altitudeM = finite(record.altitudeM);
  const climbMps = finite(record.verticalRateMps);
  const speedMps = finite(
    record.speedMps ??
      (finite(record.speedKts) !== null ? record.speedKts * KNOT_MPS : null),
  );
  if (record.onGround === true)
    out.push({
      label: msg('Phase'),
      ...said('On the ground', msg('On the ground')),
    });
  else if (climbMps !== null) {
    const fpm = climbMps * 196.85;
    const rate = Math.round(Math.abs(fpm) / 100) * 100;
    out.push({
      label: msg('Phase'),
      ...(fpm > 300
        ? said(`Climbing ${rate} ft/min`, msg('Climbing {n} ft/min'), {
            n: rate,
          })
        : fpm < -300
          ? said(`Descending ${rate} ft/min`, msg('Descending {n} ft/min'), {
              n: rate,
            })
          : said('Cruising, level', msg('Cruising, level'))),
    });
  }
  const level = cardFlightLevelDigits(altitudeM);
  if (level)
    out.push({
      label: msg('Flight level'),
      value: `FL${level}`,
    });
  if (speedMps !== null && altitudeM !== null && speedMps > 60)
    out.push({
      label: msg('Mach'),
      ...said(
        `M ${(speedMps / speedOfSound(altitudeM)).toFixed(2)}`,
        msg('M {n}'),
        { n: roundTo(speedMps / speedOfSound(altitudeM), 2) },
        { fixed: 2 },
      ),
    });
  const squawk = Number(record.squawk);
  if (SQUAWK_MEANINGS[squawk])
    out.push({
      label: msg('Squawk {code}'),
      labelValues: { code: String(record.squawk) },
      ...said(SQUAWK_MEANINGS[squawk], SQUAWK_MEANINGS[squawk]),
    });
  const seen = finite(record.lastContactAtMs ?? record.timeMs);
  if (seen !== null) {
    const seconds = Math.max(0, Math.round((nowMs - seen) / 1000));
    out.push({
      label: msg('Signal'),
      ...(seconds < 90
        ? said(`${seconds} s ago`, msg('{n} s ago'), { n: seconds })
        : said(`${Math.round(seconds / 60)} min ago`, msg('{n} min ago'), {
            n: Math.round(seconds / 60),
          })),
    });
  }
  return out;
}

/** The photo lookup states a card shows without a photo. */
const NO_PHOTO_STATUSES = new Set(['pending', 'missing']);

/**
 * The item's photo, once its layer has looked one up (an aircraft's
 * Planespotters photo, a vessel's Wikimedia Commons photo), and where that
 * lookup stands: 'pending', 'found' or 'missing'. The status is null when
 * the item's layer looks up no photo for it (or has not asked yet).
 * @returns {{photo: {src: string, link: string, photographer: string,
 *   licence: string}|null, photoStatus: ?string}}
 */
function cardPhoto(dataManager, layerId, record) {
  let photo = null;
  let status = null;
  try {
    const layer = dataManager?.layers?.get?.(layerId)?.module;
    if (layerId === 'ais-live-vessels') {
      const id = text(record?.vesselId);
      photo = layer?.getVesselPhoto?.(id);
      status = layer?.getVesselPhotoStatus?.(id) ?? null;
    } else if (layerId === 'flights') {
      const icao24 = text(record?.icao24);
      if (typeof layer?.getAircraftPhoto === 'function') {
        photo = layer.getAircraftPhoto(icao24);
        status = layer.getAircraftPhotoStatus?.(icao24) ?? null;
      } else {
        // A layer that keeps only the tracked plane's photo.
        const tracked = layer?.getTrackedSubject?.();
        if (tracked && text(tracked.id) === icao24) photo = tracked.photo;
      }
    }
  } catch {
    photo = null;
    status = null;
  }
  if (!text(photo?.src))
    return {
      photo: null,
      photoStatus: NO_PHOTO_STATUSES.has(status) ? status : null,
    };
  return {
    photo: {
      src: text(photo.src),
      link: text(photo.link),
      photographer: text(photo.photographer),
      licence: text(photo.licence),
    },
    photoStatus: 'found',
  };
}

/**
 * Where the lookup of an aircraft's route stands: 'pending', 'found',
 * 'missing' (answered, with no route) or 'failed'; null when its layer looks
 * none up for it, or has not asked.
 */
function cardRouteStatus(dataManager, layerId, record) {
  try {
    return (
      dataManager?.layers
        ?.get?.(layerId)
        ?.module?.getAircraftRouteStatus?.(text(record?.icao24)) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * A reading the item's layer describes for its card (`describeReading`): a
 * value on a banded scale, or null when the layer has none for it.
 */
function cardReading(dataManager, layerId, record) {
  if (!record) return null;
  try {
    const reading = dataManager?.layers
      ?.get?.(layerId)
      ?.module?.describeReading?.(record);
    return reading && typeof reading === 'object' ? reading : null;
  } catch {
    return null;
  }
}

/**
 * The degrees box round an item's outline, `{west, south, east, north, at}`
 * (west > east across the dateline; `at` when it was mapped, or null): its
 * drawn area, else its layer's `contextOutline(record)`. Null without one.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {object|null} record
 * @returns {object|null}
 */
function cardOutline(dataManager, layerId, record) {
  if (!record) return null;
  let outline = record[CONTEXT_AREA]
    ? { area: record[CONTEXT_AREA], at: null }
    : null;
  try {
    outline ??= dataManager?.layers
      ?.get?.(layerId)
      ?.module?.contextOutline?.(record);
  } catch {
    return null;
  }
  const bbox = outline?.area && preparedContextArea(outline.area)?.bbox;
  if (!bbox?.every(Number.isFinite)) return null;
  const [west, south, east, north] = bbox;
  return { west, south, east, north, at: finite(outline.at) };
}

/**
 * What picks the fleet model an item is drawn with (`fleet` names the
 * table: aircraft, vessel or transit), from its layer's record; null for
 * an item drawn without one. An aircraft drawn with a model of its own
 * carries that model's key (`model`, the record's `ownModel`).
 * @param {string} layerId
 * @param {string} kind
 * @param {object|null} record
 * @returns {object|null}
 */
function modelSubject(layerId, kind, record) {
  if (!record) return null;
  if (kind === 'aircraft')
    return {
      fleet: 'aircraft',
      typeCode:
        text(record.stationType) ||
        text(record.typeCode ?? record.type) ||
        null,
      category: record.category ?? null,
      callsign: text(record.callsign) || null,
      transmitter: record.transmitter === true,
      ...(text(record.ownModel) && { model: text(record.ownModel) }),
    };
  if (kind === 'vessel')
    return {
      fleet: 'vessel',
      type: text(record.shipType ?? record.type) || null,
      typeBroad: text(record.typeBroad) || null,
      mmsi: text(record.mmsi) || null,
      destination: text(record.destination) || null,
      virtual: record.virtual === true,
      ...(record.sarAircraft === true && { sarAircraft: true }),
      ...(finite(record.altitudeM) !== null &&
        record.altitudeM >= 0 &&
        record.altitudeM < 4095 && { altitudeM: record.altitudeM }),
      length: finite(record.length),
      beam: finite(record.beam),
      name: text(record.name) || null,
    };
  if (layerId === 'transit')
    return {
      fleet: 'transit',
      mode: text(record.mode) || null,
      routeType: record.routeType ?? null,
    };
  if (layerId === 'rail')
    return {
      fleet: 'transit',
      railCategory: text(record.category) || null,
      // A train naming no mode is still a train (resolveTransit).
      railMode: text(record.mode) || 'rail',
    };
  return null;
}

/**
 * The card for one item.
 * @param {object} dataManager
 * @param {{layerId: string, id?: string, label?: string, lat?: number|null, lon?: number|null, record?: object}} identity
 * @param {object} [options]
 * @param {number} [options.nowMs]
 * @returns {object|null} The card, or null without a layerId.
 */
export function describeEntity(
  dataManager,
  identity,
  { nowMs = Date.now(), throwOnReadError = false } = {},
) {
  if (!identity?.layerId) return null;
  const { layerId } = identity;
  const wildlife = layerId === 'wildlife-sightings';
  const record =
    identity.record || findRecord(dataManager, identity, { throwOnReadError });
  const kind = entityKind(layerId, record);
  const vesselId = vesselIdOf(layerId, record) || vesselIdOf(layerId, identity);
  // GeoJSON tags belong to the exact feature. Line parts do not register
  // store entries, so their layer record carries the feature's own metadata.
  const normalizedId = text(identity.id);
  const exact =
    isGeoJsonKey(record?.key) ||
    isGeoJsonKey(normalizedId) ||
    normalizedId.startsWith(`${layerId}:geojson:`);
  const id =
    exact && typeof identity.id === 'string' ? identity.id : normalizedId;
  const stored =
    (record && kind.moving) || vesselId
      ? null
      : (storeRecord(
          { ...identity, label: identity.label || recordTitle(record) },
          { exact: exact || wildlife },
        ) ?? record?.[CONTEXT_FEATURE]);
  const firmsIdentity = layerId === 'local-firms' && id;
  if (!record && !stored && !identity.label && !firmsIdentity) return null;

  // An item drawn in parts (a cable laid in pieces) opened from one part,
  // as Nearby opens it at its nearest part, stays at that part.
  const pickedPart = recordPosition(identity);
  // The click registry rounds positions to six decimal places.
  const onPart =
    pickedPart &&
    Array.isArray(record?.parts) &&
    (record.parts.find(
      (part) => part.lat === pickedPart.lat && part.lon === pickedPart.lon,
    ) ||
      record.parts.find((part) => {
        const longitudeDelta = Math.abs(part.lon - pickedPart.lon);
        return (
          Math.abs(part.lat - pickedPart.lat) <= 1e-6 &&
          Math.min(longitudeDelta, Math.abs(360 - longitudeDelta)) <= 1e-6
        );
      }));
  const onLine =
    identity.lineAnchor &&
    pickedPart &&
    (areaContains(record?.[CONTEXT_AREA], pickedPart) ||
      linePointInRect(
        record?.[CONTEXT_LINES],
        {
          west: pickedPart.lon - 1e-6,
          east: pickedPart.lon + 1e-6,
          south: pickedPart.lat - 1e-6,
          north: pickedPart.lat + 1e-6,
        },
        pickedPart,
      ));
  const at =
    (onLine && pickedPart) ||
    onPart ||
    recordPosition(record) ||
    recordPosition(stored) ||
    recordPosition(identity);
  const vessel = record && layerId === 'ais-live-vessels';
  const fromRecord = record
    ? recordFacts(record, {
        nowMs,
        kind: kind.kind,
        skip: [
          ...(CARD_SKIPPED_FIELDS[layerId] || []),
          ...(vessel ? VESSEL_FACT_FIELDS : []),
        ],
      })
    : null;
  const fixAtMs = vessel ? vesselFixAtMs(record) : null;
  const fromStore = stored ? propertyFacts(stored.properties) : null;
  const facts = [
    ...(vessel ? vesselCardFacts(record) : []),
    ...(fromRecord?.facts || []),
    ...detailFacts(record),
  ].slice(0, MAX_FACTS);
  for (const fact of fromStore?.facts || []) {
    if (facts.length >= MAX_FACTS) break;
    const same = facts.some(
      (known) =>
        known.label.toLowerCase() === fact.label.toLowerCase() ||
        known.value.toLowerCase() === fact.value.toLowerCase(),
    );
    if (!same) facts.push(fact);
  }
  const identityTitle =
    text(stored?.label) ||
    text(stored?.properties?.name) ||
    text(identity.label);
  const named = record ? itemTitle(layerId, record) : null;
  const title =
    named?.title ||
    (!record && firmsIdentity && (!identityTitle || identityTitle === id)
      ? kind.name
      : identityTitle) ||
    layerName(dataManager, layerId);
  const key = record ? recordKey(layerId, record) : `${layerId}:${id || title}`;
  const recordId = record ? key.slice(layerId.length + 1) : id;
  const warnings = warningEntries(record);
  const aircraftClass =
    kind.kind === 'aircraft' ? text(record?.aircraftClass) || null : null;
  return {
    key,
    layerId,
    layerName: text(stored?.layerName) || layerName(dataManager, layerId),
    kind: kind.kind,
    icon: kind.icon,
    moving: Boolean(kind.moving),
    // The fields that lead the card as its big figures.
    headline: kind.headline || [],
    title,
    // A mapped site's data name (English first), for the AI; `title` is the
    // UI language's.
    dataName: record?.localNames ? text(record.name) || null : null,
    // The kind's own name, when the item goes by it, for the UI to translate.
    titleWords:
      (named?.title === title && named.titleWords) ||
      (kind.name && title === kind.name ? words(kind.name) : null),
    lat: at?.lat ?? null,
    lon: at?.lon ?? null,
    altitudeM: finite(record?.altitudeM ?? identity.altitudeM),
    // A landed aircraft reads so on the card, as in the Cockpit, and its ring
    // lies on the ground whatever height it last reported.
    onGround: record?.onGround === true,
    renderAltitudeM: finite(record?.renderAltitudeM),
    ...(layerId === 'bhote-koshi-locator' &&
      Number.isFinite(record?.pinHeightM) && {
        pinHeightM: record.pinHeightM,
      }),
    obscured:
      wildlife && (record?.obscured ?? stored?.properties?.obscured) === true,
    positionUnconfirmed:
      (wildlife && !record) || record?.positionUnconfirmed === true,
    facts: facts.filter((fact) => (fact.full ?? fact.value) !== title),
    warnings: warnings.map((entry) => entry.value),
    // The same warnings for the UI to show: words, or null to show as given.
    warningWords: warnings.map((entry) => entry.words),
    // Airspace: not for planning, as its map label warns.
    ...((layerId === 'drone-airspace' || layerId === 'us-tfr') && {
      usageNote: msg('Informational only · not for flight planning'),
    }),
    // For the aircraft card's model and route line.
    aircraftClass,
    // What picks the fleet model the globe draws it with, for any item
    // drawn as one (aircraft, vessels, transit and rail); null otherwise.
    modelSubject: modelSubject(layerId, kind.kind, record),
    // A simulated contact: the card says so where it is always seen.
    simulated: record?.trackSource === 'simulated',
    ...cardPhoto(dataManager, layerId, record),
    // A reading on its layer's banded scale, which leads the card in place
    // of the headline figures.
    reading: cardReading(dataManager, layerId, record),
    // The box round its outline, for imagery of the whole site.
    outline: cardOutline(dataManager, layerId, record),
    // Its class's English name, for the UI to translate; null when unknown.
    aircraftClassName: AIRCRAFT_CLASS_LABELS[aircraftClass] || null,
    // The type as its source names it ("Airbus A320"); null when unknown.
    typeName: kind.kind === 'aircraft' ? text(record?.typeName) || null : null,
    // The country it is registered in (ISO code), when that can be told: a
    // vessel's flag as its record names it, else its MMSI's country digits.
    // What is on the vessels layer but is no vessel flies no flag.
    countryCode:
      kind.kind === 'aircraft' && record
        ? aircraftCountryCode(record)
        : vessel && !vesselFacts(record).mark
          ? resolveRecordFlagIso(layerId, record)
          : null,
    insights:
      kind.kind === 'aircraft' ? aircraftInsights(record, { nowMs }) : [],
    operator: text(record?.operator) || null,
    heading: finite(record?.heading ?? record?.course),
    speedMps: finite(
      record?.speedMps ??
        (finite(record?.speedKts) !== null ? record.speedKts * KNOT_MPS : null),
    ),
    route:
      text(record?.routeOrigin) || text(record?.routeDestination)
        ? {
            from: text(record?.routeOrigin) || '—',
            to: text(record?.routeDestination) || '—',
            verified: true,
            // Airport positions, when known, for the route globe.
            fromAt: record?.routeFrom || null,
            toAt: record?.routeTo || null,
          }
        : record?.routeScheduled
          ? {
              // Scheduled for the flight number but not where the plane is:
              // shown as unverified, and never drawn on the globe.
              from: text(record.routeScheduled.from) || '—',
              to: text(record.routeScheduled.to) || '—',
              verified: false,
              fromAt: null,
              toAt: null,
            }
          : null,
    // Where the lookup of that route stands, for an aircraft without one.
    routeStatus:
      kind.kind === 'aircraft'
        ? cardRouteStatus(dataManager, layerId, record)
        : null,
    observedAgeMs:
      fixAtMs !== null
        ? Math.max(0, nowMs - fixAtMs)
        : (fromRecord?.observedAgeMs ?? null),
    observedAtMs: fixAtMs ?? fromRecord?.observedAtMs ?? null,
    // What the item's data says it is, as a paragraph; null when it says
    // nothing.
    description: recordDescription(record, stored?.properties),
    links: recordLinks(record, stored?.properties),
    observationHref:
      layerId === 'wildlife-sightings' &&
      record?.source === 'iNaturalist' &&
      /^https:\/\/www\.inaturalist\.org\/observations\/\d+$(?![\s\S])/.test(
        record.link,
      )
        ? record.link
        : null,
    acartiaProvider:
      layerId === 'wildlife-sightings'
        ? (record?.acartiaProvider ?? null)
        : null,
    wildlifeViewingGuidance:
      layerId === 'wildlife-sightings' &&
      (record?.source === 'Acartia' || record?.cetacean === true),
    source: text(stored?.source) || text(record?.source) || null,
    // What the card was built from: the layer's own record, the store's
    // properties, or only the click's identity.
    basis: record ? 'record' : stored ? 'store' : 'identity',
    identity: {
      layerId,
      id: recordId,
      ...(record && isGeoJsonKey(recordId)
        ? { usesGeoJsonKey: isGeoJsonKey(record.key) }
        : {}),
      label: title,
      lat: at?.lat ?? null,
      lon: at?.lon ?? null,
      // A source identity must not fall back to a different hull's MMSI.
      ...(vesselId ? { vesselId } : {}),
      ...(onLine ? { lineAnchor: true } : {}),
    },
  };
}

function insideRect(at, rect) {
  return (
    at.lat >= rect.south &&
    at.lat <= rect.north &&
    (rect.west > rect.east
      ? at.lon >= rect.west || at.lon <= rect.east
      : at.lon >= rect.west && at.lon <= rect.east)
  );
}

/**
 * How far a record is from a point, and where it is nearest: a record drawn
 * in several parts (a submarine cable laid in pieces) lists each part's
 * point in `parts`, and the nearest part stands for it.
 * @param {{lat: number, lon: number}} here
 * @param {object} record
 * @param {object} [options]
 * @param {object|null} [options.rect] Limit the choice to parts inside this rectangle.
 * @param {number} [options.radiusKm] Bound the path search for a radius query.
 * @param {number} [options.refineKm] Within the radius, refine only paths close enough to enter the result.
 * @param {Function|null} [options.visible] Ground footprint test for candidate points.
 * @param {Function|null} [options.crossing] Find a segment crossing the footprint.
 * @returns {{at: ?{lat: number, lon: number}, km: number}}
 */
function nearestPart(
  here,
  record,
  { rect, radiusKm, refineKm = Infinity, visible = null, crossing = null } = {},
) {
  let at = recordPosition(record);
  if (at && ((rect && !insideRect(at, rect)) || (visible && !visible(at))))
    at = null;
  let km = at ? distanceKm(here, at) : Infinity;
  // The nearest part is kept by index and its point made once, at the end:
  // a cable of many parts made a point for every nearer part it met.
  const parts = Array.isArray(record?.parts) ? record.parts : null;
  let nearest = -1;
  let nearestLat = 0;
  let nearestLon = 0;
  if (parts !== null)
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      // A degree of latitude is more than 110 km: a part that far is not nearer.
      if (Math.abs(part.lat - here.lat) * 110 >= km) continue;
      if ((rect && !insideRect(part, rect)) || (visible && !visible(part)))
        continue;
      const partKm = distanceKm(here, part);
      if (partKm < km) {
        nearest = i;
        nearestLat = part.lat;
        nearestLon = part.lon;
        km = partKm;
      }
    }
  if (nearest >= 0) at = { lat: nearestLat, lon: nearestLon };
  const paths = record?.[CONTEXT_LINES];
  if (!paths) return { at, km };
  // Radius queries measure cables to their samples and other drawn lines to the line itself.
  const point = rect
    ? linePointInRect(
        paths,
        rect,
        here,
        isGeoJsonKey(record.key),
        visible,
        crossing,
      )
    : (isGeoJsonKey(record.key) || !Array.isArray(record.parts)) &&
        Number.isFinite(radiusKm)
      ? linePointWithinRadius(
          paths,
          here,
          km <= radiusKm ? Math.min(km, refineKm) : radiusKm,
        )
      : null;
  if (point) {
    const lineKm = distanceKm(here, point);
    if (lineKm < km) return { at: { ...point, lineAnchor: true }, km: lineKm };
  }
  return { at, km };
}

/**
 * Where a record is nearest a point, and how far, as Nearby measures it:
 * its nearest part, its drawn line, or the point itself inside its area.
 * A plain point more than `withinKm` away by latitude alone is not
 * measured ({at: null, km: Infinity}).
 */
export function nearestRecordPoint(
  here,
  record,
  { withinKm = Infinity, rect = null, visible = null, crossing = null } = {},
) {
  const drawn =
    Array.isArray(record?.parts) ||
    record?.[CONTEXT_LINES] ||
    record?.[CONTEXT_AREA];
  // A degree of latitude is more than 110 km.
  if (
    !drawn &&
    Math.abs((record?.lat ?? record?.latitude) - here.lat) * 110 > withinKm
  )
    return { at: null, km: Infinity };
  if (
    record?.[CONTEXT_AREA] &&
    areaContains(record[CONTEXT_AREA], here) &&
    (!visible || visible(here))
  )
    return { at: { lat: here.lat, lon: here.lon, lineAnchor: true }, km: 0 };
  return nearestPart(
    here,
    record,
    Number.isFinite(withinKm)
      ? { rect, radiusKm: withinKm, refineKm: withinKm, visible, crossing }
      : { rect, radiusKm: Math.PI * EARTH_RADIUS_KM, visible, crossing },
  );
}

/** The distance a new row must beat to enter the retained results. */
function cutoffKm(best, limit) {
  if (best.length < limit) return Infinity;
  return best.length ? -best[best.length - 1].score : 0;
}

/**
 * A point's position rewritten from point to point as a read goes (the
 * Inspector index's `positionAt(id, out)`): a shape of its own, so writing
 * its numbers allocates nothing (see `Vec3`).
 */
class ReadPosition {
  constructor() {
    this.lat = 0;
    this.lon = 0;
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.point = null;
  }
}

/**
 * Whether `keepBest` keeps a row of `score`: asked first where most rows
 * are not kept, so those cost no call.
 */
const keeps = (best, limit, score) =>
  limit > 0 && (best.length < limit || score > best[best.length - 1].score);

/**
 * Keep the highest scores first and keep source order when scores tie, at
 * most `limit`. `at` may be a reader's reused position (`reused`): a kept
 * row gets a copy of it. When full, the row that leaves gives the new one
 * its entry and its copy, so a read allocates for at most `limit` rows.
 */
function keepBest(best, limit, score, point, at, order, reused) {
  if (
    !(limit > 0) ||
    (best.length >= limit && !(score > best[best.length - 1].score))
  )
    return;
  const entry =
    best.length >= limit
      ? best.pop()
      : { point: null, at: null, score: 0, order: undefined, copy: null };
  let kept = at;
  if (at !== undefined && at === reused) {
    kept = entry.copy ?? (entry.copy = new ReadPosition());
    kept.lat = at.lat;
    kept.lon = at.lon;
    kept.x = at.x;
    kept.y = at.y;
    kept.z = at.z;
    kept.point = at.point;
  }
  entry.point = point;
  entry.at = kept;
  entry.score = score;
  entry.order = order;
  let index = best.length;
  while (index > 0 && best[index - 1].score < score) index--;
  best.push(entry);
  for (let i = best.length - 1; i > index; i--) best[i] = best[i - 1];
  best[index] = entry;
}

function spatialRow(layerId, name, record, at, distanceKm) {
  const key = recordKey(layerId, record);
  const id = key.slice(layerId.length + 1);
  const label = recordTitle(record);
  // A pan can change the action's nearest point without changing the row.
  const sequence =
    layerId === 'street-level' &&
    id.startsWith('near:') &&
    record?.providerId &&
    record?.sequenceId;
  return {
    key: sequence ? `${layerId}:near:${record.providerId}:${sequence}` : key,
    ...listTitle(layerId, record, name),
    distanceKm,
    identity: {
      layerId,
      id,
      label,
      lat: at.lat,
      lon: at.lon,
      ...(at.lineAnchor ? { lineAnchor: true } : {}),
      record,
    },
  };
}

/**
 * A layer's record as a list row: its key, title and the identity that opens
 * its card (as Nearby's rows carry). Null without a position.
 * @param {string} layerId
 * @param {object} record
 * @param {?{lat: number, lon: number}} [at] Where the card opens; the
 *   record's own position when left out.
 */
export function recordRow(layerId, record, at = recordPosition(record)) {
  return at ? spatialRow(layerId, '', record, at, null) : null;
}

/**
 * What is near an item: the closest items of its own layer, and the closest
 * item of each other enabled layer.
 * @param {object} dataManager
 * @param {{layerId: string, key: string, lat: number|null, lon: number|null}} card
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {number} [options.radiusKm]
 * @returns {{same: Array<object>, other: Array<object>}}
 */
export function nearbyEntities(
  dataManager,
  card,
  { limit = 5, radiusKm = 500 } = {},
) {
  const empty = { same: [], other: [] };
  if (!card || card.lat === null || card.lon === null) return empty;
  const here = { lat: card.lat, lon: card.lon };
  const nearest = (layerId, count) => {
    const best = [];
    for (const record of layerRecordsAround(
      dataManager,
      layerId,
      here,
      radiusKm,
    )) {
      if (isExcludedNearRecord(layerId, record, card.key)) continue;
      const { at, km } = nearestPart(here, record, {
        radiusKm,
        refineKm: cutoffKm(best, count),
      });
      if (km > radiusKm) continue;
      keepBest(best, count, -km, record, at);
    }
    const name = layerName(dataManager, layerId);
    return best.map(({ point: record, score, at }) => {
      const km = -score;
      const { icon, kind } = entityKind(layerId, record);
      return {
        ...spatialRow(layerId, name, record, at, km),
        layerId,
        layerName: name,
        icon,
        kind,
      };
    });
  };
  const same = nearest(card.layerId, limit);
  const other = enabledLayers(dataManager)
    .filter((layer) => layer.id !== card.layerId)
    .map((layer) => nearest(layer.id, 1)[0])
    .filter(Boolean)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
  return { same, other };
}

/**
 * The records a layer counts inside an area: its own `getAreaRecords` where
 * it has one (News, whose headlines are no analyst records), else its analyst
 * records.
 */
export function areaRecords(dataManager, layerId) {
  const module = dataManager?.layers?.get?.(layerId)?.module;
  if (typeof module?.getAreaRecords !== 'function')
    return layerRecords(dataManager, layerId);
  try {
    return (module.getAreaRecords() || []).filter(recordPosition);
  } catch {
    return [];
  }
}

/**
 * A GeoJSON Polygon or MultiPolygon prepared for point tests; null for any
 * other geometry.
 */
export function prepareOutline(geometry) {
  const coordinates =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry?.type === 'MultiPolygon'
        ? geometry.coordinates
        : null;
  return coordinates ? prepareArea(coordinates) : null;
}

/**
 * A layer's area records inside a prepared outline, each with the first of
 * its places inside: a record pinned at several places (a news roundup)
 * counts once, and opens where it is inside.
 * @returns {Array<{record: object, at: {lat: number, lon: number}}>}
 */
export function recordsInside(dataManager, layerId, prepared) {
  const inside = [];
  if (!prepared) return inside;
  for (const record of areaRecords(dataManager, layerId)) {
    const pins = Array.isArray(record.positions)
      ? record.positions.map(recordPosition).filter(Boolean)
      : [];
    const places = pins.length ? pins : [recordPosition(record)];
    const at = places.find(
      (place) => place && pointInPreparedArea(prepared, place.lat, place.lon),
    );
    if (at) inside.push({ record, at });
  }
  return inside;
}

/**
 * How many loaded items of each enabled layer lie inside an outline now (an
 * area page's What's inside now), most first; a layer with none is left out.
 * `on` is how many layers are on.
 * @param {object} dataManager
 * @param {{type: string, coordinates: Array}|null} geometry A GeoJSON Polygon or MultiPolygon.
 * @param {object} [options]
 * @param {(name: string, id: string) => string} [options.shownLayerName] The name a layer shows as.
 * @param {boolean} [options.withRecords] Also return `inside`, each counted
 *   layer's records inside (recordsInside), so an opened row reads them
 *   without testing the outline again.
 * @returns {{on: number, rows: Array<{layerId: string, name: string, count: number}>, inside?: Map<string, Array<object>>}}
 */
export function layerCountsInside(
  dataManager,
  geometry,
  { shownLayerName, withRecords = false } = {},
) {
  const layers = enabledLayers(dataManager);
  const prepared = prepareOutline(geometry);
  const rows = [];
  const inside = new Map();
  for (const layer of prepared ? layers : []) {
    const found = recordsInside(dataManager, layer.id, prepared);
    if (!found.length) continue;
    const name = layerName(dataManager, layer.id);
    rows.push({
      layerId: layer.id,
      name: shownLayerName ? shownLayerName(name, layer.id) : name,
      count: found.length,
    });
    inside.set(layer.id, found);
  }
  rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return withRecords
    ? { on: layers.length, rows, inside }
    : { on: layers.length, rows };
}

/**
 * What the loaded layers have within a radius of a point, in the groups every
 * Context card lists: aircraft, vessels, and the closest item of each other
 * enabled layer. Each group is nearest first; `count` is how many are inside
 * the radius, of which `items` holds the first few.
 * @param {object} dataManager
 * @param {{lat: number, lon: number}} here
 * @param {object} [options]
 * @param {number} [options.radiusKm]
 * @param {number} [options.limit] Rows per group.
 * @param {string} [options.excludeKey] A record to leave out (the selected one).
 * @param {string[]} [options.excludeLayers] Layers already presented by another section.
 * @param {(name: string, id: string) => string} [options.shownLayerName] A display alias to match.
 * @returns {{flights: {count: number, items: Array<object>}, vessels: {count: number, items: Array<object>}, other: Array<object>}}
 */
export function nearbyByKind(
  dataManager,
  here,
  {
    radiusKm = 250,
    limit = 4,
    excludeKey = '',
    excludeLayers = [],
    query = '',
    shownLayerName,
  } = {},
) {
  const needle = text(query).toLowerCase();
  const groups = {
    flights: { count: 0, items: [] },
    vessels: { count: 0, items: [] },
    other: [],
  };
  if (!here || !Number.isFinite(here.lat) || !Number.isFinite(here.lon))
    return groups;
  const found = { aircraft: [], vessel: [] };
  const other = [];
  for (const layer of enabledLayers(dataManager)) {
    if (excludeLayers.includes(layer.id)) continue;
    const matchesName = layerNameMatches(
      layer,
      layerName(dataManager, layer.id),
      needle,
      shownLayerName,
    );
    const kind = entityKind(layer.id).kind;
    const group = found[kind];
    // A search can list several matches from each layer.
    const keep = needle ? limit : 1;
    const best = [];
    for (const record of layerRecords(dataManager, layer.id)) {
      if (isExcludedNearRecord(layer.id, record, excludeKey)) continue;
      if (
        needle &&
        !matchesName &&
        !recordMatches(record, needle, '', layer.id)
      )
        continue;
      const { at, km } = nearestPart(here, record, {
        radiusKm,
        refineKm: group ? Infinity : cutoffKm(best, keep),
      });
      if (!(km <= radiusKm)) continue;
      const hit = { layerId: layer.id, record, km, at };
      if (group) group.push(hit);
      else keepBest(best, keep, -km, hit, at);
    }
    for (const { point } of best) other.push(point);
  }
  const row = ({ layerId, record, km, at }) => {
    const name = layerName(dataManager, layerId);
    return {
      ...spatialRow(layerId, name, record, at, km),
      layerId,
      layerName: name,
      icon: entityKind(layerId).icon,
    };
  };
  const nearest = (rows) => ({
    count: rows.length,
    items: rows
      .sort((a, b) => a.km - b.km)
      .slice(0, limit)
      .map(row),
  });
  groups.flights = nearest(found.aircraft);
  groups.vessels = nearest(found.vessel);
  groups.other = other
    .sort((a, b) => a.km - b.km)
    .slice(0, limit)
    .map(row);
  return groups;
}

const HIGH_CONFIDENCE_ONLY = Object.freeze({ confidence: 'high' });

/**
 * One enabled layer's loaded items within a radius, nearest first.
 * A layer without a record list has no group, and an empty list counts as 0.
 * @param {object} dataManager
 * @param {object} layer Layer row from the data manager.
 * @param {{lat: number, lon: number}} here
 * @param {object} [options]
 * @param {number} [options.radiusKm]
 * @param {number} [options.limit] Rows to retain.
 * @param {string} [options.query] Only items that hold this text.
 * @param {string} [options.excludeKey] A record to leave out (the selected one).
 * @param {boolean} [options.breakdown] Summarize categories for the counted rows.
 * @param {boolean} [options.overheadRange] Use ground positions and show the closest points when the range is empty.
 * @param {boolean} [options.closestFallback] Show the closest three, with distances, when the radius is empty (Flights on a card).
 * @param {number} [options.beyond] Also keep this many of the nearest items past the radius, as `beyond` rows, instead of the closest three standing in.
 * @param {(name: string, id: string) => string} [options.shownLayerName] A display alias to match.
 * @param {boolean} [options.throwOnReadError] Let a caller with a retry policy handle a reader error.
 * @param {() => void} [options.onSnapshotFallback] Use ordinary records and report an optional reader failure.
 * @param {number} [options.minFrpExclusive] FIRMS only: count points whose raw FRP is above this and whose raw confidence is high.
 * @param {boolean} [options.deferred] Take the layer's records computed off the main thread (`getNearbyRecords`) when it offers them: a panel that reads again when they arrive. `{loading: true}` until the first answer.
 * @returns {?{layerId: string, layerName: string, icon: string, count: number, items: Array<object>}}
 */
export function nearbyForLayer(
  dataManager,
  layer,
  here,
  {
    radiusKm = 250,
    limit = 3,
    query = '',
    excludeKey = '',
    breakdown = false,
    overheadRange = false,
    groundDistance = null,
    closestFallback = false,
    beyond = 0,
    shownLayerName,
    throwOnReadError = false,
    onSnapshotFallback,
    minFrpExclusive,
    deferred = false,
  } = {},
) {
  if (
    !layer?.enabled ||
    !Number.isFinite(here?.lat) ||
    !Number.isFinite(here?.lon)
  )
    return null;
  const layerId = layer.id;
  const kind = entityKind(layerId);
  const module = dataManager?.layers?.get?.(layerId)?.module;
  if (typeof module?.getAnalystRecords !== 'function') return null;
  const name = layerName(dataManager, layerId);
  const needle = text(query).toLowerCase();
  const keep = Math.max(0, Math.floor(limit));
  const matchRecord =
    needle && !layerNameMatches(layer, name, needle, shownLayerName);
  // A degree of latitude exceeds 110 km. This cheap rejection leaves the
  // exact great-circle test to handle the boundary, poles and date line.
  const latitudeSpan = radiusKm / 110;
  // The closest fallback ranks point positions. Showing beyond rows need
  // not change how a normal Nearby query measures a drawn record.
  const pointFallback = overheadRange || closestFallback;
  const reach = pointFallback || beyond > 0;
  // An item of another layer leaves no row of this one out: no record is
  // built to compare with it.
  const excludes = mayExcludeFrom(layerId, excludeKey);
  function summarize({ source, points }) {
    // A snapshot that gives one point, moved from item to item, has the
    // kept ones copied.
    const reused = source?.reused;
    const best = [];
    const closest = [];
    const classified = breakdown && BREAKDOWN_KINDS.has(kind.kind) ? [] : null;
    let count = 0;
    for (const point of points) {
      // FIRMS can keep a selected detection visible outside the active filter.
      // Use the raw point's confidence before formatting it for a Context row.
      if (
        minFrpExclusive !== undefined &&
        (!Number.isFinite(point.frp) ||
          point.frp <= minFrpExclusive ||
          !firePassesFilter(point, HIGH_CONFIDENCE_ONLY))
      )
        continue;
      if (
        !reach &&
        !groundDistance &&
        source &&
        Math.abs(point.lat - here.lat) > latitudeSpan
      )
        continue;
      if (!source && matchRecord && !recordMatches(point, needle, '', layerId))
        continue;
      const { at, km } = source
        ? {
            at: point,
            km: groundDistance
              ? groundDistance(point)
              : distanceKm(here, point),
          }
        : groundDistance
          ? {
              at: recordPosition(point),
              km: groundDistance(recordPosition(point)),
            }
          : pointFallback
            ? {
                at: recordPosition(point),
                km: distanceKm(here, recordPosition(point)),
              }
            : nearestPart(here, point, {
                radiusKm,
                refineKm: cutoffKm(best, keep),
              });
      const within = km <= radiusKm;
      if (!within) {
        if (!reach || !at || !Number.isFinite(km)) continue;
        // An item past the radius counts for nothing unless its row is kept:
        // settled before its record is built.
        if (!(beyond > 0) && count) continue;
        if (!keeps(closest, beyond > 0 ? beyond : 3, -km)) continue;
      }
      if (excludes || matchRecord || classified) {
        const record = source ? source.recordForPoint(point, excludes) : point;
        if (excludes && isExcludedNearRecord(layerId, record, excludeKey))
          continue;
        if (
          source &&
          matchRecord &&
          !recordMatches(record, needle, '', layerId)
        )
          continue;
        if (within) classified?.push(record);
      }
      if (within) {
        count++;
        keepBest(best, keep, -km, point, at, undefined, reused);
      } else if (beyond > 0) {
        keepBest(closest, beyond, -km, point, at, undefined, reused);
      } else if (!count) {
        keepBest(closest, 3, -km, point, at, undefined, reused);
      }
    }
    const fallback = reach && !beyond && !count && closest.length > 0;
    const row = ({ point, score, at }) => ({
      ...spatialRow(
        layerId,
        name,
        source ? source.recordForPoint(at) : point,
        at,
        -score,
      ),
      layerId,
    });
    return {
      layerId,
      layerName: name,
      icon: kind.icon,
      count: fallback ? closest.length : count,
      ...(fallback
        ? { scope: 'closest' }
        : overheadRange
          ? { scope: 'overhead' }
          : {}),
      ...(classified && !fallback
        ? { breakdown: recordBreakdown(kind.kind, classified) }
        : {}),
      items: (fallback ? closest : best).map(row),
      ...(reach && beyond > 0 && { beyond: closest.map(row) }),
    };
  }
  // Street Level's radius reader returns loaded photos and adds drawn
  // sequences near the card. Both still go through the same cutoff below.
  const near = pointFallback ? null : moduleRecordsNear(module, here, radiusKm);
  if (near) return summarize({ points: near });
  return readLayerPoints(
    dataManager,
    layerId,
    module,
    { throwOnReadError, onSnapshotFallback, deferred },
    summarize,
  );
}

/**
 * A layer's loaded items within a radius of a point, nearest first, each with
 * its distance: what a card's charts count (fire hits by the hour, quakes
 * nearby). Empty while the layer is off. By default, a failed optional
 * point snapshot is retried through the ordinary layer records.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {{lat: number, lon: number}} here
 * @param {number} radiusKm
 * @param {object} [options]
 * @param {boolean} [options.throwOnReadError=false] Propagate the final reader error instead of returning an empty list.
 * @returns {Array<{record: object, km: number}>}
 */
export function layerRecordsNear(
  dataManager,
  layerId,
  here,
  radiusKm,
  options,
) {
  if (!here || !Number.isFinite(here.lat) || !Number.isFinite(here.lon))
    return [];
  if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return [];
  const module = dataManager?.layers?.get?.(layerId)?.module;
  const near = moduleRecordsNear(module, here, radiusKm);
  function summarize({ source, points }) {
    const found = [];
    const latitudeSpan = radiusKm / 110;
    for (const point of points) {
      if (source && Math.abs(point.lat - here.lat) > latitudeSpan) continue;
      const km = distanceKm(here, source ? point : recordPosition(point));
      if (km <= radiusKm)
        found.push({
          record: source ? source.recordForPoint(point, false) : point,
          km,
        });
    }
    return found.sort((a, b) => a.km - b.km);
  }
  if (near) return summarize({ points: near });
  return (
    readLayerPoints(
      dataManager,
      layerId,
      module,
      { onSnapshotFallback() {}, ...options },
      summarize,
    ) ?? []
  );
}

/** Counts of records by a label, largest first, the tail folded into "Other". */
function tallyBy(records, labelOf, { keep = 4 } = {}) {
  const counts = new Map();
  for (const record of records) {
    const label = labelOf(record) || 'Unknown';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  const parts = sorted
    .slice(0, keep)
    .map(([label, count]) => ({ label, count }));
  const rest = sorted.slice(keep).reduce((sum, [, count]) => sum + count, 0);
  if (rest) {
    // A label that is itself "Other" takes the tail, so the name shows once.
    const other = parts.find((part) => part.label === 'Other');
    if (other) other.count += rest;
    else parts.push({ label: msg('Other'), count: rest });
  }
  return parts.sort((a, b) => b.count - a.count);
}

const AIRCRAFT_CLASS_NAMES = {
  airliner: msg('Airliners'),
  regionaljet: msg('Airliners'),
  widebody: msg('Widebodies'),
  bizjet: msg('Business jets'),
  light: msg('Light aircraft'),
  helicopter: msg('Helicopters'),
  turboprop: msg('Turboprops'),
  fastjet: msg('Fast jets'),
  quadjet: msg('Four-engine jets'),
  vehicle: msg('Airport vehicles'),
  station: msg('Ground stations / obstacles'),
  testtransmitter: msg('Ground stations / obstacles'),
  // A type the classifier does not know joins the tail.
  unknown: msg('Other'),
};

const BREAKDOWN_KINDS = new Set([
  'aircraft',
  'vessel',
  'satellite',
  'earthquake',
  'vehicle',
]);

/**
 * What a layer's items are made of, for Context: one or two ways of splitting
 * them, each a list of labelled counts that add up to `total`. Aircraft split
 * into civilian in the air, military in the air and on the ground, then by
 * type of aircraft; vessels by category (the vessels row's chips), then by
 * type of ship; satellites by class; earthquakes
 * by magnitude. Counts cover the records the layer hands out (it may cap
 * them), inside `rect` when one is given.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {{rect?: ?{west: number, south: number, east: number, north: number}}} [options]
 * @returns {?{total: number, splits: Array<{title: string, parts: Array<{label: string, count: number}>}>}}
 *   null when the layer has nothing to split or no split is known for it.
 */
export function layerBreakdown(
  dataManager,
  layerId,
  { rect = null, readRecords } = {},
) {
  const kind = entityKind(layerId).kind;
  if (!BREAKDOWN_KINDS.has(kind)) return null;
  let records = readRecords?.() ?? layerRecords(dataManager, layerId);
  if (rect)
    records = records.filter((record) =>
      insideRect(recordPosition(record), rect),
    );
  return recordBreakdown(kind, records);
}

function recordBreakdown(kind, records) {
  if (!records.length) return null;
  const splits = [];
  if (kind === 'aircraft') {
    const ground = records.filter((record) => record.onGround === true).length;
    const military = records.filter(
      (record) => record.onGround !== true && record.military === true,
    ).length;
    splits.push({
      title: msg('Status'),
      parts: [
        {
          label: msg('Civilian, in the air'),
          count: records.length - ground - military,
        },
        { label: msg('Military, in the air'), count: military },
        { label: msg('On the ground'), count: ground },
      ].filter((part) => part.count),
    });
    splits.push({
      title: msg('Type'),
      parts: tallyBy(
        records,
        (record) =>
          AIRCRAFT_CLASS_NAMES[record.aircraftClass] ||
          plainWord(text(record.aircraftClass)),
      ),
    });
  } else if (kind === 'vessel') {
    splits.push({
      title: msg('Category'),
      parts: tallyBy(
        records,
        (record) =>
          VESSEL_CATEGORY_LABELS[
            vesselCategory({
              type: record.shipType,
              typeBroad: record.typeBroad,
              mmsi: record.mmsi,
              destination: record.destination,
              virtual: record.virtual,
              sarAircraft: record.sarAircraft,
              altitudeM: record.altitudeM,
            })
          ],
        // Every category its own row, as its chip: a folded tail would join
        // the Other category's row and differ from the Other chip.
        { keep: Infinity },
      ).map((part) => ({ ...part, context: VESSEL_CATEGORY_CONTEXT })),
    });
    splits.push({
      title: msg('Type'),
      parts: tallyBy(records, (record) => shipTypeName(record.shipType)),
    });
  } else if (kind === 'vehicle') {
    // What the display shows each vehicle doing, then what kind it is, who
    // runs it, the operator's own report and crowding where the feed has it.
    // Feeds of vehicle positions carry no timetable, so early or late is not
    // something these records can say.
    const word = (field) => (record) => CODE_WORDS[field][record[field]] || '';
    splits.push({
      title: msg('Motion'),
      parts: tallyBy(records, word('motion')),
    });
    splits.push({
      title: msg('Mode'),
      parts: tallyBy(
        records,
        (record) =>
          CODE_WORDS.mode[record.mode] || plainWord(text(record.mode)),
      ),
    });
    const operators = tallyBy(records, (record) => text(record.operator));
    if (operators.length > 1)
      splits.push({ title: msg('Operator'), parts: operators });
    const reported = records.filter(
      (record) => CODE_WORDS.status[record.status],
    );
    if (reported.length)
      splits.push({
        title: msg('Last reported'),
        parts: tallyBy(reported, word('status')),
      });
    const crowded = records.filter(
      (record) => CODE_WORDS.occupancy[record.occupancy],
    );
    if (crowded.length)
      splits.push({
        title: msg('Crowding'),
        parts: tallyBy(crowded, word('occupancy')),
      });
  } else if (kind === 'satellite') {
    splits.push({
      title: msg('Class'),
      parts: tallyBy(records, (record) =>
        plainWord(text(record.satelliteClass || record.group)),
      ),
    });
  } else {
    const band = (record) => {
      const m = finite(record.magnitude);
      return m === null
        ? ''
        : m >= 6
          ? msg('M6 and above')
          : m >= 5
            ? msg('M5 to 6')
            : m >= 4
              ? msg('M4 to 5')
              : msg('Below M4');
    };
    splits.push({ title: msg('Magnitude'), parts: tallyBy(records, band) });
  }
  return {
    total: records.length,
    splits: splits.filter((split) => split.parts.length),
  };
}

/**
 * Whether a record holds the searched text in any of its text fields, or in
 * its layer's name.
 * @param {object} record
 * @param {string} needle Lower case; '' matches everything.
 * @param {string} [layerLabel]
 * @returns {boolean}
 */
export function recordMatches(record, needle, layerLabel = '', layerId) {
  if (!needle) return true;
  if (text(layerLabel).toLowerCase().includes(needle)) return true;
  for (const value of Object.values(record || {})) {
    if (typeof value === 'string' && value.toLowerCase().includes(needle))
      return true;
  }
  if (siteNames(record).some((name) => name.toLowerCase().includes(needle)))
    return true;
  return generatedSearchTitles(layerId, record).some((title) =>
    title.toLowerCase().includes(needle),
  );
}

/**
 * Items in enabled layers whose name or id starts with the typed text, best
 * first. A whole-word match beats a match inside a word. Simulated items are
 * found too (`SIMULATED_LAYERS`): finding one by name opens its card, which
 * says it is simulated.
 * @param {object} dataManager
 * @param {string} query
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {{lat: number, lon: number}|null} [options.near] Ties go to the closer item.
 * @returns {Array<object>}
 */
export function searchEntities(
  dataManager,
  query,
  { limit = 4, near = null } = {},
) {
  const needle = text(query).toLowerCase();
  if (needle.length < 2) return [];
  const inWord = new RegExp(
    `(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
  );
  const fields = [...SEARCH_FIELDS, ...KEY_FIELDS];
  function scoreValue(candidate) {
    const value = text(candidate).toLowerCase();
    if (value === needle) return 3;
    if (value.startsWith(needle)) return 2;
    return needle.length >= 3 && inWord.test(value) ? 1 : 0;
  }
  const found = [];
  for (const layer of enabledLayers(dataManager)) {
    const records = layerRecords(dataManager, layer.id, ALL_RECORDS, {
      includeSimulated: SIMULATED_LAYERS.has(layer.id),
    });
    for (const record of records) {
      let score = 0;
      for (const field of fields)
        score = Math.max(score, scoreValue(record[field]));
      for (const name of siteNames(record))
        score = Math.max(score, scoreValue(name));
      if (layer.id === 'street-level') {
        for (const title of generatedSearchTitles(layer.id, record))
          score = Math.max(score, scoreValue(title));
      }
      if (!score) continue;
      const at = recordPosition(record);
      found.push({
        score,
        km: near ? distanceKm(near, at) : 0,
        key: recordKey(layer.id, record),
        layerId: layer.id,
        layerName: layerName(dataManager, layer.id),
        icon: entityKind(layer.id).icon,
        ...listTitle(layer.id, record, layer.id),
        identity: {
          layerId: layer.id,
          id: recordKey(layer.id, record).slice(layer.id.length + 1),
          label: recordTitle(record),
          ...at,
          record,
        },
      });
    }
  }
  const seen = new Set();
  return found
    .sort((a, b) => b.score - a.score || a.km - b.km)
    .filter((item) => !seen.has(item.key) && seen.add(item.key))
    .slice(0, limit);
}

const preparedAreas = new WeakMap();
export function preparedContextArea(coordinates) {
  if (!coordinates) return null;
  if (!preparedAreas.has(coordinates))
    preparedAreas.set(coordinates, prepareArea(coordinates));
  return preparedAreas.get(coordinates);
}

/**
 * Whether `at` may lie in a record's geometry, by the latitudes of the bounds
 * it was indexed under (none known: it may). Its area lies within them, so a
 * point outside them is not in its area, and the area is not read.
 */
function insideBoxLatitude(box, at) {
  return !box || !at || (at.lat >= box.south && at.lat <= box.north);
}

function areaContains(coordinates, at) {
  return pointInPreparedArea(preparedContextArea(coordinates), at.lat, at.lon);
}

// Cosine of the ground horizon angle for a camera above a spherical Earth.
function groundHorizon(heightM) {
  return Number.isFinite(heightM) && heightM > 0
    ? EARTH_RADIUS_KM / (EARTH_RADIUS_KM + heightM / 1000)
    : 0;
}

function cameraGroundPoint(eye, center) {
  return Number.isFinite(eye?.lat) && Number.isFinite(eye?.lon) ? eye : center;
}

/**
 * Test a position against the settled view used for Context counts and rows.
 * `skyFrustum` (a view with only sky in it, see `viewFrameTest`) counts only
 * airborne points inside the camera's frame.
 */
export function inViewTest(
  rect,
  center,
  { hemisphere, clipViewport, heightM, eye, corners, frame, skyFrustum } = {},
) {
  if (frame && clipViewport && !hemisphere) {
    const framed = viewFrameTest(frame);
    if (framed) return framed;
  }
  if (skyFrustum) {
    const test = viewFrameTest(skyFrustum);
    return (at, altitudeM) =>
      Boolean(test) &&
      Number.isFinite(altitudeM) &&
      altitudeM > 0 &&
      Boolean(at) &&
      test(at, altitudeM);
  }
  const seenFrom = cameraGroundPoint(eye, center);
  const { x: ex, y: ey, z: ez } = unitVector(seenFrom.lat, seenFrom.lon);
  const horizon = groundHorizon(heightM);
  const footprint = clipViewport
    ? footprintTest(corners, seenFrom, heightM)
    : null;
  const openTop = footprint && (corners[0].edge || corners[3].edge);
  const capped =
    hemisphere ||
    (clipViewport && rect && horizon > 0 && (!footprint || openTop));
  const pointHorizon =
    capped && horizon > 0
      ? horizonFrom(fromDegrees(seenFrom.lon, seenFrom.lat, heightM))
      : null;
  const vector = { x: 0, y: 0, z: 0 };
  return (at, altitudeM) => {
    // An airborne point on screen can lie over ground short of the
    // footprint: the screen planes decide it.
    const aloft = footprint && Number.isFinite(altitudeM) && altitudeM > 0;
    if (
      !at ||
      (!aloft &&
        (!hemisphere || (clipViewport && rect)) &&
        !at.lineAnchor &&
        (!rect || !insideRect(at, rect)))
    )
      return false;
    if (footprint && !footprint(at, altitudeM)) return false;
    if (!capped) return true;
    unitVector(at.lat, at.lon, vector);
    const { x, y, z } = vector;
    if (ex * x + ey * y + ez * z <= horizon) {
      if (
        !pointHorizon ||
        !Number.isFinite(altitudeM) ||
        altitudeM <= 0 ||
        !pointHorizon.isPointVisible(
          fromRadians(
            (at.lon * Math.PI) / 180,
            (at.lat * Math.PI) / 180,
            altitudeM,
          ),
        )
      )
        return false;
    }
    return true;
  };
}

/**
 * Optional inputs supplied by the Inspector store. With nothing selected,
 * every layer reads In view. With a selection, the radius is read around the
 * selected item only. Each result carries the count, breakdown and rows from one scope. Search and
 * Omnibar omit these inputs and use the in-view membership alone.
 * @typedef {object} InspectorSummaryOptions
 * @property {number} radius Radius in kilometres.
 * @property {object[]} bounds Index bounds covering the viewport and radius.
 * @property {object} [index] Point index used for eligible dense radius reads.
 * @property {?{source?: object, points: Iterable<object>}} [snapshot] Indexed candidates for this read.
 * @property {?{anchor: {lat: number, lon: number}, excludeKey?: string}} [localScopes] Read the radius around the selected item.
 * @property {boolean} [nearestOnly] Rank from the camera ground point, nearest first; every
 *   row in view is counted and paged.
 * @property {(point: object) => boolean} [isPoint] Identify ordinary point records.
 * @property {number} [sampleRadiusKm] Limit a globe sample without changing its provider total.
 * @property {?{score: number, order: number}} [page] Resume after a score and tie order.
 * @property {boolean} [collectPopulation] Retain native points in the chosen scope for layer summaries.
 * @property {number} [closestLimit] Maximum distance in kilometres for the closest fallback.
 * @property {?((point: object) => number)} [closest] Measure closest distance in kilometres.
 * @property {?Iterable<{minKm: number, index: object, ids: Int32Array, start: number, end: number}>} [closestCells] Candidate cells ordered by their distance lower bound (`index.cellsByDistance`): points `ids[start]` to `ids[end - 1]` of `index`.
 * @property {number} [beyond] Also keep this many of the nearest items past the view (or past the radius around a selected item), as `beyond` rows, within `closestLimit`.
 */

/**
 * One enabled layer's loaded items inside a view. A multipart record counts
 * once at its closest visible point. Rank from the view centre, even when the
 * horizon cap uses the camera's ground point. Satellites and airborne aircraft
 * can clear the WGS84 limb at their altitude.
 * @param {object} dataManager
 * @param {object} layer Layer row from the data manager.
 * @param {?{west: number, south: number, east: number, north: number}} rect Degrees.
 * @param {{lat: number, lon: number}} center
 * @param {object} [options]
 * @param {number} [options.perLayer] Nearest items to retain.
 * @param {string} [options.query] Only items whose text holds this.
 * @param {(name: string, id: string) => string} [options.shownLayerName] A display alias to match.
 * @param {Array<{lat:number, lon:number, edge?:boolean}>} [options.corners] Perimeter ground hits. A sky corner may use its side edge.
 * @param {boolean} [options.hemisphere] Globe view: the visible cap.
 * @param {boolean} [options.clipViewport] Limit membership to the actual viewport footprint.
 * @param {boolean} [options.breakdown] Count classifications in the returned scope.
 * @param {boolean} [options.includeEmpty] Return a zero for a completed empty read.
 * @param {boolean} [options.includeDrawnCoverage] Use a provider's geometry-aware view reader when available.
 * @param {InspectorSummaryOptions} [options.inspector] Enable the Inspector's scoped result.
 * @param {number} [options.heightM] Camera height, for the globe view's cap.
 * @param {{lat: number, lon: number}} [options.eye] The ground under the camera.
 * @param {?object} [options.frame] Camera frame for viewport membership.
 * @param {?object} [options.skyFrustum] A view with only sky in it: the camera's frame (see `inViewTest`).
 * @param {boolean} [options.throwOnReadError] Let a caller with a retry policy handle a reader error.
 * @param {() => void} [options.onSnapshotFallback] Use ordinary records and report an optional reader failure.
 * @returns {?{layerId: string, layerName: string, icon: string, count: number, items: Array<object>}}
 */
export function viewSummaryForLayer(
  dataManager,
  layer,
  rect,
  center,
  {
    perLayer = 3,
    query = '',
    hemisphere = false,
    clipViewport = false,
    breakdown = false,
    includeEmpty = false,
    includeDrawnCoverage = false,
    heightM,
    eye,
    corners,
    frame = null,
    skyFrustum = null,
    shownLayerName,
    throwOnReadError = false,
    onSnapshotFallback,
    inspector,
  } = {},
) {
  if (!layer?.enabled || !center || (!rect && !hemisphere && !inspector))
    return null;
  const layerId = layer.id;
  if (dataManager?.isEnabled && !dataManager.isEnabled(layerId)) return null;
  const module = dataManager?.layers?.get?.(layerId)?.module;
  const name = layerName(dataManager, layerId);
  const kind = entityKind(layerId);
  const isSatelliteLayer = layerId === 'satellites';
  const aircraft = isAircraftLayer(layerId);
  const needle = text(query).toLowerCase();
  const matchRecord =
    needle && !layerNameMatches(layer, name, needle, shownLayerName);
  const seenFrom = cameraGroundPoint(eye, center);
  const groundHorizonKm = Math.acos(groundHorizon(heightM)) * EARTH_RADIUS_KM;
  const member = inViewTest(rect, center, {
    hemisphere,
    clipViewport,
    heightM,
    eye,
    corners,
    frame,
    skyFrustum,
  });
  const lineVisible =
    hemisphere || clipViewport
      ? (at) => member({ ...at, lineAnchor: true })
      : null;
  const crossing = clipViewport
    ? groundLineCrossing(corners, seenFrom, heightM)
    : null;
  const rankFrom = inspector?.nearestOnly ? seenFrom : center;
  const { x: cx, y: cy, z: cz } = unitVector(rankFrom.lat, rankFrom.lon);
  const vector = { x: 0, y: 0, z: 0 };
  const inFrame =
    frame && clipViewport && !hemisphere && recordFrameTest(frame, Date.now());
  // Lines and areas are tested on the ground, where the frame's box test is.
  const mayShow = inFrame ? viewFrameBoxTest(frame) : null;
  const pointInView = (at, point) => {
    if (!at) return false;
    if (inFrame) return inFrame(layerId, point, null, at);
    const height =
      isSatelliteLayer || (aircraft && point.onGround === false)
        ? (point.altitudeM ?? point.renderAltitudeM)
        : null;
    return member(at, height);
  };
  const scoreAt = (at) => {
    const { x, y, z } =
      at.x === undefined ? unitVector(at.lat, at.lon, vector) : at;
    return cx * x + cy * y + cz * z;
  };
  const scoreInView = (at) => (member(at) ? scoreAt(at) : -Infinity);
  // No place in `box` scores more than this (a hair over, for rounding).
  const bestScoreIn = (box) => {
    const lat = (box.south + box.north) / 2;
    const { x, y, z } = unitVector(lat, (box.west + box.east) / 2, vector);
    const angle =
      Math.acos(Math.max(-1, Math.min(1, cx * x + cy * y + cz * z))) -
      boxReach(box, lat) -
      1e-7;
    // A score can round to just over 1.
    return angle > 0 ? Math.cos(angle) : Infinity;
  };
  const keep = Math.max(0, Math.floor(perLayer));
  const minimumScore = Number.isFinite(inspector?.sampleRadiusKm)
    ? Math.cos(inspector.sampleRadiusKm / EARTH_RADIUS_KM)
    : -Infinity;
  const dual = inspector?.localScopes;
  // Only a selected item has a radius; nothing selected reads In view.
  const useRadius = Boolean(dual);
  const radiusVector = useRadius
    ? unitVector(dual.anchor.lat, dual.anchor.lon)
    : null;
  const radiusScore = useRadius
    ? Math.cos(inspector.radius / EARTH_RADIUS_KM)
    : Infinity;
  function summarize({ source, points }) {
    const hasPointReader = typeof source?.recordForPoint === 'function';
    const best = [];
    const nearbyBest = [];
    const overheadBest = [];
    const overheadKeys = new Set();
    let overheadNearbyCount = 0;
    let nearbyCount = 0;
    const nearbyPopulation = dual && inspector.collectPopulation ? [] : null;
    const population = inspector?.collectPopulation ? [] : null;
    const outside = [];
    const page = inspector?.page;
    const groups = page ? new Map() : null;
    const classified = breakdown && BREAKDOWN_KINDS.has(kind.kind) ? [] : null;
    const nearbyClassified = dual && classified ? [] : null;
    let count = 0;
    // Most points in a dense city radius need a count and one dot product.
    // Use the cached positions directly when no query, provider groups or
    // breakdown needs to read each record. The viewport remains the fallback.
    const fastRadius =
      useRadius &&
      !dual?.excludeKey &&
      inspector.index?.pointOnly &&
      inspector.bounds &&
      !page &&
      !classified &&
      !population &&
      !matchRecord &&
      !aircraft &&
      !inspector.overhead;
    if (fastRadius) {
      const { x, y, z } = radiusVector;
      let cutoff = keep > 0 ? -Infinity : Infinity;
      const { index } = inspector;
      // Scored from the index's columns: a position is made only for a kept row.
      const { ids, starts, cells, count } = index.cellRuns(inspector.bounds);
      for (let c = 0; c < count; c++) {
        const end = starts[cells[c] + 1];
        for (let i = starts[cells[c]]; i < end; i++) {
          const score = index.unitDot(ids[i], x, y, z);
          if (score < radiusScore) continue;
          nearbyCount++;
          if (score <= cutoff) continue;
          const at = index.positionAt(ids[i]);
          keepBest(nearbyBest, keep, score, at.point, at);
          if (nearbyBest.length === keep) cutoff = nearbyBest.at(-1).score;
        }
      }
    }
    const remainingPoints = fastRadius ? [] : points;
    const index = inspector?.index;
    // An indexed point's position, rewritten for each point: a kept row
    // copies it (keepBest).
    const reused = index ? new ReadPosition() : null;
    for (const point of remainingPoints) {
      const id = index ? index.idOf(point) : -1;
      const indexed = id < 0 ? undefined : index.positionAt(id, reused);
      const position = indexed ?? recordPosition(point);
      let at = position;
      if (
        dual?.excludeKey &&
        isExcludedNearRecord(
          layerId,
          hasPointReader ? source.recordForPoint(point) : point,
          dual.excludeKey,
        )
      )
        continue;
      const overhead = inspector?.overhead;
      if (overhead && at && point.onGround === false) {
        const km = overhead.distance(at);
        if (km <= overhead.radius) {
          const record = hasPointReader
            ? source.recordForPoint(point, false)
            : point;
          const key = recordKey(layerId, record);
          if (
            !overhead.aircraft ||
            overhead.aircraft(
              at,
              point.measuredHeightM === undefined
                ? point.altitudeM
                : point.measuredHeightM,
              overhead.previous.has(key),
            )
          ) {
            if (dual && !overheadKeys.has(key) && km <= inspector.radius)
              overheadNearbyCount++;
            overheadKeys.add(key);
            // The folded card counts these too: its bar covers them.
            classified?.push(record);
            nearbyClassified?.push(record);
            // The range is measured to the view; a row reads its distance
            // from the observer, which is not 0 inside the view.
            keepBest(
              overheadBest,
              keep,
              -(overhead.rowDistance?.(at) ?? km),
              point,
              at,
              undefined,
              reused,
            );
            continue;
          }
        }
      }
      let score = -Infinity;
      if (useRadius && !fastRadius) {
        if (indexed || inspector.isPoint(point)) {
          if (at) {
            const { x, y, z } = indexed ?? unitVector(at.lat, at.lon, vector);
            score =
              radiusVector.x * x + radiusVector.y * y + radiusVector.z * z;
          }
        } else if (
          insideBoxLatitude(inspector?.index?.boxOf?.(point), dual.anchor) &&
          areaContains(point?.[CONTEXT_AREA], dual.anchor)
        ) {
          at = { ...dual.anchor, lineAnchor: true };
          score = 1;
        } else {
          const near = nearestPart(dual.anchor, point, {
            radiusKm: inspector.radius,
          });
          if (near.at && near.km <= inspector.radius) {
            at = near.at;
            score = Math.cos(near.km / EARTH_RADIUS_KM);
          }
        }
      }
      if (dual) {
        // A selected item's Nearby never counts the view beside it.
        if (!fastRadius && score >= radiusScore) {
          nearbyCount++;
          if (keeps(nearbyBest, keep, score))
            keepBest(nearbyBest, keep, score, point, at, undefined, reused);
          nearbyClassified?.push(
            hasPointReader ? source.recordForPoint(point, false) : point,
          );
          nearbyPopulation?.push(point);
        }
        continue;
      }
      if (pointInView(at, point)) score = scoreAt(at);
      else if (indexed) continue;
      if (Array.isArray(point?.parts)) {
        for (const part of point.parts) {
          const position = recordPosition(part);
          const partScore = scoreInView(position);
          if (partScore > score) {
            at = position;
            score = partScore;
          }
        }
      }
      const box = inspector?.index?.boxOf?.(point);
      // Nothing left to read of a record the frame shows no part of.
      if (score === -Infinity && box && mayShow && !mayShow(box)) continue;
      // Read only where a line is looked for: a record's outline may be
      // made when read. One already in view is counted: its line only says
      // how near it is, for the rows kept.
      const geojsonKey = isGeoJsonKey(point?.key);
      const needsOutline =
        !box ||
        score === -Infinity ||
        score < minimumScore ||
        page ||
        keeps(best, keep, bestScoreIn(box));
      const paths =
        needsOutline &&
        ((geojsonKey && hemisphere) || !hemisphere || (clipViewport && rect))
          ? point?.[CONTEXT_LINES]
          : null;
      const geojson = paths && geojsonKey;
      const line = !paths
        ? null
        : geojson && hemisphere
          ? linePointInCap(
              paths,
              center,
              seenFrom,
              groundHorizonKm,
              scoreInView,
              clipViewport ? rect : null,
            )
          : !hemisphere || (clipViewport && rect)
            ? linePointInRect(
                paths,
                rect,
                center,
                geojson,
                lineVisible,
                crossing,
              )
            : null;
      if (line) {
        const location = { ...line, lineAnchor: true };
        const lineScore = scoreInView(location);
        if (lineScore > score) {
          at = location;
          score = lineScore;
        }
      }
      if (
        score === -Infinity &&
        insideBoxLatitude(box, center) &&
        areaContains(point?.[CONTEXT_AREA], center)
      ) {
        at = { lat: center.lat, lon: center.lon, lineAnchor: true };
        score = scoreInView(at);
      }
      if (score === -Infinity || score < minimumScore) continue;
      const record = matchRecord
        ? hasPointReader
          ? source.recordForPoint(point, false)
          : point
        : null;
      if (matchRecord && !recordMatches(record, needle, '', layerId)) continue;
      if (classified)
        classified.push(
          record ??
            (hasPointReader ? source.recordForPoint(point, false) : point),
        );
      population?.push(point);
      const order = count++;
      if (groups) {
        const provider = point.provider || '';
        groups.set(provider, (groups.get(provider) || 0) + 1);
      }
      if (
        (!page ||
          score < page.score ||
          (score === page.score && order > page.order)) &&
        keeps(best, keep, score)
      )
        keepBest(best, keep, score, point, at, order, reused);
    }
    // Past the range: the nearest items outside the view, or outside the
    // radius around a selected item. Without `beyond`, only when nothing is
    // in range (the closest fallback).
    const beyondKeep = Math.max(3, Math.floor(inspector?.beyond ?? 0));
    const wantBeyond =
      inspector?.closestCells &&
      (inspector.beyond > 0 || (!count && !nearbyCount));
    if (wantBeyond) {
      // Each point read by id into one position: a kept row copies it.
      const reusedOutside = new ReadPosition();
      for (const {
        minKm,
        index: owner,
        ids,
        start,
        end,
      } of inspector.closestCells) {
        if (minKm > inspector.closestLimit) break;
        if (
          outside.length === beyondKeep &&
          minKm > -outside[beyondKeep - 1].score
        )
          break;
        for (let i = start; i < end; i++) {
          const at = owner.positionAt(ids[i], reusedOutside);
          const point = at.point;
          if (!inspector.isPoint(point)) continue;
          if (
            overheadKeys.size &&
            overheadKeys.has(
              recordKey(
                layerId,
                hasPointReader ? source.recordForPoint(point, false) : point,
              ),
            )
          )
            continue;
          // In range already: listed above the divider.
          if (
            dual
              ? distanceKm(dual.anchor, at) <= inspector.radius
              : pointInView(at, point)
          )
            continue;
          if (
            dual?.excludeKey &&
            isExcludedNearRecord(
              layerId,
              hasPointReader ? source.recordForPoint(point) : point,
              dual.excludeKey,
            )
          )
            continue;
          if (
            matchRecord &&
            !recordMatches(
              hasPointReader ? source.recordForPoint(point, false) : point,
              needle,
              '',
              layerId,
            )
          )
            continue;
          const km = inspector.closest(at);
          if (km <= inspector.closestLimit && keeps(outside, beyondKeep, -km))
            keepBest(
              outside,
              beyondKeep,
              -km,
              point,
              at,
              undefined,
              reusedOutside,
            );
        }
      }
    }
    // Asked for rows past the range, an empty range is 0 with those rows;
    // otherwise its closest three stand in (the closest fallback).
    const closest = !count && outside.length > 0 && !(inspector?.beyond > 0);
    const nearestOnly = inspector?.nearestOnly;
    if (!count && !closest && !includeEmpty) return null;
    const read = (point) =>
      hasPointReader ? source.recordForPoint(point) : point;
    const beyondRows = () =>
      outside.map(({ point, at, score }) =>
        spatialRow(layerId, name, read(point), at, -score),
      );
    if (classified && closest)
      for (const { point } of outside) classified.push(read(point));
    const overheadGroup = inspector?.overhead
      ? {
          count: overheadKeys.size,
          // Overhead aircraft inside the Nearby radius; countNear adds them to the count.
          ...(dual && { nearbyCount: overheadNearbyCount }),
          items: overheadBest.map(({ point, at, score }) =>
            spatialRow(layerId, name, read(point), at, -score),
          ),
          keys: overheadKeys,
        }
      : null;
    const viewGroup = {
      layerId,
      ...(overheadGroup && { overhead: overheadGroup }),
      layerName: name,
      icon: kind.icon,
      count: closest ? outside.length : count,
      ...(inspector && {
        scope: closest
          ? 'closest'
          : count
            ? nearestOnly
              ? 'nearest'
              : 'view'
            : 'none',
      }),
      ...(population && {
        population: closest ? outside.map(({ point }) => point) : population,
      }),
      ...(groups && {
        groups: [...groups],
        next: best.length
          ? { score: best.at(-1).score, order: best.at(-1).order }
          : null,
      }),
      ...(classified && { breakdown: recordBreakdown(kind.kind, classified) }),
      items: (closest ? outside : best).map(({ point, at, score }) =>
        spatialRow(
          layerId,
          name,
          read(point),
          at,
          closest
            ? -score
            : Math.acos(Math.min(1, Math.max(-1, score))) * EARTH_RADIUS_KM,
        ),
      ),
      ...(inspector?.beyond > 0 &&
        !closest && {
          beyond: beyondRows(),
          beyondLimitKm: inspector.closestLimit,
        }),
    };
    if (!dual) return viewGroup;
    if (!nearbyCount)
      return inspector?.beyond > 0 && outside.length
        ? {
            ...viewGroup,
            count: 0,
            scope: 'nearby',
            items: [],
            beyond: beyondRows(),
            beyondLimitKm: inspector.closestLimit,
          }
        : viewGroup;
    const nearbyGroup = {
      layerId,
      layerName: name,
      icon: kind.icon,
      scope: 'nearby',
      ...(overheadGroup && { overhead: overheadGroup }),
      count: nearbyCount,
      items: nearbyBest.map(({ point, at, score }) =>
        spatialRow(
          layerId,
          name,
          read(point),
          at,
          Math.acos(Math.min(1, Math.max(-1, score))) * EARTH_RADIUS_KM,
        ),
      ),
      ...(nearbyClassified && {
        breakdown: recordBreakdown(kind.kind, nearbyClassified),
      }),
      ...(nearbyPopulation && { population: nearbyPopulation }),
      ...(inspector?.beyond > 0 && {
        beyond: beyondRows(),
        beyondLimitKm: inspector.closestLimit,
      }),
    };
    return nearbyGroup;
  }
  if (inspector?.snapshot) return summarize(inspector.snapshot);
  return readLayerPoints(
    dataManager,
    layerId,
    module,
    {
      // Globe can find a visible part even if the record has no main point.
      requirePosition: false,
      viewRecords: true,
      viewArea:
        includeDrawnCoverage && typeof module?.getViewRecords === 'function'
          ? {
              center,
              rect,
              visible: lineVisible,
              crossing,
              visibleKey: lineVisible
                ? JSON.stringify([
                    hemisphere,
                    clipViewport,
                    corners,
                    eye,
                    heightM,
                    frame,
                  ])
                : '',
            }
          : undefined,
      throwOnReadError,
      onSnapshotFallback,
    },
    summarize,
  );
}

/**
 * A layer's items inside an area that pass a test, closest to the area's
 * middle first: how many, and the first few as rows the omnibox and Context
 * can open. The area is a rectangle in degrees, or a radius around a point.
 * @param {object} dataManager
 * @param {string} layerId
 * @param {object} area
 * @param {{lat: number, lon: number}} area.center
 * @param {?{west: number, south: number, east: number, north: number}} [area.rect]
 * @param {number} [area.radiusKm] Used when there is no rectangle.
 * @param {(record: object) => boolean} [area.test]
 * @param {number} [area.limit]
 * @returns {{count: number, items: Array<object>}}
 */
export function layerMatches(
  dataManager,
  layerId,
  { center, rect = null, radiusKm = 60, test = () => true, limit = 8 },
) {
  const found = [];
  for (const record of layerRecords(dataManager, layerId)) {
    const { at, km } = nearestPart(center, record, { rect, radiusKm });
    if (!at || (!rect && km > radiusKm) || !test(record)) continue;
    found.push({ record, at, km });
  }
  found.sort((a, b) => a.km - b.km);
  return {
    count: found.length,
    items: found.slice(0, limit).map(({ record, at, km }) => ({
      ...spatialRow(layerId, layerName(dataManager, layerId), record, at, km),
      icon: entityKind(layerId).icon,
    })),
  };
}

/**
 * Layers whose records hold none of the fields `warningEntries` reads: they
 * keep tens of thousands of items, and none is worth building to find that.
 */
const NEVER_WARN = new Set(['satellites', 'ais-live-vessels', 'local-firms']);

/**
 * The records of a layer that may carry a warning, with a position: those
 * the layer picks out itself (`getWarningRecords`, every one that carries a
 * warning in the order of its analyst records), else all it has loaded.
 */
function warningRecords(dataManager, layerId) {
  if (NEVER_WARN.has(layerId)) return [];
  const module = dataManager?.layers?.get?.(layerId)?.module;
  if (typeof module?.getWarningRecords !== 'function')
    return layerRecords(dataManager, layerId);
  try {
    return module
      .getWarningRecords()
      .filter((record) => recordPosition(record));
  } catch {
    return layerRecords(dataManager, layerId);
  }
}

/**
 * Loaded records near a point that carry a warning (an aircraft squawking an
 * emergency, a quake with a tsunami flag, an advisory), nearest first. These
 * are what each feed broadcasts, not confirmed incidents.
 */
export function alertsNear(
  dataManager,
  here,
  { radiusKm = 400, limit = 4, excludeKey = null } = {},
) {
  if (!here || !Number.isFinite(here.lat) || !Number.isFinite(here.lon))
    return [];
  const found = [];
  for (const layer of enabledLayers(dataManager)) {
    for (const record of warningRecords(dataManager, layer.id)) {
      const warnings = warningEntries(record);
      if (!warnings.length) continue;
      const at = recordPosition(record);
      const km = distanceKm(here, at);
      if (!(km <= radiusKm) || recordKey(layer.id, record) === excludeKey)
        continue;
      found.push({
        ...spatialRow(
          layer.id,
          layerName(dataManager, layer.id),
          record,
          at,
          km,
        ),
        icon: entityKind(layer.id).icon,
        text: warnings[0].value,
        words: warnings[0].words,
      });
    }
  }
  return found.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, limit);
}
