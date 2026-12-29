/**
 * The ISS's model part (stationModel.js, with the ISS's spec) over the orbit
 * catalog fixture (orbitCatalogFixture.mjs): the station, the objects
 * docked to it and a few others as dots where their orbits put them, the
 * eye circling the station, and the ports the part reads (camera, dots,
 * rings, classes, the joint driver, the models draw set) as fakes that
 * allocate nothing: the camera's pose is one object, where the renderer's
 * port gives a copy (the renderer's allocation, which an allocation sample
 * would put on the part where the port is inlined). For the part's
 * allocation test, its exactness test (old update against new, frame by
 * frame) and timing probes.
 *
 * A scene is driven a frame at a time. `scene.view` says where the eye is
 * and what is tracked; with `events` a scripted run sets it (an approach to
 * 30 km, the station tracked, a docked object tracked, the sprites' handoff,
 * the class hidden, a catalog rebuild, out of range, the layer off and on).
 * With `log`, everything the part hands out on a frame (the model item, dot
 * ranges and alphas, ring alphas, the joint driver's input, the rings that
 * turn every frame, the card's anchor, the Cockpit mount) is recorded as a
 * flat list of values, to be compared with `Object.is`.
 */
import { eciToGeodetic, gstime, propagate } from 'satellite.js';
import { fromRadiansInto } from '../geo/ellipsoid.js';
import { issModelSpec } from '../layers/satellites/issModel.js';
import { bindRenderer } from '../render/rendererOf.js';
import {
  FIXTURE_AT_MS,
  ISS_DOCKED_IDS,
  ISS_FREE_FLYER_ID,
  ISS_ID,
  orbitCatalogFixture,
  SHENZHOU_ID,
} from './orbitCatalogFixture.mjs';
import { reuseOnePoint } from './reusedPoint.mjs';

/** World time a frame. */
const FRAME_MS = 16;
/** The dots are placed every this many frames (the layer's pace). */
const PLACE_EVERY = 4;
/** How many ordinary objects the catalog holds besides the special ones. */
const OTHERS = 60;
/** The eye's distance from the station by default, metres. */
export const STATION_SCENE_RANGE_M = 1_500_000;

/** An object's Earth-fixed position at `atMs` into `out`; false when it will not propagate. */
function placeAt(satrec, atMs, out) {
  const date = new Date(atMs);
  const position = propagate(satrec, date)?.position;
  if (!position || typeof position === 'boolean') return false;
  const geo = eciToGeodetic(position, gstime(date));
  fromRadiansInto(geo.longitude, geo.latitude, geo.height * 1000, out);
  return true;
}

/**
 * A draw port of `models` sets alone that keeps what it is given and makes
 * nothing on a write (the fake draw port makes a little on each, which an
 * allocation sample would put on the part where it is inlined).
 */
function modelsDraw() {
  const sets = new Map();
  return {
    /** The live set with this id, or undefined. */
    live: (id) => sets.get(id),
    models(spec) {
      const items = new Map();
      const listeners = { ready: new Set(), loadFailed: new Set() };
      const set = {
        id: spec.id,
        items,
        upsert(list) {
          for (let i = 0; i < list.length; i++) items.set(list[i].id, list[i]);
        },
        on(event, cb) {
          listeners[event]?.add(cb);
          return () => listeners[event]?.delete(cb);
        },
        dispose() {
          sets.delete(spec.id);
        },
        /** Say the item has loaded, as the renderer does. */
        ready(id) {
          for (const cb of [...listeners.ready]) cb(id);
        },
      };
      sets.set(spec.id, set);
      return set;
    },
  };
}

/** The scripted run: what `view` is on frame `f`. */
function scripted(f, view) {
  view.rangeM =
    f < 40
      ? STATION_SCENE_RANGE_M
      : f < 70
        ? STATION_SCENE_RANGE_M * 0.02 ** ((f - 40) / 30)
        : f < 180
          ? 30_000
          : f < 200
            ? 3_000_000
            : STATION_SCENE_RANGE_M;
  view.trackedNorad =
    f >= 90 && f < 120
      ? ISS_ID
      : f >= 120 && f < 150
        ? ISS_DOCKED_IDS[0]
        : null;
  view.handoff = f >= 150 && f < 160;
  view.classVisible = !(f >= 160 && f < 170);
  view.rebuild = f === 175;
  view.enabled = !(f >= 205 && f < 210);
}

