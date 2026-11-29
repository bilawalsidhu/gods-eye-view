/** Contact readouts and nearby-signal presentation for the Cockpit controller. */
import { distance as ecefDistance, toLonLatH } from '../geo/index.js';
import { greatCircleMeters } from '../geoDistance.js';
import { formatNumber, t, tn } from '../i18n/index.js';
import {
  bearingBetweenCoordinates,
  relativeBearing,
  resolveCockpitContextReadout,
} from '../cockpitMath.js';
import {
  nearbyRadiusM,
  nextWiderNearbyRadiusM,
  previewNearbyStep,
} from '../cockpitNearby.js';
import { METRES_PER_NM } from '../cockpitRadar.js';
import { formatCockpitDistance } from './cockpitPresentation.js';
import {
  formatNearbyRadiusLabel,
  getNearbyRadiusIndex,
  nearbyDomainFor,
  queryNearbyTiles,
  subjectDescriptorFromInfo,
  syncNearbyRing,
} from './cockpitNearby.js';

/**
 * Which air feed the aircraft Cockpit's surrounding picture is missing. Entry
 * needs only the ridden aircraft's own layer, so the other one may be off;
 * the panels then say the picture is partial rather than present it as
 * complete. Null with both feeds on, or when the owner cannot tell.
 * @returns {?{title: string, detail: string}}
 */
export function readPartialPicture() {
  const isLayerEnabled = this.services?.isLayerEnabled;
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
    radius: { ...view.radius },
    tiles: (view.tiles || []).map((tile) => ({ ...tile })),
    cohorts: Object.fromEntries(
      Object.entries(view.cohorts || {}).map(([id, cohort]) => [
        id,
        { ...cohort },
      ]),
    ),
    nearest: { ...view.nearest },
    distance: { ...view.distance },
    direction: { ...view.direction },
    roster: (view.roster || []).map((item) => ({
      ...item,
      direction: { ...item.direction },
    })),
  });
}

/** Show or hide the Contact card; the HUD marks it with `context-active`. */
export function showContextCard(visible) {
  if (this.presence.context === visible) return;
  this.presence.context = visible;
  this.publishPresenceView();
}

/** Measure distance in metres from the ridden subject to a ring member. */
function distanceFromSubjectM(domain, subject, member) {
  if (!subject || !member) return null;
  if (domain === 'satellite') {
    if (subject.position && member.position) {
      const d = ecefDistance(subject.position, member.position);
      if (Number.isFinite(d)) return d;
    }
    return Number.isFinite(member.distanceM) ? member.distanceM : null;
  }
  const mLat = Number.isFinite(member.latitude)
    ? member.latitude
    : member.position
      ? toLonLatH(member.position)?.lat
      : null;
  const mLon = Number.isFinite(member.longitude)
    ? member.longitude
    : member.position
      ? toLonLatH(member.position)?.lon
      : null;
  if (
    Number.isFinite(subject.latitude) &&
    Number.isFinite(subject.longitude) &&
    Number.isFinite(mLat) &&
    Number.isFinite(mLon)
  ) {
    const gc = greatCircleMeters(
      { lat: subject.latitude, lon: subject.longitude },
      { lat: mLat, lon: mLon },
    );
    if (Number.isFinite(gc)) return gc;
  }
  if (subject.position && member.position) {
    const d = ecefDistance(subject.position, member.position);
    if (Number.isFinite(d)) return d;
  }
  return Number.isFinite(member.distanceM) ? member.distanceM : null;
}

