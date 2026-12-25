import {
  installationClassLabel,
  installationDisplayName,
} from './classLabel.js';
import { onLocaleChange, t } from '../../i18n/index.js';
import { LAYER_ID, MAX_RENDERED, COLOR_BY_CLASS } from './policy.js';
import { colorFor as classColor, installationSourceLabel } from './model.js';
import { entityRecord } from '../../data/entityRecords.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { drawOf, findGlobe } from '../../render/rendererOf.js';

let instances = 0;

const DOT_OUTLINE = Object.freeze([0, 0, 0, 0.8]);
const SELECTED_DOT = Object.freeze([1, 1, 1, 1]);
const SELECTED_OUTLINE_LIGHTEN = 0.45;
const lightened = (rgba, amount) => [
  rgba[0] + (1 - rgba[0]) * amount,
  rgba[1] + (1 - rgba[1]) * amount,
  rgba[2] + (1 - rgba[2]) * amount,
  1,
];

/** A record's footprint polygons, each its rings of `[lon, lat]`. */
const footprintsOf = (record) =>
  record.footprints || (record.footprint ? [[record.footprint]] : []);

/** A record's outline polylines of `[lon, lat]`. */
const outlinesOf = (record) =>
  record.outlineLines || (record.footprint ? [record.footprint] : []);

/** Whether a record carries ground geometry: a footprint or an outline. */
export const installationHasGeometry = (record) =>
  Boolean(record) &&
  (footprintsOf(record).length > 0 || outlinesOf(record).length > 0);

/**
 * The installations layer's drawing: a draw-port point set of site dots, a
 * point set of the selected site's dot (so selecting one restyles no other
 * dot), a line set of their ground outlines and a shape set of the selected
 * site's footprint fill, on the viewer's renderer (`drawOf`).
 */
