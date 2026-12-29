/**
 * @file Which class an object in orbit belongs to, from its name, its CelesTrak
 * groups and, where loaded, its SATCAT and UCS records. Pure and free of
 * translation, so the tool catalog uses the same classes as the Satellites
 * layer (`classes.js`, which re-exports it).
 *
 * @module satelliteClassify
 */

/** The ISS, a station whatever else says. */
const ISS_NORAD = 25544;

/** SATCAT object types that are never a working payload. */
const DEBRIS_OBJECT_TYPES = new Set(['R/B', 'DEB']);
/**
 * SATCAT files a new launch's objects as UNK until it identifies them, so an
 * unknown object launched within this many calendar years (2: this year or
 * last) is not presumed debris. Years, not dates: the TLE designator, the
 * fallback when SATCAT has no launch date, carries only the year.
 */
const UNIDENTIFIED_GRACE_YEARS = 2;
/** SATCAT operational status: nonoperational, decayed. */
const DEAD_STATUSES = new Set(['-', 'D']);
/** SATCAT operational status left blank or unknown. */
const UNKNOWN_STATUSES = new Set(['', '?']);
/**
 * A payload whose SATCAT record gives no status, with no UCS record and no
 * recognisable name, that launched this many years ago is presumed dead (old
 * weather and science satellites the "visual" group keeps for their
 * brightness). Without a SATCAT record (a failed read) nothing is presumed.
 */
export const PRESUMED_DEAD_AFTER_YEARS = 20;

const DEBRIS_NAME = /\bR\/B\b|\bDEB\b|\bAKM\b|ROCKET BODY/i;
/**
 * How the amateur observers' element sets (the `classified` group) name what
 * is not a payload: a trailing "r" or "Rk" for a rocket body ("USA 89 r",
 * "Jumpseat 3 Rk"), "Cover" for a shroud, and upper stages by name.
 */
const OBSERVER_DEBRIS_NAME = /\s(?:R|RK|COVER)$|\bCENTAUR\b/i;
const STATION_NAME =
  /^(ISS\b|TIANGONG|TIANHE|WENTIAN|MENGTIAN|CSS\b|SHENZHOU|TIANZHOU|SOYUZ|PROGRESS|CREW DRAGON|DRAGON|CYGNUS|STARLINER|HTV\b|AXIOM)/i;
const STARLINK_NAME = /^STARLINK/i;
const IMAGING_NAME =
  /^(SENTINEL|LANDSAT|WORLDVIEW|LEGION[ -]?\d|GEOEYE|PLEIADES|SPOT[ -]\d|ICEYE|CAPELLA|UMBRA|FLOCK|SKYSAT|PELICAN|TANAGER|SUPERDOVE|DOVE\b|NOAA[ -]?\d|GOES|METEOSAT|METOP|HIMAWARI|FENGYUN|FY-?\d|GAOFEN|JILIN|SUPERVIEW|KOMPSAT|RADARSAT|RCM-|TERRA\b|AQUA\b|SUOMI NPP|JPSS|CARTOSAT|RESOURCESAT|RISAT|EOS-\d|ALOS|COSMO-SKYMED|CSG-|TERRASAR|TANDEM-X|PAZ\b|SAOCOM|KANOPUS|RESURS|METEOR-M|ELEKTRO-L|ARKTIKA-M|YAOGAN|NUSAT|NEWSAT|BLACKSKY|GLOBAL-\d|GHGSAT|LEMUR|HAIYANG|HY-\d|ZIYUAN|ZY-\d|TIANHUI|SWOT|ICESAT|GRACE|CRYOSAT|SMAP|SMOS|PROBA-V|DEIMOS|THEOS|GOKTURK|EROS|OFEQ|OPTSAT|PRISMA|ENMAP|NISAR|BIOMASS|EARTHCARE|FORMOSAT|CBERS|AMAZONIA|SICH|DMSP|ELECTRO)/i;
const NAV_NAME =
  /^(NAVSTAR|GPS\b|GLONASS|GSAT0|GALILEO|BEIDOU|QZS|IRNSS|NVS-)/i;
const TELECOM_NAME =
  /^(ONEWEB|IRIDIUM|GLOBALSTAR|ORBCOMM|INTELSAT|IS-\d|SES[ -]?\d|ASTRA|EUTELSAT|INMARSAT|VIASAT|ECHOSTAR|DIRECTV|SIRIUS|XM-|TDRS|KUIPER|LYNK|BLUEBIRD|O3B|TELESAT|ANIK|NIMIQ|AMAZONAS|HISPASAT|ARABSAT|NILESAT|TURKSAT|YAMAL|EXPRESS-|CHINASAT|ZHONGXING|APSTAR|ASIASAT|THAICOM|MEASAT|JCSAT|SUPERBIRD|OPTUS|SKYNET|WGS|MUOS|AEHF|MILSTAR|QIANFAN|GUOWANG|SPACEMOBILE|GONETS|MERIDIAN|LUCH|RADUGA|SKYTERRA|TERRESTAR|SPACEWAY|HYLAS|ARSAT|AMOS|BADR|KA-SAT|YAHSAT|THURAYA|SICRAL|GOVSAT)/i;

const IMAGING_PURPOSE =
  /earth observation|earth\/space observation|earth science|meteorolog|surveillance/i;
const NAV_PURPOSE = /navigation|positioning/i;
const TELECOM_PURPOSE = /communications/i;

