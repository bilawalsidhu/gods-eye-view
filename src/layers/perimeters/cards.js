/** Card model for one selected fire-perimeter incident. Pure — no Cesium types. */
import { formatDate, formatNumber, t, tn } from '../../i18n/index.js';
import { formatAge } from '../../data/ageFormat.js';
import { INFONA_ESTIMATE_COLOR } from './records.js';

export const PERIMETER_OVERLAY_SOURCE_ID = 'fire-perimeters';
/** The overlay source of the fires' name labels at middle zoom. */
export const PERIMETER_LABEL_SOURCE_ID = 'fire-perimeter-labels';
/** A fire's name label's entry id: this, then the fire's id. */
export const PERIMETER_LABEL_ID_PREFIX = 'fire-perimeter-label:';

/** A longer fire name ends in an ellipsis on its map label. */
const LABEL_NAME_MAX = 60;

/** CSS accent for a perimeter card by containment progress. */
function containmentAccent(containedPct) {
  if (!Number.isFinite(containedPct) || containedPct <= 0) return '#ff3b30';
  if (containedPct < 50) return '#ff7a00';
  if (containedPct < 100) return '#ffb300';
  return '#8bc34a';
}

/**
 * Compact USD in the UI language: en "$85K / $4.2M / $1.3B", ru "4,2 млн $",
 * es "4,2 M$". Null under $1,000.
 */
function formatCost(dollars) {
  if (!Number.isFinite(dollars) || dollars < 1000) return null;
  const units = [1e3, 1e6, 1e9];
  let index = 0;
  for (let i = units.length - 1; i >= 0; i--) {
    if (dollars >= units[i]) {
      index = i;
      break;
    }
  }
  // 999,500 must promote to $1M, never render as $1000K.
  if (dollars >= units[index] * 999.5 && index < units.length - 1) index++;
  const value = dollars / units[index];
  const amount = formatNumber(
    value >= 10 ? Math.round(value) : Math.round(value * 10) / 10,
  );
  if (index === 0) return t('${amount}K', { amount });
  if (index === 1) return t('${amount}M', { amount });
  return t('${amount}B', { amount });
}

/** WFIGS attr_FireCause values in the UI language; others as sent. */
function causeLabel(cause) {
  switch (cause) {
    case 'Human':
      return t('Human', { context: 'fire cause' });
    case 'Natural':
      return t('Natural', { context: 'fire cause' });
    case 'Undetermined':
      return t('Undetermined', { context: 'fire cause' });
    case 'Unknown':
      return t('Unknown', { context: 'fire cause' });
    default:
      return cause;
  }
}

/** WFIGS attr_FireBehaviorGeneral values in the UI language; others as sent. */
function behaviorLabel(behavior) {
  switch (behavior) {
    case 'Minimal':
      return t('Minimal', { context: 'fire behavior' });
    case 'Moderate':
      return t('Moderate', { context: 'fire behavior' });
    case 'Active':
      return t('Active', { context: 'fire behavior' });
    case 'Extreme':
      return t('Extreme', { context: 'fire behavior' });
    default:
      return behavior;
  }
}

/**
 * WFIGS attr_IncidentComplexityLevel ("Type 1 Incident" … "Type 5 Incident")
 * in the UI language; other values as sent.
 */
function complexityLabel(complexity) {
  const match = /^Type ([1-5]) Incident$/.exec(complexity);
  return match ? t('Type {level} Incident', { level: match[1] }) : complexity;
}

/** WFIGS complex names arrive ALL-CAPS; render them in title case. */
export function titleCase(name) {
  return (
    String(name)
      .toLowerCase()
      // A letter not after a letter, mark or digit starts a word (Piñon,
      // O'Brien, Smith-Jones); \b is ASCII only.
      .replace(/(?<![\p{L}\p{M}\p{N}])\p{L}/gu, (letter) =>
        letter.toUpperCase(),
      )
  );
}

/** A fire's size in the UI language: "512 ac". */
export function acresText(value) {
  const acres = value < 1 ? Math.round(value * 100) / 100 : Math.round(value);
  return tn(acres, '{acres} ac', '{acres} ac', { acres: formatNumber(acres) });
}

/**
 * A fire's name label, "name · acres", standing `gapPx` above its anchor
 * (clear of its marker) and shown between the eye distances `range`
 * (metres); a click on it selects the fire. Bigger fires win collisions.
 * @param {Object} row - Snapshot fire.
 * @param {{gapPx: number, range: number[]}} options
 * @returns {Object} World-overlay entry without `position`.
 */
