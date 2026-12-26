import { msg } from '../../../i18n/marker.js';
import {
  ED_CLASSES,
  featuresOf,
  textOrNull,
  zoneHeight,
  zonePeriods,
  zoneRow,
} from '../records.js';

const URL =
  'https://data.geo.admin.ch/ch.bazl.einschraenkungen-drohnen/einschraenkungen-drohnen/einschraenkungen-drohnen_4326.geojson';

/** Set hours as `08:00–18:00 (+01:00)`; null for none or a whole day. */
function hoursOf({ startTime, endTime }) {
  const [from, to] = [startTime, endTime].map(textOrNull);
  if (!from && !to) return null;
  const clock = (text) => text?.slice(0, 5) ?? '…';
  if (clock(from) === '00:00' && ['00:00', '23:59'].includes(clock(to)))
    return null;
  const zone = /([+-]\d\d:\d\d|Z)$/.exec(from ?? to)?.[1];
  return `${clock(from)}–${clock(to)}${zone ? ` (${zone})` : ''}`;
}

/**
 * Who a ban leaves out, from its text: "… weighing more than 250 g is
 * prohibited from an altitude of 120 m above ground."
 */
const BAN =
  /^The operation of unmanned aircraft(?: weighing more than (\d+) g)? is prohibited\b(?: from an altitude of (\d+) m)?/;

function zone(feature) {
  const facts = feature?.properties ?? {};
  const rule = textOrNull(facts.restrictionConditions);
  const id = textOrNull(facts.identifier);
  const [ban, grams, metres] = BAN.exec(rule ?? '') ?? [];
  return zoneRow(
    {
      stableId: id && `ch-${id}`,
      name: textOrNull(facts.name),
      // Every zone's published type is "authorisation required"; for most the
      // text goes further and bans drones, at every height or from some.
      zoneClass:
        ban && !metres ? 'prohibited' : (ED_CLASSES[facts.restriction] ?? null),
      ...(grams && { overGrams: Number(grams) }),
      ...(metres && { aboveMetres: Number(metres) }),
      rule: [rule, textOrNull(facts.message)].filter(Boolean).join(' ') || null,
      reason: facts.reason,
      authority: textOrNull(facts.authorityName),
      lowerAltitude: zoneHeight(
        facts.lowerLimit,
        facts.uomDimensions,
        facts.lowerVerticalReference,
      ),
      upperAltitude: zoneHeight(
        facts.upperLimit,
        facts.uomDimensions,
        facts.upperVerticalReference,
      ),
      hours: hoursOf(facts),
      ...(facts.permanent !== 'YES' &&
        zonePeriods([[facts.startDateTime, facts.endDateTime]])),
    },
    feature?.geometry,
  );
}

/** Federal Office of Civil Aviation (FOCA) geographical UAS zones. */
export const switzerland = Object.freeze({
  id: 'ch',
  name: msg('Switzerland'),
  covers: msg('Switzerland'),
  mapUrl:
    'https://map.geo.admin.ch/#/map?lang=en&layers=ch.bazl.einschraenkungen-drohnen',
  boxes: [[5.9, 45.8, 10.6, 47.9]],
  read: async (getJson) => featuresOf(await getJson(URL)).map(zone),
});
