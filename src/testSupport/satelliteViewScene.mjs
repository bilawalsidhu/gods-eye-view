/**
 * The satellite view sprites over the orbit catalog fixture
 * (orbitCatalogFixture.mjs): every object's dot where the layer reckons it,
 * the eye 1,500 km from the ISS riding along with it and turning, and the
 * ports the scan reads (camera, projection, horizon, dots, classes) as fakes
 * that allocate nothing. For the scan's allocation test, its exactness test
 * (old scan against new, frame by frame) and timing probes.
 *
 * A scene is driven a frame at a time. With `log`, everything the scan hands
 * out on a frame (icon writes, dot alphas, dot moves, the tracked ring, the
 * ISS label refresh, render requests, and what it answers afterwards) is
 * recorded as a flat list of values, to be compared with `Object.is`.
 */
import { gstime, propagate } from 'satellite.js';
import { bindRenderer } from '../render/rendererOf.js';
import { reckonEarthFixed, sampleOrbit } from '../layers/satellites/motion.js';
import { ISS_NORAD, TIANGONG_NORAD } from '../layers/satellites/policy.js';
import { fromRadiansInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';
import { eciToGeodetic } from 'satellite.js';
import {
  FIXTURE_AT_MS,
  ISS_DOCKED_IDS,
  ISS_FREE_FLYER_ID,
  orbitCatalogFixture,
} from './orbitCatalogFixture.mjs';
import { reuseOnePoint } from './reusedPoint.mjs';

/** How far the eye rides from the ISS, metres. */
export const SCENE_RANGE_M = 1_500_000;
/** World time a frame. */
const FRAME_MS = 16;
/** The dots are reckoned every this many frames (the layer's pace). */
const RECKON_EVERY = 4;

const STYLE_BY_CLASS = {
  stations: Object.freeze({ pixelSize: 12, color: [1, 0.267, 0.267, 1] }),
  starlink: Object.freeze({ pixelSize: 4, color: [0.6, 0.7, 1, 0.9] }),
  debris: Object.freeze({ pixelSize: 3, color: [0.6, 0.6, 0.6, 0.9] }),
  telecom: Object.freeze({ pixelSize: 6, color: [0.3, 0.85, 1, 1] }),
  imaging: Object.freeze({ pixelSize: 6, color: [0.4, 1, 0.5, 1] }),
  other: Object.freeze({ pixelSize: 5, color: [1, 0.8, 0.3, 1] }),
};

/**
 * The catalog: entries as the layer holds them (satrec, class, name, group
 * and an orbit sample), one in ten of the sampled ones with a sample older
 * than the reckoning limit (so the scan propagates them) and a few with no
 * sample at all.
 */
function sceneCatalog() {
  const pairs = orbitCatalogFixture();
  const catalog = new Map();
  let k = 0;
  for (const [id, satrec] of pairs) {
    let satelliteClass;
    let name = `OBJECT ${id}`;
    if (id === ISS_NORAD) {
      satelliteClass = 'stations';
      name = 'ISS (ZARYA)';
    } else if (id === TIANGONG_NORAD) {
      satelliteClass = 'stations';
      name = 'CSS (TIANHE)';
    } else if (ISS_DOCKED_IDS.includes(id)) satelliteClass = undefined;
    else if (id === ISS_FREE_FLYER_ID) satelliteClass = 'imaging';
    else if (k < 8) satelliteClass = undefined;
    else if (k < 8 + 620) satelliteClass = 'starlink';
    else if (k < 8 + 720) satelliteClass = 'telecom';
    else if (k < 8 + 870) satelliteClass = 'imaging';
    else if (k < 8 + 1070) {
      satelliteClass = k % 2 ? 'debris' : undefined;
      if (k % 6 === 1) name = `CZ-2C R/B ${id}`;
    } else satelliteClass = 'telecom';
    k += 1;
    const sampleAt = k % 10 === 3 ? FIXTURE_AT_MS - 10 * 60_000 : FIXTURE_AT_MS;
    const orbitSample = k % 97 === 5 ? null : sampleOrbit(satrec, sampleAt);
    catalog.set(id, {
      satrec,
      name,
      satelliteClass,
      group: satelliteClass ?? 'other',
      ...(orbitSample ? { orbitSample } : {}),
    });
  }
  return catalog;
}

/**
 * Where an entry's dot is at `atMs`: reckoned from its sample, else
 * propagated; null when SGP4 has nothing.
 */
function dotAt(sat, atMs, gmst, out) {
  if (sat.orbitSample)
    return reckonEarthFixed(sat.orbitSample, atMs, gmst, out);
  const pv = propagate(sat.satrec, new Date(atMs));
  if (!pv?.position || typeof pv.position === 'boolean') return null;
  const geo = eciToGeodetic(pv.position, gmst);
  return fromRadiansInto(geo.longitude, geo.latitude, geo.height * 1000, out);
}

/**
 * A scene of the view sprites made by `create` (`createSatelliteViewSprites`
 * or its reference copy).
 * @param {Function} create
 * @param {{log?: boolean, events?: boolean, stationModel?: boolean,
 *   reusePoint?: 'xyz'|'view'|null}} [options]
 *   `events` runs the scripted changes (tracking, a time jump, a class
 *   hidden, cockpit-hidden dots, a station model taking over); without it
 *   the eye only turns as the world time runs. `reusePoint` makes the
 *   rendering hand out one reused point (testSupport/reusedPoint.mjs).
 */
export function satelliteViewScene(
  create,
  { log = false, events = false, stationModel = false, reusePoint = null } = {},
) {
  const catalog = sceneCatalog();
  const points = new Map();
  const dotAlphas = new Map();
  const hiddenClasses = new Set();
  const cockpitHidden = new Set();
  /** @type {any[]} */
  const record = [];
  const put = log ? (...values) => record.push(...values) : null;

  const pose = {
    position: new Vec3(),
    direction: new Vec3(),
    up: new Vec3(),
    fovy: Math.PI / 3,
    aspectRatio: 16 / 9,
  };
  const canvas = { clientWidth: 1600, clientHeight: 900 };
  const focal = canvas.clientHeight / 2 / Math.tan(pose.fovy / 2);
  const right = new Vec3();
  const project = (p, out) => {
    const e = pose.position;
    const vx = p.x - e.x;
    const vy = p.y - e.y;
    const vz = p.z - e.z;
    const d = pose.direction;
    const z = vx * d.x + vy * d.y + vz * d.z;
    if (!(z > 0)) return null;
    const u = pose.up;
    const sx =
      canvas.clientWidth / 2 +
      ((vx * right.x + vy * right.y + vz * right.z) / z) * focal;
    const sy =
      canvas.clientHeight / 2 - ((vx * u.x + vy * u.y + vz * u.z) / z) * focal;
    if (!out) return { x: sx, y: sy };
    out.x = sx;
    out.y = sy;
    return out;
  };
  const EARTH_R = 6_356_752;
  const isOccluded = (p) => {
    const e = pose.position;
    const vx = p.x - e.x;
    const vy = p.y - e.y;
    const vz = p.z - e.z;
    const vv = vx * vx + vy * vy + vz * vz;
    const t = -(e.x * vx + e.y * vy + e.z * vz) / vv;
    if (!(t > 0 && t < 1)) return false;
    const cx = e.x + t * vx;
    const cy = e.y + t * vy;
    const cz = e.z + t * vz;
    return cx * cx + cy * cy + cz * cz < EARTH_R * EARTH_R;
  };
  let renderRequests = 0;
  const viewer = {};
  let iconSetId = null;
  bindRenderer(viewer, {
    capabilities: new Set(['viewSheets']),
    canvas,
    draw: {
      views() {},
      icons(spec) {
        iconSetId = spec.id;
        return {
          id: spec.id,
          show: true,
          upsert(items) {
            if (!put) return;
            put('upsert', items.length);
            for (const item of items) {
              put(
                Object.keys(item).join(),
                item.id,
                item.pos.x,
                item.pos.y,
                item.pos.z,
                item.image,
                item.size.length,
                item.size[0],
                item.size[1],
                item.scale,
                item.alpha,
                item.color.length,
                item.color[0],
                item.color[1],
                item.color[2],
                item.color[3],
                item.focus,
                item.rotationMode,
                item.course,
                Object.keys(item.motion).join(),
                item.motion.kind,
                item.motion.courseDeg,
                item.pickProxy.size[0],
                item.pickProxy.size[1],
                item.disableDepthTest,
                item.show,
                Object.keys(item.meta).join(),
                item.meta.noradId,
              );
            }
          },
          remove(ids) {
            if (put) put('remove', ...ids);
          },
          clear() {
            if (put) put('clear');
          },
          dispose() {},
        };
      },
    },
    camera: { pose: () => pose },
    frame: {
      requestRender() {
        renderRequests += 1;
      },
    },
    query: { project, isOccluded },
  });

  let worldMs = FIXTURE_AT_MS;
  let trackedDotState = null;
  const trackedDot = { pos: new Vec3(), atMs: 0 };
  let ring = null;
  let frame = 0;
  const state = {
    _enabled: true,
    _viewer: viewer,
    _params: {
      showPoints: true,
      catalog: 'core',
      classes: { stations: true, imaging: true, starlink: true },
    },
    _catalog: catalog,
    _points: points,
    _catalogRevision: 1,
    _lastReckonMs: worldMs,
    _trackedNorad: null,
    _trackedFrameCartesian: null,
    _trackedFrameGeo: null,
    _trackedDockedToStation: null,
    _dockedCompanions: new Set(),
    _cockpitHiddenPoints: cockpitHidden,
    now: () => worldMs,
  };
  // A station model that takes the ISS over for a stretch of frames and
  // stands in for the objects docked to it.
  const issVisual = new Vec3();
  const stationModels = stationModel
    ? [
        {
          norad: ISS_NORAD,
          _visualPosition: () =>
            frame >= 150 && frame < 170 ? issVisual : null,
          _standsInFor: (id) =>
            ISS_DOCKED_IDS.includes(id) && frame >= 150 && frame < 170,
          _trackedOnStation: () => false,
        },
      ]
    : [];
  const parts = {
    controls: {
      _classVisible: (id) =>
        !hiddenClasses.has(catalog.get(id)?.satelliteClass ?? 'other'),
      _pointStyleFor: (id) =>
        STYLE_BY_CLASS[catalog.get(id)?.satelliteClass ?? 'other'] ??
        STYLE_BY_CLASS.other,
    },
    rendering: {
      _pointPosition: (id) => points.get(id) ?? null,
      _setPointAlpha(id, a) {
        dotAlphas.set(id, a);
        if (put) put('alpha', id, a);
      },
      _pointSpriteAlpha: (id) => dotAlphas.get(id) ?? 1,
      _pointFocusAlpha: (id) => (id % 11 === 0 ? 0.4 : 1),
      _setTrackedDotRing(next) {
        ring = next;
        if (put)
          put(
            'ring',
            next && next.pixelSize,
            next && next.fillAlpha,
            next && next.outlineAlpha,
          );
      },
      _trackedDotState: () => trackedDotState,
      _movePoint(id, pos) {
        const point = points.get(id);
        if (!point) return false;
        point.x = pos.x;
        point.y = pos.y;
        point.z = pos.z;
        if (put) put('move', id, pos.x, pos.y, pos.z);
        return true;
      },
    },
    labels: {
      _syncIssOverlay() {
        if (put) put('issOverlay');
      },
    },
    cockpit: { _cockpitHeld: () => false },
    stationModels,
  };

  // A host with no object per dot (testSupport/reusedPoint.mjs): 'xyz'
  // offers `_pointPositionInto`, 'view' the reused view alone.
  if (reusePoint) reuseOnePoint(parts.rendering, { xyz: reusePoint === 'xyz' });
  const reckonAll = () => {
    const gmst = gstime(new Date(worldMs));
    for (const [id, sat] of catalog) {
      let point = points.get(id);
      const had = Boolean(point);
      point ??= new Vec3();
      if (dotAt(sat, worldMs, gmst, point) && !had) points.set(id, point);
    }
    state._lastReckonMs = worldMs;
  };
  reckonAll();
  // One dot in fifty missing.
  let n = 0;
  for (const id of catalog.keys()) if (n++ % 50 === 17) points.delete(id);

  const iss = catalog.get(ISS_NORAD);
  const issNow = new Vec3();
  /** Places the eye: riding 1,500 km off the ISS, turning about it. */
  const placeEye = () => {
    reckonEarthFixed(
      iss.orbitSample,
      worldMs,
      gstime(new Date(worldMs)),
      issNow,
    );
    const r = Math.hypot(issNow.x, issNow.y, issNow.z);
    const ux = issNow.x / r;
    const uy = issNow.y / r;
    const uz = issNow.z / r;
    // East at the ISS.
    const eh = Math.hypot(issNow.x, issNow.y);
    const ex = -issNow.y / eh;
    const ey = issNow.x / eh;
    const ox = 0.8 * ux + 0.6 * ex;
    const oy = 0.8 * uy + 0.6 * ey;
    const oz = 0.8 * uz;
    const on = Math.hypot(ox, oy, oz);
    const e = pose.position;
    e.x = issNow.x + (ox / on) * SCENE_RANGE_M;
    e.y = issNow.y + (oy / on) * SCENE_RANGE_M;
    e.z = issNow.z + (oz / on) * SCENE_RANGE_M;
    // Look at the ISS, then turn: yaw about the eye's up (radial) and a
    // slow pitch nod.
    let dx = issNow.x - e.x;
    let dy = issNow.y - e.y;
    let dz = issNow.z - e.z;
    const dn = Math.hypot(dx, dy, dz);
    dx /= dn;
    dy /= dn;
    dz /= dn;
    const en = Math.hypot(e.x, e.y, e.z);
    const kx = e.x / en;
    const ky = e.y / en;
    const kz = e.z / en;
    const a = (frame * 0.6 * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Rodrigues: d cos a + (k × d) sin a + k (k·d)(1 − cos a).
    const kd = kx * dx + ky * dy + kz * dz;
    const rx = dx * c + (ky * dz - kz * dy) * s + kx * kd * (1 - c);
    const ry = dy * c + (kz * dx - kx * dz) * s + ky * kd * (1 - c);
    const rz = dz * c + (kx * dy - ky * dx) * s + kz * kd * (1 - c);
    const d = pose.direction;
    d.x = rx;
    d.y = ry;
    d.z = rz;
    // Up: the radial made square to the direction.
    const kr = kx * rx + ky * ry + kz * rz;
    let upx = kx - kr * rx;
    let upy = ky - kr * ry;
    let upz = kz - kr * rz;
    const upn = Math.hypot(upx, upy, upz);
    upx /= upn;
    upy /= upn;
    upz /= upn;
    pose.up.x = upx;
    pose.up.y = upy;
    pose.up.z = upz;
    right.x = ry * upz - rz * upy;
    right.y = rz * upx - rx * upz;
    right.z = rx * upy - ry * upx;
    issVisual.x = issNow.x;
    issVisual.y = issNow.y;
    issVisual.z = issNow.z;
  };

  /** The scripted changes of frame `f`. */
  const script = (f) => {
    // A Starlink close by tracked, its dot as drawn this frame.
    const starlink = 70_010;
    if (f === 40) state._trackedNorad = starlink;
    if (f === 60) state._trackedNorad = null;
    // A tracked object with a stale sample: its course from SGP4, cached.
    if (f === 70) state._trackedNorad = 70_752;
    if (f === 80) state._trackedNorad = null;
    if (f === 85) state._trackedNorad = ISS_DOCKED_IDS[1];
    if (f === 95) state._trackedNorad = null;
    if (f === 100) hiddenClasses.add('debris');
    if (f === 110) hiddenClasses.delete('debris');
    if (f === 115) state._params.classes = { ...state._params.classes };
    if (f === 120)
      for (const id of catalog.keys()) if (id % 7 === 0) cockpitHidden.add(id);
    if (f === 130) cockpitHidden.clear();
    // The world clock jumps a minute.
    if (f === 140) worldMs += 60_000;
    if (f === 180) state._catalogRevision += 1;
    const tracked = state._trackedNorad;
    if (tracked !== null && points.get(tracked)) {
      const p = points.get(tracked);
      trackedDot.pos.x = p.x;
      trackedDot.pos.y = p.y;
      trackedDot.pos.z = p.z;
      trackedDot.atMs = state._lastReckonMs;
      trackedDotState = trackedDot;
    } else trackedDotState = null;
  };

  return {
    vs: null,
    state,
    catalog,
    points,
    record,
    getRing: () => ring,
    get iconSetId() {
      return iconSetId;
    },
    /** Build and attach the sprites: separate from the scene for profiles. */
    attach() {
      const vs = create({ state, services: {}, parts });
      vs._attach(viewer);
      this.vs = vs;
      return vs;
    },
    /** Run frame `f` (from 0, once each, in order). */
    step(f) {
      frame = f;
      worldMs += FRAME_MS;
      if (events) script(f);
      if (f % RECKON_EVERY === 0) reckonAll();
      placeEye();
      this.vs._updateViewSprites(10_000 + f * FRAME_MS);
      if (put) {
        put(
          'after',
          renderRequests,
          this.vs._issSpritePx(),
          this.vs._activeCountForTest(),
          state._trackedNorad === null
            ? null
            : this.vs._cardClearPx(state._trackedNorad),
        );
        for (const id of [ISS_NORAD, TIANGONG_NORAD, 70_010, 70_752])
          put(this.vs._spritePx(id));
      }
    },
    /** What the last frames recorded, taken. */
    take: () => record.splice(0),
  };
}
