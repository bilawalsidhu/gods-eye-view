import { msg } from '../../../i18n/marker.js';
import {
  OUTLINE_TOLERANCE_M,
  featuresOf,
  textOrNull,
  zoneHeight,
  zonePeriods,
  zoneRow,
} from '../records.js';

const SERVICES =
  'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
/** The FAA's names for its full-time and part-time restrictions. */
const FULL_TIME = 'DoD_Mar_13';
const PART_TIME = 'Part_Time_National_Security_UAS_Flight_Restrictions';
const PAGE_SIZE = 1000;
const MAX_PAGES = 8;
/** The band along the coast is 22 km wide: a coarser outline is enough. */
const WATERS_TOLERANCE_M = 100;

const FIELDS = ['OBJECTID', 'Base', 'Facility', 'Reason', 'Floor', 'Ceiling'];

const queryUrl = (service, fields, offset) =>
  `${SERVICES}/${service}/FeatureServer/0/query?` +
  new URLSearchParams({
    where: '1=1',
    outFields: fields.join(),
    orderByFields: 'OBJECTID',
    resultOffset: String(offset),
    resultRecordCount: String(PAGE_SIZE),
    outSR: '4326',
    geometryPrecision: '5',
    // About 2 m, simplified by the service; `zoneRow` does the rest, where it
    // can keep a small site's shape.
    maxAllowableOffset: '0.00002',
    f: 'geojson',
  }).toString();

/** `Surface` or `400' AGL`, as this service writes a height. */
function height(value) {
  const text = textOrNull(value);
  if (text === 'Surface') return 'SFC';
  const feet = /^([\d,]+)' (AGL|MSL)$/.exec(text ?? '');
  return feet ? zoneHeight(feet[1].replace(/,/g, ''), 'ft', feet[2]) : text;
}

/** "Fort A" and "Fort A 2" is one name, "Fort A" and "Installation 2" two. */
function nameOf({ Base, Facility }) {
  const base = textOrNull(Base);
  const facility = textOrNull(Facility);
  if (!base || !facility) return base ?? facility;
  return facility.includes(base) ? facility : `${base} · ${facility}`;
}

function zone(feature, partTime) {
  const facts = feature?.properties ?? {};
  // The whole coast to 12 NM: the FAA restricts drones near military vessels
  // there, not over all of it.
  const waters = /^US Territorial Waters/.test(facts.Facility ?? '');
  const id = facts.OBJECTID;
  return zoneRow(
    {
      stableId: Number.isSafeInteger(id)
        ? `us-${partTime ? 'part-' : ''}${id}`
        : null,
      name: nameOf(facts),
      zoneClass: waters ? 'conditions' : 'prohibited',
      rule: waters
        ? 'Airspace over waters from US shore to line (12NM). Operators needing to approach military vessels must obtain advance authorization from the FAA.'
        : 'All UAS flight operations are prohibited unless approved in advance.',
      reason: /secur|secuir/i.test(facts.Reason ?? '') ? 'SECURITY' : undefined,
      authority: 'Federal Aviation Administration',
      lowerAltitude: height(facts.Floor),
      upperAltitude: height(facts.Ceiling),
      ...(partTime && zonePeriods([[facts.ACTIVETIME, facts.ENDTIME]])),
    },
    feature?.geometry,
    waters ? WATERS_TOLERANCE_M : OUTLINE_TOLERANCE_M,
  );
}

/** Every page of a service; a list cut short is a failed read. */
async function readAll(getJson, service, fields) {
  const features = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const payload = await getJson(queryUrl(service, fields, features.length));
    if (!Array.isArray(payload?.features)) throw new Error('invalid_snapshot');
    features.push(...payload.features);
    if (
      !payload.exceededTransferLimit &&
      !payload.properties?.exceededTransferLimit
    )
      return features;
  }
  throw new Error('incomplete_snapshot');
}

/** FAA national security UAS flight restrictions. No other US drone rule. */
export const us = Object.freeze({
  id: 'us',
  name: msg('US'),
  covers: msg('US (security zones only)'),
  mapUrl:
    'https://faa.maps.arcgis.com/apps/webappviewer/index.html?id=9c2e4406710048e19806ebf6a06754ad',
  boxes: [
    [-125.5, 24, -66, 49.5],
    [-180, 50.5, -129.5, 72],
    [171.5, 50.5, 180, 54],
    [-180, -15, -154, 29],
    [144, 12.5, 167.5, 21],
    [-68.5, 17, -64, 19],
  ],
  async read(getJson) {
    // There can be no part-time zone, but never no full-time one.
    const fullTime = featuresOf({
      features: await readAll(getJson, FULL_TIME, FIELDS),
    });
    const partTime = await readAll(getJson, PART_TIME, [
      ...FIELDS,
      'ACTIVETIME',
      'ENDTIME',
    ]);
    return [
      ...fullTime.map((feature) => zone(feature, false)),
      ...partTime.map((feature) => zone(feature, true)),
    ];
  },
});
