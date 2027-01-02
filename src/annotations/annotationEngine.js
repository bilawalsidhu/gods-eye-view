import { isUnavailableCapability } from '../sources/capability.js';
import { defaultGeospatial } from '../search/defaults.js';
import { cameraOf, findCamera, findQuery } from '../render/rendererOf.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { sphereFromPoints } from '../geo/sphere.js';
import { distance, hypot3, toRadians, wrapLongitude } from '../geo/vector.js';
import { greatCircleMeters } from '../geoDistance.js';
import { cleanReach, reachPolygons, reachRadiusKm } from '../data/reachArea.js';
import { reachTitle } from '../ui/reachText.js';
import {
  holdContinuousRender,
  releaseContinuousRender,
  governorRequestRender,
} from '../renderGovernor.js';
import {
  isRateLimitedOutcome,
  resolveAnnotationTarget,
  sampleGroundHeight,
} from './annotationResolver.js';
import {
  AREA_SHAPES,
  pathLengthM,
  ringAreaM2,
  ringCentroid,
} from './drawMode.js';
import {
  createWorkTrace,
  phaseTiming,
  recordWorkSlice,
} from '../sources/phaseTiming.js';
import { formatAreaText, formatDistanceText } from '../data/distanceFormat.js';
import { ANNOTATION_COLORS, HIGHLIGHT_COLOR } from './annotationPalette.js';
import { drawMarkAt } from './drawMarks.js';

/**
 * Annotation engine — the voice agent's "whiteboard" over the 3D world.
 *
 * Responsibilities:
 *   - resolve voice annotation requests (names → world anchors + footprints)
 *   - own annotation state and the ephemeral fade-out lifecycle
 *   - delegate drawing to a pluggable renderer (world-space or screen-space)
 *
 * The data model is always world-anchored (lon/lat), so annotations track the
 * camera and persist across moves regardless of which renderer draws them.
 */

let _seq = 0;
const COLORS = new Set([...ANNOTATION_COLORS, HIGHLIGHT_COLOR]);
// Entity FACTS the voice model may attach to an annotation (annotate_map.entityKind) —
// what kind of thing the target IS, routing the resolver (e.g. point_feature keeps a
// monument point-first). Unknown values are dropped, never guessed.
const ENTITY_KINDS = new Set([
  'building',
  'compound',
  'district',
  'street',
  'point_feature',
]);
const DEFAULT_TTL_MS = 22_000;
const FADE_MS = 1200;
// Hard ceiling on simultaneously-live marks. Protects against a runaway voice
// session (or a bad model call that keeps appending) from accumulating unbounded
// Cesium entities + SVG nodes. Persistent marks accumulate until cleared.
const MAX_LIVE_ANNOTATIONS = 120;
// Deferred-outline retry backoff. A TRANSIENT Overpass failure (slow mirror, network
// blip) aborts the client fetch, but the /api/overpass proxy keeps the upstream
// request going and caches the late completion — so a re-run ~8 s later is usually a
// warm cache hit, and one more at ~25 s covers a genuinely slow mirror. A DEFINITIVE
// no-polygon answer is never retried.
const OUTLINE_RETRY_DELAYS_MS = [8000, 25000];
const OUTLINE_UPGRADE_CONCURRENCY = 2;

/**
 * Run a deferred-outline resolver with transient-retry backoff. Tri-state contract
 * (same as resolveAnnotationTarget's resolveOutline):
 *   footprint object — resolved;
 *   null            — DEFINITIVE no-polygon (never retried; the honest point stands);
 *   undefined       — TRANSIENT failure (re-run once per delaysMs entry, then give up);
 *   rate-limit object — OVERPASS THROTTLE (one retry, honoring Retry-After + ladder).
 * `signal` cancels backoff waits; `isStale()` guards each continuation so a
 * cleared/superseded board stops retrying immediately. A thrown resolver counts as
 * definitive — the pre-retry catch→point behavior. Exported for tests.
 */
export async function resolveOutlineWithRetry(
  resolveOutline,
  {
    delaysMs = OUTLINE_RETRY_DELAYS_MS,
    isStale = () => false,
    waitFn = wait,
    signal,
  } = {},
) {
  let retriedRateLimit = false;
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted || isStale()) return undefined;
    let fp;
    try {
      fp = await resolveOutline();
    } catch {
      fp = null; // hard failure — definitive, keep the honest point
    }
    if (signal?.aborted || isStale()) return undefined;
    if (isUnavailableCapability(fp)) return fp;
    if (isRateLimitedOutcome(fp)) {
      // A throttle gets one deliberately spaced retry. If that retry is throttled
      // too, stop this mark's outline task instead of replaying the batch storm.
      if (retriedRateLimit || attempt >= delaysMs.length) return undefined;
      const retryAfterMs = Number.isFinite(fp.retryAfterMs)
        ? fp.retryAfterMs
        : 0;
      await waitFn(Math.max(retryAfterMs, delaysMs[attempt]), signal);
      if (signal?.aborted || isStale()) return undefined;
      retriedRateLimit = true;
      continue;
    }
    if (fp !== undefined) return fp;
    if (attempt >= delaysMs.length) return undefined; // transient budget exhausted
    await waitFn(delaysMs[attempt], signal);
    if (signal?.aborted || isStale()) return undefined; // board cleared/superseded mid-backoff
  }
}

/**
 * Pending-phase dedup key for a NAMED target: lowercased, trimmed, and stripped of
 * trailing comma-separated locality qualifiers — so "California" and "California,
 * United States" are the same asked-for THING while their outlines resolve. Identity
 * becomes GEOMETRY the moment the outline lands; this key is only the stand-in while
 * geometry is unknown. Exported for tests.
 */
