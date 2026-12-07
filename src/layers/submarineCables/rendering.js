import { claimSelection, releaseSelection } from '../../data/clickSelect.js';
import {
  WGS84,
  fromDegrees,
  fromRadians,
  toLonLatH,
} from '../../geo/ellipsoid.js';
import { horizonFrom } from '../../geo/horizon.js';
import { densifyRhumb } from '../../geo/rhumb.js';
import { clone, distance, toRadians } from '../../geo/vector.js';
import { cssColor, withAlpha } from '../../render/color.js';
import {
  cameraOf,
  canvasOf,
  drawOf,
  findFrame,
} from '../../render/rendererOf.js';
import {
  clampLabel,
  createCableNameCard,
  createCableOverlayEntry,
  isCoordinateFallbackLabel,
  isPillSkeweredBelow,
  stemElevationFactor,
  updateCableReferenceStem,
  selectCableReferenceLabelWinners,
  cableReferencePriority,
} from './overlay.js';
import {
  featureGeometryQuality,
  featureLabel,
  featureReference,
  geometryParts,
  smoothCablePath,
} from './geometry.js';
import { cableNodeImage, cablePinImage } from './pin.js';
import {
  BASE_CABLE_COLOR,
  BASE_LANDING_COLOR,
  CABLE_HUB_FADE_BY_DISTANCE,
  CABLE_HUB_MIN_CABLES,
  CABLE_HUB_NODE_SIZE_PX,
  CABLE_HUB_SCALE_BY_DISTANCE,
  CABLE_LAYER_ID,
  CABLE_LINE_ALPHA_FAR,
  CABLE_LINE_ALPHA_FAR_HEIGHT_M,
  CABLE_LINE_ALPHA_LOG_EPSILON,
  CABLE_LINE_ALPHA_MID,
  CABLE_LINE_ALPHA_MID_HEIGHT_M,
  CABLE_LINE_ALPHA_NEAR,
  CABLE_LINE_ALPHA_NEAR_HEIGHT_M,
  CABLE_LINE_GRANULARITY_M,
  CABLE_NODE_FADE_BY_DISTANCE,
  CABLE_NODE_SCALE_BY_DISTANCE,
  CABLE_NODE_SIZE_PX,
  CABLE_PIN_SIZES,
  CABLE_STEM_FULL_DISTANCE_M,
  CABLE_STEM_MAX_COUNT,
  CABLE_STEM_MAX_DISTANCE_M,
  CABLE_STEM_RANK_FADE_SLOTS,
  CABLE_STEM_TIP_EPSILON_SQ,
  HUB_LANDING_COLOR,
  STEM_SELECTED_MAX_HEIGHT_M,
  STEM_SELECTED_TARGET_PX,
  STEM_TARGET_PX,
} from './policy.js';

const CABLE_RGBA = cssColor(BASE_CABLE_COLOR);
const LANDING_RGBA = cssColor(BASE_LANDING_COLOR);
const HUB_LANDING_RGBA = cssColor(HUB_LANDING_COLOR);

/**
 * The layer's draw sets start with this; each layer has its own
 * (`submarine-cables:1:lines`, …), so several can share a renderer. Picks
 * name them as `Hit.set`.
 */
const CABLE_SET_PREFIX = 'submarine-cables';
let layers = 0;

/** A polygon's edges are placed along rhumb lines a degree apart at most. */
const POLYGON_GRANULARITY_M = (6378137 * Math.PI) / 180;

/** GPU-smooth fade curve for close-zoom ambient reference dots. */
const REFERENCE_DOT_FADE = Object.freeze({
  near: CABLE_STEM_FULL_DISTANCE_M,
  nearValue: 1,
  far: CABLE_STEM_MAX_DISTANCE_M,
  farValue: 0,
});
const REFERENCE_DOT_RANGE = Object.freeze([0, CABLE_STEM_MAX_DISTANCE_M]);
const SELECTED_STEM_ID = 'selected-cable-reference';

const LOG_NEAR_H = Math.log(CABLE_LINE_ALPHA_NEAR_HEIGHT_M);
const LOG_MID_H = Math.log(CABLE_LINE_ALPHA_MID_HEIGHT_M);
const LOG_FAR_H = Math.log(CABLE_LINE_ALPHA_FAR_HEIGHT_M);

/** Camera motion threshold (m) for continuous active-stem height tracking. */
const ACTIVE_STEM_CAMERA_EPSILON_SQ = 10 ** 2;

/** Minimum WGS84 semi-minor radius squared, for conservative O(1) horizon chord bounds. */
const WGS84_MIN_RADIUS_SQ = WGS84.radii.z * WGS84.radii.z;

/** Sample a line probe roughly every 15 densified points (~150 km), always including both ends. */
const LINE_HORIZON_PROBE_STEP = 15;

/** Consecutive missing paintRect frames tolerated before dropping an already-active stem. */
const ACTIVE_STEM_MISS_GRACE_FRAMES = 3;

/**
 * Sample evenly spaced ECEF probes along a densified line plus its bounding
 * radius from midpoint so multi-thousand-km transoceanic cables stay visible
 * whenever ANY stretch (including coastal landings at close zoom) is above the
 * horizon, while far-side cables still cull cleanly in O(1).
 */
function buildLineHorizonBounds(positions) {
  const probes = [];
  const last = positions.length - 1;
  for (let i = 0; i < last; i += LINE_HORIZON_PROBE_STEP) {
    probes.push(positions[i]);
  }
  probes.push(positions[last]);
  const center = positions[Math.floor(positions.length / 2)];
  let maxRadiusM = 0;
  for (const p of probes) {
    const d = distance(center, p);
    if (d > maxRadiusM) maxRadiusM = d;
  }
  return { center, probes, maxRadiusM };
}

