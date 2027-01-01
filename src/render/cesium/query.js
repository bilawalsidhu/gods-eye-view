/**
 * @module render/cesium/query
 * @description The Cesium renderer's query port
 * (`src/render/contract/query.d.ts`) over a scene and the draw sets drawn
 * in it: picks of draw-set items (by their pick ids), projection, rays and
 * height samples that see through the sets not drawn as ground.
 *
 * Built over a scene by `createCesiumPorts`, and on its own over a Cesium
 * viewer with no renderer bound, when code first asks
 * `findQuery` for one (`rendererOf.js`): then it answers over that viewer's
 * draw sets (`findDraw`), so a layer's height samples can see through its
 * own sets.
 */
import * as Cesium from 'cesium';
import {
  heightsFor,
  holdFrameCredits,
  releaseFrameCredits,
  restoreFrameCamera,
} from './heights.js';
import { canvasSizeOf } from './canvasSize.js';
import { findDraw, provideUnboundQuery } from '../rendererOf.js';
import { pickEllipsoidAt, pickRayAt, toCartesian } from './common.js';
import { unboundDrawPart } from './draw.js';
import { drawHitOf } from './drawHit.js';
import { rememberPick } from './pickMemo.js';
import { createSceneOcclusionTest } from './sceneOcclusionProbe.js';
import {
  createDepthReadback,
  depthReadbackSupported,
} from './depthReadback.js';
import { tilesetWithin } from './tilesetReach.js';

/** Each query port's own teardown (`disposeCesiumQuery`). */
const teardowns = new WeakMap();

/**
 * Stop a query port made by `createCesiumQuery`: its pending
 * `pickPositionsAsync` reads resolve null and free what they hold on the GPU,
 * and later calls answer null.
 * @param {import('../contract/query').QueryPort} query
 */
export function disposeCesiumQuery(query) {
  teardowns.get(query)?.();
}

/** Each query port's answer to `surfaceWithin`. */
const reaches = new WeakMap();

/**
 * Whether any surface a height is read from (`sampleHeightNow`) may lie
 * within `reachM` metres of `point`, for a caller about to sample one: false
 * only when none can, known without waiting for the GPU as a sample does.
 * True too wherever it cannot be told: the globe or a set drawn as ground
 * is part of the surface asked for, or terrain alone is.
 * @param {import('../contract/query').QueryPort} query One made by `createCesiumQuery`.
 * @param {{x: number, y: number, z: number}} point ECEF.
 * @param {number} reachM
 * @param {{against?: 'surface'|'tiles'|'terrain'}} [options]
 * @returns {boolean}
 */
export function surfaceWithin(
  query,
  point,
  reachM,
  { against = 'surface' } = {},
) {
  return reaches.get(query)?.(point, reachM, against) ?? true;
}

/** The fewest things a bounded drill looks through (`QueryPort.drillPick`). */
const DRILL_DEPTH = 16;

/**
 * The query capabilities a Cesium scene has: depth picks, height samples
 * and ray casts all need depth textures, which `pickPositionSupported` and
 * `sampleHeightSupported` report.
 * @param {object} scene
 * @returns {string[]}
 */
export function queryCapabilities(scene) {
  const found = [];
  // The occlusion test reads the same depth a depth pick does.
  if (scene.pickPositionSupported) found.push('pickPosition', 'occlusionTest');
  if (scene.sampleHeightSupported)
    found.push('sampleHeight', 'finestHeights', 'rayCast');
  return found;
}

/**
 * @param {{scene: object, camera?: object, draw: {sets: Map<string, object>,
 *   version: () => number}, capabilities: ReadonlySet<string>}} options
 *   `draw`: the draw port's part (`createCesiumDraw`) whose sets it picks
 *   and sees through, read on each query; `capabilities` gate the members that need them.
 * @returns {import('../contract/query').QueryPort}
 */
