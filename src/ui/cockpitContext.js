/** Contact readouts and nearby-signal presentation for the Cockpit controller. */
import { installationDisplayName } from '../layers/installations/classLabel.js';
import { fromDegrees, toLonLatH } from '../geo/index.js';
import { formatNumber, t, tn } from '../i18n/index.js';
import { sourceLabel, sourceStatusLabel } from './layerNames.js';
import { sourceAgeText } from './dataAge.js';
import { unitLabel } from './unitLabels.js';
import { createContextState } from './cockpitContextState.js';
import { METRES_PER_MILE, usesImperial } from '../units.js';
import {
  bearingBetweenCoordinates,
  formatCockpitContextScope,
  relativeBearing,
  resolveCockpitContextReadout,
} from '../cockpitMath.js';
import {
  cockpitUnitCase,
  formatCockpitDistance,
} from './cockpitPresentation.js';

/** The Contacts subject as the UI names it: a mapped site in the UI language. */
const subjectName = (subject) =>
  installationDisplayName({
    name: subject.label,
    originalName: subject.originalName,
    localNames: subject.localNames,
  });

/** The Context scope line in the active language (see cockpitMath.js). */
const LOCALIZED_CONTEXT_SCOPE = Object.freeze({
  window: ({ label, radiusKm }) =>
    t('{label} · {radius} AIR/SEA WINDOW', {
      label,
      // Miles in the imperial system (src/units.js).
      radius: usesImperial()
        ? `${radiusKm === null ? '—' : formatNumber(Math.round((radiusKm * 1000) / METRES_PER_MILE))}\u00a0${cockpitUnitCase(unitLabel('mi'))}`
        : `${radiusKm === null ? '—' : formatNumber(radiusKm)}\u00a0${cockpitUnitCase(unitLabel('km'))}`,
    }),
  installations: ({ scope, coverage }) =>
    t('{scope} · INSTALLATIONS {coverage}', { scope, coverage }),
});

/**
 * Which air feed the aircraft Cockpit's surrounding picture is missing. Entry
 * needs only the ridden aircraft's own layer, so the other one may be off;
 * the panels then say the picture is partial rather than present it as
 * complete. Null with both feeds on, or when the owner cannot tell.
 * @returns {?{title: string, detail: string}}
 */
export function readPartialPicture() {
  const isLayerEnabled = this.services.isLayerEnabled;
  if (typeof isLayerEnabled !== 'function') return null;
  const militaryOff = !isLayerEnabled('military');
  const flightsOff = !isLayerEnabled('flights');
  if (!militaryOff && !flightsOff) return null;
  return {
    title: militaryOff
      ? t('MILITARY FEED OFF · PARTIAL PICTURE')
      : t('FLIGHTS FEED OFF · PARTIAL PICTURE'),
    detail: t('NEARBY AIRCRAFT INCOMPLETE · NOT AN ALL-CLEAR'),
  };
}

/** Hand a fresh copy of the Contact card to the view. */
export function publishContextView() {
  const view = this.contextView;
  this.publishContext({
    ...view,
    cohorts: Object.fromEntries(
      Object.entries(view.cohorts).map(([id, cohort]) => [id, { ...cohort }]),
    ),
    nearest: { ...view.nearest },
    distance: { ...view.distance },
    direction: { ...view.direction },
  });
}

/** Show or hide the Contact card; the HUD marks it with `context-active`. */
export function showContextCard(visible) {
  if (this.presence.context === visible) return;
  this.presence.context = visible;
  this.publishPresenceView();
}

const AIRLINE_MIN_ROWS = 3;
const AIRLINE_ROWS = 5;

function canListAirlines(info) {
  return (
    info?.layerId === 'flights' &&
    Boolean(this.services.isLayerEnabled?.('flights')) &&
    typeof this.services.flightsLayer?.getNearby === 'function' &&
    Number.isFinite(info.latitude) &&
    Number.isFinite(info.longitude)
  );
}

/** Every loaded passenger flight, nearest first, the ridden one included
 * (Previous needs it eligible). Called only after canListAirlines. */
function readEligibleAirlines(info) {
  // Measure from the ridden aircraft's drawn position to the others.
  const heightM = Number.isFinite(info.renderAltitudeM)
    ? info.renderAltitudeM
    : info.altitudeM || 0;
  const position = fromDegrees(info.longitude, info.latitude, heightM);
  return this.services.flightsLayer.getNearby(position, Infinity, Infinity, {
    passengerOnly: true,
    includeHidden: true,
  });
}

