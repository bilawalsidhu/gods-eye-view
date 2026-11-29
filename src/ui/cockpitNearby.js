/**
 * Controller-bound nearby ring, cohort tile queries, radius cycling and
 * riding across all three built-in Cockpit domains (aircraft, vessel,
 * satellite). Bound to `CockpitViewController`.
 */
import {
  distance as ecefDistance,
  fromDegrees,
  toLonLatH,
} from '../geo/index.js';
import { formatNumber, t, tn } from '../i18n/index.js';
import {
  NEARBY_DOMAINS,
  NEARBY_EVICT_FACTOR,
  NEARBY_MAX_NEIGHBORS,
  buildNearbyRing,
  clampNearbyRadiusIndex,
  jumpNearbyRing,
  nearbyMemberKey,
  nearbyRadiusM,
  nextNearbyRadiusIndex,
  previewNearbyStep,
  refreshNearbyRing,
  stepNearbyRing,
  widenNearbyRing,
} from '../cockpitNearby.js';
import { formatHeadingReadout, normalizeHeading } from '../cockpitMath.js';
import {
  METRES_PER_NM,
  RADAR_MAX_CONTACTS,
  RADAR_RANGES_NM,
  radarRangeNm,
} from '../cockpitRadar.js';
import { aircraftClassMatches } from '../data/militaryAwarenessEngine.js';
import { formatCockpitDistance } from './cockpitPresentation.js';
import { sourceStatusLabel } from './layerNames.js';
import { orbitalSitesInReach } from './cockpitOrbitalFocus.js';

/** Maximum records asked of each layer when counting cohort tiles. */
export const NEARBY_TILE_QUERY_CAP = 2000;

/** Minimum interval between automatic ring refreshes, ms (1 Hz). */
export const NEARBY_REFRESH_INTERVAL_MS = 1000;

/** Maximum records asked of flight layers when populating a ring. */
export const RING_QUERY_CAP = 128;

/** Maximum records asked of the vessel layer when populating a ring. */
const VESSEL_RING_QUERY_CAP = RADAR_MAX_CONTACTS + 8;

/** Generous satellite nearest cap during 1 Hz refresh to preserve in-range members. */
const SATELLITE_REFRESH_QUERY_CAP = 96;

/** How long a member whose ride failed is kept out of the ring, ms. */
export const NEARBY_FAILED_RIDE_TTL_MS = 15_000;

/** Layers valid for voice targetLayer filtering in each built-in domain. */
const DOMAIN_LAYERS = Object.freeze({
  aircraft: new Set(['flights', 'military']),
  vessel: new Set(['ais-live-vessels']),
  satellite: new Set(['satellites']),
});

/** Determine the active built-in nearby domain for `info`. */
export function nearbyDomainFor(info) {
  if (this.subjectProvider || info?.generic === true) return null;
  if (info?.kind === 'vessel' || this.subjectKind === 'vessel') return 'vessel';
  if (info?.kind === 'satellite' || this.subjectKind === 'satellite')
    return 'satellite';
  return 'aircraft';
}

/** Resolve the layer service object for a layer id. */
function layerServiceFor(services, layerId) {
  if (!services) return null;
  if (layerId === 'flights') return services.flightsLayer ?? null;
  if (layerId === 'military') return services.militaryFlightsLayer ?? null;
  if (layerId === 'ais-live-vessels')
    return services.aisLiveVesselsLayer ?? null;
  if (layerId === 'military-installations')
    return services.militaryInstallationsLayer ?? null;
  if (layerId === 'satellites') return services.satellitesLayer ?? null;
  return null;
}

/** Whether a layer is currently enabled according to both manager and layer state. */
function isLayerOn(controller, layerId) {
  const check = controller.services?.isLayerEnabled;
  if (typeof check === 'function' && check(layerId) === false) return false;
  const layer = layerServiceFor(controller.services, layerId);
  if (typeof layer?.isEnabled === 'function' && layer.isEnabled() === false)
    return false;
  return true;
}

/** Whether Contacts (`military-awareness`) is active. */
function isContactsOn(controller) {
  const check = controller.services?.isLayerEnabled;
  if (typeof check === 'function') return check('military-awareness') === true;
  return Boolean(
    controller.services?.militaryAwarenessLayer?.getContextSnapshot?.(),
  );
}

/** Whether `key` recently failed to ride and should stay out of the ring. */
function isFailedRideKey(controller, key, nowMs = Date.now()) {
  const failed = controller._nearbyFailedRides;
  if (!failed || failed.size === 0) return false;
  const expiresAt = failed.get(key);
  if (expiresAt === undefined) return false;
  if (nowMs >= expiresAt) {
    failed.delete(key);
    return false;
  }
  return true;
}

/** Mark `key` as recently unrideable so the next refresh does not re-insert it. */
function markFailedRideKey(controller, key, nowMs = Date.now()) {
  controller._nearbyFailedRides ??= new Map();
  controller._nearbyFailedRides.set(key, nowMs + NEARBY_FAILED_RIDE_TTL_MS);
}

/** Clear failed-ride memory and refresh throttle on rebuild or exit. */
export function clearFailedNearbyRides() {
  this._nearbyFailedRides?.clear();
}

/** Read the persisted radius ladder index for a domain. */
export function getNearbyRadiusIndex(domain) {
  if (domain === 'vessel') {
    const range = radarRangeNm(this.radarRangeNm);
    const index = RADAR_RANGES_NM.indexOf(range);
    return index >= 0 ? index : 0;
  }
  const stored = this.nearbyRadiusIndex?.[domain];
  return clampNearbyRadiusIndex(domain, stored);
}

/** Persist a radius ladder index for a domain (vessels stay synced with radarRangeNm). */
export function setNearbyRadiusIndex(domain, index) {
  const clamped = clampNearbyRadiusIndex(domain, index);
  if (domain === 'vessel') {
    this.radarRangeNm = RADAR_RANGES_NM[clamped];
    if (this.active && this.subjectKind === 'vessel' && this.lastSubjectInfo) {
      this.updateRadar(this.lastSubjectInfo);
    }
    return clamped;
  }
  this.nearbyRadiusIndex ??= {};
  this.nearbyRadiusIndex[domain] = clamped;
  return clamped;
}

/** Localized radius pill label for a domain and radius in metres. */
export function formatNearbyRadiusLabel(domain, radiusM) {
  if (domain === 'satellite' && !Number.isFinite(radiusM)) {
    return t('GLOBAL');
  }
  if (domain === 'vessel') {
    const nm = Math.round(radiusM / METRES_PER_NM);
    return tn(nm, '{range} NM', '{range} NM', { range: formatNumber(nm) });
  }
  return formatCockpitDistance(radiusM);
}

