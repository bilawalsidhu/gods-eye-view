import {
  CONTEXT_AREA,
  CONTEXT_FEATURE,
  CONTEXT_LINES,
  contextLine,
} from './contextGeometry.js';
import {
  cameraOf,
  canvasOf,
  drawCapabilitiesOf,
  drawOf,
  findCamera,
  findFrame,
  findGlobe,
  findQuery,
} from '../render/rendererOf.js';
import { cssColor } from '../render/color.js';
import { fromDegrees, fromDegreesInto, toLonLatH } from '../geo/ellipsoid.js';
import { frustumPlanes, sphereOutside, viewPlanes } from '../geo/frustum.js';
import { horizonFrom } from '../geo/horizon.js';
import { sphereFromPoints } from '../geo/sphere.js';
import { densifyRhumb } from '../geo/rhumb.js';
import { heightsOf } from '../queries/heights.js';
import {
  layerTitle,
  mapAnalystRecord,
  parseGeojsonLinesAsync,
} from '../sources/infrastructureData.js';
import { createInfrastructureOverlayEntry } from './infrastructureOverlayEntry.js';
import {
  createGeojsonPins,
  tacticalBadgeSvg,
  tacticalGlyphMarkup,
} from './geojsonPins.js';
import { inputFor as defaultInputFor } from '../input/dispatcher.js';
import { isUnderOtherCard } from './pickRegistry.js';
import {
  selectInfraLod,
  applyInfraEvictionGrace,
  shouldRecomputeInfraLod,
  INFRA_FOOTPRINT_UNCOVERED_MIN_PX,
  infraFootprintBigEnough,
  infraFootprintCovered,
  infraFootprintMarginM,
  infraFootprintPx,
  infraFrameCornerCos,
  infraMetresPerPxPerM,
} from './localGeojsonLod.js';
import {
  SPATIAL_FACILITY_LOD_SWITCH_PX,
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX,
  markerLabelClearance,
  SPATIAL_FACILITY_SCALE_BY_DISTANCE,
  SPATIAL_STEM_WIDTH_PX,
  attenuatedStemMetrics,
} from './spatialHierarchy.js';
import { spriteDrawOrder } from './spriteOrder.js';
import {
  ATLAS_ORB_RECIPES,
  atlasBadgeStemSvg,
  atlasGlowStemSvg,
  atlasPosePitch,
  createAtlasSelectionCollapse,
  createAtlasStemAnimator,
} from './atlasMarkers.js';
import { analystRecordLimit } from './analystRecordLimit.js';

const DEFAULT_LABEL_MAX = 900;
const DEFAULT_LABEL_GRID_PX = 132;
const VISIBILITY_UPDATE_MS = 450;
// Each source keeps its own bounded cohort; the host sums their ambient-card
// paint budgets only up to its 192-card shared-lane ceiling.
export const LOCAL_OVERLAY_COHORT_LIMIT = 160;
const LOCAL_OVERLAY_COLLISION_CAPACITY = 96;
const LOCAL_OVERLAY_CELL_SURPLUS = 2;
// Stems are anchored at ellipsoid height 0, but high-elevation features
// (e.g. dams in river canyons) sit hundreds of meters above the ellipsoid,
// burying the short close-in stem inside the photoreal mesh. Once the
// camera is near enough for tiles to be loaded, sample the real surface
// height once per feature and lift the stem onto it.
const GROUND_SAMPLE_MAX_DISTANCE_M = 75000;
const GROUND_SAMPLE_MAX_DISTANCE_SQ = GROUND_SAMPLE_MAX_DISTANCE_M ** 2;
const GROUND_SAMPLE_RETRY_MS = 2000;
const GROUND_SAMPLE_MAX_ABS_HEIGHT_M = 9000;
/**
 * Shared per-frame cap on synchronous scene-height samples (`heightsOf(viewer).now`)
 * across both `updateLocalStemGeometry` and the ground-retry walk so activating
 * dense infrastructure layers at Metro zoom never freezes a frame.
 */
export const GROUND_SAMPLE_MAX_PER_FRAME = 5;
/** Shared per-frame wall-clock cap (ms) on synchronous scene-height samples. */
export const GROUND_SAMPLE_BUDGET_MS = 4;
/**
 * Bounded give-up for the self-armed retry. Sampling can be SUPPORTED and still
 * never succeed (no sampleable surface under the feature), in which case each
 * requested frame would arm the next 2 s timer forever — an idle-governor leak
 * dressed up as a retry. After this many consecutive armed retries with no
 * record newly grounded, stop arming; camera motion (a frame we get for free)
 * still retries through the normal preRender walk and re-opens the budget.
 * 30 × 2 s ≈ 60 s, far longer than a tile stream-in.
 */
export const GROUND_SAMPLE_MAX_ARMED_RETRIES = 30;
/** Shared per-frame ground-sample budget per viewer (when frame numbers exist). */
const _viewerGroundSampleFrames = new WeakMap();

function groundSampleBudgetFor(viewer, frameTime) {
  const frame = frameTime?.frame;
  if (Number.isFinite(frame) && viewer && typeof viewer === 'object') {
    let entry = _viewerGroundSampleFrames.get(viewer);
    if (!entry || entry.frame !== frame) {
      entry = {
        frame,
        samples: 0,
        elapsedMs: 0,
        maxSamples: GROUND_SAMPLE_MAX_PER_FRAME,
        maxMs: GROUND_SAMPLE_BUDGET_MS,
      };
      _viewerGroundSampleFrames.set(viewer, entry);
    }
    return entry;
  }
  return {
    samples: 0,
    elapsedMs: 0,
    maxSamples: GROUND_SAMPLE_MAX_PER_FRAME,
    maxMs: GROUND_SAMPLE_BUDGET_MS,
  };
}
/** Ignore sub-metre camera-derived stem-tip noise at camera settle. */
export const LOCAL_STEM_TIP_EPSILON_M = 0.5;
const LOCAL_STEM_TIP_EPSILON_SQ = LOCAL_STEM_TIP_EPSILON_M ** 2;

/**
 * Build the owner-approved local-infrastructure card copy.
 * @param {object} properties Unwrapped GeoJSON feature properties.
 * @param {string} layerId Local layer id.
 * @returns {{title:string,details:string[]}}
 */
export function localInfrastructureOverlayCopy(properties, layerId) {
  const props = properties || {};
  const tags = props.tags || {};
  const title = featureLabelFromProperties(props, layerId);
  const details = [];

  if (layerId === 'local-datacenters') {
    const operator = firstClean([
      tags.operator,
      props.operator,
      tags['operator:short'],
    ]);
    const capacity = firstClean([
      tags['capacity:it_load'],
      tags.it_load,
      tags.capacity,
      props.capacity,
    ]);
    const line = [operator, capacity]
      .filter(
        (value, index, values) => value && values.indexOf(value) === index,
      )
      .filter(
        (value) => value.toLocaleLowerCase() !== title.toLocaleLowerCase(),
      )
      .join(' · ');
    if (line) details.push(clampCardLine(line));
  } else if (layerId === 'local-dams') {
    const river = firstClean([
      tags.associated_river,
      props.associated_river,
      tags.river,
      props.river,
      tags['river:name'],
    ]);
    if (river && river.toLocaleLowerCase() !== title.toLocaleLowerCase()) {
      details.push(clampCardLine(river));
    }
  } else if (Array.isArray(props.__gevDetails)) {
    // Data Library features carry their card lines from the manifest
    // (src/library/formats.js presentLibraryProperties).
    for (const line of props.__gevDetails.slice(0, 2)) {
      const clean = cleanLabel(line);
      if (clean) details.push(clampCardLine(clean));
    }
  }

  return { title, details };
}

/**
 * Produce one normalized-contract input owned by a local infrastructure layer.
 * The host revalidates the authoritative `source` value while normalizing it.
 * @param {object} options
 * @param {string} options.id Stable id within the source.
 * @param {string} options.layerId Local layer id.
 * @param {{x: number, y: number, z: number}} options.position Current stem-tip
 *   position, ECEF metres.
 * @param {object} options.properties Unwrapped feature properties.
 * @param {number} options.priority Source-owned importance score.
 * @param {string} options.accent Source accent color.
 * @param {number} [options.markerRadiusPx] Radius of a marker centred on
 *   `position`, CSS px; the label then clears it on every side.
 * @returns {object}
 */
export function createLocalInfrastructureOverlayEntry({
  id,
  layerId,
  position,
  properties,
  priority,
  accent,
  cardStyle = null,
  overlayOptions = null,
  markerRadiusPx = 0,
}) {
  const copy = localInfrastructureOverlayCopy(properties, layerId);
  return createInfrastructureOverlayEntry({
    id,
    source: layerId,
    position,
    title: copy.title,
    details: copy.details,
    accent,
    priority,
    cardStyle,
    ...(overlayOptions || {}),
    ...(markerRadiusPx > 0
      ? markerLabelClearance({ radiusPx: markerRadiusPx })
      : {}),
  });
}

/**
 * Retain a bounded screen-grid surplus for the host's final rectangle arbiter.
 * Two deterministic contenders per legacy grid cell preserve the old density
 * while giving the shared solver an alternative when the first card collides.
 * @param {object[]} records Local stem/entry records.
 * @param {object} options
 * @param {number} options.maxEntries Legacy source cap.
 * @param {number} options.gridPx Legacy screen grid size.
 * @param {number} options.width Viewport width in CSS pixels.
 * @param {number} options.height Viewport height in CSS pixels.
 * @param {function(object):({x:number,y:number}|null)} options.project Projection callback.
 * @param {number} [options.cohortLimit=Infinity] Host-safe materialization cap.
 * @returns {object[]} Bounded overlay entries for shared-host arbitration.
 */
export function selectLocalInfrastructureOverlayCohort(
  records,
  {
    maxEntries,
    gridPx,
    width,
    height,
    project,
    cohortLimit = Number.POSITIVE_INFINITY,
  },
) {
  const sourceCap = Math.max(0, Math.floor(Number(maxEntries) || 0));
  const materializationCap = Number.isFinite(Number(cohortLimit))
    ? Math.max(0, Math.floor(Number(cohortLimit)))
    : Number.POSITIVE_INFINITY;
  const cap = Math.min(sourceCap, materializationCap);
  const cellSize = Math.max(1, Number(gridPx) || 1);
  if (
    !Array.isArray(records) ||
    records.length === 0 ||
    cap === 0 ||
    typeof project !== 'function'
  ) {
    return [];
  }

  const cells = new Map();
  const padding = cellSize;
  for (const record of records) {
    const screen = project(record);
    if (!Number.isFinite(screen?.x) || !Number.isFinite(screen?.y)) continue;
    if (
      screen.x < -padding ||
      screen.x > width + padding ||
      screen.y < -padding ||
      screen.y > height + padding
    )
      continue;
    const key = `${Math.floor(screen.x / cellSize)}:${Math.floor(screen.y / cellSize)}`;
    let contenders = cells.get(key);
    if (!contenders) {
      contenders = [];
      cells.set(key, contenders);
    }
    insertLocalCellContender(contenders, record);
  }

  const primary = [];
  const surplus = [];
  for (const contenders of cells.values()) {
    if (contenders[0]) primary.push(contenders[0]);
    if (contenders[1]) surplus.push(contenders[1]);
  }
  primary.sort(compareLocalOverlayRecords);
  surplus.sort(compareLocalOverlayRecords);
  if (primary.length >= cap)
    return primary.slice(0, cap).map((record) => record.entry);
  const candidates = primary.concat(surplus.slice(0, cap - primary.length));
  return candidates.map((record) => record.entry);
}

const NO_MARKERS = new Float32Array(0);

/**
 * Bind a local layer's visibility and entry lifecycle to the shared host.
 * @param {object} options
 * @param {string} options.sourceId Local layer id.
 * @param {object} [options.host] Test seam for the three host lifecycle calls.
 * @returns {{show:function():void,publish:function(object[]):void,markers:function(Float32Array,number,number):void,hide:function():void,destroy:function():void}}
 */
export function createLocalInfrastructureOverlayPublisher({ sourceId, host }) {
  let visible = false;
  let published = false;
  let destroyed = false;
  // Local entries have immutable metadata and a mutable Cartesian position.
  // Snapshot coordinates: retaining only the entry reference would miss a
  // stem tip moving in place. Republishing an unchanged cohort invalidates
  // the host and can sustain a render loop when frames exceed the 450 ms walk.
  let lastPublication = null;
  const sourceOptions = {
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    collisionCapacity: LOCAL_OVERLAY_COLLISION_CAPACITY,
    moving: false,
  };
  let hasMarkers = false;
  const clearMarkers = () => {
    if (hasMarkers) host.setMarkerObstacles?.(sourceId, NO_MARKERS, 0, 0);
    hasMarkers = false;
  };

  return {
    show() {
      if (destroyed || visible) return;
      visible = true;
      host.setVisible(sourceId, true);
    },
    publish(entries) {
      if (destroyed || !visible) return;
      if (
        lastPublication &&
        entries.length === lastPublication.length &&
        entries.every((entry, index) => {
          const previous = lastPublication[index];
          return (
            entry === previous.entry &&
            entry.position?.x === previous.x &&
            entry.position?.y === previous.y &&
            entry.position?.z === previous.z
          );
        })
      )
        return;
      host.setEntries(sourceId, entries, sourceOptions);
      lastPublication = entries.map((entry) => ({
        entry,
        x: entry.position?.x,
        y: entry.position?.y,
        z: entry.position?.z,
      }));
      published = entries.length > 0;
    },
    /**
     * The layer's drawn markers this frame, which the host keeps labels off
     * (`setMarkerObstacles`); none while the layer is hidden.
     * @param {Float32Array} xy Screen centres as x, y pairs.
     * @param {number} count How many pairs.
     * @param {number} halfExtentPx Drawn radius plus clear padding.
     */
    markers(xy, count, halfExtentPx) {
      if (destroyed || !visible) return;
      host.setMarkerObstacles?.(sourceId, xy, count, halfExtentPx);
      hasMarkers = count > 0;
    },
    hide() {
      if (destroyed) return;
      clearMarkers();
      if (published) host.clearSource(sourceId);
      if (visible) host.setVisible(sourceId, false);
      visible = false;
      published = false;
      lastPublication = null;
    },
    destroy() {
      if (destroyed) return;
      clearMarkers();
      if (published) host.clearSource(sourceId);
      if (visible) host.setVisible(sourceId, false);
      visible = false;
      published = false;
      lastPublication = null;
      destroyed = true;
    },
  };
}

/**
 * Reduce a bundled-dataset load failure to one short, honest stats string.
 *
 * These layers ship their data with the build, so a failure means the asset
 * is missing (404 / bad path) or corrupt — never "the network is slow". Both
 * must reach the user's chip; the raw parser message is console-only because
 * a truncated JSON blob is not a status line.
 *
 * @param {Error|{name?:string, message?:string}|null|undefined} error - The thrown load failure.
 * @returns {string} Short reason for getStats().error.
 */
export function localDatasetError(error) {
  if (error?.name === 'SyntaxError') return 'dataset is malformed';
  const message = String(error?.message || '').trim();
  return message ? `dataset unavailable (${message})` : 'dataset unavailable';
}

/** Layer instances made so far, so each draws under set ids of its own. */
let layerInstances = 0;

/** The stem's starting height above the ellipsoid, until the first walk sizes it. */
const INITIAL_TIP_HEIGHT_M = 0;
/** A polygon's fill alpha, and the line widths, as the GeoJSON loader drew them. */
const FILL_ALPHA = 0.3;
const FEATURE_LINE_WIDTH_PX = 2;
const STEM_WIDTH_PX = SPATIAL_STEM_WIDTH_PX;
const STEM_ALPHA = 0.72;
/**
 * A `stemStyle: 'gossamer'` stem: a finer, fainter hairline than the default,
 * so a badge reads as standing on light rather than on an opaque stick. It
 * stays a solid line on purpose: only solid lines settle into the renderer's
 * static batch, and a glow line would cost a material and a command a frame.
 */
const GOSSAMER_STEM_WIDTH_PX = 1;
const GOSSAMER_STEM_ALPHA = 0.58;
/** Smooth orbital/continental scale-by-distance curve for luminous globe-dot orbs. */
const GLOBE_DOT_SCALE_BY_DISTANCE = Object.freeze({
  near: 1_500_000,
  nearValue: 0.82,
  far: 12_000_000,
  farValue: 0.56,
});
const PIN_SIZE_PX = 8;
const BLACK = Object.freeze([0, 0, 0, 1]);
const WHITE = Object.freeze([1, 1, 1, 1]);

/** The GeoJSON loader's `marker-size` names, in pixels. */
const MARKER_SIZES = Object.freeze({ small: 24, medium: 48, large: 64 });
/**
 * Ground edges are drawn along rhumb lines, split this finely (metres), as
 * the default renderer splits a draped rhumb line.
 */
const RHUMB_GRANULARITY_M = 9999;

/** `rgba` with alpha `alpha`. */
const withAlpha = (rgba, alpha) => [rgba[0], rgba[1], rgba[2], alpha];

/** Whether the loader took a property: present and not null. */
const given = (value) => value !== undefined && value !== null;

/**
 * A feature's own stroke as the GeoJSON loader read it from its
 * properties (`stroke`, `stroke-opacity`, `stroke-width`), over the
 * layer's colour and width.
 */
export function strokeOf(properties, rgba) {
  let color = null;
  let widthPx = FEATURE_LINE_WIDTH_PX;
  if (properties) {
    if (given(properties['stroke-width']))
      widthPx = Number(properties['stroke-width']);
    if (given(properties.stroke)) color = cssColor(properties.stroke);
    const opacity = properties['stroke-opacity'];
    if (given(opacity) && opacity !== 1)
      color = withAlpha(color ?? rgba, Number(opacity));
  }
  return { color: color ?? rgba, widthPx };
}

/**
 * A polygon's own fill as the GeoJSON loader read it (`fill` keeps the
 * layer's fill alpha; `fill-opacity` sets the alpha).
 */
