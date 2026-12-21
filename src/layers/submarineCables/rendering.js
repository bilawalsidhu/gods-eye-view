import { claimSelection, releaseSelection } from '../../data/clickSelect.js';
import {
  fromDegrees,
  fromRadians,
  fromRadiansInto,
  toLonLatH,
} from '../../geo/ellipsoid.js';
import { horizonFrom } from '../../geo/horizon.js';
import { densifyRhumb } from '../../geo/rhumb.js';
import { distance, toRadians } from '../../geo/vector.js';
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
  updateCableReferenceStem,
  selectCableReferenceLabelWinners,
  cableReferencePriority,
} from './overlay.js';
import { featureLabel, featureReference, geometryParts } from './geometry.js';
import { cableNodeImage, cablePinImage } from './pin.js';
import {
  BASE_CABLE_COLOR,
  BASE_LANDING_COLOR,
  CABLE_GROUND_FALLBACK_COOLDOWN_MS,
  CABLE_GROUND_MAX_ALTITUDE_M,
  CABLE_GROUND_MAX_BATCH,
  CABLE_LAYER_ID,
  CABLE_LINE_GRANULARITY_M,
  CABLE_NODE_COLOR,
  CABLE_NODE_DISPLAY_RANGE,
  CABLE_NODE_FADE_BY_DISTANCE,
  CABLE_NODE_SCALE_BY_DISTANCE,
  CABLE_NODE_SIZE_PX,
  CABLE_PIN_SIZES,
} from './policy.js';

const CABLE_RGBA = cssColor(BASE_CABLE_COLOR);
const LANDING_RGBA = cssColor(BASE_LANDING_COLOR);
const NODE_RGBA = cssColor(CABLE_NODE_COLOR);

/**
 * The layer's draw sets start with this; each layer has its own
 * (`submarine-cables:1:lines`, …), so several can share a renderer. Picks
 * name them as `Hit.set`.
 */
const CABLE_SET_PREFIX = 'submarine-cables';
let layers = 0;

const BLACK_OUTLINE = [0, 0, 0, 0.65];

/** A polygon's edges are placed along rhumb lines a degree apart at most. */
const POLYGON_GRANULARITY_M = (6378137 * Math.PI) / 180;

/** A feature's CSS colour property, or null when absent or unreadable. */
const propColor = (value) =>
  value === undefined || value === null ? null : cssColor(String(value));

/** Whether a GeoJSON property is set, as the GeoJSON loader asked. */
const given = (value) => value !== undefined && value !== null;

/**
 * A cable is drawn as a thin line in its own colour, as cable maps draw them;
 * a click finds it within `CABLE_CLICK_WINDOW_PX` (interaction.js).
 */
const CABLE_WIDTH_PX = 2;

/**
 * How a line draws. A cable with a reference takes the cable's own colour
 * (or the base colour) and one width, whatever the feature asks; every other
 * line keeps the GeoJSON styling it always had: the source's colour,
 * overridable by the feature's simplestyle `stroke`, `stroke-opacity` and
 * `stroke-width`, draped on every surface.
 */
