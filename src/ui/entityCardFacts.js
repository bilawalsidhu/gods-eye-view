import { formatDate, formatNumber, t, translateKnown } from '../i18n/index.js';
import { flagEmoji } from '../data/aircraftCountry.js';
import { compassName } from '../data/compass.js';
import { roundHeadingDegrees } from '../data/headingDegrees.js';
import { cardFactText } from './stores/entityCard.js';

const OBJECT_TYPES = {
  PAY: () => t('Payload'),
  'R/B': () => t('Rocket body'),
  DEB: () => t('Debris'),
};
const OPS_STATUS = {
  '+': () => t('Operational'),
  P: () => t('Partly operational'),
  B: () => t('Backup'),
  S: () => t('Spare'),
  X: () => t('Extended mission'),
  '-': () => t('Not operational'),
  D: () => t('Decayed'),
};
export function satelliteCardFacts(found) {
  if (!found) return [];
  const launched = Date.parse(found.launchDate || '');
  return [
    { label: t('Orbit'), value: found.orbitClass || '' },
    {
      label: t('Launched'),
      value: Number.isFinite(launched)
        ? formatDate(launched, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC',
          })
        : '',
    },
    {
      label: t('Owner'),
      // A pasted flag still finds its owner. Draw the flag separately from the text.
      value: found.owner
        ? `${flagEmoji(found.ownerCountryCode)} ${found.owner}`.trim()
        : '',
      ownerLabel: found.owner?.trim(),
    },
    {
      label: t('Type'),
      value: OBJECT_TYPES[found.objectType]?.() || found.objectType || '',
    },
    { label: t('Operator'), value: found.operator || '' },
    { label: t('Status'), value: OPS_STATUS[found.opsStatus]?.() || '' },
    { label: t('Sensor'), value: found.sensor?.label || '' },
    { label: t('COSPAR ID'), value: found.cosparId || '' },
  ].filter((fact) => fact.value);
}

function cameraFeedLabel(type) {
  if (type === 'image') return t('Image');
  return /^(hls|mjpeg|mp4|webm)$/.test(type) ? type.toUpperCase() : type;
}

export function cameraCardFields(found) {
  if (!found) return { tiles: [], facts: [] };
  const field = (key, label, value) =>
    value ? { field: key, label, value } : null;
  const city = field('city', t('City'), found.city);
  const fov = field(
    'fov',
    t('Field of view'),
    Number.isFinite(found.fovDeg)
      ? t('{n}°', { n: formatNumber(Math.round(found.fovDeg)) })
      : '',
  );
  const range = field(
    'range',
    t('Range'),
    Number.isFinite(found.rangeM)
      ? t('{n} m', { n: formatNumber(Math.round(found.rangeM)) })
      : '',
  );
  const direction = Number.isFinite(found.headingDeg)
    ? t(compassName(found.headingDeg))
    : '';
  const facing = field(
    'facing',
    t('Facing'),
    direction && found.headingEstimated
      ? t('~{n}', { n: direction })
      : direction,
  );
  const refresh = field(
    'refresh',
    t('Refresh'),
    Number.isFinite(found.refreshMs)
      ? t('{n} s', { n: formatNumber(Math.round(found.refreshMs / 1000)) })
      : '',
  );
  const provider = field('provider', t('Provider'), found.provider);
  const standIns = [facing, refresh, provider].filter(Boolean);
  let row = [city, fov, range]
    .map((slot) => slot || standIns.shift() || null)
    .filter(Boolean);
  if (row.length < 2) row = [];
  const shown = new Set(row);
  return {
    tiles: row.map(({ field: key, label, value }) => ({
      field: key,
      label,
      number: value,
      unit: '',
    })),
    facts: [
      field('feed', t('Feed'), cameraFeedLabel(found.feedType)),
      city,
      fov,
      range,
      facing,
      refresh,
    ].filter((fact) => fact && !shown.has(fact)),
    providerInRow: shown.has(provider),
  };
}