export function createRendering({
  state: layerState,
  services,
  parts,
  source,
  presentation = null,
}) {
  const useBadgeMarkers = presentation?.markerStyle === 'badge';
  const badgeAccent = presentation?.badgeAccent ?? null;
  const layerDrawOrder = spriteDrawOrder(LAYER_ID);
  const { floorAltitudeM, cachedGroundFloor } = services.ground;
  const {
    removeEntityContextsForLayer,
    getSelectedEntityContext,
    registerEntityContext,
    selectEntityContext,
  } = services.context;
  const { governorRequestRender } = services.render;
  const { warmFireAnchorFloors } = services.anchors;

  /** A record's class colour with alpha `alpha`, as the draw port takes it. */
  function colorFor(record, alpha = null) {
    const [r, g, b, a] = classColor(record);
    return [r, g, b, alpha ?? a];
  }

  let offLocale = null;

  /** The tracked card's title, class and colour for a site, in the UI language. */
  function labelModelFor(record) {
    return {
      title: installationDisplayName(record) || t('MAPPED INSTALLATION'),
      details: [
        installationClassLabel(record.class),
        ...(record.memberNames || []).slice(0, 3),
      ],
      accent: badgeAccent || COLOR_BY_CLASS[record.class] || '#9ca6b0',
    };
  }

  /** Name the drawn sites again in a new UI language, from the loaded records. */
  function relabel() {
    for (const [id, rendered] of layerState.renderedKeys) {
      const record = layerState.recordById.get(id);
      if (record)
        entityRecord(rendered.carrier).labelModel = labelModelFor(record);
    }
    // Enabling syncs the markers anyway.
    if (layerState.enabled) parts.namedMarkers?.sync(layerState.records);
  }

  /** Make the layer's draw sets, hidden until the layer is enabled. */
  function attach(viewer) {
    offLocale ??= onLocaleChange(relabel);
    const draw = drawOf(viewer);
    selectedDotKey = null;
    const prefix = `${LAYER_ID}:${++instances}`;
    // The dots stand on the ground floor, drawn over everything: hidden past
    // the horizon.
    layerState.sets = {
      dots: draw.points({
        id: `${prefix}:dots`,
        show: false,
        horizonCull: true,
        ...(useBadgeMarkers && layerDrawOrder < 0
          ? { drawOrder: layerDrawOrder }
          : {}),
      }),
      selected: draw.points({
        id: `${prefix}:selected`,
        show: false,
        horizonCull: true,
      }),
      outlines: draw.lines({ id: `${prefix}:outlines`, show: false }),
      selectedOutlines: draw.lines({
        id: `${prefix}:selected-outlines`,
        show: false,
      }),
      fills: draw.shapes({ id: `${prefix}:fills`, show: false }),
    };
  }

  function detach() {
    offLocale?.();
    offLocale = null;
    if (layerState.sets)
      for (const set of Object.values(layerState.sets)) set.dispose();
    layerState.sets = null;
  }

  /** Show or hide everything the layer draws. */
  function setShown(shown) {
    if (!layerState.sets) return;
    for (const set of Object.values(layerState.sets)) set.show = shown;
  }

  /** Whether `setId` is one of this layer's sets. */
  function ownsSet(setId) {
    return Boolean(
      layerState.sets &&
      Object.values(layerState.sets).some((set) => set.id === setId),
    );
  }

  /**
   * Shared rendered-surface height for an installation anchor or footprint.
   * @param {{latitude:number, longitude:number}} record Installation record.
   * @returns {number} Ellipsoidal render height in metres.
   */

  function installationSurfaceHeightM(record) {
    return (
      floorAltitudeM(
        null,
        cachedGroundFloor(record?.latitude, record?.longitude),
      ) ?? 0
    );
  }

  let selectedFillKey = null;
  const selectedFillIds = [];
  const selectedOutlineIds = [];

  /** Stop drawing the fill; the selection's kept geometry stays. */
  function removeSelectionFill() {
    if (selectedFillIds.length) layerState.sets?.fills.remove(selectedFillIds);
    selectedFillIds.length = 0;
    if (selectedOutlineIds.length)
      layerState.sets?.selectedOutlines?.remove(selectedOutlineIds);
    selectedOutlineIds.length = 0;
    selectedFillKey = null;
  }

  /**
   * Keep the selected site's record while it has ground geometry
   * (`layerState.selectedGeometry`), so a refresh that brings the site as a
   * bare point, or not at all, still has its footprint and outline
   * (`retainSelected` in selection.js). Dropped, with any footprint lookup
   * under way, as soon as another site or none is selected.
   */
  function syncSelectedGeometry() {
    const id = layerState.enabled ? layerState.selectedId : null;
    if (layerState.footprintLookup && layerState.footprintLookup.id !== id) {
      layerState.footprintLookup.abort.abort();
      layerState.footprintLookup = null;
    }
    const record = id ? layerState.recordById.get(id) : null;
    const kept =
      layerState.selectedGeometry?.id === id
        ? layerState.selectedGeometry
        : null;
    // A view's tiles never replace the footprint the site's own read gave.
    if (
      installationHasGeometry(record) &&
      !(kept?.siteFootprint && !record.siteFootprint)
    )
      layerState.selectedGeometry = record;
    else layerState.selectedGeometry = kept;
  }

  /**
   * Take a kept record back out of the loaded records once its site is no
   * longer the selected one, putting back the bare points it stood in for
   * (`retainSelected`): deselected, the site is as the view loaded it.
   * @returns {boolean} Whether the loaded records changed.
   */
  function releaseRetained() {
    const retained = layerState.retained;
    if (
      !retained ||
      (layerState.enabled && retained.record.id === layerState.selectedId)
    )
      return false;
    layerState.retained = null;
    if (!layerState.records.includes(retained.record)) return false;
    layerState.records = [
      ...layerState.records.filter((record) => record !== retained.record),
      ...retained.replaced,
    ];
    layerState.recordById = new Map(
      layerState.records.map((record) => [record.id, record]),
    );
    return true;
  }

  /** Stop drawing the fill and forget what the selection kept. */
  function clearSelectionFill() {
    removeSelectionFill();
    const id = layerState.retained?.record.id;
    if (releaseRetained() && layerState.sets) {
      // No repaint follows a layer turned off: stop drawing the kept outline.
      const dots = [];
      const outlines = [];
      removeRecordItems(id, dots, outlines);
      if (dots.length) layerState.sets.dots.remove(dots);
      if (outlines.length) layerState.sets.outlines.remove(outlines);
    }
    syncSelectedGeometry();
  }

  /** Ground geometry classifies the active surface; no height/extrusion plane. */
  function syncSelectionFill() {
    const record =
      layerState.enabled &&
      layerState.sets &&
      layerState.recordById.get(layerState.selectedId);
    // The whole footprint is being read: the fill waits for it rather than
    // draw the part a close view's tiles hold and then change.
    const lookup = layerState.footprintLookup;
    const waiting =
      record &&
      !record.wholeFootprint &&
      lookup?.id === record.id &&
      lookup.first &&
      lookup.state === 'pending';
    if (!record || waiting) {
      removeSelectionFill();
      return;
    }
    // Tiles alone while the globe surface is hidden, as under photoreal.
    const clampTo =
      findGlobe(layerState.viewer)?.isGlobeVisible?.() === false
        ? 'tiles'
        : 'both';
    const key = `${record.id}|${renderKey(record)}|${clampTo}`;
    if (key === selectedFillKey) return;
    removeSelectionFill();
    selectedFillKey = key;
    const fill = badgeAccent
      ? hexColor(badgeAccent, 0.3)
      : colorFor(record, 0.22);
    const meta = { installationId: record.id };
    const items = footprintsOf(record).map((rings, i) => ({
      id: `${record.id}:selected-fill:${i}`,
      geometry: {
        kind: 'polygon',
        rings: rings.map((ring) => ring.map(([lon, lat]) => ({ lon, lat }))),
      },
      fill,
      height: 'clampGround',
      clampTo,
      meta,
    }));
    if (items.length) layerState.sets.fills.upsert(items);
    for (const item of items) selectedFillIds.push(item.id);
    // Crisp highlighted perimeter ring matching Data Centers' selection outline.
    const outlineColor = badgeAccent
      ? lightened(hexColor(badgeAccent, 1), SELECTED_OUTLINE_LIGHTEN)
      : colorFor(record, 1);
    const rawOutlines = outlinesOf(record);
    const selectedLines = rawOutlines.length
      ? rawOutlines
      : footprintsOf(record)
          .map((rings) => rings[0])
          .filter((ring) => ring?.length >= 2);
    const outlineItems = selectedLines.map((line, i) => ({
      id: `${record.id}:selected-outline:${i}`,
      positions: line.map(([lon, lat]) => fromDegrees(lon, lat)),
      widthPx: 3,
      mode: 'draped',
      clampTo,
      style: { kind: 'solid', color: outlineColor },
      meta,
    }));
    if (outlineItems.length)
      layerState.sets.selectedOutlines?.upsert(outlineItems);
    for (const item of outlineItems) selectedOutlineIds.push(item.id);
    governorRequestRender('installation-selection-fill');
  }

  function clearRendered() {
    clearSelectionFill();
    if (layerState.sets) {
      layerState.sets.dots.clear();
      layerState.sets.selected.clear();
      layerState.sets.outlines.clear();
      layerState.sets.selectedOutlines?.clear();
    }
    selectedDotKey = null;
    layerState.renderedKeys.clear();
    removeEntityContextsForLayer(LAYER_ID);
  }

  /**
   * Geometry identity of one rendered record. Records whose key is unchanged
   * keep their drawn items across refreshes, only restyled or moved in
   * place, so an unchanged site never blinks.
   * @param {object} record Installation record.
   * @returns {string} Stable key for the record's drawn geometry.
   */
  function renderKey(record) {
    const footprints = footprintsOf(record);
    const outlines = outlinesOf(record);
    // Point count and an ordered FNV-1a hash of the coordinates (to 1e-7°):
    // geometry read again for the same site (a footprint a closer view
    // clipped, then read whole) is another key, as are two shapes with the
    // same points in another order.
    let points = 0;
    let hash = 0x811c9dc5;
    const mix = (value) => {
      const n = Math.round(value * 1e7);
      for (let shift = 0; shift < 32; shift += 8) {
        hash ^= (n >>> shift) & 0xff;
        hash = Math.imul(hash, 0x01000193);
      }
    };
    const add = (line) => {
      points += line.length;
      for (const [lon, lat] of line) {
        mix(lon);
        mix(lat);
      }
      // Where one line ends and the next begins is part of the shape.
      mix(line.length);
    };
    for (const rings of footprints) for (const ring of rings) add(ring);
    for (const line of outlines) add(line);
    return [
      record.latitude.toFixed(6),
      record.longitude.toFixed(6),
      record.class,
      record.kind,
      record.name,
      // Its dot appears once its marker point is known.
      record.markerPending ? 'pending' : '',
      footprints.length,
      outlines.length,
      points,
      (hash >>> 0).toString(16),
    ].join('|');
  }

  /**
   * A site's dot. The selected site's is hidden here and drawn larger, in
   * white, by the selected set (`selectedDotItem`), so its own set never
   * changes look. It is given its ground-floor cell's height (`heightM`),
   * read from the floor's cache, and stands on it while the eye is far from
   * the ground, clamping up close (`PointItem.floor`), drawn over
   * everything; while that cell is not read (`grounded`) it is hidden, never
   * drawn at sea level, until the floor's second paint
   * (`warmInstallationFloors`) puts it there.
   */
  function dotItem(record, rendered) {
    return {
      id: record.id,
      pos: {
        lon: record.longitude,
        lat: record.latitude,
        height: rendered.heightM,
      },
      // A hidden dot is not clamped: it reads nothing up close.
      ...(rendered.grounded
        ? { height: 'clampGround', floor: rendered.heightM }
        : { height: 'absolute' }),
      // No dot at a point the names pack may yet replace (`markerPending`).
      show:
        rendered.grounded &&
        !record.namedArea &&
        !record.markerPending &&
        !rendered.selected,
      pixelSize: useBadgeMarkers ? 5.5 : 9,
      color: badgeAccent ? hexColor(badgeAccent, 1) : colorFor(record),
      ...(useBadgeMarkers
        ? { outlineWidth: 0 }
        : { outlineColor: DOT_OUTLINE, outlineWidth: 1 }),
      disableDepthTest: Number.POSITIVE_INFINITY,
      meta: rendered.carrier,
    };
  }

  /** The selected site's dot, as its own set draws it. */
  function selectedDotItem(record, rendered) {
    return {
      ...dotItem(record, rendered),
      show: rendered.grounded,
      pixelSize: 13,
      color: SELECTED_DOT,
    };
  }

  /** What the selected set draws now (site, place, height), or null. */
  let selectedDotKey = null;

  /** Draw the selected site's dot, when it has one shown. */
  function syncSelectedDot() {
    const sets = layerState.sets;
    if (!sets) return;
    const rendered = layerState.selectedId
      ? layerState.renderedKeys.get(layerState.selectedId)
      : null;
    const record = rendered
      ? layerState.recordById.get(layerState.selectedId)
      : null;
    const key =
      record && rendered.selected && !record.namedArea && !record.markerPending
        ? [
            record.id,
            record.longitude,
            record.latitude,
            rendered.heightM,
            rendered.grounded,
          ].join('|')
        : null;
    if (key === selectedDotKey) return;
    selectedDotKey = key;
    if (key) sets.selected.set([selectedDotItem(record, rendered)]);
    else sets.selected.clear();
  }

  /** Stop drawing a record's dot and outlines. */
  function removeRecordItems(id, dotIds, outlineIds) {
    const rendered = layerState.renderedKeys.get(id);
    if (!rendered) return;
    dotIds.push(id);
    outlineIds.push(...rendered.outlineIds);
    layerState.renderedKeys.delete(id);
  }

  /**
   * The records that get drawn this paint: the nearest `MAX_RENDERED`, plus the
   * selected one beyond the cap: Context navigation walks the whole cohort, and
   * every item must stay selectable.
   * @returns {Array<object>} Records to render this paint.
   */

  function renderableRecords() {
    const rendered = layerState.records
      .filter((r) => !r.pointOnly)
      .slice(0, MAX_RENDERED);
    if (!layerState.selectedId) return rendered;
    if (rendered.some((record) => record.id === layerState.selectedId))
      return rendered;
    const selected = layerState.recordById.get(layerState.selectedId);
    return selected ? [...rendered, selected] : rendered;
  }

  function renderRecords({ claimSelection = false } = {}) {
    // Context navigation can select another layer without a canvas click.
    // A delayed floor/data repaint must not steal that newer selection back.
    const selectedContext = getSelectedEntityContext();
    if (
      !claimSelection &&
      layerState.selectedId &&
      (!selectedContext || selectedContext.id !== layerState.selectedId)
    ) {
      layerState.selectedId = null;
    }
    let migratedSelection = false;
    if (
      layerState.selectedId &&
      !layerState.recordById.has(layerState.selectedId)
    ) {
      const replacement = layerState.records.find((record) =>
        record.aliasIds?.includes(layerState.selectedId),
      );
      if (replacement) {
        layerState.selectedId = replacement.id;
        migratedSelection = true;
      }
    }
    releaseRetained();
    // Post-moveEnd debounced fetches commit after the camera settles; the
    // rebuilt markers need one frame in idle mode.
    governorRequestRender('installations-render');
    const records = renderableRecords();
    const keys = new Map(
      records.map((record) => [record.id, renderKey(record)]),
    );
    const removedDots = [];
    const removedOutlines = [];
    for (const [id, rendered] of [...layerState.renderedKeys])
      if (keys.get(id) !== rendered.key)
        removeRecordItems(id, removedDots, removedOutlines);
    const dots = [];
    const outlines = [];
    for (const record of records) {
      const surfaceHeightM = installationSurfaceHeightM(record);
      // Whether its floor cell is read: its dot waits for it.
      const grounded = Number.isFinite(
        cachedGroundFloor(record.latitude, record.longitude),
      );
      const selectedRecord = record.id === layerState.selectedId;
      const retained = layerState.renderedKeys.get(record.id);
      if (retained) {
        // Same geometry: update the marker in place (selection, floor height).
        let changed = false;
        if (retained.grounded !== grounded) {
          retained.grounded = grounded;
          changed = true;
        }
        if (retained.heightM !== surfaceHeightM) {
          retained.heightM = surfaceHeightM;
          const displayPosition = fromDegrees(
            record.longitude,
            record.latitude,
            surfaceHeightM,
          );
          entityRecord(retained.carrier).displayPosition = () =>
            displayPosition;
          changed = true;
        }
        if (retained.selected !== selectedRecord) {
          retained.selected = selectedRecord;
          changed = true;
        }
        if (changed) dots.push(dotItem(record, retained));
        continue;
      }
      const displayPosition = fromDegrees(
        record.longitude,
        record.latitude,
        surfaceHeightM,
      );
      // What the dot's pick carries and the shared selection, the tracked
      // card and a follow read this site through.
      const carrier = { id: record.id, installationId: record.id };
      const rendered = {
        key: keys.get(record.id),
        outlineIds: [],
        carrier,
        heightM: surfaceHeightM,
        grounded,
        selected: selectedRecord,
      };
      layerState.renderedKeys.set(record.id, rendered);
      dots.push(dotItem(record, rendered));
      const outlineColor = badgeAccent
        ? hexColor(badgeAccent, 0.85)
        : colorFor(record, 0.85);
      const outlineMeta = { installationId: record.id };
      const lines = outlinesOf(record);
      for (let i = 0; i < lines.length; i++) {
        const id = `${record.id}:outline:${i}`;
        outlines.push({
          id,
          positions: lines[i].map(([lon, lat]) => fromDegrees(lon, lat)),
          widthPx: 2,
          mode: 'draped',
          clampTo: 'both',
          style: { kind: 'solid', color: outlineColor },
          meta: outlineMeta,
        });
        rendered.outlineIds.push(id);
      }
      entityRecord(carrier).trackedId = `installations:${record.id}`;
      entityRecord(carrier).displayPosition = () => displayPosition;
      entityRecord(carrier).labelModel = labelModelFor(record);
      registerEntityContext(carrier, {
        id: record.id,
        layerId: LAYER_ID,
        layerName:
          record.kind === 'place_candidate'
            ? 'Military Site Search Candidates'
            : 'Mapped Military Installations',
        source: installationSourceLabel(record),
        label: record.name,
        latitude: record.latitude,
        longitude: record.longitude,
        properties: {
          class: record.class,
          memberNames: record.memberNames || [],
          // For the Contacts heading, in the UI language.
          localNames: record.localNames || null,
          originalName: record.originalName || null,
          primaryType: record.primaryType || null,
          placeTypes: Array.isArray(record.placeTypes) ? record.placeTypes : [],
          validation: record.validation,
          retrievedAt: record.retrievedAt,
        },
      });
    }
    const sets = layerState.sets;
    if (removedDots.length) sets.dots.remove(removedDots);
    if (removedOutlines.length) sets.outlines.remove(removedOutlines);
    if (dots.length) sets.dots.upsert(dots);
    if (outlines.length) sets.outlines.upsert(outlines);
    syncSelectedDot();
    const selected = layerState.selectedId
      ? layerState.renderedKeys.get(layerState.selectedId)
      : null;
    if (selected && (claimSelection || migratedSelection))
      selectEntityContext(selected.carrier);
    else if (!selected) layerState.selectedId = null;
    // Re-register rebuilt geometry and migrate aliases before pruning old context.
    removeEntityContextsForLayer(LAYER_ID, { retainIds: new Set(keys.keys()) });
    parts.namedMarkers?.sync(layerState.records);
    syncSelectedGeometry();
    syncSelectionFill();
  }

  /**
   * Second paint for floors that missed the bounded pre-render deadline.
   *
   * `resolveGroundFloorCellsBounded` gives up after FLOOR_RESOLVE_DEADLINE_MS so
   * a cold DEM can never hold the dots hostage — but the resolve keeps running
   * and lands seconds later, and without this the records it covers stay pinned
   * at ellipsoid height 0, under the 3D tiles.
   *
   * This is the render -> warm -> re-render chain FIRMS already uses, with one
   * difference the installations path forces: the trigger is whether a cell that
   * was COLD AT PAINT TIME is warm now, not whether this particular batch warmed
   * it. The bounded resolve above is still running against the same cells, so
   * asking "did MY batch warm anything" would answer false exactly when the other
   * resolve won the race — the common case. Still terminating: a set that is
   * wholly cold afterwards re-renders zero times and the next camera-driven load
   * retries.
   * @param {Array<object>} records Records just rendered.
   * @returns {void}
   */

  function warmInstallationFloors(records) {
    const cold = records
      .filter(
        (record) =>
          cachedGroundFloor(record.latitude, record.longitude) == null,
      )
      .map((record) => ({ lat: record.latitude, lon: record.longitude }));
    if (!cold.length) return;
    warmFireAnchorFloors(cold).then(() => {
      if (!layerState.enabled || !layerState.sets) return;
      if (
        !cold.some((point) => cachedGroundFloor(point.lat, point.lon) != null)
      )
        return;
      renderRecords();
    });
  }
  return {
    attach,
    detach,
    setShown,
    ownsSet,
    installationSurfaceHeightM,
    clearSelectionFill,
    syncSelectionFill,
    clearRendered,
    renderableRecords,
    renderRecords,
    warmInstallationFloors,
  };
}