/** Extract classification fields `aircraftClassMatches` inspects on an aircraft record. */
function aircraftClassFields(item) {
  return {
    aircraftClass: item?.aircraftClass ?? null,
    klass: item?.klass ?? null,
    type: item?.type ?? null,
    typeCode: item?.typeCode ?? null,
    typeName: item?.typeName ?? null,
  };
}

/** Build an anchor/subject descriptor from `info` for the given domain. */
export function subjectDescriptorFromInfo(domain, info) {
  if (!info) return null;
  if (domain === 'vessel') {
    const own = this.vesselFix ?? info;
    const lat = Number(own.latitude);
    const lon = Number(own.longitude);
    const position =
      Number.isFinite(lat) && Number.isFinite(lon)
        ? fromDegrees(lon, lat, 0)
        : null;
    const id = String(info.id ?? '').trim();
    if (!id) return null;
    return {
      key: nearbyMemberKey('ais-live-vessels', id),
      layerId: 'ais-live-vessels',
      id,
      label: String(info.name || info.mmsi || id),
      position,
      latitude: Number.isFinite(lat) ? lat : null,
      longitude: Number.isFinite(lon) ? lon : null,
    };
  }
  if (domain === 'satellite') {
    const id = String(info.noradId ?? info.id ?? '').trim();
    if (!id) return null;
    const livePos = this.services?.satellitesLayer?.getCockpitPosition?.();
    const lat = Number.isFinite(info.latitude) ? info.latitude : null;
    const lon = Number.isFinite(info.longitude) ? info.longitude : null;
    const alt = Number.isFinite(info.altitudeM) ? info.altitudeM : 0;
    const position = livePos
      ? { x: livePos.x, y: livePos.y, z: livePos.z }
      : lat !== null && lon !== null
        ? fromDegrees(lon, lat, alt)
        : null;
    return {
      key: nearbyMemberKey('satellites', id),
      layerId: 'satellites',
      id,
      label: String(info.name || id),
      position,
      latitude: lat,
      longitude: lon,
      satelliteClass: info.satelliteClass ?? null,
    };
  }
  const layerId = info.layerId === 'military' ? 'military' : 'flights';
  const id = String(info.icao24 || info.id || '').trim();
  if (!id) return null;
  const lat = Number(info.latitude);
  const lon = Number(info.longitude);
  const alt = Number.isFinite(info.altitudeM) ? info.altitudeM : 0;
  const position =
    info.position && Number.isFinite(info.position.x)
      ? { x: info.position.x, y: info.position.y, z: info.position.z }
      : Number.isFinite(lat) && Number.isFinite(lon)
        ? fromDegrees(lon, lat, alt)
        : null;
  return {
    key: nearbyMemberKey(layerId, id),
    layerId,
    id,
    label: String(info.callsign || info.registration || id || t('AIRCRAFT')),
    position,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lon) ? lon : null,
    ...aircraftClassFields(info),
  };
}

/**
 * Whether a satellite class is currently visible under `satellitesLayer`'s
 * class and showPoints filters (mirroring `getNearestPositions`).
 */
function isSatelliteClassShown(layer, satelliteClass) {
  if (satelliteClass === 'debris') return false;
  if (typeof layer?.isClassVisible === 'function' && satelliteClass) {
    if (layer.isClassVisible(satelliteClass) === false) return false;
  }
  const params =
    typeof layer?.getParams === 'function' ? layer.getParams() : null;
  if (!params) return true;
  if (params.showPoints === false) return false;
  if (
    satelliteClass &&
    params.classes &&
    params.classes[satelliteClass] === false
  )
    return false;
  return true;
}

/**
 * Look up one entity's live position directly from its owning layer by exact
 * id (independent of the previous search window). Respects layer enablement
 * and satellite visibility filters. Returns null when the layer does not
 * support direct lookup, the entity is filtered/hidden, or it left the feed.
 */
function lookupLiveEntityById(
  controller,
  layerId,
  id,
  { expectedClass = null } = {},
) {
  if (!layerId || id === null || id === undefined || id === '') return null;
  const services = controller.services || {};
  const target = String(id).trim();
  const targetLower = target.toLowerCase();

  if (layerId === 'flights' || layerId === 'military') {
    if (!isLayerOn(controller, layerId)) return null;
    const layer =
      layerId === 'military'
        ? services.militaryFlightsLayer
        : services.flightsLayer;
    if (
      typeof layer?.hasContact === 'function' &&
      layer.hasContact(target) === false
    )
      return null;
    if (typeof layer?.findByQuery !== 'function') return null;
    let hit = null;
    try {
      hit = layer.findByQuery(target);
    } catch {
      return null;
    }
    if (!hit?.position || !Number.isFinite(hit.position.x)) return null;
    const hitId = String(hit.icao24 ?? hit.id ?? '')
      .trim()
      .toLowerCase();
    if (hitId !== targetLower) return null;
    return {
      position: { x: hit.position.x, y: hit.position.y, z: hit.position.z },
      latitude: Number.isFinite(hit.latitude) ? hit.latitude : null,
      longitude: Number.isFinite(hit.longitude) ? hit.longitude : null,
      label: hit.callsign || hit.registration || hit.label || target,
      ...aircraftClassFields(hit),
    };
  }

  if (layerId === 'ais-live-vessels') {
    if (!isLayerOn(controller, 'ais-live-vessels')) return null;
    const layer = services.aisLiveVesselsLayer;
    if (
      typeof layer?.hasContact === 'function' &&
      layer.hasContact(target) === false
    )
      return null;
    if (typeof layer?.findByQuery !== 'function') return null;
    let hit = null;
    try {
      hit = layer.findByQuery(target);
    } catch {
      return null;
    }
    if (!hit?.position || !Number.isFinite(hit.position.x)) return null;
    const hitId = String(hit.id ?? '')
      .trim()
      .toLowerCase();
    if (hitId !== targetLower) return null;
    return {
      position: { x: hit.position.x, y: hit.position.y, z: hit.position.z },
      latitude: Number.isFinite(hit.latitude) ? hit.latitude : null,
      longitude: Number.isFinite(hit.longitude) ? hit.longitude : null,
      label: hit.name || hit.mmsi || target,
    };
  }

  if (layerId === 'satellites') {
    if (!isLayerOn(controller, 'satellites')) return null;
    const layer = services.satellitesLayer;
    if (typeof layer?.findByQuery !== 'function') return null;
    let hit = null;
    try {
      hit = layer.findByQuery(target);
    } catch {
      return null;
    }
    if (!hit?.position || !Number.isFinite(hit.position.x)) return null;
    const hitId = String(hit.noradId ?? hit.id ?? '').trim();
    if (hitId !== target) return null;
    const satClass = hit.satelliteClass ?? expectedClass ?? null;
    if (!isSatelliteClassShown(layer, satClass)) return null;
    return {
      position: { x: hit.position.x, y: hit.position.y, z: hit.position.z },
      latitude: Number.isFinite(hit.latitude) ? hit.latitude : null,
      longitude: Number.isFinite(hit.longitude) ? hit.longitude : null,
      label: hit.name || hit.label || target,
      satelliteClass: satClass,
    };
  }

  return null;
}

