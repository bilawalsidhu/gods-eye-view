import * as Cesium from 'cesium';
import { holdContinuousRender, releaseContinuousRender } from '../renderGovernor.js';
import { isRateLimitedOutcome, resolveAnnotationTarget } from './annotationResolver.js';

if (typeof window !== 'undefined' && !window.__CESIUM__) window.__CESIUM__ = Cesium;

let _seq = 0;
const COLORS = new Set(['primary', 'amber', 'cyan', 'green', 'red']);

const ENTITY_KINDS = new Set(['building', 'compound', 'district', 'street', 'point_feature']);
const DEFAULT_TTL_MS = 22_000;
const FADE_MS = 1200;

const MAX_LIVE_ANNOTATIONS = 120;

const OUTLINE_RETRY_DELAYS_MS = [8000, 25000];
const OUTLINE_UPGRADE_CONCURRENCY = 2;

export async function resolveOutlineWithRetry(resolveOutline, {
  delaysMs = OUTLINE_RETRY_DELAYS_MS,
  isStale = () => false,
  waitFn = wait,
} = {}) {
  let retriedRateLimit = false;
  for (let attempt = 0; ; attempt += 1) {
    let fp;
    try {
      fp = await resolveOutline();
    } catch {
      fp = null;
    }
    if (isRateLimitedOutcome(fp)) {

      if (retriedRateLimit || attempt >= delaysMs.length) return undefined;
      const retryAfterMs = Number.isFinite(fp.retryAfterMs) ? fp.retryAfterMs : 0;
      await waitFn(Math.max(retryAfterMs, delaysMs[attempt]));
      if (isStale()) return undefined;
      retriedRateLimit = true;
      continue;
    }
    if (fp !== undefined) return fp;
    if (attempt >= delaysMs.length) return undefined;
    await waitFn(delaysMs[attempt]);
    if (isStale()) return undefined;
  }
}

export function normalizeTargetKey(target) {
  const raw = String(target ?? '').trim().toLowerCase();
  if (!raw) return null;
  const head = raw.split(',')[0].trim();
  return head || raw;
}

