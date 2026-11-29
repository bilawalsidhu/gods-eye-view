/** The Cockpit signal rows: which contacts and statuses they show, and their selection. */
import { AIRCRAFT_CLASS_LABELS } from '../data/aircraftClass.js';
import { formatNumber, t, tn } from '../i18n/index.js';
import {
  cockpitUnitCase,
  formatCockpitDistance,
} from './cockpitPresentation.js';
import { formatQuantity } from './unitLabels.js';

/** The most rows Live Signals shows. */
const SIGNAL_ROWS = 5;

/**
 * Publish the signal rows. A row's key includes its action target, so a
 * reused status key never turns a focused flight button into a different
 * selection; repeats of a key are numbered so each keeps its own row.
 */
export function publishCockpitSignals() {
  const seen = new Map();
  this.publishSignals(
    this.signalItems.map((item) => {
      const identity = JSON.stringify([
        item.key,
        Boolean(item.target),
        item.target?.layerId || '',
        String(item.target?.id ?? ''),
      ]);
      const repeat = seen.get(identity) ?? 0;
      seen.set(identity, repeat + 1);
      return {
        key: repeat ? `${identity}#${repeat}` : identity,
        className: item.target ? `${item.tone} actionable` : item.tone,
        time: new Date(item.timestamp).toISOString().slice(11, 19) + 'Z',
        title: item.title,
        detail: item.detail,
        target: item.target && {
          layerId: item.target.layerId,
          id: item.target.id,
          // Orbit's site and satellite rows name their own action.
          label:
            item.target.label ??
            t('Select flight {title}', { title: item.title }),
        },
      };
    }),
  );
  this.scheduleContextLayout();
}

/**
 * Log a signal as the newest row, unless its key last said the same.
 * @param {{inPlace?: boolean}} [options] `inPlace`: a status row, such as a
 *   provider's, that changes where it stands rather than log a new row, so a
 *   changing ETA never pushes a steady warning off the list; it keeps its
 *   time while it stays listed, and one pushed off comes back as the newest
 *   row.
 */
export function pushCockpitSignal(
  key,
  tone,
  title,
  detail,
  target = null,
  { inPlace = false } = {},
) {
  if (!title || !detail) return;
  // JSON, not a joined string, so a separator inside a title or detail cannot
  // make two rows match. An in-place row also changes with its tone alone.
  const signature = JSON.stringify([
    title,
    detail,
    target?.layerId || '',
    target?.id || '',
    inPlace ? tone : '',
  ]);
  // A locale change words the signal again where it stands.
  const shown =
    this.rewordingSignals || inPlace
      ? this.signalItems.find((item) => item.key === key)
      : null;
  if (this.signalSignatures.get(key) === signature && (!inPlace || shown))
    return;
  this.signalSignatures.set(key, signature);
  if (shown) {
    Object.assign(shown, { tone, title, detail });
    this.publishCockpitSignals();
    return;
  }
  this.signalItems.unshift({
    key,
    tone,
    title,
    detail,
    target,
    timestamp: Date.now(),
  });
  this.signalItems = this.signalItems.slice(0, 5);
  this.publishCockpitSignals();
}

/**
 * Take a status row off the list, as when the feed it warned about is back.
 * @param {string} key The row's key.
 */
export function dropCockpitSignal(key) {
  this.signalSignatures.delete(key);
  const kept = this.signalItems.filter((item) => item.key !== key);
  if (kept.length === this.signalItems.length) return;
  this.signalItems = kept;
  this.publishCockpitSignals();
}

/** Whether a row is one a Contacts snapshot builds, with its status rows. */
const isContextSnapshotRow = (key) =>
  key.startsWith('flight:') ||
  ['input-status', 'feed-status', 'context-status'].includes(key);

/**
 * Take off every row a Contacts snapshot built, as when Contacts goes off:
 * its contacts, distances and CURRENT would otherwise read as live. Rows the
 * session made without Contacts, such as TRACK ACQUIRED, stay.
 */
export function dropContextSnapshotSignals() {
  for (const key of [...this.signalSignatures.keys()])
    if (isContextSnapshotRow(key)) this.signalSignatures.delete(key);
  const kept = this.signalItems.filter(
    (item) => !isContextSnapshotRow(item.key),
  );
  if (kept.length === this.signalItems.length) return;
  this.signalItems = kept;
  this.publishCockpitSignals();
}

/**
 * Rebuild the rows from a Contacts snapshot: the nearest flights, a row for
 * unknown inputs and, first, a row naming an air feed that is off.
 * @param {object} snapshot `militaryAwareness.getContextSnapshot()` result.
 * @param {number} unknownCount Cohorts whose count is unknown.
 * @param {?{title: string, detail: string}} [partialPicture] The feed-off
 *   row (see `readPartialPicture`), or null with every air feed on.
 */