export function normalizeTargetKey(target) {
  const raw = String(target ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  const head = raw.split(',')[0].trim();
  return head || raw;
}

export function createAnnotationEngine({
  placeSearch = defaultGeospatial,
  viewer,
  renderer,
  outlineRetryDelaysMs = OUTLINE_RETRY_DELAYS_MS,
  resolveTarget = resolveAnnotationTarget,
}) {
  /** @type {Map<string, object>} live annotations keyed by id */
  const annotations = new Map();
  let destroyed = false;
  let selectedId = null;
  let undoSnapshot = null;
  let tickHandle = null;
  let assistFlightUntil = 0; // camera-assist debounce (see ensureMarksVisible)
  // Generation token + in-flight fetch controllers guard against clear / new-topic
  // races: a slow resolve belonging to a superseded annotate() call must never
  // draw after a clear() (or after a newer clearPrevious) has wiped the board.
  let generation = 0;
  const activeControllers = new Set();
  const buildingInstalls = new WeakMap();
  // Outline upgrades are intentionally narrower than the concurrent anchor phase:
  // points render immediately, then expensive Overpass continuations drain FIFO.
  const outlineQueue = [];
  let activeOutlineUpgrades = 0;
  // Deferred-outline lifecycle listeners (the voice layer): notified ONCE per upgrade
  // task with the FINAL outcome — resolved or failed — so narration that said
  // "tracing the boundary now" can later honestly confirm or correct itself.
  const outlineListeners = new Set();
  // Told whenever the set of marks, or one mark's look, changes (Draw's list).
  const changeListeners = new Set();
  const notifyChange = () => {
    for (const listener of changeListeners) {
      try {
        listener();
      } catch {
        /* one listener's failure must not stop the others */
      }
    }
  };
  const dispatchBoardEvent = (name, detail) => {
    if (
      typeof window === 'undefined' ||
      typeof window.dispatchEvent !== 'function' ||
      typeof CustomEvent === 'undefined'
    )
      return;
    try {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      /* listener errors must not break board mutations */
    }
  };

  function emitOutlineEvent(evt) {
    for (const listener of outlineListeners) {
      try {
        listener(evt);
      } catch {
        /* a listener error must never break the upgrade */
      }
    }
  }

  function abortPending() {
    for (const c of activeControllers) {
      try {
        c.abort();
      } catch {
        /* no-op */
      }
    }
    activeControllers.clear();
  }

  function dropQueuedOutlineUpgrades() {
    while (outlineQueue.length) {
      const task = outlineQueue.shift();
      if (task.anno._outlineTask === task) task.anno._outlineTask = null;
      releaseController(task.controller);
    }
  }

  // A controller stays abortable (in activeControllers) while its annotate() call OR any
  // progressive outline-upgrade task it spawned is still running — clear() must be able to
  // abort in-flight Overpass fetches even after the tool result has already returned.
  function retainController(c) {
    c._retain = (c._retain || 0) + 1;
    activeControllers.add(c);
  }
  function releaseController(c) {
    c._retain = (c._retain || 0) - 1;
    if (c._retain <= 0) activeControllers.delete(c);
  }

  const motionQuery =
    globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
  const prefersReducedMotion = () =>
    Boolean(
      globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')
        ?.matches,
    );

  // Only non-manual directional routes drive a per-frame WebGL animation
  // (`flow` shader uniform in `worldAnnotationRenderer.js`). Settled pins,
  // highlights, arrows, labels, areas, buildings, and manual lines are static
  // on the globe; their fades, building ground probes, and board edits ask
  // for single frames on demand so a board of settled static marks lets the
  // scene idle at 0 FPS.
  function needsContinuousRender(anno) {
    if (!anno || anno.hidden) return false;
    return (
      anno.type === 'route' &&
      Array.isArray(anno.path) &&
      anno.path.length >= 2 &&
      !anno.manual &&
      !prefersReducedMotion()
    );
  }

  function syncAnnotationHold() {
    let continuous = false;
    for (const anno of annotations.values()) {
      if (needsContinuousRender(anno)) {
        continuous = true;
        break;
      }
    }
    // The dashes flow on every frame drawn, at the Display Frame rate.
    if (continuous) holdContinuousRender('annotations');
    else releaseContinuousRender('annotations');
  }

  const onReducedMotionChange = () => {
    if (destroyed) return;
    renderer.sync(annotations);
    syncAnnotationHold();
    governorRequestRender('annotations');
  };
  if (motionQuery) {
    if (typeof motionQuery.addEventListener === 'function')
      motionQuery.addEventListener('change', onReducedMotionChange);
    else if (typeof motionQuery.addListener === 'function')
      motionQuery.addListener(onReducedMotionChange);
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
      removeRendered(anno);
    } catch {
      /* the renderer is already in a bad way; the original error wins */
    }
  }

  function removeRendered(anno) {
    if (anno._pendingReplacement) {
      const replacement = anno._pendingReplacement;
      anno._pendingReplacement = null;
      retainCleanup(anno, replacement);
    }
    let failure;
    try {
      cleanupRetired(anno);
    } catch (error) {
      failure = error;
    }
    try {
      renderer.remove(anno);
    } catch (error) {
      failure ||= error;
    }
    if (failure) {
      anno.cleanupPending = true;
      throw failure;
    }
    delete anno.cleanupPending;
  }

  function retainCleanup(owner, route) {
    const retired = (owner._retiredRoutes ||= new Set());
    for (const previous of route._retiredRoutes || [])
      if (previous !== owner) retired.add(previous);
    delete route._retiredRoutes;
    if (route._pendingReplacement && route._pendingReplacement !== owner)
      retired.add(route._pendingReplacement);
    route._pendingReplacement = null;
    if (route !== owner) retired.add(route);
  }

  function cleanupRetired(anno) {
    let failure;
    for (const route of anno._retiredRoutes || []) {
      try {
        renderer.remove(route);
        anno._retiredRoutes.delete(route);
      } catch (error) {
        failure ||= error;
      }
    }
    if (failure) {
      anno.cleanupPending = true;
      throw failure;
    }
    delete anno.cleanupPending;
  }

  function cancelReplacement(anno) {
    if (!anno._pendingReplacement) return;
    const replacement = anno._pendingReplacement;
    anno._pendingReplacement = null;
    retainCleanup(anno, replacement);
    try {
      cleanupRetired(anno);
    } catch {
      /* cleanup-only ownership remains visible; active authority is revoked */
    }
  }

  function installOptions(
    anno,
    controller,
    myGen,
    current = () => annotations.get(anno.id) === anno,
  ) {
    return {
      signal: controller.signal,
      isCurrent: () =>
        !destroyed &&
        myGen === generation &&
        !controller.signal.aborted &&
        current(),
    };
  }

  function beginBuildingInstall(anno) {
    let settle;
    const record = {
      settled: new Promise((resolve) => {
        settle = resolve;
      }),
      accepted: false,
      error: null,
    };
    buildingInstalls.set(anno, record);
    record.finish = () => {
      if (buildingInstalls.get(anno) === record) buildingInstalls.delete(anno);
      settle();
    };
    return record;
  }

  function installedOutcome(anno, outcome) {
    if (outcome?.status === 'cancelled')
      throw new Error('Annotation installation cancelled');
    anno.pendingOutline = false;
    if (outcome?.status === 'timeout') {
      anno.ring = null;
      anno.polygons = null;
      anno.footprintKind = null;
      anno.outlineUnavailable = true;
      renderer.update(anno);
    }
  }

  function ensureTicking() {
    if (destroyed || tickHandle != null) return;
    const tick = () => {
      const now = performance.now();
      let changed = false;
      let pending = false; // any mark still fading in / out, or with a TTL fade ahead
      let expired = false;
      for (const anno of annotations.values()) {
        const next = computeAlpha(anno, now);
        if (next !== anno.alpha) {
          anno.alpha = next;
          changed = true;
        }
        if (anno.alpha <= 0 && anno.expiring) {
          try {
            removeRendered(anno);
            annotations.delete(anno.id);
            if (selectedId === anno.id) {
              selectedId = null;
              dispatchBoardEvent('gev:annotation-deselected', { id: anno.id });
            }
            changed = true;
            expired = true;
          } catch {
            // Leave failed cleanup addressable without stopping every other mark's tick.
            anno.cleanupPending = true;
          }
          continue;
        }
        if (pendingAnimation(anno, now)) pending = true;
      }
      if (changed) {
        renderer.sync(annotations);
        syncAnnotationHold();
        // The frame that takes a just-hidden mark off: with every mark hidden
        // the hold is gone, and nothing else would draw it.
        governorRequestRender('annotations');
      }
      if (expired) notifyChange();
      // Stop once the board is STABLE — persistent marks (persist=true is the default)
      // finish fading in after ~260ms and never change again, so without this the loop
      // would spin O(N) every frame forever. ensureTicking() restarts on the next
      // add() or fadeOutAll().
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
   * @param {AbortSignal} [opts.signal] Caller lifetime for this mutation.
   * @param {() => boolean} [opts.isCurrent] Whether the caller still owns the board mutation.
   * @param {string} [opts.owner] Marks that belong to a feature, not to the
   *   person (a workflow run's results): they have their own mark limit, stay
   *   out of `list()`, `count()`, clear and undo, and never move the camera.
   *   The owner removes them by id.
   * @param {boolean} [opts.restore] Putting a saved board back: a manual
   *   request's `id` is kept when no live mark has it, so whatever was saved
   *   against that id still finds its mark, and `hidden: true` keeps it
   *   hidden from its first frame. A restore never moves the camera.
   * @returns {Promise<{ok, drawn, failed, ids, results}>}
   */
  async function annotate(requests, opts = {}) {
    if (destroyed)
      return {
        ok: false,
        drawn: 0,
        failed: 0,
        ids: [],
        results: [],
        error: 'destroyed',
      };
    const list = (Array.isArray(requests) ? requests : [requests]).map(
      promoteStreetHighlight,
    );
    const owner =
      typeof opts.owner === 'string' && opts.owner ? opts.owner : null;
    if (opts.clearPrevious && !owner) clear({ recordUndo: false }); // bumps generation + aborts older pending work

    const persist = opts.persist !== false;
    // Per-call cancellation: bumped/aborted by any later clear() or destroy().
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(opts.signal?.reason);
    opts.signal?.addEventListener?.('abort', abortFromCaller, { once: true });
    if (opts.signal?.aborted) abortFromCaller();
    retainController(controller);
    const myGen = generation;
    const superseded = () =>
      myGen !== generation ||
      controller.signal.aborted ||
      (typeof opts.isCurrent === 'function' && !opts.isCurrent());

    const results = [];
    const ids = [];
    const installations = [];
    // Result slots an installation settles; only these are re-validated after the await.
    const installed = new Set();
    const trackBuildingInstall = (
      anno,
      resolved,
      spec,
      completion,
      ownership,
      duplicate = false,
    ) => {
      anno.pendingOutline = true;
      ensureTicking();
      const index = results.length;
      results.push(null);
      installed.add(index);
      const record = beginBuildingInstall(anno);
      installations.push(
        Promise.resolve(completion)
          .then((outcome) => {
            if (!ownership.isCurrent())
              throw new Error('Annotation superseded');
            installedOutcome(anno, outcome);
            results[index] = {
              ...okResult(anno, resolved, anno.id),
              ...(duplicate ? { duplicate: true } : {}),
            };
            if (
              typeof resolved.resolveOutline === 'function' &&
              !anno.outlineUnavailable
            )
              startOutlineUpgrade(
                anno,
                resolved.resolveOutline,
                myGen,
                controller,
              );
            record.accepted = true;
          })
          .catch((error) => {
            // i18n-ignore: structured annotation tool diagnostic, not UI text.
            record.error = error?.message || 'Annotation installation failed';
            anno.pendingOutline = false;
            anno.outlineUnavailable = true;
            try {
              removeRendered(anno);
              if (annotations.get(anno.id) === anno)
                annotations.delete(anno.id);
            } catch {
              /* keep failed cleanup addressable */
            }
            syncAnnotationHold();
            governorRequestRender('annotations');
            results[index] = failResult(
              spec,
              error?.message || 'Annotation installation failed',
            );
          })
          .finally(record.finish),
      );
    };
    let firstAnchor = null;
    let capped = false;

    // Resolve ALL items CONCURRENTLY (each resolveSpec is a chain of slow geocode/Overpass/Places
    // fetches). Serial awaits made a list of monuments take ~a minute and time out the voice call.
    // allSettled gives per-item error isolation (one failed item never aborts the batch); the
    // mutation pass below then runs in ORDER, so de-dup, the synchronous live-cap check, and output
    // order are all preserved exactly as the old serial loop had them.
    // A named place the near-view guard refuses is reported with its far
    // match (name and distance), never placed: whether the person meant it
    // is for the caller to judge, asking again with flyTo to place it.
    const farMatches = list.map(() => []);
    const settled = await Promise.allSettled(
      list.map((spec, i) =>
        resolveSpec(spec, controller.signal, opts.flyTo === true, (match) =>
          farMatches[i].push(match),
        ),
      ),
    );

    try {
      for (let i = 0; i < list.length; i += 1) {
        const spec = list[i];
        const outcome = settled[i];
        if (superseded()) break;
        try {
          if (outcome.status === 'rejected') throw outcome.reason; // resolution threw → same path as before
          const resolved = outcome.value;
          if (!resolved) {
            results.push(
              withFarMatches(
                failResult(spec, 'could not resolve location'),
                farMatches[i],
              ),
            );
            continue;
          }
          const anno = buildAnnotation(
            spec,
            resolved,
            persist,
            owner,
            opts.restore === true,
          );
          // De-dup: the voice model re-narrates the same places across turns, and
          // annotations now accumulate by default — so without this, "Presidio" / "Marina"
          // pile up into duplicate stacked labels. A live mark that is semantically the SAME
          // (same type+anchor AND equivalent geometry — keyed on GEOMETRY, not label/color, so
          // "Marina" and "Marina District" collapse) is refreshed or replaced in place, never
          // stacked. De-dup runs BEFORE the cap so a re-narration still refreshes when full.
          const dup = findDuplicate(anno);
          if (dup) {
            // The same circle asked again may now name its aircraft, or not.
            if (anno.reach) dup.reach = anno.reach;
            // A persistent mark (kept search, voice, or manual) is never downgraded
            // to transient — nor given a TTL — by a subsequent plain search matching
            // the same place.
            if (!dup.transient) {
              anno.transient = false;
              if (dup.ttlMs == null) anno.ttlMs = null;
            }
            const labelChanged =
              String(dup.label || '')
                .trim()
                .toLowerCase() !==
              String(anno.label || '')
                .trim()
                .toLowerCase();
            const colorChanged =
              (dup.color || 'primary') !== (anno.color || 'primary');
            if (labelChanged || colorChanged) {
              if (selectedId === dup.id) {
                anno.selected = true;
                selectedId = anno.id;
              }
              // Same place + shape, but a NEW label and/or color ("Marina" → "Marina District",
              // or a recolor) → replace in place so the latest caption/color wins (count
              // unchanged, so no cap concern; no stale copy stacked underneath).
              // A progressive replacement inherits the dup's already-resolved geometry so an
              // outline never visibly vanishes during a recaption; its own upgrade (below)
              // refreshes it — usually instantly from the footprint cache.
              if (
                anno.pendingOutline &&
                !anno.ring &&
                dup.ring &&
                !dup.pendingOutline
              ) {
                anno.ring = dup.ring;
                anno.polygons = dup.polygons || null;
                anno.footprintKind = dup.footprintKind || null;
                anno.buildingHeight = dup.buildingHeight || null;
                anno.synthesized = Boolean(dup.synthesized);
                anno.anchor = { ...dup.anchor };
              }
              if (anno.ring?.length >= 3 && anno.footprintKind === 'building') {
                if (dup.pendingOutline) {
                  // No valid old volume exists: replace its pending point and its task,
                  // so an older installation failure cannot erase the newer intent.
                  removeRendered(dup);
                  annotations.delete(dup.id);
                  annotations.set(anno.id, anno);
                  syncAnnotationHold();
                  const ownership = installOptions(anno, controller, myGen);
                  try {
                    const completion = renderer.add(anno, ownership);
                    trackBuildingInstall(
                      anno,
                      resolved,
                      spec,
                      completion,
                      ownership,
                      true,
                    );
                  } catch (error) {
                    rollbackRendererState(anno);
                    annotations.delete(anno.id);
                    syncAnnotationHold();
                    throw error;
                  }
                  continue;
                }
                // A recaption inherits the current mark's visible opacity while sampling.
                anno.alpha = dup.alpha;
                cancelReplacement(dup);
                dup._pendingReplacement = anno;
                const ownership = installOptions(
                  anno,
                  controller,
                  myGen,
                  () =>
                    annotations.get(dup.id) === dup &&
                    dup._pendingReplacement === anno,
                );
                let completion;
                try {
                  completion = renderer.add(anno, {
                    ...ownership,
                    pendingVisible: false,
                  });
                } catch (error) {
                  if (dup._pendingReplacement === anno)
                    dup._pendingReplacement = null;
                  try {
                    removeRendered(anno);
                  } catch {
                    retainCleanup(dup, anno);
                  }
                  throw error;
                }
                const index = results.length;
                results.push(null);
                installed.add(index);
                anno.pendingOutline = true;
                installations.push(
                  Promise.resolve(completion)
                    .then((outcome) => {
                      if (!ownership.isCurrent())
                        throw new Error('Replacement superseded');
                      if (outcome?.status === 'timeout')
                        throw new Error(
                          'Building refresh timed out; previous outline retained',
                        );
                      installedOutcome(anno, outcome);
                      // No await between releasing the old slot and reserving its successor.
                      dup._pendingReplacement = null;
                      retainCleanup(anno, dup);
                      annotations.delete(dup.id);
                      annotations.set(anno.id, anno);
                      syncAnnotationHold();
                      governorRequestRender('annotations');
                      ensureTicking();
                      try {
                        cleanupRetired(anno);
                      } catch {
                        /* new route is valid; report pending old-route cleanup */
                      }
                      results[index] = {
                        ...okResult(anno, resolved, anno.id),
                        duplicate: true,
                      };
                      if (typeof resolved.resolveOutline === 'function')
                        startOutlineUpgrade(
                          anno,
                          resolved.resolveOutline,
                          myGen,
                          controller,
                        );
                    })
                    .catch((error) => {
                      if (dup._pendingReplacement === anno)
                        dup._pendingReplacement = null;
                      try {
                        removeRendered(anno);
                      } catch {
                        // Keep failed partial replacement cleanup reachable through the old slot.
                        if (annotations.get(dup.id) === dup)
                          retainCleanup(dup, anno);
                      }
                      results[index] = failResult(
                        spec,
                        error?.message || 'Building refresh failed',
                      );
                    }),
                );
                continue;
              }
              // Remove before delete: a failed cleanup stays addressable through the old slot.
              removeRendered(dup);
              annotations.delete(dup.id);
              annotations.set(anno.id, anno);
              syncAnnotationHold();
              try {
                renderer.add(anno);
              } catch (swapError) {
                // Same contract as the fresh path: a renderer/WebGL throw must
                // not leave a phantom annotation behind — and with it a
                // PERMANENT 'annotations' hold that defeats the idle governor
                // until an explicit clear. Roll the map back and re-sync.
                rollbackRendererState(anno);
                annotations.delete(anno.id);
                syncAnnotationHold();
                throw swapError;
              }
              ids.push(anno.id);
              if (!firstAnchor) firstAnchor = anno;
              if (typeof resolved.resolveOutline === 'function') {
                startOutlineUpgrade(
                  anno,
                  resolved.resolveOutline,
                  myGen,
                  controller,
                );
              }
              results.push({
                ...okResult(anno, resolved, anno.id),
                duplicate: true,
              });
            } else {
              cancelReplacement(dup);
              // Identical re-narration → refresh the existing mark's lifecycle in place (keep
              // it visible whether persistent or TTL-based, and revive a fading-out one).
              // Never downgrade an already-persistent mark (`!dup.transient && dup.ttlMs == null`)
              // back to a TTL on a transient/non-persistent re-search.
              if (persist || (!dup.transient && dup.ttlMs == null)) {
                dup.ttlMs = null;
              } else {
                dup.createdAt = performance.now();
                dup.ttlMs = anno.ttlMs;
              }
              if (!anno.transient) dup.transient = false;
              dup.expiring = false;
              dup.fadeStart = null;
              ids.push(dup.id);
              if (!firstAnchor) firstAnchor = dup;
              let record = buildingInstalls.get(dup);
              if (record) {
                const index = results.length;
                results.push(null);
                installed.add(index);
                installations.push(
                  (async () => {
                    do {
                      await record.settled;
                      if (
                        superseded() ||
                        annotations.get(dup.id) !== dup ||
                        !record.accepted
                      ) {
                        results[index] = failResult(
                          spec,
                          record.error ||
                            'Annotation installation failed or superseded',
                        );
                        return;
                      }
                      // Follow only a physical install already started by the owner,
                      // never its progressive network work or a replacement's task.
                      record = buildingInstalls.get(dup);
                    } while (record);
                    results[index] = {
                      ...okResult(dup, resolved, dup.id),
                      duplicate: true,
                    };
                  })(),
                );
                continue;
              }
              // A re-narration is also a RETRY: if the existing mark never got its outline
              // (transient Overpass miss), attach this call's deferred resolver to it.
              if (!dup.ring && typeof resolved.resolveOutline === 'function') {
                startOutlineUpgrade(
                  dup,
                  resolved.resolveOutline,
                  myGen,
                  controller,
                );
              }
              // Same result builder as the fresh path (full metadata) but the existing id —
              // route fallback / approximate honesty fields survive a re-narration.
              results.push({
                ...okResult(dup, resolved, dup.id),
                duplicate: true,
              });
            }
            continue;
          }
          // NEW mark — enforce the HARD live cap here, synchronously immediately before the
          // set (no await in between), so overlapping annotate() calls can't both slip past.
          if (liveCount(owner) >= MAX_LIVE_ANNOTATIONS) {
            capped = true;
            results.push(failResult(spec, 'annotation limit reached'));
            continue;
          }
          if (!owner) undoSnapshot = null;
          annotations.set(anno.id, anno);
          syncAnnotationHold();
          try {
            const ownership = installOptions(anno, controller, myGen);
            const completion = renderer.add(anno, ownership);
            if (completion?.then) {
              trackBuildingInstall(anno, resolved, spec, completion, ownership);
              continue;
            }
          } catch (addError) {
            // A failed renderer add must not retain a phantom annotation (and
            // with it a phantom continuous-render hold). (perf wave 2 fix)
            rollbackRendererState(anno);
            annotations.delete(anno.id);
            syncAnnotationHold();
            throw addError;
          }
          ids.push(anno.id);
          if (!firstAnchor) firstAnchor = anno;
          // Progressive: the point is on the board; trace the outline behind the narration.
          if (typeof resolved.resolveOutline === 'function') {
            startOutlineUpgrade(
              anno,
              resolved.resolveOutline,
              myGen,
              controller,
            );
          }
          results.push(okResult(anno, resolved, anno.id));
        } catch (error) {
          if (superseded()) break;
          results.push(
            withFarMatches(
              failResult(
                spec,
                error?.message || 'annotation failed',
                Array.isArray(error?.failedTargets)
                  ? error.failedTargets
                  : null,
              ),
              farMatches[i],
            ),
          );
        }
      }
      if (installations.length) {
        await Promise.all(installations);
        for (let index = 0; index < results.length; index += 1) {
          const result = results[index];
          if (!result?.ok || !installed.has(index)) continue;
          const current = annotations.get(result.id);
          if (
            !current ||
            (current.cleanupPending && current.outlineUnavailable)
          ) {
            results[index] = failResult(
              list[index],
              'Annotation installation failed or superseded',
            );
            continue;
          }
          result.outline = Boolean(current.ring) && !current.pendingOutline;
          if (current.pendingOutline) result.outlinePending = true;
          else delete result.outlinePending;
          if (current.outlineUnavailable) {
            result.outlineUnavailable = true;
            result.message = 'Detailed outline unavailable';
          } else delete result.outlineUnavailable;
          if (current.cleanupPending || current._retiredRoutes?.size)
            result.cleanupPending = true;
          else delete result.cleanupPending;
        }
        ids.splice(
          0,
          ids.length,
          ...results.filter((r) => r?.ok).map((r) => r.id),
        );
        firstAnchor = annotations.get(ids[0]) || null;
      }
    } finally {
      opts.signal?.removeEventListener?.('abort', abortFromCaller);
      releaseController(controller);
    }

    // A clear/new-topic landed mid-flight: drop everything this call produced and
    // do not touch the renderer or camera — the board now belongs to a newer call.
    if (superseded()) {
      return {
        ok: false,
        drawn: 0,
        failed: results.length,
        ids: [],
        results,
        aborted: true,
      };
    }

    if (ids.length) {
      renderer.sync(annotations);
      governorRequestRender('annotations');
      ensureTicking();
      notifyChange();
    }
    if (opts.flyTo && firstAnchor) frameAnnotation(firstAnchor);
    else if (ids.length && !owner && opts.restore !== true)
      ensureMarksVisible(ids);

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

  async function resolveSpec(
    spec,
    signal,
    allowDistant = false,
    reportFar = null,
  ) {
    // Each named place's far match, kept with the words it was asked by.
    const farMatchOf = (target) =>
      reportFar
        ? (match) => reportFar({ target: target ?? null, ...match })
        : null;
    const type = normalizeType(spec?.type);
    // MANUAL geometry (drawTool.js): the person clicked the vertices, so there is
    // nothing to resolve. Same record shapes as a resolved spec, source 'manual'.
    if (isManualSpec(spec, type)) return resolveManualSpec(spec, type, viewer);
    if (type === 'route') {
      const points = Array.isArray(spec.points) ? spec.points : [];
      if (points.length < 2)
        throw new Error('a route needs at least 2 waypoints');
      const resolvedPts = [];
      const failed = [];
      for (const pt of points) {
        const name = pt.target ?? pt.name ?? null;
        const r = await resolveTarget({
          placeSearch,
          viewer,
          target: name,
          latitude: pt.latitude,
          longitude: pt.longitude,
          screenX: pt.screenX,
          screenY: pt.screenY,
          footprint: false,
          allowDistant,
          onFarMatch: farMatchOf(name),
          signal,
        });
        if (r) resolvedPts.push(r);
        else failed.push(name || 'a waypoint');
      }
      // Honesty: never silently drop waypoints. If any fail to resolve, this is not
      // the route the user asked for (A→B→C must not become A→C), so fail loudly
      // with the specific waypoint(s) so the agent can say what it couldn't find.
      if (failed.length) {
        // Static message (no raw place text in prose — names live in failedTargets,
        // a structured DATA field, to avoid a prompt-injection surface in tool output).
        const err = new Error('could not locate one or more route waypoints');
        err.failedTargets = failed;
        throw err;
      }
      // Real street-following route (OSM/Valhalla), mode-aware.
      const mode = normalizeMode(spec.mode);
      const routed = await fetchRoute(
        resolvedPts.map((p) => [p.lon, p.lat]),
        mode,
        signal,
        placeSearch,
      );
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
      // Routing unavailable: do NOT pass off straight segments as a real route. Draw
      // a clearly-labeled direct line with great-circle distance and NO travel time.
      let straight = 0;
      for (let i = 1; i < resolvedPts.length; i += 1)
        straight += greatCircleM(resolvedPts[i - 1], resolvedPts[i]);
      return {
        path: resolvedPts,
        distanceM: straight,
        durationS: null,
        mode,
        source: resolvedPts[0].source,
        fallback: true,
      };
    }
    if (type === 'arrow') {
      const ends = arrowEnds(spec);
      const from = await resolveTarget({
        placeSearch,
        viewer,
        ...ends.from,
        footprint: false,
        allowDistant,
        onFarMatch: farMatchOf(ends.from.target),
        signal,
      });
      const to = await resolveTarget({
        placeSearch,
        viewer,
        ...ends.to,
        footprint: false,
        allowDistant,
        onFarMatch: farMatchOf(ends.to.target),
        signal,
      });
      if (!from || !to) {
        // Name the endpoint(s) that actually failed so the partial voice path can't
        // blame the wrong place (a valid origin → unresolved destination must report
        // the destination, not the origin/caption).
        const failed = [];
        if (!from) failed.push(ends.from.target || 'the origin');
        if (!to) failed.push(ends.to.target || 'the destination');
        // Static message; names go only into failedTargets (structured DATA).
        const err = new Error('could not locate one or both arrow endpoints');
        err.failedTargets = failed;
        throw err;
      }
      return {
        from,
        to,
        distanceM: greatCircleM(from, to),
        source: from.source,
      };
    }
    const wantFootprint =
      type === 'area' ? spec.footprint !== false : Boolean(spec.footprint);
    return resolveTarget({
      placeSearch,
      viewer,
      target: spec.target,
      latitude: spec.latitude,
      longitude: spec.longitude,
      screenX: spec.screenX,
      screenY: spec.screenY,
      // The very OpenStreetMap object a place search listed (deixis.js).
      osmId: typeof spec.osmId === 'string' ? spec.osmId : null,
      osmTags: Array.isArray(spec.osmTags) ? spec.osmTags : [],
      footprint: wantFootprint,
      intent:
        spec.intent === 'around_the_thing' ? 'around_the_thing' : 'the_thing',
      entityKind: ENTITY_KINDS.has(spec?.entityKind) ? spec.entityKind : null,
      // The label often carries the ask's true shape when the target omits it
      // ("target: Texas State Capitol" + "label: Capitol grounds") — a resolver HINT only.
      labelHint: typeof spec?.label === 'string' ? spec.label : null,
      // PROGRESSIVE resolution: anchor now (~100-400 ms Places/Geocode), outline later.
      // Footprint fetches are the slow, flaky leg (Overpass p50 ≈ 1-3 s, p90 ≈ 12 s
      // timeout — field test 7 logs); deferring them lets the mark appear and the tool
      // result return while the outline resolves, then upgrades the mark in place.
      deferFootprint: wantFootprint,
      allowDistant,
      onFarMatch: farMatchOf(spec.target),
      signal,
    });
  }

  /**
   * PROGRESSIVE outline upgrade: the mark is already on the board as a point; when the
   * deferred footprint resolves, mutate the SAME annotation in place (ring/kind/height +
   * recentred anchor) and re-route it through the renderer (a ring moves an area from the
   * screen-space callout to the world-space drape). The mark never disappears here: on a
   * failed / aborted / superseded resolution it simply stays an honest point (marks are
   * only ever removed by an explicit clear — the no-auto-clear invariant).
   */
  function startOutlineUpgrade(anno, resolveOutline, myGen, controller) {
    if (anno._outlineTask) return; // one upgrade per mark at a time
    anno.pendingOutline = true;
    retainController(controller); // keep the outline fetches abortable by clear()
    const task = { anno, resolveOutline, myGen, controller };
    anno._outlineTask = task;
    outlineQueue.push(task);
    drainOutlineQueue();
  }

  function drainOutlineQueue() {
    while (
      activeOutlineUpgrades < OUTLINE_UPGRADE_CONCURRENCY &&
      outlineQueue.length
    ) {
      const task = outlineQueue.shift();
      const stale =
        task.myGen !== generation ||
        task.controller.signal.aborted ||
        !annotations.has(task.anno.id);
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
    let installRecord;
    let workTrace;
    let workStart = null;
    try {
      let fp = null;
      // Geometry upgrade is best-effort — the point stays on any failure. A TRANSIENT
      // failure (slow Overpass mirror) re-runs on a short backoff: the /api/overpass
      // proxy caches the late completion, so the retry is usually a warm cache hit.
      fp = await resolveOutlineWithRetry(resolveOutline, {
        delaysMs: outlineRetryDelaysMs,
        signal: controller.signal,
        isStale: () =>
          myGen !== generation ||
          controller.signal.aborted ||
          !annotations.has(anno.id),
      });
      if (myGen !== generation || controller.signal.aborted) return; // board superseded
      if (!annotations.has(anno.id)) return; // mark replaced/removed while resolving
      anno.pendingOutline = false;
      anno.outlineUnavailable = isUnavailableCapability(fp);
      const installStart = performance.now();
      let groundInstallation = null;
      let schedulingMs = 0;
      let completionStart = null;
      if (anno.outlineUnavailable) renderer.update(anno);
      if (fp && !anno.outlineUnavailable) {
        if (import.meta.env?.DEV && fp.footprintKind === 'building') {
          workTrace = createWorkTrace();
          if (workTrace) {
            workTrace.callerStart = installStart;
            workStart = installStart;
          }
        }
        anno.pendingOutline = true;
        anno.ring = fp.ring;
        anno.polygons = fp.polygons || null;
        anno.footprintKind = fp.footprintKind || null;
        anno.buildingHeight = fp.buildingHeight || null;
        anno.synthesized = Boolean(fp.synthesized);
        // Re-center on the footprint centroid, as the inline path always did.
        if (Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) {
          anno.anchor = {
            lon: fp.lon,
            lat: fp.lat,
            height: Number.isFinite(fp.height) ? fp.height : anno.anchor.height,
          };
        }
        // Re-route: ring presence decides world-drape vs screen-space in the renderer.
        const ownership = installOptions(anno, controller, myGen);
        if (workTrace) ownership.workTrace = workTrace;
        const completion = renderer.update(anno, ownership);
        if (completion?.then) {
          installRecord = beginBuildingInstall(anno);
          schedulingMs = performance.now() - installStart;
          if (workTrace) {
            recordWorkSlice(workTrace, 'engine-schedule', workStart);
            workStart = null;
          }
          groundInstallation = await completion;
          completionStart = performance.now();
          if (workTrace) workStart = completionStart;
          if (!ownership.isCurrent()) {
            if (workTrace) workTrace.status = 'cancelled';
            return;
          }
          installedOutcome(anno, groundInstallation);
        } else anno.pendingOutline = false;
        // GEOMETRY dedup, now that geometry is known: two DIFFERENT targets can resolve
        // to the SAME polygon ("Marina" / "Marina District") — the identity-is-geometry
        // invariant says they are ONE mark. The pending-phase dedup keys on target (it
        // can't see geometry yet), so enforce the invariant here: collapse any other
        // resolved area with the same anchor + ring, keeping THIS mark (latest caption
        // wins, exactly like the add-time replace path). Not an auto-clear — it removes
        // a second representation of the same mark, never a distinct one.
        if (!anno.outlineUnavailable)
          for (const other of annotations.values()) {
            if (
              other.id === anno.id ||
              other.type !== 'area' ||
              other.pendingOutline
            )
              continue;
            if (
              !other.anchor ||
              Math.abs(other.anchor.lon - anno.anchor.lon) >= 5e-4 ||
              Math.abs(other.anchor.lat - anno.anchor.lat) >= 5e-4
            )
              continue;
            if (Boolean(other.synthesized) !== Boolean(anno.synthesized))
              continue;
            if ((other.footprintKind || null) !== (anno.footprintKind || null))
              continue;
            if (!outlinesEqual(other, anno)) continue;
            try {
              if (!other.transient) anno.transient = false;
              if (selectedId === other.id) {
                anno.selected = true;
                selectedId = anno.id;
              }
              removeRendered(other);
              annotations.delete(other.id);
            } catch {
              // The duplicate's failure is its own: leave it addressable for
              // later cleanup and keep this mark's installed outline.
            }
          }
      }
      renderer.sync(annotations);
      syncAnnotationHold();
      governorRequestRender('annotations');
      if (groundInstallation || (fp && !anno.outlineUnavailable))
        phaseTiming(
          'install',
          installStart,
          {
            kind: anno.footprintKind || null,
            parts: anno.polygons?.length || (anno.ring ? 1 : 0),
            points: anno.ring?.length || 0,
            ...(groundInstallation?.timing
              ? {
                  groundSampling: groundInstallation.timing,
                  ownedWorkMs:
                    schedulingMs +
                    groundInstallation.timing.workMs +
                    performance.now() -
                    completionStart,
                  maxOwnedSliceMs: Math.max(
                    schedulingMs,
                    groundInstallation.timing.maxSliceMs,
                    groundInstallation.timing.lastSliceMs +
                      performance.now() -
                      completionStart,
                  ),
                  installStatus: groundInstallation.status,
                }
              : {}),
          },
          'outlines',
        );
      // Final outcome → the voice layer (place names ride as structured DATA fields).
      // 'failed' covers both the definitive no-polygon and an exhausted transient
      // retry — either way the mark honestly stays a point.
      if (workTrace && workStart !== null) {
        recordWorkSlice(workTrace, 'engine-process', workStart);
        workStart = null;
      }
      emitOutlineEvent({
        id: anno.id,
        label: anno.label || null,
        target: anno.targetKey || null,
        status: anno.outlineUnavailable
          ? 'unavailable'
          : fp
            ? 'resolved'
            : 'failed',
        ...(anno.outlineUnavailable
          ? {
              message: 'Detailed outline unavailable',
              // What was found: the place's point, and no source that can
              // trace its outline; the mark stays that point.
              reason: 'no outline source',
              shape: 'point',
            }
          : {}),
        ...(fp && anno.synthesized ? { approximate: true } : {}),
      });
      if (workTrace) workStart = performance.now();
      if (installRecord) installRecord.accepted = true;
    } catch (error) {
      if (workTrace) {
        if (workStart !== null)
          recordWorkSlice(workTrace, 'engine-error', workStart);
        workTrace.status = controller.signal.aborted ? 'cancelled' : 'failed';
        workStart = performance.now();
      }
      if (installRecord)
        // i18n-ignore: structured annotation tool diagnostic, not UI text.
        installRecord.error = error?.message || 'Outline installation failed';
      if (
        myGen === generation &&
        !controller.signal.aborted &&
        annotations.get(anno.id) === anno
      ) {
        anno.pendingOutline = false;
        anno.outlineUnavailable = true;
        try {
          removeRendered(anno);
          anno.ring = null;
          anno.polygons = null;
          anno.footprintKind = null;
          renderer.add(anno);
          if (installRecord) installRecord.accepted = true;
        } catch {
          try {
            removeRendered(anno);
            annotations.delete(anno.id);
          } catch {
            /* retain failed partial state in the map for later cleanup */
          }
          syncAnnotationHold();
        }
        governorRequestRender('annotations');
        if (workTrace) {
          recordWorkSlice(workTrace, 'engine-recovery', workStart);
          workStart = null;
        }
        emitOutlineEvent({
          id: anno.id,
          label: anno.label || null,
          target: anno.targetKey || null,
          status: 'failed',
          message: 'Outline installation failed',
        });
        if (workTrace) workStart = performance.now();
      }
    } finally {
      if (workTrace && workStart === null) workStart = performance.now();
      if (anno._outlineTask === task) anno._outlineTask = null;
      releaseController(controller);
      activeOutlineUpgrades -= 1;
      if (workTrace) {
        recordWorkSlice(workTrace, 'engine-finalize', workStart);
        workStart = null;
      }
      drainOutlineQueue();
      if (workTrace) workStart = performance.now();
      installRecord?.finish();
      if (workTrace) {
        if (workTrace.status === 'pending') {
          const rendererStatus =
            workTrace.rendererStatus || workTrace.samplerStatus || 'failed';
          workTrace.status =
            rendererStatus !== 'installed'
              ? rendererStatus
              : installRecord?.accepted &&
                  workTrace.samplerStatus === 'installed' &&
                  !anno.outlineUnavailable &&
                  !controller.signal.aborted &&
                  myGen === generation &&
                  annotations.get(anno.id) === anno
                ? 'installed'
                : 'cancelled';
        }
        workTrace.completedAt = performance.now();
        recordWorkSlice(
          workTrace,
          'engine-settle',
          workStart,
          workTrace.completedAt,
        );
        try {
          phaseTiming(
            'install-work',
            workTrace.callerStart,
            workTrace,
            'outlines',
          );
        } catch {
          /* Development telemetry must not change the installation outcome. */
        }
      }
    }
  }

  /** Build the success result for an annotation (fresh or duplicate), keeping the route
   *  fallback + synthesized-area honesty fields the voice layer relies on. */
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
      ...(anno.cleanupPending || anno._retiredRoutes?.size
        ? { cleanupPending: true }
        : {}),
      // The anchor is placed and returned fast; the footprint is still being traced and
      // will appear on its own (or the mark honestly stays a point). Lets the voice
      // layer narrate without waiting out a slow Overpass — and without calling the
      // missing outline a failure.
      ...(anno.pendingOutline ? { outlinePending: true } : {}),
      ...(anno.outlineUnavailable
        ? { outlineUnavailable: true, message: 'Detailed outline unavailable' }
        : {}),
      // approximate=true means the area was SYNTHESIZED (a buffered blob around a label
      // point), not a real OSM boundary — so the voice layer can be honest.
      ...(anno.synthesized ? { approximate: true } : {}),
      // Route-specific signal so the voice layer can be honest about a routing outage:
      // fallback=true means a straight direct line, not a real route.
      ...(anno.type === 'route'
        ? {
            fallback: Boolean(anno.fallback),
            mode: anno.mode,
            distanceM: anno.distanceM,
            durationS: anno.durationS,
          }
        : {}),
      // The measured straight-line distance an arrow states, for the reply.
      ...(anno.type === 'arrow' && Number.isFinite(anno.distanceM)
        ? { distanceM: Math.round(anno.distanceM) }
        : {}),
    };
  }

  /** A live mark that is the SAME annotation as `anno`, or null. For shapes with real geometry
   *  (area/arrow/route) identity is GEOMETRY, not label/color — so "Marina" and "Marina District"
   *  (same polygon) collapse to one mark, while a same-anchor DIFFERENT shape ("the Capitol"
   *  building vs "around the Capitol" buffer) is NOT collapsed; the caller replaces label/color in
   *  place so the latest caption wins. For BARE POINTS (pin/highlight/label) there is no geometry
   *  to compare, so identity also requires the LABEL to match — otherwise distinct things that a
   *  degenerate geocode stacks on one point (several Capitol monuments) would erase each other. */
  function findDuplicate(anno) {
    if (!anno.anchor) return null;
    // A shape drawn by hand is always new: each click is meant, and every
    // shape is unnamed until its row names it, so two nearby pins would
    // otherwise read as one and the second would replace or vanish into the
    // first.
    if (anno.manual) return null;
    const near = (a, b) =>
      a &&
      b &&
      Math.abs(a.lon - b.lon) < 5e-4 &&
      Math.abs(a.lat - b.lat) < 5e-4;
    // FULL per-vertex geometry comparison (the live cap is only 120 and this runs solely for
    // candidates that already matched type+label+anchor, so it's cheap) — so two DIFFERENT
    // same-length rings/paths at the same anchor are never falsely merged.
    const pathSame = (a, b) => {
      const la = a ? a.length : 0;
      const lb = b ? b.length : 0;
      if (la !== lb) return false;
      for (let i = 0; i < la; i++) if (!near(a[i], b[i])) return false;
      return true;
    };
    for (const ex of annotations.values()) {
      if (ex.type !== anno.type || !ex.anchor) continue;
      // A shape drawn by hand and a voice mark are never the same mark: a
      // match would let a voice TTL expire the drawn one, or replace it. A
      // hidden mark is not refreshed either; a new shape there is new.
      if (Boolean(ex.manual) !== Boolean(anno.manual) || ex.hidden) continue;
      // Identity is GEOMETRY, not label: "Marina" and "Marina District" resolve to the SAME
      // polygon/anchor and must collapse to one mark (the caller replaces label/color in place
      // so the latest caption wins). Resolution is deterministic, so the same place re-resolves
      // to the same centroid; a ~50 m epsilon absorbs any rounding.
      if (!near(ex.anchor, anno.anchor)) continue;
      // Geometry equivalence per type — distinct shapes at the same anchor are NOT dupes.
      if (anno.type === 'area') {
        if (anno.pendingOutline || ex.pendingOutline) {
          // Progressive outline still resolving on one side → geometry is unknowable yet,
          // so identity falls back to the asked-for THING: same normalized target + same
          // shape intent. This collapses a literal re-narration ("the Presidio" again)
          // without collapsing different asks at one anchor ("the Capitol" vs "the
          // Capitol grounds" pend ~the same point but are different targets). Same-place
          // DIFFERENT-target asks ("Marina" / "Marina District") are collapsed later by
          // the post-resolution geometry dedup in startOutlineUpgrade — geometry stays
          // the identity; the target is only the stand-in while geometry is unknown.
          if (!anno.targetKey || !ex.targetKey) continue;
          if (anno.targetKey !== ex.targetKey) continue;
          if ((ex.intentKey || 'thing') !== (anno.intentKey || 'thing'))
            continue;
        } else {
          if (Boolean(ex.synthesized) !== Boolean(anno.synthesized)) continue;
          if ((ex.footprintKind || null) !== (anno.footprintKind || null))
            continue;
          if (!outlinesEqual(ex, anno)) continue;
          // Two listed places side by side, neither with an outline.
          if (
            !ex.ring &&
            !anno.ring &&
            ex.osmId !== anno.osmId &&
            (ex.osmId || anno.osmId)
          )
            continue;
        }
      } else if (anno.type === 'arrow') {
        if (!near(ex.to, anno.to)) continue;
      } else if (anno.type === 'route') {
        if ((ex.mode || null) !== (anno.mode || null)) continue;
        if (!pathSame(ex.path, anno.path)) continue;
      } else {
        // pin / highlight / label = a bare POINT with no distinguishing geometry. Two DIFFERENT
        // labels at the same spot are two different things a degenerate geocode stacked on one
        // point (e.g. several Texas Capitol monuments all geocoding to the dome centroid) — NOT a
        // duplicate. Only collapse a genuine re-narration of the SAME point (same label); distinct
        // labels stay as separate marks (their callouts de-collide in the renderer).
        const sameLabel =
          String(ex.label || '')
            .trim()
            .toLowerCase() ===
          String(anno.label || '')
            .trim()
            .toLowerCase();
        if (!sameLabel) continue;
      }
      return ex;
    }
    return null;
  }

  /**
   * Move the id counter past `ids`, so a new mark never takes an id that a
   * saved board (or anything else holding ids) still uses. Ids that are not
   * `anno-<n>` are ignored.
   */
  function reserveIds(ids) {
    for (const id of Array.isArray(ids) ? ids : []) {
      const match = /^anno-(\d+)$/.exec(String(id));
      if (match) _seq = Math.max(_seq, Number(match[1]));
    }
  }

  function buildAnnotation(
    spec,
    resolved,
    persist,
    owner = null,
    restore = false,
  ) {
    const type = normalizeType(spec?.type);
    // A restored mark keeps its saved id unless a live mark already has it.
    const saved =
      restore &&
      spec?.manual === true &&
      typeof spec.id === 'string' &&
      !annotations.has(spec.id)
        ? spec.id
        : null;
    if (saved) reserveIds([saved]);
    const id = saved || `anno-${++_seq}`;
    const color = COLORS.has(spec?.color) ? spec.color : 'primary';
    const label =
      cleanLabel(spec?.label) ||
      resolved?.label ||
      resolved?.from?.label ||
      null;
    const now = performance.now();
    const hidden = restore && spec?.hidden === true;

    const base = {
      id,
      type,
      color,
      label,
      createdAt: now,
      ttlMs: persist ? null : Number(spec?.ttlMs) || DEFAULT_TTL_MS,
      alpha: 0, // animate in
      // A mark restored hidden skips its fade-in, as setHidden does, so
      // showing it later is immediate.
      bornAt: hidden ? now - 260 : now,
      expiring: false,
      // Drawn by hand (drawTool.js): listed under Draw, renamed and recoloured
      // there. `name` is the person's own label, before any distance is added.
      manual: spec?.manual === true,
      name: spec?.manual === true ? cleanLabel(spec?.label) || null : null,
      // How a hand-drawn area was drawn: `area` (point by point), `rect` or
      // `free`; null for anything else.
      drawnAs:
        spec?.manual === true &&
        type === 'area' &&
        AREA_SHAPES.has(spec?.drawnAs)
          ? spec.drawnAs
          : null,
      owner,
      hidden,
      // Single-focus automatic search outlines set `transient: true` so the UI
      // renders a hollow-circle cue and offers 1-click Keep; promoting via
      // `keep(id)` flips `transient` to false in place.
      transient: spec?.transient === true,
      selected: false,
      // The one thing a voice or chat answer points at speaks in a bubble.
      bubble: spec?.bubble === true,
    };

    if (type === 'route') {
      const path = resolved.path.map((p) => ({
        lon: p.lon,
        lat: p.lat,
        height: p.height,
      }));
      return {
        ...base,
        // A line that asks not to be measured (a pass's in-view stretch)
        // keeps its label bare.
        label:
          spec?.measure === false
            ? base.label
            : composeRouteLabel(
                base.label,
                resolved.distanceM,
                resolved.durationS,
                resolved.mode,
                resolved.fallback,
              ),
        // A line that asks to be dashed draws dashed (worldAnnotationRenderer).
        dashed: spec?.dashed === true,
        // Kept so a rename keeps the label bare too (restyle).
        ...(spec?.measure === false ? { unmeasured: true } : {}),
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
        anchor: {
          lon: resolved.from.lon,
          lat: resolved.from.lat,
          height: resolved.from.height,
        },
        to: {
          lon: resolved.to.lon,
          lat: resolved.to.lat,
          height: resolved.to.height,
        },
        ring: null,
        distanceM: resolved.distanceM ?? null,
      };
    }

    // A hand-drawn area is measured once, from the ring as drawn, and keeps
    // its size on its label as a drawn line keeps its length. A voice area
    // handle (a state, a country) is not: its outline came from a boundary,
    // often in parts with holes, and the main ring alone would mis-state it.
    // Nor is an area that asks not to be (`measure: false`): a band a
    // workflow draws beside a satellite's path, whose size says nothing.
    const measure =
      type === 'area' &&
      spec?.manual === true &&
      spec.origin !== 'area' &&
      spec.measure !== false &&
      Array.isArray(resolved.ring)
        ? measureDrawnRing(resolved.ring)
        : null;
    return {
      ...base,
      ...(measure
        ? {
            label: composeAreaLabel(base.label, measure.areaM2),
            areaM2: measure.areaM2,
            perimeterM: measure.perimeterM,
          }
        : {}),
      anchor: { lon: resolved.lon, lat: resolved.lat, height: resolved.height },
      to: null,
      ring: resolved.ring || null,
      // Every part with its holes ([outer, ...holes][]), when the outline has
      // more than the main ring (Hawaii's islands, Berlin inside Brandenburg).
      polygons: resolved.polygons || null,
      // A voice area handle's id: counting reads the handle's full geometry,
      // never this drawing (see voice/areaActions.js).
      areaId:
        typeof spec?.areaId === 'string' ? spec.areaId.slice(0, 120) : null,
      // A flight-time area (data/reachArea.js): what its page says and what
      // its circle is drawn from.
      reach: spec?.manual === true ? cleanReach(spec.reach) : null,
      // Who made the outline: the draw tool, a voice area handle, or a voice
      // annotation resolved from a name.
      origin:
        spec?.manual === true
          ? spec.origin === 'area'
            ? 'area'
            : 'drawn'
          : 'voice',
      footprintKind: resolved.footprintKind || null, // 'building' | 'area'
      buildingHeight: resolved.buildingHeight || null, // meters, for extruded volume
      synthesized: Boolean(resolved.synthesized), // approximate buffered area → dashed render
      // Progressive outline: the anchor is placed, the footprint is still resolving —
      // the upgrade task fills ring/kind in place when it lands. Transient render state
      // (not persisted).
      pendingOutline: typeof resolved.resolveOutline === 'function',
      outlineUnavailable: Boolean(resolved.outlineUnavailable),
      // Which THING + SHAPE was asked for — the dedup identity while geometry is still
      // pending (see findDuplicate). targetKey is the normalized place name with trailing
      // locality qualifiers stripped ("California, United States" ≡ "California"), or the
      // OpenStreetMap id; null for coord/pixel specs, which never pending-collapse.
      targetKey: normalizeTargetKey(spec?.target ?? spec?.osmId),
      osmId: spec?.osmId ?? null,
      intentKey: spec?.intent === 'around_the_thing' ? 'around' : 'thing',
      // Places viewport (lat/lng box framing the feature) — sizes the flyTo range while
      // no ring exists yet.
      viewport: resolved.viewport || null,
    };
  }

  /** The person's own marks: everything but marks an owner placed. */
  function boardMarks() {
    return Array.from(annotations.values()).filter((anno) => !anno.owner);
  }

  /** How many live marks share an ownership: the person's, or owned ones. */
  function liveCount(owner) {
    let n = 0;
    for (const anno of annotations.values())
      if (Boolean(anno.owner) === Boolean(owner)) n += 1;
    return n;
  }

  /**
   * Run `fn` as one renderer batch where the renderer has one (the board is
   * presented once, not once per mark). `onFailed(id, error)` hears of each
   * mark the renderer could not finish when the batch ended.
   */
  function runBatch(fn, onFailed) {
    if (typeof renderer.batch !== 'function') return fn();
    return renderer.batch(fn, (rendered, error) =>
      onFailed?.(rendered?.id, error),
    );
  }

  function snapshotForUndo(marks) {
    const out = [];
    for (const anno of marks) {
      const clone = { ...anno };
      clone.selected = false;
      clone.expiring = false;
      clone.fadeStart = null;
      clone.pendingOutline = false;
      delete clone._outlineTask;
      delete clone._pendingReplacement;
      delete clone._retiredRoutes;
      delete clone.cleanupPending;
      out.push(clone);
    }
    return out;
  }

  /**
   * Remove the person's marks, keeping a snapshot that `undoClear()` restores.
   * @param {{recordUndo?: boolean, keep?: (anno: object) => boolean}} [opts]
   *   `keep` names marks the clear leaves on the board (the search-bar pill
   *   clears what it counts, not the shapes drawn by hand).
   */
  function clear(opts = {}) {
    // Bump first so any in-flight annotate() sees itself as superseded, and abort
    // its pending fetches so a slow resolve can never redraw onto the cleared board.
    generation += 1;
    abortPending();
    dropQueuedOutlineUpgrades();
    const recordUndo = opts?.recordUndo !== false && !destroyed;
    const keep =
      !destroyed && typeof opts?.keep === 'function' ? opts.keep : null;
    // Owned marks stay: their owner removes them. Destroy takes them all.
    const doomed = destroyed
      ? Array.from(annotations.values())
      : boardMarks().filter((anno) => !keep?.(anno));
    if (!doomed.length) {
      if (!recordUndo && undoSnapshot) {
        undoSnapshot = null;
        notifyChange();
      }
      return;
    }
    undoSnapshot = recordUndo ? snapshotForUndo(doomed) : null;
    // A clear that keeps marks keeps the selection on one of them.
    const prevSelected =
      !keep || doomed.some((anno) => anno.id === selectedId)
        ? selectedId
        : null;
    if (prevSelected != null) selectedId = null;
    for (const anno of keep ? doomed : annotations.values())
      anno.selected = false;
    let failure;
    try {
      runBatch(() => {
        for (const anno of doomed) {
          try {
            removeRendered(anno);
            annotations.delete(anno.id);
          } catch (error) {
            failure ||= error;
          }
        }
        renderer.sync(annotations);
      });
    } catch (error) {
      // The board still reports the marks that did go.
      failure ||= error;
    }
    syncAnnotationHold();
    governorRequestRender('annotations');
    notifyChange();
    if (prevSelected != null) {
      dispatchBoardEvent('gev:annotation-deselected', { id: prevSelected });
    }
    if (failure) throw failure;
  }

  /** Restore the marks snapshot captured by the last `clear()`. */
  function undoClear() {
    if (destroyed || !undoSnapshot?.length) return false;
    const snapshot = undoSnapshot;
    undoSnapshot = null;
    const now = performance.now();
    const myGen = generation;
    const controller = new AbortController();
    let restored = 0;
    // The person's live marks, counted once and kept as marks come back
    // (counting every mark again for each one restored is quadratic).
    let live = liveCount(null);
    const rollback = (anno) => {
      rollbackRendererState(anno);
      if (annotations.get(anno.id) === anno) {
        annotations.delete(anno.id);
        live -= 1;
      }
    };
    let failure;
    try {
      runBatch(
        () => {
          for (const saved of snapshot) {
            if (live >= MAX_LIVE_ANNOTATIONS) break;
            const anno = {
              ...saved,
              alpha: 1,
              bornAt: now - 260,
              createdAt: now,
              selected: false,
              expiring: false,
              fadeStart: null,
              pendingOutline: false,
            };
            const replaced = annotations.get(anno.id);
            annotations.set(anno.id, anno);
            if (!replaced || replaced.owner) live += 1;
            try {
              const ownership = installOptions(anno, controller, myGen);
              const completion = renderer.add(anno, ownership);
              if (completion?.then) {
                anno.pendingOutline = true;
                retainController(controller);
                const record = beginBuildingInstall(anno);
                Promise.resolve(completion)
                  .then((outcome) => {
                    if (!ownership.isCurrent())
                      throw new Error('Annotation superseded');
                    installedOutcome(anno, outcome);
                    record.accepted = true;
                    renderer.sync(annotations);
                    syncAnnotationHold();
                    governorRequestRender('annotations');
                    notifyChange();
                  })
                  .catch((error) => {
                    record.error =
                      // i18n-ignore: structured annotation tool diagnostic, not UI text.
                      error?.message || 'Annotation installation failed';
                    anno.pendingOutline = false;
                    anno.outlineUnavailable = true;
                    const wasSelected = selectedId === anno.id;
                    if (wasSelected) selectedId = null;
                    try {
                      removeRendered(anno);
                      if (annotations.get(anno.id) === anno)
                        annotations.delete(anno.id);
                    } catch {
                      /* keep failed cleanup addressable */
                    }
                    renderer.sync(annotations);
                    syncAnnotationHold();
                    governorRequestRender('annotations');
                    notifyChange();
                    if (wasSelected) {
                      dispatchBoardEvent('gev:annotation-deselected', {
                        id: anno.id,
                      });
                    }
                  })
                  .finally(() => {
                    record.finish();
                    releaseController(controller);
                  });
              }
              restored += 1;
            } catch {
              rollback(anno);
            }
          }
          renderer.sync(annotations);
        },
        // A mark the board could not show once the batch ended goes, as
        // one whose add threw goes.
        (id) => {
          const anno = annotations.get(id);
          if (!anno || anno.owner) return;
          rollback(anno);
          restored -= 1;
        },
      );
    } catch (error) {
      failure = error;
    }
    syncAnnotationHold();
    governorRequestRender('annotations');
    ensureTicking();
    notifyChange();
    if (failure) throw failure;
    return restored > 0;
  }

  /** Drop any pending clear-all undo snapshot. */
  function clearUndo() {
    if (!undoSnapshot) return;
    undoSnapshot = null;
    notifyChange();
  }

  /** Select one visible mark so its geometry/callout elevate and Delete/Escape target it. */
  function select(id) {
    if (destroyed) return false;
    const anno = annotations.get(id);
    if (!anno || anno.hidden) return false;
    if (selectedId === id) return true;
    const prev = selectedId != null ? annotations.get(selectedId) : null;
    if (prev) prev.selected = false;
    selectedId = id;
    anno.selected = true;
    renderer.sync(annotations);
    governorRequestRender('annotations');
    notifyChange();
    dispatchBoardEvent('gev:annotation-selected', { id, annotation: anno });
    return true;
  }

  /** Clear the active annotation selection without removing any mark or moving the camera. */
  function deselect() {
    if (selectedId == null) return false;
    const prevId = selectedId;
    const prev = annotations.get(prevId);
    selectedId = null;
    if (prev) prev.selected = false;
    renderer.sync(annotations);
    governorRequestRender('annotations');
    notifyChange();
    dispatchBoardEvent('gev:annotation-deselected', { id: prevId });
    return true;
  }

  /** Promote a transient search outline in place to persistent. */
  function keep(id) {
    if (destroyed) return false;
    const anno = annotations.get(id);
    if (!anno || !anno.transient) return false;
    anno.transient = false;
    anno.ttlMs = null;
    anno.expiring = false;
    anno.fadeStart = null;
    renderer.sync(annotations);
    governorRequestRender('annotations');
    notifyChange();
    dispatchBoardEvent('gev:annotation-kept', {
      id: anno.id,
      label: anno.label || null,
    });
    return true;
  }

  /** Take one mark off the board at once. */
  function remove(id) {
    const anno = annotations.get(id);
    if (!anno) return false;
    // Through removeRendered, like clear(): a failed cleanup leaves the mark on
    // the board, still addressable, instead of an orphan nothing owns.
    removeRendered(anno);
    annotations.delete(id);
    const wasSelected = selectedId === id;
    if (wasSelected) {
      anno.selected = false;
      selectedId = null;
    }
    renderer.sync(annotations);
    syncAnnotationHold();
    governorRequestRender('annotations');
    notifyChange();
    if (wasSelected) {
      dispatchBoardEvent('gev:annotation-deselected', { id });
    }
    return true;
  }

  /** Hide or show one mark; a hidden mark stays on the board at alpha 0. */
  function setHidden(id, hidden) {
    const anno = annotations.get(id);
    if (!anno) return false;
    anno.hidden = Boolean(hidden);
    let deselectedId = null;
    if (anno.hidden && selectedId === id) {
      anno.selected = false;
      selectedId = null;
      deselectedId = id;
    }
    // Skip the fade-in, so showing it again is immediate.
    anno.bornAt = Math.min(anno.bornAt, performance.now() - 260);
    // Take it off (or put it back) now, not when its alpha next changes: a
    // mark hidden before its first frame has no alpha change to wait for.
    renderer.sync(annotations);
    syncAnnotationHold();
    governorRequestRender('annotations');
    ensureTicking();
    notifyChange();
    if (deselectedId != null) {
      dispatchBoardEvent('gev:annotation-deselected', { id: deselectedId });
    }
    return true;
  }

  /**
   * Rename or recolour a hand-drawn mark, or give a flight-time area another
   * aircraft (`reachBy`; refused past the farthest reach drawn). The renderers build a mark's look
   * when it is added, so the mark is added again with the new look.
   */
  function restyle(id, { name, color, reachBy } = {}) {
    const anno = annotations.get(id);
    if (!anno?.manual) return false;
    if (reachBy !== undefined) {
      const reach = anno.reach && cleanReach({ ...anno.reach, by: reachBy });
      if (!reach) return false;
      // A name of the person's own stays.
      if (anno.name === cleanLabel(reachTitle(anno.reach)))
        anno.name = anno.label = cleanLabel(reachTitle(reach));
      Object.assign(anno, { reach, ...reachShape(reach) });
    }
    if (name !== undefined) {
      anno.name = cleanLabel(name) || null;
      anno.label =
        anno.type === 'route' && !anno.unmeasured
          ? composeRouteLabel(anno.name, anno.distanceM, null, 'manual', false)
          : Number.isFinite(anno.areaM2)
            ? composeAreaLabel(anno.name, anno.areaM2)
            : anno.name;
    }
    if (color !== undefined && COLORS.has(color)) anno.color = color;
    renderer.remove(anno);
    try {
      renderer.add(anno);
    } catch (error) {
      rollbackRendererState(anno);
      annotations.delete(id);
      renderer.sync(annotations);
      syncAnnotationHold();
      governorRequestRender('annotations');
      notifyChange();
      throw error;
    }
    renderer.sync(annotations);
    governorRequestRender('annotations');
    ensureTicking();
    notifyChange();
    return true;
  }

  /** Fly the camera to one mark; a line is framed whole, not by its start. */
  function frame(id) {
    const anno = annotations.get(id);
    if (!anno) return false;
    if (anno.type === 'route' && anno.path?.length) {
      const ring = anno.path.map((p) => [p.lon, p.lat]);
      // Unwrap around the first vertex, as ringRange does, so a line across
      // the antimeridian is centred on it, not on the far side of the globe.
      const ref = ring[0][0];
      const lons = ring.map(
        ([lon]) => lon - 360 * Math.round((lon - ref) / 360),
      );
      const lats = ring.map(([, lat]) => lat);
      const midLon = (Math.min(...lons) + Math.max(...lons)) / 2;
      frameAnnotation({
        ...anno,
        to: null,
        ring,
        polygons: null,
        anchor: {
          lon: wrapLongitude(midLon),
          lat: (Math.min(...lats) + Math.max(...lats)) / 2,
          height: 0,
        },
      });
    } else frameAnnotation(anno);
    return true;
  }

  /** Begin a graceful fade-out of everything, then remove. */
  function fadeOutAll() {
    const now = performance.now();
    for (const anno of boardMarks()) {
      anno.expiring = true;
      anno.ttlMs = 0;
      anno.fadeStart = now;
    }
    ensureTicking();
  }

  /**
   * Camera assist (field test 8): the voice model leaves flyTo false when it believes the
   * user is already looking at the subject — but after a fly_to elsewhere, a fresh mark can
   * land entirely OFF-SCREEN and the user sees nothing happen (Lady Bird Lake → SRV statue).
   * When NOTHING this call drew or refreshed is visible, gently frame those marks. Never
   * fires when at least one mark is already in view (don't fight the user's camera), and
   * never on a later outline upgrade (no mid-narration yanks).
   */
  function ensureMarksVisible(markIds) {
    try {
      // One assist at a time: the model often issues annotate calls ~1 s apart, and
      // re-checking mid-flight would see still-off-screen marks and restart the flight
      // (a visible stutter). While an assist flight is presumed in progress, stand down.
      if (performance.now() < assistFlightUntil) return;
      const marks = markIds.map((id) => annotations.get(id)).filter(Boolean);
      if (!marks.length) return;
      const points = [];
      for (const m of marks) {
        if (m.anchor) points.push(m.anchor);
        if (m.to) points.push(m.to);
      }
      if (!points.length || points.some((p) => isPointOnScreen(p))) return;
      console.log(
        `[Annotations] auto-framing ${marks.length} off-screen mark(s)`,
      );
      assistFlightUntil = performance.now() + 2600; // ~flight duration + settle
      if (marks.length === 1) {
        frameAnnotation(marks[0]);
        return;
      }
      const cart = points.map((p) => fromDegrees(p.lon, p.lat, p.height || 0));
      const sphere = sphereFromPoints(cart);
      const camera = cameraOf(viewer);
      camera.flyToBounds(
        { center: sphere.center, radius: sphere.radius },
        {
          offset: {
            heading: camera.pose().heading,
            pitch: toRadians(-35),
            range: Math.max(900, sphere.radius * 2.6),
          },
          durationS: 1.6,
        },
      );
    } catch {
      /* camera assist is best-effort */
    }
  }

  /** Whether a lon/lat point is inside the camera frustum AND on the near side of the
   *  globe. On any API hiccup, report visible — bad data must never move the camera. */
  function isPointOnScreen(p) {
    try {
      const camera = findCamera(viewer);
      const query = findQuery(viewer);
      if (!camera || !query) return true;
      const pos = fromDegrees(p.lon, p.lat, p.height || 0);
      // Inside the view frustum: a 1 m sphere at the point is not wholly
      // outside any of its six planes, read off the view-projection (depth
      // runs -1..1). An invalid matrix measures no distance and reads as
      // visible.
      const { view, projection } = camera.matrices();
      const m = new Float64Array(16);
      for (let col = 0; col < 4; col++)
        for (let row = 0; row < 4; row++) {
          let sum = 0;
          for (let k = 0; k < 4; k++)
            sum += projection[k * 4 + row] * view[col * 4 + k];
          m[col * 4 + row] = sum;
        }
      const at = (row, col) => m[col * 4 + row];
      for (const [axis, sign] of FRUSTUM_PLANES) {
        const a = at(3, 0) + sign * at(axis, 0);
        const b = at(3, 1) + sign * at(axis, 1);
        const c = at(3, 2) + sign * at(axis, 2);
        const d = at(3, 3) + sign * at(axis, 3);
        const distanceM =
          (a * pos.x + b * pos.y + c * pos.z + d) / hypot3(a, b, c);
        if (distanceM < -1) return false;
      }
      // On the near side of the globe.
      return !query.isOccluded(pos);
    } catch {
      return true;
    }
  }

  function frameAnnotation(anno) {
    try {
      const target = anno.to
        ? {
            lon: (anno.anchor.lon + anno.to.lon) / 2,
            lat: (anno.anchor.lat + anno.to.lat) / 2,
          }
        : anno.anchor;
      // No ring yet (progressive outline still resolving) → size the flight from the
      // Places viewport box when we have one, so a big compound isn't framed at
      // building scale while its outline is traced. Never re-fly when the ring lands.
      const range = anno.reach
        ? reachRadiusKm(anno.reach) * 1000
        : anno.ring
          ? ringRange(
              anno.polygons?.length
                ? anno.polygons.flatMap((poly) => poly[0])
                : anno.ring,
            )
          : viewportRange(anno.viewport) || 600;
      const camera = cameraOf(viewer);
      const rawH =
        Number.isFinite(anno.anchor.height) &&
        anno.anchor.height > -430 &&
        anno.anchor.height < 9000
          ? anno.anchor.height
          : sampleGroundHeight(viewer, target.lon, target.lat);
      const groundH =
        Number.isFinite(rawH) && rawH > -430 && rawH < 9000 ? rawH : 0;
      // A circle this wide is seen from above: aslant, its far side is over
      // the horizon.
      const pitchDeg = anno.reach ? -89 : anno.ring ? -48 : -35;
      const rangeMul = anno.reach ? 3.6 : anno.ring ? 2.5 : 2.4;
      camera.flyToBounds(
        {
          center: fromDegrees(target.lon, target.lat, groundH),
          radius: range,
        },
        {
          offset: {
            heading: camera.pose().heading,
            pitch: toRadians(pitchDeg),
            range: range * rangeMul,
          },
          durationS: 1.8,
        },
      );
    } catch {
      /* framing is best-effort */
    }
  }

  const engine = {
    annotate,
    clear,
    undoClear,
    clearUndo,
    undoCount: () => undoSnapshot?.length ?? 0,
    select,
    deselect,
    getSelectedId: () => selectedId,
    keep,
    remove,
    reserveIds,
    setHidden,
    restyle,
    frame,
    /** Subscribe to board changes; returns an unsubscribe fn. */
    onChange(listener) {
      if (destroyed || typeof listener !== 'function') return () => {};
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      undoSnapshot = null;
      try {
        clear({ recordUndo: false });
      } finally {
        if (tickHandle != null) cancelAnimationFrame(tickHandle);
        tickHandle = null;
        if (motionQuery) {
          if (typeof motionQuery.removeEventListener === 'function')
            motionQuery.removeEventListener('change', onReducedMotionChange);
          else if (typeof motionQuery.removeListener === 'function')
            motionQuery.removeListener(onReducedMotionChange);
        }
        outlineListeners.clear();
        changeListeners.clear();
        releaseContinuousRender('annotations');
        renderer.destroy();
      }
    },
    fadeOutAll,
    count: () => liveCount(null),
    /** Whether any live mark (personal or owned) is currently visible. */
    hasVisibleMarks: () => {
      for (const anno of annotations.values()) {
        if (!anno.hidden) return true;
      }
      return false;
    },
    /**
     * The board generation: advanced by every clear. A caller that resolves
     * something before drawing captures it first and draws only while it is
     * unchanged, so a clear during a slow lookup is never undone.
     */
    generation: () => generation,
    list: boardMarks,
    /**
     * The id of the person's drawn shape at `{lon, lat}`, or null; a pin,
     * line or area edge within `reachM` metres counts (drawMarkAt). Drawn
     * shapes take no picks, so a click finds them through this.
     */
    drawnMarkAt: (at, reachM) => drawMarkAt(boardMarks(), at, reachM),

    /**
     * Subscribe to deferred-outline outcomes. Listener receives
     * `{ id, label, target, status: 'resolved'|'failed', approximate? }` once per
     * upgrade task, AFTER the mark was mutated in place. Returns an unsubscribe fn.
     */
    onOutlineEvent(listener) {
      if (destroyed || typeof listener !== 'function') return () => {};
      outlineListeners.add(listener);
      return () => outlineListeners.delete(listener);
    },

    /**
     * Scripted demo so the feature is verifiable without a live mic session.
     * Lays down a small San Francisco "tour" the way the voice agent would.
     */
    async demo() {
      return annotate(
        [
          {
            type: 'highlight',
            target: 'Palace of Fine Arts, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'Palace of Fine Arts',
            color: 'amber',
          },
          {
            type: 'area',
            target: 'Presidio of San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'The Presidio (former Army base)',
            color: 'green',
            footprint: true,
          },
          {
            type: 'pin',
            target: 'Letterman Digital Arts Center, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'ILM / Lucasfilm',
            color: 'cyan',
          },
          {
            type: 'arrow',
            target: 'Palace of Fine Arts, San Francisco',
            toTarget: 'Marina District, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'next to the Marina',
          },
        ],
        { flyTo: true, clearPrevious: true, persist: true },
      );
    },

    /**
     * Self-running narration "tour" — sequences camera moves and annotations
     * with pauses the way the voice agent would, so the whole experience can be
     * watched end-to-end without a mic. `window.__gevAnnotations.tour()`.
     */
    async tour() {
      clear();
      flyTo({
        lon: -122.4486,
        lat: 37.796,
        height: 520,
        heading: 0,
        pitch: -26,
        duration: 3,
      });
      if (destroyed) return { ok: false };
      await wait(3200);
      await annotate(
        [
          {
            type: 'highlight',
            target: 'Palace of Fine Arts, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'Palace of Fine Arts',
            color: 'amber',
          },
        ],
        { persist: true },
      );
      if (destroyed) return { ok: false };
      await wait(2600);
      await annotate(
        [
          {
            type: 'arrow',
            target: 'Palace of Fine Arts, San Francisco',
            toTarget: 'Marina Green, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'next to the Marina',
            color: 'cyan',
          },
        ],
        { persist: true },
      );
      if (destroyed) return { ok: false };
      await wait(2600);
      flyTo({
        lon: -122.4545,
        lat: 37.788,
        height: 1500,
        heading: 18,
        pitch: -32,
        duration: 3,
      });
      if (destroyed) return { ok: false };
      await wait(3200);
      await annotate(
        [
          {
            type: 'area',
            target: 'Presidio of San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'The Presidio — a former Army base',
            color: 'green',
            footprint: true,
          },
        ],
        { persist: true },
      );
      if (destroyed) return { ok: false };
      await wait(2800);
      await annotate(
        [
          {
            type: 'pin',
            target: 'Letterman Digital Arts Center, San Francisco',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'ILM / Lucasfilm',
            color: 'red',
          },
        ],
        { persist: true },
      );
      if (destroyed) return { ok: false };
      await wait(2600);
      await annotate(
        [
          {
            type: 'route',
            color: 'amber',
            // i18n-ignore: dev demo of voice-agent labels (not translated)
            label: 'Crissy Field shoreline',
            points: [
              { target: 'Palace of Fine Arts, San Francisco' },
              { target: 'Crissy Field, San Francisco' },
              { target: 'Fort Point, San Francisco' },
            ],
          },
        ],
        { persist: true },
      );
      return { ok: true, steps: 6 };
    },
  };

  function flyTo({
    lon,
    lat,
    height,
    heading = 0,
    pitch = -30,
    duration = 2.5,
  }) {
    if (destroyed) return;
    try {
      cameraOf(viewer).flyTo(
        { lon, lat, height },
        {
          orientation: {
            heading: toRadians(heading),
            pitch: toRadians(pitch),
            roll: 0,
          },
          durationS: duration,
        },
      );
    } catch {
      /* camera flight best-effort */
    }
  }

  return engine;
}

function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** Exact per-vertex ring equality ([[lon,lat],…], ~1m epsilon) — the geometry-identity test. */
function ringsEqual(a, b) {
  const la = a ? a.length : 0;
  const lb = b ? b.length : 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) {
    if (
      Math.abs(a[i][0] - b[i][0]) >= 1e-5 ||
      Math.abs(a[i][1] - b[i][1]) >= 1e-5
    )
      return false;
  }
  return true;
}

/**
 * Whole-outline equality: the main ring AND every part with its holes. Two
 * outlines sharing an outer ring but differing in parts or holes are two marks.
 */
function outlinesEqual(a, b) {
  if (!ringsEqual(a?.ring, b?.ring)) return false;
  const parts = (anno) =>
    Array.isArray(anno?.polygons) && anno.polygons.length
      ? anno.polygons
      : [[anno?.ring || []]];
  const pa = parts(a);
  const pb = parts(b);
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (pa[i].length !== pb[i].length) return false;
    for (let j = 0; j < pa[i].length; j++)
      if (!ringsEqual(pa[i][j], pb[i][j])) return false;
  }
  return true;
}

const STREET_WORD_RE =
  /\b(?:street|st|avenue|ave|boulevard|blvd|road|rd|drive|dr|lane|ln|highway|hwy|parkway|pkwy|alley)\.?$/i;

/**
 * "Highlight Congress Avenue" asks for the street, not a dot. A highlight
 * whose entity is a street (by entityKind or by its name) becomes an area
 * ask, so it resolves the street outline like any other area, unless the
 * caller explicitly turned the footprint off.
 */
export function promoteStreetHighlight(spec) {
  if (!spec || typeof spec !== 'object' || spec.footprint === false)
    return spec;
  if (normalizeType(spec.type) !== 'highlight') return spec;
  if (spec.entityKind && spec.entityKind !== 'street') return spec;
  const target = String(spec.target || '').split(',')[0];
  const street =
    spec.entityKind === 'street' || STREET_WORD_RE.test(target.trim());
  return street && target.trim()
    ? { ...spec, type: 'area', entityKind: 'street' }
    : spec;
}

// --- helpers ----------------------------------------------------------------

/** The place name(s) a spec attempted to resolve (route waypoints, arrow endpoints, or a single target). */
function specTargets(spec) {
  const type = normalizeType(spec?.type);
  if (type === 'route' && Array.isArray(spec?.points)) {
    return spec.points.map((p) => p?.target ?? p?.name).filter(Boolean);
  }
  if (type === 'arrow') {
    const ends = arrowEnds(spec);
    return [ends.from.target, ends.to.target].filter(Boolean);
  }
  return spec?.target ? [spec.target] : [];
}

/** A failed result carries the far matches its named places had, if any. */
function withFarMatches(result, matches) {
  if (!matches?.length) return result;
  return {
    ...result,
    farMatches: matches.slice(0, 3).map(({ target, name, distanceKm }) => ({
      target,
      name,
      distanceKm,
    })),
  };
}

/**
 * An arrow's two ends. The schema offers them as target / latitude / longitude /
 * screenX / screenY with their to* twins, or as `points` like a route's; an end
 * given by neither comes from the matching point (the first for the start, the
 * second for the end).
 */
function arrowEnds(spec) {
  const points = Array.isArray(spec?.points) ? spec.points : [];
  const end = (fields, point) => {
    const given = Object.values(fields).some((value) => value != null);
    const source = given ? fields : point || {};
    return {
      target: source.target ?? source.name,
      latitude: source.latitude,
      longitude: source.longitude,
      screenX: source.screenX,
      screenY: source.screenY,
    };
  };
  return {
    from: end(
      {
        target: spec?.target,
        latitude: spec?.latitude,
        longitude: spec?.longitude,
        screenX: spec?.screenX,
        screenY: spec?.screenY,
      },
      points[0],
    ),
    to: end(
      {
        target: spec?.toTarget,
        latitude: spec?.toLatitude,
        longitude: spec?.toLongitude,
        screenX: spec?.toScreenX,
        screenY: spec?.toScreenY,
      },
      points[1],
    ),
  };
}

/**
 * One shared failed-result shape for EVERY annotation failure path (live-cap,
 * unresolved, thrown), so the tool layer can always name the unresolved PLACE
 * rather than the caption. Pass explicit failedTargets (e.g. only the missing
 * arrow endpoint) when known; otherwise it derives them from the spec.
 */
function failResult(spec, error, failedTargets) {
  const targets =
    failedTargets && failedTargets.length ? failedTargets : specTargets(spec);
  const type = normalizeType(spec?.type);
  return {
    ok: false,
    label: spec?.label || spec?.target || targets[0] || null,
    target: spec?.target ?? null,
    failedTargets: targets.length ? targets : null,
    error,
    // A failed arrow or route measured no distance or travel time.
    ...(type === 'arrow' || type === 'route' ? { measured: false } : {}),
  };
}

function normalizeType(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'area' || t === 'polygon' || t === 'outline' || t === 'compound')
    return 'area';
  if (t === 'route' || t === 'path' || t === 'line') return 'route';
  if (t === 'arrow' || t === 'vector' || t === 'connector') return 'arrow';
  if (t === 'label' || t === 'callout' || t === 'text') return 'label';
  if (t === 'pin' || t === 'marker' || t === 'point') return 'pin';
  return 'highlight';
}