export function createAnnotationEngine({
  viewer,
  renderer,
  outlineRetryDelaysMs = OUTLINE_RETRY_DELAYS_MS,
  resolveTarget = resolveAnnotationTarget,
}) {
  /** @type {Map<string, object>} live annotations keyed by id */
  const annotations = new Map();
  let tickHandle = null;
  let assistFlightUntil = 0;

  let generation = 0;
  const activeControllers = new Set();

  const outlineQueue = [];
  let activeOutlineUpgrades = 0;

  const outlineListeners = new Set();

  function emitOutlineEvent(evt) {
    for (const listener of outlineListeners) {
      try { listener(evt); } catch {                                                     }
    }
  }

  function abortPending() {
    for (const c of activeControllers) { try { c.abort(); } catch {             } }
    activeControllers.clear();
  }

  function dropQueuedOutlineUpgrades() {
    while (outlineQueue.length) {
      const task = outlineQueue.shift();
      if (task.anno._outlineTask === task) task.anno._outlineTask = null;
      releaseController(task.controller);
    }
  }

  function retainController(c) {
    c._retain = (c._retain || 0) + 1;
    activeControllers.add(c);
  }
  function releaseController(c) {
    c._retain = (c._retain || 0) - 1;
    if (c._retain <= 0) activeControllers.delete(c);
  }

  function syncAnnotationHold() {
    if (annotations.size > 0) holdContinuousRender('annotations');
    else releaseContinuousRender('annotations');
  }

  /**
   * Undo a renderer add that threw PART-WAY through. The renderers build a mark
   * across two sub-renderers / several DOM inserts, so a throw can leave world
   * geometry or an SVG group behind that the engine's map rollback alone cannot
   * reach — and the next annotate of the same geometry would then stack a fresh
   * mark over the orphan. remove() tolerates partial and absent state, so this
   * is safe to call unconditionally; it must never mask the original failure.
   * (review round 2)
   * @param {object} anno
   * @returns {void}
   */
  function rollbackRendererState(anno) {
    try {
      renderer.remove(anno);
    } catch {                                                                     }
  }

  function ensureTicking() {
    if (tickHandle != null) return;
    const tick = () => {
      const now = performance.now();
      let changed = false;
      let pending = false;
      for (const anno of annotations.values()) {
        const next = computeAlpha(anno, now);
        if (next !== anno.alpha) {
          anno.alpha = next;
          changed = true;
        }
        if (anno.alpha <= 0 && anno.expiring) {
          annotations.delete(anno.id);
          renderer.remove(anno);
          changed = true;
          continue;
        }
        if (pendingAnimation(anno, now)) pending = true;
      }
      if (changed) {
        renderer.sync(annotations);
        syncAnnotationHold();
      }

      if (annotations.size === 0 || !pending) {
        cancelAnimationFrame(tickHandle);
        tickHandle = null;
        return;
      }
      tickHandle = requestAnimationFrame(tick);
    };
    tickHandle = requestAnimationFrame(tick);
  }

  /**
   * Draw one or more annotations.
   *
   * @param {Array<object>} requests  Raw annotation specs from the voice tool.
   * @param {object} [opts]
   * @param {boolean} [opts.clearPrevious]
   * @param {boolean} [opts.persist]  Keep until cleared (default true).
   * @param {boolean} [opts.flyTo]    Frame the first resolved annotation.
   * @returns {Promise<{ok, drawn, failed, ids, results}>}
   */
  async function annotate(requests, opts = {}) {
    const list = Array.isArray(requests) ? requests : [requests];
    if (opts.clearPrevious) clear();

    const persist = opts.persist !== false;

    const controller = new AbortController();
    retainController(controller);
    const myGen = generation;
    const superseded = () => myGen !== generation || controller.signal.aborted;

    const results = [];
    const ids = [];
    let firstAnchor = null;
    let capped = false;

    const settled = await Promise.allSettled(list.map((spec) => resolveSpec(spec, controller.signal)));

    try {
      for (let i = 0; i < list.length; i += 1) {
        const spec = list[i];
        const outcome = settled[i];
        if (superseded()) break;
        try {
          if (outcome.status === 'rejected') throw outcome.reason;
          const resolved = outcome.value;
          if (!resolved) {
            results.push(failResult(spec, 'could not resolve location'));
            continue;
          }
          const anno = buildAnnotation(spec, resolved, persist);

          const dup = findDuplicate(anno);
          if (dup) {
            const labelChanged = String(dup.label || '').trim().toLowerCase() !== String(anno.label || '').trim().toLowerCase();
            const colorChanged = (dup.color || 'primary') !== (anno.color || 'primary');
            if (labelChanged || colorChanged) {

              if (anno.pendingOutline && !anno.ring && dup.ring) {
                anno.ring = dup.ring;
                anno.footprintKind = dup.footprintKind || null;
                anno.buildingHeight = dup.buildingHeight || null;
                anno.synthesized = Boolean(dup.synthesized);
                anno.anchor = { ...dup.anchor };
              }
              annotations.delete(dup.id);
              annotations.set(anno.id, anno);
              syncAnnotationHold();
              try {
                renderer.remove(dup);
                renderer.add(anno);
              } catch (swapError) {

                rollbackRendererState(anno);
                annotations.delete(anno.id);
                syncAnnotationHold();
                throw swapError;
              }
              ids.push(anno.id);
              if (!firstAnchor) firstAnchor = anno;
              if (typeof resolved.resolveOutline === 'function') {
                startOutlineUpgrade(anno, resolved.resolveOutline, myGen, controller);
              }
              results.push({ ...okResult(anno, resolved, anno.id), duplicate: true });
            } else {

              if (persist) { dup.ttlMs = null; } else { dup.createdAt = performance.now(); dup.ttlMs = anno.ttlMs; }
              dup.expiring = false;
              dup.fadeStart = null;
              ids.push(dup.id);
              if (!firstAnchor) firstAnchor = dup;

              if (!dup.ring && typeof resolved.resolveOutline === 'function') {
                startOutlineUpgrade(dup, resolved.resolveOutline, myGen, controller);
              }

              results.push({ ...okResult(anno, resolved, dup.id), duplicate: true });
            }
            continue;
          }

          if (annotations.size >= MAX_LIVE_ANNOTATIONS) {
            capped = true;
            results.push(failResult(spec, 'annotation limit reached'));
            continue;
          }
          annotations.set(anno.id, anno);
          syncAnnotationHold();
          try {
            renderer.add(anno);
          } catch (addError) {

            rollbackRendererState(anno);
            annotations.delete(anno.id);
            syncAnnotationHold();
            throw addError;
          }
          ids.push(anno.id);
          if (!firstAnchor) firstAnchor = anno;

          if (typeof resolved.resolveOutline === 'function') {
            startOutlineUpgrade(anno, resolved.resolveOutline, myGen, controller);
          }
          results.push(okResult(anno, resolved, anno.id));
        } catch (error) {
          if (superseded()) break;
          results.push(failResult(spec, error?.message || 'annotation failed', Array.isArray(error?.failedTargets) ? error.failedTargets : null));
        }
      }
    } finally {
      releaseController(controller);
    }

    if (superseded()) {
      return { ok: false, drawn: 0, failed: results.length, ids: [], results, aborted: true };
    }

    if (ids.length) {
      renderer.sync(annotations);
      ensureTicking();
    }
    if (opts.flyTo && firstAnchor) frameAnnotation(firstAnchor);
    else if (ids.length) ensureMarksVisible(ids);

    const drawn = results.filter((r) => r.ok).length;
    return {
      ok: drawn > 0,
      drawn,
      failed: results.length - drawn,
      ids,
      results,
      capped,
    };
  }

  async function resolveSpec(spec, signal) {
    const type = normalizeType(spec?.type);
    if (type === 'route') {
      const points = Array.isArray(spec.points) ? spec.points : [];
      if (points.length < 2) throw new Error('a route needs at least 2 waypoints');
      const resolvedPts = [];
      const failed = [];
      for (const pt of points) {
        const name = pt.target ?? pt.name ?? null;
        const r = await resolveTarget({
          viewer,
          target: name,
          latitude: pt.latitude,
          longitude: pt.longitude,
          screenX: pt.screenX,
          screenY: pt.screenY,
          footprint: false,
          signal,
        });
        if (r) resolvedPts.push(r);
        else failed.push(name || 'a waypoint');
      }

      if (failed.length) {

        const err = new Error('could not locate one or more route waypoints');
        err.failedTargets = failed;
        throw err;
      }

      const mode = normalizeMode(spec.mode);
      const routed = await fetchRoute(resolvedPts.map((p) => [p.lon, p.lat]), mode, signal);
      if (routed) {
        return {
          path: routed.geometry.map(([lon, lat]) => ({ lon, lat, height: 0 })),
          distanceM: routed.distanceM,
          durationS: routed.durationS,
          mode,
          source: resolvedPts[0].source,
          fallback: false,
        };
      }

      let straight = 0;
      for (let i = 1; i < resolvedPts.length; i += 1) straight += greatCircleM(resolvedPts[i - 1], resolvedPts[i]);
      return { path: resolvedPts, distanceM: straight, durationS: null, mode, source: resolvedPts[0].source, fallback: true };
    }
    if (type === 'arrow') {
      const from = await resolveTarget({
        viewer,
        target: spec.target,
        latitude: spec.latitude,
        longitude: spec.longitude,
        screenX: spec.screenX,
        screenY: spec.screenY,
        footprint: false,
        signal,
      });
      const to = await resolveTarget({
        viewer,
        target: spec.toTarget,
        latitude: spec.toLatitude,
        longitude: spec.toLongitude,
        screenX: spec.toScreenX,
        screenY: spec.toScreenY,
        footprint: false,
        signal,
      });
      if (!from || !to) {

        const failed = [];
        if (!from) failed.push(spec.target || 'the origin');
        if (!to) failed.push(spec.toTarget || 'the destination');

        const err = new Error('could not locate one or both arrow endpoints');
        err.failedTargets = failed;
        throw err;
      }
      return { from, to, distanceM: greatCircleM(from, to), source: from.source };
    }
    const wantFootprint = type === 'area' ? spec.footprint !== false : Boolean(spec.footprint);
    return resolveTarget({
      viewer,
      target: spec.target,
      latitude: spec.latitude,
      longitude: spec.longitude,
      screenX: spec.screenX,
      screenY: spec.screenY,
      footprint: wantFootprint,
      intent: spec.intent === 'around_the_thing' ? 'around_the_thing' : 'the_thing',
      entityKind: ENTITY_KINDS.has(spec?.entityKind) ? spec.entityKind : null,

      labelHint: typeof spec?.label === 'string' ? spec.label : null,

      deferFootprint: wantFootprint,
      signal,
    });
  }

  function startOutlineUpgrade(anno, resolveOutline, myGen, controller) {
    if (anno._outlineTask) return;
    anno.pendingOutline = true;
    retainController(controller);
    const task = { anno, resolveOutline, myGen, controller };
    anno._outlineTask = task;
    outlineQueue.push(task);
    drainOutlineQueue();
  }

  function drainOutlineQueue() {
    while (activeOutlineUpgrades < OUTLINE_UPGRADE_CONCURRENCY && outlineQueue.length) {
      const task = outlineQueue.shift();
      const stale = task.myGen !== generation
        || task.controller.signal.aborted
        || !annotations.has(task.anno.id);
      if (stale) {
        if (task.anno._outlineTask === task) task.anno._outlineTask = null;
        releaseController(task.controller);
        continue;
      }
      activeOutlineUpgrades += 1;
      runOutlineUpgrade(task);
    }
  }

  async function runOutlineUpgrade(task) {
    const { anno, resolveOutline, myGen, controller } = task;
    try {
      let fp = null;

      fp = await resolveOutlineWithRetry(resolveOutline, {
        delaysMs: outlineRetryDelaysMs,
        isStale: () => myGen !== generation || controller.signal.aborted || !annotations.has(anno.id),
      });
      if (myGen !== generation || controller.signal.aborted) return;
      if (!annotations.has(anno.id)) return;
      anno.pendingOutline = false;
      if (fp) {
        anno.ring = fp.ring;
        anno.footprintKind = fp.footprintKind || null;
        anno.buildingHeight = fp.buildingHeight || null;
        anno.synthesized = Boolean(fp.synthesized);

        if (Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) {
          anno.anchor = {
            lon: fp.lon,
            lat: fp.lat,
            height: Number.isFinite(fp.height) ? fp.height : anno.anchor.height,
          };
        }

        renderer.update(anno);

        for (const other of annotations.values()) {
          if (other.id === anno.id || other.type !== 'area' || other.pendingOutline) continue;
          if (!other.anchor || Math.abs(other.anchor.lon - anno.anchor.lon) >= 5e-4
            || Math.abs(other.anchor.lat - anno.anchor.lat) >= 5e-4) continue;
          if (Boolean(other.synthesized) !== Boolean(anno.synthesized)) continue;
          if ((other.footprintKind || null) !== (anno.footprintKind || null)) continue;
          if (!ringsEqual(other.ring, anno.ring)) continue;
          annotations.delete(other.id);
          renderer.remove(other);
        }
      }
      renderer.sync(annotations);

      emitOutlineEvent({
        id: anno.id,
        label: anno.label || null,
        target: anno.targetKey || null,
        status: fp ? 'resolved' : 'failed',
        ...(fp && anno.synthesized ? { approximate: true } : {}),
      });
    } finally {
      if (anno._outlineTask === task) anno._outlineTask = null;
      releaseController(controller);
      activeOutlineUpgrades -= 1;
      drainOutlineQueue();
    }
  }

  function okResult(anno, resolved, id) {
    return {
      ok: true,
      id,
      type: anno.type,
      label: anno.label,
      latitude: round5(anno.anchor.lat),
      longitude: round5(anno.anchor.lon),
      resolvedVia: resolved.source,
      outline: Boolean(anno.ring),

      ...(anno.pendingOutline ? { outlinePending: true } : {}),

      ...(anno.synthesized ? { approximate: true } : {}),

      ...(anno.type === 'route'
        ? { fallback: Boolean(anno.fallback), mode: anno.mode, distanceM: anno.distanceM, durationS: anno.durationS }
        : {}),
    };
  }

  function findDuplicate(anno) {
    if (!anno.anchor) return null;
    const near = (a, b) => a && b && Math.abs(a.lon - b.lon) < 5e-4 && Math.abs(a.lat - b.lat) < 5e-4;

    const ringSame = ringsEqual;
    const pathSame = (a, b) => {
      const la = a ? a.length : 0; const lb = b ? b.length : 0;
      if (la !== lb) return false;
      for (let i = 0; i < la; i++) if (!near(a[i], b[i])) return false;
      return true;
    };
    for (const ex of annotations.values()) {
      if (ex.type !== anno.type || !ex.anchor) continue;

      if (!near(ex.anchor, anno.anchor)) continue;

      if (anno.type === 'area') {
        if (anno.pendingOutline || ex.pendingOutline) {

          if (!anno.targetKey || !ex.targetKey) continue;
          if (anno.targetKey !== ex.targetKey) continue;
          if ((ex.intentKey || 'thing') !== (anno.intentKey || 'thing')) continue;
        } else {
          if (Boolean(ex.synthesized) !== Boolean(anno.synthesized)) continue;
          if ((ex.footprintKind || null) !== (anno.footprintKind || null)) continue;
          if (!ringSame(ex.ring, anno.ring)) continue;
        }
      } else if (anno.type === 'arrow') {
        if (!near(ex.to, anno.to)) continue;
      } else if (anno.type === 'route') {
        if ((ex.mode || null) !== (anno.mode || null)) continue;
        if (!pathSame(ex.path, anno.path)) continue;
      } else {

        const sameLabel = String(ex.label || '').trim().toLowerCase() === String(anno.label || '').trim().toLowerCase();
        if (!sameLabel) continue;
      }
      return ex;
    }
    return null;
  }

  function buildAnnotation(spec, resolved, persist) {
    const type = normalizeType(spec?.type);
    const id = `anno-${++_seq}`;
    const color = COLORS.has(spec?.color) ? spec.color : 'primary';
    const label = cleanLabel(spec?.label) || resolved?.label || resolved?.from?.label || null;
    const now = performance.now();

    const base = {
      id,
      type,
      color,
      label,
      createdAt: now,
      ttlMs: persist ? null : (Number(spec?.ttlMs) || DEFAULT_TTL_MS),
      alpha: 0,
      bornAt: now,
      expiring: false,
    };

    if (type === 'route') {
      const path = resolved.path.map((p) => ({ lon: p.lon, lat: p.lat, height: p.height }));
      return {
        ...base,
        label: composeRouteLabel(base.label, resolved.distanceM, resolved.durationS, resolved.mode, resolved.fallback),
        anchor: path[0],
        to: null,
        path,
        ring: null,
        mode: resolved.mode || null,
        distanceM: resolved.distanceM ?? null,
        durationS: resolved.durationS ?? null,
        fallback: Boolean(resolved.fallback),
      };
    }

    if (type === 'arrow') {
      return {
        ...base,
        label: appendDistance(base.label, resolved.distanceM),
        anchor: { lon: resolved.from.lon, lat: resolved.from.lat, height: resolved.from.height },
        to: { lon: resolved.to.lon, lat: resolved.to.lat, height: resolved.to.height },
        ring: null,
      };
    }

    return {
      ...base,
      anchor: { lon: resolved.lon, lat: resolved.lat, height: resolved.height },
      to: null,
      ring: resolved.ring || null,
      footprintKind: resolved.footprintKind || null,
      buildingHeight: resolved.buildingHeight || null,
      synthesized: Boolean(resolved.synthesized),

      pendingOutline: typeof resolved.resolveOutline === 'function',

      targetKey: normalizeTargetKey(spec?.target),
      intentKey: spec?.intent === 'around_the_thing' ? 'around' : 'thing',

      viewport: resolved.viewport || null,
    };
  }

  function clear() {

    generation += 1;
    abortPending();
    dropQueuedOutlineUpgrades();
    if (!annotations.size) return;
    for (const anno of annotations.values()) renderer.remove(anno);
    annotations.clear();
    renderer.sync(annotations);
    syncAnnotationHold();
  }

  function fadeOutAll() {
    const now = performance.now();
    for (const anno of annotations.values()) {
      anno.expiring = true;
      anno.ttlMs = 0;
      anno.fadeStart = now;
    }
    ensureTicking();
  }

  function ensureMarksVisible(markIds) {
    try {

      if (performance.now() < assistFlightUntil) return;
      const marks = markIds.map((id) => annotations.get(id)).filter(Boolean);
      if (!marks.length) return;
      const points = [];
      for (const m of marks) {
        if (m.anchor) points.push(m.anchor);
        if (m.to) points.push(m.to);
      }
      if (!points.length || points.some((p) => isPointOnScreen(p))) return;
      console.log(`[Annotations] auto-framing ${marks.length} off-screen mark(s)`);
      assistFlightUntil = performance.now() + 2600;
      if (marks.length === 1) {
        frameAnnotation(marks[0]);
        return;
      }
      const cart = points.map((p) => Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.height || 0));
      const sphere = Cesium.BoundingSphere.fromPoints(cart);
      viewer.camera.flyToBoundingSphere(sphere, {
        offset: new Cesium.HeadingPitchRange(
          viewer.camera.heading,
          Cesium.Math.toRadians(-35),
          Math.max(900, sphere.radius * 2.6),
        ),
        duration: 1.6,
      });
    } catch {

    }
  }

  function isPointOnScreen(p) {
    try {
      const camera = viewer.camera;
      const pos = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.height || 0);
      const cv = camera.frustum.computeCullingVolume(camera.position, camera.direction, camera.up);
      if (cv.computeVisibility(new Cesium.BoundingSphere(pos, 1)) === Cesium.Intersect.OUTSIDE) return false;
      const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, camera.position);
      return occluder.isPointVisible(pos);
    } catch {
      return true;
    }
  }

  function frameAnnotation(anno) {
    try {
      const target = anno.to
        ? { lon: (anno.anchor.lon + anno.to.lon) / 2, lat: (anno.anchor.lat + anno.to.lat) / 2 }
        : anno.anchor;

      const range = anno.ring ? ringRange(anno.ring) : (viewportRange(anno.viewport) || 600);
      viewer.camera.flyToBoundingSphere(
        new Cesium.BoundingSphere(
          Cesium.Cartesian3.fromDegrees(target.lon, target.lat, anno.anchor.height || 0),
          range,
        ),
        {
          offset: new Cesium.HeadingPitchRange(
            viewer.camera.heading,
            Cesium.Math.toRadians(-35),
            range * 2.4,
          ),
          duration: 1.8,
        },
      );
    } catch {

    }
  }

  const engine = {
    annotate,
    clear,
    fadeOutAll,
    count: () => annotations.size,
    list: () => Array.from(annotations.values()),

    onOutlineEvent(listener) {
      if (typeof listener !== 'function') return () => {};
      outlineListeners.add(listener);
      return () => outlineListeners.delete(listener);
    },

    async demo() {
      return annotate([
        { type: 'highlight', target: 'Palace of Fine Arts, San Francisco', label: 'Palace of Fine Arts', color: 'amber' },
        { type: 'area', target: 'Presidio of San Francisco', label: 'The Presidio (former Army base)', color: 'green', footprint: true },
        { type: 'pin', target: 'Letterman Digital Arts Center, San Francisco', label: 'ILM / Lucasfilm', color: 'cyan' },
        { type: 'arrow', target: 'Palace of Fine Arts, San Francisco', toTarget: 'Marina District, San Francisco', label: 'next to the Marina' },
      ], { flyTo: true, clearPrevious: true, persist: true });
    },

    async tour() {
      clear();
      flyTo({ lon: -122.4486, lat: 37.7960, height: 520, heading: 0, pitch: -26, duration: 3 });
      await wait(3200);
      await annotate([{ type: 'highlight', target: 'Palace of Fine Arts, San Francisco', label: 'Palace of Fine Arts', color: 'amber' }], { persist: true });
      await wait(2600);
      await annotate([{ type: 'arrow', target: 'Palace of Fine Arts, San Francisco', toTarget: 'Marina Green, San Francisco', label: 'next to the Marina', color: 'cyan' }], { persist: true });
      await wait(2600);
      flyTo({ lon: -122.4545, lat: 37.7880, height: 1500, heading: 18, pitch: -32, duration: 3 });
      await wait(3200);
      await annotate([{ type: 'area', target: 'Presidio of San Francisco', label: 'The Presidio — a former Army base', color: 'green', footprint: true }], { persist: true });
      await wait(2800);
      await annotate([{ type: 'pin', target: 'Letterman Digital Arts Center, San Francisco', label: 'ILM / Lucasfilm', color: 'red' }], { persist: true });
      await wait(2600);
      await annotate([{ type: 'route', color: 'amber', label: 'Crissy Field shoreline', points: [
        { target: 'Palace of Fine Arts, San Francisco' },
        { target: 'Crissy Field, San Francisco' },
        { target: 'Fort Point, San Francisco' },
      ] }], { persist: true });
      return { ok: true, steps: 6 };
    },
  };

  function flyTo({ lon, lat, height, heading = 0, pitch = -30, duration = 2.5 }) {
    try {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(lon, lat, height),
        orientation: {
          heading: Cesium.Math.toRadians(heading),
          pitch: Cesium.Math.toRadians(pitch),
          roll: 0,
        },
        duration,
      });
    } catch {

    }
  }

  return engine;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ringsEqual(a, b) {
  const la = a ? a.length : 0;
  const lb = b ? b.length : 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) {
    if (Math.abs(a[i][0] - b[i][0]) >= 1e-5 || Math.abs(a[i][1] - b[i][1]) >= 1e-5) return false;
  }
  return true;
}