export function updateCockpitSignals(
  snapshot,
  unknownCount,
  partialPicture = null,
) {
  const previous = new Map(this.signalItems.map((item) => [item.key, item]));
  const contacts = [];
  const subject = snapshot.subject;
  if (['flights', 'military'].includes(subject?.layerId) && subject?.id) {
    contacts.push({
      key: `flight:${subject.layerId}:${subject.id}`,
      tone: 'track',
      title: subject.label || subject.id,
      detail: t('{aircraftClass} · CURRENT', {
        aircraftClass:
          subject.layerId === 'military'
            ? t('MILITARY FLIGHT')
            : t('COMMERCIAL FLIGHT'),
      }),
      target: { layerId: subject.layerId, id: String(subject.id) },
      distanceM: -1,
    });
  }
  for (const cohort of snapshot.cohorts) {
    if (!['flights', 'military'].includes(cohort.id)) continue;
    for (const item of cohort.nearest) {
      const id = item.icao24 || item.id;
      if (!id) continue;
      contacts.push({
        key: `flight:${cohort.id}:${id}`,
        tone: cohort.id === 'military' ? 'nearby military' : 'nearby',
        // `id` above is IDENTITY (the ICAO hex). Display must not reuse it:
        // the row's own `id` already carries the layer's label convention
        // (callsign → registration → hex), so a callsign-less enriched
        // contact reads as its registration here too. Same helper the
        // Context panel's nearest list uses.
        title: this.services.formatAwarenessLabel(item),
        detail: t('{aircraftClass} · {distance}', {
          aircraftClass:
            cohort.id === 'military'
              ? t('MILITARY FLIGHT')
              : t('COMMERCIAL FLIGHT'),
          distance: Number.isFinite(item.distanceM)
            ? formatCockpitDistance(item.distanceM)
            : t('DISTANCE UNKNOWN'),
        }),
        target: { layerId: cohort.id, id: String(id) },
        distanceM: item.distanceM ?? Infinity,
      });
    }
  }
  contacts.sort((a, b) => a.distanceM - b.distanceM);
  // A feed-off row leads, so the list never reads as the whole picture.
  const reserved = partialPicture ? 1 : 0;
  const nextItems = contacts.slice(0, 5 - reserved).map((item) => ({
    ...item,
    timestamp:
      previous.get(item.key)?.timestamp || snapshot.evaluatedAt || Date.now(),
  }));
  if (unknownCount) {
    const sources = snapshot.cohorts
      .filter((cohort) => cohort.count === null)
      .map((cohort) => cohort.source)
      .join(' · ');
    nextItems.splice(
      4 - reserved,
      Math.max(0, nextItems.length - 4 + reserved),
      {
        key: 'input-status',
        tone: 'warning',
        title: tn(
          unknownCount,
          '{count} INPUT UNKNOWN',
          '{count} INPUTS UNKNOWN',
        ),
        detail: sources || t('SOURCE STATUS UNAVAILABLE'),
        target: null,
        timestamp:
          previous.get('input-status')?.timestamp ||
          snapshot.evaluatedAt ||
          Date.now(),
      },
    );
  }
  if (partialPicture) {
    nextItems.unshift({
      key: 'feed-status',
      tone: 'warning',
      title: partialPicture.title,
      detail: partialPicture.detail,
      target: null,
      timestamp:
        previous.get('feed-status')?.timestamp ||
        snapshot.evaluatedAt ||
        Date.now(),
    });
  }
  this.signalItems = nextItems;
  this.signalSignatures.clear();
  this.publishCockpitSignals();
}

/**
 * Rebuild the bridge's rows from its radar: TRACK ACQUIRED first, then the
 * nearest contacts on the scope (name, type, distance), then, while there is
 * room, the notice that contact navigation stays off. The contact rows are
 * read-only: they carry no target, so a click selects nothing and the
 * bridge stays with its ship. Published only when a row changed.
 * @param {Array<{id: string, name: string, distanceNm: number,
 *   typeLabel?: string}>} contacts The radar's contacts, nearest first.
 */