/**
 * Query nearby candidates for a domain around `centerPos` within `queryRadiusM`,
 * tracking which layers hit their row cap so refresh can directly re-measure
 * existing ring members pushed past the cap.
 */
function queryNearbyCandidatesWithMeta(
  domain,
  centerPos,
  queryRadiusM,
  { satelliteCap = NEARBY_MAX_NEIGHBORS + 1, layerFilter = null } = {},
) {
  const cappedLayers = new Set();
  if (!centerPos) return { candidates: [], cappedLayers };
  const services = this.services || {};
  const nowMs = Date.now();
  const formatLabel = (item, fallback) =>
    typeof services.formatAwarenessLabel === 'function'
      ? services.formatAwarenessLabel(item)
      : String(
          item?.callsign || item?.name || item?.label || item?.id || fallback,
        );

  if (domain === 'aircraft') {
    const out = [];
    const layers = [
      ['flights', services.flightsLayer],
      ['military', services.militaryFlightsLayer],
    ];
    for (const [layerId, layer] of layers) {
      if (layerFilter && layerId !== layerFilter) continue;
      if (!isLayerOn(this, layerId)) continue;
      if (typeof layer?.getNearby !== 'function') continue;
      let items = [];
      try {
        items =
          layer.getNearby(centerPos, queryRadiusM, RING_QUERY_CAP, {
            includeHidden: true,
          }) || [];
      } catch {
        items = [];
      }
      if (items.length >= RING_QUERY_CAP) cappedLayers.add(layerId);
      for (const item of items) {
        const id = String(item?.icao24 || item?.id || '').trim();
        if (!id) continue;
        const key = nearbyMemberKey(layerId, id);
        if (isFailedRideKey(this, key, nowMs)) continue;
        const distanceM = Number.isFinite(item.distanceM)
          ? item.distanceM
          : item.distance;
        const pos = item.position ?? null;
        const geo = pos ? toLonLatH(pos) : null;
        out.push({
          key,
          layerId,
          id,
          label: formatLabel(item, id),
          distanceM,
          position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
          latitude: Number.isFinite(item.latitude)
            ? item.latitude
            : (geo?.lat ?? null),
          longitude: Number.isFinite(item.longitude)
            ? item.longitude
            : (geo?.lon ?? null),
          ...aircraftClassFields(item),
        });
      }
    }
    return { candidates: out, cappedLayers };
  }

  if (domain === 'vessel') {
    if (!isLayerOn(this, 'ais-live-vessels'))
      return { candidates: [], cappedLayers };
    const layer = services.aisLiveVesselsLayer;
    if (typeof layer?.getNearby !== 'function')
      return { candidates: [], cappedLayers };
    let items = [];
    try {
      items =
        layer.getNearby(centerPos, queryRadiusM, VESSEL_RING_QUERY_CAP) || [];
    } catch {
      items = [];
    }
    if (items.length >= VESSEL_RING_QUERY_CAP)
      cappedLayers.add('ais-live-vessels');
    const out = [];
    for (const item of items) {
      const id = String(item?.id ?? '').trim();
      if (!id || id.startsWith('unkeyed:')) continue;
      const key = nearbyMemberKey('ais-live-vessels', id);
      if (isFailedRideKey(this, key, nowMs)) continue;
      const distanceM = Number.isFinite(item.distanceM)
        ? item.distanceM
        : item.distance;
      const pos = item.position ?? null;
      const geo = pos ? toLonLatH(pos) : null;
      out.push({
        key,
        layerId: 'ais-live-vessels',
        id,
        label: String(item.name || item.mmsi || id),
        distanceM,
        position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
        latitude: Number.isFinite(item.latitude)
          ? item.latitude
          : (geo?.lat ?? null),
        longitude: Number.isFinite(item.longitude)
          ? item.longitude
          : (geo?.lon ?? null),
      });
    }
    return { candidates: out, cappedLayers };
  }

  if (domain === 'satellite') {
    if (!isLayerOn(this, 'satellites')) return { candidates: [], cappedLayers };
    const layer = services.satellitesLayer;
    if (typeof layer?.getNearestPositions !== 'function')
      return { candidates: [], cappedLayers };
    if (!isSatelliteClassShown(layer, null))
      return { candidates: [], cappedLayers };
    let items = [];
    try {
      items =
        layer.getNearestPositions(centerPos, satelliteCap, {
          excludeClasses: ['debris'],
        }) || [];
    } catch {
      items = [];
    }
    // getNearestPositions is globally count-capped, so satellite refreshes
    // always allow direct re-measurement of existing ring members.
    cappedLayers.add('satellites');
    const out = [];
    for (const item of items) {
      const id = String(item?.id ?? '').trim();
      if (!id) continue;
      const key = nearbyMemberKey('satellites', id);
      if (isFailedRideKey(this, key, nowMs)) continue;
      const distanceM = item.distanceM;
      if (!Number.isFinite(distanceM)) continue;
      if (queryRadiusM !== Infinity && distanceM > queryRadiusM) continue;
      const pos = item.position ?? null;
      out.push({
        key,
        layerId: 'satellites',
        id,
        label: String(item.label || item.name || id),
        distanceM,
        position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
        latitude: Number.isFinite(item.latitude) ? item.latitude : null,
        longitude: Number.isFinite(item.longitude) ? item.longitude : null,
        satelliteClass: item.satelliteClass ?? null,
      });
    }
    return { candidates: out, cappedLayers };
  }

  return { candidates: [], cappedLayers };
}

/** Query nearby candidates for a domain around `centerPos` within `queryRadiusM`. */
export function queryNearbyCandidates(
  domain,
  centerPos,
  queryRadiusM,
  options,
) {
  return queryNearbyCandidatesWithMeta.call(
    this,
    domain,
    centerPos,
    queryRadiusM,
    options,
  ).candidates;
}

/**
 * Resolve the entry anchor's live position directly from its owning layer by
 * id (so moving outside the previous search window never strands the anchor),
 * falling back to the ring's last-known anchor coordinates if it left the feed.
 */