export function buildFireLabel(row, { gapPx, range }) {
  const estimate = row.geometryKind === 'estimated-active-fire-area';
  const full = row.name || t('Unnamed incident');
  const chars = [...full];
  const name =
    chars.length > LABEL_NAME_MAX
      ? chars.slice(0, LABEL_NAME_MAX - 1).join('') + '…'
      : full;
  return {
    id: `${PERIMETER_LABEL_ID_PREFIX}${row.id}`,
    variant: 'label',
    title: estimate
      ? t('FIRE ESTIMATE · {name}', { name })
      : Number.isFinite(row.acres)
        ? `${name} · ${acresText(row.acres)}`
        : name,
    details: [],
    accent: estimate
      ? INFONA_ESTIMATE_COLOR
      : containmentAccent(row.containedPct),
    priority: Number.isFinite(row.acres) ? row.acres : 0,
    interactive: true,
    accessibilityLabel: t('Select fire {name}', { name }),
    minDistance: range[0],
    maxDistance: range[1],
    gapPx,
    verticalOnly: true,
    placement: 'above',
    stateless: true,
  };
}

/**
 * Build the overlay-host entry for one selected incident. The caller supplies
 * `position` (Cartesian) separately — this model stays JSON-safe for tests.
 * @param {Object} row - A snapshot fire (see records.js).
 * @param {number} nowMs - The moment shown, epoch milliseconds: the snapshot's
 *   `at`, or now.
 * @param {{link: ?string}} [extras] - Optional InciWeb page for this incident.
 * @returns {Object} World-overlay entry without `position`.
 */
export function buildIncidentCard(row, nowMs, { link = null } = {}) {
  if (row.geometryKind === 'estimated-active-fire-area') {
    return {
      id: `fire-perimeter-card:${row.id}`,
      selected: true,
      interactive: false,
      title: t('FIRE ESTIMATE · {name}', { name: row.name || 'Paraguay' }),
      details: [
        Number.isFinite(row.hectares)
          ? t('{area} ha estimated', {
              area: formatNumber(row.hectares, { maximumFractionDigits: 2 }),
            })
          : t('Estimated area unknown'),
        [row.district, row.department, 'Paraguay'].filter(Boolean).join(' · '),
        t('INFONA · grouped thermal detections'),
        row.reportTime != null
          ? t('Report date: {date}', {
              date: formatDate(row.reportTime, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                timeZone: 'UTC',
              }),
            })
          : t('Report date unavailable'),
      ],
      accent: INFONA_ESTIMATE_COLOR,
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 15,
      verticalOnly: true,
      placement: 'above',
    };
  }
  // The row keeps WFIGS values as sent (AI tools read them); the card translates
  // the known cause, behavior and complexity values and the wording around them.
  const facts = [];
  if (Number.isFinite(row.acres)) facts.push(acresText(row.acres));
  facts.push(
    Number.isFinite(row.containedPct)
      ? t('{percent}% contained', { percent: Math.round(row.containedPct) })
      : t('containment unknown'),
  );
  if (row.state) facts.push(row.state);
  else if (row.category) facts.push(row.category);

  const situation = [];
  if (row.cause)
    situation.push(t('{cause} cause', { cause: causeLabel(row.cause) }));
  if (row.behavior) situation.push(behaviorLabel(row.behavior));
  if (row.complexity) situation.push(complexityLabel(row.complexity));

  const response = [];
  if (Number.isFinite(row.personnel)) {
    const personnel = Math.round(row.personnel);
    response.push(
      tn(personnel, '{personnel} personnel', '{personnel} personnel', {
        personnel: formatNumber(personnel),
      }),
    );
  }
  if (row.county) response.push(t('{county} County', { county: row.county }));
  if (Number.isFinite(row.costToDate)) {
    const cost = formatCost(row.costToDate);
    if (cost) response.push(t('{cost} to date', { cost }));
  }

  const ago = (time) => (time == null ? null : formatAge(nowMs - time));
  const growth = ago(row.lastGrowthTime);
  const lastGrowth = growth
    ? t('last growth {age} ago', { age: growth })
    : null;

  const ages = [];
  const discovered = ago(row.discoveredTime);
  if (discovered) ages.push(t('discovered {age} ago', { age: discovered }));
  const updated = ago(row.updatedTime);
  if (updated) ages.push(t('updated {age} ago', { age: updated }));

  const details = [facts.join(' · ')];
  if (row.complexName)
    details.push(
      t('part of {complex}', { complex: titleCase(row.complexName) }),
    );
  if (situation.length) details.push(situation.join(' · '));
  if (response.length) details.push(response.join(' · '));
  if (lastGrowth) details.push(lastGrowth);
  if (ages.length) details.push(ages.join(' · '));
  if (link) details.push(t('InciWeb ↗ · click card to open'));

  const title = t('FIRE · {name}', {
    name: row.name || t('Unnamed incident'),
  });
  return {
    id: `fire-perimeter-card:${row.id}`,
    // `selected` picks the paint lane and collision protection; an explicit
    // paintLane would override it in the host's lane resolver.
    selected: true,
    // Only a linked card is clickable — the overlay host registers hit
    // rectangles solely for interactive entries.
    interactive: Boolean(link),
    ...(link
      ? { accessibilityLabel: t('Open {title} on InciWeb', { title }) }
      : undefined),
    title,
    details,
    accent: containmentAccent(row.containedPct),
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