function specTargets(spec) {
  const type = normalizeType(spec?.type);
  if (type === 'route' && Array.isArray(spec?.points)) {
    return spec.points.map((p) => p?.target ?? p?.name).filter(Boolean);
  }
  if (type === 'arrow') {
    return [spec?.target, spec?.toTarget].filter(Boolean);
  }
  return spec?.target ? [spec.target] : [];
}

function failResult(spec, error, failedTargets) {
  const targets = (failedTargets && failedTargets.length) ? failedTargets : specTargets(spec);
  return {
    ok: false,
    label: spec?.label || spec?.target || targets[0] || null,
    target: spec?.target ?? null,
    failedTargets: targets.length ? targets : null,
    error,
  };
}

function normalizeType(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'area' || t === 'polygon' || t === 'outline' || t === 'compound') return 'area';
  if (t === 'route' || t === 'path' || t === 'line') return 'route';
  if (t === 'arrow' || t === 'vector' || t === 'connector') return 'arrow';
  if (t === 'label' || t === 'callout' || t === 'text') return 'label';
  if (t === 'pin' || t === 'marker' || t === 'point') return 'pin';
  return 'highlight';
}

function computeAlpha(anno, now) {
  const inT = (now - anno.bornAt) / 260;
  const fadeIn = inT >= 1 ? 1 : Math.max(0, inT);

  if (anno.ttlMs == null && !anno.expiring) return fadeIn;

  const fadeStart = anno.fadeStart != null
    ? anno.fadeStart
    : anno.createdAt + (anno.ttlMs || 0);
  if (now < fadeStart) return fadeIn;
  const out = 1 - (now - fadeStart) / FADE_MS;
  if (out <= 0) anno.expiring = true;
  return Math.max(0, Math.min(fadeIn, out));
}

