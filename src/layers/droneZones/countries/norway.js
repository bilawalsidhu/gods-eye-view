import { msg } from '../../../i18n/marker.js';
import {
  ED_CLASSES,
  featuresOf,
  textOrNull,
  zoneHeight,
  zonePeriods,
  zoneRow,
} from '../records.js';

const URL = 'https://dronesoner.no/Downloads/NOR_ED318_compliant_geozones.json';

/** An ED-318 text in English when it has one, else in its first language. */
function textOf(texts) {
  if (!Array.isArray(texts)) return null;
  const chosen = texts.find(({ lang }) => /^en/i.test(lang ?? '')) ?? texts[0];
  return textOrNull(chosen?.text);
}

/** "Drone ban …" and "All flying … is prohibited", but not a camera ban. */
const BANS_DRONES =
  /\bdrone ban\b|\b(?:all flying|flying drones)\b[^.]*\bprohibited\b/i;

/** The zone's windows; one with a schedule holds for only part of its time. */
function timesOf(windows) {
  if (!Array.isArray(windows) || !windows.length) return {};
  const times = zonePeriods(
    windows.map((window) => [window?.startDateTime, window?.endDateTime]),
  );
  const partly = windows.some((window) =>
    Object.keys(window ?? {}).some(
      (field) => field !== 'startDateTime' && field !== 'endDateTime',
    ),
  );
  return { ...times, ...(partly && { timesUnclear: true }) };
}

function zone(feature) {
  const facts = feature?.properties ?? {};
  const layer = feature?.geometry?.layer ?? {};
  const rule = textOf(facts.message);
  const id = textOrNull(facts.identifier);
  return zoneRow(
    {
      stableId: id && `no-${id}`,
      name: textOf(facts.name),
      zoneClass: BANS_DRONES.test(rule ?? '')
        ? 'prohibited'
        : (ED_CLASSES[facts.type] ?? null),
      rule,
      reason: facts.reason?.[0],
      authority: textOf(facts.zoneAuthority?.[0]?.name),
      lowerAltitude: zoneHeight(layer.lower, layer.uom, layer.lowerReference),
      upperAltitude: zoneHeight(layer.upper, layer.uom, layer.upperReference),
      ...timesOf(facts.limitedApplicability),
    },
    feature?.geometry,
  );
}

/** Civil Aviation Authority of Norway (Luftfartstilsynet) drone zones. */
export const norway = Object.freeze({
  id: 'no',
  name: msg('Norway'),
  covers: msg('Norway'),
  mapUrl: 'https://dronesoner.no/',
  // The mainland and its shelf, Svalbard, Jan Mayen.
  boxes: [
    [1.5, 56, 32, 74.5],
    [9, 73.5, 35.5, 81.5],
    [-9.5, 70.5, -7.5, 71.5],
  ],
  read: async (getJson) => featuresOf(await getJson(URL)).map(zone),
});