function computeAlpha(anno, now) {
  if (anno.hidden) return 0;
  const inT = (now - anno.bornAt) / 260;
  const fadeIn = inT >= 1 ? 1 : Math.max(0, inT);

  if (anno.ttlMs == null && !anno.expiring) return fadeIn;

  const fadeStart =
    anno.fadeStart != null
      ? anno.fadeStart
      : anno.createdAt + (anno.ttlMs || 0);
  if (now < fadeStart) return fadeIn;
  const out = 1 - (now - fadeStart) / FADE_MS;
  if (out <= 0) anno.expiring = true;
  return Math.max(0, Math.min(fadeIn, out));
}

/** Whether a mark still has alpha animation ahead — fading in, fading out, or a TTL
 *  fade not yet finished. A persistent mark past its ~260ms fade-in is stable, so the
 *  tick loop can stop. */
function pendingAnimation(anno, now) {
  if (now - anno.bornAt < 260) return true; // fading in
  if (anno.expiring) return true; // fading out
  if (anno.ttlMs != null) {
    const fadeStart =
      anno.fadeStart != null
        ? anno.fadeStart
        : anno.createdAt + (anno.ttlMs || 0);
    return now < fadeStart + FADE_MS; // TTL fade still ahead or in progress
  }
  return false; // persistent + faded in → stable
}

