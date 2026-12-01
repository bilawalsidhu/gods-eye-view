/** Contact readouts and nearby-signal presentation for the Cockpit controller. */
import { fromDegrees, toLonLatH } from '../geo/index.js';
import { formatNumber, t, tn } from '../i18n/index.js';
import { sourceStatusLabel } from './layerNames.js';
import { unitLabel } from './unitLabels.js';
import { createContextState } from './cockpitContextState.js';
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

/** The Context scope line in the active language (see cockpitMath.js). */
const LOCALIZED_CONTEXT_SCOPE = Object.freeze({
  window: ({ label, radiusKm }) =>
    t('{label} · {radius} AIR/SEA WINDOW', {
      label,
      radius: `${radiusKm === null ? '—' : formatNumber(radiusKm)}\u00a0${cockpitUnitCase(unitLabel('km'))}`,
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

/** The airline list's radius: the awareness window's, from the services. */
function airlineRadiusM(controller) {
  return controller.services.AWARENESS_RADIUS_M;
}
const AIRLINE_MIN_ROWS = 3;
const AIRLINE_ROWS = 5;

export function readNearbyAirlines(info) {
  if (
    info?.layerId !== 'flights' ||
    !this.services.isLayerEnabled?.('flights') ||
    !Number.isFinite(info.latitude) ||
    !Number.isFinite(info.longitude)
  )
    return null;
  const position = fromDegrees(
    info.longitude,
    info.latitude,
    info.altitudeM || 0,
  );
  const layer = this.services.flightsLayer;
  const options = { passengerOnly: true, includeHidden: true };
  const otherFlight = (row) => row.icao24 !== (info.icao24 || info.id);
  const nearby = layer
    ?.getNearby?.(position, airlineRadiusM(this), Infinity, options)
    ?.filter(otherFlight);
  if (!nearby || nearby.length >= AIRLINE_MIN_ROWS) return nearby ?? null;
  return (
    layer.getNearby(position, Infinity, AIRLINE_MIN_ROWS + 1, options) ?? []
  )
    .filter(otherFlight)
    .slice(0, AIRLINE_MIN_ROWS);
}

/**
 * Whether a loaded flight is still an eligible passenger flight, at any
 * distance from the ridden one; Previous may return there however far it is.
 */
export function airlineStillEligible(info, id) {
  if (!id || readNearbyAirlines.call(this, info) === null) return false;
  const position = fromDegrees(
    info.longitude,
    info.latitude,
    info.altitudeM || 0,
  );
  return (
    this.services.flightsLayer
      ?.getNearby?.(position, Infinity, Infinity, {
        passengerOnly: true,
        includeHidden: true,
      })
      ?.some((row) => row.icao24 === id) ?? false
  );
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
    const radiusM = airlineRadiusM(this);
    const radiusKm = formatNumber(radiusM / 1000);
    // Mirrors readNearbyAirlines' own guard without reading: the state and
    // refresh are decided on every update, the airlines only on a refresh.
    const canRead =
      ordinaryFlight &&
      this.services.isLayerEnabled?.('flights') &&
      typeof this.services.flightsLayer?.getNearby === 'function' &&
      Number.isFinite(info.latitude) &&
      Number.isFinite(info.longitude);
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
      const available = canRead
        ? (readNearbyAirlines.call(this, info) ?? [])
        : [];
      const rows = available.slice(0, AIRLINE_ROWS);
      const history =
        canRead && previousSample?.id === trackedId
          ? previousSample.history
          : [];
      // Next steps to the nearest unvisited flight of the whole eligible
      // set, not only the rows shown.
      const nextId =
        available.find((row) => !history.includes(row.icao24))?.icao24 ?? null;
      Object.assign(view, createContextState(), {
        state,
        subject: canRead
          ? t('Within {n} km', { n: radiusKm })
          : militaryFlight
            ? t('Contact data unavailable')
            : t('CONTEXT STANDBY'),
        canPrevious: airlineStillEligible.call(this, info, history.at(-1)),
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
        ? { id: trackedId, rows, nextId, history, checkedAt: now }
        : null;
      if (canRead) {
        const within = available.filter(
          ({ distance }) => distance <= radiusM,
        ).length;
        this.pushCockpitSignal(
          'civilian-nearby',
          'info',
          t('Airline flights'),
          within
            ? t('Within {n} km', { n: radiusKm }) + ' · ' + formatNumber(within)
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
    snapshot.subject.label || trackedId,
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
        subject: snapshot.subject.label || snapshot.subject.id || 'SUBJECT',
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
      shown.source = sourceStatusLabel(cohort.source, cohort.sourceStatus);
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