export function updateContext(info, heading) {
  if (!this.context) return;
  const view = this.contextView;
  const snapshot =
    this.services.militaryAwarenessLayer.getContextSnapshot?.() || null;
  const trackedId = info.icao24 || info.id;
  const readout = resolveCockpitContextReadout({ snapshot, info });
  const partial = readPartialPicture.call(this);
  if (!readout.visible) {
    // Retire the previous snapshot's signals and readouts when the feed stops.
    if (this.contextLayoutStamp !== null) this.dropContextSnapshotSignals?.();
    // A military aircraft ridden from Live Flights is read as one from
    // Military Flights: no airline list.
    const militaryIcao = this.services.isMilitaryIcao ?? (() => false);
    const militaryFlight =
      info.layerId === 'military' ||
      (info.layerId === 'flights' && militaryIcao(trackedId));
    const ordinaryFlight = info.layerId === 'flights' && !militaryFlight;
    const showPanel = ordinaryFlight || militaryFlight;
    const previousSample = this.civilianContext;
    const now = performance.now();
    const radiusM = this.services.AWARENESS_RADIUS_M;
    const radiusKm = formatNumber(radiusM / 1000);
    const canRead = ordinaryFlight && canListAirlines.call(this, info);
    const state = canRead
      ? 'civilian'
      : militaryFlight
        ? 'contact-standby'
        : 'standby';
    const refresh =
      view.state !== state ||
      this.rewordingSignals ||
      (canRead &&
        (previousSample?.id !== trackedId ||
          now - (previousSample?.checkedAt ?? -Infinity) >= 2000));
    if (showPanel && refresh) {
      const eligibleRows = canRead ? readEligibleAirlines.call(this, info) : [];
      const all = eligibleRows.filter(({ icao24 }) => icao24 !== trackedId);
      const within = all.filter(({ distance }) => distance <= radiusM);
      const listed =
        within.length >= AIRLINE_MIN_ROWS
          ? within
          : all.slice(0, AIRLINE_MIN_ROWS);
      const rows = listed.slice(0, AIRLINE_ROWS);
      const eligible = new Set(eligibleRows.map(({ icao24 }) => icao24));
      const history =
        canRead && previousSample?.id === trackedId
          ? previousSample.history
          : [];
      // Next rides the nearest unvisited eligible flight at any distance.
      const nextId =
        all.find((row) => !history.includes(row.icao24))?.icao24 ?? null;
      Object.assign(view, createContextState(), {
        state,
        subject: canRead
          ? t('Within {n} km', { n: radiusKm })
          : militaryFlight
            ? t('Contact data unavailable')
            : t('CONTEXT STANDBY'),
        canPrevious: history.some((id) => id !== trackedId && eligible.has(id)),
        canNext: nextId !== null,
        weather: view.weather,
        airlineBeyondLabel: t('Beyond {n} km', {
          n: radiusKm,
        }),
        airlines: rows.map((row) => ({
          id: row.icao24,
          name: row.callsign,
          distance: formatCockpitDistance(row.distance),
          beyond: row.distance > radiusM,
        })),
      });
      this.civilianContext = canRead
        ? { id: trackedId, rows, nextId, history, eligible, checkedAt: now }
        : null;
      if (canRead) {
        this.pushCockpitSignal(
          'civilian-nearby',
          'info',
          t('Airline flights'),
          within.length
            ? t('Within {n} km', { n: radiusKm }) +
                ' · ' +
                formatNumber(within.length)
            : t('No nearby aircraft'),
          null,
          { inPlace: true },
        );
      } else if (ordinaryFlight || previousSample) {
        this.dropCockpitSignal?.('civilian-nearby');
      }
      this.publishContextView();
    }
    const wasVisible = this.presence.context;
    this.showContextCard(showPanel);
    if (showPanel && (!wasVisible || refresh)) this.scheduleContextLayout();
    this.contextLayoutStamp = null;
    if (canRead) this.dropCockpitSignal?.('context-status');
    else
      this.pushCockpitSignal(
        'context-status',
        'info',
        t('CONTEXT STANDBY'),
        t('ENABLE GLOBAL CONTEXT FOR PROXIMITY PINGS'),
      );
    if (partial)
      this.pushCockpitSignal(
        'feed-status',
        'warning',
        partial.title,
        partial.detail,
      );
    else this.dropCockpitSignal?.('feed-status');
    return;
  }

  this.civilianContext = null;
  this.dropCockpitSignal?.('civilian-nearby');
  this.showContextCard(true);
  const installationCoverage = snapshot.cohorts.find(
    (cohort) => cohort.id === 'military-installations',
  )?.coverage;
  view.subject = formatCockpitContextScope(
    subjectName(snapshot.subject) || trackedId,
    snapshot.radiusM,
    installationCoverage,
    LOCALIZED_CONTEXT_SCOPE,
  );
  // Navigation stays wired in every state — the operator must always be able
  // to step off the current contact from the panel that hosts the controls.
  view.canPrevious = Boolean(snapshot.navigation?.canPrevious);
  view.canNext = Boolean(snapshot.navigation?.canNext);

  if (readout.contactLost) {
    // The subject left its source. Every number below is measured against a
    // position that stopped updating, so hold the last rendered readout and
    // say so instead of re-deriving stale geometry as if it were live.
    const enteringLost = view.state !== 'lost';
    view.state = 'lost';
    view.uncertainty = t(
      'CONTACT LOST · LAST KNOWN READOUT · NOT AN ALL-CLEAR',
    );
    this.publishContextView();
    // The cue changes the footer's height; re-run layout once on the way in
    // rather than every frame the contact stays lost.
    if (enteringLost) this.scheduleContextLayout();
    this.pushCockpitSignal(
      'context-status',
      'warning',
      t('CONTACT LOST · {subject}', {
        subject:
          subjectName(snapshot.subject) || snapshot.subject.id || 'SUBJECT',
      }),
      t('SUBJECT LEFT ITS FEED · READOUT HOLDING LAST KNOWN'),
    );
    return;
  }

  let unknownCount = 0;
  const nearest = [];
  for (const cohort of snapshot.cohorts) {
    const shown = view.cohorts[cohort.id];
    if (shown) {
      shown.count = cohort.count === null ? '?' : String(cohort.count);
      shown.unknown = cohort.relationship === 'UNKNOWN';
      // The tile is narrow and cuts its end: data that stopped updating
      // leads with its age, so the age is what stays.
      shown.source =
        cohort.sourceStatus === 'stale'
          ? `${sourceAgeText(cohort.sourceDataAt, cohort.sourceAtMs) || t('Cached')} · ${sourceLabel(cohort.source)}`
          : sourceStatusLabel(cohort.source, cohort.sourceStatus);
    }
    if (cohort.count === null) unknownCount += 1;
    for (const item of cohort.nearest) nearest.push({ ...item, cohort });
  }
  nearest.sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
  const closest = nearest[0] || null;
  const closestLabel = this.services.formatAwarenessLabel(closest);
  const nearestLabel = closest
    ? t('{cohort} · {contact}', {
        cohort: closest.cohort.label.toUpperCase(),
        contact: closestLabel,
      })
    : t('NO AVAILABLE EXAMPLE');
  view.nearest = {
    label: nearestLabel,
    ariaLabel:
      closest && closestLabel === '—'
        ? t('{cohort}, Unavailable', { cohort: closest.cohort.label })
        : nearestLabel,
  };
  const distanceM = closest?.distanceM;
  const distance = Number.isFinite(distanceM)
    ? formatCockpitDistance(distanceM)
    : '—';
  view.distance = {
    text: distance,
    ariaLabel: Number.isFinite(distanceM) ? distance : t('Unavailable'),
  };

  // The arrow and BRG are nose-relative to the tracked aircraft. When the
  // subject is a vessel, an installation, or another aircraft, the rest of
  // this row is measured from that subject — so the aircraft-frame half is
  // dashed rather than presented alongside subject-frame distances as if the
  // two shared an origin.
  let relative = null;
  if (
    readout.aircraftRelative &&
    closest?.position &&
    Number.isFinite(info.latitude) &&
    Number.isFinite(info.longitude)
  ) {
    const at = toLonLatH(closest.position);
    const bearing = at
      ? bearingBetweenCoordinates(info.latitude, info.longitude, at.lat, at.lon)
      : null;
    relative = relativeBearing(bearing, heading);
  }
  view.direction = { angle: relative ?? 0, unknown: relative === null };
  if (relative === null) view.bearing = t('BRG —');
  else if (Math.abs(relative) < 8) view.bearing = t('AHEAD');
  else {
    view.bearing = t('{side} {angle}', {
      side: relative < 0 ? t('L') : t('R'),
      angle: `${String(Math.round(Math.abs(relative))).padStart(3, '0')}°`,
    });
  }
  // A feed that is off outranks unknown inputs: the picture is partial.
  view.uncertainty = partial
    ? partial.title
    : unknownCount
      ? tn(
          unknownCount,
          '{count} INPUT UNKNOWN · NOT AN ALL-CLEAR',
          '{count} INPUTS UNKNOWN · NOT AN ALL-CLEAR',
        )
      : t('AVAILABLE INPUTS CURRENT · NOT AN ALL-CLEAR');
  view.updated = Number.isFinite(snapshot.evaluatedAt)
    ? new Date(snapshot.evaluatedAt).toISOString().slice(11, 19) + 'Z'
    : '--:--:--Z';
  view.state = unknownCount || partial ? 'uncertain' : 'current';
  this.publishContextView();
  this.updateCockpitSignals(snapshot, unknownCount, partial);
  if (this.contextLayoutStamp !== snapshot.evaluatedAt) {
    this.contextLayoutStamp = snapshot.evaluatedAt;
    this.scheduleContextLayout();
  }
}