/**
 * @param {Function} create `createStationModel`, the part's or a reference's.
 * @param {{log?: boolean, events?: boolean, companionScanMs?: number,
 *   reusePoint?: 'xyz'|'view'|null}} [options]
 *   `companionScanMs` is the docked-object rescan interval (the ISS's spec's
 *   by default; 0 rescans every frame, so two runs scan alike whatever the
 *   wall clock does). `reusePoint` makes the rendering hand out one reused
 *   point (testSupport/reusedPoint.mjs).
 */
export function stationModelScene(
  create,
  { log = false, events = false, companionScanMs, reusePoint = null } = {},
) {
  const out = log ? [] : null;
  const put = out ? (...values) => out.push(...values) : null;
  let frame = 0;
  let worldMs = FIXTURE_AT_MS;

  const special = new Set([
    ISS_ID,
    ...ISS_DOCKED_IDS,
    ISS_FREE_FLYER_ID,
    SHENZHOU_ID,
  ]);
  const catalog = new Map();
  let others = 0;
  for (const [id, satrec] of orbitCatalogFixture()) {
    const isSpecial = special.has(id);
    if (!isSpecial && others >= OTHERS) continue;
    if (!isSpecial) others += 1;
    catalog.set(id, {
      satrec,
      group: 'core',
      name: id === ISS_ID ? 'ISS (ZARYA)' : `OBJECT ${id}`,
    });
  }
  const points = new Map();
  for (const id of catalog.keys())
    points.set(id, { pos: { x: 0, y: 0, z: 0 } });
  const placeDots = () => {
    for (const [id, entry] of catalog)
      if (!placeAt(entry.satrec, worldMs, points.get(id).pos))
        points.delete(id);
  };

  const eye = { x: 0, y: 0, z: 0 };
  const pose = { position: eye, fovy: 0.9 };
  const camera = { pose: () => pose };
  const viewer = { canvas: { height: 1800, clientHeight: 900 } };
  const draw = modelsDraw();
  const unbind = bindRenderer(viewer, {
    canvas: viewer.canvas,
    camera,
    draw: { models: draw.models },
  });

  const view = {
    rangeM: STATION_SCENE_RANGE_M,
    trackedNorad: null,
    handoff: false,
    classVisible: true,
    rebuild: false,
    enabled: true,
  };
  const handoff = Object.freeze({ px: 57, ownsDots: true });
  const trackedSample = { atMs: 0 };
  const state = {
    now: () => worldMs,
    _enabled: true,
    _params: { showPoints: true, showOrbits: true },
    _points: points,
    _catalog: catalog,
    _coreIds: [...catalog.keys()],
    _catalogRevision: 1,
    _viewer: viewer,
    _trackedNorad: null,
    _trackedFrameGeo: null,
    _trackedFrameCartesian: { x: 0, y: 0, z: 0 },
    _dockedCompanions: new Set(),
  };
  const parts = {
    rendering: {
      _pointPosition: (id) => points.get(id)?.pos ?? null,
      _setPointDisplayRange(id, range) {
        if (put) put('range', id, range === null ? null : range[0], range?.[1]);
        return range !== null;
      },
      _setPointAlphaFactor(id, alpha) {
        if (put) put('alpha', id, alpha);
      },
      _setTrackedDotDisplayRange(range) {
        if (put) put('trackedRange', range === null ? null : range[0]);
      },
      _setTrackedDotAlphaFactor(alpha) {
        if (put) put('trackedAlpha', alpha);
      },
      _setOrbitPathAlpha(id, alpha, channel) {
        if (put) put('ring', id, alpha, channel);
      },
      _pointDrawnSizeAt: () => 9,
      _drawnFrameNumber: () => frame,
    },
    controls: { _classVisible: () => view.classVisible },
    stationHandoff: () => (view.handoff ? handoff : null),
  };
  const articulation = {
    update(nodes, date, position, axes) {
      if (!put) return;
      put('joints', nodes.ready, date.getTime());
      put(position.x, position.y, position.z);
      for (const key of ['x', 'y', 'z'])
        put(axes[key].length, axes[key][0], axes[key][1], axes[key][2]);
    },
    reset() {},
  };
  // A host with no object per dot (testSupport/reusedPoint.mjs): 'xyz'
  // offers `_pointPositionInto`, 'view' the reused view alone.
  if (reusePoint) reuseOnePoint(parts.rendering, { xyz: reusePoint === 'xyz' });
  const spec = {
    ...issModelSpec({ parts }),
    createArticulation: () => articulation,
    createTelemetry: null,
  };
  if (companionScanMs !== undefined) spec.companionScanMs = companionScanMs;
  const model = create(spec, {
    state,
    parts,
    resolveAsset: (url) => `/assets${url}`,
  });
  parts.stationModels = [model];
  const setId = `satellites:station:${spec.key}`;
  const itemId = `station:${spec.key}`;
  let readied = null;

  /** Where the station's dot is and the eye `view.rangeM` from it, turning. */
  const placeEye = () => {
    const at = points.get(ISS_ID).pos;
    const r = Math.hypot(at.x, at.y, at.z);
    const eh = Math.hypot(at.x, at.y);
    const turn = (frame * 0.6 * Math.PI) / 180;
    // Radial and east at the station, turned about the radial.
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const ox = 0.8 * (at.x / r) + 0.6 * c * (-at.y / eh);
    const oy = 0.8 * (at.y / r) + 0.6 * c * (at.x / eh);
    const oz = 0.8 * (at.z / r) + 0.6 * s;
    const on = Math.hypot(ox, oy, oz);
    eye.x = at.x + (ox / on) * view.rangeM;
    eye.y = at.y + (oy / on) * view.rangeM;
    eye.z = at.z + (oz / on) * view.rangeM;
  };

  const record = () => {
    const item = draw.live(setId)?.items.get(itemId);
    put('item', Boolean(item));
    if (item) {
      // The reference has no far model: which of the two draws is tested by
      // stationModel.test.mjs.
      const url = item.url.replace('/iss-far.glb', '/iss.glb');
      put(item.show, url, item.scale, item.minPixelSize);
      put(item.displayRange[0], item.displayRange[1], item.meta.norad);
      put(item.pos.x, item.pos.y, item.pos.z);
      const o = item.orientation;
      put(o.heading, o.pitch, o.roll);
    }
    const smooth = model._smoothOrbitNorads();
    put('smooth', smooth === null ? null : smooth.length);
    if (smooth) put(...smooth);
    const visual = model._visualPosition();
    put('visual', visual === null ? null : visual.x, visual?.y, visual?.z);
    put('card', model._cardClearPx(), model._trackedOnStation());
    put('companions', model._companionRevision());
    for (const id of ISS_DOCKED_IDS)
      put(model._suppressesCompanion(id), model._standsInFor(id));
    if (state._trackedNorad !== null) {
      const mount = model._cockpitMount();
      put('mount', mount === null);
      if (mount) {
        put(mount.key, mount.noradId);
        for (const key of ['position', 'direction', 'up', 'right'])
          put(mount[key].x, mount[key].y, mount[key].z);
      }
    }
  };

  return {
    model,
    state,
    view,
    /** Step frame `f`: the world clock, dots, eye and tracking, then the part's update. */
    step(f) {
      frame = f;
      worldMs = FIXTURE_AT_MS + f * FRAME_MS;
      if (events) scripted(f, view);
      if (f % PLACE_EVERY === 0) placeDots();
      if (view.rebuild) state._catalogRevision += 1;
      state._enabled = view.enabled;
      state._trackedNorad = view.trackedNorad;
      if (view.trackedNorad !== null) {
        // The tracked sample, half a frame behind the clock, as the follow
        // camera reads it.
        trackedSample.atMs = worldMs - FRAME_MS / 2;
        state._trackedFrameGeo = trackedSample;
        placeAt(
          catalog.get(view.trackedNorad).satrec,
          trackedSample.atMs,
          state._trackedFrameCartesian,
        );
      } else state._trackedFrameGeo = null;
      placeEye();
      if (put) put('frame', f);
      model._updateStationModel();
      // The renderer has the model once asked for it.
      const live = draw.live(setId);
      if (live && readied !== live) {
        readied = live;
        live.ready(itemId);
      }
      if (put) record();
    },
    /** What was logged since the last take. */
    take() {
      const taken = out.splice(0, out.length);
      return taken;
    },
    destroy() {
      model._destroyStationModel();
      unbind();
    },
  };
}
