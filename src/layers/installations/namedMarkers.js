import {
  installationClassLabel,
  installationDisplayName,
  installationTitle,
} from './classLabel.js';
import {
  MILITARY_LABEL_CAP,
  MILITARY_POINT_CAP,
} from '../../data/militaryNames.js';
import { fromDegrees } from '../../geo/index.js';
import { horizonFrom } from '../../geo/horizon.js';
import {
  cameraOf,
  canvasOf,
  drawOf,
  findFrame,
  findQuery,
} from '../../render/rendererOf.js';
import {
  AMBIENT_LABEL_MIN_SEPARATION_PX,
  CAMERA_CHANGED_THRESHOLD,
  LAYER_ID,
  COLOR_BY_CLASS,
  createAmbientLabelGate,
} from './policy.js';
import { createInfrastructureOverlayEntry } from '../../data/infrastructureOverlayEntry.js';
import { crispDotSvg, tacticalBadgeSvg } from '../../data/geojsonPins.js';
import {
  SPATIAL_FACILITY_LOD_SWITCH_PX,
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX,
  SPATIAL_FACILITY_SCALE_BY_DISTANCE,
  SPATIAL_FACILITY_SELECTED_SCALE,
  markerLabelClearance,
} from '../../data/spatialHierarchy.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { colorFor } from './model.js';

let instances = 0;

/**
 * A named marker's point item id. Not the bare record id: the shared pick
 * registry resolves a draw item's pick to its item id, and a point click has
 * never been this layer's for sibling layers' owner checks (a tracked
 * aircraft is released by it, as by a click on empty map). The click handler
 * reads the record id from the item's `meta`.
 */
export const namedPointId = (recordId) => `named:${recordId}`;

const samePlace = (a, b) =>
  Boolean(a) && a.x === b.x && a.y === b.y && a.z === b.z;