function resolveLiveAnchor(controller, ring, currentSubject) {
  if (
    currentSubject &&
    currentSubject.key === ring.anchorKey &&
    currentSubject.position
  ) {
    return {
      position: currentSubject.position,
      liveCandidate: { ...currentSubject, distanceM: 0 },
    };
  }

  const anchorLayerId =
    ring.anchorLayerId || String(ring.anchorKey || '').split(':')[0] || null;
  const anchorId =
    ring.anchorId ||
    String(ring.anchorKey || '')
      .split(':')
      .slice(1)
      .join(':') ||
    null;
  const anchorMember = ring.members.find((m) => m.key === ring.anchorKey);

  const direct = lookupLiveEntityById(controller, anchorLayerId, anchorId, {
    expectedClass:
      anchorMember?.satelliteClass ?? ring.anchorSatelliteClass ?? null,
  });
  if (direct?.position) {
    return {
      position: direct.position,
      liveCandidate: {
        key: ring.anchorKey,
        layerId: anchorLayerId,
        id: anchorId,
        label: direct.label || ring.anchorLabel || anchorId,
        position: direct.position,
        latitude: direct.latitude,
        longitude: direct.longitude,
        distanceM: 0,
        ...(anchorLayerId === 'flights' || anchorLayerId === 'military'
          ? aircraftClassFields(direct)
          : {}),
        ...(anchorLayerId === 'satellites'
          ? {
              satelliteClass:
                direct.satelliteClass ?? anchorMember?.satelliteClass ?? null,
            }
          : {}),
      },
    };
  }

  return {
    position:
      anchorMember?.position ||
      ring.anchorPosition ||
      currentSubject?.position ||
      null,
    liveCandidate: null,
  };
}

/**
 * Ensure `this.nearbyRing` exists for `domain` and `info`, rebuilding on
 * entry, domain change, radius mismatch, or an out-of-ring jump, and
 * otherwise running the sticky 1 Hz refresh around the anchor (throttled to
 * `NEARBY_REFRESH_INTERVAL_MS` so faster HUD ticks never double-count misses).
 */
export function syncNearbyRing(
  domain,
  info,
  {
    forceRebuild = false,
    forceRefresh = false,
    nowMs = performance.now(),
  } = {},
) {
  const subject = subjectDescriptorFromInfo.call(this, domain, info);
  if (!subject) return null;
  const radiusIndex = getNearbyRadiusIndex.call(this, domain);
  const layerFilter =
    domain === 'aircraft' &&
    this.nearbyLayerFilter &&
    isLayerOn(this, this.nearbyLayerFilter)
      ? this.nearbyLayerFilter
      : null;
  const ring = this.nearbyRing;

  const filterOnlyChange =
    !forceRebuild &&
    Boolean(ring) &&
    ring.domain === domain &&
    ring.radiusIndex === radiusIndex &&
    (ring.layerFilter ?? null) !== layerFilter;

  if (
    forceRebuild ||
    !ring ||
    ring.domain !== domain ||
    ring.radiusIndex !== radiusIndex ||
    filterOnlyChange
  ) {
    // Keep 15s failed-ride suppression intact across cohort filter toggles so
    // an unrideable contact does not immediately reappear on FLT/MIL switches.
    if (!filterOnlyChange) {
      clearFailedNearbyRides.call(this);
    }
    const radiusM = nearbyRadiusM(domain, radiusIndex);
    const candidates = queryNearbyCandidates.call(
      this,
      domain,
      subject.position,
      radiusM,
      { layerFilter },
    );
    this.nearbyRing = buildNearbyRing({
      domain,
      anchor: subject,
      candidates,
      radiusIndex,
      layerFilter,
    });
    this._nearbyLastRefreshAt = nowMs;
    return this.nearbyRing;
  }

  // If the ridden entity changed out-of-band (e.g. voice jump or map selection),
  // move cursor if it is a ring member or rebuild if it is not.
  const currentRidden = ring.members[ring.cursor];
  let working = ring;
  if (!currentRidden || currentRidden.key !== subject.key) {
    const jumped = jumpNearbyRing(working, subject, () => {
      clearFailedNearbyRides.call(this);
      return queryNearbyCandidates.call(
        this,
        domain,
        subject.position,
        nearbyRadiusM(domain, radiusIndex),
        { layerFilter },
      );
    });
    working = jumped.ring;
    if (jumped.rebuilt) {
      this.nearbyRing = working;
      this._nearbyLastRefreshAt = nowMs;
      return working;
    }
    this.nearbyRing = working;
  }

  // Enforce the 1 Hz ring refresh cadence so 250 ms HUD ticks or mid-second
  // signal refreshes cannot advance the 2-miss counter multiple times per second.
  if (
    !forceRefresh &&
    Number.isFinite(this._nearbyLastRefreshAt) &&
    nowMs - this._nearbyLastRefreshAt < NEARBY_REFRESH_INTERVAL_MS
  ) {
    return working;
  }
  this._nearbyLastRefreshAt = nowMs;

  const { position: anchorPos, liveCandidate: liveAnchor } = resolveLiveAnchor(
    this,
    working,
    subject,
  );
  const evictRadiusM = Number.isFinite(working.radiusM)
    ? working.radiusM * NEARBY_EVICT_FACTOR
    : Infinity;
  const { candidates, cappedLayers } = anchorPos
    ? queryNearbyCandidatesWithMeta.call(
        this,
        domain,
        anchorPos,
        evictRadiusM,
        {
          satelliteCap: SATELLITE_REFRESH_QUERY_CAP,
          layerFilter,
        },
      )
    : { candidates: [], cappedLayers: new Set() };

  const wallNowMs = Date.now();
  // Re-measure any existing ring member whose owning layer hit its query cap
  // (satellites always; aircraft/vessels when capped). Pass the measured
  // distance straight through — even if > 1.1 * R — so `refreshNearbyRing`
  // evicts out-of-range members immediately rather than waiting for 2 misses.
  if (anchorPos && cappedLayers.size > 0) {
    const seen = new Set(candidates.map((c) => c.key));
    for (const member of working.members) {
      if (seen.has(member.key)) continue;
      if (!cappedLayers.has(member.layerId)) continue;
      if (
        member.key !== subject.key &&
        isFailedRideKey(this, member.key, wallNowMs)
      )
        continue;
      const live = lookupLiveEntityById(this, member.layerId, member.id, {
        expectedClass: member.satelliteClass ?? null,
      });
      if (!live?.position) continue;
      const distM = ecefDistance(anchorPos, live.position);
      if (!Number.isFinite(distM)) continue;
      candidates.push({
        key: member.key,
        layerId: member.layerId,
        id: member.id,
        label: live.label || member.label,
        distanceM: distM,
        position: live.position,
        latitude: live.latitude,
        longitude: live.longitude,
        ...(member.layerId === 'flights' || member.layerId === 'military'
          ? aircraftClassFields(live)
          : {}),
        ...(member.layerId === 'satellites'
          ? {
              satelliteClass:
                live.satelliteClass ?? member.satelliteClass ?? null,
            }
          : {}),
      });
      seen.add(member.key);
    }
  }

  // Keep the anchor fresh when resolved directly by id — unless it was
  // suppressed by a failed ride (and is not currently ridden).
  if (
    liveAnchor &&
    (liveAnchor.key === subject.key ||
      !isFailedRideKey(this, liveAnchor.key, wallNowMs)) &&
    !candidates.some((c) => c.key === liveAnchor.key)
  ) {
    candidates.push(liveAnchor);
  }

  // Ensure live ridden subject fields are fresh even if anchor moved far away.
  if (subject.position) {
    const alreadyListed = candidates.some((c) => c.key === subject.key);
    if (!alreadyListed) {
      candidates.push({
        ...subject,
        distanceM: working.members[working.cursor]?.distanceM ?? 0,
      });
    }
  }

  this.nearbyRing = refreshNearbyRing(working, {
    anchorPosition: anchorPos,
    candidates,
    riddenKey: subject.key,
  });
  return this.nearbyRing;
}

