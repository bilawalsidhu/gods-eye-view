import {
  normalizeRoadMode,
  resolveRoadMode,
  roadModesSimulate,
  trafficSourceLabel,
} from './roadModes.js';
import {
  trafficBucketTier,
  trafficStyleProfile,
} from '../../data/trafficPresetStyle.js';
import {
  TRAFFIC_TIMING_ENABLED,
  VEHICLE_SCALE_BY_DISTANCE,
  VEHICLE_TRUE_SIZE_M,
} from './policy.js';
import { spriteScaleForPixelSize, TRAFFIC_DOT_STYLES } from './sprites.js';
import { stableSampleHash } from '../../data/detectionCohort.js';
import { cssMetersPerPixel, iconDrawnPx } from '../../data/iconTrueSize.js';
import { t, translateKnown } from '../../i18n/index.js';
import { canvasOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { trafficAnalystRecords } from './records.js';
import {
  dot as dot3,
  finiteVector,
  hypot3,
  RADIANS_PER_DEGREE,
  smoothstep,
  Vec3,
} from '../../geo/vector.js';
import { eastNorthUpInto } from '../../geo/frames.js';

/** Street-level ambient frame tier opacity (close zoom <= 350 m AGL). */
const BRACKET_ALPHA_TIER = Object.freeze({
  veh_jam: 1.0,
  veh_slow: 0.92,
  veh_free: 0.8,
  veh_nodata: 0.6,
  vehicle: 0.6,
});
/** Dot-mode ambient bracket alpha multiplier (close zoom <= 350 m). */
const BRACKET_ALPHA_DOT_NEAR = Object.freeze({
  veh_jam: 1.0,
  veh_slow: 0.96,
  veh_free: 0.92,
  veh_nodata: 0.72,
  vehicle: 0.88,
});
/** Dot-mode ambient bracket alpha floor (>= 1200 m) to prevent freeway hash. */
const BRACKET_ALPHA_DOT_FAR = Object.freeze({
  veh_jam: 0.85,
  veh_slow: 0.58,
  veh_free: 0.36,
  veh_nodata: 0.28,
  vehicle: 0.38,
});
const BRACKET_TAPER_NEAR_M = 350;
const BRACKET_TAPER_FAR_M = 1100;
const DOT_BRACKET_TAPER_FAR_M = 1200;
const BRACKET_DAYLIGHT_CASING_MAX_M = 450;
const DOT_BRACKET_HALF_W_PX = 8;
const DOT_BRACKET_HALF_H_PX = 6;
const VEHICLE_BRACKET_MIN_HALF_PX = 3;
const VEHICLE_BRACKET_MAX_HALF_PX = 48;
/** Vehicle model true half-extents (m) and reference quad span (m). */
const VEHICLE_HALF_ACROSS_M = 1.075;
const VEHICLE_HALF_ALONG_M = 2.31;
const VEHICLE_HALF_UP_M = 0.911;
const VEHICLE_REF_SPAN_M = 5.872;

/** Module-level scratch vectors for zero-allocation per-vehicle projection. */
const _enuScratch = {
  x: new Vec3(),
  y: new Vec3(),
  z: new Vec3(),
  origin: new Vec3(),
};
const _rayScratch = new Vec3();
const _rightScratch = new Vec3();
const _upScratch = new Vec3();
const _acrossScratch = new Vec3();
const _alongScratch = new Vec3();

/**
 * Smoothly fade vehicle frame opacity with camera altitude (AGL) so close-up
 * street frames stay crisp (<= 350 m) and fade cleanly to 0 by 1,100 m AGL.
 * @param {string|undefined} tier
 * @param {number|undefined} camHeight Camera altitude above ground (m).
 * @returns {number}
 */
export function trafficBracketAlphaForAltitude(tier, camHeight) {
  const key = tier || 'vehicle';
  const tierAlpha = BRACKET_ALPHA_TIER[key] ?? BRACKET_ALPHA_TIER.vehicle;
  if (!Number.isFinite(camHeight)) return tierAlpha;
  return (
    tierAlpha *
    (1 - smoothstep(BRACKET_TAPER_NEAR_M, BRACKET_TAPER_FAR_M, camHeight))
  );
}

/** Dot-mode altitude taper retaining a non-zero overview floor above 1,200 m. */
function dotBracketAlphaForAltitude(tier, camHeight) {
  const key = tier || 'vehicle';
  const nearAlpha =
    BRACKET_ALPHA_DOT_NEAR[key] ?? BRACKET_ALPHA_DOT_NEAR.vehicle;
  if (!Number.isFinite(camHeight) || camHeight <= BRACKET_TAPER_NEAR_M) {
    return nearAlpha;
  }
  const farAlpha = BRACKET_ALPHA_DOT_FAR[key] ?? BRACKET_ALPHA_DOT_FAR.vehicle;
  if (camHeight >= DOT_BRACKET_TAPER_FAR_M) return farAlpha;
  const u =
    (camHeight - BRACKET_TAPER_NEAR_M) /
    (DOT_BRACKET_TAPER_FAR_M - BRACKET_TAPER_NEAR_M);
  return nearAlpha + (farAlpha - nearAlpha) * u;
}

/** Resolve a traffic dot's heading (degrees clockwise from north), or NaN. */
function dotCourseDeg(dot) {
  if (Number.isFinite(dot.course)) return dot.course;
  if (Number.isFinite(dot.icon?.course)) return dot.icon.course;
  const courses = dot.road?.segmentCourse;
  if (courses && dot.segIdx >= 0 && dot.segIdx < courses.length) {
    const raw = courses[dot.segIdx];
    if (Number.isFinite(raw)) {
      return dot.direction < 0 ? (raw + 180) % 360 : raw;
    }
  }
  return Number.NaN;
}

/**
 * Orthogonalize camera `right` and `up` to the unit view `ray` pointing from
 * camera to vehicle, writing into module scratch vectors with zero allocations.
 */
function computeVehicleCameraBasis(camPose, ray, enu, rightOut, upOut) {
  const refUp = finiteVector(camPose.up) ? camPose.up : enu.y;
  let rx = ray.y * refUp.z - ray.z * refUp.y;
  let ry = ray.z * refUp.x - ray.x * refUp.z;
  let rz = ray.x * refUp.y - ray.y * refUp.x;
  let rLen = Math.sqrt(rx * rx + ry * ry + rz * rz);
  if (rLen <= 1e-6) {
    const refRight = finiteVector(camPose.right) ? camPose.right : enu.x;
    const d = dot3(refRight, ray);
    rx = refRight.x - ray.x * d;
    ry = refRight.y - ray.y * d;
    rz = refRight.z - ray.z * d;
    rLen = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rLen <= 1e-6) {
      const fb = Math.abs(ray.x) < 0.9 ? _fallbackAxisX : _fallbackAxisY;
      const fd = dot3(fb, ray);
      rx = fb.x - ray.x * fd;
      ry = fb.y - ray.y * fd;
      rz = fb.z - ray.z * fd;
      rLen = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
    }
  }
  rightOut.x = rx / rLen;
  rightOut.y = ry / rLen;
  rightOut.z = rz / rLen;
  // up = right × ray (unit length since right ⊥ ray)
  upOut.x = rightOut.y * ray.z - rightOut.z * ray.y;
  upOut.y = rightOut.z * ray.x - rightOut.x * ray.z;
  upOut.z = rightOut.x * ray.y - rightOut.y * ray.x;
}

