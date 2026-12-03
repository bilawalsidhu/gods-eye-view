import { formatDate, formatNumber, t } from '../i18n/index.js';
import { flagEmoji } from '../data/aircraftCountry.js';
import { compassName } from './spotConditions.js';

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

export function cardFilter(controls) {
  const slider = controls?.slider;
  const segmented = controls?.segmented;
  const active = segmented?.options?.find((option) => option.active);
  const thresholdActive = Boolean(slider && slider.value > slider.min);
  return { slider, segmented, active, thresholdActive };
}