function pendingAnimation(anno, now) {
  if (now - anno.bornAt < 260) return true;
  if (anno.expiring) return true;
  if (anno.ttlMs != null) {
    const fadeStart = anno.fadeStart != null ? anno.fadeStart : anno.createdAt + (anno.ttlMs || 0);
    return now < fadeStart + FADE_MS;
  }
  return false;
}

const VIEWPORT_ASSIST_RANGE_CAP_M = 120000;

function viewportRange(vp) {
  if (!vp?.low || !vp?.high) return null;
  try {
    const span = Cesium.Cartesian3.distance(
      Cesium.Cartesian3.fromDegrees(vp.low.longitude, vp.low.latitude),
      Cesium.Cartesian3.fromDegrees(vp.high.longitude, vp.high.latitude),
    );
    return Number.isFinite(span) && span > 0
      ? Math.max(300, Math.min(span * 0.7, VIEWPORT_ASSIST_RANGE_CAP_M))
      : null;
  } catch {
    return null;
  }
}

function ringRange(ring) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const [lon, lat] of ring) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const span = Cesium.Cartesian3.distance(
    Cesium.Cartesian3.fromDegrees(minLon, minLat),
    Cesium.Cartesian3.fromDegrees(maxLon, maxLat),
  );
  return Math.max(300, span * 0.7);
}