export function updateBridgeSignals(contacts) {
  const previous = new Map(this.signalItems.map((item) => [item.key, item]));
  const rows = [];
  const track = previous.get('track');
  if (track) rows.push(track);
  for (const contact of contacts ?? []) {
    if (rows.length >= SIGNAL_ROWS) break;
    const nm = contact.distanceNm;
    rows.push({
      key: `vessel:${contact.id}`,
      tone: 'nearby',
      title: contact.name,
      detail: [
        contact.typeLabel || t('VESSEL'),
        tn(nm, '{range} NM', '{range} NM', {
          range: formatNumber(nm, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        }),
      ].join(' · '),
      target: null,
    });
  }
  if (rows.length < SIGNAL_ROWS)
    rows.push({
      key: 'context-status',
      tone: 'info',
      title: t('CONTACT NAVIGATION OFF'),
      detail: t('THE BRIDGE STAYS WITH THE SELECTED VESSEL'),
      target: null,
    });
  const unchanged =
    rows.length === this.signalItems.length &&
    rows.every((row, index) => {
      const shown = this.signalItems[index];
      return (
        shown.key === row.key &&
        shown.title === row.title &&
        shown.detail === row.detail
      );
    });
  if (unchanged) return;
  const now = Date.now();
  this.signalItems = rows.map((row) =>
    row === track
      ? row
      : { ...row, timestamp: previous.get(row.key)?.timestamp ?? now },
  );
  this.signalSignatures.clear();
  this.publishCockpitSignals();
}

const FEET_PER_METRE = 3.28084;

/**
 * A nearby aircraft's height against the ridden one's, in feet to the
 * nearest hundred: "+1200 FT", "-800 FT"; null when either is unknown.
 * @param {{altitudeM?: ?number, altitudeFt?: ?number}} item A `getNearby` row.
 * @param {?number} ownAltitudeFt The altitude the HUD reads out.
 */
function relativeAltitude(item, ownAltitudeFt) {
  const altitudeFt = Number.isFinite(item.altitudeFt)
    ? item.altitudeFt
    : Number.isFinite(item.altitudeM)
      ? item.altitudeM * FEET_PER_METRE
      : null;
  if (altitudeFt === null || !Number.isFinite(ownAltitudeFt)) return null;
  const deltaFt = Math.round((altitudeFt - ownAltitudeFt) / 100) * 100;
  return cockpitUnitCase(
    formatQuantity(deltaFt, 'ft', { signDisplay: 'exceptZero' }),
  );
}

/**
 * Rebuild an aircraft cockpit's rows without Global Context: a row naming
 * an air feed that is off first, so the list never reads as the whole
 * picture, then TRACK ACQUIRED, then the nearest aircraft the flight layers
 * already hold (name, type, distance, height against ours). Like the
 * bridge's ship rows they are read-only: no target, so a click selects
 * nothing. Published only when a row changed.
 * @param {Array<{layerId: string, item: object}>} contacts Nearest first,
 *   the ridden aircraft left out (`readNearbyAircraft`).
 * @param {?{title: string, detail: string}} [partialPicture] The feed-off
 *   row (see `readPartialPicture`), or null with every air feed on.
 * @param {?number} [ownAltitudeFt] The ridden aircraft's altitude as the
 *   HUD reads it out.
 */
export function updateNearbyAircraftSignals(
  contacts,
  partialPicture = null,
  ownAltitudeFt = null,
) {
  const previous = new Map(this.signalItems.map((item) => [item.key, item]));
  const rows = [];
  if (partialPicture)
    rows.push({
      key: 'feed-status',
      tone: 'warning',
      title: partialPicture.title,
      detail: partialPicture.detail,
      target: null,
    });
  const track = previous.get('track');
  if (track) rows.push(track);
  for (const { layerId, item } of contacts ?? []) {
    if (rows.length >= SIGNAL_ROWS) break;
    const military = layerId === 'military';
    const classLabel = AIRCRAFT_CLASS_LABELS[item.aircraftClass];
    const type = military
      ? item.type || t('MILITARY FLIGHT')
      : classLabel
        ? t(classLabel).toUpperCase()
        : t('COMMERCIAL FLIGHT');
    const height = relativeAltitude(item, ownAltitudeFt);
    rows.push({
      key: `aircraft:${layerId}:${item.icao24}`,
      tone: military ? 'nearby military' : 'nearby',
      title: item.callsign || item.id || item.icao24,
      detail: [
        type,
        Number.isFinite(item.distance)
          ? formatCockpitDistance(item.distance)
          : t('DISTANCE UNKNOWN'),
        ...(height ? [height] : []),
      ].join(' · '),
      target: null,
    });
  }
  const unchanged =
    rows.length === this.signalItems.length &&
    rows.every((row, index) => {
      const shown = this.signalItems[index];
      return (
        shown.key === row.key &&
        shown.title === row.title &&
        shown.detail === row.detail
      );
    });
  if (unchanged) return;
  const now = Date.now();
  this.signalItems = rows.map((row) =>
    row === track
      ? row
      : { ...row, timestamp: previous.get(row.key)?.timestamp ?? now },
  );
  this.signalSignatures.clear();
  this.publishCockpitSignals();
}

export function handleSignalClick(event) {
  if (this.destroyed) return;
  const target = event.target.closest(
    'button[data-signal-layer][data-signal-id]',
  );
  if (!target) return;
  event.preventDefault();
  // In orbit the rows are sites and satellites (cockpitOrbitalSignals.js).
  if (
    this.handleOrbitalSignalClick?.(
      target.dataset.signalLayer,
      target.dataset.signalId,
    )
  )
    return;
  this.services.militaryAwarenessLayer.focusTarget?.(
    target.dataset.signalLayer,
    target.dataset.signalId,
    { origin: 'user' },
  );
}