const _fallbackAxisX = Object.freeze({ x: 1, y: 0, z: 0 });
const _fallbackAxisY = Object.freeze({ x: 0, y: 1, z: 0 });

function vehicleDistanceScale(camPos, pos) {
  if (!camPos || !pos) return VEHICLE_SCALE_BY_DISTANCE.nearValue;
  const dx = camPos.x - pos.x;
  const dy = camPos.y - pos.y;
  const dz = camPos.z - pos.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const { near, nearValue, far, farValue } = VEHICLE_SCALE_BY_DISTANCE;
  if (dist <= near) return nearValue;
  if (dist >= far) return farValue;
  const t = (dist - near) / (far - near);
  return nearValue + (farValue - nearValue) * t;
}

export function createControls({ state: layerState, parts, source }) {
  /** One status line: feed, drawn road source, then degraded-coverage notes. */
  function roadStatusLabel(feed) {
    const source = layerState._roadSource;
    if (layerState._roadError)
      return t('UNAVAILABLE · {source} · Roads unavailable', { source });
    const notes = [feed.loadingLabel];
    if (!layerState._liveMode || feed.error)
      notes.push(t('Roads: {source}', { source }));
    // An explicit TomTom or Hybrid choice without a key draws OpenStreetMap;
    // a host without OpenStreetMap draws nothing.
    const requested = roadModesSimulate(layerState._roadModes)
      ? layerState._roadMode
      : resolveRoadMode(layerState._roadMode, true, layerState._roadModes);
    // A host without OpenStreetMap waits for the probe before naming a key.
    if (
      !layerState._liveMode &&
      ['tomtom', 'hybrid'].includes(requested) &&
      (roadModesSimulate(layerState._roadModes) || layerState._flowStatusKnown)
    )
      notes.push(
        layerState._flowStatusUnavailable
          ? requested === 'tomtom'
            ? t(
                'TomTom roads unavailable while the traffic service is unreachable',
              )
            : t('Hybrid unavailable while the traffic service is unreachable')
          : requested === 'tomtom'
            ? t('TomTom roads need a TomTom key')
            : t('Hybrid needs a TomTom key'),
      );
    if (layerState._surfacePending)
      notes.push(t('Local surface still loading'));
    // The warning is a road-source message (source.js marks the known ones).
    if (layerState._roadWarning)
      notes.push(translateKnown(layerState._roadWarning));
    else if (layerState._roadPartial) notes.push(t('Partial coverage'));
    if (layerState._detailError) notes.push(t('Detailed roads unavailable'));
    else if (layerState._detailLimited)
      notes.push(t('Reduced detail coverage'));
    return notes.join(' · ');
  }

  const { getFlowSessionStats } = source;

  const methods = {
    id: 'traffic',

    name: 'Street Traffic',

    icon: '🚗',

    source: source?.label ?? trafficSourceLabel(layerState._roadModes),

    /** @type {number} Zero — layer is self-managed via camera listener + preRender */
    updateInterval: 0,

    /**
     * Update user-adjustable parameters (road source, row toggles, density and
     * speed scaling).
     *
     * @param {Object}  [params]
     * @param {'tomtom'|'osm'|'hybrid'|null} [params.roadMode] - Road source; null = default; outside the host's modes = ignored.
     * @param {boolean} [params.lines] - Draw flow-colored road lines (live mode).
     * @param {boolean} [params.dots]  - Draw the moving dots.
     * @param {number}  [params.densityScale] - Dot density multiplier (clamped 0.2–2.5).
     * @param {number}  [params.speedScale]   - Dot speed multiplier (clamped 0.3–3.0).
     * @param {{origin?:string}} [options] - Intent origin; restores never beat `?trafficRoads=`.
     */
    setParams(params = {}, { origin } = {}) {
      const previousDensity = layerState._densityScale;
      const previousSpeed = layerState._speedScale;
      if (
        Object.hasOwn(params, 'roadMode') &&
        (params.roadMode === null ||
          normalizeRoadMode(params.roadMode, layerState._roadModes))
      ) {
        const explicit = ['user', 'voice', 'tool'].includes(origin);
        const mode =
          !explicit && layerState._roadModeUrlOverride
            ? layerState._roadModeUrlOverride
            : params.roadMode;
        if (explicit) layerState._roadModeUrlOverride = null;
        if (mode !== layerState._roadMode) {
          layerState._roadMode = mode;
          // Redraw from scratch: a different source means different roads.
          parts.ingestion.cancelActiveFetch();
          clearTimeout(layerState._retryTimer);
          layerState._retryTimer = null;
          layerState._loadGeneration++;
          layerState._fetching = false;
          layerState._lastBounds = null;
          layerState._lastViewCenter = null;
          parts.animation.clearDots();
          if (layerState._enabled)
            parts.viewport.onCameraChanged({ immediate: true });
        }
      }
      // Migrate removed pulse-flow param onto unified glow lines.
      const linesParam =
        typeof params.lines === 'boolean'
          ? params.lines
          : params.lineStyle === 'pulse'
            ? true
            : undefined;
      if (
        typeof linesParam === 'boolean' &&
        linesParam !== layerState._showLines
      ) {
        layerState._showLines = linesParam;
        if (layerState._enabled) {
          parts.style?.restyleDotsInPlace?.();
        }
      }
      if (
        typeof params.dots === 'boolean' &&
        params.dots !== layerState._showDots
      ) {
        layerState._showDots = params.dots;
        // Hidden dots are kept, so showing them again is instant.
        if (layerState._enabled && layerState._dotSet)
          layerState._dotSet.show = params.dots;
        parts.animation.syncRenderDemand();
        if (layerState._viewer)
          findFrame(layerState._viewer)?.requestRender?.('traffic');
      }
      if (typeof params.densityScale === 'number') {
        layerState._densityScale = Math.max(
          0.2,
          Math.min(2.5, params.densityScale),
        );
      }
      if (typeof params.speedScale === 'number') {
        layerState._speedScale = Math.max(
          0.3,
          Math.min(3.0, params.speedScale),
        );
      }
      if (layerState._speedScale !== previousSpeed) {
        const ratio = layerState._speedScale / previousSpeed;
        for (const dot of layerState._dots) {
          dot.baseMps *= ratio;
          dot.mps *= ratio;
          dot.dirty = true;
        }
        parts.animation?.flushDirtyDots?.();
      }
      const rawDotStyle =
        params.dotStyle === 'streaks' ? 'dots' : params.dotStyle;
      const nextDotStyle =
        rawDotStyle === 'vehicles' && !layerState._vehicleSprites
          ? 'dots'
          : rawDotStyle;
      if (
        TRAFFIC_DOT_STYLES.includes(nextDotStyle) &&
        nextDotStyle !== layerState._dotStyle
      ) {
        layerState._dotStyle = nextDotStyle;
        parts.style?.restyleDotsInPlace?.(true);
      }
      if (
        layerState._densityScale !== previousDensity &&
        layerState._enabled &&
        layerState._roads.length
      )
        parts.rendering.renderRoadsForAltitude(
          layerState._roads,
          layerState._lastRenderAltitude,
          'Density',
        );
      // Live-mode treatment of roads TomTom has no flow data for:
      // 'sim' (default) keeps them as today's white ambient dots — colored =
      // real data, white = simulation; 'hide' spawns nothing on them (strict
      // data-integrity view). Owner-explorable; re-render applies on the next
      // camera-driven load.
      if (params.uncoveredRoads === 'sim' || params.uncoveredRoads === 'hide') {
        layerState._uncoveredMode = params.uncoveredRoads;
      }
      // Jam-viz prototype toggle (owner A/B): 'none' = shipped main behavior;
      // live mode only, applies on the next camera-driven load like the
      // uncoveredRoads param above.
      if (['none', 'density', 'heatline', 'both'].includes(params.jamViz)) {
        layerState._jamViz = params.jamViz;
      }
      // Preset-aware dot styling kill switch (owner A/B): 'off' forces the
      // shipped palette under every post-FX preset. Applies immediately via
      // in-place restyle — no refetch — so A/B legs share identical dots.
      if (params.presetDots === 'on' || params.presetDots === 'off') {
        if (params.presetDots !== layerState._presetDots) {
          layerState._presetDots = params.presetDots;
          parts.style.restyleDotsInPlace();
        }
      }
    },

    /**
     * Return the current user-adjustable parameters.
     * @returns {{roadMode:string|null, lines:boolean, dots:boolean,
     *   densityScale:number, speedScale:number}}
     */
    getParams() {
      return {
        roadMode: layerState._roadMode,
        lines: layerState._showLines,
        dots: layerState._showDots,
        dotStyle: layerState._dotStyle,
        densityScale: layerState._densityScale,
        speedScale: layerState._speedScale,
        uncoveredRoads: layerState._uncoveredMode,
        jamViz: layerState._jamViz,
        presetDots: layerState._presetDots,
      };
    },

    /**
     * Street Traffic row chips: a road-source chip per offered mode (none for
     * a single mode), then Lines and Dots toggles while live flow colors them.
     */
    getRowControls() {
      const modes = layerState._roadModes;
      const selected =
        layerState._roadMode ||
        resolveRoadMode(null, layerState._liveMode, modes);
      const live = layerState._liveMode;
      const titles = {
        tomtom: live
          ? t('TomTom roads only, each with its live flow')
          : t(
              'TomTom roads only, each with its live flow (needs a TomTom key)',
            ),
        osm: t('OpenStreetMap roads, with TomTom flow matched when available'),
        hybrid: live
          ? t('TomTom roads first; OpenStreetMap fills the rest, simulated')
          : t(
              'TomTom roads first; OpenStreetMap fills the rest, simulated (needs a TomTom key)',
            ),
      };
      // TomTom and OSM are provider names and stay as they are.
      const labels = { tomtom: 'TomTom', osm: 'OSM', hybrid: t('Hybrid') };
      const lines = {
        id: 'lines',
        label: t('Lines'),
        title: t('Road lines colored by live flow: green to red'),
        active: layerState._showLines,
        params: { lines: !layerState._showLines },
      };
      const dots = {
        id: 'dots',
        label: t('Markers'),
        title: live
          ? t('Moving traffic markers colored by live flow')
          : t('Moving traffic markers'),
        active: layerState._showDots,
        params: { dots: !layerState._showDots },
      };
      // Lines need live flow. Markers, once hidden (a live choice, a restore or
      // a share link), stay offered so they can always be shown again.
      const toggles = live ? [lines, dots] : layerState._showDots ? [] : [dots];
      const styleOptions = [
        {
          id: 'traffic-style-vehicles',
          label: t('Vehicles'),
          title: t('Top-down overhead micro-vehicles'),
          active: layerState._dotStyle === 'vehicles',
          params: { dotStyle: 'vehicles' },
        },
        {
          id: 'traffic-style-dots',
          label: t('Dots'),
          title: t('GPU-instanced moving dots'),
          active: layerState._dotStyle === 'dots',
          params: { dotStyle: 'dots' },
        },
      ];
      return {
        chips: [
          ...(modes.length > 1
            ? modes.map((mode) => ({
                id: `roads-${mode}`,
                label: labels[mode],
                title: titles[mode],
                active: mode === selected,
                params: { roadMode: mode },
              }))
            : []),
          ...toggles,
        ],
        segmented:
          layerState._showDots && layerState._vehicleSprites
            ? {
                id: 'traffic-style',
                label: t('Style'),
                ariaLabel: t('Traffic visual style'),
                options: styleOptions,
              }
            : null,
      };
    },

    /**
     * Return compact, thinned detection brackets for moving dots plus stable
     * corridor-anchored `JAM` callouts (rebuilt only on road/flow updates).
     *
     * @param {Object}  [options]
     * @param {number}  [options.maxCount] - Maximum objects to return (defaults to all).
     * @returns {Array<{position:{x:number, y:number, z:number}, id:string, type:string}>}
     */
    getDetectableObjects(options = {}) {
      const result = (layerState._detectResult ??= []);
      result.length = 0;
      if (!layerState._enabled) return result;
      const liveMode = layerState._liveMode === true;
      const jamCallouts =
        liveMode && (layerState._showDots || layerState._showLines)
          ? layerState._jamCallouts || []
          : [];
      const dotsVisible = layerState._showDots && layerState._dots.length > 0;
      if (!dotsVisible && !jamCallouts.length) return result;

      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : Infinity;
      const dotMax = Math.max(0, maxCount - jamCallouts.length);

      if (dotsVisible && dotMax > 0) {
        const total = layerState._dots.length;
        const threshold =
          dotMax >= total
            ? 0x100000000
            : Math.floor((0x100000000 * dotMax) / total);
        const pool = (layerState._detectPool ??= []);
        const now = layerState._gpuDots ? Date.now() : 0;
        const isVehicles = layerState._dotStyle === 'vehicles';
        const camPose = layerState._viewer
          ? findCamera(layerState._viewer)?.pose?.()
          : null;
        const rawCamHeight = camPose?.height;
        const viewGroundH = Number.isFinite(layerState._viewHeightEstimate)
          ? layerState._viewHeightEstimate
          : 0;
        const camAgl = Number.isFinite(rawCamHeight)
          ? Math.max(0, rawCamHeight - viewGroundH)
          : undefined;
        const viewportH =
          isVehicles && camPose
            ? canvasOf(layerState._viewer)?.clientHeight || 0
            : 0;
        const camPos = camPose?.position || null;
        const altAlpha = isVehicles
          ? Number.isFinite(camAgl)
            ? 1 - smoothstep(BRACKET_TAPER_NEAR_M, BRACKET_TAPER_FAR_M, camAgl)
            : 1
          : 1;
        const dotDaylightCasing = Boolean(
          !isVehicles &&
          layerState._stylePreset === 'normal' &&
          Number.isFinite(camAgl) &&
          camAgl < BRACKET_DAYLIGHT_CASING_MAX_M,
        );

        if (altAlpha > 0) {
          for (let i = 0; i < total; i++) {
            const dot = layerState._dots[i];
            if (dot.point?.show === false) continue;
            const hash = stableSampleHash('traffic', dot.id);
            if (threshold < 0x100000000 && hash >= threshold) continue;
            const tier = liveMode
              ? trafficBucketTier(dot.bucket || 'sim')
              : undefined;
            const tierAlpha = isVehicles
              ? (BRACKET_ALPHA_TIER[tier || 'vehicle'] ??
                BRACKET_ALPHA_TIER.vehicle)
              : dotBracketAlphaForAltitude(tier, camAgl);

            const pos = layerState._gpuDots
              ? parts.animation?.syncDotPosition?.(dot, now) || dot.point.pos
              : dot.point.pos;
            if (!pos) continue;

            let halfW = DOT_BRACKET_HALF_W_PX;
            let halfH = DOT_BRACKET_HALF_H_PX;
            let sizeAlpha = 1;
            let grazingAlpha = 1;
            let liftM = 0;
            let hasVertical = false;
            if (isVehicles && camPose && camPos && viewportH > 0) {
              const courseDeg = dotCourseDeg(dot);
              const mpp = cssMetersPerPixel(camPose, pos, viewportH);
              if (Number.isFinite(courseDeg) && mpp > 0) {
                const basePx = Math.max(
                  dot.icon?.size?.[0] || 20,
                  dot.icon?.size?.[1] || 20,
                );
                const scale =
                  dot.icon?.scale ||
                  spriteScaleForPixelSize('vehicles', dot.nominalSize);
                const symPx =
                  basePx * scale * vehicleDistanceScale(camPos, pos);
                const trueSizeM = layerState._iconTrueSize
                  ? dot.icon?.trueSizeM || VEHICLE_TRUE_SIZE_M
                  : 0;
                const drawnPx =
                  trueSizeM > 0 ? iconDrawnPx(symPx, trueSizeM, mpp) : symPx;
                const rx = pos.x - camPos.x;
                const ry = pos.y - camPos.y;
                const rz = pos.z - camPos.z;
                const rayLen = Math.sqrt(rx * rx + ry * ry + rz * rz);
                if (drawnPx > 0 && rayLen > 1e-6) {
                  _rayScratch.x = rx / rayLen;
                  _rayScratch.y = ry / rayLen;
                  _rayScratch.z = rz / rayLen;
                  eastNorthUpInto(pos, _enuScratch);
                  const east = _enuScratch.x;
                  const north = _enuScratch.y;
                  const vertical = _enuScratch.z;
                  const headingRad = courseDeg * RADIANS_PER_DEGREE;
                  const sinH = Math.sin(headingRad);
                  const cosH = Math.cos(headingRad);
                  _alongScratch.x = east.x * sinH + north.x * cosH;
                  _alongScratch.y = east.y * sinH + north.y * cosH;
                  _alongScratch.z = east.z * sinH + north.z * cosH;
                  _acrossScratch.x = east.x * cosH - north.x * sinH;
                  _acrossScratch.y = east.y * cosH - north.y * sinH;
                  _acrossScratch.z = east.z * cosH - north.z * sinH;
                  computeVehicleCameraBasis(
                    camPose,
                    _rayScratch,
                    _enuScratch,
                    _rightScratch,
                    _upScratch,
                  );
                  const unit = VEHICLE_REF_SPAN_M / drawnPx;
                  const extUp =
                    (VEHICLE_HALF_ACROSS_M *
                      Math.abs(dot3(_upScratch, _acrossScratch)) +
                      VEHICLE_HALF_ALONG_M *
                        Math.abs(dot3(_upScratch, _alongScratch)) +
                      VEHICLE_HALF_UP_M *
                        Math.abs(dot3(_upScratch, vertical))) /
                    unit;
                  const extRight =
                    (VEHICLE_HALF_ACROSS_M *
                      Math.abs(dot3(_rightScratch, _acrossScratch)) +
                      VEHICLE_HALF_ALONG_M *
                        Math.abs(dot3(_rightScratch, _alongScratch)) +
                      VEHICLE_HALF_UP_M *
                        Math.abs(dot3(_rightScratch, vertical))) /
                    unit;
                  halfH = Math.max(
                    VEHICLE_BRACKET_MIN_HALF_PX,
                    Math.min(VEHICLE_BRACKET_MAX_HALF_PX, extUp + 2),
                  );
                  const look = Math.max(0, -dot3(_rayScratch, vertical));
                  const floor = 1 - smoothstep(0.423, 0.707, look);
                  halfW = Math.max(
                    VEHICLE_BRACKET_MIN_HALF_PX,
                    Math.min(
                      VEHICLE_BRACKET_MAX_HALF_PX,
                      Math.max(extRight + 3, halfH * floor),
                    ),
                  );
                  sizeAlpha = smoothstep(12, 20, 2 * halfW);
                  grazingAlpha = smoothstep(0.08, 0.2, look);
                  liftM = (VEHICLE_HALF_UP_M * mpp) / unit;
                  hasVertical = true;
                }
              }
            }

            const rawAlpha = tierAlpha * altAlpha * sizeAlpha * grazingAlpha;
            const alpha = isVehicles
              ? Math.round(Math.max(0, Math.min(1, rawAlpha)) * 4) / 4
              : tierAlpha;
            if (alpha <= 0) continue;

            const slot = result.length;
            let entry = pool[slot];
            if (!entry) {
              entry = {
                position: null,
                sourceId: 0,
                id: '',
                metric: '',
                type: 'VEH',
                tier: undefined,
                salience: 0,
                depthTested: true,
                bracketHalfWidth: halfW,
                bracketHalfHeight: halfH,
                bracketAlpha: 1,
                bracketShape: undefined,
                bracketCasing: false,
              };
              pool[slot] = entry;
            }
            if (hasVertical && liftM > 0) {
              const vertical = _enuScratch.z;
              const liftX = vertical.x * liftM;
              const liftY = vertical.y * liftM;
              const liftZ = vertical.z * liftM;
              const lp = (dot._framePos ??= new Vec3());
              dot._frameLiftX = liftX;
              dot._frameLiftY = liftY;
              dot._frameLiftZ = liftZ;
              lp.x = pos.x + liftX;
              lp.y = pos.y + liftY;
              lp.z = pos.z + liftZ;
              entry.position = lp;
            } else {
              dot._framePos = null;
              entry.position = pos;
            }
            entry.sourceId = dot.id;
            // Individual dots are bracket-only (corridor callouts carry JAM text).
            entry.id = '';
            entry.metric = '';
            entry.type = 'VEH';
            entry.tier = tier;
            entry.salience = 0;
            entry.depthTested = true;
            entry.bracketHalfWidth = halfW;
            entry.bracketHalfHeight = halfH;
            entry.bracketAlpha = alpha;
            entry.bracketShape = isVehicles ? 'frame' : undefined;
            entry.bracketCasing = dotDaylightCasing;
            result.push(entry);
            if (result.length >= dotMax) break;
          }
        }
      }

      // Append corridor-anchored JAM callouts last so they are never sampled out.
      for (let i = 0; i < jamCallouts.length && result.length < maxCount; i++) {
        result.push(jamCallouts[i]);
      }
      return result;
    },

    /** Visit stable dot identities and their owning geometry without allocating snapshots. */
    visitMotionDots(visitor) {
      const now = layerState._gpuDots ? Date.now() : 0;
      for (let i = 0; i < layerState._dots.length; i++) {
        const dot = layerState._dots[i];
        if (layerState._gpuDots) parts.animation?.syncDotPosition?.(dot, now);
        visitor(dot.id, dot.road.key, dot.point, dot.road);
      }
    },

    /**
     * Return current layer statistics for UI status chips.
     * `mode` is the CONFIGURED source — 'live' (a TomTom key is present) or
     * 'sim' (keyless simulation, which the manager renders as a FALLBACK chip);
     * `error` carries this instant's health, so a live-configured layer whose
     * flow feed went down reads DEGRADED with the reason instead of a stale
     * LIVE coverage number. `flowCoveragePct` is shown dots on matched roads /
     * all shown dots (0–100 int, kept within 1–99 while both kinds are shown),
     * excluding closures; `tilesFetched` counts flow-tile requests
     * issued to the proxy this session (decode-cache hits excluded).
     * @returns {{count:number, lastUpdate:number|null, loading:boolean,
     *   mode:'live'|'sim', error:string|null, flowCoveragePct:number,
     *   tilesFetched:number}}
     */
    getLoadingDiagnostics() {
      let movingWaypoints = 0,
        maxResidualM = 0;
      for (const road of layerState._roads) {
        if (!road.heightMoving) continue;
        for (let i = 0; i < road.waypoints.length; i++) {
          const a = road.waypoints[i],
            b = road.targetWaypoints[i];
          const residual = hypot3(a.x - b.x, a.y - b.y, a.z - b.z);
          if (residual >= 0.01) movingWaypoints++;
          maxResidualM = Math.max(maxResidualM, residual);
        }
      }
      return {
        fetching: Boolean(layerState._fetching),
        flowPending: layerState._flowPending,
        surfaceRefining: Boolean(layerState._surfaceRefining),
        populationPending: Boolean(layerState._populationPending),
        heightPending: Boolean(layerState._heightPending),
        generation: layerState._loadGeneration,
        surfaceRevision: layerState._surfaceRevision,
        lastPaintStage: layerState._lastPaintStage || null,
        movingWaypoints,
        maxResidualM,
      };
    },

    /** The drawn road segments as plain records (records.js). */
    getAnalystRecords(maxCount = Infinity) {
      return trafficAnalystRecords(layerState, maxCount);
    },

    getStats() {
      // Outstanding flow work counts as loading: the paint race can leave a
      // TomTom request in flight after the roads have settled, and the shared
      // loading batch has to stay open long enough to announce its failure.
      const loading =
        layerState._fetching ||
        layerState._flowPending > 0 ||
        Boolean(layerState._surfaceRefining) ||
        Boolean(layerState._populationPending) ||
        Boolean(layerState._heightPending);
      const { free, slow, jam, sim } = layerState._bucketCounts;
      const matched = free + slow + jam;
      // The label reads 0 as "no matches" and 100 as nothing simulated, so
      // rounding must not reach either while both kinds of dot are shown.
      const flowCoveragePct =
        matched + sim > 0
          ? Math.min(
              sim > 0 ? 99 : 100,
              Math.max(
                matched > 0 ? 1 : 0,
                Math.round((100 * matched) / (matched + sim)),
              ),
            )
          : 0;
      const feed = parts.model.trafficFeedPresentation({
        liveMode: layerState._liveMode,
        fetching: loading,
        flowError: layerState._flowError,
        stale: layerState._flowStale,
        coveragePct: flowCoveragePct,
        statusUnavailable: layerState._flowStatusUnavailable,
        roadSource: layerState._roadSource,
      });
      return {
        count: layerState._count,
        motion: { ...layerState._motion },
        surfaceBudgetOmitted: layerState._surfaceBudgetOmitted || 0,
        lastUpdate: layerState._lastUpdate,
        recordsRevision: layerState._flowRevision,
        loading,
        mode: feed.mode,
        // Cached proxy tiles (TomTom budget spent or upstream failing): the
        // manager reads this as stale and shows their age. Any error (flow, roads, detail) reads
        // DEGRADED instead.
        stale: Boolean(
          layerState._liveMode &&
          layerState._flowStale &&
          !(
            layerState._roadError ||
            layerState._roadWarning ||
            layerState._detailError ||
            feed.error
          ),
        ),
        oldestTileAt: layerState._flowOldestTileAt ?? null,
        error:
          layerState._roadError ||
          layerState._roadWarning ||
          layerState._detailError ||
          feed.error,
        roadBounds: layerState._lastBounds,
        surfacePending: layerState._surfacePending || 0,
        roadWarning: layerState._roadWarning || null,
        detailError: layerState._detailError || null,
        detailLimited: Boolean(layerState._detailLimited),
        flowCoveragePct,
        tilesFetched: getFlowSessionStats().tilesFetched,
        ...(TRAFFIC_TIMING_ENABLED
          ? { trafficTiming: parts.timing.getTrafficTimingDiagnostics() }
          : {}),
        // Per-bucket rendered-dot counts (sim = white ambient). Drives the
        // qa-traffic color assertions and the sync-chip mode label below.
        flowBuckets: { ...layerState._bucketCounts },
        closedRoads: layerState._closedRoads,
        // Jam-viz prototype diagnostics (additive — harness contract untouched).
        heatLines: layerState._heatLineCount,
        jamCallouts: layerState._jamCallouts?.length || 0,
        jamViz: layerState._jamViz,
        dotStyle: layerState._dotStyle,
        gpuDots: Boolean(layerState._gpuDots),
        qualityTier: layerState._qualityTier,
        // Preset-styling diagnostics (additive): active style + profile.
        stylePreset: layerState._stylePreset,
        styleProfile:
          layerState._presetDots === 'on'
            ? trafficStyleProfile(layerState._stylePreset)
            : 'normal',
        // Sync-chip text: shown while busy, and flashed on its own for 1.5 s
        // after each completed load (ui.js _updateTrafficSyncChip semantics).
        // The settled flash carries NO progress number beside it — this label's
        // coverage figure is the chip's only percentage — so a label that ends
        // in one had better be the honest one. This is also where LIVE vs
        // SIMULATED mode is surfaced, and it must never imply a live feed the
        // layer does not have.
        roadMode: resolveRoadMode(
          layerState._roadMode,
          layerState._liveMode,
          layerState._roadModes,
        ),
        roadModeRequested: layerState._roadMode,
        roadSource: layerState._roadSource,
        source: layerState._roadSource,
        loadingLabel: roadStatusLabel(feed),
      };
    },
  };

  return { methods };
}