/** Bounded point/badge markers; the shared overlay owns text projection and decluttering. */
export function createNamedMarkers({
  state,
  services,
  parts,
  overlayHost,
  presentation = null,
}) {
  const useBadgeMarkers = presentation?.markerStyle === 'badge';
  const badgeDiscFill = presentation?.badgeDiscFill ?? '#0a0e12';
  const cardStyle = presentation?.cardStyle ?? null;
  const ambientOverlayOptions = presentation?.overlayOptions ?? null;
  const layerDrawOrder = spriteDrawOrder(LAYER_ID);
  const setId = `${LAYER_ID}:${++instances}:names`;
  let points = null;
  let entries = [];
  const markers = new Map();
  let shownPoints = 0;
  /**
   * At and under this eye altitude the overlay's own labels name the sites
   * (they are gone over `altitudeFadeEnd` and at full strength from
   * `altitudeFadeStart` down), so Detection is handed none: a site the
   * overlay declutters away stays an unnamed badge. Above it only Detection
   * names them. None for a presentation whose labels have no altitude band.
   */
  const overlayHandoffM = Number.isFinite(
    ambientOverlayOptions?.altitudeFadeEnd,
  )
    ? ambientOverlayOptions.altitudeFadeEnd
    : Number.NEGATIVE_INFINITY;
  /** The ambient callout cap at the eye's altitude, held through a zoom. */
  const labelGate = createAmbientLabelGate();
  let labelCap = 0;
  /** The markers the projection kept, by the order they were projected in. */
  let projected = [];
  /** Screen places of the capped callouts chosen so far in a refresh. */
  let chosenXy = new Float32Array(0);
  /** Where each drawn point item is, by item id. */
  let drawn = new Map();
  let ordered = [];
  let lastPose = null;
  let width = 0,
    height = 0;
  let removeChanged = null,
    removeEnd = null,
    removeFrame = null;

  /** Whether the eye moved or the canvas resized since the last refresh. */
  function viewChanged(viewer, pose) {
    return (
      !lastPose ||
      !samePlace(pose.position, lastPose.position) ||
      !samePlace(pose.direction, lastPose.direction) ||
      !samePlace(pose.up, lastPose.up) ||
      width !== canvasOf(viewer).clientWidth ||
      height !== canvasOf(viewer).clientHeight
    );
  }

  // Reused projection buffers, grown to the marker count.
  let worldXyz = new Float64Array(0);
  let screenXy = new Float32Array(0);

  function refresh(pose = null) {
    const viewer = state.viewer;
    if (!state.enabled || !points) return;
    const canvas = canvasOf(viewer);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    pose ??= cameraOf(viewer).pose();
    lastPose = {
      position: { ...pose.position },
      direction: { ...pose.direction },
      up: { ...pose.up },
    };
    // The ellipsoid horizon from the eye, the test the draw set's own
    // horizon cull makes, so the count agrees with what is drawn.
    const horizon = horizonFrom(pose.position);
    if (worldXyz.length < ordered.length * 3) {
      worldXyz = new Float64Array(ordered.length * 3);
      screenXy = new Float32Array(ordered.length * 2);
    }
    let shown = 0;
    for (let index = 0; index < ordered.length; index++) {
      const marker = ordered[index];
      const point = marker.point;
      point.show = marker.named && horizon.isPointVisible(point.position);
      point.ambientLabel = false;
      if (!point.show) continue;
      projected[shown] = marker;
      worldXyz[shown * 3] = point.position.x;
      worldXyz[shown * 3 + 1] = point.position.y;
      worldXyz[shown * 3 + 2] = point.position.z;
      shown++;
    }
    projected.length = shown;
    shownPoints = 0;
    labelCap =
      pose.height <= overlayHandoffM ? 0 : labelGate.capFor(pose.height);
    const query = findQuery(viewer);
    if (!query || !shown) {
      if (useBadgeMarkers)
        overlayHost.setMarkerObstacles?.(LAYER_ID, screenXy, 0, 0);
      return;
    }
    query.projectMany(
      worldXyz.subarray(0, shown * 3),
      screenXy.subarray(0, shown * 2),
    );
    // Every drawn badge keeps the overlay's labels off it, its own aside.
    if (useBadgeMarkers)
      overlayHost.setMarkerObstacles?.(
        LAYER_ID,
        screenXy,
        shown,
        SPATIAL_FACILITY_OBSTACLE_HALF_EXTENT_PX,
      );
    // Near the ground every site in view may be named. From higher up only
    // the first `labelCap` on screen are, largest first (the order `sync`
    // leaves), each AMBIENT_LABEL_MIN_SEPARATION_PX clear of those before it.
    const capped = Number.isFinite(labelCap);
    if (capped && chosenXy.length < labelCap * 2)
      chosenXy = new Float32Array(labelCap * 2);
    const minSeparationSq =
      AMBIENT_LABEL_MIN_SEPARATION_PX * AMBIENT_LABEL_MIN_SEPARATION_PX;
    let chosen = 0;
    for (let i = 0; i < shown; i++) {
      const x = screenXy[i * 2];
      const y = screenXy[i * 2 + 1];
      // NaN, behind the eye, fails every test.
      if (!(x >= 0 && y >= 0 && x < width && y < height)) continue;
      shownPoints++;
      const point = projected[i].point;
      if (!capped) {
        point.ambientLabel = true;
        continue;
      }
      if (chosen >= labelCap) continue;
      let clear = true;
      for (let j = 0; j < chosen && clear; j++) {
        const dx = chosenXy[j * 2] - x;
        const dy = chosenXy[j * 2 + 1] - y;
        clear = dx * dx + dy * dy >= minSeparationSq;
      }
      if (!clear) continue;
      chosenXy[chosen * 2] = x;
      chosenXy[chosen * 2 + 1] = y;
      chosen++;
      point.ambientLabel = true;
    }
  }

  function publishLabels() {
    overlayHost.setEntries(LAYER_ID, entries, {
      // Keep the bounded point cohort available while Contacts owns the window.
      // The arbiter spends at most 24 slots on currently visible, separated titles.
      cohortLimit: MILITARY_POINT_CAP,
      collisionCapacity: MILITARY_LABEL_CAP,
      maxVisible: MILITARY_LABEL_CAP - (state.selectedId ? 1 : 0),
      moving: false,
      visible: state.enabled,
    });
  }

  function cameraChanged() {
    refresh();
    services.render.governorRequestRender('installation-names');
  }
  function frame() {
    const viewer = state.viewer;
    if (!viewer || !points) return;
    const pose = cameraOf(viewer).pose();
    if (viewChanged(viewer, pose)) refresh(pose);
  }
  function enable() {
    const viewer = state.viewer;
    if (!viewer || removeChanged || removeEnd || removeFrame) return;
    const camera = cameraOf(viewer);
    // The sensitivity this layer claims for raw camera listeners while on.
    removeChanged = camera.on('changed', cameraChanged, {
      threshold: CAMERA_CHANGED_THRESHOLD,
    });
    removeEnd = camera.on('moveEnd', cameraChanged);
    removeFrame = findFrame(viewer)?.on('preRender', frame) ?? null;
    if (points) points.show = true;
    publishLabels();
    overlayHost.setVisible(LAYER_ID, true);
    cameraChanged();
  }
  function hide() {
    removeChanged?.();
    removeEnd?.();
    removeFrame?.();
    removeChanged = removeEnd = removeFrame = null;
    if (points) points.show = false;
    if (useBadgeMarkers)
      overlayHost.setMarkerObstacles?.(LAYER_ID, screenXy, 0, 0);
    overlayHost.clearSource(LAYER_ID);
    overlayHost.setVisible(LAYER_ID, false);
    shownPoints = 0;
    labelGate.reset();
  }

  const GLYPH_COLOR_BY_CLASS = Object.freeze({
    airfield: '#b8daff',
    naval_base: '#a6e8f0',
    range: '#f2d9a6',
    military_land: '#d8e0e8',
    places_candidate: '#e2c4ff',
  });

  /** The point or unified circular badge item a marker draws. */
  function pointItem(marker, record) {
    if (useBadgeMarkers) {
      const accent = COLOR_BY_CLASS[record.class] || '#9ca6b0';
      const glyphColor = GLYPH_COLOR_BY_CLASS[record.class] || '#d8e0e8';
      const selected = record.id === state.selectedId;
      return {
        id: namedPointId(marker.recordId),
        pos: marker.point.position,
        image: crispDotSvg({
          fill: accent,
          fillOpacity: 0.92,
          radius: 7.5,
        }),
        imageLod: {
          near: tacticalBadgeSvg({
            glyph: record.class || 'site',
            accent,
            glyphColor,
            discFill: badgeDiscFill,
          }),
          switchPx: SPATIAL_FACILITY_LOD_SWITCH_PX,
        },
        size: [
          SPATIAL_FACILITY_MARKER_SIZE_PX,
          SPATIAL_FACILITY_MARKER_SIZE_PX,
        ],
        scale: selected ? SPATIAL_FACILITY_SELECTED_SCALE : 1,
        scaleByDistance: SPATIAL_FACILITY_SCALE_BY_DISTANCE,
        anchor: 'center',
        disableDepthTest: Infinity,
        show: marker.named,
        meta: { installationId: marker.recordId },
      };
    }
    return {
      id: namedPointId(marker.recordId),
      pos: marker.point.position,
      pixelSize: 7,
      color: colorFor(record),
      outlineColor: [0, 0, 0, 1],
      outlineWidth: 1,
      disableDepthTest: Infinity,
      show: marker.named,
      meta: { installationId: marker.recordId },
    };
  }

  function sync(records) {
    const viewer = state.viewer;
    if (!viewer) return;
    points ??= useBadgeMarkers
      ? drawOf(viewer).icons({
          id: setId,
          horizonCull: true,
          ...(layerDrawOrder < 0 ? { drawOrder: layerDrawOrder } : {}),
        })
      : drawOf(viewer).points({ id: setId, horizonCull: true });
    points.show = state.enabled;
    const rawNamed = records
      // A polygon answered ahead of the names pack has only a provisional
      // point (`markerPending`): selected, it keeps its outline and its
      // selection, and its card waits for the point it will keep.
      .filter(
        (r) => (r.namedArea || r.id === state.selectedId) && !r.markerPending,
      )
      .sort(
        (a, b) =>
          Number(b.id === state.selectedId) -
            Number(a.id === state.selectedId) || b.areaM2 - a.areaM2,
      );
    // Deduplicate same-title non-touching OSM fragments within 50 km (e.g.
    // an airfield polygon and a separate base relation both named "Edwards Air
    // Force Base"), keeping the selected or largest-area canonical installation.
    const named = [];
    const keptByTitle = new Map();
    for (
      let i = 0;
      i < rawNamed.length && named.length < MILITARY_POINT_CAP;
      i++
    ) {
      const record = rawNamed[i];
      const titleKey = installationTitle(record.name).trim().toLowerCase();
      if (titleKey && record.id !== state.selectedId) {
        const prior = keptByTitle.get(titleKey);
        if (prior) {
          let duplicate = false;
          for (let j = 0; j < prior.length; j++) {
            const p = prior[j];
            const dLatM = (record.latitude - p.latitude) * 111_320;
            const dLonM =
              (record.longitude - p.longitude) *
              111_320 *
              Math.cos((record.latitude * Math.PI) / 180);
            const d2 = dLatM * dLatM + dLonM * dLonM;
            if (d2 > 1 && d2 <= 50_000 * 50_000) {
              duplicate = true;
              break;
            }
          }
          if (duplicate) continue;
        }
      }
      named.push(record);
      if (titleKey) {
        let list = keptByTitle.get(titleKey);
        if (!list) {
          list = [];
          keptByTitle.set(titleKey, list);
        }
        list.push(record);
      }
    }
    const keep = new Set(named.map((r) => r.id));
    for (const record of named) {
      if (markers.has(record.id)) continue;
      const alias = record.aliasIds?.find(
        (id) => !keep.has(id) && markers.has(id),
      );
      if (!alias) continue;
      const marker = markers.get(alias);
      markers.delete(alias);
      marker.point.id = { installationId: record.id };
      marker.recordId = record.id;
      marker.entry.id = record.id;
      markers.set(record.id, marker);
    }
    for (const id of markers.keys()) if (!keep.has(id)) markers.delete(id);
    ordered = [];
    entries = [];
    const items = [];
    for (const record of named) {
      const position = fromDegrees(
        record.longitude,
        record.latitude,
        record.pointOnly
          ? 0
          : parts.rendering.installationSurfaceHeightM(record),
      );
      let marker = markers.get(record.id);
      if (!marker) {
        marker = {
          recordId: record.id,
          // What `visit` hands out: the marker's id, position and whether
          // it is on this side of the horizon.
          // `ambientLabel`: whether the eye's altitude leaves it a callout.
          point: {
            id: { installationId: record.id },
            position,
            show: false,
            ambientLabel: false,
          },
          // Not an interactive overlay entry: those are cards that take every
          // click from what is drawn under them, and an aircraft or vessel
          // under a base's label must stay selectable. The label box still
          // finds the site through its painted box (labelAt), which the
          // layer's click claim reads where nothing else is drawn.
          entry: createInfrastructureOverlayEntry({
            id: record.id,
            source: LAYER_ID,
            position,
            title: installationDisplayName(record),
            priority: record.areaM2 || 0,
            accent: COLOR_BY_CLASS[record.class] || '#9ca6b0',
            ...(cardStyle ? { cardStyle } : {}),
            ...(ambientOverlayOptions || {}),
          }),
        };
        markers.set(record.id, marker);
      } else {
        marker.point.position = position;
      }
      marker.named = Boolean(record.namedArea);
      const isSelected = record.id === state.selectedId;
      marker.entry.selected = isSelected;
      if (ambientOverlayOptions) {
        marker.entry.variant = isSelected
          ? 'selected'
          : (ambientOverlayOptions.variant ?? 'label');
        marker.entry.paintLane = isSelected
          ? 'selected'
          : (ambientOverlayOptions.paintLane ?? 'surface-marker');
        marker.entry.altitudeFadeStart = isSelected
          ? Number.POSITIVE_INFINITY
          : (ambientOverlayOptions.altitudeFadeStart ?? null);
        marker.entry.altitudeFadeEnd = isSelected
          ? Number.POSITIVE_INFINITY
          : (ambientOverlayOptions.altitudeFadeEnd ?? null);
        marker.entry.maxDistance = isSelected
          ? Number.POSITIVE_INFINITY
          : (ambientOverlayOptions.maxDistance ?? 350_000);
      } else {
        marker.entry.variant = isSelected ? 'selected' : 'card';
      }
      // A badge's label clears it as it is drawn, selected or not; a 7 px
      // point keeps the entry's own gap.
      if (useBadgeMarkers)
        Object.assign(
          marker.entry,
          markerLabelClearance({ selected: isSelected }),
        );
      marker.entry.details = isSelected
        ? [
            installationClassLabel(record.class),
            ...(record.memberNames || []).slice(0, 3),
          ]
        : [];
      marker.entry.position = position;
      marker.entry.title = installationDisplayName(record);
      marker.entry.priority = record.areaM2 || 0;
      entries.push(marker.entry);
      ordered.push(marker);
      items.push(pointItem(marker, record));
    }
    // Restyled points that keep their ids and places change in place; any
    // other change draws the set anew.
    if (
      items.length === drawn.size &&
      items.every((item) => samePlace(drawn.get(item.id), item.pos))
    )
      points.upsert(items);
    else points.set(items);
    drawn = new Map(items.map((item) => [item.id, { ...item.pos }]));
    if (state.enabled) publishLabels();
    refresh();
    services.render.governorRequestRender('installation-names');
  }
  return {
    sync,
    /** The draw set's id, for matching its click hits. */
    setId,
    visit(visitor) {
      for (let i = 0; i < ordered.length; i++) {
        const marker = ordered[i];
        visitor(marker.recordId, marker.point);
      }
    },
    /**
     * The site whose label box the shared overlay painted at a canvas
     * position in its last frame, or null: what a click lands on from far
     * out, where the dot is 7 px.
     * @param {{x: number, y: number}|null|undefined} position Canvas CSS px.
     * @returns {string|null} The installation id.
     */
    labelAt(position) {
      if (!state.enabled) return null;
      const x = position?.x;
      const y = position?.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      for (let i = ordered.length - 1; i >= 0; i--) {
        const { recordId } = ordered[i];
        const box = overlayHost.paintRect?.(LAYER_ID, recordId);
        if (
          box &&
          x >= box.x &&
          x <= box.x + box.w &&
          y >= box.y &&
          y <= box.y + box.h
        )
          return recordId;
      }
      return null;
    },
    refresh,
    enable,
    hide,
    stats: () => ({
      namedMarkers: markers.size,
      pointsOnScreen: shownPoints,
      labelsOnScreen: state.enabled
        ? overlayHost.getDiagnostics?.().paintedBySource[LAYER_ID] || 0
        : 0,
      labelCap: MILITARY_LABEL_CAP,
      ambientLabelCap: labelCap,
    }),
    destroy() {
      hide();
      ordered = [];
      projected = [];
      points?.dispose();
      points = null;
      drawn = new Map();
      entries = [];
      markers.clear();
    },
  };
}