// Region-scale viewports (a mountain range, sea, or desert can span thousands of km)
// must not launch the assist flight to space: frameAnnotation flies at range × 2.4,
// so this cap keeps the camera at ≈290 km — the same regional swath scale the
// fly_to_location natural-region heuristic uses.
const VIEWPORT_ASSIST_RANGE_CAP_M = 120000;

/** The view frustum's planes as `row 3 ± row axis` of the view-projection. */
const FRUSTUM_PLANES = [
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [2, 1],
  [2, -1],
];

/** flyTo range from a Places viewport box (low/high lat-lng corners), or null. */
function viewportRange(vp) {
  if (!vp?.low || !vp?.high) return null;
  try {
    const span = distance(
      fromDegrees(vp.low.longitude, vp.low.latitude),
      fromDegrees(vp.high.longitude, vp.high.latitude),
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
  // Unwrap around the first vertex so parts cut at the antimeridian (the
  // Aleutians) measure as neighbours, not as a globe-wide span.
  const ref = ring[0]?.[0] ?? 0;
  for (const [rawLon, lat] of ring) {
    const lon = rawLon - 360 * Math.round((rawLon - ref) / 360);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const span = distance(
    fromDegrees(minLon, minLat),
    fromDegrees(maxLon, maxLat),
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

/** A spec whose geometry was supplied by hand (drawTool.js) rather than by a name. */
function isManualSpec(spec, type) {
  if (!spec || spec.manual !== true) return false;
  if (type === 'route')
    return Array.isArray(spec.path) && spec.path.length >= 2;
  if (type === 'area')
    return (
      (Array.isArray(spec.ring) && spec.ring.length >= 3) ||
      (spec.origin === 'area' && Array.isArray(spec.polygons))
    );
  return (
    Number.isFinite(Number(spec.latitude)) &&
    Number.isFinite(Number(spec.longitude))
  );
}

/**
 * Parts of a voice area handle, `[[outer, ...holes], …]` of [lon, lat] pairs.
 * Longitudes may run to ±540 (a part unwrapped across the antimeridian draws
 * as one shape). Null when no part has a usable outer ring.
 */
function areaPolygons(list) {
  const ringOf = (ring) =>
    (Array.isArray(ring) ? ring : []).filter(
      (p) =>
        Array.isArray(p) &&
        Number.isFinite(p[0]) &&
        Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 540 &&
        Math.abs(p[1]) <= 90,
    );
  const polygons = (Array.isArray(list) ? list : [])
    .slice(0, 64)
    .map((rings) => (Array.isArray(rings) ? rings.map(ringOf) : []))
    .filter((rings) => rings[0]?.length >= 3)
    .map(([outer, ...holes]) => [outer, ...holes.filter((h) => h.length >= 3)]);
  return polygons.length ? polygons : null;
}

/** [lon, lat] pairs or {lon, lat} objects → [lon, lat] pairs, invalid entries dropped. */
function manualPairs(list) {
  return (Array.isArray(list) ? list : [])
    .map((p) =>
      Array.isArray(p)
        ? [Number(p[0]), Number(p[1])]
        : [Number(p?.lon ?? p?.longitude), Number(p?.lat ?? p?.latitude)],
    )
    .filter(
      ([lon, lat]) =>
        Number.isFinite(lon) &&
        Number.isFinite(lat) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lon) <= 180,
    );
}

/**
 * Resolve a hand-drawn spec without any fetch. An area keeps its ring as a real
 * (not synthesized) outline so it drapes solid; a line is a `route` with mode
 * 'manual', its length as distance and no travel time; a pin is a point.
 */
function resolveManualSpec(spec, type, viewer) {
  if (type === 'route') {
    // height 0 is a placeholder, not a placement: the world renderer draws a
    // route with clampToGround + CESIUM_3D_TILE classification, so the line is
    // draped onto the photoreal surface whatever this number says.
    const pts = manualPairs(spec.path).map(([lon, lat]) => ({
      lon,
      lat,
      height: 0,
    }));
    if (pts.length < 2) throw new Error('a drawn line needs at least 2 points');
    let distanceM = 0;
    for (let i = 1; i < pts.length; i += 1)
      distanceM += greatCircleM(pts[i - 1], pts[i]);
    return {
      path: pts,
      distanceM,
      durationS: null,
      mode: 'manual',
      source: 'manual',
      fallback: false,
    };
  }
  if (type === 'area') {
    const reach = cleanReach(spec.reach);
    if (reach)
      return {
        lon: reach.lon,
        lat: reach.lat,
        height: sampleGroundHeight(viewer, reach.lon, reach.lat),
        ...reachShape(reach),
        footprintKind: 'area',
        buildingHeight: null,
        synthesized: true,
        source: 'manual',
      };
    const polygons =
      spec.origin === 'area' ? areaPolygons(spec.polygons) : null;
    const ring = polygons ? polygons[0][0] : manualPairs(spec.ring);
    if (ring.length < 3)
      throw new Error('a drawn area needs at least 3 points');
    // Averaged through ringCentroid, which unwraps longitudes first: a ring
    // straddling the antimeridian has coordinates like [179.999, -179.999], and
    // a raw mean of those puts the anchor on the Greenwich meridian, half a
    // world from the shape it belongs to. A repeated closing vertex is dropped
    // so it does not weight its own corner twice.
    const distinct = closedRingWithoutRepeat(ring);
    const centre = ringCentroid(distinct.map(([lon, lat]) => ({ lon, lat })));
    const lon = centre.lon;
    const lat = centre.lat;
    return {
      lon,
      lat,
      height: sampleGroundHeight(viewer, lon, lat),
      ring,
      ...(polygons ? { polygons } : {}),
      footprintKind: 'area',
      buildingHeight: null,
      // An approximate area (a buffer around a landmark) draws dashed.
      synthesized: spec.approximate === true,
      source: 'manual',
    };
  }
  const lon = Number(spec.longitude);
  const lat = Number(spec.latitude);
  return {
    lon,
    lat,
    height: sampleGroundHeight(viewer, lon, lat),
    ring: null,
    source: 'manual',
  };
}

/** A flight-time area's outline, as a mark holds it. */
function reachShape(reach) {
  const polygons = reachPolygons(reach);
  return { ring: polygons[0][0], polygons };
}

/** The ring's distinct positions: a closing vertex that repeats the first is dropped. */
function closedRingWithoutRepeat(ring) {
  if (ring.length < 2) return ring;
  const [firstLon, firstLat] = ring[0];
  const [lastLon, lastLat] = ring[ring.length - 1];
  return firstLon === lastLon && firstLat === lastLat
    ? ring.slice(0, -1)
    : ring;
}

function normalizeMode(m) {
  const t = String(m || '').toLowerCase();
  if (t === 'car' || t === 'drive' || t === 'driving') return 'car';
  if (t === 'bike' || t === 'cycle' || t === 'cycling' || t === 'bicycle')
    return 'bike';
  return 'foot';
}

/** Route failure remains an explicitly labelled direct line in the caller. */
async function fetchRoute(coordPairs, mode, signal, service) {
  try {
    return (await service.route?.(coordPairs, mode, { signal })) || null;
  } catch {
    return null;
  }
}

function greatCircleM(a, b) {
  return greatCircleMeters(a, b);
}

/** Whole metres below 100 m (a 3 m line is not "0 m"), tens to 1 km. */
function formatDistance(m) {
  return formatDistanceText(m, { metreStep: 10, exactBelowM: 100 });
}

function composeRouteLabel(baseLabel, distM, durS, mode, fallback) {
  const dist = formatDistance(distM);
  if (!dist) return baseLabel;
  const min = Number.isFinite(durS) ? Math.max(1, Math.round(durS / 60)) : null;
  const word = mode === 'car' ? 'drive' : mode === 'bike' ? 'ride' : 'walk';
  if (mode === 'manual') {
    if (baseLabel && /\b\d+(?:\.\d+)?\s*(?:km|mi|m|ft)\b/i.test(baseLabel)) {
      return baseLabel;
    }
    return baseLabel ? `${baseLabel} — ${dist}` : dist;
  }
  // Fallback = routing was unavailable, so we drew a straight line: label it as a
  // direct line with no travel time (never claim an "X min walk" we didn't compute).
  let metrics;
  if (fallback) metrics = `${dist} · direct line (no route)`;
  else metrics = min != null ? `${dist} · ${min} min ${word}` : dist;
  return baseLabel ? `${baseLabel} — ${metrics}` : metrics;
}

/** A drawn area's label: its name, then its size; the size alone when unnamed. */
function composeAreaLabel(baseLabel, areaM2) {
  const size = formatAreaText(areaM2);
  if (!size) return baseLabel;
  return baseLabel ? `${baseLabel} — ${size}` : size;
}

/**
 * Size and perimeter of a drawn ring of [lon, lat] pairs, closing vertex or
 * not. The size is `ringAreaM2`'s, the figure the person saw while drawing.
 * @returns {{areaM2: number, perimeterM: number}|null}
 */
function measureDrawnRing(ring) {
  const points = closedRingWithoutRepeat(ring).map(([lon, lat]) => ({
    lon,
    lat,
  }));
  if (points.length < 3) return null;
  const areaM2 = ringAreaM2(points);
  const perimeterM = pathLengthM([...points, points[0]]);
  return Number.isFinite(areaM2) && Number.isFinite(perimeterM)
    ? { areaM2, perimeterM }
    : null;
}

function appendDistance(baseLabel, distM) {
  const dist = formatDistance(distM);
  if (!dist) return baseLabel;
  return baseLabel ? `${baseLabel} — ${dist}` : dist;
}