/**
 * Whether a specific Contacts cohort's actual search window matches the
 * operator's selected anchor and radius. Requires a valid finite snapshot
 * center (never treats a missing center as a match) and validates the cohort's
 * own radius (e.g., mapped installations may use a narrower subject window or
 * viewport-only coverage).
 */
function snapshotCohortMatchesWindow(
  controller,
  snapshot,
  cohort,
  centerPos,
  radiusM,
) {
  if (!snapshot || !cohort) return false;
  const snapPos = snapshot.subject?.position;
  if (
    !snapPos ||
    !Number.isFinite(snapPos.x) ||
    !Number.isFinite(snapPos.y) ||
    !Number.isFinite(snapPos.z) ||
    !centerPos ||
    !Number.isFinite(centerPos.x) ||
    !Number.isFinite(centerPos.y) ||
    !Number.isFinite(centerPos.z)
  )
    return false;

  const delta = ecefDistance(snapPos, centerPos);
  if (!Number.isFinite(delta) || delta > 1000) return false;

  if (cohort.id === 'military-installations') {
    if (Number.isFinite(cohort.radiusM)) {
      return cohort.radiusM === radiusM;
    }
    const capturedCoverage =
      cohort.coverage || snapshot.installationCoverage || null;
    if (
      capturedCoverage?.kind === 'subject' &&
      Number.isFinite(capturedCoverage.radiusM)
    ) {
      return capturedCoverage.radiusM === radiusM;
    }
    return false;
  }

  const cohortRadiusM = Number.isFinite(cohort.radiusM)
    ? cohort.radiusM
    : snapshot.radiusM;
  return Number.isFinite(cohortRadiusM) && cohortRadiusM === radiusM;
}

/**
 * Count cohort tiles directly at the selected `radiusM` (query cap 2,000).
 * Precedence:
 * 1. Disabled layer -> `—` (`.off`, tooltip `OFF`), never amber `?`.
 * 2. Contacts on and cohort unavailable (`snap.count === null`) -> amber `?`
 *    (`.unknown`), outranking direct counts so stale feeds never look clean.
 *    A healthy empty Contacts cohort (`count === 0`, `relationship: 'UNKNOWN'`)
 *    is NOT treated as unavailable and falls through to the direct query at the
 *    selected radius.
 * 3. Direct layer query at `radiusM` (query cap 2,000, formatting capped hits
 *    as lower-bound `{count}+`).
 * 4. On direct query error, never substitute a mismatched snapshot count;
 *    report unavailable `?` unless the cohort's actual center & radius match.
 */
export function queryNearbyTiles(domain, centerPos, radiusM, info, snapshot) {
  const services = this.services || {};
  const snapshotById = new Map(
    (snapshot?.cohorts || []).map((cohort) => [cohort.id, cohort]),
  );
  const hasLayerCheck = typeof services.isLayerEnabled === 'function';
  const subjectLayerId =
    domain === 'vessel'
      ? 'ais-live-vessels'
      : domain === 'satellite'
        ? 'satellites'
        : info?.layerId === 'military'
          ? 'military'
          : 'flights';
  const subjectId = String(
    domain === 'vessel'
      ? (info?.id ?? '')
      : domain === 'satellite'
        ? (info?.noradId ?? info?.id ?? '')
        : (info?.icao24 ?? info?.id ?? ''),
  )
    .trim()
    .toLowerCase();

  const specs =
    domain === 'satellite'
      ? [
          { id: 'satellites', label: t('SAT'), translateLabel: true },
          {
            id: 'military-installations',
            label: t('SITE'),
            translateLabel: true,
          },
        ]
      : [
          { id: 'flights', label: t('FLT'), translateLabel: true },
          { id: 'military', label: t('MIL'), translateLabel: true },
          // i18n-ignore — AIS is a universal maritime protocol acronym (translate="no").
          { id: 'ais-live-vessels', label: 'AIS', translateLabel: false },
          {
            id: 'military-installations',
            label: t('SITE'),
            translateLabel: true,
          },
        ];

  let unknownCount = 0;
  const tiles = [];

  for (const spec of specs) {
    const snap = snapshotById.get(spec.id) || null;
    const snapSource = snap?.source
      ? sourceStatusLabel(snap.source, snap.sourceStatus)
      : null;

    // 1. Disabled layer always reads OFF, even if Contacts is on.
    const enabled = hasLayerCheck
      ? services.isLayerEnabled(spec.id) !== false
      : true;
    const layer = layerServiceFor(services, spec.id);
    const layerEnabled =
      enabled &&
      (typeof layer?.isEnabled !== 'function' || layer.isEnabled() !== false);
    if (!layerEnabled) {
      tiles.push({
        id: spec.id,
        label: spec.label,
        translateLabel: spec.translateLabel,
        count: '—',
        capped: false,
        unknown: false,
        off: true,
        source: t('OFF'),
      });
      continue;
    }

    // 2. Contacts genuinely unavailable/stale (`count === null`) outranks direct counts.
    // A healthy empty 250 km cohort (`count === 0`, `relationship: 'UNKNOWN'`) falls through.
    if (snap && snap.count === null) {
      unknownCount += 1;
      tiles.push({
        id: spec.id,
        label: spec.label,
        translateLabel: spec.translateLabel,
        count: '?',
        capped: false,
        unknown: true,
        off: false,
        source: snapSource || '—',
      });
      continue;
    }

    // 3. Direct layer query at the selected radius.
    const direct = countDirectCohort.call(
      this,
      spec.id,
      domain,
      centerPos,
      radiusM,
      info,
      subjectLayerId,
      subjectId,
    );

    if (direct.status === 'ok') {
      tiles.push({
        id: spec.id,
        label: spec.label,
        translateLabel: spec.translateLabel,
        count: direct.capped
          ? `${formatNumber(direct.count)}+`
          : String(direct.count),
        capped: direct.capped,
        unknown: false,
        off: false,
        source: snapSource || layerSourceName(services, spec.id) || '—',
      });
      continue;
    }

    const canReuseCohort = snapshotCohortMatchesWindow(
      this,
      snapshot,
      snap,
      centerPos,
      radiusM,
    );

    if (direct.status === 'error') {
      if (canReuseCohort && Number.isFinite(snap?.count)) {
        const snapCapped = snap.truncated === true || snap.complete === false;
        tiles.push({
          id: spec.id,
          label: spec.label,
          translateLabel: spec.translateLabel,
          count: snapCapped
            ? `${formatNumber(snap.count)}+`
            : String(snap.count),
          capped: snapCapped,
          unknown: false,
          off: false,
          source: snapSource || '—',
        });
      } else {
        unknownCount += 1;
        tiles.push({
          id: spec.id,
          label: spec.label,
          translateLabel: spec.translateLabel,
          count: '?',
          capped: false,
          unknown: true,
          off: false,
          source: snapSource || layerSourceName(services, spec.id) || '—',
        });
      }
      continue;
    }

    // Direct query method not wired (minimal stub): only reuse snapshot when
    // this cohort's actual center and radius match the selected ring.
    if (canReuseCohort && Number.isFinite(snap?.count)) {
      const snapCapped = snap.truncated === true || snap.complete === false;
      tiles.push({
        id: spec.id,
        label: spec.label,
        translateLabel: spec.translateLabel,
        count: snapCapped ? `${formatNumber(snap.count)}+` : String(snap.count),
        capped: snapCapped,
        unknown: false,
        off: false,
        source: snapSource || '—',
      });
    } else {
      tiles.push({
        id: spec.id,
        label: spec.label,
        translateLabel: spec.translateLabel,
        count: '—',
        capped: false,
        unknown: false,
        off: false,
        source: snapSource || layerSourceName(services, spec.id) || '—',
      });
    }
  }

  return { tiles, unknownCount };
}

