import { hexColor } from '../../render/color.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { rectangleHeight, rectangleWidth } from '../../geo/rectangle.js';
import {
  PI_OVER_TWO,
  TWO_PI,
  negativePiToPi,
  toDegrees,
} from '../../geo/vector.js';
import { formatNumber, getLocale, isolate, t, tn } from '../../i18n/index.js';
import {
  satelliteShortName,
  fireDetectionKey,
  accentForSeverity,
  formatFrpMw,
} from '../../data/firmsLabels.js';
import { FRP_RAMP, frpRampStop } from '../../data/firmsIntensity.js';
import {
  VIEW_PADDING,
  DETECTION_COLOR_STOPS,
  GLOW_SPRITE_PX,
  LABEL_MIN_SEP_PX,
} from './policy.js';
import { ICON_CULL_HEIGHT_M } from '../../data/iconSet.js';
import { cardClearance } from '../../overlays/worldOverlayTokens.js';

/** A fire's display id. Its index can change between snapshots. */
export function fireId(fire) {
  return `FIRE-${String(fire?.index ?? 0).padStart(5, '0')}`;
}

// Unknown intensity is outside the measured FRP ramp, including measured zero.
const UNKNOWN_FRP_STOP = Object.freeze({
  name: 'unknown',
  color: Object.freeze(hexColor('#94a3b8')),
});
const UNKNOWN_FRP_ACCENT = '148, 163, 184';