function cleanLabel(label) {
  const text = String(label || '').trim();
  return text ? text.slice(0, 80) : null;
}

function round5(n) {
  return Number.isFinite(n) ? Math.round(n * 1e5) / 1e5 : null;
}

function normalizeMode(m) {
  const t = String(m || '').toLowerCase();
  if (t === 'car' || t === 'drive' || t === 'driving') return 'car';
  if (t === 'bike' || t === 'cycle' || t === 'cycling' || t === 'bicycle') return 'bike';
  return 'foot';
}

async function fetchRoute(coordPairs, mode, externalSignal) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), 13000);
  try {
    const coords = coordPairs.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');
    const res = await fetch(`/api/route?profile=${mode}&coords=${encodeURIComponent(coords)}`, { signal: controller.signal });
    const data = await res.json();
    if (data?.ok && Array.isArray(data.geometry) && data.geometry.length >= 2) return data;
  } catch {                                                                              } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
  return null;
}

function greatCircleM(a, b) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const la1 = toRad(a.lat);
  const la2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatDistance(m) {
  if (!Number.isFinite(m)) return null;
  if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`;
  return `${Math.round(m / 10) * 10} m`;
}

function composeRouteLabel(baseLabel, distM, durS, mode, fallback) {
  const dist = formatDistance(distM);
  if (!dist) return baseLabel;
  const min = Number.isFinite(durS) ? Math.max(1, Math.round(durS / 60)) : null;
  const word = mode === 'car' ? 'drive' : mode === 'bike' ? 'ride' : 'walk';

  let metrics;
  if (fallback) metrics = `${dist} · direct line (no route)`;
  else metrics = min != null ? `${dist} · ${min} min ${word}` : dist;
  return baseLabel ? `${baseLabel} — ${metrics}` : metrics;
}

function appendDistance(baseLabel, distM) {
  const dist = formatDistance(distM);
  if (!dist) return baseLabel;
  return baseLabel ? `${baseLabel} — ${dist}` : dist;
}