function lineStyle(props, cable, styled, baseColor) {
  if (cable && styled) {
    const color = propColor(props.color) ?? baseColor;
    return {
      widthPx: CABLE_WIDTH_PX,
      style: { kind: 'solid', color: withAlpha(color, 0.92) },
    };
  }
  return {
    widthPx: props['stroke-width'] ?? 2,
    clampTo: 'both',
    style: { kind: 'solid', color: strokeColor(props, cable, baseColor) },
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

const scratchPoint = { x: 0, y: 0, z: 0 };

/**
 * A path's points along rhumb lines as ECEF x, y, z triples in one array,
 * the way GeoJSON drew them: a cable line held as numbers, not a point
 * object each.
 */
function rhumbPositions(coordinates, granularity = CABLE_LINE_GRANULARITY_M) {
  const points = [];
  for (const coordinate of coordinates ?? []) {
    const point = lonLat(coordinate);
    if (point) points.push(point);
  }
  const dense = densifyRhumb(points, granularity);
  const flat = new Float64Array(dense.length * 3);
  for (let i = 0; i < dense.length; i++) {
    fromRadiansInto(dense[i].lon, dense[i].lat, 0, scratchPoint);
    flat[i * 3] = scratchPoint.x;
    flat[i * 3 + 1] = scratchPoint.y;
    flat[i * 3 + 2] = scratchPoint.z;
  }
  return flat;
}

/** A path's points along rhumb lines, as ECEF, the way GeoJSON drew them. */
function rhumbPath(coordinates, granularity = CABLE_LINE_GRANULARITY_M) {
  const points = [];
  for (const coordinate of coordinates ?? []) {
    const point = lonLat(coordinate);
    if (point) points.push(point);
  }
  return densifyRhumb(points, granularity).map((p) =>
    fromRadians(p.lon, p.lat),
  );
}

export function createRendering({ state, terrain = null }) {
  /** Cancel all in-flight close-up terrain height requests. */
  function cancelGroundRequests({ bumpGeneration = false } = {}) {
    if (bumpGeneration) state._groundGeneration++;
    for (const controller of state._groundControllers) {
      controller.abort();
    }
    state._groundControllers.clear();
    for (const entry of state._landingPins) {
      entry.groundAsked = false;
      entry.groundController = null;
    }
  }
  /** Make the layer's draw sets on the viewer's renderer (once). */
  function attach(viewer) {
    if (state._sets || !viewer) return;
    const draw = drawOf(viewer);
    const prefix = `${CABLE_SET_PREFIX}:${++layers}`;
    const show = state._enabled;
    state._sets = {
      // Cables lie on the ellipsoid (about sea level), drawn over the
      // terrain and 3D tiles and never into them, and hidden past the
      // horizon (`overlay`).
      lines: draw.lines({
        id: `${prefix}:lines`,
        clampTo: 'overlay',
        show,
      }),
      fills: draw.shapes({ id: `${prefix}:fills`, clampTo: 'both', show }),
      // Pins stand on the ellipsoid (about sea level), drawn over the
      // surface (`disableDepthTest`), so they cull past the horizon each
      // frame.
      pins: draw.icons({
        id: `${prefix}:pins`,
        clampTo: 'both',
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
  }

  /** Dispose the draw sets (destroy); `attach` makes new ones. */
  function detach() {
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
    cancelGroundRequests({ bumpGeneration: true });
    state._referenceRecords = [];
    state._surfaceItems = [];
    state._landingPins = [];
    state._referenceLabelCount = 0;
    state._publishScratch.length = 0;
    state._loaded = false;
    state._referenceSweepGate.reset();
    if (!state._sets) return;
    if (clearSets) for (const set of Object.values(state._sets)) set.clear();
    for (const picks of state._picks.values()) picks.clear();
  }

  function updateVisibility() {
    if (!state._sets) return;
    for (const set of Object.values(state._sets)) set.show = state._enabled;
  }

  /**
   * The items one source's features draw, by set: lines, fills and pins,
   * each culled by its feature's reference, and a reference stem and point
   * per feature. `kind` is `cable` or `landing-point`.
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
      const info = reference && {
        kind,
        reference,
        label,
        featureId: feature?.id || feature?.properties?.id || null,
      };
      const base = reference && fromDegrees(reference.lon, reference.lat, 0);
      const keep = (set, item) => {
        if (!reference) return;
        out.picks[set].set(item.id, info);
        // Areas hide with their reference past the horizon; lines drop
        // what is past it as they draw.
        if (set === 'fills') out.surface.push({ item, base });
      };
      const props = feature?.properties || {};
      const parts = geometryParts(feature.geometry);
      const key = `${kind}:${index}`;
      const featurePins = [];
      parts.lines.forEach((coordinates, part) => {
        const positions = rhumbPositions(coordinates);
        if (positions.length < 6) return;
        const item = {
          id: `${key}:line:${part}`,
          positions,
          mode: 'draped',
          ...lineStyle(props, cable, Boolean(reference), baseColor),
          show: true,
        };
        out.lines.push(item);
        keep('lines', item);
      });
      parts.polygons.forEach((rings, part) => {
        const fill = polygonFill(props, cable, baseColor);
        // Polygons with heights stand at them, outlined, as the GeoJSON
        // loader drew them; flat ones lie on the surface, edges along
        // rhumb lines.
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
                // WebGL draws the loader's outline one pixel wide.
                outline: strokeColor(props, cable, baseColor),
                outlineWidth: 1,
                // The loader's entities drew a raised polygon lit by the sun.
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
        const lon = Number(coordinate[0]);
        const lat = Number(coordinate[1]);
        const customColor =
          given(props['marker-color']) && cssColor(props['marker-color']);
        const explicitSize = CABLE_PIN_SIZES[props['marker-size']];
        const raised =
          coordinate.length > 2 && Number.isFinite(Number(coordinate[2]));
        const pos = {
          lon,
          lat,
          height: raised ? Number(coordinate[2]) : 0,
        };
        // Unraised coastal landing nodes start at sea level (`height: 'absolute'`,
        // zero terrain reads on initial load), stay hidden past 2,000 km orbit,
        // and fade smoothly into luminous blue-cyan glow dots on approach.
        // Explicit `marker-size` GeoJSON points preserve the pin builder path.
        const item = explicitSize
          ? {
              id: `${key}:pin:${part}`,
              pos,
              height: 'absolute',
              ...(raised ? {} : { disableDepthTest: Infinity }),
              image: cablePinImage(customColor || baseColor, explicitSize),
              size: [explicitSize, explicitSize],
              anchor: 'bottom',
            }
          : {
              id: `${key}:pin:${part}`,
              pos,
              height: 'absolute',
              ...(raised ? {} : { disableDepthTest: Infinity }),
              image: nodeSprite,
              color: withAlpha(
                customColor || (cable ? baseColor : NODE_RGBA),
                0.96,
              ),
              size: [CABLE_NODE_SIZE_PX, CABLE_NODE_SIZE_PX],
              anchor: 'center',
              scaleByDistance: CABLE_NODE_SCALE_BY_DISTANCE,
              fadeByDistance: CABLE_NODE_FADE_BY_DISTANCE,
              displayRange: CABLE_NODE_DISPLAY_RANGE,
            };
        out.pins.push(item);
        keep('pins', item);
        if (!cable && !raised) {
          featurePins.push({
            item,
            lon,
            lat,
            featureId: info?.featureId ?? null,
            base: fromDegrees(lon, lat, 0),
            record: null,
            ground: null,
            groundAsked: false,
            groundController: null,
            resolvedHeightM: 0,
            retryAt: -Infinity,
          });
        }
      });
      let refRecord = null;
      if (reference) {
        refRecord = addReference(out, {
          reference,
          label,
          kind,
          color: baseColor,
          info,
          base,
        });
      }
      for (const pinEntry of featurePins) {
        pinEntry.record = refRecord;
        out.landingPins.push(pinEntry);
      }
    });
  }

  function addReference(out, { reference, label, kind, color, info, base }) {
    const cable = kind === 'cable';
    const tip = fromDegrees(reference.lon, reference.lat, 2500);
    const id = `${kind}-reference-${out.references.length}-${info.featureId || 'feature'}`;
    const record = {
      id,
      base,
      baseHeightM: 0,
      // Moved in place: the overlay entry anchors to this object.
      tip,
      reference,
      kind,
      featureId: info.featureId,
      label: clampLabel(label),
      visible: true,
      distanceM: Infinity,
      entry: null,
      stem: {
        id,
        positions: [base, { ...tip }],
        widthPx: cable ? 2 : 2.4,
        mode: '3d',
        style: {
          kind: 'solid',
          color: withAlpha(color, cable ? 0.58 : 0.68),
        },
        show: true,
      },
      point: {
        id,
        pos: { ...tip },
        pixelSize: cable ? 7 : 8,
        color: withAlpha(color, cable ? 0.84 : 0.94),
        outlineColor: BLACK_OUTLINE,
        outlineWidth: 1,
        show: true,
      },
    };
    record.entry = createCableOverlayEntry(record);
    out.references.push(record);
    out.picks.stems.set(id, info);
    out.picks.references.set(id, info);
    return record;
  }

  /**
   * Draw both sources' features, replacing what was drawn. Items start
   * culled for the camera as it is, so the first sweep has nothing to redo.
   * Landing pins go in one instant sea-level batch with zero terrain reads.
   */
  function drawFeatures(cableFeatures, landingFeatures) {
    cancelGroundRequests({ bumpGeneration: true });
    // Redrawn features are new records: a card from before puts itself away.
    select(null);
    const out = {
      lines: [],
      fills: [],
      pins: [],
      landingPins: [],
      references: [],
      surface: [],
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
    state._landingPins = out.landingPins;
    sweep({ draw: false, ground: false });
    if (!state._sets) return;
    const sets = state._sets;
    for (const [name, picks] of Object.entries(out.picks)) {
      const map = state._picks.get(sets[name].id);
      map.clear();
      for (const [id, info] of picks) map.set(id, info);
    }
    sets.lines.set(out.lines);
    sets.fills.set(out.fills);
    // Pins with no ground to read go in at once.
    sets.pins.set(out.pins);
    sets.stems.set(out.references.map((record) => record.stem));
    sets.references.set(out.references.map((record) => record.point));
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

  /**
   * Current ECEF anchor for a cable or landing-point reference: uses the
   * landing station's resolved real terrain elevation when known (or warm in
   * the terrain cache), otherwise sea level (`0 m`) so clicks never wait.
   */
  function referenceAnchor(info) {
    const { lon, lat } = info.reference;
    if (info.kind === 'landing-point') {
      if (info.featureId != null) {
        for (const entry of state._landingPins) {
          if (
            entry.featureId === info.featureId &&
            entry.ground === 'reearth'
          ) {
            return fromDegrees(lon, lat, entry.resolvedHeightM);
          }
        }
      }
      if (typeof terrain?.cachedRealEllipsoidalGround === 'function') {
        const cached = terrain.cachedRealEllipsoidalGround(lat, lon);
        if (Number.isFinite(cached)) return fromDegrees(lon, lat, cached);
      }
    }
    return fromDegrees(lon, lat, 0);
  }

  /**
   * Resolve real ellipsoidal terrain heights asynchronously for the prioritized
   * close-up landing-station cohort. Strictly off the initial load path: runs
   * only for a selected landing station or visible stations while camera
   * altitude is below `CABLE_GROUND_MAX_ALTITUDE_M` (50 km), capped at
   * `CABLE_GROUND_MAX_BATCH` (32). Real `'reearth'` results update the pin dot,
   * stem base, and selected `"LANDING POINT"` card anchor together; geoid-only
   * or stale results are ignored cleanly.
   */
  async function resolveLandingPins(asking, generation) {
    const controller = new AbortController();
    state._groundControllers.add(controller);
    for (const entry of asking) {
      entry.groundAsked = true;
      entry.groundController = controller;
    }
    let grounds = null;
    try {
      grounds = await terrain.resolveEllipsoidalGround(
        asking.map((entry) => ({ lat: entry.lat, lon: entry.lon })),
        { signal: controller.signal },
      );
    } catch {
      grounds = null;
    } finally {
      state._groundControllers.delete(controller);
      for (const entry of asking) {
        if (entry.groundController === controller) {
          entry.groundAsked = false;
          entry.groundController = null;
        }
      }
    }
    if (
      controller.signal.aborted ||
      generation !== state._groundGeneration ||
      !state._enabled ||
      !state._loaded ||
      !state._sets ||
      !state._viewer ||
      !Array.isArray(grounds)
    ) {
      return;
    }
    const pose = cameraOf(state._viewer).pose();
    const cameraPos = pose?.position;
    if (!cameraPos) return;
    const liveEyeHeightM = Math.max(0, toLonLatH(cameraPos).height);
    const liveClose = liveEyeHeightM < CABLE_GROUND_MAX_ALTITUDE_M;
    const liveSelectedId =
      state._selected?.kind === 'landing-point'
        ? state._selected.featureId
        : null;
    const horizon = horizonFrom(cameraPos);
    const canvasHeight = canvasOf(state._viewer)?.clientHeight || 1080;
    const fov =
      pose.aspectRatio > 1
        ? 2 * Math.atan(Math.tan(pose.fovy / 2) * pose.aspectRatio)
        : pose.fovy;

    const now = state._sweepClock();
    const movedPins = [];
    const movedStems = [];
    const movedPoints = [];
    const updatedRecords = new Set();
    let selectedUpdated = false;

    for (let i = 0; i < asking.length; i++) {
      const entry = asking[i];
      const result = grounds[i];
      const isSelected =
        liveSelectedId != null && entry.featureId === liveSelectedId;
      // Discard stale close-cohort results if the camera moved back out of range.
      if (!isSelected && (!liveClose || !horizon.isPointVisible(entry.base))) {
        continue;
      }
      // Retain original ellipsoid height on geoid-only or unavailable responses.
      if (result?.source !== 'reearth' || !Number.isFinite(result.ellipsoid)) {
        entry.retryAt = now + CABLE_GROUND_FALLBACK_COOLDOWN_MS;
        continue;
      }
      const heightM = result.ellipsoid;
      entry.ground = 'reearth';
      entry.resolvedHeightM = heightM;
      entry.retryAt = -Infinity;
      entry.item.pos = { lon: entry.lon, lat: entry.lat, height: heightM };
      entry.base = fromDegrees(entry.lon, entry.lat, heightM);
      movedPins.push(entry.item);

      const rec = entry.record;
      if (rec && !updatedRecords.has(rec)) {
        updatedRecords.add(rec);
        rec.baseHeightM = heightM;
        rec.base = fromDegrees(rec.reference.lon, rec.reference.lat, heightM);
        if (rec.visible) {
          updateCableReferenceStem(rec, cameraPos, canvasHeight, fov);
        }
        rec.stem.positions = [rec.base, { ...rec.tip }];
        rec.point.pos = { ...rec.tip };
        movedStems.push(rec.stem);
        movedPoints.push(rec.point);
      }

      if (isSelected && !selectedUpdated && state._selected?.card?.position) {
        selectedUpdated = true;
        const anchor = fromDegrees(entry.lon, entry.lat, heightM);
        Object.assign(state._selected.card.position, anchor);
      }
    }

    if (!movedPins.length) return;
    state._sets.pins.upsert(movedPins);
    if (movedStems.length) state._sets.stems.upsert(movedStems);
    if (movedPoints.length) state._sets.references.upsert(movedPoints);
    if (selectedUpdated) {
      resetPublishSignature();
      updateReferenceVisibility();
    }
    findFrame(state._viewer)?.requestRender('submarine-cables-ground');
  }

  /**
   * Select up to `CABLE_GROUND_MAX_BATCH` ungrounded coastal landing stations
   * to resolve asynchronously (selected landing first, then nearest visible
   * stations while camera altitude is `< CABLE_GROUND_MAX_ALTITUDE_M`).
   */
  function scheduleGroundAnchoring(cameraPos, horizon) {
    if (
      !terrain?.resolveEllipsoidalGround ||
      !state._enabled ||
      !state._loaded ||
      !state._landingPins.length
    ) {
      return;
    }
    const eyeHeightM = Math.max(0, toLonLatH(cameraPos).height);
    const close = eyeHeightM < CABLE_GROUND_MAX_ALTITUDE_M;
    const selectedFeatureId =
      state._selected?.kind === 'landing-point'
        ? state._selected.featureId
        : null;
    if (!close && selectedFeatureId == null) {
      if (state._groundControllers.size) cancelGroundRequests();
      return;
    }
    const now = state._sweepClock();
    const asking = [];
    const seen = new Set();

    // 1. Prioritize the currently selected landing station first.
    if (selectedFeatureId != null) {
      for (const entry of state._landingPins) {
        if (
          entry.featureId === selectedFeatureId &&
          entry.ground !== 'reearth' &&
          !entry.groundAsked &&
          now >= entry.retryAt
        ) {
          asking.push(entry);
          seen.add(entry);
        }
      }
    }

    // 2. Then fill remaining slots with nearest visible close-up stations.
    if (close && asking.length < CABLE_GROUND_MAX_BATCH) {
      const nearby = [];
      for (const entry of state._landingPins) {
        if (
          seen.has(entry) ||
          entry.ground === 'reearth' ||
          entry.groundAsked ||
          now < entry.retryAt
        ) {
          continue;
        }
        if (!horizon.isPointVisible(entry.base)) continue;
        nearby.push({ entry, distanceM: distance(cameraPos, entry.base) });
      }
      nearby.sort(
        (a, b) =>
          a.distanceM - b.distanceM ||
          String(a.entry.item.id).localeCompare(String(b.entry.item.id)),
      );
      const remaining = CABLE_GROUND_MAX_BATCH - asking.length;
      for (let i = 0; i < Math.min(remaining, nearby.length); i++) {
        asking.push(nearby[i].entry);
      }
    }

    if (!asking.length) return;
    void resolveLandingPins(asking, state._groundGeneration);
  }

  /**
   * One sweep: cull references and surface items by whether their
   * reference is past the horizon, re-size visible stems, and redraw only
   * what changed (`draw: false` changes the items without drawing them).
   * Returns false when there is no camera to sweep from.
   */
  function sweep({ draw = true, ground = draw } = {}) {
    const viewer = state._viewer;
    if (!viewer) return false;
    const pose = cameraOf(viewer).pose();
    const cameraPos = pose?.position;
    if (!cameraPos) return false;
    const canvasHeight = canvasOf(viewer)?.clientHeight || 1080;
    // The field of view along the canvas's longer side.
    const fov =
      pose.aspectRatio > 1
        ? 2 * Math.atan(Math.tan(pose.fovy / 2) * pose.aspectRatio)
        : pose.fovy;
    const horizon = horizonFrom(cameraPos);
    const stems = [];
    const points = [];
    for (const record of state._referenceRecords) {
      const visible = horizon.isPointVisible(record.base);
      const flipped = record.visible !== visible;
      record.visible = visible;
      record.distanceM = distance(cameraPos, record.base);
      // Hidden stems keep their last geometry; this same sweep refreshes them
      // in the pass where they turn visible again.
      const moved =
        visible &&
        updateCableReferenceStem(record, cameraPos, canvasHeight, fov);
      if (!flipped && !moved) continue;
      record.stem.positions = [record.base, { ...record.tip }];
      record.stem.show = visible;
      record.point.pos = { ...record.tip };
      record.point.show = visible;
      stems.push(record.stem);
      points.push(record.point);
    }
    const fills = [];
    for (const entry of state._surfaceItems) {
      const visible = horizon.isPointVisible(entry.base);
      if (entry.item.show === visible) continue;
      entry.item.show = visible;
      fills.push(entry.item);
    }
    if (draw && state._sets) {
      if (stems.length) state._sets.stems.upsert(stems);
      if (points.length) state._sets.references.upsert(points);
      if (fills.length) state._sets.fills.upsert(fills);
    }
    if (ground) scheduleGroundAnchoring(cameraPos, horizon);
    return true;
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

  /** The reference record of the selected cable or landing point, or null. */
  function selectedRecord() {
    const selected = state._selected;
    if (!selected) return null;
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
    state._selected =
      info?.featureId != null && position
        ? {
            kind: info.kind,
            featureId: info.featureId,
            card: createCableNameCard({
              id: `${info.kind}:${info.featureId}:${++selections}`,
              kind: info.kind,
              label: clampLabel(info.label),
              position,
            }),
          }
        : null;
    // The one map selection: naming a cable makes every other layer let its
    // selected thing go; putting the card away lets the cable's go.
    if (state._selected)
      claimSelection(CABLE_LAYER_ID, selectionId(state._selected));
    else if (previous) releaseSelection(CABLE_LAYER_ID, selectionId(previous));
    // The card may move along the same cable: publish it whatever the ids.
    resetPublishSignature();
    updateReferenceVisibility();
  }
  /**
   * What the selection is named by: the selected item's record id
   * (records.js), `cable:<id>` or `landing:<id>`, the id Nearby and search
   * know it by.
   */
  function selectionId({ kind, featureId }) {
    return `${kind === 'landing-point' ? 'landing' : 'cable'}:${featureId}`;
  }
  return {
    attach,
    detach,
    resetPublishSignature,
    releaseDrawing,
    updateVisibility,
    drawFeatures,
    onSurface,
    pickInfo,
    referenceAnchor,
    select,
    updateReferenceVisibility,
  };
}