export function createModel({
  layerState,
  services,
  components,
  config,
  feed,
}) {
  const { fireAnchorHeight, fireAnchorPoint, fireAnchorHeightAt } =
    services.anchors;
  // A fire's anchor height, read into this rather than returned.
  const anchorHeight = new Float64Array(1);

  /**
   * Map one internal fire record (firmsAdapt.js shape) to a plain JSON-safe
   * analyst record (analyst query engine seam). Pure — no Cesium types.
   * Missing/unknown fields are null, never NaN/undefined. The id reuses the
   * layer's FIRE-##### pick-id convention (index keys pick ids and
   * context-store ids, so the two stay consistent).
   * @param {Object|null|undefined} fire - Internal fire record.
   * @returns {{id: string, lat: number|null, lon: number|null, frp: number|null,
   *   confidence: number|null, satellite: string|null, sensor: string|null,
   *   acqTime: number|null, source: string}}
   */

  function mapAnalystRecord(fire) {
    const num = (v) => (Number.isFinite(v) ? v : null);
    const text = (v) => {
      const t = String(v ?? '').trim();
      return t || null;
    };
    return {
      id: fireId(fire),
      key: fireDetectionKey(fire),
      lat: num(fire?.lat),
      lon: num(fire?.lon),
      frp: num(fire?.frp),
      confidence: num(fire?.confidence), // normalized 0..1 (firmsAdapt.normalizeConfidence)
      satellite: text(fire?.satellite) || text(fire?.sensor),
      sensor: text(fire?.sensor), // VIIRS, MODIS or GOES
      source: fireSource(fire),
      acqTime:
        Number.isFinite(fire?.acqMs) && fire.acqMs > 0 ? fire.acqMs : null, // epoch ms; 0 = unparseable → null
    };
  }

  /**
   * Expand a view rectangle by VIEW_PADDING per side and convert to degree
   * bounds with an explicit anti-meridian wrap flag. Returns null for
   * near-global views where clipping would be pointless.
   * @param {{west: number, south: number, east: number, north: number}} rect
   *   Camera view rectangle, radians.
   * @returns {?{west: number, south: number, east: number, north: number, wraps: boolean}}
   */

  function paddedDegreeBounds(rect) {
    const width = rectangleWidth(rect);
    const height = rectangleHeight(rect);
    if (width >= Math.PI * 1.85) return null;
    const padLon = width * VIEW_PADDING;
    const padLat = height * VIEW_PADDING;
    const south = Math.max(-PI_OVER_TWO, rect.south - padLat);
    const north = Math.min(PI_OVER_TWO, rect.north + padLat);
    let west = rect.west - padLon;
    let east = rect.east + padLon;
    let wraps;
    if (width + padLon * 2 >= TWO_PI) {
      west = -Math.PI;
      east = Math.PI;
      wraps = false;
    } else {
      west = negativePiToPi(west);
      east = negativePiToPi(east);
      wraps = west > east;
    }
    return {
      west: toDegrees(west),
      south: toDegrees(south),
      east: toDegrees(east),
      north: toDegrees(north),
      wraps,
    };
  }

  /** Point-in-bounds test in degrees, anti-meridian aware. */

  function boundsContainPoint(bounds, lat, lon) {
    if (lat < bounds.south || lat > bounds.north) return false;
    if (bounds.wraps) return lon >= bounds.west || lon <= bounds.east;
    return lon >= bounds.west && lon <= bounds.east;
  }

  /** Cell-rectangle/bounds intersection test in degrees, anti-meridian aware. */

  function cellIntersectsBounds(cell, gridDegrees, bounds) {
    if (
      cell.latCell + gridDegrees < bounds.south ||
      cell.latCell > bounds.north
    )
      return false;
    const west = cell.lonCell;
    const east = cell.lonCell + gridDegrees;
    if (bounds.wraps) return east >= bounds.west || west <= bounds.east;
    return east >= bounds.west && west <= bounds.east;
  }

  function heatScore(cell) {
    return (
      cell.intensity + cell.count * 0.8 + cell.night * 0.6 + cell.maxFrp * 0.12
    );
  }

  /**
   * The ramp stop for a fire radiative power (stepped, weakest first).
   * Intensity alone drives the color: confidence feeds the card text and the
   * switch, brightness is unreliable (saturates at 367 K).
   * @param {number} frp - Megawatts.
   * @returns {{name: string, minFrp: number, color: number[]}}
   */

  function frpColorStop(frp) {
    if (!Number.isFinite(frp)) return UNKNOWN_FRP_STOP;
    const name = frpRampStop(frp).name;
    return (
      DETECTION_COLOR_STOPS.find((stop) => stop.name === name) ||
      DETECTION_COLOR_STOPS[0]
    );
  }

  /**
   * Pick a sprite color stop for one detection from its FRP on the shared ramp.
   * @param {Object} fire - Detection record.
   * @returns {{name: string, color: number[]}}
   */

  function detectionColorStop(fire) {
    return frpColorStop(fire?.frp);
  }

  /** FRP → core marker pixel size, clamped to 8..28px. */

  function frpPixelSize(frp) {
    return Math.max(
      8,
      Math.min(28, Math.round(8 + Math.sqrt(Math.max(0, frp)) * 2)),
    );
  }

  /** Quantize a core size to a 2px bucket so the sprite cache stays tiny. */

  function sizeBucket(coreSize) {
    return Math.max(8, Math.min(28, Math.round(coreSize / 2) * 2));
  }

  /**
   * Build (and cache) a radial-glow sprite: hot near-white center fading
   * through the stop color to a transparent edge. The glow lives in the
   * sprite itself because global bloom defaults OFF. One raster per color
   * (GLOW_SPRITE_PX); each fire draws it at its own size.
   * @param {{name: string, color: number[]}} stop - Color stop.
   * @returns {string} PNG data URL.
   */

  function glowSprite(stop) {
    const cached = layerState.glowSpriteCache.get(stop.name);
    if (cached) return cached;

    const dimension = GLOW_SPRITE_PX;
    const canvas = document.createElement('canvas');
    canvas.width = dimension;
    canvas.height = dimension;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const radius = dimension / 2;
    const rgb = [
      Math.round(stop.color[0] * 255),
      Math.round(stop.color[1] * 255),
      Math.round(stop.color[2] * 255),
    ].join(',');
    const gradient = context.createRadialGradient(
      radius,
      radius,
      0,
      radius,
      radius,
      radius,
    );
    gradient.addColorStop(0, 'rgba(255,255,235,0.95)');
    gradient.addColorStop(0.25, `rgba(${rgb},0.9)`);
    gradient.addColorStop(0.55, `rgba(${rgb},0.35)`);
    gradient.addColorStop(1, `rgba(${rgb},0)`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, dimension, dimension);

    const dataUrl = canvas.toDataURL('image/png');
    layerState.glowSpriteCache.set(stop.name, dataUrl);
    return dataUrl;
  }

  /**
   * Lazily-cached ECEF anchor at the shared ground floor (DEM/mesh cell
   * + lift) when the floor is warm, else ellipsoid height 0 (owner field
   * finding 2026-07-21: height-0 anchors read as buried under high terrain at
   * close/oblique zoom). Warm-cache read only — floors are warmed in batch by
   * renderDetections for the close band; everything else (cell-band context
   * registrations, detectable objects) just rides whatever is already warm.
   * Fires are static and floor cells latch, so each detection re-allocates at
   * most once per floor state (cold 0 → warm DEM). Rendering stays depth-test
   * free either way (contacts are ALWAYS visible — never below the surface,
   * slightly above is fine).
   * @param {Object} fire - Detection record.
   * @returns {{x: number, y: number, z: number}} ECEF.
   */

  function firePosition(fire) {
    // Its floor point, kept with it: the keys of its cell are worked out once,
    // not on every frame.
    // Kept with the anchors that made it: another model's fires read
    // another floor.
    let point = fire._anchorPoint;
    if (
      !point ||
      fire._anchorPointOf !== fireAnchorHeightAt ||
      point.lat !== fire.lat ||
      point.lon !== fire.lon
    ) {
      point = fire._anchorPoint =
        fireAnchorPoint && fireAnchorHeightAt
          ? fireAnchorPoint(fire.lat, fire.lon)
          : null;
      fire._anchorPointOf = fireAnchorHeightAt;
    }
    let height;
    if (point) {
      fireAnchorHeightAt(point, anchorHeight);
      height = anchorHeight[0];
    } else height = fireAnchorHeight(fire.lat, fire.lon);
    if (!fire.position || fire.positionHeight !== height) {
      fire.position = fromDegrees(fire.lon, fire.lat, height);
      fire.positionHeight = height;
    }
    return fire.position;
  }

  /**
   * The anchor already built for a detection, without the floor lookup;
   * for the far marker band, where floors are never warmed and the height
   * difference is invisible, so tens of thousands of markers skip a cache
   * read each per rebuild. Builds one through {@link firePosition} once.
   * @param {Object} fire - Detection record.
   * @returns {{x: number, y: number, z: number}} ECEF.
   */

  function fireBuiltPosition(fire) {
    return fire.position ?? firePosition(fire);
  }

  /**
   * Occlusion-test anchor for one detection. Returns the render position
   * outright for anchors comfortably above the ellipsoid (the common case) and
   * a lazily-cached lifted point otherwise, the point the icon set's GPU
   * horizon test judges a fire row at (ICON_CULL_LIFT), so a card shows exactly
   * when its sprite does. In negative-geoid coastal regions the floored anchor
   * lands tens of metres BELOW the WGS84 ellipsoid, which the occluder judges
   * beyond the horizon while true-surface neighbours stay visible. This NEVER
   * feeds rendering: the datum-correct anchor from {@link firePosition} is what
   * the sprite and the card are drawn at.
   * @param {Object} fire - Detection record.
   * @param {{x: number, y: number, z: number}} [position] Its render anchor, if at hand.
   * @returns {{x: number, y: number, z: number}} ECEF.
   */

  function fireCullPosition(fire, position = firePosition(fire)) {
    if (fire.positionHeight >= ICON_CULL_HEIGHT_M) return position;
    if (!fire.cullPosition) {
      fire.cullPosition = fromDegrees(fire.lon, fire.lat, ICON_CULL_HEIGHT_M);
    }
    return fire.cullPosition;
  }

  /**
   * Occlusion-test anchor for an aggregated heat cell. Cell centers are built at
   * height 0 (exactly on the ellipsoid), which the occluder treats as a limb
   * boundary case, so they get the same lift as sub-ellipsoid fire anchors.
   * @param {number} lon - Cell center longitude in degrees.
   * @param {number} lat - Cell center latitude in degrees.
   * @returns {{x: number, y: number, z: number}} ECEF.
   */

  function cellCullPosition(lon, lat) {
    return fromDegrees(lon, lat, ICON_CULL_HEIGHT_M);
  }

  /**
   * True when `screen` is at least LABEL_MIN_SEP_PX away from every accepted
   * screen position (greedy declutter accept test).
   * @param {Array<{x: number, y: number}>} accepted - Accepted label positions.
   * @param {{x: number, y: number}} screen - Candidate window coordinates.
   * @returns {boolean}
   */

  function screenSeparated(accepted, screen) {
    const minSq = LABEL_MIN_SEP_PX * LABEL_MIN_SEP_PX;
    for (let i = 0; i < accepted.length; i += 1) {
      const dx = screen.x - accepted[i].x;
      const dy = screen.y - accepted[i].y;
      if (dx * dx + dy * dy < minSq) return false;
    }
    return true;
  }

  /**
   * Card model for a click-selected fire — the full-detail card, drawn last
   * (on top) and never distance-faded by the overlay.
   * Exported for unit tests.
   * @param {Object} fire - Detection record.
   * @param {number} nowMs - Epoch milliseconds ages count back from.
   * @returns {Object} firmsLabels entry.
   */

  function buildSelectedFireCard(fire, nowMs) {
    const meta = [
      Number.isFinite(fire.confidence)
        ? t('{value} conf', {
            value: confidenceLabel(confidenceBucket(fire.confidence)),
          })
        : t('confidence not published'),
    ];
    if (fire.acqMs > 0) {
      const age = formatAgeLabel(nowMs - fire.acqMs);
      if (age) meta.push(t('{value} ago', { value: age }));
    }
    const sat = satelliteShortName(fire.satellite);
    meta.push(
      sat ? `${fire.sensor || 'VIIRS'} ${sat}` : fire.sensor || t('sensor n/a'),
    );
    return {
      id: `selected-fire:${fireDetectionKey(fire)}`,
      actionable: true,
      position: firePosition(fire),
      // Host-side horizon test uses this instead of the render anchor.
      cullPosition: fireCullPosition(fire),
      gapPx: frpPixelSize(fire.frp),
      accent: Number.isFinite(fire.frp)
        ? accentForSeverity(detectionColorStop(fire).name)
        : UNKNOWN_FRP_ACCENT,
      title:
        fire.provider === 'conae-goes'
          ? t('THERMAL DETECTION · {frp}', { frp: frpLabel(fire.frp) })
          : t('FIRE · {frp}', { frp: frpLabel(fire.frp) }),
      details: [
        meta.join(' · '),
        formatLatLonLabel(fire.lat, fire.lon) +
          (fire.night ? ` · ${t('NIGHT')}` : ''),
        ...(fire.provider === 'conae-goes'
          ? [t('CONAE GOES · thermal anomaly, not a confirmed wildfire')]
          : []),
      ],
      selected: true,
      priority: Number.MAX_SAFE_INTEGER,
    };
  }

  /**
   * Card model for an ambient fire detection, e.g. title "▲ 47 MW", detail
   * "high · 14h · N20". Ages are computed against each detection's acquisition
   * time — with the live feed everything reads under 24 h (and a stale cache
   * reads truthfully old); `nowMs` is the time ages count back from, the end
   * of the window shown (see {@link ageReferenceMs}). Exported for unit tests.
   * @param {{fire: Object, position: {x: number, y: number, z: number}}} candidate - Label candidate.
   * @param {number} nowMs - Epoch milliseconds ages count back from.
   * @returns {Object} firmsLabels entry.
   */

  function buildFireCard(candidate, nowMs) {
    const fire = candidate.fire;
    const meta = [
      Number.isFinite(fire.confidence)
        ? confidenceLabel(confidenceBucket(fire.confidence))
        : t('confidence n/a'),
    ];
    if (fire.acqMs > 0) {
      const age = formatAgeLabel(nowMs - fire.acqMs);
      if (age) meta.push(age);
    }
    const sat = satelliteShortName(fire.satellite) || fire.sensor;
    if (sat) meta.push(sat);
    if (fire.provider === 'conae-goes') meta.push('CONAE');
    return {
      id: `fire:${fireDetectionKey(fire)}`,
      actionable: true,
      position: candidate.position,
      cullPosition: candidate.cullPosition || candidate.position,
      gapPx: frpPixelSize(fire.frp),
      accent: Number.isFinite(fire.frp)
        ? accentForSeverity(detectionColorStop(fire).name)
        : UNKNOWN_FRP_ACCENT,
      title: t('▲ {frp}', { frp: frpLabel(fire.frp) }),
      details: [meta.join(' · ')],
      selected: false,
      priority: Number(fire.frp) || 0,
    };
  }

  /**
   * Card model for an aggregated heat cell, e.g. title "14 FIRES", detail
   * "max 210 MW · new 3h". Accent comes from the candidate (renderHeat sets
   * it with {@link cellCardAccent}). Exported for unit tests.
   * @param {{cell: Object, position: {x: number, y: number, z: number}, accent: string}} candidate
   * @param {number} nowMs - Epoch milliseconds ages count back from.
   * @returns {Object} firmsLabels entry.
   */

  function buildCellCard(candidate, nowMs) {
    const cell = candidate.cell;
    const title = cell.hasConae
      ? tn(cell.count, '{count} DETECTION', '{count} DETECTIONS', {
          count: formatNumber(cell.count),
        })
      : tn(cell.count, '{n} fire', '{n} fires', {
          n: cell.count,
        }).toLocaleUpperCase(getLocale());
    const parts = [
      Number.isFinite(cell.maxFrp)
        ? t('max {value} MW', { value: formatFrpLabel(cell.maxFrp) })
        : t('FRP n/a'),
    ];
    if (cell.newestAcqMs > 0) {
      const age = formatAgeLabel(nowMs - cell.newestAcqMs);
      if (age) parts.push(t('new {value}', { value: age }));
    }
    return {
      id: `cell:${cell.latCell ?? 'x'}:${cell.lonCell ?? 'x'}`,
      position: candidate.position,
      cullPosition: candidate.cullPosition || candidate.position,
      gapPx: 10,
      accent:
        candidate.accent ||
        (Number.isFinite(cell.maxFrp)
          ? accentForSeverity(FRP_RAMP[0].name)
          : UNKNOWN_FRP_ACCENT),
      title,
      details: [parts.join(' · ')],
      selected: false,
      priority: Number(cell.maxFrp) || 0,
    };
  }

  /**
   * Add the host-owned layout/fade/collision fields to a source-formatted FIRMS
   * card. Selected fires share the collision domain so their protected rect
   * excludes ambient cards, but bypass both the 18-card cohort and distance fade.
   * @param {Object} card Source-formatted card.
   * @param {number} fadeDistance Current LOD fade distance in metres.
   * @returns {Object}
   */

  function applyFirmsOverlayPolicy(card, fadeDistance) {
    const selected = card?.selected === true;
    return {
      ...card,
      variant: selected ? 'selected' : 'card',
      protected: selected,
      collisionGroup: 'ambient-card',
      cardStyle: 'tactical',
      // A selected card's leader starts close to its tight renderer-owned bracket.
      ...cardClearance(Number(card?.gapPx) || 10, {
        leaderInsetPx: selected ? 10 : 6,
      }),
      maxDistance: selected ? Number.POSITIVE_INFINITY : fadeDistance,
      distanceFadeStartRatio: 0.7,
      edgeFade: 'keyhole',
      horizonCull: true,
      terrainOcclusion: false,
      // Aggregate cells omit actionable because they do not identify one fire.
      interactive: card?.actionable === true,
    };
  }

  /**
   * Cell card accent: the cell's strongest fire on the FRP ramp, the same
   * color its markers take once the camera is close enough to show them.
   * @param {{maxFrp?: number}} cell - Aggregated cell.
   * @returns {string} "r, g, b" accent string.
   */

  function cellCardAccent(cell) {
    return Number.isFinite(cell?.maxFrp)
      ? accentForSeverity(frpColorStop(cell.maxFrp).name)
      : UNKNOWN_FRP_ACCENT;
  }

  /** Coordinate line like "30.512°N 75.831°E". */

  function formatLatLon(lat, lon) {
    const latPart = `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? 'N' : 'S'}`;
    const lonPart = `${Math.abs(lon).toFixed(3)}°${lon >= 0 ? 'E' : 'W'}`;
    return `${latPart} ${lonPart}`;
  }

  function formatFrp(frp) {
    return formatFrpMw(frp);
  }

  function frpLabel(frp) {
    return Number.isFinite(frp)
      ? t('{value} MW', { value: formatFrpLabel(frp) })
      : t('FRP n/a');
  }

  function fireSource(fire) {
    return fire?.provider === 'conae-goes' ? 'CONAE GOES' : 'NASA FIRMS';
  }

  function detectionLabel(fire) {
    // FIRMS context/tool labels are English data; speech.js translates at paint.
    if (fire.provider !== 'conae-goes')
      return `Fire · FRP ${formatFrpMw(fire.frp)} MW`;
    const frp = Number.isFinite(fire.frp)
      ? t('FRP {value}', { value: frpLabel(fire.frp) })
      : frpLabel(fire.frp);
    return t('Thermal detection · {frp}', { frp });
  }

  /** formatFrp for a card, with the locale's decimal separator ("4,9"). */

  function formatFrpLabel(frp) {
    const text = formatFrpMw(frp);
    const digits = text.includes('.') ? 1 : 0;
    return formatNumber(Number(text), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      useGrouping: false,
    });
  }

  /** formatLatLon for a card: "8,389° ю. ш. 44,162° з. д." in Russian. */

  function formatLatLonLabel(lat, lon) {
    const amount = (value) =>
      formatNumber(Math.abs(value), {
        minimumFractionDigits: 3,
        maximumFractionDigits: 3,
        useGrouping: false,
      });
    const latPart =
      lat >= 0
        ? t('{value}°N', { value: amount(lat) })
        : t('{value}°S', { value: amount(lat) });
    const lonPart =
      lon >= 0
        ? t('{value}°E', { value: amount(lon) })
        : t('{value}°W', { value: amount(lon) });
    return `${isolate(latPart)} ${isolate(lonPart)}`;
  }

  /**
   * Millisecond delta → `{ unit: '<1h' | 'h' | 'd', count }`, or null for
   * invalid input. Both age formatters read it, so they pick the same unit.
   */

  function ageParts(deltaMs) {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) return null;
    const hours = deltaMs / 3600000;
    if (hours < 1) return { unit: '<1h', count: 0 };
    const wholeHours = Math.round(hours);
    if (wholeHours < 48) return { unit: 'h', count: wholeHours };
    return { unit: 'd', count: Math.round(hours / 24) };
  }

  /**
   * The time a card's ages count back from: the end of the 24 hours shown
   * when the snapshot ends at a set time, now while it runs to now. A window
   * that ended months ago then reads its fires as hours old, as they were.
   * @param {number} [nowMs] - Current epoch milliseconds.
   * @returns {number}
   */

  function ageReferenceMs(nowMs = Date.now()) {
    const at = layerState?._at;
    return Number.isFinite(at) ? at : nowMs;
  }

  /** Millisecond delta → "<1h" / "Xh" / "Xd", or '' for invalid input. */

  function formatAge(deltaMs) {
    const age = ageParts(deltaMs);
    if (!age) return '';
    return age.unit === '<1h' ? '<1h' : `${age.count}${age.unit}`;
  }

  /** Millisecond delta → "<1m ago" / "Xm ago" / "Xh ago" (fresh-feed readout). */

  function formatAgoMinutes(deltaMs) {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) return t('just now');
    const minutes = Math.floor(deltaMs / 60000);
    if (minutes < 1) return t('<1m ago');
    if (minutes < 90) return t('{count}m ago', { count: minutes });
    return t('{count}h ago', { count: Math.round(minutes / 60) });
  }

  /** A confidence bucket as a card shows it, in the UI language. */

  function confidenceLabel(bucket) {
    switch (bucket) {
      case 'high':
        return t('high', { context: 'fire confidence' });
      case 'nominal':
        return t('nominal', { context: 'fire confidence' });
      case 'low':
        return t('low', { context: 'fire confidence' });
      case 'not published':
        return t('confidence not published');
      default:
        return bucket;
    }
  }

  /** formatAge for a card: "<1h", "24h", "3d" in the UI language ("24 ч"). */

  function formatAgeLabel(deltaMs) {
    const age = ageParts(deltaMs);
    if (!age) return '';
    if (age.unit === '<1h') return t('<1h', { context: 'age' });
    return age.unit === 'h'
      ? t('{count}h', { context: 'age', count: age.count })
      : t('{count}d', { context: 'age', count: age.count });
  }

  /** Normalized 0..1 confidence → low/nominal/high display bucket. */

  function confidenceBucket(confidence) {
    if (!Number.isFinite(confidence)) return 'not published';
    if (confidence >= 0.75) return 'high';
    if (confidence >= 0.45) return 'nominal';
    return 'low';
  }
  return {
    mapAnalystRecord,
    fireSource,
    detectionLabel,
    paddedDegreeBounds,
    boundsContainPoint,
    cellIntersectsBounds,
    heatScore,
    frpColorStop,
    detectionColorStop,
    frpPixelSize,
    sizeBucket,
    glowSprite,
    firePosition,
    fireBuiltPosition,
    fireCullPosition,
    cellCullPosition,
    screenSeparated,
    buildSelectedFireCard,
    buildFireCard,
    buildCellCard,
    applyFirmsOverlayPolicy,
    cellCardAccent,
    formatLatLon,
    formatFrp,
    ageReferenceMs,
    formatAge,
    formatAgeLabel,
    formatAgoMinutes,
    confidenceBucket,
    confidenceLabel,
  };
}