function layerSourceName(services, layerId) {
  return layerServiceFor(services, layerId)?.source ?? null;
}

function countDirectCohort(
  cohortId,
  domain,
  centerPos,
  radiusM,
  info,
  subjectLayerId,
  subjectId,
) {
  const services = this.services || {};
  if (cohortId === 'military-installations' && domain === 'satellite') {
    if (typeof services.militaryInstallationsLayer?.getNearby !== 'function')
      return { status: 'no-method', count: null, capped: false };
    try {
      const result = orbitalSitesInReach.call(this, info);
      if (result.queryFailed) {
        return { status: 'error', count: null, capped: false };
      }
      return { status: 'ok', count: result.entries.length, capped: false };
    } catch {
      return { status: 'error', count: null, capped: false };
    }
  }
  if (!centerPos) return { status: 'no-method', count: null, capped: false };

  if (cohortId === 'flights' || cohortId === 'military') {
    const layer =
      cohortId === 'military'
        ? services.militaryFlightsLayer
        : services.flightsLayer;
    if (typeof layer?.getNearby !== 'function')
      return { status: 'no-method', count: null, capped: false };
    try {
      const items =
        layer.getNearby(centerPos, radiusM, NEARBY_TILE_QUERY_CAP, {
          includeHidden: true,
        }) || [];
      const capped = items.length >= NEARBY_TILE_QUERY_CAP;
      let count = 0;
      for (const item of items) {
        const id = String(item?.icao24 || item?.id || '')
          .trim()
          .toLowerCase();
        if (cohortId === subjectLayerId && id && id === subjectId) continue;
        count += 1;
      }
      return { status: 'ok', count, capped };
    } catch {
      return { status: 'error', count: null, capped: false };
    }
  }

  if (cohortId === 'ais-live-vessels') {
    const layer = services.aisLiveVesselsLayer;
    if (typeof layer?.getNearby !== 'function')
      return { status: 'no-method', count: null, capped: false };
    try {
      const items =
        layer.getNearby(centerPos, radiusM, NEARBY_TILE_QUERY_CAP) || [];
      const capped = items.length >= NEARBY_TILE_QUERY_CAP;
      let count = 0;
      for (const item of items) {
        const id = String(item?.id ?? '')
          .trim()
          .toLowerCase();
        if (cohortId === subjectLayerId && id && id === subjectId) continue;
        count += 1;
      }
      return { status: 'ok', count, capped };
    } catch {
      return { status: 'error', count: null, capped: false };
    }
  }

  if (cohortId === 'military-installations') {
    const layer = services.militaryInstallationsLayer;
    if (typeof layer?.getNearby !== 'function')
      return { status: 'no-method', count: null, capped: false };
    try {
      const items =
        layer.getNearby(centerPos, radiusM, NEARBY_TILE_QUERY_CAP) || [];
      const capped = items.length >= NEARBY_TILE_QUERY_CAP;
      return { status: 'ok', count: items.length, capped };
    } catch {
      return { status: 'error', count: null, capped: false };
    }
  }

  if (cohortId === 'satellites') {
    const layer = services.satellitesLayer;
    if (typeof layer?.getNearestPositions !== 'function')
      return { status: 'no-method', count: null, capped: false };
    if (!isSatelliteClassShown(layer, null))
      return { status: 'ok', count: 0, capped: false };
    try {
      const items =
        layer.getNearestPositions(centerPos, NEARBY_TILE_QUERY_CAP, {
          excludeIds: subjectId ? [info?.noradId ?? subjectId] : [],
          excludeClasses: ['debris'],
        }) || [];
      let count = 0;
      let maxDistanceM = -Infinity;
      for (const item of items) {
        if (!Number.isFinite(item?.distanceM)) continue;
        if (item.distanceM > maxDistanceM) maxDistanceM = item.distanceM;
        if (radiusM !== Infinity && item.distanceM > radiusM) continue;
        count += 1;
      }
      // Since getNearestPositions returns sorted nearest globally, the
      // in-radius count is only truncated if all `cap` entries stayed <= radiusM.
      const capped =
        items.length >= NEARBY_TILE_QUERY_CAP &&
        (radiusM === Infinity ||
          (Number.isFinite(maxDistanceM) && maxDistanceM <= radiusM));
      return { status: 'ok', count, capped };
    } catch {
      return { status: 'error', count: null, capped: false };
    }
  }

  return { status: 'no-method', count: null, capped: false };
}

/**
 * Switch the active bridge to another vessel without leaving the bridge.
 * Never calls `trackById` (`updateVessel` exits the bridge on any follow) and
 * updates `this.subjectId` in the same tick as `selectById`.
 * @param {string|number} id
 * @returns {boolean} True when the bridge switched to `id`.
 */