export function fillOf(properties, fillColor) {
  let fill = null;
  if (properties) {
    if (given(properties.fill)) {
      const css = cssColor(properties.fill);
      if (css) fill = withAlpha(css, fillColor[3]);
    }
    const opacity = properties['fill-opacity'];
    if (given(opacity) && opacity !== fillColor[3])
      fill = withAlpha(fill ?? fillColor, Number(opacity));
  }
  return fill ?? fillColor;
}

/**
 * A point's own marker colour and size as the GeoJSON loader read them
 * (`marker-color`, `marker-size`), over the layer's.
 */
function markerOf(properties, rgba) {
  const color = given(properties?.['marker-color'])
    ? cssColor(properties['marker-color'])
    : null;
  const size = MARKER_SIZES[properties?.['marker-size']] ?? PIN_SIZE_PX;
  return { color: color ?? rgba, size };
}

/** Whether a geometry has a point among its parts. */
const hasPoint = (shape) =>
  shape?.type === 'Point' ||
  shape?.type === 'MultiPoint' ||
  (shape?.type === 'GeometryCollection' &&
    Array.isArray(shape.geometries) &&
    shape.geometries.some(hasPoint));

/** The `marker-symbol` of every feature that draws a pin. */
function* markerSymbols(features) {
  for (const feature of features) {
    const symbol = feature?.properties?.['marker-symbol'];
    if (symbol !== undefined && symbol !== null && hasPoint(feature.geometry))
      yield symbol;
  }
}

/**
 * Ground `coordinates` as `{lon, lat}` degrees along the rhumb lines
 * between them, as the GeoJSON loader drew its draped edges.
 */
export function rhumbPositions(coordinates) {
  return densifyRhumb(
    coordinates.map((c) => ({ lon: c[0] * RADIANS, lat: c[1] * RADIANS })),
    RHUMB_GRANULARITY_M,
  ).map(({ lon, lat }) => ({ lon: lon / RADIANS, lat: lat / RADIANS }));
}
const RADIANS = Math.PI / 180;

/**
 * What a feature is known by: its id, or the feature itself when it has
 * none. A feature drawn in several parts (a MultiPolygon, or a dam mapped as
 * its outline and again as its crest lines under one id) is one feature.
 * @param {object} feature
 * @returns {string|number|object}
 */
function localFeatureKey(feature) {
  const { id } = feature;
  if (id == null) return feature;
  return Number.isFinite(id) ? id : String(id);
}

/**
 * The drawn parts of a feature collection, one per thing the GeoJSON loader
 * made an entity of, in its order and under its ids: a polygon, line or
 * point per part of a multi-geometry, the feature's id taking `_2`, `_3`…
 * when repeated, and an empty part for a null geometry. A feature without
 * an id gets one of its own. Throws as the loader does on a missing or
 * unknown geometry.
 * @param {object[]} features
 * @returns {Array<{id: string, kind: 'polygon'|'line'|'point'|'empty',
 *   feature: object, coordinates?: any}>}
 */
export function localGeojsonParts(features) {
  const parts = [];
  const taken = new Set();
  const idOf = (feature) => {
    const base =
      feature.id === undefined || feature.id === null
        ? `local-part:${parts.length}`
        : String(feature.id);
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
    return id;
  };
  const add = (feature, kind, coordinates) => {
    const id = idOf(feature);
    taken.add(id);
    parts.push({ id, kind, feature, coordinates });
  };
  const polygon = (feature, rings) => {
    if (rings.length === 0 || rings[0].length === 0) return;
    add(feature, 'polygon', rings);
  };
  const geometry = (feature, shape) => {
    switch (shape.type) {
      case 'Point':
        return add(feature, 'point', shape.coordinates);
      case 'MultiPoint':
        for (const point of shape.coordinates) add(feature, 'point', point);
        return;
      case 'LineString':
        return add(feature, 'line', shape.coordinates);
      case 'MultiLineString':
        for (const line of shape.coordinates) add(feature, 'line', line);
        return;
      case 'Polygon':
        return polygon(feature, shape.coordinates);
      case 'MultiPolygon':
        for (const rings of shape.coordinates) polygon(feature, rings);
        return;
      case 'GeometryCollection':
        for (const inner of shape.geometries) geometry(feature, inner);
        return;
      default:
        throw new Error(`Unknown geometry type: ${shape.type}`);
    }
  };
  for (const feature of features) {
    if (feature.geometry === null) {
      add(feature, 'empty');
      continue;
    }
    if (!feature.geometry) throw new Error('feature.geometry is required.');
    geometry(feature, feature.geometry);
  }
  return parts;
}