/** Format a distance for the domain (NM on vessel bridge, km elsewhere). */
function formatDomainDistance(domain, distanceM) {
  if (!Number.isFinite(distanceM)) return '—';
  if (domain === 'vessel') {
    const nm = distanceM / METRES_PER_NM;
    return tn(nm, '{range} NM', '{range} NM', {
      range: formatNumber(nm, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    });
  }
  return formatCockpitDistance(distanceM);
}

/**
 * Relative bearing in degrees [-180, 180) from the ridden subject to a target
 * in the subject's own frame: aircraft nose, vessel bow (null when the vessel
 * has no heading/course), or satellite ground track (north when none).
 */
function relativeBearingFromSubject(domain, subject, info, heading, member) {
  if (!subject || !member) return null;
  const mGeo =
    Number.isFinite(member.latitude) && Number.isFinite(member.longitude)
      ? { lat: member.latitude, lon: member.longitude }
      : member.position
        ? toLonLatH(member.position)
        : null;
  if (
    !mGeo ||
    !Number.isFinite(subject.latitude) ||
    !Number.isFinite(subject.longitude)
  )
    return null;

  let frameHeading = null;
  if (domain === 'vessel') {
    if (!Number.isFinite(info?.track)) return null;
    frameHeading = Number.isFinite(heading) ? heading : info.track;
  } else if (domain === 'satellite') {
    frameHeading = Number.isFinite(info?.groundTrackDeg)
      ? info.groundTrackDeg
      : 0;
  } else {
    frameHeading = Number.isFinite(heading)
      ? heading
      : Number.isFinite(info?.track)
        ? info.track
        : null;
  }
  if (!Number.isFinite(frameHeading)) return null;

  const trueBearing = bearingBetweenCoordinates(
    subject.latitude,
    subject.longitude,
    mGeo.lat,
    mGeo.lon,
  );
  return relativeBearing(trueBearing, frameHeading);
}

/** Word a relative bearing angle as `BRG —`, `AHEAD`, `L 045°` or `R 090°`. */
function formatRelativeBearing(relative) {
  if (relative === null || !Number.isFinite(relative)) return t('BRG —');
  if (Math.abs(relative) < 8) return t('AHEAD');
  return t('{side} {angle}', {
    side: relative < 0 ? t('L') : t('R'),
    angle: `${String(Math.round(Math.abs(relative))).padStart(3, '0')}°`,
  });
}

/** Build normalized Live Signals payload from the active ring. */
function buildSignalPayload(
  domain,
  subject,
  info,
  heading,
  ring,
  tiles,
  unknownCount,
  partial,
  evaluatedAt,
) {
  const riddenKey = ring?.members?.[ring.cursor]?.key ?? subject?.key ?? null;
  const contacts = [];
  for (const member of ring?.members || []) {
    if (member.key === riddenKey) continue;
    const distM = distanceFromSubjectM(domain, subject, member);
    const rel = relativeBearingFromSubject(
      domain,
      subject,
      info,
      heading,
      member,
    );
    contacts.push({
      layerId: member.layerId,
      id: member.id,
      label: member.label || member.id,
      distanceM: distM,
      distanceText: formatDomainDistance(domain, distM),
      bearingText: formatRelativeBearing(rel),
    });
  }
  const unknownSources = (tiles || [])
    .filter((tile) => tile.unknown)
    .map((tile) => tile.source)
    .filter((source) => Boolean(source) && source !== '—');

  return {
    domain,
    subject: subject
      ? { layerId: subject.layerId, id: subject.id, label: subject.label }
      : null,
    contacts,
    unknownCount,
    unknownSources,
    partial,
    evaluatedAt,
  };
}

export function updateContext(
  info,
  heading,
  { skipRefresh = false, nowMs } = {},
) {
  if (!this.context) return;
  const domain = nearbyDomainFor.call(this, info);
  if (!domain || !info) {
    this.showContextCard(false);
    return;
  }

  const view = this.contextView;
  const applyNextAndRoster = ({
    subject: activeSubject,
    ring: activeRing,
    radiusText: activeRadiusText,
    nextMember,
    memberFilter: activeMemberFilter,
  }) => {
    const count = activeRing?.members?.length ?? 1;
    if (count <= 1 || !nextMember) {
      view.nearest = {
        label: t('NONE IN {radius}', { radius: activeRadiusText }),
        ariaLabel: null,
      };
      view.distance = {
        text: '—',
        ariaLabel: t('Unavailable'),
      };
      view.direction = { angle: 0, unknown: true };
      view.bearing = t('BRG —');
      view.roster = [];
      return;
    }

    const label = nextMember.label || nextMember.id || '—';
    view.nearest = {
      label,
      ariaLabel: label,
    };
    const distanceM = distanceFromSubjectM(domain, activeSubject, nextMember);
    const distanceText = formatDomainDistance(domain, distanceM);
    view.distance = {
      text: distanceText,
      ariaLabel: Number.isFinite(distanceM) ? distanceText : t('Unavailable'),
    };
    const relative = relativeBearingFromSubject(
      domain,
      activeSubject,
      info,
      heading,
      nextMember,
    );
    view.direction = { angle: relative ?? 0, unknown: relative === null };
    view.bearing = formatRelativeBearing(relative);

    const roster = [];
    if (count > 2) {
      for (const step of [2, 3]) {
        const upcoming = previewNearbyStep(
          activeRing,
          step,
          activeMemberFilter,
        )?.member;
        if (!upcoming) break;
        const itemDistM = distanceFromSubjectM(domain, activeSubject, upcoming);
        const itemRel = relativeBearingFromSubject(
          domain,
          activeSubject,
          info,
          heading,
          upcoming,
        );
        roster.push({
          key: upcoming.key,
          layerId: upcoming.layerId,
          id: upcoming.id,
          label: upcoming.label || upcoming.id || '—',
          distance: formatDomainDistance(domain, itemDistM),
          bearing: formatRelativeBearing(itemRel),
          direction: { angle: itemRel ?? 0, unknown: itemRel === null },
        });
      }
    }
    view.roster = roster;
  };
  const snapshot =
    domain === 'aircraft' || domain === 'vessel'
      ? this.services?.militaryAwarenessLayer?.getContextSnapshot?.() || null
      : null;
  const partial = domain === 'aircraft' ? readPartialPicture.call(this) : null;
  const readout =
    domain === 'aircraft' && snapshot
      ? resolveCockpitContextReadout({ snapshot, info })
      : { contactLost: false, subjectMatchesTracked: false };

  this.showContextCard(true);
  view.domain = domain;

  if (domain !== 'aircraft') {
    this.nearbyLayerFilter = null;
  } else if (
    this.nearbyLayerFilter &&
    typeof this.services?.isLayerEnabled === 'function' &&
    this.services.isLayerEnabled(this.nearbyLayerFilter) === false
  ) {
    this.nearbyLayerFilter = null;
  }
  const activeLayerFilter =
    domain === 'aircraft' ? this.nearbyLayerFilter || null : null;

  const subject = subjectDescriptorFromInfo.call(this, domain, info);
  const ringMatchesFilter =
    (this.nearbyRing?.layerFilter ?? null) === activeLayerFilter;
  const ring =
    (skipRefresh || this._nearbyStepping) &&
    this.nearbyRing &&
    this.nearbyRing.domain === domain &&
    ringMatchesFilter
      ? this.nearbyRing
      : syncNearbyRing.call(
          this,
          domain,
          info,
          Number.isFinite(nowMs) ? { nowMs } : undefined,
        );
  const radiusIndex = ring
    ? ring.radiusIndex
    : getNearbyRadiusIndex.call(this, domain);
  const radiusM = ring ? ring.radiusM : nearbyRadiusM(domain, radiusIndex);
  const radiusText = formatNearbyRadiusLabel(domain, radiusM);

  view.subject = subject?.label || '—';
  view.radius = {
    label: radiusText,
    ariaLabel:
      domain === 'vessel'
        ? t('Radar range {range}. Select for the next range.', {
            range: radiusText,
          })
        : t('Nearby radius {radius}. Select for the next radius.', {
            radius: radiusText,
          }),
  };

  const ringCount = ring?.members?.length ?? 1;
  const cursorPos = (ring?.cursor ?? 0) + 1;
  view.position = `${cursorPos} / ${ringCount}`;
  view.ringCount = ringCount;
  const isEmpty = ringCount <= 1;
  const memberFilter = activeLayerFilter
    ? (member) => member.layerId === activeLayerFilter
    : null;
  const nextPreview = isEmpty
    ? null
    : previewNearbyStep(ring, 1, memberFilter)?.member || null;
  const canStep = memberFilter ? Boolean(nextPreview) : !isEmpty;
  const widerM = !canStep ? nextWiderNearbyRadiusM(domain, radiusIndex) : null;

  // Navigation stays wired in every state (including CONTACT LOST) so the
  // operator can always step off the current contact from this card.
  view.canPrevious = canStep;
  view.canNext = canStep || widerM !== null;

  if (readout.contactLost && readout.subjectMatchesTracked) {
    // The ridden subject left its source. Hold the last rendered readout and
    // cue it as lost rather than re-deriving stale geometry as live, while
    // keeping active cohort filter tiles and next/roster preview synced to the
    // retained ring across filter toggles and subsequent HUD ticks.
    const enteringLost = view.state !== 'lost';
    view.state = 'lost';
    view.layerFilter = activeLayerFilter;
    view.tiles = (view.tiles || []).map((tile) => ({
      ...tile,
      active: Boolean(tile.filterable) && activeLayerFilter === tile.id,
    }));
    const retainedSubject = ring?.members?.[ring.cursor] ?? subject;
    applyNextAndRoster({
      subject: retainedSubject,
      ring,
      radiusText,
      nextMember: nextPreview,
      memberFilter,
    });
    view.uncertainty = t(
      'CONTACT LOST · LAST KNOWN READOUT · NOT AN ALL-CLEAR',
    );
    this.publishContextView();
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

  const centerPos = ring?.anchorPosition ?? subject?.position ?? null;
  const { tiles, unknownCount } = queryNearbyTiles.call(
    this,
    domain,
    centerPos,
    radiusM,
    info,
    snapshot,
  );
  const resolvedFilter =
    activeLayerFilter &&
    !tiles.some((tile) => tile.id === activeLayerFilter && tile.off)
      ? activeLayerFilter
      : null;
  if (resolvedFilter !== activeLayerFilter) {
    this.nearbyLayerFilter = resolvedFilter;
  }
  view.layerFilter = resolvedFilter;
  view.tiles = tiles.map((tile) => {
    const filterable =
      domain === 'aircraft' &&
      (tile.id === 'flights' || tile.id === 'military') &&
      !tile.off;
    return {
      ...tile,
      filterable,
      active: filterable && resolvedFilter === tile.id,
    };
  });
  for (const tile of view.tiles) {
    if (view.cohorts && Object.hasOwn(view.cohorts, tile.id)) {
      view.cohorts[tile.id] = {
        count: tile.count,
        unknown: tile.unknown,
        source: tile.source,
      };
    }
  }

  const resolvedMemberFilter = resolvedFilter
    ? (member) => member.layerId === resolvedFilter
    : null;
  const resolvedNext = isEmpty
    ? null
    : resolvedFilter === activeLayerFilter
      ? nextPreview
      : previewNearbyStep(ring, 1, resolvedMemberFilter)?.member || null;
  applyNextAndRoster({
    subject,
    ring,
    radiusText,
    nextMember: resolvedNext,
    memberFilter: resolvedMemberFilter,
  });

  const hasHealthWarning =
    (domain === 'vessel' && info.stale) || Boolean(unknownCount || partial);
  if (domain === 'vessel' && info.stale) {
    view.uncertainty = t('STALE FEED');
  } else if (partial) {
    view.uncertainty = partial.title;
  } else if (unknownCount) {
    view.uncertainty = tn(
      unknownCount,
      '{count} INPUT UNKNOWN · NOT AN ALL-CLEAR',
      '{count} INPUTS UNKNOWN · NOT AN ALL-CLEAR',
    );
  } else if (!canStep && widerM !== null) {
    view.uncertainty = t('NEXT WIDENS TO {radius}', {
      radius: formatNearbyRadiusLabel(domain, widerM),
    });
  } else if (domain === 'vessel') {
    view.uncertainty = t('AIS REPORTS ONLY · NOT AN ALL-CLEAR');
  } else if (domain === 'satellite') {
    view.uncertainty = t('TLE PROPAGATED · NOT LIVE TRACKING');
  } else {
    view.uncertainty = snapshot
      ? t('AVAILABLE INPUTS CURRENT · NOT AN ALL-CLEAR')
      : t('AVAILABLE INPUTS ONLY · NOT AN ALL-CLEAR');
  }

  const evaluatedAt =
    snapshot && Number.isFinite(snapshot.evaluatedAt)
      ? snapshot.evaluatedAt
      : Date.now();
  view.updated = new Date(evaluatedAt).toISOString().slice(11, 19) + 'Z';
  view.state = hasHealthWarning ? 'uncertain' : isEmpty ? 'empty' : 'current';

  this.publishContextView();

  if (domain === 'aircraft' || domain === 'vessel') {
    this.updateCockpitSignals(
      buildSignalPayload(
        domain,
        subject,
        info,
        heading,
        ring,
        tiles,
        unknownCount,
        partial,
        evaluatedAt,
      ),
    );
  }

  const layoutKey = `${domain}:${view.state}:${radiusIndex}`;
  if (this.contextLayoutStamp !== layoutKey) {
    this.contextLayoutStamp = layoutKey;
    this.scheduleContextLayout();
  }
}