export function switchBridgeVessel(id) {
  if (!this.active || this.destroyed || this.subjectKind !== 'vessel')
    return false;
  if (!isLayerOn(this, 'ais-live-vessels')) return false;
  const targetId = String(id ?? '').trim();
  if (!targetId || targetId === String(this.subjectId)) return false;
  const layer = this.services?.aisLiveVesselsLayer;
  if (typeof layer?.selectById !== 'function') return false;
  if (!layer.selectById(targetId)) return false;
  const info = this.readVesselInfo();
  if (!info || String(info.id) !== targetId) return false;

  layer.setCockpitSubject?.(info.id);
  this.subjectId = info.id;
  this.vesselFix = null;
  this.vesselWaterline = null;
  this.cockpitAnchorValid = false;
  if (Number.isFinite(info.track)) {
    this.heading = normalizeHeading(info.track);
  }
  this.resetLook({ immediate: true });
  this.lastFrameMs = performance.now();
  this.lastCameraUpdateMs = 0;
  this.lastHudUpdateMs = 0;
  this.lastContextUpdateMs = 0;
  this.onRide?.('ais-live-vessels');
  this.dispatchCockpitModeChanged(true, info);

  const trackHeading = formatHeadingReadout(info.track ?? 0);
  this.signalItems = (this.signalItems ?? []).filter(
    (item) => item.key !== 'track',
  );
  this.signalSignatures?.delete('track');
  this.pushCockpitSignal(
    'track',
    'track',
    t('TRACK ACQUIRED'),
    info.trackSource === 'course'
      ? t('{label} · COURSE {heading}°', {
          context: 'vessel',
          label: info.name,
          heading: trackHeading,
        })
      : info.trackSource === 'heading'
        ? t('{label} · HEADING {heading}°', {
            label: info.name,
            heading: trackHeading,
          })
        : t('{label} · NO HEADING', { label: info.name }),
  );
  this.updateHud(info, performance.now(), true);
  return true;
}

/**
 * Ride a nearby contact from any built-in domain (ring step or Live Signals
 * row click). Verifies the owning layer is still enabled before riding, and
 * treats clicking the already-ridden entity as a camera-safe no-op.
 * @param {string} layerId
 * @param {string|number} id
 * @param {{origin?: string, fromRingStep?: boolean}} [options]
 * @returns {boolean}
 */
export function rideNearby(
  layerId,
  id,
  { origin = 'user', fromRingStep = false } = {},
) {
  if (
    this.destroyed ||
    !this.active ||
    !layerId ||
    id === null ||
    id === undefined
  )
    return false;
  const targetId = String(id).trim();
  if (!targetId) return false;

  // Never ride a retained ring member whose owning layer has been turned off.
  if (!isLayerOn(this, layerId)) return false;

  let changed = false;
  let attempted = false;
  if (layerId === 'flights' || layerId === 'military') {
    if (
      this.subjectKind === 'vessel' ||
      this.subjectKind === 'satellite' ||
      this.subjectProvider
    )
      return false;
    const current = this.readAircraftInfo?.();
    const currentKey = current
      ? nearbyMemberKey(
          current.layerId === 'military' ? 'military' : 'flights',
          current.icao24 || current.id,
        )
      : '';
    const requestedKey = nearbyMemberKey(layerId, targetId);
    if (currentKey && currentKey === requestedKey) {
      // Already riding this flight: keep Cockpit camera ownership untouched.
      if (this.nearbyRing) {
        const idx = this.nearbyRing.members.findIndex(
          (m) => m.key === requestedKey,
        );
        if (idx >= 0) this.nearbyRing = { ...this.nearbyRing, cursor: idx };
      }
      return true;
    }

    attempted = true;
    this.contextNavigationDeadlineMs = performance.now() + 1500;
    if (
      isContactsOn(this) &&
      typeof this.services?.militaryAwarenessLayer?.focusTarget === 'function'
    ) {
      changed = Boolean(
        this.services.militaryAwarenessLayer.focusTarget(layerId, targetId, {
          origin,
        }),
      );
    } else {
      const layer =
        layerId === 'military'
          ? this.services?.militaryFlightsLayer
          : this.services?.flightsLayer;
      changed = Boolean(layer?.trackById?.(targetId, { origin }));
    }
    if (!changed) {
      this.contextNavigationDeadlineMs = 0;
    } else {
      this._adoptTrackedEntity(performance.now());
    }
  } else if (layerId === 'ais-live-vessels') {
    if (this.subjectKind === 'vessel' && String(this.subjectId) === targetId)
      return true;
    attempted = true;
    changed = switchBridgeVessel.call(this, targetId);
  } else if (layerId === 'satellites') {
    if (this.subjectKind === 'satellite' && String(this.subjectId) === targetId)
      return true;
    attempted = true;
    changed = Boolean(this.rideOrbitalSatellite?.(targetId));
  }

  // Record 15s failed-ride suppression for direct roster/signal hops too so
  // an unrideable contact is immediately dropped and stays excluded on refresh.
  if (attempted && !changed && !fromRingStep) {
    const failedKey = nearbyMemberKey(layerId, targetId);
    markFailedRideKey(this, failedKey);
    if (this.nearbyRing) {
      const idx = this.nearbyRing.members.findIndex((m) => m.key === failedKey);
      if (idx >= 0 && idx !== this.nearbyRing.cursor) {
        const members = this.nearbyRing.members.filter((_, i) => i !== idx);
        const cursor =
          idx < this.nearbyRing.cursor
            ? Math.max(0, this.nearbyRing.cursor - 1)
            : Math.min(members.length - 1, this.nearbyRing.cursor);
        this.nearbyRing = { ...this.nearbyRing, members, cursor };
      }
    }
    const domain = nearbyDomainFor.call(this, this.lastSubjectInfo);
    const info =
      domain === 'vessel'
        ? this.readVesselInfo?.()
        : domain === 'satellite'
          ? this.readSatelliteInfo?.()
          : this.readAircraftInfo?.();
    if (info && typeof this.updateContext === 'function') {
      this.updateContext(info, this.heading, { skipRefresh: true });
    }
    return false;
  }

  if (changed && !fromRingStep && this.nearbyRing) {
    const domain = nearbyDomainFor.call(this, this.lastSubjectInfo);
    const info =
      domain === 'vessel'
        ? this.readVesselInfo()
        : domain === 'satellite'
          ? this.readSatelliteInfo()
          : this.readAircraftInfo();
    const subject = subjectDescriptorFromInfo.call(this, domain, info);
    if (subject) {
      const layerFilter = this.nearbyRing.layerFilter ?? null;
      const jumped = jumpNearbyRing(this.nearbyRing, subject, () => {
        clearFailedNearbyRides.call(this);
        return queryNearbyCandidates.call(
          this,
          domain,
          subject.position,
          nearbyRadiusM(domain, getNearbyRadiusIndex.call(this, domain)),
          { layerFilter },
        );
      });
      this.nearbyRing = jumped.ring;
      if (jumped.rebuilt) this._nearbyLastRefreshAt = performance.now();
    }
    // Vessel and satellite ride helpers already refreshed the HUD/context.
    if (info && domain === 'aircraft') {
      this.updateContext(info, this.heading, { skipRefresh: true });
    }
  }

  return changed;
}

/**
 * Step the nearby ring by `direction` (+1 Next, -1 Prev), honoring optional
 * `targetLayer` and `aircraftClass` voice filters. Rejects incompatible
 * filters immediately on non-matching domains. On an empty ring, Next walks
 * up the radius ladder to the first rung with a neighbour, adopts that radius
 * and rides the nearest.
 */