function anonymousContent(feature) {
  const properties = { ...(feature.properties ?? {}) };
  // The library computes rank from the whole snapshot. Inserting a newer
  // row can change it even when this source feature is unchanged.
  delete properties.__gevRank;
  return JSON.stringify([feature.geometry, properties], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

/** Keep anonymous Context keys independent of renderer part order. */
function anonymousContextKeys(parts, layerId, previous, nextKey) {
  const keys = new Map();
  const placeOf = new Map();
  const sourceIds = new Map();
  const sourceIdCounts = new Map();
  for (const { feature, kind, coordinates } of parts) {
    if (feature.id != null || kind === 'empty' || keys.has(feature)) continue;
    const point =
      kind === 'point'
        ? coordinates
        : kind === 'line'
          ? coordinates[0]
          : coordinates[0][0];
    const properties = feature.properties ?? {};
    const { name } = mapAnalystRecord({ properties }, layerId);
    placeOf.set(feature, JSON.stringify([point[1], point[0], name]));
    const sourceId = Object.hasOwn(properties, '__gevSourceId')
      ? properties.__gevSourceId
      : null;
    if (typeof sourceId === 'string' && sourceId) {
      sourceIds.set(feature, sourceId);
      sourceIdCounts.set(sourceId, (sourceIdCounts.get(sourceId) ?? 0) + 1);
    }
    keys.set(feature, null);
  }
  const uniqueId = (feature) => {
    const id = sourceIds.get(feature);
    return id && sourceIdCounts.get(id) === 1 ? id : null;
  };

  // Match the feed's own id first, wherever the feature moved. Every feature
  // still claims its place for the next snapshot.
  const byLocation = new Map();
  for (const feature of keys.keys()) {
    keys.set(feature, previous?.sourceKeys.get(uniqueId(feature)) ?? null);
    const place = placeOf.get(feature);
    if (!byLocation.has(place)) byLocation.set(place, []);
    byLocation.get(place).push(feature);
  }

  const groups = new Map();
  for (const [place, features] of byLocation) {
    const before = previous?.places.get(place);
    if (features.length === 1 && !before?.byContent) {
      const feature = features[0];
      const owner = sourceIds.get(feature) ?? null;
      const key =
        keys.get(feature) ?? (before?.owner === owner ? before.key : nextKey());
      keys.set(feature, key);
      groups.set(place, { feature, key, owner });
      continue;
    }

    // Once a place is ambiguous, keep matching its surviving features by
    // content. A singleton entering a collision can only keep an exact match.
    const oldKeys =
      before?.byContent ??
      (before && new Map([[anonymousContent(before.feature), [before.key]]]));
    const featuresByContent = new Map();
    for (const feature of features) {
      const content = anonymousContent(feature);
      if (!featuresByContent.has(content)) featuresByContent.set(content, []);
      featuresByContent.get(content).push(feature);
    }
    const byContent = new Map();
    groups.set(place, { byContent });
    for (const [content, matches] of featuresByContent) {
      const prior = oldKeys?.get(content);
      const own = matches.length === 1 ? keys.get(matches[0]) : null;
      // A different number of exact duplicates leaves no way to tell
      // which of those identical features survived.
      const ids = own
        ? [own]
        : prior?.length === matches.length
          ? prior
          : matches.map(() => nextKey());
      byContent.set(content, ids);
      for (const [index, feature] of matches.entries())
        keys.set(feature, ids[index]);
    }
  }
  const sourceKeys = new Map();
  for (const [feature, key] of keys) {
    const id = uniqueId(feature);
    if (id) sourceKeys.set(id, key);
  }
  return { keys, groups: { places: groups, sourceKeys } };
}

const lonLatOf = (coordinates) => ({
  lon: coordinates[0],
  lat: coordinates[1],
});
const distance = (a, b) => Math.sqrt(distanceSquared(a, b));
function distanceSquared(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}
const copy = (p) => ({ x: p.x, y: p.y, z: p.z });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * The horizontal field of view the stems are sized by: the wider of the
 * two angles, as the default renderer's frustum states its field of view.
 */
function wideFov(pose) {
  const fovy = Number.isFinite(pose?.fovy) ? pose.fovy : Math.PI / 3;
  const aspect = pose?.aspectRatio;
  return Number.isFinite(aspect) && aspect > 1
    ? 2 * Math.atan(Math.tan(fovy / 2) * aspect)
    : fovy;
}

/**
 * A layer drawing a bundled GeoJSON dataset through the renderer's draw
 * port: polygons and lines on the ground, and on each polygon or point a
 * 3D stem with a dot on its tip, sized to the camera and lifted onto the
 * sampled surface. Clicking any of it selects the feature and flies there.
 * @param {object} options Dataset URL (or a `loadFeatures({signal})` loader
 *   resolving to GeoJSON features), identity, appearance (an optional
 *   `featureColor(properties)` returns a CSS colour per feature) and optional
 *   adapters.
 * @param {object} services Caller-owned operations; see docs/INFRASTRUCTURE-LAYERS.md.
 *   An optional `getSelectedEntityContext()` lets `replaceFeatures` keep the
 *   selection on a feature the new set still has.
 * @returns {object} A fresh layer implementing init/enable/disable/update/destroy/getStats/getAnalystRecords.
 * One live instance per layer id is allowed in a given viewer/context/overlay host.
 * Destroy the previous instance before replacing it. Importing creates no layers.
 */
export function createLocalGeoJsonLayer(
  {
    id,
    url,
    name,
    color,
    icon = '📍',
    source = 'Local JSONL',
    labels = true,
    labelMax = DEFAULT_LABEL_MAX,
    labelGridPx = DEFAULT_LABEL_GRID_PX,
    loadFeatures = null,
    featureColor = null,
    markerStyle = 'pin',
    badgeGlyph = 'site',
    badgeGlyphColor = null,
    badgeDiscFill = '#0a0e12',
    cardStyle = null,
    overlayOptions = null,
    stemConfig = null,
    stemStyle = 'solid',
    atlasTiers = null,
    globeDotsLimit = 0,
    globeDotColor = null,
    globeDotSizePx = 4.5,
    globeDotAlpha = 0.95,
    globeDotMinHeightM = 1_500_000,
    // Smallest on-screen size (CSS px across) at which a polygon's fill is
    // built, and then only for a visible feature in frame. The selected
    // feature's fill is built at any size. 0 (the default) builds every
    // fill once. Datacenters pass INFRA_FOOTPRINT_MIN_PX (6 px).
    footprintMinPx = 0,
    inputFor = defaultInputFor,
    projectToWindow = (viewer, position) =>
      findQuery(viewer)?.project(position) ?? null,
    // Many at once into the caller's buffers; false with no scene to ask.
    projectManyToWindow = (viewer, worldXyz, screenXy) => {
      const query = findQuery(viewer);
      if (typeof query?.projectMany !== 'function') return false;
      query.projectMany(worldXyz, screenXy);
      return true;
    },
  },
  {
    overlayHost,
    registerEntityContext,
    selectEntityContext,
    clearSelectedEntityContextForLayer,
    removeEntityContextsForLayer,
    getSelectedEntityContext = null,
    governorRequestRender,
  },
) {
  const useBadgeMarkers = markerStyle === 'badge';
  const hasGlobeDots =
    (Number.isFinite(globeDotsLimit) && globeDotsLimit > 0) ||
    globeDotsLimit === Number.POSITIVE_INFINITY;
  const footprintsGated = footprintMinPx > 0;
  const layerDrawOrder = spriteDrawOrder(id);
  const setPrefix = `${id}:${++layerInstances}`;
  /** Builds made so far: each draws under set ids of its own. */
  let builds = 0;
  let anonymousGroups;
  let anonymousSequence = 0;
  /** Bumped by each `replaceFeatures`, so only the latest one swaps in. */
  let replacements = 0;
  /** The pins its points stand on, one image per distinct marker. */
  const pinMaker = createGeojsonPins();
  /** What this layer draws while built: its sets and parts, or null. */
  let _drawn = null;
  let _enabled = false;
  let _inGlobeDotBand = false;
  let _globeDotBandInit = false;
  let _clickSubscription = null;
  /**
   * The records whose badges are drawn, as the last visibility walk left
   * them, and the buffers their places are projected through every frame.
   */
  const _badgeRecords = [];
  let _badgeWorldXyz = new Float64Array(0);
  let _badgeScreenXy = new Float32Array(0);
  let _badgeFrameRemover = null;

  /**
   * Give the overlay host where every drawn badge is on screen now, so no
   * label is placed over one. Every rendered frame, not at the visibility
   * walk's 450 ms pace: the host places labels every frame, and a pan moves
   * a badge well off where the last walk saw it. Whatever the eye's altitude
   * while badges are drawn: another layer's labels show where this layer's
   * own have faded out. None in the globe-dot band, where no badge is drawn.
   */
  const publishBadgeObstacles = (viewer) => {
    if (!useBadgeMarkers || !_enabled || !_drawn) return;
    let count = 0;
    if (!_inGlobeDotBand) {
      if (_badgeWorldXyz.length < _badgeRecords.length * 3) {
        _badgeWorldXyz = new Float64Array(_badgeRecords.length * 3);
        _badgeScreenXy = new Float32Array(_badgeRecords.length * 2);
      }
      for (let i = 0; i < _badgeRecords.length; i++) {
        const record = _badgeRecords[i];
        if (!record.visible || record.staggerHidden) continue;
        _badgeWorldXyz[count * 3] = record.tip.x;
        _badgeWorldXyz[count * 3 + 1] = record.tip.y;
        _badgeWorldXyz[count * 3 + 2] = record.tip.z;
        count++;
      }
      if (
        count > 0 &&
        !projectManyToWindow(
          viewer,
          _badgeWorldXyz.subarray(0, count * 3),
          _badgeScreenXy.subarray(0, count * 2),
        )
      )
        count = 0;
    }
    _overlayPublisher.markers(
      _badgeScreenXy,
      count,
      count > 0 ? SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX : 0,
    );
  };
  let _count = 0;
  /** @type {number|null} Timestamp of the last successful dataset load. */
  let _lastUpdate = null;
  /** @type {string|null} Short reason the bundled dataset failed to load. */
  let _error = null;
  let _preRenderRemover = null;
  let _cameraMoveEndRemover = null;
  let _stemRecords = [];
  let _stemGeometryDirty = true;
  /**
   * `atlasTiers` (badge mode): stems and markers follow the shared Atlas eye
   * height curve (`data/atlasMarkers.js`) instead of camera distance alone:
   * no stem and the dot above the 25 km metro tier, a stem that grows out of
   * the ground through the metro tier and sinks back into it on the approach
   * to the street tier, and the badge flat on its ground point below 2.5 km.
   * `{ metroStemPx }` sizes the full metro stem (CSS px). The stem is eased
   * over time (`atlasStems`) and read on every frame, ahead of the walk's own
   * interval: a frame whose stem moved only re-sizes the stems already drawn
   * (no LOD selection, no label pass), and a still view with a settled stem
   * does nothing between walks.
   */
  const atlasTiered = Boolean(atlasTiers) && markerStyle === 'badge';
  const atlasStems = atlasTiered ? createAtlasStemAnimator() : null;
  /**
   * What the records draw now: how much of the metro stem (0..1), whether
   * they are street badges, and `fresh` while new records have yet to take
   * either.
   */
  const atlasTier = {
    factor: 0,
    street: false,
    badgeScale: 1,
    badgeAlpha: 1,
    fresh: true,
  };
  /** The stem curve of the eased stem, rewritten in place each frame. */
  const atlasStemConfig = {
    streetFlushM: 0,
    cityRiseEndM: 0,
    cityPlateauEndM: Infinity,
    orbitFlushM: Infinity,
    cityPeakPx: 0,
  };
  const atlasMetroStemPx = Number.isFinite(atlasTiers?.metroStemPx)
    ? atlasTiers.metroStemPx
    : 30;
  /**
   * Where the eye was when the standing Atlas stems were last sized. A stem
   * is a length in pixels, drawn as metres at its record's distance: an eye
   * that has since moved re-sizes them, so a continuous zoom holds each stem
   * at its length instead of correcting it when the camera settles.
   */
  const _atlasStemEye = { x: Number.NaN, y: Number.NaN, z: Number.NaN };
  /**
   * The record id of this layer's selected feature, or null: the one the
   * shared context store holds (`getSelectedEntityContext`), so a click on
   * another entity, on empty map or on the card's close clears it. It draws
   * with the focus-bracket badge and, a polygon, a highlighted footprint, and
   * stays in the LOD active set while selected.
   */
  let _selectedFeatureId = null;
  const selectionCollapse = createAtlasSelectionCollapse({
    selectedScale: SELECTED_MARKER_SCALE,
    streetStartScale: 1,
  });
  let _removeSelectionListeners = null;
  let _lastVisibilityUpdate = 0;
  /** When the walks last chose the fills to build. */
  let _lastFootprintPlanMs = Number.NEGATIVE_INFINITY;
  let _destroyed = false;
  let _loadPromise = null;
  let _loadController = null;
  let _parseController = null;
  let _loadSeq = 0;
  /**
   * Raw fetched GeoJSONL text held while parsing is aborted by disable() so a
   * later enable() resumes without refetching; cleared once `_cachedFeatures`
   * is materialized or on destroy()/dropCachedFeatures().
   * @type {string|null}
   */
  let _cachedText = null;
  let _activeViewer = null;
  let _groundRetryExhausted = false;
  /**
   * The parsed bundled dataset, kept across disable/enable so a re-enable
   * rebuilds its sets without refetching. The sets themselves are NOT kept:
   * a hidden set still holds its primitives, and the ~11k features of the
   * three bundled layers hold hundreds of MB, so leaving them parked after a
   * toggle-off made the whole scene render ~2× slower for the rest of the
   * session (owner field test 2026-09-13).
   * @type {Array<object>|null}
   */
  let _cachedFeatures = null;
  /**
   * Globe-LOD active set: the record ids allowed to carry a live stem right
   * now. This bounds geometry refreshes and ground-sample work to the
   * camera-height budget in localGeojsonLod.js. Recomputed only
   * when the camera moves (`_stemGeometryDirty`, raised by moveEnd and by the
   * motion fallback below). Empty means "not computed yet" — the first
   * post-enable walk fills it.
   * @type {Set<string>}
   */
  let _activeLodIds = new Set();
  /** Eviction-grace bookkeeping for `_activeLodIds` (id -> {misses, since}). */
  let _lodGraceState = new Map();
  /** Budget cap the most recent camera-height band produced (0 until computed). */
  let _lastLodBudgetLimit = 0;
  /**
   * False until the first post-enable preRender walk has run the LOD
   * selection. While false the walk treats every record as active (old
   * behavior); once true, an EMPTY `_activeLodIds` legitimately means "nothing
   * should carry a stem right now" (e.g. every feature occluded), not "not
   * computed yet".
   */
  let _lodComputed = false;
  /**
   * Camera position the last LOD selection ran from — the reference the motion
   * fallback measures travel against. Preallocated: the walk copies into it,
   * so a moving camera allocates nothing per pass. Only meaningful while
   * `_lodComputed` is true.
   */
  const _lastLodCameraPos = { x: 0, y: 0, z: 0 };
  /** Last time the motion-fallback probe window opened (or a selection ran). */
  let _lastLodProbeMs = Number.NEGATIVE_INFINITY;
  let _groundRetryTimer = null;
  /** Consecutive self-armed retries since the last grounding/camera motion. */
  let _groundRetryArms = 0;
  /** Last observed height-sampling support; null until the first walk. */
  let _lastGroundSampleCapability = null;
  /** True when the previous walk deferred in-range, in-view pins due to per-frame budget. */
  let _groundBudgetContinuation = false;
  /** Timestamp when the current budget-continuation sweep began (prevents slow-frame starvation). */
  let _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;

  /**
   * Coalesced one-shot: ask the governor for a frame once the retry window
   * has elapsed, so the preRender ground-sample retry actually runs while the
   * camera is parked. One timer for the whole layer (not per record) — the
   * retry pass walks every record anyway. (perf rebase 2026-08-17)
   *
   * When `deferred` is true (records were skipped only because the per-frame
   * sample budget ran out, not because they failed), request the next frame
   * immediately without consuming `_groundRetryArms` or waiting the 2 s
   * miss-retry cooldown so a parked camera converges across consecutive frames.
   *
   * Two gates keep this from becoming an idle leak (review round 2):
   *   - CAPABILITY: without height sampling the sample can never succeed, so
   *     a timer here would re-arm on every requested frame, forever. Records
   *     simply stay at ellipsoid height — exactly the pre-perf keyless
   *     behavior.
   *   - BUDGET: sampling can be supported and still keep failing (no sampleable
   *     surface yet/ever). Give up after GROUND_SAMPLE_MAX_ARMED_RETRIES
   *     consecutive arms; free camera-motion frames still retry.
   * @param {object} viewer
   * @param {{deferred?: boolean}} [options]
   * @returns {void}
   */
  function scheduleGroundRetryRender(viewer, { deferred = false } = {}) {
    if (!_enabled) return;
    if (!heightsOf(viewer).supported().surface) return;
    if (deferred) {
      if (_groundRetryTimer) {
        clearTimeout(_groundRetryTimer);
        _groundRetryTimer = null;
      }
      const frame = findFrame(viewer);
      if (typeof frame?.requestRender === 'function') {
        frame.requestRender(`local-ground-retry:${id}`);
      } else {
        governorRequestRender(`local-ground-retry:${id}`);
      }
      return;
    }
    if (_groundRetryTimer) return;
    if (_groundRetryArms >= GROUND_SAMPLE_MAX_ARMED_RETRIES) {
      _groundRetryExhausted = true;
      return;
    }
    _groundRetryArms += 1;
    _groundRetryTimer = setTimeout(() => {
      _groundRetryTimer = null;
      if (!_enabled || _destroyed) return;
      governorRequestRender(`local-ground-retry:${id}`);
    }, GROUND_SAMPLE_RETRY_MS);
  }

  function clearGroundRetryRender() {
    _groundRetryArms = 0;
    _groundRetryExhausted = false;
    _lastGroundSampleCapability = null;
    _groundBudgetContinuation = false;
    _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
    if (!_groundRetryTimer) return;
    clearTimeout(_groundRetryTimer);
    _groundRetryTimer = null;
  }
  const _overlayPublisher = createLocalInfrastructureOverlayPublisher({
    sourceId: id,
    host: overlayHost,
  });

  /** Register the context of each record a build made. */
  function registerContexts(records) {
    for (const record of records)
      registerEntityContext(record.carrier, record.context);
  }

  /** Let go of every set a build made. */
  function disposeSets(sets) {
    for (const set of Object.values(sets)) {
      try {
        set.dispose();
      } catch {
        /* its scene is already gone */
      }
    }
  }

  /**
   * Take the built sets out of the scene entirely. The parsed features stay
   * cached, so the next enable() rebuilds without a fetch; what must not
   * survive a disable is what the sets draw and hold.
   */
  const releaseDrawn = () => {
    if (!_drawn) return;
    const drawn = _drawn;
    _drawn = null;
    _stemRecords = [];
    _stemGeometryDirty = true;
    _lastVisibilityUpdate = Number.NEGATIVE_INFINITY;
    _selectedFeatureId = null;
    removeEntityContextsForLayer(id);
    disposeSets(drawn.sets);
  };

  /**
   * The record of this layer's feature the shared context store holds
   * selected, or null. `selected` overrides the store's answer (a tracking
   * layer announces its subject before it replaces the store's).
   */
  function selectedRecord(drawn, selected) {
    if (selected === undefined) selected = getSelectedEntityContext?.() ?? null;
    if (selected?.layerId !== id || typeof selected.id !== 'string')
      return null;
    return (
      drawn.parts.get(selected.id.slice(id.length + 1))?.carrier.record ?? null
    );
  }

  /**
   * Bring the drawn selection in step with the shared context store: the
   * record let go draws as it did, the one selected takes the focus-bracket
   * badge (or a larger ringed dot or pin) and, a polygon, a brighter fill
   * under a crisp outline of its footprint. One Map read when nothing
   * changed. A change rewrites the two records' own items. Selecting a
   * polygon whose fill has yet to be built also rebuilds its fill set.
   * @param {object} drawn The built sets and parts.
   * @param {object|null} [selected] The selected context, over the store's.
   * @returns {boolean} Whether the selection changed.
   */
  function applyRecordCollapse(record) {
    if (!record) return;
    const state = selectionCollapse.stateFor(record.id);
    record.collapsePhase = state.phase;
    record.collapseFactor = state.factor;
    record.collapseScale = state.scale;
    record.collapseAlpha = state.alpha;
  }

  function syncSelection(drawn, selected, { onHandoff = null } = {}) {
    const next = selectedRecord(drawn, selected);
    const nextId = next?.id ?? null;
    if (nextId === _selectedFeatureId) return false;
    const previous =
      _selectedFeatureId === null
        ? null
        : (drawn.parts.get(_selectedFeatureId)?.carrier.record ?? null);
    _selectedFeatureId = nextId;
    if (previous) previous.selected = false;
    if (next) {
      next.selected = true;
      // Never evicted, hidden by a neighbour's badge or lifted while selected.
      _activeLodIds.add(next.id);
      if (useBadgeMarkers) {
        const hasStem =
          !_inGlobeDotBand &&
          (!atlasTiered || atlasTier.factor > 0) &&
          !next.stemFlush &&
          next.baseStemHeightM > 0 &&
          next.visible &&
          !next.staggerHidden;
        selectionCollapse.select(next.id, {
          stemFactor: hasStem ? 1 : 0,
          street: Boolean(next.atlasStreet),
          onHandoff,
        });
        applyRecordCollapse(next);
        if (next.collapsePhase !== 'collapsing') {
          // Anchor the flat focus badge and its label directly on the ground site.
          next.stemFlush = true;
          next.baseStemFlush = true;
          next.baseStemHeightM = 0;
          Object.assign(next.tip, next.base);
        }
      } else {
        onHandoff?.();
      }
      if (previous && useBadgeMarkers) applyRecordCollapse(previous);
    } else if (previous && useBadgeMarkers) {
      selectionCollapse.deselect(previous.id);
      applyRecordCollapse(previous);
    }
    const changed = [previous, next].filter(Boolean);
    if (useBadgeMarkers) {
      drawn.sets.pins.upsert(changed.map(badgeMarkerItem));
      drawn.sets.stems.upsert(changed.map(stemItem));
    } else {
      drawn.sets.dots.upsert(changed.map(dotItem));
      const pins = changed.filter((record) => record.part.kind === 'point');
      if (pins.length) drawn.sets.pins.upsert(pins.map(pinItem));
    }
    // The selected footprint is drawn at any height. An unbuilt one joins
    // the set here so the upsert below adds it at once. Adding one rebuilds
    // the set, and a rebuild would drop one still building, so while one
    // is, the selected fill waits for the next rebuild, planned once that
    // one is drawn. The next walk drops it once let go.
    if (next?.part.kind === 'polygon' && !drawn.footprints.has(next)) {
      const role = next.part.raised ? 'raised' : 'fills';
      if (drawn.footprintBuilding[role]) {
        drawn.footprintReplan = true;
      } else {
        drawn.footprints.add(next);
        noteFootprintBuild(drawn, role);
      }
    }
    upsertFootprints(drawn, changed);
    drawn.sets.selection.set(next ? selectionOutlineItems(next) : []);
    // The next walk re-reads the LOD set and the badge stagger around it.
    _stemGeometryDirty = true;
    _lastVisibilityUpdate = Number.NEGATIVE_INFINITY;
    _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
    return true;
  }

  /** A selection event: bring the map in step now, and draw it. */
  function onSelectionEvent(event) {
    if (!_enabled || !_drawn) return;
    const changed =
      event?.type === 'gev:awareness-subject-selected'
        ? syncSelection(_drawn, event.detail ?? null)
        : syncSelection(_drawn);
    if (changed) governorRequestRender(`local-selection:${id}`);
  }

  /** Let this layer's selection go, on the map and in the shared store. */
  function releaseSelection() {
    if (_selectedFeatureId === null) return;
    clearSelectedEntityContextForLayer(id);
    if (_drawn && syncSelection(_drawn))
      governorRequestRender(`local-selection:${id}`);
  }

  const SELECTION_EVENTS = [
    'gev:entity-selected',
    'gev:entity-selection-cleared',
    'gev:awareness-subject-selected',
  ];
  function listenForSelection() {
    const target = globalThis.window;
    if (_removeSelectionListeners || !target?.addEventListener) return;
    for (const event of SELECTION_EVENTS)
      target.addEventListener(event, onSelectionEvent);
    _removeSelectionListeners = () => {
      for (const event of SELECTION_EVENTS)
        target.removeEventListener?.(event, onSelectionEvent);
    };
  }

  const syncGlobeDotBand = (drawn, poseHeight, { force = false } = {}) => {
    if (!hasGlobeDots || !drawn?.sets?.globeDots) return false;
    const h = Number.isFinite(poseHeight) ? poseHeight : 0;
    const nextInBand = !_globeDotBandInit
      ? h >= globeDotMinHeightM
      : _inGlobeDotBand
        ? h >= globeDotMinHeightM * 0.92
        : h >= globeDotMinHeightM * 1.08;
    const wasInit = _globeDotBandInit;
    const wasInBand = _inGlobeDotBand;
    _globeDotBandInit = true;
    _inGlobeDotBand = nextInBand;
    if (wasInBand && !nextInBand) _stemGeometryDirty = true;
    if (!wasInit || wasInBand !== nextInBand || force) {
      drawn.sets.globeDots.show = nextInBand;
      drawn.sets.pins.show = !nextInBand;
      drawn.sets.stems.show = !nextInBand;
      drawn.sets.fills.show = !nextInBand;
      drawn.sets.raised.show = !nextInBand;
      // A hidden set says nothing drawn: a rebuild it was building no
      // longer holds the next one back.
      if (nextInBand) {
        drawn.footprintBuilding.fills = false;
        drawn.footprintBuilding.raised = false;
      }
      drawn.sets.lines.show = !nextInBand;
      drawn.sets.dots.show = !nextInBand;
      drawn.sets.selection.show = !nextInBand;
    }
    return nextInBand;
  };

  const disableLayer = (viewer) => {
    _enabled = false;
    _activeViewer = null;
    _loadSeq += 1;
    _parseController?.abort();
    _parseController = null;
    selectionCollapse.reset();
    _inGlobeDotBand = false;
    _globeDotBandInit = false;
    clearGroundRetryRender();
    _activeLodIds = new Set();
    _lodGraceState = new Map();
    _lastLodBudgetLimit = 0;
    _lodComputed = false;
    _lastLodProbeMs = Number.NEGATIVE_INFINITY;
    releaseDrawn();
    _overlayPublisher.hide();
    clearSelectedEntityContextForLayer(id);
    _removeSelectionListeners?.();
    _removeSelectionListeners = null;
    if (_preRenderRemover) {
      _preRenderRemover();
      _preRenderRemover = null;
    }
    if (_badgeFrameRemover) {
      _badgeFrameRemover();
      _badgeFrameRemover = null;
    }
    _badgeRecords.length = 0;
    if (_cameraMoveEndRemover) {
      _cameraMoveEndRemover();
      _cameraMoveEndRemover = null;
    }
  };

  /**
   * Build the sets for the parsed features: a fill for each polygon (with a
   * footprintMinPx the walks build them instead), a draped
   * line for each line, a pin for each point, and a stem and its dot
   * for each polygon and point. Hidden until the enable finishes, as the
   * loader's data source was. Each record's context is made here and
   * registered by the caller once the build has succeeded.
   */
  function buildDrawn(viewer, features) {
    const draw = drawOf(viewer);
    const rgba = cssColor(color) ?? [1, 1, 1, 1];
    const fillColor = [rgba[0], rgba[1], rgba[2], FILL_ALPHA];
    // An optional per-feature colour (Data Library colorBy): its CSS value
    // and RGBA, one per distinct value.
    const colors = new Map();
    const colorOf = (properties) => {
      const css =
        (typeof featureColor === 'function' && featureColor(properties)) ||
        color;
      if (css === color) return { css, rgba };
      if (!colors.has(css)) colors.set(css, { css, rgba: cssColor(css) });
      const found = colors.get(css);
      return found.rgba ? found : { css: color, rgba };
    };
    const parts = localGeojsonParts(features);
    const sets = {};
    // The count is of features, not parts: a multi-part feature is one item.
    const built = {
      sets,
      parts: new Map(),
      areas: new Map(),
      records: [],
      anonymous: anonymousContextKeys(
        parts,
        id,
        anonymousGroups,
        () => `geojson:anonymous:${setPrefix}:${++anonymousSequence}`,
      ),
      count: new Set(parts.map((part) => localFeatureKey(part.feature))).size,
      // The polygon records whose fills are built.
      footprints: new Set(),
      // A rebuild of the fills or raised set not yet drawn (only where sets
      // say when they are drawn), and whether a plan wanted another
      // meanwhile: it is planned again once the rebuild is drawn.
      footprintBuilding: { fills: false, raised: false },
      footprintReplan: false,
      footprintsTellDrawn:
        footprintsGated && drawCapabilitiesOf(viewer).has('setDrawn'),
      // The largest footprint's diameter, and the highest any footprint's
      // nearest point can stand: no plan tests halls one by one from where
      // even the largest is too small to build.
      footprintLargestM: 0,
      footprintTopM: 0,
      // How many footprints the last plan measured on screen.
      footprintsMeasured: 0,
    };
    const prefix = `${setPrefix}:${++builds}`;
    try {
      sets.fills = draw.shapes({ id: `${prefix}:fills`, show: false });
      // Raised polygons apart: a ground fill showing or hiding changes in
      // place only in a set of ground fills.
      sets.raised = draw.shapes({ id: `${prefix}:raised`, show: false });
      if (built.footprintsTellDrawn)
        for (const role of ['fills', 'raised'])
          sets[role].on('drawn', () => footprintSetDrawn(built, role));
      sets.lines = draw.lines({ id: `${prefix}:lines`, show: false });
      // The selected feature's footprint outline: empty until one is selected.
      sets.selection = draw.lines({ id: `${prefix}:selection`, show: false });
      sets.pins = draw.icons({
        id: `${prefix}:pins`,
        show: false,
        ...(useBadgeMarkers ? { horizonCull: true } : {}),
        ...(layerDrawOrder < 0 ? { drawOrder: layerDrawOrder } : {}),
      });
      sets.stems = draw.lines({
        id: `${prefix}:stems`,
        show: false,
        ...(layerDrawOrder < 0 ? { drawOrder: layerDrawOrder } : {}),
      });
      sets.dots = draw.points({
        id: `${prefix}:dots`,
        show: false,
        ...(layerDrawOrder < 0 ? { drawOrder: layerDrawOrder } : {}),
      });
      if (hasGlobeDots) {
        sets.globeDots = draw.icons({
          id: `${prefix}:globe-dots`,
          show: false,
          horizonCull: true,
          ...(layerDrawOrder < 0 ? { drawOrder: layerDrawOrder } : {}),
        });
      }

      const lines = [];
      const pins = [];
      for (const part of parts) {
        if (part.kind === 'empty') continue;
        const properties = part.feature.properties ?? {};
        // The object every item of this part carries as its `meta`: what a
        // click or point-and-ask hit hands back, and the context carrier.
        const carrier = { layerId: id, id: part.id, record: null };
        part.carrier = carrier;
        built.parts.set(part.id, part);
        // The feature's own simplestyle properties, as the loader read them.
        const style = part.feature.properties;
        if (part.kind === 'line') {
          const line = rhumbPositions(part.coordinates);
          part.contextLine = contextLine(line);
          const positions = line.map(({ lon, lat }) =>
            fromDegrees(lon, lat, 0),
          );
          part.flyTo = lonLatOf(part.coordinates[0]);
          const stroke = strokeOf(style, rgba);
          lines.push({
            id: part.id,
            positions,
            widthPx: stroke.widthPx,
            mode: 'draped',
            style: { kind: 'solid', color: stroke.color },
            meta: carrier,
          });
          continue;
        }

        const own = colorOf(properties);
        let lon;
        let lat;
        if (part.kind === 'polygon') {
          // Heights on the first position make the loader's polygon one of
          // per-position heights, outlined, its edges straight between its
          // positions; without, it lies on the ground along rhumb lines.
          const raised = part.coordinates[0][0].length > 2;
          part.raised = raised;
          part.rings = part.coordinates.map((ring) =>
            raised
              ? ring.map(([lon, lat, h]) => ({
                  lon,
                  lat,
                  height: Number(h) || 0,
                }))
              : rhumbPositions(ring),
          );
          const key = localFeatureKey(part.feature);
          const polygon = part.rings.map((ring) =>
            ring.map(({ lon, lat }) => [lon, lat]),
          );
          const polygons = built.areas.get(key);
          if (polygons) polygons.push(polygon);
          else built.areas.set(key, [polygon]);
          // A feature colour of its own fills it, over its simplestyle fill.
          part.fill =
            own.rgba === rgba
              ? fillOf(style, fillColor)
              : withAlpha(own.rgba, FILL_ALPHA);
          // The stem stands on the centre of the outer ring's bounding
          // sphere, carried to the surface; the sphere is what the frame
          // test culls the fill by.
          const sphere = sphereFromPoints(
            part.coordinates[0].map(([x, y, h]) =>
              fromDegrees(x, y, raised ? Number(h) || 0 : 0),
            ),
          );
          part.sphere = sphere;
          built.footprintLargestM = Math.max(
            built.footprintLargestM,
            2 * sphere.radius,
          );
          // Clamped, it drapes ground at most this high.
          built.footprintTopM = Math.max(
            built.footprintTopM,
            raised
              ? toLonLatH(sphere.center).height + sphere.radius
              : GROUND_SAMPLE_MAX_ABS_HEIGHT_M + sphere.radius,
          );
          const center = toLonLatH(sphere.center);
          lon = center.lon;
          lat = center.lat;
        } else {
          lon = part.coordinates[0];
          lat = part.coordinates[1];
          part.pinClamped = part.coordinates.length <= 2;
          part.pinPos = { lon, lat };
          if (!useBadgeMarkers) {
            const marker = markerOf(style, own.rgba);
            part.pin = pinMaker.pin({
              ...marker,
              symbol: style?.['marker-symbol'],
            });
            part.pinSize = marker.size;
          }
        }

        const groundHeight = 0; // Ellipsoid surface until a scene sample lands
        const base = fromDegrees(lon, lat, groundHeight);
        const tip = fromDegrees(lon, lat, INITIAL_TIP_HEIGHT_M);
        const recordId = part.id;
        const priority = labelPriorityFromProperties(properties, id);
        const record = {
          id: recordId,
          part,
          carrier,
          lon,
          lat,
          base,
          tip,
          nextTip: copy(tip),
          groundHeight,
          groundSampled: false,
          // Loaded terrain under an unsampled clamped fill, once found.
          footprintTerrainM: null,
          lastGroundSampleMs: Number.NEGATIVE_INFINITY,
          baseStemHeightM: 0,
          baseStemFlush: true,
          stemFlush: true,
          staggerTier: 0,
          staggerHidden: false,
          priority,
          properties,
          rgba: own.rgba,
          cssColor: own.css,
          badgeDot: useBadgeMarkers
            ? atlasGlowStemSvg({
                color: globeDotColor || own.css,
                stemUnits: 0,
                pip: true,
              }).image
            : null,
          badgeIcon: useBadgeMarkers
            ? tacticalBadgeSvg({
                glyph: badgeGlyph,
                accent: own.css,
                glyphColor: badgeGlyphColor ?? own.css,
                discFill: badgeDiscFill,
              })
            : null,
          // The selected badge: the same disc and glyph inside focus brackets.
          selectedIcon: useBadgeMarkers
            ? atlasBadgeStemSvg({
                rim: own.css,
                glyphMarkup: tacticalGlyphMarkup(
                  badgeGlyph,
                  badgeGlyphColor ?? own.css,
                  badgeDiscFill,
                  SELECTED_BADGE_GLYPH_SCALE,
                ),
                disc: badgeDiscFill,
                brackets: true,
                bracketColor: SELECTED_BRACKET_HEX,
                stemUnits: 0,
              }).image
            : null,
          selected: false,
          visible: true,
          entry: labels
            ? createLocalInfrastructureOverlayEntry({
                id: recordId,
                layerId: id,
                position: tip,
                properties,
                priority,
                accent: own.css,
                cardStyle,
                overlayOptions,
                // A badge is centred on the stem tip the label is anchored
                // to; a pin stands on it and keeps the entry's own gap.
                markerRadiusPx: useBadgeMarkers
                  ? SPATIAL_FACILITY_MARKER_SIZE_PX / 2
                  : 0,
              })
            : null,
          context: {
            id: `${id}:${recordId}`,
            layerId: id,
            layerName: name,
            source,
            label: featureLabelFromProperties(properties, id),
            properties,
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lon.toFixed(6)),
            // The surface base voice targeting projects. Ground sampling
            // re-grounds it in place, so this stays current.
            targetPosition: base,
          },
        };
        carrier.record = record;
        // A context record is active while its feature shows, is selected, or
        // is drawn in the globe-dot band (whose dots stay visible when a prior
        // close-in LOD pass hid the feature's pin).
        Object.defineProperty(carrier, 'show', {
          get: () =>
            record.visible || record.selected || (_enabled && _inGlobeDotBand),
          enumerable: true,
        });
        built.records.push(record);
        if (part.kind !== 'polygon' && !useBadgeMarkers)
          pins.push(pinItem(record));
      }
      // Gated, the walks choose the fills to build.
      if (!footprintsGated)
        drawFootprints(
          built,
          built.records.filter((record) => record.part.kind === 'polygon'),
        );
      sets.lines.set(lines);
      // On the Atlas tiers, drawn first in the current tier (the dot until a
      // tier is read), never through the legacy badge switch.
      if (atlasTiered)
        for (const record of built.records)
          record.atlasStreet = atlasTier.street;
      sets.pins.set(
        useBadgeMarkers ? built.records.map(badgeMarkerItem) : pins,
      );
      const gossamer = stemStyle === 'gossamer';
      for (const record of built.records) {
        if (gossamer) {
          record.stemGossamer = true;
          record.stemAlpha = GOSSAMER_STEM_ALPHA;
        } else if (useBadgeMarkers) record.stemAlpha = STEM_ALPHA;
      }
      sets.stems.set(built.records.map(stemItem));
      sets.dots.set(useBadgeMarkers ? [] : built.records.map(dotItem));
      if (hasGlobeDots && sets.globeDots) {
        const orbitalOrb = ATLAS_ORB_RECIPES.orbital;
        const globeOrbFor = (hex) =>
          atlasGlowStemSvg({
            color: hex,
            stem: 'none',
            coreRadius: orbitalOrb.coreRadius,
            coreOpacity: orbitalOrb.coreOpacity,
            haloRadius: orbitalOrb.haloRadius,
            haloOpacity: orbitalOrb.haloOpacity,
            haloMidOpacity: orbitalOrb.haloMidOpacity,
            rim: orbitalOrb.rim,
            rimWidth: orbitalOrb.rimWidth,
            rimOpacity: orbitalOrb.rimOpacity,
            pip: orbitalOrb.pip,
          }).image;
        const sharedGlobeOrb =
          globeDotColor || !featureColor
            ? globeOrbFor(globeDotColor || color)
            : null;
        const spritePx = Math.max(
          16,
          Math.round((globeDotSizePx / (2 * orbitalOrb.coreRadius)) * 48),
        );
        const globeDotSize = Object.freeze([spritePx, spritePx]);
        const ordered =
          globeDotsLimit === Number.POSITIVE_INFINITY ||
          built.records.length <= globeDotsLimit
            ? built.records
            : built.records
                .slice()
                .sort(compareLocalOverlayRecords)
                .slice(0, Math.floor(globeDotsLimit));
        sets.globeDots.set(
          ordered.map((record) => ({
            id: record.id,
            pos: copy(record.base),
            image: sharedGlobeOrb ?? globeOrbFor(record.cssColor),
            size: globeDotSize,
            scale: 1,
            alpha: globeDotAlpha,
            scaleByDistance: GLOBE_DOT_SCALE_BY_DISTANCE,
            anchor: 'center',
            disableDepthTest: Number.POSITIVE_INFINITY,
            meta: record.carrier,
            show: true,
          })),
        );
      }
    } catch (error) {
      disposeSets(sets);
      throw error;
    }
    return built;
  }

  /**
   * Write what a walk changed: the stems and tip markers (dots or GPU-instanced
   * badges) that moved or showed or hid, the fills and pins that showed or hid
   * (changed in place), and the pins standing on a tip that moved.
   */
  function writeChanges(drawn, moved, shown) {
    if (!moved.size && !shown.size) return;
    const stems = new Set([...moved, ...shown]);
    drawn.sets.stems.upsert([...stems].map(stemItem));
    if (useBadgeMarkers) {
      drawn.sets.pins.upsert([...stems].map(badgeMarkerItem));
    } else {
      drawn.sets.dots.upsert([...stems].map(dotItem));
    }
    const pins = [];
    for (const record of stems) {
      const { kind, pinClamped } = record.part;
      if (
        kind !== 'polygon' &&
        !useBadgeMarkers &&
        (shown.has(record) || !pinClamped)
      )
        pins.push(pinItem(record));
    }
    upsertFootprints(drawn, shown);
    if (pins.length) drawn.sets.pins.upsert(pins);
  }

  /**
   * Show, hide or recolour the fills of these records in `drawn.footprints`.
   * To add a fill, put its record in `drawn.footprints` first. The upsert
   * then adds it and rebuilds its set.
   * @param {object} drawn
   * @param {Iterable<object>} records
   */
  function upsertFootprints(drawn, records) {
    const ground = [];
    const raised = [];
    for (const record of records) {
      if (record.part.kind !== 'polygon' || !drawn.footprints.has(record))
        continue;
      (record.part.raised ? raised : ground).push(fillItem(record));
    }
    if (ground.length) drawn.sets.fills.upsert(ground);
    if (raised.length) drawn.sets.raised.upsert(raised);
  }

  /**
   * A rebuild of a fill set has started: where sets say when they are
   * drawn, the next one waits for it. A hidden set says nothing, so it
   * holds nothing back.
   * @param {object} drawn
   * @param {'fills'|'raised'} role
   */
  function noteFootprintBuild(drawn, role) {
    if (drawn.footprintsTellDrawn && drawn.sets[role].show)
      drawn.footprintBuilding[role] = true;
  }

  /**
   * A fill set's latest write is drawn. A plan that wanted to change the
   * set meanwhile runs again on the next frame.
   * @param {object} drawn
   * @param {'fills'|'raised'} role
   */
  function footprintSetDrawn(drawn, role) {
    drawn.footprintBuilding[role] = false;
    if (!drawn.footprintReplan || _drawn !== drawn || !_enabled) return;
    if (drawn.footprintBuilding.fills || drawn.footprintBuilding.raised) return;
    drawn.footprintReplan = false;
    _lastFootprintPlanMs = Number.NEGATIVE_INFINITY;
    governorRequestRender(`local-footprints:${id}`);
  }

  /**
   * Build the fills of exactly these polygon records and let go of the
   * rest, with their ground geometry. Each `set` rebuilds that set's
   * primitives, so a set whose fills stay the same is left alone, and one
   * whose last rebuild is not yet drawn keeps its fills: the renderer would
   * drop that rebuild for this one, and a set rebuilt faster than it builds
   * would never draw new fills. The plan runs again once it is drawn, so
   * the changes made meanwhile come in one rebuild.
   * @param {object} drawn
   * @param {Iterable<object>} records Polygon records.
   */
  function drawFootprints(drawn, records) {
    const next = new Set(records);
    const changed = { fills: false, raised: false };
    const roleOf = (record) => (record.part.raised ? 'raised' : 'fills');
    for (const record of next)
      if (!drawn.footprints.has(record)) changed[roleOf(record)] = true;
    for (const record of drawn.footprints)
      if (!next.has(record)) changed[roleOf(record)] = true;
    const held = [];
    for (const role of ['fills', 'raised']) {
      if (!changed[role] || !drawn.footprintBuilding[role]) continue;
      changed[role] = false;
      held.push(role);
      drawn.footprintReplan = true;
    }
    if (held.length) {
      // The held set keeps the fills it holds now.
      for (const record of next)
        if (held.includes(roleOf(record)) && !drawn.footprints.has(record))
          next.delete(record);
      for (const record of drawn.footprints)
        if (held.includes(roleOf(record))) next.add(record);
    }
    drawn.footprints = next;
    for (const role of ['fills', 'raised']) {
      if (!changed[role]) continue;
      drawn.sets[role].set(
        [...next].filter((record) => roleOf(record) === role).map(fillItem),
      );
      noteFootprintBuild(drawn, role);
    }
  }

  /**
   * Leave built the fills a walk wants: the selected feature's at any size,
   * and those of the visible features in frame big enough on screen. A fill
   * its marker covers (`markerCoversFill`) needs `footprintMinPx`; one it
   * does not, beside a tilted stem's foot, `INFRA_FOOTPRINT_UNCOVERED_MIN_PX`
   * (or `footprintMinPx`, if smaller). A built one is held down to that over
   * 1.15. Sizes are by depth along the camera's forward axis, as perspective
   * draws them. The frame is widened by a fraction of the camera's height.
   * Among the globe dots (`markersOnly`) the fills are hidden, so only the
   * selected one is kept; and from where even the layer's largest footprint
   * is too small uncovered, at the least depth anything in frame can have,
   * no feature is tested.
   * @param {object} drawn
   * @param {object} pose The walk's camera pose.
   * @param {ReturnType<typeof groundOf>} ground
   * @param {number} canvasHeightPx The canvas's CSS height.
   * @param {boolean} [markersOnly]
   */
  function planFootprints(
    drawn,
    pose,
    ground,
    canvasHeightPx,
    markersOnly = false,
  ) {
    if (!footprintsGated) return;
    const perPx = infraMetresPerPxPerM(pose.fovy, canvasHeightPx);
    const uncoveredMinPx = Math.min(
      footprintMinPx,
      INFRA_FOOTPRINT_UNCOVERED_MIN_PX,
    );
    // Nothing in frame stands nearer than the camera's height over the
    // highest footprint, nor less deep than that times the frame corner's
    // cosine.
    const any =
      !markersOnly &&
      Boolean(pose.direction) &&
      infraFootprintBigEnough(
        infraFootprintPx(
          drawn.footprintLargestM,
          (pose.height - drawn.footprintTopM) *
            infraFrameCornerCos(pose.fovy, pose.aspectRatio),
          perPx,
        ),
        uncoveredMinPx,
        true,
      );
    const planes = any ? viewPlanes(pose) : null;
    const eye = pose.position;
    const forward = any ? pose.direction : null;
    const heldMarginM = infraFootprintMarginM(pose.height, true);
    const enteringMarginM = infraFootprintMarginM(pose.height, false);
    const records = [];
    let measured = 0;
    for (const record of drawn.records) {
      if (record.part.kind !== 'polygon') continue;
      if (record.selected) {
        records.push(record);
        continue;
      }
      if (!any || !record.visible) continue;
      measured += 1;
      const built = drawn.footprints.has(record);
      const { center, radius } = record.part.sphere;
      const diameter = 2 * radius;
      const centerDepth =
        (center.x - eye.x) * forward.x +
        (center.y - eye.y) * forward.y +
        (center.z - eye.z) * forward.z;
      // How much deeper its centre is a metre higher up: a clamped fill
      // drapes the ground, above or below its sphere at 0 m.
      const upDepth = record.part.raised
        ? 0
        : dot(center, forward) / Math.hypot(center.x, center.y, center.z);
      const depthAt = (groundM) => centerDepth + groundM * upDepth - radius;
      // Too small on ground anywhere a sample accepts: no more to ask.
      const nearest = depthAt(
        -Math.sign(upDepth) * GROUND_SAMPLE_MAX_ABS_HEIGHT_M,
      );
      if (
        !infraFootprintBigEnough(
          infraFootprintPx(diameter, nearest, perPx),
          uncoveredMinPx,
          built,
        )
      )
        continue;
      const bigEnough = (groundM) => {
        const depth = depthAt(groundM);
        const px = infraFootprintPx(diameter, depth, perPx);
        const covered = markerCoversFill(record, pose, perPx, px / 2);
        return infraFootprintBigEnough(
          px,
          covered ? footprintMinPx : uncoveredMinPx,
          built,
        );
      };
      // The ground it drapes: sampled, or the loaded terrain once read
      // (the globe shown), or the ellipsoid under a hidden globe.
      let groundM = record.part.raised
        ? 0
        : record.groundSampled
          ? record.groundHeight
          : ground.globeShown
            ? record.footprintTerrainM
            : 0;
      let big = bigEnough(groundM ?? 0);
      if (!big && groundM === null) {
        // Too small at 0 m but maybe not where it stands: read the terrain.
        groundM = record.footprintTerrainM = loadedTerrain(ground, record);
        if (groundM !== null) big = bigEnough(groundM);
      }
      if (
        big &&
        footprintInFrame(
          record,
          planes,
          ground,
          built ? heldMarginM : enteringMarginM,
        )
      )
        records.push(record);
    }
    drawn.footprintsMeasured = measured;
    drawFootprints(drawn, records);
  }

  /**
   * Whether a record's marker covers its fill on screen, `fillRadiusPx` in
   * radius: the fill's centre (its base) is the stem's length on screen
   * from the marker on its tip (none straight down), and the marker is
   * drawn as large as the layer draws it now. A marker not shown covers
   * nothing.
   */
  function markerCoversFill(record, pose, perPx, fillRadiusPx) {
    const markerRadiusPx = useBadgeMarkers
      ? badgeMarkerRadiusPx(record, distance(pose.position, record.tip))
      : DOT_MARKER_RADIUS_PX;
    if (!(markerRadiusPx > fillRadiusPx)) return false;
    return infraFootprintCovered(
      stemOffsetPx(pose, record, perPx),
      fillRadiusPx,
      markerRadiusPx,
    );
  }

  /** Fly to where a clicked part stands, holding camera input meanwhile. */
  function flyToPart(viewer, input, part) {
    const target = part.carrier.record
      ? { lon: part.carrier.record.lon, lat: part.carrier.record.lat }
      : part.flyTo;
    if (!target) return;
    // Before the hold: with no camera, nothing would end it.
    const camera = cameraOf(viewer);
    // Hold camera input so the user's input doesn't cancel the flight.
    // A hold, not a flag: the flight ending must not hand input back under
    // a drag or the cockpit.
    const releaseCamera = input.suspendCamera('local-geojson-flight');
    camera.flyTo(
      { lon: target.lon, lat: target.lat, height: 5000 },
      {
        durationS: 1.5,
        easing: 'cubicInOut',
        onComplete: releaseCamera,
        onCancel: releaseCamera,
      },
    );
  }

  /**
   * The key a feature's Context record carries (`siteRecord`), which the
   * selected-thing card knows it by.
   */
  const featureCardKey = (feature) => {
    const key = localFeatureKey(feature);
    return typeof key === 'object'
      ? _drawn.anonymous.keys.get(feature)
      : `geojson:${typeof key === 'number' ? 'number' : 'id'}:${key}`;
  };

  const recordFeature = new WeakMap();
  const siteRecord = (feature, idForAnalyst, lat, lon, properties) => {
    const record = mapAnalystRecord(
      { id: idForAnalyst, lat, lon, properties },
      id,
    );
    const key = localFeatureKey(feature);
    const polygons = _drawn.areas.get(key);
    if (polygons)
      Object.defineProperty(record, CONTEXT_AREA, { value: polygons });
    record.key = featureCardKey(feature);
    Object.defineProperty(record, CONTEXT_FEATURE, {
      value: {
        layerName: name,
        source,
        properties,
        geometryType: feature.geometry?.type,
      },
    });
    recordFeature.set(record, feature);
    return record;
  };

  const layer = {
    id,
    name,
    icon,
    source,
    updateInterval: 0,

    init: async (viewer) => {
      // DataLayerManager calls this once
    },

    update: async (viewer) => {
      // DataLayerManager calls this when enabled
    },

    /**
     * @returns {{count:number, lastUpdate:number|null, error:string|null}}
     *   A dead layer must be distinguishable from an empty one: a failed load
     *   surfaces `error` (manager chip → UNAVAILABLE) instead of reporting a
     *   silent zero count as nominal.
     */
    getStats: () => {
      return { count: _count, lastUpdate: _lastUpdate, error: _error };
    },

    /**
     * Globe-LOD state for QA harnesses (scripts/qa-infra-lod.mjs) and tests.
     * `active` is how many records currently carry a live stem; `total` is the
     * full materialized set. `active < total` means the declutter is engaged.
     * `budgetLimit` is the cap the last camera-height band produced; `computed`
     * is false until the first post-enable walk has run the selection.
     * `footprints` is how many polygon fills are built, and
     * `footprintsMeasured` how many footprints the last plan measured on
     * screen (none from where even the largest is too small to build).
     * @returns {{total:number, active:number, budgetLimit:number, computed:boolean, footprints:number, footprintsMeasured:number}}
     */
    getLodDiagnostics: () => ({
      total: _stemRecords.length,
      active: _activeLodIds.size,
      budgetLimit: _lastLodBudgetLimit,
      computed: _lodComputed,
      footprints: _drawn?.footprints.size ?? 0,
      footprintsMeasured: _drawn?.footprintsMeasured ?? 0,
    }),

    /** Its analyst records are every item it holds, for the nearest beyond the view. */
    listsSeen: true,

    /**
     * Snapshot in-memory infrastructure features as plain JSON-safe objects
     * for the analyst query engine. On-demand only (called at most once per
     * spoken query) — zero per-frame cost, no listeners, no caching. Returns
     * [] while the layer is disabled or empty. Disable keeps the loaded
     * stems for reuse; this method still returns [] until the next enable.
     * @param {number} [maxCount=2000] Maximum records to return (truncation).
     * @returns {Array<Object>} See mapAnalystRecord for the record shape.
     */
    getAnalystRecords(maxCount = 2000, onlyFeature = null) {
      if (!_enabled || (!_stemRecords.length && !_drawn)) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      // One record per feature (localFeatureKey), as the layer counts them.
      // A multi-part polygon or point feature is listed at its first part,
      // with every part's point in `parts`, so Nearby measures it to the
      // nearest part. Line features below give one record per feature too.
      const listed = new Map();
      for (let i = 0; i < _stemRecords.length; i++) {
        const record = _stemRecords[i];
        const key = record.part?.feature
          ? localFeatureKey(record.part.feature)
          : null;
        if (onlyFeature !== null && key !== onlyFeature) continue;
        const first = key === null ? null : listed.get(key);
        if (first) {
          first.parts.push({ lat: record.lat, lon: record.lon });
          continue;
        }
        // The cap stops new rows, but a retained feature can have later parts.
        if (result.length >= limit) continue;
        const mapped = siteRecord(
          record.part.feature,
          record.id,
          record.lat,
          record.lon,
          record.properties,
        );
        if (key !== null) {
          mapped.parts = [{ lat: record.lat, lon: record.lon }];
          listed.set(key, mapped);
        }
        result.push(mapped);
      }
      // A one-part feature needs no list of parts.
      for (const mapped of listed.values())
        if (mapped.parts.length < 2) delete mapped.parts;
      // Line features (a dam drawn as its crest line) carry no stem, so they
      // are not stem records; list each once, at the middle vertex of its
      // part with the most vertices. Keep each line for rectangle queries,
      // including the lines of a feature already represented by a stem.
      const lines = new Map();
      for (const part of _drawn?.parts?.values() || []) {
        if (part.kind !== 'line') continue;
        const key = localFeatureKey(part.feature);
        if (onlyFeature !== null && key !== onlyFeature) continue;
        const middle =
          part.coordinates[Math.floor(part.coordinates.length / 2)];
        if (!Number.isFinite(middle?.[0]) || !Number.isFinite(middle?.[1]))
          continue;
        // The feature keeps its first part's id.
        const longest = lines.get(key);
        if (longest) {
          longest.paths.push(part.contextLine);
          if (longest.size < part.coordinates.length) {
            longest.size = part.coordinates.length;
            longest.middle = middle;
          }
        } else {
          lines.set(key, {
            id: part.id,
            size: part.coordinates.length,
            feature: part.feature,
            middle,
            paths: [part.contextLine],
          });
        }
      }
      for (const [key, { id: recordId, feature, middle, paths }] of lines) {
        let record = listed.get(key);
        if (!record) {
          if (result.length >= limit) continue;
          record = siteRecord(
            feature,
            recordId,
            middle[1],
            middle[0],
            feature.properties ?? {},
          );
          result.push(record);
        }
        Object.defineProperty(record, CONTEXT_LINES, {
          value: Object.freeze(paths),
        });
      }
      return result;
    },

    getContextRecord(key, { fromDrawnPart = false, drawnPartId = key } = {}) {
      if (!fromDrawnPart) return undefined;
      const part = _drawn?.parts.get(drawnPartId);
      // A missing raw draw ID with significant whitespace must not resolve
      // through its trimmed sibling. Canonical keys still use record lookup.
      if (!part)
        return drawnPartId !== key && !drawnPartId.startsWith('geojson:')
          ? null
          : undefined;
      const record =
        layer.getAnalystRecords(1, localFeatureKey(part.feature))[0] ?? null;
      if (
        record &&
        part.kind === 'line' &&
        recordFeature.get(record) !== part.feature
      ) {
        const selected = siteRecord(
          part.feature,
          record.id,
          record.lat,
          record.lon,
          part.feature.properties ?? {},
        );
        if (record.parts) selected.parts = record.parts;
        Object.defineProperty(selected, CONTEXT_LINES, {
          value: record[CONTEXT_LINES],
        });
        return selected;
      }
      return record;
    },

    enable: async (viewer) => {
      if (_destroyed) return;
      _activeViewer = viewer;
      _enabled = true;
      _stemGeometryDirty = true;
      _lastVisibilityUpdate = Number.NEGATIVE_INFINITY;
      _groundRetryArms = 0; // fresh give-up budget per enable-cycle
      _groundRetryExhausted = false;
      _lastGroundSampleCapability = null;
      _groundBudgetContinuation = false;
      _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
      _activeLodIds = new Set(); // fresh globe-LOD selection per enable-cycle
      _lodGraceState = new Map();
      _lastLodBudgetLimit = 0;
      _lodComputed = false;
      _lastLodProbeMs = Number.NEGATIVE_INFINITY;
      _overlayPublisher.show();

      // 1. Build the sets
      while (_enabled && !_destroyed && !_drawn && _activeViewer === viewer) {
        if (!_loadPromise) {
          const loadSeq = ++_loadSeq;
          const loadPromise = (async () => {
            const loadController = new AbortController();
            _loadController = loadController;
            let parseController = null;

            // Fetch and parse JSON Lines (.geojsonl) into features. The sets
            // are committed to `_drawn` only once setup finishes: a half-built
            // one published early would make every later enable() skip this
            // block, so the layer could never clear its error or retry.
            _error = null;
            try {
              let features = _cachedFeatures;
              if (!features && loadFeatures) {
                // A caller-owned loader (the Data Library) fetches and bounds
                // its own live dataset; this layer only draws it.
                features = await loadFeatures({
                  signal: loadController.signal,
                });
                if (_destroyed) return;
                if (!Array.isArray(features))
                  throw new Error('dataset unavailable');
                _cachedFeatures = features;
              } else if (!features) {
                let text = _cachedText;
                if (text === null) {
                  const response = await fetch(url, {
                    signal: loadController.signal,
                  });
                  if (_destroyed) return;
                  // A 404 returns an HTML body that would otherwise die in JSON.parse
                  // one line later, reported as a parse error for a missing file.
                  if (!response.ok) {
                    throw new Error(`HTTP ${response.status ?? '?'}`);
                  }
                  text = await response.text();
                  if (_destroyed) return;
                  _cachedText = text;
                }
                if (!_enabled || loadSeq !== _loadSeq) return;
                parseController = new AbortController();
                _parseController = parseController;
                try {
                  features = await parseGeojsonLinesAsync(text, {
                    signal: parseController.signal,
                  });
                } finally {
                  if (_parseController === parseController)
                    _parseController = null;
                }
                if (_destroyed || !_enabled || loadSeq !== _loadSeq) return;
                _cachedFeatures = features;
                _cachedText = null;
              }

              if (!_enabled || loadSeq !== _loadSeq || _activeViewer !== viewer)
                return;
              // The loader drew its pins' symbols before it finished loading.
              await pinMaker.load(markerSymbols(features), {
                signal: loadController.signal,
              });
              if (
                _destroyed ||
                !_enabled ||
                loadSeq !== _loadSeq ||
                _activeViewer !== viewer
              )
                return;
              const built = buildDrawn(viewer, features);
              try {
                registerContexts(built.records);
              } catch (error) {
                disposeSets(built.sets);
                throw error;
              }
              _count = built.count;
              _stemRecords = built.records;
              // New records take the current Atlas tier at the next walk, and
              // their stems grow out of the ground from nothing.
              atlasTier.fresh = true;
              atlasStems?.reset();
              _stemGeometryDirty = true;
              // Setup finished — publish it.
              _drawn = built;
              anonymousGroups = built.anonymous.groups;
              _lastUpdate = Date.now();
            } catch (e) {
              // Cancellation via disable()/destroy() is not a broken dataset.
              if (
                _destroyed ||
                parseController?.signal.aborted ||
                (!_enabled && loadSeq !== _loadSeq)
              )
                return;
              // A parse/load failure must drop any cached raw response text so
              // a subsequent enable() fetches fresh data instead of replaying
              // a malformed body forever.
              _cachedText = null;
              // The dataset ships with the build, so this is a broken install,
              // not a blip — it has to reach the chip, not just the console.
              // `buildDrawn` let go of its own sets.
              _error = localDatasetError(e);
              removeEntityContextsForLayer(id);
              _count = 0;
              _stemRecords = [];
              console.error(`Failed to load ${id}:`, e);
            }

            if (_destroyed || !_enabled || !_drawn || _activeViewer !== viewer)
              return;
            // 2. Install the click handler
            if (!_clickSubscription) {
              const input = inputFor(viewer);
              _clickSubscription = input.onClick((event) => {
                if (!_enabled || !_drawn) return;
                // Another layer's card or label on top takes the click: the
                // item under it neither acts nor reads as empty space.
                if (isUnderOtherCard(event)) return;
                const hit = event.drawHit;
                const part =
                  hit && hit.set.startsWith(`${setPrefix}:`)
                    ? _drawn.parts.get(hit.id)
                    : null;
                if (!part) {
                  // Empty map, or another layer's item: this layer's
                  // selection lets go (a sibling's new selection stays).
                  releaseSelection();
                  return;
                }
                const clickedRecord = part.carrier.record;
                if (clickedRecord && useBadgeMarkers) {
                  const phase = selectionCollapse.stateFor(
                    clickedRecord.id,
                  ).phase;
                  if (
                    clickedRecord.id === _selectedFeatureId &&
                    (phase === 'collapsing' || phase === 'blooming')
                  ) {
                    return;
                  }
                  if (
                    clickedRecord.id === _selectedFeatureId &&
                    phase === 'held'
                  ) {
                    flyToPart(viewer, input, part);
                    return;
                  }
                }
                if (clickedRecord) {
                  clickedRecord.visible = true;
                  _activeLodIds.add(clickedRecord.id);
                }
                const fly = () => {
                  if (_enabled) flyToPart(viewer, input, part);
                };
                selectEntityContext(part.carrier);
                const selectionChanged = syncSelection(_drawn, undefined, {
                  onHandoff: fly,
                });
                if (selectionChanged) {
                  governorRequestRender(
                    selectionCollapse.animating
                      ? 'atlas-select'
                      : `local-selection:${id}`,
                  );
                } else if (clickedRecord && useBadgeMarkers) {
                  // selectEntityContext() synchronously dispatched gev:entity-selected
                  // and started collapse with no callback; attach `fly` to the active
                  // collapse controller so the 160 ms handoff stays cancellable.
                  selectionCollapse.attachHandoff(clickedRecord.id, fly);
                  governorRequestRender(
                    selectionCollapse.animating
                      ? 'atlas-select'
                      : `local-selection:${id}`,
                  );
                } else {
                  // Line or non-badge part with no record selection change: fly immediately.
                  fly();
                }
              });
            }
          })();
          _loadPromise = loadPromise;
        }
        const pending = _loadPromise;
        try {
          await pending;
        } finally {
          if (_loadPromise === pending) {
            _loadPromise = null;
            _loadController = null;
          }
        }
        if (_error) break;
      }

      if (_destroyed || _activeViewer !== viewer) return;
      // 3. Add an incredibly fast pre-render occluder to hide points behind the globe
      if (_enabled && !_preRenderRemover) {
        // With no renderer to run frames (a viewer with no renderer, before it has
        // loaded the adapter's factories) there is nothing to walk: the
        // build has already reported why.
        _preRenderRemover =
          findFrame(viewer)?.on('preRender', (frameTime) => {
            const drawn = _drawn;
            if (!_enabled || !drawn) return;
            const now = performance.now();
            // The selection follows the shared store, whoever changed it.
            syncSelection(drawn);
            // A ground-sample walk moves the visibility deadline without
            // planning fills, so the fill deadline makes a walk due too.
            const due =
              now - _lastVisibilityUpdate >= VISIBILITY_UPDATE_MS ||
              (footprintsGated &&
                now - _lastFootprintPlanMs >= VISIBILITY_UPDATE_MS);
            const groundContinuation = _groundBudgetContinuation;
            const collapseActive =
              useBadgeMarkers && selectionCollapse.animating;
            if (!due && !groundContinuation && !atlasTiered && !collapseActive)
              return;
            const pose = cameraOf(viewer).pose();
            const cameraPos = pose?.position;
            if (!cameraPos) return;
            // Ease the Atlas stem one step toward the view's. Between walks,
            // a frame whose stem moved re-sizes the drawn stems and no more;
            // one whose street tier changed walks now; any other returns.
            let stemMoved = false;
            let tierChanged = false;
            let badgeMoved = false;
            let collapseMoved = false;
            const collapseAffected = new Set();
            if (useBadgeMarkers && collapseActive) {
              for (const trackedId of selectionCollapse.trackedIds())
                collapseAffected.add(trackedId);
              collapseMoved = selectionCollapse.step(now, 1);
              for (const trackedId of selectionCollapse.trackedIds())
                collapseAffected.add(trackedId);
              if (selectionCollapse.animating)
                governorRequestRender('atlas-select');
            }
            if (atlasTiered) {
              atlasStems.step(pose.height, atlasPosePitch(pose), now);
              // The eased stem moved, or stems stand and the eye moved more
              // than a small fraction of its height since they were sized.
              stemMoved =
                atlasStems.factor !== atlasTier.factor ||
                (atlasStems.factor > 0 &&
                  !(
                    distanceSquared(cameraPos, _atlasStemEye) <=
                    (pose.height * ATLAS_STEM_RESIZE_FRACTION) ** 2
                  ));
              // New records up among the globe dots wait for the walk.
              tierChanged =
                (atlasTier.fresh && !(_globeDotBandInit && _inGlobeDotBand)) ||
                atlasStems.street !== atlasTier.street;
              badgeMoved =
                atlasStems.badgeScale !== atlasTier.badgeScale ||
                atlasStems.badgeAlpha !== atlasTier.badgeAlpha;
              // Only while the stem or badge is still on its way: a settled
              // view asks for nothing.
              if (atlasStems.animating && !selectionCollapse.animating)
                governorRequestRender(`local-stems:${id}`);
              if (
                !due &&
                !groundContinuation &&
                !stemMoved &&
                !tierChanged &&
                !badgeMoved &&
                !collapseMoved
              )
                return;
            } else if (!due && !groundContinuation && !collapseMoved) {
              return;
            }
            const stemsOnly = !due && !tierChanged && !groundContinuation;
            if (!stemsOnly) _lastVisibilityUpdate = now;
            // Ground sampling may continue every frame. Pace fill planning
            // separately so forced walks still update the set immediately.
            const footprintsDue =
              !stemsOnly &&
              (due || now - _lastFootprintPlanMs >= VISIBILITY_UPDATE_MS);
            if (footprintsDue) _lastFootprintPlanMs = now;

            if (hasGlobeDots && syncGlobeDotBand(drawn, pose.height)) {
              // Up among the globe dots nothing below is drawn; the walk
              // that follows the descent redraws the tier as it finds it.
              if (footprintsDue)
                planFootprints(
                  drawn,
                  pose,
                  groundOf(viewer),
                  canvasOf(viewer)?.clientHeight || 1080,
                  true,
                );
              _groundBudgetContinuation = false;
              _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
              if (atlasTiered) atlasTier.factor = atlasStems.factor;
              if (!stemsOnly) _overlayPublisher.publish([]);
              return;
            }
            const query = findQuery(viewer);
            const inView = (position) => !query?.isOccluded(position);

            // --- Globe-LOD motion fallback. ---
            // `_stemGeometryDirty` is otherwise raised only by moveEnd, which a
            // tracked-entity follow, Cockpit, route flight, or continuous orbit
            // never emits. Left alone the selection stays pinned to the region
            // the camera left: the walk below hides those records one by one as
            // they pass behind the globe and admits nothing newly visible, so
            // the layer bleeds down to sparse-or-empty until motion stops.
            // Bounded: rate-limited to a probe window, and only when the camera
            // has actually travelled since the last selection.
            if (
              !stemsOnly &&
              !_stemGeometryDirty &&
              _lodComputed &&
              _stemRecords.length > 0
            ) {
              const probe = shouldRecomputeInfraLod({
                nowMs: now,
                lastProbeMs: _lastLodProbeMs,
                movedSqM: distanceSquared(cameraPos, _lastLodCameraPos),
                cameraHeightM: pose.height,
              });
              _lastLodProbeMs = probe.lastProbeMs;
              // Re-selecting demands fresh stem geometry: a record admitted
              // mid-motion has never had its tip sized for this camera.
              if (probe.recompute) _stemGeometryDirty = true;
            }

            // A changed street tier redraws every stem and marker once.
            if (tierChanged) {
              atlasTier.street = atlasStems.street;
              atlasTier.badgeScale = atlasStems.badgeScale;
              atlasTier.badgeAlpha = atlasStems.badgeAlpha;
              atlasTier.fresh = false;
              _stemGeometryDirty = true;
              for (const record of _stemRecords) {
                record.atlasStreet = atlasTier.street;
                record.atlasBadgeScale = atlasTier.badgeScale;
                record.atlasBadgeAlpha = atlasTier.badgeAlpha;
              }
            } else if (atlasTiered && badgeMoved) {
              atlasTier.badgeScale = atlasStems.badgeScale;
              atlasTier.badgeAlpha = atlasStems.badgeAlpha;
              for (const record of _stemRecords) {
                record.atlasBadgeScale = atlasTier.badgeScale;
                record.atlasBadgeAlpha = atlasTier.badgeAlpha;
              }
            }
            let effectiveStemConfig = stemConfig;
            if (atlasTiered) {
              atlasTier.factor = atlasStems.factor;
              if (stemMoved || _stemGeometryDirty)
                Object.assign(_atlasStemEye, copy(cameraPos));
              atlasStemConfig.cityPeakPx = atlasMetroStemPx * atlasTier.factor;
              // Flush on the ground in the street tier and with no stem left.
              effectiveStemConfig =
                atlasTier.street || !(atlasTier.factor > 0)
                  ? ATLAS_FLUSH_STEM
                  : atlasStemConfig;
            }
            // Capability can arrive late (a renderer bound after this layer
            // started). A parked camera has no moveEnd to re-open a spent
            // budget, so the false→true edge does it.
            const canSampleGround = heightsOf(viewer).supported().surface;
            if (canSampleGround && _lastGroundSampleCapability === false) {
              _groundRetryArms = 0;
              _groundRetryExhausted = false;
            }
            _lastGroundSampleCapability = canSampleGround;
            const groundSamplePaused =
              _groundRetryExhausted &&
              !_groundBudgetContinuation &&
              !_stemGeometryDirty &&
              !stemMoved;
            // What this walk changes, written once at its end.
            const moved = new Set();
            const shown = new Set();
            const sizing = {
              pose,
              canvasHeight: canvasOf(viewer)?.clientHeight || 1080,
              ground: groundOf(viewer),
              groundSampleBudget: groundSampleBudgetFor(viewer, frameTime),
              groundSamplePaused,
              groundSampleDeferred: false,
              groundSampleProgress: false,
              groundSampleRoundStartMs: _groundRetryRoundStartMs,
            };
            if (collapseMoved && collapseAffected.size > 0) {
              for (const trackedId of collapseAffected) {
                const record = drawn.parts.get(trackedId)?.carrier.record;
                if (!record) continue;
                applyRecordCollapse(record);
                if (record.visible && !record.staggerHidden) {
                  updateLocalStemGeometry(
                    sizing,
                    record,
                    now,
                    null,
                    effectiveStemConfig,
                  );
                  moved.add(record);
                }
              }
            }
            if (stemsOnly) {
              // The eased stem, selection collapse, or street badge moved
              // between walks: re-size drawn stems or ease visible badges in place.
              if (stemMoved) {
                if (sizing.ground.canSample) {
                  const stemCandidates = [];
                  for (let i = 0; i < _stemRecords.length; i++) {
                    const record = _stemRecords[i];
                    if (
                      !record.visible ||
                      record.staggerHidden ||
                      record.groundSampled
                    )
                      continue;
                    const distSq = distanceSquared(cameraPos, record.base);
                    if (distSq < GROUND_SAMPLE_MAX_DISTANCE_SQ)
                      stemCandidates.push({ record, visible: true, distSq });
                  }
                  if (stemCandidates.length > 1)
                    stemCandidates.sort(compareGroundSampleCandidates);
                  for (let i = 0; i < stemCandidates.length; i++) {
                    sampleLocalGroundHeight(
                      sizing,
                      stemCandidates[i].record,
                      now,
                    );
                    if (sizing.groundSampleDeferred) break;
                  }
                }
                for (let i = 0; i < _stemRecords.length; i++) {
                  const record = _stemRecords[i];
                  if (
                    record.visible &&
                    !record.staggerHidden &&
                    updateLocalStemGeometry(
                      sizing,
                      record,
                      now,
                      null,
                      effectiveStemConfig,
                    )
                  )
                    moved.add(record);
                }
              }
              if (moved.size) writeChanges(drawn, moved, shown);
              if (sizing.groundSampleProgress) {
                _groundRetryArms = 0;
                _groundRetryExhausted = false;
              }
              if (sizing.groundSampleDeferred) {
                if (!_groundBudgetContinuation) _groundRetryRoundStartMs = now;
                _groundBudgetContinuation = true;
                scheduleGroundRetryRender(viewer, { deferred: true });
              }
              if (badgeMoved && useBadgeMarkers) {
                const easedPins = [];
                for (let i = 0; i < _stemRecords.length; i++) {
                  const record = _stemRecords[i];
                  if (
                    record.visible &&
                    !record.staggerHidden &&
                    !record.selected &&
                    !moved.has(record)
                  )
                    easedPins.push(badgeMarkerItem(record));
                }
                if (easedPins.length) drawn.sets.pins.upsert(easedPins);
              }
              return;
            }
            const visibleOverlayRecords = [];
            _badgeRecords.length = 0;
            const refreshStemGeometry = _stemGeometryDirty || stemMoved;
            const reselectLod = _stemGeometryDirty;
            if (tierChanged || badgeMoved)
              for (const record of _stemRecords) moved.add(record);

            let groundRetryPending = false;

            // --- Globe-LOD: recompute the active-stem set on camera moves. ---
            // `_stemGeometryDirty` is set by moveEnd, the first enable, and the
            // motion fallback above — exactly when the camera-height budget and
            // per-record distances can have changed. Without this, all local
            // infrastructure features run stem trig + set writes on every
            // move; with it, only the ~80 (global) to ~420 (regional)
            // budgeted records do.
            // The horizon test is the same cheap one used below.
            if (reselectLod && _stemRecords.length > 0) {
              const candidates = new Array(_stemRecords.length);
              for (let i = 0; i < _stemRecords.length; i++) {
                const record = _stemRecords[i];
                candidates[i] = {
                  id: record.id,
                  priority: record.priority,
                  distanceM: distance(cameraPos, record.base),
                  inView: inView(record.base),
                };
              }
              const selection = selectInfraLod(candidates, {
                cameraHeightM: pose.height,
                incumbentIds: _activeLodIds,
              });
              const grace = applyInfraEvictionGrace({
                selectedIds: selection.activeIds,
                builtIds: [..._activeLodIds],
                graceState: _lodGraceState,
                nowMs: now,
                activeLimit: selection.budget.activeLimit,
              });
              _activeLodIds = new Set(grace.keepIds);
              // The selected feature keeps its place whatever the budget.
              if (_selectedFeatureId !== null)
                _activeLodIds.add(_selectedFeatureId);
              _lodGraceState = grace.graceState;
              _lastLodBudgetLimit = selection.budget.activeLimit;
              _lodComputed = true;
              // Adopt this pass as the motion-fallback reference. Travel is
              // measured from the last SELECTION, never the previous walk, so
              // jitter around a parked camera never accumulates into a
              // recompute while genuine slow travel eventually does.
              Object.assign(_lastLodCameraPos, copy(cameraPos));
              _lastLodProbeMs = now;
            }

            const activeRecords = [];
            const groundCandidates = [];
            for (let i = 0; i < _stemRecords.length; i++) {
              const record = _stemRecords[i];
              const isActive = !_lodComputed || _activeLodIds.has(record.id);
              const isVisible = isActive && inView(record.base);
              if (record.visible !== isVisible) {
                record.visible = isVisible;
                shown.add(record);
              }

              // Records outside the globe-LOD active set carry no visible stem,
              // so skip every per-frame cost for them — geometry trig, the
              // ground-sample GPU readback, overlay-label candidacy. They rejoin
              // on the next camera move if the budget has room.
              if (!isActive) continue;
              activeRecords.push(record);
              if (canSampleGround && !record.groundSampled) {
                const distSq = distanceSquared(cameraPos, record.base);
                if (distSq < GROUND_SAMPLE_MAX_DISTANCE_SQ)
                  groundCandidates.push({ record, visible: isVisible, distSq });
              }
            }

            // Prioritize selected and visible nearby pins first under the
            // shared per-frame budget before refreshing stem geometry.
            const newlyGrounded = new Set();
            if (groundCandidates.length > 0) {
              if (groundCandidates.length > 1)
                groundCandidates.sort(compareGroundSampleCandidates);
              for (let i = 0; i < groundCandidates.length; i++) {
                const { record } = groundCandidates[i];
                if (sampleLocalGroundHeight(sizing, record, now)) {
                  newlyGrounded.add(record);
                }
                if (
                  !record.groundSampled &&
                  !groundRetryPending &&
                  (sizing.groundSampleDeferred ||
                    groundSampleInView(sizing, record))
                ) {
                  groundRetryPending = true;
                }
                if (sizing.groundSampleDeferred) break;
              }
            }

            for (let i = 0; i < activeRecords.length; i++) {
              const record = activeRecords[i];
              const terrainFloorChanged = refreshLocalTerrainFloor(
                sizing,
                record,
              );
              if (refreshStemGeometry || terrainFloorChanged) {
                if (
                  updateLocalStemGeometry(
                    sizing,
                    record,
                    now,
                    null,
                    effectiveStemConfig,
                  )
                )
                  moved.add(record);
              } else if (newlyGrounded.has(record)) {
                if (
                  updateLocalStemGeometry(
                    sizing,
                    record,
                    now,
                    null,
                    effectiveStemConfig,
                  )
                )
                  moved.add(record);
              }
              if (record.visible && record.entry)
                visibleOverlayRecords.push(record);
              if (record.visible && useBadgeMarkers) _badgeRecords.push(record);
            }
            _stemGeometryDirty = false;
            const canvas = canvasOf(viewer);
            const canvasWidth = canvas?.clientWidth || canvas?.width || 0;
            const canvasHeight = canvas?.clientHeight || canvas?.height || 0;
            // Strictly world-vertical Y-only stagger for colliding adjacent
            // facility badges (up to 3 tiers on the exact same (lon, lat), or
            // lower-priority suppression) — stems NEVER tilt laterally.
            if (useBadgeMarkers && visibleOverlayRecords.length > 0) {
              staggerBadgeRecordsVertically(
                visibleOverlayRecords,
                viewer,
                projectToWindow,
                sizing,
                moved,
                shown,
                // On the Atlas tiers only street-tier badges stagger: above
                // 25 km a lift would reveal a flushed stem, and in the metro
                // tier markers are dots on uniform stems, not 24 px badges.
                !atlasTiered || atlasTier.street,
              );
            }
            writeChanges(drawn, moved, shown);
            if (footprintsDue)
              planFootprints(drawn, pose, sizing.ground, sizing.canvasHeight);
            // Tiles ARE streaming in: real progress re-opens the give-up budget
            // so the records still waiting get their own bounded run of retries.
            if (sizing.groundSampleProgress) {
              _groundRetryArms = 0;
              _groundRetryExhausted = false;
            }
            if (sizing.groundSampleDeferred) {
              groundRetryPending = true;
              if (!_groundBudgetContinuation) _groundRetryRoundStartMs = now;
              _groundBudgetContinuation = true;
              scheduleGroundRetryRender(viewer, { deferred: true });
            } else {
              _groundBudgetContinuation = false;
              _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
              if (groundRetryPending) scheduleGroundRetryRender(viewer);
            }

            const overlayAltitudeCutoff = Number.isFinite(
              overlayOptions?.altitudeFadeEnd,
            )
              ? overlayOptions.altitudeFadeEnd * 1.15
              : Number.POSITIVE_INFINITY;
            if (
              Number.isFinite(pose.height) &&
              pose.height > overlayAltitudeCutoff
            ) {
              _overlayPublisher.publish([]);
            } else {
              const labelCandidates = useBadgeMarkers
                ? visibleOverlayRecords.filter((r) => !r.staggerHidden)
                : visibleOverlayRecords;
              const cohort = selectLocalInfrastructureOverlayCohort(
                labelCandidates,
                {
                  maxEntries: labelMax,
                  gridPx: labelGridPx,
                  width: canvasWidth,
                  height: canvasHeight,
                  cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
                  project: (record) => projectToWindow(viewer, record.tip),
                },
              );
              _overlayPublisher.publish(cohort);
            }
          }) ?? null;
      }
      if (_enabled) listenForSelection();
      // After the walk above in the same frame, so it reads what the walk
      // left drawn.
      if (_enabled && useBadgeMarkers && !_badgeFrameRemover) {
        _badgeFrameRemover =
          findFrame(viewer)?.on('preRender', () =>
            publishBadgeObstacles(viewer),
          ) ?? null;
      }
      if (_enabled && !_cameraMoveEndRemover) {
        _cameraMoveEndRemover =
          findCamera(viewer)?.on('moveEnd', () => {
            if (!_enabled) return;
            _stemGeometryDirty = true;
            _lastVisibilityUpdate = Number.NEGATIVE_INFINITY;
            // Real camera motion is a fresh situation (new tiles, new distances)
            // and its frames are free, so it re-opens the retry budget that a
            // parked camera may have spent.
            _groundRetryArms = 0;
            _groundRetryExhausted = false;
            _groundBudgetContinuation = false;
            _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
            findFrame(viewer)?.requestRender('local-geojson');
          }) ?? null;
      }

      // Honor a disable() or newer enable() that landed while we were awaiting
      // the fetch/parse: a superseded enable() must never touch the newer
      // enable's drawn sets or attach listeners to an old viewer.
      if (_activeViewer !== viewer) return;
      if (!_enabled) {
        releaseDrawn();
        return;
      }
      if (_drawn) {
        if (hasGlobeDots) {
          _globeDotBandInit = false;
          syncGlobeDotBand(_drawn, findCamera(viewer)?.pose()?.height);
        } else {
          for (const set of Object.values(_drawn.sets)) set.show = true;
        }
      }
      findFrame(viewer)?.requestRender('local-geojson');
    },

    disable: disableLayer,

    /**
     * Forget the parsed features so the next enable() loads them again: a
     * caller-owned live loader (the Data Library) uses it once its data is
     * older than the source allows.
     */
    dropCachedFeatures: () => {
      _cachedFeatures = null;
      _cachedText = null;
    },

    /**
     * Draw a new feature set in place of the current one while the layer is
     * on (a live loader's refresh). The current features stay drawn until
     * the new ones are built; a selected feature stays selected when its
     * source ID or anonymous key survives. A failed rebuild keeps the
     * current features and rejects. Off, the set is only kept for
     * the next enable().
     * @param {object} viewer
     * @param {object[]} features GeoJSON features.
     */
    replaceFeatures: async (viewer, features) => {
      if (_destroyed) return;
      const previousFeatures = _cachedFeatures;
      _cachedFeatures = features;
      _cachedText = null;
      if (!_enabled || !_drawn || _loadPromise) return;
      const token = ++replacements;
      const outgoing = _drawn;
      // Still the replacement to make: on, not rebuilt or replaced meanwhile.
      const current = () =>
        !_destroyed &&
        _enabled &&
        _drawn === outgoing &&
        token === replacements;
      let selectedHere;
      let built;
      try {
        // The loader drew its pins' symbols before it finished loading.
        await pinMaker.load(markerSymbols(features));
        if (!current()) return;
        built = buildDrawn(viewer, features);
        // Read the active selection before the new carriers take its old ID.
        const selected = getSelectedEntityContext?.();
        selectedHere = selected?.layerId === id ? selected : null;
        registerContexts(built.records);
      } catch (error) {
        // `buildDrawn` let go of its own sets on a throw; a build whose
        // contexts failed goes here, and the current records keep theirs.
        if (built) {
          disposeSets(built.sets);
          try {
            registerContexts(outgoing.records);
          } catch {
            /* the store is gone with them */
          }
        }
        if (!current()) return;
        if (_cachedFeatures === features) _cachedFeatures = previousFeatures;
        throw new Error(localDatasetError(error));
      }

      // A record the new set still has keeps the height sampled under it.
      const previous = new Map(
        outgoing.records.map((record) => [record.id, record]),
      );
      for (const record of built.records) {
        const old = previous.get(record.id);
        if (
          !old?.groundSampled ||
          old.lon !== record.lon ||
          old.lat !== record.lat
        )
          continue;
        record.groundSampled = true;
        setLocalGroundHeight(record, old.groundHeight);
      }
      let match = null;
      const feature =
        selectedHere &&
        outgoing.parts.get(selectedHere.id?.slice(id.length + 1))?.feature;
      if (feature) {
        // Renderer IDs can be reassigned. Match the feature first, then
        // prefer to keep its previously selected part.
        const anonymous = feature.id == null;
        const key = anonymous
          ? outgoing.anonymous.keys.get(feature)
          : localFeatureKey(feature);
        const candidates =
          key == null
            ? []
            : built.records.filter(({ part }) =>
                anonymous
                  ? built.anonymous.keys.get(part.feature) === key
                  : localFeatureKey(part.feature) === key,
              );
        match =
          candidates.find(
            (record) =>
              Math.abs(record.lon - selectedHere.longitude) < 1e-6 &&
              Math.abs(record.lat - selectedHere.latitude) < 1e-6,
          ) ??
          candidates.find((record) => record.context.id === selectedHere.id) ??
          candidates[0];
      }
      _drawn = built;
      anonymousGroups = built.anonymous.groups;
      _stemRecords = built.records;
      // New records take the current Atlas tier, and the selection, at the
      // next walk.
      atlasTier.fresh = true;
      _selectedFeatureId = null;
      _count = built.count;
      _lastUpdate = Date.now();
      _error = null;
      // A fresh walk for the new records: LOD, stems and labels.
      _stemGeometryDirty = true;
      _lastVisibilityUpdate = Number.NEGATIVE_INFINITY;
      _activeLodIds = new Set();
      _lodGraceState = new Map();
      _lastLodBudgetLimit = 0;
      _lodComputed = false;
      _lastLodProbeMs = Number.NEGATIVE_INFINITY;
      _groundRetryArms = 0;
      _groundRetryExhausted = false;
      _groundBudgetContinuation = false;
      _groundRetryRoundStartMs = Number.NEGATIVE_INFINITY;
      // The new set's contexts took the old ids: a selection it does not
      // have must not land on whatever now holds its id.
      if (match) selectEntityContext(match.carrier);
      else if (selectedHere)
        clearSelectedEntityContextForLayer(id, { evicted: true });
      // Records the new set no longer has go with the old sets.
      removeEntityContextsForLayer(id, {
        retainIds: new Set(built.records.map((record) => record.context.id)),
      });
      if (hasGlobeDots) {
        syncGlobeDotBand(built, findCamera(viewer)?.pose()?.height, {
          force: true,
        });
      } else {
        for (const set of Object.values(built.sets)) set.show = true;
      }
      disposeSets(outgoing.sets);
      findFrame(viewer)?.requestRender('local-geojson');
    },

    /**
     * Whether a feature is the one drawn selected: what the selected-thing
     * card asks before it lets go of its marker. The feature is named by its
     * context id (`<layer id>:<feature id>`) or by its Context record's key,
     * which is how the card knows it.
     * @param {string} featureId The feature's context id or record key.
     * @returns {boolean}
     */
    isSelected: (featureId) => {
      // In step with the store first: it may already hold another feature
      // (the card asks as it changes hands, before this layer's own click
      // handler has drawn the new one).
      if (_enabled && _drawn && syncSelection(_drawn))
        governorRequestRender(`local-selection:${id}`);
      if (_selectedFeatureId === null || !_drawn) return false;
      if (featureId === `${id}:${_selectedFeatureId}`) return true;
      const feature = _drawn.parts.get(_selectedFeatureId)?.feature;
      return Boolean(feature) && featureId === featureCardKey(feature);
    },

    /**
     * Let the selected feature go, on the map and in the shared context
     * store: the card's close. Given a feature (as `isSelected` names one),
     * only if it is that one.
     * @param {string} [contextId] The feature's context id or record key.
     */
    clearSelection: (contextId) => {
      if (contextId !== undefined && !layer.isSelected(contextId)) return;
      releaseSelection();
    },

    destroy: (viewer) => {
      if (_destroyed) return;
      _destroyed = true;
      _loadSeq += 1;
      _loadController?.abort();
      _parseController?.abort();
      _parseController = null;
      // Defensively disable first so listeners and selection state are
      // torn down even if destroy is called while the layer is enabled.
      disableLayer(viewer);
      removeEntityContextsForLayer(id);
      _clickSubscription?.();
      _clickSubscription = null;
      _overlayPublisher.destroy();
      _cachedFeatures = null;
      _cachedText = null;
      anonymousGroups = undefined;
      pinMaker.clear();
      _stemRecords = [];
      _count = 0;
      _lastUpdate = null;
      _error = null;
    },
  };
  return layer;
}

/**
 * A polygon's fill, showing as its record does: on the ground, or with
 * per-position heights and outlined in the feature's colour, as the loader
 * outlined every polygon.
 */
const fillItem = (record) =>
  record.part.raised
    ? {
        id: record.id,
        geometry: {
          kind: 'polygon',
          rings: record.part.rings,
          perPositionHeight: true,
        },
        fill: fillColorOf(record),
        outline: record.rgba,
        // The loader's outline was an outline geometry, whose width the
        // default renderer clamps to what WebGL draws: 1 px on most
        // browsers, whatever `stroke-width` says.
        outlineWidth: 1,
        height: 'absolute',
        // The loader's entities drew a raised polygon lit by the sun.
        lit: true,
        meta: record.carrier,
        show: record.visible,
      }
    : {
        id: record.id,
        geometry: { kind: 'polygon', rings: record.part.rings },
        fill: fillColorOf(record),
        height: 'clampGround',
        meta: record.carrier,
        show: record.visible,
      };

/** A point's pin, in its own marker colour and size, showing as its record does. */
const pinItem = (record) => ({
  id: record.id,
  // A point with a height stands its pin on the stem's tip, as the loader's
  // billboard rode its entity's position; one without lies on the ground.
  ...(record.part.pinClamped
    ? { pos: record.part.pinPos, height: 'clampGround' }
    : { pos: copy(record.tip) }),
  image: record.part.pin,
  size: [record.part.pinSize, record.part.pinSize],
  scale: record.selected ? SELECTED_MARKER_SCALE : 1,
  anchor: 'bottom',
  meta: record.carrier,
  show: record.visible,
});

/**
 * GPU-instanced facility marker (`IconSetPrimitive` via `imageLod`): draws a
 * shared cached micro-dot at orbit/regional zoom and transitions in the GPU
 * shader to the shared dark circular tactical badge on close approach, with
 * one row and one pick identity per feature (zero per-frame JS swaps). The
 * selected feature draws its focus-bracket badge at every height, a little
 * larger, so it reads as the active one from the metro tier down.
 */
const badgeMarkerItem = (record) => {
  const collapsing = record.selected && record.collapsePhase === 'collapsing';
  const blooming = record.selected && record.collapsePhase === 'blooming';
  const showSelectedBadge = record.selected && !collapsing;
  return {
    id: record.id,
    pos: copy(showSelectedBadge ? record.base : record.tip),
    ...(showSelectedBadge
      ? { image: record.selectedIcon, imageLod: undefined }
      : collapsing
        ? { image: record.badgeDot, imageLod: undefined }
        : // On the Atlas tiers the badge shows in the street tier only, else
          // the dot.
          record.atlasStreet === undefined
          ? {
              image: record.badgeDot,
              imageLod: {
                near: record.badgeIcon,
                switchPx: SPATIAL_FACILITY_LOD_SWITCH_PX,
              },
            }
          : {
              image: record.atlasStreet ? record.badgeIcon : record.badgeDot,
              imageLod: undefined,
            }),
    size: showSelectedBadge ? SELECTED_BADGE_SIZE : FACILITY_BADGE_SIZE,
    scale: showSelectedBadge
      ? blooming
        ? (record.collapseScale ?? SELECTED_MARKER_SCALE)
        : SELECTED_MARKER_SCALE
      : record.atlasStreet && !collapsing
        ? (record.atlasBadgeScale ?? 1)
        : 1,
    alpha: showSelectedBadge
      ? blooming
        ? (record.collapseAlpha ?? 1)
        : 1
      : record.atlasStreet && !collapsing
        ? (record.atlasBadgeAlpha ?? 1)
        : 1,
    scaleByDistance: SPATIAL_FACILITY_SCALE_BY_DISTANCE,
    anchor: 'center',
    disableDepthTest: Number.POSITIVE_INFINITY,
    meta: record.carrier,
    show: record.visible && !record.staggerHidden,
  };
};

/**
 * The stem curve (`attenuatedStemPx` config) of a flush Atlas stem: above the
 * metro tier, straight down and in the street tier, where the marker sits on
 * its ground point.
 */
const ATLAS_FLUSH_STEM = Object.freeze({ streetFlushM: Infinity });
/**
 * How far the eye moves, as a fraction of its height, before standing Atlas
 * stems are re-sized to it: under a third of a pixel of a 30 px stem.
 */
const ATLAS_STEM_RESIZE_FRACTION = 0.003;

/** Focus brackets on the selected badge: a warm white, as the camera layers'. */
const SELECTED_BRACKET_HEX = '#fff1c2';
/**
 * The selected badge is an Atlas badge sprite (disc radius 15.6 of 48 units)
 * drawn wide enough that its disc matches the tactical badge's (19.5 of 48),
 * its glyph scaled to fit, with room for its brackets.
 */
const SELECTED_BADGE_GLYPH_SCALE = 15.6 / 19.5;
const SELECTED_BADGE_SIZE_PX =
  SPATIAL_FACILITY_MARKER_SIZE_PX / SELECTED_BADGE_GLYPH_SCALE;
/** How much larger the selected marker draws. */
const SELECTED_MARKER_SCALE = 1.18;
const SELECTED_BADGE_SIZE = Object.freeze([
  SELECTED_BADGE_SIZE_PX,
  SELECTED_BADGE_SIZE_PX,
]);
const FACILITY_BADGE_SIZE = Object.freeze([
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_MARKER_SIZE_PX,
]);
/** The selected footprint: a brighter fill under a crisp, lighter outline. */
const SELECTED_FILL_ALPHA_GAIN = 1.6;
const SELECTED_FILL_ALPHA_MAX = 0.55;
const SELECTED_OUTLINE_WIDTH_PX = 3;
const SELECTED_OUTLINE_LIGHTEN = 0.45;

/** A colour lightened toward white by `amount`, opaque. */
const lightened = (rgba, amount) => [
  rgba[0] + (1 - rgba[0]) * amount,
  rgba[1] + (1 - rgba[1]) * amount,
  rgba[2] + (1 - rgba[2]) * amount,
  1,
];

/** A polygon's fill colour, brighter while its record is selected. */
const fillColorOf = (record) => {
  const fill = record.part.fill;
  if (!record.selected || !Array.isArray(fill)) return fill;
  return withAlpha(
    fill,
    Math.min(
      Math.max(fill[3], SELECTED_FILL_ALPHA_MAX),
      fill[3] * SELECTED_FILL_ALPHA_GAIN,
    ),
  );
};

/**
 * The selected record's footprint outline: one crisp line along each ring of
 * its polygon, on the ground or at the polygon's own heights, in its colour
 * lightened toward white. Nothing for a point. Each carries the record's id
 * and carrier, so a click on it is a click on the feature.
 */
function selectionOutlineItems(record) {
  const { part } = record;
  if (part.kind !== 'polygon') return [];
  const color = lightened(record.rgba, SELECTED_OUTLINE_LIGHTEN);
  return part.rings
    .filter((ring) => ring.length > 1)
    .map((ring, index) => ({
      id: index ? `${record.id}:ring:${index}` : record.id,
      positions: ring.map(({ lon, lat, height }) =>
        fromDegrees(lon, lat, part.raised ? height || 0 : 0),
      ),
      widthPx: SELECTED_OUTLINE_WIDTH_PX,
      mode: part.raised ? '3d' : 'draped',
      style: { kind: 'solid', color },
      meta: record.carrier,
    }));
}

/** A record's distance-attenuated stem, hidden when flush at orbit or street zoom. */
const stemItem = (record) => ({
  id: record.id,
  positions: [copy(record.base), copy(record.tip)],
  widthPx: record.stemGossamer ? GOSSAMER_STEM_WIDTH_PX : STEM_WIDTH_PX,
  mode: '3d',
  style: {
    kind: 'solid',
    color: withAlpha(record.rgba, record.stemAlpha ?? 1),
  },
  meta: record.carrier,
  show:
    record.visible &&
    !record.stemFlush &&
    !record.staggerHidden &&
    !(
      record.selected &&
      record.selectedIcon &&
      record.collapsePhase !== 'collapsing'
    ),
});

/**
 * The dot on a record's tip, never depth-tested against the photoreal
 * mesh: the walk's horizon test hides it behind the globe.
 */
const dotItem = (record) => ({
  id: record.id,
  pos: copy(record.tip),
  // The selected dot: larger, ringed in white.
  pixelSize: record.selected ? 13 : 10,
  color: record.rgba,
  outlineColor: record.selected ? WHITE : BLACK,
  outlineWidth: record.selected ? 3 : 2,
  disableDepthTest: Number.POSITIVE_INFINITY,
  meta: record.carrier,
  show: record.visible,
});

/** A dot marker's radius on screen: its 10 px dot and 2 px outline. */
const DOT_MARKER_RADIUS_PX = (10 + 2 * 2) / 2;
/**
 * A badge marker's radii at scale 1: the tactical badge's disc (19.5 of 48
 * units across its 24 px) and the micro-dot's solid centre (6.4 of 48
 * units; its halo fades out past it, so only the centre counts as covering).
 */
const BADGE_DISC_RADIUS_PX = (SPATIAL_FACILITY_MARKER_SIZE_PX * 19.5) / 48;
const BADGE_DOT_CENTRE_RADIUS_PX = (SPATIAL_FACILITY_MARKER_SIZE_PX * 6.4) / 48;

/**
 * The scale a badge marker draws at `distanceM` from the eye, by the
 * default renderer's curve (`czm_nearFarScalar`: squared distances, eased
 * by a power of 0.2).
 */
function facilityMarkerScale(distanceM) {
  const { near, nearValue, far, farValue } = SPATIAL_FACILITY_SCALE_BY_DISTANCE;
  const t = Math.min(
    1,
    Math.max(
      0,
      (distanceM * distanceM - near * near) / (far * far - near * near),
    ),
  );
  return nearValue + (farValue - nearValue) * t ** 0.2;
}

/**
 * The radius on screen of a record's badge marker (`badgeMarkerItem`),
 * `distanceM` from the eye: the badge where it shows (on the Atlas tiers in
 * the street tier, else where it draws larger than its switch size), else
 * the micro-dot's solid centre. A badge hidden by the stagger covers
 * nothing.
 */
function badgeMarkerRadiusPx(record, distanceM) {
  if (record.staggerHidden) return 0;
  const scale = facilityMarkerScale(distanceM);
  const badge =
    record.atlasStreet === undefined
      ? SPATIAL_FACILITY_MARKER_SIZE_PX * scale >=
        SPATIAL_FACILITY_LOD_SWITCH_PX
      : record.atlasStreet;
  return badge
    ? BADGE_DISC_RADIUS_PX *
        scale *
        (record.atlasStreet ? (record.atlasBadgeScale ?? 1) : 1)
    : BADGE_DOT_CENTRE_RADIUS_PX * scale;
}

/**
 * How far on screen (CSS px) a record's stem tip is from its base: the
 * stem's length across the view ray to the base, over the base's depth.
 */
function stemOffsetPx(pose, record, perPx) {
  const { base, tip } = record;
  const eye = pose.position;
  const rx = base.x - eye.x;
  const ry = base.y - eye.y;
  const rz = base.z - eye.z;
  const range = Math.hypot(rx, ry, rz);
  if (!(range > 0)) return 0;
  const vx = tip.x - base.x;
  const vy = tip.y - base.y;
  const vz = tip.z - base.z;
  const along = (vx * rx + vy * ry + vz * rz) / range;
  const across = Math.sqrt(
    Math.max(0, vx * vx + vy * vy + vz * vz - along * along),
  );
  const depth =
    rx * pose.direction.x + ry * pose.direction.y + rz * pose.direction.z;
  return across / (Math.max(depth, 1) * perPx);
}

/**
 * What a walk asks of the ground under its records: heights now, and
 * whether the globe is shown and its terrain has finished loading.
 */
function groundOf(viewer) {
  const globe = findGlobe(viewer);
  const heights = heightsOf(viewer);
  return {
    heights,
    canSample: heights.supported().surface,
    globeShown: globe?.isGlobeVisible?.() === true,
    terrainSettled: () => globe?.isSettled('terrain') !== false,
  };
}

function compareLocalOverlayRecords(a, b) {
  return b.priority - a.priority || String(a.id).localeCompare(String(b.id));
}

function insertLocalCellContender(contenders, record) {
  let index = 0;
  while (
    index < contenders.length &&
    compareLocalOverlayRecords(contenders[index], record) <= 0
  ) {
    index++;
  }
  contenders.splice(index, 0, record);
  if (contenders.length > LOCAL_OVERLAY_CELL_SURPLUS)
    contenders.length = LOCAL_OVERLAY_CELL_SURPLUS;
}

function refreshLocalTerrainFloor(sizing, record) {
  const { ground } = sizing;
  if (!record.groundSampled || !ground.globeShown || !ground.terrainSettled())
    return false;
  if (
    distance(sizing.pose.position, record.base) >= GROUND_SAMPLE_MAX_DISTANCE_M
  )
    return false;
  // Camera motion can refine terrain after the first successful depth sample.
  // Reuse the loaded mesh on existing bounded walks; never arm a timer or do
  // another GPU readback just to maintain this floor. Keep roof elevations.
  const height = ground.heights.now(record, { against: 'terrain' });
  if (
    height === null ||
    Math.abs(height) > GROUND_SAMPLE_MAX_ABS_HEIGHT_M ||
    height <= record.groundHeight
  )
    return false;
  setLocalGroundHeight(record, height);
  return true;
}

const verticalLow = { x: 0, y: 0, z: 0 };
const verticalHigh = { x: 0, y: 0, z: 0 };

/**
 * The loaded globe terrain under a record, or null when the globe is hidden,
 * no tile is loaded there, or the height is beyond what a sample accepts.
 * @param {ReturnType<typeof groundOf>} ground
 * @param {object} record
 * @returns {number|null}
 */
function loadedTerrain(ground, record) {
  if (!ground.globeShown) return null;
  const terrain = ground.heights.now(record, { against: 'terrain' });
  return terrain !== null && Math.abs(terrain) <= GROUND_SAMPLE_MAX_ABS_HEIGHT_M
    ? terrain
    : null;
}

/**
 * Whether the vertical under a record, at `height` or across every height
 * a sample accepts (null), lies wholly outside one plane widened by
 * `slackM`: both ends outside the same plane.
 * @param {ReturnType<typeof frustumPlanes>} planes
 * @param {object} record
 * @param {number|null} height
 * @param {number} slackM
 * @returns {boolean}
 */
function groundVerticalOutside(planes, record, height, slackM) {
  const low = fromDegreesInto(
    record.lon,
    record.lat,
    height ?? -GROUND_SAMPLE_MAX_ABS_HEIGHT_M,
    verticalLow,
  );
  const high =
    height === null
      ? fromDegreesInto(
          record.lon,
          record.lat,
          GROUND_SAMPLE_MAX_ABS_HEIGHT_M,
          verticalHigh,
        )
      : low;
  for (const { normal, w } of planes)
    if (dot(normal, low) + w < -slackM && dot(normal, high) + w < -slackM)
      return true;
  return false;
}

/**
 * Test a fill against the camera's frame, widened by `marginM`. A clamped
 * fill drapes the ground, so test it at the sampled height. Unsampled, test
 * every height a sample accepts first, and read the loaded terrain only for
 * a fill that may still be in frame: the read is a synchronous globe query,
 * so a height it finds is kept on the record.
 * @param {object} record A polygon record.
 * @param {ReturnType<typeof viewPlanes>} planes Null (no perspective
 *   frustum) counts every fill in frame.
 * @param {ReturnType<typeof groundOf>} ground
 * @param {number} marginM From `infraFootprintMarginM`.
 * @returns {boolean}
 */
function footprintInFrame(record, planes, ground, marginM) {
  if (!planes) return true;
  const { center, radius } = record.part.sphere;
  const slackM = radius + marginM;
  if (record.part.raised) return !sphereOutside(planes, center, slackM);
  if (record.groundSampled)
    return !groundVerticalOutside(planes, record, record.groundHeight, slackM);
  if (groundVerticalOutside(planes, record, null, slackM)) return false;
  // Kept once found: later plans test the same hall without a query. A
  // hidden globe's terrain is not the ground the fill drapes.
  const terrain = ground.globeShown
    ? (record.footprintTerrainM ??= loadedTerrain(ground, record))
    : null;
  return (
    terrain === null || !groundVerticalOutside(planes, record, terrain, slackM)
  );
}

/**
 * Whether the camera can see the ground under the record: inside the view
 * frustum and above the horizon. A surface height sample reads only surface
 * rendered for the current view, so a sample of unseen ground passes through
 * the Earth (about -6,344 km near Ashburn on Esri) and fails on every 2 s
 * retry, each one a full offscreen render; 110 unseen data centres there held
 * rest frames at 58-589 ms. Unsampled bases sit on the ellipsoid, so the test
 * uses loaded globe terrain when there is some. Otherwise (a hidden globe) it
 * tests the vertical across +/-GROUND_SAMPLE_MAX_ABS_HEIGHT_M, every height a
 * sample can accept, so high or below-ellipsoid ground in view is never
 * mistaken for an unseen base. Unseen ground is sampled on the first walk that
 * sees it.
 */
function groundSampleInView(sizing, record) {
  const { ground, pose } = sizing;
  const terrain = loadedTerrain(ground, record);
  // The planes and the horizon are the walk's: one pose, read once.
  sizing.planes ??= frustumPlanes(pose);
  if (groundVerticalOutside(sizing.planes, record, terrain, 0)) return false;
  // The horizon test hides every point below the ellipsoid from a camera
  // near it, so ground below 0 m (low-geoid coasts, the Dead Sea) is tested
  // at 0 m; unknown ground at the top of the vertical.
  const horizonHeight =
    terrain === null ? GROUND_SAMPLE_MAX_ABS_HEIGHT_M : Math.max(terrain, 0);
  sizing.horizon ??= horizonFrom(pose.position);
  return sizing.horizon.isPointVisible(
    fromDegreesInto(record.lon, record.lat, horizonHeight, verticalHigh),
  );
}

function compareGroundSampleCandidates(a, b) {
  const selectedDelta =
    Number(Boolean(b.record.selected)) - Number(Boolean(a.record.selected));
  if (selectedDelta !== 0) return selectedDelta;
  const visibleDelta = Number(b.visible) - Number(a.visible);
  if (visibleDelta !== 0) return visibleDelta;
  const freshDelta =
    Number(b.record.lastGroundSampleMs === Number.NEGATIVE_INFINITY) -
    Number(a.record.lastGroundSampleMs === Number.NEGATIVE_INFINITY);
  if (freshDelta !== 0) return freshDelta;
  const distDelta = a.distSq - b.distSq;
  if (distDelta !== 0) return distDelta;
  return compareLocalOverlayRecords(a.record, b.record);
}

function sampleLocalGroundHeight(sizing, record, now) {
  const { ground } = sizing;
  if (record.groundSampled || !ground.canSample || sizing.groundSamplePaused)
    return false;
  if (
    Number.isFinite(sizing.groundSampleRoundStartMs) &&
    record.lastGroundSampleMs >= sizing.groundSampleRoundStartMs
  )
    return false;
  if (now - record.lastGroundSampleMs < GROUND_SAMPLE_RETRY_MS) return false;
  if (sizing.groundSampleDeferred) return false;
  if (!groundSampleInView(sizing, record)) return false;
  if (ground.globeShown && !ground.terrainSettled()) {
    record.lastGroundSampleMs = now;
    return false;
  }
  const budget = sizing.groundSampleBudget;
  if (
    budget &&
    (budget.samples >= budget.maxSamples || budget.elapsedMs >= budget.maxMs)
  ) {
    // Do NOT stamp lastGroundSampleMs when budget-deferred so this record
    // settles on the next frame instead of waiting the 2 s miss cooldown.
    sizing.groundSampleDeferred = true;
    return false;
  }
  record.lastGroundSampleMs = now;
  const sampleStart = budget ? performance.now() : 0;
  if (budget) budget.samples += 1;
  // A miss is tiles not ready: retry on a later bounded update. The layer's
  // own sets are not ground, so the sample sees through them.
  let sampled = ground.heights.now(record);
  if (budget) {
    budget.elapsedMs += Math.max(0, performance.now() - sampleStart);
  }
  if (sampled === null || Math.abs(sampled) > GROUND_SAMPLE_MAX_ABS_HEIGHT_M)
    return false;
  // A coarse scene-depth sample can lie below the terrain already loaded by
  // the visible globe. Keep that terrain as a floor while allowing roofs and
  // valid below-sea-level elevations. Photoreal scenes hide the globe, so its
  // inactive terrain must not constrain their geometry.
  const terrainHeight = ground.globeShown
    ? ground.heights.now(record, { against: 'terrain' })
    : null;
  if (
    terrainHeight !== null &&
    Math.abs(terrainHeight) <= GROUND_SAMPLE_MAX_ABS_HEIGHT_M
  ) {
    sampled = Math.max(sampled, terrainHeight);
  }
  record.groundSampled = true;
  sizing.groundSampleProgress = true;
  setLocalGroundHeight(record, sampled);
  return true;
}

function setLocalGroundHeight(record, height) {
  record.groundHeight = height;
  fromDegreesInto(record.lon, record.lat, record.groundHeight, record.base);
}

/**
 * Size a record's stem to the camera using the shared distance-attenuated
 * spatial hierarchy curve: flush 0 px at deep street and far orbit zoom,
 * rising smoothly to the city/regional plateaus in between. False when neither
 * the tip nor base/flush state changed beyond the epsilon.
 */
function updateLocalStemGeometry(
  sizing,
  record,
  now,
  knownDistance = null,
  stemConfig = null,
) {
  const away = Number.isFinite(knownDistance)
    ? knownDistance
    : distance(sizing.pose.position, record.base);
  if (away < GROUND_SAMPLE_MAX_DISTANCE_M)
    sampleLocalGroundHeight(sizing, record, now);
  const fov = wideFov(sizing.pose);
  const selectedFlat =
    record.selected &&
    record.selectedIcon &&
    record.collapsePhase !== 'collapsing';
  const metrics = attenuatedStemMetrics(
    away,
    fov,
    sizing.canvasHeight,
    selectedFlat ? ATLAS_FLUSH_STEM : (stemConfig ?? undefined),
  );
  const collapseModulated =
    (record.selected && record.collapsePhase === 'collapsing') ||
    (!record.selected && record.collapsePhase === 'releasing');
  const scaleFactor = collapseModulated
    ? Math.max(0, Math.min(1, record.collapseFactor ?? 0))
    : 1;
  const effectiveHeightM = metrics.heightM * scaleFactor;
  const effectiveFlush = metrics.flush || !(effectiveHeightM > 0);
  const tipHeight = record.groundHeight + effectiveHeightM;
  record.baseStemHeightM = effectiveHeightM;
  record.baseStemFlush = effectiveFlush;
  fromDegreesInto(record.lon, record.lat, tipHeight, record.nextTip);
  const baseMoved = record.drawnBaseHeight !== record.groundHeight;
  const flushChanged = record.stemFlush !== effectiveFlush;
  if (
    !baseMoved &&
    !flushChanged &&
    distanceSquared(record.tip, record.nextTip) <= LOCAL_STEM_TIP_EPSILON_SQ
  ) {
    return false;
  }
  record.drawnBaseHeight = record.groundHeight;
  record.stemFlush = effectiveFlush;
  Object.assign(record.tip, record.nextTip);
  return true;
}

const BADGE_STAGGER_COLLISION_PX = 26;
const BADGE_STAGGER_STEP_PX = 28;
const BADGE_STAGGER_MAX_TIERS = 3;
/** Only engage 24 px badge staggering while markers render as circular badges (<= 220 km). */
const BADGE_STAGGER_MAX_ALTITUDE_M = 220_000;
const staggerScratchTip = { x: 0, y: 0, z: 0 };

/**
 * Resolve colliding adjacent facility badges strictly via world-vertical
 * Y-only stagger (up to 3 tiers on the exact same geodetic `(lon, lat)`
 * vertical) or lower-priority suppression. Each candidate tier's actual
 * world-vertical tip is projected before acceptance so both oblique views
 * (where height lifts on screen) and straight-down nadir views (where height
 * projects onto the same pixel) behave cleanly. Stems NEVER tilt laterally.
 * With `mayLift` false (an Atlas tier above the street tier) it lifts and
 * hides nothing and clears any earlier stagger, so no flushed stem shows and
 * metro stems stay one height.
 */
function staggerBadgeRecordsVertically(
  records,
  viewer,
  projectToWindow,
  sizing,
  moved,
  shown,
  mayLift = true,
) {
  // The selected record places first: it is never the one hidden or lifted.
  const ordered = records
    .slice()
    .sort(
      (a, b) =>
        Number(Boolean(b.selected)) - Number(Boolean(a.selected)) ||
        compareLocalOverlayRecords(a, b),
    );
  const eyeHeight = sizing.pose?.height;
  const inBadgeBand =
    mayLift &&
    (!Number.isFinite(eyeHeight) || eyeHeight <= BADGE_STAGGER_MAX_ALTITUDE_M);

  if (!inBadgeBand) {
    // Above the badge band (micro-dots): clear any prior vertical stagger or suppression.
    for (let i = 0; i < ordered.length; i++) {
      const record = ordered[i];
      const baseTipHeight = record.groundHeight + (record.baseStemHeightM || 0);
      const prevHidden = record.staggerHidden;
      const prevTier = record.staggerTier;
      record.staggerHidden = false;
      record.staggerTier = 0;
      if (prevHidden) shown.add(record);
      if (prevTier > 0 || prevHidden) {
        const desiredFlush = Boolean(record.baseStemFlush);
        fromDegreesInto(record.lon, record.lat, baseTipHeight, record.nextTip);
        if (
          record.stemFlush !== desiredFlush ||
          distanceSquared(record.tip, record.nextTip) >
            LOCAL_STEM_TIP_EPSILON_SQ
        ) {
          record.stemFlush = desiredFlush;
          Object.assign(record.tip, record.nextTip);
          moved.add(record);
        }
      }
    }
    return;
  }

  const placed = [];
  const fov = wideFov(sizing.pose);
  const tanHalfFov = Math.tan(fov / 2);
  const canvasHeight = Math.max(1, sizing.canvasHeight || 1080);
  const cameraPos = sizing.pose.position;

  for (let i = 0; i < ordered.length; i++) {
    const record = ordered[i];
    const baseTipHeight = record.groundHeight + (record.baseStemHeightM || 0);
    const away = Math.max(1, distance(cameraPos, record.base));
    const metresPerPx = (away * 2 * tanHalfFov) / canvasHeight;
    let chosenTier = 0;
    let chosenExtraM = 0;
    let hidden = false;
    let projectedAny = false;

    let found = -1;
    for (let tier = 0; tier < BADGE_STAGGER_MAX_TIERS; tier++) {
      const extraM = tier * BADGE_STAGGER_STEP_PX * metresPerPx;
      fromDegreesInto(
        record.lon,
        record.lat,
        baseTipHeight + extraM,
        staggerScratchTip,
      );
      const candScreen = projectToWindow(viewer, staggerScratchTip);
      if (
        !candScreen ||
        !Number.isFinite(candScreen.x) ||
        !Number.isFinite(candScreen.y)
      ) {
        if (tier === 0) break;
        continue;
      }
      projectedAny = true;
      let collides = false;
      for (let j = 0; j < placed.length; j++) {
        const other = placed[j];
        if (
          Math.abs(candScreen.x - other.x) < BADGE_STAGGER_COLLISION_PX &&
          Math.abs(candScreen.y - other.y) < BADGE_STAGGER_COLLISION_PX
        ) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        found = tier;
        chosenExtraM = extraM;
        placed.push({ x: candScreen.x, y: candScreen.y });
        break;
      }
    }

    if (projectedAny) {
      if (found < 0) {
        hidden = true;
      } else {
        chosenTier = found;
      }
    }

    const prevHidden = record.staggerHidden;
    const prevTier = record.staggerTier;
    record.staggerHidden = hidden;
    record.staggerTier = chosenTier;
    if (prevHidden !== hidden) shown.add(record);
    if (hidden) continue;

    const desiredHeight = baseTipHeight + chosenExtraM;
    const desiredFlush = chosenTier > 0 ? false : Boolean(record.baseStemFlush);
    fromDegreesInto(record.lon, record.lat, desiredHeight, record.nextTip);
    if (
      prevTier !== chosenTier ||
      record.stemFlush !== desiredFlush ||
      distanceSquared(record.tip, record.nextTip) > LOCAL_STEM_TIP_EPSILON_SQ
    ) {
      record.stemFlush = desiredFlush;
      Object.assign(record.tip, record.nextTip);
      moved.add(record);
    }
  }
}

function featureLabelFromProperties(props, layerId) {
  const tags = props.tags || {};

  const candidates = [
    props.name,
    tags.name,
    tags['name:en'],
    tags.official_name,
    tags.operator,
    tags['operator:short'],
    props.operator,
    props.output ? `${layerTitle(layerId)} ${props.output}` : '',
    props.osm_id ? `${layerTitle(layerId)} ${props.osm_id}` : '',
  ];

  const text = candidates.map(cleanLabel).find(Boolean);
  return clampLabel(text || layerTitle(layerId));
}

function labelPriorityFromProperties(props, layerId) {
  const tags = props.tags || {};

  let score = 0;
  if (cleanLabel(props.name) || cleanLabel(tags.name)) score += 1000;
  if (cleanLabel(tags['name:en'])) score += 700;
  if (cleanLabel(tags.operator) || cleanLabel(props.operator)) score += 180;
  if (props.output || tags['plant:output:electricity']) score += 120;
  if (layerId === 'local-dams') score += 80;
  if (layerId === 'local-datacenters') score += 60;
  // Data Library features carry their manifest importance (0–600), below the
  // named/unnamed gap so a rank never promotes an unnamed feature.
  if (Number.isFinite(props.__gevRank))
    score += Math.max(0, Math.min(600, props.__gevRank));
  return score;
}

function cleanLabel(value) {
  const text = String(value || '').trim();
  if (!text || text === 'undefined' || text === 'null') return '';
  return text;
}

function firstClean(values) {
  return values.map(cleanLabel).find(Boolean) || '';
}

function clampLabel(value) {
  const text = cleanLabel(value);
  return text.length > 34 ? `${text.slice(0, 31)}...` : text;
}

function clampCardLine(value) {
  const text = cleanLabel(value);
  return text.length > 48 ? `${text.slice(0, 45)}...` : text;
}

export { mapAnalystRecord };