/** A feature's CSS colour property, or null when absent or unreadable. */
const propColor = (value) =>
  value === undefined || value === null ? null : cssColor(String(value));

/** Whether a GeoJSON property is set, as the GeoJSON loader asked. */
const given = (value) => value !== undefined && value !== null;

/** Format a normalized renderer RGBA triple `[r, g, b, ...]` as `#rrggbb`. */
function rgbaToHex(rgba) {
  if (!Array.isArray(rgba) || rgba.length < 3) return null;
  const channel = (v) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(rgba[0])}${channel(rgba[1])}${channel(rgba[2])}`;
}

/**
 * Default Open Core line widths and opacities by route geometry quality.
 * All default lines stay `solid` draped so they batch into one
 * `GroundPolylinePrimitive`. Sources may supply `source.cableStyle(feature,
 * context)` to provide custom palette or glow styling per route quality.
 */
const CORE_QUALITY_STYLES = Object.freeze({
  surveyed: Object.freeze({ widthPx: 2.4, alpha: 0.88, smooth: 'surveyed' }),
  partial: Object.freeze({ widthPx: 2.2, alpha: 0.68, smooth: 'partial' }),
  stylized: Object.freeze({ widthPx: 2.0, alpha: 0.44, smooth: 'stylized' }),
});

/**
 * Distance-attenuated line set opacity multiplier from eye height above the
 * ellipsoid (m), interpolated linearly in log-height between near, mid and
 * far breakpoints. Quantized to 2 decimals to keep set-option writes rare.
 * Applies to glow-material line sets; skipped on all-solid sets.
 * @param {number} heightM
 * @returns {number}
 */
export function lineAlphaForHeightM(heightM) {
  if (!Number.isFinite(heightM) || heightM <= CABLE_LINE_ALPHA_NEAR_HEIGHT_M) {
    return CABLE_LINE_ALPHA_NEAR;
  }
  if (heightM >= CABLE_LINE_ALPHA_FAR_HEIGHT_M) return CABLE_LINE_ALPHA_FAR;
  const logH = Math.log(heightM);
  let alpha;
  if (logH <= LOG_MID_H) {
    const t = (logH - LOG_NEAR_H) / (LOG_MID_H - LOG_NEAR_H);
    alpha =
      CABLE_LINE_ALPHA_NEAR +
      (CABLE_LINE_ALPHA_MID - CABLE_LINE_ALPHA_NEAR) * t;
  } else {
    const t = (logH - LOG_MID_H) / (LOG_FAR_H - LOG_MID_H);
    alpha =
      CABLE_LINE_ALPHA_MID + (CABLE_LINE_ALPHA_FAR - CABLE_LINE_ALPHA_MID) * t;
  }
  return Math.round(alpha * 100) / 100;
}

/**
 * How a line draws. A referenced cable consults `source.cableStyle` when
 * supplied, else applies Open Core's `geometry_quality`-aware defaults;
 * every other line keeps the GeoJSON simplestyle `stroke`, `stroke-opacity`
 * and `stroke-width`, draped on every surface.
 */
function lineStyle(feature, props, cable, styled, baseColor, source) {
  if (cable && styled) {
    const quality = featureGeometryQuality(props);
    if (typeof source?.cableStyle === 'function') {
      const custom = source.cableStyle(feature, { quality, baseColor });
      if (custom && custom.style) {
        return {
          widthPx: custom.widthPx ?? CORE_QUALITY_STYLES.surveyed.widthPx,
          style: custom.style,
          ...(custom.clampTo ? { clampTo: custom.clampTo } : {}),
          smooth:
            custom.smooth !== undefined
              ? custom.smooth
              : (CORE_QUALITY_STYLES[quality]?.smooth ?? 'surveyed'),
        };
      }
    }
    const spec = CORE_QUALITY_STYLES[quality] ?? CORE_QUALITY_STYLES.surveyed;
    const color = propColor(props.color) ?? baseColor;
    return {
      widthPx: spec.widthPx,
      style: { kind: 'solid', color: withAlpha(color, spec.alpha) },
      smooth: spec.smooth,
    };
  }
  return {
    widthPx: props['stroke-width'] ?? 2,
    clampTo: 'both',
    style: { kind: 'solid', color: strokeColor(props, cable, baseColor) },
    smooth: null,
  };
}

/** A line's or raised polygon's simplestyle stroke colour. */
function strokeColor(props, cable, baseColor) {
  let color = given(props.stroke) ? propColor(props.stroke) : null;
  const opacity = props['stroke-opacity'];
  if (given(opacity) && opacity !== 1)
    color = withAlpha(
      color ?? withAlpha(baseColor, cable ? 0.95 : 0.9),
      opacity,
    );
  return color ?? withAlpha(baseColor, cable ? 0.95 : 0.9);
}

/**
 * A polygon's fill, as GeoJSON polygons were filled: simplestyle `fill`
 * takes the source's fill alpha, and `fill-opacity` replaces it.
 */
function polygonFill(props, cable, baseColor) {
  const alpha = cable ? 0.18 : 0.35;
  let color = given(props.fill) ? propColor(props.fill) : null;
  if (color) color = withAlpha(color, alpha);
  const opacity = props['fill-opacity'];
  if (given(opacity) && opacity !== alpha)
    color = withAlpha(color ?? withAlpha(baseColor, alpha), opacity);
  return color ?? withAlpha(baseColor, alpha);
}

/** A finite `[lon, lat, height?]`, or null. */
function lonLat(coordinate) {
  if (!Array.isArray(coordinate) || coordinate.length < 2) return null;
  const lon = Number(coordinate[0]);
  const lat = Number(coordinate[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return { lon: toRadians(lon), lat: toRadians(lat) };
}

/** A path's points along rhumb lines (optionally corner-smoothed first), as ECEF. */
function rhumbPath(
  coordinates,
  granularity = CABLE_LINE_GRANULARITY_M,
  smoothMode = null,
) {
  const points = [];
  for (const coordinate of coordinates ?? []) {
    const point = lonLat(coordinate);
    if (point) points.push(point);
  }
  const shaped = smoothMode
    ? smoothCablePath(points, { mode: smoothMode, granularity })
    : points;
  return densifyRhumb(shaped, granularity).map((p) =>
    fromRadians(p.lon, p.lat),
  );
}

export function createRendering({ state, source = null }) {
  /**
   * Request a single render when the host's post-render painted visibility
   * snapshot changes a close-zoom stem's eligibility (so a settled camera
   * immediately syncs newly painted or newly hidden stems, with zero idle spin).
   */
  function onPaintedVisibilityChange() {
    if (!state._enabled || !state._loaded || !state._viewer || !state._sets) {
      return;
    }
    const candidates = state._closeStemCandidates;
    if (!candidates.length) return;
    const selId = state._selected ? (selectedRecord()?.id ?? null) : null;
    for (let i = 0; i < candidates.length; i++) {
      const record = candidates[i];
      if (
        record.id === selId ||
        !record.visible ||
        !record.label ||
        record.coordinateFallback ||
        record.distanceM >= CABLE_STEM_MAX_DISTANCE_M
      ) {
        continue;
      }
      const wantsStem =
        state._overlayPublisher.isPainted(record.id) &&
        !state._overlayPublisher.isSkewered(record.id) &&
        !state._stemSuppressedIds.has(record.id);
      if (wantsStem !== state._activeStemIds.has(record.id)) {
        findFrame(state._viewer)?.requestRender('submarine-cables');
        return;
      }
    }
  }

  /** Make the layer's draw sets on the viewer's renderer (once). */
  function attach(viewer) {
    if (state._sets || !viewer) return;
    const draw = drawOf(viewer);
    const prefix = `${CABLE_SET_PREFIX}:${++layers}`;
    const show = state._enabled;
    state._sets = {
      lines: draw.lines({
        id: `${prefix}:lines`,
        clampTo: state._clampTo,
        show,
      }),
      fills: draw.shapes({ id: `${prefix}:fills`, clampTo: 'both', show }),
      // Flush glowing coastal micro-nodes anchored at absolute sea level
      // (`height: 'absolute'`) to avoid synchronous Cesium terrain-clamp
      // stalls; horizonCull hides nodes past the limb.
      pins: draw.icons({
        id: `${prefix}:pins`,
        blend: 'translucent',
        horizonCull: true,
        show,
      }),
      stems: draw.lines({ id: `${prefix}:stems`, show }),
      references: draw.points({
        id: `${prefix}:references`,
        blend: 'translucent',
        show,
      }),
    };
    state._setIds = new Set(Object.values(state._sets).map((set) => set.id));
    state._picks = new Map([...state._setIds].map((id) => [id, new Map()]));
    state._overlayPublisher.setVisibilityListener(onPaintedVisibilityChange);
  }

  /** Dispose the draw sets (destroy); `attach` makes new ones. */
  function detach() {
    state._overlayPublisher.setVisibilityListener(null);
    if (!state._sets) return;
    for (const set of Object.values(state._sets)) set.dispose();
    state._sets = null;
    state._setIds = new Set();
    state._picks = new Map();
  }

  function resetPublishSignature() {
    state._lastPublishedIds.length = 0;
    state._lastPublishedPriorities.length = 0;
    state._lastPublishedCount = -1;
  }

  /**
   * Clear the draw sets and forget the built items. Hidden items still cost memory. The
   * fetched JSON stays cached, so the next enable rebuilds without a fetch or re-parse.
   * `clearSets: false` leaves the sets for detach to dispose during destroy.
   */
  function releaseDrawing({ clearSets = true } = {}) {
    state._referenceRecords = [];
    state._surfaceItems = [];
    state._activeStemRecords.clear();
    state._activeStemIds.clear();
    state._closeStemCandidates = [];
    state._closeStemCapOverflow = false;
    state._stemSuppressedIds.clear();
    state._stemMissCounts.clear();
    state._lastActiveStemEye = null;
    state._selectedAnchorTip = null;
    state._hasGlowLines = false;
    state._lastLineAlphaLogH = NaN;
    state._lastLineAlpha = 1;
    state._referenceLabelCount = 0;
    state._publishScratch.length = 0;
    state._loaded = false;
    state._referenceSweepGate.reset();
    if (!state._sets) return;
    if (clearSets) {
      for (const set of Object.values(state._sets)) set.clear();
      state._sets.lines.setOptions({ alpha: 1 });
    }
    for (const picks of state._picks.values()) picks.clear();
  }

  function updateVisibility() {
    if (!state._sets) return;
    for (const set of Object.values(state._sets)) set.show = state._enabled;
  }

  /**
   * Re-drape every cable ground line for the active surface. One ground
   * rebuild per stack switch — never per frame.
   * @param {'tiles'|'terrain'|'both'} next
   */
  function applyCableClassification(next) {
    if (next === undefined || next === state._clampTo) return;
    state._clampTo = next;
    state._sets?.lines.setOptions({ clampTo: next });
  }

  /**
   * The items one source's features draw, by set: lines, fills and flush
   * coastal micro-nodes, plus reference records whose stems materialize only
   * for painted, above-placed labels inside the bounded close-zoom cohort or
   * on selection.
   */
  function buildFeatures(features, kind, out) {
    const cable = kind === 'cable';
    const baseColor = cable ? CABLE_RGBA : LANDING_RGBA;
    const nodeSprite = cableNodeImage();
    features.forEach((feature, index) => {
      // A feature with no reference still draws, as the GeoJSON loader drew
      // it: unstyled, not picked and never culled.
      const reference = featureReference(feature);
      const label = featureLabel(feature);
      const props = feature?.properties || {};
      const parts = geometryParts(feature.geometry);
      const isMajorHub = !cable && Number(props.n) >= CABLE_HUB_MIN_CABLES;
      const resolvedFeatureStyle =
        cable && reference && parts.lines.length > 0
          ? lineStyle(feature, props, true, true, baseColor, source)
          : null;
      const featureColor = resolvedFeatureStyle?.style?.color
        ? withAlpha(resolvedFeatureStyle.style.color, 1)
        : cable
          ? (propColor(props.color) ?? baseColor)
          : isMajorHub
            ? HUB_LANDING_RGBA
            : baseColor;
      const info = reference && {
        kind,
        reference,
        label,
        featureId: feature?.id || feature?.properties?.id || null,
        color: featureColor,
        accent: rgbaToHex(featureColor),
        recordId: null,
      };
      const base = reference && fromDegrees(reference.lon, reference.lat, 0);
      const keep = (set, item, bounds = null) => {
        if (!reference) return;
        out.picks[set].set(item.id, info);
        if (set !== 'pins') {
          out.surface.push(
            bounds
              ? {
                  set,
                  item,
                  base: bounds.center,
                  probes: bounds.probes,
                  maxRadiusM: bounds.maxRadiusM,
                }
              : { set, item, base },
          );
        }
      };
      const key = `${kind}:${index}`;
      parts.lines.forEach((coordinates, part) => {
        const { smooth, ...resolvedStyle } =
          resolvedFeatureStyle ??
          lineStyle(
            feature,
            props,
            cable,
            Boolean(reference),
            baseColor,
            source,
          );
        if (resolvedStyle.style?.kind === 'glow') out.hasGlowLines = true;
        const positions = rhumbPath(
          coordinates,
          CABLE_LINE_GRANULARITY_M,
          smooth,
        );
        if (positions.length < 2) return;
        const item = {
          id: `${key}:line:${part}`,
          positions,
          mode: 'draped',
          ...resolvedStyle,
          show: true,
        };
        out.lines.push(item);
        keep('lines', item, buildLineHorizonBounds(positions));
      });
      parts.polygons.forEach((rings, part) => {
        const fill = polygonFill(props, cable, baseColor);
        const raised = rings[0]?.[0]?.length > 2;
        const drawn = rings
          .map((ring) =>
            raised
              ? ring
                  .filter((coordinate) => lonLat(coordinate))
                  .map(([lon, lat, height]) =>
                    fromDegrees(Number(lon), Number(lat), Number(height) || 0),
                  )
              : rhumbPath(ring, POLYGON_GRANULARITY_M).map((p) => ({
                  x: p.x,
                  y: p.y,
                  z: p.z,
                })),
          )
          .filter((ring) => ring.length >= 3);
        if (!drawn.length) return;
        const item = {
          id: `${key}:fill:${part}`,
          geometry: raised
            ? { kind: 'polygon', rings: drawn, perPositionHeight: true }
            : { kind: 'polygon', rings: drawn },
          fill,
          ...(raised
            ? {
                height: 'absolute',
                outline: strokeColor(props, cable, baseColor),
                outlineWidth: 1,
                lit: true,
              }
            : { height: 'clampGround' }),
          show: true,
        };
        out.fills.push(item);
        keep('fills', item);
      });
      parts.points.forEach((coordinate, part) => {
        const point = lonLat(coordinate);
        if (!point) return;
        const customColor =
          given(props['marker-color']) && cssColor(props['marker-color']);
        const color =
          customColor || (isMajorHub ? HUB_LANDING_RGBA : baseColor);
        const explicitSize = CABLE_PIN_SIZES[props['marker-size']];
        const raised =
          coordinate.length > 2 && Number.isFinite(Number(coordinate[2]));
        const pos = {
          lon: Number(coordinate[0]),
          lat: Number(coordinate[1]),
          height: raised ? Number(coordinate[2]) : 0,
        };
        const nodeSize = isMajorHub
          ? CABLE_HUB_NODE_SIZE_PX
          : CABLE_NODE_SIZE_PX;
        // Absolute sea-level height (HeightReference.NONE) eliminates the
        // 40-frame synchronous Cesium terrain-clamp stall; disableDepthTest
        // keeps coastal nodes visible over local 3D tiles/terrain while
        // horizonCull hides nodes past the globe's limb.
        const item = explicitSize
          ? {
              id: `${key}:pin:${part}`,
              pos,
              height: 'absolute',
              image: cablePinImage(color, explicitSize),
              size: [explicitSize, explicitSize],
              anchor: 'bottom',
              disableDepthTest: Infinity,
            }
          : {
              id: `${key}:pin:${part}`,
              pos,
              height: 'absolute',
              image: nodeSprite,
              color: withAlpha(color, isMajorHub ? 0.96 : 0.92),
              size: [nodeSize, nodeSize],
              anchor: 'center',
              scaleByDistance: isMajorHub
                ? CABLE_HUB_SCALE_BY_DISTANCE
                : CABLE_NODE_SCALE_BY_DISTANCE,
              fadeByDistance: isMajorHub
                ? CABLE_HUB_FADE_BY_DISTANCE
                : CABLE_NODE_FADE_BY_DISTANCE,
              disableDepthTest: Infinity,
            };
        out.pins.push(item);
        keep('pins', item);
      });
      if (!reference) return;
      addReference(out, {
        reference,
        label,
        kind,
        color: featureColor,
        info,
        base,
      });
    });
  }

  function addReference(out, { reference, label, kind, color, info, base }) {
    const cable = kind === 'cable';
    const coordinateFallback = isCoordinateFallbackLabel(label);
    const cleaned = coordinateFallback ? '' : clampLabel(label);
    // Flush at sea level until the camera enters the close-zoom cohort or
    // selects this reference; moved in place so the overlay entry tracks it.
    const tip = clone(base);
    const id = `${kind}-reference-${out.references.length}-${info.featureId || 'feature'}`;
    info.recordId = id;
    const record = {
      id,
      base,
      tip,
      reference,
      kind,
      baseColor: color,
      featureId: info.featureId,
      label: cleaned,
      coordinateFallback,
      visible: true,
      distanceM: Infinity,
      entry: null,
      stem: {
        id,
        positions: [base, { ...tip }],
        widthPx: cable ? 1.5 : 1.75,
        mode: '3d',
        style: {
          kind: 'solid',
          color: withAlpha(color, cable ? 0.5 : 0.6),
        },
        show: true,
      },
      point: {
        id,
        pos: { ...tip },
        pixelSize: cable ? 4.5 : 5,
        color: withAlpha(color, cable ? 0.88 : 0.94),
        fadeByDistance: REFERENCE_DOT_FADE,
        displayRange: REFERENCE_DOT_RANGE,
        show: true,
      },
    };
    record.entry = createCableOverlayEntry(record);
    out.references.push(record);
    out.picks.stems.set(id, info);
    out.picks.references.set(id, info);
  }

  /**
   * Draw both sources' features, replacing what was drawn. Every landing
   * micro-node goes in one instant batch (no terrain-clamp trickle), and stems
   * start empty at orbital range until close zoom or selection.
   */
  function drawFeatures(cableFeatures, landingFeatures) {
    // Redrawn features are new records: a card from before puts itself away.
    select(null);
    const out = {
      lines: [],
      fills: [],
      pins: [],
      references: [],
      surface: [],
      hasGlowLines: false,
      picks: {
        lines: new Map(),
        fills: new Map(),
        pins: new Map(),
        stems: new Map(),
        references: new Map(),
      },
    };
    buildFeatures(cableFeatures, 'cable', out);
    buildFeatures(landingFeatures, 'landing-point', out);
    state._referenceRecords = out.references;
    state._surfaceItems = out.surface;
    state._activeStemRecords.clear();
    state._activeStemIds.clear();
    state._closeStemCandidates = [];
    state._closeStemCapOverflow = false;
    state._stemSuppressedIds.clear();
    state._stemMissCounts.clear();
    state._lastActiveStemEye = null;
    state._selectedAnchorTip = null;
    state._hasGlowLines = out.hasGlowLines;
    state._lastLineAlphaLogH = NaN;
    state._lastLineAlpha = 1;
    const initial = sweep({ draw: false });
    if (!state._sets) return;
    const sets = state._sets;
    for (const [name, picks] of Object.entries(out.picks)) {
      const map = state._picks.get(sets[name].id);
      map.clear();
      for (const [id, info] of picks) map.set(id, info);
    }
    sets.lines.set(out.lines);
    if (state._hasGlowLines && state._lastLineAlpha !== 1) {
      sets.lines.setOptions({ alpha: state._lastLineAlpha });
    }
    sets.fills.set(out.fills);
    sets.pins.set(out.pins);
    sets.stems.set(initial ? initial.stems : []);
    sets.references.set(initial ? initial.points : []);
  }

  /**
   * Whether a hit is on the layer's lines or areas, which lie on the ground
   * where they are clicked (not a pin, stem or reference standing above it).
   */
  function onSurface(hit) {
    const sets = state._sets;
    return Boolean(
      hit && sets && (hit.set === sets.lines.id || hit.set === sets.fills.id),
    );
  }

  /** What a pick on one of the layer's sets names, or null. */
  function pickInfo(hit) {
    if (!hit || !state._setIds.has(hit.set)) return null;
    return state._picks.get(hit.set)?.get(hit.id) ?? null;
  }

  /** Build the dedicated selected-stretch stem & glowing tip at the click anchor. */
  function buildSelectedAnchorItems(
    selected,
    cameraPos,
    canvasHeight,
    fovy,
    horizon,
  ) {
    if (!selected?.position || !horizon.isPointVisible(selected.position)) {
      state._selectedAnchorTip = null;
      return null;
    }
    const base = selected.position;
    const anchor = toLonLatH(base);
    const range = distance(cameraPos, base);
    const effectiveDistance = Math.max(range, 1500);
    const height = canvasHeight || 1080;
    const fieldOfView = fovy || Math.PI / 3;
    const metersPerPixelFactor = (2 * Math.tan(fieldOfView / 2)) / height;
    const tipHeight = Math.max(
      120,
      Math.min(
        STEM_SELECTED_MAX_HEIGHT_M,
        effectiveDistance * metersPerPixelFactor * STEM_SELECTED_TARGET_PX,
      ),
    );
    const tip = fromDegrees(anchor.lon, anchor.lat, tipHeight);
    const prevTip = state._selectedAnchorTip;
    const moved =
      !prevTip || distance(prevTip, tip) ** 2 > CABLE_STEM_TIP_EPSILON_SQ;
    if (moved) state._selectedAnchorTip = tip;
    const color =
      selected.color ??
      (selected.kind === 'landing-point' ? LANDING_RGBA : CABLE_RGBA);
    return {
      moved,
      stem: {
        id: SELECTED_STEM_ID,
        positions: [base, state._selectedAnchorTip],
        widthPx: 2,
        mode: '3d',
        style: { kind: 'solid', color: withAlpha(color, 0.85) },
        show: true,
        pickable: false,
      },
      point: {
        id: SELECTED_STEM_ID,
        pos: state._selectedAnchorTip,
        pixelSize: 6,
        color: withAlpha(color, 0.98),
        show: true,
        pickable: false,
      },
    };
  }

  /**
   * Recompute stem/dot geometry for the bounded close-zoom candidates (at most
   * `CABLE_STEM_MAX_COUNT` items) plus any active selection. When the overlay
   * host exposes `paintRect`, ambient stems materialize ONLY for labels that
   * actually painted cleanly ABOVE their anchor — eliminating both naked
   * unlabeled poles and pills skewered across their own stems.
   */
  function syncStemCohort({
    cameraPos,
    canvasHeight,
    fovy,
    horizon,
    capOverflow,
    draw = true,
  }) {
    const canInspectPaint =
      state._overlayPublisher.hasPaintRect() ||
      state._overlayPublisher.hasPaintedVisibility();
    const hasVisibility = state._overlayPublisher.hasPaintedVisibility();
    const closeCohort = state._closeStemCandidates;
    const rankByRecord = new Map();
    const nextActiveRecords = new Set();

    for (let rank = 0; rank < closeCohort.length; rank++) {
      const record = closeCohort[rank];
      if (!record.visible || !record.label || record.coordinateFallback) {
        continue;
      }
      if (record.distanceM >= CABLE_STEM_MAX_DISTANCE_M) continue;
      if (canInspectPaint) {
        if (state._stemSuppressedIds.has(record.id)) continue;
        const rect = state._overlayPublisher.paintRect(record.id);
        if (rect) {
          state._stemMissCounts.delete(record.id);
          // Only suppress when the pill is genuinely placed below its anchor
          // across the vertical stem (never false-trigger on side or clamped-top pills).
          if (isPillSkeweredBelow(rect)) {
            state._stemSuppressedIds.add(record.id);
            continue;
          }
        } else if (hasVisibility) {
          // `worldOverlay.invalidateHost()` clears `_paintRectByKey` between
          // postRender and preRender (on `moveEnd`, `LOAD COMPLETE`, UI chrome
          // resize, or any layer's `setOverlayEntries`). Trust the host's
          // durable `onVisibilityChange` snapshot so settled close-zoom stems
          // never collapse when the per-frame paint-rect cache is invalidated.
          state._stemMissCounts.delete(record.id);
          if (!state._overlayPublisher.isPainted(record.id)) continue;
          if (state._overlayPublisher.isSkewered(record.id)) {
            state._stemSuppressedIds.add(record.id);
            continue;
          }
        } else if (state._activeStemRecords.has(record)) {
          // Fallback for hosts exposing only `paintRect` (without
          // `onVisibilityChange`): absorb transient 1–2 frame misses on
          // already-active stems so they never collapse and snap back.
          const misses = (state._stemMissCounts.get(record.id) ?? 0) + 1;
          if (misses < ACTIVE_STEM_MISS_GRACE_FRAMES) {
            state._stemMissCounts.set(record.id, misses);
          } else {
            state._stemMissCounts.delete(record.id);
            continue;
          }
        } else {
          continue;
        }
      }
      rankByRecord.set(record, rank);
      nextActiveRecords.add(record);
    }

    const sel = state._selected;
    const matchedSelected = sel ? selectedRecord() : null;
    // Reuse the exact picked feature's reference stem when the click sits at
    // its reference; otherwise anchor a dedicated stem at the clicked stretch.
    const selectedUsesRecord = Boolean(
      matchedSelected &&
      sel?.position &&
      (sel.kind === 'landing-point' ||
        distance(sel.position, matchedSelected.base) < 100),
    );
    const selectedOwnedRecord = selectedUsesRecord ? matchedSelected : null;
    if (selectedOwnedRecord && selectedOwnedRecord.visible) {
      nextActiveRecords.add(selectedOwnedRecord);
    }

    // Any record leaving the active stem cohort settles its mutable tip back
    // to `record.base` in place so overlay labels never float at stale height.
    for (const prev of state._activeStemRecords) {
      if (nextActiveRecords.has(prev)) continue;
      updateCableReferenceStem(prev, cameraPos, canvasHeight, fovy, {
        factor: 0,
      });
    }

    const nextIds = new Set();
    const allStems = [];
    const allPoints = [];
    const movedStems = [];
    const movedPoints = [];
    const rankFadeStart = CABLE_STEM_MAX_COUNT - CABLE_STEM_RANK_FADE_SLOTS;

    for (const record of nextActiveRecords) {
      const isSelected = record === selectedOwnedRecord;
      let factor = isSelected ? 1 : stemElevationFactor(record.distanceM);
      if (!isSelected && capOverflow) {
        const rank = rankByRecord.get(record);
        if (rank !== undefined && rank >= rankFadeStart) {
          factor *=
            (CABLE_STEM_MAX_COUNT - rank) / (CABLE_STEM_RANK_FADE_SLOTS + 1);
        }
      }
      const targetPx = isSelected ? STEM_SELECTED_TARGET_PX : STEM_TARGET_PX;
      const moved = updateCableReferenceStem(
        record,
        cameraPos,
        canvasHeight,
        fovy,
        {
          targetPx,
          factor,
          distanceM: record.distanceM,
          maxHeightM: isSelected ? STEM_SELECTED_MAX_HEIGHT_M : 45000,
        },
      );
      const nextStemAlpha = isSelected
        ? 0.85
        : Math.round((record.kind === 'cable' ? 0.5 : 0.6) * factor * 100) /
          100;
      const alphaChanged = record.stem.style.color[3] !== nextStemAlpha;
      const wasActive = state._activeStemRecords.has(record);
      if (moved || alphaChanged || !wasActive) {
        record.stem.positions = [record.base, { ...record.tip }];
        record.stem.style = {
          kind: 'solid',
          color: withAlpha(record.baseColor, nextStemAlpha),
        };
        record.stem.show = true;
        record.point.pos = { ...record.tip };
        record.point.color = withAlpha(
          record.baseColor,
          isSelected ? 0.98 : record.kind === 'cable' ? 0.88 : 0.94,
        );
        if (isSelected) {
          delete record.point.fadeByDistance;
          delete record.point.displayRange;
        } else {
          record.point.fadeByDistance = REFERENCE_DOT_FADE;
          record.point.displayRange = REFERENCE_DOT_RANGE;
        }
        record.point.show = true;
        if (wasActive) {
          movedStems.push(record.stem);
          movedPoints.push(record.point);
        }
      }
      nextIds.add(record.id);
      allStems.push(record.stem);
      allPoints.push(record.point);
    }

    // Selected cable stretches away from the feature's reference anchor their
    // own elevated stem at the exact clicked ground position, even across
    // multi-feature partial/stylized cables and at orbital distances.
    if (sel && !selectedOwnedRecord) {
      const anchorItems = buildSelectedAnchorItems(
        sel,
        cameraPos,
        canvasHeight,
        fovy,
        horizon,
      );
      if (anchorItems) {
        nextIds.add(SELECTED_STEM_ID);
        allStems.push(anchorItems.stem);
        allPoints.push(anchorItems.point);
        if (anchorItems.moved && state._activeStemIds.has(SELECTED_STEM_ID)) {
          movedStems.push(anchorItems.stem);
          movedPoints.push(anchorItems.point);
        }
      }
    } else {
      state._selectedAnchorTip = null;
    }

    let membershipChanged = nextIds.size !== state._activeStemIds.size;
    if (!membershipChanged) {
      for (const id of nextIds) {
        if (!state._activeStemIds.has(id)) {
          membershipChanged = true;
          break;
        }
      }
    }
    state._activeStemRecords = nextActiveRecords;
    state._activeStemIds = nextIds;
    state._lastActiveStemEye = clone(cameraPos);

    if (draw && state._sets) {
      if (membershipChanged) {
        state._sets.stems.set(allStems);
        state._sets.references.set(allPoints);
      } else if (movedStems.length) {
        state._sets.stems.upsert(movedStems);
        state._sets.references.upsert(movedPoints);
      }
    }
    return { stems: allStems, points: allPoints };
  }

  /**
   * Lightweight per-frame continuous stem height sync for the bounded close-zoom
   * cohort (`<= 24` items). Keeps stems locked smoothly to screen-space pixel
   * height during zoom descents so they never balloon or snap down, and syncs
   * paintRect gating once overlay labels paint. Zero work at orbital range.
   */
  function syncActiveStems() {
    if (!state._enabled || !state._viewer || !state._sets) return;
    if (
      state._closeStemCandidates.length === 0 &&
      state._activeStemRecords.size === 0 &&
      !state._selected
    ) {
      return;
    }
    const pose = cameraOf(state._viewer).pose();
    const cameraPos = pose?.position;
    if (!cameraPos) return;
    const moved =
      !state._lastActiveStemEye ||
      distance(cameraPos, state._lastActiveStemEye) ** 2 >
        ACTIVE_STEM_CAMERA_EPSILON_SQ;
    const canInspectPaint =
      state._overlayPublisher.hasPaintRect() ||
      state._overlayPublisher.hasPaintedVisibility();
    if (!moved && !canInspectPaint) return;

    const canvasHeight = canvasOf(state._viewer)?.clientHeight || 1080;
    const fovy = pose.fovy || Math.PI / 3;
    const horizon = horizonFrom(cameraPos);
    for (const record of state._closeStemCandidates) {
      record.visible = horizon.isPointVisible(record.base);
      record.distanceM = distance(cameraPos, record.base);
    }
    syncStemCohort({
      cameraPos,
      canvasHeight,
      fovy,
      horizon,
      capOverflow: state._closeStemCapOverflow,
      draw: true,
    });
  }

  /**
   * One sweep: cull surface items by horizon, attenuate glow line opacity by
   * eye height (skipped on all-solid sets), refresh the bounded close-zoom
   * stem candidate list, and sync materialized stems/reference dots.
   * Returns `{ stems, points }` when a camera pose was available, else null.
   */
  function sweep({ draw = true } = {}) {
    const viewer = state._viewer;
    if (!viewer) return null;
    const pose = cameraOf(viewer).pose();
    const cameraPos = pose?.position;
    if (!cameraPos) return null;
    const canvasHeight = canvasOf(viewer)?.clientHeight || 1080;
    const fovy = pose.fovy || Math.PI / 3;
    const horizon = horizonFrom(cameraPos);

    const eyeHeightM = Math.max(1, toLonLatH(cameraPos).height);

    // Distance-attenuated line alpha applies only to glow-material sets;
    // all-solid ground batches store per-instance RGBA and skip this work.
    if (state._hasGlowLines) {
      const logH = Math.log(eyeHeightM);
      if (
        !Number.isFinite(state._lastLineAlphaLogH) ||
        Math.abs(logH - state._lastLineAlphaLogH) > CABLE_LINE_ALPHA_LOG_EPSILON
      ) {
        state._lastLineAlphaLogH = logH;
        const nextAlpha = lineAlphaForHeightM(eyeHeightM);
        if (nextAlpha !== state._lastLineAlpha) {
          state._lastLineAlpha = nextAlpha;
          if (draw && state._sets) {
            state._sets.lines.setOptions({ alpha: nextAlpha });
          }
        }
      }
    }

    const candidates = [];
    for (const record of state._referenceRecords) {
      const visible = horizon.isPointVisible(record.base);
      record.visible = visible;
      record.distanceM = distance(cameraPos, record.base);
      if (
        visible &&
        record.label &&
        !record.coordinateFallback &&
        record.distanceM < CABLE_STEM_MAX_DISTANCE_M
      ) {
        candidates.push(record);
      }
    }
    candidates.sort(
      (a, b) =>
        a.distanceM - b.distanceM ||
        String(a.id || '').localeCompare(String(b.id || '')),
    );
    const capOverflow = candidates.length > CABLE_STEM_MAX_COUNT;
    state._closeStemCandidates = candidates.slice(0, CABLE_STEM_MAX_COUNT);
    state._closeStemCapOverflow = capOverflow;
    state._stemSuppressedIds.clear();

    const result = syncStemCohort({
      cameraPos,
      canvasHeight,
      fovy,
      horizon,
      capOverflow,
      draw,
    });

    const eyeDistSq =
      cameraPos.x * cameraPos.x +
      cameraPos.y * cameraPos.y +
      cameraPos.z * cameraPos.z;
    const horizonChordM = Math.sqrt(
      Math.max(0, eyeDistSq - WGS84_MIN_RADIUS_SQ),
    );
    const surface = { lines: [], fills: [] };
    for (const entry of state._surfaceItems) {
      let visible;
      if (entry.probes) {
        const bound = horizonChordM + entry.maxRadiusM + 50_000;
        if (distance(cameraPos, entry.base) > bound) {
          visible = false;
        } else if (eyeHeightM < 150_000) {
          // At close coastal altitude, any line whose bounding sphere reaches
          // the horizon stays enabled so Cesium's GPU frustum/depth handles it
          // without transoceanic spans ever vanishing near their landings.
          visible = true;
        } else {
          visible = false;
          for (let i = 0; i < entry.probes.length; i++) {
            if (horizon.isPointVisible(entry.probes[i])) {
              visible = true;
              break;
            }
          }
        }
      } else {
        visible = horizon.isPointVisible(entry.base);
      }
      if (entry.item.show === visible) continue;
      entry.item.show = visible;
      surface[entry.set].push(entry.item);
    }
    if (draw && state._sets) {
      if (surface.lines.length) state._sets.lines.upsert(surface.lines);
      if (surface.fills.length) state._sets.fills.upsert(surface.fills);
    }
    return result;
  }

  function updateReferenceVisibility() {
    if (!state._enabled || !state._viewer) return;
    if (!sweep()) return;
    const winners = selectCableReferenceLabelWinners(state._referenceRecords);
    for (let i = 0; i < winners.length; i++) {
      const record = winners[i];
      record.entry.priority = cableReferencePriority(record.distanceM);
      state._publishScratch[i] = record.entry;
    }
    state._publishScratch.length = winners.length;
    state._referenceLabelCount = winners.length;
    if (state._selected && selectedRecord())
      state._publishScratch.push(state._selected.card);
    const count = state._publishScratch.length;
    let changed = count !== state._lastPublishedCount;
    for (let i = 0; !changed && i < count; i++) {
      changed =
        state._lastPublishedIds[i] !== state._publishScratch[i].id ||
        state._lastPublishedPriorities[i] !== state._publishScratch[i].priority;
    }
    if (!changed) return;
    state._overlayPublisher.publish(state._publishScratch);
    state._lastPublishedCount = count;
    for (let i = 0; i < count; i++) {
      state._lastPublishedIds[i] = state._publishScratch[i].id;
      state._lastPublishedPriorities[i] = state._publishScratch[i].priority;
    }
    state._lastPublishedIds.length = count;
    state._lastPublishedPriorities.length = count;
  }

  /**
   * The exact picked reference record when known (handles multi-feature split
   * cables cleanly), else the first record matching kind and featureId.
   */
  function selectedRecord() {
    const selected = state._selected;
    if (!selected) return null;
    if (selected.recordId) {
      const exact = state._referenceRecords.find(
        (record) => record.id === selected.recordId,
      );
      if (exact) return exact;
    }
    return (
      state._referenceRecords.find(
        (record) =>
          record.kind === selected.kind &&
          record.featureId === selected.featureId,
      ) ?? null
    );
  }

  let selections = 0;
  /**
   * Show the name card of what a click named (a pick record, as `pickInfo`
   * gives it) at `position`, where the click met it (ECEF), or with null,
   * put it away.
   */
  function select(info, position = null) {
    if (!info && !state._selected) return;
    const previous = state._selected;
    state._selectedAnchorTip = null;
    state._selected =
      info?.featureId != null && position
        ? {
            kind: info.kind,
            featureId: info.featureId,
            recordId: info.recordId ?? null,
            color: info.color ?? null,
            position,
            card: createCableNameCard({
              id: `${info.kind}:${info.featureId}:${++selections}`,
              kind: info.kind,
              label: clampLabel(info.label),
              position,
              accent: info.accent ?? undefined,
            }),
          }
        : null;
    if (state._selected)
      claimSelection(CABLE_LAYER_ID, selectionId(state._selected));
    else if (previous) releaseSelection(CABLE_LAYER_ID, selectionId(previous));
    resetPublishSignature();
    updateReferenceVisibility();
  }

  function selectionId({ kind, featureId }) {
    return `${kind === 'landing-point' ? 'landing' : 'cable'}:${featureId}`;
  }

  return {
    attach,
    detach,
    resetPublishSignature,
    releaseDrawing,
    updateVisibility,
    applyCableClassification,
    drawFeatures,
    onSurface,
    pickInfo,
    select,
    syncActiveStems,
    updateReferenceVisibility,
  };
}