export function stepNearby(direction, options = {}) {
  if (this.destroyed || !this.active || this.subjectProvider) return false;
  const domain = this.subjectKind || 'aircraft';
  if (!NEARBY_DOMAINS[domain]) return false;

  const explicitTargetLayer = options.targetLayer || null;
  const targetLayer =
    explicitTargetLayer ||
    (domain === 'aircraft' ? this.nearbyLayerFilter || null : null);
  const aircraftClass = options.aircraftClass || null;

  // Reject incompatible voice filters rather than discarding them and hopping
  // onto an unrelated ship or satellite.
  if (aircraftClass && domain !== 'aircraft') return false;
  if (targetLayer && !DOMAIN_LAYERS[domain]?.has(targetLayer)) return false;

  const info =
    domain === 'vessel'
      ? this.readVesselInfo()
      : domain === 'satellite'
        ? this.readSatelliteInfo()
        : this.readAircraftInfo();
  if (!info) return false;

  const nowMs = Number.isFinite(options.nowMs)
    ? options.nowMs
    : performance.now();
  const ring = syncNearbyRing.call(this, domain, info, { nowMs });
  if (!ring) return false;

  // If an explicit voice targetLayer differs from the active tile filter used
  // to build `ring` (e.g. "next military" while FLT is toggled on), build a
  // stepping ring queried for that explicit layer so matching contacts are not
  // hidden by the tile filter.
  const usesOverrideRing =
    domain === 'aircraft' &&
    Boolean(explicitTargetLayer) &&
    (ring.layerFilter ?? null) !== explicitTargetLayer;
  let stepRing = ring;
  if (usesOverrideRing) {
    const anchor = subjectDescriptorFromInfo.call(this, domain, info);
    if (!anchor) return false;
    const overrideCandidates = queryNearbyCandidates.call(
      this,
      domain,
      anchor.position,
      ring.radiusM,
      { layerFilter: explicitTargetLayer },
    );
    stepRing = buildNearbyRing({
      domain,
      anchor,
      candidates: overrideCandidates,
      radiusIndex: ring.radiusIndex,
      layerFilter: explicitTargetLayer,
    });
  }

  const filter =
    domain === 'aircraft' && (targetLayer || aircraftClass)
      ? (member) => {
          if (targetLayer && member.layerId !== targetLayer) return false;
          if (aircraftClass && !aircraftClassMatches(member, aircraftClass))
            return false;
          return true;
        }
      : null;

  const origin = options.origin || 'user';
  const tryRide = (member) => {
    const ok = rideNearby.call(this, member.layerId, member.id, {
      origin,
      fromRingStep: true,
    });
    if (!ok) markFailedRideKey(this, member.key);
    return ok;
  };

  this._nearbyStepping = true;
  let result;
  try {
    // No eligible neighbour in the current ring under the active filter: Prev
    // does nothing; Next walks up the radius ladder (matching Contact card UI).
    const hasEligibleNeighbor = Boolean(
      previewNearbyStep(stepRing, direction, filter),
    );
    if (!hasEligibleNeighbor) {
      if (direction < 0) return false;
      const anchor = subjectDescriptorFromInfo.call(this, domain, info);
      if (!anchor) return false;
      const ringLayerFilter = stepRing.layerFilter ?? null;
      const widened = widenNearbyRing({
        ring: stepRing,
        anchor,
        candidatesAtRadius: (radiusM) =>
          queryNearbyCandidates.call(this, domain, anchor.position, radiusM, {
            layerFilter: ringLayerFilter,
          }),
        tryRide,
        filter,
      });
      if (widened.widened) {
        setNearbyRadiusIndex.call(this, domain, widened.radiusIndex);
        this.nearbyRing = usesOverrideRing ? null : widened.ring;
        this._nearbyLastRefreshAt = nowMs;
      }
      result = widened;
    } else {
      const stepped = stepNearbyRing(stepRing, direction, { tryRide, filter });
      if (usesOverrideRing) {
        if (stepped.ok) this.nearbyRing = null;
      } else {
        this.nearbyRing = stepped.ring;
      }
      result = stepped;
    }
  } finally {
    this._nearbyStepping = false;
  }

  const nextInfo =
    domain === 'vessel'
      ? this.readVesselInfo()
      : domain === 'satellite'
        ? this.readSatelliteInfo()
        : this.readAircraftInfo();
  // Skip a second ring refresh in the same step so the 2-miss counter only
  // advances once per refresh interval and dropped failed rides stay out.
  if (nextInfo)
    this.updateContext(nextInfo, this.heading, {
      skipRefresh: !usesOverrideRing,
    });
  return result.ok;
}

/**
 * Cycle the active domain's nearby radius pill. On a vessel bridge this
 * delegates to `cycleRadarRange()` so the radar button and the Contact radius
 * pill stay in sync both ways.
 */
export function cycleNearbyRadius() {
  if (this.destroyed || !this.active || this.subjectProvider) return false;
  const domain = this.subjectKind || 'aircraft';
  if (!NEARBY_DOMAINS[domain]) return false;

  if (domain === 'vessel') {
    this.cycleRadarRange();
    return true;
  }

  clearFailedNearbyRides.call(this);
  this._nearbyLastRefreshAt = -Infinity;
  const nextIndex = nextNearbyRadiusIndex(
    domain,
    getNearbyRadiusIndex.call(this, domain),
  );
  setNearbyRadiusIndex.call(this, domain, nextIndex);
  const info =
    domain === 'satellite'
      ? this.readSatelliteInfo() || this.lastSubjectInfo
      : this.readAircraftInfo() || this.lastSubjectInfo;
  if (info) {
    syncNearbyRing.call(this, domain, info, { forceRebuild: true });
    this.updateContext(info, this.heading, { skipRefresh: true });
  }
  return true;
}

/**
 * Toggle the aircraft Cockpit's cohort step filter (`'flights'` or `'military'`).
 * Clicking an active filter tile clears it back to all enabled aircraft layers.
 * Cross-domain tiles (`ais-live-vessels`, `military-installations`) and disabled
 * layers are ignored.
 * @param {string} layerId
 * @returns {boolean} True when the filter changed.
 */
export function toggleNearbyLayerFilter(layerId) {
  if (this.destroyed || !this.active || this.subjectProvider) return false;
  const domain = this.subjectKind || 'aircraft';
  if (domain !== 'aircraft') return false;
  if (layerId !== 'flights' && layerId !== 'military') return false;
  if (!isLayerOn(this, layerId)) return false;

  this.nearbyLayerFilter = this.nearbyLayerFilter === layerId ? null : layerId;
  const info = this.readAircraftInfo?.() || this.lastSubjectInfo;
  if (info) {
    // During CONTACT LOST keep the retained ring intact; otherwise rebuild so
    // the filter applies before the 24-neighbour cap.
    const keepRetained = this.contextView?.state === 'lost';
    this.updateContext(info, this.heading, { skipRefresh: keepRetained });
  }
  return true;
}
