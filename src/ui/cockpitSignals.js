/** The Cockpit signal rows: which contacts and statuses they show, and their selection. */
import { t, tn } from '../i18n/index.js';
import { formatCockpitDistance } from './cockpitPresentation.js';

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
          // Vessel and orbital rows name their own action.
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
  key.startsWith('vessel:') ||
  ['input-status', 'feed-status', 'context-status'].includes(key);

/**
 * Take off every row a Contacts snapshot or nearby ring built. Rows the
 * session made independently, such as TRACK ACQUIRED, stay.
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

/** Adapt a legacy Contacts snapshot into the normalized payload shape. */
function normalizeLegacySnapshot(controller, snapshot, unknownCount, partial) {
  const contacts = [];
  for (const cohort of snapshot?.cohorts || []) {
    if (!['flights', 'military'].includes(cohort.id)) continue;
    for (const item of cohort.nearest || []) {
      const id = item.icao24 || item.id;
      if (!id) continue;
      contacts.push({
        layerId: cohort.id,
        id: String(id),
        label:
          typeof controller.services?.formatAwarenessLabel === 'function'
            ? controller.services.formatAwarenessLabel(item)
            : String(item.callsign || item.id || id),
        distanceM: item.distanceM ?? Infinity,
      });
    }
  }
  contacts.sort(
    (a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity),
  );
  return {
    domain: 'aircraft',
    subject: snapshot?.subject || null,
    contacts,
    unknownCount: unknownCount || 0,
    unknownSources: (snapshot?.cohorts || [])
      .filter((cohort) => cohort.count === null)
      .map((cohort) => cohort.source)
      .filter(Boolean),
    partial,
    evaluatedAt: snapshot?.evaluatedAt ?? Date.now(),
  };
}

/**
 * Rebuild the Live Signals rows from a normalized nearby payload
 * `{ domain, subject, contacts, unknownCount, unknownSources, partial, evaluatedAt }`.
 * Aircraft rows keep the clickable `flight:<layer>:<id>` shape whether
 * Contacts is on or off; vessel rows use `vessel:<id>` with bearing & NM.
 */
export function updateCockpitSignals(
  input,
  legacyUnknownCount = 0,
  legacyPartial = null,
) {
  if (!input) return;
  const data = Array.isArray(input.contacts)
    ? input
    : normalizeLegacySnapshot(this, input, legacyUnknownCount, legacyPartial);

  const previous = new Map(this.signalItems.map((item) => [item.key, item]));
  const domain = data.domain || 'aircraft';
  const evaluatedAt = Number.isFinite(data.evaluatedAt)
    ? data.evaluatedAt
    : Date.now();
  const unknownCount = data.unknownCount || 0;
  const partialPicture = data.partial || null;

  if (domain === 'vessel') {
    const rows = [];
    const track = this.signalItems.find((item) => item.key === 'track');
    if (track) rows.push(track);
    for (const contact of data.contacts) {
      if (rows.length >= 5) break;
      const name = String(contact.label || contact.id);
      const detailParts = [
        t('VESSEL'),
        contact.bearingText || t('BRG —'),
        contact.distanceText || '—',
      ];
      rows.push({
        key: `vessel:${contact.id}`,
        tone: 'nearby',
        title: name,
        detail: detailParts.join(' · '),
        target: {
          layerId: 'ais-live-vessels',
          id: String(contact.id),
          label: t('Ride {name}', { name }),
        },
        timestamp:
          previous.get(`vessel:${contact.id}`)?.timestamp || evaluatedAt,
      });
    }
    this.signalItems = rows.slice(0, 5);
    this.signalSignatures.clear();
    this.publishCockpitSignals();
    return;
  }

  // Aircraft rows: ridden flight (CURRENT) + nearby flights in ring order.
  const rows = [];
  const subject = data.subject;
  if (['flights', 'military'].includes(subject?.layerId) && subject?.id) {
    rows.push({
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
    });
  }
  for (const contact of data.contacts) {
    if (!['flights', 'military'].includes(contact.layerId) || !contact.id)
      continue;
    rows.push({
      key: `flight:${contact.layerId}:${contact.id}`,
      tone: contact.layerId === 'military' ? 'nearby military' : 'nearby',
      title: contact.label || contact.id,
      detail: t('{aircraftClass} · {distance}', {
        aircraftClass:
          contact.layerId === 'military'
            ? t('MILITARY FLIGHT')
            : t('COMMERCIAL FLIGHT'),
        distance: Number.isFinite(contact.distanceM)
          ? formatCockpitDistance(contact.distanceM)
          : t('DISTANCE UNKNOWN'),
      }),
      target: { layerId: contact.layerId, id: String(contact.id) },
    });
  }

  const reserved = partialPicture ? 1 : 0;
  const nextItems = rows.slice(0, 5 - reserved).map((item) => ({
    ...item,
    timestamp: previous.get(item.key)?.timestamp || evaluatedAt,
  }));

  if (unknownCount) {
    const sources = (data.unknownSources || []).join(' · ');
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
        timestamp: previous.get('input-status')?.timestamp || evaluatedAt,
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
      timestamp: previous.get('feed-status')?.timestamp || evaluatedAt,
    });
  }
  this.signalItems = nextItems;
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
  const layerId = target.dataset.signalLayer;
  const id = target.dataset.signalId;
  // In orbit the rows are sites and satellites (cockpitOrbitalSignals.js).
  if (this.handleOrbitalSignalClick?.(layerId, id)) return;
  if (typeof this.rideNearby === 'function') {
    this.rideNearby(layerId, id, { origin: 'user' });
    return;
  }
  this.services.militaryAwarenessLayer?.focusTarget?.(layerId, id, {
    origin: 'user',
  });
}