export function createCesiumQuery({
  scene,
  camera = scene.camera,
  draw: drawPart,
  capabilities,
}) {
  const screen = (x, y) => new Cesium.Cartesian2(x, y);
  const ecef = (c) => (c ? { x: c.x, y: c.y, z: c.z } : null);
  const finite = (p) =>
    Number.isFinite(p?.x) && Number.isFinite(p?.y) && Number.isFinite(p?.z);
  const cesiumRay = (ray) =>
    new Cesium.Ray(toCartesian(ray.origin), toCartesian(ray.direction));

  /** The live set and item a picked object belongs to, or null. */
  function ownerOf(picked) {
    const id = picked?.id;
    if (!id || typeof id.set !== 'string') return null;
    const record = drawPart.sets.get(id.set);
    const item = record?.items.get(id.id);
    return record && item ? { record, item, id } : null;
  }

  const pickable = ({ record, item }) =>
    record.host?.show !== false &&
    record.spec.pickable !== false &&
    item.show !== false &&
    item.pickable !== false;

  const hitOf = ({ id }) => drawHitOf({ id });

  /**
   * The hits a picked object stands for: its item's, or for a cluster's
   * icon, one a member in the cluster's order (seed first), each at the
   * cluster's position (`ClusterSpec`); unpickable members left out.
   */
  function hitsOf(owner) {
    const cluster = owner.id.cluster;
    if (!cluster) return pickable(owner) ? [hitOf(owner)] : [];
    const { record } = owner;
    const hits = [];
    for (const id of cluster.ids) {
      const item = record.items.get(id);
      if (!item || !pickable({ record, item })) continue;
      hits.push({
        set: record.spec.id,
        id,
        ...(item.meta === undefined ? {} : { meta: item.meta }),
        surface: false,
        position: { ...cluster.position },
      });
    }
    return hits;
  }

  /** A query that throws answers nothing. */
  const quietly = (fn) => {
    try {
      return fn();
    } catch {
      return null;
    }
  };

  /**
   * The globe (or ellipsoid) under a pixel, as a surface hit. Where the
   * ellipsoid is under it, its position is the depth pick's (another pass
   * over the scene), made when first read. Where it is not, the depth pick
   * decides, unless nothing was picked there and no globe tile is on the
   * pixel's ray: the sky, with no pass. A depth pick that throws finds no
   * surface, so what was picked there is still read.
   */
  function surfaceHit(x, y, picked) {
    const ellipsoid = quietly(() => query.pickEllipsoid(x, y));
    if (!ellipsoid) {
      if (
        picked == null &&
        !quietly(() => query.pickGlobe(query.pickRay(x, y)))
      )
        return null;
      const position = quietly(() => query.pickPosition(x, y));
      return position ? { set: '', id: '', surface: true, position } : null;
    }
    let position;
    const hit = { set: '', id: '', surface: true };
    Object.defineProperty(hit, 'position', {
      enumerable: true,
      configurable: true,
      get() {
        position ??= quietly(() => query.pickPosition(x, y)) ?? ellipsoid;
        return position;
      },
    });
    return hit;
  }

  /**
   * The pickable draw-set items under a pixel, nearest first, once each (a
   * shape's fill and outline share one id). `untilForeign` stops at the first
   * thing that is not a draw-set item (a tile, the app's own primitives):
   * what is behind it is hidden. With a `limit`, Cesium looks through at
   * most `max(limit, 16)` things of any kind (each a pick pass), as the
   * contract bounds the work; without one, or with `unbounded` (a `pick`
   * looking under something unpickable), it picks until nothing is left.
   */
  function drill(
    x,
    y,
    { width = 3, height = 3, limit, untilForeign, unbounded = false } = {},
  ) {
    const hits = [];
    if (limit === 0) return hits;
    const seen = new Set();
    let drilled;
    holdFrameCredits(scene);
    try {
      drilled = scene.drillPick(
        screen(x, y),
        limit === undefined || unbounded
          ? undefined
          : Math.max(limit, DRILL_DEPTH),
        width,
        height,
      );
    } finally {
      releaseFrameCredits(scene);
    }
    for (const picked of drilled) {
      const owner = ownerOf(picked);
      if (!owner) {
        if (untilForeign) break;
        continue;
      }
      let full = false;
      for (const hit of hitsOf(owner)) {
        const key = `${hit.set}\u0000${hit.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(hit);
        if (limit !== undefined && hits.length >= limit) {
          full = true;
          break;
        }
      }
      if (full) break;
    }
    return hits;
  }

  // What height queries see through, by their items' pick ids: the sets not
  // drawn as ground, and the sets a caller excludes. Built once per change
  // to the sets, not per query. Each list's sets are kept beside it, with
  // the change they were read at, for `withoutSets` to hide.
  const seeThroughCache = new Map();
  const seeThroughSets = new WeakMap();
  let seeThroughVersion = -1;
  function seeThrough(exclude, { allSets = false } = {}) {
    if (seeThroughVersion !== drawPart.version()) {
      seeThroughCache.clear();
      seeThroughVersion = drawPart.version();
    }
    const key = `${allSets}\u0000${exclude?.join('\u0000') ?? ''}`;
    let out = seeThroughCache.get(key);
    if (!out) {
      out = [];
      const records = [];
      for (const record of drawPart.sets.values())
        if (
          allSets ||
          !record.spec.includeInHeightQueries ||
          exclude?.includes(record.spec.id)
        ) {
          records.push(record);
          for (const id of record.pickIds) out.push(id);
        }
      seeThroughCache.set(key, out);
      seeThroughSets.set(out, { records, version: seeThroughVersion });
    }
    return out;
  }

  /** Whether a set drawn as ground is in the scene, other than `exclude`. */
  function groundSets(exclude) {
    for (const record of drawPart.sets.values())
      if (
        record.spec.includeInHeightQueries &&
        record.host?.show !== false &&
        !exclude?.includes(record.spec.id)
      )
        return true;
    return false;
  }

  const heights = () => heightsFor(scene);
  const can = (capability) => capabilities.has(capability);
  /** `pickPositionsAsync`'s reads, made on first use. */
  let depthReadback = null;
  let disposed = false;
  const globeShown = () => Boolean(scene.globe?.show);

  /**
   * The draw sets' own collections (`host`, `retiring`), as of
   * `drawHostsVersion`: they hold the sets' items, never a tileset, so
   * `tilesetShown` does not open them (a set of models holds one per item).
   */
  let drawHosts = new WeakSet();
  let drawHostsVersion = -1;
  function isDrawHost(primitive) {
    if (drawHostsVersion !== drawPart.version()) {
      drawHosts = new WeakSet();
      for (const record of drawPart.sets.values()) {
        if (record.host) drawHosts.add(record.host);
        if (record.retiring) drawHosts.add(record.retiring);
      }
      drawHostsVersion = drawPart.version();
    }
    return drawHosts.has(primitive);
  }

  /** Whether a shown 3D tileset `host` holds, in collections too, `matches`. */
  function someTileset(host, matches) {
    const n = host?.length ?? 0;
    for (let i = 0; i < n; i++) {
      const primitive = host.get(i);
      if (!primitive || primitive.show === false) continue;
      if (primitive instanceof Cesium.Cesium3DTileset) {
        if (matches(primitive)) return true;
      } else if (
        primitive instanceof Cesium.PrimitiveCollection &&
        !isDrawHost(primitive) &&
        someTileset(primitive, matches)
      )
        return true;
    }
    return false;
  }

  const any = () => true;
  /** Whether `host` holds a shown 3D tileset, in collections too. */
  const tilesetShown = (host) => someTileset(host, any);

  /**
   * Whether the drawn surface is the globe alone: shown, with no 3D tiles
   * and no set drawn as ground (other than `exclude`) over it. Its height
   * is then the globe's, which Cesium reads from the tiles it draws; a
   * depth sample of the scene costs a draw and a read-back, and finds only
   * what is not ground (lines, models) besides.
   */
  const surfaceIsGlobe = (exclude) =>
    globeShown() && !tilesetShown(scene.primitives) && !groundSets(exclude);

  /**
   * `fn` with the globe hidden, so a pick or sample sees tiles and sets
   * alone. Synchronous: the globe is shown again before anything draws.
   */
  function withoutGlobe(fn) {
    if (!globeShown()) return fn();
    scene.globe.show = false;
    try {
      return fn();
    } finally {
      scene.globe.show = true;
    }
  }

  /**
   * The hosts `withoutSets` hid, each followed by its set, shown again once its
   * sample is done.
   */
  let hiddenHosts = [];
  const hide = (host, record) => {
    if (!host || host.show === false || host.isDestroyed?.()) return;
    host.show = false;
    hiddenHosts.push(host, record);
  };
  /** Show again what `hidden` hid, as each set now asks. */
  const showAgain = (hidden) => {
    for (let i = 0; i < hidden.length; i += 2)
      hidden[i].show = hidden[i + 1].spec.show !== false;
  };

  /**
   * `fn` with the sets seen through by `excluded` hidden whole, so a sample
   * renders past them in one pass. Seen through item by item instead, each
   * item hit costs another pass, and a line hit rebuilds every line of its
   * collection, as the scene hides a hit line alone. Synchronous: they are
   * shown again, as their sets now ask, before anything draws. A list read
   * before the sets last changed is seen through item by item, as its items
   * may no longer be all its sets draw; a sample inside another sees what
   * the outer one hid, unless it sees through it too.
   */
  function withoutSets(excluded, fn) {
    const seen = excluded && seeThroughSets.get(excluded);
    const current =
      seen?.records.length > 0 && seen.version === drawPart.version();
    const outer = hiddenHosts;
    if (!current && !outer.length) return fn();
    showAgain(outer);
    hiddenHosts = [];
    try {
      if (current)
        for (const record of seen.records) {
          hide(record.host, record);
          hide(record.retiring, record);
        }
      return fn();
    } finally {
      showAgain(hiddenHosts);
      hiddenHosts = outer;
      for (let i = 0; i < outer.length; i += 2) outer[i].show = false;
    }
  }

  /** A height now from what is loaded, against the surface asked for. */
  function heightNow(point, against, excluded) {
    if (against === 'terrain')
      return heights().now(point, { against: 'terrain' });
    const sample = () =>
      withoutSets(excluded, () => heights().now(point, { exclude: excluded }));
    return against === 'tiles' ? withoutGlobe(sample) : sample();
  }

  const close = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 0.01;
  const ellipsoidTerrain = () =>
    scene.terrainProvider instanceof Cesium.EllipsoidTerrainProvider;

  /**
   * Where a height came from, told apart by sampling again without the
   * ground sets and against the terrain alone.
   */
  function sourceOf(point, height, against, exclude) {
    const terrain = () => (ellipsoidTerrain() ? 'ellipsoid' : 'terrain');
    if (against === 'terrain') return terrain();
    if (groundSets(exclude)) {
      const bare = heightNow(
        point,
        against,
        seeThrough(exclude, { allSets: true }),
      );
      if (!close(bare, height)) return 'set';
    }
    if (against === 'tiles' || !globeShown()) return 'tiles';
    return close(heights().now(point, { against: 'terrain' }), height)
      ? terrain()
      : 'tiles';
  }

  /** `isOccluded`'s horizon, rebuilt when the eye or ellipsoid moves. */
  let occluder = null;
  let occluderEllipsoid = null;
  const occluderEye = new Cesium.Cartesian3(NaN, NaN, NaN);
  const occludedPoint = new Cesium.Cartesian3();
  /**
   * `isOccludedAt`'s horizon in numbers, worked out from the eye as Cesium's
   * `EllipsoidalOccluder` works it out: the ellipsoid's inverse radii
   * [0..2], the eye in its scaled space [3..5] and the squared distance to
   * its limb there [6].
   */
  const occluderNumbers = new Float64Array(7);
  /** The eye and ellipsoid `occluderNumbers` were last worked out for. */
  const numbersEye = new Cesium.Cartesian3(NaN, NaN, NaN);
  let numbersEllipsoid = null;
  /**
   * `occluderNumbers` for the eye and ellipsoid now, worked out again when
   * either has moved, as an `EllipsoidalOccluder` made for them works them
   * out (none is made: a moving eye would make one each frame).
   */
  function horizonNumbers() {
    const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
    const eye = camera.positionWC;
    const h = occluderNumbers;
    if (
      numbersEllipsoid !== ellipsoid ||
      !Cesium.Cartesian3.equals(numbersEye, eye)
    ) {
      numbersEllipsoid = ellipsoid;
      Cesium.Cartesian3.clone(eye, numbersEye);
      // As the occluder's `cameraPosition` does: the eye's components
      // times the inverse radii, and that point's squared length less one.
      const inverse = ellipsoid.oneOverRadii;
      h[0] = inverse.x;
      h[1] = inverse.y;
      h[2] = inverse.z;
      h[3] = numbersEye.x * h[0];
      h[4] = numbersEye.y * h[1];
      h[5] = numbersEye.z * h[2];
      h[6] = h[3] * h[3] + h[4] * h[4] + h[5] * h[5] - 1.0;
    }
    return h;
  }

  /** `project`'s scratch point and window position. */
  const projectedPoint = new Cesium.Cartesian3();
  const projectedWindow = new Cesium.Cartesian2();
  /** The scene as `worldToWindowCoordinates` reads it, its canvas size read
   *  once a tick (`canvasSize.js`), not up to three times a point. */
  const projectedScene = {
    get canvas() {
      return canvasSizeOf(scene);
    },
    get camera() {
      return scene.camera;
    },
    get frameState() {
      return scene.frameState;
    },
    get mapProjection() {
      return scene.mapProjection;
    },
  };

  /**
   * `worldToWindowCoordinates` for a batch in 3D: the same operations in
   * the same order (eye offset zero), so each point lands where the
   * per-point call puts it, bit for bit; NaN where it returns nothing.
   * @param {ArrayLike<number>} source - x, y, z per point.
   * @param {Float64Array|number[]} out - x, y per point.
   */
  function projectMany3d(source, out) {
    const size = canvasSizeOf(scene);
    const width = size.clientWidth;
    const height = size.clientHeight;
    const v = scene.camera.viewMatrix;
    const frustum = scene.camera.frustum;
    const m = frustum.projectionMatrix;
    const orthographic =
      frustum instanceof Cesium.OrthographicFrustum ||
      frustum instanceof Cesium.OrthographicOffCenterFrustum;
    const halfWidth = width * 0.5;
    const halfHeight = height * 0.5;
    const offsetX = 0.0 + halfWidth;
    const offsetY = 0.0 + halfHeight;
    for (let i = 0, j = 0; i + 2 < source.length; i += 3, j += 2) {
      const x = source[i];
      const y = source[i + 1];
      const z = source[i + 2];
      // Eye coordinates (Matrix4.multiplyByVector, w = 1).
      let ex = v[0] * x + v[4] * y + v[8] * z + v[12] * 1;
      let ey = v[1] * x + v[5] * y + v[9] * z + v[13] * 1;
      let ez = v[2] * x + v[6] * y + v[10] * z + v[14] * 1;
      const ew = v[3] * x + v[7] * y + v[11] * z + v[15] * 1;
      // The zero eye offset still adds 0 x normalize(eye), as Cesium does.
      // A point at the eye gives NaN here and in Cesium's release build,
      // the one shipped; only its debug build throws there instead.
      const length = Math.sqrt(ex * ex + ey * ey + ez * ez);
      const zx = 0 * (ex / length);
      const zy = 0 * (ey / length);
      const zz = 0 * (ez / length);
      ex += 0 + zx;
      ey += 0 + zy;
      ez += zz;
      // Clip coordinates.
      const cx = m[0] * ex + m[4] * ey + m[8] * ez + m[12] * ew;
      const cy = m[1] * ex + m[5] * ey + m[9] * ez + m[13] * ew;
      const cz = m[2] * ex + m[6] * ey + m[10] * ez + m[14] * ew;
      const cw = m[3] * ex + m[7] * ey + m[11] * ez + m[15] * ew;
      if (cz < 0 && !orthographic) {
        out[j] = NaN;
        out[j + 1] = NaN;
        continue;
      }
      // Perspective divide, then the viewport transform.
      const nx = cx / cw;
      const ny = cy / cw;
      const nz = cz / cw;
      out[j] = halfWidth * nx + 0 * ny + 0 * nz + offsetX;
      out[j + 1] = height - (0 * nx + halfHeight * ny + 0 * nz + offsetY);
    }
  }

  const query = {
    pick(x, y, window = {}) {
      const width = window.width ?? 3;
      const height = window.height ?? 3;
      let picked;
      holdFrameCredits(scene);
      try {
        picked = scene.pick(screen(x, y), width, height);
      } finally {
        releaseFrameCredits(scene);
      }
      rememberPick(scene, x, y, width, height, picked);
      const owner = ownerOf(picked);
      const [hit] = owner ? hitsOf(owner) : [];
      if (hit) return hit;
      // Something unpickable is on top: the first pickable item under it,
      // unless something else hides it.
      if (owner) {
        const [under] = drill(x, y, {
          ...window,
          limit: 1,
          untilForeign: true,
          unbounded: true,
        });
        if (under) return under;
      }
      return surfaceHit(x, y, picked);
    },
    drillPick: (x, y, options = {}) =>
      drill(x, y, { ...options, untilForeign: false }),
    pickPosition(x, y) {
      if (!can('pickPosition') || !scene.pickPositionSupported) return null;
      holdFrameCredits(scene);
      try {
        return ecef(scene.pickPosition(screen(x, y)));
      } finally {
        releaseFrameCredits(scene);
      }
    },
    pickEllipsoid(x, y) {
      return ecef(pickEllipsoidAt(scene, camera, x, y));
    },
    pickGlobe(ray) {
      return ecef(scene.globe?.pick(cesiumRay(ray), scene));
    },
    pickRay(x, y) {
      const ray = pickRayAt(scene, camera, x, y);
      if (!ray) return null;
      return { origin: ecef(ray.origin), direction: ecef(ray.direction) };
    },
    project(position, out = undefined) {
      projectedPoint.x = position.x;
      projectedPoint.y = position.y;
      projectedPoint.z = position.z;
      const s = Cesium.SceneTransforms.worldToWindowCoordinates(
        projectedScene,
        projectedPoint,
        projectedWindow,
      );
      if (!s) return null;
      // Written into `out` when given, so a per-frame caller allocates nothing.
      const at = out !== null && typeof out === 'object' ? out : {};
      at.x = s.x;
      at.y = s.y;
      return at;
    },
    projectMany(source, out) {
      // In 3D the scene's own projection, its arithmetic step for step
      // (`SceneTransforms.worldToWindowCoordinates`), with the matrices and
      // the canvas size read once for the batch, not once per point.
      if (scene.frameState?.mode === Cesium.SceneMode.SCENE3D) {
        projectMany3d(source, out);
        return;
      }
      const p = projectedPoint;
      const s = projectedWindow;
      for (let i = 0, j = 0; i + 2 < source.length; i += 3, j += 2) {
        p.x = source[i];
        p.y = source[i + 1];
        p.z = source[i + 2];
        const w = Cesium.SceneTransforms.worldToWindowCoordinates(
          projectedScene,
          p,
          s,
        );
        out[j] = w ? w.x : NaN;
        out[j + 1] = w ? w.y : NaN;
      }
    },
    isOccluded(position) {
      // One occluder per eye and ellipsoid, and one scratch point, so a
      // per-frame pass over many labels allocates nothing.
      const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
      const eye = camera.positionWC;
      if (
        !occluder ||
        occluderEllipsoid !== ellipsoid ||
        !Cesium.Cartesian3.equals(occluderEye, eye)
      ) {
        occluder = new Cesium.EllipsoidalOccluder(ellipsoid, eye);
        occluderEllipsoid = ellipsoid;
        Cesium.Cartesian3.clone(eye, occluderEye);
      }
      occludedPoint.x = position.x;
      occludedPoint.y = position.y;
      occludedPoint.z = position.z;
      return !occluder.isPointVisible(occludedPoint);
    },
    /**
     * `isOccluded` of the point in `xyz[0..2]`: for a per-contact caller
     * that has its point in numbers. A point read here, where points of every
     * kind are read, would have each number boxed.
     * @param {Float64Array} xyz
     */
    isOccludedAt(xyz) {
      const h = horizonNumbers();
      // `occluder.isPointVisible` of the point, the same sums in the same
      // order on numbers: Cesium's vector functions, shared by every caller
      // in the app, box each number they read from a point.
      const tx = xyz[0] * h[0] - h[3];
      const ty = xyz[1] * h[1] - h[4];
      const tz = xyz[2] * h[2] - h[5];
      const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
      const limb = h[6];
      return limb < 0
        ? dot > 0
        : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb;
    },
    /**
     * The seven numbers `isOccludedAt` tests a point with, for this eye,
     * into `out[0..6]`: the ellipsoid's inverse radii, the eye in its scaled
     * space and the squared distance to its limb there. A caller testing
     * many points for one eye works `isOccludedAt`'s sums on them itself.
     * @param {Float64Array} out
     * @returns {true}
     */
    horizonInto(out) {
      const h = horizonNumbers();
      for (let i = 0; i < 7; i++) out[i] = h[i];
      return true;
    },
    sampleHeightNow(point, { against = 'surface', exclude } = {}) {
      // Terrain answers from the globe's own tiles, without depth textures.
      if (against === 'terrain') return heightNow(point, against);
      if (!can('sampleHeight')) return null;
      // The surface, when the globe is all of it, is the terrain's height.
      if (against === 'surface' && surfaceIsGlobe(exclude))
        return heightNow(point, 'terrain');
      return heightNow(point, against, seeThrough(exclude));
    },
    /**
     * Cesium streams the finest tiles for every sample, `mostDetailed` or
     * not. Against `tiles` it streams them, then samples them with the
     * globe hidden, which only a synchronous sample can do.
     */
    async sampleHeight(points, { against = 'surface', exclude } = {}) {
      if (!can('sampleHeight')) return points.map(() => null);
      const excluded = seeThrough(exclude);
      let found = await heights().batch(
        points,
        against === 'terrain' ? { against: 'terrain' } : { exclude: excluded },
      );
      if (against === 'tiles')
        found = points.map((point) => heightNow(point, 'tiles', excluded));
      const lod = can('finestHeights') ? 'finest' : 'visible';
      return found.map((height, i) =>
        height === null
          ? null
          : {
              height,
              confidence: 1,
              source: sourceOf(points[i], height, against, exclude),
              lod,
            },
      );
    },
    async clampToSurface(positions, options = {}) {
      const points = positions.map((p) => {
        const c =
          finite(p) && Cesium.Cartographic.fromCartesian(toCartesian(p));
        return c
          ? {
              lon: Cesium.Math.toDegrees(c.longitude),
              lat: Cesium.Math.toDegrees(c.latitude),
            }
          : null;
      });
      const samples = await query.sampleHeight(
        points.map((p) => p ?? { lon: NaN, lat: NaN }),
        options,
      );
      return samples.map((sample, i) =>
        sample && points[i]
          ? ecef(
              Cesium.Cartesian3.fromDegrees(
                points[i].lon,
                points[i].lat,
                sample.height,
              ),
            )
          : null,
      );
    },
    async rayCast(
      ray,
      { against = 'surface', exclude, maxDistance = Infinity } = {},
    ) {
      if (!can('rayCast')) return null;
      const r = cesiumRay(ray);
      let position;
      if (against === 'terrain') position = scene.globe?.pick(r, scene);
      else {
        const cast = () => scene.pickFromRay(r, seeThrough(exclude))?.position;
        holdFrameCredits(scene);
        try {
          position = against === 'tiles' ? withoutGlobe(cast) : cast();
        } finally {
          releaseFrameCredits(scene);
          restoreFrameCamera(scene);
        }
      }
      if (!position) return null;
      return Cesium.Cartesian3.distance(r.origin, position) <= maxDistance
        ? ecef(position)
        : null;
    },
  };
  // `surfaceWithin`'s point and reach, kept: it is asked every frame.
  let reachPoint = null;
  let reachM = 0;
  const inReach = (tileset) => tilesetWithin(tileset, reachPoint, reachM);
  reaches.set(query, (point, reach, against) => {
    if (
      against === 'terrain' ||
      (against !== 'tiles' && globeShown()) ||
      (scene.verticalExaggeration ?? 1) !== 1 ||
      groundSets()
    )
      return true;
    reachPoint = point;
    reachM = reach;
    try {
      return someTileset(scene.primitives, inReach);
    } finally {
      reachPoint = null;
    }
  });
  // Present exactly with the capability, as the contract types it.
  if (can('pickPosition')) {
    const pickPositionsAsync = (points) => {
      if (disposed || !can('pickPosition') || !depthReadbackSupported(scene))
        return null;
      depthReadback ??= createDepthReadback(scene);
      const attempt = (pick) => {
        try {
          return pick();
        } catch {
          return null;
        }
      };
      // The ellipsoid and globe picks a caller falls back to, taken with the
      // camera of the frame the depth comes from. A finite ellipsoid hit is
      // on the surface, so the globe is asked only where the ellipsoid misses.
      const surfaces = (x, y) => {
        const ellipsoid = attempt(() => query.pickEllipsoid(x, y));
        return {
          ellipsoid,
          globe: finite(ellipsoid)
            ? null
            : attempt(() => query.pickGlobe(query.pickRay(x, y))),
        };
      };
      return depthReadback.read(points, surfaces).then(
        (answers) =>
          answers?.map(({ position, ellipsoid, globe }) => ({
            position: ecef(position),
            ellipsoid,
            globe,
          })) ?? null,
      );
    };
    query.pickPositionsAsync = pickPositionsAsync;
  }
  // Only where the scene keeps the depth it tests against.
  if (can('occlusionTest'))
    query.occlusionTest = () => createSceneOcclusionTest(scene);
  teardowns.set(query, () => {
    disposed = true;
    depthReadback?.destroy();
    depthReadback = null;
  });
  return query;
}

/** No draw sets, while a viewer has no draw port. */
const NO_SETS = new Map();

// A Cesium viewer with no renderer bound to it gets a
// query port over its scene when code first asks `findQuery` for one,
// answering over the draw sets drawn through `findDraw` on the same viewer
// (looked up on each query, which makes the viewer's draw port if it has
// none yet: a layer may draw after it asks for the query port).
provideUnboundQuery((viewer) => {
  const scene = viewer.scene;
  // By shape, not `instanceof`: the viewer may come from another
  // copy of Cesium.
  if (
    typeof scene?.pick !== 'function' ||
    typeof scene.drillPick !== 'function' ||
    typeof scene.camera?.pickEllipsoid !== 'function'
  )
    return null;
  const part = () => unboundDrawPart(findDraw(viewer));
  const port = createCesiumQuery({
    scene,
    draw: {
      get sets() {
        return part()?.sets ?? NO_SETS;
      },
      version: () => part()?.version() ?? 0,
    },
    capabilities: new Set(queryCapabilities(scene)),
  });
  return { port, dispose: () => disposeCesiumQuery(port) };
});
