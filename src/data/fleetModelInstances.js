import { selectModelEligible } from './modelEligibility.js';
import {
  cssMetersPerPixel,
  iconDissolveReverse,
  iconModelHandoffThresholds,
  iconModelMatchMinPixelSize,
  iconNearFarScale,
  iconTrueSizePx,
  MODEL_DISSOLVE_MS,
} from './iconTrueSize.js';
import {
  FLEET_HEADING_OFFSET_DEG,
  fleetAxisScale,
  fleetColor,
  fleetModelTilt,
} from './fleetModelDraw.js';
import { AIRCRAFT_ENVIRONMENT_MAP_OPTIONS } from './aircraftModelLighting.js';
import { fleetModelSet, fleetPartTable } from './fleetModels.js';
import { findCamera, findDraw, rendererOf } from '../render/rendererOf.js';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import {
  horizonFrom,
  liftedForHorizon,
  liftedForHorizonInto,
} from '../geo/horizon.js';
import {
  distanceSquared,
  dot,
  RADIANS_PER_DEGREE,
  sub,
  vec,
} from '../geo/vector.js';

/**
 * Models of the procedural fleet set (`fleetModels.js`) drawn through the
 * renderer's draw port, and the icon-to-model handoff the Vessels, Transit
 * and Rail layers share.
 */

export {
  FLEET_HEADING_OFFSET_DEG,
  fleetAxisScale,
  fleetColor,
  fleetModelTilt,
} from './fleetModelDraw.js';

/** How long (ms) a model whose load failed waits before it loads again. */
const RETRY_MS = 5000;

/** A white tint: what a model under the NVG/FLIR styles draws with. */
const WHITE = Object.freeze([1, 1, 1, 1]);

/**
 * Whether `point` is inside the eye's view cone (`pose`), with `slack` metres
 * of margin (at least half the vehicle's length so large hulls stay in view
 * while their centre passes the viewport edge).
 * @param {object} pose The camera port's pose.
 * @param {{x:number,y:number,z:number}} point
 * @param {number} [slack=1]
 * @returns {boolean}
 */
function inView(pose, point, slack = 1) {
  const v = sub(point, pose.position);
  const depth = dot(v, pose.direction);
  if (depth < -slack) return false;
  const tanY = Math.tan(pose.fovy / 2);
  const tanX = tanY * pose.aspectRatio;
  return (
    Math.abs(dot(v, pose.right)) <= Math.max(0, depth) * tanX + slack &&
    Math.abs(dot(v, pose.up)) <= Math.max(0, depth) * tanY + slack
  );
}

