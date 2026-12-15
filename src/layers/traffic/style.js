import {
  trafficStyleProfile,
  presetSizeDelta,
  presetDotRgba,
  presetDotOutline,
} from '../../data/trafficPresetStyle.js';
import {
  SIZE_BY_TYPE,
  STYLED_MIN_BASE_PX,
  FLOW_BUCKET_COLORS,
  JAM_DOT_FAR_SCALE,
  SIM_DOT_COLOR,
} from './policy.js';

export function createStyle({ state: layerState, parts }) {
  /** The colour of a dot in `bucket` (null: simulated white; keeps bucket hue even with glow lines on). */
  function dotColor(bucket) {
    return bucket ? layerState._activeBucketColors[bucket] : SIM_DOT_COLOR;
  }

  /** Paint a dot's point in its bucket's colour, as a late flow update does. */
  function paintDot(dot, bucket) {
    dot.point.color = dotColor(bucket);
    dot.dirty = true;
  }

  /** Show or hide a dot's point. */
  function showDot(dot, show) {
    if (dot.point.show !== show) dot.dirty = true;
    dot.point.show = show;
  }

  /** Keep a prominent jam dot larger at range. */
  function emphasizeJamDot(dot) {
    dot.point.scaleByDistance = Object.freeze({
      near: 100,
      nearValue: 1.5,
      far: layerState._fadeScaleFar,
      farValue: JAM_DOT_FAR_SCALE,
    });
    dot.dirty = true;
  }

  /**
   * The preset's dark-halo outline for a coloured dot, as the point item's
   * members, or null for the shipped no-outline state.
   * @param {'free'|'slow'|'jam'|null} bucket - Flow bucket (null = sim).
   * @returns {{outlineColor: number[], outlineWidth: number}|null}
   */
  function outlineOf(bucket) {
    const spec =
      layerState._presetDots === 'on'
        ? presetDotOutline(layerState._stylePreset, bucket)
        : null;
    return spec
      ? {
          outlineColor: Object.freeze([
            spec.rgba[0] / 255,
            spec.rgba[1] / 255,
            spec.rgba[2] / 255,
            spec.rgba[3],
          ]),
          outlineWidth: spec.width,
        }
      : null;
  }
  /** @returns {boolean} A non-normal preset profile is active and enabled. */

  function presetProfileActive() {
    return (
      layerState._presetDots === 'on' &&
      trafficStyleProfile(layerState._stylePreset) !== 'normal'
    );
  }

  /**
   * Pixel-size delta the active preset adds for a bucket (0 when the kill
   * switch is off or the profile is normal).
   * @param {'free'|'slow'|'jam'|null} bucket - Flow bucket.
   * @returns {number} Pixels to add on top of the shipped sizing.
   */

  function activeSizeDelta(bucket) {
    return layerState._presetDots === 'on'
      ? presetSizeDelta(layerState._stylePreset, bucket)
      : 0;
  }

  /**
   * Base pixel size for a dot: shipped SIZE_BY_TYPE, floored at
   * STYLED_MIN_BASE_PX for colored dots while a styled preset is active.
   * @param {string} roadType - OSM highway class.
   * @param {'free'|'slow'|'jam'|null} bucket - Flow bucket (null = sim).
   * @returns {number} Base pixel size before jam/preset deltas.
   */

  function baseDotSize(roadType, bucket) {
    const base = SIZE_BY_TYPE[roadType] || 4;
    return bucket && presetProfileActive()
      ? Math.max(base, STYLED_MIN_BASE_PX)
      : base;
  }

  /** Recompute `_activeBucketColors` from the active style + kill switch. */

  function refreshBucketColors() {
    for (const bucket of ['free', 'slow', 'jam']) {
      const rgba =
        layerState._presetDots === 'on'
          ? presetDotRgba(layerState._stylePreset, bucket)
          : null;
      layerState._activeBucketColors[bucket] = rgba
        ? Object.freeze([rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, rgba[3]])
        : FLOW_BUCKET_COLORS[bucket];
    }
  }

  /**
   * Apply the active preset's dark-halo outline to a colored dot (or clear
   * it back to the shipped no-outline state). NVG's auto-gain saturates the
   * scene, so brightness alone cannot separate a dot from a bright road —
   * the dark ring restores local contrast through every luma-mapping shader.
   * @param {object} point - The dot's point item.
   * @param {'free'|'slow'|'jam'|null} bucket - Flow bucket (null = sim).
   */

  function applyOutline(point, bucket) {
    const outline = outlineOf(bucket);
    if (outline) Object.assign(point, outline);
    else point.outlineWidth = 0;
  }

  /**
   * Re-apply dot styling in place after a style/param change: colored dots
   * get the (new) effective bucket color and size; sim (white) dots are
   * never touched. No refetch, no respawn — heat-lines rebuild for their
   * per-preset colors.
   */

  function restyleDotsInPlace(includeSim = false) {
    refreshBucketColors();
    if (!layerState._dots.length && !layerState._heatLineCount) return;
    for (const dot of layerState._dots) {
      const bucket = dot.bucket;
      if (!bucket) {
        if (includeSim) dot.dirty = true;
        continue; // sim/uncovered dots keep their palette & size
      }
      dot.point.color = dotColor(bucket);
      dot.nominalSize = dot.point.pixelSize =
        baseDotSize(dot.road?.type, bucket) +
        (bucket === 'jam' ? 1 : 0) +
        activeSizeDelta(bucket);
      applyOutline(dot.point, bucket);
      dot.dirty = true;
    }
    parts.animation?.flushDirtyDots?.();
    parts.rendering.rebuildHeatLines(
      parts.rendering.visibleRoadsForAltitude(
        layerState._roads,
        layerState._lastRenderAltitude,
      ),
    );
  }

  /**
   * Adopt a new resolved graphics quality tier and immediately rescale active
   * dot/line budgets and animation pace.
   * @param {string|null|undefined} tier
   */
  function setQualityTier(tier) {
    const next = typeof tier === 'string' && tier ? tier : null;
    if (next === layerState._qualityTier) return;
    layerState._qualityTier = next;
    parts.animation?.syncRenderDemand?.();
    if (layerState._enabled && layerState._cityActive) {
      parts.rendering.rerenderCityOverview?.();
    }
    if (layerState._enabled && layerState._roads.length) {
      restyleDotsInPlace();
      parts.rendering.renderRoadsForAltitude(
        layerState._roads,
        layerState._lastRenderAltitude,
        'Quality',
      );
    }
  }

  /**
   * Adopt a new active style preset (from the gev:style-change event or the
   * dataset read at init) and restyle live dots immediately.
   * @param {string|null|undefined} name - StyleManager preset name.
   */

  function setStylePreset(name) {
    const next = typeof name === 'string' && name ? name : 'normal';
    if (next === layerState._stylePreset) return;
    layerState._stylePreset = next;
    restyleDotsInPlace();
    if (layerState._enabled && layerState._cityActive) {
      parts.rendering.rerenderCityOverview?.();
    }
  }

  /** @returns {boolean} Density/queue/creep prototype active. */

  function jamDensityOn() {
    return layerState._jamViz === 'density' || layerState._jamViz === 'both';
  }

  /** @returns {boolean} Road lines drawn: the `lines` toggle or the heat-line prototype. */

  function heatlineOn() {
    return (
      layerState._showLines ||
      layerState._jamViz === 'heatline' ||
      layerState._jamViz === 'both'
    );
  }
  return {
    dotColor,
    outlineOf,
    paintDot,
    showDot,
    emphasizeJamDot,
    presetProfileActive,
    activeSizeDelta,
    baseDotSize,
    refreshBucketColors,
    applyOutline,
    restyleDotsInPlace,
    setStylePreset,
    setQualityTier,
    jamDensityOn,
    heatlineOn,
  };
}