export function missionCardFacts(mission) {
  if (!mission) return [];
  return [
    {
      field: 'launchTime',
      label: t('Launch time'),
      value: mission.when || mission.time,
    },
    {
      field: 'site',
      label: t('Launch site'),
      value: mission.site,
      title: mission.site,
    },
    { field: 'orbit', label: t('Orbit'), value: mission.orbit },
    { field: 'distance', label: t('Altitude'), value: mission.distance },
    {
      field: 'speed',
      label: t('Speed'),
      value: mission.speed,
      title: mission.speedTitle,
    },
    { field: 'ascent', label: t('Ascent path'), value: mission.ascent },
  ];
}

/** A layer whose filters live in its card (FIRMS): they show under its list. */
export const filtersInCard = (module) =>
  Boolean(module?.getRowControls?.()?.filtersInCard);

/**
 * A card's filters from its row controls. `thresholdActive`: the slider is
 * past its minimum; `optionActive`: an option past the first (the
 * unfiltered one, as FIRMS's "All") is chosen.
 */
export function cardFilter(controls) {
  const slider = controls?.slider;
  const segmented = controls?.segmented;
  const active = segmented?.options?.find((option) => option.active);
  const thresholdActive = Boolean(slider && slider.value > slider.min);
  const optionActive = Boolean(active && active !== segmented.options[0]);
  return { slider, segmented, active, thresholdActive, optionActive };
}

/** The fields an airspace card reads under its title, by layer. */
const AIRSPACE_LINES = {
  'drone-airspace': ['type', 'agency'],
  'us-tfr': ['type', 'status'],
  'drone-zones': ['type', 'status'],
};

/**
 * Airspace: its type and agency (or status) under the title, as its map label
 * reads, and those fields; null for any other card. (Its not-for-planning note comes
 * with the card as `usageNote`.)
 */
export function airspaceCardFields(card) {
  const fields = AIRSPACE_LINES[card?.layerId];
  if (!fields) return null;
  return {
    subtitle: fields
      .map((field) => cardFactText(card, field))
      .filter(Boolean)
      .join(' · '),
    fields,
  };
}

/** A Street Level photo as its card reads it (provider, date, heading, image type); null without a record. */
export function streetPhotoFields(record) {
  if (!record) return null;
  const at = record.capturedAt;
  const captured = Number.isFinite(at)
    ? formatDate(at, {
        year: 'numeric',
        month: 'short',
        ...(record.capturedAtPrecision === 'month' ? {} : { day: 'numeric' }),
        timeZone: 'UTC',
      })
    : '';
  const added = record.capturedAtSource === 'added';
  const dateLabel = added ? t('Added') : t('Captured');
  return {
    providerId: record.providerId || '',
    provider: record.provider ? translateKnown(record.provider) : '',
    captured,
    dateLabel,
    sourceDate:
      captured && added
        ? t('{state}: {time}', { state: dateLabel, time: captured })
        : captured,
    heading: Number.isFinite(record.headingDeg)
      ? `${formatNumber(roundHeadingDegrees(record.headingDeg))}° ${t(compassName(record.headingDeg))}`
      : '',
    type: record.pano ? t('360° panorama') : t('Flat photo'),
  };
}

/** The facts a Street Level photo's card lists. */
export function streetPhotoFacts(found) {
  if (!found) return [];
  return [
    { label: t('Provider'), value: found.provider },
    { label: found.dateLabel, value: found.captured },
    { label: t('Heading'), value: found.heading },
    { label: t('Image type'), value: found.type },
  ].filter((fact) => fact.value);
}

/** The record fields those facts are read from. */
export const STREET_PHOTO_FIELDS = [
  'providerId',
  'provider',
  'capturedAt',
  'capturedAtSource',
  'capturedAtPrecision',
  'headingDeg',
  'pano',
];