/** Two colours as `fleetColor` gives them, alike (arrays element by element). */
function sameColor(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
    return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Maximum pre-warmed hidden instances admitted ahead of `addPx`. */
const PREWARM_CAP = 8;
/** Maximum distinct fleet model types warmed up in view at once. */
const WARMUP_TYPE_CAP = 8;

/** Quantize handoff `minPixelSize` to 0.25 px (preserving exact 0 at deep zoom). */
const quantizeMinPx = (px) => (px > 0 ? Math.round(px * 4) / 4 : 0);

let instances = 0;

/**
 * 3D models for one layer's vehicles under the DISPLAY rail's 3D toggle (the
 * Flights layer's `models3d`/`models3dMode`), on the same rules the aircraft
 * layers follow: models only below the camera altitude ceiling, for the
 * nearest `cap` vehicles in the add/keep band, on-screen first. A vehicle's
 * icon stays the visual until its model is loaded and placed; the layer reads
 * `modelOwnsVisual` back from each item and hides that icon.
 *
 * The models are one `models` set of the viewer's draw port, built from the
 * fleet set's bytes loaded up front (`gltf`), so none is fetched
 * mid-session. Without a draw port that draws models the layer stays icons.
 *
 * Each frame the layer passes its vehicles as items:
 * `{position, headingDeg, spec, tint, pickId, show, groundLiftM}`,
 * `position` the ECEF point the model's origin stands on (the waterline,
 * the road or rail top; the spec's `elevationM` is added here),
 * `groundLiftM` any lift the layer's icon carries above that point (taken
 * off again), `tint` the route colour a tinted model paints where its
 * `_TINT` attribute marks it (a CSS colour or `[r, g, b, a]`, or null),
 * `pickId` what a pick on the model hands back (the item's `meta`), `show`
 * false to keep it hidden.
 *
 * Under the luminance-mapped NVG/FLIR styles (`irBoost`) models draw unlit
 * flat white, as aircraft models do. With `waterline`, each model is clipped
 * at its origin's horizontal plane and only the part above it is drawn: a
 * ship's hull below the waterline would otherwise show through a plain
 * globe, which models are not depth-tested against.
 * @param {object} options
 * @param {object} options.viewer The scene host.
 * @param {() => object|null} [options.display] `{models3d, models3dMode,
 *   irBoost}`.
 * @param {object} options.policy `{altitudeCeilingM, cap, capAll, addM,
 *   keepM, intervalMs}`: both 3D modes share the add/keep radii and differ
 *   by their caps. Models are drawn at their true size.
 * @param {(url: string) => string} [options.resolveAsset]
 * @param {boolean} [options.waterline] Clip each model at its waterline.
 * @param {(item: object, table: object) => object|undefined} [options.partState]
 *   The moving parts a vehicle's model is posed with (`ModelItem.parts`),
 *   from its item and its model's part table (`modelPartDrivers.js`); asked
 *   only for a model that has a part table.
 * @param {() => ((lon: number, lat: number) => ({heightM: number,
 *   slope: {east: number, north: number}}|null))|null} [options.seaSurface]
 *   A moving sea surface the models float on, asked once a frame: for each
 *   model, the surface's height above the model's point (metres) and its
 *   slope (rise per metre east and north) at its longitude and latitude, or
 *   null where the sea is flat. Each model is raised by that height and
 *   tilted to lie on that slope (`fleetModelTilt`); without one, where it
 *   answers null, or for a spec flagged `grounded` (a structure on the
 *   seabed), models stand level on their point.
 * @param {object} [options.draw] Stands in for the viewer's draw port (tests).
 * @returns {object}
 */
export function createFleetModelLayer({
  viewer,
  display = () => null,
  policy,
  waterline = false,
  resolveAsset = (url) => url,
  partState = null,
  seaSurface = null,
  draw,
}) {
  const port = draw ?? findDraw(viewer);
  const instanceId = ++instances;
  const set =
    typeof port?.models === 'function'
      ? port.models({ id: `fleet-models:${instanceId}` })
      : null;
  const warmupSet =
    typeof port?.models === 'function'
      ? port.models({ id: `fleet-warmup:${instanceId}`, pickable: false })
      : null;
  /** @type {Map<string, object>} id -> admitted model */
  const models = new Map();
  /** Pre-warmed hidden contact ids (`prewarmPx <= truePx < addPx`): not active until `addPx`. */
  const prewarmModels = new Set();
  /** Per-type hidden warm-up model names currently held in `warmupSet`. */
  const warmedTypes = new Set();
  /** Active enter dissolves (`1 -> 0` on icon over opaque model): id -> {startedAtMs, durationMs, direction}. */
  const dissolvingOut = new Map();
  /** Models held alive during zoom-out while their icon dissolves back in (`0 -> 1`). */
  const exitingModels = new Map();
  let destroyed = false;
  let lastEligibilityAt = -Infinity;
  let eligible = new Set();
  let settling = 0;

  const canTrueSize = () =>
    rendererOf(viewer)?.capabilities?.has?.('iconTrueSize') === true;
  const offs = set
    ? [
        set.on('ready', (id) => {
          const record = models.get(id);
          if (!record) return;
          record.ready = true;
          record.failedAt = 0;
        }),
        set.on('loadFailed', (id) => {
          const record = models.get(id);
          if (record) record.failedAt = Date.now();
        }),
      ]
    : [];

  function release(id) {
    prewarmModels.delete(id);
    dissolvingOut.delete(id);
    exitingModels.delete(id);
    if (!models.delete(id)) return;
    set?.remove([id]);
  }

  function releaseAll() {
    prewarmModels.clear();
    dissolvingOut.clear();
    exitingModels.clear();
    if (models.size) set?.clear();
    models.clear();
    if (warmedTypes.size) {
      warmedTypes.clear();
      warmupSet?.clear();
    }
  }

  function preferences() {
    return display?.() || null;
  }

  function pose() {
    try {
      return findCamera(viewer)?.pose() ?? null;
    } catch {
      return null;
    }
  }

  function regime(prefs, eye = pose()) {
    if (!set || !prefs?.models3d || !fleetModelSet()) return false;
    const height = eye?.height ?? Infinity;
    return height < policy.altitudeCeilingM;
  }

  function admit(id, item, cap, { prewarm = false } = {}) {
    const fleet = fleetModelSet();
    const gltf = fleet?.bytes?.get(item.spec.model);
    // A model whose GLB did not load draws nothing: the icon stays.
    if (!gltf) return;
    const current = models.get(id);
    if (current && current.specKey === item.spec.key) {
      if (!prewarm && prewarmModels.has(id)) {
        const activeCount = models.size - prewarmModels.size;
        if (activeCount >= cap) return;
        prewarmModels.delete(id);
      }
      return;
    }
    if (current) release(id);
    if (prewarm) {
      if (prewarmModels.size >= PREWARM_CAP) return;
    } else {
      const activeCount = models.size - prewarmModels.size;
      if (activeCount >= cap) return;
    }
    models.set(id, {
      specKey: item.spec.key,
      url: resolveAsset(item.spec.url),
      gltf,
      ready: false,
      failedAt: 0,
      sent: null,
    });
    if (prewarm) prewarmModels.add(id);
  }

  /** Warm up one hidden instance per distinct model type currently in view (<=8). */
  function syncWarmupTypes(items, eye) {
    if (!warmupSet || !canTrueSize()) return;
    const fleet = fleetModelSet();
    if (!fleet?.bytes) return;
    const writes = [];
    for (const item of items.values()) {
      if (warmedTypes.size >= WARMUP_TYPE_CAP) break;
      const modelName = item.spec?.model;
      if (!modelName || warmedTypes.has(modelName)) continue;
      if (!item.position || item.show === false || !inView(eye, item.position))
        continue;
      const gltf = fleet.bytes.get(modelName);
      if (!gltf) continue;
      warmedTypes.add(modelName);
      writes.push({
        id: modelName,
        pos: { x: item.position.x, y: item.position.y, z: item.position.z },
        url: resolveAsset(item.spec.url),
        gltf,
        orientation: { heading: 0, pitch: 0, roll: 0 },
        scale: item.spec.scale,
        environmentMap: AIRCRAFT_ENVIRONMENT_MAP_OPTIONS.enabled,
        shading: 'pbr',
        ...(waterline ? { clip: 'belowOrigin' } : {}),
        show: false,
      });
    }
    if (writes.length) warmupSet.upsert(writes);
  }

  function symPxAt(item, distanceM) {
    const base = item.symPx ?? 22;
    return item.symScaleCurve
      ? base * iconNearFarScale(item.symScaleCurve, distanceM)
      : base;
  }

  function thresholdsFor(item, distanceM) {
    const base = iconModelHandoffThresholds(symPxAt(item, distanceM));
    return {
      prewarmPx: item.prewarmPx ?? base.prewarmPx,
      addPx: item.addPx ?? base.addPx,
      keepPx: item.keepPx ?? base.keepPx,
    };
  }

  function drawingPixelRatio() {
    const renderer = rendererOf(viewer);
    const qualityRatio = renderer?.quality?.get?.()?.pixelRatio;
    if (Number.isFinite(qualityRatio) && qualityRatio > 0) return qualityRatio;
    const canvas = renderer?.canvas;
    if (canvas?.height > 0 && canvas?.clientHeight > 0) {
      return canvas.height / canvas.clientHeight;
    }
    return 1;
  }

  function refreshEligibility(items, prefs, eye) {
    const all = prefs.models3dMode === 'all';
    const cap = all ? policy.capAll : policy.cap;
    const { addM, keepM } = policy;
    const viewportHeight =
      Number(rendererOf(viewer)?.canvas?.clientHeight) || 0;
    const useAngular = canTrueSize() && viewportHeight > 0 && eye.fovy > 0;
    const tanHalfFovy = useAngular ? Math.tan(eye.fovy / 2) : 0;
    const candidates = [];
    const prewarmCandidates = [];
    for (const [id, item] of items) {
      if (!item.position || item.show === false || !item.spec?.url) continue;
      const distanceSq = distanceSquared(eye.position, item.position);
      if (useAngular && item.trueSizeM > 0) {
        const d = Math.sqrt(distanceSq);
        const visible = inView(
          eye,
          item.position,
          Math.max(1, item.trueSizeM * 0.5),
        );
        const mpp = visible
          ? cssMetersPerPixel(eye, item.position, viewportHeight) ||
            (d > 0 ? (2 * d * tanHalfFovy) / viewportHeight : Number.NaN)
          : d > 0
            ? (2 * d * tanHalfFovy) / viewportHeight
            : Number.NaN;
        const truePx = iconTrueSizePx(item.trueSizeM, mpp);
        if (!(truePx > 0)) continue;
        const { prewarmPx, addPx, keepPx } = thresholdsFor(item, d);
        if (truePx < prewarmPx) continue;
        if (truePx >= keepPx) {
          candidates.push([id, truePx >= addPx ? 0 : 2, visible, truePx]);
        }
        if (truePx < addPx && visible) {
          prewarmCandidates.push([id, truePx]);
        }
      } else {
        if (distanceSq > keepM * keepM) continue;
        const metric = useAngular
          ? distanceSq <= addM * addM
            ? 0
            : 2
          : distanceSq;
        candidates.push([id, metric, inView(eye, item.position), -distanceSq]);
      }
    }
    if (useAngular) candidates.sort((a, b) => b[3] - a[3]);
    else candidates.sort((a, b) => a[1] - b[1]);
    eligible = selectModelEligible(candidates, {
      cap,
      addDistSq: useAngular ? 1 : addM * addM,
      isModeled: (id) =>
        models.has(id) && !exitingModels.has(id) && !prewarmModels.has(id),
    });
    prewarmCandidates.sort((a, b) => b[1] - a[1]);
    const wantedPrewarm = new Set();
    for (const [id] of prewarmCandidates) {
      if (eligible.has(id)) continue;
      if (wantedPrewarm.size >= PREWARM_CAP) break;
      wantedPrewarm.add(id);
    }
    const nowWall = Date.now();
    const dissolveEnabled = canTrueSize();
    for (const id of [...models.keys()]) {
      if (eligible.has(id)) {
        const prevExit = exitingModels.get(id);
        if (prevExit) {
          exitingModels.delete(id);
          const item = items.get(id);
          dissolvingOut.set(
            id,
            iconDissolveReverse(
              prevExit.dissolve,
              'out',
              nowWall,
              item?.dissolveMs ?? MODEL_DISSOLVE_MS,
            ),
          );
        }
        continue;
      }
      if (wantedPrewarm.has(id)) {
        if (prewarmModels.has(id)) continue;
        // Previously active model that dropped out of eligible into prewarm:
        // let its exit dissolve run normally below before releasing.
      }
      const record = models.get(id);
      const item = items.get(id);
      if (
        dissolveEnabled &&
        !prewarmModels.has(id) &&
        record?.ready &&
        item &&
        item.show !== false
      ) {
        if (!exitingModels.has(id)) {
          const prevEnter = dissolvingOut.get(id);
          dissolvingOut.delete(id);
          const dissolve = iconDissolveReverse(
            prevEnter,
            'in',
            nowWall,
            item.dissolveMs ?? MODEL_DISSOLVE_MS,
          );
          exitingModels.set(id, {
            endMs: dissolve.startedAtMs + dissolve.durationMs,
            dissolve,
          });
        }
      } else {
        release(id);
      }
    }
    for (const id of eligible) admit(id, items.get(id), cap);
    for (const id of wantedPrewarm) {
      if (!models.has(id)) admit(id, items.get(id), cap, { prewarm: true });
    }
    syncWarmupTypes(items, eye);
  }

  /**
   * The sea surface under `item` this frame (`seaSurface`), or null; null
   * for a grounded spec, which the sea does not move.
   */
  function waveUnder(item, surface) {
    if (!surface || !item.position || item.spec.grounded) return null;
    const at = toLonLatH(item.position);
    if (!at) return null;
    const wave = surface(at.lon, at.lat);
    return wave && Number.isFinite(wave.heightM) ? wave : null;
  }

  /**
   * Where the model's origin stands: the item's point raised by the spec's
   * elevation and by the sea surface's height under it.
   */
  function placement(item, wave) {
    const lift =
      (item.spec.elevationM || 0) -
      (item.groundLiftM || 0) +
      (wave?.heightM || 0);
    if (!lift) return item.position;
    const at = toLonLatH(item.position);
    if (!at) return item.position;
    return fromDegrees(at.lon, at.lat, at.height + lift);
  }

  /** The part state an item's model is posed with, or undefined. */
  function partsOf(item) {
    if (!partState) return undefined;
    const table = fleetPartTable(fleetModelSet(), item.spec?.model);
    return table ? partState(item, table) : undefined;
  }

  /** The draw item for an admitted model, as the set draws it, at `at`. */
  function itemOf(
    id,
    record,
    item,
    show,
    boost,
    at,
    parts,
    tilt,
    minPixelSize,
  ) {
    const mask = item.spec.tinted && !boost ? fleetColor(item.tint) : null;
    return {
      id,
      pos: { x: at.x, y: at.y, z: at.z },
      url: record.url,
      gltf: record.gltf,
      orientation: {
        heading:
          ((item.headingDeg || 0) + FLEET_HEADING_OFFSET_DEG) *
          RADIANS_PER_DEGREE,
        pitch: tilt.pitch,
        roll: tilt.roll,
      },
      scale: item.spec.scale,
      minPixelSize,
      ...(fleetAxisScale(item.spec)
        ? { axisScale: fleetAxisScale(item.spec) }
        : {}),
      environmentMap: AIRCRAFT_ENVIRONMENT_MAP_OPTIONS.enabled,
      ...(boost
        ? {
            shading: 'unlit',
            tint: WHITE,
            colorBlend: { mode: 'mix', amount: 1 },
          }
        : { shading: 'pbr' }),
      ...(mask ? { maskColor: mask } : {}),
      ...(waterline ? { clip: 'belowOrigin' } : {}),
      ...(parts ? { parts } : {}),
      meta: item.pickId ?? id,
      show,
    };
  }

  /**
   * The item to write for a record, or null when nothing it draws changed:
   * what it was last written with is compared value by value, and the item
   * is built only when something did (a fleet passes every model each
   * frame, and most of what it draws stays).
   */
  function changed(id, record, item, show, boost, surface, minPixelSize = 0) {
    const wave = waveUnder(item, surface);
    const at = placement(item, wave);
    const heading = item.headingDeg || 0;
    const tilt = fleetModelTilt(heading, wave?.slope);
    const mask = item.spec.tinted && !boost ? fleetColor(item.tint) : null;
    const meta = item.pickId ?? id;
    const parts = partsOf(item);
    const partsKey = parts ? JSON.stringify(parts) : '';
    const sent = record.sent;
    if (
      sent !== null &&
      sent.x === at.x &&
      sent.y === at.y &&
      sent.z === at.z &&
      sent.heading === heading &&
      sent.pitch === tilt.pitch &&
      sent.roll === tilt.roll &&
      sent.specKey === item.spec.key &&
      sent.minPixelSize === minPixelSize &&
      sameColor(sent.mask, mask) &&
      sent.boost === boost &&
      sent.show === show &&
      sent.meta === meta &&
      sent.partsKey === partsKey
    )
      return null;
    const next = (record.sent ??= {});
    next.x = at.x;
    next.y = at.y;
    next.z = at.z;
    next.heading = heading;
    next.pitch = tilt.pitch;
    next.roll = tilt.roll;
    next.specKey = item.spec.key;
    next.minPixelSize = minPixelSize;
    // A colour array is kept as a copy: the layer may change its own.
    next.mask = Array.isArray(mask) ? [...mask] : mask;
    next.boost = boost;
    next.show = show;
    next.meta = meta;
    next.partsKey = partsKey;
    return itemOf(id, record, item, show, boost, at, parts, tilt, minPixelSize);
  }

  /** Per-frame handoff `minPixelSize` matching smooth-maxed sprites, or 0 at deep zoom / badge layers. */
  function handoffMinPixelSize(
    item,
    eye,
    viewportHeight,
    tanHalfFovy,
    pixelRatio = 1,
  ) {
    if (
      item.matchSpriteScale === false ||
      !(item.trueSizeM > 0) ||
      !(item.spec?.nativeRadiusM > 0) ||
      !(viewportHeight > 0) ||
      !(tanHalfFovy > 0)
    )
      return 0;
    const d = Math.sqrt(distanceSquared(eye.position, item.position));
    let mpp = cssMetersPerPixel(eye, item.position, viewportHeight);
    if (!(mpp > 0)) {
      mpp = d > 0 ? (2 * d * tanHalfFovy) / viewportHeight : Number.NaN;
    }
    const truePx = iconTrueSizePx(item.trueSizeM, mpp);
    const cssPx = iconModelMatchMinPixelSize({
      symPx: symPxAt(item, d),
      truePx,
      trueSizeM: item.trueSizeM,
      modelDiameterM: 2 * item.spec.nativeRadiusM * (item.spec.scale || 1),
    });
    return quantizeMinPx(cssPx * pixelRatio);
  }

  const horizonScratch = vec();

  return {
    /** Ids whose model admission is current. */
    get eligible() {
      return eligible;
    },

    /**
     * Per-frame pass: re-derive eligibility at the policy's cadence, then
     * place every admitted model and hand each item's visual to its model
     * only once the model is ready and placed (`item.modelOwnsVisual`).
     * @param {Map<string, object>} items
     * @param {number} nowMs
     * @returns {boolean} Whether any model is drawn.
     */
    frame(items, nowMs) {
      if (destroyed) return false;
      const prefs = preferences();
      const eye = pose();
      if (!eye || !regime(prefs, eye)) {
        settling = 0;
        if (models.size || warmedTypes.size) releaseAll();
        eligible = new Set();
        for (const item of items.values()) {
          item.modelOwnsVisual = false;
          item.iconDissolve = undefined;
        }
        return false;
      }
      const boost = prefs.irBoost === true;
      if (nowMs - lastEligibilityAt >= policy.intervalMs) {
        lastEligibilityAt = nowMs;
        refreshEligibility(items, prefs, eye);
      }
      for (const item of items.values()) {
        item.modelOwnsVisual = false;
        item.iconDissolve = undefined;
      }
      const nowWall = Date.now();
      const dissolveEnabled = canTrueSize();
      const viewportHeight = dissolveEnabled
        ? Number(rendererOf(viewer)?.canvas?.clientHeight) || 0
        : 0;
      const tanHalfFovy =
        dissolveEnabled && eye.fovy > 0 ? Math.tan(eye.fovy / 2) : 0;
      const pixelRatio = dissolveEnabled ? drawingPixelRatio() : 1;
      // Lift both eye and target to at least HORIZON_LIFT_M above WGS84 so
      // sea-level and coastal models in negative-geoid regions (e.g. US East
      // Coast / Atlantic, geoid ≈ -28 m) match GPU icon horizon culling and
      // never drop back to 2D during low-altitude close-up orbits.
      const horizon = horizonFrom(liftedForHorizon(eye.position));
      const surface = seaSurface?.() ?? null;
      const writes = [];
      let drawn = false;
      settling = 0;
      for (const [id, record] of [...models]) {
        const item = items.get(id);
        if (!item) {
          release(id);
          continue;
        }
        const exit = exitingModels.get(id);
        if (exit && nowWall >= exit.endMs) {
          release(id);
          continue;
        }
        if (item.spec?.key !== record.specKey) {
          // A new type or size: the next eligibility pass admits it.
          lastEligibilityAt = -Infinity;
          release(id);
          continue;
        }
        if (record.failedAt && Date.now() - record.failedAt >= RETRY_MS) {
          // Removed and added again, the set loads it again.
          record.failedAt = 0;
          record.sent = null;
          record.ready = false;
          set.remove([id]);
        }
        const visible =
          !!item.position &&
          item.show !== false &&
          horizon.isPointVisible(
            liftedForHorizonInto(item.position, horizonScratch),
          );
        if (!visible) {
          dissolvingOut.delete(id);
          if (exit) {
            release(id);
            continue;
          }
          if (record.sent !== null) {
            const write = changed(id, record, item, false, boost, surface, 0);
            if (write) writes.push(write);
          }
          continue;
        }
        // Pre-warmed models stay hidden while loading/compiling ahead of `addPx`.
        if (prewarmModels.has(id)) {
          const write = changed(id, record, item, false, boost, surface, 0);
          if (write) writes.push(write);
          continue;
        }
        const minPixelSize = dissolveEnabled
          ? handoffMinPixelSize(
              item,
              eye,
              viewportHeight,
              tanHalfFovy,
              pixelRatio,
            )
          : 0;
        // Placed before the readiness test: its first drawn frame is here.
        const wasShown = record.sent?.show === true;
        const show = record.ready;
        const write = changed(
          id,
          record,
          item,
          show,
          boost,
          surface,
          minPixelSize,
        );
        if (write) writes.push(write);
        if (!show) {
          if (!record.failedAt) settling += 1;
          continue;
        }
        if (exit) {
          item.modelOwnsVisual = true;
          item.iconDissolve = exit.dissolve;
          settling += 1;
          drawn = true;
          continue;
        }
        if (dissolveEnabled) {
          const dissolveMs = item.dissolveMs ?? MODEL_DISSOLVE_MS;
          let enter = dissolvingOut.get(id);
          if (!wasShown && !enter) {
            enter = {
              startedAtMs: nowWall,
              durationMs: dissolveMs,
              direction: 'out',
            };
            dissolvingOut.set(id, enter);
          }
          if (enter) {
            if (nowWall < enter.startedAtMs + enter.durationMs) {
              item.iconDissolve = enter;
              settling += 1;
            } else {
              dissolvingOut.delete(id);
            }
          }
        }
        item.modelOwnsVisual = true;
        drawn = true;
      }
      if (writes.length) set.upsert(writes);
      return drawn;
    },

    /**
     * Models loading or not yet ready after the last frame: the layer keeps
     * frames coming while any are, so each one takes over as soon as it can.
     */
    get settling() {
      return settling;
    },

    /**
     * Whether models are drawn now: 3D on, the set loaded and the camera
     * below the altitude ceiling. A layer skips building items while not.
     * @returns {boolean}
     */
    active() {
      return !destroyed && regime(preferences());
    },

    /** The record of the model drawing `id`, if one is admitted. */
    modelFor(id) {
      return models.get(id) || null;
    },

    /** Show or hide every model (the layer's own visibility). */
    setVisible(show) {
      if (set) set.show = show;
    },

    /** Drop every model (3D off, layer disabled). */
    clear: releaseAll,

    /** Number of admitted models (tests and diagnostics). */
    get size() {
      return models.size;
    },

    /** The draw set's id, for picks and height queries to name it. */
    get setId() {
      return set?.id ?? null;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      releaseAll();
      for (const off of offs) off();
      set?.dispose();
      warmupSet?.dispose();
    },
  };
}