/**
 * Groups whose members are, by default, of one class. Not stations: it also
 * carries CubeSats deployed from the ISS. Not `classified`, which is a class
 * of its own (see `classifySatellite`).
 */
const GROUP_CLASS = Object.freeze({
  dense: 'starlink',
  starlink: 'starlink',
  resource: 'imaging',
  weather: 'imaging',
  planet: 'imaging',
  sar: 'imaging',
  spire: 'imaging',
  noaa: 'imaging',
  goes: 'imaging',
  'gps-ops': 'nav',
  glonass: 'nav',
  'glo-ops': 'nav',
  galileo: 'nav',
  beidou: 'nav',
  geo: 'telecom',
  oneweb: 'telecom',
  kuiper: 'telecom',
  qianfan: 'telecom',
  'iridium-NEXT': 'telecom',
  science: 'probes',
});

/** CelesTrak groups named for an orbit, not a mission: the last resort. */
const ORBIT_GROUPS = new Set(['geo']);

/** The year of a SATCAT launch date (`2024-03-15`), or null. */
function launchYearOf(launchDate) {
  const match = /^(\d{4})-/.exec(String(launchDate || ''));
  return match ? Number(match[1]) : null;
}

/**
 * The class a satellite belongs to.
 * @param {{noradId?: number, name?: string, group?: string|null,
 *   groups?: string[]|null,
 *   ucs?: {purpose?: string|null}|null,
 *   satcat?: {objectType?: string, opsStatus?: string,
 *     launchDate?: string|null}|null,
 *   launchYear?: number|null, nowYear?: number}} subject `groups` is every
 *   CelesTrak group the TLE came in (`group` is the one it is shown under):
 *   the first of them that names a class gives the last-resort class, so a
 *   satellite in both `visual` and `resource` is still imaging. `launchYear` is
 *   the TLE designator's; SATCAT's launch date wins where it has one (an
 *   object deployed from the ISS carries the station's 1998 designator).
 * @returns {'stations'|'imaging'|'nav'|'telecom'|'starlink'|'probes'|'debris'|'classified'}
 */
export function classifySatellite({
  noradId,
  name = '',
  group = null,
  ucs = null,
  satcat = null,
  groups = null,
  launchYear = null,
  nowYear = new Date().getUTCFullYear(),
} = {}) {
  if (noradId === ISS_NORAD) return 'stations';
  const label = String(name || '').trim();
  const objectType = satcat?.objectType || null;
  const status = satcat?.opsStatus ?? null;
  const launched = launchYearOf(satcat?.launchDate) ?? launchYear;
  const recent =
    Number.isFinite(launched) && nowYear - launched < UNIDENTIFIED_GRACE_YEARS;
  if (objectType && DEBRIS_OBJECT_TYPES.has(objectType)) return 'debris';
  if (objectType === 'UNK' && !recent) return 'debris';
  if (!objectType && DEBRIS_NAME.test(label)) return 'debris';
  if (!objectType && group === 'classified' && OBSERVER_DEBRIS_NAME.test(label))
    return 'debris';
  if (status !== null && DEAD_STATUSES.has(status)) return 'debris';
  // The amateur observers' satellites, which no official catalog lists, are
  // a class of their own, whatever their mission: reconnaissance, signals
  // intelligence, early warning, data relay. Only where their set won: one
  // CelesTrak also carries keeps its CelesTrak class.
  if (group === 'classified') return 'classified';

  // CelesTrak's stations group also carries the CubeSats deployed from the
  // ISS (they share its 1998-067 designator): only a station or a visiting
  // craft, by name, is a station.
  if (STATION_NAME.test(label)) return 'stations';
  if (group === 'dense' || STARLINK_NAME.test(label)) return 'starlink';

  // UCS writes "Unknown" for a purpose it does not know: no evidence.
  const purpose = /^unknown$/i.test(ucs?.purpose || '')
    ? ''
    : ucs?.purpose || '';
  if (IMAGING_PURPOSE.test(purpose)) return 'imaging';
  if (NAV_PURPOSE.test(purpose)) return 'nav';
  if (TELECOM_PURPOSE.test(purpose)) return 'telecom';
  if (purpose) return 'probes';

  if (IMAGING_NAME.test(label)) return 'imaging';
  if (NAV_NAME.test(label)) return 'nav';
  if (TELECOM_NAME.test(label)) return 'telecom';

  // UCS lists working satellites only: a payload it never knew, whose SATCAT
  // record gives no status and whose launch is decades old, is presumed
  // dead. Without a SATCAT record (its read failed or has not landed) there
  // is no evidence either way, so nothing is presumed.
  if (
    satcat &&
    UNKNOWN_STATUSES.has(status ?? '') &&
    Number.isFinite(launched) &&
    nowYear - launched >= PRESUMED_DEAD_AFTER_YEARS
  )
    return 'debris';

  // A mission group (weather, resource, science…) says more than an orbit
  // group: a weather satellite in geostationary orbit is in both.
  const memberships = groups?.length ? groups : [group];
  for (const membership of [
    ...memberships.filter((m) => !ORBIT_GROUPS.has(m)),
    ...memberships.filter((m) => ORBIT_GROUPS.has(m)),
  ])
    if (GROUP_CLASS[membership]) return GROUP_CLASS[membership];
  return 'probes';
}
