const LOCAL_OVERLAY_MAX_DISTANCE_M = 14000000;
const LOCAL_OVERLAY_FADE_START_M = 250000;
const LOCAL_OVERLAY_FADE_START_RATIO =
  LOCAL_OVERLAY_FADE_START_M / LOCAL_OVERLAY_MAX_DISTANCE_M;

/** Shared ambient infrastructure card contract; the host owns projection and persistence. */
export function createInfrastructureOverlayEntry({
  id,
  source,
  position,
  title,
  details = [],
  accent,
  priority,
  cardStyle = null,
  variant = 'card',
  paintLane = null,
  maxDistance = LOCAL_OVERLAY_MAX_DISTANCE_M,
  distanceFadeStartRatio = null,
  altitudeFadeStart = null,
  altitudeFadeEnd = null,
  minAnchorSeparationPx = 0,
  gapPx = 15,
  leaderOffsetPx = 0,
  anchorRadiusPx = 0,
  minAnchorGapPx = 0,
  includeDetails = true,
}) {
  const resolvedMaxDistance =
    Number.isFinite(maxDistance) && maxDistance > 0
      ? maxDistance
      : LOCAL_OVERLAY_MAX_DISTANCE_M;
  const resolvedFadeRatio = Number.isFinite(distanceFadeStartRatio)
    ? distanceFadeStartRatio
    : resolvedMaxDistance === LOCAL_OVERLAY_MAX_DISTANCE_M
      ? LOCAL_OVERLAY_FADE_START_RATIO
      : 0.65;
  const resolvedVariant = variant === 'label' ? 'label' : 'card';
  return {
    id: String(id),
    source: source,
    position,
    variant: resolvedVariant,
    ...(cardStyle ? { cardStyle } : {}),
    ...(paintLane ? { paintLane } : {}),
    title: title,
    details: includeDetails && resolvedVariant === 'card' ? details : [],
    accent,
    priority,
    collisionGroup:
      resolvedVariant === 'label' ? 'ambient-label' : 'ambient-card',
    zIndex: paintLane === 'surface-marker' ? 5 : 30,
    interactive: false,
    minDistance: 0,
    maxDistance: resolvedMaxDistance,
    distanceFadeStartRatio: resolvedFadeRatio,
    ...(Number.isFinite(altitudeFadeStart) ? { altitudeFadeStart } : {}),
    ...(Number.isFinite(altitudeFadeEnd) ? { altitudeFadeEnd } : {}),
    ...(minAnchorSeparationPx > 0 ? { minAnchorSeparationPx } : {}),
    distanceScale: {
      near: 250000,
      nearValue: 1,
      far: 9000000,
      farValue: 0.62,
    },
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: Number.isFinite(gapPx) ? gapPx : 15,
    ...(leaderOffsetPx > 0 ? { leaderOffsetPx } : {}),
    // The drawn marker's radius: with it the host clears the marker on every
    // side instead of by the fixed gap (markerLabelClearance).
    ...(anchorRadiusPx > 0 ? { anchorRadiusPx, minAnchorGapPx } : {}),
    placement: 'above',
  };
}
